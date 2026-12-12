import { createHmac, randomUUID } from 'node:crypto';
import { canonicalJson, hashPayload } from '@xiaoshuyin/domain';
import { describe, expect, it } from 'vitest';
import { CaregiverCurrentPlanTasks, CaregiverExecutionTaskCollection } from '../../packages/contracts/src/caregiver-action-plan-schemas.js';
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import { readCaregiverCaseReviewReservation } from '../../packages/domain/src/caregiver-action-plan.js';
import { auth, commandHeaders, login, revokeConsent } from '../setup/api.js';
import { registerCaregiverReviewCompleteFixture, type ActiveFixture } from '../support/caregiver-review-complete-fixture.js';

describe('T007 caregiver relogin execution and review over TCP', () => {
  const fixture = registerCaregiverReviewCompleteFixture();
  const { activeFixture, completeBody, effects, independentEffects, headers, mutate, open, request } = fixture;
  const taskView = 'CURRENT_CAREGIVER_PLAN';
  const returnView = 'CURRENT_CONFIRMED_RETURN_REVIEW_ENTRY';
  const taskPath = (caseId: string) => `/api/v1/cases/${caseId}/tasks`;
  const followupPath = (caseId: string) => `/api/v1/cases/${caseId}/followups`;

  async function relogin(f: ActiveFixture) {
    const oldToken = f.manager.token;
    const logout = await request({ method: 'POST', url: '/api/v1/auth/logout', headers: auth(oldToken) });
    expect(logout.statusCode, logout.body).toBe(204);
    f.manager = await login(fixture.api, f.signInCode);
    expect(f.manager.token).not.toBe(oldToken);
    return oldToken;
  }

  async function expectReadOnly<T>(f: ActiveFixture, read: () => Promise<T>): Promise<T> {
    const before = await effects(f);
    const sourcesBefore = await independentEffects(f);
    const response = await read();
    expect(await effects(f)).toEqual(before);
    expect(await independentEffects(f)).toEqual(sourcesBefore);
    return response;
  }

  const activeTasks = (f: ActiveFixture, token = f.manager.token) => request({
    url: `${taskPath(f.caseId)}?view=${taskView}`, headers: auth(token),
  });
  const reviewEntry = (f: ActiveFixture) => request({
    url: `${followupPath(f.caseId)}?view=${returnView}`, headers: auth(f.manager.token),
  });

  it('AP1 distinguishes a verified empty Task collection from an unavailable Plan', () => {
    const available = { view: taskView, state: 'AVAILABLE', planVersionId: randomUUID(), items: [], checkins: [] };
    expect(CaregiverCurrentPlanTasks.parse(available)).toEqual(available);
    expect(CaregiverCurrentPlanTasks.safeParse({ ...available, state: 'UNAVAILABLE' }).success).toBe(false);
    expect(CaregiverExecutionTaskCollection.safeParse(available).success).toBe(false);
  });

  it('AP1 rediscovers the actually activated Plan and exact Task after logging out and back in', async () => {
    const f = await activeFixture();
    const oldToken = await relogin(f);
    const stored = await effects(f);
    const manager = auth(f.manager.token);
    const current = await expectReadOnly(f, () => activeTasks(f));
    expect(current.statusCode, current.body).toBe(200);
    expect(current.headers.etag).toBe(`"case-v${stored.kase.version}"`);
    expect(current.headers['cache-control']).toBe('no-store');
    const newPlan = current.json();
    expect(newPlan).toEqual({
      view: taskView, state: 'AVAILABLE', planVersionId: f.plan.id,
      items: [expect.objectContaining({ id: stored.tasks[0].id, ownerPersonId: f.manager.personId,
        state: stored.tasks[0].state, reviewState: 'CURRENT' })],
      checkins: [],
    });
    expect(stored.reviews).toEqual([]);
    const revoked = await activeTasks(f, oldToken);
    expect(revoked.statusCode, revoked.body).toBe(401);

    const exact = await request({ url: `${taskPath(f.caseId)}?planVersionId=${newPlan.planVersionId}`, headers: manager });
    expect(exact.statusCode, exact.body).toBe(200);
    expect(exact.json()).toEqual({ planVersionId: newPlan.planVersionId, items: newPlan.items, checkins: [] });
    const plan = await request({ url: `/api/v1/plans/${newPlan.planVersionId}`, headers: manager });
    expect(plan.statusCode, plan.body).toBe(200);
    expect(plan.json()).toMatchObject({ id: newPlan.planVersionId, caseId: f.caseId, status: 'ACTIVE' });

    const feedback = await request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/checkins`,
      headers: { ...commandHeaders(f.manager.token), 'if-match': current.headers.etag },
      payload: { clientSubmissionId: randomUUID(), planVersionId: newPlan.planVersionId, taskId: newPlan.items[0].id,
        executionState: 'UNKNOWN', barriers: [], observedChanges: [], newConcerns: [], sourceRefs: [] } });
    expect(feedback.statusCode, feedback.body).toBe(201);
    await relogin(f);
    const withFeedback = await expectReadOnly(f, () => activeTasks(f));
    expect(withFeedback.statusCode, withFeedback.body).toBe(200);
    expect(withFeedback.json().checkins).toEqual([expect.objectContaining({
      id: feedback.json().id, planVersionId: newPlan.planVersionId, submittedByPersonId: f.manager.personId,
    })]);
  });

  it('AP2 keeps same-version NEEDS_REVIEW display and rejects stale feedback', async () => {
    const f = await activeFixture();
    const original = await activeTasks(f);
    expect(original.statusCode, original.body).toBe(200);
    f.authority.protectiveAvailable = false;
    const degraded = await expectReadOnly(f, () => activeTasks(f));
    expect(degraded.statusCode, degraded.body).toBe(200);
    expect(degraded.json()).toEqual({ ...original.json(),
      items: original.json().items.map((item: object) => ({ ...item, reviewState: 'NEEDS_REVIEW' })),
    });
    f.authority.protectiveAvailable = true;
    const { review } = await open(f);
    expect(review.caseVersion).toBeGreaterThan(f.plan.caseVersion);
    const feedback = await request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/checkins`,
      headers: { ...commandHeaders(f.manager.token), 'if-match': original.headers.etag },
      payload: { clientSubmissionId: randomUUID(), planVersionId: original.json().planVersionId,
        executionState: 'UNKNOWN', barriers: [], observedChanges: [], newConcerns: [], sourceRefs: [] } });
    expect(feedback.statusCode, feedback.body).toBe(409);
    expect((await independentEffects(f)).checkins).toEqual([]);
    const current = await expectReadOnly(f, () => activeTasks(f));
    expect(current.statusCode, current.body).toBe(200);
    expect(current.json()).toEqual({ view: taskView, state: 'UNAVAILABLE' });
    const old = await request({ url: `${taskPath(f.caseId)}?planVersionId=${f.plan.id}`, headers: auth(f.manager.token) });
    expect(old.statusCode, old.body).toBe(200);
    expect(old.json()).toMatchObject({ planVersionId: f.plan.id, items: degraded.json().items });
  });

  it('AP2 applies original Case and Consent disclosure and propagates real database failures', async () => {
    const f = await activeFixture(false, false, undefined, true);
    const other = await login(fixture.api, randomUUID());
    const forbidden = await activeTasks(f, other.token);
    expect(forbidden.statusCode, forbidden.body).toBe(404);
    const current = await activeTasks(f);
    expect(current.statusCode, current.body).toBe(200);
    expect(current.json()).toMatchObject({ planVersionId: f.plan.id, state: 'AVAILABLE' });
    await fixture.admin.query('REVOKE EXECUTE ON FUNCTION app.read_caregiver_execution(uuid, uuid) FROM xiaoshuyin_app');
    try {
      const failed = await expectReadOnly(f, () => activeTasks(f));
      expect(failed.statusCode, failed.body).toBe(500);
      expect(failed.json().code).toBe('INTERNAL_ERROR');
    } finally {
      await fixture.admin.query('GRANT EXECUTE ON FUNCTION app.read_caregiver_execution(uuid, uuid) TO xiaoshuyin_app');
    }
    const revoked = await revokeConsent(fixture.api, f.manager.token, randomUUID(), f.consentId!);
    expect(revoked.statusCode, revoked.body).toBe(200);
    const hidden = await expectReadOnly(f, () => activeTasks(f));
    expect(hidden.statusCode, hidden.body).toBe(200);
    expect(hidden.json()).toEqual({ view: taskView, state: 'UNAVAILABLE' });
  });

  it('RE2 rejects ambiguous selectors on both reads with the original error contract', async () => {
    const f = await activeFixture();
    for (const [path, view] of [[taskPath(f.caseId), taskView], [followupPath(f.caseId), returnView]]) {
      for (const query of ['', '?view=UNKNOWN', `?view=${view}&view=${view}`,
        `?view=${view}&planVersionId=${f.plan.id}`, `?view=${view}&extra=1`,
        `?planVersionId=${f.plan.id}&planVersionId=${f.plan.id}`]) {
        const invalid = await request({ url: path + query, headers: auth(f.manager.token) });
        expect(invalid.statusCode, invalid.body).toBe(422);
        expect(invalid.json().code).toBe('VALIDATION_ERROR');
      }
    }
  });

  it('RE1 reads the settled return from Case ID, and opens the exact Plan before its due time', async () => {
    const f = await activeFixture();
    const { review } = await open(f);
    const utc = new Date(Date.now() + 8 * 86400000).toISOString().replace(/\.\d{3}Z$/, '.157349Z');
    const timezone = 'Asia/Kolkata';
    const local = new Date(Date.parse(utc) + 330 * 60_000).toISOString();
    const dueAt = local.replace(/\.\d{3}Z$/, '.157349+05:30');
    const continued = await mutate(f, { ...completeBody(f, review, 'CONTINUE'), nextReview: { dueAt, timezone } }, headers(f, review.caseVersion));
    expect(continued.statusCode, continued.body).toBe(200);
    await relogin(f);
    const stored = await effects(f);
    const legacy = await request({ url: `${followupPath(f.caseId)}?view=CURRENT_CONFIRMED_RETURN`, headers: auth(f.manager.token) });
    expect(legacy.statusCode, legacy.body).toBe(200);
    expect(legacy.json()).toEqual({
      view: 'CURRENT_CONFIRMED_RETURN', state: 'SCHEDULED', dueAt: utc, timezone, trackingMode: 'USER_INITIATED_RETURN',
    });
    const entry = await expectReadOnly(f, () => reviewEntry(f));
    expect(entry.statusCode, entry.body).toBe(200);
    const planVersionId = entry.json().planVersionId as string;
    expect(entry.json()).toEqual({
      view: returnView, state: 'SCHEDULED', dueAt: utc, timezone, trackingMode: 'USER_INITIATED_RETURN', planVersionId: f.plan.id,
    });
    expect(entry.headers.etag).toBe(`"case-v${stored.kase.version}"`);
    expect(entry.headers['cache-control']).toBe('no-store');
    const openHeaders = { ...commandHeaders(f.manager.token), 'if-match': entry.headers.etag };
    const payload = { operation: 'OPEN', planVersionId };
    const opened = await mutate(f, payload, openHeaders);
    expect(opened.statusCode, opened.body).toBe(200);
    expect(opened.json()).toMatchObject({ version: 1, trigger: 'MANUAL', planVersionId, review_scope: 'CASE_OVERALL' });
    const unavailable = await expectReadOnly(f, () => reviewEntry(f));
    expect(unavailable.statusCode, unavailable.body).toBe(200);
    expect(unavailable.json()).toEqual({ view: returnView, state: 'UNAVAILABLE' });
    const resolution = await request({ url: `/api/v1/cases/${f.caseId}/reviews?view=VOLUNTARY_PAUSE`, headers: auth(f.manager.token) });
    expect(resolution.statusCode, resolution.body).toBe(200);
    expect(resolution.json()).toMatchObject({ plan: { id: planVersionId }, target: { review: { id: opened.json().id, version: 1 } } });
    const history = await request({ url: `/api/v1/cases/${f.caseId}/reviews?planVersionId=${planVersionId}&view=FULL_HISTORY`,
      headers: auth(f.manager.token) });
    expect(history.statusCode, history.body).toBe(200);
    expect(history.json().items).toContainEqual(opened.json());
    const replay = await mutate(f, payload, openHeaders);
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toEqual(opened.json());
  });

  it('RE2 hides the Review entry when a legacy Case-wide reservation still blocks OPEN', async () => {
    const f = await activeFixture();
    const { review } = await open(f);
    const continued = await mutate(f, completeBody(f, review, 'CONTINUE'), headers(f, review.caseVersion));
    expect(continued.statusCode, continued.body).toBe(200);
    await relogin(f);
    const scheduled = await reviewEntry(f);
    expect(scheduled.statusCode, scheduled.body).toBe(200);
    expect(scheduled.json()).toMatchObject({ state: 'SCHEDULED', planVersionId: f.plan.id });

    // The generic CASE_OVERALL shape accepted before caregiver snapshots,
    // also used by RO14. It reserves OPEN without changing the Case phase.
    const reservation = randomUUID();
    await fixture.admin.query(`INSERT INTO reviews
      (review_id,version,family_id,case_id,review_scope,plan_version_id,plan_version,plan_content_hash,
       uncertainty,reviewer_source,opened_at)
      VALUES ($1,1,$2,$3,'CASE_OVERALL',$4,$5,$6,'[]',$7,clock_timestamp())`,
    [reservation, f.familyId, f.caseId, f.plan.id, f.plan.version, f.plan.contentHash, f.manager.personId]);
    const before = await effects(f);
    expect(before.kase).toMatchObject({ phase: 'EXECUTION', version: continued.json().caseVersion });
    expect(before.reviews).toContainEqual(expect.objectContaining({
      review_id: reservation, case_overall_open_snapshot: null, completed_at: null,
    }));
    const rejected = await mutate(f, { operation: 'OPEN', planVersionId: f.plan.id },
      { ...commandHeaders(f.manager.token), 'if-match': scheduled.headers.etag });
    expect(rejected.statusCode, rejected.body).toBe(409);
    expect(rejected.json().code).toBe('REVIEW_ALREADY_OPEN');
    const stale = await mutate(f, { operation: 'OPEN', planVersionId: f.plan.id },
      headers(f, continued.json().caseVersion - 1));
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json().code).toBe('STALE_CASE_VERSION');
    const legacy = await request({ url: `${followupPath(f.caseId)}?view=CURRENT_CONFIRMED_RETURN`, headers: auth(f.manager.token) });
    expect(legacy.statusCode, legacy.body).toBe(200);
    expect(legacy.json()).toMatchObject({ view: 'CURRENT_CONFIRMED_RETURN', state: 'SCHEDULED' });
    const history = await fixture.history(f, true);
    expect(history.statusCode, history.body).toBe(200);
    expect(history.json().items.map((item: { id: string }) => item.id)).toEqual([review.id, review.id]);
    const hidden = await expectReadOnly(f, () => reviewEntry(f));
    expect(hidden.statusCode, hidden.body).toBe(200);
    expect(hidden.json()).toEqual({ view: returnView, state: 'UNAVAILABLE' });
    expect(hidden.headers.etag).toBe(scheduled.headers.etag);
    expect(await effects(f)).toEqual(before);
  });

  it('RE4 reads reservation states only with the current signed Case and Plan scope', async () => {
    const f = await activeFixture();
    const other = await activeFixture();
    const { rows: [account] } = await fixture.admin.query('SELECT session_epoch FROM public.accounts WHERE id=$1',
      [f.manager.accountId]);
    const protocol = 'xiaoshuyin.phase4.caregiver-case-review.read.v1';
    const keyId = process.env.CAREGIVER_DRAFT_COMMIT_KEY_ID!;
    const signingKey = createHmac('sha256', Buffer.from(process.env.CAREGIVER_DRAFT_COMMIT_KEY!, 'hex'))
      .update(`${protocol}:signing-key`).digest();
    const scoped = <T>(run: Parameters<typeof withRlsTransaction<T>>[2]) =>
      withRlsTransaction(fixture.pool, { ...f.manager, familyId: f.familyId, purpose: 'FAMILY_MANAGEMENT' }, run);

    const signRead = async (tx: Parameters<typeof readCaregiverCaseReviewReservation>[0],
      caseVersion: number, caseId = f.caseId, planVersionId = f.plan.id,
    ) => {
      const { rows: [clock] } = await tx.query(`SELECT pg_current_xact_id()::text AS transaction_id,
        clock_timestamp() AS issued_at, uuidv7() AS result_id`);
      const request = { familyId: f.familyId, caseId, operation: 'READ', planVersionId };
      const issuedAt = clock.issued_at.getTime();
      const payload = canonicalJson({ protocol, operation: 'CASE_READ', transactionId: clock.transaction_id,
        accountId: f.manager.accountId, personId: f.manager.personId, familyId: f.familyId, caseId,
        purpose: 'FAMILY_MANAGEMENT', sessionEpoch: account.session_epoch,
        sessionExpiresAt: new Date(issuedAt + 60_000).toISOString(), expectedCaseVersion: caseVersion, planVersionId,
        requestCanonical: canonicalJson(request), requestHash: hashPayload(request), idempotencyKeyHash: hashPayload(''),
        issuedAt: new Date(issuedAt).toISOString(), expiresAt: new Date(issuedAt + 20_000).toISOString(),
        resultId: clock.result_id, snapshot: null });
      const mac = createHmac('sha256', signingKey).update(`${protocol}:${keyId}:${payload}`).digest();
      return { keyId, payload, mac };
    };

    await expect(scoped(async tx => readCaregiverCaseReviewReservation(tx, await signRead(tx, f.plan.caseVersion))))
      .resolves.toBe('NONE');
    await expect(scoped(async tx => readCaregiverCaseReviewReservation(tx, await signRead(tx, f.plan.caseVersion + 1))))
      .rejects.toMatchObject({ code: 'P4R07' });
    await expect(scoped(async tx => readCaregiverCaseReviewReservation(tx, await signRead(tx, f.plan.caseVersion, f.caseId, other.plan.id))))
      .rejects.toMatchObject({ code: 'P4R04' });
    await expect(scoped(async tx => readCaregiverCaseReviewReservation(tx, await signRead(tx, other.plan.caseVersion, other.caseId, other.plan.id))))
      .rejects.toMatchObject({ code: 'P4R04' });
    const otherTransaction = await scoped(tx => signRead(tx, f.plan.caseVersion));
    await expect(scoped(tx => readCaregiverCaseReviewReservation(tx, otherTransaction))).rejects.toMatchObject({ code: '42501' });
    await expect(scoped(tx => readCaregiverCaseReviewReservation(tx, { ...otherTransaction, mac: Buffer.alloc(0) })))
      .rejects.toMatchObject({ code: '42501' });

    await open(other);
    await expect(scoped(async tx => readCaregiverCaseReviewReservation(tx, await signRead(tx, f.plan.caseVersion))))
      .resolves.toBe('NONE');
    const { review } = await open(f);
    await expect(scoped(async tx => readCaregiverCaseReviewReservation(tx, await signRead(tx, review.caseVersion))))
      .resolves.toBe('PENDING_SNAPSHOT');
    const continued = await mutate(f, completeBody(f, review, 'CONTINUE'), headers(f, review.caseVersion));
    expect(continued.statusCode, continued.body).toBe(200);
    await expect(scoped(async tx => readCaregiverCaseReviewReservation(tx, await signRead(tx, continued.json().caseVersion))))
      .resolves.toBe('NONE');

    const reservationReader = 'app.read_caregiver_case_review_reservation(text,text,bytea)';
    await fixture.admin.query(`REVOKE EXECUTE ON FUNCTION ${reservationReader} FROM xiaoshuyin_app`);
    try {
      const failed = await expectReadOnly(f, () => reviewEntry(f));
      expect(failed.statusCode, failed.body).toBe(500);
      expect(failed.json().code).toBe('INTERNAL_ERROR');
    } finally {
      await fixture.admin.query(`GRANT EXECUTE ON FUNCTION ${reservationReader} TO xiaoshuyin_app`);
    }
    const allowed = await expectReadOnly(f, () => reviewEntry(f));
    expect(allowed.statusCode, allowed.body).toBe(200);
    expect(allowed.json()).toMatchObject({ state: 'SCHEDULED', planVersionId: f.plan.id });
  });

  it('RE1 opens one DUE Review after the database clock reaches the persisted CONTINUE', async () => {
    const f = await activeFixture(false, false, undefined, false, true);
    const first = await open(f);
    const initial = await mutate(f, completeBody(f, first.review, 'CONTINUE'), headers(f, first.review.caseVersion));
    expect(initial.statusCode, initial.body).toBe(200);
    const former = await reviewEntry(f);
    expect(former.statusCode, former.body).toBe(200);
    const second = await open(f, initial.json().caseVersion);
    const { rows: [clock] } = await fixture.admin.query(`SELECT to_char((clock_timestamp()+interval '5 seconds') AT TIME ZONE 'UTC',
      'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS due`);
    const utc = clock.due as string;
    const timezone = 'Asia/Kolkata';
    const local = Temporal.Instant.from(utc).toZonedDateTimeISO(timezone).toString({ timeZoneName: 'never' });
    const settled = await mutate(f, { ...completeBody(f, second.review, 'CONTINUE'), nextReview: { dueAt: local, timezone } },
      headers(f, second.review.caseVersion));
    expect(settled.statusCode, settled.body).toBe(200);
    await relogin(f);

    const stale = await mutate(f, { operation: 'OPEN', planVersionId: former.json().planVersionId },
      { ...commandHeaders(f.manager.token), 'if-match': former.headers.etag });
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json().code).toBe('STALE_CASE_VERSION');
    const entry = await expectReadOnly(f, () => reviewEntry(f));
    expect(entry.statusCode, entry.body).toBe(200);
    const target = entry.json();
    expect(target).toEqual({ view: returnView, state: 'SCHEDULED', dueAt: utc, timezone,
      trackingMode: 'USER_INITIATED_RETURN', planVersionId: f.plan.id });
    const settledEffects = await effects(f);
    const schedule = settledEffects.schedules.at(-1);
    expect(schedule).toMatchObject({ status: 'SCHEDULED', timezone, plan_version_id: target.planVersionId });
    const job = settledEffects.jobs.find((entry: { data: { scheduleId: string } }) => entry.data.scheduleId === schedule.id);
    expect(job.state).toBe('created');
    const { rows: [precision] } = await fixture.admin.query(`SELECT s.due_at=$2::timestamptz AS exact_due,
      j.start_after=s.due_at AS exact_job FROM case_followup_schedules s
      JOIN pgboss.job j ON j.id=$3 WHERE s.id=$1`, [schedule.id, target.dueAt, job.id]);
    expect(precision).toEqual({ exact_due: true, exact_job: true });
    await fixture.admin.query(`SELECT pg_sleep(greatest(0, extract(epoch FROM (due_at-clock_timestamp()))))
      FROM case_followup_schedules WHERE id=$1`, [schedule.id]);
    const payload = { operation: 'OPEN', planVersionId: target.planVersionId };
    const concurrent = await Promise.all([1, 2].map(() => mutate(f, payload,
      { ...commandHeaders(f.manager.token), 'if-match': entry.headers.etag })));
    expect(concurrent.map(result => result.statusCode).sort()).toEqual([200, 409]);
    expect(concurrent.find(result => result.statusCode === 200)!.json()).toMatchObject({
      trigger: 'DUE', planVersionId: target.planVersionId, version: 1, review_scope: 'CASE_OVERALL',
    });
    const after = await effects(f);
    expect(after.reviews).toHaveLength(settledEffects.reviews.length + 1);
    expect(after.schedules.at(-1)).toMatchObject({ id: schedule.id, status: 'CANCELLED' });
    expect(after.jobs).toContainEqual(expect.objectContaining({ id: job.id, state: 'cancelled' }));
  });
});
