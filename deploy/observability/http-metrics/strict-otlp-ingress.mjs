import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

const templates = new Set([
  '/healthz',
  '/api/v1/ai-runs/:id',
  '/api/v1/auth/logout',
  '/api/v1/auth/wechat',
  '/api/v1/cases',
  '/api/v1/cases/:id',
  '/api/v1/cases/:id/assessments',
  '/api/v1/cases/:id/checkins',
  '/api/v1/cases/:id/close',
  '/api/v1/cases/:id/closure',
  '/api/v1/cases/:id/digital-use/contract/:version/confirm',
  '/api/v1/cases/:id/digital-use/contract/:version/review',
  '/api/v1/cases/:id/digital-use/contract/:version/revise',
  '/api/v1/cases/:id/digital-use/contract/current',
  '/api/v1/cases/:id/digital-use/contract/current/versions',
  '/api/v1/cases/:id/digital-use/contract/drafts',
  '/api/v1/cases/:id/digital-use/contract/drafts/:version',
  '/api/v1/cases/:id/digital-use/contract/examples',
  '/api/v1/cases/:id/digital-use/contract/faq',
  '/api/v1/cases/:id/digital-use/contract/template',
  '/api/v1/cases/:id/digital-use/roleplays',
  '/api/v1/cases/:id/digital-use/roleplays/:sessionId/rate',
  '/api/v1/cases/:id/digital-use/roleplays/:sessionId/select',
  '/api/v1/cases/:id/digital-use/roleplays/:sessionId/turns',
  '/api/v1/cases/:id/followups',
  '/api/v1/cases/:id/goals',
  '/api/v1/cases/:id/goals/current',
  '/api/v1/cases/:id/interventions',
  '/api/v1/cases/:id/interventions/:code/select',
  '/api/v1/cases/:id/messages',
  '/api/v1/cases/:id/messages/initial-statement-receipt',
  '/api/v1/cases/:id/participation-invites',
  '/api/v1/cases/:id/plans/current-draft',
  '/api/v1/cases/:id/plans/propose',
  '/api/v1/cases/:id/problem-formulations/:version/confirm',
  '/api/v1/cases/:id/problem-formulations/:version/corrections',
  '/api/v1/cases/:id/problem-formulations/:version/dispute',
  '/api/v1/cases/:id/problem-formulations/current',
  '/api/v1/cases/:id/recurrences',
  '/api/v1/cases/:id/referrals',
  '/api/v1/cases/:id/referrals/:referralId/accept',
  '/api/v1/cases/:id/referrals/:referralId/decline',
  '/api/v1/cases/:id/return-summary',
  '/api/v1/cases/:id/reviews',
  '/api/v1/cases/:id/scene',
  '/api/v1/cases/:id/scene/nodes/:nodeCode',
  '/api/v1/cases/:id/scene/nodes/:nodeCode/responses',
  '/api/v1/cases/:id/switch-primary',
  '/api/v1/cases/:id/tasks',
  '/api/v1/compliance/guardian-consents',
  '/api/v1/compliance/guardian-consents/requests',
  '/api/v1/compliance/notices',
  '/api/v1/compliance/profile',
  '/api/v1/consents',
  '/api/v1/consents/:id/revoke',
  '/api/v1/data-requests',
  '/api/v1/data-requests/:id',
  '/api/v1/data-requests/:id/download',
  '/api/v1/families',
  '/api/v1/families/:id/members',
  '/api/v1/families/:id/members/:personId',
  '/api/v1/families/current',
  '/api/v1/identity-bindings/bootstrap',
  '/api/v1/identity-bindings/candidate-decision',
  '/api/v1/identity-bindings/pairing-decision',
  '/api/v1/identity-bindings/pending',
  '/api/v1/identity-bindings/session',
  '/api/v1/identity-bindings/status',
  '/api/v1/me',
  '/api/v1/participation-invites/:token',
  '/api/v1/participation-invites/:token/accept',
  '/api/v1/participations/:id',
  '/api/v1/participations/:id/decline',
  '/api/v1/participations/:id/responses',
  '/api/v1/participations/:id/withdraw',
  '/api/v1/participations/self/active',
  '/api/v1/plans/:id',
  '/api/v1/plans/:id/confirm',
  '/api/v1/plans/:id/feasibility',
  '/api/v1/service-entry',
  '/api/v1/staff/capability-grants',
  '/api/v1/staff/capability-grants/:grantId/revoke',
  '/api/v1/staff/cases/:caseId/data-requests',
  '/api/v1/staff/cases/:caseId/data-requests/:requestId/claim',
  '/api/v1/staff/cases/:caseId/data-requests/:requestId/verify-scope',
  '/api/v1/staff/cases/:id/referrals',
  '/api/v1/staff/cases/:id/referrals/:referralId/connected',
  '/api/v1/staff/cases/:id/referrals/:referralId/contacted',
  '/api/v1/staff/cases/:id/referrals/:referralId/unreachable',
  '/api/v1/staff/me',
  '/api/v1/staff/professional-knowledge/candidates',
]);

