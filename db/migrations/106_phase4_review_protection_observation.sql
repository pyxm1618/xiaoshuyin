-- T007 PO2/3/5. Only the signed service can attach the exact 003 insert.
DO $vocabulary$
DECLARE item record; prior text;
BEGIN
  FOR item IN SELECT * FROM (VALUES
    ('public.idempotency_keys','idempotency_keys_command_type_check','command_type',
     'CASE_RECORD_REVIEW_PROTECTION_OBSERVATION','9b52b3401101c1aa09ea5c8e6a9d514e0e717113a10ad36c704013576d37c421'),
    ('public.business_audit_events','business_audit_events_event_type_check','event_type',
     'CAREGIVER_REVIEW_PROTECTION_OBSERVATION_RECORDED','7cf84e2216b948fb9adde1e8db4f3df5cfd2d10355d4b1cb250079ee5efcc682')
  ) AS items(relation, constraint_name, column_name, extension, digest) LOOP
    SELECT pg_get_expr(c.conbin,c.conrelid) INTO STRICT prior FROM pg_constraint c
      WHERE c.conrelid=item.relation::regclass AND c.conname=item.constraint_name AND c.convalidated;
    IF encode(sha256(convert_to(prior,'UTF8')),'hex') IS DISTINCT FROM item.digest THEN
      RAISE EXCEPTION 'REVIEW_PROTECTION_PREDECESSOR_CHANGED: %',item.constraint_name;
    END IF;
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I',item.relation,item.constraint_name);
    EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK ((%s) OR %I=%L)',item.relation,item.constraint_name,
      prior,item.column_name,item.extension);
  END LOOP;
END $vocabulary$;

CREATE TABLE app.review_protection_bindings (
  observation_id uuid PRIMARY KEY,
  family_id uuid NOT NULL,
  case_id uuid NOT NULL,
  account_id uuid NOT NULL,
  person_id uuid NOT NULL,
  plan_version_id uuid NOT NULL,
  review_id uuid NOT NULL,
  binding jsonb NOT NULL,
  key_hash text NOT NULL,
  session_epoch integer NOT NULL,
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (observation_id,family_id,case_id) REFERENCES public.observations(id,family_id,case_id)
);
CREATE INDEX review_protection_by_review ON app.review_protection_bindings
  (family_id,case_id,account_id,person_id,plan_version_id,review_id);
ALTER TABLE app.review_protection_bindings ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.review_protection_bindings FORCE ROW LEVEL SECURITY;
CREATE POLICY protection_owner ON app.review_protection_bindings TO xiaoshuyin_migrator USING (true) WITH CHECK (true);
REVOKE ALL ON app.review_protection_bindings FROM PUBLIC,xiaoshuyin_app;
CREATE FUNCTION app.reject_review_protection_change() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $immutable$
BEGIN
  RAISE EXCEPTION 'REVIEW_HISTORY_IMMUTABLE' USING ERRCODE='23514';
END $immutable$;
REVOKE ALL ON FUNCTION app.reject_review_protection_change() FROM PUBLIC,xiaoshuyin_app;
CREATE TRIGGER immutable_review_protection BEFORE UPDATE OR DELETE ON app.review_protection_bindings
  FOR EACH ROW EXECUTE FUNCTION app.reject_review_protection_change();

-- xmin alone also matches a historical row updated to assign a conflict group.
-- Keep only transaction-local proof of INSERT, including for unbound 003 writes.
CREATE TABLE app.review_protection_inserts (observation_id uuid PRIMARY KEY);
ALTER TABLE app.review_protection_inserts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.review_protection_inserts FORCE ROW LEVEL SECURITY;
CREATE POLICY protection_insert_owner ON app.review_protection_inserts TO xiaoshuyin_migrator USING (true) WITH CHECK (true);
REVOKE ALL ON app.review_protection_inserts FROM PUBLIC,xiaoshuyin_app;
-- The successor can later be hidden by 099. Remember only that a bound
-- predecessor has been replaced, without granting access to the successor.
CREATE TABLE app.review_protection_superseded (
  observation_id uuid PRIMARY KEY REFERENCES app.review_protection_bindings(observation_id)
);
ALTER TABLE app.review_protection_superseded ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.review_protection_superseded FORCE ROW LEVEL SECURITY;
CREATE POLICY protection_superseded_owner ON app.review_protection_superseded
  TO xiaoshuyin_migrator USING (true) WITH CHECK (true);
REVOKE ALL ON app.review_protection_superseded FROM PUBLIC,xiaoshuyin_app;

