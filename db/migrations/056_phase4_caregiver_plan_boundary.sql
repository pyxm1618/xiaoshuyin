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
  CONSTRAINT plan_version_interventions_exact_plan_fk
    FOREIGN KEY (plan_version_id, case_id, family_id, plan_owner_person_id, goal_id,
    goal_version, problem_formulation_id, problem_formulation_version)
    REFERENCES plan_versions (id, case_id, family_id, owner_person_id, goal_id,
      goal_version, problem_formulation_id, problem_formulation_version) ON DELETE RESTRICT DEFERRABLE INITIALLY IMMEDIATE,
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

ALTER TABLE plan_version_interventions ALTER CONSTRAINT plan_version_interventions_exact_plan_fk
  DEFERRABLE INITIALLY DEFERRED;

-- A null scalar identifies the common v2 hash scheme. The legacy trigger
-- still runs over exactly the old row shape and produces byte-identical hashes.
ALTER TABLE plan_versions
  ALTER COLUMN intervention_instance_id DROP NOT NULL,
  DROP CONSTRAINT plan_versions_plan_format_check,
  ADD CONSTRAINT plan_versions_supported_format CHECK (
    plan_format IN ('ACTION_PLAN', 'FAMILY_AGREEMENT') AND
    (intervention_instance_id IS NULL OR plan_format = 'ACTION_PLAN')
  );

ALTER TABLE intervention_instances
  DROP CONSTRAINT intervention_instances_stream_code_check,
  ADD CONSTRAINT intervention_instances_digital_use_stream_check
    CHECK (stream_code IN ('FAMILY_ALLIANCE', 'PHONE_USE_CONTRACT'));

CREATE FUNCTION app.guard_plan_version_intervention_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  legacy_instance uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('PLAN_VERSION:' || NEW.plan_version_id::text, 0));
  SELECT intervention_instance_id INTO legacy_instance
    FROM public.plan_versions WHERE id = NEW.plan_version_id;
  IF FOUND AND (legacy_instance IS DISTINCT FROM NEW.intervention_instance_id OR NEW.position <> 1) THEN
    RAISE EXCEPTION 'CAREGIVER_DRAFT_ASSOCIATION_NOT_EXACT' USING ERRCODE = '23514';
  END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLAN_SNAPSHOT_REQUIRES_CURRENT_VIEW' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$function$;

CREATE TRIGGER guard_plan_version_intervention_insert
  BEFORE INSERT ON plan_version_interventions FOR EACH ROW
  EXECUTE FUNCTION app.guard_plan_version_intervention_insert();

-- Mirror the current CASE age disposition: adults and ages 14–17 can
-- participate, while the v1 under-14 guardian grant is administration-only.
-- Non-owners also need active participation and the exact sourced responsibility.
CREATE FUNCTION app.require_plan_task_participant(
  plan_case uuid, plan_family uuid, plan_owner uuid, actor uuid
) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $function$
BEGIN
  PERFORM 1 FROM public.family_members member
    JOIN public.person_compliance_profiles profile ON profile.person_id = member.person_id
   WHERE member.person_id = actor AND member.family_id = plan_family
     AND ((profile.age_band = 'ADULT' AND NOT profile.minor_mode)
       OR (actor <> plan_owner AND profile.age_band = 'MINOR_14_17' AND profile.minor_mode))
   FOR SHARE OF member, profile;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PLAN_TASK_PARTICIPANT_NOT_AUTHORIZED' USING ERRCODE = '23514';
  END IF;
  IF actor <> plan_owner THEN
    PERFORM 1 FROM public.case_participants participant
     WHERE participant.person_id = actor AND participant.family_id = plan_family
       AND participant.case_id = plan_case AND participant.state = 'ACTIVE'
       AND participant.accepted_at IS NOT NULL AND participant.withdrawn_at IS NULL
     FOR SHARE OF participant;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'PLAN_TASK_PARTICIPANT_NOT_AUTHORIZED' USING ERRCODE = '23514';
    END IF;
  END IF;
END
$function$;

