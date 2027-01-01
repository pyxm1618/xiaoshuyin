import {quoteSpan} from '../support/goal-v3-observation-fixture.js';
import { buildIntakeFixtureApp, readIntakePublicationRef } from '../support/intake-publication.js';
import { login } from '../setup/api.js';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  auth,
  commandHeaders,
  createFamily,
  createConsentRequest, grantConsent, revokeConsent,
  createMember,
} from '../setup/api.js';
import { createCase } from '../setup/participation.js';
import { createGoalResponsibilityTestDatabase } from '../setup/goal-responsibility-database.js';

const TEST_SESSION_SECRET = 'cgr-integration-test-session-secret-32c!';

let closeDatabase: (() => Promise<void>) | undefined;
let policiesPublished = false;
let isTearingDown = false;

beforeAll(async () => {
  process.env['SESSION_SECRET'] = TEST_SESSION_SECRET;
  closeDatabase = await createGoalResponsibilityTestDatabase();
});

afterAll(async () => {
  isTearingDown = true;
  await closeDatabase?.();
});

const ownerByCode = new Map<string,string>();
function issueCode(subject:string){const code=randomUUID();ownerByCode.set(code,subject);return code;}
const exchanges = new Set<string>();
async function buildGoalTestApp() {
  process.env['SESSION_SECRET'] = TEST_SESSION_SECRET;
  const app = await buildIntakeFixtureApp({identityBinding:{wechatProvider:{async code2session(code){
if(ownerByCode.has(code)) { if(exchanges.has(code))throw Error('reused synthetic code');exchanges.add(code);return {openid:ownerByCode.get(code)!};}
return {openid:'fake_'+code};}}}});
  await app.ready();
  let closingAdminPool = false;
  const adminPool = new pg.Pool({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] }).on(
    'error',
    (err: Error & { code?: string }) => {
      if ((isTearingDown || closingAdminPool) && err?.code === '57P01') return;
      throw err;
    }
  );
  return {
    app,
    adminPool,
    close: async () => {
      closingAdminPool = true;
      await app.close();
      await adminPool.end();
    },
  };
}

async function ensureCompliancePoliciesPublished() {
  if (policiesPublished) return;
  const migrator = new pg.Client({ connectionString: process.env['MIGRATION_DATABASE_URL'] });
  const policyEvidenceRef = `evidence://tests/current-goal-read/${randomUUID()}`;
  await migrator.connect();
  try {
    for (const feature of ['DIGITAL_USE_ASSESSMENT_RUNTIME', 'DIGITAL_USE_FAMILY_ALLIANCE_RUNTIME']) {
      await migrator.query(
        `SELECT app.publish_compliance_feature_policy($1,'v1',NULL,1,
          'NOT_APPLICABLE','BASELINE','BASELINE','BASELINE','BASELINE',
          'Canonical no-model integration fixture',$2,
          now() - interval '1 minute','migration:current-goal-read')`,
        [feature, policyEvidenceRef]
      );
    }
    policiesPublished = true;
  } finally {
    await migrator.end();
  }
}

async function setupDigitalUseConfirmedFormulationScenario(
  opts: { completeA2010?: boolean; confirmFormulation?: boolean } = { completeA2010: true, confirmFormulation: true }
) {
  const shouldConfirm = opts.confirmFormulation ?? true;
  const shouldCompleteA2010 = opts.completeA2010 ?? true;
  await ensureCompliancePoliciesPublished();
  const harness = await buildGoalTestApp();
  const { app, adminPool } = harness;
  const label = randomUUID();

  const subject=randomUUID(); const manager=await login(app,issueCode(subject));
  const family = await createFamily(app, manager.token, label);
  expect(family.statusCode, family.body).toBe(201);
  const familyId = family.json().id as string;

  const member = await createMember(app, manager.token, familyId, label, {
    ageBand: 'MINOR_14_17',
    ageBandSource: 'OTHER_MEMBER_RELAY',
  });
  expect(member.statusCode, member.body).toBe(201);
  const targetPersonId = member.json().personId as string;

  const created = await createCase(app, manager.token, label);
  expect(created.statusCode, created.body).toBe(201);
  const { id: caseId, version: initialVersion } = created.json() as { id: string; version: number };
  const casePath = `/api/v1/cases/${caseId}`;

  const msgRes = await app.inject({
    method: 'POST',
    url: `${casePath}/messages`,
    headers: commandHeaders(manager.token, 'cgr-msg'),
    payload: { content: 'Evening phone use disrupts sleep.' },
  });
  expect(msgRes.statusCode, msgRes.body).toBe(201);

  const start = await app.inject({
    method: 'POST',
    url: `${casePath}/assessments`,
    headers: commandHeaders(manager.token, 'cgr-start'),
    payload: { expectedCaseVersion: initialVersion, targetPersonId },
  });
  expect(start.statusCode, start.body).toBe(200);
  let scene = start.json();

  const respond = async (nodeCode: string, response: Record<string, unknown>) => {
    expect(scene.currentNode?.nodeCode).toBe(nodeCode);
    const res = await app.inject({
      method: 'POST',
      url: `${casePath}/scene/nodes/${nodeCode}/responses`,
      headers: commandHeaders(manager.token, `cgr-node-${nodeCode}`),
      payload: {
        targetPersonId,
        expectedCaseVersion: scene.caseVersion,
        expectedNodeRevision: scene.currentNode.revision,
        response,
        ...await readIntakePublicationRef(app, manager.token, casePath.split('/').at(-1)!, nodeCode),
      },
    });
    expect(res.statusCode, res.body).toBe(200);
    scene = res.json();
  };

  await respond('A1001', {
    devices: ['PHONE'],
    purposeDurations: {
      learningResearchHomework: { state: 'KNOWN', minutesPerDay: 30, certainty: 'ESTIMATE' },
      necessaryContact: { state: 'KNOWN', minutesPerDay: 15, certainty: 'EXACT' },
      entertainmentGamingVideoSocialNonLearning: { state: 'KNOWN', minutesPerDay: 90, certainty: 'ESTIMATE' },
    },
    functionalImpact: {
      sleep: { state: 'KNOWN', impacted: true },
      studyOrNecessaryAffairs: { state: 'KNOWN', impacted: false },
      realWorldActivityDisplacement: { state: 'KNOWN', impacted: false },
    },
  });
  await respond('01002', { state: 'KNOWN', selections: ['A'] });
  await respond('01003', { state: 'KNOWN', selection: 'A' });

  const presented = await app.inject({
    method: 'GET',
    url: `${casePath}/problem-formulations/current`,
    headers: auth(manager.token),
  });
  expect(presented.statusCode, presented.body).toBe(200);
  const presentedVersion = presented.json().current.version as number;

  if (!shouldConfirm) {
    const preScene = await app.inject({
      method: 'GET',
      url: `${casePath}/scene`,
      headers: auth(manager.token),
    });
    expect(preScene.statusCode, preScene.body).toBe(200);
    return {
      app,
      adminPool,
      subject,manager,
      familyId,
      caseId,
      casePath,
      caseVersion: preScene.json().caseVersion as number,
      targetPersonId,
      formulation: presented.json().current,
      pfId: presented.json().current.id as string,
      pfVersion: presentedVersion,
      cleanup: async () => {
        await harness.close();
      },
    };
  }

  const confirmPf = await app.inject({
    method: 'POST',
    url: `${casePath}/problem-formulations/${presentedVersion}/confirm`,
    headers: { ...commandHeaders(manager.token, 'cgr-pf-confirm'), 'if-match': `"case-v${scene.caseVersion}"` },
    payload: {},
  });
  expect(confirmPf.statusCode, confirmPf.body).toBe(200);
  const formulation = confirmPf.json().current;

  const refreshedScene = await app.inject({
    method: 'GET',
    url: `${casePath}/scene`,
    headers: auth(manager.token),
  });
  expect(refreshedScene.statusCode, refreshedScene.body).toBe(200);
  scene = refreshedScene.json();

  if (shouldCompleteA2010) {
    await respond('A2003', {
      expectedDuration: { state: 'KNOWN', minutesPerDay: 90, certainty: 'ESTIMATE' },
      reason: { state: 'KNOWN', text: 'Reduce disruption around daily routines.' },
      priorMethods: { state: 'UNKNOWN' },
      observedEffect: { state: 'UNKNOWN' },
      difficulties: { state: 'KNOWN', text: 'Transitions are difficult.' },
    });
    await respond('A2004', { decision: 'YES' });
    await respond('A2005', { decision: 'WILLING' });
    await respond('A2007', { timeline: { reviewDate: '2026-12-01', cadence: 'weekly' } });
    await respond('A2010', { action: 'GENERATE_SUMMARY' });
  }

  return {
    app,
    adminPool,
    subject,manager,
    familyId,
    caseId,
    casePath,
    caseVersion: scene.caseVersion as number,
    targetPersonId,
    formulation,
    pfId: formulation.id as string,
    pfVersion: formulation.version as number,
    cleanup: async () => {
      await harness.close();
    },
  };
}

