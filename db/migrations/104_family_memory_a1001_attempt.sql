-- Synthetic, one job per independent service login. No initial grants.
CREATE TABLE app.family_memory_attempt_grants (
  job_id uuid PRIMARY KEY, job_key text NOT NULL UNIQUE, login_oid oid NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('EXTRACT','REBUILD')),
  family_id uuid NOT NULL, case_id uuid NOT NULL, actor_account_id uuid NOT NULL,
  reporter_person_id uuid NOT NULL, target_person_id uuid NOT NULL,
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at)), revoked_at timestamptz
);
REVOKE ALL ON app.family_memory_attempt_grants FROM PUBLIC,xiaoshuyin_app;

-- FORCE RLS still applies to the command owner. Restrict its service reads
-- to committed job references without adopting a parent session.
CREATE VIEW app.family_memory_attempt_scope WITH (security_invoker=true) AS
SELECT g.*,j.data->>'eventId' AS event_ref,j.data->>'assertionId' AS assertion_ref
  FROM app.family_memory_attempt_grants g JOIN pgboss.job j
    ON j.id=g.job_id AND j.singleton_key=g.job_key AND j.name='family-memory-a1001'
   AND j.data->>'kind'=g.kind
 WHERE g.login_oid=session_user::regrole AND g.revoked_at IS NULL AND g.expires_at>clock_timestamp();
REVOKE ALL ON app.family_memory_attempt_scope FROM PUBLIC, xiaoshuyin_app;

CREATE POLICY attempt_profile ON public.person_compliance_profiles FOR SELECT TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_attempt_scope g
    WHERE person_compliance_profiles.person_id IN (g.reporter_person_id,g.target_person_id)));
CREATE POLICY attempt_family ON public.families FOR SELECT TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_attempt_scope g WHERE families.id=g.family_id));
CREATE POLICY attempt_member ON public.family_members FOR SELECT TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_attempt_scope g
    WHERE family_members.family_id=g.family_id AND family_members.person_id IN (g.reporter_person_id,g.target_person_id)));
CREATE POLICY attempt_reporter ON public.persons FOR SELECT TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_attempt_scope g WHERE persons.id=g.reporter_person_id));
CREATE POLICY attempt_case ON public.cases FOR SELECT TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_attempt_scope g WHERE cases.id=g.case_id));
CREATE POLICY attempt_context ON public.digital_use_assessment_context FOR SELECT TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_attempt_scope g WHERE digital_use_assessment_context.case_id=g.case_id));
CREATE POLICY attempt_event ON public.case_events FOR SELECT TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_attempt_scope g
    WHERE case_events.case_id=g.case_id AND (case_events.id::text=g.event_ref OR
      (g.kind='REBUILD' AND EXISTS (SELECT FROM public.memory_source_links l
        WHERE l.source_event_id=case_events.id AND l.case_id=g.case_id AND l.family_id=g.family_id
          AND l.reporter_person_id=g.reporter_person_id AND l.subject_person_id=g.target_person_id)))));
CREATE POLICY attempt_node ON public.scene_node_states FOR SELECT TO xiaoshuyin_migrator
  USING (node_code='A1001' AND EXISTS (SELECT FROM app.family_memory_attempt_scope g
    WHERE scene_node_states.case_id=g.case_id));
CREATE POLICY attempt_sleep ON public.assertions FOR SELECT TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_attempt_scope g
    WHERE (assertions.family_id,assertions.case_id,assertions.source_person_id,assertions.subject_person_id)
      =(g.family_id,g.case_id,g.reporter_person_id,g.target_person_id)));
CREATE POLICY attempt_sleep_lock ON public.assertions FOR UPDATE TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_attempt_scope g
    WHERE (assertions.family_id,assertions.case_id,assertions.source_person_id,assertions.subject_person_id)
      =(g.family_id,g.case_id,g.reporter_person_id,g.target_person_id))) WITH CHECK(false);

-- PostgreSQL requires UPDATE visibility even for SELECT FOR SHARE.
-- Keep the identical scope and admit no new row images.
CREATE POLICY attempt_profile_lock ON public.person_compliance_profiles FOR UPDATE TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_attempt_scope g
    WHERE person_compliance_profiles.person_id IN (g.reporter_person_id,g.target_person_id))) WITH CHECK (false);
