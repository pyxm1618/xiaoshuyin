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

it('exposes exactly one narrow 117 reader and no direct relation access to ordinary runtime',async()=>{
  const {rows}=await runtime.query(`SELECT p.oid::regprocedure::text AS signature,p.prorettype::regtype::text AS result,
    p.proowner::regrole::text AS owner,p.prosecdef,p.proconfig,
    has_function_privilege(current_user,p.oid,'EXECUTE') AS runtime_execute,
    EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0) AS public_grant
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='app' AND p.proname='read_own_case_recurrence_source'`);
  expect(rows).toEqual([{signature:'app.read_own_case_recurrence_source(text,text,bytea)',result:'uuid',
    owner:'xiaoshuyin_migrator',prosecdef:true,proconfig:['search_path=pg_catalog, pg_temp'],runtime_execute:true,public_grant:false}]);
  const {rows:[role]}=await runtime.query(`SELECT current_user AS name, rolsuper, rolbypassrls,
    has_any_column_privilege(current_user,'app.case_recurrence_links','SELECT') AS link_columns
    FROM pg_roles WHERE rolname=current_user`);
  expect(role).toEqual({name:'xiaoshuyin_app',rolsuper:false,rolbypassrls:false,link_columns:false});
  await expect(runtime.query('SELECT result_case_id FROM app.case_recurrence_links LIMIT 0')).rejects.toMatchObject({code:'42501'});
  await expect(runtime.query('SELECT app.read_own_case_recurrence_source(NULL,NULL,NULL)')).rejects.toMatchObject({code:'42501'});
});
