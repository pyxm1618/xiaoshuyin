import { execFileSync } from 'node:child_process';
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
import { loadEmbeddingRuntimeConfig } from '../../apps/server/api/src/ai/embedding/index.js';
import { releaseKnowledgeVersion } from '../../apps/server/api/src/services/professional-knowledge.js';
import {
  getProfessionalKnowledgeVersion,
  hashProfessionalKnowledgeApprovalBinding,
  hashProfessionalKnowledgeContent,
  hashProfessionalKnowledgeSourceSet,
  type ProfessionalApprovalProof,
  type ScenePackageProfessionalKnowledgeRef,
} from '@xiaoshuyin/domain';
it('runs Candidate B only on the verified PostgreSQL lexical substrate', async () => {
    const database = 'xsy_s25_admission_' + crypto.randomUUID().replaceAll('-', '');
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
    ) {
      if (!admin || !fixture) throw new Error('Admission fixture is unavailable');
      const key = 's25-admission-' + crypto.randomUUID();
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
      return { ref, versionId, proof, qualification, body };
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
        fixture = createSafetyFixture({ app, admin, prefix: 'S25ADM_' + crypto.randomUUID() });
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
      let queryPermission: 'ALLOW' | 'DENY' | 'REPLAY' | 'EXPIRE' | 'SINGLE_SEND_ONLY' = 'ALLOW';
      let capturedQuery: Parameters<Dependencies['readQueryPermission']>[1] | undefined;
      const readQueryPermission = vi.fn<Dependencies['readQueryPermission']>(async (tx, request) => {
        if (queryPermission === 'DENY' || (queryPermission === 'SINGLE_SEND_ONLY' && request.maxAttempts !== 1)) {
          return { status: 'DENIED' };
        }
        return {
          status: 'ALLOWED',
          request: queryPermission === 'REPLAY' ? capturedQuery! : request,
          permissionRef: 's25-local-query',
          expiresAt: queryPermission === 'EXPIRE' ? await expireOnCommit(tx, request.totalBudgetMs) : expiry,
        };
      });
      let drift = false;
      let refs = [published.ref];
      let rerankMode: 'COMPLETE' | 'MISSING' | 'EXTRA' | 'DUPLICATE' = 'COMPLETE';
      let rerankPermission: 'ALLOW' | 'DENY' | 'FOREIGN' | 'EXPIRE' = 'ALLOW';
      const readRerankPermission = vi.fn<Dependencies['readRerankPermission']>(async (tx, request) => {
        if (rerankPermission === 'DENY') return { status: 'DENIED' };
        return {
          status: 'ALLOWED',
          request: rerankPermission === 'FOREIGN' ? {
            ...request, candidates: [{ ...request.candidates[0]!, id: crypto.randomUUID() }, ...request.candidates.slice(1)],
          } : request,
          sourceRightsRef: 'synthetic-local-rights',
          permissionRef: drift ? 'changed-rerank' : 's25-local-rerank',
          expiresAt: rerankPermission === 'EXPIRE' ? await expireOnCommit(tx, request.totalBudgetMs) : expiry,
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
      let driftAfterResponse = false;
      const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        expect(body.input.documents).toEqual(expectedTexts);
        if (driftAfterResponse) drift = true;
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
      const queryEnv = { ...env, EMBEDDING_TEXT_TYPE: 'query' };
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
        targetPersonId = scope.targetPersonId) => retrieveLexicalHybridContext({
        ...scope, pool: retrievalPool!, actor, query, targetPersonId, dependencies: deps,
        lexicalBinding: { dictionarySetting, dictionarySha256 },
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
        const chunks = new Map(deriveKnowledgeChunks(published.body, config.maxInputChars).map(chunk => [chunk.chunkHash, chunk.text]));
        const { rows } = await admin.query<{ id: string; versionId: string; hash: string; vector: string }>(`
          SELECT id, knowledge_version_id AS "versionId", chunk_hash AS hash, embedding::text AS vector
          FROM knowledge_embeddings WHERE knowledge_version_id = ANY($1::uuid[])
        `, [[published.versionId, denied.versionId]]);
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
        driftAfterResponse = true;
        await expect(retrieve()).rejects.toMatchObject({ code: 'STALE', message: 'RERANK_PROCESSING_PERMISSION_CHANGED' });
        expect(fetch).toHaveBeenCalledTimes(2);
        drift = false;
        driftAfterResponse = false;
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
        async function expectBlockedDispatch(message: string, querySends: number) {
          const queryCount = request.mock.calls.length;
          const rerankCount = fetch.mock.calls.length;
          await expect(retrieve()).rejects.toMatchObject({ message });
          expect(request).toHaveBeenCalledTimes(queryCount + querySends);
          expect(fetch).toHaveBeenCalledTimes(rerankCount);
        }

        capturedQuery = readQueryPermission.mock.calls.find(([, sent]) => sent.queryHash === createHash('sha256').update(term).digest('hex'))?.[1];
        expect(capturedQuery?.candidateB?.attemptId).toBeTruthy();
        queryPermission = 'DENY';
        await expectBlockedDispatch('QUERY_PROCESSING_PERMISSION_INVALID', 0);
        queryPermission = 'SINGLE_SEND_ONLY';
        await expectBlockedDispatch('QUERY_PROCESSING_PERMISSION_INVALID', 0);
        queryPermission = 'REPLAY';
        await expectBlockedDispatch('QUERY_PROCESSING_PERMISSION_INVALID', 0);
        expect(readQueryPermission.mock.calls.at(-1)?.[1].candidateB?.attemptId).not.toBe(capturedQuery?.candidateB?.attemptId);
        queryPermission = 'EXPIRE';
        await expectBlockedDispatch('QUERY_PERMISSION_WINDOW_EXPIRED', 0);
        expect(expiredAfterCommit).toBe(true);
        queryPermission = 'ALLOW';

        rerankPermission = 'DENY';
        await expectBlockedDispatch('RERANK_PROCESSING_PERMISSION_INVALID', 1);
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
        afterQueryResponse = undefined;
        const beforeRetry = request.mock.calls.length;
        const beforeRetryRerank = fetch.mock.calls.length;
        retryQueryOnce = true;
        await expect(retrieve()).resolves.toMatchObject({ status: 'OK' });
        expect(request).toHaveBeenCalledTimes(beforeRetry + 2);
        expect(request.mock.calls[beforeRetry]?.[0].body).toEqual(request.mock.calls[beforeRetry + 1]?.[0].body);
        expect(fetch).toHaveBeenCalledTimes(beforeRetryRerank + 1);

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
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
      }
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
        }
      } finally {
        await control.end();
      }
    }
}, 120_000);
