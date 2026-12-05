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
 * Provider entry and controlled fetch are counted independently.
 */

import type pg from 'pg';
import { APICallError, NoObjectGeneratedError, Output, generateText, zodSchema } from 'ai';
import type { LanguageModel } from 'ai';
import { z } from 'zod';
import type {
  EstimatedCostLimit,
  ModelRoute,
  OperationalBudget,
} from '../task-model-registry/index.js';
import { assessAttemptBudget } from './budget.js';
import { validateTaskCandidate } from './candidate.js';
import { bindTaskRequest, type AiTaskRequest, type TaskSourceRef } from './contracts.js';
import { checkTaskExecution, transitionTaskRun } from './run-store.js';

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

type MeasuredTokens = { input?: number; output?: number };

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
  /** The adapter must use the supplied fetch for all provider I/O. */
  createModel: (transport: typeof fetch) => LanguageModel;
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
      providerCalls: number;
      transportCalls: number;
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
      providerCalls: number;
      transportCalls: number;
      error: unknown;
      transportResponded: boolean;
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
 * A transient DNS failure is eligible only when the controlled fetch has
 * observed no transport call. Errors after transport begins are ambiguous.
 */
function isProvenNotDelivered(error: unknown, physicalCalls: number): boolean {
  if (physicalCalls === 0) return false;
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

async function freshBindingStatus(opts: BoundedTaskExecution, nowMs: () => number): Promise<'CURRENT' | 'STALE' | 'UNKNOWN'> {
  try {
    const current = await opts.currentOwnerBinding();
    return bindTaskRequest(opts.request, current, nowMs()).status;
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
  return { status: 'FAILED', reason: transition.reason === 'BUDGET_EXHAUSTED' ? 'BUDGET_EXHAUSTED' : reason };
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

async function dispatchOnce(
  opts: BoundedTaskExecution,
  timeoutMs: number,
): Promise<AttemptObservation> {
  const controller = new AbortController();
  const external = opts.signal;
  let providerCalls = 0;
  let transportCalls = 0;
  let transportResponded = false;
  let rejectedToolResponse: AttemptObservation | undefined;
  let timedOut = false;
  const deadline = performance.now() + timeoutMs;

  const ensureLive = () => {
    controller.signal.throwIfAborted();
    if (performance.now() >= deadline) {
      timedOut = true;
      throw TIMEOUT;
    }
  };
  const transport: typeof fetch = async (input, init) => {
    ensureLive();
    if (transportCalls !== 0) throw new Error('AI task transport already used for this attempt');
    transportCalls += 1;
    const response = await fetch(input, { ...init, redirect: 'manual', signal: controller.signal });
    transportResponded = true;
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new Error('Redirect refused by bounded AI task transport');
    }
    return response;
  };

  const onExternalAbort = () => controller.abort(external?.reason);
  external?.addEventListener('abort', onExternalAbort, { once: true });
  if (external?.aborted) onExternalAbort();
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    ensureLive();
    const model = opts.createModel(transport);
    if (!routeModelConsistent(opts.request, opts.route, model) ||
        typeof model !== 'object' || model.specificationVersion !== 'v4') {
      throw new Error('AI task model does not match its admitted route');
    }
    const call = generateText({
      model: {
        specificationVersion: model.specificationVersion,
        provider: model.provider,
        modelId: model.modelId,
        supportedUrls: model.supportedUrls,
        doStream: () => { throw new Error('Streaming is unavailable for bounded AI tasks'); },
        async doGenerate(options) {
          ensureLive();
          if (providerCalls !== 0) throw new Error('AI task provider already called for this attempt');
          providerCalls += 1;
          const response = await model.doGenerate(options);
          if (response.content.some(part => part.type === 'tool-call')) {
            rejectedToolResponse = {
              outcome: 'RESPONSE', dispatched: true, providerCalls, transportCalls,
              finishReason: response.finishReason.unified, steps: 1, hasToolCalls: true,
              rawOutput: undefined, inputTokens: response.usage.inputTokens.total,
              outputTokens: response.usage.outputTokens.total,
            };
          }
          return response;
        },
      },
      output: Output.object({ schema: zodSchema(sdkCandidateEnvelope), name: 'bounded_task_candidate' }),
      prompt: opts.prompt,
      ...(opts.system ? { system: opts.system } : {}),
      maxRetries: 0,
      maxOutputTokens: Math.min(opts.route.maxTokens, opts.budget.outputTokens),
      abortSignal: controller.signal,
    });
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(TIMEOUT);
      }, Math.max(0, deadline - performance.now()));
    });
    const result = await Promise.race([call, timeout]);
    let rawOutput: unknown;
    try {
      rawOutput = result.output;
    } catch (error) {
      if (!NoObjectGeneratedError.isInstance(error)) throw error;
    }
    return {
      outcome: 'RESPONSE',
      dispatched: providerCalls !== 0,
      providerCalls,
      transportCalls,
      finishReason: String(result.finishReason),
      steps: result.steps.length,
      hasToolCalls: rejectedToolResponse !== undefined,
      rawOutput,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
    };
  } catch (error) {
    if (rejectedToolResponse) return rejectedToolResponse;
    return {
      outcome: 'ERROR',
      dispatched: providerCalls !== 0,
      providerCalls,
      transportCalls,
      error,
      transportResponded,
      timedOut,
      cancelled: external?.aborted === true,
    };
  } finally {
    if (timer) clearTimeout(timer);
    controller.abort();
    external?.removeEventListener('abort', onExternalAbort);
  }
}

