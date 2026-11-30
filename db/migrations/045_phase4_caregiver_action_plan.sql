-- Phase 4 draft persistence. Selection, activation and queue writers require
-- their own authority and grants. These tables expose only owner-scoped history
-- to the application role.

ALTER TABLE goals ADD CONSTRAINT goals_phase4_exact_basis_key
  UNIQUE (goal_id, version, case_id, family_id, problem_formulation_id, problem_formulation_version);

ALTER TABLE intervention_definitions ADD CONSTRAINT intervention_definitions_phase4_exact_release_key
  UNIQUE (id, scene_id, intervention_code, version, content_hash);

CREATE TABLE intervention_instances (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  family_id uuid NOT NULL,
  case_id uuid NOT NULL,
  owner_person_id uuid NOT NULL,
  goal_id uuid NOT NULL,
  goal_version integer NOT NULL,
  problem_formulation_id uuid NOT NULL,
  problem_formulation_version integer NOT NULL,
  scene_id text NOT NULL CHECK (scene_id = 'DIGITAL_USE'),
  stream_code text NOT NULL CHECK (stream_code = 'FAMILY_ALLIANCE'),
  scene_package_version text NOT NULL CHECK (btrim(scene_package_version) <> ''),
  intervention_code text NOT NULL,
  intervention_definition_id uuid NOT NULL,
  intervention_definition_version integer NOT NULL,
  intervention_definition_hash text NOT NULL,
  rationale text NOT NULL CHECK (btrim(rationale) <> ''),
  eligibility_result jsonb NOT NULL CHECK (
    jsonb_typeof(eligibility_result) = 'object' AND eligibility_result @> '{"allowed":true}'
  ),
  dependency_refs jsonb NOT NULL CHECK (
    jsonb_typeof(dependency_refs) = 'array' AND dependency_refs <> '[]'::jsonb
  ),
  status text NOT NULL DEFAULT 'SELECTED' CHECK (status = 'SELECTED'),
  review_state text NOT NULL DEFAULT 'NEEDS_REVIEW' CHECK (review_state = 'NEEDS_REVIEW'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT intervention_instances_owner_fk FOREIGN KEY (family_id, owner_person_id)
    REFERENCES family_members (family_id, person_id) ON DELETE RESTRICT,
  CONSTRAINT intervention_instances_exact_goal_fk FOREIGN KEY (
    goal_id, goal_version, case_id, family_id, problem_formulation_id, problem_formulation_version
  ) REFERENCES goals (
    goal_id, version, case_id, family_id, problem_formulation_id, problem_formulation_version
  ) ON DELETE RESTRICT,
  CONSTRAINT intervention_instances_exact_release_fk FOREIGN KEY (
    intervention_definition_id, scene_id, intervention_code,
    intervention_definition_version, intervention_definition_hash
  ) REFERENCES intervention_definitions (id, scene_id, intervention_code, version, content_hash) ON DELETE RESTRICT,
  CONSTRAINT intervention_instances_plan_basis_key
    UNIQUE (id, case_id, family_id, owner_person_id, goal_id, goal_version)
);

CREATE TABLE plan_versions (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  case_id uuid NOT NULL,
  family_id uuid NOT NULL,
  owner_person_id uuid NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  predecessor_plan_version_id uuid,
  predecessor_version integer GENERATED ALWAYS AS (
    CASE WHEN version > 1 THEN version - 1 END
  ) STORED,
  goal_id uuid NOT NULL,
  goal_version integer NOT NULL,
  problem_formulation_id uuid NOT NULL,
  problem_formulation_version integer NOT NULL,
  intervention_instance_id uuid NOT NULL,
  rationale text NOT NULL CHECK (btrim(rationale) <> ''),
  tasks jsonb NOT NULL CHECK (jsonb_typeof(tasks) = 'array' AND tasks <> '[]'::jsonb),
  review_at timestamptz NOT NULL CHECK (isfinite(review_at)),
  review_conditions jsonb NOT NULL CHECK (jsonb_typeof(review_conditions) = 'array' AND review_conditions <> '[]'::jsonb),
  adjust_conditions jsonb NOT NULL CHECK (jsonb_typeof(adjust_conditions) = 'array' AND adjust_conditions <> '[]'::jsonb),
  pause_conditions jsonb NOT NULL CHECK (jsonb_typeof(pause_conditions) = 'array' AND pause_conditions <> '[]'::jsonb),
  safety_conditions jsonb NOT NULL CHECK (jsonb_typeof(safety_conditions) = 'array' AND safety_conditions <> '[]'::jsonb),
  dependency_refs jsonb NOT NULL CHECK (jsonb_typeof(dependency_refs) = 'array' AND dependency_refs <> '[]'::jsonb),
  plan_format text NOT NULL DEFAULT 'ACTION_PLAN' CHECK (plan_format = 'ACTION_PLAN'),
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status = 'DRAFT'),
  review_state text NOT NULL DEFAULT 'NEEDS_REVIEW' CHECK (review_state = 'NEEDS_REVIEW'),
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT plan_versions_scope_version_key UNIQUE (case_id, version),
  CONSTRAINT plan_versions_exact_predecessor_key UNIQUE (id, case_id, family_id, owner_person_id, version),
  CONSTRAINT plan_versions_predecessor_required CHECK (
    (version = 1) = (predecessor_plan_version_id IS NULL)
  ),
  CONSTRAINT plan_versions_exact_predecessor_fk FOREIGN KEY (
    predecessor_plan_version_id, case_id, family_id, owner_person_id, predecessor_version
  ) REFERENCES plan_versions (id, case_id, family_id, owner_person_id, version) ON DELETE RESTRICT,
  CONSTRAINT plan_versions_exact_goal_fk FOREIGN KEY (
    goal_id, goal_version, case_id, family_id, problem_formulation_id, problem_formulation_version
  ) REFERENCES goals (
    goal_id, version, case_id, family_id, problem_formulation_id, problem_formulation_version
  ) ON DELETE RESTRICT,
  CONSTRAINT plan_versions_exact_selection_fk FOREIGN KEY (
    intervention_instance_id, case_id, family_id, owner_person_id, goal_id, goal_version
  ) REFERENCES intervention_instances (id, case_id, family_id, owner_person_id, goal_id, goal_version) ON DELETE RESTRICT
);

