import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { sweepExpiredTasks } from '../../apps/server/api/src/worker/ai-task-expiry.js';
import { transitionTaskRun } from '../../apps/server/api/src/ai/task-runtime/run-store.js';
import { buildHarness } from '../helpers/task-runtime-sdk-harness.js';

import { createFamilyMemoryTestDatabase } from '../setup/family-memory-database.js';

// The sweep covers the entire database, so never share a G1 database with other suites.
let dispose: (() => Promise<void>) | undefined;
let h: Awaited<ReturnType<typeof buildHarness>>;
let service: pg.Pool;
let workerUrl: string;
let installed = false;
beforeAll(async () => {
  dispose = await createFamilyMemoryTestDatabase();
  h = await buildHarness('s31-expiry');
  const url = new URL(process.env['TEST_ADMIN_DATABASE_URL']!);
  url.username = 'xiaoshuyin_task_expiry';
  url.password = randomUUID();
  workerUrl = url.toString();
  await h.admin.query(`CREATE ROLE xiaoshuyin_task_expiry LOGIN NOINHERIT PASSWORD '${url.password}'`);
  installed = true;
  await h.admin.query('GRANT USAGE ON SCHEMA task_expiry TO xiaoshuyin_task_expiry; GRANT EXECUTE ON FUNCTION task_expiry.sweep(integer) TO xiaoshuyin_task_expiry');
  service = new pg.Pool({ connectionString: workerUrl });
}, 150000);
afterAll(async () => {
  await service?.end();
  if (installed) await h.admin.query('REVOKE EXECUTE ON FUNCTION task_expiry.sweep(integer) FROM xiaoshuyin_task_expiry; REVOKE USAGE ON SCHEMA task_expiry FROM xiaoshuyin_task_expiry; DROP ROLE xiaoshuyin_task_expiry');
  await h?.close();
  await dispose?.();
});

it('restricts recovery to the isolated login and bounded sweeps', async () => {
  const migrator = new pg.Pool({ connectionString: process.env['MIGRATION_DATABASE_URL'] });
  try {
    await expect(migrator.query('SELECT * FROM task_expiry.sweep(1)')).rejects.toMatchObject({ code: '42501' });
  } finally {
    await migrator.end();
  }
  await expect(h.runtime.query('SELECT * FROM task_expiry.sweep(1)')).rejects.toMatchObject({ code: '42501' });
  await expect(service.query('SELECT id FROM public.ai_runs')).rejects.toMatchObject({ code: '42501' });
  await expect(service.query('SELECT * FROM task_expiry.sweep(33)')).rejects.toMatchObject({ code: '22023' });
});

it('skips locked rows and does not expire an unreserved claim before deadline', async () => {
  const live = await h.seedRun();
  await transitionTaskRun(h.runtime, live.run, { kind: 'CLAIM', claimMs: 1 });
  const due = await h.seedRun({ deadlineMs: 1 });
  const lock = await h.admin.connect();
  try {
    await lock.query('BEGIN');
    await lock.query('SELECT id FROM ai_runs WHERE id=$1 FOR UPDATE', [due.run.runId]);
    await lock.query('SELECT pg_sleep(0.01)');
    expect(await sweepExpiredTasks(service)).toEqual({ timed_out: 0, abandoned: 0 });
  } finally {
    await lock.query('ROLLBACK');
    lock.release();
  }
  const peers = await Promise.all([sweepExpiredTasks(service), sweepExpiredTasks(service)]);
  expect(peers.map(row => row.timed_out).sort()).toEqual([0, 1]);
  expect((await h.inspectRun(due.run.runId)).rows[0]).toMatchObject({ status: 'FAILED', error_code: 'TIMEOUT' });
  expect((await h.inspectRun(live.run.runId)).rows[0].status).toBe('PROCESSING');
});

