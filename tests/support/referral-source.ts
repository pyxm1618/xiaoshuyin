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
  type ReferralContactSelectionSource,
  type OutcomeCaseScope, type OutcomeScope, type OutcomeChoice, type OutcomeCaseCoverage, type ReferralOutcomeSelectionSource,
  type ReferralSelectionScope,
  type ReferralEvidenceRequest,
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
       valid_from timestamptz NOT NULL DEFAULT clock_timestamp(),
       PRIMARY KEY (case_id, family_id),
       FOREIGN KEY (case_id, family_id) REFERENCES cases (id, family_id) ON DELETE CASCADE
     );
     CREATE TABLE referral_fixture.case_scope_history (
       case_id uuid NOT NULL, family_id uuid NOT NULL,
       audience text NOT NULL, region text NOT NULL, purpose text NOT NULL,
       valid_from timestamptz NOT NULL, valid_until timestamptz NOT NULL,
       PRIMARY KEY (case_id, family_id, valid_from),
       CHECK (valid_until > valid_from)
     );
     GRANT USAGE ON SCHEMA referral_fixture TO xiaoshuyin_app;
     GRANT SELECT ON referral_fixture.resource_approvals, referral_fixture.case_scopes
       TO xiaoshuyin_app;
     CREATE TABLE IF NOT EXISTS referral_fixture.occurrence_permissions (
       id uuid PRIMARY KEY, case_id uuid NOT NULL, family_id uuid NOT NULL,
       resource_id uuid NOT NULL, resource_version integer NOT NULL,
       valid_from timestamptz NOT NULL, valid_until timestamptz,
       use_revoked_at timestamptz, subject_person_id uuid,
       processing_required boolean NOT NULL, allowed_uses text[] NOT NULL,
       CHECK (processing_required = (subject_person_id IS NOT NULL))
     );
     CREATE TABLE IF NOT EXISTS referral_fixture.occurrences (
       id uuid PRIMARY KEY, permission_id uuid NOT NULL REFERENCES referral_fixture.occurrence_permissions,
       referral_id uuid NOT NULL, case_id uuid NOT NULL, family_id uuid NOT NULL,
       resource_id uuid NOT NULL, resource_version integer NOT NULL,
       recorded_by uuid NOT NULL, occurred_at timestamptz NOT NULL,
       kind text NOT NULL, observed_outcome text NOT NULL, method text NOT NULL, target text NOT NULL
     );
     -- Synthetic Staff-display releases only, not copied from family resource names.
     CREATE TABLE referral_fixture.staff_display_releases (
       occurrence_id uuid PRIMARY KEY REFERENCES referral_fixture.occurrences(id),
       actor_account_id uuid NOT NULL, actor_person_id uuid NOT NULL, assignment_id uuid NOT NULL,
       case_id uuid NOT NULL, family_id uuid NOT NULL, referral_id uuid NOT NULL,
       resource_id uuid NOT NULL, resource_version integer NOT NULL,
       service_label text NOT NULL, description text NOT NULL, valid_until timestamptz, revoked_at timestamptz
     );
     GRANT SELECT, UPDATE(revoked_at) ON referral_fixture.staff_display_releases TO xiaoshuyin_app;
     CREATE FUNCTION referral_fixture.reject_display_edit() RETURNS trigger LANGUAGE plpgsql AS $guard$
     BEGIN
       IF current_user = 'xiaoshuyin_app' THEN RAISE EXCEPTION 'Fixture owner only' USING ERRCODE = '42501'; END IF;
       RETURN NEW;
     END $guard$;
     CREATE TRIGGER immutable_staff_display BEFORE UPDATE ON referral_fixture.staff_display_releases
       FOR EACH ROW EXECUTE FUNCTION referral_fixture.reject_display_edit();
     GRANT SELECT ON referral_fixture.occurrence_permissions, referral_fixture.occurrences TO xiaoshuyin_app;
     GRANT UPDATE (use_revoked_at) ON referral_fixture.occurrence_permissions TO xiaoshuyin_app;
     GRANT UPDATE (valid_until) ON referral_fixture.resource_approvals TO xiaoshuyin_app;
     GRANT UPDATE (audience) ON referral_fixture.case_scopes TO xiaoshuyin_app;
     -- PostgreSQL requires an UPDATE privilege for FOR SHARE. The fixture
     -- maintains source ownership despite granting that lock privilege.
     CREATE FUNCTION referral_fixture.require_owner_mutation() RETURNS trigger
     LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
     BEGIN
       IF current_user = 'xiaoshuyin_app' THEN
         RAISE EXCEPTION 'REFERRAL_FIXTURE_OWNER_REQUIRED' USING ERRCODE = '42501';
       END IF;
       RETURN NEW;
     END
     $$;
     CREATE TRIGGER fixture_resource_approval_restrict_mutation
       BEFORE UPDATE ON referral_fixture.resource_approvals
       FOR EACH ROW EXECUTE FUNCTION referral_fixture.require_owner_mutation();
     CREATE TRIGGER fixture_case_scope_restrict_mutation
       BEFORE UPDATE ON referral_fixture.case_scopes
       FOR EACH ROW EXECUTE FUNCTION referral_fixture.require_owner_mutation();
     CREATE FUNCTION referral_fixture.archive_case_scope() RETURNS trigger
     LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
     BEGIN
       IF (NEW.case_id, NEW.family_id) IS DISTINCT FROM (OLD.case_id, OLD.family_id) THEN
         RAISE EXCEPTION 'REFERRAL_FIXTURE_SCOPE_ID_IMMUTABLE';
       END IF;
       NEW.valid_from := clock_timestamp();
       INSERT INTO referral_fixture.case_scope_history
       VALUES (OLD.case_id, OLD.family_id, OLD.audience, OLD.region, OLD.purpose,
               OLD.valid_from, NEW.valid_from);
       RETURN NEW;
     END
     $$;
     CREATE TRIGGER fixture_case_scope_write_history
       BEFORE UPDATE ON referral_fixture.case_scopes
       FOR EACH ROW EXECUTE FUNCTION referral_fixture.archive_case_scope();
     CREATE TRIGGER fixture_occurrence_permission_restrict_mutation
       BEFORE UPDATE ON referral_fixture.occurrence_permissions
       FOR EACH ROW EXECUTE FUNCTION referral_fixture.require_owner_mutation();

     CREATE FUNCTION referral_fixture.resource_projection(
       p_case_id uuid, p_family_id uuid, p_resource_id uuid, p_resource_version integer
     ) RETURNS TABLE (resource public.support_resources, successor_at timestamptz)
     LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
     AS $$
     BEGIN
       IF app.referral_resource_current(p_resource_id, p_resource_version) IS NOT TRUE THEN RETURN; END IF;
       RETURN QUERY
       SELECT r, app.referral_resource_successor_at(p_resource_id, p_resource_version)
       FROM public.support_resources r
       JOIN referral_fixture.resource_approvals ap USING (resource_id, resource_version)
       JOIN referral_fixture.case_scopes s ON s.case_id = p_case_id AND s.family_id = p_family_id
       WHERE public.app_family_id() = p_family_id
         AND EXISTS (SELECT 1 FROM public.cases c WHERE c.id = p_case_id AND c.family_id = p_family_id)
         AND r.resource_id = p_resource_id AND r.resource_version = p_resource_version
         AND r.provenance = 'TEST' AND r.content_hash = ap.content_hash
         AND (r.source_id, r.source_record_id, r.source_record_version, r.approval_ref)
             = (ap.source_id, ap.source_record_id, ap.source_record_version, ap.approval_ref)
         AND (r.applicable_audience, r.applicable_region, r.applicable_purpose)
             = (ap.audience, ap.region, ap.purpose)
         AND (s.audience, s.region, s.purpose) = (ap.audience, ap.region, ap.purpose)
         AND ap.valid_from <= clock_timestamp()
         AND (ap.valid_until IS NULL OR ap.valid_until > clock_timestamp())
       FOR SHARE OF ap, s;
     END
     $$;
     REVOKE ALL ON FUNCTION referral_fixture.resource_projection(uuid, uuid, uuid, integer) FROM PUBLIC;
     GRANT EXECUTE ON FUNCTION referral_fixture.resource_projection(uuid, uuid, uuid, integer) TO xiaoshuyin_app;
     CREATE FUNCTION referral_fixture.resource_qualified_at(
       p_resource_id uuid, p_resource_version integer, p_occurred_at timestamptz
     ) RETURNS boolean
     LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
     AS $$
       SELECT COALESCE((
         SELECT r.resource_version = p_resource_version
           AND r.approval_status = 'APPROVED'
           AND r.provenance = 'TEST'
           AND (r.valid_until IS NULL OR r.valid_until > p_occurred_at)
           FROM public.support_resources r
          WHERE r.resource_id = p_resource_id AND r.valid_from <= p_occurred_at
          ORDER BY r.resource_version DESC LIMIT 1
       ), false)
     $$;
     REVOKE ALL ON FUNCTION referral_fixture.resource_qualified_at(uuid, integer, timestamptz) FROM PUBLIC;
     CREATE FUNCTION referral_fixture.resource_and_case_qualified_at(
       p_case_id uuid, p_family_id uuid, p_resource_id uuid, p_resource_version integer, p_occurred_at timestamptz
     ) RETURNS boolean
     LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
     AS $$
       SELECT (
         app.staff_referral_case_authorized(p_case_id)
         OR (public.app_family_id() = p_family_id
             AND app.referral_current_family_manager(p_family_id))
       ) IS TRUE
       AND referral_fixture.resource_qualified_at(p_resource_id, p_resource_version, p_occurred_at)
       AND EXISTS (
         SELECT 1
           FROM referral_fixture.resource_approvals ap
           JOIN (
             SELECT case_id, family_id, audience, region, purpose, valid_from, NULL::timestamptz AS valid_until
               FROM referral_fixture.case_scopes
             UNION ALL
             SELECT case_id, family_id, audience, region, purpose, valid_from, valid_until
               FROM referral_fixture.case_scope_history
           ) scope ON (scope.audience, scope.region, scope.purpose) = (ap.audience, ap.region, ap.purpose)
          WHERE (scope.case_id, scope.family_id) = (p_case_id, p_family_id)
            AND (ap.resource_id, ap.resource_version) = (p_resource_id, p_resource_version)
            AND scope.valid_from <= p_occurred_at
            AND (scope.valid_until IS NULL OR scope.valid_until > p_occurred_at)
            AND ap.valid_from <= p_occurred_at
            AND (ap.valid_until IS NULL OR ap.valid_until > p_occurred_at)
       )
     $$;
     REVOKE ALL ON FUNCTION referral_fixture.resource_and_case_qualified_at(uuid, uuid, uuid, integer, timestamptz) FROM PUBLIC;
     GRANT EXECUTE ON FUNCTION referral_fixture.resource_and_case_qualified_at(uuid, uuid, uuid, integer, timestamptz) TO xiaoshuyin_app;
     -- Test owner installs only the proof provider. The production command,
     -- privileges, history and receipt guards are identical to Migration 079.
     CREATE OR REPLACE FUNCTION app.referral_staff_source_subject_matches(
       p_command text, p_case_id uuid, p_family_id uuid, p_referral_id uuid,
       p_resource_id uuid, p_resource_version integer, p_reference jsonb, p_subject_person_id uuid
     ) RETURNS boolean
     LANGUAGE sql VOLATILE SET search_path = pg_catalog, pg_temp
     AS $$
       SELECT EXISTS (
         SELECT 1 FROM referral_fixture.occurrences e
         JOIN referral_fixture.occurrence_permissions p ON p.id = e.permission_id
           AND (p.case_id, p.family_id, p.resource_id, p.resource_version)
             = (e.case_id, e.family_id, e.resource_id, e.resource_version)
        WHERE p_reference ->> 'sourceId' = 'referral-technical-occurrence-v1'
          AND p_reference ->> 'recordVersion' = '1'
          AND e.id::text = p_reference ->> 'recordId'
          AND (e.case_id, e.family_id, e.referral_id, e.resource_id, e.resource_version)
            = (p_case_id, p_family_id, p_referral_id, p_resource_id, p_resource_version)
          AND e.recorded_by = public.app_account_id()
          AND p.processing_required AND p.subject_person_id = p_subject_person_id
          AND p.use_revoked_at IS NULL AND p.valid_from <= e.occurred_at
          AND e.occurred_at <= clock_timestamp()
          AND (p.valid_until IS NULL OR p.valid_until > clock_timestamp())
          AND p_command = ANY(p.allowed_uses)
        FOR SHARE OF p
       )
     $$;
     CREATE OR REPLACE FUNCTION app.referral_write_source_authorized(
       p_command text, p_case_id uuid, p_family_id uuid, p_referral_id uuid,
       p_resource_id uuid, p_resource_version integer, p_content_hash text, p_evidence jsonb,
       p_subject_person_ids uuid[]
     ) RETURNS boolean
     LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp
     AS $$
     DECLARE
       v_reference jsonb;
       v_refs jsonb;
       v_occurred_at timestamptz;
       v_subject_person uuid;
       v_index integer := 0;
     BEGIN
       IF p_command IN ('CREATE', 'ACCEPT', 'DECLINE') THEN
         IF coalesce(cardinality(p_subject_person_ids), 0) <> 0 THEN RETURN false; END IF;
       END IF;
       IF p_command IN ('CREATE', 'ACCEPT') THEN
         RETURN EXISTS (
           SELECT 1 FROM referral_fixture.resource_projection(p_case_id, p_family_id, p_resource_id, p_resource_version)
            WHERE (resource).content_hash = p_content_hash
         );
       END IF;
       IF p_command NOT IN ('RECORD_CONTACTED', 'RECORD_CONNECTED', 'MARK_UNREACHABLE') THEN
         RETURN false;
       END IF;
       IF coalesce(cardinality(p_subject_person_ids), 0) > 16
          OR coalesce(cardinality(p_subject_person_ids), 0) <>
             (SELECT count(DISTINCT subject) FROM unnest(coalesce(p_subject_person_ids, '{}'::uuid[])) AS s(subject)) THEN
         RETURN false;
       END IF;

       PERFORM pg_advisory_xact_lock_shared(hashtextextended('REFERRAL_SUPPORT_RESOURCE:' || p_resource_id::text, 0));
       v_refs := CASE WHEN p_command = 'MARK_UNREACHABLE' THEN p_evidence -> 'evidenceRefs'
                     ELSE jsonb_build_array(p_evidence -> 'evidence') END;
       IF jsonb_typeof(v_refs) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
       IF jsonb_array_length(v_refs) = 0 THEN RETURN false; END IF;
       FOR v_reference IN SELECT * FROM jsonb_array_elements(v_refs) LOOP
         IF v_reference ->> 'sourceId' IS DISTINCT FROM 'referral-technical-occurrence-v1'
            OR v_reference ->> 'recordVersion' IS DISTINCT FROM '1' THEN
           RETURN false;
         END IF;

         SELECT e.occurred_at, p.subject_person_id INTO v_occurred_at, v_subject_person
           FROM referral_fixture.occurrences e
           JOIN referral_fixture.occurrence_permissions p ON p.id = e.permission_id
             AND (p.case_id, p.family_id, p.resource_id, p.resource_version)
               = (e.case_id, e.family_id, e.resource_id, e.resource_version)
           JOIN referral_fixture.resource_approvals ap
             ON (ap.resource_id, ap.resource_version) = (e.resource_id, e.resource_version)
           JOIN referral_fixture.case_scopes s ON (s.case_id, s.family_id) = (e.case_id, e.family_id)
          WHERE e.id::text = v_reference ->> 'recordId'
            AND (e.case_id, e.family_id, e.referral_id, e.resource_id, e.resource_version)
              = (p_case_id, p_family_id, p_referral_id, p_resource_id, p_resource_version)
            AND e.recorded_by = public.app_account_id()
            AND p_command = ANY(p.allowed_uses)
            AND e.method <> '' AND e.target <> ''
            AND e.occurred_at <= clock_timestamp()
            AND p.use_revoked_at IS NULL AND p.valid_from <= e.occurred_at
            AND (p.valid_until IS NULL OR p.valid_until > clock_timestamp())
            AND referral_fixture.resource_and_case_qualified_at(
              e.case_id, e.family_id, e.resource_id, e.resource_version, e.occurred_at
            )
            AND CASE p_command
                  WHEN 'RECORD_CONTACTED' THEN e.kind = 'CONTACT'
                  WHEN 'RECORD_CONNECTED' THEN e.kind = 'HANDOFF' AND e.observed_outcome = 'CONNECTED'
                  WHEN 'MARK_UNREACHABLE' THEN e.kind = 'CONTACT' AND e.observed_outcome = 'FAILED'
                END
          FOR SHARE OF e, p, ap, s;
         IF NOT FOUND OR (v_index = 0 AND date_trunc('milliseconds', v_occurred_at)
            IS DISTINCT FROM (p_evidence ->> 'occurredAt')::timestamptz) THEN
           RETURN false;
         END IF;
         -- The exact declared subject set must cover every referenced
         -- occurrence and nothing more.
         IF v_subject_person IS NOT NULL
            AND NOT (v_subject_person = ANY (coalesce(p_subject_person_ids, '{}'::uuid[]))) THEN
           RETURN false;
         END IF;
         v_index := v_index + 1;
       END LOOP;
       IF EXISTS (
         SELECT 1 FROM unnest(coalesce(p_subject_person_ids, '{}'::uuid[])) AS declared(subject)
          WHERE NOT EXISTS (
            SELECT 1
              FROM jsonb_array_elements(v_refs) AS ref
              JOIN referral_fixture.occurrences e2 ON e2.id::text = ref ->> 'recordId'
              JOIN referral_fixture.occurrence_permissions p2 ON p2.id = e2.permission_id
             WHERE p2.subject_person_id = declared.subject
               AND (e2.case_id, e2.family_id, e2.resource_id, e2.resource_version)
                 = (p_case_id, p_family_id, p_resource_id, p_resource_version)
          )
       ) THEN
         RETURN false;
       END IF;
       RETURN true;
     END
     $$;
