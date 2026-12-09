import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { buildApp } from '../../apps/server/api/src/app.js';
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import { createAdminPool } from '../setup/db.js';
import { createFamilyMemoryTestDatabase } from '../setup/family-memory-database.js';
import {
  publishFamilyMemoryTechnicalPolicy,
} from '../support/family-memory-technical-scope.js';
import {
  createA1001OwnerSource,
  type FamilyMemoryOwnerSource,
} from '../support/family-memory-owner-source.js';
import {
  FamilyMemoryError,
  admitFamilyMemoryFromA1001,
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
    expect(appGrants).toEqual([{ table_name: 'derived_memories', privilege_type: 'SELECT' }]);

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
          AND p.proname IN ('admit_derived_memory', 'purge_derived_memory')
        ORDER BY p.proname`
    );
    expect(functions.map((row) => row.proname)).toEqual([
      'admit_derived_memory',
      'purge_derived_memory',
    ]);
    for (const fn of functions) {
      expect(fn.prosecdef).toBe(true);
      expect(fn.owner).toBe('xiaoshuyin_migrator');
      expect(fn.app_exec).toBe(true);
      expect(fn.public_exec).toBe(false);
    }
  });

  it('shows owner rows only to the exact reporting actor in the exact family', async () => {
    const admission = await admitFamilyMemoryFromA1001(serviceRequest(source));
    const ownRows = await withRlsTransaction(
      appPool,
      {
        familyId: source.familyId,
        accountId: source.manager.accountId,
        personId: source.manager.personId,
        purpose: 'FAMILY_MANAGEMENT',
      },
      async (tx) => (await tx.query('SELECT memory_id FROM derived_memories')).rows
    );
    expect(ownRows.map((row: { memory_id: string }) => row.memory_id)).toEqual([
      admission.memoryId,
    ]);

    const foreignRows = await withRlsTransaction(
      appPool,
      {
        familyId: other.familyId,
        accountId: other.manager.accountId,
        personId: other.manager.personId,
        purpose: 'FAMILY_MANAGEMENT',
      },
      async (tx) =>
        (await tx.query('SELECT memory_id FROM derived_memories WHERE family_id = $1', [
          source.familyId,
        ])).rows
    );
    expect(foreignRows).toEqual([]);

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
