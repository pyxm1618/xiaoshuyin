-- §2.10: a caregiver may explicitly decline to report their own degree of
-- execution. This is not UNKNOWN, a task state, or an outcome. Keep earlier
-- releases and all of their stored values without rewriting business rows.
ALTER TABLE public.checkins DROP CONSTRAINT checkins_execution_state_check;
ALTER TABLE public.checkins ADD CONSTRAINT checkins_execution_state_check
  CHECK (execution_state IN ('UNKNOWN','IN_PROGRESS','PARTIAL','COMPLETED','NOT_EXECUTED','DECLINED'));
-- Exact 075 writer, except for that same enum member. CREATE OR REPLACE
-- preserves the existing role, privileges, search_path and command boundary.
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
       OR (report->>'executionState' IN ('UNKNOWN','IN_PROGRESS','PARTIAL','COMPLETED','NOT_EXECUTED','DECLINED')) IS NOT TRUE THEN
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
