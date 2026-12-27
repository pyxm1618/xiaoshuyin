-- A prospective, author-only purpose for a *new* ordinary 003 message.
-- No backfill, raw copy, generic list privilege or goal write. A stopped or
-- subsequently deleted origin must still prevent false disambiguation.
CREATE TABLE app.goal_baseline_message_intents (
  intent_id uuid PRIMARY KEY DEFAULT uuidv7(),
  source_id uuid UNIQUE,
  family_id uuid NOT NULL,
  case_id uuid NOT NULL,
  actor_account_id uuid NOT NULL,
  actor_person_id uuid NOT NULL,
  formulation_id uuid NOT NULL,
  formulation_version integer NOT NULL CHECK (formulation_version > 0),
  created_xid xid8 NOT NULL DEFAULT pg_current_xact_id(),
  FOREIGN KEY (source_id,family_id,case_id) REFERENCES public.dialogue_messages(id,family_id,case_id)
    ON DELETE SET NULL (source_id),
  FOREIGN KEY (case_id,family_id) REFERENCES public.cases(id,family_id) ON DELETE CASCADE,
  FOREIGN KEY (formulation_id,case_id,family_id,formulation_version) REFERENCES public.problem_formulations(id,case_id,family_id,version) ON DELETE CASCADE,
  FOREIGN KEY (actor_account_id) REFERENCES public.accounts(id) ON DELETE CASCADE,
  FOREIGN KEY (actor_person_id) REFERENCES public.persons(id) ON DELETE CASCADE
);
CREATE INDEX goal_baseline_exact_group ON app.goal_baseline_message_intents
  (family_id,case_id,actor_account_id,actor_person_id,formulation_id,formulation_version);
ALTER TABLE app.goal_baseline_message_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.goal_baseline_message_intents FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app.goal_baseline_message_intents FROM PUBLIC,xiaoshuyin_app;
CREATE POLICY goal_baseline_internal_read ON app.goal_baseline_message_intents FOR SELECT TO xiaoshuyin_migrator
  USING (session_user='xiaoshuyin_app' AND family_id=public.app_family_id()
    AND public.app_current_purpose()='FAMILY_MANAGEMENT');
CREATE POLICY goal_baseline_internal_write ON app.goal_baseline_message_intents FOR INSERT TO xiaoshuyin_migrator
  WITH CHECK (session_user='xiaoshuyin_app' AND family_id=public.app_family_id()
    AND actor_account_id=public.app_account_id() AND actor_person_id=public.app_person_id()
    AND public.app_current_purpose()='FAMILY_MANAGEMENT');

