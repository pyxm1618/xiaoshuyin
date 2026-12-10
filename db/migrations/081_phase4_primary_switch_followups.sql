-- Phase 4, P4-SW-01–06. Consume the existing authorized primary demotion.
-- Block Case writers and row-lock takers before installing the trigger and
-- classifying history. Ordinary Case reads can continue through the upgrade.
LOCK TABLE public.cases IN EXCLUSIVE MODE;

CREATE FUNCTION app.cancel_primary_switch_followups(
  p_family_id uuid, p_case_id uuid, p_schedule_ids uuid[]
) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  schedule_ids uuid[];
  cancellation_time timestamptz;
BEGIN
  IF public.app_family_id() IS DISTINCT FROM p_family_id THEN
    RAISE EXCEPTION 'Primary switch follow-up cancellation outside Family scope';
  END IF;

  SELECT array_agg(locked.id) INTO schedule_ids
  FROM (
    SELECT s.id
    FROM public.case_followup_schedules s
    WHERE s.family_id = p_family_id AND s.case_id = p_case_id
      AND s.status = 'SCHEDULED' AND s.node_type = 'REVIEW'
      AND s.tracking_mode = 'USER_INITIATED_RETURN'
      AND (p_schedule_ids IS NULL OR s.id = ANY(p_schedule_ids))
    ORDER BY s.plan_version_id, s.schedule_revision, s.id
    FOR UPDATE
  ) locked;
  IF schedule_ids IS NULL THEN RETURN; END IF;

  PERFORM 1
  FROM public.case_followup_schedules s
  JOIN pgboss.job j ON j.name = 'caregiver-followup'
    AND j.singleton_key = s.id::text || ':' || s.schedule_revision::text
    AND j.data = jsonb_build_object('scheduleId', s.id, 'scheduleRevision', s.schedule_revision)
  WHERE s.id = ANY(schedule_ids) AND j.state IN ('created', 'retry', 'active')
  ORDER BY s.id, s.schedule_revision, j.id
  FOR UPDATE OF j;

  cancellation_time := clock_timestamp();
  UPDATE public.case_followup_schedules
  SET status = 'CANCELLED', cancelled_at = cancellation_time
  WHERE id = ANY(schedule_ids);

  UPDATE pgboss.job j SET state = 'cancelled', completed_on = cancellation_time
  FROM public.case_followup_schedules s
  WHERE s.id = ANY(schedule_ids) AND j.name = 'caregiver-followup'
    AND j.singleton_key = s.id::text || ':' || s.schedule_revision::text
    AND j.data = jsonb_build_object('scheduleId', s.id, 'scheduleRevision', s.schedule_revision)
    AND j.state IN ('created', 'retry', 'active');
END
$function$;
ALTER FUNCTION app.cancel_primary_switch_followups(uuid, uuid, uuid[]) OWNER TO xiaoshuyin_migrator;
REVOKE ALL ON FUNCTION app.cancel_primary_switch_followups(uuid, uuid, uuid[]) FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION app.consume_primary_switch_followups() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
  PERFORM app.cancel_primary_switch_followups(NEW.family_id, NEW.id, NULL);
  RETURN NEW;
END
$function$;
ALTER FUNCTION app.consume_primary_switch_followups() OWNER TO xiaoshuyin_migrator;
REVOKE ALL ON FUNCTION app.consume_primary_switch_followups() FROM PUBLIC, xiaoshuyin_app;

CREATE TRIGGER cases_primary_switch_followups
AFTER UPDATE OF is_primary ON public.cases
FOR EACH ROW WHEN (
  OLD.is_primary AND NOT NEW.is_primary AND OLD.status <> 'CLOSED'
  AND public.app_family_id() = NEW.family_id
)
EXECUTE FUNCTION app.consume_primary_switch_followups();

DO $upgrade$
DECLARE
  prior_family text := current_setting('app.family_id', true);
  scope record;
  case_row public.cases%ROWTYPE;
  schedule_row public.case_followup_schedules%ROWTYPE;
  plan_row public.plan_versions%ROWTYPE;
  validation_row app.caregiver_plan_version_validation%ROWTYPE;
  activation_event jsonb;
  activation_count bigint;
  case_version_value jsonb;
  activation_case_version integer;
  revoke_value jsonb;
  revoke_version integer;
  revoke_versions integer[];
  cancel_ids uuid[] := ARRAY[]::uuid[];
  cancel_schedule boolean;
