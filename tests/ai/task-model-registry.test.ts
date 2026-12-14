import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

type RegistryResult = { status: string; route?: unknown; reason?: string };
type RegistryFunction = (...args: unknown[]) => RegistryResult;
type RegistryModule = 'contracts' | 'resolve' | 'index';

async function loadRegistryModule(module: RegistryModule, capability: string): Promise<Record<string, unknown>> {
  const path = `../../apps/server/api/src/ai/task-model-registry/${module}.ts`;
  expect(existsSync(new URL(path, import.meta.url)), `Missing registry capability ${module}.${capability}`).toBe(true);
  return import(path) as Promise<Record<string, unknown>>;
}

async function registry(module: RegistryModule, name: string): Promise<RegistryFunction> {
  const exports = await loadRegistryModule(module, name);
  const fn = exports[name];
  expect(fn, `Missing registry export ${module}.${name}`).toBeTypeOf('function');
  return fn as RegistryFunction;
}

const roles = [
  'consultation_high_impact', 'consultation_normal', 'bounded_decision',
  'background_extract', 'memory_extract', 'risk_review', 'rag_query',
] as const;

const contextBudget = {
  max_context_tokens: 1800, reserved_output_tokens: 300,
  memory_budget: 300, rag_budget: 450, recent_conversation_budget: 350,
};

const estimatedCostLimit = { amount: 0.5, currency: 'XXX', unit: 'per_chain' };
const operationalBudget = {
  max_foreground_calls: 2, max_retries: 1, per_call_timeout_ms: 800,
  chain_deadline_ms: 3000, max_input_tokens: 1400, max_output_tokens: 240,
  estimated_cost_limit: estimatedCostLimit,
};

const requiredKinds = ['PIN', 'CAPABILITIES', 'TASK_EVAL', 'TERMS', 'REGION', 'PRICE', 'USE_POLICY'] as const;
const ragKinds = ['RAG_GOLD', 'RAG_ROUTE', 'EMBEDDING_PIN', 'RERANKER_PIN'] as const;
type EvidenceKind = typeof requiredKinds[number] | typeof ragKinds[number] | 'EXTERNAL_AI_DATA_POLICY' | 'FALLBACK_POLICY';
type EvidenceRef = { kind: EvidenceKind; id: string; version: string };

const now = Date.parse('2026-01-10T12:00:00Z');
const then = Date.parse('2026-01-11T12:00:00Z');

const intendedUse = {
  purpose: 'synthetic-consultation',
  dataClass: 'SYNTHETIC',
  externalProcessing: true,
  requiredCapabilities: { structuredOutput: true, streaming: true, toolCalling: true },
  permittedRegions: ['synthetic-region-a', 'synthetic-region-b'],
  policyVersion: 'synthetic-policy-v1',
  fieldIds: ['synthetic-field-one'],
  chainConstraints: {
    ...operationalBudget, per_call_timeout_ms: 1200,
    chain_deadline_ms: 5000, max_input_tokens: 1900, max_output_tokens: 400,
    estimated_cost_limit: { ...estimatedCostLimit, amount: 1 },
  },
};

const termsVersion = 'synthetic-terms-v1';
const ragScope = { goldDatasetVersion: 'synthetic-gold-v1', ragRouteVersion: 'synthetic-rag-route-v1' };

function reference(kind: EvidenceKind, label: string): EvidenceRef {
  let version = 'synthetic-evidence-v1';
  if (kind === 'TERMS') version = termsVersion;
  if (kind === 'USE_POLICY') version = intendedUse.policyVersion;
  if (kind === 'EXTERNAL_AI_DATA_POLICY') version = 'synthetic-external-policy-v1';
  if (kind === 'RAG_GOLD') version = ragScope.goldDatasetVersion;
  if (kind === 'RAG_ROUTE') version = ragScope.ragRouteVersion;
  return { kind, id: `synthetic-${label}-${kind.toLowerCase()}`, version };
}

function unsignedRoute(label = 'primary', taskRole: string = 'consultation_normal') {
  const kinds = taskRole === 'rag_query' ? [...requiredKinds, ...ragKinds] : requiredKinds;
  const background = taskRole === 'background_extract' || taskRole === 'memory_extract';
  return {
    taskRole, provider: `synthetic-provider-${label}`, modelId: `synthetic-model-${label}`,
    modelVersionOrRevision: `synthetic-immutable-revision-${label}`, region: 'synthetic-region-a',
    structuredOutput: true, streaming: true, toolCalling: true,
    timeoutMs: 800, maxTokens: 240, priceVersion: 'synthetic-price-v1', evalVersion: 'synthetic-eval-v1',
    fallbackPolicy: 'NONE' as 'NONE' | 'APPROVED_MODEL_ONLY',
    contextBudget: { ...contextBudget },
    operationalBudget: {
      ...operationalBudget, max_foreground_calls: background ? 0 : operationalBudget.max_foreground_calls,
      estimated_cost_limit: { ...estimatedCostLimit },
    },
    evidenceRefs: kinds.map(kind => reference(kind, label)), alternateRouteVersions: [] as string[],
  };
}

type UnsignedRoute = ReturnType<typeof unsignedRoute>;
type Route = UnsignedRoute & { routeVersion: string };

// Independent oracle for the agreed wire format. Fixture identity is sealed without production code.
function oracle(route: UnsignedRoute): string {
  const limits = route.operationalBudget;
  const context = route.contextBudget;
  const evidence = route.evidenceRefs.map(({ kind, id, version }) => [kind, id, version]);
  evidence.sort((left, right) => {
    for (const [index, value] of left.entries()) {
      if (value < right[index]!) return -1;
      if (value > right[index]!) return 1;
    }
    return 0;
  });
  const tuple = [
    'task-model-route/v1', route.taskRole, route.provider, route.modelId, route.modelVersionOrRevision,
    route.region, route.structuredOutput, route.streaming, route.toolCalling, route.timeoutMs,
    route.maxTokens, route.priceVersion, route.evalVersion, route.fallbackPolicy,
    [context.max_context_tokens, context.reserved_output_tokens, context.memory_budget,
      context.rag_budget, context.recent_conversation_budget],
    [limits.max_foreground_calls, limits.max_retries, limits.per_call_timeout_ms,
      limits.chain_deadline_ms, limits.max_input_tokens, limits.max_output_tokens,
      [limits.estimated_cost_limit.amount, limits.estimated_cost_limit.currency, limits.estimated_cost_limit.unit]],
    evidence, [...route.alternateRouteVersions].sort(),
  ];
  return `sha256:${createHash('sha256').update(JSON.stringify(tuple), 'utf8').digest('hex')}`;
}

function seal(route: UnsignedRoute): Route {
  const evidenceRefs = [...route.evidenceRefs].sort((a, b) => {
    if (a.kind < b.kind) return -1;
    if (a.kind > b.kind) return 1;
    return 0;
  });
  return { ...route, evidenceRefs, alternateRouteVersions: [...route.alternateRouteVersions].sort(), routeVersion: oracle(route) };
}

function requireRoute(route: Route) {
  return { taskRole: route.taskRole, expectedRouteVersion: route.routeVersion, intendedUse };
}

const dataScope = {
  purposes: ['synthetic-consultation'], dataClasses: ['SYNTHETIC'],
  allowedFieldIds: ['synthetic-field-one'], externalProcessing: true,
};
function evidenceScope(route: Route, kind: EvidenceKind): Record<string, unknown> {
  switch (kind) {
    case 'PIN': return { immutable: true };
    case 'CAPABILITIES':
      return { measured: true, structuredOutput: route.structuredOutput, streaming: route.streaming, toolCalling: route.toolCalling };
    case 'TASK_EVAL': return { evalVersion: route.evalVersion, evaluation: 'XIAOSHUYIN_TASK', passed: true };
    case 'TERMS': return { ...dataScope, termsVersion };
    case 'REGION': return { permitted: true };
    case 'PRICE': return { priceVersion: route.priceVersion, estimatedCostLimit: { ...route.operationalBudget.estimated_cost_limit } };
    case 'USE_POLICY': return { ...dataScope, policyVersion: intendedUse.policyVersion };
    case 'EXTERNAL_AI_DATA_POLICY':
      return {
        ...dataScope, dataClasses: ['REAL_FAMILY', 'REAL_CHILD'], policyVersion: 'synthetic-external-policy-v1',
        training_use: false, retention: 'synthetic-retention-v1', zero_data_retention: true,
        subprocessors: [], deletion_capability: true, dpa_evidence: 'synthetic-dpa-v1',
        approved_at: now, approved_by: 'synthetic-principal',
      };
    case 'RAG_GOLD': return { ...ragScope, qualification: 'COMMON_GOLD_COMPARISON' };
    case 'RAG_ROUTE': {
      const rerankerPinRef = route.evidenceRefs.find(ref => ref.kind === 'RERANKER_PIN');
      return {
        ...ragScope, qualification: 'APPROVED_RAG_ROUTE',
        goldRef: route.evidenceRefs.find(ref => ref.kind === 'RAG_GOLD'),
        embeddingPinRef: route.evidenceRefs.find(ref => ref.kind === 'EMBEDDING_PIN'),
        ...(rerankerPinRef ? { rerankerPinRef } : {}),
      };
    }
    case 'EMBEDDING_PIN':
      return { ...ragScope, qualification: 'PINNED_EMBEDDING', modelId: 'synthetic-embedding', modelVersionOrRevision: 'synthetic-embedding-revision' };
    case 'RERANKER_PIN':
      return { ...ragScope, qualification: 'PINNED_RERANKER', modelId: 'synthetic-reranker', modelVersionOrRevision: 'synthetic-reranker-revision' };
    case 'FALLBACK_POLICY': return { alternateRouteVersions: [...route.alternateRouteVersions] };
  }
}

function facts(route: Route) {
  return route.evidenceRefs.map(ref => ({
    ...ref, source: 'SYNTHETIC', status: 'CURRENT',
    validFrom: now, validUntil: then, routeVersion: route.routeVersion,
    taskRole: route.taskRole, provider: route.provider, modelId: route.modelId,
    modelVersionOrRevision: route.modelVersionOrRevision, region: route.region,
    scope: evidenceScope(route, ref.kind),
  }));
}

type Fact = ReturnType<typeof facts>[number];

function snapshot(primary: Route, alternateRoutes: Route[] = []) {
  return {
    primaryRoutes: [primary], alternateRoutes, evidence: [primary, ...alternateRoutes].flatMap(facts),
    evidenceSource: 'SYNTHETIC' as const,
  };
}

