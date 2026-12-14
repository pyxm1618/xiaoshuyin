-- 039. Retain the exact v2 completion and the original goal, not a current-plan alias.
DO $preflight$
BEGIN
  IF NOT EXISTS (SELECT FROM public.schema_migrations
    WHERE filename = '100_caregiver_followup_dispatch.sql' AND content_checksum IS NOT NULL)
  THEN RAISE EXCEPTION 'MAINTENANCE_REQUIRES_FOLLOWUP_DISPATCH'; END IF;
END
$preflight$;

CREATE TABLE app.case_maintenance_entries (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  version integer NOT NULL DEFAULT 1 CHECK (version = 1),
  family_id uuid NOT NULL,
  case_id uuid NOT NULL,
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
  person_id uuid NOT NULL REFERENCES public.persons(id) ON DELETE RESTRICT,
  review_id uuid NOT NULL UNIQUE,
  review_version integer NOT NULL CHECK (review_version = 2),
  plan_version_id uuid NOT NULL,
  goal_id uuid NOT NULL,
  goal_version integer NOT NULL,
  formulation_id uuid NOT NULL,
  formulation_version integer NOT NULL,
  old_case_version integer NOT NULL CHECK (old_case_version > 0),
  case_version integer NOT NULL CHECK (case_version = old_case_version + 1),
  entered_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(entered_at)),
  rule_id text NOT NULL CHECK (btrim(rule_id) <> ''),
  rule_version text NOT NULL CHECK (btrim(rule_version) <> ''),
  evidence_digest text NOT NULL CHECK (evidence_digest ~ '^[a-f0-9]{64}$'),
  stable_conditions text[] NOT NULL,
  retained_practices text[] NOT NULL,
  checkpoints timestamptz[] NOT NULL,
  relapse_signals text[] NOT NULL,
  reentry_conditions text[] NOT NULL,
  UNIQUE (case_id,case_version),
  FOREIGN KEY (review_id,review_version,case_id,family_id,plan_version_id)
    REFERENCES public.reviews(review_id,version,case_id,family_id,plan_version_id) ON DELETE RESTRICT,
  FOREIGN KEY (goal_id,goal_version,case_id,family_id,formulation_id,formulation_version)
    REFERENCES public.goals(goal_id,version,case_id,family_id,problem_formulation_id,problem_formulation_version)
    ON DELETE RESTRICT
);
ALTER TABLE app.case_maintenance_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.case_maintenance_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance_entry_owner ON app.case_maintenance_entries TO xiaoshuyin_migrator USING (true) WITH CHECK (true);
REVOKE ALL ON app.case_maintenance_entries FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION app.guard_maintenance_record() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
DECLARE
  checkpoint timestamptz;
  previous_at timestamptz;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'MAINTENANCE_HISTORY_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF cardinality(NEW.stable_conditions) = 0 OR cardinality(NEW.retained_practices) = 0
    OR cardinality(NEW.relapse_signals) = 0 OR cardinality(NEW.reentry_conditions) = 0
    OR EXISTS (SELECT FROM unnest(NEW.stable_conditions || NEW.retained_practices ||
      NEW.relapse_signals || NEW.reentry_conditions) item WHERE item IS NULL OR btrim(item) = '')
  THEN RAISE EXCEPTION 'MISSING_MAINTENANCE_CONTENT' USING ERRCODE = '23514'; END IF;
  previous_at := NEW.entered_at;
  IF cardinality(NEW.checkpoints) = 0 THEN RAISE EXCEPTION 'MISSING_CHECKPOINTS'; END IF;
  FOREACH checkpoint IN ARRAY NEW.checkpoints LOOP
    IF checkpoint IS NULL OR NOT isfinite(checkpoint) OR checkpoint <= previous_at THEN
      RAISE EXCEPTION 'INVALID_MAINTENANCE_CHECKPOINT' USING ERRCODE = '23514';
    END IF;
    previous_at := checkpoint;
  END LOOP;
  IF NOT EXISTS (
    SELECT FROM public.reviews r
    JOIN public.plan_versions p ON p.id = r.plan_version_id AND p.family_id = r.family_id
      AND p.case_id = r.case_id AND p.version = r.plan_version AND p.content_hash = r.plan_content_hash
    JOIN public.persons actor ON actor.id = r.reviewer_source AND actor.account_id = NEW.account_id
    JOIN app.caregiver_case_review_proofs proof ON proof.review_id=r.review_id AND proof.review_version=r.version
      AND proof.transaction_id=pg_current_xact_id() AND proof.operation='CASE_ENTER_MAINTENANCE'
      AND proof.history_settled AND proof.consumed AND proof.old_version=NEW.old_case_version
      AND proof.account_id=NEW.account_id AND proof.person_id=NEW.person_id AND proof.case_id=NEW.case_id
      AND proof.plan_version_id=NEW.plan_version_id AND proof.family_id=NEW.family_id
      AND proof.decision#>>'{result,bindingDigest}'=NEW.evidence_digest
      AND proof.decision#>>'{result,policy,key}'=NEW.rule_id AND proof.decision#>>'{result,policy,version}'=NEW.rule_version
    WHERE r.review_id = NEW.review_id AND r.version = NEW.review_version
      AND r.family_id = NEW.family_id AND r.case_id = NEW.case_id AND r.review_scope = 'CASE_OVERALL'
      AND r.next_action = 'MAINTENANCE' AND r.completed_at = NEW.entered_at
      AND r.reviewer_source = NEW.person_id AND p.owner_person_id = NEW.person_id
      AND p.id = NEW.plan_version_id AND p.goal_id = NEW.goal_id AND p.goal_version = NEW.goal_version
      AND p.problem_formulation_id = NEW.formulation_id AND p.problem_formulation_version = NEW.formulation_version
      AND jsonb_array_length(r.protective_condition_observations) > 0
  ) THEN RAISE EXCEPTION 'UNBOUND_MAINTENANCE_REVIEW' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END
$body$;
REVOKE ALL ON FUNCTION app.guard_maintenance_record() FROM PUBLIC, xiaoshuyin_app;
CREATE TRIGGER guard_maintenance_record BEFORE INSERT OR UPDATE OR DELETE ON app.case_maintenance_entries
  FOR EACH ROW EXECUTE FUNCTION app.guard_maintenance_record();

