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

import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type pg from 'pg';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { APICallError, NoObjectGeneratedError, Output, generateText, jsonSchema, zodSchema } from 'ai';
import type { LanguageModel } from 'ai';
import { z } from 'zod';
import {
  resolveA2001WorkspaceBinding,
  resolveA2001WorkspaceCredential,
  type A2001WorkspaceBinding,
} from '../a2001-workspace-binding.js';
import { consumePreparedA2001Measurement, type measurePreparedA2001Request } from '../context-builder/build.js';
import type {
  EstimatedCostLimit,
  ModelRoute,
  OperationalBudget,
} from '../task-model-registry/index.js';
import { assessAttemptBudget, verifyA2001BudgetParameters } from './budget.js';
import { A2001_GENERATION_SCHEMA, validateA2001Candidate, validateTaskCandidate } from './candidate.js';
import {
  A2001_BUDGET_CONSTRAINTS,
  A2001_SEAM_VERSIONS,
  bindTaskRequest,
  isA2001Task,
  validateA2001OrderedSources,
  verifyA2001ExactMeasurement,
  verifyA2001RouteAndRequest,
  type A2001ModelSource,
  type AiTaskRequest,
  type PreparedA2001Request,
  type TaskSourceRef,
} from './contracts.js';
import { checkTaskExecution, transitionTaskRun, withTaskExecutionCheck } from './run-store.js';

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

export type A2001DispatchSeam = Readonly<{
  prepared: PreparedA2001Request;
  proof: Extract<Awaited<ReturnType<typeof measurePreparedA2001Request>>, { status: 'MEASURED' }>['proof'];
}>;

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
  a2001?: A2001DispatchSeam;
}>;

type A2001Budget = Omit<BoundedTaskExecution['budget'], 'inputTokens'> &
  // If provided, the caller's assertion must match the consumed proof.
  Readonly<{ inputTokens?: number }>;

type TaskExecutionOptions = Omit<BoundedTaskExecution, 'budget'> &
  Readonly<{ budget: A2001Budget }>;

export type A2001BoundedTaskExecution = Readonly<{
  pool: pg.Pool;
  request: AiTaskRequest;
  route: ModelRoute;
  currentOwnerBinding: () => Promise<unknown>;
  requiredSourceRefs: readonly TaskSourceRef[];
  chain: OperationalBudget;
  impact: 'ordinary' | 'highest';
  claimMs: number;
  budget: A2001Budget;
  spent: EstimatedCostLimit | null;
  estimate: EstimatedCostLimit | null;
  signal?: AbortSignal;
  a2001: A2001DispatchSeam;
}>;

export type PrepareA2001RequestInput = Readonly<{
  request: AiTaskRequest;
  route: ModelRoute;
  orderedSources: readonly A2001ModelSource[];
  systemPrompt: string;
  endpointBaseUrl: string;
  nowMs: number;
  /** Explicit opt-in for controlled loopback HTTP testing only. */
  allowControlledLoopback?: boolean;
}>;

export type PrepareA2001RequestResult =
  | Readonly<{ status: 'PREPARED'; prepared: PreparedA2001Request }>
  | Readonly<{ status: 'REFUSED'; reason: string }>;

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
      rawResponseText: string | undefined;
      inputTokens: number | undefined;
      outputTokens: number | undefined;
      a2001UsageTotal?: number | undefined;
      a2001UsageDetailsValid?: boolean;
    }
  | {
      outcome: 'ERROR';
      dispatched: boolean;
      providerCalls: number;
      transportCalls: number;
      error: unknown;
      transportResponded: boolean;
      a2001RefusedBeforeSend?: true;
      a2001MeasuredTokens?: MeasuredTokens | undefined;
      timedOut: boolean;
      cancelled: boolean;
    };

type PreparedSeamToken = {
  readonly systemPrompt: string;
  readonly prompt: string;
  readonly endpointBaseUrl: string;
  readonly allowControlledLoopback: boolean;
  readonly workspaceBinding: A2001WorkspaceBinding;
  readonly request: AiTaskRequest;
  consumed: boolean;
};

