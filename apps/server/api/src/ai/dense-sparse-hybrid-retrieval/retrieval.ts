import { isDeepStrictEqual } from 'node:util';
import type { PoolClient } from 'pg';
import type { ProfessionalContentPackageRef, ProfessionalKnowledgeSourceSnapshot, ProfessionalKnowledgeVersionSnapshot } from '@xiaoshuyin/domain';
import { withDenseRetrievalAdmission, type DenseRetrievalAdmissionInput } from '../dense-retrieval/admission.js';
import { deriveKnowledgeChunks } from '../dense-retrieval/projection.js';
import { loadEmbeddingRuntimeConfig, type createEmbeddingProvider, type EmbeddingErrorCode, type EmbeddingRequest, type EmbeddingRuntimeConfig } from '../embedding/index.js';
import { RerankerTechnicalError, type createReranker, type RerankRequest, type RerankResult } from '../reranker/index.js';
import { fuseDenseSparseWindows } from './fusion.js';
import {
  HybridRetrievalError, denseSparseFingerprint, hashIdentity, normalizeDenseSparseResponse, rankVerifiedPairs,
  type FailureCode, type RoundBinding,
} from './representation.js';

const purpose = 'NONPERSONAL_SYNTHETIC_CANDIDATE_A';
const budgetMarginMs = 1_000;
const rerankPolicy = [2, 21_000, 10_000, 1_000, true, false] as const;
const rerankInstruction = 'Rank candidates by relevance to the query.';
const maxChunks = 8;
const sha256 = /^[0-9a-f]{64}$/;
const embeddingIdentityErrors = new Set<EmbeddingErrorCode>([
  'SPARSE_NOT_RETURNED', 'DENSE_INVALID_VALUE', 'DIMENSION_MISMATCH', 'DENSE_CARDINALITY_MISMATCH',
  'SPARSE_MALFORMED', 'SPARSE_INDEX_INVALID', 'SPARSE_INDEX_DUPLICATE', 'SPARSE_VALUE_INVALID',
  'SPARSE_LIMIT_EXCEEDED', 'RESPONSE_MALFORMED', 'MALFORMED_PROVIDER_RESPONSE',
  'AMBIGUOUS_PROVIDER_RESPONSE', 'MODEL_ECHO_MISMATCH',
]);

type Stage = 'document' | 'query' | 'rerank';
type PhysicalPolicy = readonly [attempts: number, budgetMs: number, timeoutMs: number, retryDelayMs: number,
  sameContentRetry: true, reauthorizeEachPhysicalAttempt: false];

type PermissionContext = {
  readonly attemptId: string;
  readonly familyId: string;
  readonly caseId: string;
  readonly actorAccountId: string;
  readonly targetPersonId: string;
  readonly purpose: typeof purpose;
  readonly role: Stage;
  readonly endpointHash: string;
  readonly physicalPolicy: PhysicalPolicy;
  readonly payloadDigest: string;
  readonly sourceVersionKeys: readonly string[];
  readonly configurationFingerprint: string;
  readonly authorityFingerprint: string;
  readonly corpusDigest: string;
  readonly queryDigest: string;
};

export type PermissionRequest = PermissionContext & { readonly wirePayloadDigest: string };

export type PermissionReceipt = {
  readonly request: PermissionRequest;
  readonly wirePayloadDigest: string;
  readonly proofRef: string;
  readonly revision: number;
  readonly validFrom: number;
  readonly expiresAt: number;
  readonly sourceRights: readonly {
    readonly sourceVersionKey: string;
    readonly rightRef: string;
    readonly revision: number;
    readonly validFrom: number;
    readonly expiresAt: number;
  }[];
};

type PermissionReader = (tx: PoolClient, request: PermissionRequest) => Promise<PermissionReceipt | null>;

export type HybridInput = {
  readonly scope: DenseRetrievalAdmissionInput;
  readonly query: string;
  readonly trial: {
    readonly attemptId: string;
    readonly approvedQueryDigest: string;
    readonly expiresAt: number;
  };
  readonly embeddingEnv: Readonly<NodeJS.ProcessEnv>;
  readonly rerankerBaseUrl: string;
  readonly rerankerProvider: RerankResult['provider'];
  readonly resolveApprovedWirePayloadDigest: (request: PermissionContext) => string | undefined;
  readonly readDocumentPermission: PermissionReader;
  readonly readQueryPermission: PermissionReader;
  readonly readRerankPermission: PermissionReader;
  readonly providers: {
    readonly createEmbedding: typeof createEmbeddingProvider;
    readonly createReranker: typeof createReranker;
  };
};