async function origin(completeA2010=false,authoredObservation?:string){
  const c=await setupDigitalUseConfirmedFormulationScenario({completeA2010});
  const url=await c.app.listen({host:'127.0.0.1',port:0});
  const text=authoredObservation??'  Today we stopped at seven.\nThis is my observation. 今天。 ';
  const payload={mode:'FIRST_GOAL_BASELINE',expectedCaseVersion:c.caseVersion,formulationId:c.pfId,formulationVersion:c.pfVersion,content:text};
  async function req(method:string,path:string,token:string|undefined,body?:unknown,headers:Record<string,string>={}) {
    const h:Record<string,string>={...headers}; if(token)h.authorization='Bearer '+token;
    if(body!==undefined)h['Content-Type']='application/json';
    const r=await fetch(url+path,{method,headers:h,...(body===undefined?{}:{body:JSON.stringify(body)})});
    const t=await r.text();return {status:r.status,headers:r.headers,body:t?JSON.parse(t):null};
  }
  const token=c.manager.token;
  const post=(p:unknown=payload,key=randomUUID(),t=token)=>req('POST',c.casePath+'/messages',t,p,{'Idempotency-Key':key});
  const read=(t:string|undefined=token)=>req('GET',c.casePath+'/messages/first-goal-baseline-receipt',t);
  const save=(ref:string,t=token)=> req('POST',c.casePath+'/goals',t,{
    operation:'SAVE',problemFormulationId:c.pfId,problemFormulationVersion:c.pfVersion,
    baselineRefs:[{type:'DIALOGUE_MESSAGE',id:ref}],
    targetDescription:'Reduce evening phone time',observationMethod:'Family log',observationWindow:'14 days',
    protectiveConditions:['No shaming'],parentActions:['Talk at 7'],reviewPoint:'Day 7',
    dependencyRefs:c.formulation.dependencyRefs,participantResponsibilities:[]
  },{'If-Match':'"case-v'+c.caseVersion+'"','Idempotency-Key':randomUUID()});
  const snap=async()=> (await c.adminPool.query(`SELECT
    (SELECT count(*)::int FROM goals WHERE case_id=$1) AS goals,
    (SELECT count(*)::int FROM dialogue_messages WHERE case_id=$1) AS messages,
    (SELECT count(*)::int FROM app.goal_baseline_message_intents WHERE case_id=$1) AS markers,
    (SELECT count(*)::int FROM business_audit_events WHERE family_id=$2) AS audits,
    (SELECT count(*)::int FROM case_events WHERE case_id=$1) AS events,
    (SELECT count(*)::int FROM idempotency_keys WHERE actor_account_id=$3) AS commands`,
    [c.caseId,c.familyId,c.manager.accountId])).rows[0];
  return {...c,text,payload,req,post,read,save,snap,token,url};
}
const unavailable={state:'UNAVAILABLE'};
it('one new prospective original survives real logout and relogin; GET and selection do not SAVE or confirm',async()=>{
  const c=await origin();
  try {
    const legacy=await c.post({content:c.text});expect(legacy.status).toBe(201);
    expect((await c.read()).body).toEqual(unavailable);
    const before=await c.snap(),key=randomUUID();const write=await c.post(c.payload,key);
    expect(write.status,JSON.stringify(write.body)).toBe(201);expect(Object.keys(write.body).sort()).toEqual(['caseId','id','recordedAt']);
    const replay=await c.post(c.payload,key);expect(replay).toMatchObject({status:201,body:write.body});
    expect((await c.post({...c.payload,content:'changed'},key)).status).toBe(409);
    expect(await c.snap()).toEqual({...before,messages:before.messages+1,markers:before.markers+1,audits:before.audits+1,commands:before.commands+1});
    expect((await c.req('POST','/api/v1/auth/logout',c.token)).status).toBe(204);
    expect((await c.read()).status).toBe(401);
    const cold=(await c.req('POST','/api/v1/auth/wechat',undefined,{code:issueCode(c.subject)})).body;
    const changed=await c.snap();
    const result=await c.read(cold.sessionToken);
    expect(result.body).toEqual({state:'AVAILABLE',caseId:c.caseId,caseVersion:c.caseVersion,
      formulationId:c.pfId,formulationVersion:c.pfVersion,messageId:write.body.id,recordedAt:write.body.recordedAt,content:c.text});
    expect(result.headers.get('cache-control')).toBe('no-store');expect(result.headers.has('etag')).toBe(false);
    expect(await c.snap()).toEqual(changed);
    const saved=await c.save(result.body.messageId,cold.sessionToken);
    expect(saved.status,JSON.stringify(saved.body)).toBe(201);expect(saved.body.confirmationState).toBe('UNCONFIRMED');
    expect((await c.read(cold.sessionToken)).body).toEqual(unavailable);expect((await c.snap()).goals).toBe(1);
    const stable=await c.snap(), base=c.casePath+'/goals/current', ask=(id:string,v:number,t=cold.sessionToken)=>c.req('GET',base+'?baselineForGoalId='+id+'&baselineForGoalVersion='+v,t);
    const ordinary=await c.req('GET',base,cold.sessionToken);expect(ordinary.body.ownOriginalBaseline).toBeUndefined();expect(JSON.stringify(ordinary.body)).not.toContain(c.text);
    const selected=await ask(saved.body.goalId,saved.body.goalVersion);
    expect(selected.status,JSON.stringify(selected.body)).toBe(200);
    expect(selected.body.ownOriginalBaseline).toEqual({state:'AVAILABLE',caseId:c.caseId,caseVersion:saved.body.caseVersion,goalId:saved.body.goalId,
       goalVersion:saved.body.goalVersion,formulationId:c.pfId,formulationVersion:c.pfVersion,messageId:write.body.id,recordedAt:write.body.recordedAt,content:c.text});
    for (const miss of [await ask(randomUUID(),saved.body.goalVersion),await ask(saved.body.goalId,saved.body.goalVersion+1)]) {
       expect(miss.status).toBe(200);expect(miss.body.ownOriginalBaseline).toEqual(unavailable);expect(JSON.stringify(miss.body)).not.toContain(c.text);
    }
    expect((await ask(saved.body.goalId,saved.body.goalVersion,c.token)).status).toBe(401);
    expect((await c.req('GET',base+'?baselineForGoalId='+saved.body.goalId,cold.sessionToken)).status).toBe(422);
    expect(await c.snap()).toEqual(stable);
  }finally{await c.cleanup()}
},90000);

