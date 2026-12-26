import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { canonicalJson, sampleDatabaseReleaseClock, runSafetyPrecheck } from '@xiaoshuyin/domain';
import { enterSafetyHold } from '../../apps/server/api/src/safety/enter-safety-hold.js';
import { buildApp } from '../../apps/server/api/src/app.js';
import { withIdentityTransaction, setFamilyContext } from '../../apps/server/api/src/db/tx.js';
import { signToken } from '../../apps/server/api/src/auth/session-token.js';
import { auth, createFamily, createMember, login, loginWithLabel } from '../setup/api.js';
import { createCase } from '../setup/participation.js';
import { createGoalResponsibilityTestDatabase } from '../setup/goal-responsibility-database.js';

const sessionSecret = 's37-synthetic-session-only-not-for-use';

let closeDatabase: (() => Promise<void>) | undefined;
let app: Awaited<ReturnType<typeof buildApp>>;
let origin: string;
let admin: pg.Client;

beforeAll(async () => {
  process.env['SESSION_SECRET'] = sessionSecret;
  closeDatabase = await createGoalResponsibilityTestDatabase();
  admin = new pg.Client({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
  await admin.connect();
  const migrator = new pg.Client({ connectionString: process.env['MIGRATION_DATABASE_URL'] });
  await migrator.connect();
  try {
    await migrator.query(`
      SELECT app.publish_compliance_feature_policy(
        'DIGITAL_USE_ASSESSMENT_RUNTIME','v1',NULL,1,
        'NOT_APPLICABLE','BASELINE','BASELINE','BASELINE','BASELINE',
        'Slice 37 synthetic assessment integration','evidence://slice37/integration',
        now() - interval '1 minute','migration:slice37-integration'
      )
    `);
  } finally {
    await migrator.end();
  }
  await admin.query("SET log_parameter_max_length = 0; SET log_parameter_max_length_on_error = 0");
  const keyId = `recurrence-test-${randomUUID()}`;
  const secret = randomBytes(32);
  await admin.query('INSERT INTO app.caregiver_draft_commit_keys(key_id, secret) VALUES ($1, $2)', [keyId, secret]);
  process.env['CAREGIVER_DRAFT_COMMIT_KEY_ID'] = keyId;
  process.env['CAREGIVER_DRAFT_COMMIT_KEY'] = secret.toString('hex');
  app = await buildApp();
  origin = await app.listen({ host: '127.0.0.1', port: 0 });
});
afterAll(async () => {
  await app?.close();
  await admin?.end();
  await closeDatabase?.();
});

function submit(caseId: string, token: string, body: unknown, version = 1, key = randomUUID()) {
  return fetch(`${origin}/api/v1/cases/${caseId}/close`, {
    method: 'POST',
    headers: { ...auth(token), 'Content-Type': 'application/json', 'Idempotency-Key': key, 'If-Match': `"case-v${version}"` },
    body: JSON.stringify(body),
  });
}

function postJson(path: string, token: string, body: object, key = randomUUID()) {
  return fetch(`${origin}${path}`, {
    method: 'POST',
    headers: { ...auth(token), 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(body),
  });
}

function writeStatement(caseId: string, token: string, expectedCaseVersion: number) {
  return postJson(`/api/v1/cases/${caseId}/messages`, token, {
    mode: 'INITIAL_PROBLEM_STATEMENT',
    content: 'Synthetic current family concern for this round',
    source: 'SELF_STATEMENT',
    expectedCaseVersion,
    submission: { kind: 'CASE_SCOPED' },
  });
}

function recur(caseId: string, token: string, version: number, key = randomUUID(), body: unknown = { intent: 'CREATE_RECURRENCE' }) {
  return fetch(`${origin}/api/v1/cases/${caseId}/recurrences`, {
    method: 'POST',
    headers: { ...auth(token), 'Content-Type': 'application/json', 'Idempotency-Key': key, 'If-Match': `"case-v${version}"` },
    body: JSON.stringify(body),
  });
}

it.each([false, true])('creates one linked Case after real closure and keeps an incumbent if present (%s)', async (incumbentExists) => {
  const label = randomUUID();
  const adult = await loginWithLabel(app, label);
  const family = await createFamily(app, adult.token, label);
  expect(family.statusCode).toBe(201);
  const target = await createMember(app, adult.token, family.json().id, label, {
    ageBand: 'MINOR_14_17', ageBandSource: 'GUARDIAN_RELAY',
  });
  expect(target.statusCode).toBe(201);
  const { personId: targetPersonId } = target.json();
  const created = await createCase(app, adult.token, label);
  expect(created.statusCode).toBe(201);
  const source = created.json();
  const previous = await writeStatement(source.id, adult.token, source.version);
  expect(previous.status).toBe(201);
  const oldStatementId = (await previous.json()).id;
  const { effective_at: effectiveAt, effective } = await readAdultEffectiveTime(adult.personId);
  expect(effective).toBe(true);
  const slowClock = effectiveAt.getTime() - 500;
  const closure = await withApplicationClock(slowClock,
    () => submit(source.id, adult.token, { reason: 'USER_WITHDREW' }, source.version));
  expect(closure.status, await closure.text()).toBe(200);
  const version = source.version + 1;
  let incumbent: { id: string; primary: boolean; version: number } | null = null;
  if (incumbentExists) {
    const incumbentResponse = await createCase(app, adult.token, randomUUID());
    expect(incumbentResponse.statusCode).toBe(201);
    incumbent = incumbentResponse.json();
    expect(incumbent?.primary).toBe(true);
  }
  const history = await admin.query('SELECT to_jsonb(c) AS row FROM app.case_caregiver_closures c WHERE case_id = $1', [source.id]);
  expect(history.rows[0]?.row.outcome).toBe('UNKNOWN');
  const key = randomUUID();
  const [response, concurrentReplay] = await withApplicationClock(slowClock, () => Promise.all([
    recur(source.id, adult.token, version, key), recur(source.id.toUpperCase(), adult.token, version, key),
  ]));
  const receipt = await response.json();
  expect(response.status, JSON.stringify(receipt)).toBe(201);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(receipt).toEqual({ sourceCaseId: source.id, caseId: expect.any(String), caseVersionAtCreation: 1, primaryAtCreation: !incumbentExists });
  expect(receipt.caseId).not.toBe(source.id);
  expect(concurrentReplay.status).toBe(201);
  expect(await concurrentReplay.json()).toEqual(receipt);
  const replay = await recur(source.id, adult.token, version, key);
  expect(replay.status).toBe(201);
  expect(await replay.json()).toEqual(receipt);
  expect((await recur(source.id, adult.token, version + 1, key)).status).toBe(409);
  expect((await recur(source.id, adult.token, version, randomUUID(), { intent: 'CREATE_RECURRENCE', targetPersonId: adult.personId })).status).toBe(422);
  const result = await fetch(`${origin}/api/v1/cases/${receipt.caseId}`, { headers: auth(adult.token) });
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({ id: receipt.caseId, status: 'OPEN', phase: 'INTAKE', primary: !incumbentExists, version: 1 });
  let nextVersion = 1;
  const newCasePath = `/api/v1/cases/${receipt.caseId}`;
  const startAssessment = (initialStatementId: string) => postJson(`${newCasePath}/assessments`, adult.token, {
    mode: 'INITIAL_PROBLEM_STATEMENT', expectedCaseVersion: nextVersion, initialStatementId, targetPersonId,
  });
  if (incumbent) {
    const candidateAttempt = await writeStatement(receipt.caseId, adult.token, nextVersion);
    expect(candidateAttempt.status).toBe(409);
    const promoted = await postJson(`${newCasePath}/switch-primary`, adult.token, {
      reason: 'Explicitly switch to the new synthetic round',
      expectedPrimaryCaseId: incumbent.id,
      expectedPrimaryVersion: incumbent.version,
    });
    expect(promoted.status).toBe(200);
    nextVersion = (await promoted.json()).primary.version;
  }
  const oldProof = await startAssessment(oldStatementId);
  expect(oldProof.status).toBe(422);
  expect(await oldProof.json()).toMatchObject({ code: 'TRACEABLE_PROBLEM_STATEMENT_REQUIRED' });
  const ownStatement = await writeStatement(receipt.caseId, adult.token, nextVersion);
  const ownProof = await ownStatement.json();
  expect(ownStatement.status, JSON.stringify(ownProof)).toBe(201);
  const assessment = await startAssessment(ownProof.id);
  const assessmentBody = await assessment.json();
  expect(assessment.status, JSON.stringify(assessmentBody)).toBe(200);
  expect(assessmentBody.currentNode?.nodeCode).toBe('A1001');
  const receiptAfterProgress = await recur(source.id, adult.token, version, key);
  expect(receiptAfterProgress.status).toBe(201);
  expect(await receiptAfterProgress.json()).toEqual(receipt);
  expect((await admin.query('SELECT to_jsonb(c) AS row FROM app.case_caregiver_closures c WHERE case_id = $1', [source.id])).rows).toEqual(history.rows);
});

async function closeSource(label = randomUUID()) {
  const adult = await loginWithLabel(app, label);
  const family = await createFamily(app, adult.token, label);
  expect(family.statusCode).toBe(201);
  const created = await createCase(app, adult.token, label);
  expect(created.statusCode).toBe(201);
  const { id, version } = created.json();
  expect((await submit(id, adult.token, { reason: 'USER_WITHDREW' }, version)).status).toBe(200);
  return { adult, sourceId: id as string, version: version + 1, familyId: family.json().id as string };
}

async function observeRound(familyId: string, accountId: string) {
  const { rows: [row] } = await admin.query(`SELECT
    (SELECT count(*)::int FROM public.cases WHERE family_id=$1) AS cases,
    (SELECT count(*)::int FROM app.case_recurrence_links WHERE family_id=$1) AS links,
    (SELECT count(*)::int FROM public.case_events WHERE family_id=$1 AND event_type='CASE_CREATED') AS events,
    (SELECT count(*)::int FROM public.business_audit_events WHERE family_id=$1 AND event_type='CASE_CREATED') AS audits,
    (SELECT count(*)::int FROM public.idempotency_keys WHERE actor_account_id=$2 AND command_type='CASE_CREATE_RECURRENCE') AS receipts
  `, [familyId, accountId]);
  return row;
}

it('masks foreign and no longer authorized sources before any receipt can be released', async () => {
  const { adult, sourceId, version, familyId } = await closeSource();
  const outsider = await loginWithLabel(app, randomUUID());
  expect((await createFamily(app, outsider.token, randomUUID())).statusCode).toBe(201);
  const denied = await recur(sourceId, outsider.token, version);
  expect(denied.status).toBe(404);
  expect(await denied.json()).toMatchObject({ code: 'CASE_NOT_FOUND' });
  expect(denied.headers.get('cache-control')).toBe('no-store');

  const invalid = await fetch(`${origin}/api/v1/cases/${sourceId}/recurrences`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"intent":',
  });
  expect(invalid.status).toBe(401);
  expect(invalid.headers.get('cache-control')).toBe('no-store');

  const key = randomUUID();
  expect((await recur(sourceId, adult.token, version, key)).status).toBe(201);
  await admin.query(
    "UPDATE person_compliance_profiles SET effective_at = clock_timestamp() + interval '1 day' WHERE person_id = $1",
    [adult.personId],
  );
  const revoked = await recur(sourceId, adult.token, version, key);
  expect(revoked.status).toBe(404);
  expect(await revoked.json()).toMatchObject({ code: 'CASE_NOT_FOUND' });
  expect(await observeRound(familyId, adult.accountId)).toEqual({ cases: 2, links: 1, events: 2, audits: 2, receipts: 1 });
});

it('serializes two separately requested new rounds against one primary slot', async () => {
  const { adult, sourceId, version, familyId } = await closeSource();
  const responses = await Promise.all([recur(sourceId, adult.token, version), recur(sourceId, adult.token, version)]);
  expect(responses.map((response) => response.status)).toEqual([201, 201]);
  const receipts = await Promise.all(responses.map((response) => response.json()));
  expect(receipts.map((receipt) => receipt.primaryAtCreation).sort()).toEqual([false, true]);
  expect(new Set(receipts.map((receipt) => receipt.caseId)).size).toBe(2);
  expect(await observeRound(familyId, adult.accountId)).toEqual({ cases: 3, links: 2, events: 3, audits: 3, receipts: 2 });
});

it.each(['COMMIT_REJECTED', 'ACK_LOST'] as const)('settles one actual round after %s', async (failure) => {
  const { adult, sourceId, version, familyId } = await closeSource();
  const key = randomUUID();
  const originalQuery = pg.Client.prototype.query as (...args: unknown[]) => unknown;
  const recurrenceClients = new WeakSet<pg.Client>();
  let faultCount = 0;
  const spy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const sql = args[0];
    if (typeof sql === 'string' && sql.includes('SELECT app.authorize_case_recurrence')) recurrenceClients.add(this);
    if (sql === 'COMMIT' && recurrenceClients.has(this)) {
      faultCount += 1;
      const error = Object.assign(new Error('synthetic recurrence commit fault'), { code: '08006' });
      if (failure === 'ACK_LOST') return Promise.resolve(originalQuery.apply(this, args)).then(() => { throw error; });
      return Promise.reject(error);
    }
    return originalQuery.apply(this, args);
  });
  try {
    expect((await recur(sourceId, adult.token, version, key)).status).toBe(500);
    expect(faultCount).toBe(1);
  } finally {
    spy.mockRestore();
  }
  const committed = failure === 'ACK_LOST';
  expect(await observeRound(familyId, adult.accountId)).toEqual(committed
    ? { cases: 2, links: 1, events: 2, audits: 2, receipts: 1 }
    : { cases: 1, links: 0, events: 1, audits: 1, receipts: 0 });
  expect((await recur(sourceId, adult.token, version, key)).status).toBe(201);
  expect(await observeRound(familyId, adult.accountId)).toEqual({ cases: 2, links: 1, events: 2, audits: 2, receipts: 1 });
});

