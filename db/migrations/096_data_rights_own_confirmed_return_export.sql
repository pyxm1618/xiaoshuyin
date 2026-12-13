-- The original receipt survives expiry. Only the private, narrowly scoped file is swept.
CREATE TABLE public.data_request_own_return_exports (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  requester_account_id uuid NOT NULL REFERENCES public.accounts(id),
  requester_person_id uuid NOT NULL REFERENCES public.persons(id),
  family_id uuid NOT NULL REFERENCES public.families(id),
  case_id uuid NOT NULL REFERENCES public.cases(id),
  plan_version_id uuid NOT NULL REFERENCES public.plan_versions(id),
  review_id uuid NOT NULL,
  source_digest bytea NOT NULL CHECK (octet_length(source_digest) = 32),
  attachment bytea NOT NULL CHECK (octet_length(attachment) BETWEEN 1 AND 1024),
  generated_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at) AND expires_at > generated_at)
);
CREATE INDEX data_request_return_expiry ON public.data_request_own_return_exports (expires_at, id);
CREATE INDEX data_request_return_source ON public.data_request_own_return_exports
  (requester_account_id, case_id, review_id, expires_at);
ALTER TABLE public.data_request_own_return_exports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.data_request_own_return_exports FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.data_request_own_return_exports FROM PUBLIC, xiaoshuyin_app;
CREATE POLICY own_return_source ON public.data_request_own_return_exports TO xiaoshuyin_migrator
  USING (requester_account_id=public.app_account_id() AND requester_person_id=public.app_person_id())
  WITH CHECK (requester_account_id=public.app_account_id() AND requester_person_id=public.app_person_id()
    AND family_id=public.app_family_id() AND public.app_current_purpose()='FAMILY_MANAGEMENT');
CREATE POLICY own_return_expired ON public.data_request_own_return_exports FOR SELECT TO xiaoshuyin_migrator
  USING (expires_at <= clock_timestamp());
CREATE POLICY own_return_sweep ON public.data_request_own_return_exports FOR DELETE TO xiaoshuyin_migrator
  USING (expires_at <= clock_timestamp());
CREATE POLICY own_return_expiry_lock ON public.data_request_own_return_exports FOR UPDATE TO xiaoshuyin_migrator
  USING (expires_at <= clock_timestamp()) WITH CHECK (false);

DO $$
DECLARE
  original text;
  extension record;
BEGIN
  FOR extension IN SELECT * FROM (VALUES
    ('idempotency_keys', 'idempotency_keys_command_type_check',
      '(%s) OR command_type = ''DATA_REQUEST_EXPORT_CREATE_SELF'''),
    ('idempotency_keys', 'idempotency_keys_key_representation_check',
      'CASE WHEN command_type = ''DATA_REQUEST_EXPORT_CREATE_SELF''
       THEN idempotency_key IS NULL AND idempotency_key_bytes IS NOT NULL
         AND octet_length(idempotency_key_bytes) BETWEEN 16 AND 256
         AND mod(octet_length(idempotency_key_bytes), 2) = 0 ELSE (%s) END'),
    ('business_audit_events', 'business_audit_events_resource_type_check',
      '(%s) OR resource_type = ''DATA_REQUEST_EXPORT'''),
    ('business_audit_events', 'business_audit_events_event_type_check',
      '(%s) OR event_type = ''DATA_REQUEST_EXPORT_READY''')
  ) AS changes(table_name, constraint_name, expression)
  LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO STRICT original FROM pg_constraint
      WHERE conrelid = to_regclass(format('public.%I', extension.table_name))
        AND conname = extension.constraint_name;
    EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I, ADD CONSTRAINT %I CHECK (%s)',
      extension.table_name, extension.constraint_name, extension.constraint_name,
      format(extension.expression, original));
  END LOOP;
END;
$$;

ALTER TABLE public.business_audit_events ADD CONSTRAINT data_request_export_audit_pair
  CHECK ((resource_type='DATA_REQUEST_EXPORT') = (event_type='DATA_REQUEST_EXPORT_READY'));
