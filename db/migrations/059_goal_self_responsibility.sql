CREATE TABLE app.goal_responsibility_commit_keys (
  key_id text PRIMARY KEY CHECK (btrim(key_id) <> ''),
  secret_bytes bytea NOT NULL CHECK (octet_length(secret_bytes) = 32),
  accept_from timestamptz NOT NULL DEFAULT clock_timestamp(),
  accept_until timestamptz,
  CHECK (
    isfinite(accept_from)
    AND (accept_until IS NULL OR (isfinite(accept_until) AND accept_until > accept_from))
  )
);

CREATE TABLE app.goal_responsibility_access (
  backend_pid integer NOT NULL,
  transaction_id xid8 NOT NULL,
  original_assertion_id uuid NOT NULL,
  access_mode text NOT NULL CHECK (access_mode IN ('READ_ORIGIN', 'LINEAGE_EXISTS', 'WRITE')),
  family_id uuid NOT NULL,
  case_id uuid NOT NULL,
  participation_id uuid NOT NULL,
  person_id uuid NOT NULL,
  PRIMARY KEY (backend_pid, transaction_id, original_assertion_id, access_mode)
);

REVOKE ALL ON TABLE app.goal_responsibility_commit_keys, app.goal_responsibility_access
  FROM PUBLIC, xiaoshuyin_app;

ALTER TABLE public.goals
  ADD CONSTRAINT goals_responsibility_row_scope_key UNIQUE (id, case_id, family_id);

ALTER TABLE public.case_participants
  ADD CONSTRAINT case_participants_responsibility_scope_key UNIQUE (id, case_id, family_id, person_id);

