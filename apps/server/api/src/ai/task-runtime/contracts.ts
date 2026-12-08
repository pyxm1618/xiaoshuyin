import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { ModelRoute, TaskRole } from '../task-model-registry/index.js';

const taskRoles = {
  consultation_high_impact: true, consultation_normal: true, bounded_decision: true,
  background_extract: true, memory_extract: true, risk_review: true, rag_query: true,
} as const satisfies Record<TaskRole, true>;

const authorityId = z.string().max(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/)
  .refine(value => !['UNKNOWN', 'UNAVAILABLE', 'NOT_APPLICABLE'].includes(value.toUpperCase()));
// A1 bounds stored pin metadata at 512 ASCII characters. Slice 28 defines the
// grammar without a length ceiling. Never rewrite a pin to fit.
const modelPin = z.string().max(512)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*(?:[:/@][A-Za-z0-9][A-Za-z0-9._-]*)*$/)
  .refine(value => !/^(?:https?|wss?|ftp|file|data|ssh):/i.test(value) &&
    !/(?:^|[._:/@-])(?:latest|default|current|auto)$/i.test(value) &&
    !/^(?:unknown|unversioned|unpinned)$/i.test(value));
const revision = z.int().min(1).max(2_147_483_647);

export const taskSourceRef = z.strictObject({ id: authorityId, version: authorityId }).readonly();
const sources = z.array(taskSourceRef).max(64)
  .refine(refs => new Set(refs.map(ref => ref.id)).size === refs.length)
  .readonly();

const taskRequest = z.strictObject({
  runId: z.uuid(),
  messageId: z.uuid(),
  actorAccountId: z.uuid(),
  actorPersonId: z.uuid(),
  familyId: z.uuid(),
  caseId: z.uuid(),
  purpose: z.literal('FAMILY_MANAGEMENT'),
  taskName: z.enum([
    'extract_evidence', 'draft_problem_formulation', 'explain_formulation',
    'propose_plan', 'roleplay_child', 'support_execution_obstacle',
    'review_execution', 'extract_memory_candidate', 'risk_review', 'generate_response',
  ]),
  taskRole: z.enum(Object.keys(taskRoles) as TaskRole[]),
  taskOwnerVersion: authorityId,
  sessionEpoch: z.int().nonnegative(),
  sessionExpiresAt: z.iso.datetime(),
  caseVersion: revision,
  inputRevision: revision,
  contextRevision: authorityId,
  authorizationVersion: authorityId,
  policyVersion: authorityId,
  scenePackageVersion: authorityId,
  promptVersion: authorityId,
  modelRouteVersion: authorityId,
  consentVersion: authorityId,
  safetyVersion: authorityId,
  complianceVersion: authorityId,
  provider: authorityId,
  modelId: modelPin,
  modelRevision: modelPin,
  sources,
}).readonly();

export type AiTaskRequest = z.infer<typeof taskRequest>;
export type TaskSourceRef = z.infer<typeof taskSourceRef>;

export type AiTaskResult<Candidate> = Readonly<{
  runId: string;
  candidate: Candidate;
  provider: string;
  modelId: string;
  modelRevision: string;
  sourceRefs: readonly TaskSourceRef[];
  startedAt: string;
  completedAt: string;
  confidence?: number;
}>;

type TaskBinding =
  | { status: 'CURRENT'; request: AiTaskRequest }
  | { status: 'STALE' | 'UNKNOWN' };

/** Compare minimal metadata supplied by trusted owners without reporting rejected values. */
export function bindTaskRequest(proposed: unknown, currentOwnerBinding: unknown, nowMs: number): TaskBinding {
  const proposedRequest = taskRequest.safeParse(proposed);
  const current = taskRequest.safeParse(currentOwnerBinding);
  if (!proposedRequest.success || !current.success || !Number.isSafeInteger(nowMs) || nowMs < 0) {
    return { status: 'UNKNOWN' };
  }

  const { sources: proposedSources, ...proposedAuthority } = proposedRequest.data;
  const { sources: currentSources, ...currentAuthority } = current.data;
  const currentVersions = new Map(currentSources.map(ref => [ref.id, ref.version]));
  if (
    Date.parse(current.data.sessionExpiresAt) <= nowMs ||
    !isDeepStrictEqual(proposedAuthority, currentAuthority) ||
    proposedSources.length !== currentVersions.size ||
    proposedSources.some(ref => currentVersions.get(ref.id) !== ref.version)
  ) {
    return { status: 'STALE' };
  }
  return { status: 'CURRENT', request: current.data };
}

