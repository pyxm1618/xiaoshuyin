import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { buildApp } from '../../apps/server/api/src/app.js';
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import {
  assignConflictGroup,
  buildFamilyMemoryIdentityKey,
  deriveFamilyMemoryId,
  findCurrentA1001SleepStatements,
  lockCurrentA1001SourceAssertion,
  recordStatement,
} from '@xiaoshuyin/domain';
import { createAdminPool } from '../setup/db.js';
import { addBoundAdultNonManagerToFamily } from '../setup/participation.js';
import { createFamilyMemoryTestDatabase } from '../setup/family-memory-database.js';
import {
  FAMILY_MEMORY_TECHNICAL_AUDIENCE,
  FAMILY_MEMORY_TECHNICAL_PURPOSE,
  publishFamilyMemoryTechnicalPolicy,
} from '../support/family-memory-technical-scope.js';
import {
  createA1001OwnerSource,
  prepareA1001OwnerScene,
  type FamilyMemoryOwnerSource,
} from '../support/family-memory-owner-source.js';
import {
  FamilyMemoryError,
  admitFamilyMemoryFromA1001,
  purgeFamilyMemoryForTechnicalDeletion,
  readFamilyMemoryProjection,
} from '../../apps/server/api/src/services/family-memory.js';

let closeDatabase: (() => Promise<void>) | undefined;
let app: FastifyInstance;
let admin: pg.Pool;
let appPool: pg.Pool;
let migrator: pg.Client;
let source: FamilyMemoryOwnerSource;
let other: FamilyMemoryOwnerSource;

beforeAll(async () => {
  closeDatabase = await createFamilyMemoryTestDatabase();
  app = await buildApp();
  await app.ready();
  admin = createAdminPool();
  appPool = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
  migrator = new pg.Client({ connectionString: process.env['MIGRATION_DATABASE_URL'] });
  await migrator.connect();
  await publishFamilyMemoryTechnicalPolicy(migrator);
  source = await createA1001OwnerSource(app, admin, migrator, 'db-primary', {
    publishMemoryPolicy: true,
  });
  other = await createA1001OwnerSource(app, admin, migrator, 'db-unrelated', {
    publishMemoryPolicy: true,
  });
});

afterAll(async () => {
  await migrator?.end().catch(() => undefined);
  await appPool?.end().catch(() => undefined);
  await admin?.end().catch(() => undefined);
  await app?.close().catch(() => undefined);
  await closeDatabase?.();
});

function serviceRequest(target: FamilyMemoryOwnerSource, overrides: Record<string, unknown> = {}) {
  return {
    pool: appPool,
    actor: { accountId: target.manager.accountId, personId: target.manager.personId },
    authorizationHeader: `Bearer ${target.manager.token}`,
    sessionSecret: process.env['SESSION_SECRET']!,
    caseId: target.caseId,
    targetPersonId: target.targetPersonId,
    ...overrides,
  };
}

type EvidenceTarget = Pick<
  FamilyMemoryOwnerSource,
  'familyId' | 'caseId' | 'targetPersonId' | 'manager'
>;

function evidenceWriter(target: EvidenceTarget) {
  return {
    familyId: target.familyId,
    caseId: target.caseId,
    actorAccountId: target.manager.accountId,
    actorPersonId: target.manager.personId,
    purpose: 'FAMILY_MANAGEMENT' as const,
  };
}

function a1001Content(impacted: boolean): string {
  return `DUA:v1:a1001.impact.sleep:${JSON.stringify({ state: 'KNOWN', impacted })}`;
}

function statementDraft(
  target: EvidenceTarget,
  input: {
    impacted: boolean;
    supersedesId?: string;
    validFrom?: Date;
    validUntil?: Date;
  }
) {
  return {
    subjectPersonId: target.targetPersonId,
    sourceKind: 'OTHER_MEMBER_RELAY' as const,
    sourcePersonId: target.manager.personId,
    occurredTimeState: 'UNKNOWN' as const,
    confirmationStatus: 'UNCONFIRMED' as const,
    content: a1001Content(input.impacted),
    ...(input.supersedesId === undefined ? {} : { supersedesId: input.supersedesId }),
    ...(input.validFrom === undefined ? {} : { validFrom: input.validFrom }),
    ...(input.validUntil === undefined ? {} : { validUntil: input.validUntil }),
  };
}

/** A real app-role transaction with the same RLS context the 003 writer needs. */
async function beginAppTransaction(target: EvidenceTarget): Promise<pg.PoolClient> {
  const client = await appPool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT app.set_identity_context($1, $2)', [
      target.manager.accountId,
      'FAMILY_MANAGEMENT',
    ]);
    await client.query('SELECT app.set_family_context($1, $2, $3)', [
      target.familyId,
      target.manager.personId,
      'FAMILY_MANAGEMENT',
    ]);
    return client;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release(true);
    throw error;
  }
}

async function waitForBlockedStatements(minimum: number, queryMatch?: string): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const { rows } = await admin.query<{ n: number }>(
      `SELECT count(*)::int AS n
         FROM pg_stat_activity
        WHERE datname = current_database()
          AND state = 'active'
          AND wait_event_type = 'Lock'
          ${queryMatch === undefined ? '' : 'AND query LIKE $1'}`,
      queryMatch === undefined ? [] : [queryMatch]
    );
    if (rows[0]!.n >= minimum) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`expected at least ${minimum} lock-blocked statements`);
}

