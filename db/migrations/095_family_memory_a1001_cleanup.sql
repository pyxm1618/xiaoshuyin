-- Technical, synthetic-only grants. No role, privilege or job is seeded.
CREATE TABLE app.family_memory_cleanup_grants (
  job_id uuid PRIMARY KEY, job_key text NOT NULL UNIQUE,
  login_oid oid NOT NULL, family_id uuid NOT NULL, case_id uuid NOT NULL,
  actor_account_id uuid NOT NULL, reporter_person_id uuid NOT NULL, target_person_id uuid NOT NULL,
  expires_at timestamptz NOT NULL, revoked_at timestamptz,
  memory_id uuid, version integer, cleaned_at timestamptz, attempt integer,
  UNIQUE (memory_id, version),
  CHECK (num_nonnulls(memory_id,version,cleaned_at,attempt) IN (0,4))
);
REVOKE ALL ON app.family_memory_cleanup_grants FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION app.family_memory_cleanup_allowed(j uuid, k text, payload jsonb)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  g app.family_memory_cleanup_grants;
  w record;
BEGIN
  SELECT * INTO g FROM app.family_memory_cleanup_grants
   WHERE job_id=j AND job_key=k AND login_oid=session_user::regrole
     AND revoked_at IS NULL AND expires_at>clock_timestamp();
  IF NOT FOUND OR payload->>'kind' IS DISTINCT FROM 'CLEANUP'
     OR NOT EXISTS (SELECT FROM pg_roles r WHERE r.oid=g.login_oid AND r.rolcanlogin
       AND NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole AND NOT r.rolcreatedb
       AND NOT pg_has_role(r.oid,'xiaoshuyin_app','MEMBER')
       AND NOT pg_has_role(r.oid,'xiaoshuyin_migrator','MEMBER')) THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT FROM app.family_memory_a1001_technical_scopes t
    WHERE (t.family_id,t.case_id,t.actor_account_id,t.reporter_person_id,t.target_person_id)
      =(g.family_id,g.case_id,g.actor_account_id,g.reporter_person_id,g.target_person_id)) THEN
    RETURN false;
  END IF;
  SELECT * INTO STRICT w FROM app.family_memory_policy_window(clock_timestamp(),g.target_person_id);
  RETURN EXISTS (
    SELECT FROM app.family_memory_a1001_technical_scopes t
    JOIN public.cases c ON c.id=t.case_id AND c.family_id=t.family_id AND c.status='OPEN'
    JOIN public.digital_use_assessment_context d ON (d.family_id,d.case_id,d.target_person_id)
      =(t.family_id,t.case_id,t.target_person_id)
    JOIN public.families f ON f.id=t.family_id AND f.created_by_person_id=t.reporter_person_id
    JOIN public.family_members m ON m.family_id=f.id AND m.person_id=t.reporter_person_id
    JOIN public.persons p ON p.id=m.person_id AND p.account_id=t.actor_account_id
    JOIN public.accounts b ON b.id=p.account_id AND b.status='ACTIVE'
    JOIN public.person_compliance_profiles r ON r.person_id=p.id AND r.age_band='ADULT'
      AND app.family_memory_known_age_authority(r.age_band::text,r.verified_source::text)
    JOIN public.case_events e ON (e.family_id,e.case_id,e.actor_account_id)
      =(t.family_id,t.case_id,t.actor_account_id)
    JOIN public.scene_node_states s ON (s.family_id,s.case_id)=(e.family_id,e.case_id)
    JOIN public.assertions a ON (a.family_id,a.case_id,a.source_person_id,a.subject_person_id)
      =(t.family_id,t.case_id,t.reporter_person_id,t.target_person_id)
    JOIN public.assertions old ON old.id=a.supersedes_id AND
      (old.family_id,old.case_id,old.source_person_id,old.subject_person_id)
      =(a.family_id,a.case_id,a.source_person_id,a.subject_person_id)
    WHERE (t.family_id,t.case_id,t.actor_account_id,t.reporter_person_id,t.target_person_id)
      =(g.family_id,g.case_id,g.actor_account_id,g.reporter_person_id,g.target_person_id)
      AND payload=jsonb_build_object('kind','CLEANUP','eventId',e.id,'assertionId',a.id)
      AND e.event_type='CASE_DIGITAL_USE_NODE_COMPLETED' AND e.metadata->>'nodeCode'='A1001'
      AND s.node_code='A1001' AND s.status='COMPLETED'
      AND e.metadata->>'scenePackageVersion'=s.scene_package_version
      AND e.metadata->'nodeRevision'=to_jsonb(s.revision)
      AND e.metadata->'outputRefs'=s.output_refs
      AND s.output_refs @> jsonb_build_array(jsonb_build_object('type','ASSERTION','id',a.id))
      AND a.kind='STATEMENT' AND a.confirmation_status='UNCONFIRMED'
      AND a.occurred_time_state='UNKNOWN' AND a.conflict_group_id IS NULL
      AND starts_with(old.content,'DUA:v1:a1001.impact.sleep:')
      AND starts_with(a.content,'DUA:v1:a1001.impact.sleep:')
      AND CASE WHEN pg_input_is_valid(substr(a.content,length('DUA:v1:a1001.impact.sleep:')+1),'jsonb')
        THEN substr(a.content,length('DUA:v1:a1001.impact.sleep:')+1)::jsonb IN
          ('{"state":"UNKNOWN"}','{"state":"NOT_COLLECTED"}','{"state":"DECLINED"}','{"state":"NOT_APPLICABLE"}')
        ELSE false END
      AND (a.valid_from IS NULL OR a.valid_from<=clock_timestamp())
      AND (a.valid_until IS NULL OR a.valid_until>clock_timestamp())
      AND NOT EXISTS (SELECT FROM public.assertions n WHERE n.supersedes_id=a.id)
      AND EXISTS (SELECT FROM public.compliance_feature_policies h
        WHERE h.feature_code='FAMILY_MEMORY_FOUNDATION_A_TECHNICAL' AND h.feature_contract_revision='v1'
          AND h.effective_from=w.effective_from AND h.minor_access_rule='BASELINE')
      AND k=app.family_memory_a1001_job_key(e.id,a.id,t.family_id,t.case_id,t.actor_account_id,
        t.reporter_person_id,t.target_person_id,s.scene_package_version,s.revision,'CLEANUP',
        w.effective_from,w.effective_until)
  );
