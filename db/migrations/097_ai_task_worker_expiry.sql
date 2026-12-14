CREATE SCHEMA task_expiry;
REVOKE ALL ON SCHEMA task_expiry FROM PUBLIC, xiaoshuyin_app;

-- Only the migration owner's definer can access these rows. RETURNING needs the post-image.
CREATE POLICY ai_runs_expiry_read ON public.ai_runs FOR SELECT TO xiaoshuyin_migrator
  USING (session_user = 'xiaoshuyin_task_expiry' AND task_name IS NOT NULL
    AND ((status = 'PROCESSING' AND (deadline_at <= statement_timestamp()
      OR (attempt_state = 'RESERVED' AND claim_until <= statement_timestamp()))) OR (completed_at >= transaction_timestamp() AND completed_at <= clock_timestamp()
      AND claim_token IS NULL AND claim_until IS NULL AND attempt_state IS DISTINCT FROM 'RESERVED'
      AND ((status = 'FAILED' AND error_code = 'TIMEOUT' AND outcome_reason IS NULL AND deadline_at <= completed_at)
        OR (status = 'INTERRUPTED' AND outcome_reason = 'ABANDONED' AND error_code IS NULL
          AND attempt_state = 'UNKNOWN' AND completed_at < deadline_at)))));
CREATE POLICY ai_runs_expiry_update ON public.ai_runs FOR UPDATE TO xiaoshuyin_migrator
  USING (session_user = 'xiaoshuyin_task_expiry' AND task_name IS NOT NULL AND (status = 'PROCESSING' AND (deadline_at <= statement_timestamp()
      OR (attempt_state = 'RESERVED' AND claim_until <= statement_timestamp()))))
  WITH CHECK (session_user = 'xiaoshuyin_task_expiry' AND task_name IS NOT NULL AND (completed_at >= transaction_timestamp() AND completed_at <= clock_timestamp()
      AND claim_token IS NULL AND claim_until IS NULL AND attempt_state IS DISTINCT FROM 'RESERVED'
      AND ((status = 'FAILED' AND error_code = 'TIMEOUT' AND outcome_reason IS NULL AND deadline_at <= completed_at)
        OR (status = 'INTERRUPTED' AND outcome_reason = 'ABANDONED' AND error_code IS NULL
          AND attempt_state = 'UNKNOWN' AND completed_at < deadline_at))));

CREATE FUNCTION task_expiry.sweep(batch_size integer)
RETURNS TABLE (timed_out integer, abandoned integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $sweep$
DECLARE
  candidate record;
  settled record;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles r
    WHERE r.rolname = session_user AND r.rolname = 'xiaoshuyin_task_expiry'
      AND r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb
        OR r.rolreplication OR r.rolbypassrls OR r.rolinherit)
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_auth_members m WHERE m.member = r.oid)
  ) THEN RAISE EXCEPTION 'EXPIRY_ROLE_REQUIRED' USING ERRCODE = '42501'; END IF;
  IF batch_size IS NULL OR batch_size NOT BETWEEN 1 AND 32 THEN
    RAISE EXCEPTION 'INVALID_EXPIRY_BATCH' USING ERRCODE = '22023';
  END IF;
  timed_out := 0;
  abandoned := 0;
  FOR candidate IN
    SELECT id, message_id, case_id FROM public.ai_runs
    WHERE task_name IS NOT NULL AND (status = 'PROCESSING' AND (deadline_at <= statement_timestamp()
      OR (attempt_state = 'RESERVED' AND claim_until <= statement_timestamp())))
    ORDER BY least(deadline_at, CASE WHEN attempt_state = 'RESERVED' THEN claim_until END), id
    LIMIT batch_size FOR UPDATE SKIP LOCKED
  LOOP
    SELECT state, reason INTO STRICT settled FROM app.transition_ai_task_run_evidence(
      candidate.id, candidate.message_id, candidate.case_id, 'EXPIRE', NULL, NULL, NULL, NULL, NULL, NULL);
    IF settled.state = 'FAILED' AND settled.reason = 'TIMEOUT' THEN
      timed_out := timed_out + 1;
    ELSIF settled.state = 'INTERRUPTED' AND settled.reason = 'ABANDONED' THEN
      abandoned := abandoned + 1;
    ELSE
      RAISE EXCEPTION 'UNEXPECTED_EXPIRY_RESULT';
    END IF;
  END LOOP;
  RETURN NEXT;
END
$sweep$;
REVOKE ALL ON FUNCTION task_expiry.sweep(integer) FROM PUBLIC, xiaoshuyin_app;