const preparedSeamTokens = new WeakMap<PreparedA2001Request, PreparedSeamToken>();

function sha256Hex(raw: string | Buffer): string {
  return createHash('sha256').update(raw).digest('hex');
}

function validateA2001EndpointBaseUrl(
  rawUrl: string,
  allowControlledLoopback: boolean,
  workspace: A2001WorkspaceBinding,
): boolean {
  if (!allowControlledLoopback) return rawUrl + '/chat/completions' === workspace.endpoint;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  return parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1' && parsed.port !== '' &&
    rawUrl === parsed.origin + '/compatible-mode/v1';
}

function hasCurrentA2001Workspace(binding: A2001WorkspaceBinding): boolean {
  const current = resolveA2001WorkspaceBinding();
  if (current.status !== 'BOUND') return false;
  const { credentialRef: _currentRef, ...currentMetadata } = current.binding;
  const { credentialRef: _preparedRef, ...preparedMetadata } = binding;
  return isDeepStrictEqual(currentMetadata, preparedMetadata);
}

function a2001TransformRequestBody(body: Record<string, unknown>): Record<string, unknown> {
  const { max_tokens, ...rest } = body;
  if (max_tokens !== A2001_BUDGET_CONSTRAINTS.reservedOutputTokens) {
    throw new Error('A2001 adapter requires exact 512 output reservation before mapping to 502');
  }
  return {
    ...rest,
    max_completion_tokens: A2001_BUDGET_CONSTRAINTS.wireMaxCompletionTokens,
    enable_thinking: false,
  };
}

function verifySerializedA2001Body(
  bodyText: string,
  expectedSystem: string,
  expectedPrompt: string,
): boolean {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(bodyText) as Record<string, unknown>;
  } catch {
    return false;
  }
  const responseFormat = parsed.response_format as
    | { type?: unknown; json_schema?: { strict?: unknown; schema?: unknown; name?: unknown } }
    | undefined;
  return (
    parsed.model === A2001_SEAM_VERSIONS.modelId &&
    parsed.enable_thinking === false &&
    parsed.max_tokens === undefined &&
    parsed.max_completion_tokens === A2001_BUDGET_CONSTRAINTS.wireMaxCompletionTokens &&
    parsed.tools === undefined &&
    responseFormat?.type === 'json_schema' &&
    responseFormat.json_schema?.strict === true &&
    responseFormat.json_schema?.name === 'bounded_task_candidate' &&
    isDeepStrictEqual(responseFormat.json_schema?.schema, A2001_GENERATION_SCHEMA) &&
    isDeepStrictEqual(parsed.messages, [
      { role: 'system', content: expectedSystem },
      { role: 'user', content: expectedPrompt },
    ])
  );
}

/**
 * S1: Serialize the final A2001 request using the pinned AI SDK + OpenAI-compatible
 * adapter without any outbound network call, returning an immutable UTF-8 snapshot.
 */
