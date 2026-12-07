import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { enqueueCaregiverFollowup } from '../../apps/server/api/src/db/caregiver-followup-queue.js';
import { withDrizzleRlsTransaction } from '../../apps/server/api/src/db/drizzle-tx.js';
import { afterAll, describe, expect, it } from 'vitest';
import { createAdminPool } from '../setup/db.js';

const admin = createAdminPool();
const queue = 'caregiver-followup';

afterAll(async () => {
  await admin.end();
});

describe('Phase 4 pg-boss producer installation', () => {
  it('provisions the pinned schema and exact dedicated caregiver queue', async () => {
    const { rows } = await admin.query(
      `SELECT version.version, queue.name, queue.policy, queue.partition, queue.notify
         FROM pgboss.version CROSS JOIN pgboss.queue
        WHERE queue.name = $1`,
      [queue],
    );
    expect(rows).toEqual([{
      version: 48, name: queue, policy: 'exclusive', partition: true, notify: false,
    }]);
  });

  it('allows the application to enqueue on the dedicated partition without worker privileges', async () => {
    const { rows } = await admin.query(
      `SELECT
         has_schema_privilege('xiaoshuyin_app', 'pgboss', 'USAGE') AS schema_usage,
         has_schema_privilege('xiaoshuyin_app', 'pgboss', 'CREATE') AS schema_create,
         has_table_privilege('xiaoshuyin_app', 'pgboss.queue', 'UPDATE') AS queue_write,
         has_any_column_privilege('xiaoshuyin_app', 'pgboss.job', 'INSERT') AS parent_insert,
         has_any_column_privilege('xiaoshuyin_app', 'pgboss.job_common', 'INSERT') AS common_insert,
         has_any_column_privilege('xiaoshuyin_app', job.oid, 'INSERT') AS partition_insert,
         has_any_column_privilege('xiaoshuyin_app', job.oid, 'UPDATE') AS partition_update,
         has_table_privilege('xiaoshuyin_app', job.oid, 'DELETE') AS partition_delete,
         has_column_privilege('xiaoshuyin_app', job.oid, 'id', 'SELECT') AS returns_id,
         has_column_privilege('xiaoshuyin_app', job.oid, 'data', 'SELECT') AS reads_payload,
         has_column_privilege('xiaoshuyin_app', job.oid, 'state', 'INSERT') AS sets_job_state,
         job.relrowsecurity AS partition_rls,
         has_function_privilege('xiaoshuyin_app','pgboss.create_queue(text,jsonb)','EXECUTE') AS creates_queue
       FROM pgboss.queue AS queue
       JOIN pg_class AS job ON job.oid = to_regclass('pgboss.' || queue.table_name)
       WHERE queue.name = $1`,
      [queue],
    );
    expect(rows).toEqual([{
      schema_usage: true, schema_create: false, queue_write: false, parent_insert: false,
      common_insert: false, partition_insert: true, partition_update: false, partition_delete: false,
      returns_id: true, reads_payload: false, sets_job_state: false, partition_rls: true,
      creates_queue: false,
    }]);
  });

  it('commits and rolls back the producer job with the caller transaction and deduplicates the exact revision', async () => {
    const app = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 2000 });
    try {
      const { rows: [account] } = await admin.query(
        "INSERT INTO accounts (wechat_openid) VALUES ('queue-producer-' || uuidv7()) RETURNING id",
      );
      const { rows: [person] } = await admin.query(
        'INSERT INTO persons (account_id,created_by_account_id) VALUES ($1,$1) RETURNING id', [account.id],
      );
      const { rows: [family] } = await admin.query(
        'INSERT INTO families (created_by_person_id) VALUES ($1) RETURNING id', [person.id],
      );
      await admin.query('INSERT INTO family_members (family_id,person_id) VALUES ($1,$2)', [family.id, person.id]);
      const scope = { accountId: account.id, personId: person.id, familyId: family.id, purpose: 'FAMILY_MANAGEMENT' };
      await app.query('CREATE TEMP TABLE queue_transaction_probe (id uuid PRIMARY KEY)');
      const { rows: [clock] } = await admin.query("SELECT clock_timestamp() + interval '1 day' AS due_at");
      const scheduled = { scheduleId: randomUUID(), scheduleRevision: 1, dueAt: clock.due_at };
      const rolledBack = { ...scheduled, scheduleId: randomUUID() };

      const jobId = await withDrizzleRlsTransaction(app, scope, async (tx, client) => {
        await client.query('INSERT INTO queue_transaction_probe VALUES ($1)', [scheduled.scheduleId]);
        return enqueueCaregiverFollowup(tx, scheduled);
      });
      expect(jobId).toBeTruthy();
      await expect(withDrizzleRlsTransaction(app, scope, tx => enqueueCaregiverFollowup(tx, scheduled)))
        .resolves.toBeNull();
      await expect(withDrizzleRlsTransaction(app, scope, async (tx, client) => {
        await client.query('INSERT INTO queue_transaction_probe VALUES ($1)', [rolledBack.scheduleId]);
        expect(await enqueueCaregiverFollowup(tx, rolledBack)).toBeTruthy();
        throw new Error('Force caller rollback after enqueue');
      })).rejects.toThrow('Force caller rollback after enqueue');

      expect((await app.query('SELECT id FROM queue_transaction_probe')).rows)
        .toEqual([{ id: scheduled.scheduleId }]);
      const { rows } = await admin.query(
        `SELECT id, data, singleton_key, start_after FROM pgboss.job
         WHERE name=$1 AND data->>'scheduleId'=ANY($2::text[])`,
        [queue, [scheduled.scheduleId, rolledBack.scheduleId]],
      );
      expect(rows).toEqual([{
        id: jobId, data: { scheduleId: scheduled.scheduleId, scheduleRevision: scheduled.scheduleRevision },
        singleton_key: scheduled.scheduleId + ':' + scheduled.scheduleRevision, start_after: scheduled.dueAt,
      }]);
    } finally {
      await app.end();
    }
  });

  it('preserves a database UTC microsecond instant through enqueue, deduplication and caller rollback', async () => {
    const app = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 2000 });
    try {
      const { rows: [account] } = await admin.query("INSERT INTO accounts (wechat_openid) VALUES ('queue-microsecond-' || uuidv7()) RETURNING id");
      const { rows: [person] } = await admin.query('INSERT INTO persons (account_id,created_by_account_id) VALUES ($1,$1) RETURNING id', [account.id]);
      const { rows: [family] } = await admin.query('INSERT INTO families (created_by_person_id) VALUES ($1) RETURNING id', [person.id]);
      await admin.query('INSERT INTO family_members (family_id,person_id) VALUES ($1,$2)', [family.id, person.id]);
      const scope = { accountId: account.id, personId: person.id, familyId: family.id, purpose: 'FAMILY_MANAGEMENT' };
      const { rows: [clock] } = await admin.query(`SELECT to_char((date_trunc('second',clock_timestamp())
        + interval '1 day 0.106456 seconds') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS due_at`);
      const scheduled = { scheduleId: randomUUID(), scheduleRevision: 1, dueAt: clock.due_at as string };
      const rolledBack = { ...scheduled, scheduleId: randomUUID() };
      const jobId = await withDrizzleRlsTransaction(app, scope, tx => enqueueCaregiverFollowup(tx, scheduled));
      expect(jobId).toBeTruthy();
      await expect(withDrizzleRlsTransaction(app, scope, tx => enqueueCaregiverFollowup(tx, scheduled))).resolves.toBeNull();
      await expect(withDrizzleRlsTransaction(app, scope, async tx => {
        expect(await enqueueCaregiverFollowup(tx, rolledBack)).toBeTruthy();
        throw new Error('Force precise producer rollback');
      })).rejects.toThrow('Force precise producer rollback');
      const { rows } = await admin.query(`SELECT id,data,singleton_key,start_after=$3::timestamptz AS exact_instant,
        to_char(start_after AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS exact_utc
        FROM pgboss.job WHERE name=$1 AND data->>'scheduleId'=ANY($2::text[])`,
      [queue, [scheduled.scheduleId, rolledBack.scheduleId], scheduled.dueAt]);
      expect(rows).toEqual([{ id: jobId, data: { scheduleId: scheduled.scheduleId, scheduleRevision: 1 },
        singleton_key: scheduled.scheduleId + ':1', exact_instant: true, exact_utc: scheduled.dueAt }]);
    } finally {
      await app.end();
    }
  });

  it.each(['', '1 day', '2026-02-30T09:37:59.106456Z', '2026-12-15T09:37:60.106456Z', '2026-12-15T09:37:59.106456z',
    '2026-12-15T09:37:59.106456+00:00', '2026-12-15T09:37:59.106456Z '])(
    'rejects a noncanonical or invalid internal UTC producer instant before opening a queue adapter: %s', async dueAt => {
      const tx = {} as Parameters<typeof enqueueCaregiverFollowup>[0];
      await expect(enqueueCaregiverFollowup(tx, { scheduleId: randomUUID(), scheduleRevision: 1, dueAt }))
        .rejects.toThrow(RangeError);
    });
});
