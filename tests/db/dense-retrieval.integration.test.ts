import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client, Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { withProfessionalKnowledgeAdminTransaction, withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import { createAdminPool } from '../setup/db.js';

const runtimeUrl = process.env['DATABASE_URL'];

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
