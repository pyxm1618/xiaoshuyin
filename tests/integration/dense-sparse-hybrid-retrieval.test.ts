import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { Client, Pool, type PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../apps/server/api/src/app.js';
import { withProfessionalKnowledgeAdminTransaction } from '../../apps/server/api/src/db/tx.js';
import { withDenseRetrievalAdmission } from '../../apps/server/api/src/ai/dense-retrieval/admission.js';
import { deriveKnowledgeChunks } from '../../apps/server/api/src/ai/dense-retrieval/projection.js';
import { createSafetyFixture } from '../setup/safety.js';
import type { VerifiedKnowledgeEligibilityFacts } from '../../apps/server/api/src/services/professional-knowledge-consumption.js';
import { releaseKnowledgeVersion } from '../../apps/server/api/src/services/professional-knowledge.js';
import {
  getProfessionalKnowledgeVersion, hashProfessionalKnowledgeApprovalBinding,
  hashProfessionalKnowledgeContent, hashProfessionalKnowledgeSourceSet, type ProfessionalApprovalProof,
} from '@xiaoshuyin/domain';
import {
  retrieveDenseSparseHybrid, type HybridInput, type PermissionRequest, type PermissionReceipt,
} from '../../apps/server/api/src/ai/dense-sparse-hybrid-retrieval/retrieval.js';
import { createEmbeddingProvider, loadEmbeddingRuntimeConfig } from '../../apps/server/api/src/ai/embedding/index.js';
import { createReranker, RerankerTechnicalError, type RerankRequest, type RerankResult } from '../../apps/server/api/src/ai/reranker/index.js';
import {
  denseSparseFingerprint,
  normalizeDenseSparseResponse,
  rankVerifiedPairs,
} from '../../apps/server/api/src/ai/dense-sparse-hybrid-retrieval/representation.js';
import type { EmbeddingRequest, EmbeddingResult } from '../../apps/server/api/src/ai/embedding/index.js';

const optIn = process.env['S26_INTEGRATION_PG_VERIFY'] === '1' ||
  process.env['PGVECTOR_ENVIRONMENT_KIND'] === 'CI_INTEGRATION';

const dense = (head: number, tail: number) => [head, tail, ...Array<number>(1022).fill(0)];

function response(request: EmbeddingRequest, items: EmbeddingResult['items']) {
  return {
    requestId: request.requestId,
    configuredModel: { modelId: request.configuredModelId, versionOrRevision: request.configuredModelVersionOrRevision },
    outputType: 'dense+sparse',
    observedResponseEnvelope: 'HTTP_OUTPUT_WRAPPED',
    providerModelEcho: 'PROVIDER_MODEL_ECHO_NOT_AVAILABLE',
    items,
  } as const;
}

const identity = Array.from({ length: 7 }, (_, i) => String(i + 1).repeat(64));
const binding = { attemptId: 'fixture', scopeDigest: 'scope', authorityFingerprint: 'authority', queryDigest: 'query', corpusDigest: 'corpus', representationFingerprint: 'representation' };
const document: EmbeddingRequest = {
  requestId: 'fixture:doc', configuredModelId: 'qwen3.7-text-embedding',
  configuredModelVersionOrRevision: 'test-observation', outputType: 'dense+sparse', denseDimension: 1024,
  items: identity.map(id => 'Synthetic chunk ' + id),
};
const query: EmbeddingRequest = { ...document, requestId: 'fixture:query', items: ['Synthetic query'] };
const documentScores = [[1, 0.125, 1], [1, 1, -2], [1, 1, -3], [1, 1, 3], [0, 1, 3], [-1, 1, 3], [-1, 2, 3]];
const item = (index: number, x: number, y: number, weight: number) => ({
  index, dense: dense(x, y), sparse: [{ index: 0, value: weight }], sparseElementCount: 1, observedMaxSparseIndex: 0,
});
const config = {
  endpointUrl: 'https://fixture.invalid', modelId: document.configuredModelId,
  modelVersionOrRevision: document.configuredModelVersionOrRevision, denseDimension: 1024,
  denseSparseOutputParam: 'dense&sparse',
};

describe.runIf(optIn)('Slice 26 transaction-local paired ranking', () => {
  it('uses ordinary-role PostgreSQL typed ranks and rejects a missing, extra or stale pair', async () => {
    if (!process.env['DATABASE_URL'] || !process.env['PGVECTOR_IMAGE_REF']) throw new Error('S26 isolated database not configured');
    const pool = new Pool({ connectionString: process.env['DATABASE_URL'] });
    const tx = await pool.connect();
    try {
      await tx.query('BEGIN');
      const { rows } = await tx.query(`
        SELECT current_user AS role, current_setting('server_version_num') AS version,
          rolbypassrls, rolsuper, (SELECT extversion FROM pg_extension WHERE extname='vector') AS vector
        FROM pg_roles WHERE rolname=current_user
      `);
      expect(rows).toEqual([{ role: 'xiaoshuyin_app', version: '180006', rolbypassrls: false, rolsuper: false, vector: '0.8.7' }]);
      const actualRound = { ...binding, representationFingerprint: denseSparseFingerprint(config) };
      const docs = normalizeDenseSparseResponse('document', actualRound, document, response(document,
        documentScores.map(([x, y, weight], i) => item(i, x!, y!, weight!)).reverse()), identity, 20_000);
      const [q] = normalizeDenseSparseResponse('query', actualRound, query, response(query, [item(0, 1, 0, 1)]), ['query'], 20_000);
      const [denseWindow, sparseWindow] = await rankVerifiedPairs(tx, actualRound, identity, docs, q!);
      expect(denseWindow.rows.map(row => row.id)).toEqual(identity.slice(0, 3));
      expect(denseWindow.rows[0]?.score).toBeCloseTo(1 / Math.hypot(1, 0.125), 6);
      expect(denseWindow.rows[1]?.score).toBeCloseTo(Math.SQRT1_2, 6);
      expect(sparseWindow.rows.map(row => [row.id, row.score])).toEqual(identity.slice(3, 6).map(id => [id, 3]));
      await expect(rankVerifiedPairs(tx, actualRound, identity, docs.slice(0, -1), q!)).rejects.toMatchObject({ code: 'CONFLICT' });
      await expect(rankVerifiedPairs(tx, actualRound, identity, [...docs, docs[0]!], q!)).rejects.toMatchObject({ code: 'CONFLICT' });
      await expect(rankVerifiedPairs(tx, {...actualRound, attemptId: 'later-round'}, identity, docs, q!)).rejects.toMatchObject({ code: 'CONFLICT' });
    } finally {
      await tx.query('ROLLBACK');
      tx.release();
      await pool.end();
    }
  });

  it('rejects malformed or mismatched normalized provider items before ranking', () => {
    const single = { ...document, items: ['only one'] };
    const valid = item(0, 1, 0, 1);
    for (const invalid of [
      { ...valid, index: 1 },
      { ...valid, dense: dense(0, 0) },
      { ...valid, dense: dense(1e-70, 1) },
      { ...valid, sparse: null },
      { ...valid, sparse: [{ index: 0, value: 1 }, { index: 0, value: 0 }], sparseElementCount: 2 },
      { ...valid, sparse: [{ index: 1e9, value: 1 }], observedMaxSparseIndex: 1e9 },
      { ...valid, sparse: [{ index: 0, value: 1e-70 }] },
    ]) {
      expect(() => normalizeDenseSparseResponse('document', binding, single, response(single, [invalid]), [identity[0]!], 20_000))
        .toThrowError();
    }
    expect(() => normalizeDenseSparseResponse('document', binding, single,
      { ...response(single, [valid]), requestId: 'another-round' }, [identity[0]!], 20_000)).toThrowError();
  });
});

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
type FixtureSource = {sourceRef:string;sourceVersion:string;sourceHash:string;locator:string|null};
const sourceKey = (source: FixtureSource) =>
  hash(['professional-source/v1',source.sourceRef,source.sourceVersion,source.sourceHash,source.locator]);
const wireHash = (bytes: string) => createHash('sha256').update(bytes, 'utf8').digest('hex');
const zeroSource = '00000000-0000-0000-0000-000000000000';
const queryText = 'Synthetic technical query';
const instruction = 'Rank candidates by relevance to the query.';
const scenePackageVersion = 's26-synthetic';
const workImage = 'pgvector/pgvector:0.8.7-pg18-trixie@sha256:5895949dfcdf308eb0cd31c950c93c14895c77f33fbedfecf1fa511ab1d4bcd2';
const embeddingEnv = {
  DASHSCOPE_API_KEY: 'synthetic-stage-a-no-network',
  DASHSCOPE_EMBEDDING_BASE_URL: 'https://fixture.cn-beijing.maas.aliyuncs.com',
  EMBEDDING_MODEL_ID: 'qwen3.7-text-embedding',
  EMBEDDING_MODEL_VERSION_OR_REVISION: 'S26-TECHNICAL-FIXTURE',
  EMBEDDING_DENSE_DIMENSION: '1024',
  EMBEDDING_OUTPUT_TYPE_DENSE_SPARSE_PARAM: 'dense&sparse',
  EMBEDDING_MAX_ATTEMPTS: '2',
  EMBEDDING_TOTAL_BUDGET_MS: '21000',
};
const rerankerProvider: RerankResult['provider'] = 'ALIBABA_DASHSCOPE';
const rerankerBaseUrl = 'https://fixture.cn-beijing.maas.aliyuncs.com/api/v1';

function scratchUrls(database: string) {
  const urls = ['TEST_ADMIN_DATABASE_URL', 'MIGRATION_DATABASE_URL', 'DATABASE_URL'].map(key => {
    const setting = process.env[key];
    if (!setting) throw new Error(`S26 missing ${key}`);
    return new URL(setting);
  });
  if (process.env['PGVECTOR_IMAGE_REF'] !== workImage ||
      !process.env['PROFESSIONAL_KNOWLEDGE_COMMIT_KEY_ID'] || !process.env['PROFESSIONAL_KNOWLEDGE_COMMIT_KEY'] ||
      !urls.every(url => ['localhost', '127.0.0.1'].includes(url.hostname) &&
        url.host === urls[0]!.host && url.pathname === urls[0]!.pathname) ||
      urls.map(url => url.username).join(',') !== 'postgres,xiaoshuyin_migrator,xiaoshuyin_app') {
    throw new Error('S26 requires the pinned isolated roles, image and commit key');
  }
  return { control: urls[0]!.href, scratch: urls.map(url => {
    url.pathname = '/' + database;
    return url.href;
  }) };
}

async function withAuthorityFixture(run: (fixture: {
  admin: Pool;
  scope: HybridInput['scope'];
  outsider: HybridInput['scope']['actor'];
  setEmpty: (empty: boolean) => void;
  setFacts: (facts: Partial<VerifiedKnowledgeEligibilityFacts>) => void;
  useWrongVersion: (wrong: boolean) => void;
  useWrongScenePackage: (wrong: boolean) => void;
  useUnpublishedOnly: (only: boolean) => void;
  readonly rankInputs: readonly (readonly string[])[];
  unpublishedText: string;
  failNextRankInDatabase: () => void;
  docIds: readonly string[];
  docTexts: readonly string[];
  expectedVersionById: ReadonlyMap<string,string>;
  expectedSourcesById: ReadonlyMap<string,readonly FixtureSource[]>;
  expectedSourceKeys: readonly string[];
  omittedLocatorKey: string;
  deniedText: string;
  authorityFingerprint: string;
  corpusDigest: string;
  shortenExcludedReviewerWindowDuringRank: () => void;
  afterNextCommit: (callback: () => Promise<void>, skip?: number) => void;
}) => Promise<void>) {
  const database = 'xsy_s26_t2605_' + randomUUID().replaceAll('-', '');
  const { control: controlUrl, scratch: [adminUrl, migratorUrl, runtimeUrl] } = scratchUrls(database);
  const control = new Pool({ connectionString: controlUrl, max: 1 });
  let created = false;
  let app: Awaited<ReturnType<typeof buildApp>> | undefined;
  let admin: Pool | undefined;
  let fixture: ReturnType<typeof createSafetyFixture> | undefined;
  let migrator: Client | undefined;
  let admissionPool: Pool | undefined;
  let failRank: boolean = false;
  let shortenReviewerWindow = false;
  let commitProbe: { callback: () => Promise<void>; skip: number } | undefined;

  async function publishControl(
    actor: { accountId: string; personId: string },
    assignmentId: string,
    content: string,
    eligible = true,
    extraLeaves: readonly string[] = [],
    sharedLocator?: string,
    publish = true,
  ) {
    if (!admin || !fixture) throw new Error('Admission fixture is unavailable');
    const key = 's26-admission-' + crypto.randomUUID();
    const knowledgeId = 'a' + crypto.randomUUID().slice(1);
    await admin.query(
      'INSERT INTO professional_knowledge_items (id, knowledge_key, created_by_account_id, created_by_person_id) VALUES ($1,$2,$3,$4)',
      [knowledgeId, key, actor.accountId, actor.personId],
    );
    const body = { body: content, extraLeaves };
    const sources = ['c', 'd'].map((digest, index) => ({
      sourceRef: sharedLocator && index === 0 ? 'source:s26-shared' : 'source:' + key + ':' + index,
      sourceVersion: String(index + 1), sourceHash: digest.repeat(64),
      locator: sharedLocator && index === 0 ? sharedLocator : null, metadata: {},
    }));
    const ref = {
      knowledgeId, semanticVersion: '1.0.0',
      contentHash: hashProfessionalKnowledgeContent(body),
      sourceSetHash: hashProfessionalKnowledgeSourceSet(sources),
    };
    const scope = {
      product: 'V1', sceneCode: 'DIGITAL_USE', scenePackageVersion, stages: ['ASSESSMENT'],
      ageBands: ['ADULT'], applicability: [eligible ? 'technical-match' : 'different-scenario'], exclusions: ['technical-exclusion'],
      riskLevels: ['LOW'], locale: 'zh-CN',
    };
    const { rows: [{ id: versionId }] } = await admin.query<{ id: string }>(
      `INSERT INTO professional_knowledge_versions
         (knowledge_id, semantic_version, lifecycle_status, review_state, validity_state, content, content_hash,
          source_set_hash, scope_metadata, locale, created_by_account_id, created_by_person_id)
        VALUES ($1,$2,'CANDIDATE','CURRENT','VALID',$3,$4,$5,$6,'zh-CN',$7,$8) RETURNING id`,
      [knowledgeId, ref.semanticVersion, body, ref.contentHash, ref.sourceSetHash, scope, actor.accountId, actor.personId],
    );
    for (const [index, source] of sources.entries()) {
      await admin.query(`INSERT INTO professional_knowledge_sources
        (knowledge_version_id,knowledge_revision,ordinal,source_ref,source_version,source_hash,locator,snapshot_metadata)
        VALUES ($1,1,$2,$3,$4,$5,$6,'{}')`, [versionId,index+1,source.sourceRef,source.sourceVersion,source.sourceHash,source.locator]);
    }
    if (!publish) return { ref, versionId, proof: null, qualification: null, sources };
    const version = await withProfessionalKnowledgeAdminTransaction(
      fixture.pool, { accountId: actor.accountId, assignmentId },
      (tx) => getProfessionalKnowledgeVersion(tx, versionId),
    );
    expect(version).not.toBeNull();
    const reviewedScope = {
      product: version!.scope.product, sceneCode: version!.scope.sceneCode,
      scenePackageVersion, stages: version!.scope.stages, ageBands: version!.scope.ageBands, locale: version!.scope.locale,
    };
    const now = Date.now();
    const qualification = {
      status: 'RESOLVED' as const, qualificationRef: 's26-test-only-qualification',
      reviewerIdentity: 's26-test-only-reviewer', reviewerAccountId: actor.accountId, reviewerPersonId: actor.personId,
      scope: reviewedScope, validFrom: new Date(now - 120_000).toISOString(), validTo: new Date(now + 300_000).toISOString(),
    };
    const proof: ProfessionalApprovalProof = {
      ...ref, proofId: 's26-proof-' + crypto.randomUUID(), semanticBindingHash: hashProfessionalKnowledgeApprovalBinding(version!),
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
      pool: fixture.pool, accountId: actor.accountId, personId: actor.personId, assignmentId,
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
    return { ref, versionId, proof, qualification, sources };
  }

  try {
    await control.query(`CREATE DATABASE "${database}" OWNER xiaoshuyin_migrator`);
    created = true;
    execFileSync(process.execPath, ['scripts/db-migrate.mjs'], {
      env: { ...process.env, MIGRATION_DATABASE_URL: migratorUrl }, timeout: 30_000,
    });
    execFileSync(process.execPath, ['db/operations/provision-professional-knowledge-commit-key.mjs', 'install'], {
      env: { ...process.env, PROFESSIONAL_KNOWLEDGE_COMMIT_PROVISIONING_DATABASE_URL: adminUrl }, timeout: 30_000,
    });
    admin = new Pool({ connectionString: adminUrl });
    migrator = new Client({ connectionString: migratorUrl });
    await migrator.connect();
    app = await buildApp({ env: { ...process.env, DATABASE_URL: runtimeUrl } });
    await app.ready();
    const previousRuntime = process.env['DATABASE_URL'];
    process.env['DATABASE_URL'] = runtimeUrl;
    try {
      fixture = createSafetyFixture({ app, admin, prefix: 'S26_' + randomUUID() });
    } finally {
      if (previousRuntime === undefined) delete process.env['DATABASE_URL'];
      else process.env['DATABASE_URL'] = previousRuntime;
    }
    const owner = await fixture.login('owner');
    const reviewer = await fixture.login('reviewer');
    const outsider = await fixture.login('outsider');
    const excludedReviewer = await fixture.login('excluded-reviewer');
    const familyId = await fixture.createFamily(owner, 't2605');
    const { id: caseId } = await fixture.createCase(owner);
    await migrator.query(`SELECT app.publish_compliance_feature_policy(
      'PROFESSIONAL_KNOWLEDGE_CONSUMPTION','v1',NULL,1,'NOT_APPLICABLE','BASELINE',
      'BASELINE','BASELINE','BASELINE','TEST ONLY','evidence://slice26/technical-admission',
      clock_timestamp() - interval '1 second','migration:slice26-test')`);
    await admin.query(`INSERT INTO digital_use_assessment_context(case_id,family_id,target_person_id,created_by_person_id)
      VALUES ($1,$2,$3,$3)`, [caseId, familyId, owner.personId]);
    await admin.query(`INSERT INTO scene_node_states(family_id,case_id,scene_package_version,node_code,source_node_code,status)
      VALUES ($1,$2,$3,'A1001','A1001','AVAILABLE')`, [familyId, caseId, scenePackageVersion]);
    const { rows: [assignment] } = await admin.query<{ id: string }>(
      `INSERT INTO staff_assignments (account_id,person_id,capability,scope_type,granted_by_account_id,valid_from)
       VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1,clock_timestamp()-interval '1 minute') RETURNING id`,
      [reviewer.accountId, reviewer.personId]);
    const admitted = await publishControl(reviewer, assignment!.id, 'Synthetic admitted leaf',
      true, Array.from({ length: 5 }, (_, index) => `Synthetic admitted leaf ${index}`), 'section:first');
    const second = await publishControl(reviewer, assignment!.id, 'Synthetic other exact version leaf', true, [], 'section:second');
    const { rows: [excludedAssignment] } = await admin.query<{ id: string }>(
      `INSERT INTO staff_assignments (account_id,person_id,capability,scope_type,granted_by_account_id,valid_from)
       VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1,clock_timestamp()-interval '1 minute') RETURNING id`,
      [excludedReviewer.accountId, excludedReviewer.personId]);
    const excluded = await publishControl(excludedReviewer, excludedAssignment!.id, 'Synthetic reviewer-excluded leaf');
    const deniedText = 'Synthetic locally scored high-match reject';
    const denied = await publishControl(reviewer, assignment!.id, deniedText, false);
    const unpublishedText = 'Synthetic unpublished locally scored high-match control';
    const unpublished = await publishControl(reviewer, assignment!.id, unpublishedText, true, [], undefined, false);
    const publication = await admin.query(
      'SELECT lifecycle_status, released_at FROM professional_knowledge_versions WHERE id=$1 AND content_hash=$2 AND source_set_hash=$3',
      [unpublished.versionId, unpublished.ref.contentHash, unpublished.ref.sourceSetHash]);
    expect(publication.rows).toEqual([{ lifecycle_status: 'CANDIDATE', released_at: null }]);
    let empty = false;
    let wrongScenePackage = false;
    let unpublishedOnly = false;
    const rankInputs: string[][] = [];
    let wrongVersion = false;
    let factOverrides: Partial<VerifiedKnowledgeEligibilityFacts> = {};
    const normalFacts: VerifiedKnowledgeEligibilityFacts = {
      stage: 'ASSESSMENT', ageBand: 'ADULT', locale: 'zh-CN',
      applicabilityFacts: ['technical-match'], exclusionFacts: [], riskLevel: 'LOW',
    };
    admissionPool = new Pool({ connectionString: runtimeUrl, max: 1 });
    admissionPool.on('connect', client => {
      client.query = new Proxy(client.query, {
        apply(target, receiver, args) {
          const sql = typeof args[0] === 'string' ? args[0] : args[0]?.text;
          if (typeof sql === 'string' && sql.includes('WITH paired AS MATERIALIZED')) {
            if (failRank) {
              failRank = false;
              return Reflect.apply(target, receiver, ['SELECT 1 / 0']);
            }
            const rows: { id: string }[] = JSON.parse(args[1][0]);
            rankInputs.push(rows.map(({ id }) => id));
            if (shortenReviewerWindow) {
              shortenReviewerWindow = false;
              // Dispatch the real ranks, pausing the owner callback before it consumes them.
              const ranks = Reflect.apply(target, receiver, args);
              return Promise.resolve(ranks).then(async rankedRows => {
                const writer = await admin!.connect();
                try {
                  await writer.query('BEGIN');
                  await writer.query("SET LOCAL statement_timeout = '3s'");
                  const change = await writer.query<{ deadline: Date; changedAt: Date; writerPid: number }>(
                    `UPDATE staff_assignments SET valid_until = clock_timestamp() + interval '450 seconds'
                     WHERE id=$1 AND valid_until IS NULL AND revoked_at IS NULL
                     RETURNING valid_until AS deadline, clock_timestamp() AS "changedAt", pg_backend_pid() AS "writerPid"`,
                    [excludedAssignment!.id],
                  );
                  expect(change.rowCount).toBe(1);
                  expect((await writer.query(
                    "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND pid <> pg_backend_pid() AND state='idle in transaction' AND query LIKE '%WITH paired AS MATERIALIZED%'",
                  )).rowCount).toBe(1);
                  await writer.query('COMMIT');
                  console.info('S26 committed excluded reviewer change before rank callback resumed', change.rows[0]);
                  return rankedRows;
                } catch (error) {
                  await writer.query('ROLLBACK');
                  throw error;
                } finally {
                  writer.release();
                }
              });
            }
          }
          const result = Reflect.apply(target, receiver, args);
          if (!(typeof sql === 'string' && /^commit$/i.test(sql.trim()) && commitProbe) || commitProbe.skip-- > 0) return result;
          const { callback } = commitProbe;
          commitProbe = undefined;
          return Promise.resolve(result).then(async rows => { await callback(); return rows; });
        },
      });
    });
    const scope: HybridInput['scope'] = {
      pool: admissionPool,
      actor: { accountId: owner.accountId, personId: owner.personId },
      familyId, caseId, targetPersonId: owner.personId,
      dependencies: {
        resolveSceneBinding(version) {
          return { status: 'RESOLVED', sceneCode: 'DIGITAL_USE',
            scenePackageVersion: wrongScenePackage ? 'other-exact-scene-package' : version,
            refs: unpublishedOnly ? [unpublished.ref] : empty ? [denied.ref] : wrongVersion
              ? [{...admitted.ref,semanticVersion:'0.0.1'}, {...second.ref,semanticVersion:'0.0.1'}, denied.ref]
              : [admitted.ref, second.ref, denied.ref, unpublished.ref, excluded.ref] };
        },
        async resolveEligibilityFacts() {
          return { ...normalFacts, ...factOverrides };
        },
        approvalProvider: {
          async resolve({ knowledgeId }) {
            const selected = [admitted, second, denied, excluded].find(row => row.ref.knowledgeId === knowledgeId);
            if (knowledgeId === unpublished.ref.knowledgeId) {
              throw new Error('Approval resolution must never see the unpublished exact version');
            }
            if (!selected?.proof) return { status: 'INVALID', reason: 'NOT_FOUND' };
            return { status: 'RESOLVED', proof: selected.proof };
          },
          async revalidate() { throw new Error('Unexpected approval write path'); },
        },
        qualificationProvider: { async resolve({ reviewerAccountId }) {
          if (reviewerAccountId === excludedReviewer.accountId) {
            return { status: 'INVALID', reason: 'SYNTHETIC_EXCLUDED_QUALIFICATION' };
          }
          if (!admitted.qualification) throw new Error('Published control qualification missing');
          return admitted.qualification;
        } },
      },
    };
    const { roster, authorityFingerprint } = await withDenseRetrievalAdmission(scope, async (tx, { versions, authorityFingerprint }) => {
      expect((await tx.query('SHOW transaction_isolation')).rows).toEqual([{ transaction_isolation: 'repeatable read' }]);
      expect(versions.map(version => version.id).sort()).toEqual([admitted.versionId,second.versionId].sort());
      const roster = versions.flatMap(version => deriveKnowledgeChunks(version.content, 6000).map(chunk => ({
        id: hash(['v1', 'DIGITAL_USE', scenePackageVersion, version.knowledgeId, version.id, version.semanticVersion,
          version.revision, version.contentHash, version.sourceSetHash, version.scope.professionalContentPackageRef ?? null,
          chunk.pointer, chunk.pointerHash, chunk.chunkHash]),
        ...chunk, versionId: version.id, knowledgeId: version.knowledgeId, semanticVersion: version.semanticVersion,
        revision: version.revision, scenePackageVersion, contentHash: version.contentHash, sourceSetHash: version.sourceSetHash,
        packageRef: version.scope.professionalContentPackageRef ?? null,
        sources: version.sources.map(({sourceRef,sourceVersion,sourceHash,locator}) => ({
          key:sourceKey({sourceRef,sourceVersion,sourceHash,locator}),sourceRef,sourceVersion,sourceHash,locator,
        })).sort((a,b)=>a.key < b.key ? -1 : 1),
      }))).map(({id, pointer, pointerHash, chunkHash, text, ...source}) => ({pointer,pointerHash,chunkHash,text,id,...source}))
        .sort((a, b) => a.id < b.id ? -1 : 1);
      return { roster, authorityFingerprint };
    });
    await admin.query(`
      CREATE SCHEMA s26_test;
      CREATE TABLE s26_test.processing_receipts (
        attempt_id uuid, family_id uuid, case_id uuid, actor_account_id uuid, target_person_id uuid,
        role text, payload_sha256 text, source_version_id text, proof_ref text NOT NULL,
        permission_revision integer NOT NULL, source_right_ref text NOT NULL, source_right_revision integer NOT NULL,
        purpose text NOT NULL, endpoint_hash text NOT NULL, policy_sha256 text NOT NULL,
        context_sha256 text NOT NULL, wire_payload_sha256 text NOT NULL,
        allowed boolean NOT NULL, valid_from timestamptz NOT NULL, valid_until timestamptz NOT NULL,
        source_valid_from timestamptz NOT NULL, source_valid_until timestamptz NOT NULL,
        PRIMARY KEY (attempt_id, family_id, case_id, actor_account_id, target_person_id, role, payload_sha256, source_version_id)
      );
      GRANT USAGE ON SCHEMA s26_test TO xiaoshuyin_app;
      GRANT SELECT ON s26_test.processing_receipts TO xiaoshuyin_app;
    `);
    expect((await fixture.pool.query(`SELECT has_table_privilege(current_user,'s26_test.processing_receipts','SELECT') AS read,
      has_table_privilege(current_user,'s26_test.processing_receipts','UPDATE') AS write`)).rows).toEqual([{read:true,write:false}]);
    expect(admitted.sources[0]).toMatchObject({
      sourceRef: second.sources[0]!.sourceRef, sourceVersion: second.sources[0]!.sourceVersion,
      sourceHash: second.sources[0]!.sourceHash,
    });
    expect(admitted.sources[0]?.locator).not.toBe(second.sources[0]?.locator);
    expect(sourceKey(admitted.sources[0]!)).not.toBe(sourceKey(second.sources[0]!));
    await run({
      admin, scope, outsider: {accountId: outsider.accountId, personId: outsider.personId},
      setEmpty(value) { empty = value; },
      setFacts(value) { factOverrides = value; },
      useWrongVersion(value) { wrongVersion = value; },
      useWrongScenePackage(value) { wrongScenePackage = value; },
      useUnpublishedOnly(value) { unpublishedOnly = value; },
      rankInputs, unpublishedText,
      failNextRankInDatabase() { failRank = true; },
      docIds: roster.map(row => row.id), docTexts: roster.map(row => row.text),
      expectedVersionById: new Map(roster.map(row=>[row.id,row.versionId])),
      expectedSourcesById: new Map(roster.map(row=>[row.id,row.sources.map(({key:_key,...source})=>source)])),
      expectedSourceKeys: [...admitted.sources,...second.sources].map(sourceKey).sort(),
      omittedLocatorKey: sourceKey(second.sources[0]!),
      deniedText, authorityFingerprint, corpusDigest: hash(roster),
      shortenExcludedReviewerWindowDuringRank() { shortenReviewerWindow = true; },
      afterNextCommit(callback, skip = 0) { commitProbe = {callback,skip}; },
    });
  } finally {
    try {
      const closed = await Promise.allSettled([fixture?.close(), app?.close(), migrator?.end(), admin?.end(), admissionPool?.end()]);
      if (created) {
        await vi.waitFor(async () => {
          expect((await control.query('SELECT 1 FROM pg_stat_activity WHERE datname=$1',[database])).rowCount).toBe(0);
        }, {timeout: 5000, interval: 25});
        await control.query(`DROP DATABASE "${database}"`);
        expect((await control.query('SELECT 1 FROM pg_database WHERE datname=$1',[database])).rowCount).toBe(0);
      }
      const errors = closed.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
      if (errors.length) throw new AggregateError(errors, 'S26 fixture connections did not close');
    } finally {
      await control.end();
    }
  }
}

describe.runIf(optIn)('Slice 26 actual owner seam and processing', () => {
  it('uses current permission and hard filters for a paired round, exact rerank and later revocation', async () => {
    await withAuthorityFixture(async fixture => {
      const compactEmbedding = [
        [1, 0.125, 1], [1, 1, -2], [1, 1, -3], [1, 1, 3], [0, 1, 3], [-1, 1, 3], [-1, 2, 3],
      ];
      const { scope, admin, docIds, docTexts } = fixture;
      expect(docTexts).toHaveLength(7);
      for (const rejectedText of [fixture.deniedText, fixture.unpublishedText]) {
        expect(docTexts).not.toContain(rejectedText);
        const highMatch = { dense: [1, 0], sparse: 100 };
        expect(highMatch.dense[0]! / Math.hypot(...highMatch.dense)).toBeGreaterThan(1 / Math.hypot(1, 0.125));
        expect(highMatch.sparse).toBeGreaterThan(3);
      }
      const fusionIndices = [0, 3, 4, 5].sort((a, b) => docIds[a]! < docIds[b]! ? -1 : 1);
      const candidateRows = fusionIndices.map(index => ({ candidateId: docIds[index]!, candidateText: docTexts[index]! }));
      const emConfig = loadEmbeddingRuntimeConfig(embeddingEnv);
      const embeddingPolicy = [emConfig.maxAttempts, emConfig.totalBudgetMs, emConfig.requestTimeoutMs, emConfig.retryBaseDelayMs, true, false];
      const rerankPolicy = [2, 21000, 10000, 1000, true, false];
      const embeddingHash = hash(emConfig.endpointUrl);
      const rerankHash = hash(rerankerBaseUrl + '/services/rerank/text-rerank/text-rerank');
      const stages: Array<'document'|'query'|'rerank'> = [];
      let onPhysicalAttempt: ((stage: 'document'|'query'|'rerank') => Promise<void>) | undefined;
      let badRerank = false;
      let lastResponse: RerankResult | undefined;
      let replay: RerankResult | undefined;
      let afterRerankReceipt: (() => Promise<void>) | undefined;
      let wireApproval: { digests: Record<'document'|'query'|'rerank', string>; ends: number;
        firstAuthorized: Map<'document'|'query'|'rerank', number> } | undefined;
      let rerankPortCode: string | undefined;
      let afterInitialStageReceipt: {role: 'query' | 'rerank'; callback: () => Promise<void>} | undefined;

      async function trial(options: { skipStage?: string; actor?: HybridInput['scope']['actor']; durationMs?: number; actualPorts?: boolean; oneSendOnly?: boolean; omitSecondSource?: boolean; wrongApprovedWire?: boolean; wrongReceiptWire?: boolean } = {}) {
        const attemptId = randomUUID();
        const currentEnv = {...embeddingEnv};
        const currentScope = { ...scope, actor: options.actor ?? scope.actor,
          ...(scope.dependencies ? {dependencies:{...scope.dependencies}} : {}) };
        const rerankRows = candidateRows.map(row => ({...row, candidateId:hash(['023',attemptId,row.candidateId])}));
        const payloads = {
          document: docTexts, query: [queryText],
          rerank: [queryText, rerankRows.map(row => [row.candidateId, row.candidateText]), instruction],
        };
        const embeddingsWire = (role: 'document'|'query') => JSON.stringify({
          model:emConfig.modelId,input:{texts:payloads[role]},
          parameters:{dimension:1024,output_type:'dense&sparse',text_type:role},
        });
        const currentWire = {
          document: wireHash(embeddingsWire('document')),
          query: wireHash(embeddingsWire('query')),
          rerank: wireHash(JSON.stringify({
            model:'qwen3-rerank',
            input:{query:queryText,documents:rerankRows.map(row=>row.candidateText)},
            parameters:{top_n:rerankRows.length,return_documents:false,instruct:instruction},
          })),
        };
        if (options.wrongApprovedWire) currentWire.document = wireHash(embeddingsWire('document')+' ');
        const firstAuthorized = new Map<'document'|'query'|'rerank', number>();
        const begins = new Date(Date.now() - 60_000);
        const ends = new Date(Date.now() + (options.durationMs ?? 90_000));
        const binding = [attemptId, scope.familyId, scope.caseId, scope.actor.accountId, scope.targetPersonId];
        async function readReceipt(tx: PoolClient, request: PermissionRequest): Promise<PermissionReceipt | null> {
          if (request.role === 'rerank' && stages.at(-1) === 'rerank' && afterRerankReceipt) {
            fixture.afterNextCommit(afterRerankReceipt);
            afterRerankReceipt = undefined;
          }
          if (afterInitialStageReceipt && request.role === afterInitialStageReceipt.role &&
              stages.length === (request.role === 'query' ? 1 : 2)) {
            fixture.afterNextCommit(afterInitialStageReceipt.callback);
            afterInitialStageReceipt = undefined;
          }
          const versions = request.sourceVersionKeys.length ? request.sourceVersionKeys : [zeroSource];
          // The SQL key is the canonical exact source digest (query uses a non-source sentinel).
          type Row = { source_version_id:string; source_right_ref:string; source_right_revision:number;
            permission_revision:number; proof_ref:string; wire_payload_sha256:string; valid_from:Date; valid_until:Date; source_valid_from:Date; source_valid_until:Date };
          const { rows } = await tx.query<Row>(`
            SELECT source_version_id,source_right_ref,source_right_revision,permission_revision,proof_ref,wire_payload_sha256,valid_from,valid_until,source_valid_from,source_valid_until
            FROM s26_test.processing_receipts
            WHERE attempt_id=$1 AND family_id=$2 AND case_id=$3 AND actor_account_id=$4 AND target_person_id=$5
              AND role=$6 AND payload_sha256=$7 AND source_version_id=ANY($8::text[]) AND allowed
              AND purpose=$9 AND endpoint_hash=$10 AND policy_sha256=$11 AND context_sha256=$12
            ORDER BY source_version_id COLLATE "C"
          `, [request.attemptId, request.familyId, request.caseId, request.actorAccountId, request.targetPersonId,
            request.role, request.payloadDigest, versions, request.purpose, request.endpointHash, hash(request.physicalPolicy),
            hash([request.configurationFingerprint, request.authorityFingerprint, request.corpusDigest, request.queryDigest])]);
          if (rows.length !== versions.length) return null;
          const [first] = rows;
          if (rows.some(row => row.proof_ref !== first!.proof_ref || row.permission_revision !== first!.permission_revision || row.wire_payload_sha256 !== first!.wire_payload_sha256 ||
              row.valid_from.getTime() !== first!.valid_from.getTime() || row.valid_until.getTime() !== first!.valid_until.getTime())) {
            return null;
          }
          return { request, wirePayloadDigest:first!.wire_payload_sha256,proofRef: first!.proof_ref, revision: first!.permission_revision,
            validFrom: first!.valid_from.getTime(), expiresAt: first!.valid_until.getTime(),
            sourceRights: rows.map(row => ({ sourceVersionKey: row.source_version_id,
              rightRef: row.source_right_ref, revision: row.source_right_revision,
              validFrom: row.source_valid_from.getTime(), expiresAt: row.source_valid_until.getTime() })) };
        }
        const representation = hash(['020', emConfig.endpointUrl, emConfig.modelId, emConfig.modelVersionOrRevision,
          emConfig.denseSparseOutputParam, emConfig.denseDimension, null, 'dense+sparse', 'Float32',
          'zero-based-to-one-based/v1', 1_000_000_000]);
        const rerankEndpoint = rerankerBaseUrl + '/services/rerank/text-rerank/text-rerank';
        for (const role of ['document','query','rerank'] as const) {
          if (options.skipStage === role) continue;
          const configuration = role === 'rerank'
            ? hash(['023', rerankerProvider, 'qwen3-rerank', null, rerankEndpoint, rerankPolicy])
            : hash([representation, role, embeddingPolicy]);
          const context = hash([configuration, fixture.authorityFingerprint, fixture.corpusDigest, hash(queryText)]);
          const sources = role === 'query' ? [zeroSource] : role === 'document' ? fixture.expectedSourceKeys :
            [...new Set(candidateRows.flatMap(({candidateId}) =>
              fixture.expectedSourcesById.get(candidateId)!.map(sourceKey)))].sort();
          for (const [index,key] of sources.entries()) {
            if (role === 'document' && options.omitSecondSource && key === fixture.omittedLocatorKey) continue;
            const { rowCount } = await admin.query(`
              INSERT INTO s26_test.processing_receipts VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,1,$10,1,$11,$12,$13,$14,$15,true,$16,$17,$16,$17)
            `, [...binding, role, hash(payloads[role]), key,
              'synthetic-proof', 'synthetic-source-right-'+index, 'NONPERSONAL_SYNTHETIC_CANDIDATE_A',
              role === 'rerank' ? rerankHash : embeddingHash, hash(role === 'rerank' ? rerankPolicy : embeddingPolicy), context, options.wrongReceiptWire && role === 'document' ? 'a'.repeat(64) : currentWire[role], begins, ends]);
            expect(rowCount).toBe(1);
          }
        }
        return {
          driftCallerScope() { currentScope.actor = fixture.outsider; },
          driftDependency() {
            if (!currentScope.dependencies) throw new Error('Fixture owner dependency required');
            currentScope.dependencies.resolveEligibilityFacts = async () => { throw new Error('Replaced dependency'); };
          },
          driftConfig() {currentEnv.EMBEDDING_MODEL_VERSION_OR_REVISION='S26-UNAPPROVED-DRIFT';},
          attemptId, expiresAt: ends.getTime(),
          async run() {
            stages.length = 0;
            wireApproval = options.actualPorts ? {digests:currentWire, ends:ends.getTime(), firstAuthorized} : undefined;
            return retrieveDenseSparseHybrid({
              scope: currentScope, query: queryText,
              trial: { attemptId, approvedQueryDigest: hash(queryText), expiresAt: ends.getTime() },
              embeddingEnv: options.oneSendOnly ? {...currentEnv,EMBEDDING_MAX_ATTEMPTS:'1'} : currentEnv, rerankerBaseUrl, rerankerProvider,
              readDocumentPermission: readReceipt, readQueryPermission: readReceipt, readRerankPermission: readReceipt,
              resolveApprovedWirePayloadDigest(request) {
                if (request.payloadDigest !== hash(payloads[request.role])) return undefined;
                if (!firstAuthorized.has(request.role)) firstAuthorized.set(request.role,Date.now());
                return currentWire[request.role];
              },
              providers: options.actualPorts ? {
                createEmbedding(config, dependencies) {
                  const port = createEmbeddingProvider(config, dependencies);
                  return { embed(request, signal) {
                    stages.push(config?.env?.EMBEDDING_TEXT_TYPE as 'document'|'query');
                    return port.embed(request, signal);
                  }};
                },
                createReranker(config) {
                  const port = createReranker(config);
                  return { async rerank(request) {
                    stages.push('rerank');
                    try {
                      return await port.rerank(request);
                    } catch (error) {
                      rerankPortCode = error instanceof RerankerTechnicalError ? error.code : 'UNEXPECTED';
                      throw error;
                    }
                  }};
                },
              } : {
                createEmbedding({env}, dependencies) {
                  const role = env?.EMBEDDING_TEXT_TYPE as 'document'|'query';
                  return { async embed(request) {
                    dependencies?.now?.();
                    stages.push(role);
                    expect(request.items).toEqual(payloads[role]);
                    await onPhysicalAttempt?.(role);
                    const items = role === 'query' ? [item(0,1,0,1)] :
                      compactEmbedding.map(([x,y,weight],i) => item(i,x!,y!,weight!)).reverse();
                    return { kind:'OK', result:{ ...response(request,items),
                      providerRequestId:'synthetic-' + role } as EmbeddingResult };
                  }};
                },
                createReranker() {
                  return { async rerank(request: RerankRequest) {
                    stages.push('rerank');
                    expect(request).toEqual({query:queryText,candidates:rerankRows,options:{ instruct:instruction }});
                    await onPhysicalAttempt?.('rerank');
                    const ranked = [...request.candidates].reverse();
                    if (replay) return replay;
                    lastResponse = { provider: rerankerProvider, configuredModelId:'qwen3-rerank',
                      configuredModelRevision:null, providerRequestId:'synthetic-rerank', usage:{totalTokens:1},
                      results: (badRerank ? ranked.slice(1) : ranked).map(({candidateId},i) => ({candidateId,score:1-i/10,rank:i+1})) };
                    return lastResponse;
                  }};
                },
              },
            });
          },
          async revokeDocumentRight(commonProof = false) {
            const params = [...binding, 'document', hash(payloads.document), fixture.expectedSourceKeys[1]];
            const where = `attempt_id=$1 AND family_id=$2 AND case_id=$3 AND actor_account_id=$4
              AND target_person_id=$5 AND role=$6 AND payload_sha256=$7 AND source_version_id=$8
              AND source_right_revision=1 AND allowed`;
            const tx = await admin.connect();
            try {
              await tx.query('BEGIN');
              expect((await tx.query('SELECT 1 FROM s26_test.processing_receipts WHERE '+where+' FOR UPDATE',params)).rowCount).toBe(1);
              const update = commonProof ? "proof_ref='synthetic-proof-drift',permission_revision=2" : 'source_right_revision=2';
              expect((await tx.query('UPDATE s26_test.processing_receipts SET '+update+' WHERE '+where+' RETURNING 1',params)).rowCount).toBe(1);
              await tx.query('COMMIT');
            } catch (error) {
              await tx.query('ROLLBACK');
              throw error;
            } finally {
              tx.release();
            }
          },
        };
      }

      const completed = await (await trial()).run();
      expect(stages).toEqual(['document','query','rerank']);
      expect(completed).toMatchObject({status:'OK', candidates: [...candidateRows].reverse().slice(0,2)
        .map(({candidateId})=>({id:candidateId,versionId:fixture.expectedVersionById.get(candidateId),sources:fixture.expectedSourcesById.get(candidateId)}))});
      expect(fixture.rankInputs).toEqual([docIds]);
      expect(JSON.stringify(completed)).not.toContain(fixture.deniedText);
      expect(JSON.stringify(completed)).not.toContain(fixture.unpublishedText);

      fixture.useWrongScenePackage(true);
      const decide = vi.fn(async () => undefined);
      await expect(withDenseRetrievalAdmission(scope, decide)).rejects.toMatchObject({
        code: 'DEPENDENCY_UNAVAILABLE', dependency: 'SCENE_KNOWLEDGE_BINDING',
      });
      expect(decide).not.toHaveBeenCalled();
      expect(await (await trial()).run()).toEqual({status:'BLOCKED',reason:'ADMISSION_UNAVAILABLE'});
      expect(stages).toEqual([]);
      expect(fixture.rankInputs).toHaveLength(1);
      fixture.useWrongScenePackage(false);

      fixture.useUnpublishedOnly(true);
      const admittedUnpublishedOnly = await withDenseRetrievalAdmission(scope, async (_tx, admission) => admission.versions);
      expect(admittedUnpublishedOnly).toEqual([]);
      expect(await (await trial()).run()).toEqual({status:'EMPTY'});
      expect(stages).toEqual([]);
      expect(fixture.rankInputs).toHaveLength(1);
      fixture.useUnpublishedOnly(false);

      const incompleteRights = await trial({omitSecondSource:true});
      expect(await incompleteRights.run()).toMatchObject({status:'BLOCKED'});
      expect(stages).toEqual([]);
      const commonProofDrift = await trial();
      onPhysicalAttempt = async stage => {if (stage === 'document') await commonProofDrift.revokeDocumentRight(true);};
      expect(await commonProofDrift.run()).toMatchObject({status:'STALE'});
      expect(stages).toEqual(['document']);
      for (const driftAfter of ['document','rerank'] as const) {
        const drift = await trial();
        onPhysicalAttempt = async stage => {if (stage === driftAfter) drift.driftConfig();};
        const output = await drift.run();
        expect(output).toMatchObject({status:'STALE'});
        expect(Object.hasOwn(output,'candidates')).toBe(false);
        expect(stages).toEqual(driftAfter === 'document' ? ['document'] : ['document','query','rerank']);
      }
      onPhysicalAttempt = undefined;
      const commitDrift = await trial();
      fixture.afterNextCommit(async () => commitDrift.driftConfig(),1);
      expect(await commitDrift.run()).toMatchObject({status:'STALE'});
      expect(stages).toEqual([]);
      const callerDrift = await trial();
      onPhysicalAttempt = async stage => { if (stage === 'document') callerDrift.driftCallerScope(); };
      expect(await callerDrift.run()).toMatchObject({status:'STALE'});
      expect(stages).toEqual(['document']);
      const dependencyDrift = await trial();
      onPhysicalAttempt = async stage => { if (stage === 'rerank') dependencyDrift.driftDependency(); };
      expect(await dependencyDrift.run()).toMatchObject({status:'STALE'});
      expect(stages).toEqual(['document','query','rerank']);
      onPhysicalAttempt = undefined;
      replay = lastResponse;
      expect(await (await trial()).run()).toMatchObject({status:'CONFLICT'});
      expect(stages).toEqual(['document','query','rerank']);
      replay = undefined;
      expect(await (await trial({oneSendOnly:true})).run()).toMatchObject({status:'BLOCKED'});
      expect(stages).toEqual([]);
      const withheld = await trial({skipStage:'document'});
      expect(await withheld.run()).toMatchObject({status:'BLOCKED'});
      expect(stages).toEqual([]);
      const outsider = await trial({actor:fixture.outsider});
      expect(await outsider.run()).toMatchObject({status:'DENIED'});
      expect(stages).toEqual([]);
      fixture.setEmpty(true);
      expect(await (await trial()).run()).toEqual({status:'EMPTY'});
      expect(stages).toEqual([]);
      fixture.setEmpty(false);
      for (const facts of [{stage:'OTHER_STAGE'}, {ageBand:'MINOR_14_17'},
        {applicabilityFacts:[]}, {exclusionFacts:['technical-exclusion']}] satisfies Partial<VerifiedKnowledgeEligibilityFacts>[]) {
        fixture.setFacts(facts);
        expect(await (await trial()).run()).toEqual({status:'EMPTY'});
        expect(stages).toEqual([]);
      }
      fixture.setFacts({});
      fixture.useWrongVersion(true);
      expect(await (await trial()).run()).toEqual({status:'EMPTY'});
      expect(stages).toEqual([]);
      fixture.useWrongVersion(false);
      fixture.failNextRankInDatabase();
      expect(await (await trial()).run()).toEqual({status:'FAILED',reason:'HYBRID_RETRIEVAL_FAILED'});
      expect(stages).toEqual(['document','query']);
      badRerank = true;
      expect(await (await trial()).run()).toMatchObject({status:'CONFLICT'});
      badRerank = false;
      for (const failAfter of ['document','query','rerank'] as const) {
        const stale = await trial();
        onPhysicalAttempt = async stage => { if (stage === failAfter) await stale.revokeDocumentRight(); };
        const output = await stale.run();
        expect(output).toMatchObject({status:'STALE'});
        expect(Object.hasOwn(output,'candidates')).toBe(false);
        expect(stages).toEqual(['document','query','rerank'].slice(0,['document','query','rerank'].indexOf(failAfter)+1));
      }
      onPhysicalAttempt = async stage => { if (stage === 'query') fixture.setEmpty(true); };
      expect(await (await trial()).run()).toMatchObject({status:'STALE'});
      expect(stages).toEqual(['document','query']);
      fixture.setEmpty(false);
      onPhysicalAttempt = undefined;
      expect(await (await trial({wrongReceiptWire:true})).run()).toMatchObject({status:'DENIED'});
      expect(stages).toEqual([]);
      const attempts: {role: string; bytes: string}[] = [];
      const refusals: string[] = [];
      const oldKey = process.env['DASHSCOPE_API_KEY'];
      process.env['DASHSCOPE_API_KEY'] = 'synthetic-stage-a-no-network';
      const originalFetch = globalThis.fetch;
      let injectTransientWireFailure = true;
      const syntheticFetch: typeof fetch = async (target, init) => {
        const address = String(target);
        const bytes = String(init?.body);
        let body;
        try {
          body = JSON.parse(bytes);
        } catch {
          refusals.push('unparseable');
          return Response.json({code:'InvalidParameter'},{status:400});
        }
        const role: 'document'|'query'|'rerank' = address.endsWith('/text-rerank') ? 'rerank' : body.parameters.text_type;
        const phase = attempts.at(-1)?.role;
        const allowedPhase = phase === undefined ? role === 'document' :
          phase === 'document' ? role === 'document' || role === 'query' :
          phase === 'query' ? role === 'query' || role === 'rerank' : role === 'rerank';
        const sent = attempts.filter(attempt => attempt.role === role).length;
        const allowedSince = wireApproval?.firstAuthorized.get(role);
        const approvedAddress = role === 'rerank' ? rerankerBaseUrl+'/services/rerank/text-rerank/text-rerank' : emConfig.endpointUrl;
        const refusal =
          !wireApproval || !allowedPhase ? 'phase' : address !== approvedAddress ? 'destination' :
          init?.method !== 'POST' || init.redirect !== (role === 'rerank' ? 'manual' : 'error') ? 'method-or-redirect' :
          !init.signal || init.signal.aborted ? 'cancelled' : wireHash(bytes) !== wireApproval.digests[role] ? 'bytes' :
          sent >= 2 ? 'attempt-limit' : allowedSince === undefined || (!sent && Date.now() - allowedSince > 1_000) ?
            'first-send-window' : Date.now() + 10_000 >= wireApproval.ends ? 'deadline' : undefined;
        if (refusal) {
          refusals.push(role + ':' + refusal);
          return Response.json({code:'InvalidParameter'},{status:400});
        }
        attempts.push({role,bytes});
        if (injectTransientWireFailure && role !== 'query' && !sent) return new Response(JSON.stringify({code:'ServiceUnavailable'}),{status:503});
        if (role === 'rerank') {
          expect(body.input.documents).toEqual(candidateRows.map(row => row.candidateText));
          return Response.json({request_id:'synthetic-wire-rerank',usage:{total_tokens:17}, output:{
            results: candidateRows.map((_, index) => ({index:candidateRows.length-1-index,relevance_score:1-index/10})),
          }});
        }
        expect(body.input.texts).toEqual(role === 'document' ? docTexts : [queryText]);
        const vectors = role === 'query' ? [[1,0,1]] : compactEmbedding;
        return Response.json({request_id:'synthetic-wire-'+role, usage:{total_tokens:17}, output:{
          embeddings:vectors.map(([x,y,weight],index) => ({
            text_index:index,embedding:dense(x!,y!),sparse_embedding:[{index:0,value:weight}],
          })).reverse(),
        }});
      };
      globalThis.fetch = syntheticFetch;
      try {
        const wrongWire = await (await trial({actualPorts:true,wrongApprovedWire:true})).run();
        expect(wrongWire).toMatchObject({status:'FAILED'});
        expect(refusals).toEqual(['document:bytes']);
        expect(stages).toEqual(['document']);
        expect(attempts).toEqual([]);
        const actual = await (await trial({actualPorts:true})).run();
        expect(actual.status, JSON.stringify({ actual, rerankPortCode, stages, refusals, attempts: attempts.map(attempt=>attempt.role) })).toBe('OK');
        expect(stages).toEqual(['document','query','rerank']);
        expect(attempts.map(attempt=>attempt.role)).toEqual(['document','document','query','rerank','rerank']);
        expect(attempts[0]?.bytes).toBe(attempts[1]?.bytes);
        expect(attempts[3]?.bytes).toBe(attempts[4]?.bytes);
        expect(refusals).toEqual(['document:bytes']);
      } finally {
        globalThis.fetch = originalFetch;
        if (oldKey === undefined) delete process.env['DASHSCOPE_API_KEY'];
        else process.env['DASHSCOPE_API_KEY'] = oldKey;
      }
      const waitForDatabaseTime = async (expiresAt: number) => {
        await admin.query('SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM ($1::timestamptz-clock_timestamp()))))', [new Date(expiresAt)]);
        expect((await admin.query('SELECT clock_timestamp() >= $1::timestamptz AS expired', [new Date(expiresAt)])).rows)
          .toEqual([{ expired: true }]);
      };
      fixture.setEmpty(true);
      const emptyExpiry = await trial({ durationMs: 350 });
      fixture.afterNextCommit(() => waitForDatabaseTime(emptyExpiry.expiresAt), 1);
      expect(await emptyExpiry.run()).toMatchObject({status:'STALE'});
      expect(stages).toEqual([]);
      fixture.setEmpty(false);
      const dispatchExpiry = await trial({ durationMs: 22_100 });
      fixture.afterNextCommit(() => waitForDatabaseTime(dispatchExpiry.expiresAt - 21_000), 1);
      expect(await dispatchExpiry.run()).toMatchObject({status:'BLOCKED'});
      expect(stages).toEqual([]);
      for (const role of ['query','rerank'] as const) {
        const expires = await trial({durationMs:23_500});
        afterInitialStageReceipt = {role,callback:() => waitForDatabaseTime(expires.expiresAt-21_000)};
        const deniedDispatch = await expires.run();
        expect(deniedDispatch).toMatchObject({status:'BLOCKED'});
        expect(Object.hasOwn(deniedDispatch,'candidates')).toBe(false);
        expect(stages).toEqual(role === 'query' ? ['document'] : ['document','query']);
      }
      const releaseExpiry = await trial({ durationMs: 23_500 });
      afterRerankReceipt = () => waitForDatabaseTime(releaseExpiry.expiresAt);
      const expiredRelease = await releaseExpiry.run();
      expect(expiredRelease).toMatchObject({status:'STALE'});
      expect(Object.hasOwn(expiredRelease,'candidates')).toBe(false);
      expect(stages).toEqual(['document','query','rerank']);

      const readAuthority = () => withDenseRetrievalAdmission(scope, async (_tx, admission) => ({
        roster: admission.versions,
        deadline: admission.validUntil,
        fingerprint: admission.authorityFingerprint,
      }));
      const beforeRankDrift = await readAuthority();
      expect(beforeRankDrift.fingerprint).toBe(fixture.authorityFingerprint);
      attempts.length = 0;
      refusals.length = 0;
      injectTransientWireFailure = false;
      const rankCount = fixture.rankInputs.length;
      const changingRank = await trial({actualPorts:true});
      fixture.shortenExcludedReviewerWindowDuringRank();
      process.env['DASHSCOPE_API_KEY'] = 'synthetic-stage-a-no-network';
      globalThis.fetch = syntheticFetch;
      try {
        expect(await changingRank.run()).toEqual({ status: 'STALE', reason: 'ADMISSION_CHANGED' });
      } finally {
        globalThis.fetch = originalFetch;
        if (oldKey === undefined) delete process.env['DASHSCOPE_API_KEY'];
        else process.env['DASHSCOPE_API_KEY'] = oldKey;
      }
      const afterRankDrift = await readAuthority();
      expect(fixture.rankInputs.slice(rankCount)).toEqual([docIds]);
      expect(afterRankDrift.roster).toEqual(beforeRankDrift.roster);
      expect(afterRankDrift.deadline).toEqual(beforeRankDrift.deadline);
      expect(afterRankDrift.fingerprint).not.toBe(beforeRankDrift.fingerprint);
      expect(stages).toEqual(['document','query']);
      const physicalAttempts = attempts.map(({role}) => role);
      expect(physicalAttempts).toEqual(['document','query']);
      expect(refusals).toEqual([]);
      console.info('S26 rank drift evidence', {
        rosterUnchanged: true, deadline: beforeRankDrift.deadline,
        before: beforeRankDrift.fingerprint, after: afterRankDrift.fingerprint,
        outcome: 'STALE', logical: stages, localTransportAttempts: physicalAttempts, released: 0,
      });
    });
  }, 120_000);
});
