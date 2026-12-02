import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  getProfessionalKnowledgeVersion,
  lockProfessionalKnowledgeVersion,
  readProfessionalKnowledgeAdminStaffWindow,
  validateProfessionalKnowledgeVersionContract,
  type ProfessionalApprovalProvider,
  type ProfessionalKnowledgeVersionSnapshot,
  type ProfessionalQualificationProvider,
} from '@xiaoshuyin/domain';
import { resolveDigitalUseProfessionalKnowledgeBinding } from '@xiaoshuyin/scenes/digital-use';
import pg from 'pg';
import { getExactInterventionDefinition } from '../../../../../../packages/domain/src/intervention-definition-repository.js';
import { withProfessionalKnowledgeAdminTransaction } from '../../db/tx.js';
import {
  readProfessionalApprovalProvider,
  readProfessionalQualificationProvider,
  resolveAndValidateKnowledgeApproval,
  resolveCurrentInterventionDefinition,
  type KnowledgeSceneBindingResolver,
} from '../../services/professional-knowledge.js';
import {
  createEmbeddingProvider,
  loadEmbeddingRuntimeConfig,
  type EmbeddingFailure,
  type EmbeddingRequest,
  type EmbeddingRuntimeConfig,
} from '../embedding/index.js';
import {
  createReranker, RerankerTechnicalError, toSafeRerankerErrorMetadata,
  type CreateRerankerOptions, type RerankRequest, type RerankResult,
} from '../reranker/index.js';
import { withDenseRetrievalAdmission, type DenseRetrievalAdmissionInput } from './admission.js';
import { denseConfigFingerprint, deriveKnowledgeChunks, normalizeDenseDocumentResult } from './projection.js';
import {
  normalizeSceneKnowledgeRefs, persistDenseProjection, rankDenseProjection, readDenseProjectionCorpus,
  type DenseCorpus, type DenseProjectionChunk,
} from './repository.js';

type DocumentTransport = NonNullable<Parameters<typeof createEmbeddingProvider>[1]>['transport'];

type ProcessingRequest = {
  readonly purpose: 'NONPERSONAL_TECHNICAL_DOCUMENT_EMBEDDING';
  readonly versionId: string;
  readonly contentHash: string;
  readonly sourceSetHash: string;
  readonly configFingerprint: string;
  readonly chunks: readonly { readonly pointer: string; readonly chunkHash: string }[];
  readonly maxAttempts: number;
  readonly totalBudgetMs: number;
  readonly requestTimeoutMs: number;
  readonly retryBaseDelayMs: number;
};

type ProcessingPermission =
  | { readonly status: 'DENIED' | 'UNAVAILABLE' }
  | {
      readonly status: 'ALLOWED';
      readonly request: ProcessingRequest;
      readonly sourceRightsRef: string;
      readonly externalPermissionRef: string;
      readonly expiresAt: Date;
    };

type GenerationDependencies = {
  readonly embedding: {
    readonly env: Readonly<NodeJS.ProcessEnv>;
    readonly transport?: DocumentTransport;
  };
  readonly approvalProvider: ProfessionalApprovalProvider;
  readonly qualificationProvider: ProfessionalQualificationProvider;
  readonly resolveSceneBinding?: KnowledgeSceneBindingResolver;
  // A trusted, local-only owner reader. A caller feature flag or a source row alone is not a grant.
  readProcessingPermission(tx: pg.PoolClient, request: ProcessingRequest): Promise<ProcessingPermission>;
};

type GenerationInput = {
  readonly pool: pg.Pool;
  readonly actor: { readonly accountId: string; readonly assignmentId: string };
  readonly versionId: string;
  readonly dependencies?: GenerationDependencies;
};

function loadDenseConfig(env: Readonly<NodeJS.ProcessEnv>, role: 'document' | 'query'): EmbeddingRuntimeConfig {
  const invalidConfig = role === 'document' ? 'DENSE_DOCUMENT_CONFIG_INVALID' : 'DENSE_QUERY_CONFIG_INVALID';
  let config: EmbeddingRuntimeConfig;
  try {
    config = loadEmbeddingRuntimeConfig(env);
  } catch {
    fail('BLOCKED', invalidConfig);
  }
  if (env['EMBEDDING_TEXT_TYPE']?.trim() !== role || config.textType !== role ||
      config.modelId !== 'qwen3.7-text-embedding' || !config.denseOutputParam) {
    fail('BLOCKED', invalidConfig);
  }
  return config;
}

function fail(code: 'BLOCKED' | 'DENIED' | 'INVALID' | 'INCOMPLETE_CORPUS' | 'STALE', reason: string): never {
  throw Object.assign(new Error(reason), { code });
}

const ownerFailureCodes = {
  RESOURCE_NOT_FOUND: 'DENIED',
  DEPENDENCY_UNAVAILABLE: 'BLOCKED',
  COMPLIANCE_BLOCKED: 'BLOCKED',
  SAFETY_HOLD_BLOCKED: 'BLOCKED',
} as const;

const databaseConnectionCodes = new Set(['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN']);

function withDenseFailureClassification<Input, Result>(operation: (input: Input) => Promise<Result>) {
  return async (input: Input): Promise<Result> => {
    try {
      return await operation(input);
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || typeof error.code !== 'string') throw error;
      const { code } = error;
      if (Object.hasOwn(ownerFailureCodes, code)) {
        throw Object.assign(new Error('DENSE_RETRIEVAL_AUTHORITY_REJECTED'), {
          code: ownerFailureCodes[code as keyof typeof ownerFailureCodes],
          upstreamFailure: { code },
        });
      }
      if (error instanceof pg.DatabaseError && code === '42501' &&
          error.message === 'PROFESSIONAL_REVIEW_ASSIGNMENT_REQUIRED') {
        throw Object.assign(new Error('DOCUMENT_STAFF_AUTHORITY_INVALID'), {
          code: 'DENIED', databaseFailure: { code },
        });
      }
      if ((error instanceof pg.DatabaseError && /^[0-9A-Z]{5}$/.test(code)) || databaseConnectionCodes.has(code)) {
        throw Object.assign(new Error('DENSE_RETRIEVAL_DATABASE_FAILED'), {
          code: 'FAILED', databaseFailure: { code },
        });
      }
      throw error;
    }
  };
}

