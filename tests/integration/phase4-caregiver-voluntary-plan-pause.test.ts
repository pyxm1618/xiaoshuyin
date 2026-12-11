import { registerCaregiverReviewCompleteFixture } from '../support/caregiver-review-complete-fixture.js';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { auth, createFamily, login } from '../setup/api.js';
import { createCase } from '../setup/participation.js';
import { runSafetyPrecheck } from '@xiaoshuyin/domain';
import { enterSafetyHold } from '../../apps/server/api/src/safety/enter-safety-hold.js';

const fixture = registerCaregiverReviewCompleteFixture();

it('reports no voluntary-pause target for an authenticated Case without a confirmed Plan', async () => {
  const label = randomUUID();
  const caregiver = await login(fixture.api, label);
  const family = await createFamily(fixture.api, caregiver.token, label);
  expect(family.statusCode, family.body).toBe(201);
  const created = await createCase(fixture.api, caregiver.token, label);
  expect(created.statusCode, created.body).toBe(201);
  const path = '/api/v1/cases/' + created.json().id + '/reviews';
  const response = await fixture.request({ url: path + '?view=VOLUNTARY_PAUSE', headers: auth(caregiver.token) });
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json()).toEqual({ view: 'VOLUNTARY_PAUSE', state: 'UNAVAILABLE' });
  expect(response.headers['cache-control']).toBe('private, no-store');
  const legacy = await fixture.request({ url: path, headers: auth(caregiver.token) });
  expect(legacy.statusCode).toBe(422);
});

