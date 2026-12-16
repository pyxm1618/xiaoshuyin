-- U18 / V1-C33. 089 submission and 092 claim do not start the clock.
-- The application never owns a transition or a direct propagation write.
ALTER TABLE public.data_requests
  ADD COLUMN verified_at timestamptz,
  ADD COLUMN online_due_at timestamptz,
  DROP CONSTRAINT data_requests_status_check,
  ADD CONSTRAINT data_requests_status_check CHECK (
    (status = 'PENDING' AND verified_at IS NULL AND online_due_at IS NULL)
    OR (status IN ('IN_PROGRESS','FAILED','PARTIAL')
      AND scope_review_claimed_at IS NOT NULL AND verified_at IS NOT NULL
      AND isfinite(verified_at) AND verified_at >= scope_review_claimed_at
      AND online_due_at IS NOT NULL AND online_due_at = verified_at + interval '168 hours')
  ),
  ADD CONSTRAINT data_requests_verified_identity UNIQUE (id, message_id, verified_at);

-- Keep the original pending index for 089 ON CONFLICT. Never reopen the same
-- request by switching out of PENDING or by submitting under a different key.
CREATE UNIQUE INDEX data_requests_permanent_scope ON public.data_requests
  (requester_account_id, requester_person_id, request_type, scope_kind, family_id, case_id, message_id);

-- No body, candidate output, recipient, or human-supplied description.
-- A category-level unknown is distinct from a proven empty category.
CREATE TABLE app.own_message_propagation (
  request_id uuid NOT NULL,
  message_id uuid NOT NULL,
  verified_at timestamptz NOT NULL,
  scope_version integer NOT NULL CHECK (scope_version = 1),
  category text NOT NULL CHECK (category IN (
    'SOURCE','EVIDENCE','CASE_PLAN_TASK','AI_RUN_CONTEXT_CACHE','MEMORY_EMBEDDING_INDEX',
    'SCHEDULE_JOB','EXPORT','OBSERVABILITY','CONTROLLED_OBJECT')),
  reference_kind text NOT NULL CHECK (reference_kind IN (
    'CATEGORY','MESSAGE','ASSERTION','OBSERVATION','RUN','CASE','PLAN','TASK','MEMORY',
    'EMBEDDING','INDEX','SCHEDULE','JOB','EXPORT','SAMPLE','OBJECT','CONTEXT','CACHE')),
  reference_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('UNVERIFIED','PENDING','NO_MATCH','FAILED')),
  proof_id uuid,
  PRIMARY KEY (request_id, scope_version, category, reference_kind, reference_id),
  FOREIGN KEY (request_id, message_id, verified_at)
    REFERENCES public.data_requests (id, message_id, verified_at) ON DELETE RESTRICT,
  CHECK ((state IN ('NO_MATCH','FAILED')) = (proof_id IS NOT NULL)),
  CHECK (reference_kind <> 'CATEGORY' OR (reference_id = request_id AND state <> 'PENDING')),
  CHECK (state <> 'NO_MATCH' OR reference_kind = 'CATEGORY'),
  CHECK (category <> 'SOURCE' OR
    (reference_kind = 'MESSAGE' AND reference_id = message_id AND state IN ('PENDING','FAILED'))),
  CHECK (reference_kind <> 'MESSAGE' OR category = 'SOURCE')
);
ALTER TABLE app.own_message_propagation ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.own_message_propagation FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app.own_message_propagation FROM PUBLIC, xiaoshuyin_app;

-- Use the physical message row as the version boundary. PostgreSQL's FK
-- key locks serialize new exact references against a stop. A late write with
-- the old false key cannot attach to a stopped message. The original three
-- FKs, 080 visit occupancy, 085 links and historical receipts remain intact.
ALTER TABLE public.dialogue_messages
  ADD COLUMN rights_stopped boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT dialogue_messages_stop_key UNIQUE (id, family_id, case_id, rights_stopped);
ALTER TABLE public.ai_runs
  ADD COLUMN rights_stopped boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT ai_runs_stop_source_fk FOREIGN KEY (message_id, family_id, case_id, rights_stopped)
    REFERENCES public.dialogue_messages (id, family_id, case_id, rights_stopped) ON UPDATE CASCADE;
ALTER TABLE public.assertions
  ADD COLUMN rights_stopped boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT assertions_stop_source_fk FOREIGN KEY (source_message_id, family_id, case_id, rights_stopped)
    REFERENCES public.dialogue_messages (id, family_id, case_id, rights_stopped) ON UPDATE CASCADE;
ALTER TABLE public.observations
  ADD COLUMN rights_stopped boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT observations_stop_source_fk FOREIGN KEY (source_message_id, family_id, case_id, rights_stopped)
    REFERENCES public.dialogue_messages (id, family_id, case_id, rights_stopped) ON UPDATE CASCADE;

-- An ordinary writer cannot supply a pre-stopped source or reverse a stop.
-- Safety still needs the original live assignment check and permissive policy.
CREATE POLICY messages_rights_stop ON public.dialogue_messages AS RESTRICTIVE
  USING (NOT rights_stopped OR CASE WHEN current_user = 'xiaoshuyin_app'
    THEN app.staff_case_authorized(case_id) ELSE current_user='xiaoshuyin_migrator'
      AND public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
      AND id=nullif(current_setting('app.verify_message',true),'')::uuid END)
  WITH CHECK (NOT rights_stopped OR (current_user='xiaoshuyin_migrator'
    AND public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND id=nullif(current_setting('app.verify_message',true),'')::uuid));
CREATE POLICY assertions_rights_stop ON public.assertions AS RESTRICTIVE
  USING (NOT rights_stopped OR CASE WHEN current_user = 'xiaoshuyin_app'
    THEN app.staff_case_authorized(case_id) ELSE current_user='xiaoshuyin_migrator'
      AND public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
      AND id=nullif(current_setting('app.verify_reference',true),'')::uuid
      AND source_message_id=nullif(current_setting('app.verify_message',true),'')::uuid END)
  WITH CHECK (NOT rights_stopped);
CREATE POLICY observations_rights_stop ON public.observations AS RESTRICTIVE
  USING (NOT rights_stopped OR CASE WHEN current_user = 'xiaoshuyin_app'
    THEN app.staff_case_authorized(case_id) ELSE current_user='xiaoshuyin_migrator'
      AND public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
      AND id=nullif(current_setting('app.verify_reference',true),'')::uuid
      AND source_message_id=nullif(current_setting('app.verify_message',true),'')::uuid END)
  WITH CHECK (NOT rights_stopped);
