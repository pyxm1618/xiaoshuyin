-- Only the authorized node command can append private feedback. An open
-- revision never changes the identity of an existing ACTIVE agreement.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM public.schema_migrations WHERE filename='097_ai_task_worker_expiry.sql') THEN
    RAISE EXCEPTION 'A4011_FEEDBACK_PREDECESSOR_REQUIRED';
  END IF;
END $$;

CREATE TABLE app.a4011_own_execution_feedback (
 id uuid PRIMARY KEY DEFAULT uuidv7(),
 family_id uuid NOT NULL, case_id uuid NOT NULL,
 account_id uuid NOT NULL REFERENCES public.accounts(id),
 author_id uuid NOT NULL REFERENCES public.persons(id),
 contract_id uuid NOT NULL, version integer NOT NULL CHECK(version>0),
 key_bytes bytea NOT NULL CHECK(octet_length(key_bytes) BETWEEN 8 AND 512),
 note text NOT NULL CHECK(note=btrim(note) AND app.family_alliance_assertion_utf16_length(note) BETWEEN 1 AND 4000),
 session_expires_at timestamptz NOT NULL,
 policy_expires_at timestamptz,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(contract_id,case_id,family_id) REFERENCES public.digital_use_contract_versions(id,case_id,family_id),
 FOREIGN KEY(case_id,version) REFERENCES public.digital_use_contract_versions(case_id,version),
 UNIQUE(account_id,key_bytes)
);
CREATE INDEX a4011_feedback_author_version ON app.a4011_own_execution_feedback(account_id,author_id,contract_id,version,recorded_at,id);
ALTER TABLE app.a4011_own_execution_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.a4011_own_execution_feedback FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app.a4011_own_execution_feedback FROM PUBLIC,xiaoshuyin_app;
CREATE POLICY a4011_private_scope ON app.a4011_own_execution_feedback TO xiaoshuyin_migrator
 USING (account_id=public.app_account_id() AND author_id=public.app_person_id()
    AND family_id=public.app_family_id() AND public.app_current_purpose()='FAMILY_MANAGEMENT');