function embeddingFailure(stage: 'DOCUMENT' | 'QUERY', failure: EmbeddingFailure): never {
  const { errorClass, errorCode } = failure;
  const code = errorClass === 'BLOCKED' || errorClass === 'UNSUPPORTED' ? 'BLOCKED' :
    errorCode === 'INVALID_REQUEST' || errorCode === 'OUTPUT_TYPE_INVALID' ? 'INVALID' : 'FAILED';
  throw Object.assign(new Error(`DENSE_${stage}_EMBEDDING_FAILED`), { code, providerFailure: { errorClass, errorCode } });
}

async function readAuthority(
  deps: GenerationDependencies,
  version: ProfessionalKnowledgeVersionSnapshot,
  proofId?: string,
) {
  const approval = structuredClone(await readProfessionalApprovalProvider(
    deps.approvalProvider, version, proofId ? 'REVALIDATE' : 'RESOLVE', proofId,
  ));
  if (approval.status === 'UNAVAILABLE') fail('BLOCKED', 'PROFESSIONAL_APPROVAL_UNAVAILABLE');
  if (approval.status !== 'RESOLVED') fail('DENIED', 'PROFESSIONAL_APPROVAL_INVALID');
  const qualification = structuredClone(await readProfessionalQualificationProvider(deps.qualificationProvider, approval.proof));
  if (qualification.status === 'UNAVAILABLE') fail('BLOCKED', 'PROFESSIONAL_QUALIFICATION_UNAVAILABLE');
  if (qualification.status !== 'RESOLVED') fail('DENIED', 'PROFESSIONAL_QUALIFICATION_INVALID');
  return { approval, qualification };
}

async function readDocumentSnapshot(
  tx: pg.PoolClient,
  versionId: string,
  config: EmbeddingRuntimeConfig,
  fingerprint: string,
  deps: GenerationDependencies,
  lock: boolean,
) {
  const version = await (lock ? lockProfessionalKnowledgeVersion : getProfessionalKnowledgeVersion)(tx, versionId);
  if (!version || version.lifecycleStatus !== 'PUBLISHED' || version.reviewState !== 'CURRENT' ||
      version.validityState !== 'VALID') fail('DENIED', 'PROFESSIONAL_KNOWLEDGE_UNAVAILABLE');
  if (validateProfessionalKnowledgeVersionContract(version).length > 0 || version.sources.length === 0) {
    fail('INCOMPLETE_CORPUS', 'INVALID_SOURCE_SNAPSHOT');
  }
  const binding = (deps.resolveSceneBinding ?? resolveDigitalUseProfessionalKnowledgeBinding)(version.scope.scenePackageVersion);
  if (binding.status !== 'RESOLVED') fail('BLOCKED', 'SCENE_KNOWLEDGE_BINDING_UNAVAILABLE');
  if (binding.sceneCode !== version.scope.sceneCode || binding.scenePackageVersion !== version.scope.scenePackageVersion ||
      !normalizeSceneKnowledgeRefs(binding.refs).some(ref =>
        ref.knowledgeId === version.knowledgeId && ref.semanticVersion === version.semanticVersion &&
        ref.contentHash === version.contentHash && ref.sourceSetHash === version.sourceSetHash)) {
    fail('DENIED', 'SCENE_KNOWLEDGE_BINDING_INVALID');
  }
  const interventionRef = version.scope.interventionDefinitionRef;
  if (interventionRef) {
    const intervention = await resolveCurrentInterventionDefinition(tx, interventionRef);
    if (intervention.status === 'UNAVAILABLE') fail('BLOCKED', 'INTERVENTION_DEFINITION_UNAVAILABLE');
    if (intervention.status !== 'RESOLVED' || !isDeepStrictEqual(intervention.ref, interventionRef)) {
      fail('DENIED', 'INTERVENTION_DEFINITION_INVALID');
    }
  }
  const chunks = deriveKnowledgeChunks(version.content, config.maxInputChars);
  const request: ProcessingRequest = {
    purpose: 'NONPERSONAL_TECHNICAL_DOCUMENT_EMBEDDING',
    versionId, contentHash: version.contentHash, sourceSetHash: version.sourceSetHash,
    configFingerprint: fingerprint,
    chunks: chunks.map(({ pointer, chunkHash }) => ({ pointer, chunkHash })),
    maxAttempts: config.maxAttempts, totalBudgetMs: config.totalBudgetMs,
    requestTimeoutMs: config.requestTimeoutMs, retryBaseDelayMs: config.retryBaseDelayMs,
  };
  const permission = await deps.readProcessingPermission(tx, structuredClone(request));
  if (permission.status === 'UNAVAILABLE') fail('BLOCKED', 'DOCUMENT_PROCESSING_PERMISSION_UNAVAILABLE');
  if (permission.status !== 'ALLOWED' || !isDeepStrictEqual(permission.request, request) ||
      !permission.sourceRightsRef.trim() || !permission.externalPermissionRef.trim() ||
      !(permission.expiresAt instanceof Date) || !Number.isFinite(permission.expiresAt.getTime())) {
    fail('DENIED', 'DOCUMENT_PROCESSING_PERMISSION_INVALID');
  }
  return structuredClone({ version, chunks, permission });
}

function assertCurrentWindow(
  snapshot: Awaited<ReturnType<typeof readDocumentSnapshot>>,
  now: Date,
  budgetMs: number,
): void {
  const { version, permission } = snapshot;
  const start = version.effectiveFrom === null ? NaN : Date.parse(version.effectiveFrom);
  const end = version.effectiveTo === null ? Infinity : Date.parse(version.effectiveTo);
  if (!(start <= now.getTime() && now.getTime() < end)) fail('DENIED', 'PROFESSIONAL_KNOWLEDGE_NOT_EFFECTIVE');
  if (permission.expiresAt.getTime() <= now.getTime() + budgetMs) {
    fail('DENIED', 'DOCUMENT_PROCESSING_PERMISSION_EXPIRED');
  }
}

