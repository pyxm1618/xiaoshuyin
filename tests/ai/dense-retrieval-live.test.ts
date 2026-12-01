import { createHash, randomUUID } from 'node:crypto';
import { inspect, isDeepStrictEqual } from 'node:util';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { Client, Pool } from 'pg';
import { expect, it, vi } from 'vitest';
import {
  getProfessionalKnowledgeVersion, hashProfessionalKnowledgeApprovalBinding,
  hashProfessionalKnowledgeContent, hashProfessionalKnowledgeSourceSet,
  type ProfessionalApprovalProof,
} from '@xiaoshuyin/domain';
import { buildApp } from '../../apps/server/api/src/app.js';
import { withProfessionalKnowledgeAdminTransaction } from '../../apps/server/api/src/db/tx.js';
import { releaseKnowledgeVersion } from '../../apps/server/api/src/services/professional-knowledge.js';
import { loadEmbeddingRuntimeConfig } from '../../apps/server/api/src/ai/embedding/index.js';
import { createReranker } from '../../apps/server/api/src/ai/reranker/index.js';
import { generateDenseKnowledgeProjection, retrieveDenseContext } from '../../apps/server/api/src/ai/dense-retrieval/index.js';
import { withDenseRetrievalAdmission } from '../../apps/server/api/src/ai/dense-retrieval/admission.js';
import { denseConfigFingerprint, deriveKnowledgeChunks } from '../../apps/server/api/src/ai/dense-retrieval/projection.js';
import { persistDenseProjection } from '../../apps/server/api/src/ai/dense-retrieval/repository.js';
import { createSafetyFixture, type ActorSession } from '../setup/safety.js';
import corpus from '../fixtures/dense-retrieval-corpus.json';

const corpusHash = '5fdf72f25cef4139fe07f8eb4f42a03d48ba2224047e0f017bb14d525aae3fe9';
const queryHash = 'b7d5a772ba237297f98c1160ce0a71c27cfe23366aee814a9ebea2eb776b0da0';
const approvedEmbeddingFingerprint = 'a417ea9ab0bd43422ba7058fc8ddc20909a17247b0ace37a243782beb93aba41';
const approvedRerankerFingerprint = '30ee0a2b32b517dfec1fd88ef1ed565f7c02cb7b06d94fa7976a3f0c5dc34c36';
const admittedBase = '1f02db0b47403309224b4389453bafd08c83a457';
const approvalRef = 'owner:01a22bcb-2f76-7740-a25f-47ea4c71c2aa:call_aac03435cb574974bccf0065ca70b75e:pr-274';
const approvedSequence = ['document', 'document', 'query', 'rerank'] as const;
type OutboundStage = typeof approvedSequence[number];

const scenePackageVersion = 's24-stage-a-synthetic';
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const admitted = corpus.versions[0]!;
const denied = corpus.versions[1]!;

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(name + ' is required');
  return value;
}

function verifyManifest() {
  expect(sha(readFileSync(new URL('../fixtures/dense-retrieval-corpus.json', import.meta.url)))).toBe(corpusHash);
  expect(corpus.query.sha256).toBe(queryHash);
  expect(sha(corpus.query.text)).toBe(queryHash);
  for (const version of corpus.versions) {
    expect(hashProfessionalKnowledgeContent(version.content)).toBe(version.contentHash);
    expect(hashProfessionalKnowledgeSourceSet(version.sources)).toBe(version.sourceSetHash);
    expect(deriveKnowledgeChunks(version.content, 6000).map(({ text: _text, ...identity }) => identity)).toEqual(version.chunks);
  }
  expect(admitted.chunks).toHaveLength(corpus.expected.admittedChunkCount);
  expect(denied.chunks[0]!.chunkHash).toBe(admitted.chunks[0]!.chunkHash);
}


type StageACode =
  | 'STAGE_A_VECTOR_READBACK_MISMATCH' | 'STAGE_A_WORKSPACE_REJECTED'
  | 'STAGE_A_OUTBOUND_REJECTED' | 'STAGE_A_DATABASE_REJECTED'
  | 'STAGE_A_SETUP_REJECTED' | 'STAGE_A_CLEANUP_FAILED' | 'STAGE_A_EVIDENCE_WRITE_FAILED';

class StageAError extends Error {
  constructor(readonly code: StageACode) {
    super(code);
  }
}

function stageAFailure(error: unknown) {
  const code = error instanceof StageAError ? error.code : 'STAGE_A_STEP_FAILED';
  return { evidence: { code }, reportedError: new Error(code) };
}

function verifyVectorReadback(actual: readonly number[], expected: readonly number[] | undefined) {
  if (!isDeepStrictEqual(actual, expected)) throw new StageAError('STAGE_A_VECTOR_READBACK_MISMATCH');
}

function verifyDeniedWouldEnterTopK(deniedDistance: number, oracle: readonly { distance: number }[], limit: number) {
  // The Kth item is at zero-based index K - 1. Equality is insufficient for this control.
  expect(deniedDistance).toBeLessThan(oracle[limit - 1]!.distance);
}

it('kills the Stage A adversarial control strictly at the Kth item', () => {
  const ranked = Array.from({ length: 21 }, (_, index) => ({ distance: index + 1 }));
  expect(() => verifyDeniedWouldEnterTopK(19.5, ranked, 20)).not.toThrow();
  expect(() => verifyDeniedWouldEnterTopK(20, ranked, 20)).toThrow();
  expect(() => verifyDeniedWouldEnterTopK(20.5, ranked, 20)).toThrow();
});

