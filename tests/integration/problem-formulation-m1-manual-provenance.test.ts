
// Prepared test only: not a product change. No automatic execution.

// Review-only. Reuses setupDigitalUseConfirmedFormulationScenario from current-goal-read.test.ts lines 1-239.
import { buildIntakeFixtureApp, readIntakePublicationRef } from '../support/intake-publication.js';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import {verifyToken} from '../../apps/server/api/src/auth/session-token.js';
import {withRlsTransaction} from '../../apps/server/api/src/db/tx.js';
import {readDigitalUseRecheckFamilyEvidence,buildDigitalUseProblemFormulationRecheckDraft,revalidateDigitalUseRecheckFamilyEvidence} from '../../apps/server/api/src/services/digital-use-problem-formulation.js';
import {readDigitalUseRecheckFormulationMetadata,readDigitalUseManualReview,recheckDigitalUseProblemFormulation} from '../../apps/server/api/src/services/problem-formulations.js';
import {type EvidenceRef} from '@xiaoshuyin/domain';

import { afterAll, beforeAll, expect, it } from 'vitest';


import {
  auth, login,
  commandHeaders,
  createFamily,
  createConsentRequest,grantConsent,revokeConsent,
  createMember,

} from '../setup/api.js';

import { createCase } from '../setup/participation.js';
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

  const member=await createMember(app,manager.token,familyId,label,{ageBand:'MINOR_14_17',ageBandSource:'OTHER_MEMBER_RELAY'});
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
      manager,loginCode,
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
    manager,loginCode,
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