-- Preserve all old operations and add exactly one signed command.
DO $maintenance_vocabulary$
DECLARE item record; prior text;
BEGIN
  FOR item IN SELECT * FROM (VALUES
    ('public.idempotency_keys','idempotency_keys_command_type_check',
      $ext$command_type='CASE_ENTER_MAINTENANCE'$ext$),
    ('public.business_audit_events','business_audit_events_event_type_check',
      $ext$event_type='CAREGIVER_MAINTENANCE_ENTERED'$ext$),
    ('public.case_events','case_events_event_type_check',
      $ext$event_type='CASE_ENTERED_MAINTENANCE'$ext$),
    ('public.case_events','case_events_metadata_shape_check',
      $ext$event_type='CASE_ENTERED_MAINTENANCE' AND metadata=jsonb_build_object(
        'fromPhase','REVIEW','toPhase','MAINTENANCE','version',metadata->'version',
        'maintenanceId',metadata->'maintenanceId') AND jsonb_typeof(metadata->'version')='number'
        AND jsonb_typeof(metadata->'maintenanceId')='string'$ext$),
    ('app.caregiver_case_review_proofs','caregiver_case_review_proof_operation',
      $ext$operation='CASE_ENTER_MAINTENANCE' AND old_phase='REVIEW' AND new_phase='MAINTENANCE'
        AND review_version=2 AND action='MAINTENANCE' AND jsonb_typeof(decision)='object'
        AND key_id IS NOT NULL AND (effects IS NULL OR jsonb_typeof(effects)='array')$ext$),
    ('public.reviews','reviews_completion_payload',
      $ext$review_scope='CASE_OVERALL' AND version=2 AND case_overall_open_snapshot IS NULL
        AND next_action='MAINTENANCE' AND outcome_candidate='IMPROVED' AND completed_at IS NOT NULL
        AND plan_version_id IS NOT NULL AND jsonb_array_length(protective_condition_observations)>0
        AND (case_overall_completed_snapshot=jsonb_build_object(
          'id',review_id,'version',version,'caseId',case_id,'caseVersion',case_overall_completed_snapshot->'caseVersion',
          'review_scope',review_scope,'planVersionId',plan_version_id,'reviewerSource',reviewer_source,
          'nextAction',next_action,'completedAt',to_char(completed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          'sourceIndex',case_overall_completed_snapshot->'sourceIndex','protectiveConditionObservations',protective_condition_observations,
          'benefits',benefit_observations,'adverseObservations',adverse_observations,'uncertainty',uncertainty)) IS TRUE
        AND jsonb_typeof(case_overall_completed_snapshot->'caseVersion')='number'
        AND jsonb_typeof(case_overall_completed_snapshot->'sourceIndex')='array'$ext$)
  ) AS items(relation, constraint_name, extension) LOOP
    SELECT pg_get_expr(c.conbin,c.conrelid) INTO STRICT prior FROM pg_constraint c
      WHERE c.conrelid=item.relation::regclass AND c.conname=item.constraint_name;
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I',item.relation,item.constraint_name);
    EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK ((%s) OR ((%s) IS TRUE))',item.relation,item.constraint_name,prior,item.extension);
  END LOOP;
END $maintenance_vocabulary$;

-- 087/093 own the predecessor functions. Retain their exact checks and abort on drift.
DO $maintenance_edges$
DECLARE rule record; source text;
BEGIN
  FOR rule IN SELECT * FROM (VALUES
    ('app.lock_caregiver_protected_write_key(text,text,uuid,uuid,bytea)',
      $old$'CASE_COMPLETE_REVIEW','CASE_PAUSE_PLAN','CASE_RESUME_PLAN'$old$,
      $new$'CASE_COMPLETE_REVIEW','CASE_PAUSE_PLAN','CASE_RESUME_PLAN','CASE_ENTER_MAINTENANCE'$new$),
    ('app.lock_caregiver_protected_write_key(text,text,uuid,uuid,bytea)',
      $old$'CASE_COMPLETE_REVIEW', 'CASE_PAUSE_PLAN', 'CASE_RESUME_PLAN'$old$,
      $new$'CASE_COMPLETE_REVIEW', 'CASE_PAUSE_PLAN', 'CASE_RESUME_PLAN', 'CASE_ENTER_MAINTENANCE'$new$),
    ('app.read_caregiver_case_reviews(text,text,bytea)',
      $old$coalesce(r.case_overall_open_snapshot,r.case_overall_completed_snapshot)$old$,
      $new$CASE WHEN r.next_action='MAINTENANCE' THEN
        (SELECT (v.case_overall_open_snapshot-'assessmentStatus') || r.case_overall_completed_snapshot
           FROM public.reviews v JOIN app.case_maintenance_entries m
             ON m.review_id=v.review_id AND m.case_id=v.case_id AND m.family_id=v.family_id
           WHERE v.review_id=r.review_id AND v.version=1 AND v.case_id=r.case_id AND v.family_id=r.family_id
             AND v.plan_version_id=r.plan_version_id AND v.reviewer_source=r.reviewer_source
             AND m.person_id=public.app_person_id() AND m.account_id=public.app_account_id())
        ELSE coalesce(r.case_overall_open_snapshot,r.case_overall_completed_snapshot) END$new$),
    ('app.guard_review_history()',
      $old$p.operation IN ('CASE_COMPLETE_REVIEW','CASE_PAUSE_PLAN')$old$,
      $new$p.operation IN ('CASE_COMPLETE_REVIEW','CASE_PAUSE_PLAN','CASE_ENTER_MAINTENANCE')$new$),
    ('app.guard_case_review_edge()',
      $old$IF NEW.phase='REVIEW' THEN RAISE$old$,
      $new$IF NEW.phase IN ('REVIEW','MAINTENANCE') THEN RAISE$new$),
    ('app.guard_case_review_edge()',
      $old$IF OLD.phase='REVIEW' AND NEW.phase IN ('EXECUTION','PLANNING','ASSESSMENT') THEN$old$,
      $new$IF NEW.phase='MAINTENANCE' AND OLD.phase IS DISTINCT FROM 'REVIEW' AND OLD.phase IS DISTINCT FROM 'MAINTENANCE' THEN
    RAISE EXCEPTION 'MAINTENANCE_REQUIRES_REVIEW' USING ERRCODE='23514';
  END IF;
  IF OLD.phase='REVIEW' AND NEW.phase IN ('EXECUTION','PLANNING','ASSESSMENT','MAINTENANCE') THEN$new$),
    ('app.guard_case_review_edge()',
      $old$p.operation IN ('CASE_COMPLETE_REVIEW','CASE_RESUME_PLAN')$old$,
      $new$p.operation IN ('CASE_COMPLETE_REVIEW','CASE_RESUME_PLAN','CASE_ENTER_MAINTENANCE')$new$)
  ) AS changes(signature,anchor,replacement) LOOP
    source:=pg_get_functiondef(rule.signature::regprocedure);
    IF length(source)-length(replace(source,rule.anchor,''))<>length(rule.anchor) THEN
      RAISE EXCEPTION 'MAINTENANCE_BASELINE_MISMATCH %',rule.signature;
    END IF;
    EXECUTE replace(source,rule.anchor,rule.replacement);
  END LOOP;
END $maintenance_edges$;

-- Signed, purpose-specific verification. 076 keeps its ordinary action vocabulary.
CREATE FUNCTION app.verify_maintenance_envelope(p_key_id text,p_payload text,p_mac bytea,p_input text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $function$
DECLARE
  protocol constant text := 'xiaoshuyin.phase4.caregiver-case-review.maintenance.v1';
  fields constant text[] := ARRAY['protocol','operation','transactionId','accountId','personId','familyId','caseId',
    'purpose','sessionEpoch','sessionExpiresAt','expectedCaseVersion','planVersionId','requestCanonical','requestHash',
     'idempotencyKeyHash','issuedAt','expiresAt','resultId','snapshot','decision','sourceAuthority'];
  signed_fields constant text[] := ARRAY['protocol','operation','transactionId','accountId','personId','familyId','caseId',
    'purpose','sessionEpoch','sessionExpiresAt','expectedCaseVersion','planVersionId','requestHash',
    'idempotencyKeyHash','issuedAt','expiresAt','resultId','snapshot','inputDigest'];
  result_fields constant text[] := ARRAY['state','bindingDigest','policy','criteriaDigest','release','action','actionSupport',
    'evidenceRefs','outcomeCandidate','benefits','adverseObservations','protectiveConditionObservations','uncertainty','validUntil','maintenance','protectionEvidence'];
  root_key bytea; scoped_key bytea; expected_mac bytea; key_cutoff timestamptz; crypto_schema name; difference integer:=0;
  envelope jsonb; private_input jsonb; request jsonb; body jsonb; binding jsonb; result jsonb; source jsonb; field text;
  issued timestamptz; deadline timestamptz; session_deadline timestamptz; valid_publication record;
BEGIN
  IF session_user<>'xiaoshuyin_app' OR p_key_id IS NULL OR p_key_id !~ '^[a-zA-Z0-9_-]{1,64}$'
    OR p_payload IS NULL OR octet_length(convert_to(p_payload,'UTF8'))>1048576 OR octet_length(p_mac) IS DISTINCT FROM 32 THEN
    RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_REQUIRED' USING ERRCODE='42501';
  END IF;
  SELECT k.secret,k.accept_until INTO root_key,key_cutoff FROM app.caregiver_draft_commit_keys k WHERE k.key_id=p_key_id FOR SHARE;
  SELECT n.nspname INTO crypto_schema FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
    WHERE e.extname='pgcrypto' AND NOT has_schema_privilege(session_user,n.oid,'CREATE');
  IF root_key IS NULL OR key_cutoff<=clock_timestamp() OR crypto_schema IS NULL THEN
    RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_REQUIRED' USING ERRCODE='42501';
  END IF;
  EXECUTE format('SELECT %I.hmac($1,$2,$3)',crypto_schema) INTO scoped_key
    USING convert_to(protocol||':signing-key','UTF8'),root_key,'sha256'::text;
  EXECUTE format('SELECT %I.hmac($1,$2,$3)',crypto_schema) INTO expected_mac
    USING convert_to(protocol||':'||p_key_id||':'||p_payload,'UTF8'),scoped_key,'sha256'::text;
  FOR i IN 0..31 LOOP difference:=difference | (get_byte(expected_mac,i) # get_byte(p_mac,i)); END LOOP;
  IF difference<>0 THEN RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501'; END IF;
  BEGIN
    IF (p_payload IS JSON OBJECT WITH UNIQUE KEYS) IS NOT TRUE THEN RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501'; END IF;
    envelope:=p_payload::jsonb;
    -- The credential remains bounded; accepted immutable history does not.
    -- Authenticate the exact private-input bytes before parsing them, then run
    -- the same full snapshot/source/decision checks against PostgreSQL below.
    -- This is neither truncation nor a second caller-owned decision authority.
    IF NOT envelope ?& signed_fields OR envelope-signed_fields<>'{}'::jsonb
      OR jsonb_typeof(envelope->'inputDigest') IS DISTINCT FROM 'string'
      OR (envelope->>'inputDigest' ~ '^[a-f0-9]{64}$') IS NOT TRUE OR p_input IS NULL
      OR envelope->>'inputDigest' IS DISTINCT FROM encode(sha256(convert_to(p_input,'UTF8')),'hex')
      OR (p_input IS JSON OBJECT WITH UNIQUE KEYS) IS NOT TRUE THEN
      RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
    private_input:=p_input::jsonb;
    IF NOT private_input ?& ARRAY['requestCanonical','decision','sourceAuthority']
      OR private_input-ARRAY['requestCanonical','decision','sourceAuthority']<>'{}'::jsonb THEN
      RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
    envelope:=(envelope-'inputDigest')||private_input;
    IF NOT envelope ?& fields OR envelope-fields<>'{}'::jsonb OR envelope->>'protocol' IS DISTINCT FROM protocol
      OR envelope->>'operation' IS DISTINCT FROM 'CASE_ENTER_MAINTENANCE' OR envelope->>'purpose' IS DISTINCT FROM 'FAMILY_MANAGEMENT'
      OR current_setting('transaction_isolation')<>'read committed' OR envelope->>'transactionId' IS DISTINCT FROM pg_current_xact_id()::text
      OR envelope->>'accountId' IS DISTINCT FROM public.app_account_id()::text OR public.app_account_id() IS NULL
      OR envelope->>'personId' IS DISTINCT FROM public.app_person_id()::text OR public.app_person_id() IS NULL
      OR envelope->>'familyId' IS DISTINCT FROM public.app_family_id()::text OR public.app_family_id() IS NULL
      OR public.app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT' THEN
      RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
    FOREACH field IN ARRAY fields LOOP
      CONTINUE WHEN field IN ('sessionEpoch','expectedCaseVersion','decision','sourceAuthority');
      IF jsonb_typeof(envelope->field) IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501'; END IF;
    END LOOP;
    FOREACH field IN ARRAY ARRAY['accountId','personId','familyId','caseId','planVersionId','resultId'] LOOP
      IF (envelope->>field)::uuid::text IS DISTINCT FROM envelope->>field THEN RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501'; END IF;
    END LOOP;
    IF uuid_extract_version((envelope->>'resultId')::uuid) IS DISTINCT FROM 7 THEN RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501'; END IF;
    FOREACH field IN ARRAY ARRAY['sessionEpoch','expectedCaseVersion'] LOOP
      IF jsonb_typeof(envelope->field) IS DISTINCT FROM 'number' OR envelope->>field !~ '^(0|[1-9][0-9]*)$'
        OR (envelope->>field)::integer<(CASE WHEN field='sessionEpoch' THEN 0 ELSE 1 END) THEN
        RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
      END IF;
    END LOOP;
    FOREACH field IN ARRAY ARRAY['requestHash','idempotencyKeyHash','snapshot'] LOOP
      IF envelope->>field !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501'; END IF;
    END LOOP;
    FOREACH field IN ARRAY ARRAY['issuedAt','expiresAt','sessionExpiresAt'] LOOP
      IF envelope->>field !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z$'
        OR NOT isfinite((envelope->>field)::timestamptz) THEN RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501'; END IF;
    END LOOP;
    issued:=(envelope->>'issuedAt')::timestamptz; deadline:=(envelope->>'expiresAt')::timestamptz;
    session_deadline:=(envelope->>'sessionExpiresAt')::timestamptz;
    IF (issued<=clock_timestamp() AND deadline>issued AND deadline-issued<=interval '30 seconds'
      AND deadline<=session_deadline AND (key_cutoff IS NULL OR deadline<=key_cutoff)) IS NOT TRUE
      OR ((envelope->>'requestCanonical') IS JSON OBJECT WITH UNIQUE KEYS) IS NOT TRUE
      OR encode(sha256(convert_to(envelope->>'requestCanonical','UTF8')),'hex') IS DISTINCT FROM envelope->>'requestHash' THEN
      RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
    request:=(envelope->>'requestCanonical')::jsonb; body:=request->'command'->'body';
    IF request IS DISTINCT FROM jsonb_build_object('familyId',envelope->'familyId','caseId',envelope->'caseId',
      'expectedCaseVersion',envelope->'expectedCaseVersion','command',jsonb_build_object('action','CASE_ENTER_MAINTENANCE','body',body))
      OR body IS DISTINCT FROM jsonb_build_object('operation','ENTER_MAINTENANCE','planVersionId',envelope->'planVersionId',
        'review',body->'review','sourceRefs',body->'sourceRefs')
      OR body->'review' IS DISTINCT FROM jsonb_build_object('id',body->'review'->'id','version',1)
      OR jsonb_typeof(body->'review'->'id') IS DISTINCT FROM 'string'
      OR (body->'review'->>'id')::uuid::text IS DISTINCT FROM body->'review'->>'id'
      OR app.caregiver_review_refs_valid(body->'sourceRefs') IS NOT TRUE OR jsonb_array_length(body->'sourceRefs')=0 THEN
      RAISE EXCEPTION 'MAINTENANCE_INPUT_REQUIRED' USING ERRCODE='42501';
    END IF;
    IF jsonb_typeof(envelope->'decision') IS DISTINCT FROM 'object'
      OR NOT envelope->'decision' ?& ARRAY['bindingCanonical','result','targets','publicSourceIndex','publication','executionBasis']
      OR (envelope->'decision')-ARRAY['bindingCanonical','result','targets','publicSourceIndex','publication','executionBasis']<>'{}'::jsonb
      OR ((envelope->'decision'->>'bindingCanonical') IS JSON OBJECT WITH UNIQUE KEYS) IS NOT TRUE THEN
      RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
    binding:=(envelope->'decision'->>'bindingCanonical')::jsonb; result:=envelope->'decision'->'result';
    IF jsonb_typeof(result) IS DISTINCT FROM 'object' OR NOT result ?& result_fields OR result-result_fields<>'{}'::jsonb
      OR result->>'state' IS DISTINCT FROM 'PASS'
      OR result->>'action' IS DISTINCT FROM 'MAINTENANCE'
      OR result->>'actionSupport' IS DISTINCT FROM 'PROTECTED_IMPROVEMENT'
      OR result->>'outcomeCandidate' IS DISTINCT FROM 'IMPROVED'
      OR jsonb_typeof(result->'maintenance') IS DISTINCT FROM 'object'
      OR (result->'maintenance')-ARRAY['stableConditions','retainedPractices','checkpoints','relapseSignals','reentryConditions']<>'{}'::jsonb
      OR result->>'bindingDigest' IS DISTINCT FROM encode(sha256(convert_to(envelope->'decision'->>'bindingCanonical','UTF8')),'hex')
      OR result->>'criteriaDigest' IS DISTINCT FROM encode(sha256(convert_to(((envelope->'decision'->>'bindingCanonical')::json->'criteria')::text,'UTF8')),'hex')
      OR result->'release' IS DISTINCT FROM binding->'release'
      OR binding->'request' IS DISTINCT FROM body OR binding->'accountId' IS DISTINCT FROM envelope->'accountId'
      OR binding->'personId' IS DISTINCT FROM envelope->'personId' OR binding->'familyId' IS DISTINCT FROM envelope->'familyId'
      OR binding->'caseId' IS DISTINCT FROM envelope->'caseId' OR binding->'caseVersion' IS DISTINCT FROM envelope->'expectedCaseVersion'
      OR binding->'purpose' IS DISTINCT FROM envelope->'purpose' OR binding->'transactionId' IS DISTINCT FROM envelope->'transactionId'
      OR binding->'review' IS DISTINCT FROM body->'review' OR binding->'plan'->'id' IS DISTINCT FROM envelope->'planVersionId'
      OR jsonb_typeof(result->'policy') IS DISTINCT FROM 'object' OR NOT result->'policy' ?& ARRAY['key','version','contentHash']
      OR (result->'policy')-ARRAY['key','version','contentHash']<>'{}'::jsonb
      OR jsonb_typeof(result->'policy'->'key') IS DISTINCT FROM 'string' OR (result->'policy'->>'key' ~ '\S') IS NOT TRUE
      OR jsonb_typeof(result->'policy'->'version') IS DISTINCT FROM 'string' OR (result->'policy'->>'version' ~ '\S') IS NOT TRUE
      OR (result->'policy'->>'contentHash' ~ '^[a-f0-9]{64}$') IS NOT TRUE
      OR jsonb_typeof(envelope->'decision'->'targets') IS DISTINCT FROM 'array'
      OR jsonb_typeof(envelope->'decision'->'publicSourceIndex') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
    FOREACH field IN ARRAY ARRAY['stableConditions','retainedPractices','checkpoints','relapseSignals','reentryConditions'] LOOP
      IF jsonb_typeof(result->'maintenance'->field) IS DISTINCT FROM 'array'
        OR jsonb_array_length(result->'maintenance'->field)=0
        OR EXISTS (SELECT FROM jsonb_array_elements(result->'maintenance'->field) x WHERE jsonb_typeof(x)<>'string')
      THEN RAISE EXCEPTION 'MAINTENANCE_CONTENT_REQUIRED' USING ERRCODE='P4R09'; END IF;
    END LOOP;
    IF EXISTS (SELECT FROM jsonb_array_elements_text(result->'maintenance'->'checkpoints') item
      WHERE item !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,3})?Z$'
        OR item::timestamptz<=clock_timestamp())
    THEN RAISE EXCEPTION 'MAINTENANCE_CHECKPOINT_REQUIRED' USING ERRCODE='P4R09'; END IF;
    FOREACH field IN ARRAY ARRAY['evidenceRefs','benefits','adverseObservations','protectiveConditionObservations'] LOOP
      IF app.caregiver_review_refs_valid(result->field) IS NOT TRUE THEN RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501'; END IF;
    END LOOP;
    IF jsonb_typeof(result->'protectionEvidence') IS DISTINCT FROM 'array'
      OR jsonb_array_length(result->'protectionEvidence')<>jsonb_array_length(result->'protectiveConditionObservations')
      OR EXISTS(SELECT FROM jsonb_array_elements(result->'protectiveConditionObservations') WITH ORDINALITY AS x(ref,n)
        WHERE result->'protectionEvidence'->(n::int-1) IS DISTINCT FROM jsonb_build_object('conditionIndex',n-1,'observation',ref))
      OR jsonb_array_length(result->'protectiveConditionObservations')=0
      OR EXISTS (SELECT FROM jsonb_array_elements(result->'protectiveConditionObservations') ref
        WHERE ref->>'type' IS DISTINCT FROM 'OBSERVATION'
          OR NOT (body->'sourceRefs' @> jsonb_build_array(ref))
          OR NOT EXISTS (SELECT FROM jsonb_array_elements(binding->'currentSources') e
            WHERE e->'ref'=ref AND e->>'observationValueState'='KNOWN'
              AND (e->>'validFrom' IS NULL OR (e->>'validFrom')::timestamptz<=issued)
              AND (e->>'validUntil' IS NULL OR (e->>'validUntil')::timestamptz>=deadline)))
      OR jsonb_array_length(result->'evidenceRefs')=0 OR jsonb_typeof(result->'uncertainty') IS DISTINCT FROM 'array'
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(result->'uncertainty') u WHERE jsonb_typeof(u)<>'string')
      OR jsonb_typeof(result->'validUntil') NOT IN ('null','string')
      OR (result->>'validUntil' IS NOT NULL AND (NOT isfinite((result->>'validUntil')::timestamptz)
        OR deadline>(result->>'validUntil')::timestamptz))
      OR EXISTS(SELECT 1 FROM jsonb_array_elements((result->'benefits')||(result->'adverseObservations')||(result->'protectiveConditionObservations')) ref
        WHERE NOT result->'evidenceRefs' @> jsonb_build_array(ref))
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(result->'evidenceRefs') ref WHERE NOT EXISTS(
        SELECT 1 FROM jsonb_array_elements(binding->'currentSources') entry WHERE entry->'ref'=ref)) THEN
      RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
    IF EXISTS (SELECT FROM jsonb_array_elements(body->'sourceRefs') ref
        WHERE NOT EXISTS (SELECT FROM jsonb_array_elements(envelope->'sourceAuthority') src WHERE src->'ref'=ref)
          OR NOT EXISTS (SELECT FROM jsonb_array_elements(binding->'currentSources') src WHERE src->'ref'=ref))
      OR jsonb_typeof(envelope->'sourceAuthority') IS DISTINCT FROM 'array'
      OR jsonb_array_length(envelope->'sourceAuthority')<>jsonb_array_length(body->'sourceRefs') THEN
      RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
    END IF;
    FOR source IN SELECT value FROM jsonb_array_elements(envelope->'sourceAuthority') LOOP
      IF jsonb_typeof(source) IS DISTINCT FROM 'object' OR NOT source ?& ARRAY['ref','sourcePersonId','subjectPersonId','disclosureDecision','processingDecision','scopeDigest']
        OR source-ARRAY['ref','sourcePersonId','subjectPersonId','disclosureDecision','processingDecision','scopeDigest']<>'{}'::jsonb
        OR NOT body->'sourceRefs' @> jsonb_build_array(source->'ref') OR source->'sourcePersonId' IS DISTINCT FROM envelope->'personId'
        OR source->>'disclosureDecision' IS DISTINCT FROM 'ALLOW' OR (source->>'processingDecision' IN ('ALLOW','NOT_APPLICABLE')) IS NOT TRUE
        OR (source->>'scopeDigest' ~ '^[a-f0-9]{64}$') IS NOT TRUE THEN
        RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501';
      END IF;
    END LOOP;
  EXCEPTION WHEN data_exception THEN RAISE EXCEPTION 'REVIEW_COMPLETION_TRUSTED_ENVELOPE_INVALID' USING ERRCODE='42501'; END;
  PERFORM 1 FROM public.accounts a JOIN public.persons p ON p.account_id=a.id WHERE a.id=public.app_account_id()
    AND p.id=public.app_person_id() AND a.status='ACTIVE' AND a.session_epoch=(envelope->>'sessionEpoch')::integer FOR SHARE OF a,p;
  IF NOT FOUND OR session_deadline<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_SESSION_EXPIRED' USING ERRCODE='P4R01'; END IF;
  PERFORM 1 FROM public.families f JOIN public.family_members m ON m.family_id=f.id
    JOIN public.person_compliance_profiles cp ON cp.person_id=m.person_id
    WHERE f.id=public.app_family_id() AND f.created_by_person_id=public.app_person_id() AND m.person_id=public.app_person_id()
      AND cp.age_band='ADULT' AND NOT cp.minor_mode AND nullif(btrim(cp.verified_source::text),'') IS NOT NULL FOR SHARE OF f,m,cp;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  SELECT * INTO valid_publication FROM app.validate_professional_publication_use(envelope->'decision'->'publication');
  IF valid_publication.valid IS DISTINCT FROM true OR (valid_publication.valid_until IS NOT NULL AND deadline>valid_publication.valid_until)
    OR envelope->'decision'->'publication'->'proof'->>'proofId' IS DISTINCT FROM binding->'release'->>'approvalProofRef'
    OR NOT (envelope->'decision'->'publication'->'proof'->'scope'->'stages') @> '["REVIEW"]'::jsonb
    THEN
    RAISE EXCEPTION 'REVIEW_PUBLICATION_USE_UNVERIFIED' USING ERRCODE='P4R09';
  END IF;
  IF deadline<=clock_timestamp() OR key_cutoff<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_ENVELOPE_EXPIRED' USING ERRCODE='P4R09'; END IF;
  RETURN envelope;