// Private, single-source local verification ingress, not a general OTLP server.
// Keep this fixed list in sync with the audited H01 producer, never input URLs.
const bounds = Object.freeze([.005,.01,.025,.05,.075,.1,.25,.5,.75,1,2.5,5,7.5,10]);
const methods = new Set(['GET','HEAD','POST','PUT','PATCH','DELETE','CONNECT','OPTIONS','TRACE','_OTHER']);
const maxUint64 = (1n << 64n) - 1n;
export const MAX_BODY_BYTES = 8 * 1024 * 1024;
const deadlineMs = 1000;

function requireValid(ok) { if (!ok) throw Error('METRIC_INPUT_REJECTED'); }
function keys(v, required, optional = []) {
  requireValid(v !== null && typeof v === 'object' && !Array.isArray(v) &&
    Object.getPrototypeOf(v) === Object.prototype);
  requireValid(required.every(k => Object.hasOwn(v,k)) &&
    Object.keys(v).every(k => required.includes(k) || optional.includes(k)));
}
function array(v, min, max) {
  requireValid(Array.isArray(v) && v.length >= min && v.length <= max); return v;
}
function fixed(v, expected) { requireValid(v === expected); return expected; }
function uint(v, stringOnly = false) {
  if (typeof v === 'string') {
    requireValid(/^(0|[1-9][0-9]{0,19})$/.test(v) && BigInt(v) <= maxUint64); return v;
  }
  requireValid(!stringOnly && Number.isSafeInteger(v) && v >= 0); return v;
}
function finite(v) { requireValid(typeof v === 'number' && Number.isFinite(v) && v >= 0); return v; }
function timestamps(p) {
  const startTimeUnixNano = uint(p.startTimeUnixNano,true), timeUnixNano = uint(p.timeUnixNano,true);
  requireValid(BigInt(startTimeUnixNano) > 0n && BigInt(timeUnixNano) >= BigInt(startTimeUnixNano));
  return [startTimeUnixNano,timeUnixNano];
}
function resource(v) {
  keys(v,['attributes']);
  const [a] = array(v.attributes,1,1);
  keys(a,['key','value']); fixed(a.key,'service.name'); keys(a.value,['stringValue']);
  fixed(a.value.stringValue,'xiaoshuyin-api');
  return {attributes:[{key:'service.name',value:{stringValue:'xiaoshuyin-api'}}]};
}
function scope(v) {
  keys(v,['name'],['version']); fixed(v.name,'xiaoshuyin.server.http');
  const s = {name:'xiaoshuyin.server.http'};
  if (Object.hasOwn(v,'version')) s.version = fixed(v.version,'');
  return s;
}
function attributes(v) {
  const seen = new Set(), out = [];
  let status, error;
  for (const a of array(v,3,5)) {
    keys(a,['key','value']); requireValid(!seen.has(a.key)); seen.add(a.key);
    switch (a.key) {
      case 'http.request.method':
        keys(a.value,['stringValue']); requireValid(methods.has(a.value.stringValue));
        out.push({key:'http.request.method',value:{stringValue:a.value.stringValue}}); break;
      case 'http.response.status_code':
        keys(a.value,['intValue']); const n = uint(a.value.intValue);
        requireValid(BigInt(n)>=100n && BigInt(n)<=599n); status=Number(n);
        out.push({key:'http.response.status_code',value:{intValue:n}}); break;
      case 'url.scheme':
        keys(a.value,['stringValue']); requireValid(a.value.stringValue==='http'||a.value.stringValue==='https');
        out.push({key:'url.scheme',value:{stringValue:a.value.stringValue}}); break;
      case 'http.route':
        keys(a.value,['stringValue']); requireValid(templates.has(a.value.stringValue));
        out.push({key:'http.route',value:{stringValue:a.value.stringValue}}); break;
      case 'error.type':
        keys(a.value,['stringValue']); requireValid(typeof a.value.stringValue==='string');
        error=a.value.stringValue; out.push({key:'error.type',value:{stringValue:error}}); break;
      default: requireValid(false);
    }
  }
  requireValid(seen.has('http.request.method')&&seen.has('url.scheme')&&status!==undefined);
  requireValid(status>=500 ? error===String(status) : error===undefined);
  return out;
}
function seriesKey(attrs) {
  return JSON.stringify(attrs.map(a=>[a.key,String(a.value.stringValue??a.value.intValue)]).sort((a,b)=>a[0].localeCompare(b[0])));
}
function histogramPoint(p) {
  keys(p,['attributes','bucketCounts','explicitBounds','count','startTimeUnixNano','timeUnixNano'],['sum','min','max']);
  const attrs=attributes(p.attributes), [startTimeUnixNano,timeUnixNano]=timestamps(p);
  const bucketCounts=array(p.bucketCounts,15,15).map(v=>uint(v));
  const explicitBounds=array(p.explicitBounds,14,14).map((v,i)=>fixed(v,bounds[i]));
  const count=uint(p.count);
  requireValid(bucketCounts.reduce((sum,v)=>sum+BigInt(v),0n)===BigInt(count));
  const out={attributes:attrs,bucketCounts,explicitBounds,count,startTimeUnixNano,timeUnixNano};
  if(Object.hasOwn(p,'sum')) out.sum=finite(p.sum);
  if(Object.hasOwn(p,'min')) out.min=finite(p.min);
  if(Object.hasOwn(p,'max')) out.max=finite(p.max);
  if(out.min!==undefined&&out.max!==undefined)requireValid(out.min<=out.max);
  return out;
}
function controlPoint(p) {
  keys(p,['attributes','startTimeUnixNano','timeUnixNano','asDouble']);
  array(p.attributes,0,0); const [startTimeUnixNano,timeUnixNano]=timestamps(p);
  requireValid(Number.isSafeInteger(p.asDouble)&&p.asDouble>=0);
  return {attributes:[],startTimeUnixNano,timeUnixNano,asDouble:p.asDouble};
}
function metric(m) {
  if (m?.name==='http.server.request.duration') {
    keys(m,['name','unit','histogram']); fixed(m.unit,'s');
    keys(m.histogram,['aggregationTemporality','dataPoints']); fixed(m.histogram.aggregationTemporality,2);
    const dataPoints = array(m.histogram.dataPoints,1,2048).map(histogramPoint);
    requireValid(new Set(dataPoints.map(p=>seriesKey(p.attributes))).size===dataPoints.length);
    return {name:'http.server.request.duration',unit:'s',histogram:{aggregationTemporality:2,dataPoints}};
  }
  keys(m,['name','unit','sum']); fixed(m.name,'xiaoshuyin.http.server.completed'); fixed(m.unit,'{request}');
  keys(m.sum,['aggregationTemporality','isMonotonic','dataPoints']);
  fixed(m.sum.aggregationTemporality,2); fixed(m.sum.isMonotonic,true);
  const [point]=array(m.sum.dataPoints,1,1);
  return {name:'xiaoshuyin.http.server.completed',unit:'{request}',
    sum:{aggregationTemporality:2,isMonotonic:true,dataPoints:[controlPoint(point)]}};
}

