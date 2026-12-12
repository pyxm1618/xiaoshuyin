import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { enterSafetyHold } from '../../apps/server/api/src/safety/enter-safety-hold.js';
import { resolveRisk } from '../../apps/server/api/src/safety/resolve-risk.js';
import { runSafetyPrecheck } from '@xiaoshuyin/domain';
import { auth, commandHeaders, login, revokeConsent } from '../setup/api.js';
import { registerCaregiverReviewCompleteFixture } from '../support/caregiver-review-complete-fixture.js';

describe('T007 same Review waits for the caregiver’s own observation over TCP', () => {
  const fixture = registerCaregiverReviewCompleteFixture();
  const { activeFixture, completeBody, effects, headers, mutate, open, request } = fixture;

  it('W1/W2 records a real self observation, then confirms resuming the same Review v1', async () => {
    const f = await activeFixture();
    const taskRead = await request({ url: `/api/v1/cases/${f.caseId}/tasks?planVersionId=${f.plan.id}`, headers: auth(f.manager.token) });
    expect(taskRead.statusCode, taskRead.body).toBe(200);
    const task = taskRead.json().items[0];
    const checkin = await request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/checkins`,
      headers: headers(f), payload: { clientSubmissionId: randomUUID(), planVersionId: f.plan.id, taskId: task.id,
        executionState: 'PARTIAL', barriers: [], observedChanges: [], newConcerns: [], sourceRefs: [] } });
    expect(checkin.statusCode, checkin.body).toBe(201);
    const { review } = await open(f);
    const view = 'WAIT_FOR_OWN_OBSERVATION';
    const reentry = () => request({ url: `/api/v1/cases/${f.caseId}/reviews?view=${view}`, headers: auth(f.manager.token) });
    const before = await effects(f);
    const candidate = await reentry();
    expect(candidate.statusCode, candidate.body).toBe(200);
    expect(candidate.json()).toMatchObject({ state: 'AVAILABLE', target: { operation: 'WAIT' } });
    const reason = '本人先观察一次晚间回应，再回来复盘。';
    const waiting = await mutate(f, { operation: 'WAIT', planVersionId: f.plan.id, review: { id: review.id, version: 1 },
      taskId: task.id, checkinId: checkin.json().id, reason }, headers(f, review.caseVersion));
    expect(waiting.statusCode, waiting.body).toBe(200);
    const wait = waiting.json();
    expect(wait).toMatchObject({ operation: 'WAIT', nextAction: 'WAIT', taskId: task.id, checkinId: checkin.json().id,
      review: { id: review.id, version: 1 }, observationMethod: task.observationMethod, reason });
    const waitingFacts = await effects(f);
    expect(waitingFacts.kase).toMatchObject({ status: 'WAITING', phase: 'REVIEW', version: wait.caseVersion });
    for (const key of ['reviews', 'plans', 'tasks', 'schedules', 'jobs']) expect(waitingFacts[key]).toEqual(before[key]);

    const signedOut = await request({ method: 'POST', url: '/api/v1/auth/logout', headers: auth(f.manager.token) });
    expect(signedOut.statusCode, signedOut.body).toBe(204);
    f.manager = await login(fixture.api, f.signInCode);
    const reopened = await reentry();
    expect(reopened.statusCode, reopened.body).toBe(200);
    expect(reopened.headers.etag).toBe(`"case-v${wait.caseVersion}"`);
    expect(reopened.headers['cache-control']).toBe('no-store');
    expect(reopened.json()).toMatchObject({ view, state: 'AVAILABLE', target: { operation: 'REPORT_WAIT_OBSERVATION' },
      history: [{ wait, report: { state: 'NOT_REPORTED' }, resume: null }] });

    const missing = await mutate(f, { operation: 'RESUME_AFTER_INFORMATION', waitId: wait.waitId, reportId: randomUUID() },
      headers(f, wait.caseVersion));
    expect(missing.statusCode, missing.body).toBe(409);
    const observation = '本人昨日在孩子回来时等了片刻才开口。';
    const reported = await mutate(f, { operation: 'REPORT_WAIT_OBSERVATION', waitId: wait.waitId,
      answer: { state: 'OBSERVED_CHANGE', statement: observation } }, headers(f, wait.caseVersion));
    expect(reported.statusCode, reported.body).toBe(200);
    const report = reported.json();
    expect(report).toMatchObject({ operation: 'REPORT_WAIT_OBSERVATION', waitId: wait.waitId,
      result: { state: 'OBSERVED_CHANGE', statement: observation, sourceRef: { type: 'ASSERTION', id: expect.any(String) } } });
    expect((await effects(f)).kase).toMatchObject({ status: 'WAITING', phase: 'REVIEW', version: report.caseVersion });
    expect((await reentry()).json()).toMatchObject({ target: { operation: 'RESUME_AFTER_INFORMATION', reportId: report.reportId } });
    const resumed = await mutate(f, { operation: 'RESUME_AFTER_INFORMATION', waitId: wait.waitId, reportId: report.reportId },
      headers(f, report.caseVersion));
    expect(resumed.statusCode, resumed.body).toBe(200);
    expect(resumed.json()).toMatchObject({ planVersionId: f.plan.id, review: { id: review.id, version: 1 }, reportId: report.reportId });
    const after = await effects(f);
    expect(after.kase).toMatchObject({ status: 'OPEN', phase: 'REVIEW', version: resumed.json().caseVersion });
    for (const key of ['reviews', 'plans', 'tasks', 'schedules', 'jobs']) expect(after[key]).toEqual(before[key]);
    const reevaluated = await mutate(f, { ...completeBody(f, review, 'CONTINUE'), sourceRefs: [report.result.sourceRef] },
      { ...commandHeaders(f.manager.token), 'if-match': resumed.headers.etag });
    expect(reevaluated.statusCode, reevaluated.body).toBe(200);
    expect(reevaluated.json()).toMatchObject({ id: review.id, version: 2 });
  });
  async function waitingFixture(withGoalConsent = false) {
    const f = await activeFixture(false, false, undefined, withGoalConsent);
    const tasks = await request({ url: `/api/v1/cases/${f.caseId}/tasks?planVersionId=${f.plan.id}`, headers: auth(f.manager.token) });
    expect(tasks.statusCode, tasks.body).toBe(200);
    const taskId = tasks.json().items[0].id;
    const checkin = await request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/checkins`, headers: headers(f),
      payload: { clientSubmissionId: randomUUID(), planVersionId: f.plan.id, taskId,
        executionState: 'COMPLETED', barriers: [], observedChanges: [], newConcerns: [], sourceRefs: [] } });
    expect(checkin.statusCode, checkin.body).toBe(201);
    const { review } = await open(f);
    const response = await mutate(f, { operation: 'WAIT', planVersionId: f.plan.id, review: { id: review.id, version: 1 },
      taskId, checkinId: checkin.json().id, reason: '先确认本人是否实际观察到变化。' }, headers(f, review.caseVersion));
    expect(response.statusCode, response.body).toBe(200);
    return { f, review, wait: response.json() };
  }

  it.each(['NO_CHANGE', 'UNKNOWN', 'NOT_OBSERVED'] as const)('W2 settles an explicit %s without fabricating evidence', async state => {
    const { f, wait } = await waitingFixture();
    const before = await fixture.independentEffects(f);
    const body = { operation: 'REPORT_WAIT_OBSERVATION', waitId: wait.waitId, answer: { state } };
    const reportHeaders = headers(f, wait.caseVersion);
    const report = await mutate(f, body, reportHeaders);
    expect(report.statusCode, report.body).toBe(200);
    expect(report.json().result).toEqual({ state });
    expect((await mutate(f, body, reportHeaders)).json()).toEqual(report.json());
    const mismatch = await mutate(f, { ...body, answer: { state: 'UNKNOWN', statement: '另一个请求' } }, reportHeaders);
    expect(mismatch.statusCode, mismatch.body).toBe(409);
    expect(mismatch.json().code).toBe('IDEMPOTENCY_CONFLICT');
    expect(await fixture.independentEffects(f)).toEqual(before);
  });

  it('W3 rolls back a tentative OPEN invisible to another connection when protection fails late', async () => {
    const { f, wait, review } = await waitingFixture();
    const report = await mutate(f, { operation: 'REPORT_WAIT_OBSERVATION', waitId: wait.waitId,
      answer: { state: 'UNKNOWN' } }, headers(f, wait.caseVersion));
    expect(report.statusCode, report.body).toBe(200);
    const current = report.json();
    const body = { operation: 'RESUME_AFTER_INFORMATION', waitId: wait.waitId, reportId: current.reportId };
    const firstHeaders = headers(f, current.caseVersion);
    const before = await effects(f);
    const independentBefore = await fixture.independentEffects(f);
    let lateChecks = 0;
    f.authority.beforeProtection = async tx => {
      const { rows: [inside] } = await tx.query('SELECT status,phase,version FROM cases WHERE id=$1', [f.caseId]);
      expect(inside).toEqual({ status: 'OPEN', phase: 'REVIEW', version: current.caseVersion + 1 });
      expect((await effects(f)).kase).toEqual(before.kase);
      lateChecks += 1;
    };
    f.authority.protectiveState = 'BLOCK';
    const rejected = await mutate(f, body, firstHeaders);
    expect(rejected.statusCode, rejected.body).toBe(409);
    expect(rejected.json().code).toBe('REVIEW_EVIDENCE_BLOCKED');
    expect(lateChecks).toBeGreaterThan(0);
    expect(await effects(f)).toEqual(before);
    expect(await fixture.independentEffects(f)).toEqual(independentBefore);
    delete f.authority.beforeProtection;
    f.authority.protectiveState = 'PASS';
    const raced = await Promise.all([mutate(f, body, firstHeaders), mutate(f, body, headers(f, current.caseVersion))]);
    expect(raced.map(result => result.statusCode).sort()).toEqual([200, 409]);
    const resumed = raced.find(result => result.statusCode === 200)!.json();
    expect(resumed).toMatchObject({ caseVersion: current.caseVersion + 1, review: { id: review.id, version: 1 } });
    const after = await effects(f);
    expect(after.reviews).toEqual(before.reviews);
    expect(after.schedules).toEqual(before.schedules);
    expect(after.jobs).toEqual(before.jobs);
  });
  it('W3 denies another household, stale intent and an observation after source Consent is revoked', async () => {
    const { f, wait } = await waitingFixture(true);
    const outsider = await activeFixture();
    const body = { operation: 'REPORT_WAIT_OBSERVATION', waitId: wait.waitId,
      answer: { state: 'OBSERVED_CHANGE', statement: '这条陈述因来源权限已失效而不会保存。' } };
    const denied = await mutate(f, body, { ...headers(f, wait.caseVersion), ...auth(outsider.manager.token) });
    expect(denied.statusCode, denied.body).toBe(404);
    const stale = await mutate(f, body, headers(f, wait.caseVersion - 1));
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json().code).toBe('STALE_CASE_VERSION');
    expect(f.consentId).toBeDefined();
    const revoked = await revokeConsent(fixture.api, f.manager.token, randomUUID(), f.consentId!);
    expect(revoked.statusCode, revoked.body).toBe(200);
    const before = await effects(f);
    const evidence = await fixture.independentEffects(f);
    const result = await mutate(f, body, headers(f, before.kase.version));
    expect(result.statusCode, result.body).toBe(404);
    const history = await request({ url: `/api/v1/cases/${f.caseId}/reviews?view=WAIT_FOR_OWN_OBSERVATION`, headers: auth(f.manager.token) });
    expect(history.statusCode, history.body).toBe(200);
    expect(history.json()).toEqual({ view: 'WAIT_FOR_OWN_OBSERVATION', state: 'UNAVAILABLE' });
    expect(await fixture.independentEffects(f)).toEqual(evidence);
    expect(await effects(f)).toEqual(before);
  });

  it('W3 rolls back the actual Assertion and Case change if the report receipt cannot settle', async () => {
    const { f, wait } = await waitingFixture();
    const body = { operation: 'REPORT_WAIT_OBSERVATION', waitId: wait.waitId,
      answer: { state: 'OBSERVED_CHANGE', statement: '本次陈述在回执失败时不能留下半条。' } };
    const reportHeaders = headers(f, wait.caseVersion);
    const before = await effects(f);
    const evidence = await fixture.independentEffects(f);
    const fault = `t007_wait_fault_${randomUUID().replaceAll('-', '')}`;
    await fixture.admin.query(`CREATE FUNCTION app.${fault}() RETURNS trigger LANGUAGE plpgsql AS $test$
      BEGIN IF NEW.actor_account_id='${f.manager.accountId}'::uuid AND NEW.command_type='CASE_REPORT_WAIT_OBSERVATION'
        THEN RAISE EXCEPTION 'TEST_ONLY Review wait receipt fault'; END IF; RETURN NEW; END $test$;
      CREATE TRIGGER ${fault} BEFORE INSERT ON idempotency_keys FOR EACH ROW EXECUTE FUNCTION app.${fault}()`);
    try {
      const failed = await mutate(f, body, reportHeaders);
      expect(failed.statusCode, failed.body).toBe(500);
      expect(await fixture.independentEffects(f)).toEqual(evidence);
      expect(await effects(f)).toEqual(before);
    } finally {
      await fixture.admin.query(`DROP TRIGGER ${fault} ON idempotency_keys; DROP FUNCTION app.${fault}()`);
    }
    const retried = await mutate(f, body, reportHeaders);
    expect(retried.statusCode, retried.body).toBe(200);
    expect(retried.json().result).toMatchObject({ state: 'OBSERVED_CHANGE', statement: body.answer.statement });
  });

  it('W3 rejects settlement when the report Assertion changes after its first validation', async () => {
    const { f, wait } = await waitingFixture();
    const body = { operation: 'REPORT_WAIT_OBSERVATION', waitId: wait.waitId,
      answer: { state: 'OBSERVED_CHANGE', statement: '本人如实记录最初看到的变化。' } };
    const reportHeaders = headers(f, wait.caseVersion);
    const before = await effects(f);
    const evidence = await fixture.independentEffects(f);
    const fault = `t007_wait_source_${randomUUID().replaceAll('-', '')}`;
    await fixture.admin.query(`CREATE FUNCTION app.${fault}() RETURNS trigger LANGUAGE plpgsql
      SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $test$
      BEGIN
        IF NEW.actor_account_id='${f.manager.accountId}'::uuid AND NEW.command_type='CASE_REPORT_WAIT_OBSERVATION' THEN
          UPDATE public.assertions SET content='TEST_ONLY: late mismatch'
          WHERE id=(NEW.response_body->'result'->'sourceRef'->>'id')::uuid AND case_id='${f.caseId}'::uuid
            AND source_person_id='${f.manager.personId}'::uuid AND xmin=pg_current_xact_id()::xid;
          IF NOT FOUND THEN RAISE EXCEPTION 'TEST_ONLY: fault did not reach the report Assertion'; END IF;
        END IF;
        RETURN NEW;
      END $test$;
      CREATE TRIGGER ${fault} BEFORE INSERT ON idempotency_keys FOR EACH ROW EXECUTE FUNCTION app.${fault}()`);
    try {
      const failed = await mutate(f, body, reportHeaders);
      expect(failed.statusCode, failed.body).toBe(409);
      expect(failed.json().code).toBe('REVIEW_EVIDENCE_UNVERIFIED');
      expect(await fixture.independentEffects(f)).toEqual(evidence);
      expect(await effects(f)).toEqual(before);
    } finally {
      await fixture.admin.query(`DROP TRIGGER ${fault} ON idempotency_keys; DROP FUNCTION app.${fault}()`);
    }

    const corrected = await mutate(f, body, reportHeaders);
    expect(corrected.statusCode, corrected.body).toBe(200);
    const receipt = corrected.json();
    expect(receipt.result).toEqual({ ...body.answer, sourceRef: { type: 'ASSERTION', id: expect.any(String) } });
    const committedEvidence = await fixture.independentEffects(f);
    const committed = await effects(f);
    expect(committedEvidence.assertions).toHaveLength(evidence.assertions.length + 1);
    expect(committedEvidence.assertions).toContainEqual(expect.objectContaining({
      id: receipt.result.sourceRef.id, content: body.answer.statement,
      source_person_id: f.manager.personId, subject_person_id: f.manager.personId,
    }));
    const replay = await mutate(f, body, reportHeaders);
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toEqual(receipt);
    expect(await fixture.independentEffects(f)).toEqual(committedEvidence);
    expect(await effects(f)).toEqual(committed);
  });

  it('W3 keeps ordinary wait as history after genuine Safety Hold and resolution to WAITING', async () => {
    const { f, wait } = await waitingFixture();
    const reported = await mutate(f, { operation: 'REPORT_WAIT_OBSERVATION', waitId: wait.waitId,
      answer: { state: 'UNKNOWN' } }, headers(f, wait.caseVersion));
    expect(reported.statusCode, reported.body).toBe(200);
    const report = reported.json();
    const identity = { policyRef: 'TEST_ONLY:T007-WAIT', policyVersion: '1', ruleRef: 'TEST_ONLY:wait-hold', ruleVersion: '1' };
    await enterSafetyHold(fixture.pool, { accountId: f.manager.accountId, personId: f.manager.personId,
      caseId: f.caseId, expectedCaseVersion: report.caseVersion, idempotencyKey: randomUUID(), trustedPolicyIdentity: identity,
      decision: runSafetyPrecheck({ case: { caseId: f.caseId, status: 'WAITING', version: report.caseVersion },
        trustedPolicyIdentity: identity, approvedEvaluation: { ...identity, outcome: 'HOLD_REQUIRED',
          riskCategoryRef: 'TEST_ONLY:wait-safety', evidenceRefs: [{ kind: 'EVIDENCE', ref: f.messageId }] } }) });
    const held = await effects(f);
    expect(held.kase).toMatchObject({ status: 'SAFETY_HOLD', phase: 'REVIEW' });
    const resumeBody = { operation: 'RESUME_AFTER_INFORMATION', waitId: wait.waitId, reportId: report.reportId };
    const blocked = await mutate(f, resumeBody, headers(f, held.kase.version));
    expect(blocked.statusCode, blocked.body).toBe(409);
    expect(blocked.json().code).toBe('SAFETY_HOLD_BLOCKED');

    const staff = await login(fixture.api, randomUUID());
    const { rows: [grant] } = await fixture.admin.query(`INSERT INTO staff_assignments
      (account_id,person_id,capability,scope_type,granted_by_account_id,valid_from,valid_until)
      VALUES($1,$2,'SAFETY_RESOLVE','GLOBAL',$3,now()-interval '1 minute',now()+interval '1 hour') RETURNING id`,
    [staff.accountId, staff.personId, f.manager.accountId]);
    await fixture.admin.query(`INSERT INTO staff_assignments
      (account_id,person_id,capability,scope_type,family_id,case_id,capability_grant_id,granted_by_account_id,valid_from,valid_until)
      VALUES($1,$2,'SAFETY_RESOLVE','CASE',$3,$4,$5,$6,now()-interval '1 minute',now()+interval '1 hour')`,
    [staff.accountId, staff.personId, f.familyId, f.caseId, grant.id, f.manager.accountId]);
    const resolved = await resolveRisk(fixture.pool, { accountId: staff.accountId, personId: staff.personId,
      caseId: f.caseId, expectedCaseVersion: held.kase.version, idempotencyKey: randomUUID(), trustedPolicyIdentity: identity,
      reviewEvidenceRefs: [{ kind: 'MESSAGE', ref: f.messageId }] });
    expect(resolved.status).toBe(200);
    const after = await effects(f);
    expect(after.kase).toMatchObject({ status: 'WAITING', phase: 'REVIEW' });
    const history = await request({ url: `/api/v1/cases/${f.caseId}/reviews?view=WAIT_FOR_OWN_OBSERVATION`, headers: auth(f.manager.token) });
    expect(history.statusCode, history.body).toBe(200);
    expect(history.json()).toMatchObject({ state: 'AVAILABLE', target: null,
      history: [{ wait, report: { state: 'REPORTED', receipt: report }, resume: null }] });
    const ordinary = await mutate(f, resumeBody, headers(f, after.kase.version));
    expect(ordinary.statusCode, ordinary.body).toBe(409);
    expect(await effects(f)).toEqual(after);
  });
});
