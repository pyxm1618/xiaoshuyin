import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAdminPool } from './setup/db.js';

describe('Slice 17 Professional Knowledge persistence', () => {
  const admin = createAdminPool();

  afterAll(async () => {
    await admin.end();
  });

  it('creates only the minimal normalized Professional Knowledge tables', async () => {
    const { rows } = await admin.query<{ table_name: string }>(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name LIKE 'professional_knowledge%'
        ORDER BY table_name`
    );
    expect(rows.map((row) => row.table_name)).toEqual([
      'professional_knowledge_approval_evidence',
      'professional_knowledge_items',
      'professional_knowledge_review_evidence',
      'professional_knowledge_sources',
      'professional_knowledge_versions',
    ]);

    const forbidden = await admin.query<{ table_name: string }>(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name IN (
            'knowledge_embeddings','knowledge_chunks','knowledge_package_inclusions',
            'scene_packages','reviewers','qualifications','professional_approvals',
            'knowledge_audit_ledger','knowledge_idempotency'
          )`
    );
    const { rowCount: projectionApplied } = await admin.query(
      "SELECT 1 FROM public.schema_migrations WHERE filename = '042_knowledge_embeddings.sql'"
    );
    expect(forbidden.rows).toEqual(projectionApplied ? [{ table_name: 'knowledge_embeddings' }] : []);
  });

  it('separates lifecycle, review and validity constraints mechanically', async () => {
    const { rows } = await admin.query<{ conname: string; definition: string }>(
      `SELECT conname, pg_get_constraintdef(oid) AS definition
         FROM pg_constraint
        WHERE conrelid = 'professional_knowledge_versions'::regclass
        ORDER BY conname`
    );
    const byName = new Map(rows.map((row) => [row.conname, row.definition]));
    expect(byName.get('professional_knowledge_versions_lifecycle_check')).not.toContain(
      'NEEDS_REVIEW'
    );
    expect(byName.get('professional_knowledge_versions_review_state_check')).toContain(
      'NEEDS_REVIEW'
    );
    expect(byName.get('professional_knowledge_versions_validity_state_check')).toContain(
      'INVALID'
    );
  });

  it('enables and forces RLS and keeps runtime grants least privilege', async () => {
    const tables = [
      'professional_knowledge_items',
      'professional_knowledge_versions',
      'professional_knowledge_sources',
      'professional_knowledge_review_evidence',
      'professional_knowledge_approval_evidence',
    ];
    for (const table of tables) {
      const { rows } = await admin.query<{
        relrowsecurity: boolean;
        relforcerowsecurity: boolean;
      }>(
        `SELECT relrowsecurity, relforcerowsecurity
           FROM pg_class
          WHERE oid = $1::regclass`,
        [table]
      );
      expect(rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
      const deleteGrant = await admin.query<{ allowed: boolean }>(
        `SELECT has_table_privilege('xiaoshuyin_app', $1, 'DELETE') AS allowed`,
        [table]
      );
      expect(deleteGrant.rows[0]!.allowed).toBe(false);
    }

    const versionUpdate = await admin.query<{ allowed: boolean }>(
      `SELECT has_table_privilege(
          'xiaoshuyin_app','professional_knowledge_versions','UPDATE'
        ) AS allowed`
    );
    expect(versionUpdate.rows[0]!.allowed).toBe(false);

    for (const column of [
      'content',
      'content_hash',
      'source_set_hash',
      'scope_metadata',
      'locale',
      'lifecycle_status',
      'review_state',
      'validity_state',
      'revision',
    ]) {
      const allowed = await admin.query<{ allowed: boolean }>(
        `SELECT has_column_privilege(
            'xiaoshuyin_app','professional_knowledge_versions',$1,'UPDATE'
          ) AS allowed`,
        [column]
      );
      expect(allowed.rows[0]!.allowed).toBe(true);
    }

    for (const column of ['released_at', 'effective_from', 'effective_to']) {
      const allowed = await admin.query<{ allowed: boolean }>(
        `SELECT has_column_privilege(
            'xiaoshuyin_app','professional_knowledge_versions',$1,'UPDATE'
          ) AS allowed`,
        [column]
      );
      expect(allowed.rows[0]!.allowed).toBe(false);
    }

    for (const evidenceTable of [
      'professional_knowledge_review_evidence',
      'professional_knowledge_approval_evidence',
    ]) {
      const insert = await admin.query<{ allowed: boolean }>(
        `SELECT has_table_privilege('xiaoshuyin_app', $1, 'INSERT') AS allowed`,
        [evidenceTable]
      );
      expect(insert.rows[0]!.allowed).toBe(false);
    }

    for (const appendOnly of [
      'professional_knowledge_sources',
      'professional_knowledge_review_evidence',
      'professional_knowledge_approval_evidence',
    ]) {
      const update = await admin.query<{ allowed: boolean }>(
        `SELECT has_table_privilege('xiaoshuyin_app', $1, 'UPDATE') AS allowed`,
        [appendOnly]
      );
      expect(update.rows[0]!.allowed).toBe(false);
    }
  });

  it('reuses shared idempotency and business audit vocabularies', async () => {
    const idem = await admin.query<{ definition: string }>(
      `SELECT pg_get_constraintdef(oid) AS definition
         FROM pg_constraint
        WHERE conname = 'idempotency_keys_command_type_check'`
    );
    expect(idem.rows[0]!.definition).toContain(
      'PROFESSIONAL_KNOWLEDGE_CANDIDATE_CREATE'
    );
    expect(idem.rows[0]!.definition).toContain('PROFESSIONAL_KNOWLEDGE_RELEASE');

    const resource = await admin.query<{ definition: string }>(
      `SELECT pg_get_constraintdef(oid) AS definition
         FROM pg_constraint
        WHERE conname = 'business_audit_events_resource_type_check'`
    );
    expect(resource.rows[0]!.definition).toContain('PROFESSIONAL_KNOWLEDGE');

    const duplicate = await admin.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name IN ('knowledge_audit_ledger','knowledge_idempotency')`
    );
    expect(duplicate.rows).toEqual([]);
  });

  it('does not expose candidate-only Knowledge identity through Family RLS', async () => {
    const policy = await admin.query<{ qual: string; with_check: string | null }>(
      `SELECT qual, with_check
         FROM pg_policies
        WHERE schemaname='public'
          AND tablename='professional_knowledge_items'
          AND policyname='professional_knowledge_items_family_read'`
    );
    expect(policy.rows).toHaveLength(1);
    expect(policy.rows[0]!.qual).toContain("lifecycle_status = 'PUBLISHED'");
    expect(policy.rows[0]!.qual).toContain("review_state = 'CURRENT'");
    expect(policy.rows[0]!.qual).toContain("validity_state = 'VALID'");
    expect(policy.rows[0]!.qual).toContain('knowledge_id');
  });

  it('exposes only the current Staff Account to the existing reviewer verifier purpose', async () => {
    const policy = await admin.query<{ qual: string }>(
      `SELECT qual
         FROM pg_policies
        WHERE schemaname='public'
          AND tablename='accounts'
          AND policyname='accounts_runtime_professional_knowledge_admin_read'`
    );
    expect(policy.rows).toHaveLength(1);
    expect(policy.rows[0]!.qual).toContain("PROFESSIONAL_KNOWLEDGE_ADMIN");
    expect(policy.rows[0]!.qual).toContain('app_account_id()');
  });

  it('keeps Professional Review Staff authority separate from qualification', async () => {
    const fn = await admin.query<{ definition: string }>(
      `SELECT pg_get_functiondef(
          'app.validate_professional_review_assignment(uuid,uuid,uuid)'::regprocedure
        ) AS definition`
    );
    expect(fn.rows[0]!.definition).toContain('PROFESSIONAL_REVIEW');
    expect(fn.rows[0]!.definition).not.toMatch(/qualification/i);
    expect(fn.rows[0]!.definition).not.toMatch(/approved\s*=\s*true/i);
  });
});
