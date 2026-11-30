import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { canonicalJson, hashPayload } from '../../packages/domain/src/idempotency.js';

describe('Caregiver trusted commit database boundary', () => {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });

  beforeAll(async () => { await client.connect(); });
  afterAll(async () => { await client.end(); });

  it('allows only the authenticated verifier and no direct draft or key-ring access', async () => {
    const { rows: [acl] } = await client.query(`
      SELECT session_user AS role,
             has_function_privilege('app.write_caregiver_draft(jsonb)', 'EXECUTE') AS bare_writer,
             has_function_privilege(to_regprocedure('app.commit_caregiver_draft(text,text,bytea)'), 'EXECUTE') AS verifier,
             pg_has_role(session_user, 'xiaoshuyin_migrator', 'MEMBER') AS migrator,
             (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = session_user) AS rls_bypass,
             (SELECT bool_and(relrowsecurity AND relforcerowsecurity AND relowner <> session_user::regrole)
                FROM pg_class WHERE oid IN ('public.plan_versions'::regclass,
                  'public.intervention_instances'::regclass, 'public.plan_version_interventions'::regclass))
                AS protected_relations,
             has_table_privilege('public.intervention_instances', 'INSERT,UPDATE,DELETE') AS selection_dml,
             has_table_privilege('public.plan_versions', 'INSERT,UPDATE,DELETE') AS plan_dml,
             has_table_privilege('public.plan_version_interventions', 'INSERT,UPDATE,DELETE') AS association_dml,
             has_table_privilege(to_regclass('app.caregiver_draft_commit_keys'),
               'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS key_access
    `);
    expect(acl).toEqual({
      role: 'xiaoshuyin_app', bare_writer: false, verifier: true, migrator: false,
      rls_bypass: false, protected_relations: true,
      selection_dml: false, plan_dml: false, association_dml: false, key_access: false,
    });
    const { rows } = await client.query(`
      SELECT proname, pg_get_function_identity_arguments(oid) AS args
      FROM pg_proc
      WHERE pronamespace = 'app'::regnamespace
        AND proname IN ('write_caregiver_draft', 'commit_caregiver_draft')
        AND has_function_privilege(oid, 'EXECUTE')
    `);
    expect(rows).toEqual([{ proname: 'commit_caregiver_draft', args: 'p_key_id text, p_payload text, p_mac bytea' }]);
  });

  it('hashes the original canonical eligibility bytes, including non-ASCII content', async () => {
    const eligibility = {
      allowed: true,
      approvalProvenance: { sourceRefs: ['资格:来源'], effectiveTo: null, effectiveFrom: '2026-11-28T00:00:00Z' },
      blockers: [],
    };
    const payload = canonicalJson({ intent: { eligibilityResult: eligibility } });
    const { rows: [row] } = await client.query(`
      SELECT encode(sha256(convert_to((($1::json)->'intent'->'eligibilityResult')::text, 'UTF8')), 'hex') AS digest
    `, [payload]);
    expect(row.digest).toBe(hashPayload(eligibility));
  });

  it('rejects missing proof without returning any credential details', async () => {
    await expect(client.query('SELECT app.commit_caregiver_draft($1,$2,$3)', [null, null, null]))
      .rejects.toMatchObject({ code: '42501', message: 'CAREGIVER_DRAFT_TRUSTED_COMMIT_REQUIRED' });
  });
});