function editFact(evidence: Fact[], route: Route, kind: EvidenceKind, patch: Partial<Fact>) {
  return evidence.map(fact => fact.routeVersion === route.routeVersion && fact.kind === kind ? { ...fact, ...patch } : fact);
}

function expectRefusal(result: RegistryResult, reason: string) {
  expect(result).toEqual({ status: 'REFUSED', reason });
}

const baseRoute = unsignedRoute();

describe('T2803 contract, budget and version', () => {
  it.each(roles)('validates the approved %s role without assigning a default', async taskRole => {
    const normalize = await registry('contracts', 'normalizeModelRoute');
    const route = seal(unsignedRoute('vocabulary', taskRole));
    expect(normalize(route)).toEqual({ status: 'VALID', route });
  });

  it('normalizes unordered references and agrees with the independently sealed digest', async () => {
    const normalize = await registry('contracts', 'normalizeModelRoute');
    const route = seal(baseRoute);
    expect(route.routeVersion).toBe('sha256:91013d954ef6b216fb48202ab657967136f6e86b0506250e864e4f6a70890cf6');
    const permuted = { ...route, evidenceRefs: [...route.evidenceRefs].reverse() };
    const canonical = normalize(route);
    expect(canonical).toEqual({ status: 'VALID', route });
    expect(normalize(permuted)).toEqual(canonical);
  });

  const contractViolations: [string, Partial<UnsignedRoute>][] = [
    ['unknown role', { taskRole: 'synthetic-unregistered-role' }],
    ['empty model identifier', { modelId: '' }],
    ['whitespace-altered identifier', { region: ' synthetic-region-a' }],
    ['floating model ID', { modelId: 'latest' }],
    ['unpinned latest alias', { modelVersionOrRevision: 'latest' }],
    ['coerced capability', { toolCalling: 'true' as unknown as boolean }],
    ['unsupported fallback', { fallbackPolicy: 'AUTO' as 'NONE' }],
    ['timeout disagrees with per-call timeout', { timeoutMs: 801 }],
    ['maxTokens disagrees with output limit', { maxTokens: 239 }],
    ['duplicate evidence reference', { evidenceRefs: [...baseRoute.evidenceRefs, baseRoute.evidenceRefs[0]!] }],
    ['duplicate alternate version', {
      fallbackPolicy: 'APPROVED_MODEL_ONLY', alternateRouteVersions: [oracle(unsignedRoute('alternate')), oracle(unsignedRoute('alternate'))],
      evidenceRefs: [...baseRoute.evidenceRefs, reference('FALLBACK_POLICY', 'primary')],
    }],
  ];

  it.each(contractViolations)('rejects %s even with a freshly sealed version', async (_name, patch) => {
    const normalize = await registry('contracts', 'normalizeModelRoute');
    expectRefusal(normalize(seal({ ...baseRoute, ...patch })), 'ROUTE_INVALID');
  });

  const contextViolations: [string, Partial<typeof contextBudget>][] = [
    ['zero total', { max_context_tokens: 0 }],
    ['zero reserve', { reserved_output_tokens: 0 }],
    ['nonfinite total', { max_context_tokens: Infinity }],
    ['fractional reserve', { reserved_output_tokens: 299.5 }],
    ['reserve exhausts total', { reserved_output_tokens: 1800 }],
    ['negative source', { memory_budget: -1 }],
    ['unsafe source sum', { max_context_tokens: Number.MAX_SAFE_INTEGER, memory_budget: Number.MAX_SAFE_INTEGER, rag_budget: 1 }],
    ['source sum exceeds input budget', { rag_budget: 800 }],
  ];

  it.each(contextViolations)('rejects a context budget with %s', async (_name, patch) => {
    const normalize = await registry('contracts', 'normalizeModelRoute');
    const route = seal({ ...baseRoute, contextBudget: { ...contextBudget, ...patch } });
    expectRefusal(normalize(route), 'ROUTE_INVALID');
  });

  const operationalViolations: [string, Partial<typeof operationalBudget>][] = [
    ['oversized foreground call count', { max_foreground_calls: 4 }],
    ['multiple foreground retries', { max_retries: 2 }],
    ['zero input', { max_input_tokens: 0 }],
    ['incoherent deadline', { chain_deadline_ms: 700 }],
    ['input over total minus reserve', { max_input_tokens: 1501 }],
    ['output reserve exceeded', { max_output_tokens: 301 }],
    ['unsafe timeout', { per_call_timeout_ms: Number.MAX_SAFE_INTEGER + 1 }],
    ['cost amount is unknown', { estimated_cost_limit: { ...estimatedCostLimit, amount: NaN } }],
    ['negative declared cost', { estimated_cost_limit: { ...estimatedCostLimit, amount: -0.5 } }],
    ['missing currency', { estimated_cost_limit: { ...estimatedCostLimit, currency: '' } }],
  ];

  it.each(operationalViolations)('rejects an operational budget with %s', async (_name, patch) => {
    const normalize = await registry('contracts', 'normalizeModelRoute');
    const ops = { ...operationalBudget, ...patch };
    const route = seal({ ...baseRoute, timeoutMs: ops.per_call_timeout_ms, maxTokens: ops.max_output_tokens, operationalBudget: ops });
    expectRefusal(normalize(route), 'ROUTE_INVALID');
  });

  it('allows zero ceilings for optional context sources', async () => {
    const normalize = await registry('contracts', 'normalizeModelRoute');
    const route = seal({ ...baseRoute, contextBudget: { ...contextBudget, rag_budget: 0 } });
    expect(normalize(route)).toMatchObject({ status: 'VALID', route: { contextBudget: { rag_budget: 0 } } });
  });

  it('enforces the separate ordinary and high-impact foreground caps', async () => {
    const normalize = await registry('contracts', 'normalizeModelRoute');
    const limits = { ...operationalBudget, max_foreground_calls: 3 };
    expectRefusal(normalize(seal({ ...baseRoute, operationalBudget: limits })), 'ROUTE_INVALID');
    const highImpact = seal({ ...unsignedRoute('high-impact', 'consultation_high_impact'), operationalBudget: limits });
    expect(normalize(highImpact)).toMatchObject({ status: 'VALID', route: { operationalBudget: { max_foreground_calls: 3 } } });
  });

  it.each(['modelVersionOrRevision', 'contextBudget', 'operationalBudget', 'evidenceRefs'])('rejects missing %s', async key => {
    const normalize = await registry('contracts', 'normalizeModelRoute');
    const route = { ...seal(baseRoute) } as Record<string, unknown>;
    delete route[key];
    expectRefusal(normalize(route), 'ROUTE_INVALID');
  });

  it('rejects missing context and cost budget fields', async () => {
    const normalize = await registry('contracts', 'normalizeModelRoute');
    const route = seal(baseRoute);
    const { memory_budget: _memory, ...missingMemory } = route.contextBudget;
    const { amount: _amount, ...missingAmount } = estimatedCostLimit;
    expectRefusal(normalize({ ...route, contextBudget: missingMemory }), 'ROUTE_INVALID');
    expectRefusal(normalize({
      ...route, operationalBudget: { ...operationalBudget, estimated_cost_limit: missingAmount },
    }), 'ROUTE_INVALID');
  });

  it('rejects extra route fields without echoing raw input', async () => {
    const normalize = await registry('contracts', 'normalizeModelRoute');
    const raw = 'synthetic-sensitive-marker';
    const result = normalize({ ...seal(baseRoute), apiKey: raw });
    expectRefusal(result, 'ROUTE_INVALID');
    expect(JSON.stringify(result)).not.toContain(raw);
  });

  it('canonicalizes explicit alternate versions independently of declaration order', async () => {
    const normalize = await registry('contracts', 'normalizeModelRoute');
    const route = seal({
      ...baseRoute, fallbackPolicy: 'APPROVED_MODEL_ONLY',
      alternateRouteVersions: [oracle(unsignedRoute('alternate-two')), oracle(unsignedRoute('alternate-one'))],
      evidenceRefs: [...baseRoute.evidenceRefs, reference('FALLBACK_POLICY', 'primary')],
    });
    expect(normalize({ ...route, alternateRouteVersions: [...route.alternateRouteVersions].reverse() }))
      .toEqual({ status: 'VALID', route });
  });

  const versionChanges: [string, Partial<UnsignedRoute>][] = [
    ['provider', { provider: 'synthetic-other-provider' }],
    ['model', { modelId: 'synthetic-other-model' }],
    ['pin', { modelVersionOrRevision: 'synthetic-new-immutable-revision' }],
    ['capability', { structuredOutput: false }],
    ['region', { region: 'synthetic-region-b' }],
    ['context limit', { contextBudget: { ...contextBudget, memory_budget: 305 } }],
    ['operational limit', { operationalBudget: { ...operationalBudget, max_input_tokens: 1390 } }],
    ['Eval version', { evalVersion: 'synthetic-eval-v2' }],
    ['price version', { priceVersion: 'synthetic-price-v2' }],
    ['policy ref version', {
      evidenceRefs: baseRoute.evidenceRefs.map(ref => ref.kind === 'USE_POLICY' ? { ...ref, version: 'synthetic-policy-ref-v2' } : ref),
    }],
    ['fallback and alternate binding', {
      fallbackPolicy: 'APPROVED_MODEL_ONLY', alternateRouteVersions: [oracle(unsignedRoute('alternate'))],
      evidenceRefs: [...baseRoute.evidenceRefs, reference('FALLBACK_POLICY', 'primary')],
    }],
  ];

  it.each(versionChanges)('hashes %s and refuses drift under the old route version', async (_name, patch) => {
    const normalize = await registry('contracts', 'normalizeModelRoute');
    const route = seal(baseRoute);
    const updated = seal({ ...route, ...patch });
    expect(updated.routeVersion).not.toEqual(route.routeVersion);
    expectRefusal(normalize({ ...updated, routeVersion: route.routeVersion }), 'VERSION_MISMATCH');
    expect(normalize(updated)).toMatchObject({ status: 'VALID', route: { routeVersion: updated.routeVersion } });
  });
});

