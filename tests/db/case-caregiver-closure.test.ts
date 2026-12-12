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
    (SELECT relforcerowsecurity FROM pg_class WHERE oid = 'app.case_caregiver_closures'::regclass) AS force_rls,
    current_user AS role,
    has_table_privilege(current_user, 'public.case_events', 'SELECT') AS can_read_events,
    (SELECT relrowsecurity AND relforcerowsecurity AND pg_get_userbyid(relowner) <> current_user
       FROM pg_class WHERE oid = 'public.case_events'::regclass) AS events_rls`);
  expect(result.rows).toEqual([{
    can_read: false, can_write: false, force_rls: true, role: 'xiaoshuyin_app', can_read_events: true, events_rls: true,
  }]);
});

it('classifies the two deadlines using one PostgreSQL sample at each closure boundary', async () => {
  const boundaries = [
    ['verify_caregiver_closure_envelope(text,text,bytea)', 'session_expires_at', 'expires_at'],
    ['commit_caregiver_case_closure(text,text,bytea)', 'session_expires_at', 'trusted_write_expires_at'],
    ['guard_caregiver_closure_case_edge()', 'closure_session_expires_at', 'closure_write_expires_at'],
    ['assert_caregiver_closure_settled()', 'fact.session_expires_at', 'fact.trusted_write_expires_at'],
  ];
  for (const [signature, session, proof] of boundaries) {
    const { rows: [functionRow] } = await runtime.query<{ definition: string; owner: string; public_execute: boolean }>(
      `SELECT pg_get_functiondef(p.oid) AS definition, pg_get_userbyid(p.proowner) AS owner,
         EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                 WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_execute
       FROM pg_proc p WHERE p.oid = to_regprocedure($1)`, [`app.${signature}`],
    );
    expect(functionRow).toMatchObject({ owner: 'xiaoshuyin_migrator', public_execute: false });
    const checkpoint = functionRow!.definition.split('checked_at := clock_timestamp();').at(-1)!;
    expect(functionRow!.definition, signature).toContain('checked_at := clock_timestamp();');
    const sessionCheck = checkpoint.indexOf(`IF ${session} <= checked_at THEN`);
    const proofCheck = checkpoint.indexOf(`IF ${proof} <= checked_at THEN`);
    expect(sessionCheck, signature).toBeGreaterThanOrEqual(0);
    expect(proofCheck, signature).toBeGreaterThan(sessionCheck);
    expect(checkpoint.slice(sessionCheck, proofCheck), signature).toContain("'C3601'");
    expect(checkpoint.slice(proofCheck).split('END IF;')[0], signature).toContain("'42501'");
  }
});
