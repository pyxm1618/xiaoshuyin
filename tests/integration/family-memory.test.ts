import { buildIntakeFixtureApp, readIntakePublicationRef } from '../support/intake-publication.js';
import { updateHistoricalClosedCase } from '../setup/db.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import { assignConflictGroup, recordStatement, SafetyError } from '@xiaoshuyin/domain';
import { createAdminPool } from '../setup/db.js';
import { commandHeaders } from '../setup/api.js';
import { createFamilyMemoryTestDatabase } from '../setup/family-memory-database.js';
import { addBoundAdultNonManagerToFamily } from '../setup/participation.js';
import {
  DIGITAL_USE_SUPPLEMENTAL_ASSESSMENT,
  PurposeScopedConsentError,
  getCurrentPurposeScopedConsentDecision,
  recordPurposeScopedConsentDecision,
  type RecordPurposeScopedConsentDecisionInput,
} from '../../packages/compliance/src/supplemental-consent.js';
import {
  APPROVED_SUPPLEMENTAL_ASSESSMENT_DISCLOSURE_AUTHORITY,
  CURRENT_SUPPLEMENTAL_ASSESSMENT_DISCLOSURE,
} from '../../packages/compliance/src/supplemental-assessment-disclosure.js';
import {
  FAMILY_MEMORY_TECHNICAL_PURPOSE,
  FAMILY_MEMORY_TECHNICAL_AUDIENCE,
  FAMILY_MEMORY_TECHNICAL_FIXTURE,
  publishFamilyMemoryTechnicalPolicy,
} from '../support/family-memory-technical-scope.js';
import {
  a1001ResponseForTest,
  completeA1001Node,
  createA1001OwnerSource,
  getScene,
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

beforeAll(async () => {
  closeDatabase = await createFamilyMemoryTestDatabase();
  app = await buildIntakeFixtureApp();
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

const CONSENT_PEPPER =
  process.env['EVIDENCE_HASH_PEPPER'] ?? 'test-evidence-hash-pepper-fixture';
const CONSENT_CONFIRMATION_HASH = 'b'.repeat(64);

function consentInput(
  source: FamilyMemoryOwnerSource,
  overrides: Partial<RecordPurposeScopedConsentDecisionInput> = {}
): RecordPurposeScopedConsentDecisionInput {
  return {
    familyId: source.familyId,
    caseId: source.caseId,
    actor: { accountId: source.manager.accountId, personId: source.manager.personId },
    purpose: DIGITAL_USE_SUPPLEMENTAL_ASSESSMENT,
    decision: 'GRANTED',
    expectedVersion: null,
    disclosure: {
      reference: CURRENT_SUPPLEMENTAL_ASSESSMENT_DISCLOSURE.reference,
      version: CURRENT_SUPPLEMENTAL_ASSESSMENT_DISCLOSURE.version,
      hash: CURRENT_SUPPLEMENTAL_ASSESSMENT_DISCLOSURE.hash,
    },
    confirmationStatementHash: CONSENT_CONFIRMATION_HASH,
    sceneAuthorization: { nodeCode: '01004', verified: true },
    evidence: { clientIp: '203.0.113.9', userAgent: 'family-memory-owner-seam/1.0', pepper: CONSENT_PEPPER },
    ...overrides,
  };
}

function recordConsent(
  source: FamilyMemoryOwnerSource,
  overrides: Partial<RecordPurposeScopedConsentDecisionInput> = {}
) {
  return withRlsTransaction(
    appPool,
    {
      familyId: source.familyId,
      accountId: source.manager.accountId,
      personId: source.manager.personId,
      purpose: 'DIGITAL_USE_ASSESSMENT',
    },
    (tx) =>
      recordPurposeScopedConsentDecision(
        tx,
        consentInput(source, overrides),
        APPROVED_SUPPLEMENTAL_ASSESSMENT_DISCLOSURE_AUTHORITY
      )
  );
}

function currentConsent(
  source: FamilyMemoryOwnerSource,
  actor: { accountId: string; personId: string } = {
    accountId: source.manager.accountId,
    personId: source.manager.personId,
  }
) {
  return withRlsTransaction(
    appPool,
    { familyId: source.familyId, ...actor, purpose: 'DIGITAL_USE_ASSESSMENT' },
    (tx) =>
      getCurrentPurposeScopedConsentDecision(tx, {
        familyId: source.familyId,
        caseId: source.caseId,
        actor,
        purpose: DIGITAL_USE_SUPPLEMENTAL_ASSESSMENT,
      })
  );
}

async function expectConsentCode(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toSatisfy(
    (error: unknown) => error instanceof PurposeScopedConsentError && error.code === code
  );
}

function serviceRequestForPrepared(
  prepared: Awaited<ReturnType<typeof prepareA1001OwnerScene>>
) {
  return {
    pool: appPool,
    actor: { accountId: prepared.manager.accountId, personId: prepared.manager.personId },
    authorizationHeader: `Bearer ${prepared.manager.token}`,
    sessionSecret: process.env['SESSION_SECRET']!,
    caseId: prepared.caseId,
    targetPersonId: prepared.targetPersonId,
  };
}

async function recordA1001Statement(
  source: FamilyMemoryOwnerSource,
  input: {
    content: string;
    supersedesId?: string;
  }
) {
  return withRlsTransaction(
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
          ...(input.supersedesId === undefined ? {} : { supersedesId: input.supersedesId }),
          content: input.content,
        }
      )
  );
}

async function recordA1001Successor(source: FamilyMemoryOwnerSource, impacted: boolean) {
  return recordA1001Statement(source, {
    supersedesId: source.assertionId,
    content: `DUA:v1:a1001.impact.sleep:${JSON.stringify({ state: 'KNOWN', impacted })}`,
  });
}

async function recordA1001Conflict(source: FamilyMemoryOwnerSource) {
  const competing = await recordA1001Statement(source, {
    content: 'DUA:v1:a1001.impact.sleep:{"state":"KNOWN","impacted":false}',
  });
  await withRlsTransaction(
    appPool,
    {
      familyId: source.familyId,
      accountId: source.manager.accountId,
      personId: source.manager.personId,
      purpose: 'FAMILY_MANAGEMENT',
    },
    (tx) =>
      assignConflictGroup(
        tx,
        {
          familyId: source.familyId,
          caseId: source.caseId,
          actorAccountId: source.manager.accountId,
          actorPersonId: source.manager.personId,
          purpose: 'FAMILY_MANAGEMENT',
        },
        [
          { kind: 'ASSERTION', id: source.assertionId },
          { kind: 'ASSERTION', id: competing.id },
        ]
      )
  );
  return competing;
}

const HORIZONS = [
  ['2 months', 2],
  ['2 years', 24],
  ['5 years', 60],
] as const;

function monthsAfter(date: Date, months: number): Date {
  const shifted = new Date(date);
  shifted.setUTCMonth(shifted.getUTCMonth() + months);
  return shifted;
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

  it('discriminates the real 01004 Consent owner by version, purpose, subject and revocation', async () => {
    // Runs before any A-TECH-v1 policy publication: the real 01004 grant alone
    // must never supply Memory permission.
    const source = await createA1001OwnerSource(app, admin, migrator, 'consent-owner', {
      publishMemoryPolicy: false,
    });

    const granted = await recordConsent(source);
    expect(granted).toMatchObject({
      decision: 'GRANTED',
      version: 1,
      supersedesId: null,
      decisionActorPersonId: source.manager.personId,
    });
    expect(await currentConsent(source)).toMatchObject({
      consentRecordId: granted.consentRecordId,
      decision: 'GRANTED',
      version: 1,
    });

    await expectFamilyMemoryCode(
      admitFamilyMemoryFromA1001(serviceRequest(source)),
      'FAMILY_MEMORY_POLICY_BLOCKED'
    );

    const sibling = await addBoundAdultNonManagerToFamily(
      { app, admin, close: async () => undefined },
      source.familyId,
      'consent-owner-sibling'
    );
    expect(
      await currentConsent(source, {
        accountId: sibling.accountId,
        personId: sibling.personId,
      })
    ).toBeNull();
    expect(await currentConsent(source)).toMatchObject({ decision: 'GRANTED', version: 1 });

    await expectConsentCode(
      recordConsent(source, { expectedVersion: 7, decision: 'REVOKED' }),
      'CONSENT_STALE_VERSION'
    );
    await expectConsentCode(
      recordConsent(source, { expectedVersion: 1, decision: 'DECLINED' }),
      'CONSENT_DECISION_CONFLICT'
    );
    await expectConsentCode(
      recordConsent(source, { targetPersonId: source.targetPersonId } as never),
      'CONSENT_INPUT_INVALID'
    );
    await expectConsentCode(
      recordConsent(source, { purpose: 'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL' } as never),
      'CONSENT_PURPOSE_UNSUPPORTED'
    );
    await expectConsentCode(
      recordConsent(source, {
        disclosure: { reference: 'not-approved', version: 'v1', hash: 'a'.repeat(64) },
      }),
      'CONSENT_DISCLOSURE_NOT_APPROVED'
    );

    const revoked = await recordConsent(source, { expectedVersion: 1, decision: 'REVOKED' });
    expect(revoked).toMatchObject({
      decision: 'REVOKED',
      version: 2,
      supersedesId: granted.consentRecordId,
    });
    expect(await currentConsent(source)).toMatchObject({ decision: 'REVOKED', version: 2 });
    await expectConsentCode(
      recordConsent(source, { expectedVersion: 1, decision: 'REVOKED' }),
      'CONSENT_STALE_VERSION'
    );
    await expectConsentCode(
      recordConsent(source, { expectedVersion: 2, decision: 'GRANTED' }),
      'CONSENT_DECISION_CONFLICT'
    );

    // Memory permission comes only from the independent A-TECH-v1 technical
    // policy; a revoked 01004 decision neither blocks nor revives it.
    await publishFamilyMemoryTechnicalPolicy(migrator);
    const admission = await admitFamilyMemoryFromA1001(serviceRequest(source));
    expect(admission.inserted).toBe(true);
    expect(await currentConsent(source)).toMatchObject({ decision: 'REVOKED', version: 2 });
    expect((await readFamilyMemoryProjection(serviceRequest(source))).status).toBe('PRESENT');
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

  it('denies superseded, conflicted and policy-expired history at every horizon', async () => {
    const superseded = await createA1001OwnerSource(app, admin, migrator, 'horizon-superseded', {
      publishMemoryPolicy: true,
    });
    const admission = await admitFamilyMemoryFromA1001(serviceRequest(superseded));
    const createdAt = new Date(admission.createdAt);
    await recordA1001Successor(superseded, false);
    for (const [label, months] of HORIZONS) {
      const read = await readFamilyMemoryProjection(
        serviceRequest(superseded, { asOf: monthsAfter(createdAt, months) })
      );
      expect(read.status, label).toBe('STALE');
      expect(read.projection, label).toBeUndefined();
    }
    await expectFamilyMemoryCode(
      admitFamilyMemoryFromA1001(serviceRequest(superseded)),
      'FAMILY_MEMORY_SOURCE_UNAVAILABLE'
    );

    const conflicted = await createA1001OwnerSource(app, admin, migrator, 'horizon-conflict', {
      publishMemoryPolicy: true,
    });
    const conflictAdmission = await admitFamilyMemoryFromA1001(serviceRequest(conflicted));
    const conflictCreatedAt = new Date(conflictAdmission.createdAt);
    await recordA1001Conflict(conflicted);
    for (const [label, months] of HORIZONS) {
      const read = await readFamilyMemoryProjection(
        serviceRequest(conflicted, { asOf: monthsAfter(conflictCreatedAt, months) })
      );
      expect(read.status, label).toBe('STALE');
      expect(read.projection, label).toBeUndefined();
    }
    await expectFamilyMemoryCode(
      admitFamilyMemoryFromA1001(serviceRequest(conflicted)),
      'FAMILY_MEMORY_SOURCE_UNAVAILABLE'
    );
    const { rows: retained } = await admin.query(
      'SELECT state, version FROM derived_memories WHERE memory_id = $1',
      [conflictAdmission.memoryId]
    );
    expect(retained).toEqual([{ state: 'CURRENT', version: 1 }]);

    const expiring = await createA1001OwnerSource(app, admin, migrator, 'horizon-policy', {
      publishMemoryPolicy: true,
    });
    const expiringAdmission = await admitFamilyMemoryFromA1001(serviceRequest(expiring));
    const expiringCreatedAt = new Date(expiringAdmission.createdAt);
    const cutoff = new Date(Date.now() + 3_600_000);
    const before = await admin.query(
      `SELECT policy_version FROM compliance_feature_policies
        WHERE feature_code = 'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL'
          AND feature_contract_revision = 'v1'
          AND effective_until IS NULL`
    );
    expect(before.rows).toHaveLength(1);
    await publishFamilyMemoryTechnicalPolicy(migrator, { effectiveFrom: cutoff });
    const closed = await admin.query(
      `SELECT effective_until FROM compliance_feature_policies
        WHERE feature_code = 'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL'
          AND feature_contract_revision = 'v1'
          AND policy_version = $1`,
      [before.rows[0].policy_version]
    );
    expect(new Date(closed.rows[0].effective_until).getTime()).toBe(cutoff.getTime());

    const justInside = await readFamilyMemoryProjection(
      serviceRequest(expiring, { asOf: new Date(cutoff.getTime() - 1) })
    );
    expect(justInside.status).toBe('PRESENT');
    await expectFamilyMemoryCode(
      readFamilyMemoryProjection(serviceRequest(expiring, { asOf: cutoff })),
      'FAMILY_MEMORY_POLICY_STALE'
    );
    for (const [label, months] of HORIZONS) {
      await expectFamilyMemoryCode(
        readFamilyMemoryProjection(
          serviceRequest(expiring, { asOf: monthsAfter(expiringCreatedAt, months) })
        ),
        'FAMILY_MEMORY_POLICY_STALE'
      );
    }
  });

  it('purges a stale generation whose exact source later joined a conflict group or was superseded', async () => {
    const source = await createA1001OwnerSource(app, admin, migrator, 'purge-conflict', {
      publishMemoryPolicy: true,
    });
    const admission = await admitFamilyMemoryFromA1001(serviceRequest(source));
    await recordA1001Conflict(source);

    const stale = await readFamilyMemoryProjection(serviceRequest(source));
    expect(stale.status).toBe('STALE');
    expect(stale.projection).toBeUndefined();

    const purged = await purgeFamilyMemoryForTechnicalDeletion(
      serviceRequest(source, { memoryId: admission.memoryId, version: admission.version })
    );
    expect(purged.purged).toBe(true);
    expect(purged.deletedLinks).toBe(1);

    const { rows } = await admin.query(
      'SELECT state, content FROM derived_memories WHERE memory_id = $1',
      [admission.memoryId]
    );
    expect(rows[0].state).toBe('PURGED');
    expect(rows[0].content).toEqual({ purged: true });
    const { rows: links } = await admin.query(
      'SELECT count(*)::int AS n FROM memory_source_links WHERE memory_id = $1',
      [admission.memoryId]
    );
    expect(links[0].n).toBe(0);

    // Source drift that supersedes the retained generation is the same class:
    // cleanup must lock the exact retained source, not a "current" predicate.
    const superseded = await createA1001OwnerSource(app, admin, migrator, 'purge-superseded', {
      publishMemoryPolicy: true,
    });
    const supersededAdmission = await admitFamilyMemoryFromA1001(serviceRequest(superseded));
    await recordA1001Successor(superseded, false);
    expect((await readFamilyMemoryProjection(serviceRequest(superseded))).status).toBe('STALE');

    const purgedSuperseded = await purgeFamilyMemoryForTechnicalDeletion(
      serviceRequest(superseded, {
        memoryId: supersededAdmission.memoryId,
        version: supersededAdmission.version,
      })
    );
    expect(purgedSuperseded.purged).toBe(true);
    expect(purgedSuperseded.deletedLinks).toBe(1);
    const { rows: supersededRows } = await admin.query(
      'SELECT state FROM derived_memories WHERE memory_id = $1',
      [supersededAdmission.memoryId]
    );
    expect(supersededRows).toEqual([{ state: 'PURGED' }]);
    const { rows: supersededLinks } = await admin.query(
      'SELECT count(*)::int AS n FROM memory_source_links WHERE memory_id = $1',
      [supersededAdmission.memoryId]
    );
    expect(supersededLinks[0].n).toBe(0);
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

  it('refuses a genuinely blocked A1001 completion and keeps the block non-usable', async () => {
    const prepared = await prepareA1001OwnerScene(app, migrator, 'blocked-completion', {
      publishMemoryPolicy: true,
    });
    await admin.query(`UPDATE cases SET status = 'SAFETY_HOLD' WHERE id = $1`, [
      prepared.caseId,
    ]);

    const blocked = await completeA1001Node(
      app,
      prepared,
      'blocked-completion',
      a1001ResponseForTest(true)
    );
    expect(blocked.statusCode).not.toBe(200);
    expect(blocked.body).toContain('SAFETY_HOLD_BLOCKED');

    const { rows: nodes } = await admin.query(
      `SELECT status, completed_at FROM scene_node_states
        WHERE case_id = $1 AND node_code = 'A1001'`,
      [prepared.caseId]
    );
    expect(nodes[0].status).not.toBe('COMPLETED');
    expect(nodes[0].completed_at).toBeNull();
    const { rows: assertions } = await admin.query(
      `SELECT count(*)::int AS n FROM assertions
        WHERE case_id = $1 AND content LIKE 'DUA:v1:a1001.impact.sleep:%'`,
      [prepared.caseId]
    );
    expect(assertions[0].n).toBe(0);

    await expect(admitFamilyMemoryFromA1001(serviceRequestForPrepared(prepared))).rejects.toSatisfy(
      (error: unknown) => error instanceof SafetyError && error.code === 'SAFETY_HOLD_BLOCKED'
    );
    const { rows: memories } = await admin.query(
      'SELECT count(*)::int AS n FROM derived_memories WHERE case_id = $1',
      [prepared.caseId]
    );
    expect(memories[0].n).toBe(0);
  });

  it('binds Memory access to the current session and the exact authenticated actor', async () => {
    const source = await createA1001OwnerSource(app, admin, migrator, 'session-actor-scope', {
      publishMemoryPolicy: true,
    });
    await admitFamilyMemoryFromA1001(serviceRequest(source));
    expect((await readFamilyMemoryProjection(serviceRequest(source))).status).toBe('PRESENT');

    await expect(
      readFamilyMemoryProjection(
        serviceRequest(source, {
          actor: { accountId: source.manager.accountId, personId: crypto.randomUUID() },
        })
      )
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });

    const sibling = await addBoundAdultNonManagerToFamily(
      { app, admin, close: async () => undefined },
      source.familyId,
      'session-actor-sibling'
    );
    const siblingOutcome = await readFamilyMemoryProjection({
      ...serviceRequest(source),
      actor: { accountId: sibling.accountId, personId: sibling.personId },
      authorizationHeader: `Bearer ${sibling.token}`,
    }).then(
      (result) => result,
      (error: { code?: string }) => error
    );
    if ('status' in siblingOutcome) {
      expect(siblingOutcome.status).not.toBe('PRESENT');
    }
    expect(JSON.stringify(siblingOutcome)).not.toContain(source.assertionId);
    expect(JSON.stringify(siblingOutcome)).not.toContain(source.targetPersonId);

    await admin.query(
      'UPDATE accounts SET session_epoch = session_epoch + 1 WHERE id = $1',
      [source.manager.accountId]
    );
    await expect(readFamilyMemoryProjection(serviceRequest(source))).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    await expect(admitFamilyMemoryFromA1001(serviceRequest(source))).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
  });

  it('reads closed-Case history without granting ordinary progression', async () => {
    const source = await createA1001OwnerSource(app, admin, migrator, 'closed-history', {
      publishMemoryPolicy: true,
    });
    await admitFamilyMemoryFromA1001(serviceRequest(source));
    await updateHistoricalClosedCase(admin, `UPDATE cases SET status = 'CLOSED' WHERE id = $1`, [source.caseId]);

    const read = await readFamilyMemoryProjection(serviceRequest(source));
    expect(read.status).toBe('PRESENT');

    await expect(admitFamilyMemoryFromA1001(serviceRequest(source))).rejects.toSatisfy(
      (error: unknown) => error instanceof SafetyError && error.code === 'CASE_CLOSED'
    );
  });

  it('advances the same Memory to the next generation after a lawful A1001 correction', async () => {
    const prepared = await prepareA1001OwnerScene(app, migrator, 'correction-v2', {
      publishMemoryPolicy: true,
    });
    const initialResponse = a1001ResponseForTest(false) as {
      functionalImpact: Record<string, unknown>;
    };
    initialResponse.functionalImpact['studyOrNecessaryAffairs'] = { state: 'UNKNOWN' };
    const first = await completeA1001Node(
      app,
      prepared,
      'correction-v2-initial',
      initialResponse
    );
    expect(first.statusCode, first.body).toBe(200);

    const respond = async (
      nodeCode: string,
      response: Record<string, unknown>,
      label: string
    ): Promise<any> => {
      const scene = await getScene(app, prepared.manager.token, prepared.caseId);
      const node = (scene.nodes as any[]).find((item) => item.nodeCode === nodeCode);
      expect(node, `${nodeCode} must be materialized`).toBeTruthy();
      const result = await app.inject({
        method: 'POST',
        url: `/api/v1/cases/${prepared.caseId}/scene/nodes/${nodeCode}/responses`,
        headers: commandHeaders(
          prepared.manager.token,
          `fm-correction-${nodeCode.toLowerCase()}-${label}`
        ),
        payload: {
          targetPersonId: prepared.targetPersonId,
          expectedCaseVersion: scene.caseVersion,
          expectedNodeRevision: node.revision,
          expectedScenePackageVersion: scene.scenePackageVersion,
          response,
          ...await readIntakePublicationRef(app, prepared.manager.token, prepared.caseId, nodeCode),
        },
      });
      expect(result.statusCode, result.body).toBe(200);
      return result.json();
    };

    await respond('01002', { state: 'KNOWN', selections: ['A'] }, '01002');
    const held = await respond('01003', { state: 'KNOWN', selection: 'A' }, '01003');
    expect(held.recovery?.correctionTargetNodeCode).toBe('A1001');

    const sleepAssertions = async (currentOnly: boolean) => {
      const { rows } = await admin.query<{
        id: string;
        supersedes_id: string | null;
      }>(
        `SELECT a.id, a.supersedes_id
           FROM assertions a
          WHERE a.case_id = $1
            AND a.subject_person_id = $2
            AND a.source_person_id = $3
            AND a.content LIKE 'DUA:v1:a1001.impact.sleep:%'
            ${currentOnly ? 'AND NOT EXISTS (SELECT 1 FROM assertions successor WHERE successor.supersedes_id = a.id)' : ''}
          ORDER BY a.recorded_at ASC, a.id ASC`,
        [prepared.caseId, prepared.targetPersonId, prepared.manager.personId]
      );
      return rows;
    };
    const eventFor = async (assertionId: string) => {
      const { rows } = await admin.query<{ id: string }>(
        `SELECT e.id
           FROM case_events e
          WHERE e.family_id = $1
            AND e.case_id = $2
            AND e.event_type = 'CASE_DIGITAL_USE_NODE_COMPLETED'
            AND e.metadata->>'nodeCode' = 'A1001'
            AND e.metadata->'outputRefs' @> jsonb_build_array(
              jsonb_build_object('type', 'ASSERTION', 'id', $3::text)
            )`,
        [prepared.familyId, prepared.caseId, assertionId]
      );
      expect(rows).toHaveLength(1);
      return rows[0]!.id;
    };

    const beforeCorrection = await sleepAssertions(true);
    expect(beforeCorrection).toHaveLength(1);
    const oldAssertionId = beforeCorrection[0]!.id;
    const oldEventId = await eventFor(oldAssertionId);

    const firstAdmission = await admitFamilyMemoryFromA1001(
      serviceRequestForPrepared(prepared)
    );
    expect(firstAdmission).toMatchObject({
      inserted: true,
      version: 1,
      state: 'CURRENT',
    });

    const corrected = await respond('A1001', a1001ResponseForTest(false), 'correct');
    expect(corrected.recovery ?? null).toBeNull();

    const afterCorrection = await sleepAssertions(true);
    expect(afterCorrection).toHaveLength(1);
    const newAssertion = afterCorrection[0]!;
    expect(newAssertion.id).not.toBe(oldAssertionId);
    expect(newAssertion.supersedes_id).toBe(oldAssertionId);
    const newEventId = await eventFor(newAssertion.id);
    expect(newEventId).not.toBe(oldEventId);

    const stale = await readFamilyMemoryProjection(serviceRequestForPrepared(prepared));
    expect(stale.status).toBe('STALE');

    const secondAdmission = await admitFamilyMemoryFromA1001(
      serviceRequestForPrepared(prepared)
    );
    expect(secondAdmission).toMatchObject({
      inserted: true,
      memoryId: firstAdmission.memoryId,
      version: 2,
      state: 'CURRENT',
    });

    const { rows: generations } = await admin.query(
      `SELECT version, state FROM derived_memories
        WHERE memory_id = $1 ORDER BY version`,
      [firstAdmission.memoryId]
    );
    expect(generations).toEqual([
      { version: 1, state: 'INVALIDATED' },
      { version: 2, state: 'CURRENT' },
    ]);

    const { rows: links } = await admin.query(
      `SELECT version, source_id, source_event_id FROM memory_source_links
        WHERE memory_id = $1 ORDER BY version`,
      [firstAdmission.memoryId]
    );
    expect(links).toEqual([
      { version: 1, source_id: oldAssertionId, source_event_id: oldEventId },
      { version: 2, source_id: newAssertion.id, source_event_id: newEventId },
    ]);

    const read = await readFamilyMemoryProjection(serviceRequestForPrepared(prepared));
    expect(read.status).toBe('PRESENT');
    expect(read.projection).toMatchObject({ version: 2, impacted: false });

    const replay = await admitFamilyMemoryFromA1001(serviceRequestForPrepared(prepared));
    expect(replay).toMatchObject({ inserted: false, version: 2, state: 'CURRENT' });

    await expect(
      admitFamilyMemoryFromA1001({
        ...serviceRequestForPrepared(prepared),
        expectedVersion: 1,
      })
    ).rejects.toMatchObject({ code: 'FAMILY_MEMORY_VERSION_CONFLICT' });
  });
});