describe('T2804 exact lookup, evidence and use constraints', () => {
  it('matches the exact route and exposes immutable downstream metadata with safe references', async () => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const route = seal(baseRoute);
    const registrySnapshot = snapshot(route);
    const request = requireRoute(route);
    const result = compare(request, registrySnapshot, now);
    expect(result).toEqual({ status: 'MATCH', route });
    expect(Object.isFrozen(result.route)).toBe(true);
    const metadata = result.route as Route;
    expect(Object.isFrozen(metadata.contextBudget)).toBe(true);
    expect(Object.isFrozen(metadata.operationalBudget.estimated_cost_limit)).toBe(true);
    expect(Object.isFrozen(metadata.evidenceRefs)).toBe(true);
    expect(Object.isFrozen(metadata.evidenceRefs[0])).toBe(true);
    expect(Object.isFrozen(metadata.alternateRouteVersions)).toBe(true);
    expect(metadata).not.toBe(route);
    expect(compare(request, registrySnapshot, now)).toEqual(result);
  });

  it('distinguishes invalid and unknown requests before inspecting the mapping', async () => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const route = seal(baseRoute);
    const request = requireRoute(route);
    const empty = { primaryRoutes: [], alternateRoutes: [], evidence: [], evidenceSource: 'SYNTHETIC' };
    expectRefusal(compare({ ...request, expectedRouteVersion: undefined }, empty, now), 'INVALID_REQUEST');
    expectRefusal(compare({ ...request, taskRole: 'extract_evidence' }, empty, now), 'UNKNOWN_ROLE');
  });

  it('distinguishes missing, conflicting, invalid and mismatched metadata', async () => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const route = seal(baseRoute);
    const request = requireRoute(route);
    const current = snapshot(route);
    const newer = seal({ ...baseRoute, evalVersion: 'synthetic-eval-v2' });
    expectRefusal(compare(request, { ...current, primaryRoutes: [], alternateRoutes: [route] }, now), 'ROUTE_MISSING');
    expectRefusal(compare(request, { ...current, primaryRoutes: [route, route] }, now), 'ROUTE_CONFLICT');
    expectRefusal(compare(request, { ...current, primaryRoutes: [route, newer] }, now), 'ROUTE_CONFLICT');
    expectRefusal(compare(request, { ...current, primaryRoutes: [{ ...route, maxTokens: NaN }] }, now), 'ROUTE_INVALID');
    expectRefusal(compare(requireRoute(newer), current, now), 'VERSION_MISMATCH');
  });

  it.each(requiredKinds)('classifies missing %s evidence explicitly', async kind => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const route = seal(baseRoute);
    const current = snapshot(route);
    expectRefusal(compare(requireRoute(route), {
      ...current, evidence: current.evidence.filter(fact => fact.kind !== kind),
    }, now), 'EVIDENCE_MISSING');
  });

  const wrongFacts: [string, EvidenceKind, Partial<Fact>][] = [
    ['trust source', 'PIN', { source: 'CALLER_ASSERTED' }],
    ['route version', 'PIN', { routeVersion: oracle(unsignedRoute('unnamed')) }],
    ['task role', 'TASK_EVAL', { taskRole: 'background_extract' }],
    ['provider', 'TERMS', { provider: 'synthetic-wrong-provider' }],
    ['model ID', 'CAPABILITIES', { modelId: 'synthetic-wrong-model' }],
    ['actual immutable revision', 'PIN', { modelVersionOrRevision: 'synthetic-unverified-revision' }],
    ['region', 'REGION', { region: 'synthetic-region-b' }],
    ['unproven immutable pin', 'PIN', { scope: { immutable: false } }],
    ['unmeasured capability', 'CAPABILITIES', { scope: { ...intendedUse.requiredCapabilities, measured: false } }],
    ['missing measured tool calling', 'CAPABILITIES', { scope: { ...intendedUse.requiredCapabilities, measured: true, toolCalling: false } }],
    ['generic Eval', 'TASK_EVAL', { scope: { evalVersion: baseRoute.evalVersion, evaluation: 'GENERIC', passed: true } }],
    ['different task Eval version', 'TASK_EVAL', { scope: { evalVersion: 'synthetic-unrelated-eval', evaluation: 'XIAOSHUYIN_TASK', passed: true } }],
    ['price version', 'PRICE', { scope: { priceVersion: 'synthetic-old-price', estimatedCostLimit } }],
    ['cost amount', 'PRICE', { scope: { priceVersion: baseRoute.priceVersion, estimatedCostLimit: { ...estimatedCostLimit, amount: 0 } } }],
    ['terms basis', 'TERMS', { scope: dataScope }],
    ['sealed terms scope version', 'TERMS', { scope: { ...dataScope, termsVersion: 'synthetic-terms-v2' } }],
    ['region confirmation', 'REGION', { scope: { permitted: false } }],
    ['processing policy version', 'USE_POLICY', { scope: { ...dataScope, policyVersion: 'synthetic-unrelated-policy' } }],
  ];

  it.each(wrongFacts)('rejects exact-reference evidence with the wrong %s', async (_name, kind, patch) => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const route = seal(baseRoute);
    const current = snapshot(route);
    expectRefusal(compare(requireRoute(route), {
      ...current, evidence: editFact(current.evidence, route, kind, patch),
    }, now), 'EVIDENCE_INVALID');
  });

  it('requires the snapshot provenance to match every evidence fact', async () => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const route = seal(baseRoute);
    const request = requireRoute(route);
    const current = snapshot(route);
    expectRefusal(compare(request, { ...current, evidenceSource: 'ACTUAL' }, now), 'EVIDENCE_INVALID');
    expectRefusal(compare(request, {
      ...current, evidenceSource: 'CALLER_ASSERTED' as unknown as 'SYNTHETIC',
    }, now), 'ROUTE_INVALID');
    const actual = current.evidence.map(fact => ({ ...fact, source: 'ACTUAL' }));
    expect(compare(request, { ...current, evidenceSource: 'ACTUAL', evidence: actual }, now))
      .toMatchObject({ status: 'MATCH' });
  });

  it('requires the exact evidence ID and version and refuses conflicting facts per reference', async () => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const route = seal(baseRoute);
    const request = requireRoute(route);
    const current = snapshot(route);
    for (const mismatch of [{ id: 'synthetic-other-reference' }, { version: 'synthetic-other-version' }]) {
      expectRefusal(compare(request, { ...current, evidence: editFact(current.evidence, route, 'PIN', mismatch) }, now), 'EVIDENCE_MISSING');
    }
    const pin = current.evidence.find(fact => fact.kind === 'PIN')!;
    expectRefusal(compare(request, { ...current, evidence: [...current.evidence, { ...pin, status: 'DENIED' }] }, now), 'EVIDENCE_INVALID');
    expectRefusal(compare(request, {
      ...current, evidence: editFact(current.evidence, route, 'PIN', { validUntil: now - 1 }),
    }, now), 'EVIDENCE_INVALID');
  });

  it('matches at validFrom, expires at validUntil and rechecks on each read', async () => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const route = seal(baseRoute);
    const current = snapshot(route);
    const request = requireRoute(route);
    expectRefusal(compare(request, current, now - 1), 'EVIDENCE_STALE');
    expect(compare(request, current, now)).toMatchObject({ status: 'MATCH' });
    expect(compare(request, current, then - 1)).toMatchObject({ status: 'MATCH' });
    expectRefusal(compare(request, current, then), 'EVIDENCE_STALE');
  });

  it.each([
    ['DENIED', 'EVIDENCE_DENIED'], ['REVOKED', 'EVIDENCE_DENIED'], ['STALE', 'EVIDENCE_STALE'],
    ['UNAVAILABLE', 'EVIDENCE_UNAVAILABLE'], ['UNKNOWN', 'EVIDENCE_UNAVAILABLE'], ['CONFLICT', 'EVIDENCE_INVALID'],
  ])('classifies %s evidence as %s', async (status, reason) => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const route = seal(baseRoute);
    const current = snapshot(route);
    const evidence = editFact(current.evidence, route, 'TASK_EVAL', { status });
    expectRefusal(compare(requireRoute(route), { ...current, evidence }, now), reason);
  });

  const constraintViolations: [string, Partial<typeof intendedUse>][] = [
    ['purpose', { purpose: 'synthetic-unpermitted-purpose' }],
    ['data class', { dataClass: 'APPROVED_NON_SENSITIVE' }],
    ['minimum allowed fields', { fieldIds: ['synthetic-field-one', 'synthetic-field-outside-scope'] }],
    ['processing policy', { policyVersion: 'synthetic-unpermitted-policy' }],
    ['permitted region', { permittedRegions: ['synthetic-region-b'] }],
    ['requested chain input', { chainConstraints: { ...intendedUse.chainConstraints, max_input_tokens: 1300 } }],
  ];

  it.each(constraintViolations)('refuses incompatible intended-use %s', async (_name, patch) => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const route = seal(baseRoute);
    const request = { ...requireRoute(route), intendedUse: { ...intendedUse, ...patch } };
    expectRefusal(compare(request, snapshot(route), now), 'CONSTRAINT_MISMATCH');
  });

  it('refuses an otherwise measured route missing a required capability', async () => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const route = seal({ ...baseRoute, toolCalling: false });
    expectRefusal(compare(requireRoute(route), snapshot(route), now), 'CONSTRAINT_MISMATCH');
  });

  it('distinguishes an explicitly evidenced zero cap from missing price evidence', async () => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const route = seal({
      ...baseRoute, operationalBudget: { ...operationalBudget, estimated_cost_limit: { ...estimatedCostLimit, amount: 0 } },
    });
    const current = snapshot(route);
    const request = requireRoute(route);
    expect(compare(request, current, now)).toMatchObject({ status: 'MATCH' });
    expectRefusal(compare(request, {
      ...current, evidence: current.evidence.filter(fact => fact.kind !== 'PRICE'),
    }, now), 'EVIDENCE_MISSING');
  });

  it.each(['REAL_FAMILY', 'REAL_CHILD'])('cannot use synthetic policy to authorize external %s', async dataClass => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const route = seal({
      ...baseRoute, evidenceRefs: [...baseRoute.evidenceRefs, reference('EXTERNAL_AI_DATA_POLICY', 'primary')],
    });
    const current = snapshot(route);
    const request = {
      ...requireRoute(route), intendedUse: { ...intendedUse, dataClass, externalAiDataPolicyVersion: 'synthetic-external-policy-v1' },
    };
    const evidence = current.evidence.map(fact => fact.kind === 'TERMS' || fact.kind === 'USE_POLICY'
      ? { ...fact, scope: { ...fact.scope, dataClasses: [dataClass] } }
      : fact);
    expectRefusal(compare(request, { ...current, evidence }, now), 'EVIDENCE_DENIED');
  });

  it('requires internally agreeing Gold, RAG route and both exact retrieval pins for rag_query', async () => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const route = seal(unsignedRoute('rag', 'rag_query'));
    const current = snapshot(route);
    expect(compare(requireRoute(route), current, now)).toMatchObject({ status: 'MATCH', route: { routeVersion: route.routeVersion } });
    for (const kind of ragKinds) {
      expectRefusal(compare(requireRoute(route), {
        ...current, evidence: current.evidence.filter(fact => fact.kind !== kind),
      }, now), 'EVIDENCE_MISSING');
      expectRefusal(compare(requireRoute(route), {
        ...current, evidence: editFact(current.evidence, route, kind, { scope: { ...ragScope, qualification: 'TECHNICAL_ONLY' } }),
      }, now), 'EVIDENCE_INVALID');
    }
    expectRefusal(compare(requireRoute(route), {
      ...current, evidence: editFact(current.evidence, route, 'RAG_ROUTE', {
        scope: { ...evidenceScope(route, 'RAG_ROUTE'), goldDatasetVersion: 'synthetic-unrelated-gold' },
      }),
    }, now), 'EVIDENCE_INVALID');
  });

  it.each([
    ['goldDatasetVersion', 'synthetic-gold-v2'], ['ragRouteVersion', 'synthetic-rag-route-v2'],
  ] as const)('rejects coordinated RAG scope drift in %s under unchanged sealed references', async (key, version) => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const route = seal(unsignedRoute('rag', 'rag_query'));
    const current = snapshot(route);
    expect(compare(requireRoute(route), current, now)).toEqual({ status: 'MATCH', route });
    const evidence = current.evidence.map(fact => ragKinds.some(kind => kind === fact.kind)
      ? { ...fact, scope: { ...fact.scope, [key]: version } }
      : fact);
    expectRefusal(compare(requireRoute(route), { ...current, evidence }, now), 'EVIDENCE_INVALID');
  });

  it.each([
    ['goldRef', 'RAG_GOLD'], ['embeddingPinRef', 'EMBEDDING_PIN'], ['rerankerPinRef', 'RERANKER_PIN'],
  ] as const)('rejects a RAG route scoped to a different %s', async (key, kind) => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const route = seal(unsignedRoute('rag', 'rag_query'));
    const current = snapshot(route);
    const evidence = editFact(current.evidence, route, 'RAG_ROUTE', {
      scope: { ...evidenceScope(route, 'RAG_ROUTE'), [key]: reference(kind, 'different-retrieval-bundle') },
    });
    expectRefusal(compare(requireRoute(route), { ...current, evidence }, now), 'EVIDENCE_INVALID');
  });

  it('requires the reranker pin only when the RAG route declares one and both sides agree', async () => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const unsigned = unsignedRoute('rag-no-rerank', 'rag_query');
    const withPin = seal(unsigned);
    const withoutPin = seal({ ...unsigned, evidenceRefs: unsigned.evidenceRefs.filter(ref => ref.kind !== 'RERANKER_PIN') });
    const noRerankerScope = evidenceScope(withoutPin, 'RAG_ROUTE');
    expect(compare(requireRoute(withoutPin), snapshot(withoutPin), now)).toMatchObject({ status: 'MATCH' });
    const unexpected = snapshot(withoutPin);
    expectRefusal(compare(requireRoute(withoutPin), {
      ...unexpected, evidence: editFact(unexpected.evidence, withoutPin, 'RAG_ROUTE', { scope: evidenceScope(withPin, 'RAG_ROUTE') }),
    }, now), 'EVIDENCE_INVALID');
    const incomplete = snapshot(withPin);
    expectRefusal(compare(requireRoute(withPin), {
      ...incomplete, evidence: editFact(incomplete.evidence, withPin, 'RAG_ROUTE', { scope: noRerankerScope }),
    }, now), 'EVIDENCE_INVALID');
  });
});

