-- V1-C43 and UMR-003: server-owned A4003 episode identity.
-- Preserve 046 observations and reminders in place without adopting historical rows.

CREATE TABLE app.a4003_usage_episodes (
  episode_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id uuid NOT NULL REFERENCES public.persons(id),
  policy_applicability_context text NOT NULL CHECK (btrim(policy_applicability_context) <> ''),
  opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz
);

CREATE UNIQUE INDEX a4003_usage_episodes_one_open
  ON app.a4003_usage_episodes (person_id, policy_applicability_context)
  WHERE ended_at IS NULL;

ALTER TABLE app.a4003_usage_episodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.a4003_usage_episodes FORCE ROW LEVEL SECURITY;

CREATE POLICY a4003_usage_episodes_identity_scope
  ON app.a4003_usage_episodes TO xiaoshuyin_app
  USING (
    public.app_current_purpose() = 'FAMILY_MANAGEMENT'
    AND person_id = public.app_person_id()
    AND EXISTS (
      SELECT 1 FROM public.persons
      WHERE id = person_id AND account_id = public.app_account_id()
    )
  );

CREATE POLICY a4003_usage_episodes_end_only
  ON app.a4003_usage_episodes AS RESTRICTIVE FOR UPDATE TO xiaoshuyin_app
  USING (ended_at IS NULL)
  WITH CHECK (ended_at IS NOT NULL);

GRANT SELECT ON app.a4003_usage_episodes TO xiaoshuyin_app;
GRANT INSERT (person_id, policy_applicability_context)
  ON app.a4003_usage_episodes TO xiaoshuyin_app;
GRANT UPDATE (ended_at) ON app.a4003_usage_episodes TO xiaoshuyin_app;
