/**
 * Slice 35 — isolated technical Referral source for mechanism tests.
 *
 * The isolated PostgreSQL database holds independent approval and case scope
 * fixtures alongside the resource projection. The adapter reads them using
 * the same checked-out transaction as Referral.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import {
  createPersistedReferralResourceSource,
  hashPayload,
  type ReferralEvidenceRef,
  type ReferralEvidenceSource,
  type ReferralResourceSource,
} from '@xiaoshuyin/domain';

interface FixtureScope {
  audience: string;
  region: string;
  purpose: string;
}

interface FixtureValidity {
  validFromSeconds: number;
  validUntilSeconds: number | null;
}

interface FixtureResource extends FixtureValidity {
  key: string;
  resourceId: string;
  resourceVersion: number;
  approvalStatus: 'APPROVED' | 'WITHDRAWN';
  provenance?: 'APPROVED' | 'TEST';
  content: {
    displayName: string;
    contactPath: string;
    applicableAudience: string;
    applicableRegion: string;
    applicablePurpose: string;
  };
}

interface FixtureApproval extends FixtureScope, FixtureValidity {
  resourceId: string;
  resourceVersion: number;
  sourceId: string;
  sourceRecordId: string;
  sourceRecordVersion: string;
  approvalRef: string;
  contentHash: string;
}

interface ReferralFixture {
  fixtureId: string;
  provenance: 'TEST';
  sourceId: string;
  scope: FixtureScope;
  offerPolicy: { decisionBasis: string; reviewEvidenceRef: string };
  resources: FixtureResource[];
  approvals: FixtureApproval[];
}

type FixtureWriter = {
  query(text: string, values?: unknown[]): Promise<unknown>;
};

export const referralFixture: ReferralFixture = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../fixtures/referral/technical-v1.json', import.meta.url)),
    'utf-8'
  )
) as ReferralFixture;

export function referralFixtureResource(key: string): FixtureResource {
  const resource = referralFixture.resources.find((candidate) => candidate.key === key);
  if (!resource) throw new Error(`Unknown referral fixture resource: ${key}`);
  return resource;
}

export function referralFixtureContentHash(resource: FixtureResource): string {
  return hashPayload(resource.content);
}

async function insertResourceFixture(client: FixtureWriter, resource: FixtureResource): Promise<void> {
  await client.query(
    `INSERT INTO support_resources (
       resource_id, resource_version, provenance, source_id,
       source_record_id, source_record_version, content_hash, approval_ref,
       approval_status, display_name, contact_path, applicable_audience,
       applicable_region, applicable_purpose, valid_from, valid_until
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
       clock_timestamp() + $15::integer * interval '1 second',
       clock_timestamp() + $16::integer * interval '1 second'
     )
     ON CONFLICT (resource_id, resource_version) DO NOTHING`,
    [
      resource.resourceId,
      resource.resourceVersion,
      resource.provenance ?? referralFixture.provenance,
      referralFixture.sourceId,
      resource.key,
      String(resource.resourceVersion),
      referralFixtureContentHash(resource),
      `technical-fixture:${referralFixture.fixtureId}:${resource.key}`,
      resource.approvalStatus,
      resource.content.displayName,
      resource.content.contactPath,
      resource.content.applicableAudience,
      resource.content.applicableRegion,
      resource.content.applicablePurpose,
      resource.validFromSeconds,
      resource.validUntilSeconds,
    ]
  );
}

/**
 * Install source fixtures only in the caller's isolated test database.
 * The runtime role has read access to the synthetic owner facts.
 */
