
// M1 metadata-first integration proof: isolated ordinary application role only for business actions.
// Review-only. Reuses setupDigitalUseConfirmedFormulationScenario from current-goal-read.test.ts lines 1-239.
import { buildIntakeFixtureApp, readIntakePublicationRef } from '../support/intake-publication.js';
import { randomBytes, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import { recordStatement, lockFamilyForPrimaryDecision, lockSceneCase, lockCurrentProblemFormulation, assignConflictGroup, canonicalJson, listDigitalUseRecheckStatementMetadata } from '@xiaoshuyin/domain';
import { readDigitalUseRecheckSceneBasis } from '../../apps/server/api/src/services/digital-use-assessment.js';
import { readDigitalUseRecheckFamilyEvidence, revalidateDigitalUseRecheckFamilyEvidence, type DigitalUseRecheckSourceInput, buildDigitalUseProblemFormulationRecheckDraft } from '../../apps/server/api/src/services/digital-use-problem-formulation.js';
import pg from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { buildApp } from '../../apps/server/api/src/app.js';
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
  opts: { completeA2010?: boolean; confirmFormulation?: boolean; linkedOriginal?: boolean } = { completeA2010: true, confirmFormulation: true }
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
  let linkedOriginal: {messageId:string;assertionId:string}|undefined;
  if(opts.linkedOriginal){
    const message=await app.inject({method:'POST',url:casePath+'/messages',headers:commandHeaders(manager.token,'linked-m1-origin'),
      payload:{content:'我的实际睡前说明'}});expect(message.statusCode,message.body).toBe(201);
    const messageId=message.json().id;
    const pool=new pg.Pool({connectionString:process.env.DATABASE_URL});
    try{
      const assertion=await withRlsTransaction(pool,{...manager,familyId,purpose:'FAMILY_MANAGEMENT'},tx=>recordStatement(tx,{
        familyId,caseId,actorAccountId:manager.accountId,actorPersonId:manager.personId,purpose:'FAMILY_MANAGEMENT'
      },{
        subjectPersonId:manager.personId,sourceKind:'SELF_STATEMENT',sourcePersonId:manager.personId,sourceMessageId:messageId,
        occurredTimeState:'UNKNOWN',confirmationStatus:'UNCONFIRMED',
        content:'DUA:v1:a2003.reason:'+canonicalJson({state:'KNOWN',text:'本人说明，不是新专业结论'}),
      }));
      linkedOriginal={messageId,assertionId:assertion.id};
    } finally { await pool.end(); }
  }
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
      manager,linkedOriginal,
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
    manager,linkedOriginal,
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




async function fixture(linkedOriginal=false){
  const c=await setupDigitalUseConfirmedFormulationScenario({completeA2010:false,confirmFormulation:true,linkedOriginal});
  const appPool=new pg.Pool({connectionString:process.env.DATABASE_URL});
  const scope={familyId:c.familyId,caseId:c.caseId,targetPersonId:c.targetPersonId,
    actorAccountId:c.manager.accountId,actorPersonId:c.manager.personId};
  const input:DigitalUseRecheckSourceInput={...scope,mode:'read-only',originalAssessmentRefs:c.formulation.evidenceRefs};
  const authScope={familyId:c.familyId,accountId:c.manager.accountId,personId:c.manager.personId,purpose:'FAMILY_MANAGEMENT' as const};
  const origin=await c.app.listen({host:'127.0.0.1',port:0});
  async function get(path:string){
    const r=await fetch(origin+c.casePath+path,{headers:auth(c.manager.token)});
    expect(r.status).toBe(200);return await r.json() as any;
  }
  async function respond(nodeCode:string, response:unknown){
    const scene=await get('/scene'),node=scene.nodes.find((x:any)=>x.nodeCode===nodeCode);
    expect(node).toBeTruthy();
    const body={targetPersonId:c.targetPersonId,expectedCaseVersion:scene.caseVersion,expectedNodeRevision:node.revision,
      expectedScenePackageVersion:'v1',response,...await readIntakePublicationRef(c.app,c.manager.token,c.caseId,nodeCode)};
    const res=await fetch(origin+c.casePath+'/scene/nodes/'+nodeCode+'/responses',{
      method:'POST',headers:{...commandHeaders(c.manager.token,'m1-real-answer'),'content-type':'application/json'},
      body:JSON.stringify(body)
    });
    const raw=await res.text();expect(res.status,raw).toBe(200);
    return JSON.parse(raw);
  }
  await respond('01003',{state:'KNOWN',selection:'B'});
  const phase=await c.adminPool.query('select phase from cases where id=$1',[c.caseId]);
  expect(phase.rows[0].phase).toBe('GOALS');
  const current=(await get('/problem-formulations/current')).current;
  expect(current.reviewState).toBe('NEEDS_REVIEW');
  if(!linkedOriginal){
    await respond('A2003',{expectedDuration:{state:'KNOWN',minutesPerDay:90,certainty:'ESTIMATE'},
      reason:{state:'KNOWN',text:'希望更好商量睡前安排'},priorMethods:{state:'UNKNOWN'},
      observedEffect:{state:'KNOWN',text:'家长观察的记录'},difficulties:{state:'KNOWN',text:'提醒时会中断活动'}});
  }
  async function realStatement(code:string,value:unknown,options:{
    subject?:string;sourcePerson?:string;sourceKind?:'SELF_STATEMENT'|'OTHER_MEMBER_RELAY';
    validFrom?:Date; validUntil?:Date; sourceMessageId?:string
  }={}){
    return withRlsTransaction(appPool,authScope,tx=>recordStatement(tx,
      {...scope,purpose:'FAMILY_MANAGEMENT'},
      {subjectPersonId:options.subject??scope.actorPersonId,sourcePersonId:options.sourcePerson??scope.actorPersonId,
        sourceKind:options.sourceKind??'SELF_STATEMENT',sourceMessageId:options.sourceMessageId,
        occurredTimeState:'UNKNOWN',confirmationStatus:'UNCONFIRMED',validFrom:options.validFrom,validUntil:options.validUntil,
        content:'DUA:v1:'+code+':'+canonicalJson(value)}));
  }
  const readOnly=<T>(f:(tx:PoolClient)=>Promise<T>)=>withRlsTransaction(appPool,{...authScope,isolationLevel:'REPEATABLE READ'},
    async tx=>{await tx.query('SET TRANSACTION READ ONLY');return f(tx)});
  const locked=<T>(f:(tx:PoolClient)=>Promise<T>)=>withRlsTransaction(appPool,authScope,async tx=>{
    expect(await lockFamilyForPrimaryDecision(tx,c.familyId)).toBeTruthy();
    expect(await lockSceneCase(tx,c.caseId)).toBeTruthy();expect(await lockCurrentProblemFormulation(tx,c.caseId)).toBeTruthy();return f(tx);
  });
  const snapshot=async()=> (await c.adminPool.query(`SELECT
    (select jsonb_agg(to_jsonb(a) order by id) from assertions a where case_id=$1) AS assertions,
    (select jsonb_agg(to_jsonb(n) order by id) from scene_node_states n where case_id=$1) AS nodes,
    (select jsonb_agg(to_jsonb(p) order by id) from problem_formulations p where case_id=$1) AS formulations,
    (select jsonb_agg(to_jsonb(e) order by id) from case_events e where case_id=$1) AS events,
    (select jsonb_agg(to_jsonb(b) order by id) from business_audit_events b where family_id=$2) AS audits,
    (select to_jsonb(k) from cases k where id=$1) AS "case"
  `,[c.caseId,c.familyId])).rows[0];
  return {...c,input,scope,appPool,authScope,get,respond,realStatement,readOnly,locked,snapshot,
    cleanup:async()=>{await appPool.end();await c.cleanup();}};
}

function sqlTrace(trace: ReturnType<typeof vi.spyOn>){
  return trace.mock.calls.map(([query,params])=>({
    sql:typeof query==='string'?query:typeof query==='object'&&query!==null&&'text' in query?String(query.text):'',
    params:Array.isArray(params)?params:[],
  }));
}
function selectedBodies(trace:ReturnType<typeof vi.spyOn>){
  const calls=sqlTrace(trace);
  const bodyReads=calls.filter(c=>/SELECT\s+content\s+FROM assertions/i.test(c.sql));
  for(const c of bodyReads){
    expect(c.sql).toMatch(/WHERE id = \$1 AND case_id = \$2/);
    expect(typeof c.params[0]).toBe('string');expect(typeof c.params[1]).toBe('string');
  }
  // No old prefix-body reader, and no whole-row or unauthorised-body replacement.
  for(const c of calls.filter(c=>/FROM assertions a(?: |\n)/i.test(c.sql))){
    if(c.sql.includes('WITH field_scope'))expect(c.sql.slice(c.sql.indexOf('SELECT a.id'),c.sql.indexOf('FROM assertions a'))).not.toContain('a.content');
    else expect(c.sql).not.toMatch(/SELECT[^;]*a\.(?:content|\*)/i);
  }
  return bodyReads.map(c=>c.params[0]);
}

it('real M1 narrow source keeps all actual required A1001/01002/01003/A2003 fields and exact current bodies only; unrelated same-case person, wrong subject and fake field excluded',async()=>{
  const c=await fixture();
  try{
    const sibling=await createMember(c.app,c.manager.token,c.familyId,'m1-other-target',{ageBand:'MINOR_14_17',ageBandSource:'OTHER_MEMBER_RELAY'});
    expect(sibling.statusCode,sibling.body).toBe(201);const other=sibling.json().personId;
    const unrelated=await c.realStatement('01003.family_relationship',{state:'KNOWN',selection:'F'},
      {subject:other,sourceKind:'OTHER_MEMBER_RELAY'});
    const wrongActor=await c.realStatement('a2003.reason',{state:'KNOWN',text:'not actor scope'},
      {subject:c.targetPersonId,sourceKind:'OTHER_MEMBER_RELAY'});
    const wrongTarget=await c.realStatement('a2003.observed_effect',{state:'KNOWN',text:'wrong target scope'});
    const unknown=await c.realStatement('arbitrary.prefix',{state:'KNOWN',text:'not an admitted field'});
    const before=await c.snapshot(),trace=vi.spyOn(pg.Client.prototype,'query');
    try{
      // Same actual DB actor/case; client-claimed different role, target or
      // family cannot make metadata from the true scope visible or readable.
      for(const altered of [
        {...c.scope,targetPersonId:other},
        {...c.scope,actorPersonId:other},
        {...c.scope,actorAccountId:randomUUID()},
        {...c.scope,caseId:randomUUID()},
        {...c.scope,familyId:randomUUID()},
      ]){
        expect(await c.readOnly(tx=>listDigitalUseRecheckStatementMetadata(tx,altered))).toEqual([]);
      }
      expect(selectedBodies(trace)).toEqual([]);
      const basis=await c.readOnly(tx=>readDigitalUseRecheckSceneBasis(tx,{
        actor:{accountId:c.manager.accountId,personId:c.manager.personId},familyId:c.familyId,caseId:c.caseId
      }));
      expect(basis?.caseRow.phase).toBe('GOALS');
      expect(basis?.targetPersonId).toBe(c.targetPersonId);
      expect(basis?.node.node_code).toBe('01003');
      expect(basis?.releaseAt).toBeInstanceOf(Date);
      expect((await c.readOnly(tx=>readDigitalUseRecheckFamilyEvidence(tx,{...c.input,originalAssessmentRefs:[]}))).ok).toBe(false);
      expect(selectedBodies(trace)).toEqual([]);
      const out=await c.readOnly(tx=>readDigitalUseRecheckFamilyEvidence(tx,c.input));
      expect(out.ok,JSON.stringify(out)).toBe(true);if(!out.ok)throw new Error('narrow source unavailable');
      expect(out.triage.outcome).toBe('A2003');
      const b=selectedBodies(trace),ids=out.snapshot.selected.map(r=>r.id);
      expect([...new Set(b)].sort()).toEqual(ids.slice().sort());
      for(const hidden of [unrelated.id,wrongActor.id,wrongTarget.id,unknown.id])expect(b).not.toContain(hidden);
      expect(out.snapshot.selected.filter(r=>r.field_code.startsWith('a2003.')).map(r=>[r.field_code,r.subject_kind]).sort()).toEqual([
        ['a2003.difficulties','ACTOR'],['a2003.expected_duration','ACTOR'],['a2003.observed_effect','TARGET'],
        ['a2003.prior_methods','ACTOR'],['a2003.reason','ACTOR']
      ]);
      const draft=buildDigitalUseProblemFormulationRecheckDraft(out.sources);
      expect(draft.alternativeExplanations[0]?.text).toContain('亲子沟通或冲突');
      expect(draft.evidenceRefs.map(r=>r.id)).toEqual(expect.arrayContaining(ids));
      expect(sqlTrace(trace).filter(c=>c.sql.includes('SELECT content FROM assertions')).every(q=>q.params[1]===c.caseId)).toBe(true);
    }finally{trace.mockRestore();}
    expect(await c.snapshot()).toEqual(before);
  }finally{await c.cleanup();}
},120000);

it('real M1 source preflight does not silently omit a known required linked source after real 099 RLS stop; no exact body read',async()=>{
 const c=await fixture(true);
 try{
   expect(c.linkedOriginal).toBeTruthy();
   const link=c.linkedOriginal!;
   expect(c.formulation.evidenceRefs).toContainEqual({type:'ASSERTION',id:link.assertionId});
   const clean=await c.readOnly(tx=>readDigitalUseRecheckFamilyEvidence(tx,c.input));
   expect(clean.ok,JSON.stringify(clean)).toBe(true);
   // This isolated test-only authority fixture drives the actual 099
   // rights_stopped FK cascade; it does not claim an external real-family
   // data-rights application was approved. Product reader uses ordinary RLS.
   const stopped=await c.adminPool.query('UPDATE dialogue_messages SET rights_stopped=true WHERE id=$1 AND case_id=$2 AND NOT rights_stopped',
      [link.messageId,c.caseId]);expect(stopped.rowCount).toBe(1);
   expect((await c.adminPool.query('select rights_stopped from assertions where id=$1',[link.assertionId])).rows[0]?.rights_stopped).toBe(true);
   const before=await c.snapshot(),trace=vi.spyOn(pg.Client.prototype,'query');
   try{
     const denied=await c.readOnly(tx=>readDigitalUseRecheckFamilyEvidence(tx,c.input));
     expect(denied.ok).toBe(false);expect(selectedBodies(trace)).toEqual([]);
   }finally{trace.mockRestore();}
   expect(await c.snapshot()).toEqual(before);
 }finally{await c.cleanup();}
},120000);

it('real M1 recheck source cannot treat an RLS-readable but not authorized child first-person report as no conflict',async()=>{
 const c=await fixture();
 try{
   // Test-only fixture representing a real child-owned statement. Existing
   // application Evidence access policy, not the fixture's privileged insert,
   // must decide whether a parent can read it.
   const {rows:[privateReport]}=await c.adminPool.query(`INSERT INTO assertions
      (family_id,case_id,subject_person_id,source_kind,source_person_id,occurred_time_state,confirmation_status,kind,content)
      VALUES($1,$2,$3,'SELF_STATEMENT',$3,'UNKNOWN','UNCONFIRMED','STATEMENT',$4) RETURNING id`,
      [c.familyId,c.caseId,c.targetPersonId,'DUA:v1:01003.family_relationship:'+canonicalJson({state:'KNOWN',selection:'F'})]);
   const meta=await c.readOnly(tx=>listDigitalUseRecheckStatementMetadata(tx,c.scope));
   expect(meta.map(r=>r.id)).toContain(privateReport.id);
   const before=await c.snapshot(),trace=vi.spyOn(pg.Client.prototype,'query');
   try{
     const denied=await c.readOnly(tx=>readDigitalUseRecheckFamilyEvidence(tx,c.input));
     expect(denied.ok).toBe(false);expect(selectedBodies(trace)).toEqual([]);
   }finally{trace.mockRestore();}
   expect(await c.snapshot()).toEqual(before);
 }finally{await c.cleanup();}
},120000);

it('real M1 two accessible differing ordinary reports keep actual conflict; explicit group without proven complete membership stops before bodies',async()=>{
 const c=await fixture();
 try{
   const disagreement=await c.realStatement('01003.family_relationship',{state:'KNOWN',selection:'A'},{subject:c.targetPersonId,sourceKind:'OTHER_MEMBER_RELAY'});
   const trace=vi.spyOn(pg.Client.prototype,'query');
   try{
     const blocked=await c.readOnly(tx=>readDigitalUseRecheckFamilyEvidence(tx,c.input));
     expect(blocked.ok).toBe(false);expect(selectedBodies(trace)).toContain(disagreement.id);
   }finally{trace.mockRestore();}
   const current=await c.readOnly(tx=>listDigitalUseRecheckStatementMetadata(tx,c.scope));
   const prior=current.find(r=>r.field_code==='01003.family_relationship'&&!r.has_visible_successor&&r.id!==disagreement.id);
   if(!prior)throw new Error('current 01003 source absent');
   const group=await c.locked(tx=>assignConflictGroup(tx,{...c.scope,purpose:'FAMILY_MANAGEMENT'},[
     {kind:'ASSERTION',id:prior.id},{kind:'ASSERTION',id:disagreement.id}]));
   expect(group.conflictGroupId).toBeTruthy();
   const before=await c.snapshot(),groupTrace=vi.spyOn(pg.Client.prototype,'query');
   try{
     const blocked=await c.readOnly(tx=>readDigitalUseRecheckFamilyEvidence(tx,c.input));
     expect(blocked.ok).toBe(false);expect(selectedBodies(groupTrace)).toEqual([]);
   }finally{groupTrace.mockRestore();}
   expect(await c.snapshot()).toEqual(before);
 }finally{await c.cleanup();}
},120000);

it.each(['future','expiry'] as const)('real M1 same-transaction source time fence rejects crossing %s and fresh transaction reflects exact current report set',async mode=>{
 const c=await fixture();
 try{
   const now=(await c.adminPool.query('select clock_timestamp() as now')).rows[0].now as Date;
   const boundary=new Date(now.getTime()+2500);
   // Equal actual same-field report is not a new conflicting meaning; its
   // activation still changes the exact source IDs of the candidate.
   const timed=mode==='future'
     ? await c.realStatement('a2003.reason',{state:'KNOWN',text:'希望更好商量睡前安排'},{validFrom:boundary})
     : await c.realStatement('a1001.reported_age_years',{value:15,authority:'USER_REPORTED_EVIDENCE_ONLY'},{subject:c.targetPersonId,sourceKind:'OTHER_MEMBER_RELAY',validUntil:boundary});
   const before=await c.snapshot(),trace=vi.spyOn(pg.Client.prototype,'query');
   try{
     await c.locked(async tx=>{
       const request={...c.input,mode:'locked-write' as const};
       const first=await readDigitalUseRecheckFamilyEvidence(tx,request);
       expect(first.ok,JSON.stringify(first)).toBe(true);if(!first.ok)throw new Error('missing time-scoped true source result');
       expect(first.snapshot.earliestChangeAt?.getTime()).toBe(boundary.getTime());
       expect(first.snapshot.selected.map(r=>r.id).includes(timed.id)).toBe(mode==='expiry');
       expect(selectedBodies(trace).includes(timed.id)).toBe(mode==='expiry');
       await tx.query('SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM ($1::timestamptz - clock_timestamp()))) + 0.05)',[boundary]);
       expect(await revalidateDigitalUseRecheckFamilyEvidence(tx,request,first.snapshot)).toBe(false);
     });
   }finally{trace.mockRestore();}
   expect(await c.snapshot()).toEqual(before);
   // Fresh transaction sees the real current activation/expiry, never an old snapshot.
   const fresh=await c.readOnly(tx=>readDigitalUseRecheckFamilyEvidence(tx,c.input));
   expect(fresh.ok,JSON.stringify(fresh)).toBe(true);if(!fresh.ok)return;
   expect(fresh.snapshot.selected.map(r=>r.id).includes(timed.id)).toBe(mode==='future');
 }finally{await c.cleanup();}
},120000);

it('real M1 ordinary differing direct-impact reports with independent sleep support keep both true sides and original ordinary triage',async()=>{
  const c=await fixture();
  try {
    const contrary=await c.realStatement('a1001.impact.study_or_necessary_affairs',{state:'KNOWN',impacted:true},
      {subject:c.targetPersonId,sourceKind:'OTHER_MEMBER_RELAY'});
    const before=await c.snapshot();
    const out=await c.readOnly(tx=>readDigitalUseRecheckFamilyEvidence(tx,c.input));
    expect(out.ok,JSON.stringify(out)).toBe(true);if(!out.ok)return;
    expect(out.triage.outcome).toBe('A2003');
    const result=buildDigitalUseProblemFormulationRecheckDraft(out.sources);
    const study=result.conflicts.find(x=>x.topic.includes('学习或必要事务'));
    expect(study?.evidenceRefs).toEqual(expect.arrayContaining([{type:'ASSERTION',id:contrary.id}]));
    expect(study?.evidenceRefs).toHaveLength(2);
    expect(result.keyFactors.some(k=>k.text.includes('睡眠'))).toBe(true);
    expect(await c.snapshot()).toEqual(before);
  }finally{await c.cleanup();}
},120000);

it('real M1 report involving an additional family source person requires the owner current processing proof before any exact body read',async()=>{
 const c=await fixture();
 try{
   const sibling=await createMember(c.app,c.manager.token,c.familyId,'m1-additional-source',{ageBand:'MINOR_14_17',ageBandSource:'OTHER_MEMBER_RELAY'});
   expect(sibling.statusCode,sibling.body).toBe(201);const person=sibling.json().personId;
   // The normal Evidence owner records this relay; whose actual report it is
   // is separate from who recorded it. Actor authorization is not consent to
   // process every other person.
   const linked=await c.realStatement('a2003.reason',{state:'KNOWN',text:'希望更好商量睡前安排'},
      {sourceKind:'OTHER_MEMBER_RELAY',sourcePerson:person});
   const meta=await c.readOnly(tx=>listDigitalUseRecheckStatementMetadata(tx,c.scope));
   expect(meta.find(r=>r.id===linked.id)?.source_person_id).toBe(person);
   const before=await c.snapshot(),trace=vi.spyOn(pg.Client.prototype,'query');
   try{
     let checked:readonly string[]=[];
     const out=await c.readOnly(tx=>readDigitalUseRecheckFamilyEvidence(tx,{
       ...c.input,authorizeAdditionalProcessingPersons:async(_tx,other)=>{
         checked=other;return false; // no positive authority is fabricated
       }
     }));
     expect(checked).toEqual([person]);
     expect(out.ok).toBe(false);expect(selectedBodies(trace)).toEqual([]);
   }finally{trace.mockRestore();}
   expect(await c.snapshot()).toEqual(before);
 }finally{await c.cleanup();}
},120000);