CREATE FUNCTION app.prepare_caregiver_action_plan_draft() RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  PERFORM 1 FROM cases
  WHERE id = NEW.case_id AND family_id = NEW.family_id
    AND phase = 'PLANNING' AND status = 'OPEN' AND is_primary
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CAREGIVER_DRAFT_CASE_NOT_CURRENT' USING ERRCODE = '23514';
  END IF;

  PERFORM 1 FROM goals
  WHERE goal_id = NEW.goal_id AND version = NEW.goal_version
    AND case_id = NEW.case_id AND family_id = NEW.family_id
    AND problem_formulation_id = NEW.problem_formulation_id
    AND problem_formulation_version = NEW.problem_formulation_version
    AND lifecycle_status = 'ACTIVE' AND confirmation_state = 'CONFIRMED' AND review_state = 'CURRENT'
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CAREGIVER_DRAFT_GOAL_NOT_CURRENT' USING ERRCODE = '23514';
  END IF;

  IF jsonb_typeof(NEW.tasks) IS DISTINCT FROM 'array'
     OR NEW.tasks = '[]'::jsonb
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(NEW.tasks) AS task(payload)
       WHERE jsonb_typeof(payload) IS DISTINCT FROM 'object'
          OR payload->'ownerPersonId' IS DISTINCT FROM to_jsonb(NEW.owner_person_id)
          OR payload->'requiredCollaboratorPersonIds' IS DISTINCT FROM '[]'::jsonb
          OR payload - ARRAY[
            'ownerPersonId', 'requiredCollaboratorPersonIds', 'action', 'triggerOrCadence',
            'observationMethod', 'supportOrBarrierPlan'
          ] <> '{}'::jsonb
          OR EXISTS (
            SELECT 1 FROM unnest(ARRAY[
              'action', 'triggerOrCadence', 'observationMethod', 'supportOrBarrierPlan'
            ]) AS required(name)
            WHERE jsonb_typeof(payload->name) IS DISTINCT FROM 'string'
              OR btrim(payload->>name) = ''
          )
     )
  THEN
    RAISE EXCEPTION 'CAREGIVER_DRAFT_PARENT_ONLY_TASKS_REQUIRED' USING ERRCODE = '23514';
  END IF;

  -- Normalize the timestamp to an instant so session time zone does not
  -- affect the immutable snapshot hash.
  NEW.content_hash := encode(sha256(convert_to((
    to_jsonb(NEW) - ARRAY[
      'id', 'content_hash', 'created_at', 'status', 'review_state', 'predecessor_version', 'review_at'
    ] || jsonb_build_object('review_at_epoch', extract(epoch FROM NEW.review_at))
  )::text, 'UTF8')), 'hex');
  RETURN NEW;
