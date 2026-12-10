-- Slice 34 Group A — Family Memory Foundation (bounded nonpersonal technical use).
--
-- Exactly two owned tables. Raw Evidence, Case state, Consent and Compliance
-- owners remain untouched. The runtime app role can read only its own current
-- reporter projection and has no direct DML; all writes go through the narrow
-- SECURITY DEFINER commands below. FORCE RLS applies to the NOBYPASSRLS owner.

CREATE TABLE public.derived_memories (
  memory_id uuid NOT NULL,
  version integer NOT NULL,
  family_id uuid NOT NULL,
  case_id uuid NOT NULL,
  reporter_person_id uuid NOT NULL,
  subject_person_id uuid NOT NULL,
  logical_type text NOT NULL,
  content jsonb NOT NULL,
  state text NOT NULL,
  purpose text NOT NULL,
  audience text NOT NULL,
  generated_by text NOT NULL,
  generation_revision text NOT NULL,
  confidence numeric,
  admission_key text NOT NULL,
  valid_from timestamptz NOT NULL,
  valid_until timestamptz,
  created_at timestamptz NOT NULL,
  invalidated_at timestamptz,
  purged_at timestamptz,
  CONSTRAINT derived_memories_pkey PRIMARY KEY (memory_id, version),
  CONSTRAINT derived_memories_version_positive CHECK (version > 0),
  CONSTRAINT derived_memories_case_family_fk FOREIGN KEY (case_id, family_id)
    REFERENCES public.cases (id, family_id) ON DELETE CASCADE,
  CONSTRAINT derived_memories_reporter_fk FOREIGN KEY (family_id, reporter_person_id)
    REFERENCES public.family_members (family_id, person_id),
  CONSTRAINT derived_memories_subject_fk FOREIGN KEY (family_id, subject_person_id)
    REFERENCES public.family_members (family_id, person_id),
  CONSTRAINT derived_memories_link_scope_key UNIQUE
    (memory_id, version, family_id, case_id),
  CONSTRAINT derived_memories_admission_key UNIQUE (admission_key),
  CONSTRAINT derived_memories_logical_type_check
    CHECK (logical_type = 'REPORTED_SLEEP_IMPACT'),
  CONSTRAINT derived_memories_purpose_check
    CHECK (purpose = 'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL'),
  CONSTRAINT derived_memories_audience_check
    CHECK (audience = 'REPORTING_MANAGER'),
  CONSTRAINT derived_memories_generated_by_check
    CHECK (generated_by = 'SERVER_LOCAL_DETERMINISTIC'),
  CONSTRAINT derived_memories_revision_check CHECK (generation_revision = 'v1'),
  CONSTRAINT derived_memories_state_check
    CHECK (state IN ('CURRENT', 'INVALIDATED', 'PURGED')),
  CONSTRAINT derived_memories_content_check CHECK (jsonb_typeof(content) = 'object'),
  CONSTRAINT derived_memories_purged_shape_check
    CHECK (
      (state <> 'PURGED')
      OR (content = '{"purged": true}'::jsonb AND purged_at IS NOT NULL)
    ),
  CONSTRAINT derived_memories_validity_check
    CHECK (valid_until IS NULL OR valid_until > valid_from),
  CONSTRAINT derived_memories_created_check CHECK (created_at = valid_from)
);

CREATE UNIQUE INDEX derived_memories_identity_v1_key
  ON public.derived_memories (
    family_id, case_id, reporter_person_id, subject_person_id,
    logical_type, purpose, audience
  )
  WHERE version = 1;

CREATE UNIQUE INDEX derived_memories_one_current
  ON public.derived_memories (memory_id)
  WHERE state = 'CURRENT';

CREATE INDEX derived_memories_case_scope_idx
  ON public.derived_memories (family_id, case_id, state);

CREATE INDEX derived_memories_reporter_idx
  ON public.derived_memories (reporter_person_id, state);

CREATE TABLE public.memory_source_links (
  memory_id uuid NOT NULL,
  version integer NOT NULL,
  family_id uuid NOT NULL,
  case_id uuid NOT NULL,
  source_kind text NOT NULL,
  source_id uuid NOT NULL,
  source_event_id uuid NOT NULL,
  source_node_code text NOT NULL,
  source_package_version text NOT NULL,
  source_node_revision integer NOT NULL,
  source_content_digest text NOT NULL,
  source_occurred_time_state text NOT NULL,
  source_confirmation_status text NOT NULL,
  subject_person_id uuid NOT NULL,
  reporter_person_id uuid NOT NULL,
  authorization_kind text NOT NULL,
  authorization_ref text NOT NULL,
  authorization_valid_from timestamptz NOT NULL,
  authorization_valid_until timestamptz,
  created_at timestamptz NOT NULL,
  CONSTRAINT memory_source_links_pkey PRIMARY KEY (memory_id, version, source_kind, source_id),
  CONSTRAINT memory_source_links_memory_fk
    FOREIGN KEY (memory_id, version, family_id, case_id)
    REFERENCES public.derived_memories (memory_id, version, family_id, case_id)
    ON DELETE CASCADE,
  CONSTRAINT memory_source_links_kind_check CHECK (source_kind = 'EVIDENCE_ASSERTION'),
  CONSTRAINT memory_source_links_node_check CHECK (source_node_code = 'A1001'),
  CONSTRAINT memory_source_links_revision_check CHECK (source_node_revision > 0),
  CONSTRAINT memory_source_links_digest_check
    CHECK (source_content_digest ~ '^[0-9a-f]{64}$'),
  CONSTRAINT memory_source_links_occurred_check
    CHECK (source_occurred_time_state = 'UNKNOWN'),
  CONSTRAINT memory_source_links_confirmation_check
    CHECK (source_confirmation_status = 'UNCONFIRMED'),
  CONSTRAINT memory_source_links_authorization_check
    CHECK (authorization_kind = 'TECHNICAL_USE_POLICY'),
  CONSTRAINT memory_source_links_authorization_window_check
    CHECK (authorization_valid_until IS NULL
      OR authorization_valid_until > authorization_valid_from)
);

