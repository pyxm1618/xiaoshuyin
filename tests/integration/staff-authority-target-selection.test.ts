import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { buildApp } from '../../apps/server/api/src/app.js';
import { createAdminPool } from '../setup/db.js';
import { createGoalResponsibilityTestDatabase } from '../setup/goal-responsibility-database.js';

// The existing authorized 017 candidate list intentionally fails closed on
// incompatible legacy fixtures in other suites. Test this entire C3 chain in
// its own migrated database, without changing those fixtures or the production
// list. All pools and the actual server must capture the isolated URLs.
let closeDatabase:(()=>Promise<void>)|undefined;
beforeAll(async()=>{
  closeDatabase=await createGoalResponsibilityTestDatabase();
  // Exercise the server's normal JIT-on connection default, even when the
  // integration root database or a local test cluster deliberately disables it.
  // The helper owns this unique, newly migrated synthetic database only.
  const admin=createAdminPool();
  try{
    const db=(await admin.query<{name:string}>('SELECT current_database() AS name')).rows[0]?.name;
    if(!db||!/^xsy_goal_responsibility_[0-9a-f]{32}$/.test(db))throw new Error('C3 requires its own synthetic database');
    await admin.query(`ALTER DATABASE "${db}" SET jit TO on`);
  }finally{await admin.end();}
});
afterAll(async()=>{await closeDatabase?.();});

const targetPath='/api/v1/staff/capability-grants/targets';
const prefix=`c3_target_${randomUUID().slice(0,8)}_`;
describe('C3 target selection true TCP and ordinary database authorization',()=>{
  let admin:pg.Pool;
  let app:Awaited<ReturnType<typeof buildApp>>;
  let origin:string;
  let actor:{token:string;accountId:string;personId:string};
  const headers=()=>({authorization:`Bearer ${actor.token}`});
  beforeAll(async()=>{
    admin=createAdminPool();app=await buildApp();
    origin=await app.listen({host:'127.0.0.1',port:0});
    const r=await fetch(`${origin}/api/v1/auth/wechat`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code:prefix+'operator'})});
    expect(r.status).toBe(200);
    const json=await r.json() as any;
    actor={token:json.sessionToken,accountId:json.accountId,personId:json.person.id};
    await admin.query(`INSERT INTO staff_assignments(account_id,person_id,capability,scope_type,granted_by_account_id,valid_from) VALUES($1,$2,'SERVICE_CONTROL','GLOBAL',$1,clock_timestamp()-interval '1 minute')`,[actor.accountId,actor.personId]);
  });
  afterAll(async()=>{
    try{if(actor) await admin.query('DELETE FROM staff_assignments WHERE account_id=$1',[actor.accountId]);}
    finally{try{if(app) await app.close();}finally{await admin?.end();}}
  });
  it('T013 missing deployment source fails closed 503 for a currently authorized operator',async()=>{
    const r=await fetch(origin+targetPath,{headers:headers()});
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({code:'DEPENDENCY_UNAVAILABLE'});
    expect(r.headers.get('cache-control')).toBe('private, no-store');
  });
});

import type { StaffTargetSelectionActor, StaffTargetSelectionSnapshot, StaffTargetSelectionSource } from '../../apps/server/api/src/staff-authority/target-selection.js';
import pg from 'pg';
import { request as rawRequest } from 'node:http';
import { signToken, verifyToken } from '../../apps/server/api/src/auth/session-token.js';

type Actor = { token:string; accountId:string; personId:string };
type Permit=StaffTargetSelectionSnapshot['permissions'][number];
const identity=(a:Actor)=>({accountId:a.accountId,personId:a.personId});
const asDate=(ms:number)=>new Date(Date.now()+ms).toISOString();
const proofWindow=()=>({validFrom:asDate(-60_000),validUntil:asDate(10_000)});

// Test-only deployment authority. Registration and operation permits are held
// independently from physical rows. Exact target identity and Case proofs are
// actually checked and held in a separate isolated database transaction;
// neither the candidate choice nor a returned assignment is an enrollment.
class SyntheticDeployment implements StaffTargetSelectionSource {
  readonly environmentId='isolated-c3-test';
  registered=new Map<string,Actor>();
  cases=new Map<string,{caseId:string;familyId:string}>();
  operator:StaffTargetSelectionActor|undefined;
  permits:Permit[]=[];
  aliases:StaffTargetSelectionSnapshot['labels']=[];
  revision=1;
  calls=0;
  liveLeases=0;
  available=true;
  corrupt:(snapshot:StaffTargetSelectionSnapshot)=>void=()=>{};
  beforeAcquire:((signal:AbortSignal)=>Promise<void>)|undefined;
  afterProof:((signal:AbortSignal)=>Promise<void>)|undefined;
  beforeRelease:((signal:AbortSignal)=>Promise<void>)|undefined;
  afterRelease:((signal:AbortSignal)=>Promise<void>)|undefined;
  constructor(private readonly admin:pg.Pool){}
  setPermits(permits:Permit[]){
    this.permits=permits;
    this.aliases=permits.map(p=>({accountId:p.target.accountId,personId:p.target.personId,id:p.aliasId,
      label:p.choice.displayLabel,approvalRef:`approved-alias-${p.aliasId}`,action:p.choice.action,
      capability:p.target.capability,scope:p.target.scope,...proofWindow()}));
    this.revision++;
  }
  async acquire(actor:Readonly<StaffTargetSelectionActor>,signal:AbortSignal){
    this.calls++;
    if(!this.available || !this.operator || JSON.stringify(actor)!==JSON.stringify(this.operator)) return null;
    if(this.beforeAcquire)await this.beforeAcquire(signal);
    if(signal.aborted)return null;
    const exactRevision=this.revision;
    const tx=await this.admin.connect();let released=false;
    let cleanup:Promise<void>|undefined;
    const releasePhysical=()=>cleanup??=(async()=>{released=true;try{await tx.query('ROLLBACK');}finally{signal.removeEventListener('abort',cancel);tx.release();this.liveLeases--;}})();
    const cancel=()=>{void releasePhysical().catch(()=>{});};
    this.liveLeases++;
    try{
      await tx.query('BEGIN'); await tx.query('SET LOCAL statement_timeout=1500; SET LOCAL transaction_timeout=5000');
      const people:StaffTargetSelectionSnapshot['people']=[];
      const requested=new Set(this.permits.map(p=>p.target.accountId));
      for(const p of this.registered.values()){
        if(!requested.has(p.accountId))continue;
        const row=await tx.query<{status:string}>(`SELECT a.status FROM accounts a JOIN persons p ON p.account_id=a.id WHERE a.id=$1 AND p.id=$2 FOR SHARE OF a,p NOWAIT`,[p.accountId,p.personId]);
        if(row.rows.length!==1){await releasePhysical();return null;}
        people.push({...identity(p),staffEnrollmentRef:`enrolled-staff-${p.personId}`,identityRef:`physical-pair-${p.accountId}`,active:row.rows[0]?.status==='ACTIVE',...proofWindow()});
      }
      const cases:StaffTargetSelectionSnapshot['caseProofs']=[];
      for(const c of this.cases.values()){
        const row=await tx.query(`SELECT id FROM cases WHERE id=$1 AND family_id=$2 FOR KEY SHARE NOWAIT`,[c.caseId,c.familyId]);
        if(row.rows.length!==1){await releasePhysical();return null;}
        cases.push({...c,tupleRef:`physical-case-${c.caseId}`,...proofWindow()});
      }
      const snapshot:StaffTargetSelectionSnapshot={...proofWindow(),environmentId:this.environmentId,revision:String(exactRevision),authorityReceipt:'isolated-signed-deployment-receipt',complete:true,actor:{...actor},people,caseProofs:cases,labels:this.aliases.map(x=>({...x,...proofWindow()})),permissions:structuredClone(this.permits)};
      this.corrupt(snapshot);
      if(this.afterProof)await this.afterProof(signal);
      if(signal.aborted){await releasePhysical();return null;}
      // Cancellation releases the physical lease even if its asynchronous
      // completion acknowledgement is delayed, rejected or never settles.
      signal.addEventListener('abort',cancel,{once:true});
      const release=async()=>{try{if(this.beforeRelease)await this.beforeRelease(signal);}finally{await releasePhysical();}if(this.afterRelease)await this.afterRelease(signal);};
      return {snapshot,isCurrent:()=>!released&&this.revision===exactRevision&&!signal.aborted,release};
    }catch(e){await releasePhysical();throw e;}
  }
}

