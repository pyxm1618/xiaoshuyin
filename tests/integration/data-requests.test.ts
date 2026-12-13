import { intakeTestConsumer, prepareIntakeFixture, readIntakePublicationRef } from '../support/intake-publication.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { buildApp } from '../../apps/server/api/src/app.js';
import { auth, commandHeaders, createFamily, createMember, login } from '../setup/api.js';
import { createCase } from '../setup/participation.js';
import { createAdminPool, updateHistoricalClosedCase } from '../setup/db.js';

let app: FastifyInstance;
let origin: string;
let admin: pg.Pool;
let intakeFixture: Awaited<ReturnType<typeof prepareIntakeFixture>>;

async function http(method: string, path: string, headers?: Record<string, string>, payload?: unknown) {
  const result = await fetch(new URL(path, origin), {
    method,
    headers: { ...headers, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  const body = result.status === 204 ? undefined : await result.json();
  return { statusCode: result.status, headers: result.headers, json: () => body };
}

// Reuse the canonical #399 journey through the production TCP listener.
const client = { inject(input: { method: string; url: string; headers?: Record<string, string>; payload?: unknown }) {
  return http(input.method, input.url, input.headers, input.payload);
} } as unknown as FastifyInstance;

beforeAll(async () => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/(OPENAI|ANTHROPIC|LLM|RAG|EMBEDDING|MODEL_PROVIDER)/i.test(key)));
  app = await buildApp({ env, intakePublication: intakeTestConsumer(() => intakeFixture) });
  origin = await app.listen({ host: '127.0.0.1', port: 0 });
  admin = createAdminPool();
  const appPool = new pg.Pool({ connectionString: env['DATABASE_URL'] });
  try {
    intakeFixture = await prepareIntakeFixture(app, admin, appPool);
  } finally {
    await appPool.end();
  }
  const migrator = new pg.Client({ connectionString: process.env['MIGRATION_DATABASE_URL'] });
  await migrator.connect();
  try {
    await migrator.query(`SELECT app.publish_compliance_feature_policy(
      'DIGITAL_USE_ASSESSMENT_RUNTIME','v1',NULL,1,'NOT_APPLICABLE','BASELINE',
      'BASELINE','BASELINE','BASELINE','Slice 38 #399 fixture',
      'evidence://slice38/first-answer',now() - interval '1 minute','migration:slice38'
    ) WHERE NOT EXISTS (
      SELECT 1 FROM public.compliance_feature_policies WHERE feature_code = 'DIGITAL_USE_ASSESSMENT_RUNTIME'
    )`);
  } finally {
    await migrator.end();
  }
});

afterAll(async () => {
  await app?.close();
  await admin?.end();
});

