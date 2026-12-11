-- T007 / NR1–NR3. Project the latest settled caregiver CONTINUE, while the
-- existing exact-Plan reader retains the full schedule history.
CREATE FUNCTION app.read_caregiver_current_confirmed_return(p_case_id uuid)
RETURNS TABLE (candidate jsonb)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  family uuid := public.app_family_id();
  person uuid := public.app_person_id();
  account uuid := public.app_account_id();
  kase public.cases%ROWTYPE;
  plan public.plan_versions%ROWTYPE;
  schedule public.case_followup_schedules%ROWTYPE;
BEGIN
  IF session_user <> 'xiaoshuyin_app' OR public.app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT'
     OR app.caregiver_draft_reader(family, person) IS NOT TRUE THEN RETURN; END IF;

  PERFORM 1 FROM public.accounts a
    JOIN public.persons p ON p.account_id = a.id
    JOIN public.family_members m ON m.person_id = p.id AND m.family_id = family
    JOIN public.families f ON f.id = m.family_id AND f.created_by_person_id = p.id
    JOIN public.person_compliance_profiles cp ON cp.person_id = p.id
   WHERE a.id = account AND a.status = 'ACTIVE' AND p.id = person
     AND cp.age_band = 'ADULT' AND NOT cp.minor_mode
     AND nullif(btrim(cp.verified_source::text), '') IS NOT NULL AND cp.effective_at <= clock_timestamp()
   FOR SHARE OF a, p, m, f, cp;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT c.* INTO kase FROM public.cases c
   WHERE c.id = p_case_id AND c.family_id = family FOR SHARE;
  IF NOT FOUND THEN RETURN; END IF;

  -- Select across all owners and sources before checking eligibility. A newer
  -- valid replacement must suppress the old arrangement even if undisclosable.
  SELECT p.* INTO plan FROM public.plan_versions p
   WHERE p.case_id = kase.id AND p.family_id = family
     AND p.status IN ('ACTIVE', 'PAUSED', 'SUPERSEDED')
   ORDER BY p.version DESC LIMIT 1 FOR SHARE;
  IF NOT FOUND OR plan.status = 'SUPERSEDED' OR plan.owner_person_id <> person
     OR plan.plan_format <> 'ACTION_PLAN' THEN RETURN NEXT; RETURN; END IF;

  PERFORM 1 FROM public.plan_version_interventions link
    JOIN public.intervention_instances i ON i.id = link.intervention_instance_id
      AND i.case_id = plan.case_id AND i.family_id = plan.family_id AND i.owner_person_id = person
   WHERE link.plan_version_id = plan.id AND link.position = 1 AND i.id = plan.intervention_instance_id
     AND i.scene_id = 'DIGITAL_USE' AND i.stream_code = 'FAMILY_ALLIANCE'
     AND NOT EXISTS (SELECT 1 FROM public.plan_version_interventions extra
       WHERE extra.plan_version_id = plan.id AND extra.position <> 1)
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(plan.tasks) task
       WHERE task->>'ownerPersonId' IS DISTINCT FROM person::text
          OR task->'requiredCollaboratorPersonIds' IS DISTINCT FROM '[]'::jsonb)
   FOR SHARE OF link, i;
  IF NOT FOUND THEN RETURN NEXT; RETURN; END IF;

  SELECT s.* INTO schedule FROM public.case_followup_schedules s
   WHERE s.plan_version_id = plan.id AND s.case_id = kase.id AND s.family_id = family AND s.owner_person_id = person
   ORDER BY s.schedule_revision DESC LIMIT 1 FOR SHARE;
  IF NOT FOUND OR schedule.created_reason <> 'CAREGIVER_REVIEW_CONTINUED' OR schedule.node_type <> 'REVIEW'
     OR schedule.tracking_mode <> 'USER_INITIATED_RETURN' OR schedule.review_version IS DISTINCT FROM 2
     OR NOT EXISTS (SELECT 1 FROM pg_timezone_names z WHERE z.name = schedule.timezone)
     OR EXISTS (SELECT 1 FROM public.case_followup_schedules other
       WHERE other.plan_version_id = plan.id AND other.id <> schedule.id AND other.status = 'SCHEDULED')
  THEN RETURN NEXT; RETURN; END IF;

  IF schedule.status = 'SCHEDULED' THEN
    IF kase.status <> 'OPEN' OR kase.phase <> 'EXECUTION' OR NOT kase.is_primary
       OR plan.status <> 'ACTIVE' OR plan.review_state <> 'CURRENT' THEN RETURN NEXT; RETURN; END IF;
  ELSIF schedule.status <> 'CANCELLED' OR schedule.cancelled_at IS NULL THEN
    RETURN NEXT; RETURN;
  END IF;

  IF (SELECT count(*) FROM public.reviews r
    JOIN public.reviews opened ON opened.review_id = r.review_id AND opened.version = 1
      AND opened.case_id = r.case_id AND opened.family_id = r.family_id AND opened.plan_version_id = r.plan_version_id
      AND opened.plan_version = r.plan_version AND opened.plan_content_hash = r.plan_content_hash
      AND opened.reviewer_source = r.reviewer_source AND opened.review_scope = r.review_scope
      AND opened.completed_at = r.completed_at AND opened.case_overall_open_snapshot IS NOT NULL
    JOIN app.caregiver_plan_version_validation v ON v.plan_version_id = plan.id
      AND v.case_id = kase.id AND v.family_id = family AND v.owner_person_id = person
    JOIN app.caregiver_case_review_proofs proof ON proof.review_id = r.review_id AND proof.review_version = r.version
      AND proof.case_id = r.case_id AND proof.family_id = r.family_id AND proof.plan_version_id = r.plan_version_id
      AND proof.plan_version = r.plan_version AND proof.plan_content_hash = r.plan_content_hash
   WHERE r.review_id = schedule.review_id AND r.version = schedule.review_version AND r.case_id = kase.id
     AND r.family_id = family AND r.plan_version_id = plan.id AND r.plan_version = plan.version
     AND r.plan_content_hash = plan.content_hash AND r.review_scope = 'CASE_OVERALL' AND r.reviewer_source = person
     AND r.next_action = 'CONTINUE' AND r.completed_at IS NOT NULL AND r.case_overall_completed_snapshot IS NOT NULL
     AND v.parent_confirmation->>'actorPersonId' = person::text
     AND v.parent_confirmation = r.case_overall_completed_snapshot->'planSnapshot'->'confirmation'
     AND v.validation_result->>'answer' = 'CAN_EXECUTE' AND v.validation_result->>'outcome' = 'READY_TO_CONFIRM'
     AND v.validation_result->>'contentHash' = plan.content_hash AND v.validation_result->'version' = to_jsonb(plan.version)
     AND proof.operation = 'CASE_COMPLETE_REVIEW' AND proof.action = 'CONTINUE'
     AND proof.account_id = account AND proof.person_id = person AND proof.history_settled AND proof.consumed
     AND proof.issued_at = r.completed_at
     AND proof.snapshot_digest = encode(sha256(convert_to(r.case_overall_completed_snapshot::text, 'UTF8')), 'hex')
     AND proof.effects = jsonb_build_array(jsonb_build_object(
       'type', 'FOLLOWUP', 'id', schedule.id, 'revision', schedule.schedule_revision, 'effect', 'CREATED'))
  ) <> 1 THEN RETURN NEXT; RETURN; END IF;

  candidate := jsonb_build_object(
    'planVersionId', plan.id, 'reviewId', schedule.review_id, 'state', schedule.status,
    'dueAt', to_char(schedule.due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'timezone', schedule.timezone);
  RETURN NEXT;
END
$function$;

REVOKE ALL ON FUNCTION app.read_caregiver_current_confirmed_return(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_caregiver_current_confirmed_return(uuid) TO xiaoshuyin_app;
