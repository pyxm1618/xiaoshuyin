import pg from 'pg';
import { expect, it } from 'vitest';

it('096 keeps every attachment column and table operation private from the ordinary role', async () => {
  const client = new pg.Client({ connectionString: process.env['DATABASE_URL'] });
  await client.connect();
  try {
    const { rows } = await client.query(`SELECT current_user AS role, relrowsecurity AS rls,
      relforcerowsecurity AS forced, r.rolbypassrls AS bypass, relowner = r.oid AS owner,
      has_any_column_privilege(current_user, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES') AS columns,
      has_table_privilege(current_user, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS direct
      FROM pg_class c CROSS JOIN pg_roles r
      WHERE c.oid = to_regclass('public.data_request_own_return_exports') AND r.rolname = current_user`);
    expect(rows).toEqual([{ role: 'xiaoshuyin_app', rls: true, forced: true, bypass: false, owner: false,
      columns: false, direct: false }]);
  } finally {
    await client.end();
  }
});
