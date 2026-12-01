-- Phase 4 T006 execution storage. The application may not materialize rows
-- until the exact Plan activation and same-transaction queue owner exists.
ALTER TABLE public.plan_versions
  ADD CONSTRAINT plan_versions_execution_scope_key UNIQUE (id, case_id, family_id, owner_person_id);

CREATE TABLE tasks (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  plan_version_id uuid NOT NULL,
  case_id uuid NOT NULL,
  family_id uuid NOT NULL,
  owner_person_id uuid NOT NULL,
  position integer NOT NULL CHECK (position >= 1),
  action text NOT NULL CHECK (btrim(action) <> ''),
  trigger_or_cadence text NOT NULL CHECK (btrim(trigger_or_cadence) <> ''),
  required_collaborators jsonb NOT NULL DEFAULT '[]' CHECK (required_collaborators = '[]'::jsonb),
  observation_method text NOT NULL CHECK (btrim(observation_method) <> ''),
  support_or_barrier_plan text NOT NULL CHECK (btrim(support_or_barrier_plan) <> ''),
  state text NOT NULL DEFAULT 'PENDING' CHECK (
    state IN ('PENDING','IN_PROGRESS','PARTIAL','COMPLETED','NOT_EXECUTED','PAUSED','CANCELLED')
  ),
  review_state text NOT NULL DEFAULT 'CURRENT' CHECK (review_state IN ('CURRENT','NEEDS_REVIEW')),
  due_at timestamptz CHECK (due_at IS NULL OR isfinite(due_at)),
  dependency_refs jsonb NOT NULL CHECK (jsonb_typeof(dependency_refs) = 'array' AND dependency_refs <> '[]'::jsonb),
  CONSTRAINT tasks_exact_plan_fk FOREIGN KEY (plan_version_id, case_id, family_id, owner_person_id)
    REFERENCES public.plan_versions (id, case_id, family_id, owner_person_id) ON DELETE RESTRICT,
  CONSTRAINT tasks_exact_version_scope_key UNIQUE (id, plan_version_id, case_id, family_id),
  CONSTRAINT tasks_plan_position_key UNIQUE (plan_version_id, position)
);

CREATE TABLE case_followup_schedules (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  case_id uuid NOT NULL,
  family_id uuid NOT NULL,
  plan_version_id uuid NOT NULL,
  owner_person_id uuid NOT NULL,
  schedule_revision integer NOT NULL CHECK (schedule_revision >= 1),
  node_type text NOT NULL CHECK (node_type = 'REVIEW'),
  due_at timestamptz NOT NULL CHECK (isfinite(due_at)),
  timezone text NOT NULL CHECK (btrim(timezone) <> ''),
  tracking_mode text NOT NULL CHECK (tracking_mode = 'USER_INITIATED_RETURN'),
  channel_requirement text CHECK (channel_requirement IS NULL),
  status text NOT NULL CHECK (status IN ('SCHEDULED','CANCELLED')),
  created_reason text NOT NULL CHECK (btrim(created_reason) <> ''),
  cancelled_at timestamptz CHECK (cancelled_at IS NULL OR isfinite(cancelled_at)),
  CONSTRAINT case_followup_schedules_exact_plan_fk FOREIGN KEY (plan_version_id, case_id, family_id, owner_person_id)
    REFERENCES public.plan_versions (id, case_id, family_id, owner_person_id) ON DELETE RESTRICT,
  CONSTRAINT case_followup_schedules_plan_revision_key UNIQUE (plan_version_id, schedule_revision),
  CONSTRAINT case_followup_schedules_cancellation_check CHECK ((status = 'CANCELLED') = (cancelled_at IS NOT NULL))
);

CREATE UNIQUE INDEX case_followup_schedules_one_current
  ON public.case_followup_schedules (plan_version_id) WHERE status = 'SCHEDULED';

CREATE FUNCTION app.guard_caregiver_execution_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  basis public.plan_versions%ROWTYPE;
  task_snapshot jsonb;
BEGIN
  SELECT p.* INTO basis FROM public.plan_versions p
    JOIN public.cases c ON c.id=p.case_id AND c.family_id=p.family_id
   WHERE p.id=NEW.plan_version_id AND p.case_id=NEW.case_id AND p.family_id=NEW.family_id
     AND p.owner_person_id=NEW.owner_person_id AND p.status='ACTIVE' AND p.review_state='CURRENT'
     AND c.phase='EXECUTION' AND c.status='OPEN' AND c.is_primary
   FOR SHARE OF p, c;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CAREGIVER_EXECUTION_PLAN_NOT_CURRENT' USING ERRCODE='23514';
  END IF;

  IF TG_TABLE_NAME='tasks' THEN
    task_snapshot := basis.tasks->(NEW.position-1);
    IF task_snapshot IS NULL
       OR task_snapshot IS DISTINCT FROM jsonb_build_object(
          'ownerPersonId', NEW.owner_person_id, 'requiredCollaboratorPersonIds', NEW.required_collaborators,
          'action', NEW.action, 'triggerOrCadence', NEW.trigger_or_cadence,
          'observationMethod', NEW.observation_method, 'supportOrBarrierPlan', NEW.support_or_barrier_plan)
       OR NEW.dependency_refs IS DISTINCT FROM basis.dependency_refs
       OR NEW.state <> 'PENDING' OR NEW.review_state <> 'CURRENT' THEN
      RAISE EXCEPTION 'CAREGIVER_EXECUTION_TASK_BASIS_INVALID' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.due_at IS DISTINCT FROM basis.review_at
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = NEW.timezone) THEN
    RAISE EXCEPTION 'CAREGIVER_EXECUTION_SCHEDULE_BASIS_INVALID' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$function$;

CREATE TRIGGER tasks_exact_active_plan_insert BEFORE INSERT ON public.tasks
  FOR EACH ROW EXECUTE FUNCTION app.guard_caregiver_execution_insert();
CREATE TRIGGER case_followup_schedules_exact_active_plan_insert BEFORE INSERT ON public.case_followup_schedules
  FOR EACH ROW EXECUTE FUNCTION app.guard_caregiver_execution_insert();

ALTER TABLE public.tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tasks FORCE ROW LEVEL SECURITY;
ALTER TABLE public.case_followup_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.case_followup_schedules FORCE ROW LEVEL SECURITY;
CREATE POLICY tasks_execution_owner ON public.tasks TO xiaoshuyin_migrator USING (true) WITH CHECK (true);
CREATE POLICY case_followup_schedules_execution_owner ON public.case_followup_schedules
  TO xiaoshuyin_migrator USING (true) WITH CHECK (true);
REVOKE ALL ON public.tasks, public.case_followup_schedules FROM PUBLIC, xiaoshuyin_app;
REVOKE ALL ON FUNCTION app.guard_caregiver_execution_insert() FROM PUBLIC, xiaoshuyin_app;
