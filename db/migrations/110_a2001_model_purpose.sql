-- 001 MP4. No role creation, policy content or model activation at migration time.
CREATE TABLE public.a2001_model_basis (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  family_id uuid NOT NULL, case_id uuid NOT NULL,
  person_id uuid NOT NULL REFERENCES persons, account_id uuid NOT NULL REFERENCES accounts,
  node_id uuid NOT NULL, visit_id uuid NOT NULL,
  question_version text NOT NULL CHECK (question_version='digital-use-family-triage-content-v1'),
  scene_package_version text NOT NULL CHECK (scene_package_version='v1'),
  notice_version text NOT NULL CHECK (btrim(notice_version)<>''),
  notice_text text NOT NULL CHECK (btrim(notice_text)<>''),
  notice_hash text NOT NULL CHECK (notice_hash=encode(sha256(convert_to(notice_text,'UTF8')), 'hex')),
  policy_version text NOT NULL CHECK (btrim(policy_version)<>''),
  source_digest text CHECK (source_digest ~ '^[0-9a-f]{64}$'), request_digest text CHECK (request_digest ~ '^[0-9a-f]{64}$'), key_digest text CHECK (key_digest ~ '^[0-9a-f]{64}$'),
  compliance_reference text NOT NULL CHECK (btrim(compliance_reference)<>''),
  purpose_text text NOT NULL CHECK (btrim(purpose_text)<>''),
  category text NOT NULL CHECK (category='OWN_SINGLE_FIRST_ANSWER'),
  processor text NOT NULL CHECK (btrim(processor)<>''),
  destination text NOT NULL CHECK (btrim(destination)<>''),
  withdrawal_path text NOT NULL CHECK (btrim(withdrawal_path)<>''),
  withdrawal_effect text NOT NULL CHECK (btrim(withdrawal_effect)<>''),
  valid_from timestamptz NOT NULL, valid_until timestamptz NOT NULL, retired_at timestamptz,
  CHECK (num_nonnulls(source_digest,request_digest,key_digest) IN (0,3)),
  CHECK (isfinite(valid_from) AND isfinite(valid_until) AND valid_from<valid_until),
  FOREIGN KEY (node_id,case_id,family_id) REFERENCES scene_node_states(id,case_id,family_id),
  UNIQUE (account_id,person_id,node_id,visit_id,notice_version,policy_version)
);
CREATE UNIQUE INDEX a2001_one_basis ON a2001_model_basis(account_id,person_id,node_id,visit_id)
  WHERE retired_at IS NULL;
ALTER TABLE a2001_model_basis ENABLE ROW LEVEL SECURITY;
ALTER TABLE a2001_model_basis FORCE ROW LEVEL SECURITY;
REVOKE ALL ON a2001_model_basis FROM PUBLIC,xiaoshuyin_app;

ALTER TABLE consent_records ADD COLUMN model_basis_id uuid REFERENCES a2001_model_basis,
  ADD COLUMN model_node_id uuid, ADD COLUMN model_visit_id uuid,
  ADD COLUMN model_question_version text, ADD COLUMN model_package_version text,
  ADD COLUMN model_case_version integer, ADD COLUMN model_valid_from timestamptz,
  ADD COLUMN model_valid_until timestamptz;
