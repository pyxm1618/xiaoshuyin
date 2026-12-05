/**
 * A2 bounded SDK execution mechanics.
 *
 * This is an internal, low-level module. It is NOT a production entry point and
 * exposes no generic `execute(model, prompt)` factory: the caller must supply a
 * resolved 028 route, an explicit model handle and a prepared prompt. Production
 * composition belongs to a concrete authorized Application Service (B gate).
 *
 * It performs exactly one closed structured candidate execution:
 *   claim → route/model consistency → fresh authority gate → budget assessment →
 *   attempt reservation → ONE physical AI SDK dispatch per attempt (maxRetries 0,
 *   no tools, no fallback, no streaming) → strict candidate validation →
 *   fresh authoritative post-return comparison → terminal CAS.
 *
 * The AI SDK version (ai@7.1.1) is pinned by .specify/dependency-admission-registry.json.
 * Physical dispatch is counted at the real SDK provider-call boundary via
 * `onLanguageModelCallStart`; send outcomes are never inferred from a mock.
 */

import type pg from 'pg';
import { APICallError, NoObjectGeneratedError, Output, generateText, zodSchema } from 'ai';
import type { LanguageModel } from 'ai';
import { z } from 'zod';
import { withRlsTransaction } from '../../db/tx.js';
import type {
  EstimatedCostLimit,
  ModelRoute,
  OperationalBudget,
} from '../task-model-registry/index.js';
import { assessAttemptBudget } from './budget.js';
import { validateTaskCandidate } from './candidate.js';
import { bindTaskRequest, type AiTaskRequest, type TaskSourceRef } from './contracts.js';
import { transitionTaskRun } from './run-store.js';

type CandidateVocabulary = Parameters<typeof validateTaskCandidate>[1];
type CandidateValidation = ReturnType<typeof validateTaskCandidate>;
type ValidCandidate = Extract<CandidateValidation, { status: 'VALID' }>;

type RunScope = {
  runId: string;
  messageId: string;
  caseId: string;
  familyId: string;
  accountId: string;
  personId: string;
  purpose: 'FAMILY_MANAGEMENT';
};

type ClaimFence = { generation: number; token: string };

type MeasuredTokens = { input: number; output: number };

type ResponseEvidence =
  | { responseObserved: false; startedAt?: Date }
  | { responseObserved: true; startedAt?: Date; measuredTokens?: MeasuredTokens };

export type TaskExecutionFailureReason =
  | 'TIMEOUT'
  | 'BUDGET_EXHAUSTED'
  | 'INVALID_CANDIDATE'
  | 'EXECUTION_FAILED';

export type TaskExecutionInterruptReason = 'CANCELLED' | 'SAFETY_PREEMPTED' | 'ABANDONED';

export type TaskExecutionResult =
  | {
      status: 'SUCCESS';
      runId: string;
      candidate: ValidCandidate['candidate'];
      sourceRefs: ValidCandidate['sourceRefs'];
      provider: string;
      modelId: string;
      modelRevision: string;
      startedAt: string;
      completedAt: string;
    }
  | { status: 'FAILED'; reason: TaskExecutionFailureReason }
  | { status: 'STALE' }
  | { status: 'INTERRUPTED'; reason: TaskExecutionInterruptReason }
  | { status: 'NOT_CLAIMED' }
  | { status: 'LOST' };

export type BoundedTaskExecution = Readonly<{
  pool: pg.Pool;
  request: AiTaskRequest;
  route: ModelRoute;
  model: LanguageModel;
  /** Prepared prompt/instructions supplied by the owning Application Service. */
  prompt: string;
  system?: string;
  /** Fresh authoritative owner re-read; invoked at the real outbound boundary and post-return. */
  currentOwnerBinding: () => Promise<unknown>;
  vocabulary: CandidateVocabulary;
  requiredSourceRefs: readonly TaskSourceRef[];
  chain: OperationalBudget;
  impact: 'ordinary' | 'highest';
  claimMs: number;
  acceptedAtMs: number;
  nowMs: () => number;
  budget: Readonly<{
    inputTokens: number;
    outputTokens: number;
    reservedOutputTokens: number;
    maxContextTokens: number;
    priorChainInputTokens: number;
    priorChainOutputTokens: number;
    priorChainCalls: number;
    priorChainRetries: number;
  }>;
  spent: EstimatedCostLimit | null;
  estimate: EstimatedCostLimit | null;
  signal?: AbortSignal;
}>;

