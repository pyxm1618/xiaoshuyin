import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdtempSync, openSync, readFileSync,
  realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, resolve, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { Client, Pool, type PoolClient } from 'pg';
import { expect, it } from 'vitest';
import { buildApp } from '../../apps/server/api/src/app.js';
import { withProfessionalKnowledgeAdminTransaction } from '../../apps/server/api/src/db/tx.js';
import { withDenseRetrievalAdmission } from '../../apps/server/api/src/ai/dense-retrieval/admission.js';
import { createSafetyFixture } from '../setup/safety.js';
import { releaseKnowledgeVersion } from '../../apps/server/api/src/services/professional-knowledge.js';
import {
  getProfessionalKnowledgeVersion, hashProfessionalKnowledgeApprovalBinding,
  hashProfessionalKnowledgeContent, hashProfessionalKnowledgeSourceSet, type ProfessionalApprovalProof,
} from '@xiaoshuyin/domain';
import {
  retrieveDenseSparseHybrid, type HybridInput, type PermissionRequest, type PermissionReceipt,
} from '../../apps/server/api/src/ai/dense-sparse-hybrid-retrieval/retrieval.js';
import { createEmbeddingProvider, loadEmbeddingRuntimeConfig, type EmbeddingResult } from '../../apps/server/api/src/ai/embedding/index.js';
import { createReranker, type RerankResult } from '../../apps/server/api/src/ai/reranker/index.js';
import manifest from '../fixtures/dense-sparse-hybrid-stage-a.json' with { type: 'json' };

const root = resolve(import.meta.dirname, '../..');
const manifestPath = 'tests/fixtures/dense-sparse-hybrid-stage-a.json';
const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const hash = (value: unknown) => sha(JSON.stringify(value));
const stages = ['document', 'query', 'rerank'] as const;
type Stage = typeof stages[number];
const embeddingPath = '/api/v1/services/embeddings/text-embedding/text-embedding';
const rerankPath = '/services/rerank/text-rerank/text-rerank';
const image = 'pgvector/pgvector:0.8.7-pg18-trixie@sha256:5895949dfcdf308eb0cd31c950c93c14895c77f33fbedfecf1fa511ab1d4bcd2';
const model = 'qwen3.7-text-embedding';
const rerankModel = 'qwen3-rerank';
const rerankerProvider: RerankResult['provider'] = 'ALIBABA_DASHSCOPE';
const revision = 'S26-STAGE-A-UNPINNED-OBSERVATION';
const dimension = 1024;
const sparseDimension = 1_000_000_000;
const tokenCap = 4096;
const approvedExpenseScope = 'OWNER_APPROVED_CONSTRAINED_ONE_TIME_ATTEMPT';
const timeout = 10_000;
const budget = 21_000;
const scheduling = 1_000;
const policy = (role: Stage) => [2, budget, timeout, role === 'rerank' ? 1000 : 250, true, false] as const;
const purpose = 'NONPERSONAL_SYNTHETIC_CANDIDATE_A';
const nonSource = '00000000-0000-0000-0000-000000000000';
const safeIdentifier = /^[a-zA-Z0-9._:-]{1,128}$/;
const at = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

class StageError extends Error {
  constructor(readonly code: string) { super(code); }
}

function requireStage(condition: unknown, code: string): asserts condition {
  if (!condition) throw new StageError(code);
}

function verifyManifest() {
  requireStage(manifest.schemaVersion === 1 && manifest.scenePackageVersion === 's26-stage-a-v1' &&
    manifest.instruction === 'Rank candidates by relevance to the query.' &&
    sha(manifest.query.text) === manifest.query.textSha256 && manifest.query.text.length <= 256 &&
    /\p{Script=Han}/u.test(manifest.query.text) && manifest.versions.length === 7 &&
    isDeepStrictEqual(manifest.expected, {
      documentCount: 6, windows: 3, rerankLimit: 4, releaseLimit: 2, rejectionControl: 'S07',
      rerankRule: 'dense-cosine+sparse-inner-product;top-3-per-branch;min-max-equal-weight;ASCII-full-id-ties;top-4',
    }), 'MANIFEST_SHAPE');
  requireStage(new Set(manifest.versions.map(row => row.text)).size === 7 &&
    manifest.versions.every((row, index) => row.id === 'S0' + (index + 1) && row.admit === (index < 6) &&
      row.text.length <= 256 && /\p{Script=Han}/u.test(row.text) && sha(row.text) === row.textSha256 &&
      row.sourceRef === 'synthetic:s26-stage-a:' + row.id && row.sourceVersion === '1' &&
      row.sourceHash === row.textSha256 && row.locator === '/body'), 'MANIFEST_FIXTURE');
}

function wire(stage: Stage, texts: readonly string[], query = manifest.query.text) {
  return stage === 'rerank'
    ? JSON.stringify({ model: rerankModel, input: { query, documents: texts },
      parameters: { top_n: texts.length, return_documents: false, instruct: manifest.instruction } })
    : JSON.stringify({ model, input: { texts },
      parameters: { dimension, output_type: 'dense&sparse', text_type: stage } });
}

type Fetch = typeof globalThis.fetch;
type FetchInput = Parameters<Fetch>[0];
type ClockSample = { issued: number; databaseMs: number };
type WireApproval = { body: string; endpoint: string };
type PhysicalWitness = { stage: Stage; attempt: number; elapsedMs: number; disposition: 'FORWARDED' | 'REJECTED' };

function matchesNativeHeaders(input: HeadersInit | undefined, authorization: string): boolean {
  try {
    const headers = new Headers(input);
    const names = [...headers.keys()];
    return names.length === 2 && headers.get('authorization') === authorization &&
      headers.get('content-type') === 'application/json';
  } catch {
    return false;
  }
}

function makeGuard(downstream: Fetch, cutoff: number, expectedAuthorization: string,
  now: () => number = () => performance.now(), monotonicCutoff = Infinity) {
  const logical: Stage[] = [];
  const physical: PhysicalWitness[] = [];
  const statuses: { stage: Stage; attempt: number; status: number | 'FETCH_ERROR' }[] = [];
  let active: { stage: Stage; approval: WireApproval; firstBy: number; hardStop: number; attempts: number;
    retryAfter?: number } | undefined;
  let terminal = false;
  function begin(stage: Stage, approval: WireApproval | undefined, sample: ClockSample | undefined, permitted: boolean) {
    const started = now();
    const remaining = sample ? Math.min(cutoff - sample.databaseMs - (started - sample.issued),
      monotonicCutoff - started) : -1;
    requireStage(!terminal && !active && permitted && approval && sample && stage === stages[logical.length] &&
      started >= sample.issued && started - sample.issued <= scheduling && remaining >= budget + scheduling, 'LOGICAL_NOT_AUTHORIZED');
    logical.push(stage);
    active = { stage, approval, firstBy: sample.issued + scheduling,
      hardStop: Math.min(sample.issued + budget + scheduling, started + remaining), attempts: 0 };
  }
  const fetch: Fetch = (input, init) => {
    const current = active;
    const timestamp = now();
    const stage = current?.stage ?? stages[logical.length] ?? 'rerank';
    const elapsedMs = current ? Math.ceil(timestamp - current.firstBy + scheduling) : 0;
    const attempt = (current?.attempts ?? 0) + 1;
    if (!current || terminal || typeof input !== 'string' || input !== current.approval.endpoint ||
      init?.method !== 'POST' || init.redirect !== (stage === 'rerank' ? 'manual' : 'error') ||
      !init.signal || init.signal.aborted || typeof init.body !== 'string' ||
      !matchesNativeHeaders(init.headers, expectedAuthorization) ||
      !Buffer.from(init.body, 'utf8').equals(Buffer.from(current.approval.body, 'utf8')) ||
      attempt > 2 || (attempt === 1 && timestamp > current.firstBy) ||
      (attempt === 2 && (current.retryAfter === undefined || timestamp < current.retryAfter)) ||
      timestamp + timeout > current.hardStop) {
      terminal = true;
      physical.push({ stage, attempt, elapsedMs, disposition: 'REJECTED' });
      throw new StageError('PHYSICAL_NOT_AUTHORIZED');
    }
    current.attempts = attempt;
    physical.push({ stage, attempt, elapsedMs, disposition: 'FORWARDED' });
    // Call the captured fetch synchronously with the adapter's exact input, init and signal.
    let pending: ReturnType<Fetch>;
    try {
      pending = downstream(input, init);
    } catch {
      terminal = true;
      statuses.push({ stage, attempt, status: 'FETCH_ERROR' });
      throw new StageError('DOWNSTREAM_FETCH_ERROR');
    }
    return pending.then(response => {
      statuses.push({ stage, attempt, status: response.status });
      if (response.status >= 300 && response.status < 400) terminal = true;
      const eligibleStatus = stage === 'rerank' ? response.status === 429 || response.status === 503
        : response.status === 429 || (response.status >= 500 && response.status <= 599);
      if (eligibleStatus) current.retryAfter = Math.floor(now()) + policy(stage)[3];
      return response;
    }, () => {
      statuses.push({ stage, attempt, status: 'FETCH_ERROR' });
      // The 020 fetch error is indistinguishable from a forbidden redirect in redirect:error mode.
      if (stage !== 'rerank') terminal = true;
      else current.retryAfter = Math.floor(now()) + policy(stage)[3];
      throw new StageError('DOWNSTREAM_FETCH_ERROR');
    });
  };
  return { begin, fetch, logical, physical, statuses, end() { active = undefined; } };
}