-- Goal confirmation already binds the exact responsibility and its Evidence.
-- Require the accepting Person's current, undisputed, source-confirmed own
-- statement for this action. A relay or observation about the Person is
-- insufficient to establish their undertaking.
CREATE FUNCTION app.require_sourced_plan_task_responsibility(
  plan_case uuid, plan_family uuid, plan_goal uuid, plan_goal_version integer,
  plan_owner uuid, actor uuid, task_action text
) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $function$
BEGIN
  IF actor = plan_owner THEN
    RETURN;
  END IF;
  PERFORM 1 FROM public.goals goal
    CROSS JOIN LATERAL jsonb_array_elements(goal.participant_responsibilities) AS responsibility(item)
    CROSS JOIN LATERAL jsonb_array_elements(responsibility.item->'evidenceRefs') AS reference(item)
    JOIN public.assertions evidence ON evidence.id=(reference.item->>'id')::uuid
   WHERE goal.goal_id=plan_goal AND goal.version=plan_goal_version
     AND goal.case_id=plan_case AND goal.family_id=plan_family
     AND goal.confirmation_state='CONFIRMED' AND goal.lifecycle_status='ACTIVE'
     AND goal.review_state='CURRENT'
     AND responsibility.item->>'personId'=actor::text
     AND responsibility.item->>'responsibility'=task_action
     AND reference.item->>'type'='ASSERTION'
     AND evidence.case_id=plan_case AND evidence.family_id=plan_family
     AND evidence.source_person_id=actor AND evidence.subject_person_id=actor
     AND evidence.source_kind='SELF_STATEMENT' AND evidence.kind='STATEMENT'
     AND evidence.confirmation_status='SOURCE_CONFIRMED' AND evidence.conflict_group_id IS NULL
     AND evidence.content=task_action
     AND (evidence.valid_from IS NULL OR evidence.valid_from<=clock_timestamp())
     AND (evidence.valid_until IS NULL OR evidence.valid_until>clock_timestamp())
     AND NOT EXISTS (
       SELECT 1 FROM public.assertions successor WHERE successor.supersedes_id=evidence.id
     )
   ORDER BY evidence.id LIMIT 1 FOR SHARE OF goal, evidence;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PLAN_TASK_RESPONSIBILITY_NOT_AUTHORIZED' USING ERRCODE = '23514';
  END IF;
END
$function$;

