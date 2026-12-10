-- Slice 36 / U16: explicit closure fact and current-primary transition.
-- 081 owns ordinary follow-up cancellation and must precede this writer.
DO $dependency$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.cases'::regclass
      AND tgname = 'cases_primary_switch_followups' AND tgenabled IN ('O', 'A')
      AND tgfoid = to_regprocedure('app.consume_primary_switch_followups()')
  ) THEN
    RAISE EXCEPTION '083 requires the enabled 081 primary switch cancellation trigger';
  END IF;
END
$dependency$;

DO $vocabulary$
DECLARE
  target record;
  prior text;
BEGIN
  FOR target IN SELECT * FROM (VALUES
    ('case_events', 'case_events_event_type_check', 'event_type = ''CASE_CLOSED'''),
    ('case_events', 'case_events_metadata_shape_check',
      'event_type = ''CASE_CLOSED'' AND jsonb_typeof(metadata) = ''object'''),
    ('business_audit_events', 'business_audit_events_event_type_check', 'event_type = ''CASE_CLOSED'''),
    ('idempotency_keys', 'idempotency_keys_command_type_check', 'command_type = ''CASE_CLOSE''')
  ) AS vocabulary(table_name, constraint_name, additional)
  LOOP
    SELECT pg_get_expr(c.conbin, c.conrelid) INTO STRICT prior
    FROM pg_constraint c WHERE c.conrelid = format('public.%I', target.table_name)::regclass
      AND c.conname = target.constraint_name;
    EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I', target.table_name, target.constraint_name);
    EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I CHECK ((%s) OR (%s))',
      target.table_name, target.constraint_name, prior, target.additional);
  END LOOP;
  SELECT pg_get_expr(c.conbin, c.conrelid) INTO STRICT prior
  FROM pg_constraint c WHERE c.conrelid = 'public.idempotency_keys'::regclass
    AND c.conname = 'idempotency_keys_key_representation_check';
  ALTER TABLE public.idempotency_keys DROP CONSTRAINT idempotency_keys_key_representation_check;
  EXECUTE format(
    'ALTER TABLE public.idempotency_keys ADD CONSTRAINT idempotency_keys_key_representation_check
       CHECK (CASE WHEN command_type = ''CASE_CLOSE'' THEN idempotency_key IS NULL
          AND idempotency_key_bytes IS NOT NULL AND octet_length(idempotency_key_bytes) BETWEEN 16 AND 256
          AND octet_length(idempotency_key_bytes) %% 2 = 0 ELSE (%s) END)', prior);
END
$vocabulary$;

CREATE TABLE app.case_caregiver_closures (
  case_id uuid PRIMARY KEY,
  family_id uuid NOT NULL,
  expected_case_version integer NOT NULL CHECK (expected_case_version > 0),
  case_version integer NOT NULL CHECK (case_version = expected_case_version + 1),
  closure_reason text NOT NULL CHECK (closure_reason = 'USER_WITHDREW'),
  outcome text NOT NULL CHECK (outcome IN ('IMPROVED', 'NO_CHANGE', 'WORSENED', 'UNKNOWN')),
  outcome_basis jsonb NOT NULL,
  decision_basis jsonb NOT NULL,
  requested_by_account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
  requested_by_person_id uuid NOT NULL REFERENCES public.persons(id) ON DELETE RESTRICT,
  actor_source text NOT NULL CHECK (actor_source = 'AUTHENTICATED_CAREGIVER_DECISION'),
  closed_at timestamptz NOT NULL,
  previous_phase public.case_phase NOT NULL CHECK (previous_phase <> 'CLOSED'),
  request_hash text NOT NULL,
  idempotency_slot_id uuid UNIQUE NOT NULL REFERENCES public.idempotency_keys(id) ON DELETE RESTRICT,
  case_event_id uuid UNIQUE NOT NULL,
  audit_event_id uuid UNIQUE NOT NULL,
  transaction_id xid8 NOT NULL,
  session_expires_at timestamptz NOT NULL,
  trusted_write_expires_at timestamptz NOT NULL,
  FOREIGN KEY (case_id, family_id) REFERENCES public.cases(id, family_id) ON DELETE RESTRICT
);
ALTER TABLE app.case_caregiver_closures ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.case_caregiver_closures FORCE ROW LEVEL SECURITY;
CREATE POLICY caregiver_closure_owner ON app.case_caregiver_closures TO xiaoshuyin_migrator
  USING (true) WITH CHECK (true);
REVOKE ALL ON app.case_caregiver_closures FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION app.caregiver_closure_receipt(fact app.case_caregiver_closures) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
RETURN jsonb_build_object(
  'caseId', fact.case_id, 'status', 'CLOSED', 'phase', 'CLOSED',
  'caseVersion', fact.case_version, 'closureReason', fact.closure_reason,
  'closedAt', to_char(fact.closed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
REVOKE ALL ON FUNCTION app.caregiver_closure_receipt(app.case_caregiver_closures) FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION app.caregiver_closure_event_fields(fact app.case_caregiver_closures) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
RETURN jsonb_build_object('reason', fact.closure_reason, 'version', fact.case_version);
REVOKE ALL ON FUNCTION app.caregiver_closure_event_fields(app.case_caregiver_closures) FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION app.guard_caregiver_closure_case_edge() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $guard$
BEGIN
  IF TG_OP = 'UPDATE' AND (OLD.status = 'CLOSED' OR OLD.phase = 'CLOSED') THEN
    IF NEW.status IS DISTINCT FROM OLD.status OR NEW.phase IS DISTINCT FROM OLD.phase
      OR NEW.is_primary IS DISTINCT FROM OLD.is_primary OR NEW.version IS DISTINCT FROM OLD.version
      OR NEW.id IS DISTINCT FROM OLD.id OR NEW.family_id IS DISTINCT FROM OLD.family_id THEN
      RAISE EXCEPTION 'CLOSED_CASE_TRANSITION_FORBIDDEN' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status <> 'CLOSED' AND NEW.phase <> 'CLOSED' THEN RETURN NEW; END IF;
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'CASE_CLOSURE_AUTHORITY_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF OLD.status = 'OPEN' AND OLD.is_primary AND NEW.status = 'CLOSED' AND NEW.phase = 'CLOSED'
    AND NOT NEW.is_primary AND NEW.id = OLD.id AND NEW.family_id = OLD.family_id
    AND EXISTS (
      SELECT 1 FROM app.case_caregiver_closures f
      WHERE f.case_id = OLD.id AND f.family_id = OLD.family_id
        AND f.expected_case_version = OLD.version AND f.case_version = NEW.version
        AND f.transaction_id = pg_current_xact_id() AND f.previous_phase = OLD.phase
        AND f.session_expires_at > clock_timestamp()
        AND f.trusted_write_expires_at > clock_timestamp()
    ) THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'CASE_CLOSURE_AUTHORITY_REQUIRED' USING ERRCODE = '42501';
END
$guard$;
REVOKE ALL ON FUNCTION app.guard_caregiver_closure_case_edge() FROM PUBLIC, xiaoshuyin_app;
CREATE TRIGGER cases_caregiver_closure_edge
  BEFORE INSERT OR UPDATE ON public.cases FOR EACH ROW
  EXECUTE FUNCTION app.guard_caregiver_closure_case_edge();

CREATE FUNCTION app.guard_caregiver_closure_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $guard$
DECLARE
  fact app.case_caregiver_closures;
BEGIN
  IF NEW.event_type <> 'CASE_CLOSED' THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'case_events' THEN
    SELECT f.* INTO fact FROM app.case_caregiver_closures f
      WHERE f.case_event_id = NEW.id AND f.case_id = NEW.case_id;
  ELSE
    SELECT f.* INTO fact FROM app.case_caregiver_closures f
      WHERE f.audit_event_id = NEW.id AND f.case_id = NEW.resource_id AND NEW.resource_type = 'CASE';
  END IF;
  IF fact.case_id IS NULL OR fact.transaction_id <> pg_current_xact_id()
    OR fact.family_id IS DISTINCT FROM NEW.family_id
    OR fact.requested_by_account_id IS DISTINCT FROM NEW.actor_account_id
    OR fact.closed_at IS DISTINCT FROM NEW.occurred_at
    OR app.caregiver_closure_event_fields(fact) IS DISTINCT FROM NEW.metadata THEN
    RAISE EXCEPTION 'CASE_CLOSURE_EVENT_AUTHORITY_REQUIRED' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$guard$;
REVOKE ALL ON FUNCTION app.guard_caregiver_closure_event() FROM PUBLIC, xiaoshuyin_app;
CREATE TRIGGER case_events_caregiver_closure_guard
  BEFORE INSERT ON public.case_events FOR EACH ROW EXECUTE FUNCTION app.guard_caregiver_closure_event();
CREATE TRIGGER business_audit_events_caregiver_closure_guard
  BEFORE INSERT ON public.business_audit_events FOR EACH ROW EXECUTE FUNCTION app.guard_caregiver_closure_event();

CREATE FUNCTION app.guard_caregiver_closure_slot() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $guard$
DECLARE
  fact app.case_caregiver_closures;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.command_type = 'CASE_CLOSE' THEN
      RAISE EXCEPTION 'CASE_CLOSURE_SLOT_IMMUTABLE' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.command_type = 'CASE_CLOSE' THEN
    IF NEW.response_status = 0 AND NEW.response_body = '{}'::jsonb THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'CASE_CLOSURE_SLOT_AUTHORITY_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' AND (OLD.command_type = 'CASE_CLOSE' OR NEW.command_type = 'CASE_CLOSE') THEN
    SELECT f.* INTO fact FROM app.case_caregiver_closures f WHERE f.idempotency_slot_id = OLD.id;
    IF OLD.command_type = 'CASE_CLOSE' AND OLD.response_status = 0
      AND (to_jsonb(NEW) - ARRAY['response_status','response_body']) =
        (to_jsonb(OLD) - ARRAY['response_status','response_body'])
      AND fact.case_id IS NOT NULL AND fact.transaction_id = pg_current_xact_id()
      AND NEW.response_status = 200 AND NEW.response_body = app.caregiver_closure_receipt(fact) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'CASE_CLOSURE_SLOT_AUTHORITY_REQUIRED' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$guard$;
REVOKE ALL ON FUNCTION app.guard_caregiver_closure_slot() FROM PUBLIC, xiaoshuyin_app;
CREATE TRIGGER idempotency_caregiver_closure_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.idempotency_keys FOR EACH ROW
  EXECUTE FUNCTION app.guard_caregiver_closure_slot();

CREATE FUNCTION app.assert_caregiver_closure_settled() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $guard$
DECLARE
  fact app.case_caregiver_closures;
  receipt jsonb;
BEGIN
  IF NEW.command_type <> 'CASE_CLOSE' THEN RETURN NULL; END IF;
  SELECT f.* INTO fact FROM app.case_caregiver_closures f WHERE f.idempotency_slot_id = NEW.id;
  IF fact.case_id IS NULL OR fact.transaction_id <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'CASE_CLOSURE_INCOMPLETE' USING ERRCODE = '23514';
  END IF;
  receipt := app.caregiver_closure_receipt(fact);
  IF NOT EXISTS (
    SELECT 1 FROM public.idempotency_keys i JOIN public.cases c ON c.id = fact.case_id AND c.family_id = fact.family_id
    JOIN public.case_events e ON e.id = fact.case_event_id AND e.family_id = c.family_id AND e.case_id = c.id
    JOIN public.business_audit_events a ON a.id = fact.audit_event_id AND a.family_id = c.family_id AND a.resource_id = c.id
    WHERE i.id = fact.idempotency_slot_id AND i.command_type = 'CASE_CLOSE' AND i.response_status = 200
      AND i.actor_account_id = fact.requested_by_account_id AND i.request_hash = fact.request_hash AND i.response_body = receipt
      AND c.status = 'CLOSED' AND c.phase = 'CLOSED' AND NOT c.is_primary AND c.version = fact.case_version
      AND e.event_type = 'CASE_CLOSED' AND a.event_type = 'CASE_CLOSED'
  ) OR EXISTS (
    SELECT 1 FROM public.case_followup_schedules s
    LEFT JOIN pgboss.job j ON j.name = 'caregiver-followup'
      AND j.singleton_key = s.id::text || ':' || s.schedule_revision::text
      AND j.data = jsonb_build_object('scheduleId', s.id, 'scheduleRevision', s.schedule_revision)
      AND j.state IN ('created', 'retry', 'active')
    WHERE s.family_id = fact.family_id AND s.case_id = fact.case_id
      AND s.node_type = 'REVIEW' AND s.tracking_mode = 'USER_INITIATED_RETURN'
      AND (s.status = 'SCHEDULED' OR (s.status = 'CANCELLED' AND j.id IS NOT NULL))
  ) THEN
    RAISE EXCEPTION 'CASE_CLOSURE_INCOMPLETE' USING ERRCODE = '23514';
  END IF;
  IF fact.session_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'CASE_CLOSURE_SESSION_EXPIRED' USING ERRCODE = 'C3601';
  END IF;
  IF fact.trusted_write_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'CASE_CLOSURE_TRUSTED_WRITE_EXPIRED' USING ERRCODE = '42501';
  END IF;
  RETURN NULL;
END
$guard$;
REVOKE ALL ON FUNCTION app.assert_caregiver_closure_settled() FROM PUBLIC, xiaoshuyin_app;
CREATE CONSTRAINT TRIGGER idempotency_caregiver_closure_settlement
  AFTER INSERT ON public.idempotency_keys DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.command_type = 'CASE_CLOSE') EXECUTE FUNCTION app.assert_caregiver_closure_settled();

CREATE FUNCTION app.verify_caregiver_closure_envelope(p_key_id text, p_payload text, p_mac bytea) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $verify$
DECLARE
  protocol constant text := 'xiaoshuyin.phase5.caregiver-case-closure.v1';
  keys constant text[] := ARRAY[
    'protocol','operation','transactionId','accountId','personId','familyId','caseId',
    'sessionEpoch','sessionExpiresAt','expectedCaseVersion','issuedAt','expiresAt',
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
BEGIN
  IF session_user <> 'xiaoshuyin_app' OR p_key_id IS NULL OR p_key_id !~ '^[a-zA-Z0-9_-]{1,64}$'
    OR octet_length(p_payload) NOT BETWEEN 1 AND 4096 OR octet_length(p_mac) IS DISTINCT FROM 32
    OR (p_payload IS JSON OBJECT WITH UNIQUE KEYS) IS NOT TRUE THEN
    RAISE EXCEPTION 'CASE_CLOSURE_ENVELOPE_REQUIRED' USING ERRCODE = '42501';
  END IF;

  SELECT k.secret, k.accept_until INTO root_key, key_deadline
  FROM app.caregiver_draft_commit_keys k WHERE k.key_id = p_key_id FOR SHARE NOWAIT;
  SELECT n.nspname INTO crypto_schema FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'pgcrypto' AND NOT has_schema_privilege(session_user, n.oid, 'CREATE');
  IF root_key IS NULL OR crypto_schema IS NULL OR key_deadline <= clock_timestamp() THEN
    RAISE EXCEPTION 'CASE_CLOSURE_ENVELOPE_KEY_UNAVAILABLE' USING ERRCODE = '42501';
  END IF;
  EXECUTE format('SELECT %I.hmac($1,$2,$3)', crypto_schema) INTO signing_key
    USING convert_to(protocol || ':signing-key', 'UTF8'), root_key, 'sha256'::text;
  EXECUTE format('SELECT %I.hmac($1,$2,$3)', crypto_schema) INTO expected_mac
    USING convert_to(protocol || ':' || p_key_id || ':' || p_payload, 'UTF8'), signing_key, 'sha256'::text;
  FOR i IN 0..31 LOOP difference := difference | (get_byte(expected_mac, i) # get_byte(p_mac, i)); END LOOP;
  IF difference <> 0 THEN
    RAISE EXCEPTION 'CASE_CLOSURE_ENVELOPE_INVALID' USING ERRCODE = '42501';
  END IF;

  envelope := p_payload::jsonb;
  issued_at := (envelope->>'issuedAt')::timestamptz;
  expires_at := (envelope->>'expiresAt')::timestamptz;
  session_expires_at := (envelope->>'sessionExpiresAt')::timestamptz;
  IF NOT envelope ?& keys OR envelope - keys <> '{}'::jsonb OR (
    envelope->>'protocol' = protocol AND envelope->>'operation' IN ('COMMIT', 'REPLAY')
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
      'expectedCaseVersion', envelope->'expectedCaseVersion', 'reason', 'USER_WITHDREW')
    AND encode(sha256(convert_to(envelope->>'requestCanonical','UTF8')), 'hex') = envelope->>'requestHash'
    AND isfinite(issued_at) AND isfinite(expires_at) AND isfinite(session_expires_at)
    AND issued_at <= clock_timestamp() AND expires_at > issued_at
    AND expires_at - issued_at <= interval '30 seconds' AND expires_at <= session_expires_at
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'CASE_CLOSURE_ENVELOPE_INVALID' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.accounts a JOIN public.persons p ON p.account_id = a.id
  WHERE a.id = public.app_account_id() AND p.id = public.app_person_id()
    AND a.status = 'ACTIVE' AND a.session_epoch = (envelope->>'sessionEpoch')::integer
  FOR SHARE OF a,p;
  IF NOT FOUND OR session_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'CASE_CLOSURE_SESSION_EXPIRED' USING ERRCODE = 'C3601';
  END IF;
  PERFORM 1 FROM public.families f JOIN public.family_members m ON m.family_id = f.id
  JOIN public.person_compliance_profiles cp ON cp.person_id = m.person_id
  WHERE f.id = public.app_family_id() AND f.created_by_person_id = public.app_person_id()
    AND m.person_id = public.app_person_id() AND cp.age_band = 'ADULT' AND NOT cp.minor_mode
    AND cp.verified_source IS NOT NULL AND cp.effective_at <= clock_timestamp()
  FOR SHARE OF f,m,cp;
  IF NOT FOUND THEN RAISE EXCEPTION 'CASE_CLOSURE_SCOPE_UNAVAILABLE' USING ERRCODE = 'C3602'; END IF;
  -- Bind the verified command to the locked key's acceptance window.
  expires_at := least(expires_at, coalesce(key_deadline, expires_at));
  IF expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'CASE_CLOSURE_ENVELOPE_EXPIRED' USING ERRCODE = '42501';
  END IF;
  RETURN envelope || jsonb_build_object('trustedWriteExpiresAt', expires_at);
END
$verify$;
REVOKE ALL ON FUNCTION app.verify_caregiver_closure_envelope(text,text,bytea) FROM PUBLIC, xiaoshuyin_app;

CREATE FUNCTION app.commit_caregiver_case_closure(p_key_id text, p_payload text, p_mac bytea) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $commit$
DECLARE
  envelope jsonb := app.verify_caregiver_closure_envelope(p_key_id, p_payload, p_mac);
  kase public.cases;
  slot public.idempotency_keys;
  fact app.case_caregiver_closures;
  target_case_id uuid := (envelope->>'caseId')::uuid;
  expected_version integer := (envelope->>'expectedCaseVersion')::integer;
  session_expires_at timestamptz := (envelope->>'sessionExpiresAt')::timestamptz;
  trusted_write_expires_at timestamptz := (envelope->>'trustedWriteExpiresAt')::timestamptz;
  has_review_candidate boolean;
  receipt jsonb;
BEGIN
  SELECT i.* INTO STRICT slot FROM public.idempotency_keys i
  WHERE i.actor_account_id = public.app_account_id() AND i.command_type = 'CASE_CLOSE'
    AND i.request_hash = envelope->>'requestHash'
    AND encode(sha256(i.idempotency_key_bytes), 'hex') = envelope->>'idempotencyKeyHash';
  SELECT c.* INTO kase FROM public.cases c
  WHERE c.id = target_case_id AND c.family_id = public.app_family_id() FOR UPDATE NOWAIT;
  IF NOT FOUND THEN RAISE EXCEPTION 'CASE_CLOSURE_SCOPE_UNAVAILABLE' USING ERRCODE = 'C3602'; END IF;
  IF session_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'CASE_CLOSURE_SESSION_EXPIRED' USING ERRCODE = 'C3601';
  END IF;

  IF envelope->>'operation' = 'REPLAY' THEN
    SELECT f.* INTO STRICT fact FROM app.case_caregiver_closures f
    WHERE f.case_id = kase.id AND f.family_id = kase.family_id AND f.idempotency_slot_id = slot.id
      AND f.requested_by_account_id = public.app_account_id() AND f.requested_by_person_id = public.app_person_id()
      AND f.expected_case_version = expected_version AND f.request_hash = slot.request_hash;
    receipt := app.caregiver_closure_receipt(fact);
    IF slot.response_status <> 200 OR slot.response_body <> receipt OR kase.status <> 'CLOSED'
      OR kase.phase <> 'CLOSED' OR kase.is_primary OR kase.version <> fact.case_version THEN
      RAISE EXCEPTION 'CASE_CLOSURE_REPLAY_INCONSISTENT' USING ERRCODE = '23514';
    END IF;
    RETURN receipt;
  END IF;

  IF slot.response_status <> 0 OR kase.status <> 'OPEN' OR kase.phase = 'CLOSED'
    OR NOT kase.is_primary OR kase.version <> expected_version OR kase.version = 2147483647
    OR slot.xmin <> pg_current_xact_id()::xid THEN
    RAISE EXCEPTION 'CASE_CLOSURE_PRECONDITION_INVALID' USING ERRCODE = '23514';
  END IF;
  -- 073 and in-flight 076 expose candidate values only. No approved Outcome
  -- writer or current owner read exists on the admitted baseline.
  SELECT EXISTS (
    SELECT 1 FROM public.reviews r WHERE r.family_id = kase.family_id AND r.case_id = kase.id
      AND r.outcome_candidate IS NOT NULL
  ) INTO has_review_candidate;
  IF session_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'CASE_CLOSURE_SESSION_EXPIRED' USING ERRCODE = 'C3601';
  END IF;
  IF trusted_write_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'CASE_CLOSURE_TRUSTED_WRITE_EXPIRED' USING ERRCODE = '42501';
  END IF;
  INSERT INTO app.case_caregiver_closures (
    case_id, family_id, expected_case_version, case_version, closure_reason, outcome,
    outcome_basis, decision_basis, requested_by_account_id, requested_by_person_id, actor_source,
    closed_at, previous_phase, request_hash, idempotency_slot_id, case_event_id, audit_event_id,
    transaction_id, session_expires_at, trusted_write_expires_at
  ) VALUES (
    kase.id, kase.family_id, kase.version, kase.version + 1, 'USER_WITHDREW', 'UNKNOWN',
    jsonb_build_object('state', 'NO_APPROVED_OUTCOME_SOURCE', 'reviewCandidatePresent', has_review_candidate),
    jsonb_build_object('decision', 'USER_WITHDREW', 'requestHash', slot.request_hash),
    public.app_account_id(), public.app_person_id(), 'AUTHENTICATED_CAREGIVER_DECISION',
    date_trunc('milliseconds', clock_timestamp()), kase.phase, slot.request_hash, slot.id, uuidv7(), uuidv7(),
    pg_current_xact_id(), session_expires_at, trusted_write_expires_at
  ) RETURNING * INTO fact;

  UPDATE public.cases SET status = 'CLOSED', phase = 'CLOSED', is_primary = false,
    version = fact.case_version, updated_at = fact.closed_at
  WHERE id = kase.id AND family_id = kase.family_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'CASE_CLOSURE_INCOMPLETE' USING ERRCODE = '23514'; END IF;
  INSERT INTO public.case_events (id, family_id, case_id, actor_account_id, event_type, metadata, occurred_at)
  VALUES (fact.case_event_id, fact.family_id, fact.case_id, fact.requested_by_account_id,
    'CASE_CLOSED', app.caregiver_closure_event_fields(fact), fact.closed_at);
  INSERT INTO public.business_audit_events
    (id, family_id, resource_type, resource_id, actor_account_id, event_type, metadata, occurred_at)
  VALUES (fact.audit_event_id, fact.family_id, 'CASE', fact.case_id, fact.requested_by_account_id,
    'CASE_CLOSED', app.caregiver_closure_event_fields(fact), fact.closed_at);

  RETURN app.caregiver_closure_receipt(fact);
END
$commit$;
REVOKE ALL ON FUNCTION app.commit_caregiver_case_closure(text,text,bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.commit_caregiver_case_closure(text,text,bytea) TO xiaoshuyin_app;
