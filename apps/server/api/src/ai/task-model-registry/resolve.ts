import {
  isPinnedModelIdentifier, isRouteVersion, isSafeIdentifier, isTaskRole, normalizeEstimatedCostLimit,
  normalizeEvidenceRef, normalizeModelRoute, normalizeOperationalBudget, readDenseArray, readExactRecord,
} from './contracts.js';
import type { ContextBudget, EvidenceKind, EvidenceRef, ModelRoute, OperationalBudget, TaskRole } from './contracts.js';

const routeRequestKeys = ['taskRole', 'expectedRouteVersion', 'intendedUse'] as const;
const fallbackRequestKeys = [...routeRequestKeys, 'alternateRouteVersion'] as const;
const useKeys = [
  'purpose', 'dataClass', 'externalProcessing', 'requiredCapabilities', 'permittedRegions',
  'policyVersion', 'fieldIds', 'chainConstraints',
] as const;
const capabilityKeys = ['structuredOutput', 'streaming', 'toolCalling'] as const;
const dataClasses = ['SYNTHETIC', 'IRREVERSIBLY_DEIDENTIFIED', 'APPROVED_NON_SENSITIVE', 'REAL_FAMILY', 'REAL_CHILD'] as const;
const baseEvidenceKinds = ['PIN', 'CAPABILITIES', 'TASK_EVAL', 'TERMS', 'REGION', 'PRICE', 'USE_POLICY'] as const;
const ragEvidenceKinds = ['RAG_GOLD', 'RAG_ROUTE', 'EMBEDDING_PIN', 'RERANKER_PIN'] as const;
const factKeys = [
  'kind', 'id', 'version', 'source', 'status', 'validFrom', 'validUntil',
  'routeVersion', 'taskRole', 'provider', 'modelId', 'modelVersionOrRevision', 'region', 'scope',
] as const;
const dataScopeKeys = ['purposes', 'dataClasses', 'allowedFieldIds', 'externalProcessing'] as const;
const ragKeys = ['goldDatasetVersion', 'ragRouteVersion', 'qualification'] as const;

type DataClass = (typeof dataClasses)[number];
type Capabilities = Readonly<Record<(typeof capabilityKeys)[number], boolean>>;
type IntendedUse = Readonly<{
  purpose: string;
  dataClass: DataClass;
  externalProcessing: boolean;
  requiredCapabilities: Capabilities;
  permittedRegions: readonly string[];
  policyVersion: string;
  fieldIds: readonly string[];
  chainConstraints: OperationalBudget;
  externalAiDataPolicyVersion?: string;
}>;

export type RouteRefusalReason =
  | 'INVALID_REQUEST' | 'UNKNOWN_ROLE'
  | 'ROUTE_MISSING' | 'ROUTE_CONFLICT' | 'ROUTE_INVALID' | 'VERSION_MISMATCH'
  | 'EVIDENCE_MISSING' | 'EVIDENCE_INVALID' | 'EVIDENCE_STALE' | 'EVIDENCE_DENIED' | 'EVIDENCE_UNAVAILABLE'
  | 'CONSTRAINT_MISMATCH' | 'FALLBACK_FORBIDDEN';

export type RouteRefusal = Readonly<{ status: 'REFUSED'; reason: RouteRefusalReason }>;
export type TaskModelRouteRequest = Readonly<{ taskRole: TaskRole; expectedRouteVersion: string; intendedUse: IntendedUse }>;
export type TaskModelFallbackRequest = TaskModelRouteRequest & Readonly<{ alternateRouteVersion: string }>;
type RequestValidation<Request> = Readonly<{ status: 'VALID'; request: Request }> | RouteRefusal;
export type RouteComparison = Readonly<{ status: 'MATCH'; route: ModelRoute }> | RouteRefusal;
type EvidenceSource = 'SYNTHETIC' | 'ACTUAL';
type RegistrySnapshot = Readonly<{
  primaryRoutes: unknown;
  alternateRoutes: unknown;
  evidence: unknown;
  evidenceSource: EvidenceSource;
}>;
type DataScope = Readonly<{
  purposes: readonly string[];
  dataClasses: readonly DataClass[];
  allowedFieldIds: readonly string[];
  externalProcessing: boolean;
}>;
type EvidenceScopes = ReadonlyMap<EvidenceKind, unknown>;
type RetrievalPin = Readonly<{ modelId: string; modelVersionOrRevision: string }>;
type RagContext = Readonly<{
  goldDatasetVersion: string;
  ragRouteVersion: string;
  embedding: RetrievalPin;
  reranker?: RetrievalPin;
}>;
type ComparedRoute = Readonly<{ status: 'MATCH'; route: ModelRoute; ragContext: RagContext | null }> | RouteRefusal;

