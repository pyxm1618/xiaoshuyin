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
    AND c.family_id = public.app_family_id();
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
  INSERT INTO public.business_audit_events(family_id,actor_account_id,event_type,resource_type,resource_id)
    VALUES (family_scope,actor_account,'ASSERTION_RECORDED','ASSERTION',result_id);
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

-- Validate one protected reference against the persisted successor, never
-- against caller-attested values or a generic Evidence projection.
CREATE FUNCTION app.goal_self_responsibility_valid(
  p_goal_row_id uuid,p_assertion_id uuid,p_person_id uuid,p_action text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  goal_row public.goals%ROWTYPE;
  basis public.goals%ROWTYPE;
  family_scope uuid := public.app_family_id();
  participation_scope uuid;
  guard_xid xid8 := pg_current_xact_id();
  guard_pid integer := pg_backend_pid();
  source_ok boolean;
BEGIN
  SELECT g.* INTO goal_row FROM public.goals g WHERE g.id=p_goal_row_id
    AND g.family_id=family_scope AND g.lifecycle_status='ACTIVE' AND g.review_state='CURRENT';
  IF NOT FOUND OR goal_row.version <= 1 OR p_person_id=goal_row.saved_by_person_id
     OR p_action IS NULL OR btrim(p_action)='' THEN RETURN false; END IF;

  SELECT g.* INTO basis FROM public.goals g
    WHERE g.goal_id=goal_row.goal_id AND g.version=goal_row.version-1
      AND g.case_id=goal_row.case_id AND g.family_id=family_scope
      AND g.confirmation_state='UNCONFIRMED' AND g.lifecycle_status='SUPERSEDED';
  IF NOT FOUND OR goal_row.supersedes_version IS DISTINCT FROM basis.version OR
     ROW(goal_row.problem_formulation_id,goal_row.problem_formulation_version,goal_row.baseline_refs,
         goal_row.target_description,goal_row.observation_method,goal_row.observation_window,
         goal_row.protective_conditions,goal_row.parent_actions,goal_row.review_point,goal_row.saved_by_person_id)
     IS DISTINCT FROM
     ROW(basis.problem_formulation_id,basis.problem_formulation_version,basis.baseline_refs,
         basis.target_description,basis.observation_method,basis.observation_window,
         basis.protective_conditions,basis.parent_actions,basis.review_point,basis.saved_by_person_id)
     THEN RETURN false; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(goal_row.participant_responsibilities) r
    WHERE r->>'personId'=p_person_id::text AND r->>'responsibility'=p_action
      AND r->'evidenceRefs' @> jsonb_build_array(jsonb_build_object('type','ASSERTION','id',p_assertion_id))
  ) OR NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(goal_row.dependency_refs) d
    WHERE d=jsonb_build_object('type','EVIDENCE','evidence',jsonb_build_object('type','ASSERTION','id',p_assertion_id))
  ) OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(goal_row.baseline_refs) r
    WHERE r->>'type'='ASSERTION' AND lower(r->>'id')=p_assertion_id::text
  ) OR EXISTS (
    SELECT 1 FROM public.problem_formulations f
      CROSS JOIN LATERAL jsonb_array_elements(f.evidence_refs || f.dependency_refs) d
    WHERE f.id=goal_row.problem_formulation_id AND f.family_id=family_scope AND f.case_id=goal_row.case_id
      AND ((d->>'type'='ASSERTION' AND lower(d->>'id')=p_assertion_id::text)
        OR (d->>'type'='EVIDENCE' AND d->'evidence'->>'type'='ASSERTION'
          AND lower(d->'evidence'->>'id')=p_assertion_id::text))
  ) THEN RETURN false; END IF;

  SELECT cp.id INTO participation_scope FROM public.case_participants cp
    JOIN public.family_members m ON m.family_id=cp.family_id AND m.person_id=cp.person_id
    JOIN public.person_compliance_profiles p ON p.person_id=cp.person_id
    JOIN public.persons s ON s.id=cp.person_id
    JOIN public.accounts a ON a.id=s.account_id AND a.status='ACTIVE'
    WHERE cp.family_id=family_scope AND cp.case_id=goal_row.case_id AND cp.person_id=p_person_id
      AND cp.state='ACTIVE' AND p.age_band='MINOR_14_17' AND p.minor_mode FOR SHARE OF cp,p;
  IF NOT FOUND THEN RETURN false; END IF;

  INSERT INTO app.goal_responsibility_access VALUES
    (guard_pid,guard_xid,p_assertion_id,'READ_ORIGIN',family_scope,goal_row.case_id,participation_scope,p_person_id),
    (guard_pid,guard_xid,p_assertion_id,'LINEAGE_EXISTS',family_scope,goal_row.case_id,participation_scope,p_person_id);
  PERFORM 1 FROM public.assertions a WHERE a.id=p_assertion_id AND a.responsibility_event='CONFIRMED'
    AND a.responsibility_basis_goal_row_id=basis.id AND a.content=p_action
    AND a.conflict_group_id IS NULL
    AND (a.valid_from IS NULL OR a.valid_from<=clock_timestamp())
    AND (a.valid_until IS NULL OR a.valid_until>clock_timestamp()) FOR SHARE;
  source_ok := FOUND AND NOT EXISTS (
    SELECT 1 FROM public.assertions successor
    WHERE successor.supersedes_id=p_assertion_id AND successor.family_id=family_scope
      AND successor.case_id=goal_row.case_id
  );
  DELETE FROM app.goal_responsibility_access g WHERE g.backend_pid=guard_pid
    AND g.transaction_id=guard_xid AND g.original_assertion_id=p_assertion_id;
  RETURN source_ok;
END
$function$;
REVOKE ALL ON FUNCTION app.goal_self_responsibility_valid(uuid,uuid,uuid,text) FROM PUBLIC, xiaoshuyin_app;