export async function seedReferralResources(client: FixtureWriter): Promise<void> {
  await client.query(
    `CREATE SCHEMA IF NOT EXISTS referral_fixture;
     CREATE TABLE IF NOT EXISTS referral_fixture.resource_approvals (
       resource_id uuid NOT NULL, resource_version integer NOT NULL,
       source_id text NOT NULL, source_record_id text NOT NULL,
       source_record_version text NOT NULL, approval_ref text NOT NULL,
       content_hash text NOT NULL, audience text NOT NULL,
       region text NOT NULL, purpose text NOT NULL, valid_from timestamptz NOT NULL,
       valid_until timestamptz,
       PRIMARY KEY (resource_id, resource_version)
     );
     CREATE TABLE IF NOT EXISTS referral_fixture.case_scopes (
       case_id uuid NOT NULL, family_id uuid NOT NULL,
       audience text NOT NULL, region text NOT NULL, purpose text NOT NULL,
       PRIMARY KEY (case_id, family_id),
       FOREIGN KEY (case_id, family_id) REFERENCES cases (id, family_id) ON DELETE CASCADE
     );
     GRANT USAGE ON SCHEMA referral_fixture TO xiaoshuyin_app;
     GRANT SELECT ON referral_fixture.resource_approvals, referral_fixture.case_scopes
       TO xiaoshuyin_app;
     CREATE TABLE IF NOT EXISTS referral_fixture.occurrence_permissions (
       id uuid PRIMARY KEY, case_id uuid NOT NULL, family_id uuid NOT NULL,
       resource_id uuid NOT NULL, resource_version integer NOT NULL,
       valid_from timestamptz NOT NULL, valid_until timestamptz,
       use_revoked_at timestamptz
     );
     CREATE TABLE IF NOT EXISTS referral_fixture.occurrences (
       id uuid PRIMARY KEY, permission_id uuid NOT NULL REFERENCES referral_fixture.occurrence_permissions,
       referral_id uuid NOT NULL, case_id uuid NOT NULL, family_id uuid NOT NULL,
       resource_id uuid NOT NULL, resource_version integer NOT NULL,
       recorded_by uuid NOT NULL, occurred_at timestamptz NOT NULL,
       kind text NOT NULL, observed_outcome text NOT NULL, method text NOT NULL, target text NOT NULL
     );
     GRANT SELECT ON referral_fixture.occurrence_permissions, referral_fixture.occurrences TO xiaoshuyin_app;
     GRANT UPDATE (use_revoked_at) ON referral_fixture.occurrence_permissions TO xiaoshuyin_app;
     GRANT UPDATE (valid_until) ON referral_fixture.resource_approvals TO xiaoshuyin_app;
     GRANT UPDATE (audience) ON referral_fixture.case_scopes TO xiaoshuyin_app;`
  );

  for (const resource of referralFixture.resources) await insertResourceFixture(client, resource);
  for (const approval of referralFixture.approvals) {
    await client.query(
      `INSERT INTO referral_fixture.resource_approvals (
         resource_id, resource_version, source_id, source_record_id,
         source_record_version, approval_ref, content_hash, audience, region,
         purpose, valid_from, valid_until
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
         clock_timestamp() + $11::integer * interval '1 second',
         clock_timestamp() + $12::integer * interval '1 second'
       )
       ON CONFLICT (resource_id, resource_version) DO NOTHING`,
      [
        approval.resourceId, approval.resourceVersion, approval.sourceId,
        approval.sourceRecordId, approval.sourceRecordVersion, approval.approvalRef,
        approval.contentHash, approval.audience, approval.region, approval.purpose,
        approval.validFromSeconds, approval.validUntilSeconds,
      ]
    );
  }
}

const OCCURRENCE_SOURCE = 'referral-technical-occurrence-v1';

export async function seedReferralOccurrence(
  client: FixtureWriter,
  scope: {
    caseId: string; familyId: string; referralId: string; resourceId: string; resourceVersion: number;
    recordedBy: string; kind: 'CONTACT' | 'HANDOFF' | 'SEND_ONLY'; outcome: 'UNKNOWN' | 'CONNECTED' | 'FAILED';
  },
): Promise<{ reference: ReferralEvidenceRef; permissionId: string }> {
  const id = crypto.randomUUID();
  const permissionId = crypto.randomUUID();
  const { caseId, familyId, referralId, resourceId, resourceVersion, recordedBy, kind, outcome } = scope;
  await client.query(
    `INSERT INTO referral_fixture.occurrence_permissions
     VALUES ($1, $2, $3, $4, $5, clock_timestamp() - interval '1 minute', NULL, NULL)`,
    [permissionId, caseId, familyId, resourceId, resourceVersion],
  );
  await client.query(
    `INSERT INTO referral_fixture.occurrences
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, clock_timestamp(), $9, $10, 'test-telephone', 'test-service')`,
    [id, permissionId, referralId, caseId, familyId, resourceId, resourceVersion, recordedBy, kind, outcome],
  );
  return { reference: { sourceId: OCCURRENCE_SOURCE, recordId: id, recordVersion: '1' }, permissionId };
}

