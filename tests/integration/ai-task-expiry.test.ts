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

import { openSink, Lifetime } from '../helpers/worker-heartbeat-receiver.js';
import { setTimeout as wait } from 'node:timers/promises';

function observedWorker(endpoint?:string, url=workerUrl, extra:NodeJS.ProcessEnv={}) {
  // The shared emitter extraction requires a real independent Bun source
  // entry as well as the existing Node-source / Node-bundle harness.
  const mode=process.env['WH1_TEST_CHILD_ENGINE'];
  if(mode!==undefined && (mode!=='bun'||process.env['WH1_TEST_BUNDLED_ENTRY'])) throw Error('WH1_ENTRY_FIXTURE_INVALID');
  const launched=Date.now(), child=spawn(mode==='bun'?'bun':process.execPath,[process.env['WH1_TEST_BUNDLED_ENTRY'] ?? 'apps/server/api/src/worker/ai-task-expiry.ts'],
    {env:{DATABASE_URL:url, ...(mode==='bun'?{PATH:process.env['PATH']}:{}), ...(endpoint?{XSY_WORKER_METRICS_ENDPOINT:endpoint}:{}), ...extra},
      stdio:['ignore','pipe','pipe'],timeout:40000});
  let out='',err='';child.stdout.on('data',b=>{out+=b});child.stderr.on('data',b=>{err+=b});
  const exit=once(child,'close');return {child,exit,launched,out:()=>out,err:()=>err};
}
it('WH1 snapshots belong to settled original PG cycles and replay cannot renew a killed process',async()=>{
  const sink=await openSink();const w=observedWorker(sink.endpoint);const life=new Lifetime(w.launched);
  try {
    await expect.poll(()=>sink.samples.length||sink.errors.length,{timeout:16000}).toBeGreaterThan(0);
    expect(sink.errors).toEqual([]);const s=sink.samples[0]!;
    expect(s.state).toBe(1);expect(s.failure).toBe(0);expect(s.success).toBeGreaterThanOrEqual(2);
    expect((w.out().match(/timed_out/g)??[]).length).toBeGreaterThanOrEqual(s.success);expect(s.last).toBeDefined();
    life.receive(s);expect(life.status(Date.now())).toBe('RECENT_SUCCESS');
    expect(life.status(Date.now(),false)).toBe('UNKNOWN');
    // True same-process packets, not invented PG success, drive the recovery.
    // Only the receiver's evaluation clock is virtual for exact boundaries.
    await expect.poll(()=>sink.samples.length,{timeout:16000}).toBeGreaterThan(1);
    const fresh=sink.samples[1]!;
    expect(fresh).toMatchObject({start:s.start,state:1,failure:0});
    expect(fresh.success).toBeGreaterThan(s.success);
    expect(fresh.last!).toBeGreaterThan(s.last!);
    expect((w.out().match(/timed_out/g)??[]).length).toBeGreaterThanOrEqual(fresh.success);
    const first={...s,received:s.observed+1,receivedMonotonic:0};
    const rolled=new Lifetime(s.start);rolled.receive(first);
    expect(rolled.status(s.observed+1,true,0)).toBe('RECENT_SUCCESS');
    expect(rolled.status(s.observed+20101,true,20100)).toBe('STALE');
    expect(rolled.status(s.observed+19501,true,20101)).toBe('STALE');
    rolled.receive({...first,received:s.observed+19502,receivedMonotonic:20102});
    expect(rolled.status(s.observed+19502,true,20102)).toBe('STALE');
    const withoutPriorRead=new Lifetime(s.start);withoutPriorRead.receive(first);
    expect(withoutPriorRead.status(s.observed+19501,true,20101)).toBe('STALE');
    const recover=new Lifetime(s.start);recover.receive(first);
    expect(recover.status(s.observed+1,true,0)).toBe('RECENT_SUCCESS');
    // Wall age can understate elapsed age even if the clock did not step
    // backwards between these two reads. A new genuine success restores health.
    expect(recover.status(fresh.observed,true,Math.max(20101,fresh.observed-s.observed))).toBe('STALE');
    const recoveryTick=Math.max(20101,fresh.observed-s.observed)+1;
    recover.receive({...fresh,received:fresh.observed+1,receivedMonotonic:recoveryTick});
    expect(recover.status(fresh.observed+1,true,recoveryTick)).toBe('RECENT_SUCCESS');
    const uncertain=new Lifetime(s.start);uncertain.receive(first);
    expect(uncertain.status(s.observed+901,true,900)).toBe('RECENT_SUCCESS');
    expect(uncertain.status(s.observed+301,true,901)).toBe('UNKNOWN');
    expect(uncertain.status(s.observed+902,true,902)).toBe('UNKNOWN');
    uncertain.receive({...fresh,received:fresh.observed+1,receivedMonotonic:recoveryTick});
    expect(uncertain.status(fresh.observed+1,true,recoveryTick)).toBe('RECENT_SUCCESS');
    // A repeated *real* packet cannot conceal a wall-clock rollback, whether
    // it established the previous high clock or itself arrived during rollback.
    // No status read at either intermediate receipt is needed for detection.
    const duplicateClock=(offset:number,mono:number)=>({...s,received:s.observed+offset,receivedMonotonic:mono});
    const dupA=new Lifetime(s.start);dupA.receive(duplicateClock(500,0));
    expect(dupA.status(s.observed+500,true,0)).toBe('RECENT_SUCCESS');
    dupA.receive(duplicateClock(1500,1000));
    expect(dupA.status(s.observed+900,true,1001)).toBe('UNKNOWN');
    expect(dupA.status(s.observed+1600,true,1701)).toBe('UNKNOWN');
    const dupB=new Lifetime(s.start);dupB.receive(duplicateClock(500,0));
    expect(dupB.status(s.observed+1500,true,1000)).toBe('RECENT_SUCCESS');
    dupB.receive(duplicateClock(900,1001));
    expect(dupB.status(s.observed+1600,true,1701)).toBe('UNKNOWN');
    const dupUnread=new Lifetime(s.start);dupUnread.receive(duplicateClock(500,0));
    dupUnread.receive(duplicateClock(1500,1000));dupUnread.receive(duplicateClock(900,1001));
    expect(dupUnread.status(s.observed+1600,true,1701)).toBe('UNKNOWN');
    for(const receiver of [dupA,dupB,dupUnread]) {
      // Even after clocks advance, an unchanged payload cannot requalify.
      receiver.receive(duplicateClock(1700,1801));
      expect(receiver.status(s.observed+1701,true,1802)).toBe('UNKNOWN');
      receiver.receive({...fresh,received:fresh.observed+1,receivedMonotonic:recoveryTick});
      expect(receiver.status(fresh.observed+1,true,recoveryTick)).toBe('RECENT_SUCCESS');
    }
    const noRenew=new Lifetime(s.start);noRenew.receive(duplicateClock(1,0));
    noRenew.receive(duplicateClock(19999,19998));
    expect(noRenew.status(s.observed+20001,true,20000)).toBe('STALE');
    w.child.kill('SIGKILL');expect(await w.exit).toEqual([null,'SIGKILL']);
    life.witnessedExit();expect(life.status(Date.now())).toBe('UNKNOWN');
    // A separate receiver missed this OS event: its stored packet must age out.
    const blind=new Lifetime(w.launched);blind.receive(s);
    const count=sink.samples.length;
    // Controlled, sequential fresh process (not inferred from a lower metric).
    const newWorker=observedWorker(sink.endpoint);const next=new Lifetime(newWorker.launched);
    expect(next.status(Date.now())).toBe('UNKNOWN');
    try {
      await expect.poll(()=>sink.samples.length,{timeout:16000}).toBeGreaterThan(count);
      const n=sink.samples[count]!;expect(n.start).toBeGreaterThan(s.start);
      next.receive(n);expect(next.status(Date.now())).toBe('RECENT_SUCCESS');
    }finally{newWorker.child.kill('SIGTERM');expect((await newWorker.exit)[0]).toBe(0);}
    const terminal=sink.samples.at(-1)!;expect(terminal.state).toBe(2);next.receive(terminal);
    next.receive({...sink.samples[count]!,received:Date.now(),receivedMonotonic:performance.now()});
    expect(next.status(Date.now())).toBe('STOPPED');expect(sink.errors).toEqual([]);
    // Really wait out the old killed lifetime. No synthesized clock is the
    // only evidence; the received time of a replay must never refresh health.
    await wait(Math.max(0,s.observed+20100-Date.now()));
    blind.receive({...s,received:Date.now(),receivedMonotonic:performance.now()});expect(blind.status(Date.now())).toBe('STALE');
    // A genuinely newer observation with the identical last PG completion can
    // refresh reception, but not the 30-second event freshness window.
    const age=new Lifetime(w.launched),at=s.last!+30000;
    age.receive({...s,observed:at,received:at,receivedMonotonic:0});expect(age.status(at,true,0)).toBe('RECENT_SUCCESS');
    expect(age.status(at+1,true,1)).toBe('STALE');
    // Wall earlier than the actual receipt is untrustworthy, not healthy.
    expect(age.status(at-1,true,2)).toBe('UNKNOWN');
    expect(age.status(at+2,true,3)).toBe('STALE');
    const conflicted=new Lifetime(w.launched);conflicted.receive(s);conflicted.receive(terminal);
    expect(conflicted.status(Date.now())).toBe('UNKNOWN');
    const future=new Lifetime(w.launched);future.receive({...s,observed:s.received+1000});expect(future.status(Date.now())).toBe('UNKNOWN');
    expect(sink.samples.filter(x=>x.start===s.start).every(x=>x.state===1)).toBe(true);
  }finally{if(w.child.exitCode===null&&w.child.signalCode===null)w.child.kill('SIGKILL');await sink.close();}
},42000);

