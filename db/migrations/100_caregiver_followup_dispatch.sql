-- T007 FD-01..03. The 052 producer remains the only queue producer.
-- There is no outbound operation or seeded worker login.
DO $preflight$
BEGIN
  IF (SELECT count(*) FROM public.schema_migrations WHERE filename IN (
    '097_ai_task_worker_expiry.sql', '098_a4011_own_execution_feedback.sql',
    '099_data_rights_own_message_scope.sql') AND content_checksum IS NOT NULL) <> 3 THEN
    RAISE EXCEPTION 'FOLLOWUP_PREDECESSORS_REQUIRED';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pgboss.queue q
    JOIN pg_class c ON c.relname=q.table_name AND c.relnamespace='pgboss'::regnamespace
    JOIN pg_inherits i ON i.inhrelid=c.oid AND i.inhparent='pgboss.job'::regclass
    JOIN pg_policy p ON p.polrelid=c.oid AND p.polname='caregiver_followup_enqueue'
    WHERE q.name='caregiver-followup' AND q.partition AND q.policy='exclusive'
      AND c.relrowsecurity AND EXISTS (SELECT FROM pgboss.version WHERE version=48)
  ) THEN RAISE EXCEPTION 'FOLLOWUP_QUEUE_CONTRACT_REQUIRED'; END IF;
END
$preflight$;

CREATE SCHEMA caregiver_dispatch AUTHORIZATION xiaoshuyin_migrator;
REVOKE ALL ON SCHEMA caregiver_dispatch FROM PUBLIC, xiaoshuyin_app;

-- An operator must provision a dedicated login, bind its OID here and grant
-- only schema USAGE and EXECUTE on claim/settle. Neither command takes input.
CREATE TABLE caregiver_dispatch.workers (login_oid oid PRIMARY KEY);
CREATE TABLE caregiver_dispatch.intents (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  job_id uuid NOT NULL UNIQUE,
  schedule_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  due_at timestamptz NOT NULL CHECK (isfinite(due_at)),
  family_id uuid NOT NULL, case_id uuid NOT NULL, plan_id uuid NOT NULL,
  person_id uuid NOT NULL,
  purpose text NOT NULL CHECK (purpose='REVIEW'),
  UNIQUE (schedule_id,revision)
);
CREATE TABLE caregiver_dispatch.attempts (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  intent_id uuid NOT NULL UNIQUE REFERENCES caregiver_dispatch.intents(id),
  retry_count integer NOT NULL CHECK (retry_count >= 0),
  claimed_at timestamptz NOT NULL CHECK (isfinite(claimed_at)),
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at) AND expires_at > claimed_at),
  state text NOT NULL DEFAULT 'CREATED'
    CHECK (state IN ('CREATED','DISPATCHING','BLOCKED','CANCELLED','OUTCOME_UNKNOWN')),
  reason text,
  settled_at timestamptz,
  CHECK ((state IN ('CREATED','DISPATCHING')) = (settled_at IS NULL)),
  CHECK ((reason IS NULL) = (settled_at IS NULL))
);
CREATE INDEX caregiver_dispatch_pending ON caregiver_dispatch.attempts (claimed_at,id)
  WHERE state IN ('CREATED','DISPATCHING');
REVOKE ALL ON ALL TABLES IN SCHEMA caregiver_dispatch FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION caregiver_dispatch.require_worker() RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $body$
BEGIN
  PERFORM 1 FROM caregiver_dispatch.workers w JOIN pg_roles r ON r.oid=w.login_oid
   WHERE w.login_oid=session_user::regrole AND r.rolcanlogin
     AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolinherit)
     AND r.rolname NOT IN ('xiaoshuyin_app','xiaoshuyin_migrator')
     AND NOT EXISTS (SELECT FROM pg_auth_members m WHERE m.member=r.oid OR m.roleid=r.oid)
     AND NOT EXISTS (SELECT FROM pg_class c WHERE c.relowner=r.oid AND c.relkind IN ('r','p'))
     AND NOT has_schema_privilege(r.oid, 'pgboss', 'USAGE')
     AND NOT has_schema_privilege(r.oid, 'caregiver_dispatch', 'CREATE')
     AND NOT has_table_privilege(r.oid, 'caregiver_dispatch.workers', 'SELECT,INSERT,UPDATE,DELETE')
   FOR SHARE OF w;
  IF NOT FOUND THEN RAISE EXCEPTION 'FOLLOWUP_WORKER_NOT_AUTHORIZED' USING ERRCODE='42501'; END IF;
