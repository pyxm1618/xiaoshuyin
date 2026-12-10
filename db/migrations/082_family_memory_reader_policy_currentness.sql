-- Preserve reader identity, privileges and scopes from 078. Evaluate Policy
-- against the database wall clock and retain the effective window returned by
-- the existing Policy helper under its shared transaction lock.
-- RETURN QUERY buffers results inside PL/pgSQL. Check the same policy window
-- before the function completes, including after FOR SHARE waits and for
-- empty results. A successor policy cannot extend an in-flight read.

CREATE OR REPLACE FUNCTION app.read_latest_derived_memory(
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
DECLARE
  policy_from timestamptz;
  policy_until timestamptz;
  release_clock timestamptz;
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
  SELECT w.effective_from, w.effective_until
    INTO STRICT policy_from, policy_until
    FROM app.family_memory_policy_window(clock_timestamp(), p_subject_person_id) w;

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
  release_clock := clock_timestamp();
  IF release_clock < policy_from
     OR (policy_until IS NOT NULL AND release_clock >= policy_until) THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_POLICY_STALE' USING ERRCODE = 'P0001';
  END IF;
END
$function$;

CREATE OR REPLACE FUNCTION app.lock_derived_memory(
  p_memory_id uuid,
  p_version integer,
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
DECLARE
  policy_from timestamptz;
  policy_until timestamptz;
  release_clock timestamptz;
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

  SELECT w.effective_from, w.effective_until
    INTO STRICT policy_from, policy_until
    FROM app.family_memory_policy_window(clock_timestamp(), p_subject_person_id) w;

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
  release_clock := clock_timestamp();
  IF release_clock < policy_from
     OR (policy_until IS NOT NULL AND release_clock >= policy_until) THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_POLICY_STALE' USING ERRCODE = 'P0001';
  END IF;
END
$function$;

CREATE OR REPLACE FUNCTION app.read_derived_memory_links(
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
DECLARE
  policy_from timestamptz;
  policy_until timestamptz;
  release_clock timestamptz;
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

  SELECT w.effective_from, w.effective_until
    INTO STRICT policy_from, policy_until
    FROM app.family_memory_policy_window(clock_timestamp(), p_subject_person_id) w;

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
  release_clock := clock_timestamp();
  IF release_clock < policy_from
     OR (policy_until IS NOT NULL AND release_clock >= policy_until) THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_POLICY_STALE' USING ERRCODE = 'P0001';
  END IF;
END
$function$;