// Structural mirror of candidate.ts' closed envelope. It is only the SDK's
// first-pass parser; validateTaskCandidate() remains the authoritative check.
const sdkLabel = z.string().max(80).regex(/^[a-z][a-z0-9_]*$/);
const sdkCandidateEnvelope = z.strictObject({
  candidate: z.strictObject({
    candidate_action: sdkLabel,
    risk: z.strictObject({ level: sdkLabel, signals: z.array(sdkLabel).max(32) }),
    missing_evidence: z.array(sdkLabel).max(32),
    proposed_assertions: z.tuple([]),
    response_policy: z.strictObject({ mode: sdkLabel, streaming_allowed: z.boolean() }),
  }),
  sourceRefs: z.array(z.strictObject({ id: z.string().max(128), version: z.string().max(128) })).max(64),
});

type AttemptObservation =
  | {
      outcome: 'RESPONSE';
      dispatched: boolean;
      physicalCalls: number;
      finishReason: string;
      steps: number;
      hasToolCalls: boolean;
      rawOutput: unknown;
      inputTokens: number | undefined;
      outputTokens: number | undefined;
    }
  | {
      outcome: 'ERROR';
      dispatched: boolean;
      physicalCalls: number;
      error: unknown;
      timedOut: boolean;
      cancelled: boolean;
    };

const TIMEOUT = Symbol('task-runtime-timeout');

function scopeOf(request: AiTaskRequest): RunScope {
  return {
    runId: request.runId,
    messageId: request.messageId,
    caseId: request.caseId,
    familyId: request.familyId,
    accountId: request.actorAccountId,
    personId: request.actorPersonId,
    purpose: request.purpose,
  };
}

function isAbortError(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { name?: unknown }).name === 'AbortError';
}

/**
 * Proven-not-delivered: either the SDK never reached the provider call boundary,
 * or the provider adapter failed ahead of delivery on a DNS resolution error
 * (no HTTP status, no response body). Any other failure is treated as
 * sent/unknown and is never retried.
 */
function isProvenNotDelivered(error: unknown, physicalCalls: number): boolean {
  if (physicalCalls === 0) return true;
  if (!APICallError.isInstance(error)) return false;
  if (error.statusCode !== undefined || error.responseBody !== undefined) return false;
  const cause = (error as { cause?: unknown }).cause;
  const code = cause && typeof cause === 'object' ? (cause as { code?: unknown }).code : undefined;
  return code === 'ENOTFOUND' || code === 'EAI_AGAIN';
}

function routeModelConsistent(
  request: AiTaskRequest,
  route: ModelRoute,
  model: LanguageModel,
): boolean {
  // Reject opaque provider-string model ids: only an explicit model object with a
  // verifiable identity may be dispatched here.
  if (typeof model !== 'object' || model === null) return false;
  return (
    route.taskRole === request.taskRole &&
    route.routeVersion === request.modelRouteVersion &&
    route.provider === request.provider &&
    route.modelId === request.modelId &&
    route.modelVersionOrRevision === request.modelRevision &&
    route.structuredOutput === true &&
    route.streaming === false &&
    route.toolCalling === false &&
    route.fallbackPolicy === 'NONE' &&
    model.provider === route.provider &&
    model.modelId === route.modelId
  );
}

async function readDispatchClock(pool: pg.Pool, scope: RunScope): Promise<Date> {
  return withRlsTransaction(pool, scope, async (tx) => {
    const { rows } = await tx.query("SELECT date_trunc('milliseconds', clock_timestamp()) AS at");
    return rows[0].at as Date;
  });
}

