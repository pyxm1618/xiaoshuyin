-- Isolated, exact original verification-to-independent-obligation binding.
-- Installing this migration activates neither 099 nor these new exact seams.
CREATE TABLE app.own_message_replay_bindings (
  request_id uuid PRIMARY KEY,
  message_id uuid NOT NULL,
  verified_at timestamptz NOT NULL,
  scope_version integer NOT NULL CHECK (scope_version=1),
  verify_slot_id uuid NOT NULL UNIQUE REFERENCES public.idempotency_keys(id) ON DELETE RESTRICT,
  ledger_id uuid NOT NULL,
  key_id uuid NOT NULL,
  pending_receipt_id text NOT NULL CHECK (pending_receipt_id ~ '^[0-9a-f]{64}$'),
  UNIQUE (ledger_id,key_id),
  UNIQUE (ledger_id,pending_receipt_id),
  FOREIGN KEY (request_id,message_id,verified_at)
    REFERENCES public.data_requests(id,message_id,verified_at) ON DELETE RESTRICT
);
ALTER TABLE app.own_message_replay_bindings ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.own_message_replay_bindings FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app.own_message_replay_bindings FROM PUBLIC,xiaoshuyin_app;
CREATE POLICY own_replay_binding_read ON app.own_message_replay_bindings
  FOR SELECT TO xiaoshuyin_migrator USING (
    public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND request_id=nullif(current_setting('app.verify_request',true),'')::uuid);
CREATE POLICY own_replay_binding_insert ON app.own_message_replay_bindings
  FOR INSERT TO xiaoshuyin_migrator WITH CHECK (
    public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND request_id=nullif(current_setting('app.verify_request',true),'')::uuid
    AND message_id=nullif(current_setting('app.verify_message',true),'')::uuid);

-- Private invoker for the three exact seams. No direct app EXECUTE.
CREATE FUNCTION app.own_replay_binding_context(
  p_case uuid,p_request uuid,p_epoch integer,p_expiry timestamptz,
  p_assignment uuid,p_parent uuid,p_key bytea,p_hash text
) RETURNS public.data_requests LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $context$
DECLARE
  command constant regprocedure := 'app.verify_staff_own_message_scope(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text)'::regprocedure;
  scope record;
  r public.data_requests;
BEGIN
  IF session_user<>'xiaoshuyin_app' OR NOT has_function_privilege(session_user,command,'EXECUTE') THEN
    RAISE EXCEPTION 'DATA_RIGHTS_CASE_UNAVAILABLE' USING ERRCODE='P9204';
  END IF;
  SELECT * INTO STRICT scope FROM app.staff_data_rights_scope(p_case,p_epoch,p_expiry);
  IF scope.assignment_id IS DISTINCT FROM p_assignment OR scope.parent_grant_id IS DISTINCT FROM p_parent THEN
    RAISE EXCEPTION 'DATA_RIGHTS_CASE_UNAVAILABLE' USING ERRCODE='P9204';
  END IF;
  IF p_key IS NULL OR octet_length(p_key) NOT BETWEEN 16 AND 256 OR mod(octet_length(p_key),2)<>0
    OR p_hash IS DISTINCT FROM encode(sha256(convert_to(format(
    '{"caseId":"%s","requestId":"%s"}',p_case,p_request),'UTF8')),'hex') THEN
    RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_MISMATCH' USING ERRCODE='P9290';
  END IF;
  PERFORM set_config('app.data_rights_review_case',p_case::text,true),
    set_config('app.data_rights_review_family',scope.family_id::text,true);
  SELECT * INTO r FROM public.data_requests d WHERE d.id=p_request AND d.case_id=p_case
    AND d.family_id=scope.family_id AND d.request_type='DELETE' AND d.scope_kind='OWN_DIALOGUE_MESSAGE'
    AND d.scope_review_claim_account_id=public.app_account_id()
    AND d.scope_review_claim_person_id=public.app_person_id()
    AND d.scope_review_claim_assignment_id=p_assignment AND d.scope_review_claim_parent_grant_id=p_parent
    FOR UPDATE NOWAIT;
  IF NOT FOUND THEN RAISE EXCEPTION 'DATA_RIGHTS_CASE_UNAVAILABLE' USING ERRCODE='P9204'; END IF;
  PERFORM set_config('app.verify_request',r.id::text,true),
    set_config('app.verify_message',r.message_id::text,true),
    set_config('app.verify_case',r.case_id::text,true),set_config('app.verify_family',r.family_id::text,true),
    set_config('app.verify_account',r.requester_account_id::text,true),
    set_config('app.verify_person',r.requester_person_id::text,true);
  RETURN r;
