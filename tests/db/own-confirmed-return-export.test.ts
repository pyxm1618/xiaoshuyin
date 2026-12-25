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

it('116 keeps durable origin subjects private and grants only the scoped reader to the ordinary role', async () => {
  const client = new pg.Client({connectionString:process.env.DATABASE_URL});
  await client.connect();
  try {
    const {rows:[access]} = await client.query(`SELECT current_user AS role,
      has_table_privilege(current_user,'public.own_return_receipt_subjects','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES') AS table_access,
      has_any_column_privilege(current_user,'public.own_return_receipt_subjects','SELECT,INSERT,UPDATE,REFERENCES') AS column_access,
      has_function_privilege(current_user,'app.read_own_return_receipts(uuid,uuid,timestamptz,uuid,integer)','EXECUTE') AS reader,
      has_function_privilege(current_user,'app.bind_own_return_receipt_subject()','EXECUTE') AS binder`);
    expect(access).toEqual({role:'xiaoshuyin_app',table_access:false,column_access:false,reader:true,binder:false});
    expect((await client.query('SELECT * FROM app.read_own_return_receipts(NULL,NULL,NULL,NULL,51)')).rows).toEqual([]);
  } finally { await client.end(); }
});
