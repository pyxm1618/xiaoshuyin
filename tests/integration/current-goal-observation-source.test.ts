// M1.4: fresh ordinary PostgreSQL, real authenticated HTTP, same parent and current formulation.
import { buildIntakeFixtureApp, readIntakePublicationRef } from '../support/intake-publication.js';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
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
const rawTargets=['让孩子听话','让孩子更听话','我希望孩子能听话'];
async function runCase(which:'OLD'|'V3'|'WRONG_SOURCE'|'SQL_POSITIVE'|'BLANK'){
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
   const source=which==='OLD'||which==='WRONG_SOURCE'?'这周有三天在晚上十点以后还在用手机。':actualSource;
   const first=await req('/messages',{mode:'FIRST_GOAL_BASELINE',expectedCaseVersion:v,formulationId:pfId,formulationVersion:pfVersion,content:source});
   expect(first.status,JSON.stringify(first.body)).toBe(201);
   const original=await req('/messages/first-goal-baseline-receipt');
   expect(original.body).toMatchObject({state:'AVAILABLE',messageId:first.body.id,content:source});
   const ref={type:'DIALOGUE_MESSAGE',id:first.body.id};
   const base={operation:'SAVE',problemFormulationId:pfId,problemFormulationVersion:pfVersion,baselineRefs:[ref],
      targetDescription:'不再只要求孩子听话，减少真实睡前争执',observationMethod:'记录实际争执次数',observationWindow:'下一周',protectiveConditions:protections,parentActions:['我会睡前商量计划'],reviewPoint:'周日',
      dependencyRefs:[...formulation.dependencyRefs,{type:'EVIDENCE',evidence:ref}],participantResponsibilities:[]};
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
   const candidate=observation(actualSource,first.body);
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
   if(which==='SQL_POSITIVE') await direct(saved.body.goalId,saved.body.goalVersion,v);
   else expect((await req('/goals',{operation:'CONFIRM',goalId:saved.body.goalId,goalVersion:saved.body.goalVersion},v))).toMatchObject({status:200,body:{phase:'PLANNING'}});
   expect(await db(saved.body.goalId,saved.body.goalVersion)).toMatchObject({confirmation_state:'CONFIRMED',phase:'PLANNING',clarification:candidate});
 }finally{await pool.end();await ctx.cleanup();}
}
it.each(['OLD','V3','WRONG_SOURCE','SQL_POSITIVE','BLANK'] as const)('Goal M1.4 ordinary PG exact %s',async which=>runCase(which),60000);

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