-- 097 may only perform the original terminal expiry transition. A withdrawn
-- source can never be claimed, reserved, dispatched or released through 071.
CREATE POLICY ai_runs_rights_stop ON public.ai_runs AS RESTRICTIVE
  USING (NOT rights_stopped OR
    (current_user = 'xiaoshuyin_migrator' AND session_user = 'xiaoshuyin_task_expiry'))
  WITH CHECK (NOT rights_stopped OR
    (current_user = 'xiaoshuyin_migrator' AND session_user = 'xiaoshuyin_task_expiry'));

-- FOR SHARE requires UPDATE eligibility even when no field can be changed.
-- Reuse the existing family SELECT policy; grant no new table privilege.
CREATE POLICY messages_rights_use_lock ON public.dialogue_messages
  FOR UPDATE TO xiaoshuyin_migrator USING (
    public.app_current_purpose() = 'FAMILY_MANAGEMENT'
    AND family_id = public.app_family_id()
    AND actor_account_id = public.app_account_id()
    AND source_person_id = public.app_person_id()
  ) WITH CHECK (false);

CREATE FUNCTION app.lock_own_message_for_use(p_family uuid, p_case uuid, p_message uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM 1 FROM public.dialogue_messages m
    WHERE m.id = p_message AND m.case_id = p_case AND m.family_id = p_family
      AND public.app_current_purpose() = 'FAMILY_MANAGEMENT'
      AND m.family_id = public.app_family_id() AND m.actor_account_id = public.app_account_id()
      AND m.source_person_id = public.app_person_id() AND NOT m.rights_stopped
    FOR SHARE NOWAIT;
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION app.lock_own_message_for_use(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lock_own_message_for_use(uuid, uuid, uuid) TO xiaoshuyin_app;

-- A stop must not turn an ambiguous second into an identifiable answer.
-- Snapshot only the original link identity and whole UTC second at the edge.
-- No family-visible SELECT on the stopped message is required afterwards.
CREATE TABLE app.stopped_answer_seconds (
  message_id uuid PRIMARY KEY,
  actor_account_id uuid NOT NULL,
  source_person_id uuid NOT NULL,
  case_id uuid NOT NULL,
  recorded_second timestamptz NOT NULL
);
ALTER TABLE app.stopped_answer_seconds ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.stopped_answer_seconds FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app.stopped_answer_seconds FROM PUBLIC, xiaoshuyin_app;
CREATE POLICY stopped_answer_capture ON app.stopped_answer_seconds FOR INSERT TO xiaoshuyin_migrator
  WITH CHECK (public.app_current_purpose() = 'DATA_RIGHTS_STAFF_REVIEW');
CREATE POLICY stopped_answer_tie ON app.stopped_answer_seconds FOR SELECT TO xiaoshuyin_app
  USING (actor_account_id = public.app_account_id() AND source_person_id = public.app_person_id()
    AND public.app_current_purpose() = 'FAMILY_MANAGEMENT'
    AND EXISTS (SELECT FROM public.a2001_first_answer_links l
      WHERE l.message_id = stopped_answer_seconds.message_id
        AND l.case_id = stopped_answer_seconds.case_id
        AND l.family_id = public.app_family_id() AND l.caregiver_person_id = public.app_person_id())
    AND EXISTS (SELECT FROM public.a2001_first_answer_links sibling
      JOIN public.dialogue_messages m ON m.id = sibling.message_id
        AND m.case_id = sibling.case_id AND m.family_id = sibling.family_id
      WHERE sibling.case_id = stopped_answer_seconds.case_id
        AND sibling.family_id = public.app_family_id() AND sibling.caregiver_person_id = public.app_person_id()
        AND m.actor_account_id = public.app_account_id() AND m.source_person_id = public.app_person_id()
        AND date_trunc('second',m.recorded_at,'UTC') = stopped_answer_seconds.recorded_second));
GRANT SELECT (case_id, recorded_second) ON app.stopped_answer_seconds TO xiaoshuyin_app;

CREATE FUNCTION app.capture_stopped_answer_second()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO app.stopped_answer_seconds (message_id, actor_account_id, source_person_id, case_id, recorded_second)
  VALUES (OLD.id, OLD.actor_account_id, OLD.source_person_id, OLD.case_id, date_trunc('second',OLD.recorded_at,'UTC'));
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION app.capture_stopped_answer_second() FROM PUBLIC;
CREATE TRIGGER capture_stopped_answer_second AFTER UPDATE OF rights_stopped ON public.dialogue_messages
  FOR EACH ROW WHEN (NOT OLD.rights_stopped AND NEW.rights_stopped)
  EXECUTE FUNCTION app.capture_stopped_answer_second();

-- The 092 claim never restarts after verification. Only its original receipt survives.
CREATE OR REPLACE FUNCTION app.guard_data_request_scope_review_claim()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NEW.scope_review_claimed_at IS NULL AND NEW.status = 'PENDING' THEN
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
  IF TG_OP='UPDATE' AND current_user='xiaoshuyin_migrator'
    AND public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND OLD.scope_review_claim_account_id=public.app_account_id()
    AND OLD.scope_review_claim_person_id=public.app_person_id()
    AND OLD.status='PENDING' AND NEW.status='IN_PROGRESS'
    AND OLD.id::text=current_setting('app.verify_request',true)
    AND (to_jsonb(OLD) - ARRAY['status','verified_at','online_due_at']) =
        (to_jsonb(NEW) - ARRAY['status','verified_at','online_due_at']) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'DATA_REQUEST_SCOPE_REVIEW_IMMUTABLE' USING ERRCODE = '23514';
END;
$$;
CREATE OR REPLACE FUNCTION app.claim_staff_data_rights_request(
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
    AND r.id=p_request AND (r.status='PENDING' OR (
      r.scope_review_claim_account_id=v_account AND r.scope_review_claim_person_id=v_person
      AND r.scope_review_claim_assignment_id=p_assignment AND r.scope_review_claim_parent_grant_id=p_parent
      AND EXISTS (SELECT FROM public.idempotency_keys i WHERE i.actor_account_id=v_account
        AND i.command_type='DATA_REQUEST_SCOPE_REVIEW_CLAIM' AND i.idempotency_key_bytes=p_key
        AND i.request_hash=p_hash AND i.response_body->>'requestId'=p_request::text))) FOR UPDATE;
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

DO $$
DECLARE original text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO STRICT original FROM pg_constraint
    WHERE conrelid = 'public.idempotency_keys'::regclass AND conname = 'idempotency_keys_command_type_check';
  EXECUTE format('ALTER TABLE public.idempotency_keys DROP CONSTRAINT idempotency_keys_command_type_check,
    ADD CONSTRAINT idempotency_keys_command_type_check CHECK ((%s) OR command_type = ''DATA_REQUEST_VERIFY_SCOPE'')', original);
  SELECT pg_get_expr(conbin, conrelid) INTO STRICT original FROM pg_constraint
    WHERE conrelid = 'public.idempotency_keys'::regclass AND conname = 'idempotency_keys_key_representation_check';
  EXECUTE format('ALTER TABLE public.idempotency_keys DROP CONSTRAINT idempotency_keys_key_representation_check,
    ADD CONSTRAINT idempotency_keys_key_representation_check CHECK (
      CASE WHEN command_type = ''DATA_REQUEST_VERIFY_SCOPE'' THEN
        idempotency_key IS NULL AND idempotency_key_bytes IS NOT NULL
        AND octet_length(idempotency_key_bytes) BETWEEN 16 AND 256
        AND mod(octet_length(idempotency_key_bytes), 2) = 0 ELSE (%s) END)', original);
  SELECT pg_get_expr(conbin, conrelid) INTO STRICT original FROM pg_constraint
    WHERE conrelid = 'public.business_audit_events'::regclass AND conname = 'business_audit_events_event_type_check';
  EXECUTE format('ALTER TABLE public.business_audit_events DROP CONSTRAINT business_audit_events_event_type_check,
    ADD CONSTRAINT business_audit_events_event_type_check CHECK ((%s) OR event_type = ''DATA_REQUEST_SCOPE_VERIFIED'')', original);
END;
$$;

ALTER TABLE public.business_audit_events DROP CONSTRAINT data_request_audit_pair,
  ADD CONSTRAINT data_request_audit_pair CHECK ((resource_type = 'DATA_REQUEST') =
    (event_type IN ('DATA_REQUEST_SUBMITTED', 'DATA_REQUEST_SCOPE_REVIEW_CLAIMED', 'DATA_REQUEST_SCOPE_VERIFIED')));
CREATE UNIQUE INDEX business_audit_data_request_scope_verified
  ON public.business_audit_events (resource_id) WHERE event_type = 'DATA_REQUEST_SCOPE_VERIFIED';


GRANT SELECT (verified_at,online_due_at) ON public.data_requests TO xiaoshuyin_app;
CREATE POLICY verify_audit_hidden ON public.business_audit_events AS RESTRICTIVE TO xiaoshuyin_app
  USING (event_type <> 'DATA_REQUEST_SCOPE_VERIFIED') WITH CHECK (event_type <> 'DATA_REQUEST_SCOPE_VERIFIED');
CREATE POLICY verify_slot_hidden ON public.idempotency_keys AS RESTRICTIVE TO xiaoshuyin_app
  USING (command_type <> 'DATA_REQUEST_VERIFY_SCOPE') WITH CHECK (command_type <> 'DATA_REQUEST_VERIFY_SCOPE');

-- Staff never assume a family identity. Only the verification transaction
-- can match these exact internal references after C3 revalidation.
CREATE POLICY verify_families ON public.families FOR SELECT TO xiaoshuyin_migrator
  USING (public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND id=nullif(current_setting('app.verify_family',true),'')::uuid);
CREATE POLICY verify_families_lock ON public.families FOR UPDATE TO xiaoshuyin_migrator
  USING (public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND id=nullif(current_setting('app.verify_family',true),'')::uuid) WITH CHECK (false);
CREATE POLICY verify_family_members ON public.family_members FOR SELECT TO xiaoshuyin_migrator
  USING (public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND family_id=nullif(current_setting('app.verify_family',true),'')::uuid
    AND person_id=nullif(current_setting('app.verify_person',true),'')::uuid);
CREATE POLICY verify_family_members_lock ON public.family_members FOR UPDATE TO xiaoshuyin_migrator
  USING (public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND family_id=nullif(current_setting('app.verify_family',true),'')::uuid
    AND person_id=nullif(current_setting('app.verify_person',true),'')::uuid) WITH CHECK (false);
CREATE POLICY verify_persons ON public.persons FOR SELECT TO xiaoshuyin_migrator
  USING (public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND id=nullif(current_setting('app.verify_person',true),'')::uuid);
CREATE POLICY verify_persons_lock ON public.persons FOR UPDATE TO xiaoshuyin_migrator
  USING (public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND id=nullif(current_setting('app.verify_person',true),'')::uuid) WITH CHECK (false);
CREATE POLICY verify_person_compliance_profiles ON public.person_compliance_profiles FOR SELECT TO xiaoshuyin_migrator
  USING (public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND person_id=nullif(current_setting('app.verify_person',true),'')::uuid);
CREATE POLICY verify_person_compliance_profiles_lock ON public.person_compliance_profiles FOR UPDATE TO xiaoshuyin_migrator
  USING (public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND person_id=nullif(current_setting('app.verify_person',true),'')::uuid) WITH CHECK (false);
CREATE POLICY verify_case_events ON public.case_events FOR SELECT TO xiaoshuyin_migrator
  USING (public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND actor_account_id=nullif(current_setting('app.verify_account',true),'')::uuid
    AND family_id=nullif(current_setting('app.verify_family',true),'')::uuid AND event_type='CASE_CREATED');
CREATE POLICY verify_cases ON public.cases FOR SELECT TO xiaoshuyin_migrator
  USING (public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND family_id=nullif(current_setting('app.verify_family',true),'')::uuid);
CREATE POLICY verify_cases_lock ON public.cases FOR UPDATE TO xiaoshuyin_migrator
  USING (public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND family_id=nullif(current_setting('app.verify_family',true),'')::uuid) WITH CHECK (false);
CREATE POLICY verify_scene_node_states ON public.scene_node_states FOR SELECT TO xiaoshuyin_migrator
  USING (public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND case_id=nullif(current_setting('app.verify_case',true),'')::uuid);
CREATE POLICY verify_scene_node_states_lock ON public.scene_node_states FOR UPDATE TO xiaoshuyin_migrator
  USING (public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND case_id=nullif(current_setting('app.verify_case',true),'')::uuid) WITH CHECK (false);
CREATE POLICY verify_dialogue_messages ON public.dialogue_messages FOR SELECT TO xiaoshuyin_migrator
  USING (public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND id=nullif(current_setting('app.verify_message',true),'')::uuid);
CREATE POLICY verify_dialogue_messages_lock ON public.dialogue_messages FOR UPDATE TO xiaoshuyin_migrator
  USING (public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND id=nullif(current_setting('app.verify_message',true),'')::uuid) WITH CHECK (public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND id=nullif(current_setting('app.verify_message',true),'')::uuid AND rights_stopped);
CREATE POLICY verify_a2001_first_answer_links ON public.a2001_first_answer_links FOR SELECT TO xiaoshuyin_migrator
  USING (public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND message_id=nullif(current_setting('app.verify_message',true),'')::uuid);
CREATE POLICY verify_ai_runs ON public.ai_runs FOR SELECT TO xiaoshuyin_migrator
  USING (public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND message_id=nullif(current_setting('app.verify_message',true),'')::uuid);
CREATE POLICY verify_assertions ON public.assertions FOR SELECT TO xiaoshuyin_migrator
  USING (public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND source_message_id=nullif(current_setting('app.verify_message',true),'')::uuid);
CREATE POLICY verify_observations ON public.observations FOR SELECT TO xiaoshuyin_migrator
  USING (public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND source_message_id=nullif(current_setting('app.verify_message',true),'')::uuid);
CREATE POLICY verify_idempotency_keys ON public.idempotency_keys FOR SELECT TO xiaoshuyin_migrator
  USING (public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND actor_account_id=nullif(current_setting('app.verify_account',true),'')::uuid
    AND command_type IN ('CASE_MESSAGE_CREATE','CASE_CREATE_RECURRENCE','DATA_REQUEST_CREATE_SELF'));
CREATE POLICY verify_business_audit_events ON public.business_audit_events FOR SELECT TO xiaoshuyin_migrator
  USING (public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND family_id=nullif(current_setting('app.verify_family',true),'')::uuid
    AND (event_type IN ('MESSAGE_RECORDED','DATA_REQUEST_SUBMITTED')
      OR (event_type='CASE_CREATED' AND actor_account_id=nullif(current_setting('app.verify_account',true),'')::uuid)));
CREATE POLICY verify_audit_insert ON public.business_audit_events FOR INSERT TO xiaoshuyin_migrator
  WITH CHECK (event_type='DATA_REQUEST_SCOPE_VERIFIED' AND actor_account_id=public.app_account_id()
    AND public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND resource_id=nullif(current_setting('app.verify_request',true),'')::uuid
    AND family_id=nullif(current_setting('app.verify_family',true),'')::uuid);
CREATE POLICY verify_audit_read ON public.business_audit_events FOR SELECT TO xiaoshuyin_migrator
  USING (event_type='DATA_REQUEST_SCOPE_VERIFIED' AND actor_account_id=public.app_account_id()
    AND public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND resource_id=nullif(current_setting('app.verify_request',true),'')::uuid);
CREATE POLICY verify_propagation_read ON app.own_message_propagation FOR SELECT TO xiaoshuyin_migrator
  USING (public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND request_id=nullif(current_setting('app.verify_request',true),'')::uuid);
CREATE POLICY verify_propagation_insert ON app.own_message_propagation FOR INSERT TO xiaoshuyin_migrator
  WITH CHECK (public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND request_id=nullif(current_setting('app.verify_request',true),'')::uuid
    AND message_id=nullif(current_setting('app.verify_message',true),'')::uuid);
CREATE POLICY verify_self_request ON public.data_requests FOR SELECT TO xiaoshuyin_migrator
  USING (public.app_current_purpose()='DATA_RIGHTS_SELF_READ'
    AND requester_account_id=public.app_account_id() AND requester_person_id=public.app_person_id()
    AND verified_at IS NOT NULL AND app.data_request_is_adult_self(requester_account_id,requester_person_id));
CREATE POLICY verify_self_progress ON app.own_message_propagation FOR SELECT TO xiaoshuyin_migrator
  USING (public.app_current_purpose()='DATA_RIGHTS_SELF_READ'
    AND EXISTS (SELECT FROM public.data_requests r WHERE r.id=request_id AND r.verified_at IS NOT NULL));

CREATE FUNCTION app.own_scope_progress(p_request uuid)
RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT array_agg(c.category ORDER BY c.position)
  FROM unnest(ARRAY['SOURCE','EVIDENCE','CASE_PLAN_TASK','AI_RUN_CONTEXT_CACHE','MEMORY_EMBEDDING_INDEX',
    'SCHEDULE_JOB','EXPORT','OBSERVABILITY','CONTROLLED_OBJECT']) WITH ORDINALITY AS c(category,position)
  WHERE public.app_current_purpose()='DATA_RIGHTS_SELF_READ' AND EXISTS (
    SELECT FROM app.own_message_propagation p WHERE p.request_id=p_request
      AND p.category=c.category AND p.state <> 'NO_MATCH')
$$;
REVOKE ALL ON FUNCTION app.own_scope_progress(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.own_scope_progress(uuid) TO xiaoshuyin_app;

CREATE FUNCTION app.own_verified_submission(p_family uuid,p_case uuid,p_message uuid,p_key bytea,p_hash text)
RETURNS TABLE(code integer,receipt jsonb) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT i.response_status::integer,i.response_body FROM public.data_requests r
  JOIN public.idempotency_keys i ON i.actor_account_id=r.requester_account_id
    AND i.command_type='DATA_REQUEST_CREATE_SELF' AND i.idempotency_key_bytes=p_key
    AND i.request_hash=p_hash AND i.response_status IN (200,201)
    AND i.response_body=jsonb_build_object('id',r.id,'type',r.request_type,'scopeKind',r.scope_kind,
      'statusAtSubmission','PENDING','submittedAt',to_char(r.submitted_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
  WHERE public.app_current_purpose()='DATA_RIGHTS_SELF_READ' AND r.verified_at IS NOT NULL
    AND r.family_id=p_family AND r.case_id=p_case AND r.message_id=p_message
    AND r.requester_account_id=public.app_account_id() AND r.requester_person_id=public.app_person_id()
$$;
REVOKE ALL ON FUNCTION app.own_verified_submission(uuid,uuid,uuid,bytea,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.own_verified_submission(uuid,uuid,uuid,bytea,text) TO xiaoshuyin_app;

-- An exact, terminal 070 receipt is the only execution history admitted here.
-- A task-capable Run must first acquire its own 031/032 stop interlock.
CREATE FUNCTION app.verify_own_answer_source(r public.data_requests)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  run_id uuid;
  intake jsonb;
  claim jsonb;
BEGIN
  PERFORM 1 FROM public.accounts a
    JOIN public.persons p ON p.account_id=a.id
    JOIN public.person_compliance_profiles profile ON profile.person_id=p.id
    JOIN public.families f ON f.created_by_person_id=p.id
    JOIN public.family_members fm ON fm.family_id=f.id AND fm.person_id=p.id
    JOIN public.cases c ON c.family_id=f.id
    WHERE a.id=r.requester_account_id AND a.status='ACTIVE' AND p.id=r.requester_person_id
      AND f.id=r.family_id AND c.id=r.case_id AND profile.age_band='ADULT' AND NOT profile.minor_mode
      AND profile.effective_at<=clock_timestamp() AND profile.verified_source IN
        ('SELF_STATEMENT','OTHER_MEMBER_RELAY','GUARDIAN_RELAY','GUARDIAN_OBSERVATION')
    FOR SHARE OF a,p,profile,f,fm,c NOWAIT;
  IF NOT FOUND THEN RAISE EXCEPTION 'REQUESTER_SCOPE_CONFLICT' USING ERRCODE='P9291'; END IF;

  SELECT run.id INTO run_id FROM public.dialogue_messages m
    JOIN public.a2001_first_answer_links l ON (l.message_id,l.family_id,l.case_id)=(m.id,m.family_id,m.case_id)
    JOIN public.scene_node_states n ON (n.id,n.family_id,n.case_id)=(l.node_id,l.family_id,l.case_id)
    JOIN public.ai_runs run ON (run.message_id,run.family_id,run.case_id)=(m.id,m.family_id,m.case_id)
    WHERE m.id=r.message_id AND m.case_id=r.case_id AND m.family_id=r.family_id
      AND m.actor_account_id=r.requester_account_id AND m.source_person_id=r.requester_person_id
      AND NOT m.rights_stopped AND m.initial_statement_source IS NULL AND m.initial_statement_case_version IS NULL
      AND l.caregiver_person_id=r.requester_person_id AND n.node_code='A2001' AND n.scene_package_version='v1'
      AND l.question_version='digital-use-family-triage-content-v1' AND l.visit_id IS NOT NULL
      AND run.actor_account_id=r.requester_account_id AND run.actor_person_id=r.requester_person_id
      AND run.case_version=l.case_version AND run.task_name IS NULL AND run.status='FAILED'
      AND run.error_code='DIALOGUE_RUNTIME_UNAVAILABLE' AND NOT run.rights_stopped
    FOR UPDATE OF m NOWAIT FOR SHARE OF n NOWAIT;
  IF NOT FOUND THEN RAISE EXCEPTION 'SOURCE_SCOPE_CONFLICT' USING ERRCODE='P9291'; END IF;

  intake := jsonb_build_object('id',r.id,'type','DELETE','scopeKind','OWN_DIALOGUE_MESSAGE',
    'statusAtSubmission','PENDING','submittedAt',to_char(r.submitted_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
  claim := jsonb_build_object('requestId',r.id,'claimedAt',
    to_char(r.scope_review_claimed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
  IF NOT (SELECT count(*)=1 AND bool_and(i.response_status=201 AND i.response_body=jsonb_build_object(
        'message_id',r.message_id,'run_id',run_id,'persisted',true,'state','FAILED','error_code','DIALOGUE_RUNTIME_UNAVAILABLE'))
      FROM public.idempotency_keys i WHERE i.actor_account_id=r.requester_account_id
        AND i.command_type='CASE_MESSAGE_CREATE'
        AND (i.response_body->>'message_id'=r.message_id::text OR i.response_body->>'run_id'=run_id::text))
    OR NOT (SELECT count(*) FILTER (WHERE i.response_status=201)=1
        AND bool_and(i.response_status IN (200,201) AND i.response_body=intake)
      FROM public.idempotency_keys i WHERE i.actor_account_id=r.requester_account_id
        AND i.command_type='DATA_REQUEST_CREATE_SELF' AND i.response_body->>'id'=r.id::text)
    OR NOT (SELECT count(*)=1 AND bool_and(i.response_status=200 AND i.response_body=claim)
      FROM public.idempotency_keys i WHERE i.actor_account_id=r.scope_review_claim_account_id
        AND i.command_type='DATA_REQUEST_SCOPE_REVIEW_CLAIM' AND i.response_body->>'requestId'=r.id::text)
    OR NOT EXISTS (SELECT FROM public.business_audit_events a WHERE a.family_id=r.family_id
      AND a.actor_account_id=r.requester_account_id AND a.resource_id=r.message_id
      AND a.resource_type='DIALOGUE_MESSAGE' AND a.event_type='MESSAGE_RECORDED')
    OR NOT EXISTS (SELECT FROM public.business_audit_events a WHERE a.family_id=r.family_id
      AND a.actor_account_id=r.requester_account_id AND a.resource_id=r.id
      AND a.resource_type='DATA_REQUEST' AND a.event_type='DATA_REQUEST_SUBMITTED')
    OR NOT EXISTS (SELECT FROM public.business_audit_events a WHERE a.family_id=r.family_id
      AND a.actor_account_id=r.scope_review_claim_account_id AND a.resource_id=r.id
      AND a.resource_type='DATA_REQUEST' AND a.event_type='DATA_REQUEST_SCOPE_REVIEW_CLAIMED'
      AND a.occurred_at=r.scope_review_claimed_at)
    THEN RAISE EXCEPTION 'SCOPE_RECEIPT_CONFLICT' USING ERRCODE='P9291';
  END IF;

  -- The denominator is links in both directions, not visible receipts.
  IF EXISTS (SELECT FROM app.case_recurrence_links l
    LEFT JOIN public.idempotency_keys i ON i.id=l.idempotency_slot_id
    LEFT JOIN public.cases src ON src.id=l.source_case_id AND src.family_id=l.family_id
    WHERE l.family_id=r.family_id AND r.case_id IN (l.source_case_id,l.result_case_id)
      AND (i.actor_account_id IS DISTINCT FROM r.requester_account_id
        OR i.command_type IS DISTINCT FROM 'CASE_CREATE_RECURRENCE' OR i.response_status IS DISTINCT FROM 201
        OR src.version IS DISTINCT FROM l.source_version
        OR src.status IS DISTINCT FROM 'CLOSED' OR src.phase IS DISTINCT FROM 'CLOSED'
        OR jsonb_typeof(i.response_body->'primaryAtCreation') IS DISTINCT FROM 'boolean'
        OR NOT (SELECT count(*)=1 AND bool_and(
          e.metadata=jsonb_build_object('version',1,'primary',i.response_body->'primaryAtCreation')
          AND a.metadata=e.metadata AND i.response_body=jsonb_build_object(
            'sourceCaseId',l.source_case_id,'caseId',l.result_case_id,'caseVersionAtCreation',1,
            'primaryAtCreation',e.metadata->'primary'))
          FROM public.cases c JOIN public.case_events e ON e.case_id=c.id AND e.family_id=c.family_id
          JOIN public.business_audit_events a ON a.resource_id=c.id AND a.family_id=c.family_id
          WHERE c.id=l.result_case_id AND c.family_id=l.family_id AND c.created_by_person_id=r.requester_person_id
            AND e.actor_account_id=i.actor_account_id AND a.actor_account_id=i.actor_account_id
            AND a.resource_type='CASE' AND e.event_type='CASE_CREATED' AND a.event_type='CASE_CREATED'))) THEN
    RAISE EXCEPTION 'RECURRENCE_SCOPE_CONFLICT' USING ERRCODE='P9291';
  END IF;
  RETURN run_id;
END;
$$;
REVOKE ALL ON FUNCTION app.verify_own_answer_source(public.data_requests) FROM PUBLIC;

CREATE FUNCTION app.expected_own_propagation(r public.data_requests,p_run uuid)
RETURNS TABLE(category text,kind text,ref uuid,state text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
    SELECT 'SOURCE' AS category,'MESSAGE' AS kind,r.message_id AS ref,'PENDING' AS state
    UNION ALL SELECT 'AI_RUN_CONTEXT_CACHE','RUN',p_run,'PENDING'
    UNION ALL SELECT 'EVIDENCE','ASSERTION',a.id,'PENDING' FROM public.assertions a
      WHERE a.family_id=r.family_id AND a.case_id=r.case_id AND a.source_message_id=r.message_id
    UNION ALL SELECT 'EVIDENCE','OBSERVATION',o.id,'PENDING' FROM public.observations o
      WHERE o.family_id=r.family_id AND o.case_id=r.case_id AND o.source_message_id=r.message_id
    UNION ALL SELECT label,'CATEGORY',r.id,'UNVERIFIED' FROM unnest(ARRAY[
      'EVIDENCE','CASE_PLAN_TASK','AI_RUN_CONTEXT_CACHE','MEMORY_EMBEDDING_INDEX',
      'SCHEDULE_JOB','EXPORT','OBSERVABILITY','CONTROLLED_OBJECT']) AS label
$$;
REVOKE ALL ON FUNCTION app.expected_own_propagation(public.data_requests,uuid) FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION app.verify_staff_own_message_scope(
  p_case uuid, p_request uuid, p_epoch integer, p_expires_at timestamptz,
  p_assignment uuid, p_parent uuid, p_key bytea, p_hash text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  scope record;
  r public.data_requests;
  prior public.idempotency_keys;
  run_id uuid;
  verified timestamptz;
  receipt jsonb;
  expected_count integer;
  inserted_count integer;
BEGIN
  SELECT * INTO STRICT scope FROM app.staff_data_rights_scope(p_case,p_epoch,p_expires_at);
  IF scope.assignment_id IS DISTINCT FROM p_assignment OR scope.parent_grant_id IS DISTINCT FROM p_parent THEN
    RAISE EXCEPTION 'DATA_RIGHTS_CASE_UNAVAILABLE' USING ERRCODE='P9204';
  END IF;
  PERFORM set_config('app.data_rights_review_case',p_case::text,true),
    set_config('app.data_rights_review_family',scope.family_id::text,true);
  SELECT * INTO r FROM public.data_requests d WHERE d.id=p_request AND d.family_id=scope.family_id
    AND d.case_id=p_case AND d.request_type='DELETE' AND d.scope_kind='OWN_DIALOGUE_MESSAGE'
    AND d.scope_review_claim_account_id=public.app_account_id()
    AND d.scope_review_claim_person_id=public.app_person_id()
    AND d.scope_review_claim_assignment_id=p_assignment AND d.scope_review_claim_parent_grant_id=p_parent
    FOR UPDATE NOWAIT;
  IF NOT FOUND THEN RAISE EXCEPTION 'DATA_RIGHTS_CASE_UNAVAILABLE' USING ERRCODE='P9204'; END IF;
  SELECT * INTO prior FROM public.idempotency_keys i WHERE i.actor_account_id=public.app_account_id()
    AND i.command_type='DATA_REQUEST_VERIFY_SCOPE' AND i.idempotency_key_bytes=p_key;
  IF FOUND THEN
    IF prior.request_hash IS DISTINCT FROM p_hash OR r.verified_at IS NULL OR prior.response_status<>200
      OR prior.response_body IS DISTINCT FROM jsonb_build_object('requestId',r.id,
        'verifiedAt',to_char(r.verified_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'onlineDueAt',to_char(r.online_due_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) THEN
      RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_MISMATCH' USING ERRCODE='P9290';
    END IF;
    PERFORM 1 FROM app.staff_data_rights_scope(p_case,p_epoch,p_expires_at);
    RETURN prior.response_body;
  END IF;
  IF r.status<>'PENDING' THEN RAISE EXCEPTION 'SCOPE_ALREADY_VERIFIED' USING ERRCODE='P9291'; END IF;
  PERFORM set_config('app.verify_account',r.requester_account_id::text,true),
    set_config('app.verify_person',r.requester_person_id::text,true),
    set_config('app.verify_case',p_case::text,true), set_config('app.verify_family',r.family_id::text,true),
    set_config('app.verify_request',p_request::text,true), set_config('app.verify_message',r.message_id::text,true),
    set_config('app.verify_epoch',p_epoch::text,true),set_config('app.verify_expiry',p_expires_at::text,true),
    set_config('app.verify_key',encode(p_key,'hex'),true);
  run_id := app.verify_own_answer_source(r);
  verified := clock_timestamp();
  UPDATE public.data_requests SET status='IN_PROGRESS',verified_at=verified,online_due_at=verified+interval '168 hours'
    WHERE id=r.id AND status='PENDING' AND message_id=r.message_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'SCOPE_MISSING' USING ERRCODE='P9291'; END IF;

  -- Hold the source key through COMMIT. New FK references cannot slip past
  -- this inventory. Unproven categories remain explicit, never NO_MATCH.
  SELECT 10 + (SELECT count(*) FROM public.assertions a
      WHERE a.family_id=r.family_id AND a.case_id=r.case_id AND a.source_message_id=r.message_id)
    + (SELECT count(*) FROM public.observations o
      WHERE o.family_id=r.family_id AND o.case_id=r.case_id AND o.source_message_id=r.message_id)
    INTO expected_count;
  INSERT INTO app.own_message_propagation
    (request_id,message_id,verified_at,scope_version,category,reference_kind,reference_id,state)
  SELECT r.id,r.message_id,verified,1,item.category,item.kind,item.ref,item.state FROM (
    SELECT * FROM app.expected_own_propagation(r,run_id)
  ) item;
  GET DIAGNOSTICS inserted_count = ROW_COUNT;
  IF inserted_count <> expected_count THEN RAISE EXCEPTION 'PROPAGATION_INCOMPLETE' USING ERRCODE='P9291'; END IF;
  -- Rebuild the exact reference set while the source lock is held.
  -- After the stop, restrictive policies also hide these rows from the
  -- verifier. Preserve only a transaction-local digest for the commit check.
  PERFORM set_config('app.verify_manifest',encode(sha256(convert_to((
    SELECT jsonb_agg(jsonb_build_array(category,kind,ref,state) ORDER BY category,kind,ref)::text
    FROM app.expected_own_propagation(r,run_id)), 'UTF8')),'hex'),true);
  UPDATE public.dialogue_messages SET rights_stopped=true
    WHERE id=r.message_id AND family_id=r.family_id AND case_id=p_case AND NOT rights_stopped;
  IF NOT FOUND THEN RAISE EXCEPTION 'STOP_MISSING' USING ERRCODE='P9291'; END IF;
  receipt := jsonb_build_object('requestId',p_request,
    'verifiedAt',to_char(verified AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'onlineDueAt',to_char((verified+interval '168 hours') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
  INSERT INTO public.business_audit_events(family_id,actor_account_id,event_type,resource_type,resource_id,occurred_at)
    VALUES(r.family_id,public.app_account_id(),'DATA_REQUEST_SCOPE_VERIFIED','DATA_REQUEST',p_request,verified);
  INSERT INTO public.idempotency_keys(actor_account_id,command_type,idempotency_key,idempotency_key_bytes,request_hash,response_status,response_body)
    VALUES(public.app_account_id(),'DATA_REQUEST_VERIFY_SCOPE',NULL,p_key,p_hash,200,receipt);
  RETURN receipt;
END;
$$;
-- Activation requires a separate operational decision and recovery guarantees.
-- In particular neither PUBLIC nor the ordinary application gets this grant.
REVOKE ALL ON FUNCTION app.verify_staff_own_message_scope(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text)
  FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION app.require_verified_own_scope()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  live record;
BEGIN
  SELECT * INTO STRICT live FROM app.staff_data_rights_scope(NEW.case_id,
    nullif(current_setting('app.verify_epoch',true),'')::integer,
    nullif(current_setting('app.verify_expiry',true),'')::timestamptz);
  IF live.family_id IS DISTINCT FROM NEW.family_id
    OR live.assignment_id IS DISTINCT FROM NEW.scope_review_claim_assignment_id
    OR live.parent_grant_id IS DISTINCT FROM NEW.scope_review_claim_parent_grant_id
    OR NEW.scope_review_claim_account_id IS DISTINCT FROM public.app_account_id()
    OR NEW.scope_review_claim_person_id IS DISTINCT FROM public.app_person_id()
    OR NOT EXISTS (SELECT FROM public.dialogue_messages m WHERE m.id=NEW.message_id AND m.rights_stopped
      AND m.family_id=NEW.family_id AND m.case_id=NEW.case_id AND m.xmin=pg_current_xact_id()::xid)
    OR NOT EXISTS (SELECT FROM public.business_audit_events a WHERE a.resource_id=NEW.id
      AND a.family_id=NEW.family_id AND a.actor_account_id=public.app_account_id()
      AND a.event_type='DATA_REQUEST_SCOPE_VERIFIED' AND a.occurred_at=NEW.verified_at
      AND a.metadata='{}'::jsonb AND a.xmin=pg_current_xact_id()::xid)
    OR NOT EXISTS (SELECT FROM public.idempotency_keys i WHERE i.actor_account_id=public.app_account_id()
      AND i.command_type='DATA_REQUEST_VERIFY_SCOPE' AND i.response_status=200
      AND i.idempotency_key_bytes=decode(current_setting('app.verify_key',true),'hex')
      AND i.response_body=jsonb_build_object('requestId',NEW.id,
        'verifiedAt',to_char(NEW.verified_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'onlineDueAt',to_char(NEW.online_due_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
      AND i.xmin=pg_current_xact_id()::xid)
    OR (SELECT encode(sha256(convert_to(jsonb_agg(jsonb_build_array(category,reference_kind,reference_id,state)
        ORDER BY category,reference_kind,reference_id)::text,'UTF8')),'hex')
      FROM app.own_message_propagation WHERE request_id=NEW.id AND message_id=NEW.message_id
        AND verified_at=NEW.verified_at AND xmin=pg_current_xact_id()::xid)
      IS DISTINCT FROM current_setting('app.verify_manifest',true) THEN
    RAISE EXCEPTION 'VERIFIED_SCOPE_UNSETTLED' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION app.require_verified_own_scope() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER verified_own_scope_settlement AFTER UPDATE ON public.data_requests
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.verified_at IS NULL AND NEW.verified_at IS NOT NULL)
  EXECUTE FUNCTION app.require_verified_own_scope();

-- A recheck proves only the local stop, never deletion. Keep the attempt
-- history separate from the pending obligation, including after a retry.
CREATE TABLE app.own_evidence_stop_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL,
  scope_version integer NOT NULL,
  category text NOT NULL CHECK (category='EVIDENCE'),
  reference_kind text NOT NULL CHECK (reference_kind IN ('ASSERTION','OBSERVATION')),
  reference_id uuid NOT NULL,
  attempt_key uuid NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  result text NOT NULL CHECK (result IN ('STOP_CONFIRMED','STOP_MISMATCH','DATA_CORRUPTED')),
  UNIQUE (request_id,attempt_key),
  FOREIGN KEY (request_id,scope_version,category,reference_kind,reference_id)
    REFERENCES app.own_message_propagation ON DELETE RESTRICT
);
ALTER TABLE app.own_evidence_stop_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.own_evidence_stop_checks FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app.own_evidence_stop_checks FROM PUBLIC, xiaoshuyin_app;
CREATE POLICY stop_check_read ON app.own_evidence_stop_checks FOR SELECT TO xiaoshuyin_migrator
  USING (public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND request_id=nullif(current_setting('app.verify_request',true),'')::uuid);
CREATE POLICY stop_check_insert ON app.own_evidence_stop_checks FOR INSERT TO xiaoshuyin_migrator
  WITH CHECK (public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND request_id=nullif(current_setting('app.verify_request',true),'')::uuid
    AND reference_id=nullif(current_setting('app.verify_reference',true),'')::uuid);
CREATE POLICY local_stop_retry ON app.own_message_propagation FOR UPDATE TO xiaoshuyin_migrator
  USING (public.app_current_purpose()='DATA_RIGHTS_STAFF_REVIEW'
    AND request_id=nullif(current_setting('app.verify_request',true),'')::uuid
    AND reference_id=nullif(current_setting('app.verify_reference',true),'')::uuid
    AND category='EVIDENCE' AND reference_kind IN ('ASSERTION','OBSERVATION'))
  WITH CHECK (state='FAILED' AND EXISTS (
    SELECT FROM app.own_evidence_stop_checks proof
    WHERE proof.id=proof_id AND proof.request_id=own_message_propagation.request_id
      AND proof.scope_version=own_message_propagation.scope_version
      AND proof.reference_kind=own_message_propagation.reference_kind
      AND proof.reference_id=own_message_propagation.reference_id
      AND proof.result IN ('STOP_MISMATCH','DATA_CORRUPTED') AND proof.xmin=pg_current_xact_id()::xid));

CREATE FUNCTION app.recheck_stopped_evidence(p_case uuid,p_request uuid,p_epoch integer,p_expiry timestamptz,
  p_kind text,p_ref uuid,p_attempt uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  scope record;
  r public.data_requests;
  item app.own_message_propagation;
  prior app.own_evidence_stop_checks;
  stopped boolean;
  outcome text;
  proof uuid;
BEGIN
  SELECT * INTO STRICT scope FROM app.staff_data_rights_scope(p_case,p_epoch,p_expiry);
  PERFORM set_config('app.data_rights_review_case',p_case::text,true),
    set_config('app.data_rights_review_family',scope.family_id::text,true);
  SELECT * INTO STRICT r FROM public.data_requests
    WHERE id=p_request AND case_id=p_case AND family_id=scope.family_id
      AND scope_review_claim_account_id=public.app_account_id()
      AND scope_review_claim_person_id=public.app_person_id()
      AND scope_review_claim_assignment_id=scope.assignment_id AND scope_review_claim_parent_grant_id=scope.parent_grant_id
      AND status='IN_PROGRESS' AND verified_at IS NOT NULL AND xmin<>pg_current_xact_id()::xid
      AND request_type='DELETE' AND scope_kind='OWN_DIALOGUE_MESSAGE' FOR UPDATE NOWAIT;
  PERFORM set_config('app.verify_request',p_request::text,true),
    set_config('app.verify_message',r.message_id::text,true), set_config('app.verify_reference',p_ref::text,true);
  SELECT * INTO STRICT item FROM app.own_message_propagation
    WHERE request_id=r.id AND message_id=r.message_id AND verified_at=r.verified_at AND scope_version=1
      AND category='EVIDENCE' AND reference_kind=p_kind AND p_kind IN ('ASSERTION','OBSERVATION')
      AND reference_id=p_ref AND state IN ('FAILED','PENDING') FOR UPDATE NOWAIT;
  SELECT * INTO prior FROM app.own_evidence_stop_checks WHERE request_id=r.id AND attempt_key=p_attempt;
  IF FOUND THEN
    IF prior.reference_id<>p_ref OR prior.reference_kind<>p_kind THEN
      RAISE EXCEPTION 'STOP_CHECK_CONFLICT' USING ERRCODE='P9290';
    END IF;
    RETURN prior.result;
  END IF;
  PERFORM 1 FROM public.dialogue_messages WHERE id=r.message_id AND case_id=p_case
    AND family_id=r.family_id AND rights_stopped FOR SHARE NOWAIT;
  IF NOT FOUND OR p_attempt IS NULL THEN RAISE EXCEPTION 'STOP_UNPROVEN' USING ERRCODE='P9291'; END IF;

  -- Only a determinate mismatch or a PostgreSQL data-corruption error at
  -- this exact read is a failed check. Empty reads and contention abort.
  BEGIN
    IF p_kind='ASSERTION' THEN
      SELECT rights_stopped INTO STRICT stopped FROM public.assertions
        WHERE id=p_ref AND source_message_id=r.message_id AND case_id=p_case AND family_id=r.family_id;
    ELSE
      SELECT rights_stopped INTO STRICT stopped FROM public.observations
        WHERE id=p_ref AND source_message_id=r.message_id AND case_id=p_case AND family_id=r.family_id;
    END IF;
    outcome:=CASE WHEN stopped THEN 'STOP_CONFIRMED' ELSE 'STOP_MISMATCH' END;
  EXCEPTION WHEN SQLSTATE 'XX001' THEN
    outcome:='DATA_CORRUPTED';
  END;
  INSERT INTO app.own_evidence_stop_checks(request_id,scope_version,category,reference_kind,reference_id,attempt_key,result)
    VALUES(r.id,item.scope_version,item.category,p_kind,p_ref,p_attempt,outcome) RETURNING id INTO STRICT proof;
  IF outcome<>'STOP_CONFIRMED' THEN
    UPDATE app.own_message_propagation SET state='FAILED',proof_id=proof
      WHERE request_id=r.id AND scope_version=item.scope_version AND category=item.category
        AND reference_kind=p_kind AND reference_id=p_ref;
    IF NOT FOUND THEN RAISE EXCEPTION 'STOP_CHECK_UNSETTLED' USING ERRCODE='23514'; END IF;
  END IF;
  PERFORM 1 FROM app.staff_data_rights_scope(p_case,p_epoch,p_expiry);
  RETURN outcome;
END;
$$;
REVOKE ALL ON FUNCTION app.recheck_stopped_evidence(uuid,uuid,integer,timestamptz,text,uuid,uuid)
  FROM PUBLIC, xiaoshuyin_app;
