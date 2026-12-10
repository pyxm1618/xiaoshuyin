-- Phase 2 / Phase 3 §18, V1-D02 / A2001: first-answer association only.
-- Historical rows remain NULL. Only the existing routed writers create visits.
ALTER TABLE public.scene_node_states ADD COLUMN a2001_visit_id uuid;
ALTER TABLE public.scene_node_states ADD CONSTRAINT scene_node_states_a2001_visit_scope
  CHECK (node_code = 'A2001' OR a2001_visit_id IS NULL);

-- Keep the original Scene identity, revision and package guard intact.
CREATE FUNCTION public.a2001_visit_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.node_code = 'A2001' THEN
    IF OLD.status IN ('SKIPPED', 'BLOCKED') AND NEW.status = 'AVAILABLE' THEN
      IF NEW.a2001_visit_id IS NULL OR NEW.a2001_visit_id IS NOT DISTINCT FROM OLD.a2001_visit_id THEN
        RAISE EXCEPTION 'A2001_REENTRY_REQUIRES_NEW_VISIT' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW.a2001_visit_id IS DISTINCT FROM OLD.a2001_visit_id THEN
      RAISE EXCEPTION 'A2001_VISIT_IMMUTABLE' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER a2001_visit_guard BEFORE UPDATE ON public.scene_node_states
  FOR EACH ROW EXECUTE FUNCTION public.a2001_visit_guard();
GRANT UPDATE (a2001_visit_id) ON public.scene_node_states TO xiaoshuyin_app;

CREATE TABLE public.a2001_first_answer_links (
  node_id uuid NOT NULL,
  visit_id uuid NOT NULL,
  caregiver_person_id uuid NOT NULL REFERENCES public.persons(id) ON DELETE RESTRICT,
  family_id uuid NOT NULL,
  case_id uuid NOT NULL,
  case_version integer NOT NULL,
  question_version text NOT NULL,
  message_id uuid NOT NULL,
  CONSTRAINT a2001_first_answer_links_pkey PRIMARY KEY (node_id, visit_id, caregiver_person_id),
  CONSTRAINT a2001_first_answer_links_message_key UNIQUE (message_id),
  CONSTRAINT a2001_first_answer_links_case_version_positive CHECK (case_version > 0),
  CONSTRAINT a2001_first_answer_links_question_version_nonempty
    CHECK (length(question_version) BETWEEN 1 AND 128 AND question_version = btrim(question_version)),
  CONSTRAINT a2001_first_answer_links_node_scope_fk FOREIGN KEY (node_id, case_id, family_id)
    REFERENCES public.scene_node_states(id, case_id, family_id) ON DELETE RESTRICT,
  CONSTRAINT a2001_first_answer_links_message_scope_fk FOREIGN KEY (message_id, family_id, case_id)
    REFERENCES public.dialogue_messages(id, family_id, case_id) ON DELETE RESTRICT
);
-- Do not reference the mutable current-visit column: old links are immutable history.
ALTER TABLE public.a2001_first_answer_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.a2001_first_answer_links FORCE ROW LEVEL SECURITY;
CREATE POLICY a2001_first_answer_links_read_own ON public.a2001_first_answer_links
  FOR SELECT TO xiaoshuyin_app USING (
    family_id = public.app_family_id()
    AND caregiver_person_id = public.app_person_id()
    AND public.app_current_purpose() = 'FAMILY_MANAGEMENT'
  );
CREATE POLICY a2001_first_answer_links_insert_own ON public.a2001_first_answer_links
  FOR INSERT TO xiaoshuyin_app WITH CHECK (
    family_id = public.app_family_id()
    AND caregiver_person_id = public.app_person_id()
    AND public.app_current_purpose() = 'FAMILY_MANAGEMENT'
    AND question_version = 'digital-use-family-triage-content-v1'
    AND EXISTS (
      SELECT 1 FROM public.scene_node_states AS node
      JOIN public.cases AS current_case ON current_case.id = node.case_id
        AND current_case.family_id = node.family_id
      JOIN public.families AS family ON family.id = current_case.family_id
      JOIN public.dialogue_messages AS message ON message.id = a2001_first_answer_links.message_id
        AND message.family_id = node.family_id AND message.case_id = node.case_id
      WHERE node.id = a2001_first_answer_links.node_id
        AND node.family_id = a2001_first_answer_links.family_id
        AND node.case_id = a2001_first_answer_links.case_id
        AND node.node_code = 'A2001' AND node.scene_package_version = 'v1'
        AND node.a2001_visit_id = a2001_first_answer_links.visit_id
        AND node.status IN ('AVAILABLE', 'IN_PROGRESS')
        AND current_case.version = a2001_first_answer_links.case_version
        AND current_case.status = 'OPEN' AND current_case.is_primary
        AND current_case.phase NOT IN ('INTAKE', 'CLOSED')
        AND family.created_by_person_id = public.app_person_id()
        AND message.source_person_id = a2001_first_answer_links.caregiver_person_id
        AND message.actor_account_id = public.app_account_id()
        AND message.initial_statement_case_version IS NULL
        AND message.initial_statement_source IS NULL
    )
  );
GRANT SELECT, INSERT ON public.a2001_first_answer_links TO xiaoshuyin_app;
