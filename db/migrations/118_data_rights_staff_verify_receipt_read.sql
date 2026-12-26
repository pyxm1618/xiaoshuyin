-- 038: observe the immutable outcome of ONE previously issued command.
-- Never activate or call 099's command. Installing only this migration does
-- not turn the original operational feature on. The ordinary caller cannot
-- read verify slots directly (099 verify_slot_hidden).
DO $dependency$
BEGIN
  PERFORM 'app.verify_staff_own_message_scope(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text)'::regprocedure;
  PERFORM 'app.staff_data_rights_scope(uuid,integer,timestamptz)'::regprocedure;
END
$dependency$;

CREATE FUNCTION app.read_staff_own_scope_verification(
  p_case uuid, p_request uuid, p_epoch integer, p_expiry timestamptz,
  p_assignment uuid, p_parent uuid, p_key bytea, p_hash text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $read$
DECLARE
  command constant regprocedure := 'app.verify_staff_own_message_scope(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text)'::regprocedure;
  scope record;
  settled record;
BEGIN
  IF session_user <> 'xiaoshuyin_app' OR NOT has_function_privilege(session_user, command,'EXECUTE') THEN
    RAISE EXCEPTION 'DATA_RIGHTS_CASE_UNAVAILABLE' USING ERRCODE='P9204';
  END IF;
  SELECT * INTO STRICT scope FROM app.staff_data_rights_scope(p_case,p_epoch,p_expiry);
  IF scope.assignment_id IS DISTINCT FROM p_assignment OR scope.parent_grant_id IS DISTINCT FROM p_parent THEN
    RAISE EXCEPTION 'DATA_RIGHTS_CASE_UNAVAILABLE' USING ERRCODE='P9204';
  END IF;
  -- UUID canonical JSON is deterministic here (two fixed, sorted keys).
  -- Check the coordinates even for a direct invocation of the narrow seam.
  IF p_hash IS DISTINCT FROM encode(sha256(convert_to(format(
    '{"caseId":"%s","requestId":"%s"}',p_case,p_request),'UTF8')),'hex') THEN RETURN NULL; END IF;
  PERFORM set_config('app.data_rights_review_case',p_case::text,true),
          set_config('app.data_rights_review_family',scope.family_id::text,true);

  SELECT r.verified_at,r.online_due_at,i.response_body INTO settled
  FROM public.data_requests r JOIN public.idempotency_keys i ON
    i.actor_account_id=r.scope_review_claim_account_id AND i.command_type='DATA_REQUEST_VERIFY_SCOPE'
    AND i.idempotency_key_bytes=p_key AND i.request_hash=p_hash AND i.response_status=200
  WHERE r.id=p_request AND r.case_id=p_case AND r.family_id=scope.family_id
    AND r.request_type='DELETE' AND r.scope_kind='OWN_DIALOGUE_MESSAGE'
    AND r.scope_review_claim_account_id=public.app_account_id() AND r.scope_review_claim_person_id=public.app_person_id()
    AND r.scope_review_claim_assignment_id=p_assignment AND r.scope_review_claim_parent_grant_id=p_parent;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- Only after locating this claimant's exact original tuple can inconsistent
  -- stored facts be classified as an internal fault rather than disclosed.
  IF settled.verified_at IS NULL OR settled.online_due_at IS NULL OR
    settled.response_body IS DISTINCT FROM jsonb_build_object('requestId',p_request,
      'verifiedAt',to_char(settled.verified_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'onlineDueAt',to_char(settled.online_due_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) THEN
    RAISE EXCEPTION 'INCONSISTENT_VERIFICATION_RECEIPT' USING ERRCODE='XX001';
  END IF;
  PERFORM 1 FROM app.staff_data_rights_scope(p_case,p_epoch,p_expiry) s
    WHERE s.assignment_id=p_assignment AND s.parent_grant_id=p_parent AND s.family_id=scope.family_id;
  IF NOT FOUND OR NOT has_function_privilege(session_user, command,'EXECUTE') THEN
    RAISE EXCEPTION 'DATA_RIGHTS_CASE_UNAVAILABLE' USING ERRCODE='P9204';
  END IF;
  RETURN settled.response_body;
END;
$read$;
REVOKE ALL ON FUNCTION app.read_staff_own_scope_verification(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_staff_own_scope_verification(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text) TO xiaoshuyin_app;
