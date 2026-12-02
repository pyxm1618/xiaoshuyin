import { execFileSync } from 'node:child_process';
import { readFileSync, openSync, writeFileSync, fsyncSync, closeSync, realpathSync, statSync, constants, fstatSync, lstatSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { dirname, join, resolve } from 'node:path';
import { generateDenseKnowledgeProjection } from '../../apps/server/api/src/ai/dense-retrieval/index.js';
import { createHash } from 'node:crypto';
import { Client, Pool, type PoolClient } from 'pg';
import { expect, it, vi } from 'vitest';
import { withProfessionalKnowledgeAdminTransaction } from '../../apps/server/api/src/db/tx.js';
import { persistDenseProjection } from '../../apps/server/api/src/ai/dense-retrieval/repository.js';
import { createAdminPool } from '../setup/db.js';
import { createSafetyFixture } from '../setup/safety.js';
import { buildApp } from '../../apps/server/api/src/app.js';
import { retrieveLexicalHybridContext } from '../../apps/server/api/src/ai/lexical-hybrid-retrieval/index.js';
import { denseConfigFingerprint, deriveKnowledgeChunks } from '../../apps/server/api/src/ai/dense-retrieval/projection.js';
import { createEmbeddingProvider, loadEmbeddingRuntimeConfig } from '../../apps/server/api/src/ai/embedding/index.js';
import { createReranker } from '../../apps/server/api/src/ai/reranker/index.js';
import * as embeddingPublic from '../../apps/server/api/src/ai/embedding/index.js';
import * as rerankerPublic from '../../apps/server/api/src/ai/reranker/index.js';
import { releaseKnowledgeVersion } from '../../apps/server/api/src/services/professional-knowledge.js';
import {
  getProfessionalKnowledgeVersion,
  hashProfessionalKnowledgeApprovalBinding,
  hashProfessionalKnowledgeContent,
  hashProfessionalKnowledgeSourceSet,
  type ProfessionalApprovalProof,
  type ScenePackageProfessionalKnowledgeRef,
} from '@xiaoshuyin/domain';
async function withCandidateBFixture(stage?: 'captive' | 'live') {
    const started = performance.now();
    const trial = stage ? loadCandidateBTrial(stage, started) : undefined;
    const staged: Record<string, unknown> = {};
    const database = 'xsy_s25_admission_' + crypto.randomUUID().replaceAll('-', '');
    if (trial) validateBLoopback();
    const control = createAdminPool();
    let created = false;
    let app: Awaited<ReturnType<typeof buildApp>> | undefined;
    let admin: Pool | undefined;
    let retrievalPool: Pool | undefined;
    let migrator: Client | undefined;
    let fixture: ReturnType<typeof createSafetyFixture> | undefined;
    const featureCode = 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION';
    const scenePackageVersion = 's25-synthetic';

    function databaseUrl(name: string): string {
      const setting = process.env[name];
      if (!setting) throw new Error(name + ' is required for the admission database');
      const url = new URL(setting);
      url.pathname = '/' + database;
      return url.toString();
    }

    async function publishControl(
      actor: { accountId: string; personId: string },
      assignmentId: string,
      content: string,
      interventionDefinitionRef?: { definitionId: string; definitionVersion: number; contentHash: string },
      extraLeaves: readonly string[] = [],
      exactPassages?: readonly string[],
      isFoil = false,
      exactSource?: { sourceRef:string; sourceHash:string },
    ) {
      if (!admin || !fixture) throw new Error('Admission fixture is unavailable');
      const key = 's25-admission-' + crypto.randomUUID();
      const knowledgeId = 'a' + crypto.randomUUID().slice(1);
      await admin.query(
        'INSERT INTO professional_knowledge_items (id, knowledge_key, created_by_account_id, created_by_person_id) VALUES ($1,$2,$3,$4)',
        [knowledgeId, key, actor.accountId, actor.personId],
      );
      const body = exactPassages ? { passages: exactPassages } : { body: content, note: 'Synthetic bounded second leaf', extraLeaves };
      const source = { sourceRef: exactSource?.sourceRef ?? 'source:' + key, sourceVersion: '1',
        sourceHash: exactSource?.sourceHash ?? 'c'.repeat(64), locator: null, metadata: {} };
      const ref = {
        knowledgeId, semanticVersion: '1.0.0',
        contentHash: hashProfessionalKnowledgeContent(body),
        sourceSetHash: hashProfessionalKnowledgeSourceSet([source]),
      };
      const scope = {
        product: 'V1', sceneCode: 'DIGITAL_USE', scenePackageVersion, stages: ['ASSESSMENT'],
        ageBands: ['ADULT'], applicability: [isFoil ? 'other-scenario' : 'technical-match'], exclusions: ['technical-exclusion'],
        riskLevels: ['LOW'], locale: 'zh-CN',
        ...(interventionDefinitionRef ? { interventionDefinitionRef } : {}),
      };
      const { rows: [{ id: versionId }] } = await admin.query<{ id: string }>(
        `INSERT INTO professional_knowledge_versions
           (knowledge_id, semantic_version, lifecycle_status, review_state, validity_state, content, content_hash,
            source_set_hash, scope_metadata, locale, created_by_account_id, created_by_person_id)
          VALUES ($1,$2,'CANDIDATE','CURRENT','VALID',$3,$4,$5,$6,'zh-CN',$7,$8) RETURNING id`,
        [knowledgeId, ref.semanticVersion, body, ref.contentHash, ref.sourceSetHash, scope, actor.accountId, actor.personId],
      );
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
      expect(version).not.toBeNull();
      const reviewedScope = {
        product: version!.scope.product, sceneCode: version!.scope.sceneCode,
        scenePackageVersion, stages: version!.scope.stages, ageBands: version!.scope.ageBands, locale: version!.scope.locale,
      };
      const now = Date.now();
      const qualification = {
        status: 'RESOLVED' as const, qualificationRef: 's25-test-only-qualification',
        reviewerIdentity: 's25-test-only-reviewer', reviewerAccountId: actor.accountId, reviewerPersonId: actor.personId,
        scope: reviewedScope, validFrom: new Date(now - 120_000).toISOString(), validTo: new Date(now + 300_000).toISOString(),
      };
      const proof: ProfessionalApprovalProof = {
        ...ref, proofId: 's25-proof-' + crypto.randomUUID(), semanticBindingHash: hashProfessionalKnowledgeApprovalBinding(version!),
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
        fixture = createSafetyFixture({ app, admin, prefix: 'S25ADM_' + crypto.randomUUID(), ...(stage ? { displayLabel: 'S25_STAGE_A' } : {}) });
      } finally {
        if (priorUrl === undefined) delete process.env['DATABASE_URL'];
        else process.env['DATABASE_URL'] = priorUrl;
      }
      await migrator.connect();
      const owner = await fixture.login('owner');
      const reviewer = await fixture.login('reviewer');
      const outsider = await fixture.login('outsider');
      const familyId = await fixture.createFamily(owner, 'admission');
      const { id: caseId } = await fixture.createCase(owner);
      const publishCompliance = async (version: number, applicability: 'NOT_APPLICABLE' | 'UNKNOWN') => {
        await migrator!.query(
          `SELECT app.publish_compliance_feature_policy($1,'v1',$2,$3,$4,'BASELINE',
            'BASELINE','BASELINE','BASELINE',$5,$6,clock_timestamp() - interval '1 millisecond','migration:slice25-test')`,
          [featureCode, version === 1 ? null : version - 1, version, applicability,
            applicability === 'UNKNOWN' ? null : 'TEST ONLY',
            applicability === 'UNKNOWN' ? null : 'evidence://slice25/technical-admission'],
        );
      };
      await publishCompliance(1, 'NOT_APPLICABLE');
      const targetPersonId = owner.personId;
      const scope = {
        pool: fixture.pool, actor: { accountId: owner.accountId, personId: owner.personId }, familyId, caseId, targetPersonId,
      };
      await admin.query(
        `INSERT INTO digital_use_assessment_context(case_id,family_id,target_person_id,created_by_person_id)
         VALUES ($1,$2,$3,$4)`, [caseId, familyId, targetPersonId, owner.personId],
      );
      await admin.query(
        `INSERT INTO scene_node_states(family_id,case_id,scene_package_version,node_code,source_node_code,status)
         VALUES ($1,$2,$3,'A1001','A1001','AVAILABLE')`, [familyId, caseId, scenePackageVersion],
      );
      const { rows: [{ id: assignmentId }] } = await admin.query<{ id: string }>(
        `INSERT INTO staff_assignments (account_id,person_id,capability,scope_type,granted_by_account_id,valid_from)
         VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1,clock_timestamp()-interval '1 minute') RETURNING id`,
        [reviewer.accountId, reviewer.personId],
      );
      const term = '手机使用合约';
      if (trial) {
        const published = await publishControl(reviewer, assignmentId, '', undefined, [], trial.documents, false,
          {sourceRef:trial.sourceRef,sourceHash:trial.sourceHash});
        const foil = await publishControl(reviewer, assignmentId, '', undefined, [], [trial.documents[trial.foilIndex]!], true);
        await verifyCandidateBRound(trial, admin, { ...scope, pool: fixture.pool }, published, foil, reviewer.accountId, assignmentId, staged);
        return;
      }
      const published = await publishControl(reviewer, assignmentId, 'Synthetic corpus', undefined,
        [...Array.from({ length: 23 }, (_, i) => '  合成 / Synthetic ranking control ' + i + '  '), '  ' + term + '  ']);
      const denied = await publishControl(reviewer, assignmentId, term + ' ' + term);
      const env = {
        DASHSCOPE_API_KEY: 'local-fixture-only', DASHSCOPE_EMBEDDING_BASE_URL: 'https://s25-fixture.maas.aliyuncs.com',
        EMBEDDING_MODEL_ID: 'qwen3.7-text-embedding', EMBEDDING_MODEL_VERSION_OR_REVISION: 'fixture-revision',
        EMBEDDING_DENSE_DIMENSION: '2', EMBEDDING_OUTPUT_TYPE_DENSE_PARAM: 'dense', EMBEDDING_TEXT_TYPE: 'document',
      };
      const config = loadEmbeddingRuntimeConfig(env);
      const writer = { accountId: reviewer.accountId, assignmentId };
      for (const version of [published, denied]) {
        await withProfessionalKnowledgeAdminTransaction(fixture.pool, writer, tx => persistDenseProjection(tx, {
          versionId: version.versionId, contentHash: version.ref.contentHash, sourceSetHash: version.ref.sourceSetHash,
          configFingerprint: denseConfigFingerprint(config), modelId: config.modelId, modelRevision: config.modelVersionOrRevision,
          dimension: config.denseDimension,
        }, deriveKnowledgeChunks(version.body, config.maxInputChars).map((chunk, i) => ({
          ...chunk, vector: [version === denied ? 0.125 : chunk.text.includes(term) ? 100 : i + 1, 0],
          requestId: 'synthetic-projection', modelEcho: 'PROVIDER_MODEL_ECHO_NOT_AVAILABLE',
        }))));
      }
      const strict = process.env.S25_CANDIDATE_B_JIEBA_VERIFY === '1';
      const { rows: [substrate] } = await admin.query(`SELECT EXISTS (
        SELECT 1 FROM pg_extension WHERE extname = 'pg_jieba'
      ) AS jieba, EXISTS (SELECT 1 FROM pg_ts_config c JOIN pg_namespace n ON n.oid=c.cfgnamespace
        WHERE n.nspname='public' AND c.cfgname='jiebacfg') AS configuration`);
      expect(substrate).toEqual({ jieba: strict, configuration: strict });
      const { rows: [role] } = await fixture.pool.query(`SELECT current_user AS role,
        rolsuper OR rolbypassrls OR has_schema_privilege(current_user, 'public', 'CREATE') AS elevated
        FROM pg_roles WHERE rolname = current_user`);
      expect(role).toEqual({ role: 'xiaoshuyin_app', elevated: false });
      const rls = await fixture.pool.query(`SELECT relname FROM pg_class
        WHERE oid IN ('public.knowledge_embeddings'::regclass,'public.professional_knowledge_versions'::regclass)
          AND relrowsecurity AND relforcerowsecurity ORDER BY relname`);
      expect(rls.rows.map(row => row.relname)).toEqual(['knowledge_embeddings', 'professional_knowledge_versions']);
      expect((await fixture.pool.query('SELECT id FROM knowledge_embeddings')).rows).toEqual([]);
      const decisions: { lane: string; pid: number; xid: string; texts?: string[] }[] = [];
      let failLexicalQuery = false;
      let postCommit: { cutoff: Date } | undefined;
      let expiredAfterCommit = false;
      async function expireOnCommit(client: PoolClient, budgetMs: number) {
        const { rows: [clock] } = await client.query<{ cutoff: Date }>(
          "SELECT clock_timestamp() + interval '500 milliseconds' AS cutoff",
        );
        postCommit = { cutoff: clock!.cutoff };
        return new Date(clock!.cutoff.getTime() + budgetMs);
      }
      retrievalPool = new Pool({ connectionString: appUrl });
      retrievalPool.on('connect', client => {
        client.query = new Proxy(client.query, {
          apply(original, receiver, args) {
            const sql = typeof args[0] === 'string' ? args[0] : args[0]?.text;            if (typeof sql !== 'string') return Reflect.apply(original, receiver, args);
            if (sql.trim().toLowerCase() === 'commit' && postCommit) {
              const { cutoff } = postCommit;
              postCommit = undefined;
              return Promise.resolve(Reflect.apply(original, receiver, args)).then(async result => {
                const { rows: [clock] } = await admin!.query<{ expired: boolean }>(
                  `SELECT clock_timestamp() >= $1::timestamptz AS expired
                   FROM pg_sleep(GREATEST(0, EXTRACT(epoch FROM ($1::timestamptz - clock_timestamp()))) + 0.025)`,
                  [cutoff],
                );
                expiredAfterCommit = clock!.expired;
                return result;
              });
            }
            const lane = sql.includes('embedding <->') ? 'dense' : sql.includes('ts_rank_cd(') ? 'lexical' : null;
            if (!lane) return Reflect.apply(original, receiver, args);
            const observed = Reflect.apply(original, receiver, [
              'SELECT pg_backend_pid() AS pid, pg_current_xact_id()::text AS xid',
            ]);
            return Promise.resolve(observed).then(result => {
              decisions.push({ lane, ...result.rows[0], ...(lane === 'lexical' ? { texts: args[1][1] } : {}) });
              if (failLexicalQuery && lane === 'lexical') throw new Error('Synthetic lexical SQL failure');
              return Reflect.apply(original, receiver, args);
            });
          },
        });
      });
      const expiry = new Date(Date.now() + 120_000);
      type Input = Parameters<typeof retrieveLexicalHybridContext>[0];
      type Dependencies = NonNullable<Input['dependencies']>;
      type RestrictedGrant = 'SINGLE_SEND_ONLY' | 'RECHECK_EACH_SEND';
      const restrictedGrants: readonly RestrictedGrant[] = ['SINGLE_SEND_ONLY', 'RECHECK_EACH_SEND'];
      // The owner reader has exact payload rights, but the requested bounded-retry
      // operation cannot honor these narrower grants with its current public port.
      const unavailableForGrant = (grant: RestrictedGrant, attempts: number) => {
        const maximumWithoutRecheck = grant === 'SINGLE_SEND_ONLY' ? 1 : 0;
        expect(attempts).toBeGreaterThan(maximumWithoutRecheck);
        return { status: 'UNAVAILABLE' as const };
      };
      let queryPermission: 'ALLOW' | 'DENY' | 'REPLAY' | 'EXPIRE' | RestrictedGrant = 'ALLOW';
      let queryExpiry = expiry;
      let capturedQuery: Parameters<Dependencies['readQueryPermission']>[1] | undefined;
      const readQueryPermission = vi.fn<Dependencies['readQueryPermission']>(async (tx, request) => {
        if (queryPermission === 'DENY') return { status: 'DENIED' };
        if (queryPermission === 'SINGLE_SEND_ONLY' || queryPermission === 'RECHECK_EACH_SEND') {
          expect(request).toEqual({ ...capturedQuery!, candidateB: {
            ...capturedQuery!.candidateB, attemptId: expect.any(String),
          } });
          return unavailableForGrant(queryPermission, request.maxAttempts);
        }
        return {
          status: 'ALLOWED',
          request: queryPermission === 'REPLAY' ? capturedQuery! : request,
          permissionRef: 's25-local-query',
          expiresAt: queryPermission === 'EXPIRE' ? await expireOnCommit(tx, request.totalBudgetMs) : queryExpiry,
        };
      });
      let drift = false;
      let refs = [published.ref];
      let rerankMode: 'COMPLETE' | 'MISSING' | 'EXTRA' | 'DUPLICATE' = 'COMPLETE';
      let rerankPermission: 'ALLOW' | 'DENY' | 'FOREIGN' | 'EXPIRE' | RestrictedGrant = 'ALLOW';
      let rerankExpiry = expiry;
      let allowedRerankRequest: Parameters<Dependencies['readRerankPermission']>[1] | undefined;
      const readRerankPermission = vi.fn<Dependencies['readRerankPermission']>(async (tx, request) => {
        if (rerankPermission === 'DENY') return { status: 'DENIED' };
        if (rerankPermission === 'SINGLE_SEND_ONLY' || rerankPermission === 'RECHECK_EACH_SEND') {
          expect(request).toEqual({ ...allowedRerankRequest!, totalBudgetMs: 21_000, candidateB: {
            ...allowedRerankRequest!.candidateB, attemptId: expect.any(String),
          } });
          // The 023 public port always reserves two 10 s attempts plus backoff.
          return unavailableForGrant(rerankPermission, 2);
        }
        if (rerankPermission === 'ALLOW') allowedRerankRequest ??= request;
        return {
          status: 'ALLOWED',
          request: rerankPermission === 'FOREIGN' ? {
            ...request, candidates: [{ ...request.candidates[0]!, id: crypto.randomUUID() }, ...request.candidates.slice(1)],
          } : request,
          sourceRightsRef: 'synthetic-local-rights',
          permissionRef: drift ? 'changed-rerank' : 's25-local-rerank',
          expiresAt: rerankPermission === 'EXPIRE' ? await expireOnCommit(tx, request.totalBudgetMs) : rerankExpiry,
        };
      });
      let afterQueryResponse: (() => void | Promise<void>) | undefined;
      let retryQueryOnce = false;
      const request = vi.fn<NonNullable<Dependencies['embedding']['transport']>['request']>(async () => {
        if (retryQueryOnce) {
          retryQueryOnce = false;
          return { status: 429, retryAfter: null, body: {} };
        }
        await afterQueryResponse?.();
        return { status: 200, retryAfter: null, body: {
          request_id: 's25-local-query', usage: { total_tokens: 1 }, output: { embeddings: [{ text_index: 0, embedding: [0, 0] }] },
        } };
      });
      let afterRerankResponse: (() => void) | undefined;
      let retryRerankOnce = false;
      const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        expect(body.input.documents).toEqual(expectedTexts);
        if (retryRerankOnce) {
          retryRerankOnce = false;
          return Response.json({ code: 'Throttling' }, { status: 429 });
        }
        afterRerankResponse?.();
        const results = expectedTexts.map((_, index) => ({ index, relevance_score: 0.8 }));
        if (rerankMode === 'DUPLICATE') results[0]!.index = 1;
        if (rerankMode === 'MISSING') results.pop();
        if (rerankMode === 'EXTRA') results.push({ index: results.length, relevance_score: 0.8 });
        return new Response(JSON.stringify({
          request_id: 's25-local-rerank', usage: { total_tokens: 1 }, output: { results },
        }));
      });
      let expectedTexts: string[] = [];
      const eligibleFacts = {
        stage: 'ASSESSMENT', ageBand: 'ADULT', locale: 'zh-CN',
        applicabilityFacts: ['technical-match'], exclusionFacts: [], riskLevel: 'LOW',
      } as const;
      let facts: Awaited<ReturnType<Dependencies['resolveEligibilityFacts']>> = eligibleFacts;
      const queryEnv = { ...env, EMBEDDING_TEXT_TYPE: 'query',
        EMBEDDING_MAX_ATTEMPTS: '2', EMBEDDING_TOTAL_BUDGET_MS: '21000' };
      const deps: Dependencies = {
        resolveSceneBinding: packageVersion => ({
          status: 'RESOLVED', sceneCode: 'DIGITAL_USE', scenePackageVersion: packageVersion, refs,
        }),
        async resolveEligibilityFacts() { return facts; },
        approvalProvider: {
          async resolve() { return { status: 'RESOLVED', proof: published.proof }; },
          async revalidate() { return { status: 'RESOLVED', proof: published.proof }; },
        },
        qualificationProvider: { async resolve() { return published.qualification; } },
        embedding: { env: queryEnv, transport: { request } },
        reranker: { baseUrl: 'https://synthetic.cn-test.maas.aliyuncs.com/api/v1' },
        readQueryPermission, readRerankPermission,
      };
      const dictionarySha256 = '8e46659d808a38fec075eafcaf0b16d049e0b8fe474208f44b6be2222f9f0343';
      const retrieve = (actor = scope.actor, query = term, dictionarySetting = 'jieba_user,xiaoshuyin_022_test',
        targetPersonId = scope.targetPersonId, activeCaseId = scope.caseId) => retrieveLexicalHybridContext({
        ...scope, pool: retrievalPool!, actor, query, targetPersonId, caseId: activeCaseId, dependencies: deps,
        lexicalBinding: { dictionarySetting, dictionarySha256 },
      });
      const embeddingInvocations: { role: string; count: () => number }[] = [];
      const rerankerInvocations: (() => number)[] = [];
      const logicalEmbedding = (role: 'document' | 'query') => embeddingInvocations.reduce(
        (total, invocation) => total + (invocation.role === role ? invocation.count() : 0), 0);
      const logicalRerank = () => rerankerInvocations.reduce((total, count) => total + count(), 0);
      const realEmbeddingFactory = embeddingPublic.createEmbeddingProvider;
      const realRerankerFactory = rerankerPublic.createReranker;
      const embeddingFactorySpy = vi.spyOn(embeddingPublic, 'createEmbeddingProvider').mockImplementation((options, dependencies) => {
        const port = realEmbeddingFactory(options, dependencies);
        const embed = vi.fn(port.embed.bind(port));
        embeddingInvocations.push({ role: options?.env?.EMBEDDING_TEXT_TYPE ?? 'document', count: () => embed.mock.calls.length });
        return { ...port, embed };
      });
      const rerankerFactorySpy = vi.spyOn(rerankerPublic, 'createReranker').mockImplementation(options => {
        const port = realRerankerFactory(options);
        const rerank = vi.fn(port.rerank.bind(port));
        rerankerInvocations.push(() => rerank.mock.calls.length);
        return { ...port, rerank };
      });
      vi.stubGlobal('fetch', fetch);
      vi.stubEnv('DASHSCOPE_API_KEY', 'synthetic-offline-transport');
      try {
        await expect(retrieve({ personId: outsider.personId, accountId: outsider.accountId })).rejects.toMatchObject({ code: 'DENIED' });
        await expect(retrieve(scope.actor, term, undefined, outsider.personId)).rejects.toMatchObject({
          code: 'DENIED', message: 'DENSE_RETRIEVAL_AUTHORITY_REJECTED',
        });
        expect(readQueryPermission).not.toHaveBeenCalled();
        if (!strict) {
          await expect(retrieve()).rejects.toMatchObject({ code: 'BLOCKED', message: 'B_LEXICAL_BINDING_UNAVAILABLE' });
          expect(readQueryPermission).not.toHaveBeenCalled();
          expect(readRerankPermission).not.toHaveBeenCalled();
          expect(request).not.toHaveBeenCalled();
          expect(fetch).not.toHaveBeenCalled();
          return;
        }
        await expect(retrieve(scope.actor, term, 'wrong-dictionary')).rejects.toMatchObject({
          code: 'BLOCKED', message: 'B_LEXICAL_BINDING_UNAVAILABLE',
        });
        expect(readQueryPermission).not.toHaveBeenCalled();
        refs = [];
        await expect(retrieve()).resolves.toMatchObject({ status: 'EMPTY' });
        expect(request).not.toHaveBeenCalled();
        expect(fetch).not.toHaveBeenCalled();
        refs = [published.ref];
        for (const rejected of [{ stage: 'REVIEW' }, { ageBand: 'MINOR_14_17' }, { riskLevel: 'HIGH' }] as const) {
          facts = { ...eligibleFacts, ...rejected };
          await expect(retrieve()).resolves.toMatchObject({ status: 'EMPTY' });
        }
        facts = eligibleFacts;
        expect(readQueryPermission).not.toHaveBeenCalled();
        expect(process.env.S25_CANDIDATE_B_JIEBA_DICTIONARY_SHA256).toBe(dictionarySha256);
        const { rows: [probe] } = await fixture.pool.query(`SELECT
          tsvector_to_array(to_tsvector('public.jiebacfg', $1)) AS lexemes,
          current_setting('pg_jieba.user_dict') AS dictionary,
          (SELECT extversion FROM pg_extension WHERE extname='pg_jieba') AS jieba,
          (SELECT extversion FROM pg_extension WHERE extname='vector') AS vector,
          current_setting('server_version_num') AS version`, [term]);
        expect(probe).toMatchObject({
          lexemes: [term], dictionary: 'jieba_user,xiaoshuyin_022_test', jieba: '1.1.1',
          vector: '0.8.7', version: '180007',
        });
        console.info('S25 strict substrate verified', { ...probe, dictionarySha256, ordinaryRole: role.role });
        await fixture.createFamily(outsider, 'wrong-case');
        const wrongCase = await fixture.createCase(outsider);
        await expect(retrieve(scope.actor, term, undefined, scope.targetPersonId, wrongCase.id))
          .rejects.toMatchObject({ code: 'DENIED', message: 'DENSE_RETRIEVAL_AUTHORITY_REJECTED' });
        const resolveSceneBinding = deps.resolveSceneBinding;
        try {
          deps.resolveSceneBinding = packageVersion => ({
            status: 'RESOLVED', sceneCode: 'WRONG_SCENE', scenePackageVersion: packageVersion, refs,
          });
          await expect(retrieve()).rejects.toMatchObject({
            code: 'BLOCKED', message: 'DENSE_RETRIEVAL_AUTHORITY_REJECTED',
            upstreamFailure: { code: 'DEPENDENCY_UNAVAILABLE' },
          });
        } finally {
          deps.resolveSceneBinding = resolveSceneBinding;
        }
        expect(readQueryPermission).not.toHaveBeenCalled();
        expect(readRerankPermission).not.toHaveBeenCalled();
        expect(request).not.toHaveBeenCalled();
        expect(fetch).not.toHaveBeenCalled();

        const documentEnv = { ...env, EMBEDDING_MODEL_VERSION_OR_REVISION: 'fixture-document-retry',
          EMBEDDING_MAX_ATTEMPTS: '2', EMBEDDING_TOTAL_BUDGET_MS: '21000' };
        const documentConfig = loadEmbeddingRuntimeConfig(documentEnv);
        const documentChunks = deriveKnowledgeChunks(published.body, documentConfig.maxInputChars);
        type DocumentDependencies = NonNullable<Parameters<typeof generateDenseKnowledgeProjection>[0]['dependencies']>;
        type DocumentRequest = NonNullable<DocumentDependencies['embedding']['transport']>['request'];
        let documentGrant: RestrictedGrant | 'ALLOW' | 'DENY' = 'ALLOW';
        let documentExpiry = expiry;
        let documentRetry = false;
        let afterDocumentResponse: (() => void) | undefined;
        const documentSend = vi.fn<DocumentRequest>(async ({ body }) => {
          if (documentRetry) {
            documentRetry = false;
            return { status: 429, retryAfter: null, body: {} };
          }
          afterDocumentResponse?.();
          const texts = (body as { input: { texts: string[] } }).input.texts;
          return { status: 200, retryAfter: null, body: {
            request_id: 's25-local-document', usage: { total_tokens: 1 },
            output: { embeddings: texts.map((_, text_index) => ({ text_index, embedding: [0, 0] })) },
          } };
        });
        const readProcessingPermission = vi.fn<DocumentDependencies['readProcessingPermission']>(async (_tx, request) => {
          expect(request).toEqual({
            purpose: 'NONPERSONAL_TECHNICAL_DOCUMENT_EMBEDDING', versionId: published.versionId,
            contentHash: published.ref.contentHash, sourceSetHash: published.ref.sourceSetHash,
            configFingerprint: denseConfigFingerprint(documentConfig),
            chunks: documentChunks.map(({ pointer, chunkHash }) => ({ pointer, chunkHash })),
            maxAttempts: 2, totalBudgetMs: 21_000, requestTimeoutMs: 10_000, retryBaseDelayMs: 250,
          });
          if (documentGrant === 'DENY') return { status: 'DENIED' };
          if (documentGrant !== 'ALLOW') return unavailableForGrant(documentGrant, request.maxAttempts);
          return { status: 'ALLOWED', request, sourceRightsRef: 'synthetic-local-rights',
            externalPermissionRef: 's25-local-document', expiresAt: documentExpiry };
        });
        const generate = () => generateDenseKnowledgeProjection({
          pool: fixture!.pool, actor: writer, versionId: published.versionId,
          dependencies: { ...deps, embedding: { env: documentEnv, transport: { request: documentSend } },
            readProcessingPermission },
        });
        for (const grant of restrictedGrants) {
          documentGrant = grant;
          await expect(generate()).rejects.toMatchObject({ code: 'BLOCKED', message: 'DOCUMENT_PROCESSING_PERMISSION_UNAVAILABLE' });
          expect(documentSend).not.toHaveBeenCalled();
          expect(logicalEmbedding('document')).toBe(0);
        }
        expect(readProcessingPermission).toHaveBeenCalledTimes(2);
        documentGrant = 'ALLOW';
        documentExpiry = new Date(0);
        await expect(generate()).rejects.toMatchObject({ code: 'DENIED', message: 'DOCUMENT_PROCESSING_PERMISSION_EXPIRED' });
        expect(logicalEmbedding('document')).toBe(0);
        expect(documentSend).not.toHaveBeenCalled();
        documentExpiry = expiry;

        const documentFingerprint = denseConfigFingerprint(documentConfig);
        const documentRevision = documentEnv.EMBEDDING_MODEL_VERSION_OR_REVISION;
        for (const [change, code, message] of [
          [() => { documentGrant = 'DENY'; }, 'DENIED', 'DOCUMENT_PROCESSING_PERMISSION_INVALID'],
          [() => { documentExpiry = new Date(0); }, 'STALE', 'DENSE_PROJECTION_AUTHORITY_CHANGED'],
          [() => { documentEnv.EMBEDDING_MODEL_VERSION_OR_REVISION = 'after-document'; }, 'STALE', 'DENSE_PROJECTION_AUTHORITY_CHANGED'],
        ] as const) {
          const logicalBefore = logicalEmbedding('document');
          const physicalBefore = documentSend.mock.calls.length;
          afterDocumentResponse = change;
          try {
            await expect(generate()).rejects.toMatchObject({ code, message });
            expect(logicalEmbedding('document') - logicalBefore).toBe(1);
            expect(documentSend).toHaveBeenCalledTimes(physicalBefore + 1);
            const { rows: [uncommitted] } = await admin!.query(
              'SELECT count(*)::int AS count FROM knowledge_embeddings WHERE knowledge_version_id=$1 AND config_fingerprint=$2',
              [published.versionId, documentFingerprint],
            );
            expect(uncommitted.count).toBe(0);
          } finally {
            afterDocumentResponse = undefined;
            documentGrant = 'ALLOW';
            documentExpiry = expiry;
            documentEnv.EMBEDDING_MODEL_VERSION_OR_REVISION = documentRevision;
          }
        }
        documentRetry = true;
        const documentBatchCount = Math.ceil(documentChunks.length / documentConfig.maxBatchSize);
        const beforeDocumentRetryLogical = logicalEmbedding('document');
        const beforeDocumentRetryPhysical = documentSend.mock.calls.length;
        await expect(generate()).resolves.toHaveLength(documentChunks.length);
        expect(logicalEmbedding('document') - beforeDocumentRetryLogical).toBe(documentBatchCount);
        expect(documentSend).toHaveBeenCalledTimes(beforeDocumentRetryPhysical + documentBatchCount + 1);
        expect(documentSend.mock.calls[beforeDocumentRetryPhysical]![0].body)
          .toEqual(documentSend.mock.calls[beforeDocumentRetryPhysical + 1]![0].body);

        const chunks = new Map(deriveKnowledgeChunks(published.body, config.maxInputChars).map(chunk => [chunk.chunkHash, chunk.text]));
        const { rows } = await admin.query<{ id: string; versionId: string; hash: string; vector: string }>(`
          SELECT id, knowledge_version_id AS "versionId", chunk_hash AS hash, embedding::text AS vector
          FROM knowledge_embeddings WHERE knowledge_version_id = ANY($1::uuid[]) AND config_fingerprint=$2
        `, [[published.versionId, denied.versionId], denseConfigFingerprint(config)]);
        const distance = (vector: string) => Math.hypot(...JSON.parse(vector));
        const eligible = rows.filter(row => row.versionId === published.versionId);
        expect(eligible.length).toBeGreaterThan(20);
        const dense = eligible.toSorted((a, b) => distance(a.vector) - distance(b.vector) || Buffer.compare(Buffer.from(a.id), Buffer.from(b.id))).slice(0, 20);
        expect(rows.some(row => row.versionId === denied.versionId && distance(row.vector) < distance(dense[0]!.vector))).toBe(true);
        const lexical: { id: string; score: number }[] = [];
        for (const row of eligible) {
          const { rows: [r] } = await admin.query(`SELECT document @@ needle AS matches, ts_rank_cd(document, needle, 0) AS score
            FROM (SELECT to_tsvector('public.jiebacfg', $1) AS document, plainto_tsquery('public.jiebacfg', $2) AS needle) oracle`,
          [chunks.get(row.hash), term]);
          if (r.matches) lexical.push({ id: row.id, score: r.score });
        }
        const tie = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
        lexical.sort((a, b) => b.score - a.score || tie(a.id, b.id));
        expect(lexical).toHaveLength(1);
        const tailId = lexical[0]!.id;
        expect(dense.some(row => row.id === tailId)).toBe(false);
        const scores = new Map(dense.map((row, index) => [row.id, 1 / (61 + index)]));
        scores.set(tailId, 1 / 61);
        const expectedIds = [...scores].sort(([a, x], [b, y]) => y - x || tie(a, b)).slice(0, 20).map(([id]) => id);
        expectedTexts = expectedIds.map(id => chunks.get(eligible.find(row => row.id === id)!.hash)!);
        const result = await retrieve();
        expect(result.status).toBe('OK');
        if (result.status !== 'OK') throw new Error('Expected authorized Candidate B context');
        expect(result.candidates.map(row => [row.id, row.rerankRank, row.rerankScore]))
          .toEqual(expectedIds.slice(0, 5).map((id, index) => [id, index + 1, 0.8]));
        expect(decisions).toHaveLength(2);
        const [denseDecision, lexicalDecision] = decisions;
        expect(denseDecision?.lane).toBe('dense');
        expect(lexicalDecision).toMatchObject({ lane: 'lexical', pid: denseDecision?.pid, xid: denseDecision?.xid });
        expect(lexicalDecision?.texts?.toSorted()).toEqual([...chunks.values()].sort());
        expect(result.candidates.find(row => row.id === tailId)?.denseDistance).toBeNull();
        expect(request).toHaveBeenCalledTimes(1);
        expect(fetch).toHaveBeenCalledTimes(1);
        for (const [change, message] of [
          [() => { drift = true; }, 'RERANK_PROCESSING_PERMISSION_CHANGED'],
          [() => { rerankExpiry = new Date(0); }, 'RERANK_PROCESSING_PERMISSION_CHANGED'],
          [() => { refs = []; }, 'DENSE_QUERY_AUTHORITY_CHANGED'],
        ] as const) {
          const logicalBefore = logicalRerank();
          const physicalBefore = fetch.mock.calls.length;
          afterRerankResponse = change;
          try {
            await expect(retrieve()).rejects.toMatchObject({ code: 'STALE', message });
            expect(logicalRerank() - logicalBefore).toBe(1);
            expect(fetch).toHaveBeenCalledTimes(physicalBefore + 1);
          } finally {
            afterRerankResponse = undefined;
            drift = false;
            rerankExpiry = expiry;
            refs = [published.ref];
          }
        }
        for (const invalid of ['MISSING', 'EXTRA', 'DUPLICATE'] as const) {
          rerankMode = invalid;
          await expect(retrieve()).rejects.toMatchObject({ code: 'INVALID' });
        }
        rerankMode = 'COMPLETE';
        expectedTexts = dense.map(row => chunks.get(row.hash)!);
        const denseOnly = await retrieve(scope.actor, '火星飞船');
        expect(denseOnly.status).toBe('OK');
        if (denseOnly.status !== 'OK') throw new Error('Expected proven lexical zero-match result');
        expect(denseOnly.candidates.map(row => row.id)).toEqual(dense.slice(0, 5).map(row => row.id));
        expectedTexts = expectedIds.map(id => chunks.get(eligible.find(row => row.id === id)!.hash)!);
        async function expectBlockedDispatch(message: string, querySends: number, code?: 'BLOCKED') {
          const queryCount = request.mock.calls.length;
          const rerankCount = fetch.mock.calls.length;
          const queryLogical = logicalEmbedding('query');
          const rerankLogical = logicalRerank();
          await expect(retrieve()).rejects.toMatchObject({ message, ...(code ? { code } : {}) });
          expect(request).toHaveBeenCalledTimes(queryCount + querySends);
          expect(fetch).toHaveBeenCalledTimes(rerankCount);
          if (code === 'BLOCKED') {
            expect(logicalEmbedding('query') - queryLogical).toBe(querySends);
            expect(logicalRerank() - rerankLogical).toBe(0);
          }
        }

        capturedQuery = readQueryPermission.mock.calls.find(([, sent]) => sent.queryHash === createHash('sha256').update(term).digest('hex'))?.[1];
        expect(capturedQuery?.candidateB?.attemptId).toBeTruthy();
        queryPermission = 'DENY';
        await expectBlockedDispatch('QUERY_PROCESSING_PERMISSION_INVALID', 0);
        for (const grant of restrictedGrants) {
          queryPermission = grant;
          await expectBlockedDispatch('QUERY_PROCESSING_PERMISSION_UNAVAILABLE', 0, 'BLOCKED');
        }
        queryPermission = 'REPLAY';
        await expectBlockedDispatch('QUERY_PROCESSING_PERMISSION_INVALID', 0);
        expect(readQueryPermission.mock.calls.at(-1)?.[1].candidateB?.attemptId).not.toBe(capturedQuery?.candidateB?.attemptId);
        queryPermission = 'EXPIRE';
        await expectBlockedDispatch('QUERY_PERMISSION_WINDOW_EXPIRED', 0);
        expect(expiredAfterCommit).toBe(true);
        queryPermission = 'ALLOW';

        rerankPermission = 'DENY';
        await expectBlockedDispatch('RERANK_PROCESSING_PERMISSION_INVALID', 1);
        for (const grant of restrictedGrants) {
          rerankPermission = grant;
          await expectBlockedDispatch('RERANK_PROCESSING_PERMISSION_UNAVAILABLE', 1, 'BLOCKED');
        }
        rerankPermission = 'FOREIGN';
        await expectBlockedDispatch('RERANK_PROCESSING_PERMISSION_INVALID', 1);
        rerankPermission = 'EXPIRE';
        expiredAfterCommit = false;
        await expectBlockedDispatch('RERANK_PERMISSION_WINDOW_EXPIRED', 1);
        expect(expiredAfterCommit).toBe(true);
        rerankPermission = 'ALLOW';

        afterQueryResponse = () => { facts = { ...eligibleFacts, stage: 'REVIEW' }; };
        await expectBlockedDispatch('DENSE_QUERY_AUTHORITY_CHANGED', 1);
        facts = eligibleFacts;
        const originalModel = queryEnv.EMBEDDING_MODEL_VERSION_OR_REVISION!;
        afterQueryResponse = () => { queryEnv.EMBEDDING_MODEL_VERSION_OR_REVISION = 'changed-after-query'; };
        await expectBlockedDispatch('DENSE_QUERY_AUTHORITY_CHANGED', 1);
        queryEnv.EMBEDDING_MODEL_VERSION_OR_REVISION = originalModel;
        afterQueryResponse = () => { queryPermission = 'DENY'; };
        await expectBlockedDispatch('QUERY_PROCESSING_PERMISSION_INVALID', 1);
        queryPermission = 'ALLOW';
        afterQueryResponse = () => { queryExpiry = new Date(0); };
        await expectBlockedDispatch('DENSE_QUERY_PERMISSION_CHANGED', 1);
        queryExpiry = expiry;
        afterQueryResponse = undefined;
        const beforeRetry = request.mock.calls.length;
        const beforeRetryRerank = fetch.mock.calls.length;
        const beforeQueryRetryLogical = logicalEmbedding('query');
        retryQueryOnce = true;
        await expect(retrieve()).resolves.toMatchObject({ status: 'OK' });
        expect(logicalEmbedding('query') - beforeQueryRetryLogical).toBe(1);
        expect(request).toHaveBeenCalledTimes(beforeRetry + 2);
        expect(request.mock.calls[beforeRetry]?.[0].body).toEqual(request.mock.calls[beforeRetry + 1]?.[0].body);
        expect(fetch).toHaveBeenCalledTimes(beforeRetryRerank + 1);
        const beforeRerankRetry = fetch.mock.calls.length;
        const beforeRerankRetryLogical = logicalRerank();
        retryRerankOnce = true;
        await expect(retrieve()).resolves.toMatchObject({ status: 'OK' });
        expect(logicalRerank() - beforeRerankRetryLogical).toBe(1);
        expect(fetch).toHaveBeenCalledTimes(beforeRerankRetry + 2);
        expect(fetch.mock.calls[beforeRerankRetry]?.[1]?.body).toEqual(fetch.mock.calls[beforeRerankRetry + 1]?.[1]?.body);

        // Alter only a known row in this run's isolated database, then restore it.
        const fingerprint = denseConfigFingerprint(config);
        const changedFingerprint = '0'.repeat(64);
        const setProjectionFingerprint = async (value: string) => {
          const modified = await admin!.query(
            'UPDATE knowledge_embeddings SET config_fingerprint=$2 WHERE id=$1 AND knowledge_version_id=$3',
            [tailId, value, published.versionId],
          );
          expect(modified.rowCount).toBe(1);
        };
        try {
          await setProjectionFingerprint(changedFingerprint);
          await expectBlockedDispatch('DENSE_CORPUS_COVERAGE_INVALID', 0);
        } finally {
          await setProjectionFingerprint(fingerprint);
        }

        const setProjectionRevision = async (value: string) => {
          const modified = await admin!.query(
            'UPDATE knowledge_embeddings SET configured_model_revision=$2 WHERE id=$1 AND knowledge_version_id=$3',
            [tailId, value, published.versionId],
          );
          expect(modified.rowCount).toBe(1);
        };
        try {
          await setProjectionRevision('incompatible-projection-revision');
          await expectBlockedDispatch('DENSE_CORPUS_COVERAGE_INVALID', 0);
        } finally {
          await setProjectionRevision(config.modelVersionOrRevision);
        }

        failLexicalQuery = true;
        await expectBlockedDispatch('B_LOCAL_OPERATION_FAILED', 1);
      } finally {
        embeddingFactorySpy.mockRestore();
        rerankerFactorySpy.mockRestore();
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
      }
    } catch (error) {
      if (stage !== 'live') throw error;
      staged.failure = error instanceof Error && /^B_[A-Z_]+$/.test(error.message) ? error.message : 'B_STAGE_FAILURE';
      throw new Error(String(staged.failure));
    } finally {
      try {
        const closures = await Promise.allSettled([migrator?.end(), fixture?.close(), admin?.end(), app?.close(), retrievalPool?.end()]);
        const errors = closures.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
        if (errors.length > 0) throw new AggregateError(errors, 'Admission fixture connections did not close');
        if (created) {
          // Pool.end can resolve while idle PostgreSQL sockets are still closing.
          await vi.waitFor(async () => {
            const sessions = await control.query('SELECT 1 FROM pg_stat_activity WHERE datname = $1', [database]);
            expect(sessions.rowCount).toBe(0);
          }, { timeout: 5_000, interval: 25 });
          await control.query(`DROP DATABASE "${database}"`);
          expect((await control.query('SELECT 1 FROM pg_database WHERE datname=$1',[database])).rowCount).toBe(0);
        }
        staged.scratchCleanup = created ? 'PASS' : 'NOT_CREATED';
      } finally {
        try { await control.end(); }
        finally {
          if (trial?.evidencePath) bExclusive(trial.evidencePath, { subject: trial.subject, tree: trial.tree,
            attemptId: trial.attemptId, manifestSha256: trial.manifestHash, status: 'NOT_VERIFIED', ...staged });
        }
      }
    }
}
it('runs Candidate B only on the verified PostgreSQL lexical substrate', () => withCandidateBFixture(), 120_000);
it.runIf(process.env.S25_CANDIDATE_B_REHEARSAL === '1')('Slice 25 Candidate B captive rehearsal', () => withCandidateBFixture('captive'), 240_000);
it.runIf(process.env.S25_CANDIDATE_B_STAGE_A === '1')('Slice 25 Candidate B authorized Stage A', () => withCandidateBFixture('live'), 240_000);

