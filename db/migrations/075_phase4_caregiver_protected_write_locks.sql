-- Phase 4 protected-write locks, deadlines and queue edge (joint G2/Phase 4 JT01).
-- Only this migration may add the exact protected-write pre-lock, the
-- activation enqueue deadline and the three key wait-edge hardenings.

-- ── 1. Exact key pre-lock ────────────────────────────────────
-- Fixed-scope: current READ COMMITTED app transaction, trusted family/person
-- context, the service's configured key id. Returns only the credential
-- deadline (NULL means no configured expiry). Never returns key material,
-- table rows, or table read rights.
CREATE FUNCTION app.lock_caregiver_protected_write_key(
  p_key_id text, p_operation text, p_case_id uuid, p_plan_id uuid, p_mac bytea
)
RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_accept_until timestamptz;
  v_signing_key bytea;
  v_locked_key bytea;
  v_expected_mac bytea;
  v_crypto_schema text;
  v_difference integer := 0;
BEGIN
  IF session_user <> 'xiaoshuyin_app'
     OR p_key_id IS NULL
     OR p_key_id !~ '^[a-zA-Z0-9_-]{1,64}$'
     OR octet_length(p_mac) IS DISTINCT FROM 32
     OR current_setting('transaction_isolation') <> 'read committed'
     OR app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT'
     OR app_account_id() IS NULL
     OR app_person_id() IS NULL
     OR app_family_id() IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM public.cases c
        WHERE c.id = p_case_id AND c.family_id = app_family_id()
          AND c.is_primary AND c.status = 'OPEN'
          AND c.phase = (CASE WHEN p_operation = 'CASE_RECORD_EXECUTION' THEN 'EXECUTION' ELSE 'PLANNING' END)::public.case_phase
     )
     OR (CASE
       WHEN p_operation IN ('CASE_SELECT_INTERVENTION', 'CASE_PROPOSE_PLAN') THEN p_plan_id IS NULL
       WHEN p_operation IN ('CASE_PLAN_FEASIBILITY', 'CASE_CONFIRM_PLAN', 'CASE_RECORD_EXECUTION') THEN EXISTS (
         SELECT 1 FROM public.plan_versions p
          WHERE p.id = p_plan_id AND p.case_id = p_case_id AND p.family_id = app_family_id()
            AND p.owner_person_id = app_person_id()
       )
       ELSE false
     END) IS NOT TRUE
     OR app.caregiver_draft_reader(app_family_id(), app_person_id()) IS NOT TRUE
     OR NOT EXISTS (
       SELECT 1
         FROM public.families f
         JOIN public.family_members m ON m.family_id = f.id
         JOIN public.persons p ON p.id = m.person_id AND p.account_id = app_account_id()
         JOIN public.accounts a ON a.id = p.account_id AND a.status = 'ACTIVE'
         JOIN public.person_compliance_profiles cp ON cp.person_id = p.id AND cp.age_band = 'ADULT'
        WHERE f.id = app_family_id() AND f.created_by_person_id = app_person_id()
          AND m.person_id = app_person_id()
     ) THEN
    RAISE EXCEPTION 'CAREGIVER_PROTECTED_WRITE_LOCK_UNAVAILABLE' USING ERRCODE = '42501';
  END IF;

  -- Relation-level compatibility first so maintenance DDL is an immediate
  -- conflict instead of a wait inside the protected interval.
  LOCK TABLE app.caregiver_draft_commit_keys IN ROW SHARE MODE NOWAIT;

  SELECT k.secret INTO v_signing_key FROM app.caregiver_draft_commit_keys k WHERE k.key_id = p_key_id;
  SELECT n.nspname INTO v_crypto_schema
    FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
   WHERE e.extname='pgcrypto' AND NOT has_schema_privilege(session_user,n.oid,'CREATE');
  IF v_signing_key IS NULL OR v_crypto_schema IS NULL THEN
    RAISE EXCEPTION 'CAREGIVER_PROTECTED_WRITE_LOCK_UNAVAILABLE' USING ERRCODE = '42501';
  END IF;
  EXECUTE format('SELECT %I.hmac($1, $2, $3)', v_crypto_schema)
    INTO v_expected_mac USING convert_to(concat_ws(':', 'xiaoshuyin.phase4.caregiver-key-prelock.v1',
      p_key_id, p_operation, pg_current_xact_id(), app_account_id(), app_person_id(), app_family_id(),
      p_case_id, COALESCE(p_plan_id::text, '')), 'UTF8'), v_signing_key, 'sha256'::text;
  FOR byte_index IN 0..31 LOOP
    v_difference := v_difference | (get_byte(v_expected_mac, byte_index) # get_byte(p_mac, byte_index));
  END LOOP;
  IF v_difference IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'CAREGIVER_PROTECTED_WRITE_LOCK_UNAVAILABLE' USING ERRCODE = '42501';
  END IF;

  SELECT k.accept_until,k.secret INTO v_accept_until,v_locked_key
    FROM app.caregiver_draft_commit_keys k
   WHERE k.key_id = p_key_id
   FOR SHARE NOWAIT;

  IF NOT FOUND OR v_locked_key IS DISTINCT FROM v_signing_key OR (v_accept_until IS NOT NULL AND v_accept_until <= clock_timestamp()) THEN
    RAISE EXCEPTION 'CAREGIVER_PROTECTED_WRITE_LOCK_UNAVAILABLE' USING ERRCODE = '42501';
  END IF;

  RETURN v_accept_until;
END
$function$;
REVOKE ALL ON FUNCTION app.lock_caregiver_protected_write_key(text, text, uuid, uuid, bytea) FROM PUBLIC, xiaoshuyin_app;
GRANT EXECUTE ON FUNCTION app.lock_caregiver_protected_write_key(text, text, uuid, uuid, bytea) TO xiaoshuyin_app;

-- ── 2. Activation enqueue deadline ───────────────────────────
ALTER TABLE app.caregiver_plan_version_validation
  ADD COLUMN activation_use_until timestamptz
  CHECK (activation_use_until IS NULL OR isfinite(activation_use_until));

-- ── 3. Replaced trusted verifiers (key wait edge / activation deadline) ──
CREATE OR REPLACE FUNCTION app.commit_caregiver_draft(p_key_id text, p_payload text, p_mac bytea)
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

CREATE OR REPLACE FUNCTION app.commit_caregiver_plan_validation(p_key_id text,p_payload text,p_mac bytea)
RETURNS TABLE (schedule_id uuid,schedule_revision integer,due_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  protocol constant text := 'xiaoshuyin.phase4.caregiver-plan.validation.v1';
  signing_key bytea;
  scoped_key bytea;
  key_cutoff timestamptz;
  crypto_schema name;
  expected_mac bytea;
  difference integer := 0;
  envelope jsonb;
  operation text;
  accountability record;
  current_case public.cases%ROWTYPE;
  plan public.plan_versions%ROWTYPE;
  previous_active public.plan_versions%ROWTYPE;
  validation app.caregiver_plan_version_validation%ROWTYPE;
  now_at timestamptz;
  issued_at timestamptz;
  expires_at timestamptz;
  session_deadline timestamptz;
  release_deadline timestamptz;
  result jsonb;
  proof_basis jsonb;
  resulting_status text;
  resulting_review_state text;
  audit_metadata jsonb;
  event_name text;
BEGIN
  IF session_user <> 'xiaoshuyin_app' OR p_key_id IS NULL OR p_key_id !~ '^[a-zA-Z0-9_-]{1,64}$'
     OR p_payload IS NULL OR octet_length(convert_to(p_payload,'UTF8')) > 1048576
     OR octet_length(p_mac) IS DISTINCT FROM 32 THEN
    RAISE EXCEPTION 'CAREGIVER_PLAN_TRUSTED_COMMIT_REQUIRED' USING ERRCODE='42501';
  END IF;
  SELECT secret,accept_until INTO signing_key,key_cutoff
    FROM app.caregiver_draft_commit_keys WHERE key_id=p_key_id FOR SHARE;
  SELECT n.nspname INTO crypto_schema FROM pg_extension e
    JOIN pg_namespace n ON n.oid=e.extnamespace
   WHERE e.extname='pgcrypto' AND NOT has_schema_privilege(session_user,n.oid,'CREATE');
  IF signing_key IS NULL OR key_cutoff <= clock_timestamp() OR crypto_schema IS NULL THEN
    RAISE EXCEPTION 'CAREGIVER_PLAN_TRUSTED_COMMIT_REQUIRED' USING ERRCODE='42501';
  END IF;
  EXECUTE format('SELECT %I.hmac($1,$2,$3)',crypto_schema)
    INTO scoped_key USING convert_to(protocol || ':signing-key','UTF8'),signing_key,'sha256'::text;
  EXECUTE format('SELECT %I.hmac($1,$2,$3)',crypto_schema)
    INTO expected_mac USING convert_to(protocol || ':' || p_key_id || ':' || p_payload,'UTF8'),scoped_key,'sha256'::text;
  FOR byte_index IN 0..31 LOOP
    difference := difference | (get_byte(expected_mac,byte_index) # get_byte(p_mac,byte_index));
  END LOOP;
  IF difference IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'CAREGIVER_PLAN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
  END IF;

  envelope := p_payload::jsonb;
  operation := envelope->>'operation';
  session_deadline := (envelope->>'sessionExpiresAt')::timestamptz;
  release_deadline := (envelope->>'releaseExpiresAt')::timestamptz;
  issued_at := (envelope->>'issuedAt')::timestamptz;
  expires_at := (envelope->>'expiresAt')::timestamptz;
  now_at := clock_timestamp();
  IF envelope->>'protocol' IS DISTINCT FROM protocol
     OR (operation IN ('CASE_PLAN_FEASIBILITY','CASE_CONFIRM_PLAN')) IS NOT TRUE
     OR current_setting('transaction_isolation') <> 'read committed'
     OR envelope->>'transactionId' IS DISTINCT FROM pg_current_xact_id()::text
     OR envelope->>'accountId' IS DISTINCT FROM public.app_account_id()::text
     OR envelope->>'personId' IS DISTINCT FROM public.app_person_id()::text
     OR envelope->>'familyId' IS DISTINCT FROM public.app_family_id()::text
     OR public.app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT'
     OR (isfinite(session_deadline) AND isfinite(issued_at) AND isfinite(expires_at)
         AND issued_at <= now_at AND issued_at < expires_at AND expires_at <= session_deadline
         AND expires_at-issued_at <= interval '30 seconds'
         AND (release_deadline IS NULL OR (isfinite(release_deadline) AND expires_at <= release_deadline))
         AND (key_cutoff IS NULL OR expires_at <= key_cutoff)) IS NOT TRUE THEN
    RAISE EXCEPTION 'CAREGIVER_PLAN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
  END IF;
  IF session_deadline <= now_at THEN
    RAISE EXCEPTION 'CAREGIVER_PLAN_SESSION_EXPIRED' USING ERRCODE='P4D01';
  END IF;
  IF expires_at <= now_at THEN
    RAISE EXCEPTION 'CAREGIVER_PLAN_AUTHORITY_EXPIRED' USING ERRCODE='P4D02';
  END IF;

  SELECT a.status,a.session_epoch,p.id AS person_id INTO accountability
    FROM public.accounts a JOIN public.persons p ON p.account_id=a.id
   WHERE a.id=public.app_account_id() AND p.id=public.app_person_id()
     FOR SHARE OF a,p;
  IF NOT FOUND OR accountability.status <> 'ACTIVE'
     OR accountability.session_epoch IS DISTINCT FROM (envelope->>'sessionEpoch')::integer THEN
    RAISE EXCEPTION 'CAREGIVER_PLAN_SESSION_EXPIRED' USING ERRCODE='P4D01';
  END IF;
  SELECT c.* INTO current_case FROM public.cases c
   WHERE c.id=(envelope->>'caseId')::uuid AND c.family_id=public.app_family_id()
      FOR UPDATE;
  SELECT p.* INTO plan FROM public.plan_versions p
   WHERE p.id=(envelope->>'planId')::uuid AND p.case_id=current_case.id
     AND p.family_id=current_case.family_id AND p.owner_person_id=accountability.person_id
      FOR UPDATE;
  IF NOT FOUND OR current_case.status <> 'OPEN' OR current_case.phase <> 'PLANNING'
     OR NOT current_case.is_primary
     OR current_case.version IS DISTINCT FROM (envelope->>'caseVersion')::integer
     OR plan.version IS DISTINCT FROM (envelope->>'version')::integer
     OR plan.content_hash IS DISTINCT FROM envelope->>'contentHash'
     OR plan.plan_format <> 'ACTION_PLAN' OR plan.intervention_instance_id IS NULL
     OR plan.review_at <= now_at OR plan.status NOT IN ('DRAFT','PENDING_CONFIRMATION')
     OR (plan.status='PENDING_CONFIRMATION' AND plan.review_state<>'CURRENT')
     OR EXISTS (SELECT 1 FROM public.plan_versions p WHERE p.case_id=plan.case_id AND p.version>plan.version)
     OR NOT app.caregiver_draft_reader(plan.family_id,plan.owner_person_id)
     OR NOT EXISTS (
       SELECT 1 FROM public.goals g WHERE g.goal_id=plan.goal_id AND g.version=plan.goal_version
         AND g.case_id=plan.case_id AND g.family_id=plan.family_id AND g.lifecycle_status='ACTIVE'
         AND g.confirmation_state='CONFIRMED' AND g.review_state='CURRENT'
     )
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(plan.tasks) AS task
        WHERE task->>'ownerPersonId' IS DISTINCT FROM plan.owner_person_id::text
           OR task->'requiredCollaboratorPersonIds' IS DISTINCT FROM '[]'::jsonb
     ) THEN
    RAISE EXCEPTION 'CAREGIVER_PLAN_BASIS_CHANGED' USING ERRCODE='P4D02';
  END IF;

  proof_basis := envelope->'basis';
  IF jsonb_typeof(proof_basis) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'CAREGIVER_PLAN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
  END IF;

  IF operation='CASE_PLAN_FEASIBILITY' THEN
    event_name := 'CAREGIVER_PLAN_FEASIBILITY_RECORDED';
    result := envelope->'result';
    IF (result->>'outcome' IN ('READY_TO_CONFIRM','NEEDS_ADJUSTMENT','UNVERIFIED')) IS NOT TRUE
       OR result->>'contentHash' IS DISTINCT FROM plan.content_hash
       OR (result->>'version')::integer IS DISTINCT FROM plan.version
       OR (result->>'checkedAt')::timestamptz IS DISTINCT FROM issued_at
       OR (result->>'outcome'='READY_TO_CONFIRM' AND
           (result->>'answer' IS DISTINCT FROM 'CAN_EXECUTE' OR result->'reasonCodes' IS DISTINCT FROM '[]'::jsonb)) THEN
      RAISE EXCEPTION 'CAREGIVER_PLAN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
    END IF;
    PERFORM 1 FROM app.caregiver_plan_version_validation v WHERE v.plan_version_id=plan.id FOR UPDATE;
    now_at := clock_timestamp();
    IF session_deadline <= now_at THEN
      RAISE EXCEPTION 'CAREGIVER_PLAN_SESSION_EXPIRED' USING ERRCODE='P4D01';
    END IF;
    IF expires_at <= now_at OR key_cutoff <= now_at OR plan.review_at <= now_at THEN
      RAISE EXCEPTION 'CAREGIVER_PLAN_AUTHORITY_EXPIRED' USING ERRCODE='P4D02';
    END IF;
    INSERT INTO app.caregiver_plan_version_validation
      (plan_version_id,case_id,family_id,owner_person_id,validation_id,validation_result,validation_basis)
    VALUES (plan.id,plan.case_id,plan.family_id,plan.owner_person_id,(envelope->>'validationId')::uuid,result,proof_basis)
    ON CONFLICT (plan_version_id) DO UPDATE
      SET validation_id=EXCLUDED.validation_id,validation_result=EXCLUDED.validation_result,validation_basis=EXCLUDED.validation_basis
      WHERE caregiver_plan_version_validation.parent_confirmation IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'CAREGIVER_PLAN_BASIS_CHANGED' USING ERRCODE='P4D02';
    END IF;
    resulting_status := CASE WHEN result->>'outcome'='READY_TO_CONFIRM' THEN 'PENDING_CONFIRMATION' ELSE 'DRAFT' END;
    resulting_review_state := CASE WHEN resulting_status='PENDING_CONFIRMATION' THEN 'CURRENT' ELSE 'NEEDS_REVIEW' END;
  ELSE
    event_name := 'CAREGIVER_PLAN_ACTIVATED';
    SELECT v.* INTO validation FROM app.caregiver_plan_version_validation v
      WHERE v.plan_version_id=plan.id FOR UPDATE;
    IF NOT FOUND OR plan.status <> 'PENDING_CONFIRMATION' OR plan.review_state <> 'CURRENT'
       OR validation.validation_id IS DISTINCT FROM (envelope->>'validationId')::uuid
       OR validation.validation_result->>'outcome' IS DISTINCT FROM 'READY_TO_CONFIRM'
       OR validation.validation_result->>'answer' IS DISTINCT FROM 'CAN_EXECUTE'
       OR validation.validation_basis IS DISTINCT FROM proof_basis OR validation.parent_confirmation IS NOT NULL THEN
      RAISE EXCEPTION 'CAREGIVER_PLAN_BASIS_CHANGED' USING ERRCODE='P4D02';
    END IF;

    SELECT p.* INTO previous_active FROM public.plan_versions p
      WHERE p.case_id=plan.case_id AND p.status='ACTIVE' FOR UPDATE;
    IF FOUND AND (
       previous_active.family_id<>plan.family_id OR previous_active.owner_person_id<>plan.owner_person_id
       OR previous_active.version>=plan.version OR previous_active.plan_format<>'ACTION_PLAN'
       OR previous_active.intervention_instance_id IS NULL
       OR NOT EXISTS (
         SELECT 1 FROM app.caregiver_plan_version_validation v WHERE v.plan_version_id=previous_active.id
           AND v.parent_confirmation->>'actorPersonId'=plan.owner_person_id::text
       )
    ) THEN
      RAISE EXCEPTION 'CAREGIVER_PLAN_REPLACEMENT_SCOPE_INVALID' USING ERRCODE='P4D02';
    END IF;

    PERFORM 1 FROM public.intervention_instances i WHERE i.id=plan.intervention_instance_id FOR UPDATE;
    IF previous_active.id IS NOT NULL THEN
      PERFORM 1 FROM public.case_followup_schedules s
       WHERE s.plan_version_id=previous_active.id AND s.case_id=plan.case_id AND s.family_id=plan.family_id
         AND s.status='SCHEDULED'
       ORDER BY s.id FOR UPDATE;
    END IF;
    now_at := clock_timestamp();
    IF session_deadline <= now_at THEN
      RAISE EXCEPTION 'CAREGIVER_PLAN_SESSION_EXPIRED' USING ERRCODE='P4D01';
    END IF;
    IF expires_at <= now_at OR key_cutoff <= now_at OR plan.review_at <= now_at THEN
      RAISE EXCEPTION 'CAREGIVER_PLAN_AUTHORITY_EXPIRED' USING ERRCODE='P4D02';
    END IF;
    -- The signature and key expire at the end of the trusted 062 write.
    -- The subsequent queue insert still needs live session and business authority.
    UPDATE app.caregiver_plan_version_validation v
       SET parent_confirmation=jsonb_build_object('actorPersonId',plan.owner_person_id,'confirmedAt',envelope->'issuedAt'),
           activation_use_until=LEAST(session_deadline,release_deadline)
     WHERE v.plan_version_id=plan.id;
    UPDATE public.intervention_instances AS selected SET review_state='CURRENT'
     WHERE selected.id=plan.intervention_instance_id AND selected.case_id=plan.case_id
       AND selected.family_id=plan.family_id AND selected.owner_person_id=plan.owner_person_id
       AND selected.goal_id=plan.goal_id AND selected.goal_version=plan.goal_version
       AND selected.problem_formulation_id=plan.problem_formulation_id
       AND selected.problem_formulation_version=plan.problem_formulation_version
       AND selected.scene_id='DIGITAL_USE' AND selected.stream_code='FAMILY_ALLIANCE';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'CAREGIVER_INTERVENTION_REVIEW_NOT_RECONCILED' USING ERRCODE='P4D02';
    END IF;
    IF previous_active.id IS NOT NULL THEN
      UPDATE public.plan_versions SET status='SUPERSEDED'
       WHERE id=previous_active.id AND case_id=plan.case_id AND family_id=plan.family_id;
      UPDATE public.case_followup_schedules SET status='CANCELLED',cancelled_at=clock_timestamp()
       WHERE plan_version_id=previous_active.id AND case_id=plan.case_id AND family_id=plan.family_id
         AND status='SCHEDULED';
    END IF;
    UPDATE public.cases SET phase='EXECUTION',version=version+1,updated_at=clock_timestamp()
     WHERE id=plan.case_id AND family_id=plan.family_id;
    resulting_status := 'ACTIVE';
    resulting_review_state := 'CURRENT';
  END IF;

  UPDATE public.plan_versions SET status=resulting_status,review_state=resulting_review_state
   WHERE id=plan.id AND case_id=plan.case_id AND family_id=plan.family_id;

  audit_metadata := jsonb_build_object('caseId',plan.case_id,'planVersionId',plan.id,
    'version',plan.version,'contentHash',plan.content_hash,'validationId',envelope->'validationId');
  IF operation='CASE_CONFIRM_PLAN' THEN
    audit_metadata := audit_metadata || jsonb_build_object('supersededPlanVersionId',previous_active.id);
    INSERT INTO public.tasks (plan_version_id,case_id,family_id,owner_person_id,position,
        action,trigger_or_cadence,required_collaborators,observation_method,support_or_barrier_plan,dependency_refs)
    SELECT plan.id,plan.case_id,plan.family_id,plan.owner_person_id,entry.position,
       entry.task->>'action',entry.task->>'triggerOrCadence',entry.task->'requiredCollaboratorPersonIds',
       entry.task->>'observationMethod',entry.task->>'supportOrBarrierPlan',plan.dependency_refs
      FROM jsonb_array_elements(plan.tasks) WITH ORDINALITY AS entry(task,position);

    INSERT INTO public.case_followup_schedules AS schedule
      (case_id,family_id,plan_version_id,owner_person_id,schedule_revision,node_type,due_at,timezone,
       tracking_mode,status,created_reason)
    VALUES (plan.case_id,plan.family_id,plan.id,plan.owner_person_id,1,'REVIEW',plan.review_at,'UTC',
      'USER_INITIATED_RETURN','SCHEDULED','CAREGIVER_PLAN_ACTIVATED')
    RETURNING schedule.id,schedule.schedule_revision,schedule.due_at
      INTO schedule_id,schedule_revision,due_at;

    INSERT INTO public.case_events (family_id,case_id,actor_account_id,event_type,metadata)
    VALUES (plan.family_id,plan.case_id,public.app_account_id(),event_name,audit_metadata);
  ELSE
    audit_metadata := audit_metadata || jsonb_build_object('outcome',result->'outcome','reasonCodes',result->'reasonCodes');
  END IF;
  INSERT INTO public.business_audit_events (family_id,actor_account_id,event_type,resource_type,resource_id,metadata)
  VALUES (plan.family_id,public.app_account_id(),event_name,'CASE',plan.case_id,audit_metadata);
  now_at := clock_timestamp();
  IF session_deadline <= now_at THEN
    RAISE EXCEPTION 'CAREGIVER_PLAN_SESSION_EXPIRED' USING ERRCODE='P4D01';
  END IF;
  IF expires_at <= now_at OR key_cutoff <= now_at THEN
    RAISE EXCEPTION 'CAREGIVER_PLAN_AUTHORITY_EXPIRED' USING ERRCODE='P4D02';
  END IF;
  RETURN NEXT;
END
$function$;

CREATE OR REPLACE FUNCTION app.commit_caregiver_checkin(p_key_id text,p_payload text,p_mac bytea)
RETURNS TABLE (id uuid,submitted_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  protocol constant text := 'xiaoshuyin.phase4.caregiver-checkin.commit.v1';
  envelope_fields constant text[] := ARRAY['protocol','operation','transactionId','accountId','personId',
    'sessionEpoch','sessionExpiresAt','familyId','caseId','purpose','expectedCaseVersion','planVersionId',
    'planVersion','planContentHash','requestCanonical','requestHash','idempotencyKeyHash','issuedAt','expiresAt',
    'releaseExpiresAt','protectiveExpiresAt','basis','sourceAuthority','intent'];
  basis_fields constant text[] := ARRAY['goal','formulation','interventionInstanceId','definition','scenePackageVersion',
    'validationId','validationDigest','executionDigest','releaseSetBasis','protectiveProofs'];
  report_fields text[] := ARRAY['clientSubmissionId','planVersionId','executionState','barriers','observedChanges','newConcerns','sourceRefs'];
  authority_fields constant text[] := ARRAY['ref','sourcePersonId','subjectPersonId','disclosureDecision','processingDecision','scopeDigest'];
  root_key bytea;
  scoped_key bytea;
  key_cutoff timestamptz;
  crypto_schema name;
  expected_mac bytea;
  difference integer := 0;
  envelope jsonb;
  basis jsonb;
  intent jsonb;
  report jsonb;
  request jsonb;
  proof jsonb;
  source jsonb;
  ref jsonb;
  field text;
  position integer;
  issued_at timestamptz;
  expires_at timestamptz;
  session_deadline timestamptz;
  release_deadline timestamptz;
  protective_deadline timestamptz;
  actual_protective_deadline timestamptz;
  proof_deadline timestamptz;
  now_at timestamptz;
  person uuid;
  family uuid;
  account uuid;
  current_case record;
  plan record;
  selected record;
  goal record;
  validation record;
  evidence record;
  chain_depth integer := 1;
  chain_refs jsonb[];
  chain_positions integer[] := ARRAY[0];
  chain_times timestamptz[];
  chain_ids uuid[];
  checkin_states jsonb := '{}'::jsonb;
  source_checkin record;
BEGIN
  IF session_user<>'xiaoshuyin_app' OR p_key_id IS NULL OR p_key_id !~ '^[a-zA-Z0-9_-]{1,64}$'
     OR p_payload IS NULL OR octet_length(convert_to(p_payload,'UTF8'))>1048576
     OR octet_length(p_mac) IS DISTINCT FROM 32 THEN
    RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_REQUIRED' USING ERRCODE='42501';
  END IF;
  SELECT k.secret,k.accept_until INTO root_key,key_cutoff FROM app.caregiver_draft_commit_keys k WHERE k.key_id=p_key_id FOR SHARE;
  SELECT n.nspname INTO crypto_schema FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
   WHERE e.extname='pgcrypto' AND NOT has_schema_privilege(session_user,n.oid,'CREATE');
  IF root_key IS NULL OR key_cutoff<=clock_timestamp() OR crypto_schema IS NULL THEN
    RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_REQUIRED' USING ERRCODE='42501';
  END IF;
  EXECUTE format('SELECT %I.hmac($1,$2,$3)',crypto_schema)
    INTO scoped_key USING convert_to(protocol || ':signing-key','UTF8'),root_key,'sha256'::text;
  EXECUTE format('SELECT %I.hmac($1,$2,$3)',crypto_schema)
    INTO expected_mac USING convert_to(protocol || ':' || p_key_id || ':' || p_payload,'UTF8'),scoped_key,'sha256'::text;
  FOR byte_index IN 0..31 LOOP
    difference := difference | (get_byte(expected_mac,byte_index) # get_byte(p_mac,byte_index));
  END LOOP;
  IF difference IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
  END IF;

  BEGIN
    -- Check the signed bytes before JSONB can discard contradictory keys.
    IF (p_payload IS JSON OBJECT WITH UNIQUE KEYS) IS NOT TRUE THEN
      RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
    END IF;
    envelope := p_payload::jsonb;
    basis := envelope->'basis'; intent := envelope->'intent'; report := intent->'report';
    IF jsonb_typeof(envelope) IS DISTINCT FROM 'object' OR NOT (envelope ?& envelope_fields)
       OR envelope-envelope_fields<>'{}'::jsonb OR envelope->>'protocol' IS DISTINCT FROM protocol
       OR envelope->>'operation' IS DISTINCT FROM 'CASE_RECORD_EXECUTION'
       OR envelope->>'purpose' IS DISTINCT FROM 'FAMILY_MANAGEMENT'
       OR current_setting('transaction_isolation')<>'read committed'
       OR envelope->>'transactionId' IS DISTINCT FROM pg_current_xact_id()::text
       OR public.app_account_id() IS NULL OR envelope->>'accountId' IS DISTINCT FROM public.app_account_id()::text
       OR public.app_person_id() IS NULL OR envelope->>'personId' IS DISTINCT FROM public.app_person_id()::text
       OR public.app_family_id() IS NULL OR envelope->>'familyId' IS DISTINCT FROM public.app_family_id()::text
       OR public.app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT'
       OR jsonb_typeof(basis) IS DISTINCT FROM 'object' OR NOT (basis ?& basis_fields) OR basis-basis_fields<>'{}'::jsonb
       OR jsonb_typeof(intent) IS DISTINCT FROM 'object' OR NOT (intent ?& ARRAY['resultId','submittedAt','report'])
       OR intent-ARRAY['resultId','submittedAt','report']<>'{}'::jsonb
       OR jsonb_typeof(report) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
    END IF;
    FOREACH field IN ARRAY ARRAY['protocol','operation','transactionId','accountId','personId','sessionExpiresAt',
      'familyId','caseId','purpose','planVersionId','planContentHash','requestCanonical','requestHash','idempotencyKeyHash','issuedAt','expiresAt'] LOOP
      IF jsonb_typeof(envelope->field) IS DISTINCT FROM 'string' THEN
        RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
      END IF;
    END LOOP;
    FOREACH field IN ARRAY ARRAY['accountId','personId','familyId','caseId','planVersionId'] LOOP
      IF (envelope->>field)::uuid::text IS DISTINCT FROM envelope->>field THEN
        RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
      END IF;
    END LOOP;
    FOREACH field IN ARRAY ARRAY['expectedCaseVersion','planVersion','sessionEpoch'] LOOP
      IF jsonb_typeof(envelope->field) IS DISTINCT FROM 'number' OR (envelope->>field ~ '^(0|[1-9][0-9]*)$') IS NOT TRUE
         OR (envelope->>field)::integer < (CASE WHEN field='sessionEpoch' THEN 0 ELSE 1 END) THEN
        RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
      END IF;
    END LOOP;
    FOREACH field IN ARRAY ARRAY['requestHash','idempotencyKeyHash','planContentHash'] LOOP
      IF (envelope->>field ~ '^[a-f0-9]{64}$') IS NOT TRUE THEN
        RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
      END IF;
    END LOOP;
    FOREACH field IN ARRAY ARRAY['issuedAt','expiresAt','sessionExpiresAt','releaseExpiresAt','protectiveExpiresAt'] LOOP
      IF field IN ('releaseExpiresAt','protectiveExpiresAt') AND envelope->field='null'::jsonb THEN CONTINUE; END IF;
      IF jsonb_typeof(envelope->field) IS DISTINCT FROM 'string' OR (envelope->>field ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z$') IS NOT TRUE
         OR isfinite((envelope->>field)::timestamptz) IS NOT TRUE THEN
        RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
      END IF;
    END LOOP;
    issued_at := (envelope->>'issuedAt')::timestamptz; expires_at := (envelope->>'expiresAt')::timestamptz;
    session_deadline := (envelope->>'sessionExpiresAt')::timestamptz;
    release_deadline := (envelope->>'releaseExpiresAt')::timestamptz;
    protective_deadline := (envelope->>'protectiveExpiresAt')::timestamptz;
    IF (issued_at<=clock_timestamp() AND issued_at<expires_at AND expires_at-issued_at<=interval '30 seconds'
        AND expires_at<=session_deadline AND (release_deadline IS NULL OR expires_at<=release_deadline)
        AND (protective_deadline IS NULL OR expires_at<=protective_deadline)
        AND (key_cutoff IS NULL OR expires_at<=key_cutoff)) IS NOT TRUE
       OR jsonb_typeof(intent->'resultId') IS DISTINCT FROM 'string'
       OR (intent->>'resultId')::uuid::text IS DISTINCT FROM intent->>'resultId'
       OR uuid_extract_version((intent->>'resultId')::uuid) IS DISTINCT FROM 7
       OR intent->'submittedAt' IS DISTINCT FROM envelope->'issuedAt' THEN
      RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
    END IF;
    IF report ? 'taskId' THEN report_fields := report_fields || ARRAY['taskId']; END IF;
    IF NOT (report ?& report_fields) OR report-report_fields<>'{}'::jsonb
       OR report->'planVersionId' IS DISTINCT FROM envelope->'planVersionId'
       OR (report->>'executionState' IN ('UNKNOWN','IN_PROGRESS','PARTIAL','COMPLETED','NOT_EXECUTED')) IS NOT TRUE THEN
      RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
    END IF;
    FOREACH field IN ARRAY ARRAY['clientSubmissionId','planVersionId'] || CASE WHEN report ? 'taskId' THEN ARRAY['taskId'] ELSE ARRAY[]::text[] END LOOP
      IF jsonb_typeof(report->field) IS DISTINCT FROM 'string' OR (report->>field)::uuid::text IS DISTINCT FROM report->>field THEN
        RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
      END IF;
    END LOOP;
    FOREACH field IN ARRAY ARRAY['barriers','observedChanges','newConcerns'] LOOP
      IF jsonb_typeof(report->field) IS DISTINCT FROM 'array' OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(report->field) entry
         WHERE jsonb_typeof(entry) IS DISTINCT FROM 'string' OR (entry #>> '{}' ~ '\S') IS NOT TRUE
      ) THEN RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501'; END IF;
    END LOOP;
    IF jsonb_typeof(report->'sourceRefs') IS DISTINCT FROM 'array'
       OR jsonb_typeof(envelope->'sourceAuthority') IS DISTINCT FROM 'array'
       OR jsonb_array_length(report->'sourceRefs')<>jsonb_array_length(envelope->'sourceAuthority') THEN
      RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
    END IF;
    position := 0;
    FOR ref IN SELECT value FROM jsonb_array_elements(report->'sourceRefs') LOOP
      source := envelope->'sourceAuthority'->position; position := position+1;
      IF jsonb_typeof(ref) IS DISTINCT FROM 'object' OR NOT (ref ?& ARRAY['type','id']) OR ref-ARRAY['type','id']<>'{}'::jsonb
         OR (ref->>'type' IN ('ASSERTION','OBSERVATION','DIALOGUE_MESSAGE','CHECKIN')) IS NOT TRUE
         OR jsonb_typeof(ref->'id') IS DISTINCT FROM 'string' OR (ref->>'id')::uuid::text IS DISTINCT FROM ref->>'id'
         OR jsonb_typeof(source) IS DISTINCT FROM 'object' OR NOT (source ?& authority_fields) OR source-authority_fields<>'{}'::jsonb
         OR source->'ref' IS DISTINCT FROM ref OR source->'sourcePersonId' IS DISTINCT FROM envelope->'personId'
         OR source->>'disclosureDecision' IS DISTINCT FROM 'ALLOW'
         OR (source->>'processingDecision' IN ('ALLOW','NOT_APPLICABLE')) IS NOT TRUE
         OR jsonb_typeof(source->'scopeDigest') IS DISTINCT FROM 'string' OR (source->>'scopeDigest' ~ '^[a-f0-9]{64}$') IS NOT TRUE
         OR jsonb_typeof(source->'subjectPersonId') NOT IN ('string','null')
         OR (source->>'subjectPersonId' IS NOT NULL AND (source->>'subjectPersonId')::uuid::text IS DISTINCT FROM source->>'subjectPersonId') THEN
        RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
      END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(report->'sourceRefs') entry GROUP BY entry HAVING count(*)>1) THEN
      RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
    END IF;
    IF ((envelope->>'requestCanonical') IS JSON OBJECT WITH UNIQUE KEYS) IS NOT TRUE THEN
      RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
    END IF;
    request := (envelope->>'requestCanonical')::jsonb;
    IF encode(sha256(convert_to(envelope->>'requestCanonical','UTF8')),'hex') IS DISTINCT FROM envelope->>'requestHash'
       OR request IS DISTINCT FROM jsonb_build_object('familyId',envelope->'familyId','caseId',envelope->'caseId',
         'expectedCaseVersion',envelope->'expectedCaseVersion','command',jsonb_build_object('action','CASE_RECORD_EXECUTION','body',report)) THEN
      RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
    END IF;
    FOREACH field IN ARRAY ARRAY['goal','formulation','definition'] LOOP
      IF jsonb_typeof(basis->field) IS DISTINCT FROM 'object'
         OR NOT (basis->field ?& CASE WHEN field='definition' THEN ARRAY['id','version','contentHash'] ELSE ARRAY['id','version'] END)
         OR (basis->field) - (CASE WHEN field='definition' THEN ARRAY['id','version','contentHash'] ELSE ARRAY['id','version'] END)<>'{}'::jsonb
         OR jsonb_typeof(basis->field->'id') IS DISTINCT FROM 'string'
         OR (basis->field->>'id')::uuid::text IS DISTINCT FROM basis->field->>'id'
         OR jsonb_typeof(basis->field->'version') IS DISTINCT FROM 'number'
         OR (basis->field->>'version' ~ '^[1-9][0-9]*$') IS NOT TRUE OR (basis->field->>'version')::integer<1 THEN
        RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
      END IF;
    END LOOP;
    FOREACH field IN ARRAY ARRAY['interventionInstanceId','validationId'] LOOP
      IF jsonb_typeof(basis->field) IS DISTINCT FROM 'string' OR (basis->>field)::uuid::text IS DISTINCT FROM basis->>field THEN
        RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
      END IF;
    END LOOP;
    IF jsonb_typeof(basis->'definition'->'contentHash') IS DISTINCT FROM 'string'
       OR (basis->'definition'->>'contentHash' ~ '^[a-f0-9]{64}$') IS NOT TRUE
       OR jsonb_typeof(basis->'scenePackageVersion') IS DISTINCT FROM 'string' OR nullif(btrim(basis->>'scenePackageVersion'),'') IS NULL
       OR jsonb_typeof(basis->'validationDigest') IS DISTINCT FROM 'string'
       OR jsonb_typeof(basis->'executionDigest') IS DISTINCT FROM 'string'
       OR (basis->>'validationDigest' ~ '^[a-f0-9]{64}$') IS NOT TRUE OR basis->'executionDigest' IS DISTINCT FROM basis->'validationDigest'
       OR basis->'releaseSetBasis' IS DISTINCT FROM jsonb_build_object('scope',jsonb_build_object('familyId',envelope->'familyId',
           'caseId',envelope->'caseId','scenePackageVersion',basis->'scenePackageVersion'),
         'definitions',jsonb_build_array(basis->'definition'),'eligibilityDigest',basis->'releaseSetBasis'->'eligibilityDigest')
       OR jsonb_typeof(basis->'releaseSetBasis'->'eligibilityDigest') IS DISTINCT FROM 'string'
       OR (basis->'releaseSetBasis'->>'eligibilityDigest' ~ '^[a-f0-9]{64}$') IS NOT TRUE
       OR jsonb_typeof(basis->'protectiveProofs') IS DISTINCT FROM 'array' OR jsonb_array_length(basis->'protectiveProofs')=0 THEN
      RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
    END IF;
    FOR proof IN SELECT value FROM jsonb_array_elements(basis->'protectiveProofs') LOOP
      IF jsonb_typeof(proof) IS DISTINCT FROM 'object' OR NOT (proof ?& ARRAY['position','condition','state','revisionRef','validUntil'])
         OR proof-ARRAY['position','condition','state','revisionRef','validUntil']<>'{}'::jsonb
         OR jsonb_typeof(proof->'position') IS DISTINCT FROM 'number' OR (proof->>'position' ~ '^(0|[1-9][0-9]*)$') IS NOT TRUE
         OR (proof->>'position')::integer<0 OR proof->>'state' IS DISTINCT FROM 'PASS'
         OR jsonb_typeof(proof->'condition') IS DISTINCT FROM 'string' OR (proof->>'condition' ~ '\S') IS NOT TRUE
         OR jsonb_typeof(proof->'revisionRef') IS DISTINCT FROM 'string' OR (proof->>'revisionRef' ~ '\S') IS NOT TRUE
         OR jsonb_typeof(proof->'validUntil') NOT IN ('string','null') THEN
        RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
      END IF;
      IF proof->>'validUntil' IS NOT NULL THEN
        proof_deadline := (proof->>'validUntil')::timestamptz;
        IF (proof->>'validUntil' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z$') IS NOT TRUE
           OR isfinite(proof_deadline) IS NOT TRUE OR expires_at>proof_deadline THEN
          RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
        END IF;
        actual_protective_deadline := least(actual_protective_deadline,proof_deadline);
      END IF;
    END LOOP;
    IF actual_protective_deadline IS DISTINCT FROM protective_deadline THEN
      RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
    END IF;
  EXCEPTION WHEN data_exception THEN
    RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
  END;

  account := public.app_account_id(); person := public.app_person_id(); family := public.app_family_id();
  PERFORM 1 FROM public.accounts a JOIN public.persons p ON p.account_id=a.id
   WHERE a.id=account AND p.id=person AND a.status='ACTIVE' AND a.session_epoch=(envelope->>'sessionEpoch')::integer FOR SHARE OF a,p;
  IF NOT FOUND THEN RAISE EXCEPTION 'CAREGIVER_CHECKIN_SESSION_EXPIRED' USING ERRCODE='P4E01'; END IF;
  PERFORM 1 FROM public.families f JOIN public.family_members m ON m.family_id=f.id
    JOIN public.person_compliance_profiles cp ON cp.person_id=m.person_id
   WHERE f.id=family AND f.created_by_person_id=person AND m.person_id=person AND cp.age_band='ADULT' AND NOT cp.minor_mode
     AND nullif(btrim(cp.verified_source::text),'') IS NOT NULL FOR SHARE OF f,m,cp;
  IF NOT FOUND THEN RAISE EXCEPTION 'CAREGIVER_CHECKIN_SCOPE_UNAVAILABLE' USING ERRCODE='P4E04'; END IF;
  SELECT c.* INTO current_case FROM public.cases c WHERE c.id=(envelope->>'caseId')::uuid AND c.family_id=family FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CAREGIVER_CHECKIN_SCOPE_UNAVAILABLE' USING ERRCODE='P4E04'; END IF;
  IF current_case.status='SAFETY_HOLD' THEN RAISE EXCEPTION 'CAREGIVER_CHECKIN_SAFETY_HOLD' USING ERRCODE='P4E05'; END IF;
  IF current_case.status<>'OPEN' OR current_case.phase<>'EXECUTION' OR NOT current_case.is_primary
     OR current_case.version<>(envelope->>'expectedCaseVersion')::integer THEN
    RAISE EXCEPTION 'CAREGIVER_CHECKIN_BASIS_CHANGED' USING ERRCODE='P4E02';
  END IF;
  SELECT p.* INTO plan FROM public.plan_versions p
   WHERE p.id=(envelope->>'planVersionId')::uuid AND p.case_id=current_case.id AND p.family_id=family AND p.owner_person_id=person FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CAREGIVER_CHECKIN_SCOPE_UNAVAILABLE' USING ERRCODE='P4E04'; END IF;
  IF plan.status<>'ACTIVE' OR plan.review_state<>'CURRENT' OR plan.plan_format<>'ACTION_PLAN'
     OR plan.intervention_instance_id IS NULL OR plan.version<>(envelope->>'planVersion')::integer
     OR plan.content_hash IS DISTINCT FROM envelope->>'planContentHash'
     OR plan.intervention_instance_id::text IS DISTINCT FROM basis->>'interventionInstanceId'
     OR basis->'goal' IS DISTINCT FROM jsonb_build_object('id',plan.goal_id,'version',plan.goal_version)
     OR basis->'formulation' IS DISTINCT FROM jsonb_build_object('id',plan.problem_formulation_id,'version',plan.problem_formulation_version)
     OR EXISTS (SELECT 1 FROM public.plan_versions p WHERE p.case_id=plan.case_id AND p.version>plan.version)
     OR jsonb_array_length(plan.tasks)=0 OR EXISTS (SELECT 1 FROM jsonb_array_elements(plan.tasks) task
       WHERE task->>'ownerPersonId' IS DISTINCT FROM person::text OR task->'requiredCollaboratorPersonIds' IS DISTINCT FROM '[]'::jsonb) THEN
    RAISE EXCEPTION 'CAREGIVER_CHECKIN_BASIS_CHANGED' USING ERRCODE='P4E02';
  END IF;
  SELECT i.* INTO selected FROM public.intervention_instances i JOIN public.plan_version_interventions link ON link.intervention_instance_id=i.id
   WHERE link.plan_version_id=plan.id AND link.position=1 AND i.id=plan.intervention_instance_id
     AND i.case_id=plan.case_id AND i.family_id=family AND i.owner_person_id=person
     AND i.scene_id='DIGITAL_USE' AND i.stream_code='FAMILY_ALLIANCE' AND i.review_state='CURRENT'
     AND i.goal_id=plan.goal_id AND i.goal_version=plan.goal_version
     AND i.problem_formulation_id=plan.problem_formulation_id AND i.problem_formulation_version=plan.problem_formulation_version
     AND i.scene_package_version=basis->>'scenePackageVersion'
     AND NOT EXISTS (SELECT 1 FROM public.plan_version_interventions extra WHERE extra.plan_version_id=plan.id AND extra.position<>1)
   FOR SHARE OF i,link;
  IF NOT FOUND OR basis->'definition' IS DISTINCT FROM jsonb_build_object('id',selected.intervention_definition_id,
      'version',selected.intervention_definition_version,'contentHash',selected.intervention_definition_hash) THEN
    RAISE EXCEPTION 'CAREGIVER_CHECKIN_BASIS_CHANGED' USING ERRCODE='P4E02';
  END IF;
  IF report ? 'taskId' THEN
    PERFORM 1 FROM public.tasks t WHERE t.id=(report->>'taskId')::uuid AND t.plan_version_id=plan.id AND t.case_id=plan.case_id
      AND t.family_id=family AND t.owner_person_id=person AND t.review_state='CURRENT' AND t.state NOT IN ('PAUSED','CANCELLED') FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'CAREGIVER_CHECKIN_SCOPE_UNAVAILABLE' USING ERRCODE='P4E04'; END IF;
  END IF;
  PERFORM 1 FROM public.problem_formulations f WHERE f.id=plan.problem_formulation_id AND f.version=plan.problem_formulation_version
    AND f.case_id=plan.case_id AND f.family_id=family AND f.status='CONFIRMED' AND f.review_state='CURRENT'
    AND NOT EXISTS (SELECT 1 FROM public.problem_formulations newer WHERE newer.case_id=f.case_id AND newer.version>f.version) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CAREGIVER_CHECKIN_BASIS_CHANGED' USING ERRCODE='P4E02'; END IF;
  SELECT g.* INTO goal FROM public.goals g WHERE g.goal_id=plan.goal_id AND g.version=plan.goal_version AND g.case_id=plan.case_id AND g.family_id=family
    AND g.lifecycle_status='ACTIVE' AND g.confirmation_state='CONFIRMED' AND g.review_state='CURRENT'
    AND g.saved_by_person_id=person AND g.confirmed_by_person_id=person
    AND g.problem_formulation_id=plan.problem_formulation_id AND g.problem_formulation_version=plan.problem_formulation_version FOR SHARE;
  IF NOT FOUND OR jsonb_array_length(basis->'protectiveProofs')<>jsonb_array_length(goal.protective_conditions) THEN
    RAISE EXCEPTION 'CAREGIVER_CHECKIN_BASIS_CHANGED' USING ERRCODE='P4E02';
  END IF;
  position := 0;
  FOR proof IN SELECT value FROM jsonb_array_elements(basis->'protectiveProofs') LOOP
    IF (proof->>'position')::integer<>position OR proof->'condition' IS DISTINCT FROM goal.protective_conditions->position THEN
      RAISE EXCEPTION 'CAREGIVER_CHECKIN_BASIS_CHANGED' USING ERRCODE='P4E02';
    END IF;
    position := position+1;
  END LOOP;
  PERFORM 1 FROM public.scene_node_states s WHERE s.case_id=plan.case_id AND s.family_id=family AND s.node_code='A1001'
    AND s.scene_package_version=selected.scene_package_version FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CAREGIVER_CHECKIN_BASIS_CHANGED' USING ERRCODE='P4E02'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('INTERVENTION_DEFINITION:DIGITAL_USE:' || selected.intervention_code,0));
  PERFORM 1 FROM public.intervention_definitions d WHERE d.id=selected.intervention_definition_id AND d.scene_id='DIGITAL_USE'
    AND d.intervention_code=selected.intervention_code AND d.version=selected.intervention_definition_version
    AND d.content_hash=selected.intervention_definition_hash AND d.definition_state IN ('CANDIDATE','CURRENT');
  IF NOT FOUND THEN RAISE EXCEPTION 'CAREGIVER_CHECKIN_BASIS_CHANGED' USING ERRCODE='P4E02'; END IF;
  SELECT v.* INTO validation FROM app.caregiver_plan_version_validation v WHERE v.plan_version_id=plan.id AND v.case_id=plan.case_id
    AND v.family_id=family AND v.owner_person_id=person FOR SHARE;
  IF NOT FOUND OR validation.validation_id::text IS DISTINCT FROM basis->>'validationId'
     OR validation.validation_basis->>'digest' IS DISTINCT FROM basis->>'validationDigest'
     OR validation.validation_result->>'answer' IS DISTINCT FROM 'CAN_EXECUTE'
     OR validation.validation_result->>'outcome' IS DISTINCT FROM 'READY_TO_CONFIRM'
     OR validation.validation_result->'version' IS DISTINCT FROM to_jsonb(plan.version)
     OR validation.validation_result->>'contentHash' IS DISTINCT FROM plan.content_hash
     OR validation.parent_confirmation->>'actorPersonId' IS DISTINCT FROM person::text THEN
    RAISE EXCEPTION 'CAREGIVER_CHECKIN_BASIS_CHANGED' USING ERRCODE='P4E02';
  END IF;

  -- Check all source-chain owner rows locally as well as the signed, strict
  -- per-root disclosure provenance. External professional/processing decisions
  -- still come only from the private service and its existing owner interfaces.
  -- Depth-first traversal. Only a reference to an active ancestor is a cycle.
  -- Even when a Checkin is already complete, validate its incoming edge using
  -- the current parent's timestamp and scope before skipping its children.
  chain_refs := ARRAY[report->'sourceRefs'];
  chain_times := ARRAY[issued_at];
  WHILE chain_depth > 0 LOOP
    ref := chain_refs[chain_depth]->chain_positions[chain_depth];
    IF ref IS NULL THEN
      IF chain_depth > 1 THEN
        checkin_states := jsonb_set(checkin_states, ARRAY[chain_ids[chain_depth]::text], '"complete"');
      END IF;
      chain_depth := chain_depth - 1;
      CONTINUE;
    END IF;
    chain_positions[chain_depth] := chain_positions[chain_depth] + 1;
    IF jsonb_typeof(ref) IS DISTINCT FROM 'object' OR NOT (ref ?& ARRAY['type','id'])
       OR ref-ARRAY['type','id']<>'{}'::jsonb THEN RAISE EXCEPTION 'CAREGIVER_CHECKIN_SCOPE_UNAVAILABLE' USING ERRCODE='P4E04'; END IF;
    IF ref->>'type'='CHECKIN' THEN
      SELECT c.id,c.source_refs,c.submitted_at INTO source_checkin FROM public.checkins c
        WHERE c.id=(ref->>'id')::uuid AND c.id<>(intent->>'resultId')::uuid
        AND c.case_id=plan.case_id AND c.family_id=family AND c.plan_version_id=plan.id AND c.submitted_by_person_id=person
        AND c.submitted_at<=chain_times[chain_depth] FOR SHARE;
      IF NOT FOUND OR checkin_states->>source_checkin.id::text='active' THEN
        RAISE EXCEPTION 'CAREGIVER_CHECKIN_SCOPE_UNAVAILABLE' USING ERRCODE='P4E04';
      END IF;
      IF NOT (checkin_states ? source_checkin.id::text) THEN
        checkin_states := jsonb_set(checkin_states, ARRAY[source_checkin.id::text], '"active"');
        chain_depth := chain_depth + 1;
        chain_refs[chain_depth] := source_checkin.source_refs;
        chain_positions[chain_depth] := 0;
        chain_times[chain_depth] := source_checkin.submitted_at;
        chain_ids[chain_depth] := source_checkin.id;
      END IF;
    ELSIF ref->>'type'='DIALOGUE_MESSAGE' THEN
      PERFORM 1 FROM public.dialogue_messages m WHERE m.id=(ref->>'id')::uuid AND m.case_id=plan.case_id AND m.family_id=family
        AND m.actor_account_id=account AND m.source_person_id=person;
      IF NOT FOUND THEN RAISE EXCEPTION 'CAREGIVER_CHECKIN_SCOPE_UNAVAILABLE' USING ERRCODE='P4E04'; END IF;
    ELSE
      IF ref->>'type'='ASSERTION' THEN
        SELECT a.source_kind,a.source_person_id,a.subject_person_id INTO evidence FROM public.assertions a
         WHERE a.id=(ref->>'id')::uuid AND a.case_id=plan.case_id AND a.family_id=family AND a.kind='STATEMENT' FOR SHARE;
      ELSIF ref->>'type'='OBSERVATION' THEN
        SELECT o.source_kind,o.source_person_id,o.subject_person_id INTO evidence FROM public.observations o
         WHERE o.id=(ref->>'id')::uuid AND o.case_id=plan.case_id AND o.family_id=family FOR SHARE;
      ELSE RAISE EXCEPTION 'CAREGIVER_CHECKIN_SCOPE_UNAVAILABLE' USING ERRCODE='P4E04'; END IF;
      IF NOT FOUND OR evidence.source_person_id IS DISTINCT FROM person THEN
        RAISE EXCEPTION 'CAREGIVER_CHECKIN_SCOPE_UNAVAILABLE' USING ERRCODE='P4E04';
      END IF;
      IF evidence.source_kind='SELF_STATEMENT' THEN
        IF evidence.subject_person_id IS DISTINCT FROM person THEN RAISE EXCEPTION 'CAREGIVER_CHECKIN_SCOPE_UNAVAILABLE' USING ERRCODE='P4E04'; END IF;
      ELSIF (ref->>'type'='ASSERTION' AND evidence.source_kind='GUARDIAN_RELAY')
         OR (ref->>'type'='OBSERVATION' AND evidence.source_kind='GUARDIAN_OBSERVATION') THEN
        PERFORM 1 FROM public.family_members m JOIN public.person_compliance_profiles cp ON cp.person_id=m.person_id
         WHERE m.family_id=family AND m.person_id=evidence.subject_person_id AND cp.guardian_person_id=person
           AND cp.age_band='MINOR_14_17' AND cp.minor_mode FOR SHARE OF m,cp;
        -- The approved UNDER_14 v1 scope is not CASE processing. A historical
        -- consent checkbox cannot extend that scope; the service repeats it.
        IF NOT FOUND THEN RAISE EXCEPTION 'CAREGIVER_CHECKIN_SCOPE_UNAVAILABLE' USING ERRCODE='P4E04'; END IF;
      ELSE RAISE EXCEPTION 'CAREGIVER_CHECKIN_SCOPE_UNAVAILABLE' USING ERRCODE='P4E04'; END IF;
    END IF;
  END LOOP;
  FOR source IN SELECT value FROM jsonb_array_elements(envelope->'sourceAuthority') LOOP
    ref := source->'ref';
    IF ref->>'type' IN ('DIALOGUE_MESSAGE','CHECKIN') THEN
      IF source->'subjectPersonId' IS DISTINCT FROM 'null'::jsonb OR source->>'processingDecision'<>'NOT_APPLICABLE' THEN
        RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
      END IF;
    ELSE
      IF ref->>'type'='ASSERTION' THEN
        SELECT a.subject_person_id INTO evidence FROM public.assertions a WHERE a.id=(ref->>'id')::uuid;
      ELSE
        SELECT o.subject_person_id INTO evidence FROM public.observations o WHERE o.id=(ref->>'id')::uuid;
      END IF;
      IF source->>'subjectPersonId' IS DISTINCT FROM evidence.subject_person_id::text OR source->>'processingDecision'<>'ALLOW' THEN
        RAISE EXCEPTION 'CAREGIVER_CHECKIN_TRUSTED_COMMIT_INVALID' USING ERRCODE='42501';
      END IF;
    END IF;
  END LOOP;
  now_at := clock_timestamp();
  IF session_deadline<=now_at THEN RAISE EXCEPTION 'CAREGIVER_CHECKIN_SESSION_EXPIRED' USING ERRCODE='P4E01'; END IF;
  IF expires_at<=now_at OR key_cutoff<=now_at THEN RAISE EXCEPTION 'CAREGIVER_CHECKIN_AUTHORITY_EXPIRED' USING ERRCODE='P4E02'; END IF;
  BEGIN
    INSERT INTO public.checkins AS written (id,client_submission_id,plan_version_id,case_id,family_id,task_id,submitted_by_person_id,
        execution_state,barriers,observed_changes,new_concerns,source_refs,submitted_at)
    VALUES ((intent->>'resultId')::uuid,(report->>'clientSubmissionId')::uuid,plan.id,plan.case_id,family,(report->>'taskId')::uuid,person,
      report->>'executionState',report->'barriers',report->'observedChanges',report->'newConcerns',report->'sourceRefs',issued_at)
    RETURNING written.id,written.submitted_at INTO id,submitted_at;
  EXCEPTION WHEN unique_violation THEN
    IF EXISTS (SELECT 1 FROM public.checkins c WHERE c.plan_version_id=plan.id AND c.submitted_by_person_id=person
        AND c.client_submission_id=(report->>'clientSubmissionId')::uuid) THEN
      RAISE EXCEPTION 'CAREGIVER_CHECKIN_SUBMISSION_CONFLICT' USING ERRCODE='P4E03';
    END IF;
    RAISE;
  END;
  INSERT INTO public.business_audit_events (family_id,actor_account_id,event_type,resource_type,resource_id,metadata)
  VALUES (family,account,'CAREGIVER_CHECKIN_RECORDED','CASE',plan.case_id,jsonb_build_object('caseId',plan.case_id,
    'planVersionId',plan.id,'version',plan.version,'contentHash',plan.content_hash,'checkinId',id,
    'clientSubmissionId',report->'clientSubmissionId','submittedByPersonId',person,'taskId',report->'taskId'));
  now_at := clock_timestamp();
  IF session_deadline<=now_at THEN RAISE EXCEPTION 'CAREGIVER_CHECKIN_SESSION_EXPIRED' USING ERRCODE='P4E01'; END IF;
  IF expires_at<=now_at OR key_cutoff<=now_at THEN RAISE EXCEPTION 'CAREGIVER_CHECKIN_AUTHORITY_EXPIRED' USING ERRCODE='P4E02'; END IF;
  RETURN NEXT;
END
$function$;

CREATE OR REPLACE FUNCTION app.guard_caregiver_followup_safety() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  identity record;
  current_case record;
  plan record;
  schedule record;
  activation_deadline timestamptz;
  activation_is_current boolean;
  schedule_is_current boolean;
  original_family text := coalesce(current_setting('app.family_id',true),'');
BEGIN
  IF NEW.name<>'caregiver-followup' OR jsonb_typeof(NEW.data) IS DISTINCT FROM 'object'
     OR NEW.data-ARRAY['scheduleId','scheduleRevision']<>'{}'::jsonb
     OR jsonb_typeof(NEW.data->'scheduleId') IS DISTINCT FROM 'string'
     OR (NEW.data->>'scheduleId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') IS NOT TRUE
     OR jsonb_typeof(NEW.data->'scheduleRevision') IS DISTINCT FROM 'number'
     OR (NEW.data->>'scheduleRevision' ~ '^[1-9][0-9]*$') IS NOT TRUE THEN RETURN NEW; END IF;
  -- Resolve identity without a dependent lock, then acquire Case first. A pure
  -- 052 adapter probe with no schedule is not proof of executable authority.
  SELECT s.id,s.case_id,s.family_id,s.plan_version_id INTO identity FROM public.case_followup_schedules s
   WHERE s.id=(NEW.data->>'scheduleId')::uuid;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF session_user='xiaoshuyin_app' AND identity.family_id IS DISTINCT FROM public.app_family_id() THEN
    RAISE EXCEPTION 'CAREGIVER_FOLLOWUP_SAFETY_BLOCKED' USING ERRCODE='23514';
  END IF;
  PERFORM set_config('app.family_id',identity.family_id::text,true);
  SELECT c.* INTO current_case FROM public.cases c WHERE c.id=identity.case_id AND c.family_id=identity.family_id FOR UPDATE;
  IF NOT FOUND OR current_case.status<>'OPEN' OR current_case.phase<>'EXECUTION' OR NOT current_case.is_primary THEN
    RAISE EXCEPTION 'CAREGIVER_FOLLOWUP_SAFETY_BLOCKED' USING ERRCODE='23514';
  END IF;
  SELECT p.* INTO plan FROM public.plan_versions p
    JOIN public.plan_version_interventions link ON link.plan_version_id=p.id AND link.position=1 AND link.intervention_instance_id=p.intervention_instance_id
   WHERE p.id=identity.plan_version_id AND p.case_id=identity.case_id AND p.family_id=identity.family_id
     AND p.status='ACTIVE' AND p.review_state='CURRENT' AND p.plan_format='ACTION_PLAN'
     AND NOT EXISTS (SELECT 1 FROM public.plan_version_interventions extra WHERE extra.plan_version_id=p.id AND extra.position<>1)
   FOR SHARE OF p,link;
  IF NOT FOUND THEN RAISE EXCEPTION 'CAREGIVER_FOLLOWUP_SAFETY_BLOCKED' USING ERRCODE='23514'; END IF;
  PERFORM 1 FROM public.intervention_instances i WHERE i.id=plan.intervention_instance_id AND i.case_id=plan.case_id AND i.family_id=plan.family_id
    AND i.owner_person_id=plan.owner_person_id AND i.scene_id='DIGITAL_USE' AND i.stream_code='FAMILY_ALLIANCE' AND i.review_state='CURRENT' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CAREGIVER_FOLLOWUP_SAFETY_BLOCKED' USING ERRCODE='23514'; END IF;
  PERFORM 1 FROM public.tasks t WHERE t.plan_version_id=plan.id AND t.case_id=plan.case_id AND t.family_id=plan.family_id
    ORDER BY t.position,t.id FOR SHARE;
  IF EXISTS (SELECT 1 FROM public.tasks t WHERE t.plan_version_id=plan.id AND t.case_id=plan.case_id AND t.family_id=plan.family_id
      AND t.review_state<>'CURRENT') THEN RAISE EXCEPTION 'CAREGIVER_FOLLOWUP_SAFETY_BLOCKED' USING ERRCODE='23514'; END IF;
  SELECT s.* INTO schedule FROM public.case_followup_schedules s WHERE s.id=identity.id AND s.case_id=plan.case_id
    AND s.family_id=plan.family_id AND s.plan_version_id=plan.id AND s.owner_person_id=plan.owner_person_id FOR UPDATE;
  IF NOT FOUND OR schedule.status<>'SCHEDULED' OR schedule.schedule_revision::text IS DISTINCT FROM NEW.data->>'scheduleRevision'
     OR NEW.singleton_key IS DISTINCT FROM schedule.id::text || ':' || schedule.schedule_revision::text THEN
    RAISE EXCEPTION 'CAREGIVER_FOLLOWUP_SAFETY_BLOCKED' USING ERRCODE='23514';
  END IF;
  -- Only the activation written by this physical transaction carries the
  -- enqueue deadline. Historical and pure 052 fixture jobs stay unattached.
  SELECT s.xmin=pg_current_xact_id()::xid INTO schedule_is_current
    FROM public.case_followup_schedules s WHERE s.id=schedule.id;
  SELECT v.activation_use_until,(v.xmin=pg_current_xact_id()::xid) INTO activation_deadline,activation_is_current
    FROM app.caregiver_plan_version_validation v WHERE v.plan_version_id=plan.id FOR SHARE;
  IF activation_is_current THEN
    IF schedule_is_current IS DISTINCT FROM true OR activation_deadline IS NULL THEN
      RAISE EXCEPTION 'CAREGIVER_FOLLOWUP_SAFETY_BLOCKED' USING ERRCODE='23514';
    END IF;
    IF clock_timestamp()>=activation_deadline THEN
      RAISE EXCEPTION 'CAREGIVER_FOLLOWUP_AUTHORITY_EXPIRED' USING ERRCODE='P4D02';
    END IF;
  END IF;
  PERFORM set_config('app.family_id',original_family,true);
  RETURN NEW;
END
$function$;