it('pauses only the confirmed Plan and resumes that same version with a new node and exact replay', async () => {
  const { activeFixture, effects, history, headers, mutate, open, request } = fixture;
  const family = await activeFixture();
  const active = await effects(family);
  expect(active.schedules).toEqual([expect.objectContaining({ status: 'SCHEDULED', schedule_revision: 1 })]);
  expect(active.jobs).toEqual([expect.objectContaining({ state: 'created', data: { scheduleId: active.schedules[0].id, scheduleRevision: 1 } })]);
  const opened = await open(family);
  const path = `/api/v1/cases/${family.caseId}/reviews?view=VOLUNTARY_PAUSE`;
  const read = () => request({ url: path, headers: auth(family.manager.token) });
  const old = await effects(family);
  expect(old.schedules[0]).toMatchObject({ id: active.schedules[0].id, status: 'CANCELLED', cancelled_at: expect.any(String) });
  expect(old.jobs[0]).toMatchObject({ id: active.jobs[0].id, state: 'cancelled' });
  const before = await read();
  expect(before.statusCode, before.body).toBe(200);
  expect(before.json()).toMatchObject({ state: 'AVAILABLE', history: [], planStatus: 'ACTIVE',
    target: { operation: 'PAUSE_PLAN', review: { id: opened.review.id, version: 1 } } });
  expect(await effects(family)).toEqual(old);
  const pauseBody = { operation: 'PAUSE_PLAN', planVersionId: family.plan.id, review: { id: opened.review.id, version: 1 } };
  const pauseHeaders = headers(family, opened.review.caseVersion);
  family.authority.protectiveAvailable = false;
  const paused = await mutate(family, pauseBody, pauseHeaders);
  expect(paused.statusCode, paused.body).toBe(200);
  const pause = paused.json();
  expect(pause).toMatchObject({ operation: 'PAUSE_PLAN', planStatus: 'PAUSED', nextAction: 'PAUSE', basis: 'CAREGIVER_CHOICE',
    review: { id: opened.review.id, version: 2 }, caseVersion: opened.review.caseVersion + 1 });
  const afterPause = await effects(family);
  expect(afterPause.kase).toMatchObject({ status: 'OPEN', phase: 'REVIEW', version: pause.caseVersion });
  expect(afterPause.plans).toEqual([{ ...old.plans[0], status: 'PAUSED' }]);
  expect(afterPause.tasks).toEqual(old.tasks.map((task: object) => ({ ...task, state: 'PAUSED' })));
  expect(afterPause.schedules).toEqual(old.schedules);
  expect(afterPause.jobs).toEqual(old.jobs);
  expect((await history(family, true)).json().items).toEqual([opened.review]);
  const conflictingComplete = await mutate(family, fixture.completeBody(family, opened.review, 'CONTINUE'), headers(family, pause.caseVersion));
  expect(conflictingComplete.statusCode, conflictingComplete.body).toBe(409);
  expect(conflictingComplete.json().code).toBe('REVIEW_ALREADY_COMPLETE');
  family.authority.protectiveAvailable = true;
  expect((await read()).json()).toMatchObject({ state: 'AVAILABLE', planStatus: 'PAUSED',
    target: { operation: 'RESUME_PLAN', review: pause.review }, history: [{ pause, resume: null }] });
  expect(await effects(family)).toEqual(afterPause);
  const nextInstant = Date.now() + 8 * 86400000;
  const dueAt = new Date(nextInstant + 8 * 3600000).toISOString().replace(/\.\d+Z$/, '.106456+08:00');
  const dueUtc = new Date(nextInstant).toISOString().replace(/\.\d+Z$/, '.106456Z');
  const resumeBody = { operation: 'RESUME_PLAN', planVersionId: family.plan.id, review: pause.review, nextReview: { dueAt, timezone: 'Asia/Shanghai' } };
  family.authority.protectiveAvailable = false;
  const noProof = await read();
  expect(noProof.statusCode, noProof.body).toBe(200);
  expect(noProof.json()).toMatchObject({ history: [{ pause, resume: null }], target: null });
  const blocked = await mutate(family, resumeBody, headers(family, pause.caseVersion));
  expect(blocked.statusCode, blocked.body).toBe(409);
  expect(await effects(family)).toEqual(afterPause);
  family.authority.protectiveAvailable = true;
  for (const unsupportedDueAt of [dueAt.replace('+08:00', '+16:00'), dueAt.replace(/^\d{4}/, '0000')]) {
    const invalidNode = await mutate(family, {
      ...resumeBody, nextReview: { ...resumeBody.nextReview, dueAt: unsupportedDueAt },
    }, headers(family, pause.caseVersion));
    expect(invalidNode.statusCode, invalidNode.body).toBe(409);
    expect(invalidNode.json().code).toBe('REVIEW_EVIDENCE_UNVERIFIED');
    expect(await effects(family)).toEqual(afterPause);
  }
  const resumeHeaders = headers(family, pause.caseVersion);
  const resumed = await mutate(family, resumeBody, resumeHeaders);
  expect(resumed.statusCode, resumed.body).toBe(200);
  const receipt = resumed.json();
  expect(receipt).toMatchObject({ operation: 'RESUME_PLAN', plan: pause.plan, review: pause.review, planStatus: 'ACTIVE',
    caseVersion: pause.caseVersion + 1, nextReview: { revision: 2, timezone: 'Asia/Shanghai' } });
  expect(receipt.nextReview.dueAt).toBe(dueUtc);
  const afterResume = await effects(family);
  expect(afterResume.kase).toMatchObject({ status: 'OPEN', phase: 'EXECUTION', version: receipt.caseVersion });
  expect(afterResume.plans).toEqual(old.plans);
  expect(afterResume.tasks).toEqual(old.tasks);
  expect(afterResume.schedules[0]).toEqual(old.schedules[0]);
  expect(afterResume.jobs).toContainEqual(old.jobs[0]);
  expect(afterResume.jobs).toContainEqual(expect.objectContaining({
    state: 'created', data: { scheduleId: receipt.nextReview.id, scheduleRevision: 2 },
  }));
  const { rows: [precision] } = await fixture.admin.query(`
    SELECT s.due_at=$2::timestamptz AS exact_due, j.start_after=s.due_at AS exact_job
    FROM public.case_followup_schedules s JOIN pgboss.job j ON j.name='caregiver-followup'
      AND j.singleton_key=s.id::text||':'||s.schedule_revision::text WHERE s.id=$1
  `, [receipt.nextReview.id, dueAt]);
  expect(precision).toEqual({ exact_due: true, exact_job: true });
  const visiblePlan = await request({ url: `/api/v1/plans/${family.plan.id}`, headers: auth(family.manager.token) });
  expect(visiblePlan.statusCode, visiblePlan.body).toBe(200);
  expect(visiblePlan.json()).toMatchObject({ id: family.plan.id, status: 'ACTIVE', feasibility: { outcome: 'READY_TO_CONFIRM' } });
  const logout = await request({ method: 'POST', url: '/api/v1/auth/logout', headers: auth(family.manager.token), payload: {} });
  expect(logout.statusCode, logout.body).toBe(204);
  expect((await mutate(family, pauseBody, pauseHeaders)).statusCode).toBe(401);
  family.manager = await login(fixture.api, family.signInCode);
  const returnSummary = await request({ url: `/api/v1/cases/${family.caseId}/return-summary`, headers: auth(family.manager.token) });
  expect(returnSummary.statusCode, returnSummary.body).toBe(200);
  const pauseReplay = await mutate(family, pauseBody, { ...pauseHeaders, ...auth(family.manager.token) });
  expect(pauseReplay.json()).toEqual(pause);
  expect(pauseReplay.headers.etag).toBe(`"case-v${receipt.caseVersion}"`);
  expect((await mutate(family, resumeBody, { ...resumeHeaders, ...auth(family.manager.token) })).json()).toEqual(receipt);
  expect((await read()).json()).toMatchObject({ planStatus: 'ACTIVE', target: null, history: [{ pause, resume: receipt }] });
  expect(await effects(family)).toEqual(afterResume);
  const feedback = await request({ method: 'POST', url: `/api/v1/cases/${family.caseId}/checkins`,
    headers: headers(family, receipt.caseVersion), payload: {
      clientSubmissionId: randomUUID(), planVersionId: family.plan.id, executionState: 'UNKNOWN',
      barriers: [], observedChanges: [], newConcerns: [], sourceRefs: [],
    } });
  expect(feedback.statusCode, feedback.body).toBe(201);
  expect(feedback.json()).toMatchObject({ planVersionId: family.plan.id, id: expect.any(String) });
  const next = await open(family, (await effects(family)).kase.version);
  expect(next.review.id).not.toBe(opened.review.id);
  expect(next.review.executionSnapshot.checkins).toContainEqual(expect.objectContaining({
    id: feedback.json().id, executionState: 'UNKNOWN',
  }));
});