ALTER TABLE public.assertions
  ADD COLUMN responsibility_basis_goal_row_id uuid,
  ADD COLUMN responsibility_participation_id uuid,
  ADD COLUMN responsibility_event text,
  ADD CONSTRAINT assertions_responsibility_marker_check CHECK (
    (
      responsibility_basis_goal_row_id IS NULL
      AND responsibility_participation_id IS NULL
      AND responsibility_event IS NULL
    ) OR (
      responsibility_basis_goal_row_id IS NOT NULL
      AND responsibility_participation_id IS NOT NULL
      AND responsibility_event IS NOT NULL
      AND kind = 'STATEMENT'
      AND source_kind = 'SELF_STATEMENT'
      AND source_person_id IS NOT NULL
      AND subject_person_id IS NOT NULL
      AND subject_person_id = source_person_id
      AND source_message_id IS NULL
      AND conflict_group_id IS NULL
      AND (
        (responsibility_event = 'CONFIRMED'
          AND confirmation_status = 'SOURCE_CONFIRMED' AND supersedes_id IS NULL)
        OR
        (responsibility_event = 'RETRACTED'
          AND confirmation_status = 'UNCONFIRMED' AND supersedes_id IS NOT NULL)
      )
    )
  ),
  ADD CONSTRAINT assertions_responsibility_goal_fk
    FOREIGN KEY (responsibility_basis_goal_row_id, case_id, family_id)
    REFERENCES public.goals (id, case_id, family_id) ON DELETE RESTRICT,
  ADD CONSTRAINT assertions_responsibility_participation_fk
    FOREIGN KEY (responsibility_participation_id, case_id, family_id, source_person_id)
    REFERENCES public.case_participants (id, case_id, family_id, person_id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX assertions_responsibility_retraction_key
  ON public.assertions (supersedes_id)
  WHERE responsibility_event = 'RETRACTED';

ALTER POLICY assertions_select ON public.assertions
  USING (family_id = app_family_id() AND responsibility_event IS NULL);

ALTER POLICY assertions_insert ON public.assertions
  WITH CHECK (family_id = app_family_id() AND kind <> 'FACT' AND responsibility_event IS NULL);

ALTER POLICY assertions_update ON public.assertions
  USING (family_id = app_family_id() AND responsibility_event IS NULL)
  WITH CHECK (family_id = app_family_id() AND responsibility_event IS NULL);

ALTER POLICY assertions_staff_safety_select ON public.assertions
  USING (app.staff_case_authorized(case_id) AND responsibility_event IS NULL);

CREATE POLICY assertions_responsibility_marker_read ON public.assertions
  AS RESTRICTIVE FOR SELECT
  USING (responsibility_event IS NULL);

CREATE POLICY assertions_responsibility_marker_insert ON public.assertions
  AS RESTRICTIVE FOR INSERT
  WITH CHECK (responsibility_event IS NULL);

CREATE POLICY assertions_responsibility_marker_update ON public.assertions
  AS RESTRICTIVE FOR UPDATE
  USING (responsibility_event IS NULL)
  WITH CHECK (responsibility_event IS NULL);

-- Bind generic supersession to ordinary history and protected retraction to
-- a marked confirmation. A database FK sees the target classification without
-- broadening RLS visibility or introducing a caller-accessible predicate.
ALTER TABLE public.assertions
  ADD COLUMN responsibility_lineage_target text GENERATED ALWAYS AS (
    coalesce(responsibility_event, 'ORDINARY')
  ) STORED,
  ADD COLUMN responsibility_lineage_expected text GENERATED ALWAYS AS (
    CASE WHEN responsibility_event = 'RETRACTED' THEN 'CONFIRMED' ELSE 'ORDINARY' END
  ) STORED,
  ADD CONSTRAINT assertions_responsibility_lineage_target_key
    UNIQUE (id, responsibility_lineage_target),
  ADD CONSTRAINT assertions_responsibility_supersedes_kind_fk
    FOREIGN KEY (supersedes_id, responsibility_lineage_expected)
    REFERENCES public.assertions (id, responsibility_lineage_target) ON DELETE RESTRICT;

-- Preserve the complete installed command vocabulary, including forward
-- migrations that may already be present in an upgraded database.
DO $migration$
DECLARE
  existing_check text;
BEGIN
  SELECT '(' || pg_get_expr(conbin, conrelid) || ')' INTO STRICT existing_check
  FROM pg_constraint
  WHERE conrelid = 'public.idempotency_keys'::regclass
    AND conname = 'idempotency_keys_command_type_check' AND contype = 'c';
  ALTER TABLE public.idempotency_keys DROP CONSTRAINT idempotency_keys_command_type_check;
  EXECUTE 'ALTER TABLE public.idempotency_keys ADD CONSTRAINT idempotency_keys_command_type_check CHECK ('
    || existing_check || ' OR command_type IN (''GOAL_RESPONSIBILITY_CONFIRM'', ''GOAL_RESPONSIBILITY_RETRACT''))';
END
$migration$;

CREATE FUNCTION app.goal_responsibility_guard_matches(p_assertion public.assertions, p_operation text)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM app.goal_responsibility_access g
    WHERE g.backend_pid = pg_backend_pid() AND g.transaction_id = pg_current_xact_id()
      AND g.family_id = p_assertion.family_id AND g.case_id = p_assertion.case_id
      AND g.participation_id = p_assertion.responsibility_participation_id
      AND g.person_id = p_assertion.source_person_id AND g.person_id = p_assertion.subject_person_id
      AND CASE p_operation
        WHEN 'READ' THEN
          (g.access_mode = 'READ_ORIGIN' AND g.original_assertion_id = p_assertion.id)
          OR (g.access_mode = 'LINEAGE_EXISTS' AND g.original_assertion_id = p_assertion.supersedes_id)
          OR (g.access_mode = 'WRITE' AND g.original_assertion_id = p_assertion.id)
        WHEN 'LOCK' THEN g.access_mode = 'READ_ORIGIN' AND g.original_assertion_id = p_assertion.id
        WHEN 'INSERT' THEN g.access_mode = 'WRITE' AND g.original_assertion_id = p_assertion.id
        ELSE false
      END
  )
$function$;
REVOKE ALL ON FUNCTION app.goal_responsibility_guard_matches(public.assertions,text) FROM PUBLIC, xiaoshuyin_app;

