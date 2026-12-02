import { createHash } from 'node:crypto';

const taskRoles = [
  'consultation_high_impact', 'consultation_normal', 'bounded_decision',
  'background_extract', 'memory_extract', 'risk_review', 'rag_query',
] as const;

const evidenceKinds = [
  'PIN', 'CAPABILITIES', 'TASK_EVAL', 'TERMS', 'REGION', 'PRICE', 'USE_POLICY',
  'EXTERNAL_AI_DATA_POLICY', 'RAG_GOLD', 'RAG_ROUTE', 'EMBEDDING_PIN', 'RERANKER_PIN',
  'FALLBACK_POLICY',
] as const;

export type TaskRole = (typeof taskRoles)[number];
export type EvidenceKind = (typeof evidenceKinds)[number];
export type FallbackPolicy = 'NONE' | 'APPROVED_MODEL_ONLY';

export type EvidenceRef = Readonly<{ kind: EvidenceKind; id: string; version: string }>;

export type ContextBudget = Readonly<{
  max_context_tokens: number;
  reserved_output_tokens: number;
  memory_budget: number;
  rag_budget: number;
  recent_conversation_budget: number;
}>;

export type EstimatedCostLimit = Readonly<{ amount: number; currency: string; unit: string }>;

export type OperationalBudget = Readonly<{
  max_foreground_calls: number;
  max_retries: number;
  per_call_timeout_ms: number;
  chain_deadline_ms: number;
  max_input_tokens: number;
  max_output_tokens: number;
  estimated_cost_limit: EstimatedCostLimit;
}>;

export type ModelRoute = Readonly<{
  taskRole: TaskRole;
  provider: string;
  modelId: string;
  modelVersionOrRevision: string;
  region: string;
  structuredOutput: boolean;
  streaming: boolean;
  toolCalling: boolean;
  timeoutMs: number;
  maxTokens: number;
  priceVersion: string;
  evalVersion: string;
  routeVersion: string;
  fallbackPolicy: FallbackPolicy;
  contextBudget: ContextBudget;
  operationalBudget: OperationalBudget;
  evidenceRefs: readonly EvidenceRef[];
  alternateRouteVersions: readonly string[];
}>;

export type ModelRouteNormalization =
  | Readonly<{ status: 'VALID'; route: ModelRoute }>
  | Readonly<{ status: 'REFUSED'; reason: 'ROUTE_INVALID' | 'VERSION_MISMATCH' }>;

const routeKeys = [
  'taskRole', 'provider', 'modelId', 'modelVersionOrRevision', 'region', 'structuredOutput',
  'streaming', 'toolCalling', 'timeoutMs', 'maxTokens', 'priceVersion', 'evalVersion', 'routeVersion',
  'fallbackPolicy', 'contextBudget', 'operationalBudget', 'evidenceRefs', 'alternateRouteVersions',
] as const satisfies readonly (keyof ModelRoute)[];

const contextKeys = [
  'max_context_tokens', 'reserved_output_tokens', 'memory_budget', 'rag_budget', 'recent_conversation_budget',
] as const satisfies readonly (keyof ContextBudget)[];

const operationalKeys = [
  'max_foreground_calls', 'max_retries', 'per_call_timeout_ms', 'chain_deadline_ms',
  'max_input_tokens', 'max_output_tokens', 'estimated_cost_limit',
] as const satisfies readonly (keyof OperationalBudget)[];

const evidenceRefKeys = ['kind', 'id', 'version'] as const;
const costLimitKeys = ['amount', 'currency', 'unit'] as const;

function readOwnData(object: object, key: PropertyKey): PropertyDescriptor | undefined {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  return descriptor?.enumerable && Object.hasOwn(descriptor, 'value') ? descriptor : undefined;
}

export function readExactRecord<Key extends string>(
  input: unknown,
  keys: readonly Key[],
): Record<Key, unknown> | undefined {
  if (typeof input !== 'object' || input === null) return undefined;

  try {
    const prototype: unknown = Object.getPrototypeOf(input);
    if ((prototype !== Object.prototype && prototype !== null) || Reflect.ownKeys(input).length !== keys.length) {
      return undefined;
    }

    const record = Object.create(null) as Record<Key, unknown>;
    for (const key of keys) {
      const descriptor = readOwnData(input, key);
      if (!descriptor) return undefined;
      record[key] = descriptor.value;
    }
    return record;
  } catch {
    // Reflection can throw on exotic objects. Treat unreadable metadata as malformed.
    return undefined;
  }
}

export function readDenseArray(input: unknown): unknown[] | undefined {
  try {
    if (!Array.isArray(input) || Object.getPrototypeOf(input) !== Array.prototype) return undefined;

    const lengthDescriptor = Object.getOwnPropertyDescriptor(input, 'length');
    const length: unknown = lengthDescriptor && Object.hasOwn(lengthDescriptor, 'value')
      ? lengthDescriptor.value
      : undefined;
    if (!isIntegerAtLeast(length, 0) || Reflect.ownKeys(input).length !== length + 1) return undefined;

    const items: unknown[] = [];
    for (let index = 0; index < length; index++) {
      const descriptor = readOwnData(input, String(index));
      if (!descriptor) return undefined;
      items.push(descriptor.value);
    }
    return items;
  } catch {
    return undefined;
  }
}