-- Validate the whole successor delta before any saved Goal can be returned.
CREATE FUNCTION app.validate_goal_self_responsibility_delta(p_goal_row_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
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
  SELECT g.* INTO new_goal FROM public.goals g WHERE g.id=p_goal_row_id
    AND g.family_id=public.app_family_id();
  IF NOT FOUND THEN RETURN false; END IF;

  FOR responsibility IN SELECT value FROM jsonb_array_elements(new_goal.participant_responsibilities)
  LOOP
    IF responsibility->>'personId'=new_goal.saved_by_person_id::text THEN CONTINUE; END IF;
    IF jsonb_typeof(responsibility->'evidenceRefs') IS DISTINCT FROM 'array'
       OR jsonb_array_length(responsibility->'evidenceRefs')=0
       OR (coalesce(responsibility->>'personId','') ~*
         '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') IS NOT TRUE
       THEN RETURN false; END IF;
    IF new_responsibilities @> jsonb_build_array(responsibility) THEN RETURN false; END IF;
    new_responsibilities := new_responsibilities || jsonb_build_array(responsibility);
    FOR reference IN SELECT value FROM jsonb_array_elements(responsibility->'evidenceRefs')
    LOOP
      IF reference->>'type' IS DISTINCT FROM 'ASSERTION'
         OR (coalesce(reference->>'id','') ~*
           '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') IS NOT TRUE
         THEN RETURN false; END IF;
      source_id := (reference->>'id')::uuid;
      IF new_dependencies @> jsonb_build_array(jsonb_build_object('type','EVIDENCE','evidence',reference))
         OR NOT app.goal_self_responsibility_valid(new_goal.id,source_id,
           (responsibility->>'personId')::uuid,responsibility->>'responsibility')
         THEN RETURN false; END IF;
      new_dependencies := new_dependencies || jsonb_build_array(
        jsonb_build_object('type','EVIDENCE','evidence',reference));
    END LOOP;
  END LOOP;
  IF new_responsibilities='[]'::jsonb THEN RETURN true; END IF;

  SELECT g.* INTO old_goal FROM public.goals g WHERE g.goal_id=new_goal.goal_id
    AND g.version=new_goal.version-1 AND g.case_id=new_goal.case_id AND g.family_id=new_goal.family_id;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT coalesce(jsonb_agg(r.value ORDER BY r.ordinality),'[]'::jsonb) INTO preserved_responsibilities
  FROM jsonb_array_elements(new_goal.participant_responsibilities) WITH ORDINALITY r
  WHERE NOT new_responsibilities @> jsonb_build_array(r.value);
  SELECT coalesce(jsonb_agg(d.value ORDER BY d.ordinality),'[]'::jsonb) INTO preserved_dependencies
  FROM jsonb_array_elements(new_goal.dependency_refs) WITH ORDINALITY d
  WHERE NOT new_dependencies @> jsonb_build_array(d.value);

  RETURN preserved_responsibilities=old_goal.participant_responsibilities
    AND preserved_dependencies=old_goal.dependency_refs
    AND jsonb_array_length(new_goal.dependency_refs)=
      jsonb_array_length(old_goal.dependency_refs)+jsonb_array_length(new_dependencies);
END
$function$;
REVOKE ALL ON FUNCTION app.validate_goal_self_responsibility_delta(uuid) FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION app.guard_goal_self_responsibility_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  has_protected_responsibilities boolean;
BEGIN
  has_protected_responsibilities := EXISTS (
    SELECT 1 FROM jsonb_array_elements(NEW.participant_responsibilities) r
    WHERE r->>'personId' IS DISTINCT FROM NEW.saved_by_person_id::text
  );
  IF has_protected_responsibilities THEN
    -- Normal SAVE already holds the Family fence. A direct SQL caller must
    -- not wait for it after taking Goal row locks in a different order.
    PERFORM 1 FROM public.families f WHERE f.id=NEW.family_id AND f.id=public.app_family_id()
      FOR UPDATE NOWAIT;
    IF NOT FOUND OR NOT app.validate_goal_self_responsibility_delta(NEW.id) THEN
      RAISE EXCEPTION 'GOAL_RESPONSIBILITY_BASIS_CHANGED' USING ERRCODE='23514';
    END IF;
  END IF;
  IF session_user='xiaoshuyin_app' AND EXISTS (
    SELECT 1 FROM (
      SELECT value AS ref FROM jsonb_array_elements(NEW.baseline_refs)
      UNION ALL
      SELECT ref.value FROM jsonb_array_elements(NEW.participant_responsibilities) r
      CROSS JOIN LATERAL jsonb_array_elements(r->'evidenceRefs') ref
      WHERE r->>'personId'=NEW.saved_by_person_id::text
      UNION ALL
      SELECT d->'evidence' FROM jsonb_array_elements(NEW.dependency_refs) d
      WHERE d->>'type'='EVIDENCE' AND NOT (
        has_protected_responsibilities AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(NEW.participant_responsibilities) r
          WHERE r->>'personId'<>NEW.saved_by_person_id::text
            AND r->'evidenceRefs' @> jsonb_build_array(d->'evidence')
        )
      )
    ) ordinary
    WHERE ordinary.ref->>'type'='ASSERTION' AND NOT EXISTS (
      SELECT 1 FROM public.assertions a
      WHERE a.id::text=lower(ordinary.ref->>'id') AND a.family_id=NEW.family_id AND a.case_id=NEW.case_id
        AND a.responsibility_event IS NULL
    )
  ) THEN
    RAISE EXCEPTION 'GOAL_RESPONSIBILITY_BASIS_CHANGED' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION app.guard_goal_self_responsibility_insert() FROM PUBLIC, xiaoshuyin_app;
CREATE TRIGGER goals_self_responsibility_insert_guard AFTER INSERT ON public.goals
  FOR EACH ROW EXECUTE FUNCTION app.guard_goal_self_responsibility_insert();

-- Forward-only replacement of 037, preserving the formal transition.
CREATE OR REPLACE FUNCTION app.confirm_goal_transition(
  p_case_id uuid,
  p_expected_case_version integer,
  p_goal_id uuid,
  p_goal_version integer,
  p_actor_person_id uuid
) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET row_security = on
AS $function$
DECLARE
  v_family_id uuid;
  v_case_created_by_person_id uuid;
  v_goal_family_id uuid;
  v_goal_row_id uuid;
  v_problem_formulation_id uuid;
  v_problem_formulation_version integer;
  v_goal_dependencies jsonb;
  v_formulation_dependencies jsonb;
  v_package_binding text;
  v_baseline_refs jsonb;
  v_protective_conditions jsonb;
  v_parent_actions jsonb;
  v_participant_responsibilities jsonb;
  v_dependency jsonb;
  v_ref jsonb;
  v_responsibility jsonb;
  v_ref_type text;
  v_ref_id uuid;
  v_responsibility_person_id uuid;
  v_person_id uuid;
  v_consent_id uuid;
  v_consent_version integer;
  v_age_band age_band;
  v_guardian_person_id uuid;
  v_guardian_consent_record_id uuid;
  v_consent_bound_person_id uuid;
  v_consent_notice_hash text;
  v_consent_guardian_person_id uuid;
  v_case_version integer;
  v_confirmed_goal_id uuid;
  -- Keep this synchronized with @xiaoshuyin/compliance getCurrentNoticeHash().
  v_current_notice_hash constant text :=
    '2f8bf14402d5a32ba9e399477567fe763a859a64af416fa68c7784485e2246bf';
