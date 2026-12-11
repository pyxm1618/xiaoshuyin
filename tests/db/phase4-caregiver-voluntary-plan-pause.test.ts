import { afterAll, expect, it } from 'vitest';
import pg from 'pg';
import { createAdminPool } from '../setup/db.js';

const admin = createAdminPool();
const app = new pg.Pool({ connectionString: process.env.DATABASE_URL });

afterAll(async () => { await Promise.all([admin.end(), app.end()]); });

it('adds pause and resume to the shared idempotency vocabulary under the original application identity', async () => {
  const { rows: [role] } = await app.query('SELECT session_user, rolsuper, rolbypassrls FROM pg_roles WHERE rolname=session_user');
  expect(role).toEqual({ session_user: 'xiaoshuyin_app', rolsuper: false, rolbypassrls: false });
  const { rows: [constraint] } = await admin.query(`
    SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
    WHERE conrelid='public.idempotency_keys'::regclass AND conname='idempotency_keys_command_type_check'
  `);
  expect(constraint.definition).toContain('CASE_COMPLETE_REVIEW');
  expect(constraint.definition).toContain('CASE_PAUSE_PLAN');
  expect(constraint.definition).toContain('CASE_RESUME_PLAN');
});

it('limits voluntary decision entry points and preserves owned forced-RLS history', async () => {
  const names = ['commit_caregiver_voluntary_decision', 'is_caregiver_voluntary_resume_current',
    'lock_caregiver_voluntary_decision', 'read_caregiver_voluntary_decisions',
    'require_caregiver_voluntary_settlement', 'verify_caregiver_voluntary_decision'];
  const { rows } = await admin.query(`
    SELECT p.proname, p.prosecdef, p.proowner::regrole::text AS owner, p.proconfig,
      has_function_privilege('xiaoshuyin_app',p.oid,'EXECUTE') AS app_execute,
      EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
        WHERE acl.grantee=0 AND acl.privilege_type='EXECUTE') AS public_execute
    FROM pg_proc p WHERE p.pronamespace='app'::regnamespace AND p.proname=ANY($1::text[]) ORDER BY p.proname
  `, [names]);
  expect(rows).toEqual(names.map(proname => ({ proname, prosecdef: true, owner: 'xiaoshuyin_migrator',
    proconfig: ['search_path=pg_catalog, pg_temp'], app_execute: !/^(require|verify)_/.test(proname), public_execute: false })));
  const { rows: tables } = await admin.query(`
    SELECT relname, relrowsecurity, relforcerowsecurity, relowner::regrole::text AS owner
    FROM pg_class WHERE oid IN ('public.reviews'::regclass,'app.caregiver_case_review_proofs'::regclass) ORDER BY relname
  `);
  expect(tables).toEqual(['caregiver_case_review_proofs', 'reviews'].map(relname => ({
    relname, relrowsecurity: true, relforcerowsecurity: true, owner: 'xiaoshuyin_migrator',
  })));
  await expect(app.query("UPDATE public.reviews SET next_action='PAUSE' WHERE false")).rejects.toMatchObject({ code: '42501' });
  await expect(app.query('INSERT INTO app.caregiver_case_review_proofs DEFAULT VALUES')).rejects.toMatchObject({ code: '42501' });
  await expect(app.query('SELECT app.commit_caregiver_voluntary_decision($1,$2,$3,$4)',
    ['forged', '{"operation":"CASE_PAUSE_PLAN"}', Buffer.alloc(32), '{}'])).rejects.toMatchObject({ code: '42501' });
  await expect(app.query('SELECT app.read_caregiver_voluntary_decisions($1,$2,$3)',
    ['forged', '{}', Buffer.alloc(32)])).rejects.toMatchObject({ code: '42501' });
});