export function compareTaskRequest(proposed: unknown, currentOwnerBinding: unknown, nowMs: number) {
  return bindTaskRequest(proposed, currentOwnerBinding, nowMs).status;
}

export const A2001_SEAM_VERSIONS = Object.freeze({
  seamVersion: 'a2001-v31-exact-dispatch-seam-v1',
  routeVersion: 'sha256:603267baa58ced225304cf6fb7a3da37dfe586d0c88113d4b3e3e2c9c28ea8e9',
  provider: 'bailian',
  region: 'cn-beijing',
  modelId: 'deepseek-v4.1-flash-1017',
  modelRevision: 'deepseek-v4.1-flash-1017',
  taskContractVersion: 'a2001-reply-intent-task-content-v3',
  sourcePolicyVersion: 'a2001-reply-intent-sources-content-v3',
  priceVersion: 'a2001-bailian-price-2026-12-02',
  serializerIdentity: 'ai@7.1.1+@ai-sdk/openai-compatible@3.0.100:bailian-nonthinking-strict-json-schema-v3.1',
  counterIdentity: 'slice28-bound-counter-v1',
  tokenizerRevision: 'deepseek-ai/DeepSeek-V4.1-Flash-1017@08c8657f02291e11b6f6b63e0e16014f8e748518',
  encodingSha256: '13231c592e958fb39e2af6001dae69d90e7a36b265702b9b390236fb387599e2',
  tokenizerSha256: 'c90dfa01249db1be4245780a052ede752e1361c612ac6d08e2bdada7d599476b',
  promptSha256: '34a4032f91c44ff9452ecde6f086d80b81b598056367670f0da5ed33b1d37b5e',
  generationSchemaSha256: '3ece4c62fa88d902a009b8d717ae478343e8d254d7ae48a5e1235cc64512078b',
  acceptanceSchemaSha256: '33c03f391bc07b98436371ddd90e85c919096cbf8b4cd6e3992b3d600572121e',
} as const);

export const A2001_BUDGET_CONSTRAINTS = Object.freeze({
  maxContextTokens: 4608,
  reservedOutputTokens: 512,
  maxInputTokens: 4096,
  wireMaxCompletionTokens: 502,
  systemCap: 1024,
  overheadCap: 64,
  sourceCaps: Object.freeze({
    current_question: 64,
    current_answer: 3072,
    reply_to_repeat: 256,
  }),
  maxForegroundCalls: 1,
  maxRetries: 0,
  perCallTimeoutMs: 60_000,
  chainDeadlineMs: 1_800_000,
  inputMicroCnyPerToken: 2,
  outputMicroCnyPerToken: 8,
  costLimit: Object.freeze({ amount: 0.013, currency: 'CNY', unit: 'per_call' }),
} as const);

const A2001_SOURCE_ROLES = ['current_question', 'current_answer', 'reply_to_repeat'] as const;
const FRAMING_CONTROL_MARKERS = ['<｜', '</think>', '<think>', '<｜DSML｜'] as const;

export type A2001SourceRole = (typeof A2001_SOURCE_ROLES)[number];

export type A2001ModelSource = Readonly<{
  role: A2001SourceRole;
  id: string;
  version: string;
  body: string;
}>;

export type A2001SourceAttribution = Readonly<{
  role: A2001SourceRole;
  id: string;
  version: string;
  bodySha256: string;
}>;

export type A2001BindingMetadata = Readonly<{
  provider: string;
  region: string;
  modelId: string;
  modelRevision: string;
  routeVersion: string;
  taskContractVersion: string;
  sourcePolicyVersion: string;
  promptVersion: string;
  promptSha256: string;
  generationSchemaSha256: string;
  acceptanceSchemaSha256: string;
  sessionExpiresAt: string;
  caseVersion: number;
  inputRevision: number;
  contextRevision: string;
  sources: readonly TaskSourceRef[];
}>;

export type PreparedA2001Request = Readonly<{
  seamVersion: typeof A2001_SEAM_VERSIONS.seamVersion;
  serializerIdentity: typeof A2001_SEAM_VERSIONS.serializerIdentity;
  requestBody: string;
  byteLength: number;
  bodySha256: string;
  endpoint: string;
  wireOutputCap: number;
  reservedOutputTokens: number;
  sourceAttribution: readonly A2001SourceAttribution[];
  bindings: A2001BindingMetadata;
}>;

