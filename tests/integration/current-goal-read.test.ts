import {recordGoalFixtureObservation,withGoalFixtureObservation} from '../support/goal-v3-observation-fixture.js';
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import { buildIntakeFixtureApp, readIntakePublicationRef } from '../support/intake-publication.js';
import { randomBytes, randomUUID } from 'node:crypto';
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

async function waitForBlockingPid(adminPool: pg.Pool, blockerPid: number): Promise<number> {
  for (let i = 0; i < 100; i += 1) {
    const { rows } = await adminPool.query<{ pid: number }>(
      `SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))`,
      [blockerPid]
    );
    if (rows[0]) return rows[0].pid;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out waiting for query blocked on PID ${blockerPid}`);
}

it('serves GET /api/v1/cases/:id/goals/current with strict disclosure, NEEDS_REVIEW preservation, old-F binding separation, no HEAD, and zero business writes', async () => {
  const ctx = await setupDigitalUseConfirmedFormulationScenario({ completeA2010: false });
  try {
    const { app, adminPool, manager, familyId, casePath, caseId, pfId, pfVersion, formulation } = ctx;

    // 1. HEAD disabled and unauthenticated fails 401
    const headRes = await app.inject({ method: 'HEAD', url: `${casePath}/goals/current`, headers: auth(manager.token) });
    expect(headRes.statusCode).toBe(404);
    const unauthRes = await app.inject({ method: 'GET', url: `${casePath}/goals/current` });
    expect(unauthRes.statusCode).toBe(401);

    // 2. Non-existent Case -> 404 CASE_NOT_FOUND; invalid UUID -> 422
    const badUuid = await app.inject({ method: 'GET', url: '/api/v1/cases/not-a-uuid/goals/current', headers: auth(manager.token) });
    expect(badUuid.statusCode).toBe(422);
    const missingCase = await app.inject({ method: 'GET', url: `/api/v1/cases/${randomUUID()}/goals/current`, headers: auth(manager.token) });
    expect(missingCase.statusCode).toBe(404);
    expect(missingCase.json().code).toBe('CASE_NOT_FOUND');

    // 3. Before any Goal: ABSENT goal, SAVE ALLOWED (A2010 incomplete), CONFIRM BLOCKED
    const r0 = await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(manager.token) });
    expect(r0.statusCode, r0.body).toBe(200);
    expect(r0.headers['cache-control']).toBe('no-store');
    expect(r0.json()).toEqual({
      caseId,
      caseVersion: ctx.caseVersion,
      currentFormulation: {
        state: 'AVAILABLE',
        formulationId: pfId,
        formulationVersion: pfVersion,
        status: 'CONFIRMED',
        reviewState: 'CURRENT',
      },
      goal: { state: 'ABSENT' },
      save: {
        decision: 'ALLOWED',
        basis: { caseVersion: ctx.caseVersion, formulationId: pfId, formulationVersion: pfVersion },
      },
      confirm: { decision: 'BLOCKED' },
    });

    // 4. SAVE Goal v1 -> PRESENT goal, SAVE ALLOWED, CONFIRM BLOCKED (A2010 incomplete)
    const baselineRef = formulation.evidenceRefs[0];
    const saveRes = await app.inject({
      method: 'POST',
      url: `${casePath}/goals`,
      headers: { ...commandHeaders(manager.token, 'cgr-save-v1'), 'if-match': `"case-v${ctx.caseVersion}"` },
      payload: {
        operation: 'SAVE',
        clarification: {"statementVersion":"PERSONAL_GOAL_V2","intent":"OBSERVABLE_CHANGE","observableChange":"Reduce evening phone time","reduction":"NO","protections":{"sleep":{"kind":"PROVIDED","index":1,"condition":"Usual bedtime stays unchanged.","caregiverAction":"I stop my own prompt before bedtime.","observation":"Record usual bedtime."},"necessaryLearningOrContact":{"kind":"PROVIDED","index":2,"condition":"Necessary learning and family contact stay available.","caregiverAction":"I keep essential access available.","observation":"Check whether an essential contact or task was missed."},"familyConflict":{"kind":"PROVIDED","index":3,"condition":"Pause discussion when disagreement escalates.","caregiverAction":"I pause my own discussion when conflict increases.","observation":"Record whether we stopped the discussion as agreed."}}} as const,
        problemFormulationId: pfId,
        problemFormulationVersion: pfVersion,
        baselineRefs: [baselineRef],
        targetDescription: 'Reduce evening phone time',
        observationMethod: 'Family evening log',
        observationWindow: '14 days',
        protectiveConditions: ['No shaming', 'Usual bedtime stays unchanged.', 'Necessary learning and family contact stay available.', 'Pause discussion when disagreement escalates.'],
        parentActions: ['Turn off Wi-Fi at 21:30'],
        reviewPoint: 'Day 7 review',
        dependencyRefs: formulation.dependencyRefs,
        participantResponsibilities: [],
      },
    });
    expect(saveRes.statusCode, saveRes.body).toBe(201);
    const saved = saveRes.json();

    const r1 = await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(manager.token) });
    expect(r1.statusCode, r1.body).toBe(200);
    const b1 = r1.json();
    expect(b1.goal).toEqual({
      state: 'PRESENT',
      goalId: saved.goalId,
      goalVersion: 1,
      lifecycleStatus: 'ACTIVE',
      confirmationState: 'UNCONFIRMED',
      reviewState: 'CURRENT',
      boundFormulation: {
        state: 'AVAILABLE',
        formulationId: pfId,
        formulationVersion: pfVersion,
      },
      content: {
        state: 'AVAILABLE',
        value: {
          clarification: {"statementVersion":"PERSONAL_GOAL_V2","intent":"OBSERVABLE_CHANGE","observableChange":"Reduce evening phone time","reduction":"NO","protections":{"sleep":{"kind":"PROVIDED","index":1,"condition":"Usual bedtime stays unchanged.","caregiverAction":"I stop my own prompt before bedtime.","observation":"Record usual bedtime."},"necessaryLearningOrContact":{"kind":"PROVIDED","index":2,"condition":"Necessary learning and family contact stay available.","caregiverAction":"I keep essential access available.","observation":"Check whether an essential contact or task was missed."},"familyConflict":{"kind":"PROVIDED","index":3,"condition":"Pause discussion when disagreement escalates.","caregiverAction":"I pause my own discussion when conflict increases.","observation":"Record whether we stopped the discussion as agreed."}}} as const,
          targetDescription: 'Reduce evening phone time',
          observationMethod: 'Family evening log',
          observationWindow: '14 days',
          protectiveConditions: ['No shaming', 'Usual bedtime stays unchanged.', 'Necessary learning and family contact stay available.', 'Pause discussion when disagreement escalates.'],
          parentActions: ['Turn off Wi-Fi at 21:30'],
          reviewPoint: 'Day 7 review',
          baselineRefs: { state: 'AVAILABLE', value: [baselineRef] },
          dependencyRefs: { state: 'AVAILABLE', value: formulation.dependencyRefs },
          participantResponsibilities: { state: 'AVAILABLE', value: [] },
        },
      },
      confirmation: { state: 'UNAVAILABLE' },
    });
    expect(b1.goal).not.toHaveProperty('id');
    expect(b1.save.decision).toBe('ALLOWED');
    expect(b1.confirm).toEqual({ decision: 'BLOCKED' });

    // 5. Simulate newer confirmed Formulation v2 while Goal v1 remains bound to v1:
    //    currentFormulation reports v2; boundFormulation reports v1; SAVE basis is v2; CONFIRM is BLOCKED.
    await adminPool.query(
      `UPDATE problem_formulations SET status = 'SUPERSEDED', updated_at = now() WHERE id = $1`,
      [pfId]
    );
    const { rows: [pf2] } = await adminPool.query<{ id: string }>(
      `INSERT INTO problem_formulations (
         family_id, case_id, version, status, review_state,
         primary_problem, key_factors, evidence_refs, unknowns, conflicts,
         scene_fit, alternative_explanations, reassessment_conditions, exit_conditions,
         confirmed_by_person_id, confirmed_at, dependency_refs, supersedes_version
       ) SELECT
         family_id, case_id, 2, 'CONFIRMED', 'CURRENT',
         primary_problem, key_factors, evidence_refs, unknowns, conflicts,
         scene_fit, alternative_explanations, reassessment_conditions, exit_conditions,
         confirmed_by_person_id, now(), dependency_refs, 1
       FROM problem_formulations WHERE id = $1 RETURNING id`,
      [pfId]
    );
    const rStaleBound = await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(manager.token) });
    expect(rStaleBound.statusCode, rStaleBound.body).toBe(200);
    expect(rStaleBound.json().currentFormulation).toMatchObject({
      state: 'AVAILABLE',
      formulationId: pf2.id,
      formulationVersion: 2,
      status: 'CONFIRMED',
      reviewState: 'CURRENT',
    });
    expect(rStaleBound.json().goal.boundFormulation).toEqual({
      state: 'AVAILABLE',
      formulationId: pfId,
      formulationVersion: 1,
    });
    expect(rStaleBound.json().save).toEqual({
      decision: 'ALLOWED',
      basis: { caseVersion: saved.caseVersion, formulationId: pf2.id, formulationVersion: 2 },
    });
    expect(rStaleBound.json().confirm).toEqual({ decision: 'BLOCKED' });
    expect(familyId).toBeTruthy();
  } finally {
    await ctx.cleanup();
  }
});

async function setupProtectedGoalScenario(
  ctx: Awaited<ReturnType<typeof setupDigitalUseConfirmedFormulationScenario>>
) {
  const migrator = new pg.Client({ connectionString: process.env['MIGRATION_DATABASE_URL'] });
  const keyId = `cgr_http_${randomUUID()}`;
  const secret = randomBytes(32);

  await migrator.connect();
  try {
    await migrator.query(
      'INSERT INTO app.goal_responsibility_commit_keys (key_id, secret_bytes) VALUES ($1, $2)',
      [keyId, secret]
    );
    vi.stubEnv('GOAL_RESPONSIBILITY_COMMIT_KEY_ID', keyId);
    vi.stubEnv('GOAL_RESPONSIBILITY_COMMIT_KEY', secret.toString('hex'));

    const { app, adminPool, manager, familyId, caseId, casePath, targetPersonId, formulation, pfId, pfVersion } = ctx;
    const inviteRes = await invite(app, manager.token, caseId, targetPersonId);
    expect(inviteRes.statusCode, inviteRes.body).toBe(201);
    const { inviteToken, participationId } = inviteRes.json();

    const binding = await startBinding(
      { app, admin: adminPool, close: async () => {} },
      { guardian: manager, familyId, targetPersonId, invitationToken: inviteToken, participationId },
      `cgr_child_${randomUUID()}`
    );
    const conf = await confirmerDecision(
      { app, admin: adminPool, close: async () => {} },
      manager.token,
      binding.attemptId,
      { personId: targetPersonId, decision: 'AFFIRM' }
    );
    expect(conf.statusCode, conf.body).toBe(200);
    const cand = await candidateSession({ app, admin: adminPool, close: async () => {} }, binding.contextToken);
    expect(cand.statusCode, cand.body).toBe(200);
    const childToken = cand.json().sessionToken as string;
    const accept = await acceptInvite(app, childToken, inviteToken);
    expect(accept.statusCode, accept.body).toBe(200);

    const baselineRef = formulation.evidenceRefs[0];
    const observationReceipt=await recordGoalFixtureObservation(app,{token:manager.token,caseId,caseVersion:ctx.caseVersion,formulationId:pfId,formulationVersion:pfVersion});
    const saveV1 = await app.inject({
      method: 'POST',
      url: `${casePath}/goals`,
      headers: { ...commandHeaders(manager.token, 'cgr-prot-v1'), 'if-match': `"case-v${ctx.caseVersion}"` },
      payload: withGoalFixtureObservation({
        operation: 'SAVE',
        clarification: {"statementVersion":"PERSONAL_GOAL_V2","intent":"OBSERVABLE_CHANGE","observableChange":"Protected phone boundary","reduction":"NO","protections":{"sleep":{"kind":"PROVIDED","index":1,"condition":"Usual bedtime stays unchanged.","caregiverAction":"I stop my own prompt before bedtime.","observation":"Record usual bedtime."},"necessaryLearningOrContact":{"kind":"PROVIDED","index":2,"condition":"Necessary learning and family contact stay available.","caregiverAction":"I keep essential access available.","observation":"Check whether an essential contact or task was missed."},"familyConflict":{"kind":"PROVIDED","index":3,"condition":"Pause discussion when disagreement escalates.","caregiverAction":"I pause my own discussion when conflict increases.","observation":"Record whether we stopped the discussion as agreed."}}} as const,
        problemFormulationId: pfId,
        problemFormulationVersion: pfVersion,
        baselineRefs: [baselineRef],
        targetDescription: 'Protected phone boundary',
        observationMethod: 'Evening check',
        observationWindow: '7 days',
        protectiveConditions: ['Supportive dialogue', 'Usual bedtime stays unchanged.', 'Necessary learning and family contact stay available.', 'Pause discussion when disagreement escalates.'],
        parentActions: ['Gentle reminder at 21:20'],
        reviewPoint: 'Day 7',
        dependencyRefs: formulation.dependencyRefs,
        participantResponsibilities: [],
      },observationReceipt),
    });
    expect(saveV1.statusCode, saveV1.body).toBe(201);
    const g1 = saveV1.json();

    const commitResp = await app.inject({
      method: 'POST',
      url: `/api/v1/participations/${participationId}/responses`,
      headers: commandHeaders(childToken, 'cgr-child-commit'),
      payload: {
        operation: 'CONFIRM_GOAL_RESPONSIBILITY',
        goalId: g1.goalId,
        goalVersion: g1.goalVersion,
        expectedCaseVersion: g1.caseVersion,
        responsibility: 'Put phone on charger at 21:30',
      },
    });
    expect(commitResp.statusCode, commitResp.body).toBe(201);
    const committedAssertionId = commitResp.json().assertionId as string;

    const saveV2 = await app.inject({
      method: 'POST',
      url: `${casePath}/goals`,
      headers: { ...commandHeaders(manager.token, 'cgr-prot-v2'), 'if-match': `"case-v${g1.caseVersion}"` },
      payload: withGoalFixtureObservation({
        operation: 'SAVE',
        clarification: {"statementVersion":"PERSONAL_GOAL_V2","intent":"OBSERVABLE_CHANGE","observableChange":"Protected phone boundary","reduction":"NO","protections":{"sleep":{"kind":"PROVIDED","index":1,"condition":"Usual bedtime stays unchanged.","caregiverAction":"I stop my own prompt before bedtime.","observation":"Record usual bedtime."},"necessaryLearningOrContact":{"kind":"PROVIDED","index":2,"condition":"Necessary learning and family contact stay available.","caregiverAction":"I keep essential access available.","observation":"Check whether an essential contact or task was missed."},"familyConflict":{"kind":"PROVIDED","index":3,"condition":"Pause discussion when disagreement escalates.","caregiverAction":"I pause my own discussion when conflict increases.","observation":"Record whether we stopped the discussion as agreed."}}} as const,
        problemFormulationId: pfId,
        problemFormulationVersion: pfVersion,
        baselineRefs: [baselineRef],
        targetDescription: 'Protected phone boundary',
        observationMethod: 'Evening check',
        observationWindow: '7 days',
        protectiveConditions: ['Supportive dialogue', 'Usual bedtime stays unchanged.', 'Necessary learning and family contact stay available.', 'Pause discussion when disagreement escalates.'],
        parentActions: ['Gentle reminder at 21:20'],
        reviewPoint: 'Day 7',
        dependencyRefs: [
          ...formulation.dependencyRefs,
          { type: 'EVIDENCE', evidence: { type: 'ASSERTION', id: committedAssertionId } },
        ],
        participantResponsibilities: [
          {
            personId: targetPersonId,
            responsibility: 'Put phone on charger at 21:30',
            evidenceRefs: [{ type: 'ASSERTION', id: committedAssertionId }],
          },
        ],
      },observationReceipt),
    });
    expect(saveV2.statusCode, saveV2.body).toBe(201);
    const g2 = saveV2.json();

    return { keyId, secret, migrator, participationId, childToken, g2, committedAssertionId,observationReceipt };
  } catch (err) {
    await migrator.end().catch(() => {});
    throw err;
  }
}

it('gates protected 059 confirmation behind the finite bridge, checks expiry & DB clock skew, and proves two-winner concurrency with zero writes', async () => {
  const ctx = await setupDigitalUseConfirmedFormulationScenario({ completeA2010: true });
  let migrator: pg.Client | undefined;

  try {
    const prot = await setupProtectedGoalScenario(ctx);
    migrator = prot.migrator;
    const { keyId, secret, participationId, childToken, g2, committedAssertionId } = prot;
    const { app, adminPool, manager, familyId, casePath } = ctx;

    vi.stubEnv('GOAL_RESPONSIBILITY_COMMIT_KEY_ID', keyId);
    vi.stubEnv('GOAL_RESPONSIBILITY_COMMIT_KEY', secret.toString('hex'));

    // Non-manager child gets uniform 404 CASE_NOT_FOUND
    const childRead = await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(childToken) });
    expect(childRead.statusCode).toBe(404);
    expect(childRead.json().code).toBe('CASE_NOT_FOUND');

    // Missing signing key -> CONFIRM MUST be UNKNOWN, protected refs masked
    vi.stubEnv('GOAL_RESPONSIBILITY_COMMIT_KEY_ID', '');
    vi.stubEnv('GOAL_RESPONSIBILITY_COMMIT_KEY', '');
    const rNoKey = await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(manager.token) });
    expect(rNoKey.statusCode, rNoKey.body).toBe(200);
    expect(rNoKey.json().confirm).toEqual({ decision: 'UNKNOWN' });
    expect(rNoKey.json().goal.content.value.dependencyRefs).toEqual({ state: 'MASKED' });
    expect(rNoKey.json().goal.content.value.participantResponsibilities).toEqual({ state: 'MASKED' });
    expect(rNoKey.body).not.toContain(committedAssertionId);

    // With signing key -> CONFIRM ALLOWED, protected refs STILL masked, zero writes & guard = 0
    vi.stubEnv('GOAL_RESPONSIBILITY_COMMIT_KEY_ID', keyId);
    vi.stubEnv('GOAL_RESPONSIBILITY_COMMIT_KEY', secret.toString('hex'));
    const countsBefore = await adminPool.query<{ events: string; audits: string; guards: string }>(
      `SELECT
         (SELECT count(*) FROM case_events)::text AS events,
         (SELECT count(*) FROM business_audit_events)::text AS audits,
         (SELECT count(*) FROM app.goal_responsibility_access)::text AS guards`
    );
    const rWithKey = await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(manager.token) });
    expect(rWithKey.statusCode, rWithKey.body).toBe(200);
    expect(rWithKey.json().confirm).toEqual({
      decision: 'ALLOWED',
      basis: { caseVersion: g2.caseVersion, goalId: g2.goalId, goalVersion: 2 },
    });
    expect(rWithKey.json().goal.content.value.dependencyRefs).toEqual({ state: 'MASKED' });
    expect(rWithKey.json().goal.content.value.participantResponsibilities).toEqual({ state: 'MASKED' });
    expect(rWithKey.body).not.toContain(committedAssertionId);

    const countsAfter = await adminPool.query<{ events: string; audits: string; guards: string }>(
      `SELECT
         (SELECT count(*) FROM case_events)::text AS events,
         (SELECT count(*) FROM business_audit_events)::text AS audits,
         (SELECT count(*) FROM app.goal_responsibility_access)::text AS guards`
    );
    expect(countsAfter.rows[0]).toEqual(countsBefore.rows[0]);
    expect(countsAfter.rows[0]?.guards).toBe('0');

    // DB clock vs JS process clock skew (>= boundary): DB clock already passed exp, JS Date.now() skewed 10s behind -> 401!
    const { rows: [dbNow] } = await adminPool.query<{ sec: number }>('SELECT floor(extract(epoch FROM clock_timestamp()))::int AS sec');
    const skewedToken = signToken(
      { accountId: manager.accountId, epoch: 0, exp: dbNow.sec },
      TEST_SESSION_SECRET
    );
    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue((dbNow.sec - 10) * 1000);
    try {
      const skewedRes = await app.inject({
        method: 'GET',
        url: `${casePath}/goals/current`,
        headers: auth(skewedToken),
      });
      expect(skewedRes.statusCode).toBe(401);
    } finally {
      dateNowSpy.mockRestore();
    }

    // Two-winner concurrency Order A: Logout / epoch increment holds Account FOR UPDATE first -> GET blocks and gets 401
    const blockerA = await adminPool.connect();
    try {
      await blockerA.query('BEGIN');
      const { rows: [bPid] } = await blockerA.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await blockerA.query('SELECT id FROM accounts WHERE id = $1 FOR UPDATE', [manager.accountId]);
      const blockedGetPromise = app.inject({
        method: 'GET',
        url: `${casePath}/goals/current`,
        headers: auth(manager.token),
      });
      await waitForBlockingPid(adminPool, bPid.pid);
      await blockerA.query('UPDATE accounts SET session_epoch = session_epoch + 1 WHERE id = $1', [manager.accountId]);
      await blockerA.query('COMMIT');
      const blockedGetRes = await blockedGetPromise;
      expect(blockedGetRes.statusCode).toBe(401);
    } finally {
      await blockerA.query('ROLLBACK').catch(() => {});
      blockerA.release();
    }

    // Re-login after logout -> Order B: GET acquires Account FOR SHARE (paused on Family lock), concurrent Logout waits on GET -> GET returns 200, then Logout commits so subsequent GET returns 401
    const manager2 = await loginWithLabel(app, `cgr-mgr-relogin-${randomUUID()}`);
    // Re-bind fresh session epoch for same manager account via admin reset + signToken or real login via openid? Wait: loginWithLabel creates a new account, so let's issue token with current epoch 1 after checking DB:
    const { rows: [accRow] } = await adminPool.query<{ session_epoch: number }>(
      'SELECT session_epoch FROM accounts WHERE id = $1',
      [manager.accountId]
    );
    const tokenEpoch1 = signToken(
      { accountId: manager.accountId, epoch: accRow.session_epoch, exp: Math.floor(Date.now() / 1000) + 300 },
      TEST_SESSION_SECRET
    );
    const famBlocker = await adminPool.connect();
    const logoutWaiter = await adminPool.connect();
    try {
      await famBlocker.query('BEGIN');
      const { rows: [fPid] } = await famBlocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await famBlocker.query('SELECT id FROM families WHERE id = $1 FOR UPDATE', [familyId]);

      const readFirstPromise = app.inject({
        method: 'GET',
        url: `${casePath}/goals/current`,
        headers: auth(tokenEpoch1),
      });
      // GET now holds Account FOR SHARE and blocks on famBlocker waiting for Family lock
      const readPid = await waitForBlockingPid(adminPool, fPid.pid);

      await logoutWaiter.query('BEGIN');
      const logoutPromise = logoutWaiter.query(
        'UPDATE accounts SET session_epoch = session_epoch + 1 WHERE id = $1',
        [manager.accountId]
      );
      // Logout writer now blocks on readPid (which holds Account FOR SHARE)!
      await waitForBlockingPid(adminPool, readPid);

      // Release Family lock -> read-first completes 200 with its valid pre-logout result, then logout commits
      await famBlocker.query('COMMIT');
      const readFirstRes = await readFirstPromise;
      expect(readFirstRes.statusCode, readFirstRes.body).toBe(200);
      expect(readFirstRes.json().confirm.decision).toBe('ALLOWED');

      await logoutPromise;
      await logoutWaiter.query('COMMIT');

      const postLogoutRes = await app.inject({
        method: 'GET',
        url: `${casePath}/goals/current`,
        headers: auth(tokenEpoch1),
      });
      expect(postLogoutRes.statusCode).toBe(401);
    } finally {
      await famBlocker.query('ROLLBACK').catch(() => {});
      await logoutWaiter.query('ROLLBACK').catch(() => {});
      famBlocker.release();
      logoutWaiter.release();
      void manager2;
    }

    // Issue token for new epoch 2 for remainder of test
    const { rows: [accRow2] } = await adminPool.query<{ session_epoch: number }>(
      'SELECT session_epoch FROM accounts WHERE id = $1',
      [manager.accountId]
    );
    const tokenEpoch2 = signToken(
      { accountId: manager.accountId, epoch: accRow2.session_epoch, exp: Math.floor(Date.now() / 1000) + 300 },
      TEST_SESSION_SECRET
    );

    // Formal ConfirmGoal via real POST -> Case PLANNING, confirmation AVAILABLE, SAVE/CONFIRM BLOCKED, then child withdrawal -> NEEDS_REVIEW preserved!
    const realConfirm = await app.inject({
      method: 'POST',
      url: `${casePath}/goals`,
      headers: { ...commandHeaders(tokenEpoch2, 'cgr-real-confirm'), 'if-match': `"case-v${g2.caseVersion}"` },
      payload: { operation: 'CONFIRM', goalId: g2.goalId, goalVersion: 2 },
    });
    expect(realConfirm.statusCode, realConfirm.body).toBe(200);

    const rConfirmed = await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(tokenEpoch2) });
    expect(rConfirmed.statusCode, rConfirmed.body).toBe(200);
    expect(rConfirmed.json().goal).toMatchObject({
      state: 'PRESENT',
      goalId: g2.goalId,
      goalVersion: 2,
      lifecycleStatus: 'ACTIVE',
      confirmationState: 'CONFIRMED',
      reviewState: 'CURRENT',
      confirmation: {
        state: 'AVAILABLE',
        confirmedBy: manager.personId,
        confirmedAt: expect.any(String),
      },
    });
    expect(rConfirmed.json().save).toEqual({ decision: 'BLOCKED' });
    expect(rConfirmed.json().confirm).toEqual({ decision: 'BLOCKED' });

    // Child withdraws -> confirmed ACTIVE Goal enters NEEDS_REVIEW (NOT ABSENT) & stale POST fails 409
    const retractRes = await withdrawParticipation(app, childToken, participationId);
    expect(retractRes.statusCode, retractRes.body).toBe(200);
    const rAfterWithdraw = await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(tokenEpoch2) });
    expect(rAfterWithdraw.statusCode, rAfterWithdraw.body).toBe(200);
    expect(rAfterWithdraw.json().goal).toMatchObject({
      state: 'PRESENT',
      goalId: g2.goalId,
      goalVersion: 2,
      lifecycleStatus: 'ACTIVE',
      confirmationState: 'CONFIRMED',
      reviewState: 'NEEDS_REVIEW',
      confirmation: {
        state: 'AVAILABLE',
        confirmedBy: manager.personId,
      },
    });
    expect(rAfterWithdraw.json().confirm).toEqual({ decision: 'BLOCKED' });

    const staleConfirm = await app.inject({
      method: 'POST',
      url: `${casePath}/goals`,
      headers: { ...commandHeaders(tokenEpoch2, 'cgr-stale-confirm'), 'if-match': `"case-v${g2.caseVersion}"` },
      payload: { operation: 'CONFIRM', goalId: g2.goalId, goalVersion: 2 },
    });
    expect(staleConfirm.statusCode).toBe(409);

    // Real infrastructure failure propagates 500 rather than masquerading as ABSENT/UNKNOWN
    const originalDbUrl = process.env['DATABASE_URL']!;
    process.env['DATABASE_URL'] = 'postgres://xiaoshuyin_app:wrong_pw@127.0.0.1:55490/xiaoshuyin_test';
    const brokenApp = await buildApp();
    await brokenApp.ready();
    try {
      const errRes = await brokenApp.inject({
        method: 'GET',
        url: `${casePath}/goals/current`,
        headers: auth(tokenEpoch2),
      });
      expect(errRes.statusCode).toBe(500);
    } finally {
      process.env['DATABASE_URL'] = originalDbUrl;
      await brokenApp.close();
    }
  } finally {
    vi.unstubAllEnvs();
    await migrator?.end().catch(() => {});
    await ctx.cleanup();
  }
});

it('B-1 / 55P03 / post-commit: recovers DB 42501 via SAVEPOINT without silent ROLLBACK, retries 55P03 once and 500s on exhaustion, and enforces post-commit expiry short-circuit', async () => {
  const ctx = await setupDigitalUseConfirmedFormulationScenario({ completeA2010: true });
  let migrator: pg.Client | undefined;
  try {
    const prot = await setupProtectedGoalScenario(ctx);
    migrator = prot.migrator;
    const { app, adminPool, manager, caseId, casePath, pfId, pfVersion, formulation } = ctx;

    // 1. B-1: DB rejects proof with SQLSTATE 42501 (signing key present in JS env, missing in DB) ->
    // SAVEPOINT recovers so GET returns 200 UNKNOWN and outer COMMIT actually commits (command === 'COMMIT').
    vi.stubEnv('GOAL_RESPONSIBILITY_COMMIT_KEY_ID', 'missing-db-key-id');
    vi.stubEnv('GOAL_RESPONSIBILITY_COMMIT_KEY', prot.secret.toString('hex'));

    const origQuery = pg.Client.prototype.query as (...args: unknown[]) => unknown;
    const commitCommands: string[] = [];
    const spy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
      const sqlText = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
      const result = origQuery.apply(this, args);
      if (typeof sqlText === 'string' && sqlText.trim().toUpperCase() === 'COMMIT' && result && typeof (result as Promise<pg.QueryResult>).then === 'function') {
        (result as Promise<pg.QueryResult>).then((res) => {
          if (res?.command) commitCommands.push(res.command);
        }).catch(() => {});
      }
      return result;
    });

    try {
      const rDb42501 = await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(manager.token) });
      expect(rDb42501.statusCode, rDb42501.body).toBe(200);
      expect(rDb42501.json().confirm).toEqual({ decision: 'UNKNOWN' });
      expect(rDb42501.json().goal.content.value.dependencyRefs).toEqual({ state: 'MASKED' });
      expect(rDb42501.json().goal.content.value.participantResponsibilities).toEqual({ state: 'MASKED' });
      expect(rDb42501.body).not.toContain(prot.committedAssertionId);
      expect(commitCommands.length).toBeGreaterThanOrEqual(1);
      expect(commitCommands.every((cmd) => cmd === 'COMMIT')).toBe(true);
    } finally {
      spy.mockRestore();
    }

    // 2. 55P03 single automatic retry succeeds when contention clears after attempt 1; double 55P03 fails closed 500
    vi.stubEnv('GOAL_RESPONSIBILITY_COMMIT_KEY_ID', prot.keyId);
    vi.stubEnv('GOAL_RESPONSIBILITY_COMMIT_KEY', prot.secret.toString('hex'));

    const { rows: [childAccRow] } = await adminPool.query<{ account_id: string }>(
      'SELECT account_id FROM persons WHERE id = $1',
      [ctx.targetPersonId]
    );
    const childAccountId = childAccRow.account_id;

    const childAccHolder = await adminPool.connect();
    try {
      await childAccHolder.query('BEGIN');
      await childAccHolder.query('SELECT id FROM accounts WHERE id = $1 FOR UPDATE', [childAccountId]);
      let saw55p03 = 0;
      let releaseHolderPromise: Promise<unknown> | null = null;
      let holderReleased = false;
      const retrySpy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
        const sqlText = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
        // Wait for contention holder ROLLBACK before attempt 2 starts its BEGIN transaction.
        if (
          this !== childAccHolder &&
          !holderReleased &&
          releaseHolderPromise !== null &&
          typeof sqlText === 'string' &&
          sqlText.trim().toUpperCase() === 'BEGIN'
        ) {
          return releaseHolderPromise.then(() => origQuery.apply(this, args));
        }
        const result = origQuery.apply(this, args);
        if (typeof sqlText === 'string' && sqlText.includes('verify_goal_current_read_protected_proof') && result && typeof (result as Promise<unknown>).then === 'function') {
          (result as Promise<unknown>).catch((err: { code?: string }) => {
            if (err?.code === '55P03' && releaseHolderPromise === null) {
              saw55p03 += 1;
              releaseHolderPromise = origQuery.call(childAccHolder, 'ROLLBACK').then(() => {
                holderReleased = true;
              });
            }
          });
        }
        return result;
      });
      try {
        const retryOk = await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(manager.token) });
        expect(retryOk.statusCode, retryOk.body).toBe(200);
        expect(retryOk.json().confirm.decision).toBe('ALLOWED');
        expect(saw55p03).toBe(1);
      } finally {
        retrySpy.mockRestore();
      }

      // Sustained 55P03 lock -> retry budget exhausted -> HTTP 500
      await childAccHolder.query('BEGIN');
      await childAccHolder.query('SELECT id FROM accounts WHERE id = $1 FOR UPDATE', [childAccountId]);
      const retryFail = await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(manager.token) });
      expect(retryFail.statusCode).toBe(500);
      await childAccHolder.query('ROLLBACK');
    } finally {
      await childAccHolder.query('ROLLBACK').catch(() => {});
      childAccHolder.release();
    }

    // 3. Post-commit expiry short-circuit before writing any 200 bytes (both token exp -> 401 and non-protected valid_until -> 409)
    const { rows: [dbClk] } = await adminPool.query<{ sec: number }>('SELECT floor(extract(epoch FROM clock_timestamp()))::int AS sec');
    const shortToken = signToken(
      { accountId: manager.accountId, epoch: 0, exp: dbClk.sec + 10 },
      TEST_SESSION_SECRET
    );
    let committedOnce = false;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => (committedOnce ? (dbClk.sec + 20) * 1000 : (dbClk.sec + 1) * 1000));
    const commitTriggerSpy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
      const sqlText = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
      const result = origQuery.apply(this, args);
      if (typeof sqlText === 'string' && sqlText.trim().toUpperCase() === 'COMMIT' && result && typeof (result as Promise<unknown>).then === 'function') {
        (result as Promise<unknown>).then(() => {
          committedOnce = true;
        }).catch(() => {});
      }
      return result;
    });
    try {
      const expiredSendRes = await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(shortToken) });
      expect(expiredSendRes.statusCode).toBe(401);
    } finally {
      commitTriggerSpy.mockRestore();
      nowSpy.mockRestore();
    }

    // Non-protected evidence expiry between DB commit and HTTP send -> 409 CASE_PHASE_CONFLICT
    const { rows: [obsClk] } = await adminPool.query<{ sec: number }>('SELECT floor(extract(epoch FROM clock_timestamp()))::int AS sec');
    const { rows: [expiringObs] } = await adminPool.query<{ id: string }>(
      `INSERT INTO observations
         (family_id, case_id, subject_person_id, source_kind, source_person_id,
          occurred_time_state, valid_until, confirmation_status, observation_code,
          value_state, value_type, value_text)
       VALUES ($1, $2, $3, 'SELF_STATEMENT', $4, 'UNKNOWN', to_timestamp($5), 'SOURCE_CONFIRMED', 'cgr_expiring_obs', 'KNOWN', 'TEXT', 'ok')
       RETURNING id`,
      [ctx.familyId, caseId, ctx.targetPersonId, manager.personId, obsClk.sec + 20]
    );
    const saveObsGoal = await app.inject({
      method: 'POST',
      url: `${casePath}/goals`,
      headers: { ...commandHeaders(manager.token, 'cgr-obs-goal'), 'if-match': `"case-v${prot.g2.caseVersion}"` },
      payload: withGoalFixtureObservation({
        operation: 'SAVE',
        clarification: {"statementVersion":"PERSONAL_GOAL_V2","intent":"OBSERVABLE_CHANGE","observableChange":"Expiring obs test","reduction":"NO","protections":{"sleep":{"kind":"PROVIDED","index":1,"condition":"Usual bedtime stays unchanged.","caregiverAction":"I stop my own prompt before bedtime.","observation":"Record usual bedtime."},"necessaryLearningOrContact":{"kind":"PROVIDED","index":2,"condition":"Necessary learning and family contact stay available.","caregiverAction":"I keep essential access available.","observation":"Check whether an essential contact or task was missed."},"familyConflict":{"kind":"PROVIDED","index":3,"condition":"Pause discussion when disagreement escalates.","caregiverAction":"I pause my own discussion when conflict increases.","observation":"Record whether we stopped the discussion as agreed."}}} as const,
        problemFormulationId: pfId,
        problemFormulationVersion: pfVersion,
        baselineRefs: [formulation.evidenceRefs[0]],
        targetDescription: 'Expiring obs test',
        observationMethod: 'Check',
        observationWindow: '7 days',
        protectiveConditions: ['Calm', 'Usual bedtime stays unchanged.', 'Necessary learning and family contact stay available.', 'Pause discussion when disagreement escalates.'],
        parentActions: ['Remind'],
        reviewPoint: 'Day 7',
        dependencyRefs: [
          ...formulation.dependencyRefs,
          { type: 'EVIDENCE', evidence: { type: 'OBSERVATION', id: expiringObs.id } },
        ],
        participantResponsibilities: [],
      },prot.observationReceipt),
    });
    expect(saveObsGoal.statusCode, saveObsGoal.body).toBe(201);

    let obsCommitted = false;
    const obsNowSpy = vi.spyOn(Date, 'now').mockImplementation(() => (obsCommitted ? (obsClk.sec + 30) * 1000 : (obsClk.sec + 1) * 1000));
    const obsCommitSpy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
      const sqlText = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
      const result = origQuery.apply(this, args);
      if (typeof sqlText === 'string' && sqlText.trim().toUpperCase() === 'COMMIT' && result && typeof (result as Promise<unknown>).then === 'function') {
        (result as Promise<unknown>).then(() => {
          obsCommitted = true;
        }).catch(() => {});
      }
      return result;
    });
    try {
      const longToken = signToken(
        { accountId: manager.accountId, epoch: 0, exp: obsClk.sec + 600 },
        TEST_SESSION_SECRET
      );
      const staleSendRes = await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(longToken) });
      expect(staleSendRes.statusCode).toBe(409);
      expect(staleSendRes.json().code).toBe('CASE_PHASE_CONFLICT');
    } finally {
      obsCommitSpy.mockRestore();
      obsNowSpy.mockRestore();
    }
  } finally {
    vi.unstubAllEnvs();
    await migrator?.end().catch(() => {});
    await ctx.cleanup();
  }
}, 60_000);

it('B-2 / Concurrency matrix: samples releaseAt after downstream compliance/consent/scene locks and proves two-winner serialization for hard disable/re-enable and real HTTP writers', async () => {
  const ctx = await setupDigitalUseConfirmedFormulationScenario({ completeA2010: false });
  try {
    const { app, adminPool, manager, familyId, caseId, casePath, targetPersonId, formulation, pfId, pfVersion } = ctx;

    // Grant a real guardian consent & link an observation so we can test Consent revoke + observation expiry under locks.
    const reqConsent = await createConsentRequest(app, manager.token, `b2-con-${randomUUID()}`);
    expect(reqConsent.statusCode, reqConsent.body).toBe(201);
    const granted = await grantConsent(app, manager.token, `b2-grant-${randomUUID()}`, reqConsent.json().requestId);
    expect(granted.statusCode, granted.body).toBe(201);
    const consentId = granted.json().id as string;

    const { rows: [obsRow] } = await adminPool.query<{ id: string }>(
      `INSERT INTO observations
         (family_id, case_id, subject_person_id, source_kind, source_person_id,
          occurred_time_state, valid_until, confirmation_status, observation_code,
          value_state, value_type, value_text)
       VALUES ($1, $2, $3, 'SELF_STATEMENT', $4, 'UNKNOWN', clock_timestamp() + interval '1 hour', 'SOURCE_CONFIRMED', 'b2_clock_obs', 'KNOWN', 'TEXT', 'fresh')
       RETURNING id`,
      [familyId, caseId, targetPersonId, manager.personId]
    );

    const observationReceipt=await recordGoalFixtureObservation(app,{token:manager.token,caseId,caseVersion:ctx.caseVersion,formulationId:pfId,formulationVersion:pfVersion});
    const saveGoalRes = await app.inject({
      method: 'POST',
      url: `${casePath}/goals`,
      headers: { ...commandHeaders(manager.token, 'b2-save-goal'), 'if-match': `"case-v${ctx.caseVersion}"` },
      payload: withGoalFixtureObservation({
        operation: 'SAVE',
        clarification: {"statementVersion":"PERSONAL_GOAL_V2","intent":"OBSERVABLE_CHANGE","observableChange":"B-2 clock & concurrency target","reduction":"NO","protections":{"sleep":{"kind":"PROVIDED","index":1,"condition":"Usual bedtime stays unchanged.","caregiverAction":"I stop my own prompt before bedtime.","observation":"Record usual bedtime."},"necessaryLearningOrContact":{"kind":"PROVIDED","index":2,"condition":"Necessary learning and family contact stay available.","caregiverAction":"I keep essential access available.","observation":"Check whether an essential contact or task was missed."},"familyConflict":{"kind":"PROVIDED","index":3,"condition":"Pause discussion when disagreement escalates.","caregiverAction":"I pause my own discussion when conflict increases.","observation":"Record whether we stopped the discussion as agreed."}}} as const,
        problemFormulationId: pfId,
        problemFormulationVersion: pfVersion,
        baselineRefs: [formulation.evidenceRefs[0]],
        targetDescription: 'B-2 clock & concurrency target',
        observationMethod: 'Daily check',
        observationWindow: '7 days',
        protectiveConditions: ['Respectful tone', 'Usual bedtime stays unchanged.', 'Necessary learning and family contact stay available.', 'Pause discussion when disagreement escalates.'],
        parentActions: ['Check at 20:00'],
        reviewPoint: 'Day 7',
        dependencyRefs: [
          ...formulation.dependencyRefs,
          { type: 'CONSENT', id: consentId, version: 1 },
          { type: 'EVIDENCE', evidence: { type: 'OBSERVATION', id: obsRow.id } },
        ],
        participantResponsibilities: [],
      },observationReceipt),
    });
    expect(saveGoalRes.statusCode, saveGoalRes.body).toBe(201);
    const savedGoal = saveGoalRes.json();

    // Writer 4 (A2010 response) two-winner HTTP serialization before/after completing A2010 (first finish A2003..A2007)
    let scene = (await app.inject({ method: 'GET', url: `${casePath}/scene`, headers: auth(manager.token) })).json();
    const advanceNode = async (nodeCode: string, response: Record<string, unknown>) => {
      const res = await app.inject({
        method: 'POST',
        url: `${casePath}/scene/nodes/${nodeCode}/responses`,
        headers: commandHeaders(manager.token, `b2-node-${nodeCode}`),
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
    await advanceNode('A2003', {
      expectedDuration: { state: 'KNOWN', minutesPerDay: 90, certainty: 'ESTIMATE' },
      reason: { state: 'KNOWN', text: 'Improve sleep.' },
      priorMethods: { state: 'UNKNOWN' },
      observedEffect: { state: 'UNKNOWN' },
      difficulties: { state: 'KNOWN', text: 'Transitions.' },
    });
    await advanceNode('A2004', { decision: 'YES' });
    await advanceNode('A2005', { decision: 'WILLING' });
    await advanceNode('A2007', { timeline: { reviewDate: '2026-12-01', cadence: 'weekly' } });

    // Order B: GET acquires Family FOR UPDATE first (blocked waiting on compliance?), so A2010 POST waits on GET -> GET sees BLOCKED, then A2010 commits!
    const famBlockerA2010 = await adminPool.connect();
    try {
      await famBlockerA2010.query('BEGIN');
      const { rows: [fPid] } = await famBlockerA2010.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await famBlockerA2010.query('SELECT person_id FROM person_compliance_profiles WHERE person_id = $1 FOR UPDATE', [targetPersonId]);
      const getBeforeA2010 = app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(manager.token) });
      // GET holds Family/Case/Goal and blocks on person_compliance_profiles
      const getPid = await waitForBlockingPid(adminPool, fPid.pid);
      const postA2010 = app.inject({
        method: 'POST',
        url: `${casePath}/scene/nodes/A2010/responses`,
        headers: commandHeaders(manager.token, 'b2-node-A2010'),
        payload: {
          targetPersonId,
          expectedCaseVersion: scene.caseVersion,
          expectedNodeRevision: scene.currentNode.revision,
          response: { action: 'GENERATE_SUMMARY' },
        },
      });
      // A2010 POST waits behind GET on Family/Case!
      await waitForBlockingPid(adminPool, getPid);
      await famBlockerA2010.query('COMMIT');

      const [rPreA2010, rPostA2010] = await Promise.all([getBeforeA2010, postA2010]);
      expect(rPreA2010.statusCode, rPreA2010.body).toBe(200);
      expect(rPreA2010.json().confirm).toEqual({ decision: 'BLOCKED' });
      expect(rPostA2010.statusCode, rPostA2010.body).toBe(200);
      scene = rPostA2010.json();
    } finally {
      await famBlockerA2010.query('ROLLBACK').catch(() => {});
      famBlockerA2010.release();
    }

    // Now Order A for A2010: A2010 re-triggers or check post-A2010 GET directly returns ALLOWED
    const rAfterA2010 = await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(manager.token) });
    expect(rAfterA2010.statusCode, rAfterA2010.body).toBe(200);
    expect(rAfterA2010.json().confirm).toEqual({
      decision: 'ALLOWED',
      basis: { caseVersion: scene.caseVersion, goalId: savedGoal.goalId, goalVersion: 1 },
    });

    // B-2 Core proof: block GET on person_compliance_profiles FOR UPDATE, expire non-protected observation while GET waits ->
    // after lock releases, GET samples releaseAt ONLY THEN and returns confirm.decision === 'BLOCKED'!
    const compBlocker = await adminPool.connect();
    try {
      await compBlocker.query('BEGIN');
      const { rows: [cPid] } = await compBlocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await compBlocker.query('SELECT person_id FROM person_compliance_profiles WHERE person_id = $1 FOR UPDATE', [targetPersonId]);
      const getDuringWait = app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(manager.token) });
      await waitForBlockingPid(adminPool, cPid.pid);
      await adminPool.query(
        `UPDATE observations SET valid_until = clock_timestamp() - interval '1 second' WHERE id = $1`,
        [obsRow.id]
      );
      await compBlocker.query('COMMIT');
      const waitRes = await getDuringWait;
      expect(waitRes.statusCode, waitRes.body).toBe(200);
      expect(waitRes.json().confirm).toEqual({ decision: 'BLOCKED' });
    } finally {
      await compBlocker.query('ROLLBACK').catch(() => {});
      compBlocker.release();
    }

    // Restore observation expiry for subsequent concurrency checks
    await adminPool.query(
      `UPDATE observations SET valid_until = clock_timestamp() + interval '1 hour' WHERE id = $1`,
      [obsRow.id]
    );

    // Hard Disable & Re-enable two-winner concurrency (Order A & Order B)
    const disableBlocker = await adminPool.connect();
    try {
      // Order A: Admin locks Account FOR UPDATE -> disables & increments epoch -> GET wakes -> 401
      await disableBlocker.query('BEGIN');
      const { rows: [dPid] } = await disableBlocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await disableBlocker.query('SELECT id FROM accounts WHERE id = $1 FOR UPDATE', [manager.accountId]);
      const blockedGet = app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(manager.token) });
      await waitForBlockingPid(adminPool, dPid.pid);
      await disableBlocker.query(
        `UPDATE accounts SET status = 'DISABLED', session_epoch = session_epoch + 1 WHERE id = $1`,
        [manager.accountId]
      );
      await disableBlocker.query('COMMIT');
      expect((await blockedGet).statusCode).toBe(401);
    } finally {
      await disableBlocker.query('ROLLBACK').catch(() => {});
      disableBlocker.release();
    }

    // Re-enable -> new token succeeds 200
    await adminPool.query(`UPDATE accounts SET status = 'ACTIVE' WHERE id = $1`, [manager.accountId]);
    const { rows: [reEnabledAcc] } = await adminPool.query<{ session_epoch: number }>(
      'SELECT session_epoch FROM accounts WHERE id = $1',
      [manager.accountId]
    );
    let currentToken = signToken(
      { accountId: manager.accountId, epoch: reEnabledAcc.session_epoch, exp: Math.floor(Date.now() / 1000) + 300 },
      TEST_SESSION_SECRET
    );
    expect((await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(currentToken) })).statusCode).toBe(200);

    // Order B Hard Disable: GET locks Account FOR SHARE and blocks on Family -> Admin Disable waits on GET -> GET commits 200 -> Disable commits -> subsequent GET 401
    const famBlockerDis = await adminPool.connect();
    const disWaiter = await adminPool.connect();
    try {
      await famBlockerDis.query('BEGIN');
      const { rows: [fPid] } = await famBlockerDis.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await famBlockerDis.query('SELECT id FROM families WHERE id = $1 FOR UPDATE', [familyId]);
      const readFirst = app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(currentToken) });
      const readPid = await waitForBlockingPid(adminPool, fPid.pid);

      await disWaiter.query('BEGIN');
      const disUpdate = disWaiter.query(
        `UPDATE accounts SET status = 'DISABLED', session_epoch = session_epoch + 1 WHERE id = $1`,
        [manager.accountId]
      );
      await waitForBlockingPid(adminPool, readPid);

      await famBlockerDis.query('COMMIT');
      const rReadFirst = await readFirst;
      expect(rReadFirst.statusCode, rReadFirst.body).toBe(200);
      expect(rReadFirst.json().confirm.decision).toBe('ALLOWED');

      await disUpdate;
      await disWaiter.query('COMMIT');
      expect((await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(currentToken) })).statusCode).toBe(401);
    } finally {
      await famBlockerDis.query('ROLLBACK').catch(() => {});
      await disWaiter.query('ROLLBACK').catch(() => {});
      famBlockerDis.release();
      disWaiter.release();
    }

    // Re-enable again for real HTTP Writer concurrency matrix
    await adminPool.query(`UPDATE accounts SET status = 'ACTIVE' WHERE id = $1`, [manager.accountId]);
    const { rows: [accAfterRe] } = await adminPool.query<{ session_epoch: number }>(
      'SELECT session_epoch FROM accounts WHERE id = $1',
      [manager.accountId]
    );
    currentToken = signToken(
      { accountId: manager.accountId, epoch: accAfterRe.session_epoch, exp: Math.floor(Date.now() / 1000) + 300 },
      TEST_SESSION_SECRET
    );

    // Writer 2 (Real POST /api/v1/consents/:id/revoke) two-winner HTTP concurrency
    // First confirm Order B: GET holds Account FOR SHARE + Consent FOR UPDATE (paused on compliance), POST revoke waits on GET's consent_records lock ->
    // GET finishes with ALLOWED -> POST revoke commits -> subsequent GET sees BLOCKED!
    const revokeCompBlocker = await adminPool.connect();
    try {
      await revokeCompBlocker.query('BEGIN');
      const { rows: [rcPid] } = await revokeCompBlocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await revokeCompBlocker.query('SELECT person_id FROM person_compliance_profiles WHERE person_id = $1 FOR UPDATE', [targetPersonId]);
      const getHoldConsent = app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(currentToken) });
      const getPid2 = await waitForBlockingPid(adminPool, rcPid.pid);
      const postRevoke = revokeConsent(app, currentToken, `b2-rev-${randomUUID()}`, consentId);
      await waitForBlockingPid(adminPool, getPid2);

      await revokeCompBlocker.query('COMMIT');
      const [rPreRevoke, revokeRes] = await Promise.all([getHoldConsent, postRevoke]);
      expect(rPreRevoke.statusCode, rPreRevoke.body).toBe(200);
      expect(rPreRevoke.json().confirm.decision).toBe('ALLOWED');
      expect(revokeRes.statusCode, revokeRes.body).toBe(200);
      expect((await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(currentToken) })).json().confirm).toEqual({
        decision: 'BLOCKED',
      });
    } finally {
      await revokeCompBlocker.query('ROLLBACK').catch(() => {});
      revokeCompBlocker.release();
    }

    // (Removed incomplete placeholder; Consent revoke Order B above + Dispute & Withdraw Order A/B below verify two-winner serialization.)

    // Writer 3 (POST /problem-formulations/:version/dispute) Order A & Order B while Case is in PROBLEM_FORMULATION phase
    const ctxDispB = await setupDigitalUseConfirmedFormulationScenario({ confirmFormulation: false, completeA2010: false });
    try {
      const dispCompB = await ctxDispB.adminPool.connect();
      try {
        await dispCompB.query('BEGIN');
        const { rows: [dcPid] } = await dispCompB.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
        await dispCompB.query('SELECT person_id FROM person_compliance_profiles WHERE person_id = $1 FOR UPDATE', [ctxDispB.targetPersonId]);
        const getPreDisp = ctxDispB.app.inject({ method: 'GET', url: `${ctxDispB.casePath}/goals/current`, headers: auth(ctxDispB.manager.token) });
        const getDispPid = await waitForBlockingPid(ctxDispB.adminPool, dcPid.pid);
        const postDispB = ctxDispB.app.inject({
          method: 'POST',
          url: `${ctxDispB.casePath}/problem-formulations/${ctxDispB.pfVersion}/dispute`,
          headers: { ...commandHeaders(ctxDispB.manager.token, 'disp-order-b'), 'if-match': `"case-v${ctxDispB.caseVersion}"` },
          payload: { note: 'Dispute Order B' },
        });
        await waitForBlockingPid(ctxDispB.adminPool, getDispPid);
        await dispCompB.query('COMMIT');

        const [rPreD, rPostD] = await Promise.all([getPreDisp, postDispB]);
        expect(rPreD.statusCode, rPreD.body).toBe(200);
        expect(rPreD.json().currentFormulation.status).toBe('PRESENTED');
        expect(rPostD.statusCode, rPostD.body).toBe(200);
        expect(rPostD.json().current.status).toBe('DISPUTED');
        expect((await ctxDispB.app.inject({ method: 'GET', url: `${ctxDispB.casePath}/goals/current`, headers: auth(ctxDispB.manager.token) })).json().currentFormulation.status).toBe('DISPUTED');
      } finally {
        await dispCompB.query('ROLLBACK').catch(() => {});
        dispCompB.release();
      }
    } finally {
      await ctxDispB.cleanup();
    }

    const ctxDispA = await setupDigitalUseConfirmedFormulationScenario({ confirmFormulation: false, completeA2010: false });
    try {
      const pfBlockerA = await ctxDispA.adminPool.connect();
      try {
        await pfBlockerA.query('BEGIN');
        const { rows: [pfPid] } = await pfBlockerA.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
        await pfBlockerA.query('SELECT id FROM problem_formulations WHERE case_id = $1 FOR UPDATE', [ctxDispA.caseId]);
        const postDispA = ctxDispA.app.inject({
          method: 'POST',
          url: `${ctxDispA.casePath}/problem-formulations/${ctxDispA.pfVersion}/dispute`,
          headers: { ...commandHeaders(ctxDispA.manager.token, 'disp-order-a'), 'if-match': `"case-v${ctxDispA.caseVersion}"` },
          payload: { note: 'Dispute Order A' },
        });
        // dispute holds Family/Case and blocks on problem_formulations
        const dispPid = await waitForBlockingPid(ctxDispA.adminPool, pfPid.pid);
        const getBehindDisp = ctxDispA.app.inject({ method: 'GET', url: `${ctxDispA.casePath}/goals/current`, headers: auth(ctxDispA.manager.token) });
        await waitForBlockingPid(ctxDispA.adminPool, dispPid);
        await pfBlockerA.query('COMMIT');

        const [rDispA, rGetBehind] = await Promise.all([postDispA, getBehindDisp]);
        expect(rDispA.statusCode, rDispA.body).toBe(200);
        expect(rGetBehind.statusCode, rGetBehind.body).toBe(200);
        expect(rGetBehind.json().currentFormulation.status).toBe('DISPUTED');
      } finally {
        await pfBlockerA.query('ROLLBACK').catch(() => {});
        pfBlockerA.release();
      }
    } finally {
      await ctxDispA.cleanup();
    }

    // Writer 1 (withdrawParticipation) Order A & Order B using a dedicated fresh setup (with active child participation)
    const ctxW = await setupDigitalUseConfirmedFormulationScenario({ completeA2010: true });
    let migW: pg.Client | undefined;
    try {
      const protW = await setupProtectedGoalScenario(ctxW);
      migW = protW.migrator;
      vi.stubEnv('GOAL_RESPONSIBILITY_COMMIT_KEY_ID', protW.keyId);
      vi.stubEnv('GOAL_RESPONSIBILITY_COMMIT_KEY', protW.secret.toString('hex'));

      // Order A: withdrawParticipation locks Family/Case and blocks on case_participants -> GET waits on withdraw -> withdraw commits -> GET wakes and sees BLOCKED!
      const ctxWA = await setupDigitalUseConfirmedFormulationScenario({ completeA2010: true });
      let migWA: pg.Client | undefined;
      try {
        const protWA = await setupProtectedGoalScenario(ctxWA);
        migWA = protWA.migrator;
        vi.stubEnv('GOAL_RESPONSIBILITY_COMMIT_KEY_ID', protWA.keyId);
        vi.stubEnv('GOAL_RESPONSIBILITY_COMMIT_KEY', protWA.secret.toString('hex'));

        const cpBlockerA = await ctxWA.adminPool.connect();
        try {
          await cpBlockerA.query('BEGIN');
          const { rows: [cpPid] } = await cpBlockerA.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
          await cpBlockerA.query('SELECT id FROM case_participants WHERE id = $1 FOR UPDATE', [protWA.participationId]);
          const postWithdrawA = withdrawParticipation(ctxWA.app, protWA.childToken, protWA.participationId);
          // withdrawParticipation holds Family/Case/etc. and blocks on case_participants
          const withdrawPid = await waitForBlockingPid(ctxWA.adminPool, cpPid.pid);
          const getBehindWithdraw = ctxWA.app.inject({
            method: 'GET',
            url: `${ctxWA.casePath}/goals/current`,
            headers: auth(ctxWA.manager.token),
          });
          // GET waits behind withdrawParticipation!
          await waitForBlockingPid(ctxWA.adminPool, withdrawPid);

          await cpBlockerA.query('COMMIT');
          const [wResA, rAfterWithdrawA] = await Promise.all([postWithdrawA, getBehindWithdraw]);
          expect(wResA.statusCode, wResA.body).toBe(200);
          expect(rAfterWithdrawA.statusCode, rAfterWithdrawA.body).toBe(200);
          expect(rAfterWithdrawA.json().confirm).toEqual({ decision: 'BLOCKED' });
        } finally {
          await cpBlockerA.query('ROLLBACK').catch(() => {});
          cpBlockerA.release();
        }
      } finally {
        await migWA?.end().catch(() => {});
        await ctxWA.cleanup();
      }

      // Re-apply protW signing key before Protected Preflight order check & Order B
      vi.stubEnv('GOAL_RESPONSIBILITY_COMMIT_KEY_ID', protW.keyId);
      vi.stubEnv('GOAL_RESPONSIBILITY_COMMIT_KEY', protW.secret.toString('hex'));

      // Codex P1 verification: PREFLIGHT protected-source lock runs strictly BEFORE unified releaseAt clock sampling,
      // which runs strictly BEFORE VERIFY_CURRENT_GOAL_READ_PROOF; and blocking on the protected assertion pauses BEFORE releaseAt.
      const seqEvents: string[] = [];
      const origQ = pg.Client.prototype.query as (...args: unknown[]) => unknown;
      const orderSpy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
        const sqlText = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
        const params = Array.isArray(args[1]) ? args[1] : undefined;
        if (typeof sqlText === 'string') {
          if (sqlText.includes('verify_goal_current_read_protected_proof') && typeof params?.[1] === 'string') {
            if (params[1].includes('PREFLIGHT_CURRENT_GOAL_READ_PROOF_LOCKS')) seqEvents.push('PREFLIGHT');
            else if (params[1].includes('VERIFY_CURRENT_GOAL_READ_PROOF')) seqEvents.push('VERIFY');
          } else if (sqlText.includes('pg_current_xact_id()::text AS transaction_id')) {
            seqEvents.push('CLOCK');
          }
        }
        return origQ.apply(this, args);
      });
      try {
        const rSeq = await ctxW.app.inject({ method: 'GET', url: `${ctxW.casePath}/goals/current`, headers: auth(ctxW.manager.token) });
        expect(rSeq.statusCode, rSeq.body).toBe(200);
        expect(rSeq.json().confirm.decision).toBe('ALLOWED');
        expect(seqEvents).toEqual(['CLOCK', 'PREFLIGHT', 'CLOCK', 'VERIFY']);
      } finally {
        orderSpy.mockRestore();
      }

      // Hold protected assertion row FOR UPDATE -> GET blocks inside PREFLIGHT (via pg_blocking_pids) BEFORE sampleReleaseClock().
      // Wait for real DB clock_timestamp() to cross shortToken.exp before releasing assertionBlocker ->
      // GET wakes from PREFLIGHT, THEN calls sampleReleaseClock(), detects expiry at post-lock releaseAt, and returns 401!
      const { rows: [preflightClockNow] } = await ctxW.adminPool.query<{ sec: number }>(
        'SELECT floor(extract(epoch FROM clock_timestamp()))::int AS sec'
      );
      const shortExpSec = preflightClockNow.sec + 2;
      const shortPreflightToken = signToken(
        { accountId: ctxW.manager.accountId, epoch: 0, exp: shortExpSec },
        TEST_SESSION_SECRET
      );
      const assertionBlocker = await ctxW.adminPool.connect();
      try {
        await assertionBlocker.query('BEGIN');
        const { rows: [abPid] } = await assertionBlocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
        await assertionBlocker.query('SELECT id FROM assertions WHERE id = $1 FOR UPDATE', [protW.committedAssertionId]);
        const getBlockedInPreflight = ctxW.app.inject({
          method: 'GET',
          url: `${ctxW.casePath}/goals/current`,
          headers: auth(shortPreflightToken),
        });
        await waitForBlockingPid(ctxW.adminPool, abPid.pid);
        // Wait until real DB clock reaches >= shortExpSec while GET is stalled inside PREFLIGHT on assertions lock
        for (let i = 0; i < 60; i += 1) {
          const { rows: [chk] } = await ctxW.adminPool.query<{ expired: boolean }>(
            'SELECT clock_timestamp() >= to_timestamp($1) AS expired',
            [shortExpSec]
          );
          if (chk.expired) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        await assertionBlocker.query('COMMIT');
        const rExpiredAfterPreflight = await getBlockedInPreflight;
        expect(rExpiredAfterPreflight.statusCode).toBe(401);
      } finally {
        await assertionBlocker.query('ROLLBACK').catch(() => {});
        assertionBlocker.release();
      }

      // Order B: GET locks Family/Case before withdrawParticipation (paused on person_compliance_profiles), withdraw blocks on GET -> GET commits ALLOWED, then withdraw commits -> BLOCKED!
      const famWithdrawB = await adminPool.connect();
      try {
        await famWithdrawB.query('BEGIN');
        const { rows: [fwPid] } = await famWithdrawB.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
        await famWithdrawB.query('SELECT person_id FROM person_compliance_profiles WHERE person_id = $1 FOR UPDATE', [ctxW.targetPersonId]);
        const getPreWithdraw = ctxW.app.inject({ method: 'GET', url: `${ctxW.casePath}/goals/current`, headers: auth(ctxW.manager.token) });
        const getWaitPid = await waitForBlockingPid(ctxW.adminPool, fwPid.pid);
        const postWithdraw = withdrawParticipation(ctxW.app, protW.childToken, protW.participationId);
        await waitForBlockingPid(ctxW.adminPool, getWaitPid);
        await famWithdrawB.query('COMMIT');

        const [rPreW, wRes] = await Promise.all([getPreWithdraw, postWithdraw]);
        expect(rPreW.statusCode, rPreW.body).toBe(200);
        expect(rPreW.json().confirm.decision).toBe('ALLOWED');
        expect(wRes.statusCode, wRes.body).toBe(200);
        expect((await ctxW.app.inject({ method: 'GET', url: `${ctxW.casePath}/goals/current`, headers: auth(ctxW.manager.token) })).json().confirm).toEqual({
          decision: 'BLOCKED',
        });
      } finally {
        await famWithdrawB.query('ROLLBACK').catch(() => {});
        famWithdrawB.release();
      }
    } finally {
      vi.unstubAllEnvs();
      await migW?.end().catch(() => {});
      await ctxW.cleanup();
    }
  } finally {
    await ctx.cleanup();
  }
}, 60_000);

it('B-3 Negative matrix: enforces 404/409 boundaries, SAVE/CONFIRM negative gates, MASKED content/boundFormulation, and dual-client stale confirm rejection', async () => {
  const ctx = await setupDigitalUseConfirmedFormulationScenario({ completeA2010: true });
  try {
    const { app, adminPool, manager, familyId, caseId, casePath, targetPersonId, formulation, pfId, pfVersion } = ctx;

    // 1. Cross-family unauthorized access -> uniform 404 CASE_NOT_FOUND
    const outsider = await loginWithLabel(app, `cgr-outsider-${randomUUID()}`);
    await createFamily(app, outsider.token, `outsider-fam-${randomUUID()}`);
    const outsiderRes = await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(outsider.token) });
    expect(outsiderRes.statusCode).toBe(404);
    expect(outsiderRes.json().code).toBe('CASE_NOT_FOUND');

    // 2. Ambiguous multiple active CURRENT families (neither created by actor) -> 409 CURRENT_FAMILY_AMBIGUOUS
    const multiFamActor = await loginWithLabel(app, `cgr-multifam-${randomUUID()}`);
    const creator1 = await loginWithLabel(app, `cgr-mf-creator1-${randomUUID()}`);
    const creator2 = await loginWithLabel(app, `cgr-mf-creator2-${randomUUID()}`);
    const mf1 = await createFamily(app, creator1.token, `mf1-${randomUUID()}`);
    expect(mf1.statusCode).toBe(201);
    const mf2 = await createFamily(app, creator2.token, `mf2-${randomUUID()}`);
    expect(mf2.statusCode).toBe(201);
    await adminPool.query(
      `INSERT INTO family_members (family_id, person_id) VALUES ($1, $3), ($2, $3)`,
      [mf1.json().id, mf2.json().id, multiFamActor.personId]
    );
    const ambRes = await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(multiFamActor.token) });
    expect(ambRes.statusCode).toBe(409);
    expect(ambRes.json().code).toBe('CURRENT_FAMILY_AMBIGUOUS');

    // 3. SAVE & CONFIRM negative matrix (non-primary, non-GOALS, SAFETY_HOLD, compliance block, PACKAGE mismatch, NEEDS_REVIEW unconfirmed, private source UNAVAILABLE/MASKED)
    // 3a. Grant consent + save valid Goal first, then test dual-client stale CONFIRM while caseVersion stays identical!
    const b3Req = await createConsentRequest(app, manager.token, `b3-con-${randomUUID()}`);
    expect(b3Req.statusCode, b3Req.body).toBe(201);
    const b3Grant = await grantConsent(app, manager.token, `b3-grant-${randomUUID()}`, b3Req.json().requestId);
    expect(b3Grant.statusCode, b3Grant.body).toBe(201);
    const b3ConsentId = b3Grant.json().id as string;

    const baselineRef = formulation.evidenceRefs[0];
    const b3Deps = [...formulation.dependencyRefs, { type: 'CONSENT', id: b3ConsentId, version: 1 }];
    const observationReceipt=await recordGoalFixtureObservation(app,{token:manager.token,caseId,caseVersion:ctx.caseVersion,formulationId:pfId,formulationVersion:pfVersion});
    const saveRes = await app.inject({
      method: 'POST',
      url: `${casePath}/goals`,
      headers: { ...commandHeaders(manager.token, 'b3-save-ok'), 'if-match': `"case-v${ctx.caseVersion}"` },
      payload: withGoalFixtureObservation({
        operation: 'SAVE',
        clarification: {"statementVersion":"PERSONAL_GOAL_V2","intent":"OBSERVABLE_CHANGE","observableChange":"B-3 matrix goal","reduction":"NO","protections":{"sleep":{"kind":"PROVIDED","index":1,"condition":"Usual bedtime stays unchanged.","caregiverAction":"I stop my own prompt before bedtime.","observation":"Record usual bedtime."},"necessaryLearningOrContact":{"kind":"PROVIDED","index":2,"condition":"Necessary learning and family contact stay available.","caregiverAction":"I keep essential access available.","observation":"Check whether an essential contact or task was missed."},"familyConflict":{"kind":"PROVIDED","index":3,"condition":"Pause discussion when disagreement escalates.","caregiverAction":"I pause my own discussion when conflict increases.","observation":"Record whether we stopped the discussion as agreed."}}} as const,
        problemFormulationId: pfId,
        problemFormulationVersion: pfVersion,
        baselineRefs: [baselineRef],
        targetDescription: 'B-3 matrix goal',
        observationMethod: 'Check',
        observationWindow: '7 days',
        protectiveConditions: ['Calm', 'Usual bedtime stays unchanged.', 'Necessary learning and family contact stay available.', 'Pause discussion when disagreement escalates.'],
        parentActions: ['Remind'],
        reviewPoint: 'Day 7',
        dependencyRefs: b3Deps,
        participantResponsibilities: [],
      },observationReceipt),
    });
    expect(saveRes.statusCode, saveRes.body).toBe(201);
    const g1 = saveRes.json();

    // Dual-client stale CONFIRM check while caseVersion stays identical!
    const clientRead1 = await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(manager.token) });
    expect(clientRead1.json().confirm).toEqual({
      decision: 'ALLOWED',
      basis: { caseVersion: g1.caseVersion, goalId: g1.goalId, goalVersion: 1 },
    });

    // Client B revokes guardian consent via real HTTP POST without changing cases.version
    const b3Revoke = await revokeConsent(app, manager.token, `b3-rev-${randomUUID()}`, b3ConsentId);
    expect(b3Revoke.statusCode, b3Revoke.body).toBe(200);
    const rAfterRevoke = await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(manager.token) });
    // Revoking Goal-level dependency consent blocks CONFIRM while SAVE remains allowed on valid Formulation
    expect(rAfterRevoke.json().save).toEqual({
      decision: 'ALLOWED',
      basis: { caseVersion: g1.caseVersion, formulationId: pfId, formulationVersion: pfVersion },
    });
    expect(rAfterRevoke.json().confirm).toEqual({ decision: 'BLOCKED' });

    // Client A still posts CONFIRM with old caseVersion -> server re-validates independently and rejects (403/409)!
    const staleClientConfirm = await app.inject({
      method: 'POST',
      url: `${casePath}/goals`,
      headers: { ...commandHeaders(manager.token, 'b3-dual-stale-confirm'), 'if-match': `"case-v${g1.caseVersion}"` },
      payload: { operation: 'CONFIRM', goalId: g1.goalId, goalVersion: 1 },
    });
    expect([403, 409]).toContain(staleClientConfirm.statusCode);

    // Re-grant fresh consent and save Goal v2 via real POST so remainder of B-3 has valid consent basis
    const b3Req2 = await createConsentRequest(app, manager.token, `b3-con2-${randomUUID()}`);
    expect(b3Req2.statusCode).toBe(201);
    const b3Grant2 = await grantConsent(app, manager.token, `b3-grant2-${randomUUID()}`, b3Req2.json().requestId);
    expect(b3Grant2.statusCode).toBe(201);
    const b3Deps2 = [...formulation.dependencyRefs, { type: 'CONSENT', id: b3Grant2.json().id, version: 1 }];
    const saveV2B3 = await app.inject({
      method: 'POST',
      url: `${casePath}/goals`,
      headers: { ...commandHeaders(manager.token, 'b3-save-v2'), 'if-match': `"case-v${g1.caseVersion}"` },
      payload: withGoalFixtureObservation({
        operation: 'SAVE',
        clarification: {"statementVersion":"PERSONAL_GOAL_V2","intent":"OBSERVABLE_CHANGE","observableChange":"B-3 matrix goal v2","reduction":"NO","protections":{"sleep":{"kind":"PROVIDED","index":1,"condition":"Usual bedtime stays unchanged.","caregiverAction":"I stop my own prompt before bedtime.","observation":"Record usual bedtime."},"necessaryLearningOrContact":{"kind":"PROVIDED","index":2,"condition":"Necessary learning and family contact stay available.","caregiverAction":"I keep essential access available.","observation":"Check whether an essential contact or task was missed."},"familyConflict":{"kind":"PROVIDED","index":3,"condition":"Pause discussion when disagreement escalates.","caregiverAction":"I pause my own discussion when conflict increases.","observation":"Record whether we stopped the discussion as agreed."}}} as const,
        problemFormulationId: pfId,
        problemFormulationVersion: pfVersion,
        baselineRefs: [baselineRef],
        targetDescription: 'B-3 matrix goal v2',
        observationMethod: 'Check',
        observationWindow: '7 days',
        protectiveConditions: ['Calm', 'Usual bedtime stays unchanged.', 'Necessary learning and family contact stay available.', 'Pause discussion when disagreement escalates.'],
        parentActions: ['Remind'],
        reviewPoint: 'Day 7',
        dependencyRefs: b3Deps2,
        participantResponsibilities: [],
      },observationReceipt),
    });
    expect(saveV2B3.statusCode, saveV2B3.body).toBe(201);
    const g2B3 = saveV2B3.json();

    // 3b. Goal unconfirmed + NEEDS_REVIEW (via real child withdrawal before CONFIRM) -> confirm BLOCKED
    const ctxNR = await setupDigitalUseConfirmedFormulationScenario({ completeA2010: true });
    let migNR: pg.Client | undefined;
    try {
      const protNR = await setupProtectedGoalScenario(ctxNR);
      migNR = protNR.migrator;
      expect((await withdrawParticipation(ctxNR.app, protNR.childToken, protNR.participationId)).statusCode).toBe(200);
      const rUnconfirmedNR = await ctxNR.app.inject({ method: 'GET', url: `${ctxNR.casePath}/goals/current`, headers: auth(ctxNR.manager.token) });
      expect(rUnconfirmedNR.statusCode, rUnconfirmedNR.body).toBe(200);
      expect(rUnconfirmedNR.json().goal).toMatchObject({
        state: 'PRESENT',
        confirmationState: 'UNCONFIRMED',
        reviewState: 'NEEDS_REVIEW',
      });
      expect(rUnconfirmedNR.json().confirm).toEqual({ decision: 'BLOCKED' });
    } finally {
      vi.unstubAllEnvs();
      await migNR?.end().catch(() => {});
      await ctxNR.cleanup();
    }

    // 3c. PACKAGE version mismatch in an immutable Goal version v3 -> confirm BLOCKED, then SAVE v4 restores valid basis
    await adminPool.query(
      `UPDATE goals SET lifecycle_status = 'SUPERSEDED' WHERE case_id = $1 AND lifecycle_status = 'ACTIVE'`,
      [caseId]
    );
    const mismatchDeps = b3Deps2.map((d: any) =>
      d.type === 'PACKAGE' ? { type: 'PACKAGE', key: 'DIGITAL_USE', version: 'v2' } : d
    );
    await adminPool.query(
      `INSERT INTO goals (
         goal_id, family_id, case_id, version, lifecycle_status, confirmation_state, review_state,
         problem_formulation_id, problem_formulation_version,
         baseline_refs, target_description, observation_method, observation_window,
         protective_conditions, parent_actions, review_point, dependency_refs,
         participant_responsibilities, saved_by_person_id, supersedes_version
       ) SELECT
         goal_id, family_id, case_id, 3, 'ACTIVE', 'UNCONFIRMED', 'CURRENT',
         problem_formulation_id, problem_formulation_version,
         baseline_refs, target_description, observation_method, observation_window,
         protective_conditions, parent_actions, review_point, $2::jsonb,
         '[]'::jsonb, saved_by_person_id, 2
       FROM goals WHERE case_id = $1 AND version = 2`,
      [caseId, JSON.stringify(mismatchDeps)]
    );
    expect((await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(manager.token) })).json().confirm).toEqual({
      decision: 'BLOCKED',
    });
    const saveV4B3 = await app.inject({
      method: 'POST',
      url: `${casePath}/goals`,
      headers: { ...commandHeaders(manager.token, 'b3-save-v4'), 'if-match': `"case-v${g2B3.caseVersion}"` },
      payload: withGoalFixtureObservation({
        operation: 'SAVE',
        clarification: {"statementVersion":"PERSONAL_GOAL_V2","intent":"OBSERVABLE_CHANGE","observableChange":"B-3 matrix goal v4","reduction":"NO","protections":{"sleep":{"kind":"PROVIDED","index":1,"condition":"Usual bedtime stays unchanged.","caregiverAction":"I stop my own prompt before bedtime.","observation":"Record usual bedtime."},"necessaryLearningOrContact":{"kind":"PROVIDED","index":2,"condition":"Necessary learning and family contact stay available.","caregiverAction":"I keep essential access available.","observation":"Check whether an essential contact or task was missed."},"familyConflict":{"kind":"PROVIDED","index":3,"condition":"Pause discussion when disagreement escalates.","caregiverAction":"I pause my own discussion when conflict increases.","observation":"Record whether we stopped the discussion as agreed."}}} as const,
        problemFormulationId: pfId,
        problemFormulationVersion: pfVersion,
        baselineRefs: [baselineRef],
        targetDescription: 'B-3 matrix goal v4',
        observationMethod: 'Check',
        observationWindow: '7 days',
        protectiveConditions: ['Calm', 'Usual bedtime stays unchanged.', 'Necessary learning and family contact stay available.', 'Pause discussion when disagreement escalates.'],
        parentActions: ['Remind'],
        reviewPoint: 'Day 7',
        dependencyRefs: b3Deps2,
        participantResponsibilities: [],
      },observationReceipt),
    });
    expect(saveV4B3.statusCode, saveV4B3.body).toBe(201);

    // 3d. Non-primary / SAFETY_HOLD / Non-GOALS phase -> both SAVE and CONFIRM BLOCKED
    await adminPool.query(`UPDATE cases SET status = 'SAFETY_HOLD' WHERE id = $1`, [caseId]);
    const rSafetyHold = await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(manager.token) });
    expect(rSafetyHold.json().save).toEqual({ decision: 'BLOCKED' });
    expect(rSafetyHold.json().confirm).toEqual({ decision: 'BLOCKED' });

    await adminPool.query(`UPDATE cases SET status = 'OPEN', phase = 'PLANNING' WHERE id = $1`, [caseId]);
    const rPlanning = await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(manager.token) });
    expect(rPlanning.json().save).toEqual({ decision: 'BLOCKED' });
    expect(rPlanning.json().confirm).toEqual({ decision: 'BLOCKED' });

    await adminPool.query(`UPDATE cases SET phase = 'GOALS', is_primary = false WHERE id = $1`, [caseId]);
    const rNonPrimary = await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(manager.token) });
    expect(rNonPrimary.json().save).toEqual({ decision: 'BLOCKED' });
    expect(rNonPrimary.json().confirm).toEqual({ decision: 'BLOCKED' });
    await adminPool.query(`UPDATE cases SET is_primary = true WHERE id = $1`, [caseId]);

    // 3e. Compliance block (UNKNOWN age band -> AGE_BAND_UNKNOWN) -> both SAVE and CONFIRM BLOCKED
    await adminPool.query(
      `UPDATE person_compliance_profiles SET age_band = 'UNKNOWN', minor_mode = false WHERE person_id = $1`,
      [targetPersonId]
    );
    const rCompBlock = await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(manager.token) });
    expect(rCompBlock.json().save).toEqual({ decision: 'BLOCKED' });
    expect(rCompBlock.json().confirm).toEqual({ decision: 'BLOCKED' });
    await adminPool.query(
      `UPDATE person_compliance_profiles SET age_band = 'MINOR_14_17', minor_mode = true WHERE person_id = $1`,
      [targetPersonId]
    );

    // 3f. Private source on Formulation -> currentFormulation & boundFormulation UNAVAILABLE ->
    // goal.content MASKED and both save & confirm UNKNOWN!
    const { rows: [privateMsg] } = await adminPool.query<{ id: string }>(
      `INSERT INTO dialogue_messages (family_id, case_id, source_person_id, actor_account_id, content)
       VALUES ($1, $2, $3, $4, 'Private child reflection') RETURNING id`,
      [familyId, caseId, targetPersonId, manager.accountId]
    );
    await adminPool.query(
      `UPDATE problem_formulations
          SET evidence_refs = evidence_refs || $2::jsonb
        WHERE case_id = $1 AND version = $3`,
      [caseId, JSON.stringify([{ type: 'DIALOGUE_MESSAGE', id: privateMsg.id }]), pfVersion]
    );
    const rPrivate = await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(manager.token) });
    expect(rPrivate.statusCode, rPrivate.body).toBe(200);
    expect(rPrivate.json().currentFormulation).toEqual({ state: 'UNAVAILABLE' });
    expect(rPrivate.json().goal.boundFormulation).toEqual({ state: 'UNAVAILABLE' });
    expect(rPrivate.json().goal.content).toEqual({ state: 'MASKED' });
    expect(rPrivate.json().save).toEqual({ decision: 'UNKNOWN' });
    expect(rPrivate.json().confirm).toEqual({ decision: 'UNKNOWN' });
    expect(rPrivate.body).not.toContain('B-3 matrix goal');
  } finally {
    await ctx.cleanup();
  }
}, 60_000);

it('requires persisted explicit clarification at the actual family entry, preserves raw words, replay and the useful metric', async () => {
  const ctx = await setupDigitalUseConfirmedFormulationScenario();
  try {
    const {app,casePath,manager,formulation,pfId,pfVersion}=ctx;
    let version=ctx.caseVersion;
    const observationReceipt=await recordGoalFixtureObservation(app,{token:manager.token,caseId:ctx.caseId,caseVersion:version,formulationId:pfId,formulationVersion:pfVersion});
    const observationEvidence={type:'DIALOGUE_MESSAGE',id:observationReceipt.id};
    const target='孩子愿意和我们一起吃晚饭，自愿按约定过渡；‘听话’不是唯一目的，两小时只是观察指标。';
    const base = {operation:'SAVE',problemFormulationId:pfId,problemFormulationVersion:pfVersion,
      baselineRefs:[formulation.evidenceRefs[0],observationEvidence],targetDescription:target,observationMethod:'一起记录几点睡、是否争执',
      observationWindow:'未来一周',protectiveConditions:['照常睡觉','保留联系','有分歧先暂停'],parentActions:['我先关掉自己的屏幕'],
      reviewPoint:'下个周末一起复盘',dependencyRefs:[...formulation.dependencyRefs,{type:'EVIDENCE',evidence:observationEvidence}],participantResponsibilities:[]};
    const req=(payload:Record<string,unknown>,key:string,v:number)=>app.inject({method:'POST',url:casePath+'/goals',
      headers:{...auth(manager.token),'idempotency-key':key,'if-match':'"case-v'+v+'"'},payload});
    const ready={"statementVersion":"PERSONAL_GOAL_V2","intent":"OBSERVABLE_CHANGE","observableChange":"孩子愿意和我们一起吃晚饭，自愿按约定过渡；‘听话’不是唯一目的，两小时只是观察指标。","reduction":"YES","protections":{"sleep":{"kind":"PROVIDED","index":0,"condition":"照常睡觉","caregiverAction":"I stop my own prompt before bedtime.","observation":"Record usual bedtime."},"necessaryLearningOrContact":{"kind":"PROVIDED","index":1,"condition":"保留联系","caregiverAction":"I keep essential access available.","observation":"Check whether an essential contact or task was missed."},"familyConflict":{"kind":"PROVIDED","index":2,"condition":"有分歧先暂停","caregiverAction":"I pause my own discussion when conflict increases.","observation":"Record whether we stopped the discussion as agreed."}}};
    const readyV3=withGoalFixtureObservation({...base,clarification:ready},observationReceipt);
    const partial={sleep:ready.protections.sleep,familyConflict:ready.protections.familyConflict};
    for(const raw of ['让孩子听话','每天少玩两个小时','Reduce evening phone time']){
      const exactOld={intent:'OBSERVABLE_CHANGE',reduction:'YES',observableChange:raw==='让孩子听话'?'孩子更听话一些':raw,protections:{sleep:{kind:'CONDITION',index:0},necessaryLearningOrContact:{kind:'CONDITION',index:0},familyConflict:{kind:'CONDITION',index:0}}};
      const drafted=await req({...base,targetDescription:raw,observationMethod:raw==='让孩子听话'?'每天看孩子有没有按要求照做':'每天观察游戏时长有无减少',protectiveConditions:['无'],clarification:exactOld},'only-raw-'+version,version);
      expect(drafted.statusCode,drafted.body).toBe(201);version=drafted.json().caseVersion;
      const v=await app.inject({method:'GET',url:casePath+'/goals/current',headers:auth(manager.token)});
      expect(v.json().goal.content.value.targetDescription).toBe(raw);expect(v.json().goal.content.value.clarification).toEqual(exactOld);expect(v.json().confirm.decision).toBe('BLOCKED');
      expect((await req({operation:'CONFIRM',goalId:drafted.json().goalId,goalVersion:drafted.json().goalVersion},'no-confirm-'+version,version)).statusCode).toBe(409);
    }
    // A declared protection must really identify the exact condition in this version.
    const wrongCondition=await req({...base,clarification:{...ready,protections:{...ready.protections,sleep:{...ready.protections.sleep,index:1}}}},'wrong-protection-binding-'+version,version);
    expect(wrongCondition.statusCode,wrongCondition.body).toBe(422);
    const again=await app.inject({method:'GET',url:casePath+'/goals/current',headers:auth(manager.token)});
    expect(again.json().caseVersion).toBe(version);
    for (const [i,c] of [{...ready,observableChange:'另一份互相矛盾的变化'}, {...ready,protections:{...ready.protections,sleep:{kind:'NONE'}}}, {...ready,protections:{...ready.protections,sleep:{kind:'UNKNOWN'}}},
      {...ready,protections:{...ready.protections,sleep:{kind:'PROVIDED',condition:'照常睡觉',index:0}}}, {observableChange:'尚未做出单选的本人原话'},
      {...ready,intent:'DURATION_ONLY'}, {...ready,reduction:'NO',protections:partial},
      {intent:'OBSERVABLE_CHANGE',reduction:'NO',observableChange:'完成晚饭交接'},undefined,{intent:'UNSURE',reduction:'NO'}, {intent:'OBEDIENCE_ONLY',reduction:'NO'},
      {intent:'OBSERVABLE_CHANGE',reduction:'UNSURE'}, {...ready,protections:partial},ready,readyV3.clarification].entries()) {
      const payload=c===readyV3.clarification?readyV3:c===undefined?base:{...base,clarification:c}; const old=version;const sk='real-save-125-'+i;
      const saved=await req(payload,sk,version);expect(saved.statusCode,saved.body).toBe(201);const row=saved.json();version=row.caseVersion;
      const replay=await req(payload,sk,old);expect(replay.statusCode,replay.body).toBe(201);expect(replay.json()).toEqual(row);
      const different=await req({...base,clarification:{intent:'UNSURE',reduction:'UNSURE'}},sk,old);expect(different.statusCode,different.body).toBe(409);
      const view=await app.inject({method:'GET',url:casePath+'/goals/current',headers:auth(manager.token)});expect(view.statusCode,view.body).toBe(200);
      expect(view.json().goal.content.value.targetDescription).toBe(target);
      expect(view.json().goal.content.value.clarification).toEqual(c);
      const ok=c===readyV3.clarification;
      expect(view.json().confirm.decision).toBe(ok?'ALLOWED':'BLOCKED');
      const cmd={operation:'CONFIRM',goalId:row.goalId,goalVersion:row.goalVersion};
      const answer=await req(cmd,'real-confirm-125-'+i,version);expect(answer.statusCode,answer.body).toBe(ok?200:409);
      if (!ok) {
        // This is the ordinary role, not the app-level preflight; expected final DB guard alone.
        const pool=new pg.Pool({connectionString:process.env.DATABASE_URL});
        try {
          await expect(withRlsTransaction(pool,{familyId:ctx.familyId,accountId:manager.accountId,personId:manager.personId,purpose:'FAMILY_MANAGEMENT'},tx=>
            tx.query('SELECT app.confirm_goal_transition($1,$2,$3,$4,$5)',[ctx.caseId,version,row.goalId,row.goalVersion,manager.personId])
          )).rejects.toMatchObject({code:'23514',message:'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID'});
        } finally {await pool.end();}
      }
      if(ok){expect(answer.json().phase).toBe('PLANNING');expect((await req(cmd,'real-confirm-125-'+i,version)).json()).toEqual(answer.json());}
      else {const read=await app.inject({method:'GET',url:casePath+'/goals/current',headers:auth(manager.token)});expect(read.json().goal.confirmationState).toBe('UNCONFIRMED');expect(read.json().save.decision).toBe('ALLOWED');}
    }
  } finally {await ctx.cleanup();}
});


it('RR8 actual authored Goal qualification rejects four exact independent examples and visible empty protected fields without rewriting raw drafts',async()=>{
 const ctx=await setupDigitalUseConfirmedFormulationScenario();try{
  const {app,casePath,manager,formulation,pfId,pfVersion,adminPool,caseId}=ctx;let version=ctx.caseVersion;
  const observationReceipt=await recordGoalFixtureObservation(app,{token:manager.token,caseId:ctx.caseId,caseVersion:version,formulationId:pfId,formulationVersion:pfVersion});
  const observationEvidence={type:'DIALOGUE_MESSAGE',id:observationReceipt.id};
  const base={operation:'SAVE',problemFormulationId:pfId,problemFormulationVersion:pfVersion,baselineRefs:[formulation.evidenceRefs[0],observationEvidence],
    targetDescription:'减少晚间使用对睡眠的影响',observationMethod:'记录实际入睡安排与争执',observationWindow:'未来一周',
    protectiveConditions:['维持原来睡眠安排','保留必要学习联系','有分歧时先停'],parentActions:['我按约结束自己的提醒'],reviewPoint:'下周末回顾',dependencyRefs:[...formulation.dependencyRefs,{type:'EVIDENCE',evidence:observationEvidence}],participantResponsibilities:[]};
  const domains=['sleep','necessaryLearningOrContact','familyConflict'];const protections=Object.fromEntries(domains.map((k,i)=>[k,{kind:'PROVIDED',index:i,condition:base.protectiveConditions[i],caregiverAction:'本人具体如何保留该条件',observation:'本人记录条件是否仍可用'}]));
  const declaration=(target:string,parts:any=protections)=>({statementVersion:'PERSONAL_GOAL_V2',intent:'OBSERVABLE_CHANGE',reduction:'YES',observableChange:target,protections:parts});
  const req=(payload:Record<string,unknown>,key:string)=>app.inject({method:'POST',url:casePath+'/goals',headers:{...auth(manager.token),'idempotency-key':key,'if-match':'"case-v'+version+'"'},payload});
  const none=Object.fromEntries(domains.map((k,i)=>[k,{kind:'PROVIDED',index:i,condition:'无',caregiverAction:'无',observation:'无'}]));
  const na=Object.fromEntries(domains.map(k=>[k,{kind:'NOT_APPLICABLE',reason:'无'}]));
  const cases:any[]=[
    {...base,targetDescription:'让孩子听话',observationMethod:'看他是否服从',parentActions:['要求他服从'],clarification:declaration('让孩子听话')},
    {...base,targetDescription:'每天少玩两个小时',protectiveConditions:['无','无','无'],clarification:declaration('每天少玩两个小时',none)},
    {...base,targetDescription:'每天少玩两个小时',clarification:declaration('每天少玩两个小时',na)},
    {...base,targetDescription:'让孩子听话。',observationMethod:'看他是否服从。',parentActions:['要求他服从。'],clarification:declaration('让孩子听话。')},
    {...base,targetDescription:'（让孩子听话！）',clarification:declaration('（让孩子听话！）')},
    {...base,targetDescription:'“让孩子听话”',clarification:declaration('“让孩子听话”')},
    {...base,targetDescription:'……',clarification:declaration('……')},
    {...base,targetDescription:'每天少玩两个小时',clarification:declaration('每天少玩两个小时',Object.fromEntries(domains.map(k=>[k,{kind:'NOT_APPLICABLE',reason:'“无”'}])))},
    {...base,targetDescription:'每天少玩两个小时',clarification:declaration('每天少玩两个小时',Object.fromEntries(domains.map(k=>[k,{kind:'NOT_APPLICABLE',reason:'无。'}])))},
    {...base,targetDescription:'每天少玩两个小时',protectiveConditions:['无。','无。','无。'],clarification:declaration('每天少玩两个小时',Object.fromEntries(domains.map((k,i)=>[k,{kind:'PROVIDED',index:i,condition:'无。',caregiverAction:'无。',observation:'无。'}])))},
    {...base,clarification:declaration(base.targetDescription,{...protections,sleep:{...protections.sleep,observation:'（无！）'}})},
    {...base,targetDescription:'？！',clarification:declaration('？！')},
    {...base,targetDescription:'\u200b',clarification:declaration('\u200b')},
    {...base,observationMethod:'\u2060\uFE0F\u{E0100}',clarification:declaration(base.targetDescription)},
    {...base,parentActions:['无'],clarification:declaration(base.targetDescription)},
    {...base,clarification:declaration(base.targetDescription,{...protections,sleep:{...protections.sleep,observation:'\u200b'}})},
  ];
  const inspect=async(id:string,v:number)=>(await adminPool.query('SELECT version,target_description,observation_method,parent_actions,protective_conditions,clarification,confirmation_state::text FROM goals WHERE goal_id=$1 AND case_id=$2 AND version=$3',[id,caseId,v])).rows[0];
  // Compare the actual SQL text projection to the fixed Unicode runtime across
  // every outer punctuation/whitespace code point, plus meaningful interior text.
  const chars:string[]=[];for(let cp=1;cp<=0x10ffff;cp++){const c=String.fromCodePoint(cp);if(/[\p{Punctuation}\p{White_Space}]/u.test(c))chars.push(c);}
  const parity=chars.flatMap(c=>[`${c}让孩子听话${c}`,`${c}无${c}`,`${c}${c}`]);parity.push('“不再只要求孩子听话，减少实际冲突。”','无额外冲突。','让孩子，听话','晚饭👩‍👧一起坐下');
  const actual=(await adminPool.query('SELECT app.goal_visible_eligibility_text(v) AS v FROM unnest($1::text[]) WITH ORDINALITY AS t(v,n) ORDER BY n',[parity])).rows.map(r=>r.v);
  expect(actual).toEqual(parity.map(v=>v.replace(/[\p{Default_Ignorable_Code_Point}\p{Cc}]/gu,'').replace(/^[\p{White_Space}\p{Punctuation}]+|[\p{White_Space}\p{Punctuation}]+$/gu,'')));
  const history:any[]=[];
  for(const [i,raw] of cases.entries()){
   const saved=await req(raw,'rr8-raw-'+i);expect(saved.statusCode,saved.body).toBe(201);const row=saved.json();version=row.caseVersion;
   const read=await app.inject({method:'GET',url:casePath+'/goals/current',headers:auth(manager.token)});expect(read.statusCode,read.body).toBe(200);
   for(const field of ['targetDescription','observationMethod','parentActions','protectiveConditions','clarification'])expect(read.json().goal.content.value[field]).toEqual(raw[field]);
   expect(read.json().confirm.decision).toBe('BLOCKED');expect((await req({operation:'CONFIRM',goalId:row.goalId,goalVersion:row.goalVersion},'rr8-denied-'+i)).statusCode).toBe(409);
   const pool=new pg.Pool({connectionString:process.env.DATABASE_URL});try{await expect(withRlsTransaction(pool,{familyId:ctx.familyId,accountId:manager.accountId,personId:manager.personId,purpose:'FAMILY_MANAGEMENT'},tx=>tx.query('SELECT app.confirm_goal_transition($1,$2,$3,$4,$5)',[caseId,version,row.goalId,row.goalVersion,manager.personId]))).rejects.toMatchObject({code:'23514',message:'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID'});}finally{await pool.end();}
   const state=(await adminPool.query('SELECT phase::text AS phase,version FROM cases WHERE id=$1',[caseId])).rows[0];expect(state).toMatchObject({phase:'GOALS',version});
   for(const old of history)expect(await inspect(row.goalId,old.version)).toEqual(old);history.push(await inspect(row.goalId,row.goalVersion));
  }
  // Keep the explicit valid number target with actual meaningful protections and the containing-word positive.
  const numeric=await req(withGoalFixtureObservation({...base,targetDescription:'每天少玩两个小时',clarification:declaration('每天少玩两个小时')},observationReceipt),'rr8-legitimate-metric');expect(numeric.statusCode,numeric.body).toBe(201);version=numeric.json().caseVersion;
  expect((await app.inject({method:'GET',url:casePath+'/goals/current',headers:auth(manager.token)})).json().confirm.decision).toBe('ALLOWED');
  const positive='“不再只要求孩子听话，减少冲突并观察入睡时间，观察两小时仅作量度。”';const saved=await req(withGoalFixtureObservation({...base,targetDescription:positive,clarification:declaration(positive)},observationReceipt),'rr8-real-positive');expect(saved.statusCode,saved.body).toBe(201);const row=saved.json();version=row.caseVersion;
  const current=await app.inject({method:'GET',url:casePath+'/goals/current',headers:auth(manager.token)});expect(current.json().confirm.decision).toBe('ALLOWED');const confirm=await req({operation:'CONFIRM',goalId:row.goalId,goalVersion:row.goalVersion},'rr8-valid-confirm');expect(confirm.statusCode,confirm.body).toBe(200);expect(confirm.json().phase).toBe('PLANNING');
  for(const old of history)expect(await inspect(row.goalId,old.version)).toEqual(old);
 }finally{await ctx.cleanup();}
},60000);
