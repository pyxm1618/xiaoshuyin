import { randomUUID } from 'node:crypto';
import { request as rawRequest } from 'node:http';
import { describe, expect, it } from 'vitest';
import { signToken } from '../../apps/server/api/src/auth/session-token.js';
import { CaregiverCurrentOwnPendingConfirmation } from '../../packages/contracts/src/caregiver-action-plan-schemas.js';
import { auth, createFamily, login, revokeConsent } from '../setup/api.js';
import { registerCaregiverReviewCompleteFixture, type ActiveFixture } from '../support/caregiver-review-complete-fixture.js';

describe('U09 current own pending confirmation recovery over TCP', () => {
  let reviewDeadlineMs: number | undefined;
  const fx=registerCaregiverReviewCompleteFixture(async command=>{
    if (reviewDeadlineMs !== undefined && command.url.endsWith('/plans/propose')) {
      const {rows:[r]}=await fx.admin.query(`SELECT clock_timestamp()+($1*interval '1 millisecond') AS at`,[reviewDeadlineMs]);
      (command.payload as {reviewAt:string}).reviewAt=r.at.toISOString();
    }
  });
  const path=(caseId:string)=>`/api/v1/cases/${caseId}/plans/current-pending-confirmation`;
  const oldPath=(caseId:string)=>`/api/v1/cases/${caseId}/plans/current-draft`;
  const exact=(id:string)=>`/api/v1/plans/${id}`;
  const strict=(id:string)=>`${exact(id)}?view=CURRENT_PENDING_CONFIRMATION`;
  const oldStrict=(id:string)=>`${exact(id)}?view=CURRENT_DRAFT`;
  const get=(url:string,token:string)=>fx.request({url,headers:auth(token)});
  const ref=(f:ActiveFixture)=>({state:'AVAILABLE',caseId:f.caseId,id:f.plan.id,version:f.plan.version,contentHash:f.plan.contentHash});
  async function state(f:ActiveFixture){
    return { ...await fx.effects(f), ...await fx.independentEffects(f),
      validations:(await fx.admin.query(`SELECT to_jsonb(v) AS row FROM app.caregiver_plan_version_validation v
          JOIN plan_versions p ON p.id=v.plan_version_id WHERE p.case_id=$1 ORDER BY p.id`,[f.caseId])).rows.map(r=>r.row) };
  }
  async function readOnly<T>(f:ActiveFixture, fn:()=>Promise<T>){const before=await state(f);const result=await fn();expect(await state(f)).toEqual(before);return result;}
  async function answer(f:ActiveFixture,a='CAN_EXECUTE',note?:string){
    const res=await fx.request({method:'POST',url:`${exact(f.plan.id)}/feasibility`,headers:fx.headers(f),payload:{
      version:f.plan.version,contentHash:f.plan.contentHash,answer:a,...(note?{constraintNote:note}:{})}});
    expect(res.statusCode,res.body).toBe(200);return res.json();
  }
  async function ready(consent=false){
    const f=await fx.draftFixture(consent),feedback=await answer(f,'CAN_EXECUTE','原本人已填写的合成说明');
    expect(feedback).toMatchObject({answer:'CAN_EXECUTE',outcome:'READY_TO_CONFIRM',version:f.plan.version,contentHash:f.plan.contentHash,reasonCodes:[]});
    return {f,feedback};
  }
  async function cold(f:ActiveFixture){
    const old=f.manager.token,identity={account:f.manager.accountId,person:f.manager.personId};
    expect((await fx.request({method:'POST',url:'/api/v1/auth/logout',headers:auth(old)})).statusCode).toBe(204);
    f.manager=await login(fx.api,f.signInCode);
    expect(f.manager.token).not.toBe(old);expect({account:f.manager.accountId,person:f.manager.personId}).toEqual(identity);return old;
  }
  async function pair(f:ActiveFixture,feedback:any,token=f.manager.token){
    const located=await get(path(f.caseId),token);
    expect(located.statusCode,located.body).toBe(200);expect(located.json()).toEqual(ref(f));
    expect(located.headers['cache-control']).toBe('no-store');
    // Recover only by fresh locator reference, not the known-ID control.
    const full=await get(strict(located.json().id),token);
    expect(full.statusCode,full.body).toBe(200);expect(full.headers.etag).toBeUndefined();
    expect(full.headers['cache-control']).toBe('no-store');
    expect(full.json()).toMatchObject({caseId:located.json().caseId,id:located.json().id,version:located.json().version,
      contentHash:located.json().contentHash,ownerPersonId:f.manager.personId,status:'PENDING_CONFIRMATION',reviewState:'CURRENT',
      confirmation:null,followup:null,feasibility:feedback});
    expect(full.json().feasibility).toEqual(feedback);
    expect(located.headers.etag).toBe(`"case-v${full.json().caseVersion}"`);
    return full.json();
  }
  async function denied(url:string,token:string,code:number){
    const res=await get(url,token);expect(res.statusCode,res.body).toBe(code);expect(res.headers.etag).toBeUndefined();
    expect(res.json()).not.toHaveProperty('contentHash');expect(res.json()).not.toHaveProperty('feasibility');expect(res.json()).not.toHaveProperty('id');
    return res;
  }
  async function unavailable(f:ActiveFixture,token=f.manager.token){
    const res=await get(path(f.caseId),token);
    expect(res.statusCode,res.body).toBe(200);expect(res.json()).toEqual({state:'UNAVAILABLE'});
    expect(res.headers['cache-control']).toBe('no-store');expect(res.headers.etag).toMatch(/^"case-v[1-9][0-9]*"$/);
    await denied(strict(f.plan.id),token,404);
    return res;
  }
  it('restores exactly the same ready original feedback after two real cold logins without writes or activation',async()=>{
    const {f,feedback}=await ready(true);
    const persisted=await state(f);
    expect(persisted.kase).toMatchObject({phase:'PLANNING',status:'OPEN',is_primary:true});
    expect(persisted.plans).toHaveLength(1);
    expect(persisted.plans[0]).toMatchObject({id:f.plan.id,owner_person_id:f.manager.personId,version:f.plan.version,
      content_hash:f.plan.contentHash,status:'PENDING_CONFIRMATION',review_state:'CURRENT'});
    expect(persisted.validations[0]).toMatchObject({validation_result:feedback,parent_confirmation:null});
    expect(persisted.tasks).toEqual([]);expect(persisted.schedules).toEqual([]);expect(persisted.jobs).toEqual([]);
    for(let n=0;n<2;n++){
      const old=await cold(f);
      await readOnly(f,async()=>{
        await denied(path(f.caseId),old,401);await denied(strict(f.plan.id),old,401);
        const full=await pair(f,feedback);
        expect((await get(oldPath(f.caseId),f.manager.token)).json()).toEqual({state:'UNAVAILABLE'});
        await denied(oldStrict(f.plan.id),f.manager.token,404);
        const prior=await get(exact(f.plan.id),f.manager.token);expect(prior.statusCode,prior.body).toBe(200);
        expect(prior.json()).toEqual(full);
      });
    }
  });
  it('keeps DRAFT, pending and separate explicit activation distinct',async()=>{
    const f=await fx.draftFixture(),t=f.manager.token;
    await readOnly(f,async()=>{
      await unavailable(f);
      expect((await get(oldPath(f.caseId),t)).json()).toEqual(ref(f));
    });
    await answer(f,'UNSURE');await unavailable(f);
    await answer(f,'NEEDS_ADJUSTMENT');await unavailable(f);
    const previous=await answer(f);
    const located=await get(path(f.caseId),t);expect(located.json()).toEqual(ref(f));
    const replaced=await answer(f,'UNSURE','本人改变可执行意见');
    expect(replaced.outcome).toBe('UNVERIFIED');
    await readOnly(f,async()=>{
      await unavailable(f);expect((await get(oldStrict(f.plan.id),t)).json().feasibility).toEqual(replaced);
      expect((await get(path(f.caseId),t)).headers.etag).toBe(located.headers.etag);
    });
    const latest=await answer(f);expect(latest.checkedAt).not.toBe(previous.checkedAt);
    await pair(f,latest);
    // Deliberate original user confirmation in a separate fixture. Recovery
    // above has issued no confirmation or activation command.
    const separate=(await ready()).f,token=separate.manager.token;
    const confirmed=await fx.request({method:'POST',url:`${exact(separate.plan.id)}/confirm`,headers:fx.headers(separate),
      payload:{decision:'CONFIRM',version:separate.plan.version,contentHash:separate.plan.contentHash}});
    expect(confirmed.statusCode,confirmed.body).toBe(200);expect(confirmed.json().status).toBe('ACTIVE');
    await readOnly(separate,async()=>{await unavailable(separate);await denied(oldStrict(separate.plan.id),token,404);
      expect((await get(exact(separate.plan.id),token)).json().status).toBe('ACTIVE');});
  });
  it('does not select a prior pending version after an actual newer proposal',async()=>{
    const {f}=await ready(),token=f.manager.token,old=f.plan.id;
    const next=await fx.request({method:'POST',url:`/api/v1/cases/${f.caseId}/plans/propose`,headers:fx.headers(f),payload:{
      interventionInstanceId:f.plan.intervention.interventionInstanceId,goal:f.plan.goal.goal,predecessorPlanVersionId:old,
      caregiverExecution:{triggerOrCadence:'合成下一轮',burden:'两分钟',barrierPlan:'记录'},reviewAt:new Date(Date.now()+8*86400000).toISOString()}});
    expect(next.statusCode,next.body).toBe(201);f.plan=next.json();expect(f.plan.version).toBe(2);
    await readOnly(f,async()=>{await unavailable(f);await denied(strict(old),token,404);
      expect((await get(oldPath(f.caseId),token)).json()).toEqual(ref(f));});
    const feedback=await answer(f);await readOnly(f,async()=>{await pair(f,feedback);await denied(strict(old),token,404);});
  });
  it('does not treat genuine PAUSED and SUPERSEDED versions as pending',async()=>{
    const paused=await fx.activeFixture(),opened=await fx.open(paused);
    const stop=await fx.mutate(paused,{operation:'PAUSE_PLAN',planVersionId:paused.plan.id,review:{id:opened.review.id,version:1}},
      fx.headers(paused,opened.review.caseVersion));
    expect(stop.statusCode,stop.body).toBe(200);expect(stop.json().planStatus).toBe('PAUSED');
    await readOnly(paused,async()=>{expect((await state(paused)).plans[0].status).toBe('PAUSED');await unavailable(paused);});
    const superseded=await fx.activeFixture(),original=await fx.open(superseded),old=superseded.plan.id;
    const adjusted=await fx.mutate(superseded,fx.completeBody(superseded,original.review,'ADJUST_PLAN'),fx.headers(superseded,original.review.caseVersion));
    expect(adjusted.statusCode,adjusted.body).toBe(200);
    const caseVersion=adjusted.json().caseVersion;
    const next=await fx.request({method:'POST',url:`/api/v1/cases/${superseded.caseId}/plans/propose`,headers:fx.headers(superseded,caseVersion),payload:{
      interventionInstanceId:superseded.plan.intervention.interventionInstanceId,goal:superseded.plan.goal.goal,predecessorPlanVersionId:old,
      caregiverExecution:{triggerOrCadence:'调整后的合成动作',burden:'一分钟',barrierPlan:'记录'},reviewAt:new Date(Date.now()+8*86400000).toISOString()}});
    expect(next.statusCode,next.body).toBe(201);superseded.plan=next.json();const feedback=await answer(superseded);
    await pair(superseded,feedback);await denied(strict(old),superseded.manager.token,404);
    const activated=await fx.request({method:'POST',url:`${exact(superseded.plan.id)}/confirm`,headers:fx.headers(superseded),
      payload:{decision:'CONFIRM',version:superseded.plan.version,contentHash:superseded.plan.contentHash}});
    expect(activated.statusCode,activated.body).toBe(200);expect(activated.json().status).toBe('ACTIVE');
    await readOnly(superseded,async()=>{
      expect((await state(superseded)).plans.find((p:any)=>p.id===old).status).toBe('SUPERSEDED');
      await unavailable(superseded);await denied(strict(old),superseded.manager.token,404);
    });
  });
  it('preserves the full source boundary when Consent is really withdrawn',async()=>{
    const {f,feedback}=await ready(true);await pair(f,feedback);
    const original=await state(f);
    const withdraw=await revokeConsent(fx.api,f.manager.token,randomUUID(),f.consentId!);expect(withdraw.statusCode,withdraw.body).toBe(200);
    expect((await state(f)).plans[0].content_hash).toBe(original.plans[0].content_hash);
    await readOnly(f,async()=>{
      await unavailable(f);
      const historical=await get(exact(f.plan.id),f.manager.token);expect(historical.statusCode,historical.body).toBe(200);
      expect(historical.json()).not.toHaveProperty('feasibility');
    });
  });
  it('does not disclose to another adult manager, same-family non-manager, or stale session',async()=>{
    const {f}=await ready(),old=await cold(f),t=f.manager.token;
    const outsider=await login(fx.api,'pending-outside-'+randomUUID());
    expect((await createFamily(fx.api,outsider.token,randomUUID())).statusCode).toBe(201);
    const member=await login(fx.api,'pending-member-'+randomUUID());
    await fx.admin.query('INSERT INTO family_members(family_id,person_id) VALUES($1,$2)',[f.familyId,member.personId]);
    await readOnly(f,async()=>{
      for(const token of [outsider.token,member.token]){await denied(path(f.caseId),token,404);await denied(strict(f.plan.id),token,404);}
      await denied(path(f.caseId),old,401);await denied(strict(f.plan.id),old,401);
      await denied(path(randomUUID()),t,404);await denied(strict(randomUUID()),t,404);
    });
    await fx.admin.query("UPDATE accounts SET status='DISABLED' WHERE id=$1",[f.manager.accountId]);
    await denied(path(f.caseId),t,401);await denied(strict(f.plan.id),t,401);
  });
  it('rejects future or untrusted adult facts, actual underage/unknown, and impossible minor-mode state',async()=>{
    const {f}=await ready(),t=f.manager.token,id=f.manager.personId;
    const deny=async()=>{await denied(path(f.caseId),t,404);await denied(strict(f.plan.id),t,404);};
    await fx.admin.query("UPDATE person_compliance_profiles SET effective_at=clock_timestamp()+interval '3 hours' WHERE person_id=$1",[id]);await deny();
    await fx.admin.query("UPDATE person_compliance_profiles SET effective_at=now(),verified_source='STAFF_RECORD' WHERE person_id=$1",[id]);await deny();
    await expect(fx.admin.query('UPDATE person_compliance_profiles SET minor_mode=true WHERE person_id=$1',[id])).rejects.toMatchObject({code:'23514'});
    await fx.admin.query("UPDATE person_compliance_profiles SET age_band='MINOR_14_17',minor_mode=true,verified_source='SELF_STATEMENT' WHERE person_id=$1",[id]);await deny();
    await fx.admin.query("UPDATE person_compliance_profiles SET age_band='UNKNOWN',minor_mode=false WHERE person_id=$1",[id]);await deny();
  });
  it('distinguishes malformed persisted feedback from neutral unavailable same-version mismatch or absent row',async()=>{
    const {f,feedback}=await ready(),t=f.manager.token;const original=(await state(f)).validations[0];
    const corrupted=await fx.admin.query(`UPDATE app.caregiver_plan_version_validation SET validation_result=validation_result-'reasonCodes'
      WHERE plan_version_id=$1 RETURNING validation_result`,[f.plan.id]);expect(corrupted.rowCount).toBe(1);
    await readOnly(f,async()=>{for(const url of [path(f.caseId),strict(f.plan.id)]){
      const res=await denied(url,t,500);expect(res.json()).toEqual({code:'INTERNAL_ERROR',message:'An internal error occurred'});
    }});
    await fx.admin.query('UPDATE app.caregiver_plan_version_validation SET validation_result=$2,validation_basis=$3 WHERE plan_version_id=$1',
      [f.plan.id,feedback,{...original.validation_basis,digest:'0'.repeat(64)}]);
    await readOnly(f,()=>unavailable(f));
    await fx.admin.query('UPDATE app.caregiver_plan_version_validation SET validation_result=$2,validation_basis=$3 WHERE plan_version_id=$1',
      [f.plan.id,{...feedback,answer:'UNSURE'},original.validation_basis]);
    await readOnly(f,()=>unavailable(f));
    // Isolated negative persisted-state seeding; all real constraints remain in force.
    await fx.admin.query('DELETE FROM app.caregiver_plan_version_validation WHERE plan_version_id=$1',[f.plan.id]);
    expect((await state(f)).validations).toEqual([]);expect((await state(f)).plans[0].status).toBe('PENDING_CONFIRMATION');
    await readOnly(f,()=>unavailable(f));
  });
  it('preserves strict route grammar, no view behavior and minimal response union',async()=>{
    const {f,feedback}=await ready(),t=f.manager.token,p=exact(f.plan.id),l=path(f.caseId);
    await readOnly(f,async()=>{
      for(const q of ['?view=','?view=WRONG','?view=CURRENT_PENDING_CONFIRMATION&view=CURRENT_PENDING_CONFIRMATION',
        '?view=CURRENT_PENDING_CONFIRMATION&view=CURRENT_DRAFT','?view=CURRENT_PENDING_CONFIRMATION&extra=1']) await denied(p+q,t,422);
      for(const q of ['?extra=1','?view=CURRENT_PENDING_CONFIRMATION']) await denied(l+q,t,422);
      await denied(oldPath(f.caseId)+'?view=CURRENT_PENDING_CONFIRMATION',t,422);
      await denied(path('not-a-uuid'),t,422);await denied(strict('not-a-uuid'),t,422);
      expect((await get(p+'?oldIgnoredQuery=1',t)).json().feasibility).toEqual(feedback);
      for(const url of [l,strict(f.plan.id)]){
        const status=await new Promise<number>((resolve,reject)=>{
          const req=rawRequest(fx.base+url,{method:'GET',headers:{...auth(t),'content-type':'application/json','content-length':'2'}},
            res=>{res.resume();resolve(res.statusCode!);});req.on('error',reject);req.end('{}');
        });expect(status).toBe(422);
        expect((await fx.request({method:'HEAD',url,headers:auth(t)})).statusCode).toBe(404);
      }
      expect(CaregiverCurrentOwnPendingConfirmation.safeParse({...ref(f),mayCreate:true}).success).toBe(false);
      expect(CaregiverCurrentOwnPendingConfirmation.safeParse({state:'UNAVAILABLE',id:f.plan.id}).success).toBe(false);
      await pair(f,feedback);
    });
  });
  it('pins the actual read before a competing write; subsequent detail cannot reuse stale pending eligibility',async()=>{
    const {f,feedback}=await ready(),t=f.manager.token;
    const reached=Promise.withResolvers<number>(),release=Promise.withResolvers<void>();
    f.authority.beforeProtection=async tx=>{const {rows:[r]}=await tx.query('SELECT pg_backend_pid() AS pid');reached.resolve(r.pid);await release.promise;};
    const reader=get(path(f.caseId),t),pid=await reached.promise;
    const writer=answer(f,'UNSURE','改变执行意见');
    try{
      const deadline=Date.now()+4500;let blocked=false;
      while(Date.now()<deadline){const {rows:[r]}=await fx.admin.query(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))) AS b`,[pid]);
        if(r.b){blocked=true;break;}await new Promise(resolve=>setTimeout(resolve,15));}
      expect(blocked,'real PostgreSQL write waits at read transaction lock').toBe(true);
    }finally{release.resolve();}
    const original=await reader;expect(original.json()).toEqual(ref(f));
    const revised=await writer;expect(revised.answer).not.toBe(feedback.answer);
    delete f.authority.beforeProtection;
    await readOnly(f,async()=>{await unavailable(f);expect((await get(oldStrict(f.plan.id),t)).json().feasibility).toEqual(revised);});
  });
  it('waits for a writer-first same-version feasibility transition instead of returning a stale pending reference',async()=>{
    const {f}=await ready(),t=f.manager.token;
    const reached=Promise.withResolvers<number>(),release=Promise.withResolvers<void>();
    f.authority.beforeProtection=async tx=>{const {rows:[r]}=await tx.query('SELECT pg_backend_pid() AS pid');reached.resolve(r.pid);await release.promise;};
    const writer=answer(f,'NEEDS_ADJUSTMENT','本人已改原意见'),pid=await reached.promise;
    const reader=get(path(f.caseId),t);
    try{
      const deadline=Date.now()+4500;let blocked=false;
      while(Date.now()<deadline){const {rows:[r]}=await fx.admin.query(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))) AS b`,[pid]);
        if(r.b){blocked=true;break;}await new Promise(resolve=>setTimeout(resolve,15));}
      expect(blocked,'real PostgreSQL reader waits on the write transaction lock').toBe(true);
    }finally{release.resolve();}
    const revised=await writer;expect(revised.outcome).toBe('NEEDS_ADJUSTMENT');
    const response=await reader;expect(response.statusCode,response.body).toBe(200);expect(response.json()).toEqual({state:'UNAVAILABLE'});
    delete f.authority.beforeProtection;
    await readOnly(f,async()=>{await unavailable(f);expect((await get(oldStrict(f.plan.id),t)).json().feasibility).toEqual(revised);});
  });
  it('rejects expiration of the original physical review_at while protected read is in flight',async()=>{
    reviewDeadlineMs=4500;
    let f:ActiveFixture;
    try{f=await fx.activeFixture(false,true,undefined,false,true,undefined,true);}
    finally{reviewDeadlineMs=undefined;}
    const feedback=await answer(f!);expect(feedback.outcome).toBe('READY_TO_CONFIRM');
    await pair(f!,feedback);
    const current=(await state(f!)).plans[0],now=(await fx.admin.query('SELECT clock_timestamp() AS at')).rows[0].at;
    const wait=Math.max(0,Date.parse(current.review_at)-now.getTime()+100);
    f!.authority.beforeProtection=async()=>{await new Promise(r=>setTimeout(r,wait));};
    await readOnly(f!,async()=>{await denied(strict(f!.plan.id),f!.manager.token,404);});
    delete f!.authority.beforeProtection;await readOnly(f!,()=>unavailable(f!));
  });
  it('denies revoked/changed protected proof and late session expiry, does not mask unexpected failure',async()=>{
    const {f,feedback}=await ready(),t=f.manager.token;await pair(f,feedback);
    f.authority.protectiveAvailable=false;await readOnly(f,()=>unavailable(f));
    f.authority.protectiveAvailable=true;f.authority.protectiveState='BLOCK';await readOnly(f,()=>unavailable(f));
    f.authority.protectiveState='PASS';f.authority.protectiveExpiry=new Date(Date.now()+200).toISOString();
    f.authority.beforeProtection=async()=>{await new Promise(r=>setTimeout(r,350));};
    await readOnly(f,()=>unavailable(f));
    f.authority.protectiveExpiry=null;
    const {rows:[account]}=await fx.admin.query('SELECT session_epoch FROM accounts WHERE id=$1',[f.manager.accountId]);
    const short=signToken({accountId:f.manager.accountId,epoch:account.session_epoch,exp:Math.floor(Date.now()/1000)+2},process.env.SESSION_SECRET!);
    f.authority.beforeProtection=async()=>{await new Promise(r=>setTimeout(r,2150));};
    await denied(strict(f.plan.id),short,401);
    f.authority.beforeProtection=async()=>{throw new Error('isolated provider failure');};
    for(const url of [path(f.caseId),strict(f.plan.id)]) await denied(url,t,500);
  });
  it('does not disclose a pending version on non-primary or safety hold case, or ambiguous family',async()=>{
    const {f}=await ready(),t=f.manager.token;
    for(const update of ["is_primary=false","is_primary=true,status='SAFETY_HOLD'"]){
      await fx.admin.query('UPDATE cases SET '+update+' WHERE id=$1',[f.caseId]);await readOnly(f,()=>unavailable(f));
    }
    const another=await login(fx.api,'pending-family-'+randomUUID());
    const family=await createFamily(fx.api,another.token,randomUUID());expect(family.statusCode).toBe(201);
    const ambiguous=await login(fx.api,'pending-ambiguous-'+randomUUID());
    await fx.admin.query('INSERT INTO family_members(family_id,person_id) VALUES($1,$3),($2,$3)',[family.json().id,f.familyId,ambiguous.personId]);
    await denied(path(f.caseId),ambiguous.token,409);await denied(strict(f.plan.id),ambiguous.token,409);
  });
  it('will not pick an earlier pending plan when the real all-format head is not a narrow action plan',async()=>{
    const {f}=await ready(),t=f.manager.token,tx=fx.migrator;
    await tx.query('BEGIN');
    try{
      await tx.query("SELECT app.set_identity_context($1,'FAMILY_MANAGEMENT')",[f.manager.accountId]);
      await tx.query("SELECT app.set_family_context($1,$2,'FAMILY_MANAGEMENT')",[f.familyId,f.manager.personId]);
      const id=randomUUID();
      await tx.query(`INSERT INTO plan_version_interventions
        (plan_version_id,position,intervention_instance_id,case_id,family_id,plan_owner_person_id,goal_id,goal_version,problem_formulation_id,problem_formulation_version)
        SELECT $2,1,intervention_instance_id,case_id,family_id,owner_person_id,goal_id,goal_version,problem_formulation_id,problem_formulation_version
        FROM plan_versions WHERE id=$1`,[f.plan.id,id]);
      await tx.query(`INSERT INTO plan_versions
        (id,case_id,family_id,owner_person_id,goal_id,goal_version,problem_formulation_id,problem_formulation_version,version,
          predecessor_plan_version_id,plan_format,rationale,tasks,review_at,review_conditions,adjust_conditions,pause_conditions,safety_conditions,dependency_refs)
         SELECT $2,case_id,family_id,owner_person_id,goal_id,goal_version,problem_formulation_id,problem_formulation_version,version+1,id,
          'FAMILY_AGREEMENT',rationale,tasks,review_at,review_conditions,adjust_conditions,pause_conditions,safety_conditions,dependency_refs FROM plan_versions WHERE id=$1`,
         [f.plan.id,id]);
      await tx.query('COMMIT');
      await readOnly(f,async()=>{await unavailable(f);await denied(strict(id),t,404);});
    }catch(e){await tx.query('ROLLBACK');throw e;}
  });
});
