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
