-- SR-02 dormant subset. Only the first reservation and its unknown expiry
-- fit 074. The same row owns the exact task binding and send/metering state.
-- No issuer exists yet. Do not admit a stage, even through a privileged insert.
ALTER TABLE public.ai_runs ADD COLUMN stage_evidence jsonb,
  ADD CONSTRAINT ai_runs_stage_shape CHECK (
    stage_evidence IS NULL OR (
      task_name IS NOT NULL AND task_binding IS NOT NULL AND max_attempts = 2
      AND claim_generation = 1 AND attempt_count = 1
      AND attempt_input_tokens = reserved_input_tokens AND attempt_output_tokens = reserved_output_tokens
      AND send_state = 'UNKNOWN' AND started_at IS NULL
      AND measured_input_tokens IS NULL AND measured_output_tokens IS NULL
      AND ((status = 'PROCESSING' AND attempt_state = 'RESERVED')
        OR (attempt_state = 'UNKNOWN' AND (
          (status = 'FAILED' AND error_code = 'TIMEOUT' AND completed_at >= deadline_at)
          OR (status = 'INTERRUPTED' AND outcome_reason = 'ABANDONED' AND completed_at < deadline_at)
        )))
      AND octet_length(stage_evidence::text) <= 1024
      AND stage_evidence = jsonb_build_object(
        'runId', id, 'caseVersion', case_version, 'generation', claim_generation,
        'task', task_name, 'role', task_role,
        'bindingSha256', encode(sha256(convert_to(task_binding::text, 'UTF8')), 'hex'),
        'attempt', attempt_count, 'reservedAtUs', extract(epoch FROM reserved_at) * 1000000,
        'inputTokens', reserved_input_tokens, 'outputTokens', reserved_output_tokens,
        'cost', reserved_estimated_cost, 'currency', cost_currency, 'unit', cost_unit
      )
    ) IS TRUE
  );

CREATE FUNCTION app.reject_ai_stage_assignment() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
  IF (TG_OP = 'INSERT' AND NEW.stage_evidence IS NOT NULL)
    OR (TG_OP = 'UPDATE' AND OLD.stage_evidence IS DISTINCT FROM NEW.stage_evidence) THEN
    RAISE EXCEPTION 'AI_STAGE_ASSIGNMENT_UNAVAILABLE' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION app.reject_ai_stage_assignment() FROM PUBLIC, xiaoshuyin_app;

CREATE TRIGGER ai_runs_no_stage_assignment BEFORE INSERT OR UPDATE ON public.ai_runs
  FOR EACH ROW
  EXECUTE FUNCTION app.reject_ai_stage_assignment();