CREATE UNIQUE INDEX data_request_export_ready_once ON public.business_audit_events(resource_id)
  WHERE event_type='DATA_REQUEST_EXPORT_READY';
CREATE POLICY own_return_private_audit ON public.business_audit_events AS RESTRICTIVE TO xiaoshuyin_app
  USING (event_type <> 'DATA_REQUEST_EXPORT_READY') WITH CHECK (event_type <> 'DATA_REQUEST_EXPORT_READY');
CREATE POLICY own_return_private_receipt ON public.idempotency_keys AS RESTRICTIVE TO xiaoshuyin_app
  USING (command_type <> 'DATA_REQUEST_EXPORT_CREATE_SELF') WITH CHECK (command_type <> 'DATA_REQUEST_EXPORT_CREATE_SELF');

CREATE FUNCTION app.locate_own_return_export(p_id uuid)
RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT e.case_id FROM public.data_request_own_return_exports e
  WHERE session_user='xiaoshuyin_app' AND public.app_current_purpose()='SELF_IDENTITY'
    AND public.app_family_id() IS NULL AND e.id=p_id AND e.expires_at>clock_timestamp()
    AND app.data_request_is_adult_self(e.requester_account_id,e.requester_person_id)
$$;

-- The service supplies precisely the already authorized 088 candidate. A raw
-- request ID or family context alone cannot select or create an attachment.
CREATE FUNCTION app.own_return_export_file(p_case uuid,p_version integer,p_source jsonb,
  p_id uuid,p_key bytea,p_hash text,p_ttl_ms integer)