it('holds an old confirm across an edit, recovers the author original on fresh login, and commits the repaired current goal only once',async()=>{
 const c=await origin(true,'本周晚饭一起坐下三次，希望下周多一起吃饭');
 try{
  const raw=await c.post();expect(raw.status).toBe(201);let token=c.token,version=c.caseVersion;
  const post=(body:unknown,v=version,key=randomUUID())=>c.req('POST',c.casePath+'/goals',token,body,{'If-Match':'"case-v'+v+'"','Idempotency-Key':key});
  const oldClarification={"statementVersion":"PERSONAL_GOAL_V2","intent":"OBSERVABLE_CHANGE","observableChange":"一起按时吃饭","reduction":"NO","protections":{"sleep":{"kind":"PROVIDED","index":0,"condition":"不延后睡觉","caregiverAction":"I stop my own prompt before bedtime.","observation":"Record usual bedtime."},"necessaryLearningOrContact":{"kind":"PROVIDED","index":1,"condition":"不妨碍必要联系","caregiverAction":"I keep essential access available.","observation":"Check whether an essential contact or task was missed."},"familyConflict":{"kind":"PROVIDED","index":2,"condition":"有分歧时暂停","caregiverAction":"I pause my own discussion when conflict increases.","observation":"Record whether we stopped the discussion as agreed."}}};
  const source={type:'DIALOGUE_MESSAGE',id:raw.body.id};
  const clarification={...oldClarification,statementVersion:'PERSONAL_GOAL_V3',adoption:'ADOPTED',
    realityChange:{definition:{who:'SELF_AND_TARGET',context:'晚饭',event:'一起坐下',recognizer:'家长和孩子在餐桌旁一起坐下准备吃饭'},
      measurement:{kind:'EVENT_COUNT',countUnit:'TIMES',episodeStart:'家长和孩子在餐桌旁一起坐下',episodeEnd:'一顿晚饭结束'},
      baseline:{ref:source,recordedAt:raw.body.recordedAt,reportWindow:'本周',reportClause:quoteSpan(c.text,'本周晚饭一起坐下三次'),
        windowSpan:quoteSpan(c.text,'本周'),contextSpan:quoteSpan(c.text,'晚饭'),eventSpan:quoteSpan(c.text,'一起坐下'),valueSpan:quoteSpan(c.text,'三次'),value:3},
      comparison:{direction:'INCREASE'}}};
  const goal={operation:'SAVE',problemFormulationId:c.pfId,problemFormulationVersion:c.pfVersion,baselineRefs:[{type:'DIALOGUE_MESSAGE',id:raw.body.id}],
    targetDescription:'一起按时吃饭',observationMethod:'饭后自己记录是否都在场',observationWindow:'未来一周',
    protectiveConditions:['不延后睡觉','不妨碍必要联系','有分歧时暂停'],parentActions:['家长先收好自己的手机'],reviewPoint:'周六饭后',
    dependencyRefs:[...c.formulation.dependencyRefs,{type:'EVIDENCE',evidence:source}],participantResponsibilities:[],clarification};
  const read=()=>c.req('GET',c.casePath+'/goals/current',token);
  const first=await post(goal);expect(first.status,JSON.stringify(first.body)).toBe(201);version=first.body.caseVersion;
  const firstView=await read(),basis=firstView.body.confirm.basis;expect(basis).toMatchObject({goalVersion:1,caseVersion:version});
  const middle=await post({...goal,observationWindow:'下一周',clarification:{...clarification,adoption:'DRAFT',protections:{sleep:clarification.protections.sleep,familyConflict:clarification.protections.familyConflict}}});
  expect(middle.status,JSON.stringify(middle.body)).toBe(201);version=middle.body.caseVersion;expect(middle.body.goalVersion).toBe(2);
  const cmd1={operation:'CONFIRM',goalId:basis.goalId,goalVersion:basis.goalVersion},cmd2={...cmd1,goalId:middle.body.goalId,goalVersion:2};
  expect((await post(cmd1,basis.caseVersion)).status).toBe(409);expect((await post(cmd1)).status).toBe(409);expect((await post(cmd2)).status).toBe(409);
  expect((await c.req('POST','/api/v1/auth/logout',token)).status).toBe(204);
  const fresh=await c.req('POST','/api/v1/auth/wechat',undefined,{code:issueCode(c.subject)});expect(fresh.status).toBe(200);token=fresh.body.sessionToken;
  const middleView=await c.req('GET',c.casePath+'/goals/current?baselineForGoalId='+middle.body.goalId+'&baselineForGoalVersion=2',token);
  expect(middleView.body.confirm).toEqual({decision:'BLOCKED'});expect(middleView.body.goal.content.value.clarification.protections.necessaryLearningOrContact).toBeUndefined();
  expect(middleView.body.ownOriginalBaseline).toMatchObject({state:'AVAILABLE',goalVersion:2,messageId:raw.body.id,content:c.text});
  const last=await post({...goal,observationWindow:'下一周'});expect(last.status).toBe(201);version=last.body.caseVersion;expect(last.body.goalVersion).toBe(3);
  const b=(await read()).body.confirm.basis;expect(b).toMatchObject({goalId:last.body.goalId,goalVersion:3,caseVersion:version});
  const cmd={operation:'CONFIRM',goalId:b.goalId,goalVersion:3},key=randomUUID(),final=await post(cmd,version,key);expect(final.status,JSON.stringify(final.body)).toBe(200);expect(final.body.phase).toBe('PLANNING');
  const count=await c.snap(),again=await post(cmd,version,key);expect(again).toMatchObject({status:200,body:final.body});expect(await c.snap()).toEqual(count);
 }finally{await c.cleanup();}
},90000);

