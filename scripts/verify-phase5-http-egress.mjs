// Independent private verifier. The input is the original H01 source, not
// the old Collector-converted fixture. No application/deployment is started.
// Usage: node scripts/verify-phase5-http-egress.mjs collector.tgz protoc.zip proto-root /absolute/path/to/bun
// The four proto-root files must be the pinned official v1.10.0 originals.
// Install the existing H01 dependencies normally in this isolated checkout first.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {createServer as h2create} from 'node:http2';
import http from 'node:http';
import {performance} from 'node:perf_hooks';
import {setTimeout as wait} from 'node:timers/promises';
import {startStrictIngress,validatedBytes,MAX_BODY_BYTES} from '../deploy/observability/http-metrics/strict-otlp-ingress.mjs';

const project=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const source=path.join(project,'apps/server/api/src/http-observability.ts');
const plat=process.platform+':'+process.arch;
const pins={
 'darwin:arm64':['0b4da1f3a069c99d4c065ddead9247c8a10a85c10879b439231ff4057db1b798','7084c6482e3bb416a33fe2162ba566711773b842e6953bf6cb181647b9ef57c0'],
};
const [tar,protoZip,protoRoot,bun]=process.argv.slice(2).map(s=>path.resolve(s));
assert(pins[plat]&&tar&&protoZip&&protoRoot&&bun,'private UDS verifier requires a separately verified supported host');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const fileSha=f=>sha(fs.readFileSync(f));
assert.equal(fileSha(tar),pins[plat][0]);assert.equal(fileSha(protoZip),pins[plat][1]);
const protoFiles={
 'opentelemetry/proto/common/v1/common.proto':'833db934b8b08be193940aa412f26a9ed8c564dfa8ea3517dc583f5064142731',
 'opentelemetry/proto/metrics/v1/metrics.proto':'d0a53dda45ad100edbf25675f5b339ce8bf689bdc51816f8cf19b0d51464e1a4',
 'opentelemetry/proto/resource/v1/resource.proto':'e0a7cdc0ffcfeffaa2606e8611839735ebffaa2d6acdf33e9356f2c48ae692d3',
 'opentelemetry/proto/collector/metrics/v1/metrics_service.proto':'2bb3c6adee5f7609c8a32c5e4b1ec57057320015e298e9cf136699a42abc24d7',
};
for(const [rel,digest] of Object.entries(protoFiles))assert.equal(fileSha(path.join(protoRoot,rel)),digest);
const sourceBytes=fs.readFileSync(source);
assert.equal(createHash('sha1').update('blob '+sourceBytes.length+'\0').update(sourceBytes).digest('hex'),'c9193860cca4df98fb2b7bbf6664092ff17ae857');
const originalRoutes=[...sourceBytes.toString().matchAll(/^  '(\/[^']+)',?$/gm)].map(x=>x[1]);assert.equal(originalRoutes.length,91);
const gateSource=fs.readFileSync(path.join(project,'deploy/observability/http-metrics/strict-otlp-ingress.mjs'),'utf8');
assert.deepEqual([...gateSource.matchAll(/^  '(\/[^']+)',?$/gm)].map(x=>x[1]),originalRoutes);
const expectedDependencies={'fastify':'5.12.8','@opentelemetry/api':'1.10.0','@opentelemetry/resources':'3.2.0',
 '@opentelemetry/sdk-metrics':'3.2.0','@opentelemetry/exporter-metrics-otlp-http':'0.303.0','@opentelemetry/otlp-transformer':'0.303.0'};
function packageVersion(name,root){
 const req=createRequire(root);
 let d=path.dirname(req.resolve(name));
 for(let i=0;i<12;i++){
   const f=path.join(d,'package.json');
   if(fs.existsSync(f)){const p=JSON.parse(fs.readFileSync(f,'utf8'));if(p.name===name)return p.version;}
   if(path.dirname(d)===d)break;d=path.dirname(d);
 }
 throw Error('required H01 version unavailable');
}
const actualDependencies={};
const apiRequire=createRequire(source);
for(const name of Object.keys(expectedDependencies)){
 const root=name==='@opentelemetry/otlp-transformer'?apiRequire.resolve('@opentelemetry/exporter-metrics-otlp-http'):source;
 actualDependencies[name]=packageVersion(name,root);assert.equal(actualDependencies[name],expectedDependencies[name]);
}
const oldUmask=process.umask(0o077);
const dir=fs.mkdtempSync(path.join(fs.realpathSync('/tmp'),'x7verify-'));
const env={PATH:'/usr/bin:/bin',HOME:dir,TMPDIR:dir,LANG:'C'};
const report={isolationOnly:true,collectorArchiveSha256:pins[plat][0],protocZipSha256:pins[plat][1],sourceBlob:'c9193860cca4df98fb2b7bbf6664092ff17ae857',node:process.version,architecture:plat,actualDependencies,tests:[]};
const tests=report.tests;
const ok=(label,detail={})=>tests.push({label,...detail});
const cleanup=[];
let collector,collectorEnd,gate;
const run=(bin,args,options={})=>{const r=spawnSync(bin,args,{env,timeout:10000,maxBuffer:8*1024*1024,...options});assert.equal(r.status,0,'verified tool failed');return r.stdout;};
const listen=async s=>{s.listen(0,'127.0.0.1');await once(s,'listening');return s.address().port;};
const closeServer=s=>new Promise(r=>s.close(r));
const proto='opentelemetry/proto/collector/metrics/v1/metrics_service.proto';
const serviceName='opentelemetry.proto.collector.metrics.v1.';
const reqType=serviceName+'ExportMetricsServiceRequest', resType=serviceName+'ExportMetricsServiceResponse';
let protoc,bin;
const pb=(mode,type,input)=>run(protoc,['-I'+protoRoot,'--'+mode+'='+type,proto],{input});
const decode=raw=>pb('decode',reqType,raw).toString();
// Independent standard protobuf encoding, not the ingress validator. Expected
// text includes every field in each original SDK packet and is re-decoded by protoc.
const uintFields=new Set(['startTimeUnixNano','timeUnixNano','count','bucketCounts','intValue']);
function textProto(obj){
 const out=[];
 for(const [key,v] of Object.entries(obj)){
   const protoKey=key.replace(/[A-Z]/g,c=>'_'+c.toLowerCase());
   for(const item of Array.isArray(v)?v:[v]){
     if(item!==null&&typeof item==='object')out.push(protoKey+' { '+textProto(item)+' }');
     else out.push(protoKey+': '+(typeof item==='string'&&!uintFields.has(key)?JSON.stringify(item):String(item)));
   }
 }
 return out.join('\n');
}
const expected=raw=>decode(pb('encode',reqType,Buffer.from(textProto(JSON.parse(raw)))));
const packet=raw=>JSON.parse(raw);
function metricCount(raw){return packet(raw).resourceMetrics[0].scopeMetrics[0].metrics.length;}
const receipts=[];let requests=0,mode='ok',redirectPort,downPort;
const sessions=new Set();
const grpc=h2create();
grpc.on('session',s=>{sessions.add(s);s.on('close',()=>sessions.delete(s));s.on('error',()=>{});});
grpc.on('stream',(s,h)=>{
  s.on('error',()=>{});const chunks=[];s.on('data',d=>chunks.push(d));
  s.on('end',()=>{
    requests++;
    try{
      assert.equal(h[':method'],'POST');assert.equal(h[':path'],'/opentelemetry.proto.collector.metrics.v1.MetricsService/Export');
      assert.match(h['content-type'],/^application\/grpc/);
      const b=Buffer.concat(chunks);assert.equal(b.readUInt8(0),0);assert.equal(b.readUInt32BE(1),b.length-5);
      const decoded=decode(b.subarray(5));
      if(mode==='redirect'){
         // Isolated conformance check of a fixed numeric gRPC target.
         s.respond({':status':302,location:'http://127.0.0.1:'+redirectPort+'/'});s.end();return;
      }
      if(mode==='partial'){
         const body=pb('encode',resType,Buffer.from('partial_success { rejected_data_points: 1 }'));
         const prefix=Buffer.alloc(5);prefix.writeUInt32BE(body.length,1);
         s.respond({':status':200,'content-type':'application/grpc'},{waitForTrailers:true});
         s.on('wantTrailers',()=>s.sendTrailers({'grpc-status':'0'}));s.end(Buffer.concat([prefix,body]));return;
      }
      if(mode!=='ok'){
         s.respond({':status':200,'content-type':'application/grpc'},{waitForTrailers:true});
         s.on('wantTrailers',()=>s.sendTrailers({'grpc-status':'14'}));s.end(Buffer.alloc(5));return;
      }
      receipts.push({decoded,at:Date.now()});
      s.respond({':status':200,'content-type':'application/grpc'},{waitForTrailers:true});
      s.on('wantTrailers',()=>s.sendTrailers({'grpc-status':'0'}));s.end(Buffer.alloc(5));
    }catch{ s.close(); }
  });
});
function post(port,raw,{url='/v1/metrics',method='POST',headers={'content-type':'application/json'},chunked=false}={}){
 return new Promise((resolve,reject)=>{
   const q=http.request({hostname:'127.0.0.1',port,path:url,method,agent:false,timeout:1800,
     headers:chunked?headers:{...headers,'content-length':raw.length}},res=>{
     res.resume();res.on('end',()=>resolve(res.statusCode));res.on('error',reject);
   });
   q.on('error',reject);q.on('timeout',()=>q.destroy(Error('test request timeout')));
   q.write(raw);q.end();
 });
}
function verifiedSince(previous,now=Date.now(),expectedDecoded){
 const recent=receipts.slice(previous);
 if(recent.length!==1||now-recent[0].at>15000||now<recent[0].at)return 'UNAVAILABLE';
 if(expectedDecoded!==undefined&&recent[0].decoded!==expectedDecoded)return 'UNAVAILABLE';
 const times=[...recent[0].decoded.matchAll(/^\s+time_unix_nano: ([0-9]+)$/gm)].map(m=>Number(BigInt(m[1])/1000000n));
 if(!times.length||times.some(t=>t>now||t>recent[0].at||now-t>15000))return 'UNAVAILABLE';
 return 'RECEIVED'; // physical fresh receipt, not a healthy/complete time series
}
function lsof(){
 const pid=String(collector.pid);
 const tcp=spawnSync('/usr/sbin/lsof',['-a','-p',pid,'-iTCP','-sTCP:LISTEN','-Fn'],{encoding:'utf8'});
 assert.equal(tcp.status,1);assert.equal(tcp.stdout.trim(),'');
 const u=spawnSync('/usr/sbin/lsof',['-a','-p',pid,'-U','-Fn'],{encoding:'utf8'});
 assert.equal(u.status,0);
 const matches=u.stdout.split('\n').filter(l=>l==='n'+path.join(dir,'ingress.sock'));
 assert.equal(matches.length,1);
 return {tcpListeners:0,privateUnixListener:matches.length};
}
async function sourceRun(port) {
 // Actual source H01 installs the pinned SDK on a real Fastify server. Use
 // only synthetic HTTP, no DB, real accounts or application data.
 const code=`
  import {createRequire} from 'node:module';
  import {pathToFileURL} from 'node:url';
  const require=createRequire(process.env.XSY_SOURCE);
  const fastify=require('fastify');
  const {installHttpObservability}=await import(pathToFileURL(process.env.XSY_SOURCE).href);
  const app=fastify();
  try{
   const meter=installHttpObservability(app,{XSY_HTTP_METRICS_ENDPOINT:'http://127.0.0.1:'+process.env.XSY_CAPTURE_PORT+'/v1/metrics'});
   if(!meter)throw Error('source unavailable');
   app.get('/api/v1/cases/:id',(req,reply)=>reply.code(req.params.id==='synthetic-error'?500:200).send({ok:true}));
   const base=await app.listen({host:'127.0.0.1',port:0});
   await meter.sample();
   const r=await fetch(base+'/api/v1/cases/synthetic');if(r.status!==200)throw Error('source request failed');
   await r.arrayBuffer();for(const [path,status] of [['/api/v1/cases/synthetic-error',500],['/synthetic-unmatched',404]]){const x=await fetch(base+path);if(x.status!==status)throw Error('source status mismatch');await x.arrayBuffer();}await meter.sample();
  }finally{await app.close()}
 `;
 const child=spawn(bun,['-e',code],{cwd:project,env:{...env,XSY_SOURCE:source,XSY_CAPTURE_PORT:String(port)},stdio:['ignore','ignore','pipe']});
 child.stderr.resume();
 const timer=setTimeout(()=>child.kill('SIGTERM'),12000);
 try{const [exit]=await once(child,'exit');assert.equal(exit,0);}finally{clearTimeout(timer);}
}
try{
 // Extract the executable from the verified official archives, not PATH.
 run('/usr/bin/tar',['xzf',tar,'-C',dir,'otelcol-contrib']);
 bin=path.join(dir,'otelcol-contrib');
 run('/usr/bin/unzip',['-q',protoZip,'bin/protoc','-d',dir]);
 protoc=path.join(dir,'bin/protoc');
 report.collectorBinarySha256=fileSha(bin);report.protocBinarySha256=fileSha(protoc);
 report.collectorVersion=run(bin,['--version'],{encoding:'utf8'}).trim();assert.match(report.collectorVersion,/0\.167\.0/);
 report.protocVersion=run(protoc,['--version'],{encoding:'utf8'}).trim();assert.match(report.protocVersion,/33\.5/);
 report.bunVersion=run(bun,['--version'],{encoding:'utf8'}).trim();
 downPort=await listen(grpc);
 cleanup.push(async()=>{for(const s of sessions)s.destroy();if(grpc.listening)await closeServer(grpc);});
 let otherConnections=0,otherBytes=0,otherRequests=0;
 const other=http.createServer((_req,res)=>{otherRequests++;res.writeHead(404);res.end();});
 other.on('connection',socket=>{otherConnections++;socket.on('data',b=>{otherBytes+=b.length;});socket.on('error',()=>{});});
 redirectPort=await listen(other);cleanup.push(()=>closeServer(other));
 const template=fs.readFileSync(path.join(project,'deploy/observability/http-metrics/collector.isolated.yaml'),'utf8');
 assert.match(dir,/^\/private\/tmp\/x7verify-[\w-]+$/);
 const config=path.join(dir,'collector.yaml');
 fs.writeFileSync(config,template.replace('@@OWN_PRIVATE_SHORT_DIR@@',dir).replace('@@DESTINATION_PORT@@',String(downPort)));
 run(bin,['validate','--config',config]);
 collector=spawn(bin,['--config',config],{env,stdio:['ignore','ignore','pipe']});
 // Record no collector payload or stderr: only validated fixed-state facts.
 collector.stderr.resume();collectorEnd=once(collector,'exit');
 for(let i=0;i<120&&!fs.existsSync(path.join(dir,'ingress.sock'));i++){assert.equal(collector.exitCode,null);await wait(25);}
 const stat=fs.lstatSync(path.join(dir,'ingress.sock'));assert(stat.isSocket());assert.equal(stat.uid,process.getuid());
 assert.equal(stat.mode&0o077,0); assert.equal(fs.lstatSync(dir).mode&0o777,0o700);
 ok('official Collector config, only private UDS ingress',{...lsof(),directoryMode:(fs.statSync(dir).mode&0o777).toString(8),socketMode:(stat.mode&0o777).toString(8)});
 gate=await startStrictIngress(dir);
 assert.equal(verifiedSince(0),'UNAVAILABLE');ok('no source is unavailable');
 // Transparent one-shot test capture relays the *same* SDK bytes using the
 // actual observed chunked framing. Captured synthetic data stays in memory.
 const rawPackets=[],captureStatuses=[];
 const capture=http.createServer(async(req,res)=>{
   try{
     assert.equal(req.method,'POST');assert.equal(req.url,'/v1/metrics');assert.equal(req.headers['content-type'],'application/json');
     const chunks=[];for await(const b of req)chunks.push(b);const raw=Buffer.concat(chunks);
     assert(Buffer.from(JSON.stringify(JSON.parse(raw))).equals(raw));rawPackets.push(raw);
     const status=await post(gate.port,raw,{chunked:true});captureStatuses.push(status);
     res.writeHead(status,{'content-type':'application/json'});res.end('{}');
   }catch{res.writeHead(503);res.end();}
 });
 const capPort=await listen(capture);cleanup.push(async()=>{capture.closeAllConnections();await closeServer(capture);});
 await sourceRun(capPort);
 assert.equal(rawPackets.length,2);assert.deepEqual(rawPackets.map(metricCount),[1,2]);assert.deepEqual(captureStatuses,[200,200]);
 assert.equal(receipts.length,2);for(let i=0;i<2;i++)assert(receipts[i].decoded===expected(rawPackets[i]),'physical standard fields mismatch');
 ok('genuine H01 SDK startup control and actual HTTP dual metric with complete physical protobuf equality',{families:[1,2],actualHTTPStatuses:[200,500,404],actualReceipts:2,gateAcknowledgements:gate.counts().collectorAcknowledged});
 // A second, direct actual H01 exporter confirms no relay dependency.
 const directStart=receipts.length;await sourceRun(gate.port);assert.equal(receipts.length-directStart,2);
 assert.match(receipts[directStart].decoded,/xiaoshuyin\.http\.server\.completed/);
 assert.match(receipts[directStart+1].decoded,/http\.server\.request\.duration/);
 ok('direct actual H01 SDK to gate and standard receiver',{actualReceipts:2});
 const base=rawPackets[1],variants=[];
 const clone=()=>packet(base); const r=p=>p.resourceMetrics[0];const s=p=>r(p).scopeMetrics[0];
 const hist=p=>s(p).metrics.find(m=>m.histogram);
 const point=p=>hist(p).histogram.dataPoints.find(q=>q.attributes.some(a=>a.key==='http.response.status_code'&&Number(a.value.intValue)===200));
 const mutate=(label,f)=>{const v=clone();f(v);variants.push([label,Buffer.from(JSON.stringify(v)),{}]);};
 mutate('unapproved entity reference standard field',p=>{r(p).resource.entityRefs=[{type:'service',idKeys:['service.name']}];});
 mutate('unapproved entity reference alternate spelling',p=>{r(p).resource.entity_refs=[{type:'service',id_keys:['service.name']}];});
 mutate('unapproved empty entity field',p=>{r(p).resource.entityRefs=[];});
 mutate('unapproved empty alternate entity field',p=>{r(p).resource.entity_refs=[];});
 mutate('extra resource attribute',p=>r(p).resource.attributes.push({key:'sample.extra',value:{stringValue:'SYNTHETIC_ONLY'}}));
 mutate('extra resource schema',p=>r(p).schemaUrl='urn:synthetic:unused');
 mutate('extra scope schema',p=>s(p).schemaUrl='urn:synthetic:unused');
 mutate('extra scope version',p=>s(p).scope.version='synthetic');
 mutate('extra scope attributes',p=>s(p).scope.attributes=[]);
 mutate('unknown metric name',p=>hist(p).name='synthetic.other');
 mutate('metric metadata',p=>hist(p).metadata=[]);
 mutate('metric description',p=>hist(p).description='synthetic');
 mutate('unapproved point label',p=>point(p).attributes.push({key:'sample.extra',value:{stringValue:'SYNTHETIC_ONLY'}}));
 mutate('unapproved route literal',p=>point(p).attributes.find(a=>a.key==='http.route').value.stringValue='/synthetic/private');
 mutate('invalid method',p=>point(p).attributes.find(a=>a.key==='http.request.method').value.stringValue='SYNTHETIC');
 mutate('invalid status',p=>point(p).attributes.find(a=>a.key==='http.response.status_code').value.intValue=700);
 mutate('duplicate attribute key',p=>point(p).attributes.push(point(p).attributes[0]));
 mutate('extra exemplar',p=>point(p).exemplars=[]);
 mutate('extra point fields',p=>point(p).traceId='SYNTHETIC_ONLY');
 mutate('extra metric oneof',p=>hist(p).gauge={dataPoints:[]});
 mutate('ambiguous duplicate series',p=>hist(p).histogram.dataPoints.push(point(p)));
 mutate('unapproved scope',p=>r(p).scopeMetrics.push(s(p)));
 mutate('unapproved signal',p=>p.resourceLogs=[]);
 mutate('unapproved key',p=>Object.defineProperty(p,'__proto__',{enumerable:true,value:{}}));
 mutate('noncanonical decimal timestamp',p=>point(p).timeUnixNano='00');
 mutate('unsafe integer',p=>point(p).count=9007199254740992);
 mutate('inconsistent buckets',p=>point(p).count=2);
 variants.push(['duplicate JSON member',Buffer.from(base.toString().replace('{"resourceMetrics":','{"resourceMetrics":[],"resourceMetrics":')),{}]);
 variants.push(['noncanonical member encoding',Buffer.from(base.toString().replace('"resourceMetrics"','"resourceMetric\\u0073"')),{}]);
 variants.push(['unknown signal URL',base,{url:'/v1/traces'}],['unknown logs URL',base,{url:'/v1/logs'}],['query not accepted',base,{url:'/v1/metrics?other=1'}],
   ['non-metric wire type',base,{headers:{'content-type':'application/x-protobuf'}}],['compressed input not accepted',base,{headers:{'content-type':'application/json','content-encoding':'gzip'}}]);
 const before=gate.counts();const reqBefore=requests,receiptBefore=receipts.length;
 for(const [label,raw,options] of variants){assert.equal(await post(gate.port,raw,options),400,label);}
 await wait(100);
 assert.equal(gate.counts().forwardAttempts,before.forwardAttempts);assert.equal(requests,reqBefore);assert.equal(receipts.length,receiptBefore);
 ok('strict entire batch rejection before UDS and zero independent downstream requests',{checks:variants.length,rejected:gate.counts().rejected-before.rejected,udsForwards:0,downstreamRequests:0,downstreamReceipts:0});
 // Defensive framing conformance on this private fixture: duplicate headers
 // and invalid UTF-8 cannot enter the approved JSON path.
 const malformedBefore=gate.counts().forwardAttempts, malformedRPC=requests;
 const dupe=await new Promise((resolve,reject)=>{
   const q=http.request({hostname:'127.0.0.1',port:gate.port,path:'/v1/metrics',method:'POST',agent:false,
     headers:['Content-Type','application/json','Content-Type','application/json','Content-Length',String(base.length)]},res=>{
     res.resume();res.on('end',()=>resolve(res.statusCode));
   });q.on('error',reject);q.end(base);
 });
 assert.equal(dupe,400);assert.equal(await post(gate.port,Buffer.from([0xff])),400);
 assert.equal(gate.counts().forwardAttempts,malformedBefore);assert.equal(requests,malformedRPC);
 ok('duplicate framing metadata and malformed UTF8 rejected',{checks:2,udsForwards:0,downstreamRequests:0});
 // An incomplete request cannot occupy the only in-flight slot indefinitely.
 const slowBefore=gate.counts().forwardAttempts,slowRPC=requests,t0=performance.now();
 const slow=new Promise((resolve,reject)=>{
   const q=http.request({hostname:'127.0.0.1',port:gate.port,path:'/v1/metrics',method:'POST',agent:false,timeout:1600,
     headers:{'content-type':'application/json','content-length':base.length}},res=>{
     res.resume();res.on('end',()=>resolve(res.statusCode));
   });q.on('error',e=>e.code==='ECONNRESET'?resolve('closed'):reject(e));
   q.on('timeout',()=>{q.destroy();reject(Error('gate failed to close slow request'));});q.write(base.subarray(0,8));
 });
 await wait(75);assert.equal(await post(gate.port,base),503);
 const slowResult=await slow;assert([503,'closed'].includes(slowResult));const slowElapsed=performance.now()-t0;
 assert(slowElapsed<1350);assert.equal(gate.counts().forwardAttempts,slowBefore);assert.equal(requests,slowRPC);
 ok('bounded incomplete input and single in-flight guard',{outcome:slowResult,elapsedMs:Math.round(slowElapsed),udsForwards:0,downstreamRequests:0});
 // Verify the original route list exactly, and exercise the maximum permitted
 // cardinality with the longest fixed labels and full-width integer strings.
 const large=clone(),h=hist(large),longest=originalRoutes.reduce((a,b)=>a.length>=b.length?a:b);
 const allowedRoutes=originalRoutes.slice().sort((a,b)=>b.length-a.length);
 for(const route of originalRoutes){const z=clone();point(z).attributes.find(a=>a.key==='http.route').value.stringValue=route;validatedBytes(Buffer.from(JSON.stringify(z)));}
 h.histogram.dataPoints=Array.from({length:2048},(_,i)=>{
   const p=structuredClone(point(large));const status=500+i%100, route=allowedRoutes[Math.floor(i/100)];
   p.attributes=[{key:'http.request.method',value:{stringValue:'OPTIONS'}},{key:'url.scheme',value:{stringValue:'https'}},
     {key:'http.response.status_code',value:{intValue:status}},{key:'http.route',value:{stringValue:route}},{key:'error.type',value:{stringValue:String(status)}}];
   p.count='18446744073709551615';p.bucketCounts=['18446744073709551615',...Array(14).fill('0')];return p;
 });
 const largeRaw=Buffer.from(JSON.stringify(large));validatedBytes(largeRaw);
 // Conservative upper bound with the maximum route; every 64-bit integer
 // fits in 22 bytes including quotes. Remaining double fields at most 25.
 assert(largeRaw.length<MAX_BODY_BYTES);
 // Derive a strict upper bound by sampling the actual maximum shape:
 const boundedPoint=JSON.stringify(h.histogram.dataPoints[0]).length+15*22+5*25+100;
 assert(2048*boundedPoint+4096<MAX_BODY_BYTES);
 ok('real structural limit covers 2048 permitted series',{routeCount:91,legalBatchBytes:largeRaw.length,upperBoundBytes:2048*boundedPoint+4096,limitBytes:MAX_BODY_BYTES});
 const cleanStart=receipts.length;
 assert.equal(await post(gate.port,base),200);assert.equal(receipts.length,cleanStart+1);
 assert(receipts.at(-1).decoded===expected(base),'physical standard fields mismatch');
 ok('independent clean packet after rejects retains exact values',{physicalReceipts:1});
 // Test full 64-bit preservation in real Collector, not only JS validation.
 const full=clone(),p=point(full);
 p.count='18446744073709551615';p.bucketCounts=['18446744073709551615',...Array(14).fill('0')];
 const fullRaw=Buffer.from(JSON.stringify(full));const fullStart=receipts.length;
 assert.equal(await post(gate.port,fullRaw),200);assert.equal(receipts.length,fullStart+1);
 assert(receipts.at(-1).decoded===expected(fullRaw),'full-width standard fields mismatch');
 ok('real standard 64-bit integer transport preserves all bits',{physicalReceipts:1});
 // Independent availability diagnostics use actual new accepted receipts,
 // not the gate HTTP code or a previous receipt. No value is invented.
 for(const failure of ['partial','reject','redirect']){
   mode=failure;const n=receipts.length,attempt=requests;
   const status=await post(gate.port,base);
   assert.equal(requests,attempt+1);assert.equal(receipts.length,n);assert.equal(verifiedSince(n),'UNAVAILABLE');
   ok('actual downstream '+failure,{upstreamStatus:status,actualAcceptedReceipts:0,state:'UNAVAILABLE'});
 }
 await wait(100);assert.deepEqual([otherConnections,otherBytes,otherRequests],[0,0,0]);
 ok('fixed gRPC endpoint does not follow alternate local destination',{connections:otherConnections,bytes:otherBytes,requests:otherRequests});
 mode='ok';const recovery=receipts.length;assert.equal(await post(gate.port,base),200);
 assert.equal(verifiedSince(recovery,Date.now(),expected(base)),'RECEIVED');assert(receipts.at(-1).decoded===expected(base),'physical standard fields mismatch');
 assert.equal(verifiedSince(recovery,Date.now()+16000),'UNAVAILABLE');
 // Real arrival of stale source timestamps does not make it fresh.
 const stale=clone();for(const m of s(stale).metrics)for(const p of (m.histogram??m.sum).dataPoints){
   p.startTimeUnixNano=String(BigInt(p.startTimeUnixNano)-16000000000n);
   p.timeUnixNano=String(BigInt(p.timeUnixNano)-16000000000n);
 }
 const staleRaw=Buffer.from(JSON.stringify(stale));const staleStart=receipts.length;
 assert.equal(await post(gate.port,staleRaw),200);assert.equal(receipts.length,staleStart+1);
 assert(receipts.at(-1).decoded===expected(staleRaw),'stale packet standard fields mismatch');assert.equal(verifiedSince(staleStart),'UNAVAILABLE');
 ok('new physical recovery and genuinely received stale source unavailable',{state:'RECEIVED',expiredState:'UNAVAILABLE',stalePhysicalReceipts:1,staleState:'UNAVAILABLE'});
 // Actual stopped downstream followed by actual missing UDS: no invented zero.
 for(const session of sessions)session.destroy();await closeServer(grpc);
 const n=receipts.length;const status=await post(gate.port,base);
 assert.equal(receipts.length,n);assert.equal(verifiedSince(n),'UNAVAILABLE');
 ok('physical downstream disconnect',{upstreamStatus:status,actualAcceptedReceipts:0,state:'UNAVAILABLE'});
 collector.kill('SIGTERM');await collectorEnd;
 await assert.rejects(()=>startStrictIngress(dir));
 const oldForwards=gate.counts().forwardAttempts;const lost=await post(gate.port,base);
 assert.equal(lost,503);assert.equal(gate.counts().forwardAttempts,oldForwards);
 ok('missing private receiver cannot forward or fall back',{upstreamStatus:lost,actualAcceptedReceipts:0,state:'UNAVAILABLE'});
 report.gateCounts=gate.counts();
 console.log(JSON.stringify(report,null,2));
}finally{
 if(gate)await gate.close();
 if(collector&&collector.exitCode===null){collector.kill('SIGTERM');await collectorEnd;}
 for(const f of cleanup.reverse()) await f();
 fs.rmSync(dir,{recursive:true,force:true});process.umask(oldUmask);
}