it('starts independently and settles an expired reservation without any read request', async () => {
  const { run } = await h.seedRun();
  const fence = (await transitionTaskRun(h.runtime, run, { kind: 'CLAIM', claimMs: 500 }))!;
  expect(await transitionTaskRun(h.runtime, run, {
    kind: 'RESERVE', fence, attempt: 1, inputTokens: 20, outputTokens: 10,
    estimate: { amount: 0.25, currency: 'CNY', unit: 'MICRO' },
  })).toMatchObject({ attempts: 1 });
  await h.admin.query('SELECT pg_sleep(0.51)');
  const child = spawn(process.execPath, ['apps/server/api/src/worker/ai-task-expiry.ts'], {
    env: { DATABASE_URL: workerUrl }, stdio: ['ignore', 'pipe', 'inherit'], timeout: 12000,
  });
  const exit = once(child, 'exit');
  try {
    const first = await Promise.race([once(child.stdout, 'data'), exit]);
    expect(String(first[0])).toContain('abandoned: 1');
  } finally {
    child.kill('SIGTERM');
    expect((await exit)[0]).toBe(0);
  }
  expect((await h.inspectRun(run.runId)).rows[0]).toMatchObject({
    status: 'INTERRUPTED', outcome_reason: 'ABANDONED', attempt_state: 'UNKNOWN',
    attempt_count: 1, reserved_input_tokens: 20, reserved_output_tokens: 10, messages: 1,
  });
  expect(await sweepExpiredTasks(service)).toEqual({ timed_out: 0, abandoned: 0 });
}, 20000);

it('rolls back the entire batch and gives the deadline precedence over an expired reservation', async () => {
  const first = await h.seedRun({ deadlineMs: 1 });
  const { run } = await h.seedRun({ deadlineMs: 800 });
  const fence = (await transitionTaskRun(h.runtime, run, { kind: 'CLAIM', claimMs: 500 }))!;
  expect(await transitionTaskRun(h.runtime, run, {
    kind: 'RESERVE', fence, attempt: 1, inputTokens: 20, outputTokens: 10,
    estimate: { amount: 0.25, currency: 'CNY', unit: 'MICRO' },
  })).toMatchObject({ attempts: 1 });
  await h.admin.query('SELECT pg_sleep(0.81)');
  await h.admin.query(`CREATE FUNCTION public.reject_second_expiry() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'TEST_ROLLBACK'; END $$;
    CREATE TRIGGER reject_second_expiry BEFORE UPDATE ON ai_runs FOR EACH ROW
    WHEN (OLD.id = '${run.runId}'::uuid) EXECUTE FUNCTION public.reject_second_expiry()`);
  try {
    await expect(sweepExpiredTasks(service)).rejects.toThrow('TEST_ROLLBACK');
    expect((await h.inspectRun(first.run.runId)).rows[0].status).toBe('PROCESSING');
  } finally {
    await h.admin.query('DROP TRIGGER reject_second_expiry ON ai_runs; DROP FUNCTION public.reject_second_expiry()');
  }
  expect((await service.query('SELECT * FROM task_expiry.sweep(1)')).rows).toEqual([{ timed_out: 1, abandoned: 0 }]);
  expect((await h.inspectRun(first.run.runId)).rows[0].error_code).toBe('TIMEOUT');
  expect(await sweepExpiredTasks(service)).toEqual({ timed_out: 1, abandoned: 0 });
  expect((await h.inspectRun(run.runId)).rows[0]).toMatchObject({
    status: 'FAILED', error_code: 'TIMEOUT', attempt_state: 'UNKNOWN', attempt_count: 1,
  });
});

it('denies unrelated and privileged logins, including inherited access, with FORCE RLS active', async () => {
  const { rows } = await h.admin.query(`SELECT relrowsecurity, relforcerowsecurity,
    has_table_privilege('xiaoshuyin_task_expiry',oid,'SELECT,UPDATE,INSERT,DELETE') AS direct
    FROM pg_class WHERE oid='public.ai_runs'::regclass`);
  expect(rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true, direct: false }]);
  const role = 'peer_' + randomUUID().replaceAll('-', '');
  const url = new URL(workerUrl);
  url.username = role;
  url.password = randomUUID();
  await h.admin.query(`CREATE ROLE "${role}" LOGIN NOINHERIT PASSWORD '${url.password}'`);
  const peer = new pg.Pool({ connectionString: url.toString() });
  try {
    await expect(sweepExpiredTasks(peer)).rejects.toMatchObject({ code: '42501' });
    await h.admin.query(`GRANT "${role}" TO xiaoshuyin_task_expiry`);
    await expect(sweepExpiredTasks(service)).rejects.toThrow('EXPIRY_ROLE_REQUIRED');
    await h.admin.query(`REVOKE "${role}" FROM xiaoshuyin_task_expiry`);
    await h.admin.query('ALTER ROLE xiaoshuyin_task_expiry INHERIT');
    await expect(sweepExpiredTasks(service)).rejects.toThrow('EXPIRY_ROLE_REQUIRED');
  } finally {
    await peer.end();
    await h.admin.query(`ALTER ROLE xiaoshuyin_task_expiry NOINHERIT; DROP ROLE "${role}"`);
  }
});

