-- The voluntary decision reuses existing scoped Review facts and transaction proofs.
-- Do not rewrite any prior migration or disclose these compact decisions in old Review views.
DO $vocabulary$
DECLARE target record; prior text;
BEGIN
  FOR target IN SELECT * FROM (VALUES
    ('idempotency_keys','idempotency_keys_command_type_check','command_type IN (''CASE_PAUSE_PLAN'',''CASE_RESUME_PLAN'')'),
    ('business_audit_events','business_audit_events_event_type_check','event_type IN (''CAREGIVER_PLAN_PAUSED'',''CAREGIVER_PLAN_RESUMED'')'),
    ('case_followup_schedules','caregiver_followup_review_binding',
      'review_id IS NOT NULL AND review_version=2 AND created_reason=''CAREGIVER_PLAN_RESUMED''')
  ) AS additions(table_name,constraint_name,extension) LOOP
    SELECT pg_get_expr(c.conbin,c.conrelid) INTO STRICT prior FROM pg_constraint c
    WHERE c.conrelid=format('public.%I',target.table_name)::regclass AND c.conname=target.constraint_name;
    IF target.table_name='case_followup_schedules' THEN
      prior := format('(%s) AND created_reason<>''CAREGIVER_PLAN_RESUMED''',prior);
    END IF;
    EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I',target.table_name,target.constraint_name);
    EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I CHECK ((%s) OR (%s))',
      target.table_name,target.constraint_name,prior,target.extension);
  END LOOP;
END $vocabulary$;