/** Generate one complete immutable version projection. No provider I/O runs under a DB transaction. */
async function generateProjection(input: GenerationInput): Promise<readonly string[]> {
  const { pool, versionId } = input;
  const deps = input.dependencies ?? fail('BLOCKED', 'DOCUMENT_PROCESSING_AUTHORITY_UNAVAILABLE');
  const actor = { accountId: input.actor.accountId, assignmentId: input.actor.assignmentId };
  const { transport } = deps.embedding;
  // 020 reloads its own configuration when embedding. Both reads use the same immutable input.
  const env = Object.freeze({ ...deps.embedding.env });
  const config = loadDenseConfig(env, 'document');
  const fingerprint = denseConfigFingerprint(config);
  const assertCurrentDocumentConfig = () => {
    if (!isDeepStrictEqual(config, loadDenseConfig(deps.embedding.env, 'document')) || deps.embedding.transport !== transport) {
      fail('STALE', 'DENSE_PROJECTION_AUTHORITY_CHANGED');
    }
  };
  const initial = await withProfessionalKnowledgeAdminTransaction(pool, actor, async tx => {
    const snapshot = await readDocumentSnapshot(tx, versionId, config, fingerprint, deps, false);
    const { rows: [clock] } = await tx.query<{ now: Date }>('SELECT clock_timestamp() AS now');
    if (!clock) fail('BLOCKED', 'DOCUMENT_AUTHORITY_CLOCK_UNAVAILABLE');
    assertCurrentWindow(snapshot, clock.now, config.totalBudgetMs);
    return snapshot;
  });
  const initialAuthority = await readAuthority(deps, initial.version);
  const proofId = initialAuthority.approval.proof.proofId;
  const currentAuthority = () => readAuthority(deps, initial.version, proofId);

  async function recheck(
    tx: pg.PoolClient,
    authority: Awaited<ReturnType<typeof readAuthority>>,
    mode: 'RESOLVE' | 'REVALIDATE',
    lock: boolean,
  ) {
    const snapshot = await readDocumentSnapshot(tx, versionId, config, fingerprint, deps, lock);
    assertCurrentDocumentConfig();
    if (!isDeepStrictEqual(snapshot, initial) || !isDeepStrictEqual(authority, initialAuthority)) {
      fail('STALE', 'DENSE_PROJECTION_AUTHORITY_CHANGED');
    }
    // Only immutable results from the completed owner calls enter this transaction.
    const validated = await resolveAndValidateKnowledgeApproval({
      tx, version: snapshot.version, mode, proofId,
      provider: { async resolve() { return authority.approval; }, async revalidate() { return authority.approval; } },
      qualificationProvider: { async resolve() { return authority.qualification; } },
    });
    if (validated.status === 'UNAVAILABLE') fail('BLOCKED', 'DOCUMENT_APPROVAL_UNAVAILABLE');
    if (validated.status !== 'VALID') fail('DENIED', 'DOCUMENT_APPROVAL_INVALID');
    const staff = await readProfessionalKnowledgeAdminStaffWindow(tx, {
      version: snapshot.version, proof: validated.proof,
    });
    if (staff.status === 'UNAVAILABLE') fail('BLOCKED', 'DOCUMENT_STAFF_AUTHORITY_UNAVAILABLE');
    if (staff.status !== 'RESOLVED') fail('DENIED', 'DOCUMENT_STAFF_AUTHORITY_INVALID');
    assertCurrentWindow(snapshot, staff.checkedAt, lock ? 0 : config.totalBudgetMs);
    return Math.min(
      snapshot.permission.expiresAt.getTime(),
      staff.validUntil?.getTime() ?? Infinity,
      ...[snapshot.version.effectiveTo, validated.proof.effectiveTo, validated.qualification.validTo]
        .map(end => end === null ? Infinity : Date.parse(end)),
    );
  }

  const projected: DenseProjectionChunk[] = [];
  for (let offset = 0; offset < initial.chunks.length; offset += config.maxBatchSize) {
    const authority = offset === 0 ? initialAuthority : await currentAuthority();
    const authorityExpiresAt = await withProfessionalKnowledgeAdminTransaction(pool, actor, tx =>
      recheck(tx, authority, offset === 0 ? 'RESOLVE' : 'REVALIDATE', false));
    const batch = initial.chunks.slice(offset, offset + config.maxBatchSize);
    const request: EmbeddingRequest = {
      requestId: randomUUID(), configuredModelId: config.modelId,
      configuredModelVersionOrRevision: config.modelVersionOrRevision,
      outputType: 'dense', denseDimension: config.denseDimension, items: batch.map(chunk => chunk.text),
    };
    const outcome = await embedWithinAuthority(pool, env, transport, request, {
      stage: 'DOCUMENT', budgetMs: config.totalBudgetMs, expiresAt: authorityExpiresAt,
      assertCurrentConfig: assertCurrentDocumentConfig,
    });
    if (outcome.kind === 'FAILED') embeddingFailure('DOCUMENT', outcome.failure);
    const vectors = normalizeDenseDocumentResult(request, outcome.result);
    batch.forEach(({ pointer, pointerHash, chunkHash }, index) => projected.push({
      pointer, pointerHash, chunkHash, vector: vectors[index]!,
      requestId: request.requestId, modelEcho: outcome.result.providerModelEcho,
    }));
  }

  const authority = await currentAuthority();
  return withProfessionalKnowledgeAdminTransaction(pool, actor, async tx => {
    const authorityExpiresAt = await recheck(tx, authority, 'REVALIDATE', true);
    const ids = await persistDenseProjection(tx, {
      versionId, contentHash: initial.version.contentHash, sourceSetHash: initial.version.sourceSetHash,
      configFingerprint: fingerprint, modelId: config.modelId,
      modelRevision: config.modelVersionOrRevision, dimension: config.denseDimension,
    }, projected);
    const interventionRef = initial.version.scope.interventionDefinitionRef;
    if (interventionRef) {
      // The 016 writer takes this same row lock to retire or supersede the exact definition.
      // READ COMMITTED makes a retirement that finished during projection writes visible here.
      const definition = await getExactInterventionDefinition(tx, {
        id: interventionRef.definitionId, version: interventionRef.definitionVersion, contentHash: interventionRef.contentHash,
      }, true);
      if (definition?.state !== 'CURRENT') fail('STALE', 'DENSE_PROJECTION_INTERVENTION_CHANGED');
    }
    const staff = await readProfessionalKnowledgeAdminStaffWindow(tx, {
      version: initial.version, proof: authority.approval.proof,
    });
    if (staff.status === 'UNAVAILABLE') fail('BLOCKED', 'DOCUMENT_STAFF_AUTHORITY_UNAVAILABLE');
    if (staff.status !== 'RESOLVED') fail('STALE', 'DENSE_PROJECTION_STAFF_AUTHORITY_EXPIRED');
    const finalDeadline = Math.min(authorityExpiresAt, staff.validUntil?.getTime() ?? Infinity);
    const advancingTime = await readAdvancingDatabaseTime(tx, 'DOCUMENT_AUTHORITY_CLOCK_UNAVAILABLE');
    assertCurrentDocumentConfig();
    if (!(advancingTime() < finalDeadline)) {
      fail('STALE', 'DENSE_PROJECTION_AUTHORITY_EXPIRED');
    }
    return ids;
  });
}