it('keeps deliberate mismatch logs and evidence free of vectors, credentials and payloads', () => {
  const actual = [0.123456789, 2];
  const provider = [0.987654321, 2];
  let mismatch: unknown;
  verifyVectorReadback(actual, [...actual]);
  try {
    verifyVectorReadback(actual, provider);
  } catch (error) {
    mismatch = error;
  }
  const rawCredential = 'SYNTHETIC_UNAUTHORIZED_CREDENTIAL';
  const rawPayload = 'Synthetic unapproved payload sentinel';
  const unsafeError = Object.assign(new Error(rawPayload), { name: rawCredential, code: rawCredential });
  expect(mismatch).toBeInstanceOf(Error);
  expect(inspect(mismatch).includes(String(actual[0])) || inspect(mismatch).includes(String(provider[0]))).toBe(false);
  const protections = [mismatch, unsafeError].map(stageAFailure);
  expect(protections.map(({ evidence }) => evidence.code)).toEqual([
    'STAGE_A_VECTOR_READBACK_MISMATCH', 'STAGE_A_STEP_FAILED',
  ]);
  const output = inspect(protections) + JSON.stringify(protections.map(({ evidence }) => evidence));
  for (const sentinel of [String(actual[0]), String(provider[0]), rawCredential, rawPayload]) {
    expect(output.includes(sentinel)).toBe(false);
  }
});

it('binds the fixed Stage A query, knowledge source sets and chunk identities', verifyManifest);

async function publishFixture(admin: Pool, pool: Pool, actor: ActorSession, assignmentId: string, entry: typeof admitted) {
  const source = entry.sources[0]!;
  await admin.query(
    'INSERT INTO professional_knowledge_items (id,knowledge_key,created_by_account_id,created_by_person_id) VALUES ($1,$2,$3,$4)',
    [entry.knowledgeId, 's24-stage-a-' + entry.fixtureRole.toLowerCase(), actor.accountId, actor.personId],
  );
  const ref = {
    knowledgeId: entry.knowledgeId, semanticVersion: entry.semanticVersion,
    contentHash: entry.contentHash,
    sourceSetHash: entry.sourceSetHash,
  };
  const scope = {
    product: 'V1', sceneCode: 'DIGITAL_USE', scenePackageVersion, stages: ['ASSESSMENT'],
    ageBands: ['ADULT'], applicability: [], exclusions: [],
    riskLevels: ['LOW'], locale: 'zh-CN',
  };
  const { rows: [{ id: versionId }] } = await admin.query<{ id: string }>(
    `INSERT INTO professional_knowledge_versions
       (id, knowledge_id, semantic_version, lifecycle_status, review_state, validity_state, content, content_hash,
        source_set_hash, scope_metadata, locale, created_by_account_id, created_by_person_id)
      VALUES ($9,$1,$2,'CANDIDATE','CURRENT','VALID',$3,$4,$5,$6,'zh-CN',$7,$8) RETURNING id`,
    [entry.knowledgeId, ref.semanticVersion, entry.content, ref.contentHash, ref.sourceSetHash, scope, actor.accountId, actor.personId, entry.knowledgeVersionId],
  );
  await admin.query(
    `INSERT INTO professional_knowledge_sources
       (knowledge_version_id,knowledge_revision,ordinal,source_ref,source_version,source_hash,snapshot_metadata)
     VALUES ($1,1,1,$2,'1',$3,'{}')`,
    [versionId, source.sourceRef, source.sourceHash],
  );
  const version = await withProfessionalKnowledgeAdminTransaction(
    pool, { accountId: actor.accountId, assignmentId },
    (tx) => getProfessionalKnowledgeVersion(tx, versionId),
  );
  expect(version).not.toBeNull();
  const reviewedScope = {
    product: version!.scope.product, sceneCode: version!.scope.sceneCode,
    scenePackageVersion, stages: version!.scope.stages, ageBands: version!.scope.ageBands, locale: version!.scope.locale,
  };
  const now = Date.now();
  const qualification = {
    status: 'RESOLVED' as const, qualificationRef: 's24-test-only-qualification',
    reviewerIdentity: 's24-test-only-reviewer', reviewerAccountId: actor.accountId, reviewerPersonId: actor.personId,
    scope: reviewedScope, validFrom: new Date(now - 120_000).toISOString(), validTo: new Date(now + 600_000).toISOString(),
  };
  const proof: ProfessionalApprovalProof = {
    ...ref, proofId: 's24-proof-' + crypto.randomUUID(), semanticBindingHash: hashProfessionalKnowledgeApprovalBinding(version!),
    sourceRefs: [source.sourceRef], scope: reviewedScope,
    reviewerIdentity: qualification.reviewerIdentity,
    reviewerAccountId: actor.accountId, reviewerPersonId: actor.personId,
    staffAssignmentRef: assignmentId, staffCapability: 'PROFESSIONAL_REVIEW',
    qualificationRef: qualification.qualificationRef, qualificationScope: reviewedScope,
    approvalStatus: 'APPROVED', publicationStatus: 'EFFECTIVE',
    reviewedAt: new Date(now - 60_000).toISOString(), effectiveFrom: new Date(now - 30_000).toISOString(),
    effectiveTo: new Date(now + 600_000).toISOString(),
  };
  const release = await releaseKnowledgeVersion({
    pool: pool, accountId: actor.accountId, personId: actor.personId, assignmentId,
    idempotencyKey: 'release-' + proof.proofId, versionId, expectedRevision: version!.revision, approvalProofId: proof.proofId,
    approvalProvider: {
      async resolve() { return { status: 'RESOLVED', proof }; },
      async revalidate() { return { status: 'RESOLVED', proof }; },
    },
    qualificationProvider: { async resolve() { return qualification; } },
    sceneBindingResolver(packageVersion) {
      return { status: 'RESOLVED', sceneCode: 'DIGITAL_USE', scenePackageVersion: packageVersion, refs: [ref] };
    },
  });
  expect(release.lifecycleStatus).toBe('PUBLISHED');
  return { ref, versionId, proof, qualification };
}