export type A2001TokenPartition = Readonly<{
  system: number;
  framing: number;
  crossBoundary: number;
  current_question: number;
  current_answer: number;
  reply_to_repeat: number;
}>;

export type A2001SourceCapCharges = Readonly<{
  current_question: number;
  current_answer: number;
  reply_to_repeat: number;
}>;

export type A2001ExactMeasurement = Readonly<{
  seamVersion: typeof A2001_SEAM_VERSIONS.seamVersion;
  bodySha256: string;
  byteLength: number;
  serializerIdentity: string;
  counterIdentity: string;
  tokenizerRevision: string;
  encodingSha256: string;
  tokenizerSha256: string;
  inputTokens: number;
  partition: A2001TokenPartition;
  sourceCapCharges: A2001SourceCapCharges;
  bindings: A2001BindingMetadata;
}>;

const a2001ModelSourceSchema = z.strictObject({
  role: z.enum(A2001_SOURCE_ROLES),
  id: authorityId,
  version: authorityId,
  body: z.string().min(1),
}).readonly();

const a2001NonNegInt = z.int().nonnegative();
const a2001MeasurementSchema = z.strictObject({
  seamVersion: z.literal(A2001_SEAM_VERSIONS.seamVersion),
  bodySha256: z.string().regex(/^[0-9a-f]{64}$/),
  byteLength: z.int().positive(),
  serializerIdentity: z.literal(A2001_SEAM_VERSIONS.serializerIdentity),
  counterIdentity: z.literal(A2001_SEAM_VERSIONS.counterIdentity),
  tokenizerRevision: z.literal(A2001_SEAM_VERSIONS.tokenizerRevision),
  encodingSha256: z.literal(A2001_SEAM_VERSIONS.encodingSha256),
  tokenizerSha256: z.literal(A2001_SEAM_VERSIONS.tokenizerSha256),
  inputTokens: z.int().positive(),
  partition: z.strictObject({
    system: a2001NonNegInt,
    framing: a2001NonNegInt,
    crossBoundary: a2001NonNegInt,
    current_question: a2001NonNegInt,
    current_answer: a2001NonNegInt,
    reply_to_repeat: a2001NonNegInt,
  }),
  sourceCapCharges: z.strictObject({
    current_question: a2001NonNegInt,
    current_answer: a2001NonNegInt,
    reply_to_repeat: a2001NonNegInt,
  }),
  bindings: z.strictObject({
    provider: z.literal(A2001_SEAM_VERSIONS.provider),
    region: z.literal(A2001_SEAM_VERSIONS.region),
    modelId: z.literal(A2001_SEAM_VERSIONS.modelId),
    modelRevision: z.literal(A2001_SEAM_VERSIONS.modelRevision),
    routeVersion: z.literal(A2001_SEAM_VERSIONS.routeVersion),
    taskContractVersion: z.literal(A2001_SEAM_VERSIONS.taskContractVersion),
    sourcePolicyVersion: z.literal(A2001_SEAM_VERSIONS.sourcePolicyVersion),
    promptVersion: authorityId,
    promptSha256: z.literal(A2001_SEAM_VERSIONS.promptSha256),
    generationSchemaSha256: z.literal(A2001_SEAM_VERSIONS.generationSchemaSha256),
    acceptanceSchemaSha256: z.literal(A2001_SEAM_VERSIONS.acceptanceSchemaSha256),
    sessionExpiresAt: z.iso.datetime(),
    caseVersion: revision,
    inputRevision: revision,
    contextRevision: authorityId,
    sources,
  }),
}).readonly();

function sha256Hex(raw: string | Buffer): string {
  return createHash('sha256').update(raw).digest('hex');
}

export function isA2001Task(request: AiTaskRequest, route: ModelRoute): boolean {
  return (
    route.routeVersion === A2001_SEAM_VERSIONS.routeVersion ||
    request.modelRouteVersion === A2001_SEAM_VERSIONS.routeVersion ||
    route.provider === A2001_SEAM_VERSIONS.provider ||
    request.provider === A2001_SEAM_VERSIONS.provider
  );
}

