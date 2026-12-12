import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';

/**
 * A-TECH-v1 bounded nonpersonal technical-use scope (Slice 34 Plan).
 *
 * This helper only describes the frozen test-only contract and publishes the
 * independent test-only Compliance policy through the real Slice 10 owner. It
 * is never imported by production code and never provisions production policy.
 */
export interface FamilyMemoryTechnicalFixture {
  readonly contract: 'A-TECH-v1';
  readonly purpose: 'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL';
  readonly audience: 'REPORTING_MANAGER';
  readonly source: {
    readonly sceneNode: 'A1001';
    readonly field: 'a1001.impact.sleep';
    readonly contentPrefix: 'DUA:v1:a1001.impact.sleep:';
  };
  readonly policy: {
    readonly featureCode: 'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL';
    readonly featureContractRevision: 'v1';
    readonly policyVersion: number;
    readonly anthropomorphicApplicability: 'NOT_APPLICABLE';
    readonly minorAccessRule: 'BASELINE';
    readonly aiDisclosureRule: 'BASELINE';
    readonly generatedContentLabelRule: 'BASELINE';
    readonly usageReminderRule: 'BASELINE';
    readonly decisionBasis: string;
    readonly reviewEvidenceRef: string;
    readonly publicationSourceRef: string;
  };
}

const FIXTURE_PATH = fileURLToPath(
  new URL('../fixtures/family-memory/a-technical-use-v1.json', import.meta.url)
);

export const FAMILY_MEMORY_TECHNICAL_FIXTURE = JSON.parse(
  readFileSync(FIXTURE_PATH, 'utf8')
) as FamilyMemoryTechnicalFixture;

export const FAMILY_MEMORY_TECHNICAL_PURPOSE = FAMILY_MEMORY_TECHNICAL_FIXTURE.purpose;
export const FAMILY_MEMORY_TECHNICAL_AUDIENCE = FAMILY_MEMORY_TECHNICAL_FIXTURE.audience;

export function technicalSleepSourceContent(impacted: boolean): string {
  return `${FAMILY_MEMORY_TECHNICAL_FIXTURE.source.contentPrefix}${JSON.stringify({
    state: 'KNOWN',
    impacted,
  })}`;
}

export function technicalUnresolvedSleepSourceContent(
  state: 'UNKNOWN' | 'NOT_COLLECTED' | 'DECLINED' | 'NOT_APPLICABLE'
): string {
  return `${FAMILY_MEMORY_TECHNICAL_FIXTURE.source.contentPrefix}${JSON.stringify({ state })}`;
}

export interface PublishTechnicalPolicyOptions {
  readonly effectiveFrom?: Date;
  readonly policyVersion?: number;
  readonly expectedCurrentVersion?: number | null;
  readonly featureCode?: string;
  // A live 010 policy may demand obligations this consumer cannot satisfy.
  // Tests publish such a shape only to prove every SQL boundary consumes the
  // same decision the server refuses.
  readonly policyOverrides?: {
    readonly anthropomorphicApplicability?: 'REQUIRED' | 'NOT_APPLICABLE' | 'UNKNOWN';
    readonly minorAccessRule?: 'BASELINE' | 'MINORS_BLOCKED';
    readonly aiDisclosureRule?: 'BASELINE' | 'REQUIRED';
    readonly generatedContentLabelRule?: 'BASELINE' | 'REQUIRED';
    readonly usageReminderRule?: 'BASELINE' | 'REQUIRED';
  };
}

async function currentOpenPolicy(
  client: pg.Client | pg.Pool,
  featureCode: string
): Promise<{ policyVersion: number; effectiveFrom: Date } | null> {
  const { rows } = await client.query<{ policy_version: number; effective_from: Date }>(
    `SELECT policy_version, effective_from
       FROM compliance_feature_policies
      WHERE feature_code = $1
        AND feature_contract_revision = 'v1'
        AND effective_until IS NULL`,
    [featureCode]
  );
  if (!rows[0]) return null;
  return { policyVersion: rows[0].policy_version, effectiveFrom: rows[0].effective_from };
}

/**
 * Publish the independent A-TECH-v1 policy via the real 010 migration
 * function. The migrator role is the only role with EXECUTE; the runtime app
 * role can never publish policy truth.
 */
