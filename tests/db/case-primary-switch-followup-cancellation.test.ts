import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

describe('Phase 4 primary switch follow-up database boundary', () => {
  const admin = new pg.Pool({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
  const runtime = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });

  beforeAll(async () => {
    await admin.query('SELECT 1');
    await runtime.query('SELECT 1');
  });

  afterAll(async () => {
    await Promise.all([admin.end(), runtime.end()]);
  });

  it('installs only the scoped demotion trigger and private fixed-path migration-owner functions', async () => {
    const { rows } = await admin.query(`SELECT p.proname, p.prosecdef, p.proconfig,
      pg_get_userbyid(p.proowner) AS owner,
      EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
             WHERE acl.grantee=0 AND acl.privilege_type='EXECUTE') AS public_execute,
      has_function_privilege('xiaoshuyin_app', p.oid, 'EXECUTE') AS app_execute
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='app' AND p.proname IN ('cancel_primary_switch_followups', 'consume_primary_switch_followups')
      ORDER BY p.proname`);
    const privatePosture = { proconfig: ['search_path=pg_catalog, pg_temp'],
      owner: 'xiaoshuyin_migrator', public_execute: false, app_execute: false };
    expect(rows).toEqual([
      { proname: 'cancel_primary_switch_followups', prosecdef: false, ...privatePosture },
      { proname: 'consume_primary_switch_followups', prosecdef: true, ...privatePosture },
    ]);
    const trigger = await admin.query(`SELECT t.tgenabled, pg_get_triggerdef(t.oid) AS definition
      FROM pg_trigger t WHERE t.tgrelid='public.cases'::regclass AND t.tgname='cases_primary_switch_followups'`);
    expect(trigger.rows).toEqual([{ tgenabled: 'O', definition: expect.stringMatching(
      /AFTER UPDATE OF is_primary ON public\.cases.*WHEN .*old\.is_primary AND \(NOT new\.is_primary\) AND \(old\.status <> 'CLOSED'::case_status\).*app_family_id\(\) = new\.family_id.*app\.consume_primary_switch_followups/,
    ) }]);
    const rls = await admin.query(`SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
      WHERE oid IN ('public.cases'::regclass, 'public.case_events'::regclass, 'public.case_followup_schedules'::regclass)
      ORDER BY relname`);
    expect(rls.rows).toEqual(['case_events', 'case_followup_schedules', 'cases']
      .map(relname => ({ relname, relrowsecurity: true, relforcerowsecurity: true })));
  });

  it('denies helper and queue updates to the application and leaves no-context Case writes empty', async () => {
    const { rows: [identity] } = await runtime.query(`SELECT current_user, rolsuper, rolbypassrls,
      has_any_column_privilege(current_user, 'public.case_followup_schedules', 'UPDATE') AS schedule_update,
      has_any_column_privilege(current_user, 'pgboss.job', 'UPDATE') AS job_update,
      has_function_privilege(current_user, 'pgboss.create_queue(text,jsonb)', 'EXECUTE') AS queue_create
      FROM pg_roles WHERE rolname=current_user`);
    expect(identity).toEqual({ current_user: 'xiaoshuyin_app', rolsuper: false, rolbypassrls: false,
      schedule_update: false, job_update: false, queue_create: false });
    await expect(runtime.query("SELECT app.cancel_primary_switch_followups(gen_random_uuid(), gen_random_uuid(), null)"))
      .rejects.toMatchObject({ code: '42501' });
    await expect(runtime.query("UPDATE public.case_followup_schedules SET status='CANCELLED' WHERE false"))
      .rejects.toMatchObject({ code: '42501' });
    await expect(runtime.query("UPDATE pgboss.job SET state='cancelled' WHERE false"))
      .rejects.toMatchObject({ code: '42501' });
    const { rows, rowCount } = await runtime.query(
      'UPDATE public.cases SET is_primary=false, version=version+1 WHERE is_primary RETURNING id',
    );
    expect(rows).toEqual([]);
    expect(rowCount).toBe(0);
  });
});
