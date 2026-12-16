-- PC-B1: bind an existing decision, never issue a permit.
DO $preflight$
BEGIN
  IF (SELECT count(*) FROM public.schema_migrations WHERE content_checksum IS NOT NULL AND filename IN
    ('102_a2001_task_admission.sql','107_a2001_model_purpose_enum.sql','110_a2001_model_purpose.sql')) <> 3
    OR (SELECT count(*) FROM pg_catalog.pg_class WHERE oid IN
      ('public.consent_records'::regclass,'app.a2001_task_bindings'::regclass)
      AND relrowsecurity AND relforcerowsecurity) <> 2
    OR to_regprocedure('app.append_a2001_decision(jsonb)') IS NULL
    OR NOT EXISTS (SELECT FROM pg_catalog.pg_trigger WHERE tgrelid='app.a2001_task_bindings'::regclass
      AND tgfoid='app.guard_a2001_task_binding()'::regprocedure AND tgenabled='O')
    OR NOT EXISTS (SELECT FROM pg_catalog.pg_trigger WHERE tgrelid='public.consent_records'::regclass
      AND tgname='model_ledger' AND tgfoid='app.guard_a2001_ledger()'::regprocedure AND tgenabled='O')
  THEN RAISE EXCEPTION 'A2001_BINDING_PREDECESSORS_REQUIRED'; END IF;
END
$preflight$;

CREATE UNIQUE INDEX consent_decision_basis ON public.consent_records(id,version,model_basis_id);
-- NOT NULL without a default rejects any pre-existing row even under FORCE RLS.
ALTER TABLE app.a2001_task_bindings
  ADD COLUMN decision_id uuid NOT NULL UNIQUE,
  ADD COLUMN decision_version integer NOT NULL CHECK (decision_version > 0),
  ADD COLUMN model_basis_id uuid NOT NULL,
  ADD FOREIGN KEY (decision_id,decision_version,model_basis_id)
    REFERENCES public.consent_records(id,version,model_basis_id) ON UPDATE RESTRICT ON DELETE RESTRICT;

-- Optional roles are installed after migration. No session setting alone grants visibility.
CREATE FUNCTION app.in_a2001_successor() RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $caller$
  SELECT pg_trigger_depth()=1 AND current_user='xiaoshuyin_migrator'
    AND session_user NOT IN ('xiaoshuyin_app','xiaoshuyin_migrator','xiaoshuyin_task_expiry')
    AND current_setting('transaction_isolation')='read committed'
    AND EXISTS (SELECT FROM pg_roles WHERE rolname=session_user AND rolcanlogin AND NOT rolbypassrls
      AND NOT rolsuper AND NOT rolcreaterole AND NOT rolinherit AND NOT rolcreatedb AND NOT rolreplication
      AND pg_has_role(oid,to_regrole('xsy_mp_consent')::oid,'MEMBER'))
$caller$;
REVOKE ALL ON FUNCTION app.in_a2001_successor() FROM PUBLIC, xiaoshuyin_app;

-- Look up by immutable decision id before applying subject checks. A mismatch must abort.
CREATE POLICY decision_stop_read ON app.a2001_task_bindings FOR SELECT TO xiaoshuyin_migrator
  USING (app.in_a2001_successor());
CREATE POLICY decision_stop_update ON app.a2001_task_bindings FOR UPDATE TO xiaoshuyin_migrator
  USING (app.in_a2001_successor()
    AND family_id=public.app_family_id() AND case_id=nullif(current_setting('app.mp_case',true),'')::uuid
    AND actor_account_id=public.app_account_id() AND caregiver_person_id=public.app_person_id())
  WITH CHECK (app.in_a2001_successor() AND revoked_at IS NOT NULL
    AND family_id=public.app_family_id() AND case_id=nullif(current_setting('app.mp_case',true),'')::uuid
    AND actor_account_id=public.app_account_id() AND caregiver_person_id=public.app_person_id());

CREATE FUNCTION app.stop_a2001_predecessor() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $stop$
DECLARE
  prior app.a2001_task_bindings%ROWTYPE;
  locked app.a2001_task_bindings%ROWTYPE;
BEGIN
  IF TG_RELID <> 'public.consent_records'::regclass OR TG_OP <> 'INSERT' OR TG_WHEN <> 'AFTER'
    OR TG_LEVEL <> 'ROW' OR TG_NAME <> 'stop_a2001_predecessor'
    OR app.in_a2001_successor() IS NOT TRUE THEN
    RAISE EXCEPTION 'A2001_INVALID_SUCCESSOR_CALLER' USING ERRCODE='42501';
  END IF;
  SELECT * INTO prior FROM app.a2001_task_bindings WHERE decision_id=NEW.supersedes_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF (prior.decision_version,prior.family_id,prior.case_id,prior.actor_account_id,prior.caregiver_person_id,
      prior.node_id,prior.visit_id,prior.question_version,prior.scene_package_version)
    IS DISTINCT FROM (NEW.version-1,NEW.family_id,NEW.case_id,NEW.decision_actor_account_id,NEW.decision_actor_person_id,
      NEW.model_node_id,NEW.model_visit_id,NEW.model_question_version,NEW.model_package_version)
  THEN RAISE EXCEPTION 'A2001_PREDECESSOR_MISMATCH'; END IF;
  SELECT * INTO STRICT locked FROM app.a2001_task_bindings WHERE decision_id=NEW.supersedes_id FOR UPDATE NOWAIT;
  IF locked IS DISTINCT FROM prior THEN RAISE EXCEPTION 'A2001_PREDECESSOR_CHANGED'; END IF;
  IF locked.revoked_at IS NOT NULL THEN RETURN NEW; END IF;
  UPDATE app.a2001_task_bindings SET revoked_at=clock_timestamp()
    WHERE decision_id=NEW.supersedes_id AND revoked_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'A2001_PREDECESSOR_NOT_STOPPED'; END IF;
  RETURN NEW;
END
$stop$;
REVOKE ALL ON FUNCTION app.stop_a2001_predecessor() FROM PUBLIC, xiaoshuyin_app;
CREATE TRIGGER stop_a2001_predecessor AFTER INSERT ON public.consent_records
  FOR EACH ROW WHEN (NEW.purpose='A2001_MODEL_PROCESSING' AND NEW.supersedes_id IS NOT NULL)
  EXECUTE FUNCTION app.stop_a2001_predecessor();
