/**
 * SH-T2 / SH-T3. Real ordinary API transactions and TCP; existing synthetic
 * AUTH-007 policy fixture only. All test mutations and DDL below belong to
 * an independently migrated disposable test database.
 */
import { afterAll,beforeAll,describe,expect,it } from 'vitest';
import pg from 'pg';
import { request as httpRequest } from 'node:http';
import { buildApp } from '../../apps/server/api/src/app.js';
import { enterSafetyHold } from '../../apps/server/api/src/safety/enter-safety-hold.js';
import { resolveRisk } from '../../apps/server/api/src/safety/resolve-risk.js';
import { runSafetyPrecheck,type ApprovedPolicyIdentity } from '../../packages/domain/src/safety/index.js';
import { createAdminPool } from '../setup/db.js';
import { createSafetyFixture,type ActorSession,type SafetyFixture,type CaseSummary } from '../setup/safety.js';
import { createGoalResponsibilityTestDatabase } from '../setup/goal-responsibility-database.js';

const POLICY: ApprovedPolicyIdentity = {
  policyRef:'policy.auth007.fixture',policyVersion:'7',
  ruleRef:'rule.auth007.fixture',ruleVersion:'3',
};
const PREFIX='sh01_current_hold_';
let seq=0;
const key=(label:string)=>PREFIX+label+'-'+Date.now()+'-'+seq++;
const endpoint=(id:string)=>'/api/v1/staff/cases/'+id+'/safety/current-hold';

