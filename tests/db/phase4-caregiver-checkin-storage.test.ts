import { afterAll, describe, expect, it } from 'vitest';
import pg from 'pg';

const admin = new pg.Pool({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
const app = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
const owner = new pg.Pool({ connectionString: process.env['MIGRATION_DATABASE_URL'] });

afterAll(async () => {
  await Promise.all([admin.end(), app.end(), owner.end()]);
});

describe('Phase 4 caregiver Checkin storage', () => {
  it('forces RLS and exposes no direct runtime reader or writer', async () => {
    const { rows } = await admin.query(
      `SELECT relrowsecurity, relforcerowsecurity
         FROM pg_class WHERE oid='public.checkins'::regclass`
    );
    expect(rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
    await expect(app.query('SELECT id FROM public.checkins')).rejects.toMatchObject({ code: '42501' });
    await expect(app.query('INSERT INTO public.checkins DEFAULT VALUES')).rejects.toMatchObject({ code: '42501' });
  });

  it('binds authors and optional Tasks to the exact PlanVersion, Case and Family', async () => {
    const { rows } = await admin.query(
      `SELECT conname, pg_get_constraintdef(oid) AS declaration
         FROM pg_constraint
        WHERE conrelid='public.checkins'::regclass
          AND conname IN ('checkins_exact_plan_fk','checkins_exact_task_fk','checkins_submission_key')
        ORDER BY conname`
    );
    expect(rows).toEqual([
      {
        conname: 'checkins_exact_plan_fk',
        declaration: 'FOREIGN KEY (plan_version_id, case_id, family_id, submitted_by_person_id) REFERENCES plan_versions(id, case_id, family_id, owner_person_id) ON DELETE RESTRICT',
      },
      {
        conname: 'checkins_exact_task_fk',
        declaration: 'FOREIGN KEY (task_id, plan_version_id, case_id, family_id) REFERENCES tasks(id, plan_version_id, case_id, family_id) ON DELETE RESTRICT',
      },
      {
        conname: 'checkins_submission_key',
        declaration: 'UNIQUE (plan_version_id, submitted_by_person_id, client_submission_id)',
      },
    ]);
  });

  it('denies materialization by the storage owner when the current execution basis is absent', async () => {
    await expect(owner.query(
      `INSERT INTO public.checkins (
         client_submission_id,plan_version_id,case_id,family_id,submitted_by_person_id,
         execution_state,barriers,observed_changes,new_concerns,source_refs)
       VALUES (uuidv7(),uuidv7(),uuidv7(),uuidv7(),uuidv7(),'UNKNOWN','[]','[]','[]','[]')`
    )).rejects.toMatchObject({ code: '23514', message: 'CAREGIVER_CHECKIN_PLAN_NOT_CURRENT' });
    expect((await owner.query('SELECT id FROM public.checkins')).rows).toEqual([]);
  });

  it('stores only actual reported state and preserves immutable history', async () => {
    const { rows: constraints } = await admin.query(
      `SELECT pg_get_constraintdef(oid) AS declaration FROM pg_constraint
        WHERE conrelid='public.checkins'::regclass AND conname='checkins_execution_state_check'`
    );
    expect(constraints[0].declaration).toContain(
      "ARRAY['UNKNOWN'::text, 'IN_PROGRESS'::text, 'PARTIAL'::text, 'COMPLETED'::text, 'NOT_EXECUTED'::text]"
    );
    const { rows: triggers } = await admin.query(
      `SELECT pg_get_triggerdef(oid) AS declaration FROM pg_trigger
        WHERE tgrelid='public.checkins'::regclass AND tgname='checkins_history_immutable'`
    );
    expect(triggers[0].declaration).toContain('BEFORE DELETE OR UPDATE');
  });
});