CREATE INDEX memory_source_links_reverse_idx
  ON public.memory_source_links (family_id, case_id, source_kind, source_id);

CREATE INDEX memory_source_links_event_idx
  ON public.memory_source_links (family_id, case_id, source_event_id);

ALTER TABLE public.derived_memories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.derived_memories FORCE ROW LEVEL SECURITY;
ALTER TABLE public.memory_source_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.memory_source_links FORCE ROW LEVEL SECURITY;

CREATE POLICY derived_memories_migrator_all ON public.derived_memories
  FOR ALL TO xiaoshuyin_migrator
  USING (true) WITH CHECK (true);

CREATE POLICY memory_source_links_migrator_all ON public.memory_source_links
  FOR ALL TO xiaoshuyin_migrator
  USING (true) WITH CHECK (true);

-- No app base-table privilege or app RLS policy exists on derived_memories:
-- Family/reporter alone is not the exact Case/subject/purpose boundary. The
-- runtime can only reach its own projection through the scoped reader below,
-- which re-checks the exact Family, Case, reporter and subject.

-- No app grant or policy exists for memory_source_links: raw source identity is
-- only reachable through the owner-gated reader below.

CREATE FUNCTION app.assert_derived_memory_links()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
  IF NEW.state IN ('CURRENT', 'INVALIDATED') AND NOT EXISTS (
    SELECT 1 FROM public.memory_source_links l
     WHERE l.memory_id = NEW.memory_id
       AND l.version = NEW.version
       AND l.family_id = NEW.family_id
       AND l.case_id = NEW.case_id
  ) THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_LINK_SET_EMPTY'
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$function$;

CREATE CONSTRAINT TRIGGER derived_memories_require_links
  AFTER INSERT OR UPDATE ON public.derived_memories
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.assert_derived_memory_links();

CREATE FUNCTION app.assert_memory_source_link_retained()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  owning_state text;
BEGIN
  SELECT m.state INTO owning_state
    FROM public.derived_memories m
   WHERE m.memory_id = OLD.memory_id
     AND m.version = OLD.version;
  IF owning_state IN ('CURRENT', 'INVALIDATED') AND NOT EXISTS (
    SELECT 1 FROM public.memory_source_links l
     WHERE l.memory_id = OLD.memory_id
       AND l.version = OLD.version
  ) THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_LINK_SET_EMPTY'
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$function$;

CREATE CONSTRAINT TRIGGER memory_source_links_retained
  AFTER DELETE ON public.memory_source_links
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.assert_memory_source_link_retained();

-- Internal, non-app-executable helpers shared by the five scoped commands.
-- They run with the definer command's privileges, so the runtime role never
-- gains a second callable entry point.

-- Derive the canonical memory_id from the authorized identity scope. The
-- server derives the same UUIDv5 (RFC 4122, SHA-1, URL namespace) value; the
-- database recomputes it so no caller-supplied identifier can address a row
-- outside its own Family/Case/reporter/subject identity.
CREATE FUNCTION app.family_memory_identity_id(
  p_family_id uuid,
  p_case_id uuid,
  p_reporter_person_id uuid,
  p_subject_person_id uuid
) RETURNS uuid
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  crypto_schema name;
  identity text;
  digest_bytes bytea;
  uuid_bytes bytea;
  hex_digest text;
BEGIN
  IF p_family_id IS NULL
     OR p_case_id IS NULL
     OR p_reporter_person_id IS NULL
     OR p_subject_person_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT n.nspname INTO crypto_schema
    FROM pg_catalog.pg_extension e
    JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
   WHERE e.extname = 'pgcrypto';
  IF crypto_schema IS NULL THEN
    RETURN NULL;
  END IF;

  identity := '["' || p_family_id::text
    || '","' || p_case_id::text
    || '","' || p_reporter_person_id::text
    || '","' || p_subject_person_id::text
    || '","FAMILY_MEMORY_FOUNDATION_A_TECHNICAL","REPORTING_MANAGER","REPORTED_SLEEP_IMPACT"]';

  EXECUTE pg_catalog.format('SELECT %I.digest($1, $2)', crypto_schema)
     INTO digest_bytes
    USING pg_catalog.decode('6ba7b8109dad11d180b400c04fd430c8', 'hex')
            || pg_catalog.convert_to(identity, 'UTF8'),
          'sha1';

  uuid_bytes := pg_catalog.set_byte(
    pg_catalog.set_byte(
      pg_catalog.substr(digest_bytes, 1, 16),
      6,
      (pg_catalog.get_byte(digest_bytes, 6) & 15) | 80
    ),
    8,
    (pg_catalog.get_byte(digest_bytes, 8) & 63) | 128
  );
  hex_digest := pg_catalog.encode(uuid_bytes, 'hex');
  RETURN (pg_catalog.substr(hex_digest, 1, 8) || '-'
    || pg_catalog.substr(hex_digest, 9, 4) || '-'
    || pg_catalog.substr(hex_digest, 13, 4) || '-'
    || pg_catalog.substr(hex_digest, 17, 4) || '-'
    || pg_catalog.substr(hex_digest, 21, 12))::uuid;
