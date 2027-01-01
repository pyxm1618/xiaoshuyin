-- Common Core Goal: a caregiver's explicit, version-bound account, not a professional judgment.
-- Do not annotate historical versions. 039 immutable guard, 059 responsibility and authority remain active.
ALTER TABLE public.goals ADD COLUMN clarification jsonb;

-- Only an explicitly structured, unconfirmed draft may record that no actual protection
-- has yet been established. Existing rows and the original confirmed minimum are unchanged.
ALTER TABLE public.goals DROP CONSTRAINT goals_protective_conditions_check;
ALTER TABLE public.goals ADD CONSTRAINT goals_protective_conditions_check CHECK (
  jsonb_typeof(protective_conditions)='array' AND (
    jsonb_array_length(protective_conditions)>=1 OR
    (confirmation_state='UNCONFIRMED' AND clarification IS NOT NULL
      AND jsonb_typeof(clarification)='object')
  )
);

-- Formal eligibility only. Fixed Unicode Default_Ignorable_Code_Point + Cc
-- ranges (U+0000 cannot exist in PostgreSQL text), and Unicode White_Space
-- plus outer General_Category=Punctuation trim (fixed Node26 Unicode 17.0).
-- The explicit btrim character set avoids locale-dependent punctuation
-- classification and preserves interior punctuation and whitespace.
-- Original saved text is never normalized or replaced. C collation
-- makes code-point ranges independent of the application's locale.
CREATE FUNCTION app.goal_visible_eligibility_text(p_value text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $function$
  SELECT btrim(
    regexp_replace(COALESCE(p_value,'') COLLATE "C",
      U&'[\0001-\001F\007F-\009F\00AD\034F\061C\115F-\1160\17B4-\17B5\180B-\180F\200B-\200F\202A-\202E\2060-\206F\3164\FE00-\FE0F\FEFF\FFA0\FFF0-\FFF8\+01BCA0-\+01BCA3\+01D173-\+01D17A\+0E0000-\+0E0FFF]','','g'),
    U&'\0009\000A\000B\000C\000D\0020\0021\0022\0023\0025\0026\0027\0028\0029\002A\002C\002D\002E\002F\003A\003B\003F\0040\005B\005C\005D\005F\007B\007D\0085' ||
    U&'\00A0\00A1\00A7\00AB\00B6\00B7\00BB\00BF\037E\0387\055A\055B\055C\055D\055E\055F\0589\058A\05BE\05C0\05C3\05C6\05F3\05F4\0609\060A\060C\060D\061B\061D' ||
    U&'\061E\061F\066A\066B\066C\066D\06D4\0700\0701\0702\0703\0704\0705\0706\0707\0708\0709\070A\070B\070C\070D\07F7\07F8\07F9\0830\0831\0832\0833\0834\0835' ||
    U&'\0836\0837\0838\0839\083A\083B\083C\083D\083E\085E\0964\0965\0970\09FD\0A76\0AF0\0C77\0C84\0DF4\0E4F\0E5A\0E5B\0F04\0F05\0F06\0F07\0F08\0F09\0F0A\0F0B' ||
    U&'\0F0C\0F0D\0F0E\0F0F\0F10\0F11\0F12\0F14\0F3A\0F3B\0F3C\0F3D\0F85\0FD0\0FD1\0FD2\0FD3\0FD4\0FD9\0FDA\104A\104B\104C\104D\104E\104F\10FB\1360\1361\1362' ||
    U&'\1363\1364\1365\1366\1367\1368\1400\166E\1680\169B\169C\16EB\16EC\16ED\1735\1736\17D4\17D5\17D6\17D8\17D9\17DA\1800\1801\1802\1803\1804\1805\1806\1807' ||
    U&'\1808\1809\180A\1944\1945\1A1E\1A1F\1AA0\1AA1\1AA2\1AA3\1AA4\1AA5\1AA6\1AA8\1AA9\1AAA\1AAB\1AAC\1AAD\1B4E\1B4F\1B5A\1B5B\1B5C\1B5D\1B5E\1B5F\1B60\1B7D' ||
    U&'\1B7E\1B7F\1BFC\1BFD\1BFE\1BFF\1C3B\1C3C\1C3D\1C3E\1C3F\1C7E\1C7F\1CC0\1CC1\1CC2\1CC3\1CC4\1CC5\1CC6\1CC7\1CD3\2000\2001\2002\2003\2004\2005\2006\2007' ||
    U&'\2008\2009\200A\2010\2011\2012\2013\2014\2015\2016\2017\2018\2019\201A\201B\201C\201D\201E\201F\2020\2021\2022\2023\2024\2025\2026\2027\2028\2029\202F' ||
    U&'\2030\2031\2032\2033\2034\2035\2036\2037\2038\2039\203A\203B\203C\203D\203E\203F\2040\2041\2042\2043\2045\2046\2047\2048\2049\204A\204B\204C\204D\204E' ||
    U&'\204F\2050\2051\2053\2054\2055\2056\2057\2058\2059\205A\205B\205C\205D\205E\205F\207D\207E\208D\208E\2308\2309\230A\230B\2329\232A\2768\2769\276A\276B' ||
    U&'\276C\276D\276E\276F\2770\2771\2772\2773\2774\2775\27C5\27C6\27E6\27E7\27E8\27E9\27EA\27EB\27EC\27ED\27EE\27EF\2983\2984\2985\2986\2987\2988\2989\298A' ||
    U&'\298B\298C\298D\298E\298F\2990\2991\2992\2993\2994\2995\2996\2997\2998\29D8\29D9\29DA\29DB\29FC\29FD\2CF9\2CFA\2CFB\2CFC\2CFE\2CFF\2D70\2E00\2E01\2E02' ||
    U&'\2E03\2E04\2E05\2E06\2E07\2E08\2E09\2E0A\2E0B\2E0C\2E0D\2E0E\2E0F\2E10\2E11\2E12\2E13\2E14\2E15\2E16\2E17\2E18\2E19\2E1A\2E1B\2E1C\2E1D\2E1E\2E1F\2E20' ||
    U&'\2E21\2E22\2E23\2E24\2E25\2E26\2E27\2E28\2E29\2E2A\2E2B\2E2C\2E2D\2E2E\2E30\2E31\2E32\2E33\2E34\2E35\2E36\2E37\2E38\2E39\2E3A\2E3B\2E3C\2E3D\2E3E\2E3F' ||
    U&'\2E40\2E41\2E42\2E43\2E44\2E45\2E46\2E47\2E48\2E49\2E4A\2E4B\2E4C\2E4D\2E4E\2E4F\2E52\2E53\2E54\2E55\2E56\2E57\2E58\2E59\2E5A\2E5B\2E5C\2E5D\3000\3001' ||
    U&'\3002\3003\3008\3009\300A\300B\300C\300D\300E\300F\3010\3011\3014\3015\3016\3017\3018\3019\301A\301B\301C\301D\301E\301F\3030\303D\30A0\30FB\A4FE\A4FF' ||
    U&'\A60D\A60E\A60F\A673\A67E\A6F2\A6F3\A6F4\A6F5\A6F6\A6F7\A874\A875\A876\A877\A8CE\A8CF\A8F8\A8F9\A8FA\A8FC\A92E\A92F\A95F\A9C1\A9C2\A9C3\A9C4\A9C5\A9C6' ||
    U&'\A9C7\A9C8\A9C9\A9CA\A9CB\A9CC\A9CD\A9DE\A9DF\AA5C\AA5D\AA5E\AA5F\AADE\AADF\AAF0\AAF1\ABEB\FD3E\FD3F\FE10\FE11\FE12\FE13\FE14\FE15\FE16\FE17\FE18\FE19' ||
    U&'\FE30\FE31\FE32\FE33\FE34\FE35\FE36\FE37\FE38\FE39\FE3A\FE3B\FE3C\FE3D\FE3E\FE3F\FE40\FE41\FE42\FE43\FE44\FE45\FE46\FE47\FE48\FE49\FE4A\FE4B\FE4C\FE4D' ||
    U&'\FE4E\FE4F\FE50\FE51\FE52\FE54\FE55\FE56\FE57\FE58\FE59\FE5A\FE5B\FE5C\FE5D\FE5E\FE5F\FE60\FE61\FE63\FE68\FE6A\FE6B\FF01\FF02\FF03\FF05\FF06\FF07\FF08' ||
    U&'\FF09\FF0A\FF0C\FF0D\FF0E\FF0F\FF1A\FF1B\FF1F\FF20\FF3B\FF3C\FF3D\FF3F\FF5B\FF5D\FF5F\FF60\FF61\FF62\FF63\FF64\FF65\+010100\+010101\+010102\+01039F\+0103D0\+01056F\+010857' ||
    U&'\+01091F\+01093F\+010A50\+010A51\+010A52\+010A53\+010A54\+010A55\+010A56\+010A57\+010A58\+010A7F\+010AF0\+010AF1\+010AF2\+010AF3\+010AF4\+010AF5\+010AF6\+010B39\+010B3A\+010B3B\+010B3C\+010B3D\+010B3E\+010B3F\+010B99\+010B9A\+010B9B\+010B9C' ||
    U&'\+010D6E\+010EAD\+010ED0\+010F55\+010F56\+010F57\+010F58\+010F59\+010F86\+010F87\+010F88\+010F89\+011047\+011048\+011049\+01104A\+01104B\+01104C\+01104D\+0110BB\+0110BC\+0110BE\+0110BF\+0110C0\+0110C1\+011140\+011141\+011142\+011143\+011174' ||
    U&'\+011175\+0111C5\+0111C6\+0111C7\+0111C8\+0111CD\+0111DB\+0111DD\+0111DE\+0111DF\+011238\+011239\+01123A\+01123B\+01123C\+01123D\+0112A9\+0113D4\+0113D5\+0113D7\+0113D8\+01144B\+01144C\+01144D\+01144E\+01144F\+01145A\+01145B\+01145D\+0114C6' ||
    U&'\+0115C1\+0115C2\+0115C3\+0115C4\+0115C5\+0115C6\+0115C7\+0115C8\+0115C9\+0115CA\+0115CB\+0115CC\+0115CD\+0115CE\+0115CF\+0115D0\+0115D1\+0115D2\+0115D3\+0115D4\+0115D5\+0115D6\+0115D7\+011641\+011642\+011643\+011660\+011661\+011662\+011663' ||
    U&'\+011664\+011665\+011666\+011667\+011668\+011669\+01166A\+01166B\+01166C\+0116B9\+01173C\+01173D\+01173E\+01183B\+011944\+011945\+011946\+0119E2\+011A3F\+011A40\+011A41\+011A42\+011A43\+011A44\+011A45\+011A46\+011A9A\+011A9B\+011A9C\+011A9E' ||
    U&'\+011A9F\+011AA0\+011AA1\+011AA2\+011B00\+011B01\+011B02\+011B03\+011B04\+011B05\+011B06\+011B07\+011B08\+011B09\+011BE1\+011C41\+011C42\+011C43\+011C44\+011C45\+011C70\+011C71\+011EF7\+011EF8\+011F43\+011F44\+011F45\+011F46\+011F47\+011F48' ||
    U&'\+011F49\+011F4A\+011F4B\+011F4C\+011F4D\+011F4E\+011F4F\+011FFF\+012470\+012471\+012472\+012473\+012474\+012FF1\+012FF2\+016A6E\+016A6F\+016AF5\+016B37\+016B38\+016B39\+016B3A\+016B3B\+016B44\+016D6D\+016D6E\+016D6F\+016E97\+016E98\+016E99' ||
    U&'\+016E9A\+016FE2\+01BC9F\+01DA87\+01DA88\+01DA89\+01DA8A\+01DA8B\+01E5FF\+01E95E\+01E95F');
$function$;
REVOKE ALL ON FUNCTION app.goal_visible_eligibility_text(text) FROM PUBLIC, xiaoshuyin_app;
CREATE FUNCTION app.goal_actual_required_text(p_value text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $function$
  SELECT app.goal_visible_eligibility_text(p_value) NOT IN ('','无');
$function$;
REVOKE ALL ON FUNCTION app.goal_actual_required_text(text) FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION app.goal_clarification_valid(c jsonb, conditions jsonb, ready boolean, digital_use boolean, target text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $function$
DECLARE item jsonb; k text; part text; idx numeric;
BEGIN
  IF c IS NULL THEN RETURN NOT ready; END IF;
  IF jsonb_typeof(c) IS DISTINCT FROM 'object' OR jsonb_typeof(conditions) IS DISTINCT FROM 'array'
    OR (c-ARRAY['statementVersion','intent','reduction','protections','observableChange','originalExpectation']) <> '{}'::jsonb
    THEN RETURN false; END IF;
  IF c ? 'statementVersion' AND (jsonb_typeof(c->'statementVersion') IS DISTINCT FROM 'string' OR c->>'statementVersion'<>'PERSONAL_GOAL_V2') THEN RETURN false; END IF;
  IF c ? 'intent' AND (jsonb_typeof(c->'intent') IS DISTINCT FROM 'string' OR c->>'intent' NOT IN ('OBSERVABLE_CHANGE','OBEDIENCE_ONLY','DURATION_ONLY','UNSURE')) THEN RETURN false; END IF;
  IF c ? 'reduction' AND (jsonb_typeof(c->'reduction') IS DISTINCT FROM 'string' OR c->>'reduction' NOT IN ('YES','NO','UNSURE')) THEN RETURN false; END IF;
  FOREACH part IN ARRAY ARRAY['observableChange','originalExpectation'] LOOP
    IF c ? part AND (jsonb_typeof(c->part) IS DISTINCT FROM 'string' OR length(c->>part)>(CASE WHEN part='originalExpectation' THEN 4000 ELSE 2000 END)) THEN RETURN false; END IF;
  END LOOP;
  IF ready AND (jsonb_array_length(conditions)=0 OR c->>'statementVersion' IS DISTINCT FROM 'PERSONAL_GOAL_V2' OR c->>'intent' IS DISTINCT FROM 'OBSERVABLE_CHANGE'
    OR COALESCE(c->>'reduction','') NOT IN ('YES','NO') OR NOT app.goal_actual_required_text(c->>'observableChange')
    OR c->>'observableChange' IS DISTINCT FROM target OR NOT app.goal_actual_required_text(target)
    OR app.goal_visible_eligibility_text(target)='让孩子听话') THEN RETURN false; END IF;
  IF c ? 'protections' AND (jsonb_typeof(c->'protections') IS DISTINCT FROM 'object'
    OR ((c->'protections')-ARRAY['sleep','necessaryLearningOrContact','familyConflict']) <> '{}'::jsonb) THEN RETURN false; END IF;
  FOREACH k IN ARRAY ARRAY['sleep','necessaryLearningOrContact','familyConflict'] LOOP
    item := c->'protections'->k;
    IF item IS NULL THEN
      IF ready AND digital_use THEN RETURN false; END IF;
    ELSIF jsonb_typeof(item) IS DISTINCT FROM 'object' THEN RETURN false;
    ELSIF item->>'kind'='CONDITION' THEN
      IF ready AND digital_use THEN RETURN false; END IF;
      IF (item-ARRAY['kind','index'])<>'{}'::jsonb OR jsonb_typeof(item->'index') IS DISTINCT FROM 'number' THEN RETURN false; END IF;
      idx := (item->>'index')::numeric;
      IF idx<>trunc(idx) OR idx<0 OR idx>=jsonb_array_length(conditions) THEN RETURN false; END IF;
      IF jsonb_typeof(conditions->idx::integer) IS DISTINCT FROM 'string' OR (conditions->>idx::integer) !~ '[^[:space:]]' THEN RETURN false; END IF;
    ELSIF item->>'kind'='PROVIDED' THEN
      IF (item-ARRAY['kind','index','condition','caregiverAction','observation'])<>'{}'::jsonb THEN RETURN false; END IF;
      FOREACH part IN ARRAY ARRAY['condition','caregiverAction','observation'] LOOP
        IF item ? part AND (jsonb_typeof(item->part) IS DISTINCT FROM 'string' OR length(item->>part)>2000) THEN RETURN false; END IF;
        IF ready AND digital_use AND NOT app.goal_actual_required_text(item->>part) THEN RETURN false; END IF;
      END LOOP;
      IF item ? 'index' THEN
        IF jsonb_typeof(item->'index') IS DISTINCT FROM 'number' THEN RETURN false; END IF;
        idx := (item->>'index')::numeric;
        IF idx<>trunc(idx) OR idx<0 OR idx>=jsonb_array_length(conditions) THEN RETURN false; END IF;
        IF jsonb_typeof(conditions->idx::integer) IS DISTINCT FROM 'string' OR COALESCE(item->>'condition','') !~ '[^[:space:]]'
          OR conditions->>idx::integer IS DISTINCT FROM item->>'condition' THEN RETURN false; END IF;
      ELSIF ready AND digital_use THEN RETURN false;
      END IF;
    ELSIF item->>'kind'='NOT_APPLICABLE' THEN
      IF (item-ARRAY['kind','reason'])<>'{}'::jsonb OR (item ? 'reason' AND (jsonb_typeof(item->'reason') IS DISTINCT FROM 'string' OR length(item->>'reason')>2000)) THEN RETURN false; END IF;
      IF ready AND digital_use AND NOT app.goal_actual_required_text(item->>'reason') THEN RETURN false; END IF;
    ELSIF item->>'kind' IN ('NONE','UNKNOWN') THEN
      IF (item-ARRAY['kind'])<>'{}'::jsonb OR (ready AND digital_use) THEN RETURN false; END IF;
    ELSE RETURN false; END IF;
  END LOOP;
  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION app.goal_clarification_valid(jsonb,jsonb,boolean,boolean,text) FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION app.guard_goal_explicit_clarification() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $function$
BEGIN
  IF TG_OP='UPDATE' AND NEW.clarification IS DISTINCT FROM OLD.clarification THEN
    RAISE EXCEPTION 'GOAL_CONTRACT_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  IF NOT app.goal_clarification_valid(NEW.clarification,NEW.protective_conditions,false,false,NEW.target_description) THEN
    RAISE EXCEPTION 'GOAL_CONTRACT_INVALID' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION app.guard_goal_explicit_clarification() FROM PUBLIC, xiaoshuyin_app;
CREATE TRIGGER goals_guard_explicit_clarification BEFORE INSERT OR UPDATE OF clarification ON public.goals
FOR EACH ROW EXECUTE FUNCTION app.guard_goal_explicit_clarification();

-- Retain the existing 077 wrapper, its transaction lock choice and release clock.
CREATE OR REPLACE FUNCTION app.goal_self_responsibility_valid_at(
  p_goal_row_id uuid,
  p_assertion_id uuid,
  p_person_id uuid,
  p_action text,
  p_release_at timestamptz,
  p_nowait_extra_locks boolean DEFAULT false
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  goal_row public.goals%ROWTYPE;
  basis public.goals%ROWTYPE;
  family_scope uuid := public.app_family_id();
  participation_scope uuid;
  guard_xid xid8 := pg_current_xact_id();
  guard_pid integer := pg_backend_pid();
  eval_at timestamptz := coalesce(p_release_at, clock_timestamp());
  source_ok boolean;
BEGIN
  SELECT g.* INTO goal_row FROM public.goals g
   WHERE g.id = p_goal_row_id
     AND g.family_id = family_scope
     AND g.lifecycle_status = 'ACTIVE'
     AND g.review_state = 'CURRENT';
  IF NOT FOUND OR goal_row.version <= 1 OR p_person_id = goal_row.saved_by_person_id
     OR p_action IS NULL OR btrim(p_action) = '' THEN
    RETURN false;
  END IF;

  SELECT g.* INTO basis FROM public.goals g
   WHERE g.goal_id = goal_row.goal_id
     AND g.version = goal_row.version - 1
     AND g.case_id = goal_row.case_id
     AND g.family_id = family_scope
     AND g.confirmation_state = 'UNCONFIRMED'
     AND g.lifecycle_status = 'SUPERSEDED';
  IF NOT FOUND OR goal_row.supersedes_version IS DISTINCT FROM basis.version OR
     ROW(goal_row.problem_formulation_id, goal_row.problem_formulation_version, goal_row.baseline_refs,
         goal_row.target_description, goal_row.observation_method, goal_row.observation_window,
         goal_row.protective_conditions, goal_row.parent_actions, goal_row.review_point, goal_row.saved_by_person_id, goal_row.clarification)
     IS DISTINCT FROM
     ROW(basis.problem_formulation_id, basis.problem_formulation_version, basis.baseline_refs,
         basis.target_description, basis.observation_method, basis.observation_window,
         basis.protective_conditions, basis.parent_actions, basis.review_point, basis.saved_by_person_id, basis.clarification)
  THEN
    RETURN false;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(goal_row.participant_responsibilities) r
     WHERE r->>'personId' = p_person_id::text
       AND r->>'responsibility' = p_action
       AND r->'evidenceRefs' @> jsonb_build_array(jsonb_build_object('type', 'ASSERTION', 'id', p_assertion_id))
  ) OR NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(goal_row.dependency_refs) d
     WHERE d = jsonb_build_object('type', 'EVIDENCE', 'evidence', jsonb_build_object('type', 'ASSERTION', 'id', p_assertion_id))
  ) OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(goal_row.baseline_refs) r
     WHERE r->>'type' = 'ASSERTION' AND lower(r->>'id') = p_assertion_id::text
  ) OR EXISTS (
    SELECT 1 FROM public.problem_formulations f
      CROSS JOIN LATERAL jsonb_array_elements(f.evidence_refs || f.dependency_refs) d
     WHERE f.id = goal_row.problem_formulation_id
       AND f.family_id = family_scope
       AND f.case_id = goal_row.case_id
       AND ((d->>'type' = 'ASSERTION' AND lower(d->>'id') = p_assertion_id::text)
         OR (d->>'type' = 'EVIDENCE' AND d->'evidence'->>'type' = 'ASSERTION'
           AND lower(d->'evidence'->>'id') = p_assertion_id::text))
  ) THEN
    RETURN false;
  END IF;

  IF p_nowait_extra_locks THEN
    -- Bridge reads may follow Family -> Case -> Goal before inspecting another
    -- participant's Account/Person. Fail immediately with 55P03 instead of
    -- inverting lock order against Account -> Family writers.
    SELECT cp.id INTO participation_scope
      FROM public.case_participants cp
      JOIN public.family_members m ON m.family_id = cp.family_id AND m.person_id = cp.person_id
      JOIN public.person_compliance_profiles p ON p.person_id = cp.person_id
      JOIN public.persons s ON s.id = cp.person_id
      JOIN public.accounts a ON a.id = s.account_id AND a.status = 'ACTIVE'
     WHERE cp.family_id = family_scope
       AND cp.case_id = goal_row.case_id
       AND cp.person_id = p_person_id
       AND cp.state = 'ACTIVE'
       AND p.age_band = 'MINOR_14_17'
       AND p.minor_mode
       FOR SHARE OF cp, p, m, s, a NOWAIT;
  ELSE
    SELECT cp.id INTO participation_scope
      FROM public.case_participants cp
      JOIN public.family_members m ON m.family_id = cp.family_id AND m.person_id = cp.person_id
      JOIN public.person_compliance_profiles p ON p.person_id = cp.person_id
      JOIN public.persons s ON s.id = cp.person_id
      JOIN public.accounts a ON a.id = s.account_id AND a.status = 'ACTIVE'
     WHERE cp.family_id = family_scope
       AND cp.case_id = goal_row.case_id
       AND cp.person_id = p_person_id
       AND cp.state = 'ACTIVE'
       AND p.age_band = 'MINOR_14_17'
       AND p.minor_mode
       FOR SHARE OF cp, p;
  END IF;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  INSERT INTO app.goal_responsibility_access VALUES
    (guard_pid, guard_xid, p_assertion_id, 'READ_ORIGIN', family_scope, goal_row.case_id, participation_scope, p_person_id),
    (guard_pid, guard_xid, p_assertion_id, 'LINEAGE_EXISTS', family_scope, goal_row.case_id, participation_scope, p_person_id);

  BEGIN
    PERFORM 1 FROM public.assertions a
     WHERE a.id = p_assertion_id
       AND a.responsibility_event = 'CONFIRMED'
       AND a.responsibility_basis_goal_row_id = basis.id
       AND a.content = p_action
       AND a.conflict_group_id IS NULL
       AND (a.valid_from IS NULL OR a.valid_from <= eval_at)
       AND (a.valid_until IS NULL OR a.valid_until > eval_at)
       FOR SHARE;
    source_ok := FOUND AND NOT EXISTS (
      SELECT 1 FROM public.assertions successor
       WHERE successor.supersedes_id = p_assertion_id
         AND successor.family_id = family_scope
         AND successor.case_id = goal_row.case_id
    );
  EXCEPTION WHEN OTHERS THEN
    DELETE FROM app.goal_responsibility_access g
     WHERE g.backend_pid = guard_pid
       AND g.transaction_id = guard_xid
       AND g.original_assertion_id = p_assertion_id;
    RAISE;
  END;

  DELETE FROM app.goal_responsibility_access g
   WHERE g.backend_pid = guard_pid
     AND g.transaction_id = guard_xid
     AND g.original_assertion_id = p_assertion_id;

  RETURN source_ok;
END
$function$;

REVOKE ALL ON FUNCTION app.goal_self_responsibility_valid_at(uuid, uuid, uuid, text, timestamptz, boolean)
  FROM PUBLIC, xiaoshuyin_app;

CREATE OR REPLACE FUNCTION app.confirm_goal_transition(
  p_case_id uuid,
  p_expected_case_version integer,
  p_goal_id uuid,
  p_goal_version integer,
  p_actor_person_id uuid
) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET row_security = on
AS $function$
DECLARE
  v_family_id uuid;
  v_case_created_by_person_id uuid;
  v_goal_family_id uuid;
  v_goal_row_id uuid;
  v_problem_formulation_id uuid;
  v_problem_formulation_version integer;
  v_goal_dependencies jsonb;
  v_formulation_dependencies jsonb;
  v_package_binding text;
  v_baseline_refs jsonb;
  v_protective_conditions jsonb;
  v_parent_actions jsonb;
  v_participant_responsibilities jsonb;
  v_dependency jsonb;
  v_ref jsonb;
  v_responsibility jsonb;
  v_ref_type text;
  v_ref_id uuid;
  v_responsibility_person_id uuid;
  v_person_id uuid;
  v_consent_id uuid;
  v_consent_version integer;
  v_age_band age_band;
  v_guardian_person_id uuid;
  v_guardian_consent_record_id uuid;
  v_consent_bound_person_id uuid;
  v_consent_notice_hash text;
  v_consent_guardian_person_id uuid;
  v_case_version integer;
  v_confirmed_goal_id uuid;
  -- Keep this synchronized with @xiaoshuyin/compliance getCurrentNoticeHash().
  v_current_notice_hash constant text :=
    '2f8bf14402d5a32ba9e399477567fe763a859a64af416fa68c7784485e2246bf';
BEGIN
  -- The privileged primitive must bind the Family Person to the authenticated
  -- Account. app.set_family_context() alone is only an RLS scope setter and may
  -- not be promoted into application authorization.
  IF app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT'
     OR app_family_id() IS NULL
     OR app_account_id() IS NULL
     OR app_person_id() IS NULL
     OR p_actor_person_id IS DISTINCT FROM app_person_id()
     OR NOT EXISTS (
       SELECT 1 FROM persons p
        WHERE p.id=app_person_id()
          AND p.account_id=app_account_id()
     )
  THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTEXT_INVALID' USING ERRCODE='23514';
  END IF;

  PERFORM 1 FROM families f WHERE f.id=app_family_id()
    AND f.created_by_person_id=app_person_id()
    AND EXISTS (SELECT 1 FROM family_members m WHERE m.family_id=f.id AND m.person_id=app_person_id())
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_AUTHORITY_INVALID' USING ERRCODE='23514';
  END IF;

  SELECT c.family_id,c.created_by_person_id
    INTO v_family_id,v_case_created_by_person_id
    FROM cases c
   WHERE c.id=p_case_id
     AND c.family_id=app_family_id()
     AND c.status='OPEN'
     AND c.phase='GOALS'
     AND c.is_primary IS TRUE
     AND c.version=p_expected_case_version
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CASE_INVALID' USING ERRCODE='23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM families f
     WHERE f.id=v_family_id AND f.created_by_person_id=app_person_id()
  ) OR NOT EXISTS (
    SELECT 1 FROM family_members fm
     WHERE fm.family_id=v_family_id AND fm.person_id=app_person_id()
  ) THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_AUTHORITY_INVALID' USING ERRCODE='23514';
  END IF;

  SELECT g.id,g.family_id,g.problem_formulation_id,
         g.problem_formulation_version,g.dependency_refs,
         g.baseline_refs,g.protective_conditions,g.parent_actions,
         g.participant_responsibilities
    INTO v_goal_row_id,v_goal_family_id,v_problem_formulation_id,
         v_problem_formulation_version,v_goal_dependencies,
         v_baseline_refs,v_protective_conditions,v_parent_actions,
         v_participant_responsibilities
    FROM goals g
   WHERE g.case_id=p_case_id
     AND g.goal_id=p_goal_id
     AND g.version=p_goal_version
     AND g.lifecycle_status='ACTIVE'
     AND g.confirmation_state='UNCONFIRMED'
     AND g.review_state='CURRENT';
  IF NOT FOUND OR v_goal_family_id IS DISTINCT FROM v_family_id THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_GOAL_INVALID' USING ERRCODE='23514';
  END IF;

  SELECT pf.dependency_refs INTO v_formulation_dependencies
    FROM problem_formulations pf
   WHERE pf.id=v_problem_formulation_id
     AND pf.case_id=p_case_id
     AND pf.family_id=v_family_id
     AND pf.version=v_problem_formulation_version
     AND pf.status='CONFIRMED'
     AND pf.review_state='CURRENT'
     AND NOT EXISTS (
       SELECT 1 FROM problem_formulations newer
        WHERE newer.case_id=p_case_id
          AND newer.status<>'SUPERSEDED'
          AND newer.version>v_problem_formulation_version
     )
   FOR UPDATE OF pf;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_FORMULATION_INVALID' USING ERRCODE='23514';
  END IF;

  -- Goal basis columns are immutable. Recheck its mutable authority after
  -- taking the Formulation lock and before reading any dependent evidence.
  PERFORM 1 FROM goals g WHERE g.id=v_goal_row_id AND g.family_id=v_family_id AND g.case_id=p_case_id
    AND g.lifecycle_status='ACTIVE' AND g.confirmation_state='UNCONFIRMED' AND g.review_state='CURRENT'
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_GOAL_INVALID' USING ERRCODE='23514';
  END IF;

  -- Finding #1 (Digital Use core): the only authorized PACKAGE dependency is
  -- the Case's active Scene package binding. Resolve it from the single A1001
  -- package anchor, which is also the A2010 gate's binding source below.
  SELECT a1001.scene_package_version
    INTO v_package_binding
    FROM scene_node_states a1001
   WHERE a1001.case_id=p_case_id
     AND a1001.node_code='A1001';

  -- Already holding this exact Goal version FOR UPDATE; never confirm legacy/unresolved declarations.
  IF NOT EXISTS (SELECT 1 FROM public.goals g WHERE g.id=v_goal_row_id
    AND app.goal_clarification_valid(g.clarification,g.protective_conditions,true,v_package_binding IS NOT NULL,g.target_description)
    AND app.goal_actual_required_text(g.observation_method) AND app.goal_actual_required_text(g.observation_window)
    AND app.goal_actual_required_text(g.review_point)) THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
  END IF;

  -- Mirror the persisted Goal contract checks that formal confirmGoal() runs
  -- before it may use a stored Goal as an execution basis.
  IF jsonb_typeof(v_baseline_refs)<>'array'
     OR jsonb_array_length(v_baseline_refs)=0
     OR jsonb_typeof(v_protective_conditions)<>'array'
     OR jsonb_array_length(v_protective_conditions)=0
     OR jsonb_typeof(v_parent_actions)<>'array'
     OR jsonb_array_length(v_parent_actions)=0
     OR jsonb_typeof(v_participant_responsibilities)<>'array'
     OR jsonb_typeof(v_goal_dependencies)<>'array'
     OR jsonb_array_length(v_goal_dependencies)=0
  THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
  END IF;

  FOR v_ref IN SELECT value FROM jsonb_array_elements(v_baseline_refs)
  LOOP
    IF jsonb_typeof(v_ref)<>'object'
       OR COALESCE(v_ref->>'type','') NOT IN ('DIALOGUE_MESSAGE','ASSERTION','OBSERVATION')
       OR COALESCE(v_ref->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
    END IF;
  END LOOP;

  FOR v_ref IN SELECT value FROM jsonb_array_elements(v_protective_conditions)
  LOOP
    IF jsonb_typeof(v_ref)<>'string' OR NOT app.goal_actual_required_text(v_ref #>> '{}') THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
    END IF;
  END LOOP;

  FOR v_ref IN SELECT value FROM jsonb_array_elements(v_parent_actions)
  LOOP
    IF jsonb_typeof(v_ref)<>'string' OR NOT app.goal_actual_required_text(v_ref #>> '{}') THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
    END IF;
  END LOOP;

  FOR v_dependency IN SELECT value FROM jsonb_array_elements(v_goal_dependencies)
  LOOP
    IF jsonb_typeof(v_dependency)<>'object'
       OR COALESCE(v_dependency->>'type','') NOT IN ('EVIDENCE','CONSENT','PACKAGE')
    THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_DEPENDENCY_UNSUPPORTED' USING ERRCODE='23514';
    END IF;

    -- PACKAGE is a bounded package-binding dependency, not Evidence. It is
    -- accepted only for the canonical Digital Use key and only at the Case's
    -- active binding version; unsupported keys, versions, or a missing active
    -- binding fail closed.
    IF v_dependency->>'type'='PACKAGE' THEN
      IF jsonb_typeof(v_dependency->'key')<>'string'
         OR btrim(COALESCE(v_dependency->>'key',''))=''
         OR jsonb_typeof(v_dependency->'version')<>'string'
         OR btrim(COALESCE(v_dependency->>'version',''))=''
         OR v_dependency->>'key'<>'DIGITAL_USE'
         OR v_package_binding IS NULL
         OR v_dependency->>'version' IS DISTINCT FROM v_package_binding
      THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_DEPENDENCY_UNSUPPORTED' USING ERRCODE='23514';
      END IF;
      CONTINUE;
    END IF;

    IF v_dependency->>'type'='EVIDENCE' THEN
      v_ref:=v_dependency->'evidence';
      IF v_ref IS NULL
         OR jsonb_typeof(v_ref)<>'object'
         OR COALESCE(v_ref->>'type','') NOT IN ('DIALOGUE_MESSAGE','ASSERTION','OBSERVATION')
         OR COALESCE(v_ref->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
      END IF;
    ELSE
      IF COALESCE(v_dependency->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
      END IF;
      IF v_dependency ? 'version' THEN
        IF jsonb_typeof(v_dependency->'version')<>'number'
           OR (v_dependency->>'version')::numeric<>trunc((v_dependency->>'version')::numeric)
           OR (v_dependency->>'version')::numeric<1
           OR (v_dependency->>'version')::numeric>2147483647
        THEN
          RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
        END IF;
      END IF;
    END IF;
  END LOOP;

  IF jsonb_typeof(v_formulation_dependencies)<>'array' THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_FORMULATION_DEPENDENCY_UNSUPPORTED' USING ERRCODE='23514';
  END IF;

  -- Match the application canonicalDependencyKey/isDependencySubset semantics
  -- exactly. In particular, a versionless CONSENT dependency is NOT covered by
  -- the same Consent id with an added version (and vice versa).
  FOR v_dependency IN SELECT value FROM jsonb_array_elements(v_formulation_dependencies)
  LOOP
    IF jsonb_typeof(v_dependency)<>'object'
       OR COALESCE(v_dependency->>'type','') NOT IN ('EVIDENCE','CONSENT','PACKAGE')
    THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_FORMULATION_DEPENDENCY_UNSUPPORTED' USING ERRCODE='23514';
    END IF;

    -- PACKAGE coverage is exact on key and version, matching the application
    -- canonicalDependencyKey() projection PACKAGE:<key>:<version>.
    IF v_dependency->>'type'='PACKAGE' THEN
      IF jsonb_typeof(v_dependency->'key')<>'string'
         OR btrim(COALESCE(v_dependency->>'key',''))=''
         OR jsonb_typeof(v_dependency->'version')<>'string'
         OR btrim(COALESCE(v_dependency->>'version',''))=''
      THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_FORMULATION_DEPENDENCY_UNSUPPORTED' USING ERRCODE='23514';
      END IF;

      IF NOT EXISTS (
        SELECT 1
          FROM jsonb_array_elements(v_goal_dependencies) goal_dependency(value)
         WHERE goal_dependency.value->>'type'='PACKAGE'
           AND goal_dependency.value->>'key'=v_dependency->>'key'
           AND goal_dependency.value->>'version'=v_dependency->>'version'
      ) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_DEPENDENCY_COVERAGE_INVALID' USING ERRCODE='23514';
      END IF;
      CONTINUE;
    END IF;

    IF v_dependency->>'type'='EVIDENCE' THEN
      v_ref:=v_dependency->'evidence';
      IF v_ref IS NULL
         OR jsonb_typeof(v_ref)<>'object'
         OR COALESCE(v_ref->>'type','') NOT IN ('DIALOGUE_MESSAGE','ASSERTION','OBSERVATION')
         OR COALESCE(v_ref->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_FORMULATION_DEPENDENCY_UNSUPPORTED' USING ERRCODE='23514';
      END IF;

      IF NOT EXISTS (
        SELECT 1
          FROM jsonb_array_elements(v_goal_dependencies) goal_dependency(value)
         WHERE goal_dependency.value->>'type'='EVIDENCE'
           AND goal_dependency.value->'evidence'->>'type'=v_ref->>'type'
           AND (goal_dependency.value->'evidence'->>'id')::uuid=(v_ref->>'id')::uuid
      ) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_DEPENDENCY_COVERAGE_INVALID' USING ERRCODE='23514';
      END IF;
    ELSE
      IF COALESCE(v_dependency->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_FORMULATION_DEPENDENCY_UNSUPPORTED' USING ERRCODE='23514';
      END IF;
      IF v_dependency ? 'version' THEN
        IF jsonb_typeof(v_dependency->'version')<>'number'
           OR (v_dependency->>'version')::numeric<>trunc((v_dependency->>'version')::numeric)
           OR (v_dependency->>'version')::numeric<1
           OR (v_dependency->>'version')::numeric>2147483647
        THEN
          RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_FORMULATION_DEPENDENCY_UNSUPPORTED' USING ERRCODE='23514';
        END IF;
      END IF;

      IF NOT EXISTS (
        SELECT 1
          FROM jsonb_array_elements(v_goal_dependencies) goal_dependency(value)
         WHERE goal_dependency.value->>'type'='CONSENT'
           AND (goal_dependency.value->>'id')::uuid=(v_dependency->>'id')::uuid
           AND (
             (
               NOT (v_dependency ? 'version')
               AND NOT (goal_dependency.value ? 'version')
             )
             OR
             (
               v_dependency ? 'version'
               AND goal_dependency.value ? 'version'
               AND (goal_dependency.value->>'version')::integer=
                   (v_dependency->>'version')::integer
             )
           )
      ) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_DEPENDENCY_COVERAGE_INVALID' USING ERRCODE='23514';
      END IF;
    END IF;
  END LOOP;

  FOR v_responsibility IN
    SELECT value FROM jsonb_array_elements(v_participant_responsibilities)
  LOOP
    IF jsonb_typeof(v_responsibility)<>'object'
       OR COALESCE(v_responsibility->>'personId','') !~*
          '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       OR btrim(COALESCE(v_responsibility->>'responsibility',''))=''
       OR jsonb_typeof(v_responsibility->'evidenceRefs')<>'array'
       OR jsonb_array_length(v_responsibility->'evidenceRefs')=0
    THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
    END IF;

    FOR v_ref IN
      SELECT value FROM jsonb_array_elements(v_responsibility->'evidenceRefs')
    LOOP
      IF jsonb_typeof(v_ref)<>'object'
         OR COALESCE(v_ref->>'type','') NOT IN ('DIALOGUE_MESSAGE','ASSERTION','OBSERVATION')
         OR COALESCE(v_ref->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID' USING ERRCODE='23514';
      END IF;
    END LOOP;
  END LOOP;

  -- Preserve the existing A2010 gate before the deeper revalidation work.
  IF NOT EXISTS (
    SELECT 1
      FROM scene_node_states a2010
      JOIN scene_node_states binding
        ON binding.case_id=a2010.case_id
       AND binding.family_id=a2010.family_id
       AND binding.node_code='A1001'
       AND binding.scene_package_version=a2010.scene_package_version
     WHERE a2010.case_id=p_case_id
       AND a2010.family_id=v_family_id
       AND a2010.node_code='A2010'
       AND a2010.status='COMPLETED'
  ) THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_A2010_REQUIRED' USING ERRCODE='23514';
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_participant_responsibilities) r
    WHERE lower(r->>'personId')<>app_person_id()::text
  ) AND NOT app.validate_goal_self_responsibility_delta(v_goal_row_id) THEN
    RAISE EXCEPTION 'GOAL_RESPONSIBILITY_BASIS_CHANGED' USING ERRCODE='23514';
  END IF;

  -- Revalidate every stored Goal Evidence dependency against current truth.
  FOR v_dependency IN SELECT value FROM jsonb_array_elements(v_goal_dependencies)
  LOOP
    IF v_dependency->>'type'<>'EVIDENCE' THEN CONTINUE; END IF;
    v_ref:=v_dependency->'evidence';
    v_ref_type:=v_ref->>'type';
    v_ref_id:=(v_ref->>'id')::uuid;

    IF v_ref_type='ASSERTION' AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_participant_responsibilities) r
      WHERE lower(r->>'personId')<>app_person_id()::text
        AND r->'evidenceRefs' @> jsonb_build_array(v_ref)
        AND app.goal_self_responsibility_valid(v_goal_row_id,v_ref_id,
          (r->>'personId')::uuid,r->>'responsibility')
    ) THEN CONTINUE; END IF;

    IF v_ref_type='DIALOGUE_MESSAGE' THEN
      IF NOT EXISTS (
        SELECT 1 FROM dialogue_messages d
         WHERE d.id=v_ref_id AND d.case_id=p_case_id
      ) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_EVIDENCE_INVALID' USING ERRCODE='23514';
      END IF;
    ELSIF v_ref_type='ASSERTION' THEN
      IF NOT EXISTS (
        SELECT 1 FROM assertions a
         WHERE a.id=v_ref_id
           AND a.case_id=p_case_id
           AND (a.valid_from IS NULL OR a.valid_from<=now())
           AND (a.valid_until IS NULL OR a.valid_until>now())
           AND NOT EXISTS (
             SELECT 1 FROM assertions successor
              WHERE successor.supersedes_id=a.id
           )
      ) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_EVIDENCE_INVALID' USING ERRCODE='23514';
      END IF;
    ELSE
      IF NOT EXISTS (
        SELECT 1 FROM observations o
         WHERE o.id=v_ref_id
           AND o.case_id=p_case_id
           AND (o.valid_from IS NULL OR o.valid_from<=now())
           AND (o.valid_until IS NULL OR o.valid_until>now())
           AND NOT EXISTS (
             SELECT 1 FROM observations successor
              WHERE successor.supersedes_id=o.id
           )
      ) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_EVIDENCE_INVALID' USING ERRCODE='23514';
      END IF;
    END IF;
  END LOOP;

  -- Baseline and participant-responsibility Evidence are also authoritative
  -- inputs to formal confirmGoal(), even when not duplicated in dependency_refs.
  FOR v_ref IN
    SELECT value FROM jsonb_array_elements(v_baseline_refs)
    UNION ALL
    SELECT evidence_ref
      FROM jsonb_array_elements(v_participant_responsibilities) responsibility,
           LATERAL jsonb_array_elements(responsibility->'evidenceRefs') evidence_ref
     WHERE NOT (evidence_ref->>'type'='ASSERTION'
       AND lower(responsibility->>'personId')<>app_person_id()::text
       AND app.goal_self_responsibility_valid(v_goal_row_id,(evidence_ref->>'id')::uuid,
         (responsibility->>'personId')::uuid,responsibility->>'responsibility'))
  LOOP
    v_ref_type:=v_ref->>'type';
    v_ref_id:=(v_ref->>'id')::uuid;

    IF v_ref_type='DIALOGUE_MESSAGE' THEN
      IF NOT EXISTS (
        SELECT 1 FROM dialogue_messages d
         WHERE d.id=v_ref_id AND d.case_id=p_case_id
      ) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_EVIDENCE_INVALID' USING ERRCODE='23514';
      END IF;
    ELSIF v_ref_type='ASSERTION' THEN
      IF NOT EXISTS (
        SELECT 1 FROM assertions a
         WHERE a.id=v_ref_id
           AND a.case_id=p_case_id
           AND (a.valid_from IS NULL OR a.valid_from<=now())
           AND (a.valid_until IS NULL OR a.valid_until>now())
           AND NOT EXISTS (
             SELECT 1 FROM assertions successor
              WHERE successor.supersedes_id=a.id
           )
      ) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_EVIDENCE_INVALID' USING ERRCODE='23514';
      END IF;
    ELSE
      IF NOT EXISTS (
        SELECT 1 FROM observations o
         WHERE o.id=v_ref_id
           AND o.case_id=p_case_id
           AND (o.valid_from IS NULL OR o.valid_from<=now())
           AND (o.valid_until IS NULL OR o.valid_until>now())
           AND NOT EXISTS (
             SELECT 1 FROM observations successor
              WHERE successor.supersedes_id=o.id
           )
      ) THEN
        RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_EVIDENCE_INVALID' USING ERRCODE='23514';
      END IF;
    END IF;
  END LOOP;

  -- Participant responsibilities require current ACTIVE participation and at
  -- least one current Evidence member attributable to that Person.
  FOR v_responsibility IN
    SELECT value FROM jsonb_array_elements(v_participant_responsibilities)
  LOOP
    v_responsibility_person_id:=(v_responsibility->>'personId')::uuid;
    IF v_responsibility_person_id<>app_person_id() AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_responsibility->'evidenceRefs') ref
      WHERE ref->>'type' <> 'ASSERTION' OR NOT app.goal_self_responsibility_valid(
        v_goal_row_id,(ref->>'id')::uuid,v_responsibility_person_id,v_responsibility->>'responsibility')
    ) THEN CONTINUE; END IF;
    IF NOT EXISTS (
      SELECT 1 FROM case_participants cp
       WHERE cp.case_id=p_case_id
         AND cp.person_id=v_responsibility_person_id
         AND cp.state='ACTIVE'
    ) THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_PARTICIPANT_INVALID' USING ERRCODE='23514';
    END IF;

    IF NOT EXISTS (
      SELECT 1
        FROM jsonb_array_elements(v_responsibility->'evidenceRefs') ref(value)
       WHERE (
         (ref.value->>'type'='DIALOGUE_MESSAGE' AND EXISTS (
           SELECT 1 FROM dialogue_messages d
            WHERE d.id=(ref.value->>'id')::uuid
              AND d.case_id=p_case_id
              AND d.source_person_id=v_responsibility_person_id
         ))
         OR
         (ref.value->>'type'='ASSERTION' AND EXISTS (
           SELECT 1 FROM assertions a
            WHERE a.id=(ref.value->>'id')::uuid
              AND a.case_id=p_case_id
              AND (
                a.subject_person_id=v_responsibility_person_id
                OR a.source_person_id=v_responsibility_person_id
              )
         ))
         OR
         (ref.value->>'type'='OBSERVATION' AND EXISTS (
           SELECT 1 FROM observations o
            WHERE o.id=(ref.value->>'id')::uuid
              AND o.case_id=p_case_id
              AND (
                o.subject_person_id=v_responsibility_person_id
                OR o.source_person_id=v_responsibility_person_id
              )
         ))
       )
    ) THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_PARTICIPANT_EVIDENCE_INVALID' USING ERRCODE='23514';
    END IF;
  END LOOP;

  -- Revalidate Goal Consent dependencies with the same guardian-consent
  -- read gate as the application service: exact record, usable evidence,
  -- current GRANTED chain head and exact version when the Goal pins one.
  FOR v_dependency IN SELECT value FROM jsonb_array_elements(v_goal_dependencies)
  LOOP
    IF v_dependency->>'type'<>'CONSENT' THEN CONTINUE; END IF;
    v_consent_id:=(v_dependency->>'id')::uuid;

    -- Guardian revocation locks the predecessor before appending a successor.
    -- Check for a successor in a separate statement after acquiring that lock.
    PERFORM 1 FROM consent_records c
     WHERE c.id=v_consent_id AND c.purpose='UNDER_14_GUARDIAN_CONSENT'
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONSENT_INVALID' USING ERRCODE='23514';
    END IF;

    SELECT c.version INTO v_consent_version
      FROM consent_records c
     WHERE c.id=v_consent_id
       AND c.purpose='UNDER_14_GUARDIAN_CONSENT'
       AND c.decision='GRANTED'
       AND NOT EXISTS (
         SELECT 1 FROM consent_records successor
          WHERE successor.supersedes_id=c.id
            AND successor.purpose=c.purpose
       )
       AND jsonb_typeof(c.evidence)='object'
       AND c.evidence ?& ARRAY[
         'channel','accepted_text_hash','declared_age_band',
         'client_ip_hash','user_agent_hash'
       ]
       AND (
         c.evidence - ARRAY[
           'channel','accepted_text_hash','declared_age_band',
           'client_ip_hash','user_agent_hash'
         ]::text[]
       )='{}'::jsonb
       AND jsonb_typeof(c.evidence->'channel')='string'
       AND c.evidence->>'channel' IN ('MINIPROGRAM','TEST')
       AND jsonb_typeof(c.evidence->'accepted_text_hash')='string'
       AND c.evidence->>'accepted_text_hash' ~ '^[0-9a-f]{64}$'
       AND jsonb_typeof(c.evidence->'declared_age_band')='string'
       AND c.evidence->>'declared_age_band'='UNDER_14'
       AND jsonb_typeof(c.evidence->'client_ip_hash')='string'
       AND c.evidence->>'client_ip_hash' ~ '^[0-9a-f]{64}$'
       AND jsonb_typeof(c.evidence->'user_agent_hash')='string'
       AND c.evidence->>'user_agent_hash' ~ '^[0-9a-f]{64}$';
    IF NOT FOUND
       OR (
         v_dependency ? 'version'
         AND v_consent_version<>(v_dependency->>'version')::integer
       )
    THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CONSENT_INVALID' USING ERRCODE='23514';
    END IF;
  END LOOP;

  -- Formal confirmGoal() re-runs the current CASE-processing Compliance gate
  -- for the actor, Case creator, every ACTIVE participant, and the bound Digital
  -- Use target even when that target is not an ACTIVE Case participant.
  -- Frozen Authority keeps guardian-consent v1 administration-only, so UNDER_14
  -- cannot be promoted into downstream CASE processing by this privileged seam.
  FOR v_person_id IN
    SELECT DISTINCT subject_person_id
      FROM (
        SELECT app_person_id() AS subject_person_id
        UNION ALL SELECT v_case_created_by_person_id
        UNION ALL
        SELECT cp.person_id
          FROM case_participants cp
         WHERE cp.case_id=p_case_id
           AND cp.state='ACTIVE'
        UNION ALL
        SELECT dac.target_person_id
          FROM digital_use_assessment_context dac
         WHERE dac.case_id=p_case_id
           AND dac.family_id=v_family_id
      ) subjects
     WHERE subject_person_id IS NOT NULL
  LOOP
    SELECT pcp.age_band,pcp.guardian_person_id,pcp.guardian_consent_record_id
      INTO v_age_band,v_guardian_person_id,v_guardian_consent_record_id
      FROM person_compliance_profiles pcp
     WHERE pcp.person_id=v_person_id
     FOR UPDATE;

    IF NOT FOUND OR v_age_band='UNKNOWN' THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_COMPLIANCE_INVALID' USING ERRCODE='23514';
    END IF;

    IF v_age_band='UNDER_14' THEN
      RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_COMPLIANCE_INVALID' USING ERRCODE='23514';
    END IF;
  END LOOP;

  UPDATE cases
     SET phase='PLANNING',version=version+1,updated_at=now()
   WHERE id=p_case_id
     AND family_id=v_family_id
     AND version=p_expected_case_version
     AND phase='GOALS'
   RETURNING version INTO v_case_version;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_CASE_WRITE_CONFLICT' USING ERRCODE='23514';
  END IF;

  UPDATE goals
     SET confirmation_state='CONFIRMED',
         confirmed_by_person_id=p_actor_person_id,
         confirmed_at=now(),
         updated_at=now()
   WHERE case_id=p_case_id
     AND goal_id=p_goal_id
     AND version=p_goal_version
     AND lifecycle_status='ACTIVE'
     AND confirmation_state='UNCONFIRMED'
     AND review_state='CURRENT'
   RETURNING goal_id INTO v_confirmed_goal_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_GOAL_WRITE_CONFLICT' USING ERRCODE='23514';
  END IF;
  INSERT INTO case_events (family_id, case_id, actor_account_id, event_type, metadata)
  VALUES (
    v_family_id, p_case_id, app_account_id(), 'CASE_GOAL_CONFIRMED',
    jsonb_build_object(
      'goalId', p_goal_id, 'goalVersion', p_goal_version,
      'fromPhase', 'GOALS', 'toPhase', 'PLANNING',
      'fromVersion', p_expected_case_version, 'toVersion', v_case_version
    )
  );
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_EVENT_WRITE_FAILED' USING ERRCODE='23514';
  END IF;

  INSERT INTO business_audit_events (
    family_id, actor_account_id, event_type, resource_type, resource_id, metadata
  ) VALUES (
    v_family_id, app_account_id(), 'GOAL_CONFIRMED', 'GOAL', p_goal_id,
    jsonb_build_object(
      'goalVersion', p_goal_version, 'caseId', p_case_id,
      'fromCaseVersion', p_expected_case_version, 'toCaseVersion', v_case_version,
      'confirmedByPersonId', p_actor_person_id,
      'problemFormulationId', v_problem_formulation_id,
      'problemFormulationVersion', v_problem_formulation_version
    )
  );
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GOAL_CONFIRM_TRANSITION_AUDIT_WRITE_FAILED' USING ERRCODE='23514';
  END IF;

  RETURN v_case_version;
END
$function$;
