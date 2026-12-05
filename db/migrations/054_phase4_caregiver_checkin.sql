-- Phase 4 T007 caregiver Checkin persistence. Runtime access requires a later
-- Common Core command with live actor, Evidence and Case authority.
CREATE TABLE checkins (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  client_submission_id uuid NOT NULL,
  plan_version_id uuid NOT NULL,
  case_id uuid NOT NULL,
  family_id uuid NOT NULL,
  task_id uuid,
  submitted_by_person_id uuid NOT NULL,
  execution_state text NOT NULL CONSTRAINT checkins_execution_state_check CHECK (
    execution_state IN ('UNKNOWN','IN_PROGRESS','PARTIAL','COMPLETED','NOT_EXECUTED')
  ),
  barriers jsonb NOT NULL CHECK (jsonb_typeof(barriers) = 'array'),
  observed_changes jsonb NOT NULL CHECK (jsonb_typeof(observed_changes) = 'array'),
  new_concerns jsonb NOT NULL CHECK (jsonb_typeof(new_concerns) = 'array'),
  source_refs jsonb NOT NULL CHECK (jsonb_typeof(source_refs) = 'array'),
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(submitted_at)),
  CONSTRAINT checkins_exact_plan_fk FOREIGN KEY (plan_version_id, case_id, family_id, submitted_by_person_id)
    REFERENCES public.plan_versions (id, case_id, family_id, owner_person_id) ON DELETE RESTRICT,
  CONSTRAINT checkins_exact_task_fk FOREIGN KEY (task_id, plan_version_id, case_id, family_id)
    REFERENCES public.tasks (id, plan_version_id, case_id, family_id) ON DELETE RESTRICT,
  CONSTRAINT checkins_submission_key UNIQUE (plan_version_id, submitted_by_person_id, client_submission_id)
);

CREATE FUNCTION app.guard_caregiver_checkin_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $function$
BEGIN
  PERFORM 1 FROM public.plan_versions p
    JOIN public.cases c ON c.id=p.case_id AND c.family_id=p.family_id
   WHERE p.id=NEW.plan_version_id AND p.case_id=NEW.case_id AND p.family_id=NEW.family_id
     AND p.owner_person_id=NEW.submitted_by_person_id
     AND p.status='ACTIVE' AND p.review_state='CURRENT'
     AND c.status='OPEN' AND c.is_primary
   FOR SHARE OF p, c;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CAREGIVER_CHECKIN_PLAN_NOT_CURRENT' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$function$;

CREATE FUNCTION app.reject_caregiver_checkin_history_mutation() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $function$
BEGIN
  RAISE EXCEPTION 'CAREGIVER_CHECKIN_HISTORY_IMMUTABLE' USING ERRCODE='23514';
END
$function$;

CREATE TRIGGER checkins_current_plan_insert BEFORE INSERT ON public.checkins
  FOR EACH ROW EXECUTE FUNCTION app.guard_caregiver_checkin_insert();
CREATE TRIGGER checkins_history_immutable BEFORE UPDATE OR DELETE ON public.checkins
  FOR EACH ROW EXECUTE FUNCTION app.reject_caregiver_checkin_history_mutation();

ALTER TABLE public.checkins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.checkins FORCE ROW LEVEL SECURITY;
CREATE POLICY checkins_execution_owner ON public.checkins
  TO xiaoshuyin_migrator USING (true) WITH CHECK (true);

REVOKE ALL ON public.checkins FROM PUBLIC, xiaoshuyin_app;
REVOKE ALL ON FUNCTION app.guard_caregiver_checkin_insert() FROM PUBLIC, xiaoshuyin_app;
REVOKE ALL ON FUNCTION app.reject_caregiver_checkin_history_mutation() FROM PUBLIC, xiaoshuyin_app;

-- Bounded T007 continuation (no prior 054 checksum may be present).
-- The complete original 3212-byte/66-line prefix above is immutable. All new
-- bodies use PL/pgSQL records/primitive types: 056/057/062 are installed later
-- on a clean database, and no live command is enabled before the full install.
DO $vocab$
DECLARE
  target record;
  prior text;
