// Isolated verification only. A supervising harness supplies one known worker
// lifetime; no endpoint, staff access, PID label or multi-instance inventory.
import assert from 'node:assert/strict';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { once } from 'node:events';

export type Snapshot = {received:number, receivedMonotonic:number, observed:number, start:number, last?:number,
  success:number, failure:number, state:number};
type Attr = {key:string,value:{stringValue:string}};
type Point = {timeUnixNano:string,attributes?:Attr[],asDouble?:number,asInt?:string,
  exemplars?:unknown[],flags?:number};
type Metric = {name:string,gauge?:{dataPoints:Point[]},sum?:{isMonotonic:boolean,
  aggregationTemporality:number,dataPoints:Point[]}};
export function decode(raw:string, received:number, receivedMonotonic=performance.now()): Snapshot {
  const body = JSON.parse(raw);
  assert.deepEqual(Object.keys(body),['resourceMetrics']);
  assert.equal(body.resourceMetrics.length,1);
  const rm=body.resourceMetrics[0]; assert.deepEqual(rm.resource.attributes,
    [{key:'service.name',value:{stringValue:'xiaoshuyin-task-expiry'}}]);
  assert.equal(rm.scopeMetrics.length,1);
  const scope=rm.scopeMetrics[0]; assert.equal(scope.scope.name,'xiaoshuyin.task-expiry');
  assert.equal(scope.scope.attributes?.length ?? 0,0);
  const v=new Map<string,number>(), clocks=new Set<string>();
  for(const m of scope.metrics as Metric[]) {
    const key=m.name.replace(/^xiaoshuyin\.worker\.expiry\./,''); assert.equal(m.name,'xiaoshuyin.worker.expiry.'+key);
    assert(['cycles','start_time','last_success_time','state'].includes(key));
    if(key==='cycles'){assert(!m.gauge && m.sum?.isMonotonic && m.sum.aggregationTemporality===2);}
    else assert(m.gauge && !m.sum);
    const points=(m.sum??m.gauge)!.dataPoints;assert.equal(points.length,key==='cycles'?2:1);
    for(const p of points) {
      assert(!(p.exemplars?.length) && !p.flags);clocks.add(p.timeUnixNano);
      let k=key;
      if(key==='cycles') { const a=p.attributes!; assert.equal(a.length,1); assert.equal(a[0]!.key,'result');
        const r=a[0]!.value.stringValue;assert(['success','failure'].includes(r));k=r; }
      else assert.equal(p.attributes?.length??0,0);
      const n=p.asDouble??Number(p.asInt); assert(Number.isFinite(n)&&!v.has(k));v.set(k,n);
    }
  }
  assert.equal(clocks.size,1);const observed=Number(BigInt([...clocks][0]!)/1000000n);
  const start=v.get('start_time')!*1000,last=v.get('last_success_time'),success=v.get('success')!,failure=v.get('failure')!,state=v.get('state')!;
  assert(Number.isSafeInteger(success)&&success>=0&&Number.isSafeInteger(failure)&&failure>=0);
  assert([1,2,3].includes(state)&&start>0 && start<=observed+1 && (success>0)===(last!==undefined));
  assert(last===undefined || (last*1000>=start && last*1000<=observed+1));
  return {received,receivedMonotonic,observed,start,success,failure,state,...(last===undefined?{}:{last:last*1000})};
}
export class Lifetime {
  private seen?:Snapshot;
  private conflicted=false;
  private ended=false;
  // The receipt's local wall/monotonic pair, not an OTLP label or exporter
  // timestamp, anchors elapsed time in this one supervised receiver process.
  private clock?: {wall:number,monotonic:number};
  private clockBroken=false;
  private requiresSuccess?:'STALE'|'UNKNOWN';
  private stepClock(wall:number,monotonic:number) {
    if(!Number.isFinite(wall) || !Number.isFinite(monotonic) || monotonic<0 ||
       (this.clock && monotonic<this.clock.monotonic)) {
      this.clockBroken=true;return false;
    }
    const forwards=!this.clock || wall>=this.clock.wall;
    if(!forwards) this.requiresSuccess??='UNKNOWN';
    this.clock={wall,monotonic};
    return forwards && !this.clockBroken;
  }
  private expired(s:Snapshot,wall:number,monotonic:number) {
    // Use the more conservative wall and physical elapsed ages. A wall
    // rollback (including one before our first status read) cannot renew time.
    const elapsed=Math.max(wall-s.received,monotonic-s.receivedMonotonic);
    return elapsed>20000 || elapsed+s.received-s.observed>20000 ||
      (s.last!==undefined && elapsed+s.received-s.last>30000);
  }
  // A witnessed physical exit with no terminal record invalidates liveness
  // immediately. It cannot tell us why the worker exited.
  witnessedExit() {this.ended=true;}
  private begin:number;
  constructor(supervisedLaunch:number) {this.begin=supervisedLaunch;}
  receive(s:Snapshot) {
    const old=this.seen;
    // Every actual arrival contributes its local clock observation, including
    // a discarded duplicate. Only its payload must be ignored, not evidence
    // of rollback or elapsed age. Never replace the original receipt on replay.
    const clockOK=this.stepClock(s.received,s.receivedMonotonic);
    if(this.clockBroken) return;
    if(old && this.expired(old,s.received,s.receivedMonotonic)) this.requiresSuccess='STALE';
    if(s.start<this.begin || s.observed>s.received+1 || s.start>s.received+1 ||
      (old && s.start!==old.start)) {this.conflicted=true;return;}
    if(old && s.observed<=old.observed) return; // repeat/out-of-order cannot renew the age or undo a terminal
    if(old && (old.state!==1 || s.success<old.success || s.failure<old.failure ||
      (old.last!==undefined && (s.last??0)<old.last))) {this.conflicted=true;return;}
    // A fresh reception alone cannot revive a stale/clock-invalid success.
    // Require a genuinely newer, validated settlement in this same lifetime.
    if(clockOK && s.state===1 && s.failure===0 && s.last!==undefined &&
       (!old || (s.success>old.success && s.last>(old.last??0))) &&
       !this.expired(s,s.received,s.receivedMonotonic)) this.requiresSuccess=undefined;
    this.seen=s;
  }
  status(now:number, sourceExclusive=true, monotonic=performance.now()) {
    this.stepClock(now,monotonic);
    const s=this.seen;
    if(!s || this.conflicted || this.clockBroken || !sourceExclusive ||
       now<s.received || now<s.observed) return 'UNKNOWN';
    if(s.state===3 || s.failure>0) return 'FAILED';
    if(s.state===2) return 'STOPPED';
    if(this.expired(s,now,monotonic)) this.requiresSuccess='STALE';
    if(this.requiresSuccess) return this.requiresSuccess;
    return this.ended || s.last===undefined?'UNKNOWN':'RECENT_SUCCESS';
  }
}
export async function openSink() {
  const samples:Snapshot[]=[], errors:Error[]=[], headers:IncomingHttpHeaders[]=[];
  let hang=false,retryable=false;
  const server=createServer(async(req,res)=>{
    try {
      const buf=[];for await(const b of req) buf.push(b);
      const raw=Buffer.concat(buf).toString();assert(!raw.includes('SENTINEL_WH1'));
      assert.equal(req.method,'POST');assert.equal(req.url,'/v1/metrics');assert.match(req.headers['content-type']??'',/json/);
      assert(!req.headers.authorization && !req.headers.cookie && !JSON.stringify(req.headers).includes('SENTINEL_WH1'));
      headers.push(req.headers);samples.push(decode(raw,Date.now()));if(hang)return;
      if(retryable){res.writeHead(503,{'retry-after':'0'});res.end();return;}
      res.writeHead(200,{'content-type':'application/json'});res.end('{}');
    } catch(e){errors.push(e as Error);res.writeHead(400);res.end();}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const address=server.address();assert(address && typeof address==='object');
  return {samples,headers,errors,endpoint:'http://127.0.0.1:'+address.port+'/v1/metrics',
    hang:()=>{hang=true;}, retryable:()=>{retryable=true;}, connections:()=>new Promise<number>((resolve,reject)=>server.getConnections((e,n)=>e?reject(e):resolve(n))),
    close:()=>new Promise<void>((resolve,reject)=>{server.close(e=>e?reject(e):resolve());server.closeAllConnections();})};
}
