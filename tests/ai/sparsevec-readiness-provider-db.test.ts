import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Client } from 'pg';
import {
  createEmbeddingProvider,
  loadEmbeddingRuntimeConfig,
  type EmbeddingFailure,
} from '../../apps/server/api/src/ai/embedding/index.js';
import {
  DENSE_COSINE_ABS_TOL,
  FROZEN_SPEC_BLOB,
  FROZEN_SPEC_HEAD,
  FUSION_RECOMPUTE_ABS_TOL,
  MANIFEST_PATH,
  PINNED_PGVECTOR_IMAGE_REF,
  PINNED_PGVECTOR_VERSION,
  SPARSE_D,
  SPARSE_IP_REL_TOL,
  EVIDENCE_MODE_NOT_EVALUATED,
  EVIDENCE_MODE_SAFE_REPOSITORY_NUMERIC,
  computeFixedFusion,
  deriveFusionPrototypeVerified,
  deriveLowerFlags,
  deriveSpikeEvidenceStates,
  evaluateModeANumericEvidence,
  mapActualPortSparseToPgSparsevec,
  parsePgDenseVectorText,
  parsePgSparsevecText,
  referenceDenseCosine,
  referenceSparseInnerProduct,
  resolveDbProbeMode,
  resolveProviderPreflight,
  sha256Canonical,
  sha256Utf8,
  validateChineseManifest,
  validateSanitizedEvidence,
  type ChineseSampleManifest,
  type EvidenceFlags,
  type FusionQueryResult,
  type ModeADbReadback,
  type ModeAItem,
  type ModeAQueryDocumentResult,
} from '../helpers/sparsevec-readiness.js';

const ROOT = resolve(import.meta.dirname, '../..');
const providerOptIn = process.env.SPARSEVEC_PROVIDER_VERIFY === '1';
const dbMode = resolveDbProbeMode(process.env);
const shouldRun = providerOptIn && dbMode.mode === 'RUN';

function gitOutput(args: string[]): string {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
}

function buildRoleEnv(baseEnv: NodeJS.ProcessEnv, textType: 'document' | 'query'): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  env.EMBEDDING_MODEL_ID = 'qwen3.7-text-embedding';
  env.EMBEDDING_MODEL_VERSION_OR_REVISION = 'S21-SPIKE-UNPINNED-OBSERVATION';
  env.EMBEDDING_DENSE_DIMENSION = '1024';
  env.EMBEDDING_OUTPUT_TYPE_DENSE_SPARSE_PARAM = 'dense&sparse';
  env.EMBEDDING_TEXT_TYPE = textType;
  return env;
}