it('rejects CLOSED history when its exact private Closure proof is absent', async () => {
  const { adult, sourceId, version, familyId } = await closeSource();
  // Remove one fact in this suite's disposable synthetic database to model legacy history.
  const removed = await admin.query('DELETE FROM app.case_caregiver_closures WHERE case_id = $1 AND family_id = $2', [sourceId, familyId]);
  expect(removed.rowCount).toBe(1);
  const before = await observeRound(familyId, adult.accountId);
  const refused = await recur(sourceId, adult.token, version);
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({ code: 'CASE_PHASE_CONFLICT' });
  expect(await observeRound(familyId, adult.accountId)).toEqual(before);
});

const writeFaultTargets = [
  ['relationship', 'app.case_recurrence_links', 'INSERT'],
  ['event', 'public.case_events', 'INSERT'],
  ['audit', 'public.business_audit_events', 'INSERT'],
  ['receipt', 'public.idempotency_keys', 'UPDATE'],
] as const;

it.each(writeFaultTargets)('rolls back all recurrence effects on a real %s write fault', async (_fault, table, operation) => {
  const { adult, sourceId, version, familyId } = await closeSource();
  const before = await observeRound(familyId, adult.accountId);
  const key = randomUUID();
  await admin.query(`CREATE FUNCTION app.synthetic_recurrence_fault() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog AS $$
    BEGIN RAISE EXCEPTION 'SYNTHETIC_RECURRENCE_WRITE_FAULT'; END $$`);
  await admin.query(`CREATE TRIGGER synthetic_recurrence_fault BEFORE ${operation} ON ${table}
    FOR EACH ROW EXECUTE FUNCTION app.synthetic_recurrence_fault()`);
  try {
    const refused = await recur(sourceId, adult.token, version, key);
    expect(refused.status).toBe(500);
    expect(await refused.json()).toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(await observeRound(familyId, adult.accountId)).toEqual(before);
  } finally {
    await admin.query(`DROP TRIGGER synthetic_recurrence_fault ON ${table}`);
    await admin.query('DROP FUNCTION app.synthetic_recurrence_fault()');
  }
  expect((await recur(sourceId, adult.token, version, key)).status).toBe(201);
  expect(await observeRound(familyId, adult.accountId)).toEqual({ cases: 2, links: 1, events: 2, audits: 2, receipts: 1 });
});