export function refuseRoute(reason: RouteRefusalReason): RouteRefusal {
  return Object.freeze({ status: 'REFUSED', reason });
}

function isDataClass(value: unknown): value is DataClass {
  return typeof value === 'string' && (dataClasses as readonly string[]).includes(value);
}

function isRealData(dataClass: DataClass): boolean {
  return dataClass === 'REAL_FAMILY' || dataClass === 'REAL_CHILD';
}

function isStableVersion(value: unknown): value is string {
  return isSafeIdentifier(value) && isPinnedModelIdentifier(value);
}

function readDistinctList<Item>(input: unknown, isItem: (value: unknown) => value is Item): Item[] | undefined {
  const items = readDenseArray(input);
  return items && items.every(isItem) && new Set(items).size === items.length ? items : undefined;
}

function readIntendedUse(input: unknown): IntendedUse | undefined {
  const explicitPolicy = readExactRecord(input, [...useKeys, 'externalAiDataPolicyVersion']);
  const use = explicitPolicy ?? readExactRecord(input, useKeys);
  if (!use) return undefined;

  const { purpose, dataClass, externalProcessing, policyVersion } = use;
  const externalAiDataPolicyVersion = explicitPolicy?.externalAiDataPolicyVersion;
  const permittedRegions = readDistinctList(use.permittedRegions, isSafeIdentifier);
  const fieldIds = readDistinctList(use.fieldIds, isSafeIdentifier);
  const chainConstraints = normalizeOperationalBudget(use.chainConstraints);
  const capabilities = readExactRecord(use.requiredCapabilities, capabilityKeys);
  if (!isSafeIdentifier(purpose) || !isDataClass(dataClass) || typeof externalProcessing !== 'boolean' ||
    !isStableVersion(policyVersion) || (explicitPolicy && !isStableVersion(externalAiDataPolicyVersion)) ||
    !permittedRegions?.length || !fieldIds || !chainConstraints || !capabilities) {
    return undefined;
  }

  const { structuredOutput, streaming, toolCalling } = capabilities;
  if (typeof structuredOutput !== 'boolean' || typeof streaming !== 'boolean' || typeof toolCalling !== 'boolean') {
    return undefined;
  }
  return {
    purpose, dataClass, externalProcessing, policyVersion, permittedRegions, fieldIds, chainConstraints,
    requiredCapabilities: { structuredOutput, streaming, toolCalling },
    ...(typeof externalAiDataPolicyVersion === 'string' ? { externalAiDataPolicyVersion } : {}),
  };
}

export function validateRouteRequest(input: unknown, fallback: true): RequestValidation<TaskModelFallbackRequest>;
export function validateRouteRequest(input: unknown, fallback?: false): RequestValidation<TaskModelRouteRequest>;
export function validateRouteRequest(input: unknown, fallback = false): RequestValidation<TaskModelRouteRequest> {
  const fallbackRequest = fallback ? readExactRecord(input, fallbackRequestKeys) : undefined;
  const request = fallback ? fallbackRequest : readExactRecord(input, routeRequestKeys);
  if (!request) return refuseRoute('INVALID_REQUEST');

  const { taskRole, expectedRouteVersion } = request;
  const intendedUse = readIntendedUse(request.intendedUse);
  const alternateRouteVersion = fallbackRequest?.alternateRouteVersion;
  if (!isSafeIdentifier(taskRole) || !isRouteVersion(expectedRouteVersion) || !intendedUse ||
    (fallback && !isRouteVersion(alternateRouteVersion))) {
    return refuseRoute('INVALID_REQUEST');
  }
  if (!isTaskRole(taskRole)) return refuseRoute('UNKNOWN_ROLE');
  const validated = {
    taskRole, expectedRouteVersion, intendedUse,
    ...(typeof alternateRouteVersion === 'string' ? { alternateRouteVersion } : {}),
  };
  return { status: 'VALID', request: validated };
}