describe('Slice 34 Group A — schema, RLS and privileges', () => {
  it('creates exactly the two owned tables with forced RLS and complete keys', async () => {
    const { rows: tables } = await admin.query(
      `SELECT t.table_name, c.relrowsecurity, c.relforcerowsecurity
         FROM information_schema.tables t
         JOIN pg_class c ON c.relname = t.table_name
        WHERE t.table_schema = 'public'
          AND t.table_name IN ('derived_memories', 'memory_source_links')
        ORDER BY t.table_name`
    );
    expect(tables.map((row) => row.table_name)).toEqual([
      'derived_memories',
      'memory_source_links',
    ]);
    for (const table of tables) {
      expect(table.relrowsecurity, table.table_name).toBe(true);
      expect(table.relforcerowsecurity, table.table_name).toBe(true);
    }

    const { rows: columns } = await admin.query(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name IN ('derived_memories', 'memory_source_links')
          AND is_nullable = 'NO'
          AND column_name IN ('family_id', 'case_id', 'memory_id', 'version',
                              'reporter_person_id', 'subject_person_id',
                              'source_kind', 'source_id', 'source_event_id',
                              'source_node_code', 'source_package_version',
                              'source_node_revision')
        ORDER BY table_name, column_name`
    );
    const memoryColumns = columns
      .filter((row) => row.table_name === 'derived_memories')
      .map((row) => row.column_name);
    const linkColumns = columns
      .filter((row) => row.table_name === 'memory_source_links')
      .map((row) => row.column_name);
    expect(memoryColumns).toEqual([
      'case_id',
      'family_id',
      'memory_id',
      'reporter_person_id',
      'subject_person_id',
      'version',
    ]);
    expect(linkColumns).toEqual([
      'case_id',
      'family_id',
      'memory_id',
      'reporter_person_id',
      'source_event_id',
      'source_id',
      'source_kind',
      'source_node_code',
      'source_node_revision',
      'source_package_version',
      'subject_person_id',
      'version',
    ]);

    const { rows: constraints } = await admin.query(
      `SELECT con.conname, con.contype, rel.relname
         FROM pg_constraint con
         JOIN pg_class rel ON rel.oid = con.conrelid
        WHERE rel.relname IN ('derived_memories', 'memory_source_links')
          AND con.contype IN ('u', 'f', 'p')
        ORDER BY rel.relname, con.conname`
    );
    expect(constraints.some((row) =>
      row.relname === 'derived_memories' && row.contype === 'u'
    )).toBe(true);
    expect(constraints.some((row) =>
      row.relname === 'memory_source_links' && row.contype === 'f'
    )).toBe(true);

    const { rows: appGrants } = await admin.query(
      `SELECT table_name, privilege_type
         FROM information_schema.role_table_grants
        WHERE grantee = 'xiaoshuyin_app'
          AND table_name IN ('derived_memories', 'memory_source_links')
        ORDER BY table_name, privilege_type`
    );
    expect(appGrants).toEqual([]);

    const { rows: functions } = await admin.query(
      `SELECT p.proname, pg_get_userbyid(p.proowner) AS owner,
              p.prosecdef,
              has_function_privilege('xiaoshuyin_app', p.oid, 'EXECUTE') AS app_exec,
              EXISTS (
                SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
                 WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
              ) AS public_exec
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'app'
          AND p.proname IN ('admit_derived_memory', 'purge_derived_memory',
                            'read_latest_derived_memory', 'lock_derived_memory',
                            'read_derived_memory_links')
        ORDER BY p.proname`
    );
    expect(functions.map((row) => row.proname)).toEqual([
      'admit_derived_memory',
      'lock_derived_memory',
      'purge_derived_memory',
      'read_derived_memory_links',
      'read_latest_derived_memory',
    ]);
    for (const fn of functions) {
      expect(fn.prosecdef).toBe(true);
      expect(fn.owner).toBe('xiaoshuyin_migrator');
      expect(fn.app_exec).toBe(true);
      expect(fn.public_exec).toBe(false);
    }

    // Internal helpers must never become a second app-callable entry point.
    const { rows: helpers } = await admin.query(
      `SELECT p.proname, pg_get_userbyid(p.proowner) AS owner,
              p.prosecdef,
              has_function_privilege('xiaoshuyin_app', p.oid, 'EXECUTE') AS app_exec,
              EXISTS (
                SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
                 WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
              ) AS public_exec
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'app'
          AND p.proname IN ('family_memory_identity_id',
                            'family_memory_actor_scope_ok',
                            'family_memory_known_age_authority',
                            'family_memory_policy_window')
        ORDER BY p.proname`
    );
    expect(helpers.map((row) => row.proname)).toEqual([
      'family_memory_actor_scope_ok',
      'family_memory_identity_id',
      'family_memory_known_age_authority',
      'family_memory_policy_window',
    ]);
    for (const helper of helpers) {
      expect(helper.prosecdef, helper.proname).toBe(false);
      expect(helper.owner, helper.proname).toBe('xiaoshuyin_migrator');
      expect(helper.app_exec, helper.proname).toBe(false);
      expect(helper.public_exec, helper.proname).toBe(false);
    }
  });

  it('shows owner rows only through the exact family/case/reporter/subject reader', async () => {
    const admission = await admitFamilyMemoryFromA1001(serviceRequest(source));
    const ownContext = {
      familyId: source.familyId,
      accountId: source.manager.accountId,
      personId: source.manager.personId,
      purpose: 'FAMILY_MANAGEMENT' as const,
    };
    const readScoped = (context: typeof ownContext, caseId: string, subject: string) =>
      withRlsTransaction(appPool, context, async (tx) =>
        (
          await tx.query(
            `SELECT memory_id, version
               FROM app.read_latest_derived_memory($1, $2, $3, $4, $5)`,
            [
              admission.memoryId,
              source.familyId,
              caseId,
              source.manager.personId,
              subject,
            ]
          )
        ).rows
      );

    expect(await readScoped(ownContext, source.caseId, source.targetPersonId)).toEqual([
      { memory_id: admission.memoryId, version: 1 },
    ]);
    expect(await readScoped(ownContext, crypto.randomUUID(), source.targetPersonId)).toEqual([]);
    // An out-of-scope subject has no 010 person-processing basis; the command
    // fails closed with the same policy decision instead of returning rows.
    const outOfScopeSubject = await readScoped(
      ownContext,
      source.caseId,
      crypto.randomUUID()
    ).then(
      (rows) => rows,
      (error: { code?: string; message?: string }) => ({
        code: error.code,
        message: error.message,
      })
    );
    expect(outOfScopeSubject).toMatchObject({
      code: 'P0001',
      message: expect.stringContaining('FAMILY_MEMORY_POLICY_BLOCKED'),
    });

    const foreignCaseContext = {
      familyId: other.familyId,
      accountId: other.manager.accountId,
      personId: other.manager.personId,
      purpose: 'FAMILY_MANAGEMENT' as const,
    };
    const foreignOutcome = await readScoped(
      foreignCaseContext,
      source.caseId,
      source.targetPersonId
    ).then(
      (rows) => rows,
      (error: { code?: string }) => error.code
    );
    expect(foreignOutcome).toBe('42501');

    const sibling = await addBoundAdultNonManagerToFamily(
      { app, admin, close: async () => undefined },
      source.familyId,
      'db-reader-scope'
    );
    const wrongReporterContext = {
      ...ownContext,
      accountId: sibling.accountId,
      personId: sibling.personId,
    };
    const wrongReporterOutcome = await readScoped(
      wrongReporterContext,
      source.caseId,
      source.targetPersonId
    ).then(
      (rows) => rows,
      (error: { code?: string }) => error.code
    );
    expect(wrongReporterOutcome).toBe('42501');

    const directTable = await withRlsTransaction(appPool, ownContext, async (tx) => {
      try {
        await tx.query('SELECT memory_id FROM derived_memories');
        return 'allowed';
      } catch (error) {
        return (error as { code?: string }).code;
      }
    });
    expect(directTable).toBe('42501');

    const { rows: appIdentity } = await admin.query(
      `SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = 'xiaoshuyin_app'`
    );
    expect(appIdentity[0]).toEqual({ rolbypassrls: false, rolsuper: false });
  });

  it('refuses raw link disclosure and direct app writes', async () => {
    const admission = await admitFamilyMemoryFromA1001(serviceRequest(source));

    const linkDenied = await withRlsTransaction(
      appPool,
      {
        familyId: source.familyId,
        accountId: source.manager.accountId,
        personId: source.manager.personId,
        purpose: 'FAMILY_MANAGEMENT',
      },
      async (tx) => {
        try {
          await tx.query('SELECT * FROM memory_source_links');
          return 'allowed';
        } catch (error) {
          return (error as { code?: string }).code;
        }
      }
    );
    expect(linkDenied).toBe('42501');

    const writes: Array<{ sql: string; values: unknown[] }> = [
      {
        sql: `INSERT INTO derived_memories (family_id, case_id, memory_id, version, reporter_person_id,
           subject_person_id, logical_type, content, state, purpose, audience,
           generated_by, generation_revision, admission_key, valid_from, created_at)
         VALUES ($1, $2, $3, 2, $4, $5, 'REPORTED_SLEEP_IMPACT', '{}', 'CURRENT',
           'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL', 'REPORTING_MANAGER',
           'SERVER_LOCAL_DETERMINISTIC', 'v1', $6, now(), now())`,
        values: [
          source.familyId,
          source.caseId,
          admission.memoryId,
          source.manager.personId,
          source.targetPersonId,
          crypto.randomUUID(),
        ],
      },
      {
        sql: `UPDATE derived_memories SET state = 'CURRENT' WHERE memory_id = $1`,
        values: [admission.memoryId],
      },
      {
        sql: `DELETE FROM derived_memories WHERE memory_id = $1`,
        values: [admission.memoryId],
      },
    ];
    for (const write of writes) {
      const outcome = await withRlsTransaction(
        appPool,
        {
          familyId: source.familyId,
          accountId: source.manager.accountId,
          personId: source.manager.personId,
          purpose: 'FAMILY_MANAGEMENT',
        },
        async (tx) => {
          try {
            await tx.query(write.sql, write.values);
            return 'allowed';
          } catch (error) {
            return (error as { code?: string }).code;
          }
        }
      );
      expect(outcome, write.sql.slice(0, 16)).toBe('42501');
    }
  });

  it('refuses direct command calls with unavailable or rewritten sources', async () => {
    const digest = createHash('sha256').update(source.sourceContent, 'utf8').digest('hex');
    const linkFor = (sourceId: string, eventId: string) => ({
      sourceKind: 'EVIDENCE_ASSERTION',
      sourceId,
      sourceEventId: eventId,
      sourceNodeCode: 'A1001',
      sourcePackageVersion: source.scenePackageVersion,
      sourceRevision: source.nodeRevision,
      sourceDigest: digest,
      occurredTimeState: 'UNKNOWN',
      confirmationStatus: 'UNCONFIRMED',
      sourceSubjectPersonId: source.targetPersonId,
      sourceReporterPersonId: source.manager.personId,
      sourceFamilyId: source.familyId,
      sourceCaseId: source.caseId,
      actorAccountId: source.manager.accountId,
      authorizationKind: 'TECHNICAL_USE_POLICY',
      authorizationRef: 'forged-direct-call',
      authorizationValidFrom: new Date().toISOString(),
      authorizationValidUntil: '',
    });
    const attempts = [
      {
        content: { state: 'KNOWN', impacted: true },
        link: linkFor(crypto.randomUUID(), crypto.randomUUID()),
      },
      {
        content: { state: 'KNOWN', impacted: false },
        link: linkFor(source.assertionId, source.eventId),
      },
    ];

    for (const attempt of attempts) {
      const outcome = await withRlsTransaction(
        appPool,
        {
          familyId: source.familyId,
          accountId: source.manager.accountId,
          personId: source.manager.personId,
          purpose: 'FAMILY_MANAGEMENT',
        },
        async (tx) => {
          try {
            await tx.query(
              `SELECT * FROM app.admit_derived_memory(
                 $1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10::jsonb, $11
               )`,
              [
                crypto.randomUUID(),
                1,
                source.familyId,
                source.caseId,
                source.manager.personId,
                source.targetPersonId,
                JSON.stringify(attempt.content),
                crypto.randomUUID(),
                0,
                JSON.stringify(attempt.link),
                new Date(),
              ]
            );
            return 'allowed';
          } catch (error) {
            return (error as { code?: string }).code;
          }
        }
      );
      expect(outcome).toBe('42501');
    }
  });

  it('never exposes a foreign PURGED tombstone through the identity-scoped lookup', async () => {
    const victim = await createA1001OwnerSource(app, admin, migrator, 'p2-victim', {
      publishMemoryPolicy: true,
    });
    const intruder = await createA1001OwnerSource(app, admin, migrator, 'p2-intruder', {
      publishMemoryPolicy: true,
    });
    const admitted = await admitFamilyMemoryFromA1001(serviceRequest(victim));
    await purgeFamilyMemoryForTechnicalDeletion(
      serviceRequest(victim, { memoryId: admitted.memoryId, version: admitted.version })
    );
    const { rows: tombstone } = await admin.query(
      'SELECT state FROM derived_memories WHERE memory_id = $1',
      [admitted.memoryId]
    );
    expect(tombstone).toEqual([{ state: 'PURGED' }]);

    // The intruder owns a valid A1001 source and event but supplies the
    // victim's memory_id from another Family. A lookup that is not scoped to
    // the exact identity would return the victim's tombstone instead of
    // failing closed.
    const digest = createHash('sha256')
      .update(intruder.sourceContent, 'utf8')
      .digest('hex');
    const link = {
      sourceKind: 'EVIDENCE_ASSERTION',
      sourceId: intruder.assertionId,
      sourceEventId: intruder.eventId,
      sourceNodeCode: 'A1001',
      sourcePackageVersion: intruder.scenePackageVersion,
      sourceRevision: intruder.nodeRevision,
      sourceDigest: digest,
      occurredTimeState: 'UNKNOWN',
      confirmationStatus: 'UNCONFIRMED',
      sourceSubjectPersonId: intruder.targetPersonId,
      sourceReporterPersonId: intruder.manager.personId,
      sourceFamilyId: intruder.familyId,
      sourceCaseId: intruder.caseId,
      actorAccountId: intruder.manager.accountId,
      authorizationKind: 'TECHNICAL_USE_POLICY',
      authorizationRef: 'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL:v1',
      authorizationValidFrom: new Date(Date.now() - 60_000).toISOString(),
      authorizationValidUntil: '',
    };

    const outcome = await withRlsTransaction(
      appPool,
      {
        familyId: intruder.familyId,
        accountId: intruder.manager.accountId,
        personId: intruder.manager.personId,
        purpose: 'FAMILY_MANAGEMENT',
      },
      async (tx) => {
        try {
          const result = await tx.query(
            `SELECT * FROM app.admit_derived_memory(
               $1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10::jsonb, $11
             )`,
            [
              admitted.memoryId,
              1,
              intruder.familyId,
              intruder.caseId,
              intruder.manager.personId,
              intruder.targetPersonId,
              JSON.stringify({ state: 'KNOWN', impacted: true }),
              crypto.randomUUID(),
              0,
              JSON.stringify(link),
              new Date(),
            ]
          );
          return { rows: result.rows };
        } catch (error) {
          return { code: (error as { code?: string }).code };
        }
      }
    );

    // The identifier exists globally but not under the intruder's exact
    // identity: the command must return the same uniform denial as any other
    // invalid admission, never a tombstone or a PK-collision side channel.
    expect(outcome).toEqual({ code: '42501' });
    const { rows: intruderRows } = await admin.query(
      'SELECT count(*)::int AS n FROM derived_memories WHERE family_id = $1',
      [intruder.familyId]
    );
    expect(intruderRows[0].n).toBe(0);
    const { rows: victimRows } = await admin.query(
      'SELECT state FROM derived_memories WHERE memory_id = $1',
      [admitted.memoryId]
    );
    expect(victimRows).toEqual([{ state: 'PURGED' }]);
  });

  it('rejects one-sided purge scope mismatches and foreign identities uniformly', async () => {
    const owner = await createA1001OwnerSource(app, admin, migrator, 'purge-scope', {
      publishMemoryPolicy: true,
    });
    const foreign = await createA1001OwnerSource(app, admin, migrator, 'purge-foreign', {
      publishMemoryPolicy: true,
    });
    const admitted = await admitFamilyMemoryFromA1001(serviceRequest(owner));
    const foreignAdmission = await admitFamilyMemoryFromA1001(serviceRequest(foreign));

    const attempt = (values: unknown[]) =>
      withRlsTransaction(
        appPool,
        {
          familyId: owner.familyId,
          accountId: owner.manager.accountId,
          personId: owner.manager.personId,
          purpose: 'FAMILY_MANAGEMENT',
        },
        async (tx) => {
          try {
            await tx.query(
              `SELECT * FROM app.purge_derived_memory($1, $2, $3, $4, $5, $6, $7)`,
              values
            );
            return 'allowed';
          } catch (error) {
            return (error as { code?: string }).code;
          }
        }
      );

    const base = [
      admitted.memoryId,
      admitted.version,
      owner.familyId,
      owner.caseId,
      owner.manager.personId,
      owner.targetPersonId,
      null,
    ];

    // A single mismatched dimension must be rejected on its own.
    expect(await attempt([...base.slice(0, 2), crypto.randomUUID(), ...base.slice(3)])).toBe(
      '42501'
    );
    expect(await attempt([...base.slice(0, 4), crypto.randomUUID(), ...base.slice(5)])).toBe(
      '42501'
    );
    // Absent and foreign identities share the same external denial.
    expect(await attempt([crypto.randomUUID(), 1, ...base.slice(2)])).toBe('42501');
    expect(
      await attempt([
        foreignAdmission.memoryId,
        foreignAdmission.version,
        owner.familyId,
        owner.caseId,
        owner.manager.personId,
        owner.targetPersonId,
        null,
      ])
    ).toBe('42501');

    const { rows: ownerRows } = await admin.query(
      'SELECT state FROM derived_memories WHERE memory_id = $1',
      [admitted.memoryId]
    );
    expect(ownerRows).toEqual([{ state: 'CURRENT' }]);
    const { rows: foreignRows } = await admin.query(
      'SELECT state FROM derived_memories WHERE memory_id = $1',
      [foreignAdmission.memoryId]
    );
    expect(foreignRows).toEqual([{ state: 'CURRENT' }]);
  });

  it('derives the memory identity itself and refuses every caller-supplied identifier', async () => {
    const owner = await createA1001OwnerSource(app, admin, migrator, 'identity-id', {
      publishMemoryPolicy: false,
    });
    const digest = createHash('sha256').update(owner.sourceContent, 'utf8').digest('hex');
    const link = {
      sourceKind: 'EVIDENCE_ASSERTION',
      sourceId: owner.assertionId,
      sourceEventId: owner.eventId,
      sourceNodeCode: 'A1001',
      sourcePackageVersion: owner.scenePackageVersion,
      sourceRevision: owner.nodeRevision,
      sourceDigest: digest,
      occurredTimeState: 'UNKNOWN',
      confirmationStatus: 'UNCONFIRMED',
      sourceSubjectPersonId: owner.targetPersonId,
      sourceReporterPersonId: owner.manager.personId,
      sourceFamilyId: owner.familyId,
      sourceCaseId: owner.caseId,
      actorAccountId: owner.manager.accountId,
      authorizationKind: 'TECHNICAL_USE_POLICY',
      authorizationRef: 'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL:v1',
      authorizationValidFrom: new Date(Date.now() - 60_000).toISOString(),
      authorizationValidUntil: '',
    };
    const canonical = deriveFamilyMemoryId(
      buildFamilyMemoryIdentityKey({
        familyId: owner.familyId,
        caseId: owner.caseId,
        reporterPersonId: owner.manager.personId,
        subjectPersonId: owner.targetPersonId,
        purpose: FAMILY_MEMORY_TECHNICAL_PURPOSE,
        audience: FAMILY_MEMORY_TECHNICAL_AUDIENCE,
      })
    );
    const attempt = (memoryId: string) =>
      withRlsTransaction(
        appPool,
        {
          familyId: owner.familyId,
          accountId: owner.manager.accountId,
          personId: owner.manager.personId,
          purpose: 'FAMILY_MANAGEMENT',
        },
        async (tx) => {
          try {
            const { rows } = await tx.query(
              `SELECT * FROM app.admit_derived_memory(
                 $1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10::jsonb, $11
               )`,
              [
                memoryId,
                1,
                owner.familyId,
                owner.caseId,
                owner.manager.personId,
                owner.targetPersonId,
                JSON.stringify({ state: 'KNOWN', impacted: true }),
                crypto.randomUUID(),
                0,
                JSON.stringify(link),
                new Date(),
              ]
            );
            return { rows };
          } catch (error) {
            return { code: (error as { code?: string }).code };
          }
        }
      );

    // A valid source and event do not make an arbitrary identifier admissible:
    // the command derives the id from the authorized identity itself.
    expect(await attempt(crypto.randomUUID())).toEqual({ code: '42501' });
    const { rows: rejected } = await admin.query(
      'SELECT count(*)::int AS n FROM derived_memories WHERE family_id = $1',
      [owner.familyId]
    );
    expect(rejected[0].n).toBe(0);

    expect(await attempt(canonical)).toEqual({
      rows: [
        {
          inserted: true,
          memory_id: canonical,
          version: 1,
          state: 'CURRENT',
          created_at: expect.any(Date),
        },
      ],
    });
  });

  it('fails closed at all five SQL boundaries when the live policy demands unsupported obligations', async () => {
    const owner = await createA1001OwnerSource(app, admin, migrator, 'policy-blocked-sql', {
      publishMemoryPolicy: false,
    });
    const admitted = await admitFamilyMemoryFromA1001(serviceRequest(owner));
    const digest = createHash('sha256').update(owner.sourceContent, 'utf8').digest('hex');
    const link = {
      sourceKind: 'EVIDENCE_ASSERTION',
      sourceId: owner.assertionId,
      sourceEventId: owner.eventId,
      sourceNodeCode: 'A1001',
      sourcePackageVersion: owner.scenePackageVersion,
      sourceRevision: owner.nodeRevision,
      sourceDigest: digest,
      occurredTimeState: 'UNKNOWN',
      confirmationStatus: 'UNCONFIRMED',
      sourceSubjectPersonId: owner.targetPersonId,
      sourceReporterPersonId: owner.manager.personId,
      sourceFamilyId: owner.familyId,
      sourceCaseId: owner.caseId,
      actorAccountId: owner.manager.accountId,
      authorizationKind: 'TECHNICAL_USE_POLICY',
      authorizationRef: 'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL:v1',
      authorizationValidFrom: new Date(Date.now() - 60_000).toISOString(),
      authorizationValidUntil: '',
    };
    const call = (sql: string, values: unknown[]) =>
      withRlsTransaction(
        appPool,
        {
          familyId: owner.familyId,
          accountId: owner.manager.accountId,
          personId: owner.manager.personId,
          purpose: 'FAMILY_MANAGEMENT',
        },
        async (tx) => {
          try {
            await tx.query(sql, values);
            return 'allowed';
          } catch (error) {
            return {
              code: (error as { code?: string }).code,
              message: (error as Error).message,
            };
          }
        }
      );
    const blocked = {
      code: 'P0001',
      message: expect.stringContaining('FAMILY_MEMORY_POLICY_BLOCKED'),
    };

    try {
      // A live policy whose ALLOW decision carries AI-disclosure and
      // generated-content-label obligations is structurally valid 010 truth
      // but outside this consumer's supported capability.
      await publishFamilyMemoryTechnicalPolicy(migrator, {
        policyOverrides: {
          aiDisclosureRule: 'REQUIRED',
          generatedContentLabelRule: 'REQUIRED',
        },
      });

      expect(
        await call(
          `SELECT * FROM app.admit_derived_memory(
             $1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10::jsonb, $11
           )`,
          [
            admitted.memoryId,
            1,
            owner.familyId,
            owner.caseId,
            owner.manager.personId,
            owner.targetPersonId,
            JSON.stringify({ state: 'KNOWN', impacted: true }),
            crypto.randomUUID(),
            0,
            JSON.stringify(link),
            new Date(),
          ]
        )
      ).toEqual(blocked);
      expect(
        await call('SELECT * FROM app.read_latest_derived_memory($1, $2, $3, $4, $5)', [
          admitted.memoryId,
          owner.familyId,
          owner.caseId,
          owner.manager.personId,
          owner.targetPersonId,
        ])
      ).toEqual(blocked);
      expect(
        await call('SELECT * FROM app.lock_derived_memory($1, $2, $3, $4, $5, $6)', [
          admitted.memoryId,
          1,
          owner.familyId,
          owner.caseId,
          owner.manager.personId,
          owner.targetPersonId,
        ])
      ).toEqual(blocked);
      expect(
        await call('SELECT * FROM app.read_derived_memory_links($1, $2, $3, $4, $5, $6)', [
          admitted.memoryId,
          1,
          owner.familyId,
          owner.caseId,
          owner.manager.personId,
          owner.targetPersonId,
        ])
      ).toEqual(blocked);
      expect(
        await call('SELECT * FROM app.purge_derived_memory($1, $2, $3, $4, $5, $6, $7)', [
          admitted.memoryId,
          admitted.version,
          owner.familyId,
          owner.caseId,
          owner.manager.personId,
          owner.targetPersonId,
          null,
        ])
      ).toEqual(blocked);

      const { rows } = await admin.query(
        'SELECT state FROM derived_memories WHERE memory_id = $1',
        [admitted.memoryId]
      );
      expect(rows).toEqual([{ state: 'CURRENT' }]);
      const { rows: links } = await admin.query(
        'SELECT count(*)::int AS n FROM memory_source_links WHERE memory_id = $1',
        [admitted.memoryId]
      );
      expect(links[0].n).toBe(1);

      // An unresolved applicability is a different valid 010 shape that the
      // evaluator BLOCKs; the SQL boundary must consume it identically.
      await publishFamilyMemoryTechnicalPolicy(migrator, {
        policyOverrides: { anthropomorphicApplicability: 'UNKNOWN' },
      });
      expect(
        await call('SELECT * FROM app.read_latest_derived_memory($1, $2, $3, $4, $5)', [
          admitted.memoryId,
          owner.familyId,
          owner.caseId,
          owner.manager.personId,
          owner.targetPersonId,
        ])
      ).toEqual(blocked);
      expect(
        await call('SELECT * FROM app.purge_derived_memory($1, $2, $3, $4, $5, $6, $7)', [
          admitted.memoryId,
          admitted.version,
          owner.familyId,
          owner.caseId,
          owner.manager.personId,
          owner.targetPersonId,
          null,
        ])
      ).toEqual(blocked);
    } finally {
      await publishFamilyMemoryTechnicalPolicy(migrator);
    }
  });

  it('consumes the same 010 age-authority decision for the actor and the in-scope target', async () => {
    const owner = await createA1001OwnerSource(app, admin, migrator, 'policy-age-authority', {
      publishMemoryPolicy: false,
    });
    const admitted = await admitFamilyMemoryFromA1001(serviceRequest(owner));
    const call = (sql: string, values: unknown[]) =>
      withRlsTransaction(
        appPool,
        {
          familyId: owner.familyId,
          accountId: owner.manager.accountId,
          personId: owner.manager.personId,
          purpose: 'FAMILY_MANAGEMENT',
        },
        async (tx) => {
          try {
            await tx.query(sql, values);
            return 'allowed';
          } catch (error) {
            return {
              code: (error as { code?: string }).code,
              message: (error as Error).message,
            };
          }
        }
      );
    const blocked = {
      code: 'P0001',
      message: expect.stringContaining('FAMILY_MEMORY_POLICY_BLOCKED'),
    };
    const expectBlockedEverywhere = async () => {
      expect(
        await call(
          `SELECT * FROM app.admit_derived_memory(
             $1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10::jsonb, $11
           )`,
          [
            admitted.memoryId,
            1,
            owner.familyId,
            owner.caseId,
            owner.manager.personId,
            owner.targetPersonId,
            JSON.stringify({ state: 'KNOWN', impacted: true }),
            crypto.randomUUID(),
            0,
            JSON.stringify({
              sourceKind: 'EVIDENCE_ASSERTION',
              sourceId: owner.assertionId,
              sourceEventId: owner.eventId,
              sourceNodeCode: 'A1001',
              sourcePackageVersion: owner.scenePackageVersion,
              sourceRevision: owner.nodeRevision,
              sourceDigest: createHash('sha256')
                .update(owner.sourceContent, 'utf8')
                .digest('hex'),
              occurredTimeState: 'UNKNOWN',
              confirmationStatus: 'UNCONFIRMED',
              sourceSubjectPersonId: owner.targetPersonId,
              sourceReporterPersonId: owner.manager.personId,
              sourceFamilyId: owner.familyId,
              sourceCaseId: owner.caseId,
              actorAccountId: owner.manager.accountId,
              authorizationKind: 'TECHNICAL_USE_POLICY',
              authorizationRef: 'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL:v1',
              authorizationValidFrom: new Date(Date.now() - 60_000).toISOString(),
              authorizationValidUntil: '',
            }),
            new Date(),
          ]
        )
      ).toEqual(blocked);
      expect(
        await call('SELECT * FROM app.read_latest_derived_memory($1, $2, $3, $4, $5)', [
          admitted.memoryId,
          owner.familyId,
          owner.caseId,
          owner.manager.personId,
          owner.targetPersonId,
        ])
      ).toEqual(blocked);
      expect(
        await call('SELECT * FROM app.lock_derived_memory($1, $2, $3, $4, $5, $6)', [
          admitted.memoryId,
          1,
          owner.familyId,
          owner.caseId,
          owner.manager.personId,
          owner.targetPersonId,
        ])
      ).toEqual(blocked);
      expect(
        await call('SELECT * FROM app.read_derived_memory_links($1, $2, $3, $4, $5, $6)', [
          admitted.memoryId,
          1,
          owner.familyId,
          owner.caseId,
          owner.manager.personId,
          owner.targetPersonId,
        ])
      ).toEqual(blocked);
      expect(
        await call('SELECT * FROM app.purge_derived_memory($1, $2, $3, $4, $5, $6, $7)', [
          admitted.memoryId,
          admitted.version,
          owner.familyId,
          owner.caseId,
          owner.manager.personId,
          owner.targetPersonId,
          null,
        ])
      ).toEqual(blocked);
    };
    const restoreProvenance = async (personId: string, source: string) => {
      await admin.query(
        `UPDATE person_compliance_profiles SET verified_source = $2::provenance_source
          WHERE person_id = $1`,
        [personId, source]
      );
    };
    const { rows: profiles } = await admin.query<{ person_id: string; source: string }>(
      `SELECT person_id, verified_source::text AS source
         FROM person_compliance_profiles WHERE person_id = ANY($1::uuid[])`,
      [[owner.manager.personId, owner.targetPersonId]]
    );
    const originalSource = (personId: string) =>
      profiles.find((row) => row.person_id === personId)!.source;

    try {
      // 010 person-processing lane: the target band stays MINOR_14_17 but its
      // persisted provenance is not an authorized age source, so the shared
      // evaluator returns COMPLIANCE_AGE_UNKNOWN. Every SQL boundary must
      // consume that same decision.
      await admin.query(
        `UPDATE person_compliance_profiles SET verified_source = 'AI_HYPOTHESIS'
          WHERE person_id = $1`,
        [owner.targetPersonId]
      );
      await expectBlockedEverywhere();
      await restoreProvenance(owner.targetPersonId, originalSource(owner.targetPersonId));

      // 010 policy-only actor lane: MINORS_BLOCKED is an actor-eligibility rule
      // that also requires known age authority for the unchanged ADULT band.
      await publishFamilyMemoryTechnicalPolicy(migrator, {
        policyOverrides: { minorAccessRule: 'MINORS_BLOCKED' },
      });
      expect(
        await call('SELECT * FROM app.read_latest_derived_memory($1, $2, $3, $4, $5)', [
          admitted.memoryId,
          owner.familyId,
          owner.caseId,
          owner.manager.personId,
          owner.targetPersonId,
        ])
      ).toBe('allowed');
      await admin.query(
        `UPDATE person_compliance_profiles SET verified_source = 'AI_HYPOTHESIS'
          WHERE person_id = $1`,
        [owner.manager.personId]
      );
      await expectBlockedEverywhere();
      await restoreProvenance(owner.manager.personId, originalSource(owner.manager.personId));
    } finally {
      await restoreProvenance(owner.targetPersonId, originalSource(owner.targetPersonId));
      await restoreProvenance(owner.manager.personId, originalSource(owner.manager.personId));
      await publishFamilyMemoryTechnicalPolicy(migrator);
    }
  });

  it('rejects a family member who is not the acting manager at every SQL boundary', async () => {
    const outsider = await addBoundAdultNonManagerToFamily(
      { app, admin, close: async () => undefined },
      source.familyId,
      'db-non-manager'
    );
    const outsiderMemoryId = deriveFamilyMemoryId(
      buildFamilyMemoryIdentityKey({
        familyId: source.familyId,
        caseId: source.caseId,
        reporterPersonId: outsider.personId,
        subjectPersonId: source.targetPersonId,
        purpose: FAMILY_MEMORY_TECHNICAL_PURPOSE,
        audience: FAMILY_MEMORY_TECHNICAL_AUDIENCE,
      })
    );
    const call = (sql: string, values: unknown[]) =>
      withRlsTransaction(
        appPool,
        {
          familyId: source.familyId,
          accountId: outsider.accountId,
          personId: outsider.personId,
          purpose: 'FAMILY_MANAGEMENT',
        },
        async (tx) => {
          try {
            await tx.query(sql, values);
            return 'allowed';
          } catch (error) {
            return (error as { code?: string }).code;
          }
        }
      );

    // Without the verified-actor binding these reads would return an empty set
    // for the non-manager's own identity instead of refusing the operation.
    expect(
      await call('SELECT * FROM app.read_latest_derived_memory($1, $2, $3, $4, $5)', [
        outsiderMemoryId,
        source.familyId,
        source.caseId,
        outsider.personId,
        source.targetPersonId,
      ])
    ).toBe('42501');
    expect(
      await call('SELECT * FROM app.lock_derived_memory($1, $2, $3, $4, $5, $6)', [
        outsiderMemoryId,
        1,
        source.familyId,
        source.caseId,
        outsider.personId,
        source.targetPersonId,
      ])
    ).toBe('42501');
    expect(
      await call('SELECT * FROM app.read_derived_memory_links($1, $2, $3, $4, $5, $6)', [
        outsiderMemoryId,
        1,
        source.familyId,
        source.caseId,
        outsider.personId,
        source.targetPersonId,
      ])
    ).toBe('42501');
    expect(
      await call('SELECT * FROM app.purge_derived_memory($1, $2, $3, $4, $5, $6, $7)', [
        outsiderMemoryId,
        1,
        source.familyId,
        source.caseId,
        outsider.personId,
        source.targetPersonId,
        null,
      ])
    ).toBe('42501');
  });
});

describe('Slice 34 Group A — concurrency and version consistency', () => {
  it('serializes concurrent admissions behind the real owner lock order', async () => {
    const concurrent = await createA1001OwnerSource(app, admin, migrator, 'lock-wait', {
      publishMemoryPolicy: true,
    });
    const blocker = new pg.Client({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
    await blocker.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query(
        `SELECT id FROM families WHERE id = $1 FOR UPDATE`,
        [concurrent.familyId]
      );

      const pending = admitFamilyMemoryFromA1001(serviceRequest(concurrent));
      let observed: { wait_event_type: string | null } | undefined;
      for (let attempt = 0; attempt < 200 && !observed; attempt += 1) {
        const { rows } = await admin.query(
          `SELECT wait_event_type FROM pg_stat_activity
            WHERE datname = current_database()
              AND state = 'active'
              AND wait_event_type = 'Lock'
              AND (query LIKE '%FROM families%' OR query LIKE '%derived_memories%')
            LIMIT 1`
        );
        observed = rows[0];
        if (!observed) await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(observed?.wait_event_type).toBe('Lock');

      await blocker.query('COMMIT');
      const result = await pending;
      expect(result.inserted).toBe(true);
    } finally {
      await blocker.end().catch(() => undefined);
    }
  });

  it('takes the exact source lock before the version row so a held source blocks purge', async () => {
    const locked = await createA1001OwnerSource(app, admin, migrator, 'purge-source-lock', {
      publishMemoryPolicy: true,
    });
    const admitted = await admitFamilyMemoryFromA1001(serviceRequest(locked));

    // The adverse interleaving: a second app-role transaction still holds the
    // exact authorized A1001 assertion row while purge tries to commit.
    const holder = await beginAppTransaction(locked);
    try {
      const { rows } = await holder.query(
        'SELECT id FROM assertions WHERE id = $1 FOR UPDATE',
        [locked.assertionId]
      );
      expect(rows).toHaveLength(1);

      await expect(
        purgeFamilyMemoryForTechnicalDeletion(
          serviceRequest(locked, { memoryId: admitted.memoryId, version: admitted.version })
        )
      ).rejects.toMatchObject({ code: '55P03' });
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      holder.release(true);
    }

    const { rows: state } = await admin.query(
      'SELECT state, purged_at FROM derived_memories WHERE memory_id = $1',
      [admitted.memoryId]
    );
    expect(state).toEqual([{ state: 'CURRENT', purged_at: null }]);
    const { rows: links } = await admin.query(
      'SELECT count(*)::int AS n FROM memory_source_links WHERE memory_id = $1',
      [admitted.memoryId]
    );
    expect(links[0].n).toBe(1);
  });

  it('admits exactly one generation and rejects a stale expected version', async () => {
    const race = await createA1001OwnerSource(app, admin, migrator, 'race', {
      publishMemoryPolicy: true,
    });
    const [left, right] = await Promise.all([
      admitFamilyMemoryFromA1001(serviceRequest(race)),
      admitFamilyMemoryFromA1001(serviceRequest(race)),
    ]);
    expect([left.inserted, right.inserted].filter(Boolean)).toHaveLength(1);
    expect(left.memoryId).toBe(right.memoryId);
    expect(left.version).toBe(1);
    expect(right.version).toBe(1);

    try {
      await admitFamilyMemoryFromA1001(
        serviceRequest(race, { expectedVersion: 5 })
      );
      throw new Error('expected version conflict');
    } catch (error) {
      expect(error).toBeInstanceOf(FamilyMemoryError);
      expect((error as FamilyMemoryError).code).toBe('FAMILY_MEMORY_VERSION_CONFLICT');
    }

    const { rows } = await admin.query(
      'SELECT count(*)::int AS n FROM derived_memories WHERE case_id = $1',
      [race.caseId]
    );
    expect(rows[0].n).toBe(1);
    const read = await readFamilyMemoryProjection(serviceRequest(race));
    expect(read.projection!.version).toBe(1);
  });
});

describe('Slice 34 Group A — genuine 003 validity and both winner orders', () => {
  it('treats a real 003 bounded validity interval as current only inside the window', async () => {
    const prepared = await prepareA1001OwnerScene(app, migrator, 'validity-window');
    const target: EvidenceTarget = prepared;
    const context = {
      familyId: target.familyId,
      accountId: target.manager.accountId,
      personId: target.manager.personId,
      purpose: 'FAMILY_MANAGEMENT',
    };
    const now = Date.now();
    const bounded = await withRlsTransaction(appPool, context, (tx) =>
      recordStatement(
        tx,
        evidenceWriter(target),
        statementDraft(target, {
          impacted: true,
          validFrom: new Date(now - 1_000),
          validUntil: new Date(now + 1_200),
        })
      )
    );
    const future = await withRlsTransaction(appPool, context, (tx) =>
      recordStatement(
        tx,
        evidenceWriter(target),
        statementDraft(target, {
          impacted: false,
          validFrom: new Date(now + 3_600_000),
        })
      )
    );

    const readCurrent = () =>
      withRlsTransaction(appPool, context, async (tx) => ({
        ids: (await findCurrentA1001SleepStatements(tx, target.caseId)).map((row) => row.id),
        locked: await lockCurrentA1001SourceAssertion(tx, {
          familyId: target.familyId,
          caseId: target.caseId,
          assertionId: bounded.id,
          subjectPersonId: target.targetPersonId,
          reporterPersonId: target.manager.personId,
        }),
      }));

    const inside = await readCurrent();
    expect(inside.ids).toEqual([bounded.id]);
    expect(inside.locked?.id).toBe(bounded.id);
    expect(inside.ids).not.toContain(future.id);

    await new Promise((resolve) => setTimeout(resolve, 1_400));
    const after = await readCurrent();
    expect(after.ids).toEqual([]);
    expect(after.locked).toBeNull();
  });

  it('lets the real 003 mutation win first: observed blocking then a closed rejection', async () => {
    const race = await createA1001OwnerSource(app, admin, migrator, 'winner-mutation-first', {
      publishMemoryPolicy: true,
    });
    const client = await beginAppTransaction(race);
    try {
      await recordStatement(
        client,
        evidenceWriter(race),
        statementDraft(race, { impacted: false, supersedesId: race.assertionId })
      );

      const pending = admitFamilyMemoryFromA1001(serviceRequest(race));
      await waitForBlockedStatements(1);
      await client.query('COMMIT');

      let failure: unknown;
      try {
        await pending;
      } catch (error) {
        failure = error;
      }
      // The newer owner statement is genuinely current but carries no A1001
      // completion event, so admission fails closed before any write.
      expect(failure).toBeInstanceOf(FamilyMemoryError);
      expect((failure as FamilyMemoryError).code).toBe(
        'FAMILY_MEMORY_SOURCE_EVENT_MISMATCH'
      );
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }

    const { rows } = await admin.query(
      'SELECT count(*)::int AS n FROM derived_memories WHERE case_id = $1',
      [race.caseId]
    );
    expect(rows[0].n).toBe(0);
  });

  it('lets admission win first while a real 003 conflict assignment blocks, then serves STALE', async () => {
    const race = await createA1001OwnerSource(app, admin, migrator, 'winner-admission-first', {
      publishMemoryPolicy: true,
    });
    let client: pg.PoolClient | undefined;
    let mutationWork: Promise<void> | undefined;
    await migrator.query('BEGIN');
    try {
      await migrator.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        ['FAMILY_MEMORY_FOUNDATION_A_TECHNICAL' + String.fromCharCode(31) + 'v1']
      );
      const pending = admitFamilyMemoryFromA1001(serviceRequest(race));
      await waitForBlockedStatements(1, '%pg_advisory_xact_lock_shared%');

      client = await beginAppTransaction(race);
      const appClient = client;
      mutationWork = (async () => {
        const competing = await recordStatement(
          appClient,
          evidenceWriter(race),
          statementDraft(race, { impacted: false })
        );
        await assignConflictGroup(appClient, evidenceWriter(race), [
          { kind: 'ASSERTION' as const, id: race.assertionId },
          { kind: 'ASSERTION' as const, id: competing.id },
        ]);
      })();
      await waitForBlockedStatements(2);

      await migrator.query('COMMIT');
      const admitted = await pending;
      expect(admitted.inserted).toBe(true);
      await mutationWork;
      await client.query('COMMIT');
      client.release();
      client = undefined;

      const read = await readFamilyMemoryProjection(serviceRequest(race));
      expect(read.status).toBe('STALE');
      const { rows: memories } = await admin.query(
        'SELECT state, version FROM derived_memories WHERE memory_id = $1',
        [admitted.memoryId]
      );
      expect(memories).toEqual([{ state: 'CURRENT', version: 1 }]);
      const { rows: links } = await admin.query(
        'SELECT source_id FROM memory_source_links WHERE memory_id = $1',
        [admitted.memoryId]
      );
      expect(links).toEqual([{ source_id: race.assertionId }]);
    } finally {
      if (client) {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
      await migrator.query('ROLLBACK').catch(() => undefined);
    }
  });
});