CREATE POLICY attempt_family_lock ON public.families FOR UPDATE TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_attempt_scope g WHERE families.id=g.family_id)) WITH CHECK (false);
CREATE POLICY attempt_member_lock ON public.family_members FOR UPDATE TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_attempt_scope g
    WHERE family_members.family_id=g.family_id AND family_members.person_id IN (g.reporter_person_id,g.target_person_id))) WITH CHECK (false);
CREATE POLICY attempt_reporter_lock ON public.persons FOR UPDATE TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_attempt_scope g WHERE persons.id=g.reporter_person_id)) WITH CHECK (false);
CREATE POLICY attempt_case_lock ON public.cases FOR UPDATE TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_attempt_scope g WHERE cases.id=g.case_id)) WITH CHECK (false);
CREATE POLICY attempt_context_lock ON public.digital_use_assessment_context FOR UPDATE TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_attempt_scope g WHERE digital_use_assessment_context.case_id=g.case_id)) WITH CHECK (false);
CREATE POLICY attempt_event_lock ON public.case_events FOR UPDATE TO xiaoshuyin_migrator
  USING (EXISTS (SELECT FROM app.family_memory_attempt_scope g
    WHERE case_events.case_id=g.case_id AND (case_events.id::text=g.event_ref OR
      (g.kind='REBUILD' AND EXISTS (SELECT FROM public.memory_source_links l
        WHERE l.source_event_id=case_events.id AND l.case_id=g.case_id AND l.family_id=g.family_id
          AND l.reporter_person_id=g.reporter_person_id AND l.subject_person_id=g.target_person_id))))) WITH CHECK (false);
CREATE POLICY attempt_node_lock ON public.scene_node_states FOR UPDATE TO xiaoshuyin_migrator
  USING (node_code='A1001' AND EXISTS (SELECT FROM app.family_memory_attempt_scope g
    WHERE scene_node_states.case_id=g.case_id)) WITH CHECK (false);

CREATE FUNCTION app.family_memory_attempt_login(worker oid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS (SELECT FROM pg_roles r WHERE r.oid=worker AND r.rolcanlogin
    AND NOT (r.rolsuper OR r.rolinherit OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication)
    AND r.rolname NOT IN ('xiaoshuyin_task_expiry','xiaoshuyin_app','xiaoshuyin_migrator')
    AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=worker)
    AND NOT has_function_privilege(worker,'app.cleanup_family_memory_a1001(uuid,integer)','EXECUTE'))
$$;
REVOKE ALL ON FUNCTION app.family_memory_attempt_login(oid) FROM PUBLIC,xiaoshuyin_app;

CREATE FUNCTION app.family_memory_attempt_allowed(j uuid,k text,payload jsonb) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  g app.family_memory_attempt_grants;
  w record;
  predecessor uuid;
  mid uuid;
  linked integer;
