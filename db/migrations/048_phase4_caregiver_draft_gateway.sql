-- Case E T005. The trusted application evaluates live external release and
-- family eligibility. PostgreSQL independently fences identity and local state.

CREATE POLICY intervention_definitions_caregiver_gateway_read
  ON public.intervention_definitions FOR SELECT TO xiaoshuyin_migrator
  USING (app_current_purpose() = 'FAMILY_MANAGEMENT'
         AND app.caregiver_draft_reader(app_family_id(), app_person_id()));

CREATE FUNCTION app.write_caregiver_draft(p_intent jsonb) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_kind text := p_intent->>'kind';
  v_actor uuid := app_person_id();
  v_family uuid := (p_intent->>'familyId')::uuid;
  v_case uuid := (p_intent->>'caseId')::uuid;
  v_case_version integer := (p_intent->>'caseVersion')::integer;
  v_goal uuid := (p_intent->>'goalId')::uuid;
  v_goal_version integer := (p_intent->>'goalVersion')::integer;
  v_formulation uuid := (p_intent->>'formulationId')::uuid;
  v_formulation_version integer := (p_intent->>'formulationVersion')::integer;
  v_definition uuid := (p_intent->>'definitionId')::uuid;
  v_definition_version integer := (p_intent->>'definitionVersion')::integer;
  v_definition_hash text := p_intent->>'definitionHash';
  v_code text := p_intent->>'interventionCode';
  v_package text := p_intent->>'scenePackageVersion';
  v_selection uuid := (p_intent->>'interventionInstanceId')::uuid;
  v_eligibility jsonb := p_intent->'eligibilityResult';
  v_release jsonb := v_eligibility->'approvalProvenance';
  v_result uuid;