it('two committed marks stay ambiguous even when the current source RLS hides the other, and hard deletion does not choose a survivor',async()=>{
  const c=await origin();
  try{
    const both=await Promise.all([c.post(),c.post({...c.payload,content:'Second independently recorded original'})]);
    expect(both.map(r=>r.status)).toEqual([201,201]);expect((await c.read()).body).toEqual(unavailable);
    const [first,second]=both.map(r=>r.body.id);
    await c.adminPool.query('UPDATE dialogue_messages SET rights_stopped=true WHERE id=$1',[second]);
    const before=await c.snap();expect((await c.read()).body).toEqual(unavailable);
    expect((await c.save(first)).status).toBe(409);expect(await c.snap()).toEqual(before);
    await c.adminPool.query('DELETE FROM dialogue_messages WHERE id=$1',[second]);
    expect((await c.adminPool.query('SELECT count(*)::int n FROM app.goal_baseline_message_intents WHERE case_id=$1 AND source_id IS NULL',[c.caseId])).rows[0].n).toBe(1);
    expect((await c.read()).body).toEqual(unavailable);expect((await c.save(first)).status).toBe(409);
  }finally{await c.cleanup()}
},90000);

it('new credentials, Case/F, adult and cutoff are independently required; a marked source never falls back to ordinary SAVE',async()=>{
 const c=await origin();
 try{
   const route=c.casePath+'/messages/first-goal-baseline-receipt';
   expect((await c.req('GET',route,undefined)).status).toBe(401);expect((await c.req('HEAD',route,c.token)).status).toBe(404);
   expect((await c.req('GET',route+'?extra=1',c.token)).status).toBe(422);
   for(const body of [{...c.payload,messageId:randomUUID()},{...c.payload,accountId:c.manager.accountId}])expect((await c.post(body)).status).toBe(422);
   expect((await c.post({...c.payload,formulationId:randomUUID()})).status).toBe(409);
   const created=await c.post();expect(created.status).toBe(201);
   const other=await login(c.app,randomUUID());await createFamily(c.app,other.token,randomUUID());
   expect((await c.read(other.token)).status).toBe(404);
   const snap=await c.snap();
   await c.adminPool.query("UPDATE person_compliance_profiles SET effective_at=clock_timestamp()+interval '1 day' WHERE person_id=$1",[c.manager.personId]);
   const invalid=await c.read();expect([200,404]).toContain(invalid.status);if(invalid.status===200)expect(invalid.body).toEqual(unavailable);
   expect((await c.save(created.body.id)).status).not.toBe(201);
   await c.adminPool.query("UPDATE person_compliance_profiles SET effective_at=clock_timestamp()-interval '1 day' WHERE person_id=$1",[c.manager.personId]);
   expect((await c.read()).body.state).toBe('AVAILABLE');
   await c.adminPool.query('UPDATE dialogue_messages SET rights_stopped=true WHERE id=$1',[created.body.id]);
   expect((await c.read()).body).toEqual(unavailable);expect((await c.save(created.body.id)).status).not.toBe(201);
   expect(await c.snap()).toEqual(snap);
 }finally{await c.cleanup()}
},90000);

it('top and RELEASEd child markers cannot be recovered until physical COMMIT; rollback and ACL leave no provenance',async()=>{
 const c=await origin(),client=new pg.Client({connectionString:process.env['DATABASE_URL']});
 try{
   await client.connect();const ctx=async()=>{await client.query('BEGIN');await client.query("SELECT app.set_identity_context($1,'SELF_IDENTITY')",[c.manager.accountId]);
     await client.query("SELECT app.set_family_context($1,$2,'FAMILY_MANAGEMENT')",[c.familyId,c.manager.personId]);};
   const direct=()=>client.query('SELECT * FROM app.record_first_goal_baseline($1,$2,$3,$4,$5)',[c.caseId,c.caseVersion,c.pfId,c.pfVersion,c.text]);
   const lookup=()=>client.query('SELECT * FROM app.first_goal_baseline_binding($1,$2,$3,NULL)',[c.caseId,c.pfId,c.pfVersion]);
   expect((await client.query("SELECT current_user AS role, current_setting('server_version_num') AS ver, has_table_privilege(current_user,'app.goal_baseline_message_intents','SELECT,INSERT,UPDATE,DELETE') AS direct, rolbypassrls OR rolsuper AS elevated FROM pg_roles WHERE rolname=current_user")).rows[0])
     .toEqual({role:'xiaoshuyin_app',ver:'180006',direct:false,elevated:false});
   const untouched=await c.snap();
   const audit=async (id:string) => (await c.adminPool.query(
     'SELECT family_id,actor_account_id,event_type,resource_type,resource_id,metadata FROM business_audit_events WHERE resource_id=$1',[id])).rows;
   await ctx();
   const oneStatement=await client.query(`WITH minted AS MATERIALIZED
     (SELECT id FROM app.record_first_goal_baseline($1,$2,$3,$4,$5))
     SELECT b.* FROM minted m CROSS JOIN LATERAL app.first_goal_baseline_binding($1,$3,$4,m.id) b`,
     [c.caseId,c.caseVersion,c.pfId,c.pfVersion,c.text]);
   expect(oneStatement.rows).toEqual([{disposition:'UNAVAILABLE',source_id:null}]);
   await client.query('ROLLBACK');
   await ctx();await direct();expect((await lookup()).rows[0]).toEqual({disposition:'UNAVAILABLE',source_id:null});
   const peer=new pg.Client({connectionString:process.env['DATABASE_URL']});await peer.connect();
   try{await peer.query('BEGIN');await peer.query("SELECT app.set_identity_context($1,'SELF_IDENTITY')",[c.manager.accountId]);
     await peer.query("SELECT app.set_family_context($1,$2,'FAMILY_MANAGEMENT')",[c.familyId,c.manager.personId]);
     expect((await peer.query('SELECT * FROM app.first_goal_baseline_binding($1,$2,$3,NULL)',[c.caseId,c.pfId,c.pfVersion])).rows[0].disposition).toBe('UNAVAILABLE');
     await peer.query('ROLLBACK');
   }finally{await peer.end();}
   await client.query('ROLLBACK');expect((await c.read()).body).toEqual(unavailable);
   expect(await c.snap()).toEqual(untouched);
   await ctx();await client.query('SAVEPOINT child');const created=(await direct()).rows[0];await client.query('RELEASE SAVEPOINT child');
   expect((await lookup()).rows[0].disposition).toBe('UNAVAILABLE');
   expect(await audit(created.id)).toEqual([]);
   await client.query('COMMIT');
   expect(await audit(created.id)).toEqual([{family_id:c.familyId,actor_account_id:c.manager.accountId,
     event_type:'MESSAGE_RECORDED',resource_type:'DIALOGUE_MESSAGE',resource_id:created.id,metadata:{}}]);
   expect(await c.snap()).toEqual({...untouched,messages:untouched.messages+1,markers:untouched.markers+1,audits:untouched.audits+1});
   expect((await c.read()).body).toMatchObject({state:'AVAILABLE',messageId:created.id});
   await ctx();await direct();expect((await lookup()).rows[0].disposition).toBe('UNAVAILABLE');
   await client.query('ROLLBACK');expect((await c.read()).body.messageId).toBe(created.id);
   expect(await audit(created.id)).toHaveLength(1);
   expect(await c.snap()).toEqual({...untouched,messages:untouched.messages+1,markers:untouched.markers+1,audits:untouched.audits+1});
 }finally{await client.end();await c.cleanup()}
},90000);