type SourceReference = Pick<ProfessionalKnowledgeSourceSnapshot, 'sourceRef' | 'sourceVersion' | 'sourceHash' | 'locator'>;
type BoundSource = SourceReference & { readonly key: string };

type Chunk = ReturnType<typeof deriveKnowledgeChunks>[number] & {
  readonly id: string;
  readonly versionId: string;
  readonly knowledgeId: string;
  readonly semanticVersion: string;
  readonly revision: number;
  readonly scenePackageVersion: string;
  readonly contentHash: string;
  readonly sourceSetHash: string;
  readonly packageRef: ProfessionalContentPackageRef | null;
  readonly sources: readonly BoundSource[];
};

type Candidate = Omit<Chunk, 'text' | 'sources'> & { readonly sources: readonly SourceReference[]; readonly rank: number; readonly score: number };
type HybridOutcome =
  | { readonly status: 'EMPTY' }
  | { readonly status: 'OK'; readonly candidates: readonly Candidate[] }
  | { readonly status: FailureCode; readonly reason: string };

function fail(code: FailureCode, reason: string): never {
  throw new HybridRetrievalError(code, reason);
}

function readCorpus(versions: readonly ProfessionalKnowledgeVersionSnapshot[], limit: number): readonly Chunk[] {
  const chunks: Chunk[] = [];
  for (const version of versions) {
    const { knowledgeId, semanticVersion, revision, contentHash, sourceSetHash, id: versionId } = version;
    const { sceneCode, scenePackageVersion, professionalContentPackageRef } = version.scope;
    const packageRef = professionalContentPackageRef ? { ...professionalContentPackageRef } : null;
    const sources = version.sources.map(({ sourceRef, sourceVersion, sourceHash, locator }) => ({
      key: hashIdentity(['professional-source/v1', sourceRef, sourceVersion, sourceHash, locator]),
      sourceRef, sourceVersion, sourceHash, locator,
    })).sort((left, right) => left.key < right.key ? -1 : left.key === right.key ? 0 : 1);
    if (!sources.length || new Set(sources.map(source => source.key)).size !== sources.length) {
      fail('CONFLICT', 'INVALID_CHUNK_SOURCE_SET');
    }
    for (const chunk of deriveKnowledgeChunks(version.content, limit)) {
      const id = hashIdentity(['v1', sceneCode, scenePackageVersion, knowledgeId, versionId, semanticVersion,
        revision, contentHash, sourceSetHash, packageRef, chunk.pointer, chunk.pointerHash, chunk.chunkHash]);
      chunks.push({ ...chunk, id, versionId, knowledgeId, semanticVersion, revision, scenePackageVersion,
        contentHash, sourceSetHash, packageRef, sources });
      if (chunks.length > maxChunks) fail('BLOCKED', 'CORPUS_EXCEEDS_TRIAL_LIMIT');
    }
  }
  chunks.sort((left, right) => left.id < right.id ? -1 : left.id === right.id ? 0 : 1);
  if (new Set(chunks.map(chunk => chunk.id)).size !== chunks.length) fail('CONFLICT', 'DUPLICATE_CHUNK_IDENTITY');
  return chunks;
}

async function advancingDatabaseTime(connection: Pick<PoolClient, 'query'>) {
  const started = performance.now();
  const { rows: [row] } = await connection.query<{ now: Date }>('SELECT clock_timestamp() AS now');
  const dbTime = row?.now?.getTime();
  if (dbTime === undefined || !Number.isFinite(dbTime)) fail('BLOCKED', 'DATABASE_CLOCK_UNAVAILABLE');
  return () => Math.ceil(dbTime + performance.now() - started);
}

function ensureTime(now: number, expiresAt: number, budget = 0) {
  if (expiresAt <= now) fail('STALE', 'CURRENT_AUTHORITY_EXPIRED');
  if (expiresAt <= now + budget) fail('BLOCKED', 'PHYSICAL_RETRY_WINDOW_UNCOVERED');
}

