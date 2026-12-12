ALTER TABLE public.data_requests
  ADD COLUMN scope_review_claimed_at timestamptz,
  ADD COLUMN scope_review_claim_account_id uuid,
  ADD COLUMN scope_review_claim_person_id uuid,
  ADD COLUMN scope_review_claim_assignment_id uuid,
  ADD COLUMN scope_review_claim_parent_grant_id uuid,
  ADD CONSTRAINT data_requests_scope_review_claim_complete CHECK (
    num_nonnulls(scope_review_claimed_at, scope_review_claim_account_id,
      scope_review_claim_person_id, scope_review_claim_assignment_id,
      scope_review_claim_parent_grant_id) IN (0, 5)
  );

REVOKE SELECT ON public.data_requests FROM xiaoshuyin_app;
GRANT SELECT (
  id, requester_account_id, requester_person_id, family_id, case_id, message_id,
  request_type, scope_kind, status, submitted_at, scope_review_claimed_at, xmin
) ON public.data_requests TO xiaoshuyin_app;

CREATE INDEX data_requests_unclaimed_scope_review
  ON public.data_requests (family_id, case_id, submitted_at DESC, id DESC)
  WHERE status = 'PENDING' AND scope_review_claimed_at IS NULL;

CREATE FUNCTION app.guard_data_request_scope_review_claim()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NEW.scope_review_claimed_at IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND current_user = 'xiaoshuyin_migrator'
    AND public.app_current_purpose() = 'DATA_RIGHTS_STAFF_REVIEW'
    AND OLD.scope_review_claimed_at IS NULL AND NEW.scope_review_claimed_at IS NOT NULL
    AND ROW(NEW.id, NEW.requester_account_id, NEW.requester_person_id, NEW.family_id,
      NEW.case_id, NEW.message_id, NEW.request_type, NEW.scope_kind, NEW.status, NEW.submitted_at)
      IS NOT DISTINCT FROM
      ROW(OLD.id, OLD.requester_account_id, OLD.requester_person_id, OLD.family_id,
      OLD.case_id, OLD.message_id, OLD.request_type, OLD.scope_kind, OLD.status, OLD.submitted_at)
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'DATA_REQUEST_SCOPE_REVIEW_IMMUTABLE' USING ERRCODE = '23514';
END;
$$;
REVOKE ALL ON FUNCTION app.guard_data_request_scope_review_claim() FROM PUBLIC;
CREATE TRIGGER data_request_scope_review_claim_edge
  BEFORE INSERT OR UPDATE ON public.data_requests
  FOR EACH ROW EXECUTE FUNCTION app.guard_data_request_scope_review_claim();

CREATE POLICY data_rights_review_staff_self ON public.staff_assignments
  FOR SELECT TO xiaoshuyin_migrator
  USING (public.app_current_purpose() = 'DATA_RIGHTS_STAFF_REVIEW'
    AND capability = 'DATA_RIGHTS' AND account_id = public.app_account_id()
    AND person_id = public.app_person_id());