const rankInstruction = 'Rank candidates by relevance to the query.';
const safeRequestId = (value: unknown): string => {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9._-]{1,128}$/.test(value)) {
    throw new Error('Invalid observed Provider request ID');
  }
  return value;
};
const l2 = (left: readonly number[], right: readonly number[]) =>
  Math.hypot(...left.map((coordinate, index) => coordinate - right[index]!));

type ProjectionRow = {
  id: string; chunk_pointer: string; chunk_pointer_hash: string; chunk_hash: string;
  embedding: string; generation_request_ref: string; provider_model_echo: string;
  content_hash: string; source_set_hash: string; config_fingerprint: string;
};
type ProviderRequest = {
  stage: string; requestId: string; modelEcho: string; elapsedMs: number;
  totalTokens: number | 'UNKNOWN'; cost: 'UNKNOWN';
};
type Distance = { id: string; distance: number };
type RerankPosition = { index: number; score: number };

type WitnessState = {
  phase: string; documentCount: number; queryReady: boolean; rerankTexts: string[];
};

function guardWorkspace(
  config: ReturnType<typeof loadEmbeddingRuntimeConfig>, reranker: { baseUrl: string },
) {
  const embeddingFingerprint = denseConfigFingerprint(config);
  const rerankerFingerprint = sha(JSON.stringify([reranker, rankInstruction, '023']));
  if (!/^https:\/\/[a-z0-9-]+\.cn-beijing\.maas\.aliyuncs\.com$/.test(config.baseUrl) ||
      reranker.baseUrl !== config.baseUrl + '/api/v1' ||
      embeddingFingerprint !== approvedEmbeddingFingerprint || rerankerFingerprint !== approvedRerankerFingerprint ||
      config.modelId !== corpus.expected.embeddingModel || config.denseDimension !== corpus.expected.dimension ||
      config.denseOutputParam !== 'dense' || config.maxAttempts !== 1 || config.maxBatchSize !== 16 ||
      config.maxInputChars !== 6000 || config.verificationEnabled) {
    throw new StageAError('STAGE_A_WORKSPACE_REJECTED');
  }
  return { embeddingFingerprint, rerankerFingerprint };
}

function makeOutboundGuard(
  config: Pick<ReturnType<typeof loadEmbeddingRuntimeConfig>, 'endpointUrl'>,
  reranker: { baseUrl: string },
  readState: () => WitnessState,
  forwarded: OutboundStage[] = [],
) {
  const rerankEndpoint = reranker.baseUrl + '/services/rerank/text-rerank/text-rerank';
  return (destination: string, init?: RequestInit) => {
    const stage = approvedSequence[forwarded.length];
    const isEmbedding = stage !== 'rerank';
    const { phase, documentCount, queryReady, rerankTexts } = readState();
    const expectedDocumentCount = forwarded.length === 0 ? 0 : 16;
    const texts = stage === 'document'
      ? admitted.content.passages.slice(expectedDocumentCount, expectedDocumentCount + 16)
      : [corpus.query.text];
    if (!stage || destination !== (isEmbedding ? config.endpointUrl : rerankEndpoint) ||
        init?.method !== 'POST' || init.redirect !== (isEmbedding ? 'error' : 'manual') ||
        typeof init.body !== 'string' ||
        (stage === 'document' ? phase !== 'DOCUMENT_EMBEDDING' || documentCount !== expectedDocumentCount
          : phase !== 'QUERY_AND_RERANK' || documentCount !== 22) ||
        (stage === 'rerank' && (!queryReady || rerankTexts.length !== 20))) {
      throw new StageAError('STAGE_A_OUTBOUND_REJECTED');
    }
    let body: unknown;
    try {
      body = JSON.parse(init.body);
    } catch {
      throw new StageAError('STAGE_A_OUTBOUND_REJECTED');
    }
    const model = isEmbedding ? corpus.expected.embeddingModel : corpus.expected.rerankerModel;
    const expected = isEmbedding ? fixtureEmbeddingBody(stage, texts) : {
      model,
      input: { query: corpus.query.text, documents: rerankTexts },
      parameters: { top_n: 20, return_documents: false, instruct: rankInstruction },
    };
    if (!isDeepStrictEqual(body, expected)) throw new StageAError('STAGE_A_OUTBOUND_REJECTED');
    // Consume the physical send before any I/O, including failed and malformed responses.
    forwarded.push(stage);
    return { model, texts, isEmbedding, stage };
  };
}

function fixtureEmbeddingBody(role: 'document' | 'query', texts: readonly string[]) {
  return {
    model: corpus.expected.embeddingModel,
    input: { texts },
    parameters: { dimension: corpus.expected.dimension, output_type: 'dense', text_type: role },
  };
}