const permit=(target:Actor,label:string,cap:Permit['target']['capability']='PROFESSIONAL_REVIEW',scope?:{familyId:string;caseId:string;parentGrantId:string},window?:{validFrom:string;validUntil:string|null}):Permit=>{
  const subject=scope ? {...identity(target),capability:cap,scope:'CASE' as const,...scope} : {...identity(target),capability:cap,scope:'GLOBAL' as const};
  return {target:subject,choice:{action:'GRANT',displayLabel:label,grant:{...subject,...(window??{validFrom:asDate(-30_000),validUntil:null})}},aliasId:`alias-G-${label}`,permissionRef:`approve-${label}`,permitFrom:asDate(-3_600_000),permitUntil:null,affected:[]};
};
const revokePermit=(target:Actor,label:string,id:string,cap:Permit['target']['capability']='PROFESSIONAL_REVIEW',scope?:{familyId:string;caseId:string;parentGrantId:string}):Permit=>({
  target:scope?{...identity(target),capability:cap,scope:'CASE',...scope}:{...identity(target),capability:cap,scope:'GLOBAL'},
  choice:{action:'REVOKE',displayLabel:label,grantId:id,capability:cap,scope:scope?'CASE':'GLOBAL'},aliasId:`alias-R-${label}`,permissionRef:`revoke-${label}`,permitFrom:asDate(-60_000),permitUntil:null,affected:[],
});