function readRegistrySnapshot(input: unknown): RegistrySnapshot | undefined {
  const snapshot = readExactRecord(input, ['primaryRoutes', 'alternateRoutes', 'evidence', 'evidenceSource']);
  if (!snapshot || (snapshot.evidenceSource !== 'SYNTHETIC' && snapshot.evidenceSource !== 'ACTUAL')) return undefined;
  return {
    primaryRoutes: snapshot.primaryRoutes,
    alternateRoutes: snapshot.alternateRoutes,
    evidence: snapshot.evidence,
    evidenceSource: snapshot.evidenceSource,
  };
}

function selectOwnValue(input: unknown, key: string): unknown {
  if (typeof input !== 'object' || input === null) return undefined;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    return descriptor?.enumerable && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
  } catch {
    // Unreadable selectors cannot identify a mapping or an evidence fact.
    return undefined;
  }
}

function findPrimaryRoute(
  input: unknown, request: TaskModelRouteRequest,
): Readonly<{ status: 'VALID'; route: ModelRoute }> | RouteRefusal {
  const routes = readDenseArray(input);
  if (!routes) return refuseRoute('ROUTE_INVALID');

  const matching = [];
  for (const route of routes) {
    const role = selectOwnValue(route, 'taskRole');
    if (!isTaskRole(role)) return refuseRoute('ROUTE_INVALID');
    if (role === request.taskRole) matching.push(route);
  }
  if (matching.length === 0) return refuseRoute('ROUTE_MISSING');
  if (matching.length > 1) return refuseRoute('ROUTE_CONFLICT');

  const normalized = normalizeModelRoute(matching[0]);
  if (normalized.status === 'REFUSED') return normalized;
  if (normalized.route.taskRole !== request.taskRole) return refuseRoute('ROUTE_INVALID');
  if (normalized.route.routeVersion !== request.expectedRouteVersion) return refuseRoute('VERSION_MISMATCH');
  return normalized;
}

function findAlternateRoute(
  input: unknown, version: string,
): Readonly<{ status: 'VALID'; route: ModelRoute }> | RouteRefusal {
  const routes = readDenseArray(input);
  if (!routes) return refuseRoute('ROUTE_INVALID');

  const matching = routes.filter(route => selectOwnValue(route, 'routeVersion') === version);
  if (matching.length === 0) return refuseRoute('ROUTE_MISSING');
  if (matching.length > 1) return refuseRoute('ROUTE_CONFLICT');

  const normalized = normalizeModelRoute(matching[0]);
  if (normalized.status === 'REFUSED') return normalized;
  if (normalized.route.routeVersion !== version) return refuseRoute('VERSION_MISMATCH');
  return normalized;
}

function sameRef(left: EvidenceRef | undefined, right: EvidenceRef | undefined): boolean {
  return left !== undefined && right !== undefined &&
    left.kind === right.kind && left.id === right.id && left.version === right.version;
}

function isEpochMillisecond(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && Math.abs(value) <= 8_640_000_000_000_000;
}

