-- RD-01. No historical backfill. Only the verified first writer can insert.
CREATE TABLE app.definition_creation (
  definition_id uuid PRIMARY KEY REFERENCES public.intervention_definitions(id),
  author_account uuid NOT NULL REFERENCES public.accounts(id),
  author_person uuid NOT NULL,
  assignment_id uuid NOT NULL REFERENCES public.staff_assignments(id),
  command jsonb NOT NULL
);
CREATE UNIQUE INDEX definition_creation_transaction ON app.definition_creation ((command->>'transactionId'));
CREATE TABLE app.definition_publication (
  definition_id uuid PRIMARY KEY REFERENCES app.definition_creation(definition_id),
  version_id uuid UNIQUE NOT NULL REFERENCES public.professional_knowledge_versions(id),
  xid xid8 UNIQUE NOT NULL,
  decision jsonb NOT NULL,
  decision_hash bytea NOT NULL CHECK (octet_length(decision_hash)=32),
  completed boolean NOT NULL DEFAULT false
);
-- Private append-only transition audit, distinct from application-writable audit types.
CREATE TABLE app.definition_transition (
  definition_id uuid PRIMARY KEY REFERENCES app.definition_publication(definition_id),
  version_id uuid UNIQUE NOT NULL,
  actor_account uuid NOT NULL,
  review_id uuid NOT NULL,
  proof_ref text NOT NULL,
  previous_revision integer NOT NULL,
  current_revision integer NOT NULL CHECK(current_revision=previous_revision+1)
);
REVOKE ALL ON app.definition_creation,app.definition_publication,app.definition_transition
  FROM PUBLIC,xiaoshuyin_app;

CREATE POLICY rd_creator_staff ON public.staff_assignments FOR SELECT TO xiaoshuyin_migrator
 USING (public.app_current_purpose()='SELF_IDENTITY' AND account_id=public.app_account_id()
        AND person_id=public.app_person_id() AND capability='PROFESSIONAL_REVIEW' AND scope_type='GLOBAL');
CREATE POLICY rd_creator_definition ON public.intervention_definitions FOR SELECT TO xiaoshuyin_migrator
 USING (public.app_current_purpose()='SELF_IDENTITY' AND created_by_person_id=public.app_person_id());
CREATE POLICY rd_convert ON public.intervention_definitions FOR UPDATE TO xiaoshuyin_migrator
 USING (definition_state='CANDIDATE' AND app.professional_review_authorized())
 WITH CHECK (definition_state='CURRENT' AND app.professional_review_authorized());
CREATE POLICY rd_review_read ON public.professional_knowledge_review_evidence FOR SELECT TO xiaoshuyin_migrator
 USING (app.professional_review_authorized());
CREATE POLICY rd_approval_read ON public.professional_knowledge_approval_evidence FOR SELECT TO xiaoshuyin_migrator
 USING (app.professional_review_authorized());
CREATE POLICY rd_release_read ON public.business_audit_events FOR SELECT TO xiaoshuyin_migrator
 USING (app.professional_review_authorized() AND actor_account_id=public.app_account_id()
        AND resource_type='PROFESSIONAL_KNOWLEDGE' AND event_type='PROFESSIONAL_KNOWLEDGE_RELEASED');

-- The original 016 audit remains private to the creator. Never expose it to
-- a reviewer. The definer can only check it in its creation transaction.
CREATE POLICY rd_creator_audit ON public.business_audit_events FOR SELECT TO xiaoshuyin_migrator
 USING (public.app_current_purpose()='SELF_IDENTITY' AND actor_account_id=public.app_account_id()
    AND resource_type='INTERVENTION_DEFINITION' AND event_type IN
      ('INTERVENTION_DEFINITION_CANDIDATE_CREATED','INTERVENTION_DEFINITION_SUCCESSOR_CREATED'));
CREATE POLICY rd_creator_receipt ON public.idempotency_keys FOR SELECT TO xiaoshuyin_migrator
 USING (public.app_current_purpose()='SELF_IDENTITY' AND actor_account_id=public.app_account_id()
    AND command_type IN ('INTERVENTION_DEFINITION_CREATE','INTERVENTION_DEFINITION_SUCCESSOR_CREATE'));