export async function prepareA2001Request(
  input: PrepareA2001RequestInput,
): Promise<PrepareA2001RequestResult> {
  const taskBinding = bindTaskRequest(input.request, input.request, input.nowMs);
  if (taskBinding.status !== 'CURRENT') {
    return { status: 'REFUSED', reason: 'A2001_REQUEST_BINDING_INVALID' };
  }
  if (!verifyA2001RouteAndRequest(input.request, input.route)) {
    return { status: 'REFUSED', reason: 'A2001_ROUTE_OR_REQUEST_MISMATCH' };
  }
  if (sha256Hex(input.systemPrompt) !== A2001_SEAM_VERSIONS.promptSha256) {
    return { status: 'REFUSED', reason: 'A2001_SYSTEM_PROMPT_MISMATCH' };
  }
  const allowControlledLoopback = input.allowControlledLoopback === true;
  const workspace = resolveA2001WorkspaceBinding();
  if (workspace.status !== 'BOUND') {
    return { status: 'REFUSED', reason: 'A2001_WORKSPACE_REFUSED' };
  }
  if (!validateA2001EndpointBaseUrl(input.endpointBaseUrl, allowControlledLoopback, workspace.binding)) {
    return { status: 'REFUSED', reason: 'A2001_ENDPOINT_REFUSED' };
  }
  const validatedSources = validateA2001OrderedSources(input.orderedSources, input.request.sources);
  if (validatedSources.status !== 'VALID') {
    return { status: 'REFUSED', reason: 'A2001_SOURCES_INVALID' };
  }

  const prompt = JSON.stringify(
    validatedSources.sources.map(({ role, id, version, body }) => ({ role, id, version, body })),
  );
  const expectedEndpoint = `${input.endpointBaseUrl}/chat/completions`;
  const preflightStop = new Error('A2001_PREFLIGHT_CAPTURE_STOP');
  let capturedBody: string | undefined;

  const provider = createOpenAICompatible({
    name: A2001_SEAM_VERSIONS.provider,
    baseURL: input.endpointBaseUrl,
    apiKey: 'offline-preflight-placeholder',
    supportsStructuredOutputs: true,
    transformRequestBody: a2001TransformRequestBody,
    fetch: async (url, init) => {
      if (capturedBody !== undefined) throw new Error('A2001 preflight captured more than once');
      if (String(url) !== expectedEndpoint || init?.method !== 'POST' || typeof init.body !== 'string') {
        throw new Error('A2001 preflight observed malformed transport input');
      }
      if (!verifySerializedA2001Body(init.body, input.systemPrompt, prompt)) {
        throw new Error('A2001 preflight serialized body failed contract check');
      }
      capturedBody = init.body;
      throw preflightStop;
    },
  });

  try {
    await generateText({
      model: provider(input.route.modelId),
      system: input.systemPrompt,
      prompt,
      maxRetries: 0,
      maxOutputTokens: A2001_BUDGET_CONSTRAINTS.reservedOutputTokens,
      output: Output.object({
        schema: jsonSchema(A2001_GENERATION_SCHEMA),
        name: 'bounded_task_candidate',
      }),
    });
    return { status: 'REFUSED', reason: 'A2001_PREFLIGHT_DID_NOT_CAPTURE' };
  } catch (error) {
    const cause = error && typeof error === 'object' ? (error as { cause?: unknown }).cause : undefined;
    if (error !== preflightStop && cause !== preflightStop) {
      return { status: 'REFUSED', reason: 'A2001_PREFLIGHT_SERIALIZATION_FAILED' };
    }
  }

  if (typeof capturedBody !== 'string') {
    return { status: 'REFUSED', reason: 'A2001_PREFLIGHT_MISSING_BODY' };
  }

  const prepared: PreparedA2001Request = Object.freeze({
    seamVersion: A2001_SEAM_VERSIONS.seamVersion,
    serializerIdentity: A2001_SEAM_VERSIONS.serializerIdentity,
    requestBody: capturedBody,
    byteLength: Buffer.byteLength(capturedBody, 'utf8'),
    bodySha256: sha256Hex(capturedBody),
    endpoint: expectedEndpoint,
    wireOutputCap: A2001_BUDGET_CONSTRAINTS.wireMaxCompletionTokens,
    reservedOutputTokens: A2001_BUDGET_CONSTRAINTS.reservedOutputTokens,
    sourceAttribution: validatedSources.attribution,
    bindings: Object.freeze({
      provider: input.route.provider,
      region: input.route.region,
      modelId: input.route.modelId,
      modelRevision: input.route.modelVersionOrRevision,
      routeVersion: input.route.routeVersion,
      taskContractVersion: A2001_SEAM_VERSIONS.taskContractVersion,
      sourcePolicyVersion: A2001_SEAM_VERSIONS.sourcePolicyVersion,
      promptVersion: input.request.promptVersion,
      promptSha256: A2001_SEAM_VERSIONS.promptSha256,
      generationSchemaSha256: A2001_SEAM_VERSIONS.generationSchemaSha256,
      acceptanceSchemaSha256: A2001_SEAM_VERSIONS.acceptanceSchemaSha256,
      sessionExpiresAt: input.request.sessionExpiresAt,
      caseVersion: input.request.caseVersion,
      inputRevision: input.request.inputRevision,
      contextRevision: input.request.contextRevision,
      sources: Object.freeze(validatedSources.sources.map(({ id, version }) => Object.freeze({ id, version }))),
    }),
  });
  preparedSeamTokens.set(prepared, {
    systemPrompt: input.systemPrompt,
    prompt,
    endpointBaseUrl: input.endpointBaseUrl,
    allowControlledLoopback,
    workspaceBinding: workspace.binding,
    request: Object.freeze({ ...taskBinding.request, sources: prepared.bindings.sources }),
    consumed: false,
  });
  return { status: 'PREPARED', prepared };
}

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
  isA2001Adapter = false,
): boolean {
  // Reject opaque provider-string model ids: only an explicit model object with a
  // verifiable identity may be dispatched here.
  if (typeof model !== 'object' || model === null) return false;
  const expectedProvider = isA2001Adapter ? `${route.provider}.chat` : route.provider;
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
    model.provider === expectedProvider &&
    model.modelId === route.modelId
  );
}

