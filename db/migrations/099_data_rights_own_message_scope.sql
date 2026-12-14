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
    THEN app.staff_case_authorized(case_id) ELSE false END)
  WITH CHECK (NOT rights_stopped);
CREATE POLICY assertions_rights_stop ON public.assertions AS RESTRICTIVE
  USING (NOT rights_stopped OR CASE WHEN current_user = 'xiaoshuyin_app'
    THEN app.staff_case_authorized(case_id) ELSE false END)
  WITH CHECK (NOT rights_stopped);
CREATE POLICY observations_rights_stop ON public.observations AS RESTRICTIVE
  USING (NOT rights_stopped OR CASE WHEN current_user = 'xiaoshuyin_app'
    THEN app.staff_case_authorized(case_id) ELSE false END)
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