RETURNS TABLE(status integer, receipt jsonb, payload bytea, original_expiry text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  actor uuid := public.app_account_id();
  person uuid := public.app_person_id();
  family uuid := public.app_family_id();
  selection jsonb;
  prior public.idempotency_keys%ROWTYPE;
  item public.data_request_own_return_exports%ROWTYPE;
  issued timestamptz;
  digest bytea;
BEGIN
  IF session_user <> 'xiaoshuyin_app' OR public.app_current_purpose() IS DISTINCT FROM 'FAMILY_MANAGEMENT'
    OR app.data_request_is_adult_self(actor,person) IS NOT TRUE THEN RETURN; END IF;
  PERFORM 1 FROM public.cases c WHERE c.id=p_case AND c.family_id=family AND c.version=p_version FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT candidate INTO selection FROM app.read_caregiver_current_confirmed_return(p_case);
  IF selection IS NULL OR selection IS DISTINCT FROM p_source THEN RETURN; END IF;
  digest := sha256(convert_to(selection::text,'UTF8'));
  IF p_id IS NULL THEN
    IF p_key IS NULL OR p_hash IS NULL OR p_ttl_ms IS NULL OR p_ttl_ms<=0 THEN RETURN; END IF;
    SELECT * INTO prior FROM public.idempotency_keys r WHERE r.actor_account_id=actor
      AND r.command_type='DATA_REQUEST_EXPORT_CREATE_SELF' AND r.idempotency_key_bytes=p_key;
    IF FOUND THEN
      IF prior.request_hash IS DISTINCT FROM p_hash THEN
        RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_MISMATCH' USING ERRCODE='P9690';
      END IF;
      p_id := (prior.response_body->>'id')::uuid;
      IF p_id IS NULL THEN RAISE EXCEPTION 'INVALID_EXPORT_RECEIPT' USING ERRCODE='23514'; END IF;
    END IF;
  ELSIF p_key IS NOT NULL OR p_hash IS NOT NULL OR p_ttl_ms IS NOT NULL THEN RETURN;
  END IF;
  SELECT e.* INTO item FROM public.data_request_own_return_exports e
    WHERE e.requester_account_id=actor AND e.requester_person_id=person AND e.family_id=family
      AND e.case_id=p_case AND e.plan_version_id=(selection->>'planVersionId')::uuid
      AND e.review_id=(selection->>'reviewId')::uuid AND e.source_digest=digest
      AND (p_id IS NULL OR e.id=p_id) AND e.expires_at>clock_timestamp()
    ORDER BY e.expires_at DESC LIMIT 1 FOR SHARE;
  IF p_id IS NOT NULL THEN
    IF NOT FOUND OR item.expires_at<=clock_timestamp() THEN RETURN; END IF;
    original_expiry:=to_char(item.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
    IF prior.id IS NULL THEN
      status:=200; payload:=item.attachment;
    ELSE
      status:=prior.response_status; receipt:=prior.response_body;
    END IF;
    RETURN NEXT; RETURN;
  END IF;
  status:=200;
  IF item.id IS NULL THEN
    issued := clock_timestamp();
    INSERT INTO public.data_request_own_return_exports
      (requester_account_id,requester_person_id,family_id,case_id,plan_version_id,
       review_id,source_digest,attachment,generated_at,expires_at)
      VALUES (actor,person,family,p_case,(selection->>'planVersionId')::uuid,(selection->>'reviewId')::uuid,
        digest,convert_to((selection-'planVersionId'-'reviewId')::text,'UTF8'),issued,
        issued + p_ttl_ms * interval '1 millisecond') RETURNING * INTO item;
    INSERT INTO public.business_audit_events(family_id,actor_account_id,event_type,resource_type,resource_id)
      VALUES(family,actor,'DATA_REQUEST_EXPORT_READY','DATA_REQUEST_EXPORT',item.id);
    status:=201;
  END IF;
  original_expiry:=to_char(item.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
  receipt:=jsonb_build_object('id',item.id,'type','EXPORT','scopeKind','OWN_CONFIRMED_RETURN',
    'status','READY','expiresAt',original_expiry);
  INSERT INTO public.idempotency_keys
    (actor_account_id,command_type,idempotency_key,idempotency_key_bytes,request_hash,response_status,response_body)
    VALUES(actor,'DATA_REQUEST_EXPORT_CREATE_SELF',NULL,p_key,p_hash,status,receipt);
  IF item.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'EXPORT_EXPIRED' USING ERRCODE='P9604'; END IF;
  RETURN NEXT;
END;
$$;

CREATE FUNCTION app.require_own_return_export_settlement()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.business_audit_events a
      WHERE a.resource_id=NEW.id AND a.event_type='DATA_REQUEST_EXPORT_READY'
        AND a.actor_account_id=NEW.requester_account_id AND a.family_id=NEW.family_id
        AND a.xmin=pg_current_xact_id()::xid)
    OR NOT EXISTS (SELECT 1 FROM public.idempotency_keys r
      WHERE r.command_type='DATA_REQUEST_EXPORT_CREATE_SELF' AND r.actor_account_id=NEW.requester_account_id
        AND r.xmin=pg_current_xact_id()::xid AND r.response_status=201
        AND r.response_body=jsonb_build_object('id',NEW.id,'type','EXPORT','scopeKind','OWN_CONFIRMED_RETURN',
          'status','READY','expiresAt',to_char(NEW.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')))
    OR NEW.expires_at<=clock_timestamp() THEN
    RAISE EXCEPTION 'EXPORT_UNSETTLED' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER own_return_export_settlement AFTER INSERT ON public.data_request_own_return_exports
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.require_own_return_export_settlement();

CREATE FUNCTION app.sweep_own_return_exports()
RETURNS integer LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  WITH expired AS (
    SELECT id FROM public.data_request_own_return_exports WHERE expires_at<=statement_timestamp()
    ORDER BY expires_at,id LIMIT 100 FOR UPDATE SKIP LOCKED
  ), swept AS (
    DELETE FROM public.data_request_own_return_exports e USING expired
    WHERE e.id=expired.id AND e.expires_at<=clock_timestamp() RETURNING e.id
  ) SELECT count(*)::integer FROM swept
$$;

REVOKE ALL ON FUNCTION app.require_own_return_export_settlement(),app.locate_own_return_export(uuid),
  app.own_return_export_file(uuid,integer,jsonb,uuid,bytea,text,integer),app.sweep_own_return_exports() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.locate_own_return_export(uuid),
  app.own_return_export_file(uuid,integer,jsonb,uuid,bytea,text,integer),app.sweep_own_return_exports() TO xiaoshuyin_app;