async function freshBindingStatus(opts: TaskExecutionOptions, nowMs: () => number): Promise<'CURRENT' | 'STALE' | 'UNKNOWN'> {
  try {
    const current = await opts.currentOwnerBinding();
    return bindTaskRequest(opts.request, current, nowMs()).status;
  } catch {
    return 'UNKNOWN';
  }
}

async function finishFailure(
  opts: TaskExecutionOptions,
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
  opts: TaskExecutionOptions,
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
  opts: TaskExecutionOptions,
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
  opts: TaskExecutionOptions,
  timeoutMs: number,
  nowMs: () => number,
  a2001Dispatch?: { token: PreparedSeamToken; fence: ClaimFence; attempt: number; startedAt: Date },
): Promise<AttemptObservation> {
  const a2001Token = a2001Dispatch?.token;
  const controller = new AbortController();
  const external = opts.signal;
  let providerCalls = 0;
  let transportCalls = 0;
  let transportResponded = false;
  let a2001RefusedBeforeSend = false;
  let rejectedToolResponse: AttemptObservation | undefined;
  let timedOut = false;
  let rawResponseText: string | undefined;
  let a2001UsageDetailsValid = false;
  let rawUsage: Readonly<{ input?: number | undefined; output?: number | undefined; total?: number | undefined }> = {};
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
    const send = (outgoingInit: RequestInit) => {
      ensureLive();
      transportCalls += 1;
      return fetch(input, outgoingInit);
    };
    const outgoingInit: RequestInit = { ...init, redirect: 'manual', signal: controller.signal };
    let response: Response;
    if (opts.a2001 && a2001Dispatch) {
      const { token, fence, attempt } = a2001Dispatch;
      const { prepared } = opts.a2001;
      if (String(input) !== prepared.endpoint || init?.method !== 'POST' || typeof init.body !== 'string') {
        throw new Error('A2001 transport endpoint, method or body type drifted before dispatch');
      }
      const bodySnapshot = init.body;
      if (
        bodySnapshot !== prepared.requestBody ||
        Buffer.byteLength(bodySnapshot, 'utf8') !== prepared.byteLength ||
        sha256Hex(bodySnapshot) !== prepared.bodySha256 ||
        !verifySerializedA2001Body(bodySnapshot, token.systemPrompt, token.prompt)
      ) {
        throw new Error('A2001 request bytes drifted from prepared snapshot before dispatch');
      }
      if ((await freshBindingStatus(opts, nowMs)) !== 'CURRENT') {
        a2001RefusedBeforeSend = true;
        throw new Error('A2001 owner binding became stale before dispatch');
      }
      response = await withTaskExecutionCheck(opts.pool, token.request, fence, attempt, async (gate, confirmSent) => {
        if (!gate?.binding_matches || gate.remaining_ms <= 0) {
          throw new Error('A2001 run is no longer eligible for dispatch');
        }
        // This attempt is admitted only for offline loopback. Revalidate the
        // same workspace reference here and keep the fixed synthetic header.
        if (resolveA2001WorkspaceCredential(token.workspaceBinding).status !== 'RESOLVED') {
          a2001RefusedBeforeSend = true;
          throw new Error('A2001 workspace binding became stale before dispatch');
        }
        a2001Dispatch.startedAt = new Date(gate.checked_ms);
        const dispatchedResponse = await send({ ...outgoingInit, body: bodySnapshot });
        // Record the observed send while cancellation is still ordered behind this lock.
        if (!await confirmSent(a2001Dispatch.startedAt)) {
          await dispatchedResponse.body?.cancel();
          throw new Error('A2001 dispatch could not confirm the send under its current fence');
        }
        return dispatchedResponse;
      });
    } else {
      response = await send(outgoingInit);
    }
    transportResponded = true;
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new Error('Redirect refused by bounded AI task transport');
    }
    if (opts.a2001) {
      try {
        const bodyJson = await response.clone().json() as {
          choices?: Array<{ message?: { content?: unknown } }>;
          usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; total_tokens?: unknown };
        };
        const content = bodyJson?.choices?.[0]?.message?.content;
        if (typeof content === 'string') rawResponseText = content;
        rawUsage = {
          input: observationTokenCount(bodyJson?.usage?.prompt_tokens),
          output: observationTokenCount(bodyJson?.usage?.completion_tokens),
          total: observationTokenCount(bodyJson?.usage?.total_tokens),
        };
        a2001UsageDetailsValid = verifiedA2001UsageDetails(bodyJson?.usage);
      } catch {
        // Non-JSON or malformed error body is handled by the SDK / validator path.
      }
    }
    return response;
  };

  const onExternalAbort = () => controller.abort(external?.reason);
  external?.addEventListener('abort', onExternalAbort, { once: true });
  if (external?.aborted) onExternalAbort();
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    ensureLive();
    const isA2001 = Boolean(opts.a2001 && a2001Token);
    const model = isA2001
      ? createOpenAICompatible({
          name: A2001_SEAM_VERSIONS.provider,
          baseURL: a2001Token!.endpointBaseUrl,
          apiKey: 'offline-local-key',
          supportsStructuredOutputs: true,
          transformRequestBody: a2001TransformRequestBody,
          fetch: transport,
        })(opts.route.modelId)
      : opts.createModel(transport);
    if (!routeModelConsistent(opts.request, opts.route, model, isA2001) ||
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
              rawOutput: undefined, rawResponseText,
              inputTokens: isA2001 ? rawUsage.input : response.usage.inputTokens.total,
              outputTokens: isA2001 ? rawUsage.output : response.usage.outputTokens.total,
            };
          }
          return response;
        },
      },
      output: isA2001
        ? Output.object({ schema: jsonSchema(A2001_GENERATION_SCHEMA), name: 'bounded_task_candidate' })
        : Output.object({ schema: zodSchema(sdkCandidateEnvelope), name: 'bounded_task_candidate' }),
      prompt: isA2001 ? a2001Token!.prompt : opts.prompt,
      ...(isA2001 ? { system: a2001Token!.systemPrompt } : opts.system ? { system: opts.system } : {}),
      maxRetries: 0,
      maxOutputTokens: isA2001
        ? A2001_BUDGET_CONSTRAINTS.reservedOutputTokens
        : Math.min(opts.route.maxTokens, opts.budget.outputTokens),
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
      rawResponseText,
      inputTokens: isA2001 ? rawUsage.input : result.usage.inputTokens,
      outputTokens: isA2001 ? rawUsage.output : result.usage.outputTokens,
      a2001UsageTotal: rawUsage.total,
      a2001UsageDetailsValid,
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
      ...(a2001RefusedBeforeSend ? { a2001RefusedBeforeSend: true as const } : {}),
      a2001MeasuredTokens: a2001Token ? measuredFromUsage(rawUsage.input, rawUsage.output) : undefined,
      timedOut,
      cancelled: external?.aborted === true,
    };
  } finally {
    if (timer) clearTimeout(timer);
    controller.abort();
    external?.removeEventListener('abort', onExternalAbort);
  }
}