function declareAlternate(alternateVersion: string, label = 'primary') {
  const route = unsignedRoute(label);
  return seal({
    ...route, fallbackPolicy: 'APPROVED_MODEL_ONLY', alternateRouteVersions: [alternateVersion],
    evidenceRefs: [...route.evidenceRefs, reference('FALLBACK_POLICY', label)],
  });
}

function fallbackPair(alternate = seal(unsignedRoute('alternate'))) {
  const primary = declareAlternate(alternate.routeVersion);
  return {
    primary, alternate,
    request: { ...requireRoute(primary), alternateRouteVersion: alternate.routeVersion },
    current: snapshot(primary, [alternate]),
  };
}

describe('T2805 explicit fallback and bounded alternative', () => {
  it('rejects a primary with NONE and declared alternatives even with matching policy evidence', async () => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const alternate = seal(unsignedRoute('alternate'));
    const primary = seal({
      ...baseRoute, fallbackPolicy: 'NONE', alternateRouteVersions: [alternate.routeVersion],
      evidenceRefs: [...baseRoute.evidenceRefs, reference('FALLBACK_POLICY', 'primary')],
    });
    expectRefusal(compare(requireRoute(primary), snapshot(primary, [alternate]), now), 'ROUTE_INVALID');
  });

  it('matches only the exact declared alternate and preserves its distinct provenance', async () => {
    const fallback = await registry('resolve', 'compareTaskModelFallback');
    const candidate = unsignedRoute('tighter');
    const alternate = seal({
      ...candidate, region: 'synthetic-region-b',
      operationalBudget: { ...candidate.operationalBudget, max_input_tokens: 1200 },
    });
    const { current, request, primary } = fallbackPair(alternate);
    const result = fallback(request, current, now);
    expect(result).toEqual({ status: 'MATCH', route: alternate });
    expect((result.route as Route).routeVersion).not.toEqual(primary.routeVersion);
  });

  it('matches an APPROVED_MODEL_ONLY alternate with no declared alternatives of its own', async () => {
    const fallback = await registry('resolve', 'compareTaskModelFallback');
    const alternate = seal({
      ...unsignedRoute('leaf'), fallbackPolicy: 'APPROVED_MODEL_ONLY', alternateRouteVersions: [],
    });
    const { current, request } = fallbackPair(alternate);
    expect(fallback(request, current, now)).toEqual({ status: 'MATCH', route: alternate });
  });

  it('refuses NONE, undeclared alternate and self-fallback', async () => {
    const fallback = await registry('resolve', 'compareTaskModelFallback');
    const { current, request, primary, alternate } = fallbackPair();
    const noFallback = seal(baseRoute);
    expectRefusal(fallback({ ...requireRoute(noFallback), alternateRouteVersion: alternate.routeVersion }, snapshot(noFallback, [alternate]), now), 'FALLBACK_FORBIDDEN');
    expectRefusal(fallback({ ...request, alternateRouteVersion: oracle(unsignedRoute('undeclared')) }, current, now), 'FALLBACK_FORBIDDEN');
    expectRefusal(fallback({ ...request, alternateRouteVersion: primary.routeVersion }, current, now), 'FALLBACK_FORBIDDEN');
  });

  it('refuses alternate selection when the explicit primary is absent, conflicted or stale', async () => {
    const fallback = await registry('resolve', 'compareTaskModelFallback');
    const { current, request, primary, alternate } = fallbackPair();
    expectRefusal(fallback(request, { ...current, primaryRoutes: [] }, now), 'ROUTE_MISSING');
    expectRefusal(fallback(request, { ...current, primaryRoutes: [primary, primary] }, now), 'ROUTE_CONFLICT');
    expectRefusal(fallback({ ...request, expectedRouteVersion: alternate.routeVersion }, current, now), 'VERSION_MISMATCH');
    expectRefusal(fallback(request, {
      ...current, evidence: editFact(current.evidence, primary, 'FALLBACK_POLICY', { validUntil: now + 1 }),
    }, now + 1), 'EVIDENCE_STALE');
    expectRefusal(fallback(request, {
      ...current, evidence: editFact(current.evidence, primary, 'FALLBACK_POLICY', { scope: { alternateRouteVersions: [] } }),
    }, now), 'EVIDENCE_INVALID');
  });

  it('requires the declared alternate to exist exactly once with valid metadata and its own evidence', async () => {
    const fallback = await registry('resolve', 'compareTaskModelFallback');
    const { current, request, alternate } = fallbackPair();
    expectRefusal(fallback(request, { ...current, alternateRoutes: [] }, now), 'ROUTE_MISSING');
    expectRefusal(fallback(request, { ...current, alternateRoutes: [alternate, alternate] }, now), 'ROUTE_CONFLICT');
    expectRefusal(fallback(request, { ...current, alternateRoutes: [{ ...alternate, timeoutMs: NaN }] }, now), 'ROUTE_INVALID');
    expectRefusal(fallback(request, {
      ...current, evidence: current.evidence.filter(fact => fact.routeVersion !== alternate.routeVersion),
    }, now), 'EVIDENCE_MISSING');
    expectRefusal(fallback(request, {
      ...current, evidence: editFact(current.evidence, alternate, 'TASK_EVAL', { validUntil: now + 1 }),
    }, now + 1), 'EVIDENCE_STALE');
    expectRefusal(fallback(request, {
      ...current, evidence: editFact(current.evidence, alternate, 'TERMS', { status: 'DENIED' }),
    }, now), 'EVIDENCE_DENIED');
    expectRefusal(fallback(request, {
      ...current, evidence: editFact(current.evidence, alternate, 'TERMS', {
        scope: { ...dataScope, termsVersion, allowedFieldIds: ['synthetic-other-field'] },
      }),
    }, now), 'CONSTRAINT_MISMATCH');
  });

  it('refuses cross-role and chained alternatives', async () => {
    const fallback = await registry('resolve', 'compareTaskModelFallback');
    const crossRole = fallbackPair(seal(unsignedRoute('other-role', 'risk_review')));
    expectRefusal(fallback(crossRole.request, crossRole.current, now), 'FALLBACK_FORBIDDEN');
    const leaf = seal(unsignedRoute('leaf'));
    const step = declareAlternate(leaf.routeVersion, 'step');
    const chain = fallbackPair(step);
    expectRefusal(fallback(chain.request, {
      ...chain.current, alternateRoutes: [step, leaf], evidence: [...chain.current.evidence, ...facts(leaf)],
    }, now), 'FALLBACK_FORBIDDEN');
  });

  it.each([
    ['applicable retrieval bundle', 'consultation_normal', []],
    ['required reranker', 'rag_query', ['RAG_GOLD', 'RAG_ROUTE', 'EMBEDDING_PIN']],
  ] as const)('requires independent alternate evidence for the primary’s %s', async (_name, role, keptKinds) => {
    const fallback = await registry('resolve', 'compareTaskModelFallback');
    const candidate = unsignedRoute('alternate-rag', role);
    const compareAlternate = (alternate: Route) => {
      const primary = seal({
        ...unsignedRoute('primary-rag', role), fallbackPolicy: 'APPROVED_MODEL_ONLY',
        alternateRouteVersions: [alternate.routeVersion],
        evidenceRefs: [...requiredKinds, ...ragKinds, 'FALLBACK_POLICY' as const].map(kind => reference(kind, 'primary-rag')),
      });
      const request = { ...requireRoute(primary), alternateRouteVersion: alternate.routeVersion };
      return fallback(request, snapshot(primary, [alternate]), now);
    };

    const complete = seal({
      ...candidate, evidenceRefs: [...requiredKinds, ...ragKinds].map(kind => reference(kind, 'alternate-rag')),
    });
    expect(compareAlternate(complete)).toEqual({ status: 'MATCH', route: complete });
    const incomplete = seal({
      ...candidate, evidenceRefs: [...requiredKinds, ...keptKinds].map(kind => reference(kind, 'alternate-rag')),
    });
    expectRefusal(compareAlternate(incomplete), 'EVIDENCE_MISSING');
  });

  const widenedAlternative: [string, Partial<UnsignedRoute>][] = [
    ['required capability', { toolCalling: false }],
    ['processing region', { region: 'synthetic-unpermitted-region' }],
    ['effective input allowance', { operationalBudget: { ...operationalBudget, max_input_tokens: 1450 } }],
    ['derived context input ceiling', { contextBudget: { ...contextBudget, reserved_output_tokens: 290 } }],
    ['source budget', { contextBudget: { ...contextBudget, memory_budget: 325 } }],
    ['output allowance', { maxTokens: 250, operationalBudget: { ...operationalBudget, max_output_tokens: 250 } }],
    ['chain deadline', { operationalBudget: { ...operationalBudget, chain_deadline_ms: 3200 } }],
    ['cost allowance', { operationalBudget: { ...operationalBudget, estimated_cost_limit: { ...estimatedCostLimit, amount: 0.6 } } }],
    ['incomparable cost unit', { operationalBudget: { ...operationalBudget, estimated_cost_limit: { ...estimatedCostLimit, unit: 'per_call' } } }],
  ];

  it.each(widenedAlternative)('refuses an alternate that weakens or enlarges %s', async (_name, patch) => {
    const fallback = await registry('resolve', 'compareTaskModelFallback');
    const { current, request } = fallbackPair(seal({ ...unsignedRoute('wider'), ...patch }));
    expectRefusal(fallback(request, current, now), 'CONSTRAINT_MISMATCH');
  });
});