`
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
    recordedBy: string;
    processing:
      | { readonly kind: 'NOT_REQUIRED' }
      | { readonly kind: 'REQUIRED'; readonly subjectPersonId: string };
    kind: 'CONTACT' | 'HANDOFF' | 'SEND_ONLY'; outcome: 'UNKNOWN' | 'CONNECTED' | 'FAILED';
    allowedUses?: readonly ReferralEvidenceRequest['use'][];
  },
): Promise<{ reference: ReferralEvidenceRef; permissionId: string }> {
  const id = crypto.randomUUID();
  const permissionId = crypto.randomUUID();
  const { caseId, familyId, referralId, resourceId, resourceVersion, recordedBy, kind, outcome, processing } = scope;
  const subjectPersonId = processing.kind === 'REQUIRED' ? processing.subjectPersonId : null;
  const defaultUses: ReferralEvidenceRequest['use'][] = [];
  if (kind === 'CONTACT') {
    defaultUses.push('RECORD_CONTACTED');
    if (outcome === 'FAILED') defaultUses.push('MARK_UNREACHABLE');
  }
  if (kind === 'HANDOFF' && outcome === 'CONNECTED') {
    defaultUses.push('RECORD_CONNECTED', 'VERIFY_CURRENT_HANDOFF');
  }
  await client.query(
    `INSERT INTO referral_fixture.occurrence_permissions
       (id, case_id, family_id, resource_id, resource_version, valid_from, valid_until,
        use_revoked_at, subject_person_id, processing_required, allowed_uses)
     VALUES ($1, $2, $3, $4, $5, clock_timestamp() - interval '1 minute', NULL, NULL, $6, $7, $8)`,
    [permissionId, caseId, familyId, resourceId, resourceVersion, subjectPersonId, processing.kind === 'REQUIRED', scope.allowedUses ?? defaultUses],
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
    async resolveProcessingScope({ use, reference, referral, actorAccountId }) {
      if (reference.sourceId !== OCCURRENCE_SOURCE) return { status: 'UNAVAILABLE' };
      if (reference.recordVersion !== '1' || !/^[a-f0-9-]{36}$/i.test(reference.recordId)) return { status: 'INVALID' };
      const { rows: [permission] } = await tx.query<{ subject_person_id: string | null; processing_required: boolean }>(
        `SELECT p.subject_person_id, p.processing_required
           FROM referral_fixture.occurrences e
           JOIN referral_fixture.occurrence_permissions p ON p.id = e.permission_id
             AND (p.case_id, p.family_id, p.resource_id, p.resource_version)
               = (e.case_id, e.family_id, e.resource_id, e.resource_version)
          WHERE e.id = $1 AND e.referral_id = $2 AND e.case_id = $3
            AND e.family_id = $4 AND e.resource_id = $5 AND e.resource_version = $6
            AND (e.recorded_by = $7 OR $8 = 'VERIFY_CURRENT_HANDOFF')
            AND $8 = ANY(p.allowed_uses)
            AND p.use_revoked_at IS NULL AND p.valid_from <= clock_timestamp()
            AND (p.valid_until IS NULL OR p.valid_until > clock_timestamp())
          FOR SHARE OF p`,
        [reference.recordId, referral.id, referral.caseId, referral.familyId, referral.resourceId,
          referral.resourceVersion, actorAccountId, use],
      );
      if (!permission) return { status: 'INVALID' };
      if (permission.processing_required !== (permission.subject_person_id !== null)) return { status: 'INVALID' };
      return permission.processing_required
        ? { status: 'VERIFIED', processing: { kind: 'REQUIRED', subjectPersonId: permission.subject_person_id! } }
        : { status: 'VERIFIED', processing: { kind: 'NOT_REQUIRED' } };
    },
    async resolve({ use, reference, referral, actorAccountId }) {
      if (reference.sourceId !== OCCURRENCE_SOURCE) return { status: 'UNAVAILABLE' };
      if (reference.recordVersion !== '1' || !/^[a-f0-9-]{36}$/i.test(reference.recordId)) return { status: 'INVALID' };
      await tx.query(
        "SELECT pg_advisory_xact_lock_shared(hashtextextended('REFERRAL_SUPPORT_RESOURCE:' || $1::uuid::text, 0))",
        [referral.resourceId],
      );
      await tx.query(
        'SELECT 1 FROM referral_fixture.case_scopes WHERE case_id = $1 AND family_id = $2 FOR SHARE',
        [referral.caseId, referral.familyId],
      );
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
         WHERE e.id::text = $1 AND e.referral_id = $2 AND e.case_id = $3
           AND e.family_id = $4 AND e.resource_id = $5 AND e.resource_version = $6
           AND (e.recorded_by = $7 OR $8 = 'VERIFY_CURRENT_HANDOFF')
           AND e.method <> '' AND e.target <> ''
           AND p.use_revoked_at IS NULL AND p.valid_from <= e.occurred_at
           AND (p.valid_until IS NULL OR p.valid_until > clock_timestamp())
           AND referral_fixture.resource_and_case_qualified_at(
             e.case_id, e.family_id, e.resource_id, e.resource_version, e.occurred_at
           )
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

/** Isolated synthetic Staff-disclosure source: no production registration or user input. */
export function referralTestSelectionSource(tx: pg.PoolClient): ReferralContactSelectionSource {
  const args = (s: ReferralSelectionScope) => [s.actorAccountId,s.actorPersonId,s.assignmentId,
    s.caseId,s.familyId,s.referralId,s.resourceId,s.resourceVersion];
  const where = `FROM referral_fixture.staff_display_releases d
    JOIN referral_fixture.occurrences e ON e.id=d.occurrence_id
    JOIN referral_fixture.occurrence_permissions p ON p.id=e.permission_id
    WHERE (d.actor_account_id,d.actor_person_id,d.assignment_id,d.case_id,d.family_id,d.referral_id,d.resource_id,d.resource_version)
        =($1,$2,$3,$4,$5,$6,$7,$8)
    AND (e.recorded_by,e.case_id,e.family_id,e.referral_id,e.resource_id,e.resource_version)
        =(d.actor_account_id,d.case_id,d.family_id,d.referral_id,d.resource_id,d.resource_version)
    AND e.kind='CONTACT' AND d.revoked_at IS NULL AND (d.valid_until IS NULL OR d.valid_until > clock_timestamp())
    AND p.use_revoked_at IS NULL AND 'RECORD_CONTACTED'=ANY(p.allowed_uses)
    AND p.valid_from <= clock_timestamp() AND (p.valid_until IS NULL OR p.valid_until > clock_timestamp())`;
  return {
    async list(scope) {
      const {rows} = await tx.query<{id:string}>('SELECT e.id '+where+' ORDER BY e.occurred_at,e.id FOR SHARE OF d,p',args(scope));
      return {status:'VERIFIED', scope, validUntil:null, references:rows.map(r=>({sourceId:OCCURRENCE_SOURCE,recordId:r.id,recordVersion:'1'}))};
    },
    async display(scope,reference) {
      if (reference.sourceId!==OCCURRENCE_SOURCE || reference.recordVersion!=='1') return {status:'UNAVAILABLE'};
      const {rows:[row]}=await tx.query<{service_label:string;description:string;valid_until:Date|null}>(
        'SELECT d.service_label,d.description,d.valid_until '+where+' AND e.id=$9 FOR SHARE OF d,p',[...args(scope),reference.recordId]);
      return row ? {status:'VERIFIED',scope,evidence:reference,serviceLabel:row.service_label,description:row.description,validUntil:row.valid_until}
        : {status:'UNAVAILABLE'};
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

export async function withdrawReferralTestResource(
  client: FixtureWriter, key: string, startsAfterSeconds = 0,
): Promise<void> {
  const resource = referralFixtureResource(key);
  await insertResourceFixture(client, {
    ...resource,
    resourceVersion: resource.resourceVersion + 1,
    approvalStatus: 'WITHDRAWN',
    validFromSeconds: startsAfterSeconds,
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
  return createPersistedReferralResourceSource({
    provenance: 'TEST',
    async readProjection({ caseId, familyId, resourceId, resourceVersion }) {
      type Projection = NonNullable<Awaited<ReturnType<
        Parameters<typeof createPersistedReferralResourceSource>[0]['readProjection']
      >>>;
      const { rows: [row] } = await tx.query<Projection>(
        'SELECT (resource).*, successor_at FROM referral_fixture.resource_projection($1, $2, $3, $4)',
        [caseId, familyId, resourceId, resourceVersion],
      );
      return row ?? null;
    },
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
            AND (approval.valid_until IS NULL OR approval.valid_until > clock_timestamp())
          FOR SHARE OF approval, scope`,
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

