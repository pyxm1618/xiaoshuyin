-- Apply the candidate initial state in addition to the existing professional writer policy.
CREATE POLICY intervention_definitions_candidate_insert
  ON public.intervention_definitions AS RESTRICTIVE FOR INSERT TO xiaoshuyin_app
  WITH CHECK (definition_state = 'CANDIDATE');
