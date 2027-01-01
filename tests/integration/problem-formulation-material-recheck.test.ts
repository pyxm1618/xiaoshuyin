import { buildIntakeFixtureApp, readIntakePublicationRef } from '../support/intake-publication.js';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import * as central from '../../apps/server/api/src/services/problem-formulations.js';
import { buildDigitalUseProblemFormulationCandidate, readDigitalUseProblemFormulationSources } from '../../apps/server/api/src/services/digital-use-problem-formulation.js';
import { projectIntegratedTriageEvidence } from '../../apps/server/api/src/services/digital-use-triage-evidence.js';
import { evaluateIntegratedTriage } from '@xiaoshuyin/scenes/digital-use';
import { listFormulationAccessibleEvidenceRefs, readAccessibleDigitalUseRecheckTriage, recordStatement, lockFamilyForPrimaryDecision, lockCaseForProblemFormulation, validateDigitalUseRecheckFormulationContent, type ProblemFormulationContent } from '@xiaoshuyin/domain';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { buildApp } from '../../apps/server/api/src/app.js';
import { signToken, verifyToken } from '../../apps/server/api/src/auth/session-token.js';
import {
  auth,
  commandHeaders,
  createConsentRequest,
  createFamily,
  createMember,
  grantConsent,
  loginWithLabel,
  login,
  revokeConsent,
} from '../setup/api.js';
import { candidateSession, confirmerDecision, startBinding } from '../setup/identity-binding.js';
import { acceptInvite, createCase, invite, withdrawParticipation } from '../setup/participation.js';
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

  const loginCode = `t_m1-c01-${label}`;
  const manager = await login(app, loginCode);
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
      loginCode,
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
    loginCode,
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


const MANUAL_REVIEW_TEXT = '本次合成家长还想核对自己的排班是否影响晚间安排。';
async function preparedRecheck(manual = false) {
  let fx = await setupDigitalUseConfirmedFormulationScenario({ completeA2010: false, confirmFormulation: !manual });
  if (manual) {
    const revised=await fx.app.inject({
      method:'POST',url:fx.casePath+'/problem-formulations/'+fx.pfVersion+'/corrections',
      headers:{...commandHeaders(fx.manager.token,randomUUID()),'if-match':'"case-v'+fx.caseVersion+'"'},payload:{changes:{alternativeExplanations:[...fx.formulation.alternativeExplanations,{text:MANUAL_REVIEW_TEXT}]},note:'合成家长的明确补充'}
    });
    expect(revised.statusCode,revised.body).toBe(201);
    const rv=revised.json();
    const confirmed=await fx.app.inject({
      method:'POST',url:fx.casePath+'/problem-formulations/'+rv.current.version+'/confirm',
      headers:{...commandHeaders(fx.manager.token,randomUUID()),'if-match':'"case-v'+rv.caseVersion+'"'},payload:{}
    });
    expect(confirmed.statusCode,confirmed.body).toBe(200);
    const settled=confirmed.json();
    fx={...fx,caseVersion:settled.caseVersion,formulation:settled.current,pfId:settled.current.id,pfVersion:settled.current.version};
  }
  const { app, manager, casePath, caseId, targetPersonId, familyId, pfId, pfVersion } = fx;
  const actor = { accountId: manager.accountId, personId: manager.personId };
  const readScene = async () => {
    const r = await app.inject({ method: 'GET', url: casePath + '/scene', headers: auth(manager.token) });
    expect(r.statusCode, r.body).toBe(200);
    return r.json();
  };
  const v = await readScene();
  const oldNode = v.nodes.find((n: any) => n.nodeCode === '01003');
  expect(oldNode).toBeTruthy();
  const r = await app.inject({
    method: 'POST', url: casePath + '/scene/nodes/01003/responses',
    headers: commandHeaders(manager.token, randomUUID()),
    payload: {
      targetPersonId,
      expectedCaseVersion: v.caseVersion,
      expectedNodeRevision: oldNode.revision,
      expectedScenePackageVersion: v.scenePackageVersion,
      response: { state: 'KNOWN', selection: 'B' },
      ...await readIntakePublicationRef(app, manager.token, caseId, '01003'),
    },
  });
  expect(r.statusCode, r.body).toBe(200);
  const scene = await readScene();
  const correctedNode = scene.nodes.find((n: any) => n.nodeCode === '01003');
  expect(correctedNode.revision).toBeGreaterThan(oldNode.revision);
  const pf = await app.inject({method:'GET',url:casePath+'/problem-formulations/current',headers:auth(manager.token)});
  expect(pf.statusCode,pf.body).toBe(200);
  expect(pf.json().current).toMatchObject({id:pfId,version:pfVersion,status:'CONFIRMED',reviewState:'NEEDS_REVIEW'});
  const goal = await app.inject({method:'GET',url:casePath+'/goals/current',headers:auth(manager.token)});
  expect(goal.statusCode,goal.body).toBe(200);
  expect(goal.json().save.decision).toBe('BLOCKED');
  const pool = new pg.Pool({connectionString:process.env.DATABASE_URL});
  const input = {
    actor, familyId, caseId,
    session: verifyToken(manager.token,TEST_SESSION_SECRET,-1)!,
    expectedCaseVersion: scene.caseVersion as number,
    scenePackageVersion: scene.scenePackageVersion as string,
    targetPersonId, expectedNodeRevision: correctedNode.revision as number,
    formulationId: pfId, formulationVersion: pfVersion, idempotencyKey: randomUUID(),
  };
  const candidate = async (tx: pg.PoolClient): Promise<ProblemFormulationContent | null> => {
    const decision = await buildDigitalUseProblemFormulationCandidate(tx,{actor,familyId,caseId});
    return decision.ok ? decision.content : null;
  };
  async function snapshot() {
    const pf = await fx.adminPool.query(
      'SELECT id,version,status,review_state,user_response,alternative_explanations,dependency_refs,confirmed_at,confirmed_by_person_id,supersedes_version FROM problem_formulations WHERE case_id=$1 ORDER BY version',[caseId]);
    const c = await fx.adminPool.query('SELECT version,phase,status FROM cases WHERE id=$1',[caseId]);
    const audits=await fx.adminPool.query("SELECT event_type,actor_account_id,metadata FROM business_audit_events WHERE family_id=$1 AND event_type='CASE_PROBLEM_FORMULATION_MATERIAL_CHANGE_RESOLVED' ORDER BY id",[familyId]);
    const events=await fx.adminPool.query("SELECT event_type,metadata FROM case_events WHERE case_id=$1 ORDER BY id",[caseId]);
    return {pf:pf.rows,case:c.rows[0],audits:audits.rows,events:events.rows};
  }
  return {...fx,pool,input,candidate,snapshot,cleanup:async()=>{await pool.end();await fx.cleanup()}};
}

it('M1PF C01 material recheck creates one same-case successor and replay is candidate-independent; prior understanding remains historical',async()=>{
  const fx=await preparedRecheck();
  try {
    const before=await fx.snapshot();
    expect(before.case).toMatchObject({phase:'GOALS',version:fx.input.expectedCaseVersion,status:'OPEN'});
    expect(before.pf).toHaveLength(1);
    // At RED this fails because the baseline lacks the required internal owner seam.
    expect(typeof central.recheckDigitalUseProblemFormulation).toBe('function');
    let calls=0;
    const supply=async(tx:pg.PoolClient)=>{calls++;return fx.candidate(tx)};
    const result=await central.recheckDigitalUseProblemFormulation(fx.pool,fx.input,supply);
    expect(result.status,result.body).toBe(201);
    expect(result.body).toEqual({action:'MATERIAL_RECHECK',caseId:fx.caseId,caseVersion:fx.input.expectedCaseVersion+1,formulationVersion:fx.pfVersion+1});
    const after=await fx.snapshot();
    expect(after.pf).toHaveLength(2);
    expect(after.pf[0]).toEqual({...before.pf[0],status:'SUPERSEDED'});
    expect(after.pf[1]).toMatchObject({version:fx.pfVersion+1,status:'PRESENTED',review_state:'CURRENT',user_response:null,confirmed_by_person_id:null,confirmed_at:null,supersedes_version:fx.pfVersion});
    expect(after.case).toMatchObject({phase:'PROBLEM_FORMULATION',version:fx.input.expectedCaseVersion+1});
    expect(after.audits).toHaveLength(1);
    expect(after.audits[0]).toMatchObject({actor_account_id:fx.manager.accountId,metadata:{formulationId:fx.pfId,formulationVersion:fx.pfVersion,reviewDecision:'MATERIAL_CHANGE',successorVersion:fx.pfVersion+1,trigger:'DIGITAL_USE_01003_MATERIAL_RECHECK/v1'}});
    const replay=await central.recheckDigitalUseProblemFormulation(fx.pool,fx.input,supply);
    expect(replay).toEqual(result);expect(calls).toBe(1);expect(await fx.snapshot()).toEqual(after);
    await expect(central.recheckDigitalUseProblemFormulation(fx.pool,{...fx.input,expectedNodeRevision:fx.input.expectedNodeRevision+1},supply)).rejects.toMatchObject({code:'IDEMPOTENCY_PAYLOAD_MISMATCH'});
    const stale=await central.recheckDigitalUseProblemFormulation(fx.pool,{...fx.input,idempotencyKey:randomUUID()},supply);
    expect(stale.status).toBe(409);expect(calls).toBe(1);expect(await fx.snapshot()).toEqual(after);
    const confirmed=await fx.app.inject({
      method:'POST',url:fx.casePath+'/problem-formulations/'+(fx.pfVersion+1)+'/confirm',
      headers:{...commandHeaders(fx.manager.token,randomUUID()),'if-match':'"case-v'+(fx.input.expectedCaseVersion+1)+'"'},payload:{}
    });
    expect(confirmed.statusCode,confirmed.body).toBe(200);
    expect((await fx.snapshot()).case).toMatchObject({phase:'GOALS',version:fx.input.expectedCaseVersion+2});
  }finally{await fx.cleanup()}
},60_000);