export async function publishFamilyMemoryTechnicalPolicy(
  migrator: pg.Client | pg.Pool,
  options: PublishTechnicalPolicyOptions = {}
): Promise<{ featureCode: string; policyVersion: number }> {
  const fixture = FAMILY_MEMORY_TECHNICAL_FIXTURE;
  const featureCode = options.featureCode ?? fixture.policy.featureCode;
  const current = await currentOpenPolicy(migrator, featureCode);
  const policyVersion = options.policyVersion ?? (current === null ? 1 : current.policyVersion + 1);
  const expectedCurrentVersion =
    options.expectedCurrentVersion === undefined
      ? (current?.policyVersion ?? null)
      : options.expectedCurrentVersion;
  // A new policy must start at or after the currently open policy's start;
  // otherwise 010 would close that policy with an inverted temporal range.
  const floor = current === null ? 0 : current.effectiveFrom.getTime() + 1;
  const effectiveFrom = options.effectiveFrom ?? new Date(Math.max(Date.now() - 60_000, floor));
  const overrides = options.policyOverrides ?? {};

  await migrator.query(
    `SELECT app.publish_compliance_feature_policy(
       $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13
     )`,
    [
      featureCode,
      fixture.policy.featureContractRevision,
      expectedCurrentVersion,
      policyVersion,
      overrides.anthropomorphicApplicability ?? fixture.policy.anthropomorphicApplicability,
      overrides.minorAccessRule ?? fixture.policy.minorAccessRule,
      overrides.aiDisclosureRule ?? fixture.policy.aiDisclosureRule,
      overrides.generatedContentLabelRule ?? fixture.policy.generatedContentLabelRule,
      overrides.usageReminderRule ?? fixture.policy.usageReminderRule,
      fixture.policy.decisionBasis,
      fixture.policy.reviewEvidenceRef,
      effectiveFrom,
      fixture.policy.publicationSourceRef,
    ]
  );

  return { featureCode, policyVersion };
}

export async function publishDigitalUseAssessmentPolicy(
  migrator: pg.Client | pg.Pool
): Promise<void> {
  const { rows } = await migrator.query<{ ok: boolean }>(
    `SELECT true AS ok
       FROM compliance_feature_policies
      WHERE feature_code = 'DIGITAL_USE_ASSESSMENT_RUNTIME'
        AND feature_contract_revision = 'v1'
        AND effective_until IS NULL`
  );
  if (rows.length > 0) return;
  await migrator.query(
    `SELECT app.publish_compliance_feature_policy(
       'DIGITAL_USE_ASSESSMENT_RUNTIME','v1',NULL,1,
       'NOT_APPLICABLE','BASELINE','BASELINE','BASELINE','BASELINE',
       'Slice 34 A-TECH-v1 integration fixture for the existing 012 assessment gate',
       'test://034/digital-use-assessment/v1',
       now() - interval '1 minute','tests/support/family-memory-technical-scope.ts'
     )`
  );
}

interface A1001ProducerScope {
  readonly familyId: string;
  readonly caseId: string;
  readonly actorAccountId: string;
  readonly reporterPersonId: string;
  readonly targetPersonId: string;
}

/** Install the producer privileges only in a disposable Family Memory test database. */
export async function authorizeFamilyMemoryA1001Producer(
  admin: pg.Pool,
  scope: A1001ProducerScope,
): Promise<void> {
  const { rows: [database] } = await admin.query<{ name: string }>('SELECT current_database() AS name');
  if (!/^xsy_family_memory_[0-9a-f]{32}$/.test(database?.name ?? '')) {
    throw new Error('A1001 producer grants require a disposable Family Memory test database');
  }
  const { rows: [partition] } = await admin.query<{ table_name: string }>(
    "SELECT table_name FROM pgboss.queue WHERE name = 'family-memory-a1001' AND partition",
  );
  if (!partition || !/^j[0-9a-f]{56}$/.test(partition.table_name)) {
    throw new Error('Missing the dedicated A1001 producer partition');
  }
  const client = await admin.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      GRANT EXECUTE ON FUNCTION
        app.prepare_family_memory_a1001_job(uuid, uuid, uuid, uuid, uuid, text, integer, jsonb),
        app.family_memory_a1001_job_ok(jsonb, text),
        app.family_memory_a1001_job_equivalent(jsonb, text)
      TO xiaoshuyin_app
    `);
    // The stock pg-boss 12.40.0 send query inserts exactly these columns and
    // needs SELECT only on the RETURNING id.
    await client.query(`
      GRANT INSERT (
        id, name, data, priority, start_after, created_on, singleton_key, singleton_on,
        group_id, group_tier, expire_seconds, deletion_seconds, keep_until, retry_limit,
        retry_delay, retry_backoff, retry_delay_max, policy, dead_letter, heartbeat_seconds,
        blocked, blocking, pending_dependencies, trace_context
      ), SELECT (id) ON pgboss."${partition.table_name}" TO xiaoshuyin_app
    `);
    await client.query(
      `INSERT INTO app.family_memory_a1001_technical_scopes
        (family_id, case_id, actor_account_id, reporter_person_id, target_person_id)
       VALUES ($1,$2,$3,$4,$5)`,
      [scope.familyId, scope.caseId, scope.actorAccountId, scope.reporterPersonId, scope.targetPersonId],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