describe('SH01 current exact Safety Hold registration',()=>{
  let disposable:()=>Promise<void>;
  let fixture:SafetyFixture;
  let admin:pg.Pool;
  let origin:string;
  async function scenario(label:string){
    const owner=await fixture.login(label+'_owner');
    const reader=await fixture.login(label+'_reader');
    const ordinary=await fixture.login(label+'_ordinary');
    await fixture.createFamily(owner,label);
    const subject=await fixture.createCase(owner);
    return {owner,reader,ordinary,subject};
  }
  async function seed(actor:ActorSession,subject:CaseSummary,granter:ActorSession,capability='SAFETY_RESOLVE',grantOnly=false){
    const grant=await admin.query<{id:string}>(
      "INSERT INTO staff_assignments (account_id,person_id,capability,scope_type,granted_by_account_id,valid_from,valid_until) VALUES ($1,$2,$3,'GLOBAL',$4,clock_timestamp()-interval '1 hour',clock_timestamp()+interval '1 hour') RETURNING id",
      [actor.accountId,actor.personId,capability,granter.accountId]);
    const grantId=grant.rows[0]!.id;
    if(grantOnly)return {grantId,assignmentId:null};
    const a=await admin.query<{id:string}>(
      "INSERT INTO staff_assignments (account_id,person_id,capability,scope_type,family_id,case_id,capability_grant_id,granted_by_account_id,valid_from,valid_until) VALUES ($1,$2,$3,'CASE',$4,$5,$6,$7,clock_timestamp()-interval '30 minutes',clock_timestamp()+interval '30 minutes') RETURNING id",
      [actor.accountId,actor.personId,capability,subject.familyId,subject.id,grantId,granter.accountId]);
    return {grantId,assignmentId:a.rows[0]!.id};
  }
  function enter(owner:ActorSession,subject:CaseSummary){
    const decision=runSafetyPrecheck({
      case:{caseId:subject.id,status:subject.status as never,version:subject.version},
      trustedPolicyIdentity:POLICY,
      approvedEvaluation:{outcome:'HOLD_REQUIRED',...POLICY,
        riskCategoryRef:'CATEGORY_AUTH007_FIXTURE',evidenceRefs:[]},
    });
    return enterSafetyHold(fixture.pool,{accountId:owner.accountId,personId:owner.personId,
      caseId:subject.id,idempotencyKey:key('enter'),expectedCaseVersion:subject.version,
      decision,trustedPolicyIdentity:POLICY});
  }
  async function resolve(reader:ActorSession,owner:ActorSession,subject:CaseSummary){
    const held=await fixture.getCase(subject.id);
    const message=await fixture.app.inject({method:'POST',
      url:'/api/v1/cases/'+subject.id+'/messages',
      headers:{authorization:'Bearer '+owner.token,'idempotency-key':key('evidence')},
      payload:{content:'AUTH-007 review evidence fixture'}});
    expect(message.statusCode).toBe(201);
    return resolveRisk(fixture.pool,{accountId:reader.accountId,personId:reader.personId,
      caseId:subject.id,idempotencyKey:key('resolve'),expectedCaseVersion:held.version,
      reviewEvidenceRefs:[{kind:'MESSAGE',ref:message.json().id as string}],
      trustedPolicyIdentity:POLICY});
  }
  async function read(id:string,actor?:ActorSession,opts:RequestInit={},suffix=''){
    const response=await fetch(origin+endpoint(id)+suffix,{
      ...opts, headers:{...(actor?{authorization:'Bearer '+actor.token}:{}),...opts.headers},
    });
    return {status:response.status,headers:response.headers,
      value:opts.method==='HEAD'?null:await response.json().catch(()=>null)};
  }
  async function exactRegistration(id:string){
    const r=await admin.query<{recorded:string}>(
      "SELECT to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS recorded FROM risk_events WHERE case_id=$1 AND event_kind='HOLD_ENTERED' AND NOT EXISTS (SELECT 1 FROM risk_events resolved WHERE resolved.resolution_of_risk_event_id=risk_events.id AND resolved.event_kind='RISK_RESOLVED')",
      [id]);
    expect(r.rows).toHaveLength(1);
    return r.rows[0]!.recorded;
  }
  function privateResponse(response:Awaited<ReturnType<typeof read>>){
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.has('etag')).toBe(false);
  }
  async function noReadWrites(id:string,action:()=>Promise<void>){
    const snapshot=async()=>{
      const counts=await admin.query(
        'SELECT (SELECT count(*) FROM risk_events WHERE case_id=$1)::text AS risk, (SELECT count(*) FROM case_events WHERE case_id=$1)::text AS events, (SELECT count(*) FROM business_audit_events)::text AS audit, (SELECT count(*) FROM idempotency_keys)::text AS idem, (SELECT count(*) FROM staff_assignments)::text AS assignments',
        [id]);
      return {subject:await fixture.getCase(id),counts:counts.rows[0]};
    };
    const before=await snapshot();
    await action();
    expect(await snapshot()).toEqual(before);
  }
  beforeAll(async()=>{
    disposable=await createGoalResponsibilityTestDatabase();
    admin=createAdminPool();
    const app=await buildApp();
    fixture=createSafetyFixture({app,admin,prefix:PREFIX});
    origin=await app.listen({host:'127.0.0.1',port:0});
    const actual=await fixture.pool.query<{rolname:string;rolsuper:boolean;rolbypassrls:boolean}>(
      'SELECT rolname,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user');
    expect(actual.rows).toEqual([{rolname:'xiaoshuyin_app',rolsuper:false,rolbypassrls:false}]);
  },120_000);
  afterAll(async()=>{
    try{await fixture?.app.close();await fixture?.close();await admin?.end();}
    finally{await disposable?.();}
  });
  it('reads only actual original committed registration time and committed resolution; exact shapes and no writes',async()=>{
    const s=await scenario('state');
    await seed(s.reader,s.subject,s.owner);
    await noReadWrites(s.subject.id,async()=>{
      const r=await read(s.subject.id,s.reader);
      privateResponse(r);expect(r.status).toBe(200);expect(r.value).toEqual({state:'NOT_REGISTERED'});
    });
    await enter(s.owner,s.subject);
    const at=await exactRegistration(s.subject.id);
    expect(at).toMatch(/\.\d{6}Z$/);
    await noReadWrites(s.subject.id,async()=>{
      for(let i=0;i<2;i++){
        const r=await read(s.subject.id,s.reader);
        privateResponse(r);expect(r.status).toBe(200);
        expect(r.value).toEqual({state:'REGISTERED',recordedAt:at});
      }
    });
    expect((await resolve(s.reader,s.owner,s.subject)).status).toBe(200);
    await noReadWrites(s.subject.id,async()=>{
      const r=await read(s.subject.id,s.reader);
      privateResponse(r);expect(r.value).toEqual({state:'NOT_REGISTERED'});
    });
    await enter(s.owner,await fixture.getCase(s.subject.id));
    const current=await exactRegistration(s.subject.id);
    const history=await admin.query<{count:string}>("SELECT count(*)::text AS count FROM risk_events WHERE case_id=$1 AND event_kind='HOLD_ENTERED'",[s.subject.id]);
    expect(history.rows[0]?.count).toBe('2');
    const second=await read(s.subject.id,s.reader);
    expect(second.value).toEqual({state:'REGISTERED',recordedAt:current});
  },30_000);

  it('denies absent, wrong identity, wrong Case, grant-only, SAFETY_REVIEW and retired grant; no information in errors',async()=>{
    const s=await scenario('denial');
    await enter(s.owner,s.subject);
    await seed(s.reader,s.subject,s.owner);
    const unrelated=await scenario('wrong_case');
    const grantOnly=await fixture.login('grant_only');
    await seed(grantOnly,s.subject,s.owner,'SAFETY_RESOLVE',true);
    const reviewOnly=await fixture.login('review_only');
    await seed(reviewOnly,s.subject,s.owner,'SAFETY_REVIEW');
    const revoked=await fixture.login('revoked');
    const auth=await seed(revoked,s.subject,s.owner);
    await admin.query('UPDATE staff_assignments SET revoked_at=clock_timestamp(),revoked_by_account_id=$2 WHERE id=$1',[auth.assignmentId,s.owner.accountId]);
    await noReadWrites(s.subject.id,async()=>{
      const unauth=await read(s.subject.id);
      privateResponse(unauth);expect(unauth.status).toBe(401);
      for(const actor of [s.owner,s.ordinary,grantOnly,reviewOnly,revoked]){
        const r=await read(s.subject.id,actor);
        privateResponse(r);expect(r.status).toBe(403);
        expect(r.value).not.toHaveProperty('recordedAt');
        expect(r.value).not.toHaveProperty('state');
      }
      const wrong=await read(unrelated.subject.id,s.reader);
      const absent=await read('ffffffff-ffff-4fff-8fff-ffffffffffff',s.reader);
      expect(wrong.status).toBe(403);expect(absent.status).toBe(403);
      expect(wrong.value).not.toHaveProperty('state');expect(absent.value).not.toHaveProperty('state');
    });
    await admin.query("UPDATE accounts SET status='DISABLED' WHERE id=$1",[s.reader.accountId]);
    expect((await read(s.subject.id,s.reader)).status).toBe(401);
  },30_000);

  it('cold login to the same account returns the same original time; logout, parent revoke and expired assignment are denied',async()=>{
    const s=await scenario('relogin');
    const code=key('stable_reader');
    const signIn=async():Promise<ActorSession>=>{
      const r=await fetch(origin+'/api/v1/auth/wechat',{method:'POST',
        headers:{'content-type':'application/json'},body:JSON.stringify({code})});
      expect(r.status).toBe(200);const b=await r.json() as any;
      return {accountId:b.accountId,personId:b.person.id,token:b.sessionToken};
    };
    const initial=await signIn();
    const pair=await seed(initial,s.subject,s.owner);
    await enter(s.owner,s.subject);
    const time=await exactRegistration(s.subject.id);
    const renewed=await signIn();
    expect(renewed.accountId).toBe(initial.accountId);expect(renewed.personId).toBe(initial.personId);
    const fresh=await read(s.subject.id,renewed);
    expect(fresh.value).toEqual({state:'REGISTERED',recordedAt:time});
    const logout=await fetch(origin+'/api/v1/auth/logout',{method:'POST',headers:{authorization:'Bearer '+renewed.token}});
    expect(logout.status).toBe(204);
    expect((await read(s.subject.id,renewed)).status).toBe(401);
    const third=await signIn();
    expect((await read(s.subject.id,third)).value).toEqual({state:'REGISTERED',recordedAt:time});
    await admin.query('UPDATE staff_assignments SET revoked_at=clock_timestamp(),revoked_by_account_id=$2 WHERE id=$1',[pair.grantId,s.owner.accountId]);
    expect((await read(s.subject.id,third)).status).toBe(403);
    const expired=await fixture.login('expiry_reader');
    const exp=await seed(expired,s.subject,s.owner);
    await admin.query("UPDATE staff_assignments SET valid_until=clock_timestamp()-interval '1 second' WHERE id=$1",[exp.assignmentId]);
    expect((await read(s.subject.id,expired)).status).toBe(403);
  },30_000);

  it('never advertises or executes HEAD, other methods or extra query/body',async()=>{
    const s=await scenario('method');
    await seed(s.reader,s.subject,s.owner);
    await enter(s.owner,s.subject);
    await noReadWrites(s.subject.id,async()=>{
      expect((await read(s.subject.id,s.reader,{method:'HEAD'})).status).toBe(404);
      for(const method of ['POST','PUT','PATCH','DELETE']){
        expect((await read(s.subject.id,s.reader,{method})).status).toBe(404);
      }
      const unexpected=await read(s.subject.id,s.reader,{},'?view=other');
      privateResponse(unexpected);expect(unexpected.status).toBe(422);
      const conditional=await read(s.subject.id,s.reader,{headers:{'If-None-Match':'*'}});
      privateResponse(conditional);expect(conditional.status).toBe(200);
      const payload='{}';
      const requestBody=await new Promise<{status:number;cache?:string|string[];etag?:string|string[];value:any}>((resolve,reject)=>{
        const req=httpRequest(origin+endpoint(s.subject.id),{method:'GET',headers:{authorization:'Bearer '+s.reader.token,'Content-Type':'application/json','Content-Length':Buffer.byteLength(payload)}},res=>{
          let body='';res.setEncoding('utf8');res.on('data',chunk=>{body+=chunk;});res.on('end',()=>resolve({status:res.statusCode!,cache:res.headers['cache-control'],etag:res.headers.etag,value:JSON.parse(body)}));
        });req.on('error',reject);req.end(payload);
      });
      expect([400,422]).toContain(requestBody.status);expect(requestBody.cache).toBe('private, no-store');expect(requestBody.etag).toBeUndefined();expect(requestBody.value).not.toHaveProperty('state');
      const bad=await read('not-a-case-id',s.reader);
      privateResponse(bad);expect(bad.status).toBe(422);
      const unauthorizedBad=await read('not-a-case-id');
      privateResponse(unauthorizedBad);expect(unauthorizedBad.status).toBe(401);
    });
  },20_000);

  it('returns UNAVAILABLE for a HOLD without original trace or two unresolved original-shape traces',async()=>{
    const missing=await scenario('missing');
    await seed(missing.reader,missing.subject,missing.owner);
    await fixture.setCaseStatus(missing.subject.id,'SAFETY_HOLD'); // isolated inconsistency fixture only
    const distinct=await scenario('ambiguous');
    await seed(distinct.reader,distinct.subject,distinct.owner);
    await enter(distinct.owner,distinct.subject);
    await admin.query(
      "INSERT INTO risk_events (family_id,case_id,actor_account_id,event_kind,decision_case_version,policy_ref,policy_version,rule_ref,rule_version,risk_category_ref,evidence_refs) SELECT family_id,case_id,actor_account_id,event_kind,decision_case_version,policy_ref,policy_version,rule_ref,rule_version,risk_category_ref,evidence_refs FROM risk_events WHERE case_id=$1 AND event_kind='HOLD_ENTERED'",
      [distinct.subject.id]); // duplicate trace solely in the disposable fixture
    for(const s of [missing,distinct]){
      await noReadWrites(s.subject.id,async()=>{
        const r=await read(s.subject.id,s.reader);
        privateResponse(r);expect(r.status).toBe(200);expect(r.value).toEqual({state:'UNAVAILABLE'});
      });
    }
  },30_000);

  // Original command's actual INSERT is paused by an isolated test-only
  // trigger on the synthetic case. No returned business data is fabricated.
  async function holdBarrier(id:string,rollback:boolean,event:'HOLD_ENTERED'|'RISK_RESOLVED'='HOLD_ENTERED'){
    const serial=seq++;
    const fn='sh01_hold_barrier_'+serial, tr='sh01_hold_trigger_'+serial;
    const first=7011,second=120_000+serial;
    const locker=await admin.connect();
    let released=false;
    try{
      await locker.query('SELECT pg_advisory_lock($1,$2)',[first,second]);
      await admin.query('CREATE FUNCTION public.'+fn+'() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN IF NEW.case_id = '+ "'"+id+"'::uuid AND NEW.event_kind = '"+event+"' THEN PERFORM pg_advisory_xact_lock("+first+','+second+'); '+(rollback?"RAISE EXCEPTION 'SH01_SYNTHETIC_ROLLBACK'; ":'')+'END IF; RETURN NEW; END; $fixture$');
      await admin.query('CREATE TRIGGER '+tr+' AFTER INSERT ON risk_events FOR EACH ROW EXECUTE FUNCTION public.'+fn+'()');
    }catch(error){
      await locker.query('SELECT pg_advisory_unlock($1,$2)',[first,second]).catch(()=>undefined);
      await admin.query('DROP TRIGGER IF EXISTS '+tr+' ON risk_events').catch(()=>undefined);
      await admin.query('DROP FUNCTION IF EXISTS public.'+fn+'()').catch(()=>undefined);
      locker.release();throw error;
    }
    const release=async()=>{
      if(released)return;
      released=true;await locker.query('SELECT pg_advisory_unlock($1,$2)',[first,second]);
    };
    return {
      release,
      async reached(){
        for(let i=0;i<200;i++){
          const found=await admin.query<{waiting:boolean}>(
            "SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND classid::bigint=$1 AND objid::bigint=$2 AND objsubid=2 AND NOT granted) AS waiting",
            [first,second]);
          if(found.rows[0]?.waiting)return;
          await admin.query('SELECT pg_sleep(0.01)');
        }
        throw new Error('Original ordinary writer did not reach real risk INSERT');
      },
      async cleanup(){
        try{await release();await admin.query('DROP TRIGGER '+tr+' ON risk_events');await admin.query('DROP FUNCTION public.'+fn+'()');}
        finally{locker.release();}
      },
    };
  }
  for(const rollback of [false,true]){
    it('does not disclose an uncommitted original Hold and observes physical '+(rollback?'rollback':'commit'),async()=>{
      const s=await scenario(rollback?'rollback':'commit');
      await seed(s.reader,s.subject,s.owner);
      const b=await holdBarrier(s.subject.id,rollback);
      let writer:ReturnType<typeof enter>|undefined;
      let reading:Promise<Awaited<ReturnType<typeof read>>>|undefined;
      try{
        writer=enter(s.owner,s.subject);
        // Attach immediately to avoid unhandled rejection on the rollback case.
        void writer.catch(()=>undefined);
        await b.reached();
        expect(await fixture.countRiskEvents(s.subject.id)).toBe(0);
        let finished=false;
        reading=read(s.subject.id,s.reader).finally(()=>{finished=true;});
        // Actual ordinary reader either blocks on the original Case lock or
        // fails closed within its explicit timeout. It never sees the trace.
        let observedOrdinaryLock=false;
        for(let i=0;i<100&&!finished;i++){
          const blocked=await admin.query<{waiting:boolean}>(
            "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND usename='xiaoshuyin_app' AND wait_event_type='Lock' AND query LIKE '%set_staff_case_context%') AS waiting");
          if(blocked.rows[0]?.waiting){observedOrdinaryLock=true;break;}
          await admin.query('SELECT pg_sleep(0.01)');
        }
        expect(observedOrdinaryLock||finished).toBe(true);
        if(finished){
          const pre=await reading;expect(pre.value).not.toHaveProperty('recordedAt');
          expect([403,503]).toContain(pre.status);
        }
        await b.release();
        if(rollback)await expect(writer).rejects.toBeDefined();
        else await writer;
        const inFlight=await reading;
        if(inFlight.status===200){
          expect(inFlight.value).toEqual(rollback?{state:'NOT_REGISTERED'}:{state:'REGISTERED',recordedAt:await exactRegistration(s.subject.id)});
        }else expect([403,503]).toContain(inFlight.status);
        const final=await read(s.subject.id,s.reader);
        expect(final.status).toBe(200);
        expect(final.value).toEqual(rollback?{state:'NOT_REGISTERED'}:{state:'REGISTERED',recordedAt:await exactRegistration(s.subject.id)});
      }finally{
        await b.release();await writer?.catch(()=>undefined);await reading?.catch(()=>undefined);await b.cleanup();
      }
    },30_000);
  }

  it('reports a true historical CLOSED zero-trace case, never an inconsistent ordinary case or unusable timestamp',async()=>{
    const closed=await scenario('closed');await seed(closed.reader,closed.subject,closed.owner);
    await fixture.setCaseStatus(closed.subject.id,'CLOSED');
    const closedResult=await read(closed.subject.id,closed.reader);privateResponse(closedResult);
    expect(closedResult.status).toBe(200);expect(closedResult.value).toEqual({state:'NOT_REGISTERED'});
    const inconsistent=await scenario('ordinary_with_unresolved');await seed(inconsistent.reader,inconsistent.subject,inconsistent.owner);
    await enter(inconsistent.owner,inconsistent.subject);await fixture.setCaseStatus(inconsistent.subject.id,'WAITING');
    const contradiction=await read(inconsistent.subject.id,inconsistent.reader);privateResponse(contradiction);
    expect(contradiction.value).toEqual({state:'UNAVAILABLE'});
    const invalid=await scenario('invalid_time');await seed(invalid.reader,invalid.subject,invalid.owner);
    // Only isolated admin fixture insertion; the runtime read remains the original ordinary RLS.
    await fixture.setCaseStatus(invalid.subject.id,'SAFETY_HOLD');
    await admin.query("INSERT INTO risk_events (family_id,case_id,actor_account_id,event_kind,decision_case_version,policy_ref,policy_version,rule_ref,rule_version,risk_category_ref,evidence_refs,created_at) VALUES ($1,$2,$3,'HOLD_ENTERED',$4,$5,$6,$7,$8,'CATEGORY_AUTH007_FIXTURE','[]','infinity')",
      [invalid.subject.familyId,invalid.subject.id,invalid.owner.accountId,invalid.subject.version,POLICY.policyRef,POLICY.policyVersion,POLICY.ruleRef,POLICY.ruleVersion]);
    await noReadWrites(invalid.subject.id,async()=>{
      const result=await read(invalid.subject.id,invalid.reader);privateResponse(result);
      expect(result.status).toBe(503);expect(result.value).not.toHaveProperty('recordedAt');expect(result.value).not.toHaveProperty('state');
    });
  },30_000);

  it('rejects an unrepresentable original era rather than relabeling a finite database timestamp',async()=>{
    const s=await scenario('bad_era');await seed(s.reader,s.subject,s.owner);await fixture.setCaseStatus(s.subject.id,'SAFETY_HOLD');
    await admin.query("INSERT INTO risk_events (family_id,case_id,actor_account_id,event_kind,decision_case_version,policy_ref,policy_version,rule_ref,rule_version,risk_category_ref,evidence_refs,created_at) VALUES ($1,$2,$3,'HOLD_ENTERED',$4,$5,$6,$7,$8,'CATEGORY_AUTH007_FIXTURE','[]','0001-01-02 00:00:00+00 BC')",
      [s.subject.familyId,s.subject.id,s.owner.accountId,s.subject.version,POLICY.policyRef,POLICY.policyVersion,POLICY.ruleRef,POLICY.ruleVersion]);
    const r=await read(s.subject.id,s.reader);privateResponse(r);expect(r.status).toBe(503);expect(r.value).not.toHaveProperty('recordedAt');
  });

  it('rechecks the actual expiry at send, after handler and physical commit before serialization',async()=>{
    const s=await scenario('send_expiry');const auth=await seed(s.reader,s.subject,s.owner);await enter(s.owner,s.subject);
    let expiry:string;let reached=false;
    const delayed=await buildApp({onRoute(route){
      if(route.method==='GET'&&route.url==='/api/v1/staff/cases/:caseId/safety/current-hold'){
        route.preSerialization=async(_req:unknown,reply:{statusCode:number},payload:unknown)=>{
          if(!reached&&reply.statusCode===200){
            reached=true;const before=await admin.query<{valid:boolean}>('SELECT clock_timestamp()<$1::timestamptz AS valid',[expiry]);expect(before.rows[0]?.valid).toBe(true);
            const crossed=await admin.query<{expired:boolean}>("SELECT clock_timestamp()>=$1::timestamptz AS expired FROM (SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM ($1::timestamptz-clock_timestamp())))+0.02)) AS barrier",[expiry]);expect(crossed.rows[0]?.expired).toBe(true);
          }
          return payload;
        };
      }
    }});
    try{
      const url=await delayed.listen({host:'127.0.0.1',port:0});expiry=(await admin.query<{expiry:string}>("UPDATE staff_assignments SET valid_until=clock_timestamp()+interval '2200 milliseconds' WHERE id=$1 RETURNING valid_until::text AS expiry",[auth.assignmentId])).rows[0]!.expiry;
      const r=await fetch(url+endpoint(s.subject.id),{headers:{authorization:'Bearer '+s.reader.token}});expect(reached).toBe(true);expect(r.headers.get('cache-control')).toBe('private, no-store');expect(r.status).toBe(403);const body=await r.json();expect(body).not.toHaveProperty('state');expect(body).not.toHaveProperty('recordedAt');
    }finally{await delayed.close();}
  },30_000);

  it('denies duplicate active exact pairs, future assignment and service-control alone',async()=>{
    const s=await scenario('more_denials');await enter(s.owner,s.subject);
    const duplicate=await fixture.login('duplicate');await seed(duplicate,s.subject,s.owner);await seed(duplicate,s.subject,s.owner);
    const future=await fixture.login('future');const pair=await seed(future,s.subject,s.owner);
    await admin.query("UPDATE staff_assignments SET valid_from=clock_timestamp()+interval '1 minute' WHERE id=$1",[pair.assignmentId]);
    const control=await fixture.login('control');await seed(control,s.subject,s.owner,'SERVICE_CONTROL',true);
    for(const actor of [duplicate,future,control]){
      const result=await read(s.subject.id,actor);privateResponse(result);expect(result.status).toBe(403);expect(result.value).not.toHaveProperty('state');
    }
  },30_000);

  function signal<T>(){
    let finish!:(value:T)=>void;const promise=new Promise<T>(resolve=>{finish=resolve;});return {promise,finish};
  }
  async function within<T>(p:Promise<T>,ms=3500):Promise<T>{
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{return await Promise.race([p,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('SH01 did not reach real test barrier')),ms);})]);}
    finally{if(timer)clearTimeout(timer);}
  }
  const queryText=(a:unknown)=>typeof a==='string'?a:(a as {text?:string})?.text??'';
  function queryValues(a:unknown,b:unknown):unknown[]{return Array.isArray(b)?b:((a as {values?:unknown[]})?.values??[]);}
  // Specific actual result only: schedule, never substitute a row or predicate.
  function pauseAfterRegistration(id:string){
    const original=pg.Client.prototype.query;
    const reached=signal<pg.Client>(), proceed=signal<void>();let hit=false;
    pg.Client.prototype.query=function(this:pg.Client,...args:any[]):any{
      if(!hit&&queryText(args[0]).startsWith('SELECT c.status, ARRAY(')&&queryValues(args[0],args[1])[0]===id){
        hit=true;return Promise.resolve(Reflect.apply(original,this,args)).then(async value=>{
          reached.finish(this);await proceed.promise;return value;
        });
      }
      return Reflect.apply(original,this,args);
    } as typeof original;
    return {reached:reached.promise,release:()=>proceed.finish(undefined),cleanup:()=>{proceed.finish(undefined);pg.Client.prototype.query=original;}};
  }
  async function waitBlocked(pid:number,settled:()=>boolean){
    for(let i=0;i<200&&!settled();i++){
      const r=await admin.query<{blocked:boolean}>('SELECT cardinality(pg_blocking_pids($1))>0 AS blocked',[pid]);
      if(r.rows[0]?.blocked)return true;await admin.query('SELECT pg_sleep(0.01)');
    }return false;
  }

  for(const operation of ['parent','child','disable'] as const){
    it('real reader-first lock serializes concurrent '+operation+' and rejects the next request',async()=>{
      const s=await scenario('read_first_'+operation);const auth=await seed(s.reader,s.subject,s.owner);await enter(s.owner,s.subject);
      const at=await exactRegistration(s.subject.id);const barrier=pauseAfterRegistration(s.subject.id);const mutator=await admin.connect();
      let reading:ReturnType<typeof read>|undefined, mutating:Promise<unknown>|undefined;
      try{
        reading=read(s.subject.id,s.reader);void reading.catch(()=>undefined);await within(barrier.reached);
        const {rows}=await mutator.query<{pid:number}>('SELECT pg_backend_pid() AS pid');let mutationFinished=false;
        const statement=operation==='disable'?mutator.query("UPDATE accounts SET status='DISABLED' WHERE id=$1",[s.reader.accountId]):mutator.query('UPDATE staff_assignments SET revoked_at=clock_timestamp(),revoked_by_account_id=$2 WHERE id=$1',[operation==='parent'?auth.grantId:auth.assignmentId,s.owner.accountId]);
        mutating=statement.finally(()=>{mutationFinished=true;});void mutating.catch(()=>undefined);
        expect(await waitBlocked(rows[0]!.pid,()=>mutationFinished)).toBe(true);expect(mutationFinished).toBe(false);
        barrier.release();const old=await reading;privateResponse(old);expect(old.status).toBe(200);expect(old.value).toEqual({state:'REGISTERED',recordedAt:at});
        await mutating;const next=await read(s.subject.id,s.reader);privateResponse(next);expect(next.status).toBe(operation==='disable'?401:403);expect(next.value).not.toHaveProperty('state');
      }finally{barrier.cleanup();await reading?.catch(()=>undefined);await mutating?.catch(()=>undefined);mutator.release();}
    },30_000);
  }

  it('real early authority mutation wins and no current value survives',async()=>{
    const s=await scenario('revoke_first');const auth=await seed(s.reader,s.subject,s.owner);await enter(s.owner,s.subject);
    const mutator=await admin.connect();
    try{
      await mutator.query('BEGIN');await mutator.query('UPDATE staff_assignments SET revoked_at=clock_timestamp(),revoked_by_account_id=$2 WHERE id=$1',[auth.grantId,s.owner.accountId]);
      const concurrent=await read(s.subject.id,s.reader);privateResponse(concurrent);expect([403,503]).toContain(concurrent.status);expect(concurrent.value).not.toHaveProperty('recordedAt');
      await mutator.query('COMMIT');const after=await read(s.subject.id,s.reader);expect(after.status).toBe(403);expect(after.value).not.toHaveProperty('state');
    }finally{await mutator.query('ROLLBACK').catch(()=>undefined);mutator.release();}
  },30_000);

  it('same exact current session is not retained through real logout race',async()=>{
    const s=await scenario('logout_race');await seed(s.reader,s.subject,s.owner);await enter(s.owner,s.subject);
    const at=await exactRegistration(s.subject.id);const gate=pauseAfterRegistration(s.subject.id);let reading:ReturnType<typeof read>|undefined;let leaving:Promise<Response>|undefined;
    try{
      reading=read(s.subject.id,s.reader);void reading.catch(()=>undefined);await within(gate.reached);let left=false;
      leaving=fetch(origin+'/api/v1/auth/logout',{method:'POST',headers:{authorization:'Bearer '+s.reader.token}}).finally(()=>{left=true;});void leaving.catch(()=>undefined);
      let blocked=false;for(let i=0;i<200&&!left;i++){
        const r=await admin.query<{blocked:boolean}>("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND usename='xiaoshuyin_app' AND wait_event_type='Lock' AND query ILIKE '%session_epoch%' AND cardinality(pg_blocking_pids(pid))>0) AS blocked");
        if(r.rows[0]?.blocked){blocked=true;break;}await admin.query('SELECT pg_sleep(0.01)');
      }
      expect(blocked).toBe(true);expect(left).toBe(false);gate.release();
      expect((await reading).value).toEqual({state:'REGISTERED',recordedAt:at});expect((await leaving).status).toBe(204);
      expect((await read(s.subject.id,s.reader)).status).toBe(401);
    }finally{gate.cleanup();await reading?.catch(()=>undefined);await leaving?.catch(()=>undefined);}
  },30_000);

  it('crosses a real authority expiry after the actual registration read and withholds it',async()=>{
    const s=await scenario('wall_expiry');const auth=await seed(s.reader,s.subject,s.owner);await enter(s.owner,s.subject);
    const expiry=(await admin.query<{expiry:string}>("UPDATE staff_assignments SET valid_until=clock_timestamp()+interval '2200 milliseconds' WHERE id=$1 RETURNING valid_until::text AS expiry",[auth.assignmentId])).rows[0]!.expiry;
    const gate=pauseAfterRegistration(s.subject.id);let reading:ReturnType<typeof read>|undefined;
    try{
      reading=read(s.subject.id,s.reader);void reading.catch(()=>undefined);await within(gate.reached);
      const before=await admin.query<{valid:boolean}>('SELECT clock_timestamp()<$1::timestamptz AS valid',[expiry]);expect(before.rows[0]?.valid).toBe(true);
      const reached=await admin.query<{expired:boolean}>("SELECT clock_timestamp()>=$1::timestamptz AS expired FROM (SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM ($1::timestamptz-clock_timestamp())))+0.02)) AS barrier",[expiry]);
      expect(reached.rows[0]?.expired).toBe(true);gate.release();const result=await reading;privateResponse(result);
      expect([403,503]).toContain(result.status);expect(result.value).not.toHaveProperty('state');expect(result.value).not.toHaveProperty('recordedAt');
    }finally{gate.cleanup();await reading?.catch(()=>undefined);}
  },30_000);

  // Gate the actual checked-out read client before its physical COMMIT. It
  // has already run the exact release-clock SQL. No query/result is mocked.
  function pauseReadCommit(subjectId:string,fail:boolean){
    const original=pg.Client.prototype.query;const reached=signal<pg.Client>(),proceed=signal<void>();let client:pg.Client|undefined;
    pg.Client.prototype.query=function(this:pg.Client,...args:any[]):any{
      if(queryText(args[0]).startsWith('SELECT c.status, ARRAY(')&&queryValues(args[0],args[1])[0]===subjectId)client=this;
      if(this===client&&queryText(args[0]).trim().toLowerCase()==='commit'){
        return (async()=>{reached.finish(this);await proceed.promise;
          // A real isolated SQL error aborts the transaction before COMMIT;
          // the original wrapper performs physical rollback and redaction.
          if(fail)await Reflect.apply(original,this,['SELECT 1/0']);
          return Reflect.apply(original,this,args);
        })();
      }
      return Reflect.apply(original,this,args);
    } as typeof original;
    return {reached:reached.promise,release:()=>proceed.finish(undefined),cleanup:()=>{proceed.finish(undefined);pg.Client.prototype.query=original;}};
  }
  for(const fail of [false,true]){
    it('keeps response private until physical read '+(fail?'failed commit/rollback':'commit'),async()=>{
      const s=await scenario(fail?'commit_error':'physical_commit');await seed(s.reader,s.subject,s.owner);await enter(s.owner,s.subject);const at=await exactRegistration(s.subject.id);
      await noReadWrites(s.subject.id,async()=>{
        const gate=pauseReadCommit(s.subject.id,fail);let reading:ReturnType<typeof read>|undefined;
        try{
          let settled=false;reading=read(s.subject.id,s.reader).finally(()=>{settled=true;});void reading.catch(()=>undefined);
          const client=await within(gate.reached);const pid=client.processID;
          const actual=await admin.query<{state:string;xact:boolean}>('SELECT state,xact_start IS NOT NULL AS xact FROM pg_stat_activity WHERE pid=$1',[pid]);
          expect(actual.rows).toEqual([{state:'idle in transaction',xact:true}]);expect(settled).toBe(false);gate.release();
          const result=await reading;privateResponse(result);
          if(fail){expect(result.status).toBe(500);expect(result.value).not.toHaveProperty('state');expect(result.value).not.toHaveProperty('recordedAt');expect(JSON.stringify(result.value)).not.toMatch(/division by zero|22012|SELECT/);}
          else{expect(result.status).toBe(200);expect(result.value).toEqual({state:'REGISTERED',recordedAt:at});}
          const state=await admin.query<{xact:boolean}>('SELECT xact_start IS NOT NULL AS xact FROM pg_stat_activity WHERE pid=$1',[pid]);expect(state.rows[0]?.xact??false).toBe(false);
        }finally{gate.cleanup();await reading?.catch(()=>undefined);}
      });
      expect((await read(s.subject.id,s.reader)).value).toEqual({state:'REGISTERED',recordedAt:at});
    },30_000);
  }

  it('late acknowledgement after real COMMIT and real authority expiry cannot publish the already-read registration',async()=>{
    const s=await scenario('late_commit_ack');const auth=await seed(s.reader,s.subject,s.owner);await enter(s.owner,s.subject);
    const original=pg.Client.prototype.query;const reached=signal<pg.Client>(),proceed=signal<void>();let client:pg.Client|undefined;
    // The existing real pg COMMIT must succeed before the test pauses its
    // acknowledgement; the test does not alter Date.now, SQL clocks or data.
    pg.Client.prototype.query=function(this:pg.Client,...args:any[]):any{
      if(queryText(args[0]).startsWith('SELECT c.status, ARRAY(')&&queryValues(args[0],args[1])[0]===s.subject.id)client=this;
      if(this===client&&queryText(args[0]).trim().toLowerCase()==='commit')return Promise.resolve(Reflect.apply(original,this,args)).then(async result=>{reached.finish(this);await proceed.promise;return result;});
      return Reflect.apply(original,this,args);
    } as typeof original;
    let reading:ReturnType<typeof read>|undefined;
    try{
      const expiry=(await admin.query<{expiry:string}>("UPDATE staff_assignments SET valid_until=clock_timestamp()+interval '2200 milliseconds' WHERE id=$1 RETURNING valid_until::text AS expiry",[auth.assignmentId])).rows[0]!.expiry;
      let settled=false;reading=read(s.subject.id,s.reader).finally(()=>{settled=true;});void reading.catch(()=>undefined);const actual=await within(reached.promise);
      const snapshot=await admin.query<{valid:boolean;in_tx:boolean}>('SELECT clock_timestamp()<$1::timestamptz AS valid,xact_start IS NOT NULL AS in_tx FROM pg_stat_activity WHERE pid=$2',[expiry,actual.processID]);
      expect(snapshot.rows).toEqual([{valid:true,in_tx:false}]);expect(settled).toBe(false);
      const crossed=await admin.query<{expired:boolean}>("SELECT clock_timestamp()>=$1::timestamptz AS expired FROM (SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM ($1::timestamptz-clock_timestamp())))+0.02)) AS barrier",[expiry]);expect(crossed.rows[0]?.expired).toBe(true);
      proceed.finish(undefined);const result=await reading;privateResponse(result);expect(result.status).toBe(403);expect(result.value).not.toHaveProperty('state');expect(result.value).not.toHaveProperty('recordedAt');
    }finally{proceed.finish(undefined);pg.Client.prototype.query=original;await reading?.catch(()=>undefined);}
  },30_000);

  // Wrap the original Enter command's real Case update in an ordinary SAVEPOINT
  // and release it immediately before the original top-level COMMIT. The
  // test does not replace any command, write, row, policy or RLS predicate.
  function releasedSavepointGate(id:string,rollback:boolean){
    const original=pg.Client.prototype.query;const reached=signal<pg.Client>(),proceed=signal<void>();let writer:pg.Client|undefined;
    pg.Client.prototype.query=function(this:pg.Client,...args:any[]):any{
      const text=queryText(args[0]);
      if(!writer&&/^update\s+"cases"\s+set/i.test(text)&&queryValues(args[0],args[1]).includes(id)){
        writer=this;return (async()=>{await Reflect.apply(original,this,['SAVEPOINT sh01_test_enter']);return Reflect.apply(original,this,args);})();
      }
      if(this===writer&&text.trim().toLowerCase()==='commit'){
        return (async()=>{await Reflect.apply(original,this,['RELEASE SAVEPOINT sh01_test_enter']);reached.finish(this);await proceed.promise;
          if(rollback)await Reflect.apply(original,this,['SELECT 1/0']);return Reflect.apply(original,this,args);})();
      }return Reflect.apply(original,this,args);
    } as typeof original;
    return {reached:reached.promise,release:()=>proceed.finish(undefined),cleanup:()=>{proceed.finish(undefined);pg.Client.prototype.query=original;}};
  }
  for(const rollback of [false,true]){
    it('released ordinary original Enter SAVEPOINT is invisible until top-level '+(rollback?'rollback':'commit'),async()=>{
      const s=await scenario(rollback?'sp_rollback':'sp_commit');await seed(s.reader,s.subject,s.owner);
      const gate=releasedSavepointGate(s.subject.id,rollback);let writer:ReturnType<typeof enter>|undefined;
      try{
        writer=enter(s.owner,s.subject);void writer.catch(()=>undefined);const physical=await within(gate.reached);const pid=physical.processID;
        const x=await admin.query<{in_tx:boolean}>('SELECT xact_start IS NOT NULL AS in_tx FROM pg_stat_activity WHERE pid=$1',[pid]);expect(x.rows[0]?.in_tx).toBe(true);
        expect(await fixture.countRiskEvents(s.subject.id)).toBe(0);
        // The independent real ordinary HTTP transaction must not see the
        // subtransaction's now-released (but top-level uncommitted) risk row.
        const pre=await read(s.subject.id,s.reader);privateResponse(pre);expect([403,503]).toContain(pre.status);expect(pre.value).not.toHaveProperty('recordedAt');
        gate.release();if(rollback)await expect(writer).rejects.toBeDefined();else await writer;
        const final=await read(s.subject.id,s.reader);expect(final.status).toBe(200);expect(final.value).toEqual(rollback?{state:'NOT_REGISTERED'}:{state:'REGISTERED',recordedAt:await exactRegistration(s.subject.id)});
      }finally{gate.cleanup();await writer?.catch(()=>undefined);}
    },30_000);
  }
  for(const rollback of [false,true]){
    it('original Resolve uncommitted registration stays current until true '+(rollback?'rollback':'commit'),async()=>{
      const s=await scenario(rollback?'resolve_rollback':'resolve_commit');await seed(s.reader,s.subject,s.owner);const resolver=await fixture.login('resolve_writer');await seed(resolver,s.subject,s.owner);
      await enter(s.owner,s.subject);const old=await exactRegistration(s.subject.id);const b=await holdBarrier(s.subject.id,rollback,'RISK_RESOLVED');let writer:ReturnType<typeof resolve>|undefined;
      try{
        writer=resolve(resolver,s.owner,s.subject);void writer.catch(()=>undefined);await b.reached();expect(await exactRegistration(s.subject.id)).toBe(old);
        const unfinished=await read(s.subject.id,s.reader);privateResponse(unfinished);
        if(unfinished.status===200)expect(unfinished.value).toEqual({state:'REGISTERED',recordedAt:old});
        else {expect([403,503]).toContain(unfinished.status);expect(unfinished.value).not.toHaveProperty('state');}
        await b.release();if(rollback)await expect(writer).rejects.toBeDefined();else expect((await writer).status).toBe(200);
        const final=await read(s.subject.id,s.reader);expect(final.status).toBe(200);expect(final.value).toEqual(rollback?{state:'REGISTERED',recordedAt:old}:{state:'NOT_REGISTERED'});
      }finally{await b.release();await writer?.catch(()=>undefined);await b.cleanup();}
    },30_000);
  }
});