function embeddingPolicy(config: EmbeddingRuntimeConfig): PhysicalPolicy {
  return [config.maxAttempts, config.totalBudgetMs, config.requestTimeoutMs, config.retryBaseDelayMs, true, false];
}

function embeddingRequest(config: EmbeddingRuntimeConfig, attemptId: string, items: readonly string[]): EmbeddingRequest {
  return Object.freeze({ requestId: attemptId + ':' + config.textType, configuredModelId: config.modelId,
    configuredModelVersionOrRevision: config.modelVersionOrRevision, outputType: 'dense+sparse',
    denseDimension: config.denseDimension, items: Object.freeze([...items]) });
}

function validateReceipt(request: PermissionRequest, receipt: PermissionReceipt, now: number) {
  const window = (starts: number, ends: number) => Number.isFinite(starts) && Number.isFinite(ends) && starts <= now && now < ends;
  if (!Array.isArray(receipt.sourceRights) || receipt.sourceRights.some(right => right === null || typeof right !== 'object')) {
    fail('DENIED', 'PROCESSING_PERMISSION_INVALID');
  }
  const ids = receipt.sourceRights.map(right => right.sourceVersionKey);
  const expectedSources = request.sourceVersionKeys.length ? request.sourceVersionKeys : ['00000000-0000-0000-0000-000000000000'];
  if (!isDeepStrictEqual(request, receipt.request) || receipt.wirePayloadDigest !== request.wirePayloadDigest ||
      !sha256.test(receipt.wirePayloadDigest) || typeof receipt.proofRef !== 'string' || !receipt.proofRef.trim() ||
      !Number.isSafeInteger(receipt.revision) || receipt.revision < 1 ||
      !window(receipt.validFrom, receipt.expiresAt) || new Set(ids).size !== ids.length ||
      !isDeepStrictEqual([...ids].sort(), expectedSources) ||
      receipt.sourceRights.some(right => typeof right.rightRef !== 'string' || !right.rightRef.trim() || !Number.isSafeInteger(right.revision) ||
        right.revision < 1 || !window(right.validFrom, right.expiresAt))) {
    fail('DENIED', 'PROCESSING_PERMISSION_INVALID');
  }
}

function rerankCandidates(ids: readonly string[], corpus: readonly Chunk[], query: string, attemptId: string): RerankRequest {
  const chunks = new Map(corpus.map(chunk => [chunk.id, chunk]));
  return Object.freeze({ query, candidates: Object.freeze(ids.map(id => {
    const chunk = chunks.get(id);
    if (!chunk) fail('CONFLICT', 'FUSED_CHUNK_UNAVAILABLE');
    return Object.freeze({ candidateId: hashIdentity(['023', attemptId, chunk.id]), candidateText: chunk.text });
  })), options: Object.freeze({ instruct: rerankInstruction }) });
}

function selectReranked(
  corpus: readonly Chunk[], fusedIds: readonly string[], request: RerankRequest, result: RerankResult,
  expectedProvider: RerankResult['provider'],
): readonly Candidate[] {
  const chunks = new Map(corpus.map(chunk => [chunk.id, chunk]));
  const positions = new Map(request.candidates.map(({ candidateId }, index) => [candidateId, index]));
  const seen = new Set<string>();
  if (!result || result.provider !== expectedProvider || result.configuredModelId !== 'qwen3-rerank' ||
      result.configuredModelRevision !== null || typeof result.providerRequestId !== 'string' ||
      !result.providerRequestId.trim() || !Array.isArray(result.results) || result.results.length !== positions.size) {
    fail('CONFLICT', 'INVALID_RERANK_RESULT');
  }
  const candidates = result.results.map((row, index) => {
    if (!row || typeof row !== 'object') fail('CONFLICT', 'INVALID_RERANK_RESULT');
    const { candidateId, score, rank } = row;
    const previous = result.results[index - 1];
    const position = positions.get(candidateId);
    const chunk = position === undefined ? undefined : chunks.get(fusedIds[position]!);
    if (position === undefined || !chunk || seen.has(candidateId) || rank !== index + 1 ||
        !Number.isFinite(score) || score < 0 || score > 1 || (previous && (previous.score < score ||
          (previous.score === score && positions.get(previous.candidateId)! >= position)))) {
      fail('CONFLICT', 'INVALID_RERANK_RESULT');
    }
    seen.add(candidateId);
    const { text: _text, sources, ...reference } = chunk;
    return { ...reference, sources: sources.map(({ sourceRef, sourceVersion, sourceHash, locator }) => ({ sourceRef, sourceVersion, sourceHash, locator })), rank, score };
  });
  return candidates.slice(0, 2);
}

