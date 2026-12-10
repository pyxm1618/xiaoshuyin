import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createGoalResponsibilityTestDatabase } from '../setup/goal-responsibility-database.js';

let closeDatabase: (() => Promise<void>) | undefined;
let runtime: pg.Client;

beforeAll(async () => {
  closeDatabase = await createGoalResponsibilityTestDatabase();
  runtime = new pg.Client({ connectionString: process.env['DATABASE_URL'] });
  await runtime.connect();
});

afterAll(async () => {
  await runtime?.end();
  await closeDatabase?.();
});

it('registers a protected closure fact with no raw runtime read or write privileges', async () => {
  const result = await runtime.query(`SELECT
    has_table_privilege(current_user, 'app.case_caregiver_closures', 'SELECT') AS can_read,
    has_table_privilege(current_user, 'app.case_caregiver_closures', 'INSERT,UPDATE,DELETE') AS can_write,
    (SELECT relforcerowsecurity FROM pg_class WHERE oid = 'app.case_caregiver_closures'::regclass) AS force_rls`);
  expect(result.rows).toEqual([{ can_read: false, can_write: false, force_rls: true }]);
});