BEGIN
  -- The Schedule owner can enumerate only its ordinary pending workload.
  -- Read each corresponding Case and its events through FORCE RLS.
  FOR scope IN
    SELECT DISTINCT s.family_id, s.case_id
    FROM public.case_followup_schedules s
    WHERE s.status = 'SCHEDULED' AND s.node_type = 'REVIEW'
      AND s.tracking_mode = 'USER_INITIATED_RETURN'
    ORDER BY s.family_id, s.case_id
  LOOP
    PERFORM set_config('app.family_id', scope.family_id::text, true);
    SELECT c.* INTO case_row FROM public.cases c
    WHERE c.family_id = scope.family_id AND c.id = scope.case_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Primary switch follow-up upgrade: missing Case % in Family %', scope.case_id, scope.family_id;
    END IF;

    FOR schedule_row IN
      SELECT s.* FROM public.case_followup_schedules s
      WHERE s.family_id = scope.family_id AND s.case_id = scope.case_id
        AND s.status = 'SCHEDULED' AND s.node_type = 'REVIEW'
        AND s.tracking_mode = 'USER_INITIATED_RETURN'
      ORDER BY s.plan_version_id, s.schedule_revision, s.id
    LOOP
      IF NOT case_row.is_primary THEN
        cancel_ids := array_append(cancel_ids, schedule_row.id);
        CONTINUE;
      END IF;

      IF schedule_row.schedule_revision <> 1 OR schedule_row.created_reason <> 'CAREGIVER_PLAN_ACTIVATED' THEN
        RAISE EXCEPTION 'Primary switch follow-up upgrade: unknown Schedule origin (Case %, Schedule %)', case_row.id, schedule_row.id;
      END IF;
      SELECT p.* INTO plan_row FROM public.plan_versions p
      WHERE p.id = schedule_row.plan_version_id AND p.case_id = case_row.id
        AND p.family_id = scope.family_id AND p.owner_person_id = schedule_row.owner_person_id
        AND p.plan_format = 'ACTION_PLAN';
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Primary switch follow-up upgrade: missing exact Plan (Case %, Schedule %)', case_row.id, schedule_row.id;
      END IF;

      SELECT v.* INTO validation_row FROM app.caregiver_plan_version_validation v
      WHERE v.plan_version_id = plan_row.id AND v.case_id = case_row.id
        AND v.family_id = scope.family_id AND v.owner_person_id = plan_row.owner_person_id;
      IF NOT FOUND
        OR validation_row.validation_result->>'outcome' IS DISTINCT FROM 'READY_TO_CONFIRM'
        OR validation_row.validation_result->>'answer' IS DISTINCT FROM 'CAN_EXECUTE'
        OR validation_row.parent_confirmation->>'actorPersonId' IS DISTINCT FROM plan_row.owner_person_id::text
        OR jsonb_typeof(validation_row.parent_confirmation->'confirmedAt') IS DISTINCT FROM 'string'
        OR validation_row.parent_confirmation->>'confirmedAt' = '' THEN
        RAISE EXCEPTION 'Primary switch follow-up upgrade: missing exact parent confirmation (Case %, Schedule %)', case_row.id, schedule_row.id;
      END IF;

      SELECT count(*), (jsonb_agg(e.metadata)->0) INTO activation_count, activation_event
      FROM public.case_events e
      WHERE e.family_id = scope.family_id AND e.case_id = case_row.id
        AND e.event_type = 'CAREGIVER_PLAN_ACTIVATED' AND e.metadata->>'planVersionId' = plan_row.id::text;
      IF activation_count <> 1 OR activation_event->>'caseId' IS DISTINCT FROM case_row.id::text
        OR activation_event->'version' IS DISTINCT FROM to_jsonb(plan_row.version)
        OR activation_event->>'contentHash' IS DISTINCT FROM plan_row.content_hash
        OR activation_event->>'validationId' IS DISTINCT FROM validation_row.validation_id::text THEN
        RAISE EXCEPTION 'Primary switch follow-up upgrade: invalid activation event (Case %, Schedule %)', case_row.id, schedule_row.id;
      END IF;

      case_version_value := validation_row.validation_basis->'caseVersion';
      IF jsonb_typeof(case_version_value) IS DISTINCT FROM 'number'
        OR case_version_value::text !~ '^[1-9][0-9]{0,9}$' THEN
        RAISE EXCEPTION 'Primary switch follow-up upgrade: invalid validation Case version (Case %, Schedule %)', case_row.id, schedule_row.id;
      END IF;
      IF case_version_value::text::bigint >= case_row.version THEN
        RAISE EXCEPTION 'Primary switch follow-up upgrade: activation exceeds current Case version (Case %, Schedule %)', case_row.id, schedule_row.id;
      END IF;
      activation_case_version := case_version_value::text::integer + 1;

      revoke_versions := ARRAY[]::integer[];
      cancel_schedule := false;
      FOR revoke_value IN
        SELECT e.metadata->'version' FROM public.case_events e
        WHERE e.family_id = scope.family_id AND e.case_id = case_row.id
          AND e.event_type = 'CASE_PRIMARY_REVOKED'
      LOOP
        IF jsonb_typeof(revoke_value) IS DISTINCT FROM 'number' OR revoke_value::text !~ '^[1-9][0-9]{0,9}$' THEN
          RAISE EXCEPTION 'Primary switch follow-up upgrade: invalid revoke Case version (Case %, Schedule %)', case_row.id, schedule_row.id;
        END IF;
        IF revoke_value::text::bigint > case_row.version THEN
          RAISE EXCEPTION 'Primary switch follow-up upgrade: revoke exceeds current Case version (Case %, Schedule %)', case_row.id, schedule_row.id;
        END IF;
        revoke_version := revoke_value::text::integer;
        IF revoke_version = activation_case_version OR revoke_version = ANY(revoke_versions) THEN
          RAISE EXCEPTION 'Primary switch follow-up upgrade: conflicting revoke Case version (Case %, Schedule %)', case_row.id, schedule_row.id;
        END IF;
        revoke_versions := array_append(revoke_versions, revoke_version);
        cancel_schedule := cancel_schedule OR revoke_version > activation_case_version;
      END LOOP;

      -- The switch writes revoke, target assignment and audit in one transaction.
      -- Enumerate every identifiable source before comparing the three records,
      -- including an audit with a known old Case and a malformed target.
      IF EXISTS (
        WITH revokes AS (
          SELECT e.actor_account_id, e.metadata->'version' AS version,
            e.metadata->'newPrimaryCaseId' AS target, e.metadata->'reason' AS reason
          FROM public.case_events e
          WHERE e.family_id = scope.family_id AND e.case_id = case_row.id
            AND e.event_type = 'CASE_PRIMARY_REVOKED'
        ), assignments AS (
          SELECT e.actor_account_id, e.metadata->'version' AS version,
            to_jsonb(e.case_id) AS target, e.metadata->'reason' AS reason
          FROM public.case_events e
          WHERE e.family_id = scope.family_id AND e.event_type = 'CASE_PRIMARY_ASSIGNED'
            AND e.metadata->>'previousPrimaryCaseId' = case_row.id::text
        ), audits AS (
          SELECT a.actor_account_id, a.metadata->'previousVersion' AS revoke_version,
            a.metadata->'newVersion' AS assigned_version, to_jsonb(a.resource_id) AS target,
            a.metadata->'reason' AS reason,
            (a.resource_type IS DISTINCT FROM 'CASE' OR a.resource_id IS NULL
              OR a.metadata->'newPrimaryCaseId' IS DISTINCT FROM to_jsonb(a.resource_id)
              OR a.metadata->'targetCaseId' IS DISTINCT FROM to_jsonb(a.resource_id)) AS invalid_target
          FROM public.business_audit_events a
          WHERE a.family_id = scope.family_id AND a.event_type = 'CASE_PRIMARY_SWITCHED'
            AND a.metadata->>'previousPrimaryCaseId' = case_row.id::text
        ), audited_revokes AS (
          SELECT a.actor_account_id, a.revoke_version, a.target, a.reason FROM audits a
        ), audited_assignments AS (
          SELECT actor_account_id, assigned_version, target, reason FROM audits
        )
        (SELECT a.actor_account_id, a.revoke_version, a.target, a.reason FROM audits a WHERE a.invalid_target)
        UNION ALL
        (SELECT * FROM revokes EXCEPT ALL SELECT * FROM audited_revokes)
        UNION ALL
        (SELECT * FROM audited_revokes EXCEPT ALL SELECT * FROM revokes)
        UNION ALL
        (SELECT * FROM assignments EXCEPT ALL SELECT * FROM audited_assignments)
        UNION ALL
        (SELECT * FROM audited_assignments EXCEPT ALL SELECT * FROM assignments)
      ) THEN
        RAISE EXCEPTION 'Primary switch follow-up upgrade: inconsistent switch history (Case %, Schedule %)', case_row.id, schedule_row.id;
      END IF;

      IF cancel_schedule THEN cancel_ids := array_append(cancel_ids, schedule_row.id); END IF;
    END LOOP;
  END LOOP;

  -- Finish all preflight decisions before cancelling the first row.
  FOR scope IN
    SELECT s.family_id, s.case_id, array_agg(s.id) AS schedule_ids
    FROM public.case_followup_schedules s
    WHERE s.id = ANY(cancel_ids)
    GROUP BY s.family_id, s.case_id
    ORDER BY s.family_id, s.case_id
  LOOP
    PERFORM set_config('app.family_id', scope.family_id::text, true);
    PERFORM app.cancel_primary_switch_followups(scope.family_id, scope.case_id, scope.schedule_ids);
  END LOOP;
  PERFORM set_config('app.family_id', coalesce(prior_family, ''), true);
END
$upgrade$;