function scopeAuthorityBinding(scope: DenseRetrievalAdmissionInput) {
  const owner = scope.dependencies;
  return [
    scope.actor.accountId, scope.actor.personId, scope.familyId, scope.caseId, scope.targetPersonId,
    owner?.resolveEligibilityFacts, owner?.resolveSceneBinding,
    owner?.approvalProvider?.resolve, owner?.approvalProvider?.revalidate, owner?.qualificationProvider?.resolve,
  ] as const;
}

async function retrieve(input: HybridInput): Promise<HybridOutcome> {
  const { query } = input;
  const providers = { ...input.providers };
  const scope = { ...input.scope, actor: { ...input.scope.actor },
    ...(input.scope.dependencies && { dependencies: { ...input.scope.dependencies } }) };
  const trial = { ...input.trial };
  const authorityBinding = scopeAuthorityBinding(input.scope);
  const approvalProvider = input.scope.dependencies?.approvalProvider;
  const qualificationProvider = input.scope.dependencies?.qualificationProvider;
  const approvedWire = input.resolveApprovedWirePayloadDigest;
  if (typeof approvedWire !== 'function') fail('BLOCKED', 'EXACT_WIRE_APPROVAL_UNAVAILABLE');
  if (typeof query !== 'string' || !query.trim() || !trial.attemptId || !sha256.test(trial.approvedQueryDigest) ||
      !Number.isSafeInteger(trial.expiresAt)) fail('INVALID', 'INVALID_TRIAL_INPUT');
  const queryDigest = hashIdentity(query);
  if (queryDigest !== trial.approvedQueryDigest) fail('DENIED', 'QUERY_OUTSIDE_TRIAL');

  const documentEnv = Object.freeze({ ...input.embeddingEnv, EMBEDDING_TEXT_TYPE: 'document' });
  const queryEnv = Object.freeze({ ...documentEnv, EMBEDDING_TEXT_TYPE: 'query' });
  let documentConfig: EmbeddingRuntimeConfig;
  let queryConfig: EmbeddingRuntimeConfig;
  const rerankerProvider = input.rerankerProvider;
  if (typeof rerankerProvider !== 'string' || !rerankerProvider.trim()) fail('BLOCKED', 'TRIAL_PROVIDER_CONFIGURATION_UNAVAILABLE');
  const rerankOptions = Object.freeze({ baseUrl: input.rerankerBaseUrl });
  let rerankPort: ReturnType<typeof createReranker>;
  try {
    documentConfig = loadEmbeddingRuntimeConfig(documentEnv);
    queryConfig = loadEmbeddingRuntimeConfig(queryEnv);
    const base = new URL(rerankOptions.baseUrl);
    if (base.href !== rerankOptions.baseUrl || base.pathname !== '/api/v1' || base.search || base.hash ||
        base.username || base.password || base.port || base.protocol !== 'https:') fail('BLOCKED', 'INVALID_RERANK_CONFIGURATION');
    rerankPort = providers.createReranker(rerankOptions);
  } catch {
    fail('BLOCKED', 'TRIAL_PROVIDER_CONFIGURATION_UNAVAILABLE');
  }
  const representationFingerprint = denseSparseFingerprint(documentConfig);
  if (documentConfig.modelId !== 'qwen3.7-text-embedding' || documentConfig.denseDimension !== 1024 ||
      documentConfig.denseSparseOutputParam !== 'dense&sparse' ||
      representationFingerprint !== denseSparseFingerprint(queryConfig)) fail('BLOCKED', 'INCOMPATIBLE_TRIAL_CONFIGURATION');
  const textLimit = Math.min(documentConfig.maxInputChars, queryConfig.maxInputChars);
  if (query.length > textLimit) fail('INVALID', 'QUERY_EXCEEDS_TRIAL_LIMIT');

  const { attemptId } = trial;
  const scopeDigest = hashIdentity([scope.actor, scope.familyId, scope.caseId, scope.targetPersonId, purpose]);
  const readers = { document: input.readDocumentPermission, query: input.readQueryPermission, rerank: input.readRerankPermission };
  function assertCurrentBinding() {
    try {
      const currentEnv = { ...input.embeddingEnv };
      if (!isDeepStrictEqual(documentConfig, loadEmbeddingRuntimeConfig({ ...currentEnv, EMBEDDING_TEXT_TYPE: 'document' })) ||
          !isDeepStrictEqual(queryConfig, loadEmbeddingRuntimeConfig({ ...currentEnv, EMBEDDING_TEXT_TYPE: 'query' })) ||
          input.rerankerBaseUrl !== rerankOptions.baseUrl || input.rerankerProvider !== rerankerProvider ||
          input.providers.createEmbedding !== providers.createEmbedding || input.providers.createReranker !== providers.createReranker ||
          input.readDocumentPermission !== readers.document || input.readQueryPermission !== readers.query ||
          input.readRerankPermission !== readers.rerank || input.resolveApprovedWirePayloadDigest !== approvedWire ||
          input.query !== query || !isDeepStrictEqual(input.trial, trial) || input.scope.pool !== scope.pool ||
          input.scope.dependencies?.approvalProvider !== approvalProvider ||
          input.scope.dependencies?.qualificationProvider !== qualificationProvider ||
          !isDeepStrictEqual(scopeAuthorityBinding(input.scope), authorityBinding)) {
        fail('STALE', 'PROCESSING_CONFIGURATION_CHANGED');
      }
    } catch {
      fail('STALE', 'PROCESSING_CONFIGURATION_CHANGED');
    }
  }
  const usedReceipts = new Map<Stage, PermissionReceipt>();
  function assertWireApproval(request: PermissionRequest) {
    const { wirePayloadDigest, ...context } = request;
    if (approvedWire(structuredClone(context)) !== wirePayloadDigest) fail('STALE', 'WIRE_APPROVAL_CHANGED');
  }
  let initial: { readonly round: RoundBinding; readonly corpus: readonly Chunk[]; readonly admissionEnd: number } | undefined;

  const current = <T>(decide: (context: {
    tx: PoolClient; round: RoundBinding; corpus: readonly Chunk[]; now: () => number; checkPermission: (request: PermissionRequest) => Promise<PermissionReceipt>;
  }) => Promise<T>) => {
    assertCurrentBinding();
    return withDenseRetrievalAdmission(scope, async (tx, admission) => {
      assertCurrentBinding();
      const corpus = readCorpus(admission.versions, textLimit);
      const round = { attemptId, scopeDigest, queryDigest, authorityFingerprint: admission.authorityFingerprint,
        corpusDigest: hashIdentity(corpus), representationFingerprint };
      const admissionEnd = admission.validUntil?.getTime() ?? Infinity;
      if (!initial) initial = { round, corpus, admissionEnd };
      if (!isDeepStrictEqual(initial.round, round) || !isDeepStrictEqual(initial.corpus, corpus) ||
          initial.admissionEnd !== admissionEnd) fail('STALE', 'ADMISSION_CHANGED');
      let expiresAt = Math.min(trial.expiresAt, admissionEnd);
      const now = await advancingDatabaseTime(tx);
      const checkPermission = async (request: PermissionRequest) => {
        assertWireApproval(request);
        const receipt = await readers[request.role](tx, structuredClone(request));
        const previous = usedReceipts.get(request.role);
        if (!receipt) {
          if (previous) fail('STALE', 'PROCESSING_PERMISSION_CHANGED');
          fail('BLOCKED', 'PROCESSING_PERMISSION_UNAVAILABLE');
        }
        validateReceipt(request, receipt, now());
        const detached = structuredClone(receipt);
        const normalized = { ...detached, sourceRights: [...detached.sourceRights].sort((a, b) =>
          a.sourceVersionKey < b.sourceVersionKey ? -1 : a.sourceVersionKey === b.sourceVersionKey ? 0 : 1) };
        if (previous && !isDeepStrictEqual(previous, normalized)) fail('STALE', 'PROCESSING_PERMISSION_CHANGED');
        expiresAt = Math.min(expiresAt, normalized.expiresAt, ...normalized.sourceRights.map(right => right.expiresAt));
        return normalized;
      };
      for (const previous of usedReceipts.values()) await checkPermission(previous.request);
      ensureTime(now(), expiresAt);
      const result = await decide({ tx, round, corpus, now, checkPermission });
      assertCurrentBinding();
      ensureTime(now(), expiresAt);
      return { result, expiresAt };
    });
  };

  async function atBoundary<T>(
    decision: { expiresAt: number }, budget: number, act: (clock: () => number) => T, nextRequest?: PermissionRequest,
  ): Promise<T> {
    const now = await advancingDatabaseTime(scope.pool);
    for (const { request } of usedReceipts.values()) assertWireApproval(request);
    if (nextRequest) assertWireApproval(nextRequest);
    assertCurrentBinding();
    ensureTime(now(), decision.expiresAt, budget);
    return act(now);
  }

  const permissionRequest = (
    round: RoundBinding, role: Stage, payload: unknown, endpoint: string, physicalPolicy: PhysicalPolicy,
    sources: readonly Chunk[], configurationFingerprint: string,
  ): PermissionRequest => {
    const context: PermissionContext = {
      attemptId, familyId: scope.familyId, caseId: scope.caseId, actorAccountId: scope.actor.accountId,
      targetPersonId: scope.targetPersonId, purpose, role, payloadDigest: hashIdentity(payload),
      endpointHash: hashIdentity(endpoint), physicalPolicy, configurationFingerprint,
      authorityFingerprint: round.authorityFingerprint, corpusDigest: round.corpusDigest, queryDigest: round.queryDigest,
      sourceVersionKeys: [...new Set(sources.flatMap(chunk => chunk.sources.map(source => source.key)))].sort(),
    };
    const wirePayloadDigest = approvedWire(structuredClone(context));
    if (typeof wirePayloadDigest !== 'string' || !sha256.test(wirePayloadDigest)) {
      fail('BLOCKED', 'EXACT_WIRE_APPROVAL_UNAVAILABLE');
    }
    return { ...context, wirePayloadDigest };
  };

  async function prepareEmbedding(role: 'document' | 'query', config: EmbeddingRuntimeConfig) {
    return current(async ({ round, corpus, checkPermission }) => {
      if (!corpus.length) return null;
      const items = role === 'query' ? [query] : corpus.map(chunk => chunk.text);
      if (items.length > config.maxBatchSize) fail('BLOCKED', 'DOCUMENT_BATCH_LIMIT');
      const physicalPolicy = embeddingPolicy(config);
      if (physicalPolicy[0] < 2) fail('BLOCKED', 'UNSUPPORTED_TRIAL_RETRY_POLICY');
      const request = embeddingRequest(config, attemptId, items);
      const permission = await checkPermission(permissionRequest(round, role, items, config.endpointUrl, physicalPolicy,
        role === 'query' ? [] : corpus, hashIdentity([round.representationFingerprint, role, physicalPolicy])));
      return { round, corpus, request, permission };
    });
  }

  async function embed(
    decision: Awaited<ReturnType<typeof prepareEmbedding>>,
    env: Readonly<NodeJS.ProcessEnv>, config: EmbeddingRuntimeConfig,
  ) {
    const prepared = decision.result;
    if (!prepared) fail('CONFLICT', 'MISSING_EMBEDDING_DECISION');
    const role = config.textType;
    const outcome = await atBoundary(decision, config.totalBudgetMs + budgetMarginMs, now => {
      const clock = () => {
        assertWireApproval(prepared.permission.request);
        assertCurrentBinding();
        const active = now();
        ensureTime(active, decision.expiresAt);
        return active;
      };
      const port = providers.createEmbedding({ env }, { now: clock });
      ensureTime(clock(), decision.expiresAt, config.totalBudgetMs);
      return port.embed(prepared.request);
    }, prepared.permission.request);
    usedReceipts.set(role, prepared.permission);
    if (outcome.kind !== 'OK') {
      const { errorClass, errorCode } = outcome.failure;
      if (embeddingIdentityErrors.has(errorCode)) fail('CONFLICT', 'INVALID_PAIRED_REPRESENTATION');
      if (errorClass === 'BLOCKED' || errorClass === 'UNSUPPORTED') fail('BLOCKED', 'EMBEDDING_PORT_UNAVAILABLE');
      fail('FAILED', 'EMBEDDING_PORT_FAILURE');
    }
    const ids = role === 'query' ? ['query'] : prepared.corpus.map(chunk => chunk.id);
    return normalizeDenseSparseResponse(role, prepared.round, prepared.request, outcome.result, ids,
      config.maxSparseElements, config.sparseVocabularyMax);
  }

  const documentDecision = await prepareEmbedding('document', documentConfig);
  if (!documentDecision.result) return atBoundary(documentDecision, 0, () => ({ status: 'EMPTY' as const }));
  const documentPairs = await embed(documentDecision, documentEnv, documentConfig);
  const queryDecision = await prepareEmbedding('query', queryConfig);
  const [queryPair] = await embed(queryDecision, queryEnv, queryConfig);
  if (!queryPair) fail('CONFLICT', 'MISSING_QUERY_REPRESENTATION');

  const ranked = await current(async ({ tx, round, corpus }) => {
    const ids = corpus.map(chunk => chunk.id);
    const [dense, sparse] = await rankVerifiedPairs(tx, round, ids, documentPairs, queryPair);
    const fusedIds = fuseDenseSparseWindows(hashIdentity(round), ids, dense, sparse);
    return { fusedIds, request: rerankCandidates(fusedIds, corpus, query, attemptId) };
  });
  const { fusedIds, request } = ranked.result;
  const rerankEndpoint = rerankOptions.baseUrl + '/services/rerank/text-rerank/text-rerank';
  const dispatch = await current(async ({ round, corpus, checkPermission }) => {
    if (!isDeepStrictEqual(rerankCandidates(fusedIds, corpus, query, attemptId), request)) fail('STALE', 'RERANK_PAYLOAD_CHANGED');
    const permission = await checkPermission(permissionRequest(round, 'rerank',
      [request.query, request.candidates.map(row => [row.candidateId, row.candidateText]), request.options.instruct],
      rerankEndpoint, rerankPolicy, corpus.filter(chunk => fusedIds.includes(chunk.id)),
      hashIdentity(['023', rerankerProvider, 'qwen3-rerank', null, rerankEndpoint, rerankPolicy])));
    return { permission };
  });
  const result = await atBoundary(dispatch, rerankPolicy[1] + budgetMarginMs, () => rerankPort.rerank(request),
    dispatch.result.permission.request);
  usedReceipts.set('rerank', dispatch.result.permission);

  const release = await current(async ({ corpus }) => {
    if (!isDeepStrictEqual(rerankCandidates(fusedIds, corpus, query, attemptId), request)) fail('STALE', 'RERANK_PAYLOAD_CHANGED');
    return selectReranked(corpus, fusedIds, request, result, rerankerProvider);
  });
  return atBoundary(release, 0, () => ({ status: 'OK' as const, candidates: release.result }));
}