it('serializes competing requests and rejects a different body under an existing decision key', async () => {
  const family = await fixture.activeFixture();
  const opened = await fixture.open(family);
  const body = { operation: 'PAUSE_PLAN', planVersionId: family.plan.id, review: { id: opened.review.id, version: 1 } };
  const h = fixture.headers(family, opened.review.caseVersion);
  const first = await Promise.all([fixture.mutate(family, body, h),
    fixture.mutate(family, body, fixture.headers(family, opened.review.caseVersion))]);
  expect(first.map(result => result.statusCode).sort()).toEqual([200, 409]);
  const decision = first.find(result => result.statusCode === 200)!.json();
  const current = await fixture.effects(family);
  expect(current.reviews).toHaveLength(2);
  expect(current.receipts.filter((row: { command_type: string }) => row.command_type === 'CASE_PAUSE_PLAN')).toHaveLength(1);
  const winner = first[0]!.statusCode === 200 ? h : undefined;
  const resume = { operation: 'RESUME_PLAN', planVersionId: family.plan.id, review: decision.review,
    nextReview: { dueAt: new Date(Date.now() + 8 * 86400000).toISOString(), timezone: 'Asia/Shanghai' } };
  const resumeHeaders = fixture.headers(family, decision.caseVersion);
  const resumed = await fixture.mutate(family, resume, resumeHeaders);
  expect(resumed.statusCode, resumed.body).toBe(200);
  const mismatch = await fixture.mutate(family, { ...resume, nextReview: { ...resume.nextReview, timezone: 'UTC' } }, resumeHeaders);
  expect(mismatch.statusCode, mismatch.body).toBe(409);
  expect(mismatch.json().code).toBe('IDEMPOTENCY_CONFLICT');
  if (winner) expect((await fixture.mutate(family, body, winner)).json()).toEqual(decision);
});

