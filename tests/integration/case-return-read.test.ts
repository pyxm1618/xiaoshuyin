import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { buildApp } from '../../apps/server/api/src/app.js';
import { signToken } from '../../apps/server/api/src/auth/session-token.js';
import { auth, commandHeaders, createFamily, createMember, loginWithLabel } from '../setup/api.js';
import { createCase } from '../setup/participation.js';
import { createGoalResponsibilityTestDatabase } from '../setup/goal-responsibility-database.js';

const TEST_SESSION_SECRET = 'crr-integration-test-session-secret-32c!';

let closeDatabase: (() => Promise<void>) | undefined;
let policiesPublished = false;

beforeAll(async () => {
  process.env['SESSION_SECRET'] = TEST_SESSION_SECRET;
  closeDatabase = await createGoalResponsibilityTestDatabase();
});

afterAll(async () => {
  await closeDatabase?.();
});

async function ensureCompliancePoliciesPublished() {
  if (policiesPublished) return;
  const migrator = new pg.Client({ connectionString: process.env['MIGRATION_DATABASE_URL'] });
  const policyEvidenceRef = `evidence://tests/case-return-read/${randomUUID()}`;
  await migrator.connect();
  try {
    for (const feature of ['DIGITAL_USE_ASSESSMENT_RUNTIME', 'DIGITAL_USE_FAMILY_ALLIANCE_RUNTIME']) {
      await migrator.query(
        `SELECT app.publish_compliance_feature_policy($1,'v1',NULL,1,
          'NOT_APPLICABLE','BASELINE','BASELINE','BASELINE','BASELINE',
          'Canonical no-model integration fixture',$2,
          now() - interval '1 minute','migration:case-return-read')`,
        [feature, policyEvidenceRef]
      );
    }
    policiesPublished = true;
  } finally {
    await migrator.end();
  }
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

it('serves GET /api/v1/cases/:id/return-summary with strict DTO, independent 008/012 disclosure, anti-enumeration 404, no HEAD, and zero writes', async () => {
  await ensureCompliancePoliciesPublished();
  process.env['SESSION_SECRET'] = TEST_SESSION_SECRET;
  const app = await buildApp();
  await app.ready();
  const adminPool = new pg.Pool({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
  adminPool.on('error', (err: { code?: string }) => {
    if (err.code !== '57P01') throw err;
  });

  try {
    const label = randomUUID();
    const manager = await loginWithLabel(app, `crr-mgr-${label}`);
    const otherUser = await loginWithLabel(app, `crr-other-${label}`);

    const family = await createFamily(app, manager.token, label);
    expect(family.statusCode, family.body).toBe(201);
    const familyId = family.json().id as string;

    const childMember = await createMember(app, manager.token, familyId, label, {
      ageBand: 'MINOR_14_17',
      ageBandSource: 'OTHER_MEMBER_RELAY',
    });
    expect(childMember.statusCode, childMember.body).toBe(201);
    const targetPersonId = childMember.json().personId as string;

    await createFamily(app, otherUser.token, `other-${label}`);

    const created = await createCase(app, manager.token, label);
    expect(created.statusCode, created.body).toBe(201);
    const { id: caseId, version: caseVersion } = created.json() as { id: string; version: number };
    const casePath = `/api/v1/cases/${caseId}`;

    // 1. HEAD disabled, unauthenticated 401, malformed/missing/cross-family unified 404 CASE_NOT_FOUND
    const headRes = await app.inject({ method: 'HEAD', url: `${casePath}/return-summary`, headers: auth(manager.token) });
    expect(headRes.statusCode).toBe(404);
    const unauthRes = await app.inject({ method: 'GET', url: `${casePath}/return-summary` });
    expect(unauthRes.statusCode).toBe(401);

    const badUuid = await app.inject({ method: 'GET', url: '/api/v1/cases/not-a-uuid/return-summary', headers: auth(manager.token) });
    expect(badUuid.statusCode).toBe(404);
    expect(badUuid.json().code).toBe('CASE_NOT_FOUND');

    const missing = await app.inject({ method: 'GET', url: `/api/v1/cases/${randomUUID()}/return-summary`, headers: auth(manager.token) });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().code).toBe('CASE_NOT_FOUND');

    const crossFamily = await app.inject({ method: 'GET', url: `${casePath}/return-summary`, headers: auth(otherUser.token) });
    expect(crossFamily.statusCode).toBe(404);
    expect(crossFamily.json().code).toBe('CASE_NOT_FOUND');

    // 2. Initial Case state: no understanding, no scene -> both UNAVAILABLE; unknown comparison/actions; unavailable safety/support
    const r0 = await app.inject({ method: 'GET', url: `${casePath}/return-summary`, headers: auth(manager.token) });
    expect(r0.statusCode, r0.body).toBe(200);
    expect(r0.headers['cache-control']).toBe('no-store');
    expect(r0.json()).toEqual({
      case: {
        id: caseId,
        status: 'OPEN',
        phase: 'INTAKE',
        primary: true,
        version: caseVersion,
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
      },
      understanding: { state: 'UNAVAILABLE' },
      scene: { state: 'UNAVAILABLE' },
      comparison: { state: 'UNKNOWN' },
      actions: { state: 'UNKNOWN' },
      safety: { state: 'UNAVAILABLE' },
      support: { state: 'UNAVAILABLE' },
    });

    // Legacy 7-field GET /api/v1/cases/:id unchanged
    const legacyCase = await app.inject({ method: 'GET', url: casePath, headers: auth(manager.token) });
    expect(legacyCase.statusCode).toBe(200);
    expect(Object.keys(legacyCase.json()).sort()).toEqual([
      'createdAt',
      'id',
      'phase',
      'primary',
      'status',
      'updatedAt',
      'version',
    ]);

    // 3. Start Digital Use assessment + confirm Problem Formulation -> scene & understanding AVAILABLE without leaking raw text/targetPersonId
    const msgRes = await app.inject({
      method: 'POST',
      url: `${casePath}/messages`,
      headers: commandHeaders(manager.token, 'crr-msg'),
      payload: { content: 'Evening screen time makes mornings difficult.' },
    });
    expect(msgRes.statusCode, msgRes.body).toBe(201);

    const start = await app.inject({
      method: 'POST',
      url: `${casePath}/assessments`,
      headers: commandHeaders(manager.token, 'crr-start'),
      payload: { expectedCaseVersion: caseVersion, targetPersonId },
    });
    expect(start.statusCode, start.body).toBe(200);
    let scene = start.json();

    const respond = async (nodeCode: string, response: Record<string, unknown>) => {
      const res = await app.inject({
        method: 'POST',
        url: `${casePath}/scene/nodes/${nodeCode}/responses`,
        headers: commandHeaders(manager.token, `crr-node-${nodeCode}`),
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

    const pfCur = await app.inject({ method: 'GET', url: `${casePath}/problem-formulations/current`, headers: auth(manager.token) });
    expect(pfCur.statusCode).toBe(200);
    const pfVersion = pfCur.json().current.version as number;
    const confirmPf = await app.inject({
      method: 'POST',
      url: `${casePath}/problem-formulations/${pfVersion}/confirm`,
      headers: { ...commandHeaders(manager.token, 'crr-pf-confirm'), 'if-match': `"case-v${scene.caseVersion}"` },
      payload: {},
    });
    expect(confirmPf.statusCode, confirmPf.body).toBe(200);

    const countsBefore = await adminPool.query<{ events: string; audits: string; keys: string }>(
      `SELECT
         (SELECT count(*) FROM case_events)::text AS events,
         (SELECT count(*) FROM business_audit_events)::text AS audits,
         (SELECT count(*) FROM idempotency_keys)::text AS keys`
    );

    const r1 = await app.inject({ method: 'GET', url: `${casePath}/return-summary`, headers: auth(manager.token) });
    expect(r1.statusCode, r1.body).toBe(200);
    const b1 = r1.json();
    expect(b1.case).toMatchObject({ id: caseId, status: 'OPEN', phase: 'GOALS' });
    expect(b1.understanding).toEqual({
      state: 'AVAILABLE',
      value: {
        formulationId: confirmPf.json().current.id,
        formulationVersion: pfVersion,
        status: 'CONFIRMED',
        reviewState: 'CURRENT',
      },
    });
    expect(b1.scene).toEqual({
      state: 'AVAILABLE',
      value: {
        sceneCode: 'DIGITAL_USE',
        scenePackageVersion: 'v1',
        currentNodeCode: expect.any(String),
        activeNodeCodes: expect.any(Array),
      },
    });
    expect(r1.body).not.toContain(targetPersonId);
    expect(r1.body).not.toContain('Evening screen time');

    // Zero business writes from GET
    const countsAfter = await adminPool.query<{ events: string; audits: string; keys: string }>(
      `SELECT
         (SELECT count(*) FROM case_events)::text AS events,
         (SELECT count(*) FROM business_audit_events)::text AS audits,
         (SELECT count(*) FROM idempotency_keys)::text AS keys`
    );
    expect(countsAfter.rows[0]).toEqual(countsBefore.rows[0]);

    // 3b. SAFETY_HOLD Case keeps real case.status while safety publicReason stays UNAVAILABLE;
    //     NEEDS_REVIEW on Problem Formulation preserves understanding metadata without collapsing to UNAVAILABLE.
    await adminPool.query(
      `UPDATE cases SET status = 'SAFETY_HOLD', updated_at = now() WHERE id = $1`,
      [caseId]
    );
    const { rows: [pfRow] } = await adminPool.query<{ id: string }>(
      `SELECT id FROM problem_formulations WHERE case_id = $1 AND version = $2`,
      [caseId, pfVersion]
    );
    await adminPool.query(
      `UPDATE problem_formulations SET review_state = 'NEEDS_REVIEW', updated_at = now() WHERE id = $1`,
      [pfRow.id]
    );
    const rHold = await app.inject({ method: 'GET', url: `${casePath}/return-summary`, headers: auth(manager.token) });
    expect(rHold.statusCode, rHold.body).toBe(200);
    expect(rHold.json().case.status).toBe('SAFETY_HOLD');
    expect(rHold.json().safety).toEqual({ state: 'UNAVAILABLE' });
    expect(rHold.json().understanding).toEqual({
      state: 'AVAILABLE',
      value: {
        formulationId: pfRow.id,
        formulationVersion: pfVersion,
        status: 'CONFIRMED',
        reviewState: 'NEEDS_REVIEW',
      },
    });
    expect(rHold.json().scene.state).toBe('AVAILABLE');

    // Restore OPEN + CURRENT and test independent PF source unavailability downgrading understanding ONLY
    await adminPool.query(`UPDATE cases SET status = 'OPEN', updated_at = now() WHERE id = $1`, [caseId]);
    await adminPool.query(`UPDATE problem_formulations SET review_state = 'CURRENT', updated_at = now() WHERE id = $1`, [pfRow.id]);
    const privateAssertionId = randomUUID();
    await adminPool.query(
      `INSERT INTO assertions (
         id, family_id, case_id, subject_person_id, source_kind, source_person_id,
         occurred_time_state, confirmation_status, kind, content
       ) VALUES (
         $1, $2, $3, $4, 'SELF_STATEMENT', $4,
         'UNKNOWN', 'UNCONFIRMED', 'STATEMENT', 'Private child note'
       )`,
      [privateAssertionId, familyId, caseId, targetPersonId]
    );
    await adminPool.query(
      `UPDATE problem_formulations
          SET evidence_refs = evidence_refs || $2::jsonb
        WHERE id = $1`,
      [pfRow.id, JSON.stringify([{ type: 'ASSERTION', id: privateAssertionId }])]
    );
    const rRestrictedPf = await app.inject({ method: 'GET', url: `${casePath}/return-summary`, headers: auth(manager.token) });
    expect(rRestrictedPf.statusCode, rRestrictedPf.body).toBe(200);
    expect(rRestrictedPf.json().understanding).toEqual({ state: 'UNAVAILABLE' });
    expect(rRestrictedPf.json().scene.state).toBe('AVAILABLE');

    // 4. DB clock skew >= exp -> 401
    const { rows: [dbNow] } = await adminPool.query<{ sec: number }>('SELECT floor(extract(epoch FROM clock_timestamp()))::int AS sec');
    const skewedToken = signToken(
      { accountId: manager.accountId, epoch: 0, exp: dbNow.sec },
      TEST_SESSION_SECRET
    );
    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue((dbNow.sec - 10) * 1000);
    try {
      const skewed = await app.inject({ method: 'GET', url: `${casePath}/return-summary`, headers: auth(skewedToken) });
      expect(skewed.statusCode).toBe(401);
    } finally {
      dateNowSpy.mockRestore();
    }

    // 5. Concurrent logout two-winner test (Order A & Order B) using pg_blocking_pids
    const blockerA = await adminPool.connect();
    try {
      await blockerA.query('BEGIN');
      const { rows: [bPid] } = await blockerA.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await blockerA.query('SELECT id FROM accounts WHERE id = $1 FOR UPDATE', [manager.accountId]);
      const blockedRead = app.inject({ method: 'GET', url: `${casePath}/return-summary`, headers: auth(manager.token) });
      await waitForBlockingPid(adminPool, bPid.pid);
      await blockerA.query('UPDATE accounts SET session_epoch = session_epoch + 1 WHERE id = $1', [manager.accountId]);
      await blockerA.query('COMMIT');
      const resA = await blockedRead;
      expect(resA.statusCode).toBe(401);
    } finally {
      await blockerA.query('ROLLBACK').catch(() => {});
      blockerA.release();
    }

    const { rows: [accRow] } = await adminPool.query<{ session_epoch: number }>(
      'SELECT session_epoch FROM accounts WHERE id = $1',
      [manager.accountId]
    );
    const freshToken = signToken(
      { accountId: manager.accountId, epoch: accRow.session_epoch, exp: Math.floor(Date.now() / 1000) + 300 },
      TEST_SESSION_SECRET
    );
    const famBlocker = await adminPool.connect();
    const logoutWaiter = await adminPool.connect();
    try {
      await famBlocker.query('BEGIN');
      const { rows: [fPid] } = await famBlocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await famBlocker.query('SELECT id FROM families WHERE id = $1 FOR UPDATE', [familyId]);
      const readFirstPromise = app.inject({ method: 'GET', url: `${casePath}/return-summary`, headers: auth(freshToken) });
      const readPid = await waitForBlockingPid(adminPool, fPid.pid);
      await logoutWaiter.query('BEGIN');
      const logoutPromise = logoutWaiter.query('UPDATE accounts SET session_epoch = session_epoch + 1 WHERE id = $1', [manager.accountId]);
      await waitForBlockingPid(adminPool, readPid);

      await famBlocker.query('COMMIT');
      const readFirst = await readFirstPromise;
      expect(readFirst.statusCode, readFirst.body).toBe(200);
      await logoutPromise;
      await logoutWaiter.query('COMMIT');

      const afterLogout = await app.inject({ method: 'GET', url: `${casePath}/return-summary`, headers: auth(freshToken) });
      expect(afterLogout.statusCode).toBe(401);

      // 6. Real infrastructure error propagates as 500 rather than UNAVAILABLE/UNKNOWN
      const { rows: [accRow2] } = await adminPool.query<{ session_epoch: number }>(
        'SELECT session_epoch FROM accounts WHERE id = $1',
        [manager.accountId]
      );
      const tokenValidAgain = signToken(
        { accountId: manager.accountId, epoch: accRow2.session_epoch, exp: Math.floor(Date.now() / 1000) + 300 },
        TEST_SESSION_SECRET
      );
      const originalDbUrl = process.env['DATABASE_URL']!;
      const brokenUrl = new URL(originalDbUrl);
      brokenUrl.password = 'wrong_pw';
      process.env['DATABASE_URL'] = brokenUrl.toString();
      const brokenApp = await buildApp();
      await brokenApp.ready();
      try {
        const errRes = await brokenApp.inject({
          method: 'GET',
          url: `${casePath}/return-summary`,
          headers: auth(tokenValidAgain),
        });
        expect(errRes.statusCode).toBe(500);
      } finally {
        process.env['DATABASE_URL'] = originalDbUrl;
        await brokenApp.close();
      }
    } finally {
      await famBlocker.query('ROLLBACK').catch(() => {});
      await logoutWaiter.query('ROLLBACK').catch(() => {});
      famBlocker.release();
      logoutWaiter.release();
    }
  } finally {
    await adminPool.end();
    await app.close();
  }
});

async function setupReturnScenario(
  app: Awaited<ReturnType<typeof buildApp>>,
  suffix: string,
  confirm = true
) {
  await ensureCompliancePoliciesPublished();
  const label = `${suffix}-${randomUUID()}`;
  const manager = await loginWithLabel(app, `crr-mgr-${label}`);
  const family = await createFamily(app, manager.token, label);
  expect(family.statusCode, family.body).toBe(201);
  const familyId = family.json().id as string;

  const childMember = await createMember(app, manager.token, familyId, label, {
    ageBand: 'MINOR_14_17',
    ageBandSource: 'OTHER_MEMBER_RELAY',
  });
  expect(childMember.statusCode, childMember.body).toBe(201);
  const targetPersonId = childMember.json().personId as string;

  const created = await createCase(app, manager.token, label);
  expect(created.statusCode, created.body).toBe(201);
  const { id: caseId, version: caseVersion } = created.json() as { id: string; version: number };
  const casePath = `/api/v1/cases/${caseId}`;

  const msgRes = await app.inject({
    method: 'POST',
    url: `${casePath}/messages`,
    headers: commandHeaders(manager.token, `crr-msg-${label}`),
    payload: { content: 'Evening screen time makes mornings difficult.' },
  });
  expect(msgRes.statusCode, msgRes.body).toBe(201);

  const start = await app.inject({
    method: 'POST',
    url: `${casePath}/assessments`,
    headers: commandHeaders(manager.token, `crr-start-${label}`),
    payload: { expectedCaseVersion: caseVersion, targetPersonId },
  });
  expect(start.statusCode, start.body).toBe(200);
  let scene = start.json();

  const respond = async (nodeCode: string, response: Record<string, unknown>) => {
    const res = await app.inject({
      method: 'POST',
      url: `${casePath}/scene/nodes/${nodeCode}/responses`,
      headers: commandHeaders(manager.token, `crr-node-${nodeCode}-${label}`),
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

  const pfCur = await app.inject({ method: 'GET', url: `${casePath}/problem-formulations/current`, headers: auth(manager.token) });
  expect(pfCur.statusCode).toBe(200);
  const pfId = pfCur.json().current.id as string;
  const pfVersion = pfCur.json().current.version as number;
  if (confirm) {
    const confirmPf = await app.inject({
      method: 'POST',
      url: `${casePath}/problem-formulations/${pfVersion}/confirm`,
      headers: { ...commandHeaders(manager.token, `crr-pf-confirm-${label}`), 'if-match': `"case-v${scene.caseVersion}"` },
      payload: {},
    });
    expect(confirmPf.statusCode, confirmPf.body).toBe(200);
  }
  const caseAfterSetup = await app.inject({ method: 'GET', url: casePath, headers: auth(manager.token) });
  expect(caseAfterSetup.statusCode, caseAfterSetup.body).toBe(200);

  return {
    label,
    manager,
    familyId,
    targetPersonId,
    caseId,
    casePath,
    caseVersion: caseAfterSetup.json().version as number,
    pfId,
    pfVersion,
  };
}

it('supports multi-family 409, independent 012 unavailability, real HTTP PF dispute writer, and hard disable / re-enable concurrency', async () => {
  process.env['SESSION_SECRET'] = TEST_SESSION_SECRET;
  const app = await buildApp();
  await app.ready();
  const adminPool = new pg.Pool({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
  adminPool.on('error', (err: { code?: string }) => {
    if (err.code !== '57P01') throw err;
  });

  try {
    const ctx = await setupReturnScenario(app, 'ext-a');
    const { manager, familyId, caseId, casePath } = ctx;

    // 1. Independent 012 unavailability (unstarted / unreachable 012 scene) -> scene UNAVAILABLE while understanding stays AVAILABLE
    const noSceneOwner = await loginWithLabel(app, `crr-noscene-${ctx.label}`);
    const noSceneFam = await createFamily(app, noSceneOwner.token, `noscene-${ctx.label}`);
    expect(noSceneFam.statusCode, noSceneFam.body).toBe(201);
    const noSceneFamId = noSceneFam.json().id as string;
    const noSceneCaseRes = await createCase(app, noSceneOwner.token, `noscene-${ctx.label}`);
    expect(noSceneCaseRes.statusCode, noSceneCaseRes.body).toBe(201);
    const noSceneCaseId = noSceneCaseRes.json().id as string;
    const { rows: [confirmedAssertion] } = await adminPool.query<{ id: string }>(
      `INSERT INTO assertions (
         family_id, case_id, subject_person_id, source_kind, source_person_id,
         occurred_time_state, confirmation_status, kind, content
       ) VALUES (
         $1, $2, $3, 'SELF_STATEMENT', $3,
         'UNKNOWN', 'SOURCE_CONFIRMED', 'STATEMENT', 'Confirmed family concern'
       ) RETURNING id`,
      [noSceneFamId, noSceneCaseId, noSceneOwner.personId]
    );
    const noSceneEvidence = [{ type: 'ASSERTION', id: confirmedAssertion.id }];
    const noScenePrimary = { summary: 'No scene PF', evidenceRefs: noSceneEvidence };
    const noSceneFactors = [{ label: 'sleep', evidenceRefs: noSceneEvidence }];
    const noSceneDeps = [{ type: 'EVIDENCE', evidence: noSceneEvidence[0] }];
    const { rows: [noScenePf] } = await adminPool.query<{ id: string }>(
      `INSERT INTO problem_formulations (
         family_id, case_id, version, status, review_state,
         primary_problem, key_factors, evidence_refs, unknowns, conflicts,
         scene_fit, alternative_explanations, reassessment_conditions,
         exit_conditions, user_response, dependency_refs
       )
       SELECT $1, $2, 1, 'PRESENTED', 'CURRENT',
              $3::jsonb, $4::jsonb, $5::jsonb, '[]'::jsonb, '[]'::jsonb,
              scene_fit, alternative_explanations, reassessment_conditions,
              exit_conditions, user_response, $6::jsonb
         FROM problem_formulations
        WHERE id = $7
       RETURNING id`,
      [
        noSceneFamId,
        noSceneCaseId,
        JSON.stringify(noScenePrimary),
        JSON.stringify(noSceneFactors),
        JSON.stringify(noSceneEvidence),
        JSON.stringify(noSceneDeps),
        ctx.pfId,
      ]
    );
    const rNoScene = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${noSceneCaseId}/return-summary`,
      headers: auth(noSceneOwner.token),
    });
    expect(rNoScene.statusCode, rNoScene.body).toBe(200);
    expect(rNoScene.json().scene).toEqual({ state: 'UNAVAILABLE' });
    expect(rNoScene.json().understanding).toEqual({
      state: 'AVAILABLE',
      value: {
        formulationId: noScenePf.id,
        formulationVersion: 1,
        status: 'PRESENTED',
        reviewState: 'CURRENT',
      },
    });

    // 2. Real HTTP writer (disputeProblemFormulation on PRESENTED PF) updates return-summary understanding projection
    const disputeCtx = await setupReturnScenario(app, 'ext-dispute', false);
    const disputeRes = await app.inject({
      method: 'POST',
      url: `${disputeCtx.casePath}/problem-formulations/${disputeCtx.pfVersion}/dispute`,
      headers: {
        ...commandHeaders(disputeCtx.manager.token, `crr-pf-dispute-${disputeCtx.label}`),
        'if-match': `"case-v${disputeCtx.caseVersion}"`,
      },
      payload: { note: 'Need wording refinement' },
    });
    expect(disputeRes.statusCode, disputeRes.body).toBe(200);
    const rAfterDispute = await app.inject({
      method: 'GET',
      url: `${disputeCtx.casePath}/return-summary`,
      headers: auth(disputeCtx.manager.token),
    });
    expect(rAfterDispute.statusCode, rAfterDispute.body).toBe(200);
    expect(rAfterDispute.json().understanding).toEqual({
      state: 'AVAILABLE',
      value: {
        formulationId: disputeCtx.pfId,
        formulationVersion: disputeCtx.pfVersion,
        status: 'DISPUTED',
        reviewState: 'CURRENT',
      },
    });
    expect(rAfterDispute.json().scene.state).toBe('AVAILABLE');

    // 3. Hard Disable & Re-enable two-winner concurrency (Order A & Order B)
    const disableBlocker = await adminPool.connect();
    try {
      await disableBlocker.query('BEGIN');
      const { rows: [dPid] } = await disableBlocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await disableBlocker.query('SELECT id FROM accounts WHERE id = $1 FOR UPDATE', [manager.accountId]);
      const blockedGet = app.inject({ method: 'GET', url: `${casePath}/return-summary`, headers: auth(manager.token) });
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

    await adminPool.query(`UPDATE accounts SET status = 'ACTIVE' WHERE id = $1`, [manager.accountId]);
    const { rows: [reEnabledAcc] } = await adminPool.query<{ session_epoch: number }>(
      'SELECT session_epoch FROM accounts WHERE id = $1',
      [manager.accountId]
    );
    const currentToken = signToken(
      { accountId: manager.accountId, epoch: reEnabledAcc.session_epoch, exp: Math.floor(Date.now() / 1000) + 300 },
      TEST_SESSION_SECRET
    );
    expect((await app.inject({ method: 'GET', url: `${casePath}/return-summary`, headers: auth(currentToken) })).statusCode).toBe(200);

    const famBlockerDis = await adminPool.connect();
    const disWaiter = await adminPool.connect();
    try {
      await famBlockerDis.query('BEGIN');
      const { rows: [fPid] } = await famBlockerDis.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await famBlockerDis.query('SELECT id FROM families WHERE id = $1 FOR UPDATE', [familyId]);
      const readFirst = app.inject({ method: 'GET', url: `${casePath}/return-summary`, headers: auth(currentToken) });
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

      await disUpdate;
      await disWaiter.query('COMMIT');
      expect((await app.inject({ method: 'GET', url: `${casePath}/return-summary`, headers: auth(currentToken) })).statusCode).toBe(401);
    } finally {
      await famBlockerDis.query('ROLLBACK').catch(() => {});
      await disWaiter.query('ROLLBACK').catch(() => {});
      famBlockerDis.release();
      disWaiter.release();
    }

    // Re-enable manager account -> 200 restored; multi-family actor -> 409 CURRENT_FAMILY_AMBIGUOUS
    await adminPool.query(`UPDATE accounts SET status = 'ACTIVE' WHERE id = $1`, [manager.accountId]);
    const { rows: [activeAgain] } = await adminPool.query<{ session_epoch: number }>(
      'SELECT session_epoch FROM accounts WHERE id = $1',
      [manager.accountId]
    );
    const activeToken = signToken(
      { accountId: manager.accountId, epoch: activeAgain.session_epoch, exp: Math.floor(Date.now() / 1000) + 300 },
      TEST_SESSION_SECRET
    );
    expect((await app.inject({ method: 'GET', url: `${casePath}/return-summary`, headers: auth(activeToken) })).statusCode).toBe(200);
    const ownerA = await loginWithLabel(app, `crr-fama-${ctx.label}`);
    const ownerB = await loginWithLabel(app, `crr-famb-${ctx.label}`);
    const famA = await createFamily(app, ownerA.token, `fama-${ctx.label}`);
    const famB = await createFamily(app, ownerB.token, `famb-${ctx.label}`);
    expect(famA.statusCode, famA.body).toBe(201);
    expect(famB.statusCode, famB.body).toBe(201);
    const ambiguousMember = await loginWithLabel(app, `crr-ambig-${ctx.label}`);
    await adminPool.query(
      `INSERT INTO family_members (family_id, person_id) VALUES ($1, $2), ($3, $2)`,
      [famA.json().id, ambiguousMember.personId, famB.json().id]
    );
    const multiFamRes = await app.inject({
      method: 'GET',
      url: `${casePath}/return-summary`,
      headers: auth(ambiguousMember.token),
    });
    expect(multiFamRes.statusCode, multiFamRes.body).toBe(409);
    expect(multiFamRes.json().code).toBe('CURRENT_FAMILY_AMBIGUOUS');
  } finally {
    await adminPool.end();
    await app.close();
  }
}, 60_000);

it('enforces real DB 55P03 retry & exhaustion 500, post-commit exp (401) & non-protected valid_until (409) short-circuit, and lock-wait releaseAt sampling', async () => {
  process.env['SESSION_SECRET'] = TEST_SESSION_SECRET;
  const app = await buildApp();
  await app.ready();
  const adminPool = new pg.Pool({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
  adminPool.on('error', (err: { code?: string }) => {
    if (err.code !== '57P01') throw err;
  });

  try {
    const ctx = await setupReturnScenario(app, 'ext-b');
    const { manager, familyId, caseId, casePath, targetPersonId, pfId } = ctx;

    // Attach a time-bounded SOURCE_CONFIRMED observation so earliestEvidenceExpiry is finite and tracked
    const { rows: [obsClk] } = await adminPool.query<{ sec: number }>('SELECT floor(extract(epoch FROM clock_timestamp()))::int AS sec');
    const { rows: [expiringObs] } = await adminPool.query<{ id: string }>(
      `INSERT INTO observations
         (family_id, case_id, subject_person_id, source_kind, source_person_id,
          occurred_time_state, valid_until, confirmation_status, observation_code,
          value_state, value_type, value_text)
       VALUES ($1, $2, $3, 'SELF_STATEMENT', $4, 'UNKNOWN', to_timestamp($5), 'SOURCE_CONFIRMED', 'crr_expiring_obs', 'KNOWN', 'TEXT', 'ok')
       RETURNING id`,
      [familyId, caseId, targetPersonId, manager.personId, obsClk.sec + 60]
    );
    await adminPool.query(
      `UPDATE problem_formulations
          SET evidence_refs = evidence_refs || $2::jsonb
        WHERE id = $1`,
      [pfId, JSON.stringify([{ type: 'OBSERVATION', id: expiringObs.id }])]
    );

    // 1. Downstream lock wait before sampling releaseAt & evaluating disclosure:
    //    bind an unconfirmed private assertion while GET waits on problem_formulations FOR UPDATE -> wakes to UNAVAILABLE
    const { rows: [origPfRow] } = await adminPool.query<{ evidence_refs: unknown }>(
      `SELECT evidence_refs FROM problem_formulations WHERE id = $1`,
      [pfId]
    );
    const privAssertionId = randomUUID();
    await adminPool.query(
      `INSERT INTO assertions (
         id, family_id, case_id, subject_person_id, source_kind, source_person_id,
         occurred_time_state, confirmation_status, kind, content
       ) VALUES (
         $1, $2, $3, $4, 'SELF_STATEMENT', $4,
         'UNKNOWN', 'UNCONFIRMED', 'STATEMENT', 'Locked concurrent unconfirmed note'
       )`,
      [privAssertionId, familyId, caseId, targetPersonId]
    );

    const pfBlocker = await adminPool.connect();
    try {
      await pfBlocker.query('BEGIN');
      const { rows: [pPid] } = await pfBlocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await pfBlocker.query('SELECT id FROM problem_formulations WHERE id = $1 FOR UPDATE', [pfId]);
      const getDuringPfWait = app.inject({ method: 'GET', url: `${casePath}/return-summary`, headers: auth(manager.token) });
      await waitForBlockingPid(adminPool, pPid.pid);
      await pfBlocker.query(
        `UPDATE problem_formulations
            SET evidence_refs = evidence_refs || $2::jsonb
          WHERE id = $1`,
        [pfId, JSON.stringify([{ type: 'ASSERTION', id: privAssertionId }])]
      );
      await pfBlocker.query('COMMIT');
      const waitRes = await getDuringPfWait;
      expect(waitRes.statusCode, waitRes.body).toBe(200);
      expect(waitRes.json().understanding).toEqual({ state: 'UNAVAILABLE' });
      expect(waitRes.json().scene.state).toBe('AVAILABLE');
    } finally {
      await pfBlocker.query('ROLLBACK').catch(() => {});
      pfBlocker.release();
    }

    // Restore original evidence_refs + expiring observation and confirm recovery
    const { rows: [freshClk] } = await adminPool.query<{ sec: number }>('SELECT floor(extract(epoch FROM clock_timestamp()))::int AS sec');
    await adminPool.query(
      `UPDATE observations SET valid_until = to_timestamp($2) WHERE id = $1`,
      [expiringObs.id, freshClk.sec + 60]
    );
    await adminPool.query(
      `UPDATE problem_formulations SET evidence_refs = $2::jsonb WHERE id = $1`,
      [pfId, JSON.stringify(origPfRow.evidence_refs)]
    );
    expect((await app.inject({ method: 'GET', url: `${casePath}/return-summary`, headers: auth(manager.token) })).json().understanding.state).toBe('AVAILABLE');

    // 2. Real PostgreSQL 55P03 (lock_not_available) single automatic retry succeeds, exhaustion returns 500
    const origQuery = pg.Client.prototype.query as (...args: unknown[]) => unknown;
    const pfLockHolder = await adminPool.connect();
    try {
      await pfLockHolder.query('BEGIN');
      await pfLockHolder.query('SELECT id FROM problem_formulations WHERE id = $1 FOR UPDATE', [pfId]);
      let saw55p03 = 0;
      let releasePromise: Promise<unknown> | null = null;
      let released = false;
      const lockSpy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
        const sqlText = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
        if (this !== pfLockHolder && typeof sqlText === 'string') {
          if (sqlText.trim().toUpperCase() === 'BEGIN') {
            const p = !released && releasePromise !== null
              ? releasePromise.then(() => origQuery.apply(this, args))
              : origQuery.apply(this, args);
            return Promise.resolve(p).then((res) =>
              origQuery.call(this, "SET LOCAL lock_timeout = '40ms'").then(() => res)
            );
          }
          const result = origQuery.apply(this, args);
          if (sqlText.includes('FROM problem_formulations') && result && typeof (result as Promise<unknown>).then === 'function') {
            (result as Promise<unknown>).catch((err: { code?: string }) => {
              if (err?.code === '55P03' && releasePromise === null) {
                saw55p03 += 1;
                releasePromise = origQuery.call(pfLockHolder, 'ROLLBACK').then(() => {
                  released = true;
                });
              }
            });
          }
          return result;
        }
        return origQuery.apply(this, args);
      });
      try {
        const retryOk = await app.inject({ method: 'GET', url: `${casePath}/return-summary`, headers: auth(manager.token) });
        expect(retryOk.statusCode, retryOk.body).toBe(200);
        expect(retryOk.json().understanding.state).toBe('AVAILABLE');
        expect(saw55p03).toBe(1);
      } finally {
        lockSpy.mockRestore();
      }

      // Sustained lock across both attempts -> two real PG 55P03 -> 500
      await pfLockHolder.query('BEGIN');
      await pfLockHolder.query('SELECT id FROM problem_formulations WHERE id = $1 FOR UPDATE', [pfId]);
      const exhaustSpy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
        const sqlText = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
        if (this !== pfLockHolder && typeof sqlText === 'string' && sqlText.trim().toUpperCase() === 'BEGIN') {
          return Promise.resolve(origQuery.apply(this, args)).then((res) =>
            origQuery.call(this, "SET LOCAL lock_timeout = '40ms'").then(() => res)
          );
        }
        return origQuery.apply(this, args);
      });
      try {
        const retryFail = await app.inject({ method: 'GET', url: `${casePath}/return-summary`, headers: auth(manager.token) });
        expect(retryFail.statusCode).toBe(500);
      } finally {
        exhaustSpy.mockRestore();
      }
      await pfLockHolder.query('ROLLBACK');
    } finally {
      await pfLockHolder.query('ROLLBACK').catch(() => {});
      pfLockHolder.release();
    }

    // 3. Post-commit short-circuits before sending any 200 bytes (exp -> 401; non-protected valid_until -> 409 CASE_PHASE_CONFLICT)
    const { rows: [dbClk] } = await adminPool.query<{ sec: number }>('SELECT floor(extract(epoch FROM clock_timestamp()))::int AS sec');
    const shortToken = signToken(
      { accountId: manager.accountId, epoch: 0, exp: dbClk.sec + 10 },
      TEST_SESSION_SECRET
    );
    let committedExp = false;
    const expNowSpy = vi.spyOn(Date, 'now').mockImplementation(() => (committedExp ? (dbClk.sec + 20) * 1000 : (dbClk.sec + 1) * 1000));
    const expCommitSpy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
      const sqlText = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
      const result = origQuery.apply(this, args);
      if (typeof sqlText === 'string' && sqlText.trim().toUpperCase() === 'COMMIT' && result && typeof (result as Promise<unknown>).then === 'function') {
        (result as Promise<unknown>).then(() => {
          committedExp = true;
        }).catch(() => {});
      }
      return result;
    });
    try {
      const expiredSendRes = await app.inject({ method: 'GET', url: `${casePath}/return-summary`, headers: auth(shortToken) });
      expect(expiredSendRes.statusCode).toBe(401);
    } finally {
      expCommitSpy.mockRestore();
      expNowSpy.mockRestore();
    }

    const { rows: [obsClk2] } = await adminPool.query<{ sec: number }>('SELECT floor(extract(epoch FROM clock_timestamp()))::int AS sec');
    await adminPool.query(
      `UPDATE observations SET valid_until = to_timestamp($2) WHERE id = $1`,
      [expiringObs.id, obsClk2.sec + 20]
    );
    let committedObs = false;
    const obsNowSpy = vi.spyOn(Date, 'now').mockImplementation(() => (committedObs ? (obsClk2.sec + 30) * 1000 : (obsClk2.sec + 1) * 1000));
    const obsCommitSpy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
      const sqlText = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
      const result = origQuery.apply(this, args);
      if (typeof sqlText === 'string' && sqlText.trim().toUpperCase() === 'COMMIT' && result && typeof (result as Promise<unknown>).then === 'function') {
        (result as Promise<unknown>).then(() => {
          committedObs = true;
        }).catch(() => {});
      }
      return result;
    });
    try {
      const longToken = signToken(
        { accountId: manager.accountId, epoch: 0, exp: obsClk2.sec + 600 },
        TEST_SESSION_SECRET
      );
      const staleSendRes = await app.inject({ method: 'GET', url: `${casePath}/return-summary`, headers: auth(longToken) });
      expect(staleSendRes.statusCode, staleSendRes.body).toBe(409);
      expect(staleSendRes.json().code).toBe('CASE_PHASE_CONFLICT');
    } finally {
      obsCommitSpy.mockRestore();
      obsNowSpy.mockRestore();
    }
  } finally {
    await adminPool.end();
    await app.close();
  }
}, 60_000);
