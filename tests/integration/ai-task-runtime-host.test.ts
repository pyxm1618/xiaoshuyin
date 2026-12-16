import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { safetySchema } from '../../packages/domain/src/safety/index.js';
import { withTransactionClient } from '../../apps/server/api/src/db/tx.js';
import { enqueueA2001Run } from '../../apps/server/api/src/db/a2001-task-queue.js';
import { reconcileA2001Jobs } from '../../apps/server/api/src/worker/a2001-task.js';
import { createFamilyMemoryTestDatabase } from '../setup/family-memory-database.js';
import pg from 'pg';
import { afterAll, expect, it } from 'vitest';
import { createAdminPool } from '../setup/db.js';

const admin = createAdminPool();
const application = new pg.Pool({ connectionString: process.env.DATABASE_URL });
afterAll(async () => { await Promise.all([admin.end(), application.end()]); });

// TA-01. The admission receipt is not an authority endpoint. No positive
// decision or synthetic grant is installed by this suite.
it('keeps source-bound admission evidence private and denies application issuance', async () => {
  const { rows } = await admin.query(`
    SELECT relrowsecurity, relforcerowsecurity,
      has_any_column_privilege('xiaoshuyin_app', oid, 'SELECT,INSERT,UPDATE,REFERENCES') AS columns,
      has_table_privilege('xiaoshuyin_app', oid, 'DELETE,TRUNCATE,TRIGGER') AS commands,
      has_function_privilege('xiaoshuyin_app', 'app.guard_a2001_task_binding()', 'EXECUTE') AS guard
    FROM pg_class WHERE oid = 'app.a2001_task_bindings'::regclass`);
  expect(rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true,
    columns: false, commands: false, guard: false }]);
  await expect(application.query('SELECT run_id FROM app.a2001_task_bindings'))
    .rejects.toMatchObject({ code: '42501' });
  await expect(application.query('INSERT INTO app.a2001_task_bindings DEFAULT VALUES'))
    .rejects.toMatchObject({ code: '42501' });
});

it('keeps physical stop propagation independent of Run expiry and queue consumption', async () => {
  const { rows } = await admin.query(`
    SELECT c.confupdtype, c.confdeltype, c.convalidated,
      ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(num, pos)
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.num ORDER BY k.pos) AS source
    FROM pg_constraint c
    WHERE c.conrelid = 'app.a2001_task_bindings'::regclass AND c.contype = 'f'
      AND c.confrelid = 'public.dialogue_messages'::regclass`);
  expect(rows).toEqual([{ confupdtype: 'c', confdeltype: 'r', convalidated: true,
    source: ['message_id', 'family_id', 'case_id', 'rights_stopped'] }]);
});

it('isolates the one-shot queue and denies application reconciliation', async () => {
  const result = await admin.query(`
    SELECT q.policy, q.retry_limit, c.relrowsecurity,
      has_table_privilege('xiaoshuyin_app',c.oid,'SELECT,INSERT,UPDATE,DELETE') AS direct,
      has_function_privilege('xiaoshuyin_app','app.reconcile_a2001_jobs()','EXECUTE') AS reconcile
    FROM pgboss.queue q JOIN pg_class c ON c.relname=q.table_name AND c.relnamespace='pgboss'::regnamespace
    JOIN pg_inherits i ON i.inhrelid=c.oid AND i.inhparent='pgboss.job'::regclass
    WHERE q.name='a2001-task' AND q.partition`);
  expect(result.rows).toEqual([{ policy: 'exclusive', retry_limit: 0,
    relrowsecurity: true, direct: false, reconcile: false }]);
  await expect(application.query('SELECT app.reconcile_a2001_jobs()')).rejects.toMatchObject({ code: '42501' });
  await expect(admin.query('SELECT app.reconcile_a2001_jobs()')).rejects.toMatchObject({ code: '42501' });
});

it('rejects non-pointers before touching a transaction', async () => {
  const runId = '0194157b-1528-7f01-88fd-c55dd583c0ac';
  for (const invalid of [{ runId, messageId: runId }, { runId, text: 'untrusted' },
    { taskId: runId }, { runId: runId.toUpperCase() }, { runId: 'invalid' }]) {
    await expect(enqueueA2001Run(null as never, invalid)).rejects.toMatchObject({ name: 'ZodError' });
  }
});

it('rolls back the caller transaction when a valid pointer has no binding', async () => {
  const runId = randomUUID();
  const client = await admin.connect();
  try {
    const db = drizzle(client, { schema: safetySchema });
    await expect(db.transaction(async tx => {
      await tx.execute(sql`CREATE TEMP TABLE a2001_rollback_probe (id uuid)`);
      await enqueueA2001Run(tx, { runId });
    })).rejects.toMatchObject({ cause: { code: '23503', constraint: 'a2001_pointer_binding' } });
    expect((await client.query("SELECT to_regclass('pg_temp.a2001_rollback_probe') AS probe")).rows)
      .toEqual([{ probe: null }]);
  } finally {
    client.release();
  }
  expect((await admin.query("SELECT id FROM pgboss.job WHERE name='a2001-task' AND id=$1", [runId])).rows).toEqual([]);
});

