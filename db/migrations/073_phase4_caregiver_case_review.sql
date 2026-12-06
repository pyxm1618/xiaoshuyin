-- T007/OR2; FR-004..007; V1 Technical 6.7 / 7.3 / 8.4 / 9.
-- Generic storage is not a generic writer. Only the signed CASE_OVERALL
-- mechanical Open/Read gateway below is admitted in this migration.
CREATE TABLE reviews (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  review_id uuid NOT NULL DEFAULT uuidv7(),
  version integer NOT NULL CHECK (version >= 1),
  family_id uuid NOT NULL,
  case_id uuid NOT NULL,
  review_scope text NOT NULL CHECK (review_scope IN ('FAMILY_ALLIANCE_TARGET_LIST','PHONE_USE_CONTRACT','CASE_OVERALL')),
  plan_version_id uuid,
  plan_version integer CHECK (plan_version >= 1),
  plan_content_hash text CHECK (plan_content_hash ~ '^[a-f0-9]{64}$'),
  scene_package_version text,
  self_assessment_artifact_id uuid,
  self_assessment_revision integer CHECK (self_assessment_revision >= 1),
  target_selection_node_revision integer CHECK (target_selection_node_revision >= 1),
  selection_revision integer CHECK (selection_revision >= 1),
  selected_targets jsonb,
  contract_id uuid,
  contract_version integer CHECK (contract_version >= 1),
  contract_revision integer CHECK (contract_revision >= 1),
  subject_identity text NOT NULL CHECK (subject_identity ~ '^[a-f0-9]{64}$'),
  subject_snapshot jsonb NOT NULL,
  baseline_refs jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(baseline_refs)='array'),
  checkin_refs jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(checkin_refs)='array'),
  protective_condition_observations jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(protective_condition_observations)='array'),
  benefit_observations jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(benefit_observations)='array'),
  adverse_observations jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(adverse_observations)='array'),
  outcome_candidate text CHECK (outcome_candidate IN ('IMPROVED','NO_CHANGE','WORSENED','UNKNOWN')),
  uncertainty jsonb NOT NULL CHECK (jsonb_typeof(uncertainty)='array'),
  next_action text CHECK (next_action IN ('CONTINUE','ADJUST_PLAN','REASSESS','WAIT','PAUSE','MAINTENANCE','OUT_OF_SCOPE','REFERRAL','SAFETY_HOLD')),
  reviewer_source uuid NOT NULL REFERENCES public.persons(id) ON DELETE RESTRICT,
  opened_at timestamptz NOT NULL CHECK (isfinite(opened_at)),
  completed_at timestamptz CHECK (completed_at IS NULL OR (isfinite(completed_at) AND completed_at>=opened_at)),
  case_overall_open_snapshot jsonb,
  CONSTRAINT reviews_case_fk FOREIGN KEY (case_id,family_id) REFERENCES public.cases(id,family_id) ON DELETE RESTRICT,
  CONSTRAINT reviews_plan_fk FOREIGN KEY (plan_version_id,case_id,family_id) REFERENCES public.plan_versions(id,case_id,family_id) ON DELETE RESTRICT,
  CONSTRAINT reviews_assessment_fk FOREIGN KEY (self_assessment_artifact_id,case_id,family_id) REFERENCES public.scene_artifacts(id,case_id,family_id) ON DELETE RESTRICT,
  CONSTRAINT reviews_contract_fk FOREIGN KEY (contract_id,case_id,family_id) REFERENCES public.digital_use_contract_versions(id,case_id,family_id) ON DELETE RESTRICT,
  CONSTRAINT reviews_logical_version_key UNIQUE (review_id,version),
  CONSTRAINT reviews_subject_version_key UNIQUE (family_id,case_id,review_scope,subject_identity,review_id,version),
  CONSTRAINT reviews_plan_binding CHECK ((plan_version_id IS NULL AND plan_version IS NULL AND plan_content_hash IS NULL)
    OR (plan_version_id IS NOT NULL AND plan_version IS NOT NULL AND plan_content_hash IS NOT NULL)),
  CONSTRAINT reviews_scope_binding CHECK ((
    review_scope='FAMILY_ALLIANCE_TARGET_LIST' AND scene_package_version IS NOT NULL
    AND self_assessment_artifact_id IS NOT NULL AND self_assessment_revision IS NOT NULL
    AND target_selection_node_revision IS NOT NULL AND selection_revision IS NOT NULL
    AND selected_targets IS NOT NULL AND jsonb_typeof(selected_targets)='array' AND jsonb_array_length(selected_targets)>0
    AND contract_id IS NULL AND contract_version IS NULL AND contract_revision IS NULL
  ) OR (
    review_scope='PHONE_USE_CONTRACT' AND scene_package_version IS NOT NULL
    AND contract_id IS NOT NULL AND contract_version IS NOT NULL AND contract_revision IS NOT NULL
    AND self_assessment_artifact_id IS NULL AND self_assessment_revision IS NULL
    AND target_selection_node_revision IS NULL AND selection_revision IS NULL AND selected_targets IS NULL
  ) OR (
    review_scope='CASE_OVERALL' AND scene_package_version IS NULL
    AND self_assessment_artifact_id IS NULL AND self_assessment_revision IS NULL
    AND target_selection_node_revision IS NULL AND selection_revision IS NULL AND selected_targets IS NULL
    AND contract_id IS NULL AND contract_version IS NULL AND contract_revision IS NULL
  )),
  CONSTRAINT reviews_mechanical_payload CHECK (case_overall_open_snapshot IS NULL OR (
    review_scope='CASE_OVERALL' AND plan_version_id IS NOT NULL AND version=1
    AND completed_at IS NULL AND next_action IS NULL AND outcome_candidate IS NULL
    AND jsonb_typeof(case_overall_open_snapshot)='object'
    AND case_overall_open_snapshot ?& ARRAY['id','version','caseId','caseVersion','planVersionId','review_scope','goal',
      'goalParentActions','formulationSnapshot','planSnapshot','executionSnapshot','sourceIndex','checkinRefs','executionState',
      'benefits','adverseObservations','protectiveConditionObservations','uncertainty','nextAction','completionBasis',
      'reviewerSource','openedAt','trigger','assessmentStatus']
    AND case_overall_open_snapshot-ARRAY['id','version','caseId','caseVersion','planVersionId','review_scope','goal',
      'goalParentActions','formulationSnapshot','planSnapshot','executionSnapshot','sourceIndex','checkinRefs','executionState',
      'benefits','adverseObservations','protectiveConditionObservations','uncertainty','nextAction','completionBasis',
      'reviewerSource','openedAt','trigger','assessmentStatus']='{}'::jsonb
    AND (case_overall_open_snapshot->>'id'=review_id::text) IS TRUE
    AND (case_overall_open_snapshot->'version'=to_jsonb(version)) IS TRUE
    AND (case_overall_open_snapshot->>'caseId'=case_id::text) IS TRUE
    AND (case_overall_open_snapshot->>'planVersionId'=plan_version_id::text) IS TRUE
    AND (case_overall_open_snapshot->>'reviewerSource'=reviewer_source::text) IS TRUE
    AND (case_overall_open_snapshot->'planSnapshot'->>'id'=plan_version_id::text) IS TRUE
    AND (case_overall_open_snapshot->'planSnapshot'->'version'=to_jsonb(plan_version)) IS TRUE
    AND (case_overall_open_snapshot->'planSnapshot'->>'contentHash'=plan_content_hash) IS TRUE
    AND (case_overall_open_snapshot->'checkinRefs'=checkin_refs) IS TRUE
    AND (case_overall_open_snapshot->'uncertainty'=uncertainty) IS TRUE
    AND (case_overall_open_snapshot->'benefits'=benefit_observations) IS TRUE
    AND (case_overall_open_snapshot->'adverseObservations'=adverse_observations) IS TRUE
    AND (case_overall_open_snapshot->'protectiveConditionObservations'=protective_condition_observations) IS TRUE
    AND (case_overall_open_snapshot->>'review_scope'='CASE_OVERALL') IS TRUE
    AND (case_overall_open_snapshot->>'assessmentStatus'='NOT_ASSESSED') IS TRUE
    AND (case_overall_open_snapshot->'nextAction'='null'::jsonb) IS TRUE
    AND (case_overall_open_snapshot->'completionBasis'='null'::jsonb) IS TRUE
    AND benefit_observations='[]'::jsonb AND adverse_observations='[]'::jsonb
    AND protective_condition_observations='[]'::jsonb AND uncertainty @> '["NOT_ASSESSED"]'::jsonb
  ))
);
CREATE UNIQUE INDEX reviews_one_unresolved_case_overall ON public.reviews(case_id)
  WHERE review_scope='CASE_OVERALL' AND completed_at IS NULL;
