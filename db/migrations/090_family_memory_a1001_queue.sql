-- Slice 34 Group B, isolated A1001 producer. No scope or app grant is seeded.
CREATE TABLE app.family_memory_a1001_technical_scopes (
  family_id uuid NOT NULL,
  case_id uuid NOT NULL,
  actor_account_id uuid NOT NULL,
  reporter_person_id uuid NOT NULL,
  target_person_id uuid NOT NULL,
  PRIMARY KEY (family_id, case_id, actor_account_id, reporter_person_id, target_person_id)
);
REVOKE ALL ON app.family_memory_a1001_technical_scopes FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION app.family_memory_a1001_scope_ok(
  p_family_id uuid, p_case_id uuid, p_actor_account_id uuid, p_target_person_id uuid
) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT session_user = 'xiaoshuyin_app'
    AND public.app_current_purpose() = 'FAMILY_MANAGEMENT'
    AND p_family_id = public.app_family_id()
    AND p_actor_account_id = public.app_account_id()
    AND app.family_memory_actor_scope_ok(p_family_id)
    AND EXISTS (
      SELECT 1 FROM app.family_memory_a1001_technical_scopes t
      JOIN public.digital_use_assessment_context c
        ON (c.family_id, c.case_id, c.target_person_id) = (t.family_id, t.case_id, t.target_person_id)
      JOIN public.person_compliance_profiles p ON p.person_id = t.reporter_person_id
      WHERE (t.family_id, t.case_id, t.actor_account_id, t.reporter_person_id, t.target_person_id)
        = (p_family_id, p_case_id, p_actor_account_id, public.app_person_id(), p_target_person_id)
        AND p.age_band = 'ADULT'
        AND app.family_memory_known_age_authority(p.age_band::text, p.verified_source::text)
    )
$function$;

CREATE FUNCTION app.family_memory_a1001_source(
  p_event_id uuid, p_assertion_id uuid DEFAULT NULL
) RETURNS TABLE (
  family_id uuid, case_id uuid, actor_account_id uuid, target_person_id uuid,
  assertion_id uuid, predecessor_id uuid, source_state text, package_version text, node_revision integer
)
LANGUAGE sql VOLATILE
SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT e.family_id, e.case_id, e.actor_account_id, a.subject_person_id,
         a.id, a.supersedes_id, parsed.payload->>'state', s.scene_package_version, s.revision
    FROM public.case_events e
    JOIN public.scene_node_states s ON (s.family_id, s.case_id) = (e.family_id, e.case_id)
    JOIN public.assertions a
      ON (a.family_id, a.case_id, a.source_person_id) = (e.family_id, e.case_id, public.app_person_id())
     AND s.output_refs @> jsonb_build_array(jsonb_build_object('type', 'ASSERTION', 'id', a.id))
    CROSS JOIN LATERAL (
      SELECT CASE WHEN pg_input_is_valid(substr(a.content, length('DUA:v1:a1001.impact.sleep:') + 1), 'jsonb')
        THEN substr(a.content, length('DUA:v1:a1001.impact.sleep:') + 1)::jsonb END AS payload
    ) parsed
   WHERE e.id = p_event_id
     AND e.xmin = pg_current_xact_id_if_assigned()::xid
     AND a.xmin = e.xmin
     AND e.event_type = 'CASE_DIGITAL_USE_NODE_COMPLETED'
     AND s.node_code = 'A1001'
     AND s.status = 'COMPLETED'
     AND e.metadata->>'nodeCode' = 'A1001'
     AND e.metadata->>'scenePackageVersion' = s.scene_package_version
     AND e.metadata->'nodeRevision' = to_jsonb(s.revision)
     AND e.metadata->'outputRefs' = s.output_refs
     AND (p_assertion_id IS NULL OR a.id = p_assertion_id)
     AND a.kind = 'STATEMENT'
     AND a.confirmation_status = 'UNCONFIRMED'
     AND a.occurred_time_state = 'UNKNOWN'
     AND a.conflict_group_id IS NULL
     AND starts_with(a.content, 'DUA:v1:a1001.impact.sleep:')
     AND (
       parsed.payload = '{"state":"KNOWN","impacted":true}'::jsonb
       OR parsed.payload = '{"state":"KNOWN","impacted":false}'::jsonb
       OR parsed.payload = jsonb_build_object('state', parsed.payload->>'state')
          AND parsed.payload->>'state' IN ('UNKNOWN', 'NOT_COLLECTED', 'DECLINED', 'NOT_APPLICABLE')
     )
     AND (a.valid_from IS NULL OR a.valid_from <= clock_timestamp())
     AND (a.valid_until IS NULL OR a.valid_until > clock_timestamp())
     AND NOT EXISTS (
       SELECT 1 FROM public.assertions n
        WHERE (n.family_id, n.case_id, n.supersedes_id) = (a.family_id, a.case_id, a.id)
     )
     AND app.family_memory_a1001_scope_ok(e.family_id, e.case_id, e.actor_account_id, a.subject_person_id)
