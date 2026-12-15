import { checkMaintenanceAge, maintenanceAgeCases, registerCaregiverReviewCompleteFixture, type ActiveFixture } from '../support/caregiver-review-complete-fixture.js';
import { distinguishableChoices } from '../../apps/server/api/src/services/review-protection-observation.js';
import { setTimeout as delay } from 'node:timers/promises';
import { enterSafetyHold } from '../../apps/server/api/src/safety/enter-safety-hold.js';
import { createConsentRequest, grantConsent, createMember, revokeConsent } from '../setup/api.js';
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import { hashPayload, runSafetyPrecheck, recordObservation } from '@xiaoshuyin/domain';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../apps/server/api/src/app.js';
import { login, auth, commandHeaders, type LoginResult } from '../setup/api.js';

// T007 PO1–5. Every call traverses a real TCP socket.
describe('T007 Review Protection Observation real HTTP perimeter', () => {
  let app: FastifyInstance;
  let base: string;
  let manager: LoginResult;
  async function request(input: { method?: string; url: string; headers?: Record<string,string>; payload?: unknown }) {
    const response = await fetch(base + input.url, {
      method: input.method ?? 'GET',
      headers: { ...(input.payload === undefined ? {} : { 'content-type': 'application/json' }), ...input.headers },
      body: input.payload === undefined ? undefined : JSON.stringify(input.payload),
      signal: AbortSignal.timeout(20_000),
    });
    const body = await response.text();
    return { statusCode: response.status, body, json: () => JSON.parse(body) };
  }
  beforeAll(async () => {
    app = await buildApp();
    base = await app.listen({ host: '127.0.0.1', port: 0 });
    manager = await login({ inject: request } as unknown as FastifyInstance, `po106-${randomUUID()}`);
  });
  afterAll(async () => { await app?.close(); });

  const path = `/api/v1/cases/${randomUUID()}/reviews`;
  const url = path + '?view=REVIEW_PROTECTION_OBSERVATIONS';
  const payload = { operation: 'RECORD_REVIEW_PROTECTION_OBSERVATION', planVersionId: randomUUID(),
    review: { id: randomUUID(), version: 1 }, goal: { id: randomUUID(), version: 1 },
    definitionRef: 'a'.repeat(64), conditionIndex: 0, occurredTimeState: 'UNKNOWN', occurredAt: null,
    value: { state: 'KNOWN', type: 'BOOLEAN', valueBoolean: false } };
  for (const input of [{ url }, { method: 'POST', url: path, payload }]) {
    it(`authenticates then conceals missing Case on ${input.method ?? 'GET'}`, async () => {
      expect((await request(input)).statusCode).toBe(401);
      const reply = await request({ ...input, headers: { ...commandHeaders(manager.token), 'if-match': '"case-v1"' } });
      expect(reply.statusCode, reply.body).toBe(404);
      expect(reply.json().code).toBe('CASE_NOT_FOUND');
    });
  }
  it('rejects extra query and forged authority, time or value', async () => {
    const headers = { ...commandHeaders(manager.token), 'if-match': '"case-v1"' };
    expect((await request({ url: url + '&planVersionId=' + randomUUID(), headers })).statusCode).toBe(422);
    for (const fields of [{ subjectPersonId: randomUUID() }, { validUntil: new Date() }, { recordedAt: new Date() },
      { conditionIndex: -1 }, { definitionRef: '' }, { occurredTimeState: 'KNOWN' }, { occurredAt: new Date() },
      { value: { ...payload.value, unit: 'x' } }, { value: { state: 'UNKNOWN', valueBoolean: true } }]) {
      const reply = await request({ method: 'POST', url: path, headers, payload: { ...payload, ...fields } });
      expect(reply.statusCode, reply.body).toBe(422);
    }
  });
});

