
// M1 exact combined HTTP / ordinary PG flow, from preserved real reproduction fixture.
// Review-only. Reuses setupDigitalUseConfirmedFormulationScenario from current-goal-read.test.ts lines 1-239.
import { intakeTestConsumer, prepareIntakeFixture, readIntakePublicationRef } from '../support/intake-publication.js';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { buildApp } from '../../apps/server/api/src/app.js';
import { goalFixtureRaw, withGoalFixtureObservation } from '../support/goal-v3-observation-fixture.js';
import { signToken } from '../../apps/server/api/src/auth/session-token.js';
import {
  auth, login,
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
  let intakeFixture:Awaited<ReturnType<typeof prepareIntakeFixture>>;
  let publicationCalls=0;
  const consumer=intakeTestConsumer(()=>intakeFixture);
  const app = await buildApp({ intakePublication:{
    ...consumer,authority:{...consumer.authority,selectCurrent:(...args)=>{
      publicationCalls++;return consumer.authority.selectCurrent(...args);
    }}
  } });
  await app.ready();
  let closingAdminPool = false;
  const adminPool = new pg.Pool({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] }).on(
    'error',
    (err: Error & { code?: string }) => {
      if ((isTearingDown || closingAdminPool) && err?.code === '57P01') return;
      throw err;
    }
  );
  const appPool=new pg.Pool({connectionString:process.env['DATABASE_URL']});
  try{intakeFixture=await prepareIntakeFixture(app,adminPool,appPool);}
  catch(error){await Promise.all([appPool.end(),adminPool.end(),app.close()]);throw error;}
  return {
    app,
    adminPool,
    retire:(code:string)=>intakeFixture.retire(code),
    publicationUseCount:()=>publicationCalls,
    close: async () => {
      closingAdminPool = true;
      await app.close();
      await Promise.all([adminPool.end(),appPool.end()]);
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
  opts: { direct?: boolean; completeA2010?: boolean; confirmFormulation?: boolean } = { completeA2010: true, confirmFormulation: true }
) {
  const shouldConfirm = opts.confirmFormulation ?? true;
  const shouldCompleteA2010 = opts.completeA2010 ?? true;
  await ensureCompliancePoliciesPublished();
  const harness = await buildGoalTestApp();
  const { app, adminPool } = harness;
  const label = randomUUID();

  const loginCode = 'm1-scene-'+label;
  const manager = await login(app,loginCode);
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
  await respond('01003', { state: 'KNOWN', selection: opts.direct?'B':'A' });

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
      manager,loginCode,retire:harness.retire,publicationUseCount:harness.publicationUseCount,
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
    manager,loginCode,retire:harness.retire,publicationUseCount:harness.publicationUseCount,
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




const vpath='/scene?view=PROBLEM_FORMULATION_RECHECK';
const careText='这周我轮晚班，睡前的约定有两天没能由我来提醒。';
const modes=['direct','changed','unknownThenChanged','declinedThenChanged','alreadyAtA2010','append','overlapResume','overlapDispute','overlapWait','retiredQuestion','revokeBefore','revokeAfter','severe01003'] as const;
const nodePath=(node:string)=>'/scene/nodes/'+node+'/responses';
const hasString=(x:unknown, text:string):boolean => typeof x==='string' ? x===text :
 Array.isArray(x)?x.some(y=>hasString(y,text)):x!==null&&typeof x==='object'?Object.values(x).some(y=>hasString(y,text)):false;

it.each(modes)('real 012 same-case recovery / %s',async mode=>{
  const direct=mode==='direct', consentMode=mode==='revokeBefore'||mode==='revokeAfter',
    manual=mode==='append'||mode.startsWith('overlap')||consentMode, historical=mode==='alreadyAtA2010';
  // No assumption that an UNDER_14 subject is authorized by an administration
  // consent. This is the original legal adult caregiver / 14-17 target.
  const c=await setupDigitalUseConfirmedFormulationScenario({direct,completeA2010:false,confirmFormulation:false});
  let consentId:string|undefined;
  let afterRetirementPublicationCalls:number|undefined;
  const {app,manager,caseId,familyId,targetPersonId,casePath,adminPool}=c;
  let token=manager.token;
  try{
    const origin=await app.listen({host:'127.0.0.1',port:0});
    async function request(path:string,body?:unknown,key?:string,version?:number, credentials=token, full=false){
      const headers:Record<string,string>={authorization:'Bearer '+credentials};
      if(body!==undefined){headers['content-type']='application/json';headers['idempotency-key']=key??randomUUID()}
      if(version!==undefined)headers['if-match']='"case-v'+version+'"';
      const r=await fetch(origin+(full?'':casePath)+path,{method:body===undefined?'GET':'POST',headers,...(body===undefined?{}:{body:JSON.stringify(body)})});
      const raw=await r.text();return {status:r.status,body:raw?JSON.parse(raw):null,cache:r.headers.get('Cache-Control')};
    }
    async function read(path:string){const r=await request(path);expect(r.status,JSON.stringify(r.body)).toBe(200);return r.body}
    async function okay(path:string,body:unknown,version?:number){const r=await request(path,body,undefined,version);expect([200,201],JSON.stringify(r.body)).toContain(r.status);return r.body}
    const q=async(sql:string,params:any[]=[caseId])=>(await adminPool.query(sql,params)).rows;
    const sqlSnap=`SELECT
      (select to_jsonb(c) from cases c where c.id=$1) c,
      (select jsonb_agg(to_jsonb(p) order by version) from problem_formulations p where p.case_id=$1) p,
      (select jsonb_agg(to_jsonb(a) order by a.id) from assertions a where a.case_id=$1) a,
      (select jsonb_agg(to_jsonb(o) order by o.id) from observations o where o.case_id=$1) o,
      (select jsonb_agg(to_jsonb(n) order by node_code) from scene_node_states n where n.case_id=$1) nodes,
      (select jsonb_agg(to_jsonb(a) order by a.id) from scene_artifacts a where a.case_id=$1) artifacts,
      (select jsonb_agg(to_jsonb(m) order by m.id) from dialogue_messages m where m.case_id=$1) messages,
      (select jsonb_agg(to_jsonb(g) order by g.goal_id,g.version) from goals g where g.case_id=$1) goals,
      (select jsonb_agg(to_jsonb(e) order by id) from case_events e where e.case_id=$1) events,
      (select jsonb_agg(to_jsonb(b) order by id) from business_audit_events b where b.family_id=$2) audits,
      (select jsonb_agg(to_jsonb(i) order by id) from idempotency_keys i where i.actor_account_id=$3) idem`;
    const snap=async()=> (await q(sqlSnap,[caseId,familyId,manager.accountId]))[0];
    async function cold(){
      const old=token,r=await request('/api/v1/auth/logout',{},undefined,undefined,old,true);expect(r.status).toBe(204);
      expect((await request(vpath,undefined,undefined,undefined,old)).status).toBe(401);
      const a=await request('/api/v1/auth/wechat',{code:c.loginCode},undefined,undefined,old,true);
      expect(a.status).toBe(200);expect(a.body.accountId).toBe(manager.accountId);expect(a.body.person.id).toBe(manager.personId);
      token=a.body.sessionToken;expect(token).not.toBe(old);
    }
    async function answer(node:string,response:unknown){
      const scene=await read('/scene'), n=scene.nodes.find((x:any)=>x.nodeCode===node);
      expect(n, 'missing real '+node).toBeTruthy();
      let pub={};
      if(node==='01002'||node==='01003'){
        const gate=await read('/scene/nodes/'+node);expect(typeof gate.content?.intakePublicationRef).toBe('string');
        pub={expectedIntakePublicationRef:gate.content.intakePublicationRef};
      }
      return request(nodePath(node),{targetPersonId,expectedCaseVersion:scene.caseVersion,expectedNodeRevision:n.revision,
        expectedScenePackageVersion:'v1',response,...pub});
    }
    const throughTimeline=async()=>{for(const [node,resp] of [
      ['A2003',{expectedDuration:{state:'KNOWN',minutesPerDay:90,certainty:'ESTIMATE'},reason:{state:'KNOWN',text:'希望睡前少争执'},
          priorMethods:{state:'UNKNOWN'},observedEffect:{state:'UNKNOWN'},difficulties:{state:'KNOWN',text:'睡前难以按约定停下来'}}],
      ['A2004',{decision:'YES'}],['A2005',{decision:'WILLING'}],['A2007',{timeline:{reviewDate:'2027-01-10',cadence:'weekly'}}]
    ] as const){
      const scene=await read('/scene');
      const n=scene.nodes.find((x:any)=>x.nodeCode===node);
      if(n?.status==='COMPLETED') continue; // historical answers must not be resubmitted.
      expect(scene.activeNodes.map((x:any)=>x.nodeCode)).toContain(node);
      const r=await answer(node,resp);expect(r.status,JSON.stringify(r.body)).toBe(200);
    }};
    let original=(await read('/problem-formulations/current')).current;
    expect(original.status).toBe('PRESENTED');const originalAuto=original.alternativeExplanations[0];
    let beforeManual:any;
    if(consentMode){
      const issued=await createConsentRequest(app,token,'m1-actual-pinned-'+randomUUID());
      expect(issued.statusCode,issued.body).toBe(201);
      const grant=await grantConsent(app,token,'m1-actual-pinned-'+randomUUID(),issued.json().requestId);
      expect(grant.statusCode,grant.body).toBe(201);consentId=grant.json().id;
      const p=await read('/problem-formulations/current');
      // Actual existing public correction pins a real valid Consent/version.
      // It is now a genuine dependency of this formula, not an assumed
      // general grant of another person or another processing purpose.
      const r=await request('/problem-formulations/'+p.current.version+'/corrections',{changes:{
        alternativeExplanations:p.current.alternativeExplanations,
        dependencyRefs:[...p.current.dependencyRefs,{type:'CONSENT',id:consentId,version:1}]
      }},undefined,p.caseVersion);
      expect(r.status,JSON.stringify(r.body)).toBe(201);
      original=(await read('/problem-formulations/current')).current;
    }
    if(manual){
      const p=await read('/problem-formulations/current');
      const list=mode==='append'?[...original.alternativeExplanations,{text:careText}]:[{text:careText}];
      const r=await request('/problem-formulations/'+original.version+'/corrections',{changes:{alternativeExplanations:list}},undefined,p.caseVersion);
      expect(r.status,JSON.stringify(r.body)).toBe(201);
      original=(await read('/problem-formulations/current')).current;
      expect(original.alternativeExplanations).toEqual(list);expect(original.userResponse.actorPersonId).toBe(manager.personId);
      beforeManual={items:list, actor:original.userResponse.actorPersonId, respondedAt:original.userResponse.respondedAt};
      expect(Date.parse(beforeManual.respondedAt)).toBeGreaterThan(0);
      const rows=await q(`SELECT e.occurred_at,e.actor_account_id,p.id,p.version,p.created_at
        FROM case_events e JOIN problem_formulations p ON p.family_id=e.family_id AND p.case_id=e.case_id
            AND p.version=(e.metadata->>'toFormulationVersion')::integer
        JOIN business_audit_events a ON a.family_id=e.family_id AND a.resource_id=p.id AND a.event_type=e.event_type
          AND a.actor_account_id=e.actor_account_id AND a.metadata=e.metadata
        WHERE e.case_id=$1 AND e.event_type='CASE_PROBLEM_FORMULATION_CORRECTED' AND p.id=$2`,[caseId,original.id]);
      expect(rows).toHaveLength(1);expect(rows[0].actor_account_id).toBe(manager.accountId);
      beforeManual.eventAt=new Date(rows[0].occurred_at).toISOString();
      beforeManual.createdAt=new Date(rows[0].created_at).toISOString();
    }
    const confirm=async()=>{const p=await read('/problem-formulations/current');
      const res=await okay('/problem-formulations/'+p.current.version+'/confirm',{},p.caseVersion);
      expect(res.current.status).toBe('CONFIRMED');expect(res.current.id).toBe(p.current.id);return res;};
    await confirm();
    if(direct)expect((await read(vpath)).status).toBe('UNAVAILABLE');
    if(consentId)expect((await read('/problem-formulations/current')).current.dependencyRefs)
      .toEqual(expect.arrayContaining([{type:'CONSENT',id:consentId,version:1}]));
    if(!direct){
      const stableEmotion=await q("select * from assertions where case_id=$1 and content like 'DUA:v1:01002.emotion:%' order by id");
      if(mode==='unknownThenChanged'||mode==='declinedThenChanged'){
        const state=mode==='unknownThenChanged'?'UNKNOWN':'DECLINED';const r=await answer('01003',{state});
        expect(r.status).toBe(200);expect((await read(vpath)).status).toBe('UNAVAILABLE');
        const h=await q("select content from assertions where case_id=$1 and content like 'DUA:v1:01003.family_relationship:%'");
        expect(h.some(x=>x.content.endsWith(JSON.stringify({state})))).toBe(true);
      }
      if(mode==='severe01003'){
        const severe=await answer('01003',{state:'KNOWN',selection:'F'});
        expect(severe.status,JSON.stringify(severe.body)).toBe(200);
        expect(severe.body.nodes.map((n:any)=>n.nodeCode)).toContain('01006');
        expect((await read(vpath)).status).toBe('UNAVAILABLE');
        expect((await snap()).p).toHaveLength(1);
        expect((await snap()).c.phase).not.toBe('PLANNING');return;
      }
      expect((await answer('01003',{state:'KNOWN',selection:'B'})).status).toBe(200);
      if(mode==='retiredQuestion'){
        const stillValid=await read('/scene/nodes/01003');
        const oldScene=await read('/scene'),node=oldScene.nodes.find((n:any)=>n.nodeCode==='01003');
        expect(typeof stillValid.content.intakePublicationRef).toBe('string');
        await c.retire('01003'); // actual original professional fixture retirement
        const oldPrompt=await request('/scene/nodes/01003');
        expect(oldPrompt.status===200?oldPrompt.body.content?.intakePublicationRef===undefined:
          [409,422,503].includes(oldPrompt.status)).toBe(true);
        const beforeStale=await snap();
        const oldAnswer=await request(nodePath('01003'),{
          targetPersonId,expectedCaseVersion:oldScene.caseVersion,expectedNodeRevision:node.revision,
          expectedScenePackageVersion:'v1',expectedIntakePublicationRef:stillValid.content.intakePublicationRef,
          response:{state:'KNOWN',selection:'A'}
        },randomUUID());
        expect([409,422,503]).toContain(oldAnswer.status);
        const stale=await snap();
        for(const name of ['a','o','nodes','p','c','artifacts','events','audits'] as const)expect(stale[name]).toEqual(beforeStale[name]);
        afterRetirementPublicationCalls=c.publicationUseCount();
      }
      expect(await q("select * from assertions where case_id=$1 and content like 'DUA:v1:01002.emotion:%' order by id")).toEqual(stableEmotion);
      const held=await snap();expect(held.c.phase).toBe('GOALS');
      expect(held.p.at(-1)).toMatchObject({id:original.id,status:'CONFIRMED',review_state:'NEEDS_REVIEW'});
      const oldConfirm=await request('/problem-formulations/'+original.version+'/confirm',{},undefined,held.c.version);
      expect(oldConfirm.status).toBe(409);
      if(historical){await throughTimeline();const stop=await answer('A2010',{action:'GENERATE_SUMMARY'});
        expect(stop.status).toBe(409);expect(stop.body.code).toBe('PROBLEM_FORMULATION_REQUIRED');await cold();}
      const before=await snap(),opt=await request(vpath);expect(opt.status).toBe(200);expect(opt.cache).toMatch(/private.*no-store/);
      if(mode==='retiredQuestion')expect(c.publicationUseCount()).toBe(afterRetirementPublicationCalls);
      const v=opt.body;expect(v).toMatchObject({status:'AVAILABLE',caseId,targetPersonId,formulationId:original.id,formulationVersion:original.version,
        manualReview:mode==='append'?'PRESERVABLE_APPEND':manual?'SEPARATE_REVIEW_REQUIRED':'AUTOMATIC_ONLY'});
      expect(v.allowedActions).toEqual(['RECHECK_PROBLEM_FORMULATION']);
      expect(v.currentBasis.alternativeExplanations[0]).not.toBe(originalAuto.text);
      expect(JSON.stringify(v.currentBasis)).not.toContain(careText);
      expect(await read(vpath)).toEqual(v);expect(await snap()).toEqual(before);
      if(manual)expect(hasString(v,careText)).toBe(true);
      const envelope={targetPersonId,expectedCaseVersion:v.caseVersion,expectedNodeRevision:v.nodeRevision,expectedScenePackageVersion:'v1',
        response:{action:'RECHECK_PROBLEM_FORMULATION',expectedFormulationId:v.formulationId,expectedFormulationVersion:v.formulationVersion,
          manualReviewAction:manual&&mode!=='append'?'REVIEW_SEPARATELY':'RECHECK_CURRENT_BASIS'}};
      if(mode==='changed'){
        const malformedQueries=[vpath+'&view=PROBLEM_FORMULATION_RECHECK',vpath+'&v%69ew=A2001_AFTER_ADVICE',vpath+'&extra=1',vpath+'&%5F%5Fproto%5F%5F=no','/scene?view=&view=PROBLEM_FORMULATION_RECHECK'];
        for(const p of malformedQueries){const a=await request(p);expect(a.status).toBe(422);expect(a.cache).toMatch(/private.*no-store/)}
        for(const [n,b] of [
          ['A2001',envelope],['01002',envelope],['01003',{...envelope,expectedSelectionRevision:1}],
          ['01003',{...envelope,response:{...envelope.response,state:'KNOWN',selection:'B'}}],
          ['01003',{...envelope,response:{...envelope.response,reviewDecision:'MATERIAL_CHANGE'}}],
          ['01003',{...envelope,response:{...envelope.response,manualReviewAction:'XX'}}],
          ['01003',{...envelope,response:{...envelope.response,manualReviewAction:undefined}}]
        ] as const){const r=await request(nodePath(n),b);expect(r.status).toBe(422)}
        expect(await snap()).toEqual(before);
      }
      if(mode==='revokeBefore'){
        const revoked=await revokeConsent(app,token,'m1-actual-revoke',consentId!);
        expect(revoked.statusCode,revoked.body).toBe(200);
        const gone=await request(vpath);expect(gone.status===200?gone.body.status==='UNAVAILABLE':[404,409].includes(gone.status)).toBe(true);
        const held=await snap();
        const denied=await request(nodePath('01003'),envelope,randomUUID());
        expect([404,409,422]).toContain(denied.status);
        const after=await snap();expect(after.p).toEqual(held.p);expect(after.c.phase).not.toBe('PLANNING');
        expect(after.a).toEqual(held.a);expect(after.nodes).toEqual(held.nodes);return;
      }
      const key=randomUUID();
      const attempt=()=>request(nodePath('01003'),envelope,key);
      const replies=mode==='changed'?await Promise.all([attempt(),attempt()]):[await attempt()];
      for(const rr of replies){expect(rr.status,JSON.stringify(rr.body)).toBe(200);expect(rr.body.caseId).toBe(caseId);}

      if(mode==='retiredQuestion')expect(c.publicationUseCount()).toBe(afterRetirementPublicationCalls);
      const state=await snap();expect(state.c.phase).toBe('PROBLEM_FORMULATION');expect(state.p.length).toBe(before.p.length+1);
      expect(state.p.at(-1)).toMatchObject({supersedes_version:original.version,status:'PRESENTED',review_state:'CURRENT'});
      expect(state.p.find((p:any)=>p.id===original.id).status).toBe('SUPERSEDED');
      const heldNode=(s:any)=>s.nodes.find((n:any)=>n.node_code==='01003');
      expect(heldNode(state)).toEqual(heldNode(before));expect(state.a).toEqual(before.a);expect(state.o).toEqual(before.o);
      if(manual){
        expect(state.p.find((p:any)=>p.id===original.id).alternative_explanations).toEqual(beforeManual.items);
        // C02 reference-only preservation: NOT a second immutable copy of
        // old authored text, not a new finding, cache, or audit payload.
        expect(JSON.stringify(state.p.at(-1))).not.toContain(careText);
        for(const k of ['events','audits','idem'] as const){
          const fresh=(state[k]??[]).filter((x:any)=>!(before[k]??[]).some((old:any)=>old.id===x.id));
          expect(JSON.stringify(fresh)).not.toContain(careText);
        }
      }
      const pv=await read(vpath);expect(pv.status).toBe('PRESENTED_RECHECK');expect(pv.formulationVersion).toBe(state.p.at(-1).version);
      expect(pv).not.toHaveProperty('allowedActions');
      const pf=(await read('/problem-formulations/current')).current;
      if(mode==='append'){
        expect(pf.alternativeExplanations[0]).not.toEqual(originalAuto);
        expect(pv.items).toContainEqual({kind:'RETAINED_APPEND',text:careText,
          originalRecordedAt:beforeManual.eventAt,attribution:'SELF'});
        expect(hasString(pv,manager.accountId)).toBe(false);
      }else if(manual){
        expect(pv.items).toContainEqual({kind:'SEPARATE_REVIEW',text:careText,
          originalRecordedAt:beforeManual.eventAt,attribution:'SELF'});
        expect(pf.alternativeExplanations[0]).not.toEqual({text:careText});
      }
      if(mode==='revokeAfter'){
        const revoked=await revokeConsent(app,token,'m1-actual-revoke-after',consentId!);
        expect(revoked.statusCode,revoked.body).toBe(200);
        const held=await snap(),gone=await request(vpath);
        expect(gone.status===200?gone.body.status==='UNAVAILABLE':[404,409].includes(gone.status)).toBe(true);
        const denied=await request(nodePath('01003'),envelope,key);
        expect([404,409,422]).toContain(denied.status);
        const now=await snap();expect(now.p).toEqual(held.p);expect(now.c.phase).not.toBe('PLANNING');return;
      }
      const replay=await request(nodePath('01003'),envelope,key);expect(replay.status).toBe(200);
      expect(replay.body.caseVersion).toBe((await read('/scene')).caseVersion);expect(await snap()).toEqual(state);
      const staleKey=randomUUID();
      const stale=await request(nodePath('01003'),envelope,staleKey);expect(stale.status).toBe(409);
      const afterStale=await snap();
      // The shared owner may keep a resolved 4xx idempotency receipt. It is
      // not a business write, and may never be a second successful receipt.
      const withoutIdem=(x:any)=>{const {idem,...business}=x;return business;};
      expect(withoutIdem(afterStale)).toEqual(withoutIdem(state));
      expect((afterStale.idem??[]).filter((x:any)=>x.idempotency_key===staleKey && x.response_status<400)).toHaveLength(0);
      const mismatch=await request(nodePath('01003'),{...envelope,response:{...envelope.response,manualReviewAction:envelope.response.manualReviewAction==='REVIEW_SEPARATELY'?'RECHECK_CURRENT_BASIS':'REVIEW_SEPARATELY'}},key);
      expect(mismatch.status).toBe(409);expect(mismatch.body.code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');expect(await snap()).toEqual(afterStale);
      if(mode==='overlapWait'){await cold();expect((await read(vpath)).status).toBe('PRESENTED_RECHECK');expect((await snap()).c.phase).toBe('PROBLEM_FORMULATION');return;}
      if(mode==='overlapDispute'){const r=await okay('/problem-formulations/'+pf.version+'/dispute',{note:'这不是我的意思，我想保留不同意见。'},state.c.version);
        expect(r.current.status).toBe('DISPUTED');expect((await snap()).c.phase).not.toBe('PLANNING');return;}
      if(mode==='overlapResume'){await okay('/problem-formulations/'+pf.version+'/corrections',{changes:{
        alternativeExplanations:[...pf.alternativeExplanations,{text:'这次我想补充：轮班和睡前提醒是两件事。'}]}},state.c.version);}
      await confirm();
      if(manual){
        await cold();
        const reread=await read(vpath);
        expect(reread.status).toBe('PRESENTED_RECHECK');
        expect(reread.items).toContainEqual({kind:mode==='append'?'RETAINED_APPEND':'SEPARATE_REVIEW',
          text:careText,originalRecordedAt:beforeManual.eventAt,attribution:'SELF'});
      }
    }
    await throughTimeline();
    const summary=await answer('A2010',{action:'GENERATE_SUMMARY'});expect(summary.status,JSON.stringify(summary.body)).toBe(200);
    expect(summary.body.activeNodes.map((n:any)=>n.nodeCode)).toEqual(expect.arrayContaining(['A3000','A4001']));
    const accepted=(await read('/problem-formulations/current')).current;
    expect(accepted.status).toBe('CONFIRMED');expect(accepted.reviewState).toBe('CURRENT');
    // Use the exact combined branch's actual V3 factory, original own-source
    // marker, explicit adoption and formal independent confirmation.
    const currentVersion=(await read('/scene')).caseVersion;
    const b=await okay('/messages',{mode:'FIRST_GOAL_BASELINE',expectedCaseVersion:currentVersion,formulationId:accepted.id,
      formulationVersion:accepted.version,content:goalFixtureRaw});
    const receipt=await read('/messages/first-goal-baseline-receipt');
    expect(receipt).toMatchObject({state:'AVAILABLE',messageId:b.id,formulationVersion:accepted.version,recordedAt:b.recordedAt,content:goalFixtureRaw});
    const evidence={type:'DIALOGUE_MESSAGE' as const,id:b.id};
    const base={
      operation:'SAVE',problemFormulationId:accepted.id,problemFormulationVersion:accepted.version,
      clarification:{"statementVersion":"PERSONAL_GOAL_V2","intent":"OBSERVABLE_CHANGE","observableChange":"睡前实际争执次数减少","reduction":"NO",
        "protections":{"sleep":{"kind":"PROVIDED","index":1,"condition":"Usual bedtime stays unchanged.","caregiverAction":"I stop my own prompt before bedtime.","observation":"Record usual bedtime."},
          "necessaryLearningOrContact":{"kind":"PROVIDED","index":2,"condition":"Necessary learning and family contact stay available.","caregiverAction":"I keep essential access available.","observation":"Check whether an essential contact or task was missed."},
          "familyConflict":{"kind":"PROVIDED","index":3,"condition":"Pause discussion when disagreement escalates.","caregiverAction":"I pause my own discussion when conflict increases.","observation":"Record whether we stopped the discussion as agreed."}}} as const,
      targetDescription:'睡前实际争执次数减少',observationMethod:'Track bedtime, actual conflict, and required-study access.',
      observationWindow:'14 days',protectiveConditions:['Preserve schoolwork and necessary family contact.',
        'Usual bedtime stays unchanged.','Necessary learning and family contact stay available.','Pause discussion when disagreement escalates.'],
      parentActions:['睡前提前商量安排'],reviewPoint:'Review after 14 days.',
      baselineRefs:[evidence],dependencyRefs:[...accepted.dependencyRefs,{type:'EVIDENCE',evidence}],participantResponsibilities:[],
    };
    const saved=await okay('/goals',withGoalFixtureObservation(base,{id:b.id,recordedAt:receipt.recordedAt}),currentVersion);
    const goal=await okay('/goals',{operation:'CONFIRM',goalId:saved.goalId,goalVersion:saved.goalVersion},saved.caseVersion);expect(goal).toBeTruthy();
    const end=await snap();expect(end.c.phase).toBe('PLANNING');expect(end.goals.find((g:any)=>g.goal_id===saved.goalId&&g.version===saved.goalVersion)).toMatchObject({confirmation_state:'CONFIRMED'});
    await cold();const out=await read('/goals/current');expect(out.goal).toMatchObject({goalId:saved.goalId,goalVersion:saved.goalVersion,confirmationState:'CONFIRMED',boundFormulation:{state:'AVAILABLE',formulationId:accepted.id,formulationVersion:accepted.version}});
    expect((await snap()).c.phase).toBe('PLANNING');
    if(mode==='retiredQuestion')expect(c.publicationUseCount()).toBe(afterRetirementPublicationCalls);
  }finally{await c.cleanup();}
},120000);