-- Same physical transaction/session as the 003 audit. No existing message ID
-- is an argument; id, timestamp and top-level transaction are database-owned.
CREATE FUNCTION app.record_first_goal_baseline(p_case uuid,p_version integer,p_f uuid,p_fv integer,p_content text)
RETURNS TABLE (id uuid,recorded_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE fam uuid:=public.app_family_id(); acct uuid:=public.app_account_id(); person uuid:=public.app_person_id();
BEGIN
  IF session_user <> 'xiaoshuyin_app' OR public.app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT' OR
     NOT EXISTS (SELECT FROM public.cases c JOIN public.problem_formulations f ON f.case_id=c.id AND f.family_id=c.family_id
       JOIN public.families h ON h.id=c.family_id AND h.created_by_person_id=person
       JOIN public.family_members m ON m.family_id=c.family_id AND m.person_id=person
       JOIN public.persons p ON p.id=person AND p.account_id=acct
       JOIN public.person_compliance_profiles cp ON cp.person_id=person
       WHERE c.id=p_case AND c.family_id=fam AND c.version=p_version AND c.is_primary AND c.status='OPEN' AND c.phase='GOALS'
       AND cp.age_band='ADULT' AND NOT cp.minor_mode AND cp.effective_at<=clock_timestamp()
       AND cp.verified_source IN ('SELF_STATEMENT','GUARDIAN_RELAY','GUARDIAN_OBSERVATION','OTHER_MEMBER_RELAY')
       AND f.id=p_f AND f.version=p_fv AND f.status='CONFIRMED' AND f.review_state='CURRENT'
       AND NOT EXISTS (SELECT FROM public.goals g WHERE g.case_id=c.id AND g.lifecycle_status='ACTIVE')
       FOR SHARE OF c NOWAIT)
  THEN RAISE EXCEPTION 'FIRST_GOAL_BASELINE_UNAVAILABLE' USING ERRCODE='P7120'; END IF;
  INSERT INTO public.dialogue_messages AS m(family_id,case_id,actor_account_id,source_person_id,content)
    VALUES(fam,p_case,acct,person,p_content) RETURNING m.id,m.recorded_at INTO id,recorded_at;
  INSERT INTO app.goal_baseline_message_intents(source_id,family_id,case_id,actor_account_id,actor_person_id,formulation_id,formulation_version)
    VALUES(id,fam,p_case,acct,person,p_f,p_fv);
  -- The ordinary MESSAGE_RECORDED event must be physically inseparable even
  -- when the scoped creation primitive is called without the HTTP wrapper.
  INSERT INTO public.business_audit_events(family_id,actor_account_id,event_type,resource_type,resource_id,metadata)
    VALUES(fam,acct,'MESSAGE_RECORDED','DIALOGUE_MESSAGE',id,'{}'::jsonb);
  RETURN NEXT;
END
$$;
REVOKE ALL ON FUNCTION app.record_first_goal_baseline(uuid,integer,uuid,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_first_goal_baseline(uuid,integer,uuid,integer,text) TO xiaoshuyin_app;

-- p_reference is used only by the pre-existing exact SAVE or replay. The
-- caller still has to qualify each ordinary reference under its original
-- rules. A marked reference never takes that fallback, even for another
-- author or F. Discovery returns at most one's own one committed ID.
CREATE FUNCTION app.first_goal_baseline_binding(p_case uuid,p_f uuid,p_fv integer,p_reference uuid)
RETURNS TABLE (disposition text,source_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE fam uuid:=public.app_family_id(); acct uuid:=public.app_account_id(); person uuid:=public.app_person_id();
  n integer; ids uuid[]; settled boolean;
BEGIN
  disposition:='UNAVAILABLE'; source_id:=NULL;
  IF session_user <> 'xiaoshuyin_app' OR public.app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT'
    OR NOT EXISTS (SELECT FROM public.cases c JOIN public.family_members m ON m.family_id=c.family_id AND m.person_id=person
      JOIN public.families h ON h.id=c.family_id AND h.created_by_person_id=person
      JOIN public.persons p ON p.id=person AND p.account_id=acct WHERE c.id=p_case AND c.family_id=fam)
  THEN RETURN NEXT; RETURN; END IF;
  IF p_reference IS NOT NULL AND NOT EXISTS (SELECT FROM app.goal_baseline_message_intents i
    WHERE i.source_id=p_reference AND i.family_id=fam AND i.case_id=p_case)
  THEN disposition:='ORDINARY'; RETURN NEXT; RETURN; END IF;
  -- Do not disclose even a bound reference based on household membership alone.
  IF NOT EXISTS (SELECT FROM public.cases c
    JOIN public.families h ON h.id=c.family_id AND h.created_by_person_id=person
    JOIN public.person_compliance_profiles cp ON cp.person_id=person
    JOIN public.problem_formulations f ON (f.case_id,f.family_id)=(c.id,c.family_id)
    WHERE c.id=p_case AND c.family_id=fam AND c.is_primary AND c.status='OPEN' AND c.phase='GOALS'
      AND cp.age_band='ADULT' AND NOT cp.minor_mode AND cp.effective_at<=clock_timestamp()
      AND cp.verified_source IN ('SELF_STATEMENT','GUARDIAN_RELAY','GUARDIAN_OBSERVATION','OTHER_MEMBER_RELAY')
      AND f.id=p_f AND f.version=p_fv AND f.status='CONFIRMED' AND f.review_state='CURRENT'
      AND (p_reference IS NOT NULL OR NOT EXISTS (SELECT FROM public.goals g WHERE g.case_id=c.id AND g.lifecycle_status='ACTIVE'))
    FOR SHARE OF h,c,f,cp NOWAIT)
  THEN RETURN NEXT; RETURN; END IF;
  SELECT count(*)::integer,array_agg(x.source_id),bool_and(x.created_xid IS DISTINCT FROM pg_current_xact_id_if_assigned())
    INTO n,ids,settled FROM (SELECT i.source_id,i.created_xid FROM app.goal_baseline_message_intents i
      WHERE i.family_id=fam AND i.case_id=p_case AND i.actor_account_id=acct AND i.actor_person_id=person
        AND i.formulation_id=p_f AND i.formulation_version=p_fv LIMIT 2) x;
  IF n=1 AND settled AND ids[1] IS NOT NULL AND (p_reference IS NULL OR p_reference=ids[1])
    AND app.lock_own_message_for_use(fam,p_case,ids[1])
  THEN disposition:='BOUND'; source_id:=ids[1]; END IF;
  RETURN NEXT;
END
$$;
REVOKE ALL ON FUNCTION app.first_goal_baseline_binding(uuid,uuid,integer,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.first_goal_baseline_binding(uuid,uuid,integer,uuid) TO xiaoshuyin_app;
