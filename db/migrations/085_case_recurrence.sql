-- 085 / Slice 37: retain a narrow link to the source version, with no runtime table access.
DO $dependency$
BEGIN
  PERFORM case_id, family_id, case_version FROM app.case_caregiver_closures LIMIT 0;
END
$dependency$;

DO $vocabulary$
DECLARE
  prior text;
BEGIN
  SELECT pg_get_expr(c.conbin, c.conrelid) INTO STRICT prior
  FROM pg_constraint c WHERE c.conrelid = 'public.idempotency_keys'::regclass
    AND c.conname = 'idempotency_keys_command_type_check';
  ALTER TABLE public.idempotency_keys DROP CONSTRAINT idempotency_keys_command_type_check;
  EXECUTE format('ALTER TABLE public.idempotency_keys ADD CONSTRAINT idempotency_keys_command_type_check
    CHECK ((%s) OR command_type = ''CASE_CREATE_RECURRENCE'')', prior);

  SELECT pg_get_expr(c.conbin, c.conrelid) INTO STRICT prior
  FROM pg_constraint c WHERE c.conrelid = 'public.idempotency_keys'::regclass
    AND c.conname = 'idempotency_keys_key_representation_check';
  ALTER TABLE public.idempotency_keys DROP CONSTRAINT idempotency_keys_key_representation_check;
  EXECUTE format('ALTER TABLE public.idempotency_keys ADD CONSTRAINT idempotency_keys_key_representation_check
    CHECK (CASE WHEN command_type = ''CASE_CREATE_RECURRENCE'' THEN idempotency_key IS NULL
      AND idempotency_key_bytes IS NOT NULL AND octet_length(idempotency_key_bytes) BETWEEN 16 AND 256
      AND octet_length(idempotency_key_bytes) %% 2 = 0 ELSE (%s) END)', prior);
END
$vocabulary$;

CREATE TABLE app.case_recurrence_links (
  family_id uuid NOT NULL,
  source_case_id uuid NOT NULL,
  result_case_id uuid PRIMARY KEY,
  source_version integer NOT NULL CHECK (source_version > 0),
  idempotency_slot_id uuid NOT NULL UNIQUE REFERENCES public.idempotency_keys(id) ON DELETE RESTRICT,
  FOREIGN KEY (source_case_id, family_id) REFERENCES public.cases(id, family_id) ON DELETE CASCADE,
  FOREIGN KEY (result_case_id, family_id) REFERENCES public.cases(id, family_id) ON DELETE CASCADE,
  CHECK (source_case_id <> result_case_id)
);
CREATE INDEX case_recurrence_links_source ON app.case_recurrence_links(source_case_id, family_id);
ALTER TABLE app.case_recurrence_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.case_recurrence_links FORCE ROW LEVEL SECURITY;
CREATE POLICY recurrence_link_owner ON app.case_recurrence_links TO xiaoshuyin_migrator USING (true) WITH CHECK (true);
REVOKE ALL ON app.case_recurrence_links FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION app.verify_case_recurrence_envelope(p_key_id text, p_payload text, p_mac bytea) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $verify$
DECLARE
  protocol constant text := 'xiaoshuyin.phase5.case-recurrence.v1';
  keys constant text[] := ARRAY[
    'protocol','operation','transactionId','accountId','personId','familyId','caseId',
    'resultCaseId','sessionEpoch','sessionExpiresAt','expectedCaseVersion','issuedAt','expiresAt',
    'requestCanonical','requestHash','idempotencyKeyHash'
  ];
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
    envelope->>'protocol' = protocol AND envelope->>'operation' IN ('PROVE', 'BIND', 'REPLAY')
    AND (CASE WHEN envelope->>'operation' = 'PROVE' THEN envelope->'resultCaseId' = 'null'::jsonb
         ELSE envelope->>'resultCaseId' = (envelope->>'resultCaseId')::uuid::text END)
    AND envelope->>'transactionId' = pg_current_xact_id()::text
    AND current_setting('transaction_isolation') = 'read committed'
    AND public.app_current_purpose() = 'FAMILY_MANAGEMENT'
    AND envelope->>'accountId' = public.app_account_id()::text
    AND envelope->>'personId' = public.app_person_id()::text
    AND envelope->>'familyId' = public.app_family_id()::text
    AND envelope->>'caseId' = (envelope->>'caseId')::uuid::text
    AND jsonb_typeof(envelope->'sessionEpoch') = 'number'
    AND (envelope->>'sessionEpoch')::integer >= 0
    AND jsonb_typeof(envelope->'expectedCaseVersion') = 'number'
    AND (envelope->>'expectedCaseVersion')::integer BETWEEN 1 AND 2147483647
    AND envelope->>'requestHash' ~ '^[a-f0-9]{64}$'
    AND envelope->>'idempotencyKeyHash' ~ '^[a-f0-9]{64}$'
    AND (envelope->>'requestCanonical') IS JSON OBJECT WITH UNIQUE KEYS
    AND (envelope->>'requestCanonical')::jsonb = jsonb_build_object(
      'familyId', envelope->'familyId', 'caseId', envelope->'caseId',
      'expectedCaseVersion', envelope->'expectedCaseVersion', 'intent', 'CREATE_RECURRENCE')
    AND encode(sha256(convert_to(envelope->>'requestCanonical','UTF8')), 'hex') = envelope->>'requestHash'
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
  -- Bind the verified command to the locked key's acceptance window.
  observed_at := clock_timestamp();
  IF session_expires_at <= observed_at THEN
    RAISE EXCEPTION 'CASE_RECURRENCE_SESSION_EXPIRED' USING ERRCODE = 'C3701';
  END IF;
  expires_at := least(expires_at, coalesce(key_deadline, expires_at));
  IF expires_at <= observed_at THEN
    RAISE EXCEPTION 'CASE_RECURRENCE_ENVELOPE_EXPIRED' USING ERRCODE = '42501';
  END IF;
  RETURN envelope || jsonb_build_object('trustedWriteExpiresAt', expires_at);
END
$verify$;
REVOKE ALL ON FUNCTION app.verify_case_recurrence_envelope(text,text,bytea) FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION app.authorize_case_recurrence(p_key_id text, p_payload text, p_mac bytea) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $command$
DECLARE
  envelope jsonb := app.verify_case_recurrence_envelope(p_key_id, p_payload, p_mac);
  operation text := envelope->>'operation';
  source_id uuid := (envelope->>'caseId')::uuid;
  result_id uuid := (envelope->>'resultCaseId')::uuid;
  expected_version integer := (envelope->>'expectedCaseVersion')::integer;
  family_id_value uuid := public.app_family_id();
  slot record;
  new_case public.cases;
  observed_at timestamptz;
BEGIN
  SELECT i.*, i.xmin AS row_xmin INTO STRICT slot FROM public.idempotency_keys i
  WHERE i.actor_account_id = public.app_account_id() AND i.command_type = 'CASE_CREATE_RECURRENCE'
    AND i.request_hash = envelope->>'requestHash'
    AND encode(sha256(i.idempotency_key_bytes), 'hex') = envelope->>'idempotencyKeyHash'
  FOR UPDATE NOWAIT;

  -- The ONLY source fact consumed from 083: exact family, case and version.
  PERFORM 1
  FROM app.case_caregiver_closures f
  JOIN public.cases c ON c.id = f.case_id AND c.family_id = f.family_id AND c.version = f.case_version
  WHERE f.case_id = source_id AND f.family_id = family_id_value AND f.case_version = expected_version
    AND c.status = 'CLOSED' AND c.phase = 'CLOSED' AND NOT c.is_primary
  FOR UPDATE OF c NOWAIT;
  IF NOT FOUND THEN RETURN false; END IF;
  observed_at := clock_timestamp();
  IF (envelope->>'sessionExpiresAt')::timestamptz <= observed_at THEN
    RAISE EXCEPTION 'CASE_RECURRENCE_SESSION_EXPIRED' USING ERRCODE = 'C3701';
  END IF;
  IF (envelope->>'trustedWriteExpiresAt')::timestamptz <= observed_at THEN
    RAISE EXCEPTION 'CASE_RECURRENCE_ENVELOPE_EXPIRED' USING ERRCODE = '42501';
  END IF;

  IF operation = 'REPLAY' THEN
    IF NOT EXISTS (SELECT 1 FROM app.case_recurrence_links l WHERE l.idempotency_slot_id = slot.id) THEN
      RETURN false;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM app.case_recurrence_links l
      WHERE l.family_id = family_id_value AND l.source_case_id = source_id
        AND l.source_version = expected_version AND l.result_case_id = result_id
        AND l.idempotency_slot_id = slot.id) THEN
      RAISE EXCEPTION 'CASE_RECURRENCE_LINK_INCONSISTENT' USING ERRCODE = '23514';
    END IF;
    IF slot.response_status <> 201 OR NOT EXISTS (
      SELECT 1 FROM public.cases c
      JOIN public.case_events e ON e.case_id = c.id AND e.family_id = c.family_id
      WHERE c.id = result_id AND c.family_id = family_id_value AND c.created_by_person_id = public.app_person_id()
        AND e.event_type = 'CASE_CREATED' AND e.actor_account_id = public.app_account_id()
        AND e.metadata = jsonb_build_object('version', 1, 'primary', slot.response_body->'primaryAtCreation')
        AND jsonb_typeof(slot.response_body->'primaryAtCreation') = 'boolean'
        AND slot.response_body = jsonb_build_object(
          'sourceCaseId', source_id, 'caseId', result_id, 'caseVersionAtCreation', 1,
          'primaryAtCreation', e.metadata->'primary')
    ) THEN
      RAISE EXCEPTION 'CASE_RECURRENCE_REPLAY_INCONSISTENT' USING ERRCODE = '23514';
    END IF;
    RETURN true;
  END IF;

  IF slot.response_status <> 0 OR slot.row_xmin <> pg_current_xact_id()::xid THEN
    RAISE EXCEPTION 'CASE_RECURRENCE_SLOT_REQUIRED' USING ERRCODE = '23514';
  END IF;
  IF operation = 'PROVE' THEN RETURN true; END IF;

  SELECT c.* INTO STRICT new_case FROM public.cases c
  WHERE c.id = result_id AND c.family_id = family_id_value AND c.created_by_person_id = public.app_person_id()
    AND c.version = 1 AND c.status = 'OPEN' AND c.phase = 'INTAKE' AND c.creation_mode IS NULL
    AND c.xmin = pg_current_xact_id()::xid;
  INSERT INTO app.case_recurrence_links(family_id, source_case_id, result_case_id, source_version, idempotency_slot_id)
  VALUES (family_id_value, source_id, new_case.id, expected_version, slot.id);
  RETURN true;
END
$command$;
REVOKE ALL ON FUNCTION app.authorize_case_recurrence(text,text,bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.authorize_case_recurrence(text,text,bytea) TO xiaoshuyin_app;

CREATE FUNCTION app.guard_case_recurrence_slot() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $guard$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.response_status = 0 AND NEW.response_body = '{}'::jsonb THEN RETURN NEW; END IF;
  ELSIF OLD.command_type = 'CASE_CREATE_RECURRENCE' AND OLD.response_status = 0
    AND (to_jsonb(NEW) - ARRAY['response_status','response_body']) =
      (to_jsonb(OLD) - ARRAY['response_status','response_body'])
    AND NEW.response_status = 201 AND EXISTS (
      SELECT 1 FROM app.case_recurrence_links l
      JOIN public.cases c ON c.id = l.result_case_id AND c.family_id = l.family_id
      WHERE l.idempotency_slot_id = OLD.id AND l.xmin = pg_current_xact_id()::xid
        AND NEW.response_body = jsonb_build_object(
          'sourceCaseId', l.source_case_id, 'caseId', l.result_case_id, 'caseVersionAtCreation', 1,
          'primaryAtCreation', c.is_primary)
    ) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'CASE_RECURRENCE_SLOT_AUTHORITY_REQUIRED' USING ERRCODE = '42501';
END
$guard$;
REVOKE ALL ON FUNCTION app.guard_case_recurrence_slot() FROM PUBLIC, xiaoshuyin_app;
CREATE TRIGGER case_recurrence_slot_insert
BEFORE INSERT ON public.idempotency_keys FOR EACH ROW WHEN (NEW.command_type = 'CASE_CREATE_RECURRENCE')
EXECUTE FUNCTION app.guard_case_recurrence_slot();
CREATE TRIGGER case_recurrence_slot_update
BEFORE UPDATE ON public.idempotency_keys FOR EACH ROW
WHEN (OLD.command_type = 'CASE_CREATE_RECURRENCE' OR NEW.command_type = 'CASE_CREATE_RECURRENCE')
EXECUTE FUNCTION app.guard_case_recurrence_slot();

CREATE FUNCTION app.assert_case_recurrence_settled() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $settlement$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM app.case_recurrence_links l
    JOIN public.idempotency_keys i ON i.id = l.idempotency_slot_id
    JOIN public.cases c ON c.id = l.result_case_id AND c.family_id = l.family_id
    JOIN public.case_events e ON e.case_id = c.id AND e.family_id = l.family_id AND e.actor_account_id = i.actor_account_id
    JOIN public.business_audit_events a ON a.resource_id = c.id AND a.family_id = l.family_id
      AND a.actor_account_id = i.actor_account_id AND a.resource_type = 'CASE'
    WHERE l.idempotency_slot_id = NEW.id AND i.response_status = 201
      AND c.xmin = pg_current_xact_id()::xid AND c.version = 1
      AND e.event_type = 'CASE_CREATED' AND a.event_type = 'CASE_CREATED'
      AND e.metadata = jsonb_build_object('version', 1, 'primary', c.is_primary) AND a.metadata = e.metadata
      AND i.response_body = jsonb_build_object(
        'sourceCaseId', l.source_case_id, 'caseId', l.result_case_id, 'caseVersionAtCreation', 1,
        'primaryAtCreation', c.is_primary)
  ) THEN
    RAISE EXCEPTION 'CASE_RECURRENCE_INCOMPLETE' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$settlement$;
REVOKE ALL ON FUNCTION app.assert_case_recurrence_settled() FROM PUBLIC, xiaoshuyin_app;
CREATE CONSTRAINT TRIGGER case_recurrence_slot_settled
AFTER INSERT ON public.idempotency_keys DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW.command_type = 'CASE_CREATE_RECURRENCE') EXECUTE FUNCTION app.assert_case_recurrence_settled();
