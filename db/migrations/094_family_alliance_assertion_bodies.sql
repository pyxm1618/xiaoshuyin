-- Slice 003 owns the raw body of a bounded Family Alliance Statement. A
-- NULL discriminator leaves every pre-094 assertion's content untouched.
ALTER TABLE public.assertions ADD COLUMN family_alliance_body_source_key text;

CREATE TABLE app.assertion_structured_bodies (
  assertion_id uuid PRIMARY KEY REFERENCES public.assertions(id) ON DELETE RESTRICT,
  body text NOT NULL
);
ALTER TABLE app.assertion_structured_bodies ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.assertion_structured_bodies FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app.assertion_structured_bodies FROM PUBLIC, xiaoshuyin_app;

CREATE POLICY assertion_structured_bodies_read ON app.assertion_structured_bodies
  FOR SELECT TO xiaoshuyin_migrator USING (
    EXISTS (
      SELECT FROM public.assertions AS a
      WHERE a.id = assertion_id AND a.family_id = public.app_family_id()
        AND a.subject_person_id = public.app_person_id()
        AND a.source_person_id = public.app_person_id()
        AND a.family_alliance_body_source_key IS NOT NULL
        AND public.app_current_purpose() = 'FAMILY_MANAGEMENT'
    )
  );
CREATE POLICY assertion_structured_bodies_insert ON app.assertion_structured_bodies
  FOR INSERT TO xiaoshuyin_migrator WITH CHECK (
    EXISTS (
      SELECT FROM public.assertions AS a
      WHERE a.id = assertion_id AND a.family_id = public.app_family_id()
        AND a.subject_person_id = public.app_person_id()
        AND a.source_person_id = public.app_person_id()
        AND a.family_alliance_body_source_key IS NOT NULL
        AND public.app_current_purpose() = 'FAMILY_MANAGEMENT'
    )
  );