BEGIN
  -- The privileged primitive must bind the Family Person to the authenticated
  -- Account. app.set_family_context() alone is only an RLS scope setter and may
  -- not be promoted into application authorization.
  IF app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT'
     OR app_family_id() IS NULL
     OR app_account_id() IS NULL
     OR app_person_id() IS NULL
     OR p_actor_person_id IS DISTINCT FROM app_person_id()
     OR NOT EXISTS (
       SELECT 1 FROM persons p
        WHERE p.id=app_person_id()
          AND p.account_id=app_account_id()
     )
  THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTEXT_INVALID' USING ERRCODE='23514';
  END IF;

  PERFORM 1 FROM families f WHERE f.id=app_family_id()
    AND f.created_by_person_id=app_person_id()
    AND EXISTS (SELECT 1 FROM family_members m WHERE m.family_id=f.id AND m.person_id=app_person_id())
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_AUTHORITY_INVALID' USING ERRCODE='23514';
  END IF;

  SELECT c.family_id,c.created_by_person_id
    INTO v_family_id,v_case_created_by_person_id
    FROM cases c
   WHERE c.id=p_case_id
     AND c.family_id=app_family_id()
     AND c.status='OPEN'
     AND c.phase='GOALS'
     AND c.is_primary IS TRUE
     AND c.version=p_expected_case_version
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CASE_INVALID' USING ERRCODE='23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM families f
     WHERE f.id=v_family_id AND f.created_by_person_id=app_person_id()
  ) OR NOT EXISTS (
    SELECT 1 FROM family_members fm
     WHERE fm.family_id=v_family_id AND fm.person_id=app_person_id()
  ) THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_AUTHORITY_INVALID' USING ERRCODE='23514';
  END IF;

  SELECT g.id,g.family_id,g.problem_formulation_id,
         g.problem_formulation_version,g.dependency_refs,
         g.baseline_refs,g.protective_conditions,g.parent_actions,
         g.participant_responsibilities
    INTO v_goal_row_id,v_goal_family_id,v_problem_formulation_id,
         v_problem_formulation_version,v_goal_dependencies,
         v_baseline_refs,v_protective_conditions,v_parent_actions,
         v_participant_responsibilities
    FROM goals g
   WHERE g.case_id=p_case_id
     AND g.goal_id=p_goal_id
     AND g.version=p_goal_version
     AND g.lifecycle_status='ACTIVE'
     AND g.confirmation_state='UNCONFIRMED'
     AND g.review_state='CURRENT';
  IF NOT FOUND OR v_goal_family_id IS DISTINCT FROM v_family_id THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_GOAL_INVALID' USING ERRCODE='23514';
  END IF;

  SELECT pf.dependency_refs INTO v_formulation_dependencies
    FROM problem_formulations pf
   WHERE pf.id=v_problem_formulation_id
     AND pf.case_id=p_case_id
     AND pf.family_id=v_family_id
     AND pf.version=v_problem_formulation_version
     AND pf.status='CONFIRMED'
     AND pf.review_state='CURRENT'
     AND NOT EXISTS (
       SELECT 1 FROM problem_formulations newer
        WHERE newer.case_id=p_case_id
          AND newer.status<>'SUPERSEDED'
          AND newer.version>v_problem_formulation_version
     )
   FOR UPDATE OF pf;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_FORMULATION_INVALID' USING ERRCODE='23514';
  END IF;

  -- Goal basis columns are immutable. Recheck its mutable authority after
  -- taking the Formulation lock and before reading any dependent evidence.
  PERFORM 1 FROM goals g WHERE g.id=v_goal_row_id AND g.family_id=v_family_id AND g.case_id=p_case_id
    AND g.lifecycle_status='ACTIVE' AND g.confirmation_state='UNCONFIRMED' AND g.review_state='CURRENT'
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_GOAL_INVALID' USING ERRCODE='23514';
  END IF;

  -- Finding #1 (Digital Use core): the only authorized PACKAGE dependency is
  -- the Case's active Scene package binding. Resolve it from the single A1001
  -- package anchor, which is also the A2010 gate's binding source below.
  SELECT a1001.scene_package_version
    INTO v_package_binding
    FROM scene_node_states a1001
   WHERE a1001.case_id=p_case_id
     AND a1001.node_code='A1001';

  -- Mirror the persisted Goal contract checks that formal confirmGoal() runs
  -- before it may use a stored Goal as an execution basis.
  IF jsonb_typeof(v_baseline_refs)<>'array'
     OR jsonb_array_length(v_baseline_refs)=0
     OR jsonb_typeof(v_protective_conditions)<>'array'
     OR jsonb_array_length(v_protective_conditions)=0
     OR jsonb_typeof(v_parent_actions)<>'array'
     OR jsonb_array_length(v_parent_actions)=0
     OR jsonb_typeof(v_participant_responsibilities)<>'array'
     OR jsonb_typeof(v_goal_dependencies)<>'array'
     OR jsonb_array_length(v_goal_dependencies)=0
  THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
  END IF;

  FOR v_ref IN SELECT value FROM jsonb_array_elements(v_baseline_refs)
  LOOP
    IF jsonb_typeof(v_ref)<>'object'
       OR COALESCE(v_ref->>'type','') NOT IN ('DIALOGUE_MESSAGE','ASSERTION','OBSERVATION')
       OR COALESCE(v_ref->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
    END IF;
  END LOOP;

  FOR v_ref IN SELECT value FROM jsonb_array_elements(v_protective_conditions)
  LOOP
    IF jsonb_typeof(v_ref)<>'string' OR btrim(v_ref #>> '{}')='' THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
    END IF;
  END LOOP;

  FOR v_ref IN SELECT value FROM jsonb_array_elements(v_parent_actions)
  LOOP
    IF jsonb_typeof(v_ref)<>'string' OR btrim(v_ref #>> '{}')='' THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
    END IF;
  END LOOP;

  FOR v_dependency IN SELECT value FROM jsonb_array_elements(v_goal_dependencies)
  LOOP
    IF jsonb_typeof(v_dependency)<>'object'
       OR COALESCE(v_dependency->>'type','') NOT IN ('EVIDENCE','CONSENT','PACKAGE')
    THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_DEPENDENCY_UNSUPPORTED' USING ERRCODE='23514';
    END IF;

    -- PACKAGE is a bounded package-binding dependency, not Evidence. It is
    -- accepted only for the canonical Digital Use key and only at the Case's
    -- active binding version; unsupported keys, versions, or a missing active
    -- binding fail closed.
    IF v_dependency->>'type'='PACKAGE' THEN
      IF jsonb_typeof(v_dependency->'key')<>'string'
         OR btrim(COALESCE(v_dependency->>'key',''))=''
         OR jsonb_typeof(v_dependency->'version')<>'string'
         OR btrim(COALESCE(v_dependency->>'version',''))=''
         OR v_dependency->>'key'<>'DIGITAL_USE'
         OR v_package_binding IS NULL
         OR v_dependency->>'version' IS DISTINCT FROM v_package_binding
      THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_DEPENDENCY_UNSUPPORTED' USING ERRCODE='23514';
      END IF;
      CONTINUE;
    END IF;

    IF v_dependency->>'type'='EVIDENCE' THEN
      v_ref:=v_dependency->'evidence';
      IF v_ref IS NULL
         OR jsonb_typeof(v_ref)<>'object'
         OR COALESCE(v_ref->>'type','') NOT IN ('DIALOGUE_MESSAGE','ASSERTION','OBSERVATION')
         OR COALESCE(v_ref->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
      END IF;
    ELSE
      IF COALESCE(v_dependency->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
      END IF;
      IF v_dependency ? 'version' THEN
        IF jsonb_typeof(v_dependency->'version')<>'number'
           OR (v_dependency->>'version')::numeric<>trunc((v_dependency->>'version')::numeric)
           OR (v_dependency->>'version')::numeric<1
           OR (v_dependency->>'version')::numeric>2147483647
        THEN
          RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
        END IF;
      END IF;
    END IF;
  END LOOP;

  IF jsonb_typeof(v_formulation_dependencies)<>'array' THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_FORMULATION_DEPENDENCY_UNSUPPORTED' USING ERRCODE='23514';
  END IF;

  -- Match the application canonicalDependencyKey/isDependencySubset semantics
  -- exactly. In particular, a versionless CONSENT dependency is NOT covered by
  -- the same Consent id with an added version (and vice versa).
  FOR v_dependency IN SELECT value FROM jsonb_array_elements(v_formulation_dependencies)
  LOOP
    IF jsonb_typeof(v_dependency)<>'object'
       OR COALESCE(v_dependency->>'type','') NOT IN ('EVIDENCE','CONSENT','PACKAGE')
    THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_FORMULATION_DEPENDENCY_UNSUPPORTED' USING ERRCODE='23514';
    END IF;

    -- PACKAGE coverage is exact on key and version, matching the application
    -- canonicalDependencyKey() projection PACKAGE:<key>:<version>.
    IF v_dependency->>'type'='PACKAGE' THEN
      IF jsonb_typeof(v_dependency->'key')<>'string'
         OR btrim(COALESCE(v_dependency->>'key',''))=''
         OR jsonb_typeof(v_dependency->'version')<>'string'
         OR btrim(COALESCE(v_dependency->>'version',''))=''
      THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_FORMULATION_DEPENDENCY_UNSUPPORTED' USING ERRCODE='23514';
      END IF;

      IF NOT EXISTS (
        SELECT 1
          FROM jsonb_array_elements(v_goal_dependencies) goal_dependency(value)
         WHERE goal_dependency.value->>'type'='PACKAGE'
           AND goal_dependency.value->>'key'=v_dependency->>'key'
           AND goal_dependency.value->>'version'=v_dependency->>'version'
      ) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_DEPENDENCY_COVERAGE_INVALID' USING ERRCODE='23514';
      END IF;
      CONTINUE;
    END IF;

    IF v_dependency->>'type'='EVIDENCE' THEN
      v_ref:=v_dependency->'evidence';
      IF v_ref IS NULL
         OR jsonb_typeof(v_ref)<>'object'
         OR COALESCE(v_ref->>'type','') NOT IN ('DIALOGUE_MESSAGE','ASSERTION','OBSERVATION')
         OR COALESCE(v_ref->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_FORMULATION_DEPENDENCY_UNSUPPORTED' USING ERRCODE='23514';
      END IF;

      IF NOT EXISTS (
        SELECT 1
          FROM jsonb_array_elements(v_goal_dependencies) goal_dependency(value)
         WHERE goal_dependency.value->>'type'='EVIDENCE'
           AND goal_dependency.value->'evidence'->>'type'=v_ref->>'type'
           AND (goal_dependency.value->'evidence'->>'id')::uuid=(v_ref->>'id')::uuid
      ) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_DEPENDENCY_COVERAGE_INVALID' USING ERRCODE='23514';
      END IF;
    ELSE
      IF COALESCE(v_dependency->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_FORMULATION_DEPENDENCY_UNSUPPORTED' USING ERRCODE='23514';
      END IF;
      IF v_dependency ? 'version' THEN
        IF jsonb_typeof(v_dependency->'version')<>'number'
           OR (v_dependency->>'version')::numeric<>trunc((v_dependency->>'version')::numeric)
           OR (v_dependency->>'version')::numeric<1
           OR (v_dependency->>'version')::numeric>2147483647
        THEN
          RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_FORMULATION_DEPENDENCY_UNSUPPORTED' USING ERRCODE='23514';
        END IF;
      END IF;

      IF NOT EXISTS (
        SELECT 1
          FROM jsonb_array_elements(v_goal_dependencies) goal_dependency(value)
         WHERE goal_dependency.value->>'type'='CONSENT'
           AND (goal_dependency.value->>'id')::uuid=(v_dependency->>'id')::uuid
           AND (
             (
               NOT (v_dependency ? 'version')
               AND NOT (goal_dependency.value ? 'version')
             )
             OR
             (
               v_dependency ? 'version'
               AND goal_dependency.value ? 'version'
               AND (goal_dependency.value->>'version')::integer=
                   (v_dependency->>'version')::integer
             )
           )
      ) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_DEPENDENCY_COVERAGE_INVALID' USING ERRCODE='23514';
      END IF;
    END IF;
  END LOOP;

  FOR v_responsibility IN
    SELECT value FROM jsonb_array_elements(v_participant_responsibilities)
  LOOP
    IF jsonb_typeof(v_responsibility)<>'object'
       OR COALESCE(v_responsibility->>'personId','') !~*
          '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       OR btrim(COALESCE(v_responsibility->>'responsibility',''))=''
       OR jsonb_typeof(v_responsibility->'evidenceRefs')<>'array'
       OR jsonb_array_length(v_responsibility->'evidenceRefs')=0
    THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
    END IF;

    FOR v_ref IN
      SELECT value FROM jsonb_array_elements(v_responsibility->'evidenceRefs')
    LOOP
      IF jsonb_typeof(v_ref)<>'object'
         OR COALESCE(v_ref->>'type','') NOT IN ('DIALOGUE_MESSAGE','ASSERTION','OBSERVATION')
         OR COALESCE(v_ref->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
      END IF;
    END LOOP;
  END LOOP;

  -- Preserve the existing A2010 gate before the deeper revalidation work.
  IF NOT EXISTS (
    SELECT 1
      FROM scene_node_states a2010
      JOIN scene_node_states binding
        ON binding.case_id=a2010.case_id
       AND binding.family_id=a2010.family_id
       AND binding.node_code='A1001'
       AND binding.scene_package_version=a2010.scene_package_version
     WHERE a2010.case_id=p_case_id
       AND a2010.family_id=v_family_id
       AND a2010.node_code='A2010'
       AND a2010.status='COMPLETED'
  ) THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_A2010_REQUIRED' USING ERRCODE='23514';
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_participant_responsibilities) r
    WHERE lower(r->>'personId')<>app_person_id()::text
  ) AND NOT app.validate_goal_self_responsibility_delta(v_goal_row_id) THEN
    RAISE EXCEPTION 'GOAL_RESPONSIBILITY_BASIS_CHANGED' USING ERRCODE='23514';
  END IF;

  -- Revalidate every stored Goal Evidence dependency against current truth.
  FOR v_dependency IN SELECT value FROM jsonb_array_elements(v_goal_dependencies)
  LOOP
    IF v_dependency->>'type'<>'EVIDENCE' THEN CONTINUE; END IF;
    v_ref:=v_dependency->'evidence';
    v_ref_type:=v_ref->>'type';
    v_ref_id:=(v_ref->>'id')::uuid;

    IF v_ref_type='ASSERTION' AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_participant_responsibilities) r
      WHERE lower(r->>'personId')<>app_person_id()::text
        AND r->'evidenceRefs' @> jsonb_build_array(v_ref)
        AND app.goal_self_responsibility_valid(v_goal_row_id,v_ref_id,
          (r->>'personId')::uuid,r->>'responsibility')
    ) THEN CONTINUE; END IF;

    IF v_ref_type='DIALOGUE_MESSAGE' THEN
      IF NOT EXISTS (
        SELECT 1 FROM dialogue_messages d
         WHERE d.id=v_ref_id AND d.case_id=p_case_id
      ) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_EVIDENCE_INVALID' USING ERRCODE='23514';
      END IF;
    ELSIF v_ref_type='ASSERTION' THEN
      IF NOT EXISTS (
        SELECT 1 FROM assertions a
         WHERE a.id=v_ref_id
           AND a.case_id=p_case_id
           AND (a.valid_from IS NULL OR a.valid_from<=now())
           AND (a.valid_until IS NULL OR a.valid_until>now())
           AND NOT EXISTS (
             SELECT 1 FROM assertions successor
              WHERE successor.supersedes_id=a.id
           )
      ) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_EVIDENCE_INVALID' USING ERRCODE='23514';
      END IF;
    ELSE
      IF NOT EXISTS (
        SELECT 1 FROM observations o
         WHERE o.id=v_ref_id
           AND o.case_id=p_case_id
           AND (o.valid_from IS NULL OR o.valid_from<=now())
           AND (o.valid_until IS NULL OR o.valid_until>now())
           AND NOT EXISTS (
             SELECT 1 FROM observations successor
              WHERE successor.supersedes_id=o.id
           )
      ) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_EVIDENCE_INVALID' USING ERRCODE='23514';
      END IF;
    END IF;
  END LOOP;

  -- Baseline and participant-responsibility Evidence are also authoritative
  -- inputs to formal confirmGoal(), even when not duplicated in dependency_refs.
  FOR v_ref IN
    SELECT value FROM jsonb_array_elements(v_baseline_refs)
    UNION ALL
    SELECT evidence_ref
      FROM jsonb_array_elements(v_participant_responsibilities) responsibility,
           LATERAL jsonb_array_elements(responsibility->'evidenceRefs') evidence_ref
     WHERE NOT (evidence_ref->>'type'='ASSERTION'
       AND lower(responsibility->>'personId')<>app_person_id()::text
       AND app.goal_self_responsibility_valid(v_goal_row_id,(evidence_ref->>'id')::uuid,
         (responsibility->>'personId')::uuid,responsibility->>'responsibility'))
  LOOP
    v_ref_type:=v_ref->>'type';
    v_ref_id:=(v_ref->>'id')::uuid;

    IF v_ref_type='DIALOGUE_MESSAGE' THEN
      IF NOT EXISTS (
        SELECT 1 FROM dialogue_messages d
         WHERE d.id=v_ref_id AND d.case_id=p_case_id
      ) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_EVIDENCE_INVALID' USING ERRCODE='23514';
      END IF;
    ELSIF v_ref_type='ASSERTION' THEN
      IF NOT EXISTS (
        SELECT 1 FROM assertions a
         WHERE a.id=v_ref_id
           AND a.case_id=p_case_id
           AND (a.valid_from IS NULL OR a.valid_from<=now())
           AND (a.valid_until IS NULL OR a.valid_until>now())
           AND NOT EXISTS (
             SELECT 1 FROM assertions successor
              WHERE successor.supersedes_id=a.id
           )
      ) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_EVIDENCE_INVALID' USING ERRCODE='23514';
      END IF;
    ELSE
      IF NOT EXISTS (
        SELECT 1 FROM observations o
         WHERE o.id=v_ref_id
           AND o.case_id=p_case_id
           AND (o.valid_from IS NULL OR o.valid_from<=now())
           AND (o.valid_until IS NULL OR o.valid_until>now())
           AND NOT EXISTS (
             SELECT 1 FROM observations successor
              WHERE successor.supersedes_id=o.id
           )
      ) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_EVIDENCE_INVALID' USING ERRCODE='23514';
      END IF;
    END IF;
  END LOOP;

  -- Participant responsibilities require current ACTIVE participation and at
  -- least one current Evidence member attributable to that Person.
  FOR v_responsibility IN
    SELECT value FROM jsonb_array_elements(v_participant_responsibilities)
  LOOP
    v_responsibility_person_id:=(v_responsibility->>'personId')::uuid;
    IF v_responsibility_person_id<>app_person_id() AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_responsibility->'evidenceRefs') ref
      WHERE ref->>'type' <> 'ASSERTION' OR NOT app.goal_self_responsibility_valid(
        v_goal_row_id,(ref->>'id')::uuid,v_responsibility_person_id,v_responsibility->>'responsibility')
    ) THEN CONTINUE; END IF;
    IF NOT EXISTS (
      SELECT 1 FROM case_participants cp
       WHERE cp.case_id=p_case_id
         AND cp.person_id=v_responsibility_person_id
         AND cp.state='ACTIVE'
    ) THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_PARTICIPANT_INVALID' USING ERRCODE='23514';
    END IF;

    IF NOT EXISTS (
      SELECT 1
        FROM jsonb_array_elements(v_responsibility->'evidenceRefs') ref(value)
       WHERE (
         (ref.value->>'type'='DIALOGUE_MESSAGE' AND EXISTS (
           SELECT 1 FROM dialogue_messages d
            WHERE d.id=(ref.value->>'id')::uuid
              AND d.case_id=p_case_id
              AND d.source_person_id=v_responsibility_person_id
         ))
         OR
         (ref.value->>'type'='ASSERTION' AND EXISTS (
           SELECT 1 FROM assertions a
            WHERE a.id=(ref.value->>'id')::uuid
              AND a.case_id=p_case_id
              AND (
                a.subject_person_id=v_responsibility_person_id
                OR a.source_person_id=v_responsibility_person_id
              )
         ))
         OR
         (ref.value->>'type'='OBSERVATION' AND EXISTS (
           SELECT 1 FROM observations o
            WHERE o.id=(ref.value->>'id')::uuid
              AND o.case_id=p_case_id
              AND (
                o.subject_person_id=v_responsibility_person_id
                OR o.source_person_id=v_responsibility_person_id
              )
         ))
       )
    ) THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_PARTICIPANT_EVIDENCE_INVALID' USING ERRCODE='23514';
    END IF;
  END LOOP;

  -- Revalidate Goal Consent dependencies with the same guardian-consent
  -- read gate as the application service: exact record, usable evidence,
  -- current GRANTED chain head and exact version when the Goal pins one.
  FOR v_dependency IN SELECT value FROM jsonb_array_elements(v_goal_dependencies)
  LOOP
    IF v_dependency->>'type'<>'CONSENT' THEN CONTINUE; END IF;
    v_consent_id:=(v_dependency->>'id')::uuid;

    -- Guardian revocation locks the predecessor before appending a successor.
    -- Check for a successor in a separate statement after acquiring that lock.
    PERFORM 1 FROM consent_records c
     WHERE c.id=v_consent_id AND c.purpose='UNDER_14_GUARDIAN_CONSENT'
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONSENT_INVALID' USING ERRCODE='23514';
    END IF;

    SELECT c.version INTO v_consent_version
      FROM consent_records c
     WHERE c.id=v_consent_id
       AND c.purpose='UNDER_14_GUARDIAN_CONSENT'
       AND c.decision='GRANTED'
       AND NOT EXISTS (
         SELECT 1 FROM consent_records successor
          WHERE successor.supersedes_id=c.id
            AND successor.purpose=c.purpose
       )
       AND jsonb_typeof(c.evidence)='object'
       AND c.evidence ?& ARRAY[
         'channel','accepted_text_hash','declared_age_band',
         'client_ip_hash','user_agent_hash'
       ]
       AND (
         c.evidence - ARRAY[
           'channel','accepted_text_hash','declared_age_band',
           'client_ip_hash','user_agent_hash'
         ]::text[]
       )='{}'::jsonb
       AND jsonb_typeof(c.evidence->'channel')='string'
       AND c.evidence->>'channel' IN ('MINIPROGRAM','TEST')
       AND jsonb_typeof(c.evidence->'accepted_text_hash')='string'
       AND c.evidence->>'accepted_text_hash' ~ '^[0-9a-f]{64}$'
       AND jsonb_typeof(c.evidence->'declared_age_band')='string'
       AND c.evidence->>'declared_age_band'='UNDER_14'
       AND jsonb_typeof(c.evidence->'client_ip_hash')='string'
       AND c.evidence->>'client_ip_hash' ~ '^[0-9a-f]{64}$'
       AND jsonb_typeof(c.evidence->'user_agent_hash')='string'
       AND c.evidence->>'user_agent_hash' ~ '^[0-9a-f]{64}$';
    IF NOT FOUND
       OR (
         v_dependency ? 'version'
         AND v_consent_version<>(v_dependency->>'version')::integer
       )
    THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONSENT_INVALID' USING ERRCODE='23514';
    END IF;
  END LOOP;

  -- Formal confirmGoal() re-runs the current CASE-processing Compliance gate
  -- for the actor, Case creator, every ACTIVE participant, and the bound Digital
  -- Use target even when that target is not an ACTIVE Case participant.
  -- Frozen Authority keeps guardian-consent v1 administration-only, so UNDER_14
  -- cannot be promoted into downstream CASE processing by this privileged seam.
  FOR v_person_id IN
    SELECT DISTINCT subject_person_id
      FROM (
        SELECT app_person_id() AS subject_person_id
        UNION ALL SELECT v_case_created_by_person_id
        UNION ALL
        SELECT cp.person_id
          FROM case_participants cp
         WHERE cp.case_id=p_case_id
           AND cp.state='ACTIVE'
        UNION ALL
        SELECT dac.target_person_id
          FROM digital_use_assessment_context dac
         WHERE dac.case_id=p_case_id
           AND dac.family_id=v_family_id
      ) subjects
     WHERE subject_person_id IS NOT NULL
  LOOP
    SELECT pcp.age_band,pcp.guardian_person_id,pcp.guardian_consent_record_id
      INTO v_age_band,v_guardian_person_id,v_guardian_consent_record_id
      FROM person_compliance_profiles pcp
     WHERE pcp.person_id=v_person_id
     FOR UPDATE;

    IF NOT FOUND OR v_age_band='UNKNOWN' THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_COMPLIANCE_INVALID' USING ERRCODE='23514';
    END IF;

    IF v_age_band='UNDER_14' THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_COMPLIANCE_INVALID' USING ERRCODE='23514';
    END IF;
  END LOOP;

  UPDATE cases
     SET phase='PLANNING',version=version+1,updated_at=now()
   WHERE id=p_case_id
     AND family_id=v_family_id
     AND version=p_expected_case_version
     AND phase='GOALS'
   RETURNING version INTO v_case_version;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CASE_WRITE_CONFLICT' USING ERRCODE='23514';
  END IF;

  UPDATE goals
     SET confirmation_state='CONFIRMED',
         confirmed_by_person_id=p_actor_person_id,
         confirmed_at=now(),
         updated_at=now()
   WHERE case_id=p_case_id
     AND goal_id=p_goal_id
     AND version=p_goal_version
     AND lifecycle_status='ACTIVE'
     AND confirmation_state='UNCONFIRMED'
     AND review_state='CURRENT'
   RETURNING goal_id INTO v_confirmed_goal_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_GOAL_WRITE_CONFLICT' USING ERRCODE='23514';
  END IF;
  INSERT INTO case_events (family_id, case_id, actor_account_id, event_type, metadata)
  VALUES (
    v_family_id, p_case_id, app_account_id(), 'CASE_GOAL_CONFIRMED',
    jsonb_build_object(
      'goalId', p_goal_id, 'goalVersion', p_goal_version,
      'fromPhase', 'GOALS', 'toPhase', 'PLANNING',
      'fromVersion', p_expected_case_version, 'toVersion', v_case_version
    )
  );
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_EVENT_WRITE_FAILED' USING ERRCODE='23514';
  END IF;

  INSERT INTO business_audit_events (
    family_id, actor_account_id, event_type, resource_type, resource_id, metadata
  ) VALUES (
    v_family_id, app_account_id(), 'GOAL_CONFIRMED', 'GOAL', p_goal_id,
    jsonb_build_object(
      'goalVersion', p_goal_version, 'caseId', p_case_id,
      'fromCaseVersion', p_expected_case_version, 'toCaseVersion', v_case_version,
      'confirmedByPersonId', p_actor_person_id,
      'problemFormulationId', v_problem_formulation_id,
      'problemFormulationVersion', v_problem_formulation_version
    )
  );
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_AUDIT_WRITE_FAILED' USING ERRCODE='23514';
  END IF;

  RETURN v_case_version;
END
$function$;

-- Also protect confirmation of the actual persisted row from other SQL paths.
CREATE OR REPLACE FUNCTION app.guard_goal_responsibility_confirmation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  ordinary_responsibilities jsonb;
BEGIN
  IF OLD.confirmation_state IS NOT DISTINCT FROM NEW.confirmation_state
     OR NEW.confirmation_state<>'CONFIRMED' THEN RETURN NEW; END IF;
  SELECT coalesce(jsonb_agg(r.value ORDER BY r.ordinality),'[]'::jsonb)
    INTO ordinary_responsibilities
  FROM jsonb_array_elements(NEW.participant_responsibilities) WITH ORDINALITY r
  WHERE r.value->>'personId'=NEW.saved_by_person_id::text;
  IF NOT app.goal_responsibilities_supported(NEW.case_id,ordinary_responsibilities) THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_PARTICIPANT_EVIDENCE_INVALID' USING ERRCODE='23514';
  END IF;
  IF ordinary_responsibilities IS DISTINCT FROM NEW.participant_responsibilities
     AND NOT app.validate_goal_self_responsibility_delta(OLD.id) THEN
    RAISE EXCEPTION 'GOAL_RESPONSIBILITY_BASIS_CHANGED' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$function$;

-- Both Common Plan snapshot and task materialization use this existing seam.
CREATE OR REPLACE FUNCTION app.require_sourced_plan_task_responsibility(
  plan_case uuid, plan_family uuid, plan_goal uuid, plan_goal_version integer,
  plan_owner uuid, actor uuid, task_action text
) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $function$
BEGIN
  IF actor = plan_owner THEN
    RETURN;
  END IF;
  PERFORM 1 FROM public.goals goal
    CROSS JOIN LATERAL jsonb_array_elements(goal.participant_responsibilities) AS responsibility(item)
    CROSS JOIN LATERAL jsonb_array_elements(responsibility.item->'evidenceRefs') AS reference(item)
    JOIN public.assertions evidence ON evidence.id=(reference.item->>'id')::uuid
   WHERE goal.goal_id=plan_goal AND goal.version=plan_goal_version
     AND goal.case_id=plan_case AND goal.family_id=plan_family
     AND goal.confirmation_state='CONFIRMED' AND goal.lifecycle_status='ACTIVE'
     AND goal.review_state='CURRENT'
     AND responsibility.item->>'personId'=actor::text
     AND responsibility.item->>'responsibility'=task_action
     AND reference.item->>'type'='ASSERTION'
     AND evidence.case_id=plan_case AND evidence.family_id=plan_family
     AND evidence.source_person_id=actor AND evidence.subject_person_id=actor
     AND evidence.source_kind='SELF_STATEMENT' AND evidence.kind='STATEMENT'
     AND evidence.confirmation_status='SOURCE_CONFIRMED' AND evidence.conflict_group_id IS NULL
     AND evidence.content=task_action
     AND (evidence.valid_from IS NULL OR evidence.valid_from<=clock_timestamp())
     AND (evidence.valid_until IS NULL OR evidence.valid_until>clock_timestamp())
     AND NOT EXISTS (
       SELECT 1 FROM public.assertions successor WHERE successor.supersedes_id=evidence.id
     )
   ORDER BY evidence.id LIMIT 1 FOR SHARE OF goal, evidence;
  IF FOUND THEN RETURN; END IF;

  -- The current writer has the Family fence at command entry. A caller
  -- already holding Plan/Goal locks must never wait for it in reverse order.
  PERFORM 1 FROM public.families f WHERE f.id=plan_family AND f.id=public.app_family_id()
    FOR UPDATE NOWAIT;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PLAN_TASK_RESPONSIBILITY_NOT_AUTHORIZED' USING ERRCODE = '23514';
  END IF;
  PERFORM 1 FROM public.goals goal
    CROSS JOIN LATERAL jsonb_array_elements(goal.participant_responsibilities) AS responsibility(item)
    CROSS JOIN LATERAL jsonb_array_elements(responsibility.item->'evidenceRefs') AS reference(item)
   WHERE goal.goal_id=plan_goal AND goal.version=plan_goal_version
     AND goal.case_id=plan_case AND goal.family_id=plan_family
     AND goal.confirmation_state='CONFIRMED' AND goal.lifecycle_status='ACTIVE'
     AND goal.review_state='CURRENT'
     AND responsibility.item->>'personId'=actor::text
     AND responsibility.item->>'responsibility'=task_action
     AND reference.item->>'type'='ASSERTION'
     AND app.goal_self_responsibility_valid(goal.id,(reference.item->>'id')::uuid,actor,task_action)
   LIMIT 1 FOR SHARE OF goal;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PLAN_TASK_RESPONSIBILITY_NOT_AUTHORIZED' USING ERRCODE = '23514';
  END IF;
END
$function$;

-- The installed 039 Goal guard resolves public enum/table names. Give it a
-- stable search path when invoked by the private withdrawal owner.
ALTER FUNCTION public.goals_update_guard() SET search_path = pg_catalog, public, pg_temp;

-- Participation exit invalidates only a current Goal bound to an exact
-- protected assertion from this participation, never ordinary replies.
CREATE FUNCTION app.invalidate_withdrawn_goal_responsibilities() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  guard_pid integer := pg_backend_pid();
  guard_xid xid8 := pg_current_xact_id();
  affected_goal record;
  source_id uuid;
  matched_source uuid;
  dependency jsonb;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.goals g
    CROSS JOIN LATERAL jsonb_array_elements(g.participant_responsibilities) r
    WHERE g.family_id=NEW.family_id AND g.case_id=NEW.case_id
      AND g.lifecycle_status='ACTIVE' AND g.review_state='CURRENT'
      AND r->>'personId'=NEW.person_id::text
  ) THEN RETURN NEW; END IF;

  IF session_user <> 'xiaoshuyin_app'
     OR public.app_current_purpose() IS DISTINCT FROM 'PARTICIPATION'
     OR public.app_family_id() IS DISTINCT FROM NEW.family_id
     OR public.app_person_id() IS DISTINCT FROM NEW.person_id
     OR NOT EXISTS (
       SELECT 1 FROM public.persons p
       JOIN public.family_members m ON m.person_id=p.id AND m.family_id=NEW.family_id
       JOIN public.accounts a ON a.id=p.account_id AND a.status='ACTIVE'
       WHERE p.id=NEW.person_id AND p.account_id=public.app_account_id()
     ) THEN
    RAISE EXCEPTION 'GOAL_RESPONSIBILITY_NOT_FOUND' USING ERRCODE='42501';
  END IF;

  -- The authorized WITHDRAW command already takes this exact Family lock
  -- before locking participation. Never wait in reverse order from a trigger.
  PERFORM 1 FROM public.families f WHERE f.id=NEW.family_id FOR UPDATE NOWAIT;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_RESPONSIBILITY_NOT_FOUND' USING ERRCODE='42501';
  END IF;

  FOR affected_goal IN
    SELECT g.id,g.goal_id,g.version,g.participant_responsibilities,g.dependency_refs
    FROM public.goals g WHERE g.family_id=NEW.family_id AND g.case_id=NEW.case_id
      AND g.lifecycle_status='ACTIVE' AND g.review_state='CURRENT'
    ORDER BY g.id FOR UPDATE
  LOOP
    matched_source := NULL;
    FOR source_id IN
      SELECT DISTINCT (ref->>'id')::uuid AS id
      FROM jsonb_array_elements(affected_goal.participant_responsibilities) r
      CROSS JOIN LATERAL jsonb_array_elements(r->'evidenceRefs') ref
      WHERE r->>'personId'=NEW.person_id::text AND ref->>'type'='ASSERTION'
        AND coalesce(ref->>'id','') ~*
          '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND affected_goal.dependency_refs @>
          jsonb_build_array(jsonb_build_object('type','EVIDENCE','evidence',ref))
      ORDER BY id
    LOOP
      INSERT INTO app.goal_responsibility_access VALUES
        (guard_pid,guard_xid,source_id,'READ_ORIGIN',NEW.family_id,NEW.case_id,NEW.id,NEW.person_id);
      SELECT a.id INTO matched_source FROM public.assertions a
      WHERE a.id=source_id AND a.responsibility_event='CONFIRMED'
        AND a.responsibility_participation_id=NEW.id
        AND a.family_id=NEW.family_id AND a.case_id=NEW.case_id
        AND a.source_person_id=NEW.person_id AND a.subject_person_id=NEW.person_id;
      DELETE FROM app.goal_responsibility_access g WHERE g.backend_pid=guard_pid
        AND g.transaction_id=guard_xid AND g.original_assertion_id=source_id AND g.access_mode='READ_ORIGIN';
      IF matched_source IS NOT NULL THEN EXIT; END IF;
    END LOOP;
    IF matched_source IS NULL THEN CONTINUE; END IF;

    dependency := jsonb_build_object('type','EVIDENCE',
      'evidence',jsonb_build_object('type','ASSERTION','id',matched_source));
    -- Reuse 039's private review-state authority, but touch only the exact
    -- matched Goal. The generic 040 fan-out could also mark phone contracts.
    INSERT INTO app.dependency_review_propagation_authority(backend_pid,transaction_id)
      VALUES (guard_pid,guard_xid);
    UPDATE public.goals SET review_state='NEEDS_REVIEW', updated_at=now()
      WHERE id=affected_goal.id;
    DELETE FROM app.dependency_review_propagation_authority
      WHERE backend_pid=guard_pid AND transaction_id=guard_xid;
    INSERT INTO public.business_audit_events(
      family_id,actor_account_id,event_type,resource_type,resource_id,metadata
    ) VALUES (
      NEW.family_id,public.app_account_id(),'GOAL_REVIEW_STATE_CHANGED','GOAL',affected_goal.goal_id,
      jsonb_build_object('goalId',affected_goal.goal_id,'goalVersion',affected_goal.version,'caseId',NEW.case_id,
        'fromReviewState','CURRENT','toReviewState','NEEDS_REVIEW',
        'reason','DEPENDENCY_INVALIDATED','dependency',dependency)
    );
  END LOOP;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION app.invalidate_withdrawn_goal_responsibilities() FROM PUBLIC, xiaoshuyin_app;
CREATE TRIGGER goal_responsibility_participation_withdrawal
  AFTER UPDATE OF state ON public.case_participants FOR EACH ROW
  WHEN (OLD.state='ACTIVE' AND NEW.state='WITHDRAWN')
  EXECUTE FUNCTION app.invalidate_withdrawn_goal_responsibilities();