function guardFixture() {
  const baseUrl = 'https://synthetic.cn-beijing.maas.aliyuncs.com';
  return {
    config: loadEmbeddingRuntimeConfig({
      DASHSCOPE_API_KEY: 'synthetic-offline-only',
      DASHSCOPE_EMBEDDING_BASE_URL: baseUrl,
      EMBEDDING_MODEL_ID: corpus.expected.embeddingModel,
      EMBEDDING_MODEL_VERSION_OR_REVISION: 'synthetic-offline-only',
      EMBEDDING_DENSE_DIMENSION: String(corpus.expected.dimension),
      EMBEDDING_OUTPUT_TYPE_DENSE_PARAM: 'dense',
      EMBEDDING_MAX_ATTEMPTS: '1',
      EMBEDDING_MAX_BATCH_SIZE: '16',
    }),
    reranker: { baseUrl: baseUrl + '/api/v1' },
  };
}

it('refuses an otherwise valid Beijing host with unapproved fingerprints', () => {
  const { config, reranker } = guardFixture();
  expect(() => guardWorkspace(config, reranker)).toThrow('STAGE_A_WORKSPACE_REJECTED');
});

for (const disposition of ['transport failure', 'malformed response']) {
  it('consumes the document send on ' + disposition, async () => {
    const { config, reranker } = guardFixture();
    const guard = makeOutboundGuard(config, reranker, () => ({
      phase: 'DOCUMENT_EMBEDDING', documentCount: 0, queryReady: false, rerankTexts: [],
    }));
    const init = { method: 'POST', redirect: 'error' as const,
      body: JSON.stringify(fixtureEmbeddingBody('document', admitted.content.passages.slice(0, 16))) };
    let forwarded = 0;
    const send = async () => {
      guard(config.endpointUrl, init);
      forwarded++;
      if (disposition === 'transport failure') throw new Error('Synthetic transport failure');
      return new Response('{').json();
    };
    await expect(send()).rejects.toThrow();
    await expect(send()).rejects.toThrow('STAGE_A_OUTBOUND_REJECTED');
    expect(forwarded).toBe(1);
  });
}

it('rejects unexpected wire fields and unapproved URLs before a forward', () => {
  const { config, reranker } = guardFixture();
  const state = () => ({ phase: 'DOCUMENT_EMBEDDING', documentCount: 0, queryReady: false, rerankTexts: [] });
  const body = fixtureEmbeddingBody('document', admitted.content.passages.slice(0, 16));
  const guard = makeOutboundGuard(config, reranker, state);
  expect(() => guard(config.endpointUrl + '?unapproved=1', { method: 'POST', redirect: 'error', body: JSON.stringify(body) }))
    .toThrow('STAGE_A_OUTBOUND_REJECTED');
  expect(() => guard(config.endpointUrl, { method: 'POST', redirect: 'error',
    body: JSON.stringify({ ...body, extra: 'unknown' }) })).toThrow('STAGE_A_OUTBOUND_REJECTED');
});

it('admits only the approved 16 + 6 document batches, one query, and one ordered rerank', () => {
  const { config, reranker } = guardFixture();
  const rerankEndpoint = reranker.baseUrl + '/services/rerank/text-rerank/text-rerank';
  const documents = admitted.content.passages;
  const state: WitnessState = { phase: 'DOCUMENT_EMBEDDING', documentCount: 0, queryReady: false, rerankTexts: [] };
  const forwarded: OutboundStage[] = [];
  const guard = makeOutboundGuard(config, reranker, () => state, forwarded);
  const embed = (role: 'document' | 'query', texts: readonly string[]) =>
    guard(config.endpointUrl, { method: 'POST', redirect: 'error', body: JSON.stringify(fixtureEmbeddingBody(role, texts)) });
  expect(() => embed('document', documents.slice(16))).toThrow('STAGE_A_OUTBOUND_REJECTED');
  embed('document', documents.slice(0, 16));
  state.documentCount = 16;
  expect(() => embed('document', [...documents.slice(16), documents[0]!])).toThrow('STAGE_A_OUTBOUND_REJECTED');
  embed('document', documents.slice(16));
  state.documentCount = 22;
  state.phase = 'QUERY_AND_RERANK';
  embed('query', [corpus.query.text]);
  expect(() => embed('query', [corpus.query.text])).toThrow('STAGE_A_OUTBOUND_REJECTED');
  state.queryReady = true;
  state.rerankTexts = documents.slice(0, 20);
  const rerank = (ordered: readonly string[], redirect: RequestRedirect = 'manual') =>
    guard(rerankEndpoint, { method: 'POST', redirect, body: JSON.stringify({
      model: corpus.expected.rerankerModel,
      input: { query: corpus.query.text, documents: ordered },
      parameters: { top_n: 20, return_documents: false, instruct: rankInstruction },
    }) });
  expect(() => rerank([...state.rerankTexts].reverse())).toThrow('STAGE_A_OUTBOUND_REJECTED');
  expect(() => rerank(state.rerankTexts, 'follow')).toThrow('STAGE_A_OUTBOUND_REJECTED');
  rerank(state.rerankTexts);
  expect(() => rerank(state.rerankTexts)).toThrow('STAGE_A_OUTBOUND_REJECTED');
  expect(forwarded).toEqual(approvedSequence);
});

