-- Phase 4 / original T007 RC1..RC4; TC-R01..06. Forward-only admission of
-- CASE_OVERALL Complete and its three ordinary actions. No historical SQL,
-- public source event, Safety authority, other Review scope or app DML expands.

ALTER TABLE public.reviews ADD COLUMN case_overall_completed_snapshot jsonb;
ALTER TABLE public.reviews ADD CONSTRAINT reviews_completion_scope_key
  UNIQUE(review_id,version,case_id,family_id,plan_version_id);

-- Keep every original OPEN predicate. Only the private settlement trigger below
-- may close its internal completed_at flag; its JSON/digest are never rewritten.
DO $open_check$
DECLARE prior text; anchor constant text := 'AND (completed_at IS NULL)';
BEGIN
  SELECT pg_get_expr(conbin,conrelid) INTO STRICT prior FROM pg_constraint
    WHERE conrelid='public.reviews'::regclass AND conname='reviews_mechanical_payload';
  IF position(anchor IN prior)=0 OR position(anchor IN substring(prior FROM position(anchor IN prior)+length(anchor)))>0 THEN
    RAISE EXCEPTION 'T007_OPEN_CONSTRAINT_BASELINE_MISMATCH';
  END IF;
  ALTER TABLE public.reviews DROP CONSTRAINT reviews_mechanical_payload;
  EXECUTE 'ALTER TABLE public.reviews ADD CONSTRAINT reviews_mechanical_payload CHECK (' || replace(prior,anchor,'') || ')';
END $open_check$;

ALTER TABLE public.reviews ADD CONSTRAINT reviews_completion_payload CHECK (
  (case_overall_open_snapshot IS NULL OR (version=1 AND case_overall_completed_snapshot IS NULL))
  AND (case_overall_completed_snapshot IS NULL OR (
    review_scope='CASE_OVERALL' AND version=2 AND plan_version_id IS NOT NULL AND completed_at IS NOT NULL
    AND next_action IN ('CONTINUE','ADJUST_PLAN','REASSESS') AND outcome_candidate IS NOT NULL
    AND jsonb_typeof(case_overall_completed_snapshot)='object'
    AND case_overall_completed_snapshot ?& ARRAY['id','version','caseId','caseVersion','planVersionId','review_scope','goal',
      'goalParentActions','formulationSnapshot','planSnapshot','executionSnapshot','sourceIndex','checkinRefs','executionState',
      'benefits','adverseObservations','protectiveConditionObservations','uncertainty','nextAction','completionBasis',
      'reviewerSource','openedAt','trigger','completedAt']
    AND case_overall_completed_snapshot-ARRAY['id','version','caseId','caseVersion','planVersionId','review_scope','goal',
      'goalParentActions','formulationSnapshot','planSnapshot','executionSnapshot','sourceIndex','checkinRefs','executionState',
      'benefits','adverseObservations','protectiveConditionObservations','uncertainty','nextAction','completionBasis',
      'reviewerSource','openedAt','trigger','completedAt']='{}'::jsonb
    AND (case_overall_completed_snapshot->>'id'=review_id::text) IS TRUE
    AND (case_overall_completed_snapshot->'version'=to_jsonb(version)) IS TRUE
    AND (case_overall_completed_snapshot->>'caseId'=case_id::text) IS TRUE
    AND (case_overall_completed_snapshot->>'planVersionId'=plan_version_id::text) IS TRUE
    AND (case_overall_completed_snapshot->>'reviewerSource'=reviewer_source::text) IS TRUE
    AND (case_overall_completed_snapshot->>'review_scope'='CASE_OVERALL') IS TRUE
    AND (case_overall_completed_snapshot->>'nextAction'=next_action) IS TRUE
    AND ((case_overall_completed_snapshot->>'completedAt')::timestamptz=completed_at) IS TRUE
    AND ((case_overall_completed_snapshot->>'openedAt')::timestamptz=opened_at) IS TRUE
    AND (case_overall_completed_snapshot->'planSnapshot'->>'id'=plan_version_id::text) IS TRUE
    AND (case_overall_completed_snapshot->'planSnapshot'->'version'=to_jsonb(plan_version)) IS TRUE
    AND (case_overall_completed_snapshot->'planSnapshot'->>'contentHash'=plan_content_hash) IS TRUE
    AND (case_overall_completed_snapshot->'checkinRefs'=checkin_refs) IS TRUE
    AND (case_overall_completed_snapshot->'uncertainty'=uncertainty) IS TRUE
    AND (case_overall_completed_snapshot->'benefits'=benefit_observations) IS TRUE
    AND (case_overall_completed_snapshot->'adverseObservations'=adverse_observations) IS TRUE
    AND (case_overall_completed_snapshot->'protectiveConditionObservations'=protective_condition_observations) IS TRUE
  ))
);

ALTER TABLE app.caregiver_case_review_proofs
  DROP CONSTRAINT caregiver_case_review_proofs_old_phase_check,
  DROP CONSTRAINT caregiver_case_review_proofs_new_phase_check,
  DROP CONSTRAINT caregiver_case_review_proofs_review_version_check,
  DROP CONSTRAINT caregiver_case_review_proofs_operation_check,
  ADD COLUMN action text,
  ADD COLUMN decision jsonb,
  ADD COLUMN history_settled boolean NOT NULL DEFAULT false,
  ADD COLUMN effects jsonb,
  ADD COLUMN key_id text REFERENCES app.caregiver_draft_commit_keys(key_id),
  ADD CONSTRAINT caregiver_case_review_proof_operation CHECK (
    (operation='CASE_OPEN_REVIEW' AND old_phase='EXECUTION' AND new_phase='REVIEW' AND review_version=1
      AND action IS NULL AND decision IS NULL AND NOT history_settled AND effects IS NULL AND key_id IS NULL)
    OR (operation='CASE_COMPLETE_REVIEW' AND old_phase='REVIEW' AND review_version=2
      AND action IN ('CONTINUE','ADJUST_PLAN','REASSESS')
      AND new_phase=CASE action WHEN 'CONTINUE' THEN 'EXECUTION' WHEN 'ADJUST_PLAN' THEN 'PLANNING' ELSE 'ASSESSMENT' END
      AND jsonb_typeof(decision)='object' AND key_id IS NOT NULL
      AND (effects IS NULL OR jsonb_typeof(effects)='array'))
  );

ALTER TABLE public.case_followup_schedules
  ADD COLUMN review_id uuid,
  ADD COLUMN review_version integer,
  ADD CONSTRAINT caregiver_followup_exact_completed_review_fk
    FOREIGN KEY(review_id,review_version,case_id,family_id,plan_version_id)
    REFERENCES public.reviews(review_id,version,case_id,family_id,plan_version_id) ON DELETE RESTRICT,
  ADD CONSTRAINT caregiver_followup_review_binding CHECK (
    (review_id IS NULL AND review_version IS NULL AND created_reason<>'CAREGIVER_REVIEW_CONTINUED')
    OR (review_id IS NOT NULL AND review_version=2 AND created_reason='CAREGIVER_REVIEW_CONTINUED')
  );

-- Preserve the original reader's predicates, locks, signature and ACL. Only a
-- Review-created node with real sub-millisecond precision needs six digits;
-- every original node and millisecond-exact response keeps its old JSON bytes.
CREATE OR REPLACE FUNCTION app.read_caregiver_followups(p_case_id uuid,p_plan_id uuid)
RETURNS TABLE (collection jsonb)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  family uuid := public.app_family_id();
  person uuid := public.app_person_id();
  plan record;