function readEvidenceScopes(
  input: unknown, route: ModelRoute, now: number, evidenceSource: EvidenceSource,
): Readonly<{ status: 'CURRENT'; scopes: EvidenceScopes }> | RouteRefusal {
  const evidence = readDenseArray(input);
  if (!evidence || !isEpochMillisecond(now)) return refuseRoute('EVIDENCE_INVALID');

  const scopes = new Map<EvidenceKind, unknown>();
  for (const ref of route.evidenceRefs) {
    const matching = evidence.filter(fact =>
      selectOwnValue(fact, 'kind') === ref.kind && selectOwnValue(fact, 'id') === ref.id &&
      selectOwnValue(fact, 'version') === ref.version);
    if (matching.length === 0) return refuseRoute('EVIDENCE_MISSING');
    if (matching.length > 1) return refuseRoute('EVIDENCE_INVALID');

    const fact = readExactRecord(matching[0], factKeys);
    if (!fact || !sameRef(ref, normalizeEvidenceRef({ kind: fact.kind, id: fact.id, version: fact.version })) ||
      fact.source !== evidenceSource || fact.routeVersion !== route.routeVersion || fact.taskRole !== route.taskRole ||
      fact.provider !== route.provider || fact.modelId !== route.modelId ||
      fact.modelVersionOrRevision !== route.modelVersionOrRevision || fact.region !== route.region ||
      !isEpochMillisecond(fact.validFrom) || !isEpochMillisecond(fact.validUntil) || fact.validFrom >= fact.validUntil) {
      return refuseRoute('EVIDENCE_INVALID');
    }
    switch (fact.status) {
      case 'DENIED':
      case 'REVOKED':
        return refuseRoute('EVIDENCE_DENIED');
      case 'UNAVAILABLE':
      case 'UNKNOWN':
        return refuseRoute('EVIDENCE_UNAVAILABLE');
      case 'STALE':
        return refuseRoute('EVIDENCE_STALE');
      case 'CURRENT':
        if (now < fact.validFrom || now >= fact.validUntil) return refuseRoute('EVIDENCE_STALE');
        scopes.set(ref.kind, fact.scope);
        break;
      default:
        return refuseRoute('EVIDENCE_INVALID');
    }
  }
  return { status: 'CURRENT', scopes };
}

function readDataScope(input: Record<(typeof dataScopeKeys)[number], unknown>): DataScope | undefined {
  const purposes = readDistinctList(input.purposes, isSafeIdentifier);
  const dataClasses = readDistinctList(input.dataClasses, isDataClass);
  const allowedFieldIds = readDistinctList(input.allowedFieldIds, isSafeIdentifier);
  if (!purposes || !dataClasses || !allowedFieldIds || typeof input.externalProcessing !== 'boolean') return undefined;
  return { purposes, dataClasses, allowedFieldIds, externalProcessing: input.externalProcessing };
}

function allowsUse(scope: DataScope, intendedUse: IntendedUse): boolean {
  return scope.purposes.includes(intendedUse.purpose) && scope.dataClasses.includes(intendedUse.dataClass) &&
    (!intendedUse.externalProcessing || scope.externalProcessing) &&
    intendedUse.fieldIds.every(field => scope.allowedFieldIds.includes(field));
}

function hasExactModelEvidence(scopes: EvidenceScopes, route: ModelRoute): boolean {
  const pin = readExactRecord(scopes.get('PIN'), ['immutable']);
  const capabilities = readExactRecord(scopes.get('CAPABILITIES'), [...capabilityKeys, 'measured']);
  const taskEval = readExactRecord(scopes.get('TASK_EVAL'), ['evalVersion', 'evaluation', 'passed']);
  const region = readExactRecord(scopes.get('REGION'), ['permitted']);
  const price = readExactRecord(scopes.get('PRICE'), ['priceVersion', 'estimatedCostLimit']);
  const actualCost = normalizeEstimatedCostLimit(price?.estimatedCostLimit);
  const routeCost = route.operationalBudget.estimated_cost_limit;

  return pin?.immutable === true && capabilities?.measured === true &&
    capabilityKeys.every(key => capabilities[key] === route[key]) &&
    taskEval?.evalVersion === route.evalVersion && taskEval.evaluation === 'XIAOSHUYIN_TASK' && taskEval.passed === true &&
    region?.permitted === true && price?.priceVersion === route.priceVersion &&
    actualCost?.amount === routeCost.amount && actualCost.currency === routeCost.currency && actualCost.unit === routeCost.unit;
}

