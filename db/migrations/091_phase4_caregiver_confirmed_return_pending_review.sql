-- T007/RE4: the current return entry needs the same reservation fact as OPEN,
-- including pre-snapshot rows. Keep the existing exact snapshot reader intact.
CREATE FUNCTION app.read_caregiver_case_review_reservation(p_key_id text,p_payload text,p_mac bytea)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $function$
DECLARE
  envelope jsonb;
  family uuid := public.app_family_id();
  person uuid := public.app_person_id();
  scoped_case_id uuid;
  case_version integer;
  reservation text;
BEGIN
  envelope := app.verify_caregiver_case_review_envelope(p_key_id,p_payload,p_mac,'CASE_READ');
  scoped_case_id := (envelope->>'caseId')::uuid;

  PERFORM 1 FROM public.person_compliance_profiles cp
    WHERE cp.person_id=person AND cp.age_band='ADULT' AND NOT cp.minor_mode
      AND nullif(btrim(cp.verified_source::text),'') IS NOT NULL AND cp.effective_at<=clock_timestamp()
    FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;

  PERFORM 1 FROM public.plan_versions p
    WHERE p.id=(envelope->>'planVersionId')::uuid AND p.case_id=scoped_case_id
      AND p.family_id=family AND p.owner_person_id=person AND p.plan_format='ACTION_PLAN'
    FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;

  -- The envelope verifier holds the Case lock through both reads.
  SELECT c.version INTO case_version FROM public.cases c WHERE c.id=scoped_case_id AND c.family_id=family;
  IF NOT FOUND THEN RAISE EXCEPTION 'REVIEW_SCOPE_UNAVAILABLE' USING ERRCODE='P4R04'; END IF;
  IF case_version<>(envelope->>'expectedCaseVersion')::integer THEN
    RAISE EXCEPTION 'STALE_CASE_VERSION' USING ERRCODE='P4R07';
  END IF;

  SELECT CASE WHEN r.case_overall_open_snapshot IS NULL THEN 'LEGACY_RESERVATION' ELSE 'PENDING_SNAPSHOT' END
    INTO reservation FROM public.reviews r
    WHERE r.case_id=scoped_case_id AND r.family_id=family AND r.review_scope='CASE_OVERALL' AND r.completed_at IS NULL;
  IF NOT FOUND THEN reservation := 'NONE'; END IF;
  IF (envelope->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN
    RAISE EXCEPTION 'REVIEW_SESSION_EXPIRED' USING ERRCODE='P4R01';
  END IF;
  IF (envelope->>'expiresAt')::timestamptz<=clock_timestamp() THEN
    RAISE EXCEPTION 'REVIEW_ENVELOPE_EXPIRED' USING ERRCODE='P4R02';
  END IF;
  RETURN reservation;
END $function$;
REVOKE ALL ON FUNCTION app.read_caregiver_case_review_reservation(text,text,bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_caregiver_case_review_reservation(text,text,bytea) TO xiaoshuyin_app;