-- Use the provisioned caregiver root with a separate signing domain. Bind
-- every decision to its transaction so changing GUCs cannot grant access.
CREATE FUNCTION app.a4011_access_own_feedback(
  p_key_id text, p_intent text, p_mac bytea, p_key bytea, p_note text
) RETURNS TABLE(entry_id uuid, body text, created_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $access$
DECLARE
  protocol constant text := 'xiaoshuyin.012.a4011-feedback.v1';
  root_key bytea; signing_key bytea; expected bytea; crypto_schema name;
  difference integer := 0; intent jsonb;
  a uuid := public.app_account_id(); m uuid := public.app_person_id(); fam uuid := public.app_family_id();
  case_ref uuid; contract_ref uuid; contract_version integer; expires timestamptz; policy_expires timestamptz;
  prior app.a4011_own_execution_feedback%ROWTYPE;
BEGIN
  IF session_user <> 'xiaoshuyin_app' OR public.app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT'
    OR octet_length(p_mac) IS DISTINCT FROM 32 OR octet_length(p_intent)>4096
    OR (p_intent IS JSON OBJECT WITH UNIQUE KEYS) IS NOT TRUE THEN
    RAISE EXCEPTION 'A4011_AUTHORITY_REQUIRED' USING ERRCODE='42501';
  END IF;
  SELECT secret INTO root_key FROM app.caregiver_draft_commit_keys WHERE key_id=p_key_id FOR SHARE;
  SELECT n.nspname INTO crypto_schema FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
    WHERE e.extname='pgcrypto' AND NOT has_schema_privilege(session_user,n.oid,'CREATE');
  IF root_key IS NULL OR crypto_schema IS NULL THEN
    RAISE EXCEPTION 'A4011_AUTHORITY_REQUIRED' USING ERRCODE='42501';
  END IF;
  EXECUTE format('SELECT %I.hmac($1,$2,$3)',crypto_schema) INTO signing_key
    USING convert_to(protocol||':signing-key','UTF8'),root_key,'sha256'::text;
  EXECUTE format('SELECT %I.hmac($1,$2,$3)',crypto_schema) INTO expected
    USING convert_to(protocol||':'||p_key_id||':'||p_intent,'UTF8'),signing_key,'sha256'::text;
  FOR i IN 0..31 LOOP difference:=difference | (get_byte(expected,i) # get_byte(p_mac,i)); END LOOP;
  intent:=p_intent::jsonb;
  IF difference <> 0 OR intent->>'tx' IS DISTINCT FROM pg_current_xact_id()::text
    OR intent->>'account' IS DISTINCT FROM a::text OR intent->>'person' IS DISTINCT FROM m::text
    OR intent->>'family' IS DISTINCT FROM fam::text
    OR intent->>'key' IS DISTINCT FROM encode(p_key,'hex')
    OR intent->>'noteHash' IS DISTINCT FROM encode(sha256(convert_to(p_note,'UTF8')),'hex')
    OR (p_note IS NULL) <> (p_key IS NULL)
    OR (intent->>'action' IN ('WRITE','REPLAY')) IS DISTINCT FROM (p_key IS NOT NULL) THEN
    RAISE EXCEPTION 'A4011_AUTHORITY_REQUIRED' USING ERRCODE='42501';
  END IF;
  case_ref:=(intent->>'caseId')::uuid;
  contract_ref:=(intent->>'contractId')::uuid;
  contract_version:=(intent->>'version')::integer;
  expires:=to_timestamp((intent->>'exp')::double precision);
  IF NOT (intent ? 'policyExpires') THEN
    RAISE EXCEPTION 'A4011_AUTHORITY_REQUIRED' USING ERRCODE='42501';
  END IF;
  policy_expires:=(intent->>'policyExpires')::timestamptz;
  PERFORM FROM public.families f JOIN public.persons p ON p.id=f.created_by_person_id
    JOIN public.family_members fm ON fm.family_id=f.id AND fm.person_id=p.id
    JOIN public.accounts acc ON acc.id=p.account_id AND acc.status='ACTIVE'
      AND acc.session_epoch=(intent->>'epoch')::integer
    WHERE f.id=fam AND p.id=m AND p.account_id=a FOR SHARE OF f,p,fm,acc;
  IF NOT FOUND THEN RAISE EXCEPTION 'A4011_SESSION_INVALID' USING ERRCODE='P4F01'; END IF;
  PERFORM FROM public.cases c WHERE c.family_id=fam AND c.id=case_ref
    AND c.version=(intent->>'caseVersion')::integer AND c.status='OPEN' AND c.is_primary FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'A4011_CASE_STALE' USING ERRCODE='P4F02'; END IF;
  PERFORM FROM public.digital_use_contract_versions v JOIN public.case_participants cp ON cp.id=v.child_participation_id
    AND cp.family_id=fam AND cp.case_id=case_ref AND cp.person_id=v.child_party_person_id AND cp.state='ACTIVE'
    WHERE v.id=contract_ref AND v.version=contract_version AND v.case_id=case_ref AND v.family_id=fam
      AND v.review_state='CURRENT' AND v.status='ACTIVE'
      AND v.adult_party_person_id=m AND v.parent_confirmation->>'accountId'=a::text
      AND v.parent_confirmation->>'personId'=m::text AND v.child_confirmation->>'personId'=v.child_party_person_id::text
      AND v.child_confirmation->>'participationId'=cp.id::text AND v.activated_at IS NOT NULL FOR SHARE OF v,cp;
  IF NOT FOUND THEN RAISE EXCEPTION 'A4011_CONTRACT_STALE' USING ERRCODE='P4F02'; END IF;
  IF intent->>'action'='READ' THEN
    RETURN QUERY SELECT e.id,e.note,e.recorded_at FROM app.a4011_own_execution_feedback e
      WHERE e.account_id=a AND e.author_id=m AND e.family_id=fam AND e.case_id=case_ref
        AND e.contract_id=contract_ref AND e.version=contract_version ORDER BY e.recorded_at,e.id;
  ELSIF intent->>'action'='REPLAY' THEN
    SELECT * INTO prior FROM app.a4011_own_execution_feedback e WHERE e.account_id=a AND e.key_bytes=p_key;
    IF NOT FOUND OR (prior.case_id,prior.contract_id,prior.version,prior.note)
      IS DISTINCT FROM (case_ref,contract_ref,contract_version,p_note) THEN
      RAISE EXCEPTION 'A4011_REPLAY_CONFLICT' USING ERRCODE='P4F03';
    END IF;
  ELSIF intent->>'action'='WRITE' THEN
    INSERT INTO app.a4011_own_execution_feedback(family_id,case_id,account_id,author_id,contract_id,version,key_bytes,note,session_expires_at,policy_expires_at)
      VALUES(fam,case_ref,a,m,contract_ref,contract_version,p_key,p_note,expires,policy_expires);
  ELSE
    RAISE EXCEPTION 'A4011_AUTHORITY_REQUIRED' USING ERRCODE='42501';
  END IF;
  IF expires IS NULL OR expires<=clock_timestamp() THEN
    RAISE EXCEPTION 'A4011_SESSION_INVALID' USING ERRCODE='P4F01';
  END IF;
  IF policy_expires<=clock_timestamp() THEN
    RAISE EXCEPTION 'A4011_POLICY_EXPIRED' USING ERRCODE='P4F04';
  END IF;
END $access$;
REVOKE ALL ON FUNCTION app.a4011_access_own_feedback(text,text,bytea,bytea,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.a4011_access_own_feedback(text,text,bytea,bytea,text) TO xiaoshuyin_app;

CREATE FUNCTION app.a4011_feedback_settlement() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $settle$
BEGIN
  IF NEW.session_expires_at<=clock_timestamp() THEN
    RAISE EXCEPTION 'A4011_SESSION_INVALID' USING ERRCODE='P4F01';
  END IF;
  IF NEW.policy_expires_at<=clock_timestamp() THEN
    RAISE EXCEPTION 'A4011_POLICY_EXPIRED' USING ERRCODE='P4F04';
  END IF;
  IF NOT EXISTS (SELECT FROM public.idempotency_keys k WHERE k.actor_account_id=NEW.account_id
    AND k.command_type='DIGITAL_USE_NODE_RESPONSE' AND convert_to(k.idempotency_key,'UTF8')=NEW.key_bytes
    AND k.response_status=200 AND k.xmin=pg_current_xact_id()::xid) THEN
    RAISE EXCEPTION 'A4011_RECEIPT_REQUIRED' USING ERRCODE='P4F03';
  END IF;
  RETURN NULL;
END $settle$;
REVOKE ALL ON FUNCTION app.a4011_feedback_settlement() FROM PUBLIC,xiaoshuyin_app;
CREATE CONSTRAINT TRIGGER a4011_settle AFTER INSERT ON app.a4011_own_execution_feedback
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.a4011_feedback_settlement();
