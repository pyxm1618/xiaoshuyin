// Independent verification entry point. Requires the pinned official contrib
// release tarball; absence or mismatch fails rather than substituting a mock.
import { createHash } from 'node:crypto';
import { createReadStream, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer, connect } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
const pins={'linux:x64':'d18d46290e760f6bdd3bed1a5d867e3431609532f429976d70082f37418872b8','darwin:arm64':'0b4da1f3a069c99d4c065ddead9247c8a10a85c10879b439231ff4057db1b798'};
const file=process.argv[2], pin=pins[process.platform+':'+process.arch];
if(!file || !pin) throw Error('REQUIRES_PINNED_COLLECTOR_0_167_0_RELEASE_TARBALL');
const hash=createHash('sha256');for await (const b of createReadStream(file)) hash.update(b);
assert.equal(hash.digest('hex'),pin);
const dir=mkdtempSync(join(tmpdir(),'xsy-local-h01-')),output=join(dir,'verified.jsonl');
assert.equal(spawnSync('tar',['xzf',resolve(file),'-C',dir,'otelcol-contrib']).status,0);
const bin=join(dir,'otelcol-contrib');assert.match(spawnSync(bin,['--version'],{encoding:'utf8'}).stdout,/0\.167\.0/);
const testPort=createServer();testPort.listen(0,'127.0.0.1');await once(testPort,'listening');
const port=testPort.address().port;await new Promise(r=>testPort.close(r));
const config=join(dir,'collector.yaml');
writeFileSync(config,`receivers:
  otlp:
    protocols:
      http:
        endpoint: 127.0.0.1:${port}
exporters:
  file:
    path: ${output}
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
const collector=spawn(bin,['--config',config],{env,stdio:['ignore','ignore','pipe']});let stderr='';
collector.stderr.on('data',c=>{stderr=(stderr+c).slice(-2000);});const ended=once(collector,'exit');
try{
 let connected=false;
 for(let i=0;i<100&&!connected;i++){
   if(collector.exitCode!==null)throw Error('COLLECTOR_FAILED: '+stderr);
   connected=await new Promise(ok=>{const s=connect(port,'127.0.0.1');s.once('error',()=>ok(false));s.once('connect',()=>{s.destroy();ok(true);});});
   if(!connected)await delay(50);
 }
 assert(connected);
 const test=spawn(process.execPath,['node_modules/vitest/vitest.mjs','run','--allowOnly=false','tests/integration/phase5-e-http-observability.test.ts','-t','counts completed'],{env:{...env,H01_VERIFIED_COLLECTOR:'http://127.0.0.1:'+port+'/v1/metrics'},stdio:'inherit'});
 const [code]=await once(test,'exit');assert.equal(code,0);
}finally{if(collector.exitCode===null)collector.kill('SIGTERM');await ended;}
assert(existsSync(output));const raw=readFileSync(output,'utf8');assert(!raw.includes('SENTINEL_H01'));
const batches=raw.trim().split('\n').map(JSON.parse);assert(batches.length>=3);
let observed=new Set(), scope='';
for(const b of batches) {
 const r=b.resourceMetrics[0];assert.deepEqual(r.resource.attributes,[{key:'service.name',value:{stringValue:'xiaoshuyin-api'}}]);
 const s=r.scopeMetrics[0];scope=s.scope.name;assert.equal(scope,'xiaoshuyin.server.http');
 for(const m of s.metrics) for(const p of m.histogram?.dataPoints??[]) {
   const attrs=Object.fromEntries(p.attributes.map(x=>[x.key,x.value]));
   const status=Number(attrs['http.response.status_code'].intValue); observed.add(status);
   assert.deepEqual(Object.keys(attrs).sort(),['http.request.method','http.response.status_code','url.scheme',...(attrs['http.route']?['http.route']:[]),...(status>=500?['error.type']:[])].sort());
   assert.equal(attrs['url.scheme'].stringValue,'http');
   if(status<500)assert.equal(attrs['error.type'],undefined);else assert.equal(attrs['error.type'].stringValue,String(status));
   assert(!(p.exemplars?.length));assert.equal(p.explicitBounds.length+1,p.bucketCounts.length);
 }
}
assert.deepEqual([...observed].sort(),[200,201,404,500]);
console.log(JSON.stringify({collector:'0.167.0',releaseSha256:pin,actualBatches:batches.length,scope,observedStatus:[...observed].sort(),nonSensitiveOutputSha256:createHash('sha256').update(raw).digest('hex'),outputFile:output}));

