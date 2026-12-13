import { buildIntakeFixtureApp, readIntakePublicationRef } from '../support/intake-publication.js';
import { updateHistoricalClosedCase } from '../setup/db.js';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { buildApp } from '../../apps/server/api/src/app.js';
import { signToken } from '../../apps/server/api/src/auth/session-token.js';
import { CaseReturnSummaryResponse } from '../../packages/contracts/src/schemas.js';
import * as sceneReadService from '../../apps/server/api/src/services/digital-use-assessment.js';
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import { enterSafetyHold } from '../../apps/server/api/src/safety/enter-safety-hold.js';
import { assignConflictGroup, recordStatement } from '../../packages/domain/src/evidence.js';
import { runSafetyPrecheck } from '../../packages/domain/src/safety/index.js';
import {
  auth, commandHeaders, createConsentRequest, createFamily, createMember,
  grantConsent, login, loginWithLabel, revokeConsent,
} from '../setup/api.js';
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

async function snapshotReturnBusinessRows(adminPool: pg.Pool) {
  const tables = [
    'cases', 'case_events', 'business_audit_events', 'idempotency_keys',
    'dialogue_messages', 'assertions', 'observations', 'problem_formulations',
    'scene_node_states', 'scene_artifacts', 'case_participants', 'goals', 'risk_events',
    'digital_use_assessment_context',
  ];
  const { rows } = await adminPool.query<{ state: unknown }>(
    `SELECT jsonb_build_object(${tables.map((table) =>
      `'${table}', (SELECT jsonb_agg(to_jsonb(row) ORDER BY to_jsonb(row)::text) FROM ${table} row)`
    ).join(',')}) AS state`
  );
  return rows[0]!.state;
}

async function raceReturnReadWithWriter<W>(input: {
  app: Awaited<ReturnType<typeof buildApp>>;
  adminPool: pg.Pool;
  casePath: string;
  token: string;
  readerFirst: boolean;
  label: string;
  blockerSql: string;
  blockerValues: unknown[];
  writer: () => Promise<W>;
}) {
  const gate = await input.adminPool.connect();
  const read = async () => input.app.inject({
    method: 'GET', url: `${input.casePath}/return-summary`, headers: auth(input.token),
  });
  let readPromise: ReturnType<typeof read> | undefined;
  let writerPromise: Promise<W> | undefined;
  try {
    await gate.query('BEGIN');
    const { rows: [gatePid] } = await gate.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    await gate.query(input.blockerSql, input.blockerValues);
    if (input.readerFirst) readPromise = read();
    else writerPromise = input.writer();
    const firstPid = await waitForBlockingPid(input.adminPool, gatePid!.pid);
    if (input.readerFirst) writerPromise = input.writer();
    else readPromise = read();
    const secondPid = await waitForBlockingPid(input.adminPool, firstPid);
    await gate.query('COMMIT');
    const [readResult, writerResult] = await Promise.all([readPromise!, writerPromise!]);
    console.info('R2 verified writer ordering', JSON.stringify({
      writer: input.label, order: input.readerFirst ? 'READ_FIRST' : 'WRITER_FIRST',
      gatePid: gatePid!.pid, firstPid, secondPid, readStatus: readResult.statusCode,
    }));
    return { read: readResult, write: writerResult };
  } finally {
    await gate.query('ROLLBACK').catch(() => {});
    gate.release();
    await Promise.allSettled([readPromise, writerPromise].filter((promise) => promise !== undefined));
  }
}

