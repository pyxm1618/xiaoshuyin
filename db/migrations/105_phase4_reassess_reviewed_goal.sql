-- T007 RG02–03: preserve the 076 writer and its ACL, changing only REASSESS membership and queue verification.
CREATE OR REPLACE FUNCTION app.complete_caregiver_case_review(p_key_id text,p_payload text,p_mac bytea,p_input text)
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
      -- The exact confirmed row was independently locked and checked above.
      -- Only a CURRENT goal still needs a write and its corresponding audit.
      OR (CASE goal.review_state
        WHEN 'CURRENT' THEN affected @> jsonb_build_array(jsonb_build_object('type','GOAL','id',goal.goal_id,'version',goal.version,'storageId',goal.id))
        WHEN 'NEEDS_REVIEW' THEN NOT affected @> '[{"type":"GOAL"}]'::jsonb
        ELSE false
      END) IS NOT TRUE
      OR NOT affected @> jsonb_build_array(jsonb_build_object('type','PLAN_VERSION','id',plan.id,'version',plan.version)) THEN
      RAISE EXCEPTION 'REVIEW_REASSESSMENT_TARGET_UNAVAILABLE' USING ERRCODE='P4R09';
    END IF;

    -- 076 selects JOBs by exact payload. Start independently at the protected
    -- plan so a missing or malformed queue row cannot disappear from both sets.
    IF EXISTS (
      WITH schedules AS (
        SELECT s.* FROM public.plan_versions r
        JOIN public.plan_versions p ON p.case_id=r.case_id AND p.family_id=r.family_id
          AND p.owner_person_id=r.owner_person_id AND p.goal_id=r.goal_id AND p.goal_version=r.goal_version
          AND p.problem_formulation_id=r.problem_formulation_id AND p.problem_formulation_version=r.problem_formulation_version
        JOIN public.case_followup_schedules s ON s.plan_version_id=p.id AND s.case_id=p.case_id
          AND s.family_id=p.family_id AND s.owner_person_id=p.owner_person_id
        WHERE r.id=plan.id AND p.status IN ('ACTIVE','PAUSED','PENDING_CONFIRMATION') AND p.review_state='CURRENT'
          AND p.plan_format='ACTION_PLAN' AND p.intervention_instance_id IS NOT NULL AND s.status='SCHEDULED'
      ), jobs AS (
        SELECT s.id AS schedule_id,s.schedule_revision,j.id,j.state IN ('created','retry','active') AS live,
          j.policy='exclusive' AND j.start_after=s.due_at
          AND j.data=jsonb_build_object('scheduleId',s.id,'scheduleRevision',s.schedule_revision) AS exact,
          j.state IN ('completed','cancelled','failed') AS terminal
        FROM schedules s JOIN pgboss.job j ON j.name='caregiver-followup'
          AND j.singleton_key=s.id::text||':'||s.schedule_revision::text
      ), expected AS (
        SELECT jsonb_build_object('type','FOLLOWUP','id',s.id,'revision',s.schedule_revision,'planVersionId',s.plan_version_id) AS item
          FROM schedules s
        UNION ALL SELECT jsonb_build_object('type','JOB','id',j.id,'scheduleId',j.schedule_id,'revision',j.schedule_revision)
          FROM jobs j WHERE j.live AND j.exact
      ), signed_items AS (
        SELECT value AS item FROM jsonb_array_elements(affected) WHERE value->>'type' IN ('FOLLOWUP','JOB')
      )
      SELECT FROM jobs WHERE live AND exact IS NOT TRUE
      UNION ALL SELECT FROM jobs WHERE live GROUP BY schedule_id HAVING count(*)>1
      UNION ALL SELECT FROM schedules s
        WHERE NOT EXISTS (SELECT FROM jobs j WHERE j.schedule_id=s.id AND j.exact AND (j.live OR j.terminal))
          -- After queue retention, only a fenced settlement proves cancellation.
          AND NOT EXISTS (
            SELECT FROM caregiver_dispatch.intents i JOIN caregiver_dispatch.attempts a ON a.intent_id=i.id
            WHERE i.schedule_id=s.id AND i.revision=s.schedule_revision AND i.due_at=s.due_at
              AND i.family_id=s.family_id AND i.case_id=s.case_id AND i.plan_id=s.plan_version_id
              AND i.person_id=s.owner_person_id AND i.purpose=s.node_type
              AND ((a.state='CANCELLED' AND a.reason IN ('LIFECYCLE_CANCELLED','FEEDBACK_RECORDED','OWNER_CANCELLED'))
                OR (a.state='BLOCKED' AND a.reason IN ('CASE_UNAVAILABLE','SCHEDULE_CHANGED','CASE_OR_PLAN_UNAVAILABLE',
                  'RECIPIENT_UNAVAILABLE','REVIEW_CHECKPOINT_UNAVAILABLE','TIMEZONE_UNAVAILABLE','NO_CHANNEL',
                  'OUTBOUND_POLICY_UNAVAILABLE','CLAIM_EXPIRED','NOT_DUE')))
              AND a.settled_at IS NOT NULL AND NOT EXISTS (
                SELECT FROM pgboss.job j WHERE j.name='caregiver-followup' AND j.id=i.job_id))
      UNION ALL SELECT FROM (SELECT item FROM expected EXCEPT ALL SELECT item FROM signed_items) missing
      UNION ALL SELECT FROM (SELECT item FROM signed_items EXCEPT ALL SELECT item FROM expected) extra
    ) THEN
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