END
$body$;

-- A locked, server-derived single intent scopes owner visibility to this
-- transaction. No Family or caregiver session variables are installed.
CREATE TABLE caregiver_dispatch.inspection (
  -- A foreign key here would acquire an intent lock before the Case lock.
  xid xid8 PRIMARY KEY, intent_id uuid NOT NULL
);
REVOKE ALL ON caregiver_dispatch.inspection FROM PUBLIC, xiaoshuyin_app;
CREATE VIEW caregiver_dispatch.inspected WITH (security_invoker=true) AS
 SELECT i.family_id,i.case_id,i.person_id
 FROM caregiver_dispatch.inspection x JOIN caregiver_dispatch.intents i ON i.id=x.intent_id
 WHERE x.xid=pg_current_xact_id_if_assigned()
   AND EXISTS (SELECT FROM caregiver_dispatch.workers WHERE login_oid=session_user::regrole);
REVOKE ALL ON caregiver_dispatch.inspected FROM PUBLIC, xiaoshuyin_app;
DO $scope$
DECLARE scope record;
BEGIN
  FOR scope IN SELECT * FROM (VALUES
    ('families','families.id=b.family_id'),
    ('cases','cases.id=b.case_id AND cases.family_id=b.family_id'),
    ('persons','persons.id=b.person_id'),
    ('family_members','family_members.family_id=b.family_id AND family_members.person_id=b.person_id')
  ) AS allowed(relation, predicate) LOOP
    EXECUTE format('CREATE POLICY followup_inspect ON public.%I FOR SELECT TO xiaoshuyin_migrator
      USING (EXISTS (SELECT FROM caregiver_dispatch.inspected b WHERE %s))',scope.relation,scope.predicate);
    -- FOR SHARE requires update visibility. No new row image is authorized.
    EXECUTE format('CREATE POLICY followup_lock ON public.%I FOR UPDATE TO xiaoshuyin_migrator
      USING (EXISTS (SELECT FROM caregiver_dispatch.inspected b WHERE %s)) WITH CHECK(false)',
      scope.relation,scope.predicate);
  END LOOP;
END
$scope$;

CREATE FUNCTION caregiver_dispatch.claim() RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
DECLARE
  picked record;
  fence record;
  bound uuid;
BEGIN
  PERFORM caregiver_dispatch.require_worker();
  SELECT j.id AS job_id, s.id AS schedule_id, s.schedule_revision, s.due_at,
         s.family_id, s.case_id, s.plan_version_id, s.owner_person_id, s.node_type
    INTO picked
    FROM pgboss.job j JOIN public.case_followup_schedules s
      ON j.singleton_key=s.id::text||':'||s.schedule_revision::text
     AND j.data=jsonb_build_object('scheduleId',s.id,'scheduleRevision',s.schedule_revision)
     AND j.start_after=s.due_at
   WHERE j.name='caregiver-followup' AND j.policy='exclusive' AND j.state IN ('created','retry')
     AND EXISTS (SELECT FROM pgboss.queue q WHERE q.name=j.name AND q.paused_on IS NULL)
     AND j.start_after<=pgboss.job_now() AND j.expire_seconds>0 AND j.retry_count>=0
     AND NOT j.blocked AND NOT j.blocking AND j.pending_dependencies=0
     AND j.group_id IS NULL AND j.group_tier IS NULL AND j.dead_letter IS NULL
     AND j.heartbeat_seconds IS NULL AND j.trace_context IS NULL
     AND s.status='SCHEDULED' AND s.node_type='REVIEW' AND s.tracking_mode='USER_INITIATED_RETURN'
     AND NOT EXISTS (SELECT FROM caregiver_dispatch.intents i
       WHERE (i.schedule_id,i.revision)=(s.id,s.schedule_revision) OR i.job_id=j.id)
   ORDER BY j.priority DESC,j.created_on,j.id LIMIT 1 FOR UPDATE OF j SKIP LOCKED;
  IF NOT FOUND THEN RETURN false; END IF;

  -- pg-boss 12.40.0 schema 48 fetch fence, restricted to the locked job.
  UPDATE pgboss.job SET state='active', started_on=pgboss.job_now(), heartbeat_on=pgboss.job_now(),
         retry_count=CASE WHEN started_on IS NOT NULL THEN retry_count+1 ELSE retry_count END
   WHERE name='caregiver-followup' AND id=picked.job_id AND state IN ('created','retry')
  RETURNING retry_count,started_on,expire_seconds INTO STRICT fence;
  INSERT INTO caregiver_dispatch.intents(job_id,schedule_id,revision,due_at,family_id,case_id,plan_id,person_id,purpose)
  VALUES (picked.job_id,picked.schedule_id,picked.schedule_revision,picked.due_at,picked.family_id,
          picked.case_id,picked.plan_version_id,picked.owner_person_id,picked.node_type)
  RETURNING id INTO STRICT bound;
  INSERT INTO caregiver_dispatch.attempts(intent_id,retry_count,claimed_at,expires_at)
  VALUES (bound,fence.retry_count,fence.started_on,fence.started_on+make_interval(secs=>fence.expire_seconds));
  IF NOT FOUND THEN RAISE EXCEPTION 'FOLLOWUP_CLAIM_NOT_PERSISTED'; END IF;
  RETURN true;
END
$body$;

-- Neither scheduler nor caller supplies an actor, time, policy or recipient.
-- Evaluate the original beneficiary under the primary-switch lock order.
CREATE FUNCTION caregiver_dispatch.review_gate(i caregiver_dispatch.intents)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $body$
DECLARE
  active_family boolean;
  current_case record;
  eligible boolean;
  available boolean;
  current_schedule record;
  reviewed_refs jsonb := '[]'::jsonb;
BEGIN
  PERFORM 1 FROM public.families WHERE id=i.family_id AND created_by_person_id=i.person_id FOR SHARE;
  active_family := FOUND;
  SELECT status,phase,is_primary INTO current_case FROM public.cases
   WHERE id=i.case_id AND family_id=i.family_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'CASE_UNAVAILABLE'; END IF;
  PERFORM 1 FROM public.plan_versions WHERE id=i.plan_id AND case_id=i.case_id
   AND family_id=i.family_id AND owner_person_id=i.person_id
   AND status='ACTIVE' AND review_state='CURRENT' FOR SHARE;
  eligible := FOUND;
  PERFORM 1 FROM public.family_members m
    JOIN public.persons p ON p.id=m.person_id JOIN public.accounts a ON a.id=p.account_id
   WHERE m.family_id=i.family_id AND m.person_id=i.person_id AND a.status='ACTIVE'
   FOR SHARE OF m,p,a;
  available := FOUND;
  SELECT status,timezone,channel_requirement,created_reason,review_id,review_version INTO current_schedule FROM public.case_followup_schedules
   WHERE id=i.schedule_id AND schedule_revision=i.revision AND plan_version_id=i.plan_id
     AND case_id=i.case_id AND family_id=i.family_id AND owner_person_id=i.person_id
     AND node_type=i.purpose AND tracking_mode='USER_INITIATED_RETURN' AND due_at=i.due_at
   FOR SHARE;
  IF NOT FOUND THEN RETURN 'SCHEDULE_CHANGED'; END IF;
  IF current_schedule.status='CANCELLED' OR current_case.status='CLOSED' OR NOT current_case.is_primary
    THEN RETURN 'LIFECYCLE_CANCELLED'; END IF;
  IF current_case.status<>'OPEN' OR current_case.phase<>'EXECUTION' OR NOT eligible
    THEN RETURN 'CASE_OR_PLAN_UNAVAILABLE'; END IF;
  IF NOT active_family OR NOT available THEN RETURN 'RECIPIENT_UNAVAILABLE'; END IF;
  -- An unchanged plan retains every checkin. Only the signed Review that
  -- created this schedule can establish which exact checkins it consumed.
  IF current_schedule.review_id IS NOT NULL THEN
    SELECT r.checkin_refs INTO reviewed_refs
      FROM public.reviews r
      JOIN public.reviews opened ON opened.review_id=r.review_id AND opened.version=1
       AND opened.case_id=r.case_id AND opened.family_id=r.family_id AND opened.plan_version_id=r.plan_version_id
       AND opened.plan_version=r.plan_version AND opened.plan_content_hash=r.plan_content_hash
       AND opened.reviewer_source=r.reviewer_source AND opened.review_scope=r.review_scope
       AND opened.completed_at=r.completed_at AND opened.case_overall_open_snapshot IS NOT NULL
       AND opened.checkin_refs=r.checkin_refs
      JOIN public.plan_versions p ON p.id=r.plan_version_id AND p.version=r.plan_version
       AND p.content_hash=r.plan_content_hash AND p.owner_person_id=r.reviewer_source
      JOIN app.caregiver_case_review_proofs proof ON proof.review_id=r.review_id AND proof.review_version=r.version
       AND proof.family_id=r.family_id AND proof.case_id=r.case_id AND proof.person_id=r.reviewer_source
       AND proof.plan_version_id=r.plan_version_id AND proof.plan_version=r.plan_version
       AND proof.plan_content_hash=r.plan_content_hash AND proof.history_settled AND proof.consumed
       AND proof.snapshot_digest=encode(sha256(convert_to(r.case_overall_completed_snapshot::text,'UTF8')),'hex')
      JOIN public.persons actor ON actor.id=i.person_id AND actor.account_id=proof.account_id
     WHERE r.review_id=current_schedule.review_id AND r.version=current_schedule.review_version AND r.version=2
       AND r.case_id=i.case_id AND r.family_id=i.family_id AND r.plan_version_id=i.plan_id
       AND r.review_scope='CASE_OVERALL' AND r.reviewer_source=i.person_id AND r.completed_at IS NOT NULL
       AND ((current_schedule.created_reason='CAREGIVER_REVIEW_CONTINUED' AND r.next_action='CONTINUE'
         AND proof.operation='CASE_COMPLETE_REVIEW' AND proof.action='CONTINUE' AND proof.issued_at=r.completed_at
         AND proof.effects=jsonb_build_array(jsonb_build_object(
           'type','FOLLOWUP','id',i.schedule_id,'revision',i.revision,'effect','CREATED')))
       OR (current_schedule.created_reason='CAREGIVER_PLAN_RESUMED' AND r.next_action='PAUSE'
         AND proof.operation='CASE_RESUME_PLAN' AND proof.action='PAUSE' AND proof.effects IS NOT NULL
         AND proof.decision->'receipt'->'nextReview'->>'id'=i.schedule_id::text
         AND proof.decision->'receipt'->'nextReview'->'revision'=to_jsonb(i.revision)));
    IF NOT FOUND THEN RETURN 'REVIEW_CHECKPOINT_UNAVAILABLE'; END IF;
  ELSIF current_schedule.created_reason<>'CAREGIVER_PLAN_ACTIVATED' OR i.revision<>1 THEN
    RETURN 'REVIEW_CHECKPOINT_UNAVAILABLE';
  END IF;
  IF EXISTS (SELECT FROM public.checkins c WHERE c.plan_version_id=i.plan_id
    AND c.case_id=i.case_id AND c.family_id=i.family_id AND c.submitted_by_person_id=i.person_id
    AND NOT (reviewed_refs @> jsonb_build_array(jsonb_build_object('type','CHECKIN','id',c.id))))
    THEN RETURN 'FEEDBACK_RECORDED'; END IF;
  IF NOT EXISTS (SELECT FROM pg_timezone_names WHERE name=current_schedule.timezone)
    THEN RETURN 'TIMEZONE_UNAVAILABLE'; END IF;
  -- 053 admits only user-initiated return and NULL channel_requirement.
  -- Neither membership nor guardian consent grants notification rights.
  -- There is no protected outbound purpose, quiet-hours or frequency source.
  -- Even future non-NULL capabilities cannot opt into delivery via this path.
  IF current_schedule.channel_requirement IS NULL THEN RETURN 'NO_CHANNEL'; END IF;
  RETURN 'OUTBOUND_POLICY_UNAVAILABLE';
END
$body$;

CREATE FUNCTION caregiver_dispatch.settle() RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
DECLARE
  i caregiver_dispatch.intents;
  a caregiver_dispatch.attempts;
  job record;
  outcome text;
  cause text;
  observed_at timestamptz;
  exact_job boolean;
BEGIN
  PERFORM caregiver_dispatch.require_worker();
  SELECT b.* INTO i FROM caregiver_dispatch.intents b
    JOIN caregiver_dispatch.attempts t ON t.intent_id=b.id
   WHERE t.state='CREATED' OR (t.state='DISPATCHING' AND t.expires_at<=clock_timestamp())
   ORDER BY t.claimed_at,t.id LIMIT 1;
  IF NOT FOUND THEN RETURN 'IDLE'; END IF;
  INSERT INTO caregiver_dispatch.inspection VALUES (pg_current_xact_id(),i.id);
  cause := caregiver_dispatch.review_gate(i);
  DELETE FROM caregiver_dispatch.inspection WHERE xid=pg_current_xact_id() AND intent_id=i.id;
  IF NOT FOUND THEN RAISE EXCEPTION 'FOLLOWUP_INSPECTION_MISMATCH'; END IF;

  SELECT j.state,j.started_on,j.retry_count INTO job FROM pgboss.job j
   WHERE j.name='caregiver-followup' AND j.policy='exclusive' AND j.id=i.job_id
     AND j.singleton_key=i.schedule_id::text||':'||i.revision::text
     AND j.data=jsonb_build_object('scheduleId',i.schedule_id,'scheduleRevision',i.revision)
     AND j.start_after=i.due_at
   FOR UPDATE;
  PERFORM 1 FROM caregiver_dispatch.intents b WHERE b.id=i.id AND b=i FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FOLLOWUP_INTENT_CHANGED'; END IF;
  SELECT * INTO STRICT a FROM caregiver_dispatch.attempts WHERE intent_id=i.id FOR UPDATE;
  IF a.state NOT IN ('CREATED','DISPATCHING') THEN RETURN 'IDLE'; END IF;
  observed_at := clock_timestamp();
  exact_job := coalesce(job.state='active' AND job.retry_count=a.retry_count
    AND job.started_on=a.claimed_at,false);
  IF a.state='DISPATCHING' THEN
    IF a.expires_at>observed_at THEN RETURN 'IDLE'; END IF;
    outcome := 'OUTCOME_UNKNOWN';
    cause := 'UNCONFIRMED_EXPOSURE';
  ELSIF job.state='cancelled' THEN
    outcome := 'CANCELLED';
    cause := 'OWNER_CANCELLED';
  ELSIF NOT exact_job THEN
    outcome := 'BLOCKED';
    cause := 'JOB_FENCE_LOST';
  ELSIF cause IN ('LIFECYCLE_CANCELLED','FEEDBACK_RECORDED') THEN
    outcome := 'CANCELLED';
  ELSE
    outcome := 'BLOCKED';
    IF a.expires_at<=observed_at THEN cause := 'CLAIM_EXPIRED';
    ELSIF i.due_at>observed_at THEN cause := 'NOT_DUE'; END IF;
  END IF;

  -- The sole admitted terminal mutation is pg-boss fenced cancellation.
  -- Never touch an owner-cancelled job, successor attempt or business schedule.
  IF exact_job THEN
    UPDATE pgboss.job SET state='cancelled',completed_on=observed_at
     WHERE name='caregiver-followup' AND id=i.job_id AND state='active'
       AND retry_count=a.retry_count AND started_on=a.claimed_at;
    IF NOT FOUND THEN RAISE EXCEPTION 'FOLLOWUP_QUEUE_FENCE_LOST'; END IF;
  END IF;
  UPDATE caregiver_dispatch.attempts SET state=outcome,reason=cause,settled_at=observed_at
   WHERE id=a.id AND state=a.state AND retry_count=a.retry_count;
  IF NOT FOUND THEN RAISE EXCEPTION 'FOLLOWUP_ATTEMPT_FENCE_LOST'; END IF;
  RETURN outcome;
END
$body$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA caregiver_dispatch FROM PUBLIC, xiaoshuyin_app;
