-- 039. Retain the exact v2 completion and the original goal, not a current-plan alias.
DO $preflight$
BEGIN
  IF NOT EXISTS (SELECT FROM public.schema_migrations
    WHERE filename = '100_caregiver_followup_dispatch.sql' AND content_checksum IS NOT NULL)
  THEN RAISE EXCEPTION 'MAINTENANCE_REQUIRES_FOLLOWUP_DISPATCH'; END IF;
END
$preflight$;

CREATE TABLE app.case_maintenance_entries (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  version integer NOT NULL DEFAULT 1 CHECK (version = 1),
  family_id uuid NOT NULL,
  case_id uuid NOT NULL,
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
  person_id uuid NOT NULL REFERENCES public.persons(id) ON DELETE RESTRICT,
  review_id uuid NOT NULL UNIQUE,
  review_version integer NOT NULL CHECK (review_version = 2),
  plan_version_id uuid NOT NULL,
  goal_id uuid NOT NULL,
  goal_version integer NOT NULL,
  formulation_id uuid NOT NULL,
  formulation_version integer NOT NULL,
  old_case_version integer NOT NULL CHECK (old_case_version > 0),
  case_version integer NOT NULL CHECK (case_version = old_case_version + 1),
  entered_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(entered_at)),
  rule_id text NOT NULL CHECK (btrim(rule_id) <> ''),
  rule_version text NOT NULL CHECK (btrim(rule_version) <> ''),
  evidence_digest text NOT NULL CHECK (evidence_digest ~ '^[a-f0-9]{64}$'),
  stable_conditions text[] NOT NULL,
  retained_practices text[] NOT NULL,
  checkpoints timestamptz[] NOT NULL,
  relapse_signals text[] NOT NULL,
  reentry_conditions text[] NOT NULL,
  UNIQUE (case_id,case_version),
  FOREIGN KEY (review_id,review_version,case_id,family_id,plan_version_id)
    REFERENCES public.reviews(review_id,version,case_id,family_id,plan_version_id) ON DELETE RESTRICT,
  FOREIGN KEY (goal_id,goal_version,case_id,family_id,formulation_id,formulation_version)
    REFERENCES public.goals(goal_id,version,case_id,family_id,problem_formulation_id,problem_formulation_version)
    ON DELETE RESTRICT
);
REVOKE ALL ON app.case_maintenance_entries FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION app.guard_maintenance_record() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
DECLARE
  checkpoint timestamptz;
  previous_at timestamptz;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'MAINTENANCE_HISTORY_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF cardinality(NEW.stable_conditions) = 0 OR cardinality(NEW.retained_practices) = 0
    OR cardinality(NEW.relapse_signals) = 0 OR cardinality(NEW.reentry_conditions) = 0
    OR EXISTS (SELECT FROM unnest(NEW.stable_conditions || NEW.retained_practices ||
      NEW.relapse_signals || NEW.reentry_conditions) item WHERE item IS NULL OR btrim(item) = '')
  THEN RAISE EXCEPTION 'MISSING_MAINTENANCE_CONTENT' USING ERRCODE = '23514'; END IF;
  previous_at := NEW.entered_at;
  IF cardinality(NEW.checkpoints) = 0 THEN RAISE EXCEPTION 'MISSING_CHECKPOINTS'; END IF;
  FOREACH checkpoint IN ARRAY NEW.checkpoints LOOP
    IF checkpoint IS NULL OR NOT isfinite(checkpoint) OR checkpoint <= previous_at THEN
      RAISE EXCEPTION 'INVALID_MAINTENANCE_CHECKPOINT' USING ERRCODE = '23514';
    END IF;
    previous_at := checkpoint;
  END LOOP;
  IF NOT EXISTS (
    SELECT FROM public.reviews r
    JOIN public.plan_versions p ON p.id = r.plan_version_id AND p.family_id = r.family_id
      AND p.case_id = r.case_id AND p.version = r.plan_version AND p.content_hash = r.plan_content_hash
    JOIN public.persons actor ON actor.id = r.reviewer_source AND actor.account_id = NEW.account_id
    WHERE r.review_id = NEW.review_id AND r.version = NEW.review_version
      AND r.family_id = NEW.family_id AND r.case_id = NEW.case_id AND r.review_scope = 'CASE_OVERALL'
      AND r.next_action = 'MAINTENANCE' AND r.completed_at = NEW.entered_at
      AND r.reviewer_source = NEW.person_id AND p.owner_person_id = NEW.person_id
      AND p.id = NEW.plan_version_id AND p.goal_id = NEW.goal_id AND p.goal_version = NEW.goal_version
      AND p.problem_formulation_id = NEW.formulation_id AND p.problem_formulation_version = NEW.formulation_version
      AND jsonb_array_length(r.protective_condition_observations) > 0
  ) THEN RAISE EXCEPTION 'UNBOUND_MAINTENANCE_REVIEW' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END
$body$;
REVOKE ALL ON FUNCTION app.guard_maintenance_record() FROM PUBLIC, xiaoshuyin_app;
CREATE TRIGGER guard_maintenance_record BEFORE INSERT OR UPDATE OR DELETE ON app.case_maintenance_entries
  FOR EACH ROW EXECUTE FUNCTION app.guard_maintenance_record();