export function isTaskRole(value: unknown): value is TaskRole {
  return typeof value === 'string' && (taskRoles as readonly string[]).includes(value);
}

function isEvidenceKind(value: unknown): value is EvidenceKind {
  return typeof value === 'string' && (evidenceKinds as readonly string[]).includes(value);
}

export function isSafeIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value);
}

function isFloatingIdentifier(value: string): boolean {
  return /(?:^|[._:/@-])(?:latest|default|current|auto)$/i.test(value) ||
    /^(?:unknown|unversioned|unpinned)$/i.test(value);
}

export function isPinnedModelIdentifier(value: unknown): value is string {
  // Provider namespaces, revisions and resource identifiers may contain separators.
  return typeof value === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9._-]*(?:[:/@][A-Za-z0-9][A-Za-z0-9._-]*)*$/.test(value) &&
    !/^(?:https?|wss?|ftp|file|data|ssh):/i.test(value) &&
    !isFloatingIdentifier(value);
}

function isStableIdentifier(value: unknown): value is string {
  return isSafeIdentifier(value) && !isFloatingIdentifier(value);
}

export function isRouteVersion(value: unknown): value is string {
  return typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value);
}

function isIntegerAtLeast(value: unknown, minimum: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && !Object.is(value, -0);
}

export function normalizeEstimatedCostLimit(input: unknown): EstimatedCostLimit | undefined {
  const cost = readExactRecord(input, costLimitKeys);
  if (!cost) return undefined;
  const { amount, currency, unit } = cost;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || Object.is(amount, -0) ||
    !isStableIdentifier(currency) || !isStableIdentifier(unit)) {
    return undefined;
  }
  return Object.freeze({ amount, currency, unit });
}

export function normalizeOperationalBudget(input: unknown): OperationalBudget | undefined {
  const budget = readExactRecord(input, operationalKeys);
  if (!budget) return undefined;
  const {
    max_foreground_calls, max_retries, per_call_timeout_ms, chain_deadline_ms,
    max_input_tokens, max_output_tokens, estimated_cost_limit,
  } = budget;
  const costLimit = normalizeEstimatedCostLimit(estimated_cost_limit);
  if (!isIntegerAtLeast(max_foreground_calls, 0) || !isIntegerAtLeast(max_retries, 0) ||
    !isIntegerAtLeast(per_call_timeout_ms, 1) || !isIntegerAtLeast(chain_deadline_ms, 1) ||
    !isIntegerAtLeast(max_input_tokens, 1) || !isIntegerAtLeast(max_output_tokens, 1) ||
    per_call_timeout_ms > chain_deadline_ms || !costLimit) {
    return undefined;
  }
  return Object.freeze({
    max_foreground_calls, max_retries, per_call_timeout_ms, chain_deadline_ms,
    max_input_tokens, max_output_tokens, estimated_cost_limit: costLimit,
  });
}

function normalizeContextBudget(input: unknown, operationalBudget: OperationalBudget): ContextBudget | undefined {
  const budget = readExactRecord(input, contextKeys);
  if (!budget) return undefined;
  const { max_context_tokens, reserved_output_tokens, memory_budget, rag_budget, recent_conversation_budget } = budget;
  if (!isIntegerAtLeast(max_context_tokens, 1) || !isIntegerAtLeast(reserved_output_tokens, 1) ||
    !isIntegerAtLeast(memory_budget, 0) || !isIntegerAtLeast(rag_budget, 0) ||
    !isIntegerAtLeast(recent_conversation_budget, 0) || reserved_output_tokens >= max_context_tokens) {
    return undefined;
  }

  const sourceBudget = memory_budget + rag_budget + recent_conversation_budget;
  if (!Number.isSafeInteger(sourceBudget) || sourceBudget > operationalBudget.max_input_tokens ||
    operationalBudget.max_input_tokens > max_context_tokens - reserved_output_tokens ||
    operationalBudget.max_output_tokens > reserved_output_tokens) {
    return undefined;
  }
  return Object.freeze({ max_context_tokens, reserved_output_tokens, memory_budget, rag_budget, recent_conversation_budget });
}

function satisfiesRoleBudget(role: TaskRole, budget: OperationalBudget): boolean {
  if (role === 'background_extract' || role === 'memory_extract') return budget.max_foreground_calls === 0;

  // Shared roles can be used in either foreground path. Intended use determines the chain cap.
  const callLimit = role === 'consultation_normal' ? 2 : 3;
  return budget.max_foreground_calls <= callLimit && budget.max_retries <= 1;
}