END
$$;
REVOKE ALL ON FUNCTION app.family_memory_cleanup_allowed(uuid,text,jsonb) FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION app.cleanup_family_memory_a1001(j uuid, n integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  g app.family_memory_cleanup_grants;
  payload jsonb;
  predecessor uuid;
  mid uuid;
  v integer;
  stamp timestamptz;
BEGIN
  SELECT * INTO STRICT g FROM app.family_memory_cleanup_grants WHERE job_id=j
    AND login_oid=session_user::regrole FOR UPDATE NOWAIT;
  SELECT data INTO STRICT payload FROM pgboss.job
   WHERE name='family-memory-a1001' AND id=j AND singleton_key=g.job_key AND state='active'
     AND retry_count=n AND xmin=pg_current_xact_id_if_assigned()::xid;
  -- All mutable inputs remain pinned through settlement. A concurrent owner
  -- update wins before these locks or waits until this transaction finishes.
  PERFORM FROM app.family_memory_a1001_technical_scopes t
    JOIN public.cases c ON c.id=t.case_id AND c.family_id=t.family_id AND c.status='OPEN'
    JOIN public.digital_use_assessment_context d ON d.case_id=t.case_id AND d.target_person_id=t.target_person_id
    JOIN public.scene_node_states s ON s.case_id=c.id AND s.node_code='A1001'
    JOIN public.case_events e ON e.id=(payload->>'eventId')::uuid AND e.case_id=c.id
    JOIN public.families f ON f.id=t.family_id AND f.created_by_person_id=t.reporter_person_id
    JOIN public.family_members m ON m.family_id=f.id AND m.person_id=t.reporter_person_id
    JOIN public.persons p ON p.id=m.person_id AND p.account_id=t.actor_account_id
    JOIN public.accounts b ON b.id=p.account_id AND b.status='ACTIVE'
    JOIN public.person_compliance_profiles r ON r.person_id=p.id
    JOIN public.person_compliance_profiles target ON target.person_id=t.target_person_id
   WHERE (t.family_id,t.case_id,t.actor_account_id,t.reporter_person_id,t.target_person_id)
       =(g.family_id,g.case_id,g.actor_account_id,g.reporter_person_id,g.target_person_id)
   FOR SHARE OF t,c,d,s,e,f,m,p,b,r,target NOWAIT;
  IF NOT FOUND OR NOT pg_try_advisory_xact_lock_shared(hashtextextended(
      'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL'||chr(31)||'v1',0)) THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_AUTHORITY_NOT_LOCKED' USING ERRCODE='55P03';
  END IF;
  IF NOT app.family_memory_cleanup_allowed(j,g.job_key,payload) THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_CLEANUP_DENIED' USING ERRCODE='42501';
  END IF;
  SELECT supersedes_id INTO STRICT predecessor FROM public.assertions
    WHERE id=(payload->>'assertionId')::uuid FOR UPDATE NOWAIT;
  PERFORM FROM public.assertions WHERE id=predecessor FOR UPDATE NOWAIT;
  IF NOT FOUND THEN RAISE EXCEPTION 'FAMILY_MEMORY_PREDECESSOR_MISSING'; END IF;
  mid := app.family_memory_identity_id(g.family_id,g.case_id,g.reporter_person_id,g.target_person_id);
  IF g.cleaned_at IS NULL THEN
    SELECT m.version INTO STRICT v FROM public.derived_memories m
      JOIN public.memory_source_links l USING (memory_id,version)
     WHERE m.memory_id=mid AND m.state='INVALIDATED' AND m.valid_until IS NULL
       AND m.invalidated_at IS NOT NULL AND l.source_id=predecessor AND l.source_kind='EVIDENCE_ASSERTION'
       AND (m.family_id,m.case_id,m.reporter_person_id,m.subject_person_id)
         =(g.family_id,g.case_id,g.reporter_person_id,g.target_person_id)
       AND (l.family_id,l.case_id,l.reporter_person_id,l.subject_person_id)
         =(g.family_id,g.case_id,g.reporter_person_id,g.target_person_id)
     FOR UPDATE OF m,l NOWAIT;
    stamp := clock_timestamp();
    DELETE FROM public.memory_source_links WHERE memory_id=mid AND version=v AND source_id=predecessor;
    IF NOT FOUND THEN RAISE EXCEPTION 'FAMILY_MEMORY_LINK_MISSING'; END IF;
    UPDATE public.derived_memories SET state='PURGED',content='{"purged":true}',
      purged_at=stamp,valid_until=stamp WHERE memory_id=mid AND version=v AND state='INVALIDATED';
    IF NOT FOUND THEN RAISE EXCEPTION 'FAMILY_MEMORY_GENERATION_MISSING'; END IF;
    UPDATE app.family_memory_cleanup_grants SET memory_id=mid,version=v,cleaned_at=stamp,attempt=n WHERE job_id=j;
  ELSE
    UPDATE app.family_memory_cleanup_grants SET attempt=n WHERE job_id=j AND memory_id=mid;
  END IF;
END
$$;
REVOKE ALL ON FUNCTION app.cleanup_family_memory_a1001(uuid,integer) FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION app.check_family_memory_cleanup_settlement() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  -- pg-boss runs under Drizzle's explicit, standalone COMMIT. An eager
  -- constraint flush, a combined statement or PREPARE must never settle it.
  IF lower(btrim(current_query())) IS DISTINCT FROM 'commit' THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_FINAL_COMMIT_REQUIRED';
  END IF;
  IF NOT app.family_memory_cleanup_allowed(NEW.id,NEW.singleton_key,NEW.data)
    OR NOT EXISTS (
      SELECT FROM app.family_memory_cleanup_grants g JOIN pgboss.job j ON j.id=g.job_id
      JOIN public.derived_memories m ON (m.memory_id,m.version,m.purged_at)=(g.memory_id,g.version,g.cleaned_at)
       WHERE g.job_id=NEW.id AND j.singleton_key=g.job_key AND j.name='family-memory-a1001'
         AND j.state='completed' AND g.attempt=j.retry_count AND g.attempt=NEW.retry_count
         AND g.xmin=pg_current_xact_id_if_assigned()::xid
         AND m.state='PURGED' AND m.content='{"purged":true}'::jsonb
         AND NOT EXISTS (SELECT FROM public.memory_source_links l
           WHERE (l.memory_id,l.version)=(m.memory_id,m.version))
    ) THEN RAISE EXCEPTION 'FAMILY_MEMORY_SETTLEMENT_REJECTED'; END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.check_family_memory_cleanup_settlement() FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION app.guard_family_memory_cleanup_transition() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT (
    (OLD.state IN ('created','retry') AND NEW.state='active'
     AND NEW.started_on=now() AND NEW.heartbeat_on=now()
     AND NEW.retry_count=OLD.retry_count+CASE WHEN OLD.started_on IS NULL THEN 0 ELSE 1 END
     AND NEW.completed_on IS NOT DISTINCT FROM OLD.completed_on)
    OR (OLD.state='active' AND NEW.state='completed' AND NEW.completed_on=now()
     AND NEW.started_on=OLD.started_on AND NEW.heartbeat_on=OLD.heartbeat_on
     AND NEW.retry_count=OLD.retry_count)
    ) IS TRUE OR NEW.output IS NOT NULL OR NEW.blocked IS DISTINCT FROM OLD.blocked
       OR NEW.pending_dependencies IS DISTINCT FROM OLD.pending_dependencies THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_INVALID_TRANSITION';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.guard_family_memory_cleanup_transition() FROM PUBLIC, xiaoshuyin_app;

DO $install$
DECLARE part name;
BEGIN
  SELECT table_name INTO STRICT part FROM pgboss.queue WHERE name='family-memory-a1001' AND partition;
  EXECUTE format('CREATE TRIGGER cleanup_transition BEFORE UPDATE ON pgboss.%I FOR EACH ROW
    WHEN (OLD.data->>''kind''=''CLEANUP'' AND NEW.state IN (''active'',''completed''))
    EXECUTE FUNCTION app.guard_family_memory_cleanup_transition()',part);
  EXECUTE format('CREATE CONSTRAINT TRIGGER cleanup_settlement AFTER UPDATE ON pgboss.%I
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
    WHEN (OLD.data->>''kind''=''CLEANUP'' AND NEW.state IN (''active'',''completed''))
    EXECUTE FUNCTION app.check_family_memory_cleanup_settlement()',part);
END
$install$;

-- Administrative installer for disposable databases. No grants in normal operation.
CREATE FUNCTION app.install_family_memory_cleanup_worker(worker regrole) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE part name; login name;
BEGIN
  SELECT rolname INTO STRICT login FROM pg_roles WHERE oid=worker AND rolcanlogin AND NOT rolsuper
    AND NOT rolbypassrls AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolinherit
    AND NOT pg_has_role(oid,'xiaoshuyin_app','MEMBER') AND NOT pg_has_role(oid,'xiaoshuyin_migrator','MEMBER');
  SELECT table_name INTO STRICT part FROM pgboss.queue WHERE name='family-memory-a1001' AND partition;
  EXECUTE format('GRANT USAGE ON SCHEMA pgboss,app TO %I',login);
  EXECUTE format('GRANT SELECT ON pgboss.version,pgboss.queue TO %I',login);
  EXECUTE format('GRANT EXECUTE ON FUNCTION pgboss.job_now(),app.family_memory_cleanup_allowed(uuid,text,jsonb),
    app.cleanup_family_memory_a1001(uuid,integer) TO %I',login);
  EXECUTE format('CREATE POLICY %I ON pgboss.queue FOR SELECT TO %I USING (name=''family-memory-a1001'')',
    'cleanup_'||worker::oid,login);
  EXECUTE format('CREATE POLICY %I ON pgboss.%I FOR ALL TO %I USING (
    name=''family-memory-a1001'' AND app.family_memory_cleanup_allowed(id,singleton_key,data))
    WITH CHECK (state IN (''active'',''completed'') AND app.family_memory_cleanup_allowed(id,singleton_key,data))',
    'cleanup_'||worker::oid,part,login);
  EXECUTE format('GRANT SELECT(id,name,data,state,priority,start_after,created_on,started_on,retry_count,
    expire_seconds,heartbeat_seconds,group_id,group_tier,singleton_key,blocked,pending_dependencies,trace_context),
    UPDATE(state,started_on,heartbeat_on,retry_count,completed_on,output,blocked,pending_dependencies)
    ON pgboss.%I TO %I',part,login);
END
$$;
REVOKE ALL ON FUNCTION app.install_family_memory_cleanup_worker(regrole) FROM PUBLIC, xiaoshuyin_app;

-- FORCE RLS still applies to the command owner. Restrict its service reads
-- to committed job references without adopting a parent session.
CREATE VIEW app.family_memory_cleanup_scope WITH (security_invoker=true) AS
SELECT g.*,j.data->>'eventId' AS event_ref,j.data->>'assertionId' AS assertion_ref
  FROM app.family_memory_cleanup_grants g JOIN pgboss.job j
    ON j.id=g.job_id AND j.singleton_key=g.job_key AND j.name='family-memory-a1001'
   AND j.data->>'kind'='CLEANUP'
 WHERE g.login_oid=session_user::regrole AND g.revoked_at IS NULL AND g.expires_at>clock_timestamp();
REVOKE ALL ON app.family_memory_cleanup_scope FROM PUBLIC, xiaoshuyin_app;

CREATE POLICY cleanup_profile ON public.person_compliance_profiles FOR SELECT TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_cleanup_scope g
    WHERE person_compliance_profiles.person_id IN (g.reporter_person_id,g.target_person_id)));
CREATE POLICY cleanup_family ON public.families FOR SELECT TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_cleanup_scope g WHERE families.id=g.family_id));
CREATE POLICY cleanup_member ON public.family_members FOR SELECT TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_cleanup_scope g
    WHERE (family_members.family_id,family_members.person_id)=(g.family_id,g.reporter_person_id)));