$function$;

CREATE FUNCTION app.family_memory_a1001_job_key(
  p_event_id uuid, p_assertion_id uuid, p_family_id uuid, p_case_id uuid,
  p_actor_account_id uuid, p_reporter_person_id uuid, p_target_person_id uuid,
  p_package_version text, p_node_revision integer, p_kind text,
  p_policy_from timestamptz, p_policy_until timestamptz
) RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT encode(sha256(convert_to(jsonb_build_array(
    'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL:v1', p_event_id, p_assertion_id, p_family_id, p_case_id,
    p_actor_account_id, p_reporter_person_id, p_target_person_id, p_package_version, p_node_revision, p_kind,
    extract(epoch FROM p_policy_from), extract(epoch FROM p_policy_until)
  )::text, 'UTF8')), 'hex')
$function$;

CREATE FUNCTION app.prepare_family_memory_a1001_job(
  p_family_id uuid, p_case_id uuid, p_actor_account_id uuid, p_target_person_id uuid,
  p_event_id uuid, p_package_version text, p_node_revision integer, p_output_refs jsonb
) RETURNS TABLE (assertion_id uuid, kind text, job_key text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  source_row record;
  scope_row app.family_memory_a1001_technical_scopes%ROWTYPE;
  memory_id_for_scope uuid;
  affected_count integer;
  rechecked_at timestamptz;
  policy_from timestamptz;
  policy_until timestamptz;
BEGIN
  SELECT * INTO scope_row FROM app.family_memory_a1001_technical_scopes t
   WHERE (t.family_id, t.case_id, t.actor_account_id, t.reporter_person_id, t.target_person_id)
     = (p_family_id, p_case_id, p_actor_account_id, public.app_person_id(), p_target_person_id)
   FOR SHARE NOWAIT;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF app.family_memory_a1001_scope_ok(p_family_id, p_case_id, p_actor_account_id, p_target_person_id)
      IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_A1001_SCOPE_INVALID' USING ERRCODE = '42501';
  END IF;

  SELECT s.* INTO STRICT source_row
    FROM app.family_memory_a1001_source(p_event_id) s
   WHERE (s.family_id, s.case_id, s.actor_account_id, s.target_person_id, s.package_version, s.node_revision)
     = (p_family_id, p_case_id, p_actor_account_id, p_target_person_id, p_package_version, p_node_revision)
     AND EXISTS (SELECT 1 FROM public.case_events e
                  WHERE e.id = p_event_id AND e.metadata->'outputRefs' = p_output_refs);

  -- Source locks precede the dependent generation, matching Group A's order.
  PERFORM 1 FROM public.assertions a
   WHERE (a.family_id, a.case_id, a.source_person_id, a.subject_person_id) =
         (p_family_id, p_case_id, public.app_person_id(), p_target_person_id)
     AND a.id = source_row.assertion_id
   FOR UPDATE NOWAIT;
  IF source_row.predecessor_id IS NOT NULL THEN
    PERFORM 1 FROM public.assertions a
     WHERE (a.family_id, a.case_id, a.source_person_id, a.subject_person_id) =
           (p_family_id, p_case_id, public.app_person_id(), p_target_person_id)
       AND a.id = source_row.predecessor_id
       AND starts_with(a.content, 'DUA:v1:a1001.impact.sleep:')
     FOR UPDATE NOWAIT;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'FAMILY_MEMORY_A1001_PREDECESSOR_INVALID' USING ERRCODE = '42501';
    END IF;
  END IF;

  memory_id_for_scope := app.family_memory_identity_id(
    p_family_id, p_case_id, public.app_person_id(), p_target_person_id
  );
  PERFORM 1 FROM public.derived_memories m
   WHERE m.memory_id = memory_id_for_scope AND m.state = 'CURRENT'
     AND EXISTS (
      SELECT 1 FROM public.memory_source_links l
       WHERE (l.memory_id, l.version, l.family_id, l.case_id, l.reporter_person_id, l.subject_person_id)
          = (m.memory_id, m.version, p_family_id, p_case_id, public.app_person_id(), p_target_person_id)
         AND l.source_kind = 'EVIDENCE_ASSERTION' AND l.source_id = source_row.predecessor_id
    )
   FOR UPDATE NOWAIT;
  -- Take the same policy lock as Group A before sampling database time.
  -- The current window can close while a publisher owns the exclusive lock.
  IF NOT pg_try_advisory_xact_lock_shared(hashtextextended(
    'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL' || chr(31) || 'v1', 0
  )) THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_A1001_POLICY_BUSY' USING ERRCODE = '55P03';
  END IF;
  rechecked_at := clock_timestamp();
  SELECT w.effective_from, w.effective_until INTO STRICT policy_from, policy_until
    FROM app.family_memory_policy_window(rechecked_at, p_target_person_id) w;
  IF NOT EXISTS (SELECT 1 FROM app.family_memory_a1001_source(p_event_id, source_row.assertion_id)) THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_A1001_SOURCE_STALE' USING ERRCODE = '42501';
  END IF;

  UPDATE public.derived_memories m
     SET state = 'INVALIDATED', invalidated_at = rechecked_at
   WHERE m.memory_id = memory_id_for_scope AND m.state = 'CURRENT'
     AND (m.family_id, m.case_id, m.reporter_person_id, m.subject_person_id)
       = (p_family_id, p_case_id, public.app_person_id(), p_target_person_id)
     AND EXISTS (
       SELECT 1 FROM public.memory_source_links l
        WHERE (l.memory_id, l.version, l.family_id, l.case_id, l.reporter_person_id, l.subject_person_id)
            = (m.memory_id, m.version, p_family_id, p_case_id, public.app_person_id(), p_target_person_id)
          AND l.source_kind = 'EVIDENCE_ASSERTION' AND l.source_id = source_row.predecessor_id
     );

  -- Infer already-performed work on same-transaction reentry from the exact
  -- invalidated predecessor, so a duplicate never changes REBUILD to EXTRACT.
  SELECT count(*) INTO affected_count FROM public.derived_memories m
    JOIN public.memory_source_links l ON (l.memory_id, l.version) = (m.memory_id, m.version)
   WHERE (m.memory_id, m.family_id, m.case_id, m.reporter_person_id, m.subject_person_id)
       = (memory_id_for_scope, p_family_id, p_case_id, public.app_person_id(), p_target_person_id)
     AND m.state = 'INVALIDATED' AND m.xmin = pg_current_xact_id_if_assigned()::xid
     AND l.source_kind = 'EVIDENCE_ASSERTION' AND l.source_id = source_row.predecessor_id;

  IF source_row.source_state = 'KNOWN' THEN
    kind := CASE WHEN affected_count > 0 THEN 'REBUILD' ELSE 'EXTRACT' END;
  ELSIF affected_count > 0 THEN
    kind := 'CLEANUP';
  ELSE
    RETURN;
  END IF;
  assertion_id := source_row.assertion_id;
  job_key := app.family_memory_a1001_job_key(
    p_event_id, assertion_id, p_family_id, p_case_id, p_actor_account_id, public.app_person_id(),
    p_target_person_id, p_package_version, p_node_revision, kind, policy_from, policy_until
  );
  RETURN NEXT;
END
$function$;

REVOKE ALL ON FUNCTION app.family_memory_a1001_scope_ok(uuid, uuid, uuid, uuid) FROM PUBLIC, xiaoshuyin_app;
REVOKE ALL ON FUNCTION app.family_memory_a1001_source(uuid, uuid) FROM PUBLIC, xiaoshuyin_app;
REVOKE ALL ON FUNCTION app.family_memory_a1001_job_key(
  uuid, uuid, uuid, uuid, uuid, uuid, uuid, text, integer, text, timestamptz, timestamptz
)
  FROM PUBLIC, xiaoshuyin_app;
REVOKE ALL ON FUNCTION app.prepare_family_memory_a1001_job(uuid, uuid, uuid, uuid, uuid, text, integer, jsonb)
  FROM PUBLIC, xiaoshuyin_app;

SELECT pgboss.create_queue('family-memory-a1001', '{"policy":"exclusive","partition":true,"notify":false}'::jsonb);

DO $queue$
DECLARE
  job_partition name;
BEGIN
  SELECT q.table_name INTO STRICT job_partition FROM pgboss.queue q
   WHERE q.name = 'family-memory-a1001' AND q.partition;
  EXECUTE format('ALTER TABLE pgboss.%I ENABLE ROW LEVEL SECURITY', job_partition);
  EXECUTE format('REVOKE ALL ON pgboss.%I FROM PUBLIC, xiaoshuyin_app', job_partition);
  EXECUTE format('CREATE UNIQUE INDEX family_memory_a1001_identity ON pgboss.%I (singleton_key)', job_partition);
END
$queue$;

-- Used by the isolated INSERT/RETURNING policy and by the narrow conflict check.
-- Neither grants reading the job's payload or any other queue.
CREATE FUNCTION app.family_memory_a1001_job_ok(p_payload jsonb, p_key text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  source_row record;
  job_kind text;
  affected boolean;
  policy_from timestamptz;
  policy_until timestamptz;
BEGIN
  IF jsonb_typeof(p_payload) IS DISTINCT FROM 'object'
     OR p_payload - ARRAY['kind','eventId','assertionId'] <> '{}'::jsonb
     OR jsonb_typeof(p_payload->'kind') IS DISTINCT FROM 'string'
     OR jsonb_typeof(p_payload->'eventId') IS DISTINCT FROM 'string'
     OR jsonb_typeof(p_payload->'assertionId') IS DISTINCT FROM 'string'
     OR pg_input_is_valid(p_payload->>'eventId', 'uuid') IS DISTINCT FROM true
     OR pg_input_is_valid(p_payload->>'assertionId', 'uuid') IS DISTINCT FROM true THEN
    RETURN false;
  END IF;

  SELECT s.* INTO source_row FROM app.family_memory_a1001_source(
    (p_payload->>'eventId')::uuid, (p_payload->>'assertionId')::uuid
  ) s;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  SELECT w.effective_from, w.effective_until INTO STRICT policy_from, policy_until
    FROM app.family_memory_policy_window(clock_timestamp(), source_row.target_person_id) w;
  SELECT EXISTS (
    SELECT 1 FROM public.derived_memories m
      JOIN public.memory_source_links l ON (l.memory_id, l.version) = (m.memory_id, m.version)
     WHERE (m.family_id, m.case_id, m.reporter_person_id, m.subject_person_id)
         = (source_row.family_id, source_row.case_id, public.app_person_id(), source_row.target_person_id)
       AND m.memory_id = app.family_memory_identity_id(
         source_row.family_id, source_row.case_id, public.app_person_id(), source_row.target_person_id)
       AND m.state = 'INVALIDATED' AND m.xmin = pg_current_xact_id_if_assigned()::xid
       AND l.source_kind = 'EVIDENCE_ASSERTION' AND l.source_id = source_row.predecessor_id
  ) INTO affected;
  job_kind := CASE
    WHEN affected AND source_row.source_state = 'KNOWN' THEN 'REBUILD'
    WHEN affected THEN 'CLEANUP'
    WHEN source_row.source_state = 'KNOWN' THEN 'EXTRACT'
  END;
  IF EXISTS (
    SELECT 1 FROM public.derived_memories m
      JOIN public.memory_source_links l ON (l.memory_id, l.version) = (m.memory_id, m.version)
     WHERE (m.family_id, m.case_id, m.reporter_person_id, m.subject_person_id)
         = (source_row.family_id, source_row.case_id, public.app_person_id(), source_row.target_person_id)
       AND m.memory_id = app.family_memory_identity_id(
         source_row.family_id, source_row.case_id, public.app_person_id(), source_row.target_person_id)
       AND m.state = 'CURRENT'
       AND l.source_kind = 'EVIDENCE_ASSERTION' AND l.source_id = source_row.predecessor_id
  ) THEN
    RETURN false;
  END IF;

  RETURN job_kind = p_payload->>'kind'
     AND p_key = app.family_memory_a1001_job_key(
          (p_payload->>'eventId')::uuid, source_row.assertion_id, source_row.family_id,
          source_row.case_id, source_row.actor_account_id, public.app_person_id(),
          source_row.target_person_id, source_row.package_version, source_row.node_revision, job_kind,
          policy_from, policy_until
        );
END
$function$;

CREATE FUNCTION app.family_memory_a1001_job_equivalent(p_payload jsonb, p_key text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  job_partition name;
  equivalent boolean;
BEGIN
  IF app.family_memory_a1001_job_ok(p_payload, p_key) IS DISTINCT FROM true THEN
    RETURN false;
  END IF;
  SELECT q.table_name INTO STRICT job_partition FROM pgboss.queue q
   WHERE q.name = 'family-memory-a1001' AND q.partition;
  EXECUTE format(
    'SELECT EXISTS (
      SELECT 1 FROM pgboss.%I
       WHERE name = ''family-memory-a1001'' AND singleton_key = $1 AND data = $2
         AND state IN (''created'', ''retry'', ''active'', ''completed'', ''failed'')
    )', job_partition
  ) INTO equivalent USING p_key, p_payload;
  RETURN equivalent;
END
$function$;

REVOKE ALL ON FUNCTION app.family_memory_a1001_job_ok(jsonb, text) FROM PUBLIC, xiaoshuyin_app;
REVOKE ALL ON FUNCTION app.family_memory_a1001_job_equivalent(jsonb, text) FROM PUBLIC, xiaoshuyin_app;

-- The job key binds the original policy window. Recheck it during settlement
-- after the producer and the receipt have both run. A successor ALLOW window
-- cannot carry forward work prepared under the expired decision.
CREATE FUNCTION app.check_family_memory_a1001_release() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
  IF app.family_memory_a1001_job_ok(NEW.data, NEW.singleton_key) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'FAMILY_MEMORY_A1001_RELEASE_STALE' USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END
$function$;
REVOKE ALL ON FUNCTION app.check_family_memory_a1001_release() FROM PUBLIC, xiaoshuyin_app;

DO $policies$
DECLARE
  job_partition name;
BEGIN
  SELECT q.table_name INTO STRICT job_partition FROM pgboss.queue q
   WHERE q.name = 'family-memory-a1001' AND q.partition;
  -- No app access until the disposable-test installer grants the function and
  -- columns. Use its execution grant as the queue-metadata capability.
  CREATE POLICY family_memory_a1001_metadata ON pgboss.queue FOR SELECT TO xiaoshuyin_app
    USING (name = 'family-memory-a1001' AND has_function_privilege(
      current_user, 'app.prepare_family_memory_a1001_job(uuid,uuid,uuid,uuid,uuid,text,integer,jsonb)', 'EXECUTE'));

  EXECUTE format(
    'CREATE CONSTRAINT TRIGGER family_memory_a1001_release
       AFTER INSERT ON pgboss.%I DEFERRABLE INITIALLY DEFERRED
       FOR EACH ROW EXECUTE FUNCTION app.check_family_memory_a1001_release()', job_partition
  );
  EXECUTE format(
    'CREATE POLICY family_memory_a1001_return_id ON pgboss.%I FOR SELECT TO xiaoshuyin_app
     USING (name = ''family-memory-a1001'' AND app.family_memory_a1001_job_ok(data, singleton_key))',
    job_partition
  );
  EXECUTE format($policy$
    CREATE POLICY family_memory_a1001_enqueue ON pgboss.%I FOR INSERT TO xiaoshuyin_app
    WITH CHECK (
      name = 'family-memory-a1001' AND policy = 'exclusive' AND state = 'created'
      AND app.family_memory_a1001_job_ok(data, singleton_key)
      AND isfinite(start_after) AND singleton_on IS NULL
      AND group_id IS NULL AND group_tier IS NULL AND dead_letter IS NULL
      AND heartbeat_seconds IS NULL AND NOT blocked AND NOT blocking
      AND pending_dependencies = 0 AND trace_context IS NULL
    )
  $policy$, job_partition);
END
$policies$;
