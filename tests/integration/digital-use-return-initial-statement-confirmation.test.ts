import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { runSafetyPrecheck } from '@xiaoshuyin/domain';
import { enterSafetyHold } from '../../apps/server/api/src/safety/enter-safety-hold.js';
import { buildApp } from '../../apps/server/api/src/app.js';
import { auth, commandHeaders, createConsentRequest, createFamily, createMember, grantConsent, login, revokeConsent, updateMember } from '../setup/api.js';
import { createAdminPool } from '../setup/db.js';
import { acceptInvite, addBoundAdultNonManagerToFamily, invite } from '../setup/participation.js';

const mode = 'CONFIRMED_PRIOR_INITIAL_PROBLEM_STATEMENT';
const optIn = '?include=ASSESSMENT_START_CONFIRMATION';

describe('Digital Use return and confirmation of the original statement over TCP', () => {
  let app: FastifyInstance;
  let admin: pg.Pool;
  let migrator: pg.Client;
  let origin: string;
  let holdResponseUntil: Date | null = null;

  async function waitForExpiry(expiresAt: Date) {
    await vi.waitFor(async () => {
      const { rows: [clock] } = await admin.query('SELECT clock_timestamp() AS current_time');
      expect(Math.min(clock.current_time.getTime(), Date.now())).toBeGreaterThanOrEqual(expiresAt.getTime());
    }, { interval: 15, timeout: 5000 });
  }

  async function http(input: { method: string; url: string; headers?: Record<string, string>; payload?: unknown }) {
    const raw = await fetch(new URL(input.url, origin), {
      method: input.method,
      headers: { ...input.headers, ...(input.payload === undefined ? {} : { 'content-type': 'application/json' }) },
      body: input.payload === undefined ? undefined : JSON.stringify(input.payload),
    });
    const body = await raw.text();
    return { statusCode: raw.status, headers: raw.headers, body, json: () => JSON.parse(body) };
  }

  const client = { inject: http } as unknown as FastifyInstance;
  beforeAll(async () => {
    app = await buildApp();
    app.addHook('onSend', async (req, reply, body) => {
      if (holdResponseUntil && req.url.includes('/return-summary') && reply.statusCode === 200) {
        const deadline = holdResponseUntil;
        holdResponseUntil = null;
        await waitForExpiry(deadline);
      }
      return body;
    });
    origin = await app.listen({ host: '127.0.0.1', port: 0 });
    admin = createAdminPool();
    migrator = new pg.Client({ connectionString: process.env['MIGRATION_DATABASE_URL'] });
    await migrator.connect();
    await publishPolicy(1);
  });

  async function publishPolicy(version: number) {
    await migrator.query(`SELECT app.publish_compliance_feature_policy(
      'DIGITAL_USE_ASSESSMENT_RUNTIME','v1',NULL,$1,
      'NOT_APPLICABLE','BASELINE','BASELINE','BASELINE','BASELINE',
      'Synthetic return confirmation fixture','evidence://slice12/return-confirmation',
      clock_timestamp(),'migration:slice12-return-confirmation')`, [version]);
  }

  afterAll(async () => {
    await admin?.query(`DELETE FROM compliance_feature_policies
      WHERE feature_code='DIGITAL_USE_ASSESSMENT_RUNTIME' AND feature_contract_revision='v1'`);
    await migrator?.end();
    await admin?.end();
    await app?.close();
  });

  async function fixture(
    names: (string | null)[] = ['Celadon'], returnToCase = true, legacyCreation = false, reopenSession = true,
    useW1 = false,
  ) {
    const loginCode = `return-confirmation-${crypto.randomUUID()}`;
    const parent = await login(client, loginCode);
    const family = await createFamily(client, parent.token, 'return');
    expect(family.statusCode).toBe(201);
    const familyId = family.json().id as string;
    const targets = [];
    for (const name of names) {
      const member = await createMember(client, parent.token, familyId, 'return-target', {
        ageBand: 'MINOR_14_17', ageBandSource: 'OTHER_MEMBER_RELAY',
        ...(name === null ? {} : { values: [{ attribute: 'DISPLAY_NAME', value: name, source: 'OTHER_MEMBER_RELAY' }] }),
      });
      expect(member.statusCode, member.body).toBe(201);
      targets.push({ targetPersonId: member.json().personId as string, displayName: name });
    }
    const post = (url: string, payload: unknown, headers = commandHeaders(parent.token)) =>
      http({ method: 'POST', url, headers, payload });
    const startHeaders = commandHeaders(parent.token);
    const first = await post('/api/v1/cases', legacyCreation ? {} : { mode: 'START_PRIMARY' }, startHeaders);
    expect(first.statusCode, first.body).toBe(201);
    const caseId = first.json().id as string;
    const casePath = `/api/v1/cases/${caseId}`;
    const initial = await post(`${casePath}/messages`, {
      mode: 'INITIAL_PROBLEM_STATEMENT', content: 'Synthetic family screen-time concern.',
      expectedCaseVersion: first.json().version, source: 'RELAYED_BY_SUBMITTER',
      submission: useW1
        ? { kind: 'W1_CREATED', startIdempotencyKey: startHeaders['idempotency-key'] }
        : { kind: 'CASE_SCOPED' },
    });
    expect(initial.statusCode, initial.body).toBe(201);
    const second = await post('/api/v1/cases', {});
    expect(second.statusCode, second.body).toBe(201);
    const alternateId = second.json().id as string;
    const switchTo = (id: string, from: string, expectedPrimaryVersion: number, token = parent.token) =>
      post(`/api/v1/cases/${id}/switch-primary`, {
        reason: 'Return to the original concern', expectedPrimaryCaseId: from, expectedPrimaryVersion,
      }, commandHeaders(token));
    if (returnToCase) {
      expect((await switchTo(alternateId, caseId, 1)).statusCode).toBe(200);
      const returned = await switchTo(caseId, alternateId, 2);
      expect(returned.statusCode, returned.body).toBe(200);
    }
    const recovered = reopenSession ? await login(client, loginCode) : parent;
    expect(recovered.accountId).toBe(parent.accountId);
    expect(recovered.personId).toBe(parent.personId);
    const read = (query = '') => http({
      method: 'GET', url: `${casePath}/return-summary${query}`, headers: auth(recovered.token),
    });
    const start = (payload: unknown, headers = commandHeaders(recovered.token)) =>
      post(`${casePath}/assessments`, payload, headers);
    return { caseId, casePath, familyId, targets, loginCode, original: initial.json(), read, start, recovered,
      switchAway: (version = 3) => switchTo(alternateId, caseId, version, recovered.token) };
  }

  const selected = (personId: string) => `${optIn}&targetPersonId=${personId}`;
  function confirmation(targetPersonId: string, expectedCaseVersion = 3) {
    return { mode, targetPersonId, expectedCaseVersion };
  }

  async function starts(caseId: string) {
    const { rows: [counts] } = await admin.query(`SELECT
      (SELECT count(*)::int FROM scene_node_states WHERE case_id=$1) AS nodes,
      (SELECT count(*)::int FROM digital_use_assessment_context WHERE case_id=$1) AS targets,
      (SELECT count(*)::int FROM case_events WHERE case_id=$1 AND event_type='CASE_ASSESSMENT_STARTED') AS events,
      (SELECT count(*)::int FROM business_audit_events WHERE resource_id=$1 AND event_type='CASE_ASSESSMENT_STARTED') AS audits`,
      [caseId]);
    return counts;
  }

  async function throughFamilyFence<First extends { statusCode: number; body: string }, Second extends { statusCode: number; body: string }>(
    familyId: string, earlier: () => Promise<First>, later: () => Promise<Second>,
  ): Promise<[First, Second]> {
    const barrier = await admin.connect();
    let first: Promise<First> | undefined;
    let second: Promise<Second> | undefined;
    try {
      await barrier.query('BEGIN');
      await barrier.query('SELECT id FROM families WHERE id=$1 FOR UPDATE', [familyId]);
      const { rows: [gate] } = await barrier.query('SELECT pg_backend_pid() AS pid');
      const blocked = (blockers: number[], earlierPid: number | null = null) => vi.waitFor(async () => {
        const { rows } = await admin.query(`SELECT pid FROM pg_stat_activity
          WHERE $1::int[] && pg_blocking_pids(pid) AND pid IS DISTINCT FROM $2::int`,
          [blockers, earlierPid]);
        expect(rows).toHaveLength(1);
        return rows[0].pid as number;
      }, { interval: 20, timeout: 3000 });
      first = earlier();
      const firstPid = await Promise.race([
        blocked([gate.pid]),
        first.then((result) => { throw new Error(`Earlier command completed before the Family fence: ${result.statusCode} ${result.body}`); }),
      ]);
      second = later();
      await Promise.race([
        blocked([gate.pid, firstPid], firstPid),
        second.then((result) => { throw new Error(`Later command completed before the Family fence: ${result.statusCode} ${result.body}`); }),
      ]);
      await barrier.query('COMMIT');
      return await Promise.all([first, second]);
    } finally {
      await barrier.query('ROLLBACK').finally(() => barrier.release());
      await Promise.allSettled([first, second]);
    }
  }

  const currentChoices = '?include=CURRENT_ASSESSMENT_TARGET_CHOICES';

  it.each([
    [false, false], [false, true], [true, false], [true, true],
  ])('starts from the offered current W2 over HTTP (recurrence=%s, recovered session=%s)', async (recurrence, recover) => {
    const f = await fixture(recurrence ? ['Pine', 'Pine', 'Cedar', 'Larch', null] : ['Pine', 'Pine', 'Cedar', null],
      false, false, false, true);
    const newTarget = f.targets[2]!;
    const sourceHistory = async (token = f.recovered.token) => {
      const oldCase = await http({ method: 'GET', url: f.casePath, headers: auth(token) });
      expect(oldCase.statusCode, oldCase.body).toBe(200);
      const { rows: [history] } = await admin.query(`SELECT
        (SELECT to_jsonb(c) FROM app.case_caregiver_closures c WHERE c.case_id=$1) AS closure,
        (SELECT target_person_id FROM digital_use_assessment_context WHERE case_id=$1) AS target_person_id,
        (SELECT to_jsonb(w) FROM dialogue_messages w
          WHERE w.case_id=$1 AND w.initial_statement_case_version IS NOT NULL) AS statement`, [f.caseId]);
      return { case: oldCase.json(), ...history };
    };
    let closedHistory: Awaited<ReturnType<typeof sourceHistory>> | undefined;
    let casePath = f.casePath;
    let version = 1;
    let initialStatementId: string | undefined = recover ? undefined : f.original.id;
    const post = (url: string, payload: unknown, headers = commandHeaders(f.recovered.token)) =>
      http({ method: 'POST', url, headers, payload });
    if (recurrence) {
      const oldChoices = await f.read(currentChoices);
      expect(oldChoices.statusCode, oldChoices.body).toBe(200);
      const oldOffer = oldChoices.json();
      const oldTarget = oldOffer.assessmentTargetChoices.items.find(
        (candidate: { displayName: string }) => candidate.displayName === 'Larch');
      expect(oldTarget).toEqual(f.targets[3]);
      const oldStarted = await f.start({
        mode: 'INITIAL_PROBLEM_STATEMENT', expectedCaseVersion: oldOffer.case.version,
        initialStatementId: oldOffer.initialStatementId, targetPersonId: oldTarget.targetPersonId,
      });
      expect(oldStarted.statusCode, oldStarted.body).toBe(200);
      expect(oldStarted.json()).toMatchObject({
        caseId: f.caseId, targetPersonId: oldTarget.targetPersonId,
        currentNode: { nodeCode: 'A1001', inputRefs: [{ type: 'DIALOGUE_MESSAGE', id: f.original.id }] },
      });
      const oldVersion = oldStarted.json().caseVersion as number;
      const keyId = `current-choices-${crypto.randomUUID()}`;
      const key = randomBytes(32);
      await admin.query('INSERT INTO app.caregiver_draft_commit_keys (key_id, secret) VALUES ($1, $2)', [keyId, key]);
      vi.stubEnv('CAREGIVER_DRAFT_COMMIT_KEY_ID', keyId);
      vi.stubEnv('CAREGIVER_DRAFT_COMMIT_KEY', key.toString('hex'));
      let incumbent: { id: string; version: number };
      try {
        const closed = await post(`${casePath}/close`, { reason: 'USER_WITHDREW' },
          { ...commandHeaders(f.recovered.token), 'if-match': `"case-v${oldVersion}"` });
        expect(closed.statusCode, closed.body).toBe(200);
        const closedVersion = closed.json().caseVersion as number;
        expect(closedVersion).toBe(oldVersion + 1);
        closedHistory = await sourceHistory();
        expect(closedHistory).toMatchObject({
          case: { id: f.caseId, status: 'CLOSED', phase: 'CLOSED', version: closedVersion },
          closure: { outcome: 'UNKNOWN' },
          target_person_id: oldTarget.targetPersonId,
          statement: { id: f.original.id, initial_statement_case_version: oldOffer.case.version },
        });

        const incumbentResponse = await post('/api/v1/cases', { mode: 'START_PRIMARY' });
        expect(incumbentResponse.statusCode, incumbentResponse.body).toBe(201);
        incumbent = incumbentResponse.json();
        const linked = await post(`${casePath}/recurrences`, { intent: 'CREATE_RECURRENCE' },
          { ...commandHeaders(f.recovered.token), 'if-match': `"case-v${closedVersion}"` });
        expect(linked.statusCode, linked.body).toBe(201);
        expect(linked.json().primaryAtCreation).toBe(false);
        casePath = `/api/v1/cases/${linked.json().caseId}`;
      } finally {
        vi.unstubAllEnvs();
        await admin.query('DELETE FROM app.caregiver_draft_commit_keys WHERE key_id=$1', [keyId]);
      }
      const switched = await post(`${casePath}/switch-primary`, {
        reason: 'Start the new round', expectedPrimaryCaseId: incumbent.id,
        expectedPrimaryVersion: incumbent.version,
      });
      expect(switched.statusCode, switched.body).toBe(200);
      version = switched.json().primary.version;
      const empty = await http({ method: 'GET', url: `${casePath}/return-summary${currentChoices}`,
        headers: auth(f.recovered.token) });
      expect(empty.statusCode, empty.body).toBe(200);
      expect(empty.json().assessmentTargetChoices).toEqual({ state: 'UNAVAILABLE' });
      expect(empty.json()).not.toHaveProperty('initialStatementId');
      const written = await post(`${casePath}/messages`, {
        mode: 'INITIAL_PROBLEM_STATEMENT', content: 'Synthetic new screen-time concern.',
        expectedCaseVersion: version, source: 'RELAYED_BY_SUBMITTER', submission: { kind: 'CASE_SCOPED' },
      });
      expect(written.statusCode, written.body).toBe(201);
      initialStatementId = recover ? undefined : written.json().id;
    }
    const token = recover ? (await login(client, f.loginCode)).token : f.recovered.token;
    const caseId = casePath.split('/').at(-1)!;
    const read = (query = currentChoices) =>
      http({ method: 'GET', url: `${casePath}/return-summary${query}`, headers: auth(token) });
    const statementRows = () => admin.query(
      `SELECT id, initial_statement_case_version FROM dialogue_messages
       WHERE case_id=$1 AND initial_statement_case_version IS NOT NULL`, [caseId]);
    const beforeRead = await starts(caseId);
    const priorStatement = await statementRows();
    const result = await read();
    expect(result.statusCode, result.body).toBe(200);
    expect(result.headers.get('cache-control')).toBe('no-store');
    const projection = result.json();
    expect(projection).toMatchObject({
      case: { id: caseId, primary: true, version },
      actions: { state: 'UNKNOWN' },
      assessmentTargetChoices: {
        state: 'AVAILABLE', hasUnidentifiedChoices: true,
      },
      initialStatementId: expect.any(String),
    });
    const expectedChoices = recurrence ? [newTarget, f.targets[3]] : [newTarget];
    expect(projection.assessmentTargetChoices.items).toHaveLength(expectedChoices.length);
    expect(projection.assessmentTargetChoices.items).toEqual(expect.arrayContaining(expectedChoices));
    const chosen = projection.assessmentTargetChoices.items.find(
      (candidate: { displayName: string }) => candidate.displayName === 'Cedar');
    expect(chosen).toEqual(newTarget);
    if (initialStatementId !== undefined) expect(projection.initialStatementId).toBe(initialStatementId);
    expect(priorStatement.rows).toEqual([{
      id: projection.initialStatementId, initial_statement_case_version: version,
    }]);
    if (recurrence) expect(projection.initialStatementId).not.toBe(f.original.id);
    expect((await read(optIn)).json()).not.toHaveProperty('initialStatementId');
    expect(Object.keys((await read('')).json())).toHaveLength(7);
    expect((await read(`${currentChoices}&targetPersonId=${f.targets[2]!.targetPersonId}`)).statusCode).toBe(422);
    expect(await starts(caseId)).toEqual(beforeRead);
    expect((await statementRows()).rows).toEqual(priorStatement.rows);
    const receiptHeaders = commandHeaders(token);
    const submit = () => post(`${casePath}/assessments`, {
      mode: 'INITIAL_PROBLEM_STATEMENT',
      expectedCaseVersion: projection.case.version,
      initialStatementId: projection.initialStatementId,
      targetPersonId: chosen.targetPersonId,
    }, receiptHeaders);
    const started = await submit();
    expect(started.statusCode, started.body).toBe(200);
    expect(started.json()).toMatchObject({
      caseId, caseVersion: version + 1, targetPersonId: newTarget.targetPersonId,
      currentNode: { nodeCode: 'A1001', inputRefs: [{ type: 'DIALOGUE_MESSAGE', id: projection.initialStatementId }] },
    });
    expect((await submit()).json()).toEqual(started.json());
    expect(await starts(caseId)).toMatchObject({ targets: 1, events: 1, audits: 1 });
    const after = (await read()).json();
    expect(after.assessmentTargetChoices).toEqual({ state: 'UNAVAILABLE' });
    expect(after).not.toHaveProperty('initialStatementId');
    if (recurrence) expect(await sourceHistory(token)).toEqual(closedHistory);
  });

  it('offers a target only by request and atomically starts the same Case from the original W2', async () => {
    const f = await fixture();
    const target = f.targets[0]!;
    const initialWrites = await starts(f.caseId);
    const legacy = await f.read('?clientContext=existing');
    expect(legacy.statusCode, legacy.body).toBe(200);
    expect(Object.keys(legacy.json())).toHaveLength(7);
    expect(legacy.json().actions).toEqual({ state: 'UNKNOWN' });
    const choices = await f.read(optIn);
    expect(choices.statusCode, choices.body).toBe(200);
    expect(choices.headers.get('cache-control')).toBe('no-store');
    expect(choices.json().assessmentTargetChoices).toEqual({
      state: 'AVAILABLE', items: [target], hasUnidentifiedChoices: false,
    });
    expect(choices.json().actions).toEqual({ state: 'UNKNOWN' });
    const chosen = await f.read(`${optIn}&targetPersonId=${target.targetPersonId}`);
    expect(chosen.statusCode, chosen.body).toBe(200);
    expect(Object.keys(chosen.json())).toHaveLength(7);
    expect(chosen.json().actions).toEqual({
      state: 'VERIFIED', items: [{ actionCode: 'CASE_START_ASSESSMENT', decision: 'ALLOWED',
        target: { operationId: 'startDigitalUseAssessment', parameters: { id: f.caseId }, expectedCaseVersion: 3 } }],
    });
    expect(await starts(f.caseId)).toEqual(initialWrites);
    const oldStart = await f.start({ mode: 'INITIAL_PROBLEM_STATEMENT', initialStatementId: f.original.id,
      targetPersonId: target.targetPersonId, expectedCaseVersion: 3 });
    expect(oldStart.json().code).toBe('TRACEABLE_PROBLEM_STATEMENT_REQUIRED');

    const input = { mode, targetPersonId: target.targetPersonId, expectedCaseVersion: 3 };
    const request = commandHeaders(f.recovered.token);
    const [first, replay] = await Promise.all([f.start(input, request), f.start(input, request)]);
    expect(first.statusCode, first.body).toBe(200);
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toEqual(first.json());
    expect(first.json()).toMatchObject({ caseVersion: 4, targetPersonId: target.targetPersonId,
      currentNode: { nodeCode: 'A1001', inputRefs: [{ type: 'DIALOGUE_MESSAGE', id: f.original.id }] } });
    for (const changed of [{ ...input, expectedCaseVersion: 4 }, { ...input, targetPersonId: crypto.randomUUID() },
      { targetPersonId: input.targetPersonId, expectedCaseVersion: 3 }]) {
      expect((await f.start(changed, request)).json().code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');
    }
    expect((await f.start(input)).json().code).toBe('STALE_CASE_VERSION');
    expect((await f.start({ ...input, expectedCaseVersion: 4 })).json().code).toBe('CASE_PHASE_CONFLICT');
    expect((await f.read(selected(target.targetPersonId))).json().actions).toEqual({ state: 'UNKNOWN' });
    const { rows } = await admin.query(`SELECT
      (SELECT count(*)::int FROM dialogue_messages WHERE case_id=$1) AS messages,
      (SELECT initial_statement_case_version FROM dialogue_messages WHERE id=$2) AS source_version,
      (SELECT count(*)::int FROM scene_node_states WHERE case_id=$1 AND node_code='A1001') AS starts,
      (SELECT count(*)::int FROM case_events WHERE case_id=$1 AND event_type='CASE_ASSESSMENT_STARTED') AS events,
      (SELECT metadata FROM business_audit_events WHERE resource_id=$1 AND event_type='CASE_ASSESSMENT_STARTED') AS audit`,
      [f.caseId, f.original.id]);
    expect(rows[0]).toMatchObject({ messages: 1, source_version: 1, starts: 1, events: 1, audit: {
      mode, sourceMessageId: f.original.id, sourceCaseVersion: 1, confirmedCaseVersion: 3,
      confirmedByPersonId: f.recovered.personId, targetPersonId: target.targetPersonId,
    } });
  });
  it.each([
    { startMode: 'LEGACY', status: 403, code: 'TARGET_SCOPE_INVALID' },
    { startMode: 'INITIAL_PROBLEM_STATEMENT', status: 403, code: 'TARGET_SCOPE_INVALID' },
    { startMode: mode, status: 409, code: 'IDEMPOTENCY_PAYLOAD_MISMATCH' },
  ])('keeps the wrong-target retry contract in $startMode', async ({ startMode, status, code }) => {
    const f = await fixture(['Pine', 'Cedar'], startMode === mode, startMode === 'LEGACY');
    const [firstTarget, secondTarget] = f.targets;
    expect(firstTarget).toBeDefined();
    expect(secondTarget).toBeDefined();
    const input = {
      targetPersonId: firstTarget!.targetPersonId,
      expectedCaseVersion: startMode === mode ? 3 : 1,
      ...(startMode === 'LEGACY' ? {} : { mode: startMode }),
      ...(startMode === 'INITIAL_PROBLEM_STATEMENT' ? { initialStatementId: f.original.id } : {}),
    };
    const key = commandHeaders(f.recovered.token);
    const started = await f.start(input, key);
    expect(started.statusCode, started.body).toBe(200);

    async function storedState() {
      const { rows: [state] } = await admin.query(`SELECT
        (SELECT jsonb_agg(to_jsonb(c)) FROM cases c WHERE id=$1) AS case,
        (SELECT jsonb_agg(to_jsonb(c)) FROM digital_use_assessment_context c WHERE case_id=$1) AS targets,
        (SELECT jsonb_agg(to_jsonb(n) ORDER BY n.id) FROM scene_node_states n WHERE case_id=$1) AS nodes,
        (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM case_events e WHERE case_id=$1) AS events,
        (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM business_audit_events a WHERE resource_id=$1) AS audits,
        (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM dialogue_messages m WHERE case_id=$1) AS messages,
        (SELECT count(*)::int FROM idempotency_keys WHERE actor_account_id=$2
          AND command_type='CASE_START_ASSESSMENT') AS receipts`, [f.caseId, f.recovered.accountId]);
      return state;
    }

    const persisted = await storedState();
    expect(persisted.receipts).toBe(1);
    const changed = { ...input, targetPersonId: secondTarget!.targetPersonId };
    const retry = await f.start(changed, key);
    expect(retry.statusCode, retry.body).toBe(status);
    expect(retry.json()).toEqual({
      code,
      message: startMode === mode ? 'Idempotency payload mismatch' : code,
    });
    if (startMode !== mode) {
      const newKey = await f.start(changed);
      expect(newKey.statusCode, newKey.body).toBe(403);
      expect(newKey.json()).toEqual({ code, message: code });
    } else {
      const legacy = { targetPersonId: secondTarget!.targetPersonId, expectedCaseVersion: 3 };
      for (const oldBody of [legacy, { ...legacy, mode: 'INITIAL_PROBLEM_STATEMENT', initialStatementId: f.original.id }]) {
        const mismatch = await f.start(oldBody, key);
        expect(mismatch.statusCode, mismatch.body).toBe(409);
        expect(mismatch.json()).toEqual({ code, message: 'Idempotency payload mismatch' });
        expect((await f.start({ ...oldBody, targetPersonId: crypto.randomUUID() }, key)).json())
          .toEqual({ code: 'TARGET_SCOPE_INVALID', message: 'TARGET_SCOPE_INVALID' });
      }
    }
    const replay = await f.start(input, key);
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(started.json());
    expect(await storedState()).toEqual(persisted);
  });

  it('preserves a rejected confirmation receipt after a later start under another key', async () => {
    const f = await fixture(['Pine', 'Cedar']);
    const [first, second] = f.targets;
    const key = commandHeaders(f.recovered.token);
    const staleInput = confirmation(first!.targetPersonId, 2);
    const stale = await f.start(staleInput, key);
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json()).toEqual({ code: 'STALE_CASE_VERSION', message: 'STALE_CASE_VERSION' });
    expect((await f.start(confirmation(first!.targetPersonId))).statusCode).toBe(200);

    const legacy = { targetPersonId: second!.targetPersonId, expectedCaseVersion: 2 };
    for (const oldBody of [legacy, { ...legacy, mode: 'INITIAL_PROBLEM_STATEMENT', initialStatementId: f.original.id }]) {
      const changed = await f.start(oldBody, key);
      expect(changed.statusCode, changed.body).toBe(409);
      expect(changed.json()).toEqual({ code: 'IDEMPOTENCY_PAYLOAD_MISMATCH', message: 'Idempotency payload mismatch' });
    }
    const replay = await f.start(staleInput, key);
    expect(replay.json()).toEqual(stale.json());
    expect(await starts(f.caseId)).toEqual({ nodes: 1, targets: 1, events: 1, audits: 1 });
  });

  it.each([
    { names: ['Pine', 'Cedar'], state: 'AVAILABLE', items: [0, 1], unidentified: false },
    { names: ['Pine', 'Pine', null, 'Cedar'], state: 'AVAILABLE', items: [3], unidentified: true },
    { names: ['Pine', 'Pine', null], state: 'IDENTIFICATION_REQUIRED', items: [], unidentified: true },
    { names: ['\u200b', '\u034f', '\u3164'], state: 'IDENTIFICATION_REQUIRED', items: [], unidentified: true },
    { names: ['\u200b', 'A\u0301ni\u200b'], state: 'AVAILABLE', items: [1], unidentified: true },
    { names: ['Pine', 'Pi\u200bne', 'Cedar'], state: 'AVAILABLE', items: [2], unidentified: true },
    { names: ['\u2800'], state: 'IDENTIFICATION_REQUIRED', items: [], unidentified: true },
    { names: ['\u2800', 'A\u2800ni', '⠃', '☆'], state: 'AVAILABLE', items: [1, 2, 3], unidentified: true },
    { names: ['Pine', 'Pi\u2800ne', 'Cedar'], state: 'AVAILABLE', items: [2], unidentified: true },
    { names: [] as (string | null)[], state: 'UNAVAILABLE', items: [], unidentified: false },
  ])('projects only distinguishable eligible choices for $names', async ({ names, state, items, unidentified }) => {
    const current = await fixture(names, false);
    const f = await fixture(names);
    for (const [fixtureCase, query] of [[current, currentChoices], [f, optIn]] as const) {
      const choices = await fixtureCase.read(query);
      expect(choices.statusCode, choices.body).toBe(200);
      expect(choices.json().assessmentTargetChoices).toEqual(items.length === 0 ? { state } : {
        state, items: items.map((index) => fixtureCase.targets[index]), hasUnidentifiedChoices: unidentified,
      });
      if (query === currentChoices && state === 'AVAILABLE') {
        expect(choices.json().initialStatementId).toBe(current.original.id);
      } else {
        expect(choices.json()).not.toHaveProperty('initialStatementId');
      }
    }
    for (const [index, target] of f.targets.entries()) {
      if (items.includes(index)) continue;
      expect((await f.read(selected(target.targetPersonId))).json().actions).toEqual({ state: 'UNKNOWN' });
      const rejected = await f.start(confirmation(target.targetPersonId));
      expect(rejected.statusCode, rejected.body).toBe(403);
      expect(rejected.json().code).toBe('TARGET_SCOPE_INVALID');
    }
    expect(await starts(f.caseId)).toEqual({ nodes: 0, targets: 0, events: 0, audits: 0 });
    if (names.some((name) => name && /[\u200b\u2800]/u.test(name)) && items.length > 0) {
      for (const index of items) {
        expect((await f.read(selected(f.targets[index]!.targetPersonId))).json().actions.state).toBe('VERIFIED');
      }
      expect((await f.start(confirmation(f.targets[items[0]!]!.targetPersonId))).statusCode).toBe(200);
    }
  });

  it('omits ineligible family members without treating their labels as ambiguity', async () => {
    const f = await fixture(['Aspen'], false);
    const token = f.recovered.token;
    const label = () => crypto.randomUUID();
    const request = await createConsentRequest(client, token, label());
    expect(request.statusCode, request.body).toBe(201);
    const grant = await grantConsent(client, token, label(), request.json().requestId);
    expect(grant.statusCode, grant.body).toBe(201);
    const consentId = grant.json().id;
    for (const ageBand of ['ADULT', 'UNDER_14', 'MINOR_14_17']) {
      const source = ageBand === 'UNDER_14' ? 'GUARDIAN_RELAY' : 'OTHER_MEMBER_RELAY';
      const response = await createMember(client, token, f.familyId, label(), {
        ageBand,
        ageBandSource: source,
        ...(ageBand === 'UNDER_14' ? { guardianConsentId: consentId } : {}),
        values: [{ attribute: 'DISPLAY_NAME', value: 'Aspen', source }],
      });
      expect(response.statusCode, `${ageBand}: ${response.body}`).toBe(201);
      // Current onboarding disallows UNKNOWN. Model a pre-existing profile
      // in that supported state after creating the synthetic member normally.
      if (ageBand === 'MINOR_14_17') {
        await admin.query(`UPDATE person_compliance_profiles
          SET age_band='UNKNOWN', minor_mode=false, guardian_person_id=NULL,
              guardian_consent_version=NULL, guardian_consent_record_id=NULL, updated_at=now()
          WHERE person_id=$1`, [response.json().personId]);
      }
    }
    const revoked = await revokeConsent(client, token, label(), consentId);
    expect(revoked.statusCode, revoked.body).toBe(200);
    const read = await f.read(currentChoices);
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json().assessmentTargetChoices).toEqual({
      state: 'AVAILABLE', items: f.targets, hasUnidentifiedChoices: false,
    });
    expect(read.json().initialStatementId).toBe(f.original.id);
  });

  it('requires actual switch evidence and rejects invalid query or request shape', async () => {
    const f = await fixture(['Pine'], false);
    const { targetPersonId } = f.targets[0]!;
    expect((await f.read(optIn)).json().assessmentTargetChoices).toEqual({ state: 'UNAVAILABLE' });
    expect((await f.start(confirmation(targetPersonId, 1))).json().code).toBe('TRACEABLE_PROBLEM_STATEMENT_REQUIRED');
    expect((await f.read(currentChoices)).json().assessmentTargetChoices.state).toBe('AVAILABLE');
    const otherFamily = await fixture([], false);
    expect((await http({ method: 'GET', url: `${f.casePath}/return-summary${currentChoices}`,
      headers: auth(otherFamily.recovered.token) })).statusCode).toBe(404);
    expect((await f.switchAway(1)).statusCode).toBe(200);
    const notPrimary = (await f.read(currentChoices)).json();
    expect(notPrimary.assessmentTargetChoices).toEqual({ state: 'UNAVAILABLE' });
    expect(notPrimary).not.toHaveProperty('initialStatementId');
    for (const query of [`?targetPersonId=${targetPersonId}`, `${optIn}&include=ASSESSMENT_START_CONFIRMATION`,
      `${currentChoices}&include=CURRENT_ASSESSMENT_TARGET_CHOICES`,
      `${selected(targetPersonId)}&targetPersonId=${targetPersonId}`, `${optIn}&targetPersonId=invalid`]) {
      const result = await f.read(query);
      expect(result.statusCode).toBe(422);
      expect(result.json().code).toBe('VALIDATION_ERROR');
    }
    expect((await f.start({ ...confirmation(targetPersonId), initialStatementId: f.original.id })).json().code)
      .toBe('VALIDATION_ERROR');
  });

  it('revalidates the selected name and excludes an outside Family', async () => {
    const f = await fixture(['Pine', 'Cedar']);
    const { targetPersonId } = f.targets[0]!;
    const other = await fixture();
    expect((await f.read(selected(targetPersonId))).json().actions.state).toBe('VERIFIED');
    const changed = await updateMember(client, f.recovered.token, f.familyId, f.targets[1]!.targetPersonId,
      'same-name', [{ attribute: 'DISPLAY_NAME', source: 'OTHER_MEMBER_RELAY', value: 'Pine' }]);
    expect(changed.statusCode, changed.body).toBe(200);
    for (const unknown of [targetPersonId, other.targets[0]!.targetPersonId]) {
      expect((await f.read(selected(unknown))).json().actions.state).toBe('UNKNOWN');
      expect((await f.start(confirmation(unknown))).json().code).toBe('TARGET_SCOPE_INVALID');
    }
    const denied = await http({ method: 'GET', url: `${f.casePath}/return-summary${optIn}`,
      headers: auth(other.recovered.token) });
    expect(denied.statusCode).toBe(404);
  });

  it('uses the current 008 CASE participant gate and reauthorizes replay', async () => {
    const f = await fixture();
    const { targetPersonId } = f.targets[0]!;
    const body = confirmation(targetPersonId);
    const key = commandHeaders(f.recovered.token);
    const participant = await addBoundAdultNonManagerToFamily({ app: client, admin, close: async () => {} },
      f.familyId, 'return-case-participant');
    const offered = await invite(client, f.recovered.token, f.caseId, participant.personId);
    expect(offered.statusCode, offered.body).toBe(201);
    const accepted = await acceptInvite(client, participant.token, offered.json().inviteToken);
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect((await f.read(selected(targetPersonId))).json().actions.state).toBe('VERIFIED');

    const setAge = (age: 'UNKNOWN' | 'ADULT') => admin.query(
      'UPDATE person_compliance_profiles SET age_band=$2 WHERE person_id=$1', [participant.personId, age]);
    await setAge('UNKNOWN');
    expect((await f.read(selected(targetPersonId))).json().actions.state).toBe('UNKNOWN');
    expect((await f.start(body)).json().code).toBe('AGE_BAND_UNKNOWN');
    expect(await starts(f.caseId)).toEqual({ nodes: 0, targets: 0, events: 0, audits: 0 });

    await setAge('ADULT');
    expect((await f.start(body, key)).statusCode).toBe(200);
    await setAge('UNKNOWN');
    expect((await f.start(body, key)).json().code).toBe('AGE_BAND_UNKNOWN');
    expect(await starts(f.caseId)).toEqual({ nodes: 1, targets: 1, events: 1, audits: 1 });
  });

  it('withholds both projections and rejects confirmation after the ordinary Safety hold', async () => {
    const f = await fixture();
    const current = await fixture(['Larch'], false);
    expect((await current.read(currentChoices)).json().initialStatementId).toBe(current.original.id);
    const { targetPersonId } = f.targets[0]!;
    expect((await f.read(selected(targetPersonId))).json().actions.state).toBe('VERIFIED');
    const policy = { policyRef: 'policy.rc-fixture', policyVersion: '1', ruleRef: 'rule.rc-fixture', ruleVersion: '1' };
    const pool = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
    try {
      for (const [fixtureCase, caseVersion] of [[f, 3], [current, 1]] as const) {
        const decision = runSafetyPrecheck({
          case: { caseId: fixtureCase.caseId, status: 'OPEN', version: caseVersion },
          trustedPolicyIdentity: policy,
          approvedEvaluation: {
            outcome: 'HOLD_REQUIRED', ...policy, riskCategoryRef: 'CATEGORY_RC_FIXTURE',
            evidenceRefs: [{ kind: 'EVIDENCE', ref: 'ref-rc-fixture' }],
          },
        });
        const held = await enterSafetyHold(pool, {
          accountId: fixtureCase.recovered.accountId, personId: fixtureCase.recovered.personId, caseId: fixtureCase.caseId,
          expectedCaseVersion: caseVersion, idempotencyKey: crypto.randomUUID(),
          decision, trustedPolicyIdentity: policy,
        });
        expect(held.status).toBe(200);
      }
    } finally {
      await pool.end();
    }
    const currentAfterHold = (await current.read(currentChoices)).json();
    expect(currentAfterHold.assessmentTargetChoices).toEqual({ state: 'UNAVAILABLE' });
    expect(currentAfterHold).not.toHaveProperty('initialStatementId');
    expect((await f.read(optIn)).json().assessmentTargetChoices).toEqual({ state: 'UNAVAILABLE' });
    expect((await f.read(selected(targetPersonId))).json().actions).toEqual({ state: 'UNKNOWN' });
    expect((await f.start(confirmation(targetPersonId))).json().code).toBe('SAFETY_HOLD_BLOCKED');
    expect(await starts(f.caseId)).toEqual({ nodes: 0, targets: 0, events: 0, audits: 0 });
  });

  it('returns the existing closed-Case conflict when a selected confirmation precedes closure', async () => {
    const f = await fixture();
    const { targetPersonId } = f.targets[0]!;
    const expectedCaseVersion = 3;
    const offered = await f.read(selected(targetPersonId));
    expect(offered.json().actions.state).toBe('VERIFIED');

    const keyId = `return-closure-${crypto.randomUUID()}`;
    const signingKey = randomBytes(32);
    await admin.query('INSERT INTO app.caregiver_draft_commit_keys (key_id, secret) VALUES ($1, $2)', [keyId, signingKey]);
    vi.stubEnv('CAREGIVER_DRAFT_COMMIT_KEY_ID', keyId);
    vi.stubEnv('CAREGIVER_DRAFT_COMMIT_KEY', signingKey.toString('hex'));
    try {
      const closed = await http({
        method: 'POST', url: `${f.casePath}/close`,
        headers: { ...commandHeaders(f.recovered.token), 'if-match': `"case-v${expectedCaseVersion}"` },
        payload: { reason: 'USER_WITHDREW' },
      });
      expect(closed.statusCode, closed.body).toBe(200);
      expect(closed.json()).toMatchObject({
        caseId: f.caseId, status: 'CLOSED', phase: 'CLOSED', caseVersion: 4, closureReason: 'USER_WITHDREW',
      });
    } finally {
      vi.unstubAllEnvs();
      await admin.query('DELETE FROM app.caregiver_draft_commit_keys WHERE key_id = $1', [keyId]);
    }

    const history = await f.read();
    expect(history.statusCode, history.body).toBe(200);
    expect(Object.keys(history.json())).toHaveLength(7);
    expect(history.json().case).toMatchObject({ status: 'CLOSED', phase: 'CLOSED', version: 4 });
    expect((await f.read(selected(targetPersonId))).json().actions).toEqual({ state: 'UNKNOWN' });

    async function closedCaseState() {
      const { rows: [row] } = await admin.query(`SELECT
        (SELECT to_jsonb(c) FROM cases c WHERE id=$1) AS case,
        (SELECT to_jsonb(c) FROM app.case_caregiver_closures c WHERE case_id=$1) AS closure,
        (SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM case_events e WHERE case_id=$1) AS events,
        (SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM business_audit_events a WHERE resource_id=$1) AS audits,
        (SELECT jsonb_agg(to_jsonb(m) ORDER BY id) FROM dialogue_messages m WHERE case_id=$1) AS messages`, [f.caseId]);
      return row;
    }

    const before = await closedCaseState();
    expect(before.messages).toHaveLength(1);
    expect(before.messages[0]).toMatchObject({ id: f.original.id, initial_statement_case_version: 1 });
    const key = commandHeaders(f.recovered.token);
    const submit = () => f.start(confirmation(targetPersonId, expectedCaseVersion), key);
    for (const conflict of [await submit(), await submit()]) {
      expect(conflict.statusCode, conflict.body).toBe(409);
      expect(conflict.json()).toEqual({ code: 'CASE_CLOSED', message: 'CASE_CLOSED' });
    }
    expect((await f.read()).json()).toEqual(history.json());
    expect(await closedCaseState()).toEqual(before);
    expect(await starts(f.caseId)).toEqual({ nodes: 0, targets: 0, events: 0, audits: 0 });
    const { rows: receipts } = await admin.query(`SELECT response_status, response_body->>'code' AS code
      FROM idempotency_keys WHERE actor_account_id=$1 AND command_type='CASE_START_ASSESSMENT'`,
      [f.recovered.accountId]);
    expect(receipts).toEqual([{ response_status: 409, code: 'CASE_CLOSED' }]);
  });

  it('starts exactly once with competing distinct keys', async () => {
    const f = await fixture();
    const body = confirmation(f.targets[0]!.targetPersonId);
    const results = await Promise.all([f.start(body), f.start(body)]);
    expect(results.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409]);
    expect(results.find(({ statusCode }) => statusCode === 409)!.json().code).toBe('STALE_CASE_VERSION');
    expect(await starts(f.caseId)).toEqual({ nodes: 1, targets: 1, events: 1, audits: 1 });
  });

  it.each([false, true])('observes the return read and switch order, read first = %s', async (readFirst) => {
    const f = await fixture();
    const { targetPersonId } = f.targets[0]!;
    const read = () => f.read(selected(targetPersonId));
    const [first, second] = readFirst
      ? await throughFamilyFence(f.familyId, read, f.switchAway)
      : await throughFamilyFence(f.familyId, f.switchAway, read);
    expect((readFirst ? first : second).json().actions.state).toBe(readFirst ? 'VERIFIED' : 'UNKNOWN');
    expect((readFirst ? second : first).statusCode).toBe(200);
    expect((await f.start(confirmation(targetPersonId))).json().code).toBe('CASE_NOT_PRIMARY');
    expect(await starts(f.caseId)).toEqual({ nodes: 0, targets: 0, events: 0, audits: 0 });
  });

  it.each([false, true])('serializes confirmation with switch, confirmation first = %s', async (startFirst) => {
    const f = await fixture();
    const start = () => f.start(confirmation(f.targets[0]!.targetPersonId));
    const [first, second] = startFirst
      ? await throughFamilyFence(f.familyId, start, f.switchAway)
      : await throughFamilyFence(f.familyId, f.switchAway, start);
    expect(first.statusCode, first.body).toBe(200);
    expect(second.statusCode, second.body).toBe(409);
    expect(second.json().code).toBe(startFirst ? 'STALE_PRIMARY_VIEW' : 'CASE_NOT_PRIMARY');
    expect(await starts(f.caseId)).toEqual(startFirst
      ? { nodes: 1, targets: 1, events: 1, audits: 1 }
      : { nodes: 0, targets: 0, events: 0, audits: 0 });
  });

  it('rolls back the first-start receipt, Case and target after a synthetic A1001 fault', async () => {
    const f = await fixture();
    const target = f.targets[0]!;
    const key = commandHeaders(f.recovered.token);
    await admin.query(`CREATE FUNCTION test_rc_a1001_fault() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'synthetic return A1001 fault'; END $$;
      CREATE TRIGGER test_rc_a1001_fault BEFORE INSERT ON scene_node_states FOR EACH ROW
      WHEN (NEW.case_id = '${f.caseId}'::uuid AND NEW.node_code = 'A1001')
      EXECUTE FUNCTION test_rc_a1001_fault()`);
    try {
      expect((await f.start(confirmation(target.targetPersonId), key)).statusCode).toBe(500);
      expect((await f.read()).json().case).toMatchObject({ version: 3, phase: 'INTAKE' });
      expect(await starts(f.caseId)).toEqual({ nodes: 0, targets: 0, events: 0, audits: 0 });
    } finally {
      await admin.query('DROP TRIGGER test_rc_a1001_fault ON scene_node_states; DROP FUNCTION test_rc_a1001_fault()');
    }
    expect((await f.start(confirmation(target.targetPersonId), key)).statusCode).toBe(200);
    expect(await starts(f.caseId)).toEqual({ nodes: 1, targets: 1, events: 1, audits: 1 });
  });

  async function endPolicySoon(version: number): Promise<Date> {
    const { rows: [policy] } = await admin.query(`UPDATE compliance_feature_policies
      SET effective_until=clock_timestamp()+interval '1 second'
      WHERE feature_code='DIGITAL_USE_ASSESSMENT_RUNTIME' AND policy_version=$1
      RETURNING effective_until`, [version]);
    return policy.effective_until;
  }

  it('checks expiry at the actual post-lock release clock and again before sending', async () => {
    const f = await fixture();
    const current = await fixture(['Aspen'], false);
    const chosen = selected(f.targets[0]!.targetPersonId);
    const originalQuery = pg.Client.prototype.query as (...args: unknown[]) => unknown;
    const expiresBeforeRelease = await endPolicySoon(1);
    let caughtReleaseClock = false;
    const spy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
      if (typeof args[0] === 'string' && args[0].includes('clock_timestamp() AS release_at')) {
        caughtReleaseClock = true;
        spy.mockRestore();
        return waitForExpiry(expiresBeforeRelease).then(() => originalQuery.apply(this, args));
      }
      return originalQuery.apply(this, args);
    });
    try {
      const expired = await f.read(chosen);
      expect(caughtReleaseClock).toBe(true);
      expect(expired.statusCode, expired.body).toBe(200);
      expect(expired.json().actions.state).toBe('UNKNOWN');
      const expiredCurrent = await current.read(currentChoices);
      expect(expiredCurrent.statusCode, expiredCurrent.body).toBe(200);
      expect(expiredCurrent.json().assessmentTargetChoices).toEqual({ state: 'UNAVAILABLE' });
      expect(expiredCurrent.json()).not.toHaveProperty('initialStatementId');
      expect((await f.start(confirmation(f.targets[0]!.targetPersonId))).json().code).toBe('COMPLIANCE_BLOCKED');
    } finally {
      spy.mockRestore();
    }

    await publishPolicy(2);
    expect((await f.read(chosen)).json().actions.state).toBe('VERIFIED');
    holdResponseUntil = await endPolicySoon(2);
    try {
      const expired = await f.read(chosen);
      expect(expired.statusCode, expired.body).toBe(409);
      expect(expired.json().code).toBe('CASE_PHASE_CONFLICT');
      expect(expired.json()).not.toHaveProperty('actions');
    } finally {
      holdResponseUntil = null;
    }
    await publishPolicy(3);
    expect((await current.read(currentChoices)).json().initialStatementId).toBe(current.original.id);
    holdResponseUntil = await endPolicySoon(3);
    try {
      const expired = await current.read(currentChoices);
      expect(expired.statusCode, expired.body).toBe(409);
      expect(expired.json().code).toBe('CASE_PHASE_CONFLICT');
      expect(expired.json()).not.toHaveProperty('initialStatementId');
    } finally {
      holdResponseUntil = null;
    }
  });

});