it('serves GET /api/v1/cases/:id/return-summary with strict DTO, independent 008/012 disclosure, anti-enumeration 404, no HEAD, and zero writes', async () => {
  await ensureCompliancePoliciesPublished();
  process.env['SESSION_SECRET'] = TEST_SESSION_SECRET;
  const app = await buildIntakeFixtureApp();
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
    expect(crossFamily.json()).toEqual(missing.json());
    expect(badUuid.json()).toEqual(missing.json());
    const member = await loginWithLabel(app, `crr-member-${label}`);
    await adminPool.query('INSERT INTO family_members (family_id, person_id) VALUES ($1, $2)', [familyId, member.personId]);
    const deniedMember = await app.inject({ method: 'GET', url: `${casePath}/return-summary`, headers: auth(member.token) });
    expect(deniedMember.statusCode).toBe(404);
    expect(deniedMember.json()).toEqual(missing.json());
    await adminPool.query('UPDATE person_compliance_profiles SET guardian_person_id = $2 WHERE person_id = $1', [targetPersonId, member.personId]);
    const deniedGuardian = await app.inject({ method: 'GET', url: `${casePath}/return-summary`, headers: auth(member.token) });
    expect(deniedGuardian.statusCode).toBe(404);
    expect(deniedGuardian.json()).toEqual(missing.json());
    await adminPool.query('UPDATE person_compliance_profiles SET guardian_person_id = NULL WHERE person_id = $1', [targetPersonId]);
    const noFamily = await loginWithLabel(app, `crr-no-family-${label}`);
    const unresolved = await app.inject({ method: 'GET', url: `${casePath}/return-summary`, headers: auth(noFamily.token) });
    expect(unresolved.statusCode).toBe(404);
    expect(unresolved.json().code).toBe('CURRENT_FAMILY_NOT_FOUND');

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

it('keeps a migrated v1 Scene with no bound target independently UNAVAILABLE, preserves 008 and legacy 012 errors, and propagates real SQL failures', async () => {
  const app = await buildIntakeFixtureApp();
  await app.ready();
  const adminPool = new pg.Pool({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
  try {
    const ctx = await setupReturnScenario(app, 'missing-target');
    const legacyBefore = await app.inject({
      method: 'GET', url: `${ctx.casePath}/scene`, headers: auth(ctx.manager.token),
    });
    expect(legacyBefore.statusCode, legacyBefore.body).toBe(200);
    expect(legacyBefore.json().scenePackageVersion).toBe('v1');

    // Upgrade-state fixture only: the pre-030 v1 owner could retain A1001
    // without a target context; 030 creates an empty table, without backfill.
    // This is not a new writer, target-repair command or professional approval.
    const removed = await adminPool.query(
      'DELETE FROM digital_use_assessment_context WHERE case_id = $1', [ctx.caseId]
    );
    expect(removed.rowCount).toBe(1);
    const { rows: [anchor] } = await adminPool.query<{ scene_package_version: string }>(
      "SELECT scene_package_version FROM scene_node_states WHERE case_id = $1 AND node_code = 'A1001'",
      [ctx.caseId]
    );
    expect(anchor!.scene_package_version).toBe('v1');
    const beforeReads = await snapshotReturnBusinessRows(adminPool);
    const response = await app.inject({
      method: 'GET', url: `${ctx.casePath}/return-summary`, headers: auth(ctx.manager.token),
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const body = CaseReturnSummaryResponse.parse(response.json());
    expect(body.case).toMatchObject({ id: ctx.caseId, version: ctx.caseVersion, phase: 'GOALS' });
    expect(body.scene).toEqual({ state: 'UNAVAILABLE' });
    expect(body.understanding).toEqual({
      state: 'AVAILABLE',
      value: {
        formulationId: ctx.pfId, formulationVersion: ctx.pfVersion,
        status: 'CONFIRMED', reviewState: 'CURRENT',
      },
    });
    expect(body.comparison).toEqual({ state: 'UNKNOWN' });
    expect(body.actions).toEqual({ state: 'UNKNOWN' });
    expect(response.body).not.toContain(ctx.targetPersonId);

    const legacyCase = await app.inject({
      method: 'GET', url: ctx.casePath, headers: auth(ctx.manager.token),
    });
    expect(legacyCase.statusCode, legacyCase.body).toBe(200);
    expect(legacyCase.json()).toEqual(body.case);
    for (const path of ['/scene', '/scene/nodes/A1001']) {
      const legacyMissing = await app.inject({
        method: 'GET', url: `${ctx.casePath}${path}`, headers: auth(ctx.manager.token),
      });
      expect(legacyMissing.statusCode, legacyMissing.body).toBe(403);
      expect(legacyMissing.json().code).toBe('TARGET_SCOPE_INVALID');
    }

    const originalQuery = pg.Client.prototype.query as (...args: unknown[]) => unknown;
    let failedTargetQueries = 0;
    const querySpy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
      const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
      const values = args[1] as unknown[] | undefined;
      if (text?.includes('FROM digital_use_assessment_context') && values?.[0] === ctx.caseId) {
        failedTargetQueries += 1;
        // Execute a genuine PostgreSQL error in that same runtime transaction,
        // rather than returning a fabricated unavailable row or thrown fixture.
        return originalQuery.call(this, 'SELECT 1 / 0');
      }
      return originalQuery.apply(this, args);
    });
    try {
      const failure = await app.inject({
        method: 'GET', url: `${ctx.casePath}/return-summary`, headers: auth(ctx.manager.token),
      });
      expect(failedTargetQueries).toBe(1);
      expect(failure.statusCode, failure.body).toBe(500);
      expect(failure.json()).toEqual({ code: 'INTERNAL_ERROR', message: 'An internal error occurred' });
    } finally {
      querySpy.mockRestore();
    }
    expect(await snapshotReturnBusinessRows(adminPool)).toEqual(beforeReads);
  } finally {
    await Promise.all([app.close(), adminPool.end()]);
  }
});

function returnReadBarrier() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

function recordReturnReadTransactionEvent(
  events: Map<pg.Client, string[][]>, client: pg.Client, event: string
) {
  const transactions = events.get(client) ?? [];
  if (event === 'BEGIN') {
    const current = [event];
    events.set(client, [...transactions, current]);
    return current;
  }
  const current = transactions.at(-1);
  if (!current) throw new Error(`No observed BEGIN for ${event}`);
  current.push(event);
  return current;
}

async function awaitReturnReadBarrier(promise: Promise<void>, label: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), 10_000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function setupA1001CorrectionReturnScenario(app: Awaited<ReturnType<typeof buildApp>>) {
  await ensureCompliancePoliciesPublished();
  const label = `a1001-return-${randomUUID()}`;
  const manager = await loginWithLabel(app, label);
  const family = await createFamily(app, manager.token, label);
  expect(family.statusCode, family.body).toBe(201);
  const child = await createMember(app, manager.token, family.json().id, label, {
    ageBand: 'MINOR_14_17', ageBandSource: 'OTHER_MEMBER_RELAY',
  });
  expect(child.statusCode, child.body).toBe(201);
  const targetPersonId = child.json().personId as string;
  const created = await createCase(app, manager.token, label);
  expect(created.statusCode, created.body).toBe(201);
  const caseId = created.json().id as string;
  const casePath = `/api/v1/cases/${caseId}`;
  const message = await app.inject({
    method: 'POST', url: `${casePath}/messages`, headers: commandHeaders(manager.token, label),
    payload: { content: 'Digital use is disrupting current family routines.' },
  });
  expect(message.statusCode, message.body).toBe(201);
  const start = await app.inject({
    method: 'POST', url: `${casePath}/assessments`, headers: commandHeaders(manager.token, label),
    payload: { expectedCaseVersion: created.json().version, targetPersonId },
  });
  expect(start.statusCode, start.body).toBe(200);
  let scene = start.json();
  const a1001Response = (knownImpact: boolean) => ({
    devices: ['PHONE'],
    purposeDurations: {
      learningResearchHomework: { state: 'KNOWN', minutesPerDay: 30, certainty: 'ESTIMATE' },
      necessaryContact: { state: 'KNOWN', minutesPerDay: 15, certainty: 'EXACT' },
      entertainmentGamingVideoSocialNonLearning: { state: 'KNOWN', minutesPerDay: 90, certainty: 'ESTIMATE' },
    },
    functionalImpact: {
      sleep: knownImpact ? { state: 'KNOWN', impacted: true } : { state: 'UNKNOWN' },
      studyOrNecessaryAffairs: { state: 'KNOWN', impacted: false },
      realWorldActivityDisplacement: { state: 'KNOWN', impacted: false },
    },
  });
  for (const [nodeCode, response] of [
    ['A1001', a1001Response(false)],
    ['01002', { state: 'KNOWN', selections: ['A'] }],
    ['01003', { state: 'KNOWN', selection: 'A' }],
  ] as const) {
    const node = scene.nodes.find((entry: { nodeCode: string }) => entry.nodeCode === nodeCode);
    const completed = await app.inject({
      method: 'POST', url: `${casePath}/scene/nodes/${nodeCode}/responses`,
      headers: commandHeaders(manager.token, `${label}-${nodeCode}`),
      payload: {
        targetPersonId, expectedCaseVersion: scene.caseVersion,
        expectedNodeRevision: node.revision, response,
        ...await readIntakePublicationRef(app, manager.token, casePath.split('/').at(-1)!, nodeCode),
      },
    });
    expect(completed.statusCode, completed.body).toBe(200);
    scene = completed.json();
  }
  expect(scene.recovery).toMatchObject({
    reasonCode: 'DIRECT_IMPACT_MISSING_FAMILY', correctionTargetNodeCode: 'A1001',
  });
  const a1001 = scene.nodes.find((entry: { nodeCode: string }) => entry.nodeCode === 'A1001');
  expect(a1001.status).toBe('COMPLETED');
  return {
    manager, caseId, casePath, scene,
    correction: {
      method: 'POST' as const, url: `${casePath}/scene/nodes/A1001/responses`,
      headers: commandHeaders(manager.token, `${label}-correction`),
      payload: {
        targetPersonId, expectedCaseVersion: scene.caseVersion,
        expectedNodeRevision: a1001.revision, response: a1001Response(true),
      },
    },
  };
}

it('pairs the actual A1001 correction handoff with two-client return reads in both FK winner orders, with real NOWAIT rollback and fresh retry', async () => {
  const adminPool = new pg.Pool({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
  try {
    for (const writerFirst of [true, false]) {
      const writerApp = await buildIntakeFixtureApp();
      const readerApp = await buildApp();
      let readerCommitted = false;
      const readerAttempts: { pid: number; xid: string; nowait: boolean }[] = [];
      const releases: { committed: boolean; attempts: number }[] = [];
      readerApp.addHook('onSend', async (req, reply, payload) => {
        if (req.url.endsWith('/return-summary') && reply.statusCode === 200) {
          releases.push({ committed: readerCommitted, attempts: readerAttempts.length });
        }
        return payload;
      });
      await Promise.all([writerApp.ready(), readerApp.ready()]);
      try {
        const ctx = await setupA1001CorrectionReturnScenario(writerApp);
        const read = () => readerApp.inject({
          method: 'GET', url: `${ctx.casePath}/return-summary`, headers: auth(ctx.manager.token),
        });
        const write = () => writerApp.inject(ctx.correction);
        const baseline = await read();
        expect(baseline.statusCode, baseline.body).toBe(200);
        expect(baseline.json().understanding).toEqual({ state: 'UNAVAILABLE' });
        expect(baseline.json().scene.state).toBe('AVAILABLE');
        const beforeRace = await snapshotReturnBusinessRows(adminPool);
        const { rows: originalAssertions } = await adminPool.query<{ id: string }>(
          "SELECT id FROM assertions WHERE case_id = $1 AND content LIKE 'DUA:v1:a1001.%'", [ctx.caseId]
        );
        expect(originalAssertions).toHaveLength(7);
        releases.length = 0;

        const insertRequested = returnReadBarrier();
        const assertionInserted = returnReadBarrier();
        const allowWriterAudit = returnReadBarrier();
        const initialCaseRequested = returnReadBarrier();
        const allowInitialCaseQuery = returnReadBarrier();
        const readerCaseLocked = returnReadBarrier();
        const allowReaderProjection = returnReadBarrier();
        const caseConflict = returnReadBarrier();
        const readerRollback = returnReadBarrier();
        const writerDone = returnReadBarrier();
        const events = new Map<pg.Client, string[][]>();
        const readerTransactions: string[][] = [];
        let writerEvents: string[] | undefined;
        const readerClients = new Set<pg.Client>();
        const lockErrors: string[] = [];
        let writerClient: pg.Client | undefined;
        let writerIdentity: { pid: number; xid: string } | undefined;
        let readerRolledBack = false;
        const originalQuery = pg.Client.prototype.query as (...args: unknown[]) => any;
        const querySpy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
          const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text ?? '';
          const sql = text.trim().toUpperCase();
          const values = args[1] as unknown[] | undefined;
          if (['BEGIN', 'ROLLBACK', 'COMMIT'].includes(sql)) {
            return (async () => {
              // Schedule the existing normal retry after the writer's commit;
              // do not replace any query, authorization, rollback or result.
              if (sql === 'BEGIN' && readerRolledBack && this !== writerClient) await writerDone.promise;
              const result = await originalQuery.apply(this, args);
              recordReturnReadTransactionEvent(events, this, sql);
              if (readerClients.has(this) && sql === 'ROLLBACK') {
                readerRolledBack = true;
                readerRollback.release();
              }
              if (readerClients.has(this) && sql === 'COMMIT') readerCommitted = true;
              return result;
            })();
          }
          if (!writerClient && /INSERT INTO assertions/i.test(text) && values?.[1] === ctx.caseId &&
              String(values?.[13]).startsWith('DUA:v1:a1001.devices:')) {
            writerClient = this;
            // A pool client may already have served this POST's authentication
            // transaction. Select the actual writer BEGIN, not its PID lifetime.
            writerEvents = events.get(this)?.at(-1);
            expect(writerEvents).toEqual(['BEGIN']);
            return (async () => {
              const { rows: [identity] } = await originalQuery.call(this,
                'SELECT pg_backend_pid() AS pid, pg_current_xact_id()::text AS xid');
              writerIdentity = identity;
              insertRequested.release();
              const result = await originalQuery.apply(this, args);
              // The real Assertion INSERT and its Case FK have completed;
              // hold only its return before the actual audit INSERT follows.
              assertionInserted.release();
              await allowWriterAudit.promise;
              return result;
            })();
          }
          if (this !== writerClient && /FROM cases/i.test(text) && /FOR UPDATE/i.test(text) && values?.[0] === ctx.caseId) {
            readerClients.add(this);
            return (async () => {
              const { rows: [identity] } = await originalQuery.call(this,
                'SELECT pg_backend_pid() AS pid, pg_current_xact_id()::text AS xid');
              // Bind this attempt's observed BEGIN to the same actual Case-lock
              // transaction identity; retain separate preceding auth traces.
              const currentEvents = events.get(this)?.at(-1);
              expect(currentEvents).toEqual(['BEGIN']);
              readerTransactions.push(currentEvents!);
              readerAttempts.push({ ...identity, nowait: /FOR UPDATE NOWAIT/i.test(text) });
              const attempt = readerAttempts.length;
              if (writerFirst && attempt === 1) {
                // Family is already really held; let the writer reach its
                // reverse Family FK wait before executing the real Case lock.
                initialCaseRequested.release();
                await allowInitialCaseQuery.promise;
              }
              try {
                const result = await originalQuery.apply(this, args);
                readerCaseLocked.release();
                await allowReaderProjection.promise;
                return result;
              } catch (error) {
                lockErrors.push((error as { code: string }).code);
                caseConflict.release();
                throw error;
              }
            })();
          }
          return originalQuery.apply(this, args);
        });
        let readPromise: ReturnType<typeof read> | undefined;
        let writePromise: ReturnType<typeof write> | undefined;
        let readResult: Awaited<ReturnType<typeof read>> | undefined;
        let writeResult: Awaited<ReturnType<typeof write>> | undefined;
        let waitEdge: { blockedPid: number; blockerPid: number; relation: string } | undefined;
        const startWriter = () => write().then((result) => { writerDone.release(); return result; });
        try {
          if (writerFirst) {
            writePromise = startWriter();
            await awaitReturnReadBarrier(assertionInserted.promise, 'real A1001 Assertion insert');
            readPromise = read();
            await awaitReturnReadBarrier(initialCaseRequested.promise, 'reader Family fence');
            allowWriterAudit.release();
            const blockedPid = await waitForBlockingPid(adminPool, readerAttempts[0]!.pid);
            expect(blockedPid).toBe(writerIdentity!.pid);
            const { rows: [waiting] } = await adminPool.query<{ query: string; wait_event_type: string }>(
              'SELECT query, wait_event_type FROM pg_stat_activity WHERE pid = $1', [blockedPid]
            );
            expect(waiting!.query).toMatch(/INSERT INTO business_audit_events/i);
            expect(waiting!.wait_event_type).toBe('Lock');
            waitEdge = { blockedPid, blockerPid: readerAttempts[0]!.pid, relation: 'audit Family FK' };
            expect(releases).toEqual([]);
            expect(await snapshotReturnBusinessRows(adminPool)).toEqual(beforeRace);
            allowInitialCaseQuery.release();
            await awaitReturnReadBarrier(caseConflict.promise, 'real Case NOWAIT conflict');
            expect(lockErrors).toEqual(['55P03']);
            await awaitReturnReadBarrier(readerRollback.promise, 'whole read transaction rollback');
            writeResult = await writePromise;
            expect(writeResult.statusCode, writeResult.body).toBe(200);
            await awaitReturnReadBarrier(readerCaseLocked.promise, 'fresh retry Case fence');
            expect(readerAttempts).toHaveLength(2);
            expect(readerAttempts[1]!.xid).not.toBe(readerAttempts[0]!.xid);
            const writerOnlyRows = await snapshotReturnBusinessRows(adminPool);
            expect(releases).toEqual([]);
            allowReaderProjection.release();
            readResult = await readPromise;
            expect(readResult.statusCode, readResult.body).toBe(200);
            expect(readResult.json().case.version).toBe(writeResult.json().caseVersion);
            expect(readResult.json().scene.value.currentNodeCode).toBe('A2003');
            expect(readResult.json().understanding).toMatchObject({ state: 'AVAILABLE', value: { status: 'PRESENTED', reviewState: 'CURRENT' } });
            expect(await snapshotReturnBusinessRows(adminPool)).toEqual(writerOnlyRows);
          } else {
            readPromise = read();
            await awaitReturnReadBarrier(readerCaseLocked.promise, 'reader Case fence');
            writePromise = startWriter();
            await awaitReturnReadBarrier(insertRequested.promise, 'real writer Assertion query');
            const blockedPid = await waitForBlockingPid(adminPool, readerAttempts[0]!.pid);
            expect(blockedPid).toBe(writerIdentity!.pid);
            const { rows: [waiting] } = await adminPool.query<{ query: string; wait_event_type: string }>(
              'SELECT query, wait_event_type FROM pg_stat_activity WHERE pid = $1', [blockedPid]
            );
            expect(waiting!.query).toMatch(/INSERT INTO assertions/i);
            expect(waiting!.wait_event_type).toBe('Lock');
            waitEdge = { blockedPid, blockerPid: readerAttempts[0]!.pid, relation: 'Assertion Case FK' };
            expect(await snapshotReturnBusinessRows(adminPool)).toEqual(beforeRace);
            expect(releases).toEqual([]);
            allowReaderProjection.release();
            readResult = await readPromise;
            expect(readResult.statusCode, readResult.body).toBe(200);
            expect(readResult.json()).toEqual(baseline.json());
            await awaitReturnReadBarrier(assertionInserted.promise, 'writer insert after reader commit');
            expect(await snapshotReturnBusinessRows(adminPool)).toEqual(beforeRace);
            allowWriterAudit.release();
            writeResult = await writePromise;
            expect(writeResult.statusCode, writeResult.body).toBe(200);
            expect(lockErrors).toEqual([]);
          }
          CaseReturnSummaryResponse.parse(readResult!.json());
          expect(readerAttempts.every((attempt) => attempt.nowait)).toBe(true);
          expect(writerIdentity!.pid).not.toBe(readerAttempts[0]!.pid);
          expect(releases).toEqual([{ committed: true, attempts: writerFirst ? 2 : 1 }]);
          const readEvents = readerTransactions.flat();
          expect(readEvents).toEqual(writerFirst ? ['BEGIN', 'ROLLBACK', 'BEGIN', 'COMMIT'] : ['BEGIN', 'COMMIT']);
          expect(writerEvents).toEqual(['BEGIN', 'COMMIT']);
          console.info('R2 verified A1001 handoff ordering', JSON.stringify({
            order: writerFirst ? 'WRITER_FIRST' : 'READ_FIRST', writer: writerIdentity,
            readAttempts: readerAttempts, waitEdge, readEvents, readerTransactions, writerEvents, lockErrors,
            readStatus: readResult!.statusCode, writerStatus: writeResult!.statusCode,
          }));
        } finally {
          for (const gate of [allowWriterAudit, allowInitialCaseQuery, allowReaderProjection, writerDone]) gate.release();
          await Promise.allSettled([readPromise, writePromise].filter((promise) => promise !== undefined));
          querySpy.mockRestore();
        }

        const writerOnlyRows = await snapshotReturnBusinessRows(adminPool);
        const after = await read();
        expect(after.statusCode, after.body).toBe(200);
        const afterBody = CaseReturnSummaryResponse.parse(after.json());
        const currentF = await writerApp.inject({
          method: 'GET', url: `${ctx.casePath}/problem-formulations/current`, headers: auth(ctx.manager.token),
        });
        expect(currentF.statusCode, currentF.body).toBe(200);
        expect(afterBody.understanding).toEqual({
          state: 'AVAILABLE', value: {
            formulationId: currentF.json().current.id, formulationVersion: currentF.json().current.version,
            status: 'PRESENTED', reviewState: 'CURRENT',
          },
        });
        expect(afterBody.case).toMatchObject({ phase: 'PROBLEM_FORMULATION', version: writeResult!.json().caseVersion });
        expect(afterBody.scene).toEqual({
          state: 'AVAILABLE', value: {
            sceneCode: 'DIGITAL_USE', scenePackageVersion: 'v1',
            currentNodeCode: 'A2003', activeNodeCodes: ['A2003'],
          },
        });
        if (writerFirst) expect(readResult!.json()).toEqual(after.json());
        expect(await snapshotReturnBusinessRows(adminPool)).toEqual(writerOnlyRows);

        // Only the actual writer has effects: seven superseding A1001 sources,
        // one audit per source, and one current F. Exact-key replay is unchanged.
        const { rows: newAssertions } = await adminPool.query<{ id: string; supersedes_id: string }>(
          "SELECT id, supersedes_id FROM assertions WHERE case_id = $1 AND content LIKE 'DUA:v1:a1001.%' AND NOT (id = ANY($2::uuid[]))",
          [ctx.caseId, originalAssertions.map((row) => row.id)]
        );
        expect(newAssertions).toHaveLength(7);
        expect(new Set(newAssertions.map((row) => row.supersedes_id))).toEqual(new Set(originalAssertions.map((row) => row.id)));
        const { rows: [counts] } = await adminPool.query<{ audits: number; formulations: number }>(
          `SELECT (SELECT count(*)::int FROM business_audit_events WHERE event_type = 'ASSERTION_RECORDED' AND resource_id = ANY($1::uuid[])) AS audits,
                  (SELECT count(*)::int FROM problem_formulations WHERE case_id = $2) AS formulations`,
          [newAssertions.map((row) => row.id), ctx.caseId]
        );
        expect(counts).toEqual({ audits: 7, formulations: 1 });
        const replay = await write();
        expect(replay.statusCode, replay.body).toBe(200);
        expect(replay.json()).toEqual(writeResult!.json());
        expect(await snapshotReturnBusinessRows(adminPool)).toEqual(writerOnlyRows);
      } finally {
        await Promise.all([writerApp.close(), readerApp.close()]);
      }
    }
  } finally {
    await adminPool.end();
  }
}, 60_000);

it('supports multi-family 409, independent 012 unavailability, real HTTP PF dispute writer, and hard disable / re-enable concurrency', async () => {
  process.env['SESSION_SECRET'] = TEST_SESSION_SECRET;
  const app = await buildIntakeFixtureApp();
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
    expect((await app.inject({ method: 'GET', url: `${casePath}/return-summary`, headers: auth(manager.token) })).statusCode).toBe(401);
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

it('serializes real HTTP Consent revoke, PF dispute and PF replacement with return reads in both winner orders and across two clients', async () => {
  process.env['SESSION_SECRET'] = TEST_SESSION_SECRET;
  const app = await buildIntakeFixtureApp();
  const secondClient = await buildApp();
  await Promise.all([app.ready(), secondClient.ready()]);
  const adminPool = new pg.Pool({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
  try {
    for (const kind of ['CONSENT', 'DISPUTE', 'CORRECTION'] as const) {
      for (const readerFirst of [false, true]) {
        const ctx = await setupReturnScenario(app, `${kind}-${readerFirst}`, kind === 'CONSENT');
        let consentId: string | undefined;
        if (kind === 'CONSENT') {
          const request = await createConsentRequest(app, ctx.manager.token, ctx.label);
          expect(request.statusCode, request.body).toBe(201);
          const granted = await grantConsent(app, ctx.manager.token, ctx.label, request.json().requestId);
          expect(granted.statusCode, granted.body).toBe(201);
          consentId = granted.json().id as string;
          // This is an exact dependency fixture, not expanded child-processing authority.
          await adminPool.query(
            `UPDATE problem_formulations SET dependency_refs = dependency_refs || $2::jsonb WHERE id = $1`,
            [ctx.pfId, JSON.stringify([{ type: 'CONSENT', id: consentId, version: 1 }])]
          );
        }
        const before = await app.inject({
          method: 'GET', url: `${ctx.casePath}/return-summary`, headers: auth(ctx.manager.token),
        });
        expect(before.statusCode, before.body).toBe(200);
        expect(before.json().understanding.state).toBe('AVAILABLE');
        const formulation = (await app.inject({
          method: 'GET', url: `${ctx.casePath}/problem-formulations/current`, headers: auth(ctx.manager.token),
        })).json().current;
        const writer = async () => kind === 'CONSENT'
          ? revokeConsent(secondClient, ctx.manager.token, ctx.label, consentId!)
          : secondClient.inject({
              method: 'POST',
              url: `${ctx.casePath}/problem-formulations/${ctx.pfVersion}/${kind === 'DISPUTE' ? 'dispute' : 'corrections'}`,
              headers: {
                ...commandHeaders(ctx.manager.token, ctx.label),
                'if-match': `"case-v${ctx.caseVersion}"`,
              },
              payload: kind === 'DISPUTE'
                ? { note: 'Transport concurrency fixture: wording disputed' }
                : {
                    changes: {
                      primaryProblem: {
                        ...formulation.primaryProblem,
                        text: `${formulation.primaryProblem.text} [transport correction fixture]`,
                      },
                    },
                    note: 'Transport fixture only; not professional publication',
                  },
            });
        const result = await raceReturnReadWithWriter({
          app, adminPool, casePath: ctx.casePath, token: ctx.manager.token, readerFirst, label: kind,
          blockerSql: kind === 'CONSENT' && !readerFirst
            ? 'SELECT id FROM consent_records WHERE id = $1 FOR UPDATE'
            : 'SELECT id FROM problem_formulations WHERE id = $1 FOR UPDATE',
          blockerValues: [kind === 'CONSENT' && !readerFirst ? consentId : ctx.pfId],
          writer,
        });
        expect(result.write.statusCode, result.write.body).toBe(kind === 'CORRECTION' ? 201 : 200);
        expect(result.read.statusCode, result.read.body).toBe(200);
        const current = result.write.json().current;
        const afterUnderstanding = kind === 'CONSENT'
          ? { state: 'UNAVAILABLE' }
          : {
              state: 'AVAILABLE',
              value: {
                formulationId: current.id, formulationVersion: current.version,
                status: current.status, reviewState: current.reviewState,
              },
            };
        expect(result.read.json().understanding).toEqual(readerFirst ? before.json().understanding : afterUnderstanding);
        expect(result.read.json().scene).toEqual(before.json().scene);
        expect(result.read.json().case.version).toBe(
          readerFirst || kind === 'CONSENT' ? before.json().case.version : result.write.json().caseVersion
        );
        expect(result.read.json().actions).toEqual({ state: 'UNKNOWN' });
        expect(result.read.json().comparison).toEqual({ state: 'UNKNOWN' });
        expect(result.read.body).not.toContain('transport correction fixture');
        if (kind === 'CORRECTION') {
          expect(current.id).not.toBe(ctx.pfId);
          expect(current.version).toBe(ctx.pfVersion + 1);
          expect((await adminPool.query('SELECT status FROM problem_formulations WHERE id = $1', [ctx.pfId])).rows[0].status)
            .toBe('SUPERSEDED');
        }
        if (kind === 'CONSENT') {
          expect(result.write.json()).toMatchObject({ decision: 'REVOKED', version: 2 });
        }
        const rowsBeforeReads = await snapshotReturnBusinessRows(adminPool);
        for (const client of [app, secondClient]) {
          const after = await client.inject({
            method: 'GET', url: `${ctx.casePath}/return-summary`, headers: auth(ctx.manager.token),
          });
          expect(after.statusCode, after.body).toBe(200);
          expect(after.json().understanding).toEqual(afterUnderstanding);
          if (kind === 'CONSENT') expect(after.json().case.version).toBe(before.json().case.version);
        }
        expect(await snapshotReturnBusinessRows(adminPool)).toEqual(rowsBeforeReads);
      }
    }
  } finally {
    await Promise.all([app.close(), secondClient.close()]);
    await adminPool.end();
  }
}, 60_000);

it('serializes the real A2010 writer in both orders, preserves both published Scene lanes, and never treats reachable nodes as action authority', async () => {
  process.env['SESSION_SECRET'] = TEST_SESSION_SECRET;
  const app = await buildIntakeFixtureApp();
  await app.ready();
  const adminPool = new pg.Pool({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
  try {
    for (const readerFirst of [false, true]) {
      const ctx = await setupReturnScenario(app, `A2010-${readerFirst}`);
      let scene = (await app.inject({ method: 'GET', url: `${ctx.casePath}/scene`, headers: auth(ctx.manager.token) })).json();
      const advance = async (nodeCode: string, response: Record<string, unknown>) => {
        expect(scene.currentNode.nodeCode).toBe(nodeCode);
        const result = await app.inject({
          method: 'POST', url: `${ctx.casePath}/scene/nodes/${nodeCode}/responses`,
          headers: commandHeaders(ctx.manager.token, ctx.label),
          payload: {
            targetPersonId: ctx.targetPersonId, expectedCaseVersion: scene.caseVersion,
            expectedNodeRevision: scene.currentNode.revision, response,
          },
        });
        expect(result.statusCode, result.body).toBe(200);
        scene = result.json();
      };
      await advance('A2003', {
        expectedDuration: { state: 'KNOWN', minutesPerDay: 90, certainty: 'ESTIMATE' },
        reason: { state: 'KNOWN', text: 'Improve sleep.' },
        priorMethods: { state: 'UNKNOWN' }, observedEffect: { state: 'UNKNOWN' },
        difficulties: { state: 'UNKNOWN' },
      });
      await advance('A2004', { decision: 'YES' });
      await advance('A2005', { decision: 'WILLING' });
      await advance('A2007', { timeline: { reviewDate: '2026-12-15', cadence: 'weekly' } });
      expect(scene.currentNode.nodeCode).toBe('A2010');
      const before = (await app.inject({
        method: 'GET', url: `${ctx.casePath}/return-summary`, headers: auth(ctx.manager.token),
      })).json();
      const result = await raceReturnReadWithWriter({
        app, adminPool, casePath: ctx.casePath, token: ctx.manager.token, readerFirst, label: 'A2010',
        blockerSql: 'SELECT id FROM problem_formulations WHERE id = $1 FOR UPDATE', blockerValues: [ctx.pfId],
        writer: async () => app.inject({
          method: 'POST', url: `${ctx.casePath}/scene/nodes/A2010/responses`,
          headers: commandHeaders(ctx.manager.token, ctx.label),
          payload: {
            targetPersonId: ctx.targetPersonId, expectedCaseVersion: scene.caseVersion,
            expectedNodeRevision: scene.currentNode.revision, response: { action: 'GENERATE_SUMMARY' },
          },
        }),
      });
      expect(result.write.statusCode, result.write.body).toBe(200);
      expect(result.read.statusCode, result.read.body).toBe(200);
      const written = result.write.json();
      const afterScene = {
        state: 'AVAILABLE',
        value: {
          sceneCode: written.sceneCode, scenePackageVersion: written.scenePackageVersion,
          currentNodeCode: written.currentNode?.nodeCode ?? null,
          activeNodeCodes: written.activeNodes.map((node: { nodeCode: string }) => node.nodeCode),
        },
      };
      expect(result.read.json().scene).toEqual(readerFirst ? before.scene : afterScene);
      expect(result.read.json().understanding).toEqual(before.understanding);
      expect(result.read.json().case.version).toBe(readerFirst ? before.case.version : written.caseVersion);
      const rowsBeforeReads = await snapshotReturnBusinessRows(adminPool);
      const after = await app.inject({
        method: 'GET', url: `${ctx.casePath}/return-summary`, headers: auth(ctx.manager.token),
      });
      expect(after.statusCode, after.body).toBe(200);
      expect(after.json().scene).toEqual(afterScene);
      expect(after.json().scene.value.activeNodeCodes).toEqual(expect.arrayContaining(['A3000', 'A4001']));
      expect(after.json().actions).toEqual({ state: 'UNKNOWN' });
      expect(await snapshotReturnBusinessRows(adminPool)).toEqual(rowsBeforeReads);
    }
  } finally {
    await app.close();
    await adminPool.end();
  }
}, 60_000);

it('serializes the actual Evidence correction and conflict owners in both orders without hiding NEEDS_REVIEW or inventing current conclusions', async () => {
  process.env['SESSION_SECRET'] = TEST_SESSION_SECRET;
  const app = await buildIntakeFixtureApp();
  await app.ready();
  const adminPool = new pg.Pool({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
  const runtimePool = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
  try {
    for (const kind of ['CORRECTION', 'CONFLICT'] as const) {
      for (const readerFirst of [false, true]) {
        const ctx = await setupReturnScenario(app, `E-${kind[0]}-${readerFirst ? 'R' : 'W'}`);
        const rls = { accountId: ctx.manager.accountId, personId: ctx.manager.personId, familyId: ctx.familyId, purpose: 'FAMILY_MANAGEMENT' };
        const evidenceContext = {
          actorAccountId: ctx.manager.accountId, actorPersonId: ctx.manager.personId,
          familyId: ctx.familyId, caseId: ctx.caseId, purpose: 'FAMILY_MANAGEMENT' as const,
        };
        const sourceDraft = {
          subjectPersonId: ctx.manager.personId, sourceKind: 'SELF_STATEMENT' as const,
          sourcePersonId: ctx.manager.personId, occurredTimeState: 'UNKNOWN' as const,
          confirmationStatus: 'SOURCE_CONFIRMED' as const, content: 'R2 transport source-version fixture',
        };
        const source = await withRlsTransaction(runtimePool, rls, (tx) => recordStatement(tx, evidenceContext, sourceDraft));
        const peer = kind === 'CONFLICT'
          ? await withRlsTransaction(runtimePool, rls, (tx) => recordStatement(tx, evidenceContext, {
              ...sourceDraft, content: 'R2 independent transport source fixture',
            }))
          : null;
        await adminPool.query(
          `UPDATE problem_formulations
              SET evidence_refs = evidence_refs || $2::jsonb,
                  dependency_refs = dependency_refs || $3::jsonb
            WHERE id = $1`,
          [ctx.pfId, JSON.stringify([{ type: 'ASSERTION', id: source.id }]),
            JSON.stringify([{ type: 'EVIDENCE', evidence: { type: 'ASSERTION', id: source.id } }])]
        );
        const before = (await app.inject({
          method: 'GET', url: `${ctx.casePath}/return-summary`, headers: auth(ctx.manager.token),
        })).json();
        expect(before.understanding.value.reviewState).toBe('CURRENT');
        const result = await raceReturnReadWithWriter({
          app, adminPool, casePath: ctx.casePath, token: ctx.manager.token, readerFirst, label: `EVIDENCE_${kind}`,
          blockerSql: 'SELECT id FROM problem_formulations WHERE id = $1 FOR UPDATE', blockerValues: [ctx.pfId],
          writer: () => withRlsTransaction(runtimePool, rls, async (tx) => {
            if (kind === 'CORRECTION') {
              return recordStatement(tx, evidenceContext, { ...sourceDraft, supersedesId: source.id, content: 'R2 corrected transport source fixture' });
            }
            return assignConflictGroup(tx, evidenceContext, [
              { kind: 'ASSERTION', id: source.id }, { kind: 'ASSERTION', id: peer!.id },
            ]);
          }),
        });
        expect(result.read.statusCode, result.read.body).toBe(200);
        expect(result.read.json().understanding).toEqual({
          state: 'AVAILABLE',
          value: { ...before.understanding.value, reviewState: readerFirst ? 'CURRENT' : 'NEEDS_REVIEW' },
        });
        expect(result.read.json().scene).toEqual(before.scene);
        expect(result.read.json().actions).toEqual({ state: 'UNKNOWN' });
        expect(result.read.body).not.toContain(source.id);
        expect(result.read.body).not.toContain('transport source fixture');
        const persisted = (await adminPool.query('SELECT status, review_state FROM problem_formulations WHERE id = $1', [ctx.pfId])).rows[0];
        expect(persisted).toEqual({ status: 'CONFIRMED', review_state: 'NEEDS_REVIEW' });
        const rowsBeforeReads = await snapshotReturnBusinessRows(adminPool);
        const after = await app.inject({ method: 'GET', url: `${ctx.casePath}/return-summary`, headers: auth(ctx.manager.token) });
        expect(after.json().understanding.value.reviewState).toBe('NEEDS_REVIEW');
        expect(await snapshotReturnBusinessRows(adminPool)).toEqual(rowsBeforeReads);
      }
    }
  } finally {
    await Promise.all([app.close(), runtimePool.end(), adminPool.end()]);
  }
}, 60_000);

it('validates the strict return DTO while Case locks are held and rolls back malformed owner projections before COMMIT', async () => {
  process.env['SESSION_SECRET'] = TEST_SESSION_SECRET;
  const app = await buildIntakeFixtureApp();
  await app.ready();
  try {
    const label = randomUUID();
    const manager = await loginWithLabel(app, `crr-schema-${label}`);
    expect((await createFamily(app, manager.token, label)).statusCode).toBe(201);
    const created = await createCase(app, manager.token, label);
    expect(created.statusCode, created.body).toBe(201);

    // Fault injection is only a malformed transport projection, not source approval.
    let readClient: pg.PoolClient | undefined;
    const outcomes: string[] = [];
    const sceneSpy = vi.spyOn(sceneReadService, 'readAuthorizedSceneInTransaction').mockImplementation(async (tx) => {
      readClient = tx;
      return {
        state: 'AVAILABLE',
        sceneCode: 'DIGITAL_USE',
        scenePackageVersion: 'v1',
        currentNodeCode: '',
        activeNodeCodes: [],
      };
    });
    const originalQuery = pg.Client.prototype.query as (...args: unknown[]) => unknown;
    const querySpy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
      const sql = typeof args[0] === 'string' ? args[0].trim().toUpperCase() : '';
      if (this === readClient && (sql === 'COMMIT' || sql === 'ROLLBACK')) outcomes.push(sql);
      return originalQuery.apply(this, args);
    });
    try {
      const response = await app.inject({
        method: 'GET',
        url: `/api/v1/cases/${created.json().id}/return-summary`,
        headers: auth(manager.token),
      });
      expect(response.statusCode, response.body).toBe(500);
      expect(response.json()).toEqual({ code: 'INTERNAL_ERROR', message: 'An internal error occurred' });
      expect(readClient).toBeDefined();
      expect(outcomes).toEqual(['ROLLBACK']);
    } finally {
      querySpy.mockRestore();
      sceneSpy.mockRestore();
    }
  } finally {
    await app.close();
  }
});

it('rejects session and source expiry during response serialization before releasing any 200 bytes', async () => {
  process.env['SESSION_SECRET'] = TEST_SESSION_SECRET;
  const app = await buildIntakeFixtureApp();
  await app.ready();
  const adminPool = new pg.Pool({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
  try {
    const ctx = await setupReturnScenario(app, 'serialize-expiry');
    const { rows: [clock] } = await adminPool.query<{ sec: number }>('SELECT floor(extract(epoch FROM clock_timestamp()))::int AS sec');
    const { rows: [observation] } = await adminPool.query<{ id: string }>(
      `INSERT INTO observations
        (family_id, case_id, subject_person_id, source_kind, source_person_id,
         occurred_time_state, valid_until, confirmation_status, observation_code,
         value_state, value_type, value_text)
       VALUES ($1, $2, $3, 'SELF_STATEMENT', $3, 'UNKNOWN', to_timestamp($4),
         'SOURCE_CONFIRMED', 'crr_serialization_expiry', 'KNOWN', 'TEXT', 'transport fixture')
       RETURNING id`,
      [ctx.familyId, ctx.caseId, ctx.manager.personId, clock!.sec + 60]
    );
    await adminPool.query(
      'UPDATE problem_formulations SET evidence_refs = evidence_refs || $2::jsonb WHERE id = $1',
      [ctx.pfId, JSON.stringify([{ type: 'OBSERVATION', id: observation!.id }])]
    );
    const rowsBeforeReads = await snapshotReturnBusinessRows(adminPool);
    for (const kind of ['SESSION', 'SOURCE'] as const) {
      const deadline = kind === 'SESSION' ? clock!.sec + 10 : clock!.sec + 60;
      const token = signToken({ accountId: ctx.manager.accountId, epoch: 0, exp: kind === 'SESSION' ? deadline : clock!.sec + 600 }, TEST_SESSION_SECRET);
      let serialized = false;
      let committed = false;
      let readClient: pg.PoolClient | undefined;
      const originalSceneRead = sceneReadService.readAuthorizedSceneInTransaction;
      const sceneSpy = vi.spyOn(sceneReadService, 'readAuthorizedSceneInTransaction').mockImplementation(async (tx, input) => {
        readClient = tx;
        return originalSceneRead(tx, input);
      });
      const originalQuery = pg.Client.prototype.query as (...args: unknown[]) => unknown;
      const commitSpy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
        const sql = typeof args[0] === 'string' ? args[0].trim().toUpperCase() : '';
        const result = originalQuery.apply(this, args);
        if (this === readClient && sql === 'COMMIT') {
          return Promise.resolve(result).then((value) => { committed = true; return value; });
        }
        return result;
      });
      const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => (serialized ? deadline : clock!.sec + 1) * 1000);
      const originalStringify = JSON.stringify;
      const serializerSpy = vi.spyOn(JSON, 'stringify').mockImplementation((...args) => {
        const result = originalStringify(...args);
        const data = args[0] as { case?: { id?: string } } | null;
        if (committed && data?.case?.id === ctx.caseId) serialized = true;
        return result;
      });
      try {
        const response = await app.inject({ method: 'GET', url: `${ctx.casePath}/return-summary`, headers: auth(token) });
        expect(committed).toBe(true);
        expect(serialized).toBe(true);
        expect(response.statusCode, response.body).toBe(kind === 'SESSION' ? 401 : 409);
        expect(response.json().code).toBe(kind === 'SESSION' ? 'UNAUTHENTICATED' : 'CASE_PHASE_CONFLICT');
      } finally {
        serializerSpy.mockRestore();
        nowSpy.mockRestore();
        commitSpy.mockRestore();
        sceneSpy.mockRestore();
      }
    }
    expect(await snapshotReturnBusinessRows(adminPool)).toEqual(rowsBeforeReads);
  } finally {
    await Promise.all([app.close(), adminPool.end()]);
  }
});

it('preserves Case states and zero business writes for two HTTP clients and superseded sessions, and fails closed on COMMIT faults', async () => {
  process.env['SESSION_SECRET'] = TEST_SESSION_SECRET;
  const app = await buildIntakeFixtureApp();
  const secondClient = await buildApp();
  await Promise.all([app.ready(), secondClient.ready()]);
  const adminPool = new pg.Pool({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
  const runtimePool = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
  try {
    const label = randomUUID();
    const code = `t_crr-two-clients-${label}`;
    const manager = await login(app, code);
    expect((await createFamily(app, manager.token, label)).statusCode).toBe(201);
    const primary = await createCase(app, manager.token, label);
    expect(primary.statusCode, primary.body).toBe(201);
    const primaryCase = primary.json();
    const otherSession = await login(secondClient, code);
    expect(otherSession.accountId).toBe(manager.accountId);
    expect(otherSession.personId).toBe(manager.personId);
    const currentToken = otherSession.token;
    const superseded = await app.inject({
      method: 'GET', url: `/api/v1/cases/${primaryCase.id}/return-summary`, headers: auth(manager.token),
    });
    expect(superseded.statusCode).toBe(401);
    const cases = [primaryCase];
    for (const status of ['WAITING', 'LOST_CONTACT', 'CLOSED']) {
      const created = await createCase(app, currentToken, `state-${label}`);
      expect(created.statusCode, created.body).toBe(201);
      // Transport state fixtures only: not acceptance of any status-changing command.
      const seedState = 'UPDATE cases SET status = $2, phase = $3 WHERE id = $1';
      if (status === 'CLOSED') {
        await updateHistoricalClosedCase(adminPool, seedState, [created.json().id, status, 'CLOSED']);
      } else {
        await adminPool.query(seedState, [created.json().id, status, 'INTAKE']);
      }
      const legacy = await app.inject({ method: 'GET', url: `/api/v1/cases/${created.json().id}`, headers: auth(currentToken) });
      expect(legacy.statusCode, legacy.body).toBe(200);
      expect(legacy.json().status).toBe(status);
      cases.push(legacy.json());
    }
    // Exercise the real Safety owner with a controlled synthetic precheck;
    // this does not claim a professional Safety rule has been published.
    const identity = { policyRef: 'policy.t907', policyVersion: '1', ruleRef: 'rule.t907', ruleVersion: '1' };
    const decision = runSafetyPrecheck({
      case: { caseId: primaryCase.id, status: 'OPEN', version: primaryCase.version },
      trustedPolicyIdentity: identity,
      approvedEvaluation: {
        outcome: 'HOLD_REQUIRED', ...identity, riskCategoryRef: 'CATEGORY_T907',
        evidenceRefs: [{ kind: 'EVIDENCE', ref: 'ref-t907' }],
      },
    });
    const held = await enterSafetyHold(runtimePool, {
      accountId: manager.accountId, personId: manager.personId, caseId: primaryCase.id,
      expectedCaseVersion: primaryCase.version, idempotencyKey: `crr-hold-${label}`,
      decision, trustedPolicyIdentity: identity,
    });
    expect(held.status).toBe(200);
    const heldBody = held.body as { riskEventId: string; version: number };
    const heldLegacy = await app.inject({ method: 'GET', url: `/api/v1/cases/${primaryCase.id}`, headers: auth(currentToken) });
    expect(heldLegacy.statusCode, heldLegacy.body).toBe(200);
    expect(heldLegacy.json()).toMatchObject({ status: 'SAFETY_HOLD', version: heldBody.version });
    cases[0] = heldLegacy.json();
    const rowsBeforeReads = await snapshotReturnBusinessRows(adminPool);
    for (const client of [app, secondClient]) {
      for (const expected of cases) {
        const response = await client.inject({
          method: 'GET', url: `/api/v1/cases/${expected.id}/return-summary`, headers: auth(currentToken),
        });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json().case).toEqual(expected);
        expect(response.json().safety).toEqual({ state: 'UNAVAILABLE' });
        expect(response.json().support).toEqual({ state: 'UNAVAILABLE' });
        expect(response.json().actions).toEqual({ state: 'UNKNOWN' });
        expect(response.json().comparison).toEqual({ state: 'UNKNOWN' });
        for (const privateValue of [heldBody.riskEventId, 'CATEGORY_T907', 'ref-t907']) {
          expect(response.body).not.toContain(privateValue);
        }
      }
    }
    expect(await snapshotReturnBusinessRows(adminPool)).toEqual(rowsBeforeReads);

    const originalSceneRead = sceneReadService.readAuthorizedSceneInTransaction;
    let readClient: pg.PoolClient | undefined;
    const sceneSpy = vi.spyOn(sceneReadService, 'readAuthorizedSceneInTransaction').mockImplementation(async (tx, input) => {
      readClient = tx;
      return originalSceneRead(tx, input);
    });
    const originalQuery = pg.Client.prototype.query as (...args: unknown[]) => unknown;
    const outcomes: string[] = [];
    const querySpy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
      const sql = typeof args[0] === 'string' ? args[0].trim().toUpperCase() : '';
      if (this === readClient && sql === 'COMMIT') {
        outcomes.push('COMMIT_FAILURE');
        return Promise.reject(Object.assign(new Error('commit connection failure fixture'), { code: '08006' }));
      }
      if (this === readClient && sql === 'ROLLBACK') outcomes.push('ROLLBACK');
      return originalQuery.apply(this, args);
    });
    try {
      const failure = await secondClient.inject({
        method: 'GET', url: `/api/v1/cases/${primaryCase.id}/return-summary`, headers: auth(otherSession.token),
      });
      expect(failure.statusCode, failure.body).toBe(500);
      expect(failure.json()).toEqual({ code: 'INTERNAL_ERROR', message: 'An internal error occurred' });
      expect(outcomes).toEqual(['COMMIT_FAILURE', 'ROLLBACK']);
      expect(await snapshotReturnBusinessRows(adminPool)).toEqual(rowsBeforeReads);
    } finally {
      querySpy.mockRestore();
      sceneSpy.mockRestore();
    }
  } finally {
    await Promise.all([app.close(), secondClient.close(), runtimePool.end(), adminPool.end()]);
  }
});

it('enforces real DB 55P03 retry & exhaustion 500, post-commit exp (401) & non-protected valid_until (409) short-circuit, and lock-wait releaseAt sampling', async () => {
  process.env['SESSION_SECRET'] = TEST_SESSION_SECRET;
  const app = await buildIntakeFixtureApp();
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