it('recovers a dead execution process on the next tick without a second attempt', async () => {
  const { run } = await h.seedRun();
  const worker = spawn(process.execPath, ['apps/server/api/src/worker/ai-task-expiry.ts'], {
    env: { DATABASE_URL: workerUrl }, stdio: ['ignore', 'pipe', 'inherit'], timeout: 18000,
  });
  const exit = once(worker, 'exit');
  try {
    expect(String((await Promise.race([once(worker.stdout, 'data'), exit]))[0])).toContain('abandoned: 0');
    const executor = spawn('bun', ['-e', `
      import pg from 'pg';
      import { transitionTaskRun } from './apps/server/api/src/ai/task-runtime/run-store.ts';
      const pool = new pg.Pool({connectionString: process.env.DATABASE_URL});
      const run = JSON.parse(process.env.SYNTHETIC_RUN);
      const fence = await transitionTaskRun(pool, run, {kind:'CLAIM', claimMs:2000});
      const reserved = await transitionTaskRun(pool, run, {
        kind:'RESERVE', fence, attempt:1, inputTokens:20, outputTokens:10,
        estimate:{amount:0.25,currency:'CNY',unit:'MICRO'}
      });
      if (reserved?.attempts !== 1) process.exit(2);
      console.log('RESERVED');
      await Bun.sleep(15000);
    `], { env: { PATH: process.env.PATH, DATABASE_URL: process.env.DATABASE_URL,
      SYNTHETIC_RUN: JSON.stringify(run) }, stdio: ['ignore', 'pipe', 'ignore'], timeout: 16000 });
    const stopped = once(executor, 'exit');
    try {
      expect(String((await Promise.race([once(executor.stdout, 'data'), stopped]))[0])).toContain('RESERVED');
      expect((await h.inspectRun(run.runId)).rows[0].attempt_state).toBe('RESERVED');
    } finally {
      executor.kill('SIGKILL');
      await stopped;
    }
    await expect.poll(async () => (await h.inspectRun(run.runId)).rows[0], { timeout: 12000 })
      .toMatchObject({ status: 'INTERRUPTED', outcome_reason: 'ABANDONED', send_state: 'UNKNOWN',
        started_at: null, attempt_count: 1, attempt_state: 'UNKNOWN' });
    expect(await transitionTaskRun(h.runtime, run, { kind: 'CLAIM', claimMs: 1000 })).toBeNull();
  } finally {
    worker.kill('SIGTERM');
    expect((await exit)[0]).toBe(0);
  }
}, 25000);

it('waits for an in-flight sweep on shutdown and exits nonzero on database failure', async () => {
  const lock = await h.admin.connect();
  await lock.query('BEGIN');
  const blocker = (await lock.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
  await lock.query('LOCK TABLE public.ai_runs IN ACCESS EXCLUSIVE MODE');
  const child = spawn(process.execPath, ['apps/server/api/src/worker/ai-task-expiry.ts'], {
    env: { DATABASE_URL: workerUrl }, stdio: ['ignore', 'pipe', 'inherit'], timeout: 12000,
  });
  const exited = once(child, 'exit');
  const output: string[] = [];
  child.stdout.on('data', chunk => output.push(String(chunk)));
  try {
    await expect.poll(async () => (await h.admin.query(`SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE usename='xiaoshuyin_task_expiry' AND wait_event_type='Lock'
        AND $1=ANY(pg_blocking_pids(pid))`, [blocker])).rows[0].n, { timeout: 3000 }).toBe(1);
    child.kill('SIGTERM');
  } finally {
    await lock.query('ROLLBACK');
    lock.release();
  }
  expect((await exited)[0]).toBe(0);
  expect(output.join('').match(/timed_out/g)).toHaveLength(1);
  const failed = spawn(process.execPath, ['apps/server/api/src/worker/ai-task-expiry.ts'], {
    env: { DATABASE_URL: process.env.DATABASE_URL }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 10000,
  });
  let error = '';
  failed.stderr.on('data', chunk => { error += String(chunk); });
  expect((await once(failed, 'close'))[0]).toBe(1);
  expect(error.trim()).toBe('TASK_EXPIRY_SWEEP_FAILED');
}, 20000);