BEGIN
  SELECT * INTO g FROM app.family_memory_attempt_grants
   WHERE job_id=j AND job_key=k AND login_oid=session_user::regrole AND kind=payload->>'kind'
     AND revoked_at IS NULL AND expires_at>clock_timestamp() FOR SHARE NOWAIT;
  IF NOT FOUND OR NOT app.family_memory_attempt_login(g.login_oid) THEN RETURN false; END IF;
  IF NOT pg_try_advisory_xact_lock_shared(hashtextextended(
    'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL'||chr(31)||'v1',0)) THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_POLICY_BUSY' USING ERRCODE='55P03';
  END IF;
  BEGIN
    SELECT * INTO STRICT w FROM app.family_memory_policy_window(clock_timestamp(),g.target_person_id);
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM IN ('FAMILY_MEMORY_POLICY_STALE','FAMILY_MEMORY_POLICY_BLOCKED') THEN RETURN false; END IF;
    RAISE;
  END;
  SELECT a.supersedes_id INTO predecessor
    FROM app.family_memory_a1001_technical_scopes t
    JOIN public.cases c ON c.id=t.case_id AND c.family_id=t.family_id AND c.status='OPEN' AND c.is_primary
    JOIN public.digital_use_assessment_context d ON (d.family_id,d.case_id,d.target_person_id)
      =(t.family_id,t.case_id,t.target_person_id)
    JOIN public.families f ON f.id=t.family_id AND f.created_by_person_id=t.reporter_person_id
    JOIN public.family_members m ON m.family_id=f.id AND m.person_id=t.reporter_person_id
    JOIN public.family_members child ON child.family_id=f.id AND child.person_id=t.target_person_id
    JOIN public.person_compliance_profiles target ON target.person_id=child.person_id AND target.effective_at<=clock_timestamp()
    JOIN public.persons p ON p.id=m.person_id AND p.account_id=t.actor_account_id
    JOIN public.accounts b ON b.id=p.account_id AND b.status='ACTIVE'
    JOIN public.person_compliance_profiles r ON r.person_id=p.id AND r.age_band='ADULT'
      AND app.family_memory_known_age_authority(r.age_band::text,r.verified_source::text)
    JOIN public.case_events e ON (e.family_id,e.case_id,e.actor_account_id)
      =(t.family_id,t.case_id,t.actor_account_id)
    JOIN public.scene_node_states s ON (s.family_id,s.case_id)=(e.family_id,e.case_id)
    JOIN public.assertions a ON (a.family_id,a.case_id,a.source_person_id,a.subject_person_id)
      =(t.family_id,t.case_id,t.reporter_person_id,t.target_person_id)
    WHERE (t.family_id,t.case_id,t.actor_account_id,t.reporter_person_id,t.target_person_id)
      =(g.family_id,g.case_id,g.actor_account_id,g.reporter_person_id,g.target_person_id)
      AND payload=jsonb_build_object('kind',g.kind,'eventId',e.id,'assertionId',a.id)
      AND e.event_type='CASE_DIGITAL_USE_NODE_COMPLETED' AND e.metadata->>'nodeCode'='A1001'
      AND s.node_code='A1001' AND s.status='COMPLETED'
      AND e.metadata->>'scenePackageVersion'=s.scene_package_version
      AND e.metadata->'nodeRevision'=to_jsonb(s.revision)
      AND e.metadata->'outputRefs'=s.output_refs
      AND s.output_refs @> jsonb_build_array(jsonb_build_object('type','ASSERTION','id',a.id))
      AND a.kind='STATEMENT' AND a.confirmation_status='UNCONFIRMED'
      AND a.occurred_time_state='UNKNOWN' AND a.conflict_group_id IS NULL
      AND a.source_kind IN ('GUARDIAN_RELAY','OTHER_MEMBER_RELAY') AND a.source_message_id IS NULL
      AND NOT a.rights_stopped AND r.effective_at<=clock_timestamp()
      AND (a.valid_from IS NULL OR a.valid_from<=clock_timestamp())
      AND (a.valid_until IS NULL OR a.valid_until>clock_timestamp())
      AND NOT EXISTS (SELECT FROM public.assertions n WHERE n.supersedes_id=a.id)
      AND EXISTS (SELECT FROM public.compliance_feature_policies h
        WHERE h.feature_code='FAMILY_MEMORY_FOUNDATION_A_TECHNICAL' AND h.feature_contract_revision='v1'
          AND h.effective_from=w.effective_from AND h.minor_access_rule='BASELINE')
      AND k=app.family_memory_a1001_job_key(e.id,a.id,t.family_id,t.case_id,t.actor_account_id,
        t.reporter_person_id,t.target_person_id,s.scene_package_version,s.revision,g.kind,
        w.effective_from,w.effective_until)
   FOR SHARE OF t,c,d,f,m,child,target,p,b,r,e,s NOWAIT FOR UPDATE OF a NOWAIT;
  IF NOT FOUND THEN RETURN false; END IF;
  IF predecessor IS NOT NULL THEN
    PERFORM FROM public.assertions a WHERE a.id=predecessor AND NOT a.rights_stopped
      AND (a.family_id,a.case_id,a.source_person_id,a.subject_person_id)
        =(g.family_id,g.case_id,g.reporter_person_id,g.target_person_id) FOR SHARE NOWAIT;
    IF NOT FOUND THEN RETURN false; END IF;
  END IF;
  mid := app.family_memory_identity_id(g.family_id,g.case_id,g.reporter_person_id,g.target_person_id);
  PERFORM FROM public.derived_memories m WHERE m.memory_id=mid AND m.state='CURRENT' FOR SHARE NOWAIT;
  IF FOUND THEN RETURN false; END IF;
  -- A missing or malformed legacy link must not turn a REBUILD into an EXTRACT.
  IF g.kind='EXTRACT' THEN
    RETURN NOT EXISTS (SELECT FROM public.memory_source_links l WHERE l.memory_id=mid AND l.source_id=predecessor)
      AND g.expires_at>clock_timestamp() AND (w.effective_until IS NULL OR w.effective_until>clock_timestamp());
  END IF;
  PERFORM FROM public.derived_memories m JOIN public.memory_source_links l USING (memory_id,version)
    JOIN public.case_events old_event ON old_event.id=l.source_event_id
      AND (old_event.family_id,old_event.case_id,old_event.actor_account_id)=(g.family_id,g.case_id,g.actor_account_id)
      AND old_event.event_type='CASE_DIGITAL_USE_NODE_COMPLETED' AND old_event.metadata->>'nodeCode'='A1001'
      AND old_event.metadata->>'scenePackageVersion'=l.source_package_version
      AND old_event.metadata->'nodeRevision'=to_jsonb(l.source_node_revision)
      AND old_event.metadata->'outputRefs' @> jsonb_build_array(jsonb_build_object('type','ASSERTION','id',predecessor))
    WHERE m.memory_id=mid AND m.state='INVALIDATED' AND m.valid_until IS NULL AND m.invalidated_at IS NOT NULL
      AND l.source_id=predecessor AND l.source_kind='EVIDENCE_ASSERTION'
      AND (m.family_id,m.case_id,m.reporter_person_id,m.subject_person_id)
        =(g.family_id,g.case_id,g.reporter_person_id,g.target_person_id)
      AND (l.family_id,l.case_id,l.reporter_person_id,l.subject_person_id)
        =(g.family_id,g.case_id,g.reporter_person_id,g.target_person_id)
      AND l.authorization_ref='FAMILY_MEMORY_FOUNDATION_A_TECHNICAL:v1'
      AND l.authorization_valid_from=w.effective_from AND l.authorization_valid_until IS NOT DISTINCT FROM w.effective_until
      AND NOT EXISTS (SELECT FROM public.memory_source_links other
        WHERE (other.memory_id,other.version)=(m.memory_id,m.version) AND other.source_id<>predecessor)
    FOR SHARE OF m,l,old_event NOWAIT;
  GET DIAGNOSTICS linked=ROW_COUNT;
  RETURN linked=1
    AND g.expires_at>clock_timestamp() AND (w.effective_until IS NULL OR w.effective_until>clock_timestamp());
