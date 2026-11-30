import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { describe, expect, it } from 'vitest';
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