export function referralTestEvidenceSource(tx: pg.PoolClient): ReferralEvidenceSource {
  return {
    async resolve({ use, reference, referral, actorAccountId }) {
      if (reference.sourceId !== OCCURRENCE_SOURCE) return { status: 'UNAVAILABLE' };
      if (reference.recordVersion !== '1' || !/^[a-f0-9-]{36}$/i.test(reference.recordId)) return { status: 'INVALID' };
      const { rows: [row] } = await tx.query<{
        occurred_at: Date; valid_until: Date | null; kind: string; observed_outcome: string;
      }>(
        `SELECT e.occurred_at, p.valid_until, e.kind, e.observed_outcome
         FROM referral_fixture.occurrences e
         JOIN referral_fixture.occurrence_permissions p ON p.id = e.permission_id
           AND (p.case_id, p.family_id, p.resource_id, p.resource_version)
             = (e.case_id, e.family_id, e.resource_id, e.resource_version)
         JOIN referral_fixture.resource_approvals ap
           ON (ap.resource_id, ap.resource_version) = (e.resource_id, e.resource_version)
         JOIN referral_fixture.case_scopes s ON (s.case_id, s.family_id) = (e.case_id, e.family_id)
           AND (s.audience, s.region, s.purpose) = (ap.audience, ap.region, ap.purpose)
         WHERE e.id::text = $1 AND e.referral_id = $2 AND e.case_id = $3
           AND e.family_id = $4 AND e.resource_id = $5 AND e.resource_version = $6
           AND (e.recorded_by = $7 OR $8 = 'VERIFY_CURRENT_HANDOFF')
           AND e.method <> '' AND e.target <> ''
           AND p.use_revoked_at IS NULL AND p.valid_from <= e.occurred_at
           AND (p.valid_until IS NULL OR p.valid_until > clock_timestamp())
           AND ap.valid_from <= e.occurred_at
           AND (ap.valid_until IS NULL OR ap.valid_until > e.occurred_at)
         FOR SHARE OF p, ap, s`,
        [reference.recordId, referral.id, referral.caseId, referral.familyId, referral.resourceId,
          referral.resourceVersion, actorAccountId, use],
      );
      if (!row) return { status: 'INVALID' };
      let outcome: 'ATTEMPTED' | 'FAILED' | 'CONNECTED';
      if (row.kind === 'CONTACT' && use === 'RECORD_CONTACTED') outcome = 'ATTEMPTED';
      else if (row.kind === 'CONTACT' && use === 'MARK_UNREACHABLE' && row.observed_outcome === 'FAILED') outcome = 'FAILED';
      else if (row.kind === 'HANDOFF' && row.observed_outcome === 'CONNECTED' &&
               (use === 'RECORD_CONNECTED' || use === 'VERIFY_CURRENT_HANDOFF')) outcome = 'CONNECTED';
      else return { status: 'INVALID' };
      return {
        status: 'VERIFIED',
        validUntil: row.valid_until,
        proof: {
          evidence: reference, outcome, occurredAt: row.occurred_at.toISOString(),
          referralId: referral.id, caseId: referral.caseId,
          resourceId: referral.resourceId, resourceVersion: referral.resourceVersion,
        },
      };
    },
  };
}

export async function seedReferralResourceScope(
  client: FixtureWriter,
  input: { caseId: string; familyId: string } & Partial<FixtureScope>
): Promise<void> {
  const { audience, region, purpose } = { ...referralFixture.scope, ...input };
  await client.query(
    `INSERT INTO referral_fixture.case_scopes (case_id, family_id, audience, region, purpose)
     VALUES ($1, $2, $3, $4, $5)`,
    [input.caseId, input.familyId, audience, region, purpose]
  );
}

