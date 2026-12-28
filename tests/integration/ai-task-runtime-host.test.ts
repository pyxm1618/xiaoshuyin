import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { decodeA2001, Lifetime, openA2001Sink, type Snapshot } from '../helpers/worker-heartbeat-receiver.js';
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

// WH2: actual independently supervised 102 reconciliation process. No permit,
// Run, queue-pointer, model, or positive-admission fixture is manufactured.
const a2001ReconcileSQL = 'SELECT app.reconcile_a2001_jobs() AS settled';
const a2001WorkerEntry = 'apps/server/api/src/worker/a2001-task.ts';
async function wh2Until<T>(read: () => T | Promise<T>, predicate: (value:T) => boolean, timeout=18000): Promise<T> {
  const end=performance.now()+timeout;
  do {
    const result=await read();
    if(predicate(result)) return result;
    await wait(40);
  } while(performance.now()<end);
  throw Error('WH2_REAL_EVIDENCE_TIMEOUT');
}
async function wh2Fixture<T>(exercise:(db:pg.Pool, workerURL:URL)=>Promise<T>):Promise<T> {
  // Reuse the existing 102 test-only ordinary login setup in a disposable
  // canonical DB. This role is cluster-global: run this suite sequentially,
  // preferably in the dedicated isolated PG cluster. If it already exists,
  // CREATE fails; never re-use, alter or drop another test's role.
  for(const name of ['DATABASE_URL','MIGRATION_DATABASE_URL','TEST_ADMIN_DATABASE_URL']) {
    const raw=process.env[name];
    // The existing GitHub CI service container supplies localhost exactly.
    // The standalone Collector runner requires numeric loopback before this.
    const host=raw?new URL(raw).hostname:'';
    if(!['127.0.0.1','[::1]'].includes(host) && !(process.env.CI==='true'&&host==='localhost'))
      throw Error('WH2_LOOPBACK_TEST_DB_REQUIRED');
  }
  const dispose=await createFamilyMemoryTestDatabase();
  const db=createAdminPool();
  const workerURL=new URL(process.env['TEST_ADMIN_DATABASE_URL']!);
  workerURL.username='xiaoshuyin_a2001_worker';
  workerURL.password=randomUUID();
  workerURL.searchParams.set('application_name','SENTINEL_WH2_'+randomUUID());
  let created=false;
  try {
    if(!['127.0.0.1','[::1]'].includes(workerURL.hostname) && !(process.env.CI==='true'&&workerURL.hostname==='localhost'))
      throw Error('WH2_LOOPBACK_TEST_DB_REQUIRED');
    await db.query(`CREATE ROLE xiaoshuyin_a2001_worker LOGIN NOINHERIT PASSWORD '${workerURL.password}'`);
    created=true;
    await db.query(`
      GRANT USAGE ON SCHEMA app TO xiaoshuyin_a2001_worker;
      GRANT EXECUTE ON FUNCTION app.reconcile_a2001_jobs() TO xiaoshuyin_a2001_worker;
      ALTER ROLE xiaoshuyin_a2001_worker SET track_functions = 'all'`);
    await db.query("INSERT INTO app.a2001_reconciliation_workers VALUES ('xiaoshuyin_a2001_worker'::regrole)");
    return await exercise(db,workerURL);
  } finally {
    await db.end();
    await dispose();
    if(created) await admin.query('DROP ROLE xiaoshuyin_a2001_worker');
  }
}
async function wh2Activity(db:pg.Pool, url:URL) {
  const {rows}=await db.query<{pid:number,query:string,state:string,wait_event_type:string|null,query_start:Date}>(
    `SELECT pid,query,state,wait_event_type,query_start FROM pg_stat_activity
      WHERE datname=current_database() AND usename='xiaoshuyin_a2001_worker'
        AND application_name=$1`,[url.searchParams.get('application_name')]);
  if(rows.length>1) throw Error('WH2_SECOND_POOL');
  return rows;
}
async function wh2Calls(db:pg.Pool):Promise<number> {
  const {rows}=await db.query<{calls:number}>(
    `SELECT COALESCE(max(calls),0)::int AS calls FROM pg_stat_user_functions
      WHERE funcid='app.reconcile_a2001_jobs()'::regprocedure`);
  return rows[0]!.calls;
}
async function wh2BusinessState(db:pg.Pool) {
  const {rows}=await db.query(`SELECT
    (SELECT count(*)::int FROM public.ai_runs) AS runs,
    (SELECT count(*)::int FROM app.a2001_task_bindings) AS bindings,
    (SELECT count(*)::int FROM pgboss.job WHERE name='a2001-task') AS jobs`);
  return rows;
}
function wh2Launch(url:URL, metrics:Record<string,string>={}){
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>
    !/^OTEL_|^(?:ALL|HTTPS?|NO)_PROXY$/i.test(k) &&
    k!=='XSY_WORKER_METRICS_ENDPOINT' && k!=='XSY_A2001_WORKER_METRICS_ENDPOINT'));
  const bundled=process.env['WH2_TEST_BUNDLED_ENTRY'];
  const engine=process.env['WH2_TEST_CHILD_ENGINE'] ?? 'source';
  if(!['source','bun','node-bundle'].includes(engine) ||
     (engine==='node-bundle')!==!!bundled) throw Error('WH2_ENTRY_FIXTURE_INVALID');
  const launched=Date.now();
  const child=spawn(engine==='bun'?'bun':process.execPath,[bundled??a2001WorkerEntry],{
    env:{...env,DATABASE_URL:url.toString(),...metrics},stdio:['ignore','pipe','pipe']});
  let stderr='',stdout='';
  child.stderr!.on('data',b=>{stderr=(stderr+b).slice(-4096);});
  child.stdout!.on('data',b=>{stdout=(stdout+b).slice(-4096);});
  const done=once(child,'close');
  // A failed assertion must still reach teardown, rather than leaving a live
  // child waiting indefinitely on a broken implementation.
  async function waitClosed(timeout=12000){
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{return await Promise.race([done,new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>reject(Error('WH2_CHILD_CLOSE_TIMEOUT')),timeout);
    })]);}finally{if(timer)clearTimeout(timer);}
  }
  return {child,done,waitClosed,launched,stderr:()=>stderr,stdout:()=>stdout,
    stop(signal:NodeJS.Signals='SIGTERM'){if(child.exitCode===null&&child.signalCode===null) child.kill(signal);},
    async dispose(){
      if(child.exitCode===null&&child.signalCode===null) child.kill('SIGKILL');
      await waitClosed();
    }};
}
async function wh2Source() {
  // Normal CI uses the real SDK against an isolated local HTTP receiver;
  // explicit official-Collector verification supplies its actual append-only
  // file and loopback endpoint. Never substitute a fabricated metric packet.
  const endpoint=process.env['WH2_VERIFIED_COLLECTOR'], file=process.env['WH2_VERIFIED_COLLECTOR_FILE'];
  if(!!endpoint!==!!file) throw Error('WH2_COLLECTOR_FIXTURE_INCOMPLETE');
  if(!endpoint){
    const sink=await openA2001Sink();
    return {endpoint:sink.endpoint,read:()=>sink.samples,errors:()=>sink.errors,close:sink.close};
  }
  if(!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/v1\/metrics$/.test(endpoint)) throw Error('WH2_LOOPBACK_COLLECTOR_REQUIRED');
  const samples:Snapshot[]=[], rawLines:string[]=[];
  function read(){
    let data='';
    try{data=readFileSync(file!,'utf8');}
    catch(error){if(!(error instanceof Error)||!('code' in error)||error.code!=='ENOENT') throw error;}
    const lines=data.split('\n');lines.pop(); // only physically complete newline records
    for(let i=0;i<rawLines.length;i++) if(rawLines[i]!==lines[i]) throw Error('WH2_COLLECTOR_SOURCE_REWRITTEN');
    for(let i=rawLines.length;i<lines.length;i++){
      const raw=lines[i]!;
      if(raw.includes('SENTINEL_WH2')) throw Error('WH2_COLLECTOR_PRIVACY');
      samples.push(decodeA2001(raw,Date.now(),performance.now()));
      rawLines.push(raw);
    }
    return samples;
  }
  read(); // historical actual rows are cached and never re-dated
  return {endpoint,read,errors:()=>[],close:async()=>{}};
}
async function wh2LiveSnapshot(source:Awaited<ReturnType<typeof wh2Source>>, launched:number) {
  const s=await wh2Until(()=>source.read().find(x=>x.start>=launched && x.state===1 && x.success>=2 && x.last!==undefined),
    x=>x!==undefined);
  return s!;
}
async function wh2Terminal(source:Awaited<ReturnType<typeof wh2Source>>, launched:number, state:2|3) {
  const s=await wh2Until(()=>source.read().find(x=>x.start>=launched && x.state===state),x=>x!==undefined,5000);
  return s!;
}
async function wh2ExpectSingleActiveQuery(db:pg.Pool, url:URL, locked=false) {
  return wh2Until(()=>wh2Activity(db,url),rows=>rows.length===1 &&
    rows[0]!.query===a2001ReconcileSQL && (!locked || rows[0]!.wait_event_type==='Lock'),locked?3500:5000);
}

