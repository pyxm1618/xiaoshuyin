import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import pg from 'pg';

const admin = new pg.Pool({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
const app = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
const owner = new pg.Pool({ connectionString: process.env['MIGRATION_DATABASE_URL'] });

afterAll(async () => {
  await Promise.all([admin.end(), app.end(), owner.end()]);
});

// Retain #239's real storage assertions; the empty-table assumption is now an
// explicit before/after invariant because the HTTP suite creates real history.
describe('Phase 4 caregiver Checkin storage', () => {
  it('preserves the entire original 054 as an exact immutable prefix', () => {
    const original = execFileSync('git', ['show', 'fb3f7d650723f66974b7c37cbd25ab1055d16ef0:db/migrations/054_phase4_caregiver_checkin.sql']);
    const current = readFileSync('db/migrations/054_phase4_caregiver_checkin.sql');
    expect(original.length).toBe(3212);
    expect(current.subarray(0, original.length)).toEqual(original);
  });

  it('forces RLS and exposes no direct runtime reader or writer', async () => {
    const { rows } = await admin.query(
      `SELECT relrowsecurity, relforcerowsecurity
         FROM pg_class WHERE oid='public.checkins'::regclass`,
    );
    expect(rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
    await expect(app.query('SELECT id FROM public.checkins')).rejects.toMatchObject({ code: '42501' });
    await expect(app.query('INSERT INTO public.checkins DEFAULT VALUES')).rejects.toMatchObject({ code: '42501' });
    for (const operation of ['UPDATE public.checkins SET execution_state=\'COMPLETED\'', 'DELETE FROM public.checkins', 'TRUNCATE public.checkins']) {
      await expect(app.query(operation)).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('binds authors and optional Tasks to the exact PlanVersion, Case and Family', async () => {
    const { rows } = await admin.query(
      `SELECT conname, pg_get_constraintdef(oid) AS declaration
         FROM pg_constraint
        WHERE conrelid='public.checkins'::regclass
          AND conname IN ('checkins_exact_plan_fk','checkins_exact_task_fk','checkins_submission_key')
        ORDER BY conname`,
    );
    expect(rows).toEqual([
      { conname: 'checkins_exact_plan_fk', declaration: 'FOREIGN KEY (plan_version_id, case_id, family_id, submitted_by_person_id) REFERENCES plan_versions(id, case_id, family_id, owner_person_id) ON DELETE RESTRICT' },
      { conname: 'checkins_exact_task_fk', declaration: 'FOREIGN KEY (task_id, plan_version_id, case_id, family_id) REFERENCES tasks(id, plan_version_id, case_id, family_id) ON DELETE RESTRICT' },
      { conname: 'checkins_submission_key', declaration: 'UNIQUE (plan_version_id, submitted_by_person_id, client_submission_id)' },
    ]);
  });

  it('denies materialization by the storage owner when the current execution basis is absent', async () => {
    const before = (await owner.query('SELECT id FROM public.checkins ORDER BY id')).rows;
    await expect(owner.query(
      `INSERT INTO public.checkins (
         client_submission_id,plan_version_id,case_id,family_id,submitted_by_person_id,
         execution_state,barriers,observed_changes,new_concerns,source_refs)
       VALUES (uuidv7(),uuidv7(),uuidv7(),uuidv7(),uuidv7(),'UNKNOWN','[]','[]','[]','[]')`,
    )).rejects.toMatchObject({ code: '23514', message: 'CAREGIVER_CHECKIN_PLAN_NOT_CURRENT' });
    expect((await owner.query('SELECT id FROM public.checkins ORDER BY id')).rows).toEqual(before);
  });

  it('stores only actual reported state and preserves immutable history', async () => {
    const { rows: constraints } = await admin.query(
      `SELECT pg_get_constraintdef(oid) AS declaration FROM pg_constraint
        WHERE conrelid='public.checkins'::regclass AND conname='checkins_execution_state_check'`,
    );
    expect(constraints[0].declaration).toContain(
      "ARRAY['UNKNOWN'::text, 'IN_PROGRESS'::text, 'PARTIAL'::text, 'COMPLETED'::text, 'NOT_EXECUTED'::text]",
    );
    const { rows: triggers } = await admin.query(
      `SELECT pg_get_triggerdef(oid) AS declaration FROM pg_trigger
        WHERE tgrelid='public.checkins'::regclass AND tgname='checkins_history_immutable'`,
    );
    expect(triggers[0].declaration).toContain('BEFORE DELETE OR UPDATE');
  });

  it('closes raw writer, private Safety consumers, credentials and role escape', async () => {
    await expect(app.query('SELECT * FROM app.commit_caregiver_checkin($1,$2,$3)',
      ['t007-isolated-test', '{}', Buffer.alloc(32)])).rejects.toMatchObject({ code: '42501' });
    await expect(app.query('SELECT app.suppress_caregiver_execution_for_safety(uuidv7(),uuidv7())'))
      .rejects.toMatchObject({ code: '42501' });
    await expect(app.query('SELECT secret FROM app.caregiver_draft_commit_keys')).rejects.toMatchObject({ code: '42501' });
    await expect(app.query('SET ROLE xiaoshuyin_migrator')).rejects.toMatchObject({ code: '42501' });
    expect((await app.query('SELECT * FROM app.read_caregiver_execution(uuidv7(),uuidv7())')).rows).toEqual([]);
    expect((await app.query('SELECT * FROM app.read_caregiver_followups(uuidv7(),uuidv7())')).rows).toEqual([]);
  });
});