export const generateDenseKnowledgeProjection = withDenseFailureClassification(generateProjection);

async function readAdvancingDatabaseTime(
  connection: Pick<pg.PoolClient, 'query'>,
  unavailable: string,
): Promise<() => number> {
  const sampledBefore = performance.now();
  const { rows: [clock] } = await connection.query<{ now: Date }>('SELECT clock_timestamp() AS now');
  const dbTime = clock?.now.getTime();
  if (dbTime === undefined || !Number.isFinite(dbTime)) fail('BLOCKED', unavailable);
  // Charge the whole round trip and subsequent scheduling delay to the decision window.
  return () => Math.ceil(dbTime + performance.now() - sampledBefore);
}

async function embedWithinAuthority(
  pool: pg.Pool,
  env: Readonly<NodeJS.ProcessEnv>,
  transport: DocumentTransport,
  request: EmbeddingRequest,
  authority: {
    stage: 'DOCUMENT' | 'QUERY'; budgetMs: number; expiresAt: number; assertCurrentConfig: () => void;
  },
) {
  const { stage, budgetMs, expiresAt, assertCurrentConfig } = authority;
  const advancingTime = await readAdvancingDatabaseTime(pool, `${stage}_AUTHORITY_CLOCK_UNAVAILABLE`);
  // The 020 Port reads this clock immediately before every transport attempt and
  // caps each timeout to the remaining budget.
  let started = false;
  const now = () => {
    assertCurrentConfig();
    const current = advancingTime();
    if (current + (started ? 0 : budgetMs) >= expiresAt) {
      fail('DENIED', stage === 'DOCUMENT' ? 'DOCUMENT_PROCESSING_PERMISSION_EXPIRED' : 'QUERY_PERMISSION_WINDOW_EXPIRED');
    }
    started = true;
    return current;
  };
  const port = createEmbeddingProvider({ env }, { now, ...(transport ? { transport } : {}) });
  return port.embed(request);
}

type DenseReference = Omit<DenseCorpus[number], 'rowRevision'>;
type DenseRank = Awaited<ReturnType<typeof rankDenseProjection>>[number];

type CandidateBLexicalConfig = Readonly<{
  extension: string;
  configuration: string;
  dictionarySetting: string;
  dictionarySha256: string;
}>;

type CandidateBLexicalReceipt = Omit<CandidateBLexicalConfig, 'dictionarySha256'> & {
  readonly extensionVersion: string;
};

type CandidateBAttemptContext = Readonly<{
  route: 'B';
  attemptId: string;
  lexicalFingerprint: string;
}>;

export type CandidateBDatabase = Readonly<{
  query<Row extends pg.QueryResultRow>(sql: string, values?: readonly unknown[]): Promise<pg.QueryResult<Row>>;
}>;

type CandidateBChunk = Readonly<Omit<DenseReference, 'sources'>> & {
  readonly sources: ReadonlyArray<Readonly<DenseReference['sources'][number]>>;
  readonly text: string;
};

type CandidateBOperations = Readonly<{
  config: CandidateBLexicalConfig;
  readLexicalBinding(db: CandidateBDatabase): Promise<CandidateBLexicalReceipt | null>;
  select(db: CandidateBDatabase, view: Readonly<{
    attemptId: string;
    query: string;
    corpus: readonly CandidateBChunk[];
    denseRanking: ReadonlyArray<Readonly<DenseRank>>;
  }>): Promise<Readonly<{ attemptId: string; ids: readonly string[] }>>;
}>;

function candidateBOperationFailure() {
  return Object.assign(new Error('B_LOCAL_OPERATION_FAILED'), { code: 'FAILED' });
}

// Both operations belong to a statically assembled server caller. This limits
// client capabilities and lifetime. The reviewed SQL and caller remain trusted.
async function withCandidateBDatabase<Result>(
  tx: pg.PoolClient,
  operation: (db: CandidateBDatabase) => Promise<Result>,
): Promise<Result> {
  let active = true;
  let completed = 0;
  let queryFailed = false;
  const pending = new Set<Promise<unknown>>();
  const db: CandidateBDatabase = Object.freeze({
    query<Row extends pg.QueryResultRow>(sql: string, values?: readonly unknown[]) {
      if (!active) {
        const closed = Promise.reject<pg.QueryResult<Row>>(
          Object.assign(new Error('B_DATABASE_SCOPE_CLOSED'), { code: 'INVALID' }),
        );
        void closed.catch(() => {});
        return closed;
      }
      const query = Promise.resolve().then(() => tx.query<Row>(sql, values ? [...values] : [])).catch(() => {
        throw candidateBOperationFailure();
      });
      pending.add(query);
      // Observe the actual returned promise so a forgotten await cannot publish an
      // unhandled rejection. A failed or unfinished query still rejects the decision.
      void query.then(() => {
        pending.delete(query);
        completed++;
      }, () => {
        pending.delete(query);
        queryFailed = true;
      });
      return query;
    },
  });
  let result: Result;
  try {
    result = await operation(db);
  } catch {
    throw candidateBOperationFailure();
  } finally {
    active = false;
    if (pending.size) {
      await Promise.allSettled(pending);
      fail('INVALID', 'B_DATABASE_QUERY_NOT_AWAITED');
    }
  }
  if (queryFailed) throw candidateBOperationFailure();
  if (!completed) fail('INVALID', 'B_DATABASE_QUERY_NOT_EXECUTED');
  return result;
}

