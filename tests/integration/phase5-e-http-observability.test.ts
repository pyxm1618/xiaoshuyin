import { createRequire } from 'node:module';
import pg from 'pg';
import { createServer, Agent, request, type Server } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installHttpObservability, httpMetricBounds } from '../../apps/server/api/src/http-observability.js';
import { buildApp } from '../../apps/server/api/src/app.js';
import type { FastifyInstance } from 'fastify';
const requireApi = createRequire(new URL('../../apps/server/api/package.json', import.meta.url));
const fastify = requireApi('fastify') as () => FastifyInstance;
const closing: (() => Promise<unknown>)[] = [];
beforeEach(()=>{for(const key of Object.keys(process.env)) if(/^OTEL_/i.test(key)) vi.stubEnv(key,undefined);});
afterEach(async()=>{try{while(closing.length) await closing.pop()?.();}finally{vi.unstubAllEnvs();}});
type KV = {key:string;value:{stringValue?:string;intValue?:number|string}};
type Point = {attributes:KV[];count?:number;bucketCounts?:number[];explicitBounds?:number[];startTimeUnixNano:string;timeUnixNano:string;asDouble?:number};
type Metric = {name:string;histogram?:{dataPoints:Point[]};sum?:{dataPoints:Point[]}};
type Packet = {resourceMetrics:[{resource:{attributes:KV[]};scopeMetrics:[{scope:{name:string};metrics:Metric[]}]}]};
const sourceEpoch = new WeakMap<Packet,string>();
let receiverCount=0;
async function receiver() {
  const id=++receiverCount;let generation=0;
  const packets:Packet[] = [], wire:string[] = [];
  let mode:'ok'|'hold'|'drip'|'partial'|'fail'|'redirect'='ok', onArrival=()=>{};
  let open=0, attempts=0, redirectTarget='';
  const srv=createServer(async(req,res)=>{
    const chunks=[]; for await(const c of req) chunks.push(c);
    const raw=Buffer.concat(chunks).toString(); attempts++; wire.push(JSON.stringify(req.headers)+raw);
    expect(req.method).toBe('POST'); expect(req.url).toBe('/v1/metrics');
    expect(req.headers['content-type']).toContain('application/json');
    if(mode!=='ok')generation++;
    if(mode==='ok'){
      const fwd=process.env.H01_VERIFIED_COLLECTOR;
      if(fwd && /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/v1\/metrics$/.test(fwd)) {
        const ack=await fetch(fwd,{method:'POST',headers:{'content-type':'application/json'},body:raw,redirect:'error',signal:AbortSignal.timeout(900)});
        if(ack.status!==200 || (await ack.json()).partialSuccess?.rejectedDataPoints>0){generation++;res.writeHead(503);res.end();return;}
      }
      const p:Packet=JSON.parse(raw);sourceEpoch.set(p,id+':'+generation);packets.push(p);res.writeHead(200,{'Content-Type':'application/json'});res.end('{}');}
    if(mode==='fail'){res.writeHead(503);res.end();}
    if(mode==='partial'){res.writeHead(200,{'Content-Type':'application/json'});res.end('{"partialSuccess":{"rejectedDataPoints":"1"}}');}
    if(mode==='redirect'){res.writeHead(307,{Location:redirectTarget});res.end();}
    if(mode==='hold'||mode==='drip'){
      open++;let drip:ReturnType<typeof setInterval>|undefined;
      if(mode==='drip'){res.writeHead(200,{'Content-Type':'application/json'});res.write(' ');drip=setInterval(()=>res.write(' '),60);}
      res.once('close',()=>{if(drip)clearInterval(drip);open--;});
    }
    onArrival();
  });
  await listen(srv);
  return {packets,wire,url:'http://127.0.0.1:'+(srv.address() as AddressInfo).port+'/v1/metrics',
    setMode(m:typeof mode,target=''){mode=m;redirectTarget=target;}, get open(){return open;}, get attempts(){return attempts;},
    arrival(){return new Promise<void>(r=>{onArrival=r;});} };
}
async function listen(s:Server){s.listen(0,'127.0.0.1'); await once(s,'listening'); closing.push(async()=>{s.closeAllConnections();await new Promise<void>(r=>s.close(()=>r()));});}
async function rawStatus(base:string,path:string,agent?:Agent,onSocket?:(socket:object)=>void) {
  return new Promise<number|undefined>((resolve,reject)=>{
    const q=request(base+path,{agent},res=>{res.resume();res.once('end',()=>resolve(res.statusCode));res.once('error',reject);});
    q.on('socket',socket=>onSocket?.(socket));q.once('error',reject);q.end();
  });
}
async function host(url:string, other: NodeJS.ProcessEnv={}) {
  const app=fastify(), independentStarts=new WeakMap<object,number>(),timings:number[]=[];
  app.addHook('onRequest',(req,_res,next)=>{independentStarts.set(req,performance.now());next();});
  app.addHook('onResponse',(req,_res,next)=>{timings.push((performance.now() - independentStarts.get(req)!)/1000);next();});
  const ctl=installHttpObservability(app,{XSY_HTTP_METRICS_ENDPOINT:url,...other});
  app.get('/api/v1/cases/:id',async(req,reply)=>{
    const id=(req.params as {id:string}).id;
    await delay(id.startsWith('slow')?135:14);
    if(id.startsWith('bad')) {const error=new Error('SENTINEL_H01_EXCEPTION_MESSAGE');error.name='SENTINEL_H01_EXCEPTION_NAME';throw error;}
    return reply.code(id.startsWith('new')?201:200).send({label:'SENTINEL_H01_RESPONSE'});
  });
  app.get('/SENTINEL_H01_INTERNAL_LABEL',async()=>({ok:true}));
  const base=await app.listen({port:0,host:'127.0.0.1'}); closing.push(()=>app.close());
  return {app,base,ctl,timings};
}
function extract(p:Packet) {
  const r=p.resourceMetrics;expect(r).toHaveLength(1);
  expect(r[0].resource.attributes).toEqual([{key:'service.name',value:{stringValue:'xiaoshuyin-api'}}]);
  const s=r[0].scopeMetrics;expect(s).toHaveLength(1);expect(s[0].scope.name).toBe('xiaoshuyin.server.http');
  const metrics=s[0].metrics;
  const ctrl=metrics.find(m=>m.name==='xiaoshuyin.http.server.completed')!.sum!.dataPoints[0]!;
  return {ctrl, points:metrics.find(m=>m.name==='http.server.request.duration')?.histogram?.dataPoints??[]};
}
function attr(p:Point){return Object.fromEntries(p.attributes.map(a=>[a.key, a.value.stringValue ?? Number(a.value.intValue)]));}
function snap(p:Packet, at=Date.now(), receipt=at, complete=true) {return {p,at,receipt,complete,source:sourceEpoch.get(p)};}
// Offline single-source consumer. Operates only on accepted complete samples,
// not application claims. A producer reset, time gap or unknown series is not 0.
function window(a:ReturnType<typeof snap>|null,b:ReturnType<typeof snap>|null,now:number) {
 if(!a||!b||!a.source||a.source!==b.source||!a.complete||!b.complete||b.at<=a.at||b.at-a.at>15000||b.receipt<a.receipt||b.receipt-a.receipt>15000||now-b.receipt>15000||now<b.receipt||now-b.at>15000||b.at>now)return null;
 const x=extract(a.p),y=extract(b.p),t=(p:Point)=>Number(BigInt(p.timeUnixNano)/1000000n);
 if(now<t(y.ctrl)||now-t(y.ctrl)>15000||t(y.ctrl)<=t(x.ctrl)||t(y.ctrl)-t(x.ctrl)>15000||Math.abs(t(y.ctrl)-b.at)>15000||Math.abs(t(x.ctrl)-a.at)>15000||y.ctrl.startTimeUnixNano!==x.ctrl.startTimeUnixNano)return null;
 const key=(p:Point)=>JSON.stringify(Object.entries(attr(p)).sort()),prev=new Map(x.points.map(p=>[key(p),p])),seen=new Set<string>();
 let count=0,errors=0;const buckets=Array<number>(httpMetricBounds.length+1).fill(0);
 for(const p of y.points){const k=key(p), old=prev.get(k), labels=attr(p);
   if(seen.has(k)||'otel.metric.overflow' in labels||JSON.stringify(p.explicitBounds)!==JSON.stringify(httpMetricBounds)||!p.bucketCounts||p.bucketCounts.length!==buckets.length||
    (old && (old.startTimeUnixNano!==p.startTimeUnixNano||JSON.stringify(old.explicitBounds)!==JSON.stringify(p.explicitBounds)))||
    (!old && BigInt(p.startTimeUnixNano)<BigInt(x.ctrl.timeUnixNano)))return null;
   seen.add(k);const n=Number(p.count)-Number(old?.count??0);let local=0;
   for(let i=0;i<buckets.length;i++){const d=Number(p.bucketCounts[i])-Number(old?.bucketCounts?.[i]??0);if(!Number.isSafeInteger(d)||d<0)return null;local+=d;buckets[i]!+=d;}
   if(n!==local||!Number.isSafeInteger(n)||n<0)return null;count+=n;
   if(Number(labels['http.response.status_code'])>=500)errors+=n;
 }
 if([...prev.keys()].some(k=>!seen.has(k))||count!==Number(y.ctrl.asDouble)-Number(x.ctrl.asDouble))return null;
 const quantile=(q:number)=>{if(!count)return null;let s=0;const idx=buckets.findIndex(n=>(s+=n)>=Math.ceil(count*q));return [httpMetricBounds[idx-1]??0,httpMetricBounds[idx]??Infinity];};
 return {count,errors,rate:count?errors/count:null,ranges:[.5,.95,.99].map(quantile)};
}
describe('Phase 5 E ordinary HTTP observations: local OTLP/HTTP, not staff, tracing or billing',()=>{
 it('counts completed real TCP requests, classifies by trusted template and socket, bounds percentiles and discloses no injected fields',async()=>{
  const r=await receiver(),h=await host(r.url);expect(h.ctl).toBeTruthy();
  // Seed actual series. Cumulative first-point starts are independently checked.
  const probes={Forwarded:'proto=SENTINEL_H01_PROTO', 'X-Forwarded-Proto':'https',Cookie:'SENTINEL_H01_COOKIE',Authorization:'SENTINEL_H01_TOKEN','X-Canary':'SENTINEL_H01_HEADER'};
  const hit=(path:string)=>fetch(h.base+path+'?q=SENTINEL_H01_QUERY',{headers:probes}).then(async v=>{await v.text();return v.status;});
  for(const x of ['plain','new','bad'])await hit('/api/v1/cases/'+x);
  await hit('/unknown/SENTINEL_H01_PATH');await hit('/SENTINEL_H01_INTERNAL_LABEL');
  await h.ctl!.sample();const a=snap(r.packets.at(-1)!);const priorSamples=h.timings.length;
  const statuses:number[]=[];
  // Serial local requests make latency measurement independent of fan-out.
  for(let i=0;i<204;i++){const id=i<160?'plain':i<170?'new':i<185?'bad':'slow';statuses.push(await hit('/api/v1/cases/'+id+'SENTINEL_H01_'+i));}
  statuses.push(await hit('/unknown/SENTINEL_H01_PATH'),await hit('/SENTINEL_H01_INTERNAL_LABEL'));
  await h.ctl!.sample();const end=snap(r.packets.at(-1)!);
  const stats=window(a,end,Date.now());expect(stats?.count).toBe(statuses.length);expect(stats?.errors).toBe(15);expect(stats?.rate).toBe(15/206);
  const measured=h.timings.slice(priorSamples).sort((a,b)=>a-b);expect(measured).toHaveLength(206);
  for(const [i,q] of [.5,.95,.99].entries()){const rank=measured[Math.ceil(q*measured.length)-1]!;expect(rank).toBeGreaterThanOrEqual(stats!.ranges[i]![0]);expect(rank).toBeLessThanOrEqual(stats!.ranges[i]![1]);}
  expect(stats?.ranges[0]![1]).toBeLessThanOrEqual(.1);expect(stats?.ranges[1]![0]).toBeGreaterThanOrEqual(.1);expect(stats?.ranges[2]![0]).toBeGreaterThanOrEqual(.1);
  const points=extract(end.p).points;for(const point of points){const fields=attr(point),status=Number(fields['http.response.status_code']);
    expect(Object.keys(fields).sort()).toEqual(['http.request.method','http.response.status_code','url.scheme',...(fields['http.route']?['http.route']:[]),...(status>=500?['error.type']:[])].sort());
    expect(fields['url.scheme']).toBe('http');expect(fields['http.request.method']).toBe('GET');
    if(status>=500)expect(point.attributes.find(n=>n.key==='error.type')?.value).toEqual({stringValue:String(status)});
    else expect(fields).not.toHaveProperty('error.type');if(status===404)expect(fields['http.route']).toBeUndefined();
    if(fields['http.route'])expect(fields['http.route']).toBe('/api/v1/cases/:id');
    expect(point).not.toHaveProperty('exemplars');
  }
  for(const status of [200,201,404,500])expect(points.some(p=>attr(p)['http.response.status_code']===status)).toBe(true);
  expect(r.wire.join('')).not.toMatch(/SENTINEL_H01/i);expect(points.length).toBeLessThanOrEqual(6);
  await delay(3);await h.ctl!.sample();const next=snap(r.packets.at(-1)!);const zero=window(end,next,Date.now());expect(zero).toEqual({count:0,errors:0,rate:null,ranges:[null,null,null]});
  expect(window(null,end,Date.now())).toBeNull();expect(window(end,next,Date.now()+16000)).toBeNull();expect(window(next,end,Date.now())).toBeNull();
  expect(window(end,{...next,complete:false},Date.now())).toBeNull();
 });
 it('is disabled for missing/bad endpoint and unsafe exporter environment; blocked, partial and redirect never establish a good window',async()=>{
  const r=await receiver(),other=await receiver(),disabled=await host(r.url,{OTEL_EXPORTER_OTLP_HEADERS:'x-canary=SENTINEL_H01_HEADERS',OTEL_RESOURCE_ATTRIBUTES:'host.name=SENTINEL_H01_HOST'});
  expect(disabled.ctl).toBeUndefined();expect((await fetch(disabled.base+'/api/v1/cases/x')).status).toBe(200);expect(r.attempts).toBe(0);
  for(const url of ['',r.url+'?q=x',r.url.replace('127.0.0.1','localhost')]){const app=fastify();expect(installHttpObservability(app,{XSY_HTTP_METRICS_ENDPOINT:url})).toBeUndefined();await app.close();}
  const h=await host(r.url);await fetch(h.base+'/api/v1/cases/x');await h.ctl!.sample();const initial=r.packets.length, beforeFailure=snap(r.packets.at(-1)!);
  for(const mode of ['partial','fail','redirect'] as const){r.setMode(mode,other.url);await h.ctl!.sample();expect((await fetch(h.base+'/api/v1/cases/x')).status).toBe(200);}
  expect(r.packets.length).toBe(initial);expect(other.attempts).toBe(0);
  r.setMode('ok');await h.ctl!.sample();expect(window(beforeFailure,snap(r.packets.at(-1)!),Date.now())).toBeNull();
  r.setMode('hold');const arrived=r.arrival();const pending=h.ctl!.sample();await arrived;
  expect(r.open).toBe(1);expect((await fetch(h.base+'/api/v1/cases/live')).status).toBe(200);
  const t=performance.now();await h.app.close();await pending;await expect.poll(()=>r.open).toBe(0);expect(performance.now()-t).toBeLessThan(1500);
 });
 it('distinguishes real idle zero, restart, wrong epoch, partial source and unknown methods without cross-instance attribution',async()=>{
  const r1=await receiver(),r2=await receiver(),a=await host(r1.url),b=await host(r2.url);
  await a.ctl!.sample();const s1=snap(r1.packets.at(-1)!);await delay(7);await a.ctl!.sample();const s2=snap(r1.packets.at(-1)!);
  expect(window(s1,s2,Date.now())).toEqual({count:0,errors:0,rate:null,ranges:[null,null,null]});
  expect(window(s2,s2,Date.now())).toBeNull();
  const resp=await fetch(b.base+'/unknown/private-SENTINEL_H01_PATH',{method:'PROPFIND'});await resp.text();await b.ctl!.sample();
  const other=snap(r2.packets.at(-1)!);expect(extract(other.p).ctrl.asDouble).toBe(1);
  expect(extract(other.p).points.map(p=>attr(p)['http.request.method'])).toEqual(['_OTHER']);
  expect(window(s1,other,Date.now())).toBeNull();
  expect(window(s1,{...s2,at:Date.now()+30000},Date.now())).toBeNull();
  // New metrics must account for the first observation in a previously unused group.
  await fetch(a.base+'/api/v1/cases/first');await a.ctl!.sample();const fresh=snap(r1.packets.at(-1)!);
  expect(window(s2,fresh,Date.now())?.count).toBe(1);expect(r1.wire.join('')).not.toContain('SENTINEL_H01');
  const malformed=structuredClone(fresh);extract(malformed.p).points[0]!.bucketCounts![0]!+=1;
  expect(window(s2,malformed,Date.now())).toBeNull();
  const reset=structuredClone(fresh);extract(reset.p).ctrl.startTimeUnixNano='1';
  expect(window(s2,reset,Date.now())).toBeNull();
 });
 it('bounds physical export lifetime even when a receiver drips bytes and the ordinary HTTP path continues',async()=>{
  const r=await receiver(),h=await host(r.url);
  await fetch(h.base+'/api/v1/cases/first');r.setMode('drip');
  const arrival=r.arrival(),started=performance.now(),sample=h.ctl!.sample();await arrival;
  expect(r.open).toBe(1);expect((await fetch(h.base+'/api/v1/cases/still-ok')).status).toBe(200);
  await sample.catch(()=>undefined);await expect.poll(()=>r.open,{timeout:400}).toBe(0);expect(performance.now()-started).toBeLessThan(1500);
  expect(r.packets).toHaveLength(0);r.setMode('ok');await h.ctl!.sample();
  const first=snap(r.packets.at(-1)!);expect(window(null,first,Date.now())).toBeNull();
  await delay(4);await h.ctl!.sample();expect(window(first,snap(r.packets.at(-1)!),Date.now())?.count).toBe(0);
 });
 it('limits real series growth: SDK overflow prevents precise windows without changing request success',async()=>{
  const r=await receiver(),app=fastify(), ctl=installHttpObservability(app,{XSY_HTTP_METRICS_ENDPOINT:r.url})!;
  app.route({method:['GET','POST','PUT','PATCH','DELETE','HEAD'],url:'/api/v1/cases/:id',exposeHeadRoute:false,handler:(q,reply)=>reply.code(Number((q.params as {id:string}).id)).send()});
  const base=await app.listen({port:0,host:'127.0.0.1'});closing.push(()=>app.close());await ctl.sample();const initial=snap(r.packets.at(-1)!);
  const agent=new Agent({keepAlive:true,maxSockets:35});closing.push(async()=>{agent.destroy();});
  for(const method of ['GET','POST','PUT','PATCH','DELETE','HEAD']){
    for(let chunk=0;chunk<7;chunk++)await Promise.all(Array.from({length:50},async(_,i)=>{
      const status=220+chunk*50+i;const code=await new Promise<number|undefined>((resolve,reject)=>{const q=request(base+'/api/v1/cases/'+status,{method,agent},resp=>{resp.resume();resp.once('end',()=>resolve(resp.statusCode));resp.once('error',reject);});q.once('error',reject);q.end();});expect(code).toBe(status);
    }));
  }
  await ctl.sample();const final=snap(r.packets.at(-1)!);const d=extract(final.p);
  expect(d.ctrl.asDouble).toBe(2100);expect(d.points.length).toBeLessThanOrEqual(2049);
  expect(d.points.some(p=>p.attributes.some(a=>a.key==='otel.metric.overflow'))).toBe(true);
  expect(window(initial,final,Date.now())).toBeNull();
 });
 it('counts direct router errors, ordinary responses and reuse exactly once; unfinished responses remain excluded',async()=>{
  const r=await receiver(),app=fastify(),ctl=installHttpObservability(app,{XSY_HTTP_METRICS_ENDPOINT:r.url})!;
  app.get('/api/v1/cases/:id',async q=>{if((q.params as {id:string}).id==='bad')throw Error('SENTINEL_H01_ROUTER_500');return {ok:true};});
  let markClosed:()=>void=()=>{};const serverClosed=new Promise<void>(resolve=>{markClosed=resolve;});
  app.get('/SENTINEL_H01_ABORT',(_q,reply)=>{
   reply.hijack();
   reply.raw.once('close',markClosed);
   reply.raw.writeHead(200,{'content-length':'2048'});reply.raw.write('SENTINEL_H01_PARTIAL');
  });
  const base=await app.listen({port:0,host:'127.0.0.1'});closing.push(()=>app.close());
  const agent=new Agent({keepAlive:true,maxSockets:1});closing.push(async()=>agent.destroy());
  await ctl.sample();const initial=snap(r.packets.at(-1)!);
  const sockets=new Set<object>(),responses=[];
  for(let i=0;i<2;i++)responses.push(await rawStatus(base,'/api/v1/cases/SENTINEL_H01_REPEAT',agent,socket=>sockets.add(socket)));
  expect(sockets.size).toBe(1);
  responses.push(await rawStatus(base,'/api/v1/cases/%',agent));
  responses.push(await rawStatus(base,'/api/v1/cases/'+ 'a'.repeat(150)+'SENTINEL_H01_LONG',agent));
  responses.push(await rawStatus(base,'/SENTINEL_H01_UNMATCHED',agent));
  responses.push(await rawStatus(base,'/api/v1/cases/bad',agent));
  expect(responses).toEqual([200,200,400,414,404,500]);
  // Deliberately terminate the client after it receives only part of the
  // declared body. The raw server closes without emitting a valid finish.
  await new Promise<void>((resolve,reject)=>{
    const q=request(base+'/SENTINEL_H01_ABORT',{agent},res=>{res.once('data',()=>res.destroy());res.once('close',resolve);res.once('error',()=>{});});
    q.once('error',reject);q.end();
  });await serverClosed;
  await ctl.sample();const final=snap(r.packets.at(-1)!);const data=extract(final.p);
  expect(window(initial,final,Date.now())?.count).toBe(responses.length);
  expect(extract(final.p).ctrl.asDouble).toBe(6);
  expect(data.points.map(p=>[attr(p)['http.response.status_code'],p.count]).sort()).toEqual([[200,2],[400,1],[404,1],[414,1],[500,1]]);
  for(const p of data.points){const a=attr(p);if([400,404,414].includes(Number(a['http.response.status_code'])))expect(a).not.toHaveProperty('http.route');if(a['http.response.status_code']===500)expect(a['error.type']).toBe('500');else expect(a).not.toHaveProperty('error.type');}
  await delay(4);await ctl.sample();expect(window(final,snap(r.packets.at(-1)!),Date.now())?.count).toBe(0);
  expect(r.wire.join('')).not.toContain('SENTINEL_H01');
 },15000);
 it('uses the existing full application and real HTTP, without adding a metrics endpoint or changing access',async()=>{
  const db = new pg.Client({connectionString:process.env.DATABASE_URL});await db.connect();
  try{const role=await db.query("select current_user, rolsuper, rolbypassrls, current_setting('server_version_num') as version from pg_roles where rolname=current_user");expect(role.rows[0].rolsuper).toBe(false);expect(role.rows[0].rolbypassrls).toBe(false);expect(Number(role.rows[0].version)).toBeGreaterThanOrEqual(180000);}
  finally{await db.end();}
  const r=await receiver(),app=await buildApp({env:{...process.env,XSY_HTTP_METRICS_ENDPOINT:r.url}});
  closing.push(()=>app.close());const base=await app.listen({port:0,host:'127.0.0.1'});
  expect((await fetch(base+'/healthz')).status).toBe(200);
  expect(await rawStatus(base,'/api/v1/cases/%')).toBe(400);
  expect((await fetch(base+'/api/v1/me')).status).toBe(401);
  expect(await rawStatus(base,'/api/v1/cases/%')).toBe(400);
  expect(app.hasRoute({method:'GET',url:'/metrics'})).toBe(false);
  const unchanged=await buildApp({env:{...process.env,XSY_HTTP_METRICS_ENDPOINT:''}});closing.push(()=>unchanged.close());const old=await unchanged.listen({host:'127.0.0.1',port:0});
  const untouched=await fetch(old+'/metrics'),observed=await fetch(base+'/metrics');expect(untouched.status).toBe(401);expect(observed.status).toBe(untouched.status);
  expect((await observed.json()).code).toBe((await untouched.json()).code);
  await expect.poll(()=>r.packets.length,{timeout:14000}).toBeGreaterThan(0);
  const data=extract(r.packets.at(-1)!);expect(data.ctrl.asDouble).toBe(5);
  expect(data.points.map(p=>[attr(p)['http.response.status_code'],p.count]).sort()).toEqual([[200,1],[400,2],[401,1],[401,1]]);
 },20000);
});
