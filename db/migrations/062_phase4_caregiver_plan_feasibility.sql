-- Per-version operational fields live beside the immutable 045/056 snapshot.
-- Extending the snapshot row itself would change both existing insert hash schemes.
CREATE TABLE app.caregiver_plan_version_validation (
  plan_version_id uuid PRIMARY KEY,
  case_id uuid NOT NULL,
  family_id uuid NOT NULL,
  owner_person_id uuid NOT NULL,
  validation_id uuid NOT NULL UNIQUE,
  validation_result jsonb NOT NULL CHECK (
    jsonb_typeof(validation_result) = 'object'
    AND (validation_result->>'outcome' IN ('READY_TO_CONFIRM','NEEDS_ADJUSTMENT','UNVERIFIED')) IS TRUE
  ),
  validation_basis jsonb NOT NULL CHECK (jsonb_typeof(validation_basis) = 'object'),
  parent_confirmation jsonb CHECK (jsonb_typeof(parent_confirmation) = 'object'),
  FOREIGN KEY (plan_version_id,case_id,family_id,owner_person_id)
    REFERENCES public.plan_versions (id,case_id,family_id,owner_person_id) ON DELETE RESTRICT
);
ALTER TABLE app.caregiver_plan_version_validation ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.caregiver_plan_version_validation FORCE ROW LEVEL SECURITY;
CREATE POLICY caregiver_plan_validation_owner ON app.caregiver_plan_version_validation
  TO xiaoshuyin_migrator USING (true) WITH CHECK (true);
REVOKE ALL ON app.caregiver_plan_version_validation FROM PUBLIC, xiaoshuyin_app;

ALTER TABLE public.plan_versions
  DROP CONSTRAINT plan_versions_status_check,
  DROP CONSTRAINT plan_versions_review_state_check,
  ADD CONSTRAINT plan_versions_lifecycle CHECK (status IN ('DRAFT','PENDING_CONFIRMATION','ACTIVE','SUPERSEDED','PAUSED')),
  ADD CONSTRAINT plan_versions_reuse_validity CHECK (review_state IN ('CURRENT','NEEDS_REVIEW'));

ALTER TABLE public.intervention_instances
  DROP CONSTRAINT intervention_instances_review_state_check,
  ADD CONSTRAINT intervention_instances_reuse_validity CHECK (review_state IN ('CURRENT','NEEDS_REVIEW'));

CREATE FUNCTION app.guard_caregiver_intervention_review_state() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
  IF TG_OP='INSERT' AND NEW.review_state='NEEDS_REVIEW' THEN
    RETURN NEW;
  END IF;
  IF TG_OP<>'UPDATE' OR current_user<>'xiaoshuyin_migrator' OR
     to_jsonb(OLD) - 'review_state' IS DISTINCT FROM to_jsonb(NEW) - 'review_state' THEN
    RAISE EXCEPTION 'CAREGIVER_DRAFT_HISTORY_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  IF NEW.review_state='NEEDS_REVIEW' OR EXISTS (
      SELECT 1 FROM public.plan_versions p
      JOIN app.caregiver_plan_version_validation v ON v.plan_version_id=p.id
      WHERE p.intervention_instance_id=OLD.id AND p.case_id=OLD.case_id AND p.family_id=OLD.family_id
        AND p.owner_person_id=OLD.owner_person_id AND p.goal_id=OLD.goal_id AND p.goal_version=OLD.goal_version
        AND p.problem_formulation_id=OLD.problem_formulation_id
        AND p.problem_formulation_version=OLD.problem_formulation_version AND p.plan_format='ACTION_PLAN'
        AND p.status='PENDING_CONFIRMATION' AND p.review_state='CURRENT'
        AND v.validation_result->>'outcome'='READY_TO_CONFIRM'
        AND v.parent_confirmation->>'actorPersonId'=OLD.owner_person_id::text
  ) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'CAREGIVER_INTERVENTION_REVIEW_NOT_RECONCILED' USING ERRCODE='23514';
END
$function$;
REVOKE ALL ON FUNCTION app.guard_caregiver_intervention_review_state() FROM PUBLIC;
DROP TRIGGER immutable_intervention_instances ON public.intervention_instances;
CREATE TRIGGER immutable_intervention_instances
  BEFORE INSERT OR UPDATE OR DELETE ON public.intervention_instances
  FOR EACH ROW EXECUTE FUNCTION app.guard_caregiver_intervention_review_state();

