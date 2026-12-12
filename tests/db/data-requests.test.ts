import pg from 'pg';
import { expect, it } from 'vitest';

it('restricts ordinary database role to RLS-constrained intake reads and inserts', async () => {
  const client = new pg.Client({ connectionString: process.env['DATABASE_URL'] });
  await client.connect();
  try {
    const { rows } = await client.query(`SELECT current_user AS role, relrowsecurity AS rls,
      relforcerowsecurity AS forced, r.rolbypassrls AS bypass, relowner = r.oid AS owner,
      has_column_privilege(current_user, c.oid, 'id', 'SELECT') AS readable,
      has_column_privilege(current_user, c.oid, 'message_id', 'INSERT') AS insertable,
      has_table_privilege(current_user, c.oid, 'UPDATE,DELETE,TRUNCATE') AS mutable
      FROM pg_class c CROSS JOIN pg_roles r
      WHERE c.oid = to_regclass('public.data_requests') AND r.rolname = current_user`);
    expect(rows).toEqual([{ role: 'xiaoshuyin_app', rls: true, forced: true, bypass: false, owner: false,
      readable: true, insertable: true, mutable: false }]);
    expect((await client.query('SELECT id FROM public.data_requests')).rows).toEqual([]);
  } finally {
    await client.end();
  }
});