CREATE FUNCTION app.check_definition_creation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE
  first_version boolean := NEW.command->>'operation'='DEFINITION_CREATE';
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.business_audit_events b JOIN public.idempotency_keys k
      ON k.actor_account_id=b.actor_account_id
    WHERE b.resource_id=NEW.definition_id AND b.actor_account_id=NEW.author_account
      AND b.xmin=pg_current_xact_id()::xid AND k.xmin=b.xmin
      AND b.resource_type='INTERVENTION_DEFINITION'
      AND b.metadata->>'staffAssignmentRef'=NEW.assignment_id::text
      AND b.metadata->>'qualificationRef'=NEW.command#>>'{evidence,qualificationRef}'
      AND b.event_type=CASE WHEN first_version THEN 'INTERVENTION_DEFINITION_CANDIDATE_CREATED'
        ELSE 'INTERVENTION_DEFINITION_SUCCESSOR_CREATED' END
      AND k.command_type=CASE WHEN first_version THEN 'INTERVENTION_DEFINITION_CREATE'
        ELSE 'INTERVENTION_DEFINITION_SUCCESSOR_CREATE' END
      AND k.response_status=201 AND k.response_body->>'id'=NEW.definition_id::text
      AND k.request_hash=NEW.command->>'requestHash'
      AND encode(sha256(convert_to(to_jsonb(k.idempotency_key)::text,'UTF8')),'hex')=NEW.command->>'idempotencyKeyHash'
  ) OR app.validate_professional_review_assignment(NEW.assignment_id,NEW.author_account,NEW.author_person) IS NOT TRUE
    OR clock_timestamp()>=(NEW.command->>'issuedAt')::timestamptz+interval '30 seconds'
  THEN RAISE EXCEPTION 'DEFINITION_CREATION_INCOMPLETE'; END IF;
  RETURN NULL;
END
$body$;
REVOKE ALL ON FUNCTION app.check_definition_creation() FROM PUBLIC,xiaoshuyin_app;
CREATE CONSTRAINT TRIGGER rd_creation_complete AFTER INSERT ON app.definition_creation
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_definition_creation();

CREATE FUNCTION app.read_definition_creation(p_version uuid) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
  SELECT c.command - ARRAY['transactionId','issuedAt','authorityClockOffsetMs','protocol'] FROM public.professional_knowledge_versions v
    JOIN app.definition_creation c ON c.definition_id::text=v.scope_metadata#>>'{interventionDefinitionRef,definitionId}'
   WHERE v.id=p_version AND v.lifecycle_status='CANDIDATE' AND app.professional_review_authorized()
     AND session_user='xiaoshuyin_app' FOR UPDATE OF v
