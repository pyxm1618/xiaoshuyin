import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { buildApp } from '../../apps/server/api/src/app.js';
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import { recordStatement } from '@xiaoshuyin/domain';
import { createAdminPool } from '../setup/db.js';
import { createFamilyMemoryTestDatabase } from '../setup/family-memory-database.js';
import {
  FAMILY_MEMORY_TECHNICAL_PURPOSE,
  FAMILY_MEMORY_TECHNICAL_AUDIENCE,
  FAMILY_MEMORY_TECHNICAL_FIXTURE,
  publishFamilyMemoryTechnicalPolicy,
} from '../support/family-memory-technical-scope.js';
import {
  createA1001OwnerSource,
  getScene,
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

beforeAll(async () => {
  closeDatabase = await createFamilyMemoryTestDatabase();
  app = await buildApp();
  await app.ready();
  admin = createAdminPool();
  appPool = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
  migrator = new pg.Client({ connectionString: process.env['MIGRATION_DATABASE_URL'] });
  await migrator.connect();
});

afterAll(async () => {
  await migrator?.end().catch(() => undefined);
  await appPool?.end().catch(() => undefined);
  await admin?.end().catch(() => undefined);
  await app?.close().catch(() => undefined);
  await closeDatabase?.();
});

function serviceRequest(source: FamilyMemoryOwnerSource, overrides: Record<string, unknown> = {}) {
  return {
    pool: appPool,
    actor: { accountId: source.manager.accountId, personId: source.manager.personId },
    authorizationHeader: `Bearer ${source.manager.token}`,
    sessionSecret: process.env['SESSION_SECRET']!,
    caseId: source.caseId,
    targetPersonId: source.targetPersonId,
    ...overrides,
  };
}

async function expectFamilyMemoryCode(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(FamilyMemoryError);
    expect((error as FamilyMemoryError).code).toBe(code);
    return;
  }
  throw new Error(`expected FamilyMemoryError ${code}`);
}