END
$$;
REVOKE ALL ON FUNCTION app.family_memory_attempt_allowed(uuid,text,jsonb) FROM PUBLIC,xiaoshuyin_app;

-- Reserve before SKIP LOCKED so contention cannot look like an empty queue.
CREATE FUNCTION app.reserve_family_memory_attempt() RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE candidate record;
BEGIN
  SELECT j.id,j.singleton_key,j.data INTO candidate
    FROM app.family_memory_attempt_grants g JOIN pgboss.job j ON j.id=g.job_id AND j.singleton_key=g.job_key
   WHERE g.login_oid=session_user::regrole AND g.revoked_at IS NULL AND g.expires_at>clock_timestamp()
     AND j.name='family-memory-a1001' AND j.data->>'kind'=g.kind AND j.state IN ('created','retry')
     AND j.start_after<now() AND NOT j.blocked AND j.pending_dependencies=0
   FOR UPDATE OF j NOWAIT;
  IF FOUND AND app.family_memory_attempt_allowed(candidate.id,candidate.singleton_key,candidate.data) THEN
    RETURN candidate.id;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.reserve_family_memory_attempt() FROM PUBLIC,xiaoshuyin_app;

CREATE FUNCTION app.verify_family_memory_attempt(j uuid,n integer) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM pgboss.job WHERE name='family-memory-a1001' AND id=j
    AND state='active' AND retry_count=n AND started_on=now() AND heartbeat_on=now()
    AND xmin=pg_current_xact_id_if_assigned()::xid AND app.family_memory_attempt_allowed(id,singleton_key,data)) THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_ATTEMPT_DENIED' USING ERRCODE='42501';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION app.verify_family_memory_attempt(uuid,integer) FROM PUBLIC,xiaoshuyin_app;

