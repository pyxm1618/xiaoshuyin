// M1.4: fresh ordinary PostgreSQL, real authenticated HTTP, same parent and current formulation.
import { buildIntakeFixtureApp, readIntakePublicationRef } from '../support/intake-publication.js';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { recordDialogueMessage } from '../../packages/domain/src/internal/message-writer.js';
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import { signToken } from '../../apps/server/api/src/auth/session-token.js';
import {
  auth,
  commandHeaders,
  createConsentRequest,
  createFamily,
  createMember,
  grantConsent,
  loginWithLabel,
  revokeConsent,
} from '../setup/api.js';
import { candidateSession, confirmerDecision, startBinding } from '../setup/identity-binding.js';
import { acceptInvite, createCase, invite, withdrawParticipation } from '../setup/participation.js';
import { createGoalResponsibilityTestDatabase } from '../setup/goal-responsibility-database.js';

const TEST_SESSION_SECRET = randomBytes(32).toString("hex");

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

async function buildGoalTestApp() {
  process.env['SESSION_SECRET'] = TEST_SESSION_SECRET;
  const app = await buildIntakeFixtureApp();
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

  const manager = await loginWithLabel(app, `cgr-mgr-${label}`);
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
      manager,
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
    manager,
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


const protections=['保障睡眠','必要学习联系可用','发生争执先暂停'];
const clarificationProtections=Object.fromEntries(['sleep','necessaryLearningOrContact','familyConflict'].map((name,index)=>[name,{kind:'PROVIDED',index,condition:protections[index],caregiverAction:['我先停止睡前催促','我让必要联系正常使用','我先暂停争执'][index],observation:['记录真实入睡时间','记录必要联系是否延误','记录双方停止争执'][index]}]));
const actualSource='这周睡前争执三次，希望下一周少争执；我会睡前商量计划，记录实际争执次数';
const slice=(source:string,q:string,start=0)=>{const at=[...source].join('').indexOf(q,start); if(at<0)throw new Error('Missing fixture quote');return {start:[...source.slice(0,at)].length,end:[...source.slice(0,at+q.length)].length};};
function observation(source:string,receipt:{id:string;recordedAt:string},kind='ADOPTED'){
  return {statementVersion:'PERSONAL_GOAL_V3',adoption:kind,reduction:'NO',originalExpectation:'让孩子更听话',protections:clarificationProtections,
    realityChange:{definition:{who:'SELF_AND_TARGET',context:'睡前',event:'争执',recognizer:'双方提高音量打断对方'},
      measurement:{kind:'EVENT_COUNT',countUnit:'TIMES',episodeStart:'双方提高音量打断对方',episodeEnd:'恢复正常交流'},
      baseline:{ref:{type:'DIALOGUE_MESSAGE',id:receipt.id},recordedAt:receipt.recordedAt,reportWindow:'这周',reportClause:slice(source,'这周睡前争执三次'),windowSpan:slice(source,'这周'),contextSpan:slice(source,'睡前'),eventSpan:slice(source,'争执'),valueSpan:slice(source,'三次'),value:3},
      comparison:{direction:'DECREASE'},provenance:{observationMethod:{kind:'PRIOR_OWN_SOURCE',span:slice(source,'记录实际争执次数')},parentAction:{kind:'PRIOR_OWN_SOURCE',span:slice(source,'我会睡前商量计划')},event:{kind:'PRIOR_OWN_SOURCE',span:slice(source,'争执')},reportWindow:{kind:'PRIOR_OWN_SOURCE',span:slice(source,'这周')},context:{kind:'PRIOR_OWN_SOURCE',span:slice(source,'睡前')},recognizer:{kind:'THIS_SAVE'}}}};
}
const typedExamples={
 OCCURRENCE:{source:'昨晚饭后一起商量第二天安排未发生',window:'昨晚',context:'饭后',event:'一起商量第二天安排',recognizer:'双方把商量确定的一件安排写到纸上',unit:'未发生',value:false,measurement:{kind:'OCCURRENCE'},comparison:{direction:'BECOME_PRESENT'}},
 TIME_OF_DAY:{source:'本周睡前关灯22:30',window:'本周',context:'睡前',event:'关灯',recognizer:'本人看到卧室主灯关闭的本地时间',unit:'22:30',value:1350,measurement:{kind:'TIME_OF_DAY',clockOriginMinute:720},comparison:{direction:'EARLIER'}},
 DURATION:{source:'昨天晚饭后交谈25分钟',window:'昨天',context:'晚饭后',event:'交谈',recognizer:'本人记录双方开始与结束商量的时刻',unit:'25分钟',value:25,measurement:{kind:'DURATION',unit:'MINUTE',episodeStart:'开始商量',episodeEnd:'结束商量'},comparison:{direction:'DECREASE'}},
} as const;
function typedObservation(k:keyof typeof typedExamples,receipt:{id:string;recordedAt:string}){
 const t=typedExamples[k],raw=t.source;
 return {statementVersion:'PERSONAL_GOAL_V3',adoption:'ADOPTED',reduction:'NO',protections:clarificationProtections,
   realityChange:{definition:{who:'SELF',event:t.event,context:t.context,recognizer:t.recognizer},measurement:t.measurement,
     baseline:{ref:{type:'DIALOGUE_MESSAGE',id:receipt.id},recordedAt:receipt.recordedAt,reportWindow:t.window,reportClause:slice(raw,raw),
       windowSpan:slice(raw,t.window),contextSpan:slice(raw,t.context),eventSpan:slice(raw,t.event),valueSpan:slice(raw,t.unit),value:t.value},comparison:t.comparison}};
}
const rawTargets=['让孩子听话','让孩子更听话','我希望孩子能听话'];
async function runCase(which:'OLD'|'V3'|'WRONG_SOURCE'|'SQL_POSITIVE'|'BLANK'|'STOPPED'|'CONSENT_REVOKED'|keyof typeof typedExamples){
 const ctx=await setupDigitalUseConfirmedFormulationScenario();
 const pool=new pg.Pool({connectionString:process.env.DATABASE_URL});
 try {
   const {app,casePath,caseId,manager,formulation,pfId,pfVersion}=ctx;let v=ctx.caseVersion;
   const url=await app.listen({host:'127.0.0.1',port:0});
   const req=async(path:string,body?:unknown,ver?:number,key?:string)=>{
      const headers:Record<string,string>={authorization:'Bearer '+manager.token};
      if(body){headers['Idempotency-Key']=key??randomBytes(16).toString('hex');headers['Content-Type']='application/json';}
      if(ver!==undefined)headers['If-Match']='"case-v'+ver+'"';
      const res=await fetch(url+casePath+path,{method:body?'POST':'GET',headers,...(body?{body:JSON.stringify(body)}:{})});
      return {status:res.status,body:await res.json() as any};
   };
   const typed=which in typedExamples?typedExamples[which as keyof typeof typedExamples]:null;
   const source=which==='OLD'||which==='WRONG_SOURCE'?'这周有三天在晚上十点以后还在用手机。':typed?.source??actualSource;
   const first=await req('/messages',{mode:'FIRST_GOAL_BASELINE',expectedCaseVersion:v,formulationId:pfId,formulationVersion:pfVersion,content:source});
   expect(first.status,JSON.stringify(first.body)).toBe(201);
   const original=await req('/messages/first-goal-baseline-receipt');
   expect(original.body).toMatchObject({state:'AVAILABLE',messageId:first.body.id,content:source});
   const ref={type:'DIALOGUE_MESSAGE',id:first.body.id};
   let consentId:string|null=null;
   if(which==='CONSENT_REVOKED'){const request=await createConsentRequest(app,manager.token,'m1-consent-'+randomUUID());expect(request.statusCode,request.body).toBe(201);const granted=await grantConsent(app,manager.token,'m1-consent-grant-'+randomUUID(),request.json().requestId);expect(granted.statusCode,granted.body).toBe(201);consentId=granted.json().id as string;}
   const base={operation:'SAVE',problemFormulationId:pfId,problemFormulationVersion:pfVersion,baselineRefs:[ref],
      targetDescription:typed?'本人要改变具体事件：'+typed.event:'不再只要求孩子听话，减少真实睡前争执',observationMethod:typed?'按已选口径实际记录'+typed.event:'记录实际争执次数',observationWindow:'下一周',protectiveConditions:protections,parentActions:['我会睡前商量计划'],reviewPoint:'周日',
      dependencyRefs:[...formulation.dependencyRefs,{type:'EVIDENCE',evidence:ref},...(consentId?[{type:'CONSENT',id:consentId,version:1}]:[])],participantResponsibilities:[]};
   const db=async(goalId:string,version:number)=> (await ctx.adminPool.query('SELECT g.target_description,g.clarification,g.confirmation_state,c.phase FROM goals g JOIN cases c ON c.id=g.case_id WHERE g.goal_id=$1 AND g.version=$2',[goalId,version])).rows[0];
   const direct=(id:string,gv:number,cv:number)=>withRlsTransaction(pool,{familyId:ctx.familyId,accountId:manager.accountId,personId:manager.personId,purpose:'FAMILY_MANAGEMENT'},
      tx=>tx.query('SELECT app.confirm_goal_transition($1,$2,$3,$4,$5)',[caseId,cv,id,gv,manager.personId]));
   if(which==='OLD'){
      for(const raw of rawTargets){
        const saved=await req('/goals',{...base,targetDescription:raw,observationMethod:'看他是否服从',parentActions:['要求他服从'],clarification:{statementVersion:'PERSONAL_GOAL_V2',intent:'OBSERVABLE_CHANGE',reduction:'NO',observableChange:raw,protections:clarificationProtections}},v);
        expect(saved.status,JSON.stringify(saved.body)).toBe(201);v=saved.body.caseVersion;
        expect((await req('/goals/current')).body.confirm.decision).toBe('BLOCKED');
        expect((await req('/goals',{operation:'CONFIRM',goalId:saved.body.goalId,goalVersion:saved.body.goalVersion},v)).status).toBe(409);
        await expect(direct(saved.body.goalId,saved.body.goalVersion,v)).rejects.toMatchObject({code:'23514',message:'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID'});
        expect(await db(saved.body.goalId,saved.body.goalVersion)).toMatchObject({target_description:raw,confirmation_state:'UNCONFIRMED',phase:'GOALS'});
      }
      return;
   }
   if(which==='BLANK'){
      const saved=await req('/goals',{...base,observationMethod:'',observationWindow:'',parentActions:[],reviewPoint:'',protectiveConditions:[],clarification:{statementVersion:'PERSONAL_GOAL_V3',adoption:'DRAFT'}},v);
      expect(saved.status,JSON.stringify(saved.body)).toBe(201);v=saved.body.caseVersion;
      const view=await req('/goals/current');
      expect(view.status,JSON.stringify(view.body)).toBe(200);
      expect(view.body.goal.content.value).toMatchObject({observationMethod:'',observationWindow:'',parentActions:[],reviewPoint:'',clarification:{statementVersion:'PERSONAL_GOAL_V3',adoption:'DRAFT'}});
      expect(view.body.confirm.decision).toBe('BLOCKED');
      return;
   }
   const candidate=typed?typedObservation(which as keyof typeof typedExamples,first.body):observation(actualSource,first.body);
   const saved=await req('/goals',{...base,clarification:candidate},v,'V3-source-first-'+which);
   if(which==='WRONG_SOURCE'){
      expect(saved.status,JSON.stringify(saved.body)).toBe(409);
      expect((await req('/goals/current')).body.goal.state).toBe('ABSENT');
      return;
   }
   expect(saved.status,JSON.stringify(saved.body)).toBe(201);v=saved.body.caseVersion;
   const replay=await req('/goals',{...base,clarification:candidate},ctx.caseVersion,'V3-source-first-'+which);
   expect(replay.status,JSON.stringify(replay.body)).toBe(201);expect(replay.body).toEqual(saved.body);
   const view=await req('/goals/current');expect(view.status,JSON.stringify(view.body)).toBe(200);
   expect(view.body.confirm.decision).toBe('ALLOWED');
   expect(view.body.goal.content.value.clarification).toEqual(candidate);
   if(which==='STOPPED'||which==='CONSENT_REVOKED'){
      if(which==='STOPPED') await ctx.adminPool.query('UPDATE dialogue_messages SET rights_stopped=true WHERE id=$1',[first.body.id]);
      else {const result=await revokeConsent(app,manager.token,'m1-revoke-'+randomUUID(),consentId!);expect(result.statusCode,result.body).toBe(200);}
      const blocked=await req('/goals/current?observationForGoalId='+saved.body.goalId+'&observationForGoalVersion='+saved.body.goalVersion+'&observationKind=ADOPTED');
      expect(blocked.body.confirm.decision).not.toBe('ALLOWED');
      expect(blocked.body.ownCurrentObservation).toEqual({state:'UNAVAILABLE'});
      const confirmation=await req('/goals',{operation:'CONFIRM',goalId:saved.body.goalId,goalVersion:saved.body.goalVersion},v);
      expect([403,409]).toContain(confirmation.status);
      if(which==='CONSENT_REVOKED')expect(confirmation.body.code).toBe('CONSENT_BLOCKED');
      await expect(direct(saved.body.goalId,saved.body.goalVersion,v)).rejects.toMatchObject({code:'23514'});
      expect(await db(saved.body.goalId,saved.body.goalVersion)).toMatchObject({confirmation_state:'UNCONFIRMED',phase:'GOALS'});
      return;
   }
   if(which==='SQL_POSITIVE') await direct(saved.body.goalId,saved.body.goalVersion,v);
   else expect((await req('/goals',{operation:'CONFIRM',goalId:saved.body.goalId,goalVersion:saved.body.goalVersion},v))).toMatchObject({status:200,body:{phase:'PLANNING'}});
   expect(await db(saved.body.goalId,saved.body.goalVersion)).toMatchObject({confirmation_state:'CONFIRMED',phase:'PLANNING',clarification:candidate});
 }finally{await pool.end();await ctx.cleanup();}
}
it.each(['OLD','V3','WRONG_SOURCE','SQL_POSITIVE','BLANK','STOPPED','CONSENT_REVOKED','OCCURRENCE','TIME_OF_DAY','DURATION'] as const)('Goal M1.4 ordinary PG exact %s',async which=>runCase(which),60000);

it('M1.4 supplemental source is a different committed authored fact, then explicit current version adoption',async()=>{
 const ctx=await setupDigitalUseConfirmedFormulationScenario();
 try{
 const {app,casePath,manager,pfId,pfVersion,formulation}=ctx;let v=ctx.caseVersion;
 const url=await app.listen({host:'127.0.0.1',port:0});
 const req=async(path:string,body?:unknown,version?:number,key?:string)=>{
   const headers:Record<string,string>={authorization:'Bearer '+manager.token};
   if(body){headers['Idempotency-Key']=key??randomBytes(16).toString('hex');headers['Content-Type']='application/json';}
   if(version!==undefined)headers['If-Match']='"case-v'+version+'"';
   const response=await fetch(url+casePath+path,{method:body?'POST':'GET',headers,...(body?{body:JSON.stringify(body)}:{})});
   return {status:response.status,body:await response.json() as any};
 };
 const initial=await req('/messages',{mode:'FIRST_GOAL_BASELINE',expectedCaseVersion:v,formulationId:pfId,formulationVersion:pfVersion,content:'这周有三天在晚上十点以后还在用手机。'});
 expect(initial.status).toBe(201);
 const initialRef={type:'DIALOGUE_MESSAGE',id:initial.body.id};
 const base={operation:'SAVE',problemFormulationId:pfId,problemFormulationVersion:pfVersion,
   baselineRefs:[initialRef],dependencyRefs:[...formulation.dependencyRefs,{type:'EVIDENCE',evidence:initialRef}],participantResponsibilities:[],
   targetDescription:'我希望孩子能听话',observationMethod:'记录实际争执次数',observationWindow:'下一周',protectiveConditions:protections,parentActions:['我会睡前商量计划'],reviewPoint:'周日'};
 const draft=await req('/goals',{...base,clarification:{statementVersion:'PERSONAL_GOAL_V3',adoption:'DRAFT'}},v);
 expect(draft.status,JSON.stringify(draft.body)).toBe(201);v=draft.body.caseVersion;
 const {goalId,goalVersion}=draft.body;
 const query=(version:number,kind:string)=>'/goals/current?observationForGoalId='+goalId+'&observationForGoalVersion='+version+'&observationKind='+kind;
 expect((await req(query(goalVersion,'PENDING'))).body.ownCurrentObservation).toEqual({state:'UNAVAILABLE'});
 const capture=await req('/messages',{mode:'CURRENT_GOAL_OBSERVATION',expectedCaseVersion:v,formulationId:pfId,formulationVersion:pfVersion,
   goalId,goalVersion,selection:{action:'RECORD_IF_NONE'},content:actualSource},v);
 expect(capture.status,JSON.stringify(capture.body)).toBe(201);
 const pending=await req(query(goalVersion,'PENDING'));
 expect(pending.body.ownCurrentObservation).toMatchObject({state:'AVAILABLE',kind:'PENDING',messageId:capture.body.id,goalVersion,content:actualSource});
 expect(pending.body.confirm.decision).toBe('BLOCKED');
 const token=pending.body.ownCurrentObservation.proof.selectionToken as string;
 const ref={type:'DIALOGUE_MESSAGE',id:capture.body.id};
 const candidate=observation(actualSource,capture.body);
 const adopt={...base,targetDescription:'不再只要求听话，记录并减少真实睡前争执',clarification:candidate,
    baselineRefs:[initialRef,ref],dependencyRefs:[...base.dependencyRefs,{type:'EVIDENCE',evidence:ref}],
    currentObservationSelection:{action:'ADOPT_PENDING',goalId,goalVersion,expectedSelectionToken:token}};
 const wrong=await req('/goals',{...adopt,currentObservationSelection:{...adopt.currentObservationSelection,expectedSelectionToken:randomUUID()}},v);
 expect(wrong.status,JSON.stringify(wrong.body)).toBe(409);
 const wrongWitness=await req('/goals',{...adopt,clarification:{...candidate,realityChange:{...candidate.realityChange,baseline:{...candidate.realityChange.baseline,value:4}}}},v);
 expect(wrongWitness.status,JSON.stringify(wrongWitness.body)).toBe(409);
 // Neither failed adoption consumes the pending proposal, modifies the draft, or changes Case.version.
 expect((await req(query(goalVersion,'PENDING'))).body.ownCurrentObservation.proof.selectionToken).toBe(token);
 const adopted=await req('/goals',adopt,v,'supplement-authored-adoption');
 expect(adopted.status,JSON.stringify(adopted.body)).toBe(201);expect(adopted.body.goalVersion).toBe(2);
 expect((await req('/goals',adopt,v,'supplement-authored-adoption')).body).toEqual(adopted.body);
 v=adopted.body.caseVersion;
 const view=await req(query(2,'ADOPTED'));
 expect(view.status,JSON.stringify(view.body)).toBe(200);expect(view.body.confirm.decision).toBe('ALLOWED');
 expect(view.body.ownCurrentObservation).toMatchObject({state:'AVAILABLE',messageId:capture.body.id,goalVersion:2,content:actualSource,proof:{kind:'DIRECT',selectionToken:expect.any(String)}});
 expect(view.body.ownCurrentObservation.proof.selectionToken).not.toBe(token);
 expect((await req(query(1,'PENDING'))).body.ownCurrentObservation).toEqual({state:'UNAVAILABLE'});
 const {currentObservationSelection:_,...withoutSelection}=adopt;
 const ordinary=await req('/goals',withoutSelection,v);
 expect(ordinary.status,JSON.stringify(ordinary.body)).toBe(409);
 expect((await req(query(2,'ADOPTED'))).body.confirm.decision).toBe('ALLOWED');
 const done=await req('/goals',{operation:'CONFIRM',goalId,goalVersion:2},v,'supplement-formal-exact');
 expect(done.status,JSON.stringify(done.body)).toBe(200);expect(done.body.phase).toBe('PLANNING');
 expect((await req(query(2,'ADOPTED'))).body.ownCurrentObservation).toEqual({state:'UNAVAILABLE'});
 }finally{await ctx.cleanup();}
},60000);

it('M1.4 protected prospective capture rejects old ids, earlier messages in the same transaction, missing audit and unconsumed tickets',async()=>{
 const ctx=await setupDigitalUseConfirmedFormulationScenario();
 const pool=new pg.Pool({connectionString:process.env.DATABASE_URL});
 try{
  const {app,casePath,caseId,manager,pfId,pfVersion,formulation,familyId}=ctx;
  const first=await app.inject({method:'POST',url:casePath+'/messages',headers:commandHeaders(manager.token),payload:{mode:'FIRST_GOAL_BASELINE',expectedCaseVersion:ctx.caseVersion,formulationId:pfId,formulationVersion:pfVersion,content:'我想保存一个目标'}});expect(first.statusCode,first.body).toBe(201);
  const ref={type:'DIALOGUE_MESSAGE',id:first.json().id};
  const draft=await app.inject({method:'POST',url:casePath+'/goals',headers:{...commandHeaders(manager.token),'if-match':'"case-v'+ctx.caseVersion+'"'},payload:{
   operation:'SAVE',problemFormulationId:pfId,problemFormulationVersion:pfVersion,baselineRefs:[ref],dependencyRefs:[...formulation.dependencyRefs,{type:'EVIDENCE',evidence:ref}],
   participantResponsibilities:[],targetDescription:'我想澄清实际观察',observationMethod:'',observationWindow:'',reviewPoint:'',parentActions:[],protectiveConditions:[],clarification:{statementVersion:'PERSONAL_GOAL_V3',adoption:'DRAFT'}}});
  expect(draft.statusCode,draft.body).toBe(201);
  const row=draft.json();
  const scope={familyId,accountId:manager.accountId,personId:manager.personId,purpose:'FAMILY_MANAGEMENT' as const};
  const sourceText='本周睡前争执三次';
  const prepare=async(tx:pg.PoolClient)=>(await tx.query("SELECT app.prepare_current_goal_observation($1,$2,$3,$4,$5,$6,'RECORD_IF_NONE',NULL,$7) AS ticket",
    [caseId,row.caseVersion,pfId,pfVersion,row.goalId,row.goalVersion,sourceText])).rows[0].ticket;
  const raw=(tx:pg.PoolClient)=>recordDialogueMessage(tx,{actorAccountId:manager.accountId,actorPersonId:manager.personId,familyId,caseId,purpose:'FAMILY_MANAGEMENT'},sourceText);
  const bind=(tx:pg.PoolClient,ticket:string,m:{id:string;recordedAt:Date})=>tx.query('SELECT app.bind_current_goal_observation($1,$2,$3)',[ticket,m.id,m.recordedAt]);
  const snapshot=async()=> (await ctx.adminPool.query(`SELECT
    (SELECT count(*)::int FROM dialogue_messages WHERE case_id=$1) AS messages,
    (SELECT count(*)::int FROM app.goal_observation_sources WHERE case_id=$1) AS sources,
    (SELECT count(*)::int FROM app.goal_observation_capture_intents WHERE case_id=$1) AS tickets,
    (SELECT count(*)::int FROM business_audit_events WHERE family_id=$2 AND event_type='MESSAGE_RECORDED') AS audits`,[caseId,familyId])).rows[0];
  const committed=await withRlsTransaction(pool,scope,raw);
  const before=await snapshot();
  await expect(withRlsTransaction(pool,scope,async tx=>bind(tx,await prepare(tx),committed))).rejects.toMatchObject({code:'23514',message:'GOAL_OBSERVATION_SOURCE_INVALID'});
  await expect(withRlsTransaction(pool,scope,async tx=>{const earlier=await raw(tx);return bind(tx,await prepare(tx),earlier);})).rejects.toMatchObject({code:'23514',message:'GOAL_OBSERVATION_SOURCE_INVALID'});
  await expect(withRlsTransaction(pool,scope,async tx=>{
    const ticket=await prepare(tx);
    const result=await tx.query('INSERT INTO dialogue_messages(family_id,case_id,actor_account_id,source_person_id,content) VALUES($1,$2,$3,$4,$5) RETURNING id,recorded_at',[familyId,caseId,manager.accountId,manager.personId,sourceText]);
    return bind(tx,ticket,{id:result.rows[0].id,recordedAt:result.rows[0].recorded_at});
  })).rejects.toMatchObject({code:'23514',message:'GOAL_OBSERVATION_AUDIT_INVALID'});
  await expect(withRlsTransaction(pool,scope,prepare)).rejects.toMatchObject({code:'23514',message:'GOAL_OBSERVATION_CAPTURE_UNSETTLED'});
  expect(await snapshot()).toEqual(before);
  const newSource=await withRlsTransaction(pool,scope,async tx=>{
    const ticket=await prepare(tx);const source=await raw(tx);await bind(tx,ticket,source);
    const uncommitted=await tx.query("SELECT * FROM app.current_goal_observation($1,$2,$3,'PENDING')",[caseId,row.goalId,row.goalVersion]);
    expect(uncommitted.rows).toEqual([]);return source;
  });
  const committedPointer=await withRlsTransaction(pool,scope,tx=>tx.query("SELECT * FROM app.current_goal_observation($1,$2,$3,'PENDING')",[caseId,row.goalId,row.goalVersion]));
  expect(committedPointer.rows).toHaveLength(1);expect(committedPointer.rows[0].source_id).toBe(newSource.id);
  expect(await snapshot()).toEqual({...before,messages:before.messages+1,sources:before.sources+1,audits:before.audits+1});
 }finally{await pool.end();await ctx.cleanup();}
},60000);

it('M1.4 explicitly carries, discards and adopts a selected current source without implicit carry or repeat prompting',async()=>{
 const ctx=await setupDigitalUseConfirmedFormulationScenario();
 try{
  const {app,casePath,manager,pfId,pfVersion,formulation,caseId}=ctx;let v=ctx.caseVersion;
  const post=async(path:string,body:unknown)=>{
    const res=await app.inject({method:'POST',url:casePath+path,headers:{...commandHeaders(manager.token),'if-match':'"case-v'+v+'"'},payload:body as any});
    expect(res.statusCode,res.body).toBe(201);return res.json();
  };
  const read=async(goalId:string,goalVersion:number,kind:string)=>{
    const res=await app.inject({method:'GET',url:casePath+'/goals/current?observationForGoalId='+goalId+'&observationForGoalVersion='+goalVersion+'&observationKind='+kind,headers:auth(manager.token)});
    expect(res.statusCode,res.body).toBe(200);return res.json();
  };
  const original=await post('/messages',{mode:'FIRST_GOAL_BASELINE',expectedCaseVersion:v,formulationId:pfId,formulationVersion:pfVersion,content:'原先记录过手机使用情况'});
  const originalRef={type:'DIALOGUE_MESSAGE',id:original.id};
  const draft={operation:'SAVE',problemFormulationId:pfId,problemFormulationVersion:pfVersion,baselineRefs:[originalRef],
    dependencyRefs:[...formulation.dependencyRefs,{type:'EVIDENCE',evidence:originalRef}],participantResponsibilities:[],targetDescription:'还在澄清实际生活变化',
    observationMethod:'',observationWindow:'',reviewPoint:'',protectiveConditions:[],parentActions:[],clarification:{statementVersion:'PERSONAL_GOAL_V3',adoption:'DRAFT'}};
  let goal=await post('/goals',draft);v=goal.caseVersion;
  const goalId=goal.goalId;
  const capture=async()=>post('/messages',{mode:'CURRENT_GOAL_OBSERVATION',content:actualSource,expectedCaseVersion:v,formulationId:pfId,formulationVersion:pfVersion,goalId,goalVersion:goal.goalVersion,selection:{action:'RECORD_IF_NONE'}});
  const first=await capture();
  const p1=(await read(goalId,1,'PENDING')).ownCurrentObservation;
  expect(p1).toMatchObject({state:'AVAILABLE',messageId:first.id});
  goal=await post('/goals',{...draft,currentObservationSelection:{action:'CARRY_PENDING',goalId,goalVersion:1,expectedSelectionToken:p1.proof.selectionToken}});
  v=goal.caseVersion;expect(goal.goalVersion).toBe(2);
  const p2=(await read(goalId,2,'PENDING')).ownCurrentObservation;
  expect(p2).toMatchObject({state:'AVAILABLE',messageId:first.id});expect(p2.proof.selectionToken).not.toBe(p1.proof.selectionToken);
  expect((await read(goalId,1,'PENDING')).ownCurrentObservation).toEqual({state:'UNAVAILABLE'});
  expect((await read(goalId,2,'ADOPTED')).ownCurrentObservation).toEqual({state:'UNAVAILABLE'});
  goal=await post('/goals',{...draft,currentObservationSelection:{action:'DISCARD_PENDING',goalId,goalVersion:2,expectedSelectionToken:p2.proof.selectionToken}});
  v=goal.caseVersion;expect(goal.goalVersion).toBe(3);
  expect((await read(goalId,3,'PENDING')).ownCurrentObservation).toEqual({state:'UNAVAILABLE'});
  expect((await ctx.adminPool.query('SELECT content FROM dialogue_messages WHERE id=$1 AND case_id=$2',[first.id,caseId])).rows[0].content).toBe(actualSource);
  // Explicit new capture may replace the selection without altering old raw/history.
  const source=await capture();expect(source.id).not.toBe(first.id);
  const pending=(await read(goalId,3,'PENDING')).ownCurrentObservation;
  const ref={type:'DIALOGUE_MESSAGE',id:source.id};
  const adoptedPayload={...draft,targetDescription:'减少真实睡前争执',observationMethod:'记录实际争执次数',observationWindow:'下一周',reviewPoint:'周日',protectiveConditions:protections,parentActions:['我会睡前商量计划'],
    baselineRefs:[originalRef,ref],dependencyRefs:[...draft.dependencyRefs,{type:'EVIDENCE',evidence:ref}],clarification:observation(actualSource,source)};
  goal=await post('/goals',{...adoptedPayload,currentObservationSelection:{action:'ADOPT_PENDING',goalId,goalVersion:3,expectedSelectionToken:pending.proof.selectionToken}});
  v=goal.caseVersion;expect(goal.goalVersion).toBe(4);
  const selected=(await read(goalId,4,'ADOPTED')).ownCurrentObservation;
  expect(selected).toMatchObject({state:'AVAILABLE',messageId:source.id});
  goal=await post('/goals',{...adoptedPayload,reviewPoint:'周六',currentObservationSelection:{action:'CARRY_ADOPTED',goalId,goalVersion:4,expectedSelectionToken:selected.proof.selectionToken}});
  v=goal.caseVersion;expect(goal.goalVersion).toBe(5);
  const latest=await read(goalId,5,'ADOPTED');
  expect(latest.confirm.decision).toBe('ALLOWED');
  expect(latest.ownCurrentObservation).toMatchObject({state:'AVAILABLE',messageId:source.id,content:actualSource});
  expect(latest.ownCurrentObservation.proof.selectionToken).not.toBe(selected.proof.selectionToken);
  const final=await app.inject({method:'POST',url:casePath+'/goals',headers:{...commandHeaders(manager.token),'if-match':'"case-v'+v+'"'},payload:{operation:'CONFIRM',goalId,goalVersion:5}});
  expect(final.statusCode,final.body).toBe(200);expect(final.json().phase).toBe('PLANNING');
 }finally{await ctx.cleanup();}
},60000);

type ExactQuantityCase={name:string;source:string;context?:string;event:string;unitQuote:string;typedValue:number|boolean;measurement:Record<string,unknown>;direction:string;expected:boolean};
const exactCount={kind:'EVENT_COUNT',countUnit:'TIMES',episodeStart:'开始发生争执',episodeEnd:'恢复正常交流'};
const durationMinutes={kind:'DURATION',unit:'MINUTE',episodeStart:'开始交谈',episodeEnd:'结束交谈'};
const durationSeconds={...durationMinutes,unit:'SECOND'};
const quantityCases:ExactQuantityCase[]=[
 {name:'A2 cut 13次 to 3次',source:'昨天晚饭后争执13次',event:'争执',unitQuote:'3次',typedValue:3,measurement:exactCount,direction:'DECREASE',expected:false},
 {name:'A2 complete 13次',source:'昨天晚饭后争执13次',event:'争执',unitQuote:'13次',typedValue:13,measurement:exactCount,direction:'DECREASE',expected:true},
 {name:'A2 两小时 expressed as 120 minutes',source:'昨天晚饭后交谈两小时',event:'交谈',unitQuote:'两小时',typedValue:120,measurement:durationMinutes,direction:'DECREASE',expected:true},
 {name:'A2 explicit 120分钟',source:'昨天晚饭后交谈120分钟',event:'交谈',unitQuote:'120分钟',typedValue:120,measurement:durationMinutes,direction:'DECREASE',expected:true},
 {name:'cut 十三次 to 三次',source:'昨天晚饭后争执十三次',event:'争执',unitQuote:'三次',typedValue:3,measurement:exactCount,direction:'DECREASE',expected:false},
 {name:'complete 十三次',source:'昨天晚饭后争执十三次',event:'争执',unitQuote:'十三次',typedValue:13,measurement:exactCount,direction:'DECREASE',expected:true},
 {name:'complete 一百零三次',source:'昨天晚饭后争执一百零三次',event:'争执',unitQuote:'一百零三次',typedValue:103,measurement:exactCount,direction:'DECREASE',expected:true},
 {name:'fullwidth １３次',source:'昨天晚饭后争执１３次',event:'争执',unitQuote:'１３次',typedValue:13,measurement:exactCount,direction:'DECREASE',expected:true},
 {name:'decimal partial 1.3次',source:'昨天晚饭后争执1.3次',event:'争执',unitQuote:'3次',typedValue:3,measurement:exactCount,direction:'DECREASE',expected:false},
 {name:'negative partial -3次',source:'昨天晚饭后争执-3次',event:'争执',unitQuote:'3次',typedValue:3,measurement:exactCount,direction:'DECREASE',expected:false},
 {name:'cut grouped 1,003次',source:'昨天晚饭后争执1,003次',event:'争执',unitQuote:'003次',typedValue:3,measurement:exactCount,direction:'DECREASE',expected:false},
 {name:'complete grouped 1,003次',source:'昨天晚饭后争执1,003次',event:'争执',unitQuote:'1,003次',typedValue:1003,measurement:exactCount,direction:'DECREASE',expected:true},
 {name:'cut invisible-separated 1 and 3',source:'昨天晚饭后争执1\u200b3次',event:'争执',unitQuote:'3次',typedValue:3,measurement:exactCount,direction:'DECREASE',expected:false},
 {name:'whole invisible-separated 13',source:'昨天晚饭后争执1\u200b3次',event:'争执',unitQuote:'1\u200b3次',typedValue:13,measurement:exactCount,direction:'DECREASE',expected:true},
 {name:'ordinal is not an observed quantity',source:'昨天晚饭后争执第十三次',event:'争执',unitQuote:'十三次',typedValue:13,measurement:exactCount,direction:'DECREASE',expected:false},
 {name:'range is not an exact quantity',source:'昨天晚饭后争执13至15次',event:'争执',unitQuote:'15次',typedValue:15,measurement:exactCount,direction:'DECREASE',expected:false},
 {name:'decimal duration prefix of compound incomplete',source:'昨天晚饭后交谈两小时30.5分钟',event:'交谈',unitQuote:'两小时',typedValue:120,measurement:durationMinutes,direction:'DECREASE',expected:false},
 {name:'exact decimal half hour',source:'昨天晚饭后交谈0.5小时',event:'交谈',unitQuote:'0.5小时',typedValue:30,measurement:durationMinutes,direction:'DECREASE',expected:true},
 {name:'approximate duration is not exact',source:'昨天晚饭后交谈大约两小时',event:'交谈',unitQuote:'两小时',typedValue:120,measurement:durationMinutes,direction:'DECREASE',expected:false},
 {name:'duration suffix 左右 not exact',source:'昨天晚饭后交谈两小时左右',event:'交谈',unitQuote:'两小时',typedValue:120,measurement:durationMinutes,direction:'DECREASE',expected:false},
 {name:'different dimension 次 not duration',source:'昨天晚饭后交谈三次',event:'交谈',unitQuote:'三次',typedValue:3,measurement:durationMinutes,direction:'DECREASE',expected:false},
 {name:'usual equivalent count unit 三回',source:'昨天晚饭后争执三回',event:'争执',unitQuote:'三回',typedValue:3,measurement:exactCount,direction:'DECREASE',expected:true},
 {name:'count unit cannot become a day count',source:'昨天晚饭后争执三次',event:'争执',unitQuote:'三次',typedValue:3,measurement:{...exactCount,countUnit:'DAYS'},direction:'DECREASE',expected:false},
 {name:'seconds to exact minute duration',source:'昨天晚饭后交谈7200秒',event:'交谈',unitQuote:'7200秒',typedValue:120,measurement:durationMinutes,direction:'DECREASE',expected:true},
 {name:'complete duration unit 分钟 not truncated 分',source:'昨天晚饭后交谈120分钟',event:'交谈',unitQuote:'120分',typedValue:120,measurement:durationMinutes,direction:'DECREASE',expected:false},
 {name:'compound 两小时三十分钟',source:'昨天晚饭后交谈两小时三十分钟',event:'交谈',unitQuote:'两小时三十分钟',typedValue:150,measurement:durationMinutes,direction:'DECREASE',expected:true},
 {name:'cut compound to suffix 三十分钟',source:'昨天晚饭后交谈两小时三十分钟',event:'交谈',unitQuote:'三十分钟',typedValue:30,measurement:durationMinutes,direction:'DECREASE',expected:false},
 {name:'cut compound to prefix 两小时',source:'昨天晚饭后交谈两小时三十分钟',event:'交谈',unitQuote:'两小时',typedValue:120,measurement:durationMinutes,direction:'DECREASE',expected:false},
 {name:'half hour exactly thirty minutes',source:'昨天晚饭后交谈半小时',event:'交谈',unitQuote:'半小时',typedValue:30,measurement:durationMinutes,direction:'DECREASE',expected:true},
 {name:'one and a half hours',source:'昨天晚饭后交谈一个半小时',event:'交谈',unitQuote:'一个半小时',typedValue:90,measurement:durationMinutes,direction:'DECREASE',expected:true},
 {name:'one minute thirty seconds exact seconds',source:'昨天晚饭后交谈一分钟三十秒',event:'交谈',unitQuote:'一分钟三十秒',typedValue:90,measurement:durationSeconds,direction:'DECREASE',expected:true},
 {name:'fractional minute cannot be rounded to integer',source:'昨天晚饭后交谈一分钟三十秒',event:'交谈',unitQuote:'一分钟三十秒',typedValue:1,measurement:durationMinutes,direction:'DECREASE',expected:false},
 {name:'clock 22:30 clipped to 2:30',source:'昨天晚饭后关灯22:30',event:'关灯',unitQuote:'2:30',typedValue:150,measurement:{kind:'TIME_OF_DAY',clockOriginMinute:720},direction:'EARLIER',expected:false},
 {name:'clock 晚上十点三十分',source:'昨天晚饭后关灯晚上十点三十分',event:'关灯',unitQuote:'晚上十点三十分',typedValue:1350,measurement:{kind:'TIME_OF_DAY',clockOriginMinute:720},direction:'EARLIER',expected:true},
 {name:'clock 晚上十点三十分 prefix clipped',source:'昨天晚饭后关灯晚上十点三十分',event:'关灯',unitQuote:'晚上十点',typedValue:1320,measurement:{kind:'TIME_OF_DAY',clockOriginMinute:720},direction:'EARLIER',expected:false},
 {name:'A2 midnight explicitly 晚上00:30 is 00:30',source:'昨天晚饭后关灯晚上00:30',event:'关灯',unitQuote:'晚上00:30',typedValue:30,measurement:{kind:'TIME_OF_DAY',clockOriginMinute:720},direction:'EARLIER',expected:true},
 {name:'A2 midnight 晚上十二点半 is 00:30',source:'昨天晚饭后关灯晚上十二点半',event:'关灯',unitQuote:'晚上十二点半',typedValue:30,measurement:{kind:'TIME_OF_DAY',clockOriginMinute:720},direction:'EARLIER',expected:true},
 {name:'A2 R2 NOON_1130_ORIGINAL',source:'昨天午饭后收餐桌的时间是中午十一点半',context:'午饭后',event:'收餐桌',unitQuote:'中午十一点半',typedValue:690,measurement:{kind:'TIME_OF_DAY',clockOriginMinute:720},direction:'EARLIER',expected:true},
 {name:'A2 R2 NOON_NOT_2330',source:'昨天午饭后收餐桌的时间是中午十一点半',context:'午饭后',event:'收餐桌',unitQuote:'中午十一点半',typedValue:1410,measurement:{kind:'TIME_OF_DAY',clockOriginMinute:720},direction:'EARLIER',expected:false},
 {name:'A2 R2 EXACT_24H_1130',source:'昨天午饭后收餐桌的时间是11:30',context:'午饭后',event:'收餐桌',unitQuote:'11:30',typedValue:690,measurement:{kind:'TIME_OF_DAY',clockOriginMinute:720},direction:'EARLIER',expected:true},
 {name:'clock 下午一点半 equals 13:30',source:'昨天午饭后收餐桌的时间是下午一点半',context:'午饭后',event:'收餐桌',unitQuote:'下午一点半',typedValue:810,measurement:{kind:'TIME_OF_DAY',clockOriginMinute:720},direction:'EARLIER',expected:true},
 {name:'clock 下午13:30 is not shifted twice',source:'昨天午饭后收餐桌的时间是下午13:30',context:'午饭后',event:'收餐桌',unitQuote:'下午13:30',typedValue:810,measurement:{kind:'TIME_OF_DAY',clockOriginMinute:720},direction:'EARLIER',expected:true},
 {name:'clock 中午十二点半 is noon',source:'昨天午饭后收餐桌的时间是中午十二点半',context:'午饭后',event:'收餐桌',unitQuote:'中午十二点半',typedValue:750,measurement:{kind:'TIME_OF_DAY',clockOriginMinute:720},direction:'EARLIER',expected:true},
 {name:'clock contradictory 中午23:30 stays unconfirmed',source:'昨天午饭后收餐桌的时间是中午23:30',context:'午饭后',event:'收餐桌',unitQuote:'中午23:30',typedValue:1410,measurement:{kind:'TIME_OF_DAY',clockOriginMinute:720},direction:'EARLIER',expected:false},
 {name:'clock contradictory 凌晨13:30 stays unconfirmed',source:'昨天午饭后收餐桌的时间是凌晨13:30',context:'午饭后',event:'收餐桌',unitQuote:'凌晨13:30',typedValue:810,measurement:{kind:'TIME_OF_DAY',clockOriginMinute:720},direction:'EARLIER',expected:false},
 {name:'clock ambiguous 上午十二点半 stays unconfirmed',source:'昨天午饭后收餐桌的时间是上午十二点半',context:'午饭后',event:'收餐桌',unitQuote:'上午十二点半',typedValue:30,measurement:{kind:'TIME_OF_DAY',clockOriginMinute:720},direction:'EARLIER',expected:false},
 {name:'clock midnight 晚上十二点半 is not 12:30',source:'昨天晚饭后关灯时间是晚上十二点半',event:'关灯',unitQuote:'晚上十二点半',typedValue:750,measurement:{kind:'TIME_OF_DAY',clockOriginMinute:720},direction:'EARLIER',expected:false},
 {name:'occurrence 未发生 clipped to 发生',source:'昨天晚饭后交谈未发生',event:'交谈',unitQuote:'发生',typedValue:true,measurement:{kind:'OCCURRENCE'},direction:'BECOME_ABSENT',expected:false},
 {name:'occurrence 没有发生 clipped to 有发生',source:'昨天晚饭后交谈没有发生',event:'交谈',unitQuote:'有发生',typedValue:true,measurement:{kind:'OCCURRENCE'},direction:'BECOME_ABSENT',expected:false},
 {name:'occurrence ambiguous double negation cannot be clipped to false',source:'昨天晚饭后交谈并不是没有发生',event:'交谈',unitQuote:'没有发生',typedValue:false,measurement:{kind:'OCCURRENCE'},direction:'BECOME_PRESENT',expected:false},
 {name:'occurrence ambiguous question suffix cannot be clipped to false',source:'昨天晚饭后交谈没有发生吗',event:'交谈',unitQuote:'没有发生',typedValue:false,measurement:{kind:'OCCURRENCE'},direction:'BECOME_PRESENT',expected:false},
 {name:'occurrence ambiguous alternative question cannot be clipped to false',source:'昨天晚饭后交谈有没有发生',event:'交谈',unitQuote:'没有发生',typedValue:false,measurement:{kind:'OCCURRENCE'},direction:'BECOME_PRESENT',expected:false},
 {name:'occurrence complete 发生了 actual true',source:'昨天晚饭后交谈发生了',event:'交谈',unitQuote:'发生了',typedValue:true,measurement:{kind:'OCCURRENCE'},direction:'BECOME_ABSENT',expected:true},
 {name:'occurrence 未发生 actual false',source:'昨天晚饭后交谈未发生',event:'交谈',unitQuote:'未发生',typedValue:false,measurement:{kind:'OCCURRENCE'},direction:'BECOME_PRESENT',expected:true},
];
it.each(quantityCases)('Goal M1.4 exact actual source quantity: $name',async t=>{
 const ctx=await setupDigitalUseConfirmedFormulationScenario();
 const pool=new pg.Pool({connectionString:process.env.DATABASE_URL});
 try{
   const {app,casePath,manager,caseId,pfId,pfVersion,formulation}=ctx;
   const url=await app.listen({host:'127.0.0.1',port:0});
   const req=async(path:string,body?:unknown,version?:number)=>{
     const headers:Record<string,string>={authorization:'Bearer '+manager.token};
     if(body){headers['Idempotency-Key']=randomBytes(16).toString('hex');headers['Content-Type']='application/json';}
     if(version!==undefined)headers['If-Match']='"case-v'+version+'"';
     const response=await fetch(url+casePath+path,{method:body?'POST':'GET',headers,...(body?{body:JSON.stringify(body)}:{})});
     return {status:response.status,body:await response.json() as any};
   };
   const first=await req('/messages',{mode:'FIRST_GOAL_BASELINE',expectedCaseVersion:ctx.caseVersion,formulationId:pfId,formulationVersion:pfVersion,content:t.source});
   expect(first.status,JSON.stringify(first.body)).toBe(201);
   const ref={type:'DIALOGUE_MESSAGE',id:first.body.id};
   const declaration={statementVersion:'PERSONAL_GOAL_V3',adoption:'ADOPTED',reduction:'NO',originalExpectation:'我原先希望孩子听话，少玩两小时',protections:clarificationProtections,
     realityChange:{definition:{who:'SELF',context:t.context??'晚饭后',event:t.event,recognizer:'本人核对实际发生的生活事件和结束情况'},measurement:t.measurement,
       baseline:{ref,recordedAt:first.body.recordedAt,reportWindow:'昨天',reportClause:slice(t.source,t.source),windowSpan:slice(t.source,'昨天'),
          contextSpan:slice(t.source,t.context??'晚饭后'),eventSpan:slice(t.source,t.event),valueSpan:slice(t.source,t.unitQuote),value:t.typedValue},
       comparison:{direction:t.direction}}};
   const savePayload={operation:'SAVE',problemFormulationId:pfId,problemFormulationVersion:pfVersion,
     baselineRefs:[ref],dependencyRefs:[...formulation.dependencyRefs,{type:'EVIDENCE',evidence:ref}],participantResponsibilities:[],
     targetDescription:'不再只要求听话，按本人实际生活记录观察变化，两小时只是原期待',
     observationMethod:'本人按实际定义和口径记录'+t.event,observationWindow:'下一周',reviewPoint:'周日',parentActions:['我先和家人商量安排'],protectiveConditions:protections,clarification:declaration};
   const saved=await req('/goals',savePayload,ctx.caseVersion);
   const read=await req('/goals/current');
   if(!t.expected){
     expect(saved.status,JSON.stringify({source:t.source,saved:saved.body})).toBe(409);
     if(t.name==='A2 R2 NOON_NOT_2330')expect(saved.body.code).toBe('CASE_PHASE_CONFLICT');
     expect(read.body.goal.state).toBe('ABSENT');
     expect(read.body.confirm.decision).toBe('BLOCKED');
     expect((await req('/messages/first-goal-baseline-receipt')).body).toMatchObject({state:'AVAILABLE',content:t.source,messageId:first.body.id});
     expect((await ctx.adminPool.query('SELECT phase,version FROM cases WHERE id=$1',[caseId])).rows[0]).toEqual({phase:'GOALS',version:ctx.caseVersion});
     if(t.name==='clock ambiguous 上午十二点半 stays unconfirmed'){
       // The parent's unchanged original and still-unresolved candidate can
       // be saved as a draft, but neither HTTP nor the ordinary PG final
       // gate can treat the unclarified time as an adopted observation.
       const clarification={...declaration,adoption:'DRAFT'};
       const draft=await req('/goals',{...savePayload,clarification},ctx.caseVersion);
       expect(draft.status,JSON.stringify(draft.body)).toBe(201);
       const current=await req('/goals/current');
       expect(current.body.goal.content.value.clarification).toEqual(clarification);
       expect(current.body.confirm.decision).toBe('BLOCKED');
       expect((await req('/goals',{operation:'CONFIRM',goalId:draft.body.goalId,goalVersion:draft.body.goalVersion},draft.body.caseVersion)).status).toBe(409);
       await expect(withRlsTransaction(pool,{familyId:ctx.familyId,accountId:manager.accountId,personId:manager.personId,purpose:'FAMILY_MANAGEMENT'},tx=>
         tx.query('SELECT app.confirm_goal_transition($1,$2,$3,$4,$5)',[caseId,draft.body.caseVersion,draft.body.goalId,draft.body.goalVersion,manager.personId]))).rejects.toMatchObject({code:'23514'});
       expect((await ctx.adminPool.query('SELECT c.phase,g.confirmation_state,m.content FROM cases c JOIN goals g ON g.case_id=c.id JOIN dialogue_messages m ON m.id=$3 WHERE c.id=$1 AND g.goal_id=$2',[caseId,draft.body.goalId,first.body.id])).rows[0])
         .toEqual({phase:'GOALS',confirmation_state:'UNCONFIRMED',content:t.source});
     }
   }else{
     expect(saved.status,JSON.stringify({source:t.source,saved:saved.body})).toBe(201);
     expect(read.body.confirm.decision).toBe('ALLOWED');
     expect(read.body.goal.content.value.clarification).toEqual(declaration);
     if(t.name==='A2 complete 13次'){
       await withRlsTransaction(pool,{familyId:ctx.familyId,accountId:manager.accountId,personId:manager.personId,purpose:'FAMILY_MANAGEMENT'},tx=>
          tx.query('SELECT app.confirm_goal_transition($1,$2,$3,$4,$5)',[caseId,saved.body.caseVersion,saved.body.goalId,saved.body.goalVersion,manager.personId]));
     }else{
       const final=await req('/goals',{operation:'CONFIRM',goalId:saved.body.goalId,goalVersion:saved.body.goalVersion},saved.body.caseVersion);
       expect(final.status,JSON.stringify(final.body)).toBe(200);
     }
     const recorded=(await ctx.adminPool.query("SELECT g.confirmation_state,c.phase,g.clarification->'realityChange'->'baseline'->'value' AS observed FROM goals g JOIN cases c ON c.id=g.case_id WHERE g.goal_id=$1 AND g.version=$2",
       [saved.body.goalId,saved.body.goalVersion])).rows[0];
     expect(recorded).toEqual({confirmation_state:'CONFIRMED',phase:'PLANNING',observed:t.typedValue});
     expect((await ctx.adminPool.query('SELECT content FROM dialogue_messages WHERE id=$1 AND case_id=$2',[first.body.id,caseId])).rows[0].content).toBe(t.source);
   }
 }finally{await pool.end();await ctx.cleanup();}
},60000);

// Read-only private parser verification: independently specify the complete
// 0–23 hour result for the supported qualifiers in the same minute. This
// tests the real migration function, not an application-side replica.
// The authenticated HTTP cases above still test the ordinary-role writes.
it('Goal M1.4 clock grammar resolves only uniquely compatible hour candidates',async()=>{
  const admin=new pg.Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL});
  const nil=null;
  const morning=[0,1,2,3,4,5,6,7,8,9,10,11,nil,nil,nil,nil,nil,nil,nil,nil,nil,nil,nil,nil];
  const hoursByQualifier:Record<string,(number|null)[]>={
    上午:morning,早上:morning,早晨:morning,
    凌晨:[0,1,2,3,4,5,6,nil,nil,nil,nil,nil,0,nil,nil,nil,nil,nil,nil,nil,nil,nil,nil,nil],
    中午:[nil,13,nil,nil,nil,nil,nil,nil,nil,nil,nil,11,12,13,nil,nil,nil,nil,nil,nil,nil,nil,nil,nil],
    下午:[nil,13,14,15,16,17,18,19,20,21,22,23,12,13,14,15,16,17,18,19,20,21,22,23],
    晚上:[0,1,2,3,4,17,18,19,20,21,22,23,0,nil,nil,nil,nil,17,18,19,20,21,22,23],
  };
  const han=['零','一','二','三','四','五','六','七','八','九','十','十一','十二','十三','十四','十五','十六','十七','十八','十九','二十','二十一','二十二','二十三'];
  const fixtures:{body:string;span:{start:number;end:number};expected:number|null}[]=[];
  const add=(quote:string,expected:number|null,body='本人记录完成时间是'+quote+'。')=>fixtures.push({body,span:slice(body,quote),expected});
  for(const [qualifier,row] of Object.entries(hoursByQualifier)){
    expect(row,qualifier).toHaveLength(24);
    for(const [hour,result] of row.entries()){
      const value=result===null?null:result*60+30;
      add(qualifier+String(hour).padStart(2,'0')+':30',value);
      add(qualifier+han[hour]+'点半',value);
      if(hour<10)add(qualifier+hour+':30',value);
    }
  }
  for(let hour=0;hour<24;hour++){
    add(String(hour).padStart(2,'0')+':30',hour*60+30);
    add(han[hour]+'点半',hour===0||hour>12?hour*60+30:null);
  }
  add('上午０４：３０',270);
  add('下午 13:30',810);
  add('晚上十点三十分',1350);
  add('中午十一点三十分',690);
  add('上午9:75',null);
  add('凌晨24:00',null);
  add('11:30',null,'本人记录完成时间是中午11:30。');
  add('4:30',null,'本人记录完成时间是早晨4:30。');
  add('凌晨3:30',null,'本人记录完成时间是下午凌晨3:30。');
  add('下午13:30',null,'本人记录完成时间是下午13:30:05。');
  add('中午十一点半',null,'本人记录完成时间是中午十一点半左右。');
  try{
    const {rows}=await admin.query<{body:string;span:{start:number;end:number};expected:number|null;actual:number|null}>(
      "SELECT x.*,app.goal_v3_actual_value(x.body,x.span,'{\"kind\":\"TIME_OF_DAY\"}'::jsonb) AS actual FROM jsonb_to_recordset($1::jsonb) x(body text,span jsonb,expected integer)",
      [JSON.stringify(fixtures)]);
    expect(rows).toHaveLength(fixtures.length);
    for(const row of rows)expect(row.actual,JSON.stringify(row)).toBe(row.expected);
  }finally{await admin.end();}
},60000);
