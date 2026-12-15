import { checkMaintenanceAge, maintenanceAgeCases, registerCaregiverReviewCompleteFixture, type ActiveFixture } from '../support/caregiver-review-complete-fixture.js';
import { randomUUID } from 'node:crypto';
import { createCase } from '../setup/participation.js';
import { setTimeout as delay } from 'node:timers/promises';
import { enterSafetyHold } from '../../apps/server/api/src/safety/enter-safety-hold.js';
import { recordObservation, runSafetyPrecheck, type ApprovedPolicyIdentity } from '@xiaoshuyin/domain';
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import { auth, commandHeaders, login } from '../setup/api.js';
import * as reviews from '../../packages/domain/src/caregiver-action-plan.js';
import { CaregiverStoredReviewCollection } from '../../packages/contracts/src/caregiver-action-plan-schemas.js';
import { describe, expect, it, vi } from 'vitest';

describe('039 maintenance entry', () => {
  const fixture = registerCaregiverReviewCompleteFixture();

  it('recognizes the command but cannot infer stable conditions from a missing observation', async () => {
    const f = await fixture.activeFixture();
    const { review } = await fixture.open(f);
    const before = await fixture.effects(f);
    expect(before.kase.phase).toBe('REVIEW');
    expect(before.reviews[0].protective_condition_observations).toEqual([]);
    const command = {
      operation: 'ENTER_MAINTENANCE', planVersionId: f.plan.id,
      review: { id: review.id, version: 1 },
      sourceRefs: [{ type: 'DIALOGUE_MESSAGE', id: f.messageId }],
    };
    const result = await fixture.mutate(f, command, fixture.headers(f, review.caseVersion));
    const after = await fixture.effects(f);
    expect(after.kase).toEqual(before.kase);
    expect(after.reviews).toEqual(before.reviews);
    expect(result.statusCode, result.body).toBe(409);
  });

  async function eligible(withCheckin = false, observationLifetime?: number) {
    const f = await fixture.activeFixture();
    let target: { taskId: string; checkinId: string } | undefined;
    if (withCheckin) {
      const tasks = await fixture.request({ url: `/api/v1/cases/${f.caseId}/tasks?planVersionId=${f.plan.id}`, headers: auth(f.manager.token) });
      expect(tasks.statusCode).toBe(200);
      const taskId = tasks.json().items[0].id;
      const checkin = await fixture.request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/checkins`,
        headers: fixture.headers(f), payload: { clientSubmissionId: randomUUID(), planVersionId: f.plan.id, taskId,
          executionState: 'PARTIAL', barriers: [], observedChanges: [], newConcerns: [], sourceRefs: [] } });
      expect(checkin.statusCode).toBe(201);
      target = { taskId, checkinId: checkin.json().id };
    }
    const { review } = await fixture.open(f);
    const guardian = await fixture.admin.query('UPDATE person_compliance_profiles SET guardian_person_id=$1 WHERE person_id=$2 AND guardian_person_id IS NULL',
      [f.manager.personId, f.childId]);
    expect(guardian.rowCount).toBe(1);
    const expires = observationLifetime ? new Date(Date.now() + observationLifetime) : null;
    const observation = await withRlsTransaction(fixture.pool,
      { ...f.manager, familyId: f.familyId, purpose: 'FAMILY_MANAGEMENT' }, tx => recordObservation(tx, {
        familyId: f.familyId, caseId: f.caseId, actorAccountId: f.manager.accountId,
        actorPersonId: f.manager.personId, purpose: 'FAMILY_MANAGEMENT',
      }, {
        subjectPersonId: f.childId, sourcePersonId: f.manager.personId, sourceKind: 'GUARDIAN_OBSERVATION',
        occurredTimeState: 'UNKNOWN', confirmationStatus: 'UNCONFIRMED',
        validUntil: expires,
        observationCode: 'test_only.maintenance.' + randomUUID(),
        value: { state: 'KNOWN', type: 'NUMBER', valueNumber: 8, unit: 'hours' },
      }));
    const ref = { type: 'OBSERVATION', id: observation.id };
    const maintenance = {
      stableConditions: ['合成保护条件'], retainedPractices: ['保留原约定'],
      checkpoints: [new Date(Date.now() + 86400000).toISOString()],
      relapseSignals: ['合成复发信号'], reentryConditions: ['按约定重新评估'],
    };
    f.authority.ruleExpiry = new Date(Date.now() + 60000).toISOString();
    f.authority.transformRule = (result, input) => {
      if (input.request.operation === 'COMPLETE') return result;
      expect(input.request.operation).toBe('ENTER_MAINTENANCE');
      expect(input.currentSources).toContainEqual(expect.objectContaining({ ref, observationValueState: 'KNOWN' }));
      return { ...result, action: 'MAINTENANCE', actionSupport: 'PROTECTED_IMPROVEMENT',
        outcomeCandidate: 'IMPROVED', protectiveConditionObservations: [ref], protectionEvidence: [{ conditionIndex: 0, observation: ref }], maintenance };
    };
    const body = { operation: 'ENTER_MAINTENANCE', planVersionId: f.plan.id,
      review: { id: review.id, version: 1 }, sourceRefs: [ref] };
    return { f, review, body, maintenance, target, expires, headers: fixture.headers(f, review.caseVersion) };
  }

  const coldHistory = (caseId: string, token: string) => fixture.request({
    url: `/api/v1/cases/${caseId}/reviews?view=FULL_HISTORY`, headers: auth(token),
  });

  it.each(maintenanceAgeCases)('D4 legacy observation maintenance %s', async scenario => {
    await checkMaintenanceAge(fixture, scenario, await eligible());
  });

  it('enters once from the signed review and reads the same private record after login', async () => {
    const { f, review, body, maintenance, headers } = await eligible();
    expect((await coldHistory(f.caseId, f.manager.token)).statusCode).toBe(404);
    const result = await fixture.mutate(f, body, headers);
    expect(result.statusCode, result.body).toBe(200);
    const receipt = result.json();
    expect(receipt).toMatchObject({ ...maintenance, planVersionId: f.plan.id, version: 1,
      review: { id: review.id, version: 2 }, caseVersion: review.caseVersion + 1 });
    const history = await fixture.history(f, true);
    expect(history.statusCode, history.body).toBe(200);
    expect(history.json().items).toMatchObject([{ id: review.id, version: 1 },
      { id: review.id, version: 2, nextAction: 'MAINTENANCE', completionBasis: null }]);
    const stored = await fixture.admin.query(`SELECT stable_conditions AS "stableConditions", retained_practices AS "retainedPractices",
      checkpoints, relapse_signals AS "relapseSignals", reentry_conditions AS "reentryConditions"
      FROM app.case_maintenance_entries WHERE id=$1 AND case_id=$2`, [receipt.id, f.caseId]);
    expect(stored.rows).toEqual([{ ...maintenance, checkpoints: maintenance.checkpoints.map(t => new Date(t)) }]);
    const replay = await fixture.mutate(f, body, headers);
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toEqual(receipt);
    const after = await fixture.effects(f);
    expect(after.kase).toMatchObject({ phase: 'MAINTENANCE', status: 'OPEN', is_primary: true, version: receipt.caseVersion });
    expect(after.reviews).toHaveLength(2);
    expect(after.reviews[1].next_action).toBe('MAINTENANCE');
    const session = await login(fixture.api, f.signInCode);
    const discovered = await coldHistory(f.caseId, session.token);
    expect(discovered.statusCode, discovered.body).toBe(200);
    expect(discovered.json()).toEqual(history.json());
    expect(discovered.headers['cache-control']).toBe('no-store');
    const base = `/api/v1/cases/${f.caseId}/reviews`;
    for (const suffix of ['', '?view=MAINTENANCE', '?view=FULL_HISTORY&planVersionId=']) {
      expect((await fixture.request({ url: base + suffix, headers: auth(session.token) })).statusCode).toBe(422);
    }
    const wrong = await fixture.request({ url: base + '?view=FULL_HISTORY&planVersionId=' + randomUUID(), headers: auth(session.token) });
    expect(wrong.statusCode).toBe(404);
    const stranger = await login(fixture.api, randomUUID());
    expect((await coldHistory(f.caseId, stranger.token)).statusCode).toBe(404);
    const read = await fixture.request({ url: `${base}?view=MAINTENANCE&planVersionId=${discovered.json().planVersionId}`,
      headers: auth(session.token) });
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json()).toEqual(receipt);
    expect(discovered.headers.etag).toBe(read.headers.etag);
    expect(read.headers['cache-control']).toBe('no-store');
  });

  it('keeps only the authorized original and completion marker after observation expiry', async () => {
    const { f, body, headers, expires } = await eligible(false, 4000);
    const entry = await fixture.mutate(f, body, headers);
    expect(entry.statusCode, entry.body).toBe(200);
    const before = await fixture.history(f, true);
    expect(before.statusCode).toBe(200);
    const [original, completed] = before.json().items;
    expect(completed).toMatchObject({ id: original.id, version: 2, nextAction: 'MAINTENANCE',
      protectiveConditionObservations: body.sourceRefs });
    expect(expires).toBeTruthy();
    await fixture.admin.query('SELECT pg_sleep(greatest(0,extract(epoch FROM $1::timestamptz-clock_timestamp())))', [expires]);
    const read = await fixture.request({ url: `/api/v1/cases/${f.caseId}/reviews?view=MAINTENANCE&planVersionId=${f.plan.id}`,
      headers: auth(f.manager.token) });
    expect(read.statusCode).toBe(404);
    const history = await fixture.history(f, true);
    expect(history.statusCode).toBe(200);
    expect(history.json()).toEqual({ planVersionId: f.plan.id, items: [original,
      { id: original.id, version: 2, completedAt: completed.completedAt, state: 'COMPLETED_BASIS_EXPIRED' }] });
    expect(history.headers['cache-control']).toBe('no-store');
    expect((await fixture.mutate(f, body, headers)).statusCode).toBe(404);
    const session = await login(fixture.api, f.signInCode);
    const discovered = await coldHistory(f.caseId, session.token);
    expect(discovered.statusCode).toBe(200);
    expect(discovered.json()).toEqual(history.json());
    const revoked = await fixture.admin.query(
      'UPDATE person_compliance_profiles SET guardian_person_id=NULL WHERE person_id=$1 AND guardian_person_id=$2',
      [f.childId, f.manager.personId]);
    expect(revoked.rowCount).toBe(1);
    expect((await coldHistory(f.caseId, session.token)).statusCode).toBe(404);
    expect((await fixture.request({ url: `/api/v1/cases/${f.caseId}/reviews?view=FULL_HISTORY&planVersionId=${f.plan.id}`,
      headers: auth(session.token) })).statusCode).toBe(404);
  });

  it('uses the observation clock only at expiry and two and five years later', async () => {
    const { f, body, headers, expires } = await eligible(false, 600_000);
    expect((await fixture.mutate(f, body, headers)).statusCode).toBe(200);
    const before = await fixture.history(f, true);
    const [original, completed] = before.json().items;
    const resolve = reviews.resolveCaregiverFeedbackSources;
    for (const years of [0, 2, 5]) {
      const session = await login(fixture.api, f.signInCode);
      let hits = 0;
      let restoreClock: (() => void) | undefined;
      const authority = vi.spyOn(reviews, 'resolveCaregiverFeedbackSources').mockImplementation(async (tx, scope, refs, reports) => {
        const result = await resolve(tx, scope, refs, reports);
        if (refs.some(ref => ref.id === body.sourceRefs[0]!.id)) {
          const query = tx.query.bind(tx);
          // Keep authorization queries on the real database clock.
          const clock = vi.spyOn(tx, 'query').mockImplementation(((statement: string, ...args: unknown[]) => {
            if (statement !== 'SELECT clock_timestamp() AS observation_clock') {
              return Reflect.apply(query, tx, [statement, ...args]);
            }
            clock.mockRestore();
            restoreClock = undefined;
            hits++;
            return query('SELECT $1::timestamptz + make_interval(years => $2) AS observation_clock', [expires, years]);
          }) as typeof tx.query);
          restoreClock = () => clock.mockRestore();
        }
        return result;
      });
      try {
        for (const suffix of ['', '&planVersionId=' + f.plan.id]) {
          const history = await fixture.request({ url: `/api/v1/cases/${f.caseId}/reviews?view=FULL_HISTORY${suffix}`,
            headers: auth(session.token) });
          expect(history.statusCode, history.body).toBe(200);
          expect(history.json().items).toEqual([original, { id: original.id, version: 2,
            completedAt: completed.completedAt, state: 'COMPLETED_BASIS_EXPIRED' }]);
        }
        expect(hits).toBe(2);
      } finally { restoreClock?.(); authority.mockRestore(); }
      expect((await coldHistory(f.caseId, session.token)).json()).toEqual(before.json());
    }
  });

  it('rejects inconsistent signed history before disclosing a maintenance completion', async () => {
    const { f, body, headers } = await eligible(false, 600_000);
    expect((await fixture.mutate(f, body, headers)).statusCode).toBe(200);
    const read = reviews.readCaregiverCaseReviews;
    for (const fault of ['missing original', 'wrong version', 'changed source', 'future start', 'never valid', 'ambiguous']) {
      const reader = vi.spyOn(reviews, 'readCaregiverCaseReviews').mockImplementationOnce(async (tx, commit) => {
        const history = CaregiverStoredReviewCollection.parse(await read(tx, commit));
        const completed = history.items[1]!;
        const source = completed.sourceIndex.find(entry => entry.ref.id === body.sourceRefs[0]!.id)!;
        if (fault === 'missing original') history.items.shift();
        if (fault === 'wrong version') completed.caseVersion++;
        if (fault === 'changed source') source.confirmationStatus = 'DISPUTED';
        if (fault === 'future start') source.validFrom = new Date(Date.now() + 5000).toISOString();
        if (fault === 'never valid') source.validUntil = completed.openedAt;
        if (fault === 'ambiguous') history.items.push(completed);
        return history;
      });
      try {
        const result = await coldHistory(f.caseId, f.manager.token);
        expect(result.statusCode, fault).toBe(404);
        expect(reader).toHaveBeenCalledOnce();
        expect(result.body).not.toContain(f.plan.id);
      } finally { reader.mockRestore(); }
    }
  });

  it('denies both current read and replay after loss of guardian scope', async () => {
    const { f, body, headers } = await eligible();
    expect((await fixture.mutate(f, body, headers)).statusCode).toBe(200);
    const revoked = await fixture.admin.query(
      'UPDATE person_compliance_profiles SET guardian_person_id=NULL WHERE person_id=$1 AND guardian_person_id=$2',
      [f.childId, f.manager.personId]);
    expect(revoked.rowCount).toBe(1);
    const session = await login(fixture.api, f.signInCode);
    const read = await fixture.request({ url: `/api/v1/cases/${f.caseId}/reviews?view=MAINTENANCE&planVersionId=${f.plan.id}`,
      headers: auth(session.token) });
    expect(read.statusCode).toBe(404);
    expect((await fixture.mutate(f, body, { ...headers, ...auth(session.token) })).statusCode).toBe(404);
  });

  it('serializes racing identical keys and rejects caller-supplied conclusions', async () => {
    const { f, body, headers, maintenance } = await eligible();
    expect((await fixture.mutate(f, { ...body, maintenance }, headers)).statusCode).toBe(422);
    const [first, second] = await Promise.all([fixture.mutate(f, body, headers), fixture.mutate(f, body, headers)]);
    expect([first.statusCode, second.statusCode]).toEqual([200, 200]);
    expect(first.json()).toEqual(second.json());
    expect((await fixture.effects(f)).reviews).toHaveLength(2);
  });

  it.each(['unbound condition', 'expired decision', 'worsening'] as const)('rejects %s without closing the review', async kind => {
    const { f, body, headers } = await eligible();
    const before = await fixture.effects(f);
    const decision = f.authority.transformRule!;
    f.authority.transformRule = (result, input) => {
      const signed = decision(result, input);
      if (kind === 'unbound condition') return { ...signed, protectionEvidence: [{ conditionIndex: 1, observation: body.sourceRefs[0] }] };
      if (kind === 'expired decision') return { ...signed, validUntil: new Date(Date.now() - 60000).toISOString() };
      return { ...signed, outcomeCandidate: 'WORSENED' };
    };
    const denied = await fixture.mutate(f, body, headers);
    expect(denied.statusCode, denied.body).toBe(409);
    expect(await fixture.effects(f)).toEqual(before);
  });

  it('rolls back the entire transition if the command receipt is missing', async () => {
    const { f, body, headers } = await eligible();
    const before = await fixture.effects(f);
    const name = 'omit_receipt_' + randomUUID().replaceAll('-', '');
    await fixture.admin.query(`CREATE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
      CREATE TRIGGER ${name} BEFORE INSERT ON public.idempotency_keys FOR EACH ROW
      WHEN (NEW.command_type='CASE_ENTER_MAINTENANCE' AND NEW.actor_account_id='${f.manager.accountId}'::uuid)
      EXECUTE FUNCTION public.${name}()`);
    try {
      const denied = await fixture.mutate(f, body, headers);
      expect(denied.statusCode, denied.body).toBe(500);
      expect(denied.json().code).toBe('INTERNAL_ERROR');
      expect(await fixture.effects(f)).toEqual(before);
    } finally {
      await fixture.admin.query(`DROP TRIGGER ${name} ON public.idempotency_keys; DROP FUNCTION public.${name}()`);
    }
    expect((await fixture.mutate(f, body, headers)).statusCode).toBe(200);
  });

  it.each(['separate key', 'ordinary completion', 'wait'] as const)('allows only one transition against %s', async kind => {
    const { f, review, body, headers, target } = await eligible(kind === 'wait');
    const other = kind === 'separate key' ? body : kind === 'ordinary completion' ? fixture.completeBody(f, review, 'CONTINUE') :
      { operation: 'WAIT', planVersionId: f.plan.id, review: body.review, ...target, reason: '本人再观察一次。' };
    const responses = await Promise.all([fixture.mutate(f, body, headers),
      fixture.mutate(f, other, fixture.headers(f, review.caseVersion))]);
    expect(responses.map(r => r.statusCode).sort()).toEqual([200, 409]);
    const after = await fixture.effects(f);
    expect(after.kase.version).toBe(review.caseVersion + 1);
    expect(after.reviews).toHaveLength(after.kase.status === 'WAITING' ? 1 : 2);
  });

  it('uses the resumed case version without replacing the open review', async () => {
    const { f, body, headers, target } = await eligible(true);
    const wait = await fixture.mutate(f, { operation: 'WAIT', planVersionId: f.plan.id, review: body.review,
      ...target, reason: '本人再观察一次。' }, headers);
    expect(wait.statusCode, wait.body).toBe(200);
    const waitId = wait.json().waitId;
    const report = await fixture.mutate(f, { operation: 'REPORT_WAIT_OBSERVATION', waitId,
      answer: { state: 'OBSERVED_CHANGE', statement: '晚间观察到变化。' } }, fixture.headers(f, wait.json().caseVersion));
    expect(report.statusCode, report.body).toBe(200);
    const resume = await fixture.mutate(f, { operation: 'RESUME_AFTER_INFORMATION', waitId,
      reportId: report.json().reportId }, fixture.headers(f, report.json().caseVersion));
    expect(resume.statusCode, resume.body).toBe(200);
    const entry = await fixture.mutate(f, { ...body, sourceRefs: [...body.sourceRefs, report.json().result.sourceRef] },
      fixture.headers(f, resume.json().caseVersion));
    expect(entry.statusCode, entry.body).toBe(200);
    expect(entry.json()).toMatchObject({ caseVersion: resume.json().caseVersion + 1, review: { id: body.review.id, version: 2 } });
  });
  async function hold(f: ActiveFixture) {
    const { rows: [kase] } = await fixture.admin.query('SELECT version,status FROM cases WHERE id=$1', [f.caseId]);
    const identity: ApprovedPolicyIdentity = { policyRef: 'TEST_ONLY:039:maintenance-safety', policyVersion: '1', ruleRef: 'TEST_ONLY:039:maintenance-safety-rule', ruleVersion: '1' };
    return enterSafetyHold(fixture.pool, { accountId: f.manager.accountId, personId: f.manager.personId, caseId: f.caseId, expectedCaseVersion: kase.version,
      idempotencyKey: randomUUID(), trustedPolicyIdentity: identity, decision: runSafetyPrecheck({
        case: { caseId: f.caseId, status: kase.status, version: kase.version }, trustedPolicyIdentity: identity,
        approvedEvaluation: { ...identity, outcome: 'HOLD_REQUIRED', riskCategoryRef: 'TEST_ONLY:039:maintenance-risk', evidenceRefs: [{ kind: 'EVIDENCE', ref: f.messageId }] } }) });
  }

  async function waitForDatabaseWaiter(blockingPid: number) {
    for (let attempt = 0; attempt < 200; attempt++) {
      const { rows: [wait] } = await fixture.admin.query('SELECT EXISTS(SELECT FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS blocked', [blockingPid]);
      if (wait.blocked) return;
      await delay(15);
    }
    throw new Error('Maintenance did not reach the expected PostgreSQL lock');
  }

  it.each(['Safety', 'withdrawal', 'demotion'] as const)('rechecks %s after the owner of the case lock commits', async kind => {
    const { f, review, body, headers } = await eligible();
    const candidate = kind === 'demotion' ? await createCase(fixture.api, f.manager.token, 'maintenance-' + randomUUID()) : null;
    if (candidate) expect(candidate.statusCode, candidate.body).toBe(201);
    const competing = async (version: number) => {
      if (kind === 'Safety') {
        try {
          return (await hold(f)).status;
        } catch (error) {
          if ((error as { code?: string }).code === 'SAFETY_PRECHECK_STALE') return 409;
          throw error;
        }
      }
      const response = candidate ? await fixture.request({ method: 'POST', url: `/api/v1/cases/${candidate.json().id}/switch-primary`,
        headers: commandHeaders(f.manager.token), payload: { reason: '合成主线切换', expectedPrimaryCaseId: f.caseId, expectedPrimaryVersion: version } }) :
        await fixture.request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/close`,
          headers: fixture.headers(f, version), payload: { reason: 'USER_WITHDREW' } });
      return response.statusCode;
    };
    const opened = await fixture.effects(f);
    expect(opened.schedules).toHaveLength(1);
    const original = opened.schedules[0];
    expect(original).toMatchObject({ plan_version_id: f.plan.id, schedule_revision: 1, status: 'CANCELLED' });
    expect(opened.jobs).toHaveLength(1);
    expect(opened.jobs[0]).toMatchObject({ singleton_key: original.id + ':' + original.schedule_revision, state: 'cancelled' });
    const reached = Promise.withResolvers<number>();
    const proceed = Promise.withResolvers<void>();
    f.authority.beforeRule = async tx => {
      reached.resolve((await tx.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
      await proceed.promise;
    };
    const submitted = fixture.mutate(f, body, headers);
    const pid = await Promise.race([reached.promise, submitted.then(r => { throw new Error('Early HTTP ' + r.statusCode); })]);
    const blocked = competing(review.caseVersion);
    try { await waitForDatabaseWaiter(pid); } finally { proceed.resolve(); }
    const entry = await submitted;
    expect(entry.statusCode, entry.body).toBe(200);
    expect(await blocked).toBe(409);
    const entered = await fixture.effects(f);
    expect(entered.kase.phase).toBe('MAINTENANCE');
    expect(entered.schedules).toEqual(opened.schedules);
    expect(entered.jobs).toEqual(opened.jobs);
    const discovery = await coldHistory(f.caseId, f.manager.token);
    expect(discovery.statusCode).toBe(200);
    expect(await competing(entry.json().caseVersion)).toBe(200);
    const current = await fixture.request({
      url: `/api/v1/cases/${f.caseId}/reviews?view=MAINTENANCE&planVersionId=${discovery.json().planVersionId}`,
      headers: auth(f.manager.token) });
    expect(current.statusCode).toBe(404);
    const exactHistory = await fixture.history(f, true);
    if (kind === 'Safety') expect(exactHistory.statusCode).toBe(404);
    else {
      expect(exactHistory.statusCode).toBe(200);
      expect(exactHistory.json()).toEqual(discovery.json());
    }
    const after = await fixture.effects(f);
    expect(after.kase).toMatchObject(kind === 'Safety' ? { status: 'SAFETY_HOLD' } :
      kind === 'withdrawal' ? { status: 'CLOSED' } : { is_primary: false });
    expect((await coldHistory(f.caseId, f.manager.token)).statusCode).toBe(404);
    expect(after.schedules.every((s: { status: string }) => s.status === 'CANCELLED')).toBe(true);
    expect(after.jobs.every((j: { state: string }) => j.state === 'cancelled')).toBe(true);
    const replay = await fixture.mutate(f, body, headers);
    expect([404, 409]).toContain(replay.statusCode);
    expect(await fixture.effects(f)).toEqual(after);
  });
});
