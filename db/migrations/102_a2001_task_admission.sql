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
  command_key_digest bytea NOT NULL CHECK (octet_length(command_key_digest)=32),
  command_request_hash text NOT NULL CHECK (command_request_hash ~ '^[0-9a-f]{64}$'),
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
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'A2001_FRESH_SNAPSHOT_REQUIRED' USING ERRCODE = '25000';
  END IF;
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
      -- Pin the same request tuple as verifyA2001RouteAndRequest. This does not grant dispatch.
      AND r.task_binding ->> 'modelRouteVersion' = 'sha256:603267baa58ced225304cf6fb7a3da37dfe586d0c88113d4b3e3e2c9c28ea8e9'
      AND r.task_binding ->> 'provider' = 'bailian'
      AND r.task_binding ->> 'modelId' = 'deepseek-v4.1-flash-1017'
      AND r.task_binding ->> 'modelRevision' = 'deepseek-v4.1-flash-1017'
      -- 080 binds a first answer only. A reply_to_repeat belongs to a
      -- later turn and cannot inherit the first answer's stop-use lock.
      AND r.task_binding -> 'sources' = jsonb_build_array(
        jsonb_build_object('id', NEW.node_id, 'version', NEW.question_version),
        jsonb_build_object('id', NEW.message_id, 'version', 'dialogue-message-immutable/v1')
      )
      AND sha256(convert_to(r.task_binding::text, 'UTF8')) = NEW.task_binding_digest
  ) THEN RAISE EXCEPTION 'A2001_BINDING_UNAVAILABLE' USING ERRCODE = '23514'; END IF;
  NEW.bound_at := clock_timestamp();
  RETURN NEW;
END
$guard$;
REVOKE ALL ON FUNCTION app.guard_a2001_task_binding() FROM PUBLIC, xiaoshuyin_app;
CREATE TRIGGER guard_a2001_task_binding BEFORE INSERT OR UPDATE OR DELETE ON app.a2001_task_bindings
  FOR EACH ROW EXECUTE FUNCTION app.guard_a2001_task_binding();

-- A job is a pointer, never a credential or a second execution record.
-- No producer or worker privilege is granted by this migration.
SELECT pgboss.create_queue('a2001-task',
  '{"policy":"exclusive","partition":true,"retryLimit":0,"notify":false}'::jsonb);

DO $partition$
DECLARE destination name;
BEGIN
  SELECT q.table_name INTO STRICT destination FROM pgboss.queue q
    JOIN pg_class c ON c.relname=q.table_name AND c.relnamespace='pgboss'::regnamespace
    JOIN pg_inherits i ON i.inhrelid=c.oid AND i.inhparent='pgboss.job'::regclass
    WHERE q.name='a2001-task' AND q.partition AND q.policy='exclusive'
      AND q.retry_limit=0 AND q.dead_letter IS NULL AND q.paused_on IS NULL
      AND EXISTS (SELECT FROM pgboss.version WHERE version=48);
  EXECUTE format('REVOKE ALL ON pgboss.%I FROM PUBLIC, xiaoshuyin_app', destination);
  EXECUTE format('ALTER TABLE pgboss.%I ENABLE ROW LEVEL SECURITY', destination);
  EXECUTE format($ddl$
    ALTER TABLE pgboss.%I
      ADD CONSTRAINT a2001_pointer_binding FOREIGN KEY(id)
        REFERENCES app.a2001_task_bindings(run_id) ON DELETE RESTRICT,
      ADD CONSTRAINT a2001_pointer_exact CHECK ((
        name='a2001-task' AND policy='exclusive' AND singleton_key=id::text
        AND data=jsonb_build_object('runId',id) AND retry_limit=0 AND retry_count=0
        AND state<>'retry' AND output IS NULL AND dead_letter IS NULL
        AND group_id IS NULL AND group_tier IS NULL AND trace_context IS NULL
        AND source_id IS NULL AND source_name IS NULL AND source_output IS NULL
        AND source_root_id IS NULL AND source_retry_count IS NULL AND source_created_on IS NULL
        AND NOT blocked AND NOT blocking AND pending_dependencies=0
      ) IS TRUE)
  $ddl$, destination);
END
$partition$;

-- No authority follows from a matching application session. The privileged
-- reader sees its own uncommitted binding only, not historical permits.
CREATE POLICY a2001_pending_answer ON public.a2001_first_answer_links FOR SELECT TO xiaoshuyin_migrator
  USING (caregiver_person_id=public.app_person_id() AND family_id=public.app_family_id()
    AND public.app_current_purpose()='FAMILY_MANAGEMENT' AND xmin=pg_current_xact_id()::xid);