async function readCompletedAt(pool: pg.Pool, scope: RunScope): Promise<Date | null> {
  try {
    return await withRlsTransaction(pool, scope, async (tx) => {
      const { rows } = await tx.query(
        'SELECT completed_at FROM public.ai_runs WHERE id = $1 AND message_id = $2 AND case_id = $3',
        [scope.runId, scope.messageId, scope.caseId],
      );
      return (rows[0]?.completed_at as Date | null | undefined) ?? null;
    });
  } catch {
    return null;
  }
}

async function freshBindingStatus(opts: BoundedTaskExecution): Promise<'CURRENT' | 'STALE' | 'UNKNOWN'> {
  try {
    const current = await opts.currentOwnerBinding();
    return bindTaskRequest(opts.request, current, opts.nowMs()).status;
  } catch {
    return 'UNKNOWN';
  }
}

async function finishFailure(
  opts: BoundedTaskExecution,
  scope: RunScope,
  fence: ClaimFence,
  attempt: number,
  reason: TaskExecutionFailureReason,
  evidence?: ResponseEvidence,
): Promise<TaskExecutionResult> {
  const transition = await transitionTaskRun(opts.pool, scope, evidence
    ? { kind: 'FINISH', fence, attempt, status: 'FAILED', reason, evidence }
    : { kind: 'FINISH', fence, attempt, status: 'FAILED', reason });
  if (!transition) return { status: 'LOST' };
  if (transition.state === 'STALE') return { status: 'STALE' };
  if (transition.state === 'INTERRUPTED') return { status: 'INTERRUPTED', reason: 'CANCELLED' };
  return { status: 'FAILED', reason };
}

async function finishStale(
  opts: BoundedTaskExecution,
  scope: RunScope,
  fence: ClaimFence,
  attempt: number,
  evidence?: ResponseEvidence,
): Promise<TaskExecutionResult> {
  const transition = await transitionTaskRun(opts.pool, scope, evidence
    ? { kind: 'FINISH', fence, attempt, status: 'STALE', reason: 'BINDING_STALE', evidence }
    : { kind: 'FINISH', fence, attempt, status: 'STALE', reason: 'BINDING_STALE' });
  if (!transition) return { status: 'LOST' };
  return transition.state === 'STALE' ? { status: 'STALE' } : { status: 'LOST' };
}

async function finishInterrupted(
  opts: BoundedTaskExecution,
  scope: RunScope,
  fence: ClaimFence,
  attempt: number,
  reason: TaskExecutionInterruptReason,
  evidence?: ResponseEvidence,
): Promise<TaskExecutionResult> {
  const transition = await transitionTaskRun(opts.pool, scope, evidence
    ? { kind: 'FINISH', fence, attempt, status: 'INTERRUPTED', reason, evidence }
    : { kind: 'FINISH', fence, attempt, status: 'INTERRUPTED', reason });
  if (!transition) return { status: 'LOST' };
  return transition.state === 'INTERRUPTED' ? { status: 'INTERRUPTED', reason } : { status: 'LOST' };
}

/**
 * One physical AI SDK dispatch. `maxRetries: 0` disables SDK retries; no tools,
 * no streaming, no fallback. `onLanguageModelCallStart` counts the real provider
 * call boundary. A wall-clock watchdog bounds the call even if transport ignores
 * abort; a late result is discarded.
 */