describe('C3 real selected deployment proof, authority and zero-write boundaries',()=>{
  let admin:pg.Pool;
  let app:Awaited<ReturnType<typeof buildApp>>,source:SyntheticDeployment,origin:string;
  let a:Actor,b:Actor,c:Actor,ordinary:Actor,other:Actor,controlId:string,caseOne:{familyId:string;caseId:string},caseTwo:{familyId:string;caseId:string};
  const ids:string[]=[];
  const auth=(who:Actor)=>({authorization:`Bearer ${who.token}`});
  const get=(who=a,path=targetPath)=> fetch(origin+path,{headers:auth(who)});
  const login=async(name:string)=>{const r=await fetch(origin+'/api/v1/auth/wechat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code:prefix+name})});expect(r.status).toBe(200);const j=await r.json() as any;const x={token:j.sessionToken,accountId:j.accountId,personId:j.person.id};if(!ids.includes(x.accountId))ids.push(x.accountId);return x;};
  const post=async(who:Actor,path:string,body?:unknown,key=randomUUID())=>fetch(origin+path,{method:'POST',headers:{...auth(who),'idempotency-key':key,...(body!==undefined?{'content-type':'application/json'}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});
  const seed=async(who:Actor,cap:string,window={validFrom:asDate(-60_000),validUntil:null as string|null})=>{
    const r=await admin.query<{id:string}>(`INSERT INTO staff_assignments(account_id,person_id,capability,scope_type,granted_by_account_id,valid_from,valid_until) VALUES($1,$2,$3,'GLOBAL',$4,$5,$6) RETURNING id`,[who.accountId,who.personId,cap,a.accountId,window.validFrom,window.validUntil]);return r.rows[0]!.id;
  };
  const body=async(r:Response,expected:number)=>{const j=await r.json();expect(r.status,JSON.stringify(j)).toBe(expected);expect(r.headers.get('cache-control')).toBe('private, no-store');return j as any;};
  async function observe(){
    return (await admin.query(`SELECT jsonb_build_object('staff',(SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.id),'[]') FROM staff_assignments s WHERE s.account_id=ANY($1::uuid[])), 'audit',(SELECT count(*) FROM business_audit_events WHERE actor_account_id=ANY($1::uuid[]) AND resource_type='STAFF_ASSIGNMENT'), 'idem',(SELECT count(*) FROM idempotency_keys WHERE command_type LIKE 'STAFF_AUTHORITY_%'), 'accounts',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM (SELECT id,status,session_epoch FROM accounts WHERE id=ANY($1::uuid[])) x), 'persons',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM (SELECT id,account_id FROM persons WHERE account_id=ANY($1::uuid[])) x), 'cases',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM (SELECT id,family_id,version,status FROM cases WHERE id=ANY($2::uuid[])) x)) AS state`,[ids,[caseOne.caseId,caseTwo.caseId]])).rows[0]?.state;
  }
  async function makeCase(who:Actor,name:string){
    let r=await post(who,'/api/v1/families',{displayName:`${prefix}${name}`,creator:{ageBand:'ADULT',ageBandSource:'SELF_STATEMENT'}});expect(r.status).toBe(201);const fam=(await r.json() as any).id;
    r=await post(who,'/api/v1/cases',{});expect(r.status).toBe(201);return {familyId:fam,caseId:(await r.json() as any).id};
  }
  beforeAll(async()=>{
    admin=createAdminPool();source=new SyntheticDeployment(admin);app=await buildApp({staffTargetSelectionSource:source});origin=await app.listen({host:'127.0.0.1',port:0});
    a=await login('main-operator');b=await login('target-b');c=await login('target-c');ordinary=await login('family');other=await login('other-operator');
    controlId=await seed(a,'SERVICE_CONTROL');source.operator={...identity(a),controlGrantId:controlId};source.registered.set(b.accountId,b);source.registered.set(c.accountId,c);await seed(other,'SERVICE_CONTROL');
    caseOne=await makeCase(ordinary,'case-one');const managerTwo=await login('family-two');caseTwo=await makeCase(managerTwo,'case-two');source.cases.set(caseOne.caseId,caseOne);source.cases.set(caseTwo.caseId,caseTwo);
    const ordinaryPool=new pg.Pool({connectionString:process.env.DATABASE_URL});try{expect((await ordinaryPool.query(`SELECT session_user,current_user,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user`)).rows).toEqual([{session_user:'xiaoshuyin_app',current_user:'xiaoshuyin_app',rolsuper:false,rolbypassrls:false}]);}finally{await ordinaryPool.end();}
  });
  afterEach(()=>{source.beforeAcquire=undefined;source.afterProof=undefined;source.beforeRelease=undefined;source.afterRelease=undefined;source.corrupt=()=>{};source.available=true;});
  afterAll(async()=>{try{if(app)await app.close();}finally{await admin?.end();}});
  it('requires actual global authority; ordinary, different operator, input and HEAD do not disclose or call unauthorized source',async()=>{
    source.setPermits([]);const before=await observe(),calls=source.calls;
    expect((await fetch(origin+targetPath)).status).toBe(401);
    expect((await body(await get(ordinary),403)).code).toBe('FORBIDDEN');
    expect((await body(await get(a,targetPath+'?accountId='+b.accountId),422)).code).toBe('VALIDATION_ERROR');
    const h=await fetch(origin+targetPath,{method:'HEAD',headers:auth(a)});expect([404,405]).toContain(h.status);
    const badBody=await new Promise<number>((resolve,reject)=>{const req=rawRequest(origin+targetPath,{method:'GET',headers:{...auth(a),'content-type':'application/json','content-length':'2'}},res=>{res.resume();resolve(res.statusCode!);});req.on('error',reject);req.end('{}');});expect([400,422]).toContain(badBody);
    expect(source.calls).toBe(calls);
    expect((await body(await get(other),503)).code).toBe('DEPENDENCY_UNAVAILABLE');
    expect(await body(await get(),200)).toEqual({items:[]});expect(await observe()).toEqual(before);expect(source.liveLeases).toBe(0);
  });
  it('bounded final SQL disables JIT only locally and the same real ordinary connection restores its default after commit and rollback',async()=>{
    source.setPermits([]);
    const before=await observe();
    const ordinaryPool=new pg.Pool({connectionString:process.env.DATABASE_URL});
    try{expect((await ordinaryPool.query('SHOW jit')).rows).toEqual([{jit:'on'}]);}finally{await ordinaryPool.end();}
    const original=pg.Client.prototype.query;
    const forward=(client:pg.Client,args:unknown[]):Promise<any>=>Reflect.apply(original,client,args) as Promise<any>;
    let invalidateAfterRead=false;
    const matched=new Map<pg.Client,number>();
    const decisions:Array<{pid:number;jit:string;statementMs:number;transactionMs:number;role:string}>=[];
    const settled:Array<{pid:number;command:string;jit:string;locks:number}>=[];
    pg.Client.prototype.query=function(this:pg.Client,...args:unknown[]){
      if(this.user!=='xiaoshuyin_app'||typeof args[0]!=='string')return forward(this,args);
      if(args[0].startsWith('WITH pairs AS MATERIALIZED')){
        return (async()=>{
          const row=(await forward(this,[`SELECT pg_backend_pid()::int AS pid,current_setting('jit') AS jit,current_user AS role,
            (SELECT setting::int FROM pg_settings WHERE name='statement_timeout') AS "statementMs",
            (SELECT setting::int FROM pg_settings WHERE name='transaction_timeout') AS "transactionMs"`])).rows[0];
          decisions.push(row);matched.set(this,row.pid);
          const result=await forward(this,args);
          // Invalidate the real synthetic source only after the exact SQL has
          // executed; the original service must roll back and fail closed.
          if(invalidateAfterRead)source.revision++;
          return result;
        })();
      }
      const command=args[0];
      if(matched.has(this)&&(command==='COMMIT'||command==='ROLLBACK')){
        return (async()=>{
          const result=await forward(this,args);
          const row=(await forward(this,[`SELECT pg_backend_pid()::int AS pid,current_setting('jit') AS jit,
            (SELECT count(*)::int FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory') AS locks`])).rows[0];
          settled.push({...row,command});matched.delete(this);
          return result;
        })();
      }
      return forward(this,args);
    } as typeof pg.Client.prototype.query;
    try{
      expect(await body(await get(),200)).toEqual({items:[]});
      invalidateAfterRead=true;
      expect((await body(await get(),503)).code).toBe('DEPENDENCY_UNAVAILABLE');
    }finally{pg.Client.prototype.query=original;}
    expect(decisions).toHaveLength(2);
    for(const row of decisions){
      expect(row).toMatchObject({jit:'off',role:'xiaoshuyin_app'});
      expect(row.statementMs).toBeGreaterThan(0);expect(row.statementMs).toBeLessThanOrEqual(2000);
      expect(row.transactionMs).toBeGreaterThan(0);expect(row.transactionMs).toBeLessThanOrEqual(2000);
    }
    expect(settled).toEqual([
      {pid:decisions[0]!.pid,command:'COMMIT',jit:'on',locks:0},
      {pid:decisions[1]!.pid,command:'ROLLBACK',jit:'on',locks:0},
    ]);
    expect(matched.size).toBe(0);expect(source.liveLeases).toBe(0);expect(await observe()).toEqual(before);
  });
  it('expired, revoked, non-control and CASE-only Staff cannot query the deployment selector; old epoch also fails before source',async()=>{
    const exp=await login('expired-operator'),rev=await login('revoked-operator'),caseOnly=await login('case-only-operator'),staff=await login('plain-staff');
    await seed(exp,'SERVICE_CONTROL',{validFrom:asDate(-100_000),validUntil:asDate(-20_000)});const revoked=await seed(rev,'SERVICE_CONTROL');
    await admin.query('UPDATE staff_assignments SET revoked_at=clock_timestamp(),revoked_by_account_id=$1 WHERE id=$2',[a.accountId,revoked]);
    const parent=await seed(caseOnly,'SERVICE_CONTROL',{validFrom:asDate(-120_000),validUntil:asDate(-60_000)});
    await admin.query(`INSERT INTO staff_assignments(account_id,person_id,capability,scope_type,family_id,case_id,capability_grant_id,granted_by_account_id,valid_from) VALUES ($1,$2,'SERVICE_CONTROL','CASE',$3,$4,$5,$6,clock_timestamp()-interval '1 hour')`,[caseOnly.accountId,caseOnly.personId,caseOne.familyId,caseOne.caseId,parent,a.accountId]);
    await seed(staff,'PROFESSIONAL_REVIEW');const ordinaryOld=ordinary;ordinary=await login('family');const calls=source.calls;
    for(const denied of [exp,rev,caseOnly,staff])expect((await body(await get(denied),403)).code).toBe('FORBIDDEN');
    expect((await body(await get(ordinaryOld),401)).code).toBe('UNAUTHENTICATED');expect(source.calls).toBe(calls);
    const before=await observe();source.beforeAcquire=async()=>{throw new Error('synthetic source failure');};expect((await body(await get(),503)).code).toBe('DEPENDENCY_UNAVAILABLE');source.beforeAcquire=undefined;expect(await observe()).toEqual(before);
  });
  it('first enrolled Staff can be selected; same B1 token accesses original guarded business then 403 after real revoke, before B2 cold login',async()=>{
    const p=permit(b,'Review-desk-B');source.setPermits([p]);const before=await observe();
    const list=await body(await get(),200);expect(list.items).toHaveLength(1);expect(list.items[0]).toMatchObject({action:'GRANT',displayLabel:'Review-desk-B',grant:{...identity(b),scope:'GLOBAL',capability:'PROFESSIONAL_REVIEW'}});
    expect(await body(await get(),200)).toEqual(list);expect(await observe()).toEqual(before);
    const protectedPath='/api/v1/staff/professional-knowledge/candidates';expect((await get(b,protectedPath)).status).toBe(403);
    const key=randomUUID(),grant=await post(a,'/api/v1/staff/capability-grants',list.items[0].grant,key);expect(grant.status).toBe(200);const granted=await grant.json() as any;
    let replay=await post(a,'/api/v1/staff/capability-grants',list.items[0].grant,key);expect(replay.status).toBe(200);expect(await replay.json()).toEqual(granted);
    expect((await get(b,protectedPath)).status).toBe(200);
    let me=await get(b,'/api/v1/staff/me');expect(me.status).toBe(200);expect((await me.json() as any).assignments).toEqual(expect.arrayContaining([expect.objectContaining({id:granted.id})]));
    const epoch=(await admin.query('SELECT session_epoch FROM accounts WHERE id=$1',[b.accountId])).rows[0].session_epoch;
    source.setPermits([]);expect(await body(await get(),200)).toEqual({items:[]});expect((await get(b,protectedPath)).status).toBe(200); // a selector change is not a revoke
    source.setPermits([p,revokePermit(b,'Review-desk-B',granted.id)]);const pick=await body(await get(),200);expect(pick.items).toEqual([{action:'REVOKE',displayLabel:'Review-desk-B',grantId:granted.id,capability:'PROFESSIONAL_REVIEW',scope:'GLOBAL'}]);
    const rkey=randomUUID(),rpath=`/api/v1/staff/capability-grants/${granted.id}/revoke`;const rev=await post(a,rpath,undefined,rkey);expect(rev.status).toBe(200);const revoked=await rev.json() as any;expect(revoked.id).toBe(granted.id);
    replay=await post(a,rpath,undefined,rkey);expect(replay.status).toBe(200);expect(await replay.json()).toEqual(revoked);
    expect((await get(b,protectedPath)).status).toBe(403);me=await get(b,'/api/v1/staff/me');expect(me.status).toBe(200);expect((await me.json() as any).assignments).toEqual([]);
    expect((await admin.query('SELECT session_epoch FROM accounts WHERE id=$1',[b.accountId])).rows[0].session_epoch).toBe(epoch);
    const B2=await login('target-b');expect(B2.accountId).toBe(b.accountId);expect((await admin.query('SELECT session_epoch FROM accounts WHERE id=$1',[b.accountId])).rows[0].session_epoch).toBe(epoch+1);expect((await get(B2,protectedPath)).status).toBe(403);
    me=await get(B2,'/api/v1/staff/me');expect(me.status).toBe(200);expect((await me.json() as any).assignments).toEqual([]);
    const counts=(await admin.query(`SELECT event_type,count(*)::int n FROM business_audit_events WHERE resource_id=$1 AND resource_type='STAFF_ASSIGNMENT' GROUP BY event_type ORDER BY event_type`,[granted.id])).rows;expect(counts).toEqual([{event_type:'STAFF_AUTHORITY_GRANTED',n:1},{event_type:'STAFF_AUTHORITY_REVOKED',n:1}]);
    b=B2;source.registered.set(b.accountId,b);expect(source.liveLeases).toBe(0);
  });
  it('rejects incomplete, mismatched and malformed whole source batches, never a partial list or stale cached fallback',async()=>{
    source.setPermits([permit(b,'Desk-B'),permit(c,'Desk-C')]);const before=await observe();expect((await body(await get(),200)).items).toHaveLength(2);
    const faults:((s:StaffTargetSelectionSnapshot)=>void)[]=[s=>{s.environmentId='other';},s=>{s.actor.controlGrantId=randomUUID();},s=>{s.actor.accountId=ordinary.accountId;},s=>{(s as any).complete=false;},s=>{s.validUntil=asDate(-1);},s=>{s.people=[];},s=>{s.labels=[];},s=>{s.labels[0]!.label='\u202ehidden';},s=>{s.permissions[1]!.choice.displayLabel=s.permissions[0]!.choice.displayLabel;},s=>{s.permissions=Array.from({length:21},()=>s.permissions[0]!);},s=>{s.permissions[1]!.target.personId=randomUUID();},s=>{s.permissions[1]!.target.accountId=ordinary.accountId;},s=>{s.permissions[0]!.choice={...s.permissions[0]!.choice,displayLabel:'unapproved'};}];
    for(const f of faults){source.corrupt=f;expect((await body(await get(),503)).code).toBe('DEPENDENCY_UNAVAILABLE');expect(source.liveLeases).toBe(0);}
    source.corrupt=()=>{};source.available=false;expect((await body(await get(),503)).code).toBe('DEPENDENCY_UNAVAILABLE');source.available=true;
    source.afterProof=async()=>{source.revision++;};expect((await body(await get(),503)).code).toBe('DEPENDENCY_UNAVAILABLE');source.afterProof=undefined;
    source.setPermits([]);expect(await body(await get(),200)).toEqual({items:[]});expect(await observe()).toEqual(before);
  });
  it('uses exact CASE tuple and active same-capability parent; global revoke requires every current or scheduled affected Case permission',async()=>{
    const global=permit(c,'Safety-C','SAFETY_RESOLVE');source.setPermits([global]);let chosen=(await body(await get(),200)).items[0].grant;
    let grant=await post(a,'/api/v1/staff/capability-grants',chosen);expect(grant.status).toBe(200);const root=(await grant.json() as any).id;
    const one={...caseOne,parentGrantId:root},two={...caseTwo,parentGrantId:root};const p1=permit(c,'Safety-case-one','SAFETY_RESOLVE',one),p2=permit(c,'Safety-case-two','SAFETY_RESOLVE',two,{validFrom:asDate(60_000),validUntil:null});
    source.setPermits([p1,p2]);const options=(await body(await get(),200)).items;expect(options).toHaveLength(2);
    const childIds:string[]=[];for(const x of options){grant=await post(a,'/api/v1/staff/capability-grants',x.grant);expect(grant.status).toBe(200);childIds.push((await grant.json() as any).id);}
    const rootPermit=revokePermit(c,'Safety-C',root,'SAFETY_RESOLVE');rootPermit.affected=[{...identity(c),...one,grantId:childIds[0]!,capability:'SAFETY_RESOLVE',permissionRef:'impact-one'}];
    source.setPermits([rootPermit]);expect(await body(await get(),200)).toEqual({items:[]});
    rootPermit.affected.push({...identity(c),...two,grantId:childIds[1]!,capability:'SAFETY_RESOLVE',permissionRef:'impact-two'});source.setPermits([rootPermit]);expect((await body(await get(),200)).items).toEqual([rootPermit.choice]);
    const badImpact=structuredClone(rootPermit);badImpact.affected[1]!.grantId=randomUUID();source.setPermits([badImpact]);expect((await body(await get(),503)).code).toBe('DEPENDENCY_UNAVAILABLE');
    source.setPermits([permit(c,'wrong-parent','SAFETY_RESOLVE',{...caseOne,parentGrantId:randomUUID()})]);expect(await body(await get(),200)).toEqual({items:[]});
    source.setPermits([permit(c,'wrong-family','SAFETY_RESOLVE',{familyId:caseTwo.familyId,caseId:caseOne.caseId,parentGrantId:root})]);expect((await body(await get(),503)).code).toBe('DEPENDENCY_UNAVAILABLE');
    source.setPermits([p1,p2,global]);expect(await body(await get(),200)).toEqual({items:[]});
    const rev=await post(a,`/api/v1/staff/capability-grants/${root}/revoke`);expect(rev.status).toBe(200);source.setPermits([revokePermit(c,'child-one',childIds[0]!,'SAFETY_RESOLVE',one)]);expect(await body(await get(),200)).toEqual({items:[]});expect(source.liveLeases).toBe(0);
  });
  it('ordinary-role try locks reject a two-target real competing mutation, then observe its jointly committed state, never mixed; timeout releases source',async()=>{
    const first=await seed(b,'QUALITY_REVIEW'),second=await seed(c,'QUALITY_REVIEW');source.setPermits([revokePermit(b,'Quality-B',first,'QUALITY_REVIEW'),revokePermit(c,'Quality-C',second,'QUALITY_REVIEW')]);
    const before=await observe();expect((await body(await get(),200)).items).toHaveLength(2);expect(await observe()).toEqual(before);
    const writer=await admin.connect();try{await writer.query('BEGIN');await writer.query(`UPDATE staff_assignments SET revoked_at=clock_timestamp(),revoked_by_account_id=$1 WHERE id=ANY($2::uuid[])`,[a.accountId,[first,second]]);
      const started=performance.now();expect((await body(await get(),503)).code).toBe('DEPENDENCY_UNAVAILABLE');expect(performance.now()-started).toBeLessThan(2500);await writer.query('COMMIT');
    }finally{await writer.query('ROLLBACK');writer.release();}
    expect(await body(await get(),200)).toEqual({items:[]});expect(source.liveLeases).toBe(0);
    source.beforeAcquire=async signal=>new Promise<void>(resolve=>{signal.addEventListener('abort',()=>resolve(),{once:true});});const t=performance.now();expect((await body(await get(),503)).code).toBe('DEPENDENCY_UNAVAILABLE');expect(performance.now()-t).toBeLessThan(3000);source.beforeAcquire=undefined;
    expect(await body(await get(),200)).toEqual({items:[]});expect(source.liveLeases).toBe(0);
  });
  it('keeps current account status and self scope fail closed, admits independently enrolled historical/future-only Staff without treating that as current authority',async()=>{
    const history=await seed(b,'DATA_RIGHTS',{validFrom:asDate(-120_000),validUntil:asDate(-60_000)});
    const scheduled=await seed(c,'DATA_RIGHTS',{validFrom:asDate(60_000),validUntil:null});
    const pB=permit(b,'Data-B','DATA_RIGHTS',undefined,{validFrom:asDate(-30_000),validUntil:null}),pC=permit(c,'Data-C','QUALITY_REVIEW');
    source.setPermits([pB,pC,revokePermit(b,'History-B',history,'DATA_RIGHTS'),revokePermit(c,'Future-C',scheduled,'DATA_RIGHTS')]);
    let list=await body(await get(),200);expect(list.items.map((x:any)=>x.displayLabel)).toEqual(['Data-B','Data-C']);
    await admin.query("UPDATE accounts SET status='DISABLED' WHERE id=$1",[b.accountId]);list=await body(await get(),200);expect(list.items.map((x:any)=>x.displayLabel)).toEqual(['Data-C']);
    await admin.query("UPDATE accounts SET status='ACTIVE' WHERE id=$1",[b.accountId]);expect((await body(await get(),200)).items).toHaveLength(2);
    source.registered.set(a.accountId,a);source.setPermits([permit(a,'Self','EXCEPTION_SUPPORT')]);expect(await body(await get(),200)).toEqual({items:[]});source.registered.delete(a.accountId);
    source.setPermits([pB]);source.registered.delete(b.accountId);expect((await body(await get(),503)).code).toBe('DEPENDENCY_UNAVAILABLE');source.registered.set(b.accountId,b);
    // An approved label cannot turn two equivalent canonical grant intents into two choices.
    const duplicate=structuredClone(pB);duplicate.aliasId='alias-different';duplicate.choice.displayLabel='Data-B-extra';if(duplicate.choice.action==='GRANT')duplicate.choice.grant.validFrom=duplicate.choice.grant.validFrom.replace('Z','+00:00');
    source.setPermits([pB,duplicate]);expect((await body(await get(),503)).code).toBe('DEPENDENCY_UNAVAILABLE');expect(source.liveLeases).toBe(0);
  });
  it('writer holding actor tuple before advisory locks and expiring source/session fail closed without deadlock',async()=>{
    source.setPermits([permit(b,'Safety-review-B','SAFETY_REVIEW')]);
    const locker=await admin.connect();try{let locked=false;
      source.afterProof=async()=>{await locker.query('BEGIN');await locker.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE',[a.accountId]);locked=true;};
      const t=performance.now();expect((await body(await get(),503)).code).toBe('DEPENDENCY_UNAVAILABLE');expect(locked).toBe(true);expect(performance.now()-t).toBeLessThan(2500);
      await locker.query("UPDATE accounts SET status='DISABLED' WHERE id=$1",[a.accountId]);await locker.query('COMMIT');source.afterProof=undefined;
      const calls=source.calls;expect((await get()).status).toBe(401);expect(source.calls).toBe(calls);
      await admin.query("UPDATE accounts SET status='ACTIVE' WHERE id=$1",[a.accountId]);
      const restored=await login('main-operator');expect(restored.accountId).toBe(a.accountId);a=restored;
    }finally{source.afterProof=undefined;await locker.query('ROLLBACK');locker.release();}
    source.corrupt=s=>{s.validUntil=asDate(100);};source.afterProof=async signal=>{await new Promise<void>(resolve=>{const timer=setTimeout(resolve,180);signal.addEventListener('abort',()=>{clearTimeout(timer);resolve();},{once:true});});};expect((await body(await get(),503)).code).toBe('DEPENDENCY_UNAVAILABLE');source.corrupt=()=>{};
    const token=verifyToken(a.token,process.env.SESSION_SECRET!,-1)!;const short={...a,token:signToken({...token,exp:Date.now()/1000+0.15},process.env.SESSION_SECRET!)};
    const beforeShort=source.calls;expect((await body(await get(short),401)).code).toBe('UNAUTHENTICATED');expect(source.calls).toBe(beforeShort+1);source.afterProof=undefined;const cleanupDeadline=performance.now()+300;while(source.liveLeases&&performance.now()<cleanupDeadline)await new Promise(r=>setTimeout(r,5));expect(source.liveLeases).toBe(0);expect((await body(await get(),200)).items).toHaveLength(1);
  });
  it('read-first takes C3 global and target locks before a real original POST can revoke; next read sees the committed new state',async()=>{
    const idB=await seed(b,'EXCEPTION_SUPPORT'),idC=await seed(c,'EXCEPTION_SUPPORT');source.setPermits([revokePermit(b,'Exception-B',idB,'EXCEPTION_SUPPORT'),revokePermit(c,'Exception-C',idC,'EXCEPTION_SUPPORT')]);
    const blocker=await admin.connect();let heldResolve!:()=>void;const held=new Promise<void>(r=>{heldResolve=r;});
    source.afterProof=async()=>{await blocker.query('BEGIN');await blocker.query('LOCK TABLE staff_assignments IN ACCESS EXCLUSIVE MODE');heldResolve();};
    let released=false;try{
      const read=get();await Promise.race([held,new Promise<never>((_,reject)=>setTimeout(()=>reject(new Error('source did not establish actual reader barrier')),1200))]);const observer=await admin.connect();try{
        let busy=false;const t=performance.now();while(!busy&&performance.now()-t<800){await observer.query('BEGIN');const r=await observer.query<{ok:boolean}>("SELECT pg_try_advisory_xact_lock(hashtextextended('STAFF_AUTHORITY_CONTROL_MUTATION',0)) AS ok");busy=!r.rows[0]?.ok;await observer.query('ROLLBACK');if(!busy)await new Promise(r=>setTimeout(r,5));}expect(busy).toBe(true);
      }finally{observer.release();}
      // Original Staff mutation uses the same global advisory key; it must wait.
      let settled=false;const write=post(a,`/api/v1/staff/capability-grants/${idB}/revoke`).then(r=>{settled=true;return r;});
      await new Promise(r=>setTimeout(r,55));expect(settled).toBe(false);await blocker.query('COMMIT');released=true;source.afterProof=undefined;
      expect((await body(await read,200)).items).toHaveLength(2);expect((await write).status).toBe(200);
      expect((await body(await get(),200)).items.map((x:any)=>x.grantId)).toEqual([idC]);
    }finally{source.afterProof=undefined;if(!released)await blocker.query('ROLLBACK');blocker.release();}expect(source.liveLeases).toBe(0);
  });
  it('two real target windows with the exact same expiry never produce a mixed batch around the common decision clock',async()=>{
    // This file owns a newly migrated, isolated synthetic database. Preserve
    // the actual authority function object, ACL, owner, and body throughout.
    expect((await admin.query(`SELECT current_database() LIKE 'xsy_goal_responsibility_%' AS isolated`)).rows[0]?.isolated).toBe(true);
    const initial=(await admin.query<{validFrom:string;validUntil:string}>(`WITH d AS MATERIALIZED (SELECT clock_timestamp() AS t) SELECT (d.t-interval '30 seconds')::text AS "validFrom",(d.t+interval '5 minutes')::text AS "validUntil" FROM d`)).rows[0]!;
    const setupStarted=performance.now();await admin.query('SELECT pg_sleep(0.65)');expect(performance.now()-setupStarted).toBeGreaterThan(450);
    const idB=await seed(b,'SAFETY_REVIEW',initial),idC=await seed(c,'SAFETY_REVIEW',initial);const rowIds=[idB,idC];
    const phase=async()=>(await admin.query<{total:number;windows:number;effective:number;expiry:string}>(`WITH d AS MATERIALIZED (SELECT clock_timestamp() AS t)
      SELECT count(*)::int AS total,count(DISTINCT valid_until)::int AS windows,count(*) FILTER(WHERE revoked_at IS NULL AND valid_from<=d.t AND d.t<valid_until)::int AS effective,min(valid_until)::text AS expiry
      FROM staff_assignments CROSS JOIN d WHERE id=ANY($1::uuid[])`,[rowIds])).rows[0]!;
    expect(await phase()).toEqual({total:2,windows:1,effective:2,expiry:initial.validUntil});
    source.setPermits([revokePermit(b,'Clock-B',idB,'SAFETY_REVIEW'),revokePermit(c,'Clock-C',idC,'SAFETY_REVIEW')]);
    const originalState=await observe();const first=(await body(await get(),200)).items;expect(first.map((x:any)=>x.grantId)).toEqual(rowIds);expect((await phase()).effective).toBe(2);expect(await observe()).toEqual(originalState);
    // The true VOLATILE function projects ACTIVE/EXPIRED at its own clock.
    // Temporarily rename it in this test database, preserving its OID and
    // SECURITY DEFINER behavior. The invoker-only wrapper calls it unchanged
    // and returns every real row verbatim; markers are taken only AFTER the
    // genuine target fact has been read, with its expected actual status.
    const signature='app.read_staff_authority(integer,uuid,uuid,uuid)',renamed='app.c3_test_original_read_staff_authority(integer,uuid,uuid,uuid)';
    const descriptor=async(sig:string)=>(await admin.query(`SELECT p.oid::text AS oid,p.proowner::text AS owner,p.proacl::text AS acl,p.prosecdef AS definer,p.provolatile AS volatility,p.proconfig::text AS config,p.prosrc AS body,pg_get_function_result(p.oid) AS result FROM pg_proc p WHERE p.oid=to_regprocedure($1)`,[sig])).rows[0];
    const original=await descriptor(signature);expect(original?.definer).toBe(true);expect(original?.volatility).toBe('v');expect(await descriptor(renamed)).toBeUndefined();
    const safeUuid=(x:string)=>{expect(x).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);return `'${x}'::uuid`;};
    const namespace=Number.parseInt(randomUUID().slice(0,7),16)+1;
    const ddl=async(sql:string)=>{const c=await admin.connect();try{await c.query('BEGIN');await c.query(sql);await c.query('COMMIT');}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}};
    const gates=await admin.connect();let held=false,installed=false,settled=false,sourceReady=false,queryHook=false;let reading:Promise<Response>|undefined;
    const originalQuery=pg.Client.prototype.query;
    const forward=(client:pg.Client,args:unknown[])=>Reflect.apply(originalQuery,client,args);
    let arm!: (expiry:string)=>void;const armed=new Promise<string>(r=>{arm=r;});let armedState:Awaited<ReturnType<typeof observe>>;
    let readyPid:number|undefined,actualBudget=0,armRemaining=0,armWindow=0;
    const unlock=async()=>{expect((await gates.query<{ok:boolean}>('SELECT pg_advisory_unlock($1::int,2) AS ok',[namespace])).rows[0]?.ok).toBe(true);};
    try{
      await ddl(`ALTER FUNCTION ${signature} RENAME TO c3_test_original_read_staff_authority;
        CREATE FUNCTION app.read_staff_authority(p_epoch integer,p_account uuid,p_person uuid,p_case uuid) RETURNS SETOF jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public,pg_temp AS $c3_test$
        DECLARE target_index int;step_no int;expected_id uuid;matched int:=0;fact jsonb;entered_at timestamptz;boundary timestamptz;offset_ms int;
        BEGIN
          IF NULLIF(current_setting('xsy_test.c3_probe_expiry',true),'') IS NULL THEN
            RETURN QUERY SELECT app.c3_test_original_read_staff_authority(p_epoch,p_account,p_person,p_case);RETURN; END IF;
          IF p_account=${safeUuid(b.accountId)} THEN target_index:=1;expected_id:=${safeUuid(idB)};
          ELSIF p_account=${safeUuid(c.accountId)} THEN target_index:=2;expected_id:=${safeUuid(idC)};
          ELSE RETURN QUERY SELECT app.c3_test_original_read_staff_authority(p_epoch,p_account,p_person,p_case);RETURN; END IF;
          IF current_user<>'xiaoshuyin_app' OR session_user<>'xiaoshuyin_app' THEN RAISE EXCEPTION 'C3 timing probe requires ordinary caller'; END IF;
          boundary:=current_setting('xsy_test.c3_probe_expiry')::timestamptz;
          step_no:=COALESCE(NULLIF(current_setting('xsy_test.c3_fact_step',true),''),'0')::int+1;
          IF step_no NOT IN (1,2) THEN RAISE EXCEPTION 'C3 unexpected repeated fact read'; END IF;
          PERFORM set_config('xsy_test.c3_fact_step',step_no::text,true);
          entered_at:=clock_timestamp();
          FOR fact IN SELECT app.c3_test_original_read_staff_authority(p_epoch,p_account,p_person,p_case) LOOP
            IF (fact->>'id')::uuid=expected_id THEN
              matched:=matched+1;
              IF (fact->>'valid_until')::timestamptz IS DISTINCT FROM boundary THEN RAISE EXCEPTION 'C3 actual row deadline differs from common fixture timestamp'; END IF;
              IF (step_no=1 AND (fact->>'status' IS DISTINCT FROM 'ACTIVE' OR entered_at>=boundary)) OR
                 (step_no=2 AND (fact->>'status' IS DISTINCT FROM 'EXPIRED' OR entered_at<boundary)) THEN
                RAISE EXCEPTION 'C3 real per-function status did not cross shared expiry'; END IF;
            END IF;
            RETURN NEXT fact;
          END LOOP;
          IF matched<>1 THEN RAISE EXCEPTION 'C3 target actual fact missing or duplicated'; END IF;
          offset_ms:=floor(extract(epoch FROM(entered_at-boundary))*1000)::int;
          IF offset_ms NOT BETWEEN -10000 AND 10000 THEN RAISE EXCEPTION 'C3 actual clock outside fixture evidence range'; END IF;
          -- Both evidence locks survive to the same protected transaction's
          -- second observable gate; offsets come from actual DB clocks.
          PERFORM pg_advisory_xact_lock(${namespace},100+step_no*10+target_index);
          PERFORM pg_advisory_xact_lock(${namespace},1000000+step_no*100000+10000+offset_ms);
          IF step_no=1 THEN
            -- The first ORIGINAL function has returned its actual ACTIVE fact.
            -- Cross the exact stored expiry here on the real DB connection;
            -- neither an observer round trip nor a guessed sleep determines t.
            PERFORM pg_sleep(GREATEST(0,extract(epoch FROM(boundary-clock_timestamp())))::double precision+0.005);
            IF clock_timestamp()<boundary THEN RAISE EXCEPTION 'C3 common expiry not reached'; END IF;
          ELSE PERFORM pg_advisory_xact_lock(${namespace},2); END IF;
        END $c3_test$;
        REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC; GRANT EXECUTE ON FUNCTION ${signature} TO xiaoshuyin_app;`);installed=true;
      expect(await descriptor(renamed)).toEqual(original);expect((await descriptor(signature))?.definer).toBe(false);
      // Warm the actual ordinary route, connection and genuine functions with
      // the probe disabled. All expensive source/whole-business observations
      // precede arming and are not deducted from the actual expiry window.
      expect((await body(await get(),200)).items.map((x:any)=>x.grantId)).toEqual(rowIds);expect(await observe()).toEqual(originalState);
      await gates.query('SELECT pg_advisory_lock($1::int,2)',[namespace]);held=true;
      // A pass-through test-only synchronization point at the original final
      // transaction's FIRST global lock, before forwarding that unchanged SQL.
      // The source has completed, real ordinary BEGIN/timeout setup has run,
      // but no protected business fact or lock has been acquired. Arm the two
      // synthetic rows through a separate ADMIN transaction (original triggers
      // active) and commit before letting the legitimate read proceed.
      source.afterProof=async()=>{sourceReady=true;source.afterProof=undefined;};
      pg.Client.prototype.query=function(this:pg.Client,...args:unknown[]){
        if(!sourceReady||this.user!=='xiaoshuyin_app'||args[0]!=='SELECT pg_try_advisory_xact_lock(hashtextextended($1::text,0)) AS ok'||!Array.isArray(args[1])||args[1][0]!=='STAFF_AUTHORITY_CONTROL_MUTATION')return forward(this,args);
        sourceReady=false;
        return (async()=>{
          const readied=(await forward(this,[`WITH b AS MATERIALIZED (SELECT setting::int AS ms FROM pg_settings WHERE name='transaction_timeout'),d AS MATERIALIZED (SELECT clock_timestamp() AS t)
            SELECT pg_backend_pid()::int AS pid,b.ms AS budget,(a.xact_start+b.ms*interval '1 millisecond')::text AS deadline,
            current_user AS role,session_user AS login_role,current_setting('transaction_isolation') AS isolation,
            (SELECT count(*)::int FROM pg_locks l WHERE l.pid=a.pid AND l.locktype='advisory') AS advisory_locks,
            (SELECT count(*)::int FROM pg_locks l WHERE l.pid=a.pid AND l.relation=ANY(ARRAY['public.staff_assignments'::regclass,'public.accounts'::regclass,'public.persons'::regclass])) AS business_locks
            FROM pg_stat_activity a CROSS JOIN b CROSS JOIN d WHERE a.pid=pg_backend_pid()`])).rows[0];
          expect(readied).toMatchObject({role:'xiaoshuyin_app',login_role:'xiaoshuyin_app',isolation:'read committed',advisory_locks:0,business_locks:0});expect(readied.budget).toBeGreaterThan(0);expect(readied.budget).toBeLessThanOrEqual(2000);readyPid=readied.pid;actualBudget=readied.budget;
          // Use the ACTUAL transaction timeout and database time, not a fixed
          // 900ms from a prior source stage. Leave a third of remaining time
          // for the second fact, observer, and normal completion; do not extend
          // the service budget. The single RETURNING supplies the exact allowed
          // fixture row changes, so no post-arm full-state query eats the window.
          const boundary=await admin.query<{id:string;row:unknown;expiry:string;remaining_ms:number;window_ms:number}>(`WITH t AS MATERIALIZED (SELECT clock_timestamp() AS now,$2::timestamptz AS deadline),d AS MATERIALIZED (SELECT now+(deadline-now)*(2.0/3.0) AS expiry,
            floor(extract(epoch FROM(deadline-now))*1000)::int AS remaining_ms,floor(extract(epoch FROM(deadline-now))*1000*(2.0/3.0))::int AS window_ms FROM t)
            UPDATE staff_assignments sa SET valid_until=d.expiry FROM d WHERE sa.id=ANY($1::uuid[]) RETURNING sa.id::text AS id,to_jsonb(sa) AS row,sa.valid_until::text AS expiry,d.remaining_ms,d.window_ms`,[rowIds,readied.deadline]);
          expect(boundary.rowCount).toBe(2);expect(new Set(boundary.rows.map(row=>row.expiry)).size).toBe(1);expect(boundary.rows.map(row=>row.id).sort()).toEqual([...rowIds].sort());
          const actual=boundary.rows[0]!;armRemaining=actual.remaining_ms;armWindow=actual.window_ms;expect(armWindow).toBeGreaterThan(0);expect(armWindow).toBeLessThan(armRemaining);expect(armRemaining).toBeLessThanOrEqual(actualBudget);
          const returned=new Map(boundary.rows.map(row=>[row.id,row.row]));armedState=structuredClone(originalState);
          armedState!.staff=armedState!.staff.map((row:any)=>returned.has(row.id)?returned.get(row.id):row);
          expect(armedState!.staff.filter((row:any)=>returned.has(row.id))).toHaveLength(2);
          await forward(this,[`SELECT set_config('xsy_test.c3_probe_expiry',$1,true)`,[actual.expiry]]);arm(actual.expiry);
          return forward(this,args);
        })();
      } as typeof originalQuery;queryHook=true;
      const start=performance.now();reading=get().then(r=>{settled=true;return r;},e=>{settled=true;throw e;});
      const instant=await Promise.race([armed,reading.then(()=>{throw new Error('C3 read finished before final transaction was armed');})]);
      // Observe both actual per-function markers together in the in-flight
      // transaction after the DB-clock crossover. A late observer cannot turn
      // a true first ACTIVE fact into an apparent missed race.
      const evidence=async()=>{
        while(!settled&&performance.now()-start<4400){
          const q=await admin.query<{pid:number;markers:number[];after:boolean}>(`WITH d AS MATERIALIZED (SELECT clock_timestamp() AS t)
            SELECT w.pid,array_agg(m.objid::int ORDER BY m.objid::int) AS markers,d.t>=$2::timestamptz AS after
            FROM pg_locks w JOIN pg_locks m ON m.pid=w.pid CROSS JOIN d
            WHERE w.locktype='advisory' AND w.classid=$1::oid AND w.objsubid=2 AND w.objid=2 AND NOT w.granted
              AND m.locktype='advisory' AND m.classid=w.classid AND m.objsubid=2 AND m.granted GROUP BY w.pid,d.t`,[namespace,instant]);
          if(q.rows.length){expect(q.rows).toHaveLength(1);return q.rows[0]!;}await new Promise(r=>setTimeout(r,5));
        }
        throw new Error('C3 both actual target facts were not observed in the in-flight read');
      };
      const facts=await evidence();expect(facts.pid).toBe(readyPid);expect(facts.after).toBe(true);expect(facts.markers).toHaveLength(4);expect(settled).toBe(false);
      const target1=facts.markers.find(n=>n===111||n===112),target2=facts.markers.find(n=>n===121||n===122);expect(target1).toBeDefined();expect(target2).toBeDefined();expect(target1!%10).not.toBe(target2!%10);
      const firstOffset=facts.markers.find(n=>n>=1100000&&n<=1120000)!-1110000,secondOffset=facts.markers.find(n=>n>=1200000&&n<=1220000)!-1210000;
      expect(Number.isFinite(firstOffset)).toBe(true);expect(Number.isFinite(secondOffset)).toBe(true);expect(firstOffset).toBeLessThan(0);expect(secondOffset).toBeGreaterThanOrEqual(0);
      await unlock();held=false;const crossing=await reading;
      expect(await body(crossing,200)).toEqual({items:[]});const elapsed=performance.now()-start;expect(elapsed).toBeLessThan(4500);expect(source.liveLeases).toBe(0);expect(await phase()).toEqual({total:2,windows:1,effective:0,expiry:instant});expect(await observe()).toEqual(armedState!);
      console.log('C3 common-clock crossing',JSON.stringify({sameBackend:true,distinctTargets:true,preArmBusinessLocks:0,preArmAdvisoryLocks:0,actualBudgetMs:actualBudget,armRemainingMs:armRemaining,armWindowMs:armWindow,firstProjection:'ACTIVE',firstOffsetMs:firstOffset,secondProjection:'EXPIRED',secondOffsetMs:secondOffset,elapsedMs:Math.round(elapsed),selectedCount:0,liveLeases:source.liveLeases,unchanged:true}));
    }finally{
      source.afterProof=undefined;sourceReady=false;
      try{if(held)await unlock();}
      finally{
        gates.release(true);
        try{if(reading)await reading.catch(()=>undefined);}
        finally{if(queryHook)pg.Client.prototype.query=originalQuery;if(installed)await ddl(`DROP FUNCTION ${signature};ALTER FUNCTION ${renamed} RENAME TO read_staff_authority;`);}
      }
    }
    expect(pg.Client.prototype.query).toBe(originalQuery);expect(await descriptor(signature)).toEqual(original);expect(await descriptor(renamed)).toBeUndefined();
    expect((await admin.query<{count:number}>(`SELECT count(*)::int AS count FROM pg_locks WHERE locktype='advisory' AND classid=$1::oid AND objsubid=2`,[namespace])).rows[0]?.count).toBe(0);
    expect(await body(await get(),200)).toEqual({items:[]});expect(await observe()).toEqual(armedState!);expect(source.liveLeases).toBe(0);
  });
  it('release acknowledgement past the whole deadline is 503 even for a proven empty scope, with late completion unable to publish',async()=>{
    source.setPermits([]);const before=await observe();let seen:AbortSignal|undefined;let completed=false;
    let acknowledge!:()=>void,notifyCompletion!:()=>void;
    const lateAcknowledgement=new Promise<void>(r=>{acknowledge=r;}),completion=new Promise<void>(r=>{notifyCompletion=r;});
    source.afterRelease=async signal=>{seen=signal;await lateAcknowledgement;completed=true;notifyCompletion();};
    // Safety watchdog is for the test fixture only. A broken production
    // deadline still fails the unchanged HTTP/status/time assertions.
    const watchdog=setTimeout(acknowledge,10_000);
    try{
      const start=performance.now();const response=await get();const elapsed=performance.now()-start;
      expect(await body(response,503)).toMatchObject({code:'DEPENDENCY_UNAVAILABLE'});expect(elapsed).toBeLessThan(4500);
      expect(seen?.aborted).toBe(true);expect(completed).toBe(false);expect(source.liveLeases).toBe(0);
      // Deliberately hold the acknowledgement past the old 1500ms cleanup
      // window. Physical release and the 503 must already be final; completion
      // has no deadline contract after cancellation and cannot publish a result.
      const heldAt=performance.now();await new Promise(r=>setTimeout(r,1600));expect(performance.now()-heldAt).toBeGreaterThan(1500);
      expect(completed).toBe(false);expect(source.liveLeases).toBe(0);expect(await observe()).toEqual(before);
      acknowledge();await completion;expect(completed).toBe(true);expect(response.status).toBe(503);expect(source.liveLeases).toBe(0);
      expect(await observe()).toEqual(before);source.afterRelease=undefined;expect(await body(await get(),200)).toEqual({items:[]});expect(source.liveLeases).toBe(0);
    }finally{clearTimeout(watchdog);acknowledge();if(seen)await completion;source.afterRelease=undefined;}
  });
  it('deadline aborts a stalled release holding a real source lock; cleanup is independent of acknowledgement and a late rejection is consumed',async()=>{
    source.setPermits([permit(b,'Release-proof-B','SERVICE_CONTROL')]);const before=await observe();let seen:AbortSignal|undefined;let fail!:(e:Error)=>void;let notified=false,lockedBefore=false,releaseCalls=0;
    const stall=new Promise<void>((_,reject)=>{fail=reject;});
    source.beforeRelease=async signal=>{releaseCalls++;seen=signal;signal.addEventListener('abort',()=>{notified=true;},{once:true});
      // Before cancellation, an independent real connection cannot obtain the
      // target row's incompatible lock. After cancellation the same probe can.
      const probe=await admin.connect();try{await probe.query('BEGIN');try{await probe.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE NOWAIT',[b.accountId]);}catch(e){lockedBefore=!!(e&&typeof e==='object'&&'code' in e&&e.code==='55P03');}}finally{await probe.query('ROLLBACK');probe.release();}
      await stall;};
    try{
      const start=performance.now();const response=await get();const elapsed=performance.now()-start;
      expect(await body(response,503)).toMatchObject({code:'DEPENDENCY_UNAVAILABLE'});expect(elapsed).toBeLessThan(4500);expect(seen?.aborted).toBe(true);expect(notified).toBe(true);expect(lockedBefore).toBe(true);expect(releaseCalls).toBe(1);
      const cleanupDeadline=performance.now()+1000;while(source.liveLeases&&performance.now()<cleanupDeadline)await new Promise(r=>setTimeout(r,5));expect(source.liveLeases).toBe(0);
      const connection=await admin.connect();try{await connection.query('BEGIN');expect((await connection.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE NOWAIT',[b.accountId])).rowCount).toBe(1);await connection.query('ROLLBACK');}finally{connection.release();}
      // The completion promise may still reject after the response. Vitest
      // reports unhandled rejections; the failed GET must stay failed.
      fail(new Error('late isolated release acknowledgment failure'));await new Promise(r=>setTimeout(r,10));
      expect(await observe()).toEqual(before);source.beforeRelease=undefined;expect((await body(await get(),200)).items).toHaveLength(1);
    }finally{source.beforeRelease=undefined;}
  });
  it('release failure returns generic 503; promptly confirmed physical release preserves the original proven result',async()=>{
    source.setPermits([]);const before=await observe();let failureSignal:AbortSignal|undefined;
    source.afterRelease=async signal=>{failureSignal=signal;throw new Error('isolated release detail must never leak');};
    const failure=await get();const problem=await body(failure,503);expect(problem.code).toBe('DEPENDENCY_UNAVAILABLE');expect(JSON.stringify(problem)).not.toContain('isolated release detail');expect(failureSignal?.aborted).toBe(true);expect(source.liveLeases).toBe(0);
    let confirmed=false;source.afterRelease=async()=>{await new Promise(r=>setTimeout(r,30));confirmed=true;};
    expect(await body(await get(),200)).toEqual({items:[]});expect(confirmed).toBe(true);expect(source.liveLeases).toBe(0);expect(await observe()).toEqual(before);
  });
  it('bumped operator epoch before final decision is 401, without selecting or leaking; fresh session needs current exact grant',async()=>{
    source.setPermits([permit(b,'Epoch-B')]);let renewed:Actor|undefined;
    source.afterProof=async()=>{renewed=await login('main-operator');};
    expect((await body(await get(),401)).code).toBe('UNAUTHENTICATED');source.afterProof=undefined;expect(source.liveLeases).toBe(0);
    expect(renewed?.accountId).toBe(a.accountId);a=renewed!;expect((await body(await get(),200)).items).toHaveLength(1);
    await admin.query(`UPDATE staff_assignments SET revoked_at=clock_timestamp(),revoked_by_account_id=$1 WHERE id=$2`,[a.accountId,controlId]);const calls=source.calls;expect((await body(await get(),403)).code).toBe('FORBIDDEN');expect(source.calls).toBe(calls);
  });
});
