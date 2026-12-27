import { randomUUID } from 'node:crypto';
import { signToken } from '../../apps/server/api/src/auth/session-token.js';
import { request as rawRequest } from 'node:http';
import { describe, expect, it } from 'vitest';
import { CaregiverCurrentOwnDraft } from '../../packages/contracts/src/caregiver-action-plan-schemas.js';
import { auth, createFamily, createMember, login, revokeConsent } from '../setup/api.js';
import { registerCaregiverReviewCompleteFixture, type ActiveFixture } from '../support/caregiver-review-complete-fixture.js';

describe('U09 current own DRAFT recovery over TCP', () => {
  const path = (caseId: string) => `/api/v1/cases/${caseId}/plans/current-draft`;
  const detailPath = (id: string) => `/api/v1/plans/${id}?view=CURRENT_DRAFT`;
  let beforeProposal: Parameters<typeof registerCaregiverReviewCompleteFixture>[0];
  const fixture = registerCaregiverReviewCompleteFixture(async (command,f,publication) => {
    if (command.url.endsWith('/plans/propose')) await beforeProposal?.(command,f,publication);
    if (!command.url.endsWith('/select')) return;
    // A cold read before the first explicit selection neither reports ABSENT nor grants creation.
    const before = await fixture.effects(f);
    const empty = await get(path(f.caseId),f.manager.token);
    expect(empty.statusCode,empty.body).toBe(200);
    expect(empty.json()).toEqual({state:'UNAVAILABLE'});
    expect(empty.headers.etag).toBe(`"case-v${before.kase.version}"`);
    expect(empty.headers['cache-control']).toBe('no-store');
    expect(await fixture.effects(f)).toEqual(before);
  });
  const draft = fixture.draftFixture;
  const get = (url: string,token: string) => fixture.request({url,headers:auth(token)});
  const ref = (f: ActiveFixture) => ({state:'AVAILABLE',caseId:f.caseId,id:f.plan.id,version:f.plan.version,contentHash:f.plan.contentHash});
  async function snapshot(f: ActiveFixture) {
    return [await fixture.effects(f),await fixture.independentEffects(f),
      (await fixture.admin.query('SELECT to_jsonb(v) AS row FROM app.caregiver_plan_version_validation v JOIN plan_versions p ON p.id=v.plan_version_id WHERE p.case_id=$1 ORDER BY p.id',[f.caseId])).rows];
  }
  async function readOnly<T>(f: ActiveFixture,read: () => Promise<T>) {
    const before=await snapshot(f); const result=await read(); expect(await snapshot(f)).toEqual(before); return result;
  }
  async function cold(f: ActiveFixture) {
    const old=f.manager.token;
    expect((await fixture.request({method:'POST',url:'/api/v1/auth/logout',headers:auth(old)})).statusCode).toBe(204);
    f.manager=await login(fixture.api,f.signInCode); expect(f.manager.token).not.toBe(old); return old;
  }
  async function answer(f: ActiveFixture, a: string, note?: string) {
    const receipt=await fixture.request({method:'POST',url:`/api/v1/plans/${f.plan.id}/feasibility`,headers:fixture.headers(f),payload:{
      version:f.plan.version,contentHash:f.plan.contentHash,answer:a,...(note ? {constraintNote:note} : {}),
    }});
    expect(receipt.statusCode,receipt.body).toBe(200); return receipt.json();
  }
  async function pair(f: ActiveFixture,token: string) {
    const locator=await get(path(f.caseId),token);
    expect(locator.statusCode,locator.body).toBe(200); expect(locator.json()).toEqual(ref(f));
    expect(locator.headers['cache-control']).toBe('no-store');
    const exact=await get(detailPath(locator.json().id),token);
    expect(exact.statusCode,exact.body).toBe(200);
    expect(exact.headers.etag).toBeUndefined(); expect(exact.headers['cache-control']).toBe('no-store');
    expect(exact.json()).toMatchObject({id:locator.json().id,caseId:f.caseId,version:locator.json().version,
      contentHash:locator.json().contentHash,ownerPersonId:f.manager.personId,status:'DRAFT',confirmation:null});
    expect(locator.headers.etag).toBe(`"case-v${exact.json().caseVersion}"`);return exact.json();
  }
  async function rejected(url:string,token:string,code:number) {
    const res=await get(url,token);expect(res.statusCode,res.body).toBe(code);
    expect(res.headers.etag).toBeUndefined();
    expect(res.json()).not.toHaveProperty('feasibility');expect(res.json()).not.toHaveProperty('contentHash');
    return res;
  }
  it.each(['UNANSWERED','UNSURE','NEEDS_ADJUSTMENT'] as const)('restores the same draft and the exact original %s result after two logins',async kind=>{
    const f=await draft();const original = kind==='UNANSWERED' ? null : await answer(f,kind,kind==='NEEDS_ADJUSTMENT' ? '本人填写的合成时间限制。' : undefined);
    for(let i=0;i<2;i++){
      const old=await cold(f);
      await readOnly(f,async()=>{
        await rejected(path(f.caseId),old,401);await rejected(detailPath(f.plan.id),old,401);
        const exact=await pair(f,f.manager.token);
        if(original) { expect(exact.feasibility).toEqual(original);expect(original.reasonCodes.length).toBeGreaterThan(0); }
        else expect(exact).not.toHaveProperty('feasibility');
      });
    }
  });
  it('reads same-version replacement, never disguises unavailable evidence as unanswered',async()=>{
    const f=await draft();
    const first=await answer(f,'UNSURE','第一条合成约束'); await cold(f);
    const located=await get(path(f.caseId),f.manager.token);expect(located.json()).toEqual(ref(f));
    const next=await answer(f,'NEEDS_ADJUSTMENT','第二条合成约束');expect(next.checkedAt).not.toBe(first.checkedAt);
    await readOnly(f,async()=>{
      expect((await pair(f,f.manager.token)).feasibility).toEqual(next);
      expect((await get(path(f.caseId),f.manager.token)).headers.etag).toBe(located.headers.etag);
      f.authority.protectiveAvailable=false;
      // Existing exact-history fallback intentionally may still show a reduced version.
      const old=await get(`/api/v1/plans/${f.plan.id}`,f.manager.token);expect(old.statusCode,old.body).toBe(200);
      expect(old.json()).toMatchObject({caseVersion:f.plan.caseVersion,id:f.plan.id,version:f.plan.version,contentHash:f.plan.contentHash});
      const unavailable=await get(path(f.caseId),f.manager.token);
      expect(unavailable.json()).toEqual({state:'UNAVAILABLE'});expect(unavailable.headers.etag).toBe(located.headers.etag);
      await rejected(detailPath(f.plan.id),f.manager.token,404);
      f.authority.protectiveAvailable=true; f.authority.protectiveState='BLOCK';
      expect((await get(path(f.caseId),f.manager.token)).json()).toEqual({state:'UNAVAILABLE'});
      await rejected(detailPath(f.plan.id),f.manager.token,404);
    });
  });
  it('fails both current reads without references on a malformed stored feasibility result', async () => {
    const f = await draft(), token = f.manager.token;
    const original = await answer(f, 'UNSURE', '合成测试的原记录。');
    expect((await pair(f, token)).feasibility).toEqual(original);
    const changed = await fixture.admin.query(
      `UPDATE app.caregiver_plan_version_validation
       SET validation_result = validation_result - 'reasonCodes'
       WHERE plan_version_id = $1 RETURNING validation_result`, [f.plan.id]);
    expect(changed.rowCount).toBe(1);
    const {reasonCodes: _removed, ...malformed} = original;
    expect(changed.rows[0]?.validation_result).toEqual(malformed);
    await readOnly(f, async () => {
      const replies = [await get(path(f.caseId), token), await get(detailPath(f.plan.id), token)];
      expect(replies.map(reply => ({status: reply.statusCode, etag: !!reply.headers.etag, body: reply.json()}))).toEqual(
        [500, 500].map(status => ({status, etag: false, body: {code: 'INTERNAL_ERROR', message: 'An internal error occurred'}})));
    });
  });
  it('requires current effective trusted adulthood even on otherwise unavailable branches',async()=>{
    const f=await draft();const token=f.manager.token,id=f.manager.personId;
    await fixture.admin.query("UPDATE person_compliance_profiles SET effective_at=clock_timestamp()+interval '3 hours' WHERE person_id=$1",[id]);
    await rejected(path(f.caseId),token,404);await rejected(detailPath(f.plan.id),token,404);
    await fixture.admin.query("UPDATE person_compliance_profiles SET effective_at=now(),verified_source='STAFF_RECORD' WHERE person_id=$1",[id]);
    await rejected(path(f.caseId),token,404);await rejected(detailPath(f.plan.id),token,404);
    await expect(fixture.admin.query('UPDATE person_compliance_profiles SET minor_mode=true WHERE person_id=$1',[id])).rejects.toMatchObject({code:'23514'});
    await fixture.admin.query("UPDATE person_compliance_profiles SET age_band='MINOR_14_17',minor_mode=true,verified_source='SELF_STATEMENT' WHERE person_id=$1",[id]);
    await rejected(path(f.caseId),token,404);await rejected(detailPath(f.plan.id),token,404);
    await fixture.admin.query("UPDATE person_compliance_profiles SET age_band='UNKNOWN',minor_mode=false WHERE person_id=$1",[id]);
    await rejected(path(f.caseId),token,404);await rejected(detailPath(f.plan.id),token,404);
  });
  it('cannot discover another manager’s case or exact draft, including from the same family',async()=>{
    const f=await draft();const other=await login(fixture.api,'test-u09-other-'+randomUUID());
    await fixture.admin.query('INSERT INTO family_members(family_id,person_id) VALUES($1,$2)',[f.familyId,other.personId]);
    await rejected(path(f.caseId),other.token,404);await rejected(detailPath(f.plan.id),other.token,404);
    await rejected(path(randomUUID()),f.manager.token,404);await rejected(detailPath(randomUUID()),f.manager.token,404);
    const outside=await login(fixture.api,'test-u09-outside-'+randomUUID());
    expect((await createFamily(fixture.api,outside.token,randomUUID())).statusCode).toBe(201);
    await rejected(path(f.caseId),outside.token,404);await rejected(detailPath(f.plan.id),outside.token,404);
    await fixture.admin.query("UPDATE accounts SET status='DISABLED' WHERE id=$1",[f.manager.accountId]);
    await rejected(path(f.caseId),f.manager.token,401);await rejected(detailPath(f.plan.id),f.manager.token,401);
  });
  it('keeps opt-in strict and leaves no-view exact history alone',async()=>{
    const f=await draft(),token=f.manager.token,l=path(f.caseId),p=`/api/v1/plans/${f.plan.id}`;
    for(const q of ['?view=','?view=unrecognized','?view=CURRENT_DRAFT&view=CURRENT_DRAFT','?view=CURRENT_DRAFT&extra=1']) await rejected(p+q,token,422);
    await rejected(path('not-a-uuid'),token,422);await rejected(detailPath('not-a-uuid'),token,422);
    await rejected(l+'?extra=1',token,422);await rejected(l+'?view=CURRENT_DRAFT',token,422);
    expect((await get(p+'?oldIgnoredQuery=1',token)).statusCode).toBe(200);
    for(const url of [l,p+'?view=CURRENT_DRAFT']){
      const status=await new Promise<number>((resolve,reject)=>{
        const req=rawRequest(fixture.base+url,{method:'GET',headers:{...auth(token),'content-type':'application/json','content-length':'2'}},res=>{res.resume();resolve(res.statusCode!);});
        req.on('error',reject);req.end('{}');
      });expect(status).toBe(422);
      expect((await fixture.request({method:'HEAD',url,headers:auth(token)})).statusCode).toBe(404);
    }
    expect(CaregiverCurrentOwnDraft.safeParse({...ref(f),mayCreate:true}).success).toBe(false);
    expect(CaregiverCurrentOwnDraft.safeParse({state:'UNAVAILABLE',id:f.plan.id}).success).toBe(false);
  });
  it('selects only the current contiguous version, ignores prior preserved drafts and approved plans',async()=>{
    const f=await draft(),token=f.manager.token;
    const next=await fixture.request({method:'POST',url:`/api/v1/cases/${f.caseId}/plans/propose`,headers:fixture.headers(f),payload:{
      interventionInstanceId:f.plan.intervention.interventionInstanceId,goal:f.plan.goal.goal,predecessorPlanVersionId:f.plan.id,
      caregiverExecution:{triggerOrCadence:'另一合成时段',burden:'两分钟',barrierPlan:'记下时间'},reviewAt:new Date(Date.now()+8*86400000).toISOString(),
    }});
    expect(next.statusCode,next.body).toBe(201);const old=f.plan.id; f.plan=next.json();
    expect(f.plan.version).toBe(2);expect(f.plan.predecessorPlanVersionId).toBe(old);
    await pair(f,token);await rejected(detailPath(old),token,404);
    expect((await get('/api/v1/plans/'+old,token)).json().status).toBe('DRAFT');
    await answer(f,'CAN_EXECUTE');
    expect((await get(path(f.caseId),token)).json()).toEqual({state:'UNAVAILABLE'});await rejected(detailPath(f.plan.id),token,404);
    expect((await get('/api/v1/plans/'+f.plan.id,token)).json().status).toBe('PENDING_CONFIRMATION');
    const confirm=await fixture.request({method:'POST',url:`/api/v1/plans/${f.plan.id}/confirm`,headers:fixture.headers(f),
      payload:{decision:'CONFIRM',version:f.plan.version,contentHash:f.plan.contentHash}});
    expect(confirm.statusCode,confirm.body).toBe(200);expect(confirm.json().status).toBe('ACTIVE');
    expect((await get(path(f.caseId),token)).json()).toEqual({state:'UNAVAILABLE'});await rejected(detailPath(f.plan.id),token,404);
  });
  it('blocks a revoked goal grant in strict mode without changing the held draft tuple',async()=>{
    const f=await draft(true);await answer(f,'UNSURE');const t=f.manager.token;
    const loc=await get(path(f.caseId),t);expect(loc.json()).toEqual(ref(f));
    const withdraw=await revokeConsent(fixture.api,t,randomUUID(),f.consentId!);expect(withdraw.statusCode,withdraw.body).toBe(200);
    await readOnly(f,async()=>{
      const result=await get(path(f.caseId),t);expect(result.json()).toEqual({state:'UNAVAILABLE'});expect(result.headers.etag).toEqual(loc.headers.etag);
      await rejected(detailPath(f.plan.id),t,404);
    });
  });
  async function commonVersion(f: ActiveFixture, id: string, version: number, predecessor: string|null, owner=f.manager.personId) {
    const tx=fixture.migrator;
    await tx.query("SELECT app.set_identity_context($1,'FAMILY_MANAGEMENT')",[f.manager.accountId]);
    await tx.query("SELECT app.set_family_context($1,$2,'FAMILY_MANAGEMENT')",[f.familyId,f.manager.personId]);
    await tx.query(`INSERT INTO plan_version_interventions
      (plan_version_id,position,intervention_instance_id,case_id,family_id,plan_owner_person_id,goal_id,goal_version,problem_formulation_id,problem_formulation_version)
      SELECT $2,1,intervention_instance_id,case_id,family_id,$3,goal_id,goal_version,problem_formulation_id,problem_formulation_version
      FROM plan_versions WHERE id=$1`,[f.plan.id,id,owner]);
    await tx.query(`INSERT INTO plan_versions
      (id,case_id,family_id,owner_person_id,goal_id,goal_version,problem_formulation_id,problem_formulation_version,version,
       predecessor_plan_version_id,plan_format,rationale,tasks,review_at,review_conditions,adjust_conditions,pause_conditions,safety_conditions,dependency_refs)
      SELECT $2,case_id,family_id,$5,goal_id,goal_version,problem_formulation_id,problem_formulation_version,$3,$4,'FAMILY_AGREEMENT',
       rationale,jsonb_set(tasks,'{0,ownerPersonId}',to_jsonb($5::uuid)),review_at,review_conditions,adjust_conditions,pause_conditions,safety_conditions,dependency_refs
      FROM plan_versions WHERE id=$1`,[f.plan.id,id,version,predecessor,owner]);
  }
  async function waitForWaiter(holder: number) {
    const limit=Date.now()+4500;
    while(Date.now()<limit){
      const {rows:[r]}=await fixture.admin.query('SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))) AS blocked',[holder]);
      if(r.blocked) return;
      await new Promise(resolve=>setTimeout(resolve,15));
    }
    throw new Error('no verified PostgreSQL lock waiter');
  }
  it('serializes all-format head insertion and prevents cross-owner, duplicate-root and skipped-version chains',async()=>{
    const f=await draft(),t=f.manager.token,tx=fixture.migrator;
    const v2=randomUUID();
    for(const [v,pred] of [[1,null],[3,f.plan.id]] as const){
      await tx.query('BEGIN');
      try { await expect(commonVersion(f,randomUUID(),v,pred)).rejects.toMatchObject(v===1 ? {code:'23505',constraint:'plan_versions_scope_version_key'} : {code:'23503',constraint:'plan_versions_exact_predecessor_fk'}); } finally {await tx.query('ROLLBACK');}
    }
    const outsider=await login(fixture.api,'u09-chain-'+randomUUID());
    await fixture.admin.query('INSERT INTO family_members(family_id,person_id) VALUES($1,$2)',[f.familyId,outsider.personId]);
    await fixture.admin.query(`INSERT INTO person_compliance_profiles(person_id,age_band,minor_mode,verified_source,effective_at)
      VALUES($1,'ADULT',false,'SELF_STATEMENT',now()) ON CONFLICT(person_id) DO UPDATE SET age_band='ADULT',minor_mode=false,verified_source='SELF_STATEMENT'`,[outsider.personId]);
    await tx.query('BEGIN');try{await expect(commonVersion(f,randomUUID(),2,f.plan.id,outsider.personId)).rejects.toMatchObject({code:'23503',constraint:'plan_versions_exact_predecessor_fk'});}finally{await tx.query('ROLLBACK');}
    await tx.query('BEGIN');
    try {
      await commonVersion(f,v2,2,f.plan.id);
      const {rows:[holder]}=await tx.query('SELECT pg_backend_pid() AS pid');
      const waiting=get(path(f.caseId),t);
      try {await waitForWaiter(holder.pid);} finally{await tx.query('COMMIT');}
      const observed=await waiting;expect(observed.statusCode,observed.body).toBe(200);expect(observed.json()).toEqual({state:'UNAVAILABLE'});
    } catch(e){await tx.query('ROLLBACK');throw e;}
    await readOnly(f,async()=>{
      await rejected(detailPath(f.plan.id),t,404);await rejected(detailPath(v2),t,404);
      expect((await get('/api/v1/plans/'+f.plan.id,t)).json().id).toBe(f.plan.id);
    });
  });
  it('pins reader-first authority through settlement before a competing change of adult effectiveness',async()=>{
    const f=await draft();await answer(f,'UNSURE');const t=f.manager.token;
    const reached=Promise.withResolvers<number>(),release=Promise.withResolvers<void>();
    f.authority.beforeProtection=async tx=>{
      const {rows:[r]}=await tx.query('SELECT pg_backend_pid() AS pid');reached.resolve(r.pid);await release.promise;
    };
    const reading=get(detailPath(f.plan.id),t);
    const pid=await reached.promise;
    const change=fixture.admin.query("UPDATE person_compliance_profiles SET effective_at=clock_timestamp()+interval '3 hours' WHERE person_id=$1",[f.manager.personId]);
    try {await waitForWaiter(pid);}finally{release.resolve();}
    const result=await reading;expect(result.statusCode,result.body).toBe(200);expect(result.json().feasibility.answer).toBe('UNSURE');
    await change;await rejected(path(f.caseId),t,404);await rejected(detailPath(f.plan.id),t,404);
  });
  it('holds the read-before-write head until settlement; a new GET sees the actual later version',async()=>{
    const f=await draft();const t=f.manager.token;
    const reached=Promise.withResolvers<number>(),release=Promise.withResolvers<void>();
    f.authority.beforeProtection=async tx=>{const {rows:[row]}=await tx.query('SELECT pg_backend_pid() AS pid');reached.resolve(row.pid);await release.promise;};
    const reader=get(path(f.caseId),t),pid=await reached.promise;
    const newer=fixture.request({method:'POST',url:`/api/v1/cases/${f.caseId}/plans/propose`,headers:fixture.headers(f),payload:{
      interventionInstanceId:f.plan.intervention.interventionInstanceId,goal:f.plan.goal.goal,predecessorPlanVersionId:f.plan.id,
      caregiverExecution:{triggerOrCadence:'第二次',burden:'少量',barrierPlan:'记录'},reviewAt:new Date(Date.now()+8*86400000).toISOString(),
    }});
    try{await waitForWaiter(pid);}finally{release.resolve();}
    expect((await reader).json()).toEqual(ref(f));const w=await newer;expect(w.statusCode,w.body).toBe(201);
    const old=f.plan.id;f.plan=w.json();delete f.authority.beforeProtection;await pair(f,t);await rejected(detailPath(old),t,404);
  });
  it('does not publish an expired proof or session, or translate an unexpected provider error to no draft',async()=>{
    const f=await draft(),t=f.manager.token; const original=await answer(f,'NEEDS_ADJUSTMENT','合成原始反馈');
    expect((await get(detailPath(f.plan.id),t)).json().feasibility).toEqual(original);
    f.authority.protectiveExpiry=new Date(Date.now()+200).toISOString();
    f.authority.beforeProtection=async()=>{await new Promise(r=>setTimeout(r,350));};
    await rejected(detailPath(f.plan.id),t,404);expect((await get(path(f.caseId),t)).json()).toEqual({state:'UNAVAILABLE'});
    f.authority.protectiveExpiry=null;
    const secret=process.env.SESSION_SECRET!;
    const {rows:[account]}=await fixture.admin.query('SELECT session_epoch FROM accounts WHERE id=$1',[f.manager.accountId]);
    const short=signToken({accountId:f.manager.accountId,epoch:account.session_epoch,exp:Math.floor(Date.now()/1000)+2},secret);
    f.authority.beforeProtection=async()=>{await new Promise(r=>setTimeout(r,2150));};
    await rejected(detailPath(f.plan.id),short,401);
    f.authority.beforeProtection=async()=>{throw new Error('isolated provider failure');};
    await rejected(path(f.caseId),t,500);await rejected(detailPath(f.plan.id),t,500);
  });
  it('reports no draft on non-primary or Safety-hold case without granting new operations; ambiguous family is not a 200',async()=>{
    const f=await draft();const t=f.manager.token;
    for(const update of ["is_primary=false","is_primary=true,status='SAFETY_HOLD'"]){
      await fixture.admin.query('UPDATE cases SET '+update+' WHERE id=$1',[f.caseId]);
      const unavailable=await get(path(f.caseId),t);expect(unavailable.statusCode,unavailable.body).toBe(200);expect(unavailable.json()).toEqual({state:'UNAVAILABLE'});
      await rejected(detailPath(f.plan.id),t,404);
    }
    const second=await login(fixture.api,'test-other-manager-'+randomUUID());
    const family=await createFamily(fixture.api,second.token,randomUUID());
    await fixture.admin.query('INSERT INTO family_members(family_id,person_id) VALUES($1,$2)',[family.json().id,f.manager.personId]);
    // One owned family still resolves even with another membership.
    expect((await get(path(f.caseId),t)).json()).toEqual({state:'UNAVAILABLE'});
    const ambiguous=await login(fixture.api,'u09-ambiguous-'+randomUUID());
    await fixture.admin.query('INSERT INTO family_members(family_id,person_id) VALUES($1,$3),($2,$3)',[family.json().id,f.familyId,ambiguous.personId]);
    await rejected(path(f.caseId),ambiguous.token,409);await rejected(detailPath(f.plan.id),ambiguous.token,409);
  });
  it('does not infer ABSENT from an invisible but real foreign-owned root',async()=>{
    const done=new Error('finished isolated pre-proposal control');
    beforeProposal=async(command,ctx)=>{
      const {manager,familyId,caseId}=ctx,tx=fixture.migrator;
      const other=await createMember(fixture.api,manager.token,familyId,randomUUID(),{ageBand:'ADULT',ageBandSource:'OTHER_MEMBER_RELAY'});
      expect(other.statusCode,other.body).toBe(201);
      const owner=other.json().personId,id=randomUUID(),instance=(command.payload as {interventionInstanceId:string}).interventionInstanceId;
      await tx.query('BEGIN');
      try {
        await tx.query("SELECT app.set_identity_context($1,'FAMILY_MANAGEMENT')",[manager.accountId]);
        await tx.query("SELECT app.set_family_context($1,$2,'FAMILY_MANAGEMENT')",[familyId,manager.personId]);
        await tx.query(`INSERT INTO plan_version_interventions(plan_version_id,position,intervention_instance_id,case_id,family_id,
          plan_owner_person_id,goal_id,goal_version,problem_formulation_id,problem_formulation_version)
          SELECT $2,1,id,case_id,family_id,$3,goal_id,goal_version,problem_formulation_id,problem_formulation_version
          FROM intervention_instances WHERE id=$1`,[instance,id,owner]);
        await tx.query(`INSERT INTO plan_versions(id,case_id,family_id,owner_person_id,goal_id,goal_version,problem_formulation_id,
          problem_formulation_version,version,plan_format,rationale,tasks,review_at,review_conditions,adjust_conditions,pause_conditions,safety_conditions,dependency_refs)
          SELECT $2,case_id,family_id,$3,goal_id,goal_version,problem_formulation_id,problem_formulation_version,1,'FAMILY_AGREEMENT',
          'Synthetic storage control',$4,clock_timestamp()+interval '2 days','["r"]','["a"]','["p"]','["s"]',dependency_refs
          FROM intervention_instances WHERE id=$1`,[instance,id,owner,JSON.stringify([{ownerPersonId:owner,requiredCollaboratorPersonIds:[],action:'本人测试',
             triggerOrCadence:'when',observationMethod:'note',supportOrBarrierPlan:'note'}])]);await tx.query('COMMIT');
      }catch(e){await tx.query('ROLLBACK');throw e;}
      expect((await fixture.admin.query('SELECT owner_person_id FROM plan_versions WHERE case_id=$1',[caseId])).rows).toEqual([{owner_person_id:owner}]);
      const before=await fixture.effects(ctx);const actual=await get(path(caseId),manager.token);
      expect(actual.statusCode,actual.body).toBe(200);expect(actual.json()).toEqual({state:'UNAVAILABLE'});
      await rejected(detailPath(id),manager.token,404);expect(await fixture.effects(ctx)).toEqual(before);throw done;
    };
    try{await expect(draft()).rejects.toBe(done);}finally{beforeProposal=undefined;}
  });
});