if (!shouldRun) {
  describe.skip('Slice 21 T007-T010 — Actual Provider -> DB Linked Run (NOT_EVALUATED)', () => {
    it('skipped unless SPARSEVEC_PROVIDER_VERIFY=1 and Stage-A DB RUN mode are active', () => {});
  });
} else {
  describe('Slice 21 T007-T010 — Actual Slice 20 Provider -> Actual Stage-A DB Linked Run', () => {
    it('executes linked provider -> DB -> Chinese -> fusion -> sanitized evidence at frozen S', async () => {
      const subjectHeadS = gitOutput(['rev-parse', 'HEAD']);
      const admittedPlanningHead = '367e172e389d35f45bb83880504c325512ccf220';
      const slice19CiRun = '46339379996';
      const manifestCommit = gitOutput(['log', '-1', '--format=%H', '--', MANIFEST_PATH]);
      const manifestRawText = readFileSync(resolve(ROOT, MANIFEST_PATH), 'utf8');
      const manifestParsed = JSON.parse(manifestRawText) as ChineseSampleManifest;
      const manifestCheck = validateChineseManifest(manifestParsed);
      expect(manifestCheck.ok).toBe(true);
      const manifestSha256 = sha256Utf8(manifestRawText);

      expect(gitOutput(['status', '--porcelain', '--untracked-files=all'])).toBe('');

      const runId = `s21-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      const evidenceOutPath = process.env.SPARSEVEC_EVIDENCE_PATH;
      const DB_URL = process.env.DATABASE_URL;
      if (!evidenceOutPath) throw new Error(`Current run ${runId} requires SPARSEVEC_EVIDENCE_PATH`);
      const outputPath = resolve(ROOT, evidenceOutPath);
      if (existsSync(outputPath) && outputPath !== resolve(ROOT, 'tests/evidence/sparsevec-readiness-stage-a.json')) {
        throw new Error(`Evidence output already exists for a different run; current run ${runId} did not write it`);
      }
      const client = new Client({ connectionString: DB_URL });
      let mappingVerified = false;
      let dbFixturesVerified = false;
      let plannerRestoredObservation: boolean | 'NOT_EVALUATED' = 'NOT_EVALUATED';
      let configuredSparseCap: number | 'NOT_EVALUATED' = 'NOT_EVALUATED';
      let observedVocabularyBound: number | 'NOT_PROVIDED' | 'NOT_EVALUATED' = 'NOT_EVALUATED';
      let connected = false;
      let transactionOpen = false;
      let plannerBefore: string | undefined;
      let phase = 'DB_IDENTITY';
      let emittedReadiness: ReturnType<typeof deriveSpikeEvidenceStates>['candidate_a_readiness_state'] | undefined;
      let cleanupFailure: string | undefined;
      let providerFailure: EmbeddingFailure | undefined;
      const completedProviderCalls: Record<string, unknown>[] = [];
      const lineageItems: Record<string, unknown>[] = [];

      let pgVersion = 'NOT_EVALUATED';
      let pgVersionNum: number | 'NOT_EVALUATED' = 'NOT_EVALUATED';
      let extVersion = 'NOT_EVALUATED';
      let execRole = 'NOT_EVALUATED';
      let rolSuper: boolean | 'NOT_EVALUATED' = 'NOT_EVALUATED';
      let rolBypass: boolean | 'NOT_EVALUATED' = 'NOT_EVALUATED';
      let canCreatePublic: boolean | 'NOT_EVALUATED' = 'NOT_EVALUATED';
      let extOwner = 'NOT_EVALUATED';
      let cleanupStatus: 'CLEAN' | 'FAILED' = 'CLEAN';

      const sourceFingerprints = manifestParsed.documents.map((d) => ({
        doc_id: d.doc_id,
        source_url: d.source_url,
        text_sha256: d.text_sha256,
        excerpt_code_points: Array.from(d.excerpt).length,
      }));

      async function closeClient(): Promise<void> {
        if (!connected) return;
        try {
          await client.end();
        } catch {
          cleanupStatus = 'FAILED';
          cleanupFailure = 'SESSION_CLOSE_FAILED';
        } finally {
          connected = false;
        }
      }

      function writeEvidence(evidence: Record<string, unknown>): void {
        expect(gitOutput(['rev-parse', 'HEAD'])).toBe(subjectHeadS);
        const pendingPath = `${outputPath}.${runId}.pending`;
        writeFileSync(pendingPath, JSON.stringify(evidence, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
        renameSync(pendingPath, outputPath);
      }

      const writeNonpositiveEvidence = (reason: string, blocked: boolean) => {
        const flags: EvidenceFlags = {
          ...deriveLowerFlags({
            mapping: phase === 'MAPPING_FIXTURES' ? 'FAIL' : mappingVerified ? 'PASS' : 'NOT_EVALUATED',
            provider: blocked ? 'BLOCKED' : phase.startsWith('PROVIDER') ? 'FAIL' : 'NOT_RUN',
            evidenceMode: phase === 'EVIDENCE_INTEGRITY' ? 'MISMATCH' : 'NOT_EVALUATED',
            linkedPgvector: !blocked && (phase === 'DB_IDENTITY' || phase === 'DB_FIXTURES' || phase === 'LINKED_DB') ? 'FAIL' : 'NOT_EVALUATED',
          }),
          FUSION_PROTOTYPE_VERIFIED: phase === 'FUSION' ? 'FAIL' : 'NOT_EVALUATED',
        };
        const states = deriveSpikeEvidenceStates({
          flags,
          cleanup_status: cleanupStatus,
          gateAndLineageValid: true,
        });
        const evidence = {
          schema_version: 1,
          evidence_kind: 'S21_SPARSEVEC_READINESS_SPIKE',
          run_id: runId,
          checked_at: new Date().toISOString(),
          evidence_ref: `tests/evidence/sparsevec-readiness-stage-a.json#subject=${subjectHeadS}#run=${runId}`,
          implementation_subject_head: subjectHeadS,
          implementation_subject_tree_clean: true,
          manifest_commit: manifestCommit,
          frozen_spec_head: FROZEN_SPEC_HEAD,
          frozen_spec_blob: FROZEN_SPEC_BLOB,
          planning_head: admittedPlanningHead,
          slice19_provenance: {
            pgvector_readiness_ci_run: slice19CiRun,
            image_ref: PINNED_PGVECTOR_IMAGE_REF,
          },
          slice20_provenance: {
            implementation_pr: 142,
            implementation_head: '27a0ac5761b16ff7837a28936438f30aca1d68e0',
            implementation_merge_commit: 'db07babd42976e5e13dbe08bc3e5f1a9b1c8cbaf',
            original_audit2_result: 'FAIL',
            original_audit2_evidence_ref: 'issuecomment-7189854137',
            remediation_pr: 153,
            remediation_head: 'ff89fc97a4dd13b441a7ae474420674f82050f2f',
            final_audit2_closeout_ref: 'issuecomment-7206763327',
            remediation_merge_commit: '5c2ff5a16d4f9116141f60e973b82b88aa5fbe35',
            public_entry: 'apps/server/api/src/ai/embedding/index.ts',
          },
          stage: 'STAGE_A',
          stage_b: 'NOT_EVALUATED',
          stage_c: 'NOT_EVALUATED',
          postgres_version: pgVersion,
          postgres_version_num: pgVersionNum,
          tencentdb_kernel_version: 'NOT_APPLICABLE_STAGE_A',
          extension_name: 'vector',
          extension_version: extVersion,
          image_ref: PINNED_PGVECTOR_IMAGE_REF,
          image_digest_source: 'operator_docker_inspect',
          execution_role: execRole,
          runtime_superuser: rolSuper,
          runtime_bypassrls: rolBypass,
          runtime_public_schema_create: canCreatePublic,
          extension_owner: extOwner,
          provider_calls: completedProviderCalls,
          configured_sparse_cap: configuredSparseCap,
          sparse_vocabulary_bound: observedVocabularyBound,
          sparse_dimension: SPARSE_D,
          dense_dimension: 1024,
          dimension_policy: 'S21_SPIKE_ONLY_D_1E9',
          items: lineageItems,
          observed_nnz_max: lineageItems.length ? Math.max(...lineageItems.map((item) => Number(item.nnz))) : 'NOT_EVALUATED',
          observed_min_index: lineageItems.length ? Math.min(...lineageItems.map((item) => Number(item.observed_min_index))) : 'NOT_EVALUATED',
          observed_max_index: lineageItems.length ? Math.max(...lineageItems.map((item) => Number(item.observed_max_index))) : 'NOT_EVALUATED',
          evidence_mode: EVIDENCE_MODE_NOT_EVALUATED,
          repository_numeric_evidence: EVIDENCE_MODE_NOT_EVALUATED,
          repository_numeric_evidence_sha256: EVIDENCE_MODE_NOT_EVALUATED,
          normalized_payload_evidence_ref: EVIDENCE_MODE_NOT_EVALUATED,
          normalized_payload_evidence_sha256: EVIDENCE_MODE_NOT_EVALUATED,
          normalized_payload_evidence_version: EVIDENCE_MODE_NOT_EVALUATED,
          normalized_payload_evidence_media_type: EVIDENCE_MODE_NOT_EVALUATED,
          normalized_payload_evidence_run_id: EVIDENCE_MODE_NOT_EVALUATED,
          normalized_payload_evidence_subject_head: EVIDENCE_MODE_NOT_EVALUATED,
          mapping_result: flags.MAPPING_CONTRACT_VERIFIED,
          db_roundtrip_result: dbFixturesVerified ? 'VERIFIED' : 'NOT_EVALUATED',
          distance_result: dbFixturesVerified ? 'VERIFIED' : 'NOT_EVALUATED',
          independent_calculation: dbFixturesVerified ? 'VERIFIED' : 'NOT_EVALUATED',
          tolerances: {
            sparse_ip_rel: SPARSE_IP_REL_TOL,
            dense_cosine_abs: DENSE_COSINE_ABS_TOL,
            fusion_recompute_abs: FUSION_RECOMPUTE_ABS_TOL,
          },
          index_behavior: {
            hnsw_explain_index_used: dbFixturesVerified ? true : 'NOT_EVALUATED',
            planner_restored: plannerRestoredObservation,
            synthetic_boundaries: dbFixturesVerified ? ['D', 'D+1', '16000', '16001', '1000', '1001'] : [],
            actual_hnsw_compatible: 'NOT_EVALUATED',
          },
          chinese_manifest_id: manifestParsed.manifest_id,
          chinese_manifest_sha256: manifestSha256,
          source_fingerprints: sourceFingerprints,
          queries: [],
          chinese_queries_passed: 0,
          fusion_reference: {
            formula_id: 'S21-MINMAX-0.5-0.5-V1',
            recompute_max_abs_diff: 0,
          },
          negative_probes: [],
          cleanup_status: cleanupStatus,
          limitations: [`${phase}:${reason}`, ...(cleanupFailure ? [`CLEANUP:${cleanupFailure}`] : [])],
          flags,
          ...states,
          readiness_scope: 'CANDIDATE_A_SPARSEVEC_SPIKE_STAGE_A_ONLY',
          candidate_b_status: 'UNAFFECTED',
          candidate_c_status: 'UNAFFECTED',
          rag_readiness: 'NOT_DERIVED',
          production_route_selection: 'DEFERRED_TO_GOLD_DATASET',
        };

        const check = validateSanitizedEvidence(evidence, manifestParsed);
        expect(check).toEqual({ ok: true });
        writeEvidence(evidence);
        emittedReadiness = states.candidate_a_readiness_state;
      };

      function verifyDeterministicSuite(path: string): void {
        const output = execFileSync(process.execPath, [
          resolve(ROOT, 'node_modules/vitest/vitest.mjs'), 'run', path, '--reporter=json',
        ], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, SPARSEVEC_PROVIDER_VERIFY: '0' } });
        const report = JSON.parse(output);
        expect(report.numTotalTests).toBeGreaterThan(0);
        expect(report.numPassedTests).toBe(report.numTotalTests);
      }

      try {
        phase = 'MAPPING_FIXTURES';
        verifyDeterministicSuite('tests/architecture/sparsevec-readiness-evidence.test.ts');
        mappingVerified = true;
        phase = 'DB_IDENTITY';
        if (!DB_URL) throw new Error('DATABASE_URL is required');
        await client.connect();
        connected = true;
        const ver = await client.query(
          "SELECT current_setting('server_version') AS version, current_setting('server_version_num') AS version_num",
        );
        pgVersion = String(ver.rows[0].version);
        pgVersionNum = Number(ver.rows[0].version_num);
        const ext = await client.query("SELECT extversion FROM pg_extension WHERE extname = 'vector'");
        extVersion = String(ext.rows[0].extversion);
        const role = await client.query(`
          SELECT current_user AS runtime_role, r.rolsuper, r.rolbypassrls,
                 has_schema_privilege(current_user, 'public', 'CREATE') AS can_create
            FROM pg_roles r WHERE r.rolname = current_user
        `);
        execRole = String(role.rows[0].runtime_role);
        rolSuper = Boolean(role.rows[0].rolsuper);
        rolBypass = Boolean(role.rows[0].rolbypassrls);
        canCreatePublic = Boolean(role.rows[0].can_create);
        const owner = await client.query(`
          SELECT r.rolname AS owner FROM pg_extension e JOIN pg_roles r ON r.oid = e.extowner WHERE e.extname = 'vector'
        `);
        extOwner = String(owner.rows[0].owner);

        expect(pgVersionNum).toBeGreaterThanOrEqual(180000);
        expect(pgVersionNum).toBeLessThan(190000);
        expect(extVersion).toBe(PINNED_PGVECTOR_VERSION);
        expect(execRole).toBe('xiaoshuyin_app');
        expect([rolSuper, rolBypass, canCreatePublic]).toEqual([false, false, false]);
        expect(extOwner).not.toBe(execRole);
        plannerBefore = (await client.query('SHOW enable_seqscan')).rows[0].enable_seqscan;
        phase = 'DB_FIXTURES';
        verifyDeterministicSuite('tests/db/sparsevec-readiness.test.ts');
        dbFixturesVerified = true;
        phase = 'PROVIDER_PREFLIGHT';

        const docEnv = buildRoleEnv(process.env, 'document');
        const queryEnv = buildRoleEnv(process.env, 'query');

        let docConfig: ReturnType<typeof loadEmbeddingRuntimeConfig> | null = null;
        let queryConfig: ReturnType<typeof loadEmbeddingRuntimeConfig> | null = null;
        let blockedReason: string | null = null;

        try {
          docConfig = loadEmbeddingRuntimeConfig(docEnv);
          queryConfig = loadEmbeddingRuntimeConfig(queryEnv);
          configuredSparseCap = docConfig.maxSparseElements;
          observedVocabularyBound = docConfig.sparseVocabularyMax ?? 'NOT_PROVIDED';
        } catch (err) {
          const code = (err as { errorCode?: string })?.errorCode ?? 'CONFIG_MISSING';
          blockedReason = `BLOCKED:${code}`;
        }

        // Provider pre-call gate: credential/endpoint config + experiment namespace
        // preflight only. Evidence delivery (Mode A) happens after the run, so no
        // external bundle metadata is required before the provider call.
        if (!blockedReason) {
          const preflight = resolveProviderPreflight({
            docConfig,
            queryConfig,
            docErrorCode: docConfig ? null : 'CONFIG_MISSING',
            queryErrorCode: queryConfig ? null : 'CONFIG_MISSING',
          });
          if (!preflight.ok) {
            if (preflight.kind === 'FAIL') throw new Error(preflight.reason);
            blockedReason = preflight.blockedReason;
          }
        }

        if (blockedReason || !docConfig || !queryConfig) {
          const relationCount = await client.query("SELECT count(*)::int AS cnt FROM pg_class WHERE relname LIKE 's21_%'");
          plannerRestoredObservation = (await client.query('SHOW enable_seqscan')).rows[0].enable_seqscan === plannerBefore;
          if (relationCount.rows[0].cnt !== 0 || !plannerRestoredObservation) {
            cleanupStatus = 'FAILED';
            cleanupFailure = 'RELATIONS_OR_PLANNER_CHECK_FAILED';
          }
          await closeClient();
          try {
            writeNonpositiveEvidence(blockedReason ?? 'BLOCKED:MISSING_PREREQUISITE', true);
          } catch (error) {
            phase = 'EVIDENCE_OUTPUT';
            throw error;
          }
          if (cleanupStatus === 'FAILED') throw new Error(`Current run ${runId} cleanup failed`);
          return;
        }

        // Run through the public Port before selecting the evidence delivery mode.
        phase = 'PROVIDER_DOCUMENT';
        const docProvider = createEmbeddingProvider({ env: docEnv });
        const queryProvider = createEmbeddingProvider({ env: queryEnv });

        const docOutcome = await docProvider.embed({
          requestId: `s21-${runId}-doc`,
          configuredModelId: 'qwen3.7-text-embedding',
          configuredModelVersionOrRevision: 'S21-SPIKE-UNPINNED-OBSERVATION',
          outputType: 'dense+sparse',
          denseDimension: 1024,
          items: manifestParsed.documents.map((d) => d.excerpt),
        });
        if (docOutcome.kind !== 'OK') {
          providerFailure = docOutcome.failure;
          completedProviderCalls.push({
            role: 'document',
            request_id: providerFailure.requestId,
            provider_request_id: providerFailure.providerRequestId,
          });
          throw new Error(providerFailure.errorCode);
        }

        completedProviderCalls.push({
          role: 'document', request_id: docOutcome.result.requestId, provider_request_id: docOutcome.result.providerRequestId,
        });
        phase = 'PROVIDER_QUERY';
        const queryOutcome = await queryProvider.embed({
          requestId: `s21-${runId}-query`,
          configuredModelId: 'qwen3.7-text-embedding',
          configuredModelVersionOrRevision: 'S21-SPIKE-UNPINNED-OBSERVATION',
          outputType: 'dense+sparse',
          denseDimension: 1024,
          items: manifestParsed.queries.map((q) => q.query_text),
        });
        if (queryOutcome.kind !== 'OK') {
          providerFailure = queryOutcome.failure;
          completedProviderCalls.push({
            role: 'query',
            request_id: providerFailure.requestId,
            provider_request_id: providerFailure.providerRequestId,
          });
          throw new Error(providerFailure.errorCode);
        }

        completedProviderCalls.push({
          role: 'query', request_id: queryOutcome.result.requestId, provider_request_id: queryOutcome.result.providerRequestId,
        });
        phase = 'PROVIDER_PAYLOAD';
        expect(docOutcome.result.items.length).toBe(6);
        expect(queryOutcome.result.items.length).toBe(3);

        phase = 'LINKED_DB';
        await client.query('BEGIN');
        transactionOpen = true;
        const modeAItems: ModeAItem[] = [];
        const modeADbReadback: ModeADbReadback[] = [];
        const modeAPairs: ModeAQueryDocumentResult[] = [];
        const docMappedEntries = new Map<string, ReturnType<typeof mapActualPortSparseToPgSparsevec>>();
        const docDenseVecs = new Map<string, readonly number[]>();
        const queryMappedEntries = new Map<string, ReturnType<typeof mapActualPortSparseToPgSparsevec>>();
        const queryDenseVecs = new Map<string, readonly number[]>();
        let observedNnzMax = 0;
        let observedMinIndex = SPARSE_D;
        let observedMaxIndex = 0;

        try {
          await client.query(`
            CREATE TEMP TABLE s21_items (
              sample_id text PRIMARY KEY,
              role text NOT NULL,
              dense vector(1024) NOT NULL,
              sparse sparsevec(1000000000) NOT NULL
            ) ON COMMIT DROP
          `);

          for (let i = 0; i < manifestParsed.documents.length; i++) {
            const d = manifestParsed.documents[i];
            const item = docOutcome.result.items[i];
            expect(item.dense.length).toBe(1024);
            const mapped = mapActualPortSparseToPgSparsevec(item.sparse, {
              sparseVocabularyMax: docConfig.sparseVocabularyMax,
            });
            expect(mapped.ok).toBe(true);
            if (!mapped.ok) throw new Error(mapped.detail);
            docMappedEntries.set(d.doc_id, mapped);
            docDenseVecs.set(d.doc_id, item.dense);
            observedNnzMax = Math.max(observedNnzMax, mapped.nnz);
            observedMinIndex = Math.min(observedMinIndex, mapped.observedMinIndex);
            observedMaxIndex = Math.max(observedMaxIndex, mapped.observedMaxIndex);

            const denseLiteral = `[${item.dense.map((v) => Math.fround(v)).join(',')}]`;
            await client.query(
              'INSERT INTO s21_items (sample_id, role, dense, sparse) VALUES ($1, $2, $3::vector(1024), $4::sparsevec(1000000000))',
              [d.doc_id, 'document', denseLiteral, mapped.canonicalText],
            );
            const rb = await client.query('SELECT dense::text AS dv, sparse::text AS sp FROM s21_items WHERE sample_id = $1', [
              d.doc_id,
            ]);
            const parsedRb = parsePgSparsevecText(rb.rows[0].sp);
            expect(parsedRb.dimension).toBe(SPARSE_D);
            expect(parsedRb.entries).toEqual(mapped.entries);

            modeAItems.push({
              sample_id: d.doc_id,
              role: 'document',
              provider_request_id: docOutcome.result.providerRequestId,
              dense: [...item.dense],
              sparse: item.sparse.map((entry) => ({ index: entry.index, value: entry.value })),
            });
            modeADbReadback.push({
              sample_id: d.doc_id,
              role: 'document',
              dense: parsePgDenseVectorText(rb.rows[0].dv),
              sparse_dimension: parsedRb.dimension,
              sparse: parsedRb.entries.map((entry) => ({ coord: entry.coord, value: entry.value })),
            });

            lineageItems.push({
              sample_id: d.doc_id,
              provider_request_id: docOutcome.result.providerRequestId,
              normalized_sparse_sha256: sha256Utf8(JSON.stringify(item.sparse)),
              mapped_sparsevec_text_sha256: sha256Utf8(mapped.canonicalText),
              db_readback_sha256: sha256Utf8(rb.rows[0].sp),
              dense_sha256: sha256Utf8(denseLiteral),
              nnz: mapped.nnz,
              observed_min_index: mapped.observedMinIndex,
              observed_max_index: mapped.observedMaxIndex,
            });
          }

          for (let i = 0; i < manifestParsed.queries.length; i++) {
            const q = manifestParsed.queries[i];
            const item = queryOutcome.result.items[i];
            expect(item.dense.length).toBe(1024);
            const mapped = mapActualPortSparseToPgSparsevec(item.sparse, {
              sparseVocabularyMax: queryConfig.sparseVocabularyMax,
            });
            expect(mapped.ok).toBe(true);
            if (!mapped.ok) throw new Error(mapped.detail);
            queryMappedEntries.set(q.query_id, mapped);
            queryDenseVecs.set(q.query_id, item.dense);
            observedNnzMax = Math.max(observedNnzMax, mapped.nnz);
            observedMinIndex = Math.min(observedMinIndex, mapped.observedMinIndex);
            observedMaxIndex = Math.max(observedMaxIndex, mapped.observedMaxIndex);

            const denseLiteral = `[${item.dense.map((v) => Math.fround(v)).join(',')}]`;
            await client.query(
              'INSERT INTO s21_items (sample_id, role, dense, sparse) VALUES ($1, $2, $3::vector(1024), $4::sparsevec(1000000000))',
              [q.query_id, 'query', denseLiteral, mapped.canonicalText],
            );
            const rb = await client.query('SELECT dense::text AS dv, sparse::text AS sp FROM s21_items WHERE sample_id = $1', [
              q.query_id,
            ]);
            const parsedRb = parsePgSparsevecText(rb.rows[0].sp);
            expect(parsedRb.dimension).toBe(SPARSE_D);
            expect(parsedRb.entries).toEqual(mapped.entries);

            modeAItems.push({
              sample_id: q.query_id,
              role: 'query',
              provider_request_id: queryOutcome.result.providerRequestId,
              dense: [...item.dense],
              sparse: item.sparse.map((entry) => ({ index: entry.index, value: entry.value })),
            });
            modeADbReadback.push({
              sample_id: q.query_id,
              role: 'query',
              dense: parsePgDenseVectorText(rb.rows[0].dv),
              sparse_dimension: parsedRb.dimension,
              sparse: parsedRb.entries.map((entry) => ({ coord: entry.coord, value: entry.value })),
            });

            lineageItems.push({
              sample_id: q.query_id,
              provider_request_id: queryOutcome.result.providerRequestId,
              normalized_sparse_sha256: sha256Utf8(JSON.stringify(item.sparse)),
              mapped_sparsevec_text_sha256: sha256Utf8(mapped.canonicalText),
              db_readback_sha256: sha256Utf8(rb.rows[0].sp),
              dense_sha256: sha256Utf8(denseLiteral),
              nnz: mapped.nnz,
              observed_min_index: mapped.observedMinIndex,
              observed_max_index: mapped.observedMaxIndex,
            });
          }

          const fusionResults: FusionQueryResult[] = [];
          let maxFusionDiff = 0;
          const channelRankings = new Map<string, { dense: string[]; sparse: string[] }>();
          const actualHnswCompatible = observedNnzMax <= 1000;
          const hnswObservations: { query_id: string; ranked_doc_ids: string[]; exact_top_five: string[] }[] = [];
          for (const q of manifestParsed.queries) {
            const qDense = queryDenseVecs.get(q.query_id)!;
            const qMapped = queryMappedEntries.get(q.query_id)!;
            if (!qMapped.ok) throw new Error('unexpected');
            const qDenseLiteral = `[${qDense.map((v) => Math.fround(v)).join(',')}]`;
            const scoreRows = await client.query(
              `SELECT sample_id,
                      (1 - (dense <=> $1::vector(1024))) AS raw_dense,
                      (-(sparse <#> $2::sparsevec(1000000000))) AS raw_sparse
                 FROM s21_items
                WHERE role = 'document'
                ORDER BY sample_id ASC`,
              [qDenseLiteral, qMapped.canonicalText],
            );
            const candidates = scoreRows.rows.map((r) => {
              const rawDense = Number(r.raw_dense);
              const rawSparse = Number(r.raw_sparse);
              const refDense = referenceDenseCosine(qDense, docDenseVecs.get(r.sample_id)!);
              const dMapped = docMappedEntries.get(r.sample_id)!;
              if (!dMapped.ok) throw new Error('unexpected');
              const refSparse = referenceSparseInnerProduct(qMapped.entries, dMapped.entries);
              expect(Math.abs(rawDense - refDense)).toBeLessThanOrEqual(DENSE_COSINE_ABS_TOL);
              expect(Math.abs(rawSparse - refSparse)).toBeLessThanOrEqual(
                SPARSE_IP_REL_TOL * Math.max(1, Math.abs(refSparse)),
              );
              return { sample_id: String(r.sample_id), raw_dense: rawDense, raw_sparse: rawSparse };
            });
            const denseOrder = [...candidates].sort((a, b) => b.raw_dense - a.raw_dense || a.sample_id.localeCompare(b.sample_id));
            const sparseOrder = [...candidates].sort((a, b) => b.raw_sparse - a.raw_sparse || a.sample_id.localeCompare(b.sample_id));
            channelRankings.set(q.query_id, {
              dense: denseOrder.map((candidate) => candidate.sample_id),
              sparse: sparseOrder.map((candidate) => candidate.sample_id),
            });
            phase = 'FUSION';
            const fusion = computeFixedFusion(q.query_id, q.expected_doc_id, candidates);
            phase = 'LINKED_DB';
            maxFusionDiff = Math.max(maxFusionDiff, fusion.recompute_max_abs_diff);
            fusionResults.push(fusion);
            for (const c of fusion.candidates) {
              modeAPairs.push({
                query_id: q.query_id,
                doc_id: c.sample_id,
                raw_dense: c.raw_dense,
                raw_sparse: c.raw_sparse,
                norm_dense: c.norm_dense,
                norm_sparse: c.norm_sparse,
                fused: c.fused,
              });
            }
          }

          if (actualHnswCompatible) {
            await client.query('CREATE INDEX s21_actual_hnsw_idx ON pg_temp.s21_items USING hnsw (sparse sparsevec_ip_ops)');
            await client.query('SET LOCAL enable_seqscan = off');
            const rankedDocuments = `SELECT sample_id FROM s21_items WHERE role = 'document'
              ORDER BY sparse <#> $1::sparsevec(1000000000) LIMIT 5`;
            for (const q of manifestParsed.queries) {
              const mapped = queryMappedEntries.get(q.query_id);
              if (!mapped?.ok) throw new Error('Missing mapped query for actual HNSW probe');
              const bindings = [mapped.canonicalText];
              const explain = await client.query(`EXPLAIN (FORMAT JSON, COSTS OFF) ${rankedDocuments}`, bindings);
              expect(JSON.stringify(explain.rows[0]['QUERY PLAN'])).toContain('"Index Name":"s21_actual_hnsw_idx"');
              const observed = await client.query(rankedDocuments, bindings);
              expect(observed.rows).toHaveLength(5);
              hnswObservations.push({
                query_id: q.query_id,
                ranked_doc_ids: observed.rows.map((row) => String(row.sample_id)),
                exact_top_five: channelRankings.get(q.query_id)!.sparse.slice(0, 5),
              });
            }
          }

          await client.query('COMMIT');
          transactionOpen = false;

          const cleanupCnt = await client.query("SELECT count(*)::int AS cnt FROM pg_class WHERE relname LIKE 's21_%'");
          const plannerRestored = (await client.query('SHOW enable_seqscan')).rows[0].enable_seqscan === plannerBefore;
          plannerRestoredObservation = plannerRestored;
          cleanupStatus = cleanupCnt.rows[0].cnt === 0 && plannerRestored ? 'CLEAN' : 'FAILED';
          if (cleanupStatus === 'FAILED') cleanupFailure = 'RELATIONS_OR_PLANNER_CHECK_FAILED';
          await closeClient();

          const chinesePassed = fusionResults.filter((f) => f.strict_first).length;

          phase = 'EVIDENCE_INTEGRITY';
          const repositoryNumericEvidence = {
            schema_version: 1 as const,
            run_id: runId,
            implementation_subject_head: subjectHeadS,
            provider_config: {
              configured_model_id: docOutcome.result.configuredModel.modelId,
              model_version_label: docOutcome.result.configuredModel.versionOrRevision,
              output_type: docOutcome.result.outputType,
              dense_dimension: 1024,
              document_text_type: 'document',
              query_text_type: 'query',
              endpoint_config_fingerprint: docOutcome.result.telemetry.endpointConfigFingerprint,
            },
            provider_calls: [
              {
                role: 'document' as const,
                text_type: 'document' as const,
                request_id: docOutcome.result.requestId,
                provider_request_id: docOutcome.result.providerRequestId,
                sample_ids: manifestParsed.documents.map((d) => d.doc_id),
              },
              {
                role: 'query' as const,
                text_type: 'query' as const,
                request_id: queryOutcome.result.requestId,
                provider_request_id: queryOutcome.result.providerRequestId,
                sample_ids: manifestParsed.queries.map((q) => q.query_id),
              },
            ],
            items: modeAItems,
            db_readback: modeADbReadback,
            query_document_results: modeAPairs,
          };
          const repositoryNumericEvidenceSha256 = sha256Canonical(repositoryNumericEvidence);
          const modeAEvaluation = evaluateModeANumericEvidence(
            repositoryNumericEvidence,
            repositoryNumericEvidenceSha256,
            { runId, subjectHead: subjectHeadS, manifest: manifestParsed },
          );

          const lowerFlags = deriveLowerFlags({
            mapping: mappingVerified ? 'PASS' : 'NOT_EVALUATED',
            provider: 'RAN_COMPLETE',
            evidenceMode: modeAEvaluation.state,
            linkedPgvector: dbFixturesVerified && cleanupStatus === 'CLEAN' ? 'PASS' : 'FAIL',
          });
          const fusionFlag = deriveFusionPrototypeVerified({
            fusionMechanicsOk: maxFusionDiff <= FUSION_RECOMPUTE_ABS_TOL,
            lowerTechnicalFlagsVerified:
              lowerFlags.MAPPING_CONTRACT_VERIFIED === 'VERIFIED' &&
              lowerFlags.SPARSE_PAYLOAD_VERIFIED === 'VERIFIED' &&
              lowerFlags.PGVECTOR_SPARSEVEC_VERIFIED === 'VERIFIED',
            chineseQueriesPassed: chinesePassed,
          });
          const flags: EvidenceFlags = {
            ...lowerFlags,
            FUSION_PROTOTYPE_VERIFIED: fusionFlag,
          };
          const states = deriveSpikeEvidenceStates({
            flags,
            cleanup_status: cleanupStatus,
            gateAndLineageValid: true,
          });

          const evidence = {
            schema_version: 1,
            evidence_kind: 'S21_SPARSEVEC_READINESS_SPIKE',
            run_id: runId,
            checked_at: new Date().toISOString(),
            evidence_ref: `tests/evidence/sparsevec-readiness-stage-a.json#subject=${subjectHeadS}#run=${runId}`,
            implementation_subject_head: subjectHeadS,
            implementation_subject_tree_clean: true,
            manifest_commit: manifestCommit,
            frozen_spec_head: FROZEN_SPEC_HEAD,
            frozen_spec_blob: FROZEN_SPEC_BLOB,
            planning_head: admittedPlanningHead,
            slice19_provenance: { pgvector_readiness_ci_run: slice19CiRun, image_ref: PINNED_PGVECTOR_IMAGE_REF },
            slice20_provenance: {
              implementation_pr: 142,
              implementation_head: '27a0ac5761b16ff7837a28936438f30aca1d68e0',
              implementation_merge_commit: 'db07babd42976e5e13dbe08bc3e5f1a9b1c8cbaf',
              original_audit2_result: 'FAIL',
              original_audit2_evidence_ref: 'issuecomment-7189854137',
              remediation_pr: 153,
              remediation_head: 'ff89fc97a4dd13b441a7ae474420674f82050f2f',
              final_audit2_closeout_ref: 'issuecomment-7206763327',
              remediation_merge_commit: '5c2ff5a16d4f9116141f60e973b82b88aa5fbe35',
              public_entry: 'apps/server/api/src/ai/embedding/index.ts',
            },
            stage: 'STAGE_A',
            stage_b: 'NOT_EVALUATED',
            stage_c: 'NOT_EVALUATED',
            postgres_version: pgVersion,
            postgres_version_num: pgVersionNum,
            tencentdb_kernel_version: 'NOT_APPLICABLE_STAGE_A',
            extension_name: 'vector',
            extension_version: extVersion,
            image_ref: PINNED_PGVECTOR_IMAGE_REF,
            image_digest_source: 'operator_docker_inspect',
            execution_role: execRole,
            runtime_superuser: rolSuper,
            runtime_bypassrls: rolBypass,
            runtime_public_schema_create: canCreatePublic,
            extension_owner: extOwner,
            provider_calls: [
              {
                role: 'document',
                text_type: 'document',
                configured_model_id: docOutcome.result.configuredModel.modelId,
                model_version_label: docOutcome.result.configuredModel.versionOrRevision,
                output_type: docOutcome.result.outputType,
                dense_dimension: 1024,
                request_id: docOutcome.result.requestId,
                provider_request_id: docOutcome.result.providerRequestId,
                provider_model_echo: docOutcome.result.providerModelEcho,
                endpoint_config_fingerprint: docOutcome.result.telemetry.endpointConfigFingerprint,
                usage_total_tokens: docOutcome.result.usage.totalTokens,
              },
              {
                role: 'query',
                text_type: 'query',
                configured_model_id: queryOutcome.result.configuredModel.modelId,
                model_version_label: queryOutcome.result.configuredModel.versionOrRevision,
                output_type: queryOutcome.result.outputType,
                dense_dimension: 1024,
                request_id: queryOutcome.result.requestId,
                provider_request_id: queryOutcome.result.providerRequestId,
                provider_model_echo: queryOutcome.result.providerModelEcho,
                endpoint_config_fingerprint: queryOutcome.result.telemetry.endpointConfigFingerprint,
                usage_total_tokens: queryOutcome.result.usage.totalTokens,
              },
            ],
            configured_sparse_cap: docConfig.maxSparseElements,
            sparse_vocabulary_bound: docConfig.sparseVocabularyMax ?? 'NOT_PROVIDED',
            sparse_dimension: SPARSE_D,
            dense_dimension: 1024,
            dimension_policy: 'S21_SPIKE_ONLY_D_1E9',
            items: lineageItems,
            observed_nnz_max: observedNnzMax,
            observed_min_index: observedMinIndex,
            observed_max_index: observedMaxIndex,
            evidence_mode: EVIDENCE_MODE_SAFE_REPOSITORY_NUMERIC,
            repository_numeric_evidence: repositoryNumericEvidence,
            repository_numeric_evidence_sha256: repositoryNumericEvidenceSha256,
            normalized_payload_evidence_ref: EVIDENCE_MODE_NOT_EVALUATED,
            normalized_payload_evidence_sha256: EVIDENCE_MODE_NOT_EVALUATED,
            normalized_payload_evidence_version: EVIDENCE_MODE_NOT_EVALUATED,
            normalized_payload_evidence_media_type: EVIDENCE_MODE_NOT_EVALUATED,
            normalized_payload_evidence_run_id: EVIDENCE_MODE_NOT_EVALUATED,
            normalized_payload_evidence_subject_head: EVIDENCE_MODE_NOT_EVALUATED,
            mapping_result: 'VERIFIED',
            db_roundtrip_result: 'VERIFIED',
            distance_result: 'VERIFIED',
            independent_calculation: 'VERIFIED',
            tolerances: {
              sparse_ip_rel: SPARSE_IP_REL_TOL,
              dense_cosine_abs: DENSE_COSINE_ABS_TOL,
              fusion_recompute_abs: FUSION_RECOMPUTE_ABS_TOL,
            },
            index_behavior: {
              hnsw_explain_index_used: true,
              planner_restored: plannerRestored,
              synthetic_boundaries: ['D', 'D+1', '16000', '16001', '1000', '1001'],
              actual_hnsw_compatible: actualHnswCompatible,
              actual_hnsw_observations: hnswObservations,
            },
            chinese_manifest_id: manifestParsed.manifest_id,
            chinese_manifest_sha256: manifestSha256,
            source_fingerprints: sourceFingerprints,
            queries: fusionResults.map((f) => ({
              query_id: f.query_id,
              expected_doc_id: f.expected_doc_id,
              ranked_doc_ids: f.ranked_doc_ids,
              dense_ranked_doc_ids: channelRankings.get(f.query_id)!.dense,
              sparse_ranked_doc_ids: channelRankings.get(f.query_id)!.sparse,
              raw_dense: Object.fromEntries(f.candidates.map((c) => [c.sample_id, c.raw_dense])),
              raw_sparse: Object.fromEntries(f.candidates.map((c) => [c.sample_id, c.raw_sparse])),
              norm_dense: Object.fromEntries(f.candidates.map((c) => [c.sample_id, c.norm_dense])),
              norm_sparse: Object.fromEntries(f.candidates.map((c) => [c.sample_id, c.norm_sparse])),
              fused: Object.fromEntries(f.candidates.map((c) => [c.sample_id, c.fused])),
              strict_first: f.strict_first,
            })),
            chinese_queries_passed: chinesePassed,
            fusion_reference: { formula_id: 'S21-MINMAX-0.5-0.5-V1', recompute_max_abs_diff: maxFusionDiff },
            negative_probes: [],
            cleanup_status: cleanupStatus,
            limitations: cleanupFailure ? [`CLEANUP:${cleanupFailure}`] : [],
            flags,
            ...states,
            readiness_scope: 'CANDIDATE_A_SPARSEVEC_SPIKE_STAGE_A_ONLY',
            candidate_b_status: 'UNAFFECTED',
            candidate_c_status: 'UNAFFECTED',
            rag_readiness: 'NOT_DERIVED',
            production_route_selection: 'DEFERRED_TO_GOLD_DATASET',
          };

          const check = validateSanitizedEvidence(evidence, manifestParsed);
          expect(check).toEqual({ ok: true });
          phase = 'EVIDENCE_OUTPUT';
          writeEvidence(evidence);
          emittedReadiness = states.candidate_a_readiness_state;
        } finally {
          if (transactionOpen) {
            try {
              await client.query('ROLLBACK');
              transactionOpen = false;
            } catch {
              cleanupStatus = 'FAILED';
              cleanupFailure = 'ROLLBACK_FAILED';
            }
          }
        }
      } catch (error) {
        if (emittedReadiness !== undefined) throw error;
        if (phase === 'EVIDENCE_OUTPUT') {
          throw new Error(`Current run ${runId} evidence could not be confirmed at ${phase}`, { cause: error });
        }
        if (connected && cleanupStatus === 'CLEAN') {
          try {
            const relationCount = await client.query("SELECT count(*)::int AS cnt FROM pg_class WHERE relname LIKE 's21_%'");
            const plannerRestored = plannerBefore === undefined ||
              (await client.query('SHOW enable_seqscan')).rows[0].enable_seqscan === plannerBefore;
            plannerRestoredObservation = plannerRestored;
            if (relationCount.rows[0].cnt !== 0 || !plannerRestored) {
              cleanupStatus = 'FAILED';
              cleanupFailure = 'RELATIONS_OR_PLANNER_CHECK_FAILED';
            }
          } catch {
            cleanupStatus = 'FAILED';
            cleanupFailure = 'CLEANUP_CHECK_FAILED';
          }
        }
        const dbUnavailable = phase === 'DB_IDENTITY' && !connected;
        await closeClient();
        try {
          const upstreamUnavailable = dbUnavailable || (providerFailure !== undefined && (
            providerFailure.errorClass === 'BLOCKED' || providerFailure.errorClass === 'RETRYABLE' ||
            ['AUTH_TERMINAL', 'DEADLINE_EXCEEDED', 'RETRY_EXHAUSTED'].includes(providerFailure.errorCode)
          ));
          const reason = providerFailure?.errorCode ??
            (upstreamUnavailable ? 'DB_CONNECTION_UNAVAILABLE' : error instanceof Error && error.message.startsWith('INVALID_EXPERIMENT_CONFIG')
              ? 'INVALID_EXPERIMENT_CONFIG' : 'DETERMINISTIC_FAILURE');
          writeNonpositiveEvidence(reason, upstreamUnavailable);
        } catch (outputError) {
          throw new AggregateError([error, outputError], `Current run ${runId} evidence unavailable at ${phase}`);
        }
        throw error;
      } finally {
        await closeClient();
      }
      expect(emittedReadiness, `Current run ${runId} completed with a recorded deterministic failure`).not.toBe('FAIL');
    }, 300_000);
  });
}
