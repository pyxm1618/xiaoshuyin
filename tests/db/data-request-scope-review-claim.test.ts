import pg from 'pg';
import { expect, it } from 'vitest';

it('retains 089 receipt columns while denying the runtime role all private claim columns and table mutations', async () => {
  const client = new pg.Client({ connectionString: process.env['DATABASE_URL'] });
  await client.connect();
  try {
    const { rows } = await client.query(`SELECT attname AS name,
      has_column_privilege(current_user, attrelid, attnum, 'SELECT') AS readable,
      has_column_privilege(current_user, attrelid, attnum, 'UPDATE') AS mutable
      FROM pg_attribute WHERE attrelid = 'public.data_requests'::regclass AND attnum > 0
        AND NOT attisdropped AND starts_with(attname, 'scope_review_claim') ORDER BY attname`);
    expect(rows).toHaveLength(5);
    expect(rows.filter(row => row.readable).map(row => row.name)).toEqual(['scope_review_claimed_at']);
    expect(rows.some(row => row.mutable)).toBe(false);
  } finally {
    await client.end();
  }
});

it('allows only the staff list function path with no private claim grants', async () => {
  const client = new pg.Client({ connectionString: process.env['DATABASE_URL'] });
  await client.connect();
  try {
    const { rows } = await client.query(`SELECT current_user AS role, p.prosecdef,
      has_function_privilege(current_user, p.oid, 'EXECUTE') AS executable,
      EXISTS (SELECT 1 FROM aclexplode(p.proacl) WHERE grantee=0 AND privilege_type='EXECUTE') AS public_access
      FROM pg_proc p WHERE p.oid='app.list_staff_own_pending_scope(uuid,integer,timestamptz,uuid,uuid,timestamptz,uuid)'::regprocedure`);
    expect(rows).toEqual([{ role: 'xiaoshuyin_app', prosecdef: true, executable: true, public_access: false }]);
    await expect(client.query('SELECT * FROM app.list_staff_own_pending_scope(NULL,NULL,NULL,NULL,NULL,NULL,NULL)'))
      .rejects.toMatchObject({ code: 'P9204' });
  } finally {
    await client.end();
  }
});