it('same-household non-manager and missing or inapplicable processing authority do not reveal or adopt an original',async()=>{
  const c=await origin();
  try {
    const marker=await c.post(); expect(marker.status).toBe(201);
    const peer=await login(c.app,randomUUID());
    await c.adminPool.query('INSERT INTO family_members(family_id,person_id) VALUES($1,$2)',[c.familyId,peer.personId]);
    const wrong=await c.read(peer.token);
    expect(wrong.status).toBe(404);expect(JSON.stringify(wrong.body)).not.toContain(marker.body.id);
    const blocked=await c.save(marker.body.id,peer.token);expect(blocked.status).not.toBe(201);
    for (const [sql,undo] of [
      ["UPDATE cases SET status='SAFETY_HOLD' WHERE id=$1","UPDATE cases SET status='OPEN' WHERE id=$1"],
      ["UPDATE cases SET is_primary=false WHERE id=$1","UPDATE cases SET is_primary=true WHERE id=$1"],
      ["UPDATE problem_formulations SET review_state='NEEDS_REVIEW' WHERE case_id=$1","UPDATE problem_formulations SET review_state='CURRENT' WHERE case_id=$1"],
    ]) {
      await c.adminPool.query(sql,[c.caseId]); const before=await c.snap();
      expect((await c.read()).body).toEqual(unavailable);
      expect((await c.save(marker.body.id)).status).not.toBe(201);
      expect(await c.snap()).toEqual(before);
      await c.adminPool.query(undo,[c.caseId]);
    }
    expect((await c.read()).body.messageId).toBe(marker.body.id);
    // Real independent source row-lock contention cannot turn a database
    // error into a positive or an apparently empty receipt.
    const holder=await c.adminPool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM dialogue_messages WHERE id=$1 FOR UPDATE',[marker.body.id]);
      const busy=await c.read();
      expect(busy.status).toBeGreaterThanOrEqual(400);
      expect(JSON.stringify(busy.body)).not.toContain(marker.body.id);
      expect(JSON.stringify(busy.body)).not.toContain(c.text);
    }finally{await holder.query('ROLLBACK');holder.release();}
    const form=await createConsentRequest(c.app,c.token,randomUUID()); expect(form.statusCode).toBe(201);
    const grant=await grantConsent(c.app,c.token,randomUUID(),form.json().requestId);expect(grant.statusCode).toBe(201);
    // Install this actually issued grant in the synthetic F's source set, then
    // revoke through the ordinary command. No fixture authority enters the API.
    await c.adminPool.query('UPDATE problem_formulations SET dependency_refs=dependency_refs || $2::jsonb WHERE id=$1',
      [c.pfId,JSON.stringify([{type:'CONSENT',id:grant.json().id,version:grant.json().version}])]);
    expect((await c.read()).body.messageId).toBe(marker.body.id);
    expect((await revokeConsent(c.app,c.token,randomUUID(),grant.json().id)).statusCode).toBe(200);
    const before=await c.snap();
    expect((await c.read()).body).toEqual(unavailable);
    expect((await c.post()).status).toBe(409);
    expect((await c.save(marker.body.id)).status).not.toBe(201);expect(await c.snap()).toEqual(before);
  }finally{await c.cleanup()}
},90000);

it('F package binding must authorize recording, replay, original reading and selected SAVE',async()=>{
  const c=await origin();
  try {
    const pkg=c.formulation.dependencyRefs.find((d:{type:string})=>d.type==='PACKAGE');
    expect(pkg?.key).toBe('DIGITAL_USE');
    const generic=await c.post({content:'ordinary context for package parity'});
    expect(generic.status).toBe(201);
    const {rows:[row]}=await c.adminPool.query("DELETE FROM scene_node_states WHERE case_id=$1 AND node_code='A1001' RETURNING *",[c.caseId]);
    expect(row?.scene_package_version).toBe(pkg.version);
    const before=await c.snap();
    expect((await c.save(generic.body.id)).status).toBe(409);
    expect((await c.post()).status).toBe(409);
    expect(await c.snap()).toEqual(before);
    await c.adminPool.query('INSERT INTO scene_node_states SELECT * FROM jsonb_populate_record(NULL::scene_node_states,$1::jsonb)',[JSON.stringify(row)]);
    const key=randomUUID(),record=await c.post(c.payload,key);
    expect(record.status).toBe(201);
    expect((await c.read()).body.messageId).toBe(record.body.id);
    for (const version of ['different-invalid-package',null]) {
      await c.adminPool.query("DELETE FROM scene_node_states WHERE case_id=$1 AND node_code='A1001'",[c.caseId]);
      if(version!==null) await c.adminPool.query('INSERT INTO scene_node_states SELECT * FROM jsonb_populate_record(NULL::scene_node_states,$1::jsonb)',[JSON.stringify({...row,scene_package_version:version})]);
      const stopped=await c.snap();
      expect((await c.read()).body).toEqual(unavailable);
      expect((await c.post(c.payload,key)).status).toBe(409);
      expect((await c.save(record.body.id)).status).toBe(409);
      expect(await c.snap()).toEqual(stopped);
    }
    await c.adminPool.query('INSERT INTO scene_node_states SELECT * FROM jsonb_populate_record(NULL::scene_node_states,$1::jsonb)',[JSON.stringify(row)]);
    expect((await c.read()).body.messageId).toBe(record.body.id);
    expect((await c.save(record.body.id)).status).toBe(201);
  }finally{await c.cleanup()}
},90000);