CREATE UNIQUE INDEX one_active_plan_version_per_case
  ON public.plan_versions (case_id) WHERE status='ACTIVE';

CREATE FUNCTION app.guard_caregiver_case_execution_entry() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
  IF current_user='xiaoshuyin_app' AND OLD.phase='PLANNING' AND NEW.phase='EXECUTION' THEN
    RAISE EXCEPTION 'PLAN_EXECUTION_REQUIRES_FORMAL_CONFIRMATION' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION app.guard_caregiver_case_execution_entry() FROM PUBLIC;
CREATE TRIGGER cases_caregiver_execution_entry_guard
  BEFORE UPDATE OF phase ON public.cases
  FOR EACH ROW EXECUTE FUNCTION app.guard_caregiver_case_execution_entry();

CREATE FUNCTION app.guard_caregiver_plan_lifecycle() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.status <> 'DRAFT' OR NEW.review_state <> 'NEEDS_REVIEW' THEN
      RAISE EXCEPTION 'PLAN_VERSION_MUST_START_AS_DRAFT' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='DELETE' OR current_user <> 'xiaoshuyin_migrator' THEN
    RAISE EXCEPTION 'CAREGIVER_DRAFT_HISTORY_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  IF to_jsonb(OLD) - ARRAY['status','review_state','predecessor_version'] IS DISTINCT FROM
     to_jsonb(NEW) - ARRAY['status','review_state','predecessor_version'] THEN
    RAISE EXCEPTION 'CAREGIVER_DRAFT_HISTORY_IMMUTABLE' USING ERRCODE='23514';
  END IF;

  IF OLD.status=NEW.status AND NEW.review_state='NEEDS_REVIEW' THEN
    RETURN NEW;
  END IF;
  IF OLD.status='ACTIVE' AND NEW.status='SUPERSEDED' AND NEW.review_state=OLD.review_state
     AND OLD.intervention_instance_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.plan_versions p JOIN app.caregiver_plan_version_validation v ON v.plan_version_id=p.id
        WHERE p.case_id=OLD.case_id AND p.family_id=OLD.family_id AND p.owner_person_id=OLD.owner_person_id
          AND p.version>OLD.version AND p.status='PENDING_CONFIRMATION' AND p.review_state='CURRENT'
          AND p.plan_format='ACTION_PLAN' AND p.intervention_instance_id IS NOT NULL
          AND v.parent_confirmation->>'actorPersonId'=OLD.owner_person_id::text
  ) THEN
    RETURN NEW;
  END IF;
  IF OLD.intervention_instance_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM app.caregiver_plan_version_validation v
     WHERE v.plan_version_id=OLD.id AND v.owner_person_id=OLD.owner_person_id
       AND (
         (OLD.status IN ('DRAFT','PENDING_CONFIRMATION') AND NEW.status='PENDING_CONFIRMATION'
          AND NEW.review_state='CURRENT' AND v.validation_result->>'outcome'='READY_TO_CONFIRM'
          AND v.parent_confirmation IS NULL)
         OR (OLD.status IN ('DRAFT','PENDING_CONFIRMATION') AND NEW.status='DRAFT'
          AND NEW.review_state='NEEDS_REVIEW' AND v.validation_result->>'outcome'<>'READY_TO_CONFIRM'
          AND v.parent_confirmation IS NULL)
         OR (OLD.status='PENDING_CONFIRMATION' AND OLD.review_state='CURRENT' AND NEW.status='ACTIVE'
          AND NEW.review_state='CURRENT' AND v.validation_result->>'outcome'='READY_TO_CONFIRM'
          AND v.parent_confirmation->>'actorPersonId'=OLD.owner_person_id::text)
       )
  ) THEN
    RAISE EXCEPTION 'CAREGIVER_PLAN_TRANSITION_NOT_PERMITTED' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION app.guard_caregiver_plan_lifecycle() FROM PUBLIC;
