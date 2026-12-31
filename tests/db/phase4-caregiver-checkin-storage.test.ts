import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { a2001AdmissionMigration } from '../setup/migrations.js';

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
    const current = readFileSync('db/migrations/054_phase4_caregiver_checkin.sql');
    // #239 is an unmerged branch and need not be fetched by CI. These exact
    // independent byte/line/hash identities are bound by the frozen contract.
    const original = current.subarray(0, 3212);
    expect(original.length).toBe(3212);
    expect(original.toString().split('\n')).toHaveLength(67);
    expect(createHash('sha256').update(original).digest('hex'))
      .toBe('6668c9ca9ab5dcc9f81f7047406b43759ed1d7d8b984c316b1529cacf71f82ba');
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
    expect(constraints).toEqual([{ declaration:
      "CHECK ((execution_state = ANY (ARRAY['UNKNOWN'::text, 'IN_PROGRESS'::text, 'PARTIAL'::text, 'COMPLETED'::text, 'NOT_EXECUTED'::text, 'DECLINED'::text])))",
    }]);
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

  it('has only the finite public signatures and private migrator-owned consumers', async () => {
    const { rows } = await app.query(`
      SELECT p.proname,pg_get_function_identity_arguments(p.oid) AS args,p.prosecdef,
        p.proowner::regrole::text AS owner,p.proconfig,
        has_function_privilege('xiaoshuyin_app',p.oid,'EXECUTE') AS app_execute,
        EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
          WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public_execute
      FROM pg_proc p WHERE p.pronamespace='app'::regnamespace AND p.proname IN (
        'commit_caregiver_checkin','read_caregiver_execution','read_caregiver_followups',
        'suppress_caregiver_execution_for_safety','consume_caregiver_safety_hold','guard_caregiver_followup_safety')
      ORDER BY p.proname,p.oid`);
    expect(rows).toEqual([
      ['commit_caregiver_checkin','p_key_id text, p_payload text, p_mac bytea',true],
      ['consume_caregiver_safety_hold','',false],
      ['guard_caregiver_followup_safety','',false],
      ['read_caregiver_execution','p_case_id uuid, p_plan_id uuid',true],
      ['read_caregiver_followups','p_case_id uuid, p_plan_id uuid',true],
      ['suppress_caregiver_execution_for_safety','p_case_id uuid, p_family_id uuid',false],
    ].map(([proname,args,app_execute]) => ({ proname,args,app_execute,prosecdef: true,
      owner: 'xiaoshuyin_migrator',proconfig: ['search_path=pg_catalog, pg_temp'],public_execute: false })));
    const { rows: roles } = await app.query(`SELECT rolname,rolsuper,rolbypassrls,rolcreaterole,rolcreatedb
      FROM pg_roles WHERE rolname IN ('xiaoshuyin_app','xiaoshuyin_migrator') ORDER BY rolname`);
    expect(roles).toEqual(['xiaoshuyin_app','xiaoshuyin_migrator'].map(rolname => ({
      rolname,rolsuper: false,rolbypassrls: false,rolcreaterole: false,rolcreatedb: false })));
  });

  it('clones the Safety insert fence to the actual PG18 dedicated queue partition', async () => {
    const { rows } = await admin.query(`
      SELECT c.relname,t.tgparentid<>0 AS cloned,t.tgenabled
      FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
      WHERE t.tgname='caregiver_followup_safety_insert' AND NOT t.tgisinternal
      ORDER BY cloned,c.relname`);
    const { rows: [queue] } = await admin.query("SELECT table_name FROM pgboss.queue WHERE name='caregiver-followup' AND partition");
    const { rows: [{ applied }] } = await admin.query(`SELECT EXISTS (
      SELECT 1 FROM schema_migrations WHERE filename='090_family_memory_a1001_queue.sql'
    ) AS applied`);
    const { rows: familyMemoryPartitions } = await admin.query(`SELECT q.table_name, EXISTS (
        SELECT 1 FROM pg_inherits i
        WHERE i.inhparent='pgboss.job'::regclass
          AND i.inhrelid=to_regclass(format('pgboss.%I',q.table_name))
      ) AS inherits_job
      FROM pgboss.queue q WHERE q.name='family-memory-a1001' AND q.partition`);
    expect(familyMemoryPartitions).toHaveLength(applied ? 1 : 0);
    const partitions = ['job_common',queue.table_name];
    if (applied) {
      const [familyMemory] = familyMemoryPartitions;
      expect(familyMemory.inherits_job).toBe(true);
      expect(['job', ...partitions]).not.toContain(familyMemory.table_name);
      partitions.push(familyMemory.table_name);
    }
    const admission = await admin.query('SELECT 1 FROM schema_migrations WHERE filename=$1', [a2001AdmissionMigration]);
    const taskPartition = 'j' + createHash('sha224').update('a2001-task').digest('hex');
    const { rows: taskQueue } = await admin.query(`
      SELECT q.table_name, q.partition, q.policy, q.retry_limit, c.relrowsecurity,
        c.relowner::regrole::text AS owner, pg_get_expr(c.relpartbound, c.oid) AS bound,
        i.inhparent='pgboss.job'::regclass AS inherits_job,
        EXISTS (SELECT 1 FROM aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) acl
                WHERE acl.grantee <> c.relowner) AS external_grant,
        has_any_column_privilege('xiaoshuyin_app', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES') AS app_columns
      FROM pgboss.queue q
      LEFT JOIN pg_class c ON c.relnamespace='pgboss'::regnamespace AND c.relname=q.table_name
      LEFT JOIN pg_inherits i ON i.inhrelid=c.oid WHERE q.name='a2001-task'`);
    expect(taskQueue).toEqual(admission.rowCount === 1 ? [{
      table_name: taskPartition, partition: true, policy: 'exclusive', retry_limit: 0, relrowsecurity: true,
      owner: 'xiaoshuyin_migrator', bound: "FOR VALUES IN ('a2001-task')", inherits_job: true,
      external_grant: false, app_columns: false,
    }] : []);
    if (admission.rowCount === 1) partitions.push(taskPartition);
    expect(rows).toEqual([
      { relname: 'job',cloned: false,tgenabled: 'O' },
      ...partitions.sort().map(relname => ({ relname,cloned: true,tgenabled: 'O' })),
    ]);
  });
});