async function firstAnswerFixture() {
  const code = `s38-${randomUUID()}`;
  const parent = await login(client, code);
  const family = await createFamily(client, parent.token, 'Slice 38');
  expect(family.statusCode).toBe(201);
  const child = await createMember(client, parent.token, family.json().id, 'Target', {
    ageBand: 'MINOR_14_17', ageBandSource: 'OTHER_MEMBER_RELAY',
  });
  expect(child.statusCode).toBe(201);
  const targetPersonId = child.json().personId;
  const kase = await createCase(client, parent.token, 'Slice 38');
  expect(kase.statusCode).toBe(201);
  const caseId = kase.json().id;
  const casePath = `/api/v1/cases/${caseId}`;
  const initial = await http('POST', `${casePath}/messages`, commandHeaders(parent.token, 's38-initial'),
    { content: 'Concern about digital use.' });
  expect(initial.statusCode).toBe(201);
  const start = await http('POST', `${casePath}/assessments`, commandHeaders(parent.token, 's38-start'),
    { expectedCaseVersion: kase.json().version, targetPersonId });
  expect(start.statusCode).toBe(200);
  let scene = start.json();
  const respond = async (nodeCode: string, response: Record<string, unknown>) => {
    const node = scene.nodes.find((entry: { nodeCode: string }) => entry.nodeCode === nodeCode);
    const result = await http('POST', `${casePath}/scene/nodes/${nodeCode}/responses`,
      commandHeaders(parent.token, 's38-node'), {
        targetPersonId, expectedCaseVersion: scene.caseVersion, expectedNodeRevision: node.revision, response,
        ...await readIntakePublicationRef(client, parent.token, caseId, nodeCode),
      });
    expect(result.statusCode).toBe(200);
    scene = result.json();
  };
  await respond('A1001', {
    devices: ['PHONE'],
    purposeDurations: {
      learningResearchHomework: { state: 'KNOWN', minutesPerDay: 30, certainty: 'ESTIMATE' },
      necessaryContact: { state: 'KNOWN', minutesPerDay: 15, certainty: 'EXACT' },
      entertainmentGamingVideoSocialNonLearning: { state: 'KNOWN', minutesPerDay: 90, certainty: 'ESTIMATE' },
    },
    functionalImpact: {
      sleep: { state: 'KNOWN', impacted: false },
      studyOrNecessaryAffairs: { state: 'KNOWN', impacted: false },
      realWorldActivityDisplacement: { state: 'KNOWN', impacted: false },
    },
  });
  await respond('01002', { state: 'KNOWN', selections: ['A'] });
  await respond('01003', { state: 'KNOWN', selection: 'A' });
  expect(scene.currentNode.nodeCode).toBe('A2001');
  const saveA2001Answer = async () => {
    const node = await http('GET', `${casePath}/scene/nodes/A2001`, auth(parent.token));
    expect(node.statusCode).toBe(200);
    const answer = await http('POST', `${casePath}/messages`, commandHeaders(parent.token, 's38-first-answer'), {
      mode: 'DIALOGUE', content: 'I need time to consider.', firstAnswerChallenge: node.json().content.firstAnswerChallenge,
    });
    expect(answer.statusCode).toBe(201);
    expect(answer.json()).toMatchObject({ message_id: expect.any(String), persisted: true, state: 'FAILED' });
    return answer.json().message_id as string;
  };
  const messageId = await saveA2001Answer();
  const saveAfterReentry = async () => {
    await respond('01003', { state: 'KNOWN', selection: 'F' });
    await respond('01003', { state: 'KNOWN', selection: 'A' });
    return saveA2001Answer();
  };
  return { code, parent, caseId, familyId: family.json().id, messageId, targetPersonId, saveAfterReentry };
}

it('accepts a persisted A2001 answer and reads the exact PENDING receipt from a new session without old identifiers', async () => {
  const { parent, caseId, familyId, messageId, code } = await firstAnswerFixture();
  const source = () => admin.query('SELECT * FROM dialogue_messages WHERE id = $1', [messageId]).then(result => result.rows);
  const before = await source();
  expect(before).toHaveLength(1);
  const request = { type: 'DELETE', scope: { kind: 'OWN_DIALOGUE_MESSAGE', caseId, messageId } };
  const accepted = await http('POST', '/api/v1/data-requests', commandHeaders(parent.token, 's38-receipt'), request);
  expect(accepted.statusCode).toBe(201);
  const receipt = accepted.json();
  expect(receipt).toEqual({
    id: expect.any(String), type: 'DELETE', scopeKind: 'OWN_DIALOGUE_MESSAGE',
    submittedAt: expect.any(String), statusAtSubmission: 'PENDING',
  });
  expect(accepted.headers.get('cache-control')).toBe('private, no-store');
  await http('POST', '/api/v1/auth/logout', auth(parent.token));
  const nextSession = await login(client, code);
  expect(nextSession.token !== parent.token).toBe(true);
  const me = await http('GET', '/api/v1/me', auth(nextSession.token));
  expect(me.statusCode).toBe(200);
  expect(Object.keys(me.json()).sort()).toEqual(['account', 'person']);
  const index = await http('GET', '/api/v1/me?view=DATA_REQUEST_RECEIPTS', auth(nextSession.token));
  expect(index.statusCode).toBe(200);
  const found = index.json().dataRequestReceipts;
  expect(found).toEqual({ items: [{
    id: receipt.id, type: 'DELETE', scopeKind: 'OWN_DIALOGUE_MESSAGE', submittedAt: receipt.submittedAt,
  }], nextCursor: null });
  const detail = await http('GET', `/api/v1/data-requests/${found.items[0].id}`, auth(nextSession.token));
  expect(detail.statusCode).toBe(200);
  expect(detail.json()).toEqual({ ...found.items[0], status: 'PENDING' });
  const persisted = await admin.query(`SELECT id, family_id, case_id, message_id, status
    FROM data_requests WHERE requester_account_id = $1`, [parent.accountId]);
  expect(persisted.rows).toEqual([{ id: receipt.id, family_id: familyId, case_id: caseId, message_id: messageId, status: 'PENDING' }]);
  const audit = await admin.query(`SELECT family_id, actor_account_id, resource_type, resource_id, metadata
    FROM business_audit_events WHERE event_type = 'DATA_REQUEST_SUBMITTED' AND resource_id = $1`, [receipt.id]);
  expect(audit.rows).toEqual([{ family_id: familyId, actor_account_id: parent.accountId,
    resource_type: 'DATA_REQUEST', resource_id: receipt.id, metadata: {} }]);
  expect(await source()).toEqual(before);
});

