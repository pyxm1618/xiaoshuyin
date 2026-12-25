-- Persist only the original subject of a genuine first issuance, not the
-- attachment, source identifiers, or a second receipt timestamp. No backfill.
CREATE TABLE public.own_return_receipt_subjects (
  event_id uuid PRIMARY KEY REFERENCES public.business_audit_events(id) ON DELETE CASCADE,
  original_person_id uuid NOT NULL REFERENCES public.persons(id)
);
ALTER TABLE public.own_return_receipt_subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.own_return_receipt_subjects FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.own_return_receipt_subjects FROM PUBLIC, xiaoshuyin_app;
CREATE POLICY own_return_receipt_bind ON public.own_return_receipt_subjects FOR INSERT TO xiaoshuyin_migrator
  WITH CHECK (session_user='xiaoshuyin_app' AND public.app_current_purpose()='FAMILY_MANAGEMENT'
    AND app.data_request_is_adult_self(public.app_account_id(), original_person_id));
CREATE POLICY own_return_receipt_subject_read ON public.own_return_receipt_subjects FOR SELECT TO xiaoshuyin_migrator
  USING (session_user='xiaoshuyin_app' AND public.app_current_purpose()='DATA_RIGHTS_SELF_READ'
    AND public.app_family_id() IS NULL AND app.data_request_is_adult_self(public.app_account_id(), original_person_id));

CREATE FUNCTION app.bind_own_return_receipt_subject()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE original_subject uuid;
BEGIN
  -- 096 inserts the original private attachment, unique READY audit, and 201
  -- idempotency record in one transaction. Its deferred settlement guard stays.
  SELECT e.requester_person_id INTO STRICT original_subject FROM public.data_request_own_return_exports e
  WHERE session_user='xiaoshuyin_app' AND public.app_current_purpose()='FAMILY_MANAGEMENT'
    AND NEW.actor_account_id=public.app_account_id() AND NEW.family_id=public.app_family_id()
    AND e.id=NEW.resource_id AND e.family_id=NEW.family_id AND e.requester_account_id=NEW.actor_account_id
    AND e.requester_person_id=public.app_person_id() AND e.xmin=pg_current_xact_id()::xid;
  INSERT INTO public.own_return_receipt_subjects(event_id,original_person_id) VALUES(NEW.id,original_subject);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION app.bind_own_return_receipt_subject() FROM PUBLIC;
CREATE TRIGGER bind_original_own_return_subject AFTER INSERT ON public.business_audit_events
FOR EACH ROW WHEN (NEW.event_type='DATA_REQUEST_EXPORT_READY' AND NEW.resource_type='DATA_REQUEST_EXPORT')
EXECUTE FUNCTION app.bind_own_return_receipt_subject();

-- CREATE POLICY does not grant table access to the application; the old
-- restrictive deny policy remains. Only the exact receipt can cross FORCE RLS.
CREATE POLICY own_return_receipt_audit_read ON public.business_audit_events FOR SELECT TO xiaoshuyin_migrator
  USING (session_user='xiaoshuyin_app' AND public.app_current_purpose()='DATA_RIGHTS_SELF_READ'
    AND public.app_family_id() IS NULL AND actor_account_id=public.app_account_id()
    AND event_type='DATA_REQUEST_EXPORT_READY' AND resource_type='DATA_REQUEST_EXPORT'
    AND app.data_request_is_adult_self(actor_account_id,public.app_person_id())
    AND (EXISTS (SELECT FROM public.own_return_receipt_subjects s
           WHERE s.event_id=business_audit_events.id AND s.original_person_id=public.app_person_id())
      OR EXISTS (SELECT FROM public.data_request_own_return_exports e
           WHERE e.id=business_audit_events.resource_id AND e.family_id=business_audit_events.family_id
             AND e.requester_account_id=business_audit_events.actor_account_id AND e.requester_person_id=public.app_person_id())));
CREATE INDEX own_return_receipt_paging ON public.business_audit_events
  (actor_account_id,family_id,occurred_at DESC,resource_id DESC) WHERE event_type='DATA_REQUEST_EXPORT_READY';

CREATE FUNCTION app.read_own_return_receipts(p_family_id uuid,p_id uuid,p_before timestamptz,p_before_id uuid,p_limit integer)
RETURNS TABLE(id uuid,submitted_at text) LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  -- Same deterministic current-family rule as resolveCurrentFamily: unique
  -- membership, or unique owned family among multiple memberships. Never
  -- select an arbitrary membership, nor substitute family ownership for the
  -- stored original subject.
  WITH memberships AS MATERIALIZED (
    SELECT f.id,f.created_by_person_id=public.app_person_id() AS owned
    FROM public.family_members m JOIN public.families f ON f.id=m.family_id
    WHERE m.person_id=public.app_person_id()
  ), resolved AS (
    SELECT CASE WHEN count(*)=1 THEN (array_agg(id))[1]
      WHEN count(*) FILTER (WHERE owned)=1 THEN (array_agg(id) FILTER (WHERE owned))[1] END AS family_id FROM memberships
  )
  SELECT a.resource_id,to_char(a.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  FROM public.business_audit_events a JOIN resolved r ON r.family_id=a.family_id
  WHERE session_user='xiaoshuyin_app' AND public.app_current_purpose()='DATA_RIGHTS_SELF_READ'
    AND public.app_family_id() IS NULL AND a.actor_account_id=public.app_account_id()
    AND app.data_request_is_adult_self(a.actor_account_id,public.app_person_id())
    AND a.event_type='DATA_REQUEST_EXPORT_READY' AND a.resource_type='DATA_REQUEST_EXPORT'
    AND ((p_id IS NOT NULL AND a.resource_id=p_id AND p_before IS NULL AND p_before_id IS NULL AND p_limit=1)
      OR (p_id IS NULL AND ((p_before IS NULL AND p_before_id IS NULL)
        OR (p_before IS NOT NULL AND p_before_id IS NOT NULL AND (a.occurred_at,a.resource_id)<(p_before,p_before_id)))))
    AND EXISTS (SELECT FROM public.accounts ac WHERE ac.id=a.actor_account_id AND ac.status='ACTIVE')
    AND a.family_id=p_family_id AND p_limit BETWEEN 1 AND 51
  ORDER BY a.occurred_at DESC,a.resource_id DESC LIMIT LEAST(GREATEST(coalesce(p_limit,0),0),51)
$$;
REVOKE ALL ON FUNCTION app.read_own_return_receipts(uuid,uuid,timestamptz,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_own_return_receipts(uuid,uuid,timestamptz,uuid,integer) TO xiaoshuyin_app;