function readRagContext(scopes: EvidenceScopes, route: ModelRoute): RagContext | null | undefined {
  if (!ragEvidenceKinds.some(kind => scopes.has(kind))) return null;

  const goldRef = route.evidenceRefs.find(ref => ref.kind === 'RAG_GOLD');
  const ragRouteRef = route.evidenceRefs.find(ref => ref.kind === 'RAG_ROUTE');
  const embeddingRef = route.evidenceRefs.find(ref => ref.kind === 'EMBEDDING_PIN');
  const rerankerRef = route.evidenceRefs.find(ref => ref.kind === 'RERANKER_PIN');
  const gold = readExactRecord(scopes.get('RAG_GOLD'), ragKeys);
  const bindingKeys = [...ragKeys, 'goldRef', 'embeddingPinRef'] as const;
  const bindingInput = scopes.get('RAG_ROUTE');
  const rerankedBinding = rerankerRef ? readExactRecord(bindingInput, [...bindingKeys, 'rerankerPinRef']) : undefined;
  const binding = rerankerRef ? rerankedBinding : readExactRecord(bindingInput, bindingKeys);

  if (!goldRef || !gold || gold.qualification !== 'COMMON_GOLD_COMPARISON' ||
    gold.goldDatasetVersion !== goldRef.version ||
    !ragRouteRef || !binding || binding.qualification !== 'APPROVED_RAG_ROUTE' ||
    binding.ragRouteVersion !== ragRouteRef.version ||
    binding.goldDatasetVersion !== gold.goldDatasetVersion || binding.ragRouteVersion !== gold.ragRouteVersion ||
    !sameRef(goldRef, normalizeEvidenceRef(binding.goldRef)) ||
    !sameRef(embeddingRef, normalizeEvidenceRef(binding.embeddingPinRef)) ||
    (rerankerRef && !sameRef(rerankerRef, normalizeEvidenceRef(rerankedBinding?.rerankerPinRef)))) {
    return undefined;
  }

  const pinKeys = [...ragKeys, 'modelId', 'modelVersionOrRevision'] as const;
  const embedding = readExactRecord(scopes.get('EMBEDDING_PIN'), pinKeys);
  const reranker = rerankerRef ? readExactRecord(scopes.get('RERANKER_PIN'), pinKeys) : undefined;
  const readPin = (pin: typeof embedding, qualification: string): RetrievalPin | undefined => {
    if (pin?.qualification !== qualification || pin.goldDatasetVersion !== gold.goldDatasetVersion ||
      pin.ragRouteVersion !== gold.ragRouteVersion ||
      !isPinnedModelIdentifier(pin.modelId) || !isPinnedModelIdentifier(pin.modelVersionOrRevision)) {
      return undefined;
    }
    return Object.freeze({ modelId: pin.modelId, modelVersionOrRevision: pin.modelVersionOrRevision });
  };
  const embeddingPin = readPin(embedding, 'PINNED_EMBEDDING');
  const rerankerPin = rerankerRef ? readPin(reranker, 'PINNED_RERANKER') : undefined;
  if (!embeddingPin || (rerankerRef && !rerankerPin)) return undefined;
  return Object.freeze({
    goldDatasetVersion: goldRef.version, ragRouteVersion: ragRouteRef.version,
    embedding: embeddingPin, ...(rerankerPin ? { reranker: rerankerPin } : {}),
  });
}

function preservesRagContext(primary: RagContext | null, alternate: RagContext | null): boolean {
  if (primary === null) return true;
  if (alternate === null) return false;
  const samePin = (left: RetrievalPin | undefined, right: RetrievalPin | undefined): boolean =>
    left === undefined || right === undefined ? left === right :
      left.modelId === right.modelId && left.modelVersionOrRevision === right.modelVersionOrRevision;
  return primary.goldDatasetVersion === alternate.goldDatasetVersion &&
    primary.ragRouteVersion === alternate.ragRouteVersion && samePin(primary.embedding, alternate.embedding) &&
    samePin(primary.reranker, alternate.reranker);
}

function hasExactFallbackEvidence(scopes: EvidenceScopes, route: ModelRoute): boolean {
  if (!scopes.has('FALLBACK_POLICY')) return true;
  const binding = readExactRecord(scopes.get('FALLBACK_POLICY'), ['alternateRouteVersions']);
  const alternatives = readDistinctList(binding?.alternateRouteVersions, isRouteVersion);
  return alternatives !== undefined && alternatives.length === route.alternateRouteVersions.length &&
    alternatives.every(version => route.alternateRouteVersions.includes(version));
}

