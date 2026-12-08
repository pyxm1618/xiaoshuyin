-- FE-006 current Goal read: finite protected 059 proof bridge.
--
-- Preserves all historical 059 tables, private function ACLs, commit protocol,
-- and guard behavior. Extracts private time-aware helper predicates taking a
-- unified DB `release_at` and exposes a single transaction-bound signed proof
-- verifier (`xiaoshuyin.goal-current-read.proof.v1`) returning boolean only.

CREATE FUNCTION app.goal_self_responsibility_valid_at(
  p_goal_row_id uuid,
  p_assertion_id uuid,
  p_person_id uuid,
  p_action text,
  p_release_at timestamptz,
  p_nowait_extra_locks boolean DEFAULT false
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  goal_row public.goals%ROWTYPE;
  basis public.goals%ROWTYPE;
  family_scope uuid := public.app_family_id();
  participation_scope uuid;
  guard_xid xid8 := pg_current_xact_id();
  guard_pid integer := pg_backend_pid();
  eval_at timestamptz := coalesce(p_release_at, clock_timestamp());
  source_ok boolean;
BEGIN
  SELECT g.* INTO goal_row FROM public.goals g
   WHERE g.id = p_goal_row_id
     AND g.family_id = family_scope
     AND g.lifecycle_status = 'ACTIVE'
     AND g.review_state = 'CURRENT';
  IF NOT FOUND OR goal_row.version <= 1 OR p_person_id = goal_row.saved_by_person_id
     OR p_action IS NULL OR btrim(p_action) = '' THEN
    RETURN false;
  END IF;

  SELECT g.* INTO basis FROM public.goals g
   WHERE g.goal_id = goal_row.goal_id
     AND g.version = goal_row.version - 1
     AND g.case_id = goal_row.case_id
     AND g.family_id = family_scope
     AND g.confirmation_state = 'UNCONFIRMED'
     AND g.lifecycle_status = 'SUPERSEDED';
  IF NOT FOUND OR goal_row.supersedes_version IS DISTINCT FROM basis.version OR
     ROW(goal_row.problem_formulation_id, goal_row.problem_formulation_version, goal_row.baseline_refs,
         goal_row.target_description, goal_row.observation_method, goal_row.observation_window,
         goal_row.protective_conditions, goal_row.parent_actions, goal_row.review_point, goal_row.saved_by_person_id)
     IS DISTINCT FROM
     ROW(basis.problem_formulation_id, basis.problem_formulation_version, basis.baseline_refs,
         basis.target_description, basis.observation_method, basis.observation_window,
         basis.protective_conditions, basis.parent_actions, basis.review_point, basis.saved_by_person_id)
  THEN
    RETURN false;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(goal_row.participant_responsibilities) r
     WHERE r->>'personId' = p_person_id::text
       AND r->>'responsibility' = p_action
       AND r->'evidenceRefs' @> jsonb_build_array(jsonb_build_object('type', 'ASSERTION', 'id', p_assertion_id))
  ) OR NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(goal_row.dependency_refs) d
     WHERE d = jsonb_build_object('type', 'EVIDENCE', 'evidence', jsonb_build_object('type', 'ASSERTION', 'id', p_assertion_id))
  ) OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(goal_row.baseline_refs) r
     WHERE r->>'type' = 'ASSERTION' AND lower(r->>'id') = p_assertion_id::text
  ) OR EXISTS (
    SELECT 1 FROM public.problem_formulations f
      CROSS JOIN LATERAL jsonb_array_elements(f.evidence_refs || f.dependency_refs) d
     WHERE f.id = goal_row.problem_formulation_id
       AND f.family_id = family_scope
       AND f.case_id = goal_row.case_id
       AND ((d->>'type' = 'ASSERTION' AND lower(d->>'id') = p_assertion_id::text)
         OR (d->>'type' = 'EVIDENCE' AND d->'evidence'->>'type' = 'ASSERTION'
           AND lower(d->'evidence'->>'id') = p_assertion_id::text))
  ) THEN
    RETURN false;
  END IF;

  IF p_nowait_extra_locks THEN
    -- Bridge reads may follow Family -> Case -> Goal before inspecting another
    -- participant's Account/Person. Fail immediately with 55P03 instead of
    -- inverting lock order against Account -> Family writers.
    SELECT cp.id INTO participation_scope
      FROM public.case_participants cp
      JOIN public.family_members m ON m.family_id = cp.family_id AND m.person_id = cp.person_id
      JOIN public.person_compliance_profiles p ON p.person_id = cp.person_id
      JOIN public.persons s ON s.id = cp.person_id
      JOIN public.accounts a ON a.id = s.account_id AND a.status = 'ACTIVE'
     WHERE cp.family_id = family_scope
       AND cp.case_id = goal_row.case_id
       AND cp.person_id = p_person_id
       AND cp.state = 'ACTIVE'
       AND p.age_band = 'MINOR_14_17'
       AND p.minor_mode
       FOR SHARE OF cp, p, m, s, a NOWAIT;
  ELSE
    SELECT cp.id INTO participation_scope
      FROM public.case_participants cp
      JOIN public.family_members m ON m.family_id = cp.family_id AND m.person_id = cp.person_id
      JOIN public.person_compliance_profiles p ON p.person_id = cp.person_id
      JOIN public.persons s ON s.id = cp.person_id
      JOIN public.accounts a ON a.id = s.account_id AND a.status = 'ACTIVE'
     WHERE cp.family_id = family_scope
       AND cp.case_id = goal_row.case_id
       AND cp.person_id = p_person_id
       AND cp.state = 'ACTIVE'
       AND p.age_band = 'MINOR_14_17'
       AND p.minor_mode
       FOR SHARE OF cp, p;
  END IF;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  INSERT INTO app.goal_responsibility_access VALUES
    (guard_pid, guard_xid, p_assertion_id, 'READ_ORIGIN', family_scope, goal_row.case_id, participation_scope, p_person_id),
    (guard_pid, guard_xid, p_assertion_id, 'LINEAGE_EXISTS', family_scope, goal_row.case_id, participation_scope, p_person_id);

  BEGIN
    PERFORM 1 FROM public.assertions a
     WHERE a.id = p_assertion_id
       AND a.responsibility_event = 'CONFIRMED'
       AND a.responsibility_basis_goal_row_id = basis.id
       AND a.content = p_action
       AND a.conflict_group_id IS NULL
       AND (a.valid_from IS NULL OR a.valid_from <= eval_at)
       AND (a.valid_until IS NULL OR a.valid_until > eval_at)
       FOR SHARE;
    source_ok := FOUND AND NOT EXISTS (
      SELECT 1 FROM public.assertions successor
       WHERE successor.supersedes_id = p_assertion_id
         AND successor.family_id = family_scope
         AND successor.case_id = goal_row.case_id
    );
  EXCEPTION WHEN OTHERS THEN
    DELETE FROM app.goal_responsibility_access g
     WHERE g.backend_pid = guard_pid
       AND g.transaction_id = guard_xid
       AND g.original_assertion_id = p_assertion_id;
    RAISE;
  END;

  DELETE FROM app.goal_responsibility_access g
   WHERE g.backend_pid = guard_pid
     AND g.transaction_id = guard_xid
     AND g.original_assertion_id = p_assertion_id;

  RETURN source_ok;
