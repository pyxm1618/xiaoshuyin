CREATE TABLE app.goal_responsibility_commit_keys (
  key_id text PRIMARY KEY CHECK (btrim(key_id) <> ''),
  secret_bytes bytea NOT NULL CHECK (octet_length(secret_bytes) = 32),
  accept_from timestamptz NOT NULL DEFAULT clock_timestamp(),
  accept_until timestamptz,
  CHECK (
    isfinite(accept_from)
    AND (accept_until IS NULL OR (isfinite(accept_until) AND accept_until > accept_from))
  )
);

CREATE TABLE app.goal_responsibility_access (
  backend_pid integer NOT NULL,
  transaction_id xid8 NOT NULL,
  original_assertion_id uuid NOT NULL,
  access_mode text NOT NULL CHECK (access_mode IN ('READ_ORIGIN', 'LINEAGE_EXISTS', 'WRITE')),
  family_id uuid NOT NULL,
  case_id uuid NOT NULL,
  participation_id uuid NOT NULL,
  person_id uuid NOT NULL,
  PRIMARY KEY (backend_pid, transaction_id, original_assertion_id, access_mode)
);

REVOKE ALL ON TABLE app.goal_responsibility_commit_keys, app.goal_responsibility_access
  FROM PUBLIC, xiaoshuyin_app;

ALTER TABLE public.goals
  ADD CONSTRAINT goals_responsibility_row_scope_key UNIQUE (id, case_id, family_id);

ALTER TABLE public.case_participants
  ADD CONSTRAINT case_participants_responsibility_scope_key UNIQUE (id, case_id, family_id, person_id);

ALTER TABLE public.assertions
  ADD COLUMN responsibility_basis_goal_row_id uuid,
  ADD COLUMN responsibility_participation_id uuid,
  ADD COLUMN responsibility_event text,
  ADD CONSTRAINT assertions_responsibility_marker_check CHECK (
    (
      responsibility_basis_goal_row_id IS NULL
      AND responsibility_participation_id IS NULL
      AND responsibility_event IS NULL
    ) OR (
      responsibility_basis_goal_row_id IS NOT NULL
      AND responsibility_participation_id IS NOT NULL
      AND responsibility_event IS NOT NULL
      AND kind = 'STATEMENT'
      AND source_kind = 'SELF_STATEMENT'
      AND source_person_id IS NOT NULL
      AND subject_person_id IS NOT NULL
      AND subject_person_id = source_person_id
      AND source_message_id IS NULL
      AND conflict_group_id IS NULL
      AND (
        (responsibility_event = 'CONFIRMED'
          AND confirmation_status = 'SOURCE_CONFIRMED' AND supersedes_id IS NULL)
        OR
        (responsibility_event = 'RETRACTED'
          AND confirmation_status = 'UNCONFIRMED' AND supersedes_id IS NOT NULL)
      )
    )
  ),
  ADD CONSTRAINT assertions_responsibility_goal_fk
    FOREIGN KEY (responsibility_basis_goal_row_id, case_id, family_id)
    REFERENCES public.goals (id, case_id, family_id) ON DELETE RESTRICT,
  ADD CONSTRAINT assertions_responsibility_participation_fk
    FOREIGN KEY (responsibility_participation_id, case_id, family_id, source_person_id)
    REFERENCES public.case_participants (id, case_id, family_id, person_id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX assertions_responsibility_retraction_key
  ON public.assertions (supersedes_id)
  WHERE responsibility_event = 'RETRACTED';

ALTER POLICY assertions_select ON public.assertions
  USING (family_id = app_family_id() AND responsibility_event IS NULL);

ALTER POLICY assertions_insert ON public.assertions
  WITH CHECK (family_id = app_family_id() AND kind <> 'FACT' AND responsibility_event IS NULL);

ALTER POLICY assertions_update ON public.assertions
  USING (family_id = app_family_id() AND responsibility_event IS NULL)
  WITH CHECK (family_id = app_family_id() AND responsibility_event IS NULL);

ALTER POLICY assertions_staff_safety_select ON public.assertions
  USING (app.staff_case_authorized(case_id) AND responsibility_event IS NULL);

CREATE POLICY assertions_responsibility_marker_read ON public.assertions
  AS RESTRICTIVE FOR SELECT
  USING (responsibility_event IS NULL);

CREATE POLICY assertions_responsibility_marker_insert ON public.assertions
  AS RESTRICTIVE FOR INSERT
  WITH CHECK (responsibility_event IS NULL);

CREATE POLICY assertions_responsibility_marker_update ON public.assertions
  AS RESTRICTIVE FOR UPDATE
  USING (responsibility_event IS NULL)
  WITH CHECK (responsibility_event IS NULL);