CREATE POLICY assertions_goal_responsibility_read ON public.assertions FOR SELECT TO xiaoshuyin_migrator
  USING (app.goal_responsibility_guard_matches(assertions,'READ'));
CREATE POLICY assertions_goal_responsibility_insert ON public.assertions FOR INSERT TO xiaoshuyin_migrator
  WITH CHECK (app.goal_responsibility_guard_matches(assertions,'INSERT'));
CREATE POLICY assertions_goal_responsibility_lock ON public.assertions FOR UPDATE TO xiaoshuyin_migrator
  USING (app.goal_responsibility_guard_matches(assertions,'LOCK')) WITH CHECK (false);

-- PostgreSQL checks function EXECUTE during query planning even when a CASE
-- arm would be skipped. Separate role applicability keeps all guard predicates
-- private and the ordinary app role on the existing marker-null checks.
ALTER POLICY assertions_responsibility_marker_read ON public.assertions TO xiaoshuyin_app;
ALTER POLICY assertions_responsibility_marker_insert ON public.assertions TO xiaoshuyin_app;
ALTER POLICY assertions_responsibility_marker_update ON public.assertions TO xiaoshuyin_app;

CREATE POLICY assertions_goal_responsibility_read_fence ON public.assertions
  AS RESTRICTIVE FOR SELECT TO xiaoshuyin_migrator
  USING (responsibility_event IS NULL OR app.goal_responsibility_guard_matches(assertions,'READ'));
CREATE POLICY assertions_goal_responsibility_insert_fence ON public.assertions
  AS RESTRICTIVE FOR INSERT TO xiaoshuyin_migrator
  WITH CHECK (responsibility_event IS NULL OR app.goal_responsibility_guard_matches(assertions,'INSERT'));
CREATE POLICY assertions_goal_responsibility_lock_fence ON public.assertions
  AS RESTRICTIVE FOR UPDATE TO xiaoshuyin_migrator
  USING (responsibility_event IS NULL OR app.goal_responsibility_guard_matches(assertions,'LOCK'))
  WITH CHECK (responsibility_event IS NULL);

CREATE FUNCTION app.reject_goal_responsibility_history_update()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
  RAISE EXCEPTION 'GOAL_RESPONSIBILITY_HISTORY_IMMUTABLE' USING ERRCODE = '23514';
END
$function$;
REVOKE ALL ON FUNCTION app.reject_goal_responsibility_history_update() FROM PUBLIC, xiaoshuyin_app;
CREATE TRIGGER assertions_goal_responsibility_history_immutable
  BEFORE UPDATE ON public.assertions FOR EACH ROW
  WHEN (OLD.responsibility_event IS NOT NULL)
  EXECUTE FUNCTION app.reject_goal_responsibility_history_update();