it('each actual processing subject, including the valid minor target, must have effective age authority now',async()=>{
  const c=await origin();
  try {
    const {rows:[profile]}=await c.adminPool.query('SELECT age_band,effective_at,effective_at<=clock_timestamp() AS effective FROM person_compliance_profiles WHERE person_id=$1',[c.targetPersonId]);
    expect(profile).toMatchObject({age_band:'MINOR_14_17',effective:true});
    const future=()=>c.adminPool.query("UPDATE person_compliance_profiles SET effective_at=clock_timestamp()+interval '1 day' WHERE person_id=$1",[c.targetPersonId]);
    const restore=()=>c.adminPool.query('UPDATE person_compliance_profiles SET effective_at=$2 WHERE person_id=$1',[c.targetPersonId,profile.effective_at]);
    await future();const before=await c.snap();
    expect((await c.post()).status).toBe(409);
    expect(await c.snap()).toEqual(before);
    await restore();
    const key=randomUUID(),record=await c.post(c.payload,key);
    expect(record.status).toBe(201);expect((await c.read()).body.messageId).toBe(record.body.id);
    await future();const stopped=await c.snap();
    expect((await c.read()).body).toEqual(unavailable);
    expect((await c.post(c.payload,key)).status).toBe(409);
    expect((await c.save(record.body.id)).status).toBe(409);
    expect(await c.snap()).toEqual(stopped);
    await restore();expect((await c.read()).body.messageId).toBe(record.body.id);
    expect((await c.save(record.body.id)).status).toBe(201);
  }finally{await c.cleanup()}
},90000);

it('RR5 explicit withdrawn last protection becomes the actual current draft across cold login; a genuinely completed successor alone may confirm',async()=>{
 const c=await origin(true,'本周早晨我先听完再回应三次，希望下一周增加这样的回应');
 try {
  const raw=await c.post();expect(raw.status).toBe(201);
  let token=c.token,version=c.caseVersion;
  const req=(body:unknown,v=version,key=randomUUID())=>c.req('POST',c.casePath+'/goals',token,body,{'If-Match':'"case-v'+v+'"','Idempotency-Key':key});
  const read=()=>c.req('GET',c.casePath+'/goals/current',token);
  const target='本人白天先听完再回应，不要求孩子改变睡觉或联系安排';
  const condition='只在原本约定的早晨交谈，不影响原有安排';
  const source={type:'DIALOGUE_MESSAGE',id:raw.body.id};
  const ready={statementVersion:'PERSONAL_GOAL_V3',adoption:'ADOPTED',intent:'OBSERVABLE_CHANGE',observableChange:target,reduction:'NO',protections:{
   sleep:{kind:'PROVIDED',index:0,condition,caregiverAction:'本人只在约定早晨沟通',observation:'本人核对原作息是否保持'},
   necessaryLearningOrContact:{kind:'NOT_APPLICABLE',reason:'只记录成人自己的回应，不改变学习或联系安排'},
   familyConflict:{kind:'NOT_APPLICABLE',reason:'不要求别人参与新协商，只核对本人一次既有回应'}}};
  const realityChange={definition:{who:'SELF',context:'早晨',event:'我先听完再回应',recognizer:'对方停止说话后本人开始回应'},
      measurement:{kind:'EVENT_COUNT',countUnit:'TIMES',episodeStart:'本人听完对方的话才开始回应',episodeEnd:'此次回应结束'},
      baseline:{ref:source,recordedAt:raw.body.recordedAt,reportWindow:'本周',reportClause:quoteSpan(c.text,'本周早晨我先听完再回应三次'),
        windowSpan:quoteSpan(c.text,'本周'),contextSpan:quoteSpan(c.text,'早晨'),eventSpan:quoteSpan(c.text,'我先听完再回应'),valueSpan:quoteSpan(c.text,'三次'),value:3},comparison:{direction:'INCREASE'}};
  Object.assign(ready,{realityChange});
  const base={operation:'SAVE',problemFormulationId:c.pfId,problemFormulationVersion:c.pfVersion,baselineRefs:[{type:'DIALOGUE_MESSAGE',id:raw.body.id}],
    targetDescription:target,observationMethod:'本人约定时间后核对一条记录',observationWindow:'下一周',
    protectiveConditions:[condition],parentActions:['本人先听完再回应'],reviewPoint:'下周本人回看',dependencyRefs:[...c.formulation.dependencyRefs,{type:'EVIDENCE',evidence:source}],participantResponsibilities:[]};
  const v1=await req({...base,clarification:ready});expect(v1.status,JSON.stringify(v1.body)).toBe(201);version=v1.body.caseVersion;
  expect((await read()).body.confirm.decision).toBe('ALLOWED');
  const old= (await c.adminPool.query('SELECT target_description,protective_conditions,clarification,observation_method,parent_actions FROM goals WHERE goal_id=$1 AND version=1',[v1.body.goalId])).rows[0];
  const previousVersion=version, key=randomUUID();
  const withdrawn={...base,protectiveConditions:[],clarification:{...ready,adoption:'DRAFT',protections:{...ready.protections,sleep:{kind:'UNKNOWN'}}}};
  const v2=await req(withdrawn,version,key);expect(v2.status,JSON.stringify(v2.body)).toBe(201);version=v2.body.caseVersion;
  expect(v2.body).toMatchObject({goalVersion:2,confirmationState:'UNCONFIRMED',phase:'GOALS'});
  expect((await req({operation:'CONFIRM',goalId:v1.body.goalId,goalVersion:1})).status).toBe(409);
  expect((await c.req('POST','/api/v1/auth/logout',token)).status).toBe(204);
  const fresh=await c.req('POST','/api/v1/auth/wechat',undefined,{code:issueCode(c.subject)});expect(fresh.status).toBe(200);token=fresh.body.sessionToken;
  const cold=await read();expect(cold.status).toBe(200);expect(cold.body.goal.content.value).toMatchObject({protectiveConditions:[],clarification:withdrawn.clarification,parentActions:base.parentActions});
  expect(cold.body.confirm).toEqual({decision:'BLOCKED'});expect(cold.body.save.decision).toBe('ALLOWED');expect(cold.body.goal.goalVersion).toBe(2);expect(cold.body.caseVersion).toBe(version);
  expect((await req(withdrawn,previousVersion,key)).body).toEqual(v2.body);
  expect((await req({operation:'CONFIRM',goalId:v2.body.goalId,goalVersion:2})).status).toBe(409);
  const {withRlsTransaction}=await import('../../apps/server/api/src/db/tx.js');
  const pool=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await expect(withRlsTransaction(pool,{familyId:c.familyId,accountId:c.manager.accountId,personId:c.manager.personId,purpose:'FAMILY_MANAGEMENT'},tx=>tx.query('SELECT app.confirm_goal_transition($1,$2,$3,$4,$5)',[c.caseId,version,v2.body.goalId,2,c.manager.personId]))).rejects.toMatchObject({code:'23514',message:'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID'});
  }finally{await pool.end();}
  const invalidLegacy=await req({...base,protectiveConditions:[]});expect(invalidLegacy.status,JSON.stringify(invalidLegacy.body)).toBe(422);
  expect((await read()).body.caseVersion).toBe(version);
  const v3=await req({...base,protectiveConditions:[],clarification:{}});expect(v3.status,JSON.stringify(v3.body)).toBe(201);version=v3.body.caseVersion;
  expect((await read()).body.goal.content.value.clarification).toEqual({});expect((await read()).body.confirm).toEqual({decision:'BLOCKED'});
  const v4=await req({...base,clarification:ready});expect(v4.status,JSON.stringify(v4.body)).toBe(201);version=v4.body.caseVersion;
  expect((await read()).body.confirm.decision).toBe('ALLOWED');const command={operation:'CONFIRM',goalId:v4.body.goalId,goalVersion:4},confirmKey=randomUUID();
  const done=await req(command,version,confirmKey);expect(done.status,JSON.stringify(done.body)).toBe(200);expect(done.body.phase).toBe('PLANNING');
  expect((await req(command,version,confirmKey)).body).toEqual(done.body);
  expect((await c.adminPool.query('SELECT target_description,protective_conditions,clarification,observation_method,parent_actions FROM goals WHERE goal_id=$1 AND version=1',[v1.body.goalId])).rows[0]).toEqual(old);
  expect((await c.adminPool.query('SELECT version,lifecycle_status,confirmation_state,protective_conditions FROM goals WHERE case_id=$1 ORDER BY version',[c.caseId])).rows).toEqual([
    {version:1,lifecycle_status:'SUPERSEDED',confirmation_state:'UNCONFIRMED',protective_conditions:[condition]},
    {version:2,lifecycle_status:'SUPERSEDED',confirmation_state:'UNCONFIRMED',protective_conditions:[]},
    {version:3,lifecycle_status:'SUPERSEDED',confirmation_state:'UNCONFIRMED',protective_conditions:[]},
    {version:4,lifecycle_status:'ACTIVE',confirmation_state:'CONFIRMED',protective_conditions:[condition]}]);
 }finally{await c.cleanup();}
},90000);

