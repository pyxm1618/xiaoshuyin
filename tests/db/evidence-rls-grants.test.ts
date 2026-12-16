/**
 * T015 — Evidence Core RLS / grants (data-model.md §9–§10).
 *
 * RED before the migration: no policies/grants/RLS flags exist for the three
 * tables, and the correct-Family INSERT fixtures have nowhere to go.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { goalResponsibilityAssertionPolicies, goalResponsibilityMigration } from '../setup/migrations.js';

const ADMIN_URL = process.env['TEST_ADMIN_DATABASE_URL']!;
const APP_URL = process.env['DATABASE_URL']!;
const MIGRATION_URL =
  process.env['MIGRATION_DATABASE_URL'] ?? process.env['DATABASE_URL']!;

const NEW_TABLES = ['assertions', 'dialogue_messages', 'observations'];

interface Fixture {
  familyA: string;
  caseA: string;
  managerA: string;
  subjectA: string;
  guardianA: string;
  familyB: string;
  caseB: string;
  managerB: string;
  subjectB: string;
  accountA: string;
  accountB: string;
  victimMessageB: string;
  victimAssertionB: string;
  victimObservationB: string;
}

describe('Evidence RLS / grants (T015)', () => {
  let admin: pg.Client;
  let catalog: pg.Client;
  let app: pg.Pool;
  let fx: Fixture;

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    catalog = new pg.Client({ connectionString: MIGRATION_URL });
    await catalog.connect();
    app = new pg.Pool({ connectionString: APP_URL, max: 4 });
    fx = await seed(admin);
  });

  afterAll(async () => {
    await cleanup(admin);
    await catalog.end();
    await app.end();
    await admin.end();
  });

  async function inAppFamily<T>(
    client: pg.PoolClient,
    familyId: string,
    personId: string,
    fn: () => Promise<T>,
    accountId: string = fx.accountA
  ): Promise<T> {
    await client.query('BEGIN');
    await client.query('SELECT app.set_identity_context($1, $2)', [
      accountId,
      'FAMILY_MANAGEMENT',
    ]);
    await client.query('SELECT app.set_family_context($1, $2, $3)', [
      familyId,
      personId,
      'FAMILY_MANAGEMENT',
    ]);
    try {
      return await fn();
    } finally {
      await client.query('ROLLBACK').catch(() => {});
    }
  }

  function assertionInsertSql(familyId: string, caseId: string, personId: string, kind: string) {
    return {
      sql: `INSERT INTO assertions
              (family_id, case_id, subject_person_id, source_kind, source_person_id,
               occurred_time_state, occurred_at, confirmation_status, kind, content)
            VALUES ($1, $2, $3, 'SELF_STATEMENT', $3, 'UNKNOWN', NULL, 'UNCONFIRMED', $4, 'probe')`,
      params: [familyId, caseId, personId, kind],
    };
  }

  it('ENABLE + FORCE row level security on all three tables', async () => {
    const { rows } = await catalog.query(
      `SELECT relname, relrowsecurity, relforcerowsecurity
         FROM pg_class
        WHERE relnamespace = 'public'::regnamespace
          AND relname = ANY($1::text[])
        ORDER BY relname`,
      [NEW_TABLES]
    );
    expect(rows.map((r: any) => r.relname)).toEqual(NEW_TABLES);
    for (const row of rows as any[]) {
      expect(row.relrowsecurity, `${row.relname} ENABLE`).toBe(true);
      expect(row.relforcerowsecurity, `${row.relname} FORCE`).toBe(true);
    }
  });

  it('runtime role is non-owner and NOBYPASSRLS', async () => {
    const { rows } = await catalog.query(
      `SELECT c.relname, pg_get_userbyid(c.relowner) AS owner, r.rolbypassrls
         FROM pg_class c, pg_roles r
        WHERE c.relnamespace = 'public'::regnamespace
          AND c.relname = ANY($1::text[])
          AND r.rolname = 'xiaoshuyin_app'
        ORDER BY c.relname`,
      [NEW_TABLES]
    );
    expect(rows.length).toBe(3);
    for (const row of rows as any[]) {
      expect(row.owner).toBe('xiaoshuyin_migrator');
      expect(row.rolbypassrls).toBe(false);
    }
  });

  it('only 099 restrictive stop policies cover ALL commands and no policy grants DELETE', async () => {
    const { rows } = await catalog.query(
      `SELECT tablename, policyname, cmd, permissive, roles::text[] AS roles, qual, with_check
         FROM pg_policies
        WHERE schemaname = 'public' AND tablename = ANY($1::text[])
        ORDER BY tablename, policyname`,
      [NEW_TABLES]
    );
    const stopNames = ['assertions_rights_stop', 'messages_rights_stop', 'observations_rights_stop'];
    const stops = rows.filter(row => row.cmd === 'ALL');
    expect(stops.map(row => row.policyname)).toEqual(stopNames);
    for (const stop of stops) {
      expect(stop.permissive).toBe('RESTRICTIVE');
      expect(stop.roles).toEqual(['public']);
      expect(stop.qual).toContain('NOT rights_stopped');
      expect(stop.qual).toContain('app.verify_message');
      expect(stop.with_check).toContain('NOT rights_stopped');
      expect(stop.policyname).toBe(stop.tablename === 'dialogue_messages'
        ? 'messages_rights_stop' : stop.tablename + '_rights_stop');
    }
    const verification = rows.filter(row => row.policyname.startsWith('verify_'));
    expect(verification.map(row => [row.tablename, row.policyname, row.cmd])).toEqual([
      ['assertions', 'verify_assertions', 'SELECT'],
      ['dialogue_messages', 'verify_dialogue_messages', 'SELECT'],
      ['dialogue_messages', 'verify_dialogue_messages_lock', 'UPDATE'],
      ['observations', 'verify_observations', 'SELECT'],
    ]);
    for (const row of verification) {
      expect(row.roles).toEqual(['xiaoshuyin_migrator']);
      expect(row.qual).toContain('DATA_RIGHTS_STAFF_REVIEW');
      expect(row.qual).toContain('app.verify_message');
      if (row.cmd === 'UPDATE') {
        expect(row.with_check).toContain('rights_stopped');
        expect(row.with_check).toContain('app.verify_message');
        expect(row.with_check).toContain('DATA_RIGHTS_STAFF_REVIEW');
      } else expect(row.with_check).toBeNull();
    }
    const locks = rows.filter(row => row.policyname === 'messages_rights_use_lock');
    expect(locks).toEqual([expect.objectContaining({
      tablename: 'dialogue_messages', cmd: 'UPDATE', roles: ['xiaoshuyin_migrator'],
      qual: expect.stringContaining('FAMILY_MANAGEMENT'), with_check: 'false',
    })]);
    const byTable = new Map<string, any[]>();
    for (const row of rows as any[]) {
      if (stops.includes(row) || verification.includes(row) || locks.includes(row)) continue;
      byTable.set(row.tablename, [...(byTable.get(row.tablename) ?? []), row]);
    }

    expect(byTable.get('dialogue_messages')?.map((r) => r.cmd)).toEqual([
      'INSERT',
      'SELECT',
      'SELECT',
    ]);
    const { rows: [migration] } = await catalog.query<{ applied: boolean }>(
      'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied',
      [goalResponsibilityMigration],
    );
    const assertionPolicies = byTable.get('assertions') ?? [];
    const markerPolicies = assertionPolicies.filter((row) =>
      row.policyname.startsWith('assertions_responsibility_marker_') ||
      row.policyname.startsWith('assertions_goal_responsibility_')
    );
    expect(markerPolicies.map(({ policyname, permissive, roles, cmd }) => ({ policyname, permissive, roles, cmd }))).toEqual(
      migration?.applied
        ? goalResponsibilityAssertionPolicies.map(([policyname, cmd, permissive, role]) => ({
          policyname,
          permissive,
          roles: [role],
          cmd,
        }))
        : [],
    );
    const cleanup = assertionPolicies.filter(row => row.policyname.startsWith('cleanup_'));
    expect(cleanup).toEqual([
      expect.objectContaining({ policyname: 'cleanup_sleep', cmd: 'SELECT', roles: ['xiaoshuyin_migrator'], with_check: null }),
      expect.objectContaining({ policyname: 'cleanup_sleep_lock', cmd: 'UPDATE', roles: ['xiaoshuyin_migrator'], with_check: 'false' }),
    ]);
    expect(cleanup[0].qual).toContain('family_memory_cleanup_scope');
    expect(cleanup[0].qual).toContain('DUA:v1:a1001.impact.sleep:');
    expect(cleanup[1].qual).toBe(cleanup[0].qual);
    const attempt = assertionPolicies.filter((row) => ['attempt_sleep', 'attempt_sleep_lock'].includes(row.policyname));
    expect(attempt).toEqual([
      expect.objectContaining({ policyname: 'attempt_sleep', permissive: 'PERMISSIVE', cmd: 'SELECT', roles: ['xiaoshuyin_migrator'], with_check: null }),
      expect.objectContaining({ policyname: 'attempt_sleep_lock', permissive: 'PERMISSIVE', cmd: 'UPDATE', roles: ['xiaoshuyin_migrator'], with_check: 'false' }),
    ]);
    expect(attempt[1].qual).toBe(attempt[0].qual);
    const attemptQual = attempt[0].qual ?? '';
    expect(attemptQual).toContain('family_memory_attempt_scope');
    expect(attemptQual).not.toContain('family_memory_cleanup_scope');
    const attemptScopeMatch = /\bfamily_memory_attempt_scope\b(?:\s+(?:as\s+)?(?!(?:where|join|on|using|and|or)\b)([a-z_][a-z0-9_]*))?/i.exec(attemptQual);
    expect(attemptScopeMatch).not.toBeNull();
    const attemptAlias = attemptScopeMatch![1] ?? 'family_memory_attempt_scope';
    const compactAttemptQual = attemptQual.replace(/\s+/g, '');
    const attemptRowComparison = new RegExp(
      `(?:(?:\\(|ROW\\())?assertions\\.family_id,assertions\\.case_id,assertions\\.source_person_id,assertions\\.subject_person_id\\)?=` +
      `(?:(?:\\(|ROW\\())?${attemptAlias}\\.family_id,${attemptAlias}\\.case_id,${attemptAlias}\\.reporter_person_id,${attemptAlias}\\.target_person_id\\)?`,
      'i',
    ).test(compactAttemptQual);
    const attemptColumns = [
      ['family_id', 'family_id'],
      ['case_id', 'case_id'],
      ['source_person_id', 'reporter_person_id'],
      ['subject_person_id', 'target_person_id'],
    ] as const;
    const attemptColumnEqualities = attemptColumns.every(([left, right]) =>
      compactAttemptQual.includes(`assertions.${left}=${attemptAlias}.${right}`) ||
      compactAttemptQual.includes(`${attemptAlias}.${right}=assertions.${left}`));
    expect(attemptRowComparison || attemptColumnEqualities).toBe(true);
    expect(assertionPolicies.filter((row) => !markerPolicies.includes(row) && !cleanup.includes(row) && !attempt.includes(row)).map((row) => row.cmd)).toEqual([
      'INSERT',
      'SELECT',
      'SELECT',
      'UPDATE',
    ]);
    expect(byTable.get('observations')?.map((r) => r.cmd)).toEqual([
      'INSERT',
      'SELECT',
      'SELECT',
      'UPDATE',
    ]);
    for (const row of rows as any[]) {
      if (row.permissive === 'PERMISSIVE') expect(row.cmd).not.toBe('ALL');
      expect(row.cmd).not.toBe('DELETE');
    }
  });

  it('grants are SELECT/INSERT only at table level, with column-level conflict_group_id UPDATE', async () => {
    const tableGrants = await catalog.query(
      `SELECT table_name, privilege_type
         FROM information_schema.role_table_grants
        WHERE grantee = 'xiaoshuyin_app' AND table_name = ANY($1::text[])
        ORDER BY table_name, privilege_type`,
      [NEW_TABLES]
    );
    const perTable = new Map<string, string[]>();
    for (const row of tableGrants.rows as any[]) {
      perTable.set(row.table_name, [...(perTable.get(row.table_name) ?? []), row.privilege_type]);
    }
    for (const table of NEW_TABLES) {
      expect(perTable.get(table), table).toEqual(['INSERT', 'SELECT']);
    }

    const columnGrants = await catalog.query(
      `SELECT table_name, column_name, privilege_type
         FROM information_schema.column_privileges
        WHERE grantee = 'xiaoshuyin_app'
          AND table_name = ANY($1::text[])
          AND privilege_type = 'UPDATE'
        ORDER BY table_name, column_name`,
      [NEW_TABLES]
    );
    expect(columnGrants.rows.map((r: any) => `${r.table_name}.${r.column_name}`)).toEqual([
      'assertions.conflict_group_id',
      'observations.conflict_group_id',
    ]);
  });

  it('without app.family_id: SELECT returns 0 and INSERT is denied', async () => {
    const client = await app.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT app.set_identity_context($1, $2)', [
        fx.accountA,
        'FAMILY_MANAGEMENT',
      ]);
      for (const table of NEW_TABLES) {
        const sel = await client.query(`SELECT count(*)::int AS c FROM ${table}`);
        expect(sel.rows[0].c, table).toBe(0);
      }
      const insert = assertionInsertSql(fx.familyA, fx.caseA, fx.managerA, 'STATEMENT');
      await expect(client.query(insert.sql, insert.params)).rejects.toMatchObject({ code: '42501' });
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
  });

  it('wrong Family context cannot see populated victim rows and cannot write', async () => {
    // Authoritative setup: Family B really owns rows in all three tables.
    const victimCounts = await admin.query(
      `SELECT
         (SELECT count(*)::int FROM dialogue_messages WHERE family_id = $1) AS dialogue_messages,
         (SELECT count(*)::int FROM assertions        WHERE family_id = $1) AS assertions,
         (SELECT count(*)::int FROM observations      WHERE family_id = $1) AS observations`,
      [fx.familyB]
    );
    expect(victimCounts.rows[0].dialogue_messages).toBeGreaterThanOrEqual(1);
    expect(victimCounts.rows[0].assertions).toBeGreaterThanOrEqual(1);
    expect(victimCounts.rows[0].observations).toBeGreaterThanOrEqual(1);

    const victimRows: Array<[string, string]> = [
      ['dialogue_messages', fx.victimMessageB],
      ['assertions', fx.victimAssertionB],
      ['observations', fx.victimObservationB],
    ];

    const client = await app.connect();
    try {
      // Positive control: the rightful Family B runtime context reads its rows.
      await inAppFamily(
        client,
        fx.familyB,
        fx.managerB,
        async () => {
          for (const [table, id] of victimRows) {
            const byId = await client.query(
              `SELECT count(*)::int AS c FROM ${table} WHERE id = $1`,
              [id]
            );
            expect(byId.rows[0].c, `${table} owner by id`).toBe(1);
            const byFamily = await client.query(
              `SELECT count(*)::int AS c FROM ${table} WHERE family_id = $1`,
              [fx.familyB]
            );
            expect(byFamily.rows[0].c, `${table} owner by family`).toBeGreaterThanOrEqual(1);
          }
        },
        fx.accountB
      );

      // Negative: Family A context sees nothing of the now-populated Family B.
      await inAppFamily(client, fx.familyA, fx.managerA, async () => {
        for (const [table, id] of victimRows) {
          const byFamily = await client.query(
            `SELECT count(*)::int AS c FROM ${table} WHERE family_id = $1`,
            [fx.familyB]
          );
          expect(byFamily.rows[0].c, `${table} wrong family`).toBe(0);
          const byId = await client.query(
            `SELECT count(*)::int AS c FROM ${table} WHERE id = $1`,
            [id]
          );
          expect(byId.rows[0].c, `${table} wrong family by id`).toBe(0);
        }
        const insert = assertionInsertSql(fx.familyB, fx.caseB, fx.managerB, 'STATEMENT');
        await expect(client.query(insert.sql, insert.params)).rejects.toMatchObject({ code: '42501' });
      });
    } finally {
      client.release();
    }
  });

  it('correct Family context allows the legal operations granted to runtime', async () => {
    const client = await app.connect();
    try {
      await inAppFamily(client, fx.familyA, fx.managerA, async () => {
        const statement = assertionInsertSql(fx.familyA, fx.caseA, fx.managerA, 'STATEMENT');
        const inserted = await client.query(
          `${statement.sql} RETURNING id, conflict_group_id`,
          statement.params
        );
        expect(inserted.rows[0].id).toBeDefined();

        const hypothesis = assertionInsertSql(fx.familyA, fx.caseA, fx.managerA, 'HYPOTHESIS');
        await expect(client.query(hypothesis.sql, hypothesis.params)).resolves.toBeDefined();

        const groupId = (await client.query('SELECT uuidv7() AS id')).rows[0].id;
        const updated = await client.query(
          'UPDATE assertions SET conflict_group_id = $1 WHERE id = $2',
          [groupId, inserted.rows[0].id]
        );
        expect(updated.rowCount).toBe(1);

        const selected = await client.query('SELECT id FROM assertions WHERE family_id = $1', [
          fx.familyA,
        ]);
        expect(selected.rows.length).toBeGreaterThanOrEqual(1);
      });
    } finally {
      client.release();
    }
  });

  it('runtime cannot DELETE any Evidence row', async () => {
    for (const table of NEW_TABLES) {
      const client = await app.connect();
      try {
        await inAppFamily(client, fx.familyA, fx.managerA, async () => {
          await expect(client.query(`DELETE FROM ${table}`)).rejects.toMatchObject({ code: '42501' });
        });
      } finally {
        client.release();
      }
    }
  });
});

async function seed(admin: pg.Client): Promise<Fixture> {
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const out: Record<string, string> = {};
  for (const key of ['A', 'B']) {
    const { rows: acc } = await admin.query(
      `INSERT INTO accounts (wechat_openid) VALUES ($1) RETURNING id`,
      [`t015_${key}_${suffix}`]
    );
    out[`account${key}`] = acc[0].id;
    const { rows: person } = await admin.query(
      `INSERT INTO persons (account_id, created_by_account_id) VALUES ($1, $1) RETURNING id`,
      [acc[0].id]
    );
    out[`manager${key}`] = person[0].id;
    const { rows: fam } = await admin.query(
      `INSERT INTO families (display_name, created_by_person_id) VALUES ($1, $2) RETURNING id`,
      [`t015-${key}`, person[0].id]
    );
    out[`family${key}`] = fam[0].id;
    await admin.query(
      `INSERT INTO family_members (family_id, person_id) VALUES ($1, $2)`,
      [fam[0].id, person[0].id]
    );
    const { rows: c } = await admin.query(
      `INSERT INTO cases (family_id, created_by_person_id, status, phase, is_primary, version)
       VALUES ($1, $2, 'OPEN', 'INTAKE', true, 1) RETURNING id`,
      [fam[0].id, person[0].id]
    );
    out[`case${key}`] = c[0].id;
  }
  const { rows: subject } = await admin.query(
    `INSERT INTO persons (created_by_account_id) VALUES ($1) RETURNING id`,
    [out['accountA']]
  );
  out['subjectA'] = subject[0].id;
  await admin.query(`INSERT INTO family_members (family_id, person_id) VALUES ($1, $2)`, [
    out['familyA'],
    subject[0].id,
  ]);
  const { rows: guardian } = await admin.query(
    `INSERT INTO persons (created_by_account_id) VALUES ($1) RETURNING id`,
    [out['accountA']]
  );
  out['guardianA'] = guardian[0].id;
  await admin.query(`INSERT INTO family_members (family_id, person_id) VALUES ($1, $2)`, [
    out['familyA'],
    guardian[0].id,
  ]);

  // S3-L01: Family B owns real Evidence rows so the wrong-Family SELECT can
  // distinguish "RLS hides existing data" from "the victim tables are empty".
  const { rows: subjectB } = await admin.query(
    `INSERT INTO persons (created_by_account_id) VALUES ($1) RETURNING id`,
    [out['accountB']]
  );
  out['subjectB'] = subjectB[0].id;
  await admin.query(`INSERT INTO family_members (family_id, person_id) VALUES ($1, $2)`, [
    out['familyB'],
    subjectB[0].id,
  ]);
  await admin.query(
    `INSERT INTO person_compliance_profiles
       (person_id, age_band, minor_mode, guardian_person_id, verified_source)
     VALUES ($1, 'MINOR_14_17', true, $2, 'GUARDIAN_RELAY')`,
    [subjectB[0].id, out['managerB']]
  );
  await admin.query(
    `INSERT INTO person_compliance_profiles
       (person_id, age_band, minor_mode, verified_source)
     VALUES ($1, 'ADULT', false, 'SELF_STATEMENT')`,
    [out['managerB']]
  );

  const { rows: victimMessage } = await admin.query(
    `INSERT INTO dialogue_messages
       (family_id, case_id, actor_account_id, source_person_id, content)
     VALUES ($1, $2, $3, $4, 't015 family B victim message') RETURNING id`,
    [out['familyB'], out['caseB'], out['accountB'], out['managerB']]
  );
  out['victimMessageB'] = victimMessage[0].id;
  const { rows: victimAssertion } = await admin.query(
    `INSERT INTO assertions
       (family_id, case_id, subject_person_id, source_kind, source_person_id,
        occurred_time_state, occurred_at, confirmation_status, kind, content)
     VALUES ($1, $2, $3, 'GUARDIAN_RELAY', $4, 'UNKNOWN', NULL, 'UNCONFIRMED',
             'STATEMENT', 't015 family B victim assertion')
     RETURNING id`,
    [out['familyB'], out['caseB'], subjectB[0].id, out['managerB']]
  );
  out['victimAssertionB'] = victimAssertion[0].id;
  const { rows: victimObservation } = await admin.query(
    `INSERT INTO observations
       (family_id, case_id, subject_person_id, source_kind, source_person_id,
        occurred_time_state, occurred_at, confirmation_status, observation_code,
        value_state, value_type, value_number, unit)
     VALUES ($1, $2, $3, 'GUARDIAN_OBSERVATION', $4, 'UNKNOWN', NULL, 'UNCONFIRMED',
             'sleep_hours', 'KNOWN', 'NUMBER', 8, 'hours')
     RETURNING id`,
    [out['familyB'], out['caseB'], subjectB[0].id, out['managerB']]
  );
  out['victimObservationB'] = victimObservation[0].id;

  return out as unknown as Fixture;
}

async function cleanup(admin: pg.Client) {
  try {
    await admin.query(
      `DELETE FROM assertions WHERE family_id IN (SELECT id FROM families WHERE display_name LIKE 't015%')`
    );
    await admin.query(
      `DELETE FROM observations WHERE family_id IN (SELECT id FROM families WHERE display_name LIKE 't015%')`
    );
    await admin.query(
      `DELETE FROM dialogue_messages WHERE family_id IN (SELECT id FROM families WHERE display_name LIKE 't015%')`
    );
    await admin.query(
      `DELETE FROM cases WHERE family_id IN (SELECT id FROM families WHERE display_name LIKE 't015%')`
    );
    await admin.query(
      `DELETE FROM person_compliance_profiles WHERE person_id IN (
         SELECT person_id FROM family_members WHERE family_id IN (
           SELECT id FROM families WHERE display_name LIKE 't015%'))`
    );
    await admin.query(
      `DELETE FROM family_members WHERE family_id IN (SELECT id FROM families WHERE display_name LIKE 't015%')`
    );
    await admin.query(`DELETE FROM families WHERE display_name LIKE 't015%'`);
    await admin.query(
      `DELETE FROM persons WHERE created_by_account_id IN (
         SELECT id FROM accounts WHERE wechat_openid LIKE 't015\\_%')`
    );
    await admin.query(`DELETE FROM accounts WHERE wechat_openid LIKE 't015\\_%'`);
  } catch {
    // best-effort cleanup
  }
}