$body$;
REVOKE ALL ON FUNCTION app.read_definition_creation(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_definition_creation(uuid) TO xiaoshuyin_app;

CREATE FUNCTION app.check_definition_publication() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE
  c jsonb := NEW.decision;
  e jsonb := c->'evidence';
  r jsonb := e->'conversion';
  t jsonb := c->'target';
  n timestamptz;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM app.definition_publication p
      JOIN app.definition_transition a ON a.definition_id=p.definition_id AND a.version_id=p.version_id
      JOIN public.intervention_definitions d ON d.id=p.definition_id
      JOIN public.professional_knowledge_versions v ON v.id=p.version_id
      JOIN public.professional_knowledge_approval_evidence h ON h.knowledge_version_id=v.id
      JOIN public.business_audit_events b ON b.resource_id=v.id AND b.actor_account_id=a.actor_account
      JOIN public.idempotency_keys k ON k.actor_account_id=a.actor_account
    WHERE p.definition_id=NEW.definition_id AND p.xid=pg_current_xact_id() AND p.completed
      AND p.decision=c AND a.actor_account=public.app_account_id() AND c->>'personId'=public.app_person_id()::text
      AND a.review_id::text=r->>'reviewId' AND a.proof_ref=e->>'approvalProofRef'
      AND d.definition_state='CURRENT' AND d.revision=a.current_revision
      AND v.lifecycle_status='PUBLISHED' AND v.revision=(t->>'revision')::integer+1
      AND v.effective_from=(c->>'publicationEffectiveFrom')::timestamptz
      AND h.approval_proof_ref=a.proof_ref AND h.semantic_binding_hash=t->>'semanticBindingHash'
      AND b.event_type='PROFESSIONAL_KNOWLEDGE_RELEASED' AND b.resource_type='PROFESSIONAL_KNOWLEDGE'
      AND k.command_type='PROFESSIONAL_KNOWLEDGE_RELEASE' AND k.request_hash=c->>'requestHash'
      AND encode(sha256(convert_to(to_jsonb(k.idempotency_key)::text,'UTF8')),'hex')=c->>'idempotencyKeyHash'
      AND k.response_status=200 AND k.response_body=jsonb_build_object(
        'versionId',v.id,'revision',v.revision,'lifecycleStatus','PUBLISHED')
      AND k.xmin=pg_current_xact_id()::xid AND b.xmin=k.xmin AND h.xmin=k.xmin
  ) THEN RAISE EXCEPTION 'DEFINITION_PUBLICATION_INCOMPLETE'; END IF;
  IF app.professional_review_authorized() IS NOT TRUE
     OR (c->>'assignmentId') IS DISTINCT FROM current_setting('app.professional_review_assignment_id',true)
     OR NOT app.lock_professional_review_assignment_target((r->>'assignmentRef')::uuid,
         (r->>'accountId')::uuid,(r->>'personId')::uuid)
     OR NOT app.lock_professional_review_assignment_target((e->>'staffAssignmentRef')::uuid,
         (e->>'reviewerAccountId')::uuid,(e->>'reviewerPersonId')::uuid)
  THEN RAISE EXCEPTION 'PROFESSIONAL_REVIEW_TARGET_AUTHORITY_REQUIRED' USING ERRCODE='42501'; END IF;
  n := clock_timestamp();
  IF n>=(e->>'effectiveTo')::timestamptz THEN
    RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_COMMIT_APPROVAL_INVALID' USING ERRCODE='42501';
  END IF;
  IF n>=(NEW.decision->>'issuedAt')::timestamptz+interval '30 seconds'
     OR n>=(c->>'qualificationValidTo')::timestamptz
     OR n>=(r->>'validTo')::timestamptz
  THEN RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_COMMIT_QUALIFICATION_INVALID' USING ERRCODE='42501'; END IF;
  RETURN NULL;
END
$body$;
REVOKE ALL ON FUNCTION app.check_definition_publication() FROM PUBLIC,xiaoshuyin_app;
CREATE CONSTRAINT TRIGGER rd_publication_complete AFTER INSERT ON app.definition_publication
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_definition_publication();
-- Preserve 025 immutable fields and terminal transitions.


