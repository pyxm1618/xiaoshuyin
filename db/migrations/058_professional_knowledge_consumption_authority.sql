-- Slice 17: bind one consumed publication proof to current family-scoped Staff authority.
-- External Approval and Qualification decisions are revalidated by the server.

CREATE POLICY professional_knowledge_versions_consumption_authority_read
  ON public.professional_knowledge_versions
  FOR SELECT TO xiaoshuyin_migrator
  USING (
    session_user = 'xiaoshuyin_app'
    AND public.app_current_purpose() = 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION'
    AND public.app_family_id() IS NOT NULL
    AND lifecycle_status = 'PUBLISHED'
    AND review_state = 'CURRENT'
    AND validity_state = 'VALID'
  );

CREATE POLICY professional_knowledge_approval_evidence_consumption_read
  ON public.professional_knowledge_approval_evidence
  FOR SELECT TO xiaoshuyin_migrator
  USING (
    session_user = 'xiaoshuyin_app'
    AND public.app_current_purpose() = 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION'
    AND semantic_binding_hash IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.professional_knowledge_versions version
      WHERE version.id = knowledge_version_id
        AND version.content_hash = professional_knowledge_approval_evidence.content_hash
        AND version.source_set_hash = professional_knowledge_approval_evidence.source_set_hash
    )
  );

CREATE POLICY staff_assignments_knowledge_consumption_read
  ON public.staff_assignments
  FOR SELECT TO xiaoshuyin_migrator
  USING (
    session_user = 'xiaoshuyin_app'
    AND public.app_current_purpose() = 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION'
    AND capability = 'PROFESSIONAL_REVIEW'
    AND scope_type = 'GLOBAL'
    AND EXISTS (
      SELECT 1 FROM public.professional_knowledge_approval_evidence evidence
      WHERE evidence.staff_assignment_ref = staff_assignments.id
        AND evidence.reviewer_account_id = staff_assignments.account_id
        AND evidence.reviewer_person_id = staff_assignments.person_id
    )
  );

CREATE FUNCTION app.verify_professional_knowledge_consumption(
  p_case_id uuid,
  p_version_id uuid,
  p_revision integer,
  p_proof_ref text,
  p_semantic_binding_hash text,
  p_reviewer_account_id uuid,
  p_reviewer_person_id uuid,
  p_reviewer_identity text,
  p_staff_assignment_id uuid,
  p_qualification_ref text,
  p_qualification_scope jsonb,
  p_approval_scope jsonb,
  p_qualification_valid_from timestamptz,
  p_qualification_valid_to timestamptz
)
RETURNS TABLE (valid boolean, valid_until timestamptz)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  decision_time timestamptz := clock_timestamp();
  version_end timestamptz;
  proof_end timestamptz;
  staff_end timestamptz;
  decision_end timestamptz;
BEGIN
  IF session_user <> 'xiaoshuyin_app'
     OR public.app_current_purpose() IS DISTINCT FROM 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION'
     OR current_setting('transaction_isolation') <> 'repeatable read'
     OR (p_qualification_valid_from <= decision_time) IS NOT TRUE
     OR (p_qualification_valid_to IS NOT NULL AND p_qualification_valid_to <= decision_time)
     OR NOT EXISTS (
       SELECT 1
       FROM public.cases case_row
       JOIN public.families family ON family.id = case_row.family_id
       JOIN public.family_members member ON member.family_id = family.id
       JOIN public.persons person ON person.id = member.person_id
       JOIN public.accounts account ON account.id = person.account_id
       WHERE case_row.id = p_case_id
         AND case_row.family_id = public.app_family_id()
         AND case_row.status = 'OPEN'
         AND family.created_by_person_id = person.id
         AND person.id = public.app_person_id()
         AND account.id = public.app_account_id()
         AND account.status = 'ACTIVE'
     ) THEN
    RETURN QUERY SELECT false, NULL::timestamptz;
    RETURN;
  END IF;

  SELECT version.effective_to, evidence.effective_to
    INTO version_end, proof_end
    FROM public.professional_knowledge_versions version
    JOIN public.professional_knowledge_approval_evidence evidence
      ON evidence.knowledge_version_id = version.id
     AND evidence.content_hash = version.content_hash
     AND evidence.source_set_hash = version.source_set_hash
   WHERE version.id = p_version_id
     AND version.revision = p_revision
     AND version.lifecycle_status = 'PUBLISHED'
     AND version.review_state = 'CURRENT'
     AND version.validity_state = 'VALID'
     AND version.effective_from <= decision_time
     AND (version.effective_to IS NULL OR version.effective_to > decision_time)
     AND evidence.approval_proof_ref = p_proof_ref
     AND evidence.semantic_binding_hash = p_semantic_binding_hash
     AND evidence.reviewer_account_id = p_reviewer_account_id
     AND evidence.reviewer_person_id = p_reviewer_person_id
     AND evidence.reviewer_identity = p_reviewer_identity
     AND evidence.staff_assignment_ref = p_staff_assignment_id
     AND evidence.qualification_ref = p_qualification_ref
     AND NOT EXISTS (
       SELECT 1
       FROM (VALUES
         (evidence.qualification_scope, p_qualification_scope),
         (evidence.approval_scope, p_approval_scope)
       ) AS scope_pair(persisted, observed)
       WHERE (
         -- These two arrays are sets in the existing Professional Approval scope.
         (persisted - ARRAY['stages', 'ageBands']) = (observed - ARRAY['stages', 'ageBands'])
         AND jsonb_typeof(observed->'stages') = 'array'
         AND jsonb_typeof(observed->'ageBands') = 'array'
         AND (persisted->'stages') @> (observed->'stages')
         AND (observed->'stages') @> (persisted->'stages')
         AND (persisted->'ageBands') @> (observed->'ageBands')
         AND (observed->'ageBands') @> (persisted->'ageBands')
       ) IS NOT TRUE
     )
     AND evidence.effective_from <= decision_time
     AND (evidence.effective_to IS NULL OR evidence.effective_to > decision_time);

  IF NOT FOUND OR app.validate_professional_review_assignment(
    p_staff_assignment_id, p_reviewer_account_id, p_reviewer_person_id
  ) IS NOT TRUE THEN
    RETURN QUERY SELECT false, NULL::timestamptz;
    RETURN;
  END IF;

  SELECT assignment.valid_until INTO staff_end
    FROM public.staff_assignments assignment
   WHERE assignment.id = p_staff_assignment_id;

  decision_end := LEAST(version_end, proof_end, staff_end, p_qualification_valid_to);
  IF decision_end <= clock_timestamp() THEN
    RETURN QUERY SELECT false, NULL::timestamptz;
  ELSE
    RETURN QUERY SELECT true, decision_end;
  END IF;
END
$function$;

ALTER FUNCTION app.verify_professional_knowledge_consumption(
  uuid, uuid, integer, text, text, uuid, uuid, text, uuid, text, jsonb, jsonb, timestamptz, timestamptz
) OWNER TO xiaoshuyin_migrator;
REVOKE ALL ON FUNCTION app.verify_professional_knowledge_consumption(
  uuid, uuid, integer, text, text, uuid, uuid, text, uuid, text, jsonb, jsonb, timestamptz, timestamptz
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.verify_professional_knowledge_consumption(
  uuid, uuid, integer, text, text, uuid, uuid, text, uuid, text, jsonb, jsonb, timestamptz, timestamptz
) TO xiaoshuyin_app;
