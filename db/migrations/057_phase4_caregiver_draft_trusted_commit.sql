-- Phase 4 T004: only the purpose-isolated verifier can invoke the draft writer.
CREATE TABLE app.caregiver_draft_commit_keys (
  key_id text PRIMARY KEY CHECK (key_id ~ '^[a-zA-Z0-9_-]{1,64}$'),
  secret bytea NOT NULL CHECK (octet_length(secret) = 32),
  accept_until timestamptz CHECK (isfinite(accept_until))
);
REVOKE ALL ON TABLE app.caregiver_draft_commit_keys FROM PUBLIC, xiaoshuyin_app;
REVOKE ALL ON FUNCTION app.write_caregiver_draft(jsonb) FROM PUBLIC, xiaoshuyin_app;

CREATE OR REPLACE FUNCTION app.write_caregiver_draft(p_intent jsonb) RETURNS uuid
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
  v_expected_result uuid := (p_intent->>'resultId')::uuid;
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
     OR (v_release->>'effectiveTo' IS NOT NULL AND NOT isfinite((v_release->>'effectiveTo')::timestamptz)) THEN
    RAISE EXCEPTION 'CAREGIVER_DRAFT_ELIGIBILITY_INVALID' USING ERRCODE = '23514';
  END IF;
  -- The private verifier classifies the deadline that actually limited its proof.
  IF (v_release->>'effectiveTo')::timestamptz <= clock_timestamp() THEN
    RETURN NULL;
  END IF;

  IF v_kind = 'SELECT_INTERVENTION' THEN
    INSERT INTO public.intervention_instances (
      id, family_id, case_id, owner_person_id, goal_id, goal_version,
      problem_formulation_id, problem_formulation_version, scene_id, stream_code,
      scene_package_version, intervention_code, intervention_definition_id,
      intervention_definition_version, intervention_definition_hash, rationale,
      eligibility_result, dependency_refs
    ) VALUES (
      v_expected_result, v_family, v_case, v_actor, v_goal, v_goal_version, v_formulation, v_formulation_version,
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
      id, family_id, case_id, owner_person_id, goal_id, goal_version,
      problem_formulation_id, problem_formulation_version, intervention_instance_id,
      version, predecessor_plan_version_id, rationale, tasks, review_at, review_conditions,
      adjust_conditions, pause_conditions, safety_conditions, dependency_refs
    ) VALUES (
      v_expected_result, v_family, v_case, v_actor, v_goal, v_goal_version, v_formulation, v_formulation_version,
      v_selection, (p_intent->>'version')::integer, (p_intent->>'predecessorPlanVersionId')::uuid,
      p_intent->>'rationale', p_intent->'tasks', (p_intent->>'reviewAt')::timestamptz,
      p_intent->'reviewConditions', p_intent->'adjustConditions', p_intent->'pauseConditions',
      p_intent->'safetyConditions', p_intent->'dependencyRefs'
    ) RETURNING id INTO v_result;
  END IF;
  RETURN v_result;
END
$function$;

