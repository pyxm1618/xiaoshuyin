import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { auth, commandHeaders, createFamily, login, revokeConsent } from '../setup/api.js';
import { registerCaregiverReviewCompleteFixture, type ActiveFixture } from '../support/caregiver-review-complete-fixture.js';

const view = 'OWN_CLOSED_EXECUTION_REFERENCE';
const locator = (id: string) => `/api/v1/cases/${id}/tasks?view=${view}`;
const exact = (f: ActiveFixture) => `/api/v1/cases/${f.caseId}/tasks?planVersionId=${f.plan.id}`;
const unavailable = { view, state: 'UNAVAILABLE' };

describe('same-owner withdrawn execution reference and independent closed history disclosure', () => {
  const fixture = registerCaregiverReviewCompleteFixture();
  const get = (url: string, token: string) => fixture.request({ url, headers: auth(token) });
  async function snapshot(f: ActiveFixture) {
    return [await fixture.effects(f), await fixture.independentEffects(f),
      (await fixture.admin.query('SELECT to_jsonb(v) AS row FROM app.caregiver_plan_version_validation v JOIN plan_versions p ON p.id=v.plan_version_id WHERE p.case_id=$1 ORDER BY p.id',[f.caseId])).rows];
  }
  async function readOnly<T>(f: ActiveFixture, read: () => Promise<T>) {
    const before = await snapshot(f);
    const answer = await read();
    expect(await snapshot(f)).toEqual(before);
    return answer;
  }
  async function close(f: ActiveFixture, reason = 'USER_WITHDREW', caseVersion = f.plan.caseVersion) {
    const res = await fixture.request({ method:'POST', url:`/api/v1/cases/${f.caseId}/close`,
      headers:fixture.headers(f,caseVersion), payload:{ reason } });
    expect(res.statusCode,res.body).toBe(200);
  }
  async function finish(f: ActiveFixture) {
    const res = await fixture.request({ method:'POST', url:`/api/v1/cases/${f.caseId}/checkins`,
      headers:fixture.headers(f), payload:{ clientSubmissionId:randomUUID(), planVersionId:f.plan.id, executionState:'PARTIAL',
        barriers:['真实合成当时障碍'], observedChanges:['合成原始反馈'], newConcerns:[], sourceRefs:[] } });
    expect(res.statusCode,res.body).toBe(201);
    await close(f);
    return res.json();
  }
  async function cold(f: ActiveFixture) {
    const previous = f.manager;
    expect((await fixture.request({method:'POST',url:'/api/v1/auth/logout',headers:auth(previous.token)})).statusCode).toBe(204);
    expect((await get(locator(f.caseId),previous.token)).statusCode).toBe(401);
    f.manager = await login(fixture.api,f.signInCode);
    expect(f.manager.accountId).toBe(previous.accountId);
    expect(f.manager.token).not.toBe(previous.token);
  }
  async function coldChild(f: ActiveFixture) {
    // A truly independent process receives only the real synthetic sign-in code
    // and loopback origin: no Case/Plan id, token, key, receipt or expected data.
    return await new Promise<any>((resolve,reject)=>{
      const program = String.raw`
        let source=''; for await (const chunk of process.stdin) source+=chunk;
        const {baseUrl,loginCode}=JSON.parse(source);
        const call = async(path,token,method='GET',data)=>{
          const r=await fetch(baseUrl+path,{method,headers:{...(token?{authorization:'Bearer '+token}:{}),
          ...(data!==undefined?{'content-type':'application/json'}:{})},...(data!==undefined?{body:JSON.stringify(data)}:{})});
          const text=await r.text(); return {status:r.status,etag:r.headers.get('etag'),cache:r.headers.get('cache-control'),body:text?JSON.parse(text):null};
        };
        const l=await call('/api/v1/auth/wechat',null,'POST',{code:loginCode});if(l.status!==200)throw Error('Synthetic sign-in failed');
        const t=l.body.sessionToken;
        const list=await call('/api/v1/cases',t);if(list.status!==200)throw Error('Case list failed');
        const rows=list.body.items.filter(x=>x.status==='CLOSED');if(rows.length!==1)throw Error('Fixture must have one closed Case');
        const base='/api/v1/cases/'+rows[0].id;
        const ref=await call(base+'/tasks?view=OWN_CLOSED_EXECUTION_REFERENCE',t);
        const result=ref.body?.state==='AVAILABLE'?await call(base+'/tasks?planVersionId='+encodeURIComponent(ref.body.planVersionId),t):null;
        console.log(JSON.stringify({caseId:rows[0].id,ref,result}));
        const out=await call('/api/v1/auth/logout',t,'POST');if(out.status!==204)throw Error('Logout failed');`;
      const child=spawn(process.execPath,['--input-type=module','-e',program],{stdio:['pipe','pipe','pipe'],env:{PATH:process.env.PATH}});
      let out='',err='';child.stdout.setEncoding('utf8').on('data',c=>out+=c);
      child.stderr.setEncoding('utf8').on('data',c=>err+=c);
      child.on('error',reject);
      child.on('close',code=>{if(code!==0){return reject(new Error('Cold child failed: '+err));}
        try{resolve(JSON.parse(out));}catch(e){reject(e);}
      });
      child.stdin.end(JSON.stringify({baseUrl:fixture.base,loginCode:f.signInCode}));
    });
  }
  it('really cold-discovers one objectively confirmed original withdrawal and its exact original own feedback',async()=>{
    const f=await fixture.activeFixture(false,false,undefined,true);
    const feedback = await finish(f);
    const old=await get(exact(f),f.manager.token);
    expect(old.statusCode,old.body).toBe(200);
    await cold(f);
    // Auth logout changes session and not the business facts being compared.
    const result = await readOnly(f,()=>coldChild(f));
    expect(result.caseId).toBe(f.caseId);
    expect(result.ref).toMatchObject({status:200,cache:'no-store',etag:null,
      body:{view,state:'AVAILABLE',planVersionId:f.plan.id}});
    expect(result.result).toMatchObject({status:200,body:old.json()});
    expect(result.result.body.checkins).toHaveLength(1);
    expect(result.result.body.checkins[0]).toMatchObject({id:feedback.id,executionState:'PARTIAL',barriers:['真实合成当时障碍']});
    expect(result.result.body.items.every((item:any)=>item.reviewState==='NEEDS_REVIEW')).toBe(true);
  });
  it('after actual independent Goal consent revocation conceals the same exact known original even without consulting a locator',async()=>{
    const f=await fixture.activeFixture(false,false,undefined,true);
    await finish(f); await cold(f);
    const before=await get(exact(f),f.manager.token);
    expect(before.statusCode,before.body).toBe(200);
    expect(before.json().checkins[0].sourceRefs).toEqual([]);
    const rv=await revokeConsent(fixture.api,f.manager.token,randomUUID(),f.consentId!);
    expect(rv.statusCode,rv.body).toBe(200);
    expect(rv.json()).toMatchObject({decision:'REVOKED',supersedesId:f.consentId});
    await cold(f);
    const reply=await readOnly(f,async()=>get(exact(f),f.manager.token));
    expect(reply.statusCode,reply.body).toBe(404);
    expect(reply.headers.etag).toBeUndefined();
    expect(Object.keys(reply.json()).sort()).toEqual(['code','message']);
    const r=await readOnly(f,()=>coldChild(f));
    expect(r.ref).toMatchObject({status:200,cache:'no-store',etag:null,body:unavailable});
    expect(r.result).toBeNull();
  });

  async function neutral(f: ActiveFixture) {
    const out = await get(locator(f.caseId),f.manager.token);
    expect(out.statusCode,out.body).toBe(200);
    expect(out.json()).toEqual(unavailable);
    expect(out.headers.etag).toBeUndefined();
    expect(out.headers['cache-control']).toBe('no-store');
  }

  it('does not reinterpret a real OPEN plan or a closed unconfirmed draft as archived execution', async () => {
    const current = await fixture.activeFixture();
    await readOnly(current,async()=>{
      await neutral(current);
      const oldView = await get(`/api/v1/cases/${current.caseId}/tasks?view=CURRENT_CAREGIVER_PLAN`,current.manager.token);
      expect(oldView.statusCode,oldView.body).toBe(200);
      expect(oldView.json()).toMatchObject({view:'CURRENT_CAREGIVER_PLAN',state:'AVAILABLE',planVersionId:current.plan.id});
      expect(oldView.headers.etag).toBeDefined();
    });
    const f = await fixture.draftFixture();
    await close(f); await cold(f);
    await readOnly(f,async()=>{
      await neutral(f);
      // The old exact DRAFT contract can still read its genuine empty collection.
      const old=await get(exact(f),f.manager.token);
      expect(old.statusCode,old.body).toBe(200);
      expect(old.json()).toEqual({planVersionId:f.plan.id,items:[],checkins:[]});
    });
  });

  it('does not claim absence or a version from an actual owner withdrawal with no saved plan', async () => {
    const code='archive-no-plan-'+randomUUID(), user=await login(fixture.api,code);
    expect((await createFamily(fixture.api,user.token,code)).statusCode).toBe(201);
    const created=await fixture.request({method:'POST',url:'/api/v1/cases',headers:commandHeaders(user.token),payload:{}});
    expect(created.statusCode,created.body).toBe(201);
    const {id,version}=created.json();
    const closed=await fixture.request({method:'POST',url:`/api/v1/cases/${id}/close`,headers:{...commandHeaders(user.token),'if-match':`"case-v${version}"`},payload:{reason:'USER_WITHDREW'}});
    expect(closed.statusCode,closed.body).toBe(200);
    expect((await fixture.admin.query('SELECT count(*)::integer AS n FROM plan_versions WHERE case_id=$1',[id])).rows).toEqual([{n:0}]);
    const r=await get(locator(id),user.token);expect(r.statusCode,r.body).toBe(200);expect(r.json()).toEqual(unavailable);
    expect(r.headers.etag).toBeUndefined();
  });

  it('does not choose the first or newest own version; a real unconfirmed successor also blocks discovery', async () => {
    const f=await fixture.activeFixture(false,false,undefined,true);
    const opened = await fixture.open(f);
    const adjusted = await fixture.mutate(f,fixture.completeBody(f,opened.review,'ADJUST_PLAN'),fixture.headers(f,opened.review.caseVersion));
    expect(adjusted.statusCode,adjusted.body).toBe(200);
    const version = adjusted.json().caseVersion;
    const proposal = await fixture.request({method:'POST',url:`/api/v1/cases/${f.caseId}/plans/propose`,headers:fixture.headers(f,version),payload:{
      interventionInstanceId:f.plan.intervention.interventionInstanceId,goal:f.plan.goal.goal,predecessorPlanVersionId:f.plan.id,
      caregiverExecution:{triggerOrCadence:'每晚开始前先简短准备',burden:'三十秒',barrierPlan:'有阻力就先记下来再复盘'},
      reviewAt:new Date(Date.now()+8*86400000).toISOString(),
    }});
    expect(proposal.statusCode,proposal.body).toBe(201);
    const second = proposal.json().id;
    expect(proposal.json()).toMatchObject({status:'DRAFT',version:2,predecessorPlanVersionId:f.plan.id});
    await close(f,'USER_WITHDREW',proposal.json().caseVersion); await cold(f);
    expect((await fixture.admin.query('SELECT id,version FROM plan_versions WHERE case_id=$1 AND owner_person_id=$2 ORDER BY version',[f.caseId,f.manager.personId])).rows)
      .toEqual([{id:f.plan.id,version:1},{id:second,version:2}]);
    await readOnly(f,async()=>{
      await neutral(f);
      // Locator uniqueness must not restrict the existing authorized exact-id reader.
      expect((await get(exact(f),f.manager.token)).statusCode).toBe(200);
    });
  });

  it('requires the original actor, version and current lawful adult authority; no hidden reference, no extra query or HEAD', async () => {
    const f=await fixture.activeFixture();
    await finish(f); await cold(f);
    const another=await login(fixture.api,'archive-other-family-'+randomUUID());
    expect((await createFamily(fixture.api,another.token,randomUUID())).statusCode).toBe(201);
    const coMember=await login(fixture.api,'archive-other-adult-'+randomUUID());
    await fixture.admin.query('INSERT INTO family_members(family_id,person_id) VALUES($1,$2)',[f.familyId,coMember.personId]);
    await fixture.admin.query(`INSERT INTO person_compliance_profiles(person_id,age_band,minor_mode,verified_source,effective_at)
      VALUES($1,'ADULT',false,'SELF_STATEMENT',now()) ON CONFLICT(person_id) DO UPDATE SET age_band='ADULT',minor_mode=false,verified_source='SELF_STATEMENT'`,[coMember.personId]);
    await readOnly(f,async()=>{
      expect((await get(locator(f.caseId),another.token)).statusCode).toBe(404);
      const denied=await get(locator(f.caseId),coMember.token);
      expect([200,404]).toContain(denied.statusCode);
      if(denied.statusCode===200)expect(denied.json()).toEqual(unavailable);
      expect(denied.headers.etag).toBeUndefined();
      expect(denied.body).not.toContain(f.plan.id);
      expect((await get(exact(f),coMember.token)).statusCode).toBe(404);
      for(const url of [locator(f.caseId)+'&planVersionId='+f.plan.id,locator(f.caseId)+'&view='+view,locator(f.caseId)+'&extra=1']){
        expect((await get(url,f.manager.token)).statusCode).toBe(422);
      }
      const head=await fixture.request({method:'HEAD',url:locator(f.caseId),headers:auth(f.manager.token)});
      expect(head.statusCode).toBe(404);
    });
    await fixture.admin.query("UPDATE person_compliance_profiles SET effective_at=clock_timestamp()+interval '1 hour' WHERE person_id=$1",[f.manager.personId]);
    const unavailableAdult=await get(locator(f.caseId),f.manager.token);
    expect([200,404]).toContain(unavailableAdult.statusCode);
    if(unavailableAdult.statusCode===200)expect(unavailableAdult.json()).toEqual(unavailable);
    expect(unavailableAdult.headers.etag).toBeUndefined();
    expect(unavailableAdult.body).not.toContain(f.plan.id);
  });

  it('rejects contradictory immutable-source evidence without adding locator restrictions to the exact historical reader',async()=>{
    const f=await fixture.activeFixture();
    await finish(f); await cold(f);
    // Fixture-only contradiction runs on the real synthetic database; do not
    // weaken app privileges or constraints to manufacture an accepted record.
    const changed=await fixture.admin.query(`UPDATE case_events SET metadata=jsonb_set(metadata,'{contentHash}',to_jsonb($2::text))
      WHERE case_id=$1 AND event_type='CAREGIVER_PLAN_ACTIVATED' RETURNING id`,[f.caseId,'0'.repeat(64)]);
    expect(changed.rowCount).toBe(1);
    await readOnly(f,async()=>{
      await neutral(f);
      expect((await get(exact(f),f.manager.token)).statusCode).toBe(200);
    });
  });

  it('history remains read-only when original execution/professional authority is no longer current but disclosure is intact',async()=>{
    // Revoking this deliberately isolated publication must not pollute later fixtures.
    const f=await fixture.activeFixture(false,true,undefined,true);
    await finish(f); await cold(f);
    f.authority.protectiveAvailable=false;
    f.authority.protectiveExpiry='2001-01-01T00:00:00.000Z';
    await f.authority.publication.revokeApproval();
    await readOnly(f,async()=>{
      const ref=await get(locator(f.caseId),f.manager.token);
      expect(ref.statusCode,ref.body).toBe(200);
      expect(ref.json()).toEqual({view,state:'AVAILABLE',planVersionId:f.plan.id});
      const old=await get(exact(f),f.manager.token);
      expect(old.statusCode,old.body).toBe(200);
      expect(old.json().items.every((item:any)=>item.reviewState==='NEEDS_REVIEW')).toBe(true);
    });
  });

  it('does not release a stale consent decision when an actual revocation wins the queued database lock', async () => {
    const f=await fixture.activeFixture(false,false,undefined,true);
    await finish(f); await cold(f);
    const initial=await get(locator(f.caseId),f.manager.token);
    expect(initial.json()).toEqual({view,state:'AVAILABLE',planVersionId:f.plan.id});
    const lock=await fixture.admin.connect();
    let released=false;
    let revoke: ReturnType<typeof revokeConsent> | undefined;
    let reading: ReturnType<typeof get> | undefined;
    try {
      await lock.query('BEGIN');
      const {rows:[physical]}=await lock.query<{pid:number}>('SELECT pg_backend_pid() AS pid');
      await lock.query('SELECT id FROM consent_records WHERE id=$1 FOR UPDATE',[f.consentId]);
      revoke=revokeConsent(fixture.api,f.manager.token,randomUUID(),f.consentId!);
      const until=Date.now()+4500;
      let blocked=false;
      while(Date.now()<until){
        const {rows:[row]}=await fixture.admin.query('SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))) AS blocked',[physical!.pid]);
        if(row.blocked){blocked=true;break;}
        await new Promise(r=>setTimeout(r,15));
      }
      expect(blocked).toBe(true);
      reading=get(exact(f),f.manager.token);
      await lock.query('COMMIT');released=true;
      const revoked=await revoke;
      expect(revoked.statusCode,revoked.body).toBe(200);
      const exactDenied=await reading;
      expect(exactDenied.statusCode,exactDenied.body).toBe(404);
      expect(exactDenied.headers.etag).toBeUndefined();
      await readOnly(f,()=>neutral(f));
    } finally {
      if(!released)await lock.query('ROLLBACK');
      await Promise.allSettled([revoke,reading]);
      lock.release();
    }
  });
});
