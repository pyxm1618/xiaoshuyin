-- 117 / 037: bounded, caller-owned backward link. No table/role changes.
-- 085's write-only envelope and all historic facts are unchanged. Reuse the
-- existing key provider with a distinct protocol; never derive A from display order.
DO $dependency$
BEGIN
  -- Fails atomically if this migration is selected without the original
  -- retained link and its closure evidence (never create a dangling seam).
  PERFORM l.result_case_id,h.case_version FROM app.case_recurrence_links l
    JOIN app.case_caregiver_closures h ON h.case_id=l.source_case_id LIMIT 0;
END
$dependency$;

CREATE FUNCTION app.read_own_case_recurrence_source(p_key_id text, p_payload text, p_mac bytea)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $read$
DECLARE
  protocol constant text := 'xiaoshuyin.phase5.case-recurrence-source-read.v1';
  keys constant text[] := ARRAY['protocol','operation','purpose','transactionId','accountId','personId',
    'familyId','resultCaseId','sessionEpoch','sessionExpiresAt','issuedAt','expiresAt'];
  candidate_id uuid;
  eligible_id uuid;
  result_id uuid;
  root_key bytea;
  key_deadline timestamptz;
  crypto_schema name;
  signing_key bytea;
  expected_mac bytea;
  difference integer := 0;
  envelope jsonb;
  issued_at timestamptz;
  expires_at timestamptz;
  session_expires_at timestamptz;
  observed_at timestamptz;