function readExternalPolicy(scopes: EvidenceScopes, route: ModelRoute, now: number) {
  const policy = readExactRecord(scopes.get('EXTERNAL_AI_DATA_POLICY'), [
    ...dataScopeKeys, 'policyVersion', 'training_use', 'retention', 'zero_data_retention', 'subprocessors',
    'deletion_capability', 'dpa_evidence', 'approved_at', 'approved_by',
  ]);
  const ref = route.evidenceRefs.find(item => item.kind === 'EXTERNAL_AI_DATA_POLICY');
  if (!policy || !ref || policy.policyVersion !== ref.version ||
    typeof policy.training_use !== 'boolean' || !isSafeIdentifier(policy.retention) ||
    typeof policy.zero_data_retention !== 'boolean' || !readDistinctList(policy.subprocessors, isSafeIdentifier) ||
    typeof policy.deletion_capability !== 'boolean' || !isSafeIdentifier(policy.dpa_evidence) ||
    !isEpochMillisecond(policy.approved_at) || policy.approved_at > now || !isSafeIdentifier(policy.approved_by)) {
    return undefined;
  }
  const dataScope = readDataScope(policy);
  return dataScope && { ...dataScope, policyVersion: ref.version };
}

function isBudgetWithin(budget: OperationalBudget, cap: OperationalBudget): boolean {
  const cost = budget.estimated_cost_limit;
  const costCap = cap.estimated_cost_limit;
  return budget.max_foreground_calls <= cap.max_foreground_calls &&
    budget.max_retries <= cap.max_retries &&
    budget.per_call_timeout_ms <= cap.per_call_timeout_ms &&
    budget.chain_deadline_ms <= cap.chain_deadline_ms &&
    budget.max_input_tokens <= cap.max_input_tokens &&
    budget.max_output_tokens <= cap.max_output_tokens &&
    cost.currency === costCap.currency && cost.unit === costCap.unit && cost.amount <= costCap.amount;
}

function isContextWithin(budget: ContextBudget, cap: ContextBudget): boolean {
  return budget.max_context_tokens <= cap.max_context_tokens &&
    budget.reserved_output_tokens <= cap.reserved_output_tokens &&
    budget.max_context_tokens - budget.reserved_output_tokens <= cap.max_context_tokens - cap.reserved_output_tokens &&
    budget.memory_budget <= cap.memory_budget &&
    budget.rag_budget <= cap.rag_budget &&
    budget.recent_conversation_budget <= cap.recent_conversation_budget;
}

