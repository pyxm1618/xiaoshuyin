-- The legacy family policy and the specialized runtime policies are permissive.
-- Enforce the professional resource/event pairing, global scope, and verified
-- actor across all those paths. Existing permissive policies still decide
-- which ordinary events and denial receipts can be written.
CREATE POLICY audit_professional_knowledge_scope_integrity
  ON public.business_audit_events
  AS RESTRICTIVE
  FOR INSERT TO xiaoshuyin_app
  WITH CHECK (
    (
      resource_type <> 'PROFESSIONAL_KNOWLEDGE'
      AND NOT pg_catalog.starts_with(event_type, 'PROFESSIONAL_KNOWLEDGE_')
    )
    OR (
      resource_type = 'PROFESSIONAL_KNOWLEDGE'
      AND pg_catalog.starts_with(event_type, 'PROFESSIONAL_KNOWLEDGE_')
      AND family_id IS NULL
      AND actor_account_id = public.app_account_id()
    )
  );