it('keeps a Safety-held incumbent and its risk history when a new candidate is recorded', async () => {
  const { adult, sourceId, version, familyId } = await closeSource();
  const created = await createCase(app, adult.token, randomUUID());
  expect(created.statusCode).toBe(201);
  const incumbent = created.json();
  const policy = { policyRef: 'synthetic.s37', policyVersion: '1', ruleRef: 'synthetic.s37.hold', ruleVersion: '1' };
  const decision = runSafetyPrecheck({
    case: { caseId: incumbent.id, status: 'OPEN', version: incumbent.version },
    trustedPolicyIdentity: policy,
    approvedEvaluation: {
      outcome: 'HOLD_REQUIRED', ...policy, riskCategoryRef: 'SYNTHETIC_S37',
      evidenceRefs: [{ kind: 'EVIDENCE', ref: 'synthetic-s37-evidence' }],
    },
  });
  const runtime = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
  try {
    const held = await enterSafetyHold(runtime, {
      accountId: adult.accountId, personId: adult.personId, caseId: incumbent.id, expectedCaseVersion: incumbent.version,
      idempotencyKey: randomUUID(), decision, trustedPolicyIdentity: policy,
    });
    expect(held.status).toBe(200);
  } finally {
    await runtime.end();
  }
  const snapshot = async () => (await admin.query(`SELECT to_jsonb(c) AS current,
      (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM risk_events r WHERE r.case_id=c.id) AS risk,
      (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id) FROM case_followup_schedules s WHERE s.case_id=c.id) AS followups
    FROM cases c WHERE c.id=$1 AND c.family_id=$2`, [incumbent.id, familyId])).rows;
  const before = await snapshot();
  expect(before[0]?.current.status).toBe('SAFETY_HOLD');
  const response = await recur(sourceId, adult.token, version);
  expect(response.status).toBe(201);
  const candidate = await response.json();
  expect(candidate.primaryAtCreation).toBe(false);
  const blocked = await postJson(`/api/v1/cases/${candidate.caseId}/switch-primary`, adult.token, {
    reason: 'Explicitly request the new synthetic round',
    expectedPrimaryCaseId: incumbent.id,
    expectedPrimaryVersion: incumbent.version + 1,
  });
  expect(blocked.status).toBe(409);
  expect(await blocked.json()).toMatchObject({ code: 'SAFETY_HOLD_BLOCKED' });
  expect(await snapshot()).toEqual(before);
});

