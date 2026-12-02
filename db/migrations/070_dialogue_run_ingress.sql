-- Phase 3 / Slice 030: persist a source-bound admission with its actual terminal state.
CREATE TABLE public.ai_runs (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  message_id uuid NOT NULL UNIQUE,
  family_id uuid NOT NULL,
  case_id uuid NOT NULL,
  actor_account_id uuid NOT NULL REFERENCES public.accounts(id),
  actor_person_id uuid NOT NULL REFERENCES public.persons(id),
  case_version integer NOT NULL CONSTRAINT ai_runs_case_version_positive CHECK (case_version > 0),
  purpose text NOT NULL CONSTRAINT ai_runs_ingress_purpose CHECK (purpose = 'FAMILY_MANAGEMENT'),
  status text NOT NULL CONSTRAINT ai_runs_ingress_status CHECK (status = 'FAILED'),
  error_code text NOT NULL CONSTRAINT ai_runs_ingress_error CHECK (error_code = 'DIALOGUE_RUNTIME_UNAVAILABLE'),
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT ai_runs_source_message_fk FOREIGN KEY (message_id, family_id, case_id)
    REFERENCES public.dialogue_messages (id, family_id, case_id)
);

ALTER TABLE public.ai_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_runs FORCE ROW LEVEL SECURITY;

CREATE POLICY ai_runs_read_own ON public.ai_runs FOR SELECT TO xiaoshuyin_app
  USING (
    family_id = public.app_family_id()
    AND actor_account_id = public.app_account_id()
    AND actor_person_id = public.app_person_id()
    AND purpose = public.app_current_purpose()
  );

CREATE POLICY ai_runs_insert_own ON public.ai_runs FOR INSERT TO xiaoshuyin_app
  WITH CHECK (
    family_id = public.app_family_id()
    AND actor_account_id = public.app_account_id()
    AND actor_person_id = public.app_person_id()
    AND purpose = public.app_current_purpose()
    AND EXISTS (
      SELECT 1 FROM public.dialogue_messages AS message
      JOIN public.cases AS current_case ON current_case.id = message.case_id
        AND current_case.family_id = message.family_id
      WHERE message.id = ai_runs.message_id
        AND message.family_id = ai_runs.family_id
        AND message.case_id = ai_runs.case_id
        AND message.actor_account_id = ai_runs.actor_account_id
        AND message.source_person_id = ai_runs.actor_person_id
        AND message.initial_statement_case_version IS NULL
        AND current_case.version = ai_runs.case_version
    )
  );

GRANT SELECT ON public.ai_runs TO xiaoshuyin_app;
GRANT INSERT (message_id, family_id, case_id, actor_account_id, actor_person_id,
  case_version, purpose, status, error_code) ON public.ai_runs TO xiaoshuyin_app;