function measuredFromUsage(
  inputTokens: number | undefined,
  outputTokens: number | undefined,
): MeasuredTokens | undefined {
  const input = Number.isSafeInteger(inputTokens) && inputTokens! >= 0 ? inputTokens : undefined;
  const output = Number.isSafeInteger(outputTokens) && outputTokens! >= 0 ? outputTokens : undefined;
  return input === undefined && output === undefined ? undefined : {
    ...(input !== undefined ? { input } : {}),
    ...(output !== undefined ? { output } : {}),
  };
}

function measuredFromError(error: unknown): MeasuredTokens | undefined {
  if (!NoObjectGeneratedError.isInstance(error)) return undefined;
  return measuredFromUsage(error.usage?.inputTokens, error.usage?.outputTokens);
}

async function dispatchReservedAttempt(
  opts: BoundedTaskExecution,
  scope: RunScope,
  fence: ClaimFence,
  attempt: number,
  nowMs: () => number,
  timeoutMs: number,
  acceptedMs: number,
): Promise<TaskExecutionResult | { startedAt: Date; observation: AttemptObservation }> {
  const binding = await freshBindingStatus(opts, nowMs);
  if (opts.signal?.aborted) return finishInterrupted(opts, scope, fence, attempt, 'CANCELLED');
  if (binding !== 'CURRENT') return finishStale(opts, scope, fence, attempt);

  const checkedAt = performance.now();
  const gate = await checkTaskExecution(opts.pool, opts.request, fence, attempt);
  if (opts.signal?.aborted) return finishInterrupted(opts, scope, fence, attempt, 'CANCELLED');
  if (!gate) {
    await transitionTaskRun(opts.pool, scope, { kind: 'EXPIRE' });
    return { status: 'LOST' };
  }
  if (!gate.binding_matches) return finishStale(opts, scope, fence, attempt);

  const elapsed = Math.ceil(performance.now() - checkedAt);
  const chainRemaining = Math.min(opts.route.operationalBudget.chain_deadline_ms,
    opts.chain.chain_deadline_ms) - (gate.checked_ms - acceptedMs);
  const fenceRemaining = gate.remaining_ms - elapsed;
  const attemptRemaining = Math.min(timeoutMs, opts.route.timeoutMs, chainRemaining - elapsed);
  const remaining = Math.min(attemptRemaining, fenceRemaining);
  if (remaining <= 0) return finishFailure(opts, scope, fence, attempt, 'TIMEOUT');
  const startedAt = new Date(gate.checked_ms);
  const observation = await dispatchOnce(opts, remaining);
  if (observation.outcome === 'ERROR' && observation.timedOut && !observation.cancelled &&
      fenceRemaining <= attemptRemaining) {
    return { status: 'LOST' };
  }
  return { startedAt, observation };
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

  const preflightTransport: typeof fetch = async () => {
    throw new Error('AI task model preflight cannot send');
  };
  try {
    if (!routeModelConsistent(opts.request, opts.route, opts.createModel(preflightTransport))) {
      return finishFailure(opts, scope, fence, 0, 'EXECUTION_FAILED');
    }
  } catch {
    return finishFailure(opts, scope, fence, 0, 'EXECUTION_FAILED');
  }

  const initial = await checkTaskExecution(opts.pool, opts.request, fence, 0);
  if (!initial) return { status: 'LOST' };
  const initialClockStarted = performance.now();
  const nowMs = () => initial.checked_ms + Math.ceil(performance.now() - initialClockStarted);
  if (!initial.binding_matches) return finishStale(opts, scope, fence, 0);

  // Fresh authoritative gate at the real outbound boundary.
  const initialBinding = await freshBindingStatus(opts, nowMs);
  if (opts.signal?.aborted) return finishInterrupted(opts, scope, fence, 0, 'CANCELLED');
  if (initialBinding !== 'CURRENT') {
    return finishStale(opts, scope, fence, 0);
  }

  const baseBudget = {
    route: opts.route.operationalBudget,
    chain: opts.chain,
    impact: opts.impact,
    acceptedAtMs: initial.accepted_ms,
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
    nowMs: nowMs(),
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
  let dispatch = await dispatchReservedAttempt(opts, scope, fence, attempt, nowMs, firstBudget.timeoutMs, initial.accepted_ms);
  if ('status' in dispatch) return dispatch;
  let { startedAt, observation } = dispatch;

  // One safe retry, only for a proven no-send failure, at most two attempts total.
  if (
    observation.outcome === 'ERROR' &&
    !observation.cancelled && !observation.timedOut &&
    observation.transportCalls === 0 &&
    isProvenNotDelivered(observation.error, observation.providerCalls)
  ) {
    const notSent = await transitionTaskRun(opts.pool, scope, { kind: 'NOT_SENT', fence, attempt: 1 });
    if (!notSent) return { status: 'LOST' };

    const retryBinding = await freshBindingStatus(opts, nowMs);
    if (opts.signal?.aborted) return finishInterrupted(opts, scope, fence, attempt, 'CANCELLED');
    if (retryBinding !== 'CURRENT') return finishStale(opts, scope, fence, attempt);
    try {
      if (!routeModelConsistent(opts.request, opts.route, opts.createModel(preflightTransport))) {
        return finishFailure(opts, scope, fence, attempt, 'EXECUTION_FAILED');
      }
    } catch {
      return finishFailure(opts, scope, fence, attempt, 'EXECUTION_FAILED');
    }

    const retryBudget = assessAttemptBudget({
      ...baseBudget,
      nowMs: nowMs(),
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
    dispatch = await dispatchReservedAttempt(opts, scope, fence, attempt, nowMs, retryBudget.timeoutMs, initial.accepted_ms);
    if ('status' in dispatch) return dispatch;
    ({ startedAt, observation } = dispatch);
  }

  if (observation.outcome === 'ERROR') {
    const { error, dispatched, providerCalls, transportCalls, transportResponded, timedOut, cancelled } = observation;
    if (transportResponded && !NoObjectGeneratedError.isInstance(error)) {
      const sent = await transitionTaskRun(opts.pool, scope, { kind: 'SENT', fence, attempt, startedAt });
      if (!sent) return { status: 'LOST' };
    }

    if (cancelled || isAbortError(error) || timedOut) {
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
    if (transportCalls === 0 && isProvenNotDelivered(error, providerCalls)) {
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
    const measuredTokens = measuredFromUsage(observation.inputTokens, observation.outputTokens);
    return finishInterrupted(opts, scope, fence, attempt, 'CANCELLED', {
      responseObserved: true, startedAt, ...(measuredTokens ? { measuredTokens } : {}),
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
  const terminalBinding = await freshBindingStatus(opts, nowMs);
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
  }, opts.signal);
  if (!finished) return { status: 'LOST' };
  // The row-locked budget is authoritative: measured overflow becomes FAILED/BUDGET_EXHAUSTED.
  if (finished.state === 'INTERRUPTED' && finished.reason === 'CANCELLED') {
    return { status: 'INTERRUPTED', reason: 'CANCELLED' };
  }
  if (finished.state === 'FAILED' && finished.reason === 'BUDGET_EXHAUSTED') {
    return { status: 'FAILED', reason: 'BUDGET_EXHAUSTED' };
  }
  if (finished.state !== 'SUCCESS' || !finished.completed_at) return { status: 'LOST' };
  return {
    status: 'SUCCESS',
    runId: opts.request.runId,
    candidate: validation.candidate,
    sourceRefs: validation.sourceRefs,
    provider: opts.request.provider,
    modelId: opts.request.modelId,
    modelRevision: opts.request.modelRevision,
    startedAt: startedAt.toISOString(),
    completedAt: finished.completed_at.toISOString(),
  };
}
