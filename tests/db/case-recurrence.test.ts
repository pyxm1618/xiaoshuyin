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

it('keeps closure and links private, with an exact protected recurrence entry', async () => {
  const { rows } = await runtime.query(`SELECT
    has_table_privilege(current_user, 'app.case_caregiver_closures', 'SELECT') AS can_read_closure,
    has_table_privilege(current_user, 'app.case_recurrence_links', 'SELECT,INSERT,UPDATE,DELETE') AS has_raw_link_access,
    (SELECT relforcerowsecurity FROM pg_class WHERE oid = 'app.case_recurrence_links'::regclass) AS force_rls`);
  expect(rows).toEqual([{ can_read_closure: false, has_raw_link_access: false, force_rls: true }]);
  await expect(runtime.query("SELECT app.authorize_case_recurrence('key', '{}', decode(repeat('00',32),'hex'))"))
    .rejects.toMatchObject({ code: '42501' });
});
