import { createHash, randomUUID } from 'node:crypto';
import { Client, Pool, type PoolClient } from 'pg';
import { buildApp } from '../../../apps/server/api/src/app.js';
import { retrieveDenseSparseHybrid, type HybridInput, type PermissionRequest, type PermissionReceipt }
  from '../../../apps/server/api/src/ai/dense-sparse-hybrid-retrieval/retrieval.js';
import * as denseRetrieval from '../../../apps/server/api/src/ai/dense-retrieval/index.js';
import { retrieveDenseContext } from '../../../apps/server/api/src/ai/dense-retrieval/index.js';
import { retrieveLexicalHybridContext } from '../../../apps/server/api/src/ai/lexical-hybrid-retrieval/index.js';
import * as embedding from '../../../apps/server/api/src/ai/embedding/index.js';
import * as admission from '../../../apps/server/api/src/ai/dense-retrieval/admission.js';
import * as reranker from '../../../apps/server/api/src/ai/reranker/index.js';
import { denseConfigFingerprint, deriveKnowledgeChunks } from '../../../apps/server/api/src/ai/dense-retrieval/projection.js';
import { persistDenseProjection } from '../../../apps/server/api/src/ai/dense-retrieval/repository.js';
import { createEmbeddingProvider, loadEmbeddingRuntimeConfig } from '../../../apps/server/api/src/ai/embedding/index.js';
import { withProfessionalKnowledgeAdminTransaction } from '../../../apps/server/api/src/db/tx.js';
import { releaseKnowledgeVersion } from '../../../apps/server/api/src/services/professional-knowledge.js';
import { getProfessionalKnowledgeVersion, hashProfessionalKnowledgeApprovalBinding,
  hashProfessionalKnowledgeContent, hashProfessionalKnowledgeSourceSet, type ProfessionalApprovalProof } from '@xiaoshuyin/domain';
import { createAdminPool } from '../../setup/db.js';
import { createSafetyFixture } from '../../setup/safety.js';
import { hashGoldPayload, type GoldImpactObservation } from '../../../packages/contracts/src/professional-retrieval-gold.ts';
import { compareStages, scoreStage, summarizeStage, type CaseLabels, type RawChunk } from '../../helpers/professional-retrieval-evaluation/metrics.js';
import { assessSyntheticObservations } from '../../helpers/professional-retrieval-evaluation/observations.js';
import { referenceHybridFusion, referenceMetrics } from './oracle.js';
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
type CandidateBOperations = Parameters<typeof denseRetrieval.retrieveCandidateBContext>[0]['candidateB'];
type CandidateBSelectionView = Parameters<CandidateBOperations['select']>[1];
type LexicalRank = { chunk_id: string; score: number };
type QueryTransport = NonNullable<NonNullable<Parameters<typeof embedding.createEmbeddingProvider>[1]>['transport']>;
type DenseReleaseCandidate = Extract<Awaited<ReturnType<typeof retrieveDenseContext>>, { status: 'OK' }>['candidates'][number];
type DenseReleaseIdentity = Pick<DenseReleaseCandidate, 'id' | 'knowledgeId' | 'versionId' | 'semanticVersion' |
  'revision' | 'sourceSetHash' | 'sources' | 'contentHash' | 'pointerHash' | 'chunkHash'>;
type DenseReleaseRow = DenseReleaseIdentity & { rank: number; score: number };
type DenseReleaseCandidateEvidence = DenseReleaseIdentity & Pick<DenseReleaseCandidate, 'rerankRank' | 'rerankScore'>;

function captureDenseRelease(
  candidates: readonly DenseReleaseCandidateEvidence[],
  expected: readonly DenseReleaseRow[],
) {
  const rows = candidates.map(({
    id, knowledgeId, versionId, semanticVersion, revision, sourceSetHash, sources, contentHash, pointerHash, chunkHash,
    rerankRank, rerankScore,
  }) => ({
    id, knowledgeId, versionId, semanticVersion, revision, sourceSetHash, sources, contentHash, pointerHash, chunkHash,
    rank: rerankRank, score: rerankScore,
  }));
  expect(rows).toEqual(expected);
  return rows;
}

const releaseIdentityFixture = {
  id: 'chunk', knowledgeId: 'knowledge', versionId: 'version-id', semanticVersion: '1.0.0',
  revision: 2, sourceSetHash: 'source-set', contentHash: 'content', pointerHash: 'pointer', chunkHash: 'chunk-hash',
  sources: [{ sourceRef: 'source', sourceVersion: '1', sourceHash: 'source-hash', locator: null }],
} satisfies DenseReleaseIdentity;
const finalIdentityMutations = [
  ['Knowledge ID', { knowledgeId: 'other-knowledge' }],
  ['version ID', { versionId: 'other-version-id' }],
  ['semantic version', { semanticVersion: '2.0.0' }],
  ['source-set hash', { sourceSetHash: 'other-source-set' }],
  ['source lineage', { sources: [{ ...releaseIdentityFixture.sources[0]!, sourceHash: 'other-source' }] }],
  ['content hash', { contentHash: 'other-content' }],
  ['chunk hash', { chunkHash: 'other-chunk-hash' }],
] satisfies readonly (readonly [string, Partial<DenseReleaseIdentity>])[];

test.each((['B', 'C'] as const).flatMap(route =>
  finalIdentityMutations.map(([field, mutation]) => ({ route, field, mutation })),
))('rejects $route final release with changed $field and unchanged rank, score and ID', ({ mutation }) => {
  const expected = { ...releaseIdentityFixture, rank: 1, score: 0.9 };
  const candidate = { ...releaseIdentityFixture, rerankRank: 1, rerankScore: 0.9 };
  expect(() => captureDenseRelease([candidate], [expected])).not.toThrow();
  expect(() => captureDenseRelease([{ ...candidate, ...mutation }], [expected])).toThrow();
});

const candidateBDictionary = {
  dictionarySetting: 'jieba_user,xiaoshuyin_022_test',
  dictionarySha256: '8e46659d808a38fec075eafcaf0b16d049e0b8fe474208f44b6be2222f9f0343',
} as const;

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