// These policies are legal SYNTHETIC comparison fixtures, not the REAL-only legacy fixture
// and never approval evidence for production (FR-005 / §32.13).
const externalPolicyVersion = 'synthetic-external-policy-v1';

function syntheticExternalPolicyScope(patch: Record<string, unknown> = {}) {
  return {
    ...dataScope, policyVersion: externalPolicyVersion,
    training_use: false, retention: 'synthetic-retention-v1', zero_data_retention: true,
    subprocessors: [], deletion_capability: true, dpa_evidence: 'synthetic-dpa-v1',
    approved_at: now, approved_by: 'synthetic-principal', ...patch,
  };
}

function withExternalPolicy(route: UnsignedRoute): Route {
  return seal({ ...route, evidenceRefs: [...route.evidenceRefs, reference('EXTERNAL_AI_DATA_POLICY', route.modelId)] });
}

function syntheticExternalFacts(route: Route, scopePatch: Record<string, unknown> = {}): Fact[] {
  return editFact(facts(route), route, 'EXTERNAL_AI_DATA_POLICY', { scope: syntheticExternalPolicyScope(scopePatch) });
}

describe('MAJOR-01 bound external policy cannot be bypassed by omitting request version', () => {
  // Isolate each restriction to the external policy; TERMS and USE_POLICY still permit the request.
  const scopeConflicts: [string, Record<string, unknown>][] = [
    ['purpose', { purposes: ['synthetic-other-purpose'] }],
    ['dataClass', { dataClasses: ['IRREVERSIBLY_DEIDENTIFIED'] }],
    ['allowed fields', { allowedFieldIds: ['synthetic-other-field'] }],
    ['externalProcessing', { externalProcessing: false }],
  ];

  it.each(scopeConflicts)('refuses conflicting %s with the exact explicit policy version', async (_name, patch) => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const route = withExternalPolicy(unsignedRoute('external-primary'));
    const current = { ...snapshot(route), evidence: syntheticExternalFacts(route, patch) };
    const request = { ...requireRoute(route), intendedUse: { ...intendedUse, externalAiDataPolicyVersion: externalPolicyVersion } };
    expectRefusal(compare(request, current, now), 'CONSTRAINT_MISMATCH');
  });

  it.each(scopeConflicts)('refuses conflicting %s even without a request policy version', async (_name, patch) => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const route = withExternalPolicy(unsignedRoute('external-primary'));
    const current = { ...snapshot(route), evidence: syntheticExternalFacts(route, patch) };
    expectRefusal(compare(requireRoute(route), current, now), 'CONSTRAINT_MISMATCH');
  });

  it.each(scopeConflicts)('refuses alternate-only conflicting %s while the primary is legal', async (_name, patch) => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const fallback = await registry('resolve', 'compareTaskModelFallback');
    const alternate = withExternalPolicy(unsignedRoute('external-alternate'));
    const primary = withExternalPolicy(declareAlternate(alternate.routeVersion, 'external-primary'));
    const current = {
      ...snapshot(primary, [alternate]),
      evidence: [...syntheticExternalFacts(primary), ...syntheticExternalFacts(alternate, patch)],
    };
    expect(compare(requireRoute(primary), current, now)).toEqual({ status: 'MATCH', route: primary });
    expectRefusal(fallback({ ...requireRoute(primary), alternateRouteVersion: alternate.routeVersion }, current, now), 'CONSTRAINT_MISMATCH');
  });

  it.each([true, false])('preserves legal primary and alternate scopes (explicit version: %s)', async explicit => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const fallback = await registry('resolve', 'compareTaskModelFallback');
    const alternate = withExternalPolicy(unsignedRoute('external-alternate'));
    const primary = withExternalPolicy(declareAlternate(alternate.routeVersion, 'external-primary'));
    const current = {
      ...snapshot(primary, [alternate]), evidence: [...syntheticExternalFacts(primary), ...syntheticExternalFacts(alternate)],
    };
    const use = { ...intendedUse, ...(explicit ? { externalAiDataPolicyVersion: externalPolicyVersion } : {}) };
    expect(compare({ ...requireRoute(primary), intendedUse: use }, current, now)).toEqual({ status: 'MATCH', route: primary });
    expect(fallback({ ...requireRoute(primary), intendedUse: use, alternateRouteVersion: alternate.routeVersion }, current, now))
      .toEqual({ status: 'MATCH', route: alternate });
  });

  it('refuses the wrong exact requested policy version for both primary and alternate', async () => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const fallback = await registry('resolve', 'compareTaskModelFallback');
    const route = withExternalPolicy(unsignedRoute('external-primary'));
    const request = { ...requireRoute(route), intendedUse: { ...intendedUse, externalAiDataPolicyVersion: 'synthetic-external-policy-v2' } };
    expectRefusal(compare(request, { ...snapshot(route), evidence: syntheticExternalFacts(route) }, now), 'CONSTRAINT_MISMATCH');
    const alternate = withExternalPolicy(unsignedRoute('external-alternate'));
    const primaryWithPolicy = withExternalPolicy(declareAlternate(alternate.routeVersion, 'external-primary-v2'));
    const primary = seal({ ...primaryWithPolicy, evidenceRefs: primaryWithPolicy.evidenceRefs.map(ref =>
      ref.kind === 'EXTERNAL_AI_DATA_POLICY' ? { ...ref, version: 'synthetic-external-policy-v2' } : ref) });
    const current = { ...snapshot(primary, [alternate]), evidence: [
      ...syntheticExternalFacts(primary, { policyVersion: 'synthetic-external-policy-v2' }), ...syntheticExternalFacts(alternate),
    ] };
    const primaryRequest = { ...request, expectedRouteVersion: primary.routeVersion };
    expect(compare(primaryRequest, current, now)).toEqual({ status: 'MATCH', route: primary });
    expectRefusal(fallback({ ...primaryRequest, alternateRouteVersion: alternate.routeVersion }, current, now), 'CONSTRAINT_MISMATCH');
  });

  it('keeps permitted synthetic processing without an applicable external policy', async () => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const fallback = await registry('resolve', 'compareTaskModelFallback');
    const { primary, alternate, current, request } = fallbackPair();
    expect(compare(requireRoute(primary), current, now)).toEqual({ status: 'MATCH', route: primary });
    expect(fallback(request, current, now)).toEqual({ status: 'MATCH', route: alternate });
    expectRefusal(compare({ ...requireRoute(primary), intendedUse: { ...intendedUse, externalAiDataPolicyVersion: externalPolicyVersion } }, current, now), 'EVIDENCE_MISSING');
  });

  it.each([
    ['missing', 'EVIDENCE_MISSING'], ['stale', 'EVIDENCE_STALE'],
    ['denied', 'EVIDENCE_DENIED'], ['invalid', 'EVIDENCE_INVALID'],
  ])('refuses %s bound policy without relying on the optional version', async (state, reason) => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const route = withExternalPolicy(unsignedRoute('external-primary'));
    let evidence = syntheticExternalFacts(route);
    if (state === 'missing') evidence = evidence.filter(fact => fact.kind !== 'EXTERNAL_AI_DATA_POLICY');
    if (state === 'stale') evidence = editFact(evidence, route, 'EXTERNAL_AI_DATA_POLICY', { validFrom: now - 100, validUntil: now });
    if (state === 'denied') evidence = editFact(evidence, route, 'EXTERNAL_AI_DATA_POLICY', { status: 'DENIED' });
    if (state === 'invalid') evidence = syntheticExternalFacts(route, { policyVersion: 'synthetic-unsealed-policy' });
    expectRefusal(compare(requireRoute(route), { ...snapshot(route), evidence }, now), reason);
  });

  it.each(['REAL_FAMILY', 'REAL_CHILD'])('never promotes synthetic evidence to %s authority, with or without version', async dataClass => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const route = withExternalPolicy(unsignedRoute('external-primary'));
    const evidence = syntheticExternalFacts(route, { dataClasses: [dataClass] }).map(fact =>
      fact.kind === 'TERMS' || fact.kind === 'USE_POLICY' ? { ...fact, scope: { ...fact.scope, dataClasses: [dataClass] } } : fact);
    for (const explicit of [true, false]) {
      const use = { ...intendedUse, dataClass, ...(explicit ? { externalAiDataPolicyVersion: externalPolicyVersion } : {}) };
      expectRefusal(compare({ ...requireRoute(route), intendedUse: use }, { ...snapshot(route), evidence }, now), 'EVIDENCE_DENIED');
    }
  });
});

