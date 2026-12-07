import type { EvidenceRef, ModelRoute } from './contracts.js';
import { compareTaskModelFallback, compareTaskModelRoute } from './resolve.js';
import type { RouteRefusal, TaskModelFallbackRequest, TaskModelRouteRequest } from './resolve.js';

export type { ContextBudget, EstimatedCostLimit, ModelRoute, OperationalBudget, TaskRole } from './contracts.js';
export type { RouteRefusal, RouteRefusalReason, TaskModelFallbackRequest, TaskModelRouteRequest } from './resolve.js';

export type TaskModelRouteResult = Readonly<{ status: 'ELIGIBLE'; route: ModelRoute }> | RouteRefusal;

const A2001_ROUTE_VERSION = 'sha256:603267baa58ced225304cf6fb7a3da37dfe586d0c88113d4b3e3e2c9c28ea8e9';
const A2001_EVAL_VERSION = 'a2001-reply-intent-task-content-v3';
const A2001_PRICE_VERSION = 'a2001-bailian-price-2026-12-02';
const A2001_TERMS_VERSION = 'a2001-bailian-terms-2026-12-02';
const A2001_POLICY_VERSION = 'a2001-controlled-eval-policy-v1';
const A2001_PURPOSE = 'a2001_reply_intent';
const A2001_VALID_FROM = 1796601600000;
const A2001_VALID_UNTIL = 1804377600000;
const A2001_COST_LIMIT = Object.freeze({ amount: 0.013, currency: 'CNY', unit: 'per_call' });
const A2001_PURPOSES = Object.freeze([A2001_PURPOSE]);
const A2001_DATA_CLASSES = Object.freeze(['SYNTHETIC']);
const A2001_ALLOWED_FIELDS: readonly string[] = Object.freeze([]);

const a2001BoundedDecisionRoute: ModelRoute = Object.freeze({
  taskRole: 'bounded_decision',
  provider: 'bailian',
  modelId: 'deepseek-v4.1-flash-1017',
  modelVersionOrRevision: 'deepseek-v4.1-flash-1017',
  region: 'cn-beijing',
  structuredOutput: true,
  streaming: false,
  toolCalling: false,
  timeoutMs: 60000,
  maxTokens: 512,
  priceVersion: A2001_PRICE_VERSION,
  evalVersion: A2001_EVAL_VERSION,
  routeVersion: A2001_ROUTE_VERSION,
  fallbackPolicy: 'NONE',
  contextBudget: Object.freeze({
    max_context_tokens: 4608,
    reserved_output_tokens: 512,
    memory_budget: 0,
    rag_budget: 0,
    recent_conversation_budget: 0,
  }),
  operationalBudget: Object.freeze({
    max_foreground_calls: 1,
    max_retries: 0,
    per_call_timeout_ms: 60000,
    chain_deadline_ms: 1800000,
    max_input_tokens: 4096,
    max_output_tokens: 512,
    estimated_cost_limit: A2001_COST_LIMIT,
  }),
  evidenceRefs: Object.freeze([
    Object.freeze({ kind: 'CAPABILITIES', id: 'a2001-bailian-capabilities-20261207', version: 'v1' }),
    Object.freeze({ kind: 'PIN', id: 'a2001-bailian-pin-20261207', version: 'v1' }),
    Object.freeze({ kind: 'PRICE', id: 'a2001-bailian-price-20261207', version: A2001_PRICE_VERSION }),
    Object.freeze({ kind: 'REGION', id: 'a2001-bailian-region-20261207', version: 'v1' }),
    Object.freeze({ kind: 'TASK_EVAL', id: 'a2001-bailian-task-eval-20261207', version: 'v1' }),
    Object.freeze({ kind: 'TERMS', id: 'a2001-bailian-terms-20261207', version: A2001_TERMS_VERSION }),
    Object.freeze({ kind: 'USE_POLICY', id: 'a2001-controlled-eval-use-policy-20261207', version: A2001_POLICY_VERSION }),
  ] satisfies EvidenceRef[]),
  alternateRouteVersions: Object.freeze([]),
});