CREATE OR REPLACE FUNCTION app.guard_intervention_definition_immutable_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
  IF ROW(
      NEW.id,
      NEW.scene_id, NEW.intervention_code, NEW.version, NEW.content_hash,
      NEW.target_problem_or_mechanism, NEW.formulation_dependencies,
      NEW.supporting_evidence_requirements, NEW.applicable_conditions,
      NEW.exclusion_or_contraindication_conditions, NEW.age_and_development_scope,
      NEW.rationale, NEW.intervention_steps, NEW.participation_and_consent_requirements,
      NEW.baseline_and_observation, NEW.expected_observable_change,
      NEW.burden_and_barriers, NEW.adverse_or_worsening_signals,
      NEW.review_window_and_criteria, NEW.stop_reassess_safety_referral_conditions,
      NEW.allowed_combinations, NEW.conflicting_interventions,
      NEW.professional_source_refs, NEW.supersedes_id, NEW.created_by_person_id,
      NEW.created_at
    ) IS DISTINCT FROM ROW(
      OLD.id,
      OLD.scene_id, OLD.intervention_code, OLD.version, OLD.content_hash,
      OLD.target_problem_or_mechanism, OLD.formulation_dependencies,
      OLD.supporting_evidence_requirements, OLD.applicable_conditions,
      OLD.exclusion_or_contraindication_conditions, OLD.age_and_development_scope,
      OLD.rationale, OLD.intervention_steps, OLD.participation_and_consent_requirements,
      OLD.baseline_and_observation, OLD.expected_observable_change,
      OLD.burden_and_barriers, OLD.adverse_or_worsening_signals,
      OLD.review_window_and_criteria, OLD.stop_reassess_safety_referral_conditions,
      OLD.allowed_combinations, OLD.conflicting_interventions,
      OLD.professional_source_refs, OLD.supersedes_id, OLD.created_by_person_id,
      OLD.created_at
    ) THEN
    RAISE EXCEPTION 'INTERVENTION_DEFINITION_IMMUTABLE' USING ERRCODE='23514';
  END IF;

  IF NEW.revision <> OLD.revision + 1 THEN
    RAISE EXCEPTION 'INTERVENTION_DEFINITION_STALE_REVISION' USING ERRCODE='40001';
  END IF;

  IF OLD.definition_state IN ('SUPERSEDED','RETIRED') THEN
    RAISE EXCEPTION 'INTERVENTION_DEFINITION_TERMINAL' USING ERRCODE='23514';
  END IF;

  IF current_user='xiaoshuyin_migrator' AND OLD.definition_state='CANDIDATE'
     AND NEW.definition_state='CURRENT' AND NEW.superseded_at IS NOT DISTINCT FROM OLD.superseded_at
     AND NEW.retired_at IS NOT DISTINCT FROM OLD.retired_at THEN
    IF EXISTS (SELECT 1 FROM app.definition_publication p WHERE p.definition_id=OLD.id
       AND p.xid=pg_current_xact_id() AND NOT p.completed
       AND (p.decision#>>'{evidence,conversion,revision}')::integer=OLD.revision)
    THEN RETURN NEW; END IF;
  END IF;
  IF NEW.definition_state NOT IN ('SUPERSEDED','RETIRED')
     OR NEW.definition_state = OLD.definition_state THEN
    RAISE EXCEPTION 'INTERVENTION_DEFINITION_INVALID_TRANSITION' USING ERRCODE='23514';
  END IF;

  RETURN NEW;
END
$function$;

-- Extend the 051 envelope only after MAC verification.
CREATE OR REPLACE FUNCTION app.commit_professional_knowledge(p_key_id text, p_payload text, p_mac bytea)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  conversion jsonb;
  definition public.intervention_definitions%ROWTYPE;
  signed_decision jsonb;
  signing_key bytea;
  crypto_schema name;
  expected_mac bytea;
  difference integer := 0;
  command jsonb;
  target jsonb;
  evidence jsonb;
  effective_time timestamptz;
  authority_clock_offset interval;
  qualification_expires_at timestamptz;
  approval_expires_at timestamptz;
  committed_revision integer;
  issued_at timestamptz;
  db_now timestamptz;
  target_version public.professional_knowledge_versions%ROWTYPE;
  target_knowledge_key text;
BEGIN
  IF session_user <> 'xiaoshuyin_app'
     OR p_key_id IS NULL OR p_key_id !~ '^[a-zA-Z0-9_-]{1,64}$'
     OR p_payload IS NULL OR octet_length(p_payload) > 65536
     OR octet_length(p_mac) IS DISTINCT FROM 32 THEN
    RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_TRUSTED_COMMIT_REQUIRED' USING ERRCODE = '42501';
  END IF;

  SELECT secret INTO signing_key
    FROM app.professional_knowledge_commit_keys
   WHERE key_id = p_key_id AND (accept_until IS NULL OR accept_until > clock_timestamp())
   FOR SHARE;

  -- pgcrypto can already be installed in an administrator-owned schema.
  SELECT n.nspname INTO crypto_schema
    FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
   WHERE e.extname = 'pgcrypto'
     AND NOT has_schema_privilege('xiaoshuyin_app', n.oid, 'CREATE');

  IF signing_key IS NULL OR crypto_schema IS NULL THEN
    RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_TRUSTED_COMMIT_REQUIRED' USING ERRCODE = '42501';
  END IF;

  EXECUTE format('SELECT %I.hmac($1, $2, $3)', crypto_schema)
    INTO expected_mac USING convert_to(p_key_id || ':' || p_payload, 'UTF8'), signing_key, 'sha256'::text;

  -- Compare every byte, irrespective of where a mismatch first occurs.
  FOR byte_index IN 0..31 LOOP
    difference := difference | (get_byte(expected_mac, byte_index) # get_byte(p_mac, byte_index));
  END LOOP;
  IF difference IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_TRUSTED_COMMIT_REQUIRED' USING ERRCODE = '42501';
  END IF;

  command := p_payload::jsonb;
  target := command -> 'target';
  evidence := command -> 'evidence';
  issued_at := (command ->> 'issuedAt')::timestamptz;
  db_now := clock_timestamp();
  authority_clock_offset := (command ->> 'authorityClockOffsetMs')::bigint * interval '1 millisecond';

  IF command ->> 'protocol' IS DISTINCT FROM 'xiaoshuyin.professional-knowledge.commit.v1'
     OR (command ->> 'operation' IN (
       'PROFESSIONAL_KNOWLEDGE_REVIEW_RECORD', 'PROFESSIONAL_KNOWLEDGE_RELEASE',
       'DEFINITION_CREATE','DEFINITION_SUCCESSOR','DEFINITION_PREPARE','DEFINITION_COMPLETE'
     )) IS NOT TRUE
     OR command ->> 'transactionId' IS DISTINCT FROM pg_current_xact_id()::text
     OR command ->> 'accountId' IS DISTINCT FROM public.app_account_id()::text
     OR command ->> 'personId' IS DISTINCT FROM public.app_person_id()::text
     OR (command ->> 'requestHash' ~ '^[a-f0-9]{64}$') IS NOT TRUE
     OR (command ->> 'idempotencyKeyHash' ~ '^[a-f0-9]{64}$') IS NOT TRUE
     OR (issued_at <= db_now AND db_now < issued_at + interval '30 seconds') IS NOT TRUE
     OR authority_clock_offset IS NULL THEN
    RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
  END IF;

  IF command->>'operation' IN ('DEFINITION_CREATE','DEFINITION_SUCCESSOR') THEN
    IF public.app_current_purpose() IS DISTINCT FROM 'SELF_IDENTITY'
       OR app.validate_professional_review_assignment((command->>'assignmentId')::uuid,
          public.app_account_id(),public.app_person_id()) IS NOT TRUE
       OR nullif(btrim(evidence->>'qualificationRef'),'') IS NULL
       OR (command->>'authorityClockOffsetMs')::bigint IS DISTINCT FROM 0
       OR (target->>'sourceHash' ~ '^[a-f0-9]{64}$') IS NOT TRUE
    THEN RAISE EXCEPTION 'DEFINITION_CREATOR_INVALID' USING ERRCODE='42501'; END IF;
    INSERT INTO app.definition_creation(definition_id,author_account,author_person,assignment_id,command)
      SELECT d.id,public.app_account_id(),d.created_by_person_id,(command->>'assignmentId')::uuid,command
      FROM public.intervention_definitions d WHERE d.id::text=target->>'id'
       AND d.xmin=pg_current_xact_id()::xid AND d.definition_state='CANDIDATE' AND d.revision=1
       AND d.created_by_person_id=public.app_person_id()
       AND d.scene_id=target->>'sceneId' AND d.intervention_code=target->>'interventionCode'
       AND d.version=(target->>'version')::integer AND d.revision=(target->>'revision')::integer
       AND d.content_hash=target->>'contentHash' AND d.supersedes_id::text IS NOT DISTINCT FROM target->>'supersedesId'
       AND (d.supersedes_id IS NULL)=(command->>'operation'='DEFINITION_CREATE');
    IF NOT FOUND OR clock_timestamp()>=issued_at+interval '30 seconds' THEN RAISE EXCEPTION 'DEFINITION_CREATION_MISMATCH' USING ERRCODE='42501'; END IF;
    RETURN 1;
  END IF;

  IF app.professional_review_authorized() IS NOT TRUE
     OR command->>'assignmentId' IS DISTINCT FROM current_setting('app.professional_review_assignment_id',true)
  THEN RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_TRUSTED_COMMIT_REQUIRED' USING ERRCODE='42501'; END IF;

  SELECT * INTO target_version
    FROM public.professional_knowledge_versions
   WHERE id = (target ->> 'versionId')::uuid FOR UPDATE;
  IF NOT FOUND OR target_version.revision IS DISTINCT FROM (target ->> 'revision')::integer THEN
    RETURN NULL;
  END IF;
  SELECT knowledge_key INTO target_knowledge_key
    FROM public.professional_knowledge_items WHERE id = target_version.knowledge_id;

  IF target ->> 'knowledgeId' IS DISTINCT FROM target_version.knowledge_id::text
     OR target ->> 'knowledgeKey' IS DISTINCT FROM target_knowledge_key
     OR target ->> 'semanticVersion' IS DISTINCT FROM target_version.semantic_version
     OR target ->> 'contentHash' IS DISTINCT FROM target_version.content_hash
     OR target ->> 'sourceSetHash' IS DISTINCT FROM target_version.source_set_hash
     OR target -> 'scope' IS DISTINCT FROM target_version.scope_metadata
     OR (target ->> 'semanticBindingHash' ~ '^[a-f0-9]{64}$') IS NOT TRUE THEN
    RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
  END IF;

  -- Read the wall clock after acquiring the version lock. Any verification
  -- delay since the independent authority check counts against its window.
  db_now := clock_timestamp();
  IF db_now >= issued_at + interval '30 seconds' THEN
    RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
  END IF;
  effective_time := db_now + authority_clock_offset;
  qualification_expires_at := (command ->> 'qualificationValidTo')::timestamptz;
  IF ((command ->> 'qualificationValidFrom')::timestamptz <= effective_time) IS NOT TRUE
     OR qualification_expires_at <= effective_time THEN
    RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_COMMIT_QUALIFICATION_INVALID' USING ERRCODE = '42501';
  END IF;

  CASE command ->> 'operation'
    WHEN 'PROFESSIONAL_KNOWLEDGE_REVIEW_RECORD' THEN
      IF ((evidence ->> 'reviewedAt')::timestamptz <= effective_time) IS NOT TRUE THEN
        RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
      END IF;
      committed_revision := app.commit_professional_knowledge_review(
        target_version.id, target_version.revision,
        evidence ->> 'reviewerIdentity', evidence ->> 'qualificationRef',
        evidence ->> 'reviewOutcome', evidence ->> 'reviewReasonCode',
        (evidence ->> 'reviewedAt')::timestamptz,
        evidence ->> 'nextReviewState', evidence ->> 'nextValidityState'
      );
    WHEN 'PROFESSIONAL_KNOWLEDGE_RELEASE','DEFINITION_PREPARE','DEFINITION_COMPLETE' THEN
      IF evidence ->> 'semanticBindingHash' IS DISTINCT FROM target ->> 'semanticBindingHash'
         OR evidence -> 'professionalContentPackageRef' IS DISTINCT FROM
              coalesce(target_version.scope_metadata -> 'professionalContentPackageRef', 'null'::jsonb) THEN
        RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
      END IF;
      approval_expires_at := (evidence ->> 'effectiveTo')::timestamptz;
      IF ((evidence ->> 'reviewedAt')::timestamptz <= effective_time) IS NOT TRUE
         OR ((evidence ->> 'effectiveFrom')::timestamptz <= effective_time) IS NOT TRUE
         OR approval_expires_at <= effective_time
         OR approval_expires_at <= (command ->> 'publicationEffectiveFrom')::timestamptz THEN
        RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_COMMIT_APPROVAL_INVALID' USING ERRCODE = '42501';
      END IF;
      IF command->>'operation'='PROFESSIONAL_KNOWLEDGE_RELEASE' THEN
        IF EXISTS(SELECT 1 FROM app.definition_publication WHERE xid=pg_current_xact_id())
        THEN RAISE EXCEPTION 'DEFINITION_COMPLETION_REQUIRED'; END IF;
      ELSE
        conversion := evidence->'conversion';
        signed_decision := command-'issuedAt'-'operation';
        SELECT * INTO STRICT definition FROM public.intervention_definitions d
          WHERE d.id::text=target_version.scope_metadata#>>'{interventionDefinitionRef,definitionId}';
        IF (authority_clock_offset=interval '0' AND target_version.lifecycle_status='CANDIDATE'
            AND target_version.review_state='CURRENT' AND target_version.validity_state='VALID'
            AND definition.content_hash=target_version.scope_metadata#>>'{interventionDefinitionRef,contentHash}'
            AND definition.version=(target_version.scope_metadata#>>'{interventionDefinitionRef,definitionVersion}')::integer
            AND definition.scene_id=target_version.scope_metadata->>'sceneCode'
            AND conversion->>'creationHash' ~ '^[a-f0-9]{64}$'
            AND conversion->>'proofHash' ~ '^[a-f0-9]{64}$'
            AND (conversion->>'validFrom')::timestamptz<=db_now
            AND EXISTS (SELECT 1 FROM app.definition_creation c
              JOIN public.professional_knowledge_review_evidence r ON r.knowledge_version_id=target_version.id
              WHERE c.definition_id=definition.id AND r.review_outcome='REVIEWED'
               AND r.reviewed_revision+1=target_version.revision AND r.content_hash=target_version.content_hash
               AND r.source_set_hash=target_version.source_set_hash AND r.id::text=conversion->>'reviewId'
               AND r.reviewer_account_id::text=conversion->>'accountId'
               AND r.reviewer_person_id::text=conversion->>'personId'
               AND r.staff_assignment_ref::text=conversion->>'assignmentRef'
               AND r.qualification_ref=conversion->>'qualificationRef'
               AND r.reviewer_identity=conversion->>'reviewerIdentity'
               AND r.reviewer_account_id NOT IN (c.author_account,target_version.created_by_account_id)
               AND r.reviewer_person_id NOT IN (c.author_person,target_version.created_by_person_id)
               AND (evidence->>'reviewerAccountId')::uuid NOT IN (c.author_account,target_version.created_by_account_id)
               AND (evidence->>'reviewerPersonId')::uuid NOT IN (c.author_person,target_version.created_by_person_id))
           ) IS NOT TRUE
        THEN RAISE EXCEPTION 'DEFINITION_REVIEW_INVALID' USING ERRCODE='42501'; END IF;
        -- The substantive reviewer's qualification can expire independently
        -- of the approver's. Both phases use the existing denial audit path.
        IF (conversion->>'validTo')::timestamptz <= db_now THEN
          RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_COMMIT_QUALIFICATION_INVALID' USING ERRCODE='42501';
        END IF;
        IF command->>'operation'='DEFINITION_PREPARE' THEN
          INSERT INTO app.definition_publication(definition_id,version_id,xid,decision,decision_hash)
            VALUES(definition.id,target_version.id,pg_current_xact_id(),command,sha256(convert_to(signed_decision::text,'UTF8')));
          UPDATE public.intervention_definitions SET definition_state='CURRENT',revision=revision+1
            WHERE id=definition.id AND revision=(conversion->>'revision')::integer AND definition_state='CANDIDATE';
          IF NOT FOUND THEN RAISE EXCEPTION 'DEFINITION_PREPARE_FAILED'; END IF;
          RETURN definition.revision+1;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM app.definition_publication p WHERE p.definition_id=definition.id
           AND p.version_id=target_version.id AND p.xid=pg_current_xact_id() AND NOT p.completed
           AND p.decision_hash=sha256(convert_to(signed_decision::text,'UTF8'))
           AND p.decision-'issuedAt'-'operation'=signed_decision AND definition.definition_state='CURRENT'
           AND definition.revision=(conversion->>'revision')::integer+1)
        THEN RAISE EXCEPTION 'DEFINITION_DECISION_MISMATCH'; END IF;
      END IF;
      committed_revision := app.commit_professional_knowledge_release(
        target_version.id, target_version.revision,
        (command ->> 'publicationEffectiveFrom')::timestamptz, evidence
      );
      IF command->>'operation'='DEFINITION_COMPLETE' THEN
        IF committed_revision IS DISTINCT FROM target_version.revision+1 THEN RAISE EXCEPTION 'DEFINITION_RELEASE_FAILED'; END IF;
        INSERT INTO app.definition_transition VALUES(definition.id,target_version.id,public.app_account_id(),
          (conversion->>'reviewId')::uuid,evidence->>'approvalProofRef',definition.revision-1,definition.revision);
        UPDATE app.definition_publication SET completed=true WHERE definition_id=definition.id AND NOT completed;
        IF NOT FOUND THEN RAISE EXCEPTION 'DEFINITION_COMPLETION_FAILED'; END IF;
      END IF;
    ELSE
      RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
  END CASE;

  -- The existing writer may wait on database constraints. An expired
  -- decision here rolls back its evidence, state change and success audit.
  db_now := clock_timestamp();
  effective_time := db_now + authority_clock_offset;
  IF qualification_expires_at <= effective_time THEN
    RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_COMMIT_QUALIFICATION_INVALID' USING ERRCODE = '42501';
  END IF;
  IF approval_expires_at <= effective_time THEN
    RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_COMMIT_APPROVAL_INVALID' USING ERRCODE = '42501';
  END IF;
  IF db_now >= issued_at + interval '30 seconds' THEN
    RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
  END IF;
  RETURN committed_revision;
END
$function$;

REVOKE ALL ON FUNCTION app.commit_professional_knowledge(text, text, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.commit_professional_knowledge(text, text, bytea) TO xiaoshuyin_app;