it('retains generic PAUSE history without disclosing it or accepting it as a resume credential', async () => {
  const family = await fixture.activeFixture();
  const opened = await fixture.open(family);
  const pause = await fixture.mutate(family, { operation: 'PAUSE_PLAN', planVersionId: family.plan.id,
    review: { id: opened.review.id, version: 1 } }, fixture.headers(family, opened.review.caseVersion));
  expect(pause.statusCode, pause.body).toBe(200);
  const receipt = pause.json();

  // Import a row permitted by the old generic Review contract. Both signed
  // snapshot fields default to NULL and there is no settlement proof.
  const { rows: [legacy] } = await fixture.admin.query(`
    INSERT INTO public.reviews(version,family_id,case_id,review_scope,plan_version_id,plan_version,plan_content_hash,
      reviewer_source,opened_at,completed_at,uncertainty,next_action)
    SELECT 2,family_id,case_id,review_scope,plan_version_id,plan_version,plan_content_hash,
      reviewer_source,opened_at,completed_at,uncertainty,'PAUSE'
    FROM public.reviews WHERE review_id=$1 AND version=2
    RETURNING review_id, md5(to_jsonb(reviews)::text) AS digest
  `, [receipt.review.id]);
  expect(legacy.review_id).not.toBe(receipt.review.id);
  const read = await fixture.request({
    url: `/api/v1/cases/${family.caseId}/reviews?view=VOLUNTARY_PAUSE&planVersionId=${family.plan.id}`,
    headers: auth(family.manager.token),
  });
  expect(read.statusCode, read.body).toBe(200);
  expect(read.json()).toMatchObject({ planStatus: 'PAUSED', history: [{ pause: receipt, resume: null }],
    target: { operation: 'RESUME_PLAN', review: receipt.review } });
  const before = await fixture.effects(family);
  const rejected = await fixture.mutate(family, { operation: 'RESUME_PLAN', planVersionId: family.plan.id,
    review: { id: legacy.review_id, version: 2 },
    nextReview: { dueAt: new Date(Date.now() + 8 * 86400000).toISOString(), timezone: 'UTC' } },
  fixture.headers(family, receipt.caseVersion));
  expect(rejected.statusCode, rejected.body).toBe(409);
  expect(rejected.json().code).toBe('PLAN_NOT_CURRENT');
  expect(await fixture.effects(family)).toEqual(before);
  const { rows } = await fixture.admin.query(`
    SELECT review_id, md5(to_jsonb(reviews)::text) AS digest FROM public.reviews
    WHERE review_id=$1 AND version=2
  `, [legacy.review_id]);
  expect(rows).toEqual([legacy]);
});

it('returns a stale conflict for a locked Review and accepts the same pause key after release', async () => {
  const family = await fixture.activeFixture();
  const opened = await fixture.open(family);
  const before = await fixture.effects(family);
  const body = { operation: 'PAUSE_PLAN', planVersionId: family.plan.id, review: { id: opened.review.id, version: 1 } };
  const headers = fixture.headers(family, opened.review.caseVersion);
  const lock = await fixture.admin.connect();
  try {
    await lock.query('BEGIN');
    const held = await lock.query(
      'SELECT review_id FROM public.reviews WHERE review_id=$1 AND version=1 FOR UPDATE',
      [opened.review.id],
    );
    expect(held.rowCount).toBe(1);
    const conflict = await fixture.mutate(family, body, headers);
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toMatchObject({ code: 'STALE_CASE_VERSION' });
  } finally {
    await lock.query('ROLLBACK');
    lock.release();
  }
  expect(await fixture.effects(family)).toEqual(before);
  const retried = await fixture.mutate(family, body, headers);
  expect(retried.statusCode).toBe(200);
  expect(retried.json()).toMatchObject({ operation: 'PAUSE_PLAN', planStatus: 'PAUSED' });
});