END $function$;
REVOKE ALL ON FUNCTION app.verify_maintenance_envelope(text,text,bytea,text) FROM PUBLIC,xiaoshuyin_app;

CREATE FUNCTION app.enter_case_maintenance(p_key_id text,p_payload text,p_mac bytea,p_input text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $function$
<<maintenance_command>>
DECLARE envelope jsonb; body jsonb; binding jsonb; decision jsonb; result jsonb; snapshot jsonb; public_index jsonb; refs jsonb;
  kase public.cases%ROWTYPE; opened public.reviews%ROWTYPE; plan public.plan_versions%ROWTYPE;
  goal public.goals%ROWTYPE; formulation public.problem_formulations%ROWTYPE; selected public.intervention_instances%ROWTYPE;
  validation app.caregiver_plan_version_validation%ROWTYPE; proof_nonce uuid; next_phase text; effects jsonb:='[]';
  issued timestamptz; affected jsonb; content jsonb; maintenance app.case_maintenance_entries%ROWTYPE;
  proof_step record; anchor_version integer; expected_wait uuid; expected_step text:='CASE_WAIT_FOR_INFORMATION';
  receipt jsonb; case_event_id uuid:=uuidv7(); audit_event_id uuid:=uuidv7();
BEGIN
  envelope:=app.verify_maintenance_envelope(p_key_id,p_payload,p_mac,p_input);
  body:=((envelope->>'requestCanonical')::jsonb)->'command'->'body'; decision:=envelope->'decision';
  binding:=(decision->>'bindingCanonical')::jsonb; result:=decision->'result'; issued:=(envelope->>'issuedAt')::timestamptz;
  SELECT c.* INTO kase FROM public.cases c WHERE c.id=(envelope->>'caseId')::uuid AND c.family_id=public.app_family_id() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  IF kase.status='SAFETY_HOLD' THEN RAISE EXCEPTION 'REVIEW_SAFETY_HOLD' USING ERRCODE='P4R05'; END IF;
  IF kase.status<>'OPEN' OR NOT kase.is_primary OR kase.phase<>'REVIEW' THEN RAISE EXCEPTION 'REVIEW_CASE_NOT_CURRENT' USING ERRCODE='P4R06'; END IF;
  IF kase.version<>(envelope->>'expectedCaseVersion')::integer THEN RAISE EXCEPTION 'REVIEW_STALE_CASE_VERSION' USING ERRCODE='P4R07'; END IF;
  SELECT r.* INTO opened FROM public.reviews r WHERE r.review_id=(body->'review'->>'id')::uuid AND r.version=1
    AND r.case_id=kase.id AND r.family_id=kase.family_id AND r.review_scope='CASE_OVERALL' AND r.reviewer_source=public.app_person_id()
    AND r.plan_version_id=(envelope->>'planVersionId')::uuid FOR UPDATE;
  IF NOT FOUND OR opened.case_overall_open_snapshot IS NULL THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  IF opened.completed_at IS NOT NULL OR EXISTS(SELECT 1 FROM public.reviews r WHERE r.review_id=opened.review_id AND r.version>1) THEN
    RAISE EXCEPTION 'REVIEW_ALREADY_COMPLETE' USING ERRCODE='P4R08';
  END IF;
  IF binding->'snapshot' IS DISTINCT FROM opened.case_overall_open_snapshot
    OR envelope->>'snapshot' IS DISTINCT FROM encode(sha256(convert_to(opened.case_overall_open_snapshot::text,'UTF8')),'hex') THEN
    RAISE EXCEPTION 'REVIEW_BASIS_CHANGED' USING ERRCODE='P4R02';
  END IF;
  -- A signed OPEN proves the historical snapshot. Later revisions must be exactly
  -- the complete, consumed 093 WAIT / REPORT / RESUME chain for this Review.
  SELECT p.old_version+1 INTO anchor_version FROM app.caregiver_case_review_proofs p
    WHERE p.operation='CASE_OPEN_REVIEW' AND p.consumed AND p.review_id=opened.review_id
      AND p.account_id=public.app_account_id() AND p.person_id=opened.reviewer_source
      AND p.case_id=kase.id AND p.family_id=kase.family_id AND p.review_version=1
      AND p.plan_version_id=opened.plan_version_id AND p.plan_version=opened.plan_version
      AND p.plan_content_hash=opened.plan_content_hash AND p.snapshot_digest=envelope->>'snapshot'
      AND p.old_version+1=(opened.case_overall_open_snapshot->>'caseVersion')::integer FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MAINTENANCE_OPEN_PROOF_MISSING' USING ERRCODE='P4R02'; END IF;
  FOR proof_step IN SELECT p.* FROM app.caregiver_case_review_proofs p
    WHERE p.review_id=opened.review_id AND p.case_id=kase.id AND p.family_id=kase.family_id
      AND p.account_id=public.app_account_id() AND p.person_id=opened.reviewer_source AND p.consumed
      AND p.history_settled AND p.review_version=1 AND p.plan_version_id=opened.plan_version_id
      AND p.plan_version=opened.plan_version AND p.plan_content_hash=opened.plan_content_hash
      AND p.snapshot_digest=envelope->>'snapshot' AND p.old_version>=anchor_version
    ORDER BY p.old_version FOR SHARE
  LOOP
    IF proof_step.old_version<>anchor_version OR proof_step.operation<>expected_step THEN
      RAISE EXCEPTION 'MAINTENANCE_REVIEW_CHAIN_CHANGED' USING ERRCODE='P4R02';
    END IF;
    IF expected_step='CASE_WAIT_FOR_INFORMATION' THEN expected_wait:=proof_step.nonce; END IF;
    IF proof_step.decision->'receipt'->>'waitId' IS DISTINCT FROM expected_wait::text THEN
      RAISE EXCEPTION 'MAINTENANCE_WAIT_CHAIN_CHANGED' USING ERRCODE='P4R02';
    END IF;
    expected_step:=CASE expected_step WHEN 'CASE_WAIT_FOR_INFORMATION' THEN 'CASE_REPORT_WAIT_OBSERVATION'
      WHEN 'CASE_REPORT_WAIT_OBSERVATION' THEN 'CASE_RESUME_AFTER_INFORMATION' ELSE 'CASE_WAIT_FOR_INFORMATION' END;
    anchor_version:=anchor_version+1;
  END LOOP;
  IF anchor_version<>kase.version OR expected_step<>'CASE_WAIT_FOR_INFORMATION' THEN
    RAISE EXCEPTION 'MAINTENANCE_REVIEW_CHAIN_CHANGED' USING ERRCODE='P4R02';
  END IF;
  SELECT p.* INTO plan FROM public.plan_versions p WHERE p.id=opened.plan_version_id AND p.case_id=kase.id AND p.family_id=kase.family_id
    AND p.owner_person_id=public.app_person_id() AND p.plan_format='ACTION_PLAN' FOR UPDATE;
  IF NOT FOUND OR plan.version<>opened.plan_version OR plan.content_hash<>opened.plan_content_hash
    OR binding->'plan' IS DISTINCT FROM jsonb_build_object('id',plan.id,'version',plan.version,'contentHash',plan.content_hash)
    OR plan.status NOT IN ('ACTIVE','PAUSED') OR plan.intervention_instance_id IS NULL THEN
    RAISE EXCEPTION 'REVIEW_PLAN_NOT_CURRENT' USING ERRCODE='P4R11';
  END IF;
  SELECT i.* INTO selected FROM public.intervention_instances i JOIN public.plan_version_interventions link ON link.intervention_instance_id=i.id
    WHERE i.id=plan.intervention_instance_id AND link.plan_version_id=plan.id AND link.position=1 AND i.case_id=kase.id AND i.family_id=kase.family_id
      AND i.owner_person_id=plan.owner_person_id AND i.goal_id=plan.goal_id AND i.goal_version=plan.goal_version
      AND i.problem_formulation_id=plan.problem_formulation_id AND i.problem_formulation_version=plan.problem_formulation_version
      AND i.scene_id='DIGITAL_USE' AND i.stream_code='FAMILY_ALLIANCE'
      AND NOT EXISTS(SELECT 1 FROM public.plan_version_interventions extra WHERE extra.plan_version_id=plan.id AND extra.position<>1) FOR UPDATE OF i;
  IF NOT FOUND OR result->'release' IS DISTINCT FROM jsonb_build_object('definitionId',selected.intervention_definition_id,
    'definitionVersion',selected.intervention_definition_version,'contentHash',selected.intervention_definition_hash,
    'scenePackageVersion',selected.scene_package_version,'approvalProofRef',selected.eligibility_result->'approvalProofRef',
    'approvalArtifactIdentity',selected.eligibility_result->'approvalArtifactIdentity') THEN
    RAISE EXCEPTION 'REVIEW_RELEASE_BASIS_CHANGED' USING ERRCODE='P4R09';
  END IF;
  PERFORM 1 FROM public.intervention_definitions d WHERE d.id=selected.intervention_definition_id AND d.version=selected.intervention_definition_version
    AND d.content_hash=selected.intervention_definition_hash AND d.review_window_and_criteria=binding->'criteria'
    AND d.review_window_and_criteria->'criteria'=to_jsonb(plan.review_conditions);
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_CRITERIA_UNVERIFIED' USING ERRCODE='P4R09'; END IF;
  SELECT f.* INTO formulation FROM public.problem_formulations f WHERE f.id=plan.problem_formulation_id AND f.version=plan.problem_formulation_version
    AND f.case_id=kase.id AND f.family_id=kase.family_id AND f.status='CONFIRMED'
    AND NOT EXISTS(SELECT 1 FROM public.problem_formulations newer WHERE newer.case_id=f.case_id AND newer.version>f.version) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_BASIS_CHANGED' USING ERRCODE='P4R02'; END IF;
  SELECT g.* INTO goal FROM public.goals g WHERE g.goal_id=plan.goal_id AND g.version=plan.goal_version AND g.case_id=kase.id AND g.family_id=kase.family_id
    AND g.problem_formulation_id=formulation.id AND g.problem_formulation_version=formulation.version AND g.lifecycle_status='ACTIVE'
    AND g.confirmation_state='CONFIRMED' AND g.saved_by_person_id=public.app_person_id() AND g.confirmed_by_person_id=public.app_person_id() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  SELECT v.* INTO validation FROM app.caregiver_plan_version_validation v WHERE v.plan_version_id=plan.id AND v.case_id=kase.id
    AND v.family_id=kase.family_id AND v.owner_person_id=public.app_person_id() FOR SHARE;
  IF NOT FOUND OR validation.parent_confirmation IS DISTINCT FROM opened.case_overall_open_snapshot->'planSnapshot'->'confirmation'
    OR validation.validation_result->>'answer' IS DISTINCT FROM 'CAN_EXECUTE' OR validation.validation_result->>'outcome' IS DISTINCT FROM 'READY_TO_CONFIRM'
    OR binding->'currentValidity' IS DISTINCT FROM jsonb_build_object('plan',plan.review_state,'intervention',selected.review_state,
      'goal',goal.review_state,'formulation',formulation.review_state)
    OR jsonb_array_length(plan.tasks)=0 OR (SELECT count(*) FROM public.tasks t WHERE t.plan_version_id=plan.id AND t.case_id=kase.id AND t.family_id=kase.family_id)<>jsonb_array_length(plan.tasks)
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(plan.tasks) t WHERE t->>'ownerPersonId' IS DISTINCT FROM plan.owner_person_id::text
      OR t->'requiredCollaboratorPersonIds' IS DISTINCT FROM '[]'::jsonb) THEN RAISE EXCEPTION 'REVIEW_BASIS_CHANGED' USING ERRCODE='P4R02'; END IF;
  affected:=app.caregiver_review_reassessment_targets(kase.family_id,kase.id,plan.id);
  IF affected IS DISTINCT FROM decision->'targets' THEN RAISE EXCEPTION 'REVIEW_AFFECTED_SET_CHANGED' USING ERRCODE='P4R09'; END IF;
  SELECT coalesce(jsonb_agg(entry->'ref' ORDER BY entry->'ref'->>'type',entry->'ref'->>'id'),'[]') INTO refs FROM jsonb_array_elements(binding->'currentSources') entry;
  IF app.caregiver_review_source_index(kase.id,plan.id,refs) IS DISTINCT FROM binding->'currentSources' THEN RAISE EXCEPTION 'REVIEW_SOURCE_SCOPE_CHANGED' USING ERRCODE='P4R04'; END IF;
  -- Preserve all original source metadata. Add only sources disclosed by the
  -- result fields, not independently redactable completion reasons.
  WITH public_refs AS (SELECT DISTINCT ref FROM jsonb_array_elements((result->'benefits')||(result->'adverseObservations')||(result->'protectiveConditionObservations')) ref),
  entries AS (
    SELECT entry FROM jsonb_array_elements(opened.case_overall_open_snapshot->'sourceIndex') entry
    UNION ALL SELECT entry FROM jsonb_array_elements(binding->'currentSources') entry
      WHERE EXISTS(SELECT 1 FROM public_refs r WHERE r.ref=entry->'ref') AND NOT EXISTS(
        SELECT 1 FROM jsonb_array_elements(opened.case_overall_open_snapshot->'sourceIndex') old WHERE old->'ref'=entry->'ref')
  ) SELECT coalesce(jsonb_agg(entry ORDER BY entry->'ref'->>'type',entry->'ref'->>'id'),'[]') INTO public_index FROM entries;
  IF public_index IS DISTINCT FROM decision->'publicSourceIndex' THEN RAISE EXCEPTION 'REVIEW_DISCLOSURE_BASIS_CHANGED' USING ERRCODE='P4R04'; END IF;
  IF plan.status<>'ACTIVE' OR plan.review_state<>'CURRENT' OR selected.review_state<>'CURRENT'
    OR goal.review_state<>'CURRENT' OR formulation.review_state<>'CURRENT'
    OR goal.baseline_refs IS DISTINCT FROM opened.baseline_refs
    OR goal.protective_conditions IS DISTINCT FROM opened.case_overall_open_snapshot#>'{goal,protectiveConditions}'
    OR jsonb_array_length(result->'protectiveConditionObservations')<>jsonb_array_length(goal.protective_conditions)
    OR EXISTS(SELECT 1 FROM public.plan_versions newer WHERE newer.case_id=plan.case_id AND newer.version>plan.version)
    OR EXISTS(SELECT 1 FROM public.tasks t WHERE t.plan_version_id=plan.id AND (t.review_state<>'CURRENT' OR t.state IN ('PAUSED','CANCELLED')))
  THEN RAISE EXCEPTION 'MAINTENANCE_PLAN_NOT_CURRENT' USING ERRCODE='P4R11'; END IF;
  snapshot:=jsonb_build_object('id',opened.review_id,'caseId',kase.id,'version',2,'caseVersion',kase.version+1,
    'review_scope','CASE_OVERALL','planVersionId',plan.id,'reviewerSource',opened.reviewer_source,
    'completedAt',to_char(issued AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'nextAction','MAINTENANCE',
    'sourceIndex',public_index,'benefits',result->'benefits','adverseObservations',result->'adverseObservations',
    'protectiveConditionObservations',result->'protectiveConditionObservations','uncertainty',result->'uncertainty');
  next_phase:='MAINTENANCE';
  INSERT INTO app.caregiver_case_review_proofs(transaction_id,account_id,person_id,session_epoch,session_expires_at,family_id,case_id,
    old_version,old_phase,new_phase,plan_version_id,plan_version,plan_content_hash,review_id,review_version,snapshot_digest,operation,
    request_hash,idempotency_key_hash,issued_at,expires_at,action,decision,key_id)
    VALUES(pg_current_xact_id(),public.app_account_id(),public.app_person_id(),(envelope->>'sessionEpoch')::integer,
      (envelope->>'sessionExpiresAt')::timestamptz,kase.family_id,kase.id,kase.version,'REVIEW',next_phase,plan.id,plan.version,plan.content_hash,
      opened.review_id,2,encode(sha256(convert_to(snapshot::text,'UTF8')),'hex'),'CASE_ENTER_MAINTENANCE',envelope->>'requestHash',envelope->>'idempotencyKeyHash',
      issued,(envelope->>'expiresAt')::timestamptz,'MAINTENANCE',decision,p_key_id) RETURNING nonce INTO proof_nonce;
  INSERT INTO public.reviews(id,review_id,version,family_id,case_id,review_scope,plan_version_id,plan_version,plan_content_hash,
    baseline_refs,checkin_refs,protective_condition_observations,benefit_observations,adverse_observations,outcome_candidate,
    uncertainty,next_action,reviewer_source,opened_at,completed_at,case_overall_completed_snapshot)
    VALUES((envelope->>'resultId')::uuid,opened.review_id,2,kase.family_id,kase.id,'CASE_OVERALL',plan.id,plan.version,plan.content_hash,
      opened.baseline_refs,opened.checkin_refs,result->'protectiveConditionObservations',result->'benefits',result->'adverseObservations',result->>'outcomeCandidate',
      result->'uncertainty','MAINTENANCE',opened.reviewer_source,opened.opened_at,issued,snapshot);
  UPDATE public.reviews SET completed_at=issued WHERE id=opened.id AND completed_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_ALREADY_COMPLETE' USING ERRCODE='P4R08'; END IF;
  UPDATE public.cases SET phase=next_phase::public.case_phase,version=version+1,updated_at=clock_timestamp() WHERE id=kase.id AND family_id=kase.family_id
    AND version=kase.version AND phase='REVIEW' AND status='OPEN' AND is_primary;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_CASE_NOT_CURRENT' USING ERRCODE='P4R06'; END IF;
  content:=result->'maintenance';
  INSERT INTO app.case_maintenance_entries(
    family_id,case_id,account_id,person_id,review_id,review_version,plan_version_id,
    goal_id,goal_version,formulation_id,formulation_version,old_case_version,case_version,entered_at,
    rule_id,rule_version,evidence_digest,stable_conditions,retained_practices,checkpoints,relapse_signals,reentry_conditions)
  VALUES(kase.family_id,kase.id,public.app_account_id(),public.app_person_id(),opened.review_id,2,plan.id,
    goal.goal_id,goal.version,formulation.id,formulation.version,kase.version,kase.version+1,issued,
    result->'policy'->>'key',result->'policy'->>'version',result->>'bindingDigest',
    ARRAY(SELECT jsonb_array_elements_text(content->'stableConditions')),
    ARRAY(SELECT jsonb_array_elements_text(content->'retainedPractices')),
    ARRAY(SELECT value::timestamptz FROM jsonb_array_elements_text(content->'checkpoints')),
    ARRAY(SELECT jsonb_array_elements_text(content->'relapseSignals')),
    ARRAY(SELECT jsonb_array_elements_text(content->'reentryConditions')))
    RETURNING * INTO STRICT maintenance;
  receipt:=content||jsonb_build_object('id',maintenance.id,'version',1,'review',jsonb_build_object('id',opened.review_id,'version',2),
    'planVersionId',plan.id,'caseVersion',kase.version+1,'enteredAt',snapshot->'completedAt');
  -- OPEN cancelled old nodes. Cancel any remaining live exact pairs only.
  -- Maintenance checkpoints are for user-initiated return. No REVIEW job is minted.
  UPDATE public.case_followup_schedules SET status='CANCELLED',cancelled_at=clock_timestamp()
    WHERE plan_version_id=plan.id AND case_id=kase.id AND family_id=kase.family_id AND owner_person_id=plan.owner_person_id AND status='SCHEDULED';
  UPDATE pgboss.job j SET state='cancelled',completed_on=clock_timestamp() FROM public.case_followup_schedules s
    WHERE s.plan_version_id=plan.id AND s.case_id=kase.id AND s.family_id=kase.family_id AND s.owner_person_id=plan.owner_person_id
      AND j.name='caregiver-followup' AND j.singleton_key=s.id::text||':'||s.schedule_revision::text
      AND j.data=jsonb_build_object('scheduleId',s.id,'scheduleRevision',s.schedule_revision)
      AND j.state IN ('created','retry','active');
  effects:=jsonb_build_array(jsonb_build_object('type','MAINTENANCE','id',maintenance.id,'version',1,'effect','CREATED'));
  UPDATE app.caregiver_case_review_proofs p SET effects=maintenance_command.effects,
    decision=p.decision||jsonb_build_object('receipt',receipt,'caseEventId',case_event_id,'auditEventId',audit_event_id) WHERE nonce=proof_nonce AND history_settled AND consumed;
  IF NOT FOUND THEN RAISE EXCEPTION 'MAINTENANCE_MISSING_PROOF' USING ERRCODE='23514'; END IF;
  INSERT INTO public.case_events(id,family_id,case_id,actor_account_id,event_type,metadata,occurred_at)
    VALUES(case_event_id,kase.family_id,kase.id,public.app_account_id(),'CASE_ENTERED_MAINTENANCE',
      jsonb_build_object('fromPhase','REVIEW','toPhase',next_phase,'version',kase.version+1,'maintenanceId',maintenance.id),issued);
  INSERT INTO public.business_audit_events(id,family_id,actor_account_id,event_type,resource_type,resource_id,metadata)
    VALUES(audit_event_id,kase.family_id,public.app_account_id(),'CAREGIVER_MAINTENANCE_ENTERED','CASE',kase.id,
      jsonb_build_object('reviewId',opened.review_id,'reviewVersion',2,'planVersionId',plan.id,'planVersion',plan.version,
        'planContentHash',plan.content_hash,'fromPhase','REVIEW','toPhase',next_phase,'caseVersion',kase.version+1,
        'nextAction','MAINTENANCE','effects',effects));
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_COMPLETION_AUDIT_WRITE_MISMATCH' USING ERRCODE='P4R09'; END IF;
  IF (envelope->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_SESSION_EXPIRED' USING ERRCODE='P4R01'; END IF;
  IF (envelope->>'expiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_ENVELOPE_EXPIRED' USING ERRCODE='P4R09'; END IF;
  RETURN receipt;
END $function$;
REVOKE ALL ON FUNCTION app.enter_case_maintenance(text,text,bytea,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.enter_case_maintenance(text,text,bytea,text) TO xiaoshuyin_app;

CREATE FUNCTION app.require_maintenance_settlement() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $function$
DECLARE proof app.caregiver_case_review_proofs%ROWTYPE; snapshot jsonb;
BEGIN
  SELECT p.* INTO STRICT proof FROM app.caregiver_case_review_proofs p WHERE p.nonce=NEW.nonce;
  IF NOT proof.history_settled OR NOT proof.consumed OR proof.effects IS NULL OR jsonb_array_length(proof.effects)=0 THEN
    RAISE EXCEPTION 'REVIEW_ATOMIC_COMPLETION_REQUIRED' USING ERRCODE='23514';
  END IF;
  SELECT r.case_overall_completed_snapshot INTO snapshot FROM public.reviews r JOIN public.reviews opened ON opened.review_id=r.review_id AND opened.version=1
    WHERE r.review_id=proof.review_id AND r.version=2 AND r.case_id=proof.case_id AND r.family_id=proof.family_id AND r.reviewer_source=proof.person_id
      AND r.plan_version_id=proof.plan_version_id AND r.plan_version=proof.plan_version AND r.plan_content_hash=proof.plan_content_hash
      AND r.completed_at=proof.issued_at AND opened.completed_at=r.completed_at
      AND encode(sha256(convert_to(r.case_overall_completed_snapshot::text,'UTF8')),'hex')=proof.snapshot_digest;
  IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM public.cases c WHERE c.id=proof.case_id AND c.family_id=proof.family_id
    AND c.version=proof.old_version+1 AND c.phase::text=proof.new_phase AND c.status='OPEN' AND c.is_primary)
    OR NOT EXISTS(SELECT 1 FROM public.idempotency_keys receipt WHERE receipt.actor_account_id=proof.account_id
      AND receipt.command_type='CASE_ENTER_MAINTENANCE' AND receipt.request_hash=proof.request_hash AND receipt.response_status=200
      AND receipt.response_body=proof.decision->'receipt' AND receipt.xmin=pg_current_xact_id()::xid AND encode(sha256(convert_to(to_jsonb(receipt.idempotency_key)::text,'UTF8')),'hex')=proof.idempotency_key_hash) THEN
    RAISE EXCEPTION 'REVIEW_ATOMIC_RECEIPT_REQUIRED' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS(
    SELECT FROM app.case_maintenance_entries m JOIN public.case_events e
      ON e.case_id=m.case_id AND e.family_id=m.family_id AND e.actor_account_id=m.account_id
      AND e.event_type='CASE_ENTERED_MAINTENANCE' AND e.occurred_at=m.entered_at
      AND e.metadata=jsonb_build_object('fromPhase','REVIEW','toPhase','MAINTENANCE','version',m.case_version,'maintenanceId',m.id)
    WHERE m.id::text=proof.decision->'receipt'->>'id' AND m.review_id=proof.review_id AND m.case_id=proof.case_id
      AND m.person_id=proof.person_id AND m.account_id=proof.account_id AND m.family_id=proof.family_id
      AND m.case_version=proof.old_version+1 AND m.plan_version_id=proof.plan_version_id
      AND to_jsonb(m.stable_conditions)=proof.decision#>'{receipt,stableConditions}'
      AND to_jsonb(m.retained_practices)=proof.decision#>'{receipt,retainedPractices}'
      AND to_jsonb(m.relapse_signals)=proof.decision#>'{receipt,relapseSignals}'
      AND to_jsonb(m.reentry_conditions)=proof.decision#>'{receipt,reentryConditions}'
      AND m.checkpoints=ARRAY(SELECT value::timestamptz FROM jsonb_array_elements_text(proof.decision#>'{receipt,checkpoints}'))
      AND m.xmin=pg_current_xact_id()::xid AND e.xmin=pg_current_xact_id()::xid
  ) OR EXISTS(
    SELECT FROM public.case_followup_schedules s WHERE s.plan_version_id=proof.plan_version_id
      AND (s.status='SCHEDULED' OR EXISTS(SELECT FROM pgboss.job j WHERE j.name='caregiver-followup'
        AND j.singleton_key=s.id::text||':'||s.schedule_revision::text AND j.state IN ('created','retry','active')))
  ) THEN RAISE EXCEPTION 'MAINTENANCE_ATOMIC_ENTRY_REQUIRED' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.business_audit_events audit WHERE audit.family_id=proof.family_id
    AND audit.actor_account_id=proof.account_id AND audit.event_type='CAREGIVER_MAINTENANCE_ENTERED'
    AND audit.resource_type='CASE' AND audit.resource_id=proof.case_id AND audit.xmin=pg_current_xact_id()::xid
    AND audit.metadata=jsonb_build_object('reviewId',proof.review_id,'reviewVersion',2,'planVersionId',proof.plan_version_id,
      'planVersion',proof.plan_version,'planContentHash',proof.plan_content_hash,'fromPhase','REVIEW','toPhase',proof.new_phase,
      'caseVersion',proof.old_version+1,'nextAction',proof.action,'effects',proof.effects)) THEN
    RAISE EXCEPTION 'REVIEW_ATOMIC_AUDIT_REQUIRED' USING ERRCODE='P4R09';
  END IF;
  IF proof.session_expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_SESSION_EXPIRED' USING ERRCODE='P4R01'; END IF;
  IF proof.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_ENVELOPE_EXPIRED' USING ERRCODE='P4R09'; END IF;
  PERFORM 1 FROM public.accounts a WHERE a.id=proof.account_id AND a.status='ACTIVE' AND a.session_epoch=proof.session_epoch;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SESSION_EXPIRED' USING ERRCODE='P4R01'; END IF;
  RETURN NULL;
END $function$;
REVOKE ALL ON FUNCTION app.require_maintenance_settlement() FROM PUBLIC,xiaoshuyin_app;
CREATE CONSTRAINT TRIGGER maintenance_requires_atomic_settlement
  AFTER INSERT ON app.caregiver_case_review_proofs DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN(NEW.operation='CASE_ENTER_MAINTENANCE') EXECUTE FUNCTION app.require_maintenance_settlement();

CREATE FUNCTION app.read_case_maintenance(p_key_id text,p_payload text,p_mac bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $function$
DECLARE envelope jsonb; request jsonb; decision jsonb; sources jsonb; refs jsonb;
BEGIN
  envelope:=app.verify_caregiver_case_review_envelope(p_key_id,p_payload,p_mac,'CASE_READ');
  request:=(envelope->>'requestCanonical')::jsonb;
  IF request->>'view' IS DISTINCT FROM 'FULL_HISTORY' OR request ? 'review' THEN
    RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04';
  END IF;
  SELECT p.decision INTO decision FROM app.case_maintenance_entries m
    JOIN public.cases c ON c.id=m.case_id AND c.family_id=m.family_id AND c.version=m.case_version
    JOIN public.plan_versions v ON v.id=m.plan_version_id AND v.case_id=c.id AND v.family_id=c.family_id
    JOIN app.caregiver_case_review_proofs p ON p.review_id=m.review_id AND p.review_version=m.review_version
      AND p.operation='CASE_ENTER_MAINTENANCE' AND p.consumed AND p.history_settled
      AND p.decision->'receipt'->>'id'=m.id::text AND p.plan_version_id=v.id AND p.plan_content_hash=v.content_hash
    WHERE c.status='OPEN' AND c.is_primary AND c.phase='MAINTENANCE' AND v.status='ACTIVE' AND v.review_state='CURRENT'
      AND m.family_id=public.app_family_id() AND m.person_id=public.app_person_id() AND m.account_id=public.app_account_id()
      AND v.owner_person_id=m.person_id AND c.id=(envelope->>'caseId')::uuid AND v.id=(envelope->>'planVersionId')::uuid
    FOR SHARE OF c,v;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  sources:=(decision->>'bindingCanonical')::jsonb->'currentSources';
  SELECT jsonb_agg(entry->'ref' ORDER BY entry->'ref'->>'type',entry->'ref'->>'id') INTO refs FROM jsonb_array_elements(sources) entry;
  IF EXISTS (SELECT FROM jsonb_array_elements(sources) e
      WHERE decision#>'{result,protectiveConditionObservations}' @> jsonb_build_array(e->'ref')
        AND ((e->>'validFrom')::timestamptz>clock_timestamp() OR (e->>'validUntil')::timestamptz<=clock_timestamp()))
    THEN RAISE EXCEPTION 'REVIEW_SOURCE_SCOPE_CHANGED' USING ERRCODE='P4R04'; END IF;
  IF refs IS NULL OR app.caregiver_review_source_index((envelope->>'caseId')::uuid,(envelope->>'planVersionId')::uuid,refs)
      IS DISTINCT FROM sources THEN RAISE EXCEPTION 'REVIEW_SOURCE_SCOPE_CHANGED' USING ERRCODE='P4R04'; END IF;
  IF (envelope->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_SESSION_EXPIRED' USING ERRCODE='P4R01'; END IF;
  IF (envelope->>'expiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'REVIEW_ENVELOPE_EXPIRED' USING ERRCODE='P4R02'; END IF;
  RETURN jsonb_build_object('receipt',decision->'receipt','sourceRefs',
    (decision->>'bindingCanonical')::jsonb#>'{request,sourceRefs}');
END $function$;
REVOKE ALL ON FUNCTION app.read_case_maintenance(text,text,bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_case_maintenance(text,text,bytea) TO xiaoshuyin_app;

CREATE FUNCTION app.guard_maintenance_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $function$
DECLARE event_case uuid; id_field text;
BEGIN
  IF TG_TABLE_NAME='case_events' THEN
    event_case:=NEW.case_id; id_field:='caseEventId';
  ELSE
    event_case:=NEW.resource_id; id_field:='auditEventId';
  END IF;
  IF NOT EXISTS(SELECT FROM app.caregiver_case_review_proofs p
    WHERE p.transaction_id=pg_current_xact_id() AND p.operation='CASE_ENTER_MAINTENANCE'
      AND p.case_id=event_case AND p.family_id=NEW.family_id AND p.account_id=NEW.actor_account_id
      AND p.history_settled AND p.consumed AND p.decision->>id_field=NEW.id::text) THEN
    RAISE EXCEPTION 'MAINTENANCE_EVENT_AUTHORITY_REQUIRED' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $function$;
REVOKE ALL ON FUNCTION app.guard_maintenance_event() FROM PUBLIC,xiaoshuyin_app;
CREATE TRIGGER case_events_maintenance_guard BEFORE INSERT OR UPDATE ON public.case_events
  FOR EACH ROW WHEN(NEW.event_type='CASE_ENTERED_MAINTENANCE') EXECUTE FUNCTION app.guard_maintenance_event();
CREATE TRIGGER business_audit_events_maintenance_guard BEFORE INSERT OR UPDATE ON public.business_audit_events
  FOR EACH ROW WHEN(NEW.event_type='CAREGIVER_MAINTENANCE_ENTERED') EXECUTE FUNCTION app.guard_maintenance_event();