ALTER TABLE public.reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY reviews_owner ON public.reviews TO xiaoshuyin_migrator USING (true) WITH CHECK (true);
REVOKE ALL ON public.reviews FROM PUBLIC,xiaoshuyin_app;

-- Resolve only the three frozen subjects; pin revisions on INSERT, not via
-- mutable-revision FKs which would destroy the readability of old versions.
CREATE FUNCTION app.bind_review_subject() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  anchor record;
  target record;
  item jsonb;
  binding jsonb;
  targets jsonb := '[]';
  selected_target_count integer;
  selection_is_coherent boolean;
  fingerprint text;
  previous record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('REVIEW_ID:'||NEW.review_id::text,0));
  SELECT r.* INTO previous FROM public.reviews r WHERE r.review_id=NEW.review_id ORDER BY r.version LIMIT 1;
  IF NEW.review_scope='FAMILY_ALLIANCE_TARGET_LIST' THEN
    PERFORM 1 FROM public.scene_node_states s WHERE s.case_id=NEW.case_id AND s.family_id=NEW.family_id
      AND s.node_code='A3000' AND s.scene_package_version=NEW.scene_package_version FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SUBJECT_MISMATCH' USING ERRCODE='23514'; END IF;
    PERFORM 1 FROM public.scene_node_states s WHERE s.case_id=NEW.case_id AND s.family_id=NEW.family_id
      AND s.node_code='A3002' AND s.scene_package_version=NEW.scene_package_version
      AND s.revision=NEW.target_selection_node_revision FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SUBJECT_MISMATCH' USING ERRCODE='23514'; END IF;
    SELECT a.* INTO anchor FROM public.scene_artifacts a WHERE a.id=NEW.self_assessment_artifact_id
      AND a.case_id=NEW.case_id AND a.family_id=NEW.family_id AND a.artifact_type='FAMILY_ALLIANCE_SELF_ASSESSMENT'
      AND a.scene_package_version=NEW.scene_package_version AND a.revision=NEW.self_assessment_revision;
    -- Scene artifacts are append-only (no UPDATE policy). The composite FK
    -- obtains the identity KEY SHARE lock; FOR SHARE would add an unavailable
    -- UPDATE-policy requirement and incorrectly hide a legitimate anchor.
    IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SUBJECT_MISMATCH' USING ERRCODE='23514'; END IF;
    -- Lock the full live selection in the existing A5001 order. A list of
    -- genuine individual targets is insufficient if it omits a selected peer.
    SELECT count(*) FILTER (WHERE t.selected), bool_and(t.selection_revision=NEW.selection_revision)
      INTO selected_target_count, selection_is_coherent
    FROM (
      SELECT t.selected,t.selection_revision FROM public.digital_use_target_items t
      WHERE t.case_id=NEW.case_id AND t.family_id=NEW.family_id
        AND t.scene_package_version=NEW.scene_package_version AND t.superseded_at IS NULL
      ORDER BY t.target_code FOR SHARE
    ) t;
    IF selection_is_coherent IS NOT TRUE OR selected_target_count<>jsonb_array_length(NEW.selected_targets) THEN
      RAISE EXCEPTION 'REVIEW_SUBJECT_MISMATCH' USING ERRCODE='23514';
    END IF;
    FOR item IN SELECT value FROM jsonb_array_elements(NEW.selected_targets) ORDER BY value->>'targetCode',value->>'targetId' LOOP
      IF jsonb_typeof(item)<>'object' OR NOT item ?& ARRAY['targetId','targetCode','targetRevision']
        OR item-ARRAY['targetId','targetCode','targetRevision']<>'{}'::jsonb
        OR jsonb_typeof(item->'targetId')<>'string' OR (item->>'targetId')::uuid::text<>item->>'targetId'
        OR jsonb_typeof(item->'targetCode')<>'string' OR jsonb_typeof(item->'targetRevision')<>'number'
        OR item->>'targetRevision' !~ '^[1-9][0-9]*$' THEN
        RAISE EXCEPTION 'REVIEW_SUBJECT_MISMATCH' USING ERRCODE='23514';
      END IF;
      SELECT t.* INTO target FROM public.digital_use_target_items t WHERE t.id=(item->>'targetId')::uuid
        AND t.case_id=NEW.case_id AND t.family_id=NEW.family_id AND t.target_code=item->>'targetCode'
        AND t.revision=(item->>'targetRevision')::integer AND t.selection_revision=NEW.selection_revision
        AND t.scene_package_version=NEW.scene_package_version AND t.selected AND t.superseded_at IS NULL;
      IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SUBJECT_MISMATCH' USING ERRCODE='23514'; END IF;
      targets := targets || jsonb_build_array(item);
    END LOOP;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(targets) t GROUP BY t->>'targetId' HAVING count(*)>1)
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(targets) t GROUP BY t->>'targetCode' HAVING count(*)>1) THEN
      RAISE EXCEPTION 'REVIEW_SUBJECT_MISMATCH' USING ERRCODE='23514';
    END IF;
    NEW.selected_targets := targets;
    binding := jsonb_build_object('scenePackageVersion',NEW.scene_package_version,'selfAssessmentArtifactId',anchor.id,
      'selfAssessmentRevision',NEW.self_assessment_revision,'targetSelectionNodeRevision',NEW.target_selection_node_revision,
      'selectionRevision',NEW.selection_revision,'selectedTargets',targets);
  ELSIF NEW.review_scope='PHONE_USE_CONTRACT' THEN
    SELECT c.* INTO anchor FROM public.digital_use_contract_versions c WHERE c.id=NEW.contract_id
      AND c.case_id=NEW.case_id AND c.family_id=NEW.family_id AND c.version=NEW.contract_version
      AND c.draft_revision=NEW.contract_revision FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SUBJECT_MISMATCH' USING ERRCODE='23514'; END IF;
    PERFORM 1 FROM public.scene_node_states s WHERE s.case_id=NEW.case_id AND s.family_id=NEW.family_id
      AND s.node_code='A1001' AND s.scene_package_version=NEW.scene_package_version FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SUBJECT_MISMATCH' USING ERRCODE='23514'; END IF;
    binding := jsonb_build_object('scenePackageVersion',NEW.scene_package_version,'contractId',NEW.contract_id,
      'contractVersion',NEW.contract_version,'contractRevision',NEW.contract_revision);
  ELSIF NEW.review_scope='CASE_OVERALL' THEN
    IF NEW.plan_version_id IS NOT NULL THEN
      PERFORM 1 FROM public.plan_versions p WHERE p.id=NEW.plan_version_id AND p.case_id=NEW.case_id
        AND p.family_id=NEW.family_id AND p.version=NEW.plan_version AND p.content_hash=NEW.plan_content_hash FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SUBJECT_MISMATCH' USING ERRCODE='23514'; END IF;
      IF NEW.case_overall_open_snapshot IS NOT NULL THEN
        PERFORM 1 FROM public.plan_versions p JOIN public.goals g ON g.goal_id=p.goal_id AND g.version=p.goal_version
          AND g.case_id=p.case_id AND g.family_id=p.family_id
          JOIN public.problem_formulations f ON f.id=p.problem_formulation_id AND f.version=p.problem_formulation_version
          AND f.case_id=p.case_id AND f.family_id=p.family_id
          WHERE p.id=NEW.plan_version_id AND p.owner_person_id=NEW.reviewer_source
            AND p.plan_format='ACTION_PLAN' AND g.saved_by_person_id=NEW.reviewer_source AND g.confirmed_by_person_id=NEW.reviewer_source
            AND (NEW.case_overall_open_snapshot->'goal'->'goal'->>'id'=g.goal_id::text) IS TRUE
            AND (NEW.case_overall_open_snapshot->'goal'->'goal'->'version'=to_jsonb(g.version)) IS TRUE
            AND (NEW.case_overall_open_snapshot->'formulationSnapshot'->>'id'=f.id::text) IS TRUE
            AND (NEW.case_overall_open_snapshot->'formulationSnapshot'->'version'=to_jsonb(f.version)) IS TRUE;
        IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SUBJECT_MISMATCH' USING ERRCODE='23514'; END IF;
      END IF;
    END IF;
    binding := jsonb_build_object('planVersionId',NEW.plan_version_id,'planVersion',NEW.plan_version,'planContentHash',NEW.plan_content_hash);
  ELSE RAISE EXCEPTION 'REVIEW_SUBJECT_MISMATCH' USING ERRCODE='23514'; END IF;
  binding := binding || jsonb_build_object('familyId',NEW.family_id,'caseId',NEW.case_id,'review_scope',NEW.review_scope);
  fingerprint := encode(sha256(convert_to(binding::text,'UTF8')),'hex');
  IF NEW.subject_identity IS NOT NULL AND NEW.subject_identity<>fingerprint THEN
    RAISE EXCEPTION 'REVIEW_SUBJECT_MISMATCH' USING ERRCODE='23514';
  END IF;
  NEW.subject_identity := fingerprint;
  -- Preserve owner-provided historical terms/lineage, but bind all typed identities.
  IF NEW.subject_snapshot IS NULL THEN NEW.subject_snapshot := binding; END IF;
  IF jsonb_typeof(NEW.subject_snapshot)<>'object' OR NOT NEW.subject_snapshot @> binding THEN
    RAISE EXCEPTION 'REVIEW_SUBJECT_MISMATCH' USING ERRCODE='23514';
  END IF;
  IF previous.id IS NOT NULL AND (previous.family_id<>NEW.family_id OR previous.case_id<>NEW.case_id
    OR previous.review_scope<>NEW.review_scope OR previous.subject_identity<>fingerprint) THEN
    RAISE EXCEPTION 'REVIEW_IDENTITY_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION app.bind_review_subject() FROM PUBLIC,xiaoshuyin_app;