describe('T007 PO1–5 protected observation capture over TCP', () => {
  const fixture = registerCaregiverReviewCompleteFixture();
  const read = (f: ActiveFixture, token = f.manager.token) => fixture.request({
    url: `/api/v1/cases/${f.caseId}/reviews?view=REVIEW_PROTECTION_OBSERVATIONS`, headers: auth(token) });
  async function prepare(guardian = true, checkin = false, consent = false, lifetime?: number, assessment?: 'linked' | 'unrelated') {
    const f = await fixture.activeFixture(false, false, undefined, consent, false, { guardian, assessment,
      conditions: ['合成孩子本人条件甲', '合成孩子本人条件乙'] });
    if (checkin) {
      const tasks = await fixture.request({ url: `/api/v1/cases/${f.caseId}/tasks?planVersionId=${f.plan.id}`, headers: auth(f.manager.token) });
      const report = await fixture.request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/checkins`,
        headers: fixture.headers(f), payload: { clientSubmissionId: randomUUID(), planVersionId: f.plan.id, taskId: tasks.json().items[0].id,
          executionState: 'PARTIAL', barriers: [], observedChanges: [], newConcerns: [], sourceRefs: [] } });
      expect(report.statusCode, report.body).toBe(201);
    }
    const { review } = await fixture.open(f);
    const validFrom = new Date(Date.now() - 1000).toISOString();
    const state = { available: true, version: 1, subject: f.childId, validUntil: lifetime ? new Date(Date.now()+lifetime).toISOString() : null,
      textInput: false, source: f.manager.personId, purpose: '', chainHead: true, validEvidence: true, permissionUntil: null as string | null };
    f.authority.readDefinitions = async (tx, input) => {
      if (!state.available) return [];
      const grant = (personId: string) => ({ personId, processing: true, disclosure: true,
        evidenceRef: 'TEST_ONLY:' + personId, chainHead: state.chainHead, consentVersion: 1, evidenceValid: state.validEvidence,
        validFrom, validUntil: state.permissionUntil });
      return input.conditions.map((_: string, conditionIndex: number) => ({ bindingDigest: hashPayload(input),
        source: grant(state.source), subject: grant(state.subject), purpose: state.purpose || input.purpose,
        definition: { conditionIndex, subjectPersonId: state.subject, subjectIdentifiable: true,
          definitionId: 'isolated-' + conditionIndex, definitionVersion: state.version, contentHash: hashPayload(conditionIndex),
          policyKey: 'TEST_ONLY_T007_REVIEW_RULE', policyVersion: 1, policyHash: hashPayload('TEST_ONLY_T007_REVIEW_RULE:1'),
          observationCode: 'test_only.po106.' + conditionIndex, confirmationStatus: 'UNCONFIRMED',
          input: { ...(state.textInput ? { valueType: 'TEXT' } : { valueType: 'NUMBER', unit: 'test' }), valueStates: ['KNOWN','UNKNOWN'], occurredTimeStates: ['KNOWN','UNKNOWN'] },
          validFrom, validUntil: state.validUntil } }));
    };
    return { f, state, review };
  }
  function command(target: any, conditionIndex: number, valueNumber: number) {
    return { operation: 'RECORD_REVIEW_PROTECTION_OBSERVATION', planVersionId: target.planVersionId,
      review: target.review, goal: target.goal, conditionIndex, definitionRef: target.conditions[conditionIndex].definitionRef,
      occurredTimeState: 'UNKNOWN', occurredAt: null, value: { state: 'KNOWN', type: 'NUMBER', valueNumber, unit: 'test' } };
  }
  it('records distinct observations and replays only with current permission', async () => {
    const { f, state, review } = await prepare();
    const initial = await read(f);
    expect(initial.statusCode, initial.body).toBe(200);
    expect(initial.json().state, initial.body).toBe('AVAILABLE');
    expect(initial.headers.etag).toBe(`"case-v${review.caseVersion}"`);
    expect(initial.headers['cache-control']).toBe('no-store');
    const headers = fixture.headers(f, review.caseVersion);
    const payload = command(initial.json(), 0, 3);
    const write = () => fixture.mutate(f, payload, headers);
    const [a,b] = await Promise.all([write(), write()]);
    expect(a.statusCode, a.body).toBe(200);
    expect(b.json()).toEqual(a.json());
    expect(a.headers.etag).toBe(initial.headers.etag);
    expect(a.headers['cache-control']).toBe('no-store');
    const current = await read(f);
    expect(current.statusCode, current.body).toBe(200);
    expect(current.json().conditions[0].choices).toEqual([{ sourceRef: a.json().sourceRef, recordedAt: a.json().recordedAt,
      occurredTimeState: 'UNKNOWN', occurredAt: null, value: payload.value }]);
    expect((await fixture.mutate(f, command(initial.json(),0,4), headers)).json().code).toBe('IDEMPOTENCY_CONFLICT');
    state.available = false;
    expect((await write()).statusCode).toBe(404);
    expect((await read(f)).json()).toEqual({ state: 'UNAVAILABLE', view: 'REVIEW_PROTECTION_OBSERVATIONS' });
  });
  async function collected(lifetime?: number, assessment?: 'linked' | 'unrelated') {
    const { f, state, review } = await prepare(true, false, assessment !== undefined, lifetime, assessment);
    const initial = (await read(f)).json();
    const write = async (idx: number, value: number) => {
      const result = await fixture.mutate(f, command(initial, idx, value), fixture.headers(f, review.caseVersion));
      expect(result.statusCode, result.body).toBe(200);
      return result.json().sourceRef;
    };
    const first = await write(0, 7);
    const second = await write(1, 4);
    const latest = await write(0, 5);
    const maintenance = { stableConditions: ['合成保护条件'], retainedPractices: ['合成保留事项'],
      checkpoints: [new Date(Date.now()+86400000).toISOString()], relapseSignals: ['合成信号'], reentryConditions: ['合成条件'] };
    f.authority.ruleExpiry = new Date(Date.now()+60000).toISOString();
    f.authority.transformRule = (result, input) => ({ ...result, action: 'MAINTENANCE',
      actionSupport: 'PROTECTED_IMPROVEMENT', outcomeCandidate: 'IMPROVED',
      protectiveConditionObservations: [first, second],
      protectionEvidence: [{ conditionIndex: 0, observation: first }, { conditionIndex: 1, observation: second }], maintenance });
    const enter = (sourceRefs: unknown[]) => ({ operation: 'ENTER_MAINTENANCE', planVersionId: initial.planVersionId,
      review: initial.review, sourceRefs });
    return { f, state, review, first, second, latest, enter, initial };
  }
  it.each(maintenanceAgeCases)('D4 bound observation maintenance %s', async scenario => {
    const { f, review, first, second, enter } = await collected();
    await checkMaintenanceAge(fixture, scenario, {
      f, body: enter([second, first]), headers: fixture.headers(f, review.caseVersion),
    });
  });

  it.each(['unrelated', 'linked'] as const)('after entering, refresh after real A3000 correction (%s)', async link => {
    const { f, review, first, second, enter } = await collected(undefined, link);
    const headers = fixture.headers(f, review.caseVersion);
    const receipt = await fixture.mutate(f, enter([second, first]), headers);
    expect(receipt.statusCode, receipt.body).toBe(200);
    const before = await fixture.effects(f);
    expect(before.goals[0].review_state).toBe('CURRENT');
    expect(before.kase.phase).toBe('MAINTENANCE');
    const fetchReview = (view: string, token = f.manager.token) =>
       fixture.request({url:'/api/v1/cases/'+f.caseId+'/reviews?view='+view, headers:auth(token)});
    const valid = await fetchReview('MAINTENANCE&planVersionId='+f.plan.id);
    expect(valid.statusCode).toBe(200);
    expect(valid.json()).toEqual(receipt.json());
    await f.correctAssessment();
    const after = await fixture.effects(f);
    expect(after.kase).toEqual(before.kase);
    expect(after.reviews).toEqual(before.reviews);
    expect(after.plans).toEqual(before.plans);
    expect(after.goals[0].review_state).toBe(link === 'linked' ? 'NEEDS_REVIEW' : 'CURRENT');
    const signedOut = await fixture.request({method:'POST', url:'/api/v1/auth/logout', headers:auth(f.manager.token)});
    expect(signedOut.statusCode).toBe(204);
    const session = await login(fixture.api, f.signInCode);
    const beforeReads = await fixture.effects(f);
    const history = await fetchReview('FULL_HISTORY', session.token);
    const current = await fetchReview('MAINTENANCE&planVersionId='+history.json().planVersionId, session.token);
    const replay = await fixture.mutate(f, enter([second, first]), {...headers, ...auth(session.token)});
    expect(history.statusCode).toBe(200);
    expect(history.json().items[1]).toMatchObject({id:review.id, version:2, nextAction:'MAINTENANCE'});
    expect(history.json().planVersionId).toBe(f.plan.id);
    expect(await fixture.effects(f)).toEqual(beforeReads);
    expect(history.json().items[1].state).toBeUndefined();
    if (link === 'unrelated') {
      expect(current.statusCode).toBe(200);
      expect(replay.statusCode).toBe(200);
      expect(current.json()).toEqual(receipt.json());
      expect(replay.json()).toEqual(receipt.json());
    } else {
      expect.soft(current.statusCode).toBe(404);
      expect.soft(replay.statusCode).toBe(404);
      expect.soft(current.json().retainedPractices).toBeUndefined();
      expect.soft(replay.json().retainedPractices).toBeUndefined();
      const recovered = await fetchReview('FULL_HISTORY', session.token);
      expect(recovered.statusCode).toBe(200);
      expect(recovered.headers.etag).toBe(history.headers.etag);
      expect(recovered.json()).toEqual(history.json());
      expect(recovered.json().items).toMatchObject([
        { id: review.id, caseId: f.caseId, planVersionId: f.plan.id, version: 1 },
        { id: review.id, caseId: f.caseId, planVersionId: f.plan.id, version: 2,
          completedAt: expect.any(String), nextAction: 'MAINTENANCE', completionBasis: null },
      ]);
      expect(await fixture.effects(f)).toEqual(beforeReads);
      const revoked = await revokeConsent(fixture.api, session.token, randomUUID(), f.consentId!);
      expect(revoked.statusCode, revoked.body).toBe(200);
      const afterRevocation = await fixture.effects(f);
      expect((await fetchReview('FULL_HISTORY', session.token)).statusCode).toBe(404);
      expect((await fetchReview('MAINTENANCE&planVersionId=' + f.plan.id, session.token)).statusCode).toBe(404);
      expect((await fixture.mutate(f, enter([second, first]), { ...headers, ...auth(session.token) })).statusCode).toBe(404);
      expect(await fixture.effects(f)).toEqual(afterRevocation);
    }
  });
  it.each(['read', 'replay'])('waits for a linked A3000 correction before maintenance %s', async operation => {
    const { f, review, first, second, enter } = await collected(undefined, 'linked');
    const headers = fixture.headers(f, review.caseVersion);
    const body = enter([second, first]);
    expect((await fixture.mutate(f, body, headers)).statusCode).toBe(200);
    const blocker = await fixture.admin.connect();
    const waiter = async (pid: number) => {
      const { rows } = await fixture.admin.query('SELECT pid FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))', [pid]);
      return rows[0]?.pid;
    };
    let correction, pending;
    try {
      await blocker.query('BEGIN');
      const { rows: [lock] } = await blocker.query('SELECT pg_backend_pid() AS pid FROM goals WHERE case_id=$1 FOR UPDATE', [f.caseId]);
      correction = f.correctAssessment();
      await expect.poll(() => waiter(lock.pid), { timeout: 3000 }).toBeDefined();
      const writer = await waiter(lock.pid);
      pending = operation === 'read' ? fixture.request({
        url: `/api/v1/cases/${f.caseId}/reviews?view=MAINTENANCE&planVersionId=${f.plan.id}`, headers: auth(f.manager.token),
      }) : fixture.mutate(f, body, headers);
      await expect.poll(() => waiter(writer), { timeout: 3000 }).toBeDefined();
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
    await correction;
    expect((await pending).statusCode).toBe(404);
    const after = await fixture.effects(f);
    expect(after.goals[0].review_state).toBe('NEEDS_REVIEW');
    expect(after.reviews).toHaveLength(2);
  });

  it('before entering, linked correction must block MAINTENANCE while REASSESS remains possible', async () => {
    const { f, review, first, second, enter } = await collected(undefined, 'linked');
    await f.correctAssessment();
    const before = await fixture.effects(f);
    const choices = await read(f);
    const maintenance = await fixture.mutate(f, enter([second, first]), fixture.headers(f, review.caseVersion));
    delete f.authority.transformRule;
    const reassess = await fixture.mutate(f, fixture.completeBody(f, review, 'REASSESS'), fixture.headers(f, review.caseVersion));
    const after = await fixture.effects(f);
    expect(before.goals[0].review_state).toBe('NEEDS_REVIEW');
    expect(choices.statusCode).toBe(409);
    expect(choices.json().code).toBe('REVIEW_BASIS_MISMATCH');
    expect(maintenance.json().code).toBe('REVIEW_BASIS_MISMATCH');
    expect(maintenance.statusCode).toBe(409);
    expect(reassess.statusCode).toBe(200);
    expect(after.goals).toEqual(before.goals);
    expect(after.kase.phase).toBe('ASSESSMENT');
  });
  it('finds both conditions by Case after login and binds a non-latest choice in reverse request order', async () => {
    const { f, state, review, first, second, latest, enter } = await collected();
    const signedOut = await fixture.request({ method: 'POST', url: '/api/v1/auth/logout', headers: auth(f.manager.token) });
    expect(signedOut.statusCode).toBe(204);
    const session = await login(fixture.api, f.signInCode);
    const fresh = await read(f, session.token);
    expect(fresh.statusCode, fresh.body).toBe(200);
    const target = fresh.json();
    expect(target.conditions.map((c: any) => c.choices.map((entry: any) => entry.sourceRef))).toEqual([[first, latest], [second]]);
    const refs = [target.conditions[1].choices[0].sourceRef, target.conditions[0].choices[0].sourceRef];
    f.authority.beforeRule = async (_tx, input) => {
      expect(input.selectedProtections).toMatchObject([{ conditionIndex: 0, observation: first }, { conditionIndex: 1, observation: second }]);
    };
    const headers = { ...commandHeaders(session.token), 'if-match': fresh.headers.etag! };
    const receipt = await fixture.mutate(f, { ...enter(refs), planVersionId: target.planVersionId, review: target.review }, headers);
    expect(receipt.statusCode, receipt.body).toBe(200);
    expect(receipt.json().review).toEqual({ id: review.id, version: 2 });
    const stored = await fixture.admin.query('SELECT protective_condition_observations FROM reviews WHERE review_id=$1 AND version=2', [review.id]);
    expect(stored.rows[0].protective_condition_observations).toEqual([first,second]);
    const cold = (view: string) => fixture.request({ url: `/api/v1/cases/${f.caseId}/reviews?view=${view}`, headers: auth(session.token) });
    const history = await cold('FULL_HISTORY');
    expect(history.statusCode, history.body).toBe(200);
    expect(history.json().items[1].protectiveConditionObservations).toEqual([first,second]);
    const maintenance = () => cold('MAINTENANCE&planVersionId=' + history.json().planVersionId);
    const current = await maintenance();
    expect(current.statusCode, current.body).toBe(200);
    expect(current.headers.etag).toBe(history.headers.etag);
    expect(current.json()).toEqual(receipt.json());
    state.available = false;
    expect((await cold('FULL_HISTORY')).statusCode).toBe(404);
    expect((await maintenance()).statusCode).toBe(404);
    expect((await fixture.mutate(f, enter(refs), headers)).statusCode).toBe(404);
  });

  it('keeps ordinary membership and age alone unavailable', async () => {
    const { f } = await prepare(false);
    expect((await read(f)).json()).toEqual({ view: 'REVIEW_PROTECTION_OBSERVATIONS', state: 'UNAVAILABLE' });
  });

  it('requires distinct subject, exact grants, provenance and definition version', async () => {
    const { f, state, review } = await prepare();
    const target = (await read(f)).json();
    const original = { ...state };
    const before = await fixture.effects(f);
    for (const denial of [{ subject: f.manager.personId }, { subject: randomUUID() }, { source: f.childId },
      { purpose: 'HISTORY' }, { chainHead: false }, { validEvidence: false }, { permissionUntil: new Date(0).toISOString() }]) {
      Object.assign(state, original, denial);
      expect((await read(f)).json()).toEqual({ view: 'REVIEW_PROTECTION_OBSERVATIONS', state: 'UNAVAILABLE' });
      expect((await fixture.mutate(f, command(target,0,1), fixture.headers(f,review.caseVersion))).statusCode).toBe(404);
    }
    Object.assign(state, original, { version: 2 });
    expect((await fixture.mutate(f, command(target,0,1), fixture.headers(f,review.caseVersion))).statusCode).toBe(409);
    expect((await read(f)).json().conditions[0].definitionRef).not.toBe(target.conditions[0].definitionRef);
    expect(await fixture.effects(f)).toEqual(before);
  });

  it('preserves non-KNOWN values and excludes them from selection without changing the Case', async () => {
    const { f, review } = await prepare();
    const target = (await read(f)).json();
    const before = await fixture.effects(f);
    const payload = command(target, 0, 4);
    const submit = (fields: object) => fixture.mutate(f, { ...payload, ...fields }, fixture.headers(f, review.caseVersion));
    for (const value of [{ state: 'DECLINED' }, { ...payload.value, unit: 'different' }, { state: 'KNOWN', type: 'TEXT', valueText: '4' }]) {
      expect((await submit({ value })).statusCode).toBe(422);
    }
    const occurredAt = new Date(Date.now() - 1000).toISOString();
    const result = await submit({ value: { state: 'UNKNOWN' }, occurredTimeState: 'KNOWN', occurredAt });
    expect(result.statusCode, result.body).toBe(200);
    const observed = await fixture.admin.query('SELECT value_state,occurred_at,source_kind,subject_person_id,source_person_id FROM observations WHERE id=$1',
      [result.json().sourceRef.id]);
    expect(observed.rows).toEqual([{ value_state: 'UNKNOWN', occurred_at: new Date(occurredAt), source_kind: 'GUARDIAN_OBSERVATION',
      subject_person_id: f.childId, source_person_id: f.manager.personId }]);
    expect((await read(f)).json().conditions[0].choices).toEqual([]);
    const after = await fixture.effects(f);
    for (const key of ['kase','reviews','plans','tasks','schedules','jobs']) expect(after[key]).toEqual(before[key]);
  });

  it('rejects substitutions, duplicate or missing positions and changed rule output', async () => {
    const { f, state, review, first, second, latest, enter } = await collected();
    const before = await fixture.effects(f);
    const submit = (refs: unknown[]) => fixture.mutate(f, enter(refs), fixture.headers(f,review.caseVersion));
    for (const refs of [[first], [first, latest], [first, latest, second], [first, first], [latest, second],
      [first, { type: 'ASSERTION', id: second.id }], [first, { type: 'CHECKIN', id: second.id }]]) {
      const reply = await submit(refs);
      expect([404,409,422], reply.body).toContain(reply.statusCode);
    }
    state.version++;
    expect((await submit([first,second])).statusCode).toBe(409);
    expect((await read(f)).json().conditions[0].choices).toEqual([]);
    expect(await fixture.effects(f)).toEqual(before);
  });

  it('honors the settled WAIT chain without promoting the report or Checkin', async () => {
    const { f, review } = await prepare(true,true);
    const initial = (await read(f)).json();
    const waitView = await fixture.request({ url: `/api/v1/cases/${f.caseId}/reviews?view=WAIT_FOR_OWN_OBSERVATION`, headers: auth(f.manager.token) });
    const { taskId, checkinId } = waitView.json().target.items[0];
    const wait = await fixture.mutate(f, { operation: 'WAIT', review: initial.review, planVersionId: initial.planVersionId,
      taskId, checkinId, reason: '本人补报测试观察' }, fixture.headers(f, review.caseVersion));
    expect(wait.statusCode,wait.body).toBe(200);
    expect((await read(f)).json().state).toBe('UNAVAILABLE');
    const waitId = wait.json().waitId;
    const report = await fixture.mutate(f, { operation: 'REPORT_WAIT_OBSERVATION', waitId,
      answer: { state: 'OBSERVED_CHANGE', statement: '本人补报测试' } }, fixture.headers(f,wait.json().caseVersion));
    expect(report.statusCode, report.body).toBe(200);
    const resume = await fixture.mutate(f, { operation: 'RESUME_AFTER_INFORMATION', waitId, reportId: report.json().reportId },
      fixture.headers(f, report.json().caseVersion));
    expect(resume.statusCode, resume.body).toBe(200);
    const fresh = await read(f);
    expect(fresh.statusCode, fresh.body).toBe(200);
    expect(fresh.json()).toMatchObject({ review: initial.review, caseVersion: resume.json().caseVersion,
      conditions: [{ choices: [] }, { choices: [] }] });
    expect((await fixture.mutate(f,command(initial,0,1),fixture.headers(f,review.caseVersion))).json().code).toBe('STALE_CASE_VERSION');
    const result = await fixture.mutate(f,command(fresh.json(),0,1),fixture.headers(f,fresh.json().caseVersion));
    expect(result.statusCode, result.body).toBe(200);
  });

  it('withdraws target and replay on original consent revocation', async () => {
    const { f, review } = await prepare(true,false,true);
    const target = await read(f);
    expect(target.statusCode,target.body).toBe(200);
    const headers = fixture.headers(f,review.caseVersion);
    const submit = () => fixture.mutate(f,command(target.json(),0,4),headers);
    expect((await submit()).statusCode).toBe(200);
    const revoked = await revokeConsent(fixture.api, f.manager.token, randomUUID(), f.consentId!);
    expect(revoked.statusCode,revoked.body).toBe(200);
    expect((await submit()).statusCode).toBe(404);
    expect((await read(f)).statusCode).toBe(404);
  });

  it('blocks Safety Hold and conceals observation content', async () => {
    const { f, review } = await prepare();
    const target = (await read(f)).json();
    const identity = { policyRef: 'TEST_ONLY:T007-PO', policyVersion: '1', ruleRef: 'TEST_ONLY:po-hold', ruleVersion: '1' };
    await enterSafetyHold(fixture.pool, { accountId: f.manager.accountId, personId: f.manager.personId,
      caseId: f.caseId, expectedCaseVersion: review.caseVersion, idempotencyKey: randomUUID(), trustedPolicyIdentity: identity,
      decision: runSafetyPrecheck({ case: { caseId: f.caseId, status: 'OPEN', version: review.caseVersion },
        trustedPolicyIdentity: identity, approvedEvaluation: { ...identity, outcome: 'HOLD_REQUIRED',
          riskCategoryRef: 'TEST_ONLY:observation', evidenceRefs: [{ kind: 'EVIDENCE', ref: f.messageId }] } }) });
    const held = await fixture.effects(f);
    for (const result of [await read(f), await fixture.mutate(f, command(target,0,1),fixture.headers(f,held.kase.version))]) {
      expect(result.json().code).toBe('SAFETY_HOLD_BLOCKED');
      expect(result.body).not.toContain(f.childId);
    }
  });

  it('returns completed-only history after natural expiry and conceals it on loss of permission', async () => {
    const { f, review, first, second, state, enter } = await collected(4500);
    const result = await fixture.mutate(f,enter([first,second]),fixture.headers(f,review.caseVersion));
    expect(result.statusCode,result.body).toBe(200);
    await delay(Math.max(1, Date.parse(state.validUntil!) - Date.now() + 30));
    const cold = (view: string) => fixture.request({ url: `/api/v1/cases/${f.caseId}/reviews?view=${view}`, headers: auth(f.manager.token) });
    const history = await cold('FULL_HISTORY');
    expect(history.statusCode,history.body).toBe(200);
    expect(history.json().items[1]).toEqual({ id: review.id, version: 2, completedAt: expect.any(String), state: 'COMPLETED_BASIS_EXPIRED' });
    expect((await cold('MAINTENANCE&planVersionId=' + f.plan.id)).statusCode).toBe(404);
    state.available = false;
    expect((await cold('FULL_HISTORY')).statusCode).toBe(404);
  });

  it('does not turn UNDER_14 administration consent into a processing grant', async () => {
    const { f, state } = await prepare();
    const label = randomUUID();
    const request = await createConsentRequest(fixture.api, f.manager.token, label);
    const approval = await grantConsent(fixture.api, f.manager.token, label, request.json().requestId);
    expect(approval.statusCode, approval.body).toBe(201);
    const child = await createMember(fixture.api, f.manager.token, f.familyId, label,
      { ageBand: 'UNDER_14', ageBandSource: 'GUARDIAN_RELAY', guardianConsentId: approval.json().id });
    expect(child.statusCode, child.body).toBe(201);
    state.subject = child.json().personId;
    expect((await read(f)).json().state).toBe('UNAVAILABLE');
    state.subject = f.childId;
    const changed = await fixture.admin.query("UPDATE person_compliance_profiles SET age_band='UNKNOWN',minor_mode=false WHERE person_id=$1 AND age_band='MINOR_14_17'", [f.childId]);
    expect(changed.rowCount).toBe(1);
    // This profile is also required by the original Review disclosure.
    const blocked = await read(f);
    expect(blocked.statusCode,blocked.body).toBe(404);
    expect(blocked.json().code).toBe('CASE_NOT_FOUND');
  });

  async function counts(f: ActiveFixture) {
    return (await fixture.admin.query(`SELECT
      (SELECT count(*)::int FROM observations WHERE case_id=$1 AND source_person_id=$2) AS observed,
      (SELECT count(*)::int FROM app.review_protection_bindings WHERE case_id=$1) AS bound,
      (SELECT count(*)::int FROM idempotency_keys WHERE command_type='CASE_RECORD_REVIEW_PROTECTION_OBSERVATION' AND actor_account_id=$3) AS receipts,
      (SELECT count(*)::int FROM business_audit_events WHERE resource_id=$1 AND event_type='CAREGIVER_REVIEW_PROTECTION_OBSERVATION_RECORDED') AS audits`,
    [f.caseId, f.manager.personId, f.manager.accountId])).rows[0];
  }

  it('rolls back late owner failure, then recovers an actual committed response loss once', async () => {
    const { f, review } = await prepare();
    const target = (await read(f)).json();
    const headers = fixture.headers(f, review.caseVersion);
    const submit = () => fixture.mutate(f,command(target,0,7),headers);
    const owner = f.authority.readDefinitions!;
    const before = await counts(f);
    let calls = 0;
    f.authority.readDefinitions = async (tx, input) => {
      if (++calls === 3) throw new Error('TEST_ONLY_LATE_DEFINITION_FAILURE');
      return owner(tx,input);
    };
    const failure = await submit();
    expect(failure.statusCode,failure.body).toBe(500);
    expect(failure.json().code).toBe('INTERNAL_ERROR');
    expect(await counts(f)).toEqual(before);
    let lost = false;
    f.authority.readDefinitions = async (tx, input) => {
      const original = tx.query.bind(tx);
      if (!lost && ++calls === 4) {
        tx.query = (async (statement: string | { text: string }, ...args: unknown[]) => {
          const sql = typeof statement === 'string' ? statement : statement.text;
          if (sql.trim().toLowerCase() !== 'commit') return Reflect.apply(original, tx, [statement,...args]);
          tx.query = original;
          await Reflect.apply(original, tx, [statement,...args]);
          lost = true;
          throw new Error('TEST_ONLY_LOST_COMMIT_REPLY');
        }) as typeof tx.query;
      }
      return owner(tx,input);
    };
    const recovered = await submit();
    expect(lost).toBe(true);
    expect(recovered.statusCode,recovered.body).toBe(200);
    expect((await submit()).json()).toEqual(recovered.json());
    expect(await counts(f)).toEqual({ observed: before.observed+1, bound: 1, receipts: 1, audits: 1 });
  });

  it('serializes conflicting keys and a concurrent completion across physical transactions', async () => {
    const { f, review } = await prepare();
    const target = (await read(f)).json();
    const headers = fixture.headers(f,review.caseVersion);
    const writes = await Promise.all([7,8].map(value => fixture.mutate(f,command(target,0,value),headers)));
    expect(writes.map(result => result.statusCode).sort()).toEqual([200,409]);
    expect(writes.find(result => result.statusCode === 409)?.json().code).toBe('IDEMPOTENCY_CONFLICT');
    const before = await counts(f);
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    f.authority.beforeRule = async () => { reached.resolve(); await release.promise; };
    const completion = fixture.mutate(f,fixture.completeBody(f,review,'ADJUST_PLAN'),fixture.headers(f,review.caseVersion));
    await Promise.race([reached.promise, completion.then(reply => { throw new Error(reply.body); })]);
    const late = fixture.mutate(f,command(target,1,3),fixture.headers(f,review.caseVersion));
    try { await delay(50); } finally { release.resolve(); }
    const [done, denied] = await Promise.all([completion,late]);
    expect(done.statusCode,done.body).toBe(200);
    expect(denied.json().code).toBe('STALE_CASE_VERSION');
    expect(await counts(f)).toEqual(before);
    expect((await read(f)).json().state).toBe('UNAVAILABLE');
  });

  it('fails closed at the permission deadline during protected use', async () => {
    const { f, state, review } = await prepare();
    const target = (await read(f)).json();
    const before = await counts(f);
    state.permissionUntil = new Date(Date.now()+600).toISOString();
    let fenced = false;
    f.authority.beforeProtection = async () => {
      fenced = true;
      await delay(Math.max(1,Date.parse(state.permissionUntil!) - Date.now()+25));
    };
    const result = await fixture.mutate(f,command(target,0,3),fixture.headers(f,review.caseVersion));
    expect(fenced).toBe(true);
    expect(result.statusCode,result.body).toBe(404);
    expect(await counts(f)).toEqual(before);
  });

  it('removes disputed and conflicted entries and refuses using either for 039', async () => {
    const { f, review, first, latest, second, enter } = await collected();
    const changed = await fixture.admin.query(`UPDATE observations SET
      confirmation_status=CASE WHEN id=$1 THEN 'DISPUTED' ELSE confirmation_status END,
      conflict_group_id=CASE WHEN id=$2 THEN uuidv7() ELSE conflict_group_id END
      WHERE case_id=$3 AND id IN ($1,$2)`, [first.id,latest.id,f.caseId]);
    expect(changed.rowCount).toBe(2);
    const current = await read(f);
    expect(current.statusCode,current.body).toBe(200);
    expect(current.json().conditions[0].choices).toEqual([]);
    for (const ref of [first,latest]) {
      const result = await fixture.mutate(f,enter([ref,second]),fixture.headers(f,review.caseVersion));
      expect([404,409],result.body).toContain(result.statusCode);
    }
  });

  it.each(['future','blank'] as const)('rejects %s KNOWN content before appending evidence or binding', async kind => {
    const { f, state, review } = await prepare();
    state.textInput = kind === 'blank';
    const target = (await read(f)).json();
    const fields = kind === 'blank' ? { value: { state: 'KNOWN', type: 'TEXT', valueText: ' \n\t　' } }
      : { occurredTimeState: 'KNOWN', occurredAt: '2099-01-01T00:00:00Z' };
    const before = await counts(f);
    const result = await fixture.mutate(f,{ ...command(target,0,0), ...fields },fixture.headers(f,review.caseVersion));
    expect(result.statusCode,result.body).toBe(422);
    expect(result.json().code).toBe('VALIDATION_ERROR');
    expect(await counts(f)).toEqual(before);
    expect((await read(f)).json().conditions[0].choices).toEqual([]);
    const good = kind === 'blank' ? { value: { state: 'KNOWN', type: 'TEXT', valueText: '  保留原文  ' } } : {};
    const accepted = await fixture.mutate(f,{ ...command(target,0,0), ...good },fixture.headers(f,review.caseVersion));
    expect(accepted.statusCode,accepted.body).toBe(200);
    expect((await read(f)).json().conditions[0].choices[0].value).toEqual(good.value ?? command(target,0,0).value);
  });

  it('denies FULL_HISTORY when the HISTORY grant expires during disclosure', async () => {
    const { f, state, review, first, second, enter } = await collected();
    const result = await fixture.mutate(f,enter([first,second]),fixture.headers(f,review.caseVersion));
    expect(result.statusCode,result.body).toBe(200);
    const owner = f.authority.readDefinitions!;
    let crossed = false;
    f.authority.readDefinitions = async (tx, input) => {
      if (input.purpose === 'HISTORY' && !state.permissionUntil) {
        state.permissionUntil = new Date(Date.now()+400).toISOString();
        const original = tx.query.bind(tx);
        tx.query = (async (statement: string | { text: string }, ...args: unknown[]) => {
          const sql = typeof statement === 'string' ? statement : statement.text;
          if (/FROM plan_versions/i.test(sql)) {
            tx.query = original;
            await original('SELECT pg_sleep(0.5)');
            crossed = true;
          }
          return Reflect.apply(original,tx,[statement,...args]);
        }) as typeof tx.query;
      }
      return owner(tx,input);
    };
    const history = await fixture.history(f,true);
    expect(crossed).toBe(true);
    expect(history.statusCode).toBe(404);
    expect(history.body).not.toContain(first.id);
  });

  it('denies current MAINTENANCE and replay across the final disclosure cutoff', async () => {
    const { f, state, review, first, second, enter } = await collected();
    const headers = fixture.headers(f, review.caseVersion);
    const submit = () => fixture.mutate(f,enter([first,second]),headers);
    const entered = await submit();
    expect(entered.statusCode,entered.body).toBe(200);
    const owner = f.authority.readDefinitions!;
    let crossed = 0;
    f.authority.readDefinitions = async (tx,input) => {
      if (input.purpose === 'HISTORY') {
        state.permissionUntil = new Date(Date.now()+400).toISOString();
        const original = tx.query.bind(tx);
        tx.query = (async (statement: string | { text: string }, ...args: unknown[]) => {
          const sql = typeof statement === 'string' ? statement : statement.text;
          if (sql.includes('clock_timestamp() < $1::timestamptz AS valid')) {
            tx.query = original;
            await original('SELECT pg_sleep(0.5)');
            crossed++;
          }
          return Reflect.apply(original,tx,[statement,...args]);
        }) as typeof tx.query;
      }
      return owner(tx,input);
    };
    const current = await fixture.request({ url: `/api/v1/cases/${f.caseId}/reviews?view=MAINTENANCE&planVersionId=${f.plan.id}`,
      headers: auth(f.manager.token) });
    const replay = await submit();
    expect(crossed).toBe(2);
    for (const response of [current,replay]) {
      expect(response.statusCode,response.body).toBe(404);
      expect(response.body).not.toContain(entered.json().id);
    }
  });

  it('withdraws history, current maintenance and replay when an independent 003 successor replaces the selection', async () => {
    const { f, review, first, second, enter } = await collected();
    const headers = fixture.headers(f, review.caseVersion);
    const submit = () => fixture.mutate(f,enter([first,second]),headers);
    const entered = await submit();
    expect(entered.statusCode,entered.body).toBe(200);
    // Both selected observations came through HTTP. After settlement an
    // independent Evidence owner supersedes one. This successor is never selected.
    await withRlsTransaction(fixture.pool, { ...f.manager, familyId: f.familyId, purpose: 'FAMILY_MANAGEMENT' },
      tx => recordObservation(tx, { familyId: f.familyId, caseId: f.caseId, actorAccountId: f.manager.accountId,
        actorPersonId: f.manager.personId, purpose: 'FAMILY_MANAGEMENT' }, {
        subjectPersonId: f.childId, sourcePersonId: f.manager.personId, sourceKind: 'GUARDIAN_OBSERVATION',
        occurredTimeState: 'UNKNOWN', confirmationStatus: 'UNCONFIRMED', content: '合成独立更正',
        observationCode: 'test_only.po106.0', supersedesId: first.id, value: { state: 'UNKNOWN' } }));
    const cold = (view: string) => fixture.request({ url: `/api/v1/cases/${f.caseId}/reviews?view=${view}`, headers: auth(f.manager.token) });
    const results = [await cold('FULL_HISTORY'),await cold('MAINTENANCE&planVersionId=' + f.plan.id),await submit()];
    expect(results.map(result => result.statusCode)).toEqual([404,404,404]);
    for (const result of results) expect(result.body).not.toContain(first.id);
  });

  it('isolates a subsequent review on the same plan, including prior IDs from the same person', async () => {
    const { f, review } = await prepare();
    const previous = (await read(f)).json();
    const before = await fixture.mutate(f,command(previous,0,7),fixture.headers(f,review.caseVersion));
    expect(before.statusCode,before.body).toBe(200);
    const completed = await fixture.mutate(f,fixture.completeBody(f,review,'CONTINUE'),fixture.headers(f,review.caseVersion));
    expect(completed.statusCode,completed.body).toBe(200);
    const next = await fixture.open(f,completed.json().caseVersion);
    const fresh = await read(f);
    expect(fresh.statusCode,fresh.body).toBe(200);
    expect(fresh.json()).toMatchObject({ review: { id: next.review.id, version: 1 }, planVersionId: previous.planVersionId,
      conditions: [{ choices: [] }, { choices: [] }] });
    expect(fresh.json().conditions[0].definitionRef).not.toBe(previous.conditions[0].definitionRef);
    const headers = () => fixture.headers(f,next.review.caseVersion);
    expect((await fixture.mutate(f,command(previous,0,7),headers())).statusCode).toBe(404);
    const other = await fixture.mutate(f, command(fresh.json(),1,4),headers());
    expect(other.statusCode,other.body).toBe(200);
    const attempt = await fixture.mutate(f,{ operation: 'ENTER_MAINTENANCE', planVersionId: f.plan.id,
      review: fresh.json().review, sourceRefs: [before.json().sourceRef,other.json().sourceRef] },headers());
    expect(attempt.statusCode,attempt.body).toBe(409);
  });

  it('serializes an actual concurrent session revocation and conceals the receipt after logout', async () => {
    const { f, review } = await prepare();
    const target = (await read(f)).json();
    const headers = fixture.headers(f,review.caseVersion);
    const submit = () => fixture.mutate(f,command(target,0,1),headers);
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    f.authority.beforeProtection = async () => { reached.resolve(); await release.promise; };
    const pending = submit();
    await Promise.race([reached.promise,pending.then(result => { throw new Error(result.body); })]);
    let settled = false;
    const logout = fixture.request({ method: 'POST', url: '/api/v1/auth/logout', headers: auth(f.manager.token) })
      .then(result => { settled = true; return result; });
    try { await delay(50); expect(settled).toBe(false); } finally { release.resolve(); }
    const [written, revoked] = await Promise.all([pending,logout]);
    expect(written.statusCode,written.body).toBe(200);
    expect(revoked.statusCode,revoked.body).toBe(204);
    const replay = await submit();
    expect(replay.statusCode,replay.body).toBe(401);
    expect(replay.body).not.toContain(written.json().sourceRef.id);
    expect(await counts(f)).toMatchObject({ bound: 1, receipts: 1, audits: 1 });
  });
});

it('omits the whole indistinguishable group even when its IDs and input positions differ', () => {
  const choice = (valueBoolean: boolean) => ({ sourceRef: { type: 'OBSERVATION' as const, id: randomUUID() },
    recordedAt: '2026-01-01T10:00:00.000Z', occurredTimeState: 'UNKNOWN' as const, occurredAt: null,
    value: { state: 'KNOWN' as const, type: 'BOOLEAN' as const, valueBoolean } });
  const unique = choice(false);
  expect(distinguishableChoices([choice(true), unique, choice(true)])).toEqual([unique]);
});