-- Preserve 074 signatures, privileges and lifecycle logic. Filter before
-- locking. Both the wrapper and 097 delegate to the evidence function.
CREATE OR REPLACE FUNCTION app.transition_ai_task_run_evidence(
  run_id uuid, source_message_id uuid, source_case_id uuid, operation text,
  expected_generation integer, expected_token uuid, claim_ms integer,
  terminal_status text, terminal_reason text, dispatch_started_at timestamptz,
  input_tokens integer DEFAULT NULL, output_tokens integer DEFAULT NULL,
  estimated_cost numeric DEFAULT NULL, currency text DEFAULT NULL, cost_unit_name text DEFAULT NULL,
  attempt_number integer DEFAULT NULL, response_observed boolean DEFAULT NULL,
  observed_input_tokens integer DEFAULT NULL, observed_output_tokens integer DEFAULT NULL
)
RETURNS TABLE (state text, generation integer, token uuid, expires_at timestamptz, attempts smallint, completed_at timestamptz, reason text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  run public.ai_runs%ROWTYPE;
  now_at timestamptz;
BEGIN
  SELECT * INTO run FROM public.ai_runs
    WHERE id = run_id AND message_id = source_message_id AND case_id = source_case_id
      AND status = 'PROCESSING'
      AND (stage_evidence IS NULL OR (operation = 'EXPIRE' AND session_user = 'xiaoshuyin_task_expiry')) FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  now_at := clock_timestamp();
  -- JavaScript Date observations have millisecond precision. Compare to the
  -- reservation bucket, while retaining exact clocks for ownership and expiry.
  IF dispatch_started_at IS NOT NULL AND (
    NOT isfinite(dispatch_started_at)
    OR dispatch_started_at <> date_trunc('milliseconds', dispatch_started_at)
    OR dispatch_started_at < date_trunc('milliseconds', run.reserved_at)
    OR dispatch_started_at > now_at
  ) THEN RETURN; END IF;

  IF operation = 'EXPIRE' THEN
    IF run.deadline_at > now_at AND NOT (
      run.attempt_state IS NOT DISTINCT FROM 'RESERVED' AND run.claim_until <= now_at
    ) THEN RETURN; END IF;
    run.status := CASE WHEN run.deadline_at <= now_at THEN 'FAILED' ELSE 'INTERRUPTED' END;
    run.error_code := CASE WHEN run.status = 'FAILED' THEN 'TIMEOUT' END;
    run.outcome_reason := CASE WHEN run.status = 'INTERRUPTED' THEN 'ABANDONED' END;
  ELSIF run.deadline_at <= now_at THEN
    RETURN;
  ELSIF operation = 'CLAIM' THEN
    IF claim_ms IS NULL OR claim_ms NOT BETWEEN 1 AND 2147483647
       OR run.claim_until > now_at OR run.attempt_state = 'RESERVED'
       OR run.claim_generation = 2147483647 THEN RETURN; END IF;
    run.claim_generation := run.claim_generation + 1;
    run.claim_token := gen_random_uuid();
    run.claim_until := least(run.deadline_at, now_at + claim_ms * interval '1 millisecond');
  ELSE
    IF expected_generation IS DISTINCT FROM run.claim_generation OR expected_token IS NULL
       OR expected_token IS DISTINCT FROM run.claim_token OR run.claim_until <= now_at THEN RETURN; END IF;
    CASE operation
      WHEN 'CHECK_FINISH' THEN
        IF attempt_number IS DISTINCT FROM run.attempt_count
           OR run.attempt_state IS DISTINCT FROM 'RESERVED' THEN RETURN; END IF;
        RETURN QUERY SELECT run.status, run.claim_generation, run.claim_token,
          run.claim_until, run.attempt_count, run.completed_at, NULL::text;
        RETURN;
      WHEN 'RESERVE' THEN
        IF attempt_number IS DISTINCT FROM run.attempt_count + 1 OR run.attempt_count >= run.max_attempts OR
           (run.attempt_count > 0 AND run.attempt_state IS DISTINCT FROM 'NOT_SENT') THEN RETURN; END IF;
        IF input_tokens IS NULL OR input_tokens NOT BETWEEN 1 AND run.input_token_limit - run.reserved_input_tokens
           OR output_tokens IS NULL OR output_tokens NOT BETWEEN 1 AND run.output_token_limit - run.reserved_output_tokens
           OR estimated_cost IS NULL OR estimated_cost NOT BETWEEN 0 AND run.estimated_cost_limit - run.reserved_estimated_cost
           OR currency IS DISTINCT FROM run.cost_currency OR cost_unit_name IS DISTINCT FROM run.cost_unit
        THEN RETURN;
        END IF;
        run.reserved_input_tokens := run.reserved_input_tokens + input_tokens;
        run.reserved_output_tokens := run.reserved_output_tokens + output_tokens;
        run.reserved_estimated_cost := run.reserved_estimated_cost + estimated_cost;
        run.attempt_count := run.attempt_count + 1;
        run.attempt_state := 'RESERVED';
        run.attempt_input_tokens := input_tokens;
        run.attempt_output_tokens := output_tokens;
        run.send_state := 'UNKNOWN';
        run.started_at := NULL;
        run.reserved_at := now_at;
      WHEN 'NOT_SENT' THEN
        IF attempt_number IS DISTINCT FROM run.attempt_count OR run.attempt_state IS DISTINCT FROM 'RESERVED'
           OR run.send_state <> 'UNKNOWN' THEN RETURN; END IF;
        run.attempt_state := 'NOT_SENT';
        run.send_state := 'NOT_SENT';
      WHEN 'SENT' THEN
        IF attempt_number IS DISTINCT FROM run.attempt_count OR run.attempt_state IS DISTINCT FROM 'RESERVED'
           OR run.send_state <> 'UNKNOWN' OR dispatch_started_at IS NULL
           THEN RETURN; END IF;
        run.started_at := dispatch_started_at;
        run.send_state := 'CONFIRMED';
      WHEN 'FINISH' THEN
        IF attempt_number IS DISTINCT FROM run.attempt_count
           OR terminal_status NOT IN ('SUCCESS', 'FAILED', 'STALE', 'INTERRUPTED')
           OR terminal_status IS NULL THEN RETURN; END IF;
        IF dispatch_started_at IS NOT NULL THEN
          IF run.attempt_state IS DISTINCT FROM 'RESERVED'
             OR (run.started_at IS NOT NULL AND run.started_at <> dispatch_started_at)
          THEN RETURN; END IF;
          run.started_at := dispatch_started_at;
        END IF;
        IF response_observed IS TRUE THEN
          IF run.attempt_state IS DISTINCT FROM 'RESERVED' OR run.started_at IS NULL THEN RETURN; END IF;
          run.attempt_state := 'RESPONSE';
          run.send_state := 'CONFIRMED';
        END IF;
        IF observed_input_tokens IS NOT NULL OR observed_output_tokens IS NOT NULL THEN
          IF response_observed IS DISTINCT FROM true OR observed_input_tokens < 0 OR observed_output_tokens < 0 THEN RETURN; END IF;
          run.measured_input_tokens := observed_input_tokens;
          run.measured_output_tokens := observed_output_tokens;
        END IF;
        IF terminal_status = 'SUCCESS' AND run.attempt_state IS DISTINCT FROM 'RESPONSE' THEN RETURN; END IF;
        IF terminal_status IN ('SUCCESS', 'FAILED') AND (
          run.measured_input_tokens > run.attempt_input_tokens
          OR run.measured_output_tokens > run.attempt_output_tokens
        ) THEN
          terminal_status := 'FAILED';
          terminal_reason := 'BUDGET_EXHAUSTED';
        END IF;
        run.status := terminal_status;
        run.error_code := CASE WHEN terminal_status = 'FAILED' THEN terminal_reason END;
        run.outcome_reason := CASE WHEN terminal_status IN ('STALE', 'INTERRUPTED') THEN terminal_reason END;
      ELSE RETURN;
    END CASE;
  END IF;

  IF run.status <> 'PROCESSING' THEN
    run.completed_at := now_at;
    run.claim_token := NULL;
    run.claim_until := NULL;
    IF run.attempt_state = 'RESERVED' THEN run.attempt_state := 'UNKNOWN'; END IF;
  END IF;
  RETURN QUERY UPDATE public.ai_runs
    SET status = run.status, error_code = run.error_code, outcome_reason = run.outcome_reason,
      completed_at = run.completed_at, claim_generation = run.claim_generation, claim_token = run.claim_token,
      claim_until = run.claim_until, attempt_count = run.attempt_count, attempt_state = run.attempt_state,
      reserved_at = run.reserved_at, started_at = run.started_at, reserved_input_tokens = run.reserved_input_tokens,
      reserved_output_tokens = run.reserved_output_tokens, reserved_estimated_cost = run.reserved_estimated_cost,
      attempt_input_tokens = run.attempt_input_tokens, attempt_output_tokens = run.attempt_output_tokens,
      send_state = run.send_state, measured_input_tokens = run.measured_input_tokens,
      measured_output_tokens = run.measured_output_tokens
    WHERE ai_runs.id = run.id AND status = 'PROCESSING'
    RETURNING ai_runs.status, ai_runs.claim_generation, ai_runs.claim_token, ai_runs.claim_until,
      ai_runs.attempt_count, ai_runs.completed_at, coalesce(ai_runs.error_code, ai_runs.outcome_reason);
END
$function$;

CREATE OR REPLACE FUNCTION app.check_ai_task_execution(
  run_id uuid, source_message_id uuid, source_case_id uuid,
  expected_generation integer, expected_token uuid, expected_attempt integer,
  expected_name text, expected_role text, expected_case_version integer, expected_binding jsonb
)
RETURNS TABLE (binding_matches boolean, accepted_ms bigint, checked_ms bigint, remaining_ms integer)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  run public.ai_runs%ROWTYPE;
  now_at timestamptz;
BEGIN
  SELECT * INTO run FROM public.ai_runs
    WHERE id = run_id AND message_id = source_message_id AND case_id = source_case_id
      AND status = 'PROCESSING'
      AND stage_evidence IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  now_at := clock_timestamp();
  IF run.claim_generation IS DISTINCT FROM expected_generation
    OR expected_token IS NULL OR run.claim_token IS DISTINCT FROM expected_token
    OR run.claim_until <= now_at OR run.deadline_at <= now_at
    OR run.attempt_count IS DISTINCT FROM expected_attempt
    OR (expected_attempt > 0 AND run.attempt_state IS DISTINCT FROM 'RESERVED')
  THEN RETURN; END IF;
  RETURN QUERY SELECT
    run.task_name IS NOT DISTINCT FROM expected_name
      AND run.task_role IS NOT DISTINCT FROM expected_role
      AND run.case_version IS NOT DISTINCT FROM expected_case_version
      AND (run.task_binding - 'sources') IS NOT DISTINCT FROM (expected_binding - 'sources')
      AND app.ai_task_binding_valid(expected_binding) IS TRUE
      AND (run.task_binding->'sources') @> (expected_binding->'sources')
      AND (expected_binding->'sources') @> (run.task_binding->'sources'),
    floor(extract(epoch FROM run.accepted_at) * 1000)::bigint,
    floor(extract(epoch FROM now_at) * 1000)::bigint,
    floor(extract(epoch FROM least(run.claim_until, run.deadline_at) - now_at) * 1000)::integer;
END
$function$;
