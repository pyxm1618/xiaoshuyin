import { registerCaregiverReviewCompleteFixture, type ActiveFixture } from '../support/caregiver-review-complete-fixture.js';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { enterSafetyHold } from '../../apps/server/api/src/safety/enter-safety-hold.js';
import { runSafetyPrecheck, type ApprovedPolicyIdentity } from '@xiaoshuyin/domain';
import { signToken } from '../../apps/server/api/src/auth/session-token.js';
import { auth, commandHeaders, login, revokeConsent } from '../setup/api.js';
import { createCase } from '../setup/participation.js';

describe('T007 current confirmed caregiver return over TCP', () => {
  const fixture = registerCaregiverReviewCompleteFixture();
  const { activeFixture, open, mutate, headers, completeBody, effects, followups, request } = fixture;

  const view = 'CURRENT_CONFIRMED_RETURN';
  const unavailable = { view, state: 'UNAVAILABLE' };
  const reviewEntryView = 'CURRENT_CONFIRMED_RETURN_REVIEW_ENTRY';
  const noReviewEntry = { view: reviewEntryView, state: 'UNAVAILABLE' };
  const url = (caseId: string, query = `?view=${view}`) => `/api/v1/cases/${caseId}/followups${query}`;

  async function expectRead(f: ActiveFixture, body: { state?: string; [field: string]: unknown }, status = 200, token = f.manager.token, caseId = f.caseId) {
    const before = await effects(f);
    const independentBefore = await fixture.independentEffects(f);
    const current = await request({ url: url(caseId), headers: auth(token) });
    expect(current.statusCode, current.body).toBe(status);
    expect(current.json()).toEqual(body);
    const reviewEntry = await request({ url: url(caseId, `?view=${reviewEntryView}`), headers: auth(token) });
    expect(reviewEntry.statusCode, reviewEntry.body).toBe(status);
    expect(reviewEntry.json()).toEqual(status !== 200 ? body : body.state === 'SCHEDULED'
      ? { ...body, view: reviewEntryView, planVersionId: f.plan.id }
      : noReviewEntry);
    if (status === 200) {
      expect(reviewEntry.headers.etag).toBe(current.headers.etag);
      expect(reviewEntry.headers['cache-control']).toBe('no-store');
      expect(current.headers.etag).toBe(`"case-v${before.kase.version}"`);
      expect(current.headers['cache-control']).toBe('no-store');
    }
    expect(await effects(f)).toEqual(before);
    expect(await fixture.independentEffects(f)).toEqual(independentBefore);
  }

  async function continueReview(f: ActiveFixture, caseVersion = f.plan.caseVersion, fraction = '106456',
    timezone = 'America/New_York') {
    const { review } = await open(f, caseVersion);
    const utc = new Date(Date.now() + 9 * 86400000).toISOString().replace(/\.\d{3}Z$/, `.${fraction}Z`);
    const dueAt = Temporal.Instant.from(utc).toZonedDateTimeISO(timezone).toString({ timeZoneName: 'never' });
    const result = await mutate(f, { ...completeBody(f, review, 'CONTINUE'), nextReview: { dueAt, timezone } },
      headers(f, review.caseVersion));
    expect(result.statusCode, result.body).toBe(200);
    return { caseVersion: result.json().caseVersion as number, review,
      arrangement: { view, state: 'SCHEDULED', dueAt: utc, timezone, trackingMode: 'USER_INITIATED_RETURN' } };
  }

  it('NR1 reads an exact confirmed return from a fresh session with only the Case ID', async () => {
    const f = await activeFixture();
    const original = await open(f);
    const timezone = 'America/New_York';
    const utc = new Date(Date.now() + 9 * 86400000).toISOString().replace(/\.\d{3}Z$/, '.106456Z');
    const dueAt = Temporal.Instant.from(utc).toZonedDateTimeISO(timezone).toString({ timeZoneName: 'never' });
    const completed = await mutate(f, {
      ...completeBody(f, original.review, 'CONTINUE'), nextReview: { dueAt, timezone },
    }, headers(f, original.review.caseVersion));
    expect(completed.statusCode, completed.body).toBe(200);
    expect(completed.json().planSnapshot.reviewAt).not.toBe(utc);
    const previousToken = f.manager.token;
    f.manager = await login(fixture.api, f.signInCode);
    expect(f.manager.token).not.toBe(previousToken);
    const before = await effects(f);
    const history = await followups(f);
    expect(history.statusCode, history.body).toBe(200);
    expect(history.json().items.at(-1)).toMatchObject({ status: 'SCHEDULED', reviewAt: utc });
    const current = await request({ url: `/api/v1/cases/${f.caseId}/followups?view=CURRENT_CONFIRMED_RETURN`,
      headers: auth(f.manager.token) });
    expect(current.statusCode, current.body).toBe(200);
    expect(current.json()).toEqual({ view: 'CURRENT_CONFIRMED_RETURN', state: 'SCHEDULED',
      dueAt: utc, timezone, trackingMode: 'USER_INITIATED_RETURN' });
    expect(current.headers.etag).toBe(`"case-v${completed.json().caseVersion}"`);
    expect(current.headers['cache-control']).toBe('no-store');
    expect(await effects(f)).toEqual(before);
  });

  it('NR2 reports no confirmed fact for activation alone and rejects every ambiguous query form', async () => {
    const f = await activeFixture();
    await expectRead(f, unavailable);
    const before = await effects(f);
    for (const query of ['', '?view=', '?view=FULL_HISTORY', `?view=${view}&view=${view}`,
      `?view=${view}&planVersionId=${f.plan.id}`, `?view=${view}&extra=1`,
      `?planVersionId=${f.plan.id}&planVersionId=${f.plan.id}`, `?planVersionId=${f.plan.id}&extra=1`]) {
      const rejected = await request({ url: url(f.caseId, query), headers: auth(f.manager.token) });
      expect(rejected.statusCode, rejected.body).toBe(422);
      expect(rejected.json().code).toBe('VALIDATION_ERROR');
    }
    expect(await effects(f)).toEqual(before);
  });

  it('NR2 only reads the latest settled CONTINUE and preserves the actual previous cancellation', async () => {
    const f = await activeFixture();
    const first = await continueReview(f);
    await expectRead(f, first.arrangement);
    const second = await continueReview(f, first.caseVersion, '999999', 'Pacific/Auckland');
    expect(second.arrangement.dueAt).not.toBe(first.arrangement.dueAt);
    await expectRead(f, second.arrangement);
    await expectRead(f, second.arrangement);
    const read = await followups(f);
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json().items).toEqual([
      expect.objectContaining({ revision: 1, status: 'CANCELLED', cancelledAt: expect.any(String) }),
      expect.objectContaining({ revision: 2, status: 'CANCELLED', reviewAt: first.arrangement.dueAt, cancelledAt: expect.any(String) }),
      expect.objectContaining({ revision: 3, status: 'SCHEDULED', reviewAt: second.arrangement.dueAt, cancelledAt: null }),
    ]);
  });

  it('NR2 discloses a real cancelled return after switching away, switching back and closing', async () => {
    const f = await activeFixture();
    const kept = await continueReview(f);
    const created = await createCase(fixture.api, f.manager.token, randomUUID());
    expect(created.statusCode, created.body).toBe(201);
    const target = created.json().id as string;
    const switchTo = (to: string, from: string, version: number) => request({
      method: 'POST', url: `/api/v1/cases/${to}/switch-primary`, headers: commandHeaders(f.manager.token),
      payload: { reason: 'TEST_ONLY 回到另一件事', expectedPrimaryCaseId: from, expectedPrimaryVersion: version },
    });
    const away = await switchTo(target, f.caseId, kept.caseVersion);
    expect(away.statusCode, away.body).toBe(200);
    const expectNoActivePlan = async () => {
      const tasks = await request({ url: `/api/v1/cases/${f.caseId}/tasks?view=CURRENT_CAREGIVER_PLAN`, headers: auth(f.manager.token) });
      expect(tasks.statusCode, tasks.body).toBe(200);
      expect(tasks.json()).toEqual({ view: 'CURRENT_CAREGIVER_PLAN', state: 'UNAVAILABLE' });
    };
    await expectNoActivePlan();
    await expectRead(f, { ...kept.arrangement, state: 'CANCELLED' });
    const back = await switchTo(f.caseId, target, away.json().primary.version);
    expect(back.statusCode, back.body).toBe(200);
    await expectRead(f, { ...kept.arrangement, state: 'CANCELLED' });
    const next = await continueReview(f, back.json().primary.version, '253753');
    await expectRead(f, next.arrangement);
    const closed = await request({
      method: 'POST', url: `/api/v1/cases/${f.caseId}/close`,
      headers: headers(f, next.caseVersion), payload: { reason: 'USER_WITHDREW' },
    });
    expect(closed.statusCode, closed.body).toBe(200);
    await expectNoActivePlan();
    await expectRead(f, { ...next.arrangement, state: 'CANCELLED' });
    const read = await followups(f);
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json().items.at(-1)).toMatchObject({
      status: 'CANCELLED', reviewAt: next.arrangement.dueAt, cancelledAt: expect.any(String),
    });
  });

  it('NR2 keeps a cancelled return through a draft and suppresses it after the real replacement activates', async () => {
    const f = await activeFixture();
    const kept = await continueReview(f);
    const { review } = await open(f, kept.caseVersion);
    const adjusted = await mutate(f, completeBody(f, review, 'ADJUST_PLAN'), headers(f, review.caseVersion));
    expect(adjusted.statusCode, adjusted.body).toBe(200);
    const version = adjusted.json().caseVersion as number;
    const proposed = await request({
      method: 'POST', url: `/api/v1/cases/${f.caseId}/plans/propose`, headers: headers(f, version),
      payload: { interventionInstanceId: f.plan.intervention.interventionInstanceId, goal: f.plan.goal.goal,
        predecessorPlanVersionId: f.plan.id,
        caregiverExecution: { triggerOrCadence: '每晚开始前准备', burden: '三十秒', barrierPlan: '有困难先记下来' },
        reviewAt: new Date(Date.now() + 8 * 86400000).toISOString() },
    });
    expect(proposed.statusCode, proposed.body).toBe(201);
    const successor = proposed.json();
    await expectRead(f, { ...kept.arrangement, state: 'CANCELLED' });
    const identity = { version: successor.version, contentHash: successor.contentHash };
    const feasible = await request({
      method: 'POST', url: `/api/v1/plans/${successor.id}/feasibility`, headers: headers(f, version),
      payload: { ...identity, answer: 'CAN_EXECUTE' },
    });
    expect(feasible.statusCode, feasible.body).toBe(200);
    const activated = await request({
      method: 'POST', url: `/api/v1/plans/${successor.id}/confirm`, headers: headers(f, version),
      payload: { ...identity, decision: 'CONFIRM' },
    });
    expect(activated.statusCode, activated.body).toBe(200);
    expect(activated.json().status).toBe('ACTIVE');
    await expectRead(f, unavailable);
    const newTasks = await request({ url: `/api/v1/cases/${f.caseId}/tasks?view=CURRENT_CAREGIVER_PLAN`, headers: auth(f.manager.token) });
    expect(newTasks.statusCode, newTasks.body).toBe(200);
    expect(newTasks.json()).toMatchObject({ state: 'AVAILABLE', planVersionId: successor.id, checkins: [] });
    const taskFacts = await effects(f);
    expect(newTasks.json().items.map((task: { id: string }) => task.id))
      .toEqual(taskFacts.tasks.filter((task: { plan_version_id: string }) => task.plan_version_id === successor.id)
        .map((task: { id: string }) => task.id));
    expect((await followups(f)).json().items.at(-1)).toMatchObject({ status: 'CANCELLED', reviewAt: kept.arrangement.dueAt });
  });

  it('NR2 distinguishes lost base disclosure, other actors, session expiry and a real SQL read failure', async () => {
    const f = await activeFixture();
    const kept = await continueReview(f);
    const outsider = await activeFixture();
    const member = await login(fixture.api, randomUUID());
    await fixture.admin.query('INSERT INTO family_members(family_id,person_id) VALUES($1,$2)', [f.familyId, member.personId]);
    await fixture.admin.query(
      "INSERT INTO person_compliance_profiles(person_id,age_band,minor_mode,verified_source) VALUES($1,'ADULT',false,'SELF_STATEMENT')",
      [member.personId]);
    const notFound = { code: 'CASE_NOT_FOUND', message: 'CASE_NOT_FOUND' };
    await expectRead(f, notFound, 404, outsider.manager.token);
    await expectRead(f, notFound, 404, member.token);
    await expectRead(f, notFound, 404, f.manager.token, randomUUID());
    const { rows: [account] } = await fixture.admin.query('SELECT session_epoch FROM accounts WHERE id=$1', [f.manager.accountId]);
    const expiredToken = signToken({ accountId: f.manager.accountId, epoch: account.session_epoch,
      exp: Math.floor(Date.now() / 1000) - 10 }, process.env.SESSION_SECRET!);
    await expectRead(f, { code: 'UNAUTHENTICATED', message: 'Invalid token' }, 401, expiredToken);
    await expectRead(f, kept.arrangement);

    await fixture.admin.query("UPDATE person_compliance_profiles SET age_band='UNKNOWN',minor_mode=false WHERE person_id=$1", [f.childId]);
    await expectRead(f, unavailable);
    const fullReview = await fixture.history(f, true);
    expect(fullReview.statusCode, fullReview.body).toBe(404);

    await fixture.admin.query('REVOKE EXECUTE ON FUNCTION app.read_caregiver_current_confirmed_return(uuid) FROM xiaoshuyin_app');
    try {
      await expectRead(f, { code: 'INTERNAL_ERROR', message: 'An internal error occurred' }, 500);
    } finally {
      await fixture.admin.query('GRANT EXECUTE ON FUNCTION app.read_caregiver_current_confirmed_return(uuid) TO xiaoshuyin_app');
    }
  });

  it('NR2 conceals a settled return after the Goal Consent is revoked by its owner', async () => {
    const f = await activeFixture(false, false, undefined, true);
    expect(f.consentId).toBeDefined();
    const kept = await continueReview(f);
    await expectRead(f, kept.arrangement);
    const revoked = await revokeConsent(fixture.api, f.manager.token, randomUUID(), f.consentId!);
    expect(revoked.statusCode, revoked.body).toBe(200);
    expect(revoked.json()).toMatchObject({ decision: 'REVOKED', supersedesId: f.consentId });
    await expectRead(f, unavailable);
  });

  it('NR2 shows the real schedule cancellation after a Safety interruption', async () => {
    const f = await activeFixture();
    const kept = await continueReview(f);
    const identity: ApprovedPolicyIdentity = {
      policyRef: 'TEST_ONLY:T007-return-safety', policyVersion: '1', ruleRef: 'TEST_ONLY:T007-return-rule', ruleVersion: '1',
    };
    await enterSafetyHold(fixture.pool, {
      accountId: f.manager.accountId, personId: f.manager.personId, caseId: f.caseId,
      expectedCaseVersion: kept.caseVersion, idempotencyKey: randomUUID(), trustedPolicyIdentity: identity,
      decision: runSafetyPrecheck({
        case: { caseId: f.caseId, status: 'OPEN', version: kept.caseVersion }, trustedPolicyIdentity: identity,
        approvedEvaluation: { ...identity, outcome: 'HOLD_REQUIRED', riskCategoryRef: 'TEST_ONLY:return-risk',
          evidenceRefs: [{ kind: 'EVIDENCE', ref: f.messageId }] },
      }),
    });
    const held = await effects(f);
    expect(held.kase.status).toBe('SAFETY_HOLD');
    const tasks = await request({ url: `/api/v1/cases/${f.caseId}/tasks?view=CURRENT_CAREGIVER_PLAN`, headers: auth(f.manager.token) });
    expect(tasks.statusCode, tasks.body).toBe(200);
    expect(tasks.json()).toEqual({ view: 'CURRENT_CAREGIVER_PLAN', state: 'UNAVAILABLE' });
    expect(held.schedules.at(-1)).toMatchObject({ status: 'CANCELLED', cancelled_at: expect.any(String) });
    await expectRead(f, { ...kept.arrangement, state: 'CANCELLED' });
  });

  it('NR2 087→088 keeps the actual cancellation and never revives the old CONTINUE after real RESUME', async () => {
    const { activeFixture, effects, completeBody, headers, mutate, open, request } = fixture;
    const family = await activeFixture();
    const initial = await open(family);
    const initialCommand = completeBody(family, initial.review, 'CONTINUE');
    const continued = await mutate(family, initialCommand, headers(family, initial.review.caseVersion));
    expect(continued.statusCode, continued.body).toBe(200);
    const returnPath = `/api/v1/cases/${family.caseId}/followups?view=CURRENT_CONFIRMED_RETURN`;
    const historyPath = `/api/v1/cases/${family.caseId}/followups?planVersionId=${family.plan.id}`;
    const read = (url: string) => request({ url, headers: auth(family.manager.token) });
    const scheduled = await read(returnPath);
    expect(scheduled.statusCode, scheduled.body).toBe(200);
    expect(scheduled.json()).toEqual({
      view: 'CURRENT_CONFIRMED_RETURN', state: 'SCHEDULED',
      dueAt: initialCommand.nextReview!.dueAt.replace(/Z$/, '000Z'),
      timezone: initialCommand.nextReview!.timezone, trackingMode: 'USER_INITIATED_RETURN',
    });

    const next = await open(family, continued.json().caseVersion);
    const paused = await mutate(family, { operation: 'PAUSE_PLAN', planVersionId: family.plan.id,
      review: { id: next.review.id, version: 1 } }, headers(family, next.review.caseVersion));
    expect(paused.statusCode, paused.body).toBe(200);
    const pausedFacts = await effects(family);
    expect(pausedFacts.schedules.at(-1)).toMatchObject({ status: 'CANCELLED', cancelled_at: expect.any(String) });
    const cancelled = await read(returnPath);
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    expect(cancelled.json()).toEqual({ ...scheduled.json(), state: 'CANCELLED' });
    const entryWhilePaused = await read(url(family.caseId, `?view=${reviewEntryView}`));
    expect(entryWhilePaused.statusCode, entryWhilePaused.body).toBe(200);
    expect(entryWhilePaused.json()).toEqual(noReviewEntry);
    const tasksWhilePaused = await read(`/api/v1/cases/${family.caseId}/tasks?view=CURRENT_CAREGIVER_PLAN`);
    expect(tasksWhilePaused.statusCode, tasksWhilePaused.body).toBe(200);
    expect(tasksWhilePaused.json()).toEqual({ view: 'CURRENT_CAREGIVER_PLAN', state: 'UNAVAILABLE' });
    expect(await effects(family)).toEqual(pausedFacts);

    const dueAt = new Date(Date.now() + 9 * 86400000).toISOString();
    const resumed = await mutate(family, { operation: 'RESUME_PLAN', planVersionId: family.plan.id,
      review: paused.json().review, nextReview: { dueAt, timezone: 'Pacific/Auckland' } },
    headers(family, paused.json().caseVersion));
    expect(resumed.statusCode, resumed.body).toBe(200);
    const resumedFacts = await effects(family);
    expect(resumedFacts.schedules[1]).toEqual(pausedFacts.schedules[1]);
    expect(resumedFacts.schedules.at(-1)).toMatchObject({
      plan_version_id: family.plan.id, created_reason: 'CAREGIVER_PLAN_RESUMED',
      status: 'SCHEDULED', schedule_revision: 3, timezone: 'Pacific/Auckland',
    });
    const previousToken = family.manager.token;
    const loggedOut = await request({ method: 'POST', url: '/api/v1/auth/logout',
      headers: auth(previousToken), payload: {} });
    expect(loggedOut.statusCode, loggedOut.body).toBe(204);
    family.manager = await login(fixture.api, family.signInCode);
    expect(family.manager.token).not.toBe(previousToken);

    const current = await read(returnPath);
    expect(current.statusCode, current.body).toBe(200);
    expect(current.json()).toEqual({ view: 'CURRENT_CONFIRMED_RETURN', state: 'UNAVAILABLE' });
    const entryAfterResume = await read(url(family.caseId, `?view=${reviewEntryView}`));
    expect(entryAfterResume.statusCode, entryAfterResume.body).toBe(200);
    expect(entryAfterResume.json()).toEqual(noReviewEntry);
    const voluntary = await read(`/api/v1/cases/${family.caseId}/reviews?view=VOLUNTARY_PAUSE`);
    expect(voluntary.statusCode, voluntary.body).toBe(200);
    expect(voluntary.json()).toMatchObject({ state: 'AVAILABLE', planStatus: 'ACTIVE',
      history: [{ pause: paused.json(), resume: resumed.json() }] });
    expect(voluntary.json().history[0].resume.nextReview).toMatchObject({
      revision: 3, timezone: 'Pacific/Auckland',
    });
    expect(Temporal.Instant.from(voluntary.json().history[0].resume.nextReview.dueAt)
      .equals(Temporal.Instant.from(dueAt))).toBe(true);
    const historical = await read(historyPath);
    expect(historical.statusCode, historical.body).toBe(200);
    expect(historical.json().items).toHaveLength(3);
    expect(historical.json().items[1]).toMatchObject({ status: 'CANCELLED' });
    expect(historical.json().items[2]).toMatchObject({ status: 'SCHEDULED', reviewAt: dueAt });
    expect(await effects(family)).toEqual(resumedFacts);
  });

  const resumedView = 'CURRENT_RESUMED_RETURN';
  const noResumedReturn = { view: resumedView, state: 'UNAVAILABLE' };
  async function resumeWithSchedule(f: ActiveFixture, caseVersion = f.plan.caseVersion) {
    const { review } = await open(f, caseVersion);
    const paused = await mutate(f, { operation: 'PAUSE_PLAN', planVersionId: f.plan.id,
      review: { id: review.id, version: 1 } }, headers(f, review.caseVersion));
    expect(paused.statusCode, paused.body).toBe(200);
    const utc = new Date(Date.now() + 11 * 86400000).toISOString().replace(/\.\d{3}Z$/, '.135777Z');
    const timezone = 'Asia/Kathmandu';
    const dueAt = Temporal.Instant.from(utc).toZonedDateTimeISO(timezone).toString({ timeZoneName: 'never' });
    const response = await mutate(f, { operation: 'RESUME_PLAN', planVersionId: f.plan.id,
      review: paused.json().review, nextReview: { dueAt, timezone } }, headers(f, paused.json().caseVersion));
    expect(response.statusCode, response.body).toBe(200);
    return { version: response.json().caseVersion as number, id: response.json().nextReview.id as string,
      arrangement: { view: resumedView, state: 'SCHEDULED', dueAt: utc, timezone, trackingMode: 'USER_INITIATED_RETURN' } };
  }

  async function readResumed(f: ActiveFixture, token = f.manager.token) {
    const before = await effects(f);
    const unrelatedBefore = await fixture.independentEffects(f);
    const result = await request({ url: url(f.caseId, `?view=${resumedView}`), headers: auth(token) });
    if (result.statusCode === 200) {
      expect(result.headers.etag).toBe(`"case-v${before.kase.version}"`);
      expect(result.headers['cache-control']).toBe('no-store');
    }
    expect(await effects(f)).toEqual(before);
    expect(await fixture.independentEffects(f)).toEqual(unrelatedBefore);
    return result;
  }

  it('RR1 finds only the resumed schedule with its original microseconds and time zone after logout and fresh login', async () => {
    const f = await activeFixture(false, false, undefined, true);
    const kept = await resumeWithSchedule(f);
    const prior = f.manager.token;
    expect((await request({ method: 'POST', url: '/api/v1/auth/logout', headers: auth(prior), payload: {} })).statusCode).toBe(204);
    f.manager = await login(fixture.api, f.signInCode);
    expect(f.manager.token).not.toBe(prior);
    const current = await readResumed(f);
    expect(current.statusCode, current.body).toBe(200);
    expect(current.json()).toEqual(kept.arrangement);
    expect((await readResumed(f, prior)).statusCode).toBe(401);
    await expectRead(f, unavailable);
    const outsider = await activeFixture();
    expect((await readResumed(f, outsider.manager.token)).statusCode).toBe(404);
    const other = await login(fixture.api, randomUUID());
    await fixture.admin.query('INSERT INTO family_members(family_id,person_id) VALUES($1,$2)', [f.familyId, other.personId]);
    await fixture.admin.query("INSERT INTO person_compliance_profiles(person_id,age_band,minor_mode,verified_source) VALUES($1,'ADULT',false,'SELF_STATEMENT')", [other.personId]);
    expect((await readResumed(f, other.token)).statusCode).toBe(404);
    // A timestamp distinct by a single microsecond must not pass by truncation.
    await fixture.admin.query("UPDATE case_followup_schedules SET due_at=due_at+interval '1 microsecond' WHERE id=$1", [kept.id]);
    expect((await readResumed(f)).json()).toEqual(noResumedReturn);
    await fixture.admin.query("UPDATE case_followup_schedules SET due_at=due_at-interval '1 microsecond' WHERE id=$1", [kept.id]);
    expect((await readResumed(f)).json()).toEqual(kept.arrangement);
    const revoked = await revokeConsent(fixture.api, f.manager.token, randomUUID(), f.consentId!);
    expect(revoked.statusCode, revoked.body).toBe(200);
    expect((await readResumed(f)).json()).toEqual(noResumedReturn);
  });

  it('RR2 does not relabel activation, a later CONTINUE, or a cancelled old RESUME as a current resumed arrangement', async () => {
    const f = await activeFixture();
    expect((await readResumed(f)).json()).toEqual(noResumedReturn);
    const kept = await resumeWithSchedule(f);
    expect((await readResumed(f)).json()).toEqual(kept.arrangement);
    const next = await continueReview(f, kept.version);
    expect((await readResumed(f)).json()).toEqual(noResumedReturn);
    await expectRead(f, next.arrangement);
    const again = await resumeWithSchedule(f, next.caseVersion);
    expect((await readResumed(f)).json()).toEqual(again.arrangement);
    const target = await createCase(fixture.api, f.manager.token, randomUUID());
    expect(target.statusCode, target.body).toBe(201);
    const switched = await request({ method: 'POST', url: `/api/v1/cases/${target.json().id}/switch-primary`,
      headers: commandHeaders(f.manager.token), payload: { reason: 'TEST_ONLY 另一件事',
        expectedPrimaryCaseId: f.caseId, expectedPrimaryVersion: again.version } });
    expect(switched.statusCode, switched.body).toBe(200);
    expect((await readResumed(f)).json()).toEqual(noResumedReturn);
  });


  it('RR3 rejects ambiguous selectors, holds the safety boundary and never turns provider/read errors into no appointment', async () => {
    const f = await activeFixture();
    const kept = await resumeWithSchedule(f);
    const before = await effects(f);
    for (const bad of [`?view=${resumedView}&view=${resumedView}`, `?view=${resumedView}&planVersionId=${f.plan.id}`,
      `?view=${resumedView}&extra=1`]) {
      const rejected = await request({ url: url(f.caseId, bad), headers: auth(f.manager.token) });
      expect(rejected.statusCode, rejected.body).toBe(422);
    }
    await fixture.admin.query('REVOKE EXECUTE ON FUNCTION app.read_caregiver_followups(uuid,uuid) FROM xiaoshuyin_app');
    try {
      const failed = await readResumed(f);
      expect(failed.statusCode, failed.body).toBe(500);
      expect(failed.json().code).toBe('INTERNAL_ERROR');
    } finally {
      await fixture.admin.query('GRANT EXECUTE ON FUNCTION app.read_caregiver_followups(uuid,uuid) TO xiaoshuyin_app');
    }
    expect(await effects(f)).toEqual(before);
    const identity: ApprovedPolicyIdentity = { policyRef: 'TEST_ONLY:resumed-safety', policyVersion: '1',
      ruleRef: 'TEST_ONLY:resumed-rule', ruleVersion: '1' };
    await enterSafetyHold(fixture.pool, { accountId: f.manager.accountId, personId: f.manager.personId, caseId: f.caseId,
      expectedCaseVersion: kept.version, idempotencyKey: randomUUID(), trustedPolicyIdentity: identity,
      decision: runSafetyPrecheck({ case: { caseId: f.caseId, status: 'OPEN', version: kept.version }, trustedPolicyIdentity: identity,
        approvedEvaluation: { ...identity, outcome: 'HOLD_REQUIRED', riskCategoryRef: 'TEST_ONLY:resumed-risk',
          evidenceRefs: [{ kind: 'EVIDENCE', ref: f.messageId }] } }) });
    expect((await effects(f)).kase.status).toBe('SAFETY_HOLD');
    expect((await readResumed(f)).json()).toEqual(noResumedReturn);
  });

});