it('rejects malformed or cross-database URLs without disclosing their values', () => {
  const sentinel = 'synthetic-secret-must-not-appear';
  const db = '127.0.0.1:59999/xsy_stage_a_offline';
  const admin = 'postgresql://postgres:' + sentinel + '@' + db;
  const migrator = 'postgresql://xiaoshuyin_migrator:' + sentinel + '@' + db;
  const app = 'postgresql://xiaoshuyin_app:' + sentinel + '@' + db;
  verifyDatabaseUrls([admin, migrator, app]);
  for (const invalid of ['invalid url ' + sentinel, app + '?sslmode=require', app + 'other']) {
    try {
      verifyDatabaseUrls([admin, migrator, invalid]);
      expect.fail('Accepted invalid test database');
    } catch (error) {
      const safe = stageAFailure(error);
      expect(safe.evidence.code).toBe('STAGE_A_DATABASE_REJECTED');
      expect(inspect(safe)).not.toContain(sentinel);
    }
  }
});

function verifyDatabaseUrls(urls: readonly string[]) {
  try {
    const parsed = urls.map(url => new URL(url));
    const roles = ['postgres', 'xiaoshuyin_migrator', 'xiaoshuyin_app'];
    if (parsed.length !== roles.length || parsed.some((url, index) =>
      url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1' || !url.port ||
      url.pathname !== parsed[0]!.pathname || url.port !== parsed[0]!.port ||
      !/^\/xsy_stage_a_[a-z0-9]+$/.test(url.pathname) ||
      url.username !== roles[index] || !url.password || url.search || url.hash)) {
      throw new StageAError('STAGE_A_DATABASE_REJECTED');
    }
  } catch {
    throw new StageAError('STAGE_A_DATABASE_REJECTED');
  }
}

const git = (...args: string[]) =>
  execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