DROP TRIGGER immutable_plan_versions ON public.plan_versions;
CREATE TRIGGER immutable_plan_versions
  BEFORE INSERT OR UPDATE OR DELETE ON public.plan_versions
  FOR EACH ROW EXECUTE FUNCTION app.guard_caregiver_plan_lifecycle();

-- An exact owner-scoped read gives no app-role access to execution tables.
CREATE FUNCTION app.read_caregiver_plan_validation(p_plan_id uuid)
RETURNS TABLE (validation_id uuid, validation_result jsonb, validation_basis jsonb,
  parent_confirmation jsonb, followup jsonb)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT v.validation_id,v.validation_result,v.validation_basis,v.parent_confirmation,
         CASE WHEN s.id IS NOT NULL THEN jsonb_build_object(
           'id',s.id,'planVersionId',s.plan_version_id,'revision',s.schedule_revision,
           'reviewAt',to_char(s.due_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
           'trackingMode',s.tracking_mode) END
    FROM app.caregiver_plan_version_validation v
    JOIN public.plan_versions p ON p.id=v.plan_version_id
    LEFT JOIN public.case_followup_schedules s ON s.plan_version_id=p.id AND s.status='SCHEDULED'
   WHERE p.id=p_plan_id AND app.caregiver_draft_reader(p.family_id,p.owner_person_id)
$function$;
REVOKE ALL ON FUNCTION app.read_caregiver_plan_validation(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_caregiver_plan_validation(uuid) TO xiaoshuyin_app;

-- Extend existing finite command and audit vocabularies without replacing them.
DO $vocab$
DECLARE
  target record;
  prior text;
BEGIN
  FOR target IN SELECT * FROM (VALUES
    ('idempotency_keys','idempotency_keys_command_type_check',
      'command_type IN (''CASE_PLAN_FEASIBILITY'',''CASE_CONFIRM_PLAN'')'),
    ('case_events','case_events_event_type_check','event_type = ''CAREGIVER_PLAN_ACTIVATED'''),
    ('case_events','case_events_metadata_shape_check',
      'event_type = ''CAREGIVER_PLAN_ACTIVATED'' AND jsonb_typeof(metadata) = ''object''
       AND metadata ?& ARRAY[''caseId'',''planVersionId'',''version'',''contentHash'',''validationId'',''supersededPlanVersionId'']
       AND metadata - ARRAY[''caseId'',''planVersionId'',''version'',''contentHash'',''validationId'',''supersededPlanVersionId'']
         = ''{}''::jsonb'),
    ('business_audit_events','business_audit_events_event_type_check',
      'event_type IN (''CAREGIVER_PLAN_FEASIBILITY_RECORDED'',''CAREGIVER_PLAN_ACTIVATED'')')
  ) AS vocab(table_name,constraint_name,extension) LOOP
    SELECT pg_get_expr(c.conbin,c.conrelid) INTO STRICT prior FROM pg_constraint c
     WHERE c.conrelid=format('public.%I',target.table_name)::regclass
       AND c.conname=target.constraint_name AND c.contype='c';
    EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I',target.table_name,target.constraint_name);
    EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I CHECK ((%s) OR (%s))',
      target.table_name,target.constraint_name,prior,target.extension);
  END LOOP;
END
$vocab$;

-- Only this independently domain-separated trusted operation may materialize
-- execution. This verifier does not dispatch to or widen 057's INSERT verifier.
CREATE FUNCTION app.commit_caregiver_plan_validation(p_key_id text,p_payload text,p_mac bytea)
RETURNS TABLE (schedule_id uuid,schedule_revision integer,due_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  protocol constant text := 'xiaoshuyin.phase4.caregiver-plan.validation.v1';
  signing_key bytea;
  scoped_key bytea;
  key_cutoff timestamptz;
  crypto_schema name;
  expected_mac bytea;
  difference integer := 0;
  envelope jsonb;
  operation text;
  accountability record;
  current_case public.cases%ROWTYPE;
  plan public.plan_versions%ROWTYPE;
  previous_active public.plan_versions%ROWTYPE;
  validation app.caregiver_plan_version_validation%ROWTYPE;
  now_at timestamptz;
  issued_at timestamptz;
  expires_at timestamptz;
  session_deadline timestamptz;
  release_deadline timestamptz;
  result jsonb;
  proof_basis jsonb;
  resulting_status text;
  resulting_review_state text;
  audit_metadata jsonb;
  event_name text;
BEGIN
  IF session_user <> 'xiaoshuyin_app' OR p_key_id IS NULL OR p_key_id !~ '^[a-zA-Z0-9_-]{1,64}$'
     OR p_payload IS NULL OR octet_length(convert_to(p_payload,'UTF8')) > 1048576
     OR octet_length(p_mac) IS DISTINCT FROM 32 THEN
    RAISE EXCEPTION 'CAREGIVER_PLAN_TRUSTED_COMMIT_REQUIRED' USING ERRCODE='42501';
  END IF;
  SELECT secret,accept_until INTO signing_key,key_cutoff
    FROM app.caregiver_draft_commit_keys WHERE key_id=p_key_id FOR SHARE;
  SELECT n.nspname INTO crypto_schema FROM pg_extension e
    JOIN pg_namespace n ON n.oid=e.extnamespace
   WHERE e.extname='pgcrypto' AND NOT has_schema_privilege(session_user,n.oid,'CREATE');
  IF signing_key IS NULL OR key_cutoff <= clock_timestamp() OR crypto_schema IS NULL THEN
    RAISE EXCEPTION 'CAREGIVER_PLAN_TRUSTED_COMMIT_REQUIRED' USING ERRCODE='42501';
  END IF;
  EXECUTE format('SELECT %I.hmac($1,$2,$3)',crypto_schema)
    INTO scoped_key USING convert_to(protocol || ':signing-key','UTF8'),signing_key,'sha256'::text;
  EXECUTE format('SELECT %I.hmac($1,$2,$3)',crypto_schema)
    INTO expected_mac USING convert_to(protocol || ':' || p_key_id || ':' || p_payload,'UTF8'),scoped_key,'sha256'::text;
  FOR byte_index IN 0..31 LOOP
    difference := difference | (get_byte(expected_mac,byte_index) # get_byte(p_mac,byte_index));
  END LOOP;
  IF difference IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'CAREGIVER_PLAN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
  END IF;

  envelope := p_payload::jsonb;
  operation := envelope->>'operation';
  session_deadline := (envelope->>'sessionExpiresAt')::timestamptz;
  release_deadline := (envelope->>'releaseExpiresAt')::timestamptz;
  issued_at := (envelope->>'issuedAt')::timestamptz;
  expires_at := (envelope->>'expiresAt')::timestamptz;
  now_at := clock_timestamp();
  IF envelope->>'protocol' IS DISTINCT FROM protocol
     OR (operation IN ('CASE_PLAN_FEASIBILITY','CASE_CONFIRM_PLAN')) IS NOT TRUE
     OR current_setting('transaction_isolation') <> 'read committed'
     OR envelope->>'transactionId' IS DISTINCT FROM pg_current_xact_id()::text
     OR envelope->>'accountId' IS DISTINCT FROM public.app_account_id()::text
     OR envelope->>'personId' IS DISTINCT FROM public.app_person_id()::text
     OR envelope->>'familyId' IS DISTINCT FROM public.app_family_id()::text
     OR public.app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT'
     OR (isfinite(session_deadline) AND isfinite(issued_at) AND isfinite(expires_at)
         AND issued_at <= now_at AND issued_at < expires_at AND expires_at <= session_deadline
         AND expires_at-issued_at <= interval '30 seconds'
         AND (release_deadline IS NULL OR (isfinite(release_deadline) AND expires_at <= release_deadline))
         AND (key_cutoff IS NULL OR expires_at <= key_cutoff)) IS NOT TRUE THEN
    RAISE EXCEPTION 'CAREGIVER_PLAN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
  END IF;
  IF session_deadline <= now_at THEN
    RAISE EXCEPTION 'CAREGIVER_PLAN_SESSION_EXPIRED' USING ERRCODE='P4D01';
  END IF;
  IF expires_at <= now_at THEN
    RAISE EXCEPTION 'CAREGIVER_PLAN_AUTHORITY_EXPIRED' USING ERRCODE='P4D02';
  END IF;

  SELECT a.status,a.session_epoch,p.id AS person_id INTO accountability
    FROM public.accounts a JOIN public.persons p ON p.account_id=a.id
   WHERE a.id=public.app_account_id() AND p.id=public.app_person_id()
     FOR SHARE OF a,p;
  IF NOT FOUND OR accountability.status <> 'ACTIVE'
     OR accountability.session_epoch IS DISTINCT FROM (envelope->>'sessionEpoch')::integer THEN
    RAISE EXCEPTION 'CAREGIVER_PLAN_SESSION_EXPIRED' USING ERRCODE='P4D01';
  END IF;
  SELECT c.* INTO current_case FROM public.cases c
   WHERE c.id=(envelope->>'caseId')::uuid AND c.family_id=public.app_family_id()
      FOR UPDATE;
  SELECT p.* INTO plan FROM public.plan_versions p
   WHERE p.id=(envelope->>'planId')::uuid AND p.case_id=current_case.id
     AND p.family_id=current_case.family_id AND p.owner_person_id=accountability.person_id
      FOR UPDATE;
  IF NOT FOUND OR current_case.status <> 'OPEN' OR current_case.phase <> 'PLANNING'
     OR NOT current_case.is_primary
     OR current_case.version IS DISTINCT FROM (envelope->>'caseVersion')::integer
     OR plan.version IS DISTINCT FROM (envelope->>'version')::integer
     OR plan.content_hash IS DISTINCT FROM envelope->>'contentHash'
     OR plan.plan_format <> 'ACTION_PLAN' OR plan.intervention_instance_id IS NULL
     OR plan.review_at <= now_at OR plan.status NOT IN ('DRAFT','PENDING_CONFIRMATION')
     OR (plan.status='PENDING_CONFIRMATION' AND plan.review_state<>'CURRENT')
     OR EXISTS (SELECT 1 FROM public.plan_versions p WHERE p.case_id=plan.case_id AND p.version>plan.version)
     OR NOT app.caregiver_draft_reader(plan.family_id,plan.owner_person_id)
     OR NOT EXISTS (
       SELECT 1 FROM public.goals g WHERE g.goal_id=plan.goal_id AND g.version=plan.goal_version
         AND g.case_id=plan.case_id AND g.family_id=plan.family_id AND g.lifecycle_status='ACTIVE'
         AND g.confirmation_state='CONFIRMED' AND g.review_state='CURRENT'
     )
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(plan.tasks) AS task
        WHERE task->>'ownerPersonId' IS DISTINCT FROM plan.owner_person_id::text
           OR task->'requiredCollaboratorPersonIds' IS DISTINCT FROM '[]'::jsonb
     ) THEN
    RAISE EXCEPTION 'CAREGIVER_PLAN_BASIS_CHANGED' USING ERRCODE='P4D02';
  END IF;

  proof_basis := envelope->'basis';
  IF jsonb_typeof(proof_basis) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'CAREGIVER_PLAN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
  END IF;

  IF operation='CASE_PLAN_FEASIBILITY' THEN
    event_name := 'CAREGIVER_PLAN_FEASIBILITY_RECORDED';
    result := envelope->'result';
    IF (result->>'outcome' IN ('READY_TO_CONFIRM','NEEDS_ADJUSTMENT','UNVERIFIED')) IS NOT TRUE
       OR result->>'contentHash' IS DISTINCT FROM plan.content_hash
       OR (result->>'version')::integer IS DISTINCT FROM plan.version
       OR (result->>'checkedAt')::timestamptz IS DISTINCT FROM issued_at
       OR (result->>'outcome'='READY_TO_CONFIRM' AND
           (result->>'answer' IS DISTINCT FROM 'CAN_EXECUTE' OR result->'reasonCodes' IS DISTINCT FROM '[]'::jsonb)) THEN
      RAISE EXCEPTION 'CAREGIVER_PLAN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
    END IF;
    INSERT INTO app.caregiver_plan_version_validation
      (plan_version_id,case_id,family_id,owner_person_id,validation_id,validation_result,validation_basis)
    VALUES (plan.id,plan.case_id,plan.family_id,plan.owner_person_id,(envelope->>'validationId')::uuid,result,proof_basis)
    ON CONFLICT (plan_version_id) DO UPDATE
      SET validation_id=EXCLUDED.validation_id,validation_result=EXCLUDED.validation_result,validation_basis=EXCLUDED.validation_basis
      WHERE caregiver_plan_version_validation.parent_confirmation IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'CAREGIVER_PLAN_BASIS_CHANGED' USING ERRCODE='P4D02';
    END IF;
    resulting_status := CASE WHEN result->>'outcome'='READY_TO_CONFIRM' THEN 'PENDING_CONFIRMATION' ELSE 'DRAFT' END;
    resulting_review_state := CASE WHEN resulting_status='PENDING_CONFIRMATION' THEN 'CURRENT' ELSE 'NEEDS_REVIEW' END;
  ELSE
    event_name := 'CAREGIVER_PLAN_ACTIVATED';
    SELECT v.* INTO validation FROM app.caregiver_plan_version_validation v
      WHERE v.plan_version_id=plan.id FOR UPDATE;
    IF NOT FOUND OR plan.status <> 'PENDING_CONFIRMATION' OR plan.review_state <> 'CURRENT'
       OR validation.validation_id IS DISTINCT FROM (envelope->>'validationId')::uuid
       OR validation.validation_result->>'outcome' IS DISTINCT FROM 'READY_TO_CONFIRM'
       OR validation.validation_result->>'answer' IS DISTINCT FROM 'CAN_EXECUTE'
       OR validation.validation_basis IS DISTINCT FROM proof_basis OR validation.parent_confirmation IS NOT NULL THEN
      RAISE EXCEPTION 'CAREGIVER_PLAN_BASIS_CHANGED' USING ERRCODE='P4D02';
    END IF;

    SELECT p.* INTO previous_active FROM public.plan_versions p
      WHERE p.case_id=plan.case_id AND p.status='ACTIVE' FOR UPDATE;
    IF FOUND AND (
       previous_active.family_id<>plan.family_id OR previous_active.owner_person_id<>plan.owner_person_id
       OR previous_active.version>=plan.version OR previous_active.plan_format<>'ACTION_PLAN'
       OR previous_active.intervention_instance_id IS NULL
       OR NOT EXISTS (
         SELECT 1 FROM app.caregiver_plan_version_validation v WHERE v.plan_version_id=previous_active.id
           AND v.parent_confirmation->>'actorPersonId'=plan.owner_person_id::text
       )
    ) THEN
      RAISE EXCEPTION 'CAREGIVER_PLAN_REPLACEMENT_SCOPE_INVALID' USING ERRCODE='P4D02';
    END IF;

    UPDATE app.caregiver_plan_version_validation v
       SET parent_confirmation=jsonb_build_object('actorPersonId',plan.owner_person_id,'confirmedAt',envelope->'issuedAt')
     WHERE v.plan_version_id=plan.id;
    UPDATE public.intervention_instances AS selected SET review_state='CURRENT'
     WHERE selected.id=plan.intervention_instance_id AND selected.case_id=plan.case_id
       AND selected.family_id=plan.family_id AND selected.owner_person_id=plan.owner_person_id
       AND selected.goal_id=plan.goal_id AND selected.goal_version=plan.goal_version
       AND selected.problem_formulation_id=plan.problem_formulation_id
       AND selected.problem_formulation_version=plan.problem_formulation_version
       AND selected.scene_id='DIGITAL_USE' AND selected.stream_code='FAMILY_ALLIANCE';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'CAREGIVER_INTERVENTION_REVIEW_NOT_RECONCILED' USING ERRCODE='P4D02';
    END IF;
    IF previous_active.id IS NOT NULL THEN
      UPDATE public.plan_versions SET status='SUPERSEDED'
       WHERE id=previous_active.id AND case_id=plan.case_id AND family_id=plan.family_id;
      UPDATE public.case_followup_schedules SET status='CANCELLED',cancelled_at=clock_timestamp()
       WHERE plan_version_id=previous_active.id AND case_id=plan.case_id AND family_id=plan.family_id
         AND status='SCHEDULED';
    END IF;
    UPDATE public.cases SET phase='EXECUTION',version=version+1,updated_at=clock_timestamp()
     WHERE id=plan.case_id AND family_id=plan.family_id;
    resulting_status := 'ACTIVE';
    resulting_review_state := 'CURRENT';
  END IF;

  UPDATE public.plan_versions SET status=resulting_status,review_state=resulting_review_state
   WHERE id=plan.id AND case_id=plan.case_id AND family_id=plan.family_id;

  audit_metadata := jsonb_build_object('caseId',plan.case_id,'planVersionId',plan.id,
    'version',plan.version,'contentHash',plan.content_hash,'validationId',envelope->'validationId');
  IF operation='CASE_CONFIRM_PLAN' THEN
    audit_metadata := audit_metadata || jsonb_build_object('supersededPlanVersionId',previous_active.id);
    INSERT INTO public.tasks (plan_version_id,case_id,family_id,owner_person_id,position,
        action,trigger_or_cadence,required_collaborators,observation_method,support_or_barrier_plan,dependency_refs)
    SELECT plan.id,plan.case_id,plan.family_id,plan.owner_person_id,entry.position,
       entry.task->>'action',entry.task->>'triggerOrCadence',entry.task->'requiredCollaboratorPersonIds',
       entry.task->>'observationMethod',entry.task->>'supportOrBarrierPlan',plan.dependency_refs
      FROM jsonb_array_elements(plan.tasks) WITH ORDINALITY AS entry(task,position);

    INSERT INTO public.case_followup_schedules AS schedule
      (case_id,family_id,plan_version_id,owner_person_id,schedule_revision,node_type,due_at,timezone,
       tracking_mode,status,created_reason)
    VALUES (plan.case_id,plan.family_id,plan.id,plan.owner_person_id,1,'REVIEW',plan.review_at,'UTC',
      'USER_INITIATED_RETURN','SCHEDULED','CAREGIVER_PLAN_ACTIVATED')
    RETURNING schedule.id,schedule.schedule_revision,schedule.due_at
      INTO schedule_id,schedule_revision,due_at;

    INSERT INTO public.case_events (family_id,case_id,actor_account_id,event_type,metadata)
    VALUES (plan.family_id,plan.case_id,public.app_account_id(),event_name,audit_metadata);
  ELSE
    audit_metadata := audit_metadata || jsonb_build_object('outcome',result->'outcome','reasonCodes',result->'reasonCodes');
  END IF;
  INSERT INTO public.business_audit_events (family_id,actor_account_id,event_type,resource_type,resource_id,metadata)
  VALUES (plan.family_id,public.app_account_id(),event_name,'CASE',plan.case_id,audit_metadata);
  now_at := clock_timestamp();
  IF session_deadline <= now_at THEN
    RAISE EXCEPTION 'CAREGIVER_PLAN_SESSION_EXPIRED' USING ERRCODE='P4D01';
  END IF;
  IF expires_at <= now_at OR key_cutoff <= now_at THEN
    RAISE EXCEPTION 'CAREGIVER_PLAN_AUTHORITY_EXPIRED' USING ERRCODE='P4D02';
  END IF;
  RETURN NEXT;
END
$function$;
REVOKE ALL ON FUNCTION app.commit_caregiver_plan_validation(text,text,bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.commit_caregiver_plan_validation(text,text,bytea) TO xiaoshuyin_app;


-- Pair the protected activation with exactly its own queue write, even if a
-- future caller forgets to use the producer or accidentally changes connections.
CREATE FUNCTION app.require_caregiver_activation_job() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.case_followup_schedules s
    JOIN pgboss.job j ON j.name='caregiver-followup' AND j.state='created'
      AND j.singleton_key=(s.id::text || ':' || s.schedule_revision::text)
      AND j.data=jsonb_build_object('scheduleId',s.id,'scheduleRevision',s.schedule_revision)
      AND j.start_after=s.due_at AND j.xmin=pg_current_xact_id()::xid
    WHERE s.plan_version_id=NEW.plan_version_id AND s.case_id=NEW.case_id
      AND s.family_id=NEW.family_id AND s.schedule_revision=1 AND s.status='SCHEDULED'
  ) THEN
    RAISE EXCEPTION 'CAREGIVER_ACTIVATION_JOB_REQUIRED' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END
$function$;
REVOKE ALL ON FUNCTION app.require_caregiver_activation_job() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER caregiver_plan_activation_requires_job
  AFTER UPDATE ON app.caregiver_plan_version_validation DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD.parent_confirmation IS NULL AND NEW.parent_confirmation IS NOT NULL)
  EXECUTE FUNCTION app.require_caregiver_activation_job();