// No forwarding until this returns. Unknown keys (even empty), additional
// oneofs, duplicate keys and escaped aliases are rejected as a whole batch.
export function validatedBytes(raw) {
  requireValid(Buffer.isBuffer(raw)&&raw.length>0&&raw.length<=MAX_BODY_BYTES);
  const parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
  keys(parsed,['resourceMetrics']); const [r]=array(parsed.resourceMetrics,1,1);
  keys(r,['resource','scopeMetrics']); const safeResource=resource(r.resource);
  const [s]=array(r.scopeMetrics,1,1); keys(s,['scope','metrics']); const safeScope=scope(s.scope);
  const metrics=array(s.metrics,1,2).map(metric);
  requireValid(metrics.filter(m=>m.name==='xiaoshuyin.http.server.completed').length===1);
  requireValid(new Set(metrics.map(m=>m.name)).size===metrics.length);
  // Bounded expected shape checked above before recursion by stringify.
  requireValid(Buffer.from(JSON.stringify(parsed),'utf8').equals(raw));
  return Buffer.from(JSON.stringify({resourceMetrics:[{resource:safeResource,scopeMetrics:[{scope:safeScope,metrics}]}]}),'utf8');
}
function checkPrivatePath(dir) {
  requireValid(typeof dir==='string'&&path.isAbsolute(dir)&&fs.realpathSync(dir)===dir);
  const root=fs.lstatSync(dir), sock=path.join(dir,'ingress.sock');
  requireValid(root.isDirectory()&&root.uid===process.getuid()&&(root.mode&0o777)===0o700);
  const stat=fs.lstatSync(sock);
  requireValid(stat.isSocket()&&stat.uid===process.getuid()&&(stat.mode&0o077)===0);
  return sock;
}
function headerFraming(req) {
  const headers=Object.create(null);
  for(let i=0;i<req.rawHeaders.length;i+=2){
    const k=req.rawHeaders[i].toLowerCase();
    if(['content-length','transfer-encoding','content-type','content-encoding'].includes(k)){
      requireValid(!Object.hasOwn(headers,k)); headers[k]=req.rawHeaders[i+1];
    }
  }
  requireValid(headers['content-type']==='application/json'&& !Object.hasOwn(headers,'content-encoding'));
  const cl=headers['content-length'],te=headers['transfer-encoding'];
  requireValid((cl!==undefined)!==(te!==undefined));
  if(te!==undefined){fixed(te.toLowerCase(),'chunked');return undefined;}
  requireValid(/^[1-9][0-9]{0,6}$/.test(cl)&&Number(cl)<=MAX_BODY_BYTES);
  return Number(cl);
}
function reply(res,status) {
  if(res.destroyed||res.headersSent)return;
  const body=status===200?'{}':status===400?'{"status":"REJECTED"}':'{"status":"UNAVAILABLE"}';
  res.writeHead(status,{'content-type':'application/json','content-length':Buffer.byteLength(body),
    'cache-control':'no-store',connection:'close'}); res.end(body);
}
function forward(sock, bytes, signal) {
  return new Promise((resolve,reject)=>{
    const q=http.request({socketPath:sock,path:'/v1/metrics',method:'POST',agent:false,signal,
      headers:{'content-type':'application/json','content-length':bytes.length,connection:'close'}},r=>{
      let chunks=[],n=0;
      r.on('data',b=>{n+=b.length;if(n>16384){r.destroy();reject(Error('UNAVAILABLE'));}else chunks.push(b);});
      r.on('aborted',()=>reject(Error('UNAVAILABLE')));r.on('error',reject);
      r.on('end',()=>{
        try{
          requireValid(r.complete&&r.statusCode===200&&r.headers['content-type']==='application/json');
          const v=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
          // Do not accept partial success, unknown success shapes or a missing acknowledgement.
          keys(v,[],['partialSuccess']);
          // Official 0.167.0 emits this empty success object on ordinary acceptance.
          if(Object.hasOwn(v,'partialSuccess'))keys(v.partialSuccess,[]);
          resolve();
        }catch{reject(Error('UNAVAILABLE'));}
      });
    });
    q.on('error',reject);q.end(bytes);
  });
}
export async function startStrictIngress(privateDir) {
  // Missing/unverifiable socket is a hard startup failure; no fallback.
  checkPrivatePath(privateDir);
  let busy=false, active=null;
  const counts={rejected:0,forwardAttempts:0,collectorAcknowledged:0,unavailable:0};
  const server=http.createServer({maxHeaderSize:8192,headersTimeout:deadlineMs,
    requestTimeout:deadlineMs,connectionsCheckingInterval:100,keepAliveTimeout:1},async(req,res)=>{
    if(busy){counts.unavailable++;reply(res,503);return;}
    busy=true;
    const begun=performance.now(), aborter=new AbortController();active=aborter;
    const timer=setTimeout(()=>{
      aborter.abort();counts.unavailable++;reply(res,503);
      if(!req.complete)req.destroy();
    },deadlineMs);
    const abandon=()=>aborter.abort();
    res.once('close',abandon);
    try{
      let length;
      try{
        requireValid(req.method==='POST'&&req.url==='/v1/metrics');
        length=headerFraming(req);
      }catch{counts.rejected++;reply(res,400);return;}
      let bytes;
      try{
        let size=0;const chunks=[];
        for await(const chunk of req){
          requireValid(!aborter.signal.aborted);
          size+=chunk.length;requireValid(size<=MAX_BODY_BYTES);chunks.push(chunk);
        }
        requireValid(req.complete&&(length===undefined||size===length));
        bytes=validatedBytes(Buffer.concat(chunks));
      }catch{if(!aborter.signal.aborted){counts.rejected++;reply(res,400);}return;}
      if(aborter.signal.aborted)return;
      if(performance.now()-begun>=deadlineMs){counts.unavailable++;reply(res,503);return;}
      try{
        const sock=checkPrivatePath(privateDir);
        counts.forwardAttempts++;
        await forward(sock,bytes,aborter.signal);
        if(!aborter.signal.aborted){counts.collectorAcknowledged++;reply(res,200);}
      }catch{if(!aborter.signal.aborted){counts.unavailable++;reply(res,503);}}
    }finally{clearTimeout(timer);res.removeListener('close',abandon);active=null;busy=false;}
  });
  // Fixed errors without raw parser exception/payload. No implicit 100 Continue.
  server.on('clientError',(_error,socket)=>{counts.rejected++;if(socket.writable)socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');else socket.destroy();});
  server.on('checkContinue',(req,res)=>{counts.rejected++;reply(res,400);});
  server.on('checkExpectation',(req,res)=>{counts.rejected++;reply(res,400);});
  // The 1s budget also covers clients that have not finished sending headers.
  // This timer is absolute, not renewed by a stream of partial bytes.
  server.on('connection',socket=>{
    const deadline=setTimeout(()=>socket.destroy(),deadlineMs);
    socket.once('close',()=>clearTimeout(deadline));
  });
  server.maxConnections=4;
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  return {port:server.address().port, counts:()=>({...counts}),
    async close(){active?.abort();server.closeAllConnections();await new Promise(r=>server.close(r));}};
}