CREATE POLICY a2001_pending_binding ON app.a2001_task_bindings FOR SELECT TO xiaoshuyin_migrator
  USING (actor_account_id=public.app_account_id() AND caregiver_person_id=public.app_person_id()
    AND family_id=public.app_family_id() AND public.app_current_purpose()='FAMILY_MANAGEMENT'
    AND xmin=pg_current_xact_id()::xid);

CREATE FUNCTION app.require_a2001_pointer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $check$
DECLARE run_deadline timestamptz;
BEGIN
  SELECT r.deadline_at INTO run_deadline FROM app.a2001_task_bindings b
      JOIN public.ai_runs r ON r.id=b.run_id AND r.message_id=b.message_id AND r.case_id=b.case_id
      JOIN public.a2001_first_answer_links l ON l.message_id=b.message_id AND l.visit_id=b.visit_id
      JOIN public.dialogue_messages m ON m.id=l.message_id AND m.case_id=b.case_id
      JOIN public.scene_node_states n ON n.id=b.node_id AND n.a2001_visit_id=b.visit_id
      JOIN public.cases c ON c.id=b.case_id AND c.family_id=b.family_id
    WHERE b.run_id=NEW.run_id AND NOT b.rights_stopped AND b.revoked_at IS NULL
      AND NOT r.rights_stopped AND NOT m.rights_stopped
      AND c.version=b.case_version AND c.is_primary AND c.status='OPEN'
      AND c.phase NOT IN ('INTAKE','CLOSED')
      AND m.initial_statement_source IS NULL AND m.initial_statement_case_version IS NULL
      AND m.actor_account_id=b.actor_account_id AND m.source_person_id=b.caregiver_person_id
      AND r.actor_account_id=b.actor_account_id AND r.actor_person_id=b.caregiver_person_id
      AND r.family_id=b.family_id AND r.case_version=b.case_version
      AND r.purpose='FAMILY_MANAGEMENT' AND r.task_name='extract_evidence' AND r.task_role='bounded_decision'
      AND n.status IN ('AVAILABLE','IN_PROGRESS') AND n.scene_package_version=b.scene_package_version
      AND n.node_code='A2001' AND n.case_id=c.id AND l.node_id=n.id AND l.question_version=b.question_version
      AND r.status='PROCESSING' AND r.claim_token IS NULL AND r.claim_generation=0 AND r.attempt_count=0
      AND r.deadline_at>clock_timestamp() AND r.deadline_at<=b.expires_at
      AND sha256(convert_to(r.task_binding::text,'UTF8'))=b.task_binding_digest
      AND r.xmin=pg_current_xact_id()::xid AND l.xmin=pg_current_xact_id()::xid AND m.xmin=pg_current_xact_id()::xid
      AND app.lock_own_message_for_use(b.family_id,b.case_id,b.message_id);
  IF NOT FOUND OR NOT (SELECT count(*)=1 AND bool_and((k.response_status=202 AND k.xmin=pg_current_xact_id()::xid
      AND k.request_hash=NEW.command_request_hash
      AND sha256(convert_to(k.idempotency_key,'UTF8'))=NEW.command_key_digest
      AND k.response_body=jsonb_build_object('message_id',NEW.message_id,'run_id',NEW.run_id,
          'persisted',true,'state','PROCESSING','error_code',NULL)) IS TRUE)
    FROM public.idempotency_keys k WHERE k.actor_account_id=NEW.actor_account_id
      AND k.command_type='CASE_MESSAGE_CREATE'
      AND (k.response_body->>'message_id'=NEW.message_id::text OR k.response_body->>'run_id'=NEW.run_id::text)
  ) OR NOT EXISTS (
    SELECT FROM pgboss.job j
    WHERE j.name='a2001-task' AND j.id=NEW.run_id AND j.state='created'
      AND j.data=jsonb_build_object('runId',NEW.run_id) AND j.singleton_key=NEW.run_id::text
      AND j.xmin=pg_current_xact_id()::xid AND j.start_after<=clock_timestamp()
      AND j.started_on IS NULL AND j.completed_on IS NULL
  ) THEN RAISE EXCEPTION 'A2001_TRANSACTION_POINTER_REQUIRED' USING ERRCODE='23514'; END IF;
  IF run_deadline IS NULL OR run_deadline<=clock_timestamp() THEN
    RAISE EXCEPTION 'A2001_ADMISSION_EXPIRED' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END