it('shares the primary decision fence with an ordinary Case creation', async () => {
  const { adult, sourceId, version } = await closeSource();
  const [recurrence, ordinary] = await Promise.all([
    recur(sourceId, adult.token, version),
    postJson('/api/v1/cases', adult.token, {}),
  ]);
  expect([recurrence.status, ordinary.status]).toEqual([201, 201]);
  const [round, regular] = await Promise.all([recurrence.json(), ordinary.json()]);
  expect([round.primaryAtCreation, regular.primary].sort()).toEqual([false, true]);
});

it('shares the decision fence with actual closure of the incumbent', async () => {
  const { adult, sourceId, version, familyId } = await closeSource();
  const created = await createCase(app, adult.token, randomUUID());
  expect(created.statusCode).toBe(201);
  const incumbent = created.json();
  const [recurrence, closure] = await Promise.all([
    recur(sourceId, adult.token, version),
    submit(incumbent.id, adult.token, { reason: 'USER_WITHDREW' }, incumbent.version),
  ]);
  expect([recurrence.status, closure.status]).toEqual([201, 200]);
  const candidate = await recurrence.json();
  const { rows } = await admin.query('SELECT id FROM cases WHERE family_id=$1 AND is_primary', [familyId]);
  expect(rows).toEqual(candidate.primaryAtCreation ? [{ id: candidate.caseId }] : []);
});

