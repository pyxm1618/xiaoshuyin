import { afterAll, expect, it } from 'vitest';
import pg from 'pg';
import { createAdminPool } from '../setup/db.js';

const admin = createAdminPool();
const app = new pg.Pool({ connectionString: process.env.DATABASE_URL });
afterAll(async () => { await Promise.all([admin.end(), app.end()]); });

it('does not give ordinary sessions access to private maintenance entries', async () => {
  const { rows } = await admin.query(`SELECT
    has_table_privilege('xiaoshuyin_app', 'app.case_maintenance_entries', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') AS direct,
    has_function_privilege('xiaoshuyin_app', 'app.guard_maintenance_record()', 'EXECUTE') AS guard`);
  expect(rows).toEqual([{ direct: false, guard: false }]);
  await expect(app.query('SELECT id FROM app.case_maintenance_entries')).rejects.toMatchObject({ code: '42501' });
  await expect(app.query('INSERT INTO app.case_maintenance_entries DEFAULT VALUES')).rejects.toMatchObject({ code: '42501' });
});

it('rejects incomplete content, retroactive checkpoints and unbound reviews even for the storage owner', async () => {
  const insert = `INSERT INTO app.case_maintenance_entries (
    family_id,case_id,account_id,person_id,review_id,review_version,plan_version_id,
    goal_id,goal_version,formulation_id,formulation_version,old_case_version,case_version,
    rule_id,rule_version,evidence_digest,stable_conditions,retained_practices,checkpoints,
    relapse_signals,reentry_conditions)
    VALUES (uuidv7(),uuidv7(),uuidv7(),uuidv7(),uuidv7(),2,uuidv7(),uuidv7(),1,uuidv7(),1,8,9,
      'synthetic','v1',repeat('a',64),$1,ARRAY['synthetic'],ARRAY[clock_timestamp()+$2::interval],
      ARRAY['synthetic'],ARRAY['synthetic'])`;
  await expect(admin.query(insert, [[], '1 day'])).rejects.toThrow('MISSING_MAINTENANCE_CONTENT');
  await expect(admin.query(insert, [['synthetic'], '-1 day'])).rejects.toThrow('INVALID_MAINTENANCE_CHECKPOINT');
  await expect(admin.query(insert, [['synthetic'], '1 day'])).rejects.toThrow('UNBOUND_MAINTENANCE_REVIEW');
});