test.each([{ route: 'C', title: 'C and opt-in B' }, { route: 'A', title: 'A' }] as const)(
  'binds owner-authorized $title retrieval to the technical Gold case and independent metrics', async ({ route }) => {
    const verifyB = route === 'C' && process.env.SLICE27_CANDIDATE_B_VERIFY === '1';
    const routes = verifyB ? ['C', 'B'] as const : ['C'] as const;
    if (verifyB) expect(process.env.SLICE27_CANDIDATE_B_DICTIONARY_SHA256).toBe(candidateBDictionary.dictionarySha256);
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
    const assessedCandidateB: object[] = [];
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
      note = 'Synthetic bounded second leaf',
    ) {
      if (!admin || !fixture) throw new Error('Admission fixture is unavailable');
      const key = 's27-admission-' + crypto.randomUUID();
      const knowledgeId = 'a' + crypto.randomUUID().slice(1);
      await admin.query(
        'INSERT INTO professional_knowledge_items (id, knowledge_key, created_by_account_id, created_by_person_id) VALUES ($1,$2,$3,$4)',
        [knowledgeId, key, actor.accountId, actor.personId],
      );
      const body = { body: content, note, extraLeaves };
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
      if (route === 'A') {
        const admitted = await publishControl(reviewer, assignmentId, 'Synthetic admitted A', ['A-one', 'A-two', 'A-three', 'A-four', 'A-five']);
        const denied = await publishControl(reviewer, assignmentId, 'Synthetic excluded A');
        technicalEvidence.push(...await observeCandidateA(fixture.pool, admin, {
          actor: { accountId: owner.accountId, personId: owner.personId }, familyId, caseId, targetPersonId,
        }, admitted, denied, assignmentId));
      } else {
        const eligible = await publishControl(reviewer, assignmentId, 'Synthetic admitted member',
          Array.from({ length: 23 }, (_, index) => verifyB && (index === 0 || index >= 20)
            ? query + ' ' + index : '合成段落 ' + index));
        const excludedBody = verifyB ? [query, query, query].join(' ') : 'Synthetic excluded closer member';
        const excluded = await publishControl(reviewer, assignmentId, excludedBody, [], verifyB ? excludedBody : undefined);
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

        const lexicalSubstrate = verifyB ? (await runtime.query(
          `SELECT (SELECT extversion FROM pg_extension WHERE extname = 'pg_jieba') AS jieba,
            current_setting('pg_jieba.user_dict', true) AS dictionary,
            tsvector_to_array(to_tsvector('public.jiebacfg', '手机使用合约')) AS terms,
            ts_rank_cd(to_tsvector('public.jiebacfg', $1), plainto_tsquery('public.jiebacfg', $2), 0) AS "excludedScore"`,
          [excludedBody, query],
        )).rows[0] : undefined;
        if (verifyB) {
          expect(lexicalSubstrate).toMatchObject({ jieba: '1.1.1', dictionary: candidateBDictionary.dictionarySetting, terms: ['手机使用合约'] });
          expect(exclusionControl.every(row => row.chunkHash === hash(excludedBody))).toBe(true);
        }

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
          const routeCases = routes.flatMap(route => [
            ...cases.map(scenario => ({ ...scenario, route })),
            ...(route === 'B' ? [
              { route, scenario: 'wrong-dictionary', goldCase: positive, status: 'BLOCKED', querySends: 0, rerankSends: 0 },
              { route, scenario: 'foreign-rerank-index', goldCase: positive, status: 'INVALID', querySends: 1, rerankSends: 1 },
            ] as const : []),
          ]);
          for (const scenario of routeCases) {
            const route = scenario.route;
            const attemptId = randomUUID();
            const decisions: { fingerprint: string; versions: string[] }[] = [];
            const ranks: { transaction: number; admittedIds: string[]; projection: DenseReleaseIdentity[]; rows: Ranked[] }[] = [];
            const submitted: { id: string; hash: string }[][] = [];
            const returned: Awaited<ReturnType<ReturnType<typeof reranker.createReranker>['rerank']>>[] = [];
            const observedMetrics: object[] = [];
            const oracleMetrics: object[] = [];
            let finalRows: DenseReleaseRow[] = [];
            const readPermissions: Parameters<RetrievalDependencies['readRerankPermission']>[1][] = [];
            const permissionReceipts: object[] = [];
            const queryPermissionRequests: Parameters<RetrievalDependencies['readQueryPermission']>[1][] = [];
            const selections: {
              ownerAttemptId: string;
              corpus: Omit<CandidateBSelectionView['corpus'][number], 'text'>[];
              denseRanks: CandidateBSelectionView['denseRanking'];
              fusedIds: readonly string[];
            }[] = [];
            const lexicalRanks: { transaction: number; admittedIds: string[]; matchingCount: number; rows: LexicalRank[] }[] = [];
            const queryWire: { endpointHash: string; bodyHash: string }[] = [];
            const rerankWire: { endpointHash: string; bodyHash: string }[] = [];
            let preRanks: { id: string; score: number }[] = [];
            let queryCalls = 0;
            let observedStatus: string;
            let observedReason: string | undefined;
            const queryTransport = vi.fn<QueryTransport['request']>(async request => {
              expect(request.url).toBe(config.endpointUrl);
              expect(request.body).toMatchObject({ model: config.modelId, input: { texts: [scenario.goldCase.query_text] },
                parameters: { dimension: config.denseDimension, text_type: 'query' } });
              queryWire.push({ endpointHash: hash(request.url), bodyHash: hashGoldPayload(request.body) });
              return { status: 200, retryAfter: null, body: {
                request_id: attemptId, usage: { total_tokens: 1 },
                output: { embeddings: [{ text_index: 0, embedding: [0, 0] }] },
              } };
            });
            const send = vi.fn<typeof fetch>(async (url, init) => {
              expect(String(url)).toBe('https://s27-fixture.cn-test.maas.aliyuncs.com/api/v1/services/rerank/text-rerank/text-rerank');
              rerankWire.push({ endpointHash: hash(String(url)), bodyHash: hash(String(init?.body)) });
              const wire = JSON.parse(String(init?.body)) as { input: { query: string; documents: string[] } };
              expect(wire.input.query).toBe(query);
              expect(wire.input.documents.map(hash)).toEqual(submitted[0]!.map(row => row.hash));
              const results = wire.input.documents.map((_, index) => ({
                index: wire.input.documents.length - index - 1, relevance_score: 1 - index / 25,
              }));
              return Response.json({ request_id: attemptId, usage: { total_tokens: 1 },
                output: { results: scenario.scenario === 'partial' ? results.slice(1)
                  : scenario.scenario === 'foreign-rerank-index' ? [{ ...results[0], index: results.length }, ...results.slice(1)]
                  : results } });
            });

            const originalAdmission = admission.withDenseRetrievalAdmission;
            const originalReranker = reranker.createReranker;
            const originalEmbedding = embedding.createEmbeddingProvider;
            const originalCandidateB = denseRetrieval.retrieveCandidateBContext;
            const candidateBSpy = route === 'B' ? vi.spyOn(denseRetrieval, 'retrieveCandidateBContext').mockImplementation(
              input => originalCandidateB({
                ...input, candidateB: {
                  get config() { return input.candidateB.config; },
                  readLexicalBinding: input.candidateB.readLexicalBinding,
                  async select(db, view) {
                    expect(view.query).toBe(scenario.goldCase.query_text);
                    const selected = await input.candidateB.select(db, view);
                    expect(selected.attemptId).toBe(view.attemptId);
                    selections.push({ ownerAttemptId: view.attemptId,
                      corpus: view.corpus.map(({ text: _text, ...identity }) => identity),
                      denseRanks: view.denseRanking, fusedIds: selected.ids });
                    return selected;
                  },
                },
              }),
            ) : undefined;
            const embeddingSpy = vi.spyOn(embedding, 'createEmbeddingProvider').mockImplementation(
              (...args) => {
                const port = originalEmbedding(...args);
                return { embed(request, signal) {
                  expect(request.items).toEqual([scenario.goldCase.query_text]);
                  queryCalls++;
                  return port.embed(request, signal);
                } };
              },
            );
            const admissionSpy = vi.spyOn(admission, 'withDenseRetrievalAdmission').mockImplementation(
              (input, decide) => originalAdmission(input, async (tx, snapshot) => {
                const identity = snapshot.versions.map(item => [item.knowledgeId, item.semanticVersion, item.contentHash, item.sourceSetHash]);
                const expected = gold.members.map(item => [item.knowledge_id, item.knowledge_version, item.knowledge_content_hash, item.source_set_hash]);
                expect(identity).toEqual(scenario.scenario === 'empty' ? [] : expected);
                const transaction = decisions.length + 1;
                decisions.push({ fingerprint: snapshot.authorityFingerprint, versions: snapshot.versions.map(item => item.id) });
                const projection: DenseReleaseIdentity[] = [];
                const actualQuery = tx.query;
                tx.query = new Proxy(actualQuery, { apply(target, client, args) {
                  const result = Reflect.apply(target, client, args);
                  const sql = typeof args[0] === 'string' ? args[0] : '';
                  if (sql.startsWith('SELECT id, chunk_pointer AS pointer,')) {
                    return Promise.resolve(result).then(result => {
                      const [versionId, contentHash, sourceSetHash, embeddingFingerprint] = args[1];
                      const version = snapshot.versions.find(item => item.id === versionId);
                      if (!version) throw new Error('Projection read lacks its same-transaction owner version');
                      expect([contentHash, sourceSetHash, embeddingFingerprint])
                        .toEqual([version.contentHash, version.sourceSetHash, fingerprint]);
                      const { knowledgeId, semanticVersion, revision } = version;
                      const sources = version.sources.map(({ sourceRef, sourceVersion, sourceHash, locator }) =>
                        ({ sourceRef, sourceVersion, sourceHash, locator }));
                      for (const { id, chunkHash, pointerHash } of result.rows) {
                        projection.push({ id, chunkHash, pointerHash, versionId, knowledgeId, semanticVersion, revision,
                          contentHash, sourceSetHash, sources });
                      }
                      return result;
                    });
                  }
                  if (route === 'B' && sql.includes('WITH admitted AS MATERIALIZED') && sql.includes('ts_rank_cd(document, query, 0)')) {
                    return Promise.resolve(result).then(async result => {
                      const [admittedIds, admittedTexts, lexicalQuery, cap] = args[1];
                      expect(lexicalQuery).toBe(scenario.goldCase.query_text);
                      expect(cap).toBe(20);
                      const { rows: [count] } = await Reflect.apply(target, client, [
                        `SELECT count(*)::int AS "matchingCount" FROM unnest($1::text[]) AS admitted(chunk_text)
                          WHERE to_tsvector('public.jiebacfg'::regconfig, chunk_text) @@
                            plainto_tsquery('public.jiebacfg'::regconfig, $2)`,
                        [admittedTexts, lexicalQuery],
                      ]);
                      if (!count || !Number.isInteger(count.matchingCount)) throw new Error('Missing lexical match count');
                      expect(result.rows).toHaveLength(Math.min(cap, count.matchingCount));
                      lexicalRanks.push({ transaction, admittedIds: [...admittedIds], matchingCount: count.matchingCount, rows: result.rows });
                      return result;
                    });
                  }
                  if (!sql.includes('WITH eligible AS MATERIALIZED')) return result;
                  return Promise.resolve(result).then(result => {
                    expect(new Set(args[1][0])).toEqual(new Set(projection.map(row => row.id)));
                    ranks.push({ transaction, admittedIds: args[1][0], projection: [...projection], rows: result.rows });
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
              }, () => {
                const input: Parameters<typeof retrieveDenseContext>[0] = {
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
                    queryPermissionRequests.push(request);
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
                };
                const lexicalBinding = scenario.scenario === 'wrong-dictionary'
                  ? { ...candidateBDictionary, dictionarySetting: 'jieba_user' } : candidateBDictionary;
                return route === 'B' ? retrieveLexicalHybridContext({ ...input, lexicalBinding }) : retrieveDenseContext(input);
              });
              if (scenario.status === 'OK') {
                for (const overrides of [{ commitOid: 'wrong' }, { corpusManifestHash: 'wrong' }, { caseHash: 'wrong' },
                  { sceneId: 'wrong' }, { query: 'wrong' }]) {
                  expect(() => retrieve(overrides)).toThrow('GOLD_CASE_BINDING_MISMATCH');
                }
                expect(decisions).toHaveLength(0);
                expect(queryTransport).not.toHaveBeenCalled();
                expect(send).not.toHaveBeenCalled();
                const result = await retrieve();
                if (route === 'B') expect(readPermissions[0]).toMatchObject({ candidateB: { route: 'B' } });
                observedStatus = result.status;
                if (result.status !== 'OK') throw new Error(route + ' technical attempt did not release results');
                const [rank] = ranks;
                expect(rank!.admittedIds.every(id => !exclusionControl.some(probe => probe.id === id))).toBe(true);
                const [permission] = readPermissions;
                const [returnValue] = returned;
                expect(returnValue!.providerRequestId).toBe(attemptId);
                expect(readPermissions).toEqual([permission, permission]);
                expect(ranks).toHaveLength(1);
                expect(rank!.admittedIds).toHaveLength(deriveKnowledgeChunks(eligible.body, config.maxInputChars).length);
                expect(rank!.admittedIds).toEqual(expect.arrayContaining(rank!.rows.map(row => row.id)));
                expect(rank!.rows.every(row => row.distance > 0.125)).toBe(true);
                if (route === 'B') {
                  const [selection] = selections;
                  const [lexical] = lexicalRanks;
                  expect(selections).toHaveLength(1);
                  expect(lexicalRanks).toHaveLength(1);
                  expect(selection!.denseRanks.map(row => [row.id, row.distance]))
                    .toEqual(rank!.rows.map(row => [row.id, row.distance]));
                  expect(lexical!.transaction).toBe(rank!.transaction);
                  expect(lexical!.admittedIds).toEqual(selection!.corpus.map(row => row.id));
                  expect(new Set(lexical!.admittedIds)).toEqual(new Set(rank!.admittedIds));
                  expect(selection!.corpus).toHaveLength(rank!.projection.length);
                  for (const chunk of selection!.corpus) {
                    const projected = rank!.projection.find(row => row.id === chunk.id);
                    expect(chunk).toMatchObject({ ...projected, knowledgeId: eligible.ref.knowledgeId,
                      semanticVersion: eligible.ref.semanticVersion, contentHash: eligible.ref.contentHash,
                      sourceSetHash: eligible.ref.sourceSetHash, sources: [expect.objectContaining({
                        sourceRef: eligible.source.sourceRef, sourceVersion: eligible.source.sourceVersion, sourceHash: eligible.source.sourceHash,
                      })] });
                    expect(projected).toBeDefined();
                  }
                  expect(permission!.candidateB).toMatchObject({ route: 'B', attemptId: selection!.ownerAttemptId });
                  expect(queryPermissionRequests.every(request => request.candidateB?.attemptId === selection!.ownerAttemptId &&
                    request.corpusFingerprint === permission!.corpusFingerprint)).toBe(true);
                  expect(queryPermissionRequests.length).toBeGreaterThan(0);
                  expect(lexical!.rows.length).toBeGreaterThan(0);
                  expect(lexical!.rows).toEqual([...lexical!.rows].sort((left, right) =>
                    right.score - left.score || Buffer.compare(Buffer.from(left.chunk_id), Buffer.from(right.chunk_id))));
                  expect(lexical!.rows.every(row => row.score < lexicalSubstrate!.excludedScore)).toBe(true);
                  const reference = referenceHybridFusion('B',
                    rank!.rows.map(({ id, distance: score }) => ({ id, score })),
                    lexical!.rows.map(({ chunk_id: id, score }) => ({ id, score })), 20);
                  expect(selection!.fusedIds).toEqual(reference.map(row => row.id));
                  expect(lexical!.rows.some(row => selection!.fusedIds.includes(row.chunk_id) &&
                    !rank!.rows.some(denseRow => denseRow.id === row.chunk_id))).toBe(true);
                  preRanks = selection!.fusedIds.map((id, index) => ({ id, score: reference[index]!.score }));
                } else {
                  preRanks = rank!.rows.map(row => ({ id: row.id, score: row.distance }));
                }
                expect(permission!.candidates.map(row => row.id)).toEqual(preRanks.map(row => row.id));
                const rankedProjection = new Map(rank!.projection.map(item => [item.id, item]));
                for (const candidate of permission!.candidates) {
                  const projected = rankedProjection.get(candidate.id);
                  if (!projected) throw new Error('Authorized chunk is missing from the same-round projection');
                  expect(projected).toMatchObject(candidate);
                  expect(submitted[0]!.find(item => item.id === candidate.id)?.hash).toBe(candidate.chunkHash);
                }
                expect(submitted[0]!.map(row => row.id)).toEqual(preRanks.map(row => row.id));
                expect(returnValue!.results).toHaveLength(submitted[0]!.length);
                finalRows = captureDenseRelease(result.candidates, returnValue!.results.slice(0, 5).map(({ candidateId, rank, score }) => {
                  const projected = rankedProjection.get(candidateId);
                  if (!projected || !gold.members.some(member =>
                    member.knowledge_id === projected.knowledgeId && member.knowledge_version === projected.semanticVersion &&
                    member.knowledge_content_hash === projected.contentHash && member.source_set_hash === projected.sourceSetHash)) {
                    throw new Error('Released chunk is missing its exact Gold member binding');
                  }
                  return { ...projected, rank, score };
                }));
                const positives = positive.expected_relevant.map(label => ({
                  knowledgeId: label.knowledge_id, version: label.knowledge_version, grade: label.gain,
                }));
                const labels: CaseLabels = { kind: 'POSITIVE', caseId: positive.case_id, dimensions: positive.evaluation_dimensions,
                  judgedCorpus: gold.members.map(item => ({ knowledgeId: item.knowledge_id, version: item.knowledge_version })), positives };
                const pre: RawChunk[] = preRanks.map(({ id, score }, index) => {
                  const { knowledgeId, semanticVersion } = rankedProjection.get(id)!;
                  return { chunkId: id, rank: index + 1, score, knowledgeId, version: semanticVersion };
                });
                const final: RawChunk[] = finalRows.map(({ id, rank, score, knowledgeId, semanticVersion }) =>
                  ({ chunkId: id, rank, score, knowledgeId, version: semanticVersion }));
                for (const cutoff of [1, 2] as const) {
                  const common = { status: 'OBSERVED', attemptId, complete: true, eligibleCoverage: 'VERIFIED' } as const;
                  const before = scoreStage(labels, { ...common, stage: 'PRE', rawCap: 20, chunks: pre }, cutoff);
                  const after = scoreStage(labels, { ...common, stage: 'FINAL', rawCap: 5, chunks: final }, cutoff);
                  for (const [score, rows] of [[before, pre], [after, final]] as const) {
                    const { recall, ndcg, reciprocalRank } = referenceMetrics(rows, positives, cutoff);
                    expect(score).toMatchObject({ status: 'MEASURED', quality: { recall, ndcg, reciprocalRank } });
                    if (score.status !== 'MEASURED') throw new Error('Missing verified ' + route + ' metric');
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
              if (route === 'B') {
                expect(candidateBSpy).toHaveBeenCalledTimes(1);
                expect(queryCalls).toBe(scenario.querySends);
                expect(selections).toHaveLength(scenario.querySends);
                expect(lexicalRanks).toHaveLength(scenario.querySends);
                if (scenario.scenario === 'wrong-dictionary') expect(observedReason).toBe('B_LEXICAL_BINDING_UNAVAILABLE');
              }
              technicalEvidence.push({
                route, caseId: scenario.goldCase.case_id, caseHash: scenario.goldCase.case_hash, attemptId,
                releaseCommitOid: commitOid, datasetVersion, manifestHash: artifacts.manifest.manifest_hash,
                corpusManifestHash: artifacts.corpusManifest.corpus_manifest_hash, scenario: scenario.scenario,
                status: observedStatus, ...(observedReason ? { reason: observedReason } : {}), exclusionControl, decisions, ranks,
                permissions: readPermissions, permissionReceipts, queryPermissionReads: queryPermissionRequests.length, submitted,
                ...(route === 'B' ? { lexicalSubstrate, selections, lexicalRanks, preRanks,
                  queryPermissionRequests, queryWire, rerankWire,
                  normalizedRerankReceipts: returned.map(({ results: _results, ...receipt }) => receipt),
                  preRankScoreSource: 'independent-rrf-reference', dictionary: candidateBDictionary } : {}),
                returned: returned.map(response => response.results), finalRows, querySends: queryTransport.mock.calls.length,
                rerankSends: send.mock.calls.length, logicalQueryCalls: queryCalls, logicalRerankCalls: submitted.length,
                observedMetrics, oracleMetrics,
                source: { ref: eligible.source.sourceRef, version: eligible.source.sourceVersion, hash: eligible.source.sourceHash },
              });
              if (scenario.status === 'OK') {
                const identityRows = ranks[0]!.projection;
                const identities = new Map(identityRows.map(item => [item.id, {
                  chunk: item.id, knowledge: item.knowledgeId, version: item.semanticVersion,
                  source: item.sourceSetHash, content: item.contentHash,
                }]));
                const pre = preRanks.map((item, index) => ({
                  identity: identities.get(item.id)!, score: item.score, rank: index + 1,
                }));
                const dense = ranks[0]!.rows.map((item, index) => ({
                  identity: identities.get(item.id)!, score: item.distance, rank: index + 1,
                }));
                const fullResponse = returned[0]!.results.map(item => ({
                  identity: identities.get(item.candidateId)!, rank: item.rank, score: item.score,
                }));
                const denied = exclusionControl.map(item => ({
                  chunk: item.id, knowledge: excluded.ref.knowledgeId, version: excluded.ref.semanticVersion,
                  source: excluded.ref.sourceSetHash, content: excluded.ref.contentHash,
                }));
                const probes = denied.map(identity => {
                  const deniedRow = exclusionControl.find(row => row.id === identity.chunk)!;
                  return { identity, dimension: 'excluded-approval-proof',
                    outranksBoundary: deniedRow.distance < ranks[0]!.rows[0]!.distance,
                    evidence: hashGoldPayload(deniedRow) };
                });
                const lexical = route === 'B' ? lexicalRanks[0]!.rows.map((item, index) => ({
                  identity: identities.get(item.chunk_id)!, score: item.score, rank: index + 1,
                })) : [];
                const lexicalProbes = route === 'B' ? probes.map(probe => ({
                  ...probe, outranksBoundary: lexical.every(row => row.score < lexicalSubstrate!.excludedScore),
                  evidence: hashGoldPayload({ id: probe.identity.chunk, score: lexicalSubstrate!.excludedScore }),
                })) : [];
                const bConfig = route === 'B' ? hashGoldPayload({ dense: fingerprint,
                  lexical: readPermissions[0]!.candidateB!.lexicalFingerprint, rrfConstant: 60 }) : 'unexecuted-b';
                const time = Date.now();
                const binding = {
                  run: commitOid, protocol: 'slice27-v06', suiteVersion: '1', dataset: artifacts.manifest.manifest_hash,
                  corpus: artifacts.corpusManifest.corpus_manifest_hash, authority: decisions[0]!.fingerprint,
                  policyRef: 'nonpersonal-technical-only', environment: 'isolated-pg18',
                };
                const cell = { ...binding, caseId: positive.case_id, caseVersion: positive.case_hash, inputRef: hash(query),
                  route, config: route === 'B' ? bConfig : fingerprint, slot: 'eligible' } as const;
                const attempt = { ...cell, attempt: attemptId, evidence: hashGoldPayload(technicalEvidence.at(-1)) };
                const admitted = [...identities.values()];
                const observation = assessSyntheticObservations({
                  scope: 'SYNTHETIC_MECHANICS', binding,
                  configs: {
                    A: { version: 'unexecuted-a', branches: { dense: 3, sparse: 3 }, submitCap: 4, finalCap: 2 },
                    B: { version: bConfig, branches: { dense: 20, lexical: 20 }, submitCap: 20, finalCap: 5 },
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
                    branches: [
                      { ...attempt, name: 'dense', admitted, probes, rows: dense },
                      ...(route === 'B' ? [{
                        ...attempt, name: 'lexical' as const, admitted, probes: lexicalProbes, rows: lexical,
                        matchingCount: lexicalRanks[0]!.matchingCount,
                      }] : []),
                    ],
                    stages: [
                      { ...attempt, name: 'pre', rows: pre }, { ...attempt, name: 'submitted', rows: submitted[0]!.map((item, index) => ({
                        identity: identities.get(item.id)!, rank: index + 1, score: preRanks[index]!.score,
                      })) },
                      { ...attempt, name: 'returned', rows: fullResponse },
                      { ...attempt, name: 'final', rows: finalRows.map(item => ({
                        identity: { chunk: item.id, knowledge: item.knowledgeId, version: item.semanticVersion,
                          source: item.sourceSetHash, content: item.contentHash },
                        rank: item.rank, score: item.score,
                      })) },
                    ],
                    egress: { ...attempt, permission: 'VERIFIED', submittedUnder: binding.authority, returnedUnder: binding.authority,
                      physicalSends: queryTransport.mock.calls.length + send.mock.calls.length, sendsAfterRevocation: 0 },
                  }],
                });
                expect(observation).toMatchObject({ inventory: 'VALID', comparison: 'INCOMPLETE' });
                const assessedCell = observation.cells.find(item => item.route === route);
                if (route === 'B') {
                  expect(assessedCell).toMatchObject({ status: 'COMPLETED', attempt: attemptId, reasons: [] });
                  assessedCandidateB.push({ attemptId, status: assessedCell?.status, reasons: assessedCell?.reasons });
                } else {
                  expect(assessedCell).toMatchObject({ status: 'COMPLETED', attempt: attemptId });
                }
                if (route === 'C') {
                  const identity = { caseId: cell.caseId, route: cell.route, attemptId, evidence: attempt.evidence };
                  promptfooProjection = { actual: { ...identity, metrics: observedMetrics }, expected: { ...identity, metrics: oracleMetrics } };
                }
              }
            } finally {
              candidateBSpy?.mockRestore();
              embeddingSpy.mockRestore();
              admissionSpy.mockRestore();
              rerankSpy.mockRestore();
              vi.unstubAllGlobals();
              vi.unstubAllEnvs();
            }
          }
        });
      }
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
    if (route === 'A') {
      expect(technicalEvidence).toHaveLength(8);
      const aReceipt = process.env.SLICE27_A_TECHNICAL_RECEIPT;
      if (aReceipt) writeFileSync(aReceipt, JSON.stringify({ scope: 'NONPERSONAL_TECHNICAL', formalGold: 'BLOCKED_EXTERNAL',
        attempts: technicalEvidence }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      return;
    }
    const receipt = process.env.SLICE27_TECHNICAL_RECEIPT;
    if (receipt) {
      expect(technicalEvidence).toHaveLength(verifyB ? 16 : 7);
      expect(promptfooProjection).toBeDefined();
      writeFileSync(receipt, JSON.stringify({ scope: 'NONPERSONAL_TECHNICAL', formalGold: 'BLOCKED_EXTERNAL',
        attempts: technicalEvidence, promptfooProjection, ...(verifyB ? { assessedCandidateB } : {}) }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    }
}, 90_000);

type CandidateAKnowledge = {
  ref: Parameters<typeof candidateGold>[0];
  versionId: string;
  body: Parameters<typeof deriveKnowledgeChunks>[0];
  source: { sourceRef: string; sourceVersion: string; sourceHash: string; locator: string | null };
  proof: ProfessionalApprovalProof;
  qualification: Awaited<ReturnType<NonNullable<NonNullable<HybridInput['scope']['dependencies']>['qualificationProvider']>['resolve']>>;
};
type NativeA = { role: 'dense' | 'sparse'; id: string; pair_digest: string; score: number };

async function observeCandidateA(
  pool: Pool, admin: Pool, scope: Omit<HybridInput['scope'], 'pool' | 'dependencies'>,
  admitted: CandidateAKnowledge, denied: CandidateAKnowledge, assignmentId: string,
) {
  const digest = (value: unknown) => hash(JSON.stringify(value));
  const env = {
    DASHSCOPE_API_KEY: 's27-candidate-a-local-only',
    DASHSCOPE_EMBEDDING_BASE_URL: 'https://s27-fixture.cn-test.maas.aliyuncs.com',
    EMBEDDING_MODEL_ID: 'qwen3.7-text-embedding',
    EMBEDDING_MODEL_VERSION_OR_REVISION: 's27-a-fixture',
    EMBEDDING_DENSE_DIMENSION: '1024',
    EMBEDDING_OUTPUT_TYPE_DENSE_SPARSE_PARAM: 'dense&sparse',
    EMBEDDING_MAX_INPUT_CHARS: '256',
    EMBEDDING_MAX_ATTEMPTS: '2',
    EMBEDDING_TOTAL_BUDGET_MS: '21000',
  };
  const config = loadEmbeddingRuntimeConfig({ ...env, EMBEDDING_TEXT_TYPE: 'document' });
  const rerankBase = env.DASHSCOPE_EMBEDDING_BASE_URL + '/api/v1';
  const rerankEndpoint = rerankBase + '/services/rerank/text-rerank/text-rerank';
  const instruction = 'Rank candidates by relevance to the query.';
  const identityRows = (version: CandidateAKnowledge) => deriveKnowledgeChunks(version.body, config.maxInputChars)
    .map(chunk => {
      const ref = version.ref;
      const revision = 2;
      const id = digest(['v1', 'DIGITAL_USE', scenePackageVersion, ref.knowledgeId, version.versionId, ref.semanticVersion,
        revision, ref.contentHash, ref.sourceSetHash, null, chunk.pointer, chunk.pointerHash, chunk.chunkHash]);
      return { id, versionId: version.versionId, revision, ...ref, ...chunk };
    })
    .sort((left, right) => left.id < right.id ? -1 : 1);
  const chunks = identityRows(admitted);
  const excluded = identityRows(denied);
  expect(chunks).toHaveLength(7);
  expect(excluded.length).toBeGreaterThan(0);
  const chunksById = new Map(chunks.map(chunk => [chunk.id, chunk]));
  const coordinates = [[1, 0.125, 1], [1, 1, -2], [1, 1, -3], [1, 1, 3], [0, 1, 3], [-1, 1, 3], [-1, 2, 3]] as const;
  const expectedDense = chunks.slice(0, 3);
  const denseVector = (head: number, tail: number) => [head, tail, ...Array<number>(1022).fill(0)];
  const { rows: [deniedVector] } = await pool.query<{ dense: number; sparse: number }>(
    'SELECT 1 - ($1::vector(1024) <=> $1::vector(1024)) AS dense, -($2::sparsevec(1000000000) <#> $3::sparsevec(1000000000)) AS sparse',
    [JSON.stringify(denseVector(1, 0)), '{1:100}/1000000000', '{1:1}/1000000000'],
  );
  expect(deniedVector).toEqual({ dense: 1, sparse: 100 });
  const { rows: [runtime] } = await pool.query(
    "SELECT current_user AS role, current_setting('server_version_num')::int AS version, rolsuper OR rolbypassrls AS elevated, (SELECT extversion FROM pg_extension WHERE extname='vector') AS vector FROM pg_roles WHERE rolname=current_user",
  );
  expect(runtime).toMatchObject({ role: 'xiaoshuyin_app', elevated: false, vector: '0.8.7' });
  expect(Math.floor(runtime!.version / 10_000)).toBe(18);
  const rls = await pool.query(
    "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid='public.professional_knowledge_versions'::regclass",
  );
  expect(rls.rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);

  const artifacts = candidateGold(admitted.ref);
  return withGoldRepository(artifacts, async (repository, commitOid) => {
    const gold = projectGoldEvaluationInput(readSyntheticGoldForTechnicalTest({ repository, commitOid, datasetVersion }));
    if (gold.status !== 'PROJECTED') throw new Error(gold.error);
    const [positive, empty] = gold.cases;
    if (!positive || !empty) throw new Error('Candidate A Gold case inventory is incomplete');
    const attempts: object[] = [];
    for (const scenario of ['eligible', 'fusion-cap', 'denied', 'expired', 'partial', 'in-flight-authority-drift', 'in-flight-version-approval-drift', 'empty'] as const) {
      const attemptId = randomUUID();
      const goldCase = scenario === 'empty' ? empty : positive;
      const hitsFusionCap = scenario === 'fusion-cap';
      const expectedSparse = (hitsFusionCap ? [3, 4, 5] : [0, 1, 3]).map(index => chunks[index]!);
      // A's equal-weight minima normalize to zero. The sparse winners tie
      // at the maximum, so the fixed overlap fixture has scores 1, .5, .5, 0.
      const fusion = (hitsFusionCap
        ? [...expectedDense.slice(0, 1), ...expectedSparse].map(chunk => ({ chunk, score: 0.5 }))
        : [0, 1, 3, 2].map((index, rank) => ({ chunk: chunks[index]!, score: [1, 0.5, 0.5, 0][rank]! })))
        .sort((left, right) => right.score - left.score || (left.chunk.id < right.chunk.id ? -1 : 1));
      const expiresAt = Date.now() + 90_000;
      const validFrom = Date.now() - 60_000;
      let versionEligible = true;
      const decisions: { transaction: string; versions: string[]; fingerprint: string }[] = [];
      const rankings: { transaction: string; input: { id: string; pairDigest: string }[]; rows: NativeA[] }[] = [];
      const permissions: { request: PermissionRequest; receipt: Pick<PermissionReceipt, 'proofRef' | 'validFrom' | 'expiresAt' | 'sourceRights'> | null }[] = [];
      const logical: string[] = [];
      const physical: { role: string; digest: string }[] = [];
      const submitted: { candidateId: string; id: string; chunkHash: string }[] = [];
      const normalized: Awaited<ReturnType<ReturnType<typeof reranker.createReranker>['rerank']>>[] = [];
      const candidateRefs = fusion.map(({ chunk }) => ({ candidateId: digest(['023', attemptId, chunk.id]), chunk }));
      const stageInputs = {
        document: chunks.map(chunk => chunk.text),
        query: [query],
        rerank: [query, candidateRefs.map(({ candidateId, chunk }) => [candidateId, chunk.text]), instruction],
      };
      const wireDigests = {
        document: hash(JSON.stringify({
          model: config.modelId, input: { texts: stageInputs.document },
          parameters: { dimension: 1024, output_type: 'dense&sparse', text_type: 'document' },
        })),
        query: hash(JSON.stringify({
          model: config.modelId, input: { texts: stageInputs.query },
          parameters: { dimension: 1024, output_type: 'dense&sparse', text_type: 'query' },
        })),
        rerank: hash(JSON.stringify({
          model: 'qwen3-rerank', input: { query, documents: fusion.map(({ chunk }) => chunk.text) },
          parameters: { top_n: fusion.length, return_documents: false, instruct: instruction },
        })),
      };
      const originalAdmission = admission.withDenseRetrievalAdmission;
      const observeAdmission = vi.spyOn(admission, 'withDenseRetrievalAdmission').mockImplementation(
        (input, decide) => originalAdmission(input, async (tx, snapshot) => {
          const { rows: [database] } = await tx.query<{ transaction: string }>('SELECT pg_current_xact_id()::text AS transaction');
          const transaction = database!.transaction;
          const versions = snapshot.versions.map(item => item.id);
          decisions.push({ transaction, versions, fingerprint: snapshot.authorityFingerprint });
          expect(snapshot.versions.map(item => [item.knowledgeId, item.semanticVersion, item.contentHash, item.sourceSetHash]))
            .toEqual(scenario === 'empty' || !versionEligible ? [] : gold.members.map(item =>
              [item.knowledge_id, item.knowledge_version, item.knowledge_content_hash, item.source_set_hash]));
          for (const item of snapshot.versions) {
            expect(item).toMatchObject({ id: admitted.versionId, revision: chunks[0]!.revision, sources: [admitted.source] });
          }
          const originalQuery = tx.query;
          tx.query = new Proxy(originalQuery, { apply(target, receiver, args) {
            const result = Reflect.apply(target, receiver, args);
            if (typeof args[0] !== 'string' || !args[0].includes('WITH paired AS MATERIALIZED')) return result;
            return Promise.resolve(result).then(result => {
              const parameters = JSON.parse(args[1][0]) as { id: string; pair_digest: string }[];
              const input = parameters.map(({ id, pair_digest }) => ({ id, pairDigest: pair_digest }));
              expect(input.map(row => row.id)).toEqual(chunks.map(chunk => chunk.id));
              rankings.push({ transaction, input, rows: result.rows });
              return result;
            });
          } });
          try { return await decide(tx, snapshot); } finally { tx.query = originalQuery; }
        }),
      );
      async function readPermission(_tx: PoolClient, request: PermissionRequest): Promise<PermissionReceipt | null> {
        expect(request).toMatchObject({ attemptId, caseId: scope.caseId, queryDigest: digest(goldCase.query_text),
          wirePayloadDigest: wireDigests[request.role], payloadDigest: digest(stageInputs[request.role]) });
        expect(request.authorityFingerprint).toBe(decisions.at(-1)?.fingerprint);
        const sourceKey = digest(['professional-source/v1', admitted.source.sourceRef, admitted.source.sourceVersion,
          admitted.source.sourceHash, admitted.source.locator]);
        expect(request.sourceVersionKeys).toEqual(request.role === 'query' ? [] : [sourceKey]);
        if (request.role === 'rerank' && scenario === 'denied') {
          permissions.push({ request, receipt: null });
          return null;
        }
        const deadline = request.role === 'rerank' && scenario === 'expired' ? Date.now() - 1_000 : expiresAt;
        const receipt = { proofRef: 's27-a-technical',
          validFrom, expiresAt: deadline, sourceRights: [{
            sourceVersionKey: request.sourceVersionKeys[0] ?? '00000000-0000-0000-0000-000000000000',
            rightRef: 's27-a-technical-right', revision: 1, validFrom, expiresAt: deadline,
          }] };
        permissions.push({ request, receipt });
        return { request, wirePayloadDigest: request.wirePayloadDigest, revision: 1, ...receipt };
      }
      const transport: typeof fetch = async (target, init) => {
        const bytes = String(init?.body);
        const body = JSON.parse(bytes);
        const role = String(target) === rerankEndpoint ? 'rerank' : body.parameters.text_type as 'document' | 'query';
        expect(String(target)).toBe(role === 'rerank' ? rerankEndpoint : config.endpointUrl);
        expect(logical.at(-1)).toBe(role);
        expect(hash(bytes)).toBe(wireDigests[role]);
        physical.push({ role, digest: hash(bytes) });
        if (role === 'rerank') {
          if (scenario === 'in-flight-authority-drift') {
            await admin.query("UPDATE staff_assignments SET valid_until=clock_timestamp() + interval '240 seconds' WHERE id=$1", [assignmentId]);
          }
          if (scenario === 'in-flight-version-approval-drift') versionEligible = false;
          const rows = fusion.map((_, index) => ({ index: fusion.length - 1 - index, relevance_score: 1 - index / 10 }));
          return Response.json({ request_id: attemptId + '-rerank', usage: { total_tokens: 17 },
            output: { results: scenario === 'partial' ? rows.slice(1) : rows } });
        }
        const vectors = role === 'query' ? [[1, 0, 1]] as const : hitsFusionCap ? coordinates
          : coordinates.map(([x, y], index) => [x, y, [0, 1, 3].includes(index) ? 3 : -1] as const);
        return Response.json({ request_id: attemptId + '-' + role, usage: { total_tokens: 17 }, output: {
          embeddings: vectors.map(([x, y, weight], index) => ({
            text_index: index, embedding: denseVector(x, y), sparse_embedding: [{ index: 0, value: weight }],
          })).reverse(),
        } });
      };
      vi.stubEnv('DASHSCOPE_API_KEY', env.DASHSCOPE_API_KEY);
      vi.stubGlobal('fetch', transport);
      try {
        const retrieve = (overrides: Partial<CaseBinding> = {}) => runBoundTechnicalCase(gold, {
          datasetName: gold.datasetName, corpusManifestVersion: gold.corpusManifestVersion,
          caseId: goldCase.case_id, caseHash: goldCase.case_hash, query, commitOid, datasetVersion,
          sceneId: 'DIGITAL_USE', packageVersion: scenePackageVersion, manifestHash: artifacts.manifest.manifest_hash,
          corpusManifestHash: artifacts.corpusManifest.corpus_manifest_hash, ...overrides,
        }, () => retrieveDenseSparseHybrid({
          scope: { ...scope, pool, dependencies: {
            resolveSceneBinding: packageVersion => ({
              status: 'RESOLVED', sceneCode: 'DIGITAL_USE', scenePackageVersion: packageVersion,
              refs: scenario === 'empty' ? [denied.ref] : [admitted.ref, denied.ref],
            }),
            async resolveEligibilityFacts() { return { stage: 'ASSESSMENT', ageBand: 'ADULT', locale: 'zh-CN',
              applicabilityFacts: ['technical-match'], exclusionFacts: [], riskLevel: 'LOW' }; },
            approvalProvider: {
              async resolve({ knowledgeId }) { return knowledgeId === denied.ref.knowledgeId || !versionEligible
                ? { status: 'INVALID', reason: 'NOT_FOUND' } : { status: 'RESOLVED', proof: admitted.proof }; },
              async revalidate() { throw new Error('Unexpected approval operation'); },
            },
            qualificationProvider: { async resolve() { return admitted.qualification; } },
          } },
          query, trial: { attemptId, approvedQueryDigest: digest(query), expiresAt }, embeddingEnv: env, rerankerBaseUrl: rerankBase,
          rerankerProvider: 'ALIBABA_DASHSCOPE',
          resolveApprovedWirePayloadDigest: request => request.payloadDigest === digest(stageInputs[request.role])
            ? wireDigests[request.role] : undefined,
          readDocumentPermission: readPermission, readQueryPermission: readPermission, readRerankPermission: readPermission,
          providers: {
            createEmbedding(options, dependencies) {
              const port = createEmbeddingProvider(options, dependencies);
              return { embed(request, signal) {
                logical.push(options?.env?.EMBEDDING_TEXT_TYPE ?? 'missing');
                return port.embed(request, signal);
              } };
            },
            createReranker(options) {
              const port = reranker.createReranker(options);
              return { async rerank(request, assertSendWindow) {
                logical.push('rerank');
                expect(request.candidates.map(item => [item.candidateId, hash(item.candidateText)]))
                  .toEqual(candidateRefs.map(({ candidateId, chunk }) => [candidateId, chunk.chunkHash]));
                request.candidates.forEach(({ candidateId, candidateText }, index) => {
                  submitted.push({ candidateId, id: candidateRefs[index]!.chunk.id, chunkHash: hash(candidateText) });
                });
                const result = await port.rerank(request, assertSendWindow);
                normalized.push(result);
                return result;
              } };
            },
          },
        }));
        if (scenario === 'eligible') {
          for (const overrides of [{ commitOid: 'wrong' }, { corpusManifestHash: 'wrong' }, { caseHash: 'wrong' },
            { sceneId: 'wrong' }, { query: 'wrong' }]) {
            expect(() => retrieve(overrides)).toThrow('GOLD_CASE_BINDING_MISMATCH');
          }
          expect(decisions).toEqual([]);
          expect(physical).toEqual([]);
        }
        const outcome = await retrieve();
        const expectedStatus = { eligible: 'OK', 'fusion-cap': 'OK', denied: 'BLOCKED', expired: 'DENIED', partial: 'CONFLICT',
          'in-flight-authority-drift': 'STALE', 'in-flight-version-approval-drift': 'STALE', empty: 'EMPTY' } as const;
        expect(outcome, scenario + ' ' + JSON.stringify({ outcome, decisions, logical, physical, rankings })).toMatchObject({ status: expectedStatus[scenario] });
        const sent = scenario === 'empty' ? [] : scenario === 'denied' || scenario === 'expired'
          ? ['document', 'query'] : ['document', 'query', 'rerank'];
        expect(logical).toEqual(sent);
        expect(physical.map(item => item.role)).toEqual(sent);
        expect(rankings).toHaveLength(scenario === 'empty' ? 0 : 1);
        const [rank] = rankings;
        if (rank) {
          expect(decisions.find(decision => decision.transaction === rank.transaction)?.versions).toEqual([admitted.versionId]);
          expect(rank.input.every(row => /^[a-f0-9]{64}$/.test(row.pairDigest))).toBe(true);
          expect(rank.rows.filter(row => row.role === 'dense').map(row => row.id)).toEqual(expectedDense.map(chunk => chunk.id));
          expect(rank.rows.filter(row => row.role === 'sparse').map(row => row.id)).toEqual(expectedSparse.map(chunk => chunk.id));
          expect(rank.rows.every(row => rank.input.some(item => item.id === row.id && item.pairDigest === row.pair_digest))).toBe(true);
          expect(excluded.every(chunk => !rank.input.some(row => row.id === chunk.id))).toBe(true);
          for (const branch of ['dense', 'sparse'] as const) {
            expect(deniedVector![branch]).toBeGreaterThan(Math.max(...rank.rows.filter(row => row.role === branch).map(row => row.score)));
          }
        }
        expect(normalized).toHaveLength(scenario === 'eligible' || hitsFusionCap || scenario.startsWith('in-flight-') ? 1 : 0);
        if (scenario.startsWith('in-flight-')) {
          const expectedVersions = scenario === 'in-flight-version-approval-drift' ? [] : [admitted.versionId];
          expect(decisions.at(-1)?.versions).toEqual(expectedVersions);
          expect(decisions.at(-1)?.fingerprint).not.toBe(decisions[0]?.fingerprint);
        }
        const metrics: object[] = [];
        const oracleMetrics: object[] = [];
        let observationGate: ReturnType<typeof assessSyntheticObservations>['cells'][number] | undefined;
        if (outcome.status === 'OK') {
          const [returned] = normalized;
          expect(returned?.results).toHaveLength(4);
          expect(returned?.results.map(row => row.candidateId)).toEqual([...candidateRefs].reverse().map(row => row.candidateId));
          expect(outcome.candidates.map(({ id, versionId, knowledgeId, semanticVersion, contentHash, sourceSetHash, rank, score }) =>
            ({ id, versionId, knowledgeId, semanticVersion, contentHash, sourceSetHash, rank, score })))
            .toEqual(returned!.results.slice(0, 2).map(({ candidateId, rank, score }) => {
              const { id, versionId, knowledgeId, semanticVersion, contentHash, sourceSetHash } =
                candidateRefs.find(row => row.candidateId === candidateId)!.chunk;
              return { id, versionId, knowledgeId, semanticVersion, contentHash, sourceSetHash, rank, score };
            }));
          const { sourceRef, sourceVersion, sourceHash, locator } = admitted.source;
          for (const candidate of outcome.candidates) expect(candidate.sources).toEqual([{ sourceRef, sourceVersion, sourceHash, locator }]);
          const labels: CaseLabels = {
            kind: 'POSITIVE', caseId: positive.case_id, dimensions: positive.evaluation_dimensions,
            judgedCorpus: gold.members.map(item => ({ knowledgeId: item.knowledge_id, version: item.knowledge_version })),
            positives: positive.expected_relevant.map(item => ({ knowledgeId: item.knowledge_id, version: item.knowledge_version,
              grade: item.gain })),
          };
          const raw = (id: string, rank: number, score: number): RawChunk => {
            const chunk = chunksById.get(id)!;
            return { chunkId: id, knowledgeId: chunk.knowledgeId, version: chunk.semanticVersion, rank, score };
          };
          const pre = submitted.map(({ id }, index) =>
            raw(id, index + 1, fusion[index]!.score));
          const final = outcome.candidates.map(({ id, rank, score }) => raw(id, rank, score));
          for (const cutoff of [1, 2] as const) {
            const base = { status: 'OBSERVED', attemptId, complete: true, eligibleCoverage: 'VERIFIED' } as const;
            const before = scoreStage(labels, { ...base, stage: 'PRE', rawCap: 4, chunks: pre }, cutoff);
            const after = scoreStage(labels, { ...base, stage: 'FINAL', rawCap: 2, chunks: final }, cutoff);
            for (const [score, rows] of [[before, pre], [after, final]] as const) {
              const { recall, ndcg, reciprocalRank } = referenceMetrics(rows, labels.positives, cutoff);
              expect(score).toMatchObject({ status: 'MEASURED', quality: { recall, ndcg, reciprocalRank } });
              if (score.status !== 'MEASURED') throw new Error('Missing verified A metric');
              metrics.push({ stage: score.stage, cutoff, ...score.quality });
              oracleMetrics.push({ stage: score.stage, cutoff, recall, ndcg, reciprocalRank });
            }
            expect(compareStages(before, after, true)).toMatchObject({ status: 'MEASURED', attemptId });
            expect(summarizeStage([labels], labels.dimensions, [after], 'FINAL', cutoff).overall)
              .toMatchObject({ state: 'COMPLETE', measuredCount: 1 });
          }
          const chunkIdentity = (chunk: (typeof chunks)[number]) => ({
            chunk: chunk.id, knowledge: chunk.knowledgeId, version: chunk.semanticVersion,
            source: chunk.sourceSetHash, content: chunk.contentHash,
          });
          const evidence = digest({ rankings, submitted, normalized, final });
          const binding = { run: commitOid, protocol: 'slice27-v06', suiteVersion: '1',
            dataset: artifacts.manifest.manifest_hash, corpus: artifacts.corpusManifest.corpus_manifest_hash,
            authority: decisions[0]!.fingerprint, policyRef: 'nonpersonal-technical-only', environment: 'isolated-pg18' };
          const cell = { ...binding, caseId: positive.case_id, caseVersion: positive.case_hash, inputRef: hash(query),
            route: 'A', config: permissions[0]!.request.configurationFingerprint, slot: 'eligible' } as const;
          const attempt = { ...cell, attempt: attemptId, evidence };
          const admittedIdentities = chunks.map(chunkIdentity);
          const excludedIdentities = excluded.map(chunkIdentity);
          const probes = (branch: 'dense' | 'sparse') => excludedIdentities.map(identity => ({
            identity, dimension: 'excluded-approval-proof', outranksBoundary: true,
            evidence: digest({ identity, branch, score: deniedVector![branch] }),
          }));
          const row = (id: string, rank: number, score: number) => ({ identity: chunkIdentity(chunksById.get(id)!), rank, score });
          const preTrace = pre.map(entry => row(entry.chunkId, entry.rank, entry.score));
          const time = Date.now();
          const observation = assessSyntheticObservations({
            scope: 'SYNTHETIC_MECHANICS', binding, configs: {
              A: { version: cell.config, branches: { dense: 3, sparse: 3 }, submitCap: 4, finalCap: 2 },
              B: { version: 'unexecuted-b', branches: { dense: 20, lexical: 20 }, submitCap: 20, finalCap: 5 },
              C: { version: 'unexecuted-c', branches: { dense: 20 }, submitCap: 20, finalCap: 5 },
            },
            cases: [{ caseId: cell.caseId, caseVersion: cell.caseVersion, inputRef: cell.inputRef, label: 'POSITIVE',
              requirements: ['FR-004', 'FR-005', 'FR-006', 'FR-010'], sceneNodes: ['A1001'],
              scenario: 'technical-owner-admission', expectedRef: positive.case_hash, forbiddenRef: 'owner-excluded-approval-proof',
              corpus: [...admittedIdentities, ...excludedIdentities], hardDenied: excludedIdentities, expectedAdmitted: admittedIdentities,
              forbidden: [], requiredProbes: probes('dense'),
            }],
            cutoffs: [1, 2], slots: [cell.slot], startedAt: time, asOf: time, current: [cell], policy: undefined,
            observations: [{ ...attempt, observedAt: time, status: 'COMPLETED', eligibilityCoverage: 'VERIFIED', feasibility: undefined,
              branches: (['dense', 'sparse'] as const).map(name => ({
                ...attempt, name, admitted: admittedIdentities, probes: probes(name),
                rows: rank!.rows.filter(entry => entry.role === name).map((entry, index) => row(entry.id, index + 1, entry.score)),
              })),
              stages: [
                { ...attempt, name: 'pre', rows: preTrace },
                { ...attempt, name: 'submitted', rows: preTrace },
                { ...attempt, name: 'returned', rows: returned!.results.map(entry =>
                  row(candidateRefs.find(candidate => candidate.candidateId === entry.candidateId)!.chunk.id, entry.rank, entry.score)) },
                { ...attempt, name: 'final', rows: final.map(entry => row(entry.chunkId, entry.rank, entry.score)) },
              ],
              egress: { ...attempt, permission: 'VERIFIED', submittedUnder: binding.authority,
                returnedUnder: binding.authority, physicalSends: physical.length, sendsAfterRevocation: 0 },
            }],
          });
          expect(observation).toMatchObject({ inventory: 'VALID', comparison: 'INCOMPLETE' });
          observationGate = observation.cells.find(item => item.route === 'A');
          expect(observationGate).toMatchObject({
            status: 'COMPLETED', attempt: attemptId, hardFilter: 'VERIFIED', egress: 'VERIFIED',
          });
        } else if (outcome.status === 'EMPTY') {
          expect(scoreStage({ kind: 'EXPECTED_EMPTY', caseId: empty.case_id, dimensions: empty.evaluation_dimensions,
            judgedCorpus: gold.members.map(item => ({ knowledgeId: item.knowledge_id, version: item.knowledge_version })),
          }, { stage: 'FINAL', status: 'OBSERVED', attemptId, rawCap: 2, chunks: [], complete: true,
            eligibleCoverage: 'VERIFIED', emptySource: 'EMPTY_ADMITTED_SET' }, 2))
            .toMatchObject({ status: 'NOT_APPLICABLE', emptyOutcome: 'VERIFIED_CORRECT' });
        }
        attempts.push({ route: 'A', caseId: goldCase.case_id, caseHash: goldCase.case_hash, attemptId, scenario,
          status: outcome.status, ...('reason' in outcome ? { reason: outcome.reason } : {}),
          releaseCommitOid: commitOid, datasetVersion, manifestHash: artifacts.manifest.manifest_hash,
          corpusManifestHash: artifacts.corpusManifest.corpus_manifest_hash, databaseRuntime: runtime,
          decisions, rankings, logical, physical, permissions, submitted,
          returned: normalized.map(result => result.results), final: outcome.status === 'OK' ? outcome.candidates : [],
          fixtureEligibleChunkInventory: chunks.map(({ text: _text, ...chunk }) => chunk),
          admittedChunkIdsAtRank: rankings.map(ranking => ranking.input.map(item => item.id)), source: admitted.source,
          excludedProbe: { ids: excluded.map(chunk => chunk.id), ...deniedVector },
          observedMetrics: metrics, oracleMetrics, fusionScoreSource: 'FIXTURE_ORACLE', observationGate,
        });
      } finally {
        observeAdmission.mockRestore();
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
        if (scenario === 'in-flight-authority-drift') {
          await admin.query('UPDATE staff_assignments SET valid_until=NULL WHERE id=$1', [assignmentId]);
        }
      }
    }
    return attempts;
  });
}
