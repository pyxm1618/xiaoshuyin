-- Slice 17: bounded family publication binding and ordinary ADMIN Staff windows.

-- This decision is used only when Qualification explicitly declined. Its
-- positive result binds publication/Staff and never supplies a qualification.
CREATE FUNCTION app.verify_professional_knowledge_publication_binding(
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
  p_approval_scope jsonb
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

  decision_end := LEAST(version_end, proof_end, staff_end);
  IF decision_end <= clock_timestamp() THEN
    RETURN QUERY SELECT false, NULL::timestamptz;
  ELSE
    RETURN QUERY SELECT true, decision_end;
  END IF;
END
$function$;

ALTER FUNCTION app.verify_professional_knowledge_publication_binding(
  uuid, uuid, integer, text, text, uuid, uuid, text, uuid, text, jsonb, jsonb
) OWNER TO xiaoshuyin_migrator;
REVOKE ALL ON FUNCTION app.verify_professional_knowledge_publication_binding(
  uuid, uuid, integer, text, text, uuid, uuid, text, uuid, text, jsonb, jsonb
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.verify_professional_knowledge_publication_binding(
  uuid, uuid, integer, text, text, uuid, uuid, text, uuid, text, jsonb, jsonb
) TO xiaoshuyin_app;

-- Existing ADMIN RLS validates the writer before the exact published evidence
-- lookup. The temporary reviewer identity permits only the bound Staff check.
CREATE FUNCTION app.read_professional_knowledge_admin_staff_window(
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
  p_approval_scope jsonb
)
RETURNS TABLE (valid boolean, checked_at timestamptz, valid_until timestamptz)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  writer_account uuid := public.app_account_id();
  writer_person uuid := public.app_person_id();
  writer_assignment uuid;
  writer_end timestamptz;
  reviewer_end timestamptz;
  window_end timestamptz;
  reviewer_valid boolean;
  publication_evidence_id uuid;
  publication_end timestamptz;
BEGIN
  IF session_user <> 'xiaoshuyin_app'
     OR current_user <> 'xiaoshuyin_app'
     OR public.app_current_purpose() IS DISTINCT FROM 'PROFESSIONAL_KNOWLEDGE_ADMIN'
     -- The ordinary ADMIN transaction is READ COMMITTED. A snapshot pinned
     -- before a lock wait could hide a committed revoke or Account disable.
     OR current_setting('transaction_isolation') <> 'read committed'
     OR app.professional_review_authorized() IS NOT TRUE THEN
    RETURN QUERY SELECT false, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  writer_assignment := NULLIF(current_setting('app.professional_review_assignment_id', true), '')::uuid;

  checked_at := clock_timestamp();
  SELECT evidence.id, LEAST(version.effective_to, evidence.effective_to)
    INTO publication_evidence_id, publication_end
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
     AND version.effective_from <= checked_at
     AND (version.effective_to IS NULL OR version.effective_to > checked_at)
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
     AND evidence.effective_from <= checked_at
     AND (evidence.effective_to IS NULL OR evidence.effective_to > checked_at);

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;

  -- Re-enter the writer's context locks and take the bound reviewer's
  -- Account and assignment locks using the 021/025/026 owner protocol.
  PERFORM pg_advisory_xact_lock(hashtextextended('AUTH_ACCOUNT:' || writer_account::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('AUTH_ROW:' || writer_assignment::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('AUTH_ACCOUNT:' || p_reviewer_account_id::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('AUTH_ROW:' || p_staff_assignment_id::text, 0));

  IF app.professional_review_authorized() IS NOT TRUE THEN
    RETURN QUERY SELECT false, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT assignment.valid_until INTO writer_end
    FROM public.staff_assignments assignment
   WHERE assignment.id = writer_assignment
     AND assignment.account_id = writer_account
     AND assignment.person_id = writer_person;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;

  BEGIN
    PERFORM set_config('app.account_id', p_reviewer_account_id::text, true);
    PERFORM set_config('app.person_id', p_reviewer_person_id::text, true);
    SELECT assignment.valid_until INTO reviewer_end
      FROM public.staff_assignments assignment
     WHERE assignment.id = p_staff_assignment_id
       AND assignment.account_id = p_reviewer_account_id
       AND assignment.person_id = p_reviewer_person_id
       AND app.validate_professional_review_assignment(
         p_staff_assignment_id, p_reviewer_account_id, p_reviewer_person_id
       );
    reviewer_valid := FOUND;
    PERFORM set_config('app.account_id', writer_account::text, true);
    PERFORM set_config('app.person_id', writer_person::text, true);
  EXCEPTION WHEN OTHERS THEN
    -- Entering the exception handler rolls back the inner identity changes.
    RAISE;
  END;

  -- Evidence is append-only and the published semantic binding is immutable.
  -- After a lock wait, re-read the exact publication under the restored ADMIN
  -- identity and compare its effective bound against the final clock.
  PERFORM 1
    FROM public.professional_knowledge_versions version
    JOIN public.professional_knowledge_approval_evidence evidence
      ON evidence.knowledge_version_id = version.id
   WHERE version.id = p_version_id
     AND version.revision = p_revision
     AND version.lifecycle_status = 'PUBLISHED'
     AND version.review_state = 'CURRENT'
     AND version.validity_state = 'VALID'
     AND evidence.id = publication_evidence_id;

  window_end := LEAST(writer_end, reviewer_end);
  checked_at := clock_timestamp();
  IF NOT FOUND OR reviewer_valid IS NOT TRUE OR LEAST(window_end, publication_end) <= checked_at THEN
    RETURN QUERY SELECT false, NULL::timestamptz, NULL::timestamptz;
  ELSE
    RETURN QUERY SELECT true, checked_at, window_end;
  END IF;
END
$function$;

ALTER FUNCTION app.read_professional_knowledge_admin_staff_window(
  uuid, integer, text, text, uuid, uuid, text, uuid, text, jsonb, jsonb
) OWNER TO xiaoshuyin_migrator;
REVOKE ALL ON FUNCTION app.read_professional_knowledge_admin_staff_window(
  uuid, integer, text, text, uuid, uuid, text, uuid, text, jsonb, jsonb
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_professional_knowledge_admin_staff_window(
  uuid, integer, text, text, uuid, uuid, text, uuid, text, jsonb, jsonb
) TO xiaoshuyin_app;