async function restartFamily() {
  const label = randomUUID();
  const adult = await loginWithLabel(app, label);
  const family = await createFamily(app, adult.token, label);
  expect(family.statusCode).toBe(201);
  const familyId: string = family.json().id;
  const created = await createCase(app, adult.token, label);
  expect(created.statusCode).toBe(201);
  const { id, version } = created.json() as { id: string; version: number };
  return { adult, familyId, id, version };
}

async function readAdultEffectiveTime(personId: string) {
  const { rows: [profile] } = await admin.query(
    `SELECT effective_at, effective_at <= clock_timestamp() AS effective, age_band, minor_mode, verified_source
       FROM person_compliance_profiles WHERE person_id = $1`, [personId],
  );
  expect(profile).toMatchObject({ age_band: 'ADULT', minor_mode: false, verified_source: 'SELF_STATEMENT' });
  return profile as { effective_at: Date; effective: boolean };
}

async function withApplicationClock<T>(time: number, request: () => Promise<T>) {
  vi.setSystemTime(time);
  try {
    return await request();
  } finally {
    vi.useRealTimers();
  }
}

async function snapshotProfileClockWrites(familyId: string, accountId: string) {
  const { rows: [snapshot] } = await admin.query(`SELECT
     ARRAY(SELECT to_jsonb(c) FROM cases c WHERE family_id=$1 ORDER BY id) AS cases,
     ARRAY(SELECT to_jsonb(c) FROM app.case_caregiver_closures c WHERE family_id=$1 ORDER BY case_id) AS closures,
     ARRAY(SELECT to_jsonb(l) FROM app.case_recurrence_links l WHERE family_id=$1 ORDER BY result_case_id) AS links,
     ARRAY(SELECT to_jsonb(e) FROM case_events e WHERE family_id=$1 ORDER BY id) AS events,
     ARRAY(SELECT to_jsonb(a) FROM business_audit_events a WHERE family_id=$1 ORDER BY id) AS audits,
     ARRAY(SELECT to_jsonb(i) FROM idempotency_keys i WHERE actor_account_id=$2
       AND command_type IN ('CASE_CLOSE','CASE_CREATE_RECURRENCE') ORDER BY id) AS receipts
  `, [familyId, accountId]);
  return snapshot;
}

it.each(['close', 'recurrence'] as const)('allows a PostgreSQL-effective adult on a slow application clock for %s', async (operation) => {
  const { adult, familyId, id, version } = await restartFamily();
  const { effective_at: effectiveAt, effective } = await readAdultEffectiveTime(adult.personId);
  expect(effective).toBe(true);
  if (operation === 'recurrence') {
    const prerequisite = await withApplicationClock(effectiveAt.getTime() + 500,
      () => submit(id, adult.token, { reason: 'USER_WITHDREW' }, version));
    expect(prerequisite.status, await prerequisite.text()).toBe(200);
  }
  const before = await snapshotProfileClockWrites(familyId, adult.accountId);
  const key = randomUUID();
  const command = () => operation === 'close'
    ? submit(id, adult.token, { reason: 'USER_WITHDREW' }, version, key)
    : recur(id, adult.token, version + 1, key);
  const first = await withApplicationClock(effectiveAt.getTime() - 500, command);
  const receipt = await first.json();
  expect(first.status, JSON.stringify(receipt)).toBe(operation === 'close' ? 200 : 201);
  const replay = await withApplicationClock(effectiveAt.getTime() - 500, command);
  expect(replay.status).toBe(first.status);
  expect(await replay.json()).toEqual(receipt);
  const after = await snapshotProfileClockWrites(familyId, adult.accountId);
  expect(after.receipts).toHaveLength(before.receipts.length + 1);
  expect(after.audits).toHaveLength(before.audits.length + 1);
  expect(after.events).toHaveLength(before.events.length + 1);
  if (operation === 'close') {
    expect(after.cases).toHaveLength(1);
    expect(after.cases[0]).toMatchObject({ id, status: 'CLOSED', version: version + 1 });
    expect(after.closures).toMatchObject([{ case_id: id, outcome: 'UNKNOWN' }]);
    expect(after.links).toEqual(before.links);
  } else {
    expect(after.closures).toEqual(before.closures);
    expect(after.cases.find((row: {id: string}) => row.id === id)).toEqual(before.cases[0]);
    expect(after.links).toMatchObject([{ source_case_id: id, result_case_id: receipt.caseId }]);
  }
});