export function normalizeEvidenceRef(input: unknown): EvidenceRef | undefined {
  const ref = readExactRecord(input, evidenceRefKeys);
  if (!ref) return undefined;
  const { kind, id, version } = ref;
  if (!isEvidenceKind(kind) || !isSafeIdentifier(id) || !isStableIdentifier(version)) return undefined;
  return Object.freeze({ kind, id, version });
}

function compareLexically(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function compareRefs(left: EvidenceRef, right: EvidenceRef): number {
  return compareLexically(left.kind, right.kind) ||
    compareLexically(left.id, right.id) ||
    compareLexically(left.version, right.version);
}

function normalizeEvidenceRefs(input: unknown): readonly EvidenceRef[] | undefined {
  const items = readDenseArray(input);
  if (!items) return undefined;

  const refs: EvidenceRef[] = [];
  for (const item of items) {
    const ref = normalizeEvidenceRef(item);
    if (!ref) return undefined;
    refs.push(ref);
  }
  refs.sort(compareRefs);
  if (refs.some((ref, index) => index > 0 && compareRefs(refs[index - 1]!, ref) === 0)) return undefined;
  return Object.freeze(refs);
}

function normalizeAlternateVersions(input: unknown): readonly string[] | undefined {
  const items = readDenseArray(input);
  if (!items || !items.every(isRouteVersion) || new Set(items).size !== items.length) return undefined;
  return Object.freeze(items.sort(compareLexically));
}

function canonicalVersion(route: ModelRoute): string {
  const context = route.contextBudget;
  const budget = route.operationalBudget;
  const cost = budget.estimated_cost_limit;
  const tuple = [
    'task-model-route/v1', route.taskRole, route.provider, route.modelId, route.modelVersionOrRevision,
    route.region, route.structuredOutput, route.streaming, route.toolCalling, route.timeoutMs,
    route.maxTokens, route.priceVersion, route.evalVersion, route.fallbackPolicy,
    [context.max_context_tokens, context.reserved_output_tokens, context.memory_budget,
      context.rag_budget, context.recent_conversation_budget],
    [budget.max_foreground_calls, budget.max_retries, budget.per_call_timeout_ms, budget.chain_deadline_ms,
      budget.max_input_tokens, budget.max_output_tokens, [cost.amount, cost.currency, cost.unit]],
    route.evidenceRefs.map(({ kind, id, version }) => [kind, id, version]),
    route.alternateRouteVersions,
  ];
  return 'sha256:' + createHash('sha256').update(JSON.stringify(tuple), 'utf8').digest('hex');
}

function readModelRoute(input: unknown): ModelRoute | undefined {
  const route = readExactRecord(input, routeKeys);
  if (!route) return undefined;
  const {
    taskRole, provider, modelId, modelVersionOrRevision, region, structuredOutput, streaming, toolCalling,
    timeoutMs, maxTokens, priceVersion, evalVersion, routeVersion, fallbackPolicy,
  } = route;
  if (!isTaskRole(taskRole) || !isSafeIdentifier(provider) || !isPinnedModelIdentifier(modelId) ||
    !isPinnedModelIdentifier(modelVersionOrRevision) || !isSafeIdentifier(region) ||
    typeof structuredOutput !== 'boolean' || typeof streaming !== 'boolean' || typeof toolCalling !== 'boolean' ||
    !isStableIdentifier(priceVersion) || !isStableIdentifier(evalVersion) || !isRouteVersion(routeVersion) ||
    (fallbackPolicy !== 'NONE' && fallbackPolicy !== 'APPROVED_MODEL_ONLY')) {
    return undefined;
  }

  const operationalBudget = normalizeOperationalBudget(route.operationalBudget);
  if (!operationalBudget || !satisfiesRoleBudget(taskRole, operationalBudget) ||
    timeoutMs !== operationalBudget.per_call_timeout_ms || maxTokens !== operationalBudget.max_output_tokens) {
    return undefined;
  }
  const contextBudget = normalizeContextBudget(route.contextBudget, operationalBudget);
  const evidenceRefs = normalizeEvidenceRefs(route.evidenceRefs);
  const alternateRouteVersions = normalizeAlternateVersions(route.alternateRouteVersions);
  if (!contextBudget || !evidenceRefs || !alternateRouteVersions) return undefined;

  return Object.freeze({
    taskRole, provider, modelId, modelVersionOrRevision, region, structuredOutput, streaming, toolCalling,
    timeoutMs, maxTokens, priceVersion, evalVersion, routeVersion, fallbackPolicy,
    contextBudget, operationalBudget, evidenceRefs, alternateRouteVersions,
  });
}

const invalidRoute = Object.freeze({ status: 'REFUSED', reason: 'ROUTE_INVALID' } as const);
const versionMismatch = Object.freeze({ status: 'REFUSED', reason: 'VERSION_MISMATCH' } as const);

export function normalizeModelRoute(input: unknown): ModelRouteNormalization {
  const route = readModelRoute(input);
  if (!route) return invalidRoute;
  if (canonicalVersion(route) !== route.routeVersion) return versionMismatch;
  return Object.freeze({ status: 'VALID', route });
}