CREATE FUNCTION app.commit_caregiver_draft(p_key_id text, p_payload text, p_mac bytea)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  protocol constant text := 'xiaoshuyin.phase4.caregiver-draft.commit.v1';
  envelope_fields constant text[] := ARRAY[
    'protocol','operation','transactionId','accountId','personId','sessionEpoch','sessionExpiresAt',
    'familyId','caseId','purpose','requestCanonical','requestHash','idempotencyKeyHash','issuedAt',
    'expiresAt','releaseSetBasis','intent'
  ];
  common_fields constant text[] := ARRAY[
    'kind','resultId','familyId','caseId','caseVersion','goalId','goalVersion','formulationId',
    'formulationVersion','definitionId','definitionVersion','definitionHash','interventionCode',
    'scenePackageVersion','rationale','eligibilityResult','dependencyRefs'
  ];
  proposal_fields constant text[] := ARRAY[
    'interventionInstanceId','version','predecessorPlanVersionId','tasks','reviewAt','reviewConditions',
    'adjustConditions','pauseConditions','safetyConditions'
  ];
  eligibility_fields constant text[] := ARRAY[
    'allowed','definitionId','definitionVersion','definitionContentHash','sceneId','scenePackageVersion',
    'approvalProofRef','approvalArtifactIdentity','approvalProvenance','approvalStatus',
    'professionalAuthorityBlockers','missingFormulationDependencies','missingEvidenceRequirements',
    'ageScopeResult','applicableConditionResult','exclusionHits','participationRequirements','consentResult',
    'complianceResult','combinationConflicts','safetyResult','reasonCodes','blockers','evidenceRefs',
    'caseRevision','formulationVersion','dependencyRevisionRefs','definitionRef'
  ];
  approval_fields constant text[] := ARRAY[
    'approvalProofRef','artifactIdentity','reviewerIdentityRef','staffAssignmentRef','staffAuthorityScopeRef',
    'qualificationRef','qualificationScopeRef','sourceRefs','approvalScope','reviewedAt','effectiveFrom',
    'effectiveTo','publicationStatus','publishedAt'
  ];
  task_fields constant text[] := ARRAY[
    'ownerPersonId','action','triggerOrCadence','observationMethod','supportOrBarrierPlan','requiredCollaboratorPersonIds'
  ];
  signing_key bytea;
  key_cutoff timestamptz;
  crypto_schema name;
  expected_mac bytea;
  difference integer := 0;
  envelope jsonb;
  intent jsonb;
  intent_fields text[];
  eligibility jsonb;
  approval jsonb;
  release_ref jsonb;
  request jsonb;
  request_command jsonb;
  request_body jsonb;
  execution jsonb;
  task jsonb;
  field text;
  operation text;
  proposal boolean;
  v_session_epoch integer;
  session_expires_at timestamptz;
  issued_at timestamptz;
  expires_at timestamptz;
  release_expires_at timestamptz;
  release_starts_at timestamptz;
  now_at timestamptz;
  result_id uuid;
  written_id uuid;