function roleEnvironment(base: string, tokenBudget: number, key: string): Readonly<NodeJS.ProcessEnv> {
  return Object.freeze({
    DASHSCOPE_API_KEY: key, DASHSCOPE_EMBEDDING_BASE_URL: base, EMBEDDING_MODEL_ID: model,
    EMBEDDING_MODEL_VERSION_OR_REVISION: revision, EMBEDDING_DENSE_DIMENSION: String(dimension),
    EMBEDDING_OUTPUT_TYPE_DENSE_SPARSE_PARAM: 'dense&sparse', EMBEDDING_TEXT_TYPE: 'document',
    EMBEDDING_REQUEST_TIMEOUT_MS: String(timeout), EMBEDDING_MAX_ATTEMPTS: '2',
    EMBEDDING_TOTAL_BUDGET_MS: String(budget), EMBEDDING_RETRY_BASE_DELAY_MS: '250',
    EMBEDDING_MAX_BATCH_SIZE: '6', EMBEDDING_MAX_INPUT_CHARS: '256', EMBEDDING_MAX_SPARSE_ELEMENTS: '20000',
    EMBEDDING_MAX_TOKENS_PER_CALL: String(tokenCap), EMBEDDING_MAX_TOKENS_PER_PROCESS: String(tokenBudget),
    EMBEDDING_VERIFICATION_ENABLED: 'false',
  });
}

const offlineBase = 'https://fixture.cn-beijing.maas.aliyuncs.com';
const originalKeyName = 'DASHSCOPE_API_KEY';
const offlineKey = 'synthetic-local-canary';
const offlineAuthorization = 'Bearer ' + offlineKey;

async function verifyDefaultTransports() {
  const before = globalThis.fetch;
  const beforeEnv = process.env;
  const withInstalledGuard = async (effect: (guard: ReturnType<typeof makeGuard>, calls: RequestInit[]) => Promise<void>,
    behavior?: 'embedding-redirect' | 'rerank-redirect' | 'retry') => {
    const calls: RequestInit[] = [];
    const guard = makeGuard(((url: FetchInput, init?: RequestInit) => {
      calls.push(init!);
      const rerank = String(url).endsWith(rerankPath);
      if (behavior === 'embedding-redirect' && !rerank) return Promise.reject(new TypeError('fixture redirect:error'));
      if (behavior === 'rerank-redirect' && rerank) {
        return Promise.resolve(new Response('', { status: 302, headers: { location: 'https://must-not-follow.invalid' } }));
      }
      if (behavior === 'retry' && (calls.length === 1 || calls.length === 4)) {
        return Promise.resolve(Response.json({ code: 'ServiceUnavailable' }, { status: 503 }));
      }
      return Promise.resolve(Response.json(rerank
        ? { request_id: 'canary-rerank', usage: { total_tokens: 4 }, output: { results: [{ index: 0, relevance_score: 0.5 }] } }
        : { request_id: 'canary-embedding',
          output: { embeddings: [{ text_index: 0, embedding: [1, ...Array<number>(1023).fill(0)],
            sparse_embedding: [{ index: 0, value: 1 }] }] } }));
    }) as Fetch, 60_000, offlineAuthorization);
    globalThis.fetch = guard.fetch;
    requireStage(globalThis.fetch === guard.fetch, 'FETCH_INSTALL');
    await effect(guard, calls);
  };
  const input = [manifest.versions[0]!.text];
  const sample = () => ({ issued: performance.now(), databaseMs: 0 });
  async function drive(guard: ReturnType<typeof makeGuard>, role: Stage) {
    const texts = role === 'query' ? [manifest.query.text] : input;
    guard.begin(role, {
      endpoint: offlineBase + (role === 'rerank' ? '/api/v1' + rerankPath : embeddingPath),
      body: wire(role, texts),
    }, sample(), true);
    try {
      if (role === 'rerank') {
        return await createReranker({ baseUrl: offlineBase + '/api/v1' }).rerank({
          query: manifest.query.text,
          candidates: [{ candidateId: 'canary-candidate', candidateText: texts[0]! }],
          options: { instruct: manifest.instruction },
        });
      }
      return await createEmbeddingProvider({ env: {
        ...roleEnvironment(offlineBase, tokenCap * 4, offlineKey), EMBEDDING_TEXT_TYPE: role,
      } }).embed({
        requestId: 'canary-' + role, configuredModelId: model, configuredModelVersionOrRevision: revision,
        outputType: 'dense+sparse', denseDimension: dimension, items: texts,
      });
    } finally {
      guard.end();
    }
  }
  try {
    process.env = { [originalKeyName]: offlineKey };
    await withInstalledGuard(async (guard, calls) => {
      for (const stage of ['document', 'query'] as const) {
        expect(await drive(guard, stage)).toMatchObject({ kind: 'OK' });
      }
      expect(await drive(guard, 'rerank')).toMatchObject({ providerRequestId: 'canary-rerank' });
      expect(guard.logical).toEqual(stages);
      expect(calls.map(init => init.redirect)).toEqual(['error', 'error', 'manual']);
      expect(calls.every(init => init.signal instanceof AbortSignal && !init.signal.aborted)).toBe(true);
      expect(guard.physical.map(row => row.disposition)).toEqual(['FORWARDED', 'FORWARDED', 'FORWARDED']);
    });
    await withInstalledGuard(async (guard, calls) => {
      expect(await drive(guard, 'document')).toMatchObject({ kind: 'FAILED' });
      expect(calls).toHaveLength(1);
      expect(guard.physical.map(row => row.disposition)).toEqual(['FORWARDED', 'REJECTED']);
      await expect(drive(guard, 'query')).rejects.toThrow('LOGICAL_NOT_AUTHORIZED');
    }, 'embedding-redirect');
    await withInstalledGuard(async (guard, calls) => {
      await drive(guard, 'document');
      await drive(guard, 'query');
      await expect(drive(guard, 'rerank')).rejects.toMatchObject({ retryable: false });
      expect(calls).toHaveLength(3);
      expect(guard.statuses.at(-1)).toMatchObject({ stage: 'rerank', status: 302 });
      await expect(drive(guard, 'rerank')).rejects.toThrow('LOGICAL_NOT_AUTHORIZED');
    }, 'rerank-redirect');
    await withInstalledGuard(async (guard, calls) => {
      expect(await drive(guard, 'document')).toMatchObject({ kind: 'OK' });
      expect(await drive(guard, 'query')).toMatchObject({ kind: 'OK' });
      expect(await drive(guard, 'rerank')).toMatchObject({ providerRequestId: 'canary-rerank' });
      expect(guard.physical.map(row => [row.stage, row.attempt, row.disposition])).toEqual([
        ['document', 1, 'FORWARDED'], ['document', 2, 'FORWARDED'], ['query', 1, 'FORWARDED'],
        ['rerank', 1, 'FORWARDED'], ['rerank', 2, 'FORWARDED'],
      ]);
      expect(calls[0]?.body).toBe(calls[1]?.body);
      expect(calls[3]?.body).toBe(calls[4]?.body);
    }, 'retry');
  } finally {
    globalThis.fetch = before;
    process.env = beforeEnv;
  }
}

it('validates the original synthetic manifest and exercises both public default transports against a local fetch stub', async () => {
  verifyManifest();
  await verifyDefaultTransports();
});