CREATE POLICY cleanup_reporter ON public.persons FOR SELECT TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_cleanup_scope g WHERE persons.id=g.reporter_person_id));
CREATE POLICY cleanup_case ON public.cases FOR SELECT TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_cleanup_scope g WHERE cases.id=g.case_id));
CREATE POLICY cleanup_context ON public.digital_use_assessment_context FOR SELECT TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_cleanup_scope g WHERE digital_use_assessment_context.case_id=g.case_id));
CREATE POLICY cleanup_event ON public.case_events FOR SELECT TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_cleanup_scope g
    WHERE case_events.id::text=g.event_ref AND case_events.case_id=g.case_id));
CREATE POLICY cleanup_node ON public.scene_node_states FOR SELECT TO xiaoshuyin_migrator
  USING (node_code='A1001' AND EXISTS (SELECT FROM app.family_memory_cleanup_scope g
    WHERE scene_node_states.case_id=g.case_id));
CREATE POLICY cleanup_sleep ON public.assertions FOR SELECT TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_cleanup_scope g
    WHERE (assertions.family_id,assertions.case_id,assertions.source_person_id,assertions.subject_person_id)
      =(g.family_id,g.case_id,g.reporter_person_id,g.target_person_id)
      AND starts_with(assertions.content,'DUA:v1:a1001.impact.sleep:')));