const a2001Evidence = Object.freeze([
  {
    kind: 'CAPABILITIES', id: 'a2001-bailian-capabilities-20261207', version: 'v1',
    source: 'ACTUAL', status: 'CURRENT', validFrom: A2001_VALID_FROM, validUntil: A2001_VALID_UNTIL,
    routeVersion: A2001_ROUTE_VERSION, taskRole: 'bounded_decision', provider: 'bailian',
    modelId: 'deepseek-v4.1-flash-1017', modelVersionOrRevision: 'deepseek-v4.1-flash-1017', region: 'cn-beijing',
    scope: Object.freeze({ measured: true, structuredOutput: true, streaming: false, toolCalling: false }),
  },
  {
    kind: 'PIN', id: 'a2001-bailian-pin-20261207', version: 'v1',
    source: 'ACTUAL', status: 'CURRENT', validFrom: A2001_VALID_FROM, validUntil: A2001_VALID_UNTIL,
    routeVersion: A2001_ROUTE_VERSION, taskRole: 'bounded_decision', provider: 'bailian',
    modelId: 'deepseek-v4.1-flash-1017', modelVersionOrRevision: 'deepseek-v4.1-flash-1017', region: 'cn-beijing',
    scope: Object.freeze({ immutable: true }),
  },
  {
    kind: 'PRICE', id: 'a2001-bailian-price-20261207', version: A2001_PRICE_VERSION,
    source: 'ACTUAL', status: 'CURRENT', validFrom: A2001_VALID_FROM, validUntil: A2001_VALID_UNTIL,
    routeVersion: A2001_ROUTE_VERSION, taskRole: 'bounded_decision', provider: 'bailian',
    modelId: 'deepseek-v4.1-flash-1017', modelVersionOrRevision: 'deepseek-v4.1-flash-1017', region: 'cn-beijing',
    scope: Object.freeze({ priceVersion: A2001_PRICE_VERSION, estimatedCostLimit: A2001_COST_LIMIT }),
  },
  {
    kind: 'REGION', id: 'a2001-bailian-region-20261207', version: 'v1',
    source: 'ACTUAL', status: 'CURRENT', validFrom: A2001_VALID_FROM, validUntil: A2001_VALID_UNTIL,
    routeVersion: A2001_ROUTE_VERSION, taskRole: 'bounded_decision', provider: 'bailian',
    modelId: 'deepseek-v4.1-flash-1017', modelVersionOrRevision: 'deepseek-v4.1-flash-1017', region: 'cn-beijing',
    scope: Object.freeze({ permitted: true }),
  },
  {
    kind: 'TASK_EVAL', id: 'a2001-bailian-task-eval-20261207', version: 'v1',
    source: 'ACTUAL', status: 'CURRENT', validFrom: A2001_VALID_FROM, validUntil: A2001_VALID_UNTIL,
    routeVersion: A2001_ROUTE_VERSION, taskRole: 'bounded_decision', provider: 'bailian',
    modelId: 'deepseek-v4.1-flash-1017', modelVersionOrRevision: 'deepseek-v4.1-flash-1017', region: 'cn-beijing',
    scope: Object.freeze({ evalVersion: A2001_EVAL_VERSION, evaluation: 'XIAOSHUYIN_TASK', passed: true }),
  },
  {
    kind: 'TERMS', id: 'a2001-bailian-terms-20261207', version: A2001_TERMS_VERSION,
    source: 'ACTUAL', status: 'CURRENT', validFrom: A2001_VALID_FROM, validUntil: A2001_VALID_UNTIL,
    routeVersion: A2001_ROUTE_VERSION, taskRole: 'bounded_decision', provider: 'bailian',
    modelId: 'deepseek-v4.1-flash-1017', modelVersionOrRevision: 'deepseek-v4.1-flash-1017', region: 'cn-beijing',
    scope: Object.freeze({
      purposes: A2001_PURPOSES, dataClasses: A2001_DATA_CLASSES, allowedFieldIds: A2001_ALLOWED_FIELDS,
      externalProcessing: true, termsVersion: A2001_TERMS_VERSION,
    }),
  },
  {
    kind: 'USE_POLICY', id: 'a2001-controlled-eval-use-policy-20261207', version: A2001_POLICY_VERSION,
    source: 'ACTUAL', status: 'CURRENT', validFrom: A2001_VALID_FROM, validUntil: A2001_VALID_UNTIL,
    routeVersion: A2001_ROUTE_VERSION, taskRole: 'bounded_decision', provider: 'bailian',
    modelId: 'deepseek-v4.1-flash-1017', modelVersionOrRevision: 'deepseek-v4.1-flash-1017', region: 'cn-beijing',
    scope: Object.freeze({
      purposes: A2001_PURPOSES, dataClasses: A2001_DATA_CLASSES, allowedFieldIds: A2001_ALLOWED_FIELDS,
      externalProcessing: true, policyVersion: A2001_POLICY_VERSION,
    }),
  },
]);

const productionSnapshot = Object.freeze({
  primaryRoutes: Object.freeze([a2001BoundedDecisionRoute]),
  alternateRoutes: Object.freeze([]),
  evidence: a2001Evidence,
  evidenceSource: 'ACTUAL' as const,
});

export function resolveTaskModelRoute(request: TaskModelRouteRequest, now: number): TaskModelRouteResult {
  const comparison = compareTaskModelRoute(request, productionSnapshot, now);
  return comparison.status === 'MATCH'
    ? Object.freeze({ status: 'ELIGIBLE' as const, route: comparison.route })
    : comparison;
}

export function resolveTaskModelFallback(request: TaskModelFallbackRequest, now: number): TaskModelRouteResult {
  const comparison = compareTaskModelFallback(request, productionSnapshot, now);
  return comparison.status === 'MATCH'
    ? Object.freeze({ status: 'ELIGIBLE' as const, route: comparison.route })
    : comparison;
}