it.each(['close', 'recurrence'] as const)('masks a PostgreSQL-future adult profile on a fast application clock for %s', async (operation) => {
  const { adult, familyId, id, version } = await restartFamily();
  const { effective_at: effectiveAt } = await readAdultEffectiveTime(adult.personId);
  if (operation === 'recurrence') {
    const prerequisite = await withApplicationClock(effectiveAt.getTime() + 500,
      () => submit(id, adult.token, { reason: 'USER_WITHDREW' }, version));
    expect(prerequisite.status, await prerequisite.text()).toBe(200);
  }
  const updated = await admin.query(
    `UPDATE person_compliance_profiles SET effective_at=clock_timestamp()+interval '1 minute' WHERE person_id=$1`,
    [adult.personId],
  );
  expect(updated.rowCount).toBe(1);
  const { effective_at: futureEffectiveAt, effective } = await readAdultEffectiveTime(adult.personId);
  expect(effective).toBe(false);
  const before = await snapshotProfileClockWrites(familyId, adult.accountId);
  const originalQuery = pg.Client.prototype.query as (...args: unknown[]) => unknown;
  const observed = { reserves: 0, protectedCalls: 0 };
  const spy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const sql = args[0];
    if (typeof sql === 'string') {
      if (sql.includes('INSERT INTO idempotency_keys')) observed.reserves += 1;
      if (sql.includes('SELECT app.commit_caregiver_case_closure') || sql.includes('SELECT app.authorize_case_recurrence')) {
        observed.protectedCalls += 1;
      }
    }
    return originalQuery.apply(this, args);
  });
  try {
    const refused = await withApplicationClock(futureEffectiveAt.getTime() + 500, () => operation === 'close'
      ? submit(id, adult.token, { reason: 'USER_WITHDREW' }, version)
      : recur(id, adult.token, version + 1));
    expect(refused.status).toBe(404);
    expect(await refused.json()).toMatchObject({ code: 'CASE_NOT_FOUND' });
  } finally {
    spy.mockRestore();
  }
  expect(observed).toEqual({ reserves: 0, protectedCalls: 0 });
  expect((await readAdultEffectiveTime(adult.personId)).effective).toBe(false);
  expect(await snapshotProfileClockWrites(familyId, adult.accountId)).toEqual(before);
});

it('cold login from the new case reads only its original case without replaying a write', async () => {
  const code = 'synthetic-cold-u20-' + randomUUID();
  const adult = await login(app, code);
  const family = await createFamily(app, adult.token, randomUUID());
  expect(family.statusCode).toBe(201);
  const original = await createCase(app, adult.token, randomUUID());
  expect(original.statusCode).toBe(201);
  const {id, version} = original.json();
  expect((await submit(id, adult.token, {reason:'USER_WITHDREW'}, version)).status).toBe(200);
  const created = await recur(id, adult.token, version + 1);
  expect(created.status).toBe(201);
  const expectedNewId = (await created.json()).caseId;
  expect((await fetch(origin+'/api/v1/auth/logout', {method:'POST', headers:auth(adult.token)})).status).toBe(204);
  const fresh = await login(app, code);
  expect(fresh.accountId).toBe(adult.accountId);
  const list = await fetch(origin+'/api/v1/cases', {headers:auth(fresh.token)});
  expect(list.status).toBe(200);
  const current = (await list.json()).items.find((item: {primary:boolean})=>item.primary);
  expect(current.id).toBe(expectedNewId);
  const before = await snapshotProfileClockWrites(family.json().id,fresh.accountId);
  const result = await fetch(origin+'/api/v1/cases/'+current.id+'/recurrences?view=SOURCE', {headers:auth(fresh.token)});
  expect(result.status).toBe(200);
  expect(result.headers.get('cache-control')).toBe('no-store');
  expect(await result.json()).toEqual({view:'SOURCE', sourceCaseId:id});
  const history = await fetch(origin+'/api/v1/cases/'+id,{headers:auth(fresh.token)});
  expect(history.status).toBe(200);
  expect(await history.json()).toMatchObject({id,status:'CLOSED'});
  expect((await readSource(current.id,adult.token)).status).toBe(401);
  expect(await snapshotProfileClockWrites(family.json().id,fresh.accountId)).toEqual(before);
});

const readSource = (id:string, token:string, query='?view=SOURCE') =>
  fetch(origin+'/api/v1/cases/'+id+'/recurrences'+query,{headers:auth(token)});
async function expectMasked(response: Response) {
  expect(response.status).toBe(404);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const value = await response.json();
  expect(Object.keys(value).sort()).toEqual(['code','message']);
  expect(value.code).toBe('CASE_NOT_FOUND');
  return value;
}
async function actualPair() {
  const result=await closeSource();
  const created=await recur(result.sourceId,result.adult.token,result.version);
  expect(created.status).toBe(201);
  return {...result,b:(await created.json()).caseId as string};
}