BEGIN
  IF session_user <> 'xiaoshuyin_app'
     OR app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT'
     OR v_family IS DISTINCT FROM app_family_id()
     OR app.caregiver_draft_reader(v_family, v_actor) IS NOT TRUE THEN
    RAISE EXCEPTION 'CAREGIVER_DRAFT_AUTHORITY_INVALID' USING ERRCODE = '42501';
  END IF;

  PERFORM 1
    FROM public.families f
    JOIN public.family_members m ON m.family_id = f.id AND m.person_id = v_actor
    JOIN public.persons p ON p.id = m.person_id AND p.account_id = app_account_id()
    JOIN public.accounts a ON a.id = p.account_id AND a.status = 'ACTIVE'
    JOIN public.person_compliance_profiles cp ON cp.person_id = p.id AND cp.age_band = 'ADULT'
   WHERE f.id = v_family AND f.created_by_person_id = v_actor
   FOR SHARE OF f, m, p, a, cp;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CAREGIVER_DRAFT_AUTHORITY_INVALID' USING ERRCODE = '42501';
  END IF;

  IF v_kind IS NULL OR v_kind NOT IN ('SELECT_INTERVENTION', 'PROPOSE_PLAN')
     OR current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'CAREGIVER_DRAFT_COMMAND_INVALID' USING ERRCODE = '23514';
  END IF;

  PERFORM 1 FROM public.cases
   WHERE id = v_case AND family_id = v_family AND version = v_case_version
     AND status = 'OPEN' AND phase = 'PLANNING' AND is_primary
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CAREGIVER_DRAFT_CASE_NOT_CURRENT' USING ERRCODE = '23514';
  END IF;

  PERFORM 1 FROM public.problem_formulations
   WHERE id = v_formulation AND version = v_formulation_version
     AND case_id = v_case AND family_id = v_family
     AND status = 'CONFIRMED' AND review_state = 'CURRENT'
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CAREGIVER_DRAFT_FORMULATION_NOT_CURRENT' USING ERRCODE = '23514';
  END IF;

  PERFORM 1 FROM public.scene_node_states
   WHERE case_id = v_case AND family_id = v_family AND node_code = 'A1001'
     AND scene_package_version = v_package
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CAREGIVER_DRAFT_PACKAGE_NOT_CURRENT' USING ERRCODE = '23514';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('INTERVENTION_DEFINITION:DIGITAL_USE:' || v_code, 0));
  PERFORM 1 FROM public.intervention_definitions
   WHERE id = v_definition AND version = v_definition_version AND content_hash = v_definition_hash
     AND scene_id = 'DIGITAL_USE' AND intervention_code = v_code
     AND definition_state IN ('CANDIDATE', 'CURRENT');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CAREGIVER_DRAFT_DEFINITION_NOT_CURRENT' USING ERRCODE = '23514';
  END IF;

  -- Consistency/expiry checks on service-owned provenance, not a second
  -- Professional Approval verifier. No HTTP input is passed into this slot.
  IF v_eligibility->'allowed' IS DISTINCT FROM 'true'::jsonb
     OR v_eligibility->>'approvalStatus' IS DISTINCT FROM 'VALID'
     OR v_eligibility->>'sceneId' IS DISTINCT FROM 'DIGITAL_USE'
     OR v_eligibility->>'scenePackageVersion' IS DISTINCT FROM v_package
     OR v_eligibility->>'definitionId' IS DISTINCT FROM v_definition::text
     OR v_eligibility->'definitionVersion' IS DISTINCT FROM to_jsonb(v_definition_version)
     OR v_eligibility->>'definitionContentHash' IS DISTINCT FROM v_definition_hash
     OR v_eligibility->'caseRevision' IS DISTINCT FROM to_jsonb(v_case_version)
     OR v_eligibility->'formulationVersion' IS DISTINCT FROM to_jsonb(v_formulation_version)
     OR nullif(btrim(v_eligibility->>'approvalProofRef'), '') IS NULL
     OR nullif(btrim(v_eligibility->>'approvalArtifactIdentity'), '') IS NULL
     OR v_release->>'approvalProofRef' IS DISTINCT FROM v_eligibility->>'approvalProofRef'
     OR v_release->>'artifactIdentity' IS DISTINCT FROM v_eligibility->>'approvalArtifactIdentity'
     OR v_release->>'publicationStatus' IS DISTINCT FROM 'PUBLISHED'
     OR v_release->>'effectiveFrom' IS NULL
     OR NOT isfinite((v_release->>'effectiveFrom')::timestamptz)
     OR (v_release->>'effectiveFrom')::timestamptz > clock_timestamp()
     OR (v_release ? 'effectiveTo') IS NOT TRUE
     OR (
       v_release->>'effectiveTo' IS NOT NULL
       AND (NOT isfinite((v_release->>'effectiveTo')::timestamptz)
            OR (v_release->>'effectiveTo')::timestamptz <= clock_timestamp())
     ) THEN
    RAISE EXCEPTION 'CAREGIVER_DRAFT_ELIGIBILITY_INVALID' USING ERRCODE = '23514';
  END IF;

  IF v_kind = 'SELECT_INTERVENTION' THEN
    INSERT INTO public.intervention_instances (
      family_id, case_id, owner_person_id, goal_id, goal_version,
      problem_formulation_id, problem_formulation_version, scene_id, stream_code,
      scene_package_version, intervention_code, intervention_definition_id,
      intervention_definition_version, intervention_definition_hash, rationale,
      eligibility_result, dependency_refs
    ) VALUES (
      v_family, v_case, v_actor, v_goal, v_goal_version, v_formulation, v_formulation_version,
      'DIGITAL_USE', 'FAMILY_ALLIANCE', v_package, v_code, v_definition, v_definition_version,
      v_definition_hash, p_intent->>'rationale', v_eligibility, p_intent->'dependencyRefs'
    ) RETURNING id INTO v_result;
  ELSE
    PERFORM 1 FROM public.intervention_instances
     WHERE id = v_selection AND case_id = v_case AND family_id = v_family AND owner_person_id = v_actor
       AND goal_id = v_goal AND goal_version = v_goal_version
       AND intervention_definition_id = v_definition
       AND intervention_definition_version = v_definition_version
       AND intervention_definition_hash = v_definition_hash AND intervention_code = v_code
       AND scene_package_version = v_package
       AND eligibility_result->>'approvalProofRef' = v_eligibility->>'approvalProofRef'
       AND eligibility_result->>'approvalArtifactIdentity' = v_eligibility->>'approvalArtifactIdentity';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'CAREGIVER_DRAFT_SELECTION_INVALID' USING ERRCODE = '23514';
    END IF;
    INSERT INTO public.plan_versions (
      family_id, case_id, owner_person_id, goal_id, goal_version,
      problem_formulation_id, problem_formulation_version, intervention_instance_id,
      version, predecessor_plan_version_id, rationale, tasks, review_at, review_conditions,
      adjust_conditions, pause_conditions, safety_conditions, dependency_refs
    ) VALUES (
      v_family, v_case, v_actor, v_goal, v_goal_version, v_formulation, v_formulation_version,
      v_selection, (p_intent->>'version')::integer, (p_intent->>'predecessorPlanVersionId')::uuid,
      p_intent->>'rationale', p_intent->'tasks', (p_intent->>'reviewAt')::timestamptz,
      p_intent->'reviewConditions', p_intent->'adjustConditions', p_intent->'pauseConditions',
      p_intent->'safetyConditions', p_intent->'dependencyRefs'
    ) RETURNING id INTO v_result;
  END IF;
  RETURN v_result;
END
$function$;

REVOKE ALL ON FUNCTION app.write_caregiver_draft(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.write_caregiver_draft(jsonb) TO xiaoshuyin_app;

DO $block$
DECLARE current_def text;
BEGIN
  SELECT pg_get_constraintdef(oid, true) INTO current_def
    FROM pg_constraint
   WHERE conrelid = 'public.idempotency_keys'::regclass
     AND conname = 'idempotency_keys_command_type_check';
  IF current_def IS NULL OR current_def NOT LIKE 'CHECK (%' THEN
    RAISE EXCEPTION 'idempotency command authority missing';
  END IF;
  ALTER TABLE public.idempotency_keys DROP CONSTRAINT idempotency_keys_command_type_check;
  EXECUTE format(
    'ALTER TABLE public.idempotency_keys ADD CONSTRAINT idempotency_keys_command_type_check CHECK ((%s) OR command_type IN (%L,%L))',
    substring(current_def FROM 8 FOR char_length(current_def)-8),
    'CASE_SELECT_INTERVENTION',
    'CASE_PROPOSE_PLAN'
  );
END
$block$;