it('WH2 real ordinary-PG empty cycles and supervised restart have independent lifetimes', async()=>{
  await wh2Fixture(async(db,url)=>{
    const src=await wh2Source(),before=await wh2BusinessState(db);
    try {
      let previousStart=0;
      for(let index=0;index<2;index++){
        const prior=await wh2Calls(db);
        await wait(30); // a real later launch, not a synthetic reset of the counters
        const w=wh2Launch(url,{XSY_A2001_WORKER_METRICS_ENDPOINT:src.endpoint});
        try{
          const live=await wh2LiveSnapshot(src,w.launched);
          expect(live.start).toBeGreaterThan(previousStart);
          expect(live.failure).toBe(0); expect(live.last).toBeDefined();
          await wh2ExpectSingleActiveQuery(db,url);
          const lifetime=new Lifetime(w.launched);
          lifetime.receive(live);
          expect(lifetime.status(live.received,true,live.receivedMonotonic)).toBe('RECENT_SUCCESS');
          // A replay of the genuine packet can never manufacture a later settlement.
          const t=live.received+21000,m=live.receivedMonotonic+21000;
          expect(lifetime.status(t,true,m)).toBe('STALE');
          lifetime.receive({...live,received:t+1,receivedMonotonic:m+1});
          expect(lifetime.status(t+1,true,m+1)).toBe('STALE');
          w.stop();
          expect((await w.waitClosed())[0]).toBe(0);
          const terminal=await wh2Terminal(src,w.launched,2);
          expect(terminal.start).toBe(live.start);
          expect(terminal.failure).toBe(0);
          expect(terminal.success).toBeGreaterThanOrEqual(live.success);
          expect(terminal.last).toBeDefined();
          // Real PG function-statistics are flushed on backend close; in this
          // isolated DB/role there is no other reconciliation caller.
          await wh2Until(()=>wh2Calls(db),n=>n===prior+terminal.success,5000);
          expect(await wh2Activity(db,url)).toEqual([]);
          expect(await wh2BusinessState(db)).toEqual(before);
          expect(w.stderr()).not.toContain('A2001_RECONCILIATION_FAILED');
          expect(w.stderr()+w.stdout()).not.toContain('TASK_EXPIRY_SWEEP_FAILED');
          previousStart=terminal.start;
        }finally{await w.dispose();}
      }
      // A physically killed worker cannot fabricate an acknowledged terminal
      // or become healthy again on a replay from its former lifetime.
      await wait(30);
      const killed=wh2Launch(url,{XSY_A2001_WORKER_METRICS_ENDPOINT:src.endpoint});
      try{
        const live=await wh2LiveSnapshot(src,killed.launched);
        const life=new Lifetime(killed.launched);life.receive(live);
        killed.stop('SIGKILL');expect((await killed.waitClosed())[1]).toBe('SIGKILL');
        life.witnessedExit();expect(life.status(Date.now())).toBe('UNKNOWN');
        await wh2Until(()=>wh2Activity(db,url),rows=>rows.length===0,5000);
        expect(src.read().filter(x=>x.start===live.start&&x.state!==1)).toEqual([]);
        expect(new Lifetime(Date.now()).status(Date.now())).toBe('UNKNOWN');
      }finally{await killed.dispose();}
      expect(src.errors()).toEqual([]);
    }finally{await src.close();}
  });
},150000);