CREATE TRIGGER reviews_subject_binding BEFORE INSERT ON public.reviews FOR EACH ROW EXECUTE FUNCTION app.bind_review_subject();

CREATE FUNCTION app.guard_review_history() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $function$ BEGIN RAISE EXCEPTION 'REVIEW_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END $function$;
REVOKE ALL ON FUNCTION app.guard_review_history() FROM PUBLIC,xiaoshuyin_app;
CREATE TRIGGER reviews_history_immutable BEFORE UPDATE OR DELETE ON public.reviews FOR EACH ROW EXECUTE FUNCTION app.guard_review_history();

CREATE TABLE app.caregiver_case_review_proofs (
  transaction_id xid8 NOT NULL,
  nonce uuid PRIMARY KEY DEFAULT uuidv7(),
  account_id uuid NOT NULL,
  person_id uuid NOT NULL,
  session_epoch integer NOT NULL,
  session_expires_at timestamptz NOT NULL,
  family_id uuid NOT NULL,
  case_id uuid NOT NULL,
  old_version integer NOT NULL,
  old_phase text NOT NULL CHECK (old_phase='EXECUTION'),
  new_phase text NOT NULL CHECK (new_phase='REVIEW'),
  plan_version_id uuid NOT NULL,
  plan_version integer NOT NULL,
  plan_content_hash text NOT NULL,
  review_id uuid NOT NULL,
  review_version integer NOT NULL CHECK (review_version=1),
  snapshot_digest text NOT NULL,
  operation text NOT NULL CHECK (operation='CASE_OPEN_REVIEW'),
  request_hash text NOT NULL,
  idempotency_key_hash text NOT NULL,
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed boolean NOT NULL DEFAULT false,
  UNIQUE(transaction_id,case_id,review_id)
);
ALTER TABLE app.caregiver_case_review_proofs ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.caregiver_case_review_proofs FORCE ROW LEVEL SECURITY;
CREATE POLICY caregiver_case_review_proof_owner ON app.caregiver_case_review_proofs TO xiaoshuyin_migrator USING (true) WITH CHECK (true);
REVOKE ALL ON app.caregiver_case_review_proofs FROM PUBLIC,xiaoshuyin_app;

DO $vocab$
DECLARE target record; prior text;
BEGIN
  FOR target IN SELECT * FROM (VALUES
    ('idempotency_keys','idempotency_keys_command_type_check','command_type = ''CASE_OPEN_REVIEW'''),
    ('business_audit_events','business_audit_events_event_type_check','event_type = ''CAREGIVER_REVIEW_OPENED''')
  ) AS v(table_name,constraint_name,extension) LOOP
    SELECT pg_get_expr(c.conbin,c.conrelid) INTO STRICT prior FROM pg_constraint c
      WHERE c.conrelid=format('public.%I',target.table_name)::regclass AND c.conname=target.constraint_name;
    EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I',target.table_name,target.constraint_name);
    EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I CHECK ((%s) OR (%s))',target.table_name,target.constraint_name,prior,target.extension);
  END LOOP;
END $vocab$;

