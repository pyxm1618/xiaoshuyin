-- TA-01 / V1-C20,C21,C27,C28. A consumed permit is evidence for the
-- original Run, never an issuer decision, queue claim or release authority.
DO $preflight$
BEGIN
  IF (SELECT count(*) FROM public.schema_migrations WHERE filename IN (
      '097_ai_task_worker_expiry.sql',
      '098_a4011_own_execution_feedback.sql',
      '099_data_rights_own_message_scope.sql',
      '100_caregiver_followup_dispatch.sql',
      '101_case_maintenance_entry.sql'
    ) AND content_checksum IS NOT NULL) <> 5
    OR to_regprocedure('task_expiry.sweep(integer)') IS NULL
    OR to_regprocedure('app.lock_own_message_for_use(uuid,uuid,uuid)') IS NULL
  THEN
    RAISE EXCEPTION 'A2001_ADMISSION_PREDECESSORS_REQUIRED';
  END IF;
END
$preflight$;

-- No pre-issued grants or public write paths. The independent decision must
-- already be locked by its owner before binding. Store only its fingerprint.
CREATE TABLE app.a2001_task_bindings (
  run_id uuid PRIMARY KEY REFERENCES public.ai_runs(id) ON DELETE RESTRICT,
  issuer_evidence_digest bytea NOT NULL UNIQUE CHECK (octet_length(issuer_evidence_digest) = 32),
  task_binding_digest bytea NOT NULL CHECK (octet_length(task_binding_digest) = 32),
  family_id uuid NOT NULL,
  case_id uuid NOT NULL,
  case_version integer NOT NULL CHECK (case_version > 0),
  actor_account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
  caregiver_person_id uuid NOT NULL,
  node_id uuid NOT NULL,
  visit_id uuid NOT NULL,
  question_version text NOT NULL CHECK (question_version = 'digital-use-family-triage-content-v1'),
  scene_package_version text NOT NULL CHECK (scene_package_version = 'v1'),
  message_id uuid NOT NULL UNIQUE REFERENCES public.a2001_first_answer_links(message_id) ON DELETE RESTRICT,
  rights_stopped boolean NOT NULL DEFAULT false,
  bound_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(bound_at)),
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at) AND expires_at > bound_at),
  revoked_at timestamptz CHECK (isfinite(revoked_at) AND revoked_at >= bound_at),
  UNIQUE (node_id, visit_id, caregiver_person_id),
  FOREIGN KEY (node_id, visit_id, caregiver_person_id)
    REFERENCES public.a2001_first_answer_links(node_id, visit_id, caregiver_person_id) ON DELETE RESTRICT,
  -- Take the same physical stop as 099. Never block a later withdrawal by
  -- constraining the referencing value to false after the initial insert.
  FOREIGN KEY (message_id, family_id, case_id, rights_stopped)
    REFERENCES public.dialogue_messages(id, family_id, case_id, rights_stopped)
    ON UPDATE CASCADE ON DELETE RESTRICT
);
ALTER TABLE app.a2001_task_bindings ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.a2001_task_bindings FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app.a2001_task_bindings FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION app.guard_a2001_task_binding() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $guard$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A2001_BINDING_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - 'rights_stopped' - 'revoked_at')
        IS DISTINCT FROM (to_jsonb(OLD) - 'rights_stopped' - 'revoked_at')
      OR (OLD.rights_stopped AND NOT NEW.rights_stopped)
      OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at)
    THEN RAISE EXCEPTION 'A2001_BINDING_IMMUTABLE' USING ERRCODE = '23514'; END IF;
    IF OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL THEN
      NEW.revoked_at := clock_timestamp();
    END IF;
    RETURN NEW;
  END IF;

  -- TA-01 does not grant INSERT. Even a future permitted writer must bind a
  -- fresh non-initial answer, not an unrelated tuple or old terminal receipt.
  IF NEW.rights_stopped OR NEW.revoked_at IS NOT NULL
    OR app.lock_own_message_for_use(NEW.family_id, NEW.case_id, NEW.message_id) IS NOT TRUE
  THEN RAISE EXCEPTION 'A2001_SOURCE_UNAVAILABLE' USING ERRCODE = '23514'; END IF;
  IF NOT EXISTS (
    SELECT FROM public.ai_runs r
    JOIN public.a2001_first_answer_links l ON l.message_id = r.message_id
      AND l.family_id = r.family_id AND l.case_id = r.case_id AND l.case_version = r.case_version
      AND l.caregiver_person_id = r.actor_person_id
    JOIN public.scene_node_states n ON n.id = l.node_id AND n.a2001_visit_id = l.visit_id
      AND n.family_id = l.family_id AND n.case_id = l.case_id
    JOIN public.dialogue_messages m ON m.id = l.message_id AND m.family_id = l.family_id
      AND m.case_id = l.case_id AND m.actor_account_id = r.actor_account_id
      AND m.source_person_id = l.caregiver_person_id
    JOIN public.cases c ON c.id = l.case_id AND c.family_id = l.family_id AND c.version = l.case_version
    WHERE r.id = NEW.run_id AND r.message_id = NEW.message_id AND r.family_id = NEW.family_id
      AND r.case_id = NEW.case_id AND r.case_version = NEW.case_version
      AND r.actor_account_id = NEW.actor_account_id AND r.actor_person_id = NEW.caregiver_person_id
      AND r.purpose = 'FAMILY_MANAGEMENT' AND r.task_name = 'extract_evidence'
      AND r.task_role = 'bounded_decision' AND r.status = 'PROCESSING'
      AND r.attempt_count = 0 AND r.claim_generation = 0 AND r.claim_token IS NULL
      AND r.deadline_at <= NEW.expires_at AND r.deadline_at > clock_timestamp()
      AND NOT r.rights_stopped AND NOT m.rights_stopped
      AND m.initial_statement_source IS NULL AND m.initial_statement_case_version IS NULL
      AND c.is_primary AND c.status = 'OPEN' AND c.phase NOT IN ('INTAKE','CLOSED')
      AND n.node_code = 'A2001' AND n.scene_package_version = NEW.scene_package_version
      AND n.status IN ('AVAILABLE','IN_PROGRESS') AND l.question_version = NEW.question_version
      AND l.node_id = NEW.node_id AND l.visit_id = NEW.visit_id
      AND r.task_binding ->> 'taskOwnerVersion' = 'a2001-reply-intent-task-content-v3'
      AND jsonb_array_length(r.task_binding -> 'sources') BETWEEN 2 AND 3
      AND r.task_binding #>> '{sources,0,id}' = NEW.node_id::text
      AND r.task_binding #>> '{sources,0,version}' = NEW.question_version
      AND r.task_binding #>> '{sources,1,id}' = NEW.message_id::text
      AND r.task_binding #>> '{sources,1,version}' = 'dialogue-message-immutable/v1'
      AND sha256(convert_to(r.task_binding::text, 'UTF8')) = NEW.task_binding_digest
  ) THEN RAISE EXCEPTION 'A2001_BINDING_UNAVAILABLE' USING ERRCODE = '23514'; END IF;
  NEW.bound_at := clock_timestamp();
  RETURN NEW;
END
$guard$;
REVOKE ALL ON FUNCTION app.guard_a2001_task_binding() FROM PUBLIC, xiaoshuyin_app;
CREATE TRIGGER guard_a2001_task_binding BEFORE INSERT OR UPDATE OR DELETE ON app.a2001_task_bindings
  FOR EACH ROW EXECUTE FUNCTION app.guard_a2001_task_binding();
