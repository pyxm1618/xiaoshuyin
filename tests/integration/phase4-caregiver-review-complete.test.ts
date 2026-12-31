import { registerCaregiverReviewCompleteFixture, owners, publications, type ActiveFixture, type NextAction } from '../support/caregiver-review-complete-fixture.js';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { buildApp } from '../../apps/server/api/src/app.js';
import { canonicalJson, hashPayload } from '../../packages/domain/src/idempotency.js';
import { createInterventionDefinitionCandidate } from '../../apps/server/api/src/services/intervention-definitions.js';
import { enterSafetyHold } from '../../apps/server/api/src/safety/enter-safety-hold.js';
import { signToken } from '../../apps/server/api/src/auth/session-token.js';
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import { recordObservation, recordStatement, runSafetyPrecheck, type ApprovedPolicyIdentity } from '@xiaoshuyin/domain';
import { auth, commandHeaders, createFamily, createMember, login, revokeConsent, type LoginResult } from '../setup/api.js';
import { createCase } from '../setup/participation.js';
import { interventionSemantic, TEST_ONLY_QUALIFICATION_PROVIDER } from '../support/intervention.js';
import { createPublicationRegistryLedger, publishProtectedIntervention, readIsolatedProtectedGoal,
  type ProtectedPublication } from '../support/protected-publication.js';


