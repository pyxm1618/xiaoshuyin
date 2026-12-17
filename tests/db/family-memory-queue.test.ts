import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { createAdminPool } from '../setup/db.js';
import { createFamilyMemoryTestDatabase } from '../setup/family-memory-database.js';

import { authorizeFamilyMemoryA1001Producer } from '../support/family-memory-technical-scope.js';

const queue = 'family-memory-a1001';
let admin: pg.Pool;
let closeDatabase: () => Promise<void>;

beforeAll(async () => {
  closeDatabase = await createFamilyMemoryTestDatabase();
  admin = createAdminPool();
}, 120_000);

afterAll(async () => {
  await admin?.end();
  await closeDatabase?.();
});

describe('A1001 Memory queue installation', () => {
  it('provisions a dedicated queue and leaves its partition inaccessible to the default producer', async () => {
    const { rows } = await admin.query(
      `SELECT q.partition, q.notify, j.relrowsecurity AS rls,
              has_any_column_privilege('xiaoshuyin_app', j.oid, 'INSERT') AS insert,
              has_any_column_privilege('xiaoshuyin_app', j.oid, 'SELECT') AS read,
              has_any_column_privilege('xiaoshuyin_app', j.oid, 'UPDATE') AS update,
              has_table_privilege('xiaoshuyin_app', j.oid, 'DELETE') AS delete
         FROM pgboss.queue q JOIN pg_class j ON j.oid = to_regclass('pgboss.' || q.table_name)
        WHERE q.name = $1`,
      [queue],
    );
    expect(rows).toEqual([{ partition: true, notify: false, rls: true, insert: false, read: false, update: false, delete: false }]);
  });

  it('grants only the isolated partition INSERT and RETURNING id, with no caller-supplied job outside scope', async () => {
    await authorizeFamilyMemoryA1001Producer(admin, {
      familyId: randomUUID(), caseId: randomUUID(), actorAccountId: randomUUID(),
      reporterPersonId: randomUUID(), targetPersonId: randomUUID(),
    });
    const { rows: [partition] } = await admin.query<{ table_name: string }>(
      'SELECT table_name FROM pgboss.queue WHERE name = $1', [queue],
    );
    expect(partition?.table_name).toMatch(/^j[0-9a-f]{56}$/);
    const table = `pgboss."${partition!.table_name}"`;
    const { rows: [privileges] } = await admin.query(
      `SELECT
        has_column_privilege('xiaoshuyin_app', $1, 'id', 'SELECT') AS read_id,
        has_column_privilege('xiaoshuyin_app', $1, 'data', 'SELECT') AS read_payload,
        has_column_privilege('xiaoshuyin_app', $1, 'data', 'INSERT') AS insert_payload,
        has_column_privilege('xiaoshuyin_app', $1, 'state', 'INSERT') AS set_state,
        has_any_column_privilege('xiaoshuyin_app', $1, 'UPDATE') AS update,
        has_table_privilege('xiaoshuyin_app', $1, 'DELETE') AS delete,
        has_any_column_privilege('xiaoshuyin_app', 'pgboss.job_common', 'INSERT') AS common_insert,
        has_table_privilege('xiaoshuyin_app', 'pgboss.queue', 'UPDATE') AS queue_update,
        has_function_privilege('xiaoshuyin_app', 'pgboss.create_queue(text,jsonb)', 'EXECUTE') AS create_queue,
        has_table_privilege('xiaoshuyin_app', 'app.family_memory_a1001_technical_scopes', 'INSERT') AS self_authorize,
        has_any_column_privilege('xiaoshuyin_app', 'public.derived_memories', 'UPDATE') AS memory_update`,
      [table],
    );
    expect(privileges).toEqual({
      read_id: true, read_payload: false, insert_payload: true, set_state: false,
      update: false, delete: false, common_insert: false, queue_update: false,
      create_queue: false, self_authorize: false, memory_update: false,
    });

    const app = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
    try {
      await expect(app.query(`SELECT data FROM ${table}`)).rejects.toMatchObject({ code: '42501' });
      await expect(app.query(`INSERT INTO ${table} (name, data, singleton_key, policy)
        VALUES ($1, $2::jsonb, $3, 'exclusive')`,
      [queue, JSON.stringify({ kind: 'EXTRACT', eventId: randomUUID(), assertionId: randomUUID() }), 'foreign'])
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      await app.end();
    }
  });

});

it('keeps the dedicated cleanup authority and command private', async () => {
  const { rows } = await admin.query(`
    SELECT has_any_column_privilege('xiaoshuyin_app',
      'app.family_memory_cleanup_grants','SELECT,INSERT,UPDATE') AS access,
      has_function_privilege('xiaoshuyin_app',
      'app.cleanup_family_memory_a1001(uuid,integer)','EXECUTE') AS execute`);
  expect(rows).toEqual([{ access: false, execute: false }]);
});

it('leaves the synthetic attempt boundary unseeded and unavailable to app and expiry', async () => {
  expect((await admin.query(`
    SELECT count(*)::int AS grants,
      has_table_privilege('xiaoshuyin_app','app.family_memory_attempt_grants','SELECT') AS readable,
      has_function_privilege('xiaoshuyin_app','app.install_family_memory_attempt_worker(regrole)','EXECUTE') AS install,
      EXISTS (SELECT FROM pg_roles WHERE rolname='xiaoshuyin_task_expiry' AND
        has_function_privilege(oid,'app.reserve_family_memory_attempt()','EXECUTE')) AS expiry
    FROM app.family_memory_attempt_grants`)).rows).toEqual([{ grants: 0, readable: false, install: false, expiry: false }]);
});