// Private runnable draft; deploy nowhere. DTO test pointers below must be set to
// the eventual exact 012 DTO fields; no recursive text search to pair note and clock.
const m1Modes=['append','appendTwice','replaceCorrect','replaceDispute','deleteWait','duplicate','risk','consentBefore','consentAfter','sceneFitConsentBefore','partialDelete','partialEdit','reorder','duplicateHistorical','duplicateReduction','postRefPartialDelete'] as const;
const ownText='本次合成家长还想核对自己的排班是否影响晚间安排。';
const extraText='另一次补充：周三晚上由我接孩子。';
const editedText='周三安排变了，改由我周四接孩子。';
const oldAuto='情绪、家庭关系、学习压力或作息变化也可能影响日常生活，目前还不能判断它们各自的作用。';
const nextAuto='本次评估记录了亲子沟通或冲突。请核对这些线索，以及学习压力或作息变化，是否更能解释目前的困难。';
const rv='/scene?view=PROBLEM_FORMULATION_RECHECK',n03='/scene/nodes/01003/responses';
function pointer(obj:any,ptr:string){if(!ptr.startsWith('/'))throw Error('DTO pointer must be absolute');return ptr.slice(1).split('/').reduce((o,k)=>o?.[k.replaceAll('~1','/').replaceAll('~0','~')],obj);}
function checkOrigin(view:any,text:string,clock:string){
  // Concrete tuple, not timestamps anywhere in two unrelated items.
  const spec={items:'/items',text:'/text',originalRecordedAt:'/originalRecordedAt',attribution:'/attribution',self:'SELF'};

  const items=pointer(view,spec.items);expect(Array.isArray(items)).toBe(true);
  const copy=items.filter((i:any)=>pointer(i,spec.text)===text);
  expect(copy).toHaveLength(1);
  expect(Date.parse(pointer(copy[0],spec.originalRecordedAt))).toBe(Date.parse(clock));
  expect(pointer(copy[0],spec.attribution)).toBe(spec.self);
}
it.each(m1Modes)('C02 reference-only same-case HTTP originals and actual internal central: %s',async mode=>{
  const consentMode=mode==='consentBefore'||mode==='consentAfter'||mode==='sceneFitConsentBefore';
  const complex=['partialDelete','partialEdit','reorder','duplicateHistorical','duplicateReduction'].includes(mode);
  // The composed exact tree must exercise the real registered 012 HTTP
  // route; standalone 008 tests still use the existing protected internal
  // owner seam because their original source tree precedes the 012 route.
  const realPublic=process.env['M1_C02_REAL_PUBLIC']==='1';
  const append=mode==='append'||mode==='appendTwice'||mode==='risk'||mode==='postRefPartialDelete'||consentMode;
  const fx=await setupDigitalUseConfirmedFormulationScenario({confirmFormulation:false,completeA2010:false});
  const {app,adminPool,casePath,caseId,familyId,manager,targetPersonId}=fx;
  const pool=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    const origin=await app.listen({host:'127.0.0.1',port:0});
    let token=manager.token;
    const actor={accountId:manager.accountId,personId:manager.personId};
    const context={...actor,familyId,purpose:'FAMILY_MANAGEMENT'};
    const supplier=async(tx:any,args:any)=>{
      const input={familyId,caseId,targetPersonId,actorPersonId:actor.personId,actorAccountId:actor.accountId,
        mode:'locked-write' as const,originalAssessmentRefs:args.originalAssessmentRefs,
        authorizeAdditionalProcessingPersons:args.authorizeAdditionalProcessingPersons};
      const r=await readDigitalUseRecheckFamilyEvidence(tx,input);
      if(!r.ok){console.log('strict-source',r);return null}
      const selected=r.snapshot.selected, toRef=(row:any):EvidenceRef=>({type:'ASSERTION',id:row.id});
      return {content:buildDigitalUseProblemFormulationRecheckDraft(r.sources),triageOutcome:r.triage.outcome,
        authorizedTriageRefs:selected.filter(x=>x.subject_kind==='TARGET').map(toRef),
        current01003Refs:selected.filter(x=>x.field_code==='01003.family_relationship').map(toRef),
        nextSourceActivationAt:r.snapshot.earliestChangeAt,
        assertCurrentSettlement:(client:any)=>client===tx?revalidateDigitalUseRecheckFamilyEvidence(tx,input,r.snapshot):Promise.resolve(false)};
    };
    async function http(path:string,body?:any,key?:string,ver?:number,using=token){
      // Independent service fixture for not-yet-wired 012 endpoint only.
      // All ordinary GET/corrections/confirm/dispute and real 01003 answer use TCP.
      if(!realPublic&&path===rv){
        const session=verifyToken(using,TEST_SESSION_SECRET,-1);
        if(!session)return {code:401,data:null,cache:null};
        // The real old-session proof is done using the ordinary current route below.
        const data=await withRlsTransaction(pool,context,async tx=>{
          const h=await readDigitalUseRecheckFormulationMetadata(tx,{familyId,caseId});
          if(!h)return {status:'UNAVAILABLE'};
          const scope={...actor,actor,familyId,caseId,formulationId:h.id,formulationVersion:h.version,releaseAt:new Date()};
          let candidate;
          if(h.status==='CONFIRMED'&&h.reviewState==='NEEDS_REVIEW'){
            const r=await readDigitalUseRecheckFamilyEvidence(tx,{familyId,caseId,targetPersonId,actorPersonId:actor.personId,actorAccountId:actor.accountId,mode:'read-only',originalAssessmentRefs:h.originalAssessmentRefs});
            if(!r.ok||r.triage.outcome!=='A2003')return {status:'UNAVAILABLE'}
            candidate=buildDigitalUseProblemFormulationRecheckDraft(r.sources);
          }
          const p=await readDigitalUseManualReview(tx,{...scope,...(candidate?{candidate}:{})});
          if(!p)return {status:'UNAVAILABLE'};
          return {...p,status:candidate?'AVAILABLE':'PRESENTED_RECHECK',formulationId:h.id,formulationVersion:h.version,targetPersonId};
        });
        const r=await fetch(origin+casePath+'/scene',{headers:{authorization:'Bearer '+using}});
        if(r.status!==200)return {code:r.status,data:null,cache:null};
        const view:any=await r.json();
        return {code:200,data:{...data,caseVersion:view.caseVersion,nodeRevision:view.nodes.find((x:any)=>x.nodeCode==='01003')?.revision},cache:null};
      }
      if(!realPublic&&path===n03&&body?.response?.action==='RECHECK_PROBLEM_FORMULATION'){
        const session=verifyToken(using,TEST_SESSION_SECRET,-1);
        if(!session)return {code:401,data:null,cache:null};
        try {
          const r=await recheckDigitalUseProblemFormulation(pool,{actor,familyId,caseId,targetPersonId,session,
            scenePackageVersion:'v1',expectedCaseVersion:body.expectedCaseVersion,expectedNodeRevision:body.expectedNodeRevision,
            formulationId:body.response.expectedFormulationId,formulationVersion:body.response.expectedFormulationVersion,
            manualReviewAction:body.response.manualReviewAction,idempotencyKey:key??randomUUID()},async()=>{throw Error('LEGACY SUPPLIER invoked')},supplier);
          return {code:r.status===201?200:r.status,data:r.body,cache:null};
        }catch(e:any){return {code:e.statusCode??500,data:{code:e.code,message:e.message},cache:null}}
      }
      const headers:Record<string,string>={authorization:'Bearer '+using};
      if(body!==undefined){headers['content-type']='application/json';headers['idempotency-key']=key??randomUUID()}
      if(ver!==undefined)headers['if-match']='"case-v'+ver+'"';
      const r=await fetch(origin+(path.startsWith('/api/')?'':casePath)+path,{method:body===undefined?'GET':'POST',headers,...(body===undefined?{}:{body:JSON.stringify(body)})});
      const t=await r.text();return {code:r.status,data:t?JSON.parse(t):null,cache:r.headers.get('cache-control')};
    }
    async function get(path:string){const r=await http(path);expect(r.code,JSON.stringify(r.data)).toBe(200);return r.data}
    async function cold(){const old=token;
      expect((await http('/api/v1/auth/logout',{},undefined,undefined,old)).code).toBe(204);
      expect((await http(rv,undefined,undefined,undefined,old)).code).toBe(401);
      const r=await http('/api/v1/auth/wechat',{code:fx.loginCode},undefined,undefined,old);expect(r.code).toBe(200);
      expect(r.data.accountId).toBe(manager.accountId);expect(r.data.person.id).toBe(manager.personId);token=r.data.sessionToken;expect(token).not.toBe(old)}
    const sql=async(query:string,params:any[])=>(await adminPool.query(query,params)).rows;
    const snap=async()=>(await sql(`SELECT (SELECT to_jsonb(c) FROM cases c WHERE c.id=$1) c,
      (SELECT jsonb_agg(to_jsonb(p) ORDER BY version) FROM problem_formulations p WHERE p.case_id=$1) pf,
      (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM case_events e WHERE e.case_id=$1) ev,
      (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM business_audit_events a WHERE a.family_id=$2) ba,
      (SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM assertions a WHERE a.case_id=$1) assertions,
      (SELECT jsonb_agg(to_jsonb(o) ORDER BY id) FROM observations o WHERE o.case_id=$1) observations,
      (SELECT to_jsonb(n) FROM scene_node_states n WHERE n.case_id=$1 AND node_code='01003') node,
      (SELECT count(*)::int FROM idempotency_keys WHERE actor_account_id=$3 AND command_type='PROBLEM_FORMULATION_REVIEW_RESOLVE' AND response_status BETWEEN 200 AND 299) successful_receipts`,[caseId,familyId,manager.accountId]))[0];
    const current=()=>get('/problem-formulations/current');
    const acts:(()=>Promise<any>)[]=[];
    const tc=(s:string)=>({text:s});
    async function correct(items:{text:string}[],deps?:any[],expectedRaw=items){
      const before=await current(),url='/problem-formulations/'+before.current.version+'/corrections',k=randomUUID(),payload={changes:{alternativeExplanations:items,...(deps?{dependencyRefs:deps}:{}),...(mode==='sceneFitConsentBefore'?{sceneFit:'孩子晚间使用手机影响睡眠'}:{})}};
      acts.push(()=>http(url,payload,k,before.caseVersion));
      const r=await acts.at(-1)!();expect(r.code,JSON.stringify(r.data)).toBe(201);
      expect(r.data.current.alternativeExplanations).toEqual(expectedRaw);expect(r.data.current.userResponse.actorPersonId).toBe(manager.personId);
      const newrow=r.data.current;
      const ev=await sql(`SELECT e.id event_id,b.id audit_id, e.occurred_at=(b.occurred_at) AND e.occurred_at=p.created_at same_time,
        e.occurred_at orig, e.actor_account_id actor FROM problem_formulations p JOIN case_events e
        ON e.family_id=p.family_id AND e.case_id=p.case_id AND e.event_type='CASE_PROBLEM_FORMULATION_CORRECTED'
        AND e.metadata->>'toFormulationVersion'=p.version::text JOIN business_audit_events b ON b.family_id=e.family_id
        AND b.resource_type='PROBLEM_FORMULATION' AND b.resource_id=p.id AND b.event_type=e.event_type
        AND b.actor_account_id=e.actor_account_id AND b.metadata->>'version'=e.metadata->>'version'
        WHERE p.case_id=$1 AND p.id=$2 AND e.metadata->>'fromFormulationVersion'=p.supersedes_version::text`,[caseId,newrow.id]);
      expect(ev).toHaveLength(1);expect(ev[0]).toMatchObject({same_time:true,actor:manager.accountId});
      return {id:newrow.id,version:newrow.version,stamp:new Date(ev[0].orig).toISOString(),event:ev[0].event_id};
    }
    async function confirm(){const x=await current(),url='/problem-formulations/'+x.current.version+'/confirm',k=randomUUID();
      acts.push(()=>http(url,{},k,x.caseVersion));const r=await acts.at(-1)!();expect(r.code,JSON.stringify(r.data)).toBe(200);expect(r.data.current).toMatchObject({id:x.current.id,version:x.current.version,status:'CONFIRMED'});return r.data}
    const first=(await current()).current;expect(first.alternativeExplanations).toEqual([tc(oldAuto)]);
    const items=append||complex?[tc(oldAuto),tc(ownText)]:mode==='deleteWait'?[tc(oldAuto),tc(ownText)]:mode==='duplicate'?[tc(oldAuto),tc(nextAuto)]:[tc(ownText)];
    let consentId:string|undefined;
    if(consentMode){
      const request=await createConsentRequest(app,token,'c02-'+randomUUID());
      expect(request.statusCode,request.body).toBe(201);
      const grant=await grantConsent(app,token,'c02-'+randomUUID(),request.json().requestId);
      expect(grant.statusCode,grant.body).toBe(201);
      consentId=grant.json().id;
      // The ordinary approved contract allows explicitly pinning a real
      // active Consent as an extra formulation dependency. This is not
      // permission to perform an under-14 assessment.
      await correct(first.alternativeExplanations,[...first.dependencyRefs,{type:'CONSENT',id:consentId,version:1}]);
    }
    const firstOrigin=await correct(items), secondOrigin=mode==='appendTwice'||complex?await correct([...items,tc(extraText)]):mode==='deleteWait'?await correct([tc(oldAuto)]):undefined;
    let thirdOrigin:Awaited<ReturnType<typeof correct>>|undefined;
    if(mode==='partialDelete')thirdOrigin=await correct([tc(oldAuto),tc(ownText)]);
    if(mode==='partialEdit')thirdOrigin=await correct([tc(oldAuto),tc(ownText),tc(editedText)]);
    if(mode==='reorder')thirdOrigin=await correct([tc(oldAuto),tc(extraText),tc(ownText)]);
    if(mode==='duplicateHistorical'||mode==='duplicateReduction')thirdOrigin=await correct([tc(oldAuto),tc(ownText),tc(extraText),tc(ownText)]);
    if(mode==='duplicateReduction')await correct([tc(oldAuto),tc(ownText),tc(extraText)]);
    if(complex){
      const prior=await current();
      const expected=mode==='partialDelete'?[tc(oldAuto),tc(ownText)]:
        mode==='partialEdit'?[tc(oldAuto),tc(ownText),tc(editedText)]:
        mode==='reorder'?[tc(oldAuto),tc(extraText),tc(ownText)]:
        mode==='duplicateHistorical'?[tc(oldAuto),tc(ownText),tc(extraText),tc(ownText)]:[tc(oldAuto),tc(ownText),tc(extraText)];
      expect(prior.current.alternativeExplanations).toEqual(expected);
    }
    function checkComplex(view:any){
      if(!complex)return;
      const items=view.items as {kind:string;text?:string}[];
      const find=(text:string)=>items.filter(x=>x.text===text);
      if(mode==='partialDelete'||mode==='partialEdit'){
        checkOrigin(view,ownText,firstOrigin.stamp);
        expect(find(ownText)[0]?.kind).toBe('RETAINED_APPEND');
        expect(find(extraText)).toEqual([]);
        expect(items.some(x=>x.kind==='REMOVED')).toBe(true);
        if(mode==='partialEdit'){checkOrigin(view,editedText,thirdOrigin!.stamp);expect(find(editedText)[0]?.kind).toBe('SEPARATE_REVIEW')}
      }else if(mode==='reorder'){
        checkOrigin(view,ownText,firstOrigin.stamp);checkOrigin(view,extraText,secondOrigin!.stamp);
        expect(find(ownText)[0]?.kind).toBe('SEPARATE_REVIEW');expect(find(extraText)[0]?.kind).toBe('SEPARATE_REVIEW');
        expect(items.some(x=>x.kind==='REMOVED')).toBe(false);
      }else{
        checkOrigin(view,extraText,secondOrigin!.stamp);
        expect(items.some(x=>x.kind==='UNAVAILABLE')).toBe(true);
        if(mode==='duplicateHistorical'){checkOrigin(view,ownText,firstOrigin.stamp);expect(find(ownText)[0]?.kind).toBe('SEPARATE_REVIEW')}
        else {expect(find(ownText)).toEqual([]);expect(items.some(x=>x.kind==='REMOVED')).toBe(true)}
      }
    }
    const old=await confirm(),oldId=old.current.id,oldVersion=old.current.version;

    const s=await get('/scene'),n=s.nodes.find((x:any)=>x.nodeCode==='01003');
    const question=await get('/scene/nodes/01003');expect(typeof question.content.intakePublicationRef).toBe('string');
    const b=await http(n03,{targetPersonId,expectedCaseVersion:s.caseVersion,expectedNodeRevision:n.revision,expectedScenePackageVersion:'v1',
      expectedIntakePublicationRef:question.content.intakePublicationRef,response:{state:'KNOWN',selection:mode==='risk'?'F':'B'}});
    expect(b.code,JSON.stringify(b.data)).toBe(200);
    if(mode==='risk'){
      const oldState=await snap(),scene=await get('/scene'),node=scene.nodes.find((x:any)=>x.nodeCode==='01003');
      const blocked=await get(rv);expect(blocked.status).toBe('UNAVAILABLE');
      const attempted=await http(n03,{targetPersonId,expectedCaseVersion:scene.caseVersion,expectedNodeRevision:node.revision,
        expectedScenePackageVersion:'v1',response:{action:'RECHECK_PROBLEM_FORMULATION',expectedFormulationId:oldId,
          expectedFormulationVersion:oldVersion,manualReviewAction:'REVIEW_SEPARATELY'}});
      expect([409,422]).toContain(attempted.code);expect(await snap()).toEqual(oldState);
      return;
    }
    const base=await snap();expect(base.c.phase).toBe('GOALS');expect(base.pf.at(-1)).toMatchObject({id:oldId,review_state:'NEEDS_REVIEW'});
    const view=await get(rv);expect(view).toMatchObject({status:'AVAILABLE',manualReview:append&&!consentMode?'PRESERVABLE_APPEND':'SEPARATE_REVIEW_REQUIRED',formulationId:oldId,formulationVersion:oldVersion,targetPersonId});
    if(!complex&&mode!=='deleteWait'&&mode!=='duplicate')checkOrigin(view,ownText,firstOrigin.stamp);
    checkComplex(view);
    if(mode==='appendTwice'&&secondOrigin)checkOrigin(view,extraText,secondOrigin.stamp);
    if(mode==='deleteWait'){expect(view.items).toContainEqual({kind:'REMOVED'});expect(JSON.stringify(view.items)).not.toContain(ownText)}
    if(realPublic)expect((await http(rv)).cache).toMatch(/private.*no-store/);
    expect(await snap()).toEqual(base);
    const key=randomUUID(),action=append&&!consentMode?'RECHECK_CURRENT_BASIS':'REVIEW_SEPARATELY';
    const body={targetPersonId,expectedCaseVersion:view.caseVersion,expectedNodeRevision:view.nodeRevision,expectedScenePackageVersion:'v1',
      response:{action:'RECHECK_PROBLEM_FORMULATION',expectedFormulationId:oldId,expectedFormulationVersion:oldVersion,manualReviewAction:action}};
    const other={...body,response:{...body.response,manualReviewAction:action==='RECHECK_CURRENT_BASIS'?'REVIEW_SEPARATELY':'RECHECK_CURRENT_BASIS'}};
    const wrong=await http(n03,other);expect(wrong.code).toBe(409);expect(await snap()).toEqual(base);
    async function realConsentRevoke(expectedCurrentId:string){
      expect(consentId).toBeTruthy();
      const before=await snap();expect(before.pf.at(-1).id).toBe(expectedCurrentId);
      expect(before.pf.at(-1).dependency_refs).toContainEqual({type:'CONSENT',id:consentId,version:1});
      const rr=await revokeConsent(app,token,'c02-'+randomUUID(),consentId!);expect(rr.statusCode,rr.body).toBe(200);
      const state=await snap();
      for(const fn of [()=>http(rv),()=>http('/problem-formulations/current'),...acts,()=>http(n03,body,key)]){
        const r=await fn();expect(r.code).toBeLessThan(500);expect(JSON.stringify(r.data)).not.toContain(ownText);
      }
      const version=state.pf.at(-1).version;
      for(const [path,payload] of [
        ['/problem-formulations/'+version+'/confirm',{}],
        ['/problem-formulations/'+version+'/dispute',{note:'暂停'}],
        ['/problem-formulations/'+version+'/corrections',{changes:{alternativeExplanations:[tc(nextAuto),tc('另次说明')]}}]
      ] as const){
        const r=await http(path,payload,undefined,state.c.version);expect(r.code).toBeGreaterThanOrEqual(400);expect(r.code).toBeLessThan(500);
      }
      const fresh=await http(n03,body,randomUUID());expect(fresh.code).toBeGreaterThanOrEqual(400);expect(fresh.code).toBeLessThan(500);
      expect(await snap()).toEqual(state);
      await cold();expect(JSON.stringify(await http(rv))).not.toContain(ownText);
    }
    if(mode==='consentBefore'||mode==='sceneFitConsentBefore'){await realConsentRevoke(oldId);return}
    const started=await http(n03,body,key);expect(started.code,JSON.stringify(started.data)).toBe(200);
    const moved=await snap(),newF=moved.pf.at(-1);
    expect(moved.pf).toHaveLength(base.pf.length+1);expect(moved.successful_receipts).toBe(base.successful_receipts+1);
    expect(newF).toMatchObject({status:'PRESENTED',review_state:'CURRENT',supersedes_version:oldVersion,user_response:null,confirmed_at:null,confirmed_by_person_id:null});
    expect(moved.pf.find((r:any)=>r.id===oldId).alternative_explanations).toEqual(old.current.alternativeExplanations);
    expect(moved.c.phase).toBe('PROBLEM_FORMULATION');expect(moved.c.version).toBe(base.c.version+1);expect(moved.node).toEqual(base.node);
    expect(moved.assertions).toEqual(base.assertions);expect(moved.observations).toEqual(base.observations);
    expect(newF.alternative_explanations).toEqual([tc(nextAuto)]); // frozen clinical candidate; retained text via exact reference
    const newEvents=moved.ev.filter((e:any)=>!base.ev.some((a:any)=>a.id===e.id));
    const newAudits=moved.ba.filter((e:any)=>!base.ba.some((a:any)=>a.id===e.id));
    expect(newEvents.map((e:any)=>e.event_type)).toEqual(['CASE_PROBLEM_FORMULATION_CORRECTED']);
    expect(newAudits.filter((e:any)=>e.event_type==='CASE_PROBLEM_FORMULATION_MATERIAL_CHANGE_RESOLVED'&&e.resource_id===newF.id)).toHaveLength(1);
    expect(JSON.stringify(newAudits)).not.toContain(ownText);expect(JSON.stringify(newEvents)).not.toContain(ownText);
    const pv=await get(rv);expect(pv).toMatchObject({status:'PRESENTED_RECHECK',formulationId:newF.id,formulationVersion:newF.version});
    expect(JSON.stringify(pv)).not.toContain(manager.accountId);
    if(!complex&&mode!=='deleteWait'&&mode!=='duplicate')checkOrigin(pv,ownText,firstOrigin.stamp);
    checkComplex(pv);
    const currentNew=(await current()).current;
    const expectedNotes=mode==='partialDelete'||mode==='partialEdit'?[tc(ownText)]:
      mode==='duplicateHistorical'||mode==='duplicateReduction'?[tc(extraText)]:complex?[]:
      append?[tc(ownText),...(secondOrigin?[tc(extraText)]:[])]:[];
    expect(currentNew.alternativeExplanations).toEqual([tc(nextAuto),...expectedNotes]);
    if(complex){
      const durable=await sql("SELECT response_body FROM idempotency_keys WHERE actor_account_id=$1 AND command_type='PROBLEM_FORMULATION_REVIEW_RESOLVE' AND response_status=201",[manager.accountId]);
      expect(durable).toHaveLength(1);
      for(const text of [ownText,extraText,editedText]){
        expect(JSON.stringify(newF)).not.toContain(text);
        expect(JSON.stringify(newAudits)).not.toContain(text);
        expect(JSON.stringify(durable)).not.toContain(text);
      }
      // Retained origin references must point to the actual original
      // correction creation event/version, not the latest copied row.
      const mark=newAudits.find((x:any)=>x.event_type==='CASE_PROBLEM_FORMULATION_MATERIAL_CHANGE_RESOLVED').metadata.manualReview;
      for(const original of [firstOrigin,secondOrigin!]){
        const survived=mark.refs.filter((x:any)=>x.eventId===original.event&&x.kind!=='REMOVED');
        const absent=original===firstOrigin?mode==='duplicateReduction':mode==='partialDelete'||mode==='partialEdit';
        if(absent)expect(survived).toHaveLength(0);
        else expect(survived).toEqual([expect.objectContaining({id:original.id,version:original.version,eventId:original.event})]);
      }
    }
    expect((await http(n03,body,key)).code).toBe(200);expect(await snap()).toEqual(moved);
    expect((await http(n03,other,key)).data.code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');
    expect((await http(n03,body,randomUUID())).code).toBe(409);expect(await snap()).toEqual(moved);

    if(mode==='consentAfter'){await realConsentRevoke(newF.id);return}
    const revokedSession=token;await cold();
    expect((await http('/problem-formulations/current',undefined,undefined,undefined,revokedSession)).code).toBe(401);
    const oldReplay=await http(n03,body,key,undefined,revokedSession);expect(oldReplay.code).toBe(401);
    const coldView=await get(rv);expect(coldView.status).toBe('PRESENTED_RECHECK');checkComplex(coldView);expect(await current()).toMatchObject({current:{id:newF.id,status:'PRESENTED'}});
    if(mode==='deleteWait'){expect(await snap()).toEqual(moved);return}
    if(mode==='replaceDispute'){const r=await http('/problem-formulations/'+newF.version+'/dispute',{note:'我想保留不同意见。'},undefined,moved.c.version);
      expect(r.code).toBe(200);expect(r.data.current.status).toBe('DISPUTED');await cold();expect((await current()).current.status).toBe('DISPUTED');expect((await snap()).c.phase).toBe('PROBLEM_FORMULATION');return}
    if(mode==='append'){
      const v=await current();
      const unchanged=await http('/problem-formulations/'+v.current.version+'/corrections',{changes:{alternativeExplanations:v.current.alternativeExplanations}},undefined,v.caseVersion);
      expect(unchanged.code).toBe(422);expect(await snap()).toEqual(moved);
      const duplicateEcho=await http('/problem-formulations/'+v.current.version+'/corrections',
        {changes:{alternativeExplanations:[...v.current.alternativeExplanations,tc(ownText)]}},undefined,v.caseVersion);
      expect(duplicateEcho.code).toBe(422);expect(await snap()).toEqual(moved);
      const other=await http('/problem-formulations/'+v.current.version+'/corrections',{changes:{reassessmentConditions:[...v.current.reassessmentConditions,{text:'我另行安排时间重新核对。'}]}},undefined,v.caseVersion);
      expect(other.code).toBe(201);
      const raw=await snap();expect(raw.pf.at(-1).alternative_explanations).toEqual([tc(nextAuto)]);
      expect((await current()).current.alternativeExplanations).toEqual([tc(nextAuto),tc(ownText)]);
    }
    if(mode==='replaceCorrect'){await correct([tc(nextAuto),tc('我想重新说明：两件事不能混在一起。')]);expect((await current()).current.version).toBe(newF.version+1)}
    if(mode==='postRefPartialDelete'){
      // A prior actual C02 successor already has a stored reference to the
      // first note. Now use ordinary corrections to add TWO new raw manual
      // statements and remove only the latter. Persisted carry records
      // written by each correction must not reset the newer raw origins.
      const freshOrigin=await correct([tc(nextAuto),tc(ownText),tc(extraText)],undefined,[tc(nextAuto),tc(extraText)]);
      await correct([tc(nextAuto),tc(extraText),tc(ownText),tc(editedText)],undefined,[tc(nextAuto),tc(extraText),tc(editedText)]);
      await correct([tc(nextAuto),tc(extraText),tc(ownText)],undefined,[tc(nextAuto),tc(extraText)]);
      const old=await confirm(), prior=await snap();
      expect((await current()).current.alternativeExplanations).toEqual([tc(nextAuto),tc(extraText),tc(ownText)]);
      const s2=await get('/scene'),node2=s2.nodes.find((x:any)=>x.nodeCode==='01003');
      const question2=await get('/scene/nodes/01003');
      const changed=await http(n03,{targetPersonId,expectedCaseVersion:s2.caseVersion,expectedNodeRevision:node2.revision,
        expectedScenePackageVersion:'v1',expectedIntakePublicationRef:question2.content.intakePublicationRef,response:{state:'KNOWN',selection:'A'}});
      expect(changed.code,JSON.stringify(changed.data)).toBe(200);
      const again=await get(rv);
      expect(again).toMatchObject({status:'AVAILABLE',manualReview:'SEPARATE_REVIEW_REQUIRED',formulationId:old.current.id,formulationVersion:old.current.version});
      checkOrigin(again,ownText,firstOrigin.stamp);checkOrigin(again,extraText,freshOrigin.stamp);
      expect(JSON.stringify(again.items)).not.toContain(editedText);expect(again.items).toContainEqual({kind:'REMOVED'});
      const key2=randomUUID(),body2={targetPersonId,expectedCaseVersion:again.caseVersion,expectedNodeRevision:again.nodeRevision,expectedScenePackageVersion:'v1',
        response:{action:'RECHECK_PROBLEM_FORMULATION',expectedFormulationId:again.formulationId,expectedFormulationVersion:again.formulationVersion,manualReviewAction:'REVIEW_SEPARATELY'}};
      const recovered=await http(n03,body2,key2);expect(recovered.code,JSON.stringify(recovered.data)).toBe(200);
      const now=await snap();expect(now.pf.length).toBe(prior.pf.length+1);
      expect(now.pf.at(-1).alternative_explanations).toEqual([tc(oldAuto)]);
      const view2=await get(rv);checkOrigin(view2,ownText,firstOrigin.stamp);checkOrigin(view2,extraText,freshOrigin.stamp);
      expect(JSON.stringify(view2.items)).not.toContain(editedText);
      const audit2=now.ba.find((x:any)=>x.event_type==='CASE_PROBLEM_FORMULATION_MATERIAL_CHANGE_RESOLVED'&&x.resource_id===now.pf.at(-1).id);
      for(const o of [firstOrigin,freshOrigin])expect(audit2.metadata.manualReview.refs).toContainEqual(expect.objectContaining({version:o.version,id:o.id,eventId:o.event,kind:'RETAINED_APPEND'}));
      for(const text of [ownText,extraText,editedText])expect(JSON.stringify(audit2)).not.toContain(text);
      expect((await current()).current.alternativeExplanations).toEqual([tc(oldAuto),tc(ownText),tc(extraText)]);
      expect((await http(n03,body2,key2)).code).toBe(200);expect(await snap()).toEqual(now);
      await confirm();await cold();const finalView=await get(rv);
      expect(finalView.status).toBe('PRESENTED_RECHECK');checkOrigin(finalView,ownText,firstOrigin.stamp);checkOrigin(finalView,extraText,freshOrigin.stamp);
      expect(JSON.stringify(finalView.items)).not.toContain(editedText);expect((await snap()).c.phase).toBe('GOALS');return;
    }
    await confirm();await cold();const final=await current();expect(final.current.status).toBe('CONFIRMED');
    expect((await snap()).c.phase).toBe('GOALS');if(append)checkOrigin(await get(rv),ownText,firstOrigin.stamp);if(complex)checkComplex(await get(rv));
  }finally{await pool.end();await fx.cleanup()}
},120000);

