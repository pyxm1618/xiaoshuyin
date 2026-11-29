-- V1 Goal responsibility requires the actor's current, action-specific authority.
-- The existing dialogue store does not attest permission to use another
-- participant's message in a shared Goal. A Goal writer can explicitly cite
-- their own authenticated Case message for their own responsibility.
CREATE FUNCTION app.goal_responsibilities_supported(
  p_case_id uuid,
  p_responsibilities jsonb
) RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_responsibility jsonb;
  v_ref jsonb;
  v_action text;
BEGIN
  IF p_case_id IS NULL OR jsonb_typeof(p_responsibilities) IS DISTINCT FROM 'array' THEN
    RETURN false;
  END IF;
  IF jsonb_array_length(p_responsibilities) = 0 THEN
    RETURN true;
  END IF;

  IF app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT'
     OR app_family_id() IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM public.persons p
        WHERE p.id=app_person_id()
          AND p.account_id=app_account_id()
     )
  THEN
    RETURN false;
  END IF;

  -- Pin current participation so withdrawal cannot race a successful check.
  PERFORM 1 FROM public.case_participants cp
   WHERE cp.family_id=app_family_id()
     AND cp.case_id=p_case_id
     AND cp.person_id=app_person_id()
     AND cp.state='ACTIVE'
   FOR SHARE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  FOR v_responsibility IN SELECT value FROM jsonb_array_elements(p_responsibilities)
  LOOP
    IF jsonb_typeof(v_responsibility) IS DISTINCT FROM 'object'
       OR lower(v_responsibility->>'personId') IS DISTINCT FROM app_person_id()::text
       OR jsonb_typeof(v_responsibility->'responsibility') IS DISTINCT FROM 'string'
       OR jsonb_typeof(v_responsibility->'evidenceRefs') IS DISTINCT FROM 'array'
    THEN
      RETURN false;
    END IF;
    v_action := regexp_replace(v_responsibility->>'responsibility', '^[[:space:]]+|[[:space:]]+$', '', 'g');
    IF v_action='' OR jsonb_array_length(v_responsibility->'evidenceRefs')=0 THEN
      RETURN false;
    END IF;

    FOR v_ref IN SELECT value FROM jsonb_array_elements(v_responsibility->'evidenceRefs')
    LOOP
      IF v_ref->>'type' IS DISTINCT FROM 'DIALOGUE_MESSAGE'
         OR COALESCE(v_ref->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN
        RETURN false;
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM public.dialogue_messages d
         WHERE d.id=(v_ref->>'id')::uuid
           AND d.case_id=p_case_id
           AND d.family_id=app_family_id()
           AND d.source_person_id=app_person_id()
           AND d.actor_account_id=app_account_id()
           AND regexp_replace(d.content, '^[[:space:]]+|[[:space:]]+$', '', 'g')=v_action
      ) THEN
        RETURN false;
      END IF;
    END LOOP;
  END LOOP;
  RETURN true;
END
$function$;

REVOKE ALL ON FUNCTION app.goal_responsibilities_supported(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.goal_responsibilities_supported(uuid, jsonb) TO xiaoshuyin_app;

-- The formal transition's Goal write and Case phase advancement are atomic.
-- This guard covers direct calls to the existing transition, including drafts
-- persisted before the source check. It does not rewrite historical rows.
CREATE FUNCTION app.guard_goal_responsibility_confirmation() RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $function$
BEGIN
  IF OLD.confirmation_state IS DISTINCT FROM NEW.confirmation_state
     AND NEW.confirmation_state='CONFIRMED'
     AND NOT app.goal_responsibilities_supported(NEW.case_id, NEW.participant_responsibilities)
  THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_PARTICIPANT_EVIDENCE_INVALID' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION app.guard_goal_responsibility_confirmation() FROM PUBLIC;
CREATE TRIGGER goals_responsibility_confirmation_guard
  BEFORE UPDATE OF confirmation_state ON public.goals
  FOR EACH ROW EXECUTE FUNCTION app.guard_goal_responsibility_confirmation();