BEGIN
  FOR target IN SELECT * FROM (VALUES
    ('idempotency_keys','idempotency_keys_command_type_check','command_type = ''CASE_RECORD_EXECUTION'''),
    ('business_audit_events','business_audit_events_event_type_check','event_type = ''CAREGIVER_CHECKIN_RECORDED''')
  ) AS vocab(table_name,constraint_name,extension) LOOP
    SELECT pg_get_expr(c.conbin,c.conrelid) INTO STRICT prior FROM pg_constraint c
     WHERE c.conrelid=format('public.%I',target.table_name)::regclass
       AND c.conname=target.constraint_name AND c.contype='c';
    EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I',target.table_name,target.constraint_name);
    EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I CHECK ((%s) OR (%s))',
      target.table_name,target.constraint_name,prior,target.extension);
  END LOOP;
END
$vocab$;

CREATE FUNCTION app.read_caregiver_execution(p_case_id uuid,p_plan_id uuid)
RETURNS TABLE (collection jsonb)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  family uuid := public.app_family_id();
  person uuid := public.app_person_id();
  plan record;
BEGIN
  IF session_user<>'xiaoshuyin_app' OR public.app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT'
     OR app.caregiver_draft_reader(family,person) IS NOT TRUE THEN RETURN; END IF;
  PERFORM 1 FROM public.accounts a JOIN public.persons p ON p.account_id=a.id
    JOIN public.family_members m ON m.person_id=p.id
    JOIN public.families f ON f.id=m.family_id AND f.created_by_person_id=p.id
    JOIN public.person_compliance_profiles cp ON cp.person_id=p.id
   WHERE a.id=public.app_account_id() AND a.status='ACTIVE' AND p.id=person AND f.id=family
     AND cp.age_band='ADULT' AND NOT cp.minor_mode AND nullif(btrim(cp.verified_source::text),'') IS NOT NULL
   FOR SHARE OF a,p,m,f,cp;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM 1 FROM public.cases c WHERE c.id=p_case_id AND c.family_id=family FOR SHARE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT p.* INTO plan FROM public.plan_versions p
    JOIN public.plan_version_interventions link ON link.plan_version_id=p.id AND link.position=1
      AND link.intervention_instance_id=p.intervention_instance_id
    JOIN public.intervention_instances i ON i.id=link.intervention_instance_id
      AND i.case_id=p.case_id AND i.family_id=p.family_id AND i.owner_person_id=p.owner_person_id
   WHERE p.id=p_plan_id AND p.case_id=p_case_id AND p.family_id=family AND p.owner_person_id=person
     AND p.plan_format='ACTION_PLAN' AND i.scene_id='DIGITAL_USE' AND i.stream_code='FAMILY_ALLIANCE'
     AND NOT EXISTS (SELECT 1 FROM public.plan_version_interventions extra WHERE extra.plan_version_id=p.id AND extra.position<>1)
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p.tasks) task
       WHERE task->>'ownerPersonId' IS DISTINCT FROM person::text OR task->'requiredCollaboratorPersonIds' IS DISTINCT FROM '[]'::jsonb)
   FOR SHARE OF p,link,i;
  IF NOT FOUND THEN RETURN; END IF;
  -- Keep real stored states and the full history. The service independently
  -- authorizes Goal and each returned source before public disclosure.
  collection := jsonb_build_object('planVersionId',plan.id,'items',coalesce((
    SELECT jsonb_agg(jsonb_build_object('id',t.id,'ownerPersonId',t.owner_person_id,
      'action',t.action,'triggerOrCadence',t.trigger_or_cadence,'observationMethod',t.observation_method,
      'supportOrBarrierPlan',t.support_or_barrier_plan,'state',t.state,'reviewState',t.review_state)
      || CASE WHEN t.due_at IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('dueAt',
        to_char(t.due_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) END ORDER BY t.position,t.id)
    FROM public.tasks t WHERE t.plan_version_id=plan.id AND t.case_id=p_case_id AND t.family_id=family
  ),'[]'::jsonb),'checkins',coalesce((
    SELECT jsonb_agg(jsonb_build_object('id',c.id,'clientSubmissionId',c.client_submission_id,
      'caseId',c.case_id,'planVersionId',c.plan_version_id,'taskId',c.task_id,
      'submittedByPersonId',c.submitted_by_person_id,'submittedAt',
      to_char(c.submitted_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'executionState',c.execution_state,'barriers',c.barriers,'observedChanges',c.observed_changes,
      'newConcerns',c.new_concerns,'sourceRefs',c.source_refs) ORDER BY c.submitted_at,c.id)
    FROM public.checkins c WHERE c.plan_version_id=plan.id AND c.case_id=p_case_id AND c.family_id=family
  ),'[]'::jsonb));
  RETURN NEXT;
END
$function$;
REVOKE ALL ON FUNCTION app.read_caregiver_execution(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_caregiver_execution(uuid,uuid) TO xiaoshuyin_app;

CREATE FUNCTION app.read_caregiver_followups(p_case_id uuid,p_plan_id uuid)
RETURNS TABLE (collection jsonb)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  family uuid := public.app_family_id();
  person uuid := public.app_person_id();
  plan record;
BEGIN
  IF session_user<>'xiaoshuyin_app' OR public.app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT'
     OR app.caregiver_draft_reader(family,person) IS NOT TRUE THEN RETURN; END IF;
  PERFORM 1 FROM public.accounts a JOIN public.persons p ON p.account_id=a.id
    JOIN public.family_members m ON m.person_id=p.id
    JOIN public.families f ON f.id=m.family_id AND f.created_by_person_id=p.id
    JOIN public.person_compliance_profiles cp ON cp.person_id=p.id
   WHERE a.id=public.app_account_id() AND a.status='ACTIVE' AND p.id=person AND f.id=family
     AND cp.age_band='ADULT' AND NOT cp.minor_mode AND nullif(btrim(cp.verified_source::text),'') IS NOT NULL
   FOR SHARE OF a,p,m,f,cp;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM 1 FROM public.cases c WHERE c.id=p_case_id AND c.family_id=family FOR SHARE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT p.* INTO plan FROM public.plan_versions p
    JOIN public.plan_version_interventions link ON link.plan_version_id=p.id AND link.position=1
      AND link.intervention_instance_id=p.intervention_instance_id
    JOIN public.intervention_instances i ON i.id=link.intervention_instance_id
      AND i.case_id=p.case_id AND i.family_id=p.family_id AND i.owner_person_id=p.owner_person_id
   WHERE p.id=p_plan_id AND p.case_id=p_case_id AND p.family_id=family AND p.owner_person_id=person
     AND p.plan_format='ACTION_PLAN' AND i.scene_id='DIGITAL_USE' AND i.stream_code='FAMILY_ALLIANCE'
     AND NOT EXISTS (SELECT 1 FROM public.plan_version_interventions extra WHERE extra.plan_version_id=p.id AND extra.position<>1)
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p.tasks) task
       WHERE task->>'ownerPersonId' IS DISTINCT FROM person::text OR task->'requiredCollaboratorPersonIds' IS DISTINCT FROM '[]'::jsonb)
   FOR SHARE OF p,link,i;
  IF NOT FOUND THEN RETURN; END IF;
  collection := jsonb_build_object('planVersionId',plan.id,'items',coalesce((
    SELECT jsonb_agg(jsonb_build_object('id',s.id,'planVersionId',s.plan_version_id,'revision',s.schedule_revision,
      'reviewAt',to_char(s.due_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'trackingMode',s.tracking_mode,'status',s.status,'cancelledAt',
      CASE WHEN s.cancelled_at IS NOT NULL THEN to_char(s.cancelled_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END)
      ORDER BY s.schedule_revision,s.id)
    FROM public.case_followup_schedules s
    WHERE s.plan_version_id=plan.id AND s.case_id=p_case_id AND s.family_id=family AND s.owner_person_id=person
  ),'[]'::jsonb));
  RETURN NEXT;
END
$function$;
REVOKE ALL ON FUNCTION app.read_caregiver_followups(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_caregiver_followups(uuid,uuid) TO xiaoshuyin_app;

CREATE FUNCTION app.commit_caregiver_checkin(p_key_id text,p_payload text,p_mac bytea)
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
REVOKE ALL ON FUNCTION app.commit_caregiver_checkin(text,text,bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.commit_caregiver_checkin(text,text,bytea) TO xiaoshuyin_app;

-- Consume only a persisted Safety fact. No risk classification, Case mutation,
-- lifecycle transition, permission expansion or automatic resume lives here.
CREATE FUNCTION app.suppress_caregiver_execution_for_safety(p_case_id uuid,p_family_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  affected_plans uuid[];
  affected_interventions uuid[];
  affected_schedules uuid[];
  suppression_time timestamptz;
BEGIN
  -- A Hold outside this execution line has no caregiver dependents to suppress.
  -- The migrator's existing Plan policy permits this exact-scope existence check
  -- even for trusted maintenance callers without a Family context.
  IF p_case_id IS NOT NULL AND p_family_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.plan_versions p WHERE p.case_id=p_case_id
      AND p.family_id=p_family_id AND p.status='ACTIVE' AND p.plan_format='ACTION_PLAN'
  ) THEN RETURN; END IF;
  IF p_case_id IS NULL OR p_family_id IS NULL OR p_family_id IS DISTINCT FROM public.app_family_id() THEN
    RAISE EXCEPTION 'CAREGIVER_SAFETY_SCOPE_UNAVAILABLE' USING ERRCODE='42501';
  END IF;
  PERFORM 1 FROM public.cases c WHERE c.id=p_case_id AND c.family_id=p_family_id AND c.status='SAFETY_HOLD' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CAREGIVER_SAFETY_HOLD_REQUIRED' USING ERRCODE='23514'; END IF;

  -- Freeze the finite set once, after the Case lock, before touching dependents.
  SELECT array_agg(locked.id ORDER BY locked.id) INTO affected_plans FROM (
    SELECT p.id FROM public.plan_versions p
      JOIN public.plan_version_interventions link ON link.plan_version_id=p.id AND link.position=1
        AND link.intervention_instance_id=p.intervention_instance_id
      JOIN public.intervention_instances i ON i.id=link.intervention_instance_id AND i.case_id=p.case_id
        AND i.family_id=p.family_id AND i.owner_person_id=p.owner_person_id
     WHERE p.case_id=p_case_id AND p.family_id=p_family_id AND p.status='ACTIVE' AND p.plan_format='ACTION_PLAN'
       AND i.scene_id='DIGITAL_USE' AND i.stream_code='FAMILY_ALLIANCE'
       AND NOT EXISTS (SELECT 1 FROM public.plan_version_interventions extra WHERE extra.plan_version_id=p.id AND extra.position<>1)
       AND jsonb_array_length(p.tasks)>0 AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p.tasks) task
         WHERE task->>'ownerPersonId' IS DISTINCT FROM p.owner_person_id::text
           OR task->'requiredCollaboratorPersonIds' IS DISTINCT FROM '[]'::jsonb)
     ORDER BY p.id FOR UPDATE OF p
  ) locked;
  IF affected_plans IS NULL THEN RETURN; END IF;
  SELECT array_agg(locked.id ORDER BY locked.id) INTO affected_interventions FROM (
    SELECT i.id FROM public.intervention_instances i JOIN public.plan_version_interventions link ON link.intervention_instance_id=i.id
     WHERE link.plan_version_id=ANY(affected_plans) AND link.position=1 AND i.case_id=p_case_id AND i.family_id=p_family_id
     ORDER BY i.id FOR UPDATE OF i
  ) locked;
  PERFORM 1 FROM public.tasks t WHERE t.plan_version_id=ANY(affected_plans) AND t.case_id=p_case_id AND t.family_id=p_family_id
    ORDER BY t.plan_version_id,t.position,t.id FOR UPDATE;
  SELECT array_agg(locked.id ORDER BY locked.id) INTO affected_schedules FROM (
    SELECT s.id FROM public.case_followup_schedules s
     WHERE s.plan_version_id=ANY(affected_plans) AND s.case_id=p_case_id AND s.family_id=p_family_id
     ORDER BY s.plan_version_id,s.schedule_revision,s.id FOR UPDATE
  ) locked;
  PERFORM 1 FROM pgboss.job j JOIN public.case_followup_schedules s ON s.id=ANY(affected_schedules)
    AND j.name='caregiver-followup' AND j.singleton_key=s.id::text || ':' || s.schedule_revision::text
    AND j.data=jsonb_build_object('scheduleId',s.id,'scheduleRevision',s.schedule_revision)
   ORDER BY s.id,s.schedule_revision,j.id FOR UPDATE OF j;

  UPDATE public.plan_versions p SET review_state='NEEDS_REVIEW'
   WHERE p.id=ANY(affected_plans) AND p.case_id=p_case_id AND p.family_id=p_family_id AND p.review_state<>'NEEDS_REVIEW';
  UPDATE public.intervention_instances i SET review_state='NEEDS_REVIEW'
   WHERE i.id=ANY(affected_interventions) AND i.case_id=p_case_id AND i.family_id=p_family_id AND i.review_state<>'NEEDS_REVIEW';
  UPDATE public.tasks t SET review_state='NEEDS_REVIEW',
    state=CASE WHEN t.state IN ('PENDING','IN_PROGRESS','PARTIAL','NOT_EXECUTED') THEN 'PAUSED' ELSE t.state END
   WHERE t.plan_version_id=ANY(affected_plans) AND t.case_id=p_case_id AND t.family_id=p_family_id
     AND (t.review_state<>'NEEDS_REVIEW' OR t.state IN ('PENDING','IN_PROGRESS','PARTIAL','NOT_EXECUTED'));
  suppression_time := clock_timestamp();
  UPDATE public.case_followup_schedules s SET status='CANCELLED',cancelled_at=suppression_time
   WHERE s.id=ANY(affected_schedules) AND s.case_id=p_case_id AND s.family_id=p_family_id AND s.status='SCHEDULED';
  UPDATE pgboss.job j SET state='cancelled',completed_on=suppression_time
    FROM public.case_followup_schedules s
   WHERE s.id=ANY(affected_schedules) AND s.case_id=p_case_id AND s.family_id=p_family_id
     AND j.name='caregiver-followup' AND j.singleton_key=s.id::text || ':' || s.schedule_revision::text
     AND j.data=jsonb_build_object('scheduleId',s.id,'scheduleRevision',s.schedule_revision)
     AND j.state IN ('created','retry','active');
END
$function$;
REVOKE ALL ON FUNCTION app.suppress_caregiver_execution_for_safety(uuid,uuid) FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION app.consume_caregiver_safety_hold() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
  IF TG_OP='UPDATE' AND OLD.status IS DISTINCT FROM NEW.status AND NEW.status='SAFETY_HOLD' THEN
    PERFORM app.suppress_caregiver_execution_for_safety(NEW.id,NEW.family_id);
  END IF;
  RETURN NULL;
END
$function$;
REVOKE ALL ON FUNCTION app.consume_caregiver_safety_hold() FROM PUBLIC, xiaoshuyin_app;
CREATE TRIGGER cases_caregiver_safety_consumer AFTER UPDATE OF status ON public.cases
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status='SAFETY_HOLD')
  EXECUTE FUNCTION app.consume_caregiver_safety_hold();

CREATE FUNCTION app.guard_caregiver_followup_safety() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  identity record;
  current_case record;
  plan record;
  schedule record;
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
  PERFORM set_config('app.family_id',original_family,true);
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION app.guard_caregiver_followup_safety() FROM PUBLIC, xiaoshuyin_app;
CREATE TRIGGER caregiver_followup_safety_insert BEFORE INSERT ON pgboss.job
  FOR EACH ROW EXECUTE FUNCTION app.guard_caregiver_followup_safety();

-- FORCE RLS applies to the migrator too. Enumerate only FK-bound active Plan
-- scopes through the existing owner policy, not an unscoped Case query. Clean
-- 054-before-056/057/062 has no business rows and calls no future-dependent body.
DO $safety_backfill$
DECLARE
  scope record;
  original_family text := coalesce(current_setting('app.family_id',true),'');
BEGIN
  FOR scope IN SELECT DISTINCT p.case_id,p.family_id FROM public.plan_versions p WHERE p.status='ACTIVE'
    ORDER BY p.family_id,p.case_id LOOP
    PERFORM set_config('app.family_id',scope.family_id::text,true);
    PERFORM 1 FROM public.cases c WHERE c.id=scope.case_id AND c.family_id=scope.family_id AND c.status='SAFETY_HOLD' FOR UPDATE;
    IF FOUND THEN PERFORM app.suppress_caregiver_execution_for_safety(scope.case_id,scope.family_id); END IF;
  END LOOP;
  PERFORM set_config('app.family_id',original_family,true);
END
$safety_backfill$;