-- Check the frozen Manifest roles explicitly. A3033 is the exercise help
-- node, and historical A3081 feasibility is not an admitted writer.
CREATE FUNCTION app.family_alliance_assertion_node(p_source_key text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN p_source_key ~ '^(A3012|A3022|A3042|A3052|A3062|A3072|A3082|A3092|A3102|A3112)[.](progress|progress_note)$'
      OR p_source_key ~ '^(A3011|A3021|A3041|A3051|A3061|A3071|A3091|A3101|A3111)[.]feasibility$'
      OR p_source_key ~ '^(A3013|A3033|A3043|A3053|A3063|A3073|A3083|A3093|A3103|A3113)[.]help_note$'
    THEN split_part(p_source_key, '.', 1)
  END
$$;
REVOKE ALL ON FUNCTION app.family_alliance_assertion_node(text) FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION app.family_alliance_assertion_scope(
  p_family_id uuid, p_case_id uuid, p_account_id uuid, p_person_id uuid
)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(
    public.app_current_purpose() = 'FAMILY_MANAGEMENT'
    AND public.app_family_id() = p_family_id
    AND public.app_account_id() = p_account_id
    AND public.app_person_id() = p_person_id
    AND EXISTS (
      SELECT FROM public.cases AS c
      JOIN public.families AS f ON f.id = c.family_id
      JOIN public.family_members AS m ON m.family_id = f.id AND m.person_id = f.created_by_person_id
      JOIN public.persons AS p ON p.id = m.person_id
      JOIN public.accounts AS account ON account.id = p.account_id AND account.status = 'ACTIVE'
      WHERE c.id = p_case_id AND f.id = p_family_id
        AND p.id = p_person_id AND account.id = p_account_id
    ), false
  )
$$;
REVOKE ALL ON FUNCTION app.family_alliance_assertion_scope(uuid,uuid,uuid,uuid)
  FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION app.family_alliance_assertion_utf16_length(p_body text)
RETURNS integer LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, pg_temp
AS $$
  SELECT length(p_body) + regexp_count(p_body COLLATE "C", U&'[\+010000-\+10FFFF]')
$$;
REVOKE ALL ON FUNCTION app.family_alliance_assertion_utf16_length(text) FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION app.family_alliance_assertion_body_valid(p_source_key text, p_body text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE STRICT SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_prefix text := 'DUFA:v1:' || p_source_key || ':';
  v_source_kind text := split_part(p_source_key, '.', 2);
  v_node_code text := app.family_alliance_assertion_node(p_source_key);
  v_target_code text;
  v_progress_kind text;
  v_json_text text;
  v_body jsonb;
BEGIN
  IF v_node_code IS NULL OR NOT starts_with(p_body, v_prefix) THEN
    RETURN false;
  END IF;
  v_json_text := substr(p_body, length(v_prefix) + 1);
  IF NOT (v_json_text IS JSON OBJECT WITH UNIQUE KEYS) THEN
    RETURN false;
  END IF;
  v_body := v_json_text::jsonb;
  IF v_source_kind IN ('progress_note', 'help_note') THEN
    RETURN coalesce(
      jsonb_typeof(v_body -> 'note') = 'string'
      AND (SELECT count(*) FROM jsonb_object_keys(v_body)) = 1
      AND app.family_alliance_assertion_utf16_length(v_body ->> 'note') BETWEEN 1 AND 4000,
      false
    );
  END IF;
  v_target_code := CASE left(v_node_code,4)
    WHEN 'A301' THEN 'SLEEP'
    WHEN 'A302' THEN 'EXERCISE'
    WHEN 'A304' THEN 'HOBBIES'
    WHEN 'A305' THEN 'CHORES'
    WHEN 'A306' THEN 'FAMILY_GATHERING'
    WHEN 'A307' THEN 'OUTDOOR_ACTIVITY'
    WHEN 'A308' THEN 'EMOTION_REGULATION_1'
    WHEN 'A309' THEN 'TIME_MANAGEMENT'
    WHEN 'A310' THEN 'FAMILY_RELATIONSHIP'
    WHEN 'A311' THEN 'EMOTION_REGULATION_2'
  END;
  v_progress_kind := CASE v_target_code
    WHEN 'EMOTION_REGULATION_1' THEN 'EMOTION_REGULATION_1'
    WHEN 'EMOTION_REGULATION_2' THEN 'EMOTION_REGULATION_2_LOG'
    ELSE 'GENERAL_MATRIX'
  END;
  RETURN coalesce(
    v_body ->> 'targetCode' = v_target_code
    AND jsonb_typeof(v_body -> v_source_kind) = 'object'
    AND (SELECT count(*) FROM jsonb_object_keys(v_body)) = 2
    AND (v_source_kind <> 'progress' OR v_body -> 'progress' ->> 'kind' = v_progress_kind),
    false
  );
EXCEPTION WHEN data_exception THEN
  -- A rejected JSON value must not reproduce the submitted text in the error.
  RETURN false;
END
$$;
REVOKE ALL ON FUNCTION app.family_alliance_assertion_body_valid(text,text) FROM PUBLIC, xiaoshuyin_app;

-- The normal INSERT grant must never manufacture the internal discriminator
-- or a reserved marker. Ordinary writers cannot advance a protected lineage.
CREATE FUNCTION app.guard_family_alliance_assertion_marker()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.family_alliance_body_source_key IS NOT NULL OR OLD.family_alliance_body_source_key IS NOT NULL)
       AND ROW(NEW.id,NEW.content,NEW.family_alliance_body_source_key,NEW.family_id,NEW.case_id,
         NEW.kind,NEW.source_kind,NEW.subject_person_id,NEW.source_person_id)
       IS DISTINCT FROM ROW(OLD.id,OLD.content,OLD.family_alliance_body_source_key,OLD.family_id,OLD.case_id,
         OLD.kind,OLD.source_kind,OLD.subject_person_id,OLD.source_person_id) THEN
      RAISE EXCEPTION 'FAMILY_ALLIANCE_ASSERTION_MARKER_IMMUTABLE' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.family_alliance_body_source_key IS NOT NULL
     OR starts_with(NEW.content, 'DUFA:internal:v1:') THEN
    IF current_user <> 'xiaoshuyin_migrator'
       OR NEW.family_alliance_body_source_key IS NULL
       OR NEW.content IS DISTINCT FROM (
         'DUFA:internal:v1:' || NEW.family_alliance_body_source_key || ':' || NEW.id::text
       ) THEN
      RAISE EXCEPTION 'FAMILY_ALLIANCE_ASSERTION_RESERVED_MARKER' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF current_user <> 'xiaoshuyin_migrator' AND NEW.supersedes_id IS NOT NULL AND EXISTS (
    SELECT FROM public.assertions AS prior
    WHERE prior.id = NEW.supersedes_id AND prior.family_alliance_body_source_key IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'FAMILY_ALLIANCE_ASSERTION_PROTECTED_LINEAGE' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.guard_family_alliance_assertion_marker() FROM PUBLIC, xiaoshuyin_app;
CREATE TRIGGER assertions_family_alliance_marker_guard
  BEFORE INSERT OR UPDATE OF id, content, family_alliance_body_source_key, family_id, case_id,
    kind, source_kind, subject_person_id, source_person_id ON public.assertions FOR EACH ROW
  EXECUTE FUNCTION app.guard_family_alliance_assertion_marker();

CREATE FUNCTION app.guard_family_alliance_assertion_body()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_parent public.assertions%ROWTYPE;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'FAMILY_ALLIANCE_ASSERTION_BODY_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO v_parent FROM public.assertions WHERE id = NEW.assertion_id;
  IF NOT FOUND OR v_parent.kind <> 'STATEMENT' OR v_parent.source_kind <> 'SELF_STATEMENT'
     OR v_parent.family_alliance_body_source_key IS NULL
     OR v_parent.subject_person_id IS DISTINCT FROM public.app_person_id()
     OR v_parent.source_person_id IS DISTINCT FROM public.app_person_id()
     OR NOT app.family_alliance_assertion_scope(
       v_parent.family_id, v_parent.case_id, public.app_account_id(), public.app_person_id()
     )
     OR app.family_alliance_assertion_utf16_length(NEW.body) <= 8000 THEN
    RAISE EXCEPTION 'FAMILY_ALLIANCE_ASSERTION_BODY_INVALID' USING ERRCODE = '23514';
  END IF;
  IF NOT coalesce(app.family_alliance_assertion_body_valid(v_parent.family_alliance_body_source_key,NEW.body),false) THEN
    RAISE EXCEPTION 'FAMILY_ALLIANCE_ASSERTION_CONTENT_INVALID'
      USING ERRCODE = '23514', CONSTRAINT = 'family_alliance_assertion_content';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.guard_family_alliance_assertion_body() FROM PUBLIC, xiaoshuyin_app;
CREATE TRIGGER assertion_structured_bodies_guard
  BEFORE INSERT OR UPDATE OR DELETE ON app.assertion_structured_bodies FOR EACH ROW
  EXECUTE FUNCTION app.guard_family_alliance_assertion_body();

CREATE FUNCTION app.family_alliance_assertion_completion()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_node_code text := app.family_alliance_assertion_node(NEW.family_alliance_body_source_key);
  v_reference jsonb := jsonb_build_array(jsonb_build_object('type','ASSERTION','id',NEW.id));
  v_xid xid := pg_current_xact_id()::xid;
BEGIN
  IF v_node_code IS NULL OR NOT EXISTS (
    SELECT FROM app.assertion_structured_bodies WHERE assertion_id = NEW.id
  ) OR NOT EXISTS (
    SELECT FROM public.scene_node_states AS node
    JOIN public.case_events AS event ON event.family_id = node.family_id AND event.case_id = node.case_id
    WHERE node.case_id = NEW.case_id AND node.family_id = NEW.family_id
      AND node.xmin = v_xid AND event.xmin = v_xid
      AND node.status = 'COMPLETED' AND node.node_code = v_node_code
      AND node.scene_package_version = 'v1' AND node.output_refs @> v_reference
      AND event.event_type = 'CASE_DIGITAL_USE_NODE_COMPLETED'
      AND event.actor_account_id = public.app_account_id()
      AND event.metadata ->> 'scenePackageVersion' = node.scene_package_version
      AND event.metadata ->> 'nodeCode' = node.node_code
      AND event.metadata ->> 'nodeRevision' = node.revision::text
      AND event.metadata -> 'outputRefs' @> v_reference
  ) THEN
    RAISE EXCEPTION 'FAMILY_ALLIANCE_ASSERTION_COMPLETION_REQUIRED' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.family_alliance_assertion_completion() FROM PUBLIC, xiaoshuyin_app;
CREATE CONSTRAINT TRIGGER family_alliance_assertion_completion
  AFTER INSERT ON public.assertions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.family_alliance_body_source_key IS NOT NULL)
  EXECUTE FUNCTION app.family_alliance_assertion_completion();

-- The finite writer is called only after the ordinary Evidence validation,
-- Compliance checks and existing Scene locks. Recheck identity and scope in
-- SQL before taking a parent lock or writing a private body.
CREATE FUNCTION app.write_family_alliance_assertion(
  p_family_id uuid, p_case_id uuid, p_account_id uuid, p_person_id uuid, p_source_key text,
  p_subject_person_id uuid, p_source_kind public.provenance_source, p_source_person_id uuid,
  p_kind public.assertion_kind, p_source_message_id uuid, p_time_state public.evidence_time_state,
  p_occurred_at timestamptz, p_valid_from timestamptz, p_valid_until timestamptz,
  p_confirmation_status public.evidence_confirmation_status, p_supersedes_id uuid, p_body text
)
RETURNS TABLE(id uuid, recorded_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_prefix text := 'DUFA:v1:' || p_source_key || ':';
  v_previous_ids uuid[];
  v_id uuid := pg_catalog.uuidv7();
  v_extended boolean;
BEGIN
  IF NOT app.family_alliance_assertion_scope(p_family_id,p_case_id,p_account_id,p_person_id)
     OR p_kind IS DISTINCT FROM 'STATEMENT'::public.assertion_kind
     OR p_source_kind IS DISTINCT FROM 'SELF_STATEMENT'::public.provenance_source
     OR p_subject_person_id IS DISTINCT FROM p_person_id
     OR p_source_person_id IS DISTINCT FROM p_person_id
     OR (p_source_message_id IS NOT NULL AND NOT EXISTS (
       SELECT FROM public.dialogue_messages AS message
       WHERE message.id = p_source_message_id AND message.family_id = p_family_id
         AND message.case_id = p_case_id AND message.source_person_id = p_person_id
     )) THEN
    RAISE EXCEPTION 'FAMILY_ALLIANCE_ASSERTION_SCOPE_DENIED' USING ERRCODE = '42501';
  END IF;
  v_extended := app.family_alliance_assertion_utf16_length(p_body) > 8000;
  IF app.family_alliance_assertion_node(p_source_key) IS NULL OR p_body IS NULL
     OR (NOT v_extended AND NOT app.family_alliance_assertion_body_valid(p_source_key,p_body)) THEN
    RAISE EXCEPTION 'FAMILY_ALLIANCE_ASSERTION_CONTENT_INVALID'
      USING ERRCODE = '23514', CONSTRAINT = 'family_alliance_assertion_content';
  END IF;
  PERFORM FROM public.cases c WHERE c.id = p_case_id AND c.family_id = p_family_id FOR UPDATE;
  SELECT array_agg(prior.id) INTO v_previous_ids FROM public.assertions prior
  WHERE prior.family_id = p_family_id AND prior.case_id = p_case_id
    AND prior.source_person_id = p_person_id AND prior.subject_person_id = p_person_id
    AND prior.kind = 'STATEMENT' AND prior.source_kind = 'SELF_STATEMENT'
    AND (prior.family_alliance_body_source_key = p_source_key
      OR (prior.family_alliance_body_source_key IS NULL AND starts_with(prior.content,v_prefix)))
    AND NOT EXISTS (SELECT FROM public.assertions AS successor WHERE successor.supersedes_id = prior.id);
  IF v_previous_ids IS DISTINCT FROM (CASE WHEN p_supersedes_id IS NULL
      THEN NULL::uuid[] ELSE ARRAY[p_supersedes_id] END) THEN
    RAISE EXCEPTION 'FAMILY_ALLIANCE_ASSERTION_LINEAGE_INVALID'
      USING ERRCODE = '23514', CONSTRAINT = 'family_alliance_assertion_lineage';
  END IF;
  RETURN QUERY INSERT INTO public.assertions AS assertion
    (id,family_id,case_id,subject_person_id,source_kind,source_person_id,source_message_id,
     occurred_time_state,occurred_at,valid_from,valid_until,confirmation_status,supersedes_id,
     kind,content,family_alliance_body_source_key)
  VALUES (v_id,p_family_id,p_case_id,p_subject_person_id,p_source_kind,p_source_person_id,
     p_source_message_id,p_time_state,p_occurred_at,p_valid_from,p_valid_until,
     p_confirmation_status,p_supersedes_id,p_kind,
     CASE WHEN v_extended THEN 'DUFA:internal:v1:' || p_source_key || ':' || v_id::text ELSE p_body END,
     CASE WHEN v_extended THEN p_source_key END)
  RETURNING assertion.id, assertion.recorded_at;
  IF v_extended THEN
    INSERT INTO app.assertion_structured_bodies (assertion_id,body) VALUES (v_id,p_body);
  END IF;
END
$$;
REVOKE ALL ON FUNCTION app.write_family_alliance_assertion(
  uuid,uuid,uuid,uuid,text,uuid,public.provenance_source,uuid,public.assertion_kind,uuid,
  public.evidence_time_state,timestamptz,timestamptz,timestamptz,public.evidence_confirmation_status,uuid,text
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.write_family_alliance_assertion(
  uuid,uuid,uuid,uuid,text,uuid,public.provenance_source,uuid,public.assertion_kind,uuid,
  public.evidence_time_state,timestamptz,timestamptz,timestamptz,public.evidence_confirmation_status,uuid,text
) TO xiaoshuyin_app;

CREATE FUNCTION app.read_family_alliance_assertion_body(
  p_id uuid, p_family_id uuid, p_case_id uuid, p_account_id uuid, p_person_id uuid, p_source_key text
)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_node_code text := app.family_alliance_assertion_node(p_source_key);
  v_body text;
BEGIN
  IF v_node_code IS NULL
     OR NOT app.family_alliance_assertion_scope(p_family_id,p_case_id,p_account_id,p_person_id) THEN
    RETURN NULL;
  END IF;
  SELECT CASE WHEN a.family_alliance_body_source_key IS NULL THEN a.content ELSE b.body END
    INTO v_body
    FROM public.assertions AS a
    LEFT JOIN app.assertion_structured_bodies AS b ON b.assertion_id = a.id
    WHERE a.id = p_id AND a.family_id = p_family_id AND a.case_id = p_case_id
      AND a.kind = 'STATEMENT' AND a.source_kind = 'SELF_STATEMENT'
      AND a.subject_person_id = p_person_id AND a.source_person_id = p_person_id
      AND (
        (a.family_alliance_body_source_key = p_source_key
          AND a.content = 'DUFA:internal:v1:' || p_source_key || ':' || a.id::text)
        OR (a.family_alliance_body_source_key IS NULL
          AND starts_with(a.content,'DUFA:v1:' || p_source_key || ':')
          AND EXISTS (
            SELECT FROM public.case_events AS event
            WHERE event.case_id = p_case_id AND event.family_id = p_family_id
              AND event.actor_account_id = p_account_id
              AND event.event_type = 'CASE_DIGITAL_USE_NODE_COMPLETED'
              AND event.metadata ->> 'nodeCode' = v_node_code
              AND event.metadata ->> 'scenePackageVersion' = 'v1'
              AND event.metadata -> 'outputRefs' @> jsonb_build_array(jsonb_build_object('type','ASSERTION','id',p_id))
          ))
      );
  RETURN v_body;
END
$$;
REVOKE ALL ON FUNCTION app.read_family_alliance_assertion_body(uuid,uuid,uuid,uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_family_alliance_assertion_body(uuid,uuid,uuid,uuid,uuid,text) TO xiaoshuyin_app;