type RetrievalFixtureOptions = {
  goldDatasetVersion?: string;
  ragRouteVersion?: string;
  embedding?: Record<string, unknown>;
  reranker?: Record<string, unknown>;
  noReranker?: boolean;
  pinProofVersion?: string;
};

// Re-seal changed reference versions and keep every evidence scope internally coherent.
// Proof IDs/versions may differ; actual retrieval identity is scope.modelId + immutable revision.
function retrievalFixture(label: string, options: RetrievalFixtureOptions = {}, alternateVersion?: string) {
  const scope = {
    goldDatasetVersion: options.goldDatasetVersion ?? ragScope.goldDatasetVersion,
    ragRouteVersion: options.ragRouteVersion ?? ragScope.ragRouteVersion,
  };
  const unsigned = unsignedRoute(label, 'rag_query');
  const refs = unsigned.evidenceRefs.filter(ref => !(options.noReranker && ref.kind === 'RERANKER_PIN')).map(ref => {
    if (ref.kind === 'RAG_GOLD') return { ...ref, version: scope.goldDatasetVersion };
    if (ref.kind === 'RAG_ROUTE') return { ...ref, version: scope.ragRouteVersion };
    if (ref.kind === 'EMBEDDING_PIN' || ref.kind === 'RERANKER_PIN') return { ...ref, version: options.pinProofVersion ?? ref.version };
    return ref;
  });
  const route = seal({
    ...unsigned, evalVersion: `synthetic-eval-${label}`,
    evidenceRefs: alternateVersion ? [...refs, reference('FALLBACK_POLICY', label)] : refs,
    fallbackPolicy: alternateVersion ? 'APPROVED_MODEL_ONLY' : 'NONE',
    alternateRouteVersions: alternateVersion ? [alternateVersion] : [],
  });
  const evidence = facts(route).map(fact => {
    if (!ragKinds.some(kind => kind === fact.kind)) return fact;
    const pinPatch = fact.kind === 'EMBEDDING_PIN' ? options.embedding : fact.kind === 'RERANKER_PIN' ? options.reranker : undefined;
    return { ...fact, scope: { ...fact.scope, ...scope, ...pinPatch } };
  });
  return { route, evidence };
}

function retrievalFallback(options: RetrievalFixtureOptions = {}, primaryOptions: RetrievalFixtureOptions = {}) {
  const alternate = retrievalFixture('retrieval-alternate', options);
  const primary = retrievalFixture('retrieval-primary', primaryOptions, alternate.route.routeVersion);
  return {
    primary, alternate,
    current: {
      primaryRoutes: [primary.route], alternateRoutes: [alternate.route],
      evidence: [...primary.evidence, ...alternate.evidence], evidenceSource: 'SYNTHETIC' as const,
    },
    request: { ...requireRoute(primary.route), alternateRouteVersion: alternate.route.routeVersion },
  };
}

describe('MAJOR-02 fallback preserves primary Gold, RAG and actual retrieval pins', () => {
  it('permits independent generation provider/model/pin/Eval and retrieval proof IDs/versions with identical context', async () => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const fallback = await registry('resolve', 'compareTaskModelFallback');
    const { primary, alternate, current, request } = retrievalFallback({ pinProofVersion: 'synthetic-independent-proof-v2' });
    for (const key of ['provider', 'modelId', 'modelVersionOrRevision', 'evalVersion'] as const) {
      expect(alternate.route[key]).not.toBe(primary.route[key]);
    }
    expect(alternate.route.evidenceRefs.find(ref => ref.kind === 'EMBEDDING_PIN'))
      .not.toEqual(primary.route.evidenceRefs.find(ref => ref.kind === 'EMBEDDING_PIN'));
    expect(compare(requireRoute(primary.route), current, now)).toEqual({ status: 'MATCH', route: primary.route });
    expect(compare(requireRoute(alternate.route), { ...current, primaryRoutes: [alternate.route] }, now))
      .toEqual({ status: 'MATCH', route: alternate.route });
    expect(fallback(request, current, now)).toEqual({ status: 'MATCH', route: alternate.route });
  });

  const contextChanges: [string, RetrievalFixtureOptions][] = [
    ['Gold only', { goldDatasetVersion: 'synthetic-gold-v2' }],
    ['RAG only', { ragRouteVersion: 'synthetic-rag-route-v2' }],
    ['Gold and RAG', { goldDatasetVersion: 'synthetic-gold-v2', ragRouteVersion: 'synthetic-rag-route-v2' }],
    ['embedding modelId', { embedding: { modelId: 'synthetic-other-embedding' }, pinProofVersion: 'synthetic-independent-proof-v2' }],
    ['embedding revision', { embedding: { modelVersionOrRevision: 'synthetic-other-embedding-revision' }, pinProofVersion: 'synthetic-independent-proof-v2' }],
    ['reranker modelId', { reranker: { modelId: 'synthetic-other-reranker' }, pinProofVersion: 'synthetic-independent-proof-v2' }],
    ['reranker revision', { reranker: { modelVersionOrRevision: 'synthetic-other-reranker-revision' }, pinProofVersion: 'synthetic-independent-proof-v2' }],
  ];

  it.each(contextChanges)('refuses independently valid alternate changing %s', async (_name, options) => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const fallback = await registry('resolve', 'compareTaskModelFallback');
    const { primary, alternate, current, request } = retrievalFallback(options);
    expect(compare(requireRoute(primary.route), current, now)).toEqual({ status: 'MATCH', route: primary.route });
    // This must MATCH as its own primary: not malformed scope drift or stale references.
    expect(compare(requireRoute(alternate.route), { ...current, primaryRoutes: [alternate.route] }, now))
      .toEqual({ status: 'MATCH', route: alternate.route });
    expectRefusal(fallback(request, current, now), 'CONSTRAINT_MISMATCH');
  });

  it.each(['EMBEDDING_PIN', 'RERANKER_PIN'] as const)('refuses missing %s model identity or immutable revision', async kind => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const fallback = await registry('resolve', 'compareTaskModelFallback');
    const { alternate, current, request } = retrievalFallback();
    for (const key of ['modelId', 'modelVersionOrRevision']) {
      const evidence = current.evidence.map(fact => {
        if (fact.routeVersion !== alternate.route.routeVersion || fact.kind !== kind) return fact;
        const scope = { ...fact.scope };
        delete scope[key];
        return { ...fact, scope };
      });
      expectRefusal(compare(requireRoute(alternate.route), { ...current, primaryRoutes: [alternate.route], evidence }, now), 'EVIDENCE_INVALID');
      expectRefusal(fallback(request, { ...current, evidence }, now), 'EVIDENCE_INVALID');
    }
  });

  it.each(ragKinds)('refuses missing required alternate %s fact', async kind => {
    const fallback = await registry('resolve', 'compareTaskModelFallback');
    const { alternate, current, request } = retrievalFallback();
    const evidence = current.evidence.filter(fact => !(fact.routeVersion === alternate.route.routeVersion && fact.kind === kind));
    expectRefusal(fallback(request, { ...current, evidence }, now), 'EVIDENCE_MISSING');
  });

  it('refuses dropping an applicable reranker even when the alternate is valid without it', async () => {
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const fallback = await registry('resolve', 'compareTaskModelFallback');
    const { alternate, current, request } = retrievalFallback({ noReranker: true });
    expect(compare(requireRoute(alternate.route), { ...current, primaryRoutes: [alternate.route] }, now))
      .toEqual({ status: 'MATCH', route: alternate.route });
    expectRefusal(fallback(request, current, now), 'EVIDENCE_MISSING');
  });

  it('preserves lawful RAG without a reranker on either route and lawful non-RAG fallback', async () => {
    const fallback = await registry('resolve', 'compareTaskModelFallback');
    const { alternate, current, request } = retrievalFallback({ noReranker: true }, { noReranker: true });
    expect(fallback(request, current, now)).toEqual({ status: 'MATCH', route: alternate.route });
    const nonRag = fallbackPair();
    expect(fallback(nonRag.request, nonRag.current, now)).toEqual({ status: 'MATCH', route: nonRag.alternate });
  });
});

