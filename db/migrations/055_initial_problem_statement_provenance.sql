-- U05 / Evidence Core: mark an explicit initial statement on its existing
-- dialogue row. Historical and other dialogue writers leave both fields NULL.
ALTER TABLE dialogue_messages
  ADD COLUMN initial_statement_source text,
  ADD COLUMN initial_statement_case_version integer,
  ADD CONSTRAINT dialogue_messages_initial_statement_provenance_check CHECK (
    (initial_statement_source IS NULL AND initial_statement_case_version IS NULL)
    OR (
      initial_statement_source IS NOT NULL
      AND initial_statement_case_version IS NOT NULL
      AND initial_statement_source IN ('SELF_STATEMENT', 'RELAYED_BY_SUBMITTER')
      AND initial_statement_case_version > 0
    )
  );

CREATE UNIQUE INDEX dialogue_messages_initial_statement_per_case
  ON dialogue_messages (case_id)
  WHERE initial_statement_source IS NOT NULL;