END
$function$;

REVOKE ALL ON FUNCTION app.family_memory_identity_id(uuid, uuid, uuid, uuid) FROM PUBLIC;

-- The authenticated actor must be the current Family manager: its session
-- account and person must be really bound, active and the Family creator.
CREATE FUNCTION app.family_memory_actor_scope_ok(
  p_family_id uuid
) RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.families f
      JOIN public.family_members member
        ON member.family_id = f.id
       AND member.person_id = public.app_person_id()
      JOIN public.persons person
        ON person.id = member.person_id
       AND person.account_id = public.app_account_id()
      JOIN public.accounts account
        ON account.id = person.account_id
       AND account.status = 'ACTIVE'
     WHERE f.id = p_family_id
       AND f.created_by_person_id = public.app_person_id()
  )
$function$;

REVOKE ALL ON FUNCTION app.family_memory_actor_scope_ok(uuid) FROM PUBLIC;

-- Same age-authority truth as the shared 010 evaluator
-- (packages/compliance/src/age-gate.ts hasKnownAgeAuthority): a persisted age
-- band counts as known only when its provenance source is one the authorized
-- V1 age writers produce for that band.
CREATE FUNCTION app.family_memory_known_age_authority(
  p_age_band text,
  p_verified_source text
) RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT CASE
    WHEN p_age_band = 'UNDER_14' THEN
      p_verified_source IN ('GUARDIAN_RELAY', 'GUARDIAN_OBSERVATION')
    WHEN p_age_band IN ('ADULT', 'MINOR_14_17') THEN
      p_verified_source IN (
        'GUARDIAN_RELAY', 'GUARDIAN_OBSERVATION',
        'SELF_STATEMENT', 'OTHER_MEMBER_RELAY'
      )
    ELSE false
  END
$function$;

REVOKE ALL ON FUNCTION app.family_memory_known_age_authority(text, text) FROM PUBLIC;

-- Bind the command to the same live 010 decision the server evaluates: pin
-- the exact feature identity with the existing shared advisory lock, require
-- one effective policy row, and consume its actual ALLOW/capability semantics.
-- A-TECH-v1 supports only the minor-mode consumer capability, so any policy
-- that asks for AI disclosure, generated-content labelling, anthropomorphic
-- usage reminders or an unresolved applicability fails closed here too.
--
-- The decision is evaluated for the current actor AND the in-scope target
-- person, exactly as the same-transaction 010 evaluation does: MINORS_BLOCKED
-- is an actor-eligibility rule over known age authority, while person
-- processing requires a known target age authority and a band this consumer
-- can handle (UNDER_14 would require guardian-consent obligations and scope
-- A-TECH-v1 does not support).
CREATE FUNCTION app.family_memory_policy_window(
  p_now timestamptz,
  p_target_person_id uuid
)
RETURNS TABLE (effective_from timestamptz, effective_until timestamptz)
LANGUAGE plpgsql
VOLATILE
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  policy_count integer;
  policy_row public.compliance_feature_policies%ROWTYPE;
  actor_profile_found boolean;
  actor_age_band text;
  actor_verified_source text;
  target_profile_found boolean;
  target_age_band text;
  target_verified_source text;
BEGIN
  IF p_now IS NULL THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_POLICY_STALE' USING ERRCODE = 'P0001';
  END IF;
  IF p_target_person_id IS NULL THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_POLICY_BLOCKED' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended(
      'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL' || pg_catalog.chr(31) || 'v1',
      0
    )
  );

  SELECT count(*) INTO policy_count
    FROM public.compliance_feature_policies p
   WHERE p.feature_code = 'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL'
     AND p.feature_contract_revision = 'v1'
     AND p.effective_from <= p_now
     AND (p.effective_until IS NULL OR p_now < p.effective_until);
  IF policy_count <> 1 THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_POLICY_STALE' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO policy_row
    FROM public.compliance_feature_policies p
   WHERE p.feature_code = 'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL'
     AND p.feature_contract_revision = 'v1'
     AND p.effective_from <= p_now
     AND (p.effective_until IS NULL OR p_now < p.effective_until);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_POLICY_STALE' USING ERRCODE = 'P0001';
  END IF;

  IF policy_row.anthropomorphic_applicability IS DISTINCT FROM 'NOT_APPLICABLE'
     OR policy_row.ai_disclosure_rule IS DISTINCT FROM 'BASELINE'
     OR policy_row.generated_content_label_rule IS DISTINCT FROM 'BASELINE'
     OR policy_row.usage_reminder_rule IS DISTINCT FROM 'BASELINE' THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_POLICY_BLOCKED' USING ERRCODE = 'P0001';
  END IF;

  IF policy_row.minor_access_rule = 'MINORS_BLOCKED' THEN
    SELECT pcp.age_band::text, pcp.verified_source::text
      INTO actor_age_band, actor_verified_source
      FROM public.person_compliance_profiles pcp
     WHERE pcp.person_id = public.app_person_id();
    actor_profile_found := FOUND;
    IF NOT actor_profile_found
       OR NOT app.family_memory_known_age_authority(
            actor_age_band, actor_verified_source)
       OR actor_age_band IN ('MINOR_14_17', 'UNDER_14') THEN
      RAISE EXCEPTION 'FAMILY_MEMORY_POLICY_BLOCKED' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Person processing for the exact in-scope target, mirroring the shared 010
  -- evaluation this consumer composes. A missing profile, an unrecognized age
  -- provenance, or a band whose obligations/scope this consumer cannot satisfy
  -- fails closed before any memory row is touched.
  SELECT pcp.age_band::text, pcp.verified_source::text
    INTO target_age_band, target_verified_source
    FROM public.person_compliance_profiles pcp
   WHERE pcp.person_id = p_target_person_id;
  target_profile_found := FOUND;
  IF NOT target_profile_found
     OR NOT app.family_memory_known_age_authority(
          target_age_band, target_verified_source)
     OR target_age_band NOT IN ('ADULT', 'MINOR_14_17') THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_POLICY_BLOCKED' USING ERRCODE = 'P0001';
  END IF;

  effective_from := policy_row.effective_from;
  effective_until := policy_row.effective_until;
  RETURN NEXT;