CREATE FUNCTION app.staff_data_rights_scope(p_case uuid, p_epoch integer, p_expires_at timestamptz)
RETURNS TABLE(family_id uuid, assignment_id uuid, parent_grant_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_account uuid := public.app_account_id();
  v_person uuid := public.app_person_id();
  v_assignment uuid;
  v_parent uuid;
  v_candidates integer;
  v_now timestamptz;
BEGIN
  IF session_user <> 'xiaoshuyin_app'
    OR public.app_current_purpose() IS DISTINCT FROM 'DATA_RIGHTS_STAFF_REVIEW'
    OR public.app_family_id() IS NOT NULL OR v_account IS NULL OR v_person IS NULL
    OR p_case IS NULL OR p_epoch IS NULL OR p_expires_at IS NULL THEN
    RAISE EXCEPTION 'DATA_RIGHTS_CASE_UNAVAILABLE' USING ERRCODE = 'P9204';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('AUTH_ACCOUNT:' || v_account::text, 0));
  PERFORM 1 FROM public.accounts a
    WHERE a.id = v_account AND a.session_epoch = p_epoch AND a.status = 'ACTIVE' FOR SHARE NOWAIT;
  IF NOT FOUND THEN RAISE EXCEPTION 'DATA_RIGHTS_SESSION_INVALID' USING ERRCODE = 'P9201'; END IF;
  PERFORM 1 FROM public.persons p WHERE p.id = v_person AND p.account_id = v_account FOR SHARE NOWAIT;
  IF NOT FOUND THEN RAISE EXCEPTION 'DATA_RIGHTS_SESSION_INVALID' USING ERRCODE = 'P9201'; END IF;

  SELECT (array_agg(sa.id))[1], (array_agg(sa.capability_grant_id))[1], count(*)
    INTO v_assignment, v_parent, v_candidates
    FROM public.staff_assignments sa JOIN public.staff_assignments g ON g.id = sa.capability_grant_id
    WHERE sa.case_id = p_case AND sa.scope_type = 'CASE' AND g.scope_type = 'GLOBAL'
      AND sa.revoked_at IS NULL AND g.revoked_at IS NULL
      AND sa.valid_from <= clock_timestamp() AND g.valid_from <= clock_timestamp()
      AND (sa.valid_until IS NULL OR sa.valid_until > clock_timestamp())
      AND (g.valid_until IS NULL OR g.valid_until > clock_timestamp());
  IF v_candidates <> 1 OR v_parent IS NULL THEN RAISE EXCEPTION 'DATA_RIGHTS_CASE_UNAVAILABLE' USING ERRCODE = 'P9204'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('AUTH_ROW:' || v_parent::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('AUTH_ROW:' || v_assignment::text, 0));
  v_now := clock_timestamp();
  IF p_expires_at <= v_now THEN RAISE EXCEPTION 'DATA_RIGHTS_SESSION_INVALID' USING ERRCODE = 'P9201'; END IF;
  RETURN QUERY SELECT sa.family_id, sa.id, g.id
    FROM public.staff_assignments sa JOIN public.staff_assignments g ON g.id = sa.capability_grant_id
    WHERE sa.id = v_assignment AND g.id = v_parent AND sa.case_id = p_case
      AND sa.scope_type = 'CASE' AND g.scope_type = 'GLOBAL'
      AND sa.revoked_at IS NULL AND g.revoked_at IS NULL
      AND sa.valid_from <= v_now AND g.valid_from <= v_now
      AND (sa.valid_until IS NULL OR sa.valid_until > v_now)
      AND (g.valid_until IS NULL OR g.valid_until > v_now);
  IF NOT FOUND THEN RAISE EXCEPTION 'DATA_RIGHTS_CASE_UNAVAILABLE' USING ERRCODE = 'P9204'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION app.staff_data_rights_scope(uuid, integer, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.staff_data_rights_scope(uuid, integer, timestamptz) TO xiaoshuyin_app;

CREATE POLICY data_rights_review_exact_rows ON public.data_requests FOR SELECT TO xiaoshuyin_migrator
  USING (public.app_current_purpose() = 'DATA_RIGHTS_STAFF_REVIEW'
    AND family_id = nullif(current_setting('app.data_rights_review_family', true), '')::uuid
    AND case_id = nullif(current_setting('app.data_rights_review_case', true), '')::uuid);
CREATE POLICY data_rights_review_exact_update ON public.data_requests FOR UPDATE TO xiaoshuyin_migrator
  USING (public.app_current_purpose() = 'DATA_RIGHTS_STAFF_REVIEW'
    AND family_id = nullif(current_setting('app.data_rights_review_family', true), '')::uuid
    AND case_id = nullif(current_setting('app.data_rights_review_case', true), '')::uuid)
  WITH CHECK (public.app_current_purpose() = 'DATA_RIGHTS_STAFF_REVIEW'
    AND family_id = nullif(current_setting('app.data_rights_review_family', true), '')::uuid
    AND case_id = nullif(current_setting('app.data_rights_review_case', true), '')::uuid);

DO $$
DECLARE original text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO STRICT original FROM pg_constraint
    WHERE conrelid = 'public.idempotency_keys'::regclass AND conname = 'idempotency_keys_command_type_check';
  EXECUTE format('ALTER TABLE public.idempotency_keys DROP CONSTRAINT idempotency_keys_command_type_check,
    ADD CONSTRAINT idempotency_keys_command_type_check CHECK ((%s) OR command_type = ''DATA_REQUEST_SCOPE_REVIEW_CLAIM'')', original);
  SELECT pg_get_expr(conbin, conrelid) INTO STRICT original FROM pg_constraint
    WHERE conrelid = 'public.idempotency_keys'::regclass AND conname = 'idempotency_keys_key_representation_check';
  EXECUTE format('ALTER TABLE public.idempotency_keys DROP CONSTRAINT idempotency_keys_key_representation_check,
    ADD CONSTRAINT idempotency_keys_key_representation_check CHECK (
      CASE WHEN command_type = ''DATA_REQUEST_SCOPE_REVIEW_CLAIM'' THEN
        idempotency_key IS NULL AND idempotency_key_bytes IS NOT NULL
        AND octet_length(idempotency_key_bytes) BETWEEN 16 AND 256
        AND mod(octet_length(idempotency_key_bytes), 2) = 0 ELSE (%s) END)', original);
  SELECT pg_get_expr(conbin, conrelid) INTO STRICT original FROM pg_constraint
    WHERE conrelid = 'public.business_audit_events'::regclass AND conname = 'business_audit_events_event_type_check';
  EXECUTE format('ALTER TABLE public.business_audit_events DROP CONSTRAINT business_audit_events_event_type_check,
    ADD CONSTRAINT business_audit_events_event_type_check CHECK ((%s) OR event_type = ''DATA_REQUEST_SCOPE_REVIEW_CLAIMED'')', original);
END;
$$;

ALTER TABLE public.business_audit_events DROP CONSTRAINT data_request_audit_pair,
  ADD CONSTRAINT data_request_audit_pair CHECK ((resource_type = 'DATA_REQUEST') =
    (event_type IN ('DATA_REQUEST_SUBMITTED', 'DATA_REQUEST_SCOPE_REVIEW_CLAIMED')));
CREATE UNIQUE INDEX business_audit_data_request_scope_review_claim
  ON public.business_audit_events (resource_id) WHERE event_type = 'DATA_REQUEST_SCOPE_REVIEW_CLAIMED';

CREATE POLICY data_rights_review_audit_migrator ON public.business_audit_events
  FOR ALL TO xiaoshuyin_migrator
  USING (public.app_current_purpose() = 'DATA_RIGHTS_STAFF_REVIEW'
    AND actor_account_id = public.app_account_id() AND event_type = 'DATA_REQUEST_SCOPE_REVIEW_CLAIMED'
    AND family_id = nullif(current_setting('app.data_rights_review_family',true),'')::uuid)
  WITH CHECK (public.app_current_purpose() = 'DATA_RIGHTS_STAFF_REVIEW'
    AND actor_account_id = public.app_account_id() AND event_type = 'DATA_REQUEST_SCOPE_REVIEW_CLAIMED'
    AND family_id = nullif(current_setting('app.data_rights_review_family',true),'')::uuid);
CREATE POLICY data_rights_review_audit_hidden ON public.business_audit_events AS RESTRICTIVE
  TO xiaoshuyin_app
  USING (event_type <> 'DATA_REQUEST_SCOPE_REVIEW_CLAIMED')
  WITH CHECK (event_type <> 'DATA_REQUEST_SCOPE_REVIEW_CLAIMED');
CREATE POLICY data_rights_review_receipt_hidden ON public.idempotency_keys AS RESTRICTIVE
  TO xiaoshuyin_app
  USING (command_type <> 'DATA_REQUEST_SCOPE_REVIEW_CLAIM')
  WITH CHECK (command_type <> 'DATA_REQUEST_SCOPE_REVIEW_CLAIM');

CREATE FUNCTION app.list_staff_data_rights_requests(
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
      AND r.status='PENDING' AND r.scope_review_claimed_at IS NULL
      AND (p_cursor_at IS NULL OR (r.submitted_at,r.id) < (p_cursor_at,p_cursor_id))
    ORDER BY r.submitted_at DESC,r.id DESC LIMIT 51;
  PERFORM 1 FROM app.staff_data_rights_scope(p_case,p_epoch,p_expires_at);
END;
$$;

CREATE FUNCTION app.claim_staff_data_rights_request(
  p_case uuid, p_request uuid, p_epoch integer, p_expires_at timestamptz,
  p_assignment uuid, p_parent uuid, p_key bytea, p_hash text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  scope record;
  target public.data_requests;
  prior public.idempotency_keys;
  v_account uuid := public.app_account_id();
  v_person uuid := public.app_person_id();
  v_claim_time timestamptz;
  v_receipt jsonb;
BEGIN
  SELECT * INTO STRICT scope FROM app.staff_data_rights_scope(p_case,p_epoch,p_expires_at);
  IF scope.assignment_id IS DISTINCT FROM p_assignment OR scope.parent_grant_id IS DISTINCT FROM p_parent THEN
    RAISE EXCEPTION 'DATA_RIGHTS_CASE_UNAVAILABLE' USING ERRCODE = 'P9204';
  END IF;
  PERFORM set_config('app.data_rights_review_case',p_case::text,true),
    set_config('app.data_rights_review_family',scope.family_id::text,true);
  SELECT * INTO target FROM public.data_requests r WHERE r.family_id=scope.family_id AND r.case_id=p_case
    AND r.id=p_request AND r.status='PENDING' FOR UPDATE;
  IF target.id IS NULL THEN RAISE EXCEPTION 'DATA_RIGHTS_CASE_UNAVAILABLE' USING ERRCODE = 'P9204'; END IF;
  PERFORM 1 FROM app.staff_data_rights_scope(p_case,p_epoch,p_expires_at);

  SELECT * INTO prior FROM public.idempotency_keys receipt WHERE receipt.actor_account_id=v_account
    AND receipt.command_type='DATA_REQUEST_SCOPE_REVIEW_CLAIM' AND receipt.idempotency_key_bytes=p_key;
  IF prior.id IS NOT NULL THEN
    IF prior.request_hash IS DISTINCT FROM p_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_MISMATCH' USING ERRCODE = 'P9290';
    END IF;
    IF target.scope_review_claim_account_id IS DISTINCT FROM v_account
      OR target.scope_review_claim_person_id IS DISTINCT FROM v_person
      OR target.scope_review_claim_assignment_id IS DISTINCT FROM p_assignment
      OR target.scope_review_claim_parent_grant_id IS DISTINCT FROM p_parent THEN
      RAISE EXCEPTION 'DATA_RIGHTS_CASE_UNAVAILABLE' USING ERRCODE = 'P9204';
    END IF;
    v_receipt := jsonb_build_object('requestId', p_request, 'claimedAt',
      to_char(target.scope_review_claimed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
    IF prior.response_status <> 200 OR prior.response_body IS DISTINCT FROM v_receipt THEN
      RAISE EXCEPTION 'DATA_RIGHTS_CLAIM_RECEIPT_MISMATCH' USING ERRCODE = '23514';
    END IF;
    RETURN prior.response_body;
  END IF;
  IF target.scope_review_claimed_at IS NOT NULL THEN
    RAISE EXCEPTION 'DATA_REQUEST_CLAIM_CONFLICT' USING ERRCODE = 'P9291';
  END IF;
  PERFORM set_config('app.data_rights_review_epoch', p_epoch::text, true),
    set_config('app.data_rights_review_expires_at', p_expires_at::text, true),
    set_config('app.data_rights_review_key', encode(p_key, 'hex'), true);
  v_claim_time := clock_timestamp();
  v_receipt := jsonb_build_object('requestId', p_request, 'claimedAt',
    to_char(v_claim_time AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
  UPDATE public.data_requests
    SET scope_review_claimed_at=v_claim_time, scope_review_claim_account_id=v_account,
        scope_review_claim_person_id=v_person, scope_review_claim_assignment_id=p_assignment,
        scope_review_claim_parent_grant_id=p_parent
    WHERE id=p_request AND family_id=scope.family_id AND case_id=p_case;
  IF NOT FOUND THEN RAISE EXCEPTION 'DATA_RIGHTS_CLAIM_MISSING' USING ERRCODE = '23514'; END IF;
  INSERT INTO public.business_audit_events
    (family_id,actor_account_id,event_type,resource_type,resource_id,occurred_at)
    VALUES (scope.family_id,v_account,'DATA_REQUEST_SCOPE_REVIEW_CLAIMED','DATA_REQUEST',p_request,v_claim_time);
  INSERT INTO public.idempotency_keys
    (actor_account_id,command_type,idempotency_key,idempotency_key_bytes,request_hash,response_status,response_body)
    VALUES (v_account,'DATA_REQUEST_SCOPE_REVIEW_CLAIM',NULL,p_key,p_hash,200,v_receipt);
  PERFORM 1 FROM app.staff_data_rights_scope(p_case,p_epoch,p_expires_at);
  RETURN v_receipt;
END;
$$;

REVOKE ALL ON FUNCTION app.list_staff_data_rights_requests(uuid,integer,timestamptz,uuid,uuid,timestamptz,uuid),
  app.claim_staff_data_rights_request(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.list_staff_data_rights_requests(uuid,integer,timestamptz,uuid,uuid,timestamptz,uuid),
  app.claim_staff_data_rights_request(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text) TO xiaoshuyin_app;

CREATE FUNCTION app.require_staff_data_rights_claim_settlement()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  scope record;
  expected_receipt jsonb := jsonb_build_object('requestId', NEW.id, 'claimedAt',
    to_char(NEW.scope_review_claimed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
BEGIN
  SELECT * INTO STRICT scope FROM app.staff_data_rights_scope(
    NEW.case_id, nullif(current_setting('app.data_rights_review_epoch',true),'')::integer,
    nullif(current_setting('app.data_rights_review_expires_at',true),'')::timestamptz);
  IF scope.family_id IS DISTINCT FROM NEW.family_id
    OR scope.assignment_id IS DISTINCT FROM NEW.scope_review_claim_assignment_id
    OR scope.parent_grant_id IS DISTINCT FROM NEW.scope_review_claim_parent_grant_id
    OR NEW.scope_review_claim_account_id IS DISTINCT FROM public.app_account_id()
    OR NEW.scope_review_claim_person_id IS DISTINCT FROM public.app_person_id()
    OR NOT EXISTS (
      SELECT 1 FROM public.business_audit_events a
      WHERE a.resource_id=NEW.id AND a.family_id=NEW.family_id
        AND a.actor_account_id=NEW.scope_review_claim_account_id
        AND a.event_type='DATA_REQUEST_SCOPE_REVIEW_CLAIMED' AND a.resource_type='DATA_REQUEST'
        AND a.occurred_at=NEW.scope_review_claimed_at AND a.metadata='{}'::jsonb
        AND a.xmin=pg_current_xact_id()::xid
    ) OR NOT EXISTS (
      SELECT 1 FROM public.idempotency_keys receipt
      WHERE receipt.actor_account_id=NEW.scope_review_claim_account_id
        AND receipt.command_type='DATA_REQUEST_SCOPE_REVIEW_CLAIM'
        AND receipt.idempotency_key_bytes=decode(current_setting('app.data_rights_review_key',true),'hex')
        AND receipt.response_status=200 AND receipt.response_body=expected_receipt
        AND receipt.xmin=pg_current_xact_id()::xid
    ) THEN
    RAISE EXCEPTION 'DATA_RIGHTS_CLAIM_UNSETTLED' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION app.require_staff_data_rights_claim_settlement() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER data_request_scope_review_claim_settlement
  AFTER UPDATE ON public.data_requests DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD.scope_review_claimed_at IS NULL AND NEW.scope_review_claimed_at IS NOT NULL)
  EXECUTE FUNCTION app.require_staff_data_rights_claim_settlement();