function compareRouteEvidence(
  route: ModelRoute, use: IntendedUse, evidence: unknown, now: number, evidenceSource: EvidenceSource,
): ComparedRoute {
  const declaredKinds = new Set(route.evidenceRefs.map(ref => ref.kind));
  if (declaredKinds.size !== route.evidenceRefs.length) return refuseRoute('EVIDENCE_INVALID');
  const requiresRag = route.taskRole === 'rag_query' || ragEvidenceKinds.some(kind => declaredKinds.has(kind));
  const requiredKinds: EvidenceKind[] = [...baseEvidenceKinds];
  if (requiresRag) requiredKinds.push('RAG_GOLD', 'RAG_ROUTE', 'EMBEDDING_PIN');
  if (route.alternateRouteVersions.length > 0) requiredKinds.push('FALLBACK_POLICY');
  if (requiredKinds.some(kind => !declaredKinds.has(kind))) return refuseRoute('EVIDENCE_MISSING');

  const current = readEvidenceScopes(evidence, route, now, evidenceSource);
  if (current.status === 'REFUSED') return current;

  const { scopes } = current;
  const terms = readExactRecord(scopes.get('TERMS'), [...dataScopeKeys, 'termsVersion']);
  const policy = readExactRecord(scopes.get('USE_POLICY'), [...dataScopeKeys, 'policyVersion']);
  const termsScope = terms && readDataScope(terms);
  const policyScope = policy && readDataScope(policy);
  const termsRef = route.evidenceRefs.find(ref => ref.kind === 'TERMS');
  const policyRef = route.evidenceRefs.find(ref => ref.kind === 'USE_POLICY');
  const externalPolicy = readExternalPolicy(scopes, route, now);
  const ragContext = readRagContext(scopes, route);
  if (!termsScope || terms?.termsVersion !== termsRef?.version || !policyScope || policy?.policyVersion !== policyRef?.version ||
    !hasExactModelEvidence(scopes, route) || ragContext === undefined || !hasExactFallbackEvidence(scopes, route) ||
    (declaredKinds.has('EXTERNAL_AI_DATA_POLICY') && !externalPolicy)) {
    return refuseRoute('EVIDENCE_INVALID');
  }

  // Internal synthetic evidence has no authority for real family or child processing.
  if (isRealData(use.dataClass)) return refuseRoute('EVIDENCE_DENIED');
  if (use.externalAiDataPolicyVersion !== undefined && !externalPolicy) return refuseRoute('EVIDENCE_MISSING');
  if (!allowsUse(termsScope, use) || !allowsUse(policyScope, use) || use.policyVersion !== policy.policyVersion ||
    (externalPolicy !== undefined && !allowsUse(externalPolicy, use)) ||
    (use.externalAiDataPolicyVersion !== undefined &&
      externalPolicy?.policyVersion !== use.externalAiDataPolicyVersion) ||
    !use.permittedRegions.includes(route.region) ||
    capabilityKeys.some(key => use.requiredCapabilities[key] && !route[key]) ||
    !isBudgetWithin(route.operationalBudget, use.chainConstraints)) {
    return refuseRoute('CONSTRAINT_MISMATCH');
  }

  return Object.freeze({ status: 'MATCH', route, ragContext });
}

function comparePrimaryRoute(request: TaskModelRouteRequest, registry: RegistrySnapshot, now: number): ComparedRoute {
  const primary = findPrimaryRoute(registry.primaryRoutes, request);
  if (primary.status === 'REFUSED') return primary;
  const { route } = primary;
  if (route.fallbackPolicy === 'NONE' && route.alternateRouteVersions.length > 0) return refuseRoute('ROUTE_INVALID');
  return compareRouteEvidence(route, request.intendedUse, registry.evidence, now, registry.evidenceSource);
}

export function compareTaskModelRoute(request: unknown, snapshot: unknown, now: number): RouteComparison {
  const validated = validateRouteRequest(request);
  if (validated.status === 'REFUSED') return validated;
  const registry = readRegistrySnapshot(snapshot);
  if (!registry) return refuseRoute('ROUTE_INVALID');
  const comparison = comparePrimaryRoute(validated.request, registry, now);
  return comparison.status === 'REFUSED' ? comparison : Object.freeze({ status: 'MATCH', route: comparison.route });
}

export function compareTaskModelFallback(request: unknown, snapshot: unknown, now: number): RouteComparison {
  const validated = validateRouteRequest(request, true);
  if (validated.status === 'REFUSED') return validated;
  const registry = readRegistrySnapshot(snapshot);
  if (!registry) return refuseRoute('ROUTE_INVALID');

  const { alternateRouteVersion, intendedUse } = validated.request;
  const primary = comparePrimaryRoute(validated.request, registry, now);
  if (primary.status === 'REFUSED') return primary;
  if (primary.route.fallbackPolicy !== 'APPROVED_MODEL_ONLY' || alternateRouteVersion === primary.route.routeVersion ||
    !primary.route.alternateRouteVersions.includes(alternateRouteVersion)) {
    return refuseRoute('FALLBACK_FORBIDDEN');
  }

  const alternate = findAlternateRoute(registry.alternateRoutes, alternateRouteVersion);
  if (alternate.status === 'REFUSED') return alternate;
  const { route } = alternate;
  if (route.taskRole !== primary.route.taskRole || route.alternateRouteVersions.length > 0) {
    return refuseRoute('FALLBACK_FORBIDDEN');
  }
  const missingRagEvidence = ragEvidenceKinds.some(kind =>
    primary.route.evidenceRefs.some(ref => ref.kind === kind) && !route.evidenceRefs.some(ref => ref.kind === kind));
  if (missingRagEvidence) return refuseRoute('EVIDENCE_MISSING');

  const comparison = compareRouteEvidence(route, intendedUse, registry.evidence, now, registry.evidenceSource);
  if (comparison.status === 'REFUSED') return comparison;
  if (!preservesRagContext(primary.ragContext, comparison.ragContext) ||
    !isContextWithin(route.contextBudget, primary.route.contextBudget) ||
    !isBudgetWithin(route.operationalBudget, primary.route.operationalBudget)) {
    return refuseRoute('CONSTRAINT_MISMATCH');
  }
  return Object.freeze({ status: 'MATCH', route: comparison.route });
}

