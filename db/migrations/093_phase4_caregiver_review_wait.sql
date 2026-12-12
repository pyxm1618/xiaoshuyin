-- T007: an explicit caregiver observation wait keeps the original Review v1.
DO $vocabulary$
DECLARE item record; prior text;
BEGIN
  FOR item IN SELECT * FROM (VALUES
    ('public.idempotency_keys','idempotency_keys_command_type_check',
      'command_type IN (''CASE_WAIT_FOR_INFORMATION'',''CASE_REPORT_WAIT_OBSERVATION'',''CASE_RESUME_AFTER_INFORMATION'')'),
    ('public.business_audit_events','business_audit_events_event_type_check',
      'event_type IN (''CAREGIVER_REVIEW_WAIT_STARTED'',''CAREGIVER_REVIEW_WAIT_REPORTED'',''CAREGIVER_REVIEW_WAIT_RESUMED'')'),
    ('app.caregiver_case_review_proofs','caregiver_case_review_proof_operation',
      'operation IN (''CASE_WAIT_FOR_INFORMATION'',''CASE_REPORT_WAIT_OBSERVATION'',''CASE_RESUME_AFTER_INFORMATION'')
      AND old_phase=''REVIEW'' AND new_phase=''REVIEW'' AND review_version=1 AND action=''WAIT''
      AND jsonb_typeof(decision)=''object'' AND key_id IS NOT NULL AND effects IS NULL')
  ) AS items(relation, constraint_name, extension) LOOP
    SELECT pg_get_expr(c.conbin,c.conrelid) INTO STRICT prior FROM pg_constraint c
      WHERE c.conrelid=item.relation::regclass AND c.conname=item.constraint_name;
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I',item.relation,item.constraint_name);
    EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK ((%s) OR (%s))',item.relation,item.constraint_name,prior,item.extension);
  END LOOP;
END $vocabulary$;

CREATE UNIQUE INDEX caregiver_review_one_wait_report
  ON app.caregiver_case_review_proofs ((decision->'receipt'->>'waitId'))
  WHERE operation='CASE_REPORT_WAIT_OBSERVATION';
CREATE UNIQUE INDEX caregiver_review_one_wait_resume
  ON app.caregiver_case_review_proofs ((decision->'receipt'->>'waitId'))
  WHERE operation='CASE_RESUME_AFTER_INFORMATION';

CREATE FUNCTION app.read_caregiver_review_wait(p_key_id text,p_payload text,p_mac bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $read$
DECLARE envelope jsonb; kase public.cases%ROWTYPE; result jsonb;
BEGIN
  envelope:=app.verify_caregiver_case_review_envelope(p_key_id,p_payload,p_mac,'CASE_READ');
  SELECT c.* INTO STRICT kase FROM public.cases c
    WHERE c.id=(envelope->>'caseId')::uuid AND c.family_id=public.app_family_id();
  IF kase.version<>(envelope->>'expectedCaseVersion')::integer THEN RAISE EXCEPTION 'STALE_CASE_VERSION' USING ERRCODE='P4R07'; END IF;
  PERFORM 1 FROM public.person_compliance_profiles p WHERE p.person_id=public.app_person_id()
    AND p.effective_at<=clock_timestamp() AND p.age_band='ADULT' AND NOT p.minor_mode
    AND p.verified_source IN ('SELF_STATEMENT','OTHER_MEMBER_RELAY','GUARDIAN_RELAY','GUARDIAN_OBSERVATION') FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  PERFORM 1 FROM public.plan_versions p WHERE p.id=(envelope->>'planVersionId')::uuid AND p.case_id=kase.id
    AND p.family_id=kase.family_id AND p.owner_person_id=public.app_person_id() AND p.plan_format='ACTION_PLAN' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('wait',w.decision->'receipt','report',r.decision->'receipt',
    'resume',s.decision->'receipt','current',kase.is_primary AND kase.status='WAITING' AND kase.phase='REVIEW'
      AND s.nonce IS NULL AND kase.version=coalesce(r.old_version,w.old_version)+1 AND NOT EXISTS(
        SELECT 1 FROM public.risk_events e WHERE e.case_id=kase.id AND e.family_id=kase.family_id
          AND e.decision_case_version>w.old_version)) ORDER BY w.old_version),'[]') INTO result
    FROM app.caregiver_case_review_proofs w
    LEFT JOIN app.caregiver_case_review_proofs r ON r.case_id=w.case_id AND r.family_id=w.family_id
      AND r.person_id=w.person_id AND r.operation='CASE_REPORT_WAIT_OBSERVATION' AND r.history_settled
      AND r.decision->'receipt'->>'waitId'=w.nonce::text
    LEFT JOIN app.caregiver_case_review_proofs s ON s.case_id=w.case_id AND s.family_id=w.family_id
      AND s.person_id=w.person_id AND s.operation='CASE_RESUME_AFTER_INFORMATION' AND s.history_settled
      AND s.decision->'receipt'->>'waitId'=w.nonce::text
    WHERE w.case_id=kase.id AND w.family_id=kase.family_id AND w.account_id=public.app_account_id()
      AND w.person_id=public.app_person_id() AND w.operation='CASE_WAIT_FOR_INFORMATION' AND w.history_settled;
  IF (envelope->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_SESSION_EXPIRED' USING ERRCODE='P4R01'; END IF;
  IF (envelope->>'expiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_ENVELOPE_EXPIRED' USING ERRCODE='P4R02'; END IF;
  RETURN result;
END $read$;

CREATE FUNCTION app.verify_caregiver_review_wait_intent(p_key_id text,p_read text,p_intent text,p_mac bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $verify$
DECLARE root_key bytea; signing_key bytea; expected bytea; crypto_schema name; difference integer:=0; intent jsonb;
BEGIN
  IF session_user<>'xiaoshuyin_app' OR octet_length(p_mac) IS DISTINCT FROM 32
    OR (p_intent IS JSON OBJECT WITH UNIQUE KEYS) IS NOT TRUE OR octet_length(p_intent)>64000 THEN
    RAISE EXCEPTION 'REVIEW_WAIT_INTENT_REQUIRED' USING ERRCODE='42501';
  END IF;
  SELECT secret INTO root_key FROM app.caregiver_draft_commit_keys WHERE key_id=p_key_id FOR SHARE;
  SELECT n.nspname INTO crypto_schema FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
    WHERE e.extname='pgcrypto' AND NOT has_schema_privilege(session_user,n.oid,'CREATE');
  IF root_key IS NULL OR crypto_schema IS NULL THEN RAISE EXCEPTION 'REVIEW_WAIT_INTENT_REQUIRED' USING ERRCODE='42501'; END IF;
  EXECUTE format('SELECT %I.hmac($1,$2,$3)',crypto_schema) INTO signing_key
    USING convert_to('xiaoshuyin.phase4.caregiver-review-wait.v1:signing-key','UTF8'),root_key,'sha256'::text;
  EXECUTE format('SELECT %I.hmac($1,$2,$3)',crypto_schema) INTO expected
    USING convert_to('xiaoshuyin.phase4.caregiver-review-wait.v1:'||p_key_id||':'||p_intent,'UTF8'),signing_key,'sha256'::text;
  FOR i IN 0..31 LOOP difference:=difference | (get_byte(expected,i) # get_byte(p_mac,i)); END LOOP;
  intent:=p_intent::jsonb;
  IF difference<>0 OR intent->>'readHash' IS DISTINCT FROM encode(sha256(convert_to(p_read,'UTF8')),'hex') THEN
    RAISE EXCEPTION 'REVIEW_WAIT_INTENT_REQUIRED' USING ERRCODE='42501';
  END IF;
  RETURN intent;
END $verify$;

CREATE FUNCTION app.guard_caregiver_review_wait_case_edge() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $edge$
DECLARE expected_operation text;
BEGIN
  IF OLD.phase<>'REVIEW' OR NEW.phase<>'REVIEW' OR OLD.status=NEW.status OR
    NOT ((OLD.status='OPEN' AND NEW.status='WAITING') OR (OLD.status='WAITING' AND NEW.status='OPEN')) THEN RETURN NEW; END IF;
  expected_operation:=CASE WHEN OLD.status='OPEN' THEN 'CASE_WAIT_FOR_INFORMATION' ELSE 'CASE_RESUME_AFTER_INFORMATION' END;
  IF NEW.version<>OLD.version+1 OR NOT OLD.is_primary OR
    to_jsonb(OLD)-ARRAY['status','version','updated_at'] IS DISTINCT FROM to_jsonb(NEW)-ARRAY['status','version','updated_at']
    THEN RAISE EXCEPTION 'REVIEW_WAIT_EDGE_REQUIRED' USING ERRCODE='P4R09'; END IF;
  UPDATE app.caregiver_case_review_proofs SET consumed=true
    WHERE transaction_id=pg_current_xact_id() AND operation=expected_operation AND case_id=OLD.id
      AND family_id=OLD.family_id AND old_version=OLD.version AND account_id=public.app_account_id()
      AND person_id=public.app_person_id() AND NOT consumed AND session_expires_at>clock_timestamp()
      AND expires_at>clock_timestamp();
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_WAIT_EDGE_REQUIRED' USING ERRCODE='P4R09'; END IF;
  RETURN NEW;
END $edge$;
CREATE TRIGGER cases_caregiver_review_wait_edge BEFORE UPDATE OF status ON public.cases
  FOR EACH ROW EXECUTE FUNCTION app.guard_caregiver_review_wait_case_edge();

CREATE FUNCTION app.commit_caregiver_review_wait(p_key_id text,p_read text,p_read_mac bytea,p_intent text,p_intent_mac bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $commit$
DECLARE
  envelope jsonb; intent jsonb; request jsonb; body jsonb; kase public.cases%ROWTYPE;
  plan public.plan_versions%ROWTYPE; opened public.reviews%ROWTYPE; task public.tasks%ROWTYPE;
  previous app.caregiver_case_review_proofs%ROWTYPE; reported app.caregiver_case_review_proofs%ROWTYPE;
  action_name text; kind text; wait_id uuid; proof_id uuid:=uuidv7(); report_id uuid;
  sampled timestamptz; receipt jsonb; choice jsonb; assertion_id uuid; opened_digest text;
BEGIN
  -- Reuse the locked Case/version and effective profile checks for the read authority.
  PERFORM app.read_caregiver_review_wait(p_key_id,p_read,p_read_mac);
  envelope:=p_read::jsonb;
  intent:=app.verify_caregiver_review_wait_intent(p_key_id,p_read,p_intent,p_intent_mac);
  SELECT * INTO STRICT kase FROM public.cases WHERE id=(envelope->>'caseId')::uuid;
  request:=(intent->>'requestCanonical')::jsonb; body:=request->'command'->'body'; kind:=body->>'operation';
  action_name:=CASE kind WHEN 'WAIT' THEN 'CASE_WAIT_FOR_INFORMATION'
    WHEN 'REPORT_WAIT_OBSERVATION' THEN 'CASE_REPORT_WAIT_OBSERVATION'
    WHEN 'RESUME_AFTER_INFORMATION' THEN 'CASE_RESUME_AFTER_INFORMATION' END;
  IF action_name IS NULL OR (intent->>'requestCanonical' IS JSON OBJECT WITH UNIQUE KEYS) IS NOT TRUE
    OR request IS DISTINCT FROM jsonb_build_object('familyId',kase.family_id,'caseId',kase.id,
      'expectedCaseVersion',kase.version,'command',jsonb_build_object('action',action_name,'body',body))
    OR (intent->>'idempotencyKeyHash' ~ '^[a-f0-9]{64}$') IS NOT TRUE THEN
    RAISE EXCEPTION 'REVIEW_WAIT_INTENT_REQUIRED' USING ERRCODE='42501';
  END IF;
  IF kase.status='SAFETY_HOLD' THEN RAISE EXCEPTION 'SAFETY_HOLD_BLOCKED' USING ERRCODE='P4R05'; END IF;
  IF NOT kase.is_primary OR kase.phase<>'REVIEW' OR kase.status::text<>(CASE WHEN kind='WAIT' THEN 'OPEN' ELSE 'WAITING' END) THEN
    RAISE EXCEPTION 'CASE_NOT_CURRENT' USING ERRCODE='P4R06';
  END IF;
  SELECT p.* INTO plan FROM public.plan_versions p
    JOIN app.caregiver_plan_version_validation v ON v.plan_version_id=p.id AND v.case_id=p.case_id
      AND v.family_id=p.family_id AND v.owner_person_id=p.owner_person_id
    WHERE p.id=(envelope->>'planVersionId')::uuid AND p.case_id=kase.id AND p.family_id=kase.family_id
      AND p.owner_person_id=public.app_person_id() AND p.plan_format='ACTION_PLAN' AND p.status='ACTIVE'
      AND p.review_state='CURRENT' AND v.parent_confirmation->>'actorPersonId'=public.app_person_id()::text
      AND v.validation_result->>'answer'='CAN_EXECUTE' AND v.validation_result->>'outcome'='READY_TO_CONFIRM'
      AND v.validation_result->'version'=to_jsonb(p.version) AND v.validation_result->>'contentHash'=p.content_hash
    FOR SHARE OF p;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLAN_NOT_CURRENT' USING ERRCODE='P4R11'; END IF;
  SELECT r.* INTO opened FROM public.reviews r WHERE r.case_id=kase.id AND r.family_id=kase.family_id
    AND r.plan_version_id=plan.id AND r.plan_version=plan.version AND r.plan_content_hash=plan.content_hash
    AND r.review_scope='CASE_OVERALL' AND r.version=1 AND r.reviewer_source=public.app_person_id() AND r.completed_at IS NULL
    AND r.case_overall_open_snapshot IS NOT NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_BASIS_MISMATCH' USING ERRCODE='P4R02'; END IF;
  opened_digest:=encode(sha256(convert_to(opened.case_overall_open_snapshot::text,'UTF8')),'hex');
  IF kind='WAIT' THEN
    IF body IS DISTINCT FROM jsonb_build_object('operation',kind,'planVersionId',plan.id,
      'review',jsonb_build_object('id',opened.review_id,'version',1),'taskId',(body->>'taskId')::uuid,
      'checkinId',(body->>'checkinId')::uuid,'reason',body->'reason')
      OR (jsonb_typeof(body->'reason')='string' AND length(body->>'reason') BETWEEN 1 AND 8000
        AND body->>'reason' ~ '[^[:space:]]') IS NOT TRUE THEN
      RAISE EXCEPTION 'REVIEW_WAIT_INTENT_REQUIRED' USING ERRCODE='42501';
    END IF;
    SELECT t.* INTO task FROM public.tasks t JOIN public.checkins c ON c.task_id=t.id AND c.plan_version_id=t.plan_version_id
      AND c.case_id=t.case_id AND c.family_id=t.family_id AND c.submitted_by_person_id=t.owner_person_id
      WHERE t.id=(body->>'taskId')::uuid AND t.plan_version_id=plan.id AND t.case_id=kase.id AND t.family_id=kase.family_id
        AND t.owner_person_id=public.app_person_id() AND c.id=(body->>'checkinId')::uuid AND c.execution_state IN ('PARTIAL','COMPLETED')
        AND EXISTS(SELECT FROM jsonb_array_elements(opened.case_overall_open_snapshot->'executionSnapshot'->'items') i
          WHERE i->>'id'=t.id::text AND i->>'observationMethod'=t.observation_method)
        AND EXISTS(SELECT FROM jsonb_array_elements(opened.case_overall_open_snapshot->'executionSnapshot'->'checkins') i
          WHERE i->>'id'=c.id::text AND i->>'taskId'=t.id::text AND i->>'executionState'=c.execution_state)
      FOR SHARE OF t,c;
    IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_BASIS_MISMATCH' USING ERRCODE='P4R02'; END IF;
    wait_id:=proof_id;
  ELSE
    SELECT p.* INTO previous FROM app.caregiver_case_review_proofs p
      WHERE p.nonce=(body->>'waitId')::uuid AND p.operation='CASE_WAIT_FOR_INFORMATION' AND p.history_settled AND p.consumed
        AND p.case_id=kase.id AND p.family_id=kase.family_id AND p.account_id=public.app_account_id()
        AND p.person_id=public.app_person_id() AND p.plan_version_id=plan.id AND p.review_id=opened.review_id
        AND p.snapshot_digest=opened_digest FOR SHARE;
    IF NOT FOUND OR EXISTS(SELECT FROM public.risk_events e WHERE e.case_id=kase.id AND e.family_id=kase.family_id
      AND e.decision_case_version>previous.old_version) OR EXISTS(
        SELECT FROM app.caregiver_case_review_proofs p WHERE p.operation='CASE_RESUME_AFTER_INFORMATION'
          AND p.decision->'receipt'->>'waitId'=previous.nonce::text) THEN
      RAISE EXCEPTION 'REVIEW_WAIT_NOT_CURRENT' USING ERRCODE='P4R02';
    END IF;
    wait_id:=previous.nonce;
    SELECT p.* INTO reported FROM app.caregiver_case_review_proofs p WHERE p.operation='CASE_REPORT_WAIT_OBSERVATION'
      AND p.case_id=kase.id AND p.plan_version_id=plan.id AND p.review_id=opened.review_id AND p.history_settled
      AND p.decision->'receipt'->>'waitId'=wait_id::text FOR SHARE;
    IF kind='REPORT_WAIT_OBSERVATION' THEN
      IF reported.nonce IS NOT NULL OR kase.version<>previous.old_version+1 THEN
        RAISE EXCEPTION 'REVIEW_WAIT_NOT_CURRENT' USING ERRCODE='P4R02';
      END IF;
      choice:=body->'answer';
      IF body IS DISTINCT FROM jsonb_build_object('operation',kind,'waitId',wait_id,'answer',choice)
        OR (jsonb_typeof(choice)='object' AND choice-ARRAY['state','statement']='{}'
          AND choice->>'state' IN ('OBSERVED_CHANGE','NO_CHANGE','UNKNOWN','NOT_OBSERVED')
          AND (choice->>'state'<>'OBSERVED_CHANGE' OR choice ? 'statement')
          AND ((NOT choice ? 'statement' AND intent->'assertionId'='null') OR
            (jsonb_typeof(choice->'statement')='string' AND length(choice->>'statement') BETWEEN 1 AND 8000
              AND choice->>'statement' ~ '[^[:space:]]' AND jsonb_typeof(intent->'assertionId')='string'))) IS NOT TRUE THEN
        RAISE EXCEPTION 'REVIEW_WAIT_INTENT_REQUIRED' USING ERRCODE='42501';
      END IF;
      assertion_id:=(intent->>'assertionId')::uuid;
      IF assertion_id IS NOT NULL AND NOT EXISTS(SELECT FROM public.assertions a
        WHERE a.id=assertion_id AND a.case_id=kase.id AND a.family_id=kase.family_id AND a.kind='STATEMENT'
          AND a.source_kind='SELF_STATEMENT' AND a.source_person_id=public.app_person_id()
          AND a.subject_person_id=public.app_person_id() AND a.content=choice->>'statement'
          AND a.xmin=pg_current_xact_id()::xid) THEN RAISE EXCEPTION 'REVIEW_WAIT_REPORT_SOURCE_REQUIRED' USING ERRCODE='P4R02'; END IF;
      report_id:=proof_id;
    ELSE
      report_id:=reported.nonce;
      IF report_id IS NULL OR kase.version<>reported.old_version+1 OR
        body IS DISTINCT FROM jsonb_build_object('operation',kind,'waitId',wait_id,'reportId',report_id) THEN
        RAISE EXCEPTION 'REVIEW_WAIT_REPORT_REQUIRED' USING ERRCODE='P4R02';
      END IF;
    END IF;
  END IF;
  sampled:=date_trunc('milliseconds',clock_timestamp());
  receipt:=jsonb_build_object('operation',kind,'caseId',kase.id,'caseVersion',kase.version+1,'waitId',wait_id,
    'actorPersonId',public.app_person_id(),'recordedAt',to_char(sampled AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  IF kind='WAIT' THEN
    receipt:=receipt||jsonb_build_object('planVersionId',plan.id,'review',body->'review','taskId',task.id,'checkinId',body->'checkinId',
      'reason',body->'reason','observationMethod',task.observation_method,'nextAction','WAIT',
      'expectedInformation','CAREGIVER_OBSERVATION_REPORT','reentryCondition','CAREGIVER_REPORT_AND_CONFIRM_RESUME');
  ELSIF kind='REPORT_WAIT_OBSERVATION' THEN
    receipt:=receipt||jsonb_build_object('reportId',report_id,'result',choice||
      CASE WHEN assertion_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('sourceRef',jsonb_build_object('type','ASSERTION','id',assertion_id)) END);
  ELSE
    receipt:=receipt||jsonb_build_object('reportId',report_id,'planVersionId',plan.id,'review',
      jsonb_build_object('id',opened.review_id,'version',1));
  END IF;
  INSERT INTO app.caregiver_case_review_proofs(transaction_id,nonce,account_id,person_id,session_epoch,session_expires_at,
    family_id,case_id,old_version,old_phase,new_phase,plan_version_id,plan_version,plan_content_hash,review_id,review_version,
    snapshot_digest,operation,request_hash,idempotency_key_hash,issued_at,expires_at,consumed,action,decision,history_settled,key_id)
  VALUES(pg_current_xact_id(),proof_id,public.app_account_id(),public.app_person_id(),(envelope->>'sessionEpoch')::integer,
    (envelope->>'sessionExpiresAt')::timestamptz,kase.family_id,kase.id,kase.version,'REVIEW','REVIEW',plan.id,plan.version,
    plan.content_hash,opened.review_id,1,opened_digest,action_name,
    encode(sha256(convert_to(intent->>'requestCanonical','UTF8')),'hex'),intent->>'idempotencyKeyHash',sampled,
    (envelope->>'expiresAt')::timestamptz,kind='REPORT_WAIT_OBSERVATION','WAIT',
    jsonb_build_object('receipt',receipt),kind<>'RESUME_AFTER_INFORMATION',p_key_id);
  UPDATE public.cases SET status=(CASE kind WHEN 'WAIT' THEN 'WAITING' WHEN 'RESUME_AFTER_INFORMATION' THEN 'OPEN'
    ELSE 'WAITING' END)::public.case_status,version=version+1,updated_at=sampled
    WHERE id=kase.id AND family_id=kase.family_id AND version=kase.version;
  IF NOT FOUND THEN RAISE EXCEPTION 'STALE_CASE_VERSION' USING ERRCODE='P4R07'; END IF;
  INSERT INTO public.business_audit_events(family_id,actor_account_id,event_type,resource_type,resource_id,metadata)
    VALUES(kase.family_id,public.app_account_id(),CASE kind WHEN 'WAIT' THEN 'CAREGIVER_REVIEW_WAIT_STARTED'
      WHEN 'REPORT_WAIT_OBSERVATION' THEN 'CAREGIVER_REVIEW_WAIT_REPORTED' ELSE 'CAREGIVER_REVIEW_WAIT_RESUMED' END,
      'CASE',kase.id,jsonb_build_object('proofId',proof_id,'waitId',wait_id,'caseVersion',kase.version+1));
  RETURN receipt;
END $commit$;

CREATE FUNCTION app.finish_caregiver_review_wait_resume(p_key_id text,p_read text,p_read_mac bytea,p_intent text,p_intent_mac bytea)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $finish$
DECLARE envelope jsonb; intent jsonb;
BEGIN
  PERFORM app.read_caregiver_review_wait(p_key_id,p_read,p_read_mac);
  envelope:=p_read::jsonb;
  intent:=app.verify_caregiver_review_wait_intent(p_key_id,p_read,p_intent,p_intent_mac);
  IF (intent->>'executionDigest' ~ '^[a-f0-9]{64}$' AND jsonb_typeof(intent->'receipt')='object'
      AND (intent->>'validUntil')::timestamptz>clock_timestamp()
      AND (intent->>'validUntil')::timestamptz<=(envelope->>'expiresAt')::timestamptz) IS NOT TRUE THEN
    RAISE EXCEPTION 'REVIEW_WAIT_PROTECTED_CONFIRMATION_REQUIRED' USING ERRCODE='P4R09';
  END IF;
  UPDATE app.caregiver_case_review_proofs p SET history_settled=true,
    decision=p.decision||jsonb_build_object('protectedVersion',envelope->'expectedCaseVersion','executionDigest',intent->'executionDigest'),
    expires_at=least(p.expires_at,(intent->>'validUntil')::timestamptz)
    WHERE p.transaction_id=pg_current_xact_id() AND p.case_id=(envelope->>'caseId')::uuid
      AND p.family_id=public.app_family_id() AND p.person_id=public.app_person_id() AND p.account_id=public.app_account_id()
      AND p.plan_version_id=(envelope->>'planVersionId')::uuid AND p.operation='CASE_RESUME_AFTER_INFORMATION'
      AND p.old_version+1=(envelope->>'expectedCaseVersion')::integer AND p.consumed AND NOT p.history_settled
      AND p.expires_at>clock_timestamp() AND p.decision->'receipt'=intent->'receipt'
      AND EXISTS(SELECT FROM app.caregiver_plan_version_validation v WHERE v.plan_version_id=p.plan_version_id
        AND v.case_id=p.case_id AND v.family_id=p.family_id AND v.owner_person_id=p.person_id
        AND v.validation_basis->>'digest'=intent->>'executionDigest');
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_WAIT_PROTECTED_CONFIRMATION_REQUIRED' USING ERRCODE='P4R09'; END IF;
END $finish$;

CREATE FUNCTION app.assert_caregiver_review_wait_settled() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $settle$
DECLARE p app.caregiver_case_review_proofs%ROWTYPE; receipt jsonb; event_name text;
BEGIN
  SELECT * INTO STRICT p FROM app.caregiver_case_review_proofs WHERE nonce=NEW.nonce;
  receipt:=p.decision->'receipt';
  event_name:=CASE p.operation WHEN 'CASE_WAIT_FOR_INFORMATION' THEN 'CAREGIVER_REVIEW_WAIT_STARTED'
    WHEN 'CASE_REPORT_WAIT_OBSERVATION' THEN 'CAREGIVER_REVIEW_WAIT_REPORTED' ELSE 'CAREGIVER_REVIEW_WAIT_RESUMED' END;
  IF NOT p.history_settled OR NOT p.consumed OR receipt IS NULL OR NOT EXISTS(
    SELECT FROM public.cases c WHERE c.id=p.case_id AND c.family_id=p.family_id AND c.is_primary AND c.phase='REVIEW'
      AND c.version=p.old_version+1 AND c.status::text=CASE WHEN p.operation='CASE_RESUME_AFTER_INFORMATION' THEN 'OPEN' ELSE 'WAITING' END)
    OR NOT EXISTS(SELECT FROM public.reviews r WHERE r.case_id=p.case_id AND r.family_id=p.family_id AND r.review_id=p.review_id
      AND r.version=1 AND r.completed_at IS NULL AND r.plan_version_id=p.plan_version_id AND r.reviewer_source=p.person_id
      AND encode(sha256(convert_to(r.case_overall_open_snapshot::text,'UTF8')),'hex')=p.snapshot_digest)
    OR NOT EXISTS(SELECT FROM public.idempotency_keys i WHERE i.actor_account_id=p.account_id AND i.command_type=p.operation
      AND i.request_hash=p.request_hash AND i.response_status=200 AND i.response_body=receipt
      AND encode(sha256(convert_to(to_jsonb(i.idempotency_key)::text,'UTF8')),'hex')=p.idempotency_key_hash)
    OR 1<>(SELECT count(*) FROM public.business_audit_events a WHERE a.family_id=p.family_id AND a.actor_account_id=p.account_id
      AND a.event_type=event_name AND a.resource_type='CASE' AND a.resource_id=p.case_id AND a.xmin=pg_current_xact_id()::xid
      AND a.metadata=jsonb_build_object('proofId',p.nonce,'waitId',receipt->'waitId','caseVersion',p.old_version+1))
    OR (p.operation='CASE_RESUME_AFTER_INFORMATION' AND (p.decision->'protectedVersion' IS DISTINCT FROM to_jsonb(p.old_version+1)
      OR (p.decision->>'executionDigest' ~ '^[a-f0-9]{64}$') IS NOT TRUE))
  THEN RAISE EXCEPTION 'REVIEW_WAIT_ATOMIC_SETTLEMENT_REQUIRED' USING ERRCODE='P4R09'; END IF;
  -- The receipt write happens after the initial source check. Revalidate the
  -- exact new Assertion against the settled receipt before allowing COMMIT.
  IF p.operation='CASE_REPORT_WAIT_OBSERVATION'
    AND (receipt->'result' ?| ARRAY['statement','sourceRef'] OR receipt->'result'->>'state'='OBSERVED_CHANGE')
    AND NOT EXISTS(SELECT FROM public.assertions a
      WHERE receipt->'result'->'sourceRef'->>'type'='ASSERTION'
        AND a.id=(receipt->'result'->'sourceRef'->>'id')::uuid AND a.case_id=p.case_id AND a.family_id=p.family_id
        AND a.kind='STATEMENT' AND a.source_kind='SELF_STATEMENT' AND a.source_person_id=p.person_id
        AND a.subject_person_id=p.person_id AND a.content=receipt->'result'->>'statement'
        AND a.xmin=pg_current_xact_id()::xid)
  THEN RAISE EXCEPTION 'REVIEW_WAIT_REPORT_SOURCE_REQUIRED' USING ERRCODE='P4R09'; END IF;
  IF p.session_expires_at<=clock_timestamp() OR NOT EXISTS(SELECT FROM public.accounts a
    WHERE a.id=p.account_id AND a.status='ACTIVE' AND a.session_epoch=p.session_epoch) THEN
    RAISE EXCEPTION 'REVIEW_SESSION_EXPIRED' USING ERRCODE='P4R01';
  END IF;
  IF p.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_ENVELOPE_EXPIRED' USING ERRCODE='P4R09'; END IF;
  RETURN NULL;
END $settle$;
CREATE CONSTRAINT TRIGGER caregiver_review_wait_requires_settlement AFTER INSERT ON app.caregiver_case_review_proofs
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.operation IN
 ('CASE_WAIT_FOR_INFORMATION','CASE_REPORT_WAIT_OBSERVATION','CASE_RESUME_AFTER_INFORMATION'))
 EXECUTE FUNCTION app.assert_caregiver_review_wait_settled();

REVOKE ALL ON FUNCTION app.read_caregiver_review_wait(text,text,bytea),
 app.commit_caregiver_review_wait(text,text,bytea,text,bytea),app.finish_caregiver_review_wait_resume(text,text,bytea,text,bytea),
 app.verify_caregiver_review_wait_intent(text,text,text,bytea),app.guard_caregiver_review_wait_case_edge(),
 app.assert_caregiver_review_wait_settled() FROM PUBLIC,xiaoshuyin_app;
GRANT EXECUTE ON FUNCTION app.read_caregiver_review_wait(text,text,bytea),
 app.commit_caregiver_review_wait(text,text,bytea,text,bytea),app.finish_caregiver_review_wait_resume(text,text,bytea,text,bytea) TO xiaoshuyin_app;
