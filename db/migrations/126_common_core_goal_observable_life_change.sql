-- M1.4: private prospective capture; no changes to the ordinary message writer
-- or historical 120/125 data. A capture proves source identity, not goal meaning.
CREATE TABLE app.goal_observation_capture_intents (
  ticket uuid PRIMARY KEY DEFAULT uuidv7(),
  goal_row_id uuid NOT NULL,
  family_id uuid NOT NULL, case_id uuid NOT NULL, case_version integer NOT NULL,
  formulation_id uuid NOT NULL, formulation_version integer NOT NULL,
  goal_id uuid NOT NULL, goal_version integer NOT NULL,
  account_id uuid NOT NULL, person_id uuid NOT NULL,
  expected_token uuid, digest bytea NOT NULL,
  xid xid8 NOT NULL DEFAULT pg_current_xact_id(), pid integer NOT NULL DEFAULT pg_backend_pid(),
  UNIQUE(xid,pid)
);
CREATE TABLE app.goal_observation_sources (
  source_id uuid PRIMARY KEY, goal_row_id uuid NOT NULL,
  family_id uuid NOT NULL, case_id uuid NOT NULL, formulation_id uuid NOT NULL, formulation_version integer NOT NULL,
  account_id uuid NOT NULL, person_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL, audit_id uuid NOT NULL UNIQUE,
  xid xid8 NOT NULL
);
CREATE TABLE app.goal_observation_selections (
  token uuid PRIMARY KEY DEFAULT uuidv7(), goal_row_id uuid NOT NULL,
  source_id uuid NOT NULL, kind text NOT NULL CHECK(kind IN ('PENDING','ADOPTED')),
  current_selection boolean NOT NULL DEFAULT true,
  origin text NOT NULL DEFAULT 'CURRENT' CHECK(origin IN ('CURRENT','FIRST')),
  xid xid8 NOT NULL DEFAULT pg_current_xact_id()
);
CREATE UNIQUE INDEX goal_observation_single_selection ON app.goal_observation_selections(goal_row_id,kind) WHERE current_selection;
ALTER TABLE app.goal_observation_capture_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.goal_observation_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.goal_observation_selections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.goal_observation_capture_intents,app.goal_observation_sources,app.goal_observation_selections FROM PUBLIC,xiaoshuyin_app;