CREATE POLICY cleanup_sleep_lock ON public.assertions FOR UPDATE TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_cleanup_scope g
    WHERE (assertions.family_id,assertions.case_id,assertions.source_person_id,assertions.subject_person_id)
      =(g.family_id,g.case_id,g.reporter_person_id,g.target_person_id)
      AND starts_with(assertions.content,'DUA:v1:a1001.impact.sleep:'))) WITH CHECK(false);

-- PostgreSQL requires UPDATE visibility even for SELECT FOR SHARE.
-- Keep the identical scope and admit no new row images.
CREATE POLICY cleanup_profile_lock ON public.person_compliance_profiles FOR UPDATE TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_cleanup_scope g
    WHERE person_compliance_profiles.person_id IN (g.reporter_person_id,g.target_person_id))) WITH CHECK (false);
CREATE POLICY cleanup_family_lock ON public.families FOR UPDATE TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_cleanup_scope g WHERE families.id=g.family_id)) WITH CHECK (false);
CREATE POLICY cleanup_member_lock ON public.family_members FOR UPDATE TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_cleanup_scope g
    WHERE (family_members.family_id,family_members.person_id)=(g.family_id,g.reporter_person_id))) WITH CHECK (false);
CREATE POLICY cleanup_reporter_lock ON public.persons FOR UPDATE TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_cleanup_scope g WHERE persons.id=g.reporter_person_id)) WITH CHECK (false);
CREATE POLICY cleanup_case_lock ON public.cases FOR UPDATE TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_cleanup_scope g WHERE cases.id=g.case_id)) WITH CHECK (false);
CREATE POLICY cleanup_context_lock ON public.digital_use_assessment_context FOR UPDATE TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_cleanup_scope g WHERE digital_use_assessment_context.case_id=g.case_id)) WITH CHECK (false);
CREATE POLICY cleanup_event_lock ON public.case_events FOR UPDATE TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_cleanup_scope g
    WHERE case_events.id::text=g.event_ref AND case_events.case_id=g.case_id)) WITH CHECK (false);
CREATE POLICY cleanup_node_lock ON public.scene_node_states FOR UPDATE TO xiaoshuyin_migrator
  USING (node_code='A1001' AND EXISTS (SELECT FROM app.family_memory_cleanup_scope g
    WHERE scene_node_states.case_id=g.case_id)) WITH CHECK (false);