it('reads the direct retained parent only, even when the new case is not primary or has since closed', async()=>{
  const {adult,sourceId,version,b}=await actualPair();
  const second=await recur(sourceId,adult.token,version);
  expect(second.status).toBe(201);
  const other=(await second.json()).caseId;
  expect(other).not.toBe(b);
  expect((await (await fetch(origin+'/api/v1/cases/'+other,{headers:auth(adult.token)})).json()).primary).toBe(false);
  for(const id of [b,other]) expect(await (await readSource(id,adult.token)).json()).toEqual({view:'SOURCE',sourceCaseId:sourceId});
  expect((await submit(b,adult.token,{reason:'USER_WITHDREW'},1)).status).toBe(200);
  const third=await recur(b,adult.token,2);
  expect(third.status).toBe(201);
  const c=(await third.json()).caseId;
  expect(await (await readSource(c,adult.token)).json()).toEqual({view:'SOURCE',sourceCaseId:b});
  expect(await (await readSource(b,adult.token)).json()).toEqual({view:'SOURCE',sourceCaseId:sourceId});
});

it('masks missing, unrelated, foreign and physically removed history identically; invalid selectors are 422', async()=>{
  const {adult,sourceId,b}=await actualPair();
  const unknown=await expectMasked(await readSource(randomUUID(),adult.token));
  expect(await expectMasked(await readSource(sourceId,adult.token))).toEqual(unknown);
  const outsider=await loginWithLabel(app,randomUUID());
  expect((await createFamily(app,outsider.token,randomUUID())).statusCode).toBe(201);
  expect(await expectMasked(await readSource(b,outsider.token))).toEqual(unknown);
  for(const query of ['', '?view=X','?view=SOURCE&view=SOURCE','?view=SOURCE&sourceId='+sourceId]){
    const invalid=await readSource(b,adult.token,query);
    expect(invalid.status).toBe(422);
    expect((await invalid.json()).code).toBe('VALIDATION_ERROR');
  }
  await admin.query('DELETE FROM app.case_recurrence_links WHERE result_case_id=$1',[b]);
  expect(await expectMasked(await readSource(b,adult.token))).toEqual(unknown);
});

it('requires original account and person even if another adult now has genuine CASE_READ on both cases',async()=>{
  const {adult,sourceId,b,familyId}=await actualPair();
  const other=await loginWithLabel(app,randomUUID());
  await admin.query('INSERT INTO family_members(family_id,person_id) VALUES($1,$2)',[familyId,other.personId]);
  await admin.query(`INSERT INTO person_compliance_profiles(person_id,age_band,minor_mode,verified_source)
    VALUES($1,'ADULT',false,'SELF_STATEMENT') ON CONFLICT(person_id) DO UPDATE SET
    age_band='ADULT',minor_mode=false,verified_source='SELF_STATEMENT',effective_at=clock_timestamp()`,[other.personId]);
  await expectMasked(await readSource(b,other.token));
  // Synthetic pre-existing transfer; not a new product path. Assert ordinary
  // GET actually authorizes both cases for the successor before testing 037.
  await admin.query('UPDATE families SET created_by_person_id=$2 WHERE id=$1',[familyId,other.personId]);
  for(const id of [sourceId,b]){
    expect((await fetch(origin+'/api/v1/cases/'+id,{headers:auth(other.token)})).status).toBe(200);
  }
  await expectMasked(await readSource(b,other.token));
  await expectMasked(await readSource(b,adult.token));
});

it('withholds a retained link when the exact closed source proof is no longer retained',async()=>{
  const {adult,sourceId,b}=await actualPair();
  await admin.query('DELETE FROM app.case_caregiver_closures WHERE case_id=$1',[sourceId]);
  // A is still a real readable case, but no longer has retained 083 provenance.
  expect((await fetch(origin+'/api/v1/cases/'+sourceId,{headers:auth(adult.token)})).status).toBe(200);
  await expectMasked(await readSource(b,adult.token));
});

it.each(['profile-revoked','session-expires'] as const)('orders protected source reads behind a committed %s change',async(kind)=>{
  const {adult,b}=await actualPair();
  const locker=new pg.Client({connectionString:process.env['TEST_ADMIN_DATABASE_URL']});
  await locker.connect();
  let request:Promise<Response>|undefined;
  try {
    await locker.query('BEGIN');
    const {rows:[{pid}]}=await locker.query('SELECT pg_backend_pid() AS pid');
    await locker.query('SELECT person_id FROM person_compliance_profiles WHERE person_id=$1 FOR UPDATE',[adult.personId]);
    const endAt=Date.now()+2000;
    const token=kind==='profile-revoked'?adult.token:signToken({accountId:adult.accountId,
      epoch:(await admin.query('SELECT session_epoch FROM accounts WHERE id=$1',[adult.accountId])).rows[0].session_epoch,
      exp:endAt/1000},sessionSecret);
    request=readSource(b,token);
    const pollingDeadline=Date.now()+1500;
    let blocked=false;
    while(Date.now()<pollingDeadline){
      if((await admin.query('SELECT EXISTS(SELECT FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS blocked',[pid])).rows[0].blocked){blocked=true;break;}
      await new Promise(r=>setTimeout(r,12));
    }
    expect(blocked).toBe(true);
    if(kind==='profile-revoked') await locker.query("UPDATE person_compliance_profiles SET effective_at=clock_timestamp()+interval '1 day' WHERE person_id=$1",[adult.personId]);
    else await new Promise(r=>setTimeout(r,Math.max(0,endAt-Date.now()+35)));
    await locker.query('COMMIT');
    if(kind==='profile-revoked') await expectMasked(await request);
    else {const response=await request;expect(response.status).toBe(401);expect((await response.json()).code).toBe('UNAUTHENTICATED');}
  } finally {await locker.query('ROLLBACK');await locker.end();await request;}
});

