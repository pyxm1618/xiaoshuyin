import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { runSafetyPrecheck } from '@xiaoshuyin/domain';
import { enterSafetyHold } from '../../apps/server/api/src/safety/enter-safety-hold.js';
import { buildApp } from '../../apps/server/api/src/app.js';
import { auth, createFamily, createMember, loginWithLabel } from '../setup/api.js';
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

async function submit(caseId: string, token: string, body: unknown, version = 1, key = randomUUID()) {
  const execute = pg.Client.prototype.query as (...args: unknown[]) => unknown;
  const profiles: {age: string; source: string; effectiveMinusAppMs: number}[] = [];
  const writes = {slots:0, protected:0};
  const spy = vi.spyOn(pg.Client.prototype,'query').mockImplementation(function(this:pg.Client,...args:unknown[]) {
    const sql=args[0];
    const result=execute.apply(this,args);
    if(typeof sql==='string' && sql.includes('INSERT INTO idempotency_keys')) writes.slots++;
    if(typeof sql==='string' && sql.includes('SELECT app.commit_caregiver_case_closure')) writes.protected++;
    if(typeof sql!=='string' || !sql.includes('FROM person_compliance_profiles WHERE person_id = $1')) return result;
    return Promise.resolve(result).then((value:any)=>{
      const profile=value.rows[0];
      if (profile) profiles.push({age:profile.age_band,source:profile.verified_source,effectiveMinusAppMs:profile.effective_at.getTime()-Date.now()});
      return value;
    });
  });
  try {
    const response=await fetch(`${origin}/api/v1/cases/${caseId}/close`, {
      method:'POST',
      headers:{...auth(token),'Content-Type':'application/json','Idempotency-Key':key,'If-Match':`"case-v${version}"`},
      body:JSON.stringify(body)
    });
    console.log('NATURAL_CLOSE',response.status,JSON.stringify(profiles),JSON.stringify(writes),(await response.clone().json()).code ?? null);
    return response;
  } finally {
    spy.mockRestore();
  }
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
  expect((await submit(source.id, adult.token, { reason: 'USER_WITHDREW' }, source.version)).status).toBe(200);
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
  const [response, concurrentReplay] = await Promise.all([
    recur(source.id, adult.token, version, key), recur(source.id.toUpperCase(), adult.token, version, key),
  ]);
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