const normalResponseKeys = [
  'source', 'taskName', 'taskRole', 'taskOwnerVersion', 'promptVersion', 'policyVersion', 'purpose', 'routeVersion',
] as const;

// Isolated comparison only. Matching independent synthetic inputs cannot authorize execution.
export function compareNormalResponseRoute(
  task: unknown, request: unknown, snapshot: unknown, evaluation: unknown, now: number,
): RouteComparison {
  const owner = readExactRecord(task, [...normalResponseKeys, 'risk']);
  if (!owner || owner.source !== 'SYNTHETIC' || owner.risk !== 'LOW' ||
    owner.taskName !== 'generate_response' || owner.taskRole !== 'consultation_normal' ||
    owner.purpose !== 'generate_response' || !isStableVersion(owner.taskOwnerVersion) ||
    !isStableVersion(owner.promptVersion)) return refuseRoute('INVALID_REQUEST');

  const validated = validateRouteRequest(request);
  if (validated.status === 'REFUSED') return validated;
  const { taskRole, expectedRouteVersion, intendedUse: use } = validated.request;
  if (taskRole !== owner.taskRole || expectedRouteVersion !== owner.routeVersion ||
    use.policyVersion !== owner.policyVersion || use.purpose !== owner.purpose ||
    use.dataClass !== 'SYNTHETIC' || use.externalProcessing || use.externalAiDataPolicyVersion !== undefined ||
    use.chainConstraints.max_foreground_calls > 2 || use.chainConstraints.max_retries > 1) {
    return refuseRoute('CONSTRAINT_MISMATCH');
  }

  const registry = readRegistrySnapshot(snapshot);
  if (registry?.evidenceSource !== 'SYNTHETIC') return refuseRoute('EVIDENCE_DENIED');
  const primaryRoutes = readDenseArray(registry.primaryRoutes);
  const evidence = readDenseArray(registry.evidence);
  if (primaryRoutes?.length !== 1 || !evidence) return refuseRoute('ROUTE_INVALID');
  if (readDenseArray(registry.alternateRoutes)?.length !== 0) return refuseRoute('FALLBACK_FORBIDDEN');
  const result = comparePrimaryRoute(validated.request, { ...registry, primaryRoutes, evidence }, now);
  if (result.status === 'REFUSED') return result;
  const { route } = result;
  if (route.fallbackPolicy !== 'NONE') return refuseRoute('FALLBACK_FORBIDDEN');
  if (evidence.length !== route.evidenceRefs.length || route.evidenceRefs.length !== baseEvidenceKinds.length) {
    return refuseRoute('EVIDENCE_INVALID');
  }

  const binding = readExactRecord(evaluation, [
    ...normalResponseKeys, 'evalVersion', 'evalRef', 'status', 'validFrom', 'validUntil',
  ]);
  const ref = route.evidenceRefs.find(item => item.kind === 'TASK_EVAL');
  if (!binding || !normalResponseKeys.every(key => binding[key] === owner[key]) ||
    binding.evalVersion !== route.evalVersion || !sameRef(ref, normalizeEvidenceRef(binding.evalRef)) ||
    !isEpochMillisecond(binding.validFrom) || !isEpochMillisecond(binding.validUntil)) {
    return refuseRoute('EVIDENCE_INVALID');
  }
  if (binding.status !== 'CURRENT') return refuseRoute('EVIDENCE_DENIED');
  if (now < binding.validFrom || now >= binding.validUntil) return refuseRoute('EVIDENCE_STALE');
  return Object.freeze({ status: 'MATCH', route });
}
