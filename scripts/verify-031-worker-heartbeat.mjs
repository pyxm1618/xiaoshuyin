// Requires a dedicated, synthetic PG cluster with original test prerequisites.
// Only the publisher-verified collector archive may produce the acceptance file.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer, connect } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { decode, Lifetime } from '../tests/helpers/worker-heartbeat-receiver.ts';
const pins={'linux:x64':'d18d46290e760f6bdd3bed1a5d867e3431609532f429976d70082f37418872b8','darwin:arm64':'0b4da1f3a069c99d4c065ddead9247c8a10a85c10879b439231ff4057db1b798'};
const archive=process.argv[2],pin=pins[process.platform+':'+process.arch];assert(archive&&pin);
for(const name of ['DATABASE_URL','MIGRATION_DATABASE_URL','TEST_ADMIN_DATABASE_URL'])
  assert(['127.0.0.1','[::1]'].includes(new URL(process.env[name]).hostname),'loopback test DB only');
const hash=createHash('sha256');for await (const b of createReadStream(archive))hash.update(b);assert.equal(hash.digest('hex'),pin);
const dir=mkdtempSync(join(tmpdir(),'xsy-worker-heartbeat-')),bin=join(dir,'otelcol-contrib'),file=join(dir,'received.jsonl');
assert.equal(spawnSync('tar',['xzf',resolve(archive),'-C',dir,'otelcol-contrib']).status,0);
assert.match(spawnSync(bin,['--version'],{encoding:'utf8'}).stdout,/0\.167\.0/);
const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;await new Promise(r=>probe.close(r));
const bundled=join(dir,'worker.mjs'); // no node_modules in this isolated directory
assert.equal(spawnSync('bun',['--version'],{encoding:'utf8'}).stdout.trim(),'1.4.4');
assert.equal(spawnSync('bun',['build','apps/server/api/src/worker/ai-task-expiry.ts','--target=node','--outfile='+bundled],{stdio:'inherit'}).status,0);
const config=join(dir,'collector.yaml');writeFileSync(config,`receivers:
  otlp:
    protocols:
      http:
        endpoint: 127.0.0.1:${port}
exporters:
  file:
    path: ${file}
    flush_interval: 100ms
service:
  telemetry:
    metrics:
      level: none
      readers: []
    logs:
      level: error
  pipelines:
    metrics:
      receivers: [otlp]
      exporters: [file]
`);
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^OTEL_|^(?:ALL|HTTPS?|NO)_PROXY$/i.test(k)));
const collector=spawn(bin,['--config',config],{env,stdio:['ignore','ignore','pipe']});let err='';
collector.stderr.on('data',b=>{err=(err+b).slice(-1500);});const exit=once(collector,'close');
try{
 let ok=false;
 for(let i=0;i<100&&!ok;i++){
   if(collector.exitCode!==null)throw Error('COLLECTOR_FAILED: '+err);
   ok=await new Promise(r=>{const s=connect(port,'127.0.0.1');s.once('error',()=>r(false));s.once('connect',()=>{s.destroy();r(true);});});
   if(!ok)await wait(40);
 }assert(ok);
 const test=spawn(process.execPath,['node_modules/vitest/vitest.mjs','run','tests/integration/ai-task-expiry.test.ts','-t','WH1 a blocked second PG statement'],{env:{...env,WH1_TEST_BUNDLED_ENTRY:bundled,WH1_VERIFIED_COLLECTOR:`http://127.0.0.1:${port}/v1/metrics`},stdio:'inherit'});
 assert.equal((await once(test,'close'))[0],0);
}finally{if(collector.exitCode===null)collector.kill('SIGTERM');await exit;}
const data=readFileSync(file,'utf8');assert(!data.includes('SENTINEL_WH1'));
const snapshots=data.trim().split('\n').map(x=>decode(x,Date.now()));
const groups=Map.groupBy(snapshots,x=>x.start);assert.equal(groups.size,3);
const [blocked,clean,bad]=groups.values();const a=blocked.at(-1),b=clean.at(-1),c=bad.at(-1);
assert(a.state===3&&a.failure===1&&a.success===1&&a.last&&a.observed-a.last>=9000);
assert(blocked.filter(p=>p.success===1).every(p=>p.last===a.last));
assert(b.state===2&&b.failure===0&&b.success===1&&b.last);
assert(c.state===3&&c.failure===1&&c.success===0&&c.last===undefined);
assert(a.start<b.start && b.start<c.start);
const healthy=blocked.find(s=>s.state===1);assert(healthy);
// The source below is a real packet from the fixed official Collector, not
// a synthetic success. Only local evaluation/receipt clocks are simulated.
const original={...healthy,received:healthy.observed+1,receivedMonotonic:0};
const recv=new Lifetime(healthy.start);recv.receive(original);
const t=healthy.observed;
// Decode/observation uses the genuine packet above. Model only the receiving
// clocks to reproduce both independently found duplicate/rollback orders.
const duplicate=(offset,mono)=>({...healthy,received:t+offset,receivedMonotonic:mono});
const dupA=new Lifetime(healthy.start);dupA.receive(duplicate(500,0));
assert.equal(dupA.status(t+500,true,0),'RECENT_SUCCESS');
dupA.receive(duplicate(1500,1000));
const duplicateAfter=dupA.status(t+900,true,1001);
assert.equal(duplicateAfter,'UNKNOWN');assert.equal(dupA.status(t+1600,true,1701),'UNKNOWN');
const dupB=new Lifetime(healthy.start);dupB.receive(duplicate(500,0));
assert.equal(dupB.status(t+1500,true,1000),'RECENT_SUCCESS');
dupB.receive(duplicate(900,1001));
const duplicateDuring=dupB.status(t+1600,true,1701);
assert.equal(duplicateDuring,'UNKNOWN');
const dupUnread=new Lifetime(healthy.start);dupUnread.receive(duplicate(500,0));
dupUnread.receive(duplicate(1500,1000));dupUnread.receive(duplicate(900,1001));
assert.equal(dupUnread.status(t+1600,true,1701),'UNKNOWN');
const exactBoundary=new Lifetime(healthy.start);exactBoundary.receive(original);
assert.equal(exactBoundary.status(t+20001,true,20000),'STALE');
const regression=[recv.status(t+1,true,0),recv.status(t+20101,true,20100),recv.status(t+19501,true,20101)];
assert.deepEqual(regression,['RECENT_SUCCESS','STALE','STALE']);
recv.receive({...original,received:t+19502,receivedMonotonic:20102});
assert.equal(recv.status(t+19502,true,20102),'STALE');
const withoutPriorRead=new Lifetime(healthy.start);withoutPriorRead.receive(original);
assert.equal(withoutPriorRead.status(t+19501,true,20101),'STALE');
console.log(JSON.stringify({collector:'0.167.0',archivesha:pin,realBatches:snapshots.length,rollbackRegression:regression,duplicateRollback:[duplicateAfter,duplicateDuring],supervisedLifetimes:groups.size,blockedLastAgeMs:a.observed-a.last,terminals:[a,b,c].map(p=>({state:p.state,success:p.success,failure:p.failure,lastPresent:p.last!==undefined})),rawSha256:createHash('sha256').update(data).digest('hex'),outputFile:file}));