export function validateA2001OrderedSources(
  orderedSources: unknown,
  requestSources: readonly TaskSourceRef[],
): { status: 'VALID'; sources: readonly A2001ModelSource[]; attribution: readonly A2001SourceAttribution[] } | { status: 'INVALID' } {
  const parsed = z.array(a2001ModelSourceSchema).min(2).max(3).safeParse(orderedSources);
  if (!parsed.success) return { status: 'INVALID' };
  const list = parsed.data;
  if (list.length !== requestSources.length) return { status: 'INVALID' };

  const expectedRoles = A2001_SOURCE_ROLES.slice(0, list.length);
  const seenIds = new Set<string>();
  const attribution: A2001SourceAttribution[] = [];
  for (let idx = 0; idx < list.length; idx++) {
    const src = list[idx]!;
    const reqRef = requestSources[idx]!;
    if (src.role !== expectedRoles[idx]) return { status: 'INVALID' };
    if (src.id !== reqRef.id || src.version !== reqRef.version) return { status: 'INVALID' };
    if (seenIds.has(src.id)) return { status: 'INVALID' };
    seenIds.add(src.id);
    if (FRAMING_CONTROL_MARKERS.some(marker => src.body.includes(marker) || src.id.includes(marker) || src.version.includes(marker))) {
      return { status: 'INVALID' };
    }
    attribution.push(Object.freeze({
      role: src.role,
      id: src.id,
      version: src.version,
      bodySha256: sha256Hex(src.body),
    }));
  }
  return {
    status: 'VALID',
    sources: Object.freeze(list.map(src => Object.freeze({ ...src }))),
    attribution: Object.freeze(attribution),
  };
}

export function verifyA2001RouteAndRequest(request: AiTaskRequest, route: ModelRoute): boolean {
  return (
    request.taskName === 'extract_evidence' &&
    request.taskRole === 'bounded_decision' &&
    request.purpose === 'FAMILY_MANAGEMENT' &&
    request.provider === A2001_SEAM_VERSIONS.provider &&
    request.modelId === A2001_SEAM_VERSIONS.modelId &&
    request.modelRevision === A2001_SEAM_VERSIONS.modelRevision &&
    request.modelRouteVersion === A2001_SEAM_VERSIONS.routeVersion &&
    request.sources.length >= 2 &&
    request.sources.length <= 3 &&
    route.taskRole === 'bounded_decision' &&
    route.provider === A2001_SEAM_VERSIONS.provider &&
    route.modelId === A2001_SEAM_VERSIONS.modelId &&
    route.modelVersionOrRevision === A2001_SEAM_VERSIONS.modelRevision &&
    route.region === A2001_SEAM_VERSIONS.region &&
    route.routeVersion === A2001_SEAM_VERSIONS.routeVersion &&
    route.priceVersion === A2001_SEAM_VERSIONS.priceVersion &&
    route.structuredOutput === true &&
    route.streaming === false &&
    route.toolCalling === false &&
    route.fallbackPolicy === 'NONE' &&
    route.maxTokens === A2001_BUDGET_CONSTRAINTS.reservedOutputTokens &&
    route.timeoutMs === A2001_BUDGET_CONSTRAINTS.perCallTimeoutMs &&
    route.contextBudget.max_context_tokens === A2001_BUDGET_CONSTRAINTS.maxContextTokens &&
    route.contextBudget.reserved_output_tokens === A2001_BUDGET_CONSTRAINTS.reservedOutputTokens &&
    route.contextBudget.memory_budget === 0 &&
    route.contextBudget.rag_budget === 0 &&
    route.contextBudget.recent_conversation_budget === 0 &&
    route.operationalBudget.max_foreground_calls === A2001_BUDGET_CONSTRAINTS.maxForegroundCalls &&
    route.operationalBudget.max_retries === A2001_BUDGET_CONSTRAINTS.maxRetries &&
    route.operationalBudget.per_call_timeout_ms === A2001_BUDGET_CONSTRAINTS.perCallTimeoutMs &&
    route.operationalBudget.chain_deadline_ms === A2001_BUDGET_CONSTRAINTS.chainDeadlineMs &&
    route.operationalBudget.max_input_tokens === A2001_BUDGET_CONSTRAINTS.maxInputTokens &&
    route.operationalBudget.max_output_tokens === A2001_BUDGET_CONSTRAINTS.reservedOutputTokens &&
    route.operationalBudget.estimated_cost_limit.currency === A2001_BUDGET_CONSTRAINTS.costLimit.currency &&
    route.operationalBudget.estimated_cost_limit.unit === A2001_BUDGET_CONSTRAINTS.costLimit.unit &&
    route.operationalBudget.estimated_cost_limit.amount === A2001_BUDGET_CONSTRAINTS.costLimit.amount
  );
}

