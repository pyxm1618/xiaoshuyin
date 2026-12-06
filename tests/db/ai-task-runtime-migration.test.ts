import { afterAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { createAdminPool } from '../setup/db.js';

const admin = createAdminPool();
const runtime = new Pool({ connectionString: process.env.DATABASE_URL });

afterAll(async () => {
  await Promise.all([admin.end(), runtime.end()]);
});

describe('071 AI task lifecycle database boundary', () => {
  it('keeps FORCE RLS and deny-by-default privileges for runtime', async () => {
    const { rows } = await runtime.query(`
      SELECT current_user AS role, relrowsecurity, relforcerowsecurity, rolbypassrls, rolsuper,
        has_any_column_privilege(current_user, 'public.ai_runs', 'UPDATE') AS can_update,
        has_table_privilege(current_user, 'public.ai_runs', 'DELETE') AS can_delete,
        has_column_privilege(current_user, 'public.ai_runs', 'task_binding', 'SELECT') AS can_read_binding,
        has_column_privilege(current_user, 'public.ai_runs', 'task_binding', 'INSERT') AS can_insert_binding
      FROM pg_class JOIN pg_roles ON rolname = current_user
      WHERE pg_class.oid = 'public.ai_runs'::regclass
    `);
    expect(rows).toEqual([{
      role: 'xiaoshuyin_app', relrowsecurity: true, relforcerowsecurity: true,
      rolbypassrls: false, rolsuper: false, can_update: false, can_delete: false,
      can_read_binding: false, can_insert_binding: false,
    }]);
    await expect(runtime.query('UPDATE public.ai_runs SET status = status WHERE false'))
      .rejects.toMatchObject({ code: '42501' });
    await expect(runtime.query('DELETE FROM public.ai_runs WHERE false'))
      .rejects.toMatchObject({ code: '42501' });
  });

  it('retains the exact 070 source FK and has one 071 migration record', async () => {
    const { rows } = await admin.query(`
      SELECT
        (SELECT count(*)::int FROM schema_migrations WHERE filename = '071_ai_task_runtime_lifecycle.sql') AS applied,
        (SELECT pg_get_constraintdef(oid) FROM pg_constraint
          WHERE conrelid = 'public.ai_runs'::regclass AND conname = 'ai_runs_source_message_fk') AS source_fk
    `);
    expect(rows).toEqual([{
      applied: 1,
      source_fk: 'FOREIGN KEY (message_id, family_id, case_id) REFERENCES dialogue_messages(id, family_id, case_id)',
    }]);
  });
});