CREATE FUNCTION app.guard_family_memory_attempt() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_WHEN='AFTER' THEN RAISE EXCEPTION 'FAMILY_MEMORY_ROLLBACK_REQUIRED'; END IF;
  IF (OLD.state IN ('created','retry') AND NEW.state='active' AND OLD.start_after<now()
    AND NOT OLD.blocked AND OLD.pending_dependencies=0
    AND NEW.started_on=now() AND NEW.heartbeat_on=now()
    AND NEW.retry_count=OLD.retry_count+CASE WHEN OLD.started_on IS NULL THEN 0 ELSE 1 END
    AND NEW.output IS NOT DISTINCT FROM OLD.output AND NEW.completed_on IS NOT DISTINCT FROM OLD.completed_on
    AND NEW.blocked IS NOT DISTINCT FROM OLD.blocked
    AND NEW.pending_dependencies IS NOT DISTINCT FROM OLD.pending_dependencies
    AND app.family_memory_attempt_allowed(OLD.id,OLD.singleton_key,OLD.data)) IS NOT TRUE THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_INVALID_ATTEMPT';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.guard_family_memory_attempt() FROM PUBLIC,xiaoshuyin_app;

-- Preserve existing administrative queue maintenance. Service RLS permits only
-- active post-images. Every transition into or out of active is rollback-only.
DO $install$
DECLARE part name;
BEGIN
  SELECT table_name INTO STRICT part FROM pgboss.queue WHERE name='family-memory-a1001' AND partition;
  EXECUTE format('CREATE TRIGGER attempt_transition BEFORE UPDATE ON pgboss.%I FOR EACH ROW
    WHEN (OLD.data->>''kind'' IN (''EXTRACT'',''REBUILD'')
      AND (OLD.state=''active'' OR NEW.state IN (''active'',''completed'')))
    EXECUTE FUNCTION app.guard_family_memory_attempt()',part);
  EXECUTE format('CREATE CONSTRAINT TRIGGER attempt_rollback AFTER UPDATE ON pgboss.%I
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.data->>''kind'' IN (''EXTRACT'',''REBUILD'')
      AND (OLD.state=''active'' OR NEW.state IN (''active'',''completed'')))
    EXECUTE FUNCTION app.guard_family_memory_attempt()',part);
END
$install$;

CREATE FUNCTION app.install_family_memory_attempt_worker(worker regrole) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE part name; login name;
BEGIN
  SELECT rolname INTO STRICT login FROM pg_roles WHERE oid=worker AND app.family_memory_attempt_login(oid);
  SELECT table_name INTO STRICT part FROM pgboss.queue WHERE name='family-memory-a1001' AND partition;
  EXECUTE format('GRANT USAGE ON SCHEMA pgboss,app TO %I',login);
  EXECUTE format('GRANT SELECT ON pgboss.version,pgboss.queue TO %I',login);
  EXECUTE format('GRANT EXECUTE ON FUNCTION pgboss.job_now(),app.family_memory_attempt_allowed(uuid,text,jsonb),
    app.reserve_family_memory_attempt(),app.verify_family_memory_attempt(uuid,integer) TO %I',login);
  EXECUTE format('CREATE POLICY %I ON pgboss.queue FOR SELECT TO %I USING (name=''family-memory-a1001'')',
    'attempt_'||worker::oid,login);
  EXECUTE format('CREATE POLICY %I ON pgboss.%I FOR ALL TO %I USING (
    name=''family-memory-a1001'' AND app.family_memory_attempt_allowed(id,singleton_key,data))
    WITH CHECK (state=''active'' AND app.family_memory_attempt_allowed(id,singleton_key,data))',
    'attempt_'||worker::oid,part,login);
  EXECUTE format('CREATE POLICY %I ON pgboss.%I AS RESTRICTIVE TO %I
    USING (data->>''kind'' IN (''EXTRACT'',''REBUILD''))','attempt_only_'||worker::oid,part,login);
  EXECUTE format('GRANT SELECT(id,name,data,state,priority,start_after,created_on,started_on,retry_count,
    expire_seconds,heartbeat_seconds,group_id,group_tier,singleton_key,blocked,pending_dependencies,trace_context),
    UPDATE(state,started_on,heartbeat_on,retry_count)
    ON pgboss.%I TO %I',part,login);
END
$$;
REVOKE ALL ON FUNCTION app.install_family_memory_attempt_worker(regrole) FROM PUBLIC, xiaoshuyin_app;
