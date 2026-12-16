import { afterAll, expect, it } from 'vitest';
import pg from 'pg';

const app = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
afterAll(async () => { await app.end(); });

it('098 confines private rows to the single transaction-bound access function', async () => {
  const { rows } = await app.query(`
    SELECT relrowsecurity, relforcerowsecurity,
      has_table_privilege(current_user,oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN') AS direct,
      has_function_privilege(current_user,'app.a4011_access_own_feedback(text,text,bytea,bytea,text)','EXECUTE') AS mediated,
      has_function_privilege(current_user,'app.a4011_feedback_settlement()','EXECUTE') AS settle
    FROM pg_class WHERE oid='app.a4011_own_execution_feedback'::regclass
  `);
  expect(rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true, direct: false, mediated: true, settle: false }]);
  await expect(app.query('SELECT * FROM app.a4011_own_execution_feedback')).rejects.toMatchObject({ code: '42501' });
});

it('098 rejects missing signed authority even with family management scope', async () => {
  const client = await app.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.purpose','FAMILY_MANAGEMENT',true)");
    await expect(client.query(
      "SELECT * FROM app.a4011_access_own_feedback('unprovisioned','{}',$1,NULL,NULL)", [Buffer.alloc(32)],
    )).rejects.toMatchObject({ code: '42501' });
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
});