it('M1PF C01 invalid or missing current candidate leaves old confirmed understanding NEEDS_REVIEW and no partial writes',async()=>{
  const fx=await preparedRecheck();
  try{
    const before=await fx.snapshot();
    const res=await central.recheckDigitalUseProblemFormulation(fx.pool,fx.input,async()=>null);
    expect(res.status).toBe(409);expect(await fx.snapshot()).toEqual(before);
    const bad=await central.recheckDigitalUseProblemFormulation(fx.pool,{...fx.input,idempotencyKey:randomUUID()},async(tx)=>{
      const content=await fx.candidate(tx);if(!content)return null;
      return {...content,evidenceRefs:[],dependencyRefs:[]};
    });
    expect(bad.status).toBe(422);expect(await fx.snapshot()).toEqual(before);
    await expect(central.recheckDigitalUseProblemFormulation(fx.pool,{...fx.input,idempotencyKey:randomUUID()},async()=>{throw new Error('synthetic-transaction-failure')})).rejects.toThrow('synthetic-transaction-failure');
    expect(await fx.snapshot()).toEqual(before);
  }finally{await fx.cleanup()}
},60_000);

it('M1PF C01 two physically concurrent same-key transactions serialize before rebuilding the candidate',async()=>{
  const fx=await preparedRecheck();
  try{
    let supplierCalls=0, blocker=0;
    let entered!:()=>void, release!:()=>void;
    const firstEntered=new Promise<void>(r=>{entered=r});
    const hold=new Promise<void>(r=>{release=r});
    const supply=async(tx:pg.PoolClient)=>{
      supplierCalls++;
      blocker=Number((await tx.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
      entered();await hold;return fx.candidate(tx);
    };
    const first=central.recheckDigitalUseProblemFormulation(fx.pool,fx.input,supply);
    // Fail promptly if the first command rejects/settles before acquiring the
    // supplier, rather than hanging the fixture on an unreached barrier.
    const enteredFirst=await Promise.race([firstEntered.then(()=>true),first.then(()=>false)]);
    expect(enteredFirst).toBe(true);
    const second=central.recheckDigitalUseProblemFormulation(fx.pool,fx.input,supply);
    let blocked=false;
    try{
      for(let i=0;i<100;i++){
        const w=await fx.adminPool.query('SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))',[blocker]);
        if(w.rowCount){blocked=true;break}
        await new Promise(r=>setTimeout(r,25));
      }
    }finally{release()}
    const both=await Promise.all([first,second]);
    expect(blocked).toBe(true);
    expect(both[0].status,both[0].body).toBe(201);
    expect(both[1]).toEqual(both[0]);expect(supplierCalls).toBe(1);
    const final=await fx.snapshot();expect(final.pf).toHaveLength(2);expect(final.audits).toHaveLength(1);
  }finally{await fx.cleanup()}
},60_000);

it('M1PF C01 stale node, wrong target and another family cannot acquire a candidate; persisted 01003 lineage is required',async()=>{
  const fx=await preparedRecheck();
  try{
    const before=await fx.snapshot();let calls=0;
    const supply=async(tx:pg.PoolClient)=>{calls++;return fx.candidate(tx)};
    const stale=await central.recheckDigitalUseProblemFormulation(fx.pool,{...fx.input,expectedNodeRevision:fx.input.expectedNodeRevision-1},supply);
    expect(stale.status).toBe(409);
    const wrong=await central.recheckDigitalUseProblemFormulation(fx.pool,{...fx.input,targetPersonId:fx.manager.personId,idempotencyKey:randomUUID()},supply);
    expect(wrong.status).toBe(409);
    const stranger=await loginWithLabel(fx.app,'m1-c01-stranger-'+randomUUID());
    const outsider=await createFamily(fx.app,stranger.token,'m1-c01-stranger');
    expect(outsider.statusCode).toBe(201);
    await expect(central.recheckDigitalUseProblemFormulation(fx.pool,{...fx.input,actor:{accountId:stranger.accountId,personId:stranger.personId},session:verifyToken(stranger.token,TEST_SESSION_SECRET,-1)!,idempotencyKey:randomUUID()},supply)).rejects.toThrow();
    expect(calls).toBe(0);
    const drop01003=await central.recheckDigitalUseProblemFormulation(fx.pool,{...fx.input,idempotencyKey:randomUUID()},async(tx)=>{
      const content=await fx.candidate(tx);
      if(!content)return null;
      const rows=await tx.query("SELECT id FROM assertions WHERE case_id=$1 AND starts_with(content,'DUA:v1:01003.family_relationship:')",[fx.caseId]);
      const omit=new Set(rows.rows.map(x=>x.id));
      return {...content,evidenceRefs:content.evidenceRefs.filter(x=>!omit.has(x.id)),dependencyRefs:content.dependencyRefs.filter(x=>x.type!=='EVIDENCE'||!omit.has(x.evidence.id))};
    });
    expect(drop01003.status).toBe(422);expect(await fx.snapshot()).toEqual(before);
  }finally{await fx.cleanup()}
},60_000);

it('M1PF C01 physical audit failure rolls back the successor, phase, event and receipt; same key can retry',async()=>{
  const fx=await preparedRecheck();
  try{
    const before=await fx.snapshot();
    const counts=async()=>(await fx.adminPool.query("SELECT count(*)::int AS n FROM idempotency_keys WHERE actor_account_id=$1 AND command_type='PROBLEM_FORMULATION_REVIEW_RESOLVE'",[fx.manager.accountId])).rows[0].n;
    const slots=await counts();
    // This test-only trigger is installed only inside the disposable, fresh
    // isolated database, and aborts AFTER the real material write and event.
    await fx.adminPool.query(`CREATE FUNCTION fail_m1_c01_material() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'M1_C01_SYNTHETIC_AUDIT_FAILURE'; END; $$;
      CREATE TRIGGER fail_m1_c01_material BEFORE INSERT ON business_audit_events FOR EACH ROW
      WHEN (NEW.event_type='CASE_PROBLEM_FORMULATION_MATERIAL_CHANGE_RESOLVED') EXECUTE FUNCTION fail_m1_c01_material()`);
    try{
      await expect(central.recheckDigitalUseProblemFormulation(fx.pool,fx.input,fx.candidate)).rejects.toThrow('M1_C01_SYNTHETIC_AUDIT_FAILURE');
      expect(await fx.snapshot()).toEqual(before);expect(await counts()).toBe(slots);
    }finally{await fx.adminPool.query('DROP TRIGGER fail_m1_c01_material ON business_audit_events; DROP FUNCTION fail_m1_c01_material()')}
    const retry=await central.recheckDigitalUseProblemFormulation(fx.pool,fx.input,fx.candidate);
    expect(retry.status,retry.body).toBe(201);
    expect((await fx.snapshot()).audits).toHaveLength(1);
  }finally{await fx.cleanup()}
},60_000);

it('M1PF C01 another actual correction can recheck a previous automatic successor without claiming a previous manual amendment',async()=>{
  const fx=await preparedRecheck();
  try{
    const one=await central.recheckDigitalUseProblemFormulation(fx.pool,fx.input,fx.candidate);
    expect(one.status,one.body).toBe(201);
    const confirmed=await fx.app.inject({
      method:'POST',url:fx.casePath+'/problem-formulations/'+(fx.pfVersion+1)+'/confirm',
      headers:{...commandHeaders(fx.manager.token,randomUUID()),'if-match':'"case-v'+(fx.input.expectedCaseVersion+1)+'"'},payload:{}
    });
    expect(confirmed.statusCode,confirmed.body).toBe(200);
    const read=async()=>{
      const r=await fx.app.inject({method:'GET',url:fx.casePath+'/scene',headers:auth(fx.manager.token)});
      expect(r.statusCode,r.body).toBe(200);return r.json();
    };
    const scene=await read();const previous=scene.nodes.find((n:any)=>n.nodeCode==='01003');
    const corrected=await fx.app.inject({method:'POST',url:fx.casePath+'/scene/nodes/01003/responses',
      headers:commandHeaders(fx.manager.token,randomUUID()),payload:{targetPersonId:fx.targetPersonId,
        expectedCaseVersion:scene.caseVersion,expectedNodeRevision:previous.revision,
        expectedScenePackageVersion:scene.scenePackageVersion,response:{state:'KNOWN',selection:'A'},
        ...await readIntakePublicationRef(fx.app,fx.manager.token,fx.caseId,'01003')}});
    expect(corrected.statusCode,corrected.body).toBe(200);
    const v=await read();const node=v.nodes.find((n:any)=>n.nodeCode==='01003');
    const before=await fx.snapshot();const pf=before.pf.at(-1);
    expect(pf).toMatchObject({version:fx.pfVersion+1,status:'CONFIRMED',review_state:'NEEDS_REVIEW'});
    const two=await central.recheckDigitalUseProblemFormulation(fx.pool,{...fx.input,expectedCaseVersion:v.caseVersion,expectedNodeRevision:node.revision,
      formulationId:pf.id,formulationVersion:pf.version,idempotencyKey:randomUUID()},fx.candidate);
    expect(two.status,two.body).toBe(201);
    const after=await fx.snapshot();
    expect(after.pf).toHaveLength(3);
    expect(after.pf[0]).toEqual(before.pf[0]);
    expect(after.pf[1]).toEqual({...pf,status:'SUPERSEDED'});
    expect(after.pf[2]).toMatchObject({version:pf.version+1,status:'PRESENTED',review_state:'CURRENT',user_response:null,supersedes_version:pf.version});
  }finally{await fx.cleanup()}
},60_000);

it('M1PF C01 earlier manually amended and explicitly confirmed understanding is preserved; current public correction cannot reconcile GOALS NEEDS_REVIEW',async()=>{
  const fx=await preparedRecheck(true);
  try{
    const before=await fx.snapshot();
    expect(before.pf).toHaveLength(2);
    expect(before.pf.at(-1).alternative_explanations).toContainEqual({text:MANUAL_REVIEW_TEXT});
    const derived=await withRlsTransaction(fx.pool,{familyId:fx.familyId,accountId:fx.manager.accountId,personId:fx.manager.personId,purpose:'FAMILY_MANAGEMENT'},fx.candidate);
    expect(derived).not.toBeNull();
    const base=before.pf[0].alternative_explanations;
    const manual=before.pf[1].alternative_explanations;
    expect(manual).toEqual([...base,{text:MANUAL_REVIEW_TEXT}]);
    expect(derived!.alternativeExplanations).not.toEqual(base);
    expect(derived!.alternativeExplanations).not.toContainEqual({text:MANUAL_REVIEW_TEXT});
    console.log('M1_C01_MANUAL_SOURCE_DELTA '+JSON.stringify({v1:base,v2:manual,newDeterministic:derived!.alternativeExplanations,manualIsExactAppend:true,overlap:'alternativeExplanations'}));
    let called=false;
    const blocked=await central.recheckDigitalUseProblemFormulation(fx.pool,fx.input,async(tx)=>{called=true;return fx.candidate(tx)});
    expect(blocked.status).toBe(409);expect(called).toBe(false);
    expect(await fx.snapshot()).toEqual(before);
    const get=await fx.app.inject({method:'GET',url:fx.casePath+'/problem-formulations/current',headers:auth(fx.manager.token)});
    expect(get.statusCode,get.body).toBe(200);
    expect(get.json().current.alternativeExplanations).toContainEqual({text:MANUAL_REVIEW_TEXT});
    const correction=await fx.app.inject({method:'POST',url:fx.casePath+'/problem-formulations/'+fx.pfVersion+'/corrections',
      headers:{...commandHeaders(fx.manager.token,randomUUID()),'if-match':'"case-v'+fx.input.expectedCaseVersion+'"'},payload:{changes:{alternativeExplanations:[{text:MANUAL_REVIEW_TEXT}]}}});
    expect(correction.statusCode,correction.body).toBe(409);
    expect(await fx.snapshot()).toEqual(before);
  }finally{await fx.cleanup()}
},60_000);

it('M1PF C01 logout invalidates old session replay; same person cold relogin may obtain the original minimal receipt',async()=>{
  const fx=await preparedRecheck();
  try{
    const first=await central.recheckDigitalUseProblemFormulation(fx.pool,fx.input,fx.candidate);
    expect(first.status,first.body).toBe(201);
    const before=await fx.snapshot();
    const logout=await fx.app.inject({method:'POST',url:'/api/v1/auth/logout',headers:auth(fx.manager.token)});
    expect(logout.statusCode,logout.body).toBe(204);
    await expect(central.recheckDigitalUseProblemFormulation(fx.pool,fx.input,async()=>{throw new Error('must not execute after logout')})).rejects.toMatchObject({code:'UNAUTHENTICATED'});
    const fresh=await login(fx.app,fx.loginCode);
    expect(fresh.accountId).toBe(fx.manager.accountId);expect(fresh.personId).toBe(fx.manager.personId);
    const session=verifyToken(fresh.token,TEST_SESSION_SECRET,-1)!;
    expect(session.epoch).toBeGreaterThan(fx.input.session.epoch);
    const replay=await central.recheckDigitalUseProblemFormulation(fx.pool,{...fx.input,session},async()=>{throw new Error('same intent must not rebuild')});
    expect(replay).toEqual(first);
    expect(await fx.snapshot()).toEqual(before);
  }finally{await fx.cleanup()}
},60_000);

it('M1PF C01 replay rechecks current purpose policy and does not reuse a cached body after policy becomes unknown',async()=>{
  const fx=await preparedRecheck();
  const migration=new pg.Client({connectionString:process.env.MIGRATION_DATABASE_URL});
  await migration.connect();
  // Ordinary service can neither write nor publish policies; this is the same
  // isolated provisioning capability used by the original fixture.
  const policy=async(expected:number,version:number,applicability:string)=>migration.query(`SELECT app.publish_compliance_feature_policy(
    'DIGITAL_USE_ASSESSMENT_RUNTIME','v1',$1,$2,$3,'BASELINE','BASELINE','BASELINE','BASELINE',
    'Isolated policy transition fixture',$4,now(),'migration:m1-c01-test')`,[expected,version,applicability,'evidence://tests/m1/'+randomUUID()]);
  try{
    const first=await central.recheckDigitalUseProblemFormulation(fx.pool,fx.input,fx.candidate);
    expect(first.status,first.body).toBe(201);
    const before=await fx.snapshot();
    const initial=Number((await migration.query("SELECT policy_version FROM compliance_feature_policies WHERE feature_code='DIGITAL_USE_ASSESSMENT_RUNTIME' AND feature_contract_revision='v1' AND effective_until IS NULL")).rows[0].policy_version);
    await policy(initial,initial+1,'UNKNOWN');
    try{
      await expect(central.recheckDigitalUseProblemFormulation(fx.pool,fx.input,async()=>{throw new Error('must not rerun candidate')})).rejects.toMatchObject({code:'COMPLIANCE_BLOCKED'});
      expect(await fx.snapshot()).toEqual(before);
    }finally{await policy(initial+1,initial+2,'NOT_APPLICABLE')}
  }finally{await migration.end();await fx.cleanup()}
},60_000);

it('M1PF C01 an assessment policy that expires while the same transaction awaits its candidate cannot settle that candidate',async()=>{
  const fx=await preparedRecheck();
  const migration=new pg.Client({connectionString:process.env.MIGRATION_DATABASE_URL});await migration.connect();
  const publish=async(old:number,n:number,applicability:string,delayMilliseconds:number)=>migration.query(`SELECT app.publish_compliance_feature_policy(
    'DIGITAL_USE_ASSESSMENT_RUNTIME','v1',$1,$2,$3,'BASELINE','BASELINE','BASELINE','BASELINE',
    'Isolated policy expiry fixture',$4,clock_timestamp()+($5::int * interval '1 millisecond'),'migration:m1-c01-test')`,
    [old,n,applicability,'evidence://tests/m1/'+randomUUID(),delayMilliseconds]);
  const initial=Number((await migration.query("SELECT policy_version FROM compliance_feature_policies WHERE feature_code='DIGITAL_USE_ASSESSMENT_RUNTIME' AND feature_contract_revision='v1' AND effective_until IS NULL")).rows[0].policy_version);
  let published=false;
  try{
    const before=await fx.snapshot();
    await publish(initial,initial+1,'UNKNOWN',2500);published=true;
    // The old policy is effective when the command begins. Cross its real
    // deadline before returning the candidate; do not advance a fake clock.
    const result=await central.recheckDigitalUseProblemFormulation(fx.pool,fx.input,async(tx)=>{
      const candidate=await fx.candidate(tx);expect(candidate).not.toBeNull();
      await tx.query('SELECT pg_sleep(2.7)');return candidate;
    });
    expect(result.status).toBe(409);expect(await fx.snapshot()).toEqual(before);
  }finally{
    try {
      if(published){
        // If setup/command fails before the scheduled transition, let that
        // isolated interval actually elapse before restoring its baseline.
        await migration.query(`SELECT pg_sleep(GREATEST(0,extract(epoch FROM effective_from-clock_timestamp()))::double precision)
          FROM compliance_feature_policies WHERE feature_code='DIGITAL_USE_ASSESSMENT_RUNTIME'
           AND feature_contract_revision='v1' AND policy_version=$1`,[initial+1]);
        await publish(initial+1,initial+2,'NOT_APPLICABLE',0);
      }
    }finally{await migration.end();await fx.cleanup()}
  }
},60_000);

it('M1PF C01 physical successful receipt UPDATE crosses a real policy deadline and must roll back every write including the receipt', async () => {
  const fx = await preparedRecheck();
  const migration = new pg.Client({connectionString:process.env.MIGRATION_DATABASE_URL});
  await migration.connect();
  const policy = async (old:number,n:number,applicability:string,delayMilliseconds:number) =>
    migration.query(`SELECT app.publish_compliance_feature_policy(
      'DIGITAL_USE_ASSESSMENT_RUNTIME','v1',$1,$2,$3,'BASELINE','BASELINE','BASELINE','BASELINE',
      'Isolated receipt expiry fixture',$4,clock_timestamp()+($5::int * interval '1 millisecond'),'migration:m1-c01-test')`,
      [old,n,applicability,'evidence://tests/m1/'+randomUUID(),delayMilliseconds]);
  const count = async () => Number((await fx.adminPool.query(
    "SELECT count(*)::int AS n FROM idempotency_keys WHERE actor_account_id=$1 AND command_type='PROBLEM_FORMULATION_REVIEW_RESOLVE'",
    [fx.manager.accountId])).rows[0].n);
  const initial = Number((await migration.query(
    "SELECT policy_version FROM compliance_feature_policies WHERE feature_code='DIGITAL_USE_ASSESSMENT_RUNTIME' AND feature_contract_revision='v1' AND effective_until IS NULL")).rows[0].policy_version);
  let published=false,installed=false;
  try {
    const before=await fx.snapshot(); const slotsBefore=await count();
    await policy(initial,initial+1,'UNKNOWN',4000);published=true;
    const deadline=(await migration.query(
      "SELECT effective_from FROM compliance_feature_policies WHERE feature_code='DIGITAL_USE_ASSESSMENT_RUNTIME' AND feature_contract_revision='v1' AND policy_version=$1",[initial+1])).rows[0].effective_from as Date;
    // The ordinary command actually writes the new 201 receipt. A disposable
    // test-only trigger makes that physical SQL statement cross the existing
    // policy effective boundary without changing clock or business data.
    await fx.adminPool.query(`CREATE FUNCTION c01_receipt_deadline_delay() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_sleep(GREATEST(0,extract(epoch FROM timestamptz '${deadline.toISOString()}'-clock_timestamp()))::double precision + 0.1);
        RETURN NEW;
      END $$;
      CREATE TRIGGER c01_receipt_deadline_delay BEFORE UPDATE ON idempotency_keys FOR EACH ROW
      WHEN (NEW.command_type='PROBLEM_FORMULATION_REVIEW_RESOLVE' AND NEW.response_status=201)
      EXECUTE FUNCTION c01_receipt_deadline_delay()`);
    installed=true;
    const operation=central.recheckDigitalUseProblemFormulation(fx.pool,fx.input,fx.candidate)
      .then(value=>({value,error:null}),error=>({value:null,error}));
    let sawReceiptSleep=false,finished=false;
    void operation.then(()=>{finished=true});
    for(let i=0;i<240 && !finished;i++){
      const observed=await fx.adminPool.query(
        "SELECT 1 FROM pg_stat_activity WHERE wait_event='PgSleep' AND query LIKE 'UPDATE idempotency_keys%'");
      if(observed.rowCount){sawReceiptSleep=true;break}
      await new Promise(r=>setTimeout(r,25));
    }
    const outcome=await operation;
    const observedAfter=await fx.snapshot();
    console.log('C01_RECEIPT_DEADLINE_CONTRAST '+JSON.stringify({
      sawReceiptSleep,returnedStatus:outcome.value?.status??null,errorCode:outcome.error?.code??null,
      resultingPhase:observedAfter.case.phase,formulations:observedAfter.pf.length,receiptDelta:await count()-slotsBefore,
    }));
    expect(sawReceiptSleep,'the actual success receipt UPDATE must have reached the delayed server-side SQL').toBe(true);
    expect(outcome.error).toMatchObject({code:'COMPLIANCE_BLOCKED'});
    expect(await fx.snapshot()).toEqual(before);
    expect(await count()).toBe(slotsBefore);
  }finally{
    try {
      if(installed)await fx.adminPool.query('DROP TRIGGER c01_receipt_deadline_delay ON idempotency_keys; DROP FUNCTION c01_receipt_deadline_delay()');
      if(published){
        await migration.query(`SELECT pg_sleep(GREATEST(0,extract(epoch FROM effective_from-clock_timestamp()))::double precision)
          FROM compliance_feature_policies WHERE feature_code='DIGITAL_USE_ASSESSMENT_RUNTIME'
          AND feature_contract_revision='v1' AND policy_version=$1`,[initial+1]);
        await policy(initial+1,initial+2,'NOT_APPLICABLE',0);
      }
    }finally{await migration.end();await fx.cleanup()}
  }
},60_000);


// Instrument the dedicated real pool, not the domain decisions or returned
// rows. Read the actual installed RLS purpose just before the first Family
// resolution, and count SQL statements selecting structured assertion bodies
// (without inspecting or logging their actual values).
async function observeC01Sql<T>(pool:pg.Pool, action:()=>Promise<T>,
  afterQuery?:(statement:string,query:(sql:string,values?:unknown[])=>Promise<any>,parameters:unknown)=>Promise<void>) {
  const originalConnect=pool.connect.bind(pool);
  const familyPurposes:string[]=[];
  let rawStructuredReads=0;
  const settlementPrecedingStatements:string[]=[];
  const spy=vi.spyOn(pool,'connect').mockImplementation((async()=>{
    const client=await originalConnect();
    const originalQuery=client.query;
    const originalRelease=client.release;
    const query=originalQuery.bind(client) as any;
    let previousStatement='';
    client.query=(async(sql:any,...args:any[])=>{
      const statement=typeof sql==='string'?sql:sql.text as string;
      if(/FROM families f\s+JOIN family_members fm/i.test(statement)){
        const row=(await query('SELECT app_current_purpose() AS purpose')).rows[0];
        familyPurposes.push(String(row.purpose));
      }
      const from=statement.search(/\bFROM assertions a\b/i);
      if(from>=0&&/\ba\.content\b/.test(statement.slice(0,from)))rawStructuredReads++;
      const result=await query(sql,...args);
      if(statement==='COMMIT'||statement==='ROLLBACK')settlementPrecedingStatements.push(previousStatement);
      previousStatement=statement;
      if(afterQuery)await afterQuery(statement,query,args[0]);
      return result;
    }) as typeof client.query;
    client.release=((...args:any[])=>{
      client.query=originalQuery;client.release=originalRelease;return (originalRelease as any).apply(client,args);
    }) as typeof client.release;
    return client;
  }) as any);
  try{return {value:await action(),familyPurposes,rawStructuredReads,settlementPrecedingStatements}}finally{spy.mockRestore()}
}

it('M1PF C01 performs the first actual Family membership resolution only in FAMILY_MANAGEMENT after authenticated identity',async()=>{
  const fx=await preparedRecheck();
  try{
    const proof=await observeC01Sql(fx.pool,()=>central.recheckDigitalUseProblemFormulation(fx.pool,fx.input,fx.candidate));
    console.log('C01_FIRST_FAMILY_PURPOSE '+JSON.stringify({first:proof.familyPurposes[0],count:proof.familyPurposes.length,status:proof.value.status}));
    expect(proof.value.status).toBe(201);
    expect(proof.familyPurposes.length).toBeGreaterThan(0);
    expect(proof.familyPurposes.every(p=>p==='FAMILY_MANAGEMENT')).toBe(true);
    expect(proof.rawStructuredReads).toBeGreaterThan(0);
    expect(proof.settlementPrecedingStatements).toEqual([expect.stringContaining('clock_timestamp() AS release_at')]);
    const replay=await observeC01Sql(fx.pool,()=>central.recheckDigitalUseProblemFormulation(fx.pool,fx.input,async()=>{
      throw new Error('must not rerun candidate');
    }));
    expect(replay.value).toEqual(proof.value);
    expect(replay.settlementPrecedingStatements).toEqual([expect.stringContaining('clock_timestamp() AS release_at')]);
  }finally{await fx.cleanup()}
},60_000);

it.each(['B','F','DURATION'] as const)('M1PF C01 rejects unavailable same-case participant structured source before triage body projection (%s synthetic contrast)',async(selection)=>{
  const fx=await preparedRecheck();
  try{
    // Preserve an actual earlier authorized set in the duration control.
    // The central checker itself must independently reject its later gap.
    const prior=selection==='DURATION'?await currentAuthorizedRecheckFixture(fx):null;
    const prefix=selection==='DURATION'?'DUA:v1:a1001.duration.learning_research_homework:':'DUA:v1:01003.family_relationship:';
    // Two genuine authenticated subjects in one family and case; use the
    // existing invitation/identity binding and participation response routes.
    const invitation=await invite(fx.app,fx.manager.token,fx.caseId,fx.targetPersonId);
    expect(invitation.statusCode).toBe(201);
    const {inviteToken,participationId}=invitation.json();
    const harness={app:fx.app,admin:fx.adminPool,close:async()=>{}};
    const binding=await startBinding(harness,{
      guardian:fx.manager,familyId:fx.familyId,targetPersonId:fx.targetPersonId,
      invitationToken:inviteToken,participationId,
    },'m1-c01-private-'+randomUUID());
    const confirmed=await confirmerDecision(harness,fx.manager.token,binding.pairingChallenge,{personId:fx.targetPersonId,decision:'AFFIRM'});
    expect(confirmed.statusCode).toBe(200);
    const issued=await candidateSession(harness,binding.contextToken);expect(issued.statusCode).toBe(200);
    const teenToken=issued.json().sessionToken as string;
    const teenSession=verifyToken(teenToken,TEST_SESSION_SECRET,-1)!;
    expect(teenSession.accountId).not.toBe(fx.manager.accountId);
    const accepted=await acceptInvite(fx.app,teenToken,inviteToken);expect(accepted.statusCode).toBe(200);
    const source=await fx.app.inject({method:'POST',url:'/api/v1/participations/'+participationId+'/responses',
      headers:commandHeaders(teenToken,randomUUID()),payload:{content:'隔离测试本人关系回答 '+selection}});
    expect(source.statusCode).toBe(201);
    const privateMessage=source.json().id as string;
    const sourceProof=await fx.adminPool.query('SELECT actor_account_id,source_person_id,case_id FROM dialogue_messages WHERE id=$1',[privateMessage]);
    expect(sourceProof.rows).toEqual([{actor_account_id:teenSession.accountId,source_person_id:fx.targetPersonId,case_id:fx.caseId}]);
    // Test-only existing historical structured material based on that real
    // private source. There is no new participant-assessment write route;
    // the fixture does not simulate a Case phase or assert a production writer.
    const {rows:[privateRow]}=await fx.adminPool.query(`INSERT INTO assertions
      (family_id,case_id,subject_person_id,source_person_id,source_message_id,source_kind,
       occurred_time_state,confirmation_status,kind,content)
      VALUES ($1,$2,$3,$3,$4,'SELF_STATEMENT','UNKNOWN','UNCONFIRMED','STATEMENT',$5) RETURNING id`,
      [fx.familyId,fx.caseId,fx.targetPersonId,privateMessage,prefix+JSON.stringify(selection==='DURATION'
        ?{state:'KNOWN',minutesPerDay:70,certainty:'ESTIMATE'}:{state:'KNOWN',selection})]);
    const {rows:[ownRow]}=await fx.adminPool.query(`SELECT a.id FROM assertions a WHERE a.case_id=$1 AND a.source_person_id=$2
       AND starts_with(a.content,$3)
       AND NOT EXISTS(SELECT 1 FROM assertions s WHERE s.supersedes_id=a.id)`,
       [fx.caseId,fx.manager.personId,prefix]);
    const ownRef={type:'ASSERTION' as const,id:ownRow.id as string};
    const privateRef={type:'ASSERTION' as const,id:privateRow.id as string};
    const allowed=await withRlsTransaction(fx.pool,{...fx.input.actor,familyId:fx.familyId,purpose:'FAMILY_MANAGEMENT'},
      tx=>listFormulationAccessibleEvidenceRefs(tx,fx.caseId,[ownRef,privateRef]));
    expect(allowed).toEqual([ownRef]);
    const read=await fx.app.inject({method:'GET',url:fx.casePath+'/scene',headers:auth(fx.manager.token)});
    expect(read.statusCode).toBe(200);
    const scene=read.json();
    const node=scene.nodes.find((n:any)=>n.nodeCode==='01003');
    const before=await fx.snapshot();
    let supplierCalls=0;
    const proof=await observeC01Sql(fx.pool,()=>central.recheckDigitalUseProblemFormulation(fx.pool,{
      ...fx.input,expectedCaseVersion:scene.caseVersion,expectedNodeRevision:node.revision,
    },async(tx)=>{supplierCalls++;return fx.candidate(tx)}));
    const after=await fx.snapshot();
    console.log('C01_PRIVATE_SOURCE_CONTRAST '+JSON.stringify({
      authorizedSourceCount:allowed.length,rawStructuredReads:proof.rawStructuredReads,supplierCalls,
      status:proof.value.status,code:(proof.value.body as any)?.code,unchanged:JSON.stringify(before)===JSON.stringify(after)
    }));
    expect(proof.rawStructuredReads).toBe(0);
    expect(supplierCalls).toBe(0);
    expect(proof.value.status).toBe(422);
    expect(proof.value.body).toMatchObject({code:'PROBLEM_FORMULATION_EVIDENCE_INVALID'});
    expect(after).toEqual(before);
    if(prior!==null){
      // The first triage check already denies this real inaccessible target
      // report. Independently exercise the new 008 central checker under
      // the same existing write-path Family/Case locks with only the previously
      // authorized candidate; it must not read *any* report body to reject.
      const narrow=await observeCentralConflictProjection(fx,prior.relevant,()=>withRlsTransaction(fx.pool,
        {...fx.input.actor,familyId:fx.familyId,purpose:'FAMILY_MANAGEMENT'},async(tx)=>{
          expect(await lockFamilyForPrimaryDecision(tx,fx.familyId)).toBe(true);
          expect((await lockCaseForProblemFormulation(tx,fx.caseId))?.id).toBe(fx.caseId);
          const {rows:[clock]}=await tx.query('SELECT clock_timestamp() AS t');
          return validateDigitalUseRecheckFormulationContent(tx,{familyId:fx.familyId,caseId:fx.caseId,
            targetPersonId:fx.targetPersonId,asOf:clock.t as Date,authorizedTriageRefs:prior.triageRefs},prior.candidate);
        }).then(value=>({value,error:null}),error=>({value:null,error})));
      expect(narrow.value.error).toMatchObject({code:'PROBLEM_FORMULATION_EVIDENCE_INVALID'});
      expect(narrow.broadBodyReads).toBe(0);
      expect(narrow.exactIdBodyReads).toBe(0);
      expect(narrow.rawStructuredReads).toBe(0);
      expect(await fx.snapshot()).toEqual(before);
      console.log('C01_CENTRAL_UNAVAILABLE_DURATION '+JSON.stringify({code:narrow.value.error?.code,
        broadBodyReads:narrow.broadBodyReads,exactIdBodyReads:narrow.exactIdBodyReads,unchanged:true}));
    }
  }finally{await fx.cleanup()}
},60_000);


it('M1PF C01 physical successful receipt UPDATE crosses real session expiry independently of assessment policy',async()=>{
  const fx=await preparedRecheck();
  let installed=false;
  try {
    const before=await fx.snapshot();
    const count=async()=>Number((await fx.adminPool.query(
      "SELECT count(*) AS n FROM idempotency_keys WHERE actor_account_id=$1 AND command_type='PROBLEM_FORMULATION_REVIEW_RESOLVE'",
      [fx.manager.accountId])).rows[0].n);
    const slotsBefore=await count();
    // Isolated server fixture only: the actual logged-in account & epoch,
    // verified through the existing token implementation, with a short TTL.
    const exp=Math.ceil(Date.now()/1000)+4;
    const shortToken=signToken({...fx.input.session,exp},TEST_SESSION_SECRET);
    const session=verifyToken(shortToken,TEST_SESSION_SECRET,fx.input.session.epoch);
    expect(session).not.toBeNull();
    await fx.adminPool.query(`CREATE FUNCTION c01_session_deadline_delay() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_sleep(GREATEST(0,extract(epoch FROM to_timestamp(${exp})-clock_timestamp()))::double precision + 0.1);
        RETURN NEW;
      END $$;
      CREATE TRIGGER c01_session_deadline_delay BEFORE UPDATE ON idempotency_keys FOR EACH ROW
      WHEN (NEW.command_type='PROBLEM_FORMULATION_REVIEW_RESOLVE' AND NEW.response_status=201)
      EXECUTE FUNCTION c01_session_deadline_delay()`);
    installed=true;
    const operation=central.recheckDigitalUseProblemFormulation(fx.pool,{...fx.input,session:session!},fx.candidate)
      .then(value=>({value,error:null}),error=>({value:null,error}));
    let sawReceiptSleep=false,finished=false;
    void operation.then(()=>{finished=true});
    for(let i=0;i<240&&!finished;i++){
      const observed=await fx.adminPool.query("SELECT 1 FROM pg_stat_activity WHERE wait_event='PgSleep' AND query LIKE 'UPDATE idempotency_keys%'");
      if(observed.rowCount){sawReceiptSleep=true;break}
      await new Promise(r=>setTimeout(r,25));
    }
    const outcome=await operation;
    console.log('C01_SESSION_DEADLINE_CONTRAST '+JSON.stringify({sawReceiptSleep,code:outcome.error?.code??null,receiptDelta:await count()-slotsBefore}));
    expect(sawReceiptSleep).toBe(true);
    expect(outcome.error).toMatchObject({code:'UNAUTHENTICATED'});
    expect(await fx.snapshot()).toEqual(before);
    expect(await count()).toBe(slotsBefore);
  }finally{
    if(installed)await fx.adminPool.query('DROP TRIGGER c01_session_deadline_delay ON idempotency_keys; DROP FUNCTION c01_session_deadline_delay()');
    await fx.cleanup();
  }
},60_000);

it('M1PF C01 physical post-receipt authority revalidation crosses a real Evidence expiry independently of policy and session',async()=>{
  const fx=await preparedRecheck();
  try{
    const {rows:[clock]}=await fx.adminPool.query("SELECT clock_timestamp()+interval '5 seconds' AS deadline");
    const deadline=clock.deadline as Date;
    // An actual authorized, currently valid structured statement through the
    // existing Evidence owner. It is mandatory for the complete triage snapshot
    // and candidate; no professional threshold or Case state is simulated.
    const evidence=await withRlsTransaction(fx.pool,{...fx.input.actor,familyId:fx.familyId,purpose:'FAMILY_MANAGEMENT'},
      tx=>recordStatement(tx,{familyId:fx.familyId,caseId:fx.caseId,actorAccountId:fx.manager.accountId,
        actorPersonId:fx.manager.personId,purpose:'FAMILY_MANAGEMENT'},{
        subjectPersonId:fx.targetPersonId,sourcePersonId:fx.manager.personId,sourceKind:'OTHER_MEMBER_RELAY',
        occurredTimeState:'UNKNOWN',confirmationStatus:'UNCONFIRMED',validUntil:deadline,
        content:'DUA:v1:triage.other_needs:'+JSON.stringify({state:'KNOWN',present:false})
      }));
    const before=await fx.snapshot();
    const count=async()=>Number((await fx.adminPool.query(
      "SELECT count(*) AS n FROM idempotency_keys WHERE actor_account_id=$1 AND command_type='PROBLEM_FORMULATION_REVIEW_RESOLVE'",
      [fx.manager.accountId])).rows[0].n);
    const slotsBefore=await count();
    const allowed=await withRlsTransaction(fx.pool,{...fx.input.actor,familyId:fx.familyId,purpose:'FAMILY_MANAGEMENT'},
      tx=>listFormulationAccessibleEvidenceRefs(tx,fx.caseId,[{type:'ASSERTION',id:evidence.id}]));
    expect(allowed).toHaveLength(1);
    let wroteReceipt=false,sleptAfterAuthorityRead=false,candidateHadEvidence=false;
    const proof=await observeC01Sql(fx.pool,()=>central.recheckDigitalUseProblemFormulation(fx.pool,fx.input,async(tx)=>{
      const candidate=await fx.candidate(tx);
      candidateHadEvidence=candidate?.dependencyRefs.some(dep=>dep.type==='EVIDENCE'&&dep.evidence.id===evidence.id)===true;
      expect(candidateHadEvidence).toBe(true);
      return candidate;
    }).then(value=>({value,error:null}),error=>({value:null,error})),async(statement,query)=>{
      if(/^UPDATE idempotency_keys\b/i.test(statement.trim()))wroteReceipt=true;
      if(wroteReceipt&&!sleptAfterAuthorityRead&&/source_kind, valid_from, valid_until, supersedes_id/i.test(statement)){
        sleptAfterAuthorityRead=true;
        const beforeSleep=(await query('SELECT clock_timestamp() AS t')).rows[0].t as Date;
        expect(beforeSleep.getTime()).toBeLessThan(deadline.getTime());
        await query("SELECT pg_sleep(GREATEST(0,extract(epoch FROM $1::timestamptz-clock_timestamp()))::double precision+0.1)",[deadline]);
      }
    });
    console.log('C01_EVIDENCE_DEADLINE_CONTRAST '+JSON.stringify({wroteReceipt,sleptAfterAuthorityRead,candidateHadEvidence,
      code:proof.value.error?.code??null,receiptDelta:await count()-slotsBefore,
      finalClock:proof.settlementPrecedingStatements.at(-1)?.includes('clock_timestamp() AS release_at')===true}));
    expect(wroteReceipt).toBe(true);
    expect(sleptAfterAuthorityRead).toBe(true);
    expect(proof.value.error).toMatchObject({code:'PROBLEM_FORMULATION_DEPENDENCY_INVALID'});
    expect(proof.settlementPrecedingStatements).toEqual([expect.stringContaining('clock_timestamp() AS release_at')]);
    expect(await fx.snapshot()).toEqual(before);
    expect(await count()).toBe(slotsBefore);
  }finally{await fx.cleanup()}
},60_000);


// Time windows of actual persisted Evidence, not a mock clock, simulated
// clinical rule or administrative mutation. The existing 003 owner accepts
// these synthetic structured statements and their future validFrom.
async function futureRecheckMaterial(scope:'target'|'actor') {
  const fx=await preparedRecheck();
  try{
    const {rows:[clock]}=await fx.adminPool.query("SELECT clock_timestamp()+interval '6 seconds' AS deadline");
    const deadline=clock.deadline as Date;
    const ctx={...fx.input.actor,familyId:fx.familyId,purpose:'FAMILY_MANAGEMENT'};
    const evidence=await withRlsTransaction(fx.pool,ctx,
      tx=>recordStatement(tx,{familyId:fx.familyId,caseId:fx.caseId,actorAccountId:fx.manager.accountId,
        actorPersonId:fx.manager.personId,purpose:'FAMILY_MANAGEMENT'},{
        subjectPersonId:scope==='target'?fx.targetPersonId:fx.manager.personId,
        sourcePersonId:fx.manager.personId,sourceKind:scope==='target'?'OTHER_MEMBER_RELAY':'SELF_STATEMENT',
        occurredTimeState:'UNKNOWN',confirmationStatus:'UNCONFIRMED',validFrom:deadline,
        content:scope==='target'
          ? 'DUA:v1:01003.family_relationship:'+JSON.stringify({state:'KNOWN',selection:'F'})
          : 'DUA:v1:a2003.reason:'+JSON.stringify({state:'KNOWN',text:'隔离试验未来生效的本人说明'})
      }));
    const allowed=await withRlsTransaction(fx.pool,ctx,
      tx=>listFormulationAccessibleEvidenceRefs(tx,fx.caseId,[{type:'ASSERTION',id:evidence.id}]));
    expect(allowed).toEqual([{type:'ASSERTION',id:evidence.id}]);
    const count=async()=>Number((await fx.adminPool.query(
      "SELECT count(*) AS n FROM idempotency_keys WHERE actor_account_id=$1 AND command_type='PROBLEM_FORMULATION_REVIEW_RESOLVE'",
      [fx.manager.accountId])).rows[0].n);
    const read=async()=>withRlsTransaction(fx.pool,ctx,async(tx)=>{
      const {rows:[clock]}=await tx.query('SELECT clock_timestamp() AS t');
      const asOf=clock.t as Date;
      const snapshot=await readAccessibleDigitalUseRecheckTriage(tx,{familyId:fx.familyId,caseId:fx.caseId,
        targetPersonId:fx.targetPersonId,asOf});
      expect(snapshot).not.toBeNull();
      const sources=await readDigitalUseProblemFormulationSources(tx,{actor:fx.input.actor,familyId:fx.familyId,caseId:fx.caseId});
      return {asOf,refCount:snapshot!.refs.length,triageHasFuture:snapshot!.refs.some(r=>r.id===evidence.id),
        outcome:evaluateIntegratedTriage(projectIntegratedTriageEvidence(snapshot!.rows)).outcome,
        candidateHasFuture:sources.ok&&sources.refs.some(r=>r.id===evidence.id)};
    });
    return {...fx,evidence,deadline,count,read};
  }catch(e){await fx.cleanup();throw e}
}

it('M1PF C01 future validFrom boundary permits ordinary settlement while the complete source snapshot is still current',async()=>{
  const fx=await futureRecheckMaterial('target');
  try{
    const before=await fx.read();
    expect(before.asOf.getTime()).toBeLessThan(fx.deadline.getTime());
    expect(before).toMatchObject({outcome:'A2003',triageHasFuture:false,candidateHasFuture:false});
    const slotsBefore=await fx.count();
    const proof=await observeC01Sql(fx.pool,()=>central.recheckDigitalUseProblemFormulation(fx.pool,fx.input,async(tx)=>{
      const candidate=await fx.candidate(tx);
      expect(candidate).not.toBeNull();
      expect(candidate!.dependencyRefs.some(d=>d.type==='EVIDENCE'&&d.evidence.id===fx.evidence.id)).toBe(false);
      return candidate;
    }));
    const {rows:[afterClock]}=await fx.adminPool.query('SELECT clock_timestamp() AS t');
    expect((afterClock.t as Date).getTime()).toBeLessThan(fx.deadline.getTime());
    expect(proof.value.status).toBe(201);
    expect(proof.settlementPrecedingStatements).toEqual([expect.stringContaining('clock_timestamp() AS release_at')]);
    expect(await fx.count()-slotsBefore).toBe(1);
    expect((await fx.snapshot()).pf).toHaveLength(2);
    console.log('C01_VALID_FROM_WITHIN_WINDOW '+JSON.stringify({outcome:before.outcome,refs:before.refCount,
      futureExcluded:!before.triageHasFuture,status:proof.value.status,receiptDelta:await fx.count()-slotsBefore}));
  }finally{await fx.cleanup()}
},60_000);

it.each(['target','actor'] as const)('M1PF C01 future validFrom boundary crossing during post-receipt authority queries rolls back stale candidate (%s source)',async(scope)=>{
  const fx=await futureRecheckMaterial(scope);
  try{
    const sourceBefore=await fx.read(), before=await fx.snapshot(), slotsBefore=await fx.count();
    expect(sourceBefore.asOf.getTime()).toBeLessThan(fx.deadline.getTime());
    expect(sourceBefore).toMatchObject({outcome:'A2003',triageHasFuture:false,candidateHasFuture:false});
    let wroteReceipt=false,sleptAfterAuthorityRead=false,supplierCalls=0;
    const proof=await observeC01Sql(fx.pool,()=>central.recheckDigitalUseProblemFormulation(fx.pool,fx.input,async(tx)=>{
      supplierCalls++;
      const candidate=await fx.candidate(tx);
      expect(candidate).not.toBeNull();
      expect(candidate!.dependencyRefs.some(d=>d.type==='EVIDENCE'&&d.evidence.id===fx.evidence.id)).toBe(false);
      return candidate;
    }).then(value=>({value,error:null}),error=>({value:null,error})),async(statement,query)=>{
      if(/^UPDATE idempotency_keys\b/i.test(statement.trim()))wroteReceipt=true;
      if(wroteReceipt&&!sleptAfterAuthorityRead&&/source_kind, valid_from, valid_until, supersedes_id/i.test(statement)){
        sleptAfterAuthorityRead=true;
        const beforeSleep=(await query('SELECT clock_timestamp() AS t')).rows[0].t as Date;
        expect(beforeSleep.getTime()).toBeLessThan(fx.deadline.getTime());
        await query("SELECT pg_sleep(GREATEST(0,extract(epoch FROM $1::timestamptz-clock_timestamp()))::double precision+0.12)",[fx.deadline]);
      }
    });
    const sourceAfter=await fx.read(), after=await fx.snapshot();
    expect(sourceAfter.asOf.getTime()).toBeGreaterThanOrEqual(fx.deadline.getTime());
    if(scope==='target'){
      expect(sourceAfter).toMatchObject({outcome:'BLOCKED',triageHasFuture:true});
      expect(sourceAfter.refCount).toBe(sourceBefore.refCount+1);
    }else{
      expect(sourceAfter).toMatchObject({outcome:'A2003',triageHasFuture:false,candidateHasFuture:true});
      expect(sourceAfter.refCount).toBe(sourceBefore.refCount);
    }
    console.log('C01_VALID_FROM_CROSS_WINDOW '+JSON.stringify({scope,wroteReceipt,sleptAfterAuthorityRead,supplierCalls,
      before:{outcome:sourceBefore.outcome,refs:sourceBefore.refCount,candidateHasFuture:sourceBefore.candidateHasFuture},
      after:{outcome:sourceAfter.outcome,refs:sourceAfter.refCount,candidateHasFuture:sourceAfter.candidateHasFuture},
      status:proof.value.value?.status??null,code:proof.value.error?.code??null,receiptDelta:await fx.count()-slotsBefore,
      resultingPhase:after.case.phase,formulations:after.pf.length,
      finalClock:proof.settlementPrecedingStatements.at(-1)?.includes('clock_timestamp() AS release_at')===true}));
    expect(wroteReceipt).toBe(true);
    expect(sleptAfterAuthorityRead).toBe(true);
    expect(supplierCalls).toBe(1);
    expect(proof.value.error).toMatchObject({code:'PROBLEM_FORMULATION_DEPENDENCY_INVALID'});
    expect(proof.settlementPrecedingStatements).toEqual([expect.stringContaining('clock_timestamp() AS release_at')]);
    expect(after).toEqual(before);
    expect(await fx.count()).toBe(slotsBefore);
    if(scope==='target'){
      // New explicit request after the material becomes current: the old
      // positive route is no longer available. Do not invoke the supplier.
      let retryCalls=0;
      const retry=await central.recheckDigitalUseProblemFormulation(fx.pool,{...fx.input,idempotencyKey:randomUUID()},async()=>{
        retryCalls++;return null;
      });
      expect(retry.status).toBe(409);
      expect(retryCalls).toBe(0);
      expect(await fx.snapshot()).toEqual(before);
    }else{
      // New explicit request after the authorized report has become current:
      // the actual deterministic candidate must now retain its new dependency.
      const retry=await central.recheckDigitalUseProblemFormulation(fx.pool,{...fx.input,idempotencyKey:randomUUID()},async(tx)=>{
        const candidate=await fx.candidate(tx);
        expect(candidate).not.toBeNull();
        expect(candidate!.dependencyRefs.some(d=>d.type==='EVIDENCE'&&d.evidence.id===fx.evidence.id)).toBe(true);
        return candidate;
      });
      expect(retry.status).toBe(201);
      const settled=await fx.snapshot();
      expect(settled.pf).toHaveLength(2);
      expect(settled.pf.at(-1)?.dependency_refs).toEqual(expect.arrayContaining([{type:'EVIDENCE',evidence:{type:'ASSERTION',id:fx.evidence.id}}]));
      expect(await fx.count()-slotsBefore).toBe(1);
    }
  }finally{await fx.cleanup()}
},60_000);


// Isolate 008's actual validation SQL from the historical PRESENT supplier.
// This is the central seam only: the future 012 supplier must construct its
// own current candidate under the shared owner locks, not call old PRESENT.
async function observeCentralConflictProjection<T>(fx:Awaited<ReturnType<typeof preparedRecheck>>,
  allowed:ReadonlySet<string>, action:()=>Promise<T>) {
  let broadBodyReads=0,targetExactSetBodyReads=0,exactIdBodyReads=0,unexpectedIdReads=0;
  const proof=await observeC01Sql(fx.pool,action,async(statement,_query,parameters)=>{
    const compact=statement.replace(/\s+/g,' ').trim();
    const raw=compact.search(/\bFROM assertions a\b/i);
    if(raw>=0&&/\ba\.content\b/.test(compact.slice(0,raw))){
      if(/a\.subject_person_id\s*=\s*\$3/i.test(compact)&&/a\.id\s*=\s*ANY\(/i.test(compact))targetExactSetBodyReads++;
      else broadBodyReads++;
    }
    if(/^SELECT content FROM assertions WHERE id = \$1 AND case_id = \$2\b/i.test(compact)){
      exactIdBodyReads++;
      if(!Array.isArray(parameters)||typeof parameters[0]!=='string'||!allowed.has(parameters[0]))unexpectedIdReads++;
    }
  });
  return {...proof,broadBodyReads,targetExactSetBodyReads,exactIdBodyReads,unexpectedIdReads};
}

async function currentAuthorizedRecheckFixture(fx:Awaited<ReturnType<typeof preparedRecheck>>){
  return withRlsTransaction(fx.pool,{...fx.input.actor,familyId:fx.familyId,purpose:'FAMILY_MANAGEMENT'},async(tx)=>{
    const candidate=await fx.candidate(tx);
    expect(candidate).not.toBeNull();
    const {rows:[clock]}=await tx.query('SELECT clock_timestamp() AS t');
    const triage=await readAccessibleDigitalUseRecheckTriage(tx,{familyId:fx.familyId,caseId:fx.caseId,
      targetPersonId:fx.targetPersonId,asOf:clock.t as Date});
    expect(triage).not.toBeNull();
    const relevant=triage!.rows.filter(row=>
      /^DUA:v1:a1001\.(?:duration\.[^:]+|impact\.(?:sleep|study_or_necessary_affairs|real_world_activity_displacement)):/s.test(row.content));
    return {candidate:candidate!,relevant:new Set(relevant.map(row=>row.id)),triageRefs:triage!.refs};
  });
}

async function addRecheckStatement(fx:Awaited<ReturnType<typeof preparedRecheck>>,subjectPersonId:string,content:string){
  return withRlsTransaction(fx.pool,{...fx.input.actor,familyId:fx.familyId,purpose:'FAMILY_MANAGEMENT'},
    tx=>recordStatement(tx,{familyId:fx.familyId,caseId:fx.caseId,actorAccountId:fx.manager.accountId,
      actorPersonId:fx.manager.personId,purpose:'FAMILY_MANAGEMENT'},{
      subjectPersonId,sourcePersonId:fx.manager.personId,
      sourceKind:subjectPersonId===fx.manager.personId?'SELF_STATEMENT':'OTHER_MEMBER_RELAY',
      occurredTimeState:'UNKNOWN',confirmationStatus:'UNCONFIRMED',content
    }));
}

it('M1PF C01 central conflict projection reads only authorized exact target report IDs, not unrelated same-case structured material',async()=>{
  const fx=await preparedRecheck();
  try{
    // Capture the actual attainable candidate before recording an unrelated,
    // fully authorized actor-owned statement. The 008 command revalidates its
    // necessary current target refs under its own locks. The older 012
    // demonstration preflight is outside this measured scope.
    const {candidate,relevant}=await currentAuthorizedRecheckFixture(fx);
    const other=await addRecheckStatement(fx,fx.manager.personId,
      'DUA:v1:a1001.impact.sleep:'+JSON.stringify({state:'KNOWN',impacted:false}));
    expect(candidate.evidenceRefs.some(ref=>ref.id===other.id)).toBe(false);
    expect(relevant.has(other.id)).toBe(false);
    const before=await fx.snapshot();
    const count=async()=>Number((await fx.adminPool.query(
      "SELECT count(*) AS n FROM idempotency_keys WHERE actor_account_id=$1 AND command_type='PROBLEM_FORMULATION_REVIEW_RESOLVE'",
      [fx.manager.accountId])).rows[0].n);
    const slotsBefore=await count();
    const proof=await observeCentralConflictProjection(fx,relevant,
      ()=>central.recheckDigitalUseProblemFormulation(fx.pool,fx.input,async()=>candidate));
    console.log('C01_CENTRAL_CONFLICT_SCOPE '+JSON.stringify({status:proof.value.status,broadBodyReads:proof.broadBodyReads,
      targetExactSetBodyReads:proof.targetExactSetBodyReads,exactIdBodyReads:proof.exactIdBodyReads,unexpectedIdReads:proof.unexpectedIdReads,
      authorizedTargetReportCount:relevant.size,receiptDelta:await count()-slotsBefore}));
    expect(proof.value.status).toBe(201);
    expect(proof.broadBodyReads).toBe(0);
    expect(proof.targetExactSetBodyReads).toBeGreaterThan(0);
    expect(proof.exactIdBodyReads).toBe(relevant.size);
    expect(proof.unexpectedIdReads).toBe(0);
    expect(proof.settlementPrecedingStatements).toEqual([expect.stringContaining('clock_timestamp() AS release_at')]);
    expect((await fx.snapshot()).pf).toHaveLength(before.pf.length+1);
    expect(await count()-slotsBefore).toBe(1);
  }finally{await fx.cleanup()}
},60_000);

it('M1PF C01 central narrow conflict projection still requires both actual duration reports and preserves valid conflict',async()=>{
  const fx=await preparedRecheck();
  try{
    const first=await addRecheckStatement(fx,fx.targetPersonId,
      'DUA:v1:a1001.duration.total_auxiliary:'+JSON.stringify({state:'KNOWN',minutesPerDay:120,certainty:'ESTIMATE'}));
    const second=await addRecheckStatement(fx,fx.targetPersonId,
      'DUA:v1:a1001.duration.total_auxiliary:'+JSON.stringify({state:'KNOWN',minutesPerDay:360,certainty:'ESTIMATE'}));
    const {candidate,relevant}=await currentAuthorizedRecheckFixture(fx);
    const matching=candidate.conflicts.find(c=>c.evidenceRefs?.some(r=>r.id===first.id)&&c.evidenceRefs?.some(r=>r.id===second.id));
    expect(matching).toBeDefined();
    expect(relevant.has(first.id)&&relevant.has(second.id)).toBe(true);
    const before=await fx.snapshot();
    const omitted=await observeCentralConflictProjection(fx,relevant,
      ()=>central.recheckDigitalUseProblemFormulation(fx.pool,fx.input,async()=>({
        ...candidate,conflicts:candidate.conflicts.filter(c=>c!==matching),
        evidenceRefs:candidate.evidenceRefs.filter(r=>r.id!==second.id),
        dependencyRefs:candidate.dependencyRefs.filter(d=>d.type!=='EVIDENCE'||d.evidence.id!==second.id),
      })));
    const afterOmitted=await fx.snapshot();
    expect(omitted.value.status).toBe(422);
    expect(omitted.value.body).toMatchObject({code:'PROBLEM_FORMULATION_EVIDENCE_INVALID'});
    expect(afterOmitted).toEqual(before);
    const accepted=await observeCentralConflictProjection(fx,relevant,
      ()=>central.recheckDigitalUseProblemFormulation(fx.pool,{...fx.input,idempotencyKey:randomUUID()},async()=>candidate));
    expect(accepted.value.status).toBe(201);
    const {rows:[current]}=await fx.adminPool.query('SELECT conflicts FROM problem_formulations WHERE case_id=$1 ORDER BY version DESC LIMIT 1',[fx.caseId]);
    const preserved=current.conflicts.some((c:any)=>c.evidenceRefs?.some((r:any)=>r.id===first.id)&&c.evidenceRefs?.some((r:any)=>r.id===second.id));
    expect(preserved).toBe(true);
    console.log('C01_CENTRAL_DURATION_CONFLICT '+JSON.stringify({omittedStatus:omitted.value.status,acceptedStatus:accepted.value.status,
      omittedWide:omitted.broadBodyReads,acceptedWide:accepted.broadBodyReads,omittedExact:omitted.exactIdBodyReads,
      acceptedExact:accepted.exactIdBodyReads,unexpected:omitted.unexpectedIdReads+accepted.unexpectedIdReads,
      eligibleTargetReports:relevant.size,preserved,unchangedOnRejection:JSON.stringify(afterOmitted)===JSON.stringify(before)}));
    for(const result of [omitted,accepted]){
      expect(result.broadBodyReads).toBe(0);
      expect(result.exactIdBodyReads).toBe(relevant.size);
      expect(result.unexpectedIdReads).toBe(0);
    }
  }finally{await fx.cleanup()}
},60_000);