-- This preflight takes the existing Family row fence. It exposes no row data.
CREATE FUNCTION app.lock_goal_responsibility_family(p_participation_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  scoped_family uuid;
BEGIN
  IF session_user <> 'xiaoshuyin_app'
     OR public.app_current_purpose() IS DISTINCT FROM 'PARTICIPATION' THEN
    RAISE EXCEPTION 'GOAL_RESPONSIBILITY_NOT_FOUND' USING ERRCODE = '42501';
  END IF;
  SELECT c.family_id INTO scoped_family
  FROM public.case_participants c
  JOIN public.persons p ON p.id = c.person_id AND p.account_id = public.app_account_id()
  JOIN public.family_members m ON m.family_id = c.family_id AND m.person_id = p.id
  JOIN public.accounts a ON a.id = p.account_id AND a.status = 'ACTIVE'
  WHERE c.id = p_participation_id AND p.id = public.app_person_id()
    AND c.family_id = public.app_family_id() AND c.state IN ('ACTIVE','WITHDRAWN');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_RESPONSIBILITY_NOT_FOUND' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.families f WHERE f.id = scoped_family FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_RESPONSIBILITY_NOT_FOUND' USING ERRCODE = '42501';
  END IF;
END
$function$;
REVOKE ALL ON FUNCTION app.lock_goal_responsibility_family(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lock_goal_responsibility_family(uuid) TO xiaoshuyin_app;

CREATE FUNCTION app.commit_goal_responsibility(p_key_id text,p_payload text,p_mac bytea)
RETURNS TABLE (assertion_id uuid, goal_id uuid, basis_goal_version integer, recorded_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  protocol constant text := 'xiaoshuyin.goal-responsibility.commit.v1';
  common_fields constant text[] := ARRAY[
    'protocol','command','accountId','personId','sessionEpoch','sessionExp','familyId','caseId',
    'participationId','currentCaseVersion','originalAssertionId','resultAssertionId','requestHash',
    'idempotencyKeyHash','transactionId','issuedAt','expiresAt'
  ];
  positive_fields constant text[] := ARRAY[
    'basisGoalRowId','basisGoalId','basisGoalVersion','currentFormulationId','currentFormulationVersion','canonicalAction'
  ];
  signed_request jsonb;
  command_name text;
  retract boolean;
  replay_confirmation boolean;
  actor_account uuid;
  actor_person uuid;
  family_scope uuid;
  case_scope uuid;
  participation_scope uuid;
  origin_id uuid;
  result_id uuid;
  action_text text;
  issued_at timestamptz;
  expires_at timestamptz;
  session_expires_at timestamptz;
  commit_xid xid8 := pg_current_xact_id();
  backend_id integer := pg_backend_pid();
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
  origin public.assertions%ROWTYPE;
  participation_state public.case_participation_state;
  written_at timestamptz;
BEGIN
  IF session_user <> 'xiaoshuyin_app' OR public.app_current_purpose() IS DISTINCT FROM 'PARTICIPATION'
     OR p_key_id IS NULL OR p_key_id !~ '^[A-Za-z0-9_-]{1,64}$'
     OR p_payload IS NULL OR octet_length(convert_to(p_payload,'UTF8')) > 16384
     OR octet_length(p_mac) IS DISTINCT FROM 32 THEN
    RAISE EXCEPTION 'GOAL_RESPONSIBILITY_COMMIT_INVALID' USING ERRCODE = '42501';
  END IF;
  SELECT k.secret_bytes,k.accept_until INTO key_bytes,key_expires_at
  FROM app.goal_responsibility_commit_keys k
  WHERE k.key_id = p_key_id AND k.accept_from <= clock_timestamp()
    AND (k.accept_until IS NULL OR k.accept_until > clock_timestamp())
  FOR SHARE;
  SELECT n.nspname INTO crypto_schema FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'pgcrypto'
    AND NOT has_schema_privilege('xiaoshuyin_app',n.oid,'CREATE')
    AND NOT EXISTS (
      SELECT 1 FROM aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) acl
      WHERE acl.grantee = 0 AND acl.privilege_type = 'CREATE'
    );
  IF key_bytes IS NULL OR crypto_schema IS NULL THEN
    RAISE EXCEPTION 'GOAL_RESPONSIBILITY_COMMIT_INVALID' USING ERRCODE = '42501';
  END IF;
  FOREACH signed_value IN ARRAY ARRAY[protocol,p_key_id,p_payload] LOOP
    field_bytes := convert_to(signed_value,'UTF8');
    frame := frame || int4send(octet_length(field_bytes)) || field_bytes;
  END LOOP;
  EXECUTE format('SELECT %I.hmac($1,$2,$3)',crypto_schema)
    INTO expected_mac USING frame,key_bytes,'sha256'::text;
  FOR byte_index IN 0..31 LOOP
    mismatch := mismatch | (get_byte(expected_mac,byte_index) # get_byte(p_mac,byte_index));
  END LOOP;
  IF mismatch IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'GOAL_RESPONSIBILITY_COMMIT_INVALID' USING ERRCODE = '42501';
  END IF;

  BEGIN
    signed_request := p_payload::jsonb;
    command_name := signed_request->>'command';
    retract := command_name = 'RETRACT_GOAL_RESPONSIBILITY';
    replay_confirmation := command_name = 'REVALIDATE_CONFIRMATION_RECEIPT';
    IF jsonb_typeof(signed_request) IS DISTINCT FROM 'object'
       OR (command_name IN ('CONFIRM_GOAL_RESPONSIBILITY','RETRACT_GOAL_RESPONSIBILITY','REVALIDATE_CONFIRMATION_RECEIPT')) IS NOT TRUE
       OR signed_request->>'protocol' IS DISTINCT FROM protocol
       OR signed_request->>'transactionId' IS DISTINCT FROM commit_xid::text
       OR NOT (signed_request ?& common_fields)
       OR (NOT retract AND NOT (signed_request ?& positive_fields))
       OR EXISTS (SELECT 1 FROM unnest(ARRAY['sessionEpoch','currentCaseVersion']
              || CASE WHEN retract THEN ARRAY[]::text[] ELSE ARRAY['basisGoalVersion','currentFormulationVersion'] END) AS f(name)
           WHERE jsonb_typeof(signed_request->f.name) IS DISTINCT FROM 'number'
              OR ((signed_request->>f.name) ~ '^(0|[1-9][0-9]*)$') IS NOT TRUE)
       OR signed_request - (common_fields || CASE WHEN retract THEN ARRAY[]::text[] ELSE positive_fields END) <> '{}'::jsonb
       OR ((signed_request->>'requestHash') ~ '^[0-9a-f]{64}$') IS NOT TRUE
       OR ((signed_request->>'idempotencyKeyHash') ~ '^[0-9a-f]{64}$') IS NOT TRUE
       OR ((signed_request->>'sessionExp') ~ '^[1-9][0-9]{0,11}$') IS NOT TRUE
       OR jsonb_typeof(signed_request->'sessionExp') IS DISTINCT FROM 'number'
       OR ((signed_request->>'issuedAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z$') IS NOT TRUE
       OR ((signed_request->>'expiresAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z$') IS NOT TRUE THEN
      RAISE EXCEPTION 'GOAL_RESPONSIBILITY_COMMIT_INVALID' USING ERRCODE = '42501';
    END IF;
    actor_account := (signed_request->>'accountId')::uuid;
    actor_person := (signed_request->>'personId')::uuid;
    family_scope := (signed_request->>'familyId')::uuid;
    case_scope := (signed_request->>'caseId')::uuid;
    participation_scope := (signed_request->>'participationId')::uuid;
    origin_id := (signed_request->>'originalAssertionId')::uuid;
    result_id := (signed_request->>'resultAssertionId')::uuid;
    issued_at := (signed_request->>'issuedAt')::timestamptz;
    expires_at := (signed_request->>'expiresAt')::timestamptz;
    session_expires_at := to_timestamp((signed_request->>'sessionExp')::bigint);
  EXCEPTION WHEN data_exception THEN
    RAISE EXCEPTION 'GOAL_RESPONSIBILITY_COMMIT_INVALID' USING ERRCODE = '42501';
  END;
  IF actor_account IS DISTINCT FROM public.app_account_id()
     OR actor_person IS DISTINCT FROM public.app_person_id()
     OR family_scope IS DISTINCT FROM public.app_family_id()
     OR result_id IS NULL OR retract IS DISTINCT FROM (origin_id IS NOT NULL)
     OR (issued_at <= clock_timestamp() AND clock_timestamp() < expires_at
         AND expires_at <= least(issued_at + interval '30 seconds',session_expires_at,key_expires_at)) IS NOT TRUE THEN
    RAISE EXCEPTION 'GOAL_RESPONSIBILITY_COMMIT_INVALID' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.accounts a WHERE a.id = actor_account AND a.status = 'ACTIVE'
    AND a.session_epoch::text = signed_request->>'sessionEpoch' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_RESPONSIBILITY_COMMIT_INVALID' USING ERRCODE = '42501';
  END IF;
  PERFORM app.lock_goal_responsibility_family(participation_scope);
  SELECT c.* INTO case_basis FROM public.cases c
    WHERE c.id = case_scope AND c.family_id = family_scope FOR UPDATE;
  IF NOT FOUND OR case_basis.version::text IS DISTINCT FROM signed_request->>'currentCaseVersion' THEN
    RAISE EXCEPTION 'GOAL_RESPONSIBILITY_BASIS_CHANGED' USING ERRCODE = '23514';
  END IF;
  IF NOT retract THEN
    SELECT f.* INTO formulation_basis FROM public.problem_formulations f
      WHERE f.case_id = case_scope AND f.family_id = family_scope AND f.status = 'CONFIRMED'
        AND f.review_state = 'CURRENT' AND f.id::text = signed_request->>'currentFormulationId'
        AND f.version::text = signed_request->>'currentFormulationVersion' FOR UPDATE;
    SELECT g.* INTO goal_basis FROM public.goals g
      WHERE g.id::text = signed_request->>'basisGoalRowId'
        AND g.goal_id::text = signed_request->>'basisGoalId' AND g.version::text = signed_request->>'basisGoalVersion'
        AND g.family_id = family_scope AND g.case_id = case_scope AND g.lifecycle_status = 'ACTIVE'
        AND g.confirmation_state = 'UNCONFIRMED' AND g.review_state = 'CURRENT'
        AND g.problem_formulation_id = formulation_basis.id
        AND g.problem_formulation_version = formulation_basis.version
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(g.participant_responsibilities) r
          WHERE r->>'personId' IS DISTINCT FROM g.saved_by_person_id::text
        ) FOR UPDATE;
    action_text := signed_request->>'canonicalAction';
    IF NOT FOUND OR case_basis.phase <> 'GOALS' OR case_basis.status <> 'OPEN' OR NOT case_basis.is_primary
       OR jsonb_typeof(signed_request->'canonicalAction') IS DISTINCT FROM 'string'
       OR length(action_text) NOT BETWEEN 1 AND 2000
       OR action_text <> regexp_replace(action_text,'^[[:space:]]+|[[:space:]]+$','','g') THEN
      RAISE EXCEPTION 'GOAL_RESPONSIBILITY_BASIS_CHANGED' USING ERRCODE = '23514';
    END IF;
  END IF;
  SELECT p.state INTO participation_state FROM public.case_participants p
    JOIN public.persons a ON a.id = p.person_id AND a.account_id = actor_account
    JOIN public.family_members m ON m.person_id = p.person_id AND m.family_id = p.family_id
    WHERE p.id = participation_scope AND p.family_id = family_scope AND p.case_id = case_scope
      AND p.person_id = actor_person AND p.state IN ('ACTIVE','WITHDRAWN') FOR UPDATE OF p;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_RESPONSIBILITY_NOT_FOUND' USING ERRCODE = '42501';
  END IF;
  IF NOT retract THEN
    IF participation_state <> 'ACTIVE' THEN
      RAISE EXCEPTION 'GOAL_RESPONSIBILITY_BASIS_CHANGED' USING ERRCODE = '23514';
    END IF;
    -- Current CASE age authority admits 14–17 in minor mode; this narrow command
    -- has no positive branch for legacy guardian-consent or another age band.
    PERFORM 1 FROM public.person_compliance_profiles p WHERE p.person_id = actor_person
      AND p.age_band = 'MINOR_14_17' AND p.minor_mode FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'GOAL_RESPONSIBILITY_PROCESSING_DISALLOWED' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF retract OR replay_confirmation THEN
    origin_id := CASE WHEN retract THEN origin_id ELSE result_id END;
    INSERT INTO app.goal_responsibility_access VALUES
      (backend_id,commit_xid,origin_id,'READ_ORIGIN',family_scope,case_scope,participation_scope,actor_person),
      (backend_id,commit_xid,origin_id,'LINEAGE_EXISTS',family_scope,case_scope,participation_scope,actor_person);
    SELECT a.* INTO origin FROM public.assertions a WHERE a.id = origin_id
      AND a.responsibility_event = 'CONFIRMED' FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'GOAL_RESPONSIBILITY_NOT_FOUND' USING ERRCODE = '42501';
    END IF;
    IF EXISTS (SELECT 1 FROM public.assertions a WHERE a.supersedes_id = origin_id
        AND a.family_id = family_scope AND a.case_id = case_scope)
       OR (replay_confirmation AND (
         origin.responsibility_basis_goal_row_id IS DISTINCT FROM goal_basis.id
         OR origin.content IS DISTINCT FROM action_text
         OR origin.conflict_group_id IS NOT NULL
         OR (origin.valid_from IS NOT NULL AND origin.valid_from > clock_timestamp())
         OR (origin.valid_until IS NOT NULL AND origin.valid_until <= clock_timestamp()))) THEN
      RAISE EXCEPTION 'GOAL_RESPONSIBILITY_BASIS_CHANGED' USING ERRCODE = '23514';
    END IF;
    DELETE FROM app.goal_responsibility_access g WHERE g.backend_pid = backend_id
      AND g.transaction_id = commit_xid AND g.original_assertion_id = origin_id;
    IF retract THEN
      SELECT g.* INTO STRICT goal_basis FROM public.goals g
      WHERE g.id = origin.responsibility_basis_goal_row_id AND g.family_id = family_scope AND g.case_id = case_scope;
      action_text := origin.content;
    END IF;
  END IF;
  IF clock_timestamp() >= least(expires_at,session_expires_at,key_expires_at) THEN
    RAISE EXCEPTION 'GOAL_RESPONSIBILITY_COMMIT_INVALID' USING ERRCODE = '42501';
  END IF;
  IF replay_confirmation THEN
    RETURN QUERY SELECT origin.id,goal_basis.goal_id,goal_basis.version,origin.recorded_at;
    RETURN;
  END IF;
  INSERT INTO app.goal_responsibility_access VALUES
    (backend_id,commit_xid,result_id,'WRITE',family_scope,case_scope,participation_scope,actor_person);
  INSERT INTO public.assertions AS a (
    id,family_id,case_id,subject_person_id,source_kind,source_person_id,occurred_time_state,
    recorded_at,confirmation_status,supersedes_id,kind,content,responsibility_basis_goal_row_id,
    responsibility_participation_id,responsibility_event
  ) VALUES (
    result_id,family_scope,case_scope,actor_person,'SELF_STATEMENT',actor_person,'UNKNOWN',clock_timestamp(),
    CASE WHEN retract THEN 'UNCONFIRMED' ELSE 'SOURCE_CONFIRMED' END::public.evidence_confirmation_status,
    origin_id,'STATEMENT',action_text,goal_basis.id,participation_scope,
    CASE WHEN retract THEN 'RETRACTED' ELSE 'CONFIRMED' END
  ) RETURNING a.recorded_at INTO written_at;
  DELETE FROM app.goal_responsibility_access g WHERE g.backend_pid = backend_id
    AND g.transaction_id = commit_xid AND g.original_assertion_id = result_id;
  IF retract THEN
    PERFORM app.propagate_downstream_dependency_review(family_scope,case_scope,
      jsonb_build_object('type','EVIDENCE','evidence',jsonb_build_object('type','ASSERTION','id',origin_id)));
  END IF;
  IF clock_timestamp() >= least(expires_at,session_expires_at,key_expires_at) THEN
    RAISE EXCEPTION 'GOAL_RESPONSIBILITY_COMMIT_INVALID' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT result_id,goal_basis.goal_id,goal_basis.version,written_at;
END
$function$;
REVOKE ALL ON FUNCTION app.commit_goal_responsibility(text,text,bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.commit_goal_responsibility(text,text,bytea) TO xiaoshuyin_app;