DO $proof_and_snapshot$
DECLARE prior text;
BEGIN
  SELECT pg_get_expr(conbin,conrelid) INTO STRICT prior FROM pg_constraint
  WHERE conrelid='app.caregiver_case_review_proofs'::regclass AND conname='caregiver_case_review_proof_operation';
  ALTER TABLE app.caregiver_case_review_proofs DROP CONSTRAINT caregiver_case_review_proof_operation;
  EXECUTE format($check$ALTER TABLE app.caregiver_case_review_proofs ADD CONSTRAINT caregiver_case_review_proof_operation CHECK (
    (%s) OR (old_phase='REVIEW' AND review_version=2 AND action='PAUSE'
      AND ((operation='CASE_PAUSE_PLAN' AND new_phase='REVIEW') OR (operation='CASE_RESUME_PLAN' AND new_phase='EXECUTION'))
      AND jsonb_typeof(decision)='object' AND key_id IS NOT NULL
      AND (effects IS NULL OR jsonb_typeof(effects)='array'))) $check$,prior);

  SELECT pg_get_expr(conbin,conrelid) INTO STRICT prior FROM pg_constraint
  WHERE conrelid='public.reviews'::regclass AND conname='reviews_completion_payload';
  ALTER TABLE public.reviews DROP CONSTRAINT reviews_completion_payload;
  EXECUTE format($check$ALTER TABLE public.reviews ADD CONSTRAINT reviews_completion_payload CHECK (
    (%s)
    OR (review_scope='CASE_OVERALL' AND version=2 AND case_overall_open_snapshot IS NULL
      AND next_action='PAUSE' AND outcome_candidate IS NULL AND completed_at IS NOT NULL
      AND jsonb_typeof(case_overall_completed_snapshot)='object'
      AND (case_overall_completed_snapshot = jsonb_build_object(
        'operation','PAUSE_PLAN','caseId',case_id,'caseVersion',case_overall_completed_snapshot->'caseVersion',
        'plan',jsonb_build_object('id',plan_version_id,'version',plan_version,'contentHash',plan_content_hash),
        'review',jsonb_build_object('id',review_id,'version',2),'review_scope','CASE_OVERALL',
        'actorPersonId',reviewer_source,'decidedAt',to_char(completed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'nextAction','PAUSE','basis','CAREGIVER_CHOICE','planStatus','PAUSED')) IS TRUE
      AND jsonb_typeof(case_overall_completed_snapshot->'caseVersion')='number')) $check$,prior);
END $proof_and_snapshot$;

CREATE UNIQUE INDEX caregiver_one_voluntary_pause_per_review
  ON app.caregiver_case_review_proofs(case_id,plan_version_id,review_id)
  WHERE operation='CASE_PAUSE_PLAN';
CREATE UNIQUE INDEX caregiver_one_voluntary_resume_per_review
  ON app.caregiver_case_review_proofs(case_id,plan_version_id,review_id)
  WHERE operation='CASE_RESUME_PLAN';

-- Fail the migration if an owning predecessor changes underneath these narrow extensions.
DO $extend_existing_guards$
DECLARE entry record; source text;
BEGIN
  FOR entry IN SELECT * FROM (VALUES
    ('app.lock_caregiver_protected_write_key(text,text,uuid,uuid,bytea)',
      $old$p_operation = 'CASE_COMPLETE_REVIEW' THEN 'REVIEW'$old$,
      $new$p_operation IN ('CASE_COMPLETE_REVIEW','CASE_PAUSE_PLAN','CASE_RESUME_PLAN') THEN 'REVIEW'$new$),
    ('app.lock_caregiver_protected_write_key(text,text,uuid,uuid,bytea)',
      $old$'CASE_RECORD_EXECUTION', 'CASE_COMPLETE_REVIEW'$old$,
      $new$'CASE_RECORD_EXECUTION', 'CASE_COMPLETE_REVIEW', 'CASE_PAUSE_PLAN', 'CASE_RESUME_PLAN'$new$),
    ('app.read_caregiver_case_reviews(text,text,bytea)',
      $old$request->>'view'='FULL_HISTORY' AND r.case_overall_completed_snapshot IS NOT NULL$old$,
      $new$request->>'view'='FULL_HISTORY' AND r.case_overall_completed_snapshot IS NOT NULL AND r.next_action IS DISTINCT FROM 'PAUSE'$new$),
    ('app.guard_review_history()',
      $old$p.operation='CASE_COMPLETE_REVIEW' AND p.review_id=OLD.review_id$old$,
      $new$p.operation IN ('CASE_COMPLETE_REVIEW','CASE_PAUSE_PLAN') AND p.review_id=OLD.review_id$new$),
    ('app.guard_case_review_edge()',
      $old$AND r.completed_at=p.issued_at AND encode$old$,
      $new$AND (r.completed_at=p.issued_at OR p.operation='CASE_RESUME_PLAN') AND encode$new$),
    ('app.guard_case_review_edge()',
      $old$AND p.operation='CASE_COMPLETE_REVIEW' AND p.history_settled$old$,
      $new$AND p.operation IN ('CASE_COMPLETE_REVIEW','CASE_RESUME_PLAN') AND p.history_settled$new$),
    ('app.guard_caregiver_plan_lifecycle()',
      $old$  IF OLD.status=NEW.status AND NEW.review_state='NEEDS_REVIEW' THEN$old$,
      $new$  IF NEW.review_state=OLD.review_state AND NEW.predecessor_version IS NOT DISTINCT FROM OLD.predecessor_version
    AND EXISTS (
      SELECT 1 FROM app.caregiver_case_review_proofs p
      WHERE p.transaction_id=pg_current_xact_id() AND p.plan_version_id=OLD.id AND p.plan_version=OLD.version
        AND p.plan_content_hash=OLD.content_hash AND p.case_id=OLD.case_id AND p.family_id=OLD.family_id
        AND p.person_id=OLD.owner_person_id AND p.person_id=public.app_person_id() AND p.account_id=public.app_account_id()
        AND p.history_settled AND NOT p.consumed AND p.effects IS NULL
        AND p.expires_at>clock_timestamp() AND p.session_expires_at>clock_timestamp()
        AND ((p.operation='CASE_PAUSE_PLAN' AND OLD.status='ACTIVE' AND NEW.status='PAUSED')
          OR (p.operation='CASE_RESUME_PLAN' AND OLD.status='PAUSED' AND NEW.status='ACTIVE' AND NEW.review_state='CURRENT'))
    ) THEN RETURN NEW; END IF;
  IF OLD.status=NEW.status AND NEW.review_state='NEEDS_REVIEW' THEN$new$),
    ('app.guard_caregiver_execution_insert()',
      $old$p.operation='CASE_COMPLETE_REVIEW' AND p.action='CONTINUE' AND p.history_settled$old$,
      $new$((p.operation='CASE_COMPLETE_REVIEW' AND p.action='CONTINUE' AND NEW.created_reason='CAREGIVER_REVIEW_CONTINUED')
        OR (p.operation='CASE_RESUME_PLAN' AND p.action='PAUSE' AND NEW.created_reason='CAREGIVER_PLAN_RESUMED')) AND p.history_settled$new$),
    ('app.guard_caregiver_execution_insert()',
      $old$((proof.decision->>'bindingCanonical')::jsonb)->'request'->'nextReview'$old$,
      $new$coalesce(((proof.decision->>'bindingCanonical')::jsonb)->'request'->'nextReview',proof.decision->'nextReview')$new$),
    ('app.guard_caregiver_execution_insert()',
      $old$OR NEW.created_reason<>'CAREGIVER_REVIEW_CONTINUED' OR NEW.status<>'SCHEDULED'$old$,
      $new$OR NEW.status<>'SCHEDULED'$new$),
    ('app.guard_caregiver_followup_safety()',
      $old$AND proof.operation='CASE_COMPLETE_REVIEW'
         AND proof.action='CONTINUE' AND proof.history_settled$old$,
      $new$AND ((proof.operation='CASE_COMPLETE_REVIEW' AND proof.action='CONTINUE' AND schedule.created_reason='CAREGIVER_REVIEW_CONTINUED')
           OR (proof.operation='CASE_RESUME_PLAN' AND proof.action='PAUSE' AND schedule.created_reason='CAREGIVER_PLAN_RESUMED'))
         AND proof.history_settled$new$)
  ) AS changes(signature,before,after) LOOP
    source := pg_get_functiondef(entry.signature::regprocedure);
    IF position(entry.before IN source)=0 OR (entry.signature<>'app.guard_caregiver_execution_insert()'
      AND length(source)-length(replace(source,entry.before,''))<>length(entry.before)) THEN
      RAISE EXCEPTION 'VOLUNTARY_PLAN_PREDECESSOR_MISMATCH: %',entry.signature;
    END IF;
    EXECUTE replace(source,entry.before,entry.after);
  END LOOP;
END $extend_existing_guards$;

CREATE FUNCTION app.read_caregiver_voluntary_decisions(p_key_id text,p_payload text,p_mac bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $read$
DECLARE envelope jsonb; request jsonb; history jsonb; pending jsonb;
BEGIN
  envelope:=app.verify_caregiver_case_review_envelope(p_key_id,p_payload,p_mac,'CASE_READ');
  request:=(envelope->>'requestCanonical')::jsonb;
  PERFORM 1 FROM public.plan_versions p WHERE p.id=(envelope->>'planVersionId')::uuid
    AND p.case_id=(envelope->>'caseId')::uuid AND p.family_id=public.app_family_id()
    AND p.owner_person_id=public.app_person_id() AND p.plan_format='ACTION_PLAN' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('pause',r.case_overall_completed_snapshot,'resume',resumed.decision->'receipt')
    ORDER BY r.completed_at,r.review_id),'[]') INTO history
  FROM public.reviews r JOIN app.caregiver_case_review_proofs paused
    ON paused.operation='CASE_PAUSE_PLAN' AND paused.history_settled AND paused.consumed AND paused.effects IS NOT NULL
    AND paused.family_id=r.family_id AND paused.case_id=r.case_id AND paused.plan_version_id=r.plan_version_id
    AND paused.review_id=r.review_id AND paused.person_id=r.reviewer_source
    AND paused.snapshot_digest=encode(sha256(convert_to(r.case_overall_completed_snapshot::text,'UTF8')),'hex')
  LEFT JOIN app.caregiver_case_review_proofs resumed ON resumed.operation='CASE_RESUME_PLAN' AND resumed.consumed
    AND resumed.history_settled AND resumed.effects IS NOT NULL
    AND resumed.case_id=r.case_id AND resumed.family_id=r.family_id AND resumed.plan_version_id=r.plan_version_id
    AND resumed.review_id=r.review_id AND resumed.person_id=r.reviewer_source AND resumed.snapshot_digest=paused.snapshot_digest
  WHERE r.case_id=(envelope->>'caseId')::uuid AND r.plan_version_id=(envelope->>'planVersionId')::uuid
    AND r.family_id=public.app_family_id() AND r.reviewer_source=public.app_person_id()
    AND r.review_scope='CASE_OVERALL' AND r.version=2 AND r.next_action='PAUSE'
    AND (NOT request ? 'review' OR r.review_id=(request->'review'->>'id')::uuid);
  SELECT r.case_overall_open_snapshot INTO pending FROM public.reviews r WHERE r.case_id=(envelope->>'caseId')::uuid
    AND r.plan_version_id=(envelope->>'planVersionId')::uuid AND r.family_id=public.app_family_id()
    AND r.reviewer_source=public.app_person_id() AND r.review_scope='CASE_OVERALL' AND r.version=1 AND r.completed_at IS NULL;
  IF (envelope->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_SESSION_EXPIRED' USING ERRCODE='P4R01'; END IF;
  IF (envelope->>'expiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_ENVELOPE_EXPIRED' USING ERRCODE='P4R09'; END IF;
  RETURN jsonb_build_object('history',history,'pending',pending);
END $read$;
REVOKE ALL ON FUNCTION app.read_caregiver_voluntary_decisions(text,text,bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_caregiver_voluntary_decisions(text,text,bytea) TO xiaoshuyin_app;

CREATE FUNCTION app.lock_caregiver_voluntary_decision(p_key_id text,p_payload text,p_mac bytea)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $prelock$
DECLARE envelope jsonb; requested jsonb; opened public.reviews%ROWTYPE; plan public.plan_versions%ROWTYPE; v integer;
BEGIN
  envelope:=app.verify_caregiver_case_review_envelope(p_key_id,p_payload,p_mac,'CASE_READ');
  requested:=((envelope->>'requestCanonical')::jsonb)->'review';
  v:=(requested->>'version')::integer;
  IF v IS NULL OR v NOT IN (1,2) THEN RAISE EXCEPTION 'VOLUNTARY_REVIEW_REVISION_REQUIRED' USING ERRCODE='42501'; END IF;
  SELECT r.* INTO opened FROM public.reviews r WHERE r.review_id=(requested->>'id')::uuid AND r.version=1
    AND r.case_id=(envelope->>'caseId')::uuid AND r.family_id=public.app_family_id() AND r.reviewer_source=public.app_person_id()
    AND r.review_scope='CASE_OVERALL' AND r.plan_version_id=(envelope->>'planVersionId')::uuid FOR UPDATE NOWAIT;
  IF NOT FOUND OR opened.case_overall_open_snapshot IS NULL THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  IF v=1 AND opened.completed_at IS NOT NULL THEN RAISE EXCEPTION 'REVIEW_ALREADY_COMPLETE' USING ERRCODE='P4R08'; END IF;
  IF v=2 THEN
    PERFORM 1 FROM public.reviews r WHERE r.review_id=opened.review_id AND r.version=2 AND r.case_id=opened.case_id
      AND r.family_id=opened.family_id AND r.plan_version_id=opened.plan_version_id AND r.reviewer_source=opened.reviewer_source
      AND r.next_action='PAUSE' AND r.completed_at=opened.completed_at FOR UPDATE NOWAIT;
    IF NOT FOUND THEN RAISE EXCEPTION 'VOLUNTARY_PAUSE_PROOF_REQUIRED' USING ERRCODE='P4R11'; END IF;
  END IF;
  PERFORM 1 FROM public.cases c WHERE c.id=opened.case_id AND c.family_id=opened.family_id
    AND c.phase='REVIEW' AND c.status='OPEN' AND c.is_primary AND c.version=(envelope->>'expectedCaseVersion')::integer;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_CASE_NOT_CURRENT' USING ERRCODE='P4R06'; END IF;
  SELECT p.* INTO plan FROM public.plan_versions p WHERE p.id=opened.plan_version_id AND p.case_id=opened.case_id
    AND p.family_id=opened.family_id AND p.owner_person_id=public.app_person_id() AND p.content_hash=opened.plan_content_hash
    AND p.version=opened.plan_version AND p.plan_format='ACTION_PLAN'
    AND p.status=(CASE v WHEN 1 THEN 'ACTIVE' ELSE 'PAUSED' END) FOR UPDATE NOWAIT;
  IF NOT FOUND THEN RAISE EXCEPTION 'VOLUNTARY_PLAN_NOT_CURRENT' USING ERRCODE='P4R11'; END IF;
  PERFORM 1 FROM public.intervention_instances i WHERE i.id=plan.intervention_instance_id AND i.case_id=plan.case_id
    AND i.family_id=plan.family_id FOR SHARE NOWAIT;
  PERFORM 1 FROM public.tasks t WHERE t.plan_version_id=plan.id AND t.case_id=plan.case_id AND t.family_id=plan.family_id
    AND t.owner_person_id=plan.owner_person_id ORDER BY t.position,t.id FOR UPDATE NOWAIT;
  PERFORM 1 FROM public.problem_formulations f WHERE f.id=plan.problem_formulation_id AND f.case_id=plan.case_id
    AND f.family_id=plan.family_id AND f.version=plan.problem_formulation_version FOR UPDATE NOWAIT;
  PERFORM 1 FROM public.goals g WHERE g.goal_id=plan.goal_id AND g.version=plan.goal_version AND g.case_id=plan.case_id
    AND g.family_id=plan.family_id FOR UPDATE NOWAIT;
  PERFORM 1 FROM public.case_followup_schedules s WHERE s.plan_version_id=plan.id AND s.case_id=plan.case_id
    AND s.family_id=plan.family_id AND s.owner_person_id=plan.owner_person_id ORDER BY s.schedule_revision,s.id FOR UPDATE NOWAIT;
  PERFORM 1 FROM pgboss.job j JOIN public.case_followup_schedules s ON j.name='caregiver-followup'
    AND j.singleton_key=s.id::text||':'||s.schedule_revision::text AND j.data=jsonb_build_object('scheduleId',s.id,'scheduleRevision',s.schedule_revision)
    WHERE s.plan_version_id=plan.id AND s.case_id=plan.case_id AND s.family_id=plan.family_id AND s.owner_person_id=plan.owner_person_id
    ORDER BY s.schedule_revision,s.id,j.id FOR UPDATE OF j NOWAIT;
  IF (envelope->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_SESSION_EXPIRED' USING ERRCODE='P4R01'; END IF;
  IF (envelope->>'expiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_ENVELOPE_EXPIRED' USING ERRCODE='P4R09'; END IF;
END $prelock$;
REVOKE ALL ON FUNCTION app.lock_caregiver_voluntary_decision(text,text,bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lock_caregiver_voluntary_decision(text,text,bytea) TO xiaoshuyin_app;

-- Called only after reading the current protected Plan basis. It reveals a
-- boolean about the exact caller-owned Plan in the current execution revision.
CREATE FUNCTION app.is_caregiver_voluntary_resume_current(p_case uuid,p_plan uuid,p_version integer,p_digest text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $current$
  SELECT session_user='xiaoshuyin_app' AND public.app_current_purpose()='FAMILY_MANAGEMENT'
    AND app.caregiver_draft_reader(public.app_family_id(),public.app_person_id()) IS TRUE AND EXISTS (
      SELECT 1 FROM public.cases c JOIN public.plan_versions plan ON plan.case_id=c.id AND plan.family_id=c.family_id
      JOIN app.caregiver_case_review_proofs proof ON proof.case_id=c.id AND proof.family_id=c.family_id
        AND proof.plan_version_id=plan.id AND proof.plan_version=plan.version AND proof.plan_content_hash=plan.content_hash
        AND proof.person_id=plan.owner_person_id
      WHERE c.id=p_case AND c.family_id=public.app_family_id() AND c.version=p_version AND c.phase='EXECUTION'
        AND c.is_primary AND c.status='OPEN' AND plan.id=p_plan AND plan.owner_person_id=public.app_person_id()
        AND plan.status='ACTIVE' AND plan.review_state='CURRENT' AND proof.account_id=public.app_account_id()
        AND proof.operation='CASE_RESUME_PLAN' AND proof.old_version+1=c.version AND proof.history_settled AND proof.consumed
        AND proof.effects IS NOT NULL AND proof.decision->>'executionDigest'=p_digest
        AND (proof.decision->'receipt'->>'caseVersion')::integer=c.version
    );
$current$;
REVOKE ALL ON FUNCTION app.is_caregiver_voluntary_resume_current(uuid,uuid,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.is_caregiver_voluntary_resume_current(uuid,uuid,integer,text) TO xiaoshuyin_app;

CREATE FUNCTION app.verify_caregiver_voluntary_decision(p_key_id text,p_payload text,p_mac bytea,p_input text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $verify$
DECLARE
  fields constant text[] := ARRAY['protocol','operation','transactionId','accountId','personId','familyId','caseId',
    'purpose','sessionEpoch','sessionExpiresAt','expectedCaseVersion','planVersionId','planVersion','planContentHash',
    'requestHash','idempotencyKeyHash','issuedAt','expiresAt','snapshot','inputDigest'];
  private_fields constant text[] := ARRAY['requestCanonical','publication','executionDigest','criteria','pauseReceiptDigest'];
  envelope jsonb; private_input jsonb; request jsonb; body jsonb; protocol text; operation text; kind text;
  root_key bytea; signing_key bytea; expected_mac bytea; key_cutoff timestamptz; crypto_schema name; difference integer:=0;
  issued timestamptz; deadline timestamptz; session_deadline timestamptz;
BEGIN
  IF session_user<>'xiaoshuyin_app' OR (p_key_id ~ '^[a-zA-Z0-9_-]{1,64}$') IS NOT TRUE
    OR octet_length(p_payload)>1048576 OR octet_length(p_mac) IS DISTINCT FROM 32
    OR (p_payload IS JSON OBJECT WITH UNIQUE KEYS) IS NOT TRUE
    OR (p_input IS JSON OBJECT WITH UNIQUE KEYS) IS NOT TRUE THEN
    RAISE EXCEPTION 'VOLUNTARY_PLAN_ENVELOPE_REQUIRED' USING ERRCODE='42501';
  END IF;
  envelope:=p_payload::jsonb;
  operation:=envelope->>'operation';
  protocol:=CASE operation WHEN 'CASE_PAUSE_PLAN' THEN 'xiaoshuyin.phase4.caregiver-case-review.pause.v1'
    WHEN 'CASE_RESUME_PLAN' THEN 'xiaoshuyin.phase4.caregiver-case-review.resume.v1' END;
  IF protocol IS NULL OR envelope->>'protocol' IS DISTINCT FROM protocol THEN
    RAISE EXCEPTION 'VOLUNTARY_PLAN_ENVELOPE_REQUIRED' USING ERRCODE='42501';
  END IF;
  SELECT k.secret,k.accept_until INTO root_key,key_cutoff FROM app.caregiver_draft_commit_keys k WHERE k.key_id=p_key_id FOR SHARE;
  SELECT n.nspname INTO crypto_schema FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
    WHERE e.extname='pgcrypto' AND NOT has_schema_privilege(session_user,n.oid,'CREATE');
  IF root_key IS NULL OR key_cutoff<=clock_timestamp() OR crypto_schema IS NULL THEN
    RAISE EXCEPTION 'VOLUNTARY_PLAN_ENVELOPE_REQUIRED' USING ERRCODE='42501';
  END IF;
  EXECUTE format('SELECT %I.hmac($1,$2,$3)',crypto_schema) INTO signing_key
    USING convert_to(protocol||':signing-key','UTF8'),root_key,'sha256'::text;
  EXECUTE format('SELECT %I.hmac($1,$2,$3)',crypto_schema) INTO expected_mac
    USING convert_to(protocol||':'||p_key_id||':'||p_payload,'UTF8'),signing_key,'sha256'::text;
  FOR i IN 0..31 LOOP difference:=difference | (get_byte(expected_mac,i) # get_byte(p_mac,i)); END LOOP;
  IF difference<>0 OR envelope->>'inputDigest' IS DISTINCT FROM encode(sha256(convert_to(p_input,'UTF8')),'hex') THEN
    RAISE EXCEPTION 'VOLUNTARY_PLAN_ENVELOPE_INVALID' USING ERRCODE='42501';
  END IF;
  BEGIN
    private_input:=p_input::jsonb;
    issued:=(envelope->>'issuedAt')::timestamptz;
    deadline:=(envelope->>'expiresAt')::timestamptz;
    session_deadline:=(envelope->>'sessionExpiresAt')::timestamptz;
    request:=(private_input->>'requestCanonical')::jsonb;
    body:=request->'command'->'body';
    kind:=CASE operation WHEN 'CASE_PAUSE_PLAN' THEN 'PAUSE_PLAN' ELSE 'RESUME_PLAN' END;
    IF (envelope ?& fields AND envelope-fields='{}'::jsonb AND private_input ?& private_fields
      AND private_input-private_fields='{}'::jsonb AND (private_input->>'requestCanonical') IS JSON OBJECT WITH UNIQUE KEYS
      AND current_setting('transaction_isolation')='read committed' AND envelope->>'transactionId'=pg_current_xact_id()::text
      AND envelope->>'purpose'='FAMILY_MANAGEMENT' AND public.app_current_purpose()='FAMILY_MANAGEMENT'
      AND envelope->>'accountId'=public.app_account_id()::text AND envelope->>'personId'=public.app_person_id()::text
      AND envelope->>'familyId'=public.app_family_id()::text AND envelope->>'caseId'=(envelope->>'caseId')::uuid::text
      AND envelope->>'planVersionId'=(envelope->>'planVersionId')::uuid::text
      AND jsonb_typeof(envelope->'planVersion')='number' AND (envelope->>'planVersion')::integer>0
      AND jsonb_typeof(envelope->'expectedCaseVersion')='number' AND (envelope->>'expectedCaseVersion')::integer>0
      AND jsonb_typeof(envelope->'sessionEpoch')='number' AND (envelope->>'sessionEpoch')::integer>=0
      AND envelope->>'planContentHash' ~ '^[a-f0-9]{64}$' AND envelope->>'snapshot' ~ '^[a-f0-9]{64}$'
      AND envelope->>'requestHash'=encode(sha256(convert_to(private_input->>'requestCanonical','UTF8')),'hex')
      AND envelope->>'idempotencyKeyHash' ~ '^[a-f0-9]{64}$'
      AND request=jsonb_build_object('familyId',envelope->'familyId','caseId',envelope->'caseId',
        'expectedCaseVersion',envelope->'expectedCaseVersion','command',jsonb_build_object('action',operation,'body',body))
      AND body=(jsonb_build_object('operation',kind,'planVersionId',envelope->'planVersionId','review',
        jsonb_build_object('id',(body->'review'->>'id')::uuid,'version',CASE kind WHEN 'PAUSE_PLAN' THEN 1 ELSE 2 END))
        || CASE kind WHEN 'PAUSE_PLAN' THEN '{}'::jsonb ELSE jsonb_build_object('nextReview',
          jsonb_build_object('dueAt',body->'nextReview'->'dueAt','timezone',body->'nextReview'->'timezone')) END)
      AND (CASE kind WHEN 'PAUSE_PLAN' THEN private_input->'publication'='null' AND private_input->'criteria'='null'
        AND private_input->'executionDigest'='null' AND private_input->'pauseReceiptDigest'='null'
        ELSE jsonb_typeof(private_input->'publication')='object' AND jsonb_typeof(private_input->'criteria')='object'
          AND private_input->>'executionDigest' ~ '^[a-f0-9]{64}$' AND private_input->>'pauseReceiptDigest' ~ '^[a-f0-9]{64}$'
          AND jsonb_typeof(body->'nextReview'->'dueAt')='string' AND jsonb_typeof(body->'nextReview'->'timezone')='string' END)
      AND isfinite(issued) AND isfinite(session_deadline) AND isfinite(deadline) AND issued<=clock_timestamp()
      AND deadline>issued AND deadline-issued<=interval '30 seconds' AND deadline<=session_deadline
      AND (key_cutoff IS NULL OR deadline<=key_cutoff)) IS NOT TRUE THEN
      RAISE EXCEPTION 'VOLUNTARY_PLAN_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
  EXCEPTION WHEN data_exception THEN RAISE EXCEPTION 'VOLUNTARY_PLAN_ENVELOPE_INVALID' USING ERRCODE='42501'; END;
  PERFORM 1 FROM public.accounts a JOIN public.persons p ON p.account_id=a.id
  WHERE a.id=public.app_account_id() AND p.id=public.app_person_id() AND a.status='ACTIVE'
    AND a.session_epoch=(envelope->>'sessionEpoch')::integer FOR SHARE OF a,p;
  IF NOT FOUND OR session_deadline<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_SESSION_EXPIRED' USING ERRCODE='P4R01'; END IF;
  PERFORM 1 FROM public.families f JOIN public.family_members m ON m.family_id=f.id
    JOIN public.person_compliance_profiles cp ON cp.person_id=m.person_id
  WHERE f.id=public.app_family_id() AND f.created_by_person_id=public.app_person_id() AND m.person_id=public.app_person_id()
    AND cp.age_band='ADULT' AND NOT cp.minor_mode AND cp.effective_at<=clock_timestamp()
    AND cp.verified_source IN ('SELF_STATEMENT','OTHER_MEMBER_RELAY','GUARDIAN_RELAY','GUARDIAN_OBSERVATION')
    FOR SHARE OF f,m,cp;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  IF deadline<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_ENVELOPE_EXPIRED' USING ERRCODE='P4R09'; END IF;
  RETURN envelope||private_input||jsonb_build_object('body',body);
END $verify$;
REVOKE ALL ON FUNCTION app.verify_caregiver_voluntary_decision(text,text,bytea,text) FROM PUBLIC,xiaoshuyin_app;

CREATE FUNCTION app.commit_caregiver_voluntary_decision(p_key_id text,p_payload text,p_mac bytea,p_input text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $commit$
<<voluntary_commit>>
DECLARE
  envelope jsonb:=app.verify_caregiver_voluntary_decision(p_key_id,p_payload,p_mac,p_input);
  body jsonb:=envelope->'body';
  pausing boolean:=envelope->>'operation'='CASE_PAUSE_PLAN';
  issued timestamptz:=(envelope->>'issuedAt')::timestamptz;
  deadline timestamptz:=(envelope->>'expiresAt')::timestamptz;
  kase public.cases%ROWTYPE; plan public.plan_versions%ROWTYPE; opened public.reviews%ROWTYPE; paused public.reviews%ROWTYPE;
  previous app.caregiver_case_review_proofs%ROWTYPE; validation app.caregiver_plan_version_validation%ROWTYPE;
  selected public.intervention_instances%ROWTYPE; task record; schedule record; job record; publication record;
  proof_nonce uuid; next_id uuid; next_revision integer; next_due timestamptz; timezone_name text;
  min_days double precision; max_days double precision; checked_at timestamptz;
  pause_digest text; effects jsonb:='[]'; decision jsonb:='{}'; receipt jsonb; effect jsonb;
  next_phase text:=CASE WHEN pausing THEN 'REVIEW' ELSE 'EXECUTION' END;
  plan_status text:=CASE WHEN pausing THEN 'PAUSED' ELSE 'ACTIVE' END;
BEGIN
  SELECT c.* INTO kase FROM public.cases c WHERE c.id=(envelope->>'caseId')::uuid AND c.family_id=public.app_family_id() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  IF kase.status='SAFETY_HOLD' THEN RAISE EXCEPTION 'SAFETY_HOLD_BLOCKED' USING ERRCODE='P4R05'; END IF;
  IF NOT kase.is_primary OR kase.status<>'OPEN' OR kase.phase<>'REVIEW' THEN RAISE EXCEPTION 'REVIEW_CASE_NOT_CURRENT' USING ERRCODE='P4R06'; END IF;
  IF kase.version<>(envelope->>'expectedCaseVersion')::integer THEN RAISE EXCEPTION 'REVIEW_CASE_VERSION_STALE' USING ERRCODE='P4R07'; END IF;

  SELECT r.* INTO opened FROM public.reviews r WHERE r.review_id=(body->'review'->>'id')::uuid AND r.version=1
    AND r.review_scope='CASE_OVERALL' AND r.case_id=kase.id AND r.family_id=kase.family_id
    AND r.reviewer_source=public.app_person_id() AND r.plan_version_id=(envelope->>'planVersionId')::uuid
    AND r.plan_version=(envelope->>'planVersion')::integer AND r.plan_content_hash=envelope->>'planContentHash' FOR UPDATE;
  IF NOT FOUND OR opened.case_overall_open_snapshot IS NULL
    OR encode(sha256(convert_to(opened.case_overall_open_snapshot::text,'UTF8')),'hex') IS DISTINCT FROM envelope->>'snapshot' THEN
    RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04';
  END IF;
  SELECT p.* INTO plan FROM public.plan_versions p WHERE p.id=opened.plan_version_id AND p.case_id=kase.id AND p.family_id=kase.family_id
    AND p.plan_format='ACTION_PLAN' AND p.owner_person_id=public.app_person_id() AND p.content_hash=opened.plan_content_hash
    AND p.version=opened.plan_version FOR UPDATE;
  IF NOT FOUND OR plan.status<>(CASE WHEN pausing THEN 'ACTIVE' ELSE 'PAUSED' END)
    OR EXISTS (SELECT 1 FROM public.plan_versions newer WHERE newer.case_id=kase.id AND newer.version>plan.version) THEN
    RAISE EXCEPTION 'VOLUNTARY_PLAN_NOT_CURRENT' USING ERRCODE='P4R11';
  END IF;
  SELECT v.* INTO validation FROM app.caregiver_plan_version_validation v WHERE v.plan_version_id=plan.id FOR SHARE;
  IF NOT FOUND OR validation.parent_confirmation->>'actorPersonId' IS DISTINCT FROM public.app_person_id()::text
    OR validation.parent_confirmation IS DISTINCT FROM opened.case_overall_open_snapshot->'planSnapshot'->'confirmation'
    OR validation.validation_result->>'answer' IS DISTINCT FROM 'CAN_EXECUTE'
    OR validation.validation_result->>'outcome' IS DISTINCT FROM 'READY_TO_CONFIRM' THEN
    RAISE EXCEPTION 'VOLUNTARY_PLAN_NOT_CURRENT' USING ERRCODE='P4R11';
  END IF;
  SELECT i.* INTO selected FROM public.intervention_instances i JOIN public.plan_version_interventions link
    ON link.intervention_instance_id=i.id AND link.plan_version_id=plan.id AND link.position=1
    WHERE i.id=plan.intervention_instance_id AND i.case_id=kase.id AND i.family_id=kase.family_id
      AND i.owner_person_id=plan.owner_person_id AND i.goal_id=plan.goal_id AND i.goal_version=plan.goal_version
      AND i.problem_formulation_id=plan.problem_formulation_id AND i.problem_formulation_version=plan.problem_formulation_version
      AND i.scene_id='DIGITAL_USE' AND i.stream_code='FAMILY_ALLIANCE'
      AND NOT EXISTS(SELECT 1 FROM public.plan_version_interventions extra WHERE extra.plan_version_id=plan.id AND extra.position<>1)
    FOR SHARE OF i;
  IF NOT FOUND THEN RAISE EXCEPTION 'VOLUNTARY_PLAN_NOT_CURRENT' USING ERRCODE='P4R11'; END IF;
  PERFORM 1 FROM public.tasks t WHERE t.plan_version_id=plan.id AND t.case_id=kase.id AND t.family_id=kase.family_id
    AND t.owner_person_id=plan.owner_person_id ORDER BY t.position,t.id FOR UPDATE;
  IF (SELECT count(*) FROM public.tasks t WHERE t.plan_version_id=plan.id AND t.case_id=kase.id AND t.family_id=kase.family_id
    AND t.owner_person_id=plan.owner_person_id)<>jsonb_array_length(plan.tasks) THEN
    RAISE EXCEPTION 'VOLUNTARY_TASK_SET_CHANGED' USING ERRCODE='P4R11';
  END IF;
  receipt:=jsonb_build_object('operation',body->>'operation','caseId',kase.id,'caseVersion',kase.version+1,
    'plan',jsonb_build_object('id',plan.id,'version',plan.version,'contentHash',plan.content_hash),
    'review',jsonb_build_object('id',opened.review_id,'version',2),'review_scope','CASE_OVERALL',
    'actorPersonId',plan.owner_person_id,'decidedAt',to_char(issued AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'planStatus',plan_status);
  IF pausing THEN
    IF opened.completed_at IS NOT NULL THEN RAISE EXCEPTION 'REVIEW_ALREADY_COMPLETE' USING ERRCODE='P4R08'; END IF;
    receipt:=receipt||jsonb_build_object('nextAction','PAUSE','basis','CAREGIVER_CHOICE');
    pause_digest:=encode(sha256(convert_to(receipt::text,'UTF8')),'hex');
  ELSE
    SELECT r.* INTO paused FROM public.reviews r WHERE r.review_id=opened.review_id AND r.version=2 AND r.next_action='PAUSE'
      AND r.case_id=kase.id AND r.family_id=kase.family_id AND r.plan_version_id=plan.id AND r.reviewer_source=plan.owner_person_id
      AND r.completed_at=opened.completed_at FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'VOLUNTARY_PAUSE_PROOF_REQUIRED' USING ERRCODE='P4R11'; END IF;
    pause_digest:=encode(sha256(convert_to(paused.case_overall_completed_snapshot::text,'UTF8')),'hex');
    IF pause_digest IS DISTINCT FROM envelope->>'pauseReceiptDigest' THEN
      RAISE EXCEPTION 'VOLUNTARY_PAUSE_PROOF_MISMATCH' USING ERRCODE='P4R11';
    END IF;
    SELECT p.* INTO previous FROM app.caregiver_case_review_proofs p WHERE p.operation='CASE_PAUSE_PLAN'
      AND p.review_id=paused.review_id AND p.case_id=kase.id AND p.family_id=kase.family_id AND p.plan_version_id=plan.id
      AND p.plan_version=plan.version AND p.plan_content_hash=plan.content_hash AND p.person_id=plan.owner_person_id
      AND p.account_id=public.app_account_id() AND p.history_settled AND p.consumed AND p.effects IS NOT NULL
      AND p.snapshot_digest=pause_digest FOR UPDATE;
    IF NOT FOUND OR EXISTS(SELECT 1 FROM app.caregiver_case_review_proofs p WHERE p.case_id=kase.id
      AND p.plan_version_id=plan.id AND p.review_id=opened.review_id AND p.operation='CASE_RESUME_PLAN') THEN
      RAISE EXCEPTION 'VOLUNTARY_PAUSE_ALREADY_RESUMED_OR_MISSING' USING ERRCODE='P4R11';
    END IF;
    IF plan.review_state<>'CURRENT' OR selected.review_state<>'CURRENT'
      OR validation.validation_basis->>'digest' IS DISTINCT FROM envelope->>'executionDigest'
      OR EXISTS(SELECT 1 FROM public.tasks t WHERE t.plan_version_id=plan.id AND t.owner_person_id=plan.owner_person_id
        AND (t.review_state<>'CURRENT' OR t.state='CANCELLED')) THEN
      RAISE EXCEPTION 'VOLUNTARY_PLAN_NOT_CURRENT' USING ERRCODE='P4R11';
    END IF;
    PERFORM 1 FROM public.goals g WHERE g.case_id=kase.id AND g.family_id=kase.family_id
      AND g.goal_id=plan.goal_id AND g.version=plan.goal_version AND g.review_state='CURRENT'
      AND g.lifecycle_status='ACTIVE' AND g.confirmation_state='CONFIRMED'
      AND g.saved_by_person_id=plan.owner_person_id AND g.confirmed_by_person_id=plan.owner_person_id
      AND g.problem_formulation_id=plan.problem_formulation_id AND g.problem_formulation_version=plan.problem_formulation_version FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'VOLUNTARY_PLAN_GOAL_NOT_CURRENT' USING ERRCODE='P4R11'; END IF;
    PERFORM 1 FROM public.problem_formulations f WHERE f.id=plan.problem_formulation_id AND f.case_id=kase.id AND f.family_id=kase.family_id
      AND f.version=plan.problem_formulation_version AND f.review_state='CURRENT' AND f.status='CONFIRMED'
      AND NOT EXISTS(SELECT 1 FROM public.problem_formulations newer WHERE newer.case_id=f.case_id AND newer.version>f.version)
      FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'VOLUNTARY_PLAN_FORMULATION_NOT_CURRENT' USING ERRCODE='P4R11'; END IF;
    SELECT * INTO publication FROM app.validate_professional_publication_use(envelope->'publication');
    IF publication.valid IS DISTINCT FROM true OR (publication.valid_until IS NOT NULL AND deadline>publication.valid_until)
      OR envelope->'publication'->'proof'->'proofId' IS DISTINCT FROM selected.eligibility_result->'approvalProofRef'
      OR (envelope->'publication'->'proof'->'scope'->'stages' @> '["REVIEW","EXECUTION"]') IS NOT TRUE
      OR envelope->'criteria'->'criteria' IS DISTINCT FROM plan.review_conditions THEN
      RAISE EXCEPTION 'VOLUNTARY_PLAN_EVIDENCE_UNVERIFIED' USING ERRCODE='P4R09';
    END IF;
    PERFORM 1 FROM public.intervention_definitions d WHERE d.id=selected.intervention_definition_id
      AND d.version=selected.intervention_definition_version AND d.content_hash=selected.intervention_definition_hash
      AND d.review_window_and_criteria=envelope->'criteria';
    IF NOT FOUND THEN RAISE EXCEPTION 'VOLUNTARY_PLAN_CRITERIA_UNVERIFIED' USING ERRCODE='P4R09'; END IF;
    BEGIN
      next_due:=(body->'nextReview'->>'dueAt')::timestamptz;
    EXCEPTION
      WHEN datetime_field_overflow OR invalid_time_zone_displacement_value THEN
        RAISE EXCEPTION 'VOLUNTARY_PLAN_NODE_INVALID' USING ERRCODE='P4R09';
    END;
    timezone_name:=body->'nextReview'->>'timezone';
    min_days:=(envelope->'criteria'->>'min_days')::double precision;
    max_days:=(envelope->'criteria'->>'max_days')::double precision;
    checked_at:=clock_timestamp();
    IF isfinite(next_due) IS NOT TRUE OR min_days IS NULL OR next_due<=checked_at
      OR body->'nextReview'->>'dueAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$'
      OR next_due<checked_at+min_days*interval '1 day'
      OR (max_days IS NOT NULL AND CASE WHEN min_days=max_days AND min_days=trunc(min_days)
        THEN next_due>=checked_at+(max_days+1)*interval '1 day' ELSE next_due>checked_at+max_days*interval '1 day' END)
      OR NOT EXISTS(SELECT 1 FROM pg_timezone_names WHERE name=timezone_name) THEN
      RAISE EXCEPTION 'VOLUNTARY_PLAN_NODE_INVALID' USING ERRCODE='P4R09';
    END IF;
    decision:=jsonb_build_object('nextReview',body->'nextReview','pauseProof',previous.nonce,'executionDigest',envelope->'executionDigest');
  END IF;

  INSERT INTO app.caregiver_case_review_proofs(transaction_id,account_id,person_id,session_epoch,session_expires_at,family_id,case_id,
    old_version,old_phase,new_phase,plan_version_id,plan_version,plan_content_hash,review_id,review_version,snapshot_digest,operation,
    request_hash,idempotency_key_hash,issued_at,expires_at,action,decision,key_id,history_settled)
  VALUES(pg_current_xact_id(),public.app_account_id(),public.app_person_id(),(envelope->>'sessionEpoch')::integer,
    (envelope->>'sessionExpiresAt')::timestamptz,kase.family_id,kase.id,kase.version,'REVIEW',next_phase,plan.id,plan.version,plan.content_hash,
    opened.review_id,2,pause_digest,envelope->>'operation',envelope->>'requestHash',envelope->>'idempotencyKeyHash',issued,deadline,
    'PAUSE',decision,p_key_id,NOT pausing) RETURNING nonce INTO proof_nonce;
  IF proof_nonce IS NULL THEN RAISE EXCEPTION 'VOLUNTARY_PLAN_PROOF_NOT_WRITTEN' USING ERRCODE='P4R09'; END IF;

  IF pausing THEN
    INSERT INTO public.reviews(id,review_id,version,family_id,case_id,review_scope,plan_version_id,plan_version,plan_content_hash,
      baseline_refs,checkin_refs,protective_condition_observations,benefit_observations,adverse_observations,outcome_candidate,
      uncertainty,next_action,reviewer_source,opened_at,completed_at,case_overall_completed_snapshot)
    VALUES(uuidv7(),opened.review_id,2,kase.family_id,kase.id,'CASE_OVERALL',plan.id,plan.version,plan.content_hash,opened.baseline_refs,
      opened.checkin_refs,opened.protective_condition_observations,opened.benefit_observations,opened.adverse_observations,NULL,
      opened.uncertainty,'PAUSE',opened.reviewer_source,opened.opened_at,issued,receipt);
    IF NOT FOUND THEN RAISE EXCEPTION 'VOLUNTARY_PAUSE_REVIEW_NOT_WRITTEN' USING ERRCODE='P4R09'; END IF;
    UPDATE public.reviews SET completed_at=issued WHERE id=opened.id AND completed_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_ALREADY_COMPLETE' USING ERRCODE='P4R08'; END IF;
  END IF;

  UPDATE public.plan_versions SET status=plan_status WHERE id=plan.id AND status=plan.status;
  IF NOT FOUND THEN RAISE EXCEPTION 'VOLUNTARY_PLAN_NOT_UPDATED' USING ERRCODE='P4R09'; END IF;
  IF pausing THEN
    FOR task IN SELECT t.id,t.state FROM public.tasks t WHERE t.plan_version_id=plan.id AND t.case_id=kase.id AND t.family_id=kase.family_id
      AND t.owner_person_id=plan.owner_person_id AND t.state IN ('PENDING','IN_PROGRESS','PARTIAL','NOT_EXECUTED') ORDER BY t.position,t.id LOOP
      UPDATE public.tasks t SET state='PAUSED' WHERE t.id=task.id AND t.plan_version_id=plan.id AND t.state=task.state;
      IF NOT FOUND THEN RAISE EXCEPTION 'VOLUNTARY_TASK_NOT_PAUSED' USING ERRCODE='P4R09'; END IF;
      effects:=effects||jsonb_build_array(jsonb_build_object('type','TASK','id',task.id,'from',task.state,'to','PAUSED'));
    END LOOP;
    FOR schedule IN SELECT s.id,s.schedule_revision,s.status FROM public.case_followup_schedules s
      WHERE s.plan_version_id=plan.id AND s.case_id=kase.id AND s.family_id=kase.family_id AND s.owner_person_id=plan.owner_person_id
        AND s.node_type='REVIEW' AND s.tracking_mode='USER_INITIATED_RETURN'
      ORDER BY s.schedule_revision,s.id FOR UPDATE LOOP
      IF schedule.status='SCHEDULED' THEN
        UPDATE public.case_followup_schedules s SET status='CANCELLED',cancelled_at=clock_timestamp()
          WHERE s.id=schedule.id AND s.status='SCHEDULED';
        IF NOT FOUND THEN RAISE EXCEPTION 'VOLUNTARY_NODE_NOT_CANCELLED' USING ERRCODE='P4R09'; END IF;
        effects:=effects||jsonb_build_array(jsonb_build_object('type','SCHEDULE','id',schedule.id));
      END IF;
      FOR job IN SELECT j.id FROM pgboss.job j WHERE j.name='caregiver-followup'
        AND j.singleton_key=schedule.id::text||':'||schedule.schedule_revision::text
        AND j.data=jsonb_build_object('scheduleId',schedule.id,'scheduleRevision',schedule.schedule_revision)
        AND j.state IN ('created','retry','active') ORDER BY j.id FOR UPDATE LOOP
        UPDATE pgboss.job j SET state='cancelled',completed_on=clock_timestamp() WHERE j.id=job.id AND j.name='caregiver-followup';
        IF NOT FOUND THEN RAISE EXCEPTION 'VOLUNTARY_JOB_NOT_CANCELLED' USING ERRCODE='P4R09'; END IF;
        effects:=effects||jsonb_build_array(jsonb_build_object('type','JOB','id',job.id));
      END LOOP;
    END LOOP;
  ELSE
    FOR effect IN SELECT value FROM jsonb_array_elements(previous.effects) WHERE value->>'type'='TASK' LOOP
      UPDATE public.tasks t SET state=effect->>'from' WHERE t.id=(effect->>'id')::uuid
        AND t.plan_version_id=plan.id AND t.case_id=kase.id AND t.family_id=kase.family_id AND t.owner_person_id=plan.owner_person_id
        AND t.state='PAUSED' AND t.review_state='CURRENT' AND effect->>'from' IN ('PENDING','IN_PROGRESS','PARTIAL','NOT_EXECUTED');
      IF NOT FOUND THEN RAISE EXCEPTION 'VOLUNTARY_TASK_NOT_RESTORED' USING ERRCODE='P4R11'; END IF;
      effects:=effects||jsonb_build_array(jsonb_build_object('type','TASK','id',effect->'id','from','PAUSED','to',effect->'from'));
    END LOOP;
  END IF;

  UPDATE public.cases SET phase=next_phase::public.case_phase,version=version+1,updated_at=clock_timestamp()
    WHERE id=kase.id AND family_id=kase.family_id AND version=kase.version AND is_primary AND status='OPEN' AND phase='REVIEW';
  IF NOT FOUND THEN RAISE EXCEPTION 'VOLUNTARY_CASE_NOT_UPDATED' USING ERRCODE='P4R09'; END IF;
  IF pausing THEN
    UPDATE app.caregiver_case_review_proofs SET consumed=true WHERE nonce=proof_nonce AND history_settled AND NOT consumed;
    IF NOT FOUND THEN RAISE EXCEPTION 'VOLUNTARY_PLAN_PROOF_NOT_CONSUMED' USING ERRCODE='P4R09'; END IF;
  ELSE
    SELECT coalesce(max(s.schedule_revision),0)+1 INTO next_revision FROM public.case_followup_schedules s WHERE s.plan_version_id=plan.id;
    INSERT INTO public.case_followup_schedules(case_id,family_id,plan_version_id,owner_person_id,schedule_revision,node_type,due_at,
      timezone,tracking_mode,status,created_reason,review_id,review_version)
    VALUES(kase.id,kase.family_id,plan.id,plan.owner_person_id,next_revision,'REVIEW',next_due,timezone_name,
      'USER_INITIATED_RETURN','SCHEDULED','CAREGIVER_PLAN_RESUMED',opened.review_id,2) RETURNING id INTO next_id;
    IF next_id IS NULL THEN RAISE EXCEPTION 'VOLUNTARY_NODE_NOT_CREATED' USING ERRCODE='P4R09'; END IF;
    receipt:=receipt||jsonb_build_object('nextReview',jsonb_build_object('id',next_id,'revision',next_revision,
      'dueAt',to_char(next_due AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'timezone',timezone_name));
  END IF;
  UPDATE app.caregiver_case_review_proofs p SET effects=voluntary_commit.effects,
    decision=voluntary_commit.decision||jsonb_build_object('receipt',receipt)
    WHERE p.nonce=proof_nonce AND p.history_settled AND p.consumed AND p.effects IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'VOLUNTARY_PLAN_EFFECTS_NOT_WRITTEN' USING ERRCODE='P4R09'; END IF;
  INSERT INTO public.business_audit_events(family_id,actor_account_id,event_type,resource_type,resource_id,metadata)
  VALUES(kase.family_id,public.app_account_id(),CASE WHEN pausing THEN 'CAREGIVER_PLAN_PAUSED' ELSE 'CAREGIVER_PLAN_RESUMED' END,
    'CASE',kase.id,jsonb_build_object('decision',receipt,'effects',effects));
  IF NOT FOUND THEN RAISE EXCEPTION 'VOLUNTARY_PLAN_AUDIT_NOT_WRITTEN' USING ERRCODE='P4R09'; END IF;
  RETURN receipt;
END $commit$;
REVOKE ALL ON FUNCTION app.commit_caregiver_voluntary_decision(text,text,bytea,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.commit_caregiver_voluntary_decision(text,text,bytea,text) TO xiaoshuyin_app;

CREATE FUNCTION app.require_caregiver_voluntary_settlement()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $settle$
DECLARE proof app.caregiver_case_review_proofs%ROWTYPE; receipt jsonb; change jsonb; pausing boolean;
BEGIN
  SELECT p.* INTO STRICT proof FROM app.caregiver_case_review_proofs p WHERE p.nonce=NEW.nonce;
  receipt:=proof.decision->'receipt';
  pausing:=proof.operation='CASE_PAUSE_PLAN';
  IF NOT proof.history_settled OR NOT proof.consumed OR proof.effects IS NULL OR receipt IS NULL
    OR NOT EXISTS(SELECT 1 FROM public.cases c WHERE c.id=proof.case_id AND c.family_id=proof.family_id
      AND c.version=proof.old_version+1 AND c.phase::text=proof.new_phase AND c.status='OPEN' AND c.is_primary)
    OR NOT EXISTS(SELECT 1 FROM public.plan_versions p WHERE p.id=proof.plan_version_id AND p.case_id=proof.case_id
      AND p.family_id=proof.family_id AND p.owner_person_id=proof.person_id AND p.version=proof.plan_version
      AND p.content_hash=proof.plan_content_hash AND p.status=receipt->>'planStatus')
    OR NOT EXISTS(SELECT 1 FROM public.reviews r JOIN public.reviews opened ON opened.review_id=r.review_id
      AND opened.version=1 AND opened.case_id=r.case_id AND opened.family_id=r.family_id
      AND opened.plan_version_id=r.plan_version_id AND opened.completed_at=r.completed_at
      WHERE r.review_id=proof.review_id AND r.version=2 AND r.next_action='PAUSE' AND r.case_id=proof.case_id
      AND r.family_id=proof.family_id AND r.plan_version_id=proof.plan_version_id AND r.reviewer_source=proof.person_id
      AND encode(sha256(convert_to(r.case_overall_completed_snapshot::text,'UTF8')),'hex')=proof.snapshot_digest)
    OR NOT EXISTS(SELECT 1 FROM public.idempotency_keys i WHERE i.actor_account_id=proof.account_id AND i.command_type=proof.operation
      AND i.request_hash=proof.request_hash AND i.response_body=receipt AND i.response_status=200
      AND encode(sha256(convert_to(to_jsonb(i.idempotency_key)::text,'UTF8')),'hex')=proof.idempotency_key_hash)
    OR NOT EXISTS(SELECT 1 FROM public.business_audit_events a WHERE a.family_id=proof.family_id AND a.actor_account_id=proof.account_id
      AND a.event_type=(CASE WHEN pausing THEN 'CAREGIVER_PLAN_PAUSED' ELSE 'CAREGIVER_PLAN_RESUMED' END)
      AND a.resource_type='CASE' AND a.resource_id=proof.case_id AND a.xmin=pg_current_xact_id()::xid
      AND a.metadata=jsonb_build_object('decision',receipt,'effects',proof.effects)) THEN
    RAISE EXCEPTION 'VOLUNTARY_PLAN_ATOMIC_SETTLEMENT_REQUIRED' USING ERRCODE='P4R09';
  END IF;
  FOR change IN SELECT value FROM jsonb_array_elements(proof.effects) LOOP
    IF (change->>'type'='TASK' AND NOT EXISTS (
      SELECT 1 FROM public.tasks t WHERE t.id=(change->>'id')::uuid AND t.plan_version_id=proof.plan_version_id
        AND t.case_id=proof.case_id AND t.family_id=proof.family_id AND t.owner_person_id=proof.person_id AND t.state=change->>'to'
        AND t.xmin=pg_current_xact_id()::xid
    )) OR (change->>'type'='SCHEDULE' AND NOT EXISTS (
      SELECT 1 FROM public.case_followup_schedules s WHERE s.id=(change->>'id')::uuid AND s.case_id=proof.case_id
        AND s.family_id=proof.family_id AND s.plan_version_id=proof.plan_version_id AND s.status='CANCELLED'
        AND s.xmin=pg_current_xact_id()::xid
    )) OR (change->>'type'='JOB' AND NOT EXISTS (
      SELECT 1 FROM pgboss.job j WHERE j.id=(change->>'id')::uuid AND j.name='caregiver-followup'
        AND j.state='cancelled' AND j.xmin=pg_current_xact_id()::xid
    )) THEN
      RAISE EXCEPTION 'VOLUNTARY_PLAN_ATOMIC_EFFECT_REQUIRED' USING ERRCODE='P4R09';
    END IF;
  END LOOP;
  IF pausing AND EXISTS(
    SELECT 1 FROM public.case_followup_schedules s LEFT JOIN pgboss.job j ON j.name='caregiver-followup'
      AND j.singleton_key=s.id::text||':'||s.schedule_revision::text AND j.data=jsonb_build_object('scheduleId',s.id,'scheduleRevision',s.schedule_revision)
    WHERE s.case_id=proof.case_id AND s.family_id=proof.family_id AND s.plan_version_id=proof.plan_version_id
      AND s.node_type='REVIEW' AND s.tracking_mode='USER_INITIATED_RETURN'
      AND (s.status='SCHEDULED' OR j.state IN ('created','retry','active'))
  ) THEN RAISE EXCEPTION 'VOLUNTARY_PLAN_UNFINISHED_CANCELLATION' USING ERRCODE='P4R09'; END IF;
  IF NOT pausing AND 1<>(
    SELECT count(*) FROM public.case_followup_schedules s JOIN pgboss.job j ON j.name='caregiver-followup'
      AND j.singleton_key=s.id::text||':'||s.schedule_revision::text AND j.data=jsonb_build_object('scheduleId',s.id,'scheduleRevision',s.schedule_revision)
      AND j.start_after=s.due_at AND j.xmin=pg_current_xact_id()::xid AND j.state='created'
    WHERE s.id=(receipt->'nextReview'->>'id')::uuid AND s.review_id=proof.review_id AND s.review_version=2
      AND s.case_id=proof.case_id AND s.family_id=proof.family_id AND s.plan_version_id=proof.plan_version_id AND s.owner_person_id=proof.person_id
      AND s.schedule_revision=(receipt->'nextReview'->>'revision')::integer AND s.status='SCHEDULED'
      AND s.created_reason='CAREGIVER_PLAN_RESUMED' AND s.xmin=pg_current_xact_id()::xid
  ) THEN RAISE EXCEPTION 'VOLUNTARY_PLAN_ATOMIC_FOLLOWUP_REQUIRED' USING ERRCODE='P4R09'; END IF;
  IF proof.session_expires_at<=clock_timestamp() OR NOT EXISTS(SELECT 1 FROM public.accounts a
    WHERE a.id=proof.account_id AND a.status='ACTIVE' AND a.session_epoch=proof.session_epoch) THEN
    RAISE EXCEPTION 'REVIEW_SESSION_EXPIRED' USING ERRCODE='P4R01';
  END IF;
  IF proof.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_ENVELOPE_EXPIRED' USING ERRCODE='P4R09'; END IF;
  RETURN NULL;
END $settle$;
REVOKE ALL ON FUNCTION app.require_caregiver_voluntary_settlement() FROM PUBLIC,xiaoshuyin_app;
CREATE CONSTRAINT TRIGGER caregiver_review_requires_voluntary_settlement
  AFTER INSERT ON app.caregiver_case_review_proofs DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.operation IN ('CASE_PAUSE_PLAN','CASE_RESUME_PLAN'))
  EXECUTE FUNCTION app.require_caregiver_voluntary_settlement();
