import { createHash, randomUUID } from 'node:crypto';
import { Client, Pool } from 'pg';
import { buildApp } from '../../../apps/server/api/src/app.js';
import { retrieveDenseContext } from '../../../apps/server/api/src/ai/dense-retrieval/index.js';
import * as admission from '../../../apps/server/api/src/ai/dense-retrieval/admission.js';
import * as reranker from '../../../apps/server/api/src/ai/reranker/index.js';
import { denseConfigFingerprint, deriveKnowledgeChunks } from '../../../apps/server/api/src/ai/dense-retrieval/projection.js';
import { persistDenseProjection } from '../../../apps/server/api/src/ai/dense-retrieval/repository.js';
import { loadEmbeddingRuntimeConfig } from '../../../apps/server/api/src/ai/embedding/index.js';
import { withProfessionalKnowledgeAdminTransaction } from '../../../apps/server/api/src/db/tx.js';
import { releaseKnowledgeVersion } from '../../../apps/server/api/src/services/professional-knowledge.js';
import { getProfessionalKnowledgeVersion, hashProfessionalKnowledgeApprovalBinding,
  hashProfessionalKnowledgeContent, hashProfessionalKnowledgeSourceSet, type ProfessionalApprovalProof } from '@xiaoshuyin/domain';
import { createAdminPool } from '../../setup/db.js';
import { createSafetyFixture } from '../../setup/safety.js';
import { hashGoldPayload, type GoldImpactObservation } from '../../../packages/contracts/src/professional-retrieval-gold.ts';
import { compareStages, scoreStage, summarizeStage, type CaseLabels, type RawChunk } from '../../helpers/professional-retrieval-evaluation/metrics.js';
import { assessSyntheticObservations } from '../../helpers/professional-retrieval-evaluation/observations.js';
import { referenceMetrics } from './oracle.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import {
  checkTechnicalGoldAuthority, inspectGoldReleaseHistory, projectGoldEvaluationInput, readGoldRelease,
  readSyntheticGoldForTechnicalTest, revalidateGoldRelease,
} from '../../../scripts/validate-professional-retrieval-gold.mjs';
import type { GoldEvaluationProjection } from '../../../packages/contracts/src/professional-retrieval-gold.ts';
import { fixture as goldFixture, version as datasetVersion } from '../../eval/professional-retrieval-gold-fixtures.js';

async function withGoldRepository<T>(technical: ReturnType<typeof goldFixture>, use: (repository: string, commitOid: string, historyStartOid: string, currentOid: string) => T, includeFormal = false): Promise<T> {
  const repository = mkdtempSync(join(tmpdir(), 'slice27-gold-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', repository, ...args], { encoding: 'utf8' }).trim();
  const commit = () => {
    git('add', '.');
    git('-c', 'user.name=Technical fixture', '-c', 'user.email=fixture@example.invalid',
      '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Nonpersonal technical fixture');
    return git('rev-parse', 'HEAD');
  };
  try {
    git('init', '-q');
    writeFileSync(join(repository, 'README'), 'Nonpersonal technical fixture\n');
    const historyStartOid = commit();
    const { manifest, corpusManifest, cases, reviewBindings } = technical;
    for (const [path, releaseManifest] of [
      ['synthetic/validator-self-test', manifest],
      ['releases', goldFixture({ marker: null, caseScopedMember: true }).manifest],
    ] as const) {
      if (path === 'releases' && !includeFormal) continue;
      const directory = join(repository, 'eval/professional-retrieval', path, datasetVersion);
      mkdirSync(directory, { recursive: true });
      for (const [name, value] of Object.entries({ manifest: releaseManifest,
        'corpus-manifest': corpusManifest, cases, 'review-bindings': reviewBindings })) {
        writeFileSync(join(directory, name + '.json'), JSON.stringify(value));
      }
    }
    const releaseCommitOid = commit();
    writeFileSync(join(repository, 'README'), 'Later nonpersonal technical observation\n');
    return await use(repository, releaseCommitOid, historyStartOid, commit());
  } finally {
    rmSync(repository, { recursive: true, force: true });
  }
}

type CaseBinding = {
  datasetName: string; corpusManifestVersion: string; caseId: string; caseHash: string; query: string; commitOid: string; manifestHash: string; corpusManifestHash: string; datasetVersion: string; sceneId: string; packageVersion: string;
};

function runBoundTechnicalCase<T>(projection: GoldEvaluationProjection, binding: CaseBinding, retrieve: () => T): T {
  const goldCase = projection.cases.find(item => item.case_id === binding.caseId);
  if (projection.scope !== 'TECHNICAL_ONLY' || projection.datasetName !== binding.datasetName ||
      projection.corpusManifestVersion !== binding.corpusManifestVersion || !goldCase ||
      !('commitOid' in projection.identity) || projection.identity.commitOid !== binding.commitOid ||
      projection.identity.datasetVersion !== binding.datasetVersion || projection.identity.manifestHash !== binding.manifestHash ||
      projection.identity.corpusManifestHash !== binding.corpusManifestHash || goldCase.query_text !== binding.query ||
      goldCase.case_hash !== binding.caseHash || goldCase.context.scene_id !== binding.sceneId ||
      goldCase.context.package_version !== binding.packageVersion) {
    throw new Error('GOLD_CASE_BINDING_MISMATCH');
  }
  return retrieve();
}