describe('Slice 34 Group A — real A1001 owner source', () => {
  it('blocks admission when only the A1001 assessment policy exists', async () => {
    const source = await createA1001OwnerSource(app, admin, migrator, 'no-memory-policy', {
      publishMemoryPolicy: false,
    });
    await expectFamilyMemoryCode(
      admitFamilyMemoryFromA1001(serviceRequest(source)),
      'FAMILY_MEMORY_POLICY_BLOCKED'
    );

    const { rows } = await admin.query(
      'SELECT count(*)::int AS n FROM derived_memories WHERE case_id = $1',
      [source.caseId]
    );
    expect(rows[0].n).toBe(0);
  });

  it('persists exactly one lawful generation and a source-free projection', async () => {
    await publishFamilyMemoryTechnicalPolicy(migrator);
    const source = await createA1001OwnerSource(app, admin, migrator, 'positive');
    const caseBefore = await admin.query(
      'SELECT version, status, phase FROM cases WHERE id = $1',
      [source.caseId]
    );

    const admission = await admitFamilyMemoryFromA1001(serviceRequest(source));
    expect(admission.inserted).toBe(true);
    expect(admission.version).toBe(1);
    expect(admission.state).toBe('CURRENT');

    const { rows: memories } = await admin.query(
      `SELECT * FROM derived_memories WHERE case_id = $1`,
      [source.caseId]
    );
    expect(memories).toHaveLength(1);
    expect(memories[0]).toMatchObject({
      memory_id: admission.memoryId,
      version: 1,
      family_id: source.familyId,
      case_id: source.caseId,
      reporter_person_id: source.manager.personId,
      subject_person_id: source.targetPersonId,
      logical_type: 'REPORTED_SLEEP_IMPACT',
      generated_by: 'SERVER_LOCAL_DETERMINISTIC',
      purpose: FAMILY_MEMORY_TECHNICAL_PURPOSE,
      audience: FAMILY_MEMORY_TECHNICAL_AUDIENCE,
      state: 'CURRENT',
    });
    expect(memories[0].content).toMatchObject({ state: 'KNOWN', impacted: true });
    expect(memories[0].confidence).toBeNull();

    const { rows: links } = await admin.query(
      'SELECT * FROM memory_source_links WHERE memory_id = $1',
      [admission.memoryId]
    );
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      source_kind: 'EVIDENCE_ASSERTION',
      source_id: source.assertionId,
      source_event_id: source.eventId,
      source_node_code: 'A1001',
      source_package_version: source.scenePackageVersion,
      source_node_revision: source.nodeRevision,
      source_occurred_time_state: 'UNKNOWN',
      source_confirmation_status: 'UNCONFIRMED',
      subject_person_id: source.targetPersonId,
      reporter_person_id: source.manager.personId,
    });

    const read = await readFamilyMemoryProjection(serviceRequest(source));
    expect(read.status).toBe('PRESENT');
    expect(read.projection).toMatchObject({
      logicalType: 'REPORTED_SLEEP_IMPACT',
      state: 'KNOWN',
      impacted: true,
      reportSemantics: 'UNCONFIRMED',
      occurrenceTimeState: 'UNKNOWN',
      memoryId: admission.memoryId,
      version: 1,
      generatedBy: 'SERVER_LOCAL_DETERMINISTIC',
      generationRevision: 'v1',
    });
    const serialized = JSON.stringify(read.projection);
    expect(serialized).not.toContain(source.assertionId);
    expect(serialized).not.toContain(source.eventId);
    expect(serialized).not.toContain(source.manager.personId);
    expect(serialized).not.toContain(source.targetPersonId);
    expect(serialized).not.toContain('DUA:v1:a1001.impact.sleep');
    expect(serialized).not.toContain(source.sourceContent);

    const repeat = await admitFamilyMemoryFromA1001(serviceRequest(source));
    expect(repeat.inserted).toBe(false);
    expect(repeat.memoryId).toBe(admission.memoryId);
    expect(repeat.version).toBe(1);
    const { rows: after } = await admin.query(
      'SELECT count(*)::int AS n FROM derived_memories WHERE case_id = $1',
      [source.caseId]
    );
    expect(after[0].n).toBe(1);

    const { rows: facts } = await admin.query(
      `SELECT count(*)::int AS n FROM assertions WHERE case_id = $1 AND kind = 'FACT'`,
      [source.caseId]
    );
    expect(facts[0].n).toBe(0);

    const { rows: caseRows } = await admin.query(
      'SELECT version, status, phase FROM cases WHERE id = $1',
      [source.caseId]
    );
    expect(caseRows[0]).toEqual(caseBefore.rows[0]);
  });

  it('rejects wrong event, wrong source, and ambiguous current sources', async () => {
    const source = await createA1001OwnerSource(app, admin, migrator, 'negative-binding', {
      publishMemoryPolicy: true,
    });
    await expectFamilyMemoryCode(
      admitFamilyMemoryFromA1001(
        serviceRequest(source, { eventId: crypto.randomUUID() })
      ),
      'FAMILY_MEMORY_SOURCE_EVENT_MISMATCH'
    );
    await expectFamilyMemoryCode(
      admitFamilyMemoryFromA1001(
        serviceRequest(source, { assertionId: crypto.randomUUID() })
      ),
      'FAMILY_MEMORY_SOURCE_NOT_FOUND'
    );

    const ambiguous = await createA1001OwnerSource(app, admin, migrator, 'ambiguous', {
      publishMemoryPolicy: true,
    });
    await withRlsTransaction(
      appPool,
      {
        familyId: ambiguous.familyId,
        accountId: ambiguous.manager.accountId,
        personId: ambiguous.manager.personId,
        purpose: 'FAMILY_MANAGEMENT',
      },
      (tx) =>
        recordStatement(
          tx,
          {
            familyId: ambiguous.familyId,
            caseId: ambiguous.caseId,
            actorAccountId: ambiguous.manager.accountId,
            actorPersonId: ambiguous.manager.personId,
            purpose: 'FAMILY_MANAGEMENT',
          },
          {
            subjectPersonId: ambiguous.targetPersonId,
            sourceKind: 'OTHER_MEMBER_RELAY',
            sourcePersonId: ambiguous.manager.personId,
            occurredTimeState: 'UNKNOWN',
            confirmationStatus: 'UNCONFIRMED',
            content: 'DUA:v1:a1001.impact.sleep:{"state":"KNOWN","impacted":false}',
          }
        )
    );
    await expectFamilyMemoryCode(
      admitFamilyMemoryFromA1001(serviceRequest(ambiguous)),
      'FAMILY_MEMORY_SOURCE_AMBIGUOUS'
    );
  });

  it('keeps a lawful historical projection at 2 months, 2 years and 5 years', async () => {
    const source = await createA1001OwnerSource(app, admin, migrator, 'horizons', {
      publishMemoryPolicy: true,
    });
    const admission = await admitFamilyMemoryFromA1001(serviceRequest(source));
    const createdAt = new Date(admission.createdAt);

    for (const [label, months] of [
      ['2 months', 2],
      ['2 years', 24],
      ['5 years', 60],
    ] as const) {
      const asOf = new Date(createdAt);
      asOf.setUTCMonth(asOf.getUTCMonth() + months);
      const read = await readFamilyMemoryProjection(serviceRequest(source, { asOf }));
      expect(read.status, label).toBe('PRESENT');
      expect(read.projection!.memoryId).toBe(admission.memoryId);
    }
  });

  it('immediately stops serving an old generation after a real 003 successor', async () => {
    const source = await createA1001OwnerSource(app, admin, migrator, 'superseded', {
      publishMemoryPolicy: true,
    });
    const admission = await admitFamilyMemoryFromA1001(serviceRequest(source));
    expect((await readFamilyMemoryProjection(serviceRequest(source))).status).toBe('PRESENT');

    const successor = await withRlsTransaction(
      appPool,
      {
        familyId: source.familyId,
        accountId: source.manager.accountId,
        personId: source.manager.personId,
        purpose: 'FAMILY_MANAGEMENT',
      },
      (tx) =>
        recordStatement(
          tx,
          {
            familyId: source.familyId,
            caseId: source.caseId,
            actorAccountId: source.manager.accountId,
            actorPersonId: source.manager.personId,
            purpose: 'FAMILY_MANAGEMENT',
          },
          {
            subjectPersonId: source.targetPersonId,
            sourceKind: 'OTHER_MEMBER_RELAY',
            sourcePersonId: source.manager.personId,
            occurredTimeState: 'UNKNOWN',
            confirmationStatus: 'UNCONFIRMED',
            supersedesId: source.assertionId,
            content: 'DUA:v1:a1001.impact.sleep:{"state":"KNOWN","impacted":false}',
          }
        )
    );
    expect(successor.id).not.toBe(source.assertionId);

    const read = await readFamilyMemoryProjection(serviceRequest(source));
    expect(read.status).toBe('STALE');
    expect(read.projection).toBeUndefined();

    await expectFamilyMemoryCode(
      admitFamilyMemoryFromA1001(serviceRequest(source)),
      'FAMILY_MEMORY_SOURCE_UNAVAILABLE'
    );
    // A's fence denies serving/admission without claiming B's atomic
    // invalidation propagation: exactly one generation remains, still bound to
    // the superseded source, and no replacement was created.
    const { rows } = await admin.query(
      'SELECT state, version FROM derived_memories WHERE memory_id = $1',
      [admission.memoryId]
    );
    expect(rows).toEqual([{ state: 'CURRENT', version: 1 }]);
    const { rows: boundLinks } = await admin.query(
      'SELECT source_id FROM memory_source_links WHERE memory_id = $1',
      [admission.memoryId]
    );
    expect(boundLinks).toEqual([{ source_id: source.assertionId }]);
  });

  it('denies a read after the independent technical policy window lapses', async () => {
    const source = await createA1001OwnerSource(app, admin, migrator, 'policy-expiry', {
      publishMemoryPolicy: true,
    });
    await admitFamilyMemoryFromA1001(serviceRequest(source));

    const future = new Date(Date.now() + 3_600_000);
    await publishFamilyMemoryTechnicalPolicy(migrator, { effectiveFrom: future });
    const afterWindow = new Date(future.getTime() + 3_600_000);
    await expectFamilyMemoryCode(
      readFamilyMemoryProjection(serviceRequest(source, { asOf: afterWindow })),
      'FAMILY_MEMORY_POLICY_STALE'
    );

    const current = await readFamilyMemoryProjection(serviceRequest(source));
    expect(current.status).toBe('PRESENT');
  });

  it('purges only its own copies and never revives content from an old candidate', async () => {
    const source = await createA1001OwnerSource(app, admin, migrator, 'purge', {
      publishMemoryPolicy: true,
    });
    const other = await createA1001OwnerSource(app, admin, migrator, 'purge-unrelated', {
      publishMemoryPolicy: true,
    });
    await publishFamilyMemoryTechnicalPolicy(migrator);
    const target = await admitFamilyMemoryFromA1001(serviceRequest(source));
    const untouched = await admitFamilyMemoryFromA1001(serviceRequest(other));

    const purged = await purgeFamilyMemoryForTechnicalDeletion(
      serviceRequest(source, { memoryId: target.memoryId, version: target.version })
    );
    expect(purged.purged).toBe(true);
    expect(purged.deletedLinks).toBe(1);

    const { rows: rows } = await admin.query(
      'SELECT state, content, purged_at FROM derived_memories WHERE memory_id = $1',
      [target.memoryId]
    );
    expect(rows[0].state).toBe('PURGED');
    expect(rows[0].content).toEqual({ purged: true });
    expect(rows[0].purged_at).not.toBeNull();
    const { rows: links } = await admin.query(
      'SELECT count(*)::int AS n FROM memory_source_links WHERE memory_id = $1',
      [target.memoryId]
    );
    expect(links[0].n).toBe(0);

    expect((await readFamilyMemoryProjection(serviceRequest(source))).status).toBe('STALE');
    const repeat = await admitFamilyMemoryFromA1001(serviceRequest(source));
    expect(repeat.inserted).toBe(false);
    expect(repeat.state).toBe('PURGED');
    const { rows: noRevive } = await admin.query(
      'SELECT content FROM derived_memories WHERE memory_id = $1',
      [target.memoryId]
    );
    expect(noRevive[0].content).toEqual({ purged: true });

    const otherRead = await readFamilyMemoryProjection(serviceRequest(other));
    expect(otherRead.status).toBe('PRESENT');
    expect(otherRead.projection!.memoryId).toBe(untouched.memoryId);
  });

  it('refuses a wrong target and a cross-family Case before source access', async () => {
    const source = await createA1001OwnerSource(app, admin, migrator, 'wrong-scope', {
      publishMemoryPolicy: true,
    });
    await admitFamilyMemoryFromA1001(serviceRequest(source));

    try {
      await readFamilyMemoryProjection(
        serviceRequest(source, { targetPersonId: crypto.randomUUID() })
      );
      throw new Error('expected target scope denial');
    } catch (error) {
      expect((error as { code?: string }).code).toBe('TARGET_SCOPE_INVALID');
    }

    const foreign = await createA1001OwnerSource(app, admin, migrator, 'foreign-case', {
      publishMemoryPolicy: true,
    });
    try {
      await readFamilyMemoryProjection(
        serviceRequest(foreign, { caseId: source.caseId })
      );
      throw new Error('expected cross-family denial');
    } catch (error) {
      expect((error as { code?: string }).code).toBe('CASE_NOT_FOUND');
    }
  });

  it('does not leave a blocked or unresolved source as usable Memory', async () => {
    const unresolved = await createA1001OwnerSource(app, admin, migrator, 'unresolved', {
      sleepState: 'UNKNOWN',
      publishMemoryPolicy: true,
    });
    await expectFamilyMemoryCode(
      admitFamilyMemoryFromA1001(serviceRequest(unresolved)),
      'FAMILY_MEMORY_SOURCE_UNAVAILABLE'
    );

    const scene = await getScene(app, unresolved.manager.token, unresolved.caseId);
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A1001')?.status).toBe('COMPLETED');
    const { rows } = await admin.query(
      `SELECT count(*)::int AS n FROM assertions
        WHERE case_id = $1 AND content LIKE 'DUA:v1:a1001.impact.sleep:%'`,
      [unresolved.caseId]
    );
    expect(rows[0].n).toBe(1);
  });
});