it('M1 003 records an explicit observation once without saving a Goal; current receipt, rights and replacement remain exact', async () => {
  const c = await origin();
  try {
    const initial = await c.post();
    expect(initial.status).toBe(201);
    const draft = await c.save(initial.body.id);
    expect(draft.status, JSON.stringify(draft.body)).toBe(201);
    const { caseVersion, goalId, goalVersion } = draft.body;
    const content = '  这个星期，我和孩子有三晚在睡前为手机起了争执。\n我想先改变自己的回应。 ';
    const body = { mode: 'CURRENT_GOAL_OBSERVATION', expectedCaseVersion: caseVersion,
      formulationId: c.pfId, formulationVersion: c.pfVersion, goalId, goalVersion, content,
      selection: { action: 'RECORD_IF_NONE' } };
    const url = c.casePath + '/messages';
    const tag = '"case-v' + caseVersion + '"';
    const post = (p: unknown, key: string, token = c.token, ifMatch: string | null = tag) =>
      c.req('POST', url, token, p, { 'Idempotency-Key': key, ...(ifMatch === null ? {} : { 'If-Match': ifMatch }) });
    const view = (kind: 'PENDING'|'ADOPTED', token: string) => c.req('GET',
      c.casePath + '/goals/current?observationForGoalId=' + goalId + '&observationForGoalVersion=' + goalVersion + '&observationKind=' + kind, token);
    const before = await c.snap();
    for (const h of [null, '7', 'W/' + tag, tag + ', ' + tag, '"case-v' + (caseVersion + 1) + '"']) {
      expect((await post(body, randomUUID(), c.token, h)).status).toBe(422);
    }
    expect((await post({...body,goalVersion:goalVersion+1},randomUUID())).status).toBe(409);
    const outsider=await login(c.app, randomUUID());
    expect((await createFamily(c.app, outsider.token, randomUUID())).statusCode).toBe(201);
    expect((await post(body, randomUUID(), outsider.token)).status).toBe(404);
    expect(await c.snap()).toEqual(before);

    const key = randomUUID();
    const write = await post(body, key);
    expect(write.status, JSON.stringify(write.body)).toBe(201);
    expect(Object.keys(write.body).sort()).toEqual(['caseId','id','recordedAt']);
    expect(write.body.caseId).toBe(c.caseId);
    const row = (await c.adminPool.query(
      'SELECT m.content,m.case_id,m.family_id,m.actor_account_id,m.source_person_id,m.recorded_at, a.event_type,a.resource_type,a.metadata FROM dialogue_messages m JOIN business_audit_events a ON a.resource_id=m.id AND a.family_id=m.family_id AND a.actor_account_id=m.actor_account_id WHERE m.id=$1', [write.body.id]
    )).rows;
    expect(row).toEqual([{content,case_id:c.caseId,family_id:c.familyId,actor_account_id:c.manager.accountId,source_person_id:c.manager.personId,
      recorded_at:new Date(write.body.recordedAt),event_type:'MESSAGE_RECORDED',resource_type:'DIALOGUE_MESSAGE',metadata:{}}]);
    const after = {...before,messages:before.messages+1,audits:before.audits+1,commands:before.commands+1};
    expect(await c.snap()).toEqual(after);
    expect((await c.read()).body).toEqual({state:'UNAVAILABLE'});
    expect((await post(body,key)).body).toEqual(write.body);
    expect((await post({...body,content:content+'改'},key)).status).toBe(409);
    expect((await post(body,randomUUID())).status).toBe(409);
    expect((await view('ADOPTED',c.token)).body.ownCurrentObservation).toEqual({state:'UNAVAILABLE'});
    expect(await c.snap()).toEqual(after);

    expect((await c.req('POST','/api/v1/auth/logout',c.token)).status).toBe(204);
    expect((await post(body,key)).status).toBe(401);
    const token=(await c.req('POST','/api/v1/auth/wechat',undefined,{code:issueCode(c.subject)})).body.sessionToken;
    const pending=(await view('PENDING',token)).body.ownCurrentObservation;
    expect(pending).toMatchObject({state:'AVAILABLE',kind:'PENDING',messageId:write.body.id,recordedAt:write.body.recordedAt,content,caseVersion,goalVersion});
    expect((await post(body,key,token)).body).toEqual(write.body);
    const second={...body,content:'上一次我把周二记在周三，这次按自己的记录重新说明。',selection:{action:'REPLACE_PENDING',expectedSelectionToken:pending.proof.selectionToken}};
    const changed=await post(second,randomUUID(),token);
    expect(changed.status,JSON.stringify(changed.body)).toBe(201);
    expect(changed.body.id).not.toBe(write.body.id);
    expect((await post(body,key,token)).status).toBe(409);
    expect((await post(second,randomUUID(),token)).status).toBe(409);
    expect((await view('PENDING',token)).body.ownCurrentObservation).toMatchObject({content:second.content,messageId:changed.body.id});
    expect(await c.snap()).toEqual({...after,messages:after.messages+1,audits:after.audits+1,commands:after.commands+1});
  } finally { await c.cleanup(); }
},90000);