END
$function$;

REVOKE ALL ON FUNCTION app.goal_self_responsibility_valid_at(uuid, uuid, uuid, text, timestamptz, boolean)
  FROM PUBLIC, xiaoshuyin_app;

-- Preserve historical 4-argument private predicate contract & ACL, delegating
-- to the unified time-aware implementation with wall-clock default.
CREATE OR REPLACE FUNCTION app.goal_self_responsibility_valid(
  p_goal_row_id uuid,
  p_assertion_id uuid,
  p_person_id uuid,
  p_action text
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
  RETURN app.goal_self_responsibility_valid_at(
    p_goal_row_id,
    p_assertion_id,
    p_person_id,
    p_action,
    NULL,
    false
  );
END
$function$;

REVOKE ALL ON FUNCTION app.goal_self_responsibility_valid(uuid, uuid, uuid, text)
  FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION app.validate_goal_self_responsibility_delta_at(
  p_goal_row_id uuid,
  p_release_at timestamptz,
  p_nowait_extra_locks boolean DEFAULT false
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  new_goal public.goals%ROWTYPE;
  old_goal public.goals%ROWTYPE;
  responsibility jsonb;
  reference jsonb;
  source_id uuid;
  new_responsibilities jsonb := '[]';
  new_dependencies jsonb := '[]';
  preserved_responsibilities jsonb;
  preserved_dependencies jsonb;
BEGIN
  SELECT g.* INTO new_goal FROM public.goals g
   WHERE g.id = p_goal_row_id
     AND g.family_id = public.app_family_id();
  IF NOT FOUND THEN RETURN false; END IF;

  FOR responsibility IN SELECT value FROM jsonb_array_elements(new_goal.participant_responsibilities)
  LOOP
    IF responsibility->>'personId' = new_goal.saved_by_person_id::text THEN CONTINUE; END IF;
    IF jsonb_typeof(responsibility->'evidenceRefs') IS DISTINCT FROM 'array'
       OR jsonb_array_length(responsibility->'evidenceRefs') = 0
       OR (coalesce(responsibility->>'personId', '') ~*
         '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') IS NOT TRUE
    THEN
      RETURN false;
    END IF;
    IF new_responsibilities @> jsonb_build_array(responsibility) THEN RETURN false; END IF;
    new_responsibilities := new_responsibilities || jsonb_build_array(responsibility);
    FOR reference IN SELECT value FROM jsonb_array_elements(responsibility->'evidenceRefs')
    LOOP
      IF reference->>'type' IS DISTINCT FROM 'ASSERTION'
         OR (coalesce(reference->>'id', '') ~*
           '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') IS NOT TRUE
      THEN
        RETURN false;
      END IF;
      source_id := (reference->>'id')::uuid;
      IF new_dependencies @> jsonb_build_array(jsonb_build_object('type', 'EVIDENCE', 'evidence', reference))
         OR NOT app.goal_self_responsibility_valid_at(
           new_goal.id,
           source_id,
           (responsibility->>'personId')::uuid,
           responsibility->>'responsibility',
           p_release_at,
           p_nowait_extra_locks
         )
      THEN
        RETURN false;
      END IF;
      new_dependencies := new_dependencies || jsonb_build_array(
        jsonb_build_object('type', 'EVIDENCE', 'evidence', reference)
      );
    END LOOP;
  END LOOP;

  IF new_responsibilities = '[]'::jsonb THEN RETURN true; END IF;

  SELECT g.* INTO old_goal FROM public.goals g
   WHERE g.goal_id = new_goal.goal_id
     AND g.version = new_goal.version - 1
     AND g.case_id = new_goal.case_id
     AND g.family_id = new_goal.family_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT coalesce(jsonb_agg(r.value ORDER BY r.ordinality), '[]'::jsonb)
    INTO preserved_responsibilities
    FROM jsonb_array_elements(new_goal.participant_responsibilities) WITH ORDINALITY r
   WHERE NOT new_responsibilities @> jsonb_build_array(r.value);

  SELECT coalesce(jsonb_agg(d.value ORDER BY d.ordinality), '[]'::jsonb)
    INTO preserved_dependencies
    FROM jsonb_array_elements(new_goal.dependency_refs) WITH ORDINALITY d
   WHERE NOT new_dependencies @> jsonb_build_array(d.value);

  RETURN preserved_responsibilities = old_goal.participant_responsibilities
    AND preserved_dependencies = old_goal.dependency_refs
    AND jsonb_array_length(new_goal.dependency_refs) =
      jsonb_array_length(old_goal.dependency_refs) + jsonb_array_length(new_dependencies);
END
$function$;

REVOKE ALL ON FUNCTION app.validate_goal_self_responsibility_delta_at(uuid, timestamptz, boolean)
  FROM PUBLIC, xiaoshuyin_app;

-- Finite signed proof bridge for `GET /api/v1/cases/:id/goals/current`.
-- Verifies HMAC signature, transaction ID, session/epoch/expiry, unified DB
-- releaseAt, Family manager authority, and exact persisted Goal/Case/F before
-- running protected 059 checks on server-derived protected rows only.
CREATE FUNCTION app.verify_goal_current_read_protected_proof(
  p_key_id text,
  p_payload text,
  p_mac bytea
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  protocol constant text := 'xiaoshuyin.goal-current-read.proof.v1';
  expected_fields constant text[] := ARRAY[
    'protocol','command','accountId','personId','sessionEpoch','sessionExp',
    'familyId','caseId','caseVersion','goalId','goalVersion',
    'transactionId','releaseAt','issuedAt','expiresAt'
  ];
  signed_request jsonb;
  request_command text;
  resp_row jsonb;
  ref_row jsonb;
  preflight_person uuid;
  preflight_assertion uuid;
  preflight_participation uuid;
  preflight_pid integer := pg_backend_pid();
  actor_account uuid;
  actor_person uuid;
  family_scope uuid;
  case_scope uuid;
  target_goal_id uuid;
  target_case_version integer;
  target_goal_version integer;
  release_at timestamptz;
  issued_at timestamptz;
  expires_at timestamptz;
  session_expires_at timestamptz;
  current_xid xid8 := pg_current_xact_id();
  now_clock timestamptz := clock_timestamp();
  key_bytes bytea;
  key_expires_at timestamptz;
  crypto_schema name;
  frame bytea := ''::bytea;
  field_bytes bytea;
  signed_value text;
  expected_mac bytea;
  mismatch integer := 0;
  case_basis public.cases%ROWTYPE;
  formulation_basis public.problem_formulations%ROWTYPE;
  goal_basis public.goals%ROWTYPE;
  protected_count integer;
  delta_ok boolean;
BEGIN
  IF session_user <> 'xiaoshuyin_app'
     OR public.app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT'
     OR public.app_account_id() IS NULL
     OR public.app_person_id() IS NULL
     OR public.app_family_id() IS NULL
     OR p_key_id IS NULL OR p_key_id !~ '^[A-Za-z0-9_-]{1,64}$'
     OR p_payload IS NULL OR octet_length(convert_to(p_payload, 'UTF8')) > 16384
     OR octet_length(p_mac) IS DISTINCT FROM 32 THEN
    RAISE EXCEPTION 'GOAL_CURRENT_READ_PROOF_INVALID' USING ERRCODE = '42501';
  END IF;

  SELECT k.secret_bytes, k.accept_until INTO key_bytes, key_expires_at
    FROM app.goal_responsibility_commit_keys k
   WHERE k.key_id = p_key_id
     AND k.accept_from <= now_clock
     AND (k.accept_until IS NULL OR k.accept_until > now_clock)
   FOR SHARE;

  SELECT n.nspname INTO crypto_schema
    FROM pg_extension e
    JOIN pg_namespace n ON n.oid = e.extnamespace
   WHERE e.extname = 'pgcrypto'
     AND NOT has_schema_privilege('xiaoshuyin_app', n.oid, 'CREATE')
     AND NOT EXISTS (
       SELECT 1 FROM aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) acl
        WHERE acl.grantee = 0 AND acl.privilege_type = 'CREATE'
     );

  IF key_bytes IS NULL OR crypto_schema IS NULL THEN
    RAISE EXCEPTION 'GOAL_CURRENT_READ_PROOF_INVALID' USING ERRCODE = '42501';
  END IF;

  FOREACH signed_value IN ARRAY ARRAY[protocol, p_key_id, p_payload] LOOP
    field_bytes := convert_to(signed_value, 'UTF8');
    frame := frame || int4send(octet_length(field_bytes)) || field_bytes;
  END LOOP;
  EXECUTE format('SELECT %I.hmac($1, $2, $3)', crypto_schema)
     INTO expected_mac USING frame, key_bytes, 'sha256'::text;
  FOR byte_index IN 0..31 LOOP
    mismatch := mismatch | (get_byte(expected_mac, byte_index) # get_byte(p_mac, byte_index));
  END LOOP;
  IF mismatch IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'GOAL_CURRENT_READ_PROOF_INVALID' USING ERRCODE = '42501';
  END IF;

  BEGIN
    signed_request := p_payload::jsonb;
    request_command := signed_request->>'command';
    IF jsonb_typeof(signed_request) IS DISTINCT FROM 'object'
       OR signed_request->>'protocol' IS DISTINCT FROM protocol
       OR request_command NOT IN (
         'PREFLIGHT_CURRENT_GOAL_READ_PROOF_LOCKS',
         'VERIFY_CURRENT_GOAL_READ_PROOF'
       )
       OR signed_request->>'transactionId' IS DISTINCT FROM current_xid::text
       OR NOT (signed_request ?& expected_fields)
       OR (signed_request - expected_fields) <> '{}'::jsonb
       OR EXISTS (
         SELECT 1 FROM unnest(ARRAY['sessionEpoch', 'caseVersion', 'goalVersion']) AS f(name)
          WHERE jsonb_typeof(signed_request->f.name) IS DISTINCT FROM 'number'
             OR ((signed_request->>f.name) ~ '^(0|[1-9][0-9]*)$') IS NOT TRUE
       )
       OR ((signed_request->>'sessionExp') ~ '^[1-9][0-9]{0,11}$') IS NOT TRUE
       OR jsonb_typeof(signed_request->'sessionExp') IS DISTINCT FROM 'number'
       OR ((signed_request->>'releaseAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z$') IS NOT TRUE
       OR ((signed_request->>'issuedAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z$') IS NOT TRUE
       OR ((signed_request->>'expiresAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z$') IS NOT TRUE THEN
      RAISE EXCEPTION 'GOAL_CURRENT_READ_PROOF_INVALID' USING ERRCODE = '42501';
    END IF;

    actor_account := (signed_request->>'accountId')::uuid;
    actor_person := (signed_request->>'personId')::uuid;
    family_scope := (signed_request->>'familyId')::uuid;
    case_scope := (signed_request->>'caseId')::uuid;
    target_goal_id := (signed_request->>'goalId')::uuid;
    target_case_version := (signed_request->>'caseVersion')::integer;
    target_goal_version := (signed_request->>'goalVersion')::integer;
    release_at := (signed_request->>'releaseAt')::timestamptz;
    issued_at := (signed_request->>'issuedAt')::timestamptz;
    expires_at := (signed_request->>'expiresAt')::timestamptz;
    session_expires_at := to_timestamp((signed_request->>'sessionExp')::bigint);
  EXCEPTION WHEN data_exception THEN
    RAISE EXCEPTION 'GOAL_CURRENT_READ_PROOF_INVALID' USING ERRCODE = '42501';
  END;

  IF actor_account IS DISTINCT FROM public.app_account_id()
     OR actor_person IS DISTINCT FROM public.app_person_id()
     OR family_scope IS DISTINCT FROM public.app_family_id()
     OR target_case_version < 1 OR target_goal_version < 1
     OR (
       issued_at <= now_clock
       AND now_clock < expires_at
       AND expires_at <= least(issued_at + interval '30 seconds', session_expires_at, key_expires_at)
       AND release_at <= now_clock
       AND release_at >= issued_at - interval '5 seconds'
       AND release_at < expires_at
       AND release_at < least(session_expires_at, key_expires_at)
     ) IS NOT TRUE THEN
    RAISE EXCEPTION 'GOAL_CURRENT_READ_PROOF_INVALID' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.accounts a
   WHERE a.id = actor_account
     AND a.status = 'ACTIVE'
     AND a.session_epoch::text = signed_request->>'sessionEpoch'
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_CURRENT_READ_PROOF_INVALID' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.persons p
   WHERE p.id = actor_person
     AND p.account_id = actor_account
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_CURRENT_READ_PROOF_INVALID' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.families f
    JOIN public.family_members fm ON fm.family_id = f.id AND fm.person_id = actor_person
   WHERE f.id = family_scope
     AND f.created_by_person_id = actor_person
   FOR SHARE OF f, fm;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_CURRENT_READ_PROOF_INVALID' USING ERRCODE = '42501';
  END IF;

  SELECT c.* INTO case_basis FROM public.cases c
   WHERE c.id = case_scope AND c.family_id = family_scope FOR UPDATE;
  IF NOT FOUND
     OR case_basis.version <> target_case_version
     OR case_basis.status <> 'OPEN'
     OR case_basis.phase <> 'GOALS'
     OR case_basis.is_primary IS NOT TRUE THEN
    RAISE EXCEPTION 'GOAL_CURRENT_READ_PROOF_INVALID' USING ERRCODE = '42501';
  END IF;

  SELECT f.* INTO formulation_basis FROM public.problem_formulations f
   WHERE f.case_id = case_scope
     AND f.family_id = family_scope
     AND f.status <> 'SUPERSEDED'
   ORDER BY f.version DESC
   LIMIT 1
   FOR UPDATE;
  IF NOT FOUND
     OR formulation_basis.status <> 'CONFIRMED'
     OR formulation_basis.review_state <> 'CURRENT' THEN
    RAISE EXCEPTION 'GOAL_CURRENT_READ_PROOF_INVALID' USING ERRCODE = '42501';
  END IF;

  SELECT g.* INTO goal_basis FROM public.goals g
   WHERE g.case_id = case_scope
     AND g.family_id = family_scope
     AND g.goal_id = target_goal_id
     AND g.version = target_goal_version
     AND g.lifecycle_status = 'ACTIVE'
     AND g.confirmation_state = 'UNCONFIRMED'
     AND g.review_state = 'CURRENT'
   FOR UPDATE;
  IF NOT FOUND
     OR goal_basis.problem_formulation_id <> formulation_basis.id
     OR goal_basis.problem_formulation_version <> formulation_basis.version THEN
    RAISE EXCEPTION 'GOAL_CURRENT_READ_PROOF_INVALID' USING ERRCODE = '42501';
  END IF;

  SELECT count(*)::integer INTO protected_count
    FROM jsonb_array_elements(goal_basis.participant_responsibilities) r
   WHERE lower(r->>'personId') <> actor_person::text;
  IF protected_count < 1 THEN
    RETURN false;
  END IF;

  IF request_command = 'PREFLIGHT_CURRENT_GOAL_READ_PROOF_LOCKS' THEN
    -- Preflight phase: lock all protected participant/account/assertion rows in the
    -- same transaction BEFORE unified releaseAt sampling, without writing guards or
    -- returning any positive proof result.
    FOR resp_row IN
      SELECT r
        FROM jsonb_array_elements(goal_basis.participant_responsibilities) r
       WHERE lower(r->>'personId') <> actor_person::text
    LOOP
      IF (resp_row->>'personId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         AND jsonb_typeof(resp_row->'evidenceRefs') = 'array' THEN
        preflight_person := (resp_row->>'personId')::uuid;
        SELECT cp.id INTO preflight_participation
          FROM public.case_participants cp
          JOIN public.family_members m ON m.family_id = cp.family_id AND m.person_id = cp.person_id
          JOIN public.person_compliance_profiles p ON p.person_id = cp.person_id
          JOIN public.persons s ON s.id = cp.person_id
          JOIN public.accounts a ON a.id = s.account_id
         WHERE cp.family_id = family_scope
           AND cp.case_id = case_scope
           AND cp.person_id = preflight_person
           FOR SHARE OF cp, p, m, s, a NOWAIT;

        IF FOUND THEN
          FOR ref_row IN
            SELECT e
              FROM jsonb_array_elements(resp_row->'evidenceRefs') e
          LOOP
            IF ref_row->>'type' = 'ASSERTION'
               AND (ref_row->>'id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
              preflight_assertion := (ref_row->>'id')::uuid;
              INSERT INTO app.goal_responsibility_access VALUES
                (preflight_pid, current_xid, preflight_assertion, 'READ_ORIGIN', family_scope, case_scope, preflight_participation, preflight_person),
                (preflight_pid, current_xid, preflight_assertion, 'LINEAGE_EXISTS', family_scope, case_scope, preflight_participation, preflight_person);
              BEGIN
                PERFORM 1
                  FROM public.assertions a
                 WHERE a.id = preflight_assertion
                   AND a.family_id = family_scope
                   AND a.case_id = case_scope
                   FOR SHARE;
              EXCEPTION WHEN OTHERS THEN
                DELETE FROM app.goal_responsibility_access g
                 WHERE g.backend_pid = preflight_pid
                   AND g.transaction_id = current_xid
                   AND g.original_assertion_id = preflight_assertion;
                RAISE;
              END;
              DELETE FROM app.goal_responsibility_access g
               WHERE g.backend_pid = preflight_pid
                 AND g.transaction_id = current_xid
                 AND g.original_assertion_id = preflight_assertion;
            END IF;
          END LOOP;
        END IF;
      END IF;
    END LOOP;
    RETURN false;
  END IF;

  delta_ok := app.validate_goal_self_responsibility_delta_at(goal_basis.id, release_at, true);

  IF clock_timestamp() >= least(expires_at, session_expires_at, key_expires_at) THEN
    RAISE EXCEPTION 'GOAL_CURRENT_READ_PROOF_INVALID' USING ERRCODE = '42501';
  END IF;

  RETURN delta_ok;
END
$function$;

REVOKE ALL ON FUNCTION app.verify_goal_current_read_protected_proof(text, text, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.verify_goal_current_read_protected_proof(text, text, bytea) TO xiaoshuyin_app;
