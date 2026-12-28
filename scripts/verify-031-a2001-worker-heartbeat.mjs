// WH2 isolated verification only: use a fresh dedicated ordinary-PG test
// cluster and the original synthetic DB setup. No production credentials,
// external network, model/provider or deployment. The published, pinned
// Collector archive is required for the real second-worker acceptance run.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer, connect } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { decodeA2001 } from '../tests/helpers/worker-heartbeat-receiver.ts';
const pins={'linux:x64':'d18d46290e760f6bdd3bed1a5d867e3431609532f429976d70082f37418872b8','darwin:arm64':'0b4da1f3a069c99d4c065ddead9247c8a10a85c10879b439231ff4057db1b798'};
const archive=process.argv[2],pin=pins[process.platform+':'+process.arch];assert(archive&&pin);
assert.equal(process.version,'v26.13.0');
assert.equal(process.env['WH2_DEDICATED_SYNTHETIC_PG'],'1','must be the independently established dedicated synthetic test cluster');
for(const name of ['DATABASE_URL','MIGRATION_DATABASE_URL','TEST_ADMIN_DATABASE_URL'])
  assert(['127.0.0.1','[::1]'].includes(new URL(process.env[name]).hostname),'loopback test DB only');
const hash=createHash('sha256');for await (const b of createReadStream(archive))hash.update(b);assert.equal(hash.digest('hex'),pin);
const dir=mkdtempSync(join(tmpdir(),'xsy-a2001-worker-heartbeat-')),bin=join(dir,'otelcol-contrib'),file=join(dir,'received.jsonl');
assert.equal(spawnSync('tar',['xzf',resolve(archive),'-C',dir,'otelcol-contrib']).status,0);
assert.match(spawnSync(bin,['--version'],{encoding:'utf8'}).stdout,/0\.167\.0/);
const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;await new Promise(r=>probe.close(r));
const bundled=join(dir,'worker.mjs'); // no node_modules in this isolated directory
assert.equal(spawnSync('bun',['--version'],{encoding:'utf8'}).stdout.trim(),'1.4.4');
assert.equal(spawnSync('bun',['build','apps/server/api/src/worker/a2001-task.ts','--target=node','--outfile='+bundled],{stdio:'inherit'}).status,0);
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
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^OTEL_|^(?:ALL|HTTPS?|NO)_PROXY$/i.test(k) &&
  k!=='XSY_WORKER_METRICS_ENDPOINT'&&k!=='XSY_A2001_WORKER_METRICS_ENDPOINT'&&
  k!=='WH2_TEST_BUNDLED_ENTRY'&&k!=='WH2_TEST_CHILD_ENGINE'&&
  k!=='WH2_VERIFIED_COLLECTOR'&&k!=='WH2_VERIFIED_COLLECTOR_FILE'));
const collector=spawn(bin,['--config',config],{env,stdio:['ignore','ignore','pipe']});let err='';
collector.stderr.on('data',b=>{err=(err+b).slice(-1500);});const exit=once(collector,'close');
try{
 let ok=false;
 for(let i=0;i<100&&!ok;i++){
   if(collector.exitCode!==null)throw Error('COLLECTOR_FAILED: '+err);
   ok=await new Promise(r=>{const s=connect(port,'127.0.0.1');s.once('error',()=>r(false));s.once('connect',()=>{s.destroy();r(true);});});
   if(!ok)await wait(40);
 }assert(ok);
 // Each test invocation uses an actual worker process (not an in-process
 // emitter fixture). Separate the Bun TS entry from the self-contained Node
 // ESM entry, the latter outside node_modules. Normal integration CI also
 // runs the source TS path via its real process.execPath.
 for(const mode of ['bun','node-bundle']){
   const test=spawn(process.execPath,['node_modules/vitest/vitest.mjs','run',
     'tests/integration/ai-task-runtime-host.test.ts','-t','WH2'],{env:{
       ...env,WH2_TEST_CHILD_ENGINE:mode,
       ...(mode==='node-bundle'?{WH2_TEST_BUNDLED_ENTRY:bundled}:{}),
       WH2_VERIFIED_COLLECTOR:'http://127.0.0.1:'+port+'/v1/metrics',
       WH2_VERIFIED_COLLECTOR_FILE:file,
     },stdio:'inherit'});
   assert.equal((await once(test,'close'))[0],0,'WH2 actual entry '+mode);
 }
}finally{if(collector.exitCode===null)collector.kill('SIGTERM');await exit;}
const data=readFileSync(file,'utf8');assert(!data.includes('SENTINEL_WH2'));
const samples=data.trim().split('\n').map(raw=>decodeA2001(raw,Date.now()));
const groups=Map.groupBy(samples,s=>s.start);
// Each actual entry test executes 2 graceful empty-lived processes, 1 killed
// process, and 3 genuine SQL/registration failure processes. Faulty ACK and
// cross-opt-in are separately measured with the real local sink in that suite.
assert.equal(groups.size,12);
const terminal=[...groups.values()].map(g=>g.at(-1));
assert.equal(terminal.filter(s=>s.state===2&&s.success>=2&&s.failure===0&&s.last!==undefined).length,4);
assert.equal(terminal.filter(s=>s.state===3&&s.failure===1).length,6);
assert.equal(terminal.filter(s=>s.state===3&&s.failure===1&&s.success===0&&s.last===undefined).length,2);
assert.equal(terminal.filter(s=>s.state===1&&s.success>=2&&s.last!==undefined).length,2);
console.log(JSON.stringify({collector:'0.167.0',archivesha:pin,realBatches:samples.length,
  supervisedLifetimes:groups.size,entryModes:['bun','node-bundle'],
  terminalStates:terminal.map(s=>({state:s.state,success:s.success,failure:s.failure,lastPresent:s.last!==undefined})),
  rawSha256:createHash('sha256').update(data).digest('hex'),outputFile:file}));