async function prepareCandidateBAttempt(tx: pg.PoolClient, operations: CandidateBOperations) {
  const { config: configured, readLexicalBinding, select } = operations;
  const config = { ...configured };
  if (![config.extension, config.configuration, config.dictionarySetting].every(
    value => typeof value === 'string' && value.trim() !== '',
  ) || !/^[a-f0-9]{64}$/.test(config.dictionarySha256) ||
      typeof readLexicalBinding !== 'function' || typeof select !== 'function') {
    fail('BLOCKED', 'B_LEXICAL_CONFIG_UNAVAILABLE');
  }
  const assertCurrentConfig = () => {
    if (!isDeepStrictEqual(operations.config, config) ||
        operations.readLexicalBinding !== readLexicalBinding || operations.select !== select) {
      fail('STALE', 'B_LEXICAL_CONFIG_CHANGED');
    }
  };
  const readBoundReceipt = async (client: pg.PoolClient) => {
    assertCurrentConfig();
    const observed = await withCandidateBDatabase(client, async db => {
      const receipt = await readLexicalBinding(db);
      if (!receipt) return null;
      const { extension, extensionVersion, configuration, dictionarySetting } = receipt;
      return { extension, extensionVersion, configuration, dictionarySetting };
    });
    assertCurrentConfig();
    if (!observed || observed.extension !== config.extension || observed.configuration !== config.configuration ||
        observed.dictionarySetting !== config.dictionarySetting ||
        typeof observed.extensionVersion !== 'string' || !observed.extensionVersion.trim()) return null;
    return observed;
  };
  const receipt = await readBoundReceipt(tx);
  if (!receipt) fail('BLOCKED', 'B_LEXICAL_BINDING_UNAVAILABLE');
  const context: CandidateBAttemptContext = Object.freeze({
    route: 'B', attemptId: randomUUID(),
    lexicalFingerprint: createHash('sha256').update(JSON.stringify([config.dictionarySha256, receipt])).digest('hex'),
  });
  const assertCurrentReceipt = async (client: pg.PoolClient) => {
    if (!isDeepStrictEqual(await readBoundReceipt(client), receipt)) fail('STALE', 'B_LEXICAL_BINDING_CHANGED');
  };
  return { context, assertCurrentConfig, assertCurrentReceipt, select };
}

type CandidateBAttempt = Awaited<ReturnType<typeof prepareCandidateBAttempt>>;

type QueryPermissionRequest = {
  readonly purpose: 'NONPERSONAL_TECHNICAL_QUERY_EMBEDDING';
  readonly queryHash: string;
  readonly configFingerprint: string;
  readonly maxAttempts: number;
  readonly totalBudgetMs: number;
  readonly requestTimeoutMs: number;
  readonly retryBaseDelayMs: number;
  readonly candidateB?: CandidateBAttemptContext;
  readonly corpusFingerprint?: string;
};

type QueryPermission =
  | { readonly status: 'DENIED' | 'UNAVAILABLE' }
  | {
      readonly status: 'ALLOWED';
      readonly request: QueryPermissionRequest;
      readonly permissionRef: string;
      readonly expiresAt: Date;
    };

type RankingDependencies = NonNullable<DenseRetrievalAdmissionInput['dependencies']> & {
  readonly embedding: GenerationDependencies['embedding'];
  // A trusted, local-only reader of permission for the exact technical query, purpose and bounded request.
  readQueryPermission(tx: pg.PoolClient, request: QueryPermissionRequest): Promise<QueryPermission>;
};

type RankingInput = Omit<DenseRetrievalAdmissionInput, 'dependencies'> & {
  readonly query: string;
  readonly dependencies?: RankingDependencies;
};

type ProcessingWindow = { expiresAt: Date; budgetMs: number; stage: 'QUERY' | 'RERANK' };

function assertProcessingWindow(now: Date | undefined, admissionEnd: Date | null, window: ProcessingWindow) {
  const { stage, expiresAt, budgetMs } = window;
  if (!now || !Number.isFinite(now.getTime())) fail('BLOCKED', `${stage}_AUTHORITY_CLOCK_UNAVAILABLE`);
  if (now.getTime() + budgetMs >= Math.min(expiresAt.getTime(), admissionEnd?.getTime() ?? Infinity)) {
    fail('DENIED', `${stage}_PERMISSION_WINDOW_EXPIRED`);
  }
}

async function checkProcessingWindow(tx: pg.PoolClient, admissionEnd: Date | null, window: ProcessingWindow) {
  const { rows: [clock] } = await tx.query<{ now: Date }>('SELECT clock_timestamp() AS now');
  assertProcessingWindow(clock?.now, admissionEnd, window);
}

async function atProcessingBoundary<T>(
  pool: pg.Pool,
  admissionEnd: Date | null,
  windows: readonly ProcessingWindow[],
  act: (advancingTime: () => number) => T | Promise<T>,
): Promise<T> {
  // The 017 decision and its transaction have finished. Recheck every carried deadline using
  // the same database clock, then dispatch or return in this turn with no intervening await.
  const advancingTime = await readAdvancingDatabaseTime(pool, `${windows[0]?.stage ?? 'DENSE'}_AUTHORITY_CLOCK_UNAVAILABLE`);
  for (const window of windows) assertProcessingWindow(new Date(advancingTime()), admissionEnd, window);
  return act(advancingTime);
}