// Owner's independent M1-R1 three exact same-case loopback HTTP regressions.
const vpath='/scene?view=PROBLEM_FORMULATION_RECHECK';

const nodePath=(node:string)=>'/scene/nodes/'+node+'/responses';
it.each(['noCorrection','primaryCorrection','sceneFitCorrection'] as const)('M1 same digital-use case after %s',async mode=>{
 const c=await setupDigitalUseConfirmedFormulationScenario({direct:false,completeA2010:false,confirmFormulation:false});
 const {app,manager,caseId,targetPersonId,casePath,adminPool}=c;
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

    const read=async(path:string)=>{const r=await request(path);expect(r.status).toBe(200);return r.body};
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

    const first=await read('/problem-formulations/current');
    expect(first.current.sceneFit).toBe('DIGITAL_USE');
    const wording='孩子晚间使用手机影响睡眠';
    const changes=mode==='sceneFitCorrection'?{sceneFit:wording}:{primaryProblem:{...first.current.primaryProblem,text:wording}};
    const amend=mode==='noCorrection'?undefined:await request('/problem-formulations/'+first.current.version+'/corrections',{changes},undefined,first.caseVersion);
    const p=await read('/problem-formulations/current');
    const confirmation=await request('/problem-formulations/'+p.current.version+'/confirm',{},undefined,p.caseVersion);
    const changed=await answer('01003',{state:'KNOWN',selection:'B'});
    const view=await read(vpath);
    const before=(await read('/goals/current')).save?.decision;
    const loggedOut=await request('/api/v1/auth/logout',{},undefined,undefined,token,true);
    const cold=await request('/api/v1/auth/wechat',{code:c.loginCode},undefined,undefined,token,true);
    expect(loggedOut.status).toBe(204);expect((await request(vpath,undefined,undefined,undefined,token)).status).toBe(401);expect(cold.status).toBe(200);expect(cold.body.accountId===manager.accountId).toBe(true);
    token=cold.body.sessionToken;
    const withNewSession=await read(vpath);
    const current=await read('/problem-formulations/current');
    const base={mode,correction:amend?.status,correctedVersion:p.current.version,confirm:confirmation.status,answer:changed.status,
      review:current.current?.reviewState,offer:view.status,manual:view.manualReview,afterLogin:withNewSession.status,saveBefore:before};
    const v=withNewSession;
    let recheck:number|undefined,reconfirm:number|undefined;
    if(v.status==='AVAILABLE'){
      const r=await request(nodePath('01003'),{targetPersonId,expectedCaseVersion:v.caseVersion,expectedNodeRevision:v.nodeRevision,expectedScenePackageVersion:'v1',
         response:{action:'RECHECK_PROBLEM_FORMULATION',expectedFormulationId:v.formulationId,expectedFormulationVersion:v.formulationVersion,
         manualReviewAction:v.manualReview==='SEPARATE_REVIEW_REQUIRED'?'REVIEW_SEPARATELY':'RECHECK_CURRENT_BASIS'}});
      recheck=r.status;
      const next=await read('/problem-formulations/current');
      expect(next.current).toMatchObject({status:'PRESENTED',reviewState:'CURRENT',sceneFit:'DIGITAL_USE'});
      expect((await read('/goals/current')).save?.decision).toBe('BLOCKED');
      if(next.current?.status==='PRESENTED' && next.current.version===p.current.version+1){
        reconfirm=(await request('/problem-formulations/'+next.current.version+'/confirm',{},undefined,next.caseVersion)).status;
      }
    }
    const history=(await adminPool.query('SELECT version,status,review_state,scene_fit FROM problem_formulations WHERE case_id=$1 ORDER BY version',[caseId])).rows;
    const saveAfter=(await read('/goals/current')).save?.decision;
    console.log(JSON.stringify({sceneFitProbe:{...base,recheck,reconfirm,saveAfter,history}}));
    if(amend)expect(amend.status).toBe(201);
    expect(confirmation.status).toBe(200);expect(changed.status).toBe(200);
    expect(current.current?.reviewState).toBe('NEEDS_REVIEW');
    expect(before).toBe('BLOCKED');
    expect(view.status).toBe('AVAILABLE');
    expect(v.manualReview).toBe(mode==='noCorrection'?'AUTOMATIC_ONLY':'SEPARATE_REVIEW_REQUIRED');
    expect(history.at(-2)).toMatchObject({status:'SUPERSEDED',review_state:'NEEDS_REVIEW',scene_fit:mode==='sceneFitCorrection'?wording:'DIGITAL_USE'});
    expect(history.at(-1)).toMatchObject({status:'CONFIRMED',review_state:'CURRENT',scene_fit:'DIGITAL_USE'});
    expect(withNewSession.status).toBe('AVAILABLE');
    expect(recheck).toBe(200);expect(reconfirm).toBe(200);
    expect(saveAfter).toBe('ALLOWED');
 }finally{await c.cleanup()}
},60000);
