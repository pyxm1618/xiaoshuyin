CREATE FUNCTION app.list_staff_own_pending_scope(
  p_case uuid, p_epoch integer, p_expires_at timestamptz, p_assignment uuid, p_parent uuid,
  p_cursor_at timestamptz, p_cursor_id uuid
) RETURNS TABLE("requestId" uuid, type text, "scopeKind" text, "submittedAt" text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE scope record;
BEGIN
  SELECT * INTO STRICT scope FROM app.staff_data_rights_scope(p_case, p_epoch, p_expires_at);
  IF scope.assignment_id IS DISTINCT FROM p_assignment OR scope.parent_grant_id IS DISTINCT FROM p_parent THEN
    RAISE EXCEPTION 'DATA_RIGHTS_CASE_UNAVAILABLE' USING ERRCODE = 'P9204';
  END IF;
  PERFORM set_config('app.data_rights_review_case',p_case::text,true),
    set_config('app.data_rights_review_family',scope.family_id::text,true);
  RETURN QUERY SELECT r.id, r.request_type, r.scope_kind,
    to_char(r.submitted_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    FROM public.data_requests r WHERE r.family_id = scope.family_id AND r.case_id = p_case
      AND r.request_type='DELETE' AND r.scope_kind='OWN_DIALOGUE_MESSAGE'
      AND r.status='PENDING' AND r.scope_review_claimed_at IS NOT NULL AND r.verified_at IS NULL
      AND r.scope_review_claim_account_id=public.app_account_id()
      AND r.scope_review_claim_person_id=public.app_person_id()
      AND r.scope_review_claim_assignment_id=p_assignment AND r.scope_review_claim_parent_grant_id=p_parent
      AND (p_cursor_at IS NULL OR (r.submitted_at,r.id) < (p_cursor_at,p_cursor_id))
    ORDER BY r.submitted_at DESC,r.id DESC LIMIT 51;
  PERFORM 1 FROM app.staff_data_rights_scope(p_case,p_epoch,p_expires_at) s
    WHERE s.assignment_id=p_assignment AND s.parent_grant_id=p_parent AND s.family_id=scope.family_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'DATA_RIGHTS_CASE_UNAVAILABLE' USING ERRCODE = 'P9204'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION app.list_staff_own_pending_scope(uuid,integer,timestamptz,uuid,uuid,timestamptz,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.list_staff_own_pending_scope(uuid,integer,timestamptz,uuid,uuid,timestamptz,uuid) TO xiaoshuyin_app;