async function dispatchOnce(opts: BoundedTaskExecution, timeoutMs: number): Promise<AttemptObservation> {
  const controller = new AbortController();
  let physicalCalls = 0;
  let dispatched = false;
  let timedOut = false;

  const external = opts.signal;
  const onExternalAbort = () => controller.abort();
  external?.addEventListener('abort', onExternalAbort, { once: true });
  if (external?.aborted) onExternalAbort();

  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectTimeout: ((reason: unknown) => void) | undefined;
  const timeout = new Promise<never>((_, reject) => {
    rejectTimeout = reject;
  });
  timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
    rejectTimeout?.(TIMEOUT);
  }, timeoutMs);

  const call = generateText({
    model: opts.model,
    output: Output.object({ schema: zodSchema(sdkCandidateEnvelope), name: 'bounded_task_candidate' }),
    prompt: opts.prompt,
    ...(opts.system ? { system: opts.system } : {}),
    maxRetries: 0,
    maxOutputTokens: Math.min(opts.route.maxTokens, opts.budget.outputTokens),
    abortSignal: controller.signal,
    onLanguageModelCallStart: () => {
      physicalCalls += 1;
      dispatched = true;
    },
  });

  try {
    const result = await Promise.race([call, timeout]);
    let rawOutput: unknown;
    try {
      rawOutput = result.output;
    } catch {
      rawOutput = undefined;
    }
    return {
      outcome: 'RESPONSE',
      dispatched,
      physicalCalls,
      finishReason: String(result.finishReason),
      steps: result.steps.length,
      hasToolCalls: result.steps.some(step => step.toolCalls.length > 0),
      rawOutput,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
    };
  } catch (error) {
    return {
      outcome: 'ERROR',
      dispatched,
      physicalCalls,
      error,
      timedOut,
      cancelled: external?.aborted === true,
    };
  } finally {
    if (timer) clearTimeout(timer);
    external?.removeEventListener('abort', onExternalAbort);
    call.catch(() => {});
  }
}

function measuredFromUsage(
  inputTokens: number | undefined,
  outputTokens: number | undefined,
): MeasuredTokens | undefined {
  if (inputTokens === undefined || outputTokens === undefined) return undefined;
  if (inputTokens < 0 || outputTokens < 0) return undefined;
  return { input: inputTokens, output: outputTokens };
}

function measuredFromError(error: unknown): MeasuredTokens | undefined {
  if (!NoObjectGeneratedError.isInstance(error)) return undefined;
  return measuredFromUsage(error.usage?.inputTokens, error.usage?.outputTokens);
}

