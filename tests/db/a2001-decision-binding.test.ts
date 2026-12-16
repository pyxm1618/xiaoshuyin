import { afterAll, describe, expect, it } from 'vitest';
import { createAdminPool } from '../setup/db.js';

describe('PC-B1 decision binding', () => {
  const db = createAdminPool();
  afterAll(() => db.end());

  it('keeps the predecessor guards, unique index and closed ACL without requiring optional roles', async () => {
    expect(
      (
        await db.query(`SELECT count(*)::int AS n FROM schema_migrations
      WHERE filename ~ '^(102|107|110|112)_' AND content_checksum IS NOT NULL`)
      ).rows,
    ).toEqual([{ n: 4 }]);
    expect(
      (
        await db.query(`SELECT indisunique, indisvalid, indpred IS NULL AS complete FROM pg_index
      WHERE indexrelid='public.consent_decision_basis'::regclass`)
      ).rows,
    ).toEqual([{ indisunique: true, indisvalid: true, complete: true }]);
    expect(
      (
        await db.query(`SELECT tgname FROM pg_trigger WHERE tgenabled='O' AND
      ((tgrelid='app.a2001_task_bindings'::regclass AND tgname='guard_a2001_task_binding')
      OR (tgrelid='consent_records'::regclass AND tgname='model_ledger')) ORDER BY tgname`)
      ).rows,
    ).toEqual([{ tgname: 'guard_a2001_task_binding' }, { tgname: 'model_ledger' }]);
    // The application login is mandatory. Expiry, reconciliation and Consent roles may be installed later.
    expect(
      (await db.query(`SELECT rolname FROM pg_roles WHERE rolname='xiaoshuyin_app' AND rolcanlogin`)).rows,
    ).toEqual([{ rolname: 'xiaoshuyin_app' }]);
    expect(
      (
        await db.query(`SELECT rolname FROM pg_roles WHERE rolname IN
      ('xiaoshuyin_app','xiaoshuyin_task_expiry','xiaoshuyin_a2001_worker','xsy_mp_consent','xsy_mp_executor')
      AND has_any_column_privilege(oid,'app.a2001_task_bindings','INSERT,UPDATE,SELECT')`)
      ).rows,
    ).toEqual([]);
  });

  it('pins the exact decision through required immutable keys without a default', async () => {
    expect(
      (
        await db.query(`SELECT attname,format_type(atttypid,atttypmod) AS type FROM pg_attribute
      WHERE attrelid='app.a2001_task_bindings'::regclass AND attnotnull AND NOT atthasdef
      AND attname IN ('decision_id','decision_version','model_basis_id') ORDER BY attname`)
      ).rows,
    ).toEqual([
      { attname: 'decision_id', type: 'uuid' },
      { attname: 'decision_version', type: 'integer' },
      { attname: 'model_basis_id', type: 'uuid' },
    ]);
    const keys = (
      await db.query(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conrelid='app.a2001_task_bindings'::regclass AND convalidated`)
    ).rows.map((row) => row.def);
    expect(keys).toEqual(
      expect.arrayContaining([
        'UNIQUE (decision_id)',
        'CHECK ((decision_version > 0))',
        'FOREIGN KEY (decision_id, decision_version, model_basis_id) REFERENCES consent_records(id, version, model_basis_id) ON UPDATE RESTRICT ON DELETE RESTRICT',
      ]),
    );
  });

  it('restricts the successor trigger and policies to the migrator without granting issuance', async () => {
    expect(
      (
        await db.query(`SELECT p.prosecdef, p.proowner::regrole::text AS owner,p.proconfig
      FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE t.tgrelid='consent_records'::regclass
      AND t.tgname='stop_a2001_predecessor' AND t.tgenabled='O' AND t.tgtype=5
      AND NOT has_function_privilege('xiaoshuyin_app',p.oid,'EXECUTE')`)
      ).rows,
    ).toEqual([{ prosecdef: true, owner: 'xiaoshuyin_migrator', proconfig: ['search_path=pg_catalog, pg_temp'] }]);
    expect(
      (
        await db.query(`SELECT cmd FROM pg_policies WHERE schemaname='app' AND tablename='a2001_task_bindings'
      AND policyname LIKE 'decision_stop_%' AND roles='{xiaoshuyin_migrator}' ORDER BY cmd`)
      ).rows,
    ).toEqual([{ cmd: 'SELECT' }, { cmd: 'UPDATE' }]);
  });
});