describe('T2806 public production boundary', () => {
  it.each(roles)('returns an honest public result for %s', async taskRole => {
    const resolve = await registry('index', 'resolveTaskModelRoute');
    const route = seal(unsignedRoute('production-probe', taskRole));
    const request = requireRoute(route);
    const expected = taskRole === 'bounded_decision' ? 'VERSION_MISMATCH' : 'ROUTE_MISSING';
    expectRefusal(resolve(request, now), expected);
    expectRefusal(resolve(request, now), expected);
  });

  it('returns no production fallback for an exact synthetic alternative request', async () => {
    const fallback = await registry('index', 'resolveTaskModelFallback');
    expectRefusal(fallback(fallbackPair().request, now), 'ROUTE_MISSING');
  });

  it('classifies malformed and unsupported public requests without echoing raw fields', async () => {
    const resolve = await registry('index', 'resolveTaskModelRoute');
    const route = seal(baseRoute);
    const request = requireRoute(route);
    const marker = 'synthetic-raw-request-marker';
    const result = resolve({ ...request, intendedUse: { ...intendedUse, prompt: marker } }, now);
    expectRefusal(result, 'INVALID_REQUEST');
    expectRefusal(resolve({ ...request, taskRole: marker }, now), 'UNKNOWN_ROLE');
    expectRefusal(resolve({ ...request, expectedRouteVersion: 'not-an-exact-version' }, now), 'INVALID_REQUEST');
    expect(JSON.stringify(result)).not.toContain(marker);
  });

  it('cannot elevate internal synthetic matching through public requests, extra arguments or environment', async () => {
    const resolve = await registry('index', 'resolveTaskModelRoute');
    const fallback = await registry('index', 'resolveTaskModelFallback');
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const { primary, request, current } = fallbackPair();
    expect(compare(requireRoute(primary), current, now)).toMatchObject({ status: 'MATCH' });
    const injection = {
      snapshot: current, evidence: current.evidence, approved: true, clock: now, mode: 'TEST',
      provider: primary.provider, modelId: primary.modelId, allowProduction: true,
    };
    vi.stubEnv('TASK_MODEL_REGISTRY_TEST_MODE', 'true');
    vi.stubEnv('TASK_MODEL_REGISTRY_ALLOW_SYNTHETIC', 'true');
    try {
      expectRefusal(resolve({ ...requireRoute(primary), ...injection }, now), 'INVALID_REQUEST');
      expectRefusal(fallback({ ...request, ...injection }, now), 'INVALID_REQUEST');
      expectRefusal(resolve(requireRoute(primary), current, now), 'ROUTE_MISSING');
      expectRefusal(fallback(request, current, now), 'ROUTE_MISSING');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('exports only the two consumer-facing runtime functions', async () => {
    const exports = await loadRegistryModule('index', 'consumer exports');
    expect(Object.keys(exports).sort()).toEqual(['resolveTaskModelFallback', 'resolveTaskModelRoute']);
  });
});

const a2001RouteInput = {
  taskRole: 'bounded_decision', provider: 'bailian', modelId: 'deepseek-v4.1-flash-1017',
  modelVersionOrRevision: 'deepseek-v4.1-flash-1017', region: 'cn-beijing',
  structuredOutput: true, streaming: false, toolCalling: false, timeoutMs: 60000, maxTokens: 512,
  priceVersion: 'a2001-bailian-price-2026-12-02', evalVersion: 'a2001-reply-intent-task-content-v3',
  fallbackPolicy: 'NONE' as 'NONE' | 'APPROVED_MODEL_ONLY',
  contextBudget: {
    max_context_tokens: 4608, reserved_output_tokens: 512,
    memory_budget: 0, rag_budget: 0, recent_conversation_budget: 0,
  },
  operationalBudget: {
    max_foreground_calls: 1, max_retries: 0, per_call_timeout_ms: 60000, chain_deadline_ms: 1800000,
    max_input_tokens: 4096, max_output_tokens: 512,
    estimated_cost_limit: { amount: 0.013, currency: 'CNY', unit: 'per_call' },
  },
  evidenceRefs: [
    { kind: 'CAPABILITIES', id: 'a2001-bailian-capabilities-20261207', version: 'v1' },
    { kind: 'PIN', id: 'a2001-bailian-pin-20261207', version: 'v1' },
    { kind: 'PRICE', id: 'a2001-bailian-price-20261207', version: 'a2001-bailian-price-2026-12-02' },
    { kind: 'REGION', id: 'a2001-bailian-region-20261207', version: 'v1' },
    { kind: 'TASK_EVAL', id: 'a2001-bailian-task-eval-20261207', version: 'v1' },
    { kind: 'TERMS', id: 'a2001-bailian-terms-20261207', version: 'a2001-bailian-terms-2026-12-02' },
    { kind: 'USE_POLICY', id: 'a2001-controlled-eval-use-policy-20261207', version: 'a2001-controlled-eval-policy-v1' },
  ] as EvidenceRef[],
  alternateRouteVersions: [] as string[],
};

const sealedA2001 = seal(a2001RouteInput);
const a2001ValidFrom = Date.parse('2026-12-07T00:00:00Z');
const a2001ValidUntil = Date.parse('2027-03-07T00:00:00Z');
const a2001Now = Date.parse('2026-12-07T12:00:00Z');

const a2001Use = {
  purpose: 'a2001_reply_intent', dataClass: 'SYNTHETIC', externalProcessing: true,
  requiredCapabilities: { structuredOutput: true, streaming: false, toolCalling: false },
  permittedRegions: ['cn-beijing'], policyVersion: 'a2001-controlled-eval-policy-v1', fieldIds: [] as string[],
  chainConstraints: {
    ...a2001RouteInput.operationalBudget,
    estimated_cost_limit: { ...a2001RouteInput.operationalBudget.estimated_cost_limit },
  },
};

function a2001Request(use: Record<string, unknown> = a2001Use) {
  return { taskRole: 'bounded_decision', expectedRouteVersion: sealedA2001.routeVersion, intendedUse: use };
}

function a2001Scope(kind: EvidenceKind): Record<string, unknown> {
  switch (kind) {
    case 'PIN': return { immutable: true };
    case 'CAPABILITIES': return { measured: true, structuredOutput: true, streaming: false, toolCalling: false };
    case 'TASK_EVAL':
      return { evalVersion: a2001RouteInput.evalVersion, evaluation: 'XIAOSHUYIN_TASK', passed: true };
    case 'REGION': return { permitted: true };
    case 'PRICE':
      return {
        priceVersion: a2001RouteInput.priceVersion,
        estimatedCostLimit: { ...a2001RouteInput.operationalBudget.estimated_cost_limit },
      };
    case 'TERMS':
      return {
        purposes: ['a2001_reply_intent'], dataClasses: ['SYNTHETIC'], allowedFieldIds: [],
        externalProcessing: true, termsVersion: 'a2001-bailian-terms-2026-12-02',
      };
    case 'USE_POLICY':
      return {
        purposes: ['a2001_reply_intent'], dataClasses: ['SYNTHETIC'], allowedFieldIds: [],
        externalProcessing: true, policyVersion: 'a2001-controlled-eval-policy-v1',
      };
    default: throw new Error(`Unsupported A2001 evidence kind ${kind}`);
  }
}

function a2001Facts(route: Route, source: 'SYNTHETIC' | 'ACTUAL' = 'ACTUAL') {
  return route.evidenceRefs.map(ref => ({
    ...ref, source, status: 'CURRENT', validFrom: a2001ValidFrom, validUntil: a2001ValidUntil,
    routeVersion: route.routeVersion, taskRole: route.taskRole, provider: route.provider,
    modelId: route.modelId, modelVersionOrRevision: route.modelVersionOrRevision, region: route.region,
    scope: a2001Scope(ref.kind),
  }));
}

function a2001Snapshot(route: Route, source: 'SYNTHETIC' | 'ACTUAL' = 'ACTUAL') {
  return {
    primaryRoutes: [route], alternateRoutes: [], evidence: a2001Facts(route, source),
    evidenceSource: source,
  };
}

describe('T2808 A2001 controlled real-route admission', () => {
  it('seals the admitted route with the independent oracle', () => {
    expect(sealedA2001.routeVersion)
      .toBe('sha256:603267baa58ced225304cf6fb7a3da37dfe586d0c88113d4b3e3e2c9c28ea8e9');
  });

  it('resolves the admitted route ELIGIBLE only for controlled synthetic use', async () => {
    const resolve = await registry('index', 'resolveTaskModelRoute');
    const result = resolve(a2001Request(), a2001Now);
    expect(result).toEqual({ status: 'ELIGIBLE', route: sealedA2001 });
    expect(Object.isFrozen(result.route)).toBe(true);
    expect(resolve(a2001Request(), a2001Now)).toEqual(result);
  });

  it.each(['REAL_FAMILY', 'REAL_CHILD'])('denies %s data for the admitted route', async dataClass => {
    const resolve = await registry('index', 'resolveTaskModelRoute');
    expectRefusal(resolve(
      a2001Request({ ...a2001Use, dataClass }), a2001Now,
    ), 'EVIDENCE_DENIED');
  });

  const a2001ConstraintViolations: [string, Partial<typeof a2001Use>][] = [
    ['purpose', { purpose: 'other-purpose' }],
    ['data class', { dataClass: 'APPROVED_NON_SENSITIVE' }],
    ['field scope', { fieldIds: ['family_name'] }],
    ['region scope', { permittedRegions: ['cn-shanghai'] }],
    ['policy version', { policyVersion: 'a2001-controlled-eval-policy-v2' }],
    ['capability', { requiredCapabilities: { structuredOutput: true, streaming: true, toolCalling: false } }],
    ['budget', {
      chainConstraints: {
        ...a2001Use.chainConstraints,
        estimated_cost_limit: { ...a2001Use.chainConstraints.estimated_cost_limit, amount: 0.012 },
      },
    }],
  ];

  it.each(a2001ConstraintViolations)('refuses an unpermitted %s', async (_name, patch) => {
    const resolve = await registry('index', 'resolveTaskModelRoute');
    expectRefusal(resolve(a2001Request({ ...a2001Use, ...patch }), a2001Now), 'CONSTRAINT_MISMATCH');
  });

  it('matches at validFrom, expires at validUntil and rejects a malformed clock', async () => {
    const resolve = await registry('index', 'resolveTaskModelRoute');
    expect(resolve(a2001Request(), a2001ValidFrom)).toMatchObject({ status: 'ELIGIBLE' });
    expectRefusal(resolve(a2001Request(), a2001ValidFrom - 1), 'EVIDENCE_STALE');
    expect(resolve(a2001Request(), a2001ValidUntil - 1)).toMatchObject({ status: 'ELIGIBLE' });
    expectRefusal(resolve(a2001Request(), a2001ValidUntil), 'EVIDENCE_STALE');
    expectRefusal(resolve(a2001Request(), Number.NaN), 'EVIDENCE_INVALID');
  });

  it('does not admit an external real-data policy version on the synthetic-only route', async () => {
    const resolve = await registry('index', 'resolveTaskModelRoute');
    expectRefusal(resolve(a2001Request({
      ...a2001Use, externalAiDataPolicyVersion: 'a2001-real-data-policy-v1',
    }), a2001Now), 'EVIDENCE_MISSING');
  });

  it('refuses the admitted fallback request because the route declares NONE', async () => {
    const fallback = await registry('index', 'resolveTaskModelFallback');
    expectRefusal(fallback(
      { ...a2001Request(), alternateRouteVersion: sealedA2001.routeVersion }, a2001Now,
    ), 'FALLBACK_FORBIDDEN');
  });

  it('cannot inject the internal snapshot or elevate a synthetic route through public arguments', async () => {
    const resolve = await registry('index', 'resolveTaskModelRoute');
    const compare = await registry('resolve', 'compareTaskModelRoute');
    const actual = a2001Snapshot(sealedA2001, 'ACTUAL');
    const synthetic = a2001Snapshot(sealedA2001, 'SYNTHETIC');
    expect(compare(a2001Request(), actual, a2001Now)).toMatchObject({ status: 'MATCH' });
    expect(compare(a2001Request(), synthetic, a2001Now)).toMatchObject({ status: 'MATCH' });
    expectRefusal(compare(
      a2001Request(), { ...actual, evidence: a2001Facts(sealedA2001, 'SYNTHETIC') }, a2001Now,
    ), 'EVIDENCE_INVALID');

    expectRefusal(resolve(a2001Request(), { snapshot: actual }), 'EVIDENCE_INVALID');
    expectRefusal(resolve({ ...a2001Request(), snapshot: actual }, a2001Now), 'INVALID_REQUEST');
    let untrustedReads = 0;
    const untrustedArgument = new Proxy({}, {
      get() {
        untrustedReads++;
        throw new Error('untrusted trailing argument must not be read');
      },
    });
    expect(resolve(a2001Request(), a2001Now, untrustedArgument))
      .toEqual({ status: 'ELIGIBLE', route: sealedA2001 });
    expect(untrustedReads).toBe(0);

    const syntheticRoute = seal(unsignedRoute('a2001-synthetic-bounded', 'bounded_decision'));
    expectRefusal(resolve(requireRoute(syntheticRoute), a2001Now), 'VERSION_MISMATCH');
  });

  it('binds the route to the sanitized controlled-eval receipt', () => {
    const evidence = JSON.parse(readFileSync(
      new URL('../evidence/a2001-real-route-admission.json', import.meta.url), 'utf8',
    ));
    expect(evidence.admission.routeVersion).toBe(sealedA2001.routeVersion);
    expect(evidence.admission.evalVersion).toBe(a2001RouteInput.evalVersion);
    expect(evidence.admission.purpose).toBe(a2001Use.purpose);
    expect(evidence.admission.dataClass).toBe('SYNTHETIC');
    expect(evidence.admission.externalProcessing).toBe(true);
    expect(evidence.admission.allowedFieldIds).toEqual([]);
    expect(evidence.admission.realFamilyDenied).toBe(true);
    expect(evidence.admission.productionActivation).toBe(false);
    expect(evidence.counts).toMatchObject({
      attempts: 30, mainPass: 24, repeatPass: 4, probePass: 2, schemaPass: 30, usagePass: 30,
    });
    expect(evidence.budget.actualInvoice).toBe('UNVERIFIED');
    expect(evidence.authorization)
      .toMatch(/^https:\/\/github\.com\/pyxm1618\/xiaoshuyin\/pull\/322#issuecomment-\d+$/);
    expect(evidence.slots).toHaveLength(30);
    expect(evidence.slots.every((slot: { requestIdSha256: string }) =>
      /^[a-f0-9]{64}$/.test(slot.requestIdSha256))).toBe(true);
    expect(evidence.rawRequestBodiesIncluded).toBe(false);
    expect(evidence.rawResponsesIncluded).toBe(false);
  });
});

describe('ordinary response isolated task comparison', () => {
  const route = seal(unsignedRoute('normal-response'));
  const use = { ...intendedUse, purpose: 'generate_response', externalProcessing: false };
  const request = { ...requireRoute(route), intendedUse: use };
  const isolated = snapshot(route);
  for (const fact of isolated.evidence) {
    if (fact.kind === 'TERMS' || fact.kind === 'USE_POLICY') {
      fact.scope = { ...fact.scope, purposes: ['generate_response'], externalProcessing: false };
    }
  }
  const owner = {
    source: 'SYNTHETIC', risk: 'LOW', taskName: 'generate_response', taskRole: 'consultation_normal',
    taskOwnerVersion: 'synthetic-owner-v1', promptVersion: 'synthetic-prompt-v1',
    policyVersion: 'synthetic-policy-v1', purpose: 'generate_response', routeVersion: route.routeVersion,
  };
  const binding = {
    source: 'SYNTHETIC', taskName: 'generate_response', taskRole: 'consultation_normal',
    taskOwnerVersion: 'synthetic-owner-v1', promptVersion: 'synthetic-prompt-v1',
    policyVersion: 'synthetic-policy-v1', purpose: 'generate_response', routeVersion: route.routeVersion,
    evalRef: reference('TASK_EVAL', 'normal-response'), evalVersion: 'synthetic-eval-v1',
    status: 'CURRENT', validFrom: now, validUntil: then,
  };

  it('matches only inside the isolated comparator without enabling public response or fallback', async () => {
    const compare = await registry('resolve', 'compareNormalResponseRoute');
    expect(compare(owner, request, isolated, binding, now)).toEqual({ status: 'MATCH', route });
    const api = await loadRegistryModule('index', 'resolveTaskModelRoute');
    expect(api).not.toHaveProperty('compareNormalResponseRoute');
    expect((await registry('index', 'resolveTaskModelRoute'))(request, now).status).toBe('REFUSED');
    expect((await registry('index', 'resolveTaskModelFallback'))({
      ...request, alternateRouteVersion: route.routeVersion,
    }, now).status).toBe('REFUSED');
  });

  it('requires independent current evidence specific to the task, owner, prompt, policy and route', async () => {
    const compare = await registry('resolve', 'compareNormalResponseRoute');
    for (const patch of [
      { taskName: 'explain_formulation' }, { taskRole: 'bounded_decision' }, { purpose: 'a2001_reply_intent' },
      { taskOwnerVersion: 'other-v2' }, { promptVersion: 'other-v2' }, { policyVersion: 'other-v2' },
      { routeVersion: seal(baseRoute).routeVersion }, { source: 'ACTUAL' }, { extra: true },
    ]) {
      expect(compare({ ...owner, ...patch }, request, isolated, binding, now).status).toBe('REFUSED');
      expect(compare(owner, request, isolated, { ...binding, ...patch }, now).status).toBe('REFUSED');
    }
    for (const patch of [
      { evalRef: reference('TASK_EVAL', 'other') }, { evalVersion: 'other-v2' },
      { evalRef: { ...binding.evalRef, version: 'other-v2' } }, { status: 'REVOKED' },
      { validUntil: now }, { validFrom: now + 1 }, { validUntil: Infinity },
    ]) expect(compare(owner, request, isolated, { ...binding, ...patch }, now).status).toBe('REFUSED');
    const getter = vi.fn(() => 'LOW');
    for (const invalid of [null, { ...owner, risk: 'UNKNOWN' }, { ...owner, risk: 'HIGH' },
      Object.defineProperty({ ...owner }, 'risk', { get: getter })]) {
      expect(compare(invalid, request, isolated, binding, now).status).toBe('REFUSED');
    }
    expect(getter).not.toHaveBeenCalled();
    expect(compare(owner, request, isolated, undefined, now).status).toBe('REFUSED');
    expect(compare(owner, request, isolated, binding, NaN).status).toBe('REFUSED');
  });

  it('keeps first-answer evidence separate and denies even a correctly resealed fallback policy', async () => {
    const compare = await registry('resolve', 'compareNormalResponseRoute');
    expect(compare(owner, a2001Request(), a2001Snapshot(sealedA2001), binding, a2001Now).status).toBe('REFUSED');
    expect(compare(owner, request, a2001Snapshot(sealedA2001, 'SYNTHETIC'), binding, now).status).toBe('REFUSED');
    const publicRoute = await registry('index', 'resolveTaskModelRoute');
    expect(publicRoute(a2001Request(use), a2001Now).status).toBe('REFUSED');

    const fallback = seal({ ...unsignedRoute('normal-response'), fallbackPolicy: 'APPROVED_MODEL_ONLY' });
    const routeVersion = fallback.routeVersion;
    const fallbackRequest = { ...request, expectedRouteVersion: routeVersion };
    const fallbackSnapshot = {
      ...isolated, primaryRoutes: [fallback], evidence: isolated.evidence.map(fact => ({ ...fact, routeVersion })),
    };
    const generic = await registry('resolve', 'compareTaskModelRoute');
    expect(generic(fallbackRequest, fallbackSnapshot, now).status).toBe('MATCH');
    expectRefusal(compare({ ...owner, routeVersion }, fallbackRequest, fallbackSnapshot,
      { ...binding, routeVersion }, now), 'FALLBACK_FORBIDDEN');
  });

  it('rejects expanded use, chain budgets, fallback and mixed or stale evidence', async () => {
    const compare = await registry('resolve', 'compareNormalResponseRoute');
    for (const patch of [
      { purpose: 'a2001_reply_intent' }, { purpose: 'FAMILY_MANAGEMENT' }, { dataClass: 'REAL_CHILD' },
      { dataClass: 'REAL_FAMILY' }, { externalProcessing: true }, { fieldIds: ['other'] },
      { permittedRegions: ['other'] }, { chainConstraints: { ...use.chainConstraints, max_foreground_calls: 3 } },
      { chainConstraints: { ...use.chainConstraints, max_retries: 2 } },
      { chainConstraints: { ...use.chainConstraints, max_output_tokens: 20 } },
    ]) expect(compare(owner, { ...request, intendedUse: { ...use, ...patch } }, isolated, binding, now).status).toBe('REFUSED');
    for (const patch of [
      { evidenceSource: 'ACTUAL' }, { alternateRoutes: [seal(baseRoute)] },
      { primaryRoutes: [route, seal(unsignedRoute('other', 'bounded_decision'))] },
      { primaryRoutes: [{ ...route, modelVersionOrRevision: 'other-v2' }] },
      { primaryRoutes: [{ ...route, fallbackPolicy: 'APPROVED_MODEL_ONLY' }] },
      { evidence: editFact(isolated.evidence, route, 'TASK_EVAL', { status: 'REVOKED' }) },
      { evidence: editFact(isolated.evidence, route, 'CAPABILITIES', { scope: { measured: false } }) },
      { evidence: editFact(isolated.evidence, route, 'PIN', { source: 'ACTUAL' }) },
      { evidence: [...isolated.evidence, ...facts(seal(baseRoute))] },
    ]) expect(compare(owner, request, { ...isolated, ...patch }, binding, now).status).toBe('REFUSED');
  });
});