-- These scoped checks are not a general evidence reader. Resolve the actual
-- current F and (when required) actual Goal dependencies under the existing
-- family RLS and the same authoritative evidence/Consent predicates used by
-- ConfirmGoal; only a boolean leaves this private function.
CREATE FUNCTION app.goal_observation_dependency_scope(p_case uuid,p_f uuid,p_fv integer,p_goal_row uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE f public.problem_formulations; g public.goals; deps jsonb; refs jsonb; ref jsonb; dep jsonb; r jsonb;
  ref_id uuid; subject uuid; source_person uuid; source_message uuid; group_ref uuid; member_ids uuid[]; participant uuid; scope_fam uuid:=public.app_family_id();
  owner_person uuid:=public.app_person_id(); package_version text; consent_id uuid; guardian uuid; protected_ref boolean;
BEGIN
  SELECT * INTO f FROM public.problem_formulations x WHERE x.id=p_f AND x.version=p_fv AND x.case_id=p_case AND x.family_id=scope_fam AND x.status='CONFIRMED' AND x.review_state='CURRENT'
    AND NOT EXISTS(SELECT FROM public.problem_formulations n WHERE n.case_id=p_case AND n.status<>'SUPERSEDED' AND n.version>x.version);
  IF f.id IS NULL THEN RETURN false; END IF;
  deps:=f.dependency_refs; refs:=f.evidence_refs||coalesce(f.primary_problem->'evidenceRefs','[]');
  FOR r IN SELECT value FROM jsonb_array_elements(f.key_factors||f.unknowns||f.conflicts) LOOP
    refs:=refs||coalesce(r->'evidenceRefs','[]');
  END LOOP;
  FOR r IN SELECT value FROM jsonb_array_elements(f.conflicts) LOOP
    IF r->>'conflictGroupId' IS NOT NULL THEN
      group_ref:=(r->>'conflictGroupId')::uuid;
      IF (SELECT count(*) FROM (
        SELECT a.id FROM public.assertions a WHERE a.case_id=p_case AND a.family_id=scope_fam AND a.conflict_group_id=group_ref
        UNION ALL SELECT o.id FROM public.observations o WHERE o.case_id=p_case AND o.family_id=scope_fam AND o.conflict_group_id=group_ref) x)<2 THEN RETURN false; END IF;
      refs:=refs||coalesce((SELECT jsonb_agg(x.item) FROM (
        SELECT jsonb_build_object('type','ASSERTION','id',a.id) item FROM public.assertions a WHERE a.case_id=p_case AND a.family_id=scope_fam AND a.conflict_group_id=group_ref
        UNION ALL SELECT jsonb_build_object('type','OBSERVATION','id',o.id) FROM public.observations o WHERE o.case_id=p_case AND o.family_id=scope_fam AND o.conflict_group_id=group_ref) x),'[]');
    END IF;
  END LOOP;
  IF p_goal_row IS NOT NULL THEN
    SELECT * INTO g FROM public.goals x WHERE x.id=p_goal_row AND x.family_id=scope_fam AND x.case_id=p_case AND x.problem_formulation_id=p_f AND x.problem_formulation_version=p_fv
      AND x.saved_by_person_id=owner_person AND x.lifecycle_status='ACTIVE' AND x.confirmation_state='UNCONFIRMED' AND x.review_state='CURRENT';
    IF g.id IS NULL OR EXISTS(SELECT FROM jsonb_array_elements(f.dependency_refs) x
      WHERE NOT EXISTS(SELECT FROM jsonb_array_elements(g.dependency_refs) y WHERE x=y OR (x->>'type'='CONSENT' AND app.consent_dependency_matches(x,y))))
    THEN RETURN false; END IF;
    deps:=deps||g.dependency_refs; refs:=refs||g.baseline_refs;
    FOR r IN SELECT value FROM jsonb_array_elements(g.participant_responsibilities) LOOP
      IF r->>'personId'=owner_person::text THEN refs:=refs||(r->'evidenceRefs');
      ELSE
        IF NOT app.validate_goal_self_responsibility_delta_at(g.id,clock_timestamp(),true) THEN RETURN false; END IF;
      END IF;
    END LOOP;
  END IF;
  IF jsonb_typeof(refs) IS DISTINCT FROM 'array' OR jsonb_array_length(refs)=0 THEN RETURN false; END IF;
  SELECT a.scene_package_version INTO package_version FROM public.scene_node_states a WHERE a.case_id=p_case AND a.node_code='A1001';
  FOR dep IN SELECT DISTINCT value FROM jsonb_array_elements(deps) LOOP
    IF dep->>'type'='EVIDENCE' THEN refs:=refs||jsonb_build_array(dep->'evidence');
    ELSIF dep->>'type'='PACKAGE' THEN
      IF dep->>'key' IS DISTINCT FROM 'DIGITAL_USE' OR dep->>'version' IS DISTINCT FROM package_version THEN RETURN false; END IF;
    ELSIF dep->>'type'='CONSENT' THEN
      consent_id:=(dep->>'id')::uuid;
      PERFORM 1 FROM public.consent_records c WHERE c.id=consent_id AND c.family_id=scope_fam AND c.purpose='UNDER_14_GUARDIAN_CONSENT' FOR SHARE NOWAIT;
      IF NOT FOUND OR NOT EXISTS(SELECT FROM public.consent_records c WHERE c.id=consent_id AND c.family_id=scope_fam AND c.purpose='UNDER_14_GUARDIAN_CONSENT' AND c.decision='GRANTED'
        AND (NOT dep?'version' OR c.version=(dep->>'version')::integer) AND NOT EXISTS(SELECT FROM public.consent_records n WHERE n.supersedes_id=c.id)
        AND jsonb_typeof(c.evidence)='object' AND c.evidence ?& ARRAY['channel','accepted_text_hash','declared_age_band','client_ip_hash','user_agent_hash']
        AND (c.evidence-ARRAY['channel','accepted_text_hash','declared_age_band','client_ip_hash','user_agent_hash'])='{}'
        AND jsonb_typeof(c.evidence->'channel')='string' AND jsonb_typeof(c.evidence->'declared_age_band')='string'
        AND jsonb_typeof(c.evidence->'accepted_text_hash')='string' AND jsonb_typeof(c.evidence->'client_ip_hash')='string' AND jsonb_typeof(c.evidence->'user_agent_hash')='string'
        AND c.evidence->>'channel' IN ('MINIPROGRAM','TEST') AND c.evidence->>'declared_age_band'='UNDER_14'
        AND c.evidence->>'accepted_text_hash' ~ '^[0-9a-f]{64}$' AND c.evidence->>'client_ip_hash' ~ '^[0-9a-f]{64}$' AND c.evidence->>'user_agent_hash' ~ '^[0-9a-f]{64}$')
      THEN RETURN false; END IF;
    ELSE RETURN false; END IF;
  END LOOP;
  SELECT array_agg(x.id) INTO member_ids FROM (SELECT owner_person AS id
    UNION SELECT c.created_by_person_id FROM public.cases c WHERE c.id=p_case AND c.family_id=scope_fam
    UNION SELECT cp.person_id FROM public.case_participants cp WHERE cp.case_id=p_case AND cp.family_id=scope_fam AND cp.state='ACTIVE'
    UNION SELECT t.target_person_id FROM public.digital_use_assessment_context t WHERE t.case_id=p_case AND t.family_id=scope_fam) x;
  FOR ref IN SELECT DISTINCT value FROM jsonb_array_elements(refs) LOOP
    IF coalesce(ref->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RETURN false; END IF;
    ref_id:=(ref->>'id')::uuid;
    protected_ref:=false;
    IF g.id IS NOT NULL AND ref->>'type'='ASSERTION' THEN
      FOR r IN SELECT value FROM jsonb_array_elements(g.participant_responsibilities) LOOP
        IF r->>'personId'<>owner_person::text AND r->'evidenceRefs' @> jsonb_build_array(ref) THEN
          IF f.evidence_refs @> jsonb_build_array(ref) OR g.baseline_refs @> jsonb_build_array(ref)
            OR f.dependency_refs @> jsonb_build_array(jsonb_build_object('type','EVIDENCE','evidence',ref))
            OR NOT app.goal_self_responsibility_valid_at(g.id,ref_id,(r->>'personId')::uuid,r->>'responsibility',clock_timestamp(),true)
            THEN RETURN false; END IF;
          protected_ref:=true;
        END IF;
      END LOOP;
    END IF;
    IF protected_ref THEN CONTINUE; END IF;
    IF ref->>'type'='DIALOGUE_MESSAGE' THEN
      SELECT d.source_person_id,NULL::uuid INTO source_person,subject FROM public.dialogue_messages d WHERE d.id=ref_id AND d.case_id=p_case AND d.family_id=scope_fam AND d.source_person_id=owner_person AND d.actor_account_id=public.app_account_id() AND NOT d.rights_stopped;
      IF NOT FOUND THEN RETURN false; END IF;
      IF source_person=owner_person AND NOT app.lock_own_message_for_use(scope_fam,p_case,ref_id) THEN RETURN false; END IF;
    ELSIF ref->>'type'='ASSERTION' THEN
      SELECT a.source_person_id,a.subject_person_id,a.source_message_id INTO source_person,subject,source_message FROM public.assertions a WHERE a.id=ref_id AND a.case_id=p_case AND a.family_id=scope_fam AND NOT a.rights_stopped
        AND (a.source_kind<>'SELF_STATEMENT' OR a.source_person_id=owner_person)
        AND CASE WHEN a.source_message_id IS NOT NULL THEN EXISTS(SELECT FROM public.dialogue_messages d WHERE d.id=a.source_message_id AND d.case_id=p_case
          AND d.family_id=scope_fam AND d.source_person_id=owner_person AND d.actor_account_id=public.app_account_id() AND NOT d.rights_stopped)
          WHEN a.source_kind='SELF_STATEMENT' THEN true
          ELSE EXISTS(SELECT FROM public.business_audit_events evt WHERE evt.family_id=scope_fam AND evt.actor_account_id=public.app_account_id()
            AND evt.event_type='ASSERTION_RECORDED' AND evt.resource_type='ASSERTION' AND evt.resource_id=a.id) END
        AND (a.valid_from IS NULL OR a.valid_from<=clock_timestamp()) AND (a.valid_until IS NULL OR a.valid_until>clock_timestamp())
        AND NOT EXISTS(SELECT FROM public.assertions n WHERE n.supersedes_id=a.id);
      IF NOT FOUND THEN RETURN false; END IF;
      IF source_message IS NOT NULL AND NOT app.lock_own_message_for_use(scope_fam,p_case,source_message) THEN RETURN false; END IF;
    ELSIF ref->>'type'='OBSERVATION' THEN
      SELECT o.source_person_id,o.subject_person_id,o.source_message_id INTO source_person,subject,source_message FROM public.observations o WHERE o.id=ref_id AND o.case_id=p_case AND o.family_id=scope_fam AND NOT o.rights_stopped
        AND (o.source_kind<>'SELF_STATEMENT' OR o.source_person_id=owner_person)
        AND CASE WHEN o.source_message_id IS NOT NULL THEN EXISTS(SELECT FROM public.dialogue_messages d WHERE d.id=o.source_message_id AND d.case_id=p_case
          AND d.family_id=scope_fam AND d.source_person_id=owner_person AND d.actor_account_id=public.app_account_id() AND NOT d.rights_stopped)
          WHEN o.source_kind='SELF_STATEMENT' THEN true
          ELSE EXISTS(SELECT FROM public.business_audit_events evt WHERE evt.family_id=scope_fam AND evt.actor_account_id=public.app_account_id()
            AND evt.event_type='OBSERVATION_RECORDED' AND evt.resource_type='OBSERVATION' AND evt.resource_id=o.id) END
        AND (o.valid_from IS NULL OR o.valid_from<=clock_timestamp()) AND (o.valid_until IS NULL OR o.valid_until>clock_timestamp())
        AND NOT EXISTS(SELECT FROM public.observations n WHERE n.supersedes_id=o.id);
      IF NOT FOUND THEN RETURN false; END IF;
      IF source_message IS NOT NULL AND NOT app.lock_own_message_for_use(scope_fam,p_case,source_message) THEN RETURN false; END IF;
    ELSE RETURN false; END IF;
    member_ids:=member_ids||ARRAY[source_person,subject];
  END LOOP;
  FOR participant IN SELECT DISTINCT x FROM unnest(member_ids) x WHERE x IS NOT NULL ORDER BY x LOOP
    SELECT p.guardian_consent_record_id INTO guardian FROM public.person_compliance_profiles p WHERE p.person_id=participant
      AND p.age_band IN ('ADULT','MINOR_14_17') AND p.effective_at<=clock_timestamp()
      AND p.verified_source IN ('SELF_STATEMENT','GUARDIAN_RELAY','GUARDIAN_OBSERVATION','OTHER_MEMBER_RELAY') FOR SHARE NOWAIT;
    IF NOT FOUND THEN RETURN false; END IF;
    IF guardian IS NOT NULL THEN
      PERFORM 1 FROM public.consent_records c WHERE c.id=guardian AND c.purpose='UNDER_14_GUARDIAN_CONSENT' FOR SHARE NOWAIT;
      IF NOT FOUND OR EXISTS(SELECT FROM public.consent_records n WHERE n.supersedes_id=guardian) THEN RETURN false; END IF;
    END IF;
  END LOOP;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION app.goal_observation_dependency_scope(uuid,uuid,integer,uuid) FROM PUBLIC,xiaoshuyin_app;
-- Only Goal-owned functions can see the private relations. Every scoped
-- entrance verifies actual identity, not simply the caller's set_context.
CREATE FUNCTION app.goal_observation_scope(p_case uuid,p_goal uuid,p_version integer,p_validate_goal boolean DEFAULT true)
RETURNS public.goals LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g public.goals; f uuid:=public.app_family_id(); actor uuid:=public.app_person_id(); acct uuid:=public.app_account_id();
BEGIN
  IF session_user <> 'xiaoshuyin_app' OR public.app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT' OR f IS NULL OR actor IS NULL OR acct IS NULL
    OR NOT EXISTS (SELECT FROM public.accounts a JOIN public.persons p ON p.account_id=a.id WHERE a.id=acct AND a.status='ACTIVE' AND p.id=actor)
  THEN RETURN NULL; END IF;
  PERFORM 1 FROM public.accounts a JOIN public.persons p ON p.account_id=a.id WHERE a.id=acct AND a.status='ACTIVE' AND p.id=actor FOR SHARE OF a,p NOWAIT;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF (SELECT count(*) FROM public.families h JOIN public.family_members own ON own.family_id=h.id AND own.person_id=actor WHERE h.created_by_person_id=actor)<>1 THEN RETURN NULL; END IF;
  PERFORM 1 FROM public.families h WHERE h.id=f AND h.created_by_person_id=actor
    AND EXISTS(SELECT FROM public.family_members m WHERE m.family_id=f AND m.person_id=actor) FOR SHARE NOWAIT;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM 1 FROM public.cases c WHERE c.id=p_case AND c.family_id=f AND c.is_primary AND c.status='OPEN' AND c.phase='GOALS' FOR SHARE NOWAIT;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO g FROM public.goals x WHERE x.case_id=p_case AND x.family_id=f AND x.goal_id=p_goal AND x.version=p_version
    AND x.lifecycle_status='ACTIVE' AND (NOT p_validate_goal OR x.review_state='CURRENT') AND x.confirmation_state='UNCONFIRMED' AND x.saved_by_person_id=actor;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM 1 FROM public.problem_formulations v WHERE v.id=g.problem_formulation_id AND v.version=g.problem_formulation_version
    AND v.case_id=p_case AND v.family_id=f AND v.status='CONFIRMED' AND v.review_state='CURRENT'
    AND NOT EXISTS (SELECT FROM public.problem_formulations n WHERE n.case_id=p_case AND n.status<>'SUPERSEDED' AND n.version>v.version)
    FOR SHARE NOWAIT;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM 1 FROM public.goals v WHERE v.id=g.id AND v.lifecycle_status='ACTIVE' AND (NOT p_validate_goal OR v.review_state='CURRENT') AND v.confirmation_state='UNCONFIRMED' FOR SHARE NOWAIT;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM 1 FROM public.person_compliance_profiles p WHERE p.person_id=actor AND p.age_band='ADULT' AND NOT p.minor_mode
    AND p.effective_at<=clock_timestamp() AND p.verified_source IN ('SELF_STATEMENT','GUARDIAN_RELAY','GUARDIAN_OBSERVATION','OTHER_MEMBER_RELAY') FOR SHARE NOWAIT;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF NOT app.goal_observation_dependency_scope(g.case_id,g.problem_formulation_id,g.problem_formulation_version,CASE WHEN p_validate_goal THEN g.id ELSE NULL END) THEN RETURN NULL; END IF;
  RETURN g;
END $$;
REVOKE ALL ON FUNCTION app.goal_observation_scope(uuid,uuid,integer,boolean) FROM PUBLIC,xiaoshuyin_app;

CREATE FUNCTION app.goal_capture_must_settle() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF EXISTS(SELECT FROM app.goal_observation_capture_intents i WHERE i.ticket=NEW.ticket AND i.xid=NEW.xid AND i.pid=NEW.pid) THEN
    RAISE EXCEPTION 'GOAL_OBSERVATION_CAPTURE_UNSETTLED' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION app.goal_capture_must_settle() FROM PUBLIC,xiaoshuyin_app;
CREATE CONSTRAINT TRIGGER goal_capture_must_settle AFTER INSERT ON app.goal_observation_capture_intents
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.goal_capture_must_settle();

CREATE FUNCTION app.prepare_current_goal_observation(p_case uuid,p_case_version integer,p_f uuid,p_fv integer,p_goal uuid,p_gv integer,p_action text,p_token uuid,p_content text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g public.goals; t uuid; pending record;
BEGIN
  g:=app.goal_observation_scope(p_case,p_goal,p_gv);
  IF g.id IS NULL OR p_f IS DISTINCT FROM g.problem_formulation_id OR p_fv IS DISTINCT FROM g.problem_formulation_version
    OR NOT EXISTS(SELECT FROM public.cases c WHERE c.id=p_case AND c.version=p_case_version)
    OR p_content IS NULL OR length(p_content) NOT BETWEEN 1 AND 8000 OR btrim(p_content)=''
    OR p_action IS NULL OR p_action NOT IN ('RECORD_IF_NONE','REPLACE_PENDING')
    THEN RAISE EXCEPTION 'GOAL_OBSERVATION_SCOPE_INVALID' USING ERRCODE='23514'; END IF;
  SELECT s.token,s.source_id INTO pending FROM app.goal_observation_selections s WHERE s.goal_row_id=g.id AND s.kind='PENDING' AND s.current_selection;
  IF p_action='REPLACE_PENDING' THEN
    IF pending.token IS NULL OR p_token IS DISTINCT FROM pending.token THEN RAISE EXCEPTION 'GOAL_OBSERVATION_SELECTION_INVALID' USING ERRCODE='23514'; END IF;
  ELSE
    IF p_token IS NOT NULL OR (pending.token IS NOT NULL AND app.lock_own_message_for_use(g.family_id,g.case_id,pending.source_id))
      THEN RAISE EXCEPTION 'GOAL_OBSERVATION_SELECTION_INVALID' USING ERRCODE='23514'; END IF;
  END IF;
  INSERT INTO app.goal_observation_capture_intents(goal_row_id,family_id,case_id,case_version,formulation_id,formulation_version,goal_id,goal_version,account_id,person_id,expected_token,digest)
  VALUES(g.id,g.family_id,g.case_id,p_case_version,p_f,p_fv,p_goal,p_gv,public.app_account_id(),public.app_person_id(),pending.token,sha256(convert_to(p_content,'UTF8'))) RETURNING ticket INTO t;
  RETURN t;
END $$;
REVOKE ALL ON FUNCTION app.prepare_current_goal_observation(uuid,integer,uuid,integer,uuid,integer,text,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.prepare_current_goal_observation(uuid,integer,uuid,integer,uuid,integer,text,uuid,text) TO xiaoshuyin_app;

CREATE FUNCTION app.bind_current_goal_observation(p_ticket uuid,p_message uuid,p_recorded_at timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE i app.goal_observation_capture_intents; g public.goals; it_cmd bigint; m_cmd bigint; a_cmd bigint; actual_time timestamptz; a_id uuid; n integer;
BEGIN
  SELECT z.* INTO i FROM app.goal_observation_capture_intents z WHERE z.ticket=p_ticket
    AND z.xid=pg_current_xact_id() AND z.pid=pg_backend_pid() AND z.xmin=pg_current_xact_id()::xid;
  SELECT z.cmin::text::bigint INTO it_cmd FROM app.goal_observation_capture_intents z WHERE z.ticket=i.ticket;
  IF i.ticket IS NULL THEN RAISE EXCEPTION 'GOAL_OBSERVATION_CAPTURE_INVALID' USING ERRCODE='23514'; END IF;
  g:=app.goal_observation_scope(i.case_id,i.goal_id,i.goal_version);
  IF g.id IS DISTINCT FROM i.goal_row_id OR i.account_id IS DISTINCT FROM public.app_account_id() OR i.person_id IS DISTINCT FROM public.app_person_id()
    OR NOT EXISTS(SELECT FROM public.cases c WHERE c.id=i.case_id AND c.version=i.case_version)
    THEN RAISE EXCEPTION 'GOAL_OBSERVATION_SCOPE_INVALID' USING ERRCODE='23514'; END IF;
  SELECT m.recorded_at,m.cmin::text::bigint INTO actual_time,m_cmd FROM public.dialogue_messages m
    WHERE m.id=p_message AND m.family_id=i.family_id AND m.case_id=i.case_id AND m.actor_account_id=i.account_id AND m.source_person_id=i.person_id
      AND m.xmin=pg_current_xact_id()::xid AND NOT m.rights_stopped AND m.initial_statement_source IS NULL
      AND sha256(convert_to(m.content,'UTF8'))=i.digest
      AND date_trunc('milliseconds',m.recorded_at)=date_trunc('milliseconds',p_recorded_at)
      AND NOT EXISTS(SELECT FROM app.goal_baseline_message_intents b WHERE b.source_id=m.id);
  IF actual_time IS NULL OR m_cmd<=it_cmd THEN RAISE EXCEPTION 'GOAL_OBSERVATION_SOURCE_INVALID' USING ERRCODE='23514'; END IF;
  SELECT count(*) INTO n FROM public.business_audit_events a WHERE a.family_id=i.family_id AND a.resource_id=p_message
    AND a.event_type='MESSAGE_RECORDED' AND a.resource_type='DIALOGUE_MESSAGE';
  SELECT a.id,a.cmin::text::bigint INTO a_id,a_cmd FROM public.business_audit_events a WHERE a.family_id=i.family_id AND a.resource_id=p_message
    AND a.event_type='MESSAGE_RECORDED' AND a.resource_type='DIALOGUE_MESSAGE' AND a.actor_account_id=i.account_id AND a.metadata='{}'
    AND a.xmin=pg_current_xact_id()::xid;
  IF n<>1 OR a_id IS NULL OR a_cmd<=m_cmd OR NOT app.lock_own_message_for_use(i.family_id,i.case_id,p_message)
    THEN RAISE EXCEPTION 'GOAL_OBSERVATION_AUDIT_INVALID' USING ERRCODE='23514'; END IF;
  UPDATE app.goal_observation_selections SET current_selection=false WHERE token=i.expected_token AND goal_row_id=g.id AND kind='PENDING' AND current_selection;
  INSERT INTO app.goal_observation_sources VALUES(p_message,g.id,g.family_id,g.case_id,g.problem_formulation_id,g.problem_formulation_version,i.account_id,i.person_id,actual_time,a_id,i.xid);
  INSERT INTO app.goal_observation_selections(goal_row_id,source_id,kind) VALUES(g.id,p_message,'PENDING');
  DELETE FROM app.goal_observation_capture_intents WHERE ticket=i.ticket;
END $$;
REVOKE ALL ON FUNCTION app.bind_current_goal_observation(uuid,uuid,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.bind_current_goal_observation(uuid,uuid,timestamptz) TO xiaoshuyin_app;

CREATE FUNCTION app.current_goal_observation(p_case uuid,p_goal uuid,p_gv integer,p_kind text)
RETURNS TABLE(source_id uuid,recorded_at timestamptz,selection_token uuid,adopted_goal_version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g public.goals;
BEGIN
  g:=app.goal_observation_scope(p_case,p_goal,p_gv);
  IF g.id IS NULL OR p_kind IS NULL OR p_kind NOT IN ('PENDING','ADOPTED') THEN RETURN; END IF;
  RETURN QUERY SELECT s.source_id,s.recorded_at,l.token,NULL::integer
    FROM app.goal_observation_selections l JOIN app.goal_observation_sources s ON s.source_id=l.source_id
    WHERE l.goal_row_id=g.id AND l.kind=p_kind AND l.current_selection
      AND l.xid IS DISTINCT FROM pg_current_xact_id_if_assigned() AND s.xid IS DISTINCT FROM pg_current_xact_id_if_assigned()
      AND s.family_id=g.family_id AND s.case_id=g.case_id AND s.formulation_id=g.problem_formulation_id AND s.formulation_version=g.problem_formulation_version
      AND s.account_id=public.app_account_id() AND s.person_id=public.app_person_id()
      AND app.lock_own_message_for_use(g.family_id,g.case_id,s.source_id);
END $$;
REVOKE ALL ON FUNCTION app.current_goal_observation(uuid,uuid,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.current_goal_observation(uuid,uuid,integer,text) TO xiaoshuyin_app;

-- Keep V2 saved shape and its non-Digital Use formal predicate unchanged.
ALTER FUNCTION app.goal_clarification_valid(jsonb,jsonb,boolean,boolean,text) RENAME TO goal_clarification_valid_v2;
CREATE FUNCTION app.goal_v3_keys(j jsonb, allowed text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT coalesce(jsonb_typeof(j)='object' AND (j-allowed)='{}',false)
$$;
CREATE FUNCTION app.goal_v3_uint(j jsonb, maximum integer) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE WHEN jsonb_typeof(j)='number' THEN (j::text)::numeric BETWEEN 0 AND maximum AND trunc((j::text)::numeric)=(j::text)::numeric ELSE false END
$$;
CREATE FUNCTION app.goal_v3_span(j jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE WHEN app.goal_v3_keys(j,ARRAY['start','end']) AND app.goal_v3_uint(j->'start',8000) AND app.goal_v3_uint(j->'end',8000)
    THEN (j->>'end')::integer>(j->>'start')::integer ELSE false END
$$;
CREATE FUNCTION app.goal_v3_value(kind text, val jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE kind WHEN 'OCCURRENCE' THEN coalesce(jsonb_typeof(val)='boolean',false)
    WHEN 'EVENT_COUNT' THEN app.goal_v3_uint(val,2147483647) WHEN 'DURATION' THEN app.goal_v3_uint(val,2147483647)
    WHEN 'TIME_OF_DAY' THEN app.goal_v3_uint(val,1439) ELSE false END
$$;
CREATE FUNCTION app.goal_v3_reality_valid(r jsonb, ready boolean) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE d jsonb:=r->'definition'; m jsonb:=r->'measurement'; b jsonb:=r->'baseline'; c jsonb:=r->'comparison';
  p jsonb:=r->'provenance'; k text; item jsonb; kind text:=m->>'kind'; direction text:=c->>'direction';
  v jsonb; prev_end integer:=-1; low integer; high integer;
BEGIN
  IF r IS NULL THEN RETURN NOT ready; END IF;
  IF NOT app.goal_v3_keys(r,ARRAY['definition','measurement','baseline','comparison','provenance']) THEN RETURN false; END IF;
  IF d IS NOT NULL THEN
    IF NOT app.goal_v3_keys(d,ARRAY['who','context','event','recognizer']) OR (d?'who' AND coalesce(d->>'who','') NOT IN ('SELF','ASSESSMENT_TARGET','SELF_AND_TARGET')) THEN RETURN false; END IF;
    FOREACH k IN ARRAY ARRAY['context','event','recognizer'] LOOP
      IF d?k AND (jsonb_typeof(d->k) IS DISTINCT FROM 'string' OR length(d->>k)>2000) THEN RETURN false; END IF;
    END LOOP;
  END IF;
  IF m IS NOT NULL THEN
    IF NOT app.goal_v3_keys(m,ARRAY['kind','episodeStart','episodeEnd','countUnit','clockOriginMinute','unit'])
      OR (m?'kind' AND coalesce(kind,'') NOT IN ('EVENT_COUNT','OCCURRENCE','TIME_OF_DAY','DURATION'))
      OR (m?'countUnit' AND coalesce(m->>'countUnit','') NOT IN ('TIMES','DAYS','ITEMS'))
      OR (m?'unit' AND coalesce(m->>'unit','') NOT IN ('SECOND','MINUTE'))
      OR (m?'clockOriginMinute' AND NOT app.goal_v3_uint(m->'clockOriginMinute',1439)) THEN RETURN false; END IF;
    FOREACH k IN ARRAY ARRAY['episodeStart','episodeEnd'] LOOP
      IF m?k AND (jsonb_typeof(m->k) IS DISTINCT FROM 'string' OR length(m->>k)>2000) THEN RETURN false; END IF;
    END LOOP;
  END IF;
  IF b IS NOT NULL THEN
    IF NOT app.goal_v3_keys(b,ARRAY['ref','recordedAt','reportWindow','reportClause','windowSpan','contextSpan','eventSpan','valueSpan','value'])
      OR (b?'ref' AND (NOT app.goal_v3_keys(b->'ref',ARRAY['type','id']) OR b->'ref'->>'type' IS DISTINCT FROM 'DIALOGUE_MESSAGE'
        OR coalesce(b->'ref'->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      OR (b?'recordedAt' AND (jsonb_typeof(b->'recordedAt') IS DISTINCT FROM 'string' OR coalesce(b->>'recordedAt','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$'))
      OR (b?'reportWindow' AND (jsonb_typeof(b->'reportWindow') IS DISTINCT FROM 'string' OR length(b->>'reportWindow')>2000))
      OR (b?'value' AND NOT (jsonb_typeof(b->'value')='boolean' OR app.goal_v3_uint(b->'value',2147483647))) THEN RETURN false; END IF;
    FOREACH k IN ARRAY ARRAY['reportClause','windowSpan','contextSpan','eventSpan','valueSpan'] LOOP
      IF b?k AND NOT app.goal_v3_span(b->k) THEN RETURN false; END IF;
    END LOOP;
  END IF;
  IF c IS NOT NULL AND (NOT app.goal_v3_keys(c,ARRAY['direction','threshold'])
    OR (c?'direction' AND coalesce(direction,'') NOT IN ('DECREASE','INCREASE','EARLIER','LATER','BECOME_PRESENT','BECOME_ABSENT','TARGET'))
    OR (c?'threshold' AND NOT (jsonb_typeof(c->'threshold')='boolean' OR app.goal_v3_uint(c->'threshold',2147483647)))) THEN RETURN false; END IF;
  IF p IS NOT NULL THEN
    IF NOT app.goal_v3_keys(p,ARRAY['context','event','recognizer','observationMethod','observationWindow','reviewPoint','originalExpectation','reportWindow','parentAction']) THEN RETURN false; END IF;
    FOR item IN SELECT value FROM jsonb_each(p) LOOP
      IF NOT (coalesce(item->>'kind'='THIS_SAVE',false) AND app.goal_v3_keys(item,ARRAY['kind']))
        AND NOT (coalesce(item->>'kind'='PRIOR_OWN_SOURCE',false) AND app.goal_v3_keys(item,ARRAY['kind','span']) AND app.goal_v3_span(item->'span')) THEN RETURN false; END IF;
    END LOOP;
  END IF;
  IF NOT ready THEN RETURN true; END IF;
  IF coalesce(d->>'who','')='' OR NOT app.goal_actual_required_text(d->>'context') OR NOT app.goal_actual_required_text(d->>'event')
    OR NOT app.goal_actual_required_text(d->>'recognizer') OR d->>'event'=d->>'recognizer' OR coalesce(kind,'')=''
    OR b->'ref' IS NULL OR b->'recordedAt' IS NULL OR NOT app.goal_actual_required_text(b->>'reportWindow')
    OR NOT app.goal_v3_value(kind,b->'value') OR coalesce(direction,'')=''
    OR NOT app.goal_v3_span(b->'reportClause') THEN RETURN false; END IF;
  low:=(b->'reportClause'->>'start')::integer;high:=(b->'reportClause'->>'end')::integer;
  FOREACH k IN ARRAY ARRAY['windowSpan','contextSpan','eventSpan','valueSpan'] LOOP
    IF NOT app.goal_v3_span(b->k) THEN RETURN false; END IF;
  END LOOP;
  FOR v IN SELECT s FROM jsonb_array_elements(jsonb_build_array(b->'windowSpan',b->'contextSpan',b->'eventSpan',b->'valueSpan')) s ORDER BY (s->>'start')::integer LOOP
    IF (v->>'start')::integer<low OR (v->>'end')::integer>high OR (v->>'start')::integer<prev_end THEN RETURN false; END IF;
    prev_end:=(v->>'end')::integer;
  END LOOP;
  IF kind IN ('EVENT_COUNT','DURATION') AND (
    NOT app.goal_actual_required_text(m->>'episodeStart') OR NOT app.goal_actual_required_text(m->>'episodeEnd') OR m->>'episodeStart'=m->>'episodeEnd'
    OR (kind='EVENT_COUNT' AND m->'countUnit' IS NULL) OR (kind='DURATION' AND m->'unit' IS NULL)) THEN RETURN false; END IF;
  IF kind='TIME_OF_DAY' AND NOT app.goal_v3_uint(m->'clockOriginMinute',1439) THEN RETURN false; END IF;
  IF direction='TARGET' THEN RETURN kind<>'OCCURRENCE' AND app.goal_v3_value(kind,c->'threshold') AND c->'threshold'<>b->'value'; END IF;
  IF c?'threshold' THEN RETURN false; END IF;
  IF kind='OCCURRENCE' THEN RETURN (direction='BECOME_PRESENT' AND b->'value'='false'::jsonb) OR (direction='BECOME_ABSENT' AND b->'value'='true'::jsonb); END IF;
  IF kind='TIME_OF_DAY' THEN RETURN direction IN ('EARLIER','LATER'); END IF;
  RETURN direction='INCREASE' OR (direction='DECREASE' AND (b->>'value')::numeric>0);
END $$;
CREATE FUNCTION app.goal_clarification_valid(c jsonb, conditions jsonb, ready boolean, digital_use boolean, target text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE old_shape jsonb;
BEGIN
  IF c->>'statementVersion' IS DISTINCT FROM 'PERSONAL_GOAL_V3' THEN
    IF ready AND digital_use THEN RETURN false; END IF;
    RETURN app.goal_clarification_valid_v2(c,conditions,ready,digital_use,target);
  END IF;
  IF coalesce(c->>'adoption','') NOT IN ('DRAFT','ADOPTED') OR NOT app.goal_v3_reality_valid(c->'realityChange',ready) THEN RETURN false; END IF;
  old_shape:=(c-ARRAY['adoption','realityChange'])||jsonb_build_object('statementVersion','PERSONAL_GOAL_V2');
  IF NOT app.goal_clarification_valid_v2(old_shape,conditions,false,digital_use,target) THEN RETURN false; END IF;
  IF NOT ready THEN RETURN true; END IF;
  -- Reuse exact existing protection rules, not the V2 free-text eligibility
  -- example. The witness and reality contract provide the V3 formal basis.
  RETURN coalesce(c->>'adoption'='ADOPTED',false) AND app.goal_actual_required_text(target)
    AND app.goal_clarification_valid_v2(old_shape||'{"intent":"OBSERVABLE_CHANGE","observableChange":"observation-basis"}',conditions,true,digital_use,'observation-basis');
END $$;
REVOKE ALL ON FUNCTION app.goal_v3_keys(jsonb,text[]),app.goal_v3_uint(jsonb,integer),app.goal_v3_span(jsonb),app.goal_v3_value(text,jsonb),
  app.goal_v3_reality_valid(jsonb,boolean),app.goal_clarification_valid(jsonb,jsonb,boolean,boolean,text) FROM PUBLIC,xiaoshuyin_app;

CREATE OR REPLACE FUNCTION app.guard_goal_explicit_clarification() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $function$
BEGIN
  IF TG_OP='UPDATE' AND NEW.clarification IS DISTINCT FROM OLD.clarification THEN
    RAISE EXCEPTION 'GOAL_CONTRACT_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  IF NOT app.goal_clarification_valid(NEW.clarification,NEW.protective_conditions,false,false,NEW.target_description) THEN
    RAISE EXCEPTION 'GOAL_CONTRACT_INVALID' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$function$;
ALTER TABLE public.goals DROP CONSTRAINT goals_observation_method_check;
ALTER TABLE public.goals ADD CONSTRAINT goals_observation_method_check CHECK (btrim(observation_method)<>'' OR
  (confirmation_state='UNCONFIRMED' AND coalesce(clarification->>'statementVersion'='PERSONAL_GOAL_V3' AND clarification->>'adoption'='DRAFT',false) AND observation_method=''));
ALTER TABLE public.goals DROP CONSTRAINT goals_observation_window_check;
ALTER TABLE public.goals ADD CONSTRAINT goals_observation_window_check CHECK (btrim(observation_window)<>'' OR
  (confirmation_state='UNCONFIRMED' AND coalesce(clarification->>'statementVersion'='PERSONAL_GOAL_V3' AND clarification->>'adoption'='DRAFT',false) AND observation_window=''));
ALTER TABLE public.goals DROP CONSTRAINT goals_review_point_check;
ALTER TABLE public.goals ADD CONSTRAINT goals_review_point_check CHECK (btrim(review_point)<>'' OR
  (confirmation_state='UNCONFIRMED' AND coalesce(clarification->>'statementVersion'='PERSONAL_GOAL_V3' AND clarification->>'adoption'='DRAFT',false) AND review_point=''));
ALTER TABLE public.goals DROP CONSTRAINT goals_parent_actions_check;
ALTER TABLE public.goals ADD CONSTRAINT goals_parent_actions_check CHECK (jsonb_typeof(parent_actions)='array' AND
  (jsonb_array_length(parent_actions)>=1 OR
   (confirmation_state='UNCONFIRMED' AND coalesce(clarification->>'statementVersion'='PERSONAL_GOAL_V3' AND clarification->>'adoption'='DRAFT',false))));

-- Unicode scalar spans are evaluated against the actual, already-authorized source.
CREATE FUNCTION app.goal_v3_quote(body text,span jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE WHEN app.goal_v3_span(span) AND (span->>'end')::integer<=char_length(body)
    THEN substr(body,(span->>'start')::integer+1,(span->>'end')::integer-(span->>'start')::integer) ELSE NULL END
$$;
-- Numeric writing is normalized only for interpretation, never in the
-- authored source, offsets, stored observation definition, or displayed copy.
CREATE FUNCTION app.goal_v3_integer_word(word text) RETURNS integer
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE w text:=translate(btrim(word),'０１２３４５６７８９〇兩萬億，','0123456789零两万亿,');
  digits text:='零一二三四五六七八九'; ch text; n numeric:=0; pending integer;
  section_value numeric:=0; scale_value integer;
  last_small integer:=10000; last_large numeric:=10000000000;
  gap_zero boolean:=false; seen_small boolean:=false; i integer;
BEGIN
  IF w IS NULL OR w='' THEN RETURN NULL; END IF;
  IF w ~ '^[0-9]{1,3}(,[0-9]{3})+$' THEN w:=replace(w,',',''); END IF;
  IF w ~ '^[0-9]{1,10}$' THEN
    IF w::numeric<=2147483647 THEN RETURN w::integer; END IF;
    RETURN NULL;
  END IF;
  -- Digit-by-digit spellings (including leading zero) are exact integers.
  IF w ~ '^[零一二三四五六七八九两]{1,10}$' THEN
    w:=translate(w,'零一二三四五六七八九两','01234567892');
    IF w::numeric<=2147483647 THEN RETURN w::integer; END IF;
    RETURN NULL;
  END IF;
  IF w !~ '^[零一二三四五六七八九两十百千万亿]{1,24}$' THEN RETURN NULL; END IF;
  FOR i IN 1..char_length(w) LOOP
    ch:=substr(w,i,1);
    IF ch='零' THEN
      IF pending IS NOT NULL OR gap_zero THEN RETURN NULL; END IF;
      gap_zero:=true;
      CONTINUE;
    ELSIF ch='两' OR strpos(digits,ch)>1 THEN
      IF pending IS NOT NULL THEN RETURN NULL; END IF;
      pending:=CASE WHEN ch='两' THEN 2 ELSE strpos(digits,ch)-1 END;
      CONTINUE;
    END IF;
    scale_value:=CASE ch WHEN '十' THEN 10 WHEN '百' THEN 100 WHEN '千' THEN 1000 WHEN '万' THEN 10000 WHEN '亿' THEN 100000000 END;
    IF scale_value<10000 THEN
      IF scale_value>=last_small THEN RETURN NULL; END IF;
      IF pending IS NULL THEN
        IF ch='十' AND NOT seen_small AND (i=1 OR section_value=0 AND last_large<10000000000) THEN pending:=1;
        ELSE RETURN NULL; END IF;
      END IF;
      section_value:=section_value+pending*scale_value;
      pending:=NULL; last_small:=scale_value; seen_small:=true; gap_zero:=false;
    ELSE
      IF scale_value>=last_large OR section_value+coalesce(pending,0)=0
        OR (pending IS NOT NULL AND seen_small AND last_small>10 AND NOT gap_zero) THEN RETURN NULL; END IF;
      n:=n+(section_value+coalesce(pending,0))*scale_value;
      section_value:=0;pending:=NULL;last_small:=10000;last_large:=scale_value;gap_zero:=false;seen_small:=false;
    END IF;
    IF n+section_value>2147483647 THEN RETURN NULL; END IF;
  END LOOP;
  -- Ambiguous colloquial shorthand such as 一百二 or 一万二 is not
  -- silently converted to a guessed place value. Retain the authored draft.
  IF gap_zero AND pending IS NULL OR
    (pending IS NOT NULL AND NOT gap_zero AND ((seen_small AND last_small>10) OR (NOT seen_small AND last_large<10000000000))) THEN RETURN NULL; END IF;
  n:=n+section_value+coalesce(pending,0);
  IF n>2147483647 THEN RETURN NULL; END IF;
  RETURN n::integer;
END $$;

-- Use the actual complete scalar span in the source report. The value
-- interpreter receives the original whole source, not a client-supplied
-- substring alone: a valid-looking suffix must not change a measurement.
CREATE FUNCTION app.goal_v3_actual_value(body text,span jsonb,measurement jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE k text:=measurement->>'kind'; u text; raw text:=app.goal_v3_quote(body,span); v text;
  before_value text; after_value text;
  -- These are lexical numeral/unit delimiters, not a vocabulary of goals
  -- or conditions. No result is inferred for an ambiguous expression.
  numeral text:='[0-9零一二三四五六七八九两十百千万亿半]';
  quantity_token text:='[0-9零一二三四五六七八九两十百千万亿半,.]+';
  -- The same fixed ignorable ranges as the earlier eligibility projection,
  -- but preserve lexical punctuation and real line boundaries.
  ignorable text:=U&'[\0001-\0008\000E-\001F\007F-\009F\00AD\034F\061C\115F-\1160\17B4-\17B5\180B-\180F\200B-\200F\202A-\202E\2060-\206F\3164\FE00-\FE0F\FEFF\FFA0\FFF0-\FFF8\+01BCA0-\+01BCA3\+01D173-\+01D17A\+0E0000-\+0E0FFF]';
  horizontal text:=U&'[\0009\0020\00A0\1680\2000-\200A\202F\205F\3000]';
  units text:='(小时|钟头|分钟|秒钟|时|分|秒)';
  daypart text:='(上午|早上|早晨|中午|下午|晚上|凌晨)';
  mm text[]; n integer; minutes integer; hours integer; period text; compatible_hours integer[];
  part text; quantity numeric; total_seconds numeric:=0; output_value numeric;
  multiplier integer; last_multiplier integer:=86400; count_unit text;
BEGIN
  IF raw IS NULL THEN RETURN NULL; END IF;
  v:=translate(btrim(raw),'０１２３４５６７８９〇兩萬億：．，－＋點時鐘','0123456789零两万亿:.,-+点时钟');
  before_value:=translate(substr(body,1,(span->>'start')::integer),'０１２３４５６７８９〇兩萬億：．，－＋點時鐘','0123456789零两万亿:.,-+点时钟');
  after_value:=translate(substr(body,(span->>'end')::integer+1),'０１２３４５６７８９〇兩萬億：．，－＋點時鐘','0123456789零两万亿:.,-+点时钟');
  v:=regexp_replace(v COLLATE "C",ignorable,'','g');
  before_value:=regexp_replace(before_value COLLATE "C",ignorable,'','g');
  after_value:=regexp_replace(after_value COLLATE "C",ignorable,'','g');
  v:=regexp_replace(regexp_replace(v,horizontal||'+$',''),'^'||horizontal||'+','');
  before_value:=regexp_replace(before_value,horizontal||'+$','');
  after_value:=regexp_replace(after_value,'^'||horizontal||'+','');

  IF k='OCCURRENCE' THEN
    -- Both polarities need the complete asserted token. A clipped
    -- negative inside 并不是没有发生 or 有没有发生 is not an assertion
    -- of absence, just as a clipped positive inside 未发生 is not presence.
    IF before_value ~ '(未|没有|没|不|不曾|未曾|并非|不是|是否|有没有|有无)$'
      OR after_value ~ '^(吗|没有|与否)'
      OR (before_value ~ '有$' AND v ~ '^(没|无)')
      OR (v='有' AND after_value ~ '^(发生|出现|完成)') THEN RETURN NULL; END IF;
    RETURN CASE WHEN v IN ('有','是','发生','发生了','出现','出现了','完成','完成了','做了','有发生','有出现','有完成') THEN 'true'::jsonb
      WHEN v IN ('无','否','未发生','没有发生','没发生','未出现','没有出现','没出现','未完成','没有完成','没完成','没做') THEN 'false'::jsonb ELSE NULL END;
  END IF;

  IF before_value ~ (numeral||'$') OR before_value ~ (numeral||'[.,:~～至到、/／点][[:space:]]*$')
    OR before_value ~ '[-+−]$' OR after_value ~ ('^[~～至到-][[:space:]]*'||numeral)
    -- The existing typed observation has no estimate/range field; a
    -- quantity qualifier outside the chosen span must not become exact.
    OR before_value ~ '(约|大概|左右|近|不到|超过|至少|不足|接近|不是|并非|是不是|是否)$'
    OR after_value ~ '^(多|余|左右|上下|以上|以下|以内|之间|出头|吗)' THEN RETURN NULL; END IF;

  IF k='TIME_OF_DAY' THEN
    -- A daypart or minute component outside the chosen span cannot be
    -- discarded. Otherwise 22:30 -> 2:30 or 晚上十点三十分 -> 晚上十点.
    IF before_value ~ (daypart||'$') OR before_value ~ (numeral||'[点时][[:space:]]*$')
      OR after_value ~ ('^(半|:'||numeral||'|'||quantity_token||'[[:space:]]*分)') THEN RETURN NULL; END IF;
    mm:=regexp_match(v,'^'||daypart||'?[[:space:]]*([0-9]{1,2}):([0-9]{2})$');
    IF mm IS NOT NULL THEN period:=mm[1];hours:=mm[2]::integer;minutes:=mm[3]::integer;
    ELSE
      mm:=regexp_match(v,'^'||daypart||'?[[:space:]]*([零一二三四五六七八九两十0-9]+)点([零一二三四五六七八九两十0-9]+分?|半)?$');
      IF mm IS NULL THEN RETURN NULL; END IF;
      period:=mm[1];hours:=app.goal_v3_integer_word(mm[2]);
      minutes:=CASE WHEN mm[3] IS NULL THEN 0 WHEN mm[3]='半' THEN 30 ELSE app.goal_v3_integer_word(regexp_replace(mm[3],'分$','')) END;
      -- Unlike a bare HH:MM clock reading, a bare 1–12 点 utterance
      -- does not identify its half of the day. 0 or 13–23 is explicit.
      IF period IS NULL AND hours BETWEEN 1 AND 12 THEN RETURN NULL; END IF;
    END IF;
    IF hours IS NULL OR minutes IS NULL OR hours NOT BETWEEN 0 AND 23 OR minutes NOT BETWEEN 0 AND 59 THEN RETURN NULL; END IF;
    IF period IS NULL THEN RETURN to_jsonb(hours*60+minutes); END IF;

    -- A labelled 1–12 clock can have two readings. Resolve only the
    -- uniquely compatible one, rather than adding/subtracting twelve
    -- based on a blanket AM/PM list. Explicit 0 or 13–23 cannot shift.
    -- The broad morning/afternoon labels use the conventional half-day.
    -- Noon, dawn and night have narrower lexical meanings and may cross
    -- a half-day or midnight; these are supported clock interpretations,
    -- not universal schedules or any eligibility rule about life events.
    -- Colloquial 上午/早上/早晨十二点 is ambiguous: keep it as a draft.
    IF hours=12 AND period IN ('上午','早上','早晨') THEN RETURN NULL; END IF;
    SELECT array_agg(candidate ORDER BY candidate) INTO compatible_hours
      FROM unnest(CASE WHEN hours BETWEEN 1 AND 12 THEN ARRAY[hours,(hours+12)%24] ELSE ARRAY[hours] END) AS h(candidate)
      WHERE CASE period
        WHEN '上午' THEN candidate BETWEEN 0 AND 11
        WHEN '早上' THEN candidate BETWEEN 0 AND 11
        WHEN '早晨' THEN candidate BETWEEN 0 AND 11
        WHEN '下午' THEN candidate BETWEEN 12 AND 23
        WHEN '中午' THEN candidate BETWEEN 11 AND 13
        WHEN '凌晨' THEN candidate BETWEEN 0 AND 6
        WHEN '晚上' THEN candidate BETWEEN 17 AND 23 OR candidate BETWEEN 0 AND 4
        ELSE false END;
    IF coalesce(cardinality(compatible_hours),0)<>1 THEN RETURN NULL; END IF;
    RETURN to_jsonb(compatible_hours[1]*60+minutes);
  END IF;

  IF k='EVENT_COUNT' THEN
    count_unit:=measurement->>'countUnit';
    IF before_value ~ '第$' OR after_value ~ ('^(半|'||quantity_token||'[[:space:]]*(次|回|天|日|件|个))') THEN RETURN NULL; END IF;
    u:=CASE
      WHEN count_unit='TIMES' AND right(v,1) IN ('次','回') THEN right(v,1)
      WHEN count_unit='DAYS' AND right(v,1) IN ('天','日') THEN right(v,1)
      WHEN count_unit='ITEMS' AND right(v,1) IN ('件','个') THEN right(v,1)
      ELSE NULL END;
    IF u IS NULL THEN RETURN NULL; END IF;
    n:=app.goal_v3_integer_word(left(v,char_length(v)-char_length(u)));
    RETURN to_jsonb(n);
  END IF;

  IF k IS DISTINCT FROM 'DURATION' OR coalesce(measurement->>'unit','') NOT IN ('MINUTE','SECOND')
    OR (right(v,1) IN ('分','秒','时') AND after_value ~ '^钟') THEN RETURN NULL; END IF;
  -- Detect an omitted adjoining component in the *actual* source.
  IF before_value ~ (numeral||'(个半|个)?[[:space:]]*'||units||'[[:space:]]*(又|和|零)?$')
    OR before_value ~ (numeral||'点[[:space:]]*$')
    OR after_value ~ ('^(半|(?:又|和)?[[:space:]]*'||quantity_token||'(个半|个)?[[:space:]]*'||units||')') THEN RETURN NULL; END IF;

  -- Parse complete, ordered duration components: 小时/分钟/秒. Convert
  -- with exact numeric arithmetic; never round into the stored integer unit.
  WHILE v<>'' LOOP
    mm:=regexp_match(v,'^(([0-9零一二三四五六七八九两十百千万亿,]+(?:\.[0-9]+)?|半)[[:space:]]*(个半|个)?[[:space:]]*(小时|钟头|分钟|秒钟|时|分|秒))');
    IF mm IS NULL THEN RETURN NULL; END IF;
    part:=mm[2];
    IF part='半' THEN quantity:=0.5;
    ELSIF part ~ '^[0-9]{1,10}\.[0-9]{1,9}$' THEN quantity:=part::numeric;
    ELSE n:=app.goal_v3_integer_word(part); IF n IS NULL THEN RETURN NULL; END IF; quantity:=n; END IF;
    multiplier:=CASE mm[4] WHEN '小时' THEN 3600 WHEN '钟头' THEN 3600 WHEN '时' THEN 3600 WHEN '分钟' THEN 60 WHEN '分' THEN 60 ELSE 1 END;
    IF multiplier>=last_multiplier OR (mm[3] IS NOT NULL AND multiplier<>3600) OR (mm[3]='个半' AND trunc(quantity)<>quantity) THEN RETURN NULL; END IF;
    IF mm[3]='个半' THEN quantity:=quantity+0.5; END IF;
    total_seconds:=total_seconds+quantity*multiplier;
    IF total_seconds>2147483647::numeric*60 THEN RETURN NULL; END IF;
    last_multiplier:=multiplier;
    v:=btrim(substr(v,char_length(mm[1])+1));
    IF v='半' THEN
      IF trunc(quantity)<>quantity THEN RETURN NULL; END IF;
      total_seconds:=total_seconds+last_multiplier*0.5;v:='';
    ELSIF left(v,1) IN ('又','和') THEN
      v:=btrim(substr(v,2));IF v='' THEN RETURN NULL; END IF;
    END IF;
  END LOOP;
  output_value:=CASE WHEN measurement->>'unit'='MINUTE' THEN total_seconds/60 ELSE total_seconds END;
  IF output_value<>trunc(output_value) OR output_value>2147483647 THEN RETURN NULL; END IF;
  RETURN to_jsonb(output_value::integer);
END $$;
REVOKE ALL ON FUNCTION app.goal_v3_quote(text,jsonb),app.goal_v3_integer_word(text),app.goal_v3_actual_value(text,jsonb,jsonb) FROM PUBLIC,xiaoshuyin_app;

CREATE FUNCTION app.goal_v3_witness_valid(g public.goals,p_source uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jsonb:=g.clarification->'realityChange'; b jsonb:=r->'baseline'; d jsonb:=r->'definition'; m jsonb:=r->'measurement';
  source_body text; source_at timestamptz; quote text; item record; actual text; clause text;
BEGIN
  IF NOT app.goal_v3_reality_valid(r,true) OR b->'ref'->>'id' IS NULL OR lower(b->'ref'->>'id')<>p_source::text
    OR NOT EXISTS(SELECT FROM jsonb_array_elements(g.baseline_refs) x WHERE x->>'type'='DIALOGUE_MESSAGE' AND lower(x->>'id')=p_source::text)
    OR NOT EXISTS(SELECT FROM jsonb_array_elements(g.dependency_refs) x WHERE x->>'type'='EVIDENCE' AND x->'evidence'->>'type'='DIALOGUE_MESSAGE' AND lower(x->'evidence'->>'id')=p_source::text)
    OR NOT app.lock_own_message_for_use(g.family_id,g.case_id,p_source) THEN RETURN false; END IF;
  IF d->>'who'<>'SELF' AND NOT EXISTS(SELECT FROM public.digital_use_assessment_context t WHERE t.family_id=g.family_id AND t.case_id=g.case_id AND t.target_person_id IS NOT NULL) THEN RETURN false; END IF;
  SELECT m.content,m.recorded_at INTO source_body,source_at FROM public.dialogue_messages m WHERE m.id=p_source
    AND m.case_id=g.case_id AND m.family_id=g.family_id AND m.actor_account_id=public.app_account_id()
    AND m.source_person_id=g.saved_by_person_id AND NOT m.rights_stopped;
  IF source_body IS NULL OR to_char(source_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') IS DISTINCT FROM b->>'recordedAt' THEN RETURN false; END IF;
  clause:=app.goal_v3_quote(source_body,b->'reportClause');
  IF NOT app.goal_actual_required_text(clause) OR clause ~ '[。；;！？!?\n\r]'
    OR app.goal_v3_quote(source_body,b->'windowSpan') IS DISTINCT FROM b->>'reportWindow'
    OR app.goal_v3_quote(source_body,b->'contextSpan') IS DISTINCT FROM d->>'context'
    OR app.goal_v3_quote(source_body,b->'eventSpan') IS DISTINCT FROM d->>'event'
    OR app.goal_v3_actual_value(source_body,b->'valueSpan',m) IS DISTINCT FROM b->'value' THEN RETURN false; END IF;
  FOR item IN SELECT key,value FROM jsonb_each(coalesce(r->'provenance','{}')) LOOP
    IF item.value->>'kind'<>'PRIOR_OWN_SOURCE' THEN CONTINUE; END IF;
    quote:=app.goal_v3_quote(source_body,item.value->'span');
    actual:=CASE item.key WHEN 'context' THEN d->>'context' WHEN 'event' THEN d->>'event' WHEN 'recognizer' THEN d->>'recognizer'
      WHEN 'reportWindow' THEN b->>'reportWindow' WHEN 'observationMethod' THEN g.observation_method WHEN 'observationWindow' THEN g.observation_window
      WHEN 'reviewPoint' THEN g.review_point WHEN 'originalExpectation' THEN g.clarification->>'originalExpectation' WHEN 'parentAction' THEN g.parent_actions->>0 END;
    IF quote IS NULL OR quote IS DISTINCT FROM actual THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION app.goal_v3_witness_valid(public.goals,uuid) FROM PUBLIC,xiaoshuyin_app;

-- Private proof of a real new Goal SAVE; neither a pending marker nor a
-- client's ADOPTED declaration alone creates formal authority.
CREATE TABLE app.goal_observation_save_intents(
  ticket uuid PRIMARY KEY DEFAULT uuidv7(),
  xid xid8 NOT NULL DEFAULT pg_current_xact_id(), pid integer NOT NULL DEFAULT pg_backend_pid(),
  family_id uuid NOT NULL, case_id uuid NOT NULL, case_version integer NOT NULL,
  formulation_id uuid NOT NULL, formulation_version integer NOT NULL,
  predecessor_row uuid, expected_version integer NOT NULL,
  account_id uuid NOT NULL, person_id uuid NOT NULL,
  action text NOT NULL, source_id uuid, origin text, clarification_digest bytea NOT NULL,
  UNIQUE(xid,pid)
);
ALTER TABLE app.goal_observation_save_intents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.goal_observation_save_intents FROM PUBLIC,xiaoshuyin_app;
CREATE FUNCTION app.goal_save_observation_must_settle() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF EXISTS(SELECT FROM app.goal_observation_save_intents i WHERE i.ticket=NEW.ticket AND i.xid=NEW.xid AND i.pid=NEW.pid) THEN
    RAISE EXCEPTION 'GOAL_OBSERVATION_SAVE_UNSETTLED' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION app.goal_save_observation_must_settle() FROM PUBLIC,xiaoshuyin_app;
CREATE CONSTRAINT TRIGGER goal_save_observation_must_settle AFTER INSERT ON app.goal_observation_save_intents
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.goal_save_observation_must_settle();

CREATE FUNCTION app.goal_observation_selected_source(g public.goals,l app.goal_observation_selections) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF l.token IS NULL OR l.xid IS NOT DISTINCT FROM pg_current_xact_id_if_assigned() OR NOT l.current_selection THEN RETURN false; END IF;
  IF l.origin='FIRST' THEN
    RETURN EXISTS(SELECT FROM app.first_goal_baseline_binding(g.case_id,g.problem_formulation_id,g.problem_formulation_version,l.source_id) x
      WHERE x.disposition='BOUND' AND x.source_id=l.source_id);
  END IF;
  RETURN EXISTS(SELECT FROM app.goal_observation_sources s WHERE s.source_id=l.source_id
    AND s.family_id=g.family_id AND s.case_id=g.case_id AND s.formulation_id=g.problem_formulation_id AND s.formulation_version=g.problem_formulation_version
    AND s.account_id=public.app_account_id() AND s.person_id=g.saved_by_person_id AND s.xid IS DISTINCT FROM pg_current_xact_id_if_assigned()
    AND app.lock_own_message_for_use(g.family_id,g.case_id,s.source_id));
END $$;
REVOKE ALL ON FUNCTION app.goal_observation_selected_source(public.goals,app.goal_observation_selections) FROM PUBLIC,xiaoshuyin_app;

CREATE FUNCTION app.prepare_goal_observation_save(p_case uuid,p_case_version integer,p_f uuid,p_fv integer,p_prev uuid,p_pv integer,p_action text,p_token uuid,p_clarification jsonb,p_source uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g public.goals; l app.goal_observation_selections; src uuid; src_origin text; t uuid;
  actor uuid:=public.app_person_id(); fam uuid:=public.app_family_id(); acct uuid:=public.app_account_id();
BEGIN
  IF session_user<>'xiaoshuyin_app' OR public.app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT'
    OR p_clarification->>'statementVersion' IS DISTINCT FROM 'PERSONAL_GOAL_V3' OR coalesce(p_action,'') NOT IN ('FIRST_ADOPT','ADOPT_PENDING','CARRY_PENDING','CARRY_ADOPTED','DISCARD_PENDING')
    OR NOT EXISTS(SELECT FROM public.cases c WHERE c.id=p_case AND c.family_id=fam AND c.version=p_case_version AND c.status='OPEN' AND c.is_primary AND c.phase='GOALS')
    THEN RAISE EXCEPTION 'GOAL_OBSERVATION_SAVE_SCOPE_INVALID' USING ERRCODE='23514'; END IF;
  IF p_prev IS NOT NULL THEN
    g:=app.goal_observation_scope(p_case,p_prev,p_pv,false);
    IF g.id IS NULL OR g.problem_formulation_id IS DISTINCT FROM p_f OR g.problem_formulation_version IS DISTINCT FROM p_fv
      THEN RAISE EXCEPTION 'GOAL_OBSERVATION_SAVE_SCOPE_INVALID' USING ERRCODE='23514'; END IF;
  ELSIF EXISTS(SELECT FROM public.goals a WHERE a.case_id=p_case AND a.lifecycle_status='ACTIVE') OR p_action<>'FIRST_ADOPT'
    THEN RAISE EXCEPTION 'GOAL_OBSERVATION_SAVE_SCOPE_INVALID' USING ERRCODE='23514'; END IF;

  IF p_action='FIRST_ADOPT' THEN
    -- 120 is author- and F-bound; do not convert an ordinary source into a
    -- first observation. On a successor the original had to belong to that draft.
    IF p_token IS NOT NULL OR p_source IS NULL OR p_clarification->>'adoption' IS DISTINCT FROM 'ADOPTED'
      OR (g.id IS NOT NULL AND (NOT EXISTS(SELECT FROM jsonb_array_elements(g.baseline_refs) r WHERE r->>'type'='DIALOGUE_MESSAGE' AND lower(r->>'id')=p_source::text)
          OR g.clarification=p_clarification))
      OR NOT EXISTS(SELECT FROM app.first_goal_baseline_binding(p_case,p_f,p_fv,p_source) x WHERE x.disposition='BOUND' AND x.source_id=p_source)
      THEN RAISE EXCEPTION 'GOAL_OBSERVATION_FIRST_SOURCE_INVALID' USING ERRCODE='23514'; END IF;
    PERFORM 1 FROM public.accounts a JOIN public.persons p ON p.account_id=a.id WHERE a.id=acct AND p.id=actor AND a.status='ACTIVE' FOR SHARE OF a,p NOWAIT;
    IF NOT FOUND OR (SELECT count(*) FROM public.families h JOIN public.family_members own ON own.family_id=h.id AND own.person_id=actor WHERE h.created_by_person_id=actor)<>1
      OR NOT app.goal_observation_dependency_scope(p_case,p_f,p_fv,NULL) THEN RAISE EXCEPTION 'GOAL_OBSERVATION_SAVE_SCOPE_INVALID' USING ERRCODE='23514'; END IF;
    src:=p_source;src_origin:='FIRST';
  ELSE
    SELECT * INTO l FROM app.goal_observation_selections s WHERE s.goal_row_id=g.id AND s.token=p_token AND s.current_selection
      AND s.kind=CASE WHEN p_action='CARRY_ADOPTED' THEN 'ADOPTED' ELSE 'PENDING' END;
    IF l.token IS NULL OR NOT app.goal_observation_selected_source(g,l) THEN RAISE EXCEPTION 'GOAL_OBSERVATION_SELECTION_INVALID' USING ERRCODE='23514'; END IF;
    src:=l.source_id;src_origin:=l.origin;
    IF p_action IN ('ADOPT_PENDING','CARRY_ADOPTED') THEN
      IF p_clarification->>'adoption' IS DISTINCT FROM 'ADOPTED' OR p_source IS DISTINCT FROM src
        THEN RAISE EXCEPTION 'GOAL_OBSERVATION_ADOPTION_INVALID' USING ERRCODE='23514'; END IF;
      IF p_action='CARRY_ADOPTED' AND ROW(p_clarification->'realityChange'->'definition',p_clarification->'realityChange'->'measurement',p_clarification->'realityChange'->'baseline')
        IS DISTINCT FROM ROW(g.clarification->'realityChange'->'definition',g.clarification->'realityChange'->'measurement',g.clarification->'realityChange'->'baseline')
        THEN RAISE EXCEPTION 'GOAL_OBSERVATION_ADOPTION_INVALID' USING ERRCODE='23514'; END IF;
    ELSIF p_action='CARRY_PENDING' AND p_clarification->>'adoption' IS DISTINCT FROM 'DRAFT' THEN
      RAISE EXCEPTION 'GOAL_OBSERVATION_ADOPTION_INVALID' USING ERRCODE='23514';
    ELSIF p_action='DISCARD_PENDING' AND p_clarification->>'adoption'='ADOPTED' THEN
      SELECT * INTO l FROM app.goal_observation_selections s WHERE s.goal_row_id=g.id AND s.current_selection AND s.kind='ADOPTED';
      IF l.token IS NULL OR p_source IS DISTINCT FROM l.source_id OR p_clarification IS DISTINCT FROM g.clarification OR NOT app.goal_observation_selected_source(g,l)
        THEN RAISE EXCEPTION 'GOAL_OBSERVATION_ADOPTION_INVALID' USING ERRCODE='23514'; END IF;
      src:=l.source_id;src_origin:=l.origin;
    END IF;
  END IF;
  INSERT INTO app.goal_observation_save_intents(family_id,case_id,case_version,formulation_id,formulation_version,predecessor_row,expected_version,account_id,person_id,action,source_id,origin,clarification_digest)
    VALUES(fam,p_case,p_case_version,p_f,p_fv,g.id,coalesce(g.version,0)+1,acct,actor,p_action,src,src_origin,sha256(convert_to(p_clarification::text,'UTF8'))) RETURNING ticket INTO t;
  RETURN t;
END $$;
REVOKE ALL ON FUNCTION app.prepare_goal_observation_save(uuid,integer,uuid,integer,uuid,integer,text,uuid,jsonb,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.prepare_goal_observation_save(uuid,integer,uuid,integer,uuid,integer,text,uuid,jsonb,uuid) TO xiaoshuyin_app;

CREATE FUNCTION app.finish_goal_observation_save(p_ticket uuid,p_goal uuid,p_gv integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE i app.goal_observation_save_intents; g public.goals; p public.goals; intent_cmd bigint; goal_cmd bigint; audit_cmd bigint; n integer;
BEGIN
  SELECT z.* INTO i FROM app.goal_observation_save_intents z WHERE z.ticket=p_ticket AND z.xid=pg_current_xact_id() AND z.pid=pg_backend_pid();
  SELECT z.cmin::text::bigint INTO intent_cmd FROM app.goal_observation_save_intents z WHERE z.ticket=i.ticket AND z.xmin=pg_current_xact_id()::xid;
  IF i.ticket IS NULL OR intent_cmd IS NULL OR i.account_id IS DISTINCT FROM public.app_account_id() OR i.person_id IS DISTINCT FROM public.app_person_id()
    THEN RAISE EXCEPTION 'GOAL_OBSERVATION_SAVE_INVALID' USING ERRCODE='23514'; END IF;
  g:=app.goal_observation_scope(i.case_id,p_goal,p_gv);
  SELECT x.cmin::text::bigint INTO goal_cmd FROM public.goals x WHERE x.id=g.id AND x.xmin=pg_current_xact_id()::xid;
  IF g.id IS NULL OR goal_cmd IS NULL OR goal_cmd<=intent_cmd OR g.version IS DISTINCT FROM i.expected_version OR g.problem_formulation_id IS DISTINCT FROM i.formulation_id
    OR g.problem_formulation_version IS DISTINCT FROM i.formulation_version OR sha256(convert_to(g.clarification::text,'UTF8')) IS DISTINCT FROM i.clarification_digest
    OR NOT EXISTS(SELECT FROM public.cases c WHERE c.id=i.case_id AND c.version=i.case_version+1)
    THEN RAISE EXCEPTION 'GOAL_OBSERVATION_SAVE_INVALID' USING ERRCODE='23514'; END IF;
  IF i.predecessor_row IS NOT NULL THEN
    SELECT * INTO p FROM public.goals x WHERE x.id=i.predecessor_row AND x.goal_id=g.goal_id AND x.version=g.version-1
      AND x.case_id=g.case_id AND x.family_id=g.family_id AND x.saved_by_person_id=g.saved_by_person_id AND x.lifecycle_status='SUPERSEDED' AND x.confirmation_state='UNCONFIRMED';
    IF p.id IS NULL OR g.supersedes_version IS DISTINCT FROM p.version THEN RAISE EXCEPTION 'GOAL_OBSERVATION_SAVE_INVALID' USING ERRCODE='23514'; END IF;
  ELSIF g.version<>1 THEN RAISE EXCEPTION 'GOAL_OBSERVATION_SAVE_INVALID' USING ERRCODE='23514'; END IF;
  SELECT count(*) INTO n FROM public.business_audit_events a WHERE a.family_id=g.family_id AND a.event_type='GOAL_SAVED'
    AND a.resource_type='GOAL' AND a.resource_id=g.goal_id AND a.metadata->>'goalVersion'=g.version::text;
  SELECT a.cmin::text::bigint INTO audit_cmd FROM public.business_audit_events a WHERE a.family_id=g.family_id AND a.actor_account_id=i.account_id AND a.event_type='GOAL_SAVED'
    AND a.resource_type='GOAL' AND a.resource_id=g.goal_id AND a.xmin=pg_current_xact_id()::xid AND a.metadata=
      jsonb_build_object('goalVersion',g.version,'caseId',g.case_id,'caseVersion',i.case_version+1,'problemFormulationId',g.problem_formulation_id,'problemFormulationVersion',g.problem_formulation_version);
  IF n<>1 OR audit_cmd IS NULL OR audit_cmd<=goal_cmd THEN RAISE EXCEPTION 'GOAL_OBSERVATION_SAVE_AUDIT_INVALID' USING ERRCODE='23514'; END IF;

  IF g.clarification->>'adoption'='ADOPTED' THEN
    IF NOT app.goal_clarification_valid(g.clarification,g.protective_conditions,true,true,g.target_description)
      OR NOT app.goal_actual_required_text(g.observation_method) OR NOT app.goal_actual_required_text(g.observation_window) OR NOT app.goal_actual_required_text(g.review_point)
      OR EXISTS(SELECT FROM jsonb_array_elements(g.protective_conditions) q WHERE NOT app.goal_actual_required_text(q#>>'{}'))
      OR jsonb_array_length(g.parent_actions)=0 OR EXISTS(SELECT FROM jsonb_array_elements(g.parent_actions) a WHERE NOT app.goal_actual_required_text(a#>>'{}'))
      OR NOT app.goal_v3_witness_valid(g,i.source_id) THEN RAISE EXCEPTION 'GOAL_OBSERVATION_ADOPTION_INVALID' USING ERRCODE='23514'; END IF;
    INSERT INTO app.goal_observation_selections(goal_row_id,source_id,kind,origin) VALUES(g.id,i.source_id,'ADOPTED',i.origin);
  ELSIF i.action='CARRY_PENDING' THEN
    IF NOT app.lock_own_message_for_use(g.family_id,g.case_id,i.source_id) THEN RAISE EXCEPTION 'GOAL_OBSERVATION_SELECTION_INVALID' USING ERRCODE='23514'; END IF;
    INSERT INTO app.goal_observation_selections(goal_row_id,source_id,kind,origin) VALUES(g.id,i.source_id,'PENDING',i.origin);
  END IF;
  DELETE FROM app.goal_observation_save_intents WHERE ticket=i.ticket;
END $$;
REVOKE ALL ON FUNCTION app.finish_goal_observation_save(uuid,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.finish_goal_observation_save(uuid,uuid,integer) TO xiaoshuyin_app;

-- The only proof inheritance is the real responsibility-only immediate
-- successor. Ordinary same-content SAVE never gets this exception.
CREATE FUNCTION app.goal_observation_adopted(g public.goals)
RETURNS TABLE(source_id uuid,selection_token uuid,adopted_goal_version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE l app.goal_observation_selections; p public.goals; r jsonb; ref jsonb; affected integer:=0;
BEGIN
  SELECT * INTO l FROM app.goal_observation_selections s WHERE s.goal_row_id=g.id AND s.current_selection AND s.kind='ADOPTED';
  IF l.token IS NOT NULL THEN
    IF app.goal_observation_selected_source(g,l) AND app.goal_v3_witness_valid(g,l.source_id) THEN RETURN QUERY SELECT l.source_id,l.token,NULL::integer; END IF;
    RETURN;
  END IF;
  IF g.version<=1 OR g.supersedes_version IS DISTINCT FROM g.version-1 THEN RETURN; END IF;
  SELECT * INTO p FROM public.goals x WHERE x.goal_id=g.goal_id AND x.version=g.version-1 AND x.family_id=g.family_id AND x.case_id=g.case_id
    AND x.saved_by_person_id=g.saved_by_person_id AND x.lifecycle_status='SUPERSEDED' AND x.confirmation_state='UNCONFIRMED';
  IF p.id IS NULL OR ROW(g.problem_formulation_id,g.problem_formulation_version,g.baseline_refs,g.target_description,g.observation_method,g.observation_window,g.protective_conditions,g.parent_actions,g.review_point,g.clarification)
    IS DISTINCT FROM ROW(p.problem_formulation_id,p.problem_formulation_version,p.baseline_refs,p.target_description,p.observation_method,p.observation_window,p.protective_conditions,p.parent_actions,p.review_point,p.clarification)
    OR NOT EXISTS(SELECT FROM public.business_audit_events a WHERE a.resource_id=g.goal_id AND a.resource_type='GOAL' AND a.event_type='GOAL_SAVED' AND a.family_id=g.family_id
      AND a.actor_account_id=public.app_account_id() AND a.metadata->>'goalVersion'=g.version::text AND a.metadata->>'caseId'=g.case_id::text) THEN RETURN; END IF;
  FOR r IN SELECT value FROM jsonb_array_elements(g.participant_responsibilities) LOOP
    IF lower(r->>'personId')=g.saved_by_person_id::text THEN CONTINUE; END IF;
    affected:=affected+1;
    FOR ref IN SELECT value FROM jsonb_array_elements(r->'evidenceRefs') LOOP
      IF ref->>'type'<>'ASSERTION' OR NOT app.goal_self_responsibility_valid_at(g.id,(ref->>'id')::uuid,(r->>'personId')::uuid,r->>'responsibility',clock_timestamp(),true) THEN RETURN; END IF;
    END LOOP;
  END LOOP;
  IF affected=0 OR NOT app.validate_goal_self_responsibility_delta_at(g.id,clock_timestamp(),true) THEN RETURN; END IF;
  SELECT * INTO l FROM app.goal_observation_selections s WHERE s.goal_row_id=p.id AND s.current_selection AND s.kind='ADOPTED';
  IF app.goal_observation_selected_source(g,l) AND app.goal_v3_witness_valid(g,l.source_id) THEN RETURN QUERY SELECT l.source_id,NULL::uuid,p.version; END IF;
END $$;
REVOKE ALL ON FUNCTION app.goal_observation_adopted(public.goals) FROM PUBLIC,xiaoshuyin_app;

CREATE OR REPLACE FUNCTION app.current_goal_observation(p_case uuid,p_goal uuid,p_gv integer,p_kind text)
RETURNS TABLE(source_id uuid,recorded_at timestamptz,selection_token uuid,adopted_goal_version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g public.goals; l app.goal_observation_selections; proof record;
BEGIN
  g:=app.goal_observation_scope(p_case,p_goal,p_gv);
  IF g.id IS NULL OR p_kind IS NULL OR p_kind NOT IN ('PENDING','ADOPTED') THEN RETURN; END IF;
  IF p_kind='ADOPTED' THEN
    SELECT * INTO proof FROM app.goal_observation_adopted(g);
    IF proof.source_id IS NULL THEN RETURN; END IF;
    RETURN QUERY SELECT d.id,d.recorded_at,proof.selection_token,proof.adopted_goal_version FROM public.dialogue_messages d
      WHERE d.id=proof.source_id AND d.family_id=g.family_id AND d.case_id=g.case_id;
  ELSE
    SELECT * INTO l FROM app.goal_observation_selections s WHERE s.goal_row_id=g.id AND s.current_selection AND s.kind='PENDING';
    IF NOT app.goal_observation_selected_source(g,l) THEN RETURN; END IF;
    RETURN QUERY SELECT d.id,d.recorded_at,l.token,NULL::integer FROM public.dialogue_messages d WHERE d.id=l.source_id AND d.family_id=g.family_id AND d.case_id=g.case_id;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION app.confirm_goal_transition(
  p_case_id uuid,
  p_expected_case_version integer,
  p_goal_id uuid,
  p_goal_version integer,
  p_actor_person_id uuid
) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET row_security = on
AS $function$
DECLARE
  v_family_id uuid;
  v_case_created_by_person_id uuid;
  v_goal_family_id uuid;
  v_goal_row_id uuid;
  v_problem_formulation_id uuid;
  v_problem_formulation_version integer;
  v_goal_dependencies jsonb;
  v_formulation_dependencies jsonb;
  v_package_binding text;
  v_baseline_refs jsonb;
  v_protective_conditions jsonb;
  v_parent_actions jsonb;
  v_participant_responsibilities jsonb;
  v_dependency jsonb;
  v_ref jsonb;
  v_responsibility jsonb;
  v_ref_type text;
  v_ref_id uuid;
  v_responsibility_person_id uuid;
  v_person_id uuid;
  v_consent_id uuid;
  v_consent_version integer;
  v_age_band age_band;
  v_guardian_person_id uuid;
  v_guardian_consent_record_id uuid;
  v_consent_bound_person_id uuid;
  v_consent_notice_hash text;
  v_consent_guardian_person_id uuid;
  v_case_version integer;
  v_confirmed_goal_id uuid;
  -- Keep this synchronized with @xiaoshuyin/compliance getCurrentNoticeHash().
  v_current_notice_hash constant text :=
    '2f8bf14402d5a32ba9e399477567fe763a859a64af416fa68c7784485e2246bf';
BEGIN
  -- The privileged primitive must bind the Family Person to the authenticated
  -- Account. app.set_family_context() alone is only an RLS scope setter and may
  -- not be promoted into application authorization.
  IF app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT'
     OR app_family_id() IS NULL
     OR app_account_id() IS NULL
     OR app_person_id() IS NULL
     OR p_actor_person_id IS DISTINCT FROM app_person_id()
     OR NOT EXISTS (
       SELECT 1 FROM persons p
        WHERE p.id=app_person_id()
          AND p.account_id=app_account_id()
     )
  THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTEXT_INVALID' USING ERRCODE='23514';
  END IF;

  PERFORM 1 FROM families f WHERE f.id=app_family_id()
    AND f.created_by_person_id=app_person_id()
    AND EXISTS (SELECT 1 FROM family_members m WHERE m.family_id=f.id AND m.person_id=app_person_id())
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_AUTHORITY_INVALID' USING ERRCODE='23514';
  END IF;

  SELECT c.family_id,c.created_by_person_id
    INTO v_family_id,v_case_created_by_person_id
    FROM cases c
   WHERE c.id=p_case_id
     AND c.family_id=app_family_id()
     AND c.status='OPEN'
     AND c.phase='GOALS'
     AND c.is_primary IS TRUE
     AND c.version=p_expected_case_version
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CASE_INVALID' USING ERRCODE='23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM families f
     WHERE f.id=v_family_id AND f.created_by_person_id=app_person_id()
  ) OR NOT EXISTS (
    SELECT 1 FROM family_members fm
     WHERE fm.family_id=v_family_id AND fm.person_id=app_person_id()
  ) THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_AUTHORITY_INVALID' USING ERRCODE='23514';
  END IF;

  SELECT g.id,g.family_id,g.problem_formulation_id,
         g.problem_formulation_version,g.dependency_refs,
         g.baseline_refs,g.protective_conditions,g.parent_actions,
         g.participant_responsibilities
    INTO v_goal_row_id,v_goal_family_id,v_problem_formulation_id,
         v_problem_formulation_version,v_goal_dependencies,
         v_baseline_refs,v_protective_conditions,v_parent_actions,
         v_participant_responsibilities
    FROM goals g
   WHERE g.case_id=p_case_id
     AND g.goal_id=p_goal_id
     AND g.version=p_goal_version
     AND g.lifecycle_status='ACTIVE'
     AND g.confirmation_state='UNCONFIRMED'
     AND g.review_state='CURRENT';
  IF NOT FOUND OR v_goal_family_id IS DISTINCT FROM v_family_id THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_GOAL_INVALID' USING ERRCODE='23514';
  END IF;

  SELECT pf.dependency_refs INTO v_formulation_dependencies
    FROM problem_formulations pf
   WHERE pf.id=v_problem_formulation_id
     AND pf.case_id=p_case_id
     AND pf.family_id=v_family_id
     AND pf.version=v_problem_formulation_version
     AND pf.status='CONFIRMED'
     AND pf.review_state='CURRENT'
     AND NOT EXISTS (
       SELECT 1 FROM problem_formulations newer
        WHERE newer.case_id=p_case_id
          AND newer.status<>'SUPERSEDED'
          AND newer.version>v_problem_formulation_version
     )
   FOR UPDATE OF pf;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_FORMULATION_INVALID' USING ERRCODE='23514';
  END IF;

  -- Goal basis columns are immutable. Recheck its mutable authority after
  -- taking the Formulation lock and before reading any dependent evidence.
  PERFORM 1 FROM goals g WHERE g.id=v_goal_row_id AND g.family_id=v_family_id AND g.case_id=p_case_id
    AND g.lifecycle_status='ACTIVE' AND g.confirmation_state='UNCONFIRMED' AND g.review_state='CURRENT'
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_GOAL_INVALID' USING ERRCODE='23514';
  END IF;

  -- Finding #1 (Digital Use core): the only authorized PACKAGE dependency is
  -- the Case's active Scene package binding. Resolve it from the single A1001
  -- package anchor, which is also the A2010 gate's binding source below.
  SELECT a1001.scene_package_version
    INTO v_package_binding
    FROM scene_node_states a1001
   WHERE a1001.case_id=p_case_id
     AND a1001.node_code='A1001';

  -- Already holding this exact Goal version FOR UPDATE; never confirm legacy/unresolved declarations.
  IF NOT EXISTS (SELECT 1 FROM public.goals g WHERE g.id=v_goal_row_id
    AND app.goal_clarification_valid(g.clarification,g.protective_conditions,true,v_package_binding IS NOT NULL,g.target_description)
    AND app.goal_actual_required_text(g.observation_method) AND app.goal_actual_required_text(g.observation_window)
    AND app.goal_actual_required_text(g.review_point)) THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
  END IF;

  -- Mirror the persisted Goal contract checks that formal confirmGoal() runs
  -- before it may use a stored Goal as an execution basis.
  IF jsonb_typeof(v_baseline_refs)<>'array'
     OR jsonb_array_length(v_baseline_refs)=0
     OR jsonb_typeof(v_protective_conditions)<>'array'
     OR jsonb_array_length(v_protective_conditions)=0
     OR jsonb_typeof(v_parent_actions)<>'array'
     OR jsonb_array_length(v_parent_actions)=0
     OR jsonb_typeof(v_participant_responsibilities)<>'array'
     OR jsonb_typeof(v_goal_dependencies)<>'array'
     OR jsonb_array_length(v_goal_dependencies)=0
  THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
  END IF;

  FOR v_ref IN SELECT value FROM jsonb_array_elements(v_baseline_refs)
  LOOP
    IF jsonb_typeof(v_ref)<>'object'
       OR COALESCE(v_ref->>'type','') NOT IN ('DIALOGUE_MESSAGE','ASSERTION','OBSERVATION')
       OR COALESCE(v_ref->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
    END IF;
  END LOOP;

  FOR v_ref IN SELECT value FROM jsonb_array_elements(v_protective_conditions)
  LOOP
    IF jsonb_typeof(v_ref)<>'string' OR NOT app.goal_actual_required_text(v_ref #>> '{}') THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
    END IF;
  END LOOP;

  FOR v_ref IN SELECT value FROM jsonb_array_elements(v_parent_actions)
  LOOP
    IF jsonb_typeof(v_ref)<>'string' OR NOT app.goal_actual_required_text(v_ref #>> '{}') THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
    END IF;
  END LOOP;

  FOR v_dependency IN SELECT value FROM jsonb_array_elements(v_goal_dependencies)
  LOOP
    IF jsonb_typeof(v_dependency)<>'object'
       OR COALESCE(v_dependency->>'type','') NOT IN ('EVIDENCE','CONSENT','PACKAGE')
    THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_DEPENDENCY_UNSUPPORTED' USING ERRCODE='23514';
    END IF;

    -- PACKAGE is a bounded package-binding dependency, not Evidence. It is
    -- accepted only for the canonical Digital Use key and only at the Case's
    -- active binding version; unsupported keys, versions, or a missing active
    -- binding fail closed.
    IF v_dependency->>'type'='PACKAGE' THEN
      IF jsonb_typeof(v_dependency->'key')<>'string'
         OR btrim(COALESCE(v_dependency->>'key',''))=''
         OR jsonb_typeof(v_dependency->'version')<>'string'
         OR btrim(COALESCE(v_dependency->>'version',''))=''
         OR v_dependency->>'key'<>'DIGITAL_USE'
         OR v_package_binding IS NULL
         OR v_dependency->>'version' IS DISTINCT FROM v_package_binding
      THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_DEPENDENCY_UNSUPPORTED' USING ERRCODE='23514';
      END IF;
      CONTINUE;
    END IF;

    IF v_dependency->>'type'='EVIDENCE' THEN
      v_ref:=v_dependency->'evidence';
      IF v_ref IS NULL
         OR jsonb_typeof(v_ref)<>'object'
         OR COALESCE(v_ref->>'type','') NOT IN ('DIALOGUE_MESSAGE','ASSERTION','OBSERVATION')
         OR COALESCE(v_ref->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
      END IF;
    ELSE
      IF COALESCE(v_dependency->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
      END IF;
      IF v_dependency ? 'version' THEN
        IF jsonb_typeof(v_dependency->'version')<>'number'
           OR (v_dependency->>'version')::numeric<>trunc((v_dependency->>'version')::numeric)
           OR (v_dependency->>'version')::numeric<1
           OR (v_dependency->>'version')::numeric>2147483647
        THEN
          RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
        END IF;
      END IF;
    END IF;
  END LOOP;

  IF jsonb_typeof(v_formulation_dependencies)<>'array' THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_FORMULATION_DEPENDENCY_UNSUPPORTED' USING ERRCODE='23514';
  END IF;

  -- Match the application canonicalDependencyKey/isDependencySubset semantics
  -- exactly. In particular, a versionless CONSENT dependency is NOT covered by
  -- the same Consent id with an added version (and vice versa).
  FOR v_dependency IN SELECT value FROM jsonb_array_elements(v_formulation_dependencies)
  LOOP
    IF jsonb_typeof(v_dependency)<>'object'
       OR COALESCE(v_dependency->>'type','') NOT IN ('EVIDENCE','CONSENT','PACKAGE')
    THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_FORMULATION_DEPENDENCY_UNSUPPORTED' USING ERRCODE='23514';
    END IF;

    -- PACKAGE coverage is exact on key and version, matching the application
    -- canonicalDependencyKey() projection PACKAGE:<key>:<version>.
    IF v_dependency->>'type'='PACKAGE' THEN
      IF jsonb_typeof(v_dependency->'key')<>'string'
         OR btrim(COALESCE(v_dependency->>'key',''))=''
         OR jsonb_typeof(v_dependency->'version')<>'string'
         OR btrim(COALESCE(v_dependency->>'version',''))=''
      THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_FORMULATION_DEPENDENCY_UNSUPPORTED' USING ERRCODE='23514';
      END IF;

      IF NOT EXISTS (
        SELECT 1
          FROM jsonb_array_elements(v_goal_dependencies) goal_dependency(value)
         WHERE goal_dependency.value->>'type'='PACKAGE'
           AND goal_dependency.value->>'key'=v_dependency->>'key'
           AND goal_dependency.value->>'version'=v_dependency->>'version'
      ) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_DEPENDENCY_COVERAGE_INVALID' USING ERRCODE='23514';
      END IF;
      CONTINUE;
    END IF;

    IF v_dependency->>'type'='EVIDENCE' THEN
      v_ref:=v_dependency->'evidence';
      IF v_ref IS NULL
         OR jsonb_typeof(v_ref)<>'object'
         OR COALESCE(v_ref->>'type','') NOT IN ('DIALOGUE_MESSAGE','ASSERTION','OBSERVATION')
         OR COALESCE(v_ref->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_FORMULATION_DEPENDENCY_UNSUPPORTED' USING ERRCODE='23514';
      END IF;

      IF NOT EXISTS (
        SELECT 1
          FROM jsonb_array_elements(v_goal_dependencies) goal_dependency(value)
         WHERE goal_dependency.value->>'type'='EVIDENCE'
           AND goal_dependency.value->'evidence'->>'type'=v_ref->>'type'
           AND (goal_dependency.value->'evidence'->>'id')::uuid=(v_ref->>'id')::uuid
      ) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_DEPENDENCY_COVERAGE_INVALID' USING ERRCODE='23514';
      END IF;
    ELSE
      IF COALESCE(v_dependency->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_FORMULATION_DEPENDENCY_UNSUPPORTED' USING ERRCODE='23514';
      END IF;
      IF v_dependency ? 'version' THEN
        IF jsonb_typeof(v_dependency->'version')<>'number'
           OR (v_dependency->>'version')::numeric<>trunc((v_dependency->>'version')::numeric)
           OR (v_dependency->>'version')::numeric<1
           OR (v_dependency->>'version')::numeric>2147483647
        THEN
          RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_FORMULATION_DEPENDENCY_UNSUPPORTED' USING ERRCODE='23514';
        END IF;
      END IF;

      IF NOT EXISTS (
        SELECT 1
          FROM jsonb_array_elements(v_goal_dependencies) goal_dependency(value)
         WHERE goal_dependency.value->>'type'='CONSENT'
           AND (goal_dependency.value->>'id')::uuid=(v_dependency->>'id')::uuid
           AND (
             (
               NOT (v_dependency ? 'version')
               AND NOT (goal_dependency.value ? 'version')
             )
             OR
             (
               v_dependency ? 'version'
               AND goal_dependency.value ? 'version'
               AND (goal_dependency.value->>'version')::integer=
                   (v_dependency->>'version')::integer
             )
           )
      ) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_DEPENDENCY_COVERAGE_INVALID' USING ERRCODE='23514';
      END IF;
    END IF;
  END LOOP;

  FOR v_responsibility IN
    SELECT value FROM jsonb_array_elements(v_participant_responsibilities)
  LOOP
    IF jsonb_typeof(v_responsibility)<>'object'
       OR COALESCE(v_responsibility->>'personId','') !~*
          '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       OR btrim(COALESCE(v_responsibility->>'responsibility',''))=''
       OR jsonb_typeof(v_responsibility->'evidenceRefs')<>'array'
       OR jsonb_array_length(v_responsibility->'evidenceRefs')=0
    THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
    END IF;

    FOR v_ref IN
      SELECT value FROM jsonb_array_elements(v_responsibility->'evidenceRefs')
    LOOP
      IF jsonb_typeof(v_ref)<>'object'
         OR COALESCE(v_ref->>'type','') NOT IN ('DIALOGUE_MESSAGE','ASSERTION','OBSERVATION')
         OR COALESCE(v_ref->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
      END IF;
    END LOOP;
  END LOOP;

  -- Preserve the existing A2010 gate before the deeper revalidation work.
  IF NOT EXISTS (
    SELECT 1
      FROM scene_node_states a2010
      JOIN scene_node_states binding
        ON binding.case_id=a2010.case_id
       AND binding.family_id=a2010.family_id
       AND binding.node_code='A1001'
       AND binding.scene_package_version=a2010.scene_package_version
     WHERE a2010.case_id=p_case_id
       AND a2010.family_id=v_family_id
       AND a2010.node_code='A2010'
       AND a2010.status='COMPLETED'
  ) THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_A2010_REQUIRED' USING ERRCODE='23514';
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_participant_responsibilities) r
    WHERE lower(r->>'personId')<>app_person_id()::text
  ) AND NOT app.validate_goal_self_responsibility_delta(v_goal_row_id) THEN
    RAISE EXCEPTION 'GOAL_RESPONSIBILITY_BASIS_CHANGED' USING ERRCODE='23514';
  END IF;

  -- Revalidate every stored Goal Evidence dependency against current truth.
  FOR v_dependency IN SELECT value FROM jsonb_array_elements(v_goal_dependencies)
  LOOP
    IF v_dependency->>'type'<>'EVIDENCE' THEN CONTINUE; END IF;
    v_ref:=v_dependency->'evidence';
    v_ref_type:=v_ref->>'type';
    v_ref_id:=(v_ref->>'id')::uuid;

    IF v_ref_type='ASSERTION' AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_participant_responsibilities) r
      WHERE lower(r->>'personId')<>app_person_id()::text
        AND r->'evidenceRefs' @> jsonb_build_array(v_ref)
        AND app.goal_self_responsibility_valid(v_goal_row_id,v_ref_id,
          (r->>'personId')::uuid,r->>'responsibility')
    ) THEN CONTINUE; END IF;

    IF v_ref_type='DIALOGUE_MESSAGE' THEN
      IF NOT EXISTS (
        SELECT 1 FROM dialogue_messages d
         WHERE d.id=v_ref_id AND d.case_id=p_case_id
      ) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_EVIDENCE_INVALID' USING ERRCODE='23514';
      END IF;
    ELSIF v_ref_type='ASSERTION' THEN
      IF NOT EXISTS (
        SELECT 1 FROM assertions a
         WHERE a.id=v_ref_id
           AND a.case_id=p_case_id
           AND (a.valid_from IS NULL OR a.valid_from<=now())
           AND (a.valid_until IS NULL OR a.valid_until>now())
           AND NOT EXISTS (
             SELECT 1 FROM assertions successor
              WHERE successor.supersedes_id=a.id
           )
      ) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_EVIDENCE_INVALID' USING ERRCODE='23514';
      END IF;
    ELSE
      IF NOT EXISTS (
        SELECT 1 FROM observations o
         WHERE o.id=v_ref_id
           AND o.case_id=p_case_id
           AND (o.valid_from IS NULL OR o.valid_from<=now())
           AND (o.valid_until IS NULL OR o.valid_until>now())
           AND NOT EXISTS (
             SELECT 1 FROM observations successor
              WHERE successor.supersedes_id=o.id
           )
      ) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_EVIDENCE_INVALID' USING ERRCODE='23514';
      END IF;
    END IF;
  END LOOP;

  -- Baseline and participant-responsibility Evidence are also authoritative
  -- inputs to formal confirmGoal(), even when not duplicated in dependency_refs.
  FOR v_ref IN
    SELECT value FROM jsonb_array_elements(v_baseline_refs)
    UNION ALL
    SELECT evidence_ref
      FROM jsonb_array_elements(v_participant_responsibilities) responsibility,
           LATERAL jsonb_array_elements(responsibility->'evidenceRefs') evidence_ref
     WHERE NOT (evidence_ref->>'type'='ASSERTION'
       AND lower(responsibility->>'personId')<>app_person_id()::text
       AND app.goal_self_responsibility_valid(v_goal_row_id,(evidence_ref->>'id')::uuid,
         (responsibility->>'personId')::uuid,responsibility->>'responsibility'))
  LOOP
    v_ref_type:=v_ref->>'type';
    v_ref_id:=(v_ref->>'id')::uuid;

    IF v_ref_type='DIALOGUE_MESSAGE' THEN
      IF NOT EXISTS (
        SELECT 1 FROM dialogue_messages d
         WHERE d.id=v_ref_id AND d.case_id=p_case_id
      ) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_EVIDENCE_INVALID' USING ERRCODE='23514';
      END IF;
    ELSIF v_ref_type='ASSERTION' THEN
      IF NOT EXISTS (
        SELECT 1 FROM assertions a
         WHERE a.id=v_ref_id
           AND a.case_id=p_case_id
           AND (a.valid_from IS NULL OR a.valid_from<=now())
           AND (a.valid_until IS NULL OR a.valid_until>now())
           AND NOT EXISTS (
             SELECT 1 FROM assertions successor
              WHERE successor.supersedes_id=a.id
           )
      ) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_EVIDENCE_INVALID' USING ERRCODE='23514';
      END IF;
    ELSE
      IF NOT EXISTS (
        SELECT 1 FROM observations o
         WHERE o.id=v_ref_id
           AND o.case_id=p_case_id
           AND (o.valid_from IS NULL OR o.valid_from<=now())
           AND (o.valid_until IS NULL OR o.valid_until>now())
           AND NOT EXISTS (
             SELECT 1 FROM observations successor
              WHERE successor.supersedes_id=o.id
           )
      ) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_EVIDENCE_INVALID' USING ERRCODE='23514';
      END IF;
    END IF;
  END LOOP;

  -- Participant responsibilities require current ACTIVE participation and at
  -- least one current Evidence member attributable to that Person.
  FOR v_responsibility IN
    SELECT value FROM jsonb_array_elements(v_participant_responsibilities)
  LOOP
    v_responsibility_person_id:=(v_responsibility->>'personId')::uuid;
    IF v_responsibility_person_id<>app_person_id() AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_responsibility->'evidenceRefs') ref
      WHERE ref->>'type' <> 'ASSERTION' OR NOT app.goal_self_responsibility_valid(
        v_goal_row_id,(ref->>'id')::uuid,v_responsibility_person_id,v_responsibility->>'responsibility')
    ) THEN CONTINUE; END IF;
    IF NOT EXISTS (
      SELECT 1 FROM case_participants cp
       WHERE cp.case_id=p_case_id
         AND cp.person_id=v_responsibility_person_id
         AND cp.state='ACTIVE'
    ) THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_PARTICIPANT_INVALID' USING ERRCODE='23514';
    END IF;

    IF NOT EXISTS (
      SELECT 1
        FROM jsonb_array_elements(v_responsibility->'evidenceRefs') ref(value)
       WHERE (
         (ref.value->>'type'='DIALOGUE_MESSAGE' AND EXISTS (
           SELECT 1 FROM dialogue_messages d
            WHERE d.id=(ref.value->>'id')::uuid
              AND d.case_id=p_case_id
              AND d.source_person_id=v_responsibility_person_id
         ))
         OR
         (ref.value->>'type'='ASSERTION' AND EXISTS (
           SELECT 1 FROM assertions a
            WHERE a.id=(ref.value->>'id')::uuid
              AND a.case_id=p_case_id
              AND (
                a.subject_person_id=v_responsibility_person_id
                OR a.source_person_id=v_responsibility_person_id
              )
         ))
         OR
         (ref.value->>'type'='OBSERVATION' AND EXISTS (
           SELECT 1 FROM observations o
            WHERE o.id=(ref.value->>'id')::uuid
              AND o.case_id=p_case_id
              AND (
                o.subject_person_id=v_responsibility_person_id
                OR o.source_person_id=v_responsibility_person_id
              )
         ))
       )
    ) THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_PARTICIPANT_EVIDENCE_INVALID' USING ERRCODE='23514';
    END IF;
  END LOOP;

  -- Revalidate Goal Consent dependencies with the same guardian-consent
  -- read gate as the application service: exact record, usable evidence,
  -- current GRANTED chain head and exact version when the Goal pins one.
  FOR v_dependency IN SELECT value FROM jsonb_array_elements(v_goal_dependencies)
  LOOP
    IF v_dependency->>'type'<>'CONSENT' THEN CONTINUE; END IF;
    v_consent_id:=(v_dependency->>'id')::uuid;

    -- Guardian revocation locks the predecessor before appending a successor.
    -- Check for a successor in a separate statement after acquiring that lock.
    PERFORM 1 FROM consent_records c
     WHERE c.id=v_consent_id AND c.purpose='UNDER_14_GUARDIAN_CONSENT'
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONSENT_INVALID' USING ERRCODE='23514';
    END IF;

    SELECT c.version INTO v_consent_version
      FROM consent_records c
     WHERE c.id=v_consent_id
       AND c.purpose='UNDER_14_GUARDIAN_CONSENT'
       AND c.decision='GRANTED'
       AND NOT EXISTS (
         SELECT 1 FROM consent_records successor
          WHERE successor.supersedes_id=c.id
            AND successor.purpose=c.purpose
       )
       AND jsonb_typeof(c.evidence)='object'
       AND c.evidence ?& ARRAY[
         'channel','accepted_text_hash','declared_age_band',
         'client_ip_hash','user_agent_hash'
       ]
       AND (
         c.evidence - ARRAY[
           'channel','accepted_text_hash','declared_age_band',
           'client_ip_hash','user_agent_hash'
         ]::text[]
       )='{}'::jsonb
       AND jsonb_typeof(c.evidence->'channel')='string'
       AND c.evidence->>'channel' IN ('MINIPROGRAM','TEST')
       AND jsonb_typeof(c.evidence->'accepted_text_hash')='string'
       AND c.evidence->>'accepted_text_hash' ~ '^[0-9a-f]{64}$'
       AND jsonb_typeof(c.evidence->'declared_age_band')='string'
       AND c.evidence->>'declared_age_band'='UNDER_14'
       AND jsonb_typeof(c.evidence->'client_ip_hash')='string'
       AND c.evidence->>'client_ip_hash' ~ '^[0-9a-f]{64}$'
       AND jsonb_typeof(c.evidence->'user_agent_hash')='string'
       AND c.evidence->>'user_agent_hash' ~ '^[0-9a-f]{64}$';
    IF NOT FOUND
       OR (
         v_dependency ? 'version'
         AND v_consent_version<>(v_dependency->>'version')::integer
       )
    THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONSENT_INVALID' USING ERRCODE='23514';
    END IF;
  END LOOP;

  -- Formal confirmGoal() re-runs the current CASE-processing Compliance gate
  -- for the actor, Case creator, every ACTIVE participant, and the bound Digital
  -- Use target even when that target is not an ACTIVE Case participant.
  -- Frozen Authority keeps guardian-consent v1 administration-only, so UNDER_14
  -- cannot be promoted into downstream CASE processing by this privileged seam.
  FOR v_person_id IN
    SELECT DISTINCT subject_person_id
      FROM (
        SELECT app_person_id() AS subject_person_id
        UNION ALL SELECT v_case_created_by_person_id
        UNION ALL
        SELECT cp.person_id
          FROM case_participants cp
         WHERE cp.case_id=p_case_id
           AND cp.state='ACTIVE'
        UNION ALL
        SELECT dac.target_person_id
          FROM digital_use_assessment_context dac
         WHERE dac.case_id=p_case_id
           AND dac.family_id=v_family_id
      ) subjects
     WHERE subject_person_id IS NOT NULL
  LOOP
    SELECT pcp.age_band,pcp.guardian_person_id,pcp.guardian_consent_record_id
      INTO v_age_band,v_guardian_person_id,v_guardian_consent_record_id
      FROM person_compliance_profiles pcp
     WHERE pcp.person_id=v_person_id
     FOR UPDATE;

    IF NOT FOUND OR v_age_band='UNKNOWN' THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_COMPLIANCE_INVALID' USING ERRCODE='23514';
    END IF;

    IF v_age_band='UNDER_14' THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_COMPLIANCE_INVALID' USING ERRCODE='23514';
    END IF;
  END LOOP;

  -- Recheck the adopted current witness after all downstream guards and
  -- while the exact current Goal, actual source and Case remain locked.
  IF EXISTS(SELECT FROM public.goals g WHERE g.id=v_goal_row_id AND g.clarification->>'statementVersion'='PERSONAL_GOAL_V3'
      AND ((app.goal_observation_scope(p_case_id,p_goal_id,p_goal_version)).id IS NULL OR NOT EXISTS(SELECT FROM app.goal_observation_adopted(g)))) THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
  END IF;

  IF EXISTS(SELECT FROM public.goals g WHERE g.id=v_goal_row_id AND g.clarification->>'statementVersion'='PERSONAL_GOAL_V3') THEN
    -- Frozen evidence expiry must not be measured solely at transaction start.
    FOR v_ref IN SELECT value FROM jsonb_array_elements(v_baseline_refs)
      UNION SELECT d->'evidence' FROM jsonb_array_elements(v_goal_dependencies) d WHERE d->>'type'='EVIDENCE'
    LOOP
      IF v_ref->>'type'='ASSERTION' AND EXISTS(SELECT FROM public.assertions a WHERE a.id=(v_ref->>'id')::uuid
          AND (a.valid_from>clock_timestamp() OR a.valid_until<=clock_timestamp())) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_EVIDENCE_INVALID' USING ERRCODE='23514';
      ELSIF v_ref->>'type'='OBSERVATION' AND EXISTS(SELECT FROM public.observations a WHERE a.id=(v_ref->>'id')::uuid
          AND (a.valid_from>clock_timestamp() OR a.valid_until<=clock_timestamp())) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_EVIDENCE_INVALID' USING ERRCODE='23514';
      END IF;
    END LOOP;
  END IF;

  UPDATE cases
     SET phase='PLANNING',version=version+1,updated_at=now()
   WHERE id=p_case_id
     AND family_id=v_family_id
     AND version=p_expected_case_version
     AND phase='GOALS'
   RETURNING version INTO v_case_version;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CASE_WRITE_CONFLICT' USING ERRCODE='23514';
  END IF;

  UPDATE goals
     SET confirmation_state='CONFIRMED',
         confirmed_by_person_id=p_actor_person_id,
         confirmed_at=now(),
         updated_at=now()
   WHERE case_id=p_case_id
     AND goal_id=p_goal_id
     AND version=p_goal_version
     AND lifecycle_status='ACTIVE'
     AND confirmation_state='UNCONFIRMED'
     AND review_state='CURRENT'
   RETURNING goal_id INTO v_confirmed_goal_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_GOAL_WRITE_CONFLICT' USING ERRCODE='23514';
  END IF;
  INSERT INTO case_events (family_id, case_id, actor_account_id, event_type, metadata)
  VALUES (
    v_family_id, p_case_id, app_account_id(), 'CASE_GOAL_CONFIRMED',
    jsonb_build_object(
      'goalId', p_goal_id, 'goalVersion', p_goal_version,
      'fromPhase', 'GOALS', 'toPhase', 'PLANNING',
      'fromVersion', p_expected_case_version, 'toVersion', v_case_version
    )
  );
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_EVENT_WRITE_FAILED' USING ERRCODE='23514';
  END IF;

  INSERT INTO business_audit_events (
    family_id, actor_account_id, event_type, resource_type, resource_id, metadata
  ) VALUES (
    v_family_id, app_account_id(), 'GOAL_CONFIRMED', 'GOAL', p_goal_id,
    jsonb_build_object(
      'goalVersion', p_goal_version, 'caseId', p_case_id,
      'fromCaseVersion', p_expected_case_version, 'toCaseVersion', v_case_version,
      'confirmedByPersonId', p_actor_person_id,
      'problemFormulationId', v_problem_formulation_id,
      'problemFormulationVersion', v_problem_formulation_version
    )
  );
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_AUDIT_WRITE_FAILED' USING ERRCODE='23514';
  END IF;

  RETURN v_case_version;
END
$function$;