it('requires the approved exact read purpose, physical transaction, subject, current epoch and live envelope',async()=>{
  const {adult,familyId,b,sourceId}=await actualPair();
  const role=new pg.Pool({connectionString:process.env['DATABASE_URL']});
  const protocol='xiaoshuyin.phase5.case-recurrence-source-read.v1';
  const syntheticId=process.env['CAREGIVER_DRAFT_COMMIT_KEY_ID']!;
  const syntheticKey=Buffer.from(process.env['CAREGIVER_DRAFT_COMMIT_KEY']!,'hex');
  const signer=createHmac('sha256',syntheticKey).update(protocol+':signing-key').digest();
  const epoch=(await admin.query('SELECT session_epoch FROM accounts WHERE id=$1',[adult.accountId])).rows[0].session_epoch;
  const read=(edit:(data: Record<string,unknown>)=>void, invalidTag=false) =>
    withIdentityTransaction(role,{accountId:adult.accountId,purpose:'SELF_IDENTITY'},async tx=>{
      await setFamilyContext(tx,familyId,adult.personId,'FAMILY_MANAGEMENT');
      const {releaseAt,transactionId}=await sampleDatabaseReleaseClock(tx);
      const values:Record<string,unknown>={protocol,operation:'SOURCE',purpose:'FAMILY_MANAGEMENT',
        resultCaseId:b,accountId:adult.accountId,personId:adult.personId,familyId,sessionEpoch:epoch,
        issuedAt:releaseAt.toISOString(),expiresAt:new Date(releaseAt.getTime()+20_000).toISOString(),
        sessionExpiresAt:new Date(releaseAt.getTime()+20_000).toISOString(),transactionId};
      edit(values);
      const payload=canonicalJson(values);
      const signature=invalidTag?Buffer.alloc(32):createHmac('sha256',signer).update(protocol+':'+syntheticId+':'+payload).digest();
      const {rows}=await tx.query('SELECT app.read_own_case_recurrence_source($1,$2,$3) AS source',[syntheticId,payload,signature]);
      return rows[0].source;
    });
  try {
    let previousTx:unknown;
    expect(await read(data=>{previousTx=data.transactionId;})).toBe(sourceId);
    await expect(read(data=>{data.transactionId=previousTx;})).rejects.toMatchObject({code:'42501'});
    await expect(read(data=>{data.purpose='SELF_IDENTITY';})).rejects.toMatchObject({code:'42501'});
    await expect(read(data=>{data.personId=randomUUID();})).rejects.toMatchObject({code:'42501'});
    await expect(read(data=>{data.sessionEpoch=epoch+1;})).rejects.toMatchObject({code:'C3701'});
    await expect(read(data=>{data.issuedAt=new Date(Date.now()-2500).toISOString();data.expiresAt=new Date(Date.now()-1000).toISOString();})).rejects.toMatchObject({code:'42501'});
    await expect(read(()=>{},true)).rejects.toMatchObject({code:'42501'});
  } finally {await role.end();}
});

it('distinguishes genuinely ambiguous current family or signer unavailability from absent historical data',async()=>{
  const {adult,b,familyId}=await actualPair();
  const second=await loginWithLabel(app,randomUUID());
  const f2=await createFamily(app,second.token,randomUUID());
  expect(f2.statusCode).toBe(201);
  const member=await loginWithLabel(app,randomUUID());
  await admin.query('INSERT INTO family_members(family_id,person_id) VALUES($1,$3),($2,$3)',
    [familyId,f2.json().id,member.personId]);
  const ambig=await readSource(b,member.token);
  expect(ambig.status).toBe(409);
  expect((await ambig.json()).code).toBe('CURRENT_FAMILY_AMBIGUOUS');
  const key=process.env['CAREGIVER_DRAFT_COMMIT_KEY'];
  try {
    delete process.env['CAREGIVER_DRAFT_COMMIT_KEY'];
    const unavailable=await readSource(b,adult.token);
    expect(unavailable.status).toBe(503);
    expect((await unavailable.json()).code).toBe('DEPENDENCY_UNAVAILABLE');
  } finally {process.env['CAREGIVER_DRAFT_COMMIT_KEY']=key;}
});
