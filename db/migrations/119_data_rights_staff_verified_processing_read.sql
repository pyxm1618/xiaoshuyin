-- The ordinary application may read only its own current claim chain. This
-- observation neither executes nor grants the separately activated 099 command.
-- The previous index is for *unclaimed pending* work. Bound this read to the
-- authorized claim prefix and newest 51 tuple keys rather than scanning and
-- sorting the whole request ledger on each read/release.
CREATE INDEX data_requests_verified_processing_order ON public.data_requests
  (family_id,case_id,scope_review_claim_account_id,scope_review_claim_person_id,
   scope_review_claim_assignment_id,scope_review_claim_parent_grant_id,verified_at DESC,id DESC)
  WHERE request_type='DELETE' AND scope_kind='OWN_DIALOGUE_MESSAGE'
    AND status IN ('IN_PROGRESS','PARTIAL','FAILED') AND verified_at IS NOT NULL;

CREATE FUNCTION app.list_staff_own_verified_processing(
  p_case uuid, p_epoch integer, p_expiry timestamptz, p_assignment uuid, p_parent uuid,
  p_cursor_at timestamptz, p_cursor_id uuid
) RETURNS TABLE("requestId" uuid, status text, "verifiedAt" text, "onlineDueAt" text, "pendingCategories" text[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $list$
DECLARE
  command constant regprocedure := 'app.verify_staff_own_message_scope(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text)'::regprocedure;
  categories constant text[] := ARRAY['SOURCE','EVIDENCE','CASE_PLAN_TASK','AI_RUN_CONTEXT_CACHE','MEMORY_EMBEDDING_INDEX','SCHEDULE_JOB','EXPORT','OBSERVABILITY','CONTROLLED_OBJECT'];
  scope record; item record; fact record;
  seen text[]; pending text[]; category_markers text[]; run_count integer; versions xid[]; event_version xid; v xid; anchor numeric; distance numeric; possible_child numeric;
  saved_request text := current_setting('app.verify_request',true);
  saved_case text := current_setting('app.data_rights_review_case',true);
  saved_family text := current_setting('app.data_rights_review_family',true);
BEGIN
  IF session_user <> 'xiaoshuyin_app' OR NOT has_function_privilege(session_user,command,'EXECUTE') THEN
    RAISE EXCEPTION 'DATA_RIGHTS_CASE_UNAVAILABLE' USING ERRCODE='P9204';
  END IF;
  SELECT * INTO STRICT scope FROM app.staff_data_rights_scope(p_case,p_epoch,p_expiry);
  IF scope.assignment_id IS DISTINCT FROM p_assignment OR scope.parent_grant_id IS DISTINCT FROM p_parent THEN
    RAISE EXCEPTION 'DATA_RIGHTS_CASE_UNAVAILABLE' USING ERRCODE='P9204';
  END IF;
  IF (p_cursor_at IS NULL) <> (p_cursor_id IS NULL) THEN
    RAISE EXCEPTION 'INVALID_CURSOR' USING ERRCODE='22023';
  END IF;
  PERFORM set_config('app.data_rights_review_case',p_case::text,true),
          set_config('app.data_rights_review_family',scope.family_id::text,true);
  -- Anchor to this actual live transaction, after the original scope locks.
  -- A normal MVCC SELECT can see other transactions' committed tuples or
  -- its own uncommitted tuples; only the latter must additionally be excluded.
  BEGIN
    anchor := pg_current_xact_id()::text::numeric;
    IF mod(anchor,4294967296)<3 OR pg_xact_status(anchor::text::xid8) IS DISTINCT FROM 'in progress' THEN
      RAISE EXCEPTION 'PROCESSING_SOURCE_UNAVAILABLE' USING ERRCODE='P9292';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'PROCESSING_SOURCE_UNAVAILABLE' USING ERRCODE='P9292';
  END;
  FOR item IN
    SELECT r.id,r.message_id,r.verified_at,r.online_due_at,r.status,r.xmin AS version
    FROM public.data_requests r WHERE r.case_id=p_case AND r.family_id=scope.family_id
      AND r.request_type='DELETE' AND r.scope_kind='OWN_DIALOGUE_MESSAGE'
      AND r.scope_review_claim_account_id=public.app_account_id()
      AND r.scope_review_claim_person_id=public.app_person_id()
      AND r.scope_review_claim_assignment_id=p_assignment AND r.scope_review_claim_parent_grant_id=p_parent
      AND r.status IN ('IN_PROGRESS','PARTIAL','FAILED') AND r.verified_at IS NOT NULL
      AND (p_cursor_at IS NULL OR (r.verified_at,r.id)<(p_cursor_at,p_cursor_id))
    ORDER BY r.verified_at DESC,r.id DESC LIMIT 51
  LOOP
    PERFORM set_config('app.verify_request',item.id::text,true);
    SELECT a.xmin INTO event_version FROM public.business_audit_events a
       WHERE a.resource_id=item.id AND a.resource_type='DATA_REQUEST' AND a.event_type='DATA_REQUEST_SCOPE_VERIFIED'
         AND a.metadata='{}'::jsonb AND a.family_id=scope.family_id AND a.actor_account_id=public.app_account_id() AND a.occurred_at=item.verified_at;
    IF NOT FOUND OR item.online_due_at IS DISTINCT FROM item.verified_at + interval '168 hours' THEN
      RAISE EXCEPTION 'PROCESSING_SOURCE_UNAVAILABLE' USING ERRCODE='P9292';
    END IF;
    seen := '{}'; pending := '{}'; category_markers := '{}'; run_count := 0; versions := ARRAY[item.version,event_version]::xid[];
    FOR fact IN SELECT p.xmin AS version,p.scope_version,p.message_id,p.verified_at,
        p.category,p.reference_kind,p.reference_id,p.state FROM app.own_message_propagation p WHERE p.request_id=item.id
    LOOP
      IF fact.scope_version <> 1 OR fact.message_id IS DISTINCT FROM item.message_id OR
         fact.verified_at IS DISTINCT FROM item.verified_at OR NOT (fact.category = ANY(categories)) OR
         (fact.category='SOURCE' AND (fact.reference_kind <> 'MESSAGE' OR fact.reference_id IS DISTINCT FROM item.message_id)) THEN
        RAISE EXCEPTION 'PROCESSING_SOURCE_UNAVAILABLE' USING ERRCODE='P9292';
      END IF;
      IF fact.reference_kind='CATEGORY' AND fact.reference_id=item.id THEN
        category_markers := array_append(category_markers,fact.category);
      ELSIF fact.category='AI_RUN_CONTEXT_CACHE' AND fact.reference_kind='RUN' THEN
        run_count := run_count + 1;
      END IF;
      IF NOT (fact.category = ANY(seen)) THEN seen := array_append(seen,fact.category); END IF;
      IF fact.state IN ('UNVERIFIED','PENDING','FAILED') AND NOT (fact.category = ANY(pending)) THEN
        pending := array_append(pending,fact.category);
      END IF;
      IF NOT (fact.version = ANY(versions)) THEN versions := array_append(versions,fact.version); END IF;
    END LOOP;
    IF cardinality(seen) <> cardinality(categories) OR cardinality(pending)=0 OR
       cardinality(category_markers)<>8 OR NOT category_markers @> categories[2:9] OR run_count<>1 THEN
      RAISE EXCEPTION 'PROCESSING_SOURCE_UNAVAILABLE' USING ERRCODE='P9292';
    END IF;
    -- The actual SELECT-visible versions above are not historical full-XID
    -- identifiers: VACUUM FREEZE can preserve an ancient raw xmin. Instead,
    -- prove none can be from our uncommitted top transaction or its children.
    -- PG18 assigns parents before children and an active top prevents normal
    -- server allocation from advancing half the 32-bit XID ring. Thus only
    -- the positive half-ring after our actual top can contain our subxids.
    -- In that interval the native status check excludes our still-current
    -- children (including RELEASEd ones), not a guessed historical epoch.
    -- See PG18 transaction-id, subxacts, transaction-iso and routine-vacuuming;
    -- varsup.c GetNewTransactionId/SetTransactionIdLimit, xid8funcs.c
    -- pg_xact_status and xact.c TransactionIdIsCurrentTransactionId.
    FOREACH v IN ARRAY versions LOOP
      IF v IS NULL OR v::text::numeric < 3 THEN
        RAISE EXCEPTION 'PROCESSING_SOURCE_UNAVAILABLE' USING ERRCODE='P9292';
      END IF;
      distance := mod(v::text::numeric - mod(anchor,4294967296) + 4294967296,4294967296);
      IF distance=0 OR distance=2147483648 THEN
        RAISE EXCEPTION 'PROCESSING_SOURCE_UNAVAILABLE' USING ERRCODE='P9292';
      END IF;
      IF distance>2147483648 THEN
        -- Not our top or any of its possible children. Real MVCC visibility
        -- now proves prior commit of this tuple, regardless of its old epoch.
        CONTINUE;
      END IF;
      possible_child := anchor + distance;
      IF possible_child NOT BETWEEN 3 AND 18446744073709551615 OR mod(possible_child,4294967296)<>v::text::numeric THEN
        RAISE EXCEPTION 'PROCESSING_SOURCE_UNAVAILABLE' USING ERRCODE='P9292';
      END IF;
      BEGIN
        -- 'committed' here rules out a CURRENT child: pg_xact_status checks
        -- TransactionIdIsInProgress first. It is not evidence that this raw
        -- xmin really belonged to the queried full ID. Future, unknown, open,
        -- aborted and exceptional statuses leave the possible collision closed.
        IF pg_xact_status(possible_child::text::xid8) IS DISTINCT FROM 'committed' THEN
          RAISE EXCEPTION 'PROCESSING_SOURCE_UNAVAILABLE' USING ERRCODE='P9292';
        END IF;
      EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION 'PROCESSING_SOURCE_UNAVAILABLE' USING ERRCODE='P9292';
      END;
    END LOOP;
    "requestId" := item.id; status := item.status;
    "verifiedAt" := to_char(item.verified_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
    "onlineDueAt" := to_char(item.online_due_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
    "pendingCategories" := ARRAY(SELECT c FROM unnest(categories) WITH ORDINALITY AS canonical(c,n)
      WHERE c=ANY(pending) ORDER BY n);
    RETURN NEXT;
  END LOOP;
  PERFORM 1 FROM app.staff_data_rights_scope(p_case,p_epoch,p_expiry) s
    WHERE s.assignment_id=p_assignment AND s.parent_grant_id=p_parent AND s.family_id=scope.family_id;
  IF NOT FOUND OR NOT has_function_privilege(session_user,command,'EXECUTE') THEN
    RAISE EXCEPTION 'DATA_RIGHTS_CASE_UNAVAILABLE' USING ERRCODE='P9204';
  END IF;
  PERFORM set_config('app.verify_request',coalesce(saved_request,''),true),
          set_config('app.data_rights_review_case',coalesce(saved_case,''),true),
          set_config('app.data_rights_review_family',coalesce(saved_family,''),true);
END
$list$;
REVOKE ALL ON FUNCTION app.list_staff_own_verified_processing(uuid,integer,timestamptz,uuid,uuid,timestamptz,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.list_staff_own_verified_processing(uuid,integer,timestamptz,uuid,uuid,timestamptz,uuid) TO xiaoshuyin_app;