it('rolls back resume effects and receipt when the real queue insert fails, then retries the same command', async () => {
  const family = await fixture.activeFixture();
  const opened = await fixture.open(family);
  const pause = await fixture.mutate(family, { operation: 'PAUSE_PLAN', planVersionId: family.plan.id,
    review: { id: opened.review.id, version: 1 } }, fixture.headers(family, opened.review.caseVersion));
  expect(pause.statusCode, pause.body).toBe(200);
  const state = await fixture.effects(family);
  const command = { operation: 'RESUME_PLAN', planVersionId: family.plan.id, review: pause.json().review,
    nextReview: { dueAt: new Date(Date.now() + 8 * 86400000).toISOString(), timezone: 'Asia/Shanghai' } };
  const h = fixture.headers(family, pause.json().caseVersion);
  const fault = 'vp087_queue_' + randomUUID().replaceAll('-', '');
  await fixture.admin.query(`CREATE FUNCTION public.${fault}() RETURNS trigger LANGUAGE plpgsql
    AS $$ BEGIN RAISE EXCEPTION 'TEST_ONLY VP087 queue insert fault'; END $$`);
  await fixture.admin.query(`CREATE TRIGGER ${fault} BEFORE INSERT ON pgboss.job FOR EACH ROW
    WHEN (NEW.name='caregiver-followup' AND NEW.data->>'scheduleRevision'='2')
    EXECUTE FUNCTION public.${fault}()`);
  try {
    const rejected = await fixture.mutate(family, command, h);
    expect(rejected.statusCode, rejected.body).toBe(500);
    expect(await fixture.effects(family)).toEqual(state);
  } finally {
    await fixture.admin.query(`DROP TRIGGER ${fault} ON pgboss.job; DROP FUNCTION public.${fault}()`);
  }
  const retried = await fixture.mutate(family, command, h);
  expect(retried.statusCode, retried.body).toBe(200);
  expect(retried.json()).toMatchObject({ operation: 'RESUME_PLAN', nextReview: { revision: 2 } });
});

it('clears an exact live schedule and job left by an injected silent OPEN cancellation fault', async () => {
  const family = await fixture.activeFixture();
  const active = await fixture.effects(family);
  expect(active.schedules).toHaveLength(1);
  expect(active.jobs).toHaveLength(1);
  const scheduleId = active.schedules[0].id;
  const jobId = active.jobs[0].id;
  const fault = 'vp087_open_' + randomUUID().replaceAll('-', '');
  await fixture.admin.query(`CREATE FUNCTION public.${fault}() RETURNS trigger LANGUAGE plpgsql
    AS $$ BEGIN RETURN NULL; END $$`);
  await fixture.admin.query(`CREATE TRIGGER ${fault} BEFORE UPDATE ON public.case_followup_schedules FOR EACH ROW
    WHEN (OLD.id='${scheduleId}'::uuid AND OLD.status='SCHEDULED' AND NEW.status='CANCELLED')
    EXECUTE FUNCTION public.${fault}()`);
  await fixture.admin.query(`CREATE TRIGGER ${fault} BEFORE UPDATE ON pgboss.job FOR EACH ROW
    WHEN (OLD.id='${jobId}'::uuid AND OLD.name='caregiver-followup' AND NEW.state='cancelled')
    EXECUTE FUNCTION public.${fault}()`);
  const opened = await (async () => {
    try {
      return await fixture.open(family);
    } finally {
      await fixture.admin.query(`DROP TRIGGER ${fault} ON public.case_followup_schedules;
        DROP TRIGGER ${fault} ON pgboss.job; DROP FUNCTION public.${fault}()`);
    }
  })();
  const residual = await fixture.effects(family);
  expect(residual.schedules).toEqual(active.schedules);
  expect(residual.jobs).toEqual(active.jobs);
  const result = await fixture.mutate(family, { operation: 'PAUSE_PLAN', planVersionId: family.plan.id,
    review: { id: opened.review.id, version: 1 } }, fixture.headers(family, opened.review.caseVersion));
  expect(result.statusCode, result.body).toBe(200);
  const paused = await fixture.effects(family);
  expect(paused.schedules).toEqual([expect.objectContaining({ id: scheduleId, status: 'CANCELLED', cancelled_at: expect.any(String) })]);
  expect(paused.jobs).toEqual([expect.objectContaining({ id: jobId, state: 'cancelled' })]);
});

