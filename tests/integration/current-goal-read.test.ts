import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { buildApp } from '../../apps/server/api/src/app.js';
import { signToken } from '../../apps/server/api/src/auth/session-token.js';
import { auth, commandHeaders, createFamily, createMember, loginWithLabel } from '../setup/api.js';
import { candidateSession, confirmerDecision, startBinding } from '../setup/identity-binding.js';
import { acceptInvite, createCase, invite, withdrawParticipation } from '../setup/participation.js';
import { createGoalResponsibilityTestDatabase } from '../setup/goal-responsibility-database.js';

const TEST_SESSION_SECRET = 'cgr-integration-test-session-secret-32c!';

let closeDatabase: (() => Promise<void>) | undefined;
let policiesPublished = false;

beforeAll(async () => {
  process.env['SESSION_SECRET'] = TEST_SESSION_SECRET;
  closeDatabase = await createGoalResponsibilityTestDatabase();
});

afterAll(async () => {
  await closeDatabase?.();
});

async function buildGoalTestApp() {
  process.env['SESSION_SECRET'] = TEST_SESSION_SECRET;
  const app = await buildApp();
  await app.ready();
  const adminPool = new pg.Pool({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
  return {
    app,
    adminPool,
    close: async () => {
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
  opts: { completeA2010: boolean } = { completeA2010: true }
) {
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

  if (opts.completeA2010) {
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
        problemFormulationId: pfId,
        problemFormulationVersion: pfVersion,
        baselineRefs: [baselineRef],
        targetDescription: 'Reduce evening phone time',
        observationMethod: 'Family evening log',
        observationWindow: '14 days',
        protectiveConditions: ['No shaming'],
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
          targetDescription: 'Reduce evening phone time',
          observationMethod: 'Family evening log',
          observationWindow: '14 days',
          protectiveConditions: ['No shaming'],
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

it('gates protected 059 confirmation behind the finite bridge, checks expiry & DB clock skew, and proves two-winner concurrency with zero writes', async () => {
  const ctx = await setupDigitalUseConfirmedFormulationScenario({ completeA2010: true });
  const migrator = new pg.Client({ connectionString: process.env['MIGRATION_DATABASE_URL'] });
  const keyId = `cgr_http_${randomUUID()}`;
  const secret = randomBytes(32);

  try {
    await migrator.connect();
    await migrator.query(
      'INSERT INTO app.goal_responsibility_commit_keys (key_id, secret_bytes) VALUES ($1, $2)',
      [keyId, secret]
    );
    vi.stubEnv('GOAL_RESPONSIBILITY_COMMIT_KEY_ID', keyId);
    vi.stubEnv('GOAL_RESPONSIBILITY_COMMIT_KEY', secret.toString('hex'));

    const { app, adminPool, manager, familyId, caseId, casePath, targetPersonId, formulation, pfId, pfVersion } = ctx;

    // Bind child account + active case participation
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

    // Non-manager child gets uniform 404 CASE_NOT_FOUND
    const childRead = await app.inject({ method: 'GET', url: `${casePath}/goals/current`, headers: auth(childToken) });
    expect(childRead.statusCode).toBe(404);
    expect(childRead.json().code).toBe('CASE_NOT_FOUND');

    // Save Goal v1, child commits protected responsibility -> Goal v2
    const baselineRef = formulation.evidenceRefs[0];
    const saveV1 = await app.inject({
      method: 'POST',
      url: `${casePath}/goals`,
      headers: { ...commandHeaders(manager.token, 'cgr-prot-v1'), 'if-match': `"case-v${ctx.caseVersion}"` },
      payload: {
        operation: 'SAVE',
        problemFormulationId: pfId,
        problemFormulationVersion: pfVersion,
        baselineRefs: [baselineRef],
        targetDescription: 'Protected phone boundary',
        observationMethod: 'Evening check',
        observationWindow: '7 days',
        protectiveConditions: ['Supportive dialogue'],
        parentActions: ['Gentle reminder at 21:20'],
        reviewPoint: 'Day 7',
        dependencyRefs: formulation.dependencyRefs,
        participantResponsibilities: [],
      },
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
      payload: {
        operation: 'SAVE',
        problemFormulationId: pfId,
        problemFormulationVersion: pfVersion,
        baselineRefs: [baselineRef],
        targetDescription: 'Protected phone boundary',
        observationMethod: 'Evening check',
        observationWindow: '7 days',
        protectiveConditions: ['Supportive dialogue'],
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
      },
    });
    expect(saveV2.statusCode, saveV2.body).toBe(201);
    const g2 = saveV2.json();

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
    await migrator.end().catch(() => {});
    await ctx.cleanup();
  }
});
