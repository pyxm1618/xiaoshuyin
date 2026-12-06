-- Slice 17: exact protected publication use for an authorized family RC transaction.
CREATE POLICY professional_publication_use_read
  ON public.professional_knowledge_versions
  FOR SELECT TO xiaoshuyin_migrator
  USING (
    session_user = 'xiaoshuyin_app'
    AND public.app_current_purpose() IN ('FAMILY_MANAGEMENT', 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION')
    AND public.app_account_id() IS NOT NULL
    AND public.app_person_id() IS NOT NULL
    AND public.app_family_id() IS NOT NULL
    AND lifecycle_status = 'PUBLISHED' AND review_state = 'CURRENT' AND validity_state = 'VALID'
    AND effective_from <= clock_timestamp()
    AND (effective_to IS NULL OR effective_to > clock_timestamp())
  );

-- SELECT FOR SHARE also needs UPDATE visibility. The restrictive check
-- prevents an existing permissive policy from authorizing a family write.
CREATE POLICY professional_publication_use_lock
  ON public.professional_knowledge_versions
  FOR UPDATE TO xiaoshuyin_migrator
  USING (
    session_user = 'xiaoshuyin_app'
    AND public.app_current_purpose() IN ('FAMILY_MANAGEMENT', 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION')
    AND public.app_account_id() IS NOT NULL
    AND public.app_person_id() IS NOT NULL
    AND public.app_family_id() IS NOT NULL
    AND lifecycle_status = 'PUBLISHED' AND review_state = 'CURRENT' AND validity_state = 'VALID'
    AND effective_from <= clock_timestamp()
    AND (effective_to IS NULL OR effective_to > clock_timestamp())
  )
  WITH CHECK (false);

CREATE POLICY professional_publication_use_no_write
  ON public.professional_knowledge_versions AS RESTRICTIVE
  FOR UPDATE TO xiaoshuyin_migrator
  WITH CHECK (
    public.app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT'
    AND public.app_current_purpose() IS DISTINCT FROM 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION'
  );

CREATE POLICY professional_publication_use_evidence_read
  ON public.professional_knowledge_approval_evidence
  FOR SELECT TO xiaoshuyin_migrator
  USING (
    session_user = 'xiaoshuyin_app'
    AND public.app_current_purpose() = 'FAMILY_MANAGEMENT'
    AND semantic_binding_hash IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.professional_knowledge_versions version
      WHERE version.id = knowledge_version_id
        AND version.content_hash = professional_knowledge_approval_evidence.content_hash
        AND version.source_set_hash = professional_knowledge_approval_evidence.source_set_hash
    )
  );

CREATE POLICY professional_publication_use_staff_read
  ON public.staff_assignments
  FOR SELECT TO xiaoshuyin_migrator
  USING (
    session_user = 'xiaoshuyin_app'
    AND public.app_current_purpose() = 'FAMILY_MANAGEMENT'
    AND capability = 'PROFESSIONAL_REVIEW' AND scope_type = 'GLOBAL'
    AND EXISTS (
      SELECT 1 FROM public.professional_knowledge_approval_evidence evidence
      WHERE evidence.staff_assignment_ref = staff_assignments.id
        AND evidence.reviewer_account_id = staff_assignments.account_id
        AND evidence.reviewer_person_id = staff_assignments.person_id
    )
  );

-- Private, invoker-context predicates shared by the two fixed entry points.
CREATE FUNCTION app.is_professional_publication_use_context(binding jsonb)
RETURNS boolean
LANGUAGE sql VOLATILE
SET search_path = pg_catalog, pg_temp
RETURN session_user = 'xiaoshuyin_app'
  AND current_setting('transaction_isolation') = 'read committed'
  AND public.app_current_purpose() IN ('FAMILY_MANAGEMENT', 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION')
  AND public.app_current_purpose() = binding->>'purpose'
  AND public.app_account_id() = (binding->>'accountId')::uuid
  AND public.app_person_id() = (binding->>'personId')::uuid
  AND public.app_family_id() = (binding->>'familyId')::uuid
  AND EXISTS (
    SELECT 1
    FROM public.cases case_row
    JOIN public.families family ON family.id = case_row.family_id
    JOIN public.family_members member ON member.family_id = family.id
    JOIN public.persons person ON person.id = member.person_id
    JOIN public.accounts account ON account.id = person.account_id
    WHERE case_row.id = (binding->>'caseId')::uuid
      AND case_row.family_id = public.app_family_id()
      AND family.created_by_person_id = person.id
      AND person.id = public.app_person_id()
      AND account.id = public.app_account_id()
      AND account.status = 'ACTIVE'
      AND (public.app_current_purpose() = 'FAMILY_MANAGEMENT' OR case_row.status = 'OPEN')
  );

REVOKE ALL ON FUNCTION app.is_professional_publication_use_context(jsonb)
  FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION app.read_exact_professional_publication_use(binding jsonb)
RETURNS TABLE (reviewer_account_id uuid, reviewer_person_id uuid, assignment_id uuid, valid_until timestamptz)
LANGUAGE sql VOLATILE
SET search_path = pg_catalog, pg_temp
AS $function$
  WITH publication AS MATERIALIZED (
    SELECT version.id, version.effective_to
    FROM public.professional_knowledge_versions version
    WHERE version.id = (binding->>'versionId')::uuid
      AND version.revision = (binding->>'revision')::integer
      AND version.knowledge_id = (binding#>>'{proof,knowledgeId}')::uuid
      AND version.semantic_version = binding#>>'{proof,semanticVersion}'
      AND version.content_hash = binding#>>'{proof,contentHash}'
      AND version.source_set_hash = binding#>>'{proof,sourceSetHash}'
      AND version.lifecycle_status = 'PUBLISHED' AND version.review_state = 'CURRENT'
      AND version.validity_state = 'VALID'
      AND version.effective_from <= clock_timestamp()
      AND (version.effective_to IS NULL OR version.effective_to > clock_timestamp())
      AND coalesce(nullif(version.scope_metadata->'professionalContentPackageRef', 'null'::jsonb), 'null'::jsonb)
        = coalesce(binding#>'{proof,professionalContentPackageRef}', 'null'::jsonb)
  ), evidence_rows AS MATERIALIZED (
    SELECT evidence.*, publication.effective_to AS publication_end
    FROM publication
    JOIN public.professional_knowledge_approval_evidence evidence ON evidence.knowledge_version_id = publication.id
  )
  SELECT evidence.reviewer_account_id, evidence.reviewer_person_id, evidence.staff_assignment_ref,
         least(evidence.publication_end, evidence.effective_to)
  FROM evidence_rows evidence
  WHERE (SELECT count(*) FROM evidence_rows) = 1
    AND evidence.approval_proof_ref = binding#>>'{proof,proofId}'
    AND evidence.semantic_binding_hash = binding#>>'{proof,semanticBindingHash}'
    AND evidence.content_hash = binding#>>'{proof,contentHash}'
    AND evidence.source_set_hash = binding#>>'{proof,sourceSetHash}'
    AND evidence.reviewer_account_id = (binding#>>'{proof,reviewerAccountId}')::uuid
    AND evidence.reviewer_person_id = (binding#>>'{proof,reviewerPersonId}')::uuid
    AND evidence.reviewer_identity = binding#>>'{proof,reviewerIdentity}'
    AND evidence.staff_assignment_ref = (binding#>>'{proof,staffAssignmentRef}')::uuid
    AND evidence.qualification_ref = binding#>>'{proof,qualificationRef}'
    AND evidence.reviewed_at = (binding#>>'{proof,reviewedAt}')::timestamptz
    AND evidence.effective_from = (binding#>>'{proof,effectiveFrom}')::timestamptz
    AND evidence.effective_to IS NOT DISTINCT FROM (binding#>>'{proof,effectiveTo}')::timestamptz
    AND evidence.scene_binding_ref = jsonb_build_object(
      'sceneCode', binding#>>'{proof,scope,sceneCode}',
      'scenePackageVersion', binding#>>'{proof,scope,scenePackageVersion}',
      'knowledgeId', binding#>>'{proof,knowledgeId}',
      'semanticVersion', binding#>>'{proof,semanticVersion}',
      'contentHash', binding#>>'{proof,contentHash}',
      'sourceSetHash', binding#>>'{proof,sourceSetHash}'
    )
    AND coalesce(evidence.professional_content_package_ref, 'null'::jsonb)
      = coalesce(binding#>'{proof,professionalContentPackageRef}', 'null'::jsonb)
    AND NOT EXISTS (
      SELECT 1
      FROM (VALUES
        (evidence.qualification_scope, binding#>'{proof,qualificationScope}'),
        (evidence.approval_scope, binding#>'{proof,scope}')
      ) AS scope_pair(persisted, observed)
      WHERE (
        (persisted - ARRAY['stages', 'ageBands']) = (observed - ARRAY['stages', 'ageBands'])
        AND jsonb_typeof(observed->'stages') = 'array'
        AND jsonb_typeof(observed->'ageBands') = 'array'
        AND (persisted->'stages') @> (observed->'stages')
        AND (observed->'stages') @> (persisted->'stages')
        AND (persisted->'ageBands') @> (observed->'ageBands')
        AND (observed->'ageBands') @> (persisted->'ageBands')
      ) IS NOT TRUE
    )
    AND evidence.effective_from <= clock_timestamp()
    AND (evidence.effective_to IS NULL OR evidence.effective_to > clock_timestamp())
$function$;

REVOKE ALL ON FUNCTION app.read_exact_professional_publication_use(jsonb)
  FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION app.lock_professional_publication_use(binding jsonb)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  reviewer uuid;
BEGIN
  IF app.is_professional_publication_use_context(binding) IS NOT TRUE THEN
    RETURN false;
  END IF;

  IF NOT pg_try_advisory_xact_lock(hashtextextended('AUTH_ACCOUNT:' || public.app_account_id()::text, 0)) THEN
    RAISE EXCEPTION USING ERRCODE = '55P03', MESSAGE = 'Professional publication actor lock unavailable';
  END IF;

  PERFORM 1
  FROM public.professional_knowledge_versions version
  WHERE version.id = (binding->>'versionId')::uuid
    AND version.revision = (binding->>'revision')::integer
    AND version.lifecycle_status = 'PUBLISHED' AND version.review_state = 'CURRENT'
    AND version.validity_state = 'VALID'
    AND version.effective_from <= clock_timestamp()
    AND (version.effective_to IS NULL OR version.effective_to > clock_timestamp())
  FOR SHARE OF version NOWAIT;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT exact.reviewer_account_id INTO reviewer
  FROM app.read_exact_professional_publication_use(binding) exact;
  IF NOT FOUND THEN RETURN false; END IF;

  IF NOT pg_try_advisory_xact_lock(hashtextextended('AUTH_ACCOUNT:' || reviewer::text, 0)) THEN
    RAISE EXCEPTION USING ERRCODE = '55P03', MESSAGE = 'Professional publication reviewer lock unavailable';
  END IF;

  RETURN true;
END
$function$;

CREATE FUNCTION app.validate_professional_publication_use(binding jsonb)
RETURNS TABLE (valid boolean, valid_until timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  deadline timestamptz;
BEGIN
  IF app.is_professional_publication_use_context(binding) IS NOT TRUE THEN
    RETURN QUERY SELECT false, NULL::timestamptz;
    RETURN;
  END IF;

  SELECT least(exact.valid_until, assignment.valid_until) INTO deadline
  FROM app.read_exact_professional_publication_use(binding) exact
  JOIN public.staff_assignments assignment ON assignment.id = exact.assignment_id
  WHERE app.validate_professional_review_assignment(
    exact.assignment_id, exact.reviewer_account_id, exact.reviewer_person_id
  );
  IF NOT FOUND OR deadline <= clock_timestamp() THEN
    RETURN QUERY SELECT false, NULL::timestamptz;
    RETURN;
  END IF;

  RETURN QUERY SELECT true, deadline;
END
$function$;

ALTER FUNCTION app.lock_professional_publication_use(jsonb) OWNER TO xiaoshuyin_migrator;
ALTER FUNCTION app.validate_professional_publication_use(jsonb) OWNER TO xiaoshuyin_migrator;
REVOKE ALL ON FUNCTION app.lock_professional_publication_use(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.validate_professional_publication_use(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lock_professional_publication_use(jsonb) TO xiaoshuyin_app;
GRANT EXECUTE ON FUNCTION app.validate_professional_publication_use(jsonb) TO xiaoshuyin_app;
