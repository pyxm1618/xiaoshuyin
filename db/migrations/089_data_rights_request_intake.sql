CREATE TABLE public.data_requests (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  requester_account_id uuid NOT NULL,
  requester_person_id uuid NOT NULL,
  family_id uuid NOT NULL,
  case_id uuid NOT NULL,
  message_id uuid NOT NULL,
  request_type text NOT NULL DEFAULT 'DELETE' CHECK (request_type = 'DELETE'),
  scope_kind text NOT NULL DEFAULT 'OWN_DIALOGUE_MESSAGE' CHECK (scope_kind = 'OWN_DIALOGUE_MESSAGE'),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status = 'PENDING'),
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE UNIQUE INDEX data_requests_pending_scope
  ON public.data_requests (requester_account_id, requester_person_id, request_type,
    scope_kind, family_id, case_id, message_id)
  WHERE status = 'PENDING';
CREATE INDEX data_requests_receipt_order
  ON public.data_requests (requester_account_id, requester_person_id, submitted_at DESC, id DESC);

ALTER TABLE public.data_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.data_requests FORCE ROW LEVEL SECURITY;
GRANT SELECT ON public.data_requests TO xiaoshuyin_app;
GRANT INSERT (requester_account_id, requester_person_id, family_id, case_id, message_id)
  ON public.data_requests TO xiaoshuyin_app;

CREATE FUNCTION app.data_request_is_adult_self(p_account uuid, p_person uuid)
RETURNS boolean LANGUAGE sql SECURITY INVOKER
SET search_path = pg_catalog, public, app AS $$
  SELECT p_account = public.app_account_id()
     AND p_person = public.app_person_id()
     AND EXISTS (
       SELECT 1 FROM public.persons person
       JOIN public.person_compliance_profiles profile ON profile.person_id = person.id
       WHERE person.id = p_person AND person.account_id = p_account
         AND profile.age_band = 'ADULT' AND NOT profile.minor_mode
         AND profile.effective_at <= clock_timestamp()
         AND profile.verified_source IN (
           'SELF_STATEMENT', 'OTHER_MEMBER_RELAY', 'GUARDIAN_RELAY', 'GUARDIAN_OBSERVATION'
         )
     );
$$;

CREATE FUNCTION app.data_request_submit_scope(p_family uuid, p_case uuid, p_message uuid)
RETURNS boolean LANGUAGE sql SECURITY INVOKER
SET search_path = pg_catalog, public, app AS $$
  SELECT public.app_current_purpose() = 'DATA_RIGHTS_SELF_SUBMIT'
     AND p_family = public.app_family_id()
     AND p_case = nullif(current_setting('app.data_request_case_id', true), '')::uuid
     AND p_message = nullif(current_setting('app.data_request_message_id', true), '')::uuid
     AND EXISTS (
       SELECT 1 FROM public.family_members member
       JOIN public.families family ON family.id = member.family_id AND family.created_by_person_id = member.person_id
       JOIN public.cases kase ON kase.family_id = member.family_id
       JOIN public.dialogue_messages source ON source.case_id = kase.id AND source.family_id = kase.family_id
       WHERE member.family_id = p_family AND member.person_id = public.app_person_id()
         AND kase.id = p_case AND source.id = p_message
         AND source.actor_account_id = public.app_account_id()
         AND source.source_person_id = public.app_person_id()
     );
$$;