export async function retrieveDenseSparseHybrid(input: HybridInput): Promise<HybridOutcome> {
  try {
    return await retrieve(input);
  } catch (error) {
    if (error instanceof HybridRetrievalError) return { status: error.code, reason: error.reason };
    if (error instanceof RerankerTechnicalError) {
      if (error.code === 'MALFORMED_RESPONSE' || error.code === 'IDENTITY_MAPPING_FAILURE' || error.code === 'PARTIAL_RESPONSE') {
        return { status: 'CONFLICT', reason: 'INVALID_RERANK_RESULT' };
      }
      if (error.code === 'CONFIGURATION' || error.code === 'UNSUPPORTED_CAPABILITY') {
        return { status: 'BLOCKED', reason: 'RERANK_PORT_UNAVAILABLE' };
      }
      return { status: 'FAILED', reason: 'RERANK_PORT_FAILURE' };
    }
    const { code, statusCode } = (error && typeof error === 'object' ? error : {}) as { code?: string; statusCode?: number };
    if (code === 'DEPENDENCY_UNAVAILABLE') return { status: 'BLOCKED', reason: 'ADMISSION_UNAVAILABLE' };
    if (statusCode === 403 || statusCode === 404) return { status: 'DENIED', reason: 'PROTECTED_ADMISSION_UNAVAILABLE' };
    if (code === 'INCOMPLETE_CORPUS') return { status: 'BLOCKED', reason: 'INCOMPLETE_CORPUS' };
    return { status: 'FAILED', reason: 'HYBRID_RETRIEVAL_FAILED' };
  }
}