END
$function$;

REVOKE ALL ON FUNCTION app.family_memory_policy_window(timestamptz, uuid) FROM PUBLIC;

CREATE FUNCTION app.admit_derived_memory(
  p_memory_id uuid,
  p_version integer,
  p_family_id uuid,
  p_case_id uuid,
  p_reporter_person_id uuid,
  p_subject_person_id uuid,
  p_content jsonb,
  p_admission_key text,
  p_expected_version integer,
  p_link jsonb,
  p_created_at timestamptz
) RETURNS TABLE (
  inserted boolean,
  memory_id uuid,
  version integer,
  state text,
  created_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  existing public.derived_memories%ROWTYPE;
  admit_clock timestamptz;
  authorization_from timestamptz;
  authorization_until timestamptz;
  memory_exists boolean;
  memory_found boolean;
BEGIN
  IF session_user <> 'xiaoshuyin_app'
     OR public.app_family_id() IS NULL
     OR public.app_person_id() IS NULL
     OR public.app_account_id() IS NULL
     OR p_family_id IS DISTINCT FROM public.app_family_id()
     OR p_reporter_person_id IS DISTINCT FROM public.app_person_id()
     OR NOT app.family_memory_actor_scope_ok(p_family_id)
     OR p_memory_id IS NULL
     OR p_version IS NULL OR p_version < 1
     OR p_admission_key IS NULL OR btrim(p_admission_key) = ''
     OR p_created_at IS NULL
     OR jsonb_typeof(p_content) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_link) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_ADMISSION_INVALID' USING ERRCODE = '42501';
  END IF;

  IF p_link->>'sourceKind' IS DISTINCT FROM 'EVIDENCE_ASSERTION'
     OR p_link->>'sourceNodeCode' IS DISTINCT FROM 'A1001'
     OR p_link->>'occurredTimeState' IS DISTINCT FROM 'UNKNOWN'
     OR p_link->>'confirmationStatus' IS DISTINCT FROM 'UNCONFIRMED'
     OR p_link->>'authorizationKind' IS DISTINCT FROM 'TECHNICAL_USE_POLICY'
     OR p_link->>'authorizationRef'
        IS DISTINCT FROM 'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL:v1'
     OR (p_link->>'sourceRevision') IS NULL
     OR (p_link->>'sourceRevision') !~ '^[1-9][0-9]*$'
     OR (p_link->>'sourceDigest') !~ '^[0-9a-f]{64}$'
     OR coalesce(p_link->>'sourcePackageVersion', '') = ''
     OR NOT pg_input_is_valid(p_link->>'sourceId', 'uuid')
     OR NOT pg_input_is_valid(p_link->>'sourceEventId', 'uuid')
     OR NOT pg_input_is_valid(p_link->>'actorAccountId', 'uuid')
     OR NOT pg_input_is_valid(p_link->>'authorizationValidFrom', 'timestamptz')
     OR p_link->>'sourceSubjectPersonId' IS DISTINCT FROM p_subject_person_id::text
     OR p_link->>'sourceReporterPersonId' IS DISTINCT FROM p_reporter_person_id::text
     OR p_link->>'sourceFamilyId' IS DISTINCT FROM p_family_id::text
     OR p_link->>'sourceCaseId' IS DISTINCT FROM p_case_id::text THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_ADMISSION_INVALID' USING ERRCODE = '42501';
  END IF;

  authorization_from := (p_link->>'authorizationValidFrom')::timestamptz;
  IF coalesce(p_link->>'authorizationValidUntil', '') <> '' THEN
    IF NOT pg_input_is_valid(p_link->>'authorizationValidUntil', 'timestamptz') THEN
      RAISE EXCEPTION 'FAMILY_MEMORY_ADMISSION_INVALID' USING ERRCODE = '42501';
    END IF;
    authorization_until := (p_link->>'authorizationValidUntil')::timestamptz;
    IF authorization_until <= authorization_from THEN
      RAISE EXCEPTION 'FAMILY_MEMORY_ADMISSION_INVALID' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF public.app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT' THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_ADMISSION_INVALID' USING ERRCODE = '42501';
  END IF;

  -- Bind admission to the real published technical policy as seen by the
  -- command itself; the caller-supplied window is never the authority. The
  -- helper also consumes the live ALLOW decision and consumer capability.
  SELECT w.effective_from, w.effective_until
    INTO authorization_from, authorization_until
    FROM app.family_memory_policy_window(clock_timestamp(), p_subject_person_id) w;

  IF p_content->>'state' IS DISTINCT FROM 'KNOWN'
     OR jsonb_typeof(p_content->'impacted') IS DISTINCT FROM 'boolean'
     OR (SELECT count(*) FROM jsonb_object_keys(p_content)) <> 2 THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_ADMISSION_INVALID' USING ERRCODE = '42501';
  END IF;

  -- The identifier itself is derived from the authorized identity scope, so a
  -- caller-supplied UUID that belongs to any other scope is rejected here,
  -- before the command would probe or lock a global row.
  IF p_memory_id IS DISTINCT FROM app.family_memory_identity_id(
       p_family_id, p_case_id, p_reporter_person_id, p_subject_person_id) THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_ADMISSION_INVALID' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.assertions a
     WHERE a.id = (p_link->>'sourceId')::uuid
       AND a.family_id = p_family_id
       AND a.case_id = p_case_id
       AND a.subject_person_id = p_subject_person_id
       AND a.source_person_id = p_reporter_person_id
       AND a.kind = 'STATEMENT'
       AND a.conflict_group_id IS NULL
       AND a.confirmation_status = 'UNCONFIRMED'
       AND a.occurred_time_state = 'UNKNOWN'
       AND left(a.content, char_length('DUA:v1:a1001.impact.sleep:'))
           = 'DUA:v1:a1001.impact.sleep:'
       AND pg_input_is_valid(
             substring(a.content FROM char_length('DUA:v1:a1001.impact.sleep:') + 1),
             'jsonb'
           )
       AND substring(a.content FROM char_length('DUA:v1:a1001.impact.sleep:') + 1)::jsonb
           = jsonb_build_object(
               'state', 'KNOWN',
               'impacted', (p_content->>'impacted')::boolean
             )
       AND encode(sha256(convert_to(a.content, 'UTF8')), 'hex')
           = p_link->>'sourceDigest'
       AND (a.valid_from IS NULL OR a.valid_from <= clock_timestamp())
       AND (a.valid_until IS NULL OR a.valid_until > clock_timestamp())
       AND NOT EXISTS (
             SELECT 1 FROM public.assertions successor
              WHERE successor.supersedes_id = a.id
                AND successor.family_id = p_family_id
                AND successor.case_id = p_case_id
           )
  ) OR NOT EXISTS (
    SELECT 1
      FROM public.case_events e
     WHERE e.id = (p_link->>'sourceEventId')::uuid
       AND e.family_id = p_family_id
       AND e.case_id = p_case_id
       AND e.actor_account_id = (p_link->>'actorAccountId')::uuid
       AND e.event_type = 'CASE_DIGITAL_USE_NODE_COMPLETED'
       AND e.metadata->>'nodeCode' = 'A1001'
       AND e.metadata->'outputRefs' @> jsonb_build_array(
             jsonb_build_object('type', 'ASSERTION', 'id', p_link->>'sourceId')
           )
       AND e.metadata->>'scenePackageVersion'
           = p_link->>'sourcePackageVersion'
       AND e.metadata->>'nodeRevision' ~ '^[1-9][0-9]*$'
       AND (e.metadata->>'nodeRevision')::integer
           = (p_link->>'sourceRevision')::integer
       AND EXISTS (
             SELECT 1
               FROM public.scene_node_states s
              WHERE s.family_id = p_family_id
                AND s.case_id = p_case_id
                AND s.node_code = 'A1001'
                AND s.status = 'COMPLETED'
                AND s.scene_package_version = e.metadata->>'scenePackageVersion'
                AND s.revision = (e.metadata->>'nodeRevision')::integer
                AND s.output_refs @> jsonb_build_array(
                      jsonb_build_object('type', 'ASSERTION', 'id', p_link->>'sourceId')
                    )
           )
  ) THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_ADMISSION_INVALID' USING ERRCODE = '42501';
  END IF;

  -- Exact identity scope first: a foreign memory_id must never expose or lock
  -- another Case/subject tombstone or generation.
  SELECT m.* INTO existing
    FROM public.derived_memories m
   WHERE m.memory_id = p_memory_id
     AND m.family_id = p_family_id
     AND m.case_id = p_case_id
     AND m.reporter_person_id = p_reporter_person_id
     AND m.subject_person_id = p_subject_person_id
     AND m.logical_type = 'REPORTED_SLEEP_IMPACT'
     AND m.purpose = 'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL'
     AND m.audience = 'REPORTING_MANAGER'
   ORDER BY m.version DESC
   LIMIT 1
   FOR UPDATE;

  memory_found := FOUND;
  IF NOT memory_found THEN
    -- A globally existing memory_id outside this exact identity must produce
    -- the same external denial as an invalid request, never a PK collision or
    -- tombstone reply that discloses foreign existence.
    SELECT EXISTS (
      SELECT 1 FROM public.derived_memories m WHERE m.memory_id = p_memory_id
    ) INTO memory_exists;
    IF memory_exists THEN
      RAISE EXCEPTION 'FAMILY_MEMORY_ADMISSION_INVALID' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- The single authoritative clock is sampled only after the exact generation
  -- lock, so a wait that crosses the technical-policy cutoff fails closed and
  -- the persisted validity window uses the same post-lock clock.
  admit_clock := clock_timestamp();
  IF admit_clock < authorization_from
     OR (authorization_until IS NOT NULL AND admit_clock >= authorization_until) THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_POLICY_STALE' USING ERRCODE = 'P0001';
  END IF;

  IF memory_found THEN
    IF p_expected_version IS NOT NULL AND p_expected_version <> existing.version THEN
      RAISE EXCEPTION 'FAMILY_MEMORY_VERSION_CONFLICT' USING ERRCODE = 'P0001';
    END IF;
    IF existing.state = 'PURGED' THEN
      RETURN QUERY SELECT false, existing.memory_id, existing.version,
                          existing.state, existing.created_at;
      RETURN;
    END IF;
    IF existing.admission_key = p_admission_key THEN
      RETURN QUERY SELECT false, existing.memory_id, existing.version,
                          existing.state, existing.created_at;
      RETURN;
    END IF;
    IF existing.state <> 'CURRENT' THEN
      RAISE EXCEPTION 'FAMILY_MEMORY_STALE_CANDIDATE' USING ERRCODE = 'P0001';
    END IF;

    -- A lawful same-scope correction advances the same memory_id. The new
    -- source must provably supersede the retained generation's exact source.
    IF p_version <> existing.version + 1
       OR p_expected_version IS DISTINCT FROM existing.version THEN
      RAISE EXCEPTION 'FAMILY_MEMORY_VERSION_CONFLICT' USING ERRCODE = 'P0001';
    END IF;
    IF NOT EXISTS (
      SELECT 1
        FROM public.memory_source_links l
        JOIN public.assertions a ON a.id = (p_link->>'sourceId')::uuid
       WHERE l.memory_id = p_memory_id
         AND l.version = existing.version
         AND l.family_id = p_family_id
         AND l.case_id = p_case_id
         AND l.source_kind = 'EVIDENCE_ASSERTION'
         AND a.family_id = p_family_id
         AND a.case_id = p_case_id
         AND a.supersedes_id = l.source_id
    ) THEN
      RAISE EXCEPTION 'FAMILY_MEMORY_ADMISSION_INVALID' USING ERRCODE = '42501';
    END IF;

    UPDATE public.derived_memories m
       SET state = 'INVALIDATED',
           invalidated_at = admit_clock,
           valid_until = least(coalesce(m.valid_until, admit_clock), admit_clock)
     WHERE m.memory_id = p_memory_id
       AND m.version = existing.version;
  ELSE
    IF p_expected_version IS NOT NULL AND p_expected_version <> 0 THEN
      RAISE EXCEPTION 'FAMILY_MEMORY_VERSION_CONFLICT' USING ERRCODE = 'P0001';
    END IF;
    IF p_version <> 1 THEN
      RAISE EXCEPTION 'FAMILY_MEMORY_STALE_CANDIDATE' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  INSERT INTO public.derived_memories (
    memory_id, version, family_id, case_id, reporter_person_id,
    subject_person_id, logical_type, content, state, purpose, audience,
    generated_by, generation_revision, confidence, admission_key,
    valid_from, valid_until, created_at
  ) VALUES (
    p_memory_id, p_version, p_family_id, p_case_id, p_reporter_person_id,
    p_subject_person_id, 'REPORTED_SLEEP_IMPACT', p_content, 'CURRENT',
    'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL', 'REPORTING_MANAGER',
    'SERVER_LOCAL_DETERMINISTIC', 'v1', NULL, p_admission_key,
    admit_clock, NULL, admit_clock
  );

  INSERT INTO public.memory_source_links (
    memory_id, version, family_id, case_id, source_kind, source_id,
    source_event_id, source_node_code, source_package_version,
    source_node_revision, source_content_digest, source_occurred_time_state,
    source_confirmation_status, subject_person_id, reporter_person_id,
    authorization_kind, authorization_ref, authorization_valid_from,
    authorization_valid_until, created_at
  ) VALUES (
    p_memory_id, p_version, p_family_id, p_case_id, 'EVIDENCE_ASSERTION',
    (p_link->>'sourceId')::uuid, (p_link->>'sourceEventId')::uuid, 'A1001',
    p_link->>'sourcePackageVersion',
    (p_link->>'sourceRevision')::integer,
    p_link->>'sourceDigest',
    'UNKNOWN', 'UNCONFIRMED', p_subject_person_id, p_reporter_person_id,
    'TECHNICAL_USE_POLICY', p_link->>'authorizationRef',
    authorization_from, authorization_until, admit_clock
  );

  RETURN QUERY SELECT true, p_memory_id, p_version, 'CURRENT'::text, admit_clock;