/** Bind a transient query vector to an authority and corpus snapshot for current decisions. */
async function prepareDenseQuery(input: RankingInput, operations?: CandidateBOperations) {
  const { dependencies, query, pool, familyId, caseId, targetPersonId } = input;
  const scope: DenseRetrievalAdmissionInput = {
    pool, familyId, caseId, targetPersonId, actor: { ...input.actor }, ...(dependencies ? { dependencies } : {}),
  };
  const initial = await withDenseRetrievalAdmission(scope, async (tx, admission) => {
    if (admission.versions.length === 0) {
      return operations ? { emptyAdmissionUntil: admission.validUntil } : null;
    }
    const deps = dependencies ?? fail('BLOCKED', 'QUERY_PROCESSING_AUTHORITY_UNAVAILABLE');
    const env = Object.freeze({ ...deps.embedding.env });
    const config = loadDenseConfig(env, 'query');
    if (!query.trim() || query.length > config.maxInputChars) fail('INVALID', 'DENSE_QUERY_INVALID');
    const fingerprint = denseConfigFingerprint(config);
    const corpus = await readDenseProjectionCorpus(tx, admission.versions, config, fingerprint);
    const corpusFingerprint = createHash('sha256').update(JSON.stringify([fingerprint, corpus])).digest('hex');
    const candidateB = operations ? await prepareCandidateBAttempt(tx, operations) : null;
    const permissionRequest: QueryPermissionRequest = {
      purpose: 'NONPERSONAL_TECHNICAL_QUERY_EMBEDDING', queryHash: createHash('sha256').update(query).digest('hex'),
      configFingerprint: fingerprint, maxAttempts: config.maxAttempts, totalBudgetMs: config.totalBudgetMs,
      requestTimeoutMs: config.requestTimeoutMs, retryBaseDelayMs: config.retryBaseDelayMs,
      ...(candidateB ? { candidateB: candidateB.context, corpusFingerprint } : {}),
    };
    const permission = await readAllowedQueryPermission(tx, deps, permissionRequest);
    const queryWindow: ProcessingWindow = { stage: 'QUERY', expiresAt: permission.expiresAt, budgetMs: config.totalBudgetMs };
    await checkProcessingWindow(tx, admission.validUntil, queryWindow);
    return { deps, env, config, fingerprint, corpus, corpusFingerprint, permission, permissionRequest, candidateB, authorityFingerprint: admission.authorityFingerprint,
      queryWindow, admissionEnd: admission.validUntil, transport: deps.embedding.transport };
  });
  if (!initial) return null;
  if ('emptyAdmissionUntil' in initial) {
    const validUntil = initial.emptyAdmissionUntil;
    if (validUntil) {
      const advancingTime = await readAdvancingDatabaseTime(pool, 'B_EMPTY_ADMISSION_CLOCK_UNAVAILABLE');
      if (advancingTime() >= validUntil.getTime()) fail('STALE', 'B_EMPTY_ADMISSION_EXPIRED');
    }
    return null;
  }

  const { deps, env, config, fingerprint, permissionRequest, transport, candidateB } = initial;
  const assertCurrentQueryBinding = () => {
    if (!isDeepStrictEqual(config, loadDenseConfig(deps.embedding.env, 'query')) || deps.embedding.transport !== transport) {
      fail('STALE', 'DENSE_QUERY_AUTHORITY_CHANGED');
    }
    candidateB?.assertCurrentConfig();
  };
  const atQueryBoundary = <T>(
    admissionEnd: Date | null, windows: readonly ProcessingWindow[],
    act: (advancingTime: () => number) => T | Promise<T>,
  ) => atProcessingBoundary(pool, admissionEnd, windows, advancingTime => {
    assertCurrentQueryBinding();
    return act(advancingTime);
  });
  const request: EmbeddingRequest = {
    requestId: randomUUID(), configuredModelId: config.modelId,
    configuredModelVersionOrRevision: config.modelVersionOrRevision,
    outputType: 'dense', denseDimension: config.denseDimension, items: [query],
  };
  const outcome = await embedWithinAuthority(pool, env, transport, request, {
    stage: 'QUERY', budgetMs: initial.queryWindow.budgetMs,
    expiresAt: Math.min(initial.queryWindow.expiresAt.getTime(), initial.admissionEnd?.getTime() ?? Infinity),
    assertCurrentConfig: assertCurrentQueryBinding,
  });
  if (outcome.kind === 'FAILED') embeddingFailure('QUERY', outcome.failure);
  const [vector] = normalizeDenseDocumentResult(request, outcome.result);
  const withCurrentCorpus = <T>(decide: (
    tx: pg.PoolClient,
    corpus: DenseCorpus,
    versions: readonly ProfessionalKnowledgeVersionSnapshot[],
    validUntil: Date | null,
  ) => Promise<T>) => {
    return withDenseRetrievalAdmission(scope, async (tx, admission) => {
      if (admission.authorityFingerprint !== initial.authorityFingerprint) fail('STALE', 'DENSE_QUERY_AUTHORITY_CHANGED');
      assertCurrentQueryBinding();
      const corpus = await readDenseProjectionCorpus(tx, admission.versions, config, fingerprint);
      if (!isDeepStrictEqual(corpus, initial.corpus)) fail('STALE', 'DENSE_CORPUS_CHANGED');
      const permission = await readAllowedQueryPermission(tx, deps, permissionRequest);
      if (!isDeepStrictEqual(permission, initial.permission)) fail('STALE', 'DENSE_QUERY_PERMISSION_CHANGED');
      if (candidateB) await candidateB.assertCurrentReceipt(tx);
      const queryWindow: ProcessingWindow = { stage: 'QUERY', expiresAt: permission.expiresAt, budgetMs: 0 };
      await checkProcessingWindow(tx, admission.validUntil, queryWindow);
      const result = await decide(tx, corpus, admission.versions, admission.validUntil);
      await checkProcessingWindow(tx, admission.validUntil, queryWindow);
      return { result, admissionEnd: admission.validUntil, queryWindow };
    });
  };

  return {
    withCurrentCorpus, atQueryBoundary, config, candidateB,
    rank: (tx: pg.PoolClient, corpus: DenseCorpus) => rankDenseProjection(tx, corpus, vector!, config, fingerprint),
    provenance: {
      configFingerprint: fingerprint, corpusFingerprint: initial.corpusFingerprint,
      requestId: request.requestId, role: 'query' as const,
      configuredModel: outcome.result.configuredModel, providerModelEcho: outcome.result.providerModelEcho,
      observedResponseEnvelope: outcome.result.observedResponseEnvelope,
    },
  };
}

async function rankKnowledge(input: RankingInput) {
  const prepared = await prepareDenseQuery(input);
  if (!prepared) return { status: 'EMPTY' as const };
  const ranked = await prepared.withCurrentCorpus(async (tx, corpus) => ({
    status: 'OK' as const, cohort: corpus.map(({ rowRevision: _rowRevision, ...chunk }) => chunk),
    ranking: await prepared.rank(tx, corpus), provenance: prepared.provenance,
  }));
  return prepared.atQueryBoundary(ranked.admissionEnd, [ranked.queryWindow], () => ranked.result);
}

export const rankDenseKnowledge = withDenseFailureClassification(rankKnowledge);

async function readAllowedQueryPermission(
  tx: pg.PoolClient,
  deps: RankingDependencies,
  request: QueryPermissionRequest,
) {
  const permission = await deps.readQueryPermission(tx, structuredClone(request));
  if (permission.status === 'UNAVAILABLE') fail('BLOCKED', 'QUERY_PROCESSING_PERMISSION_UNAVAILABLE');
  if (permission.status !== 'ALLOWED' || !isDeepStrictEqual(permission.request, request) ||
      !permission.permissionRef.trim() || !(permission.expiresAt instanceof Date) ||
      !Number.isFinite(permission.expiresAt.getTime())) fail('DENIED', 'QUERY_PROCESSING_PERMISSION_INVALID');
  return structuredClone(permission);
}

const rerankInstruction = 'Rank candidates by relevance to the query.';
// The merged 023 capability owns two 10 s attempts and at most one 1 s backoff.
const rerankBudgetMs = 21_000;

type RerankPermissionRequest = {
  readonly purpose: 'NONPERSONAL_TECHNICAL_QUERY_AND_CHUNK_RERANK';
  readonly queryHash: string;
  readonly corpusFingerprint: string;
  readonly rerankerConfigFingerprint: string;
  readonly candidateB?: CandidateBAttemptContext;
  readonly totalBudgetMs: number;
  readonly candidates: readonly Pick<DenseCorpus[number],
    'id' | 'versionId' | 'revision' | 'semanticVersion' | 'contentHash' | 'sourceSetHash' | 'pointerHash' | 'chunkHash'>[];
};