/** Isolated test deployment only. Selection, evidence coverage and approved
 * display are separately issued. Each complete selection revision includes all
 * its members in one immutable, row-locked publication (so additions cannot
 * appear outside the pinned publication, including an empty one). */
export async function installOutcomeFixture(client:FixtureWriter){
  // Readers have SELECT only. Publication owner changes contend on exactly the
  // same transaction-scoped lock, including publication of a first empty set.
  await client.query(`CREATE FUNCTION referral_fixture.lock_outcome_revision() RETURNS trigger LANGUAGE plpgsql
    SET search_path=pg_catalog,pg_temp AS $$
    DECLARE cid uuid; aid uuid;
    BEGIN
      IF TG_OP='UPDATE' AND (OLD.case_id,OLD.assignment_id) IS DISTINCT FROM (NEW.case_id,NEW.assignment_id)
        THEN RAISE EXCEPTION 'Immutable fixture scope'; END IF;
      IF TG_OP='DELETE' THEN cid:=OLD.case_id;aid:=OLD.assignment_id; ELSE cid:=NEW.case_id;aid:=NEW.assignment_id;END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended(TG_TABLE_NAME||':'||cid::text||':'||aid::text,0));
      IF TG_OP='DELETE' THEN RETURN OLD;END IF;RETURN NEW;
    END $$`);
  for(const name of ['outcome_selection','outcome_evidence','outcome_display'] as const){
    await client.query(`CREATE TABLE referral_fixture.${name}(
      case_id uuid, family_id uuid NOT NULL, assignment_id uuid, actor_account_id uuid NOT NULL, actor_person_id uuid NOT NULL,
      revision text NOT NULL, connected boolean NOT NULL, unreachable boolean NOT NULL,
      valid_until timestamptz, publication jsonb NOT NULL DEFAULT '[]',
      PRIMARY KEY(case_id,assignment_id));
      GRANT SELECT ON referral_fixture.${name} TO xiaoshuyin_app;
      CREATE TRIGGER serialize_publication BEFORE INSERT OR UPDATE OR DELETE ON referral_fixture.${name} FOR EACH ROW EXECUTE FUNCTION referral_fixture.lock_outcome_revision();
      ALTER TABLE referral_fixture.${name} ENABLE ROW LEVEL SECURITY;
      CREATE POLICY scoped_test_read ON referral_fixture.${name} FOR SELECT TO xiaoshuyin_app USING
      (case_id=NULLIF(current_setting('app.staff_case_id',true),'')::uuid AND
       assignment_id=NULLIF(current_setting('app.staff_assignment_id',true),'')::uuid AND
       actor_account_id=public.app_account_id() AND actor_person_id=public.app_person_id());`);
  }
}
const qscope=(s:OutcomeCaseScope)=>[s.caseId,s.familyId,s.assignmentId,s.actorAccountId,s.actorPersonId];
const lockOutcome=(tx:pg.PoolClient,name:string,s:OutcomeCaseScope)=>tx.query('SELECT pg_advisory_xact_lock_shared(hashtextextended($1,0))',[name+':'+s.caseId+':'+s.assignmentId]);
const whereOutcome='case_id=$1 AND family_id=$2 AND assignment_id=$3 AND actor_account_id=$4 AND actor_person_id=$5';
function fixtureCoverage(tx:pg.PoolClient,name:'outcome_selection'|'outcome_evidence'):OutcomeCaseCoverage['prepareCase']{
  return async(scope,signal)=>{
    signal.throwIfAborted();
    await lockOutcome(tx,name,scope);
    const r=await tx.query<{revision:string;valid_until:Date|null}>(`SELECT revision,valid_until FROM referral_fixture.${name} WHERE ${whereOutcome}
      AND connected AND unreachable AND jsonb_typeof(publication)='object'
      AND (valid_until IS NULL OR valid_until>clock_timestamp())`,qscope(scope));
    return r.rows.length===1?{status:'VERIFIED',scope,revision:r.rows[0]!.revision,validUntil:r.rows[0]!.valid_until,
      purposes:['RECORD_CONNECTED','MARK_UNREACHABLE']}:{status:'UNAVAILABLE'};
  };
}
export const fixtureOutcomeEvidence=(tx:pg.PoolClient):ReferralEvidenceSource=>({
  ...referralTestEvidenceSource(tx),prepareCase:fixtureCoverage(tx,'outcome_evidence'),
});
export const fixtureOutcomeSelection=(tx:pg.PoolClient):ReferralOutcomeSelectionSource=>({
  prepareCase:fixtureCoverage(tx,'outcome_selection'),
  async list(scope,revision,signal){
    signal.throwIfAborted();
    const r=await tx.query<{choices:OutcomeChoice[]|null;valid_until:Date|null}>(`SELECT publication->$7::text->'choices' AS choices,valid_until
      FROM referral_fixture.outcome_selection WHERE ${whereOutcome} AND revision=$6 AND connected AND unreachable
      AND (valid_until IS NULL OR valid_until>clock_timestamp()) AND (
        NOT(publication ? $7::text) OR (publication->$7::text->'scope' = $8::jsonb
          AND jsonb_typeof(publication->$7::text->'choices')='array'))`,
      [...qscope(scope),revision,scope.referralId,JSON.stringify(scope)]);
    return r.rows.length===1?{status:'VERIFIED',scope,revision,choices:r.rows[0]!.choices??[],validUntil:r.rows[0]!.valid_until}:{status:'UNAVAILABLE'};
  },
  async display(scope,revision,choice,signal){
    signal.throwIfAborted();
    await lockOutcome(tx,'outcome_display',scope);
    const r=await tx.query<{val:{scope:OutcomeScope;choice:OutcomeChoice;serviceLabel:string;description:string};valid_until:Date|null}>(`SELECT entry AS val,valid_until
      FROM referral_fixture.outcome_display d CROSS JOIN LATERAL jsonb_array_elements(d.publication) entry
      WHERE ${whereOutcome} AND revision=$6 AND entry->'scope'=$7::jsonb AND entry->'choice'=$8::jsonb
      AND connected AND unreachable AND (valid_until IS NULL OR valid_until>clock_timestamp())`,
      [...qscope(scope),revision,JSON.stringify(scope),JSON.stringify(choice)]);
    return r.rows.length===1?{status:'VERIFIED',...r.rows[0]!.val,revision,validUntil:r.rows[0]!.valid_until}:{status:'UNAVAILABLE'};
  },
});
