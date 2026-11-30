import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  getProfessionalKnowledgeVersion,
  lockProfessionalKnowledgeVersion,
  resolveProfessionalReviewStaffAuthority,
  validateProfessionalKnowledgeVersionContract,
  type ProfessionalApprovalProvider,
  type ProfessionalKnowledgeVersionSnapshot,
  type ProfessionalQualificationProvider,
} from '@xiaoshuyin/domain';
import { resolveDigitalUseProfessionalKnowledgeBinding } from '@xiaoshuyin/scenes/digital-use';
import type pg from 'pg';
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
  type EmbeddingRequest,
  type EmbeddingRuntimeConfig,
} from '../embedding/index.js';
import { denseConfigFingerprint, deriveKnowledgeChunks, normalizeDenseDocumentResult } from './projection.js';
import { withDenseRetrievalAdmission, type DenseRetrievalAdmissionInput } from './admission.js';
import {
  normalizeSceneKnowledgeRefs, persistDenseProjection, rankDenseProjection, readDenseProjectionCorpus,
  type DenseProjectionChunk,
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
export async function generateDenseKnowledgeProjection(input: GenerationInput): Promise<readonly string[]> {
  const { pool, versionId } = input;
  const deps = input.dependencies ?? fail('BLOCKED', 'DOCUMENT_PROCESSING_AUTHORITY_UNAVAILABLE');
  const actor = { accountId: input.actor.accountId, assignmentId: input.actor.assignmentId };
  const { transport } = deps.embedding;
  // 020 reloads its own configuration when embedding. Both reads use the same immutable input.
  const env = Object.freeze({ ...deps.embedding.env });
  const config = loadDenseConfig(env, 'document');
  const port = createEmbeddingProvider({ env }, transport === undefined ? {} : { transport });
  const fingerprint = denseConfigFingerprint(config);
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
    if (!isDeepStrictEqual(snapshot, initial) || !isDeepStrictEqual(authority, initialAuthority) ||
        !isDeepStrictEqual(config, loadDenseConfig(deps.embedding.env, 'document')) || deps.embedding.transport !== transport) {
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
    assertCurrentWindow(snapshot, validated.validatedAt, lock ? 0 : config.totalBudgetMs);
    return Math.min(
      snapshot.permission.expiresAt.getTime(),
      ...[snapshot.version.effectiveTo, validated.proof.effectiveTo, validated.qualification.validTo]
        .map(end => end === null ? Infinity : Date.parse(end)),
    );
  }

  const projected: DenseProjectionChunk[] = [];
  for (let offset = 0; offset < initial.chunks.length; offset += config.maxBatchSize) {
    const authority = offset === 0 ? initialAuthority : await currentAuthority();
    await withProfessionalKnowledgeAdminTransaction(pool, actor, tx =>
      recheck(tx, authority, offset === 0 ? 'RESOLVE' : 'REVALIDATE', false));
    const batch = initial.chunks.slice(offset, offset + config.maxBatchSize);
    const request: EmbeddingRequest = {
      requestId: randomUUID(), configuredModelId: config.modelId,
      configuredModelVersionOrRevision: config.modelVersionOrRevision,
      outputType: 'dense', denseDimension: config.denseDimension, items: batch.map(chunk => chunk.text),
    };
    const outcome = await port.embed(request);
    if (outcome.kind === 'FAILED') {
      throw Object.assign(new Error('DENSE_DOCUMENT_EMBEDDING_FAILED'), {
        code: 'FAILED', providerFailure: { errorClass: outcome.failure.errorClass, errorCode: outcome.failure.errorCode },
      });
    }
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
    const proof = authority.approval.proof;
    // The owner command checks the executing actor and the bound proof reviewer
    // against the DB clock after the last projection statement.
    const staff = await resolveProfessionalReviewStaffAuthority(tx, {
      assignmentRef: proof.staffAssignmentRef,
      accountId: proof.reviewerAccountId,
      personId: proof.reviewerPersonId,
    });
    if (staff.status === 'UNAVAILABLE') fail('BLOCKED', 'DOCUMENT_STAFF_AUTHORITY_UNAVAILABLE');
    if (staff.status !== 'RESOLVED') fail('STALE', 'DENSE_PROJECTION_STAFF_AUTHORITY_EXPIRED');
    const { rows: [clock] } = await tx.query<{ now: Date }>('SELECT clock_timestamp() AS now');
    if (!clock || !(clock.now.getTime() < authorityExpiresAt)) {
      fail('STALE', 'DENSE_PROJECTION_AUTHORITY_EXPIRED');
    }
    return ids;
  });
}