type RerankPermission =
  | { readonly status: 'DENIED' | 'UNAVAILABLE' }
  | {
      readonly status: 'ALLOWED';
      readonly request: RerankPermissionRequest;
      readonly sourceRightsRef: string;
      readonly permissionRef: string;
      readonly expiresAt: Date;
    };

type RetrievalDependencies = RankingDependencies & {
  readonly reranker: CreateRerankerOptions;
  // A separate verified owner decision for this exact query and ordered technical chunk set.
  readRerankPermission(tx: pg.PoolClient, request: RerankPermissionRequest): Promise<RerankPermission>;
};

type RetrievalInput = Omit<RankingInput, 'dependencies'> & { readonly dependencies?: RetrievalDependencies };

async function readAllowedRerankPermission(
  tx: pg.PoolClient,
  deps: RetrievalDependencies,
  request: RerankPermissionRequest,
) {
  const permission = await deps.readRerankPermission(tx, structuredClone(request));
  if (permission.status === 'UNAVAILABLE') fail('BLOCKED', 'RERANK_PROCESSING_PERMISSION_UNAVAILABLE');
  if (permission.status !== 'ALLOWED' || !isDeepStrictEqual(permission.request, request) ||
      typeof permission.permissionRef !== 'string' || !permission.permissionRef.trim() ||
      typeof permission.sourceRightsRef !== 'string' || !permission.sourceRightsRef.trim() ||
      !(permission.expiresAt instanceof Date) || !Number.isFinite(permission.expiresAt.getTime())) {
    fail('DENIED', 'RERANK_PROCESSING_PERMISSION_INVALID');
  }
  return structuredClone(permission);
}

export function validateDenseRerankResult(request: RerankRequest, result: RerankResult): void {
  const positions = new Map(request.candidates.map(({ candidateId }, index) => [candidateId, index]));
  const seen = new Set<string>();
  if (result.results.length !== positions.size || positions.size !== request.candidates.length ||
      result.configuredModelId !== 'qwen3-rerank' ||
      result.configuredModelRevision !== null || !result.providerRequestId) fail('INVALID', 'DENSE_RERANK_RESULT_INVALID');
  for (const [index, row] of result.results.entries()) {
    const previous = result.results[index - 1];
    const position = positions.get(row.candidateId);
    if (position === undefined || seen.has(row.candidateId) || row.rank !== index + 1 ||
        !Number.isFinite(row.score) || row.score < 0 || row.score > 1 ||
        (previous && (previous.score < row.score ||
          (previous.score === row.score && positions.get(previous.candidateId)! >= position)))) {
      fail('INVALID', 'DENSE_RERANK_RESULT_INVALID');
    }
    seen.add(row.candidateId);
  }
}

function rerankFailure(error: unknown): never {
  if (!(error instanceof RerankerTechnicalError)) throw error;
  const providerFailure = toSafeRerankerErrorMetadata(error);
  const code = error.code === 'CONFIGURATION' ? 'BLOCKED' :
    ['PARTIAL_RESPONSE', 'MALFORMED_RESPONSE', 'IDENTITY_MAPPING_FAILURE', 'INVALID_INPUT'].includes(error.code)
      ? 'INVALID' : 'FAILED';
  throw Object.assign(new Error('DENSE_RERANK_FAILED'), { code, providerFailure });
}

async function selectCandidateB(
  tx: pg.PoolClient,
  attempt: CandidateBAttempt,
  query: string,
  ranking: readonly DenseRank[],
  admitted: ReadonlyMap<string, { reference: DenseReference; text: string }>,
): Promise<readonly string[]> {
  const corpus = [...admitted.values()].map(({ reference, text }) => Object.freeze({
    ...reference, sources: Object.freeze(reference.sources.map(source => Object.freeze({ ...source }))), text,
  }));
  const view = Object.freeze({
    attemptId: attempt.context.attemptId,
    query,
    corpus: Object.freeze(corpus),
    denseRanking: Object.freeze(ranking.map(rank => Object.freeze({ ...rank }))),
  });
  const selected = await withCandidateBDatabase(tx, async db => {
    const selection = await attempt.select(db, view);
    if (!selection) return null;
    const { attemptId, ids } = selection;
    if (!Array.isArray(ids)) return null;
    const length = ids.length;
    if (!Number.isSafeInteger(length) || length < 1 || length > 20) return null;
    const copied: string[] = [];
    for (const id of ids) {
      if (copied.length >= length) return null;
      copied.push(id);
    }
    return copied.length === length ? { attemptId, ids: copied } : null;
  });
  if (!selected || selected.attemptId !== view.attemptId) fail('INVALID', 'B_SELECTION_INVALID');
  const { ids } = selected;
  if (new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string' || !admitted.has(id))) {
    fail('INVALID', 'B_SELECTION_INVALID');
  }
  return ids;
}

type RetrievedContext<Distance extends number | null> = { status: 'EMPTY' } | {
  status: 'OK';
  candidates: Array<DenseReference & { denseDistance: Distance; rerankScore: number; rerankRank: number }>;
  provenance: {
    embedding: NonNullable<Awaited<ReturnType<typeof prepareDenseQuery>>>['provenance'];
    reranker: Pick<RerankResult, 'provider' | 'configuredModelId' | 'configuredModelRevision' | 'providerRequestId' | 'usage'> &
      { configFingerprint: string };
  };
};