it('M1 003 commits the original, unique MESSAGE_RECORDED, pending link and minimal receipt together, leaving the seen draft unchanged', async () => {
  const c = await origin();
  try {
    const initial = await c.post();
    expect(initial.status).toBe(201);
    const draft = await c.save(initial.body.id);
    expect(draft.status).toBe(201);
    const { caseVersion, goalId, goalVersion } = draft.body;
    const key = randomUUID(), body = { mode:'CURRENT_GOAL_OBSERVATION', expectedCaseVersion:caseVersion,
      formulationId:c.pfId, formulationVersion:c.pfVersion, goalId, goalVersion,
      selection:{action:'RECORD_IF_NONE'}, content:' 周末有两天是在晚饭后商量的。 ' };
    const headers = {'Idempotency-Key':key,'If-Match':'"case-v'+caseVersion+'"'};
    const post = (b:unknown=body) => c.req('POST', c.casePath+'/messages', c.token, b, headers);
    const actualGoal = async () => (await c.adminPool.query(
      'SELECT to_jsonb(g) AS saved, c.version, c.phase FROM goals g JOIN cases c ON c.id=g.case_id WHERE g.goal_id=$1 AND g.version=$2',[goalId,goalVersion])).rows;
    const oldGoal=await actualGoal(), previous=await c.snap();
    const created=await post();
    expect(created.status,JSON.stringify(created.body)).toBe(201);
    expect(Object.keys(created.body).sort()).toEqual(['caseId','id','recordedAt']);
    expect(created.headers.get('cache-control')).toBe('no-store');
    expect((await post()).body).toEqual(created.body);
    expect((await post({...body,content:'另一次陈述'})).status).toBe(409);
    expect(await actualGoal()).toEqual(oldGoal);
    const evidence=await c.adminPool.query(`SELECT (m.xmin=a.xmin AND a.xmin=s.xmin AND s.xmin=l.xmin AND l.xmin=k.xmin) AS one_write,
      m.content, (m.recorded_at=s.recorded_at) AS precise_time, s.account_id, s.person_id, s.formulation_id, s.formulation_version,
      a.event_type,a.metadata,l.kind,l.current_selection, k.response_status, k.response_body
      FROM dialogue_messages m JOIN app.goal_observation_sources s ON s.source_id=m.id AND s.family_id=m.family_id AND s.case_id=m.case_id
      JOIN business_audit_events a ON a.id=s.audit_id AND a.resource_id=m.id AND a.family_id=m.family_id AND a.actor_account_id=m.actor_account_id
      JOIN app.goal_observation_selections l ON l.source_id=m.id AND l.goal_row_id=s.goal_row_id
      JOIN goals g ON g.id=l.goal_row_id AND g.goal_id=$2 AND g.version=$3
      JOIN idempotency_keys k ON k.actor_account_id=s.account_id AND k.command_type='CASE_MESSAGE_CREATE' AND k.response_body->>'id'=m.id::text
      WHERE m.id=$1`,[created.body.id,goalId,goalVersion]);
    expect(evidence.rows).toEqual([{one_write:true,content:body.content,precise_time:true,account_id:c.manager.accountId,
      person_id:c.manager.personId,formulation_id:c.pfId,formulation_version:c.pfVersion,event_type:'MESSAGE_RECORDED',metadata:{},
      kind:'PENDING',current_selection:true,response_status:201,response_body:created.body}]);
    expect(await c.snap()).toEqual({...previous,messages:previous.messages+1,audits:previous.audits+1,commands:previous.commands+1});
  } finally { await c.cleanup(); }
},90000);

it('M1 003 keeps live session authority through the receipt write; racing real logout serializes and rejects the old replay', async () => {
  const c = await origin(), holder = await c.adminPool.connect();
  let write:ReturnType<typeof c.req>|undefined, logout:ReturnType<typeof c.req>|undefined;
  try {
    const raw=await c.post();
    expect(raw.status).toBe(201);
    const draft=await c.save(raw.body.id);
    expect(draft.status).toBe(201);
    const {caseVersion,goalId,goalVersion}=draft.body;
    const key=randomUUID(), body={mode:'CURRENT_GOAL_OBSERVATION',expectedCaseVersion:caseVersion,formulationId:c.pfId,
      formulationVersion:c.pfVersion,goalId,goalVersion,content:'昨晚谈安排前我先问了一句。',selection:{action:'RECORD_IF_NONE'}};
    const post=(token=c.token)=>c.req('POST',c.casePath+'/messages',token,body,{'Idempotency-Key':key,'If-Match':'"case-v'+caseVersion+'"'});
    const before=await c.snap();
    // The fixture takes a lock only. It creates no session, raw source,
    // permission or receipt, and does not edit a single application row.
    const blocker=(await holder.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    const blocked = async (owner:number, queryLike:string) => {
      for(let i=0;i<200;i++){
        const {rows}=await c.adminPool.query(`SELECT pid FROM pg_stat_activity
          WHERE datname=current_database() AND usename='xiaoshuyin_app' AND wait_event_type='Lock'
          AND $1=ANY(pg_blocking_pids(pid)) AND query ILIKE $2`,[owner,queryLike]);
        if(rows.length===1)return rows[0].pid as number;
        await new Promise(resolve=>setTimeout(resolve,20));
      }
      throw Error('Expected isolated transaction did not reach its database lock');
    };
    await holder.query('BEGIN');
    await holder.query('LOCK TABLE idempotency_keys IN SHARE MODE');
    write=post();
    const recorder=await blocked(blocker,'%INSERT INTO idempotency_keys%');
    expect(await c.snap()).toEqual(before); // Raw, audit and selection have not been released.
    logout=c.req('POST','/api/v1/auth/logout',c.token);
    await blocked(recorder,'%UPDATE accounts%');
    await holder.query('ROLLBACK');
    const created=await write;
    expect(created.status,JSON.stringify(created.body)).toBe(201);
    expect((await logout).status).toBe(204);
    expect((await post()).status).toBe(401);
    const after={...before,messages:before.messages+1,audits:before.audits+1,commands:before.commands+1};
    expect(await c.snap()).toEqual(after);
    const cold = await c.req('POST','/api/v1/auth/wechat',undefined,{code:issueCode(c.subject)});
    expect(cold.status).toBe(200);
    expect(await post(cold.body.sessionToken)).toMatchObject({status:201,body:created.body});
    expect(await c.snap()).toEqual(after);
  } finally {
    await holder.query('ROLLBACK'); holder.release();
    await Promise.allSettled([write,logout]); await c.cleanup();
  }
},90000);