it('WH2 real lock/SQL failure and unregistered worker do not invent success',async()=>{
  await wh2Fixture(async(db,url)=>{
    const src=await wh2Source(), before=await wh2BusinessState(db);
    try {
      const w=wh2Launch(url,{XSY_A2001_WORKER_METRICS_ENDPOINT:src.endpoint});
      const lock=await db.connect();
      let holding=false;
      try{
        const live=await wh2LiveSnapshot(src,w.launched);
        await lock.query('BEGIN'); holding=true;
        await lock.query("SELECT login_oid FROM app.a2001_reconciliation_workers WHERE login_oid='xiaoshuyin_a2001_worker'::regrole FOR UPDATE");
        const [blocked]=await wh2ExpectSingleActiveQuery(db,url,true);
        expect((await w.waitClosed())[0]).toBe(1); // actual original statement_timeout
        expect(w.stderr()).toContain('A2001_RECONCILIATION_FAILED');
        const terminal=await wh2Terminal(src,w.launched,3);
        expect(terminal.start).toBe(live.start);
        expect(terminal.success).toBeGreaterThanOrEqual(live.success);
        expect(terminal.failure).toBe(1);
        // The last successful round must not move to the blocked query's start
        // or later merely because the process/metric exporter was active.
        expect(terminal.last).toBeDefined();
        expect(terminal.last!).toBeLessThan(blocked!.query_start.getTime());
      }finally{
        if(holding) await lock.query('ROLLBACK');
        lock.release(); await w.dispose();
      }
      expect(await wh2Activity(db,url)).toEqual([]);
      // The same live, formerly authorized process must fail its NEXT
      // actual pass after the original registration is withdrawn.
      await wait(30);
      const revoked=wh2Launch(url,{XSY_A2001_WORKER_METRICS_ENDPOINT:src.endpoint});
      try{
        const previously=await wh2LiveSnapshot(src,revoked.launched);
        const withdrawal=await db.query<{withdrawn_at:Date}>(
          "DELETE FROM app.a2001_reconciliation_workers WHERE login_oid='xiaoshuyin_a2001_worker'::regrole RETURNING clock_timestamp() AS withdrawn_at");
        expect(withdrawal.rowCount).toBe(1);
        expect((await revoked.waitClosed())[0]).toBe(1);
        expect(revoked.stderr()).toContain('A2001_RECONCILIATION_FAILED');
        const ended=await wh2Terminal(src,revoked.launched,3);
        expect(ended.start).toBe(previously.start);expect(ended.failure).toBe(1);
        expect(ended.success).toBeGreaterThanOrEqual(previously.success);
      }finally{await revoked.dispose();}
      await wait(30);
      const noGrant=wh2Launch(url,{XSY_A2001_WORKER_METRICS_ENDPOINT:src.endpoint});
      try{
        expect((await noGrant.waitClosed())[0]).toBe(1);
        expect(noGrant.stderr()).toContain('A2001_RECONCILIATION_FAILED');
        const denied=await wh2Terminal(src,noGrant.launched,3);
        expect(denied.success).toBe(0);expect(denied.failure).toBe(1);expect(denied.last).toBeUndefined();
        expect(await wh2Activity(db,url)).toEqual([]);
        expect(await wh2BusinessState(db)).toEqual(before);
      }finally{await noGrant.dispose();}
      expect(src.errors()).toEqual([]);
    }finally{await src.close();}
  });
},150000);

