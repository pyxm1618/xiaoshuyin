/**
 * drizzle-kit schema entry (V1技术设计 §7.0).
 *
 * The typed projection lives in `packages/domain/src/safety/schema.ts` so that
 * Slice 9 data access stays inside `packages/**`. This file exists only because
 * `db/drizzle.config.ts` points drizzle-kit at `./db/schema`.
 *
 * Never duplicate table definitions here: one Drizzle schema truth only.
 */

import { sql } from 'drizzle-orm';
import { check, integer, jsonb, numeric, pgTable, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export * from '../../packages/domain/src/safety/schema.js';export * from '../../packages/domain/src/compliance/schema.js';
export * from '../../packages/domain/src/scene-runtime-schema.js';
export * from '../../packages/domain/src/phone-use-contract-schema.js';

export * from '../../packages/domain/src/intervention-definition-schema.js';

export * from '../../packages/domain/src/referral-schema.js';

export * from '../../packages/domain/src/dense-retrieval-schema.js';
export * from '../../packages/domain/src/family-memory-schema.js';

export const aiRuns = pgTable('ai_runs', {
  id: uuid('id').primaryKey().default(sql`uuidv7()`),
  messageId: uuid('message_id').notNull().unique(),
  familyId: uuid('family_id').notNull(),
  caseId: uuid('case_id').notNull(),
  actorAccountId: uuid('actor_account_id').notNull(),
  actorPersonId: uuid('actor_person_id').notNull(),
  caseVersion: integer('case_version').notNull(),
  purpose: text('purpose').notNull(),
  status: text('status').notNull(),
  errorCode: text('error_code'),
  completedAt: timestamp('completed_at', { withTimezone: true }).default(sql`clock_timestamp()`),
  taskName: text('task_name'),
  taskRole: text('task_role'),
  taskBinding: jsonb('task_binding'),
  stageEvidence: jsonb('stage_evidence'),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  deadlineAt: timestamp('deadline_at', { withTimezone: true }),
  startedAt: timestamp('started_at', { withTimezone: true }),
  claimGeneration: integer('claim_generation'),
  claimToken: uuid('claim_token'),
  claimUntil: timestamp('claim_until', { withTimezone: true }),
  maxAttempts: smallint('max_attempts'),
  inputTokenLimit: integer('input_token_limit'),
  outputTokenLimit: integer('output_token_limit'),
  estimatedCostLimit: numeric('estimated_cost_limit'),
  costCurrency: text('cost_currency'),
  costUnit: text('cost_unit'),
  reservedInputTokens: integer('reserved_input_tokens'),
  reservedOutputTokens: integer('reserved_output_tokens'),
  reservedEstimatedCost: numeric('reserved_estimated_cost'),
  attemptCount: smallint('attempt_count'),
  attemptState: text('attempt_state'),
  attemptInputTokens: integer('attempt_input_tokens'),
  attemptOutputTokens: integer('attempt_output_tokens'),
  sendState: text('send_state'),
  measuredInputTokens: integer('measured_input_tokens'),
  measuredOutputTokens: integer('measured_output_tokens'),
  reservedAt: timestamp('reserved_at', { withTimezone: true }),
  outcomeReason: text('outcome_reason'),
}, (table) => [
  check('ai_runs_case_version_positive', sql`${table.caseVersion} > 0`),
  check('ai_runs_ingress_purpose', sql`${table.purpose} = 'FAMILY_MANAGEMENT'`),
  check('ai_runs_stage_shape', sql`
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
  `),
  check('ai_runs_lifecycle_shape', sql`
    (
      task_name IS NULL AND task_role IS NULL AND task_binding IS NULL
      AND accepted_at IS NULL AND deadline_at IS NULL AND started_at IS NULL
      AND claim_generation IS NULL AND claim_token IS NULL AND claim_until IS NULL
      AND max_attempts IS NULL AND attempt_count IS NULL AND attempt_state IS NULL
      AND input_token_limit IS NULL AND output_token_limit IS NULL AND estimated_cost_limit IS NULL
      AND cost_currency IS NULL AND cost_unit IS NULL AND reserved_input_tokens IS NULL
      AND reserved_output_tokens IS NULL AND reserved_estimated_cost IS NULL
      AND attempt_input_tokens IS NULL AND attempt_output_tokens IS NULL
      AND send_state IS NULL AND measured_input_tokens IS NULL AND measured_output_tokens IS NULL
      AND reserved_at IS NULL AND outcome_reason IS NULL
      AND status = 'FAILED' AND error_code = 'DIALOGUE_RUNTIME_UNAVAILABLE'
      AND completed_at IS NOT NULL
    ) IS TRUE OR (
      task_name IN ('extract_evidence', 'draft_problem_formulation', 'explain_formulation',
        'propose_plan', 'roleplay_child', 'support_execution_obstacle', 'review_execution',
        'extract_memory_candidate', 'risk_review', 'generate_response')
      AND task_role IN ('consultation_high_impact', 'consultation_normal', 'bounded_decision',
        'background_extract', 'memory_extract', 'risk_review', 'rag_query')
      AND app.ai_task_binding_valid(task_binding)
      AND isfinite(accepted_at) AND isfinite(deadline_at) AND deadline_at > accepted_at
      AND claim_generation >= 0 AND max_attempts IN (1, 2) AND attempt_count BETWEEN 0 AND max_attempts
      AND input_token_limit > 0 AND output_token_limit > 0
      AND estimated_cost_limit BETWEEN 0 AND 9007199254740991
      AND cost_currency ~ '^[A-Z]{3}$' AND cost_unit ~ '^[A-Za-z][A-Za-z0-9_-]{0,31}$'
      AND reserved_input_tokens BETWEEN 0 AND input_token_limit
      AND reserved_output_tokens BETWEEN 0 AND output_token_limit
      AND reserved_estimated_cost BETWEEN 0 AND estimated_cost_limit
      AND (claim_token IS NULL) = (claim_until IS NULL)
      AND (claim_until IS NULL OR (claim_until <= deadline_at AND claim_generation > 0))
      AND CASE WHEN attempt_count = 0 THEN
        attempt_state IS NULL AND send_state IS NULL AND reserved_at IS NULL AND started_at IS NULL
        AND attempt_input_tokens IS NULL AND attempt_output_tokens IS NULL
        AND reserved_input_tokens = 0 AND reserved_output_tokens = 0 AND reserved_estimated_cost = 0
      ELSE
        attempt_state IN ('RESERVED', 'NOT_SENT', 'RESPONSE', 'UNKNOWN')
        AND attempt_input_tokens BETWEEN 1 AND reserved_input_tokens
        AND attempt_output_tokens BETWEEN 1 AND reserved_output_tokens
        AND reserved_at >= accepted_at AND reserved_at < deadline_at
        AND send_state IN ('UNKNOWN', 'CONFIRMED', 'NOT_SENT')
        AND (attempt_state = 'NOT_SENT') = (send_state = 'NOT_SENT')
        AND (send_state <> 'CONFIRMED' OR started_at IS NOT NULL)
        AND (started_at IS NULL OR (isfinite(started_at) AND started_at = date_trunc('milliseconds', started_at)
          AND started_at >= date_trunc('milliseconds', reserved_at)
          AND (completed_at IS NULL OR started_at <= completed_at)))
        AND (attempt_state <> 'RESPONSE' OR send_state = 'CONFIRMED')
      END
      AND (
        (measured_input_tokens IS NULL AND measured_output_tokens IS NULL)
        OR (attempt_state = 'RESPONSE' AND measured_input_tokens >= 0 AND measured_output_tokens >= 0)
      )
      AND CASE status
        WHEN 'PROCESSING' THEN completed_at IS NULL AND error_code IS NULL AND outcome_reason IS NULL
          AND (attempt_state IS NULL OR attempt_state IN ('RESERVED', 'NOT_SENT'))
          AND (attempt_state IS DISTINCT FROM 'RESERVED' OR claim_token IS NOT NULL)
        WHEN 'SUCCESS' THEN error_code IS NULL AND outcome_reason IS NULL AND attempt_state = 'RESPONSE'
          AND (measured_input_tokens IS NULL OR measured_input_tokens <= attempt_input_tokens)
          AND (measured_output_tokens IS NULL OR measured_output_tokens <= attempt_output_tokens)
        WHEN 'FAILED' THEN error_code IN ('TIMEOUT', 'BUDGET_EXHAUSTED', 'INVALID_CANDIDATE', 'EXECUTION_FAILED')
          AND outcome_reason IS NULL
        WHEN 'STALE' THEN error_code IS NULL AND outcome_reason = 'BINDING_STALE'
        WHEN 'INTERRUPTED' THEN error_code IS NULL AND outcome_reason IN ('CANCELLED', 'SAFETY_PREEMPTED', 'ABANDONED')
        ELSE false
      END
      AND (status = 'PROCESSING' OR (
        isfinite(completed_at) AND completed_at >= accepted_at AND claim_token IS NULL
        AND attempt_state IS DISTINCT FROM 'RESERVED'
      ))
    ) IS TRUE
  `),
]).enableRLS();

export { dataRequests, dataRequestOwnReturnExports } from '../../packages/domain/src/data-request-schema.js';