export async function executeBoundedTaskCandidate(
  opts: BoundedTaskExecution,
): Promise<TaskExecutionResult> {
  const scope = scopeOf(opts.request);

  const claim = await transitionTaskRun(opts.pool, scope, { kind: 'CLAIM', claimMs: opts.claimMs });
  if (!claim || claim.state !== 'PROCESSING' || !claim.token) return { status: 'NOT_CLAIMED' };
  const fence: ClaimFence = { generation: claim.generation, token: claim.token };

  // External cancellation before any dispatch: no send, terminal without evidence.
  if (opts.signal?.aborted) {
    return finishInterrupted(opts, scope, fence, 0, 'CANCELLED');
  }

  // Route/model consistency is a fail-closed admission preflight.
  if (!routeModelConsistent(opts.request, opts.route, opts.model)) {
    return finishFailure(opts, scope, fence, 0, 'EXECUTION_FAILED');
  }

  // Fresh authoritative gate at the real outbound boundary.
  const initialBinding = await freshBindingStatus(opts);
  if (opts.signal?.aborted) return finishInterrupted(opts, scope, fence, 0, 'CANCELLED');
  if (initialBinding !== 'CURRENT') {
    return finishStale(opts, scope, fence, 0);
  }

  const baseBudget = {
    route: opts.route.operationalBudget,
    chain: opts.chain,
    impact: opts.impact,
    acceptedAtMs: opts.acceptedAtMs,
    maxContextTokens: opts.budget.maxContextTokens,
    reservedOutputTokens: opts.budget.reservedOutputTokens,
    inputTokens: opts.budget.inputTokens,
    outputTokens: opts.budget.outputTokens,
    priorChainInputTokens: opts.budget.priorChainInputTokens,
    priorChainOutputTokens: opts.budget.priorChainOutputTokens,
    priorChainRetries: opts.budget.priorChainRetries,
    spent: opts.spent,
    estimate: opts.estimate,
  };

  const firstBudget = assessAttemptBudget({
    ...baseBudget,
    nowMs: opts.nowMs(),
    priorChainCalls: opts.budget.priorChainCalls,
    taskAttempts: 0,
    priorFailure: null,
  });
  if (firstBudget.status !== 'ALLOWED' || !opts.estimate) {
    return finishFailure(opts, scope, fence, 0, 'BUDGET_EXHAUSTED');
  }

  const reserve = await transitionTaskRun(opts.pool, scope, {
    kind: 'RESERVE',
    fence,
    attempt: 1,
    inputTokens: opts.budget.inputTokens,
    outputTokens: opts.budget.outputTokens,
    estimate: opts.estimate,
  });
  if (!reserve) {
    return finishFailure(opts, scope, fence, 0, 'BUDGET_EXHAUSTED');
  }

  let attempt = 1;
  let startedAt = await readDispatchClock(opts.pool, scope);
  if (opts.signal?.aborted) return finishInterrupted(opts, scope, fence, attempt, 'CANCELLED');
  let observation = await dispatchOnce(opts, firstBudget.timeoutMs);

  // One safe retry, only for a proven no-send failure, at most two attempts total.
  if (
    observation.outcome === 'ERROR' &&
    !observation.cancelled &&
    isProvenNotDelivered(observation.error, observation.physicalCalls)
  ) {
    const notSent = await transitionTaskRun(opts.pool, scope, { kind: 'NOT_SENT', fence, attempt: 1 });
    if (!notSent) return { status: 'LOST' };

    const retryBinding = await freshBindingStatus(opts);
    if (opts.signal?.aborted) return finishInterrupted(opts, scope, fence, attempt, 'CANCELLED');
    if (retryBinding !== 'CURRENT') return finishStale(opts, scope, fence, attempt);
    if (!routeModelConsistent(opts.request, opts.route, opts.model)) {
      return finishFailure(opts, scope, fence, attempt, 'EXECUTION_FAILED');
    }

    const retryBudget = assessAttemptBudget({
      ...baseBudget,
      nowMs: opts.nowMs(),
      priorChainCalls: opts.budget.priorChainCalls + 1,
      priorChainInputTokens: baseBudget.priorChainInputTokens + baseBudget.inputTokens,
      priorChainOutputTokens: baseBudget.priorChainOutputTokens + baseBudget.outputTokens,
      taskAttempts: 1,
      priorFailure: 'TRANSIENT_NOT_SENT',
    });
    if (retryBudget.status !== 'ALLOWED') {
      return finishFailure(opts, scope, fence, 1, 'BUDGET_EXHAUSTED');
    }

    const reserveRetry = await transitionTaskRun(opts.pool, scope, {
      kind: 'RESERVE',
      fence,
      attempt: 2,
      inputTokens: opts.budget.inputTokens,
      outputTokens: opts.budget.outputTokens,
      estimate: opts.estimate,
    });
    if (!reserveRetry) {
      return finishFailure(opts, scope, fence, 1, 'BUDGET_EXHAUSTED');
    }

    attempt = 2;
    startedAt = await readDispatchClock(opts.pool, scope);
    if (opts.signal?.aborted) return finishInterrupted(opts, scope, fence, attempt, 'CANCELLED');
    observation = await dispatchOnce(opts, retryBudget.timeoutMs);
  }

  if (observation.outcome === 'ERROR') {
    const { error, dispatched, physicalCalls, timedOut, cancelled } = observation;

    if (isAbortError(error) || timedOut) {
      if (cancelled) {
        return finishInterrupted(opts, scope, fence, attempt, 'CANCELLED',
          dispatched ? { responseObserved: false, startedAt } : undefined);
      }
      return finishFailure(opts, scope, fence, attempt, 'TIMEOUT',
        dispatched ? { responseObserved: false, startedAt } : undefined);
    }
    if (NoObjectGeneratedError.isInstance(error)) {
      const measured = measuredFromError(error);
      return finishFailure(opts, scope, fence, attempt, 'INVALID_CANDIDATE', {
        responseObserved: true,
        startedAt,
        ...(measured ? { measuredTokens: measured } : {}),
      });
    }
    if (isProvenNotDelivered(error, physicalCalls)) {
      // The retry already ran above; a second proven no-send failure terminalizes.
      const notSent = await transitionTaskRun(opts.pool, scope, { kind: 'NOT_SENT', fence, attempt });
      if (!notSent) return { status: 'LOST' };
      return finishFailure(opts, scope, fence, attempt, 'EXECUTION_FAILED');
    }
    return finishFailure(opts, scope, fence, attempt, 'EXECUTION_FAILED',
      dispatched ? { responseObserved: false, startedAt } : undefined);
  }

  // A response was observed at the provider boundary.
  if (opts.signal?.aborted) {
    return finishInterrupted(opts, scope, fence, attempt, 'CANCELLED', {
      responseObserved: true,
      startedAt,
    });
  }

  if (observation.steps !== 1 || observation.hasToolCalls || observation.finishReason !== 'stop' || observation.rawOutput === undefined) {
    const measured = measuredFromUsage(observation.inputTokens, observation.outputTokens);
    return finishFailure(opts, scope, fence, attempt, 'INVALID_CANDIDATE', {
      responseObserved: true,
      startedAt,
      ...(measured ? { measuredTokens: measured } : {}),
    });
  }

  const validation = validateTaskCandidate(
    observation.rawOutput,
    opts.vocabulary,
    opts.request.sources,
    opts.requiredSourceRefs,
  );
  if (validation.status !== 'VALID') {
    const measured = measuredFromUsage(observation.inputTokens, observation.outputTokens);
    return finishFailure(opts, scope, fence, attempt, 'INVALID_CANDIDATE', {
      responseObserved: true,
      startedAt,
      ...(measured ? { measuredTokens: measured } : {}),
    });
  }

  // Fresh authoritative post-return comparison; a concurrent invalidation discards the candidate.
  const terminalBinding = await freshBindingStatus(opts);
  if (opts.signal?.aborted) {
    const measured = measuredFromUsage(observation.inputTokens, observation.outputTokens);
    return finishInterrupted(opts, scope, fence, attempt, 'CANCELLED', {
      responseObserved: true,
      startedAt,
      ...(measured ? { measuredTokens: measured } : {}),
    });
  }
  if (terminalBinding !== 'CURRENT') {
    const measured = measuredFromUsage(observation.inputTokens, observation.outputTokens);
    return finishStale(opts, scope, fence, attempt, {
      responseObserved: true,
      startedAt,
      ...(measured ? { measuredTokens: measured } : {}),
    });
  }

  const measured = measuredFromUsage(observation.inputTokens, observation.outputTokens);
  const finished = await transitionTaskRun(opts.pool, scope, {
    kind: 'FINISH',
    fence,
    attempt,
    status: 'SUCCESS',
    evidence: { responseObserved: true, startedAt, ...(measured ? { measuredTokens: measured } : {}) },
  });
  if (!finished) return { status: 'LOST' };
  // The row-locked budget is authoritative: measured overflow becomes FAILED/BUDGET_EXHAUSTED.
  if (finished.state !== 'SUCCESS') {
    return { status: 'FAILED', reason: finished.state === 'FAILED' ? 'BUDGET_EXHAUSTED' : 'EXECUTION_FAILED' };
  }

  const completedAt = (await readCompletedAt(opts.pool, scope)) ?? startedAt;
  return {
    status: 'SUCCESS',
    runId: opts.request.runId,
    candidate: validation.candidate,
    sourceRefs: validation.sourceRefs,
    provider: opts.request.provider,
    modelId: opts.request.modelId,
    modelRevision: opts.request.modelRevision,
    startedAt: startedAt.toISOString(),
    completedAt: completedAt.toISOString(),
  };
}