it('rejects unauthorized stages, wire bytes, endpoints, headers, redirect, expired windows and cancelled signals before forwarding', async () => {
  const endpoint = offlineBase + embeddingPath;
  const body = wire('document', [manifest.versions[0]!.text]);
  const headers = { Authorization: offlineAuthorization, 'Content-Type': 'application/json' };
  const original = { method: 'POST', redirect: 'error' as const, body,
    headers, signal: new AbortController().signal };
  const cancelled = new AbortController();
  cancelled.abort();
  const sent: [FetchInput, RequestInit | undefined][] = [];
  function setup() {
    let tick = 0;
    const guard = makeGuard(((input: FetchInput, request?: RequestInit) => {
      sent.push([input, request]);
      return Promise.resolve(new Response());
    }) as Fetch, 30_000, offlineAuthorization, () => tick);
    return { guard, advance(value: number) { tick = value; } };
  }
  for (const [url, init, delay] of [
    [endpoint + '?wrong=1', original, 0],
    [endpoint, { ...original, body: body + ' ' }, 0],
    [endpoint, { ...original, headers: {} }, 0],
    [endpoint, { ...original, headers: { 'Content-Type': 'application/json' } }, 0],
    [endpoint, { ...original, headers: { Authorization: offlineAuthorization } }, 0],
    [endpoint, { ...original, headers: { ...headers, Authorization: 'Bearer different-fixture' } }, 0],
    [endpoint, { ...original, headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' } }, 0],
    [endpoint, { ...original, headers: { ...headers, 'X-Unapproved': 'fixture' } }, 0],
    [endpoint, { ...original, headers: [
      ['authorization', offlineAuthorization], ['Authorization', offlineAuthorization],
      ['content-type', 'application/json'],
    ] }, 0],
    [endpoint, { ...original, headers: { ...headers, 'bad header': 'fixture' } }, 0],
    [endpoint, { ...original, redirect: 'follow' }, 0],
    [endpoint, { ...original, redirect: 'manual' }, 0],
    [endpoint, { ...original, signal: cancelled.signal }, 0],
    [endpoint, original, 1_001],
  ] satisfies [string, RequestInit, number][]) {
    const { guard, advance } = setup();
    guard.begin('document', { endpoint, body }, { issued: 0, databaseMs: 0 }, true);
    advance(delay);
    expect(() => guard.fetch(url, init)).toThrow('PHYSICAL_NOT_AUTHORIZED');
    expect(guard.logical).toEqual(['document']);
    expect(guard.physical).toMatchObject([{ disposition: 'REJECTED' }]);
  }
  const { guard, advance } = setup();
  expect(() => guard.begin('query', { endpoint, body }, { issued: 0, databaseMs: 0 }, true)).toThrow('LOGICAL_NOT_AUTHORIZED');
  expect(() => guard.begin('document', { endpoint, body }, { issued: 0, databaseMs: 0 }, false)).toThrow('LOGICAL_NOT_AUTHORIZED');
  expect(() => guard.begin('document', { endpoint, body }, { issued: 0, databaseMs: 8001 }, true)).toThrow('LOGICAL_NOT_AUTHORIZED');
  expect(guard.logical).toHaveLength(0);
  expect(sent).toHaveLength(0);
  guard.begin('document', { endpoint, body }, { issued: 0, databaseMs: 0 }, true);
  await guard.fetch(endpoint, original);
  expect(sent[0]?.[1]).toBe(original);
  expect(sent[0]?.[1]?.signal).toBe(original.signal);
  expect(sent[0]?.[1]?.headers).toBe(original.headers);
  advance(12_001);
  expect(() => guard.fetch(endpoint, original)).toThrow('PHYSICAL_NOT_AUTHORIZED');
  expect(sent).toHaveLength(1);
});

function setting(name: string): string {
  const value = process.env[name];
  requireStage(value && value === value.trim(), 'MISSING_' + name);
  return value;
}

function git(...args: string[]) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

type Approval = {
  schemaVersion: 1; ref: string; subject: string; manifestSha256: string; attemptId: string;
  validFrom: string; cutoff: string; workspaceBase: string; claimDirectory: string;
  maxEmbeddingTokensPerProcess: number; expenseScope: typeof approvedExpenseScope;
  authorizedPolicy: 'ONE_DOCUMENT_6_ONE_QUERY_ONE_RERANK_AT_MOST_4_TWO_SAME_BYTES_PER_STAGE';
  image: string; databaseContainerId: string; evidencePath: string;
};

function operatorFile(path: string) {
  requireStage(isAbsolute(path) && realpathSync(dirname(path)) === dirname(path) &&
    realpathSync(root) !== dirname(path) && !dirname(path).startsWith(realpathSync(root) + '/') &&
    statSync(dirname(path)).uid === process.getuid?.() &&
    (statSync(dirname(path)).mode & 0o077) === 0, 'PRIVATE_OPERATOR_PATH_REQUIRED');
}

function readApproval(testStarted: number) {
  const path = setting('S26_STAGE_A_APPROVAL_PATH');
  const evidencePath = setting('S26_STAGE_A_EVIDENCE_PATH');
  operatorFile(path);
  operatorFile(evidencePath);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  let approval: Approval;
  try {
    const info = fstatSync(fd);
    requireStage(info.isFile() && info.uid === process.getuid?.() && (info.mode & 0o077) === 0 &&
      info.size > 0 && info.size <= 8192, 'PRIVATE_APPROVAL_REQUIRED');
    approval = JSON.parse(readFileSync(fd, 'utf8')) as Approval;
  } finally {
    closeSync(fd);
  }
  requireStage(approval && typeof approval === 'object', 'APPROVAL_SCOPE_INVALID');
  const validFrom = Date.parse(approval.validFrom);
  const cutoff = Date.parse(approval.cutoff);
  const subject = git('rev-parse', 'HEAD');
  const manifestSha256 = sha(readFileSync(resolve(root, manifestPath)));
  requireStage(approval.schemaVersion === 1 && typeof approval.ref === 'string' && safeIdentifier.test(approval.ref) &&
    /^[0-9a-f]{40}$/.test(subject) && subject === approval.subject && git('status', '--porcelain') === '' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(approval.attemptId) &&
    approval.manifestSha256 === manifestSha256 && approval.image === image && setting('PGVECTOR_IMAGE_REF') === image &&
    /^[a-f0-9]{64}$/.test(approval.databaseContainerId) && approval.expenseScope === approvedExpenseScope &&
    /^https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.maas\.aliyuncs\.com$/.test(approval.workspaceBase) &&
    approval.authorizedPolicy === 'ONE_DOCUMENT_6_ONE_QUERY_ONE_RERANK_AT_MOST_4_TWO_SAME_BYTES_PER_STAGE' &&
    Number.isSafeInteger(approval.maxEmbeddingTokensPerProcess) && approval.maxEmbeddingTokensPerProcess >= tokenCap &&
    approval.maxEmbeddingTokensPerProcess <= tokenCap * 4 &&
    Number.isFinite(validFrom) && Number.isFinite(cutoff) && validFrom <= Date.now() &&
    cutoff - Date.now() >= 3 * (budget + scheduling) &&
    cutoff - Date.now() + performance.now() - testStarted < 210_000 &&
    approval.evidencePath === evidencePath && path !== evidencePath, 'APPROVAL_SCOPE_INVALID');
  const claimPath = join(approval.claimDirectory, 's26-' + approval.attemptId + '.claim');
  operatorFile(claimPath);
  requireStage(claimPath !== path && claimPath !== evidencePath, 'OPERATOR_PATH_COLLISION');
  requireStage(!lstatSync(evidencePath, { throwIfNoEntry: false }), 'STAGED_EVIDENCE_ALREADY_EXISTS');
  requireStage(!['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'NODE_USE_ENV_PROXY']
    .some(name => process.env[name]), 'STAGE_A_PROXY_NOT_AUTHORIZED');
  return { approval, subject, manifestSha256, validFrom, cutoff, claimPath, evidencePath,
    monotonicCutoff: performance.now() + cutoff - Date.now() };
}

function syncDirectory(path: string) {
  const fd = openSync(dirname(path), 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function writeExclusive(path: string, value: unknown) {
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeFileSync(fd, JSON.stringify(value, null, 2) + '\n');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  syncDirectory(path);
}

it('claims an attempt exclusively and preserves its original subject on replay', () => {
  const directory = mkdtempSync(join(tmpdir(), 'xsy-s26-claim-'));
  try {
    const claim = join(directory, 'attempt.claim');
    writeExclusive(claim, { attemptId: 'offline-canary', subject: 'frozen' });
    expect(() => writeExclusive(claim, { attemptId: 'offline-canary', subject: 'replacement' })).toThrow();
    expect(JSON.parse(readFileSync(claim, 'utf8'))).toEqual({ attemptId: 'offline-canary', subject: 'frozen' });
    expect(statSync(claim).mode & 0o777).toBe(0o600);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

function inspectLocalDatabase(freeze: ReturnType<typeof readApproval>, controlUrl: string) {
  const execute = (env: NodeJS.ProcessEnv, args: string[]) => execFileSync('docker', args, { cwd: root, env,
    encoding: 'utf8', timeout: 4_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const { PATH, HOME, DOCKER_CONFIG, DOCKER_CONTEXT, DOCKER_HOST } = process.env;
  const local = { PATH, HOME, DOCKER_CONFIG };
  const host = !DOCKER_CONTEXT && DOCKER_HOST ? DOCKER_HOST : execute({ ...local, DOCKER_CONTEXT },
    ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
  requireStage(/^unix:\/\/\//.test(host), 'LOCAL_DOCKER_REQUIRED');
  const docker = (...args: string[]) => execute(local, ['--host', host, ...args]);
  const [state, configuredImage, imageId] = docker('container', 'inspect',
    '--format', '{{.State.Running}} {{.Config.Image}} {{.Image}}', freeze.approval.databaseContainerId).split(' ');
  requireStage(state === 'true' && configuredImage === image && imageId && /^sha256:[a-f0-9]{64}$/.test(imageId),
    'PINNED_PG_CONTAINER_MISMATCH');
  const digests = JSON.parse(docker('image', 'inspect', '--format', '{{json .RepoDigests}}', imageId)) as string[];
  requireStage(digests.includes(image.replace(/:[^@]+@/, '@')),
    'PINNED_PG_IMAGE_DIGEST_MISMATCH');
  const bindings = JSON.parse(docker('container', 'inspect', '--format',
    '{{json .NetworkSettings.Ports}}', freeze.approval.databaseContainerId)) as Record<string, { HostIp: string; HostPort: string }[]>;
  const mapping = bindings['5432/tcp'];
  requireStage(mapping?.length === 1 && mapping[0]?.HostIp === '127.0.0.1' &&
    mapping[0]?.HostPort === new URL(controlUrl).port, 'PG_CONTAINER_PORT_NOT_DEDICATED');
  return { ref: image, installedImageId: imageId, containerId: freeze.approval.databaseContainerId,
    digestSource: 'LOCAL_DOCKER_INSPECT', cleanupOwner: 'OPERATOR', containerAndVolumeCleanup: 'NOT_VERIFIED' };
}

function scratchUrls(database: string) {
  const urls = ['TEST_ADMIN_DATABASE_URL', 'MIGRATION_DATABASE_URL', 'DATABASE_URL'].map(name => new URL(setting(name)));
  requireStage(urls.every((url, index) => url.protocol === 'postgresql:' && url.hostname === '127.0.0.1' &&
    url.port !== '' && url.host === urls[0]!.host && url.pathname === urls[0]!.pathname &&
    /^\/xsy_s26_[a-z0-9_]+$/.test(url.pathname) && url.username === ['postgres', 'xiaoshuyin_migrator', 'xiaoshuyin_app'][index] &&
    url.password !== '' && !url.search && !url.hash), 'DEDICATED_LOCAL_PG_REQUIRED');
  return { control: urls[0]!.href, scratch: urls.map(url => (url.pathname = '/' + database, url.href)) };
}

async function publishVersion(
  admin: Pool,
  pool: Pool,
  actor: { accountId: string; personId: string },
  assignmentId: string,
  entry: typeof manifest.versions[number],
) {
  const key = 's26-stage-a-' + entry.id + '-' + randomUUID();
  const knowledgeId = 'a' + crypto.randomUUID().slice(1);
  await admin.query(
    'INSERT INTO professional_knowledge_items (id, knowledge_key, created_by_account_id, created_by_person_id) VALUES ($1,$2,$3,$4)',
    [knowledgeId, key, actor.accountId, actor.personId],
  );
  const body = { body: entry.text };
  const sources = [{ sourceRef: entry.sourceRef, sourceVersion: entry.sourceVersion,
    sourceHash: entry.sourceHash, locator: entry.locator, metadata: {} }];
  const ref = {
    knowledgeId, semanticVersion: '1.0.0',
    contentHash: hashProfessionalKnowledgeContent(body),
    sourceSetHash: hashProfessionalKnowledgeSourceSet(sources),
  };
  const scope = {
    product: 'V1', sceneCode: 'DIGITAL_USE', scenePackageVersion: manifest.scenePackageVersion, stages: ['ASSESSMENT'],
    ageBands: ['ADULT'], applicability: [entry.admit ? 'technical-match' : 'different-scenario'], exclusions: ['technical-exclusion'],
    riskLevels: ['LOW'], locale: 'zh-CN',
  };
  const { rows: [insertedVersion] } = await admin.query<{ id: string }>(
    `INSERT INTO professional_knowledge_versions
       (knowledge_id, semantic_version, lifecycle_status, review_state, validity_state, content, content_hash,
        source_set_hash, scope_metadata, locale, created_by_account_id, created_by_person_id)
      VALUES ($1,$2,'CANDIDATE','CURRENT','VALID',$3,$4,$5,$6,'zh-CN',$7,$8) RETURNING id`,
    [knowledgeId, ref.semanticVersion, body, ref.contentHash, ref.sourceSetHash, scope, actor.accountId, actor.personId],
  );
  requireStage(insertedVersion, 'SYNTHETIC_VERSION_INSERT_FAILED');
  const versionId = insertedVersion.id;
  for (const [index, source] of sources.entries()) {
    await admin.query(`INSERT INTO professional_knowledge_sources
      (knowledge_version_id,knowledge_revision,ordinal,source_ref,source_version,source_hash,locator,snapshot_metadata)
      VALUES ($1,1,$2,$3,$4,$5,$6,'{}')`, [versionId,index+1,source.sourceRef,source.sourceVersion,source.sourceHash,source.locator]);
  }
  const version = await withProfessionalKnowledgeAdminTransaction(
    pool, { accountId: actor.accountId, assignmentId },
    (tx) => getProfessionalKnowledgeVersion(tx, versionId),
  );
  requireStage(version, 'SYNTHETIC_VERSION_MISSING');
  const reviewedScope = {
    product: version.scope.product, sceneCode: version.scope.sceneCode,
    scenePackageVersion: manifest.scenePackageVersion, stages: version.scope.stages, ageBands: version.scope.ageBands, locale: version.scope.locale,
  };
  const now = Date.now();
  const qualification = {
    status: 'RESOLVED' as const, qualificationRef: 's26-test-only-qualification',
    reviewerIdentity: 's26-test-only-reviewer', reviewerAccountId: actor.accountId, reviewerPersonId: actor.personId,
    scope: reviewedScope, validFrom: new Date(now - 120_000).toISOString(), validTo: new Date(now + 300_000).toISOString(),
  };
  const proof: ProfessionalApprovalProof = {
    ...ref, proofId: 's26-proof-' + crypto.randomUUID(), semanticBindingHash: hashProfessionalKnowledgeApprovalBinding(version),
    sourceRefs: sources.map(source => source.sourceRef), scope: reviewedScope,
    reviewerIdentity: qualification.reviewerIdentity,
    reviewerAccountId: actor.accountId, reviewerPersonId: actor.personId,
    staffAssignmentRef: assignmentId, staffCapability: 'PROFESSIONAL_REVIEW',
    qualificationRef: qualification.qualificationRef, qualificationScope: reviewedScope,
    approvalStatus: 'APPROVED', publicationStatus: 'EFFECTIVE',
    reviewedAt: new Date(now - 60_000).toISOString(), effectiveFrom: new Date(now - 30_000).toISOString(),
    effectiveTo: new Date(now + 600_000).toISOString(),
  };
  const release = await releaseKnowledgeVersion({
    pool, accountId: actor.accountId, personId: actor.personId, assignmentId,
    idempotencyKey: 'release-' + proof.proofId, versionId, expectedRevision: version.revision, approvalProofId: proof.proofId,
    approvalProvider: {
      async resolve() { return { status: 'RESOLVED', proof }; },
      async revalidate() { return { status: 'RESOLVED', proof }; },
    },
    qualificationProvider: { async resolve() { return qualification; } },
    sceneBindingResolver(packageVersion) {
      return { status: 'RESOLVED', sceneCode: 'DIGITAL_USE', scenePackageVersion: packageVersion, refs: [ref] };
    },
  });
  requireStage(release.lifecycleStatus === 'PUBLISHED', 'SYNTHETIC_VERSION_UNPUBLISHED');
  return { ref, versionId, proof, qualification, entry, revision: release.revision };
}


type Published = Awaited<ReturnType<typeof publishVersion>>;
type CorpusRow = {
  id: string; versionId: string; knowledgeId: string; semanticVersion: string; revision: number;
  contentHash: string; sourceSetHash: string; sourceKey: string; chunkHash: string; text: string;
};
type Score = { id: string; score: number };
type Oracle = { dense: Score[]; sparse: Score[]; fused: Score[]; readbackDigest: string; runtimeInputDigest: string };

function independentRoster(published: Published[], admitted: Awaited<ReturnType<typeof readAdmittedVersions>>['versions']): CorpusRow[] {
  requireStage(admitted.length === 6, 'ADMITTED_COUNT');
  return admitted.map(version => {
    const fixture = published.find(row => row.versionId === version.id);
    requireStage(fixture?.entry.admit && version.revision === fixture.revision &&
      version.contentHash === fixture.ref.contentHash && version.sourceSetHash === fixture.ref.sourceSetHash &&
      version.knowledgeId === fixture.ref.knowledgeId && version.semanticVersion === fixture.ref.semanticVersion &&
      isDeepStrictEqual(version.content, { body: fixture.entry.text }) &&
      !version.scope.professionalContentPackageRef && version.sources.length === 1, 'ADMITTED_VERSION_DRIFT');
    const { sourceRef, sourceVersion, sourceHash, locator } = fixture.entry;
    const actual = version.sources[0]!;
    requireStage(actual.sourceRef === sourceRef && actual.sourceVersion === sourceVersion &&
      actual.sourceHash === sourceHash && actual.locator === locator, 'ADMITTED_SOURCE_DRIFT');
    const id = hash(['v1', 'DIGITAL_USE', manifest.scenePackageVersion, version.knowledgeId, version.id,
      version.semanticVersion, version.revision, version.contentHash, version.sourceSetHash, null,
      '/body', sha('/body'), fixture.entry.textSha256]);
    return { id, versionId: version.id, knowledgeId: version.knowledgeId, semanticVersion: version.semanticVersion,
      revision: version.revision, sourceKey: hash(['professional-source/v1', sourceRef, sourceVersion, sourceHash, locator]),
      contentHash: version.contentHash, sourceSetHash: version.sourceSetHash,
      text: fixture.entry.text, chunkHash: fixture.entry.textSha256 };
  }).sort((left, right) => at(left.id, right.id));
}

function readAdmittedVersions(scope: HybridInput['scope']) {
  return withDenseRetrievalAdmission(scope, async (_tx, admission) => ({
    versions: admission.versions, fingerprint: admission.authorityFingerprint, ownerDeadline: admission.validUntil?.getTime(),
  }));
}

function normalizedPair(item: EmbeddingResult['items'][number]) {
  const dense = item.dense.map(Math.fround);
  const sparse = item.sparse?.map(({ index, value }) => [index + 1, Math.fround(value)] as const)
    .filter(entry => entry[1] !== 0).sort((a, b) => a[0] - b[0]);
  requireStage(dense.length === dimension && dense.every(Number.isFinite) && dense.some(x => x !== 0) &&
    sparse?.length && sparse.length <= 16_000 && sparse.every(([index, value], position) =>
      Number.isInteger(index) && index >= 1 && index <= sparseDimension && Number.isFinite(value) &&
      (position === 0 || sparse[position - 1]![0] < index)), 'FLOAT32_PAIR_INVALID');
  return { dense, sparse };
}

async function computeOracle(pool: Pool, corpus: CorpusRow[], document: Pick<EmbeddingResult, 'items'>, query: Pick<EmbeddingResult, 'items'>): Promise<Oracle> {
  const lookup = (result: Pick<EmbeddingResult, 'items'>, position: number) => {
    const matches = result.items.filter(row => row.index === position);
    requireStage(matches.length === 1, 'PROVIDER_POSITION_NOT_BIJECTIVE');
    return normalizedPair(matches[0]!);
  };
  requireStage(document.items.length === corpus.length && query.items.length === 1, 'PROVIDER_CARDINALITY');
  const input = [...corpus.map((row, index) => ({ id: row.id, ...lookup(document, index) })),
    { id: 'query', ...lookup(query, 0) }];
  const bound = input.map(row => ({ id: row.id, dense: JSON.stringify(row.dense),
    sparse: '{' + row.sparse.map(([i, n]) => i + ':' + n).join(',') + '}/' + sparseDimension }));
  const { rows } = await pool.query<{ id: string; dense: string; sparse: string }>(`
    SELECT pair.id, (pair.dense::vector(1024))::text AS dense,
      (pair.sparse::sparsevec(1000000000))::text AS sparse
    FROM jsonb_to_recordset($1::jsonb) AS pair(id text, dense text, sparse text)`,
  [JSON.stringify(bound)]);
  requireStage(rows.length === input.length && new Set(rows.map(row => row.id)).size === input.length, 'PG_PAIR_CARDINALITY');
  const readback = input.map(expected => {
    const row = rows.find(item => item.id === expected.id);
    requireStage(row && row.sparse.endsWith('}/' + sparseDimension), 'PG_PAIR_MISSING');
    const dense = (JSON.parse(row.dense) as number[]).map(Math.fround);
    const sparse = row.sparse.slice(1, row.sparse.indexOf('}')).split(',').map(entry => {
      const [index, value] = entry.split(':').map(Number);
      return [index!, Math.fround(value!)] as const;
    });
    requireStage(isDeepStrictEqual(dense.map(x => x || 0), expected.dense.map(x => x || 0)) &&
      isDeepStrictEqual(sparse, expected.sparse), 'PG_FLOAT32_READBACK_CHANGED');
    return { id: expected.id, dense, sparse };
  });
  const q = readback.pop()!;
  const qSparse = new Map(q.sparse);
  const norm = Math.hypot(...q.dense);
  const sorted = (rows: Score[]) => rows.sort((a, b) => b.score - a.score || at(a.id, b.id));
  const dense = sorted(readback.map(item => ({ id: item.id,
    score: item.dense.reduce((sum, value, index) => sum + value * q.dense[index]!, 0) / (Math.hypot(...item.dense) * norm) }))).slice(0, 3);
  const sparse = sorted(readback.map(item => ({ id: item.id,
    score: item.sparse.reduce((sum, [index, value]) => sum + value * (qSparse.get(index) ?? 0), 0) }))).slice(0, 3);
  const normalize = (window: Score[], id: string) => {
    const score = window.find(row => row.id === id)?.score;
    if (score === undefined) return 0;
    const range = window[0]!.score - window[2]!.score;
    return range === 0 ? 1 : (score - window[2]!.score) / range;
  };
  requireStage([...dense, ...sparse].every(row => Number.isFinite(row.score)), 'ORACLE_NONFINITE');
  // A local counterfactual outranks both windows. Its text is never part of an approved wire body.
  for (const window of [dense, sparse]) {
    const local = { id: manifest.expected.rejectionControl, score: window[0]!.score + 1 };
    requireStage(sorted([...window, local]).slice(0, 3)[0]?.id === local.id, 'DENIED_CONTROL_INEFFECTIVE');
  }
  const fused = sorted([...new Set([...dense, ...sparse].map(row => row.id))]
    .map(id => ({ id, score: (normalize(dense, id) + normalize(sparse, id)) / 2 }))).slice(0, 4);
  return { dense, sparse, fused, readbackDigest: hash([...readback, q]), runtimeInputDigest: hash(bound) };
}

it('recomputes independent two-branch windows, fusion cap and rerank position coverage from bounded inputs', async () => {
  const codecEcho = { async query(_sql: string, [binding]: [string]) {
    return { rows: JSON.parse(binding) as unknown };
  } } as unknown as Pool;
  const rows = manifest.versions.filter(row => row.admit).map(row => ({
    id: row.id, versionId: row.id, knowledgeId: row.id, semanticVersion: '1', revision: 1,
    contentHash: row.textSha256, sourceSetHash: row.sourceHash, sourceKey: row.sourceRef,
    chunkHash: row.textSha256, text: row.text,
  }));
  const item = (index: number, x: number, y: number, sparse: number) => ({
    index, dense: [x, y, ...Array<number>(1022).fill(0)],
    sparse: [{ index: 0, value: sparse }], sparseElementCount: 1, observedMaxSparseIndex: 0,
  });
  const document = { items: [item(0, 1, 0, 6), item(1, 1, 1, 1), item(2, 0, 1, 5),
    item(3, -1, 1, 3), item(4, -1, 0, -2), item(5, 1, -1, -1)] };
  const query = { items: [item(0, 1, 0, 1)] };
  const result = await computeOracle(codecEcho, rows, document, query);
  expect(result.dense.map(row => row.id)).toEqual(['S01', 'S02', 'S06']);
  expect(result.sparse).toEqual([{ id: 'S01', score: 6 }, { id: 'S03', score: 5 }, { id: 'S04', score: 3 }]);
  expect(result.fused).toEqual([{ id: 'S01', score: 1 }, { id: 'S03', score: 1 / 3 },
    { id: 'S02', score: 0 }, { id: 'S04', score: 0 }]);
  expect(readActualRerank({ request_id: 'synthetic-rerank', output: {
    results: [{ index: 1, relevance_score: 0.75 }, { index: 0, relevance_score: 0.25 }],
  } }, 2).items).toEqual([{ position: 1, score: 0.75 }, { position: 0, score: 0.25 }]);
  expect(() => readActualRerank({ request_id: 'synthetic-rerank', output: {
    results: [{ index: 0, relevance_score: 0.5 }, { index: 0, relevance_score: 0.5 }],
  } }, 2)).toThrow('RERANK_WIRE_ORDER');
});

function verifyWindow(actual: readonly (Score & { role: 'dense' | 'sparse' })[], oracle: Oracle) {
  for (const role of ['dense', 'sparse'] as const) {
    const observed = actual.filter(row => row.role === role);
    requireStage(observed.length === 3 && observed.every((row, index) => {
      const expected = oracle[role][index]!;
      return row.id === expected.id && Math.abs(row.score - expected.score) <=
        1e-6 * (role === 'sparse' ? Math.max(1, Math.abs(expected.score)) : 1);
    }), 'RUNTIME_WINDOW_DIFFERS_FROM_ORACLE');
  }
}

async function verifyDatabase(admin: Pool, runtime: Pool) {
  const { rows: [row] } = await runtime.query(`
    SELECT current_user AS role, version() AS server, current_setting('server_version_num') AS version_num,
      rol.rolsuper, rol.rolbypassrls, has_schema_privilege(current_user,'public','CREATE') AS public_create,
      extension.extversion, to_regtype('vector')::text AS dense_type, to_regtype('sparsevec')::text AS sparse_type
    FROM pg_roles rol CROSS JOIN pg_extension extension WHERE rol.rolname=current_user AND extension.extname='vector'`);
  requireStage(row && row.role === 'xiaoshuyin_app' && /^18\d{4}$/.test(row.version_num) &&
    row.extversion === '0.8.7' && row.dense_type === 'vector' && row.sparse_type === 'sparsevec' &&
    !row.rolsuper && !row.rolbypassrls && !row.public_create, 'PG_TYPES_OR_RUNTIME_ROLE');
  await admin.query(`
    CREATE SCHEMA s26_test;
    CREATE TABLE s26_test.processing_receipts (
      attempt_id uuid, family_id uuid, case_id uuid, actor_account_id uuid, target_person_id uuid,
      stage text, payload_sha256 text, source_version_id text, proof_ref text NOT NULL, revision integer NOT NULL,
      right_ref text NOT NULL, right_revision integer NOT NULL, purpose text NOT NULL, endpoint_hash text NOT NULL,
      policy_hash text NOT NULL, context_hash text NOT NULL, wire_hash text NOT NULL, allowed boolean NOT NULL,
      valid_from timestamptz NOT NULL, valid_until timestamptz NOT NULL,
      PRIMARY KEY (attempt_id,family_id,case_id,actor_account_id,target_person_id,stage,payload_sha256,source_version_id)
    );
    GRANT USAGE ON SCHEMA s26_test TO xiaoshuyin_app;
    GRANT SELECT ON s26_test.processing_receipts TO xiaoshuyin_app`);
  const { rows: [privileges] } = await runtime.query(`
    SELECT has_table_privilege(current_user,'s26_test.processing_receipts','SELECT') AS read,
      has_table_privilege(current_user,'s26_test.processing_receipts','INSERT, UPDATE, DELETE') AS write,
      has_schema_privilege(current_user,'s26_test','CREATE') AS create`);
  requireStage(privileges?.read === true && privileges.write === false && privileges.create === false, 'RECEIPT_RUNTIME_PRIVILEGES');
  return row;
}

type StagePlan = WireApproval & {
  payloadHash: string; wireHash: string; configHash: string; sourceKeys: string[];
};

async function populateReceipts(admin: Pool, scope: HybridInput['scope'], freeze: ReturnType<typeof readApproval>,
  stage: Stage, plan: StagePlan, authorityFingerprint: string, corpusDigest: string) {
  const timeline = [new Date(freeze.validFrom), new Date(freeze.cutoff)];
  for (const key of plan.sourceKeys) {
    const inserted = await admin.query(`INSERT INTO s26_test.processing_receipts VALUES
      ($1,$2,$3,$4,$5,$6,$7,$8,$9,1,$10,1,$11,$12,$13,$14,$15,true,$16,$17)`,
    [freeze.approval.attemptId, scope.familyId, scope.caseId, scope.actor.accountId, scope.targetPersonId, stage,
      plan.payloadHash, key, 'approval:' + freeze.approval.ref, 'synthetic-right:' + key, purpose,
      hash(plan.endpoint), hash(policy(stage)), hash([plan.configHash, authorityFingerprint, corpusDigest, hash(manifest.query.text)]),
      plan.wireHash, ...timeline]);
    requireStage(inserted.rowCount === 1, 'RECEIPT_INSERT_COUNT');
  }
}

async function readReceipt(tx: PoolClient, request: PermissionRequest): Promise<PermissionReceipt | null> {
  const keys = request.sourceVersionKeys.length ? request.sourceVersionKeys : [nonSource];
  const { rows } = await tx.query<{
    source_version_id: string; proof_ref: string; revision: number; right_ref: string; right_revision: number;
    wire_hash: string; valid_from: Date; valid_until: Date;
  }>(`SELECT source_version_id, proof_ref, revision, right_ref, right_revision, wire_hash, valid_from, valid_until
    FROM s26_test.processing_receipts
    WHERE attempt_id=$1 AND family_id=$2 AND case_id=$3 AND actor_account_id=$4 AND target_person_id=$5
      AND stage=$6 AND payload_sha256=$7 AND source_version_id=ANY($8::text[]) AND allowed
      AND purpose=$9 AND endpoint_hash=$10 AND policy_hash=$11 AND context_hash=$12 AND wire_hash=$13
      AND valid_from <= clock_timestamp() AND valid_until > clock_timestamp()
    ORDER BY source_version_id COLLATE "C"`,
  [request.attemptId, request.familyId, request.caseId, request.actorAccountId, request.targetPersonId,
    request.role, request.payloadDigest, keys, request.purpose, request.endpointHash, hash(request.physicalPolicy),
    hash([request.configurationFingerprint, request.authorityFingerprint, request.corpusDigest, request.queryDigest]), request.wirePayloadDigest]);
  const first = rows[0];
  if (!first || !isDeepStrictEqual(rows.map(row => row.source_version_id), keys) || rows.some(row =>
    row.proof_ref !== first.proof_ref || row.revision !== first.revision || row.wire_hash !== first.wire_hash ||
    row.valid_from.getTime() !== first.valid_from.getTime() || row.valid_until.getTime() !== first.valid_until.getTime())) return null;
  return { request, wirePayloadDigest: first.wire_hash, proofRef: first.proof_ref, revision: first.revision,
    validFrom: first.valid_from.getTime(), expiresAt: first.valid_until.getTime(),
    sourceRights: rows.map(row => ({ sourceVersionKey: row.source_version_id, rightRef: row.right_ref,
      revision: row.right_revision, validFrom: row.valid_from.getTime(), expiresAt: row.valid_until.getTime() })) };
}

function readActualRerank(value: unknown, count: number) {
  const envelope = value as { request_id?: unknown; output?: { results?: unknown } };
  requireStage(envelope && typeof envelope.request_id === 'string' && safeIdentifier.test(envelope.request_id) &&
    Array.isArray(envelope.output?.results) && envelope.output.results.length === count, 'RERANK_WIRE_ENVELOPE');
  const items = envelope.output.results.map((raw: unknown) => {
    const entry = raw as { index: number; relevance_score: number };
    requireStage(entry && Number.isSafeInteger(entry.index) && entry.index >= 0 && entry.index < count &&
      Number.isFinite(entry.relevance_score) && entry.relevance_score >= 0 && entry.relevance_score <= 1, 'RERANK_POSITION_INVALID');
    return { position: entry.index, score: entry.relevance_score };
  });
  requireStage(new Set(items.map(row => row.position)).size === count &&
    items.every((row, index) => index === 0 || items[index - 1]!.score >= row.score), 'RERANK_WIRE_ORDER');
  return { requestId: envelope.request_id, items };
}

function embeddingEvidence(result: EmbeddingResult) {
  requireStage(safeIdentifier.test(result.providerRequestId) && result.providerRequestId !== 'NOT_PROVIDED', 'EMBEDDING_REQUEST_ID');
  return { requestId: result.requestId, providerRequestId: result.providerRequestId,
    configuredModelId: result.configuredModel.modelId, configuredRevision: result.configuredModel.versionOrRevision,
    observedRevision: 'UNKNOWN', observedModelEcho: result.providerModelEcho, envelope: result.observedResponseEnvelope,
    outputType: result.outputType, totalTokens: result.usage.totalTokens, chargedCost: 'UNKNOWN',
    items: result.items.map(item => ({ index: item.index, nnz: item.sparseElementCount,
      maxCoordinate: item.observedMaxSparseIndex, pairHash: hash(normalizedPair(item)) })) };
}

function watchClock(pool: Pool, capture: (sample: ClockSample) => void) {
  pool.query = new Proxy(pool.query, {
    apply(target, receiver, args) {
      const clock = args[0] === 'SELECT clock_timestamp() AS now';
      const issued = performance.now();
      const result = Reflect.apply(target, receiver, args);
      if (!clock) return result;
      return Promise.resolve(result).then(response => {
        const databaseMs = response.rows[0]?.now?.getTime();
        requireStage(Number.isFinite(databaseMs), 'DB_CLOCK_SAMPLE_INVALID');
        capture({ issued, databaseMs });
        return response;
      });
    },
  });
}

async function runRound(scope: HybridInput['scope'], admin: Pool, published: Published[],
  freeze: ReturnType<typeof readApproval>, environment: ReturnType<typeof roleEnvironment>,
  evidence: Record<string, unknown>) {
  const { versions, fingerprint, ownerDeadline } = await readAdmittedVersions(scope);
  const corpus = independentRoster(published, versions);
  requireStage(new Set(corpus.map(row => row.id)).size === 6, 'ADMITTED_ID_COLLISION');
  const endpoint = environment['DASHSCOPE_EMBEDDING_BASE_URL'] + embeddingPath;
  const rerankBase = freeze.approval.workspaceBase + '/api/v1';
  const rerankEndpoint = rerankBase + rerankPath;
  const attempt = freeze.approval.attemptId;
  const embeddingConfig = loadEmbeddingRuntimeConfig(environment);
  requireStage(embeddingConfig.endpointUrl === endpoint && embeddingConfig.modelId === model &&
    embeddingConfig.modelVersionOrRevision === revision && embeddingConfig.denseDimension === dimension &&
    embeddingConfig.denseSparseOutputParam === 'dense&sparse' && embeddingConfig.maxAttempts === 2 &&
    embeddingConfig.totalBudgetMs === budget && embeddingConfig.requestTimeoutMs === timeout &&
    embeddingConfig.retryBaseDelayMs === 250 && embeddingConfig.maxBatchSize === 6 &&
    embeddingConfig.maxInputChars === 256 && embeddingConfig.maxSparseElements === 20_000 &&
    embeddingConfig.maxTokensPerCall === tokenCap &&
    embeddingConfig.maxTokensPerProcess === freeze.approval.maxEmbeddingTokensPerProcess &&
    !embeddingConfig.verificationEnabled, 'EMBEDDING_CONFIGURATION_DRIFT');
  const representation = hash(['020', endpoint, model, revision, 'dense&sparse', dimension, null,
    'dense+sparse', 'Float32', 'zero-based-to-one-based/v1', sparseDimension]);
  const configFingerprint = (role: Stage) => role === 'rerank'
    ? hash(['023', rerankerProvider, rerankModel, null, rerankEndpoint, policy(role)]) : hash([representation, role, policy(role)]);
  const corpusDigest = hash(corpus.map(row => {
    const fixture = published.find(entry => entry.versionId === row.versionId)!.entry;
    return { pointer: '/body', pointerHash: sha('/body'), chunkHash: row.chunkHash, text: row.text, id: row.id,
      versionId: row.versionId, knowledgeId: row.knowledgeId, semanticVersion: row.semanticVersion,
      revision: row.revision, scenePackageVersion: manifest.scenePackageVersion, contentHash: row.contentHash,
      sourceSetHash: row.sourceSetHash, packageRef: null, sources: [{ key: row.sourceKey, sourceRef: fixture.sourceRef,
        sourceVersion: fixture.sourceVersion, sourceHash: fixture.sourceHash, locator: fixture.locator }] };
  }));
  const plans = new Map<Stage, StagePlan>();
  async function addPlan(role: Stage, texts: readonly string[], payload: unknown, sourceKeys: string[]) {
    const address = role === 'rerank' ? rerankEndpoint : endpoint;
    const body = wire(role, texts);
    const control = manifest.versions.find(row => !row.admit)!;
    requireStage(!plans.has(role) && !texts.includes(control.text) &&
      (role !== 'document' || texts.length === 6) && (role !== 'query' || texts.length === 1) &&
      (role !== 'rerank' || (texts.length > 0 && texts.length <= 4)), 'WIRE_PLAN_OUTSIDE_APPROVAL');
    const plan = { body, endpoint: address, payloadHash: hash(payload), wireHash: sha(body),
      configHash: configFingerprint(role), sourceKeys: [...sourceKeys].sort(at) };
    await populateReceipts(admin, scope, freeze, role, plan, fingerprint, corpusDigest);
    plans.set(role, plan);
  }
  const docs = corpus.map(row => row.text);
  await addPlan('document', docs, docs, corpus.map(row => row.sourceKey));
  await addPlan('query', [manifest.query.text], [manifest.query.text], [nonSource]);
  const currentFetch = globalThis.fetch;
  let rawRerank: Promise<unknown> | undefined;
  let rawRerankCaptureFailed = false;
  const guard = makeGuard(((url: FetchInput, init?: RequestInit) =>
    currentFetch(url, init).then(response => {
      if (url === rerankEndpoint && response.ok) {
        // Capture alongside the public port's parsing. A read failure fails verification.
        rawRerank = response.clone().json().catch(() => { rawRerankCaptureFailed = true; return null; });
      }
      return response;
    })) as Fetch, Math.min(freeze.cutoff, ownerDeadline ?? Infinity),
    'Bearer ' + environment['DASHSCOPE_API_KEY'], undefined, freeze.monotonicCutoff);
  evidence.logical = guard.logical;
  evidence.physical = guard.physical;
  evidence.httpStatuses = guard.statuses;
  evidence.corpusDigest = corpusDigest;
  evidence.authorityFingerprint = fingerprint;
  evidence.corpus = corpus.map(({ text: _text, ...item }) => item);
  evidence.embeddingConfig = { representation, model, configuredRevision: revision, observedRevision: 'UNKNOWN',
    dimension, sparseDimension, configuredSparseCap: embeddingConfig.maxSparseElements, pgSparseNnzCap: 16_000,
    sparseVocabulary: 'UNKNOWN', endpointHash: hash(endpoint) };
  evidence.rerankConfig = { model: rerankModel, installedRevision: 'UNKNOWN', endpointHash: hash(rerankEndpoint) };
  let sample: ClockSample | undefined;
  watchClock(scope.pool, clock => { sample = clock; });
  let document: EmbeddingResult | undefined;
  let oracle: Oracle | undefined;
  let expectedCandidates: { candidateId: string; candidateText: string; row: CorpusRow }[] = [];
  let reranked: RerankResult | undefined;
  let physicalReranked: ReturnType<typeof readActualRerank> | undefined;
  let rankWitnessCount = 0;
  const watched = new WeakSet<PoolClient>();
  scope.pool.on('acquire', client => {
    if (watched.has(client)) return;
    watched.add(client);
    client.query = new Proxy(client.query, {
      apply(target, receiver, args) {
        const result = Reflect.apply(target, receiver, args);
        if (typeof args[0] !== 'string' || !args[0].includes('WITH paired AS MATERIALIZED')) return result;
        return Promise.resolve(result).then(response => {
          requireStage(oracle && Array.isArray(args[1]), 'RANK_WITHOUT_ORACLE');
          const [documents, dense, sparse] = args[1] as [string, string, string];
          const observedRows = (JSON.parse(documents) as { id: string; dense: string; sparse: string }[])
            .map(({ id, dense, sparse }) => ({ id, dense, sparse }));
          requireStage(hash([...observedRows, { id: 'query', dense, sparse }]) === oracle.runtimeInputDigest,
            'RUNTIME_PAIR_INPUT_DIFFERS_FROM_ORACLE');
          verifyWindow(response.rows, oracle);
          rankWitnessCount++;
          return response;
        });
      },
    });
  });
  const observedEmbeddings: Record<string, unknown> = {};
  evidence.embeddingRequests = observedEmbeddings;
  const activate = (role: Stage) => {
    const clock = sample;
    sample = undefined;
    guard.begin(role, plans.get(role), clock, globalThis.fetch === guard.fetch);
  };
  globalThis.fetch = guard.fetch;
  try {
    requireStage(globalThis.fetch === guard.fetch, 'FETCH_INSTALL');
    const input: HybridInput & { rerankerProvider: RerankResult['provider'] } = {
      rerankerProvider, scope, query: manifest.query.text,
      trial: { attemptId: attempt, approvedQueryDigest: hash(manifest.query.text), expiresAt: freeze.cutoff },
      embeddingEnv: environment, rerankerBaseUrl: rerankBase,
      resolveApprovedWirePayloadDigest(request) {
        const plan = plans.get(request.role);
        const sourceKeys = request.sourceVersionKeys.length ? request.sourceVersionKeys : [nonSource];
        if (request.attemptId !== attempt || request.purpose !== purpose || request.queryDigest !== hash(manifest.query.text) ||
          request.authorityFingerprint !== fingerprint || request.corpusDigest !== corpusDigest ||
          request.familyId !== scope.familyId || request.caseId !== scope.caseId ||
          request.targetPersonId !== scope.targetPersonId || request.actorAccountId !== scope.actor.accountId ||
          !plan || request.payloadDigest !== plan.payloadHash || request.configurationFingerprint !== plan.configHash ||
          request.endpointHash !== hash(plan.endpoint) || !isDeepStrictEqual(request.physicalPolicy, policy(request.role)) ||
          !isDeepStrictEqual(sourceKeys, plan.sourceKeys)) return undefined;
        return plan.wireHash;
      },
      readDocumentPermission: readReceipt, readQueryPermission: readReceipt, readRerankPermission: readReceipt,
      providers: {
        createEmbedding(config, dependencies) {
          const role = config?.env?.['EMBEDDING_TEXT_TYPE'];
          requireStage(role === 'document' || role === 'query', 'EMBEDDING_ROLE_NOT_AUTHORIZED');
          requireStage(dependencies?.now, 'ADVANCING_DATABASE_CLOCK_MISSING');
          const port = createEmbeddingProvider(config, { now: dependencies.now });
          return { async embed(request, signal) {
            requireStage(isDeepStrictEqual(request.items, role === 'document' ? docs : [manifest.query.text]) &&
              request.requestId === attempt + ':' + role, 'EMBEDDING_LOGICAL_MISMATCH');
            activate(role);
            const result = await port.embed(request, signal).finally(() => guard.end());
            if (result.kind === 'OK') {
              observedEmbeddings[role] = embeddingEvidence(result.result);
              if (role === 'document') document = result.result;
              else {
                requireStage(document, 'QUERY_WITHOUT_DOCUMENT');
                oracle = await computeOracle(scope.pool, corpus, document, result.result);
                evidence.oracle = oracle;
                expectedCandidates = oracle.fused.map(({ id }) => {
                  const row = corpus.find(entry => entry.id === id)!;
                  return { row, candidateId: hash(['023', attempt, row.id]), candidateText: row.text };
                });
                const texts = expectedCandidates.map(row => row.candidateText);
                await addPlan('rerank', texts, [manifest.query.text,
                  expectedCandidates.map(row => [row.candidateId, row.candidateText]), manifest.instruction],
                expectedCandidates.map(row => row.row.sourceKey));
              }
            }
            return result;
          } };
        },
        createReranker(options) {
          requireStage(options.baseUrl === rerankBase, 'RERANK_ENDPOINT_DRIFT');
          const actual = createReranker(options);
          return { async rerank(request) {
            requireStage(rankWitnessCount === 1 && request.query === manifest.query.text &&
              request.options.instruct === manifest.instruction &&
              isDeepStrictEqual(request.candidates, expectedCandidates.map(({ row: _row, ...item }) => item)), 'RERANK_LOGICAL_MISMATCH');
            activate('rerank');
            reranked = await actual.rerank(request).finally(() => guard.end());
            requireStage(rawRerank, 'RERANK_WIRE_NOT_OBSERVED');
            const raw = await rawRerank;
            requireStage(!rawRerankCaptureFailed, 'RERANK_WIRE_CAPTURE_FAILED');
            physicalReranked = readActualRerank(raw, expectedCandidates.length);
            return reranked;
          } };
        },
      },
    };
    const outcome = await retrieveDenseSparseHybrid(input);
    evidence.outcome = outcome.status;
    if ('reason' in outcome && /^[A-Z0-9_]{1,100}$/.test(outcome.reason)) evidence.outcomeReason = outcome.reason;
    requireStage(outcome.status === 'OK' && oracle && reranked && physicalReranked, 'INTEGRATED_CHAIN_NOT_VERIFIED');
    const expected = [...physicalReranked.items].sort((a, b) => b.score - a.score || a.position - b.position)
      .map(({ position, score }, index) => ({ item: expectedCandidates[position]!, position, score, rank: index + 1 }));
    requireStage(reranked.providerRequestId === physicalReranked.requestId &&
      isDeepStrictEqual(reranked.results, expected.map(row => ({ candidateId: row.item.candidateId,
        score: row.score, rank: row.rank }))) && outcome.candidates.length === 2, 'RERANK_RESULT_MISMATCH');
    for (const [index, candidate] of outcome.candidates.entries()) {
      const { item, rank, score } = expected[index]!;
      const fixture = published.find(entry => entry.versionId === item.row.versionId)!.entry;
      requireStage(candidate.id === item.row.id && candidate.versionId === item.row.versionId &&
        candidate.knowledgeId === item.row.knowledgeId && candidate.contentHash === item.row.contentHash &&
        candidate.sourceSetHash === item.row.sourceSetHash && candidate.semanticVersion === item.row.semanticVersion &&
        candidate.revision === item.row.revision && candidate.chunkHash === item.row.chunkHash &&
        candidate.pointerHash === sha('/body') && candidate.rank === rank && candidate.score === score &&
        isDeepStrictEqual(candidate.sources, [{ sourceRef: fixture.sourceRef, sourceVersion: fixture.sourceVersion,
          sourceHash: fixture.sourceHash, locator: fixture.locator }]), 'RELEASE_IDENTITY_MISMATCH');
    }
    requireStage(isDeepStrictEqual(guard.logical, stages) && guard.physical.every(row => row.disposition === 'FORWARDED') &&
      stages.every(stage => guard.physical.some(row => row.stage === stage)) && guard.physical.length <= 6, 'CHAIN_SEND_COUNTS');
    evidence.wireDigests = stages.map(stage => ({ stage, payloadSha256: plans.get(stage)!.wireHash, policy: policy(stage) }));
    evidence.rerank = { providerRequestId: physicalReranked.requestId, totalTokens: reranked.usage.totalTokens, chargedCost: 'UNKNOWN',
      orderedCandidates: expectedCandidates.map(row => row.row.id),
      results: expected.map(row => ({ position: row.position, id: row.item.row.id, rank: row.rank, score: row.score })) };
    evidence.released = outcome.candidates.map(({ id, rank, score }) => ({ id, rank, score }));
  } finally {
    globalThis.fetch = currentFetch;
    evidence.fetchRestored = globalThis.fetch === currentFetch;
  }
}

function privateSetupEnvironment(databaseUrl: string) {
  const keys = ['IDENTITY_BINDING_SECRET', 'IDENTITY_BINDING_CONTEXT_TTL_SECONDS', 'IDENTITY_BINDING_ATTEMPT_TTL_SECONDS',
    'IDENTITY_BINDING_PAIRING_TTL_SECONDS', 'PARTICIPATION_INVITE_TTL_SECONDS', 'PARTICIPATION_INVITE_TOKEN_SECRET',
    'PROFESSIONAL_KNOWLEDGE_COMMIT_KEY_ID', 'PROFESSIONAL_KNOWLEDGE_COMMIT_KEY'];
  return { ...Object.fromEntries(keys.map(name => [name, setting(name)])), DATABASE_URL: databaseUrl,
    NODE_ENV: 'test', LOG_LEVEL: 'silent', SESSION_SECRET: 'synthetic-stage-a-session-secret-only',
    EVIDENCE_HASH_PEPPER: 'synthetic-stage-a-evidence-pepper-only', WECHAT_APP_ID: 'synthetic-stage-a-app',
    WECHAT_APP_SECRET: 'synthetic-stage-a-wechat-secret-only' } as NodeJS.ProcessEnv;
}

function runLocalScript(args: string[], env: NodeJS.ProcessEnv) {
  execFileSync(process.execPath, args, { cwd: root, env: { PATH: process.env['PATH'], ...env },
    timeout: 30_000, stdio: 'ignore' });
}

async function withScratch(freeze: ReturnType<typeof readApproval>, evidence: Record<string, unknown>,
  run: (scope: HybridInput['scope'], admin: Pool, published: Published[]) => Promise<void>) {
  const database = 'xsy_s26_stage_a_' + freeze.approval.attemptId.replaceAll('-', '');
  const { control: controlUrl, scratch: [adminUrl, migratorUrl, runtimeUrl] } = scratchUrls(database);
  const environment = privateSetupEnvironment(runtimeUrl!);
  evidence.container = inspectLocalDatabase(freeze, controlUrl);
  const options = { connectionTimeoutMillis: 4_000, statement_timeout: 10_000 };
  const control = new Pool({ ...options, connectionString: controlUrl, max: 1 });
  let created = false;
  let admin: Pool | undefined;
  let runtime: Pool | undefined;
  let migrator: Client | undefined;
  let app: Awaited<ReturnType<typeof buildApp>> | undefined;
  let fixture: ReturnType<typeof createSafetyFixture> | undefined;
  const cleanup: Record<string, string> = {};
  evidence.cleanup = cleanup;
  let phase = 'SCRATCH_DATABASE';
  try {
    const { rows } = await control.query('SELECT 1 FROM pg_database WHERE datname=$1', [database]);
    requireStage(rows.length === 0, 'SCRATCH_NAME_EXISTS');
    // This identifier is derived only from a validated v4 UUID.
    await control.query(`CREATE DATABASE "${database}" OWNER xiaoshuyin_migrator`);
    created = true;
    phase = 'SCRATCH_MIGRATIONS';
    const envWithoutAdmin = { ...environment, MIGRATION_DATABASE_URL: migratorUrl };
    runLocalScript(['scripts/db-migrate.mjs'], envWithoutAdmin);
    phase = 'SCRATCH_COMMIT_KEY';
    runLocalScript(['db/operations/provision-professional-knowledge-commit-key.mjs', 'install'], {
      ...environment, PROFESSIONAL_KNOWLEDGE_COMMIT_PROVISIONING_DATABASE_URL: adminUrl,
    });
    phase = 'APPLICATION_BOOTSTRAP';
    admin = new Pool({ ...options, connectionString: adminUrl });
    runtime = new Pool({ ...options, connectionString: runtimeUrl, max: 1 });
    migrator = new Client({ ...options, connectionString: migratorUrl });
    await migrator.connect();
    app = await buildApp({ env: environment });
    await app.ready();
    const previousEnv = process.env;
    try {
      process.env = { DATABASE_URL: runtimeUrl };
      fixture = createSafetyFixture({
        app, admin, prefix: 'S26_STAGE_A_' + randomUUID(), displayLabel: 'S26_STAGE_A',
      });
    } finally {
      process.env = previousEnv;
    }
    phase = 'DATABASE_VERIFICATION';
    evidence.database = await verifyDatabase(admin, runtime);
    phase = 'ACTOR_BOOTSTRAP';
    const owner = await fixture.login('owner');
    const reviewer = await fixture.login('reviewer');
    phase = 'FAMILY_BOOTSTRAP';
    const familyId = await fixture.createFamily(owner, 'stage-a-synthetic');
    phase = 'CASE_BOOTSTRAP';
    const { id: caseId } = await fixture.createCase(owner);
    phase = 'OWNER_FIXTURE_SETUP';
    await migrator.query(`SELECT app.publish_compliance_feature_policy(
      'PROFESSIONAL_KNOWLEDGE_CONSUMPTION','v1',NULL,1,'NOT_APPLICABLE','BASELINE',
      'BASELINE','BASELINE','BASELINE','TEST ONLY','evidence://slice26/stage-a',
      clock_timestamp() - interval '1 second','migration:slice26-stage-a')`);
    await admin.query(`INSERT INTO digital_use_assessment_context(case_id,family_id,target_person_id,created_by_person_id)
      VALUES ($1,$2,$3,$3)`, [caseId, familyId, owner.personId]);
    await admin.query(`INSERT INTO scene_node_states(family_id,case_id,scene_package_version,node_code,source_node_code,status)
      VALUES ($1,$2,$3,'A1001','A1001','AVAILABLE')`, [familyId, caseId, manifest.scenePackageVersion]);
    const { rows: [assignment] } = await admin.query<{ id: string }>(
      `INSERT INTO staff_assignments (account_id,person_id,capability,scope_type,granted_by_account_id,valid_from)
       VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1,clock_timestamp()-interval '1 minute') RETURNING id`,
      [reviewer.accountId, reviewer.personId]);
    requireStage(assignment, 'REVIEWER_ASSIGNMENT_MISSING');
    phase = 'PUBLICATION_FIXTURE';
    const published: Published[] = [];
    for (const entry of manifest.versions) published.push(await publishVersion(admin, fixture.pool, reviewer, assignment.id, entry));
    const scope: HybridInput['scope'] = {
      pool: runtime, actor: { accountId: owner.accountId, personId: owner.personId },
      familyId, caseId, targetPersonId: owner.personId,
      dependencies: {
        resolveSceneBinding(version) {
          requireStage(version === manifest.scenePackageVersion, 'SCENE_PACKAGE_DRIFT');
          return { status: 'RESOLVED', sceneCode: 'DIGITAL_USE', scenePackageVersion: version, refs: published.map(row => row.ref) };
        },
        async resolveEligibilityFacts() {
          return { stage: 'ASSESSMENT', ageBand: 'ADULT', locale: 'zh-CN',
            applicabilityFacts: ['technical-match'], exclusionFacts: [], riskLevel: 'LOW' };
        },
        approvalProvider: {
          async resolve({ knowledgeId }) {
            const match = published.find(row => row.ref.knowledgeId === knowledgeId);
            return match ? { status: 'RESOLVED', proof: match.proof } : { status: 'INVALID', reason: 'NOT_FOUND' };
          },
          async revalidate() { throw new StageError('UNEXPECTED_APPROVAL_WRITE'); },
        },
        qualificationProvider: { async resolve() { return published[0]!.qualification; } },
      },
    };
    phase = 'RETRIEVAL_ROUND';
    await run(scope, admin, published);
  } catch (error) {
    if (error instanceof StageError) throw error;
    throw new StageError(`STAGE_A_${phase}_FAILED`);
  } finally {
    const closers = {
      fixture: fixture && (() => fixture!.close()), app: app && (() => app!.close()),
      migrator: migrator && (() => migrator!.end()), admin: admin && (() => admin!.end()),
      runtime: runtime && (() => runtime!.end()),
    };
    const closed = await Promise.allSettled(Object.entries(closers).map(async ([name, close]) => {
      cleanup[name] = 'NOT_ACQUIRED';
      if (close) {
        cleanup[name] = 'FAIL';
        await close();
        cleanup[name] = 'PASS';
      }
    }));
    try {
      cleanup.scratch = created ? 'FAIL' : 'NOT_CREATED';
      if (created) {
        const disconnectBy = performance.now() + 5000;
        while ((await control.query('SELECT 1 FROM pg_stat_activity WHERE datname=$1', [database])).rowCount !== 0) {
          requireStage(performance.now() < disconnectBy, 'SCRATCH_CONNECTIONS_REMAIN');
          await wait(25);
        }
        await control.query(`DROP DATABASE "${database}"`);
        requireStage((await control.query('SELECT 1 FROM pg_database WHERE datname=$1', [database])).rowCount === 0,
          'SCRATCH_DB_STILL_EXISTS');
        cleanup.scratch = 'PASS';
      }
    } finally {
      cleanup.control = 'FAIL';
      await control.end();
      cleanup.control = 'PASS';
    }
    requireStage(closed.every(item => item.status === 'fulfilled'), 'SCRATCH_CLOSE_FAILED');
  }
}

it.runIf(process.env['S26_STAGE_A_VERIFY'] === '1')('executes the single owner-approved Stage A attempt', async () => {
  const testStarted = performance.now();
  verifyManifest();
  await verifyDefaultTransports();
  const freeze = readApproval(testStarted);
  const { approval } = freeze;
  const environment = roleEnvironment(approval.workspaceBase, approval.maxEmbeddingTokensPerProcess, setting(originalKeyName));
  const startedAt = new Date().toISOString();
  const evidence: Record<string, unknown> = {
    schemaVersion: 1, status: 'NOT_VERIFIED', subject: freeze.subject, manifestSha256: freeze.manifestSha256,
    attemptId: approval.attemptId, startedAt, logical: [], physical: [], httpStatuses: [], cutoff: approval.cutoff, approvalRef: approval.ref, purpose,
    pinnedImage: image, querySha256: manifest.query.textSha256, approvedExpenseScope: {
      kind: approval.expenseScope, attemptCount: 1, logicalStages: stages, maxPhysicalSends: 6,
      policy: approval.authorizedPolicy, maxEmbeddingTokensPerCall: tokenCap,
      maxEmbeddingTokensPerProcess: approval.maxEmbeddingTokensPerProcess, actualCharge: 'UNKNOWN',
    }, gold: 'NOT_EVALUATED', production: 'NOT_EVALUATED',
  };
  // A failure or abort consumes the authorization. Deliberately keep the marker for subsequent processes.
  try {
    writeExclusive(freeze.claimPath, { attemptId: approval.attemptId, subject: freeze.subject,
      approvalRef: approval.ref, manifestSha256: freeze.manifestSha256, startedAt });
  } catch {
    throw new StageError('ATTEMPT_CLAIM_UNAVAILABLE');
  }
  let failure: string | undefined;
  try {
    await withScratch(freeze, evidence, (scope, admin, published) => runRound(scope, admin, published, freeze, environment, evidence));
    requireStage(evidence.fetchRestored === true, 'FETCH_RESTORE_FAILED');
    evidence.inProcessChain = 'PASS';
    evidence.remainingEvidence = ['OPERATOR_CONTAINER_AND_VOLUME_CLEANUP', 'EXACT_SUBJECT_INDEPENDENT_REVIEW'];
  } catch (error) {
    failure = error instanceof StageError ? error.code : 'STAGE_A_BOUNDARY_FAILED';
    evidence.failure = failure;
    evidence.status = 'FAIL';
  } finally {
    try {
      writeExclusive(freeze.evidencePath, { ...evidence, finishedAt: new Date().toISOString() });
    } catch {
      throw new StageError('EVIDENCE_WRITE_FAILED');
    }
  }
  if (failure) throw new StageError(failure);
}, 240_000);
