import pg from 'pg';
import { afterAll, expect, it } from 'vitest';
import { createAdminPool } from '../setup/db.js';

const admin = createAdminPool();
const application = new pg.Pool({ connectionString: process.env.DATABASE_URL });
afterAll(async () => { await Promise.all([admin.end(), application.end()]); });

// TA-01. The admission receipt is not an authority endpoint. No positive
// decision or synthetic grant is installed by this suite.
it('keeps source-bound admission evidence private and denies application issuance', async () => {
  const { rows } = await admin.query(`
    SELECT relrowsecurity, relforcerowsecurity,
      has_any_column_privilege('xiaoshuyin_app', oid, 'SELECT,INSERT,UPDATE,REFERENCES') AS columns,
      has_table_privilege('xiaoshuyin_app', oid, 'DELETE,TRUNCATE,TRIGGER') AS commands,
      has_function_privilege('xiaoshuyin_app', 'app.guard_a2001_task_binding()', 'EXECUTE') AS guard
    FROM pg_class WHERE oid = 'app.a2001_task_bindings'::regclass`);
  expect(rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true,
    columns: false, commands: false, guard: false }]);
  await expect(application.query('SELECT run_id FROM app.a2001_task_bindings'))
    .rejects.toMatchObject({ code: '42501' });
  await expect(application.query('INSERT INTO app.a2001_task_bindings DEFAULT VALUES'))
    .rejects.toMatchObject({ code: '42501' });
});

it('keeps physical stop propagation independent of Run expiry and queue consumption', async () => {
  const { rows } = await admin.query(`
    SELECT c.confupdtype, c.confdeltype, c.convalidated,
      ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(num, pos)
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.num ORDER BY k.pos) AS source
    FROM pg_constraint c
    WHERE c.conrelid = 'app.a2001_task_bindings'::regclass AND c.contype = 'f'
      AND c.confrelid = 'public.dialogue_messages'::regclass`);
  expect(rows).toEqual([{ confupdtype: 'c', confdeltype: 'r', convalidated: true,
    source: ['message_id', 'family_id', 'case_id', 'rights_stopped'] }]);
});