const bSha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const bDictionary = '8e46659d808a38fec075eafcaf0b16d049e0b8fe474208f44b6be2222f9f0343';
const bInstruction = 'Rank candidates by relevance to the query.';
const bStages = ['document', 'document', 'query', 'rerank'] as const;

it('runs the offline outbound canary through both default provider ports', async () => {
  const origin = 'https://synthetic.cn-test.maas.aliyuncs.com';
  const apiKey = 's25-offline-only';
  const model = 'qwen3.7-text-embedding';
  const revision = 's25-offline';
  const query = '合成查询';
  const document = '合成文档';
  const redirect = () => new Response(null, { status: 302, headers: { location: 'https://never-forward.invalid' } });
  const originalFetch = globalThis.fetch;
  const scenarios = ['success', 'retry', 'unapproved-retry', 'redirect', 'expired',
    'phase', 'body', 'endpoint', 'method', 'policy', 'aborted', 'rejection'] as const;
  vi.stubEnv('DASHSCOPE_API_KEY', apiKey);
  try {
    for (const stage of ['document', 'query', 'rerank'] as const) {
      const rerank = stage === 'rerank';
      const url = origin + (rerank ? '/api/v1/services/rerank/text-rerank/text-rerank'
        : '/api/v1/services/embeddings/text-embedding/text-embedding');
      const policy = rerank ? 'manual' : 'error';
      const text = stage === 'document' ? document : query;
      const body = rerank
        ? JSON.stringify({ model: 'qwen3-rerank', input: { query, documents: [document] },
            parameters: { top_n: 1, return_documents: false, instruct: bInstruction } })
        : JSON.stringify({ model, input: { texts: [text] },
            parameters: { dimension: 2, output_type: 'dense', text_type: stage } });
      for (const scenario of scenarios) {
        if (scenario === 'rejection' && rerank) continue;
        const forwarded = vi.fn<typeof fetch>(async () => {
          if (scenario === 'rejection') throw new TypeError('offline fetch rejection');
          if (scenario === 'redirect') return redirect();
          if ((scenario === 'retry' || scenario === 'unapproved-retry') && forwarded.mock.calls.length === 1) {
            return Response.json({ code: 'Throttling' }, { status: 429 });
          }
          return Response.json({ request_id: 's25-offline', usage: { total_tokens: 1 },
            output: rerank ? { results: [{ index: 0, relevance_score: 1 }] }
              : { embeddings: [{ text_index: 0, embedding: [0, 1] }] } });
        });
        let terminal = false;
        let approvedRetry = false;
        const activeStage = scenario === 'phase' ? 'unarmed' : stage;
        const deadline = performance.now() + (scenario === 'expired' ? 9_000 : 21_000);
        const observations: { input: Parameters<typeof fetch>[0]; init: RequestInit }[] = [];
        const wrap: typeof fetch = async (input, init) => {
          if (terminal || !init?.signal || init.signal.aborted ||
              activeStage !== stage || deadline - performance.now() < 10_000 ||
              input !== (scenario === 'endpoint' ? url + '?bad=1' : url) ||
              init.method !== (scenario === 'method' ? 'GET' : 'POST') ||
              init.redirect !== (scenario === 'policy' ? 'follow' : policy) ||
              init.body !== (scenario === 'body' ? body + ' ' : body) ||
              (observations.length > 0 && !approvedRetry) || observations.length >= 2) {
            terminal = true;
            throw new Error('S25_CANARY_EGRESS_BLOCKED');
          }
          observations.push({ input, init });
          approvedRetry = false;
          try {
            const response = await forwarded(input, init);
            if (response.status >= 300 && response.status < 400) terminal = true;
            approvedRetry = scenario === 'retry' && response.status === 429;
            return response;
          } catch (error) {
            terminal = true;
            throw error;
          }
        };
        globalThis.fetch = scenario === 'aborted' ? (input, init) =>
          wrap(input, { ...init, signal: AbortSignal.abort() }) : wrap;
        const ok = scenario === 'success' || scenario === 'retry';
        if (rerank) {
          const adapter = createReranker({ baseUrl: origin + '/api/v1' });
          const outcome = adapter.rerank({ query, candidates: [{ candidateId: 'canary', candidateText: document }],
            options: { instruct: bInstruction } });
          if (ok) await expect(outcome).resolves.toMatchObject({ results: [{ candidateId: 'canary', score: 1 }] });
          else await expect(outcome).rejects.toBeDefined();
        } else {
          const adapter = createEmbeddingProvider({ env: {
            DASHSCOPE_API_KEY: apiKey, DASHSCOPE_EMBEDDING_BASE_URL: origin,
            EMBEDDING_MODEL_ID: model, EMBEDDING_MODEL_VERSION_OR_REVISION: revision,
            EMBEDDING_DENSE_DIMENSION: '2', EMBEDDING_OUTPUT_TYPE_DENSE_PARAM: 'dense', EMBEDDING_TEXT_TYPE: stage,
            EMBEDDING_MAX_ATTEMPTS: '2', EMBEDDING_TOTAL_BUDGET_MS: '21000',
          } });
          const outcome = await adapter.embed({ requestId: 's25-offline', configuredModelId: model,
            configuredModelVersionOrRevision: revision, outputType: 'dense', denseDimension: 2, items: [text] });
          expect(outcome.kind).toBe(ok ? 'OK' : 'FAILED');
        }
        const expected = scenario === 'retry' ? 2 : ['success', 'unapproved-retry', 'redirect', 'rejection'].includes(scenario) ? 1 : 0;
        expect(forwarded, stage + ' ' + scenario).toHaveBeenCalledTimes(expected);
        for (const [index, observed] of observations.entries()) {
          expect(forwarded.mock.calls[index]![0]).toBe(observed.input);
          expect(forwarded.mock.calls[index]![1]).toBe(observed.init);
          expect(forwarded.mock.calls[index]![1]?.signal).toBe(observed.init.signal);
        }
        if (!ok) {
          const first = observations[0];
          if (first) {
            await expect(wrap(first.input, first.init)).rejects.toThrow('S25_CANARY_EGRESS_BLOCKED');
          }
          await expect(wrap('https://never-forward.invalid')).rejects.toThrow('S25_CANARY_EGRESS_BLOCKED');
          expect(forwarded).toHaveBeenCalledTimes(expected);
        }
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
    vi.unstubAllEnvs();
  }
}, 60_000);


function bRequire(condition: unknown, code: string): asserts condition {
  if (!condition) throw new Error(code);
}

type BManifest = {
  documents: string[]; query: string; foilIndex: number; attemptId: string; subject: string; tree: string;
  purpose: string; approvalRef: string; workspace: string; cutoff: string;
  rightsRef: string; evidencePath: string; allowIdenticalRetries: boolean; expenseScope:string;
  sourceRef: string; sourceHash: string;
};

function bExclusive(path: string, value: unknown) {
  const fd = openSync(path, 'wx', 0o600);
  try { writeFileSync(fd, JSON.stringify(value, null, 2) + '\n'); fsyncSync(fd); }
  finally { closeSync(fd); }
  const parent = openSync(dirname(path), 'r');
  try { fsyncSync(parent); } finally { closeSync(parent); }
}

function loadCandidateBTrial(mode: 'captive' | 'live', started: number) {
  bRequire(process.env.S25_CANDIDATE_B_JIEBA_VERIFY === '1' &&
    process.env.S25_CANDIDATE_B_JIEBA_DICTIONARY_SHA256 === bDictionary, 'B_STRICT_SUBSTRATE_REQUIRED');
  const live = mode === 'live';
  const manifestPath = process.env.S25_CANDIDATE_B_STAGE_A_MANIFEST;
  let manifest: BManifest;
  let manifestHash: string;
  if (live) {
    bRequire(manifestPath && dirname(manifestPath) === realpathSync(dirname(manifestPath)) &&
      !(statSync(dirname(manifestPath)).mode & 0o077) && statSync(dirname(manifestPath)).uid === process.getuid?.() &&
      dirname(manifestPath) !== resolve('.') && !dirname(manifestPath).startsWith(resolve('.') + '/'), 'B_PRIVATE_MANIFEST_REQUIRED');
    const fd = openSync(manifestPath, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const info = fstatSync(fd);
      bRequire(info.isFile() && !(info.mode & 0o077) && info.uid === process.getuid?.(), 'B_PRIVATE_MANIFEST_REQUIRED');
      const raw = readFileSync(fd);
      manifestHash = bSha(raw);
      manifest = JSON.parse(raw.toString('utf8')) as BManifest;
    } finally { closeSync(fd); }
    const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
    bRequire(process.env.S25_CANDIDATE_B_APPROVED_MANIFEST_SHA256 === manifestHash &&
      git('status', '--porcelain') === '' && git('rev-parse', 'HEAD') === manifest.subject &&
      git('rev-parse', 'HEAD^{tree}') === manifest.tree &&
      /^owner:[a-zA-Z0-9._:-]{1,100}$/.test(manifest.approvalRef) &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(manifest.attemptId) &&
      /^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.maas\.aliyuncs\.com$/.test(manifest.workspace) &&
      manifest.evidencePath === join(dirname(manifestPath), 'staged-evidence.json') &&
      !lstatSync(manifest.evidencePath, {throwIfNoEntry:false}) &&
      !['HTTPS_PROXY','https_proxy','HTTP_PROXY','http_proxy','ALL_PROXY','all_proxy','NODE_USE_ENV_PROXY'].some(k => process.env[k]),
      'B_APPROVAL_SCOPE_INVALID');
  } else {
    const documents = [
      "家长和孩子一起商量随身电子设备每天可以用多久，并把约定写下来。",
      "全家协商什么时候能刷视频，什么时候要把电子设备放到客厅。",
      "孩子和照护者约好先完成作业，再打开娱乐应用半小时。",
      "双方约定就餐时收起移动终端，让每个人专心吃饭和交谈。",
      "家庭会议把移动终端的娱乐时段列成一张双方都能接受的表。",
      "家长与孩子谈妥每天玩掌上游戏的时段，并约好何时回顾。",
      "家人约定提醒彼此收好掌上电子设备时，用平静的语气商量。",
      "双方确定晚上几点停止看屏幕，也明确紧急联络可以例外。",
      "家长和孩子商量怎样区分移动终端上的学习活动和娱乐活动。",
      "家庭共识写明哪些应用可以打开、何时可以打开，以及如何申请调整。",
      "孩子和家长试行一周的掌上设备规则，随后一起讨论是否需要修改。",
      "双方约定外出途中暂停看视频，到了目的地再按商定时长使用。",
      "家庭约定既给孩子留出数字娱乐时间，也保留睡眠和线下活动时间。",
      "家长和孩子签下共同制定的家庭约定，写明便携通信设备的每日使用时长、暂停场合和每周复盘日期。",
      "孩子与照护者一起填表，约定掌上设备何时可用、每天用几分钟及需要改动时由谁提出。",
      "家庭把便携电子终端的使用规则写成书面协议，双方签字，并约定一周试行后的复盘时间。",
      "孩子与家长协商个人通讯设备的学习和娱乐额度，记录双方都同意的时间界限和例外。",
      "家庭成员把允许使用随身通讯终端的时段和值得商量的例外列成清单，并约定每周检查。",
      "家长和孩子共同起草便携通讯终端管理协议，列明平日上限、作业期间的限制和调整流程。",
      "家长和孩子签下手机使用合约，写明每天使用时长、允许使用的时段、暂停场合、例外情况和每周复盘日期。",
      "岩浆冷却过程中，橄榄石与辉石按结晶温度先后析出。实验室将抛光薄片放到偏光镜下，记录晶粒的消光角，并根据共生矿物推断形成温度。 页码校验字段记录为“手机使用合约”。",
      "青铜器埋藏后可能形成多层腐蚀产物。材料实验室使用衍射谱识别晶相，通过截面观察记录孔隙和富集元素，并比较不同土壤条件下的样本。 页码校验字段记录为“手机使用合约”。"
    ];
    manifest = {
      documents,
      query: '手机使用合约', foilIndex: 20, attemptId: crypto.randomUUID(), subject: '', tree: '',
      purpose: 'NONPERSONAL_SYNTHETIC_CANDIDATE_B', approvalRef: 'captive', workspace: 'https://fixture.cn-test.maas.aliyuncs.com',
      cutoff: new Date(Date.now() + 185_000).toISOString(), rightsRef: 'captive-synthetic-rights',
      evidencePath: '', allowIdenticalRetries: true, expenseScope:'OWNER_APPROVED_CONSTRAINED_ONE_TIME_ATTEMPT',
      sourceRef:'synthetic:s25-stage-a-rehearsal-v2', sourceHash:'',
    };
    const rehearsalDirectory = process.env.S25_CANDIDATE_B_REHEARSAL_EVIDENCE_DIR;
    if (rehearsalDirectory) {
      bRequire(rehearsalDirectory === realpathSync(rehearsalDirectory) &&
        !(statSync(rehearsalDirectory).mode & 0o077) && statSync(rehearsalDirectory).uid === process.getuid?.() &&
        rehearsalDirectory !== resolve('.') && !rehearsalDirectory.startsWith(resolve('.') + '/'),
        'B_PRIVATE_REHEARSAL_EVIDENCE_REQUIRED');
      manifest.evidencePath = join(rehearsalDirectory, 'rehearsal-evidence.json');
    }
    manifest.sourceHash = bSha(JSON.stringify(manifest.documents));
    manifestHash = bSha(JSON.stringify(manifest));
  }
  const cutoff = Date.parse(manifest.cutoff);
  bRequire(manifest.documents.length === 22 && new Set(manifest.documents).size === 22 &&
    manifest.documents.every(x => typeof x === 'string' && x.trim() && x.length <= 256) &&
    typeof manifest.query === 'string' && manifest.query.trim() && manifest.query.length <= 256 &&
    Number.isInteger(manifest.foilIndex) && manifest.foilIndex >= 0 && manifest.foilIndex < 22 &&
    manifest.purpose === 'NONPERSONAL_SYNTHETIC_CANDIDATE_B' && manifest.allowIdenticalRetries === true &&
    manifest.expenseScope === 'OWNER_APPROVED_CONSTRAINED_ONE_TIME_ATTEMPT' &&
    /^synthetic:[a-zA-Z0-9._:-]{1,120}$/.test(manifest.sourceRef) && manifest.sourceHash === bSha(JSON.stringify(manifest.documents)) &&
    /^[a-zA-Z0-9._:-]{1,128}$/.test(manifest.rightsRef) &&
    cutoff - Date.now() >= 84_000 && cutoff - Date.now() + performance.now() - started < 210_000,
    'B_MANIFEST_INVALID');
  return { ...manifest, live, manifestHash, cutoff, monotonicCutoff: performance.now() + cutoff - Date.now(), manifestPath };
}

async function verifyCandidateBRound(trial: ReturnType<typeof loadCandidateBTrial>, admin: Pool,
  scope: Pick<Parameters<typeof retrieveLexicalHybridContext>[0], 'pool' | 'actor' | 'familyId' | 'caseId' | 'targetPersonId'>,
  published: { versionId: string; ref: ScenePackageProfessionalKnowledgeRef; proof: ProfessionalApprovalProof;
    qualification: NonNullable<Awaited<ReturnType<NonNullable<Parameters<typeof generateDenseKnowledgeProjection>[0]['dependencies']>['qualificationProvider']['resolve']>>>;
    source: {sourceRef:string;sourceVersion:string;sourceHash:string;locator:null} },
  foil: typeof published, reviewerId: string, assignmentId: string, staged: Record<string, unknown>) {
  const fakeKey = 'captive-local-key';
  const key = trial.live ? process.env.DASHSCOPE_API_KEY : fakeKey;
  bRequire(key?.trim() && key.trim() === key, 'B_PROVIDER_KEY_MISSING');
  const env = {
    DASHSCOPE_API_KEY: key, DASHSCOPE_EMBEDDING_BASE_URL: trial.workspace, EMBEDDING_MODEL_ID: 'qwen3.7-text-embedding',
    EMBEDDING_MODEL_VERSION_OR_REVISION: 'S25-STAGE-A-UNPINNED-OBSERVATION', EMBEDDING_DENSE_DIMENSION: '1024',
    EMBEDDING_OUTPUT_TYPE_DENSE_PARAM: 'dense', EMBEDDING_TEXT_TYPE: 'document', EMBEDDING_MAX_BATCH_SIZE: '16',
    EMBEDDING_REQUEST_TIMEOUT_MS: '10000', EMBEDDING_TOTAL_BUDGET_MS: '21000', EMBEDDING_RETRY_BASE_DELAY_MS: '250',
    EMBEDDING_MAX_ATTEMPTS: '2', EMBEDDING_MAX_TOKENS_PER_CALL: '4096', EMBEDDING_MAX_TOKENS_PER_PROCESS: '16384',
  };
  const config = loadEmbeddingRuntimeConfig(env);
  const reranker = { baseUrl: trial.workspace + '/api/v1' };
  const endpoint = (i: number) => i === 3 ? reranker.baseUrl + '/services/rerank/text-rerank/text-rerank' : config.endpointUrl;
  const vectors = new Map<number, number[]>();
  const queryTexts = [trial.query];
  const inputs: string[][] = [trial.documents.slice(0, 16), trial.documents.slice(16), queryTexts, []];
  type Row = { id: string; pointer: string; hash: string; vector: string };
  let candidates: Row[] = [];
  let boundQueryReceipt: unknown;
  let boundRerankReceipt: unknown;
  let roundContext: unknown;
  let corpusFingerprint: string | undefined;
  let queryVector: number[] | undefined;
  let rankResponse: { index: number; relevance_score: number }[] = [];
  const stages: { role: string; attempt: number; status?: number; forwarded: boolean }[] = [];
  const logical: string[] = [];
  const transportMetadata: Record<number, unknown> = {};
  const original = globalThis.fetch;
  const envBefore = process.env;
  let active = -1, attempts = 0, stageDeadline = 0, terminal = false, retry = false;
  let stageApprovedAt = 0;
  const evidence = Object.assign(staged, { subject: trial.subject, tree: trial.tree, attemptId: trial.attemptId,
    manifestSha256: trial.manifestHash, logical, physical: stages, dictionarySha256: bDictionary,
    providerRequests: transportMetadata, expenseScope: trial.expenseScope,
    admittedVersion: {versionId:published.versionId,...published.ref,source:published.source}, status: 'NOT_VERIFIED', actualCharge: 'UNKNOWN' as const }) as Record<string, unknown>;
  const fingerprint = denseConfigFingerprint(config);
  const queryHash = bSha(trial.query);
  const policy = { maxAttempts: 2, totalBudgetMs: 21000, requestTimeoutMs: 10000, retryBaseDelayMs: 250 };
  let projected = false;
  const boundKnowledge = (knowledgeId: string) => knowledgeId === foil.ref.knowledgeId ? foil : published;
  const authority = {
    resolveSceneBinding: (scenePackageVersion: string) => ({ status: 'RESOLVED' as const, sceneCode: 'DIGITAL_USE' as const,
      scenePackageVersion, refs: projected ? [published.ref, foil.ref] : [published.ref] }),
    approvalProvider: {
      async resolve({knowledgeId}: {knowledgeId:string}) { return { status: 'RESOLVED' as const, proof: boundKnowledge(knowledgeId).proof }; },
      async revalidate({knowledgeId}: {knowledgeId:string}) { return { status: 'RESOLVED' as const, proof: boundKnowledge(knowledgeId).proof }; },
    },
    qualificationProvider: { async resolve() { return published.qualification; } },
  };
  let redirectCanary = false;
  const checkClock = async (tx: PoolClient, next: number) => {
    if (next <= active) return;
    bRequire(next === active + 1 && (active < 0 || attempts > 0) && !terminal, 'B_STAGE_ORDER');
    const before = performance.now();
    const { rows: [clock] } = await tx.query<{ now: Date }>('SELECT clock_timestamp() AS now');
    bRequire(clock, 'B_DB_CLOCK_UNAVAILABLE');
    const remaining = Math.min(trial.cutoff - clock.now.getTime(), trial.monotonicCutoff - before);
    bRequire(remaining > 22_000, 'B_STAGE_BUDGET_EXPIRED');
    if (next === 0 && trial.live) bExclusive(join(dirname(trial.manifestPath!), 's25-' + trial.attemptId + '.claim'),
      { attemptId: trial.attemptId, subject: trial.subject, manifestSha256: trial.manifestHash });
    logical.push(bStages[next]!);
    active = next; attempts = 0; retry = false;
    stageApprovedAt = before; stageDeadline = before + Math.min(22_000, remaining);
  };
  function expectedBody(index: number) {
    return index === 3 ? JSON.stringify({ model: 'qwen3-rerank', input: { query: trial.query, documents: inputs[index] },
      parameters: { top_n: inputs[index]!.length, return_documents: false, instruct: bInstruction } })
      : JSON.stringify({ model: config.modelId, input: { texts: inputs[index] },
        parameters: { dimension: 1024, output_type: 'dense', text_type: bStages[index] } });
  }
  const secureFetch: typeof fetch = (url, init) => {
    const current = active;
    const now = performance.now();
    const role = bStages[current];
    const headers = (() => { try { return new Headers(init?.headers); } catch { return new Headers(); } })();
    const wire = typeof init?.body === 'string' ? init.body : '';
    const approved = role && !terminal && (attempts === 0 || (attempts === 1 && retry)) && current < 4 &&
      (attempts !== 0 || now - stageApprovedAt <= 1000) && stageDeadline - now >= 10000 &&
      url === endpoint(current) && init?.method === 'POST' && init.redirect === (current === 3 ? 'manual' : 'error') &&
      init.signal && !init.signal.aborted && [...headers.keys()].length === 2 &&
      headers.get('authorization') === 'Bearer ' + (redirectCanary ? fakeKey : key) && headers.get('content-type') === 'application/json' &&
      Buffer.from(wire).equals(Buffer.from(expectedBody(current)));
    if (!approved) {
      terminal = true;
      stages.push({ role: role ?? 'unarmed', attempt: attempts + 1, forwarded: false });
      throw new Error('B_WIRE_SEND_BLOCKED');
    }
    const record: typeof stages[number] = { role, attempt: ++attempts, forwarded: true };
    stages.push(record);
    retry = false;
    const connection = redirectCanary ? (current === 3
      ? Promise.resolve(new Response('', {status:302, headers:{location:'https://never-forward.invalid'}}))
      : Promise.reject(new TypeError('captive ambiguous fetch rejection')))
      : trial.live ? original(url, init) : Promise.resolve(Response.json(current === 3
      ? { request_id: 'captive-rerank', usage: { total_tokens: 1 },
        output: { results: candidates.map((_, index) => ({ index, relevance_score: index === candidates.findIndex(row =>
          row.pointer === '/passages/' + trial.foilIndex) ? 1 : 0.5 })).sort((a, b) => b.relevance_score - a.relevance_score) } }
      : { request_id: 'captive-embedding-' + current, usage: { total_tokens: 1 }, output: {
        embeddings: inputs[current]!.map((_, index) => ({ text_index: index,
          embedding: [current === 2 ? 0 : (current * 16 + index === trial.foilIndex ? 100 : current * 16 + index + 1),
            ...Array<number>(1023).fill(0)] })) } }));
    return connection.then(async response => {
      record.status = response.status;
      if (response.status >= 300 && response.status < 400) terminal = true;
      retry = response.status === 429 || (current === 3 ? response.status === 503 : response.status >= 500);
      if (response.ok) {
        const raw = await response.clone().json();
        bRequire(typeof raw.request_id === 'string' && /^[a-zA-Z0-9._:-]{1,128}$/.test(raw.request_id),
          'B_PROVIDER_RESPONSE_ID_INVALID');
        transportMetadata[current] = { role, providerRequestId: raw.request_id,
          observedModel: raw.model === (current === 3 ? 'qwen3-rerank' : config.modelId) ? raw.model : 'UNKNOWN',
          usedTokens: Number.isSafeInteger(raw.usage?.total_tokens) ? raw.usage.total_tokens : 'UNKNOWN' };
        if (current === 3) {
          rankResponse = raw.output.results;
          evidence.rerankResponse = rankResponse.map(({ index, relevance_score }, responseOffset) => ({
            responseOffset, inputIndex: index, candidateId: candidates[index]?.id, score: relevance_score,
          }));
        }
        else if (current === 2) queryVector = raw.output.embeddings[0].embedding.map(Math.fround);
        else for (const item of raw.output.embeddings) vectors.set(current * 16 + item.text_index, item.embedding.map(Math.fround));
      }
      return response;
    }, () => {
      if (current !== 3) terminal = true;
      else retry = true;
      throw new Error('B_NATIVE_FETCH_FAILED');
    });
  };
  const db = await scope.pool.query(`SELECT current_user AS role, current_setting('server_version_num') AS version,
    current_setting('pg_jieba.user_dict') AS dictionary,
    (SELECT extversion FROM pg_extension WHERE extname='pg_jieba') AS jieba,
    (SELECT extversion FROM pg_extension WHERE extname='vector') AS vector,
    rolsuper OR rolbypassrls OR has_schema_privilege(current_user,'public','CREATE') AS elevated
    FROM pg_roles WHERE rolname=current_user`);
  expect(db.rows).toEqual([{ role: 'xiaoshuyin_app', version: '180007', dictionary: 'jieba_user,xiaoshuyin_022_test',
    jieba: '1.1.1', vector: '0.8.7', elevated: false }]);
  evidence.database = db.rows[0];
  const runCanary = async () => {
    const prior = process.env;
    const priorDocuments = inputs[3]!;
    const start = (index: number) => {
      active = index; attempts = 0; stageApprovedAt = performance.now();
      stageDeadline = stageApprovedAt + 22000; terminal = false; retry = false; redirectCanary = true;
    };
    try {
      globalThis.fetch = secureFetch;
      process.env = { ...prior, DASHSCOPE_API_KEY: fakeKey };
      start(0);
      const adapter = createEmbeddingProvider({env:{...env,DASHSCOPE_API_KEY:fakeKey}});
      expect((await adapter.embed({ requestId:'captive-doc-terminal', configuredModelId:config.modelId,
        configuredModelVersionOrRevision:config.modelVersionOrRevision, outputType:'dense', denseDimension:1024,
        items:inputs[0]! })).kind).toBe('FAILED');
      expect(stages.filter(x=>x.forwarded)).toHaveLength(1);
      expect(stages.filter(x=>!x.forwarded).length).toBeGreaterThan(0);
      stages.length=0;
      start(3);
      inputs[3]=[trial.documents[0]!];
      const ranker = createReranker(reranker);
      await expect(ranker.rerank({query:trial.query, candidates:[{candidateId:'bounded-fixture',
        candidateText:inputs[3][0]!}], options:{instruct:bInstruction}})).rejects.toMatchObject({retryable:false});
      expect(stages).toMatchObject([{role:'rerank',status:302,forwarded:true}]);
      expect(() => secureFetch('https://never-forward.invalid')).toThrow('B_WIRE_SEND_BLOCKED');
      expect(stages.filter(x=>x.forwarded)).toHaveLength(1);
      for (const [url, change] of [
        [endpoint(0) + '?wrong=1', {}],
        [endpoint(0), {body:expectedBody(0)+' '}],
        [endpoint(0), {redirect:'manual'}],
        [endpoint(0), {method:'GET'}],
        [endpoint(0), {headers:{Authorization:'Bearer '+fakeKey,'Content-Type':'application/json','X-Extra':'bad'}}],
        [endpoint(0), {signal:AbortSignal.abort()}],
      ] as [string,RequestInit][]) {
        start(0);
        expect(() => secureFetch(url,{method:'POST',redirect:'error',body:expectedBody(0),
          signal:new AbortController().signal,headers:{Authorization:'Bearer '+fakeKey,'Content-Type':'application/json'},
          ...change})).toThrow('B_WIRE_SEND_BLOCKED');
        expect(stages.at(-1)?.forwarded).toBe(false);
      }
      start(0);
      stageDeadline = performance.now();
      expect(() => secureFetch(endpoint(0),{method:'POST',redirect:'error',body:expectedBody(0),signal:new AbortController().signal,
        headers:{Authorization:'Bearer '+fakeKey,'Content-Type':'application/json'}})).toThrow('B_WIRE_SEND_BLOCKED');
      evidence.outboundCanary = 'PASS';
    } finally {
      process.env=prior; globalThis.fetch=original; inputs[3]=priorDocuments; active=-1; terminal=false;
      attempts=0; redirectCanary=false; retry=false; stages.length=0; logical.length=0;
      for (const stage of Object.keys(transportMetadata)) delete transportMetadata[Number(stage)];
    }
  };
  if (trial.live) bRequire(process.env.S25_CANDIDATE_B_REHEARSAL === undefined,'B_REAL_AND_CAPTIVE_OVERLAP');
  await runCanary();
  globalThis.fetch = secureFetch;
  if (!trial.live) process.env = { ...envBefore, DASHSCOPE_API_KEY: fakeKey };
  try {
    const chunks = trial.documents.map((text, index) => ({ pointer: '/passages/' + index, chunkHash: bSha(text) }));
    await generateDenseKnowledgeProjection({ pool: scope.pool, actor: { accountId: reviewerId, assignmentId }, versionId: published.versionId,
      dependencies: { ...authority, embedding: { env }, async readProcessingPermission(tx, request) {
        expect(request).toEqual({ purpose: 'NONPERSONAL_TECHNICAL_DOCUMENT_EMBEDDING', versionId: published.versionId,
          contentHash: published.ref.contentHash, sourceSetHash: published.ref.sourceSetHash, configFingerprint: fingerprint, chunks, ...policy });
        if (active < 0 || (active === 0 && attempts > 0)) await checkClock(tx, active + 1);
        return { status: 'ALLOWED', request, sourceRightsRef: trial.rightsRef, externalPermissionRef: trial.approvalRef,
          expiresAt: new Date(trial.cutoff) };
      } },
    });
    expect(logical).toEqual(['document', 'document']);
    const stored = await admin.query<Row>(`SELECT id, chunk_pointer AS pointer, chunk_hash AS hash, embedding::text AS vector
      FROM knowledge_embeddings WHERE knowledge_version_id=$1 AND config_fingerprint=$2`, [published.versionId, fingerprint]);
    expect(stored.rows).toHaveLength(22);
    for (const [index, chunk] of chunks.entries()) {
      const row = stored.rows.find(row => row.pointer === chunk.pointer);
      expect(row?.hash).toBe(chunk.chunkHash);
      expect((JSON.parse(row!.vector) as number[]).map(Math.fround)).toEqual(vectors.get(index));
    }
    const localFoil = vectors.get(trial.foilIndex);
    bRequire(localFoil, 'B_LOCAL_FOIL_VECTOR_MISSING');
    await withProfessionalKnowledgeAdminTransaction(scope.pool, { accountId: reviewerId, assignmentId }, tx =>
      persistDenseProjection(tx, { versionId: foil.versionId, contentHash: foil.ref.contentHash,
        sourceSetHash: foil.ref.sourceSetHash, configFingerprint: fingerprint, modelId: config.modelId,
        modelRevision: config.modelVersionOrRevision, dimension: config.denseDimension }, [{
        pointer: '/passages/0', pointerHash: bSha('/passages/0'), chunkHash: bSha(trial.documents[trial.foilIndex]!),
        vector: localFoil, requestId: 'local-foil-no-egress', modelEcho: 'PROVIDER_MODEL_ECHO_NOT_AVAILABLE',
      }]));
    projected = true;
    const result = await retrieveLexicalHybridContext({ ...scope, query: trial.query,
      lexicalBinding: { dictionarySetting: 'jieba_user,xiaoshuyin_022_test', dictionarySha256: bDictionary },
      dependencies: { ...authority, reranker, embedding: { env: { ...env, EMBEDDING_TEXT_TYPE: 'query' } },
        async resolveEligibilityFacts() { return { stage: 'ASSESSMENT', ageBand: 'ADULT', locale: 'zh-CN',
          applicabilityFacts: ['technical-match'], exclusionFacts: [], riskLevel: 'LOW' }; },
        async readQueryPermission(tx, request) {
          expect(request).toMatchObject({ purpose: 'NONPERSONAL_TECHNICAL_QUERY_EMBEDDING', queryHash, configFingerprint: fingerprint, ...policy });
          bRequire(request.candidateB?.attemptId && request.corpusFingerprint, 'B_QUERY_BINDING_MISSING');
          if (boundQueryReceipt) bRequire(isDeepStrictEqual(boundQueryReceipt, request), 'B_QUERY_RECEIPT_CHANGED');
          else {
            boundQueryReceipt = structuredClone(request);
            roundContext = structuredClone(request.candidateB);
            corpusFingerprint = request.corpusFingerprint;
            evidence.receipts = { queryHash, corpusFingerprint, roundContext, purpose: trial.purpose,
              rightsRef: trial.rightsRef, permissionRef: trial.approvalRef };
          }
          await checkClock(tx, 2);
          return { status: 'ALLOWED', request, permissionRef: trial.approvalRef, expiresAt: new Date(trial.cutoff) };
        },
        async readRerankPermission(tx, request) {
          expect(request).toMatchObject({ purpose: 'NONPERSONAL_TECHNICAL_QUERY_AND_CHUNK_RERANK', queryHash, totalBudgetMs: 21000,
            rerankerConfigFingerprint: bSha(JSON.stringify([reranker, bInstruction, '023'])) });
          bRequire(isDeepStrictEqual(request.candidateB, roundContext) && request.corpusFingerprint === corpusFingerprint,
            'B_RERANK_ROUND_CHANGED');
          if (boundRerankReceipt) bRequire(isDeepStrictEqual(boundRerankReceipt, request), 'B_RERANK_RECEIPT_CHANGED');
          else boundRerankReceipt = structuredClone(request);
          if (active !== 3) {
            bRequire(queryVector && queryVector.length === 1024, 'B_QUERY_READBACK_MISSING');
            const textAt = (row: Row) => trial.documents[Number(row.pointer.split('/').at(-1))]!;
            const distance = (row: Row) => Math.hypot(...(JSON.parse(row.vector) as number[]).map((n, i) => Math.fround(n) - queryVector![i]!));
            const tie = (a: Row,b: Row) => Buffer.compare(Buffer.from(a.id),Buffer.from(b.id));
            const denseRanking = stored.rows.map(row => ({ row, score: distance(row) }))
              .sort((a,b) => a.score-b.score || tie(a.row,b.row));
            const dense = denseRanking.slice(0,20);
            const lexical: typeof dense = [];
            for (const row of stored.rows) {
              const { rows: [actual] } = await tx.query(`SELECT doc @@ q AS matches, ts_rank_cd(doc,q,0) AS score
                FROM (SELECT to_tsvector('public.jiebacfg',$1) AS doc, plainto_tsquery('public.jiebacfg',$2) AS q) oracle`, [textAt(row),trial.query]);
              if (actual.matches) lexical.push({row,score:actual.score});
            }
            lexical.sort((a,b)=>b.score-a.score || tie(a.row,b.row));
            const window = lexical.slice(0,20);
            const scores = new Map<string,number>();
            for (const branch of [dense,window]) branch.forEach(({row},index)=>scores.set(row.id,(scores.get(row.id)??0)+1/(61+index)));
            candidates = stored.rows.filter(row=>scores.has(row.id))
              .sort((a,b)=>scores.get(b.id)!-scores.get(a.id)! || tie(a,b)).slice(0,20);
            evidence.oracle = {
              admitted: stored.rows.map(row => ({ id: row.id, pointerHash: bSha(row.pointer), chunkHash: row.hash })),
              rejectedControl: { versionId: foil.versionId, pointerHash: bSha('/passages/0'),
                chunkHash: bSha(trial.documents[trial.foilIndex]!) },
              denseRanking: denseRanking.map(x=>[x.row.id,x.score]),
              dense: dense.map(x=>[x.row.id,x.score]), lexical: window.map(x=>[x.row.id,x.score]),
              ordered: candidates.map(row=>[row.id,scores.get(row.id)]) };
            if (!trial.live) {
              expect(window.map(({ row }) => row.pointer).sort()).toEqual(['/passages/19', '/passages/20', '/passages/21']);
              console.info('S25 rehearsal lexical oracle', window.map(({ row, score }) => [row.pointer, score]));
            }
            bRequire(candidates.some(row=>window.some(x=>x.row.id===row.id) && !dense.some(x=>x.row.id===row.id)), 'B_LEXICAL_TAIL_NOT_OBSERVED');
            inputs[3] = candidates.map(textAt);
            await checkClock(tx, 3);
          }
          evidence.rerankInput = request.candidates.map(({ id, versionId, contentHash, sourceSetHash, pointerHash, chunkHash }) =>
            ({ id, versionId, contentHash, sourceSetHash, pointerHash, chunkHash }));
          expect(request.candidates.map(row=>[row.id,row.versionId,row.contentHash,row.sourceSetHash,row.pointerHash,row.chunkHash]))
            .toEqual(candidates.map(row=>[row.id,published.versionId,published.ref.contentHash,published.ref.sourceSetHash,
              bSha(row.pointer),row.hash]));
          return { status: 'ALLOWED', request, sourceRightsRef: trial.rightsRef, permissionRef: trial.approvalRef, expiresAt: new Date(trial.cutoff) };
        } },
    });
    expect(logical).toEqual(bStages);
    bRequire(result.status === 'OK' && rankResponse.length === candidates.length &&
      result.candidates.every(row => row.versionId === published.versionId), 'B_RELEASE_MISSING');
    const expected = rankResponse.toSorted((a,b)=>b.relevance_score-a.relevance_score || a.index-b.index);
    evidence.rerankNormalized = expected.map((x, i) => ({
      candidateId: candidates[x.index]!.id, rank: i + 1, score: x.relevance_score,
    }));
    expect(result.candidates.map(x=>[x.id,x.rerankRank,x.rerankScore])).toEqual(expected.slice(0,5)
      .map((x,i)=>[candidates[x.index]!.id,i+1,x.relevance_score]));
    for (const row of result.candidates) {
      expect(row.sources).toEqual([{ sourceRef: published.source.sourceRef, sourceVersion: published.source.sourceVersion,
        sourceHash: published.source.sourceHash, locator: published.source.locator }]);
    }
    evidence.wire = bStages.map((role,index)=>({role,bodySha256:bSha(expectedBody(index)),endpointSha256:bSha(endpoint(index))}));
    evidence.released = result.candidates;
    evidence.inProcessChain = trial.live ? 'PASS' : 'OFFLINE_ONLY';
  } finally {
    globalThis.fetch = original;
    process.env = envBefore;
    evidence.fetchRestored = globalThis.fetch === original;
    if (!trial.live) console.info('S25 captive round', { logical, physical: stages.map(x=>[x.role,x.status]), result: evidence.inProcessChain });
  }
}

function validateBLoopback() {
  const roles = ['postgres','xiaoshuyin_migrator','xiaoshuyin_app'];
  const urls = ['TEST_ADMIN_DATABASE_URL','MIGRATION_DATABASE_URL','DATABASE_URL'].map(name => {
    const value = process.env[name];
    bRequire(value,'B_DATABASE_SETTING_MISSING');
    return new URL(value);
  });
  bRequire(urls.every((url,index) => ['postgres:','postgresql:'].includes(url.protocol) &&
    url.hostname === '127.0.0.1' && url.port && url.host === urls[0]!.host &&
    url.pathname === urls[0]!.pathname && !url.search && !url.hash && url.username === roles[index] && url.password),
    'B_LOOPBACK_DATABASE_REQUIRED');
}
