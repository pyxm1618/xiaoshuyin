-- ============================================================
-- Slice 35 — Referral Foundation (Group I)
-- Migration: 079_referral_foundation.sql
--
-- Additive only. Historical migrations 001–077 remain immutable.
-- The runner wraps this file in one transaction; no top-level
-- BEGIN/COMMIT is allowed here.
--
-- Scope:
--   1. support_resources — exact versioned resource identity, source,
--      approval basis, applicability and validity; append-only.
--   2. referrals — independent Case/Family-scoped aggregate with the
--      six frozen statuses, legal-transition guard and append-only
--      history through the existing case_events owner.
--   3. Existing case_events / business_audit_events / idempotency_keys
--      finite-vocabulary extensions for Referral only.
--   4. Referral event/audit consistency guards (same transaction).
--   5. EXCEPTION_SUPPORT exact-Case Staff context, verifier and RLS
--      (REFERRAL_EXCEPTION_SUPPORT purpose selector). No Safety
--      capability or household Family context is reused or widened.
-- ============================================================

-- --------------------------------------------------------------------------
-- 1. support_resources
--
-- One row is one exact (resource_id, resource_version) identity. Effective
-- updates are represented by a new version row (or a WITHDRAWN approval
-- row), never by rewriting a prior version. Availability is NOT a column:
-- it is resolved from the current approval/source/validity facts at use
-- time, so a stored boolean can never assert availability.
-- --------------------------------------------------------------------------

CREATE TABLE support_resources (
  id                    uuid PRIMARY KEY DEFAULT uuidv7(),
  resource_id           uuid NOT NULL,
  resource_version      integer NOT NULL,
  provenance            text NOT NULL,
  source_id             text NOT NULL,
  source_record_id      text NOT NULL,
  source_record_version text NOT NULL,
  content_hash          text NOT NULL,
  approval_ref          text NOT NULL,
  approval_status       text NOT NULL,
  display_name          text NOT NULL,
  contact_path          text NOT NULL,
  applicable_audience   text NOT NULL,
  applicable_region     text NOT NULL,
  applicable_purpose    text NOT NULL,
  valid_from            timestamptz NOT NULL,
  valid_until           timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT support_resources_version_identity_key
    UNIQUE (resource_id, resource_version),

  CONSTRAINT support_resources_version_check
    CHECK (resource_version BETWEEN 1 AND 2147483647),

  CONSTRAINT support_resources_provenance_check
    CHECK (provenance IN ('APPROVED', 'TEST')),

  CONSTRAINT support_resources_source_id_check
    CHECK (source_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
           AND octet_length(convert_to(source_id, 'UTF8')) <= 128),

  CONSTRAINT support_resources_source_record_id_check
    CHECK (source_record_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
           AND octet_length(convert_to(source_record_id, 'UTF8')) <= 128),

  CONSTRAINT support_resources_source_record_version_check
    CHECK (source_record_version ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
           AND octet_length(convert_to(source_record_version, 'UTF8')) <= 128),

  CONSTRAINT support_resources_content_hash_check
    CHECK (content_hash ~ '^[0-9a-f]{64}$'),

  CONSTRAINT support_resources_approval_ref_check
    CHECK (btrim(approval_ref) <> '' AND length(approval_ref) <= 500),

  CONSTRAINT support_resources_approval_status_check
    CHECK (approval_status IN ('APPROVED', 'WITHDRAWN')),

  CONSTRAINT support_resources_display_name_check
    CHECK (btrim(display_name) <> '' AND length(display_name) <= 200),

  CONSTRAINT support_resources_contact_path_check
    CHECK (btrim(contact_path) <> '' AND length(contact_path) <= 500),

  CONSTRAINT support_resources_audience_check
    CHECK (btrim(applicable_audience) <> '' AND length(applicable_audience) <= 200),

  CONSTRAINT support_resources_region_check
    CHECK (btrim(applicable_region) <> '' AND length(applicable_region) <= 200),

  CONSTRAINT support_resources_purpose_check
    CHECK (btrim(applicable_purpose) <> '' AND length(applicable_purpose) <= 200),

  CONSTRAINT support_resources_validity_window_check
    CHECK (valid_until IS NULL OR valid_until > valid_from)
);

CREATE FUNCTION app.guard_support_resource_append_only()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'SUPPORT_RESOURCE_HISTORY_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  PERFORM pg_advisory_xact_lock(
    hashtextextended('REFERRAL_SUPPORT_RESOURCE:' || NEW.resource_id::text, 0)
  );
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION app.guard_support_resource_append_only() FROM PUBLIC;

CREATE TRIGGER support_resources_append_only
  BEFORE INSERT OR UPDATE OR DELETE ON support_resources
  FOR EACH ROW
  EXECUTE FUNCTION app.guard_support_resource_append_only();