const receiptCount = z.int().min(0).max(2_147_483_647);
const a2001Usage = z.strictObject({
  prompt_tokens: receiptCount,
  completion_tokens: receiptCount,
  total_tokens: receiptCount,
  prompt_tokens_details: z.strictObject({
    text_tokens: receiptCount.optional(),
    cached_tokens: receiptCount.optional(),
    image_tokens: z.literal(0).optional(),
    audio_tokens: z.literal(0).optional(),
  }).nullish(),
  completion_tokens_details: z.strictObject({
    text_tokens: receiptCount.optional(),
    reasoning_tokens: z.literal(0).optional(),
    image_tokens: z.literal(0).optional(),
    audio_tokens: z.literal(0).optional(),
  }).nullish(),
  prompt_cache_hit_tokens: receiptCount.nullish(),
  prompt_cache_miss_tokens: receiptCount.nullish(),
});

function verifiedA2001UsageDetails(raw: unknown): boolean {
  const result = a2001Usage.safeParse(raw);
  if (!result.success) return false;
  const usage = result.data;
  const cacheHits = usage.prompt_cache_hit_tokens;
  const cacheMisses = usage.prompt_cache_miss_tokens;
  return Object.values(usage.prompt_tokens_details ?? {}).every(count => count === undefined || count <= usage.prompt_tokens) &&
    Object.values(usage.completion_tokens_details ?? {}).every(count => count === undefined || count <= usage.completion_tokens) &&
    ((cacheHits == null && cacheMisses == null) ||
      (cacheHits != null && cacheMisses != null && cacheHits + cacheMisses === usage.prompt_tokens));
}

function observationTokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 2_147_483_647
    ? value : undefined;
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
  opts: TaskExecutionOptions,
  scope: RunScope,
  fence: ClaimFence,
  attempt: number,
  nowMs: () => number,
  timeoutMs: number,
  acceptedMs: number,
  a2001Token?: PreparedSeamToken,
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
  const a2001Dispatch = a2001Token ? { token: a2001Token, fence, attempt, startedAt } : undefined;
  const observation = await dispatchOnce(opts, remaining, nowMs, a2001Dispatch);
  if (observation.outcome === 'ERROR' && observation.timedOut && !observation.cancelled &&
      fenceRemaining <= attemptRemaining) {
    return { status: 'LOST' };
  }
  return { startedAt: a2001Dispatch?.startedAt ?? startedAt, observation };
}

export function executeBoundedTaskCandidate(opts: BoundedTaskExecution): Promise<TaskExecutionResult> {
  return executeTaskCandidate(opts);
}

async function executeTaskCandidate(opts: TaskExecutionOptions): Promise<TaskExecutionResult> {
  const scope = scopeOf(opts.request);

  const claim = await transitionTaskRun(opts.pool, scope, { kind: 'CLAIM', claimMs: opts.claimMs });
  if (!claim) {
    // A redelivery may be the first observer of a dead worker. PostgreSQL
    // rechecks the deadline and reservation under lock without granting a retry.
    await transitionTaskRun(opts.pool, scope, { kind: 'EXPIRE' });
    return { status: 'NOT_CLAIMED' };
  }
  if (claim.state !== 'PROCESSING' || !claim.token) return { status: 'NOT_CLAIMED' };
  const fence: ClaimFence = { generation: claim.generation, token: claim.token };

  // External cancellation before any dispatch: no send, terminal without evidence.
  if (opts.signal?.aborted) {
    return finishInterrupted(opts, scope, fence, 0, 'CANCELLED');
  }

  const isA2001 = isA2001Task(opts.request, opts.route);
  if (isA2001 && !opts.a2001) {
    // A2001 never accepts caller-supplied token counts or generic envelope alone.
    return finishFailure(opts, scope, fence, 0, 'EXECUTION_FAILED');
  }
  if (!isA2001 && opts.a2001) {
    return finishFailure(opts, scope, fence, 0, 'EXECUTION_FAILED');
  }

  if (!isA2001) {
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
  }

  const initial = await checkTaskExecution(opts.pool, opts.request, fence, 0);
  if (!initial) return { status: 'LOST' };
  const initialClockStarted = performance.now();
  const nowMs = () => initial.checked_ms + Math.ceil(performance.now() - initialClockStarted);
  if (!initial.binding_matches) return finishStale(opts, scope, fence, 0);

  if (opts.signal?.aborted) return finishInterrupted(opts, scope, fence, 0, 'CANCELLED');

  let a2001Token: PreparedSeamToken | undefined;
  let a2001InputTokens: number | undefined;
  if (isA2001 && opts.a2001) {
    const { prepared, proof } = opts.a2001;
    const token = preparedSeamTokens.get(prepared);
    // Workspace approval does not authorize model egress or spend.
    if (!token || token.consumed || !token.allowControlledLoopback ||
        process.env['NODE_ENV'] !== 'test' || claim.attempts !== 0 ||
        'measurement' in opts.a2001 ||
        !isDeepStrictEqual(token.request, opts.request) ||
        !hasCurrentA2001Workspace(token.workspaceBinding)) {
      return finishFailure(opts, scope, fence, 0, 'EXECUTION_FAILED');
    }
    // Consume under the runtime clock sampled by the fenced PostgreSQL check.
    const consumed = consumePreparedA2001Measurement(prepared, proof, nowMs());
    if (consumed.status !== 'CONSUMED') {
      return finishFailure(opts, scope, fence, 0, 'EXECUTION_FAILED');
    }
    token.consumed = true;
    const measuredCheck = verifyA2001ExactMeasurement(
      prepared,
      consumed.measurement,
      opts.request,
      opts.route,
    );
    if (measuredCheck.status !== 'VALID') {
      const reason = measuredCheck.reason === 'A2001_CAP_EXCEEDED' ? 'BUDGET_EXHAUSTED' : 'EXECUTION_FAILED';
      return finishFailure(opts, scope, fence, 0, reason);
    }
    const budgetCheck = verifyA2001BudgetParameters({
      route: opts.route,
      chain: opts.chain,
      measurement: measuredCheck.measurement,
      budget: opts.budget,
      spent: opts.spent,
      estimate: opts.estimate,
    });
    if (budgetCheck.status !== 'VALID') {
      return finishFailure(opts, scope, fence, 0, 'BUDGET_EXHAUSTED');
    }
    a2001Token = token;
    a2001InputTokens = measuredCheck.measurement.inputTokens;
    opts = {
      ...opts,
      request: token.request,
      route: structuredClone(opts.route),
      chain: structuredClone(opts.chain),
      a2001: { prepared, proof },
      budget: { ...opts.budget, inputTokens: a2001InputTokens },
      estimate: opts.estimate && { ...opts.estimate },
      spent: opts.spent && { ...opts.spent },
    };
  }

  // Fresh authoritative gate at the real outbound boundary.
  const initialBinding = await freshBindingStatus(opts, nowMs);
  if (opts.signal?.aborted) return finishInterrupted(opts, scope, fence, 0, 'CANCELLED');
  if (initialBinding !== 'CURRENT') {
    return finishStale(opts, scope, fence, 0);
  }

  const inputTokens = a2001InputTokens ?? opts.budget.inputTokens;
  if (inputTokens === undefined) return finishFailure(opts, scope, fence, 0, 'BUDGET_EXHAUSTED');

  const baseBudget = {
    route: opts.route.operationalBudget,
    chain: opts.chain,
    impact: opts.impact,
    acceptedAtMs: initial.accepted_ms,
    maxContextTokens: opts.budget.maxContextTokens,
    reservedOutputTokens: opts.budget.reservedOutputTokens,
    inputTokens,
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
    inputTokens,
    outputTokens: opts.budget.outputTokens,
    estimate: opts.estimate,
  });
  if (!reserve) {
    return finishFailure(opts, scope, fence, 0, 'BUDGET_EXHAUSTED');
  }

  let attempt = 1;
  let dispatch = await dispatchReservedAttempt(opts, scope, fence, attempt, nowMs, firstBudget.timeoutMs, initial.accepted_ms, a2001Token);
  if ('status' in dispatch) return dispatch;
  let { startedAt, observation } = dispatch;

  // One safe retry, only for a proven no-send failure, at most two attempts total.
  if (
    !a2001Token &&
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
    const preflightTransport: typeof fetch = async () => {
      throw new Error('AI task model preflight cannot send');
    };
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
      inputTokens,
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
    if (observation.a2001RefusedBeforeSend) {
      const notSent = await transitionTaskRun(opts.pool, scope, { kind: 'NOT_SENT', fence, attempt });
      if (!notSent) return { status: 'LOST' };
      if (cancelled) return finishInterrupted(opts, scope, fence, attempt, 'CANCELLED');
      return finishFailure(opts, scope, fence, attempt, timedOut ? 'TIMEOUT' : 'EXECUTION_FAILED');
    }
    if (a2001Token && transportResponded) {
      const evidence: ResponseEvidence = {
        responseObserved: true, startedAt,
        ...(observation.a2001MeasuredTokens ? { measuredTokens: observation.a2001MeasuredTokens } : {}),
      };
      if (cancelled) return finishInterrupted(opts, scope, fence, attempt, 'CANCELLED', evidence);
      return finishFailure(opts, scope, fence, attempt,
        timedOut ? 'TIMEOUT' : 'INVALID_CANDIDATE', evidence);
    }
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

  if (a2001Token && (
    !observation.a2001UsageDetailsValid ||
    observation.inputTokens === undefined || observation.outputTokens === undefined ||
    observation.inputTokens !== a2001InputTokens ||
    observation.a2001UsageTotal !== observation.inputTokens + observation.outputTokens ||
    observation.outputTokens > A2001_BUDGET_CONSTRAINTS.wireMaxCompletionTokens ||
    !opts.estimate ||
    observation.inputTokens * A2001_BUDGET_CONSTRAINTS.inputMicroCnyPerToken +
      observation.outputTokens * A2001_BUDGET_CONSTRAINTS.outputMicroCnyPerToken >
      Math.round(opts.estimate.amount * 1_000_000)
  )) {
    const measured = measuredFromUsage(observation.inputTokens, observation.outputTokens);
    return finishFailure(opts, scope, fence, attempt, 'INVALID_CANDIDATE', {
      responseObserved: true,
      startedAt,
      ...(measured ? { measuredTokens: measured } : {}),
    });
  }

  const validation = a2001Token
    ? validateA2001Candidate(
        observation.rawOutput,
        opts.request.sources,
        observation.rawResponseText,
      )
    : validateTaskCandidate(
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

/** Named A2001 entry requiring S1 Prepared and a one-time S2 measurement proof. */
export async function executeA2001TaskCandidate(
  opts: A2001BoundedTaskExecution,
): Promise<TaskExecutionResult> {
  return executeTaskCandidate({
    ...opts,
    createModel: () => {
      throw new Error('A2001 seam uses its pinned OpenAI-compatible adapter exclusively');
    },
    prompt: '',
    vocabulary: {
      actions: [],
      riskLevels: [],
      signals: [],
      evidence: [],
      responseModes: [],
    },
  });
}
