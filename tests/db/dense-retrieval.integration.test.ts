import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { Client, Pool, type PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { withProfessionalKnowledgeAdminTransaction, withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import { listExactSceneKnowledgeVersionIds, persistDenseProjection } from '../../apps/server/api/src/ai/dense-retrieval/repository.js';
import { createAdminPool } from '../setup/db.js';
import { createSafetyFixture } from '../setup/safety.js';
import { createConsentRequest, createMember, grantConsent, revokeConsent } from '../setup/api.js';
import { buildApp } from '../../apps/server/api/src/app.js';
import { generateDenseKnowledgeProjection, rankDenseKnowledge, retrieveCandidateBContext, retrieveDenseContext, type CandidateBDatabase } from '../../apps/server/api/src/ai/dense-retrieval/index.js';
import { denseConfigFingerprint, deriveKnowledgeChunks } from '../../apps/server/api/src/ai/dense-retrieval/projection.js';
import { createEmbeddingProvider, loadEmbeddingRuntimeConfig } from '../../apps/server/api/src/ai/embedding/index.js';
import { withDenseRetrievalAdmission } from '../../apps/server/api/src/ai/dense-retrieval/admission.js';
import { retireInterventionDefinition } from '../../apps/server/api/src/services/intervention-definitions.js';
import { TEST_ONLY_QUALIFICATION_PROVIDER } from '../support/intervention.js';
import { releaseKnowledgeVersion } from '../../apps/server/api/src/services/professional-knowledge.js';
import type { VerifiedKnowledgeEligibilityFacts } from '../../apps/server/api/src/services/professional-knowledge-consumption.js';
import {
  getProfessionalKnowledgeVersion,
  hashProfessionalKnowledgeApprovalBinding,
  hashProfessionalKnowledgeContent,
  hashProfessionalKnowledgeSourceSet,
  type ProfessionalApprovalProof,
  type ScenePackageProfessionalKnowledgeRef,
} from '@xiaoshuyin/domain';

const runtimeUrl = process.env['DATABASE_URL'];
const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
type DenseRankRow = { id: string; distance: number; eligibleCount: number };
type DenseProjectionRow = { id: string; pointerHash: string; chunkHash: string };

describe('Slice 24 projection schema', () => {
  it('exposes only the two scoped policies on a forced-RLS table', async () => {
    if (!runtimeUrl) throw new Error('DATABASE_URL is required for the Slice 24 PostgreSQL verification');
    const client = new Client({ connectionString: runtimeUrl });
    await client.connect();
    try {
      const table = await client.query(`
        SELECT relrowsecurity, relforcerowsecurity,
               has_table_privilege(current_user, oid, 'SELECT') AS can_select,
               has_table_privilege(current_user, oid, 'INSERT') AS can_insert,
               has_table_privilege(current_user, oid, 'UPDATE') AS can_update,
               has_table_privilege(current_user, oid, 'DELETE') AS can_delete,
               has_table_privilege(current_user, oid, 'TRUNCATE') AS can_truncate
        FROM pg_class
        WHERE oid = to_regclass('public.knowledge_embeddings')
      `);
      expect(table.rows).toEqual([{
        relrowsecurity: true, relforcerowsecurity: true,
        can_select: true, can_insert: true, can_update: false,
        can_delete: false, can_truncate: false,
      }]);

      const policies = await client.query(`
        SELECT policyname, roles::text[] AS roles, cmd
        FROM pg_policies WHERE schemaname = 'public' AND tablename = 'knowledge_embeddings'
        ORDER BY policyname
      `);
      expect(policies.rows).toEqual([
        { policyname: 'knowledge_embeddings_admin_insert', roles: ['xiaoshuyin_app'], cmd: 'INSERT' },
        { policyname: 'knowledge_embeddings_current_read', roles: ['xiaoshuyin_app'], cmd: 'SELECT' },
      ]);
      expect((await client.query('SELECT id FROM knowledge_embeddings')).rows).toEqual([]);
    } finally {
      await client.end();
    }
  });

  it('persists a source-bound projection under the ordinary role and fences stale or duplicate identities', async () => {
    if (!runtimeUrl) throw new Error('DATABASE_URL is required for the Slice 24 PostgreSQL verification');
    const writer = new Pool({ connectionString: runtimeUrl });
    const reader = new Pool({ connectionString: runtimeUrl });
    const admin = createAdminPool();
    try {
      const { rows: [{ id: accountId }] } = await admin.query(
        'INSERT INTO accounts (wechat_openid) VALUES ($1) RETURNING id',
        [`s24-projection-${crypto.randomUUID()}`],
      );
      const { rows: [{ id: personId }] } = await admin.query(
        'INSERT INTO persons (account_id, created_by_account_id) VALUES ($1,$1) RETURNING id',
        [accountId],
      );
      const { rows: [{ id: assignmentId }] } = await admin.query(
        `INSERT INTO staff_assignments (account_id, person_id, capability, scope_type, granted_by_account_id, valid_from)
         VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1,clock_timestamp() - interval '1 minute') RETURNING id`,
        [accountId, personId],
      );
      const actor = { accountId, assignmentId };
      const { rows: [{ id: knowledgeId }] } = await admin.query(
        'INSERT INTO professional_knowledge_items (knowledge_key, created_by_account_id, created_by_person_id) VALUES ($1,$2,$3) RETURNING id',
        [`s24-projection-${crypto.randomUUID()}`, accountId, personId],
      );
      const contentHash = 'a'.repeat(64);
      const sourceSetHash = 'b'.repeat(64);
      // Synthetic lifecycle rows isolate the 042 policy from Approval and generation orchestration.
      const { rows: versions } = await admin.query(
        `INSERT INTO professional_knowledge_versions
           (knowledge_id, semantic_version, lifecycle_status, review_state, validity_state, content,
            content_hash, source_set_hash, scope_metadata, locale, released_at, effective_from,
            effective_to, created_by_account_id, created_by_person_id)
         VALUES
           ($1,'1.0.0','PUBLISHED','CURRENT','VALID','{"body":"technical fixture"}',$2,$3,$4,'zh-CN',
            now() - interval '2 days',now() - interval '2 days',now() - interval '1 day',$5,$6),
           ($1,'2.0.0','PUBLISHED','CURRENT','VALID','{"body":"technical fixture"}',$2,$3,$4,'zh-CN',
            now() - interval '1 day',now() - interval '1 day',NULL,$5,$6)
         RETURNING id, semantic_version`,
        [knowledgeId, contentHash, sourceSetHash, {
          product: 'V1', sceneCode: 'DIGITAL_USE', scenePackageVersion: 'technical-fixture',
          stages: ['ASSESSMENT'], ageBands: ['MINOR_14_17'], applicability: [],
          exclusions: [], riskLevels: ['LOW'], locale: 'zh-CN',
        }, accountId, personId],
      );
      const currentVersion = versions.find(({ semantic_version }) => semantic_version === '2.0.0')!.id;
      const expiredVersion = versions.find(({ semantic_version }) => semantic_version === '1.0.0')!.id;
      const insert = (
        versionId: string,
        boundContentHash: string,
        boundSourceSetHash: string,
        configFingerprint = 'c'.repeat(64),
      ) =>
        withProfessionalKnowledgeAdminTransaction(writer, actor, (tx) => tx.query(
          `INSERT INTO knowledge_embeddings
             (knowledge_version_id, content_hash, source_set_hash, chunk_scheme, chunk_pointer,
              chunk_pointer_hash, chunk_hash, embedding_capability, configured_model_id, configured_model_revision,
              config_fingerprint, dense_dimension, embedding_role, embedding, provider_model_echo, observed_response_envelope)
           VALUES ($1,$2,$3,'v1','/body',$4,$5,'020','technical-model','revision',$6,2,'document',
                   '[0.125,-0.25]'::vector,'PROVIDER_MODEL_ECHO_NOT_AVAILABLE','HTTP_OUTPUT_WRAPPED')
           RETURNING id`,
          [versionId, boundContentHash, boundSourceSetHash, createHash('sha256').update('/body').digest('hex'),
            createHash('sha256').update('technical fixture').digest('hex'), configFingerprint],
        ));

      const { rows: [{ id }] } = await insert(currentVersion, contentHash, sourceSetHash);
      await expect(insert(currentVersion, contentHash, sourceSetHash)).rejects.toMatchObject({
        code: '23505', constraint: 'knowledge_embeddings_logical_identity_key',
      });
      await expect(insert(currentVersion, 'd'.repeat(64), sourceSetHash)).rejects.toMatchObject({ code: '42501' });
      await expect(insert(currentVersion, contentHash, 'e'.repeat(64))).rejects.toMatchObject({ code: '42501' });
      await expect(insert(expiredVersion, contentHash, sourceSetHash)).rejects.toMatchObject({ code: '42501' });

      const read = 'SELECT id, knowledge_version_id, embedding::text FROM knowledge_embeddings WHERE id = $1';
      const visible = await withProfessionalKnowledgeAdminTransaction(reader, actor, (tx) => tx.query(read, [id]));
      expect(visible.rows).toEqual([{ id, knowledge_version_id: currentVersion, embedding: '[0.125,-0.25]' }]);
      expect((await reader.query(read, [id])).rows).toEqual([]);

      const familyId = crypto.randomUUID();
      await admin.query(
        "INSERT INTO families (id, display_name, created_by_person_id) VALUES ($1,'S24 projection fixture',$2)",
        [familyId, personId],
      );
      await admin.query('INSERT INTO family_members (family_id, person_id) VALUES ($1,$2)', [familyId, personId]);
      const familyContext = { accountId, personId, familyId, purpose: 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION' };
      const familyRead = await withRlsTransaction(reader, familyContext, (tx) => tx.query(read, [id]));
      expect(familyRead.rows).toEqual(visible.rows);
      const ref = { knowledgeId, semanticVersion: '2.0.0', contentHash, sourceSetHash };
      const lookup = (refs: typeof ref[], purpose = familyContext.purpose) =>
        withRlsTransaction(reader, { ...familyContext, purpose },
          (tx) => listExactSceneKnowledgeVersionIds(tx, refs));
      await expect(lookup([ref, ref, { ...ref, knowledgeId: crypto.randomUUID() }]))
        .resolves.toEqual([currentVersion]);
      await expect(lookup([{ ...ref, contentHash: 'd'.repeat(64) }])).resolves.toEqual([]);
      await expect(lookup([{ ...ref, sourceSetHash: 'e'.repeat(64) }])).resolves.toEqual([]);
      await expect(lookup([{ ...ref, semanticVersion: '2.0.0\" OR TRUE' }])).resolves.toEqual([]);
      await expect(lookup([ref], 'FAMILY_MANAGEMENT')).resolves.toEqual([]);
      const wrongPurpose = await withRlsTransaction(reader, { ...familyContext, purpose: 'FAMILY_MANAGEMENT' },
        (tx) => tx.query(read, [id]));
      expect(wrongPurpose.rows).toEqual([]);
      await expect(withRlsTransaction(reader, { ...familyContext, familyId: crypto.randomUUID() },
        (tx) => tx.query(read, [id]))).rejects.toMatchObject({ code: '42501' });
      const { rows: [{ id: otherAccountId }] } = await admin.query(
        'INSERT INTO accounts (wechat_openid) VALUES ($1) RETURNING id',
        [`s24-projection-other-${crypto.randomUUID()}`],
      );
      await admin.query(
        'INSERT INTO persons (account_id, created_by_account_id) VALUES ($1,$1)',
        [otherAccountId],
      );
      await expect(withRlsTransaction(reader, { ...familyContext, accountId: otherAccountId },
        (tx) => tx.query(read, [id]))).rejects.toMatchObject({
          code: '42501', message: 'RLS_IDENTITY_CONTEXT_MISMATCH',
        });

      const revoked = await admin.query(
        `UPDATE staff_assignments SET revoked_at = clock_timestamp(), revoked_by_account_id = $2
         WHERE id = $1 AND account_id = $2 AND revoked_at IS NULL RETURNING id`,
        [assignmentId, accountId],
      );
      expect(revoked.rows).toEqual([{ id: assignmentId }]);
      await expect(withProfessionalKnowledgeAdminTransaction(reader, actor, (tx) => tx.query(read, [id])))
        .rejects.toMatchObject({ code: '42501', message: 'PROFESSIONAL_REVIEW_ASSIGNMENT_REQUIRED' });
      await expect(insert(currentVersion, contentHash, sourceSetHash, 'f'.repeat(64)))
        .rejects.toMatchObject({ code: '42501', message: 'PROFESSIONAL_REVIEW_ASSIGNMENT_REQUIRED' });
    } finally {
      await Promise.all([writer.end(), reader.end(), admin.end()]);
    }
  });

  it('binds the applied SQL bytes and rejects an unknown version and malformed projection rows', async () => {
    const admin = createAdminPool();
    try {
      const ledger = await admin.query(
        "SELECT content_checksum, checksum_origin FROM public.schema_migrations WHERE filename = '042_knowledge_embeddings.sql'"
      );
      const migration = readFileSync(new URL('../../db/migrations/042_knowledge_embeddings.sql', import.meta.url));
      expect(ledger.rows).toEqual([{
        content_checksum: createHash('sha256').update(migration).digest('hex'),
        checksum_origin: 'APPLIED',
      }]);

      const insert = (contentHash: string, dimension: number, role: string) => admin.query(
        `INSERT INTO knowledge_embeddings (
           knowledge_version_id, content_hash, source_set_hash, chunk_scheme,
           chunk_pointer, chunk_pointer_hash, chunk_hash, embedding_capability,
           configured_model_id, configured_model_revision, config_fingerprint,
           dense_dimension, embedding_role, embedding, provider_model_echo, observed_response_envelope
         ) VALUES (
           '00000000-0000-0000-0000-000000000000', $1, repeat('b',64), 'v1',
           '/body', repeat('c',64), repeat('d',64), '020', 'technical-model', 'revision',
           repeat('e',64), $2, $3, '[1,2]'::vector, 'PROVIDER_MODEL_ECHO_NOT_AVAILABLE',
           'HTTP_OUTPUT_WRAPPED'
         )`,
        [contentHash, dimension, role],
      );

      await expect(insert('a'.repeat(64), 2, 'document')).rejects.toMatchObject({ code: '23503' });
      await expect(insert('bad hash', 2, 'document')).rejects.toMatchObject({ code: '23514' });
      await expect(insert('a'.repeat(64), 3, 'document')).rejects.toMatchObject({ code: '23514' });
      await expect(insert('a'.repeat(64), 2, 'query')).rejects.toMatchObject({ code: '23514' });
    } finally {
      await admin.end();
    }
  });
});

describe('Slice 24 current Case admission', () => {
  it('admits the exact visible cohort under 017 authority and rejects drift and missing facts', async () => {
    const database = 'xsy_s24_admission_' + crypto.randomUUID().replaceAll('-', '');
    const control = createAdminPool();
    let created = false;
    let candidateCReceipt: object | undefined;
    let app: Awaited<ReturnType<typeof buildApp>> | undefined;
    let admin: Pool | undefined;
    let migrator: Client | undefined;
    let fixture: ReturnType<typeof createSafetyFixture> | undefined;
    const featureCode = 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION';
    const scenePackageVersion = 's24-synthetic';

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
      const key = 's24-admission-' + crypto.randomUUID();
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
        status: 'RESOLVED' as const, qualificationRef: 's24-test-only-qualification',
        reviewerIdentity: 's24-test-only-reviewer', reviewerAccountId: actor.accountId, reviewerPersonId: actor.personId,
        scope: reviewedScope, validFrom: new Date(now - 120_000).toISOString(), validTo: new Date(now + 300_000).toISOString(),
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
        fixture = createSafetyFixture({ app, admin, prefix: 'S24ADM_' + crypto.randomUUID() });
      } finally {
        if (priorUrl === undefined) delete process.env['DATABASE_URL'];
        else process.env['DATABASE_URL'] = priorUrl;
      }
      await migrator.connect();
      const owner = await fixture.login('owner');
      const outsider = await fixture.login('outsider');
      const reviewer = await fixture.login('reviewer');
      const familyId = await fixture.createFamily(owner, 'admission');
      const { id: caseId } = await fixture.createCase(owner);
      const publishCompliance = async (version: number, applicability: 'NOT_APPLICABLE' | 'UNKNOWN') => {
        await migrator!.query(
          `SELECT app.publish_compliance_feature_policy($1,'v1',$2,$3,$4,'BASELINE',
            'BASELINE','BASELINE','BASELINE',$5,$6,clock_timestamp() - interval '1 millisecond','migration:slice24-test')`,
          [featureCode, version === 1 ? null : version - 1, version, applicability,
            applicability === 'UNKNOWN' ? null : 'TEST ONLY',
            applicability === 'UNKNOWN' ? null : 'evidence://slice24/technical-admission'],
        );
      };
      await publishCompliance(1, 'NOT_APPLICABLE');
      const consentRequest = await createConsentRequest(app, owner.token, 's24-admission');
      expect(consentRequest.statusCode).toBe(201);
      const grant = await grantConsent(app, owner.token, 's24-admission', consentRequest.json().requestId);
      expect(grant.statusCode).toBe(201);
      const consentId = grant.json().id as string;
      const member = await createMember(app, owner.token, familyId, 's24-admission-child', {
        ageBand: 'UNDER_14', ageBandSource: 'GUARDIAN_RELAY', guardianConsentId: consentId,
      });
      expect(member.statusCode).toBe(201);
      const under14PersonId = member.json().personId as string;
      const otherMember = await createMember(app, owner.token, familyId, 's24-admission-teen', {
        ageBand: 'MINOR_14_17', ageBandSource: 'OTHER_MEMBER_RELAY',
      });
      expect(otherMember.statusCode).toBe(201);
      const otherMemberId = otherMember.json().personId as string;
      const targetPersonId = owner.personId;

      const callback = vi.fn<Parameters<typeof withDenseRetrievalAdmission<string[]>>[1]>(async (tx, admission) => {
        const { rows: [setting] } = await tx.query('SHOW transaction_isolation');
        expect(setting.transaction_isolation).toBe('repeatable read');
        return admission.versions.map(({ id }) => id);
      });
      const scope = {
        pool: fixture.pool, actor: { accountId: owner.accountId, personId: owner.personId }, familyId, caseId, targetPersonId,
      };
      await expect(withDenseRetrievalAdmission(scope, callback)).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
      await admin.query(
        `INSERT INTO digital_use_assessment_context(case_id,family_id,target_person_id,created_by_person_id)
         VALUES ($1,$2,$3,$4)`, [caseId, familyId, targetPersonId, owner.personId],
      );
      await expect(withDenseRetrievalAdmission(scope, callback)).rejects.toMatchObject({
        code: 'DEPENDENCY_UNAVAILABLE', dependency: 'SCENE_KNOWLEDGE_BINDING',
      });
      await admin.query(
        `INSERT INTO scene_node_states(family_id,case_id,scene_package_version,node_code,source_node_code,status)
         VALUES ($1,$2,$3,'A1001','A1001','AVAILABLE')`,
        [familyId, caseId, scenePackageVersion],
      );
      await expect(withDenseRetrievalAdmission(scope, callback)).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });

      const { rows: [{ id: assignmentId }] } = await admin.query<{ id: string }>(
        `INSERT INTO staff_assignments (account_id,person_id,capability,scope_type,granted_by_account_id,valid_from)
         VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1,clock_timestamp()-interval '1 minute') RETURNING id`,
        [reviewer.accountId, reviewer.personId],
      );
      const definitionContentHash = 'e'.repeat(64);
      async function seedIntervention(code: string) {
        const { rows: [{ id: definitionId }] } = await admin!.query<{ id: string }>(
        `INSERT INTO intervention_definitions (
           scene_id,intervention_code,version,content_hash,definition_state,target_problem_or_mechanism,
           formulation_dependencies,supporting_evidence_requirements,applicable_conditions,
           exclusion_or_contraindication_conditions,age_and_development_scope,rationale,
           intervention_steps,participation_and_consent_requirements,baseline_and_observation,
           expected_observable_change,burden_and_barriers,adverse_or_worsening_signals,
           review_window_and_criteria,stop_reassess_safety_referral_conditions,allowed_combinations,
           conflicting_interventions,professional_source_refs,created_by_person_id
         ) VALUES ('DIGITAL_USE',$3,1,$1,'CURRENT','Synthetic reference',
           '[]','[]','[]','[]','{}','Technical fixture','[]','{}','{}','[]','[]','[]','{}',
           '[]','[]','[]','[]',$2) RETURNING id`,
        [definitionContentHash, reviewer.personId, code],
      );
        return definitionId;
      }
      const definitionId = await seedIntervention('S24_TECHNICAL');
      const first = await publishControl(reviewer, assignmentId, 'Synthetic control one',
        { definitionId, definitionVersion: 1, contentHash: definitionContentHash });
      const second = await publishControl(reviewer, assignmentId, 'Synthetic control two', undefined,
        Array.from({ length: 23 }, (_, index) => '  合成 / Synthetic ranking control ' + index + '  '));
      let refs: readonly ScenePackageProfessionalKnowledgeRef[] = [first.ref, second.ref];
      let facts: VerifiedKnowledgeEligibilityFacts = {
        stage: 'ASSESSMENT', ageBand: 'ADULT', locale: 'zh-CN',
        applicabilityFacts: ['technical-match'], exclusionFacts: [], riskLevel: 'LOW',
      };
      let afterApproval: (() => void | Promise<void>) | undefined;
      let rejectFirstApproval = false;
      const approval = vi.fn(async ({ knowledgeId }: { knowledgeId: string }) => {
        const control = knowledgeId === first.ref.knowledgeId ? first : second;
        await afterApproval?.();
        if (rejectFirstApproval && control === first) return { status: 'INVALID' as const, reason: 'NOT_FOUND' };
        return { status: 'RESOLVED' as const, proof: control.proof };
      });
      const sceneBinding = vi.fn((packageVersion: string) => {
        expect(packageVersion).toBe(scenePackageVersion);
        return { status: 'RESOLVED' as const, sceneCode: 'DIGITAL_USE', scenePackageVersion: packageVersion, refs };
      });
      const run = (override: Partial<typeof scope> = {}) => withDenseRetrievalAdmission({
        ...scope, ...override,
        dependencies: {
          resolveSceneBinding: sceneBinding,
          async resolveEligibilityFacts() { return facts; },
          approvalProvider: { resolve: approval, async revalidate() { throw new Error('Unexpected revalidation'); } },
          qualificationProvider: { async resolve() { return first.qualification; } },
        },
      }, callback);

      const retrievalScope = scope;
      const expectedCohort = [first.versionId, second.versionId].sort();
      await expect(run()).resolves.toEqual(expectedCohort);
      const completeDecision = callback.mock.calls.at(-1)![1];
      expect(completeDecision.authorityFingerprint).toMatch(/^[a-f0-9]{64}$/);
      expect(completeDecision.validUntil).toBeInstanceOf(Date);
      rejectFirstApproval = true;
      await expect(run()).resolves.toEqual([second.versionId]);
      expect(callback.mock.calls.at(-1)![1].authorityFingerprint).not.toBe(completeDecision.authorityFingerprint);
      rejectFirstApproval = false;

      await expect(generateDenseKnowledgeProjection({
        pool: fixture.pool, actor: { accountId: reviewer.accountId, assignmentId }, versionId: first.versionId,
      })).rejects.toMatchObject({ code: 'BLOCKED' });

      const generationPool = new Pool({ connectionString: appUrl, max: 1, connectionTimeoutMillis: 1_000 });
      const concurrentPool = new Pool({ connectionString: appUrl, max: 1, connectionTimeoutMillis: 1_000 });
      type DelayedProcessingClock = {
        reads: number; sampleAt: number; until: Date; verified: boolean; sampled?: Date; observedAfter?: Date;
      };
      let delayedProcessingClock: DelayedProcessingClock | undefined;
      async function waitForDatabaseTime(until: Date) {
        return vi.waitFor(async () => {
          const { rows: [clock] } = await admin!.query<{ now: Date }>('SELECT clock_timestamp() AS now');
          expect(clock.now.getTime()).toBeGreaterThanOrEqual(until.getTime());
          return clock.now;
        }, { timeout: 25_000, interval: 20 });
      }
      let expiringStaff: { id: string; staffReads: number; delayClockResponse?: boolean; clockDelayed?: boolean } | undefined;
      let onProjectionRead: (() => Promise<void>) | undefined;
      let onDenseRank: ((tx: PoolClient, values: unknown[], rows: DenseRankRow[]) => Promise<void>) | undefined;
      let onDenseProjection: ((tx: PoolClient, values: string[], rows: DenseProjectionRow[]) => void) | undefined;
      const denseTransactions = new WeakMap<PoolClient, number>();
      let denseTransactionSequence = 0;
      let afterDocumentCommit: (() => void) | undefined;
      let afterFinalStaffDecision: (() => void) | undefined;
      let staffDecisions = 0;
      let documentCommits = 0;
      let dispatchExpiry: { id: string; commits: number } | undefined;
      let afterOwnerDecision: { commits: number; complete: () => void | Promise<void> } | undefined;
      async function waitForStaffExpiry(id: string) {
        await vi.waitFor(async () => {
          const { rows: [state] } = await admin!.query<{ expired: boolean }>(
            'SELECT valid_until <= clock_timestamp() AS expired FROM staff_assignments WHERE id=$1', [id],
          );
          expect(state.expired).toBe(true);
        }, { timeout: 6_000, interval: 25 });
      }
      generationPool.on('connect', client => {
        client.query = new Proxy(client.query, {
          apply(query, receiver, args) {
            const result = Reflect.apply(query, receiver, args);
            if (afterDocumentCommit && args[0] === 'COMMIT' && ++documentCommits === 2) {
              return Promise.resolve(result).then(rows => {
                afterDocumentCommit?.();
                return rows;
              });
            }
            if (afterFinalStaffDecision && typeof args[0] === 'string' &&
                args[0].includes('app.read_professional_knowledge_admin_staff_window') && ++staffDecisions === 4) {
              return Promise.resolve(result).then(rows => {
                afterFinalStaffDecision?.();
                return rows;
              });
            }
            const delay = delayedProcessingClock;
            if (delay && args[0] === 'SELECT clock_timestamp() AS now' && ++delay.reads === delay.sampleAt) {
              delayedProcessingClock = undefined;
              return Promise.resolve(result).then(async rows => {
                delay.sampled = rows.rows[0].now;
                expect(delay.sampled!.getTime()).toBeLessThan(delay.until.getTime());
                delay.observedAfter = await waitForDatabaseTime(delay.until);
                delay.verified = true;
                return rows;
              });
            }
            const decision = afterOwnerDecision;
            const statement = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string })?.text;
            if (/^begin(?: |$)/i.test(statement ?? '')) denseTransactions.set(client, ++denseTransactionSequence);
            if (decision && statement?.toLowerCase() === 'commit' && ++decision.commits === 2) {
              return Promise.resolve(result).then(async rows => {
                await decision.complete();
                return rows;
              });
            }
            const dispatch = dispatchExpiry;
            if (dispatch && args[0] === 'COMMIT' && ++dispatch.commits === 2) {
              return Promise.resolve(result).then(async rows => {
                await waitForStaffExpiry(dispatch.id);
                return rows;
              });
            }
            if (onDenseProjection && statement?.startsWith('SELECT id, chunk_pointer AS pointer,')) {
              const observeProjection = onDenseProjection;
              return Promise.resolve(result).then(rows => {
                observeProjection(client, args[1], rows.rows);
                return rows;
              });
            }
            if (onDenseRank && typeof args[0] === 'string' && args[0].includes('WITH eligible AS MATERIALIZED')) {
              const observeRank = onDenseRank;
              return Promise.resolve(result).then(async rows => {
                await observeRank(client, args[1], rows.rows);
                return rows;
              });
            }
            if (onProjectionRead && typeof args[0] === 'string' && args[0].includes('SELECT id,chunk_pointer,embedding_capability')) {
              const read = onProjectionRead;
              onProjectionRead = undefined;
              return Promise.resolve(result).then(async rows => {
                await read();
                return rows;
              });
            }
            const expiry = expiringStaff;
            if (!expiry || typeof args[0] !== 'string') return result;
            if (args[0].includes('app.read_professional_knowledge_admin_staff_window') && ++expiry.staffReads === 4 &&
                !expiry.delayClockResponse) {
              return Promise.resolve(result).then(async rows => {
                await waitForStaffExpiry(expiry.id);
                return rows;
              });
            }
            if (args[0] === 'SELECT clock_timestamp() AS now' && expiry.staffReads === 4 && expiry.delayClockResponse) {
              return Promise.resolve(result).then(async rows => {
                const { rows: [assignment] } = await admin!.query<{ valid_until: Date }>(
                  'SELECT valid_until FROM staff_assignments WHERE id=$1', [expiry.id],
                );
                expect(rows.rows[0].now.getTime()).toBeLessThan(assignment.valid_until.getTime());
                await waitForStaffExpiry(expiry.id);
                expiry.clockDelayed = true;
                return rows;
              });
            }
            return result;
          },
        });
      });
      try {
        const writer = { accountId: reviewer.accountId, assignmentId };
        const transportEnv = {
          DASHSCOPE_API_KEY: 'local-transport-fixture-only',
          DASHSCOPE_EMBEDDING_BASE_URL: 'https://s24-fixture.maas.aliyuncs.com',
          EMBEDDING_MODEL_ID: 'qwen3.7-text-embedding',
          EMBEDDING_MODEL_VERSION_OR_REVISION: 'fixture-revision',
          EMBEDDING_DENSE_DIMENSION: '2',
          EMBEDDING_OUTPUT_TYPE_DENSE_PARAM: 'dense',
          EMBEDDING_TEXT_TYPE: 'document',
          EMBEDDING_MAX_BATCH_SIZE: '1',
          EMBEDDING_MAX_INPUT_CHARS: '256',
          EMBEDDING_MAX_ATTEMPTS: '2',
          EMBEDDING_TOTAL_BUDGET_MS: '1500',
          EMBEDDING_RETRY_BASE_DELAY_MS: '50',
          EMBEDDING_REQUEST_TIMEOUT_MS: '1000',
        };
        const config = loadEmbeddingRuntimeConfig(transportEnv);
        const fingerprint = denseConfigFingerprint(config);
        const expiry = new Date(Date.now() + 180_000);
        let permission: 'ALLOWED' | 'DENIED' = 'DENIED';
        let duringEmbed: ((texts: readonly string[]) => void) | undefined;
        let incompleteSecondBatch = false;
        let failedSecondBatch = false;
        let verifiesModelEcho = false;
        let retryOnce = false;
        type LocalTransport = NonNullable<NonNullable<Parameters<typeof createEmbeddingProvider>[1]>['transport']>;
        const embed = vi.fn<LocalTransport['request']>(async request => {
          // The sole pool connection must be available while the Port promise runs.
          await generationPool.query('SELECT 1');
          expect(request.url).toBe(config.endpointUrl);
          expect(request.timeoutMs).toBeGreaterThan(0);
          expect(request.timeoutMs).toBeLessThanOrEqual(config.requestTimeoutMs);
          expect(request.body).toMatchObject({
            model: config.modelId,
            parameters: { dimension: 2, output_type: 'dense', text_type: 'document' },
          });
          const { input: { texts } } = request.body as { input: { texts: readonly string[] } };
          duringEmbed?.(texts);
          if (retryOnce) {
            retryOnce = false;
            return { status: 429, body: {}, retryAfter: null };
          }
          if (failedSecondBatch && texts[0] === first.body.note) {
            return { status: 400, body: {}, retryAfter: null };
          }
          return {
            status: 200, retryAfter: null,
            body: {
              request_id: 'synthetic-' + crypto.randomUUID(),
              ...(verifiesModelEcho ? { model: config.modelId } : {}),
              usage: { total_tokens: 1 },
              output: {
                embeddings: incompleteSecondBatch && texts[0] === first.body.note
                  ? [] : [{ text_index: 0, embedding: [0.1, 0.2] }],
              },
            },
          };
        });
        const scope = { pool: generationPool, actor: writer, versionId: first.versionId };
        type GenerationDependencies = NonNullable<Parameters<typeof generateDenseKnowledgeProjection>[0]['dependencies']>;
        function generationDependencies(control: typeof first): GenerationDependencies {
          const expected = deriveKnowledgeChunks(control.body, config.maxInputChars);
          const proof = async () => {
            await generationPool.query('SELECT 1');
            return { status: 'RESOLVED' as const, proof: control.proof };
          };
          return {
            embedding: { env: transportEnv, transport: { request: embed } },
            resolveSceneBinding: sceneBinding,
            approvalProvider: { resolve: proof, revalidate: proof },
            qualificationProvider: { async resolve() {
              await generationPool.query('SELECT 1');
              return control.qualification;
            } },
            async readProcessingPermission(_tx, request) {
              if (permission === 'DENIED') return { status: 'DENIED' };
              expect(request).toEqual({
                purpose: 'NONPERSONAL_TECHNICAL_DOCUMENT_EMBEDDING', versionId: control.versionId,
                contentHash: control.ref.contentHash, sourceSetHash: control.ref.sourceSetHash,
                configFingerprint: fingerprint, maxAttempts: 2, totalBudgetMs: 1_500,
                requestTimeoutMs: 1_000, retryBaseDelayMs: 50,
                chunks: expected.map(({ pointer, chunkHash }) => ({ pointer, chunkHash })),
              });
              return {
                status: 'ALLOWED', request, expiresAt: expiry,
                sourceRightsRef: 'synthetic-source-rights-v1', externalPermissionRef: 'synthetic-fixture-egress-v1',
              };
            },
          };
        }
        const generate = (control = first, pool = generationPool) => generateDenseKnowledgeProjection({
          ...scope, pool, versionId: control.versionId, dependencies: generationDependencies(control),
        });
        const projectionRows = (versionId: string) => admin!.query(
          `SELECT id,chunk_pointer,embedding::text,generation_request_ref,provider_model_echo
             FROM knowledge_embeddings WHERE knowledge_version_id=$1 ORDER BY chunk_pointer`, [versionId],
        ).then(result => result.rows);

        await expect(generate()).rejects.toMatchObject({ code: 'DENIED' });
        expect(embed).not.toHaveBeenCalled();
        const documentDeps = generationDependencies(first);
        for (const incompatible of [
          { EMBEDDING_TEXT_TYPE: 'query' },
          { DASHSCOPE_EMBEDDING_BASE_URL: 'https://unapproved.example' },
          { EMBEDDING_OUTPUT_TYPE_DENSE_PARAM: '' },
        ]) {
          await expect(generateDenseKnowledgeProjection({
            ...scope, dependencies: {
              ...documentDeps, embedding: { ...documentDeps.embedding, env: { ...transportEnv, ...incompatible } },
            },
          })).rejects.toMatchObject({ code: 'BLOCKED' });
        }
        expect(embed).not.toHaveBeenCalled();

        permission = 'ALLOWED';
        const wrongTransport = vi.fn(async () => ({ status: 400, body: {}, retryAfter: null }));
        const independentPort = createEmbeddingProvider({
          env: { ...transportEnv, EMBEDDING_TEXT_TYPE: 'query' },
        }, { transport: { request: wrongTransport } });
        const unbound = { config, port: independentPort } as unknown as GenerationDependencies['embedding'];
        await expect(generateDenseKnowledgeProjection({
          ...scope, dependencies: { ...generationDependencies(first), embedding: unbound },
        })).rejects.toMatchObject({ code: 'BLOCKED' });
        expect(wrongTransport).not.toHaveBeenCalled();
        duringEmbed = () => { permission = 'DENIED'; };
        await expect(generate()).rejects.toMatchObject({ code: 'DENIED' });
        expect(embed).toHaveBeenCalledTimes(1);
        expect(await projectionRows(first.versionId)).toEqual([]);
        permission = 'ALLOWED';
        embed.mockClear();
        duringEmbed = texts => {
          if (texts[0] === first.body.note) permission = 'DENIED';
        };
        await expect(generate()).rejects.toMatchObject({ code: 'DENIED' });
        expect(embed).toHaveBeenCalledTimes(2);
        expect(await projectionRows(first.versionId)).toEqual([]);
        permission = 'ALLOWED';
        duringEmbed = () => { transportEnv.EMBEDDING_MODEL_VERSION_OR_REVISION = 'replacement-revision'; };
        await expect(generate()).rejects.toMatchObject({ code: 'STALE' });
        expect(await projectionRows(first.versionId)).toEqual([]);
        transportEnv.EMBEDDING_MODEL_VERSION_OR_REVISION = 'fixture-revision';
        duringEmbed = undefined;
        const deps = generationDependencies(first);
        await expect(generateDenseKnowledgeProjection({
          ...scope, dependencies: {
            ...deps,
            approvalProvider: { ...deps.approvalProvider, async resolve() {
              return { status: 'UNAVAILABLE', reason: 'PROVIDER_UNAVAILABLE' };
            } },
          },
        })).rejects.toMatchObject({ code: 'BLOCKED' });
        expect(await projectionRows(first.versionId)).toEqual([]);
        incompleteSecondBatch = true;
        await expect(generate()).rejects.toMatchObject({
          code: 'FAILED', providerFailure: { errorClass: 'TERMINAL', errorCode: 'DENSE_CARDINALITY_MISMATCH' },
        });
        expect(await projectionRows(first.versionId)).toEqual([]);
        incompleteSecondBatch = false;
        failedSecondBatch = true;
        await expect(generate()).rejects.toMatchObject({
          code: 'FAILED', providerFailure: { errorClass: 'TERMINAL', errorCode: 'REQUEST_REJECTED' },
        });
        expect(await projectionRows(first.versionId)).toEqual([]);
        failedSecondBatch = false;

        const [firstIds, concurrentIds] = await Promise.all([generate(), generate(first, concurrentPool)]);
        expect(firstIds).toHaveLength(2);
        expect(concurrentIds).toEqual(firstIds);
        const stored = await projectionRows(first.versionId);
        expect(stored.map(row => row.id)).toEqual(firstIds);
        expect(stored.map(row => row.embedding)).toEqual(['[0.1,0.2]', '[0.1,0.2]']);
        expect(stored.map(row => row.chunk_pointer)).toEqual(['/body', '/note']);
        expect(stored.map(row => row.generation_request_ref)).toEqual(
          expect.arrayContaining([expect.any(String), expect.any(String)]),
        );
        expect(new Set(stored.map(row => row.generation_request_ref)).size).toBe(2);
        expect(stored.every(row => row.provider_model_echo === 'PROVIDER_MODEL_ECHO_NOT_AVAILABLE')).toBe(true);
        verifiesModelEcho = true;
        retryOnce = true;
        embed.mockClear();
        await expect(generate()).resolves.toEqual(firstIds);
        expect(embed).toHaveBeenCalledTimes(3);
        expect(embed.mock.calls[0]![0].body).toEqual(embed.mock.calls[1]![0].body);
        expect(await projectionRows(first.versionId)).toEqual(stored);
        verifiesModelEcho = false;

        const [, conflictChunk] = deriveKnowledgeChunks(second.body, config.maxInputChars);
        await withProfessionalKnowledgeAdminTransaction(generationPool, writer, tx => persistDenseProjection(tx, {
          versionId: second.versionId, contentHash: second.ref.contentHash, sourceSetHash: second.ref.sourceSetHash,
          configFingerprint: fingerprint, modelId: config.modelId, modelRevision: config.modelVersionOrRevision,
          dimension: config.denseDimension,
        }, [{ ...conflictChunk, vector: [4, 5], requestId: 'existing-technical-fixture', modelEcho: 'PROVIDER_MODEL_ECHO_NOT_AVAILABLE' }]));
        const oldProjection = await projectionRows(second.versionId);
        await expect(generate(second)).rejects.toMatchObject({ code: 'CONFLICT' });
        expect(await projectionRows(second.versionId)).toEqual(oldProjection);

        const queryText = '合成技术查询：光谱校准';
        let queryAllowed = true;
        let readQueryWindow: ((tx: PoolClient, budgetMs: number) => Promise<Date>) | undefined;
        let duringQuery: (() => void | Promise<void>) | undefined;
        let retryQueryOnce = false;
        const queryTransport = vi.fn<LocalTransport['request']>(async request => {
          await generationPool.query('SELECT 1');
          expect(request.body).toMatchObject({
            input: { texts: [queryText] },
            parameters: { dimension: 2, output_type: 'dense', text_type: 'query' },
          });
          await duringQuery?.();
          if (retryQueryOnce) {
            retryQueryOnce = false;
            return { status: 429, body: {}, retryAfter: null };
          }
          return { status: 200, retryAfter: null, body: {
            request_id: 'synthetic-dense-query',
            usage: { total_tokens: 1 },
            output: { embeddings: [{ text_index: 0, embedding: [0, 0] }] },
          } };
        });
        type RankingDependencies = NonNullable<Parameters<typeof rankDenseKnowledge>[0]['dependencies']>;
        const queryEnv = { ...transportEnv, EMBEDDING_TEXT_TYPE: 'query' };
        const rankingDependencies: RankingDependencies = {
          resolveSceneBinding: sceneBinding,
          async resolveEligibilityFacts() { return facts; },
          approvalProvider: { resolve: approval, async revalidate() { throw new Error('Unexpected revalidation'); } },
          qualificationProvider: { async resolve() { return first.qualification; } },
          embedding: { env: queryEnv, transport: { request: queryTransport } },
          async readQueryPermission(tx, request) {
            const expiresAt = readQueryWindow ? await readQueryWindow(tx, request.totalBudgetMs) : expiry;
            return queryAllowed ? { status: 'ALLOWED', request, permissionRef: 'synthetic-query-approved', expiresAt }
              : { status: 'DENIED' };
          },
        };
        const rank = () => rankDenseKnowledge({ ...retrievalScope, pool: generationPool, query: queryText, dependencies: rankingDependencies });
        refs = [first.ref, second.ref];
        await expect(rank()).rejects.toMatchObject({ code: 'INCOMPLETE_CORPUS' });
        refs = [];
        await expect(rank()).resolves.toMatchObject({ status: 'EMPTY' });
        expect(queryTransport).not.toHaveBeenCalled();
        refs = [first.ref];
        queryAllowed = false;
        await expect(rank()).rejects.toMatchObject({ code: 'DENIED' });
        expect(queryTransport).not.toHaveBeenCalled();
        queryAllowed = true;
        duringQuery = () => { queryAllowed = false; };
        await expect(rank()).rejects.toMatchObject({ code: 'DENIED' });
        expect(queryTransport).toHaveBeenCalledTimes(1);
        duringQuery = undefined;
        queryAllowed = true;
        retryQueryOnce = true;
        duringQuery = () => { queryEnv.EMBEDDING_MODEL_VERSION_OR_REVISION = 'changed-during-retry'; };
        await expect.soft(rank()).rejects.toMatchObject({ code: 'STALE', message: 'DENSE_QUERY_AUTHORITY_CHANGED' });
        expect.soft(queryTransport).toHaveBeenCalledTimes(2);
        duringQuery = undefined;
        queryEnv.EMBEDDING_MODEL_VERSION_OR_REVISION = 'fixture-revision';
        const ranked = await rank();
        expect(ranked.status).toBe('OK');
        if (ranked.status !== 'OK') throw new Error('Missing ranking');
        expect(ranked.cohort.map(row => row.id).sort()).toEqual(stored.map(row => row.id).sort());
        expect(ranked.cohort).toEqual(expect.arrayContaining([expect.objectContaining({
          versionId: first.versionId, ...first.ref, role: 'document', sources: [expect.objectContaining({ sourceVersion: '1' })],
        })]));
        expect(ranked.provenance).toMatchObject({
          configFingerprint: fingerprint, role: 'query', providerModelEcho: 'PROVIDER_MODEL_ECHO_NOT_AVAILABLE',
          corpusFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
        });
        expect(ranked.ranking.map(row => row.id)).toEqual(stored.map(row => row.id).sort());
        for (const row of ranked.ranking) expect(row.distance).toBeCloseTo(Math.hypot(Math.fround(0.1), Math.fround(0.2)), 7);
        refs = [first.ref, second.ref];

        const secondChunks = deriveKnowledgeChunks(second.body, config.maxInputChars);
        await withProfessionalKnowledgeAdminTransaction(generationPool, writer, tx => persistDenseProjection(tx, {
          versionId: second.versionId, contentHash: second.ref.contentHash, sourceSetHash: second.ref.sourceSetHash,
          configFingerprint: fingerprint, modelId: config.modelId, modelRevision: config.modelVersionOrRevision,
          dimension: config.denseDimension,
        }, secondChunks.filter(chunk => chunk.pointer !== conflictChunk.pointer).map((chunk, index) => ({
          ...chunk, vector: [index === 0 ? 1 : 2, 0], requestId: 'synthetic-ranking-window',
          modelEcho: 'PROVIDER_MODEL_ECHO_NOT_AVAILABLE',
        }))));
        rejectFirstApproval = true;
        queryEnv.EMBEDDING_TEXT_TYPE = 'document';
        await expect(rank()).rejects.toMatchObject({ code: 'BLOCKED' });
        queryEnv.EMBEDDING_TEXT_TYPE = 'query';
        queryEnv.EMBEDDING_MODEL_VERSION_OR_REVISION = 'incompatible';
        await expect(rank()).rejects.toMatchObject({ code: 'INCOMPLETE_CORPUS' });
        queryEnv.EMBEDDING_MODEL_VERSION_OR_REVISION = 'fixture-revision';
        expect(queryTransport).toHaveBeenCalledTimes(3);
        const persistedRankingRows = await projectionRows(second.versionId);
        const oracle = persistedRankingRows.map(({ id, embedding }) => ({
          id, distance: Math.hypot(...(JSON.parse(embedding) as number[]).map(Math.fround)),
        })).sort((left, right) => left.distance - right.distance || (left.id < right.id ? -1 : 1));
        expect(oracle).toHaveLength(25);
        expect(oracle[19]!.distance).toBe(oracle[20]!.distance);
        const window = await rank();
        if (window.status !== 'OK') throw new Error('Missing ranking window');
        expect(window.cohort.map(row => row.id).sort()).toEqual(oracle.map(row => row.id).sort());
        expect(window.ranking.map(row => row.id)).toEqual(oracle.slice(0, 20).map(row => row.id));
        window.ranking.forEach((row, index) => {
          const expected = oracle[index]!.distance;
          expect(Math.abs(row.distance - expected)).toBeLessThanOrEqual(1e-6 + 1e-6 * Math.abs(expected));
        });
        expect(Math.hypot(Math.fround(0.1), Math.fround(0.2))).toBeLessThan(oracle[0]!.distance);
        duringQuery = async () => {
          const result = await admin!.query(
            'UPDATE knowledge_embeddings SET embedding=$2::vector WHERE id=$1',
            [oracle[0]!.id, '[3,0]'],
          );
          expect(result.rowCount).toBe(1);
        };
        await expect(rank()).rejects.toMatchObject({ code: 'STALE' });
        duringQuery = undefined;
        rejectFirstApproval = false;

        type ContextDeps = NonNullable<Parameters<typeof retrieveDenseContext>[0]['dependencies']>;
        const rerankerOptions = { baseUrl: 'https://synthetic.cn-test.maas.aliyuncs.com/api/v1' };
        let rerankPermission = true;
        let rerankExpiry = expiry;
        let outsideRerankPermission: ((tx: PoolClient, budgetMs: number) => void | Promise<void>) | undefined;
        let duringRerank: (() => void | Promise<void>) | undefined;
        let overrideResults: readonly { index: number; relevance_score: number | string }[] | undefined;
        const rerankHttp = vi.fn<typeof globalThis.fetch>(async (url, init) => {
          await generationPool.query('SELECT 1');
          expect(String(url)).toBe(rerankerOptions.baseUrl + '/services/rerank/text-rerank/text-rerank');
          const payload = JSON.parse(String(init?.body)) as {
            model: string; input: { query: string; documents: string[] }; parameters: { instruct: string };
          };
          expect(payload).toMatchObject({
            model: 'qwen3-rerank', input: { query: queryText },
            parameters: { instruct: 'Rank candidates by relevance to the query.' },
          });
          const expectedByHash = new Map(secondChunks.map(chunk => [chunk.chunkHash, chunk.text]));
          const windowById = new Map(window.cohort.map(row => [row.id, row.chunkHash]));
          expect(payload.input.documents).toEqual(window.ranking.map(row => expectedByHash.get(windowById.get(row.id)!)));
          await duringRerank?.();
          const results = overrideResults ?? payload.input.documents.map((_, index) => ({
            index: payload.input.documents.length - index - 1, relevance_score: 0.8,
          }));
          return new Response(JSON.stringify({
            request_id: 'synthetic-rerank', usage: { total_tokens: 17 }, output: { results },
          }), { status: 200 });
        });
        const contextDeps: ContextDeps = {
          ...rankingDependencies,
          reranker: rerankerOptions,
          async readRerankPermission(tx, request) {
            await outsideRerankPermission?.(tx, request.totalBudgetMs);
            expect(request).toMatchObject({
              purpose: 'NONPERSONAL_TECHNICAL_QUERY_AND_CHUNK_RERANK',
              queryHash: createHash('sha256').update(queryText).digest('hex'),
              candidates: window.ranking.map(({ id }) =>
                expect.objectContaining({ id, versionId: second.versionId, sourceSetHash: second.ref.sourceSetHash })),
            });
            return rerankPermission ? {
              status: 'ALLOWED', request, permissionRef: 'synthetic-rerank-approved',
              sourceRightsRef: 'synthetic-source-rights', expiresAt: rerankExpiry,
            } : { status: 'DENIED' };
          },
        };
        const retrieve = () => retrieveDenseContext({
          ...retrievalScope, pool: generationPool, query: queryText, dependencies: contextDeps,
        });
        // Restore the vector changed in the dense test; the independent window is again current.
        await admin!.query('UPDATE knowledge_embeddings SET embedding=$2::vector WHERE id=$1', [oracle[0]!.id, '[1,0]']);
        vi.stubGlobal('fetch', rerankHttp);
        vi.stubEnv('DASHSCOPE_API_KEY', 'synthetic-offline-transport');
        try {
          refs = [];
          const queryCalls = queryTransport.mock.calls.length;
          await expect(retrieve()).resolves.toMatchObject({ status: 'EMPTY' });
          expect(queryTransport).toHaveBeenCalledTimes(queryCalls);
          refs = [first.ref, second.ref];
          rejectFirstApproval = true;
          rerankPermission = false;
          await expect(retrieve()).rejects.toMatchObject({ code: 'DENIED' });
          rerankPermission = true;
          rerankExpiry = new Date(0);
          await expect(retrieve()).rejects.toMatchObject({ code: 'DENIED' });
          rerankExpiry = expiry;
          duringQuery = () => { refs = [first.ref]; };
          await expect(retrieve()).rejects.toMatchObject({ code: 'STALE' });
          duringQuery = undefined;
          refs = [first.ref, second.ref];
          const approvedBaseUrl = rerankerOptions.baseUrl;
          duringQuery = () => { rerankerOptions.baseUrl = approvedBaseUrl.replace('synthetic', 'replacement'); };
          await expect(retrieve()).rejects.toMatchObject({ code: 'STALE' });
          rerankerOptions.baseUrl = approvedBaseUrl;
          duringQuery = undefined;
          outsideRerankPermission = () => { rerankerOptions.baseUrl = approvedBaseUrl.replace('synthetic', 'replacement'); };
          await expect(retrieve()).rejects.toMatchObject({ code: 'STALE' });
          rerankerOptions.baseUrl = approvedBaseUrl;
          outsideRerankPermission = undefined;
          expect(rerankHttp).not.toHaveBeenCalled();

          const result = await retrieve();
          expect(result.status).toBe('OK');
          if (result.status !== 'OK') throw new Error('Missing reranked output');
          expect(result.candidates.map(row => [row.id, row.rerankRank, row.rerankScore, row.denseDistance]))
            .toEqual(window.ranking.slice(0, 5).map((row, index) => [row.id, index + 1, 0.8, row.distance]));
          expect(result.candidates.every(row => row.versionId === second.versionId && !('candidateText' in row))).toBe(true);
          expect(rerankHttp).toHaveBeenCalledTimes(1);

          duringRerank = () => { rerankPermission = false; };
          await expect(retrieve()).rejects.toMatchObject({ code: 'DENIED' });
          rerankPermission = true;
          duringRerank = () => { rerankerOptions.baseUrl = approvedBaseUrl.replace('synthetic', 'replacement'); };
          await expect(retrieve()).rejects.toMatchObject({ code: 'STALE' });
          rerankerOptions.baseUrl = approvedBaseUrl;
          duringRerank = async () => {
            // Change a row outside the dense window; full-corpus freshness still invalidates release.
            const changed = await admin!.query('UPDATE knowledge_embeddings SET embedding=$2::vector WHERE id=$1',
              [oracle[24]!.id, '[8,8]']);
            expect(changed.rowCount).toBe(1);
          };
          await expect(retrieve()).rejects.toMatchObject({ code: 'STALE' });
          duringRerank = undefined;

          const validResults = window.ranking.map((_, index) => ({ index, relevance_score: 0.8 }));
          for (const malformed of [
            validResults.slice(1), [...validResults, { index: 20, relevance_score: 0.8 }],
            [{ index: 1, relevance_score: 0.8 }, ...validResults.slice(1)],
            [{ index: 22, relevance_score: 0.8 }, ...validResults.slice(1)],
            [{ index: 0, relevance_score: 'invalid' }, ...validResults.slice(1)],
          ]) {
            overrideResults = malformed;
            await expect(retrieve()).rejects.toMatchObject({ code: 'INVALID' });
          }
          expect(rerankHttp).toHaveBeenCalledTimes(9);
          overrideResults = undefined;

          async function setDelayedWindow(tx: PoolClient, budgetMs: number, sampleAt: number) {
            const { rows: [clock] } = await tx.query<{ cutoff: Date }>(
              "SELECT clock_timestamp() + interval '350 milliseconds' AS cutoff",
            );
            const probe: DelayedProcessingClock = { reads: 0, sampleAt, until: clock.cutoff, verified: false };
            delayedProcessingClock = probe;
            return { probe, expiresAt: new Date(clock.cutoff.getTime() + budgetMs) };
          }

          const priorQueries = queryTransport.mock.calls.length;
          let queryProbe: typeof delayedProcessingClock;
          readQueryWindow = async (tx, budgetMs) => {
            const { probe, expiresAt } = await setDelayedWindow(tx, budgetMs, 2);
            queryProbe = probe;
            return expiresAt;
          };
          await expect(retrieve()).rejects.toMatchObject({ code: 'DENIED', message: 'QUERY_PERMISSION_WINDOW_EXPIRED' });
          expect(queryProbe?.verified).toBe(true);
          expect(queryTransport).toHaveBeenCalledTimes(priorQueries);
          readQueryWindow = undefined;

          const priorReranks = rerankHttp.mock.calls.length;
          let rerankProbe: typeof delayedProcessingClock;
          outsideRerankPermission = async (tx, budgetMs) => {
            const { probe, expiresAt } = await setDelayedWindow(tx, budgetMs, 3);
            rerankProbe = probe;
            rerankExpiry = expiresAt;
          };
          await expect(retrieve()).rejects.toMatchObject({ code: 'DENIED', message: 'RERANK_PERMISSION_WINDOW_EXPIRED' });
          expect(rerankProbe?.verified).toBe(true);
          expect(rerankHttp).toHaveBeenCalledTimes(priorReranks);
          outsideRerankPermission = undefined;
          rerankExpiry = expiry;

          // Advance the monotonic clock during a retryable response. The real
          // production port must refuse its second POST under the DB-derived deadline.
          const monotonicNow = performance.now.bind(performance);
          let clockOffset = 0;
          const clock = vi.spyOn(performance, 'now').mockImplementation(() => monotonicNow() + clockOffset);
          outsideRerankPermission = async tx => {
            const { rows: [row] } = await tx.query<{ cutoff: Date }>(
              "SELECT clock_timestamp() + interval '22 seconds' AS cutoff",
            );
            rerankExpiry = row.cutoff;
          };
          // Complete the retry backoff on the same test clock so a native early
          // wake cannot end the transport budget before the permission check.
          const scheduleTimeout = globalThis.setTimeout;
          let retryTimerScheduled = false;
          const retryTimer = vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, delay, ...args) => {
            if (clockOffset === 0 || retryTimerScheduled || delay !== 1_000) {
              return scheduleTimeout(callback, delay, ...args);
            }
            retryTimerScheduled = true;
            return scheduleTimeout(() => {
              clockOffset += delay;
              callback(...args);
            }, 0);
          });
          const beforeRetry = rerankHttp.mock.calls.length;
          rerankHttp.mockImplementationOnce(async () => {
            clockOffset = 11_100;
            return Response.json({ code: 'Throttling' }, { status: 429 });
          });
          try {
            await expect(retrieve()).rejects.toMatchObject({ code: 'DENIED', message: 'RERANK_PERMISSION_WINDOW_EXPIRED' });
            expect(retryTimerScheduled).toBe(true);
            expect(rerankHttp).toHaveBeenCalledTimes(beforeRetry + 1);
          } finally {
            retryTimer.mockRestore();
            clock.mockRestore();
            outsideRerankPermission = undefined;
            rerankExpiry = expiry;
          }

          const strictJieba = process.env['S24_SAME_ROUND_JIEBA_VERIFY'] === '1';
          const strictDigest = process.env['S24_SAME_ROUND_JIEBA_DICTIONARY_SHA256'];
          const preparedDictionary = strictJieba ? 'jieba_user,xiaoshuyin_022_test' : 'TEST_ONLY_PGVECTOR_CONTROL';
          const stableDigest = strictJieba ? strictDigest! : createHash('sha256').update(preparedDictionary).digest('hex');
          const bindingConfig = {
            extension: strictJieba ? 'pg_jieba' : 'vector',
            configuration: strictJieba ? 'public.jiebacfg' : 'TEST_ONLY_PGVECTOR_CONTROL',
            dictionarySetting: preparedDictionary,
            dictionarySha256: stableDigest,
          };
          const readJieba = async ({ query }: CandidateBDatabase) => {
            const result = await query<{
              extension: string; extensionVersion: string; configuration: string | null; dictionarySetting: string | null;
            }>(`SELECT e.extname AS extension, e.extversion AS "extensionVersion",
                 (SELECT format('%I.%I', n.nspname, c.cfgname) FROM pg_ts_config c
                    JOIN pg_namespace n ON n.oid = c.cfgnamespace
                   WHERE n.nspname = 'public' AND c.cfgname = 'jiebacfg') AS configuration,
                 current_setting('pg_jieba.user_dict', true) AS "dictionarySetting"
                FROM pg_extension e WHERE e.extname = 'pg_jieba'`);
            const observed = result.rows[0];
            if (!observed?.configuration || !observed.dictionarySetting) return null;
            return {
              extension: observed.extension, extensionVersion: observed.extensionVersion,
              configuration: observed.configuration,
              dictionarySetting: observed.dictionarySetting,
            };
          };
          const identity = async (db: CandidateBDatabase) => {
            const result = await db.query<{ role: string; database: string; pid: number; xid: string; version: string; vector: string }>(
              `SELECT current_user AS role, current_database() AS database, pg_backend_pid() AS pid,
                      pg_current_xact_id()::text AS xid, current_setting('server_version_num') AS version,
                      (SELECT extversion FROM pg_extension WHERE extname='vector') AS vector`,
            );
            const row = result.rows[0]!;
            expect(row).toMatchObject({ role: 'xiaoshuyin_app', database, version: expect.stringMatching(/^18[0-9]{4}$/), vector: '0.8.7' });
            return row;
          };
          const readControl = async (db: CandidateBDatabase) => {
            const observed = await identity(db);
            const { rows: [substrate] } = await db.query<{ noExtension: boolean; noConfig: boolean }>(
              `SELECT NOT EXISTS (SELECT FROM pg_extension WHERE extname='pg_jieba') AS "noExtension",
                       NOT EXISTS (SELECT FROM pg_ts_config c JOIN pg_namespace n ON n.oid=c.cfgnamespace
                                    WHERE n.nspname='public' AND c.cfgname='jiebacfg') AS "noConfig"`,
            );
            expect(substrate).toEqual({ noExtension: true, noConfig: true });
            return { extension: 'vector', extensionVersion: observed.vector,
              configuration: 'TEST_ONLY_PGVECTOR_CONTROL', dictionarySetting: 'TEST_ONLY_PGVECTOR_CONTROL' };
          };
          let strictEvidenceRecorded = false;
          const readReal = async (db: CandidateBDatabase) => {
            const dbIdentity = await identity(db);
            const receipt = await readJieba(db);
            if (!receipt) return null;
            const { rows: [probe] } = await db.query<{ lexemes: string[]; elevated: boolean }>(
              `SELECT tsvector_to_array(to_tsvector('public.jiebacfg', $1)) AS lexemes,
                      (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname=current_user)
                      OR has_schema_privilege(current_user,'public','CREATE') AS elevated`,
              ['手机使用合约等历史设计有价值。'],
            );
            expect(probe).toMatchObject({ elevated: false });
            expect(probe!.lexemes).toContain('手机使用合约');
            if (!strictEvidenceRecorded) {
              strictEvidenceRecorded = true;
              console.info('T2410 strict PostgreSQL receipt', {
                role: dbIdentity.role, postgres: dbIdentity.version, vector: dbIdentity.vector,
                ...receipt, dictionarySha256: strictDigest, dictionaryProbe: 'PASS',
              });
            }
            return receipt;
          };
          if (strictJieba) {
            const manifest = JSON.parse(readFileSync('tests/fixtures/pg-jieba-readiness/lexicon-manifest.json', 'utf8'));
            expect(strictDigest).toBe(manifest.dictionary_sha256);
            expect(preparedDictionary).toBe(manifest.loaded_user_dict);
          }
          if (!strictJieba) {
            console.info('T2410: pg_jieba positive lane NOT_EVALUATED; running the stock PostgreSQL control');
          }
          let queryPermissionMismatch = false;
          let queryAuthorityTx: Awaited<ReturnType<typeof identity>> | undefined;
          let capturedDb: CandidateBDatabase | undefined;
          let candidatePayload: string[] = [];
          let selectionCount = 0;
          let malformedSelection: 'foreign' | 'duplicate' | 'attempt' | 'leak' | 'getter' | 'iterator' | 'unawaited' | undefined;
          const tailId = oracle[24]!.id;
          const tailRef = window.cohort.find(row => row.id === tailId)!;
          const tailText = secondChunks.find(chunk => chunk.chunkHash === tailRef.chunkHash)!.text;
          const firstDenseId = oracle[0]!.id;
          const firstDenseRef = window.cohort.find(row => row.id === firstDenseId)!;
          const firstDenseText = secondChunks.find(chunk => chunk.chunkHash === firstDenseRef.chunkHash)!.text;
          const bRerank = vi.fn<typeof globalThis.fetch>(async (url, init) => {
            expect(String(url)).toBe(rerankerOptions.baseUrl + '/services/rerank/text-rerank/text-rerank');
            const payload = JSON.parse(String(init?.body));
            expect(payload).toMatchObject({
              model: 'qwen3-rerank',
              input: { query: queryText, documents: candidatePayload },
              parameters: { instruct: 'Rank candidates by relevance to the query.' },
            });
            await duringRerank?.();
            const results = overrideResults ?? candidatePayload.map((_, index) => ({ index, relevance_score: 0.8 }));
            return new Response(JSON.stringify({ request_id: 'synthetic-b-rerank', usage: { total_tokens: 17 }, output: { results } }));
          });
          const bScope = { ...retrievalScope, pool: generationPool, query: queryText };
          const baseQueryPermission = contextDeps.readQueryPermission;
          const bQueryPermission = vi.fn<typeof baseQueryPermission>(async (tx, request) => {
            queryAuthorityTx = await identity(tx);
            expect(request).toMatchObject({
              candidateB: { route: 'B', attemptId: expect.any(String), lexicalFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) },
              corpusFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
              queryHash: createHash('sha256').update(queryText).digest('hex'),
            });
            const permission = await baseQueryPermission(tx, request);
            if (permission.status !== 'ALLOWED' || !queryPermissionMismatch) return permission;
            return { ...permission, request: { ...request, candidateB: { ...request.candidateB!, attemptId: 'different' } } };
          });
          let rerankRequest: Parameters<ContextDeps['readRerankPermission']>[1] | undefined;
          let rerankPermissionMismatch = false;
          let bRerankPermissionRef = 'synthetic-b-rerank-approved';
          const bRerankPermission = vi.fn<ContextDeps['readRerankPermission']>(async (tx, request) => {
            const currentTx = await identity(tx);
            if (!rerankRequest) expect(currentTx).toEqual(queryAuthorityTx);
            rerankRequest = request;
            expect(request.candidates.map(({ id, versionId, sourceSetHash }) => [id, versionId, sourceSetHash]))
              .toEqual([tailId, firstDenseId].map(id => [id, second.versionId, second.ref.sourceSetHash]));
            return {
              status: 'ALLOWED',
              request: rerankPermissionMismatch ? { ...request, candidates: [...request.candidates].reverse() } : request,
              permissionRef: bRerankPermissionRef, sourceRightsRef: 'synthetic-source-rights', expiresAt: expiry,
            };
          });
          const receiptDriftMarker = 't2410-test-receipt-drift';
          const readCurrentLexicalBinding = async (db: CandidateBDatabase) => {
            const receipt = await (strictJieba ? readReal : readControl)(db);
            const { rows: [state] } = await db.query<{ name: string }>(
              "SELECT current_setting('application_name') AS name",
            );
            if (receipt && state?.name === receiptDriftMarker) {
              // A test-only session marker forces an observed receipt mismatch without changing the installed lexicon.
              return { ...receipt, extensionVersion: receipt.extensionVersion + '-changed' };
            }
            return receipt;
          };
          const candidateB: Parameters<typeof retrieveCandidateBContext>[0]['candidateB'] = {
            config: bindingConfig,
            readLexicalBinding: readCurrentLexicalBinding,
            async select(db, view) {
              selectionCount++;
              capturedDb = db;
              expect(await identity(db)).toEqual(queryAuthorityTx);
              expect(view.query).toBe(queryText);
              expect(view.denseRanking.map(row => row.id)).toEqual(oracle.slice(0, 20).map(row => row.id));
              expect(view.corpus.map(row => row.id).sort()).toEqual(oracle.map(row => row.id).sort());
              expect(view.corpus.every(row => createHash('sha256').update(row.text).digest('hex') === row.chunkHash)).toBe(true);
              expect(view.corpus.find(row => row.id === tailId)?.text).toBe(tailText);
              expect(Object.isFrozen(view.corpus[0])).toBe(true);
              expect(Object.isFrozen(view.corpus[0]!.sources[0])).toBe(true);
              expect(Reflect.set(view.corpus[0]!, 'text', 'forged fixture text')).toBe(false);
              expect(view.denseRanking.some(row => row.id === tailId)).toBe(false);
              const { rows } = await db.query<{ id: string }>(strictJieba
                ? `SELECT id FROM unnest($1::uuid[], $2::text[]) AS admitted(id, body)
                    WHERE body=$3 AND to_tsvector('public.jiebacfg',body) @@ plainto_tsquery('public.jiebacfg',$3)`
                : 'SELECT id FROM unnest($1::uuid[], $2::text[]) AS admitted(id, body) WHERE body=$3',
              [view.corpus.map(row => row.id), view.corpus.map(row => row.text), tailText]);
              expect(rows).toEqual([{ id: tailId }]);
              if (malformedSelection === 'leak') throw new Error(tailText);
              if (malformedSelection === 'unawaited') {
                void db.query('SELECT CAST($1 AS integer)', ['invalid technical integer']);
              }
              candidatePayload = [tailText, firstDenseText];
              if (malformedSelection === 'getter') {
                return { attemptId: view.attemptId, get ids(): readonly string[] { throw new Error(tailText); } };
              }
              if (malformedSelection === 'iterator') {
                const ids = [tailId, firstDenseId];
                ids[Symbol.iterator] = () => { throw new Error(tailText); };
                return { attemptId: view.attemptId, ids };
              }
              return { attemptId: malformedSelection === 'attempt' ? 'foreign-attempt' : view.attemptId,
                ids: malformedSelection === 'duplicate' ? [tailId, tailId] :
                  malformedSelection === 'foreign' ? ['unadmitted'] : [tailId, firstDenseId] };
            },
          };
          const retrieveB = async (operations = candidateB, actor = bScope.actor) => {
            rerankRequest = undefined;
            onDenseRank = async tx => { expect(await identity(tx)).toEqual(queryAuthorityTx); };
            try {
              return await retrieveCandidateBContext({ ...bScope, actor, candidateB: operations, dependencies: {
                ...contextDeps, readQueryPermission: bQueryPermission, readRerankPermission: bRerankPermission,
              } });
            } finally {
              onDenseRank = undefined;
            }
          };
          refs = [first.ref, second.ref];
          const bQueryCalls = queryTransport.mock.calls.length;
          await expect(retrieveB({ ...candidateB, readLexicalBinding: readJieba,
            config: { ...bindingConfig, dictionarySetting: 'nonexistent_022_dict' },
          })).rejects.toMatchObject({ code: 'BLOCKED' });
          expect(bQueryPermission).not.toHaveBeenCalled();
          expect(queryTransport).toHaveBeenCalledTimes(bQueryCalls);
          expect(selectionCount).toBe(0);
          vi.stubGlobal('fetch', bRerank);
          refs = [];
          await expect(retrieveB()).resolves.toEqual({ status: 'EMPTY' });
          expect(bQueryPermission).not.toHaveBeenCalled();
          expect(selectionCount).toBe(0);
          refs = [first.ref, second.ref];
          await expect(retrieveB(candidateB, outsider)).rejects.toMatchObject({ code: 'DENIED' });
          expect(selectionCount).toBe(0);
          queryPermissionMismatch = true;
          await expect(retrieveB()).rejects.toMatchObject({ code: 'DENIED' });
          queryPermissionMismatch = false;
          expect(queryTransport).toHaveBeenCalledTimes(bQueryCalls);
          expect(bRerank).not.toHaveBeenCalled();
          bQueryPermission.mockClear();
          await expect(retrieveB({
            ...candidateB,
            async readLexicalBinding(db) {
              const receipt = await readCurrentLexicalBinding(db);
              if (!receipt) return null;
              return { ...receipt, get extensionVersion(): string { throw new Error(tailText); } };
            },
          })).rejects.toMatchObject({ code: 'FAILED', message: 'B_LOCAL_OPERATION_FAILED' });
          expect(bQueryPermission).not.toHaveBeenCalled();
          expect(queryTransport).toHaveBeenCalledTimes(bQueryCalls);
          const bResult = await retrieveB();
          expect(bResult).toMatchObject({
            status: 'OK',
            candidates: [{ id: tailId, denseDistance: null }, { id: firstDenseId, denseDistance: oracle[0]!.distance }],
          });
          expect(JSON.stringify(bResult)).not.toContain(tailText);
          expect(bRerank).toHaveBeenCalledTimes(1);
          expect(rerankRequest).toMatchObject({ candidateB: bQueryPermission.mock.calls[0]![1].candidateB });
          await expect(capturedDb!.query('SELECT 1')).rejects.toMatchObject({ code: 'INVALID' });
          for (const invalid of ['foreign', 'duplicate', 'attempt', 'leak', 'getter', 'iterator', 'unawaited'] as const) {
            malformedSelection = invalid;
            await expect(retrieveB()).rejects.toMatchObject({
              code: ['leak', 'getter', 'iterator'].includes(invalid) ? 'FAILED' : 'INVALID',
              message: invalid === 'unawaited' ? 'B_DATABASE_QUERY_NOT_AWAITED' : expect.not.stringContaining(tailText),
            });
          }
          malformedSelection = undefined;
          await expect(retrieveB({
            ...candidateB, async select(_db, view) { return { attemptId: view.attemptId, ids: [tailId] }; },
          })).rejects.toMatchObject({ code: 'INVALID', message: 'B_DATABASE_QUERY_NOT_EXECUTED' });
          rerankPermissionMismatch = true;
          await expect(retrieveB()).rejects.toMatchObject({ code: 'DENIED' });
          rerankPermissionMismatch = false;
          expect(bRerank).toHaveBeenCalledTimes(1);
          const bAttemptsBeforeClock = queryTransport.mock.calls.length;
          let bQueryProbe: typeof delayedProcessingClock;
          readQueryWindow = async (tx, budgetMs) => {
            const { probe, expiresAt } = await setDelayedWindow(tx, budgetMs, 2);
            bQueryProbe = probe;
            return expiresAt;
          };
          await expect(retrieveB()).rejects.toMatchObject({ code: 'DENIED', message: 'QUERY_PERMISSION_WINDOW_EXPIRED' });
          expect(bQueryProbe?.verified).toBe(true);
          expect(queryTransport).toHaveBeenCalledTimes(bAttemptsBeforeClock);
          readQueryWindow = undefined;
          const afterBCommit = {
            commits: 0,
            complete() { bindingConfig.dictionarySetting = 'changed-after-initial-commit'; },
          };
          afterOwnerDecision = afterBCommit;
          try {
            await expect(retrieveB()).rejects.toMatchObject({ code: 'STALE', message: 'B_LEXICAL_CONFIG_CHANGED' });
            expect(afterBCommit.commits).toBe(2);
            expect(queryTransport).toHaveBeenCalledTimes(bAttemptsBeforeClock);
          } finally {
            afterOwnerDecision = undefined;
            bindingConfig.dictionarySetting = preparedDictionary;
          }
          duringQuery = () => { bindingConfig.dictionarySetting = 'changed-after-query'; };
          await expect(retrieveB()).rejects.toMatchObject({ code: 'STALE' });
          bindingConfig.dictionarySetting = preparedDictionary;
          duringQuery = undefined;
          expect(bRerank).toHaveBeenCalledTimes(1);
          duringRerank = () => { bindingConfig.dictionarySetting = 'changed-after-rerank'; };
          await expect(retrieveB()).rejects.toMatchObject({ code: 'STALE' });
          bindingConfig.dictionarySetting = preparedDictionary;
          duringRerank = undefined;
          expect(bRerank).toHaveBeenCalledTimes(2);
          overrideResults = [];
          await expect(retrieveB()).rejects.toMatchObject({ code: 'INVALID' });
          overrideResults = undefined;
          expect(bRerank).toHaveBeenCalledTimes(3);
          duringRerank = () => { bRerankPermissionRef = 'changed-synthetic-permission'; };
          await expect(retrieveB()).rejects.toMatchObject({ code: 'STALE', message: 'RERANK_PROCESSING_PERMISSION_CHANGED' });
          duringRerank = undefined;
          expect(bRerank).toHaveBeenCalledTimes(4);
          const setReceiptMarker = async (name: string) => {
            await generationPool.query("SELECT set_config('application_name', $1, false)", [name]);
          };
          const beforeReceiptDrift = { ...bindingConfig };
          duringQuery = () => setReceiptMarker(receiptDriftMarker);
          try {
            await expect(retrieveB()).rejects.toMatchObject({ code: 'STALE', message: 'B_LEXICAL_BINDING_CHANGED' });
            expect(bindingConfig).toEqual(beforeReceiptDrift);
            expect(bRerank).toHaveBeenCalledTimes(4);
          } finally {
            duringQuery = undefined;
            await setReceiptMarker('');
          }
          duringRerank = () => setReceiptMarker(receiptDriftMarker);
          try {
            await expect(retrieveB()).rejects.toMatchObject({ code: 'STALE', message: 'B_LEXICAL_BINDING_CHANGED' });
            expect(bindingConfig).toEqual(beforeReceiptDrift);
            expect(bRerank).toHaveBeenCalledTimes(5);
          } finally {
            duringRerank = undefined;
            await setReceiptMarker('');
          }
          vi.stubGlobal('fetch', rerankHttp);

          const excludedReviewer = await fixture.login('excluded-digest-reviewer');
          const { rows: [{ id: excludedAssignment }] } = await admin.query<{ id: string }>(
            `INSERT INTO staff_assignments
              (account_id,person_id,capability,scope_type,granted_by_account_id,valid_from,valid_until)
              VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1,clock_timestamp()-interval '1 minute',
                clock_timestamp()+interval '9 minutes') RETURNING id`,
            [excludedReviewer.accountId, excludedReviewer.personId],
          );
          const proofBackedExclusion = await publishControl(excludedReviewer, excludedAssignment, 'Synthetic excluded proof');
          refs = [first.ref, second.ref, proofBackedExclusion.ref];
          const digestDeps: ContextDeps = {
            ...contextDeps,
            approvalProvider: {
              ...contextDeps.approvalProvider,
              async resolve(request) {
                return request.knowledgeId === proofBackedExclusion.ref.knowledgeId
                  ? { status: 'RESOLVED', proof: proofBackedExclusion.proof }
                  : approval(request);
              },
            },
            qualificationProvider: {
              async resolve(request) {
                return request.reviewerAccountId === excludedReviewer.accountId
                  ? { status: 'INVALID', reason: 'QUALIFICATION_INVALID' }
                  : first.qualification;
              },
            },
          };
          const sameCorpus = () => withDenseRetrievalAdmission(
            { ...retrievalScope, pool: generationPool, dependencies: digestDeps },
            async (_tx, admission) => admission,
          );
          const retrieveWithExcludedProof = () => retrieveDenseContext({
            ...retrievalScope, pool: generationPool, query: queryText, dependencies: digestDeps,
          });
          const changeOnlyExcludedWindow = async (minutes: number) => {
            const update = await admin!.query(
              "UPDATE staff_assignments SET valid_until = clock_timestamp() + $2 * interval '1 minute' WHERE id = $1",
              [excludedAssignment, minutes],
            );
            expect(update.rowCount).toBe(1);
          };
          const before = await sameCorpus();
          const reranksBeforeQueryDrift = rerankHttp.mock.calls.length;
          duringQuery = () => changeOnlyExcludedWindow(8);
          await expect(retrieveWithExcludedProof()).rejects.toMatchObject({
            code: 'STALE', message: 'DENSE_QUERY_AUTHORITY_CHANGED',
          });
          duringQuery = undefined;
          expect(rerankHttp).toHaveBeenCalledTimes(reranksBeforeQueryDrift);
          const after = await sameCorpus();
          expect(before.versions.map(version => version.id)).toEqual([second.versionId]);
          expect(after.versions).toEqual(before.versions);
          expect(after.validUntil).toEqual(before.validUntil);
          expect(after.authorityFingerprint).not.toBe(before.authorityFingerprint);

          duringRerank = () => changeOnlyExcludedWindow(7);
          await expect(retrieveWithExcludedProof()).rejects.toMatchObject({
            code: 'STALE', message: 'DENSE_QUERY_AUTHORITY_CHANGED',
          });
          duringRerank = undefined;
          expect(rerankHttp).toHaveBeenCalledTimes(reranksBeforeQueryDrift + 1);
          const afterRerank = await sameCorpus();
          expect(afterRerank.versions).toEqual(after.versions);
          expect(afterRerank.validUntil).toEqual(after.validUntil);
          expect(afterRerank.authorityFingerprint).not.toBe(after.authorityFingerprint);

          // T2406 witness. Each scenario observes one C invocation through the real owner,
          // PostgreSQL rank and public 023 port. Only the provider transport is local.
          const admissionModule = await import('../../apps/server/api/src/ai/dense-retrieval/admission.js');
          const rerankerModule = await import('../../apps/server/api/src/ai/reranker/index.js');
          const originalAdmission = admissionModule.withDenseRetrievalAdmission;
          const originalReranker = rerankerModule.createReranker;
          type RerankPermissionRequest = Omit<Parameters<ContextDeps['readRerankPermission']>[1], 'candidateB'>;
          type NormalizedRerank = Awaited<ReturnType<ReturnType<typeof originalReranker>['rerank']>>;
          type ProjectedChunk = DenseProjectionRow & {
            versionId: string; revision: number; semanticVersion: string;
            contentHash: string; sourceSetHash: string; embeddingConfigFingerprint: string;
          };
          const closerExcluded = stored.map(({ id, embedding }) => ({
            id: id as string,
            distance: Math.hypot(...(JSON.parse(embedding) as number[]).map(Math.fround)),
          })).reduce((nearest, row) => row.distance < nearest.distance ? row : nearest);
          const protocolVersion = '023';

          async function observeC(
            scenario: 'eligible' | 'query-drift' | 'rerank-drift' | 'expired-window' | 'partial-response' | 'trusted-empty',
            status: 'OK' | 'STALE' | 'DENIED' | 'INVALID' | 'EMPTY',
            rankCount: number,
            sendCount: number,
            returnCount: number,
          ) {
            const attemptId = crypto.randomUUID();
            const queryHash = sha256(queryText);
            const queryCalls = queryTransport.mock.calls.length;
            const ownerDecisions: {
              transaction: number | null;
              versions: { id: string; revision: number; semanticVersion: string; contentHash: string; sourceSetHash: string }[];
              fingerprint: string;
              validUntil: string | null;
            }[] = [];
            const projections = new Map<number, ProjectedChunk[]>();
            const ranks: { transaction: number; admittedIds: string[]; cohort: ProjectedChunk[]; rows: DenseRankRow[] }[] = [];
            const permissions: { transaction: number | null; request: RerankPermissionRequest; expiresAt: string | null }[] = [];
            const portRequests: {
              protocolVersion: string; configFingerprint: string; endpointHash: string; instructHash: string;
              queryHash: string; candidates: { id: string; chunkHash: string }[];
            }[] = [];
            const physicalRequests: {
              model: string; endpointHash: string; instructHash: string; queryHash: string; chunkHashes: string[];
            }[] = [];
            const normalizedReturns: NormalizedRerank[] = [];
            let release: {
              status: string; reason: string | null; providerFailureCode: string | null;
              candidateIds: string[]; corpusFingerprint: string | null;
            };
            let deadline: Awaited<ReturnType<typeof setDelayedWindow>> | undefined;

            const admission = vi.spyOn(admissionModule, 'withDenseRetrievalAdmission').mockImplementation(
              (input, decide) => originalAdmission(input, (tx, snapshot) => {
                ownerDecisions.push({
                  transaction: denseTransactions.get(tx) ?? null,
                  versions: snapshot.versions.map(({ id, revision, semanticVersion, contentHash, sourceSetHash }) =>
                    ({ id, revision, semanticVersion, contentHash, sourceSetHash })),
                  fingerprint: snapshot.authorityFingerprint,
                  validUntil: snapshot.validUntil?.toISOString() ?? null,
                });
                return decide(tx, snapshot);
              }),
            );
            const reranker = vi.spyOn(rerankerModule, 'createReranker').mockImplementation(options => {
              const port = originalReranker(options);
              return {
                async rerank(request, assertSendWindow) {
                  portRequests.push({
                    protocolVersion,
                    configFingerprint: sha256(JSON.stringify([options, request.options.instruct, protocolVersion])),
                    endpointHash: sha256(options.baseUrl + '/services/rerank/text-rerank/text-rerank'),
                    instructHash: sha256(request.options.instruct),
                    queryHash: sha256(request.query),
                    candidates: request.candidates.map(({ candidateId, candidateText }) =>
                      ({ id: candidateId, chunkHash: sha256(candidateText) })),
                  });
                  const result = await port.rerank(request, assertSendWindow);
                  normalizedReturns.push({
                    provider: result.provider,
                    configuredModelId: result.configuredModelId,
                    configuredModelRevision: result.configuredModelRevision,
                    providerRequestId: result.providerRequestId,
                    usage: { totalTokens: result.usage.totalTokens },
                    results: result.results.map(({ candidateId, rank, score }) => ({ candidateId, rank, score })),
                  });
                  return result;
                },
              };
            });
            onDenseProjection = (tx, [versionId, contentHash, sourceSetHash, embeddingConfigFingerprint], rows) => {
              const transaction = denseTransactions.get(tx);
              const decision = ownerDecisions.find(item => item.transaction === transaction);
              const version = decision?.versions.find(item => item.id === versionId);
              if (transaction === undefined || !version) throw new Error('Projection read lacks its same-transaction owner version');
              expect([contentHash, sourceSetHash, embeddingConfigFingerprint]).toEqual([version.contentHash, version.sourceSetHash, fingerprint]);
              const projected = projections.get(transaction) ?? [];
              for (const { id, pointerHash, chunkHash } of rows) {
                projected.push({
                  id, pointerHash, chunkHash, versionId: version.id, revision: version.revision, semanticVersion: version.semanticVersion,
                  contentHash: version.contentHash, sourceSetHash: version.sourceSetHash, embeddingConfigFingerprint: fingerprint,
                });
              }
              projections.set(transaction, projected);
            };
            onDenseRank = async (tx, values, rows) => {
              expect(values[1]).toBe('[0,0]');
              expect(values.slice(2, 4)).toEqual([20, fingerprint]);
              const transaction = denseTransactions.get(tx);
              const cohort = transaction === undefined ? undefined : projections.get(transaction);
              if (transaction === undefined || !cohort) throw new Error('Rank lacks its same-transaction projection rows');
              ranks.push({
                transaction, cohort: [...cohort],
                admittedIds: [...values[0] as string[]],
                rows: rows.map(({ id, distance, eligibleCount }) => ({ id, distance, eligibleCount })),
              });
            };
            if (scenario === 'query-drift') duringQuery = () => changeOnlyExcludedWindow(6);
            const previousFetch = globalThis.fetch;
            vi.stubGlobal('fetch', async (url: RequestInfo | URL, init?: RequestInit) => {
              expect(String(url)).toBe(rerankerOptions.baseUrl + '/services/rerank/text-rerank/text-rerank');
              const request = JSON.parse(String(init?.body)) as {
                model: string; input: { query: string; documents: string[] }; parameters: { instruct: string };
              };
              expect(request.model).toBe('qwen3-rerank');
              physicalRequests.push({
                model: request.model, endpointHash: sha256(String(url)), instructHash: sha256(request.parameters.instruct),
                queryHash: sha256(request.input.query), chunkHashes: request.input.documents.map(sha256),
              });
              if (scenario === 'rerank-drift') await changeOnlyExcludedWindow(5);
              const count = request.input.documents.length;
              const results = request.input.documents.map((_, index) =>
                ({ index: count - index - 1, relevance_score: (count - index) / 100 }));
              return Response.json({ request_id: attemptId, usage: { total_tokens: 17 },
                output: { results: scenario === 'partial-response' ? results.slice(1) : results } });
            });
            try {
              const result = await retrieveDenseContext({ ...retrievalScope, pool: generationPool, query: queryText, dependencies: {
                ...digestDeps,
                async readRerankPermission(tx, request) {
                  const decision = await digestDeps.readRerankPermission(tx, request);
                  if (scenario === 'expired-window') deadline = await setDelayedWindow(tx, request.totalBudgetMs, 3);
                  const expiresAt = deadline?.expiresAt ?? (decision.status === 'ALLOWED' ? decision.expiresAt : null);
                  const { purpose, queryHash, corpusFingerprint, rerankerConfigFingerprint, totalBudgetMs, candidates } = request;
                  permissions.push({
                    transaction: denseTransactions.get(tx) ?? null,
                    expiresAt: expiresAt?.toISOString() ?? null,
                    request: { purpose, queryHash, corpusFingerprint, rerankerConfigFingerprint, totalBudgetMs,
                      candidates: candidates.map(({ id, versionId, revision, semanticVersion, contentHash, sourceSetHash, pointerHash, chunkHash }) =>
                        ({ id, versionId, revision, semanticVersion, contentHash, sourceSetHash, pointerHash, chunkHash })),
                    },
                  });
                  return deadline && decision.status === 'ALLOWED' ? { ...decision, expiresAt: deadline.expiresAt } : decision;
                },
              } });
              release = {
                status: result.status, reason: null, providerFailureCode: null,
                candidateIds: result.status === 'OK' ? result.candidates.map(row => row.id) : [],
                corpusFingerprint: result.status === 'OK' ? result.provenance.embedding.corpusFingerprint : null,
              };
            } catch (error) {
              if (!(error instanceof Error) || !('code' in error) || typeof error.code !== 'string') throw error;
              if (scenario === 'expired-window') expect(error.message).toBe('RERANK_PERMISSION_WINDOW_EXPIRED');
              if (scenario === 'query-drift' || scenario === 'rerank-drift') expect(error.message).toBe('DENSE_QUERY_AUTHORITY_CHANGED');
              const providerFailure = 'providerFailure' in error ? error.providerFailure as { code: unknown } : undefined;
              if (scenario === 'partial-response') {
                expect(error.message).toBe('DENSE_RERANK_FAILED');
                expect(providerFailure?.code).toBe('PARTIAL_RESPONSE');
              }
              if (error.code !== status) throw error;
              release = {
                status: error.code, reason: error.message,
                providerFailureCode: providerFailure?.code === 'PARTIAL_RESPONSE' ? providerFailure.code : null,
                candidateIds: [], corpusFingerprint: null,
              };
            } finally {
              duringQuery = undefined;
              delayedProcessingClock = undefined;
              onDenseRank = undefined;
              onDenseProjection = undefined;
              reranker.mockRestore();
              admission.mockRestore();
              vi.stubGlobal('fetch', previousFetch);
            }

            expect(globalThis.fetch).toBe(previousFetch);
            expect(admissionModule.withDenseRetrievalAdmission).toBe(originalAdmission);
            expect(rerankerModule.createReranker).toBe(originalReranker);
            const querySends = queryTransport.mock.calls.length - queryCalls;
            expect(querySends, scenario).toBe(status === 'EMPTY' ? 0 : 1);
            expect(release.status, scenario).toBe(status);
            expect(ownerDecisions.length, scenario).toBeGreaterThan(0);
            for (const decision of ownerDecisions) {
              expect(decision.versions.map(version => version.id)).toEqual(status === 'EMPTY' ? [] : [second.versionId]);
              expect(decision.fingerprint).toMatch(/^[a-f0-9]{64}$/);
              expect(decision.validUntil).toEqual(expect.any(String));
            }
            expect(ranks, scenario).toHaveLength(rankCount);
            expect(permissions, scenario).toHaveLength(status === 'OK' ? 2 : rankCount);
            expect(portRequests, scenario).toHaveLength(sendCount);
            expect(physicalRequests, scenario).toHaveLength(sendCount);
            expect(normalizedReturns, scenario).toHaveLength(returnCount);
            if (scenario === 'query-drift' || scenario === 'rerank-drift') {
              expect(new Set(ownerDecisions.map(decision => decision.fingerprint)).size).toBe(2);
              expect(new Set(ownerDecisions.map(decision => decision.validUntil)).size).toBe(1);
            }
            if (scenario === 'expired-window') expect(deadline?.probe.verified).toBe(true);

            const [rank] = ranks;
            const [port] = portRequests;
            const [send] = physicalRequests;
            const [returned] = normalizedReturns;
            const [approved, rechecked] = permissions;
            if (rank) {
              expect([...rank.admittedIds].sort()).toEqual(oracle.map(row => row.id).sort());
              expect(rank.cohort.map(row => row.id).sort()).toEqual([...rank.admittedIds].sort());
              const selected = new Map(rank.cohort.map(row => [row.id, row]));
              expect(approved?.request.candidates).toEqual(rank.rows.map(({ id }) => {
                const { embeddingConfigFingerprint: _fingerprint, ...identity } = selected.get(id)!;
                return identity;
              }));
              expect(closerExcluded.distance).toBeLessThan(rank.rows[0]!.distance);
              expect(rank.rows.map(row => row.id)).toEqual(oracle.slice(0, 20).map(row => row.id));
              rank.rows.forEach(({ distance, eligibleCount }, index) => {
                expect(distance).toBeCloseTo(oracle[index]!.distance, 6);
                expect(eligibleCount).toBe(25);
              });
              expect(stored.every(({ id }) => !rank.admittedIds.includes(id))).toBe(true);
              expect(rank.transaction).toEqual(expect.any(Number));
              expect(ownerDecisions.map(({ transaction }) => transaction)).toContain(rank.transaction);
              expect(approved?.transaction).toBe(rank.transaction);
              expect(approved?.request.candidates.map(({ id }) => id)).toEqual(rank.rows.map(({ id }) => id));
            }
            if (send) {
              expect(port).toMatchObject({
                queryHash, protocolVersion, configFingerprint: approved?.request.rerankerConfigFingerprint,
                candidates: approved?.request.candidates.map(({ id, chunkHash }) => ({ id, chunkHash })),
              });
              expect(send).toMatchObject({
                queryHash, instructHash: port?.instructHash, endpointHash: port?.endpointHash,
                chunkHashes: approved?.request.candidates.map(({ chunkHash }) => chunkHash),
              });
              expect(approved?.request.queryHash).toBe(queryHash);
              expect(approved?.request.corpusFingerprint).toMatch(/^[a-f0-9]{64}$/);
            }
            if (returned) {
              expect(returned).toMatchObject({
                provider: 'ALIBABA_DASHSCOPE', configuredModelId: send?.model, configuredModelRevision: null,
                providerRequestId: attemptId, usage: { totalTokens: 17 },
              });
              expect(returned.results.map(({ candidateId, rank, score }) => [candidateId, rank, score])).toEqual(
                [...portRequests[0]!.candidates].reverse().map(({ id }, index) => [id, index + 1, (20 - index) / 100]),
              );
            }
            if (status === 'OK') {
              expect(rechecked?.request).toEqual(approved?.request);
              expect(rechecked?.transaction).toBe(ownerDecisions.at(-1)?.transaction);
              expect(rechecked?.transaction).not.toBe(rank?.transaction);
              expect(release.corpusFingerprint).toBe(approved?.request.corpusFingerprint);
              expect(release.candidateIds).toEqual(returned?.results.slice(0, 5).map(({ candidateId }) => candidateId));
            }
            return {
              attemptId, scenario, queryHash, querySends, ownerDecisions, ranks, permissions, portRequests,
              physicalRequests, normalizedReturns, release,
              exclusionControl: rank ? { ...closerExcluded, nearestAdmittedDistance: rank.rows[0]!.distance } : null,
              deadline: deadline ? {
                cutoff: deadline.probe.until.toISOString(),
                permissionExpiresAt: deadline.expiresAt.toISOString(),
                databaseSampleBeforeCutoff: deadline.probe.sampled!.toISOString(),
                databaseObservedAtOrAfterCutoff: deadline.probe.observedAfter!.toISOString(),
              } : null,
            };
          }

          const candidateCAttempts = [
            await observeC('eligible', 'OK', 1, 1, 1),
            await observeC('query-drift', 'STALE', 0, 0, 0),
            await observeC('rerank-drift', 'STALE', 1, 1, 1),
            await observeC('expired-window', 'DENIED', 1, 0, 0),
            await observeC('partial-response', 'INVALID', 1, 1, 0),
          ];
          refs = [proofBackedExclusion.ref];
          candidateCAttempts.push(await observeC('trusted-empty', 'EMPTY', 0, 0, 0));
          candidateCReceipt = {
            schemaVersion: 2,
            fixture: { kind: 'SYNTHETIC_MECHANICS', scenePackageVersion },
            testSourceSha256: sha256(readFileSync(new URL(import.meta.url))),
            attempts: candidateCAttempts,
          };

          // This valid exclusion still bounds the empty decision's lifetime.
          refs = [proofBackedExclusion.ref];
          await admin.query(
            "UPDATE staff_assignments SET valid_until=clock_timestamp()+interval '1250 milliseconds' WHERE id=$1",
            [excludedAssignment],
          );
          const emptyExpiry = { commits: 0, complete: () => waitForStaffExpiry(excludedAssignment) };
          afterOwnerDecision = emptyExpiry;
          const emptyQueriesBefore = queryTransport.mock.calls.length;
          const emptySelectionBefore = selectionCount;
          const emptyReranksBefore = rerankHttp.mock.calls.length;
          try {
            await expect(retrieveCandidateBContext({ ...bScope, candidateB, dependencies: digestDeps }))
              .rejects.toMatchObject({ code: 'STALE', message: 'B_EMPTY_ADMISSION_EXPIRED' });
            expect(emptyExpiry.commits).toBe(2);
            expect(queryTransport).toHaveBeenCalledTimes(emptyQueriesBefore);
            expect(selectionCount).toBe(emptySelectionBefore);
            expect(rerankHttp).toHaveBeenCalledTimes(emptyReranksBefore);
          } finally {
            afterOwnerDecision = undefined;
          }
        } finally {
          vi.unstubAllGlobals();
          vi.unstubAllEnvs();
          rejectFirstApproval = false;
          duringQuery = undefined;
          refs = [first.ref, second.ref];
        }

        async function expiringAssignment(account: { accountId: string; personId: string }) {
          const { rows: [{ id }] } = await admin!.query<{ id: string }>(
            `INSERT INTO staff_assignments (account_id,person_id,capability,scope_type,granted_by_account_id,valid_from,valid_until)
             VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1,clock_timestamp()-interval '1 minute',
               clock_timestamp()+interval '2500 milliseconds') RETURNING id`,
            [account.accountId, account.personId],
          );
          return id;
        }
        const writerControl = await publishControl(reviewer, assignmentId, 'Synthetic writer expiry control');
        const shortWriter = await fixture.login('short-writer');
        const shortWriterAssignment = await expiringAssignment(shortWriter);
        refs = [first.ref, second.ref, writerControl.ref];
        expiringStaff = { id: shortWriterAssignment, staffReads: 0, delayClockResponse: true };
        const writerOutcome = await generateDenseKnowledgeProjection({
          ...scope, actor: { accountId: shortWriter.accountId, assignmentId: shortWriterAssignment },
          versionId: writerControl.versionId, dependencies: generationDependencies(writerControl),
        }).then(ids => ({ status: 'COMMITTED', ids }), error => ({ status: 'REJECTED', error }));
        expect.soft(writerOutcome, 'writer Staff expiry after final clock sampled but before reply')
          .toMatchObject({ status: 'REJECTED', error: { code: 'STALE' } });
        expect.soft(expiringStaff.staffReads).toBe(4);
        expect.soft(expiringStaff.clockDelayed).toBe(true);
        expect.soft(await projectionRows(writerControl.versionId)).toEqual([]);

        const shortReviewer = await fixture.login('short-reviewer');
        const shortReviewerAssignment = await expiringAssignment(shortReviewer);
        const reviewerControl = await publishControl(shortReviewer, shortReviewerAssignment, 'Synthetic reviewer expiry control');
        refs = [first.ref, second.ref, reviewerControl.ref];
        expiringStaff = { id: shortReviewerAssignment, staffReads: 0 };
        const reviewerOutcome = await generate(reviewerControl)
          .then(ids => ({ status: 'COMMITTED', ids }), error => ({ status: 'REJECTED', error }));
        expect.soft(reviewerOutcome, 'proof reviewer Staff expiry after final owner decision')
          .toMatchObject({ status: 'REJECTED', error: { code: 'STALE' } });
        expect.soft(expiringStaff.staffReads).toBe(4);
        expect.soft(await projectionRows(reviewerControl.versionId)).toEqual([]);
        expiringStaff = undefined;

        refs = [writerControl.ref];
        const dispatchWriterAssignment = await expiringAssignment(shortWriter);
        dispatchExpiry = { id: dispatchWriterAssignment, commits: 0 };
        embed.mockClear();
        await expect(generateDenseKnowledgeProjection({
          ...scope, actor: { accountId: shortWriter.accountId, assignmentId: dispatchWriterAssignment },
          versionId: writerControl.versionId, dependencies: generationDependencies(writerControl),
        })).rejects.toMatchObject({ code: 'DENIED', message: 'DOCUMENT_PROCESSING_PERMISSION_EXPIRED' });
        expect(dispatchExpiry.commits).toBe(2);
        expect(embed).not.toHaveBeenCalled();
        expect(await projectionRows(writerControl.versionId)).toEqual([]);
        dispatchExpiry = undefined;

        const dispatchReviewerAssignment = await expiringAssignment(shortReviewer);
        const dispatchReviewerControl = await publishControl(
          shortReviewer, dispatchReviewerAssignment, 'Synthetic reviewer dispatch expiry control',
        );
        refs = [dispatchReviewerControl.ref];
        dispatchExpiry = { id: dispatchReviewerAssignment, commits: 0 };
        await expect(generate(dispatchReviewerControl))
          .rejects.toMatchObject({ code: 'DENIED', message: 'DOCUMENT_PROCESSING_PERMISSION_EXPIRED' });
        expect(dispatchExpiry.commits).toBe(2);
        expect(embed).not.toHaveBeenCalled();
        expect(await projectionRows(dispatchReviewerControl.versionId)).toEqual([]);
        dispatchExpiry = undefined;
        refs = [first.ref, second.ref];
        refs = [first.ref, second.ref];
        const driftRevision = () => { transportEnv.EMBEDDING_MODEL_VERSION_OR_REVISION = 'changed-at-boundary'; };
        refs = [writerControl.ref];
        embed.mockClear();
        afterDocumentCommit = driftRevision;
        await expect.soft(generate(writerControl)).rejects.toMatchObject({ code: 'STALE' });
        expect.soft(documentCommits).toBe(2);
        expect.soft(embed).not.toHaveBeenCalled();
        expect.soft(await projectionRows(writerControl.versionId)).toEqual([]);
        afterDocumentCommit = undefined;
        transportEnv.EMBEDDING_MODEL_VERSION_OR_REVISION = 'fixture-revision';

        const finalConfigControl = await publishControl(reviewer, assignmentId, 'Synthetic final config control');
        refs = [finalConfigControl.ref];
        afterFinalStaffDecision = driftRevision;
        await expect.soft(generate(finalConfigControl)).rejects.toMatchObject({ code: 'STALE' });
        expect.soft(staffDecisions).toBe(4);
        expect.soft(await projectionRows(finalConfigControl.versionId)).toEqual([]);
        afterFinalStaffDecision = undefined;
        transportEnv.EMBEDDING_MODEL_VERSION_OR_REVISION = 'fixture-revision';

        const concurrentDefinitionId = await seedIntervention('S24_CONCURRENT_RETIRE');
        const interventionControl = await publishControl(reviewer, assignmentId, 'Synthetic concurrent retirement control', {
          definitionId: concurrentDefinitionId, definitionVersion: 1, contentHash: definitionContentHash,
        });
        refs = [interventionControl.ref];
        const retirementActor = await fixture.login('intervention-retirer');
        await admin.query(
          `INSERT INTO staff_assignments (account_id,person_id,capability,scope_type,granted_by_account_id)
           VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1)`,
          [retirementActor.accountId, retirementActor.personId],
        );
        onProjectionRead = async () => {
          const retired = await retireInterventionDefinition(concurrentPool, {
            actor: { accountId: retirementActor.accountId, personId: retirementActor.personId },
            definition: { id: concurrentDefinitionId, version: 1, contentHash: definitionContentHash, expectedRevision: 1 },
            approvalScope: 'DIGITAL_USE', idempotencyKey: 's24-concurrent-retire',
          }, TEST_ONLY_QUALIFICATION_PROVIDER);
          expect(retired.state).toBe('RETIRED');
        };
        await expect.soft(generate(interventionControl)).rejects.toMatchObject({
          code: 'STALE', message: 'DENSE_PROJECTION_INTERVENTION_CHANGED',
        });
        expect.soft(onProjectionRead).toBeUndefined();
        expect.soft(await projectionRows(interventionControl.versionId)).toEqual([]);
        refs = [first.ref, second.ref];
      } finally {
        await Promise.all([generationPool.end(), concurrentPool.end()]);
      }

      const uppercaseRef = { ...first.ref, knowledgeId: first.ref.knowledgeId.toUpperCase() };
      expect(uppercaseRef.knowledgeId).not.toBe(first.ref.knowledgeId);
      refs = [uppercaseRef, second.ref];
      sceneBinding.mockClear();
      await expect(run()).resolves.toEqual(expectedCohort);
      expect(sceneBinding.mock.calls).toEqual([[scenePackageVersion], [scenePackageVersion]]);
      refs = [uppercaseRef, first.ref, second.ref];
      await expect(run()).resolves.toEqual(expectedCohort);
      callback.mockClear();
      approval.mockClear();
      refs = [uppercaseRef, { ...first.ref, sourceSetHash: 'd'.repeat(64) }, second.ref];
      await expect(run()).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
      expect(callback).not.toHaveBeenCalled();
      expect(approval).not.toHaveBeenCalled();
      refs = [first.ref, second.ref];
      for (const override of [{ actor: outsider }, { familyId: crypto.randomUUID() }, { caseId: crypto.randomUUID() },
        { targetPersonId: outsider.personId }, { targetPersonId: otherMemberId }]) {
        await expect(run(override)).rejects.toMatchObject({ statusCode: 404, code: 'RESOURCE_NOT_FOUND' });
      }
      await fixture.setCaseStatus(caseId, 'SAFETY_HOLD');
      await expect(run()).rejects.toMatchObject({ code: 'SAFETY_HOLD_BLOCKED' });
      await fixture.setCaseStatus(caseId, 'OPEN');
      const eligibleFacts = facts;
      facts = { ...facts, locale: null };
      await expect(run()).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
      expect(approval).not.toHaveBeenCalled();
      expect(callback).not.toHaveBeenCalled();

      for (const ineligible of [
        { riskLevel: 'HIGH' }, { ageBand: 'MINOR_14_17' }, { stage: 'REVIEW' }, { locale: 'en-US' },
        { applicabilityFacts: [] }, { exclusionFacts: ['technical-exclusion'] },
      ] satisfies Partial<VerifiedKnowledgeEligibilityFacts>[]) {
        facts = { ...eligibleFacts, ...ineligible };
        await expect(run()).resolves.toEqual([]);
      }
      expect(approval).not.toHaveBeenCalled();
      facts = eligibleFacts;
      refs = [first.ref, { ...second.ref, sourceSetHash: 'd'.repeat(64) }];
      await expect(run()).resolves.toEqual([first.versionId]);
      refs = [first.ref, second.ref];
      afterApproval = () => { refs = [first.ref]; };
      callback.mockClear();
      await expect(run()).rejects.toMatchObject({ statusCode: 404, code: 'RESOURCE_NOT_FOUND' });
      expect(callback).not.toHaveBeenCalled();

      refs = [first.ref, second.ref];
      afterApproval = undefined;
      await admin.query(
        "UPDATE intervention_definitions SET definition_state='RETIRED', revision=revision+1, retired_at=clock_timestamp() WHERE id=$1",
        [definitionId],
      );
      await expect(run()).resolves.toEqual([second.versionId]);
      approval.mockClear();
      callback.mockClear();
      await publishCompliance(2, 'UNKNOWN');
      await expect(run()).rejects.toMatchObject({ statusCode: 403, code: 'COMPLIANCE_BLOCKED' });
      await publishCompliance(3, 'NOT_APPLICABLE');
      // V1 guardian administration consent never authorizes ordinary Knowledge consumption.
      await expect(run({ targetPersonId: under14PersonId }))
        .rejects.toMatchObject({ statusCode: 403, code: 'COMPLIANCE_BLOCKED' });
      const revoke = await revokeConsent(app, owner.token, 's24-admission', consentId);
      expect(revoke.statusCode).toBe(200);
      await expect(run({ targetPersonId: under14PersonId }))
        .rejects.toMatchObject({ statusCode: 403, code: 'COMPLIANCE_BLOCKED' });
      expect(approval).not.toHaveBeenCalled();
      expect(callback).not.toHaveBeenCalled();
    } finally {
      try {
        const closures = await Promise.allSettled([migrator?.end(), fixture?.close(), admin?.end(), app?.close()]);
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

    const receiptPath = process.env['S24_C_OBSERVATION_RECEIPT'];
    if (receiptPath) {
      // Opt-in artifact for local synthetic verification, after fixture cleanup.
      expect(candidateCReceipt).toBeDefined();
      writeFileSync(receiptPath, JSON.stringify(candidateCReceipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    }
  }, 90_000);
});
