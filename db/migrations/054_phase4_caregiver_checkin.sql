-- Phase 4 T007 caregiver Checkin persistence. Runtime access requires a later
-- Common Core command with live actor, Evidence and Case authority.
CREATE TABLE checkins (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  client_submission_id uuid NOT NULL,
  plan_version_id uuid NOT NULL,
  case_id uuid NOT NULL,
  family_id uuid NOT NULL,
  task_id uuid,
  submitted_by_person_id uuid NOT NULL,
  execution_state text NOT NULL CONSTRAINT checkins_execution_state_check CHECK (
    execution_state IN ('UNKNOWN','IN_PROGRESS','PARTIAL','COMPLETED','NOT_EXECUTED')
  ),
  barriers jsonb NOT NULL CHECK (jsonb_typeof(barriers) = 'array'),
  observed_changes jsonb NOT NULL CHECK (jsonb_typeof(observed_changes) = 'array'),
  new_concerns jsonb NOT NULL CHECK (jsonb_typeof(new_concerns) = 'array'),
  source_refs jsonb NOT NULL CHECK (jsonb_typeof(source_refs) = 'array'),
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(submitted_at)),
  CONSTRAINT checkins_exact_plan_fk FOREIGN KEY (plan_version_id, case_id, family_id, submitted_by_person_id)
    REFERENCES public.plan_versions (id, case_id, family_id, owner_person_id) ON DELETE RESTRICT,
  CONSTRAINT checkins_exact_task_fk FOREIGN KEY (task_id, plan_version_id, case_id, family_id)
    REFERENCES public.tasks (id, plan_version_id, case_id, family_id) ON DELETE RESTRICT,
  CONSTRAINT checkins_submission_key UNIQUE (plan_version_id, submitted_by_person_id, client_submission_id)
);

CREATE FUNCTION app.guard_caregiver_checkin_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $function$
BEGIN
  PERFORM 1 FROM public.plan_versions p
    JOIN public.cases c ON c.id=p.case_id AND c.family_id=p.family_id
   WHERE p.id=NEW.plan_version_id AND p.case_id=NEW.case_id AND p.family_id=NEW.family_id
     AND p.owner_person_id=NEW.submitted_by_person_id
     AND p.status='ACTIVE' AND p.review_state='CURRENT'
     AND c.status='OPEN' AND c.is_primary
   FOR SHARE OF p, c;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CAREGIVER_CHECKIN_PLAN_NOT_CURRENT' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$function$;

CREATE FUNCTION app.reject_caregiver_checkin_history_mutation() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $function$
BEGIN
  RAISE EXCEPTION 'CAREGIVER_CHECKIN_HISTORY_IMMUTABLE' USING ERRCODE='23514';
END
$function$;

CREATE TRIGGER checkins_current_plan_insert BEFORE INSERT ON public.checkins
  FOR EACH ROW EXECUTE FUNCTION app.guard_caregiver_checkin_insert();
CREATE TRIGGER checkins_history_immutable BEFORE UPDATE OR DELETE ON public.checkins
  FOR EACH ROW EXECUTE FUNCTION app.reject_caregiver_checkin_history_mutation();

ALTER TABLE public.checkins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.checkins FORCE ROW LEVEL SECURITY;
CREATE POLICY checkins_execution_owner ON public.checkins
  TO xiaoshuyin_migrator USING (true) WITH CHECK (true);

REVOKE ALL ON public.checkins FROM PUBLIC, xiaoshuyin_app;
REVOKE ALL ON FUNCTION app.guard_caregiver_checkin_insert() FROM PUBLIC, xiaoshuyin_app;
REVOKE ALL ON FUNCTION app.reject_caregiver_checkin_history_mutation() FROM PUBLIC, xiaoshuyin_app;