DO $$
DECLARE original text;
BEGIN
  SELECT pg_get_expr(conbin,conrelid) INTO STRICT original FROM pg_constraint
    WHERE conrelid='consent_records'::regclass AND conname='consent_purpose_field_binding';
  ALTER TABLE consent_records DROP CONSTRAINT consent_purpose_field_binding;
  EXECUTE format($check$ALTER TABLE consent_records ADD CONSTRAINT consent_purpose_field_binding CHECK (
    ((%s) AND num_nonnulls(model_basis_id,model_node_id,model_visit_id,model_question_version,
       model_package_version,model_case_version,model_valid_from,model_valid_until)=0)
    OR (purpose='A2001_MODEL_PROCESSING' AND num_nonnulls(guardian_person_id,guardian_account_id,
      onboarding_request_id,bound_person_id,bound_at,disclosure_reference,confirmation_statement_hash)=0
      AND num_nonnulls(case_id,decision_actor_person_id,decision_actor_account_id,
        model_basis_id,model_node_id,model_visit_id,model_question_version,model_package_version,
        model_case_version,model_valid_from,model_valid_until)=11
      AND model_case_version>0 AND model_valid_from<model_valid_until
      AND decision IN ('GRANTED','DECLINED','REVOKED'))) $check$,original);
  SELECT pg_get_expr(conbin,conrelid) INTO STRICT original FROM pg_constraint
    WHERE conrelid='idempotency_keys'::regclass AND conname='idempotency_keys_command_type_check';
  ALTER TABLE idempotency_keys DROP CONSTRAINT idempotency_keys_command_type_check;
  EXECUTE format('ALTER TABLE idempotency_keys ADD CONSTRAINT idempotency_keys_command_type_check
    CHECK ((%s) OR command_type IN (''A2001_MODEL_DECIDE'',''A2001_MODEL_REVOKE''))',original);
  SELECT pg_get_expr(conbin,conrelid) INTO STRICT original FROM pg_constraint
    WHERE conrelid='business_audit_events'::regclass AND conname='business_audit_events_event_type_check';
  ALTER TABLE business_audit_events DROP CONSTRAINT business_audit_events_event_type_check;
  EXECUTE format('ALTER TABLE business_audit_events ADD CONSTRAINT business_audit_events_event_type_check
    CHECK ((%s) OR event_type=''A2001_MODEL_DECIDED'')',original);
  ALTER TABLE business_audit_events ADD CONSTRAINT model_consent_audit_resource
    CHECK (event_type<>'A2001_MODEL_DECIDED' OR resource_type='CONSENT');
END $$;
CREATE UNIQUE INDEX a2001_model_version ON consent_records(family_id,case_id,decision_actor_person_id,
  decision_actor_account_id,purpose,model_node_id,model_visit_id,model_question_version,model_package_version,version)
  WHERE purpose='A2001_MODEL_PROCESSING';
CREATE UNIQUE INDEX a2001_model_successor ON consent_records(supersedes_id)
  WHERE purpose='A2001_MODEL_PROCESSING' AND supersedes_id IS NOT NULL;

CREATE POLICY model_own_only ON consent_records AS RESTRICTIVE USING (
  purpose<>'A2001_MODEL_PROCESSING' OR (current_user IN ('xsy_mp_executor','xsy_mp_consent')
  AND decision_actor_person_id=app_person_id() AND decision_actor_account_id=app_account_id()
  AND family_id=app_family_id() AND case_id=nullif(current_setting('app.mp_case',true),'')::uuid))
  WITH CHECK (purpose<>'A2001_MODEL_PROCESSING' OR (current_user='xsy_mp_executor'
    AND decision_actor_person_id=app_person_id() AND decision_actor_account_id=app_account_id()
    AND family_id=app_family_id() AND case_id=nullif(current_setting('app.mp_case',true),'')::uuid));
CREATE POLICY model_basis_read ON a2001_model_basis USING (
  current_user IN ('xsy_mp_executor','xsy_mp_consent') AND person_id=app_person_id()
  AND account_id=app_account_id() AND family_id=app_family_id()
  AND case_id=nullif(current_setting('app.mp_case',true),'')::uuid) WITH CHECK (false);
CREATE POLICY model_receipts ON idempotency_keys AS RESTRICTIVE USING (
  command_type NOT IN ('A2001_MODEL_DECIDE','A2001_MODEL_REVOKE') OR current_user='xsy_mp_executor');
CREATE POLICY model_audit ON business_audit_events AS RESTRICTIVE USING (
  event_type<>'A2001_MODEL_DECIDED' OR current_user='xsy_mp_executor');

CREATE FUNCTION app.guard_a2001_ledger() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE b a2001_model_basis; prior consent_records;
BEGIN
  IF TG_TABLE_NAME='a2001_model_basis' THEN
    IF TG_OP='UPDATE' AND OLD.retired_at IS NULL AND NEW.retired_at IS NOT NULL
      AND to_jsonb(NEW)-'retired_at'=to_jsonb(OLD)-'retired_at' THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'immutable basis' USING ERRCODE='23514';
  END IF;
  IF TG_OP<>'INSERT' AND OLD.purpose='A2001_MODEL_PROCESSING' THEN
    RAISE EXCEPTION 'immutable decision' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  IF NEW.purpose<>'A2001_MODEL_PROCESSING' THEN RETURN NEW; END IF;
  IF TG_OP<>'INSERT' OR current_user<>'xsy_mp_executor' THEN
    RAISE EXCEPTION 'consent writer required' USING ERRCODE='42501';
  END IF;
  SELECT * INTO b FROM a2001_model_basis WHERE id=NEW.model_basis_id;
  IF b.id IS NULL OR (NEW.family_id,NEW.case_id,NEW.decision_actor_person_id,NEW.decision_actor_account_id,
     NEW.model_node_id,NEW.model_visit_id,NEW.model_question_version,NEW.model_package_version,
     NEW.notice_version,NEW.notice_hash,NEW.policy_version,NEW.model_valid_from,NEW.model_valid_until)
    IS DISTINCT FROM (b.family_id,b.case_id,b.person_id,b.account_id,b.node_id,b.visit_id,b.question_version,
     b.scene_package_version,b.notice_version,b.notice_hash,b.policy_version,b.valid_from,b.valid_until)
    OR NEW.evidence IS DISTINCT FROM jsonb_build_object('basis',to_jsonb(b)-'retired_at','decision',NEW.decision,
      'caseVersion',NEW.model_case_version,'decidedAt',NEW.decided_at,'purpose',NEW.purpose)
    OR (NEW.decision<>'REVOKED' AND (b.retired_at IS NOT NULL OR clock_timestamp()<b.valid_from
        OR clock_timestamp()>=b.valid_until)) THEN RAISE EXCEPTION 'invalid basis' USING ERRCODE='23514'; END IF;
  IF NEW.supersedes_id IS NOT NULL THEN
    SELECT * INTO prior FROM consent_records WHERE id=NEW.supersedes_id;
    IF prior.id IS NULL OR (prior.family_id,prior.case_id,prior.decision_actor_person_id,
      prior.decision_actor_account_id,prior.purpose,prior.model_node_id,prior.model_visit_id,
      prior.model_question_version,prior.model_package_version,prior.version+1)
      IS DISTINCT FROM (NEW.family_id,NEW.case_id,NEW.decision_actor_person_id,NEW.decision_actor_account_id,
      NEW.purpose,NEW.model_node_id,NEW.model_visit_id,NEW.model_question_version,NEW.model_package_version,NEW.version)
      OR (NEW.decision='REVOKED' AND (prior.decision<>'GRANTED' OR prior.model_basis_id<>NEW.model_basis_id
        OR prior.model_case_version<>NEW.model_case_version)) THEN
      RAISE EXCEPTION 'invalid predecessor' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.version<>1 OR NEW.decision='REVOKED' THEN
    RAISE EXCEPTION 'invalid first decision' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER model_ledger BEFORE INSERT OR UPDATE OR DELETE ON consent_records
  FOR EACH ROW EXECUTE FUNCTION app.guard_a2001_ledger();
CREATE TRIGGER model_basis BEFORE UPDATE OR DELETE ON a2001_model_basis
  FOR EACH ROW EXECUTE FUNCTION app.guard_a2001_ledger();

-- Only the current slot or the exact historical id. Invoker RLS still binds the actor.
CREATE FUNCTION app.read_mp_decision(uuid,uuid,uuid,uuid,text,text)
RETURNS TABLE ("decisionId" uuid,version integer,decision consent_decision,"decidedAt" timestamptz,
  "nodeId" uuid,"visitId" uuid,"questionVersion" text,"scenePackageVersion" text,"caseVersion" integer,
  model_basis_id uuid,"noticeVersion" text,"noticeHash" text,"policyVersion" text,successor consent_decision)
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT id AS "decisionId",version,decision,decided_at AS "decidedAt",
    model_node_id AS "nodeId",model_visit_id AS "visitId",model_question_version AS "questionVersion",
    model_package_version AS "scenePackageVersion",model_case_version AS "caseVersion",model_basis_id,
    notice_version AS "noticeVersion",notice_hash AS "noticeHash",policy_version AS "policyVersion",
    (SELECT next.decision FROM consent_records next WHERE next.supersedes_id=r.id) AS successor
    FROM consent_records r WHERE purpose='A2001_MODEL_PROCESSING' AND case_id=$1
      AND (($2::uuid IS NOT NULL AND id=$2) OR ($2 IS NULL AND model_node_id=$3 AND model_visit_id=$4
        AND model_question_version=$5 AND model_package_version=$6))
    ORDER BY version DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION app.read_mp_decision(uuid,uuid,uuid,uuid,text,text) FROM PUBLIC,xiaoshuyin_app;

-- The login never owns data. Membership is checked independently from the RLS context.
CREATE FUNCTION app.mp_actor(c uuid) RETURNS boolean LANGUAGE plpgsql
  SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  PERFORM set_config('app.mp_case',c::text,true);
  PERFORM 1 FROM accounts a JOIN persons p ON p.account_id=a.id
    JOIN family_members m ON m.person_id=p.id JOIN families f ON f.id=m.family_id
    JOIN cases k ON k.family_id=f.id JOIN person_compliance_profiles profile ON profile.person_id=p.id
    WHERE a.id=app_account_id() AND p.id=app_person_id() AND f.id=app_family_id() AND k.id=c
      AND a.status='ACTIVE' AND app_current_purpose()='FAMILY_MANAGEMENT'
      AND f.created_by_person_id=p.id AND profile.age_band='ADULT' AND NOT profile.minor_mode
      AND profile.effective_at<=clock_timestamp()
    FOR SHARE OF a,p,m,profile NOWAIT;
  RETURN FOUND;
END $$;

CREATE FUNCTION app.mp_slot(c uuid,n uuid,v uuid,cv integer) RETURNS boolean LANGUAGE sql
  SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT EXISTS (SELECT FROM scene_node_states s JOIN cases k ON k.id=s.case_id
    WHERE s.case_id=c AND s.family_id=app_family_id() AND s.node_code='A2001'
      AND s.id=n AND s.a2001_visit_id=v AND s.scene_package_version='v1'
      AND s.status IN ('AVAILABLE','IN_PROGRESS') AND k.version=cv AND k.status='OPEN'
      AND k.is_primary AND k.phase NOT IN ('INTAKE','CLOSED')
      AND NOT EXISTS (SELECT FROM a2001_first_answer_links l WHERE l.node_id=n
        AND l.visit_id=v AND l.caregiver_person_id=app_person_id()))
$$;

CREATE FUNCTION app.append_a2001_decision(input jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  c uuid := (input->>'caseId')::uuid;
  requested consent_decision := (input->>'decision')::consent_decision;
  cmd text := CASE WHEN requested='REVOKED' THEN 'A2001_MODEL_REVOKE' ELSE 'A2001_MODEL_DECIDE' END;
  previous uuid := (input->>'expectedDecisionId')::uuid;
  cv integer := (input->>'caseVersion')::integer;
  b a2001_model_basis; head consent_records; stored idempotency_keys;
  stamp timestamptz; result jsonb; new_id uuid := uuidv7();
BEGIN
  IF current_user<>'xsy_mp_executor' OR NOT pg_has_role(session_user,'xsy_mp_consent','MEMBER')
    OR session_user IN ('xiaoshuyin_app','xiaoshuyin_migrator','xiaoshuyin_task_expiry')
    OR NOT EXISTS (SELECT FROM pg_roles WHERE rolname=session_user AND rolcanlogin AND NOT rolbypassrls
      AND NOT rolsuper AND NOT rolcreaterole AND NOT rolinherit AND NOT rolcreatedb AND NOT rolreplication)
    OR current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'invalid caller' USING ERRCODE='42501';
  END IF;
  IF input->>'purpose' IS DISTINCT FROM 'A2001_MODEL_PROCESSING' OR c IS NULL OR requested IS NULL
    OR coalesce(input->>'stage','') NOT IN ('REPLAY','WRITE')
    OR coalesce(input->>'hash','') !~ '^[0-9a-f]{64}$' OR length(coalesce(input->>'key','')) NOT BETWEEN 8 AND 128
    OR NOT (input ?& ARRAY['expectedDecisionId','expectedVersion'])
    THEN RAISE EXCEPTION 'invalid model command' USING ERRCODE='22023'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(app_account_id()::text||cmd||(input->>'key'),0));
  PERFORM FROM families f WHERE f.id=app_family_id() FOR UPDATE;
  PERFORM FROM cases k WHERE k.id=c AND k.family_id=app_family_id() FOR UPDATE;
  IF NOT FOUND OR NOT app.mp_actor(c) THEN RETURN '"NOT_FOUND"'; END IF;
  SELECT * INTO stored FROM idempotency_keys WHERE command_type=cmd AND actor_account_id=app_account_id()
    AND idempotency_key=input->>'key';
  IF FOUND THEN
    IF stored.request_hash IS DISTINCT FROM input->>'hash' THEN RETURN '"MISMATCH"'; END IF;
    IF NOT EXISTS (SELECT FROM consent_records WHERE id=(stored.response_body->>'decisionId')::uuid
      AND purpose='A2001_MODEL_PROCESSING' AND case_id=c) THEN RETURN '"NOT_FOUND"'; END IF;
    RETURN stored.response_body;
  END IF;
  IF requested='REVOKED' THEN
    SELECT * INTO head FROM consent_records WHERE id=previous AND case_id=c AND purpose='A2001_MODEL_PROCESSING';
    IF NOT FOUND THEN RETURN '"NOT_FOUND"'; END IF;
    IF head.decision<>'GRANTED' OR EXISTS (SELECT FROM consent_records WHERE supersedes_id=previous)
      THEN RETURN '"STALE"'; END IF;
    cv:=head.model_case_version;
    SELECT * INTO STRICT b FROM a2001_model_basis WHERE id=head.model_basis_id;
  ELSE
    IF input->>'stage'='REPLAY' THEN RETURN NULL; END IF;
    PERFORM FROM scene_node_states WHERE id=(input->>'nodeId')::uuid AND case_id=c FOR SHARE NOWAIT;
    IF NOT FOUND THEN RETURN '"STALE"'; END IF;
    SELECT * INTO b FROM a2001_model_basis WHERE case_id=c AND node_id=(input->>'nodeId')::uuid
      AND visit_id=(input->>'visitId')::uuid AND question_version=input->>'questionVersion'
      AND scene_package_version=input->>'scenePackageVersion' AND notice_version=input->>'noticeVersion'
      AND notice_hash=input->>'noticeHash' AND policy_version=input->>'policyVersion' AND retired_at IS NULL
      FOR SHARE NOWAIT;
    IF NOT FOUND OR NOT app.mp_slot(c,b.node_id,b.visit_id,cv)
      OR clock_timestamp()<b.valid_from OR clock_timestamp()>=b.valid_until THEN RETURN '"STALE"'; END IF;
    SELECT * INTO head FROM consent_records WHERE purpose='A2001_MODEL_PROCESSING' AND case_id=c
      AND model_node_id=b.node_id AND model_visit_id=b.visit_id AND model_question_version=b.question_version
      AND model_package_version=b.scene_package_version ORDER BY version DESC LIMIT 1 FOR SHARE NOWAIT;
  END IF;
  IF head.id IS DISTINCT FROM previous OR head.version IS DISTINCT FROM (input->>'expectedVersion')::integer
    THEN RETURN '"STALE"'; END IF;
  stamp:=clock_timestamp();
  INSERT INTO consent_records(id,family_id,case_id,decision_actor_person_id,decision_actor_account_id,
    purpose,decision,version,supersedes_id,model_basis_id,model_node_id,model_visit_id,model_question_version,
    model_package_version,model_case_version,model_valid_from,model_valid_until,notice_version,notice_hash,
    policy_version,decided_at,evidence)
  VALUES(new_id,b.family_id,c,b.person_id,b.account_id,'A2001_MODEL_PROCESSING',requested,
    coalesce(head.version,0)+1,previous,b.id,b.node_id,b.visit_id,b.question_version,b.scene_package_version,
    cv,b.valid_from,b.valid_until,b.notice_version,b.notice_hash,b.policy_version,stamp,
    jsonb_build_object('basis',to_jsonb(b)-'retired_at','decision',requested,'caseVersion',cv,
      'decidedAt',stamp,'purpose','A2001_MODEL_PROCESSING'));
  result:=jsonb_build_object('decisionId',new_id,'version',coalesce(head.version,0)+1,
    'decision',requested,'decidedAt',stamp,'caseId',c,'caseVersion',cv,'nodeId',b.node_id,
    'visitId',b.visit_id,'questionVersion',b.question_version,'scenePackageVersion',b.scene_package_version,
    'purpose','A2001_MODEL_PROCESSING','noticeVersion',b.notice_version,'noticeHash',b.notice_hash,
    'policyVersion',b.policy_version);
  INSERT INTO business_audit_events(family_id,actor_account_id,event_type,resource_type,resource_id,metadata)
    VALUES(b.family_id,b.account_id,'A2001_MODEL_DECIDED','CONSENT',new_id,
      jsonb_build_object('decision',requested,'version',coalesce(head.version,0)+1));
  INSERT INTO idempotency_keys(actor_account_id,command_type,idempotency_key,request_hash,response_status,response_body)
    VALUES(b.account_id,cmd,input->>'key',input->>'hash',CASE WHEN requested='REVOKED' THEN 200 ELSE 201 END,result);
  IF requested<>'REVOKED' AND clock_timestamp()>=b.valid_until THEN
    RAISE EXCEPTION 'basis expired' USING ERRCODE='40001';
  END IF;
  RETURN result;
END $$;

-- Returns no content or evidence to the ordinary connection. Unknown source never calls this function.
CREATE FUNCTION app.lock_a2001_choice(c uuid,n uuid,v uuid,cv integer,processor_name text,
  destination_name text,source_hash text,request_hash text,key_hash text)
RETURNS TABLE(id uuid,version integer,basis_id uuid,policy_version text,deadline timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE b a2001_model_basis; head consent_records;
BEGIN
  IF current_user<>'xsy_mp_executor' OR session_user<>'xiaoshuyin_app'
    OR current_setting('transaction_isolation')<>'read committed' THEN RETURN; END IF;
  PERFORM FROM families f WHERE f.id=app_family_id() FOR UPDATE NOWAIT;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM FROM cases k WHERE k.id=c AND k.family_id=app_family_id() FOR UPDATE NOWAIT;
  IF NOT FOUND OR NOT app.mp_actor(c) OR NOT app.mp_slot(c,n,v,cv) THEN RETURN; END IF;
  SELECT * INTO b FROM a2001_model_basis a WHERE a.case_id=c AND a.node_id=n AND a.visit_id=v
    AND a.processor=processor_name AND a.destination=destination_name AND a.retired_at IS NULL
    AND a.source_digest=source_hash AND a.request_digest=request_hash AND a.key_digest=key_hash
    FOR SHARE NOWAIT;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO head FROM consent_records r WHERE r.purpose='A2001_MODEL_PROCESSING' AND r.case_id=c
    AND r.model_node_id=n AND r.model_visit_id=v AND r.model_question_version=b.question_version
    AND r.model_package_version=b.scene_package_version ORDER BY r.version DESC LIMIT 1 FOR SHARE NOWAIT;
  IF head.decision='GRANTED' AND head.model_basis_id=b.id AND head.model_case_version=cv
    AND clock_timestamp()>=b.valid_from AND clock_timestamp()<b.valid_until THEN
    RETURN QUERY SELECT head.id,head.version,b.id,b.policy_version,b.valid_until;
  END IF;
END $$;
REVOKE ALL ON FUNCTION app.mp_actor(uuid),app.mp_slot(uuid,uuid,uuid,integer),
  app.append_a2001_decision(jsonb),app.lock_a2001_choice(uuid,uuid,uuid,integer,text,text,text,text,text)
  FROM PUBLIC,xiaoshuyin_app;

-- Deliberately SECURITY INVOKER. A database administrator provisions the two NOLOGIN
-- roles and a sole dedicated non-inheriting login outside migrations, then calls this.
CREATE FUNCTION app.install_mp_consent(writer regrole) RETURNS void LANGUAGE plpgsql
 SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE t text;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname=current_user AND rolsuper)
    OR (SELECT count(*) FROM pg_roles WHERE rolname IN ('xsy_mp_consent','xsy_mp_executor')
      AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls AND NOT rolcreatedb
      AND NOT rolcreaterole AND NOT rolreplication AND NOT rolinherit)<>2
    OR NOT EXISTS (SELECT FROM pg_roles WHERE oid=writer AND rolcanlogin AND NOT rolsuper
      AND NOT rolbypassrls AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication
      AND NOT rolinherit AND rolname NOT IN ('xiaoshuyin_app','xiaoshuyin_migrator','xiaoshuyin_task_expiry')
      AND pg_has_role(oid,'xsy_mp_consent','SET'))
    OR EXISTS (SELECT FROM pg_auth_members WHERE
      (member IN ('xsy_mp_consent'::regrole,'xsy_mp_executor'::regrole,writer)
       OR roleid IN ('xsy_mp_consent'::regrole,'xsy_mp_executor'::regrole,writer))
      AND NOT (roleid='xsy_mp_consent'::regrole AND member=writer AND NOT admin_option))
    THEN RAISE EXCEPTION 'isolated consent roles required'; END IF;
  GRANT USAGE ON SCHEMA app,public TO xsy_mp_consent,xsy_mp_executor;
  GRANT SELECT(id,created_at,last_login_at,status,session_epoch) ON accounts TO xsy_mp_consent,xsy_mp_executor;
  GRANT SELECT ON families,cases,persons,family_members,person_compliance_profiles,
    scene_node_states,a2001_first_answer_links,consent_records,a2001_model_basis TO xsy_mp_consent,xsy_mp_executor;
  GRANT SELECT ON case_participants,digital_use_assessment_context,compliance_feature_policies TO xsy_mp_consent;
  GRANT UPDATE(id) ON families,cases,accounts,persons,family_members,scene_node_states,consent_records,a2001_model_basis
    TO xsy_mp_consent,xsy_mp_executor;
  GRANT UPDATE(person_id) ON person_compliance_profiles TO xsy_mp_consent,xsy_mp_executor;
  GRANT SELECT,INSERT ON idempotency_keys TO xsy_mp_executor;
  GRANT INSERT ON consent_records,business_audit_events TO xsy_mp_executor;
  GRANT EXECUTE ON FUNCTION app.read_mp_decision(uuid,uuid,uuid,uuid,text,text),
    app.set_account_context(uuid,text),app.set_identity_context(uuid,text),app.set_family_context(uuid,uuid,text)
    TO xsy_mp_consent;
  GRANT EXECUTE ON FUNCTION app.mp_actor(uuid),app.mp_slot(uuid,uuid,uuid,integer) TO xsy_mp_consent,xsy_mp_executor;
  ALTER FUNCTION app.append_a2001_decision(jsonb) OWNER TO xsy_mp_executor;
  ALTER FUNCTION app.lock_a2001_choice(uuid,uuid,uuid,integer,text,text,text,text,text) OWNER TO xsy_mp_executor;
  GRANT EXECUTE ON FUNCTION app.append_a2001_decision(jsonb) TO xsy_mp_consent;
  GRANT EXECUTE ON FUNCTION app.lock_a2001_choice(uuid,uuid,uuid,integer,text,text,text,text,text) TO xiaoshuyin_app;
  IF NOT EXISTS (SELECT FROM pg_policies WHERE schemaname='public' AND tablename='accounts' AND policyname='mp_self') THEN
    CREATE POLICY mp_self ON accounts TO xsy_mp_executor,xsy_mp_consent USING (id=app_account_id()) WITH CHECK(false);
    CREATE POLICY mp_first ON a2001_first_answer_links FOR SELECT TO xsy_mp_executor,xsy_mp_consent
      USING (family_id=app_family_id() AND caregiver_person_id=app_person_id() AND app_current_purpose()='FAMILY_MANAGEMENT');
    CREATE POLICY mp_compliance ON compliance_feature_policies FOR SELECT TO xsy_mp_consent
      USING (feature_code='DIGITAL_USE_ASSESSMENT_RUNTIME' AND effective_from<=transaction_timestamp()
         AND (effective_until IS NULL OR transaction_timestamp()<effective_until));
    FOREACH t IN ARRAY ARRAY['families','cases','persons','family_members','scene_node_states',
      'person_compliance_profiles','consent_records','a2001_model_basis'] LOOP
      EXECUTE format('CREATE POLICY mp_lock_only ON public.%I AS RESTRICTIVE FOR UPDATE
        TO xsy_mp_consent,xsy_mp_executor USING (true) WITH CHECK (false)',t);
    END LOOP;
  END IF;
END $$;
REVOKE ALL ON FUNCTION app.install_mp_consent(regrole) FROM PUBLIC,xiaoshuyin_app;