END
$function$;

REVOKE ALL ON FUNCTION app.admit_derived_memory(
  uuid, integer, uuid, uuid, uuid, uuid, jsonb, text, integer, jsonb, timestamptz
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.admit_derived_memory(
  uuid, integer, uuid, uuid, uuid, uuid, jsonb, text, integer, jsonb, timestamptz
) TO xiaoshuyin_app;

CREATE FUNCTION app.purge_derived_memory(
  p_memory_id uuid,
  p_version integer,
  p_family_id uuid,
  p_case_id uuid,
  p_reporter_person_id uuid,
  p_subject_person_id uuid,
  p_policy_valid_until timestamptz
) RETURNS TABLE (purged boolean, deleted_links integer, purged_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  existing public.derived_memories%ROWTYPE;
  removed integer := 0;
  purged_clock timestamptz;
  policy_from timestamptz;
  policy_until timestamptz;
  effective_until timestamptz;
  memory_exists boolean;
BEGIN
  IF session_user <> 'xiaoshuyin_app'
     OR public.app_family_id() IS NULL
     OR public.app_person_id() IS NULL
     OR public.app_account_id() IS NULL
     OR p_family_id IS DISTINCT FROM public.app_family_id()
     OR p_reporter_person_id IS DISTINCT FROM public.app_person_id()
     OR NOT app.family_memory_actor_scope_ok(p_family_id)
     OR public.app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT'
     OR p_subject_person_id IS NULL
     OR p_memory_id IS NULL
     OR p_version IS NULL OR p_version < 1
     OR p_memory_id IS DISTINCT FROM app.family_memory_identity_id(
          p_family_id, p_case_id, p_reporter_person_id, p_subject_person_id) THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_PURGE_INVALID' USING ERRCODE = '42501';
  END IF;

  -- Bind the deletion to the current real technical policy instead of the
  -- caller's notion of time. The caller may only narrow the window, never
  -- extend it: a lock wait crossing a closing policy still fails closed.
  SELECT w.effective_from, w.effective_until
    INTO policy_from, policy_until
    FROM app.family_memory_policy_window(clock_timestamp(), p_subject_person_id) w;

  IF p_policy_valid_until IS NULL THEN
    effective_until := policy_until;
  ELSIF policy_until IS NULL THEN
    effective_until := p_policy_valid_until;
  ELSE
    effective_until := least(p_policy_valid_until, policy_until);
  END IF;

  -- Deny absent and foreign identities with one uniform external rejection
  -- before any scoped lock, so existence is not disclosed either way.
  SELECT EXISTS (
    SELECT 1
      FROM public.derived_memories m
     WHERE m.memory_id = p_memory_id
       AND m.version = p_version
  ) INTO memory_exists;
  IF NOT memory_exists THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_PURGE_INVALID' USING ERRCODE = '42501';
  END IF;

  SELECT m.* INTO existing
    FROM public.derived_memories m
   WHERE m.memory_id = p_memory_id
     AND m.version = p_version
     AND m.family_id = p_family_id
     AND m.case_id = p_case_id
     AND m.reporter_person_id = p_reporter_person_id
     AND m.subject_person_id = p_subject_person_id
     AND m.logical_type = 'REPORTED_SLEEP_IMPACT'
     AND m.purpose = 'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL'
     AND m.audience = 'REPORTING_MANAGER'
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_PURGE_INVALID' USING ERRCODE = '42501';
  END IF;

  -- Sample only after the exact generation lock: a lock wait that crosses the
  -- technical-policy cutoff must fail closed instead of purging afterwards.
  purged_clock := clock_timestamp();
  IF purged_clock < policy_from
     OR (effective_until IS NOT NULL AND purged_clock >= effective_until) THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_POLICY_STALE' USING ERRCODE = 'P0001';
  END IF;

  IF existing.state = 'PURGED' THEN
    RETURN QUERY SELECT false, 0, purged_clock;
    RETURN;
  END IF;

  DELETE FROM public.memory_source_links l
   WHERE l.memory_id = p_memory_id
     AND l.version = p_version
     AND l.family_id = p_family_id
     AND l.case_id = p_case_id;
  GET DIAGNOSTICS removed = ROW_COUNT;

  UPDATE public.derived_memories m
     SET state = 'PURGED',
         content = '{"purged": true}'::jsonb,
         purged_at = purged_clock,
         invalidated_at = coalesce(m.invalidated_at, purged_clock),
         valid_until = least(coalesce(m.valid_until, purged_clock), purged_clock)
   WHERE m.memory_id = p_memory_id
     AND m.version = p_version;

  RETURN QUERY SELECT true, removed, purged_clock;
END
$function$;

REVOKE ALL ON FUNCTION app.purge_derived_memory(
  uuid, integer, uuid, uuid, uuid, uuid, timestamptz
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.purge_derived_memory(
  uuid, integer, uuid, uuid, uuid, uuid, timestamptz
) TO xiaoshuyin_app;

CREATE FUNCTION app.read_latest_derived_memory(
  p_memory_id uuid,
  p_family_id uuid,
  p_case_id uuid,
  p_reporter_person_id uuid,
  p_subject_person_id uuid
) RETURNS SETOF public.derived_memories
LANGUAGE plpgsql
SECURITY DEFINER
VOLATILE
SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
  IF session_user <> 'xiaoshuyin_app'
     OR public.app_family_id() IS NULL
     OR public.app_person_id() IS NULL
     OR public.app_account_id() IS NULL
     OR p_family_id IS DISTINCT FROM public.app_family_id()
     OR p_reporter_person_id IS DISTINCT FROM public.app_person_id()
     OR NOT app.family_memory_actor_scope_ok(p_family_id)
     OR public.app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT'
     OR p_memory_id IS NULL
     OR p_case_id IS NULL
     OR p_subject_person_id IS NULL THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_READ_INVALID' USING ERRCODE = '42501';
  END IF;

  -- Consume the live policy decision; the helper pins the exact feature
  -- identity and fails closed on expiry, ambiguity or unsupported obligations.
  PERFORM 1 FROM app.family_memory_policy_window(transaction_timestamp(), p_subject_person_id);

  RETURN QUERY
    SELECT m.*
      FROM public.derived_memories m
     WHERE m.memory_id = p_memory_id
       AND m.family_id = p_family_id
       AND m.case_id = p_case_id
       AND m.reporter_person_id = p_reporter_person_id
       AND m.subject_person_id = p_subject_person_id
       AND m.logical_type = 'REPORTED_SLEEP_IMPACT'
       AND m.purpose = 'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL'
       AND m.audience = 'REPORTING_MANAGER'
     ORDER BY m.version DESC
     LIMIT 1;
END
$function$;

REVOKE ALL ON FUNCTION app.read_latest_derived_memory(
  uuid, uuid, uuid, uuid, uuid
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_latest_derived_memory(
  uuid, uuid, uuid, uuid, uuid
) TO xiaoshuyin_app;

CREATE FUNCTION app.lock_derived_memory(
  p_memory_id uuid,
  p_version integer,
  p_family_id uuid,
  p_case_id uuid,
  p_reporter_person_id uuid,
  p_subject_person_id uuid
) RETURNS SETOF public.derived_memories
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
  IF session_user <> 'xiaoshuyin_app'
     OR public.app_family_id() IS NULL
     OR public.app_person_id() IS NULL
     OR public.app_account_id() IS NULL
     OR p_family_id IS DISTINCT FROM public.app_family_id()
     OR p_reporter_person_id IS DISTINCT FROM public.app_person_id()
     OR NOT app.family_memory_actor_scope_ok(p_family_id)
     OR public.app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT'
     OR p_memory_id IS NULL
     OR p_version IS NULL OR p_version < 1
     OR p_case_id IS NULL
     OR p_subject_person_id IS NULL THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_READ_INVALID' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM app.family_memory_policy_window(transaction_timestamp(), p_subject_person_id);

  RETURN QUERY
    SELECT m.*
      FROM public.derived_memories m
     WHERE m.memory_id = p_memory_id
       AND m.version = p_version
       AND m.family_id = p_family_id
       AND m.case_id = p_case_id
       AND m.reporter_person_id = p_reporter_person_id
       AND m.subject_person_id = p_subject_person_id
       AND m.logical_type = 'REPORTED_SLEEP_IMPACT'
       AND m.purpose = 'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL'
       AND m.audience = 'REPORTING_MANAGER'
       FOR SHARE;
END
$function$;

REVOKE ALL ON FUNCTION app.lock_derived_memory(
  uuid, integer, uuid, uuid, uuid, uuid
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lock_derived_memory(
  uuid, integer, uuid, uuid, uuid, uuid
) TO xiaoshuyin_app;

CREATE FUNCTION app.read_derived_memory_links(
  p_memory_id uuid,
  p_version integer,
  p_family_id uuid,
  p_case_id uuid,
  p_reporter_person_id uuid,
  p_subject_person_id uuid
) RETURNS TABLE (
  source_kind text,
  source_id uuid,
  source_event_id uuid,
  source_node_code text,
  source_package_version text,
  source_node_revision integer,
  source_content_digest text,
  source_occurred_time_state text,
  source_confirmation_status text,
  subject_person_id uuid,
  reporter_person_id uuid,
  authorization_kind text,
  authorization_ref text,
  authorization_valid_from timestamptz,
  authorization_valid_until timestamptz,
  family_id uuid,
  case_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
VOLATILE
SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
  IF session_user <> 'xiaoshuyin_app'
     OR public.app_family_id() IS NULL
     OR public.app_person_id() IS NULL
     OR public.app_account_id() IS NULL
     OR p_family_id IS DISTINCT FROM public.app_family_id()
     OR p_reporter_person_id IS DISTINCT FROM public.app_person_id()
     OR NOT app.family_memory_actor_scope_ok(p_family_id)
     OR public.app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT'
     OR p_memory_id IS NULL
     OR p_version IS NULL OR p_version < 1
     OR p_case_id IS NULL
     OR p_subject_person_id IS NULL THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_READ_INVALID' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM app.family_memory_policy_window(transaction_timestamp(), p_subject_person_id);

  RETURN QUERY
    SELECT l.source_kind, l.source_id, l.source_event_id, l.source_node_code,
           l.source_package_version, l.source_node_revision, l.source_content_digest,
           l.source_occurred_time_state, l.source_confirmation_status,
           l.subject_person_id, l.reporter_person_id, l.authorization_kind,
           l.authorization_ref, l.authorization_valid_from,
           l.authorization_valid_until, l.family_id, l.case_id
      FROM public.memory_source_links l
      JOIN public.derived_memories m
        ON m.memory_id = l.memory_id
       AND m.version = l.version
       AND m.family_id = l.family_id
       AND m.case_id = l.case_id
     WHERE l.memory_id = p_memory_id
       AND l.version = p_version
       AND l.family_id = p_family_id
       AND l.case_id = p_case_id
       AND l.reporter_person_id = p_reporter_person_id
       AND l.subject_person_id = p_subject_person_id
       AND m.family_id = p_family_id
       AND m.case_id = p_case_id
       AND m.reporter_person_id = p_reporter_person_id
       AND m.subject_person_id = p_subject_person_id
       AND m.logical_type = 'REPORTED_SLEEP_IMPACT'
       AND m.purpose = 'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL'
       AND m.audience = 'REPORTING_MANAGER';
END
$function$;

REVOKE ALL ON FUNCTION app.read_derived_memory_links(
  uuid, integer, uuid, uuid, uuid, uuid
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_derived_memory_links(
  uuid, integer, uuid, uuid, uuid, uuid
) TO xiaoshuyin_app;