describe('T007 CASE_OVERALL complete and three real follow-throughs', () => {
  const fixture = registerCaregiverReviewCompleteFixture();
  const { activeFixture, request, headers, mutate, history, open, completeBody, effects, publishFixtureRelease } = fixture;

  async function independentEffects(f: ActiveFixture) {
    return (await fixture.admin.query(`SELECT
      (SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY c.id),'[]') FROM checkins c WHERE c.case_id=$1) AS checkins,
      (SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY c.id),'[]') FROM digital_use_contract_versions c WHERE c.case_id=$1) AS contracts,
      (SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.id),'[]') FROM scene_artifacts a WHERE a.case_id=$1) AS artifacts,
      (SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id),'[]') FROM digital_use_target_items t WHERE t.case_id=$1) AS targets,
      (SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]') FROM reviews r WHERE r.case_id=$1 AND r.review_scope<>'CASE_OVERALL') AS "streamReviews",
      (SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.id),'[]') FROM assertions a WHERE a.case_id=$1) AS assertions,
      (SELECT coalesce(jsonb_agg(to_jsonb(o) ORDER BY o.id),'[]') FROM observations o WHERE o.case_id=$1) AS observations`, [f.caseId])).rows[0];
  }

  async function source(f: ActiveFixture, kind: 'SELF_STATEMENT' | 'GUARDIAN_OBSERVATION' | 'GUARDIAN_RELAY', valueState: 'UNKNOWN' | 'DECLINED' = 'UNKNOWN') {
    return withRlsTransaction(fixture.pool, { ...f.manager, familyId: f.familyId, purpose: 'FAMILY_MANAGEMENT' }, tx => {
      const ctx = { familyId: f.familyId, caseId: f.caseId, actorAccountId: f.manager.accountId,
        actorPersonId: f.manager.personId, purpose: 'FAMILY_MANAGEMENT' as const };
      const draft = { subjectPersonId: kind === 'SELF_STATEMENT' ? f.manager.personId : f.childId,
        sourcePersonId: f.manager.personId, sourceKind: kind, occurredTimeState: 'UNKNOWN' as const,
        confirmationStatus: 'UNCONFIRMED' as const, content: 'TEST_ONLY 本人转述或观察；不替孩子确认。' };
      return kind !== 'GUARDIAN_OBSERVATION' ? recordStatement(tx, ctx, draft)
        : recordObservation(tx, ctx, { ...draft, observationCode: `test_only.t007.complete.${randomUUID()}`, value: { state: valueState } });
    });
  }

  async function report(f: ActiveFixture, extra: Record<string, unknown> = {}) {
    const result = await request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/checkins`, headers: headers(f), payload: {
      clientSubmissionId: randomUUID(), planVersionId: f.plan.id, executionState: 'UNKNOWN', barriers: [], observedChanges: [], newConcerns: [], sourceRefs: [], ...extra } });
    expect(result.statusCode, result.body).toBe(201);
    return result.json();
  }

  const propagate = (f: ActiveFixture, dependency: unknown) => withRlsTransaction(fixture.pool,
    { ...f.manager, familyId: f.familyId, purpose: 'FAMILY_MANAGEMENT' }, async tx =>
      (await tx.query('SELECT app.propagate_downstream_dependency_review($1,$2,$3::jsonb) AS effects',
        [f.familyId, f.caseId, JSON.stringify(dependency)])).rows[0].effects);

  async function hold(f: ActiveFixture) {
    const { rows: [kase] } = await fixture.admin.query('SELECT version,status FROM cases WHERE id=$1', [f.caseId]);
    const identity: ApprovedPolicyIdentity = { policyRef: 'TEST_ONLY:T007:complete-safety', policyVersion: '1', ruleRef: 'TEST_ONLY:T007:complete-safety-rule', ruleVersion: '1' };
    return enterSafetyHold(fixture.pool, { accountId: f.manager.accountId, personId: f.manager.personId, caseId: f.caseId, expectedCaseVersion: kase.version,
      idempotencyKey: randomUUID(), trustedPolicyIdentity: identity, decision: runSafetyPrecheck({
        case: { caseId: f.caseId, status: kase.status, version: kase.version }, trustedPolicyIdentity: identity,
        approvedEvaluation: { ...identity, outcome: 'HOLD_REQUIRED', riskCategoryRef: 'TEST_ONLY:T007:complete-risk', evidenceRefs: [{ kind: 'EVIDENCE', ref: f.messageId }] } }) });
  }

  async function waitForDatabaseWaiter(blockingPid: number) {
    for (let attempt = 0; attempt < 200; attempt++) {
      const { rows: [wait] } = await fixture.admin.query('SELECT EXISTS(SELECT FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS blocked', [blockingPid]);
      if (wait.blocked) return;
      await delay(15);
    }
    throw new Error('Complete did not reach the expected PostgreSQL lock');
  }

  function observeCompletionNotice(f: ActiveFixture, message: string) {
    let reached = false;
    let client: pg.PoolClient | undefined;
    const observe = (notice: { message: string }) => { if (notice.message === message) reached = true; };
    f.authority.beforeRule = async tx => {
      delete f.authority.beforeRule;
      client = tx;
      tx.on('notice', observe);
    };
    return { get reached() { return reached; }, dispose() { client?.removeListener('notice', observe); } };
  }

  const tasks = (f: ActiveFixture) => request({ url: `/api/v1/cases/${f.caseId}/tasks?planVersionId=${f.plan.id}`, headers: auth(f.manager.token) });
  const followups = (f: ActiveFixture) => request({ url: `/api/v1/cases/${f.caseId}/followups?planVersionId=${f.plan.id}`, headers: auth(f.manager.token) });
  async function expectRejected(f: ActiveFixture, payload: unknown, code: string, status = 409, h = headers(f)) {
    const before = await effects(f);
    const rejected = await mutate(f, payload, h);
    expect(rejected.statusCode, rejected.body).toBe(status);
    expect(rejected.json().code).toBe(code);
    expect(await effects(f)).toEqual(before);
    return rejected;
  }

  it('does not carry CONTINUE feasibility across an unrelated Case revision', async () => {
    const f = await activeFixture();
    const original = await open(f);
    const result = await mutate(f, completeBody(f, original.review, 'CONTINUE'), headers(f, original.review.caseVersion));
    expect(result.statusCode).toBe(200);
    const changed = await fixture.admin.query('UPDATE cases SET version=version+1 WHERE id=$1 AND version=$2',
      [f.caseId, result.json().caseVersion]);
    expect(changed.rowCount).toBe(1);
    const stale = await request({ url: `/api/v1/plans/${f.plan.id}`, headers: auth(f.manager.token) });
    expect(stale.statusCode).toBe(200);
    expect(stale.json().reviewState).toBe('NEEDS_REVIEW');
    expect(stale.json()).not.toHaveProperty('feasibility');
  });

  it.each(['CONTINUE', 'ADJUST_PLAN', 'REASSESS'] as const)('TC-AS01 commits %s and exact version-2 history, preserving OPEN and old receipts', async action => {
    const f = await activeFixture();
    const original = await open(f);
    const before = await effects(f);
    const payload = completeBody(f, original.review, action);
    const h = headers(f, original.review.caseVersion);
    const completed = await mutate(f, payload, h);
    expect(completed.statusCode, completed.body).toBe(200);
    const receipt = completed.json();
    expect(receipt).toMatchObject({ id: original.review.id, version: 2, caseVersion: original.review.caseVersion + 1,
      nextAction: action, completionBasis: { rationale: payload.rationale, sourceRefs: payload.sourceRefs },
      completedAt: expect.any(String), planSnapshot: original.review.planSnapshot,
      executionSnapshot: original.review.executionSnapshot, formulationSnapshot: original.review.formulationSnapshot });
    expect(receipt).not.toHaveProperty('assessmentStatus');
    expect(receipt.uncertainty).not.toContain('NOT_ASSESSED');
    expect((await history(f)).json()).toEqual({ planVersionId: f.plan.id, items: [original.review] });
    expect((await history(f, true)).json()).toEqual({ planVersionId: f.plan.id, items: [original.review, receipt] });
    const replay = await mutate(f, payload, h);
    expect(replay.statusCode, replay.body).toBe(200); expect(replay.json()).toEqual(receipt);
    const openReplay = await mutate(f, original.payload, original.headers);
    expect(openReplay.statusCode, openReplay.body).toBe(200); expect(openReplay.json()).toEqual(original.review);
    const after = await effects(f);
    expect(after.reviews[1].outcome_candidate).toBe('UNKNOWN');
    expect(after.kase).toMatchObject({ phase: ({ CONTINUE: 'EXECUTION', ADJUST_PLAN: 'PLANNING', REASSESS: 'ASSESSMENT' } as const)[action], status: 'OPEN' });
    expect(after.reviews[0].case_overall_open_snapshot).toEqual(before.reviews[0].case_overall_open_snapshot);
    expect(after.receipts.filter((r: any) => r.command_type !== 'CASE_COMPLETE_REVIEW')).toEqual(before.receipts);
    expect(after.plans[0].content_hash).toBe(before.plans[0].content_hash);
    expect(after.plans[0].tasks).toEqual(before.plans[0].tasks);
    if (action === 'CONTINUE') {
      expect(after.plans).toEqual(before.plans); expect(after.tasks).toEqual(before.tasks);
      expect(after.schedules).toHaveLength(2); expect(after.jobs).toHaveLength(2);
      expect(after.schedules[0]).toEqual(before.schedules[0]);
      expect(after.schedules[1]).toMatchObject({ plan_version_id: f.plan.id, schedule_revision: 2,
        timezone: payload.nextReview!.timezone, status: 'SCHEDULED',
        review_id: receipt.id, review_version: 2, tracking_mode: 'USER_INITIATED_RETURN' });
      // PostgreSQL JSON uses +00:00; HTTP uses Z. Compare the exact instant,
      // never a local wall clock or a newly calculated/defaulted due date.
      expect(new Date(after.schedules[1].due_at).toISOString()).toBe(payload.nextReview!.dueAt);
      const returning = await login(fixture.api, f.signInCode);
      const continued = await request({ url: `/api/v1/plans/${f.plan.id}`, headers: auth(returning.token) });
      expect(continued.statusCode).toBe(200);
      expect(continued.json()).toMatchObject({ id: f.plan.id, caseVersion: receipt.caseVersion,
        status: 'ACTIVE', reviewState: 'CURRENT', feasibility: { answer: 'CAN_EXECUTE' } });
      const resumed = { ...f, manager: returning };
      const next = await mutate(resumed, { operation: 'OPEN', planVersionId: f.plan.id }, headers(resumed, receipt.caseVersion));
      expect(next.statusCode, next.body).toBe(200); expect(next.json().id).not.toBe(receipt.id);
    } else if (action === 'ADJUST_PLAN') {
      expect(after.plans[0].status).toBe('PAUSED'); expect(after.tasks.every((t: any) => t.state === 'PAUSED')).toBe(true);
    } else {
      for (const key of ['plans', 'interventions', 'goals', 'formulations', 'tasks']) {
        expect(after[key].every((r: any) => r.review_state === 'NEEDS_REVIEW'), key).toBe(true);
      }
      expect(after.goals[0]).toMatchObject({ lifecycle_status: 'ACTIVE', confirmation_state: 'CONFIRMED' });
    }
  });

  it.each(['CONTINUE', 'ADJUST_PLAN', 'REASSESS'] as const)('TC-AS01/06 completes %s with accepted history larger than the credential envelope, without trimming evidence', async action => {
    const f = await activeFixture();
    const reports = [];
    for (let index = 0; index < 8; index++) {
      reports.push(await report(f, { observedChanges: [`${index}-${'记录'.repeat(25_000)}`] }));
    }
    const execution = await tasks(f);
    expect(execution.statusCode, execution.body.slice(0, 400)).toBe(200);
    expect(Buffer.byteLength(execution.body, 'utf8')).toBeGreaterThan(1_048_576);
    const original = await open(f);
    expect(hashPayload(original.review.executionSnapshot)).toBe(hashPayload(execution.json()));
    const before = await independentEffects(f);
    let credentialBytes = 0; let privateBytes = 0; let observed = false;
    f.authority.beforeRule = async (tx, input) => {
      expect(hashPayload(input.snapshot.executionSnapshot)).toBe(hashPayload(execution.json()));
      expect(input.snapshot.checkinRefs).toEqual(reports.map(row => ({ type: 'CHECKIN', id: row.id })));
      if (observed) return; observed = true;
      const query = tx.query.bind(tx);
      tx.query = ((text: any, values: any) => {
        if (typeof text !== 'string' || !text.includes('app.complete_caregiver_case_review')) return query(text, values);
        tx.query = query as typeof tx.query;
        credentialBytes = Buffer.byteLength(values[1], 'utf8');
        privateBytes = Buffer.byteLength(values[3], 'utf8');
        return query(text, values);
      }) as typeof tx.query;
    };
    const payload = completeBody(f, original.review, action);
    const h = headers(f, original.review.caseVersion);
    const completed = await mutate(f, payload, h);
    expect(completed.statusCode, completed.body.slice(0, 400)).toBe(200);
    expect(credentialBytes).toBeGreaterThan(0); expect(credentialBytes).toBeLessThanOrEqual(1_048_576);
    expect(privateBytes).toBeGreaterThan(1_048_576);
    expect(hashPayload(completed.json().executionSnapshot)).toBe(hashPayload(original.review.executionSnapshot));
    expect(hashPayload((await mutate(f, payload, h)).json())).toBe(hashPayload(completed.json()));
    expect(hashPayload((await mutate(f, original.payload, original.headers)).json())).toBe(hashPayload(original.review));
    const read = await history(f, true);
    expect(read.statusCode, read.body.slice(0, 400)).toBe(200);
    expect(hashPayload(read.json().items)).toBe(hashPayload([original.review, completed.json()]));
    expect(await independentEffects(f)).toEqual(before);
  }, 60_000);

  it('TC-AS02 reads the explicitly confirmed DST instant and never defaults a missing or invalid next node', async () => {
    const f = await activeFixture(); const original = await open(f);
    const h = headers(f, original.review.caseVersion);
    const valid = completeBody(f, original.review, 'CONTINUE');
    const instant = new Date(Date.now() + 8 * 86400000).toISOString();
    // A full RFC 3339 instant disambiguates the wall clock; an IANA DST zone
    // remains the user's zone, not a server-local offset or a fixed-day default.
    const offsetInstant = new Date(Date.parse(instant) - 5 * 3600000).toISOString().replace('Z', '-05:00');
    const invalid: unknown[] = [
      { ...valid, nextReview: undefined }, { ...valid, nextReview: {} },
      { ...valid, nextReview: { dueAt: instant } }, { ...valid, nextReview: { timezone: 'America/New_York' } },
      { ...valid, nextReview: { dueAt: '2026-03-08T02:30:00', timezone: 'America/New_York' } },
      { ...valid, nextReview: { dueAt: '2026-11-01T01:30:00', timezone: 'America/New_York' } },
      { ...valid, nextReview: { dueAt: '2026-02-30T01:00:00Z', timezone: 'America/New_York' } },
      { ...valid, nextReview: { dueAt: instant, timezone: 'America/New_York', channel: 'WECHAT' } },
      ...(['ADJUST_PLAN', 'REASSESS'] as const).map(requestedNextAction => ({ ...valid, requestedNextAction })),
      { ...original.payload, nextReview: valid.nextReview },
    ];
    for (const body of invalid) await expectRejected(f, body, 'VALIDATION_ERROR', 422, h);
    for (const nextReview of [
      { dueAt: new Date(Date.now() - 1000).toISOString(), timezone: 'Asia/Shanghai' },
      { dueAt: instant, timezone: 'Not/AZone' },
      { dueAt: new Date(Date.now() + 86400000).toISOString(), timezone: 'Asia/Shanghai' },
    ]) await expectRejected(f, { ...valid, nextReview }, 'REVIEW_EVIDENCE_UNVERIFIED', 409, h);
    const completed = await mutate(f, { ...valid, nextReview: { dueAt: offsetInstant, timezone: 'America/New_York' } }, h);
    expect(completed.statusCode, completed.body).toBe(200);
    const read = await followups(f); expect(read.statusCode, read.body).toBe(200);
    expect(read.json().items).toHaveLength(2);
    expect(read.json().items[0]).toMatchObject({ revision: 1, status: 'CANCELLED' });
    expect(read.json().items[1]).toMatchObject({ revision: 2, reviewAt: instant, trackingMode: 'USER_INITIATED_RETURN', status: 'SCHEDULED' });
    const persisted = await effects(f);
    expect(persisted.schedules[1].timezone).toBe('America/New_York');
    const job = persisted.jobs.find((j: any) => j.data.scheduleId === read.json().items[1].id);
    expect(new Date(job.start_after).toISOString()).toBe(instant);
    expect(job).toMatchObject({ state: 'created', data: { scheduleId: read.json().items[1].id, scheduleRevision: 2 } });
  });

  it.each([
    ['000001', 'Asia/Shanghai'], ['106456', 'America/New_York'], ['999999', 'Asia/Shanghai'],
  ] as const)('TC-AS02 preserves confirmed microseconds .%s through the same-transaction schedule, job and replay (%s)', async (fraction, timezone) => {
    const f = await activeFixture(); const original = await open(f);
    // Explicit TEST_ONLY user choices, not a production cadence/default. The
    // extra day keeps every fractional boundary after the original Plan date.
    const utc = new Date(Date.now() + 9 * 86400000).toISOString().replace(/\.\d{3}Z$/, `.${fraction}Z`);
    const dueAt = timezone === 'America/New_York'
      ? Temporal.Instant.from(utc).toZonedDateTimeISO(timezone).toString({ timeZoneName: 'never' }) : utc;
    const payload = { ...completeBody(f, original.review, 'CONTINUE'), nextReview: { dueAt, timezone } };
    const h = headers(f, original.review.caseVersion); const before = await effects(f);
    const completed = await mutate(f, payload, h);
    if (completed.statusCode !== 200) expect(await effects(f)).toEqual(before);
    expect(completed.statusCode, completed.body).toBe(200);
    const receipt = completed.json();
    expect(receipt).toMatchObject({ id: original.review.id, version: 2, nextAction: 'CONTINUE',
      caseVersion: original.review.caseVersion + 1, planSnapshot: original.review.planSnapshot });
    const { rows } = await fixture.admin.query(`SELECT s.schedule_revision, s.timezone, s.review_id, s.review_version,
      to_char(s.due_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS exact_due,
      s.due_at=$2::timestamptz AS confirmed_instant, j.start_after=s.due_at AS exact_job_instant,
      j.state, j.data, proof.history_settled, proof.consumed,
      (proof.decision->>'bindingCanonical')::jsonb->'request'->'nextReview' AS confirmation
      FROM case_followup_schedules s JOIN pgboss.job j ON j.name='caregiver-followup'
        AND j.singleton_key=s.id::text||':'||s.schedule_revision::text
      JOIN app.caregiver_case_review_proofs proof ON proof.review_id=s.review_id
        AND proof.review_version=s.review_version AND proof.operation='CASE_COMPLETE_REVIEW'
      WHERE s.case_id=$1 AND s.review_id=$3`, [f.caseId, dueAt, receipt.id]);
    expect(rows).toEqual([{ schedule_revision: 2, timezone, review_id: receipt.id, review_version: 2,
      exact_due: utc, confirmed_instant: true, exact_job_instant: true, state: 'created',
      data: { scheduleId: expect.any(String), scheduleRevision: 2 }, history_settled: true, consumed: true,
      confirmation: payload.nextReview }]);
    const read = await followups(f); expect(read.statusCode, read.body).toBe(200);
    expect(read.json().items[1]).toMatchObject({ id: rows[0].data.scheduleId, revision: 2, reviewAt: utc, status: 'SCHEDULED' });
    const after = await effects(f);
    expect(after.kase).toMatchObject({ phase: 'EXECUTION', version: receipt.caseVersion });
    expect(after.plans).toEqual(before.plans); expect(after.tasks).toEqual(before.tasks);
    expect(after.schedules[0]).toEqual(before.schedules[0]);
    expect(after.jobs.find((job: any) => job.id === before.jobs[0].id)).toEqual(before.jobs[0]);
    expect(after.reviews[0].case_overall_open_snapshot).toEqual(before.reviews[0].case_overall_open_snapshot);
    expect(after.receipts.filter((r: any) => r.command_type === 'CASE_COMPLETE_REVIEW')).toHaveLength(1);
    expect(after.audits.filter((a: any) => a.event_type === 'CAREGIVER_REVIEW_COMPLETED')).toHaveLength(1);
    const replay = await mutate(f, payload, h); expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toEqual(receipt);
    const openReplay = await mutate(f, original.payload, original.headers); expect(openReplay.statusCode, openReplay.body).toBe(200);
    expect(openReplay.json()).toEqual(original.review);
    expect((await history(f, true)).json().items).toEqual([original.review, receipt]);
    expect(await effects(f)).toEqual(after);
  });

  it('TC-AS03 follows ADJUST through an exact successor proposal, fresh feasibility and new confirmation', async () => {
    const f = await activeFixture(); const original = await open(f);
    const before = await effects(f);
    const completed = await mutate(f, completeBody(f, original.review, 'ADJUST_PLAN'), headers(f, original.review.caseVersion));
    expect(completed.statusCode, completed.body).toBe(200);
    const caseVersion = completed.json().caseVersion;
    const stopped = await tasks(f); expect(stopped.statusCode, stopped.body).toBe(200);
    // Existing task reads explicitly project stopped execution as NEEDS_REVIEW;
    // this is not a material dependency event or an in-place history mutation.
    expect(stopped.json().items[0]).toMatchObject({ state: 'PAUSED', reviewState: 'NEEDS_REVIEW' });
    expect((await effects(f)).tasks[0]).toMatchObject({ state: 'PAUSED', review_state: 'CURRENT' });
    const propose = (payload: unknown) => request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/plans/propose`, headers: headers(f, caseVersion), payload });
    const proposal = { interventionInstanceId: f.plan.intervention.interventionInstanceId, goal: f.plan.goal.goal,
      predecessorPlanVersionId: f.plan.id,
      caregiverExecution: { triggerOrCadence: '每晚开始前先简短准备', burden: '三十秒', barrierPlan: '有阻力就先记下来再复盘' },
      reviewAt: new Date(Date.now() + 8 * 86400000).toISOString() };
    for (const predecessorPlanVersionId of [undefined, randomUUID()]) {
      const rejected = await propose({ ...proposal, predecessorPlanVersionId });
      expect(rejected.statusCode, rejected.body).toBe(409); expect(rejected.json().code).toBe('PLAN_VERSION_CONFLICT');
    }
    const draft = await propose(proposal); expect(draft.statusCode, draft.body).toBe(201);
    const next = draft.json();
    expect(next).toMatchObject({ version: f.plan.version + 1, predecessorPlanVersionId: f.plan.id, status: 'DRAFT', confirmation: null, followup: null });
    expect(next.contentHash).not.toBe(f.plan.contentHash);
    expect((await effects(f)).tasks).toEqual((await effects(f)).tasks.filter((t: any) => t.plan_version_id === f.plan.id));
    const confirm = (payload: unknown) => request({ method: 'POST', url: `/api/v1/plans/${next.id}/confirm`, headers: headers(f, caseVersion), payload });
    const oldConfirmation = await confirm({ version: f.plan.version, contentHash: f.plan.contentHash, decision: 'CONFIRM' });
    expect(oldConfirmation.statusCode, oldConfirmation.body).toBe(409);
    const exact = { version: next.version, contentHash: next.contentHash };
    const premature = await confirm({ ...exact, decision: 'CONFIRM' });
    expect(premature.statusCode, premature.body).toBe(409);
    const feasible = await request({ method: 'POST', url: `/api/v1/plans/${next.id}/feasibility`, headers: headers(f, caseVersion), payload: { ...exact, answer: 'CAN_EXECUTE' } });
    expect(feasible.statusCode, feasible.body).toBe(200); expect(feasible.json().outcome).toBe('READY_TO_CONFIRM');
    const activated = await confirm({ ...exact, decision: 'CONFIRM' });
    expect(activated.statusCode, activated.body).toBe(200);
    expect(activated.json()).toMatchObject({ id: next.id, version: next.version, status: 'ACTIVE', predecessorPlanVersionId: f.plan.id,
      confirmation: { actorPersonId: f.manager.personId } });
    expect(activated.json().confirmation).not.toEqual(f.plan.confirmation);
    const after = await effects(f); const old = after.plans.find((p: any) => p.id === f.plan.id);
    expect(old).toMatchObject({ status: 'SUPERSEDED', content_hash: before.plans[0].content_hash, tasks: before.plans[0].tasks });
    expect(after.tasks.filter((t: any) => t.plan_version_id === f.plan.id)).toEqual((await tasks(f)).json().items.map((item: any) =>
      after.tasks.find((t: any) => t.id === item.id)));
    expect(after.tasks.filter((t: any) => t.plan_version_id === next.id).every((t: any) => t.state === 'PENDING')).toBe(true);
    expect(after.schedules.find((s: any) => s.plan_version_id === f.plan.id)).toEqual(before.schedules[0]);
    const oldRead = await request({ url: `/api/v1/plans/${f.plan.id}`, headers: auth(f.manager.token) });
    expect(oldRead.statusCode, oldRead.body).toBe(200);
    expect(oldRead.json()).toMatchObject({ id: f.plan.id, version: f.plan.version, contentHash: f.plan.contentHash, status: 'SUPERSEDED', confirmation: f.plan.confirmation });
    expect((await history(f, true)).json().items).toEqual([original.review, completed.json()]);
  });

  const assessmentFixture = (linked = true, consent = false) =>
    activeFixture(false, false, undefined, consent, false, linked ? 'linked' : 'unrelated');

  it.each(['original', 'corrected', 'propagated'] as const)('RG-AS01 reassesses the exact %s Goal once', async variant => {
    const f = variant === 'propagated' ? await activeFixture() : await assessmentFixture();
    const { review } = await open(f);
    const opened = await effects(f);
    if (variant === 'propagated') {
      // State-only control, independent of the adult A3000 HTTP path.
      expect(await propagate(f, { type: 'DIALOGUE_MESSAGE', id: f.messageId })).toMatchObject({ goalsAffected: 1 });
    } else {
      expect(opened.goals[0].dependency_refs).toContainEqual({ type: 'EVIDENCE', evidence: f.assertion });
      if (variant === 'corrected') await f.correctAssessment();
    }
    const before = await effects(f);
    const independent = await independentEffects(f);
    const goal = before.goals[0];
    const alreadyMarked = variant !== 'original';
    expect(goal.review_state).toBe(alreadyMarked ? 'NEEDS_REVIEW' : 'CURRENT');
    expect(before.kase).toEqual(opened.kase);
    const goalEvents = (rows: any[]) => rows.filter(row => row.event_type === 'GOAL_REVIEW_STATE_CHANGED');
    expect(goalEvents(before.audits)).toHaveLength(alreadyMarked ? 1 : 0);
    expect((await history(f, true)).json().items).toEqual([review]);
    const body = completeBody(f, review, 'REASSESS'); const h = headers(f, review.caseVersion);
    const result = await mutate(f, body, h);
    expect(result.statusCode, result.body).toBe(200);
    const after = await effects(f);
    expect(after.kase).toMatchObject({ phase: 'ASSESSMENT', version: review.caseVersion + 1 });
    expect(after.reviews[0]).toEqual({ ...opened.reviews[0], completed_at: expect.any(String) });
    expect(after.goals).toEqual(alreadyMarked ? before.goals : [{ ...goal, review_state: 'NEEDS_REVIEW', updated_at: expect.any(String) }]);
    expect(goalEvents(after.audits)).toHaveLength(1);
    if (alreadyMarked) expect(goalEvents(after.audits)).toEqual(goalEvents(before.audits));
    const expected = [
      { type: 'FORMULATION', id: before.formulations[0].id, version: before.formulations[0].version },
      ...(alreadyMarked ? [] : [{ type: 'GOAL', id: goal.goal_id, version: goal.version, storageId: goal.id }]),
      { type: 'PLAN_VERSION', id: f.plan.id, version: before.plans[0].version },
      { type: 'INTERVENTION_INSTANCE', id: before.interventions[0].id, definitionVersion: before.interventions[0].intervention_definition_version },
      ...before.tasks.map((task: any) => ({ type: 'TASK', id: task.id, planVersionId: f.plan.id, position: task.position })),
    ].map(target => ({ ...target, effect: 'NEEDS_REVIEW' }));
    for (const group of ['formulations', 'plans', 'interventions', 'tasks']) {
      expect(before[group].length).toBeGreaterThan(0);
      expect(after[group]).toEqual(before[group].map((row: any) => ({ ...row, review_state: 'NEEDS_REVIEW',
        ...(group === 'tasks' ? { state: 'PAUSED' } : {}) })));
    }
    const proof = after.proofs.find((row: any) => row.operation === 'CASE_COMPLETE_REVIEW');
    expect(proof.effects).toHaveLength(expected.length);
    expect(proof.effects).toEqual(expect.arrayContaining(expected));
    expect(after.audits.filter((row: any) => row.event_type === 'CAREGIVER_REVIEW_COMPLETED'))
      .toMatchObject([{ metadata: { effects: proof.effects, reviewId: review.id } }]);
    expect(after.receipts.filter((row: any) => row.command_type === 'CASE_COMPLETE_REVIEW')).toHaveLength(1);
    expect(before.schedules).toMatchObject([{ status: 'CANCELLED', plan_version_id: f.plan.id }]);
    const schedule = before.schedules[0];
    expect(before.jobs).toMatchObject([{ state: 'cancelled', singleton_key: `${schedule.id}:${schedule.schedule_revision}`,
      data: { scheduleId: schedule.id, scheduleRevision: schedule.schedule_revision } }]);
    expect(after.jobs).toEqual(before.jobs); expect(after.schedules).toEqual(before.schedules);
    expect(await independentEffects(f)).toEqual(independent);
    expect((await history(f, true)).json().items).toEqual([review, result.json()]);
    expect((await mutate(f, body, h)).json()).toEqual(result.json());
    await expectRejected(f, { ...body, rationale: '另一项理由' }, 'IDEMPOTENCY_CONFLICT', 409, h);
    expect(await effects(f)).toEqual(after);
  });

  it('RG-AS02 never treats a correction as rule support or as a change to an unrelated Goal', async () => {
    for (const linked of [true, false]) {
      const f = await assessmentFixture(linked); const { review } = await open(f);
      const before = await effects(f); await f.correctAssessment();
      const after = await effects(f);
      expect(after.reviews).toEqual(before.reviews); expect(after.kase).toEqual(before.kase);
      if (!linked) expect(after.goals).toEqual(before.goals);
      else await expectRejected(f, completeBody(f, review, 'CONTINUE'), 'REVIEW_EVIDENCE_UNVERIFIED', 409, headers(f, review.caseVersion));
      f.authority.ruleAvailable = false;
      await expectRejected(f, completeBody(f, review, 'REASSESS'), 'REVIEW_EVIDENCE_UNVERIFIED', 409, headers(f, review.caseVersion));
    }
  });

  it.each([false, true])('RG-AS02 conceals corrected history and command after consent loss, already completed %s', async completed => {
    const f = await assessmentFixture(true, true); const { review } = await open(f);
    await f.correctAssessment();
    const body = completeBody(f, review, 'REASSESS'); const h = headers(f, review.caseVersion);
    if (completed) expect((await mutate(f, body, h)).statusCode).toBe(200);
    const revoked = await revokeConsent(fixture.api, f.manager.token, randomUUID(), f.consentId!);
    expect(revoked.statusCode, revoked.body).toBe(200);
    expect((await history(f, true)).statusCode).toBe(404);
    await expectRejected(f, body, 'CASE_NOT_FOUND', 404, h);
  });

  it('RG-AS03 waits for the adult A3000 correction and rechecks the locked Goal without another audit', async () => {
    const f = await assessmentFixture(); const { review } = await open(f);
    const blocker = await fixture.admin.connect();
    let correction; let submitted;
    try {
      await blocker.query('BEGIN');
      const { rows: [lock] } = await blocker.query('SELECT pg_backend_pid() AS pid FROM goals WHERE case_id=$1 FOR UPDATE', [f.caseId]);
      correction = f.correctAssessment();
      await waitForDatabaseWaiter(lock.pid);
      const { rows: [writer] } = await blocker.query('SELECT pid FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))', [lock.pid]);
      submitted = mutate(f, completeBody(f, review, 'REASSESS'), headers(f, review.caseVersion));
      await waitForDatabaseWaiter(writer.pid);
    } finally { await blocker.query('ROLLBACK'); blocker.release(); }
    await correction;
    const result = await submitted;
    expect(result.statusCode, result.body).toBe(200);
    const after = await effects(f);
    expect(after.audits.filter((row: any) => row.event_type === 'GOAL_REVIEW_STATE_CHANGED')).toHaveLength(1);
    expect(after.proofs.find((row: any) => row.operation === 'CASE_COMPLETE_REVIEW').effects)
      .not.toContainEqual(expect.objectContaining({ type: 'GOAL' }));
  });

  it('RG-AS03 rejects an A3000 correction using the old Case version after REASSESS acquires first', async () => {
    const f = await assessmentFixture(); const { review } = await open(f);
    const reached = Promise.withResolvers<number>(); const resume = Promise.withResolvers<void>();
    f.authority.beforeRule = async tx => {
      reached.resolve((await tx.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
      await resume.promise;
    };
    const submitted = mutate(f, completeBody(f, review, 'REASSESS'), headers(f, review.caseVersion));
    const pid = await Promise.race([reached.promise, submitted.then(r => { throw new Error(`No acquisition: ${r.statusCode}`); })]);
    const correction = f.correctAssessment(409);
    try { await waitForDatabaseWaiter(pid); } finally { resume.resolve(); }
    const result = await submitted;
    expect(result.statusCode, result.body).toBe(200);
    expect(await correction).toMatchObject({ code: 'STALE_CASE_VERSION' });
    const after = await effects(f);
    expect(after.audits.filter((row: any) => row.event_type === 'GOAL_REVIEW_STATE_CHANGED')).toHaveLength(1);
    expect(after.kase.phase).toBe('ASSESSMENT');
  });

  // OPEN normally cancels both rows. Retain them only to exercise the COMPLETE
  // guard under faults, and scope all trigger suppression to this fixture.
  async function retainAtOpen(f: ActiveFixture, scheduleId: string, jobId: string, suppress = '') {
    const name = 'rg_' + randomUUID().replaceAll('-', '');
    const admin = fixture.admin;
    await admin.query(`CREATE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
      CREATE TRIGGER ${name} BEFORE UPDATE ON public.case_followup_schedules FOR EACH ROW
        WHEN (OLD.id='${scheduleId}') EXECUTE FUNCTION public.${name}();
      CREATE TRIGGER ${name} BEFORE UPDATE ON pgboss.job FOR EACH ROW
        WHEN (OLD.id='${jobId}') EXECUTE FUNCTION public.${name}()`);
    const cleanup = () => admin.query(`DROP FUNCTION public.${name}() CASCADE`);
    try {
      const { review } = await open(f);
      await f.correctAssessment();
      if (suppress !== 'schedule') await admin.query(`DROP TRIGGER ${name} ON public.case_followup_schedules`);
      if (suppress !== 'job') await admin.query(`DROP TRIGGER ${name} ON pgboss.job`);
      return { review, cleanup };
    } catch (error) {
      await cleanup();
      throw error;
    }
  }

  it('RG-AS03 compares both directions of the signed set against real plans and schedules', async () => {
    const other = await activeFixture();
    const untouched = await effects(other);
    const f = await assessmentFixture();
    const { schedules: [schedule], jobs: [job] } = await effects(f);
    const { review, cleanup } = await retainAtOpen(f, schedule.id, job.id);
    const client = await fixture.admin.connect();
    try {
      // The writer normally derives its own targets. Inject impossible sets
      // into the installed branch in a rolled-back session, as in RG02.
      await client.query('BEGIN');
      const { rows: [writer] } = await client.query(`SELECT prosrc FROM pg_proc
        WHERE oid='app.complete_caregiver_case_review(text,text,bytea,text)'::regprocedure`);
      const guard = writer.prosrc.split("ELSIF body->>'requestedNextAction'='REASSESS' THEN")[1]?.split('snapshot:=')[0];
      expect(guard).toContain('REVIEW_REASSESSMENT_TARGET_UNAVAILABLE');
      await client.query(`CREATE FUNCTION pg_temp.rg_queue(root uuid,affected jsonb) RETURNS boolean LANGUAGE plpgsql AS $$
        DECLARE plan public.plan_versions; goal public.goals; formulation public.problem_formulations;
        BEGIN
          SELECT * INTO STRICT plan FROM public.plan_versions WHERE id=root;
          SELECT * INTO STRICT goal FROM public.goals WHERE goal_id=plan.goal_id AND version=plan.goal_version
            AND family_id=plan.family_id AND case_id=plan.case_id;
          SELECT * INTO STRICT formulation FROM public.problem_formulations WHERE id=plan.problem_formulation_id
            AND version=plan.problem_formulation_version AND family_id=plan.family_id AND case_id=plan.case_id;
          IF true THEN ${guard}
          RETURN true;
        EXCEPTION WHEN SQLSTATE 'P4R09' THEN RETURN false;
        END $$`);
      const before = await effects(f);
      expect(before.goals[0].review_state).toBe('NEEDS_REVIEW');
      const targets = [
        { type: 'FORMULATION', id: before.formulations[0].id, version: before.formulations[0].version },
        { type: 'PLAN_VERSION', id: f.plan.id, version: before.plans[0].version },
        { type: 'INTERVENTION_INSTANCE', id: before.interventions[0].id, definitionVersion: before.interventions[0].intervention_definition_version },
        ...before.tasks.map((t: any) => ({ type: 'TASK', id: t.id, planVersionId: f.plan.id, position: t.position })),
        { type: 'FOLLOWUP', id: schedule.id, revision: schedule.schedule_revision, planVersionId: f.plan.id },
        { type: 'JOB', id: job.id, revision: schedule.schedule_revision, scheduleId: schedule.id },
      ];
      const valid = async (items: unknown[]) => (await client.query('SELECT pg_temp.rg_queue($1,$2) AS valid',
        [f.plan.id, JSON.stringify(items)])).rows[0].valid;
      expect(await valid(targets)).toBe(true);
      for (const type of ['JOB', 'FOLLOWUP']) {
        const item = targets.find((t: any) => t.type === type);
        const rest = targets.filter((t: any) => t.type !== type);
        expect(await valid(rest)).toBe(false);
        expect(await valid([...targets, item])).toBe(false);
        expect(await valid([...rest, { ...item, revision: item.revision + 1 }])).toBe(false);
        expect(await valid([...rest, { ...item, id: randomUUID() }])).toBe(false);
      }
      await client.query('ROLLBACK');
      const result = await mutate(f, completeBody(f, review, 'REASSESS'), headers(f, review.caseVersion));
      expect(result.statusCode, result.body).toBe(200);
      const proof = (await effects(f)).proofs.find((p: any) => p.operation === 'CASE_COMPLETE_REVIEW');
      expect(proof.decision.targets).toHaveLength(targets.length);
      expect(proof.decision.targets).toEqual(expect.arrayContaining(targets));
      expect(await effects(other)).toEqual(untouched);
    } finally {
      client.release(true);
      await cleanup();
    }
  });

  it.each(['created', 'retry', 'schedule', 'job', 'missing', 'wrong revision', 'wrong due', 'wrong policy',
    'extra field', 'completed', 'cancelled', 'failed', 'history with live', 'history with mismatch', 'other revision'] as const)(
    'RG-AS03 checks retained schedule and queue correspondence for %s', async variant => {
      const f = await assessmentFixture();
      const { schedules: [schedule], jobs: [job] } = await effects(f);
      const { review, cleanup } = await retainAtOpen(f, schedule.id, job.id, variant);
      try {
        const admin = fixture.admin;
        const terminal = ['completed', 'cancelled', 'failed'].includes(variant);
        if (variant.startsWith('history')) {
          const sibling = await activeFixture();
          await open(sibling);
          const [past] = (await effects(sibling)).jobs;
          expect((await admin.query(`UPDATE pgboss.job history SET singleton_key=j.singleton_key,data=j.data,start_after=j.start_after
            FROM pgboss.job j WHERE history.name='caregiver-followup' AND history.id=$1 AND history.state='cancelled'
              AND j.name=history.name AND j.id=$2`, [past.id, job.id])).rowCount).toBe(1);
        }
        const fault = {
          'wrong revision': "data=jsonb_set(data,'{scheduleRevision}','99999')",
          'history with mismatch': "data=jsonb_set(data,'{scheduleRevision}','99999')",
          'wrong due': "start_after=start_after+interval '1 second'",
          'wrong policy': 'policy=NULL',
          'extra field': "data=data||'{\"extra\":1}'::jsonb",
          'other revision': "singleton_key=(data->>'scheduleId')||':99999',data=jsonb_set(data,'{scheduleRevision}','99999')",
          retry: "state='retry'",
        } as Record<string, string>;
        const change = terminal ? `state='${variant}',completed_on=clock_timestamp()` : fault[variant];
        if (change || variant === 'missing') {
          const command = change ? `UPDATE pgboss.job SET ${change}` : 'DELETE FROM pgboss.job';
          expect((await admin.query(`${command} WHERE name='caregiver-followup' AND id=$1 AND state='created'`, [job.id])).rowCount).toBe(1);
        }
        const before = await effects(f);
        expect(before.schedules).toMatchObject([{ id: schedule.id, status: 'SCHEDULED' }]);
        const body = completeBody(f, review, 'REASSESS');
        const h = headers(f, review.caseVersion);
        if (!terminal && !['created', 'retry', 'history with live'].includes(variant)) {
          const original = async () => (await admin.query("SELECT * FROM pgboss.job WHERE name='caregiver-followup' AND id=$1", [job.id])).rows;
          const rows = await original();
          const independent = await independentEffects(f);
          await expectRejected(f, body, 'REVIEW_EVIDENCE_UNVERIFIED', 409, h);
          expect(await original()).toEqual(rows);
          expect(await independentEffects(f)).toEqual(independent);
          return;
        }
        const result = await mutate(f, body, h);
        expect(result.statusCode, result.body).toBe(200);
        const after = await effects(f);
        expect(after.schedules).toMatchObject([{ id: schedule.id, status: 'CANCELLED' }]);
        expect(after.goals).toEqual(before.goals);
        const proof = after.proofs.find((p: any) => p.operation === 'CASE_COMPLETE_REVIEW');
        expect(proof.effects.filter((e: any) => e.type === 'JOB')).toEqual(terminal ? [] : [
          { type: 'JOB', id: job.id, scheduleId: schedule.id, revision: schedule.schedule_revision, effect: 'CANCELLED' },
        ]);
        if (terminal) expect(after.jobs).toEqual(before.jobs);
        else {
          expect(after.jobs.find((j: any) => j.id === job.id).state).toBe('cancelled');
          const history = (rows: any[]) => rows.filter(j => j.id !== job.id);
          expect(history(after.jobs)).toEqual(history(before.jobs));
        }
        expect((await mutate(f, body, h)).statusCode).toBe(200);
        expect(await effects(f)).toEqual(after);
      } finally { await cleanup(); }
    });

  it.each(['normal OPEN', 'claimed', 'rollback', 'settled', 'pruned', 'unsettled', 'lost fence'] as const)(
    'RG-AS03 fences the claimed revision through REASSESS with %s', async order => {
      const f = await assessmentFixture();
      const initial = await effects(f);
      expect(initial.schedules).toHaveLength(1); expect(initial.jobs).toHaveLength(1);
      const [schedule] = initial.schedules; const [job] = initial.jobs;
      const role = 'rg_' + randomUUID().replaceAll('-', '');
      const worker = await fixture.admin.connect();
      try {
        await worker.query(`CREATE ROLE "${role}" LOGIN NOINHERIT NOBYPASSRLS;
          GRANT USAGE ON SCHEMA caregiver_dispatch TO "${role}";
          GRANT EXECUTE ON FUNCTION caregiver_dispatch.claim(), caregiver_dispatch.settle() TO "${role}";
          INSERT INTO caregiver_dispatch.workers VALUES ('${role}'::regrole);
          SET SESSION AUTHORIZATION "${role}"`);
        const due = await fixture.admin.query(`WITH due AS (
          UPDATE case_followup_schedules SET due_at=clock_timestamp()-interval '1 day'
          WHERE id=$1 AND schedule_revision=$2 AND status='SCHEDULED' RETURNING due_at)
          UPDATE pgboss.job SET start_after=due.due_at FROM due WHERE name='caregiver-followup' AND id=$3 AND state='created'`,
          [schedule.id, schedule.schedule_revision, job.id]);
        expect(due.rowCount).toBe(1);
        await worker.query('BEGIN');
        const claim = await worker.query('SELECT caregiver_dispatch.claim() AS claimed,pg_backend_pid() AS pid');
        expect(claim.rows[0].claimed).toBe(true);
        // claim/settle take no ID. Never commit another suite's work.
        await worker.query('RESET SESSION AUTHORIZATION');
        expect((await worker.query('SELECT FROM caregiver_dispatch.intents WHERE job_id=$1 AND schedule_id=$2 AND revision=$3',
          [job.id, schedule.id, schedule.schedule_revision])).rowCount).toBe(1);
        const attempt = async () => (await fixture.admin.query(`SELECT to_jsonb(a) AS attempt,to_jsonb(i) AS intent
          FROM caregiver_dispatch.intents i JOIN caregiver_dispatch.attempts a ON a.intent_id=i.id WHERE i.job_id=$1`, [job.id])).rows;
        const settle = async (state: 'BLOCKED' | 'CANCELLED') => {
          await worker.query(`BEGIN; SET LOCAL SESSION AUTHORIZATION "${role}"`);
          expect((await worker.query('SELECT caregiver_dispatch.settle() AS state')).rows[0].state).toBe(state);
          await worker.query('RESET SESSION AUTHORIZATION');
          expect((await worker.query(`SELECT FROM caregiver_dispatch.attempts a JOIN caregiver_dispatch.intents i ON i.id=a.intent_id
            WHERE i.job_id=$1 AND a.state=$2 AND a.settled_at IS NOT NULL`, [job.id, state])).rowCount).toBe(1);
          await worker.query('COMMIT');
        };
        if (order === 'normal OPEN') {
          const pending = open(f);
          try { await waitForDatabaseWaiter(claim.rows[0].pid); } finally { await worker.query('COMMIT'); }
          const { review } = await pending;
          expect(await attempt()).toMatchObject([{ attempt: { state: 'CREATED', reason: null },
            intent: { schedule_id: schedule.id, revision: schedule.schedule_revision } }]);
          await f.correctAssessment();
          const before = await effects(f);
          expect(before.jobs).toMatchObject([{ id: job.id, state: 'cancelled' }]);
          expect(before.schedules).toMatchObject([{ id: schedule.id, status: 'CANCELLED' }]);
          const result = await mutate(f, completeBody(f, review, 'REASSESS'), headers(f, review.caseVersion));
          expect(result.statusCode, result.body).toBe(200);
          await settle('CANCELLED');
          expect(await attempt()).toMatchObject([{ attempt: { state: 'CANCELLED', reason: 'OWNER_CANCELLED' } }]);
          expect((await effects(f)).jobs).toEqual(before.jobs);
          return;
        }
        await worker.query(order === 'rollback' ? 'ROLLBACK' : 'COMMIT');
        if (order === 'rollback') expect(await attempt()).toEqual([]);
        if (order === 'settled' || order === 'pruned') {
          await settle('BLOCKED');
          expect((await effects(f)).jobs).toMatchObject([{ id: job.id, state: 'cancelled' }]);
        }
        const { review, cleanup } = await retainAtOpen(f, schedule.id, job.id);
        try {
          if (['pruned', 'unsettled', 'lost fence'].includes(order)) {
            expect((await fixture.admin.query("DELETE FROM pgboss.job WHERE name='caregiver-followup' AND id=$1", [job.id])).rowCount).toBe(1);
          }
          if (order === 'lost fence') {
            await settle('BLOCKED');
            expect(await attempt()).toMatchObject([{ attempt: { reason: 'JOB_FENCE_LOST' } }]);
          }
          const original = await attempt();
          const before = await effects(f);
          expect(before.schedules).toMatchObject([{ status: 'SCHEDULED' }]);
          const body = completeBody(f, review, 'REASSESS');
          const h = headers(f, review.caseVersion);
          if (order === 'unsettled' || order === 'lost fence') {
            await expectRejected(f, body, 'REVIEW_EVIDENCE_UNVERIFIED', 409, h);
            expect(await attempt()).toEqual(original);
            if (order === 'unsettled') await settle('BLOCKED');
            return;
          }
          const live = order === 'claimed' || order === 'rollback';
          if (live) expect(before.jobs).toMatchObject([{ state: order === 'claimed' ? 'active' : 'created' }]);
          const response = await mutate(f, body, h);
          expect(response.statusCode, response.body).toBe(200);
          const after = await effects(f);
          expect(after.schedules).toMatchObject([{ id: schedule.id, status: 'CANCELLED' }]);
          const proof = after.proofs.find((p: any) => p.operation === 'CASE_COMPLETE_REVIEW');
          expect(proof.effects.filter((e: any) => e.type === 'JOB')).toHaveLength(live ? 1 : 0);
          if (live) expect(after.jobs).toMatchObject([{ id: job.id, state: 'cancelled' }]);
          else expect(after.jobs).toEqual(before.jobs);
          expect((await mutate(f, body, h)).statusCode).toBe(200);
          expect(await effects(f)).toEqual(after);
          expect(await attempt()).toEqual(original);
          if (order === 'claimed') {
            await settle('CANCELLED');
            expect(await attempt()).toMatchObject([{ attempt: { reason: 'OWNER_CANCELLED' } }]);
            expect((await effects(f)).jobs).toEqual(after.jobs);
          }
        } finally { await cleanup(); }
      } finally {
        try { await worker.query('ROLLBACK; RESET SESSION AUTHORIZATION'); } finally { worker.release(true); }
        await fixture.admin.query('DELETE FROM caregiver_dispatch.workers WHERE login_oid=$1::regrole', [role]);
        await fixture.admin.query(`DROP OWNED BY "${role}"; DROP ROLE "${role}"`);
      }
    });

  it.each([false, true])('TC-AS04 resumes normal Assessment and confirms a new Formulation to GOALS without replacing the old confirmed Goal, corrected %s', async corrected => {
    const f = corrected ? await assessmentFixture() : await activeFixture(); const original = await open(f);
    if (corrected) await f.correctAssessment();
    const completed = await mutate(f, completeBody(f, original.review, 'REASSESS'), headers(f, original.review.caseVersion));
    expect(completed.statusCode, completed.body).toBe(200);
    const before = await effects(f); const oldGoal = before.goals[0];
    const stopped = await request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/checkins`, headers: headers(f, completed.json().caseVersion),
      payload: { clientSubmissionId: randomUUID(), planVersionId: f.plan.id, executionState: 'UNKNOWN', barriers: [], observedChanges: [], newConcerns: [], sourceRefs: [] } });
    expect(stopped.statusCode, stopped.body).toBe(409);
    expect(stopped.json().code).toBe('CASE_NOT_CURRENT');
    expect(await effects(f)).toEqual(before);
    const resumed = await request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/assessments`, headers: commandHeaders(f.manager.token),
      payload: { expectedCaseVersion: completed.json().caseVersion, targetPersonId: f.childId } });
    expect(resumed.statusCode, resumed.body).toBe(200);
    const early = await request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/problem-formulations/${original.review.formulationSnapshot.version}/confirm`,
      headers: headers(f, completed.json().caseVersion), payload: {} });
    expect(early.statusCode, early.body).toBe(409);
    const node = await request({ url: `/api/v1/cases/${f.caseId}/scene/nodes/01003`, headers: auth(f.manager.token) });
    expect(node.statusCode, node.body).toBe(200);
    const reassessed = await request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/scene/nodes/01003/responses`, headers: commandHeaders(f.manager.token),
      payload: { targetPersonId: f.childId, expectedCaseVersion: completed.json().caseVersion, expectedNodeRevision: node.json().node.revision,
        expectedIntakePublicationRef: node.json().content.intakePublicationRef,
        response: { state: 'KNOWN', selection: 'A' } } });
    expect(reassessed.statusCode, reassessed.body).toBe(200);
    const current = await request({ url: `/api/v1/cases/${f.caseId}/problem-formulations/current`, headers: auth(f.manager.token) });
    expect(current.statusCode, current.body).toBe(200);
    expect(current.json().current).toMatchObject({ version: original.review.formulationSnapshot.version + 1, status: 'PRESENTED' });
    const confirmed = await request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/problem-formulations/${current.json().current.version}/confirm`,
      headers: headers(f, current.json().caseVersion), payload: {} });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    const after = await effects(f); expect(after.kase.phase).toBe('GOALS'); expect(after.goals).toEqual([oldGoal]);
    expect(oldGoal).toMatchObject({ lifecycle_status: 'ACTIVE', confirmation_state: 'CONFIRMED', review_state: 'NEEDS_REVIEW' });
    const save = await request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/goals`, headers: headers(f, confirmed.json().caseVersion),
      payload: { operation: 'SAVE', clarification: {"statementVersion":"PERSONAL_GOAL_V2","intent":"OBSERVABLE_CHANGE","observableChange":"不得在本任务偷偷替换已确认目标。","reduction":"NO","protections":{"sleep":{"kind":"PROVIDED","index":1,"condition":"Usual bedtime stays unchanged.","caregiverAction":"I stop my own prompt before bedtime.","observation":"Record usual bedtime."},"necessaryLearningOrContact":{"kind":"PROVIDED","index":2,"condition":"Necessary learning and family contact stay available.","caregiverAction":"I keep essential access available.","observation":"Check whether an essential contact or task was missed."},"familyConflict":{"kind":"PROVIDED","index":3,"condition":"Pause discussion when disagreement escalates.","caregiverAction":"I pause my own discussion when conflict increases.","observation":"Record whether we stopped the discussion as agreed."}}} as const, problemFormulationId: current.json().current.id, problemFormulationVersion: current.json().current.version,
        baselineRefs: [{ type: 'DIALOGUE_MESSAGE', id: f.messageId }], targetDescription: '不得在本任务偷偷替换已确认目标。',
        observationMethod: '本人记录', observationWindow: '14天', protectiveConditions: ['必要联系', 'Usual bedtime stays unchanged.', 'Necessary learning and family contact stay available.', 'Pause discussion when disagreement escalates.'], parentActions: ['本人回应'],
        reviewPoint: '原约定复盘', dependencyRefs: current.json().current.dependencyRefs, participantResponsibilities: [] } });
    expect(save.statusCode, save.body).toBe(409);
    expect(save.json()).toMatchObject({ code: 'CASE_PHASE_CONFLICT', message: 'Confirmed Goal cannot be replaced' });
    expect((await effects(f)).goals).toEqual([oldGoal]);
    expect((await history(f, true)).json().items).toEqual([original.review, completed.json()]);
  });

  it('TC-AS05 rejects every missing/extra command field, scope/proof forgery and malformed history query without effects', async () => {
    const f = await activeFixture(); const original = await open(f); const h = headers(f, original.review.caseVersion);
    const valid = completeBody(f, original.review, 'CONTINUE');
    for (const field of Object.keys(valid)) {
      const missing = { ...valid } as Record<string, unknown>; delete missing[field];
      await expectRejected(f, missing, 'VALIDATION_ERROR', 422, h);
    }
    for (const delta of [{ scope: 'PHONE_USE_CONTRACT' }, { review_scope: 'FAMILY_ALLIANCE_TARGET_LIST' },
      { phase: 'EXECUTION' }, { status: 'OPEN' }, { affectedTargets: [] }, { ownerPersonId: f.childId },
      { proof: { PASS: true } }, { policy: 'approved' }, { outcomeCandidate: 'IMPROVED' }, { aiCandidate: { action: 'CONTINUE' } },
      { review: { id: original.review.id, version: 0 } }, { review: { id: original.review.id, version: 2147483648 } },
      { review: { id: original.review.id, version: 1, hash: 'f'.repeat(64) } }, { rationale: '\t\n ' },
      { sourceRefs: [{ type: 'DIALOGUE_MESSAGE', id: f.messageId, version: 1 }] },
      { sourceRefs: [{ type: 'DIALOGUE_MESSAGE', id: f.messageId }, { type: 'DIALOGUE_MESSAGE', id: f.messageId.toUpperCase() }] },
      { requestedNextAction: 'MAINTENANCE' }, { requestedNextAction: 'SAFETY_HOLD' }]) {
      await expectRejected(f, { ...valid, ...delta }, 'VALIDATION_ERROR', 422, h);
    }
    for (const query of ['', `?planVersionId=${f.plan.id}&view=OTHER`, `?planVersionId=${f.plan.id}&view=FULL_HISTORY&view=FULL_HISTORY`,
      `?planVersionId=${f.plan.id}&owner=${f.manager.personId}`, `?planVersionId=${f.plan.id}&planVersionId=${f.plan.id}`]) {
      const before = await effects(f);
      const rejected = await request({ url: `/api/v1/cases/${f.caseId}/reviews${query}`, headers: auth(f.manager.token) });
      expect(rejected.statusCode, rejected.body).toBe(422); expect(await effects(f)).toEqual(before);
    }
    for (const raw of ['{', '', JSON.stringify({ ...valid, rationale: 'x'.repeat(1_048_576) })]) {
      const before = await effects(f);
      const rejected = await request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/reviews`, headers: h, raw });
      expect(rejected.statusCode, rejected.body).toBe(422); expect(await effects(f)).toEqual(before);
    }
    await expectRejected(f, { ...valid, review: { ...valid.review, version: 2 } }, 'REVIEW_BASIS_MISMATCH', 409, h);
  });

  it('TC-AS01/05 fails closed for unavailable, contradictory, stale or unsupported rule evidence, not for UNKNOWN outcome alone', async () => {
    const f = await activeFixture(); const original = await open(f); const h = headers(f, original.review.caseVersion);
    const valid = completeBody(f, original.review, 'CONTINUE');
    for (const [state, code] of [['UNKNOWN', 'REVIEW_EVIDENCE_UNVERIFIED'], ['BLOCK', 'REVIEW_EVIDENCE_BLOCKED']] as const) {
      f.authority.ruleState = state; await expectRejected(f, valid, code, 409, h);
    }
    f.authority.ruleState = 'PASS'; f.authority.ruleAvailable = false;
    await expectRejected(f, valid, 'REVIEW_EVIDENCE_UNVERIFIED', 409, h); f.authority.ruleAvailable = true;
    for (const transform of [
      (r: any) => ({ ...r, bindingDigest: '0'.repeat(64) }),
      (r: any) => ({ ...r, criteriaDigest: 'f'.repeat(64) }),
      (r: any) => ({ ...r, release: { ...r.release, definitionVersion: r.release.definitionVersion + 1 } }),
      (r: any) => ({ ...r, policy: { ...r.policy, contentHash: 'unapproved' } }),
      (r: any) => ({ ...r, evidenceRefs: [] }),
      (r: any) => ({ ...r, evidenceRefs: [{ type: 'OBSERVATION', id: randomUUID() }] }),
      (r: any) => ({ ...r, benefits: [{ type: 'OBSERVATION', id: randomUUID() }] }),
      (r: any) => ({ ...r, outcomeCandidate: 'STABLE_IMPROVEMENT' }),
      (r: any) => ({ ...r, validUntil: new Date(Date.now() - 1).toISOString() }),
      (r: any) => ({ ...r, affectedTargets: [] }),
    ]) {
      f.authority.transformRule = transform; await expectRejected(f, valid, 'REVIEW_EVIDENCE_UNVERIFIED', 409, h);
    }
    for (const transform of [
      (r: any) => ({ ...r, action: 'REASSESS' }), (r: any) => ({ ...r, actionSupport: 'MATERIAL_PLAN_ADJUSTMENT' }),
    ]) {
      f.authority.transformRule = transform; await expectRejected(f, valid, 'REVIEW_EVIDENCE_BLOCKED', 409, h);
    }
    let read = 0;
    f.authority.transformRule = r => ({ ...r, policy: { ...r.policy, version: String(++read) } });
    await expectRejected(f, valid, 'REVIEW_EVIDENCE_UNVERIFIED', 409, h);
    delete f.authority.transformRule;
    const completed = await mutate(f, valid, h); expect(completed.statusCode, completed.body).toBe(200);
    expect((await effects(f)).reviews[1].outcome_candidate).toBe('UNKNOWN');
    expect(completed.json().uncertainty).toEqual(['TEST_ONLY:真实生活效果仍未知']);
  });

  it('TC-AS01 Case G/H/J retains insufficient execution, burden and adverse feedback, and blocks unsupported CONTINUE', async () => {
    const f = await activeFixture();
    const taskId = (await tasks(f)).json().items[0].id;
    const insufficient = await report(f, { taskId, executionState: 'NOT_EXECUTED', barriers: ['本人没有执行，负担太大。'], newConcerns: ['配合仍不足。'] });
    const adverse = await report(f, { taskId, executionState: 'PARTIAL', observedChanges: ['娱乐时长下降，但睡眠变差。'], newConcerns: ['冲突加重，仍是本人观察。'] });
    const unknown = await report(f, { taskId, observedChanges: ['尚不能确定变化。'], sourceRefs: [{ type: 'CHECKIN', id: insufficient.id }] });
    const oldCheckins = (await tasks(f)).json().checkins;
    const original = await open(f); const h = headers(f, original.review.caseVersion);
    expect(original.review.executionSnapshot.checkins).toEqual(oldCheckins);
    f.authority.protectiveState = 'BLOCK';
    await expectRejected(f, completeBody(f, original.review, 'CONTINUE'), 'REVIEW_EVIDENCE_BLOCKED', 409, h);
    f.authority.protectiveState = 'PASS'; f.authority.ruleState = 'UNKNOWN';
    await expectRejected(f, completeBody(f, original.review, 'ADJUST_PLAN'), 'REVIEW_EVIDENCE_UNVERIFIED', 409, h);
    f.authority.ruleState = 'PASS';
    // Only the explicitly TEST_ONLY rule owner supplies the test projection.
    // Raw wording or one improved metric is never the production decision.
    f.authority.transformRule = r => ({ ...r, outcomeCandidate: 'WORSENED',
      evidenceRefs: [{ type: 'CHECKIN', id: adverse.id }, { type: 'CHECKIN', id: unknown.id }],
      adverseObservations: [{ type: 'CHECKIN', id: adverse.id }],
      protectiveConditionObservations: [{ type: 'CHECKIN', id: adverse.id }] });
    const completed = await mutate(f, completeBody(f, original.review, 'ADJUST_PLAN'), h);
    expect(completed.statusCode, completed.body).toBe(200);
    expect(completed.json()).toMatchObject({ executionState: 'UNKNOWN', benefits: [],
      adverseObservations: [{ type: 'CHECKIN', id: adverse.id }], executionSnapshot: { checkins: oldCheckins } });
    expect((await independentEffects(f)).checkins.map((row: any) => row.id)).toEqual(expect.arrayContaining([insufficient.id, adverse.id, unknown.id]));
    expect((await effects(f)).reviews[1].outcome_candidate).toBe('WORSENED');
    expect((await history(f)).json().items[0]).toEqual(original.review);
  });

  it('TC-AS05 distinguishes exact replay, canonical UUIDs, changed payload and different-key duplicate completion', async () => {
    const f = await activeFixture(); const original = await open(f); const h = headers(f, original.review.caseVersion);
    const body = completeBody(f, original.review, 'CONTINUE');
    const [first, simultaneous] = await Promise.all([mutate(f, body, h), mutate(f, body, h)]);
    expect(first.statusCode, first.body).toBe(200); expect(simultaneous.statusCode, simultaneous.body).toBe(200);
    expect(simultaneous.json()).toEqual(first.json());
    const upper = { ...body, planVersionId: f.plan.id.toUpperCase(), review: { id: original.review.id.toUpperCase(), version: 1 },
      sourceRefs: [{ type: 'DIALOGUE_MESSAGE', id: f.messageId.toUpperCase() }] };
    const retry = await mutate(f, upper, h); expect(retry.statusCode, retry.body).toBe(200); expect(retry.json()).toEqual(first.json());
    for (const delta of [{ planVersionId: randomUUID() }, { review: { id: randomUUID(), version: 1 } }, { rationale: '另一个理由' },
      { sourceRefs: [] }, { nextReview: { ...body.nextReview, timezone: 'UTC' } }]) {
      await expectRejected(f, { ...body, ...delta }, 'IDEMPOTENCY_CONFLICT', 409, h);
    }
    await expectRejected(f, body, 'IDEMPOTENCY_CONFLICT', 409, { ...h, 'if-match': `"case-v${first.json().caseVersion}"` });
    await expectRejected(f, body, 'REVIEW_ALREADY_COMPLETE', 409, headers(f, first.json().caseVersion));
    const state = await effects(f);
    expect(state.reviews).toHaveLength(2); expect(state.proofs.filter((p: any) => p.operation === 'CASE_COMPLETE_REVIEW')).toHaveLength(1);
    expect(state.receipts.filter((p: any) => p.command_type === 'CASE_COMPLETE_REVIEW')).toHaveLength(1);
    expect(state.audits.filter((p: any) => p.event_type === 'CAREGIVER_REVIEW_COMPLETED')).toHaveLength(1);
    expect(state.schedules).toHaveLength(2); expect(state.kase.version).toBe(original.review.caseVersion + 1);
  });

  it('TC-AS05 serializes different-key competing actions to one real completion and one complete rejection', async () => {
    const f = await activeFixture(); const original = await open(f);
    const results = await Promise.all((['CONTINUE', 'REASSESS'] as const).map(action =>
      mutate(f, completeBody(f, original.review, action), headers(f, original.review.caseVersion))));
    expect(results.map(r => r.statusCode).sort()).toEqual([200, 409]);
    expect(results.find(r => r.statusCode === 409)!.json().code).toBe('REVIEW_ALREADY_COMPLETE');
    const state = await effects(f);
    expect(state.reviews).toHaveLength(2); expect(state.receipts.filter((r: any) => r.command_type === 'CASE_COMPLETE_REVIEW')).toHaveLength(1);
    expect(state.kase.version).toBe(original.review.caseVersion + 1);
  });

  it('TC-AS05 hides cross-Family/Case/Review/Plan and another author, including same-family private sources', async () => {
    const f = await activeFixture(); const foreign = await activeFixture();
    const original = await open(f); const otherReview = await open(foreign); const h = headers(f, original.review.caseVersion);
    const valid = completeBody(f, original.review, 'REASSESS');
    for (const delta of [{ planVersionId: foreign.plan.id }, { review: { id: otherReview.review.id, version: 1 } },
      { sourceRefs: [{ type: 'DIALOGUE_MESSAGE', id: foreign.messageId }] }, { sourceRefs: [{ type: 'CHECKIN', id: randomUUID() }] }]) {
      await expectRejected(f, { ...valid, ...delta }, 'CASE_NOT_FOUND', 404, h);
    }
    await expectRejected(f, valid, 'CASE_NOT_FOUND', 404, { ...h, ...auth(foreign.manager.token) });
    const member = await login(fixture.api, `t007-complete-private-${randomUUID()}`);
    await fixture.admin.query('INSERT INTO family_members(family_id,person_id) VALUES($1,$2)', [f.familyId, member.personId]);
    await fixture.admin.query("INSERT INTO person_compliance_profiles(person_id,age_band,minor_mode,verified_source) VALUES($1,'ADULT',false,'SELF_STATEMENT')", [member.personId]);
    const { rows: [privateMessage] } = await fixture.admin.query(`INSERT INTO dialogue_messages(family_id,case_id,actor_account_id,source_person_id,content)
      VALUES($1,$2,$3,$4,'TEST_ONLY 另一个成员的私密原话') RETURNING id`, [f.familyId, f.caseId, member.accountId, member.personId]);
    await expectRejected(f, { ...valid, sourceRefs: [{ type: 'DIALOGUE_MESSAGE', id: privateMessage.id }] }, 'CASE_NOT_FOUND', 404, h);
    await expectRejected(f, valid, 'CASE_NOT_FOUND', 404, { ...h, ...auth(member.token) });
    for (const manager of [foreign.manager, member]) {
      const denied = await history({ ...f, manager }, true);
      expect(denied.statusCode, denied.body).toBe(404); expect(denied.json()).toEqual({ code: 'CASE_NOT_FOUND', message: 'Case not found' });
    }
  });

  it('TC-AS05 preserves relogin receipts and separately redacts lost completion-reason permission', async () => {
    const f = await activeFixture(false, true);
    await fixture.admin.query('UPDATE person_compliance_profiles SET guardian_person_id=$1 WHERE person_id=$2', [f.manager.personId, f.childId]);
    const reason = await source(f, 'GUARDIAN_OBSERVATION', 'DECLINED');
    const original = await open(f); const h = headers(f, original.review.caseVersion);
    const body = { ...completeBody(f, original.review, 'CONTINUE'), sourceRefs: [{ type: 'OBSERVATION', id: reason.id }] };
    const completed = await mutate(f, body, h); expect(completed.statusCode, completed.body).toBe(200);
    expect(completed.json().sourceIndex.some((entry: any) => entry.ref.id === reason.id)).toBe(false);
    const before = await effects(f);
    const loggedOut = await request({ method: 'POST', url: '/api/v1/auth/logout', headers: auth(f.manager.token), payload: {} });
    expect(loggedOut.statusCode, loggedOut.body).toBe(204);
    await expectRejected(f, body, 'UNAUTHENTICATED', 401, h);
    f.manager = await login(fixture.api, f.signInCode);
    const replay = await mutate(f, body, { ...h, ...auth(f.manager.token) });
    expect(replay.statusCode, replay.body).toBe(200); expect(replay.json()).toEqual(completed.json());
    expect(await effects(f)).toEqual(before);
    await fixture.admin.query('UPDATE person_compliance_profiles SET guardian_person_id=NULL WHERE person_id=$1', [f.childId]);
    await f.authority.publication.revokeApproval();
    f.authority.ruleAvailable = false; f.authority.protectiveAvailable = false;
    const redacted = { ...completed.json(), completionBasis: null };
    const persisted = await effects(f);
    expect((await history(f, true)).json().items).toEqual([original.review, redacted]);
    const redactedReplay = await mutate(f, body, { ...h, ...auth(f.manager.token) });
    expect(redactedReplay.statusCode, redactedReplay.body).toBe(200); expect(redactedReplay.json()).toEqual(redacted);
    expect(await effects(f)).toEqual(persisted);
    // Historical disclosure is independent from current professional execution.
    const next = await open(f, completed.json().caseVersion); expect(next.review.id).not.toBe(original.review.id);
    await expectRejected(f, completeBody(f, next.review, 'CONTINUE'), 'REVIEW_EVIDENCE_UNVERIFIED', 409, headers(f, next.review.caseVersion));
  });

  it('TC-AS05 conceals the entire completed history when a required subject gate is withdrawn', async () => {
    const f = await activeFixture(); const original = await open(f); const h = headers(f, original.review.caseVersion);
    const body = completeBody(f, original.review, 'REASSESS');
    const completed = await mutate(f, body, h); expect(completed.statusCode, completed.body).toBe(200);
    await fixture.admin.query("UPDATE person_compliance_profiles SET age_band='UNKNOWN',minor_mode=false WHERE person_id=$1", [f.childId]);
    const before = await effects(f);
    for (const response of [await history(f), await history(f, true), await mutate(f, body, h), await mutate(f, original.payload, original.headers)]) {
      expect(response.statusCode, response.body).toBe(404); expect(response.json()).toEqual({ code: 'CASE_NOT_FOUND', message: 'Case not found' });
    }
    expect(await effects(f)).toEqual(before);
  });

  it('TC-AS01/06 refuses production-default rule composition despite a valid Plan, real publication and free-text criteria', async () => {
    const f = await activeFixture(); const original = await open(f); const h = headers(f, original.review.caseVersion);
    const before = await effects(f); const oldBase = fixture.base;
    owners.omitRuleComposition = true;
    const uncomposed = await buildApp(); owners.omitRuleComposition = false;
    try {
      fixture.base = await uncomposed.listen({ host: '127.0.0.1', port: 0 });
      await expectRejected(f, completeBody(f, original.review, 'CONTINUE'), 'REVIEW_EVIDENCE_UNVERIFIED', 409, h);
    } finally { fixture.base = oldBase; await uncomposed.close(); owners.omitRuleComposition = false; }
    expect(await effects(f)).toEqual(before);
  });

  it('TC-AS04/06 invalidates the exact active chain but preserves same-case history, independent A5001/A5002 subjects and another Case', async () => {
    const f = await activeFixture(true); const foreign = await activeFixture();
    const foreignBefore = await effects(foreign); const foreignIndependent = await independentEffects(foreign);
    // Advance the existing parallel stream through ordinary TCP, not a shadow
    // Case phase. The generic Review rows below are storage-only subjects.
    const respond = async (nodeCode: string, response: unknown, extra = {}) => {
      const scene = (await request({ url: `/api/v1/cases/${f.caseId}/scene`, headers: auth(f.manager.token) })).json();
      const node = scene.nodes.find((item: any) => item.nodeCode === nodeCode);
      const result = await request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/scene/nodes/${nodeCode}/responses`, headers: commandHeaders(f.manager.token),
        payload: { targetPersonId: f.childId, expectedCaseVersion: scene.caseVersion, expectedNodeRevision: node.revision,
          expectedScenePackageVersion: 'v1', response, ...extra } });
      expect(result.statusCode, result.body).toBe(200); return result.json();
    };
    await respond('A3000', { kind: 'SELF_ASSESSMENT', answers: { emotionAttention: 'YES', negotiatedAgreement: 'YES', trustsAgreement: 'YES',
      familyCoordination: 'YES', parentEmotionFluctuation: 'NO', keepsPromises: 'YES' } });
    const scene = await respond('A3002', { kind: 'TARGET_SELECTION', confirmed: true, selectedTargets: ['SLEEP'] }, { expectedSelectionRevision: 0 });
    const tx = await fixture.admin.connect();
    try {
      await tx.query('BEGIN');
      await tx.query('SELECT app.set_identity_context($1,$2)', [f.manager.accountId, 'FAMILY_MANAGEMENT']);
      await tx.query('SELECT app.set_family_context($1,$2,$3)', [f.familyId, f.manager.personId, 'FAMILY_MANAGEMENT']);
      const { rows: [participation] } = await tx.query(`INSERT INTO case_participants(family_id,case_id,person_id,state,invite_token_hash,invite_expires_at,created_by_person_id)
        VALUES($1,$2,$3,'PENDING',$4,now()+interval '1 day',$5) RETURNING id`, [f.familyId, f.caseId, f.childId, randomUUID().replaceAll('-', '').repeat(2), f.manager.personId]);
      const { rows: [contract] } = await tx.query(`INSERT INTO digital_use_contract_versions
        (family_id,case_id,version,adult_party_person_id,child_party_person_id,child_participation_id,contract_purpose,phone_use_rules,execution_period,
          parent_support_measures,supervision_measures,incentives,breach_responsibilities,source_template_version,created_by_person_id,dependency_refs)
        VALUES($1,$2,1,$3,$4,$5,'{}','{}','{}','{}','{}','{}','{}','TEST_ONLY_STORAGE',$3,$6) RETURNING id,version,draft_revision`,
        [f.familyId, f.caseId, f.manager.personId, f.childId, participation.id, JSON.stringify([{ type: 'DIALOGUE_MESSAGE', id: f.messageId }])]);
      const { rows: [anchor] } = await tx.query("SELECT id,revision FROM scene_artifacts WHERE case_id=$1 AND artifact_type='FAMILY_ALLIANCE_SELF_ASSESSMENT' ORDER BY revision DESC LIMIT 1", [f.caseId]);
      const targets = scene.targets.filter((t: any) => t.selected).map((t: any) => ({ targetId: t.id, targetCode: t.targetCode, targetRevision: t.revision }));
      const familyReview = randomUUID(); const phoneReview = randomUUID();
      for (const scope of ['FAMILY_ALLIANCE_TARGET_LIST', 'PHONE_USE_CONTRACT']) {
        for (const version of [1, 2]) {
          await tx.query(`INSERT INTO reviews(review_id,version,family_id,case_id,review_scope,scene_package_version,self_assessment_artifact_id,
            self_assessment_revision,target_selection_node_revision,selection_revision,selected_targets,contract_id,contract_version,contract_revision,
            uncertainty,reviewer_source,opened_at,completed_at,next_action,outcome_candidate)
            VALUES($1,$2,$3,$4,$5,'v1',$6,$7,$8,$9,$10,$11,$12,$13,'[]',$14,now(),
              CASE WHEN $2=2 THEN now() ELSE NULL END,CASE WHEN $2=2 THEN 'WAIT' ELSE NULL END,CASE WHEN $2=2 THEN 'UNKNOWN' ELSE NULL END)`,
            [scope === 'PHONE_USE_CONTRACT' ? phoneReview : familyReview, version, f.familyId, f.caseId, scope,
              scope === 'PHONE_USE_CONTRACT' ? null : anchor.id, scope === 'PHONE_USE_CONTRACT' ? null : anchor.revision,
              scope === 'PHONE_USE_CONTRACT' ? null : scene.nodes.find((n: any) => n.nodeCode === 'A3002').revision,
              scope === 'PHONE_USE_CONTRACT' ? null : scene.targetSelectionRevision, scope === 'PHONE_USE_CONTRACT' ? null : JSON.stringify(targets),
              scope === 'PHONE_USE_CONTRACT' ? contract.id : null, scope === 'PHONE_USE_CONTRACT' ? contract.version : null,
              scope === 'PHONE_USE_CONTRACT' ? contract.draft_revision : null, f.manager.personId]);
        }
      }
      await tx.query('COMMIT');
    } finally { await tx.query('ROLLBACK'); tx.release(); }
    const first = await open(f);
    const continued = await mutate(f, completeBody(f, first.review, 'CONTINUE'), headers(f, first.review.caseVersion));
    expect(continued.statusCode, continued.body).toBe(200);
    const withStreamReviews = await independentEffects(f);
    expect(withStreamReviews.streamReviews.filter((row: { completed_at: string | null }) => row.completed_at === null)
      .map((row: { review_scope: string }) => row.review_scope).sort()).toEqual(['FAMILY_ALLIANCE_TARGET_LIST', 'PHONE_USE_CONTRACT']);
    const beforeEntry = await effects(f);
    const entry = await request({ url: `/api/v1/cases/${f.caseId}/followups?view=CURRENT_CONFIRMED_RETURN_REVIEW_ENTRY`,
      headers: auth(f.manager.token) });
    expect(entry.statusCode, entry.body).toBe(200);
    expect(entry.json()).toMatchObject({ state: 'SCHEDULED', planVersionId: f.plan.id });
    expect(await effects(f)).toEqual(beforeEntry);
    expect(await independentEffects(f)).toEqual(withStreamReviews);

    const original = await open(f, continued.json().caseVersion);
    const before = await effects(f); const independent = await independentEffects(f);
    expect(before.goals).toHaveLength(2); expect(before.goals[0]).toMatchObject({ version: 1, lifecycle_status: 'SUPERSEDED', confirmation_state: 'UNCONFIRMED' });
    const body = completeBody(f, original.review, 'REASSESS'); const h = headers(f, original.review.caseVersion);
    for (const row of independent.streamReviews) {
      await expectRejected(f, { ...body, review: { id: row.review_id, version: 1 } }, 'CASE_NOT_FOUND', 404, h);
    }
    const completed = await mutate(f, body, h); expect(completed.statusCode, completed.body).toBe(200);
    const after = await effects(f);
    expect(after.goals[0]).toEqual(before.goals[0]);
    // 039's original Goal owner advances updated_at on every permitted UPDATE.
    expect(after.goals[1]).toEqual({ ...before.goals[1], review_state: 'NEEDS_REVIEW', updated_at: expect.any(String) });
    expect(Date.parse(after.goals[1].updated_at)).toBeGreaterThanOrEqual(Date.parse(before.goals[1].updated_at));
    expect(after.formulations[0]).toEqual({ ...before.formulations[0], review_state: 'NEEDS_REVIEW' });
    expect(after.plans[0]).toEqual({ ...before.plans[0], review_state: 'NEEDS_REVIEW' });
    expect(after.interventions[0]).toEqual({ ...before.interventions[0], review_state: 'NEEDS_REVIEW' });
    expect(await independentEffects(f)).toEqual(independent);
    expect(await effects(foreign)).toEqual(foreignBefore); expect(await independentEffects(foreign)).toEqual(foreignIndependent);
    const proof = after.proofs.find((p: any) => p.operation === 'CASE_COMPLETE_REVIEW' && p.action === 'REASSESS');
    expect(proof.effects.map((e: any) => e.type).sort()).toEqual(['FORMULATION', 'GOAL', 'INTERVENTION_INSTANCE', 'PLAN_VERSION', 'TASK']);
    const goalAudit = after.audits.find((a: any) => a.event_type === 'GOAL_REVIEW_STATE_CHANGED');
    expect(goalAudit.metadata).toMatchObject({ goalId: f.plan.goal.goal.id, goalVersion: 2,
      dependency: { type: 'PROBLEM_FORMULATION', id: f.plan.goal.formulation.id, version: f.plan.goal.formulation.version } });
    // The same baseline was merely read. A real source event remains separately
    // authorized through 040 and then affects the exact Phone Contract only.
    expect(await propagate(f, { type: 'DIALOGUE_MESSAGE', id: f.messageId })).toMatchObject({ goalsAffected: 0, contractsAffected: 1 });
    const changed = await independentEffects(f);
    expect(changed.contracts[0]).toMatchObject({ status: independent.contracts[0].status, review_state: 'NEEDS_REVIEW' });
    expect(changed.streamReviews).toEqual(independent.streamReviews); expect(changed.artifacts).toEqual(independent.artifacts);
  });

  const rollbackPoints = [
    ['CONTINUE', 'public.reviews', 'INSERT'], ['CONTINUE', 'public.reviews', 'UPDATE'],
    ['CONTINUE', 'public.cases', 'UPDATE'], ['CONTINUE', 'public.case_followup_schedules', 'INSERT'],
    ['CONTINUE', 'pgboss.job', 'INSERT'], ['CONTINUE', 'public.business_audit_events', 'INSERT'],
    ['CONTINUE', 'public.idempotency_keys', 'INSERT'], ['CONTINUE', 'app.caregiver_case_review_proofs', 'INSERT'],
    ['ADJUST_PLAN', 'public.plan_versions', 'UPDATE'], ['ADJUST_PLAN', 'public.tasks', 'UPDATE'],
    ['REASSESS', 'public.problem_formulations', 'UPDATE'], ['REASSESS', 'public.goals', 'UPDATE'],
    ['REASSESS', 'public.intervention_instances', 'UPDATE'], ['REASSESS', 'public.plan_versions', 'UPDATE'],
    ['REASSESS', 'public.tasks', 'UPDATE'],
  ] as const;
  it.each(rollbackPoints)('TC-AS05 rolls back all completion effects when %s %s %s fails', async (action, table, operation) => {
    const f = await activeFixture(); const original = await open(f); const before = await effects(f); const independent = await independentEffects(f);
    const name = `t007_complete_fault_${randomUUID().replaceAll('-', '')}`;
    // A queue trigger runs as the application role, which intentionally cannot
    // SELECT the private schedule table. Scope this injected fault by the real
    // authenticated context and the new revision, without failing an ACL first.
    const condition = table === 'pgboss.job' ? `NEW.name='caregiver-followup' AND public.app_family_id()='${f.familyId}' AND NEW.data->'scheduleRevision'='2'::jsonb`
      : table === 'public.business_audit_events' ? `NEW.family_id='${f.familyId}' AND NEW.event_type='CAREGIVER_REVIEW_COMPLETED'`
      : table === 'public.idempotency_keys' ? `NEW.actor_account_id='${f.manager.accountId}' AND NEW.command_type='CASE_COMPLETE_REVIEW'`
      : table === 'public.cases' ? `NEW.id='${f.caseId}'` : `NEW.case_id='${f.caseId}'`;
    const observation = observeCompletionNotice(f, `TEST_ONLY Complete rollback point ${name}`);
    await fixture.admin.query(`CREATE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF ${condition} THEN RAISE NOTICE 'TEST_ONLY Complete rollback point ${name}';
        RAISE EXCEPTION 'TEST_ONLY Complete rollback fault'; END IF; RETURN NEW; END $$`);
    await fixture.admin.query(`CREATE TRIGGER ${name} BEFORE ${operation} ON ${table} FOR EACH ROW EXECUTE FUNCTION public.${name}()`);
    try {
      await expectRejected(f, completeBody(f, original.review, action), 'INTERNAL_ERROR', 500, headers(f, original.review.caseVersion));
      expect(observation.reached, `${table} ${operation} reached the actual PostgreSQL trigger`).toBe(true);
      expect(await independentEffects(f)).toEqual(independent);
    } finally { observation.dispose(); await fixture.admin.query(`DROP TRIGGER ${name} ON ${table}`); await fixture.admin.query(`DROP FUNCTION public.${name}()`); }
    expect(await effects(f)).toEqual(before);
    const retry = await mutate(f, completeBody(f, original.review, action), headers(f, original.review.caseVersion));
    expect(retry.statusCode, retry.body).toBe(200);
  });

  it('TC-AS05 refuses a silently suppressed completion audit, not only an SQL exception', async () => {
    const f = await activeFixture(); const original = await open(f); const name = `t007_complete_silent_${randomUUID().replaceAll('-', '')}`;
    await fixture.admin.query(`CREATE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.family_id='${f.familyId}' AND NEW.event_type='CAREGIVER_REVIEW_COMPLETED' THEN RETURN NULL; END IF; RETURN NEW; END $$`);
    await fixture.admin.query(`CREATE TRIGGER ${name} BEFORE INSERT ON business_audit_events FOR EACH ROW EXECUTE FUNCTION public.${name}()`);
    try { await expectRejected(f, completeBody(f, original.review, 'CONTINUE'), 'REVIEW_EVIDENCE_UNVERIFIED', 409, headers(f, original.review.caseVersion)); }
    finally { await fixture.admin.query(`DROP TRIGGER ${name} ON business_audit_events`); await fixture.admin.query(`DROP FUNCTION public.${name}()`); }
  });

  const silentWritePoints = [
    ['CONTINUE', 'public.reviews', 'INSERT', 'completed history'],
    ['CONTINUE', 'public.reviews', 'UPDATE', 'OPEN settlement'],
    ['CONTINUE', 'public.cases', 'UPDATE', 'Case edge'],
    ['CONTINUE', 'public.case_followup_schedules', 'INSERT', 'next schedule'],
    ['CONTINUE', 'pgboss.job', 'INSERT', 'next job'],
    ['CONTINUE', 'public.idempotency_keys', 'INSERT', 'receipt'],
    ['CONTINUE', 'app.caregiver_case_review_proofs', 'INSERT', 'proof'],
    ['CONTINUE', 'app.caregiver_case_review_proofs', 'UPDATE', 'history_settled'],
    ['CONTINUE', 'app.caregiver_case_review_proofs', 'UPDATE', 'consumed'],
    ['CONTINUE', 'app.caregiver_case_review_proofs', 'UPDATE', 'effects'],
    ['ADJUST_PLAN', 'public.plan_versions', 'UPDATE', 'paused Plan'],
    ['ADJUST_PLAN', 'public.tasks', 'UPDATE', 'paused Task'],
    ['REASSESS', 'public.problem_formulations', 'UPDATE', 'Formulation'],
    ['REASSESS', 'public.goals', 'UPDATE', 'Goal'],
    ['REASSESS', 'public.intervention_instances', 'UPDATE', 'Intervention'],
    ['REASSESS', 'public.plan_versions', 'UPDATE', 'Plan'],
    ['REASSESS', 'public.tasks', 'UPDATE', 'Task'],
    ['REASSESS', 'public.business_audit_events', 'INSERT', 'Goal audit'],
    ['REASSESS', 'public.business_audit_events', 'INSERT', 'completion audit'],
    ['REASSESS', 'public.idempotency_keys', 'INSERT', 'receipt'],
    ['REASSESS', 'public.reviews', 'INSERT', 'completed history'],
    ['REASSESS', 'public.cases', 'UPDATE', 'Case edge'],
  ] as const;
  it.each(['CONTINUE', 'ADJUST_PLAN', 'REASSESS', 'CORRECTED'] as const)('TC-AS05 rejects silently suppressed %s writes and proof consumption with whole-object rollback', async variant => {
    const corrected = variant === 'CORRECTED';
    const action = corrected ? 'REASSESS' : variant;
    const f = corrected ? await assessmentFixture() : await activeFixture(); const original = await open(f);
    if (corrected) await f.correctAssessment();
    const before = await effects(f); const independent = await independentEffects(f);
    const body = completeBody(f, original.review, action); const h = headers(f, original.review.caseVersion);
    for (const [, table, operation, stage] of silentWritePoints.filter(point => point[0] === action &&
      !(corrected && (point[3] === 'Goal' || point[3] === 'Goal audit')))) {
      const name = `t007_zero_${randomUUID().replaceAll('-', '')}`;
      const condition = table === 'pgboss.job'
        ? `NEW.name='caregiver-followup' AND public.app_family_id()='${f.familyId}' AND NEW.data->'scheduleRevision'='2'::jsonb`
        : table === 'public.business_audit_events' ? `NEW.family_id='${f.familyId}' AND NEW.event_type='${stage === 'Goal audit' ? 'GOAL_REVIEW_STATE_CHANGED' : 'CAREGIVER_REVIEW_COMPLETED'}'`
        : table === 'public.idempotency_keys' ? `NEW.actor_account_id='${f.manager.accountId}' AND NEW.command_type='CASE_COMPLETE_REVIEW'`
        : table === 'public.cases' ? `NEW.id='${f.caseId}'`
        : table === 'app.caregiver_case_review_proofs' ? `NEW.case_id='${f.caseId}' AND NEW.operation='CASE_COMPLETE_REVIEW'` +
          (stage === 'history_settled' ? ' AND NOT OLD.history_settled AND NEW.history_settled'
            : stage === 'consumed' ? ' AND NOT OLD.consumed AND NEW.consumed'
            : stage === 'effects' ? ' AND OLD.effects IS NULL AND NEW.effects IS NOT NULL' : '')
        : `NEW.case_id='${f.caseId}'`;
      const observation = observeCompletionNotice(f, `TEST_ONLY Complete zero-row ${name}`);
      await fixture.admin.query(`CREATE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF ${condition} THEN RAISE NOTICE 'TEST_ONLY Complete zero-row ${name}'; RETURN NULL; END IF; RETURN NEW; END $$`);
      await fixture.admin.query(`CREATE TRIGGER ${name} BEFORE ${operation} ON ${table} FOR EACH ROW EXECUTE FUNCTION public.${name}()`);
      try {
        const rejected = await mutate(f, body, h);
        expect(rejected.statusCode, `${stage}: ${rejected.body}`).toBeGreaterThanOrEqual(400);
        expect(observation.reached, `${stage} reached the actual zero-row trigger`).toBe(true);
        expect(await effects(f), stage).toEqual(before);
        expect(await independentEffects(f), stage).toEqual(independent);
      } finally { observation.dispose(); await fixture.admin.query(`DROP TRIGGER ${name} ON ${table}`); await fixture.admin.query(`DROP FUNCTION public.${name}()`); }
    }
    const control = await mutate(f, body, h); expect(control.statusCode, control.body).toBe(200);
    const after = await effects(f); const proof = after.proofs.find((p: any) => p.operation === 'CASE_COMPLETE_REVIEW');
    expect(proof).toMatchObject({ consumed: true, history_settled: true, action });
    expect(proof.effects.length).toBeGreaterThan(0);
    expect(after.receipts.filter((r: any) => r.command_type === 'CASE_COMPLETE_REVIEW')).toHaveLength(1);
  });

  it('TC-AS05 cannot reuse the valid signed command within the same physical transaction', async () => {
    const f = await activeFixture(); const original = await open(f);
    let intercepted = false; let duplicateDenial: string | undefined;
    f.authority.beforeRule = async tx => {
      delete f.authority.beforeRule;
      const query = tx.query.bind(tx);
      tx.query = ((text: any, values: any) => {
        if (typeof text !== 'string' || !text.includes('app.complete_caregiver_case_review')) return query(text, values);
        // A one-call interceptor restores the real query before either call or
        // pool release; no callback overload is replaced for the fault matrix.
        tx.query = query as typeof tx.query; intercepted = true;
        return (async () => {
          const first = await query(text, values);
          await query('SAVEPOINT test_only_duplicate_complete');
          try { await query(text, values); }
          catch (error) { duplicateDenial = (error as { code?: string }).code; }
          await query('ROLLBACK TO SAVEPOINT test_only_duplicate_complete');
          // End the test-only subtransaction before the real queue insert. Its
          // xmin must belong to the owning physical transaction, not a still
          // open savepoint left by the interception harness.
          await query('RELEASE SAVEPOINT test_only_duplicate_complete');
          return first;
        })();
      }) as typeof tx.query;
    };
    const completed = await mutate(f, completeBody(f, original.review, 'CONTINUE'), headers(f, original.review.caseVersion));
    expect(completed.statusCode, completed.body).toBe(200); expect(intercepted).toBe(true);
    expect(duplicateDenial).toBe('P4R06');
    const after = await effects(f);
    expect(after.reviews).toHaveLength(2); expect(after.schedules).toHaveLength(2); expect(after.jobs).toHaveLength(2);
    expect(after.proofs.filter((p: any) => p.operation === 'CASE_COMPLETE_REVIEW')).toHaveLength(1);
    expect(after.receipts.filter((r: any) => r.command_type === 'CASE_COMPLETE_REVIEW')).toHaveLength(1);
  });

  it.each(['CONTINUE', 'REASSESS'] as const)('TC-AS05 respects real logout and approval withdrawal in both acquisition orders for %s', async action => {
    const f = await activeFixture(false, true, undefined, false, false, action === 'REASSESS' ? 'linked' : undefined); const original = await open(f); const h = headers(f, original.review.caseVersion);
    if (action === 'REASSESS') await f.correctAssessment();
    const reached = Promise.withResolvers<number>(); const proceed = Promise.withResolvers<void>();
    let first = true;
    f.authority.beforeRule = async tx => {
      if (!first) return; first = false;
      reached.resolve((await tx.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
      await proceed.promise;
    };
    const submitted = mutate(f, completeBody(f, original.review, action), h);
    const pid = await Promise.race([reached.promise, submitted.then(r => { throw new Error(`Complete returned before acquisition: ${r.statusCode} ${r.body}`); })]);
    expect(f.authority.publication.activeLeases()).toBeGreaterThan(0);
    let approvalSettled = false;
    const approval = f.authority.publication.revokeApproval().then(() => { approvalSettled = true; });
    const logout = request({ method: 'POST', url: '/api/v1/auth/logout', headers: auth(f.manager.token), payload: {} });
    try { await waitForDatabaseWaiter(pid); expect(approvalSettled).toBe(false); }
    finally { proceed.resolve(); }
    const [completed, revoked] = await Promise.all([submitted, logout]); await approval;
    expect(completed.statusCode, completed.body).toBe(200); expect(revoked.statusCode, revoked.body).toBe(204);
    expect(approvalSettled).toBe(true); expect(f.authority.publication.activeLeases()).toBe(0);
    await expectRejected(f, completeBody(f, original.review, action), 'UNAUTHENTICATED', 401, h);
    const g = await activeFixture(false, true, undefined, false, false, action === 'REASSESS' ? 'linked' : undefined); const pending = await open(g);
    if (action === 'REASSESS') await g.correctAssessment();
    await g.authority.publication.revokeApproval();
    await expectRejected(g, completeBody(g, pending.review, action), 'REVIEW_EVIDENCE_UNVERIFIED', 409, headers(g, pending.review.caseVersion));
  });

  it('TC-AS05 preserves Safety priority and requires a fresh precheck after an already acquired completion advances Case', async () => {
    const f = await activeFixture(); const original = await open(f); await hold(f);
    await expectRejected(f, completeBody(f, original.review, 'REASSESS'), 'SAFETY_HOLD_BLOCKED', 409, headers(f, original.review.caseVersion));
    const g = await activeFixture(); const pending = await open(g); const h = headers(g, pending.review.caseVersion);
    const reached = Promise.withResolvers<number>(); const proceed = Promise.withResolvers<void>(); let first = true;
    g.authority.beforeRule = async tx => { if (!first) return; first = false;
      reached.resolve((await tx.query('SELECT pg_backend_pid() AS pid')).rows[0].pid); await proceed.promise; };
    const submitted = mutate(g, completeBody(g, pending.review, 'CONTINUE'), h);
    const pid = await Promise.race([reached.promise, submitted.then(r => { throw new Error(`Complete returned before Safety test: ${r.statusCode}`); })]);
    const entered = hold(g).then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error }));
    try { await waitForDatabaseWaiter(pid); } finally { proceed.resolve(); }
    const [completed, stale] = await Promise.all([submitted, entered]);
    expect(completed.statusCode, completed.body).toBe(200);
    expect(stale).toMatchObject({ ok: false, error: { code: 'SAFETY_PRECHECK_STALE' } });
    // Safety's original exact-version contract is not weakened. Its owning
    // command recomputes a fresh precheck against the now-committed Case.
    expect(await hold(g)).toMatchObject({ status: 200, body: { status: 'SAFETY_HOLD' } });
    const after = await effects(g);
    expect(after.kase.status).toBe('SAFETY_HOLD'); expect(after.plans[0].review_state).toBe('NEEDS_REVIEW');
    expect(after.schedules.every((s: any) => s.status === 'CANCELLED')).toBe(true);
    expect(after.jobs.every((j: any) => j.state === 'cancelled')).toBe(true);
    expect((await history(g, true)).json().items).toEqual([pending.review, completed.json()]);
  });

  it('TC-AS05 rejects a session that expires during an observed PostgreSQL Case-lock wait', async () => {
    const f = await activeFixture(); const original = await open(f); const before = await effects(f);
    const blocker = await fixture.admin.connect(); let pending: Promise<HttpResponse> | undefined;
    try {
      await blocker.query('BEGIN'); await blocker.query('SELECT id FROM cases WHERE id=$1 FOR UPDATE', [f.caseId]);
      const { rows: [session] } = await blocker.query('SELECT session_epoch,pg_backend_pid() AS pid,EXTRACT(EPOCH FROM clock_timestamp())::float8+2 AS expiry FROM accounts WHERE id=$1', [f.manager.accountId]);
      const token = signToken({ accountId: f.manager.accountId, epoch: session.session_epoch, exp: session.expiry }, process.env.SESSION_SECRET!);
      pending = mutate(f, completeBody(f, original.review, 'CONTINUE'), { ...headers(f, original.review.caseVersion), ...auth(token) });
      await waitForDatabaseWaiter(session.pid);
      await blocker.query('SELECT pg_sleep(GREATEST(0,$1-EXTRACT(EPOCH FROM clock_timestamp()))+0.025)', [session.expiry]);
    } finally { await blocker.query('ROLLBACK'); blocker.release(); }
    const denied = await pending; expect(denied?.statusCode, denied?.body).toBe(401); expect(denied?.json().code).toBe('UNAUTHENTICATED');
    expect(await effects(f)).toEqual(before);
  });

  it('TC-AS05 serializes the existing 040 source event in both orders without borrowing its authority', async () => {
    const f = await activeFixture(); const original = await open(f);
    const reached = Promise.withResolvers<number>(); const proceed = Promise.withResolvers<void>();
    const event = withRlsTransaction(fixture.pool, { ...f.manager, familyId: f.familyId, purpose: 'FAMILY_MANAGEMENT' }, async tx => {
      const changed = (await tx.query('SELECT app.propagate_downstream_dependency_review($1,$2,$3::jsonb) AS effects',
        [f.familyId, f.caseId, JSON.stringify({ type: 'DIALOGUE_MESSAGE', id: f.messageId })])).rows[0].effects;
      reached.resolve((await tx.query('SELECT pg_backend_pid() AS pid')).rows[0].pid); await proceed.promise; return changed;
    });
    const pid = await reached.promise;
    const pending = mutate(f, completeBody(f, original.review, 'CONTINUE'), headers(f, original.review.caseVersion));
    try { await waitForDatabaseWaiter(pid); } finally { proceed.resolve(); }
    expect(await event).toMatchObject({ goalsAffected: 1, contractsAffected: 0 });
    const denied = await pending; expect(denied.statusCode, denied.body).toBe(409); expect(denied.json().code).toBe('REVIEW_EVIDENCE_UNVERIFIED');
    const after = await effects(f);
    expect(after.reviews).toHaveLength(1); expect(after.kase.phase).toBe('REVIEW'); expect(after.kase.version).toBe(original.review.caseVersion);
    expect(after.receipts.some((r: any) => r.command_type === 'CASE_COMPLETE_REVIEW')).toBe(false);
    expect(after.goals[0].review_state).toBe('NEEDS_REVIEW');

    const g = await activeFixture(); const opened = await open(g);
    const acquired = Promise.withResolvers<number>(); const continueCommand = Promise.withResolvers<void>(); let first = true;
    g.authority.beforeRule = async tx => { if (!first) return; first = false;
      acquired.resolve((await tx.query('SELECT pg_backend_pid() AS pid')).rows[0].pid); await continueCommand.promise; };
    const completed = mutate(g, completeBody(g, opened.review, 'REASSESS'), headers(g, opened.review.caseVersion));
    const writer = await Promise.race([acquired.promise, completed.then(r => { throw new Error(`No acquired completion: ${r.statusCode}`); })]);
    const late = propagate(g, { type: 'DIALOGUE_MESSAGE', id: g.messageId });
    try { await waitForDatabaseWaiter(writer); } finally { continueCommand.resolve(); }
    const result = await completed; expect(result.statusCode, result.body).toBe(200);
    expect(await late).toMatchObject({ goalsAffected: 0, contractsAffected: 0 });
    expect((await effects(g)).kase.phase).toBe('ASSESSMENT');
    expect((await history(g, true)).json().items).toEqual([opened.review, result.json()]);
  });

  it.each(['RULE', 'PROTECTION', 'QUALIFICATION', 'APPROVAL', 'KEY', 'SESSION'] as const)('TC-AS05 rolls back when the %s deadline elapses at physical settlement', async kind => {
    // An expiry that is part of the original approval or protection digest must
    // be present at ordinary feasibility/activation. Changing it afterward would
    // correctly fail before COMMIT, and would not prove settlement fencing.
    // Approval/protection have a bounded 20-second fixture window so ordinary
    // activation and OPEN do not exhaust it on a loaded runner. The unchanged
    // NOTICE assertion still requires actual expiry at deferred settlement.
    const f = await activeFixture(false, true, kind === 'APPROVAL' || kind === 'PROTECTION' ? kind : undefined);
    const original = await open(f); const name = `a_t007_deadline_${randomUUID().replaceAll('-', '')}`;
    const deadline: string = kind === 'APPROVAL' ? f.authority.publication.proof.effectiveTo!
      : kind === 'PROTECTION' ? f.authority.protectiveExpiry!
      : (await fixture.admin.query("SELECT to_char((clock_timestamp()+interval '4 seconds') AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS at")).rows[0].at;
    let remove: (() => void) | undefined;
    const originalKeyId = process.env.CAREGIVER_DRAFT_COMMIT_KEY_ID!;
    const expiringKeyId = `t007_expiry_${randomUUID().replaceAll('-', '')}`;
    let h = headers(f, original.review.caseVersion);
    if (kind === 'RULE') f.authority.ruleExpiry = deadline;
    if (kind === 'QUALIFICATION') remove = publications.add(f.authority.publication, { qualification: { ...f.authority.publication.qualification, validTo: deadline } });
    if (kind === 'KEY') {
      await fixture.admin.query('INSERT INTO app.caregiver_draft_commit_keys(key_id,secret,accept_until) VALUES($1,decode($2,\'hex\'),$3)',
        [expiringKeyId, process.env.CAREGIVER_DRAFT_COMMIT_KEY!, deadline]);
      process.env.CAREGIVER_DRAFT_COMMIT_KEY_ID = expiringKeyId;
    }
    if (kind === 'SESSION') {
      const { rows: [account] } = await fixture.admin.query('SELECT session_epoch FROM accounts WHERE id=$1', [f.manager.accountId]);
      h = { ...h, ...auth(signToken({ accountId: f.manager.accountId, epoch: account.session_epoch,
        exp: Date.parse(deadline) / 1000 }, process.env.SESSION_SECRET!)) };
    }
    const observation = observeCompletionNotice(f, `TEST_ONLY Complete settlement ${name}`);
    // Queued before the existing completion settlement constraint on the exact
    // proof INSERT. This delays COMMIT, not an arbitrary sleep in the test.
    await fixture.admin.query(`CREATE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.case_id='${f.caseId}' AND NEW.operation='CASE_COMPLETE_REVIEW' THEN
        RAISE NOTICE 'TEST_ONLY Complete settlement ${name}';
        PERFORM pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM '${deadline}'::timestamptz-clock_timestamp()))+0.025);
      END IF; RETURN NULL; END $$`);
    await fixture.admin.query(`CREATE CONSTRAINT TRIGGER ${name} AFTER INSERT ON app.caregiver_case_review_proofs DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION public.${name}()`);
    try {
      await expectRejected(f, completeBody(f, original.review, 'CONTINUE'),
        kind === 'SESSION' ? 'UNAUTHENTICATED' : 'REVIEW_EVIDENCE_UNVERIFIED', kind === 'SESSION' ? 401 : 409, h);
      expect(observation.reached, `${kind} expired only after the real deferred settlement trigger ran`).toBe(true);
      expect(f.authority.publication.activeLeases()).toBe(0);
    } finally {
      observation.dispose(); remove?.(); process.env.CAREGIVER_DRAFT_COMMIT_KEY_ID = originalKeyId;
      await fixture.admin.query(`DROP TRIGGER ${name} ON app.caregiver_case_review_proofs`); await fixture.admin.query(`DROP FUNCTION public.${name}()`);
      if (kind === 'KEY') await fixture.admin.query('DELETE FROM app.caregiver_draft_commit_keys WHERE key_id=$1', [expiringKeyId]);
    }
  }, 60_000);

  it('TC-AS05 uses a live finite credential for OPEN, Complete, full history and disclosure-only replay after the phase changes', async () => {
    const f = await activeFixture(false, true);
    const originalKeyId = process.env.CAREGIVER_DRAFT_COMMIT_KEY_ID!;
    const finiteKeyId = `t007_live_${randomUUID().replaceAll('-', '')}`;
    await fixture.admin.query("INSERT INTO app.caregiver_draft_commit_keys(key_id,secret,accept_until) VALUES($1,decode($2,'hex'),clock_timestamp()+interval '15 seconds')",
      [finiteKeyId, process.env.CAREGIVER_DRAFT_COMMIT_KEY!]);
    process.env.CAREGIVER_DRAFT_COMMIT_KEY_ID = finiteKeyId;
    try {
      const original = await open(f); const body = completeBody(f, original.review, 'ADJUST_PLAN');
      const h = headers(f, original.review.caseVersion);
      const completed = await mutate(f, body, h); expect(completed.statusCode, completed.body).toBe(200);
      const before = await effects(f);
      await f.authority.publication.revokeApproval(); f.authority.ruleAvailable = false; f.authority.protectiveAvailable = false;
      const replay = await mutate(f, body, h); expect(replay.statusCode, replay.body).toBe(200); expect(replay.json()).toEqual(completed.json());
      const full = await history(f, true); expect(full.statusCode, full.body).toBe(200);
      expect(full.json().items).toEqual([original.review, completed.json()]);
      const old = await history(f); expect(old.statusCode, old.body).toBe(200); expect(old.json().items).toEqual([original.review]);
      const openReplay = await mutate(f, original.payload, original.headers);
      expect(openReplay.statusCode, openReplay.body).toBe(200); expect(openReplay.json()).toEqual(original.review);
      expect(await effects(f)).toEqual(before);
    } finally { process.env.CAREGIVER_DRAFT_COMMIT_KEY_ID = originalKeyId; }
  });

  it('TC-AS05 denies changed/missing execution protection and preserves terminal Tasks during adjustment', async () => {
    const f = await activeFixture(); const original = await open(f); const h = headers(f, original.review.caseVersion);
    const body = completeBody(f, original.review, 'CONTINUE');
    f.authority.protectiveAvailable = false; await expectRejected(f, body, 'REVIEW_EVIDENCE_UNVERIFIED', 409, h);
    f.authority.protectiveAvailable = true; f.authority.isolatedExecutionAuthority = false;
    await expectRejected(f, body, 'REVIEW_EVIDENCE_UNVERIFIED', 409, h); f.authority.isolatedExecutionAuthority = true;
    f.authority.protectiveTransform = facts => facts.map(fact => ({ ...fact, revisionRef: 'TEST_ONLY_CHANGED_PROTECTION' }));
    await expectRejected(f, body, 'PLAN_NOT_CURRENT', 409, h); delete f.authority.protectiveTransform;
    await fixture.admin.query("UPDATE tasks SET state='COMPLETED' WHERE plan_version_id=$1", [f.plan.id]);
    const before = await effects(f);
    const completed = await mutate(f, completeBody(f, original.review, 'ADJUST_PLAN'), h); expect(completed.statusCode, completed.body).toBe(200);
    expect((await effects(f)).tasks).toEqual(before.tasks);
  });

  type CredentialMutation = { name: string; change?: (envelope: any) => void; raw?: (payload: string) => string;
    privateRaw?: (input: string) => string; inputDigest?: 'PRESERVE' | 'FORGE'; missingInput?: boolean;
    domain?: string; flip?: number; crossConnection?: boolean };
  const credentialMutations: CredentialMutation[] = [
    { name: 'duplicate outer protocol', raw: p => p.replace('{', '{"protocol":"contradiction",') },
    { name: 'duplicate canonical rationale', change: e => { e.requestCanonical = e.requestCanonical.replace('"rationale":', '"rationale":"contradiction","rationale":');
      e.requestHash = createHash('sha256').update(e.requestCanonical).digest('hex'); } },
    { name: 'wrong physical transaction', change: e => { e.transactionId = '1'; } },
    { name: 'cross physical connection', crossConnection: true },
    { name: 'wrong purpose', change: e => { e.purpose = 'PHONE_USE_CONTRACT'; } },
    { name: 'wrong actor', change: e => { e.personId = randomUUID(); } },
    { name: 'wrong Family', change: e => { e.familyId = randomUUID(); } },
    { name: 'wrong Case', change: e => { e.caseId = randomUUID(); } },
    { name: 'wrong Plan', change: e => { e.planVersionId = randomUUID(); } },
    { name: 'forged OPEN digest', change: e => { e.snapshot = 'f'.repeat(64); } },
    { name: 'missing affected Goal', change: e => { e.decision.targets = e.decision.targets.filter((t: any) => t.type !== 'GOAL'); } },
    { name: 'forged result source', change: e => { e.decision.result.evidenceRefs = [{ type: 'DIALOGUE_MESSAGE', id: randomUUID() }]; } },
    { name: 'wrong source decision', change: e => { e.sourceAuthority[0].processingDecision = 'BLOCK'; } },
    { name: 'numeric receipt digest', change: e => { e.idempotencyKeyHash = Number('1'.repeat(64)); } },
    { name: 'expired signed envelope', change: e => { e.issuedAt = new Date(Date.now() - 20_000).toISOString(); e.expiresAt = new Date(Date.now() - 10_000).toISOString(); } },
    { name: 'OPEN signature domain', domain: 'xiaoshuyin.phase4.caregiver-case-review.commit.v1' },
    { name: 'activation signature domain', domain: 'xiaoshuyin.phase4.caregiver-plan.validation.v1' },
    { name: 'Checkin signature domain', domain: 'xiaoshuyin.phase4.caregiver-checkin.commit.v1' },
    { name: 'private bytes changed without digest rebinding', privateRaw: p => p + '\n', inputDigest: 'PRESERVE' },
    { name: 'duplicate private decision', privateRaw: p => p.replace('{', '{"decision":null,') },
    { name: 'extra private authority', privateRaw: p => p.replace('{', '{"PASS":true,') },
    { name: 'forged full-input digest', inputDigest: 'FORGE' },
    { name: 'missing private input', missingInput: true },
    { name: 'oversized signed credential', raw: p => p.replace('{', `{"padding":"${'x'.repeat(1_048_576)}",`) },
    ...Array.from({ length: 32 }, (_, flip) => ({ name: `MAC byte ${flip}`, flip })),
  ];
  it.each(['scope', 'MAC 0–15', 'MAC 16–31'] as const)('TC-AS05 rejects signed Complete credential attacks through real HTTP: %s', async part => {
    const f = await activeFixture(); const original = await open(f); const protocol = 'xiaoshuyin.phase4.caregiver-case-review.complete.v1';
    const mutations = credentialMutations.filter(mutation => part === 'scope' ? mutation.flip === undefined
      : part === 'MAC 0–15' ? mutation.flip !== undefined && mutation.flip < 16 : mutation.flip !== undefined && mutation.flip >= 16);
    for (const mutation of mutations) {
      let installed = false; let intercepted = false; let denial: string | undefined;
      f.authority.beforeRule = async tx => {
        if (installed) return; installed = true;
        const query = tx.query.bind(tx);
        tx.query = ((text: any, values: any) => {
          if (typeof text !== 'string' || !text.includes('app.complete_caregiver_case_review')) return query(text, values);
          tx.query = query as typeof tx.query; intercepted = true;
          const outer = JSON.parse(values[1]);
          const envelope = { ...outer, ...JSON.parse(values[3]) }; mutation.change?.(envelope);
          const { inputDigest: _inputDigest, requestCanonical, decision, sourceAuthority, ...signedFields } = envelope;
          const privateInput = mutation.privateRaw?.(canonicalJson({ requestCanonical, decision, sourceAuthority }))
            ?? canonicalJson({ requestCanonical, decision, sourceAuthority });
          const inputDigest = mutation.inputDigest === 'PRESERVE' ? outer.inputDigest : mutation.inputDigest === 'FORGE'
            ? 'f'.repeat(64) : createHash('sha256').update(privateInput).digest('hex');
          const signed = canonicalJson({ ...signedFields, inputDigest });
          const payload = mutation.raw?.(signed) ?? signed; const domain = mutation.domain ?? protocol;
          const key = createHmac('sha256', Buffer.from(process.env.CAREGIVER_DRAFT_COMMIT_KEY!, 'hex')).update(domain + ':signing-key').digest();
          const mac = createHmac('sha256', key).update(domain + ':' + values[0] + ':' + payload).digest();
          if (mutation.flip !== undefined) mac[mutation.flip] ^= 1;
          const args = [values[0], payload, mac, mutation.missingInput ? null : privateInput];
          const executed = mutation.crossConnection ? withRlsTransaction(fixture.pool, { ...f.manager, familyId: f.familyId, purpose: 'FAMILY_MANAGEMENT' },
            other => other.query(text, args)) : query(text, args);
          return executed.catch(error => { denial = error.code; throw error; });
        }) as typeof tx.query;
      };
      const before = await effects(f);
      const response = await mutate(f, completeBody(f, original.review, 'CONTINUE'), headers(f, original.review.caseVersion));
      expect(intercepted, mutation.name).toBe(true); expect(response.statusCode, mutation.name).not.toBe(200);
      expect(denial, mutation.name).toMatch(/^(42501|P4R0[1249])$/); expect(await effects(f), mutation.name).toEqual(before);
    }
    delete f.authority.beforeRule;
    const control = await mutate(f, completeBody(f, original.review, 'CONTINUE'), headers(f, original.review.caseVersion));
    expect(control.statusCode, control.body).toBe(200);
  // Each group deliberately completes 16–24 real protected HTTP commands plus
  // ordinary activation. Preserve every denial/rollback assertion and the
  // per-request timeout; this is a bounded group budget, not a weaker gate.
  }, 60_000);
});