CREATE FUNCTION app.prepare_common_plan_snapshot() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  ordered_releases jsonb;
  final_position integer;
  release_count integer;
  scope_agrees boolean;
  snapshot_task jsonb;
  collaborator jsonb;
  actor text;
  task_owner text;
  task_participants text[];
  participants uuid[] := ARRAY[NEW.owner_person_id];
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('PLAN_VERSION:' || NEW.id::text, 0));
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLAN_SNAPSHOT_REQUIRES_CURRENT_VIEW' USING ERRCODE = '23514';
  END IF;
  PERFORM 1 FROM public.goals
   WHERE goal_id=NEW.goal_id AND version=NEW.goal_version AND case_id=NEW.case_id
     AND family_id=NEW.family_id AND problem_formulation_id=NEW.problem_formulation_id
     AND problem_formulation_version=NEW.problem_formulation_version AND lifecycle_status='ACTIVE'
     AND confirmation_state='CONFIRMED' AND review_state='CURRENT'
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CAREGIVER_DRAFT_GOAL_NOT_CURRENT' USING ERRCODE = '23514';
  END IF;

  SELECT count(*)::int, max(link.position), bool_and(
      (link.case_id,link.family_id,link.plan_owner_person_id,link.goal_id,link.goal_version,
       link.problem_formulation_id,link.problem_formulation_version)
      = (NEW.case_id,NEW.family_id,NEW.owner_person_id,NEW.goal_id,NEW.goal_version,
         NEW.problem_formulation_id,NEW.problem_formulation_version)),
    jsonb_agg(jsonb_build_object(
      'instanceId',selected.id,'definitionId',selected.intervention_definition_id,
      'definitionVersion',selected.intervention_definition_version,
      'definitionHash',selected.intervention_definition_hash,'code',selected.intervention_code,
      'sceneId',selected.scene_id,'stream',selected.stream_code,'package',selected.scene_package_version
    ) ORDER BY link.position)
    INTO release_count, final_position, scope_agrees, ordered_releases
    FROM public.plan_version_interventions link
    JOIN public.intervention_instances selected ON selected.id=link.intervention_instance_id
   WHERE link.plan_version_id=NEW.id;
  IF release_count = 0 OR final_position <> release_count OR scope_agrees IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'PLAN_SNAPSHOT_INTERVENTIONS_NOT_EXACT' USING ERRCODE = '23514';
  END IF;

  IF jsonb_typeof(NEW.tasks) IS DISTINCT FROM 'array' OR NEW.tasks = '[]'::jsonb THEN
    RAISE EXCEPTION 'PLAN_SNAPSHOT_TASKS_INVALID' USING ERRCODE = '23514';
  END IF;
  FOR snapshot_task IN SELECT value FROM jsonb_array_elements(NEW.tasks) LOOP
    IF jsonb_typeof(snapshot_task) IS DISTINCT FROM 'object'
       OR jsonb_typeof(snapshot_task->'ownerPersonId') IS DISTINCT FROM 'string'
       OR jsonb_typeof(snapshot_task->'requiredCollaboratorPersonIds') IS DISTINCT FROM 'array'
       OR snapshot_task - ARRAY['ownerPersonId','requiredCollaboratorPersonIds','action',
           'triggerOrCadence','observationMethod','supportOrBarrierPlan'] <> '{}'::jsonb
       OR EXISTS (SELECT 1 FROM unnest(ARRAY['action','triggerOrCadence','observationMethod',
           'supportOrBarrierPlan']) AS required(name)
          WHERE jsonb_typeof(snapshot_task->name) IS DISTINCT FROM 'string'
             OR btrim(snapshot_task->>name) = '') THEN
      RAISE EXCEPTION 'PLAN_SNAPSHOT_TASKS_INVALID' USING ERRCODE = '23514';
    END IF;
    task_owner := snapshot_task->>'ownerPersonId';
    IF task_owner IS DISTINCT FROM task_owner::uuid::text THEN
      RAISE EXCEPTION 'PLAN_SNAPSHOT_TASKS_INVALID' USING ERRCODE = '23514';
    END IF;
    task_participants := ARRAY[task_owner];
    FOR collaborator IN SELECT value FROM jsonb_array_elements(snapshot_task->'requiredCollaboratorPersonIds') LOOP
      IF jsonb_typeof(collaborator) IS DISTINCT FROM 'string' THEN
        RAISE EXCEPTION 'PLAN_SNAPSHOT_TASKS_INVALID' USING ERRCODE = '23514';
      END IF;
      actor := collaborator #>> '{}';
      IF actor IS DISTINCT FROM actor::uuid::text OR actor = ANY(task_participants) THEN
        RAISE EXCEPTION 'PLAN_SNAPSHOT_TASKS_INVALID' USING ERRCODE = '23514';
      END IF;
      task_participants := array_append(task_participants, actor);
    END LOOP;
    participants := participants || task_participants::uuid[];
  END LOOP;
  FOR actor IN SELECT DISTINCT unnest(participants) ORDER BY 1 LOOP
    PERFORM app.require_plan_task_participant(NEW.case_id, NEW.family_id, NEW.owner_person_id, actor::uuid);
  END LOOP;

  FOR snapshot_task IN SELECT value FROM jsonb_array_elements(NEW.tasks) LOOP
    FOR actor IN
      SELECT snapshot_task->>'ownerPersonId'
      UNION ALL
      SELECT value FROM jsonb_array_elements_text(snapshot_task->'requiredCollaboratorPersonIds')
    LOOP
      PERFORM app.require_sourced_plan_task_responsibility(NEW.case_id, NEW.family_id,
        NEW.goal_id, NEW.goal_version, NEW.owner_person_id, actor::uuid, snapshot_task->>'action');
    END LOOP;
  END LOOP;

  NEW.content_hash := encode(sha256(convert_to((
    to_jsonb(NEW) - ARRAY['id','content_hash','created_at','status','review_state','predecessor_version',
                           'review_at','intervention_instance_id']
      || jsonb_build_object('hash_format', 'v2', 'interventions', ordered_releases,
           'review_at_epoch', extract(epoch FROM NEW.review_at))
  )::text, 'UTF8')), 'hex');
  RETURN NEW;
END
$function$;

DROP TRIGGER prepare_caregiver_action_plan_draft ON plan_versions;
CREATE TRIGGER prepare_caregiver_action_plan_draft
  BEFORE INSERT ON plan_versions FOR EACH ROW WHEN (NEW.intervention_instance_id IS NOT NULL)
  EXECUTE FUNCTION app.prepare_caregiver_action_plan_draft();
CREATE TRIGGER prepare_common_plan_snapshot
  BEFORE INSERT ON plan_versions FOR EACH ROW WHEN (NEW.intervention_instance_id IS NULL)
  EXECUTE FUNCTION app.prepare_common_plan_snapshot();

CREATE FUNCTION app.guard_narrow_plan_snapshot() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $function$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('PLAN_VERSION:' || NEW.id::text, 0));
  IF EXISTS (SELECT 1 FROM public.plan_version_interventions WHERE plan_version_id=NEW.id)
     OR NOT EXISTS (
       SELECT 1 FROM public.intervention_instances
        WHERE id=NEW.intervention_instance_id AND scene_id='DIGITAL_USE' AND stream_code='FAMILY_ALLIANCE'
     ) THEN
    RAISE EXCEPTION 'CAREGIVER_DRAFT_ASSOCIATION_NOT_EXACT' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$function$;