export async function withdrawReferralTestResource(client: FixtureWriter, key: string): Promise<void> {
  const resource = referralFixtureResource(key);
  await insertResourceFixture(client, {
    ...resource,
    resourceVersion: resource.resourceVersion + 1,
    approvalStatus: 'WITHDRAWN',
    validFromSeconds: 0,
    validUntilSeconds: null,
  });
}

export async function publishReferralOfferPolicy(
  client: FixtureWriter,
  {
    expectedVersion = null,
    version = 1,
    applicability = 'NOT_APPLICABLE',
    minorAccessRule = 'BASELINE',
    featureCode = 'REFERRAL_RESOURCE_OFFER',
  }: {
    expectedVersion?: number | null;
    version?: number;
    applicability?: 'NOT_APPLICABLE' | 'UNKNOWN';
    minorAccessRule?: 'BASELINE' | 'MINORS_BLOCKED';
    featureCode?: 'REFERRAL_RESOURCE_OFFER' | 'REFERRAL_STAFF_EVIDENCE';
  } = {}
): Promise<void> {
  const reviewed = applicability === 'NOT_APPLICABLE';
  await client.query(
    `SELECT app.publish_compliance_feature_policy(
       $7, 'v1', $1, $2, $3, $4,
       'BASELINE', 'BASELINE', 'BASELINE', $5, $6,
       clock_timestamp(), 'migration:referral-technical-v1'
     )`,
    [
      expectedVersion, version, applicability, minorAccessRule,
      reviewed ? referralFixture.offerPolicy.decisionBasis : null,
      reviewed ? referralFixture.offerPolicy.reviewEvidenceRef : null,
      featureCode,
    ]
  );
}

interface FixtureAdmissionRow {
  resource_id: string;
  resource_version: number;
  source_id: string;
  source_record_id: string;
  source_record_version: string;
  approval_ref: string;
  content_hash: string;
  audience: string;
  region: string;
  purpose: string;
  valid_until: Date | null;
  case_id: string;
  family_id: string;
  case_audience: string;
  case_region: string;
  case_purpose: string;
}

export function referralTestResourceSource(tx: pg.PoolClient): ReferralResourceSource {
  return createPersistedReferralResourceSource(tx, {
    provenance: 'TEST',
    async resolveAdmission({ caseId, familyId, resourceId, resourceVersion }) {
      const { rows: [proof] } = await tx.query<FixtureAdmissionRow>(
        `SELECT approval.resource_id, approval.resource_version, approval.source_id,
                approval.source_record_id, approval.source_record_version, approval.approval_ref,
                approval.content_hash, approval.audience, approval.region, approval.purpose,
                approval.valid_until, scope.case_id, scope.family_id,
                scope.audience AS case_audience, scope.region AS case_region,
                scope.purpose AS case_purpose
           FROM referral_fixture.resource_approvals AS approval
           JOIN referral_fixture.case_scopes AS scope
             ON scope.case_id = $1 AND scope.family_id = $2
           JOIN cases ON cases.id = scope.case_id AND cases.family_id = scope.family_id
          WHERE scope.family_id = app_family_id()
            AND approval.resource_id = $3 AND approval.resource_version = $4
            AND approval.valid_from <= clock_timestamp()
            AND (approval.valid_until IS NULL OR approval.valid_until > clock_timestamp())`,
        [caseId, familyId, resourceId, resourceVersion]
      );
      if (!proof) return null;
      return {
        approval: {
          resourceId: proof.resource_id,
          resourceVersion: proof.resource_version,
          source: {
            sourceId: proof.source_id,
            recordId: proof.source_record_id,
            recordVersion: proof.source_record_version,
          },
          approvalRef: proof.approval_ref,
          contentHash: proof.content_hash,
          applicableAudience: proof.audience,
          applicableRegion: proof.region,
          applicablePurpose: proof.purpose,
          validUntil: proof.valid_until,
        },
        scope: {
          caseId: proof.case_id,
          familyId: proof.family_id,
          audience: proof.case_audience,
          region: proof.case_region,
          purpose: proof.case_purpose,
        },
      };
    },
  });
}