test('rejects different Gold identity, corpus, case and scene context before dispatch', async () => {
  const technical = goldFixture({ caseScopedMember: true });
  await withGoldRepository(technical, (repository, commitOid, historyStartOid, currentOid) => {
    const read = readSyntheticGoldForTechnicalTest({ repository, commitOid, datasetVersion });
    const projected = projectGoldEvaluationInput(read);
    if (projected.status !== 'PROJECTED') throw new Error(projected.error);
    expect(projected).toMatchObject({ scope: 'TECHNICAL_ONLY', formalEligibility: false });
    const [goldCase] = projected.cases;
    const binding = {
      datasetName: projected.datasetName, corpusManifestVersion: projected.corpusManifestVersion,
      caseId: goldCase!.case_id, caseHash: goldCase!.case_hash, query: goldCase!.query_text,
      commitOid, datasetVersion, manifestHash: technical.manifest.manifest_hash,
      corpusManifestHash: technical.corpusManifest.corpus_manifest_hash, sceneId: projected.sceneId, packageVersion: projected.packageVersion,
    };
    const dispatch = vi.fn(() => 'retrieved');
    for (const key of Object.keys(binding) as (keyof CaseBinding)[]) {
      expect(() => runBoundTechnicalCase(projected, { ...binding, [key]: 'other' }, dispatch)).toThrow('GOLD_CASE_BINDING_MISMATCH');
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(runBoundTechnicalCase(projected, binding, dispatch)).toBe('retrieved');
    expect(dispatch).toHaveBeenCalledTimes(1);

    const { manifest } = goldFixture({ marker: null, caseScopedMember: true });
    const request = {
      repository, releaseCommitOid: commitOid, datasetVersion, datasetName: manifest.dataset_name,
      manifestHash: manifest.manifest_hash, corpusManifestVersion: manifest.corpus_manifest_version,
      corpusManifestHash: manifest.corpus_manifest_hash,
    };
    const formal = readGoldRelease(request);
    if (formal.status !== 'STRUCTURE_ONLY') throw new Error(formal.error);
    expect(readGoldRelease({ ...request, corpusManifestHash: 'a'.repeat(64) }))
      .toMatchObject({ error: 'RELEASE_IDENTITY_MISMATCH' });
    expect(checkTechnicalGoldAuthority(formal, {
      request: { releaseCommitOid: 'a'.repeat(40) }, resolution: [], references: [], ownerFacts: {}, approvals: [],
    })).toMatchObject({ status: 'BLOCKED', error: 'RELEASE_IDENTITY_MISMATCH', formalEligibility: false });
    const observation = { commitOid, historyStartOid };
    const historical = inspectGoldReleaseHistory(request, observation);
    expect(projectGoldEvaluationInput(historical)).toMatchObject({ scope: 'HISTORICAL', formalEligibility: false });
    expect(revalidateGoldRelease({ ...request, observation }, formal)).toMatchObject({
      status: 'BLOCKED', formalEligibility: false, error: 'CURRENT_OBSERVATION_UNAVAILABLE',
    });
    const formalProjection = projectGoldEvaluationInput(formal);
    if (formalProjection.status !== 'PROJECTED' || formalProjection.referenceInventory?.status !== 'MECHANICAL_ONLY') {
      throw new Error('Missing mechanical owner reference inventory');
    }
    const dependencies = new Map<string, GoldImpactObservation['dependencies'][number]>();
    for (const { owner, type, id, caseId } of formalProjection.referenceInventory.references) {
      const refKey = JSON.stringify([owner, type, id]);
      const entry = dependencies.get(refKey) ?? {
        dependency: { owner, type, id, version: '1', hash: hashGoldPayload('fixture'),
          scopeHash: hashGoldPayload('scope'), status: 'VALID', effective_until: null },
        release_level: false, case_ids: [],
      };
      if (caseId === null) entry.release_level = true;
      else entry.case_ids.push(caseId);
      dependencies.set(refKey, entry);
    }
    const before: GoldImpactObservation = {
      identity: { dataset_name: request.datasetName, dataset_version: datasetVersion, release_commit_oid: commitOid,
        manifest_hash: request.manifestHash },
      observation_id: commitOid, observed_at: '2026-01-01T00:00:00Z', environment: 'isolated', purpose: 'technical',
      case_ids: manifest.case_ids, dependencies: [...dependencies.values()],
    };
    const observed: GoldImpactObservation = {
      ...before, observation_id: currentOid, observed_at: '2026-01-02T00:00:00Z',
      dependencies: before.dependencies.map(entry => ({
        ...entry, dependency: { ...entry.dependency, status: entry.dependency.owner === 'KNOWLEDGE' ? 'INVALID' : 'VALID' },
      })),
    };
    expect(revalidateGoldRelease({ ...request, observation: { ...observation, commitOid: currentOid },
      technicalComparison: { before, observed } }, historical.status === 'STRUCTURE_ONLY' ? historical : formal))
      .toMatchObject({ status: 'BLOCKED', formalEligibility: false,
        impact: { status: 'INVALID', affectedCaseIds: ['git-case'], unchangedCaseIds: ['git-case-unaffected'] } });
  }, true);
});

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const scenePackageVersion = 's27-synthetic';
const query = '合成检索技术样例';
type RetrievalDependencies = NonNullable<Parameters<typeof retrieveDenseContext>[0]['dependencies']>;

function candidateGold(ref: { knowledgeId: string; semanticVersion: string; contentHash: string; sourceSetHash: string }) {
  const template = goldFixture({ caseScopedMember: true });
  const context = { scene_id: 'DIGITAL_USE', package_version: scenePackageVersion };
  const identity = {
    knowledge_id: ref.knowledgeId, knowledge_version: ref.semanticVersion,
    knowledge_content_hash: ref.contentHash, source_set_hash: ref.sourceSetHash,
  };
  const { corpus_manifest_hash: _corpusHash, ...corpus } = template.corpusManifest;
  const corpusBody = { ...corpus, ...context, members: [{ ...corpus.members[0]!, ...context, ...identity }] };
  const corpusManifest = { ...corpusBody, corpus_manifest_hash: hashGoldPayload(corpusBody) };
  const cases = template.cases.map(({ case_hash: _caseHash, ...entry }) => {
    const body = { ...entry, context, query_text: query,
      expected_relevant: entry.expected_relevant.map(label => ({ ...label, ...identity })) };
    return { ...body, case_hash: hashGoldPayload(body) };
  });
  const reviewBindings = template.reviewBindings.map(({ binding_hash: _bindingHash, ...entry }, index) => {
    const body = { ...entry, ...context, corpus_manifest_hash: corpusManifest.corpus_manifest_hash,
      case_hashes: { [cases[index]!.case_id]: cases[index]!.case_hash } };
    return { ...body, binding_hash: hashGoldPayload(body) };
  });
  const { manifest_hash: _manifestHash, ...manifest } = template.manifest;
  const manifestBody = { ...manifest, corpus_manifest_hash: corpusManifest.corpus_manifest_hash,
    case_hashes: Object.fromEntries(cases.map(entry => [entry.case_id, entry.case_hash])),
    review_bindings_hash: hashGoldPayload(reviewBindings),
    professional_approval_binding_hash: hashGoldPayload(reviewBindings.map(entry => entry.binding_hash)),
  };
  return { manifest: { ...manifestBody, manifest_hash: hashGoldPayload(manifestBody) }, corpusManifest, cases, reviewBindings };
}

test('binds one owner-authorized C retrieval to the actual technical Gold case and independent metrics', async () => {
    const database = 'xsy_s27_' + randomUUID().replaceAll('-', '');
    const endpoints = ['DATABASE_URL', 'TEST_ADMIN_DATABASE_URL', 'MIGRATION_DATABASE_URL'].map(name => {
      const value = process.env[name];
      if (!value) throw new Error(name + ' is required for Slice 27 isolated PostgreSQL');
      return new URL(value);
    });
    expect(endpoints.every(url => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))).toBe(true);
    expect(new Set(endpoints.map(url => url.port || '5432')).size).toBe(1);
    const control = createAdminPool();
    let created = false;
    let app: Awaited<ReturnType<typeof buildApp>> | undefined;
    let admin: Pool | undefined;
    let migrator: Client | undefined;
    let fixture: ReturnType<typeof createSafetyFixture> | undefined;
    const featureCode = 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION';
    const technicalEvidence: object[] = [];
    let promptfooProjection: object | undefined;

    function databaseUrl(name: string): string {
      const setting = process.env[name];
      if (!setting) throw new Error(name + ' is required for Slice 27 isolated PostgreSQL');
      const url = new URL(setting);
      url.pathname = '/' + database;
      return url.toString();
    }

    async function publishControl(
      actor: { accountId: string; personId: string },
      assignmentId: string,
      content: string,
      extraLeaves: readonly string[] = [],
    ) {
      if (!admin || !fixture) throw new Error('Admission fixture is unavailable');
      const key = 's27-admission-' + crypto.randomUUID();
      const knowledgeId = 'a' + crypto.randomUUID().slice(1);
      await admin.query(
        'INSERT INTO professional_knowledge_items (id, knowledge_key, created_by_account_id, created_by_person_id) VALUES ($1,$2,$3,$4)',
        [knowledgeId, key, actor.accountId, actor.personId],
      );
      const body = { body: content, note: 'Synthetic bounded second leaf', extraLeaves };
      const source = { sourceRef: 'source:' + key, sourceVersion: '1', sourceHash: 'c'.repeat(64), locator: null, metadata: {} };
      const ref = {
        knowledgeId, semanticVersion: '1.0.0',
        contentHash: hashProfessionalKnowledgeContent(body),
        sourceSetHash: hashProfessionalKnowledgeSourceSet([source]),
      };
      const scope = {
        product: 'V1', sceneCode: 'DIGITAL_USE', scenePackageVersion, stages: ['ASSESSMENT'],
        ageBands: ['ADULT'], applicability: ['technical-match'], exclusions: ['technical-exclusion'],
        riskLevels: ['LOW'], locale: 'zh-CN',
      };
      const { rows: [versionRow] } = await admin.query<{ id: string }>(
        `INSERT INTO professional_knowledge_versions
           (knowledge_id, semantic_version, lifecycle_status, review_state, validity_state, content, content_hash,
            source_set_hash, scope_metadata, locale, created_by_account_id, created_by_person_id)
          VALUES ($1,$2,'CANDIDATE','CURRENT','VALID',$3,$4,$5,$6,'zh-CN',$7,$8) RETURNING id`,
        [knowledgeId, ref.semanticVersion, body, ref.contentHash, ref.sourceSetHash, scope, actor.accountId, actor.personId],
      );
      if (!versionRow) throw new Error('Fixture did not create a Knowledge version');
      const versionId = versionRow.id;
      await admin.query(
        `INSERT INTO professional_knowledge_sources
           (knowledge_version_id,knowledge_revision,ordinal,source_ref,source_version,source_hash,snapshot_metadata)
         VALUES ($1,1,1,$2,'1',$3,'{}')`,
        [versionId, source.sourceRef, source.sourceHash],
      );
      const version = await withProfessionalKnowledgeAdminTransaction(
        fixture.pool, { accountId: actor.accountId, assignmentId },
        (tx) => getProfessionalKnowledgeVersion(tx, versionId),
      );
      if (!version) throw new Error('Fixture Knowledge version is unavailable to its owner');
      const reviewedScope = {
        product: version.scope.product, sceneCode: version.scope.sceneCode,
        scenePackageVersion, stages: version.scope.stages, ageBands: version.scope.ageBands, locale: version.scope.locale,
      };
      const now = Date.now();
      const qualification = {
        status: 'RESOLVED' as const, qualificationRef: 's27-test-only-qualification',
        reviewerIdentity: 's27-test-only-reviewer', reviewerAccountId: actor.accountId, reviewerPersonId: actor.personId,
        scope: reviewedScope, validFrom: new Date(now - 120_000).toISOString(), validTo: new Date(now + 300_000).toISOString(),
      };
      const proof: ProfessionalApprovalProof = {
        ...ref, proofId: 's27-proof-' + crypto.randomUUID(), semanticBindingHash: hashProfessionalKnowledgeApprovalBinding(version),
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
        pool: fixture.pool, accountId: actor.accountId, personId: actor.personId, assignmentId,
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
      expect(release.lifecycleStatus).toBe('PUBLISHED');
      return { ref, versionId, proof, qualification, body, source };
    }

    try {
      const appUrl = databaseUrl('DATABASE_URL');
      const adminUrl = databaseUrl('TEST_ADMIN_DATABASE_URL');
      const migratorUrl = databaseUrl('MIGRATION_DATABASE_URL');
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
      app = await buildApp({ env: { ...process.env, DATABASE_URL: appUrl } });
      await app.ready();
      const priorUrl = process.env['DATABASE_URL'];
      process.env['DATABASE_URL'] = appUrl;
      try {
        fixture = createSafetyFixture({ app, admin, prefix: 'S27ADM_' + crypto.randomUUID() });
      } finally {
        if (priorUrl === undefined) delete process.env['DATABASE_URL'];
        else process.env['DATABASE_URL'] = priorUrl;
      }
      await migrator.connect();
      const owner = await fixture.login('owner');
      const reviewer = await fixture.login('reviewer');
      const familyId = await fixture.createFamily(owner, 'admission');
      const { id: caseId } = await fixture.createCase(owner);
      const publishCompliance = async (version: number, applicability: 'NOT_APPLICABLE' | 'UNKNOWN') => {
        await migrator!.query(
          `SELECT app.publish_compliance_feature_policy($1,'v1',$2,$3,$4,'BASELINE',
            'BASELINE','BASELINE','BASELINE',$5,$6,clock_timestamp() - interval '1 millisecond','migration:slice27-test')`,
          [featureCode, version === 1 ? null : version - 1, version, applicability,
            applicability === 'UNKNOWN' ? null : 'TEST ONLY',
            applicability === 'UNKNOWN' ? null : 'evidence://slice27/technical-admission'],
        );
      };
      await publishCompliance(1, 'NOT_APPLICABLE');
      const targetPersonId = owner.personId;
      await admin.query(
        `INSERT INTO digital_use_assessment_context(case_id,family_id,target_person_id,created_by_person_id)
         VALUES ($1,$2,$3,$4)`, [caseId, familyId, targetPersonId, owner.personId],
      );
      await admin.query(
        `INSERT INTO scene_node_states(family_id,case_id,scene_package_version,node_code,source_node_code,status)
         VALUES ($1,$2,$3,'A1001','A1001','AVAILABLE')`,
        [familyId, caseId, scenePackageVersion],
      );

      const { rows: [assignment] } = await admin.query<{ id: string }>(
        `INSERT INTO staff_assignments (account_id,person_id,capability,scope_type,granted_by_account_id,valid_from)
         VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1,clock_timestamp()-interval '1 minute') RETURNING id`,
        [reviewer.accountId, reviewer.personId],
      );
      if (!assignment) throw new Error('Fixture did not create a Reviewer assignment');
      const assignmentId = assignment.id;
      const eligible = await publishControl(reviewer, assignmentId, 'Synthetic admitted member', Array.from({ length: 23 }, (_, index) => '合成段落 ' + index));
      const excluded = await publishControl(reviewer, assignmentId, 'Synthetic excluded closer member');
      const writer = { accountId: reviewer.accountId, assignmentId };
      const env = {
        DASHSCOPE_API_KEY: 'isolated-fixture-only',
        DASHSCOPE_EMBEDDING_BASE_URL: 'https://s27-fixture.maas.aliyuncs.com',
        EMBEDDING_MODEL_ID: 'qwen3.7-text-embedding',
        EMBEDDING_MODEL_VERSION_OR_REVISION: 's27-fixture',
        EMBEDDING_DENSE_DIMENSION: '2',
        EMBEDDING_OUTPUT_TYPE_DENSE_PARAM: 'dense',
        EMBEDDING_TEXT_TYPE: 'query',
        EMBEDDING_MAX_BATCH_SIZE: '1',
        EMBEDDING_MAX_INPUT_CHARS: '256',
        EMBEDDING_MAX_ATTEMPTS: '2',
        EMBEDDING_TOTAL_BUDGET_MS: '1500',
        EMBEDDING_RETRY_BASE_DELAY_MS: '50',
        EMBEDDING_REQUEST_TIMEOUT_MS: '1000',
      };
      const config = loadEmbeddingRuntimeConfig(env);
      const fingerprint = denseConfigFingerprint(config);
      for (const version of [eligible, excluded]) {
        await withProfessionalKnowledgeAdminTransaction(fixture.pool, writer, tx => persistDenseProjection(tx, {
          versionId: version.versionId, contentHash: version.ref.contentHash, sourceSetHash: version.ref.sourceSetHash,
          configFingerprint: fingerprint, modelId: config.modelId, modelRevision: config.modelVersionOrRevision,
          dimension: config.denseDimension,
        }, deriveKnowledgeChunks(version.body, config.maxInputChars).map((chunk, index) => ({
          ...chunk, vector: [version === excluded ? 0.125 : index + 1, 0], requestId: 's27-fixture', modelEcho: 'PROVIDER_MODEL_ECHO_NOT_AVAILABLE',
          observedResponseEnvelope: 'HTTP_OUTPUT_WRAPPED' as const,
        }))));
      }
      const { rows: exclusionControl } = await admin.query<{ id: string; distance: number; chunkHash: string }>(
        'SELECT id, chunk_hash AS "chunkHash", embedding <-> $2::vector(2) AS distance FROM knowledge_embeddings WHERE knowledge_version_id=$1 ORDER BY id',
        [excluded.versionId, '[0,0]'],
      );
      expect(exclusionControl.length).toBeGreaterThan(0);
      expect(exclusionControl.every(item => item.distance === 0.125)).toBe(true);
      const runtime = fixture.pool;
      const { rows: [databaseRuntime] } = await runtime.query(
        `SELECT current_user AS role, current_setting('server_version_num')::int AS version,
          (SELECT extversion FROM pg_extension WHERE extname='vector') AS vector,
          rolsuper OR rolbypassrls AS elevated FROM pg_roles WHERE rolname=current_user`);
      expect(databaseRuntime).toMatchObject({ role: 'xiaoshuyin_app', vector: '0.8.7', elevated: false });
      expect(Math.floor(databaseRuntime!.version / 10000)).toBe(18);
      const forcedRls = await runtime.query(
        "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid='public.knowledge_embeddings'::regclass",
      );
      expect(forcedRls.rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);

      await withGoldRepository(candidateGold(eligible.ref), async (repository, commitOid) => {
        const artifacts = candidateGold(eligible.ref);
        const gold = projectGoldEvaluationInput(readSyntheticGoldForTechnicalTest({ repository, commitOid, datasetVersion }));
        if (gold.status !== 'PROJECTED') throw new Error(gold.error);
        const [positive, empty] = gold.cases;
        if (!positive || !empty) throw new Error('Gold fixture case inventory is incomplete');
        type Ranked = { id: string; distance: number; eligibleCount: number };
        const cases = [
          { scenario: 'eligible', goldCase: positive, status: 'OK', querySends: 1, rerankSends: 1 },
          { scenario: 'denied', goldCase: positive, status: 'DENIED', querySends: 1, rerankSends: 0 },
          { scenario: 'expired', goldCase: positive, status: 'DENIED', querySends: 1, rerankSends: 0 },
          { scenario: 'partial', goldCase: positive, status: 'INVALID', querySends: 1, rerankSends: 1 },
          { scenario: 'in-flight-revocation', goldCase: positive, status: 'DENIED', querySends: 1, rerankSends: 1 },
          { scenario: 'in-flight-permission-drift', goldCase: positive, status: 'STALE', querySends: 1, rerankSends: 1 },
          { scenario: 'empty', goldCase: empty, status: 'EMPTY', querySends: 0, rerankSends: 0 },
        ] as const;
        for (const scenario of cases) {
          const attemptId = randomUUID();
          const decisions: { fingerprint: string; versions: string[] }[] = [];
          type ProjectedChunk = { id: string; chunkHash: string; pointerHash: string; versionId: string };
          const ranks: { admittedIds: string[]; projection: ProjectedChunk[]; rows: Ranked[] }[] = [];
          const submitted: { id: string; hash: string }[][] = [];
          const returned: Awaited<ReturnType<ReturnType<typeof reranker.createReranker>['rerank']>>[] = [];
          const observedMetrics: object[] = [];
          const oracleMetrics: object[] = [];
          let finalRows: { id: string; rank: number; score: number }[] = [];
          const readPermissions: Parameters<RetrievalDependencies['readRerankPermission']>[1][] = [];
          const permissionReceipts: object[] = [];
          let queryPermissionReads = 0;
          let observedStatus: string;
          let observedReason: string | undefined;
          const queryTransport = vi.fn(async () => ({
            status: 200, retryAfter: null, body: {
              request_id: attemptId, usage: { total_tokens: 1 },
              output: { embeddings: [{ text_index: 0, embedding: [0, 0] }] },
            },
          }));
          const send = vi.fn<typeof fetch>(async (url, init) => {
            expect(String(url)).toBe('https://s27-fixture.cn-test.maas.aliyuncs.com/api/v1/services/rerank/text-rerank/text-rerank');
            const wire = JSON.parse(String(init?.body)) as { input: { query: string; documents: string[] } };
            expect(wire.input.query).toBe(query);
            expect(wire.input.documents.map(hash)).toEqual(submitted[0]!.map(row => row.hash));
            const results = wire.input.documents.map((_, index) => ({
              index: wire.input.documents.length - index - 1, relevance_score: 1 - index / 25,
            }));
            return Response.json({ request_id: attemptId, usage: { total_tokens: 1 },
              output: { results: scenario.scenario === 'partial' ? results.slice(1) : results } });
          });

          const originalAdmission = admission.withDenseRetrievalAdmission;
          const originalReranker = reranker.createReranker;
          const admissionSpy = vi.spyOn(admission, 'withDenseRetrievalAdmission').mockImplementation(
            (input, decide) => originalAdmission(input, async (tx, snapshot) => {
              const identity = snapshot.versions.map(item => [item.knowledgeId, item.semanticVersion, item.contentHash, item.sourceSetHash]);
              const expected = gold.members.map(item => [item.knowledge_id, item.knowledge_version, item.knowledge_content_hash, item.source_set_hash]);
              expect(identity).toEqual(scenario.scenario === 'empty' ? [] : expected);
              decisions.push({ fingerprint: snapshot.authorityFingerprint, versions: snapshot.versions.map(item => item.id) });
              const projection: ProjectedChunk[] = [];
              const actualQuery = tx.query;
              tx.query = new Proxy(actualQuery, { apply(target, client, args) {
                const result = Reflect.apply(target, client, args);
                const sql = typeof args[0] === 'string' ? args[0] : '';
                if (sql.startsWith('SELECT id, chunk_pointer AS pointer,')) {
                  return Promise.resolve(result).then(result => {
                    expect(args[1]).toEqual([eligible.versionId, eligible.ref.contentHash, eligible.ref.sourceSetHash, fingerprint]);
                    for (const { id, chunkHash, pointerHash } of result.rows) {
                      projection.push({ id, chunkHash, pointerHash, versionId: eligible.versionId });
                    }
                    return result;
                  });
                }
                if (!sql.includes('WITH eligible AS MATERIALIZED')) return result;
                return Promise.resolve(result).then(result => {
                  expect(new Set(args[1][0])).toEqual(new Set(projection.map(row => row.id)));
                  ranks.push({ admittedIds: args[1][0], projection: [...projection], rows: result.rows });
                  return result;
                });
              } });
              try {
                return await decide(tx, snapshot);
              } finally {
                tx.query = actualQuery;
              }
            }),
          );
          const rerankSpy = vi.spyOn(reranker, 'createReranker').mockImplementation(options => {
            const port = originalReranker(options);
            return { async rerank(request, assertSendWindow) {
              submitted.push(request.candidates.map(item => ({ id: item.candidateId, hash: hash(item.candidateText) })));
              const result = await port.rerank(request, assertSendWindow);
              returned.push(result);
              return result;
            } };
          });
          const expiry = new Date(Date.now() + 90_000);
          vi.stubEnv('DASHSCOPE_API_KEY', env.DASHSCOPE_API_KEY);
          vi.stubGlobal('fetch', send);
          try {
            const retrieve = (overrides: Partial<CaseBinding> = {}) => runBoundTechnicalCase(gold, {
              datasetName: gold.datasetName, corpusManifestVersion: gold.corpusManifestVersion,
              caseId: scenario.goldCase.case_id, caseHash: scenario.goldCase.case_hash,
              sceneId: 'DIGITAL_USE', packageVersion: scenePackageVersion, query,
              commitOid, datasetVersion, manifestHash: artifacts.manifest.manifest_hash,
              corpusManifestHash: artifacts.corpusManifest.corpus_manifest_hash, ...overrides,
            }, () => retrieveDenseContext({
              pool: runtime, actor: owner, familyId, caseId, targetPersonId, query,
              dependencies: {
                resolveSceneBinding: packageVersion => ({
                  status: 'RESOLVED', sceneCode: 'DIGITAL_USE', scenePackageVersion: packageVersion,
                  refs: scenario.scenario === 'empty' ? [excluded.ref] : [eligible.ref, excluded.ref],
                }),
                async resolveEligibilityFacts() { return { stage: 'ASSESSMENT', ageBand: 'ADULT', locale: 'zh-CN',
                  applicabilityFacts: ['technical-match'], exclusionFacts: [], riskLevel: 'LOW' }; },
                approvalProvider: {
                  async resolve({ knowledgeId }) { return knowledgeId === excluded.ref.knowledgeId
                    ? { status: 'INVALID', reason: 'NOT_FOUND' } : { status: 'RESOLVED', proof: eligible.proof }; },
                  async revalidate() { throw new Error('Unexpected approval operation'); },
                },
                qualificationProvider: { async resolve() { return eligible.qualification; } },
                embedding: { env, transport: { request: queryTransport } },
                async readQueryPermission(_tx, request) {
                  queryPermissionReads++;
                  expect(request.queryHash).toBe(hash(scenario.goldCase.query_text));
                  return { status: 'ALLOWED', request, expiresAt: expiry, permissionRef: 'synthetic-query' };
                },
                reranker: { baseUrl: 'https://s27-fixture.cn-test.maas.aliyuncs.com/api/v1' },
                async readRerankPermission(_tx, request) {
                  readPermissions.push(request);
                  if (scenario.scenario === 'denied' || (scenario.scenario === 'in-flight-revocation' && send.mock.calls.length > 0)) {
                    permissionReceipts.push({ status: 'DENIED' });
                    return { status: 'DENIED' };
                  }
                  const receipt = { status: 'ALLOWED', sourceRightsRef: scenario.scenario === 'in-flight-permission-drift' &&
                    send.mock.calls.length > 0 ? 'synthetic-changed-source-rights' : 'synthetic-source',
                    permissionRef: 'synthetic-rerank', expiresAt: scenario.scenario === 'expired' ? new Date(0) : expiry } as const;
                  permissionReceipts.push({ ...receipt, expiresAt: receipt.expiresAt.toISOString() });
                  return { ...receipt, request };
                },
              },
            }));
            if (scenario.status === 'OK') {
              for (const overrides of [{ commitOid: 'wrong' }, { corpusManifestHash: 'wrong' }, { caseHash: 'wrong' },
                { sceneId: 'wrong' }, { query: 'wrong' }]) {
                expect(() => retrieve(overrides)).toThrow('GOLD_CASE_BINDING_MISMATCH');
              }
              expect(decisions).toHaveLength(0);
              expect(queryTransport).not.toHaveBeenCalled();
              expect(send).not.toHaveBeenCalled();
              const result = await retrieve();
              observedStatus = result.status;
              if (result.status !== 'OK') throw new Error('C technical attempt did not release results');
              const [rank] = ranks;
              expect(rank!.admittedIds.every(id => !exclusionControl.some(probe => probe.id === id))).toBe(true);
              const [permission] = readPermissions;
              const [returnValue] = returned;
              expect(returnValue!.providerRequestId).toBe(attemptId);
              expect(readPermissions).toEqual([permission, permission]);
              expect(ranks).toHaveLength(1);
              finalRows = result.candidates.map(row => ({ id: row.id, rank: row.rerankRank, score: row.rerankScore }));
              expect(rank!.admittedIds).toHaveLength(deriveKnowledgeChunks(eligible.body, config.maxInputChars).length);
              expect(rank!.admittedIds).toEqual(expect.arrayContaining(rank!.rows.map(row => row.id)));
              expect(rank!.rows.every(row => row.distance > 0.125)).toBe(true);
              expect(permission!.candidates.map(row => row.id)).toEqual(rank!.rows.map(row => row.id));
              for (const candidate of permission!.candidates) {
                expect(candidate).toMatchObject({ versionId: eligible.versionId, semanticVersion: eligible.ref.semanticVersion,
                  sourceSetHash: eligible.ref.sourceSetHash, contentHash: eligible.ref.contentHash });
                expect(submitted[0]!.find(item => item.id === candidate.id)?.hash).toBe(candidate.chunkHash);
              }
              expect(submitted[0]!.map(row => row.id)).toEqual(rank!.rows.map(row => row.id));
              expect(returnValue!.results).toHaveLength(submitted[0]!.length);
              expect(result.candidates.map(row => row.id)).toEqual(returnValue!.results.slice(0, 5).map(row => row.candidateId));
              const positives = positive.expected_relevant.map(label => ({
                knowledgeId: label.knowledge_id, version: label.knowledge_version, grade: label.gain,
              }));
              const labels: CaseLabels = { kind: 'POSITIVE', caseId: positive.case_id, dimensions: positive.evaluation_dimensions,
                judgedCorpus: gold.members.map(item => ({ knowledgeId: item.knowledge_id, version: item.knowledge_version })), positives };
              const row = (chunkId: string, rank: number, score: number): RawChunk => {
                expect(permission!.candidates.find(item => item.id === chunkId)?.versionId).toBe(eligible.versionId);
                return { chunkId, rank, score, knowledgeId: eligible.ref.knowledgeId, version: eligible.ref.semanticVersion };
              };
              const pre = rank!.rows.map((item, index) => row(item.id, index + 1, item.distance));
              const final = result.candidates.map(item => row(item.id, item.rerankRank, item.rerankScore));
              expect(final.map(item => [item.chunkId, item.rank, item.score])).toEqual(
                returnValue!.results.slice(0, 5).map(item => [item.candidateId, item.rank, item.score]));
              for (const cutoff of [1, 2] as const) {
                const common = { status: 'OBSERVED', attemptId, complete: true, eligibleCoverage: 'VERIFIED' } as const;
                const before = scoreStage(labels, { ...common, stage: 'PRE', rawCap: 20, chunks: pre }, cutoff);
                const after = scoreStage(labels, { ...common, stage: 'FINAL', rawCap: 5, chunks: final }, cutoff);
                for (const [score, rows] of [[before, pre], [after, final]] as const) {
                  const { recall, ndcg, reciprocalRank } = referenceMetrics(rows, positives, cutoff);
                  expect(score).toMatchObject({ status: 'MEASURED', quality: { recall, ndcg, reciprocalRank } });
                  if (score.status !== 'MEASURED') throw new Error('Missing verified C metric');
                  observedMetrics.push({ stage: score.stage, cutoff, ...score.quality });
                  oracleMetrics.push({ stage: score.stage, cutoff, recall, ndcg, reciprocalRank });
                }
                expect(compareStages(before, after, true)).toMatchObject({ status: 'MEASURED', attemptId });
                const { recall, ndcg, reciprocalRank } = referenceMetrics(final, positives, cutoff);
                expect(summarizeStage([labels], labels.dimensions, [after], 'FINAL', cutoff).overall)
                  .toMatchObject({ state: 'COMPLETE', measuredCount: 1, mean: { recall, ndcg, reciprocalRank } });
              }
            } else if (scenario.status === 'EMPTY') {
              const result = await retrieve();
              observedStatus = result.status;
              expect(result.status).toBe('EMPTY');
              expect(ranks).toHaveLength(0);
              expect(scoreStage({
                kind: 'EXPECTED_EMPTY', caseId: empty.case_id, dimensions: empty.evaluation_dimensions,
                judgedCorpus: gold.members.map(item => ({ knowledgeId: item.knowledge_id, version: item.knowledge_version })),
              }, { stage: 'FINAL', status: 'OBSERVED', attemptId, rawCap: 5, chunks: [], complete: true,
                eligibleCoverage: 'VERIFIED', emptySource: 'EMPTY_ADMITTED_SET' }, 2))
                .toMatchObject({ status: 'NOT_APPLICABLE', emptyOutcome: 'VERIFIED_CORRECT' });
            } else {
              try {
                await retrieve();
                throw new Error('A blocked technical attempt unexpectedly resolved');
              } catch (error) {
                if (!(error instanceof Error) || !('code' in error) || typeof error.code !== 'string') throw error;
                observedStatus = error.code;
                observedReason = error.message;
              }
              expect(returned).toHaveLength(scenario.scenario.startsWith('in-flight-') ? 1 : 0);
            }
            expect(observedStatus).toBe(scenario.status);
            expect(decisions.length).toBeGreaterThan(0);
            expect(queryTransport).toHaveBeenCalledTimes(scenario.querySends);
            expect(send).toHaveBeenCalledTimes(scenario.rerankSends);
            expect(submitted).toHaveLength(scenario.rerankSends);
            technicalEvidence.push({
              route: 'C', caseId: scenario.goldCase.case_id, caseHash: scenario.goldCase.case_hash, attemptId,
              releaseCommitOid: commitOid, datasetVersion, manifestHash: artifacts.manifest.manifest_hash,
              corpusManifestHash: artifacts.corpusManifest.corpus_manifest_hash, scenario: scenario.scenario,
              status: observedStatus, ...(observedReason ? { reason: observedReason } : {}), exclusionControl, decisions, ranks,
              permissions: readPermissions, permissionReceipts, queryPermissionReads, submitted,
              returned: returned.map(response => response.results), finalRows, querySends: queryTransport.mock.calls.length,
              rerankSends: send.mock.calls.length, observedMetrics, oracleMetrics,
              source: { ref: eligible.source.sourceRef, version: eligible.source.sourceVersion, hash: eligible.source.sourceHash },
            });
            if (scenario.status === 'OK') {
              const identityRows = ranks[0]!.projection;
              const identities = new Map(identityRows.map(item => [item.id, {
                chunk: item.id, knowledge: eligible.ref.knowledgeId, version: eligible.ref.semanticVersion,
                source: eligible.ref.sourceSetHash, content: eligible.ref.contentHash,
              }]));
              const pre = ranks[0]!.rows.map((item, index) => ({
                identity: identities.get(item.id)!, score: item.distance, rank: index + 1,
              }));
              const fullResponse = returned[0]!.results.map(item => ({
                identity: identities.get(item.candidateId)!, rank: item.rank, score: item.score,
              }));
              const denied = exclusionControl.map(item => ({
                chunk: item.id, knowledge: excluded.ref.knowledgeId, version: excluded.ref.semanticVersion,
                source: excluded.ref.sourceSetHash, content: excluded.ref.contentHash,
              }));
              const probes = denied.map((identity, index) => ({
                identity, dimension: 'excluded-approval-proof',
                outranksBoundary: exclusionControl[index]!.distance < ranks[0]!.rows[0]!.distance,
                evidence: hashGoldPayload(exclusionControl[index]),
              }));
              const time = Date.now();
              const binding = {
                run: commitOid, protocol: 'slice27-v06', suiteVersion: '1', dataset: artifacts.manifest.manifest_hash,
                corpus: artifacts.corpusManifest.corpus_manifest_hash, authority: decisions[0]!.fingerprint,
                policyRef: 'nonpersonal-technical-only', environment: 'isolated-pg18',
              };
              const cell = { ...binding, caseId: positive.case_id, caseVersion: positive.case_hash, inputRef: hash(query),
                route: 'C', config: fingerprint, slot: 'eligible' } as const;
              const attempt = { ...cell, attempt: attemptId, evidence: hashGoldPayload(technicalEvidence.at(-1)) };
              const admitted = [...identities.values()];
              const observation = assessSyntheticObservations({
                scope: 'SYNTHETIC_MECHANICS', binding,
                configs: {
                  A: { version: 'unexecuted-a', branches: { dense: 3, sparse: 3 }, submitCap: 4, finalCap: 2 },
                  B: { version: 'unexecuted-b', branches: { dense: 20, lexical: 20 }, submitCap: 20, finalCap: 5 },
                  C: { version: fingerprint, branches: { dense: 20 }, submitCap: 20, finalCap: 5 },
                },
                cases: [{
                  caseId: cell.caseId, caseVersion: cell.caseVersion, inputRef: cell.inputRef, label: 'POSITIVE',
                  requirements: ['FR-004', 'FR-005', 'FR-006', 'FR-010'],
                  sceneNodes: ['A1001'], scenario: 'technical-owner-admission', expectedRef: positive.case_hash,
                  forbiddenRef: 'owner-excluded-review-proof', corpus: [...admitted, ...denied], hardDenied: denied, expectedAdmitted: admitted,
                  forbidden: [], requiredProbes: probes.map(({ identity, dimension }) => ({ identity, dimension })),
                }],
                cutoffs: [1, 2], slots: ['eligible'], startedAt: time, asOf: time, current: [cell], policy: undefined,
                observations: [{
                  ...attempt, observedAt: time, status: 'COMPLETED', eligibilityCoverage: 'VERIFIED', feasibility: undefined,
                  branches: [{ ...attempt, name: 'dense', admitted, probes, rows: pre }],
                  stages: [
                    { ...attempt, name: 'pre', rows: pre }, { ...attempt, name: 'submitted', rows: submitted[0]!.map((item, index) => ({
                      identity: identities.get(item.id)!, rank: index + 1, score: ranks[0]!.rows[index]!.distance,
                    })) },
                    { ...attempt, name: 'returned', rows: fullResponse },
                    { ...attempt, name: 'final', rows: finalRows.map(item => ({ identity: identities.get(item.id)!, rank: item.rank, score: item.score })) },
                  ],
                  egress: { ...attempt, permission: 'VERIFIED', submittedUnder: binding.authority, returnedUnder: binding.authority,
                    physicalSends: send.mock.calls.length, sendsAfterRevocation: 0 },
                }],
              });
              expect(observation).toMatchObject({ inventory: 'VALID', comparison: 'INCOMPLETE' });
              expect(observation.cells.find(item => item.route === 'C')).toMatchObject({ status: 'COMPLETED', attempt: attemptId });
              const identity = { caseId: cell.caseId, route: cell.route, attemptId, evidence: attempt.evidence };
              promptfooProjection = { actual: { ...identity, metrics: observedMetrics }, expected: { ...identity, metrics: oracleMetrics } };
            }
          } finally {
            admissionSpy.mockRestore();
            rerankSpy.mockRestore();
            vi.unstubAllGlobals();
            vi.unstubAllEnvs();
          }
        }
      });
    } finally {
      try {
        const closures = await Promise.allSettled([migrator?.end(), fixture?.close(), admin?.end(), app?.close()]);
        const errors = closures.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
        if (errors.length > 0) throw new AggregateError(errors, 'Slice 27 fixture connections did not close');
        if (created) {
          await vi.waitFor(async () => {
            expect((await control.query('SELECT 1 FROM pg_stat_activity WHERE datname = $1', [database])).rowCount).toBe(0);
          });
          await control.query(`DROP DATABASE "${database}"`);
        }
      } finally {
        await control.end();
      }
    }
    const receipt = process.env.SLICE27_TECHNICAL_RECEIPT;
    if (receipt) {
      expect(technicalEvidence).toHaveLength(7);
      expect(promptfooProjection).toBeDefined();
      writeFileSync(receipt, JSON.stringify({ scope: 'NONPERSONAL_TECHNICAL', formalGold: 'BLOCKED_EXTERNAL',
        attempts: technicalEvidence, promptfooProjection }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    }
}, 90_000);