$check$;
REVOKE ALL ON FUNCTION app.require_a2001_pointer() FROM PUBLIC, xiaoshuyin_app;
CREATE CONSTRAINT TRIGGER a2001_binding_requires_pointer
  AFTER INSERT ON app.a2001_task_bindings DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.require_a2001_pointer();

-- Separate from 097: never terminalize a Run here and never expose its content.
-- A stopped binding needs no visibility through 099's restrictive Run policy.
CREATE TABLE app.a2001_reconciliation_workers (login_oid oid PRIMARY KEY);
REVOKE ALL ON app.a2001_reconciliation_workers FROM PUBLIC, xiaoshuyin_app;
CREATE POLICY a2001_terminal_lock ON app.a2001_task_bindings FOR UPDATE TO xiaoshuyin_migrator
  USING (session_user='xiaoshuyin_a2001_worker') WITH CHECK (false);
CREATE POLICY a2001_terminal_bindings ON app.a2001_task_bindings FOR SELECT TO xiaoshuyin_migrator
  USING (session_user='xiaoshuyin_a2001_worker');
CREATE POLICY a2001_terminal_runs ON public.ai_runs FOR SELECT TO xiaoshuyin_migrator
  USING (session_user='xiaoshuyin_a2001_worker' AND task_name='extract_evidence'
    AND status IN ('SUCCESS','FAILED','STALE','INTERRUPTED')
    AND EXISTS (SELECT FROM app.a2001_task_bindings b WHERE b.run_id=ai_runs.id
      AND b.message_id=ai_runs.message_id AND b.case_id=ai_runs.case_id AND b.family_id=ai_runs.family_id));

CREATE FUNCTION app.reconcile_a2001_jobs() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $settle$
DECLARE affected integer;
BEGIN
  PERFORM 1 FROM app.a2001_reconciliation_workers w JOIN pg_roles r ON r.oid=w.login_oid
    WHERE r.rolname=session_user AND r.rolname='xiaoshuyin_a2001_worker'
      AND r.rolcanlogin AND NOT (r.rolsuper OR r.rolinherit OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)
      AND NOT EXISTS (SELECT FROM pg_auth_members m WHERE m.member=r.oid OR m.roleid=r.oid)
      AND NOT EXISTS (SELECT FROM pg_class c WHERE c.relowner=r.oid AND c.relkind IN ('r','p'))
      AND NOT has_schema_privilege(r.oid,'pgboss','USAGE')
      AND NOT has_schema_privilege(r.oid,'app','CREATE')
      AND NOT has_table_privilege(r.oid,'app.a2001_reconciliation_workers','SELECT,INSERT,UPDATE,DELETE')
    FOR SHARE OF w;
  IF NOT FOUND THEN RAISE EXCEPTION 'A2001_WORKER_REQUIRED' USING ERRCODE='42501'; END IF;
  WITH targets AS MATERIALIZED (
    SELECT j.id, j.state, j.started_on,
      CASE WHEN b.rights_stopped OR b.revoked_at IS NOT NULL THEN 'cancelled'
           WHEN r.status='SUCCESS' THEN 'completed' ELSE 'failed' END AS terminal
    FROM pgboss.job j JOIN app.a2001_task_bindings b ON b.run_id=j.id
    LEFT JOIN public.ai_runs r ON r.id=b.run_id AND r.message_id=b.message_id
      AND r.family_id=b.family_id AND r.case_id=b.case_id AND r.task_name='extract_evidence'
    WHERE j.name='a2001-task' AND j.state IN ('created','active') AND j.retry_count=0
      AND j.data=jsonb_build_object('runId',b.run_id) AND j.singleton_key=b.run_id::text
      AND (b.rights_stopped OR b.revoked_at IS NOT NULL OR r.status IN ('SUCCESS','FAILED','STALE','INTERRUPTED'))
    ORDER BY j.created_on,j.id LIMIT 32 FOR SHARE OF b SKIP LOCKED FOR UPDATE OF j SKIP LOCKED
  )
  UPDATE pgboss.job j SET state=t.terminal::pgboss.job_state, completed_on=clock_timestamp()
    FROM targets t WHERE j.name='a2001-task' AND j.id=t.id AND j.state=t.state
      AND j.retry_count=0 AND j.started_on IS NOT DISTINCT FROM t.started_on;
  GET DIAGNOSTICS affected=ROW_COUNT;
  RETURN affected;
END
$settle$;
REVOKE ALL ON FUNCTION app.reconcile_a2001_jobs() FROM PUBLIC, xiaoshuyin_app;
