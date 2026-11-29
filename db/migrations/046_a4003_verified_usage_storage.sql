-- V1-C43 and UMR-001–003. The server supplies episode and observation identity.
-- Reminder rows record creation only. Delivery and rendering belong to a later slice.

CREATE TABLE app.a4003_usage_observations (
  person_id uuid NOT NULL REFERENCES public.persons(id),
  policy_applicability_context text NOT NULL CHECK (btrim(policy_applicability_context) <> ''),
  episode_id uuid NOT NULL,
  observation_id uuid NOT NULL,
  start_ms bigint NOT NULL CHECK (start_ms >= 0),
  end_ms bigint NOT NULL CHECK (end_ms >= start_ms AND end_ms <= 9007199254740991),
  PRIMARY KEY (person_id, policy_applicability_context, episode_id, observation_id)
);

CREATE TABLE app.a4003_usage_reminders (
  person_id uuid NOT NULL REFERENCES public.persons(id),
  policy_applicability_context text NOT NULL CHECK (btrim(policy_applicability_context) <> ''),
  episode_id uuid NOT NULL,
  milestone integer NOT NULL CHECK (milestone > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (person_id, policy_applicability_context, episode_id, milestone)
);

ALTER TABLE app.a4003_usage_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.a4003_usage_observations FORCE ROW LEVEL SECURITY;
ALTER TABLE app.a4003_usage_reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.a4003_usage_reminders FORCE ROW LEVEL SECURITY;

CREATE POLICY a4003_usage_observations_identity_scope
  ON app.a4003_usage_observations TO xiaoshuyin_app
  USING (
    public.app_current_purpose() = 'FAMILY_MANAGEMENT'
    AND person_id = public.app_person_id()
    AND EXISTS (
      SELECT 1 FROM public.persons
      WHERE id = person_id AND account_id = public.app_account_id()
    )
  );

CREATE POLICY a4003_usage_reminders_identity_scope
  ON app.a4003_usage_reminders TO xiaoshuyin_app
  USING (
    public.app_current_purpose() = 'FAMILY_MANAGEMENT'
    AND person_id = public.app_person_id()
    AND EXISTS (
      SELECT 1 FROM public.persons
      WHERE id = person_id AND account_id = public.app_account_id()
    )
  );

GRANT SELECT, INSERT ON app.a4003_usage_observations TO xiaoshuyin_app;
GRANT SELECT ON app.a4003_usage_reminders TO xiaoshuyin_app;
GRANT INSERT (person_id, policy_applicability_context, episode_id, milestone)
  ON app.a4003_usage_reminders TO xiaoshuyin_app;