BEGIN
  IF session_user<>'xiaoshuyin_app' OR public.app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT'
     OR app.caregiver_draft_reader(family,person) IS NOT TRUE THEN RETURN; END IF;
  PERFORM 1 FROM public.accounts a JOIN public.persons p ON p.account_id=a.id
    JOIN public.family_members m ON m.person_id=p.id
    JOIN public.families f ON f.id=m.family_id AND f.created_by_person_id=p.id
    JOIN public.person_compliance_profiles cp ON cp.person_id=p.id
   WHERE a.id=public.app_account_id() AND a.status='ACTIVE' AND p.id=person AND f.id=family
     AND cp.age_band='ADULT' AND NOT cp.minor_mode AND nullif(btrim(cp.verified_source::text),'') IS NOT NULL
   FOR SHARE OF a,p,m,f,cp;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM 1 FROM public.cases c WHERE c.id=p_case_id AND c.family_id=family FOR SHARE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT p.* INTO plan FROM public.plan_versions p
    JOIN public.plan_version_interventions link ON link.plan_version_id=p.id AND link.position=1
      AND link.intervention_instance_id=p.intervention_instance_id
    JOIN public.intervention_instances i ON i.id=link.intervention_instance_id
      AND i.case_id=p.case_id AND i.family_id=p.family_id AND i.owner_person_id=p.owner_person_id
   WHERE p.id=p_plan_id AND p.case_id=p_case_id AND p.family_id=family AND p.owner_person_id=person
     AND p.plan_format='ACTION_PLAN' AND i.scene_id='DIGITAL_USE' AND i.stream_code='FAMILY_ALLIANCE'
     AND NOT EXISTS (SELECT 1 FROM public.plan_version_interventions extra WHERE extra.plan_version_id=p.id AND extra.position<>1)
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p.tasks) task
       WHERE task->>'ownerPersonId' IS DISTINCT FROM person::text OR task->'requiredCollaboratorPersonIds' IS DISTINCT FROM '[]'::jsonb)
   FOR SHARE OF p,link,i;
  IF NOT FOUND THEN RETURN; END IF;
  collection := jsonb_build_object('planVersionId',plan.id,'items',coalesce((
    SELECT jsonb_agg(jsonb_build_object('id',s.id,'planVersionId',s.plan_version_id,'revision',s.schedule_revision,
      'reviewAt',to_char(s.due_at AT TIME ZONE 'UTC',CASE
        WHEN s.review_id IS NOT NULL AND date_trunc('milliseconds',s.due_at)<>s.due_at THEN 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
        ELSE 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"' END),
      'trackingMode',s.tracking_mode,'status',s.status,'cancelledAt',
      CASE WHEN s.cancelled_at IS NOT NULL THEN to_char(s.cancelled_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END)
      ORDER BY s.schedule_revision,s.id)
    FROM public.case_followup_schedules s
    WHERE s.plan_version_id=plan.id AND s.case_id=p_case_id AND s.family_id=family AND s.owner_person_id=person
  ),'[]'::jsonb));
  RETURN NEXT;
END
$function$;
REVOKE ALL ON FUNCTION app.read_caregiver_followups(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_caregiver_followups(uuid,uuid) TO xiaoshuyin_app;

DO $vocabulary$
DECLARE target record; prior text;
BEGIN
  FOR target IN SELECT * FROM (VALUES
    ('idempotency_keys','idempotency_keys_command_type_check','command_type=''CASE_COMPLETE_REVIEW'''),
    ('business_audit_events','business_audit_events_event_type_check','event_type=''CAREGIVER_REVIEW_COMPLETED''')
  ) AS additions(table_name,constraint_name,extension) LOOP
    SELECT pg_get_expr(conbin,conrelid) INTO STRICT prior FROM pg_constraint
      WHERE conrelid=format('public.%I',target.table_name)::regclass AND conname=target.constraint_name;
    EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I',target.table_name,target.constraint_name);
    EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I CHECK ((%s) OR (%s))',
      target.table_name,target.constraint_name,prior,target.extension);
  END LOOP;
END $vocabulary$;

-- These are finite replacements in the actual 073/075 bodies. Abort on an
-- unexpected predecessor rather than reinterpreting a changed owner contract.
DO $read_and_key_extensions$
DECLARE source text; before text; after text;
BEGIN
  source := pg_get_functiondef('app.lock_caregiver_protected_write_key(text,text,uuid,uuid,bytea)'::regprocedure);
  before := $old$p_operation = 'CASE_RECORD_EXECUTION' THEN 'EXECUTION' ELSE 'PLANNING'$old$;
  after := $new$p_operation = 'CASE_COMPLETE_REVIEW' THEN 'REVIEW' WHEN p_operation = 'CASE_RECORD_EXECUTION' THEN 'EXECUTION' ELSE 'PLANNING'$new$;
  IF position(before IN source)=0 OR length(source)-length(replace(source,before,''))<>length(before) THEN RAISE EXCEPTION 'T007_KEY_PHASE_BASELINE_MISMATCH'; END IF;
  source := replace(source,before,after);
  before := $old$'CASE_PLAN_FEASIBILITY', 'CASE_CONFIRM_PLAN', 'CASE_RECORD_EXECUTION'$old$;
  after := $new$'CASE_PLAN_FEASIBILITY', 'CASE_CONFIRM_PLAN', 'CASE_RECORD_EXECUTION', 'CASE_COMPLETE_REVIEW'$new$;
  IF position(before IN source)=0 OR length(source)-length(replace(source,before,''))<>length(before) THEN RAISE EXCEPTION 'T007_KEY_OPERATION_BASELINE_MISMATCH'; END IF;
  EXECUTE replace(source,before,after);

  source := pg_get_functiondef('app.verify_caregiver_case_review_envelope(text,text,bytea,text)'::regprocedure);
  before := $old$    ELSIF request IS DISTINCT FROM jsonb_build_object('familyId',envelope->'familyId','caseId',envelope->'caseId',
      'operation','READ','planVersionId',envelope->'planVersionId') OR envelope->'snapshot' IS DISTINCT FROM 'null'::jsonb THEN
      RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;$old$;
  after := $new$    ELSE
      IF request IS DISTINCT FROM (jsonb_build_object('familyId',envelope->'familyId','caseId',envelope->'caseId',
        'operation','READ','planVersionId',envelope->'planVersionId')
        || CASE WHEN request ? 'view' THEN jsonb_build_object('view','FULL_HISTORY') ELSE '{}'::jsonb END
        || CASE WHEN request ? 'review' THEN jsonb_build_object('review',request->'review') ELSE '{}'::jsonb END)
        OR envelope->'snapshot' IS DISTINCT FROM 'null'::jsonb THEN
        RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
      END IF;
      IF request ? 'review' AND (jsonb_typeof(request->'review') IS DISTINCT FROM 'object'
        OR request->'review' IS DISTINCT FROM jsonb_build_object('id',request->'review'->'id','version',request->'review'->'version')
        OR jsonb_typeof(request->'review'->'id') IS DISTINCT FROM 'string'
        OR (request->'review'->>'id')::uuid::text IS DISTINCT FROM request->'review'->>'id'
        OR jsonb_typeof(request->'review'->'version') IS DISTINCT FROM 'number'
        OR request->'review'->>'version' !~ '^[1-9][0-9]*$'
        OR (request->'review'->>'version')::integer<1) THEN
        RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
      END IF;
    END IF;$new$;
  IF position(before IN source)=0 OR length(source)-length(replace(source,before,''))<>length(before) THEN RAISE EXCEPTION 'T007_READ_VERIFIER_BASELINE_MISMATCH'; END IF;
  EXECUTE replace(source,before,after);
END $read_and_key_extensions$;

-- A finite credential must also fence the signed history reads preceding a
-- completion and its later disclosure-only replay. The 075 write pre-lock has
-- phase preconditions and cannot grant a historical read after that phase has
-- changed. This MAC-bound reader returns only the same key cutoff, never key
-- material or key-table privileges, and admits no business write authority.
CREATE FUNCTION app.lock_caregiver_review_read_key(p_key_id text,p_case_id uuid,p_plan_id uuid,p_mac bytea)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $function$
DECLARE secret bytea; locked_secret bytea; expected bytea; cutoff timestamptz; crypto_schema name; difference integer:=0;
BEGIN
  IF session_user<>'xiaoshuyin_app' OR p_key_id IS NULL OR p_key_id !~ '^[a-zA-Z0-9_-]{1,64}$'
    OR octet_length(p_mac) IS DISTINCT FROM 32 OR current_setting('transaction_isolation')<>'read committed'
    OR public.app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT'
    OR public.app_account_id() IS NULL OR public.app_person_id() IS NULL OR public.app_family_id() IS NULL
    OR app.caregiver_draft_reader(public.app_family_id(),public.app_person_id()) IS NOT TRUE THEN
    RAISE EXCEPTION 'REVIEW_TRUSTED_READ_KEY_REQUIRED' USING ERRCODE='42501';
  END IF;
  LOCK TABLE app.caregiver_draft_commit_keys IN ROW SHARE MODE NOWAIT;
  SELECT k.secret INTO secret FROM app.caregiver_draft_commit_keys k WHERE k.key_id=p_key_id;
  SELECT n.nspname INTO crypto_schema FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
    WHERE e.extname='pgcrypto' AND NOT has_schema_privilege(session_user,n.oid,'CREATE');
  IF secret IS NULL OR crypto_schema IS NULL THEN RAISE EXCEPTION 'REVIEW_TRUSTED_READ_KEY_REQUIRED' USING ERRCODE='42501'; END IF;
  EXECUTE format('SELECT %I.hmac($1,$2,$3)',crypto_schema) INTO expected
    USING convert_to(concat_ws(':','xiaoshuyin.phase4.caregiver-review-read-key.v1',p_key_id,pg_current_xact_id(),
      public.app_account_id(),public.app_person_id(),public.app_family_id(),p_case_id,p_plan_id),'UTF8'),secret,'sha256'::text;
  FOR i IN 0..31 LOOP difference:=difference | (get_byte(expected,i) # get_byte(p_mac,i)); END LOOP;
  IF difference<>0 THEN RAISE EXCEPTION 'REVIEW_TRUSTED_READ_KEY_INVALID' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.plan_versions p WHERE p.id=p_plan_id AND p.case_id=p_case_id
    AND p.family_id=public.app_family_id() AND p.owner_person_id=public.app_person_id() AND p.plan_format='ACTION_PLAN') THEN
    RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04';
  END IF;
  SELECT k.secret,k.accept_until INTO locked_secret,cutoff FROM app.caregiver_draft_commit_keys k WHERE k.key_id=p_key_id FOR SHARE NOWAIT;
  IF NOT FOUND OR locked_secret IS DISTINCT FROM secret THEN RAISE EXCEPTION 'REVIEW_TRUSTED_READ_KEY_INVALID' USING ERRCODE='42501'; END IF;
  IF cutoff<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_ENVELOPE_EXPIRED' USING ERRCODE='P4R02'; END IF;
  RETURN cutoff;
END $function$;
REVOKE ALL ON FUNCTION app.lock_caregiver_review_read_key(text,uuid,uuid,bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lock_caregiver_review_read_key(text,uuid,uuid,bytea) TO xiaoshuyin_app;

CREATE OR REPLACE FUNCTION app.read_caregiver_case_reviews(p_key_id text,p_payload text,p_mac bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $function$
DECLARE envelope jsonb; request jsonb; result jsonb;
BEGIN
  envelope := app.verify_caregiver_case_review_envelope(p_key_id,p_payload,p_mac,'CASE_READ');
  request := (envelope->>'requestCanonical')::jsonb;
  PERFORM 1 FROM public.plan_versions p WHERE p.id=(envelope->>'planVersionId')::uuid
    AND p.case_id=(envelope->>'caseId')::uuid AND p.family_id=public.app_family_id()
    AND p.owner_person_id=public.app_person_id() AND p.plan_format='ACTION_PLAN' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  SELECT jsonb_build_object('planVersionId',envelope->'planVersionId','items',coalesce(jsonb_agg(
    coalesce(r.case_overall_open_snapshot,r.case_overall_completed_snapshot) ORDER BY r.opened_at,r.review_id,r.version),'[]'))
    INTO result FROM public.reviews r
    WHERE r.family_id=public.app_family_id() AND r.case_id=(envelope->>'caseId')::uuid
      AND r.plan_version_id=(envelope->>'planVersionId')::uuid AND r.review_scope='CASE_OVERALL'
      AND r.reviewer_source=public.app_person_id()
      AND (r.case_overall_open_snapshot IS NOT NULL OR (request->>'view'='FULL_HISTORY' AND r.case_overall_completed_snapshot IS NOT NULL))
      AND (NOT request ? 'review' OR r.review_id=(request->'review'->>'id')::uuid);
  IF (envelope->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_SESSION_EXPIRED' USING ERRCODE='P4R01'; END IF;
  IF (envelope->>'expiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_ENVELOPE_EXPIRED' USING ERRCODE='P4R02'; END IF;
  RETURN result;
END $function$;

CREATE FUNCTION app.read_pending_caregiver_case_review(p_key_id text,p_payload text,p_mac bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $function$
DECLARE envelope jsonb; result jsonb;
BEGIN
  envelope := app.verify_caregiver_case_review_envelope(p_key_id,p_payload,p_mac,'CASE_READ');
  PERFORM 1 FROM public.plan_versions p WHERE p.id=(envelope->>'planVersionId')::uuid
    AND p.case_id=(envelope->>'caseId')::uuid AND p.family_id=public.app_family_id()
    AND p.owner_person_id=public.app_person_id() AND p.plan_format='ACTION_PLAN' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  SELECT r.case_overall_open_snapshot INTO result FROM public.reviews r
    WHERE r.case_id=(envelope->>'caseId')::uuid AND r.family_id=public.app_family_id()
      AND r.review_scope='CASE_OVERALL' AND r.completed_at IS NULL;
  IF (envelope->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_SESSION_EXPIRED' USING ERRCODE='P4R01'; END IF;
  IF (envelope->>'expiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_ENVELOPE_EXPIRED' USING ERRCODE='P4R02'; END IF;
  RETURN result;
END $function$;
REVOKE ALL ON FUNCTION app.read_pending_caregiver_case_review(text,text,bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_pending_caregiver_case_review(text,text,bytea) TO xiaoshuyin_app;

-- Derived from real composite FKs, never an affected-target list from a client.
-- A pure Formulation change has no Phone Contract/Scene edge on this baseline.
-- Evidence merely read at Review is NOT an invalidation event. 040 remains the
-- separately authorized source-event consumer, including exact A200401 refs.
CREATE FUNCTION app.caregiver_review_reassessment_targets(p_family uuid,p_case uuid,p_plan uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $function$
  WITH root AS (SELECT * FROM public.plan_versions WHERE id=p_plan AND case_id=p_case AND family_id=p_family),
  affected_plans AS (
    SELECT p.* FROM public.plan_versions p JOIN root r ON p.case_id=r.case_id AND p.family_id=r.family_id
      AND p.owner_person_id=r.owner_person_id AND p.goal_id=r.goal_id AND p.goal_version=r.goal_version
      AND p.problem_formulation_id=r.problem_formulation_id AND p.problem_formulation_version=r.problem_formulation_version
    WHERE p.status IN ('ACTIVE','PAUSED','PENDING_CONFIRMATION') AND p.review_state='CURRENT'
      AND p.plan_format='ACTION_PLAN' AND p.intervention_instance_id IS NOT NULL
  ), affected_schedules AS (
    SELECT s.* FROM public.case_followup_schedules s JOIN affected_plans p ON p.id=s.plan_version_id
      AND p.case_id=s.case_id AND p.family_id=s.family_id AND p.owner_person_id=s.owner_person_id WHERE s.status='SCHEDULED'
  ), identities AS (
    SELECT jsonb_build_object('type','FORMULATION','id',f.id,'version',f.version) AS target
      FROM public.problem_formulations f JOIN root r ON f.id=r.problem_formulation_id AND f.version=r.problem_formulation_version
        AND f.case_id=r.case_id AND f.family_id=r.family_id WHERE f.review_state='CURRENT'
    UNION ALL SELECT jsonb_build_object('type','GOAL','id',g.goal_id,'version',g.version,'storageId',g.id)
      FROM public.goals g JOIN root r ON g.goal_id=r.goal_id AND g.version=r.goal_version AND g.case_id=r.case_id AND g.family_id=r.family_id
        AND g.problem_formulation_id=r.problem_formulation_id AND g.problem_formulation_version=r.problem_formulation_version
      WHERE g.lifecycle_status='ACTIVE' AND g.confirmation_state='CONFIRMED' AND g.review_state='CURRENT'
    UNION ALL SELECT jsonb_build_object('type','PLAN_VERSION','id',p.id,'version',p.version) FROM affected_plans p
    UNION ALL SELECT DISTINCT jsonb_build_object('type','INTERVENTION_INSTANCE','id',i.id,'definitionVersion',i.intervention_definition_version)
      FROM public.intervention_instances i JOIN root r ON i.case_id=r.case_id AND i.family_id=r.family_id AND i.owner_person_id=r.owner_person_id
        AND i.goal_id=r.goal_id AND i.goal_version=r.goal_version AND i.problem_formulation_id=r.problem_formulation_id
        AND i.problem_formulation_version=r.problem_formulation_version
      WHERE i.review_state='CURRENT' AND i.scene_id='DIGITAL_USE' AND i.stream_code='FAMILY_ALLIANCE'
    UNION ALL SELECT jsonb_build_object('type','TASK','id',t.id,'planVersionId',t.plan_version_id,'position',t.position)
      FROM public.tasks t JOIN affected_plans p ON p.id=t.plan_version_id AND p.case_id=t.case_id AND p.family_id=t.family_id
        AND p.owner_person_id=t.owner_person_id WHERE t.review_state='CURRENT'
    UNION ALL SELECT jsonb_build_object('type','FOLLOWUP','id',s.id,'revision',s.schedule_revision,'planVersionId',s.plan_version_id) FROM affected_schedules s
    UNION ALL SELECT jsonb_build_object('type','JOB','id',j.id,'scheduleId',s.id,'revision',s.schedule_revision)
      FROM pgboss.job j JOIN affected_schedules s ON j.name='caregiver-followup'
        AND j.singleton_key=s.id::text||':'||s.schedule_revision::text
        AND j.data=jsonb_build_object('scheduleId',s.id,'scheduleRevision',s.schedule_revision)
      WHERE j.state IN ('created','retry','active')
  ) SELECT coalesce(jsonb_agg(target ORDER BY target->>'type',target->>'id'),'[]') FROM identities
$function$;
REVOKE ALL ON FUNCTION app.caregiver_review_reassessment_targets(uuid,uuid,uuid) FROM PUBLIC,xiaoshuyin_app;

CREATE FUNCTION app.lock_caregiver_case_review_completion(p_key_id text,p_payload text,p_mac bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $function$
DECLARE envelope jsonb; request jsonb; opened public.reviews%ROWTYPE; plan public.plan_versions%ROWTYPE; targets jsonb;
BEGIN
  envelope := app.verify_caregiver_case_review_envelope(p_key_id,p_payload,p_mac,'CASE_READ');
  request := (envelope->>'requestCanonical')::jsonb;
  IF request->'review'->'version' IS DISTINCT FROM '1'::jsonb THEN RAISE EXCEPTION 'REVIEW_OPEN_VERSION_REQUIRED' USING ERRCODE='42501'; END IF;
  SELECT r.* INTO opened FROM public.reviews r WHERE r.review_id=(request->'review'->>'id')::uuid AND r.version=1
    AND r.case_id=(envelope->>'caseId')::uuid AND r.family_id=public.app_family_id() AND r.reviewer_source=public.app_person_id()
    AND r.review_scope='CASE_OVERALL' AND r.plan_version_id=(envelope->>'planVersionId')::uuid FOR UPDATE;
  IF NOT FOUND OR opened.case_overall_open_snapshot IS NULL THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  IF opened.completed_at IS NOT NULL THEN RAISE EXCEPTION 'REVIEW_ALREADY_COMPLETE' USING ERRCODE='P4R08'; END IF;
  PERFORM 1 FROM public.cases c WHERE c.id=opened.case_id AND c.family_id=opened.family_id AND c.phase='REVIEW'
    AND c.status='OPEN' AND c.is_primary AND c.version=(envelope->>'expectedCaseVersion')::integer;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_CASE_NOT_CURRENT' USING ERRCODE='P4R06'; END IF;
  SELECT p.* INTO plan FROM public.plan_versions p WHERE p.id=opened.plan_version_id AND p.case_id=opened.case_id
    AND p.family_id=opened.family_id AND p.owner_person_id=public.app_person_id() FOR UPDATE;
  IF NOT FOUND OR plan.version<>opened.plan_version OR plan.content_hash<>opened.plan_content_hash
    OR plan.plan_format<>'ACTION_PLAN' OR plan.status NOT IN ('ACTIVE','PAUSED') OR plan.intervention_instance_id IS NULL THEN
    RAISE EXCEPTION 'REVIEW_PLAN_NOT_CURRENT' USING ERRCODE='P4R11';
  END IF;
  -- Stable original 054 order, before any protected professional acquisition.
  PERFORM 1 FROM public.plan_versions p WHERE p.case_id=plan.case_id AND p.family_id=plan.family_id
    AND p.goal_id=plan.goal_id AND p.goal_version=plan.goal_version AND p.problem_formulation_id=plan.problem_formulation_id
    AND p.problem_formulation_version=plan.problem_formulation_version AND p.status IN ('ACTIVE','PAUSED','PENDING_CONFIRMATION')
    ORDER BY p.id FOR UPDATE NOWAIT;
  PERFORM 1 FROM public.intervention_instances i WHERE i.case_id=plan.case_id AND i.family_id=plan.family_id
    AND i.goal_id=plan.goal_id AND i.goal_version=plan.goal_version AND i.problem_formulation_id=plan.problem_formulation_id
    AND i.problem_formulation_version=plan.problem_formulation_version ORDER BY i.id FOR UPDATE NOWAIT;
  PERFORM 1 FROM public.tasks t JOIN public.plan_versions p ON p.id=t.plan_version_id
    WHERE p.case_id=plan.case_id AND p.family_id=plan.family_id AND p.goal_id=plan.goal_id AND p.goal_version=plan.goal_version
      AND p.problem_formulation_id=plan.problem_formulation_id AND p.problem_formulation_version=plan.problem_formulation_version
      AND p.status IN ('ACTIVE','PAUSED','PENDING_CONFIRMATION') ORDER BY t.plan_version_id,t.position,t.id FOR UPDATE OF t NOWAIT;
  PERFORM 1 FROM public.problem_formulations f WHERE f.id=plan.problem_formulation_id AND f.version=plan.problem_formulation_version
    AND f.case_id=plan.case_id AND f.family_id=plan.family_id FOR UPDATE NOWAIT;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_BASIS_CHANGED' USING ERRCODE='P4R02'; END IF;
  PERFORM 1 FROM public.goals g WHERE g.goal_id=plan.goal_id AND g.version=plan.goal_version AND g.case_id=plan.case_id
    AND g.family_id=plan.family_id AND g.problem_formulation_id=plan.problem_formulation_id
    AND g.problem_formulation_version=plan.problem_formulation_version FOR UPDATE NOWAIT;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_BASIS_CHANGED' USING ERRCODE='P4R02'; END IF;
  PERFORM 1 FROM public.case_followup_schedules s JOIN public.plan_versions p ON p.id=s.plan_version_id
    WHERE p.case_id=plan.case_id AND p.family_id=plan.family_id AND p.goal_id=plan.goal_id AND p.goal_version=plan.goal_version
      AND p.problem_formulation_id=plan.problem_formulation_id AND p.problem_formulation_version=plan.problem_formulation_version
      AND p.status IN ('ACTIVE','PAUSED','PENDING_CONFIRMATION') ORDER BY s.plan_version_id,s.schedule_revision,s.id FOR UPDATE OF s NOWAIT;
  PERFORM 1 FROM pgboss.job j JOIN public.case_followup_schedules s ON j.name='caregiver-followup'
    AND j.singleton_key=s.id::text||':'||s.schedule_revision::text
    AND j.data=jsonb_build_object('scheduleId',s.id,'scheduleRevision',s.schedule_revision)
    JOIN public.plan_versions p ON p.id=s.plan_version_id WHERE p.case_id=plan.case_id AND p.family_id=plan.family_id
      AND p.goal_id=plan.goal_id AND p.goal_version=plan.goal_version AND p.problem_formulation_id=plan.problem_formulation_id
      AND p.problem_formulation_version=plan.problem_formulation_version AND p.status IN ('ACTIVE','PAUSED','PENDING_CONFIRMATION')
    ORDER BY s.id,s.schedule_revision,j.id FOR UPDATE OF j NOWAIT;
  targets := app.caregiver_review_reassessment_targets(plan.family_id,plan.case_id,plan.id);
  IF (envelope->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_SESSION_EXPIRED' USING ERRCODE='P4R01'; END IF;
  IF (envelope->>'expiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_ENVELOPE_EXPIRED' USING ERRCODE='P4R02'; END IF;
  RETURN targets;
END $function$;
REVOKE ALL ON FUNCTION app.lock_caregiver_case_review_completion(text,text,bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lock_caregiver_case_review_completion(text,text,bytea) TO xiaoshuyin_app;

CREATE OR REPLACE FUNCTION app.guard_review_history() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $function$
DECLARE proof app.caregiver_case_review_proofs%ROWTYPE; completed public.reviews%ROWTYPE;
BEGIN
  IF TG_OP<>'UPDATE' OR OLD.review_scope<>'CASE_OVERALL' OR OLD.version<>1 OR OLD.completed_at IS NOT NULL
    OR NEW.completed_at IS NULL OR OLD.case_overall_open_snapshot IS NULL
    OR to_jsonb(OLD)-'completed_at' IS DISTINCT FROM to_jsonb(NEW)-'completed_at' THEN
    RAISE EXCEPTION 'REVIEW_HISTORY_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  SELECT p.* INTO proof FROM app.caregiver_case_review_proofs p WHERE p.transaction_id=pg_current_xact_id()
    AND p.operation='CASE_COMPLETE_REVIEW' AND p.review_id=OLD.review_id AND p.review_version=2
    AND p.family_id=OLD.family_id AND p.case_id=OLD.case_id AND p.person_id=OLD.reviewer_source
    AND p.account_id=public.app_account_id() AND p.person_id=public.app_person_id()
    AND p.plan_version_id=OLD.plan_version_id AND p.plan_version=OLD.plan_version AND p.plan_content_hash=OLD.plan_content_hash
    AND NOT p.history_settled AND NOT p.consumed AND p.expires_at>clock_timestamp() AND p.session_expires_at>clock_timestamp() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_COMPLETION_SETTLEMENT_PROOF_REQUIRED' USING ERRCODE='23514'; END IF;
  SELECT r.* INTO completed FROM public.reviews r WHERE r.review_id=OLD.review_id AND r.version=2
    AND r.case_id=OLD.case_id AND r.family_id=OLD.family_id AND r.reviewer_source=OLD.reviewer_source
    AND r.plan_version_id=OLD.plan_version_id AND r.plan_version=OLD.plan_version AND r.plan_content_hash=OLD.plan_content_hash
    AND r.completed_at=NEW.completed_at AND r.opened_at=OLD.opened_at AND r.completed_at=proof.issued_at
    AND r.next_action=proof.action AND encode(sha256(convert_to(r.case_overall_completed_snapshot::text,'UTF8')),'hex')=proof.snapshot_digest;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_COMPLETION_SETTLEMENT_PROOF_REQUIRED' USING ERRCODE='23514'; END IF;
  UPDATE app.caregiver_case_review_proofs SET history_settled=true WHERE nonce=proof.nonce;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.guard_case_review_edge() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $function$
DECLARE proof app.caregiver_case_review_proofs%ROWTYPE;
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.phase='REVIEW' THEN RAISE EXCEPTION 'REVIEW_REQUIRES_EXECUTION' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.phase='REVIEW' AND NEW.phase IN ('EXECUTION','PLANNING','ASSESSMENT') THEN
    SELECT p.* INTO proof FROM app.caregiver_case_review_proofs p JOIN public.reviews r
      ON r.review_id=p.review_id AND r.version=2 AND r.case_id=p.case_id AND r.family_id=p.family_id
      AND r.review_scope='CASE_OVERALL' AND r.plan_version_id=p.plan_version_id AND r.plan_version=p.plan_version
      AND r.plan_content_hash=p.plan_content_hash AND r.reviewer_source=p.person_id AND r.next_action=p.action
      AND r.completed_at=p.issued_at AND encode(sha256(convert_to(r.case_overall_completed_snapshot::text,'UTF8')),'hex')=p.snapshot_digest
      JOIN public.reviews opened ON opened.review_id=r.review_id AND opened.version=1 AND opened.case_id=r.case_id
        AND opened.family_id=r.family_id AND opened.plan_version_id=r.plan_version_id AND opened.completed_at=r.completed_at
      WHERE p.transaction_id=pg_current_xact_id() AND p.case_id=OLD.id AND p.family_id=OLD.family_id
        AND p.old_version=OLD.version AND p.old_phase=OLD.phase::text AND p.new_phase=NEW.phase::text
        AND p.operation='CASE_COMPLETE_REVIEW' AND p.history_settled AND NOT p.consumed
        AND p.account_id=public.app_account_id() AND p.person_id=public.app_person_id()
        AND p.expires_at>clock_timestamp() AND p.session_expires_at>clock_timestamp() FOR UPDATE OF p;
    IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_VERIFIED_COMPLETE_PROOF_REQUIRED' USING ERRCODE='23514'; END IF;
  ELSIF NEW.phase<>'REVIEW' OR OLD.phase='REVIEW' THEN RETURN NEW;
  ELSE
    IF OLD.phase<>'EXECUTION' THEN RAISE EXCEPTION 'REVIEW_REQUIRES_EXECUTION' USING ERRCODE='23514'; END IF;
    SELECT p.* INTO proof FROM app.caregiver_case_review_proofs p JOIN public.reviews r
      ON r.review_id=p.review_id AND r.version=p.review_version AND r.case_id=p.case_id AND r.family_id=p.family_id
      AND r.review_scope='CASE_OVERALL' AND r.plan_version_id=p.plan_version_id AND r.plan_version=p.plan_version
      AND r.plan_content_hash=p.plan_content_hash AND r.case_overall_open_snapshot IS NOT NULL
      AND encode(sha256(convert_to(r.case_overall_open_snapshot::text,'UTF8')),'hex')=p.snapshot_digest
      WHERE p.transaction_id=pg_current_xact_id() AND p.case_id=OLD.id AND p.family_id=OLD.family_id
        AND p.old_version=OLD.version AND p.old_phase=OLD.phase::text AND p.new_phase=NEW.phase::text AND NOT p.consumed
        AND p.operation='CASE_OPEN_REVIEW' AND p.account_id=public.app_account_id() AND p.person_id=public.app_person_id()
        AND p.expires_at>clock_timestamp() AND p.session_expires_at>clock_timestamp() FOR UPDATE OF p;
    IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_VERIFIED_OPEN_PROOF_REQUIRED' USING ERRCODE='23514'; END IF;
  END IF;
  IF OLD.status<>'OPEN' OR NOT OLD.is_primary OR NEW.version<>OLD.version+1
    OR to_jsonb(OLD)-ARRAY['phase','version','updated_at'] IS DISTINCT FROM to_jsonb(NEW)-ARRAY['phase','version','updated_at'] THEN
    RAISE EXCEPTION 'REVIEW_VERIFIED_EDGE_PROOF_REQUIRED' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM public.accounts a JOIN public.persons p ON p.account_id=a.id WHERE a.id=proof.account_id
    AND p.id=proof.person_id AND a.status='ACTIVE' AND a.session_epoch=proof.session_epoch FOR SHARE OF a,p;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SESSION_EXPIRED' USING ERRCODE='P4R01'; END IF;
  UPDATE app.caregiver_case_review_proofs SET consumed=true WHERE nonce=proof.nonce AND NOT consumed;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_VERIFIED_EDGE_PROOF_REQUIRED' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $function$;

-- Durable, exact ADJUST lineage. A paused historical Plan alone cannot become
-- a predecessor grant, and an old confirmation cannot activate its successor.
CREATE FUNCTION app.caregiver_review_adjusted_predecessor(p_previous uuid,p_next uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.plan_versions old JOIN public.plan_versions next
      ON next.predecessor_plan_version_id=old.id AND next.version=old.version+1
      AND next.case_id=old.case_id AND next.family_id=old.family_id AND next.owner_person_id=old.owner_person_id
      AND next.goal_id=old.goal_id AND next.goal_version=old.goal_version
      AND next.problem_formulation_id=old.problem_formulation_id AND next.problem_formulation_version=old.problem_formulation_version
    JOIN public.reviews r ON r.plan_version_id=old.id AND r.plan_version=old.version AND r.plan_content_hash=old.content_hash
      AND r.case_id=old.case_id AND r.family_id=old.family_id AND r.reviewer_source=old.owner_person_id
      AND r.review_scope='CASE_OVERALL' AND r.version=2 AND r.next_action='ADJUST_PLAN' AND r.completed_at IS NOT NULL
    JOIN app.caregiver_case_review_proofs proof ON proof.review_id=r.review_id AND proof.review_version=r.version
      AND proof.operation='CASE_COMPLETE_REVIEW' AND proof.action='ADJUST_PLAN' AND proof.history_settled AND proof.consumed
      AND proof.plan_version_id=old.id AND proof.effects IS NOT NULL
    WHERE old.id=p_previous AND next.id=p_next AND old.status='PAUSED' AND old.review_state='CURRENT'
      AND old.plan_format='ACTION_PLAN' AND old.intervention_instance_id IS NOT NULL
      AND next.plan_format='ACTION_PLAN' AND next.intervention_instance_id IS NOT NULL
  )
$function$;
REVOKE ALL ON FUNCTION app.caregiver_review_adjusted_predecessor(uuid,uuid) FROM PUBLIC,xiaoshuyin_app;

DO $plan_extensions$
DECLARE source text; before text; after text;
BEGIN
  source := pg_get_functiondef('app.guard_caregiver_plan_lifecycle()'::regprocedure);
  before := $old$  IF OLD.status=NEW.status AND NEW.review_state='NEEDS_REVIEW' THEN$old$;
  after := $new$  IF OLD.status='ACTIVE' AND NEW.status='PAUSED' AND NEW.review_state=OLD.review_state
    AND EXISTS (SELECT 1 FROM app.caregiver_case_review_proofs proof
      WHERE proof.transaction_id=pg_current_xact_id() AND proof.operation='CASE_COMPLETE_REVIEW' AND proof.action='ADJUST_PLAN'
        AND proof.plan_version_id=OLD.id AND proof.plan_version=OLD.version AND proof.plan_content_hash=OLD.content_hash
        AND proof.family_id=OLD.family_id AND proof.case_id=OLD.case_id AND proof.person_id=OLD.owner_person_id
        AND proof.account_id=public.app_account_id() AND proof.person_id=public.app_person_id()
        AND proof.history_settled AND proof.consumed AND proof.effects IS NULL
        AND proof.expires_at>clock_timestamp() AND proof.session_expires_at>clock_timestamp()) THEN RETURN NEW; END IF;
  IF OLD.status='PAUSED' AND NEW.status='SUPERSEDED' AND NEW.review_state=OLD.review_state
    AND EXISTS (SELECT 1 FROM public.plan_versions next JOIN app.caregiver_plan_version_validation v ON v.plan_version_id=next.id
      WHERE next.predecessor_plan_version_id=OLD.id AND next.status='PENDING_CONFIRMATION' AND next.review_state='CURRENT'
        AND v.parent_confirmation->>'actorPersonId'=OLD.owner_person_id::text
        AND app.caregiver_review_adjusted_predecessor(OLD.id,next.id)) THEN RETURN NEW; END IF;
  IF OLD.status=NEW.status AND NEW.review_state='NEEDS_REVIEW' THEN$new$;
  IF position(before IN source)=0 OR length(source)-length(replace(source,before,''))<>length(before) THEN RAISE EXCEPTION 'T007_PLAN_LIFECYCLE_BASELINE_MISMATCH'; END IF;
  EXECUTE replace(source,before,after);

  source := pg_get_functiondef('app.commit_caregiver_plan_validation(text,text,bytea)'::regprocedure);
  before := $old$    SELECT p.* INTO previous_active FROM public.plan_versions p
      WHERE p.case_id=plan.case_id AND p.status='ACTIVE' FOR UPDATE;
    IF FOUND AND ($old$;
  after := $new$    SELECT p.* INTO previous_active FROM public.plan_versions p
      WHERE p.case_id=plan.case_id AND (p.status='ACTIVE' OR (p.status='PAUSED'
        AND p.id=plan.predecessor_plan_version_id AND app.caregiver_review_adjusted_predecessor(p.id,plan.id)))
      ORDER BY p.id FOR UPDATE;
    -- The existing T006 flow may revise an unconfirmed DRAFT before its first
    -- activation. Only the new PAUSED predecessor path requires ADJUST lineage;
    -- do not reinterpret an ordinary DRAFT predecessor as an active replacement.
    IF EXISTS(SELECT 1 FROM public.plan_versions predecessor WHERE predecessor.id=plan.predecessor_plan_version_id
      AND predecessor.status='PAUSED') AND (previous_active.id IS DISTINCT FROM plan.predecessor_plan_version_id
      OR EXISTS (SELECT 1 FROM public.plan_versions active WHERE active.case_id=plan.case_id AND active.status='ACTIVE'
        AND active.id<>plan.predecessor_plan_version_id)) THEN
      RAISE EXCEPTION 'CAREGIVER_PLAN_REPLACEMENT_SCOPE_INVALID' USING ERRCODE='P4D02';
    END IF;
    IF previous_active.id IS NOT NULL AND ($new$;
  IF position(before IN source)=0 OR length(source)-length(replace(source,before,''))<>length(before) THEN RAISE EXCEPTION 'T007_ACTIVATION_BASELINE_MISMATCH'; END IF;
  EXECUTE replace(source,before,after);
END $plan_extensions$;

CREATE OR REPLACE FUNCTION app.guard_caregiver_execution_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public,pg_temp
AS $function$
DECLARE basis public.plan_versions%ROWTYPE; task_snapshot jsonb; proof app.caregiver_case_review_proofs%ROWTYPE;
BEGIN
  SELECT p.* INTO basis FROM public.plan_versions p JOIN public.cases c ON c.id=p.case_id AND c.family_id=p.family_id
    WHERE p.id=NEW.plan_version_id AND p.case_id=NEW.case_id AND p.family_id=NEW.family_id AND p.owner_person_id=NEW.owner_person_id
      AND p.status='ACTIVE' AND p.review_state='CURRENT' AND c.phase='EXECUTION' AND c.status='OPEN' AND c.is_primary FOR SHARE OF p,c;
  IF NOT FOUND THEN RAISE EXCEPTION 'CAREGIVER_EXECUTION_PLAN_NOT_CURRENT' USING ERRCODE='23514'; END IF;
  IF TG_TABLE_NAME='tasks' THEN
    task_snapshot := basis.tasks->(NEW.position-1);
    IF task_snapshot IS NULL OR task_snapshot IS DISTINCT FROM jsonb_build_object('ownerPersonId',NEW.owner_person_id,
      'requiredCollaboratorPersonIds',NEW.required_collaborators,'action',NEW.action,'triggerOrCadence',NEW.trigger_or_cadence,
      'observationMethod',NEW.observation_method,'supportOrBarrierPlan',NEW.support_or_barrier_plan)
      OR NEW.dependency_refs IS DISTINCT FROM basis.dependency_refs OR NEW.state<>'PENDING' OR NEW.review_state<>'CURRENT' THEN
      RAISE EXCEPTION 'CAREGIVER_EXECUTION_TASK_BASIS_INVALID' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.review_id IS NULL THEN
    IF NEW.due_at IS DISTINCT FROM basis.review_at OR NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name=NEW.timezone) THEN
      RAISE EXCEPTION 'CAREGIVER_EXECUTION_SCHEDULE_BASIS_INVALID' USING ERRCODE='23514';
    END IF;
  ELSE
    SELECT p.* INTO proof FROM app.caregiver_case_review_proofs p WHERE p.transaction_id=pg_current_xact_id()
      AND p.operation='CASE_COMPLETE_REVIEW' AND p.action='CONTINUE' AND p.history_settled AND p.consumed AND p.effects IS NULL
      AND p.review_id=NEW.review_id AND p.review_version=NEW.review_version AND p.case_id=basis.case_id AND p.family_id=basis.family_id
      AND p.plan_version_id=basis.id AND p.plan_version=basis.version AND p.plan_content_hash=basis.content_hash
      AND p.account_id=public.app_account_id() AND p.person_id=basis.owner_person_id
      AND p.expires_at>clock_timestamp() AND p.session_expires_at>clock_timestamp();
    IF proof.nonce IS NULL OR NEW.schedule_revision<>(SELECT coalesce(max(s.schedule_revision),0)+1 FROM public.case_followup_schedules s WHERE s.plan_version_id=basis.id)
      OR NEW.due_at IS DISTINCT FROM (((proof.decision->>'bindingCanonical')::jsonb)->'request'->'nextReview'->>'dueAt')::timestamptz
      OR NEW.timezone IS DISTINCT FROM ((proof.decision->>'bindingCanonical')::jsonb)->'request'->'nextReview'->>'timezone'
      OR NEW.due_at<=clock_timestamp() OR NOT EXISTS(SELECT 1 FROM pg_timezone_names WHERE name=NEW.timezone)
      OR NEW.created_reason<>'CAREGIVER_REVIEW_CONTINUED' OR NEW.status<>'SCHEDULED' OR NEW.tracking_mode<>'USER_INITIATED_RETURN' THEN
      RAISE EXCEPTION 'CAREGIVER_REVIEW_SCHEDULE_PROOF_REQUIRED' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $function$;

DO $queue_extension$
DECLARE source text; before text; after text;
BEGIN
  source := pg_get_functiondef('app.guard_caregiver_followup_safety()'::regprocedure);
  before := $old$  IF activation_is_current THEN$old$;
  after := $new$   IF schedule.review_id IS NOT NULL THEN
     SELECT proof.expires_at INTO activation_deadline FROM app.caregiver_case_review_proofs proof
       WHERE proof.transaction_id=pg_current_xact_id() AND proof.operation='CASE_COMPLETE_REVIEW'
         AND proof.action='CONTINUE' AND proof.history_settled AND proof.consumed AND proof.effects IS NOT NULL
         AND proof.review_id=schedule.review_id AND proof.review_version=schedule.review_version
         AND proof.plan_version_id=plan.id AND proof.plan_version=plan.version AND proof.plan_content_hash=plan.content_hash
         AND proof.case_id=plan.case_id AND proof.family_id=plan.family_id AND proof.person_id=plan.owner_person_id
         AND proof.account_id=public.app_account_id() AND proof.person_id=public.app_person_id();
     IF NOT FOUND OR schedule_is_current IS DISTINCT FROM true OR NEW.start_after IS DISTINCT FROM schedule.due_at THEN
       RAISE EXCEPTION 'CAREGIVER_REVIEW_JOB_PROOF_REQUIRED' USING ERRCODE='23514';
     END IF;
     IF clock_timestamp()>=activation_deadline THEN RAISE EXCEPTION 'REVIEW_ENVELOPE_EXPIRED' USING ERRCODE='P4R09'; END IF;
   ELSIF activation_is_current THEN$new$;
  IF position(before IN source)=0 OR length(source)-length(replace(source,before,''))<>length(before) THEN RAISE EXCEPTION 'T007_QUEUE_BASELINE_MISMATCH'; END IF;
  EXECUTE replace(source,before,after);
END $queue_extension$;

CREATE FUNCTION app.caregiver_review_refs_valid(refs jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp
AS $function$
DECLARE ref jsonb;
BEGIN
  IF jsonb_typeof(refs) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
  FOR ref IN SELECT value FROM jsonb_array_elements(refs) LOOP
    IF jsonb_typeof(ref) IS DISTINCT FROM 'object' OR NOT ref ?& ARRAY['type','id'] OR ref-ARRAY['type','id']<>'{}'::jsonb
      OR (ref->>'type' IN ('ASSERTION','OBSERVATION','DIALOGUE_MESSAGE','CHECKIN')) IS NOT TRUE
      OR jsonb_typeof(ref->'id') IS DISTINCT FROM 'string' OR (ref->>'id')::uuid::text IS DISTINCT FROM ref->>'id' THEN RETURN false; END IF;
  END LOOP;
  RETURN NOT EXISTS(SELECT 1 FROM jsonb_array_elements(refs) AS entries(value) GROUP BY entries.value HAVING count(*)>1);
EXCEPTION WHEN data_exception THEN RETURN false;
END $function$;
REVOKE ALL ON FUNCTION app.caregiver_review_refs_valid(jsonb) FROM PUBLIC,xiaoshuyin_app;

CREATE FUNCTION app.verify_caregiver_review_completion_envelope(p_key_id text,p_payload text,p_mac bytea,p_input text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $function$
DECLARE
  protocol constant text := 'xiaoshuyin.phase4.caregiver-case-review.complete.v1';
  fields constant text[] := ARRAY['protocol','operation','transactionId','accountId','personId','familyId','caseId',
    'purpose','sessionEpoch','sessionExpiresAt','expectedCaseVersion','planVersionId','requestCanonical','requestHash',
     'idempotencyKeyHash','issuedAt','expiresAt','resultId','snapshot','decision','sourceAuthority'];
  signed_fields constant text[] := ARRAY['protocol','operation','transactionId','accountId','personId','familyId','caseId',
    'purpose','sessionEpoch','sessionExpiresAt','expectedCaseVersion','planVersionId','requestHash',
    'idempotencyKeyHash','issuedAt','expiresAt','resultId','snapshot','inputDigest'];
  result_fields constant text[] := ARRAY['state','bindingDigest','policy','criteriaDigest','release','action','actionSupport',
    'evidenceRefs','outcomeCandidate','benefits','adverseObservations','protectiveConditionObservations','uncertainty','validUntil'];
  root_key bytea; scoped_key bytea; expected_mac bytea; key_cutoff timestamptz; crypto_schema name; difference integer:=0;
  envelope jsonb; private_input jsonb; request jsonb; body jsonb; binding jsonb; result jsonb; source jsonb; field text;
  issued timestamptz; deadline timestamptz; session_deadline timestamptz; valid_publication record;
BEGIN
  IF session_user<>'xiaoshuyin_app' OR p_key_id IS NULL OR p_key_id !~ '^[a-zA-Z0-9_-]{1,64}$'
    OR p_payload IS NULL OR octet_length(convert_to(p_payload,'UTF8'))>1048576 OR octet_length(p_mac) IS DISTINCT FROM 32 THEN
    RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_REQUIRED' USING ERRCODE='42501';
  END IF;
  SELECT k.secret,k.accept_until INTO root_key,key_cutoff FROM app.caregiver_draft_commit_keys k WHERE k.key_id=p_key_id FOR SHARE;
  SELECT n.nspname INTO crypto_schema FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
    WHERE e.extname='pgcrypto' AND NOT has_schema_privilege(session_user,n.oid,'CREATE');
  IF root_key IS NULL OR key_cutoff<=clock_timestamp() OR crypto_schema IS NULL THEN
    RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_REQUIRED' USING ERRCODE='42501';
  END IF;
  EXECUTE format('SELECT %I.hmac($1,$2,$3)',crypto_schema) INTO scoped_key
    USING convert_to(protocol||':signing-key','UTF8'),root_key,'sha256'::text;
  EXECUTE format('SELECT %I.hmac($1,$2,$3)',crypto_schema) INTO expected_mac
    USING convert_to(protocol||':'||p_key_id||':'||p_payload,'UTF8'),scoped_key,'sha256'::text;
  FOR i IN 0..31 LOOP difference:=difference | (get_byte(expected_mac,i) # get_byte(p_mac,i)); END LOOP;
  IF difference<>0 THEN RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501'; END IF;
  BEGIN
    IF (p_payload IS JSON OBJECT WITH UNIQUE KEYS) IS NOT TRUE THEN RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501'; END IF;
    envelope:=p_payload::jsonb;
    -- The credential remains bounded; accepted immutable history does not.
    -- Authenticate the exact private-input bytes before parsing them, then run
    -- the same full snapshot/source/decision checks against PostgreSQL below.
    -- This is neither truncation nor a second caller-owned decision authority.
    IF NOT envelope ?& signed_fields OR envelope-signed_fields<>'{}'::jsonb
      OR jsonb_typeof(envelope->'inputDigest') IS DISTINCT FROM 'string'
      OR (envelope->>'inputDigest' ~ '^[a-f0-9]{64}$') IS NOT TRUE OR p_input IS NULL
      OR envelope->>'inputDigest' IS DISTINCT FROM encode(sha256(convert_to(p_input,'UTF8')),'hex')
      OR (p_input IS JSON OBJECT WITH UNIQUE KEYS) IS NOT TRUE THEN
      RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
    private_input:=p_input::jsonb;
    IF NOT private_input ?& ARRAY['requestCanonical','decision','sourceAuthority']
      OR private_input-ARRAY['requestCanonical','decision','sourceAuthority']<>'{}'::jsonb THEN
      RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
    envelope:=(envelope-'inputDigest')||private_input;
    IF NOT envelope ?& fields OR envelope-fields<>'{}'::jsonb OR envelope->>'protocol' IS DISTINCT FROM protocol
      OR envelope->>'operation' IS DISTINCT FROM 'CASE_COMPLETE_REVIEW' OR envelope->>'purpose' IS DISTINCT FROM 'FAMILY_MANAGEMENT'
      OR current_setting('transaction_isolation')<>'read committed' OR envelope->>'transactionId' IS DISTINCT FROM pg_current_xact_id()::text
      OR envelope->>'accountId' IS DISTINCT FROM public.app_account_id()::text OR public.app_account_id() IS NULL
      OR envelope->>'personId' IS DISTINCT FROM public.app_person_id()::text OR public.app_person_id() IS NULL
      OR envelope->>'familyId' IS DISTINCT FROM public.app_family_id()::text OR public.app_family_id() IS NULL
      OR public.app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT' THEN
      RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
    FOREACH field IN ARRAY fields LOOP
      CONTINUE WHEN field IN ('sessionEpoch','expectedCaseVersion','decision','sourceAuthority');
      IF jsonb_typeof(envelope->field) IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501'; END IF;
    END LOOP;
    FOREACH field IN ARRAY ARRAY['accountId','personId','familyId','caseId','planVersionId','resultId'] LOOP
      IF (envelope->>field)::uuid::text IS DISTINCT FROM envelope->>field THEN RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501'; END IF;
    END LOOP;
    IF uuid_extract_version((envelope->>'resultId')::uuid) IS DISTINCT FROM 7 THEN RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501'; END IF;
    FOREACH field IN ARRAY ARRAY['sessionEpoch','expectedCaseVersion'] LOOP
      IF jsonb_typeof(envelope->field) IS DISTINCT FROM 'number' OR envelope->>field !~ '^(0|[1-9][0-9]*)$'
        OR (envelope->>field)::integer<(CASE WHEN field='sessionEpoch' THEN 0 ELSE 1 END) THEN
        RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
      END IF;
    END LOOP;
    FOREACH field IN ARRAY ARRAY['requestHash','idempotencyKeyHash','snapshot'] LOOP
      IF envelope->>field !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501'; END IF;
    END LOOP;
    FOREACH field IN ARRAY ARRAY['issuedAt','expiresAt','sessionExpiresAt'] LOOP
      IF envelope->>field !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z$'
        OR NOT isfinite((envelope->>field)::timestamptz) THEN RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501'; END IF;
    END LOOP;
    issued:=(envelope->>'issuedAt')::timestamptz; deadline:=(envelope->>'expiresAt')::timestamptz;
    session_deadline:=(envelope->>'sessionExpiresAt')::timestamptz;
    IF (issued<=clock_timestamp() AND deadline>issued AND deadline-issued<=interval '30 seconds'
      AND deadline<=session_deadline AND (key_cutoff IS NULL OR deadline<=key_cutoff)) IS NOT TRUE
      OR ((envelope->>'requestCanonical') IS JSON OBJECT WITH UNIQUE KEYS) IS NOT TRUE
      OR encode(sha256(convert_to(envelope->>'requestCanonical','UTF8')),'hex') IS DISTINCT FROM envelope->>'requestHash' THEN
      RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
    request:=(envelope->>'requestCanonical')::jsonb; body:=request->'command'->'body';
    IF request IS DISTINCT FROM jsonb_build_object('familyId',envelope->'familyId','caseId',envelope->'caseId',
      'expectedCaseVersion',envelope->'expectedCaseVersion','command',jsonb_build_object('action','CASE_COMPLETE_REVIEW','body',body))
      OR body IS DISTINCT FROM (jsonb_build_object('operation','COMPLETE','planVersionId',envelope->'planVersionId',
        'review',body->'review','requestedNextAction',body->'requestedNextAction','rationale',body->'rationale','sourceRefs',body->'sourceRefs')
        || CASE WHEN body->>'requestedNextAction'='CONTINUE' THEN jsonb_build_object('nextReview',body->'nextReview') ELSE '{}'::jsonb END)
      OR body->'review' IS DISTINCT FROM jsonb_build_object('id',body->'review'->'id','version',1)
      OR jsonb_typeof(body->'review'->'id') IS DISTINCT FROM 'string'
      OR (body->'review'->>'id')::uuid::text IS DISTINCT FROM body->'review'->>'id'
      OR (body->>'requestedNextAction' IN ('CONTINUE','ADJUST_PLAN','REASSESS')) IS NOT TRUE
      OR jsonb_typeof(body->'rationale') IS DISTINCT FROM 'string' OR (body->>'rationale' ~ '\S') IS NOT TRUE
      OR app.caregiver_review_refs_valid(body->'sourceRefs') IS NOT TRUE THEN
      RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
    IF body->>'requestedNextAction'='CONTINUE' AND (body->'nextReview' IS DISTINCT FROM jsonb_build_object(
      'dueAt',body->'nextReview'->'dueAt','timezone',body->'nextReview'->'timezone')
      OR jsonb_typeof(body->'nextReview'->'dueAt') IS DISTINCT FROM 'string'
      OR jsonb_typeof(body->'nextReview'->'timezone') IS DISTINCT FROM 'string'
      OR body->'nextReview'->>'dueAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$'
      OR NOT isfinite((body->'nextReview'->>'dueAt')::timestamptz)
      OR (body->'nextReview'->>'dueAt')::timestamptz<=clock_timestamp()
      OR NOT EXISTS(SELECT 1 FROM pg_timezone_names WHERE name=body->'nextReview'->>'timezone')) THEN
      RAISE EXCEPTION 'REVIEW_NEXT_NODE_UNVERIFIED' USING ERRCODE='P4R09';
    END IF;
    IF jsonb_typeof(envelope->'decision') IS DISTINCT FROM 'object'
      OR NOT envelope->'decision' ?& ARRAY['bindingCanonical','result','targets','publicSourceIndex','publication','executionBasis']
      OR (envelope->'decision')-ARRAY['bindingCanonical','result','targets','publicSourceIndex','publication','executionBasis']<>'{}'::jsonb
      OR ((envelope->'decision'->>'bindingCanonical') IS JSON OBJECT WITH UNIQUE KEYS) IS NOT TRUE THEN
      RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
    binding:=(envelope->'decision'->>'bindingCanonical')::jsonb; result:=envelope->'decision'->'result';
    IF jsonb_typeof(result) IS DISTINCT FROM 'object' OR NOT result ?& result_fields OR result-result_fields<>'{}'::jsonb
      OR result->>'state' IS DISTINCT FROM 'PASS' OR result->'action' IS DISTINCT FROM body->'requestedNextAction'
      OR result->>'actionSupport' IS DISTINCT FROM (CASE body->>'requestedNextAction' WHEN 'CONTINUE' THEN 'UNCHANGED_PLAN'
        WHEN 'ADJUST_PLAN' THEN 'MATERIAL_PLAN_ADJUSTMENT' ELSE 'MATERIAL_FORMULATION_CHANGE' END)
      OR result->>'bindingDigest' IS DISTINCT FROM encode(sha256(convert_to(envelope->'decision'->>'bindingCanonical','UTF8')),'hex')
      OR result->>'criteriaDigest' IS DISTINCT FROM encode(sha256(convert_to(((envelope->'decision'->>'bindingCanonical')::json->'criteria')::text,'UTF8')),'hex')
      OR (result->>'outcomeCandidate' IN ('IMPROVED','NO_CHANGE','WORSENED','UNKNOWN')) IS NOT TRUE
      OR result->'release' IS DISTINCT FROM binding->'release'
      OR binding->'request' IS DISTINCT FROM body OR binding->'accountId' IS DISTINCT FROM envelope->'accountId'
      OR binding->'personId' IS DISTINCT FROM envelope->'personId' OR binding->'familyId' IS DISTINCT FROM envelope->'familyId'
      OR binding->'caseId' IS DISTINCT FROM envelope->'caseId' OR binding->'caseVersion' IS DISTINCT FROM envelope->'expectedCaseVersion'
      OR binding->'purpose' IS DISTINCT FROM envelope->'purpose' OR binding->'transactionId' IS DISTINCT FROM envelope->'transactionId'
      OR binding->'review' IS DISTINCT FROM body->'review' OR binding->'plan'->'id' IS DISTINCT FROM envelope->'planVersionId'
      OR jsonb_typeof(result->'policy') IS DISTINCT FROM 'object' OR NOT result->'policy' ?& ARRAY['key','version','contentHash']
      OR (result->'policy')-ARRAY['key','version','contentHash']<>'{}'::jsonb
      OR jsonb_typeof(result->'policy'->'key') IS DISTINCT FROM 'string' OR (result->'policy'->>'key' ~ '\S') IS NOT TRUE
      OR jsonb_typeof(result->'policy'->'version') IS DISTINCT FROM 'string' OR (result->'policy'->>'version' ~ '\S') IS NOT TRUE
      OR (result->'policy'->>'contentHash' ~ '^[a-f0-9]{64}$') IS NOT TRUE
      OR jsonb_typeof(envelope->'decision'->'targets') IS DISTINCT FROM 'array'
      OR jsonb_typeof(envelope->'decision'->'publicSourceIndex') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
    FOREACH field IN ARRAY ARRAY['evidenceRefs','benefits','adverseObservations','protectiveConditionObservations'] LOOP
      IF app.caregiver_review_refs_valid(result->field) IS NOT TRUE THEN RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501'; END IF;
    END LOOP;
    IF jsonb_array_length(result->'evidenceRefs')=0 OR jsonb_typeof(result->'uncertainty') IS DISTINCT FROM 'array'
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(result->'uncertainty') u WHERE jsonb_typeof(u)<>'string')
      OR jsonb_typeof(result->'validUntil') NOT IN ('null','string')
      OR (result->>'validUntil' IS NOT NULL AND (NOT isfinite((result->>'validUntil')::timestamptz)
        OR deadline>(result->>'validUntil')::timestamptz))
      OR EXISTS(SELECT 1 FROM jsonb_array_elements((result->'benefits')||(result->'adverseObservations')||(result->'protectiveConditionObservations')) ref
        WHERE NOT result->'evidenceRefs' @> jsonb_build_array(ref))
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(result->'evidenceRefs') ref WHERE NOT EXISTS(
        SELECT 1 FROM jsonb_array_elements(binding->'currentSources') entry WHERE entry->'ref'=ref)) THEN
      RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
    IF jsonb_typeof(envelope->'sourceAuthority') IS DISTINCT FROM 'array'
      OR jsonb_array_length(envelope->'sourceAuthority')<>jsonb_array_length(body->'sourceRefs') THEN
      RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
    FOR source IN SELECT value FROM jsonb_array_elements(envelope->'sourceAuthority') LOOP
      IF jsonb_typeof(source) IS DISTINCT FROM 'object' OR NOT source ?& ARRAY['ref','sourcePersonId','subjectPersonId','disclosureDecision','processingDecision','scopeDigest']
        OR source-ARRAY['ref','sourcePersonId','subjectPersonId','disclosureDecision','processingDecision','scopeDigest']<>'{}'::jsonb
        OR NOT body->'sourceRefs' @> jsonb_build_array(source->'ref') OR source->'sourcePersonId' IS DISTINCT FROM envelope->'personId'
        OR source->>'disclosureDecision' IS DISTINCT FROM 'ALLOW' OR (source->>'processingDecision' IN ('ALLOW','NOT_APPLICABLE')) IS NOT TRUE
        OR (source->>'scopeDigest' ~ '^[a-f0-9]{64}$') IS NOT TRUE THEN
        RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
      END IF;
    END LOOP;
  EXCEPTION WHEN data_exception THEN RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501'; END;
  PERFORM 1 FROM public.accounts a JOIN public.persons p ON p.account_id=a.id WHERE a.id=public.app_account_id()
    AND p.id=public.app_person_id() AND a.status='ACTIVE' AND a.session_epoch=(envelope->>'sessionEpoch')::integer FOR SHARE OF a,p;
  IF NOT FOUND OR session_deadline<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_SESSION_EXPIRED' USING ERRCODE='P4R01'; END IF;
  PERFORM 1 FROM public.families f JOIN public.family_members m ON m.family_id=f.id
    JOIN public.person_compliance_profiles cp ON cp.person_id=m.person_id
    WHERE f.id=public.app_family_id() AND f.created_by_person_id=public.app_person_id() AND m.person_id=public.app_person_id()
      AND cp.age_band='ADULT' AND NOT cp.minor_mode AND nullif(btrim(cp.verified_source::text),'') IS NOT NULL FOR SHARE OF f,m,cp;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  SELECT * INTO valid_publication FROM app.validate_professional_publication_use(envelope->'decision'->'publication');
  IF valid_publication.valid IS DISTINCT FROM true OR (valid_publication.valid_until IS NOT NULL AND deadline>valid_publication.valid_until)
    OR envelope->'decision'->'publication'->'proof'->>'proofId' IS DISTINCT FROM binding->'release'->>'approvalProofRef'
    OR NOT (envelope->'decision'->'publication'->'proof'->'scope'->'stages') @> '["REVIEW"]'::jsonb
    OR (body->>'requestedNextAction'='CONTINUE' AND NOT (envelope->'decision'->'publication'->'proof'->'scope'->'stages') @> '["EXECUTION"]'::jsonb) THEN
    RAISE EXCEPTION 'REVIEW_PUBLICATION_USE_UNVERIFIED' USING ERRCODE='P4R09';
  END IF;
  IF deadline<=clock_timestamp() OR key_cutoff<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_ENVELOPE_EXPIRED' USING ERRCODE='P4R09'; END IF;
  RETURN envelope;
END $function$;
REVOKE ALL ON FUNCTION app.verify_caregiver_review_completion_envelope(text,text,bytea,text) FROM PUBLIC,xiaoshuyin_app;

CREATE FUNCTION app.propagate_caregiver_review_reassessment(p_nonce uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $function$
DECLARE proof app.caregiver_case_review_proofs%ROWTYPE; targets jsonb; target jsonb; effects jsonb:='[]'; changed integer;
  binding jsonb; dependency jsonb;
BEGIN
  SELECT p.* INTO proof FROM app.caregiver_case_review_proofs p WHERE p.nonce=p_nonce AND p.transaction_id=pg_current_xact_id()
    AND p.operation='CASE_COMPLETE_REVIEW' AND p.action='REASSESS' AND p.history_settled AND p.consumed AND p.effects IS NULL
    AND p.account_id=public.app_account_id() AND p.person_id=public.app_person_id() AND p.family_id=public.app_family_id()
    AND p.expires_at>clock_timestamp() AND p.session_expires_at>clock_timestamp() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_REASSESSMENT_PROOF_REQUIRED' USING ERRCODE='42501'; END IF;
  binding:=(proof.decision->>'bindingCanonical')::jsonb;
  targets:=app.caregiver_review_reassessment_targets(proof.family_id,proof.case_id,proof.plan_version_id);
  IF targets IS DISTINCT FROM proof.decision->'targets' THEN RAISE EXCEPTION 'REVIEW_AFFECTED_SET_CHANGED' USING ERRCODE='P4R09'; END IF;
  dependency:=jsonb_build_object('type','PROBLEM_FORMULATION','id',binding->'snapshot'->'formulationSnapshot'->'id',
    'version',binding->'snapshot'->'formulationSnapshot'->'version');
  INSERT INTO app.dependency_review_propagation_authority(backend_pid,transaction_id) VALUES(pg_backend_pid(),pg_current_xact_id());
  FOR target IN SELECT value FROM jsonb_array_elements(targets) ORDER BY value->>'type',value->>'id' LOOP
    CASE target->>'type'
      WHEN 'FORMULATION' THEN
        UPDATE public.problem_formulations SET review_state='NEEDS_REVIEW' WHERE id=(target->>'id')::uuid
          AND version=(target->>'version')::integer AND case_id=proof.case_id AND family_id=proof.family_id AND review_state='CURRENT';
      WHEN 'GOAL' THEN
        UPDATE public.goals SET review_state='NEEDS_REVIEW' WHERE id=(target->>'storageId')::uuid AND goal_id=(target->>'id')::uuid
          AND version=(target->>'version')::integer AND case_id=proof.case_id AND family_id=proof.family_id
          AND lifecycle_status='ACTIVE' AND confirmation_state='CONFIRMED' AND review_state='CURRENT';
        IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_AFFECTED_WRITE_MISMATCH' USING ERRCODE='P4R09'; END IF;
        INSERT INTO public.business_audit_events(family_id,actor_account_id,event_type,resource_type,resource_id,metadata)
          VALUES(proof.family_id,proof.account_id,'GOAL_REVIEW_STATE_CHANGED','GOAL',(target->>'id')::uuid,
            jsonb_build_object('goalId',target->'id','goalVersion',target->'version','caseId',proof.case_id,
              'fromReviewState','CURRENT','toReviewState','NEEDS_REVIEW','reason','MATERIAL_FORMULATION_CHANGE','dependency',dependency));
      WHEN 'INTERVENTION_INSTANCE' THEN
        UPDATE public.intervention_instances SET review_state='NEEDS_REVIEW' WHERE id=(target->>'id')::uuid
          AND case_id=proof.case_id AND family_id=proof.family_id AND review_state='CURRENT';
      WHEN 'PLAN_VERSION' THEN
        UPDATE public.plan_versions SET review_state='NEEDS_REVIEW' WHERE id=(target->>'id')::uuid AND version=(target->>'version')::integer
          AND case_id=proof.case_id AND family_id=proof.family_id AND review_state='CURRENT';
      WHEN 'TASK' THEN
        UPDATE public.tasks SET review_state='NEEDS_REVIEW',state=CASE WHEN state IN ('PENDING','IN_PROGRESS','PARTIAL','NOT_EXECUTED') THEN 'PAUSED' ELSE state END
          WHERE id=(target->>'id')::uuid AND plan_version_id=(target->>'planVersionId')::uuid AND position=(target->>'position')::integer
            AND case_id=proof.case_id AND family_id=proof.family_id AND review_state='CURRENT';
      WHEN 'FOLLOWUP' THEN
        UPDATE public.case_followup_schedules SET status='CANCELLED',cancelled_at=clock_timestamp() WHERE id=(target->>'id')::uuid
          AND schedule_revision=(target->>'revision')::integer AND case_id=proof.case_id AND family_id=proof.family_id AND status='SCHEDULED';
      WHEN 'JOB' THEN
        UPDATE pgboss.job SET state='cancelled',completed_on=clock_timestamp() WHERE id=(target->>'id')::uuid
          AND name='caregiver-followup' AND singleton_key=(target->>'scheduleId')||':'||(target->>'revision')
          AND data=jsonb_build_object('scheduleId',target->'scheduleId','scheduleRevision',target->'revision') AND state IN ('created','retry','active');
      ELSE RAISE EXCEPTION 'REVIEW_AFFECTED_CONSUMER_UNAVAILABLE' USING ERRCODE='P4R09';
    END CASE;
    GET DIAGNOSTICS changed=ROW_COUNT;
    IF changed<>1 THEN RAISE EXCEPTION 'REVIEW_AFFECTED_WRITE_MISMATCH' USING ERRCODE='P4R09'; END IF;
    effects:=effects||jsonb_build_array(target||jsonb_build_object('effect',CASE WHEN target->>'type' IN ('FOLLOWUP','JOB') THEN 'CANCELLED' ELSE 'NEEDS_REVIEW' END));
  END LOOP;
  DELETE FROM app.dependency_review_propagation_authority WHERE backend_pid=pg_backend_pid() AND transaction_id=pg_current_xact_id();
  RETURN effects;
END $function$;
REVOKE ALL ON FUNCTION app.propagate_caregiver_review_reassessment(uuid) FROM PUBLIC,xiaoshuyin_app;

CREATE FUNCTION app.complete_caregiver_case_review(p_key_id text,p_payload text,p_mac bytea,p_input text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $function$
<<complete_command>>
DECLARE envelope jsonb; body jsonb; binding jsonb; decision jsonb; result jsonb; snapshot jsonb; public_index jsonb; refs jsonb;
  kase public.cases%ROWTYPE; opened public.reviews%ROWTYPE; plan public.plan_versions%ROWTYPE;
  goal public.goals%ROWTYPE; formulation public.problem_formulations%ROWTYPE; selected public.intervention_instances%ROWTYPE;
  validation app.caregiver_plan_version_validation%ROWTYPE; proof_nonce uuid; next_phase text; effects jsonb:='[]'; schedule jsonb:=NULL;
  issued timestamptz; next_due timestamptz; next_id uuid; next_revision integer; affected jsonb; changed integer;
BEGIN
  envelope:=app.verify_caregiver_review_completion_envelope(p_key_id,p_payload,p_mac,p_input);
  body:=((envelope->>'requestCanonical')::jsonb)->'command'->'body'; decision:=envelope->'decision';
  binding:=(decision->>'bindingCanonical')::jsonb; result:=decision->'result'; issued:=(envelope->>'issuedAt')::timestamptz;
  SELECT c.* INTO kase FROM public.cases c WHERE c.id=(envelope->>'caseId')::uuid AND c.family_id=public.app_family_id() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  IF kase.status='SAFETY_HOLD' THEN RAISE EXCEPTION 'REVIEW_SAFETY_HOLD' USING ERRCODE='P4R05'; END IF;
  IF kase.status<>'OPEN' OR NOT kase.is_primary OR kase.phase<>'REVIEW' THEN RAISE EXCEPTION 'REVIEW_CASE_NOT_CURRENT' USING ERRCODE='P4R06'; END IF;
  IF kase.version<>(envelope->>'expectedCaseVersion')::integer THEN RAISE EXCEPTION 'REVIEW_STALE_CASE_VERSION' USING ERRCODE='P4R07'; END IF;
  SELECT r.* INTO opened FROM public.reviews r WHERE r.review_id=(body->'review'->>'id')::uuid AND r.version=1
    AND r.case_id=kase.id AND r.family_id=kase.family_id AND r.review_scope='CASE_OVERALL' AND r.reviewer_source=public.app_person_id()
    AND r.plan_version_id=(envelope->>'planVersionId')::uuid FOR UPDATE;
  IF NOT FOUND OR opened.case_overall_open_snapshot IS NULL THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  IF opened.completed_at IS NOT NULL OR EXISTS(SELECT 1 FROM public.reviews r WHERE r.review_id=opened.review_id AND r.version>1) THEN
    RAISE EXCEPTION 'REVIEW_ALREADY_COMPLETE' USING ERRCODE='P4R08';
  END IF;
  IF binding->'snapshot' IS DISTINCT FROM opened.case_overall_open_snapshot
    OR envelope->>'snapshot' IS DISTINCT FROM encode(sha256(convert_to(opened.case_overall_open_snapshot::text,'UTF8')),'hex') THEN
    RAISE EXCEPTION 'REVIEW_BASIS_CHANGED' USING ERRCODE='P4R02';
  END IF;
  SELECT p.* INTO plan FROM public.plan_versions p WHERE p.id=opened.plan_version_id AND p.case_id=kase.id AND p.family_id=kase.family_id
    AND p.owner_person_id=public.app_person_id() AND p.plan_format='ACTION_PLAN' FOR UPDATE;
  IF NOT FOUND OR plan.version<>opened.plan_version OR plan.content_hash<>opened.plan_content_hash
    OR binding->'plan' IS DISTINCT FROM jsonb_build_object('id',plan.id,'version',plan.version,'contentHash',plan.content_hash)
    OR plan.status NOT IN ('ACTIVE','PAUSED') OR plan.intervention_instance_id IS NULL THEN
    RAISE EXCEPTION 'REVIEW_PLAN_NOT_CURRENT' USING ERRCODE='P4R11';
  END IF;
  SELECT i.* INTO selected FROM public.intervention_instances i JOIN public.plan_version_interventions link ON link.intervention_instance_id=i.id
    WHERE i.id=plan.intervention_instance_id AND link.plan_version_id=plan.id AND link.position=1 AND i.case_id=kase.id AND i.family_id=kase.family_id
      AND i.owner_person_id=plan.owner_person_id AND i.goal_id=plan.goal_id AND i.goal_version=plan.goal_version
      AND i.problem_formulation_id=plan.problem_formulation_id AND i.problem_formulation_version=plan.problem_formulation_version
      AND i.scene_id='DIGITAL_USE' AND i.stream_code='FAMILY_ALLIANCE'
      AND NOT EXISTS(SELECT 1 FROM public.plan_version_interventions extra WHERE extra.plan_version_id=plan.id AND extra.position<>1) FOR UPDATE OF i;
  IF NOT FOUND OR result->'release' IS DISTINCT FROM jsonb_build_object('definitionId',selected.intervention_definition_id,
    'definitionVersion',selected.intervention_definition_version,'contentHash',selected.intervention_definition_hash,
    'scenePackageVersion',selected.scene_package_version,'approvalProofRef',selected.eligibility_result->'approvalProofRef',
    'approvalArtifactIdentity',selected.eligibility_result->'approvalArtifactIdentity') THEN
    RAISE EXCEPTION 'REVIEW_RELEASE_BASIS_CHANGED' USING ERRCODE='P4R09';
  END IF;
  PERFORM 1 FROM public.intervention_definitions d WHERE d.id=selected.intervention_definition_id AND d.version=selected.intervention_definition_version
    AND d.content_hash=selected.intervention_definition_hash AND d.review_window_and_criteria=binding->'criteria'
    AND d.review_window_and_criteria->'criteria'=to_jsonb(plan.review_conditions);
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_CRITERIA_UNVERIFIED' USING ERRCODE='P4R09'; END IF;
  SELECT f.* INTO formulation FROM public.problem_formulations f WHERE f.id=plan.problem_formulation_id AND f.version=plan.problem_formulation_version
    AND f.case_id=kase.id AND f.family_id=kase.family_id AND f.status='CONFIRMED'
    AND NOT EXISTS(SELECT 1 FROM public.problem_formulations newer WHERE newer.case_id=f.case_id AND newer.version>f.version) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_BASIS_CHANGED' USING ERRCODE='P4R02'; END IF;
  SELECT g.* INTO goal FROM public.goals g WHERE g.goal_id=plan.goal_id AND g.version=plan.goal_version AND g.case_id=kase.id AND g.family_id=kase.family_id
    AND g.problem_formulation_id=formulation.id AND g.problem_formulation_version=formulation.version AND g.lifecycle_status='ACTIVE'
    AND g.confirmation_state='CONFIRMED' AND g.saved_by_person_id=public.app_person_id() AND g.confirmed_by_person_id=public.app_person_id() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  SELECT v.* INTO validation FROM app.caregiver_plan_version_validation v WHERE v.plan_version_id=plan.id AND v.case_id=kase.id
    AND v.family_id=kase.family_id AND v.owner_person_id=public.app_person_id() FOR SHARE;
  IF NOT FOUND OR validation.parent_confirmation IS DISTINCT FROM opened.case_overall_open_snapshot->'planSnapshot'->'confirmation'
    OR validation.validation_result->>'answer' IS DISTINCT FROM 'CAN_EXECUTE' OR validation.validation_result->>'outcome' IS DISTINCT FROM 'READY_TO_CONFIRM'
    OR binding->'currentValidity' IS DISTINCT FROM jsonb_build_object('plan',plan.review_state,'intervention',selected.review_state,
      'goal',goal.review_state,'formulation',formulation.review_state)
    OR jsonb_array_length(plan.tasks)=0 OR (SELECT count(*) FROM public.tasks t WHERE t.plan_version_id=plan.id AND t.case_id=kase.id AND t.family_id=kase.family_id)<>jsonb_array_length(plan.tasks)
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(plan.tasks) t WHERE t->>'ownerPersonId' IS DISTINCT FROM plan.owner_person_id::text
      OR t->'requiredCollaboratorPersonIds' IS DISTINCT FROM '[]'::jsonb) THEN RAISE EXCEPTION 'REVIEW_BASIS_CHANGED' USING ERRCODE='P4R02'; END IF;
  affected:=app.caregiver_review_reassessment_targets(kase.family_id,kase.id,plan.id);
  IF affected IS DISTINCT FROM decision->'targets' THEN RAISE EXCEPTION 'REVIEW_AFFECTED_SET_CHANGED' USING ERRCODE='P4R09'; END IF;
  SELECT coalesce(jsonb_agg(entry->'ref' ORDER BY entry->'ref'->>'type',entry->'ref'->>'id'),'[]') INTO refs FROM jsonb_array_elements(binding->'currentSources') entry;
  IF app.caregiver_review_source_index(kase.id,plan.id,refs) IS DISTINCT FROM binding->'currentSources' THEN RAISE EXCEPTION 'REVIEW_SOURCE_SCOPE_CHANGED' USING ERRCODE='P4R04'; END IF;
  -- Preserve all original source metadata. Add only sources disclosed by the
  -- result fields, not independently redactable completion reasons.
  WITH public_refs AS (SELECT DISTINCT ref FROM jsonb_array_elements((result->'benefits')||(result->'adverseObservations')||(result->'protectiveConditionObservations')) ref),
  entries AS (
    SELECT entry FROM jsonb_array_elements(opened.case_overall_open_snapshot->'sourceIndex') entry
    UNION ALL SELECT entry FROM jsonb_array_elements(binding->'currentSources') entry
      WHERE EXISTS(SELECT 1 FROM public_refs r WHERE r.ref=entry->'ref') AND NOT EXISTS(
        SELECT 1 FROM jsonb_array_elements(opened.case_overall_open_snapshot->'sourceIndex') old WHERE old->'ref'=entry->'ref')
  ) SELECT coalesce(jsonb_agg(entry ORDER BY entry->'ref'->>'type',entry->'ref'->>'id'),'[]') INTO public_index FROM entries;
  IF public_index IS DISTINCT FROM decision->'publicSourceIndex' THEN RAISE EXCEPTION 'REVIEW_DISCLOSURE_BASIS_CHANGED' USING ERRCODE='P4R04'; END IF;
  IF body->>'requestedNextAction'='CONTINUE' THEN
    IF plan.status<>'ACTIVE' OR plan.review_state<>'CURRENT' OR selected.review_state<>'CURRENT' OR goal.review_state<>'CURRENT'
      OR formulation.review_state<>'CURRENT' OR EXISTS(SELECT 1 FROM public.plan_versions newer WHERE newer.case_id=plan.case_id AND newer.version>plan.version)
      OR EXISTS(SELECT 1 FROM public.tasks t WHERE t.plan_version_id=plan.id AND (t.review_state<>'CURRENT' OR t.state IN ('PAUSED','CANCELLED')))
      OR decision->'executionBasis'->>'digest' IS DISTINCT FROM validation.validation_basis->>'digest' THEN
      RAISE EXCEPTION 'REVIEW_CONTINUE_PLAN_NOT_CURRENT' USING ERRCODE='P4R11';
    END IF;
  ELSIF body->>'requestedNextAction'='REASSESS' THEN
    IF NOT affected @> jsonb_build_array(jsonb_build_object('type','FORMULATION','id',formulation.id,'version',formulation.version))
      OR NOT affected @> jsonb_build_array(jsonb_build_object('type','GOAL','id',goal.goal_id,'version',goal.version,'storageId',goal.id))
      OR NOT affected @> jsonb_build_array(jsonb_build_object('type','PLAN_VERSION','id',plan.id,'version',plan.version)) THEN
      RAISE EXCEPTION 'REVIEW_REASSESSMENT_TARGET_UNAVAILABLE' USING ERRCODE='P4R09';
    END IF;
  END IF;
  snapshot:=(opened.case_overall_open_snapshot-'assessmentStatus')||jsonb_build_object('version',2,'caseVersion',kase.version+1,
    'completedAt',to_char(issued AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'nextAction',body->'requestedNextAction',
    'completionBasis',jsonb_build_object('rationale',body->'rationale','sourceRefs',body->'sourceRefs'),'sourceIndex',public_index,
    'benefits',result->'benefits','adverseObservations',result->'adverseObservations',
    'protectiveConditionObservations',result->'protectiveConditionObservations','uncertainty',result->'uncertainty');
  next_phase:=CASE body->>'requestedNextAction' WHEN 'CONTINUE' THEN 'EXECUTION' WHEN 'ADJUST_PLAN' THEN 'PLANNING' ELSE 'ASSESSMENT' END;
  INSERT INTO app.caregiver_case_review_proofs(transaction_id,account_id,person_id,session_epoch,session_expires_at,family_id,case_id,
    old_version,old_phase,new_phase,plan_version_id,plan_version,plan_content_hash,review_id,review_version,snapshot_digest,operation,
    request_hash,idempotency_key_hash,issued_at,expires_at,action,decision,key_id)
    VALUES(pg_current_xact_id(),public.app_account_id(),public.app_person_id(),(envelope->>'sessionEpoch')::integer,
      (envelope->>'sessionExpiresAt')::timestamptz,kase.family_id,kase.id,kase.version,'REVIEW',next_phase,plan.id,plan.version,plan.content_hash,
      opened.review_id,2,encode(sha256(convert_to(snapshot::text,'UTF8')),'hex'),'CASE_COMPLETE_REVIEW',envelope->>'requestHash',envelope->>'idempotencyKeyHash',
      issued,(envelope->>'expiresAt')::timestamptz,body->>'requestedNextAction',decision,p_key_id) RETURNING nonce INTO proof_nonce;
  INSERT INTO public.reviews(id,review_id,version,family_id,case_id,review_scope,plan_version_id,plan_version,plan_content_hash,
    baseline_refs,checkin_refs,protective_condition_observations,benefit_observations,adverse_observations,outcome_candidate,
    uncertainty,next_action,reviewer_source,opened_at,completed_at,case_overall_completed_snapshot)
    VALUES((envelope->>'resultId')::uuid,opened.review_id,2,kase.family_id,kase.id,'CASE_OVERALL',plan.id,plan.version,plan.content_hash,
      opened.baseline_refs,opened.checkin_refs,result->'protectiveConditionObservations',result->'benefits',result->'adverseObservations',result->>'outcomeCandidate',
      result->'uncertainty',body->>'requestedNextAction',opened.reviewer_source,opened.opened_at,issued,snapshot);
  UPDATE public.reviews SET completed_at=issued WHERE id=opened.id AND completed_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_ALREADY_COMPLETE' USING ERRCODE='P4R08'; END IF;
  UPDATE public.cases SET phase=next_phase::public.case_phase,version=version+1,updated_at=clock_timestamp() WHERE id=kase.id AND family_id=kase.family_id
    AND version=kase.version AND phase='REVIEW' AND status='OPEN' AND is_primary;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_CASE_NOT_CURRENT' USING ERRCODE='P4R06'; END IF;
  CASE body->>'requestedNextAction'
    WHEN 'CONTINUE' THEN
      next_due:=(body->'nextReview'->>'dueAt')::timestamptz;
      SELECT coalesce(max(s.schedule_revision),0)+1 INTO next_revision FROM public.case_followup_schedules s WHERE s.plan_version_id=plan.id;
      INSERT INTO public.case_followup_schedules(case_id,family_id,plan_version_id,owner_person_id,schedule_revision,node_type,due_at,timezone,
        tracking_mode,status,created_reason,review_id,review_version)
        VALUES(kase.id,kase.family_id,plan.id,plan.owner_person_id,next_revision,'REVIEW',next_due,body->'nextReview'->>'timezone',
          'USER_INITIATED_RETURN','SCHEDULED','CAREGIVER_REVIEW_CONTINUED',opened.review_id,2) RETURNING id,due_at INTO next_id,next_due;
      schedule:=jsonb_build_object('id',next_id,'revision',next_revision,'dueAt',to_char(next_due AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
      effects:=jsonb_build_array(jsonb_build_object('type','FOLLOWUP','id',next_id,'revision',next_revision,'effect','CREATED'));
    WHEN 'ADJUST_PLAN' THEN
      IF plan.status='ACTIVE' THEN UPDATE public.plan_versions SET status='PAUSED' WHERE id=plan.id AND status='ACTIVE';
        IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_ADJUST_PLAN_CHANGED' USING ERRCODE='P4R09'; END IF;
      END IF;
      effects:=jsonb_build_array(jsonb_build_object('type','PLAN_VERSION','id',plan.id,'version',plan.version,'effect','PAUSED'));
      FOR refs IN SELECT to_jsonb(t) FROM public.tasks t WHERE t.plan_version_id=plan.id AND t.case_id=kase.id AND t.family_id=kase.family_id
        AND t.state IN ('PENDING','IN_PROGRESS','PARTIAL','NOT_EXECUTED') ORDER BY t.position,t.id LOOP
        UPDATE public.tasks SET state='PAUSED' WHERE id=(refs->>'id')::uuid AND state=refs->>'state';
        IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_ADJUST_TASK_CHANGED' USING ERRCODE='P4R09'; END IF;
        effects:=effects||jsonb_build_array(jsonb_build_object('type','TASK','id',refs->'id','position',refs->'position','planVersionId',plan.id,'effect','PAUSED'));
      END LOOP;
      -- OPEN already cancelled the original exact schedules/jobs. Cancel only
      -- remaining live work for this Plan and retain old timestamps verbatim.
      UPDATE public.case_followup_schedules SET status='CANCELLED',cancelled_at=clock_timestamp() WHERE plan_version_id=plan.id AND case_id=kase.id AND family_id=kase.family_id AND status='SCHEDULED';
      UPDATE pgboss.job j SET state='cancelled',completed_on=clock_timestamp() FROM public.case_followup_schedules s
        WHERE s.plan_version_id=plan.id AND s.case_id=kase.id AND s.family_id=kase.family_id AND j.name='caregiver-followup'
          AND j.singleton_key=s.id::text||':'||s.schedule_revision::text AND j.data=jsonb_build_object('scheduleId',s.id,'scheduleRevision',s.schedule_revision)
          AND j.state IN ('created','retry','active');
    WHEN 'REASSESS' THEN effects:=app.propagate_caregiver_review_reassessment(proof_nonce);
  END CASE;
  UPDATE app.caregiver_case_review_proofs SET effects=complete_command.effects WHERE nonce=proof_nonce;
  INSERT INTO public.business_audit_events(family_id,actor_account_id,event_type,resource_type,resource_id,metadata)
    VALUES(kase.family_id,public.app_account_id(),'CAREGIVER_REVIEW_COMPLETED','CASE',kase.id,
      jsonb_build_object('reviewId',opened.review_id,'reviewVersion',2,'planVersionId',plan.id,'planVersion',plan.version,
        'planContentHash',plan.content_hash,'fromPhase','REVIEW','toPhase',next_phase,'caseVersion',kase.version+1,
        'nextAction',body->'requestedNextAction','effects',effects));
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_COMPLETION_AUDIT_WRITE_MISMATCH' USING ERRCODE='P4R09'; END IF;
  IF (envelope->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_SESSION_EXPIRED' USING ERRCODE='P4R01'; END IF;
  IF (envelope->>'expiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_ENVELOPE_EXPIRED' USING ERRCODE='P4R09'; END IF;
  RETURN jsonb_build_object('snapshot',snapshot,'schedule',schedule,'effects',effects);
END $function$;
REVOKE ALL ON FUNCTION app.complete_caregiver_case_review(text,text,bytea,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.complete_caregiver_case_review(text,text,bytea,text) TO xiaoshuyin_app;

CREATE FUNCTION app.require_caregiver_review_completion_settlement() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $function$
DECLARE proof app.caregiver_case_review_proofs%ROWTYPE; snapshot jsonb;
BEGIN
  SELECT p.* INTO STRICT proof FROM app.caregiver_case_review_proofs p WHERE p.nonce=NEW.nonce;
  IF NOT proof.history_settled OR NOT proof.consumed OR proof.effects IS NULL OR jsonb_array_length(proof.effects)=0 THEN
    RAISE EXCEPTION 'REVIEW_ATOMIC_COMPLETION_REQUIRED' USING ERRCODE='23514';
  END IF;
  SELECT r.case_overall_completed_snapshot INTO snapshot FROM public.reviews r JOIN public.reviews opened ON opened.review_id=r.review_id AND opened.version=1
    WHERE r.review_id=proof.review_id AND r.version=2 AND r.case_id=proof.case_id AND r.family_id=proof.family_id AND r.reviewer_source=proof.person_id
      AND r.plan_version_id=proof.plan_version_id AND r.plan_version=proof.plan_version AND r.plan_content_hash=proof.plan_content_hash
      AND r.completed_at=proof.issued_at AND opened.completed_at=r.completed_at
      AND encode(sha256(convert_to(r.case_overall_completed_snapshot::text,'UTF8')),'hex')=proof.snapshot_digest;
  IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM public.cases c WHERE c.id=proof.case_id AND c.family_id=proof.family_id
    AND c.version=proof.old_version+1 AND c.phase::text=proof.new_phase AND c.status='OPEN' AND c.is_primary)
    OR NOT EXISTS(SELECT 1 FROM public.idempotency_keys receipt WHERE receipt.actor_account_id=proof.account_id
      AND receipt.command_type='CASE_COMPLETE_REVIEW' AND receipt.request_hash=proof.request_hash AND receipt.response_status=200
      AND receipt.response_body=snapshot AND encode(sha256(convert_to(to_jsonb(receipt.idempotency_key)::text,'UTF8')),'hex')=proof.idempotency_key_hash) THEN
    RAISE EXCEPTION 'REVIEW_ATOMIC_RECEIPT_REQUIRED' USING ERRCODE='23514';
  END IF;
  IF proof.action='CONTINUE' AND NOT EXISTS(
    SELECT 1 FROM public.case_followup_schedules s JOIN pgboss.job j ON j.name='caregiver-followup' AND j.state='created'
      AND j.singleton_key=s.id::text||':'||s.schedule_revision::text AND j.data=jsonb_build_object('scheduleId',s.id,'scheduleRevision',s.schedule_revision)
      AND j.start_after=s.due_at AND j.xmin=pg_current_xact_id()::xid
    WHERE s.review_id=proof.review_id AND s.review_version=2 AND s.plan_version_id=proof.plan_version_id
      AND s.case_id=proof.case_id AND s.family_id=proof.family_id AND s.owner_person_id=proof.person_id
      AND s.status='SCHEDULED' AND s.xmin=pg_current_xact_id()::xid
  ) THEN RAISE EXCEPTION 'REVIEW_ATOMIC_FOLLOWUP_JOB_REQUIRED' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.business_audit_events audit WHERE audit.family_id=proof.family_id
    AND audit.actor_account_id=proof.account_id AND audit.event_type='CAREGIVER_REVIEW_COMPLETED'
    AND audit.resource_type='CASE' AND audit.resource_id=proof.case_id AND audit.xmin=pg_current_xact_id()::xid
    AND audit.metadata=jsonb_build_object('reviewId',proof.review_id,'reviewVersion',2,'planVersionId',proof.plan_version_id,
      'planVersion',proof.plan_version,'planContentHash',proof.plan_content_hash,'fromPhase','REVIEW','toPhase',proof.new_phase,
      'caseVersion',proof.old_version+1,'nextAction',proof.action,'effects',proof.effects)) THEN
    RAISE EXCEPTION 'REVIEW_ATOMIC_AUDIT_REQUIRED' USING ERRCODE='P4R09';
  END IF;
  IF proof.session_expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_SESSION_EXPIRED' USING ERRCODE='P4R01'; END IF;
  IF proof.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_ENVELOPE_EXPIRED' USING ERRCODE='P4R09'; END IF;
  PERFORM 1 FROM public.accounts a WHERE a.id=proof.account_id AND a.status='ACTIVE' AND a.session_epoch=proof.session_epoch;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SESSION_EXPIRED' USING ERRCODE='P4R01'; END IF;
  RETURN NULL;
END $function$;
REVOKE ALL ON FUNCTION app.require_caregiver_review_completion_settlement() FROM PUBLIC,xiaoshuyin_app;
CREATE CONSTRAINT TRIGGER caregiver_review_requires_atomic_settlement
  AFTER INSERT ON app.caregiver_case_review_proofs DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN(NEW.operation='CASE_COMPLETE_REVIEW') EXECUTE FUNCTION app.require_caregiver_review_completion_settlement();

-- Preserve the owner-only policies and all existing public signatures/grants.
REVOKE ALL ON public.reviews,app.caregiver_case_review_proofs FROM PUBLIC,xiaoshuyin_app;