END
$function$;

CREATE FUNCTION app.reject_caregiver_draft_history_mutation() RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  RAISE EXCEPTION 'CAREGIVER_DRAFT_HISTORY_IMMUTABLE' USING ERRCODE = '23514';
END
$function$;

CREATE FUNCTION app.caregiver_draft_reader(p_family_id uuid, p_owner_person_id uuid)
RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
  SELECT p_family_id = app_family_id()
     AND p_owner_person_id = app_person_id()
     AND app_current_purpose() = 'FAMILY_MANAGEMENT'
     AND EXISTS (
       SELECT 1 FROM family_members member
         JOIN persons person ON person.id = member.person_id
         JOIN accounts account ON account.id = person.account_id
        WHERE member.family_id = p_family_id
          AND member.person_id = p_owner_person_id
          AND account.id = app_account_id()
          AND account.status = 'ACTIVE'
     )
$function$;

CREATE TRIGGER prepare_caregiver_action_plan_draft
  BEFORE INSERT ON plan_versions
  FOR EACH ROW EXECUTE FUNCTION app.prepare_caregiver_action_plan_draft();

CREATE TRIGGER immutable_intervention_instances
  BEFORE UPDATE OR DELETE ON intervention_instances
  FOR EACH ROW EXECUTE FUNCTION app.reject_caregiver_draft_history_mutation();

CREATE TRIGGER immutable_plan_versions
  BEFORE UPDATE OR DELETE ON plan_versions
  FOR EACH ROW EXECUTE FUNCTION app.reject_caregiver_draft_history_mutation();

ALTER TABLE intervention_instances ENABLE ROW LEVEL SECURITY;
ALTER TABLE intervention_instances FORCE ROW LEVEL SECURITY;
ALTER TABLE plan_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE plan_versions FORCE ROW LEVEL SECURITY;

CREATE POLICY intervention_instances_migrator ON intervention_instances TO xiaoshuyin_migrator
  USING (true) WITH CHECK (true);
CREATE POLICY plan_versions_migrator ON plan_versions TO xiaoshuyin_migrator
  USING (true) WITH CHECK (true);
CREATE POLICY intervention_instances_caregiver_read ON intervention_instances FOR SELECT TO xiaoshuyin_app
  USING (app.caregiver_draft_reader(family_id, owner_person_id));
CREATE POLICY plan_versions_caregiver_read ON plan_versions FOR SELECT TO xiaoshuyin_app
  USING (app.caregiver_draft_reader(family_id, owner_person_id));

REVOKE ALL ON FUNCTION app.prepare_caregiver_action_plan_draft() FROM PUBLIC, xiaoshuyin_app;
REVOKE ALL ON FUNCTION app.reject_caregiver_draft_history_mutation() FROM PUBLIC, xiaoshuyin_app;
REVOKE ALL ON FUNCTION app.caregiver_draft_reader(uuid, uuid) FROM PUBLIC, xiaoshuyin_app;
GRANT EXECUTE ON FUNCTION app.caregiver_draft_reader(uuid, uuid) TO xiaoshuyin_app;

REVOKE ALL ON intervention_instances, plan_versions FROM PUBLIC, xiaoshuyin_app;
GRANT SELECT ON intervention_instances, plan_versions TO xiaoshuyin_app;