BEGIN
  IF session_user <> 'xiaoshuyin_app' OR p_key_id IS NULL OR p_key_id !~ '^[a-zA-Z0-9_-]{1,64}$'
    OR octet_length(p_payload) NOT BETWEEN 1 AND 4096 OR octet_length(p_mac) IS DISTINCT FROM 32
    OR (p_payload IS JSON OBJECT WITH UNIQUE KEYS) IS NOT TRUE THEN
    RAISE EXCEPTION 'CASE_RECURRENCE_ENVELOPE_REQUIRED' USING ERRCODE = '42501';
  END IF;

  SELECT k.secret, k.accept_until INTO root_key, key_deadline
  FROM app.caregiver_draft_commit_keys k WHERE k.key_id = p_key_id FOR SHARE NOWAIT;
  SELECT n.nspname INTO crypto_schema FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'pgcrypto' AND NOT has_schema_privilege(session_user, n.oid, 'CREATE');
  IF root_key IS NULL OR crypto_schema IS NULL OR key_deadline <= clock_timestamp() THEN
    RAISE EXCEPTION 'CASE_RECURRENCE_ENVELOPE_KEY_UNAVAILABLE' USING ERRCODE = '42501';
  END IF;
  EXECUTE format('SELECT %I.hmac($1,$2,$3)', crypto_schema) INTO signing_key
    USING convert_to(protocol || ':signing-key', 'UTF8'), root_key, 'sha256'::text;
  EXECUTE format('SELECT %I.hmac($1,$2,$3)', crypto_schema) INTO expected_mac
    USING convert_to(protocol || ':' || p_key_id || ':' || p_payload, 'UTF8'), signing_key, 'sha256'::text;
  FOR i IN 0..31 LOOP difference := difference | (get_byte(expected_mac, i) # get_byte(p_mac, i)); END LOOP;
  IF difference <> 0 THEN
    RAISE EXCEPTION 'CASE_RECURRENCE_ENVELOPE_INVALID' USING ERRCODE = '42501';
  END IF;

  envelope := p_payload::jsonb;
  issued_at := (envelope->>'issuedAt')::timestamptz;
  expires_at := (envelope->>'expiresAt')::timestamptz;
  session_expires_at := (envelope->>'sessionExpiresAt')::timestamptz;
  IF NOT envelope ?& keys OR envelope - keys <> '{}'::jsonb OR (
    envelope->>'protocol' = protocol AND envelope->>'operation' = 'SOURCE'
    AND envelope->>'purpose' = 'FAMILY_MANAGEMENT'
    AND envelope->>'resultCaseId' = (envelope->>'resultCaseId')::uuid::text
    AND envelope->>'transactionId' = pg_current_xact_id()::text
    AND current_setting('transaction_isolation') = 'read committed'
    AND public.app_current_purpose() = 'FAMILY_MANAGEMENT'
    AND envelope->>'accountId' = public.app_account_id()::text
    AND envelope->>'personId' = public.app_person_id()::text
    AND envelope->>'familyId' = public.app_family_id()::text
    AND jsonb_typeof(envelope->'sessionEpoch') = 'number'
    AND (envelope->>'sessionEpoch')::integer >= 0
    AND isfinite(issued_at) AND isfinite(expires_at) AND isfinite(session_expires_at)
    AND issued_at <= clock_timestamp() AND expires_at > issued_at
    AND expires_at - issued_at <= interval '30 seconds' AND expires_at <= session_expires_at
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'CASE_RECURRENCE_ENVELOPE_INVALID' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.accounts a JOIN public.persons p ON p.account_id = a.id
  WHERE a.id = public.app_account_id() AND p.id = public.app_person_id()
    AND a.status = 'ACTIVE' AND a.session_epoch = (envelope->>'sessionEpoch')::integer
  FOR SHARE OF a,p;
  IF NOT FOUND OR session_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'CASE_RECURRENCE_SESSION_EXPIRED' USING ERRCODE = 'C3701';
  END IF;
  PERFORM 1 FROM public.families f JOIN public.family_members m ON m.family_id = f.id
  JOIN public.person_compliance_profiles cp ON cp.person_id = m.person_id
  WHERE f.id = public.app_family_id() AND f.created_by_person_id = public.app_person_id()
    AND m.person_id = public.app_person_id() AND cp.age_band = 'ADULT' AND NOT cp.minor_mode
    AND cp.verified_source IN ('GUARDIAN_RELAY', 'GUARDIAN_OBSERVATION', 'SELF_STATEMENT', 'OTHER_MEMBER_RELAY') AND cp.effective_at <= clock_timestamp()
  FOR SHARE OF f,m,cp;
  IF NOT FOUND THEN RAISE EXCEPTION 'CASE_RECURRENCE_SCOPE_UNAVAILABLE' USING ERRCODE = 'C3702'; END IF;
  result_id := (envelope->>'resultCaseId')::uuid;
  -- Discover privately; take both exact Case locks in the same global order
  -- as existing commands and then re-read the physical retained evidence.
  SELECT l.source_case_id INTO candidate_id FROM app.case_recurrence_links l
    WHERE l.result_case_id = result_id AND l.family_id = public.app_family_id();
  IF candidate_id IS NOT NULL THEN
    PERFORM c.id FROM public.cases c WHERE c.id IN (candidate_id,result_id)
      AND c.family_id = public.app_family_id() ORDER BY c.id FOR SHARE OF c;
    SELECT l.source_case_id INTO eligible_id
    FROM app.case_recurrence_links l
    JOIN app.case_caregiver_closures h ON h.case_id=l.source_case_id AND h.family_id=l.family_id
      AND h.case_version=l.source_version
    JOIN public.cases a ON a.id=h.case_id AND a.family_id=h.family_id AND a.version=h.case_version
    JOIN public.cases b ON b.id=l.result_case_id AND b.family_id=l.family_id
    JOIN public.idempotency_keys i ON i.id=l.idempotency_slot_id
    JOIN public.case_events e ON e.case_id=b.id AND e.family_id=b.family_id
      AND e.actor_account_id=i.actor_account_id AND e.event_type='CASE_CREATED'
    WHERE l.result_case_id=result_id AND l.source_case_id=candidate_id AND l.family_id=public.app_family_id()
      AND a.status='CLOSED' AND a.phase='CLOSED' AND NOT a.is_primary
      AND b.created_by_person_id=public.app_person_id() AND i.actor_account_id=public.app_account_id()
      AND i.command_type='CASE_CREATE_RECURRENCE' AND i.response_status=201
      AND jsonb_typeof(i.response_body->'primaryAtCreation')='boolean'
      AND e.metadata=jsonb_build_object('version',1,'primary',i.response_body->'primaryAtCreation')
      AND i.response_body=jsonb_build_object('sourceCaseId',a.id,'caseId',b.id,
          'caseVersionAtCreation',1,'primaryAtCreation',e.metadata->'primary')
    FOR SHARE OF l,h,i,e;
  END IF;
  observed_at := clock_timestamp();
  IF session_expires_at <= observed_at THEN
    RAISE EXCEPTION 'CASE_RECURRENCE_SESSION_EXPIRED' USING ERRCODE = 'C3701';
  END IF;
  IF least(expires_at, coalesce(key_deadline,expires_at)) <= observed_at THEN
    RAISE EXCEPTION 'CASE_RECURRENCE_READ_PROOF_EXPIRED' USING ERRCODE = '42501';
  END IF;
  RETURN eligible_id;
END
$read$;
REVOKE ALL ON FUNCTION app.read_own_case_recurrence_source(text,text,bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_own_case_recurrence_source(text,text,bytea) TO xiaoshuyin_app;