async function runStageA() {
  verifyManifest();
  const permissionRef = required('DENSE_RETRIEVAL_STAGE_A_APPROVAL_REF');
  if (permissionRef !== approvalRef || required('DENSE_RETRIEVAL_APPROVED_CORPUS_SHA256') !== corpusHash) {
    throw new StageAError('STAGE_A_SETUP_REJECTED');
  }
  const subject = git('rev-parse', 'HEAD');
  const subjectParent = git('rev-parse', 'HEAD^');
  if (subject !== required('DENSE_RETRIEVAL_STAGE_A_SUBJECT') || git('status', '--porcelain') ||
      subjectParent !== 'cc8e699db74776a2a9f8125879f45aaeacef390b') {
    throw new StageAError('STAGE_A_SETUP_REJECTED');
  }
  const subjectPaths = git('diff', '--name-only', subjectParent, subject).split('\n');
  if (!isDeepStrictEqual(subjectPaths, ['tests/ai/dense-retrieval-live.test.ts', 'tests/fixtures/dense-retrieval-corpus.json'])) {
    throw new StageAError('STAGE_A_SETUP_REJECTED');
  }
  const evidencePath = required('DENSE_RETRIEVAL_STAGE_A_EVIDENCE_PATH');
  const attemptId = randomUUID();
  const startedAt = new Date().toISOString();
  const documentEnv = Object.freeze({ ...process.env, EMBEDDING_TEXT_TYPE: 'document' });
  const queryEnv = Object.freeze({ ...documentEnv, EMBEDDING_TEXT_TYPE: 'query' });
  const config = loadEmbeddingRuntimeConfig(documentEnv);
  const reranker = Object.freeze({ baseUrl: required('DASHSCOPE_RERANK_BASE_URL') });
  const { embeddingFingerprint: fingerprint, rerankerFingerprint } = guardWorkspace(config, reranker);
  guardWorkspace(loadEmbeddingRuntimeConfig(queryEnv), reranker);
  createReranker(reranker);
  const databaseUrls = ['TEST_ADMIN_DATABASE_URL', 'MIGRATION_DATABASE_URL', 'DATABASE_URL'].map(required);
  verifyDatabaseUrls(databaseUrls);
  const [adminUrl, migratorUrl, runtimeUrl] = databaseUrls as [string, string, string];

  const admin = new Pool({ connectionString: adminUrl });
  const reader = new Pool({ connectionString: runtimeUrl, max: 1 });
  const migrator = new Client({ connectionString: migratorUrl });
  let app: Awaited<ReturnType<typeof buildApp>> | undefined;
  let fixture: ReturnType<typeof createSafetyFixture> | undefined;
  const requests: ProviderRequest[] = [];
  const forwarded: OutboundStage[] = [];
  const documentVectors = new Map<string, number[]>();
  let queryVector: number[] | undefined;
  let rerankPositions: RerankPosition[] | undefined;
  let expectedDense: (Distance & { text: string })[] = [];
  const evidence: Record<string, unknown> = {
    schemaVersion: 1, subject, subjectParent, subjectPaths, base: admittedBase, attemptId, startedAt,
    corpusSha256: corpusHash, querySha256: queryHash,
    frozenArtifacts: Object.fromEntries(['spec', 'plan', 'tasks', 'checklist'].map(name => [name,
      git('rev-parse', subject + ':specs/024-dense-only-retrieval-foundation/' + name + '.md')])),
    oracleSourceSha256: sha(readFileSync(new URL(import.meta.url))),
    authority: { approvalRef: permissionRef, scope: 'ORIGINAL_SYNTHETIC_STAGE_A_CORPUS_ONLY',
      authorizedSequence: approvedSequence, documentBatchSizes: [16, 6] },
    configured: { embedding: config.modelId, configuredEmbeddingRevision: config.modelVersionOrRevision,
      observedEmbeddingRevision: 'UNKNOWN', dimension: config.denseDimension, embeddingFingerprint: fingerprint,
      reranker: corpus.expected.rerankerModel, observedRerankerRevision: 'UNKNOWN',
      rerankerFingerprint },
    requests, forwarded,
  };
  let phase = 'DB_SETUP';
  const states = {
    REAL_DB: 'NOT_VERIFIED', REAL_EMBEDDING: 'NOT_VERIFIED',
    REAL_RERANKER: 'NOT_VERIFIED', INTEGRATED_C: 'NOT_VERIFIED',
  };
  const guard = makeOutboundGuard(config, reranker, () => ({
    phase, documentCount: documentVectors.size, queryReady: !!queryVector,
    rerankTexts: expectedDense.map(row => row.text),
  }), forwarded);
  const originalFetch = globalThis.fetch.bind(globalThis);
  const fetchWitness = async (url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const begin = performance.now();
    const destination = String(url);
    const { model, texts, isEmbedding, stage } = guard(destination, init);
    // Forward this exact request to the real transport. Evidence stores neither wire payload nor vectors.
    const response = await originalFetch(url, init);
    const observed = await response.clone().json();
    requests.push({
      stage, requestId: safeRequestId(observed.request_id),
      modelEcho: observed.model === model ? model : 'UNKNOWN',
      elapsedMs: Math.round(performance.now() - begin),
      totalTokens: Number.isSafeInteger(observed.usage?.total_tokens) ? observed.usage.total_tokens : 'UNKNOWN',
      cost: 'UNKNOWN',
    });
    if (!response.ok) return response;
    if (isEmbedding) {
      for (const item of observed.output.embeddings) {
        const vector = (item.embedding as number[]).map(Math.fround);
        if (stage === 'query') queryVector = vector;
        else documentVectors.set(texts[item.text_index]!, vector);
      }
    } else {
      rerankPositions = observed.output.results.map((row: { index: number; relevance_score: number }) =>
        ({ index: row.index, score: row.relevance_score }));
    }
    return response;
  };

  try {
    await migrator.connect();
    app = await buildApp({ env: { ...process.env, DATABASE_URL: runtimeUrl, LOG_LEVEL: 'silent' } });
    await app.ready();
    fixture = createSafetyFixture({ app, admin, prefix: 'S24LIVE_' + attemptId });
    const familyActor = await fixture.login('owner');
    const reviewer = await fixture.login('reviewer');
    const familyId = await fixture.createFamily(familyActor, 'stage-a');
    const { id: caseId } = await fixture.createCase(familyActor);
    const targetPersonId = familyActor.personId;
    const { rows: [database] } = await reader.query(
      "SELECT current_setting('server_version_num') AS version, current_user AS role, pg_backend_pid() AS backend, " +
      "(SELECT extversion FROM pg_extension WHERE extname='vector') AS pgvector",
    );
    expect(database).toMatchObject({ version: expect.stringMatching(/^18/), role: 'xiaoshuyin_app', pgvector: '0.8.7' });
    evidence.database = database;
    await migrator.query(
      `SELECT app.publish_compliance_feature_policy('PROFESSIONAL_KNOWLEDGE_CONSUMPTION','v1',
       NULL,1,'NOT_APPLICABLE','BASELINE','BASELINE','BASELINE','BASELINE','TEST ONLY',
       'evidence://slice24/stage-a',clock_timestamp() - interval '1 millisecond','migration:slice24-test')`,
    );
    await admin.query(
      'INSERT INTO digital_use_assessment_context(case_id,family_id,target_person_id,created_by_person_id) VALUES ($1,$2,$3,$3)',
      [caseId, familyId, targetPersonId],
    );
    await admin.query(
      `INSERT INTO scene_node_states(family_id,case_id,scene_package_version,node_code,source_node_code,status)
       VALUES ($1,$2,$3,'A1001','A1001','AVAILABLE')`,
      [familyId, caseId, scenePackageVersion],
    );
    const { rows: [{ id: assignmentId }] } = await admin.query<{ id: string }>(
      `INSERT INTO staff_assignments (account_id,person_id,capability,scope_type,granted_by_account_id,valid_from)
       VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1,clock_timestamp()-interval '1 minute') RETURNING id`,
      [reviewer.accountId, reviewer.personId],
    );
    const actor = { accountId: reviewer.accountId, assignmentId };
    const positive = await publishFixture(admin, fixture.pool, reviewer, assignmentId, admitted);
    const excluded = await publishFixture(admin, fixture.pool, reviewer, assignmentId, denied);
    const approvalResult = { status: 'RESOLVED' as const, proof: positive.proof };
    const resolveSceneBinding = () => ({
      status: 'RESOLVED' as const, sceneCode: 'DIGITAL_USE' as const, scenePackageVersion, refs: [positive.ref],
    });
    let releaseAuthorityReads = 0;
    const dependencies = {
      resolveSceneBinding,
      approvalProvider: {
        async resolve() { if (rerankPositions) releaseAuthorityReads++; return approvalResult; },
        async revalidate() { return approvalResult; },
      },
      qualificationProvider: { async resolve() { return positive.qualification; } },
    };
    const sourceRightsRef = 'sha256:' + corpusHash;
    const expiresAt = new Date(Date.now() + 240_000);
    const scope = {
      pool: fixture.pool, actor: { accountId: familyActor.accountId, personId: targetPersonId },
      familyId, caseId, targetPersonId,
    };
    const admissionDependencies = {
      ...dependencies,
      async resolveEligibilityFacts() {
        return { stage: 'ASSESSMENT' as const, ageBand: 'ADULT' as const, locale: 'zh-CN',
          applicabilityFacts: [], exclusionFacts: [], riskLevel: 'LOW' as const };
      },
    };

    phase = 'DOCUMENT_EMBEDDING';
    vi.stubGlobal('fetch', fetchWitness);
    const projectionIds = await generateDenseKnowledgeProjection({
      pool: fixture.pool, actor, versionId: positive.versionId,
      dependencies: {
        ...dependencies, embedding: { env: documentEnv },
        async readProcessingPermission(_tx, request) {
          if (request.versionId !== admitted.knowledgeVersionId || request.contentHash !== admitted.contentHash ||
              request.sourceSetHash !== admitted.sourceSetHash || request.configFingerprint !== fingerprint ||
              JSON.stringify(request.chunks) !== JSON.stringify(admitted.chunks.map(({ pointer, chunkHash }) =>
                ({ pointer, chunkHash })))) return { status: 'DENIED' };
          return { status: 'ALLOWED', request, expiresAt, externalPermissionRef: permissionRef, sourceRightsRef };
        },
      },
    });
    phase = 'DB_READBACK';
    const rows = await withProfessionalKnowledgeAdminTransaction(reader, actor, async tx =>
      (await tx.query<ProjectionRow>(
        `SELECT id,chunk_pointer,chunk_pointer_hash,chunk_hash,embedding::text,generation_request_ref,provider_model_echo,
                content_hash,source_set_hash,config_fingerprint FROM knowledge_embeddings WHERE knowledge_version_id=$1`,
        [positive.versionId],
      )).rows,
    );
    expect(rows.map(row => row.id).sort()).toEqual([...projectionIds].sort());
    expect(rows).toHaveLength(corpus.expected.admittedChunkCount);
    const byChunk = new Map(admitted.chunks.map(({ pointer, pointerHash, chunkHash }, index) =>
      [pointer, { pointerHash, chunkHash, text: admitted.content.passages![index]! }]));
    const documentLogicalRequestIds = new Map<number, string>();
    const actual = rows.map(row => {
      const chunk = byChunk.get(row.chunk_pointer)!;
      const batch = admitted.content.passages.indexOf(chunk.text) < 16 ? 0 : 1;
      expect(row.generation_request_ref).toMatch(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
      const priorLogicalId = documentLogicalRequestIds.get(batch);
      if (priorLogicalId !== undefined) expect(row.generation_request_ref).toBe(priorLogicalId);
      documentLogicalRequestIds.set(batch, row.generation_request_ref);
      expect(row).toMatchObject({ chunk_pointer_hash: chunk.pointerHash, chunk_hash: chunk.chunkHash,
        content_hash: admitted.contentHash, source_set_hash: admitted.sourceSetHash, config_fingerprint: fingerprint });
      const vector = (JSON.parse(row.embedding) as number[]).map(Math.fround);
      expect(vector).toHaveLength(config.denseDimension);
      verifyVectorReadback(vector, documentVectors.get(chunk.text));
      return { row, text: chunk.text, vector };
    });
    expect(new Set(documentLogicalRequestIds.values()).size).toBe(2);
    evidence.documentLineage = [0, 1].map(batch => ({
      batch, logicalRequestId: documentLogicalRequestIds.get(batch), providerRequestId: requests[batch]?.requestId,
    }));
    const seed = actual.find(item => item.row.chunk_pointer === '/passages/0')!;
    const [excludedId] = await withProfessionalKnowledgeAdminTransaction(fixture.pool, actor, tx =>
      persistDenseProjection(tx, {
        versionId: excluded.versionId, contentHash: denied.contentHash, sourceSetHash: denied.sourceSetHash,
        configFingerprint: fingerprint, modelId: config.modelId, modelRevision: config.modelVersionOrRevision,
        dimension: config.denseDimension,
      }, [{ ...denied.chunks[0]!, vector: seed.vector, requestId: seed.row.generation_request_ref,
        modelEcho: seed.row.provider_model_echo as 'PROVIDER_MODEL_ECHO_NOT_AVAILABLE' | 'PROVIDER_MODEL_ECHO_VERIFIED' }]),
    );
    evidence.projections = rows.map(({ embedding, ...row }) =>
      ({ ...row, vectorSha256: sha(JSON.stringify((JSON.parse(embedding) as number[]).map(Math.fround))) }));
    const admittedVersions = await withDenseRetrievalAdmission({ ...scope, dependencies: admissionDependencies },
      async (_tx, decision) => decision.versions.map(version => version.id));
    expect(admittedVersions).toEqual(corpus.expected.admittedVersionIds);
    evidence.admittedVersions = admittedVersions;
    evidence.deniedProjectionId = excludedId;
    states.REAL_DB = 'PASS';

    phase = 'QUERY_AND_RERANK';
    const result = await retrieveDenseContext({
      ...scope, query: corpus.query.text,
      dependencies: {
        ...admissionDependencies, embedding: { env: queryEnv }, reranker,
        async readQueryPermission(_tx, request) {
          if (request.queryHash !== corpus.query.sha256 || request.configFingerprint !== fingerprint) return { status: 'DENIED' };
          return { status: 'ALLOWED', request, permissionRef, expiresAt };
        },
        async readRerankPermission(tx, request) {
          if (!queryVector || request.queryHash !== corpus.query.sha256) return { status: 'DENIED' };
          states.REAL_EMBEDDING = 'PASS';
          const query = queryVector;
          expect(query).toHaveLength(config.denseDimension);
          const oracle = actual.map(({ row, text, vector }) => ({ id: row.id, text, distance: l2(vector, query) }))
            .sort((a, b) => a.distance - b.distance || a.id.localeCompare(b.id));
          const deniedDistance = l2(seed.vector, query);
          verifyDeniedWouldEnterTopK(deniedDistance, oracle, corpus.expected.denseLimit);
          expectedDense = oracle.slice(0, corpus.expected.denseLimit);
          expect(request.candidates.map(({ id }) => id)).toEqual(expectedDense.map(({ id }) => id));
          expect(request.candidates.every(({ versionId }) => versionId === positive.versionId)).toBe(true);
          const pg = await tx.query<Distance>(
            'SELECT id, embedding <-> $2::vector AS distance FROM knowledge_embeddings WHERE id=ANY($1::uuid[]) ORDER BY distance,id',
            [rows.map(row => row.id), JSON.stringify(query)],
          );
          expect(pg.rows.map(({ id }) => id)).toEqual(oracle.map(({ id }) => id));
          for (const [index, { distance }] of pg.rows.entries()) {
            const wanted = oracle[index]!.distance;
            expect(Math.abs(distance - wanted)).toBeLessThanOrEqual(1e-6 + 1e-6 * Math.abs(wanted));
          }
          evidence.oracle = {
            queryVectorSha256: sha(JSON.stringify(query)), deniedDistance,
            dense: expectedDense.map(({ id, distance }, i) => ({ id, distance, pgDistance: pg.rows[i]!.distance })),
          };
          return { status: 'ALLOWED', request, permissionRef, sourceRightsRef, expiresAt };
        },
      },
    });
    if (result.status !== 'OK' || !rerankPositions) throw new Error('No integrated Candidate C output');
    const positions = rerankPositions as RerankPosition[];
    expect(positions.map(row => row.index).sort((a, b) => a - b)).toEqual(expectedDense.map((_row, i) => i));
    const ordered = [...positions].sort((a, b) => b.score - a.score || a.index - b.index);
    expect(ordered.every(row => Number.isFinite(row.score))).toBe(true);
    expect(result.provenance.reranker.providerRequestId).toBe(requests.find(row => row.stage === 'rerank')?.requestId);
    states.REAL_RERANKER = 'PASS';
    expect(releaseAuthorityReads).toBeGreaterThan(0);
    expect(result.candidates.map(row => row.id)).toEqual(
      ordered.slice(0, corpus.expected.contextLimit).map(row => expectedDense[row.index]!.id),
    );
    for (const [index, candidate] of result.candidates.entries()) {
      const expected = ordered[index]!;
      const distance = expectedDense[expected.index]!.distance;
      expect(candidate.rerankRank).toBe(index + 1);
      expect(candidate.rerankScore).toBe(expected.score);
      expect(Math.abs(candidate.denseDistance - distance)).toBeLessThanOrEqual(1e-6 + 1e-6 * Math.abs(distance));
    }
    evidence.rerankOrdered = ordered.map(({ index, score }, rank) => ({ id: expectedDense[index]!.id, score, rank: rank + 1 }));
    evidence.release = { authorityReadsAfterProvider: releaseAuthorityReads, ...result };
    expect(forwarded).toEqual(approvedSequence);
    expect(requests.map(request => request.stage)).toEqual(approvedSequence);
    expect(result.provenance.embedding).toMatchObject({ role: 'query', configFingerprint: fingerprint });
    expect(result.provenance.embedding.requestId).toMatch(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    expect([...documentLogicalRequestIds.values()]).not.toContain(result.provenance.embedding.requestId);
    evidence.queryLineage = {
      logicalRequestId: result.provenance.embedding.requestId,
      providerRequestId: requests[2]?.requestId,
    };
    expect(result.provenance.reranker.configFingerprint).toBe(rerankerFingerprint);
    states.INTEGRATED_C = 'PASS';
  } catch (error) {
    evidence.failedPhase = phase;
    const failure = stageAFailure(error);
    evidence.failure = failure.evidence;
    states.INTEGRATED_C = 'FAIL';
    throw error;
  } finally {
    const cleanup = await Promise.allSettled([
      () => vi.unstubAllGlobals(), () => admin.end(), () => reader.end(), () => migrator.end(),
      () => fixture?.close(), () => app?.close(),
    ].map(async close => close()));
    const cleaned = cleanup.every(result => result.status === 'fulfilled');
    evidence.cleanup = cleaned ? 'PASS' : 'FAIL';
    if (!cleaned) states.INTEGRATED_C = 'FAIL';
    try {
      writeFileSync(evidencePath, JSON.stringify({ ...evidence, states, finishedAt: new Date().toISOString() }, null, 2) + '\n',
        { flag: 'wx', mode: 0o600 });
    } catch {
      throw new StageAError('STAGE_A_EVIDENCE_WRITE_FAILED');
    }
    if (!cleaned) throw new StageAError('STAGE_A_CLEANUP_FAILED');
  }
}

it.skipIf(process.env['DENSE_RETRIEVAL_LIVE_VERIFY'] !== '1')('verifies real Candidate C in one Stage A execution', async () => {
  try {
    await runStageA();
  } catch (error) {
    throw stageAFailure(error).reportedError;
  }
}, 240_000);