CREATE FUNCTION app.set_data_request_submit_context(p_family uuid, p_person uuid, p_case uuid, p_message uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, app AS $$
BEGIN
  IF NOT coalesce(app.data_request_is_adult_self(public.app_account_id(), p_person), false) THEN
    RAISE EXCEPTION 'DATA_REQUEST_SELF_REQUIRED' USING ERRCODE = '42501';
  END IF;
  PERFORM app.set_family_context(p_family, p_person, 'DATA_RIGHTS_SELF_SUBMIT');
  PERFORM set_config('app.data_request_case_id', p_case::text, true);
  PERFORM set_config('app.data_request_message_id', p_message::text, true);
  IF NOT coalesce(app.data_request_submit_scope(p_family, p_case, p_message), false) THEN
    RAISE EXCEPTION 'DATA_REQUEST_SCOPE_REQUIRED' USING ERRCODE = '42501';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION app.data_request_is_adult_self(uuid, uuid),
  app.data_request_submit_scope(uuid, uuid, uuid),
  app.set_data_request_submit_context(uuid, uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.data_request_is_adult_self(uuid, uuid),
  app.data_request_submit_scope(uuid, uuid, uuid),
  app.set_data_request_submit_context(uuid, uuid, uuid, uuid) TO xiaoshuyin_app;

CREATE POLICY data_requests_self_read ON public.data_requests FOR SELECT TO xiaoshuyin_app
  USING (app.data_request_is_adult_self(requester_account_id, requester_person_id) AND (
    (public.app_current_purpose() = 'DATA_RIGHTS_SELF_READ' AND public.app_family_id() IS NULL)
    OR app.data_request_submit_scope(family_id, case_id, message_id)
  ));

CREATE POLICY data_requests_self_insert ON public.data_requests FOR INSERT TO xiaoshuyin_app
  WITH CHECK (app.data_request_is_adult_self(requester_account_id, requester_person_id)
    AND app.data_request_submit_scope(family_id, case_id, message_id));

DO $$
DECLARE
  original text;
  extension record;
BEGIN
  FOR extension IN SELECT * FROM (VALUES
    ('idempotency_keys', 'idempotency_keys_command_type_check',
      '(%s) OR command_type = ''DATA_REQUEST_CREATE_SELF'''),
    ('idempotency_keys', 'idempotency_keys_key_representation_check',
      'CASE WHEN command_type = ''DATA_REQUEST_CREATE_SELF''
       THEN idempotency_key IS NULL AND idempotency_key_bytes IS NOT NULL
         AND octet_length(idempotency_key_bytes) BETWEEN 16 AND 256
         AND mod(octet_length(idempotency_key_bytes), 2) = 0 ELSE (%s) END'),
    ('business_audit_events', 'business_audit_events_resource_type_check',
      '(%s) OR resource_type = ''DATA_REQUEST'''),
    ('business_audit_events', 'business_audit_events_event_type_check',
      '(%s) OR event_type = ''DATA_REQUEST_SUBMITTED''')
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

ALTER TABLE public.business_audit_events ADD CONSTRAINT data_request_audit_pair
  CHECK ((resource_type = 'DATA_REQUEST') = (event_type = 'DATA_REQUEST_SUBMITTED'));
CREATE UNIQUE INDEX business_audit_data_request_submission
  ON public.business_audit_events (resource_id) WHERE event_type = 'DATA_REQUEST_SUBMITTED';

CREATE POLICY data_request_audit_hidden ON public.business_audit_events AS RESTRICTIVE
  FOR SELECT TO xiaoshuyin_app USING (event_type <> 'DATA_REQUEST_SUBMITTED');
CREATE POLICY data_request_audit_insert ON public.business_audit_events AS RESTRICTIVE
  FOR INSERT TO xiaoshuyin_app WITH CHECK (
    event_type <> 'DATA_REQUEST_SUBMITTED' OR (
      public.app_current_purpose() = 'DATA_RIGHTS_SELF_SUBMIT'
      AND actor_account_id = public.app_account_id()
      AND metadata = '{}'::jsonb
      AND EXISTS (
        SELECT 1 FROM public.data_requests request
        WHERE request.id = business_audit_events.resource_id AND request.family_id = business_audit_events.family_id
          AND request.requester_account_id = business_audit_events.actor_account_id
          AND request.xmin = pg_current_xact_id()::xid
      )
    )
  );

CREATE POLICY data_request_idempotency_scope ON public.idempotency_keys AS RESTRICTIVE
  TO xiaoshuyin_app
  USING (command_type <> 'DATA_REQUEST_CREATE_SELF' OR (
    app.data_request_is_adult_self(actor_account_id, public.app_person_id())
    AND app.data_request_submit_scope(public.app_family_id(),
      nullif(current_setting('app.data_request_case_id', true), '')::uuid,
      nullif(current_setting('app.data_request_message_id', true), '')::uuid)
  ))
  WITH CHECK (command_type <> 'DATA_REQUEST_CREATE_SELF' OR (
    app.data_request_is_adult_self(actor_account_id, public.app_person_id())
    AND app.data_request_submit_scope(public.app_family_id(),
      nullif(current_setting('app.data_request_case_id', true), '')::uuid,
      nullif(current_setting('app.data_request_message_id', true), '')::uuid)
  ));

CREATE FUNCTION app.enforce_data_request_receipt()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, app AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_user = 'xiaoshuyin_app' AND OLD.command_type = 'DATA_REQUEST_CREATE_SELF' THEN
      RAISE EXCEPTION 'DATA_REQUEST_RECEIPT_IMMUTABLE' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.command_type = 'DATA_REQUEST_CREATE_SELF' THEN
    IF OLD.response_status <> 0 OR OLD.command_type IS DISTINCT FROM NEW.command_type
        OR OLD.actor_account_id IS DISTINCT FROM NEW.actor_account_id
        OR OLD.request_hash IS DISTINCT FROM NEW.request_hash
        OR OLD.idempotency_key_bytes IS DISTINCT FROM NEW.idempotency_key_bytes
        OR OLD.xmin <> pg_current_xact_id()::xid THEN
      RAISE EXCEPTION 'DATA_REQUEST_RECEIPT_IMMUTABLE' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW.command_type = 'DATA_REQUEST_CREATE_SELF' THEN
    IF TG_OP = 'INSERT' AND NEW.response_status = 0 AND NEW.response_body = '{}'::jsonb THEN
      RETURN NEW;
    END IF;
    IF TG_OP <> 'UPDATE' OR OLD.command_type IS DISTINCT FROM NEW.command_type OR NOT EXISTS (
      SELECT 1 FROM public.data_requests request
      WHERE request.requester_account_id = NEW.actor_account_id
        AND request.id::text = NEW.response_body ->> 'id'
        AND (NEW.response_status = 201) = (request.xmin = pg_current_xact_id()::xid)
        AND NEW.response_status IN (200, 201)
        AND NEW.response_body - 'submittedAt' = jsonb_build_object(
          'id', request.id, 'type', request.request_type, 'scopeKind', request.scope_kind,
          'statusAtSubmission', 'PENDING'
        )
        AND (NEW.response_body ->> 'submittedAt')::timestamptz = request.submitted_at
    ) THEN
      RAISE EXCEPTION 'DATA_REQUEST_SETTLEMENT_INVALID' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION app.enforce_data_request_receipt() FROM PUBLIC;

CREATE TRIGGER data_request_receipt_settlement
  BEFORE INSERT OR UPDATE OR DELETE ON public.idempotency_keys
  FOR EACH ROW EXECUTE FUNCTION app.enforce_data_request_receipt();

CREATE FUNCTION app.require_data_request_receipt_at_commit()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, app AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.idempotency_keys receipt
    WHERE receipt.id = NEW.id AND receipt.command_type = 'DATA_REQUEST_CREATE_SELF'
      AND receipt.response_status IN (200, 201)
  ) THEN
    RAISE EXCEPTION 'DATA_REQUEST_RECEIPT_UNSETTLED' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION app.require_data_request_receipt_at_commit() FROM PUBLIC;

CREATE CONSTRAINT TRIGGER data_request_receipt_must_settle
  AFTER INSERT ON public.idempotency_keys DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.command_type = 'DATA_REQUEST_CREATE_SELF')
  EXECUTE FUNCTION app.require_data_request_receipt_at_commit();


-- At commit, a new request must have the audit and the first settled receipt
-- from this transaction. The executor reads only the paired audit/receipt;
-- ordinary Family transactions cannot see data-rights audit events.
CREATE FUNCTION app.require_data_request_intake_at_commit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.business_audit_events audit
    WHERE audit.event_type = 'DATA_REQUEST_SUBMITTED' AND audit.resource_type = 'DATA_REQUEST'
      AND audit.resource_id = NEW.id AND audit.family_id = NEW.family_id
      AND audit.actor_account_id = NEW.requester_account_id AND audit.xmin = pg_current_xact_id()::xid
  ) OR NOT EXISTS (
    SELECT 1 FROM public.idempotency_keys receipt
    WHERE receipt.actor_account_id = NEW.requester_account_id AND receipt.command_type = 'DATA_REQUEST_CREATE_SELF'
      AND receipt.response_status = 201 AND receipt.response_body ->> 'id' = NEW.id::text
      AND receipt.xmin = pg_current_xact_id()::xid
  ) THEN
    RAISE EXCEPTION 'DATA_REQUEST_INTAKE_UNSETTLED' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION app.require_data_request_intake_at_commit() FROM PUBLIC;

CREATE CONSTRAINT TRIGGER data_request_intake_must_settle
  AFTER INSERT ON public.data_requests DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.require_data_request_intake_at_commit();
