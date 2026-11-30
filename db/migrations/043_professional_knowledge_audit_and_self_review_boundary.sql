-- ============================================================================
-- Slice 17 bounded post-merge remediation (forward-only).
-- Historical migrations 025/026/028/036 remain immutable.
--
-- Defect 1 — Audit event forgery:
--   025 created the PERMISSIVE policy `audit_professional_knowledge_insert`
--   whose WITH CHECK only required the review context. Because PERMISSIVE
--   policies are OR-combined, a legitimate reviewer could insert formal
--   REVIEW_RECORDED / RELEASED events and/or attribute them to a third-party
--   actor. Tighten the SAME policy in place to bind the actor to the verified
--   transaction identity and to the finite set of success events the runtime
--   service actually writes. Formal review/release success audit is written by
--   the SECURITY DEFINER primitives under their own `xiaoshuyin_migrator`
--   policy and is unaffected; the narrow `..._authority_denial_insert` receipt
--   policy is also unaffected. A restrictive INSERT policy reserves the two
--   formal event names even when a different permissive policy admits the row.
--
-- Defect 3 — Self-review trigger search path:
--   app.guard_professional_knowledge_self_review() resolved the unqualified
--   business table while omitting pg_temp from its search_path, so a
--   same-named temporary table shadowed it. Qualify the real table and pin
--   pg_temp explicitly last. The trigger keeps SECURITY INVOKER, its existing
--   permission posture, and the self-review prohibition.
-- ============================================================================

ALTER POLICY audit_professional_knowledge_insert
  ON business_audit_events
  WITH CHECK (
    family_id IS NULL
    AND resource_type = 'PROFESSIONAL_KNOWLEDGE'
    AND app.professional_review_authorized()
    AND actor_account_id = app_account_id()
    AND event_type IN (
      'PROFESSIONAL_KNOWLEDGE_CANDIDATE_CREATED',
      'PROFESSIONAL_KNOWLEDGE_CANDIDATE_EDITED',
      'PROFESSIONAL_KNOWLEDGE_SUPERSEDED',
      'PROFESSIONAL_KNOWLEDGE_RETIRED',
      'PROFESSIONAL_KNOWLEDGE_VALIDITY_CHANGED'
    )
  );

CREATE POLICY audit_professional_knowledge_formal_source
  ON public.business_audit_events
  AS RESTRICTIVE
  FOR INSERT TO xiaoshuyin_app
  WITH CHECK (
    event_type NOT IN (
      'PROFESSIONAL_KNOWLEDGE_REVIEW_RECORDED',
      'PROFESSIONAL_KNOWLEDGE_RELEASED'
    )
  );

CREATE OR REPLACE FUNCTION app.guard_professional_knowledge_self_review()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_creator_account_id uuid;
  v_creator_person_id uuid;
BEGIN
  SELECT created_by_account_id, created_by_person_id
    INTO v_creator_account_id, v_creator_person_id
    FROM public.professional_knowledge_versions
   WHERE id = NEW.knowledge_version_id;

  IF NEW.reviewer_account_id = v_creator_account_id
     OR NEW.reviewer_person_id = v_creator_person_id THEN
    RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_SELF_REVIEW_FORBIDDEN'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION app.guard_professional_knowledge_self_review() FROM PUBLIC;