it('requires a separately registered login on each reconciliation pass', async () => {
  const dispose = await createFamilyMemoryTestDatabase();
  const isolated = createAdminPool();
  const url = new URL(process.env['TEST_ADMIN_DATABASE_URL']!);
  url.username = 'xiaoshuyin_a2001_worker';
  url.password = randomUUID();
  const worker = new pg.Pool({ connectionString: url.toString() });
  let created = false;
  try {
    await isolated.query(`CREATE ROLE xiaoshuyin_a2001_worker LOGIN NOINHERIT PASSWORD '${url.password}'`);
    created = true;
    await isolated.query(`
      GRANT USAGE ON SCHEMA app TO xiaoshuyin_a2001_worker;
      GRANT EXECUTE ON FUNCTION app.reconcile_a2001_jobs() TO xiaoshuyin_a2001_worker`);
    await expect(reconcileA2001Jobs(worker)).rejects.toMatchObject({ code: '42501' });
    await isolated.query("INSERT INTO app.a2001_reconciliation_workers VALUES ('xiaoshuyin_a2001_worker'::regrole)");
    await expect(worker.query('SELECT id FROM pgboss.job')).rejects.toMatchObject({ code: '42501' });
    await expect(worker.query('SELECT id FROM public.ai_runs')).rejects.toMatchObject({ code: '42501' });
    await expect(reconcileA2001Jobs(worker)).resolves.toBe(0);
    await isolated.query("DELETE FROM app.a2001_reconciliation_workers WHERE login_oid='xiaoshuyin_a2001_worker'::regrole");
    await expect(reconcileA2001Jobs(worker)).rejects.toMatchObject({ code: '42501' });
  } finally {
    await worker.end();
    await isolated.end();
    await dispose();
    if (created) await admin.query('DROP ROLE xiaoshuyin_a2001_worker');
  }
}, 150000);

it('uses the active 030 PoolClient without committing or replacing the caller transaction', async () => {
  const client = await admin.connect();
  const runId = randomUUID();
  try {
    await expect(enqueueA2001Run(client, { runId })).rejects.toThrow('A2001_ACTIVE_TRANSACTION_REQUIRED');
    await client.query('BEGIN');
    await client.query('CREATE TEMP TABLE a2001_client_probe (id uuid)');
    // An exact pointer must pass its CHECK and reach the unissued binding FK.
    await expect(enqueueA2001Run(client, { runId })).rejects.toMatchObject({
      cause: { code: '23503', constraint: 'a2001_pointer_binding' },
    });
    await expect(client.query('SELECT 1')).rejects.toMatchObject({ code: '25P02' });
    await client.query('ROLLBACK');
    expect((await client.query("SELECT to_regclass('pg_temp.a2001_client_probe') AS probe")).rows)
      .toEqual([{ probe: null }]);
  } finally {
    if (client.getTransactionStatus() !== 'I') await client.query('ROLLBACK');
    client.release();
  }
  expect((await admin.query("SELECT id FROM pgboss.job WHERE name='a2001-task' AND id=$1", [runId])).rows).toEqual([]);
});

it('rejects extra payload, source lineage and retry state at the partition before checking a binding', async () => {
  const runId = randomUUID();
  for (const extra of [
    { data: { runId, messageId: randomUUID() } },
    { singleton_key: randomUUID() },
    { retry_limit: 1 },
    { retry_count: 1 },
    { source_root_id: randomUUID() },
    { source_retry_count: 1 },
    { source_created_on: new Date().toISOString() },
  ]) {
    const job = { id: runId, data: { runId }, singleton_key: runId, retry_limit: 0, retry_count: 0, ...extra };
    await expect(admin.query(`INSERT INTO pgboss.job
      (name,policy,id,data,singleton_key,retry_limit,retry_count,source_root_id,source_retry_count,source_created_on)
      SELECT 'a2001-task','exclusive',id,data,singleton_key,retry_limit,retry_count,source_root_id,source_retry_count,source_created_on
      FROM jsonb_populate_record(NULL::pgboss.job,$1::jsonb)`, [job]), JSON.stringify(Object.keys(extra)))
      .rejects.toMatchObject({ code: '23514', constraint: 'a2001_pointer_exact' });
  }
});

it('gives the original application client no queue authority through the adapter', async () => {
  const runId = randomUUID();
  await expect(withTransactionClient(application, async client => {
    expect((await client.query("SELECT name FROM pgboss.queue WHERE name='a2001-task'")).rows).toEqual([]);
    await enqueueA2001Run(client, { runId });
  })).rejects.toMatchObject({ code: 'PGBOSS_QUEUE_NOT_FOUND' });
  expect((await admin.query("SELECT id FROM pgboss.job WHERE name='a2001-task' AND id=$1", [runId])).rows).toEqual([]);
});