type QueryPermissionRequest = {
  readonly purpose: 'NONPERSONAL_TECHNICAL_QUERY_EMBEDDING';
  readonly queryHash: string;
  readonly configFingerprint: string;
  readonly maxAttempts: number;
  readonly totalBudgetMs: number;
  readonly requestTimeoutMs: number;
  readonly retryBaseDelayMs: number;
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

async function assertQueryWindow(
  tx: pg.PoolClient,
  expiresAt: Date,
  admissionEnd: Date | null,
  budgetMs: number,
) {
  const { rows: [clock] } = await tx.query<{ now: Date }>('SELECT clock_timestamp() AS now');
  if (!clock) fail('BLOCKED', 'QUERY_AUTHORITY_CLOCK_UNAVAILABLE');
  if (clock.now.getTime() + budgetMs >= Math.min(expiresAt.getTime(), admissionEnd?.getTime() ?? Infinity)) {
    fail('DENIED', 'QUERY_PERMISSION_WINDOW_EXPIRED');
  }
}

/** Exact dense-only ranking over one verified cohort. The query and its vector are transient. */
export async function rankDenseKnowledge(input: RankingInput) {
  const { dependencies, query, pool, familyId, caseId, targetPersonId } = input;
  const scope: DenseRetrievalAdmissionInput = {
    pool, familyId, caseId, targetPersonId, actor: { ...input.actor }, ...(dependencies ? { dependencies } : {}),
  };
  const initial = await withDenseRetrievalAdmission(scope, async (tx, admission, authorityFingerprint) => {
    if (admission.versions.length === 0) return null;
    const deps = dependencies ?? fail('BLOCKED', 'QUERY_PROCESSING_AUTHORITY_UNAVAILABLE');
    const env = Object.freeze({ ...deps.embedding.env });
    const config = loadDenseConfig(env, 'query');
    if (!query.trim() || query.length > config.maxInputChars) fail('INVALID', 'DENSE_QUERY_INVALID');
    const fingerprint = denseConfigFingerprint(config);
    const corpus = await readDenseProjectionCorpus(tx, admission.versions, config, fingerprint);
    const corpusFingerprint = createHash('sha256').update(JSON.stringify([fingerprint, corpus])).digest('hex');
    const permissionRequest: QueryPermissionRequest = {
      purpose: 'NONPERSONAL_TECHNICAL_QUERY_EMBEDDING', queryHash: createHash('sha256').update(query).digest('hex'),
      configFingerprint: fingerprint, maxAttempts: config.maxAttempts, totalBudgetMs: config.totalBudgetMs,
      requestTimeoutMs: config.requestTimeoutMs, retryBaseDelayMs: config.retryBaseDelayMs,
    };
    const permission = await readAllowedQueryPermission(tx, deps, permissionRequest);
    await assertQueryWindow(tx, permission.expiresAt, admission.validUntil, config.totalBudgetMs);
    return { deps, env, config, fingerprint, corpus, corpusFingerprint, permission, permissionRequest, authorityFingerprint,
      transport: deps.embedding.transport };
  });
  if (!initial) return { status: 'EMPTY' as const };

  const { deps, env, config, fingerprint, permissionRequest, transport } = initial;
  const port = createEmbeddingProvider({ env }, transport === undefined ? {} : { transport });
  const request: EmbeddingRequest = {
    requestId: randomUUID(), configuredModelId: config.modelId,
    configuredModelVersionOrRevision: config.modelVersionOrRevision,
    outputType: 'dense', denseDimension: config.denseDimension, items: [query],
  };
  const outcome = await port.embed(request);
  if (outcome.kind === 'FAILED') {
    throw Object.assign(new Error('DENSE_QUERY_EMBEDDING_FAILED'), {
      code: 'FAILED', providerFailure: { errorClass: outcome.failure.errorClass, errorCode: outcome.failure.errorCode },
    });
  }
  const [vector] = normalizeDenseDocumentResult(request, outcome.result);
  return withDenseRetrievalAdmission(scope, async (tx, admission, authorityFingerprint) => {
    if (authorityFingerprint !== initial.authorityFingerprint ||
        !isDeepStrictEqual(config, loadDenseConfig(deps.embedding.env, 'query')) ||
        deps.embedding.transport !== transport) fail('STALE', 'DENSE_QUERY_AUTHORITY_CHANGED');
    const corpus = await readDenseProjectionCorpus(tx, admission.versions, config, fingerprint);
    if (!isDeepStrictEqual(corpus, initial.corpus)) fail('STALE', 'DENSE_CORPUS_CHANGED');
    const permission = await readAllowedQueryPermission(tx, deps, permissionRequest);
    if (!isDeepStrictEqual(permission, initial.permission)) fail('STALE', 'DENSE_QUERY_PERMISSION_CHANGED');
    await assertQueryWindow(tx, permission.expiresAt, admission.validUntil, 0);
    const ranking = await rankDenseProjection(tx, corpus, vector!, config, fingerprint);
    await assertQueryWindow(tx, permission.expiresAt, admission.validUntil, 0);
    return {
      status: 'OK' as const, cohort: corpus.map(({ rowRevision: _rowRevision, ...chunk }) => chunk), ranking,
      provenance: {
        configFingerprint: fingerprint, corpusFingerprint: initial.corpusFingerprint,
        requestId: request.requestId, role: 'query' as const,
        configuredModel: outcome.result.configuredModel, providerModelEcho: outcome.result.providerModelEcho,
        observedResponseEnvelope: outcome.result.observedResponseEnvelope,
      },
    };
  });
}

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