-- Match ECMAScript trim() without changing the original value. Natural
-- expiry is evaluated by the caller separately from permanent supersession.
CREATE FUNCTION app.review_protection_value_valid(o public.observations) RETURNS boolean
LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $valid$
  SELECT (o.occurred_time_state<>'KNOWN' OR (isfinite(o.occurred_at) AND o.occurred_at<=clock_timestamp()))
    AND (o.value_state<>'KNOWN' OR o.value_type<>'TEXT' OR btrim(o.value_text,
      U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')<>'')
    AND NOT EXISTS(SELECT FROM app.review_protection_superseded s WHERE s.observation_id=o.id)
    AND NOT EXISTS(SELECT FROM public.observations newer WHERE newer.supersedes_id=o.id)
$valid$;
REVOKE ALL ON FUNCTION app.review_protection_value_valid(public.observations) FROM PUBLIC,xiaoshuyin_app;

CREATE FUNCTION app.track_review_protection_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $track$
BEGIN
  IF TG_TABLE_SCHEMA='public' THEN
    IF NEW.supersedes_id IS NOT NULL THEN
      INSERT INTO app.review_protection_superseded(observation_id)
        SELECT observation_id FROM app.review_protection_bindings WHERE observation_id=NEW.supersedes_id
        ON CONFLICT DO NOTHING;
    ELSIF NEW.source_kind='GUARDIAN_OBSERVATION' THEN
      INSERT INTO app.review_protection_inserts VALUES (NEW.id);
    END IF;
  ELSE
    DELETE FROM app.review_protection_inserts WHERE observation_id=NEW.observation_id;
  END IF;
  RETURN NULL;
END $track$;
REVOKE ALL ON FUNCTION app.track_review_protection_insert() FROM PUBLIC,xiaoshuyin_app;
CREATE TRIGGER track_guardian_insert AFTER INSERT ON public.observations
  FOR EACH ROW WHEN (NEW.source_kind='GUARDIAN_OBSERVATION' OR NEW.supersedes_id IS NOT NULL) EXECUTE FUNCTION app.track_review_protection_insert();
CREATE CONSTRAINT TRIGGER forget_guardian_insert AFTER INSERT ON app.review_protection_inserts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.track_review_protection_insert();

CREATE FUNCTION app.review_protection_observations(p_key_id text,p_payload text,p_mac bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  protocol constant text := 'xiaoshuyin.phase4.review-protection-observation.v1';
  operation_name text; binding jsonb; body jsonb; ids uuid[]; result jsonb;
  kase public.cases%ROWTYPE; opened public.reviews%ROWTYPE; evidence public.observations%ROWTYPE;
  anchor_version integer; proof_step record; expected_step text:='CASE_WAIT_FOR_INFORMATION'; expected_wait uuid;
  root_key bytea; scoped_key bytea; expected_mac bytea; crypto_schema name;
  key_cutoff timestamptz; difference integer := 0; envelope jsonb; request jsonb;
  field text; issued timestamptz; deadline timestamptz; session_deadline timestamptz;
  fields constant text[] := ARRAY['protocol','operation','transactionId','accountId','personId','familyId','caseId',
    'purpose','sessionEpoch','sessionExpiresAt','expectedCaseVersion','planVersionId','requestCanonical','requestHash',
    'idempotencyKeyHash','issuedAt','expiresAt','resultId','snapshot','binding','observationIds'];
BEGIN
  IF session_user<>'xiaoshuyin_app'
    OR p_key_id IS NULL OR p_key_id !~ '^[a-zA-Z0-9_-]{1,64}$' OR p_payload IS NULL
    OR octet_length(convert_to(p_payload,'UTF8'))>1048576 OR octet_length(p_mac) IS DISTINCT FROM 32 THEN
    RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_REQUIRED' USING ERRCODE='42501';
  END IF;
  SELECT k.secret,k.accept_until INTO root_key,key_cutoff FROM app.caregiver_draft_commit_keys k WHERE k.key_id=p_key_id FOR SHARE;
  SELECT n.nspname INTO crypto_schema FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
    WHERE e.extname='pgcrypto' AND NOT has_schema_privilege(session_user,n.oid,'CREATE');
  IF root_key IS NULL OR key_cutoff<=clock_timestamp() OR crypto_schema IS NULL THEN
    RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_REQUIRED' USING ERRCODE='42501';
  END IF;
  EXECUTE format('SELECT %I.hmac($1,$2,$3)',crypto_schema) INTO scoped_key
    USING convert_to(protocol||':signing-key','UTF8'),root_key,'sha256'::text;
  EXECUTE format('SELECT %I.hmac($1,$2,$3)',crypto_schema) INTO expected_mac
    USING convert_to(protocol||':'||p_key_id||':'||p_payload,'UTF8'),scoped_key,'sha256'::text;
  FOR i IN 0..31 LOOP difference := difference | (get_byte(expected_mac,i) # get_byte(p_mac,i)); END LOOP;
  IF difference<>0 THEN RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501'; END IF;
  BEGIN
    IF (p_payload IS JSON OBJECT WITH UNIQUE KEYS) IS NOT TRUE THEN
      RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
    envelope := p_payload::jsonb;
    IF NOT envelope ?& fields OR envelope-fields<>'{}'::jsonb
      OR envelope->>'protocol' IS DISTINCT FROM protocol OR (envelope->>'operation' IN ('LIST','BIND','RESOLVE')) IS NOT TRUE
      OR envelope->>'purpose' IS DISTINCT FROM 'FAMILY_MANAGEMENT'
      OR current_setting('transaction_isolation')<>'read committed'
      OR envelope->>'transactionId' IS DISTINCT FROM pg_current_xact_id()::text
      OR envelope->>'accountId' IS DISTINCT FROM public.app_account_id()::text
      OR envelope->>'personId' IS DISTINCT FROM public.app_person_id()::text
      OR envelope->>'familyId' IS DISTINCT FROM public.app_family_id()::text
      OR public.app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT' THEN
      RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
    FOREACH field IN ARRAY fields LOOP
      IF field IN ('sessionEpoch','expectedCaseVersion','snapshot','binding','observationIds') THEN CONTINUE; END IF;
      IF jsonb_typeof(envelope->field) IS DISTINCT FROM 'string' THEN
        RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
      END IF;
    END LOOP;
    FOREACH field IN ARRAY ARRAY['accountId','personId','familyId','caseId','planVersionId','resultId'] LOOP
      IF (envelope->>field)::uuid::text IS DISTINCT FROM envelope->>field THEN
        RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
      END IF;
    END LOOP;
    FOREACH field IN ARRAY ARRAY['sessionEpoch','expectedCaseVersion'] LOOP
      IF jsonb_typeof(envelope->field) IS DISTINCT FROM 'number' OR envelope->>field !~ '^(0|[1-9][0-9]*)$'
        OR (envelope->>field)::integer<(CASE WHEN field='sessionEpoch' THEN 0 ELSE 1 END) THEN
        RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
      END IF;
    END LOOP;
    FOREACH field IN ARRAY ARRAY['requestHash','idempotencyKeyHash'] LOOP
      IF envelope->>field !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501'; END IF;
    END LOOP;
    FOREACH field IN ARRAY ARRAY['issuedAt','expiresAt','sessionExpiresAt'] LOOP
      IF envelope->>field !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z$'
        OR NOT isfinite((envelope->>field)::timestamptz) THEN
        RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
      END IF;
    END LOOP;
    issued := (envelope->>'issuedAt')::timestamptz; deadline := (envelope->>'expiresAt')::timestamptz;
    session_deadline := (envelope->>'sessionExpiresAt')::timestamptz;
    IF (issued<=clock_timestamp() AND deadline>issued AND deadline-issued<=interval '30 seconds'
      AND deadline<=session_deadline AND (key_cutoff IS NULL OR deadline<=key_cutoff)) IS NOT TRUE
      OR ((envelope->>'requestCanonical') IS JSON OBJECT WITH UNIQUE KEYS) IS NOT TRUE
      OR encode(sha256(convert_to(envelope->>'requestCanonical','UTF8')),'hex')<>envelope->>'requestHash' THEN
      RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
    request := (envelope->>'requestCanonical')::jsonb;
    operation_name:=envelope->>'operation'; binding:=envelope->'binding';
    ids:=ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(envelope->'observationIds'));
    IF envelope->'snapshot'<>'null'::jsonb OR to_jsonb(ids)<>envelope->'observationIds'
      OR array_position(ids,NULL) IS NOT NULL OR (operation_name<>'RESOLVE' AND cardinality(ids)>0) THEN
      RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
    IF operation_name='BIND' THEN
      body:=request#>'{command,body}';
      IF request IS DISTINCT FROM jsonb_build_object('familyId',envelope->'familyId','caseId',envelope->'caseId',
        'expectedCaseVersion',envelope->'expectedCaseVersion','command',jsonb_build_object(
        'action','CASE_RECORD_REVIEW_PROTECTION_OBSERVATION','body',body))
        OR jsonb_typeof(binding)<>'object' OR jsonb_typeof(body) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
      END IF;
    ELSIF binding<>'null'::jsonb OR request IS DISTINCT FROM jsonb_build_object('familyId',envelope->'familyId',
      'caseId',envelope->'caseId','expectedCaseVersion',envelope->'expectedCaseVersion','operation',operation_name,
      'planVersionId',envelope->'planVersionId','observationIds',envelope->'observationIds') THEN
      RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
  EXCEPTION WHEN data_exception THEN RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501'; END;
  PERFORM 1 FROM public.accounts a JOIN public.persons p ON p.account_id=a.id
    WHERE a.id=public.app_account_id() AND p.id=public.app_person_id() AND a.status='ACTIVE'
      AND a.session_epoch=(envelope->>'sessionEpoch')::integer FOR SHARE OF a,p;
  IF NOT FOUND OR session_deadline<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_SESSION_EXPIRED' USING ERRCODE='P4R01'; END IF;
  PERFORM 1 FROM public.families f JOIN public.family_members m ON m.family_id=f.id
    JOIN public.person_compliance_profiles cp ON cp.person_id=m.person_id
    WHERE f.id=public.app_family_id() AND f.created_by_person_id=public.app_person_id() AND m.person_id=public.app_person_id()
      AND cp.age_band='ADULT' AND NOT cp.minor_mode AND nullif(btrim(cp.verified_source::text),'') IS NOT NULL FOR SHARE OF f,m,cp;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  SELECT c.* INTO kase FROM public.cases c WHERE c.id=(envelope->>'caseId')::uuid AND c.family_id=public.app_family_id() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  IF deadline<=clock_timestamp() OR key_cutoff<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_ENVELOPE_EXPIRED' USING ERRCODE='P4R02'; END IF;
  IF kase.version<>(envelope->>'expectedCaseVersion')::integer THEN RAISE EXCEPTION 'STALE_CASE_VERSION' USING ERRCODE='P4R07'; END IF;
  PERFORM FROM public.plan_versions p WHERE p.id=(envelope->>'planVersionId')::uuid AND p.family_id=kase.family_id
    AND p.case_id=kase.id AND p.owner_person_id=public.app_person_id() AND p.plan_format='ACTION_PLAN' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;

  -- RESOLVE must see even out-of-scope bindings before narrowing by owner.
  -- A completed review may be reauthorized for historical disclosure.
  IF operation_name='RESOLVE' THEN
    -- The 003 successor FK takes KEY SHARE on its predecessor. Lock first
    -- and read in a fresh snapshot after any in-flight replacement commits.
    PERFORM o.id FROM public.observations o JOIN app.review_protection_bindings b ON b.observation_id=o.id
      WHERE b.observation_id=ANY(ids) AND b.account_id=public.app_account_id() AND b.person_id=public.app_person_id()
        AND b.family_id=kase.family_id AND b.case_id=kase.id AND b.plan_version_id=(envelope->>'planVersionId')::uuid
      ORDER BY o.id FOR UPDATE OF o;
    IF EXISTS(SELECT FROM app.review_protection_bindings b WHERE b.observation_id=ANY(ids)
      AND (b.account_id<>public.app_account_id() OR b.person_id<>public.app_person_id() OR b.family_id<>kase.family_id
        OR b.case_id<>kase.id OR b.plan_version_id<>(envelope->>'planVersionId')::uuid
        OR NOT EXISTS(SELECT FROM public.observations o WHERE o.id=b.observation_id AND NOT o.rights_stopped
          AND app.review_protection_value_valid(o)))) THEN
      RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04';
    END IF;
    SELECT coalesce(jsonb_agg(b.binding ORDER BY b.observation_id),'[]') INTO result
      FROM app.review_protection_bindings b WHERE b.observation_id=ANY(ids);
    RETURN result;
  END IF;

  IF kase.status='SAFETY_HOLD' THEN RAISE EXCEPTION 'REVIEW_SAFETY_HOLD' USING ERRCODE='P4R05'; END IF;
  IF kase.status<>'OPEN' OR NOT kase.is_primary OR kase.phase<>'REVIEW' THEN RAISE EXCEPTION 'REVIEW_CASE_NOT_CURRENT' USING ERRCODE='P4R06'; END IF;
  SELECT r.* INTO opened FROM public.reviews r WHERE r.case_id=kase.id AND r.family_id=kase.family_id
    AND r.review_scope='CASE_OVERALL' AND r.reviewer_source=public.app_person_id() AND r.version=1
    AND r.completed_at IS NULL AND r.plan_version_id=(envelope->>'planVersionId')::uuid FOR SHARE;
  IF NOT FOUND OR EXISTS(SELECT FROM public.reviews r WHERE r.case_id=kase.id AND r.family_id=kase.family_id
    AND r.review_scope='CASE_OVERALL' AND r.reviewer_source=public.app_person_id() AND r.version=1
    AND r.completed_at IS NULL AND r.review_id<>opened.review_id) THEN
    RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04';
  END IF;
  -- A signed OPEN proves the historical snapshot. Later revisions must be exactly
  -- the complete, consumed 093 WAIT / REPORT / RESUME chain for this Review.
  SELECT p.old_version+1 INTO anchor_version FROM app.caregiver_case_review_proofs p
    WHERE p.operation='CASE_OPEN_REVIEW' AND p.consumed AND p.review_id=opened.review_id
      AND p.account_id=public.app_account_id() AND p.person_id=opened.reviewer_source
      AND p.case_id=kase.id AND p.family_id=kase.family_id AND p.review_version=1
      AND p.plan_version_id=opened.plan_version_id AND p.plan_version=opened.plan_version
      AND p.plan_content_hash=opened.plan_content_hash AND p.snapshot_digest=encode(sha256(convert_to(opened.case_overall_open_snapshot::text,'UTF8')),'hex')
      AND p.old_version+1=(opened.case_overall_open_snapshot->>'caseVersion')::integer FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MAINTENANCE_OPEN_PROOF_MISSING' USING ERRCODE='P4R02'; END IF;
  FOR proof_step IN SELECT p.* FROM app.caregiver_case_review_proofs p
    WHERE p.review_id=opened.review_id AND p.case_id=kase.id AND p.family_id=kase.family_id
      AND p.account_id=public.app_account_id() AND p.person_id=opened.reviewer_source AND p.consumed
      AND p.history_settled AND p.review_version=1 AND p.plan_version_id=opened.plan_version_id
      AND p.plan_version=opened.plan_version AND p.plan_content_hash=opened.plan_content_hash
      AND p.snapshot_digest=encode(sha256(convert_to(opened.case_overall_open_snapshot::text,'UTF8')),'hex') AND p.old_version>=anchor_version
    ORDER BY p.old_version FOR SHARE
  LOOP
    IF proof_step.old_version<>anchor_version OR proof_step.operation<>expected_step THEN
      RAISE EXCEPTION 'MAINTENANCE_REVIEW_CHAIN_CHANGED' USING ERRCODE='P4R02';
    END IF;
    IF expected_step='CASE_WAIT_FOR_INFORMATION' THEN expected_wait:=proof_step.nonce; END IF;
    IF proof_step.decision->'receipt'->>'waitId' IS DISTINCT FROM expected_wait::text THEN
      RAISE EXCEPTION 'MAINTENANCE_WAIT_CHAIN_CHANGED' USING ERRCODE='P4R02';
    END IF;
    expected_step:=CASE expected_step WHEN 'CASE_WAIT_FOR_INFORMATION' THEN 'CASE_REPORT_WAIT_OBSERVATION'
      WHEN 'CASE_REPORT_WAIT_OBSERVATION' THEN 'CASE_RESUME_AFTER_INFORMATION' ELSE 'CASE_WAIT_FOR_INFORMATION' END;
    anchor_version:=anchor_version+1;
  END LOOP;
  IF anchor_version<>kase.version OR expected_step<>'CASE_WAIT_FOR_INFORMATION' THEN
    RAISE EXCEPTION 'MAINTENANCE_REVIEW_CHAIN_CHANGED' USING ERRCODE='P4R02';
  END IF;
  PERFORM FROM public.plan_versions p JOIN public.goals g ON g.goal_id=p.goal_id AND g.version=p.goal_version
    WHERE p.id=opened.plan_version_id AND p.content_hash=opened.plan_content_hash AND p.version=opened.plan_version
      AND p.status='ACTIVE' AND p.review_state='CURRENT' AND g.case_id=kase.id AND g.family_id=kase.family_id
      AND g.review_state='CURRENT' AND g.lifecycle_status='ACTIVE' AND g.confirmation_state='CONFIRMED'
      AND g.protective_conditions=opened.case_overall_open_snapshot#>'{goal,protectiveConditions}'
      AND jsonb_build_object('id',g.goal_id,'version',g.version)=opened.case_overall_open_snapshot#>'{goal,goal}'
      FOR SHARE OF p,g;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_BASIS_CHANGED' USING ERRCODE='P4R02'; END IF;
  IF operation_name='LIST' THEN
    PERFORM o.id FROM public.observations o JOIN app.review_protection_bindings b ON b.observation_id=o.id
      WHERE b.account_id=public.app_account_id() AND b.person_id=public.app_person_id()
        AND b.family_id=kase.family_id AND b.case_id=kase.id AND b.plan_version_id=opened.plan_version_id
        AND b.review_id=opened.review_id ORDER BY o.id FOR UPDATE OF o;
    SELECT coalesce(jsonb_agg(b.binding ORDER BY b.observation_id),'[]') INTO result
      FROM app.review_protection_bindings b WHERE b.account_id=public.app_account_id() AND b.person_id=public.app_person_id()
        AND b.family_id=kase.family_id AND b.case_id=kase.id AND b.plan_version_id=opened.plan_version_id
        AND b.review_id=opened.review_id
        AND EXISTS(SELECT FROM public.observations o WHERE o.id=b.observation_id AND NOT o.rights_stopped
          AND app.review_protection_value_valid(o));
    RETURN result;
  END IF;

  SELECT o.* INTO evidence FROM public.observations o JOIN app.review_protection_inserts i ON i.observation_id=o.id
    JOIN public.person_compliance_profiles cp ON cp.person_id=o.subject_person_id
    JOIN public.family_members fm ON fm.family_id=o.family_id AND fm.person_id=cp.person_id
    WHERE o.id=(envelope->>'resultId')::uuid AND o.family_id=kase.family_id AND o.case_id=kase.id
      AND o.xmin=pg_current_xact_id()::xid AND i.xmin=pg_current_xact_id()::xid
      AND NOT o.rights_stopped AND o.source_kind='GUARDIAN_OBSERVATION' AND o.source_person_id=opened.reviewer_source
      AND cp.guardian_person_id=opened.reviewer_source AND cp.effective_at<=clock_timestamp()
      AND cp.person_id<>opened.reviewer_source AND o.source_message_id IS NULL AND o.supersedes_id IS NULL
      AND o.conflict_group_id IS NULL FOR SHARE OF o,cp,fm;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_PROTECTION_INSERT_REQUIRED' USING ERRCODE='P4R04'; END IF;
  IF (app.review_protection_value_valid(evidence) AND binding=jsonb_build_object('observationId',evidence.id,'accountId',public.app_account_id(),
      'personId',opened.reviewer_source,'subjectPersonId',evidence.subject_person_id,'familyId',kase.family_id,
      'caseId',kase.id,'caseVersion',kase.version,'planVersionId',opened.plan_version_id,
      'review',jsonb_build_object('id',opened.review_id,'version',1),'goal',opened.case_overall_open_snapshot#>'{goal,goal}',
      'conditionIndex',body->'conditionIndex','definitionRef',body->'definitionRef','definitionId',binding->'definitionId',
      'definitionVersion',binding->'definitionVersion','policyKey',binding->'policyKey','policyVersion',binding->'policyVersion',
      'requestHash',envelope->'requestHash','observation',to_jsonb(evidence))
    AND jsonb_typeof(binding->'conditionIndex')='number' AND binding->>'conditionIndex' ~ '^(0|[1-9][0-9]*)$'
    AND (binding->>'conditionIndex')::integer<jsonb_array_length(opened.case_overall_open_snapshot#>'{goal,protectiveConditions}')
    AND jsonb_typeof(binding->'definitionRef')='string' AND binding->>'definitionRef' ~ '^[a-f0-9]{64}$'
    AND jsonb_typeof(binding->'definitionId')='string' AND btrim(binding->>'definitionId')<>''
    AND jsonb_typeof(binding->'definitionVersion')='number' AND binding->>'definitionVersion' ~ '^[1-9][0-9]*$'
    AND jsonb_typeof(binding->'policyKey')='string' AND btrim(binding->>'policyKey')<>''
    AND jsonb_typeof(binding->'policyVersion')='number' AND binding->>'policyVersion' ~ '^[1-9][0-9]*$'
    AND body=jsonb_build_object('operation','RECORD_REVIEW_PROTECTION_OBSERVATION','planVersionId',opened.plan_version_id,
      'review',binding->'review','goal',binding->'goal','conditionIndex',binding->'conditionIndex','definitionRef',binding->'definitionRef',
      'occurredTimeState',evidence.occurred_time_state,'occurredAt',body->'occurredAt',
      'value',jsonb_strip_nulls(jsonb_build_object('state',evidence.value_state,'type',evidence.value_type,
       'valueNumber',evidence.value_number,'unit',evidence.unit,'valueText',evidence.value_text,'valueBoolean',evidence.value_boolean)))
    AND (body->>'occurredAt')::timestamptz IS NOT DISTINCT FROM evidence.occurred_at) IS NOT TRUE THEN
    RAISE EXCEPTION 'REVIEW_PROTECTION_BINDING_INVALID' USING ERRCODE='P4R02';
  END IF;

  INSERT INTO app.review_protection_bindings VALUES(evidence.id,kase.family_id,kase.id,public.app_account_id(),
    opened.reviewer_source,opened.plan_version_id,opened.review_id,binding,envelope->>'idempotencyKeyHash',
    (envelope->>'sessionEpoch')::integer,deadline);
  RETURN binding;
END $function$;
REVOKE ALL ON FUNCTION app.review_protection_observations(text,text,bytea) FROM PUBLIC,xiaoshuyin_app;
GRANT EXECUTE ON FUNCTION app.review_protection_observations(text,text,bytea) TO xiaoshuyin_app;

CREATE FUNCTION app.settle_review_protection_binding() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $settle$
DECLARE receipt jsonb; b jsonb:=NEW.binding;
BEGIN
  IF NOT EXISTS(SELECT FROM public.cases c JOIN public.reviews r ON r.case_id=c.id AND r.family_id=c.family_id
    JOIN public.observations o ON o.case_id=c.id AND o.family_id=c.family_id
    JOIN public.person_compliance_profiles cp ON cp.person_id=o.subject_person_id
    WHERE c.id=NEW.case_id AND c.family_id=NEW.family_id AND c.is_primary AND c.phase='REVIEW' AND c.status='OPEN'
      AND c.version=(b->>'caseVersion')::integer AND r.review_id=NEW.review_id AND r.version=1 AND r.completed_at IS NULL
      AND r.plan_version_id=NEW.plan_version_id AND r.reviewer_source=NEW.person_id AND cp.guardian_person_id=NEW.person_id
      AND o.id=NEW.observation_id AND o.xmin=pg_current_xact_id()::xid AND to_jsonb(o)=b->'observation'
      AND app.review_protection_value_valid(o)) THEN
    RAISE EXCEPTION 'REVIEW_PROTECTION_BASIS_CHANGED' USING ERRCODE='P4R02';
  END IF;
  receipt:=jsonb_build_object('operation','RECORD_REVIEW_PROTECTION_OBSERVATION','caseId',NEW.case_id,
    'caseVersion',b->'caseVersion','planVersionId',NEW.plan_version_id,'review',b->'review','goal',b->'goal',
    'conditionIndex',b->'conditionIndex','definitionRef',b->'definitionRef',
    'sourceRef',jsonb_build_object('type','OBSERVATION','id',NEW.observation_id),
    'recordedAt',to_char((b#>>'{observation,recorded_at}')::timestamptz AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  IF NOT EXISTS(SELECT FROM public.idempotency_keys i WHERE i.actor_account_id=NEW.account_id
    AND i.command_type='CASE_RECORD_REVIEW_PROTECTION_OBSERVATION' AND i.request_hash=b->>'requestHash'
    AND i.response_status=200 AND i.response_body=receipt AND i.xmin=pg_current_xact_id()::xid
    AND encode(sha256(convert_to(to_jsonb(i.idempotency_key)::text,'UTF8')),'hex')=NEW.key_hash) THEN
    RAISE EXCEPTION 'REVIEW_ATOMIC_RECEIPT_REQUIRED' USING ERRCODE='23514';
  END IF;
  IF 1<>(SELECT count(*) FROM public.business_audit_events a WHERE a.family_id=NEW.family_id
    AND a.actor_account_id=NEW.account_id AND a.resource_type='CASE' AND a.resource_id=NEW.case_id
    AND a.event_type='CAREGIVER_REVIEW_PROTECTION_OBSERVATION_RECORDED' AND a.xmin=pg_current_xact_id()::xid
    AND a.metadata=jsonb_build_object('reviewId',NEW.review_id,'reviewVersion',1,'planVersionId',NEW.plan_version_id,
      'caseVersion',b->'caseVersion','conditionIndex',b->'conditionIndex','observationId',NEW.observation_id)) THEN
    RAISE EXCEPTION 'REVIEW_ATOMIC_AUDIT_REQUIRED' USING ERRCODE='P4R09';
  END IF;
  IF NOT EXISTS(SELECT FROM public.accounts a WHERE a.id=NEW.account_id AND a.status='ACTIVE'
    AND a.session_epoch=NEW.session_epoch) THEN RAISE EXCEPTION 'REVIEW_SESSION_EXPIRED' USING ERRCODE='P4R01'; END IF;
  IF NEW.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_ENVELOPE_EXPIRED' USING ERRCODE='P4R09'; END IF;
  RETURN NULL;
END $settle$;
REVOKE ALL ON FUNCTION app.settle_review_protection_binding() FROM PUBLIC,xiaoshuyin_app;
CREATE CONSTRAINT TRIGGER review_protection_requires_settlement AFTER INSERT ON app.review_protection_bindings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.settle_review_protection_binding();

-- 101 already verifies the ordered output, source authority, criteria and
-- validity window. Bind its *actual selected set* to the persisted positions.
CREATE FUNCTION app.check_maintenance_protection_bindings() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $check$
DECLARE input jsonb:=(NEW.decision->>'bindingCanonical')::jsonb; result jsonb:=NEW.decision->'result';
  selected record; mapped integer:=0; positions integer[]:='{}'; idx integer;
BEGIN
  FOR selected IN
    SELECT b.*,ref FROM jsonb_array_elements(input#>'{request,sourceRefs}') ref
      JOIN app.review_protection_bindings b ON ref->>'type'='OBSERVATION' AND b.observation_id=(ref->>'id')::uuid
      ORDER BY b.observation_id
  LOOP
    idx:=(selected.binding->>'conditionIndex')::integer;
    IF selected.account_id<>NEW.account_id OR selected.person_id<>NEW.person_id
      OR selected.family_id<>NEW.family_id OR selected.case_id<>NEW.case_id
      OR selected.review_id<>NEW.review_id OR selected.plan_version_id<>NEW.plan_version_id
      OR selected.binding->'goal' IS DISTINCT FROM input#>'{snapshot,goal,goal}'
      OR selected.binding->>'policyKey' IS DISTINCT FROM result#>>'{policy,key}'
      OR selected.binding->>'policyVersion' IS DISTINCT FROM result#>>'{policy,version}'
      OR input->'selectedProtections'->idx IS DISTINCT FROM jsonb_build_object(
        'conditionIndex',idx,'observation',selected.ref,'definitionRef',selected.binding->'definitionRef',
        'policyKey',selected.binding->'policyKey','policyVersion',selected.binding->'policyVersion',
        'policyHash',result#>'{policy,contentHash}')
      OR idx=ANY(positions) OR result->'protectionEvidence'->idx IS DISTINCT FROM
        jsonb_build_object('conditionIndex',idx,'observation',selected.ref)
      OR result->'protectiveConditionObservations'->idx IS DISTINCT FROM selected.ref
      OR NOT EXISTS(SELECT FROM public.observations o JOIN public.person_compliance_profiles cp
        ON cp.person_id=o.subject_person_id AND cp.guardian_person_id=NEW.person_id
        WHERE o.id=selected.observation_id AND o.source_person_id=NEW.person_id
          AND NOT o.rights_stopped AND o.source_kind='GUARDIAN_OBSERVATION' AND o.confirmation_status<>'DISPUTED'
          AND o.conflict_group_id IS NULL AND o.value_state='KNOWN'
          AND (o.valid_from IS NULL OR o.valid_from<=NEW.issued_at)
          AND (o.valid_until IS NULL OR o.valid_until>=NEW.expires_at)
          AND app.review_protection_value_valid(o)) THEN
      RAISE EXCEPTION 'REVIEW_PROTECTION_MAPPING_INVALID' USING ERRCODE='P4R02';
    END IF;
    positions:=array_append(positions,idx);
    mapped:=mapped+1;
  END LOOP;
  IF mapped>0 AND (mapped IS DISTINCT FROM jsonb_array_length(result->'protectionEvidence')
    OR mapped IS DISTINCT FROM jsonb_array_length(input->'selectedProtections')) THEN
    RAISE EXCEPTION 'REVIEW_PROTECTION_MAPPING_INCOMPLETE' USING ERRCODE='P4R02';
  END IF;
  RETURN NULL;
END $check$;
REVOKE ALL ON FUNCTION app.check_maintenance_protection_bindings() FROM PUBLIC,xiaoshuyin_app;
CREATE CONSTRAINT TRIGGER maintenance_requires_protection_bindings AFTER INSERT ON app.caregiver_case_review_proofs
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.operation='CASE_ENTER_MAINTENANCE')
  EXECUTE FUNCTION app.check_maintenance_protection_bindings();

-- The app can append ordinary audit and receipt rows. Neither vocabulary
-- extension is usable on its own, even with a known prior observation ID.
CREATE FUNCTION app.guard_review_protection_record() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $guard$
BEGIN
  IF TG_TABLE_NAME='business_audit_events' THEN
    PERFORM FROM app.review_protection_bindings b WHERE b.xmin=pg_current_xact_id()::xid
      AND b.observation_id=(NEW.metadata->>'observationId')::uuid AND b.family_id=NEW.family_id
      AND b.account_id=NEW.actor_account_id AND NEW.resource_type='CASE' AND b.case_id=NEW.resource_id
      AND NEW.metadata=jsonb_build_object('reviewId',b.review_id,'reviewVersion',1,'planVersionId',b.plan_version_id,
        'caseVersion',b.binding->'caseVersion','conditionIndex',b.binding->'conditionIndex','observationId',b.observation_id);
  ELSE
    PERFORM FROM app.review_protection_bindings b WHERE b.xmin=pg_current_xact_id()::xid
      AND b.observation_id=(NEW.response_body#>>'{sourceRef,id}')::uuid AND b.account_id=NEW.actor_account_id
      AND b.binding->>'requestHash'=NEW.request_hash
      AND b.key_hash=encode(sha256(convert_to(to_jsonb(NEW.idempotency_key)::text,'UTF8')),'hex');
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_PROTECTION_AUTHORITY_REQUIRED' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $guard$;
REVOKE ALL ON FUNCTION app.guard_review_protection_record() FROM PUBLIC,xiaoshuyin_app;
CREATE TRIGGER guard_protection_audit BEFORE INSERT OR UPDATE ON public.business_audit_events
  FOR EACH ROW WHEN (NEW.event_type='CAREGIVER_REVIEW_PROTECTION_OBSERVATION_RECORDED')
  EXECUTE FUNCTION app.guard_review_protection_record();
CREATE TRIGGER guard_protection_receipt BEFORE INSERT OR UPDATE ON public.idempotency_keys
  FOR EACH ROW WHEN (NEW.command_type='CASE_RECORD_REVIEW_PROTECTION_OBSERVATION')
  EXECUTE FUNCTION app.guard_review_protection_record();
