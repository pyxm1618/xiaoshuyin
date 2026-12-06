import { afterAll, describe, expect, it } from 'vitest';
import pg from 'pg';

const admin = new pg.Pool({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
const runtime = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
afterAll(async () => { await Promise.all([admin.end(), runtime.end()]); });

// T007/OR1→OR2; FR-004/005/006/007; RO06/09/13/14.
// These are positive installation assertions, not tests that bless absent storage.
describe('T007 Review Open/Read physical PostgreSQL perimeter', () => {
  it('installs the admitted Review and consume-once proof with forced RLS', async () => {
    const { rows } = await admin.query(`SELECT n.nspname AS schema,c.relname,
      c.relrowsecurity,c.relforcerowsecurity,c.relowner::regrole::text AS owner
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE (n.nspname,c.relname) IN (('public','reviews'),('app','caregiver_case_review_proofs'))
      ORDER BY n.nspname,c.relname`);
    expect(rows).toEqual([
      { schema: 'app', relname: 'caregiver_case_review_proofs', relrowsecurity: true, relforcerowsecurity: true, owner: 'xiaoshuyin_migrator' },
      { schema: 'public', relname: 'reviews', relrowsecurity: true, relforcerowsecurity: true, owner: 'xiaoshuyin_migrator' },
    ]);
  });

  it('exposes signed Open/Read only, never the private Case transition or proof', async () => {
    const { rows } = await admin.query(`SELECT p.proname,
      pg_get_function_identity_arguments(p.oid) AS args,p.prosecdef,p.proconfig,
      has_function_privilege('xiaoshuyin_app',p.oid,'EXECUTE') AS runtime_execute,
      EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public_execute
      FROM pg_proc p WHERE p.pronamespace='app'::regnamespace
      AND p.proname IN ('commit_caregiver_case_review','read_caregiver_case_reviews')
      ORDER BY p.proname`);
    expect(rows).toEqual(['commit_caregiver_case_review','read_caregiver_case_reviews'].map(proname => ({
      proname, args: 'p_key_id text, p_payload text, p_mac bytea', prosecdef: true,
      proconfig: ['search_path=pg_catalog, pg_temp'], runtime_execute: true, public_execute: false,
    })));
    for (const table of ['public.reviews','app.caregiver_case_review_proofs']) {
      for (const sql of [`SELECT * FROM ${table}`, `INSERT INTO ${table} DEFAULT VALUES`,
        `DELETE FROM ${table}`, `TRUNCATE ${table}`]) {
        await expect(runtime.query(sql)).rejects.toMatchObject({ code: '42501' });
      }
    }
  });

  it('keeps three controlled storage scopes and Case-only unresolved uniqueness', async () => {
    const { rows: checks } = await admin.query(`SELECT pg_get_constraintdef(oid) AS declaration
      FROM pg_constraint WHERE conrelid=to_regclass('public.reviews') AND contype='c'`);
    const declarations = checks.map(c => c.declaration).join('\n');
    for (const scope of ['FAMILY_ALLIANCE_TARGET_LIST','PHONE_USE_CONTRACT','CASE_OVERALL']) {
      expect(declarations).toContain(scope);
    }
    const { rows: indexes } = await admin.query(`SELECT pg_get_indexdef(indexrelid) AS declaration
      FROM pg_index WHERE indrelid=to_regclass('public.reviews') AND indisunique
      AND indpred IS NOT NULL`);
    expect(indexes).toHaveLength(1);
    expect(indexes[0].declaration).toContain("review_scope = 'CASE_OVERALL'");
    expect(indexes[0].declaration).toContain('completed_at IS NULL');
  });

  it('RO06 keeps runtime non-owner/non-bypass and every private helper non-executable',async()=>{
    const {rows:[role]}=await admin.query("SELECT rolsuper,rolbypassrls,rolcreaterole FROM pg_roles WHERE rolname='xiaoshuyin_app'");
    expect(role).toEqual({rolsuper:false,rolbypassrls:false,rolcreaterole:false});
    const {rows:helpers}=await admin.query(`SELECT proname,has_function_privilege('xiaoshuyin_app',oid,'EXECUTE') AS allowed
      FROM pg_proc WHERE pronamespace='app'::regnamespace AND proname IN ('bind_review_subject','guard_review_history',
      'verify_caregiver_case_review_envelope','guard_case_review_edge','transition_case_for_review','caregiver_review_source_index') ORDER BY proname`);
    expect(helpers).toHaveLength(6);expect(helpers.every(row=>row.allowed===false)).toBe(true);
    await expect(runtime.query('SET ROLE xiaoshuyin_migrator')).rejects.toMatchObject({code:'42501'});
    for(const table of ['public.reviews','app.caregiver_case_review_proofs']) {
      for(const privilege of ['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','TRIGGER']) {
        const {rows:[acl]}=await admin.query('SELECT has_table_privilege($1,$2,$3) AS allowed',['xiaoshuyin_app',table,privilege]);
        expect(acl.allowed).toBe(false);
      }
    }
  });

  it('RO06 rejects bare contexts and forged PASS/other-scope JSON at both signed gateways',async()=>{
    const client=await runtime.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.review_pass','true',true),set_config('app.review_scope','CASE_OVERALL',true)");
      for(const func of ['commit_caregiver_case_review','read_caregiver_case_reviews']) {
        for(const payload of ['{}','{"PASS":true}','{"operation":"COMPLETE"}','{"review_scope":"PHONE_USE_CONTRACT"}']) {
          await client.query('SAVEPOINT rejected');
          await expect(client.query(`SELECT app.${func}($1,$2,$3)`,['forged',payload,Buffer.alloc(32)])).rejects.toMatchObject({code:'42501'});
          await client.query('ROLLBACK TO SAVEPOINT rejected');
        }
      }
    } finally { await client.query('ROLLBACK');client.release(); }
  });
});