/** Return bounded technical references only, after current authority verifies the whole attempt. */
function retrieveContext(input: RetrievalInput): Promise<RetrievedContext<number>>;
function retrieveContext(input: RetrievalInput, operations: CandidateBOperations): Promise<RetrievedContext<number | null>>;
async function retrieveContext(input: RetrievalInput, operations?: CandidateBOperations) {
  const { query, dependencies: deps } = input;
  const options = deps ? Object.freeze({ baseUrl: deps.reranker.baseUrl }) : null;
  const prepared = await prepareDenseQuery(input, operations);
  if (!prepared) return { status: 'EMPTY' as const };
  const candidateB = prepared.candidateB;
  if (!deps || !options) fail('BLOCKED', 'RERANK_PROCESSING_AUTHORITY_UNAVAILABLE');
  const assertCurrentConfig = () => {
    if (deps.reranker.baseUrl !== options.baseUrl) fail('STALE', 'RERANK_CONFIG_CHANGED');
  };
  assertCurrentConfig();
  let port: ReturnType<typeof createReranker>;
  try {
    port = createReranker(options);
  } catch (error) {
    rerankFailure(error);
  }

  const dispatchDecision = await prepared.withCurrentCorpus(async (tx, corpus, versions, validUntil) => {
    const ranking = await prepared.rank(tx, corpus);
    const byId = new Map(corpus.map(chunk => [chunk.id, chunk]));
    const versionChunks = new Map(versions.map(version => [version.id,
      new Map(deriveKnowledgeChunks(version.content, prepared.config.maxInputChars).map(chunk => [chunk.pointer, chunk])),
    ]));
    const reconstruct = (id: string) => {
      const row = byId.get(id);
      const content = row && versionChunks.get(row.versionId)?.get(row.pointer);
      if (!row || !content || content.chunkHash !== row.chunkHash || content.pointerHash !== row.pointerHash) {
        fail('INCOMPLETE_CORPUS', 'DENSE_RERANK_CHUNK_UNAVAILABLE');
      }
      const { rowRevision: _rowRevision, ...reference } = row;
      return { reference, text: content.text };
    };
    let candidates;
    if (candidateB) {
      const admitted = new Map(corpus.map(({ id }) => [id, reconstruct(id)]));
      const selected = await selectCandidateB(tx, candidateB, query, ranking, admitted);
      const distanceById = new Map(ranking.map(({ id, distance }) => [id, distance]));
      candidates = selected.map(id => ({ ...admitted.get(id)!, distance: distanceById.get(id) ?? null }));
    } else {
      candidates = ranking.map(({ id, distance }) => ({ ...reconstruct(id), distance }));
    }
    const request: RerankRequest = {
      query, options: { instruct: rerankInstruction },
      candidates: candidates.map(({ reference, text }) => ({ candidateId: reference.id, candidateText: text })),
    };
    const permissionRequest: RerankPermissionRequest = {
      purpose: 'NONPERSONAL_TECHNICAL_QUERY_AND_CHUNK_RERANK',
      queryHash: createHash('sha256').update(query).digest('hex'),
      corpusFingerprint: prepared.provenance.corpusFingerprint,
      rerankerConfigFingerprint: createHash('sha256').update(JSON.stringify([options, rerankInstruction, '023'])).digest('hex'),
      totalBudgetMs: rerankBudgetMs,
      ...(candidateB ? { candidateB: candidateB.context } : {}),
      candidates: candidates.map(({ reference }) => {
        const { id, versionId, revision, semanticVersion, contentHash, sourceSetHash, pointerHash, chunkHash } = reference;
        return { id, versionId, revision, semanticVersion, contentHash, sourceSetHash, pointerHash, chunkHash };
      }),
    };
    assertCurrentConfig();
    candidateB?.assertCurrentConfig();
    const permission = await readAllowedRerankPermission(tx, deps, permissionRequest);
    if (candidateB) await candidateB.assertCurrentReceipt(tx);
    const window: ProcessingWindow = { stage: 'RERANK', expiresAt: permission.expiresAt, budgetMs: rerankBudgetMs };
    await checkProcessingWindow(tx, validUntil, window);
    return { request, permissionRequest, permission, candidates, window };
  });

  const dispatch = dispatchDecision.result;
  let result: RerankResult;
  try {
    result = await prepared.atQueryBoundary(dispatchDecision.admissionEnd,
      [dispatchDecision.queryWindow, dispatch.window], advancingTime => {
        const deadline = advancingTime() + dispatch.window.budgetMs;
        assertCurrentConfig();
        return port.rerank(dispatch.request, attemptTimeoutMs => {
          assertCurrentConfig();
          const now = new Date(advancingTime());
          assertProcessingWindow(now, dispatchDecision.admissionEnd, dispatchDecision.queryWindow);
          assertProcessingWindow(now, dispatchDecision.admissionEnd, {
            ...dispatch.window, budgetMs: attemptTimeoutMs,
          });
          if (now.getTime() + attemptTimeoutMs > deadline) fail('DENIED', 'RERANK_PERMISSION_WINDOW_EXPIRED');
        });
      });
  } catch (error) {
    rerankFailure(error);
  }
  const releaseDecision = await prepared.withCurrentCorpus(async (tx, _corpus, _versions, validUntil) => {
    assertCurrentConfig();
    const permission = await readAllowedRerankPermission(tx, deps, dispatch.permissionRequest);
    if (candidateB) await candidateB.assertCurrentReceipt(tx);
    assertCurrentConfig();
    if (!isDeepStrictEqual(permission, dispatch.permission)) fail('STALE', 'RERANK_PROCESSING_PERMISSION_CHANGED');
    validateDenseRerankResult(dispatch.request, result);
    const window: ProcessingWindow = { stage: 'RERANK', expiresAt: permission.expiresAt, budgetMs: 0 };
    await checkProcessingWindow(tx, validUntil, window);
    const byId = new Map(dispatch.candidates.map(candidate => [candidate.reference.id, candidate]));
    return {
      window, status: 'OK' as const,
      candidates: result.results.slice(0, 5).map(({ candidateId, score, rank }) => {
        const { reference, distance } = byId.get(candidateId)!;
        return { ...reference, denseDistance: distance, rerankScore: score, rerankRank: rank };
      }),
      provenance: {
        embedding: prepared.provenance,
        reranker: {
          configFingerprint: dispatch.permissionRequest.rerankerConfigFingerprint,
          provider: result.provider, configuredModelId: result.configuredModelId,
          configuredModelRevision: result.configuredModelRevision,
          providerRequestId: result.providerRequestId, usage: result.usage,
        },
      },
    };
  });
  const { window, ...released } = releaseDecision.result;
  return prepared.atQueryBoundary(releaseDecision.admissionEnd, [releaseDecision.queryWindow, window], () => {
    assertCurrentConfig();
    return released;
  });
}

export const retrieveDenseContext = withDenseFailureClassification((input: RetrievalInput) => retrieveContext(input));

/** Internal Candidate B assembly; raw content stays inside the verified ranking decision. */
export const retrieveCandidateBContext = withDenseFailureClassification(
  async (input: RetrievalInput & { readonly candidateB: CandidateBOperations }) => {
    if (!input.candidateB) fail('BLOCKED', 'B_OPERATIONS_UNAVAILABLE');
    return retrieveContext(input, input.candidateB);
  },
);