BEGIN
  IF session_user <> 'xiaoshuyin_app' OR p_key_id IS NULL OR p_key_id !~ '^[a-zA-Z0-9_-]{1,64}$'
     OR p_payload IS NULL OR octet_length(convert_to(p_payload, 'UTF8')) > 1048576
     OR octet_length(p_mac) IS DISTINCT FROM 32 THEN
    RAISE EXCEPTION 'CAREGIVER_DRAFT_TRUSTED_COMMIT_REQUIRED' USING ERRCODE = '42501';
  END IF;

  SELECT secret, accept_until INTO signing_key, key_cutoff
    FROM app.caregiver_draft_commit_keys
   WHERE key_id = p_key_id FOR SHARE;

  -- Resolve only the installed extension in an administrator-controlled schema.
  SELECT n.nspname INTO crypto_schema FROM pg_extension e
    JOIN pg_namespace n ON n.oid = e.extnamespace
   WHERE e.extname = 'pgcrypto'
     AND NOT has_schema_privilege(session_user, n.oid, 'CREATE');
  IF signing_key IS NULL OR key_cutoff <= clock_timestamp() OR crypto_schema IS NULL THEN
    RAISE EXCEPTION 'CAREGIVER_DRAFT_TRUSTED_COMMIT_REQUIRED' USING ERRCODE = '42501';
  END IF;

  EXECUTE format('SELECT %I.hmac($1, $2, $3)', crypto_schema)
    INTO expected_mac USING convert_to(protocol || ':' || p_key_id || ':' || p_payload, 'UTF8'),
      signing_key, 'sha256'::text;
  FOR byte_index IN 0..31 LOOP
    difference := difference | (get_byte(expected_mac, byte_index) # get_byte(p_mac, byte_index));
  END LOOP;
  IF difference IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
  END IF;

  BEGIN
    envelope := p_payload::jsonb;
    intent := envelope->'intent';
    operation := envelope->>'operation';
    proposal := operation = 'CASE_PROPOSE_PLAN';
    intent_fields := common_fields || CASE WHEN proposal THEN proposal_fields ELSE ARRAY[]::text[] END;
    IF jsonb_typeof(envelope) IS DISTINCT FROM 'object' OR NOT (envelope ?& envelope_fields)
       OR envelope - envelope_fields <> '{}'::jsonb
       OR jsonb_typeof(intent) IS DISTINCT FROM 'object' OR NOT (intent ?& intent_fields)
       OR intent - intent_fields <> '{}'::jsonb
       OR envelope->>'protocol' IS DISTINCT FROM protocol
       OR (operation IN ('CASE_SELECT_INTERVENTION','CASE_PROPOSE_PLAN')) IS NOT TRUE
       OR intent->>'kind' IS DISTINCT FROM (CASE WHEN proposal THEN 'PROPOSE_PLAN' ELSE 'SELECT_INTERVENTION' END)
       OR current_setting('transaction_isolation') <> 'read committed'
       OR envelope->>'transactionId' IS DISTINCT FROM pg_current_xact_id()::text
       OR public.app_account_id() IS NULL OR envelope->>'accountId' IS DISTINCT FROM public.app_account_id()::text
       OR public.app_person_id() IS NULL OR envelope->>'personId' IS DISTINCT FROM public.app_person_id()::text
       OR public.app_family_id() IS NULL OR envelope->>'familyId' IS DISTINCT FROM public.app_family_id()::text
       OR envelope->>'purpose' IS DISTINCT FROM 'FAMILY_MANAGEMENT'
       OR public.app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT'
       OR envelope->'familyId' IS DISTINCT FROM intent->'familyId'
       OR envelope->'caseId' IS DISTINCT FROM intent->'caseId'
       OR (envelope->>'idempotencyKeyHash' ~ '^[a-f0-9]{64}$') IS NOT TRUE THEN
      RAISE EXCEPTION 'CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
    END IF;
    FOREACH field IN ARRAY ARRAY[
      'protocol','operation','transactionId','accountId','personId','sessionExpiresAt','familyId',
      'caseId','purpose','requestCanonical','requestHash','idempotencyKeyHash','issuedAt','expiresAt'
    ] LOOP
      IF jsonb_typeof(envelope->field) IS DISTINCT FROM 'string' THEN
        RAISE EXCEPTION 'CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
      END IF;
    END LOOP;
    IF jsonb_typeof(envelope->'sessionEpoch') IS DISTINCT FROM 'number'
       OR (envelope->>'sessionEpoch' ~ '^(0|[1-9][0-9]*)$') IS NOT TRUE THEN
      RAISE EXCEPTION 'CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
    END IF;
    v_session_epoch := (envelope->>'sessionEpoch')::integer;
    issued_at := (envelope->>'issuedAt')::timestamptz;
    expires_at := (envelope->>'expiresAt')::timestamptz;
    session_expires_at := (envelope->>'sessionExpiresAt')::timestamptz;
    IF (isfinite(issued_at) AND isfinite(expires_at) AND isfinite(session_expires_at)
        AND issued_at <= clock_timestamp() AND issued_at < expires_at
        AND expires_at - issued_at <= interval '30 seconds' AND expires_at <= session_expires_at
        AND (key_cutoff IS NULL OR expires_at <= key_cutoff)) IS NOT TRUE THEN
      RAISE EXCEPTION 'CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
    END IF;

    FOREACH field IN ARRAY (ARRAY['caseVersion','goalVersion','formulationVersion','definitionVersion']
                         || CASE WHEN proposal THEN ARRAY['version'] ELSE ARRAY[]::text[] END) LOOP
      IF jsonb_typeof(intent->field) IS DISTINCT FROM 'number'
         OR (intent->>field ~ '^[1-9][0-9]*$') IS NOT TRUE
         OR (intent->>field)::integer < 1 THEN
        RAISE EXCEPTION 'CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
      END IF;
    END LOOP;
    FOREACH field IN ARRAY (ARRAY['resultId','familyId','caseId','goalId','formulationId','definitionId']
                         || CASE WHEN proposal THEN ARRAY['interventionInstanceId'] ELSE ARRAY[]::text[] END) LOOP
      IF jsonb_typeof(intent->field) IS DISTINCT FROM 'string'
         OR (intent->>field)::uuid::text IS DISTINCT FROM intent->>field THEN
        RAISE EXCEPTION 'CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
      END IF;
    END LOOP;
    FOREACH field IN ARRAY ARRAY['interventionCode','scenePackageVersion','rationale'] LOOP
      IF jsonb_typeof(intent->field) IS DISTINCT FROM 'string' OR btrim(intent->>field) = '' THEN
        RAISE EXCEPTION 'CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
      END IF;
    END LOOP;
    result_id := (intent->>'resultId')::uuid;
    IF uuid_extract_version(result_id) IS DISTINCT FROM 7
       OR jsonb_typeof(intent->'definitionHash') IS DISTINCT FROM 'string'
       OR (intent->>'definitionHash' ~ '^[a-f0-9]{64}$') IS NOT TRUE
       OR jsonb_typeof(intent->'dependencyRefs') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
    END IF;

    request := (envelope->>'requestCanonical')::jsonb;
    request_command := request->'command';
    request_body := request_command->'body';
    release_ref := jsonb_build_object('id', intent->'definitionId',
      'version', intent->'definitionVersion', 'contentHash', intent->'definitionHash');
    IF encode(sha256(convert_to(envelope->>'requestCanonical', 'UTF8')), 'hex') IS DISTINCT FROM envelope->>'requestHash'
       OR request IS DISTINCT FROM jsonb_build_object('familyId', intent->'familyId', 'caseId', intent->'caseId',
         'expectedCaseVersion', intent->'caseVersion', 'command', request_command)
       OR request_body->'goal' IS DISTINCT FROM jsonb_build_object('id', intent->'goalId', 'version', intent->'goalVersion') THEN
      RAISE EXCEPTION 'CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
    END IF;
    IF proposal THEN
      execution := request_body->'caregiverExecution';
      IF request_command IS DISTINCT FROM jsonb_build_object('action', operation, 'body', request_body)
         OR request_body IS DISTINCT FROM (jsonb_build_object('goal', request_body->'goal',
              'interventionInstanceId', intent->'interventionInstanceId', 'reviewAt', intent->'reviewAt',
              'caregiverExecution', execution) ||
              CASE WHEN intent->'predecessorPlanVersionId' = 'null'::jsonb THEN '{}'::jsonb
                   ELSE jsonb_build_object('predecessorPlanVersionId', intent->'predecessorPlanVersionId') END)
         OR (intent->'predecessorPlanVersionId' <> 'null'::jsonb AND
             ((intent->>'predecessorPlanVersionId')::uuid::text IS DISTINCT FROM intent->>'predecessorPlanVersionId'
              OR jsonb_typeof(intent->'predecessorPlanVersionId') IS DISTINCT FROM 'string'))
         OR jsonb_typeof(intent->'reviewAt') IS DISTINCT FROM 'string'
         OR isfinite((intent->>'reviewAt')::timestamptz) IS NOT TRUE
         OR jsonb_typeof(execution) IS DISTINCT FROM 'object'
         OR NOT (execution ?& ARRAY['triggerOrCadence','burden','barrierPlan'])
         OR execution - ARRAY['triggerOrCadence','burden','barrierPlan'] <> '{}'::jsonb
         OR jsonb_typeof(intent->'tasks') IS DISTINCT FROM 'array'
         OR jsonb_array_length(intent->'tasks') = 0 THEN
        RAISE EXCEPTION 'CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
      END IF;
      FOREACH field IN ARRAY ARRAY['triggerOrCadence','burden','barrierPlan'] LOOP
        IF jsonb_typeof(execution->field) IS DISTINCT FROM 'string' OR btrim(execution->>field) = '' THEN
          RAISE EXCEPTION 'CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
        END IF;
      END LOOP;
      FOREACH field IN ARRAY ARRAY['reviewConditions','adjustConditions','pauseConditions','safetyConditions'] LOOP
        IF jsonb_typeof(intent->field) IS DISTINCT FROM 'array' OR jsonb_array_length(intent->field) = 0
           OR EXISTS (SELECT FROM jsonb_array_elements(intent->field) AS entry(value)
                       WHERE jsonb_typeof(value) IS DISTINCT FROM 'string') THEN
          RAISE EXCEPTION 'CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
        END IF;
      END LOOP;
      FOR task IN SELECT value FROM jsonb_array_elements(intent->'tasks') LOOP
        IF jsonb_typeof(task) IS DISTINCT FROM 'object' OR NOT (task ?& task_fields) OR task - task_fields <> '{}'::jsonb
           OR task->'ownerPersonId' IS DISTINCT FROM envelope->'personId'
           OR task->'requiredCollaboratorPersonIds' IS DISTINCT FROM '[]'::jsonb
           OR task->'triggerOrCadence' IS DISTINCT FROM execution->'triggerOrCadence'
           OR task->>'supportOrBarrierPlan' IS DISTINCT FROM ((execution->>'burden') || E'\n' || (execution->>'barrierPlan')) THEN
          RAISE EXCEPTION 'CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
        END IF;
        FOREACH field IN ARRAY ARRAY['action','triggerOrCadence','observationMethod','supportOrBarrierPlan'] LOOP
          IF jsonb_typeof(task->field) IS DISTINCT FROM 'string' OR btrim(task->>field) = '' THEN
            RAISE EXCEPTION 'CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
          END IF;
        END LOOP;
      END LOOP;
    ELSE
      IF request_command IS DISTINCT FROM jsonb_build_object('action', operation, 'code',
           intent->'interventionCode', 'body', jsonb_build_object('goal', request_body->'goal',
             'release', jsonb_build_object('definitionId', intent->'definitionId',
               'definitionVersion', intent->'definitionVersion', 'contentHash', intent->'definitionHash'))) THEN
        RAISE EXCEPTION 'CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
      END IF;
    END IF;

    eligibility := intent->'eligibilityResult';
    approval := eligibility->'approvalProvenance';
    IF jsonb_typeof(eligibility) IS DISTINCT FROM 'object' OR NOT (eligibility ?& eligibility_fields)
       OR eligibility - eligibility_fields <> '{}'::jsonb
       OR eligibility->'definitionRef' IS DISTINCT FROM
          (release_ref || jsonb_build_object('sceneId', 'DIGITAL_USE', 'interventionCode', intent->'interventionCode'))
       OR eligibility->'definitionId' IS DISTINCT FROM intent->'definitionId'
       OR eligibility->'definitionVersion' IS DISTINCT FROM intent->'definitionVersion'
       OR eligibility->'definitionContentHash' IS DISTINCT FROM intent->'definitionHash'
       OR eligibility->'sceneId' IS DISTINCT FROM '"DIGITAL_USE"'::jsonb
       OR eligibility->'scenePackageVersion' IS DISTINCT FROM intent->'scenePackageVersion'
       OR eligibility->'caseRevision' IS DISTINCT FROM intent->'caseVersion'
       OR eligibility->'formulationVersion' IS DISTINCT FROM intent->'formulationVersion'
       OR eligibility->'allowed' IS DISTINCT FROM 'true'::jsonb
       OR eligibility->>'approvalStatus' IS DISTINCT FROM 'VALID'
       OR eligibility->>'ageScopeResult' IS DISTINCT FROM 'MATCH'
       OR eligibility->>'applicableConditionResult' IS DISTINCT FROM 'MATCH'
       OR eligibility->>'consentResult' IS DISTINCT FROM 'ALLOW'
       OR eligibility->>'complianceResult' IS DISTINCT FROM 'ALLOW'
       OR eligibility->>'safetyResult' IS DISTINCT FROM 'ALLOW'
       OR eligibility->'blockers' IS DISTINCT FROM '[]'::jsonb
       OR eligibility->'reasonCodes' IS DISTINCT FROM '[]'::jsonb
       OR eligibility->'combinationConflicts' IS DISTINCT FROM '[]'::jsonb
       OR jsonb_typeof(approval) IS DISTINCT FROM 'object' OR NOT (approval ?& approval_fields)
       OR approval - approval_fields <> '{}'::jsonb
       OR approval->'publicationStatus' IS DISTINCT FROM '"PUBLISHED"'::jsonb
       OR approval->'approvalProofRef' IS DISTINCT FROM eligibility->'approvalProofRef'
       OR approval->'artifactIdentity' IS DISTINCT FROM eligibility->'approvalArtifactIdentity'
       OR envelope->'releaseSetBasis' IS DISTINCT FROM jsonb_build_object(
         'scope', jsonb_build_object('familyId', intent->'familyId', 'caseId', intent->'caseId',
           'scenePackageVersion', intent->'scenePackageVersion'),
         'definitions', jsonb_build_array(release_ref),
         'eligibilityDigest', encode(sha256(convert_to(
           (p_payload::json->'intent'->'eligibilityResult')::text, 'UTF8')), 'hex')
       ) THEN
      RAISE EXCEPTION 'CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
    END IF;
    FOREACH field IN ARRAY ARRAY['professionalAuthorityBlockers','missingFormulationDependencies',
      'missingEvidenceRequirements','exclusionHits','participationRequirements','evidenceRefs','dependencyRevisionRefs'] LOOP
      IF jsonb_typeof(eligibility->field) IS DISTINCT FROM 'array'
         OR EXISTS (SELECT FROM jsonb_array_elements(eligibility->field) AS entry(value)
                     WHERE jsonb_typeof(value) IS DISTINCT FROM 'string') THEN
        RAISE EXCEPTION 'CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
      END IF;
    END LOOP;
    FOREACH field IN ARRAY approval_fields LOOP
      CONTINUE WHEN field IN ('sourceRefs','effectiveTo');
      IF jsonb_typeof(approval->field) IS DISTINCT FROM 'string' OR btrim(approval->>field) = '' THEN
        RAISE EXCEPTION 'CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
      END IF;
    END LOOP;
    IF jsonb_typeof(approval->'sourceRefs') IS DISTINCT FROM 'array'
       OR EXISTS (SELECT FROM jsonb_array_elements(approval->'sourceRefs') AS entry(value)
                   WHERE jsonb_typeof(value) IS DISTINCT FROM 'string')
       OR jsonb_typeof(approval->'effectiveTo') NOT IN ('string','null')
       OR isfinite((approval->>'reviewedAt')::timestamptz) IS NOT TRUE
       OR isfinite((approval->>'publishedAt')::timestamptz) IS NOT TRUE THEN
      RAISE EXCEPTION 'CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
    END IF;
    release_starts_at := (approval->>'effectiveFrom')::timestamptz;
    release_expires_at := (approval->>'effectiveTo')::timestamptz;
    IF isfinite(release_starts_at) IS NOT TRUE OR release_starts_at > clock_timestamp()
       OR (release_expires_at IS NOT NULL AND
           (NOT isfinite(release_expires_at) OR release_starts_at >= release_expires_at OR expires_at > release_expires_at)) THEN
      RAISE EXCEPTION 'CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
    END IF;
  EXCEPTION WHEN data_exception THEN
    RAISE EXCEPTION 'CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
  END;

  PERFORM 1 FROM public.accounts a JOIN public.persons p ON p.account_id = a.id
   WHERE a.id = public.app_account_id() AND p.id = public.app_person_id()
     AND a.status = 'ACTIVE' AND a.session_epoch = v_session_epoch
   FOR SHARE OF a, p;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
  END IF;

  now_at := clock_timestamp();
  IF now_at < expires_at AND (key_cutoff IS NULL OR now_at < key_cutoff) THEN
    written_id := app.write_caregiver_draft(intent);
    IF written_id IS NOT NULL AND written_id IS DISTINCT FROM result_id THEN
      RAISE EXCEPTION 'CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
    END IF;
    now_at := clock_timestamp();
  END IF;

  -- The signer caps expires_at at the session and release deadlines. Identify
  -- the limiting deadline of this verified proof, preserving generic failure
  -- for the private TTL and key cutoff. A tied session and release expires as
  -- a session, matching the service's session-first checks.
  IF now_at >= expires_at AND (key_cutoff IS NULL OR now_at < key_cutoff) THEN
    IF expires_at = session_expires_at THEN
      RAISE EXCEPTION 'CAREGIVER_DRAFT_SESSION_EXPIRED' USING ERRCODE = 'P4D01';
    ELSIF expires_at = release_expires_at THEN
      RAISE EXCEPTION 'CAREGIVER_DRAFT_RELEASE_EXPIRED' USING ERRCODE = 'P4D02';
    END IF;
  END IF;
  IF written_id IS DISTINCT FROM result_id OR now_at >= expires_at OR now_at >= key_cutoff THEN
    RAISE EXCEPTION 'CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
  END IF;
  RETURN result_id;
END
$function$;

REVOKE ALL ON FUNCTION app.commit_caregiver_draft(text, text, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.commit_caregiver_draft(text, text, bytea) TO xiaoshuyin_app;