const listPath = '/api/v1/me?view=DATA_REQUEST_RECEIPTS';
const receiptPath = (id: string) => `/api/v1/data-requests/${id}`;
const request = (caseId: string, messageId: string) => ({ type: 'DELETE', scope: { kind: 'OWN_DIALOGUE_MESSAGE', caseId, messageId } });
const submit = (token: string, body: unknown, key = randomUUID()) =>
  http('POST', '/api/v1/data-requests', { ...auth(token), 'idempotency-key': key }, body);

it('converges simultaneous retries and independent keys and validates scope before replay or conflict', async () => {
  const { parent, caseId, familyId, messageId } = await firstAnswerFixture();
  const original = request(caseId, messageId);
  const key = randomUUID();
  const concurrent = await Promise.all([
    submit(parent.token, original, key), submit(parent.token, original, key), submit(parent.token, original),
  ]);
  const [first, replay, differentKey] = concurrent;
  expect(first.statusCode).toBe(replay.statusCode);
  expect([first.statusCode, differentKey.statusCode].sort()).toEqual([200, 201]);
  const receipt = first.json();
  for (const response of concurrent) expect(response.json()).toEqual(receipt);
  const sameKeyMissing = await submit(parent.token, request(caseId, randomUUID()), key);
  expect(sameKeyMissing.statusCode).toBe(404);
  expect(sameKeyMissing.json().code).toBe('DATA_REQUEST_SCOPE_NOT_FOUND');
  const another = await admin.query('SELECT id FROM dialogue_messages WHERE case_id = $1 AND id <> $2', [caseId, messageId]);
  expect(another.rows).toHaveLength(1);
  const nextScope = request(caseId, another.rows[0].id);
  const conflict = await submit(parent.token, nextScope, key);
  expect(conflict.statusCode).toBe(409);
  expect(conflict.json().code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');
  const distinct = await submit(parent.token, nextScope);
  expect(distinct.statusCode).toBe(201);
  const index = (await http('GET', listPath, auth(parent.token))).json().dataRequestReceipts;
  expect(index.items.map((item: { id: string }) => item.id)).toEqual([distinct.json().id, receipt.id]);
  for (const item of index.items) expect((await http('GET', receiptPath(item.id), auth(parent.token))).statusCode).toBe(200);
  const { rows } = await admin.query(`SELECT
    (SELECT count(*)::int FROM data_requests WHERE requester_account_id = $1) AS requests,
    (SELECT count(*)::int FROM business_audit_events WHERE family_id = $2
      AND event_type = 'DATA_REQUEST_SUBMITTED') AS audits,
    (SELECT count(*)::int FROM idempotency_keys WHERE actor_account_id = $1 AND command_type = 'DATA_REQUEST_CREATE_SELF') AS receipts`,
    [parent.accountId, familyId]);
  expect(rows).toEqual([{ requests: 2, audits: 2, receipts: 3 }]);
});

it('keeps ordinary query behavior and hides other requests, even from a same-family adult', async () => {
  const { parent, caseId, familyId, messageId } = await firstAnswerFixture();
  const accepted = await submit(parent.token, request(caseId, messageId));
  expect(accepted.statusCode).toBe(201);
  const stranger = await login(client, randomUUID());
  const unauthenticated = await http('GET', listPath);
  expect(unauthenticated.statusCode).toBe(401);
  expect(unauthenticated.headers.get('cache-control')).toBe('private, no-store');
  expect((await http('GET', listPath, auth(stranger.token))).statusCode).toBe(403);
  expect((await submit(stranger.token, request(caseId, messageId))).statusCode).toBe(403);
  const household = await createFamily(client, stranger.token, 'Independent adult');
  expect(household.statusCode).toBe(201);
  // Make the second adult a member without assigning the first adult's material.
  await admin.query('INSERT INTO family_members(family_id, person_id) VALUES ($1, $2)', [familyId, stranger.personId]);
  const empty = await http('GET', listPath, auth(stranger.token));
  expect(empty.statusCode).toBe(200);
  expect(empty.json().dataRequestReceipts).toEqual({ items: [], nextCursor: null });
  const hidden = await http('GET', receiptPath(accepted.json().id), auth(stranger.token));
  const missing = await http('GET', receiptPath(randomUUID()), auth(stranger.token));
  expect(hidden.statusCode).toBe(404);
  expect(hidden.json()).toEqual(missing.json());
  const mismatch = await submit(parent.token, request(randomUUID(), messageId));
  expect(mismatch.statusCode).toBe(404);
  const runOnly = await admin.query('SELECT id FROM ai_runs WHERE case_id = $1', [caseId]);
  expect(runOnly.rows).not.toHaveLength(0);
  expect((await submit(parent.token, request(caseId, runOnly.rows[0].id))).statusCode).toBe(404);
  for (const query of [
    'view=OTHER', 'view=DATA_REQUEST_RECEIPTS&extra=1', 'cursor=orphan', 'view=DATA_REQUEST_RECEIPTS&cursor=invalid',
    'view=DATA_REQUEST_RECEIPTS&view=DATA_REQUEST_RECEIPTS',
  ]) {
    const malformed = await http('GET', `/api/v1/me?${query}`, auth(parent.token));
    expect(malformed.statusCode).toBe(422);
    expect(malformed.headers.get('cache-control')).toBe('private, no-store');
  }
  const defaultMe = await http('GET', '/api/v1/me', auth(parent.token));
  const ignored = await http('GET', '/api/v1/me?legacy=ignored', auth(parent.token));
  expect(ignored.json()).toEqual(defaultMe.json());
  expect(ignored.headers.get('cache-control')).toBe(defaultMe.headers.get('cache-control'));
  const strict = await submit(parent.token, { ...request(caseId, messageId), text: 'extra' });
  expect(strict.statusCode).toBe(422);
  expect(strict.headers.get('cache-control')).toBe('private, no-store');
});

it('preserves existing rights receipts across Case state and access changes but rejects revoked sessions and ineligible profiles', async () => {
  const { code, parent, caseId, familyId, messageId, targetPersonId } = await firstAnswerFixture();
  const body = request(caseId, messageId);
  const key = randomUUID();
  const accepted = await submit(parent.token, body, key);
  expect(accepted.statusCode).toBe(201);
  const path = receiptPath(accepted.json().id);
  const casePath = `/api/v1/cases/${caseId}`;
  await admin.query("UPDATE cases SET status = 'SAFETY_HOLD' WHERE id = $1", [caseId]);
  expect((await http('GET', path, auth(parent.token))).statusCode).toBe(200);
  await updateHistoricalClosedCase(admin, "UPDATE cases SET status = 'CLOSED', is_primary = false WHERE id = $1", [caseId]);
  expect((await http('GET', path, auth(parent.token))).statusCode).toBe(200);
  // Change the authoritative Case management fact while keeping the exact raw source and member history.
  await admin.query('UPDATE families SET created_by_person_id = $2 WHERE id = $1', [familyId, targetPersonId]);
  expect((await http('GET', casePath, auth(parent.token))).statusCode).toBe(404);
  expect((await submit(parent.token, body, key)).statusCode).toBe(404);
  expect((await submit(parent.token, body)).statusCode).toBe(404);
  expect((await http('GET', path, auth(parent.token))).json().status).toBe('PENDING');
  expect((await http('GET', listPath, auth(parent.token))).json().dataRequestReceipts.items).toHaveLength(1);

  const logout = await http('POST', '/api/v1/auth/logout', auth(parent.token));
  expect(logout.statusCode).toBe(204);
  expect((await http('GET', path, auth(parent.token))).statusCode).toBe(401);
  const current = await login(client, code);
  expect((await http('GET', path, auth(current.token))).statusCode).toBe(200);
  await admin.query("UPDATE person_compliance_profiles SET effective_at = clock_timestamp() + interval '1 day' WHERE person_id = $1",
    [current.personId]);
  expect((await http('GET', path, auth(current.token))).statusCode).toBe(403);
  expect((await http('GET', listPath, auth(current.token))).statusCode).toBe(403);
  const ordinary = await http('GET', '/api/v1/me', auth(current.token));
  expect(ordinary.statusCode).toBe(200);
  await admin.query("UPDATE accounts SET status = 'DISABLED' WHERE id = $1", [current.accountId]);
  expect((await http('GET', path, auth(current.token))).statusCode).toBe(401);
});

it('rolls back the request, protected audit and key together when settlement fails, and permits a valid retry', async () => {
  const { parent, caseId, familyId, messageId } = await firstAnswerFixture();
  const key = randomUUID();
  const body = request(caseId, messageId);
  await admin.query(`CREATE FUNCTION public.s38_test_abort_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'SLICE38_TEST_EXPECTED_SETTLEMENT_FAILURE'; END; $$;
    CREATE TRIGGER s38_test_abort_settlement BEFORE UPDATE ON public.idempotency_keys
    FOR EACH ROW WHEN (NEW.command_type = 'DATA_REQUEST_CREATE_SELF')
    EXECUTE FUNCTION public.s38_test_abort_settlement()`);
  try {
    const failed = await submit(parent.token, body, key);
    expect(failed.statusCode).toBe(500);
    expect(failed.json()).toEqual({ code: 'INTERNAL_ERROR', message: 'An internal error occurred' });
    expect(failed.headers.get('cache-control')).toBe('private, no-store');
    const settled = await admin.query(`SELECT
      (SELECT count(*)::int FROM data_requests WHERE requester_account_id = $1) AS requests,
      (SELECT count(*)::int FROM business_audit_events WHERE event_type = 'DATA_REQUEST_SUBMITTED' AND family_id = $2) AS audit,
      (SELECT count(*)::int FROM idempotency_keys WHERE command_type = 'DATA_REQUEST_CREATE_SELF' AND actor_account_id = $1) AS receipts`,
    [parent.accountId, familyId]);
    expect(settled.rows).toEqual([{ requests: 0, audit: 0, receipts: 0 }]);
  } finally {
    await admin.query('DROP TRIGGER s38_test_abort_settlement ON public.idempotency_keys; DROP FUNCTION public.s38_test_abort_settlement()');
  }
  expect((await submit(parent.token, body, key)).statusCode).toBe(201);
});

it('uses an accurate account-scoped pagination cursor and never queries receipts on default identity reads', async () => {
  const { parent, caseId, familyId } = await firstAnswerFixture();
  // Seed distinct synthetic source records; every request below uses real HTTP and DB settlement.
  const messages = await admin.query(`INSERT INTO dialogue_messages (family_id, case_id, actor_account_id, source_person_id, content)
    SELECT $1, $2, $3, $4, 'Synthetic pagination source' FROM generate_series(1, 51)
    RETURNING id`, [familyId, caseId, parent.accountId, parent.personId]);
  for (const source of messages.rows) expect((await submit(parent.token, request(caseId, source.id))).statusCode).toBe(201);
  const first = await http('GET', listPath, auth(parent.token));
  expect(first.statusCode).toBe(200);
  const page = first.json().dataRequestReceipts;
  expect(page.items).toHaveLength(50);
  expect(typeof page.nextCursor).toBe('string');
  // Zod accepts ISO year zero, which PostgreSQL does not accept as a timestamp.
  const invalidCursor = Buffer.from(`0000-01-01T00:00:00.000000Z/${page.items[0].id}`).toString('base64url');
  const businessFacts = async () => (await admin.query(`SELECT
    (SELECT count(*)::int FROM data_requests WHERE requester_account_id = $1) AS requests,
    (SELECT count(*)::int FROM business_audit_events WHERE actor_account_id = $1
      AND event_type = 'DATA_REQUEST_SUBMITTED') AS audits,
    (SELECT count(*)::int FROM idempotency_keys WHERE actor_account_id = $1
      AND command_type = 'DATA_REQUEST_CREATE_SELF') AS receipts`, [parent.accountId])).rows;
  const beforeInvalid = await businessFacts();
  const invalid = await http('GET', `${listPath}&cursor=${invalidCursor}`, auth(parent.token));
  expect(invalid.statusCode).toBe(422);
  expect(invalid.json()).toEqual({ code: 'VALIDATION_ERROR', message: 'VALIDATION_ERROR' });
  expect(invalid.headers.get('cache-control')).toBe('private, no-store');
  expect(await businessFacts()).toEqual(beforeInvalid);
  const nextPath = `${listPath}&cursor=${encodeURIComponent(page.nextCursor)}`;
  const next = (await http('GET', nextPath, auth(parent.token))).json().dataRequestReceipts;
  expect(next.items).toHaveLength(1);
  expect(next.nextCursor).toBeNull();
  const ordered = await admin.query(`SELECT id FROM data_requests WHERE requester_account_id = $1
    ORDER BY submitted_at DESC, id DESC`, [parent.accountId]);
  expect([...page.items, ...next.items].map((item: { id: string }) => item.id)).toEqual(ordered.rows.map(row => row.id));
  const other = await login(client, randomUUID());
  expect((await createFamily(client, other.token, 'Empty index')).statusCode).toBe(201);
  expect((await http('GET', nextPath, auth(other.token))).json().dataRequestReceipts).toEqual({ items: [], nextCursor: null });

  const { rows: [acl] } = await admin.query(`SELECT has_table_privilege('xiaoshuyin_app','public.data_requests','SELECT') AS table_select`);
  const grant = acl.table_select ? 'SELECT' : 'SELECT (id)';
  await admin.query(`REVOKE ${grant} ON public.data_requests FROM xiaoshuyin_app`);
  try {
    expect((await http('GET', '/api/v1/me', auth(parent.token))).statusCode).toBe(200);
    expect((await http('GET', listPath, auth(parent.token))).statusCode).toBe(500);
  } finally {
    await admin.query(`GRANT ${grant} ON public.data_requests TO xiaoshuyin_app`);
  }
});

it('enforces receipt isolation and purpose boundaries in PostgreSQL without application query filters', async () => {
  const { parent, caseId, familyId, messageId, targetPersonId } = await firstAnswerFixture();
  const accepted = await submit(parent.token, request(caseId, messageId));
  expect(accepted.statusCode).toBe(201);
  const other = await login(client, randomUUID());
  expect((await createFamily(client, other.token, 'Other adult')).statusCode).toBe(201);
  const executor = new pg.Client({ connectionString: process.env['DATABASE_URL'] });
  await executor.connect();
  try {
    await executor.query('BEGIN');
    await executor.query("SELECT app.set_identity_context($1, 'DATA_RIGHTS_SELF_READ')", [parent.accountId]);
    expect((await executor.query('SELECT id FROM public.data_requests')).rows).toEqual([{ id: accepted.json().id }]);
    await executor.query('ROLLBACK');

    await executor.query('BEGIN');
    await executor.query("SELECT app.set_identity_context($1, 'DATA_RIGHTS_SELF_READ')", [other.accountId]);
    expect((await executor.query('SELECT id FROM public.data_requests')).rows).toEqual([]);
    await executor.query('ROLLBACK');

    await executor.query('BEGIN');
    await executor.query("SELECT app.set_identity_context($1, 'SELF_IDENTITY')", [parent.accountId]);
    await executor.query("SELECT app.set_family_context($1,$2,'FAMILY_MANAGEMENT')", [familyId, parent.personId]);
    expect((await executor.query('SELECT id FROM public.data_requests')).rows).toEqual([]);
    expect((await executor.query("SELECT id FROM public.business_audit_events WHERE event_type = 'DATA_REQUEST_SUBMITTED'")).rows).toEqual([]);
    expect((await executor.query("SELECT id FROM public.idempotency_keys WHERE command_type = 'DATA_REQUEST_CREATE_SELF'")).rows).toEqual([]);
    await executor.query('ROLLBACK');

    await admin.query('UPDATE families SET created_by_person_id = $2 WHERE id = $1', [familyId, targetPersonId]);
    await executor.query('BEGIN');
    await executor.query("SELECT app.set_identity_context($1, 'SELF_IDENTITY')", [parent.accountId]);
    await expect(executor.query('SELECT app.set_data_request_submit_context($1,$2,$3,$4)',
      [familyId, parent.personId, caseId, messageId])).rejects.toMatchObject({ code: '42501' });
    await executor.query('ROLLBACK');
  } finally {
    await executor.end();
  }
});

it('discloses whole UTC-second groups, including historic visits, before the 50-group cutoff', async () => {
  const { parent, code, familyId, caseId, messageId, targetPersonId, saveAfterReentry } = await firstAnswerFixture();
  const second = await saveAfterReentry();
  const boundary = '2026-01-01T00:01:00Z';
  await admin.query(`UPDATE dialogue_messages SET recorded_at = CASE WHEN id=$1
    THEN $3::timestamptz + interval '100 milliseconds' ELSE $3::timestamptz + interval '900 milliseconds' END
    WHERE id IN ($1,$2)`, [messageId, second, boundary]);
  const { rows: [proof] } = await admin.query(`SELECT node_id, question_version, case_version FROM a2001_first_answer_links
    WHERE message_id=$1`, [messageId]);
  // The two tied boundary records above were both written through the real
  // #399 endpoint. Additional rows exercise pagination and invalid evidence.
  await admin.query(`WITH seeded AS (
    INSERT INTO dialogue_messages(family_id,case_id,actor_account_id,source_person_id,content,recorded_at)
    SELECT $1::uuid,$2::uuid,$3::uuid,$4::uuid,'synthetic source pagination fixture', $8::timestamptz + make_interval(secs => n)
    FROM generate_series(-1,49) n WHERE n <> 0
    UNION ALL SELECT $1,$2,$3,$4,'synthetic source without valid time','infinity'::timestamptz
    RETURNING id
  )
  INSERT INTO a2001_first_answer_links(node_id,visit_id,caregiver_person_id,family_id,case_id,case_version,question_version,message_id)
    SELECT $5,uuidv7(),$4,$1,$2,$6,$7,id FROM seeded`,
    [familyId, caseId, parent.accountId, parent.personId, proof.node_id, proof.case_version, proof.question_version, boundary]);
  const stranger = await login(client, randomUUID());
  await admin.query(`WITH wrong_actor AS (
    INSERT INTO dialogue_messages(family_id,case_id,actor_account_id,source_person_id,content,recorded_at)
    VALUES ($1,$2,$3,$4,'synthetic mismatched account', $8::timestamptz + interval '1 second')
    RETURNING id
  )
  INSERT INTO a2001_first_answer_links(node_id,visit_id,caregiver_person_id,family_id,case_id,case_version,question_version,message_id)
    SELECT $5,uuidv7(),$4,$1,$2,$6,$7,id FROM wrong_actor`,
    [familyId, caseId, stranger.accountId, parent.personId, proof.node_id, proof.case_version, proof.question_version, boundary]);
  const snapshot = async () => (await admin.query(`SELECT
    (SELECT md5(to_jsonb(c)::text) FROM cases c WHERE id=$1) AS cases,
    (SELECT md5(jsonb_agg(m ORDER BY m.id)::text) FROM dialogue_messages m WHERE case_id=$1) AS messages,
    (SELECT md5(jsonb_agg(n ORDER BY n.id)::text) FROM scene_node_states n WHERE case_id=$1) AS scene,
    (SELECT count(*) FROM a2001_first_answer_links WHERE case_id=$1) AS links,
    (SELECT md5(jsonb_agg(r ORDER BY r.id)::text) FROM ai_runs r WHERE case_id=$1) AS runs,
    (SELECT count(*) FROM business_audit_events WHERE family_id=$2) AS audit,
    (SELECT count(*) FROM data_requests WHERE case_id=$1) AS requests,
    (SELECT count(*) FROM idempotency_keys WHERE actor_account_id=$3) AS receipts`,
    [caseId, familyId, parent.accountId])).rows;
  expect((await http('POST', '/api/v1/auth/logout', auth(parent.token))).statusCode).toBe(204);
  const current = await login(client, code);
  const path = `/api/v1/me?view=DATA_REQUEST_A2001_SOURCE_CHOICES&caseId=${caseId}`;
  const before = await snapshot();
  const first = await http('GET', path, auth(current.token));
  expect(first.statusCode).toBe(200);
  const page = first.json().dataRequestSourceChoices;
  expect(page.items).toHaveLength(50);
  expect(page.items.slice(0, 49).every((item: {state: string}) => item.state === 'SELECTABLE')).toBe(true);
  expect(page.items[49]).toEqual({ state: 'UNIDENTIFIABLE', kind: 'A2001_FIRST_ANSWER', recordedAt: boundary });
  expect(page.nextCursor).toBe(boundary);
  expect(page.hasUnavailableSource).toBe(true);
  expect(JSON.stringify(first.json())).not.toContain(messageId);
  expect(JSON.stringify(first.json())).not.toContain(second);
  const next = await http('GET', `${path}&cursor=${encodeURIComponent(page.nextCursor)}`, auth(current.token));
  const last = next.json().dataRequestSourceChoices;
  expect(last.items).toHaveLength(1);
  expect(last.items[0]).toMatchObject({ state: 'SELECTABLE', recordedAt: '2026-01-01T00:00:59Z' });
  expect(last.nextCursor).toBeNull();
  expect((await http('GET', path, auth(parent.token))).statusCode).toBe(401);
  expect((await http('GET', `${path}&cursor=0000-01-01T00%3A00%3A00Z`, auth(current.token))).statusCode).toBe(422);
  expect((await http('GET', `${path}&extra=bad`, auth(current.token))).statusCode).toBe(422);
  expect((await http('GET', path, auth(stranger.token))).statusCode).toBe(403);
  expect(await snapshot()).toEqual(before);
  await admin.query('UPDATE families SET created_by_person_id=$2 WHERE id=$1', [familyId, targetPersonId]);
  const unavailable = await http('GET', path, auth(current.token));
  expect(unavailable.statusCode).toBe(404);
  expect((await submit(current.token, request(caseId, last.items[0].messageId))).statusCode).toBe(404);
});

it('recovers a real historical A2001 source after logout without carrying any old message reference', async () => {
  const { parent, code, caseId, messageId } = await firstAnswerFixture();
  const path = `/api/v1/me?view=DATA_REQUEST_A2001_SOURCE_CHOICES&caseId=${caseId}`;
  expect((await http('POST', '/api/v1/auth/logout', auth(parent.token))).statusCode).toBe(204);
  const current = await login(client, code);
  const choices = await http('GET', path, auth(current.token));
  expect(choices.statusCode).toBe(200);
  expect(choices.headers.get('cache-control')).toBe('private, no-store');
  const { rows } = await admin.query('SELECT recorded_at FROM dialogue_messages WHERE id=$1', [messageId]);
  const recordedAt = `${rows[0].recorded_at.toISOString().slice(0, 19)}Z`;
  expect(choices.json().dataRequestSourceChoices).toEqual({
    items: [{ state: 'SELECTABLE', kind: 'A2001_FIRST_ANSWER', recordedAt, messageId }],
    hasUnavailableSource: false, nextCursor: null,
  });
  const otherCase = await createCase(client, current.token, 'Case without A2001');
  expect(otherCase.statusCode).toBe(201);
  const empty = await http('GET', `/api/v1/me?view=DATA_REQUEST_A2001_SOURCE_CHOICES&caseId=${otherCase.json().id}`, auth(current.token));
  expect(empty.statusCode).toBe(200);
  expect(empty.json().dataRequestSourceChoices).toEqual({ items: [], hasUnavailableSource: false, nextCursor: null });
  const [selected] = choices.json().dataRequestSourceChoices.items;
  const accepted = await submit(current.token, request(caseId, selected.messageId));
  expect(accepted.statusCode).toBe(201);
  expect(accepted.json().statusAtSubmission).toBe('PENDING');
});