CREATE FUNCTION app.referral_current_family_manager(p_family_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT p_family_id = public.app_family_id()
     AND public.app_current_purpose() = 'FAMILY_MANAGEMENT'
     AND EXISTS (
       SELECT 1
         FROM public.families family
         JOIN public.family_members membership ON membership.family_id = family.id
         JOIN public.persons person ON person.id = membership.person_id
        WHERE family.id = p_family_id
          AND family.created_by_person_id = person.id
          AND person.id = public.app_person_id()
          AND person.account_id = public.app_account_id()
     )
$function$;

REVOKE ALL ON FUNCTION app.referral_current_family_manager(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.referral_current_family_manager(uuid) TO xiaoshuyin_app;

-- Currentness must see withdrawal versions that the app role cannot read.
-- The bounded result and shared lock keep the source check in this transaction.
CREATE FUNCTION app.referral_resource_current(p_resource_id uuid, p_resource_version integer)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  v_now timestamptz;
BEGIN
  IF session_user <> 'xiaoshuyin_app'
     OR public.app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT'
     OR public.app_family_id() IS NULL
     OR public.app_person_id() IS NULL
     OR public.app_account_id() IS NULL
     OR p_resource_id IS NULL
     OR p_resource_version IS NULL
     OR p_resource_version < 1
     OR current_setting('transaction_isolation') <> 'read committed' THEN
    RETURN false;
  END IF;

  PERFORM pg_advisory_xact_lock_shared(
    hashtextextended('REFERRAL_SUPPORT_RESOURCE:' || p_resource_id::text, 0)
  );

  IF app.referral_current_family_manager(public.app_family_id()) IS NOT TRUE
     OR NOT EXISTS (
       SELECT 1 FROM public.accounts
        WHERE id = public.app_account_id() AND status = 'ACTIVE'
     ) THEN
    RETURN false;
  END IF;

  v_now := clock_timestamp();
  RETURN COALESCE((
    SELECT resource_version = p_resource_version
           AND approval_status = 'APPROVED'
           AND (valid_until IS NULL OR valid_until > v_now)
      FROM public.support_resources
     WHERE resource_id = p_resource_id AND valid_from <= v_now
     ORDER BY resource_version DESC
     LIMIT 1
  ), false);
END
$function$;

REVOKE ALL ON FUNCTION app.referral_resource_current(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.referral_resource_current(uuid, integer) TO xiaoshuyin_app;

CREATE FUNCTION app.referral_resource_projection_matches(
  p_resource_id uuid, p_resource_version integer, p_content_hash text
)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
  IF p_content_hash IS NULL OR app.referral_resource_current(p_resource_id, p_resource_version) IS NOT TRUE THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM public.support_resources
     WHERE resource_id = p_resource_id AND resource_version = p_resource_version
       AND content_hash = p_content_hash
  );
END
$function$;
REVOKE ALL ON FUNCTION app.referral_resource_projection_matches(uuid, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.referral_resource_projection_matches(uuid, integer, text) TO xiaoshuyin_app;

-- An already registered successor may take effect without a concurrent writer.
-- The currentness check takes the resource fence before this clock bound is read.
CREATE FUNCTION app.referral_resource_successor_at(p_resource_id uuid, p_resource_version integer)
RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
  IF app.referral_resource_current(p_resource_id, p_resource_version) IS NOT TRUE THEN
    RETURN clock_timestamp();
  END IF;
  RETURN (
    SELECT min(valid_from) FROM public.support_resources
     WHERE resource_id = p_resource_id AND resource_version > p_resource_version
  );
END
$function$;
REVOKE ALL ON FUNCTION app.referral_resource_successor_at(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.referral_resource_successor_at(uuid, integer) TO xiaoshuyin_app;

-- --------------------------------------------------------------------------
-- 2. referrals
-- --------------------------------------------------------------------------

CREATE TABLE referrals (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  case_id          uuid NOT NULL,
  family_id        uuid NOT NULL,
  resource_id      uuid NOT NULL,
  resource_version integer NOT NULL,
  status           text NOT NULL DEFAULT 'PROPOSED',
  version          integer NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT referrals_case_family_fk
    FOREIGN KEY (case_id, family_id)
    REFERENCES cases (id, family_id)
    ON DELETE RESTRICT,

  CONSTRAINT referrals_resource_version_fk
    FOREIGN KEY (resource_id, resource_version)
    REFERENCES support_resources (resource_id, resource_version)
    ON DELETE RESTRICT,

  CONSTRAINT referrals_status_check
    CHECK (status IN (
      'PROPOSED', 'ACCEPTED', 'CONTACTED', 'CONNECTED', 'DECLINED', 'UNREACHABLE'
    )),

  CONSTRAINT referrals_version_check
    CHECK (version BETWEEN 1 AND 2147483647)
);

CREATE INDEX referrals_family_case_idx
  ON referrals (family_id, case_id, created_at ASC, id ASC);

CREATE INDEX referrals_case_idx
  ON referrals (case_id, created_at ASC, id ASC);

-- Only the six frozen commands advance the aggregate, each by exactly one
-- version. Any other write (identity rewrite, skip, same-state update,
-- resurrection of DECLINED/UNREACHABLE, deletion) is rejected here as the
-- physical last line of defence.
CREATE FUNCTION app.guard_referral_transition()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'REFERRAL_DELETE_FORBIDDEN' USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PROPOSED' OR NEW.version <> 1 THEN
      RAISE EXCEPTION 'REFERRAL_INITIAL_STATE_INVALID' USING ERRCODE = '23514';
    END IF;
    IF current_user = 'xiaoshuyin_app'
       AND app.referral_resource_current(NEW.resource_id, NEW.resource_version) IS NOT TRUE THEN
      RAISE EXCEPTION 'REFERRAL_RESOURCE_UNAVAILABLE' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.id <> NEW.id
     OR OLD.case_id <> NEW.case_id
     OR OLD.family_id <> NEW.family_id
     OR OLD.resource_id <> NEW.resource_id
     OR OLD.resource_version <> NEW.resource_version
     OR OLD.created_at <> NEW.created_at THEN
    RAISE EXCEPTION 'REFERRAL_IDENTITY_IMMUTABLE' USING ERRCODE = '23514';
  END IF;

  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'REFERRAL_VERSION_INVALID' USING ERRCODE = '23514';
  END IF;

  IF NEW.updated_at < OLD.updated_at THEN
    RAISE EXCEPTION 'REFERRAL_TIMESTAMP_INVALID' USING ERRCODE = '23514';
  END IF;

  IF NOT (
       (OLD.status = 'PROPOSED'  AND NEW.status = 'ACCEPTED')
    OR (OLD.status = 'ACCEPTED'  AND NEW.status = 'CONTACTED')
    OR (OLD.status = 'CONTACTED' AND NEW.status = 'CONNECTED')
    OR (OLD.status = 'CONTACTED' AND NEW.status = 'UNREACHABLE')
    OR (OLD.status IN ('PROPOSED', 'ACCEPTED', 'CONTACTED', 'CONNECTED', 'UNREACHABLE')
        AND NEW.status = 'DECLINED')
  ) THEN
    RAISE EXCEPTION 'REFERRAL_TRANSITION_INVALID' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION app.guard_referral_transition() FROM PUBLIC;

CREATE TRIGGER referrals_transition_guard
  BEFORE INSERT OR UPDATE OR DELETE ON referrals
  FOR EACH ROW
  EXECUTE FUNCTION app.guard_referral_transition();

-- --------------------------------------------------------------------------
-- 3. Existing finite vocabularies — Referral literals appended only.
-- --------------------------------------------------------------------------

DO $vocab$
DECLARE
  current_def text;
  current_expr text;
  referral_commands CONSTANT text := $commands$
    'REFERRAL_CREATE', 'REFERRAL_ACCEPT', 'REFERRAL_DECLINE',
    'REFERRAL_RECORD_CONTACTED', 'REFERRAL_RECORD_CONNECTED', 'REFERRAL_MARK_UNREACHABLE'
  $commands$;
BEGIN
  SELECT pg_get_constraintdef(oid, true) INTO current_def
    FROM pg_constraint
   WHERE conrelid = 'idempotency_keys'::regclass
     AND conname = 'idempotency_keys_command_type_check';
  IF current_def IS NULL OR current_def NOT LIKE 'CHECK (%' THEN
    RAISE EXCEPTION 'idempotency command authority missing';
  END IF;
  current_expr := substring(current_def FROM 8 FOR char_length(current_def) - 8);
  ALTER TABLE idempotency_keys DROP CONSTRAINT idempotency_keys_command_type_check;
  EXECUTE format($ddl$
    ALTER TABLE idempotency_keys
      ADD CONSTRAINT idempotency_keys_command_type_check CHECK (
        (%s)
        OR command_type IN (%s)
      )
  $ddl$, current_expr, referral_commands);

  SELECT pg_get_constraintdef(oid, true) INTO current_def
    FROM pg_constraint
   WHERE conrelid = 'idempotency_keys'::regclass
     AND conname = 'idempotency_keys_key_representation_check';
  IF current_def IS NULL OR current_def NOT LIKE 'CHECK (%' THEN
    RAISE EXCEPTION 'idempotency key representation authority missing';
  END IF;
  current_expr := substring(current_def FROM 8 FOR char_length(current_def) - 8);
  ALTER TABLE idempotency_keys DROP CONSTRAINT idempotency_keys_key_representation_check;
  EXECUTE format($ddl$
    ALTER TABLE idempotency_keys
      ADD CONSTRAINT idempotency_keys_key_representation_check CHECK (
        CASE WHEN command_type IN (%s)
          THEN idempotency_key IS NULL AND idempotency_key_bytes IS NOT NULL
          ELSE (%s)
        END
      )
  $ddl$, referral_commands, current_expr);
END
$vocab$;

DO $vocab$
DECLARE
  current_def text;
  current_expr text;
BEGIN
  SELECT pg_get_constraintdef(oid, true) INTO current_def
    FROM pg_constraint
   WHERE conrelid = 'business_audit_events'::regclass
     AND conname = 'business_audit_events_resource_type_check';
  IF current_def IS NULL OR current_def NOT LIKE 'CHECK (%' THEN
    RAISE EXCEPTION 'business audit resource authority missing';
  END IF;
  current_expr := substring(current_def FROM 8 FOR char_length(current_def) - 8);
  ALTER TABLE business_audit_events DROP CONSTRAINT business_audit_events_resource_type_check;
  EXECUTE format($ddl$
    ALTER TABLE business_audit_events
      ADD CONSTRAINT business_audit_events_resource_type_check CHECK (
        (%s) OR resource_type = 'REFERRAL'
      )
  $ddl$, current_expr);

  SELECT pg_get_constraintdef(oid, true) INTO current_def
    FROM pg_constraint
   WHERE conrelid = 'business_audit_events'::regclass
     AND conname = 'business_audit_events_event_type_check';
  IF current_def IS NULL OR current_def NOT LIKE 'CHECK (%' THEN
    RAISE EXCEPTION 'business audit event authority missing';
  END IF;
  current_expr := substring(current_def FROM 8 FOR char_length(current_def) - 8);
  ALTER TABLE business_audit_events DROP CONSTRAINT business_audit_events_event_type_check;
  EXECUTE format($ddl$
    ALTER TABLE business_audit_events
      ADD CONSTRAINT business_audit_events_event_type_check CHECK (
        (%s)
        OR event_type IN (
          'REFERRAL_CREATED',
          'REFERRAL_ACCEPTED',
          'REFERRAL_CONTACTED',
          'REFERRAL_CONNECTED',
          'REFERRAL_DECLINED',
          'REFERRAL_UNREACHABLE'
        )
      )
  $ddl$, current_expr);
END
$vocab$;

DO $vocab$
DECLARE
  current_def text;
  current_expr text;
BEGIN
  SELECT pg_get_constraintdef(oid, true) INTO current_def
    FROM pg_constraint
   WHERE conrelid = 'case_events'::regclass
     AND conname = 'case_events_event_type_check';
  IF current_def IS NULL OR current_def NOT LIKE 'CHECK (%' THEN
    RAISE EXCEPTION 'case event type authority missing';
  END IF;
  current_expr := substring(current_def FROM 8 FOR char_length(current_def) - 8);
  ALTER TABLE case_events DROP CONSTRAINT case_events_event_type_check;
  EXECUTE format($ddl$
    ALTER TABLE case_events
      ADD CONSTRAINT case_events_event_type_check CHECK (
        (%s)
        OR event_type IN (
          'REFERRAL_CREATED',
          'REFERRAL_ACCEPTED',
          'REFERRAL_CONTACTED',
          'REFERRAL_CONNECTED',
          'REFERRAL_DECLINED',
          'REFERRAL_UNREACHABLE'
        )
      )
  $ddl$, current_expr);
END
$vocab$;

DO $vocab$
DECLARE
  current_def text;
  current_expr text;
BEGIN
  SELECT pg_get_constraintdef(oid, true) INTO current_def
    FROM pg_constraint
   WHERE conrelid = 'case_events'::regclass
     AND conname = 'case_events_metadata_shape_check';
  IF current_def IS NULL OR current_def NOT LIKE 'CHECK (%' THEN
    RAISE EXCEPTION 'case event metadata authority missing';
  END IF;
  current_expr := substring(current_def FROM 8 FOR char_length(current_def) - 8);
  ALTER TABLE case_events DROP CONSTRAINT case_events_metadata_shape_check;
  EXECUTE format($ddl$
    ALTER TABLE case_events
      ADD CONSTRAINT case_events_metadata_shape_check CHECK (
        (%s)
        OR (
          event_type = 'REFERRAL_CREATED'
          AND jsonb_typeof(metadata) = 'object'
          AND metadata ? 'referralId' AND metadata ? 'resourceId'
          AND metadata ? 'resourceVersion' AND metadata ? 'fromStatus'
          AND metadata ? 'toStatus' AND metadata ? 'version'
          AND metadata - 'referralId' - 'resourceId' - 'resourceVersion'
                       - 'fromStatus' - 'toStatus' - 'version' - 'receiptId' = '{}'::jsonb
          AND jsonb_typeof(metadata -> 'referralId') = 'string'
          AND jsonb_typeof(metadata -> 'resourceId') = 'string'
          AND jsonb_typeof(metadata -> 'resourceVersion') = 'number'
          AND jsonb_typeof(metadata -> 'version') = 'number'
          AND metadata ->> 'fromStatus' = 'NONE'
          AND metadata ->> 'toStatus' = 'PROPOSED'
          AND (metadata ->> 'resourceVersion')::numeric = trunc((metadata ->> 'resourceVersion')::numeric)
          AND (metadata ->> 'resourceVersion')::numeric >= 1
          AND (metadata ->> 'version')::numeric = trunc((metadata ->> 'version')::numeric)
          AND (metadata ->> 'version')::numeric = 1
        )
        OR (
          event_type = 'REFERRAL_ACCEPTED'
          AND jsonb_typeof(metadata) = 'object'
          AND metadata ? 'referralId' AND metadata ? 'resourceId'
          AND metadata ? 'resourceVersion' AND metadata ? 'fromStatus'
          AND metadata ? 'toStatus' AND metadata ? 'version'
          AND metadata - 'referralId' - 'resourceId' - 'resourceVersion'
                       - 'fromStatus' - 'toStatus' - 'version' - 'receiptId' = '{}'::jsonb
          AND jsonb_typeof(metadata -> 'referralId') = 'string'
          AND jsonb_typeof(metadata -> 'resourceId') = 'string'
          AND jsonb_typeof(metadata -> 'resourceVersion') = 'number'
          AND jsonb_typeof(metadata -> 'version') = 'number'
          AND metadata ->> 'fromStatus' = 'PROPOSED'
          AND metadata ->> 'toStatus' = 'ACCEPTED'
          AND (metadata ->> 'resourceVersion')::numeric = trunc((metadata ->> 'resourceVersion')::numeric)
          AND (metadata ->> 'resourceVersion')::numeric >= 1
          AND (metadata ->> 'version')::numeric = trunc((metadata ->> 'version')::numeric)
          AND (metadata ->> 'version')::numeric >= 2
        )
        OR (
          event_type IN ('REFERRAL_CONTACTED', 'REFERRAL_CONNECTED')
          AND jsonb_typeof(metadata) = 'object'
          AND metadata ? 'referralId' AND metadata ? 'resourceId'
          AND metadata ? 'resourceVersion' AND metadata ? 'fromStatus'
          AND metadata ? 'toStatus' AND metadata ? 'version'
          AND metadata ? 'evidence' AND metadata ? 'occurredAt'
          AND metadata - 'referralId' - 'resourceId' - 'resourceVersion'
                       - 'fromStatus' - 'toStatus' - 'version' - 'receiptId'
                       - 'evidence' - 'occurredAt' - 'staffAssignmentId' - 'parentGrantId' = '{}'::jsonb
          AND jsonb_typeof(metadata -> 'staffAssignmentId') = 'string'
          AND jsonb_typeof(metadata -> 'parentGrantId') = 'string'
          AND metadata ? 'staffAssignmentId' AND metadata ? 'parentGrantId'
          AND jsonb_typeof(metadata -> 'referralId') = 'string'
          AND jsonb_typeof(metadata -> 'resourceId') = 'string'
          AND jsonb_typeof(metadata -> 'resourceVersion') = 'number'
          AND jsonb_typeof(metadata -> 'version') = 'number'
          AND CASE event_type
                WHEN 'REFERRAL_CONTACTED' THEN metadata ->> 'fromStatus' = 'ACCEPTED'
                                            AND metadata ->> 'toStatus' = 'CONTACTED'
                WHEN 'REFERRAL_CONNECTED' THEN metadata ->> 'fromStatus' = 'CONTACTED'
                                            AND metadata ->> 'toStatus' = 'CONNECTED'
                ELSE false
              END
          AND (metadata ->> 'resourceVersion')::numeric = trunc((metadata ->> 'resourceVersion')::numeric)
          AND (metadata ->> 'resourceVersion')::numeric >= 1
          AND (metadata ->> 'version')::numeric = trunc((metadata ->> 'version')::numeric)
          AND (metadata ->> 'version')::numeric >= 2
          AND jsonb_typeof(metadata -> 'evidence') = 'object'
          AND (metadata -> 'evidence') ? 'sourceId'
          AND (metadata -> 'evidence') ? 'recordId'
          AND (metadata -> 'evidence') ? 'recordVersion'
          AND (metadata -> 'evidence') - 'sourceId' - 'recordId' - 'recordVersion' = '{}'::jsonb
          AND jsonb_typeof(metadata -> 'evidence' -> 'sourceId') = 'string'
          AND jsonb_typeof(metadata -> 'evidence' -> 'recordId') = 'string'
          AND jsonb_typeof(metadata -> 'evidence' -> 'recordVersion') = 'string'
          AND length(metadata -> 'evidence' ->> 'sourceId') BETWEEN 1 AND 128
          AND length(metadata -> 'evidence' ->> 'recordId') BETWEEN 1 AND 128
          AND length(metadata -> 'evidence' ->> 'recordVersion') BETWEEN 1 AND 128
          AND jsonb_typeof(metadata -> 'occurredAt') = 'string'
          AND length(metadata ->> 'occurredAt') BETWEEN 1 AND 64
        )
        OR (
          event_type = 'REFERRAL_UNREACHABLE'
          AND jsonb_typeof(metadata) = 'object'
          AND metadata ? 'referralId' AND metadata ? 'resourceId'
          AND metadata ? 'resourceVersion' AND metadata ? 'fromStatus'
          AND metadata ? 'toStatus' AND metadata ? 'version'
          AND metadata ? 'evidenceRefs' AND metadata ? 'occurredAt'
          AND metadata - 'referralId' - 'resourceId' - 'resourceVersion'
                       - 'fromStatus' - 'toStatus' - 'version' - 'receiptId'
                       - 'evidenceRefs' - 'occurredAt' - 'staffAssignmentId' - 'parentGrantId' = '{}'::jsonb
          AND jsonb_typeof(metadata -> 'staffAssignmentId') = 'string'
          AND jsonb_typeof(metadata -> 'parentGrantId') = 'string'
          AND metadata ? 'staffAssignmentId' AND metadata ? 'parentGrantId'
          AND jsonb_typeof(metadata -> 'referralId') = 'string'
          AND jsonb_typeof(metadata -> 'resourceId') = 'string'
          AND jsonb_typeof(metadata -> 'resourceVersion') = 'number'
          AND jsonb_typeof(metadata -> 'version') = 'number'
          AND metadata ->> 'fromStatus' = 'CONTACTED'
          AND metadata ->> 'toStatus' = 'UNREACHABLE'
          AND (metadata ->> 'resourceVersion')::numeric = trunc((metadata ->> 'resourceVersion')::numeric)
          AND (metadata ->> 'resourceVersion')::numeric >= 1
          AND (metadata ->> 'version')::numeric = trunc((metadata ->> 'version')::numeric)
          AND (metadata ->> 'version')::numeric >= 2
          AND jsonb_typeof(metadata -> 'evidenceRefs') = 'array'
          AND jsonb_array_length(metadata -> 'evidenceRefs') >= 1
          AND jsonb_typeof(metadata -> 'occurredAt') = 'string'
          AND length(metadata ->> 'occurredAt') BETWEEN 1 AND 64
        )
        OR (
          event_type = 'REFERRAL_DECLINED'
          AND jsonb_typeof(metadata) = 'object'
          AND metadata ? 'referralId' AND metadata ? 'resourceId'
          AND metadata ? 'resourceVersion' AND metadata ? 'fromStatus'
          AND metadata ? 'toStatus' AND metadata ? 'version'
          AND metadata - 'referralId' - 'resourceId' - 'resourceVersion'
                       - 'fromStatus' - 'toStatus' - 'version' - 'receiptId' = '{}'::jsonb
          AND jsonb_typeof(metadata -> 'referralId') = 'string'
          AND jsonb_typeof(metadata -> 'resourceId') = 'string'
          AND jsonb_typeof(metadata -> 'resourceVersion') = 'number'
          AND jsonb_typeof(metadata -> 'version') = 'number'
          AND metadata ->> 'fromStatus' IN ('PROPOSED', 'ACCEPTED', 'CONTACTED', 'CONNECTED', 'UNREACHABLE')
          AND metadata ->> 'toStatus' = 'DECLINED'
          AND (metadata ->> 'resourceVersion')::numeric = trunc((metadata ->> 'resourceVersion')::numeric)
          AND (metadata ->> 'resourceVersion')::numeric >= 1
          AND (metadata ->> 'version')::numeric = trunc((metadata ->> 'version')::numeric)
          AND (metadata ->> 'version')::numeric >= 2
        )
      )
  $ddl$, current_expr);
END
$vocab$;

-- Exact one transition event per Referral version; history is append-only.
CREATE UNIQUE INDEX case_events_referral_transition_unique
  ON case_events (case_id, (metadata ->> 'referralId'), (metadata ->> 'version'))
  WHERE event_type IN (
    'REFERRAL_CREATED', 'REFERRAL_ACCEPTED', 'REFERRAL_CONTACTED',
    'REFERRAL_CONNECTED', 'REFERRAL_DECLINED', 'REFERRAL_UNREACHABLE'
  );

CREATE UNIQUE INDEX business_audit_referral_transition_unique
  ON business_audit_events (resource_id, (metadata -> 'version'))
  WHERE resource_type = 'REFERRAL';

-- --------------------------------------------------------------------------
-- 4. Referral history / audit consistency guards
-- --------------------------------------------------------------------------

CREATE UNIQUE INDEX case_events_referral_receipt_idx
  ON case_events ((metadata ->> 'receiptId'))
  WHERE event_type IN (
    'REFERRAL_CREATED', 'REFERRAL_ACCEPTED', 'REFERRAL_CONTACTED',
    'REFERRAL_CONNECTED', 'REFERRAL_DECLINED', 'REFERRAL_UNREACHABLE'
  ) AND metadata ? 'receiptId';

CREATE FUNCTION app.guard_referral_case_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_referral public.referrals%ROWTYPE;
  v_referral_id uuid;
  v_version integer;
  v_from text;
  v_to text;
  v_evidence jsonb;
  v_part text;
  v_staff_authority jsonb;
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.event_type IN (
       'REFERRAL_CREATED', 'REFERRAL_ACCEPTED', 'REFERRAL_CONTACTED',
       'REFERRAL_CONNECTED', 'REFERRAL_DECLINED', 'REFERRAL_UNREACHABLE'
     ) THEN
    RAISE EXCEPTION 'REFERRAL_EVENT_HISTORY_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  IF NEW.event_type NOT IN (
       'REFERRAL_CREATED', 'REFERRAL_ACCEPTED', 'REFERRAL_CONTACTED',
       'REFERRAL_CONNECTED', 'REFERRAL_DECLINED', 'REFERRAL_UNREACHABLE'
     ) THEN
    RETURN NEW;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'REFERRAL_EVENT_HISTORY_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF current_user = 'xiaoshuyin_app' THEN
    RAISE EXCEPTION 'REFERRAL_COMMAND_REQUIRED' USING ERRCODE = '42501';
  END IF;

  IF NEW.event_type IN ('REFERRAL_CONTACTED', 'REFERRAL_CONNECTED', 'REFERRAL_UNREACHABLE') THEN
    SELECT jsonb_build_object('staffAssignmentId', assignment.id, 'parentGrantId', assignment.capability_grant_id)
      INTO v_staff_authority
      FROM public.staff_assignments assignment
     WHERE assignment.id = NULLIF(current_setting('app.staff_assignment_id', true), '')::uuid
       AND assignment.case_id = NEW.case_id
       AND assignment.family_id = NEW.family_id
       AND assignment.account_id = NEW.actor_account_id
       AND assignment.capability_grant_id IS NOT NULL;
    IF v_staff_authority IS NULL OR app.staff_referral_case_authorized(NEW.case_id) IS NOT TRUE THEN
      RAISE EXCEPTION 'REFERRAL_EVENT_STAFF_AUTHORITY_REQUIRED' USING ERRCODE = '42501';
    END IF;
    NEW.metadata := NEW.metadata || v_staff_authority;
  END IF;

  IF NEW.metadata IS NULL
     OR jsonb_typeof(NEW.metadata) <> 'object'
     OR jsonb_typeof(NEW.metadata -> 'referralId') IS DISTINCT FROM 'string'
     OR jsonb_typeof(NEW.metadata -> 'resourceId') IS DISTINCT FROM 'string'
     OR jsonb_typeof(NEW.metadata -> 'resourceVersion') IS DISTINCT FROM 'number'
     OR jsonb_typeof(NEW.metadata -> 'version') IS DISTINCT FROM 'number'
     OR jsonb_typeof(NEW.metadata -> 'fromStatus') IS DISTINCT FROM 'string'
     OR jsonb_typeof(NEW.metadata -> 'toStatus') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'REFERRAL_EVENT_SCOPE_INVALID' USING ERRCODE = '23514';
  END IF;

  IF (NEW.metadata ->> 'referralId') !~
       '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR (NEW.metadata ->> 'version') !~ '^[0-9]{1,10}$'
     OR (NEW.metadata ->> 'resourceVersion') !~ '^[0-9]{1,10}$'
     OR (NEW.metadata ->> 'version')::numeric > 2147483647
     OR (NEW.metadata ->> 'resourceVersion')::numeric > 2147483647 THEN
    RAISE EXCEPTION 'REFERRAL_EVENT_SCOPE_INVALID' USING ERRCODE = '23514';
  END IF;

  v_referral_id := (NEW.metadata ->> 'referralId')::uuid;
  v_version := (NEW.metadata ->> 'version')::integer;
  v_from := NEW.metadata ->> 'fromStatus';
  v_to := NEW.metadata ->> 'toStatus';

  SELECT * INTO v_referral
    FROM public.referrals
   WHERE id = v_referral_id;

  IF NOT FOUND
     OR v_referral.case_id <> NEW.case_id
     OR v_referral.family_id <> NEW.family_id
     OR v_referral.status <> v_to
     OR v_referral.version <> v_version
     OR v_referral.resource_id::text <> (NEW.metadata ->> 'resourceId')
     OR v_referral.resource_version <> (NEW.metadata ->> 'resourceVersion')::integer THEN
    RAISE EXCEPTION 'REFERRAL_EVENT_SCOPE_INVALID' USING ERRCODE = '23514';
  END IF;

  IF v_version = 1 THEN
    IF NEW.event_type <> 'REFERRAL_CREATED' OR v_from <> 'NONE' THEN
      RAISE EXCEPTION 'REFERRAL_EVENT_CHAIN_INVALID' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NOT EXISTS (
      SELECT 1
        FROM public.case_events previous
       WHERE previous.case_id = NEW.case_id
         AND previous.family_id = NEW.family_id
         AND previous.event_type IN (
           'REFERRAL_CREATED', 'REFERRAL_ACCEPTED', 'REFERRAL_CONTACTED',
           'REFERRAL_CONNECTED', 'REFERRAL_DECLINED', 'REFERRAL_UNREACHABLE'
         )
         AND previous.metadata ->> 'referralId' = NEW.metadata ->> 'referralId'
         AND previous.metadata ->> 'version' = (v_version - 1)::text
         AND previous.metadata ->> 'toStatus' = v_from
    ) THEN
      RAISE EXCEPTION 'REFERRAL_EVENT_CHAIN_INVALID' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW.event_type IN ('REFERRAL_CONTACTED', 'REFERRAL_CONNECTED') THEN
    v_evidence := NEW.metadata -> 'evidence';
    FOREACH v_part IN ARRAY ARRAY['sourceId', 'recordId', 'recordVersion'] LOOP
      IF v_evidence ->> v_part !~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
         OR octet_length(convert_to(v_evidence ->> v_part, 'UTF8')) > 128 THEN
        RAISE EXCEPTION 'REFERRAL_EVIDENCE_INVALID' USING ERRCODE = '23514';
      END IF;
    END LOOP;
  ELSIF NEW.event_type = 'REFERRAL_UNREACHABLE' THEN
    FOR v_evidence IN SELECT * FROM jsonb_array_elements(NEW.metadata -> 'evidenceRefs') LOOP
      IF jsonb_typeof(v_evidence) <> 'object'
         OR NOT (v_evidence ? 'sourceId')
         OR NOT (v_evidence ? 'recordId')
         OR NOT (v_evidence ? 'recordVersion')
         OR v_evidence - 'sourceId' - 'recordId' - 'recordVersion' <> '{}'::jsonb THEN
        RAISE EXCEPTION 'REFERRAL_EVIDENCE_INVALID' USING ERRCODE = '23514';
      END IF;
      FOREACH v_part IN ARRAY ARRAY['sourceId', 'recordId', 'recordVersion'] LOOP
        IF jsonb_typeof(v_evidence -> v_part) <> 'string'
           OR v_evidence ->> v_part !~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
           OR octet_length(convert_to(v_evidence ->> v_part, 'UTF8')) > 128 THEN
          RAISE EXCEPTION 'REFERRAL_EVIDENCE_INVALID' USING ERRCODE = '23514';
        END IF;
      END LOOP;
    END LOOP;
  END IF;

  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION app.guard_referral_case_event() FROM PUBLIC;

CREATE TRIGGER case_events_referral_consistency
  BEFORE INSERT OR UPDATE OR DELETE ON case_events
  FOR EACH ROW
  EXECUTE FUNCTION app.guard_referral_case_event();

CREATE FUNCTION app.guard_referral_audit_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_referral public.referrals%ROWTYPE;
  v_referral_event boolean;
  v_staff_authority jsonb;
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.resource_type = 'REFERRAL' THEN
    RAISE EXCEPTION 'REFERRAL_AUDIT_HISTORY_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  v_referral_event := NEW.event_type IN (
    'REFERRAL_CREATED', 'REFERRAL_ACCEPTED', 'REFERRAL_CONTACTED',
    'REFERRAL_CONNECTED', 'REFERRAL_DECLINED', 'REFERRAL_UNREACHABLE'
  );
  IF (NEW.resource_type = 'REFERRAL') IS DISTINCT FROM v_referral_event THEN
    RAISE EXCEPTION 'REFERRAL_AUDIT_SCOPE_INVALID' USING ERRCODE = '23514';
  END IF;
  IF NEW.resource_type <> 'REFERRAL' THEN
    RETURN NEW;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'REFERRAL_AUDIT_HISTORY_IMMUTABLE' USING ERRCODE = '23514';
  END IF;

  IF current_user = 'xiaoshuyin_app' THEN
    RAISE EXCEPTION 'REFERRAL_COMMAND_REQUIRED' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_referral
    FROM public.referrals
   WHERE id = NEW.resource_id;

  IF NOT FOUND
     OR v_referral.family_id IS DISTINCT FROM NEW.family_id
     OR NEW.actor_account_id IS NULL
     OR (current_user = 'xiaoshuyin_app' AND NEW.actor_account_id IS DISTINCT FROM app_account_id())
     OR NEW.metadata IS DISTINCT FROM jsonb_build_object(
       'status', v_referral.status, 'version', v_referral.version
     )
     OR NOT EXISTS (
       SELECT 1
         FROM public.case_events history
        WHERE history.case_id = v_referral.case_id
          AND history.family_id = v_referral.family_id
          AND history.actor_account_id = NEW.actor_account_id
          AND history.event_type = NEW.event_type
          AND history.metadata ->> 'referralId' = v_referral.id::text
          AND history.metadata ->> 'version' = v_referral.version::text
     ) THEN
    RAISE EXCEPTION 'REFERRAL_AUDIT_SCOPE_INVALID' USING ERRCODE = '23514';
  END IF;

  IF NEW.event_type IN ('REFERRAL_CONTACTED', 'REFERRAL_CONNECTED', 'REFERRAL_UNREACHABLE') THEN
    SELECT jsonb_build_object(
      'staffAssignmentId', history.metadata -> 'staffAssignmentId',
      'parentGrantId', history.metadata -> 'parentGrantId'
    ) INTO STRICT v_staff_authority
      FROM public.case_events history
     WHERE history.case_id = v_referral.case_id
       AND history.event_type = NEW.event_type
       AND history.metadata ->> 'referralId' = NEW.resource_id::text
       AND history.metadata ->> 'version' = v_referral.version::text;
    NEW.metadata := NEW.metadata || v_staff_authority;
  END IF;

  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION app.guard_referral_audit_event() FROM PUBLIC;

CREATE TRIGGER business_audit_referral_consistency
  BEFORE INSERT OR UPDATE OR DELETE ON business_audit_events
  FOR EACH ROW
  EXECUTE FUNCTION app.guard_referral_audit_event();

-- The writer adds the event and audit after changing the aggregate. Check the
-- other direction at commit so every committed version has its exact pair.
CREATE FUNCTION app.require_referral_transition_history()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_previous_status text := 'NONE';
  v_command_type text;
  v_response_status integer;
  v_receipt_id text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    v_previous_status := OLD.status;
  END IF;

  SELECT history.metadata ->> 'receiptId' INTO v_receipt_id
      FROM public.case_events history
      JOIN public.business_audit_events audit
        ON audit.resource_type = 'REFERRAL'
       AND audit.resource_id = NEW.id
       AND audit.family_id = history.family_id
       AND audit.event_type = history.event_type
       AND audit.actor_account_id = history.actor_account_id
       AND audit.metadata = jsonb_build_object('status', NEW.status, 'version', NEW.version)
         || CASE WHEN NEW.status IN ('CONTACTED', 'CONNECTED', 'UNREACHABLE')
           THEN jsonb_build_object(
             'staffAssignmentId', history.metadata -> 'staffAssignmentId',
             'parentGrantId', history.metadata -> 'parentGrantId'
           )
           ELSE '{}'::jsonb
         END
     WHERE history.case_id = NEW.case_id
       AND history.family_id = NEW.family_id
       AND history.event_type = CASE NEW.status
         WHEN 'PROPOSED' THEN 'REFERRAL_CREATED'
         ELSE 'REFERRAL_' || NEW.status
       END
       AND history.metadata ->> 'referralId' = NEW.id::text
       AND history.metadata ->> 'version' = NEW.version::text
       AND history.metadata ->> 'resourceId' = NEW.resource_id::text
       AND history.metadata ->> 'resourceVersion' = NEW.resource_version::text
       AND history.metadata ->> 'fromStatus' = v_previous_status
       AND history.metadata ->> 'toStatus' = NEW.status;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'REFERRAL_TRANSITION_HISTORY_REQUIRED' USING ERRCODE = '23514';
  END IF;
  -- Deferred events retain the definer role of the write statement.
  IF session_user = 'xiaoshuyin_app' THEN
    v_command_type := CASE NEW.status
      WHEN 'PROPOSED' THEN 'REFERRAL_CREATE'
      WHEN 'ACCEPTED' THEN 'REFERRAL_ACCEPT'
      WHEN 'CONTACTED' THEN 'REFERRAL_RECORD_CONTACTED'
      WHEN 'CONNECTED' THEN 'REFERRAL_RECORD_CONNECTED'
      WHEN 'DECLINED' THEN 'REFERRAL_DECLINE'
      WHEN 'UNREACHABLE' THEN 'REFERRAL_MARK_UNREACHABLE'
    END;
    v_response_status := CASE WHEN NEW.status = 'PROPOSED' THEN 201 ELSE 200 END;
    IF NOT EXISTS (
      SELECT 1 FROM public.idempotency_keys receipt
       WHERE receipt.id = v_receipt_id::uuid
         AND receipt.actor_account_id = app_account_id()
         AND receipt.command_type = v_command_type
         AND receipt.idempotency_key_bytes IS NOT NULL
         AND receipt.xmin = pg_current_xact_id()::xid
         AND receipt.response_status = v_response_status
         AND receipt.response_body ->> 'recordedAt' IS NOT NULL
         AND (receipt.response_body ->> 'recordedAt')::timestamptz =
             date_trunc('milliseconds', NEW.updated_at)
         AND receipt.response_body - 'recordedAt' = jsonb_build_object(
           'id', NEW.id, 'caseId', NEW.case_id, 'status', NEW.status, 'version', NEW.version
         )
    ) THEN
      RAISE EXCEPTION 'REFERRAL_TRANSITION_RECEIPT_REQUIRED' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION app.require_referral_transition_history() FROM PUBLIC;

CREATE CONSTRAINT TRIGGER referrals_transition_history_required
  AFTER INSERT OR UPDATE ON referrals
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION app.require_referral_transition_history();

-- --------------------------------------------------------------------------
-- 5. EXCEPTION_SUPPORT exact-Case Staff context (Referral purpose only)
-- --------------------------------------------------------------------------

-- Staff household purpose must not compose with Family-wide visibility.
-- Existing SAFETY_RESOLUTION behavior is preserved byte-for-byte; the new
-- technical selector is additive and is not a business Consent purpose.
CREATE OR REPLACE FUNCTION app_family_id() RETURNS uuid
LANGUAGE sql STABLE AS $function$
  SELECT CASE
    WHEN NULLIF(current_setting('app.purpose', true), '')
         IN ('SAFETY_RESOLUTION', 'REFERRAL_EXCEPTION_SUPPORT')
      THEN NULL::uuid
    ELSE NULLIF(current_setting('app.family_id', true), '')::uuid
  END
$function$;

CREATE POLICY accounts_runtime_referral_staff_self_read ON accounts
  FOR SELECT TO xiaoshuyin_app
  USING (
    app_current_purpose() = 'REFERRAL_EXCEPTION_SUPPORT'
    AND id = app_account_id()
  );

CREATE FUNCTION app.staff_referral_case_authorized(p_case_id uuid)
RETURNS boolean
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $function$
  SELECT
    p_case_id IS NOT NULL
    AND app_current_purpose() = 'REFERRAL_EXCEPTION_SUPPORT'
    AND p_case_id = NULLIF(current_setting('app.staff_case_id', true), '')::uuid
    AND EXISTS (
      SELECT 1
        FROM public.staff_assignments assignment
        JOIN public.staff_assignments capability_grant
          ON capability_grant.id = assignment.capability_grant_id
        JOIN public.accounts reviewer_account
          ON reviewer_account.id = assignment.account_id
       WHERE assignment.id =
             NULLIF(current_setting('app.staff_assignment_id', true), '')::uuid
         AND assignment.scope_type = 'CASE'
         AND assignment.capability = 'EXCEPTION_SUPPORT'
         AND assignment.case_id = p_case_id
         AND assignment.account_id = app_account_id()
         AND assignment.person_id = app_person_id()
         AND assignment.revoked_at IS NULL
         AND assignment.valid_from <= clock_timestamp()
         AND (
           assignment.valid_until IS NULL
           OR assignment.valid_until > clock_timestamp()
         )
         AND capability_grant.scope_type = 'GLOBAL'
         AND capability_grant.capability = 'EXCEPTION_SUPPORT'
         AND capability_grant.account_id = assignment.account_id
         AND capability_grant.person_id = assignment.person_id
         AND capability_grant.revoked_at IS NULL
         AND capability_grant.valid_from <= clock_timestamp()
         AND (
           capability_grant.valid_until IS NULL
           OR capability_grant.valid_until > clock_timestamp()
         )
         AND reviewer_account.status = 'ACTIVE'
    )
$function$;

REVOKE ALL ON FUNCTION app.staff_referral_case_authorized(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.staff_referral_case_authorized(uuid) TO xiaoshuyin_app;

-- The Case lock is acquired by the migration owner through a bounded
-- function. The runtime role receives no additional Case read or write policy.
CREATE POLICY staff_assignments_referral_case_lock ON staff_assignments
  FOR SELECT TO xiaoshuyin_migrator
  USING (
    session_user = 'xiaoshuyin_app'
    AND app_current_purpose() = 'REFERRAL_EXCEPTION_SUPPORT'
    AND account_id = app_account_id()
    AND person_id = app_person_id()
    AND capability = 'EXCEPTION_SUPPORT'
  );

-- Minimal exact-subject read/lock seam for the one admitted Referral Staff
-- basis function below. These policies are migrator-only: the ordinary
-- runtime role keeps its existing self/Family profile and Consent scope and
-- gains no general Person/Consent read through REFERRAL_EXCEPTION_SUPPORT.
-- `app.referral_subject_person_id` is set by that definer function only after
-- it has verified the current exact-Case assignment; the policy independently
-- re-checks that Case authority. Consent visibility is additionally limited
-- to rows bound to the subject or the profile's exact pointed row, never the
-- whole Family.
CREATE POLICY family_members_referral_subject_read ON family_members
  FOR SELECT TO xiaoshuyin_migrator
  USING (
    session_user = 'xiaoshuyin_app'
    AND app_current_purpose() = 'REFERRAL_EXCEPTION_SUPPORT'
    AND person_id = NULLIF(current_setting('app.referral_subject_person_id', true), '')::uuid
    AND family_id = (
      SELECT assignment.family_id
        FROM staff_assignments assignment
       WHERE assignment.id = NULLIF(current_setting('app.staff_assignment_id', true), '')::uuid
         AND assignment.case_id = NULLIF(current_setting('app.staff_case_id', true), '')::uuid
         AND assignment.account_id = app_account_id()
         AND assignment.person_id = app_person_id()
         AND assignment.scope_type = 'CASE'
         AND assignment.capability = 'EXCEPTION_SUPPORT'
    )
    AND app.staff_referral_case_authorized(
      NULLIF(current_setting('app.staff_case_id', true), '')::uuid
    )
  );

CREATE POLICY pcp_referral_subject_read ON person_compliance_profiles
  FOR SELECT TO xiaoshuyin_migrator
  USING (
    session_user = 'xiaoshuyin_app'
    AND app_current_purpose() = 'REFERRAL_EXCEPTION_SUPPORT'
    AND person_id = NULLIF(current_setting('app.referral_subject_person_id', true), '')::uuid
    AND app.staff_referral_case_authorized(
      NULLIF(current_setting('app.staff_case_id', true), '')::uuid
    )
  );

CREATE POLICY pcp_referral_subject_lock ON person_compliance_profiles
  FOR UPDATE TO xiaoshuyin_migrator
  USING (
    session_user = 'xiaoshuyin_app'
    AND app_current_purpose() = 'REFERRAL_EXCEPTION_SUPPORT'
    AND person_id = NULLIF(current_setting('app.referral_subject_person_id', true), '')::uuid
    AND app.staff_referral_case_authorized(
      NULLIF(current_setting('app.staff_case_id', true), '')::uuid
    )
  )
  WITH CHECK (false);

CREATE POLICY consent_referral_subject_read ON consent_records
  FOR SELECT TO xiaoshuyin_migrator
  USING (
    session_user = 'xiaoshuyin_app'
    AND app_current_purpose() = 'REFERRAL_EXCEPTION_SUPPORT'
    AND (
      bound_person_id = NULLIF(current_setting('app.referral_subject_person_id', true), '')::uuid
      OR id = (
        SELECT profile.guardian_consent_record_id
          FROM person_compliance_profiles profile
         WHERE profile.person_id =
               NULLIF(current_setting('app.referral_subject_person_id', true), '')::uuid
      )
    )
    AND app.staff_referral_case_authorized(
      NULLIF(current_setting('app.staff_case_id', true), '')::uuid
    )
  );

CREATE POLICY consent_referral_subject_lock ON consent_records
  FOR UPDATE TO xiaoshuyin_migrator
  USING (
    session_user = 'xiaoshuyin_app'
    AND app_current_purpose() = 'REFERRAL_EXCEPTION_SUPPORT'
    AND (
      bound_person_id = NULLIF(current_setting('app.referral_subject_person_id', true), '')::uuid
      OR id = (
        SELECT profile.guardian_consent_record_id
          FROM person_compliance_profiles profile
         WHERE profile.person_id =
               NULLIF(current_setting('app.referral_subject_person_id', true), '')::uuid
      )
    )
    AND app.staff_referral_case_authorized(
      NULLIF(current_setting('app.staff_case_id', true), '')::uuid
    )
  )
  WITH CHECK (false);

CREATE POLICY cases_referral_staff_lock_read ON cases
  FOR SELECT TO xiaoshuyin_migrator
  USING (session_user = 'xiaoshuyin_app' AND app.staff_referral_case_authorized(id));

CREATE POLICY cases_referral_staff_lock ON cases
  FOR UPDATE TO xiaoshuyin_migrator
  USING (session_user = 'xiaoshuyin_app' AND app.staff_referral_case_authorized(id))
  WITH CHECK (false);

CREATE FUNCTION app.lock_staff_referral_case(p_case_id uuid, p_family_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
  IF session_user <> 'xiaoshuyin_app'
     OR public.app_current_purpose() IS DISTINCT FROM 'REFERRAL_EXCEPTION_SUPPORT'
     OR public.app_account_id() IS NULL THEN
    RETURN false;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('AUTH_ACCOUNT:' || public.app_account_id()::text, 0)
  );
  IF app.staff_referral_case_authorized(p_case_id) IS NOT TRUE THEN
    RETURN false;
  END IF;

  PERFORM 1 FROM public.cases
   WHERE id = p_case_id AND family_id = p_family_id
   FOR UPDATE;
  RETURN FOUND AND app.staff_referral_case_authorized(p_case_id) IS TRUE;
END
$function$;

REVOKE ALL ON FUNCTION app.lock_staff_referral_case(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lock_staff_referral_case(uuid, uuid) TO xiaoshuyin_app;

-- The one DB entry point for Staff Referral context. Lock order mirrors the
-- existing C3 protocol: Account serialization -> GLOBAL grant key -> CASE
-- assignment key -> Case row. No app.family_id is set, so this context can
-- never become household-Family authority. The Case row lock is held until
-- the surrounding transaction ends.
CREATE FUNCTION app.set_staff_referral_case_context(
  p_assignment_id uuid,
  p_case_id uuid
) RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_account_id uuid;
  v_person_id uuid;
  v_grant_id uuid;
  v_family_id uuid;
  v_now timestamptz;
BEGIN
  v_account_id := app_account_id();
  v_person_id := app_person_id();

  IF p_assignment_id IS NULL
     OR p_case_id IS NULL
     OR v_account_id IS NULL
     OR v_person_id IS NULL
     OR app_current_purpose() <> 'REFERRAL_EXCEPTION_SUPPORT' THEN
    RAISE EXCEPTION 'STAFF_ASSIGNMENT_REQUIRED' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('AUTH_ACCOUNT:' || v_account_id::text, 0)
  );

  SELECT assignment.capability_grant_id
    INTO v_grant_id
    FROM public.staff_assignments assignment
   WHERE assignment.id = p_assignment_id
     AND assignment.account_id = v_account_id
     AND assignment.person_id = v_person_id
     AND assignment.scope_type = 'CASE'
     AND assignment.capability = 'EXCEPTION_SUPPORT'
     AND assignment.case_id = p_case_id;

  IF v_grant_id IS NULL THEN
    RAISE EXCEPTION 'STAFF_ASSIGNMENT_REQUIRED' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('AUTH_ROW:' || v_grant_id::text, 0)
  );
  PERFORM pg_advisory_xact_lock(
    hashtextextended('AUTH_ROW:' || p_assignment_id::text, 0)
  );

  v_now := clock_timestamp();

  SELECT assignment.family_id
    INTO v_family_id
    FROM public.staff_assignments assignment
    JOIN public.staff_assignments capability_grant
      ON capability_grant.id = assignment.capability_grant_id
    JOIN public.accounts reviewer_account
      ON reviewer_account.id = assignment.account_id
   WHERE assignment.id = p_assignment_id
     AND assignment.scope_type = 'CASE'
     AND assignment.capability = 'EXCEPTION_SUPPORT'
     AND assignment.case_id = p_case_id
     AND assignment.account_id = v_account_id
     AND assignment.person_id = v_person_id
     AND assignment.revoked_at IS NULL
     AND assignment.valid_from <= v_now
     AND (assignment.valid_until IS NULL OR assignment.valid_until > v_now)
     AND capability_grant.id = v_grant_id
     AND capability_grant.scope_type = 'GLOBAL'
     AND capability_grant.capability = 'EXCEPTION_SUPPORT'
     AND capability_grant.account_id = assignment.account_id
     AND capability_grant.person_id = assignment.person_id
     AND capability_grant.revoked_at IS NULL
     AND capability_grant.valid_from <= v_now
     AND (
       capability_grant.valid_until IS NULL
       OR capability_grant.valid_until > v_now
     )
     AND reviewer_account.status = 'ACTIVE';

  -- Exactly one current EXCEPTION_SUPPORT assignment may authorize this Case.
  IF v_family_id IS NOT NULL AND (
    SELECT count(*)
      FROM public.staff_assignments current_assignment
      JOIN public.staff_assignments current_grant
        ON current_grant.id = current_assignment.capability_grant_id
      JOIN public.accounts current_account
        ON current_account.id = current_assignment.account_id
     WHERE current_assignment.account_id = v_account_id
       AND current_assignment.person_id = v_person_id
       AND current_assignment.case_id = p_case_id
       AND current_assignment.scope_type = 'CASE'
       AND current_assignment.capability = 'EXCEPTION_SUPPORT'
       AND current_assignment.revoked_at IS NULL
       AND current_assignment.valid_from <= v_now
       AND (
         current_assignment.valid_until IS NULL
         OR current_assignment.valid_until > v_now
       )
       AND current_grant.scope_type = 'GLOBAL'
       AND current_grant.capability = 'EXCEPTION_SUPPORT'
       AND current_grant.account_id = current_assignment.account_id
       AND current_grant.person_id = current_assignment.person_id
       AND current_grant.revoked_at IS NULL
       AND current_grant.valid_from <= v_now
       AND (
         current_grant.valid_until IS NULL
         OR current_grant.valid_until > v_now
       )
       AND current_account.status = 'ACTIVE'
  ) <> 1 THEN
    v_family_id := NULL;
  END IF;

  IF v_family_id IS NULL THEN
    RAISE EXCEPTION 'STAFF_ASSIGNMENT_REQUIRED' USING ERRCODE = '42501';
  END IF;

  PERFORM set_config('app.staff_assignment_id', p_assignment_id::text, true);
  PERFORM set_config('app.staff_case_id', p_case_id::text, true);

  IF app.lock_staff_referral_case(p_case_id, v_family_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'STAFF_ASSIGNMENT_REQUIRED' USING ERRCODE = '42501';
  END IF;

  RETURN v_family_id;
END
$function$;

REVOKE ALL ON FUNCTION app.set_staff_referral_case_context(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_staff_referral_case_context(uuid, uuid) TO xiaoshuyin_app;

-- The only cross-Person compliance read available to non-Family Referral
-- Staff. It is bound to the exact Case assignment already established by
-- `set_staff_referral_case_context`, requires the subject to be a current
-- member of that Case's Family, and returns only the existing profile/Consent
-- facts the Slice 10 evaluator consumes (no Consent body, no arbitrary Person
-- query). The Consent chain is locked first, then the profile, mirroring the
-- real revoke/re-consent writer's Consent -> profile order; the profile is
-- re-read after both locks and a changed pointer fails closed. Locks are held
-- to transaction end, so the caller's later evidence read and command commit
-- share one protected basis.
CREATE FUNCTION app.referral_subject_compliance_basis(
  p_case_id uuid,
  p_subject_person_id uuid
)
RETURNS TABLE (
  person_id text,
  age_band text,
  minor_mode boolean,
  guardian_person_id text,
  profile_guardian_consent_record_id text,
  profile_guardian_consent_version integer,
  verified_source text,
  consent_id text,
  consent_decision text,
  consent_bound_person_id text,
  consent_notice_hash text,
  consent_notice_version text,
  consent_policy_version text,
  consent_guardian_person_id text,
  consent_version integer,
  consent_purpose text,
  consent_evidence jsonb,
  consent_is_chain_head boolean
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  v_assignment_id uuid;
  v_family_id uuid;
  v_pointer uuid;
  v_current uuid;
  v_next uuid;
  v_successors integer;
  v_depth integer := 0;
  v_profile public.person_compliance_profiles%ROWTYPE;
BEGIN
  IF session_user <> 'xiaoshuyin_app'
     OR p_case_id IS NULL
     OR p_subject_person_id IS NULL
     OR public.app_current_purpose() IS DISTINCT FROM 'REFERRAL_EXCEPTION_SUPPORT'
     OR public.app_account_id() IS NULL
     OR public.app_person_id() IS NULL
     OR p_case_id IS DISTINCT FROM NULLIF(current_setting('app.staff_case_id', true), '')::uuid
     OR app.staff_referral_case_authorized(p_case_id) IS NOT TRUE THEN
    RETURN;
  END IF;

  SELECT assignment.id, assignment.family_id
    INTO v_assignment_id, v_family_id
    FROM public.staff_assignments assignment
    JOIN public.staff_assignments capability_grant
      ON capability_grant.id = assignment.capability_grant_id
   WHERE assignment.id =
         NULLIF(current_setting('app.staff_assignment_id', true), '')::uuid
     AND assignment.scope_type = 'CASE'
     AND assignment.capability = 'EXCEPTION_SUPPORT'
     AND assignment.case_id = p_case_id
     AND assignment.account_id = public.app_account_id()
     AND assignment.person_id = public.app_person_id()
     AND assignment.revoked_at IS NULL
     AND assignment.valid_from <= clock_timestamp()
     AND (assignment.valid_until IS NULL OR assignment.valid_until > clock_timestamp())
     AND capability_grant.scope_type = 'GLOBAL'
     AND capability_grant.capability = 'EXCEPTION_SUPPORT'
     AND capability_grant.account_id = assignment.account_id
     AND capability_grant.person_id = assignment.person_id
     AND capability_grant.revoked_at IS NULL
     AND capability_grant.valid_from <= clock_timestamp()
     AND (
       capability_grant.valid_until IS NULL
       OR capability_grant.valid_until > clock_timestamp()
     );
  IF v_assignment_id IS NULL OR v_family_id IS NULL THEN
    RETURN;
  END IF;

  -- The subject must be a current member of this exact Case's Family. Staff
  -- never becomes a member and cannot substitute household context for it.
  PERFORM set_config('app.referral_subject_person_id', p_subject_person_id::text, true);
  IF NOT EXISTS (
    SELECT 1
      FROM public.family_members membership
     WHERE membership.family_id = v_family_id
       AND membership.person_id = p_subject_person_id
  ) THEN
    RETURN;
  END IF;

  SELECT profile.guardian_consent_record_id
    INTO v_pointer
    FROM public.person_compliance_profiles profile
   WHERE profile.person_id = p_subject_person_id;

  IF v_pointer IS NOT NULL THEN
    SELECT consent.id INTO v_current
      FROM public.consent_records consent
     WHERE consent.id = v_pointer
     FOR UPDATE;
    LOOP
      SELECT count(*) INTO v_successors
        FROM public.consent_records consent
       WHERE consent.supersedes_id = v_current;
      IF v_successors <> 1 THEN
        EXIT;
      END IF;
      SELECT consent.id INTO v_next
        FROM public.consent_records consent
       WHERE consent.supersedes_id = v_current
       FOR UPDATE;
      EXIT WHEN v_next IS NULL;
      v_current := v_next;
      v_depth := v_depth + 1;
      IF v_depth > 64 THEN
        RETURN;
      END IF;
    END LOOP;
    IF v_successors IS NOT NULL AND v_successors > 1 THEN
      RETURN;
    END IF;
  END IF;

  SELECT * INTO v_profile
    FROM public.person_compliance_profiles profile
   WHERE profile.person_id = p_subject_person_id
   FOR UPDATE;
  IF NOT FOUND
     OR v_profile.guardian_consent_record_id IS DISTINCT FROM v_pointer THEN
    RETURN;
  END IF;

  RETURN QUERY
    SELECT profile.person_id::text,
           profile.age_band::text,
           profile.minor_mode,
           profile.guardian_person_id::text,
           profile.guardian_consent_record_id::text,
           profile.guardian_consent_version,
           profile.verified_source::text,
           consent.id::text,
           consent.decision::text,
           consent.bound_person_id::text,
           consent.notice_hash,
           consent.notice_version,
           consent.policy_version,
           consent.guardian_person_id::text,
           consent.version,
           consent.purpose::text,
           consent.evidence,
           NOT EXISTS (
             SELECT 1 FROM public.consent_records successor
              WHERE successor.supersedes_id = consent.id
           )
      FROM public.person_compliance_profiles profile
      LEFT JOIN public.consent_records consent
        ON consent.id = profile.guardian_consent_record_id
     WHERE profile.person_id = p_subject_person_id;
END
$function$;
REVOKE ALL ON FUNCTION app.referral_subject_compliance_basis(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.referral_subject_compliance_basis(uuid, uuid) TO xiaoshuyin_app;

-- Check command authority at the physical write after acquiring the row lock.
CREATE FUNCTION app.guard_staff_referral_transition()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF current_user <> 'xiaoshuyin_app' THEN
    RETURN NEW;
  END IF;
  IF NEW.status IN ('CONTACTED', 'CONNECTED', 'UNREACHABLE') THEN
    IF app.staff_referral_case_authorized(OLD.case_id) IS NOT TRUE THEN
      RAISE EXCEPTION 'STAFF_ASSIGNMENT_REQUIRED' USING ERRCODE = '42501';
    END IF;
  ELSIF app.referral_current_family_manager(OLD.family_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'REFERRAL_FAMILY_MANAGER_REQUIRED' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION app.guard_staff_referral_transition() FROM PUBLIC;

CREATE TRIGGER zz_referrals_staff_referral_authority
  BEFORE UPDATE OF status ON referrals
  FOR EACH ROW
  EXECUTE FUNCTION app.guard_staff_referral_transition();

-- --------------------------------------------------------------------------
-- 6. RLS, policies and least-privilege grants
-- --------------------------------------------------------------------------

ALTER TABLE support_resources ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_resources FORCE ROW LEVEL SECURITY;
ALTER TABLE referrals ENABLE ROW LEVEL SECURITY;
ALTER TABLE referrals FORCE ROW LEVEL SECURITY;

-- Raw resource records and contact fields belong to the admitted source owner.
-- Runtime callers receive only the bounded facts exposed by that source.
CREATE POLICY support_resources_migrator ON support_resources
  TO xiaoshuyin_migrator
  USING (true) WITH CHECK (true);

CREATE POLICY referrals_family_scope ON referrals
  TO xiaoshuyin_app, xiaoshuyin_migrator
  USING (
    CASE WHEN current_user = 'xiaoshuyin_migrator'
      THEN family_id = app_family_id()
      ELSE app.referral_current_family_manager(family_id)
    END
  )
  WITH CHECK (
    CASE WHEN current_user = 'xiaoshuyin_migrator'
      THEN family_id = app_family_id()
      ELSE app.referral_current_family_manager(family_id)
    END
  );

CREATE POLICY referrals_staff_select ON referrals
  FOR SELECT TO xiaoshuyin_app, xiaoshuyin_migrator
  USING (app.staff_referral_case_authorized(case_id));

CREATE POLICY referrals_staff_update ON referrals
  FOR UPDATE TO xiaoshuyin_migrator
  USING (app.staff_referral_case_authorized(case_id))
  WITH CHECK (app.staff_referral_case_authorized(case_id));

CREATE POLICY case_events_staff_referral_insert ON case_events
  FOR INSERT TO xiaoshuyin_migrator
  WITH CHECK (
    app.staff_referral_case_authorized(case_id)
    AND event_type IN ('REFERRAL_CONTACTED', 'REFERRAL_CONNECTED', 'REFERRAL_UNREACHABLE')
  );

CREATE POLICY audit_staff_referral_insert ON business_audit_events
  FOR INSERT TO xiaoshuyin_migrator
  WITH CHECK (
    resource_type = 'REFERRAL'
    AND event_type IN ('REFERRAL_CONTACTED', 'REFERRAL_CONNECTED', 'REFERRAL_UNREACHABLE')
    AND EXISTS (
      SELECT 1
        FROM public.referrals referral
       WHERE referral.id = business_audit_events.resource_id
         AND referral.family_id = business_audit_events.family_id
         AND app.staff_referral_case_authorized(referral.case_id)
    )
  );

-- Staff history is visible only inside a trigger checking a transition in
-- the authorized Case. Staff have no separate app-role history read path.
CREATE POLICY case_events_staff_referral_history_read ON case_events
  FOR SELECT TO xiaoshuyin_app, xiaoshuyin_migrator
  USING (
    pg_trigger_depth() > 0
    AND app.staff_referral_case_authorized(case_id)
    AND event_type IN (
      'REFERRAL_CREATED', 'REFERRAL_ACCEPTED', 'REFERRAL_CONTACTED',
      'REFERRAL_CONNECTED', 'REFERRAL_DECLINED', 'REFERRAL_UNREACHABLE'
    )
  );

CREATE POLICY audit_staff_referral_history_read ON business_audit_events
  FOR SELECT TO xiaoshuyin_app, xiaoshuyin_migrator
  USING (
    pg_trigger_depth() > 0
    AND resource_type = 'REFERRAL'
    AND EXISTS (
      SELECT 1
        FROM public.referrals referral
       WHERE referral.id = business_audit_events.resource_id
         AND referral.family_id = business_audit_events.family_id
         AND app.staff_referral_case_authorized(referral.case_id)
    )
  );

-- Existing permissive household policies cannot disclose Referral history.
-- Trigger reads preserve transition integrity for either authorized path.
CREATE POLICY case_events_referral_history_scope ON case_events AS RESTRICTIVE
  FOR SELECT TO xiaoshuyin_app
  USING (
    event_type NOT IN (
      'REFERRAL_CREATED', 'REFERRAL_ACCEPTED', 'REFERRAL_CONTACTED',
      'REFERRAL_CONNECTED', 'REFERRAL_DECLINED', 'REFERRAL_UNREACHABLE'
    )
    OR (pg_trigger_depth() > 0 AND (
      app.referral_current_family_manager(family_id) OR app.staff_referral_case_authorized(case_id)
    ))
  );

CREATE POLICY audit_referral_history_scope ON business_audit_events AS RESTRICTIVE
  FOR SELECT TO xiaoshuyin_app
  USING (
    resource_type <> 'REFERRAL'
    OR (pg_trigger_depth() > 0 AND (
      app.referral_current_family_manager(family_id)
      OR EXISTS (
        SELECT 1 FROM public.referrals referral
         WHERE referral.id = business_audit_events.resource_id
           AND referral.family_id = business_audit_events.family_id
           AND app.staff_referral_case_authorized(referral.case_id)
      )
    ))
  );

CREATE FUNCTION app.referral_current_handoff_reference(
  p_case_id uuid, p_family_id uuid, p_referral_id uuid, p_version integer
)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
  IF session_user <> 'xiaoshuyin_app'
     OR app.referral_current_family_manager(p_family_id) IS NOT TRUE
     OR public.app_account_id() IS NULL THEN
    RETURN NULL;
  END IF;

  RETURN (
    SELECT history.metadata -> 'evidence'
      FROM public.referrals referral
      JOIN public.case_events history ON history.case_id = referral.case_id
         AND history.family_id = referral.family_id
         AND history.event_type = 'REFERRAL_CONNECTED'
         AND history.metadata ->> 'referralId' = referral.id::text
         AND history.metadata ->> 'resourceId' = referral.resource_id::text
         AND history.metadata ->> 'resourceVersion' = referral.resource_version::text
         AND history.metadata ->> 'version' = referral.version::text
     WHERE referral.case_id = p_case_id AND referral.family_id = p_family_id
       AND referral.id = p_referral_id AND referral.version = p_version
       AND referral.status = 'CONNECTED'
  );
END
$function$;
REVOKE ALL ON FUNCTION app.referral_current_handoff_reference(uuid, uuid, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.referral_current_handoff_reference(uuid, uuid, uuid, integer) TO xiaoshuyin_app;

REVOKE ALL ON support_resources FROM xiaoshuyin_app;

REVOKE ALL ON referrals FROM xiaoshuyin_app;
GRANT SELECT ON referrals TO xiaoshuyin_app;

-- Only the database owner can install an admitted transactional proof source.
-- Production has no such source at this gate. A resource hash or supplied
-- evidence locator cannot serve as write authority.
CREATE FUNCTION app.referral_write_source_authorized(
  p_command text, p_case_id uuid, p_family_id uuid, p_referral_id uuid,
  p_resource_id uuid, p_resource_version integer, p_content_hash text,
  p_evidence jsonb, p_subject_person_ids uuid[]
)
RETURNS boolean
LANGUAGE sql VOLATILE
SET search_path = pg_catalog, pg_temp
AS $function$ SELECT false $function$;
REVOKE ALL ON FUNCTION app.referral_write_source_authorized(text, uuid, uuid, uuid, uuid, integer, text, jsonb, uuid[]) FROM PUBLIC;

CREATE FUNCTION app.write_referral_command(
  p_command text, p_case_id uuid, p_family_id uuid, p_referral_id uuid,
  p_expected_version integer, p_resource_id uuid, p_resource_version integer,
  p_content_hash text, p_evidence jsonb, p_receipt_key bytea, p_session_epoch integer,
  p_subject_person_ids uuid[]
)
RETURNS public.referrals
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  v_actor uuid := public.app_account_id();
  v_receipt_id uuid;
  v_status text;
  v_prior text := 'NONE';
  v_event text;
  v_referral public.referrals%ROWTYPE;
  v_subject uuid;
  v_basis record;
  v_subject_count integer;
BEGIN
  IF session_user <> 'xiaoshuyin_app' OR v_actor IS NULL
     OR current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'REFERRAL_COMMAND_REQUIRED' USING ERRCODE = '42501';
  END IF;

  v_status := CASE p_command
    WHEN 'CREATE' THEN 'PROPOSED'
    WHEN 'ACCEPT' THEN 'ACCEPTED'
    WHEN 'DECLINE' THEN 'DECLINED'
    WHEN 'RECORD_CONTACTED' THEN 'CONTACTED'
    WHEN 'RECORD_CONNECTED' THEN 'CONNECTED'
    WHEN 'MARK_UNREACHABLE' THEN 'UNREACHABLE'
  END;
  IF v_status IS NULL THEN
    RAISE EXCEPTION 'REFERRAL_COMMAND_INVALID' USING ERRCODE = '22023';
  END IF;

  -- Subject processing only exists on evidence-bearing Staff commands. The
  -- subject set must be exact and finite; duplicates or an oversized set
  -- cannot be qualified as one command basis.
  v_subject_count := coalesce(cardinality(p_subject_person_ids), 0);
  IF p_command IN ('CREATE', 'ACCEPT', 'DECLINE') AND v_subject_count > 0 THEN
    RAISE EXCEPTION 'REFERRAL_COMMAND_INVALID' USING ERRCODE = '22023';
  END IF;
  IF v_subject_count > 16
     OR (
       SELECT count(DISTINCT subject)
         FROM unnest(p_subject_person_ids) AS subject
     ) <> v_subject_count THEN
    RAISE EXCEPTION 'REFERRAL_SUBJECT_QUALIFICATION_REQUIRED' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.accounts WHERE id = v_actor AND status = 'ACTIVE'
    AND session_epoch = p_session_epoch FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'REFERRAL_ACCOUNT_INACTIVE' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.persons
   WHERE id = public.app_person_id() AND account_id = v_actor FOR SHARE NOWAIT;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'REFERRAL_PERSON_REQUIRED' USING ERRCODE = '42501';
  END IF;

  IF v_status IN ('CONTACTED', 'CONNECTED', 'UNREACHABLE') THEN
    IF app.set_staff_referral_case_context(
      NULLIF(current_setting('app.staff_assignment_id', true), '')::uuid, p_case_id
    ) IS DISTINCT FROM p_family_id THEN
      RAISE EXCEPTION 'STAFF_ASSIGNMENT_REQUIRED' USING ERRCODE = '42501';
    END IF;
  ELSE
    PERFORM 1 FROM public.families WHERE id = p_family_id FOR UPDATE;
    PERFORM 1 FROM public.family_members WHERE family_id = p_family_id
      AND person_id = public.app_person_id() FOR SHARE;
    IF NOT FOUND OR app.referral_current_family_manager(p_family_id) IS NOT TRUE THEN
      RAISE EXCEPTION 'REFERRAL_FAMILY_MANAGER_REQUIRED' USING ERRCODE = '42501';
    END IF;
    PERFORM 1 FROM public.cases WHERE id = p_case_id AND family_id = p_family_id
      AND (p_command <> 'CREATE' OR version = p_expected_version) FOR UPDATE NOWAIT;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'REFERRAL_CASE_VERSION_OR_SCOPE_INVALID' USING ERRCODE = '23514';
    END IF;
  END IF;

  -- Current subject qualification is verified at the physical write in the
  -- same transaction, command and receipt as the protected occurrence. The
  -- same basis locks (Consent -> profile) are taken before the Referral row
  -- so the order matches the application's pre-evidence check. Only the
  -- existing admitted adult basis can continue; minor/unknown subjects remain
  -- closed while this consumer cannot satisfy their required obligations.
  IF v_subject_count > 0 THEN
    FOREACH v_subject IN ARRAY p_subject_person_ids LOOP
      SELECT * INTO v_basis
        FROM app.referral_subject_compliance_basis(p_case_id, v_subject);
      IF NOT FOUND THEN
        RAISE EXCEPTION 'REFERRAL_SUBJECT_QUALIFICATION_REQUIRED' USING ERRCODE = '42501';
      END IF;
      IF v_basis.age_band IS DISTINCT FROM 'ADULT'
         OR v_basis.verified_source NOT IN (
           'SELF_STATEMENT', 'GUARDIAN_RELAY', 'GUARDIAN_OBSERVATION', 'OTHER_MEMBER_RELAY'
         ) THEN
        RAISE EXCEPTION 'REFERRAL_SUBJECT_PROCESSING_NOT_COVERED' USING ERRCODE = '42501';
      END IF;
    END LOOP;
  END IF;

  IF p_command <> 'CREATE' THEN
    SELECT * INTO v_referral FROM public.referrals
     WHERE id = p_referral_id AND case_id = p_case_id AND family_id = p_family_id
     FOR UPDATE;
    IF NOT FOUND OR v_referral.version IS DISTINCT FROM p_expected_version THEN
      RAISE EXCEPTION 'REFERRAL_VERSION_CONFLICT' USING ERRCODE = '23514';
    END IF;
    v_prior := v_referral.status;
    p_resource_id := v_referral.resource_id;
    p_resource_version := v_referral.resource_version;
  ELSIF p_referral_id IS NOT NULL THEN
    RAISE EXCEPTION 'REFERRAL_COMMAND_INVALID' USING ERRCODE = '22023';
  END IF;

  -- A physical reservation belongs to this transaction, actor and command.
  SELECT id INTO v_receipt_id FROM public.idempotency_keys
   WHERE actor_account_id = v_actor AND command_type = 'REFERRAL_' || p_command
     AND response_status = 0 AND response_body = '{}'::jsonb
     AND idempotency_key_bytes = p_receipt_key AND xmin = pg_current_xact_id()::xid;
  IF v_receipt_id IS NULL OR octet_length(p_receipt_key) NOT BETWEEN 16 AND 256
     OR mod(octet_length(p_receipt_key), 2) <> 0 THEN
    RAISE EXCEPTION 'REFERRAL_TRANSITION_RECEIPT_REQUIRED' USING ERRCODE = '23514';
  END IF;

  IF p_command IN ('CREATE', 'ACCEPT') AND
     app.referral_resource_projection_matches(p_resource_id, p_resource_version, p_content_hash) IS NOT TRUE THEN
    RAISE EXCEPTION 'REFERRAL_RESOURCE_UNAVAILABLE' USING ERRCODE = '23514';
  END IF;

  IF p_command <> 'DECLINE' AND app.referral_write_source_authorized(
    p_command, p_case_id, p_family_id, p_referral_id, p_resource_id,
    p_resource_version, p_content_hash, p_evidence, p_subject_person_ids
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'REFERRAL_WRITE_SOURCE_REQUIRED' USING ERRCODE = '42501';
  END IF;

  IF p_command = 'CREATE' THEN
    INSERT INTO public.referrals (case_id, family_id, resource_id, resource_version)
      VALUES (p_case_id, p_family_id, p_resource_id, p_resource_version)
      RETURNING * INTO v_referral;
  ELSE
    UPDATE public.referrals SET status = v_status, version = version + 1, updated_at = clock_timestamp()
     WHERE id = p_referral_id RETURNING * INTO v_referral;
  END IF;

  v_event := CASE WHEN v_status = 'PROPOSED' THEN 'REFERRAL_CREATED' ELSE 'REFERRAL_' || v_status END;
  INSERT INTO public.case_events (family_id, case_id, actor_account_id, event_type, metadata)
  VALUES (p_family_id, p_case_id, v_actor, v_event,
    CASE WHEN v_status IN ('CONTACTED', 'CONNECTED', 'UNREACHABLE') THEN p_evidence ELSE '{}'::jsonb END
    || jsonb_build_object(
      'referralId', v_referral.id, 'resourceId', p_resource_id, 'resourceVersion', p_resource_version,
      'fromStatus', v_prior, 'toStatus', v_status, 'version', v_referral.version, 'receiptId', v_receipt_id
    )
  );
  INSERT INTO public.business_audit_events (family_id, actor_account_id, event_type, resource_type, resource_id, metadata)
  VALUES (p_family_id, v_actor, v_event, 'REFERRAL', v_referral.id,
    jsonb_build_object('status', v_status, 'version', v_referral.version));
  RETURN v_referral;
END
$function$;
REVOKE ALL ON FUNCTION app.write_referral_command(text, uuid, uuid, uuid, integer, uuid, integer, text, jsonb, bytea, integer, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.write_referral_command(text, uuid, uuid, uuid, integer, uuid, integer, text, jsonb, bytea, integer, uuid[]) TO xiaoshuyin_app;