it.each(['DEMOTED', 'SAFETY_HOLD'] as const)('keeps history without a resume target after %s', async boundary => {
  const family = await fixture.activeFixture();
  const opened = await fixture.open(family);
  const pause = await fixture.mutate(family, { operation: 'PAUSE_PLAN', planVersionId: family.plan.id,
    review: { id: opened.review.id, version: 1 } }, fixture.headers(family, opened.review.caseVersion));
  expect(pause.statusCode, pause.body).toBe(200);
  const decided = pause.json();
  if (boundary === 'DEMOTED') {
    const other = await createCase(fixture.api, family.manager.token, randomUUID());
    expect(other.statusCode, other.body).toBe(201);
    const switched = await fixture.request({ method: 'POST', url: `/api/v1/cases/${other.json().id}/switch-primary`,
      headers: fixture.headers(family, decided.caseVersion), payload: { reason: 'TEST_ONLY 切换当前问题',
        expectedPrimaryCaseId: family.caseId, expectedPrimaryVersion: decided.caseVersion } });
    expect(switched.statusCode, switched.body).toBe(200);
  } else {
    const identity = { policyRef: 'TEST_ONLY:VP087:Safety', policyVersion: '1', ruleRef: 'TEST_ONLY:VP087:Hold', ruleVersion: '1' };
    await enterSafetyHold(fixture.pool, { accountId: family.manager.accountId, personId: family.manager.personId, caseId: family.caseId,
      expectedCaseVersion: decided.caseVersion, idempotencyKey: randomUUID(), trustedPolicyIdentity: identity, decision: runSafetyPrecheck({
        case: { caseId: family.caseId, status: 'OPEN', version: decided.caseVersion },
        trustedPolicyIdentity: identity, approvedEvaluation: { ...identity, outcome: 'HOLD_REQUIRED',
          riskCategoryRef: 'TEST_ONLY:VP087', evidenceRefs: [{ kind: 'EVIDENCE', ref: family.messageId }] },
      }) });
  }
  const state = await fixture.effects(family);
  const history = await fixture.request({ url: `/api/v1/cases/${family.caseId}/reviews?view=VOLUNTARY_PAUSE`,
    headers: auth(family.manager.token) });
  expect(history.statusCode, history.body).toBe(200);
  expect(history.json()).toMatchObject({ state: 'AVAILABLE', target: null, history: [{ pause: decided, resume: null }] });
  const rejected = await fixture.mutate(family, { operation: 'RESUME_PLAN', planVersionId: family.plan.id, review: decided.review,
    nextReview: { dueAt: new Date(Date.now() + 8 * 86400000).toISOString(), timezone: 'Asia/Shanghai' } },
  fixture.headers(family, state.kase.version));
  expect(rejected.statusCode, rejected.body).toBe(409);
  expect(rejected.json().code).toBe(boundary === 'DEMOTED' ? 'CASE_NOT_CURRENT' : 'SAFETY_HOLD_BLOCKED');
  expect(await fixture.effects(family)).toEqual(state);
});
