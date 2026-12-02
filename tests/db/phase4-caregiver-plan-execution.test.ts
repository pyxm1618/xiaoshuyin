import { afterAll, describe, expect, it } from 'vitest';
import pg from 'pg';

const admin = new pg.Pool({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
const app = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });

afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

describe('Phase 4 Plan execution storage', () => {
  it('fences Task and Follow-up storage with forced RLS and no app-role writes', async () => {
    const { rows } = await admin.query(
      `SELECT relname, relrowsecurity, relforcerowsecurity
         FROM pg_class WHERE relnamespace = 'public'::regnamespace
          AND relname IN ('tasks', 'case_followup_schedules') ORDER BY relname`,
    );
    expect(rows).toEqual([
      { relname: 'case_followup_schedules', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'tasks', relrowsecurity: true, relforcerowsecurity: true },
    ]);
    await expect(app.query('INSERT INTO public.tasks DEFAULT VALUES')).rejects.toMatchObject({ code: '42501' });
    await expect(app.query('INSERT INTO public.case_followup_schedules DEFAULT VALUES')).rejects.toMatchObject({ code: '42501' });
  });

  it('keeps 062 validation private and requires the same transaction job at commit', async () => {
    const { rows } = await admin.query(
      `SELECT v.relrowsecurity, v.relforcerowsecurity,
              has_table_privilege('xiaoshuyin_app',v.oid,'SELECT') AS direct_read,
              has_any_column_privilege('xiaoshuyin_app',v.oid,'INSERT,UPDATE') AS direct_write,
              has_table_privilege('xiaoshuyin_app',v.oid,'DELETE') AS direct_delete,
              t.tgdeferrable, t.tginitdeferred
         FROM pg_class v
         JOIN pg_trigger t ON t.tgrelid=v.oid
        WHERE v.oid='app.caregiver_plan_version_validation'::regclass
          AND t.tgname='caregiver_plan_activation_requires_job'`,
    );
    expect(rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true, direct_read: false,
      direct_write: false, direct_delete: false, tgdeferrable: true, tginitdeferred: true }]);
    expect((await app.query('SELECT * FROM app.read_caregiver_plan_validation(uuidv7())')).rows).toEqual([]);
  });

  it('rejects partial materialization when the execution basis is absent', async () => {
    await expect(admin.query(
      `INSERT INTO public.tasks (
         plan_version_id,case_id,family_id,owner_person_id,position,action,
         trigger_or_cadence,observation_method,support_or_barrier_plan,dependency_refs)
       VALUES(uuidv7(),uuidv7(),uuidv7(),uuidv7(),1,'Action','Daily','Log','Cue','[{}]')`,
    )).rejects.toMatchObject({ code: '23514', message: 'CAREGIVER_EXECUTION_PLAN_NOT_CURRENT' });
    await expect(admin.query(
      `INSERT INTO public.case_followup_schedules (
         plan_version_id,case_id,family_id,owner_person_id,schedule_revision,node_type,
         due_at,timezone,tracking_mode,status,created_reason)
       VALUES(uuidv7(),uuidv7(),uuidv7(),uuidv7(),1,'REVIEW',now(),'UTC',
         'USER_INITIATED_RETURN','SCHEDULED','Plan confirmation')`,
    )).rejects.toMatchObject({ code: '23514', message: 'CAREGIVER_EXECUTION_PLAN_NOT_CURRENT' });
  });

  it('pins Tasks to exact plan scope and membership, and Schedules to the Plan owner', async () => {
    const { rows } = await admin.query(
      `SELECT conrelid::regclass::text AS relation, pg_get_constraintdef(oid) AS declaration
         FROM pg_constraint
        WHERE conname IN ('tasks_exact_version_fk', 'tasks_owner_member_fk', 'case_followup_schedules_exact_plan_fk')
        ORDER BY relation, conname`,
    );
    expect(rows).toEqual([
      { relation: 'case_followup_schedules',
        declaration: 'FOREIGN KEY (plan_version_id, case_id, family_id, owner_person_id) REFERENCES plan_versions(id, case_id, family_id, owner_person_id) ON DELETE RESTRICT' },
      { relation: 'tasks',
        declaration: 'FOREIGN KEY (plan_version_id, case_id, family_id) REFERENCES plan_versions(id, case_id, family_id) ON DELETE RESTRICT' },
      { relation: 'tasks',
        declaration: 'FOREIGN KEY (family_id, owner_person_id) REFERENCES family_members(family_id, person_id) ON DELETE RESTRICT NOT VALID' },
    ]);
  });
});
