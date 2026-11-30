-- T005 / FR-001, FR-002 and FR-006. Keep the exact local eligibility basis
-- current through an insert. External release and package inclusion remain
-- decisions of their existing authorities; this migration grants no writer.

CREATE FUNCTION app.guard_caregiver_draft_current_basis() RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $function$
BEGIN
  -- Lock in the eligibility owner's Case -> Formulation -> Goal order.
  PERFORM 1 FROM public.cases
   WHERE id = NEW.case_id AND family_id = NEW.family_id
     AND phase = 'PLANNING' AND status = 'OPEN' AND is_primary
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CAREGIVER_DRAFT_CASE_NOT_CURRENT' USING ERRCODE = '23514';
  END IF;

  PERFORM 1 FROM public.problem_formulations
   WHERE id = NEW.problem_formulation_id AND version = NEW.problem_formulation_version
     AND case_id = NEW.case_id AND family_id = NEW.family_id
     AND status = 'CONFIRMED' AND review_state = 'CURRENT'
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CAREGIVER_DRAFT_FORMULATION_NOT_CURRENT' USING ERRCODE = '23514';
  END IF;

  -- The existing Plan prepare trigger locks and validates its Goal after this.
  IF TG_TABLE_NAME = 'intervention_instances' THEN
    PERFORM 1 FROM public.goals
     WHERE goal_id = NEW.goal_id AND version = NEW.goal_version
       AND case_id = NEW.case_id AND family_id = NEW.family_id
       AND problem_formulation_id = NEW.problem_formulation_id
       AND problem_formulation_version = NEW.problem_formulation_version
       AND lifecycle_status = 'ACTIVE'
       AND confirmation_state = 'CONFIRMED' AND review_state = 'CURRENT'
     FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'CAREGIVER_DRAFT_GOAL_NOT_CURRENT' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$function$;

CREATE TRIGGER guard_caregiver_draft_current_basis
  BEFORE INSERT ON public.intervention_instances
  FOR EACH ROW EXECUTE FUNCTION app.guard_caregiver_draft_current_basis();

CREATE TRIGGER guard_caregiver_draft_current_basis
  BEFORE INSERT ON public.plan_versions
  FOR EACH ROW EXECUTE FUNCTION app.guard_caregiver_draft_current_basis();

REVOKE ALL ON FUNCTION app.guard_caregiver_draft_current_basis() FROM PUBLIC, xiaoshuyin_app;