it('WH2 signal preserves in-flight settlement; disabled and faulty observation remain isolated',async()=>{
  await wh2Fixture(async(db,url)=>{
    const sink=await openA2001Sink(),before=await wh2BusinessState(db);
    try{
      const lock=await db.connect();let holding=false;
      await lock.query('BEGIN');holding=true;
      await lock.query("SELECT login_oid FROM app.a2001_reconciliation_workers WHERE login_oid='xiaoshuyin_a2001_worker'::regrole FOR UPDATE");
      const prior=await wh2Calls(db);
      const w=wh2Launch(url,{XSY_A2001_WORKER_METRICS_ENDPOINT:sink.endpoint});
      try{
        await wh2ExpectSingleActiveQuery(db,url,true);
        w.stop('SIGTERM');await wait(100);
        expect(w.child.exitCode).toBeNull(); // original in-flight SQL is still waiting
        expect(sink.samples.some(x=>x.start>=w.launched&&x.state!==1)).toBe(false);
        await lock.query('ROLLBACK');holding=false;
        expect((await w.waitClosed())[0]).toBe(0);
        const final=await wh2Until(()=>sink.samples.find(x=>x.start>=w.launched&&x.state===2),x=>x!==undefined,5000);
        expect(final!.success).toBe(1);expect(final!.failure).toBe(0);expect(final!.last).toBeDefined();
        await wh2Until(()=>wh2Calls(db),n=>n===prior+1,5000);
      }finally{if(holding)await lock.query('ROLLBACK');lock.release();await w.dispose();}
      expect(await wh2Activity(db,url)).toEqual([]);
      const closedConfigs:Record<string,string>[]=[
        {},{XSY_WORKER_METRICS_ENDPOINT:sink.endpoint},
        {XSY_A2001_WORKER_METRICS_ENDPOINT:sink.endpoint,OTEL_EXPORTER_OTLP_ENDPOINT:'SENTINEL_WH2'},
        {XSY_A2001_WORKER_METRICS_ENDPOINT:sink.endpoint+'?SENTINEL_WH2'},
      ];
      for(const cfg of closedConfigs){
        const beforeCalls=await wh2Calls(db),beforeSamples=sink.samples.length;
        const silent=wh2Launch(url,cfg);
        try{
          await wh2ExpectSingleActiveQuery(db,url);silent.stop('SIGINT');
          expect((await silent.waitClosed())[0]).toBe(0);
          await wh2Until(()=>wh2Calls(db),n=>n>beforeCalls,5000);
          expect(sink.samples.length).toBe(beforeSamples);
          expect(await wh2Activity(db,url)).toEqual([]);
        }finally{await silent.dispose();}
      }
      // A genuine retryable downstream response must not duplicate a snapshot
      // or stop/retry the database loop. The actual sink sees physical POSTs.
      sink.retryable();
      const beforeFaultCalls=await wh2Calls(db);
      const fault=wh2Launch(url,{XSY_A2001_WORKER_METRICS_ENDPOINT:sink.endpoint});
      try{
        const live=await wh2Until(()=>sink.samples.find(x=>x.start>=fault.launched&&x.state===1&&x.success>=2),x=>x!==undefined);
        expect(live!.last).toBeDefined();
        expect(fault.child.exitCode).toBeNull();
        fault.stop();expect((await fault.waitClosed())[0]).toBe(0);
        const actual=sink.samples.filter(x=>x.start>=fault.launched);
        expect(new Set(actual.map(x=>x.observed)).size).toBe(actual.length);
        await wh2Until(()=>wh2Calls(db),n=>n>beforeFaultCalls,5000);
        await wh2Until(()=>sink.connections(),n=>n===0,3000);
        expect(await wh2Activity(db,url)).toEqual([]);
      }finally{await fault.dispose();}
      // Hung receiver: real socket is opened but never acknowledges. Process
      // exit and its database effects cannot depend on that acknowledgment.
      sink.hang();await wait(30);
      const hangPrior=await wh2Calls(db);
      const hung=wh2Launch(url,{XSY_A2001_WORKER_METRICS_ENDPOINT:sink.endpoint});
      try{
        await wh2Until(()=>sink.samples.find(x=>x.start>=hung.launched&&x.state===1&&x.success>=2),x=>x!==undefined);
        expect(hung.child.exitCode).toBeNull();hung.stop();
        await wh2Until(()=>wh2Activity(db,url),rows=>rows.length===0,8000);
        const afterPhysicalClose=performance.now();
        expect((await hung.waitClosed())[0]).toBe(0);
        // Exercise the original 1.5s instrument bound with conservative local
        // scheduler/child-close observation allowance; this is no production SLA.
        expect(performance.now()-afterPhysicalClose).toBeLessThan(1800);
        await wh2Until(()=>sink.connections(),n=>n===0,3000);
        await wh2Until(()=>wh2Calls(db),n=>n>hangPrior,5000);
      }finally{await hung.dispose();}
      // A separately opened then closed numeric-loopback receiver is an
      // actual unavailable destination; it must not prevent real PG cycles
      // or turn absent telemetry into a success observation.
      const unavailable=await openA2001Sink();
      await unavailable.close();
      const deadURL=new URL(unavailable.endpoint);
      const assertRefused=()=>new Promise<void>((resolve,reject)=>{
        const socket=connect(Number(deadURL.port),'127.0.0.1');
        socket.once('connect',()=>{socket.destroy();reject(Error('WH2_EXPECTED_REFUSED_DESTINATION'));});
        socket.once('error',(error:NodeJS.ErrnoException)=>error.code==='ECONNREFUSED'?resolve():reject(error));
      });
      await assertRefused();
      const unavailablePrior=await wh2Calls(db);
      const disconnected=wh2Launch(url,{XSY_A2001_WORKER_METRICS_ENDPOINT:unavailable.endpoint});
      try{
        await wh2ExpectSingleActiveQuery(db,url);
        // Cross one real exporter interval; the destination remains closed
        // and the original loop must keep progressing without a healthy packet.
        await wait(11000);
        expect(disconnected.child.exitCode).toBeNull();
        await assertRefused();
        expect(new Lifetime(disconnected.launched).status(Date.now())).toBe('UNKNOWN');
        disconnected.stop();
        expect((await disconnected.waitClosed())[0]).toBe(0);
        await wh2Until(()=>wh2Calls(db),n=>n>=unavailablePrior+2,5000);
        expect(await wh2Activity(db,url)).toEqual([]);
        expect(unavailable.samples).toEqual([]);
      }finally{await disconnected.dispose();}
      expect(sink.errors).toEqual([]);
      expect(await wh2BusinessState(db)).toEqual(before);
    }finally{await sink.close();}
  });
},150000);