CREATE FUNCTION app.verify_caregiver_case_review_envelope(p_key_id text,p_payload text,p_mac bytea,p_operation text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  protocol text;
  root_key bytea; scoped_key bytea; expected_mac bytea; crypto_schema name;
  key_cutoff timestamptz; difference integer := 0; envelope jsonb; request jsonb;
  field text; issued timestamptz; deadline timestamptz; session_deadline timestamptz;
  fields constant text[] := ARRAY['protocol','operation','transactionId','accountId','personId','familyId','caseId',
    'purpose','sessionEpoch','sessionExpiresAt','expectedCaseVersion','planVersionId','requestCanonical','requestHash',
    'idempotencyKeyHash','issuedAt','expiresAt','resultId','snapshot'];
BEGIN
  IF p_operation NOT IN ('CASE_OPEN_REVIEW','CASE_READ') OR session_user<>'xiaoshuyin_app'
    OR p_key_id IS NULL OR p_key_id !~ '^[a-zA-Z0-9_-]{1,64}$' OR p_payload IS NULL
    OR octet_length(convert_to(p_payload,'UTF8'))>1048576 OR octet_length(p_mac) IS DISTINCT FROM 32 THEN
    RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_REQUIRED' USING ERRCODE='42501';
  END IF;
  protocol := CASE WHEN p_operation='CASE_OPEN_REVIEW' THEN 'xiaoshuyin.phase4.caregiver-case-review.commit.v1'
    ELSE 'xiaoshuyin.phase4.caregiver-case-review.read.v1' END;
  SELECT k.secret,k.accept_until INTO root_key,key_cutoff FROM app.caregiver_draft_commit_keys k WHERE k.key_id=p_key_id FOR SHARE;
  SELECT n.nspname INTO crypto_schema FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
    WHERE e.extname='pgcrypto' AND NOT has_schema_privilege(session_user,n.oid,'CREATE');
  IF root_key IS NULL OR key_cutoff<=clock_timestamp() OR crypto_schema IS NULL THEN
    RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_REQUIRED' USING ERRCODE='42501';
  END IF;
  EXECUTE format('SELECT %I.hmac($1,$2,$3)',crypto_schema) INTO scoped_key
    USING convert_to(protocol||':signing-key','UTF8'),root_key,'sha256'::text;
  EXECUTE format('SELECT %I.hmac($1,$2,$3)',crypto_schema) INTO expected_mac
    USING convert_to(protocol||':'||p_key_id||':'||p_payload,'UTF8'),scoped_key,'sha256'::text;
  FOR i IN 0..31 LOOP difference := difference | (get_byte(expected_mac,i) # get_byte(p_mac,i)); END LOOP;
  IF difference<>0 THEN RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501'; END IF;
  BEGIN
    IF (p_payload IS JSON OBJECT WITH UNIQUE KEYS) IS NOT TRUE THEN
      RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
    envelope := p_payload::jsonb;
    IF NOT envelope ?& fields OR envelope-fields<>'{}'::jsonb
      OR envelope->>'protocol' IS DISTINCT FROM protocol OR envelope->>'operation' IS DISTINCT FROM p_operation
      OR envelope->>'purpose' IS DISTINCT FROM 'FAMILY_MANAGEMENT'
      OR current_setting('transaction_isolation')<>'read committed'
      OR envelope->>'transactionId' IS DISTINCT FROM pg_current_xact_id()::text
      OR envelope->>'accountId' IS DISTINCT FROM public.app_account_id()::text
      OR envelope->>'personId' IS DISTINCT FROM public.app_person_id()::text
      OR envelope->>'familyId' IS DISTINCT FROM public.app_family_id()::text
      OR public.app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT' THEN
      RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
    FOREACH field IN ARRAY fields LOOP
      IF field IN ('sessionEpoch','expectedCaseVersion','snapshot') THEN CONTINUE; END IF;
      IF jsonb_typeof(envelope->field) IS DISTINCT FROM 'string' THEN
        RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
      END IF;
    END LOOP;
    FOREACH field IN ARRAY ARRAY['accountId','personId','familyId','caseId','planVersionId','resultId'] LOOP
      IF (envelope->>field)::uuid::text IS DISTINCT FROM envelope->>field THEN
        RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
      END IF;
    END LOOP;
    IF uuid_extract_version((envelope->>'resultId')::uuid) IS DISTINCT FROM 7 THEN
      RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
    FOREACH field IN ARRAY ARRAY['sessionEpoch','expectedCaseVersion'] LOOP
      IF jsonb_typeof(envelope->field) IS DISTINCT FROM 'number' OR envelope->>field !~ '^(0|[1-9][0-9]*)$'
        OR (envelope->>field)::integer<(CASE WHEN field='sessionEpoch' THEN 0 ELSE 1 END) THEN
        RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
      END IF;
    END LOOP;
    FOREACH field IN ARRAY ARRAY['requestHash','idempotencyKeyHash'] LOOP
      IF envelope->>field !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501'; END IF;
    END LOOP;
    FOREACH field IN ARRAY ARRAY['issuedAt','expiresAt','sessionExpiresAt'] LOOP
      IF envelope->>field !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z$'
        OR NOT isfinite((envelope->>field)::timestamptz) THEN
        RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
      END IF;
    END LOOP;
    issued := (envelope->>'issuedAt')::timestamptz; deadline := (envelope->>'expiresAt')::timestamptz;
    session_deadline := (envelope->>'sessionExpiresAt')::timestamptz;
    IF (issued<=clock_timestamp() AND deadline>issued AND deadline-issued<=interval '30 seconds'
      AND deadline<=session_deadline AND (key_cutoff IS NULL OR deadline<=key_cutoff)) IS NOT TRUE
      OR ((envelope->>'requestCanonical') IS JSON OBJECT WITH UNIQUE KEYS) IS NOT TRUE
      OR encode(sha256(convert_to(envelope->>'requestCanonical','UTF8')),'hex')<>envelope->>'requestHash' THEN
      RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
    request := (envelope->>'requestCanonical')::jsonb;
    IF p_operation='CASE_OPEN_REVIEW' THEN
      IF request IS DISTINCT FROM jsonb_build_object('familyId',envelope->'familyId','caseId',envelope->'caseId',
        'expectedCaseVersion',envelope->'expectedCaseVersion','command',jsonb_build_object('action','CASE_OPEN_REVIEW',
        'body',jsonb_build_object('operation','OPEN','planVersionId',envelope->'planVersionId')))
        OR jsonb_typeof(envelope->'snapshot') IS DISTINCT FROM 'string'
        OR envelope->>'snapshot' !~ '^[a-f0-9]{64}$' THEN
        RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
      END IF;
    ELSIF request IS DISTINCT FROM jsonb_build_object('familyId',envelope->'familyId','caseId',envelope->'caseId',
      'operation','READ','planVersionId',envelope->'planVersionId') OR envelope->'snapshot' IS DISTINCT FROM 'null'::jsonb THEN
      RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
  EXCEPTION WHEN data_exception THEN RAISE EXCEPTION 'REVIEW_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501'; END;
  PERFORM 1 FROM public.accounts a JOIN public.persons p ON p.account_id=a.id
    WHERE a.id=public.app_account_id() AND p.id=public.app_person_id() AND a.status='ACTIVE'
      AND a.session_epoch=(envelope->>'sessionEpoch')::integer FOR SHARE OF a,p;
  IF NOT FOUND OR session_deadline<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_SESSION_EXPIRED' USING ERRCODE='P4R01'; END IF;
  PERFORM 1 FROM public.families f JOIN public.family_members m ON m.family_id=f.id
    JOIN public.person_compliance_profiles cp ON cp.person_id=m.person_id
    WHERE f.id=public.app_family_id() AND f.created_by_person_id=public.app_person_id() AND m.person_id=public.app_person_id()
      AND cp.age_band='ADULT' AND NOT cp.minor_mode AND nullif(btrim(cp.verified_source::text),'') IS NOT NULL FOR SHARE OF f,m,cp;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  PERFORM 1 FROM public.cases c WHERE c.id=(envelope->>'caseId')::uuid AND c.family_id=public.app_family_id() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  IF deadline<=clock_timestamp() OR key_cutoff<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_ENVELOPE_EXPIRED' USING ERRCODE='P4R02'; END IF;
  RETURN envelope;
END $function$;
REVOKE ALL ON FUNCTION app.verify_caregiver_case_review_envelope(text,text,bytea,text) FROM PUBLIC,xiaoshuyin_app;

-- No GUC, migrator identity or signed PASS can open a Case transition.
-- The verifier's exact persisted Review and private physical-xact proof are
-- jointly consumed; the canonical Case row remains the sole phase truth.
CREATE FUNCTION app.guard_case_review_edge() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE proof record;
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.phase='REVIEW' THEN RAISE EXCEPTION 'REVIEW_REQUIRES_EXECUTION' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.phase='REVIEW' AND NEW.phase IN ('EXECUTION','PLANNING','ASSESSMENT') THEN
    RAISE EXCEPTION 'REVIEW_COMPLETE_NOT_ADMITTED' USING ERRCODE='23514';
  END IF;
  IF NEW.phase<>'REVIEW' OR OLD.phase='REVIEW' THEN RETURN NEW; END IF;
  IF OLD.phase<>'EXECUTION' THEN RAISE EXCEPTION 'REVIEW_REQUIRES_EXECUTION' USING ERRCODE='23514'; END IF;
  SELECT p.* INTO proof FROM app.caregiver_case_review_proofs p JOIN public.reviews r
    ON r.review_id=p.review_id AND r.version=p.review_version AND r.case_id=p.case_id AND r.family_id=p.family_id
    AND r.review_scope='CASE_OVERALL' AND r.plan_version_id=p.plan_version_id AND r.plan_version=p.plan_version
    AND r.plan_content_hash=p.plan_content_hash AND r.case_overall_open_snapshot IS NOT NULL
    AND encode(sha256(convert_to(r.case_overall_open_snapshot::text,'UTF8')),'hex')=p.snapshot_digest
    WHERE p.transaction_id=pg_current_xact_id() AND p.case_id=OLD.id AND p.family_id=OLD.family_id
      AND p.old_version=OLD.version AND p.old_phase=OLD.phase::text AND p.new_phase=NEW.phase::text AND NOT p.consumed
      AND p.operation='CASE_OPEN_REVIEW' AND p.account_id=public.app_account_id() AND p.person_id=public.app_person_id()
      AND p.expires_at>clock_timestamp() AND p.session_expires_at>clock_timestamp()
    FOR UPDATE OF p;
  IF NOT FOUND OR OLD.status<>'OPEN' OR NOT OLD.is_primary OR NEW.version<>OLD.version+1
    OR to_jsonb(OLD)-ARRAY['phase','version','updated_at'] IS DISTINCT FROM to_jsonb(NEW)-ARRAY['phase','version','updated_at'] THEN
    RAISE EXCEPTION 'REVIEW_VERIFIED_OPEN_PROOF_REQUIRED' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM public.accounts a JOIN public.persons p ON p.account_id=a.id WHERE a.id=proof.account_id
    AND p.id=proof.person_id AND a.status='ACTIVE' AND a.session_epoch=proof.session_epoch FOR SHARE OF a,p;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SESSION_EXPIRED' USING ERRCODE='P4R01'; END IF;
  UPDATE app.caregiver_case_review_proofs SET consumed=true WHERE nonce=proof.nonce AND NOT consumed;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_VERIFIED_OPEN_PROOF_REQUIRED' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $function$;
REVOKE ALL ON FUNCTION app.guard_case_review_edge() FROM PUBLIC,xiaoshuyin_app;
CREATE TRIGGER cases_review_edge_guard BEFORE INSERT OR UPDATE OF phase ON public.cases FOR EACH ROW EXECUTE FUNCTION app.guard_case_review_edge();

CREATE FUNCTION app.transition_case_for_review(p_case_id uuid,p_family_id uuid,p_old_version integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
  UPDATE public.cases SET phase='REVIEW',version=version+1,updated_at=clock_timestamp()
    WHERE id=p_case_id AND family_id=p_family_id AND phase='EXECUTION' AND status='OPEN' AND is_primary AND version=p_old_version;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_BASIS_CHANGED' USING ERRCODE='P4R02'; END IF;
END $function$;
REVOKE ALL ON FUNCTION app.transition_case_for_review(uuid,uuid,integer) FROM PUBLIC,xiaoshuyin_app;

CREATE FUNCTION app.caregiver_review_source_index(p_case_id uuid,p_plan_id uuid,p_refs jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE ref jsonb; row_data jsonb; result jsonb := '[]'; person uuid := public.app_person_id(); family uuid := public.app_family_id();
  subject uuid; entry jsonb; processed_person uuid;
BEGIN
  IF jsonb_typeof(p_refs) IS DISTINCT FROM 'array' OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_refs) r GROUP BY r HAVING count(*)>1
  ) THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  FOR ref IN SELECT value FROM jsonb_array_elements(p_refs) ORDER BY value->>'type',value->>'id' LOOP
    IF jsonb_typeof(ref) IS DISTINCT FROM 'object' OR NOT ref ?& ARRAY['type','id'] OR ref-ARRAY['type','id']<>'{}'::jsonb
      OR jsonb_typeof(ref->'id') IS DISTINCT FROM 'string' OR (ref->>'id')::uuid::text<>ref->>'id' THEN
      RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04';
    END IF;
    IF ref->>'type'='DIALOGUE_MESSAGE' THEN
      SELECT to_jsonb(m) INTO row_data FROM public.dialogue_messages m WHERE m.id=(ref->>'id')::uuid
        AND m.case_id=p_case_id AND m.family_id=family AND m.source_person_id=person AND m.actor_account_id=public.app_account_id();
    ELSIF ref->>'type'='CHECKIN' THEN
      SELECT to_jsonb(c) INTO row_data FROM public.checkins c WHERE c.id=(ref->>'id')::uuid
        AND c.case_id=p_case_id AND c.family_id=family AND c.plan_version_id=p_plan_id AND c.submitted_by_person_id=person FOR SHARE;
    ELSIF ref->>'type'='ASSERTION' THEN
      SELECT to_jsonb(a) INTO row_data FROM public.assertions a WHERE a.id=(ref->>'id')::uuid
        AND a.case_id=p_case_id AND a.family_id=family AND a.source_person_id=person FOR SHARE;
    ELSIF ref->>'type'='OBSERVATION' THEN
      SELECT to_jsonb(o) INTO row_data FROM public.observations o WHERE o.id=(ref->>'id')::uuid
        AND o.case_id=p_case_id AND o.family_id=family AND o.source_person_id=person FOR SHARE;
    ELSE RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
    IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
    IF ref->>'type' IN ('ASSERTION','OBSERVATION') THEN
      subject := (row_data->>'subject_person_id')::uuid;
      -- Match the Evidence owner's source-message/audit-origin boundary.
      IF row_data->>'source_message_id' IS NOT NULL THEN
        PERFORM 1 FROM public.dialogue_messages m WHERE m.id=(row_data->>'source_message_id')::uuid
          AND m.case_id=p_case_id AND m.family_id=family AND m.source_person_id=person
          AND m.actor_account_id=public.app_account_id();
        IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
      ELSIF row_data->>'source_kind'<>'SELF_STATEMENT' THEN
        PERFORM 1 FROM public.business_audit_events a WHERE a.family_id=family
          AND a.actor_account_id=public.app_account_id() AND a.event_type=(ref->>'type')||'_RECORDED'
          AND a.resource_type=ref->>'type' AND a.resource_id=(ref->>'id')::uuid;
        IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
      END IF;
      FOR processed_person IN SELECT DISTINCT id FROM unnest(ARRAY[person,subject]) id WHERE id IS NOT NULL ORDER BY id LOOP
        PERFORM 1 FROM public.person_compliance_profiles cp JOIN public.family_members m ON m.person_id=cp.person_id
          WHERE cp.person_id=processed_person AND cp.age_band IN ('ADULT','MINOR_14_17')
            AND cp.verified_source IN ('GUARDIAN_RELAY','GUARDIAN_OBSERVATION','SELF_STATEMENT','OTHER_MEMBER_RELAY')
            AND m.family_id=family FOR SHARE OF cp,m;
        IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
      END LOOP;
    END IF;
    entry := jsonb_build_object('ref',ref,'sourcePersonId',coalesce(row_data->'source_person_id',row_data->'submitted_by_person_id'),
      'subjectPersonId',row_data->'subject_person_id','sourceKind',row_data->'source_kind',
      'occurredTimeState',row_data->'occurred_time_state','occurredAt',NULL,
      'recordedAt',to_char(coalesce((row_data->>'recorded_at')::timestamptz,(row_data->>'submitted_at')::timestamptz)
        AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'validFrom',NULL,'validUntil',NULL,'confirmationStatus',row_data->'confirmation_status',
      'conflictGroupId',row_data->'conflict_group_id','assertionKind',CASE WHEN ref->>'type'='ASSERTION' THEN row_data->'kind' END,
      'observationValueState',CASE WHEN ref->>'type'='OBSERVATION' THEN row_data->'value_state' END);
    IF ref->>'type' IN ('ASSERTION','OBSERVATION') THEN
      entry := entry || jsonb_build_object(
        'occurredAt',to_char((row_data->>'occurred_at')::timestamptz AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'validFrom',to_char((row_data->>'valid_from')::timestamptz AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'validUntil',to_char((row_data->>'valid_until')::timestamptz AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
    END IF;
    result := result || jsonb_build_array(entry);
  END LOOP;
  RETURN result;
END $function$;
REVOKE ALL ON FUNCTION app.caregiver_review_source_index(uuid,uuid,jsonb) FROM PUBLIC,xiaoshuyin_app;

CREATE FUNCTION app.commit_caregiver_case_review(p_key_id text,p_payload text,p_mac bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  envelope jsonb; snapshot jsonb; plan record; goal record; formulation record; validation record; kase record;
  execution jsonb; source_refs jsonb; source_index jsonb; basis_snapshot jsonb;
  form_snapshot jsonb; plan_snapshot jsonb; goal_snapshot jsonb;
  schedules uuid[]; review_uuid uuid; issued timestamptz; trigger_kind text := 'MANUAL'; uncertain jsonb;
BEGIN
  envelope := app.verify_caregiver_case_review_envelope(p_key_id,p_payload,p_mac,'CASE_OPEN_REVIEW');
  review_uuid := (envelope->>'resultId')::uuid;
  issued := (envelope->>'issuedAt')::timestamptz;
  SELECT c.* INTO STRICT kase FROM public.cases c WHERE c.id=(envelope->>'caseId')::uuid AND c.family_id=public.app_family_id() FOR UPDATE;
  IF kase.status='SAFETY_HOLD' THEN RAISE EXCEPTION 'REVIEW_SAFETY_HOLD' USING ERRCODE='P4R05'; END IF;
  IF kase.status<>'OPEN' OR NOT kase.is_primary OR kase.phase NOT IN ('EXECUTION','REVIEW') THEN
    RAISE EXCEPTION 'REVIEW_CASE_NOT_CURRENT' USING ERRCODE='P4R06';
  END IF;
  IF kase.phase='REVIEW' OR EXISTS (SELECT 1 FROM public.reviews r WHERE r.case_id=kase.id AND r.review_scope='CASE_OVERALL' AND r.completed_at IS NULL) THEN
    RAISE EXCEPTION 'REVIEW_ALREADY_OPEN' USING ERRCODE='P4R03';
  END IF;
  IF kase.version<>(envelope->>'expectedCaseVersion')::integer THEN RAISE EXCEPTION 'REVIEW_STALE_CASE_VERSION' USING ERRCODE='P4R07'; END IF;
  SELECT p.* INTO plan FROM public.plan_versions p WHERE p.id=(envelope->>'planVersionId')::uuid
    AND p.case_id=kase.id AND p.family_id=kase.family_id AND p.owner_person_id=public.app_person_id() FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  SELECT f.* INTO formulation FROM public.problem_formulations f WHERE f.id=plan.problem_formulation_id
    AND f.version=plan.problem_formulation_version AND f.case_id=kase.id AND f.family_id=kase.family_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_BASIS_CHANGED' USING ERRCODE='P4R02'; END IF;
  SELECT g.* INTO goal FROM public.goals g WHERE g.goal_id=plan.goal_id AND g.version=plan.goal_version
    AND g.case_id=kase.id AND g.family_id=kase.family_id AND g.problem_formulation_id=formulation.id
    AND g.problem_formulation_version=formulation.version AND g.saved_by_person_id=public.app_person_id()
    AND g.confirmed_by_person_id=public.app_person_id() AND g.confirmation_state='CONFIRMED' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  SELECT v.* INTO validation FROM app.caregiver_plan_version_validation v WHERE v.plan_version_id=plan.id
    AND v.case_id=kase.id AND v.family_id=kase.family_id AND v.owner_person_id=public.app_person_id() FOR SHARE;
  IF NOT FOUND OR plan.plan_format<>'ACTION_PLAN' OR plan.status NOT IN ('ACTIVE','PAUSED')
    OR validation.parent_confirmation->>'actorPersonId' IS DISTINCT FROM public.app_person_id()::text
    OR validation.validation_result->>'answer' IS DISTINCT FROM 'CAN_EXECUTE'
    OR validation.validation_result->>'outcome' IS DISTINCT FROM 'READY_TO_CONFIRM'
    OR validation.validation_result->>'contentHash' IS DISTINCT FROM plan.content_hash
    OR validation.validation_result->'version' IS DISTINCT FROM to_jsonb(plan.version)
    OR jsonb_array_length(plan.tasks)=0 OR EXISTS (SELECT 1 FROM jsonb_array_elements(plan.tasks) t
      WHERE t->>'ownerPersonId' IS DISTINCT FROM public.app_person_id()::text OR t->'requiredCollaboratorPersonIds'<>'[]'::jsonb)
    OR (SELECT count(*) FROM public.tasks t WHERE t.plan_version_id=plan.id AND t.case_id=kase.id AND t.family_id=kase.family_id)<>jsonb_array_length(plan.tasks) THEN
    RAISE EXCEPTION 'REVIEW_BASIS_CHANGED' USING ERRCODE='P4R02';
  END IF;
  PERFORM 1 FROM public.tasks t WHERE t.plan_version_id=plan.id AND t.case_id=kase.id AND t.family_id=kase.family_id ORDER BY t.position,t.id FOR SHARE;
  SELECT collection INTO execution FROM app.read_caregiver_execution(kase.id,plan.id);
  IF execution IS NULL THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  form_snapshot := jsonb_build_object('id',formulation.id,'caseId',kase.id,'version',formulation.version,'status',formulation.status,
    'reviewState',formulation.review_state,'primaryProblem',formulation.primary_problem,'keyFactors',formulation.key_factors,
    'evidenceRefs',formulation.evidence_refs,'unknowns',formulation.unknowns,'conflicts',formulation.conflicts,'sceneFit',formulation.scene_fit,
    'alternativeExplanations',formulation.alternative_explanations,'reassessmentConditions',formulation.reassessment_conditions,
    'exitConditions',formulation.exit_conditions,'userResponse',formulation.user_response,'confirmedBy',formulation.confirmed_by_person_id,
    'confirmedAt',to_char(formulation.confirmed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'dependencyRefs',formulation.dependency_refs,'supersedesVersion',formulation.supersedes_version,
    'createdAt',to_char(formulation.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'updatedAt',to_char(formulation.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  goal_snapshot := jsonb_build_object('goal',jsonb_build_object('id',goal.goal_id,'version',goal.version),
    'formulation',jsonb_build_object('id',formulation.id,'version',formulation.version),'baselineRefs',goal.baseline_refs,
    'targetDescription',goal.target_description,'observationMethod',goal.observation_method,'observationWindow',goal.observation_window,
    'protectiveConditions',goal.protective_conditions,'reviewPoint',goal.review_point,'reviewState',goal.review_state);
  plan_snapshot := jsonb_build_object('id',plan.id,'version',plan.version,'contentHash',plan.content_hash,'caseId',kase.id,
    'ownerPersonId',plan.owner_person_id,'planFormat',plan.plan_format,'rationale',plan.rationale,'tasks',plan.tasks,
    'reviewAt',to_char(plan.review_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'reviewConditions',plan.review_conditions,'adjustConditions',plan.adjust_conditions,'pauseConditions',plan.pause_conditions,
    'safetyConditions',plan.safety_conditions,'interventionInstanceId',plan.intervention_instance_id,
    'confirmation',validation.parent_confirmation);
  SELECT plan_snapshot || jsonb_build_object('interventionRationale',i.rationale,'release',jsonb_build_object(
    'definitionId',i.intervention_definition_id,'definitionVersion',i.intervention_definition_version,'contentHash',i.intervention_definition_hash))
    INTO plan_snapshot FROM public.intervention_instances i JOIN public.plan_version_interventions l
      ON l.intervention_instance_id=i.id AND l.plan_version_id=plan.id AND l.position=1
    WHERE i.id=plan.intervention_instance_id AND i.family_id=kase.family_id AND i.case_id=kase.id
      AND i.owner_person_id=public.app_person_id() AND i.scene_id='DIGITAL_USE' AND i.stream_code='FAMILY_ALLIANCE'
      AND NOT EXISTS (SELECT 1 FROM public.plan_version_interventions extra WHERE extra.plan_version_id=plan.id AND extra.position<>1) FOR SHARE OF i,l;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_BASIS_CHANGED' USING ERRCODE='P4R02'; END IF;
  -- Derive the complete referenced source set, including every stored report
  -- and all conflict-group members. Missing peers may never become redaction.
  WITH explicit_conflict_refs AS (
    SELECT r.value AS ref FROM jsonb_array_elements(formulation.conflicts) c
    CROSS JOIN LATERAL jsonb_array_elements(coalesce(c->'evidenceRefs','[]')) r
    WHERE NOT c ? 'conflictGroupId'
  ), conflict_group_ids AS (
    SELECT (c->>'conflictGroupId')::uuid AS id
    FROM jsonb_array_elements(formulation.conflicts) c WHERE c ? 'conflictGroupId'
    UNION
    SELECT a.conflict_group_id FROM public.assertions a JOIN explicit_conflict_refs r
      ON r.ref->>'type'='ASSERTION' AND a.id=(r.ref->>'id')::uuid
    WHERE a.case_id=kase.id AND a.family_id=kase.family_id
    UNION
    SELECT o.conflict_group_id FROM public.observations o JOIN explicit_conflict_refs r
      ON r.ref->>'type'='OBSERVATION' AND o.id=(r.ref->>'id')::uuid
    WHERE o.case_id=kase.id AND o.family_id=kase.family_id
  )
  SELECT coalesce(jsonb_agg(ref ORDER BY ref->>'type',ref->>'id'),'[]') INTO source_refs FROM (
    SELECT DISTINCT ref FROM (
      SELECT value AS ref FROM jsonb_array_elements(goal.baseline_refs)
      UNION ALL SELECT value FROM jsonb_array_elements(formulation.evidence_refs)
      UNION ALL SELECT value FROM jsonb_array_elements(formulation.primary_problem->'evidenceRefs')
      UNION ALL SELECT r.value FROM jsonb_array_elements(formulation.key_factors) k CROSS JOIN LATERAL jsonb_array_elements(k->'evidenceRefs') r
      UNION ALL SELECT r.value FROM jsonb_array_elements(formulation.unknowns) k CROSS JOIN LATERAL jsonb_array_elements(k->'evidenceRefs') r
      UNION ALL SELECT r.value FROM jsonb_array_elements(formulation.conflicts) k CROSS JOIN LATERAL jsonb_array_elements(coalesce(k->'evidenceRefs','[]')) r
      UNION ALL SELECT d->'evidence' FROM jsonb_array_elements(formulation.dependency_refs||goal.dependency_refs) d WHERE d->>'type'='EVIDENCE'
      UNION ALL SELECT jsonb_build_object('type','ASSERTION','id',a.id) FROM public.assertions a
        WHERE a.case_id=kase.id AND a.family_id=kase.family_id AND a.conflict_group_id IN (SELECT id FROM conflict_group_ids)
      UNION ALL SELECT jsonb_build_object('type','OBSERVATION','id',o.id) FROM public.observations o
        WHERE o.case_id=kase.id AND o.family_id=kase.family_id AND o.conflict_group_id IN (SELECT id FROM conflict_group_ids)
      UNION ALL SELECT jsonb_build_object('type','CHECKIN','id',c.id) FROM public.checkins c WHERE c.plan_version_id=plan.id AND c.case_id=kase.id AND c.family_id=kase.family_id
      UNION ALL SELECT r.value FROM public.checkins c CROSS JOIN LATERAL jsonb_array_elements(c.source_refs) r
        WHERE c.plan_version_id=plan.id AND c.case_id=kase.id AND c.family_id=kase.family_id
    ) all_refs
  ) distinct_refs;
  source_index := app.caregiver_review_source_index(kase.id,plan.id,source_refs);
  basis_snapshot := jsonb_build_object('formulationSnapshot',form_snapshot,'goal',goal_snapshot,
    'goalParentActions',goal.parent_actions,'planSnapshot',plan_snapshot,
    'executionSnapshot',execution,'sourceIndex',source_index);
  IF encode(sha256(convert_to(basis_snapshot::text,'UTF8')),'hex') IS DISTINCT FROM envelope->>'snapshot' THEN
    RAISE EXCEPTION 'REVIEW_BASIS_CHANGED' USING ERRCODE='P4R02';
  END IF;
  SELECT array_agg(s.id ORDER BY s.schedule_revision,s.id) INTO schedules FROM (
    SELECT s.id,s.schedule_revision FROM public.case_followup_schedules s WHERE s.plan_version_id=plan.id
      AND s.case_id=kase.id AND s.family_id=kase.family_id AND s.owner_person_id=public.app_person_id() AND s.status='SCHEDULED'
      ORDER BY s.schedule_revision,s.id FOR UPDATE
  ) s;
  IF EXISTS (SELECT 1 FROM public.case_followup_schedules s WHERE s.id=ANY(schedules) AND s.due_at<=clock_timestamp()) THEN trigger_kind := 'DUE'; END IF;
  uncertain := '["NOT_ASSESSED"]'::jsonb || coalesce((SELECT jsonb_agg(u->>'topic') FROM jsonb_array_elements(formulation.unknowns) u),'[]');
  IF schedules IS NULL THEN uncertain := uncertain || '["REVIEW_SCHEDULE_MISSING"]'::jsonb; END IF;
  snapshot := jsonb_build_object('id',review_uuid,'version',1,'caseId',kase.id,'caseVersion',kase.version+1,
    'planVersionId',plan.id,'review_scope','CASE_OVERALL','goal',goal_snapshot,'goalParentActions',goal.parent_actions,
    'formulationSnapshot',form_snapshot,'planSnapshot',plan_snapshot,'executionSnapshot',execution,'sourceIndex',source_index,
    'checkinRefs',coalesce((SELECT jsonb_agg(jsonb_build_object('type','CHECKIN','id',c->>'id')) FROM jsonb_array_elements(execution->'checkins') c),'[]'),
    'executionState',coalesce(execution->'checkins'->-1->>'executionState','UNKNOWN'),
    'benefits','[]'::jsonb,'adverseObservations','[]'::jsonb,'protectiveConditionObservations','[]'::jsonb,
    'uncertainty',uncertain,'nextAction',NULL,'completionBasis',NULL,'reviewerSource',public.app_person_id(),
    'openedAt',to_char(issued AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'trigger',trigger_kind,'assessmentStatus','NOT_ASSESSED');
  PERFORM 1 FROM pgboss.job j JOIN public.case_followup_schedules s ON s.id=ANY(schedules)
    AND j.name='caregiver-followup' AND j.singleton_key=s.id::text||':'||s.schedule_revision::text
    AND j.data=jsonb_build_object('scheduleId',s.id,'scheduleRevision',s.schedule_revision) ORDER BY s.id,j.id FOR UPDATE OF j;
  INSERT INTO public.reviews(review_id,version,family_id,case_id,review_scope,plan_version_id,plan_version,plan_content_hash,
    baseline_refs,checkin_refs,uncertainty,reviewer_source,opened_at,case_overall_open_snapshot)
    VALUES(review_uuid,1,kase.family_id,kase.id,'CASE_OVERALL',plan.id,plan.version,plan.content_hash,
      goal.baseline_refs,snapshot->'checkinRefs',uncertain,public.app_person_id(),issued,snapshot);
  INSERT INTO app.caregiver_case_review_proofs(transaction_id,account_id,person_id,session_epoch,session_expires_at,
    family_id,case_id,old_version,old_phase,new_phase,plan_version_id,plan_version,plan_content_hash,review_id,review_version,
    snapshot_digest,operation,request_hash,idempotency_key_hash,issued_at,expires_at)
    VALUES(pg_current_xact_id(),public.app_account_id(),public.app_person_id(),(envelope->>'sessionEpoch')::integer,
      (envelope->>'sessionExpiresAt')::timestamptz,kase.family_id,kase.id,kase.version,'EXECUTION','REVIEW',plan.id,plan.version,
      plan.content_hash,review_uuid,1,encode(sha256(convert_to(snapshot::text,'UTF8')),'hex'),'CASE_OPEN_REVIEW',
      envelope->>'requestHash',envelope->>'idempotencyKeyHash',issued,(envelope->>'expiresAt')::timestamptz);
  PERFORM app.transition_case_for_review(kase.id,kase.family_id,kase.version);
  UPDATE public.case_followup_schedules SET status='CANCELLED',cancelled_at=clock_timestamp() WHERE id=ANY(schedules) AND status='SCHEDULED';
  UPDATE pgboss.job j SET state='cancelled',completed_on=clock_timestamp() FROM public.case_followup_schedules s
    WHERE s.id=ANY(schedules) AND j.name='caregiver-followup' AND j.singleton_key=s.id::text||':'||s.schedule_revision::text
      AND j.data=jsonb_build_object('scheduleId',s.id,'scheduleRevision',s.schedule_revision) AND j.state IN ('created','retry','active');
  INSERT INTO public.business_audit_events(family_id,actor_account_id,event_type,resource_type,resource_id,metadata)
    VALUES(kase.family_id,public.app_account_id(),'CAREGIVER_REVIEW_OPENED','CASE',kase.id,
      jsonb_build_object('reviewId',review_uuid,'planVersionId',plan.id,'caseVersion',kase.version+1));
  IF (envelope->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_SESSION_EXPIRED' USING ERRCODE='P4R01'; END IF;
  IF (envelope->>'expiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_ENVELOPE_EXPIRED' USING ERRCODE='P4R02'; END IF;
  RETURN snapshot;
END $function$;
REVOKE ALL ON FUNCTION app.commit_caregiver_case_review(text,text,bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.commit_caregiver_case_review(text,text,bytea) TO xiaoshuyin_app;

CREATE FUNCTION app.read_caregiver_case_reviews(p_key_id text,p_payload text,p_mac bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE envelope jsonb; result jsonb;
BEGIN
  envelope := app.verify_caregiver_case_review_envelope(p_key_id,p_payload,p_mac,'CASE_READ');
  PERFORM 1 FROM public.plan_versions p WHERE p.id=(envelope->>'planVersionId')::uuid
    AND p.case_id=(envelope->>'caseId')::uuid AND p.family_id=public.app_family_id()
    AND p.owner_person_id=public.app_person_id() AND p.plan_format='ACTION_PLAN' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  SELECT jsonb_build_object('planVersionId',envelope->'planVersionId','items',coalesce(jsonb_agg(r.case_overall_open_snapshot
    ORDER BY r.opened_at,r.review_id,r.version),'[]')) INTO result FROM public.reviews r
    WHERE r.family_id=public.app_family_id() AND r.case_id=(envelope->>'caseId')::uuid
      AND r.plan_version_id=(envelope->>'planVersionId')::uuid AND r.review_scope='CASE_OVERALL'
      AND r.case_overall_open_snapshot IS NOT NULL AND r.reviewer_source=public.app_person_id();
  IF (envelope->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_SESSION_EXPIRED' USING ERRCODE='P4R01'; END IF;
  IF (envelope->>'expiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_ENVELOPE_EXPIRED' USING ERRCODE='P4R02'; END IF;
  -- This is a pending service-only snapshot, not permission to emit HTTP.
  -- The caller must independently authorize every stored source in this xact.
  RETURN result;
END $function$;
REVOKE ALL ON FUNCTION app.read_caregiver_case_reviews(text,text,bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_caregiver_case_reviews(text,text,bytea) TO xiaoshuyin_app;