END;
$context$;
REVOKE ALL ON FUNCTION app.own_replay_binding_context(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text)
  FROM PUBLIC,xiaoshuyin_app;

-- The original 092 authorization takes the account/assignment/parent
-- transaction locks. Time itself is not locked: carry only the earliest
-- actual deadline and the database's remaining time to the private publisher.
-- No direct ordinary caller may invoke this internal helper.
CREATE FUNCTION app.own_replay_publication_window(
  p_case uuid,p_epoch integer,p_expiry timestamptz,p_assignment uuid,p_parent uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $window$
DECLARE scope record; cutoff timestamptz; observed timestamptz;
BEGIN
  SELECT * INTO STRICT scope FROM app.staff_data_rights_scope(p_case,p_epoch,p_expiry);
  IF scope.assignment_id IS DISTINCT FROM p_assignment OR scope.parent_grant_id IS DISTINCT FROM p_parent
    OR NOT has_function_privilege(session_user,
      'app.verify_staff_own_message_scope(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text)'::regprocedure,'EXECUTE') THEN
    RAISE EXCEPTION 'DATA_RIGHTS_CASE_UNAVAILABLE' USING ERRCODE='P9204';
  END IF;
  observed:=clock_timestamp();
  SELECT least(p_expiry,sa.valid_until,g.valid_until) INTO cutoff
  FROM public.staff_assignments sa JOIN public.staff_assignments g ON g.id=sa.capability_grant_id
  WHERE sa.id=p_assignment AND g.id=p_parent AND sa.scope_type='CASE' AND g.scope_type='GLOBAL'
    AND sa.case_id=p_case AND sa.family_id=scope.family_id
    AND sa.account_id=public.app_account_id() AND g.account_id=public.app_account_id()
    AND sa.person_id=public.app_person_id() AND g.person_id=public.app_person_id()
    AND sa.capability='DATA_RIGHTS' AND g.capability='DATA_RIGHTS'
    AND sa.revoked_at IS NULL AND g.revoked_at IS NULL
    AND sa.valid_from<=observed AND g.valid_from<=observed
    AND (sa.valid_until IS NULL OR sa.valid_until>observed)
    AND (g.valid_until IS NULL OR g.valid_until>observed);
  IF NOT FOUND OR cutoff IS NULL OR NOT isfinite(cutoff) OR cutoff<=observed THEN
    RAISE EXCEPTION 'REPLAY_SOURCE_UNAVAILABLE' USING ERRCODE='P9292';
  END IF;
  RETURN jsonb_build_object(
    'deadlineMs',floor(extract(epoch FROM cutoff)*1000),
    'remainingMs',floor(extract(epoch FROM cutoff-observed)*1000));
END;
$window$;
REVOKE ALL ON FUNCTION app.own_replay_publication_window(uuid,integer,timestamptz,uuid,uuid)
  FROM PUBLIC,xiaoshuyin_app;

CREATE FUNCTION app.prepare_staff_own_replay_scope(
  p_case uuid,p_request uuid,p_epoch integer,p_expiry timestamptz,
  p_assignment uuid,p_parent uuid,p_key bytea,p_hash text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $prepare$
DECLARE r public.data_requests; run_id uuid; items jsonb;
BEGIN
  r := app.own_replay_binding_context(p_case,p_request,p_epoch,p_expiry,p_assignment,p_parent,p_key,p_hash);
  IF r.verified_at IS NOT NULL THEN
    -- The fresh committed reader must now establish an actual original binding.
    RETURN jsonb_build_object('status','VERIFIED');
  END IF;
  IF r.status IS DISTINCT FROM 'PENDING' OR EXISTS (
    SELECT FROM public.idempotency_keys i WHERE i.actor_account_id=public.app_account_id()
      AND i.command_type='DATA_REQUEST_VERIFY_SCOPE' AND i.idempotency_key_bytes=p_key)
    OR EXISTS (SELECT FROM app.own_message_replay_bindings b WHERE b.request_id=r.id) THEN
    RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_MISMATCH' USING ERRCODE='P9290';
  END IF;
  run_id := app.verify_own_answer_source(r);
  SELECT jsonb_agg(jsonb_build_object('category',category,'referenceKind',kind,'referenceId',ref)
    ORDER BY category COLLATE "C",kind COLLATE "C",ref) INTO items FROM app.expected_own_propagation(r,run_id);
  IF items IS NULL OR jsonb_array_length(items)<10 OR jsonb_array_length(items)>1024 THEN
    RAISE EXCEPTION 'REPLAY_SOURCE_UNAVAILABLE' USING ERRCODE='P9292';
  END IF;
  RETURN jsonb_build_object('status','PENDING','window',app.own_replay_publication_window(p_case,p_epoch,p_expiry,p_assignment,p_parent),
    'scope',jsonb_build_object(
    'requestId',r.id,'messageId',r.message_id,'scopeVersion',1,'items',items));
END;
$prepare$;
REVOKE ALL ON FUNCTION app.prepare_staff_own_replay_scope(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text)
  FROM PUBLIC,xiaoshuyin_app;

-- Only the original trusted server, after a real first witness publication
-- in the continuously live transaction, calls this disabled exact command.
CREATE FUNCTION app.bind_staff_own_replay_scope(
  p_case uuid,p_request uuid,p_epoch integer,p_expiry timestamptz,
  p_assignment uuid,p_parent uuid,p_key bytea,p_hash text,
  p_scope jsonb,p_ledger uuid,p_opaque_key uuid,p_pending_receipt text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $bind$
DECLARE r public.data_requests; preflight jsonb; actual_scope jsonb; receipt jsonb; slot uuid;
BEGIN
  IF p_ledger IS NULL OR p_opaque_key IS NULL OR p_pending_receipt IS NULL
    OR p_pending_receipt !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'REPLAY_SOURCE_UNAVAILABLE' USING ERRCODE='P9292';
  END IF;
  preflight := app.prepare_staff_own_replay_scope(p_case,p_request,p_epoch,p_expiry,p_assignment,p_parent,p_key,p_hash);
  IF preflight->>'status' IS DISTINCT FROM 'PENDING' OR preflight->'scope' IS DISTINCT FROM p_scope THEN
    RAISE EXCEPTION 'REPLAY_SOURCE_UNAVAILABLE' USING ERRCODE='P9292';
  END IF;
  receipt := app.verify_staff_own_message_scope(p_case,p_request,p_epoch,p_expiry,p_assignment,p_parent,p_key,p_hash);
  SELECT * INTO STRICT r FROM public.data_requests WHERE id=p_request;
  SELECT i.id INTO STRICT slot FROM public.idempotency_keys i WHERE i.actor_account_id=public.app_account_id()
    AND i.command_type='DATA_REQUEST_VERIFY_SCOPE' AND i.idempotency_key_bytes=p_key
    AND i.request_hash=p_hash AND i.response_status=200 AND i.response_body=receipt;
  SELECT jsonb_build_object('requestId',r.id,'messageId',r.message_id,'scopeVersion',1,'items',
    jsonb_agg(jsonb_build_object('category',p.category,'referenceKind',p.reference_kind,'referenceId',p.reference_id)
      ORDER BY p.category COLLATE "C",p.reference_kind COLLATE "C",p.reference_id))
    INTO actual_scope FROM app.own_message_propagation p WHERE p.request_id=r.id
      AND p.message_id=r.message_id AND p.verified_at=r.verified_at AND p.scope_version=1;
  IF r.status<>'IN_PROGRESS' OR r.verified_at IS NULL OR actual_scope IS DISTINCT FROM p_scope THEN
    RAISE EXCEPTION 'REPLAY_SOURCE_UNAVAILABLE' USING ERRCODE='P9292';
  END IF;
  INSERT INTO app.own_message_replay_bindings
    (request_id,message_id,verified_at,scope_version,verify_slot_id,ledger_id,key_id,pending_receipt_id)
  VALUES (r.id,r.message_id,r.verified_at,1,slot,p_ledger,p_opaque_key,p_pending_receipt);
  -- Do not reset 099's deferred original verification context before COMMIT.
END;
$bind$;
REVOKE ALL ON FUNCTION app.bind_staff_own_replay_scope(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text,jsonb,uuid,uuid,text)
  FROM PUBLIC,xiaoshuyin_app;

-- Use only the SELECT-visible source tuple versions and the same actual PG18
-- current-transaction-family exclusion as 119, not a guessed historical epoch.
CREATE FUNCTION app.own_replay_versions_committed(versions xid[])
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $committed$
DECLARE
  anchor numeric; distance numeric; possible_child numeric; v xid;
BEGIN
  anchor := pg_current_xact_id()::text::numeric;
  IF mod(anchor,4294967296)<3 OR pg_xact_status(anchor::text::xid8) IS DISTINCT FROM 'in progress'
    OR versions IS NULL OR cardinality(versions)=0 THEN RETURN false; END IF;
  FOREACH v IN ARRAY versions LOOP
    IF v IS NULL OR v::text::numeric<3 THEN RETURN false; END IF;
    distance := mod(v::text::numeric-mod(anchor,4294967296)+4294967296,4294967296);
    IF distance=0 OR distance=2147483648 THEN RETURN false; END IF;
    IF distance>2147483648 THEN CONTINUE; END IF;
    possible_child := anchor+distance;
    IF possible_child NOT BETWEEN 3 AND 18446744073709551615
      OR mod(possible_child,4294967296)<>v::text::numeric
      OR pg_xact_status(possible_child::text::xid8) IS DISTINCT FROM 'committed' THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
EXCEPTION WHEN OTHERS THEN RETURN false;
END;
$committed$;
REVOKE ALL ON FUNCTION app.own_replay_versions_committed(xid[]) FROM PUBLIC,xiaoshuyin_app;

CREATE FUNCTION app.read_staff_own_replay_binding(
  p_case uuid,p_request uuid,p_epoch integer,p_expiry timestamptz,
  p_assignment uuid,p_parent uuid,p_key bytea,p_hash text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $read$
DECLARE r public.data_requests; b record; fact record; item record; versions xid[]; items jsonb; receipt jsonb;
BEGIN
  r := app.own_replay_binding_context(p_case,p_request,p_epoch,p_expiry,p_assignment,p_parent,p_key,p_hash);
  IF r.status IS DISTINCT FROM 'IN_PROGRESS' OR r.verified_at IS NULL
    OR r.online_due_at IS DISTINCT FROM r.verified_at+interval '168 hours' THEN
    RAISE EXCEPTION 'REPLAY_SOURCE_UNAVAILABLE' USING ERRCODE='P9292';
  END IF;
  SELECT * INTO b FROM app.own_message_replay_bindings x WHERE x.request_id=r.id
    AND x.message_id=r.message_id AND x.verified_at=r.verified_at AND x.scope_version=1;
  IF NOT FOUND THEN RAISE EXCEPTION 'REPLAY_SOURCE_UNAVAILABLE' USING ERRCODE='P9292'; END IF;
  receipt := jsonb_build_object('requestId',r.id,
    'verifiedAt',to_char(r.verified_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'onlineDueAt',to_char(r.online_due_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
  SELECT d.xmin AS rv,x.xmin AS bv,i.xmin AS iv,a.xmin AS av,m.xmin AS mv INTO fact
  FROM public.data_requests d JOIN app.own_message_replay_bindings x ON x.request_id=d.id
  JOIN public.idempotency_keys i ON i.id=x.verify_slot_id AND i.actor_account_id=public.app_account_id()
    AND i.command_type='DATA_REQUEST_VERIFY_SCOPE' AND i.idempotency_key_bytes=p_key
    AND i.request_hash=p_hash AND i.response_status=200 AND i.response_body=receipt
  JOIN public.business_audit_events a ON a.resource_id=d.id AND a.family_id=d.family_id
    AND a.actor_account_id=public.app_account_id() AND a.event_type='DATA_REQUEST_SCOPE_VERIFIED'
    AND a.resource_type='DATA_REQUEST' AND a.occurred_at=d.verified_at AND a.metadata='{}'::jsonb
  JOIN public.dialogue_messages m ON m.id=d.message_id AND m.family_id=d.family_id
    AND m.case_id=d.case_id AND m.rights_stopped
  WHERE d.id=r.id;
  IF NOT FOUND THEN RAISE EXCEPTION 'REPLAY_SOURCE_UNAVAILABLE' USING ERRCODE='P9292'; END IF;
  versions := ARRAY[fact.rv,fact.bv,fact.iv,fact.av,fact.mv]::xid[];
  FOR item IN SELECT p.xmin AS version,p.message_id,p.verified_at,p.scope_version,p.state,p.reference_kind
    FROM app.own_message_propagation p WHERE p.request_id=r.id
  LOOP
    IF item.message_id IS DISTINCT FROM r.message_id OR item.verified_at IS DISTINCT FROM r.verified_at
      OR item.scope_version<>1 OR (item.reference_kind='CATEGORY' AND item.state<>'UNVERIFIED')
      OR (item.reference_kind<>'CATEGORY' AND item.state<>'PENDING') THEN
      RAISE EXCEPTION 'REPLAY_SOURCE_UNAVAILABLE' USING ERRCODE='P9292';
    END IF;
    IF NOT item.version=ANY(versions) THEN versions:=array_append(versions,item.version); END IF;
  END LOOP;
  IF NOT app.own_replay_versions_committed(versions) THEN
    RAISE EXCEPTION 'REPLAY_SOURCE_UNAVAILABLE' USING ERRCODE='P9292';
  END IF;
  SELECT jsonb_agg(jsonb_build_object('category',p.category,'referenceKind',p.reference_kind,'referenceId',p.reference_id)
    ORDER BY p.category COLLATE "C",p.reference_kind COLLATE "C",p.reference_id)
    INTO items FROM app.own_message_propagation p WHERE p.request_id=r.id;
  IF items IS NULL OR jsonb_array_length(items)<10 OR jsonb_array_length(items)>1024 THEN
    RAISE EXCEPTION 'REPLAY_SOURCE_UNAVAILABLE' USING ERRCODE='P9292';
  END IF;
  PERFORM 1 FROM app.staff_data_rights_scope(p_case,p_epoch,p_expiry) s
    WHERE s.assignment_id=p_assignment AND s.parent_grant_id=p_parent AND s.family_id=r.family_id;
  IF NOT FOUND OR NOT has_function_privilege(session_user,
    'app.verify_staff_own_message_scope(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text)'::regprocedure,'EXECUTE') THEN
    RAISE EXCEPTION 'DATA_RIGHTS_CASE_UNAVAILABLE' USING ERRCODE='P9204';
  END IF;
  RETURN jsonb_build_object('window',app.own_replay_publication_window(p_case,p_epoch,p_expiry,p_assignment,p_parent),
    'fact',jsonb_build_object('state','IN_PROGRESS','keyId',b.key_id,
    'ledgerId',b.ledger_id,'receiptId',b.pending_receipt_id,'scope',jsonb_build_object(
      'requestId',r.id,'messageId',r.message_id,'scopeVersion',1,'items',items)),'receipt',receipt);
END;
$read$;
REVOKE ALL ON FUNCTION app.read_staff_own_replay_binding(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text)
  FROM PUBLIC,xiaoshuyin_app;
