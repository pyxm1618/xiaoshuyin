-- Preserve the applied draft schema and its immutable hashes while recording
-- the exact ordered association for legacy and newly written drafts.
ALTER TABLE plan_versions ADD CONSTRAINT plan_versions_intervention_scope_key
  UNIQUE (id, case_id, family_id, owner_person_id, goal_id, goal_version,
          problem_formulation_id, problem_formulation_version);

ALTER TABLE intervention_instances ADD CONSTRAINT intervention_instances_full_basis_key
  UNIQUE (id, case_id, family_id, goal_id, goal_version,
          problem_formulation_id, problem_formulation_version);

CREATE TABLE plan_version_interventions (
  plan_version_id uuid NOT NULL,
  position integer NOT NULL CHECK (position > 0),
  intervention_instance_id uuid NOT NULL,
  case_id uuid NOT NULL,
  family_id uuid NOT NULL,
  plan_owner_person_id uuid NOT NULL,
  goal_id uuid NOT NULL,
  goal_version integer NOT NULL,
  problem_formulation_id uuid NOT NULL,
  problem_formulation_version integer NOT NULL,
  PRIMARY KEY (plan_version_id, position),
  UNIQUE (plan_version_id, intervention_instance_id),
  FOREIGN KEY (plan_version_id, case_id, family_id, plan_owner_person_id, goal_id,
    goal_version, problem_formulation_id, problem_formulation_version)
    REFERENCES plan_versions (id, case_id, family_id, owner_person_id, goal_id,
      goal_version, problem_formulation_id, problem_formulation_version) ON DELETE RESTRICT,
  FOREIGN KEY (intervention_instance_id, case_id, family_id, goal_id,
    goal_version, problem_formulation_id, problem_formulation_version)
    REFERENCES intervention_instances (id, case_id, family_id, goal_id,
      goal_version, problem_formulation_id, problem_formulation_version) ON DELETE RESTRICT
);

INSERT INTO plan_version_interventions (
  plan_version_id, position, intervention_instance_id, case_id, family_id,
  plan_owner_person_id, goal_id, goal_version, problem_formulation_id, problem_formulation_version
)
SELECT id, 1, intervention_instance_id, case_id, family_id, owner_person_id,
  goal_id, goal_version, problem_formulation_id, problem_formulation_version
FROM plan_versions;

CREATE FUNCTION app.guard_legacy_plan_version_intervention() RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF NEW.position <> 1 OR NOT EXISTS (
    SELECT 1 FROM public.plan_versions p
    WHERE p.id = NEW.plan_version_id AND p.intervention_instance_id = NEW.intervention_instance_id
  ) THEN
    RAISE EXCEPTION 'CAREGIVER_DRAFT_ASSOCIATION_NOT_EXACT' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$function$;

CREATE TRIGGER guard_legacy_plan_version_intervention
  BEFORE INSERT ON plan_version_interventions FOR EACH ROW
  EXECUTE FUNCTION app.guard_legacy_plan_version_intervention();

CREATE FUNCTION app.link_caregiver_draft_selection() RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  INSERT INTO public.plan_version_interventions (
    plan_version_id, position, intervention_instance_id, case_id, family_id,
    plan_owner_person_id, goal_id, goal_version, problem_formulation_id, problem_formulation_version
  ) VALUES (
    NEW.id, 1, NEW.intervention_instance_id, NEW.case_id, NEW.family_id,
    NEW.owner_person_id, NEW.goal_id, NEW.goal_version, NEW.problem_formulation_id, NEW.problem_formulation_version
  );
  RETURN NEW;
END
$function$;

CREATE TRIGGER link_caregiver_draft_selection
  AFTER INSERT ON plan_versions FOR EACH ROW EXECUTE FUNCTION app.link_caregiver_draft_selection();

CREATE TRIGGER immutable_plan_version_interventions
  BEFORE UPDATE OR DELETE ON plan_version_interventions
  FOR EACH ROW EXECUTE FUNCTION app.reject_caregiver_draft_history_mutation();

ALTER TABLE plan_version_interventions ENABLE ROW LEVEL SECURITY;
ALTER TABLE plan_version_interventions FORCE ROW LEVEL SECURITY;
CREATE POLICY plan_version_interventions_caregiver_read ON plan_version_interventions
  FOR SELECT TO xiaoshuyin_app USING (app.caregiver_draft_reader(family_id, plan_owner_person_id));
CREATE POLICY plan_version_interventions_migrator ON plan_version_interventions
  TO xiaoshuyin_migrator USING (true) WITH CHECK (true);
REVOKE ALL ON FUNCTION app.guard_legacy_plan_version_intervention() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.link_caregiver_draft_selection() FROM PUBLIC;
REVOKE ALL ON plan_version_interventions FROM PUBLIC, xiaoshuyin_app;
GRANT SELECT ON plan_version_interventions TO xiaoshuyin_app;