export function verifyA2001ExactMeasurement(
  prepared: PreparedA2001Request,
  measurement: unknown,
  request: AiTaskRequest,
  route: ModelRoute,
): { status: 'VALID'; measurement: A2001ExactMeasurement } | { status: 'REFUSED'; reason: string } {
  if (!verifyA2001RouteAndRequest(request, route)) {
    return { status: 'REFUSED', reason: 'A2001_ROUTE_OR_REQUEST_MISMATCH' };
  }
  if (
    prepared.seamVersion !== A2001_SEAM_VERSIONS.seamVersion ||
    prepared.serializerIdentity !== A2001_SEAM_VERSIONS.serializerIdentity ||
    prepared.wireOutputCap !== A2001_BUDGET_CONSTRAINTS.wireMaxCompletionTokens ||
    prepared.reservedOutputTokens !== A2001_BUDGET_CONSTRAINTS.reservedOutputTokens ||
    typeof prepared.requestBody !== 'string' ||
    Buffer.byteLength(prepared.requestBody, 'utf8') !== prepared.byteLength ||
    sha256Hex(prepared.requestBody) !== prepared.bodySha256
  ) {
    return { status: 'REFUSED', reason: 'A2001_PREPARED_INTEGRITY_MISMATCH' };
  }

  const parsed = a2001MeasurementSchema.safeParse(measurement);
  if (!parsed.success) return { status: 'REFUSED', reason: 'A2001_MEASUREMENT_INVALID' };
  const exact = parsed.data;

  if (
    exact.bodySha256 !== prepared.bodySha256 ||
    exact.byteLength !== prepared.byteLength ||
    !isDeepStrictEqual(exact.bindings, prepared.bindings)
  ) {
    return { status: 'REFUSED', reason: 'A2001_MEASUREMENT_BINDING_MISMATCH' };
  }

  const expectedBindings: A2001BindingMetadata = {
    provider: route.provider,
    region: route.region,
    modelId: route.modelId,
    modelRevision: route.modelVersionOrRevision,
    routeVersion: route.routeVersion,
    taskContractVersion: A2001_SEAM_VERSIONS.taskContractVersion,
    sourcePolicyVersion: A2001_SEAM_VERSIONS.sourcePolicyVersion,
    promptVersion: request.promptVersion,
    promptSha256: A2001_SEAM_VERSIONS.promptSha256,
    generationSchemaSha256: A2001_SEAM_VERSIONS.generationSchemaSha256,
    acceptanceSchemaSha256: A2001_SEAM_VERSIONS.acceptanceSchemaSha256,
    sessionExpiresAt: request.sessionExpiresAt,
    caseVersion: request.caseVersion,
    inputRevision: request.inputRevision,
    contextRevision: request.contextRevision,
    sources: request.sources,
  };
  if (!isDeepStrictEqual(prepared.bindings, expectedBindings)) {
    return { status: 'REFUSED', reason: 'A2001_OWNER_BINDING_DRIFT' };
  }

  const partitionSum =
    exact.partition.system +
    exact.partition.framing +
    exact.partition.crossBoundary +
    exact.partition.current_question +
    exact.partition.current_answer +
    exact.partition.reply_to_repeat;
  if (partitionSum !== exact.inputTokens) {
    return { status: 'REFUSED', reason: 'A2001_PARTITION_SUM_MISMATCH' };
  }

  if (
    exact.inputTokens > A2001_BUDGET_CONSTRAINTS.maxInputTokens ||
    exact.inputTokens + A2001_BUDGET_CONSTRAINTS.reservedOutputTokens > A2001_BUDGET_CONSTRAINTS.maxContextTokens ||
    exact.partition.system > A2001_BUDGET_CONSTRAINTS.systemCap ||
    exact.partition.framing + exact.partition.crossBoundary > A2001_BUDGET_CONSTRAINTS.overheadCap ||
    exact.sourceCapCharges.current_question > A2001_BUDGET_CONSTRAINTS.sourceCaps.current_question ||
    exact.sourceCapCharges.current_answer > A2001_BUDGET_CONSTRAINTS.sourceCaps.current_answer ||
    exact.sourceCapCharges.reply_to_repeat > A2001_BUDGET_CONSTRAINTS.sourceCaps.reply_to_repeat
  ) {
    return { status: 'REFUSED', reason: 'A2001_CAP_EXCEEDED' };
  }

  return { status: 'VALID', measurement: exact };
}
