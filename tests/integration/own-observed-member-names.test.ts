
import {beforeAll,afterAll,describe,it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import pg from 'pg';
import {buildApp} from '../../apps/server/api/src/app.js';
import {signToken,verifyToken} from '../../apps/server/api/src/auth/session-token.js';
import {FakeWechatProvider} from '../../apps/server/api/src/auth/wechat-provider.js';
import {createAdminPool} from '../setup/db.js';

describe('U03 exact own observation (ordinary app role, loopback TCP)',()=>{
 let app:Awaited<ReturnType<typeof buildApp>>,base:string,admin:pg.Pool;
 const id=()=>randomUUID();
 const values=(value:string)=>({values:[{attribute:'DISPLAY_NAME',source:'GUARDIAN_OBSERVATION',value}]});
 const request=(p:string,m:string,t?:string,b?:unknown,k?:string,tag?:string)=>fetch(base+p,{method:m,redirect:'error',
   headers:{...(t?{authorization:'Bearer '+t}:{}),...(b?{'content-type':'application/json'}:{}),...(k?{'idempotency-key':k}:{}),...(tag===undefined?{}:{'if-match':tag})},...(b?{body:JSON.stringify(b)}:{})});
 beforeAll(async()=>{
   const db=new pg.Pool({connectionString:process.env.DATABASE_URL});
   try{const row=(await db.query("SELECT current_user AS role, rolsuper OR rolbypassrls AS bypass, current_setting('server_version_num') AS version FROM pg_roles WHERE rolname=current_user")).rows[0];
    expect(row.role).toBe('xiaoshuyin_app');expect(row.bypass).toBe(false);expect(row.version).toBe('180006');
   }finally{await db.end();}
   admin=createAdminPool();app=await buildApp({identityBinding:{wechatProvider:new FakeWechatProvider()}});base=await app.listen({host:'127.0.0.1',port:0});
 });
 afterAll(async()=>{await app?.close();await admin?.end();});
 const login=async(code:string)=>{const r=await request('/api/v1/auth/wechat','POST',undefined,{code});expect(r.status).toBe(200);return r.json() as Promise<any>;};
 async function fixture(label:string){
   const code='u03_'+id(); const a=await login(code);
   const family=await request('/api/v1/families','POST',a.sessionToken,{displayName:'合成家庭',creator:{ageBand:'ADULT',ageBandSource:'SELF_STATEMENT'}},id());
   expect(family.status).toBe(201);const f=(await family.json() as any).id;
   const cmd='/api/v1/families/'+f, list=cmd+'/own-observed-member-names';
   const create=await request(cmd+'/members','POST',a.sessionToken,{ageBand:'MINOR_14_17',ageBandSource:'GUARDIAN_OBSERVATION'},id());
   expect(create.status).toBe(201);const child=(await create.json() as any).personId;const target=cmd+'/members/'+child;
   const warmKey=id();const warm=await request(target,'PATCH',a.sessionToken,values(label),warmKey);
   expect(warm.status).toBe(200);const original=(await warm.json() as any).values[0].id;
   return {a,code,f,cmd,list,child,target,warmKey,original,label,t:a.sessionToken as string};
 }
 const state=async(x:Awaited<ReturnType<typeof fixture>>)=>{
   const {rows}=await admin.query(`SELECT
     (SELECT count(*)::int FROM person_profile_values WHERE person_id=$1) AS versions,
     (SELECT count(*)::int FROM business_audit_events WHERE resource_id=$1 AND event_type='MEMBER_PROFILE_VALUE_RECORDED') AS audits,
     (SELECT count(*)::int FROM idempotency_keys WHERE actor_account_id=$2 AND command_type='MEMBER_UPDATE') AS slots`,[x.child,x.a.accountId]);return rows[0];};
 const tag=(v:string)=>'"ppv-'+v+'"';
 it('identifies an older explicitly chosen own creation after cold login, never a roster guess; records once and returns the proven named origin',async()=>{
   const x=await fixture('对照：本人已记录');
   const create=async()=>{const r=await request(x.cmd+'/members','POST',x.t,{ageBand:'MINOR_14_17',ageBandSource:'GUARDIAN_OBSERVATION'},id());expect(r.status).toBe(201);return (await r.json() as any).personId;};
   const p=await create(),p2=await create();expect((await request('/api/v1/auth/logout','POST',x.t)).status).toBe(204);
   const a=await(await request('/api/v1/auth/wechat','POST',null,{code:x.code})).json() as any,t=a.sessionToken;
   const list=x.list+'?view=OWN_CREATED_UNNAMED';
   expect((await request(list,'GET',x.t)).status).toBe(401);
   const r=await request(list,'GET',t);expect(r.status).toBe(200);
   const body=await r.json() as any;expect(body.state).toBe('OWN_CREATED_UNNAMED');expect(body.items.map((x:any)=>x.personId).sort()).toEqual([p,p2].sort());
   const entry=body.items.find((x:any)=>x.personId===p);
   expect(Object.keys(entry).sort()).toEqual(['personId','creationRef','ageBand','createdAt'].sort());
   const key=id(),name='本人亲自辨认后填写';const tag='"created-'+entry.creationRef+'"';
   expect((await request(x.cmd+'/members/'+p2,'PATCH',t,values(name),id(),tag)).status).toBe(409);
   const submit=(k:string)=>request(x.cmd+'/members/'+p,'PATCH',t,values(name),k,tag);
   expect((await submit(key)).status).toBe(204);expect((await submit(key)).status).toBe(204);expect((await submit(id())).status).toBe(409);
   const named=await(await request(x.list,'GET',t)).json() as any;expect(named.items.find((item:any)=>item.personId===p)?.displayName).toBe(name);
   const remaining=await(await request(list,'GET',t)).json() as any;expect(remaining.items.map((x:any)=>x.personId)).toEqual([p2]);
 });
 it('cold same person with no cached child, value or idempotency key gets original, changes it exactly once then cold-reads new reference',async()=>{
   const x=await fixture('合成·纸鸢 "一"');const oldToken=x.t;
   expect((await request('/api/v1/auth/logout','POST',oldToken)).status).toBe(204);expect((await request(x.list,'GET',oldToken)).status).toBe(401);
   const before=await state(x);
   // Fresh process: the only inputs are a loopback origin + synthetic login code.
   const driver=String.raw`
   const {readFileSync}=require('node:fs');const assert=require('node:assert/strict');
   (async()=>{const {base,code}=JSON.parse(readFileSync(0,'utf8'));assert.equal(new URL(base).hostname,'127.0.0.1');
   async function call(p,m='GET',token,b,extra={}){return fetch(base+p,{method:m,headers:{...(token?{authorization:'Bearer '+token}:{}),...(b?{'content-type':'application/json'}:{}),...extra},body:b?JSON.stringify(b):undefined})}
   async function cold(){const a=await(await call('/api/v1/auth/wechat','POST',null,{code})).json();const f=await(await call('/api/v1/families/current','GET',a.sessionToken)).json();const path='/api/v1/families/'+f.id;const r=await call(path+'/own-observed-member-names','GET',a.sessionToken);assert.equal(r.status,200);assert.match(r.headers.get('cache-control'),/no-store/);const j=await r.json();assert.equal(j.state,'AVAILABLE');assert.equal(j.items.length,1);assert.equal(j.nextAfter,null);const item=j.items[0];assert.deepEqual(Object.keys(item).sort(),['displayName','personId','recordedAt','source','valueId'].sort());return {a,path,item};}
   const first=await cold(), o=first.item,t=first.a.sessionToken;const key=crypto.randomUUID();const body={values:[{attribute:'DISPLAY_NAME',source:'GUARDIAN_OBSERVATION',value:'合成·新称呼'}]};const headers={'Idempotency-Key':key,'If-Match':'"ppv-'+o.valueId+'"'};for(let i=0;i<2;i++){const r=await call(first.path+'/members/'+o.personId,'PATCH',t,body,headers);assert.equal(r.status,204);assert.equal(await r.text(),'');assert.match(r.headers.get('cache-control'),/no-store/);}
   assert.equal((await call('/api/v1/auth/logout','POST',t)).status,204);const last=await cold();assert.notEqual(last.item.valueId,o.valueId);assert.equal(last.item.personId,o.personId);assert.equal(last.item.displayName,'合成·新称呼');process.stdout.write(JSON.stringify({id:o.valueId,name:o.displayName,after:last.item.valueId}));})().catch(e=>{console.error(e.message);process.exitCode=1})`;
   const child=spawn(process.execPath,['-e',driver],{env:{NODE_ENV:'test'},stdio:['pipe','pipe','pipe']});
   child.stdin.end(JSON.stringify({base,code:x.code}));let out='',err='';child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>err+=b);
   const rc=await new Promise((ok,bad)=>{child.on('error',bad);child.on('close',ok)});expect(rc,err).toBe(0);
   const ret=JSON.parse(out);expect(ret.id).toBe(x.original);expect(ret.name).toBe(x.label);expect(ret.after).not.toBe(x.original);
   expect(await state(x)).toEqual({versions:before.versions+1,audits:before.audits+1,slots:before.slots+1});
 });
 it('a warm snapshot echo or deleted source does not prove authorship; a retained older than 90d receipt still does',async()=>{
   const x=await fixture('相同合成名');const s=await state(x);
   await admin.query("UPDATE idempotency_keys SET created_at=now()-interval '120 days' WHERE actor_account_id=$1 AND idempotency_key=$2",[x.a.accountId,x.warmKey]);
   expect((await(await request(x.list,'GET',x.t)).json() as any).items[0].valueId).toBe(x.original);
   const other=await request(x.target,'PATCH',x.t,{values:[{attribute:'DISPLAY_NAME',source:'GUARDIAN_RELAY',value:x.label}]},id());
   expect(other.status).toBe(200);expect((await other.json() as any).values).toHaveLength(2);
   await admin.query('DELETE FROM idempotency_keys WHERE actor_account_id=$1 AND idempotency_key=$2',[x.a.accountId,x.warmKey]);
   const before=await state(x);expect(await(await request(x.list,'GET',x.t)).json()).toEqual({state:'UNAVAILABLE'});
   expect((await request(x.target,'PATCH',x.t,values('拒绝'),id(),tag(x.original))).status).toBe(409);
   expect(await state(x)).toEqual(before);expect(s.versions).toBe(1);
 });
 it('same-key concurrency, cross-protocol mismatch, later warm supersession, session revoke deny zero more writes',async()=>{
   const x=await fixture('一');const k=id(),old=tag(x.original),patch=(v:string,key:string=k)=>request(x.target,'PATCH',x.t,values(v),key,old);
   expect((await patch('二',x.warmKey)).status).toBe(409);
   const before=await state(x);const [a,b]=await Promise.all([patch('二'),patch('二')]);expect([a.status,b.status]).toEqual([204,204]);
   expect((await patch('别的')).status).toBe(409);expect((await request(x.target,'PATCH',x.t,values('二'),k)).status).toBe(409);
   expect(await state(x)).toEqual({versions:before.versions+1,slots:before.slots+1,audits:before.audits+1});
   expect((await request(x.target,'PATCH',x.t,values('三'),id())).status).toBe(200);
   const settled=await state(x);expect((await patch('二')).status).toBe(409);
   expect((await request('/api/v1/auth/logout','POST',x.t)).status).toBe(204);expect((await patch('二')).status).toBe(401);expect(await state(x)).toEqual(settled);
 });
 it('malformed tags, extra field, other actor/family or future adult source fail closed; unknown inputs never acquire identifiers',async()=>{
   const x=await fixture('一');const other=await fixture('同名');const s=await state(x);
   for(const h of ['*','W/'+tag(x.original),tag(x.original)+','+tag(x.original),'bad']){
     expect((await request(x.target,'PATCH',x.t,values('二'),id(),h)).status).toBe(422);
   }
   expect((await request(x.target,'PATCH',x.t,{values:[{...values('二').values[0],providedByPersonId:x.a.person.id}]},id(),tag(x.original))).status).toBe(422);
   expect((await request(x.list,'HEAD',x.t)).status).toBe(404);
   expect((await request(x.list+'?subject='+x.child,'GET',x.t)).status).toBe(422);
   expect((await request(x.list,'GET',other.t)).status).toBe(403);expect((await request(x.target,'PATCH',other.t,values('二'),id(),tag(x.original))).status).toBe(403);
   await admin.query("UPDATE person_compliance_profiles SET effective_at=clock_timestamp()+interval '1 day' WHERE person_id=$1",[x.a.person.id]);
   expect((await request(x.list,'GET',x.t)).status).toBe(403);expect((await request(x.target,'PATCH',x.t,values('二'),id(),tag(x.original))).status).toBe(403);
   expect(await state(x)).toEqual(s);
 });

 it('page limit is based only on 21 eligible observations; same labels never collapse, authority is revalidated on the next page',async()=>{
   const x=await fixture('同名');const ids=[x.child];
   // Same name and source, but independent actual users' records.
   for(let i=1;i<22;i++){
     const m=await request(x.cmd+'/members','POST',x.t,{ageBand:'MINOR_14_17',ageBandSource:'GUARDIAN_OBSERVATION'},id());
     expect(m.status).toBe(201); const child=(await m.json() as any).personId;ids.push(child);
     const r=await request(x.cmd+'/members/'+child,'PATCH',x.t,values('同名'),id());expect(r.status).toBe(200);
   }
   // Missing original evidence on one non-edge row cannot influence visible counts or next cursor.
   await admin.query("DELETE FROM idempotency_keys WHERE actor_account_id=$1 AND command_type='MEMBER_UPDATE' AND response_body->>'personId'=$2",[x.a.accountId,ids[4]]);
   const visible=ids.filter(z=>z!==ids[4]).sort();const a=await(await request(x.list,'GET',x.t)).json() as any;
   expect(a.items.map((i:any)=>i.personId)).toEqual(visible.slice(0,20));expect(a.nextAfter).toBe(visible[19]);
   const rest=await(await request(x.list+'?after='+a.nextAfter,'GET',x.t)).json() as any;
   expect(rest.items.map((i:any)=>i.personId)).toEqual(visible.slice(20));expect(rest.nextAfter).toBeNull();
   expect(await(await request(x.list+'?after='+visible[20],'GET',x.t)).json()).toEqual({state:'UNAVAILABLE'});
   await admin.query('UPDATE person_compliance_profiles SET effective_at=clock_timestamp()+interval \'1 hour\' WHERE person_id=$1',[x.a.person.id]);
   const revoked=await request(x.list+'?after='+a.nextAfter,'GET',x.t);expect(revoked.status).toBe(403);expect(await revoked.text()).not.toContain('同名');
 });
 it('foreign author on same source, ambiguous current rows and a different source on the same target never become owned names',async()=>{
   const x=await fixture('本人的称呼'),y=await fixture('别户');
   // Fixture-only proof: preserve same-family membership while changing the underlying authorship.
   await admin.query('INSERT INTO family_members(family_id,person_id) VALUES($1,$2)',[x.f,y.a.person.id]);
   const foreign=await admin.query(`INSERT INTO person_profile_values(person_id,attribute,value_text,source_kind,provided_by_person_id,recorded_by_account_id)
       VALUES($1,'DISPLAY_NAME','不许回显','GUARDIAN_OBSERVATION',$2,$3) RETURNING id`,[x.child,y.a.person.id,y.a.accountId]);
   const before=await state(x);
   expect(await(await request(x.list,'GET',x.t)).json()).toEqual({state:'UNAVAILABLE'});
   expect((await request(x.target,'PATCH',x.t,values('冲突'),id(),tag(x.original))).status).toBe(409);
   expect(await state(x)).toEqual(before);
   await admin.query("UPDATE person_profile_values SET status='SUPERSEDED' WHERE id=$1",[foreign.rows[0].id]);
   const relay=await request(x.target,'PATCH',x.t,{values:[{attribute:'DISPLAY_NAME',source:'GUARDIAN_RELAY',value:'不应返回'}]},id());
   expect(relay.status).toBe(200);
   const privateList=await request(x.list,'GET',x.t);const raw=await privateList.text();expect(raw).toContain(x.label);expect(raw).not.toContain('不应返回');
   expect((await request(x.target,'PATCH',x.t,values('只改原记'),id(),tag(x.original))).status).toBe(204);
   expect((await admin.query("SELECT count(*)::int AS n FROM person_profile_values WHERE person_id=$1 AND status='RECORDED' AND source_kind='GUARDIAN_RELAY'",[x.child])).rows[0].n).toBe(1);
 });
 it('target future age, unknown provenance or target binding returns no material and denies cold edit',async()=>{
   const x=await fixture('不公开'); const original=await state(x);
   const check=async()=>{expect(await(await request(x.list,'GET',x.t)).json()).toEqual({state:'UNAVAILABLE'});
     expect((await request(x.target,'PATCH',x.t,values('拒'),id(),tag(x.original))).status).toBe(403);expect(await state(x)).toEqual(original);};
   await admin.query("UPDATE person_compliance_profiles SET effective_at=clock_timestamp()+interval '2 days' WHERE person_id=$1",[x.child]);await check();
   await admin.query("UPDATE person_compliance_profiles SET effective_at=clock_timestamp(),verified_source='STAFF_RECORD' WHERE person_id=$1",[x.child]);await check();
   await admin.query("UPDATE person_compliance_profiles SET verified_source='GUARDIAN_OBSERVATION' WHERE person_id=$1",[x.child]);
   const newAccount=(await admin.query("INSERT INTO accounts(wechat_openid) VALUES($1) RETURNING id",['u03_fixture_'+id()])).rows[0].id;
   await admin.query('UPDATE persons SET account_id=$1 WHERE id=$2',[newAccount,x.child]);await check();
 });
 it('actual concurrent warm replacement invalidates an in-flight conditional edit without superseding the replacement',async()=>{
   const x=await fixture('原名');const before=await state(x);const guard=await admin.connect();
   let pendingA:Promise<Response>|undefined,pendingB:Promise<Response>|undefined;
   try{
    await guard.query('BEGIN');await guard.query('SELECT person_id FROM person_compliance_profiles WHERE person_id=$1 FOR UPDATE',[x.child]);
    pendingA=request(x.target,'PATCH',x.t,values('另一次暖态'),id());
    const waitFor=async(n:number)=>{for(let i=0;i<150;i++){
      const r=await admin.query("SELECT count(*)::int AS cnt FROM pg_stat_activity WHERE usename='xiaoshuyin_app' AND datname=current_database() AND wait_event_type='Lock' AND query LIKE '%person_compliance_profiles%'");
      if(r.rows[0].cnt>=n)return;await new Promise(res=>setTimeout(res,10));
    }throw Error('fixture did not observe distinct queued profile lockers');};
    await waitFor(1);pendingB=request(x.target,'PATCH',x.t,values('过期冷态'),id(),tag(x.original));await waitFor(2);
    await guard.query('COMMIT');
    expect((await pendingA).status).toBe(200);expect((await pendingB).status).toBe(409);
    expect(await state(x)).toEqual({versions:before.versions+1,audits:before.audits+1,slots:before.slots+1});
    expect((await(await request(x.list,'GET',x.t)).json() as any).items[0].displayName).toBe('另一次暖态');
   }finally{await guard.query('ROLLBACK');guard.release();await Promise.allSettled([pendingA,pendingB]);}
 });


 it('a real source from another family involving exactly the same person and account cannot be re-used under new family context',async()=>{
   const x=await fixture('仅原户可见');const neutral=await login('u03_fixture_'+id());
   const controlled=await admin.connect(); let otherFamily:string;
   try{
    await controlled.query('BEGIN');
    await controlled.query('UPDATE families SET created_by_person_id=$1 WHERE id=$2',[neutral.person.id,x.f]);
    await controlled.query('INSERT INTO family_members(family_id,person_id) VALUES($1,$2)',[x.f,neutral.person.id]);
    otherFamily=(await controlled.query("INSERT INTO families(display_name,created_by_person_id) VALUES('合成新户',$1) RETURNING id",[x.a.person.id])).rows[0].id;
    await controlled.query('INSERT INTO family_members(family_id,person_id) VALUES($1,$2),($1,$3)',[otherFamily,x.a.person.id,x.child]);
    await controlled.query('COMMIT');
   }finally{await controlled.query('ROLLBACK');controlled.release();}
   const before=await state(x);const current=await request('/api/v1/families/current','GET',x.t);expect((await current.json() as any).id).toBe(otherFamily);
   expect((await request(x.list,'GET',x.t)).status).toBe(403);
   const p='/api/v1/families/'+otherFamily;const nothing=await request(p+'/own-observed-member-names','GET',x.t);
   expect(nothing.status).toBe(200);expect(await nothing.json()).toEqual({state:'UNAVAILABLE'});
   expect((await request(p+'/members/'+x.child,'PATCH',x.t,values('不可迁借'),id(),tag(x.original))).status).toBe(409);
   expect(await state(x)).toEqual(before);
 });
 it('entered request whose real test session expires behind a target lock cannot release a name or commit a conditional write',async()=>{
   const x=await fixture('限时别名');const before=await state(x);
   const secret=process.env['SESSION_SECRET']!;const current=verifyToken(x.t,secret,-1)!;expect(current.accountId).toBe(x.a.accountId);
   const until=Math.floor(Date.now()/1000)+3;
   const short=signToken({...current,exp:until},secret);
   const locked=await admin.connect();let get:Promise<Response>|undefined,edit:Promise<Response>|undefined;
   try{await locked.query('BEGIN');await locked.query('SELECT person_id FROM person_compliance_profiles WHERE person_id=$1 FOR UPDATE',[x.child]);
     get=request(x.list,'GET',short);
     for(let n=0;;n++){const {rows}=await admin.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE usename='xiaoshuyin_app' AND datname=current_database() AND wait_event_type='Lock' AND query LIKE '%person_compliance_profiles%') AS held");
       if(rows[0].held)break;if(n>120)throw Error('read did not reach its current target gate');await new Promise(r=>setTimeout(r,5));}
     edit=request(x.target,'PATCH',short,values('过期不得写'),id(),tag(x.original));
     await new Promise(r=>setTimeout(r,Math.max(0,until*1000-Date.now())+80));await locked.query('COMMIT');
     for(const res of await Promise.all([get,edit])){expect(res.status).toBe(401);expect(await res.text()).not.toContain(x.label);}
     expect(await state(x)).toEqual(before);
   }finally{await locked.query('ROLLBACK');locked.release();await Promise.allSettled([get,edit]);}
 });
 it('missing or malformed settled 204 proof never restarts an edit or makes the current successor visible',async()=>{
   const x=await fixture('原称呼');const k=id();const apply=()=>request(x.target,'PATCH',x.t,values('新称呼'),k,tag(x.original));
   expect((await apply()).status).toBe(204);const q=" WHERE actor_account_id=$1 AND command_type='MEMBER_UPDATE' AND idempotency_key=$2";
   const malformed=await admin.query("UPDATE idempotency_keys SET response_body=response_body - 'expectedValueId'"+q,[x.a.accountId,k]);
   expect(malformed.rowCount).toBe(1);const before=await state(x);expect((await apply()).status).toBe(409);expect(await state(x)).toEqual(before);
   expect(await(await request(x.list,'GET',x.t)).json()).toEqual({state:'UNAVAILABLE'});
   expect((await admin.query('DELETE FROM idempotency_keys'+q,[x.a.accountId,k])).rowCount).toBe(1);const afterErase=await state(x);
   expect((await apply()).status).toBe(409);expect(await state(x)).toEqual(afterErase);
 });

});