CREATE TRIGGER guard_narrow_plan_snapshot
  BEFORE INSERT ON plan_versions FOR EACH ROW WHEN (NEW.intervention_instance_id IS NOT NULL)
  EXECUTE FUNCTION app.guard_narrow_plan_snapshot();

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
  AFTER INSERT ON plan_versions FOR EACH ROW WHEN (NEW.intervention_instance_id IS NOT NULL)
  EXECUTE FUNCTION app.link_caregiver_draft_selection();

CREATE TRIGGER immutable_plan_version_interventions
  BEFORE UPDATE OR DELETE ON plan_version_interventions
  FOR EACH ROW EXECUTE FUNCTION app.reject_caregiver_draft_history_mutation();

ALTER TABLE plan_version_interventions ENABLE ROW LEVEL SECURITY;
ALTER TABLE plan_version_interventions FORCE ROW LEVEL SECURITY;
CREATE POLICY plan_version_interventions_caregiver_read ON plan_version_interventions
  FOR SELECT TO xiaoshuyin_app USING (app.caregiver_draft_reader(family_id, plan_owner_person_id));
CREATE POLICY plan_version_interventions_migrator ON plan_version_interventions
  TO xiaoshuyin_migrator USING (true) WITH CHECK (true);
REVOKE ALL ON FUNCTION app.guard_plan_version_intervention_insert() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.guard_narrow_plan_snapshot() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.prepare_common_plan_snapshot() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.require_plan_task_participant(uuid, uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.require_sourced_plan_task_responsibility(uuid, uuid, uuid, integer, uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.link_caregiver_draft_selection() FROM PUBLIC;
REVOKE ALL ON plan_version_interventions FROM PUBLIC, xiaoshuyin_app;
GRANT SELECT ON plan_version_interventions TO xiaoshuyin_app;


-- Task rows retain the exact plan version/scope and materialized snapshot.
-- Schedule ownership remains tied to the Plan owner by its existing FK.
-- Legacy tasks already proved the owner through the old Plan/selection FKs.
-- Avoid re-scanning scoped membership without a family context during upgrade.
ALTER TABLE plan_versions ADD CONSTRAINT plan_versions_task_scope_key UNIQUE (id, case_id, family_id);
ALTER TABLE tasks
  DROP CONSTRAINT tasks_exact_plan_fk,
  DROP CONSTRAINT tasks_required_collaborators_check,
  ADD CONSTRAINT tasks_exact_version_fk FOREIGN KEY (plan_version_id, case_id, family_id)
    REFERENCES plan_versions (id, case_id, family_id) ON DELETE RESTRICT,
  ADD CONSTRAINT tasks_owner_member_fk FOREIGN KEY (family_id, owner_person_id)
    REFERENCES family_members (family_id, person_id) ON DELETE RESTRICT NOT VALID,
  ADD CONSTRAINT tasks_required_collaborators_array CHECK (jsonb_typeof(required_collaborators) = 'array');

CREATE OR REPLACE FUNCTION app.guard_caregiver_execution_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  basis public.plan_versions%ROWTYPE;
  task_snapshot jsonb;
  participant uuid;
BEGIN
  SELECT p.* INTO basis FROM public.plan_versions p
    JOIN public.cases c ON c.id=p.case_id AND c.family_id=p.family_id
   WHERE p.id=NEW.plan_version_id AND p.case_id=NEW.case_id AND p.family_id=NEW.family_id
     AND (p.owner_person_id=NEW.owner_person_id OR
          (TG_TABLE_NAME='tasks' AND p.intervention_instance_id IS NULL))
     AND p.status='ACTIVE' AND p.review_state='CURRENT'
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
    IF basis.intervention_instance_id IS NULL THEN
      FOR participant IN
        SELECT DISTINCT actor FROM (
          SELECT NEW.owner_person_id AS actor
          UNION ALL
          SELECT value::uuid FROM jsonb_array_elements_text(NEW.required_collaborators)
        ) AS actors ORDER BY actor
      LOOP
        PERFORM app.require_plan_task_participant(basis.case_id,basis.family_id,basis.owner_person_id,participant);
        PERFORM app.require_sourced_plan_task_responsibility(basis.case_id,basis.family_id,basis.goal_id,
          basis.goal_version,basis.owner_person_id,participant,NEW.action);
      END LOOP;
    END IF;
  ELSIF NEW.due_at IS DISTINCT FROM basis.review_at
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = NEW.timezone) THEN
    RAISE EXCEPTION 'CAREGIVER_EXECUTION_SCHEDULE_BASIS_INVALID' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$function$;
