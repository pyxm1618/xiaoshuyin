import { afterAll, describe, expect, it } from 'vitest';
import pg from 'pg';

const admin = new pg.Pool({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
const app = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
afterAll(async () => { await Promise.all([admin.end(), app.end()]); });

// T007/RC1, RC2, RC4 / TC-R06: a positive installation/ACL contract. It must
// fail on the pre-076 baseline, not silently bless a missing Complete writer.
describe('T007 Complete physical PostgreSQL boundary', () => {
  it('installs only the signed Complete gateway with no public or direct-DML authority', async () => {
    const { rows } = await admin.query(`SELECT proname,prosecdef,
      has_function_privilege('xiaoshuyin_app',p.oid,'EXECUTE') AS app_execute,
      EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public_execute
      FROM pg_proc p WHERE pronamespace='app'::regnamespace AND proname='complete_caregiver_case_review'`);
    expect(rows).toEqual([{ proname: 'complete_caregiver_case_review', prosecdef: true, app_execute: true, public_execute: false }]);
    for (const table of ['public.reviews', 'app.caregiver_case_review_proofs']) {
      for (const sql of [`SELECT * FROM ${table}`, `INSERT INTO ${table} DEFAULT VALUES`, `DELETE FROM ${table}`, `TRUNCATE ${table}`]) {
        await expect(app.query(sql)).rejects.toMatchObject({ code: '42501' });
      }
    }
  });

  it('preserves forced RLS and keeps every completion helper finite, private and migrator-owned', async () => {
    const names = ['caregiver_review_reassessment_targets', 'caregiver_review_adjusted_predecessor',
      'verify_caregiver_review_completion_envelope', 'propagate_caregiver_review_reassessment',
      'require_caregiver_review_completion_settlement', 'guard_review_history'];
    const { rows } = await admin.query(`SELECT p.proname,p.prosecdef,p.proconfig,p.proowner::regrole::text AS owner,
      has_function_privilege('xiaoshuyin_app',p.oid,'EXECUTE') AS allowed,
      EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public_execute
      FROM pg_proc p WHERE p.pronamespace='app'::regnamespace AND p.proname=ANY($1::text[]) ORDER BY p.proname`, [names]);
    expect(rows).toEqual(names.sort().map(proname => ({ proname, prosecdef: true, proconfig: ['search_path=pg_catalog, pg_temp'],
      owner: 'xiaoshuyin_migrator', allowed: false, public_execute: false })));
    const { rows: tables } = await admin.query(`SELECT c.relname,c.relrowsecurity,c.relforcerowsecurity,
      c.relowner::regrole::text AS owner FROM pg_class c WHERE c.oid IN ('public.reviews'::regclass,'app.caregiver_case_review_proofs'::regclass) ORDER BY c.relname`);
    expect(tables).toEqual(['caregiver_case_review_proofs', 'reviews'].map(relname => ({ relname, relrowsecurity: true, relforcerowsecurity: true, owner: 'xiaoshuyin_migrator' })));
    const { rows: [role] } = await app.query('SELECT session_user,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=session_user');
    expect(role).toEqual({ session_user: 'xiaoshuyin_app', rolsuper: false, rolbypassrls: false });
  });

  it('rejects naked/forged JSON, proof GUCs, old OPEN signatures and elevated-role aliases', async () => {
    const client = await app.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.review_pass','true',true),set_config('app.dependency_review_propagation','on',true)");
      for (const func of ['complete_caregiver_case_review', 'read_pending_caregiver_case_review', 'lock_caregiver_case_review_completion']) {
        for (const payload of ['{}', '{"operation":"COMPLETE","PASS":true}', '{"protocol":"xiaoshuyin.phase4.caregiver-case-review.commit.v1"}', '{"targets":[],"nextAction":"REASSESS"}']) {
          await client.query('SAVEPOINT denied');
          const args: unknown[] = ['forged', payload, Buffer.alloc(32)];
          if (func === 'complete_caregiver_case_review') args.push('{}');
          await expect(client.query(`SELECT app.${func}(${args.map((_arg, index) => `$${index + 1}`).join(',')})`, args)).rejects.toMatchObject({ code: '42501' });
          await client.query('ROLLBACK TO SAVEPOINT denied');
        }
      }
      for (const sql of ['SELECT app.propagate_caregiver_review_reassessment(gen_random_uuid())',
        "SELECT app.lock_caregiver_review_read_key('forged',gen_random_uuid(),gen_random_uuid(),decode(repeat('00',32),'hex'))",
        'SELECT app.caregiver_review_reassessment_targets(gen_random_uuid(),gen_random_uuid(),gen_random_uuid())',
        'SET ROLE xiaoshuyin_migrator', 'UPDATE reviews SET completed_at=clock_timestamp()',
        'UPDATE app.caregiver_case_review_proofs SET consumed=true',
        "INSERT INTO app.dependency_review_propagation_authority VALUES(pg_backend_pid(),pg_current_xact_id())"]) {
        await client.query('SAVEPOINT denied'); await expect(client.query(sql)).rejects.toMatchObject({ code: '42501' });
        await client.query('ROLLBACK TO SAVEPOINT denied');
      }
    } finally { await client.query('ROLLBACK'); client.release(); }
  });
});