it('WH1 preserves real in-flight PG settlement on SIGTERM; failed SQL is not a zero successful sweep',async()=>{
 const sink=await openSink();const lock=await h.admin.connect();await lock.query('BEGIN');
 const blocker=(await lock.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
 await lock.query('LOCK TABLE public.ai_runs IN ACCESS EXCLUSIVE MODE');
 const w=observedWorker(sink.endpoint);
 try{
   await expect.poll(async()=>(await h.admin.query("SELECT count(*)::int n FROM pg_stat_activity WHERE usename='xiaoshuyin_task_expiry' AND wait_event_type='Lock' AND $1=ANY(pg_blocking_pids(pid))",[blocker])).rows[0].n,{timeout:4500}).toBe(1);
   w.child.kill('SIGTERM');expect(sink.samples.length).toBe(0);expect(w.out()).toBe('');
 }finally{await lock.query('ROLLBACK');lock.release();}
 try{
   expect((await w.exit)[0]).toBe(0);expect(w.out().match(/timed_out/g)).toHaveLength(1);
   expect(sink.samples.at(-1)).toMatchObject({state:2,success:1,failure:0});
   const bad=observedWorker(sink.endpoint,process.env['DATABASE_URL']);
   expect((await bad.exit)[0]).toBe(1);expect(bad.err().trim()).toBe('TASK_EXPIRY_SWEEP_FAILED');
   expect(sink.samples.at(-1)).toMatchObject({state:3,success:0,failure:1});expect(sink.samples.at(-1)!.last).toBeUndefined();expect(sink.errors).toEqual([]);
 }finally{await sink.close();}
},18000);

it('WH1 unavailable transport, hanging ACK and disabled/ambient config cannot delay original worker or leak',async()=>{
 const sink=await openSink();
 try{
  for(const [endpoint,extra] of [[undefined,{}],[undefined,{XSY_A2001_WORKER_METRICS_ENDPOINT:sink.endpoint}],[sink.endpoint.replace('127.0.0.1','localhost'),{}],[sink.endpoint,{OTEL_EXPORTER_OTLP_HEADERS:'x-sentinel=SENTINEL_WH1'}]] as const) {
    const w=observedWorker(endpoint,workerUrl,extra);
    await expect.poll(()=>w.out(),{timeout:4500}).toContain('timed_out');w.child.kill('SIGTERM');
    expect((await w.exit)[0]).toBe(0);expect(sink.samples).toHaveLength(0);
  }
  sink.hang();
  const w=observedWorker(sink.endpoint);await expect.poll(()=>w.out(),{timeout:5000}).toContain('timed_out');
  const t=performance.now();w.child.kill('SIGTERM');expect((await w.exit)[0]).toBe(0);
  expect(performance.now()-t).toBeLessThanOrEqual(1500);expect(sink.samples).toHaveLength(1);
  await expect.poll(()=>sink.connections()).toBe(0);expect(sink.errors).toEqual([]);
  await sink.close();const disconnected=observedWorker(sink.endpoint);
  await expect.poll(()=>disconnected.out(),{timeout:5000}).toContain('timed_out');disconnected.child.kill('SIGTERM');
  expect((await disconnected.exit)[0]).toBe(0);expect(disconnected.err().trim()).toBe('');
 }finally{await sink.close().catch(()=>{});}
},20000);

it('WH1 a blocked second PG statement cannot advance the last success; graceful and failed terminals remain distinct',async()=>{
  const sink=await openSink();
  const endpoint=process.env['WH1_VERIFIED_COLLECTOR'] ?? sink.endpoint;
  if(!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/v1\/metrics$/.test(endpoint))throw Error('ONLY_ISOLATED_RECEIVER');
  const first=observedWorker(endpoint);let owned=false;
  const lock=await h.admin.connect();
  try {
    await expect.poll(()=>first.out(),{timeout:4500}).toContain('timed_out');
    const firstAt=Date.now();
    await lock.query('BEGIN'); owned=true;
    await lock.query('LOCK TABLE public.ai_runs IN ACCESS EXCLUSIVE MODE');
    const blocker=(await lock.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await expect.poll(async()=>(await h.admin.query("SELECT count(*)::int n FROM pg_stat_activity WHERE usename='xiaoshuyin_task_expiry' AND wait_event_type='Lock' AND $1=ANY(pg_blocking_pids(pid))",[blocker])).rows[0].n,{timeout:7800}).toBe(1);
    expect((await first.exit)[0]).toBe(1);expect(first.err().trim()).toBe('TASK_EXPIRY_SWEEP_FAILED');
    expect(first.out().match(/timed_out/g)).toHaveLength(1);
    if(endpoint===sink.endpoint) {
      expect(sink.errors).toEqual([]);const last=sink.samples.at(-1)!;
      expect(last).toMatchObject({state:3,success:1,failure:1});
      expect(last.last!).toBeLessThanOrEqual(firstAt);expect(last.last!).toBeGreaterThanOrEqual(first.launched);
      for(const sample of sink.samples) if(sample.success===1)expect(sample.last).toBe(last.last);
    }
  }finally{if(owned)await lock.query('ROLLBACK');lock.release();if(first.child.exitCode===null&&first.child.signalCode===null)first.child.kill('SIGKILL');}
  try{
    const good=observedWorker(endpoint);
    await expect.poll(()=>good.out(),{timeout:5000}).toContain('timed_out');good.child.kill('SIGTERM');expect((await good.exit)[0]).toBe(0);
    const fail=observedWorker(endpoint,process.env['DATABASE_URL']);
    expect((await fail.exit)[0]).toBe(1);expect(fail.err().trim()).toBe('TASK_EXPIRY_SWEEP_FAILED');
    if(endpoint===sink.endpoint){expect(sink.samples.at(-2)).toMatchObject({state:2,success:1,failure:0});
      expect(sink.samples.at(-1)).toMatchObject({state:3,success:0,failure:1});expect(sink.samples.at(-1)!.last).toBeUndefined();}
  }finally{await sink.close();}
},24000);

it('WH1 exporter is single-attempt; a genuine reserved run is settled once despite a retryable sink',async()=>{
  const sink=await openSink();sink.retryable();
  const {run}=await h.seedRun();
  const fence=(await transitionTaskRun(h.runtime,run,{kind:'CLAIM',claimMs:500}))!;
  expect(await transitionTaskRun(h.runtime,run,{kind:'RESERVE',fence,attempt:1,inputTokens:20,outputTokens:10,
    estimate:{amount:0.25,currency:'CNY',unit:'MICRO'}})).toMatchObject({attempts:1});
  await h.admin.query('SELECT pg_sleep(0.51)');
  const url=new URL(workerUrl);url.searchParams.set('application_name','SENTINEL_WH1');
  const w=observedWorker(sink.endpoint,url.href);
  try{
    await expect.poll(()=>w.out(),{timeout:5000}).toContain('abandoned: 1');
    w.child.kill('SIGTERM');expect((await w.exit)[0]).toBe(0);
    expect(sink.errors).toEqual([]);expect(sink.headers).toHaveLength(1);expect(sink.samples).toHaveLength(1);
    expect(sink.samples[0]).toMatchObject({success:1,failure:0,state:2});
    expect((await h.inspectRun(run.runId)).rows[0]).toMatchObject({status:'INTERRUPTED',outcome_reason:'ABANDONED',
      attempt_state:'UNKNOWN',attempt_count:1,reserved_input_tokens:20,reserved_output_tokens:10,messages:1});
    expect(await sweepExpiredTasks(service)).toEqual({timed_out:0,abandoned:0});
    expect((await h.admin.query("SELECT count(*)::int n FROM pg_stat_activity WHERE application_name='SENTINEL_WH1'")).rows[0].n).toBe(0);
  }finally{if(w.child.exitCode===null&&w.child.signalCode===null)w.child.kill('SIGKILL');await sink.close();}
},12000);
