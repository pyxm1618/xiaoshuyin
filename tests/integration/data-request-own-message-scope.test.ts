import { presentVerifiedProcessingPage } from '../../apps/server/api/src/services/data-requests.js';
import { withIdentityTransaction } from '../../apps/server/api/src/db/tx.js';
import { caseIdempotencyKeyBytes, hashPayload } from '../../packages/domain/src/index.js';
import { signToken, verifyToken } from '../../apps/server/api/src/auth/session-token.js';
import { createGoalResponsibilityTestDatabase } from '../setup/goal-responsibility-database.js';
import { readCurrentA2001FirstAnswerMetadata } from '../../apps/server/api/src/services/digital-use-assessment.js';
import { intakeTestConsumer, prepareIntakeFixture, readIntakePublicationRef } from '../support/intake-publication.js';
import { request as tcpRequest } from 'node:http';
import { Writable } from 'node:stream';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { buildApp } from '../../apps/server/api/src/app.js';
import { auth, commandHeaders, createFamily, createMember, login } from '../setup/api.js';
import { createCase } from '../setup/participation.js';
import { createAdminPool } from '../setup/db.js';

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

// Test-only boundary: real DB changes *after* handler read, before onSend.
let beforeProcessingRelease: (() => Promise<void>) | undefined;
let beforeVerifyRelease: (() => Promise<void>) | undefined;
const logNeedles = new Set<string>();
let observedLogLeak = false;
let closeDatabase: (() => Promise<void>) | undefined;
beforeAll(async () => {
  closeDatabase = await createGoalResponsibilityTestDatabase();
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/(OPENAI|ANTHROPIC|LLM|RAG|EMBEDDING|MODEL_PROVIDER)/i.test(key)));
  admin = createAdminPool();
  const key = randomBytes(32);
  env['CAREGIVER_DRAFT_COMMIT_KEY_ID'] = `scope-${randomUUID()}`;
  env['CAREGIVER_DRAFT_COMMIT_KEY'] = key.toString('hex');
  vi.stubEnv('CAREGIVER_DRAFT_COMMIT_KEY_ID', env['CAREGIVER_DRAFT_COMMIT_KEY_ID']);
  vi.stubEnv('CAREGIVER_DRAFT_COMMIT_KEY', env['CAREGIVER_DRAFT_COMMIT_KEY']);
  await admin.query('INSERT INTO app.caregiver_draft_commit_keys(key_id, secret) VALUES ($1,$2)',
    [env['CAREGIVER_DRAFT_COMMIT_KEY_ID'], key]);
  app = await buildApp({ env: { ...env, LOG_LEVEL: 'info' },
    loggerStream: new Writable({ write(chunk, _encoding, done) {
      if ([...logNeedles].some(value => chunk.toString().includes(value))) observedLogLeak = true;
      done();
    } }),
    onRoute(route) {
      if (route.method === 'GET' && route.url === '/api/v1/staff/cases/:caseId/data-requests') {
        route.preSerialization = async (_req: unknown,_reply: unknown,payload: unknown) => {
          const action=beforeProcessingRelease; beforeProcessingRelease=undefined;
          if (action) await action();
          return payload;
        };
      }
      if (route.method === 'GET' && route.url.endsWith('/data-requests/:requestId/verify-scope')) {
        route.preSerialization = async (_req: unknown, _reply: unknown, payload: unknown) => {
          const action = beforeVerifyRelease; beforeVerifyRelease = undefined;
          if (action) await action();
          return payload;
        };
      }
    }, intakePublication: intakeTestConsumer(() => intakeFixture) });
  origin = await app.listen({ host: '127.0.0.1', port: 0 });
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
  vi.unstubAllEnvs();
  await app?.close();
  await admin?.end();
  await closeDatabase?.();
});

async function closeAndRecur(token: string, caseId: string, version: number, count: number) {
  const send = (action: string, expected: number, payload: object) =>
    http('POST', `/api/v1/cases/${caseId}/${action}`, {
      ...commandHeaders(token, action), 'If-Match': `"case-v${expected}"`,
    }, payload);
  expect((await send('close', version, { reason: 'USER_WITHDREW' })).statusCode).toBe(200);
  const results = [];
  for (let i = 0; i < count; i++) {
    const result = await send('recurrences', version + 1, { intent: 'CREATE_RECURRENCE' });
    expect(result.statusCode).toBe(201);
    results.push(result.json());
  }
  return results;
}

async function firstAnswerFixture(recurrent = false) {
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
  const caseId = recurrent
    ? (await closeAndRecur(parent.token, kase.json().id, kase.json().version, 1))[0].caseId
    : kase.json().id;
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
    const headers = commandHeaders(parent.token, 's38-first-answer');
    const body = {
      mode: 'DIALOGUE', content: 'I need time to consider.', firstAnswerChallenge: node.json().content.firstAnswerChallenge,
    };
    const replay = () => http('POST', `${casePath}/messages`, headers, body);
    const answer = await replay();
    expect(answer.statusCode).toBe(201);
    expect(answer.json()).toMatchObject({ message_id: expect.any(String), persisted: true, state: 'FAILED' });
    return { messageId: answer.json().message_id as string, runId: answer.json().run_id as string, replay };
  };
  const answer = await saveA2001Answer();
  if (recurrent) await closeAndRecur(parent.token, caseId, scene.caseVersion, 2);
  return { code, parent, caseId, familyId: family.json().id, ...answer };
}

async function claimFirstAnswer(recurrent: boolean, expiring?: "CASE" | "GLOBAL") {
  const { code, parent, caseId, familyId, messageId } = await firstAnswerFixture(recurrent);
  const operator = await login(client, randomUUID());
  const staffCode = randomUUID();
  const staff = await login(client, staffCode);
  const submission = { type: 'DELETE', scope: { kind: 'OWN_DIALOGUE_MESSAGE', caseId, messageId } };
  const createHeaders = commandHeaders(parent.token, 'scope-intake');
  const accepted = await http('POST', '/api/v1/data-requests', createHeaders, submission);
  expect(accepted.statusCode).toBe(201);
  const requestId = accepted.json().id;
  await admin.query(`INSERT INTO staff_assignments
    (account_id,person_id,capability,scope_type,granted_by_account_id,valid_from)
    VALUES ($1,$2,'SERVICE_CONTROL','GLOBAL',$1,clock_timestamp() - interval '1 minute')`,
    [operator.accountId, operator.personId]);
  const grant = (body: object) => http('POST', '/api/v1/staff/capability-grants', commandHeaders(operator.token, 'claim-grant'), body);
  const authority = { accountId: staff.accountId, personId: staff.personId, capability: 'DATA_RIGHTS',
    validFrom: new Date(Date.now() - 30_000).toISOString(), validUntil: null };
  const deadline=expiring ? Date.now()+6500 : undefined;
  const validUntil=deadline===undefined ? null : new Date(deadline).toISOString();
  const global = await grant({ ...authority, scope: 'GLOBAL', ...(expiring==='GLOBAL'?{validUntil}:{}) });
  expect(global.statusCode).toBe(200);
  const child = await grant({ ...authority, scope: 'CASE', caseId, familyId, parentGrantId: global.json().id,
    ...(expiring==='CASE'?{validUntil}:{}) });
  expect(child.statusCode).toBe(200);
  const listPath = `/api/v1/staff/cases/${caseId}/data-requests`;
  const pending = await http('GET', listPath, auth(staff.token));
  expect(pending.json().items).toEqual([expect.objectContaining({ requestId })]);
  const requestPath = `${listPath}/${pending.json().items[0].requestId}`;
  const claimHeaders = commandHeaders(staff.token, 'scope-claim');
  const claimed = await http('POST', `${requestPath}/claim`, claimHeaders, {});
  expect(claimed.statusCode).toBe(200);
  return { code, operator, staffCode, grantId: global.json().id, parent, caseId, familyId, messageId, staff, requestPath, requestId, createHeaders,
    accepted, submission, claimHeaders, claimed, deadline };
}

it.each([false, true])('recovers the claimed request after Staff logout before verification (revoke %s)', async revoke => {
  const { code, operator, staffCode, grantId, parent, staff, claimed, accepted } = await claimFirstAnswer(false);
  expect((await http('POST', '/api/v1/auth/logout', auth(staff.token))).statusCode).toBe(204);
  const fresh = await login(client, staffCode);
  const me = await http('GET', '/api/v1/staff/me', auth(fresh.token));
  expect(me.statusCode).toBe(200);
  const assignments = me.json().assignments.filter((a: { scope: string; capability: string }) =>
    a.scope === 'CASE' && a.capability === 'DATA_RIGHTS');
  expect(assignments).toHaveLength(1);
  const list = `/api/v1/staff/cases/${assignments[0].caseId}/data-requests`;
  const path = list + '?view=MY_CLAIMED_PENDING_SCOPE';
  const read = () => http('GET', path, auth(fresh.token));
  expect((await http('GET', path, auth(staff.token))).statusCode).toBe(401);
  const snapshot = async () => (await admin.query(`SELECT to_jsonb(r) AS request,
    (SELECT count(*) FROM public.business_audit_events WHERE resource_id=r.id) AS audits,
    (SELECT count(*) FROM public.idempotency_keys WHERE actor_account_id IN ($2,$3)) AS receipts,
    (SELECT count(*) FROM app.own_message_propagation WHERE request_id=r.id) AS propagation
    FROM public.data_requests r WHERE id=$1`, [accepted.json().id, fresh.accountId, parent.accountId])).rows;
  const before = await snapshot();
  expect(before).toMatchObject([{ request: { status: 'PENDING', verified_at: null, online_due_at: null }, propagation: '0' }]);
  expect((await http('GET', list, auth(fresh.token))).json()).toEqual({ items: [], nextCursor: null });
  const page = await read();
  expect(page.statusCode).toBe(200);
  expect(page.headers.get('cache-control')).toBe('private, no-store');
  expect(page.json()).toEqual({ items: [{ requestId: accepted.json().id, type: 'DELETE',
    scopeKind: 'OWN_DIALOGUE_MESSAGE', submittedAt: accepted.json().submittedAt }], nextCursor: null });
  expect(await snapshot()).toEqual(before);
  const { requestId } = page.json().items[0];
  const signature = 'app.verify_staff_own_message_scope(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text)';
  await admin.query(`GRANT EXECUTE ON FUNCTION ${signature} TO xiaoshuyin_app`);
  try {
    if (revoke) {
      expect((await http('POST', `/api/v1/staff/capability-grants/${grantId}/revoke`,
        commandHeaders(operator.token, 'resume-revoke'))).statusCode).toBe(200);
    }
    const verified = await http('POST', `${list}/${requestId}/verify-scope`, commandHeaders(fresh.token, 'resume-verify'), {});
    if (revoke) {
      expect(verified.statusCode).toBe(404);
      expect((await read()).statusCode).toBe(404);
      expect(await snapshot()).toEqual(before);
      return;
    }
    expect(verified.statusCode).toBe(200);
    const { verifiedAt, onlineDueAt } = verified.json();
    expect(Date.parse(onlineDueAt) - Date.parse(verifiedAt)).toBe(168 * 3600_000);
    expect((await read()).json()).toEqual({ items: [], nextCursor: null });
    expect((await http('POST', '/api/v1/auth/logout', auth(parent.token))).statusCode).toBe(204);
    const renewed = await login(client, code);
    const detail = await http('GET', `/api/v1/data-requests/${requestId}?view=SCOPE_REVIEW_CLAIM`, auth(renewed.token));
    expect(detail.json()).toMatchObject({ id: requestId, status: 'IN_PROGRESS', verifiedAt, onlineDueAt,
      scopeReviewClaim: { claimedAt: claimed.json().claimedAt } });
  } finally {
    await admin.query(`REVOKE EXECUTE ON FUNCTION ${signature} FROM xiaoshuyin_app`);
  }
});

async function exerciseStopCheck(pool: pg.Pool, staff: Awaited<ReturnType<typeof login>>,
  caseId: string, requestId: string, outsider: string) {
  const session = verifyToken(staff.token, process.env['SESSION_SECRET']!, -1)!;
  const signature = 'app.recheck_stopped_evidence(uuid,uuid,integer,timestamptz,text,uuid,uuid)';
  const items = await admin.query(`SELECT reference_kind, reference_id FROM app.own_message_propagation
    WHERE request_id=$1 AND category='EVIDENCE' AND state='PENDING' ORDER BY reference_kind`, [requestId]);
  const [assertion, observation] = items.rows;
  const run = (row = assertion, attempt: string = randomUUID(), accountId = staff.accountId, expiry = session.exp) =>
    withIdentityTransaction(pool, { accountId, purpose: 'DATA_RIGHTS_STAFF_REVIEW' }, async tx =>
      (await tx.query(`SELECT app.recheck_stopped_evidence($1,$2,$3,$4,$5,$6,$7) AS result`,
        [caseId, requestId, session.epoch, new Date(expiry * 1000), row.reference_kind, row.reference_id, attempt]))
        .rows[0].result);
  const proofs = async () => (await admin.query(`SELECT c.result, p.state, p.proof_id=c.id AS linked
      FROM app.own_evidence_stop_checks c JOIN app.own_message_propagation p
      USING(request_id,scope_version,category,reference_kind,reference_id)
      WHERE c.request_id=$1 ORDER BY c.checked_at`, [requestId])).rows;
  await expect(run()).rejects.toMatchObject({ code: '42501' });
  await admin.query(`GRANT EXECUTE ON FUNCTION ${signature} TO xiaoshuyin_app`);
  try {
    await expect(pool.query('UPDATE app.own_message_propagation SET state=$1 WHERE request_id=$2',
      ['FAILED', requestId])).rejects.toMatchObject({ code: '42501' });
    await expect(run(assertion, randomUUID(), outsider)).rejects.toMatchObject({ code: 'P9204' });
    await expect(run(assertion, randomUUID(), staff.accountId, 1)).rejects.toMatchObject({ code: 'P9201' });
    await expect(run({ ...assertion, reference_id: randomUUID() })).rejects.toMatchObject({ code: 'P0002' });
    const lock = await admin.connect();
    try {
      await lock.query('BEGIN');
      await lock.query('SELECT id FROM public.data_requests WHERE id=$1 FOR UPDATE', [requestId]);
      await expect(run()).rejects.toMatchObject({ code: '55P03' });
    } finally {
      await lock.query('ROLLBACK');
      lock.release();
    }
    await admin.query('CREATE POLICY s38_empty ON public.assertions AS RESTRICTIVE FOR SELECT TO xiaoshuyin_migrator USING(false)');
    try {
      await expect(run()).rejects.toMatchObject({ code: 'P0002' });
    } finally {
      await admin.query('DROP POLICY s38_empty ON public.assertions');
    }
    expect(await proofs()).toEqual([]);
    expect(await run(observation)).toBe('STOP_CONFIRMED');
    // Fault only the protected read in this disposable database. Neither
    // the failed status nor a proof identifier can be supplied by the caller.
    await admin.query(`CREATE FUNCTION public.s38_read_fault() RETURNS boolean LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'SYNTHETIC_READ_FAILURE' USING ERRCODE='XX001'; END; $$;
      CREATE POLICY s38_read_error ON public.assertions AS RESTRICTIVE FOR SELECT TO xiaoshuyin_migrator
        USING(public.s38_read_fault())`);
    const attempt = randomUUID();
    try {
      await admin.query(`CREATE FUNCTION public.s38_check_abort() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'SYNTHETIC_WRITE_FAILURE'; END; $$;
        CREATE TRIGGER s38_check_abort BEFORE UPDATE ON app.own_message_propagation
          FOR EACH ROW EXECUTE FUNCTION public.s38_check_abort()`);
      try {
        await expect(run(assertion, attempt)).rejects.toMatchObject({ code: 'P0001' });
        expect(await proofs()).toEqual([{ result: 'STOP_CONFIRMED', state: 'PENDING', linked: null }]);
      } finally {
        await admin.query('DROP TRIGGER s38_check_abort ON app.own_message_propagation; DROP FUNCTION public.s38_check_abort()');
      }
      expect(await run(assertion, attempt)).toBe('DATA_CORRUPTED');
    } finally {
      await admin.query('DROP POLICY s38_read_error ON public.assertions; DROP FUNCTION public.s38_read_fault()');
    }
    expect(await run(assertion, attempt)).toBe('DATA_CORRUPTED');
    await expect(run(observation, attempt)).rejects.toMatchObject({ code: 'P9290' });
    expect(await run()).toBe('STOP_CONFIRMED');
    expect(await proofs()).toEqual([
      { result: 'STOP_CONFIRMED', state: 'PENDING', linked: null },
      { result: 'DATA_CORRUPTED', state: 'FAILED', linked: true },
      { result: 'STOP_CONFIRMED', state: 'FAILED', linked: false },
    ]);
  } finally {
    await admin.query(`REVOKE EXECUTE ON FUNCTION ${signature} FROM xiaoshuyin_app`);
  }
}

it.each([false, true])('requires explicit verification and preserves receipts (recurrence %s)', async recurrent => {
  const { code, operator, grantId, parent, caseId, familyId, messageId, staff, requestPath, requestId, createHeaders,
    accepted, submission, claimHeaders, claimed } = await claimFirstAnswer(recurrent);
  const pool = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
  try {
    const read = () => readCurrentA2001FirstAnswerMetadata({
      pool, actor: parent, caseId, authorizationHeader: auth(parent.token).authorization,
      sessionSecret: process.env['SESSION_SECRET']!,
    });
    const detail = () => http('GET', `/api/v1/data-requests/${requestId}`, auth(parent.token));
    expect((await detail()).json()).toEqual({
      id: requestId, type: 'DELETE', scopeKind: 'OWN_DIALOGUE_MESSAGE',
      submittedAt: accepted.json().submittedAt, status: 'PENDING',
    });
    if (recurrent) expect(await read()).toBeNull();
    else expect(await read()).toMatchObject({ caseId, messageId, familyId, caregiverPersonId: parent.personId });
    const history = async () => (await admin.query(`SELECT to_jsonb(l) AS link, to_jsonb(i) AS slot
      FROM app.case_recurrence_links l JOIN public.idempotency_keys i ON i.id=l.idempotency_slot_id
      WHERE l.family_id=$1 AND $2 IN (l.source_case_id,l.result_case_id) ORDER BY l.result_case_id`, [familyId,caseId])).rows;
    const original = await history();
    expect(original.filter(row => row.link.source_case_id === caseId)).toHaveLength(recurrent ? 2 : 0);
    expect(original.filter(row => row.link.result_case_id === caseId)).toHaveLength(recurrent ? 1 : 0);
    const headers = commandHeaders(staff.token, 'scope-verify');
    const verify = () => http('POST', `${requestPath}/verify-scope`, headers, {});
    // Only the newly created, disposable synthetic database is admitted.
    expect((await verify()).statusCode).toBe(404);
    await admin.query('GRANT EXECUTE ON FUNCTION app.verify_staff_own_message_scope(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text) TO xiaoshuyin_app');
    expect((await http('POST', `${requestPath}/verify-scope`, headers, { extra: true })).statusCode).toBe(422);
    expect((await http('POST', `${requestPath}/verify-scope`, commandHeaders(parent.token, 'not-staff'), {})).statusCode).toBe(404);
    // The settled 037 slots are immutable. Disturb only the independent
    // creation witness in this disposable database, then restore its value.
    for (const { slot } of original) {
      const witness = { version: 1, primary: slot.response_body.primaryAtCreation };
      const replace = (metadata: object) => admin.query(
        "UPDATE public.case_events SET metadata=$2 WHERE case_id=$1 AND family_id=$3 AND event_type='CASE_CREATED'",
        [slot.response_body.caseId, metadata, familyId]);
      try {
        for (const invalid of [{ version: 2 }, { primary: !witness.primary }]) {
          expect((await replace({ ...witness, ...invalid })).rowCount).toBe(1);
          expect((await verify()).statusCode).toBe(409);
          expect((await detail()).json().status).toBe('PENDING');
        }
      } finally {
        expect((await replace(witness)).rowCount).toBe(1);
      }
    }
    const source = [familyId, caseId, messageId, parent.personId];
    await admin.query(`INSERT INTO public.assertions (family_id,case_id,source_message_id,source_person_id,
      source_kind,occurred_time_state,confirmation_status,kind,content)
      VALUES ($1,$2,$3,$4,'SELF_STATEMENT','UNKNOWN','UNCONFIRMED','STATEMENT','Synthetic')`, source);
    await admin.query(`INSERT INTO public.observations (family_id,case_id,source_message_id,source_person_id,
      source_kind,occurred_time_state,confirmation_status,observation_code,value_state)
      VALUES ($1,$2,$3,$4,'SELF_STATEMENT','UNKNOWN','UNCONFIRMED','scope_test','UNKNOWN')`, source);
    await admin.query(`CREATE FUNCTION public.s38_verify_abort() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'VERIFY_SETTLEMENT_ABORT'; END; $$;
      CREATE CONSTRAINT TRIGGER s38_verify_abort AFTER INSERT ON public.idempotency_keys
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.command_type = 'DATA_REQUEST_VERIFY_SCOPE')
      EXECUTE FUNCTION public.s38_verify_abort()`);
    try {
      expect((await verify()).statusCode).toBe(500);
      expect((await detail()).json().status).toBe('PENDING');
      if (!recurrent) expect(await read()).toMatchObject({ messageId });
      expect((await admin.query(`SELECT
        (SELECT count(*)::int FROM app.own_message_propagation WHERE request_id=$1) AS manifest,
        (SELECT count(*)::int FROM public.business_audit_events WHERE resource_id=$1
          AND event_type='DATA_REQUEST_SCOPE_VERIFIED') AS audits,
        (SELECT count(*)::int FROM public.idempotency_keys WHERE actor_account_id=$2
          AND command_type='DATA_REQUEST_VERIFY_SCOPE') AS receipts`, [requestId,staff.accountId])).rows)
        .toEqual([{ manifest: 0, audits: 0, receipts: 0 }]);
    } finally {
      await admin.query('DROP TRIGGER s38_verify_abort ON public.idempotency_keys; DROP FUNCTION public.s38_verify_abort()');
    }
    // A count-only check would accept these substitutions. Exercise the
    // deferred manifest comparison with otherwise valid, same-size rows.
    for (const kind of ['RUN', 'ASSERTION', 'OBSERVATION'] as const) {
      await admin.query(`CREATE FUNCTION public.s38_replace_ref() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN NEW.reference_id := gen_random_uuid(); RETURN NEW; END; $$;
        CREATE TRIGGER s38_replace_ref BEFORE INSERT ON app.own_message_propagation
        FOR EACH ROW WHEN (NEW.reference_kind='${kind}') EXECUTE FUNCTION public.s38_replace_ref()`);
      try {
        expect((await verify()).statusCode).toBe(500);
        expect((await detail()).json().status).toBe('PENDING');
        expect((await admin.query('SELECT 1 FROM app.own_message_propagation WHERE request_id=$1', [requestId])).rows)
          .toEqual([]);
      } finally {
        await admin.query('DROP TRIGGER s38_replace_ref ON app.own_message_propagation; DROP FUNCTION public.s38_replace_ref()');
      }
    }
    const [response, repeated] = await Promise.all([verify(), verify()]);
    expect(repeated.json()).toEqual(response.json());
    expect(response.statusCode).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const utc = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
    expect(response.json()).toEqual({ requestId, verifiedAt: utc, onlineDueAt: utc });
    const { verifiedAt, onlineDueAt } = response.json();
    expect(Date.parse(onlineDueAt) - Date.parse(verifiedAt)).toBe(168 * 3600_000);
    expect((await verify()).json()).toEqual(response.json());
    expect((await admin.query(`SELECT count(DISTINCT category)::int AS categories,
      count(*) FILTER (WHERE state='UNVERIFIED')::int AS unresolved,
      array_agg(reference_kind ORDER BY reference_kind) FILTER (WHERE state='PENDING') AS pending
      FROM app.own_message_propagation WHERE request_id=$1 AND message_id=$2`, [requestId,messageId])).rows)
      .toEqual([{ categories: 9, unresolved: 8, pending: ['ASSERTION','MESSAGE','OBSERVATION','RUN'] }]);
    expect(await read()).toBeNull();
    await exerciseStopCheck(pool, staff, caseId, requestId, parent.accountId);
    expect(await history()).toEqual(original);
    expect((await detail()).json()).toMatchObject({
      id: requestId, status: 'IN_PROGRESS', verifiedAt, onlineDueAt,
      pendingCategories: expect.arrayContaining(['SOURCE', 'AI_RUN_CONTEXT_CACHE']),
    });
    expect((await http('POST', '/api/v1/data-requests', createHeaders, submission)).json()).toEqual(accepted.json());
    expect((await http('POST', `${requestPath}/claim`, claimHeaders, {})).json()).toEqual(claimed.json());
    const path = `/api/v1/data-requests/${requestId}`;
    expect((await http('GET', path, auth(staff.token))).statusCode).toBe(403);
    expect((await http('GET', path + '?view=SCOPE_REVIEW_CLAIM', auth(parent.token))).json())
      .toEqual({ ...(await detail()).json(), scopeReviewClaim: { claimedAt: claimed.json().claimedAt } });
    const renewed = await login(client, code);
    expect((await http('GET', `/api/v1/data-requests/${requestId}`, auth(renewed.token))).json())
      .toMatchObject({ status: 'IN_PROGRESS', verifiedAt, onlineDueAt, pendingCategories: expect.arrayContaining(['EVIDENCE']) });
    expect((await http('POST', `/api/v1/staff/capability-grants/${grantId}/revoke`,
      commandHeaders(operator.token, 'scope-revoke'))).statusCode).toBe(200);
    expect((await verify()).statusCode).toBe(404);
  } finally {
    await admin.query('REVOKE EXECUTE ON FUNCTION app.verify_staff_own_message_scope(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text) FROM xiaoshuyin_app');
    await pool.end();
  }
});

// Isolate the storage fence from Staff approval. Exercise both orders on one
// synthetic source, without committing an administrative stop or a request.
it('serializes a normal reader against stop and propagates to exact evidence and run rows', async () => {
  const { parent, familyId, caseId, messageId } = await firstAnswerFixture();
  const scope = [familyId, caseId, messageId];
  const reader = new pg.Client({ connectionString: process.env['DATABASE_URL'] });
  const writer = await admin.connect();
  const lock = 'SELECT app.lock_own_message_for_use($1,$2,$3) AS allowed';
  const stop = `UPDATE public.dialogue_messages SET rights_stopped = true
    WHERE family_id=$1 AND case_id=$2 AND id=$3 AND NOT rights_stopped`;
  const enter = async (client: Pick<pg.Client, 'query'>) => {
    await client.query("SELECT app.set_identity_context($1,'FAMILY_MANAGEMENT')", [parent.accountId]);
    await client.query("SELECT app.set_family_context($1,$2,'FAMILY_MANAGEMENT')", [familyId, parent.personId]);
  };
  await reader.connect();
  try {
    await reader.query('BEGIN');
    await enter(reader);
    expect((await reader.query(lock, scope)).rows).toEqual([{ allowed: true }]);
    expect((await reader.query(lock, [familyId, randomUUID(), messageId])).rows).toEqual([{ allowed: false }]);
    await writer.query('BEGIN');
    await writer.query("SET LOCAL lock_timeout = '150ms'");
    await expect(writer.query(stop, scope)).rejects.toMatchObject({ code: '55P03' });
    await writer.query('ROLLBACK');
    await reader.query('ROLLBACK');

    await writer.query('BEGIN');
    const source = [...scope, parent.personId];
    const assertion = `INSERT INTO public.assertions (family_id,case_id,source_message_id,source_person_id,
      source_kind,occurred_time_state,confirmation_status,kind,content)
      VALUES ($1,$2,$3,$4,'SELF_STATEMENT','UNKNOWN','UNCONFIRMED','STATEMENT','Synthetic')`;
    await writer.query(assertion, source);
    await writer.query(`INSERT INTO public.observations (family_id,case_id,source_message_id,source_person_id,
      source_kind,occurred_time_state,confirmation_status,observation_code,value_state)
      VALUES ($1,$2,$3,$4,'SELF_STATEMENT','UNKNOWN','UNCONFIRMED','scope_test','UNKNOWN')`, source);
    expect((await writer.query(stop, scope)).rowCount).toBe(1);
    await reader.query('BEGIN');
    await enter(reader);
    await expect(reader.query(lock, scope)).rejects.toMatchObject({ code: '55P03' });
    const counts = `SELECT
      (SELECT count(*)::int FROM public.dialogue_messages WHERE id=$1) AS messages,
      (SELECT count(*)::int FROM public.ai_runs WHERE message_id=$1) AS runs,
      (SELECT count(*)::int FROM public.assertions WHERE source_message_id=$1) AS assertions,
      (SELECT count(*)::int FROM public.observations WHERE source_message_id=$1) AS observations,
      (SELECT count(*)::int FROM public.a2001_first_answer_links WHERE message_id=$1) AS slots`;
    expect((await writer.query(counts, [messageId])).rows).toEqual([
      { messages: 1, runs: 1, assertions: 1, observations: 1, slots: 1 },
    ]);
    await writer.query('SET LOCAL ROLE xiaoshuyin_app');
    await enter(writer);
    expect((await writer.query(lock, scope)).rows).toEqual([{ allowed: false }]);
    expect((await writer.query(counts, [messageId])).rows).toEqual([
      { messages: 0, runs: 0, assertions: 0, observations: 0, slots: 1 },
    ]);
    await writer.query('RESET ROLE');
    await expect(writer.query(assertion, source)).rejects.toMatchObject({ code: '23503',
      constraint: 'assertions_stop_source_fk' });
  } finally {
    await reader.query('ROLLBACK');
    await reader.end();
    await writer.query('ROLLBACK');
    writer.release();
  }
});

it('denies stopped receipt replay, run recovery and current metadata without reopening the answer slot', async () => {
  const { parent, familyId, caseId, messageId, runId, replay } = await firstAnswerFixture();
  const pool = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
  try {
    const read = () => readCurrentA2001FirstAnswerMetadata({
      pool, actor: parent, caseId, authorizationHeader: auth(parent.token).authorization,
      sessionSecret: process.env['SESSION_SECRET']!,
    });
    const recover = () => http('GET', `/api/v1/ai-runs/${runId}`, auth(parent.token));
    expect((await replay()).statusCode).toBe(201);
    expect((await recover()).statusCode).toBe(200);
    expect(await read()).toMatchObject({ messageId });
    const writer = await admin.connect();
    try {
      await writer.query('BEGIN');
      await writer.query('UPDATE dialogue_messages SET rights_stopped=true WHERE family_id=$1 AND case_id=$2 AND id=$3',
        [familyId, caseId, messageId]);
      expect((await replay()).statusCode).toBe(404);
      expect((await recover()).statusCode).toBe(404);
    } finally {
      await writer.query('ROLLBACK');
      writer.release();
    }
    expect((await replay()).statusCode).toBe(201);
    expect((await recover()).statusCode).toBe(200);
    // Synthetic physical stop only. This does not exercise Staff scope verification.
    const stopped = await admin.query(`UPDATE dialogue_messages SET rights_stopped=true
      WHERE family_id=$1 AND case_id=$2 AND id=$3 AND NOT rights_stopped`, [familyId, caseId, messageId]);
    expect(stopped.rowCount).toBe(1);
    expect((await replay()).statusCode).toBe(404);
    expect((await recover()).statusCode).toBe(404);
    expect(await read()).toBeNull();
    expect((await admin.query('SELECT 1 FROM a2001_first_answer_links WHERE message_id=$1', [messageId])).rowCount).toBe(1);
  } finally {
    await pool.end();
  }
});

const verifySignature = 'app.verify_staff_own_message_scope(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text)';
const readerSignature = 'app.read_staff_own_scope_verification(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text)';
const toggleVerification = (allow: boolean) => admin.query(
  allow ? `GRANT EXECUTE ON FUNCTION ${verifySignature} TO xiaoshuyin_app` :
    `REVOKE EXECUTE ON FUNCTION ${verifySignature} FROM xiaoshuyin_app`);
type ScopeFixture = Awaited<ReturnType<typeof claimFirstAnswer>>;
const grantStaffScope = async (f: ScopeFixture, who: ScopeFixture['staff']) => {
  const issue = (extra: object) => http('POST', '/api/v1/staff/capability-grants',
    commandHeaders(f.operator.token, 'receipt-grant'), { accountId:who.accountId,personId:who.personId,
      capability:'DATA_RIGHTS',validFrom:new Date(Date.now()-10_000).toISOString(),validUntil:null,...extra });
  const parent = await issue({scope:'GLOBAL'}); expect(parent.statusCode).toBe(200);
  const child = await issue({scope:'CASE',familyId:f.familyId,caseId:f.caseId,parentGrantId:parent.json().id});
  expect(child.statusCode).toBe(200);
  return {parent:parent.json().id,child:child.json().id};
};
const snapshotReceiptState = async (f: ScopeFixture) => (await admin.query(`SELECT to_jsonb(r) AS request,
  (SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM public.idempotency_keys i WHERE i.actor_account_id=$2 AND i.command_type='DATA_REQUEST_VERIFY_SCOPE') AS slots,
  (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM public.business_audit_events a WHERE a.resource_id=r.id) AS audits,
  (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.category,p.reference_kind,p.reference_id) FROM app.own_message_propagation p WHERE p.request_id=r.id) AS propagation,
  (SELECT rights_stopped FROM public.dialogue_messages m WHERE m.id=r.message_id) AS stopped
  FROM public.data_requests r WHERE r.id=$1`,[f.requestId,f.staff.accountId])).rows[0];
const noReceipt = async (result: Awaited<ReturnType<typeof http>>, status=404) => {
  expect(result.statusCode).toBe(status);
  expect(result.headers.get('cache-control')).toBe('private, no-store');
  expect(Object.keys(result.json()).sort()).toEqual(['code','message']);
  if (status===404) expect(result.json().code).toBe('DATA_RIGHTS_CASE_UNAVAILABLE');
};
function rawGet(path: string, headers: Record<string, string|string[]>, body?: string) {
  return new Promise<number>((resolve,reject) => {
    const req=tcpRequest(new URL(path,origin),{method:'GET',headers},res=>{
      res.resume();res.on('end',()=>resolve(res.statusCode!));
    }); req.on('error',reject); req.end(body);
  });
}

it('reads only the previously settled verify receipt after a cold Staff login', async () => {
  const f=await claimFirstAnswer(false);
  const {staff,staffCode,requestPath,requestId,parent}=f;
  const path=requestPath+'/verify-scope';
  const headers=commandHeaders(staff.token,'original-settlement');
  const key=headers['idempotency-key']!;
  logNeedles.add(key);
  const get=(token=staff.token,k=key,target=path) => http('GET',target,{...auth(token),'idempotency-key':k});
  const ancient=await snapshotReceiptState(f);
  await noReceipt(await get());
  await toggleVerification(true);
  try {
    // The operator has not sent a command yet. Checking must not start it.
    await noReceipt(await get()); expect(await snapshotReceiptState(f)).toEqual(ancient);
    const committed=await http('POST',path,headers,{});
    expect(committed.statusCode).toBe(200);
    // Simulated lost response: don't pass its body to the next client; the
    // audit witness is the real immutable slot, with physical microsecond times.
    const stored=await snapshotReceiptState(f);
    expect(stored.slots).toHaveLength(1); expect(stored.stopped).toBe(true);
    expect(stored.propagation.length).toBeGreaterThan(0);
    const receipt=stored.slots[0].response_body;
    expect(receipt).toEqual({requestId,verifiedAt:expect.stringMatching(/\.\d{6}Z$/),onlineDueAt:expect.stringMatching(/\.\d{6}Z$/)});
    expect(committed.json()).toEqual(receipt);
    expect((await http('POST','/api/v1/auth/logout',auth(staff.token))).statusCode).toBe(204);
    const fresh=await login(client,staffCode); expect(fresh.accountId).toBe(staff.accountId);
    await noReceipt(await get(),401);
    const other=await login(client,randomUUID()); await grantStaffScope(f,other);
    const listed=await http('GET',requestPath.slice(0,requestPath.lastIndexOf('/'))+'?view=MY_CLAIMED_PENDING_SCOPE',auth(fresh.token));
    expect(listed.json()).toEqual({items:[],nextCursor:null});
    for (let n=0;n<2;n++) {
      const got=await get(fresh.token);
      expect(got.statusCode).toBe(200); expect(got.json()).toEqual(receipt);
      expect(got.headers.get('cache-control')).toBe('private, no-store');
    }
    await noReceipt(await get(fresh.token,key+'x'));
    await noReceipt(await get(fresh.token,key,path.replace(requestId,randomUUID())));
    await noReceipt(await get(fresh.token,key,path.replace(f.caseId,randomUUID())));
    await noReceipt(await get(other.token)); await noReceipt(await get(parent.token));
    await noReceipt(await http('GET',path,auth(fresh.token)),422);
    await noReceipt(await get(fresh.token,'short'),422);
    await noReceipt(await get(fresh.token,key,path+'?invalid='+key),422);
    expect(await rawGet(path,{...auth(fresh.token),'idempotency-key':[key,key]})).toBe(422);
    expect(await rawGet(path,{...auth(fresh.token),'idempotency-key':key,'content-length':'2','content-type':'application/json'},'{}')).toBe(422);
    for (const method of ['HEAD','PATCH','DELETE','PUT']) {
      expect((await fetch(new URL(path,origin),{method, headers:{...auth(fresh.token),'idempotency-key':key}})).status).toBe(404);
    }
    expect(await snapshotReceiptState(f)).toEqual(stored);
    // The raw slot remains inaccessible even while the ordinary login has the
    // original command privilege. It is not made generally readable by 118.
    const pool=new pg.Pool({connectionString:process.env['DATABASE_URL']});
    try {
      await withIdentityTransaction(pool,{accountId:staff.accountId,purpose:'DATA_RIGHTS_STAFF_REVIEW'},async tx=>{
        expect((await tx.query(`SELECT session_user AS login,(SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname=session_user) AS elevated`)).rows)
          .toEqual([{login:'xiaoshuyin_app',elevated:false}]);
        expect((await tx.query("SELECT response_body FROM idempotency_keys WHERE actor_account_id=$1 AND command_type='DATA_REQUEST_VERIFY_SCOPE'",[staff.accountId])).rows).toEqual([]);
      });
    } finally { await pool.end(); }
    // Revalidate the release point under a genuine row lock: this is a
    // dependency failure (503), not a fabricated unknown receipt (404).
    const lock=await admin.connect();
    try {
      beforeVerifyRelease=async()=>{
        await lock.query('BEGIN');
        await lock.query('SELECT id FROM public.accounts WHERE id=$1 FOR UPDATE',[staff.accountId]);
      };
      await noReceipt(await get(fresh.token),503);
    } finally { await lock.query('ROLLBACK'); lock.release(); }
    const payload=verifyToken(fresh.token,process.env['SESSION_SECRET']!,-1)!;
    const expired=signToken({...payload,exp:Math.floor(Date.now()/1000)-1},process.env['SESSION_SECRET']!);
    await noReceipt(await get(expired),401);
    // Even an already-read response is withheld when the original activation is
    // removed between the first read and the actual final response hook.
    beforeVerifyRelease=async()=>{ await toggleVerification(false); };
    await noReceipt(await get(fresh.token)); expect(beforeVerifyRelease).toBeUndefined();
    expect((await admin.query("SELECT has_function_privilege('xiaoshuyin_app',$1,'EXECUTE') AS reader,has_function_privilege('xiaoshuyin_app',$2,'EXECUTE') AS active",[readerSignature,verifySignature])).rows)
      .toEqual([{reader:true,active:false}]);
    await noReceipt(await get(fresh.token)); await toggleVerification(true);
    const granted=await get(fresh.token); expect(granted.json()).toEqual(receipt);
    // Same account freshly authorized under a different parent/assignment is
    // not the original claimant chain; it cannot use that chain's receipt.
    beforeVerifyRelease=async()=>{
      const revoked=await http('POST',`/api/v1/staff/capability-grants/${f.grantId}/revoke`,commandHeaders(f.operator.token,'withdraw'));
      expect(revoked.statusCode).toBe(200);
    };
    await noReceipt(await get(fresh.token)); await grantStaffScope(f,staff);
    await noReceipt(await get(fresh.token));
    expect(await snapshotReceiptState(f)).toEqual(stored);
    expect(observedLogLeak).toBe(false);
  } finally { beforeVerifyRelease=undefined; logNeedles.delete(key); await toggleVerification(false); }
});

it('does not observe uncommitted verification or start settlement after a rolled back command', async () => {
  const f=await claimFirstAnswer(false);
  const path=f.requestPath+'/verify-scope';
  const headers=commandHeaders(f.staff.token,'pending-verification');
  const key=headers['idempotency-key']!;
  const authz=verifyToken(f.staff.token,process.env['SESSION_SECRET']!,-1)!;
  const session=(await http('GET','/api/v1/staff/me',auth(f.staff.token))).json();
  const assignment=session.assignments.find((a:{scope:string;caseId:string})=>a.scope==='CASE' && a.caseId===f.caseId);
  const tx=new pg.Client({connectionString:process.env['DATABASE_URL']});
  await tx.connect();
  const args=[f.caseId,f.requestId,authz.epoch,new Date(authz.exp*1000),assignment.id,assignment.parentGrantId,
    caseIdempotencyKeyBytes(key),hashPayload({caseId:f.caseId,requestId:f.requestId})];
  const read='SELECT app.read_staff_own_scope_verification($1,$2,$3,$4,$5,$6,$7,$8) AS receipt';
  const snapshot=await snapshotReceiptState(f);
  await toggleVerification(true);
  try {
    // A real ordinary writer stages a valid original command, including its slot;
    // another DB connection cannot see it. Hold the original authorization lock
    // until the HTTP reader is actually waiting, then roll back the command.
    await tx.query('BEGIN');
    await tx.query("SELECT app.set_identity_context($1,'DATA_RIGHTS_STAFF_REVIEW')",[f.staff.accountId]);
    expect((await tx.query('SELECT app.verify_staff_own_message_scope($1,$2,$3,$4,$5,$6,$7,$8) AS receipt',args)).rows[0].receipt.requestId).toBe(f.requestId);
    expect(await snapshotReceiptState(f)).toEqual(snapshot);
    const pid=(await tx.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    const pending=http('GET',path,headers);
    try {
      await expect.poll(async()=>Number((await admin.query(`SELECT count(*) FROM pg_stat_activity
        WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))`,[pid])).rows[0].count),{timeout:3000}).toBeGreaterThan(0);
    } finally { await tx.query('ROLLBACK'); }
    await noReceipt(await pending);
    expect(await snapshotReceiptState(f)).toEqual(snapshot);

    const actual=await http('POST',path,headers,{}); expect(actual.statusCode).toBe(200);
    const stored=await snapshotReceiptState(f);
    await tx.query('BEGIN');
    await tx.query("SELECT app.set_identity_context($1,'DATA_RIGHTS_STAFF_REVIEW')",[f.staff.accountId]);
    expect((await tx.query(read,args)).rows[0].receipt).toEqual(actual.json());
    expect((await tx.query(read,[...args.slice(0,7),'0'.repeat(64)])).rows[0].receipt).toBe(null);
    expect((await tx.query(read,[...args.slice(0,6),caseIdempotencyKeyBytes(key+'x'),args[7]])).rows[0].receipt).toBe(null);
    await expect(tx.query(read,[...args.slice(0,3),new Date(Date.now()-1000),...args.slice(4)])).rejects.toMatchObject({code:'P9201'});
    await tx.query('ROLLBACK');
    await toggleVerification(false);
    await tx.query('BEGIN');
    await tx.query("SELECT app.set_identity_context($1,'DATA_RIGHTS_STAFF_REVIEW')",[f.staff.accountId]);
    await expect(tx.query(read,args)).rejects.toMatchObject({code:'P9204'});
    await tx.query('ROLLBACK');
    const elevated=await admin.connect();
    try {
      // SET ROLE is not a new login; the original definer must never lend its
      // privilege to an administrative test client or another session_user.
      await elevated.query('BEGIN'); await elevated.query('SET LOCAL ROLE xiaoshuyin_app');
      await expect(elevated.query(read,args)).rejects.toMatchObject({code:'P9204'});
    } finally { await elevated.query('ROLLBACK'); elevated.release(); }
    expect(await snapshotReceiptState(f)).toEqual(stored);
  } finally { await tx.query('ROLLBACK'); await tx.end(); await toggleVerification(false); }
});

const categories119 = ['SOURCE','EVIDENCE','CASE_PLAN_TASK','AI_RUN_CONTEXT_CACHE','MEMORY_EMBEDDING_INDEX','SCHEDULE_JOB','EXPORT','OBSERVABILITY','CONTROLLED_OBJECT'];
const list119 = 'SELECT * FROM app.list_staff_own_verified_processing($1,$2,$3,$4,$5,$6,$7)';
const noPage119={items:[],nextCursor:null};

it('119 releases only currently authorized committed same-claim processing, including onSend', async () => {
  const f=await claimFirstAnswer(false);
  const list=f.requestPath.slice(0,f.requestPath.lastIndexOf('/'));
  const path=list+'?view=MY_VERIFIED_PENDING_PROCESSING';
  const get=(token:string,extra='')=>http('GET',path+extra,auth(token));
  await noReceipt(await get(f.staff.token));
  await toggleVerification(true);
  try {
    expect((await get(f.staff.token)).json()).toEqual(noPage119);
    const key=commandHeaders(f.staff.token,'processing');
    let posted: Awaited<ReturnType<typeof http>> | undefined;
    beforeProcessingRelease=async()=>{posted=await http('POST',f.requestPath+'/verify-scope',key,{});};
    // A verified item appears after an authorized empty first read: do not release stale empty.
    await noReceipt(await get(f.staff.token),503);
    if (!posted) throw new Error('missing original command');
    const settled=posted;
    expect(settled.statusCode).toBe(200);
    expect((await http('POST','/api/v1/auth/logout',auth(f.staff.token))).statusCode).toBe(204);
    const fresh=await login(client,f.staffCode);
    const who=await http('GET','/api/v1/staff/me',auth(fresh.token));
    const current=who.json().assignments.find((a:{scope:string;capability:string})=>a.scope==='CASE'&&a.capability==='DATA_RIGHTS');
    // Only use the cold Staff session's own assignment for discovery.
    const cold='/api/v1/staff/cases/'+current.caseId+'/data-requests?view=MY_VERIFIED_PENDING_PROCESSING';
    const raw=await http('GET',cold,auth(fresh.token));
    expect(raw.statusCode).toBe(200);
    expect(raw.headers.get('cache-control')).toBe('private, no-store');
    const {verifiedAt,onlineDueAt}=settled.json();
    expect(raw.json()).toEqual({items:[{requestId:f.requestId,status:'IN_PROGRESS',verifiedAt,onlineDueAt,pendingCategories:categories119}],nextCursor:null});
    const before=await snapshotReceiptState(f);
    const other=await login(client,randomUUID()); await grantStaffScope(f,other);
    expect((await get(other.token)).json()).toEqual(noPage119);
    await noReceipt(await get(f.staff.token),401);
    await noReceipt(await get(f.parent.token));
    await noReceipt(await http('GET',cold.replace(current.caseId,randomUUID()),auth(fresh.token)));
    expect((await http('GET',list,auth(fresh.token))).json()).toEqual(noPage119);
    expect((await http('GET',list+'?view=MY_CLAIMED_PENDING_SCOPE',auth(fresh.token))).json()).toEqual(noPage119);
    const coords=Buffer.from(verifiedAt+'/'+f.requestId).toString('base64url');
    for (const extra of ['&cursor='+coords,'&cursor=vp1.garbage','&cursor=vp1.'+coords+'%3D','&next=yes',
      '&view=MY_VERIFIED_PENDING_PROCESSING','&cursor=x&cursor=y','&status=FAILED']) await noReceipt(await get(fresh.token,extra),422);
    expect((await get(fresh.token,'&cursor=vp1.'+coords)).json()).toEqual(noPage119);
    await noReceipt(await http('GET',list+'?cursor=vp1.'+coords,auth(fresh.token)),422);
    expect((await fetch(new URL(cold,origin),{method:'HEAD',headers:auth(fresh.token)})).status).toBe(404);
    expect(await rawGet(cold,{...auth(fresh.token),'content-type':'application/json','content-length':'2'},'{}')).toBe(422);
    // Simulate a malfunctioning source in this disposable DB, not an access grant
    // or fabricated application state: hide one mandatory marker while retaining
    // other rows for the same category. The entire page must fail closed.
    beforeProcessingRelease=async()=>{await admin.query(`CREATE POLICY fault119_missing ON app.own_message_propagation
      AS RESTRICTIVE FOR SELECT TO xiaoshuyin_migrator USING (category<>'EVIDENCE' OR reference_kind<>'CATEGORY')`);};
    try { await noReceipt(await get(fresh.token),503); }
    finally {await admin.query('DROP POLICY IF EXISTS fault119_missing ON app.own_message_propagation');}
    expect(await snapshotReceiptState(f)).toEqual(before);
    beforeProcessingRelease=async()=>{await toggleVerification(false);};
    await noReceipt(await get(fresh.token)); expect(beforeProcessingRelease).toBeUndefined();
    await toggleVerification(true);
    beforeProcessingRelease=async()=>{expect((await http('POST','/api/v1/staff/capability-grants/'+f.grantId+'/revoke',commandHeaders(f.operator.token,'processing-revoke'))).statusCode).toBe(200);};
    await noReceipt(await get(fresh.token));
    await grantStaffScope(f,fresh);
    expect((await get(fresh.token)).json()).toEqual(noPage119);
    expect(await snapshotReceiptState(f)).toEqual(before);
  } finally {beforeProcessingRelease=undefined;await toggleVerification(false);}
});

it('119 itself refuses uncommitted top and subtransaction tuples, only a true physical commit can release them', async () => {
  const f=await claimFirstAnswer(false);
  const token=verifyToken(f.staff.token,process.env['SESSION_SECRET']!,-1)!;
  const me=await http('GET','/api/v1/staff/me',auth(f.staff.token));
  const a=me.json().assignments.find((r:{scope:string;caseId:string})=>r.scope==='CASE'&&r.caseId===f.caseId);
  const args=[f.caseId,token.epoch,new Date(token.exp*1000),a.id,a.parentGrantId,null,null];
  const writeargs=[f.caseId,f.requestId,token.epoch,new Date(token.exp*1000),a.id,a.parentGrantId,
    caseIdempotencyKeyBytes('real-committed-processing'),hashPayload({caseId:f.caseId,requestId:f.requestId})];
  const tx=new pg.Client({connectionString:process.env['DATABASE_URL']});
  const other=new pg.Client({connectionString:process.env['DATABASE_URL']}); await tx.connect();await other.connect();
  const boot=async (db:pg.Client, isolation: 'READ COMMITTED'|'REPEATABLE READ'|'SERIALIZABLE'='READ COMMITTED')=>{
    await db.query('BEGIN ISOLATION LEVEL '+isolation);
    await db.query("SELECT app.set_identity_context($1,'DATA_RIGHTS_STAFF_REVIEW')",[f.staff.accountId]);
  };
  const write=()=>tx.query('SELECT app.verify_staff_own_message_scope($1,$2,$3,$4,$5,$6,$7,$8) AS receipt',writeargs);
  const denied=async()=>{await tx.query('SAVEPOINT before_read');await expect(tx.query(list119,args)).rejects.toMatchObject({code:'P9292'});
    await tx.query('ROLLBACK TO before_read');await tx.query('RELEASE before_read');};
  const before=await snapshotReceiptState(f);
  await toggleVerification(true);
  try {
    expect((await tx.query('SELECT current_user AS who,rolbypassrls OR rolsuper AS elevated FROM pg_roles WHERE rolname=current_user')).rows)
      .toEqual([{who:'xiaoshuyin_app',elevated:false}]);
    await boot(tx);await tx.query('SAVEPOINT original_write');
    expect((await write()).rows[0].receipt.requestId).toBe(f.requestId);
    await denied();await tx.query('ROLLBACK TO original_write');expect((await tx.query(list119,args)).rows).toEqual([]);
    await tx.query('RELEASE original_write');await tx.query('ROLLBACK');
    await boot(tx);await tx.query('CREATE TEMP TABLE local_subxid_probe(n int) ON COMMIT DROP');
    // Exceed PG18's usual 64 cached subxids, then verify in another real
    // child: RELEASE is not top-level COMMIT even after cache overflow.
    for (let i=0;i<66;i++) {
      await tx.query('SAVEPOINT overflow_probe');
      await tx.query('INSERT INTO local_subxid_probe VALUES($1)',[i]);
      await tx.query('RELEASE overflow_probe');
    }
    await tx.query('SAVEPOINT original_child');expect((await write()).rows[0].receipt.requestId).toBe(f.requestId);
    await tx.query('RELEASE original_child');await denied();
    // No existing rule is loosened to make a genuine subtransaction settle.
    await expect(tx.query('COMMIT')).rejects.toMatchObject({code:'23514'});
    expect(await snapshotReceiptState(f)).toEqual(before);
    await boot(tx);expect((await write()).rows[0].receipt.requestId).toBe(f.requestId);
    await tx.query('SET CONSTRAINTS ALL IMMEDIATE');await denied();
    await boot(other);
    await other.query("SET LOCAL lock_timeout='150ms'");
    await expect(other.query(list119,args)).rejects.toMatchObject({code:'55P03'});await other.query('ROLLBACK');
    expect(await snapshotReceiptState(f)).toEqual(before);
    await tx.query('ROLLBACK');await boot(other);expect((await other.query(list119,args)).rows).toEqual([]);await other.query('COMMIT');
    // Force the real write to execute inside the SAME SQL statement before
    // the VOLATILE read, through a dependent LATERAL input. A separate HTTP
    // transaction is not the evidence for the protected 119 boundary.
    for (const isolation of ['READ COMMITTED','REPEATABLE READ','SERIALIZABLE'] as const) {
      await boot(tx,isolation);
      const coupled=`WITH verified AS MATERIALIZED (
          SELECT app.verify_staff_own_message_scope($1,$2,$3,$4,$5,$6,$7,$8) AS receipt
        ) SELECT p.* FROM verified w CROSS JOIN LATERAL
          app.list_staff_own_verified_processing(
            CASE WHEN w.receipt->>'requestId'=$2::text THEN $1 ELSE NULL END,
            $3,$4,$5,$6,NULL,NULL) p`;
      await expect(tx.query(coupled,writeargs)).rejects.toMatchObject({code:'P9292'});
      await tx.query('ROLLBACK');
      expect(await snapshotReceiptState(f)).toEqual(before);
    }
    await boot(tx);const r=(await write()).rows[0].receipt;await denied();await tx.query('COMMIT');
    const stored=await snapshotReceiptState(f);
    await boot(other);expect((await other.query(list119,args)).rows)
      .toEqual([{...r,status:'IN_PROGRESS',pendingCategories:categories119}]);await other.query('COMMIT');
    expect(await snapshotReceiptState(f)).toEqual(stored);
    // Real PostgreSQL FREEZE can leave a raw low-32-bit xmin on the tuple.
    // Observe the actual request, its audit event and each propagation row,
    // without changing any facts or claiming an epoch wrap actually occurred.
    const tupleXmins=async()=> (await admin.query(`SELECT
      r.xmin::text AS request,
      (SELECT a.xmin::text FROM public.business_audit_events a
        WHERE a.resource_id=r.id AND a.event_type='DATA_REQUEST_SCOPE_VERIFIED') AS event,
      (SELECT array_agg(p.xmin::text ORDER BY p.category,p.reference_kind,p.reference_id)
        FROM app.own_message_propagation p WHERE p.request_id=r.id) AS facts
      FROM public.data_requests r WHERE r.id=$1`,[f.requestId])).rows[0];
    const frozenSource=await tupleXmins();
    expect(frozenSource.request).toMatch(/^\d+$/);
    expect(frozenSource.event).toMatch(/^\d+$/);
    expect(frozenSource.facts.length).toBeGreaterThan(8);
    for(const table of ['public.data_requests','public.business_audit_events','app.own_message_propagation']) {
      await admin.query('VACUUM (FREEZE, ANALYZE) '+table);
    }
    expect(await tupleXmins()).toEqual(frozenSource);
    for(const isolation of ['READ COMMITTED','REPEATABLE READ','SERIALIZABLE'] as const) {
      await boot(other,isolation);
      expect((await other.query(list119,args)).rows).toEqual([{...r,status:'IN_PROGRESS',pendingCategories:categories119}]);
      await other.query('COMMIT');
    }
    expect((await http('POST','/api/v1/auth/logout',auth(f.staff.token))).statusCode).toBe(204);
    const fresh=await login(client,f.staffCode);
    const current=(await http('GET','/api/v1/staff/me',auth(fresh.token))).json().assignments
      .find((a:{scope:string;capability:string})=>a.scope==='CASE'&&a.capability==='DATA_RIGHTS');
    const read=await http('GET','/api/v1/staff/cases/'+current.caseId+'/data-requests?view=MY_VERIFIED_PENDING_PROCESSING',auth(fresh.token));
    expect(read.statusCode).toBe(200);
    expect(read.json()).toEqual({items:[{...r,status:'IN_PROGRESS',pendingCategories:categories119}],nextCursor:null});
    expect(await snapshotReceiptState(f)).toEqual(stored);
  } finally {await tx.query('ROLLBACK');await other.query('ROLLBACK');await tx.end();await other.end();await toggleVerification(false);}
});


it('119 potential-current-child proof rejects ring ambiguity and never claims a historical tuple epoch', async () => {
  // Execute the actual guard block (not a rewritten Javascript model) with
  // synthetic numeric ring coordinates in a temporary ordinary-role helper.
  // The production function supplies real SELECT-visible tuples and a real
  // live top XID. This test does NOT insert fabricated business tuples or
  // claim that the real server traversed four billion transactions.
  const migration=readFileSync(new URL('../../db/migrations/119_data_rights_staff_verified_processing_read.sql',import.meta.url),'utf8');
  const start=migration.indexOf('    FOREACH v IN ARRAY versions LOOP');
  const end=migration.indexOf('    "requestId" :=',start);
  expect(start).toBeGreaterThan(-1); expect(end).toBeGreaterThan(start);
  const conn=new pg.Client({connectionString:process.env['DATABASE_URL']});
  const other=new pg.Client({connectionString:process.env['DATABASE_URL']});
  await conn.connect();await other.connect();
  try {
    await conn.query('BEGIN');
    // Instantiate our own session's temporary schema; no business DDL or
    // grants are required to execute the extracted deterministic predicate.
    await conn.query('CREATE TEMP TABLE xid_proof_probe(n int) ON COMMIT DROP');
    await conn.query(`CREATE FUNCTION pg_temp.probe_current_family(anchor numeric,versions xid[]) RETURNS boolean
      LANGUAGE plpgsql AS $probe$ DECLARE v xid;distance numeric;possible_child numeric;
      BEGIN ${migration.slice(start,end)} RETURN true;
      EXCEPTION WHEN SQLSTATE 'P9292' THEN RETURN false; END $probe$`);
    const check=async(anchor:string,xmin:string|null)=> (await conn.query(
      'SELECT pg_temp.probe_current_family($1,ARRAY[$2::xid]) AS passed',[anchor,xmin])).rows[0].passed;

    const top=(await conn.query('SELECT pg_current_xact_id()::text AS full')).rows[0].full;
    const ring=4294967296n;
    const low=(id:string)=>(BigInt(id)%ring).toString();
    // Keep hypothetical coordinates ahead of this actual server, regardless
    // of the epoch in a developer's isolated integration database.
    const syntheticEpoch=(BigInt(top)/ring)+2n;
    const syntheticTop=(syntheticEpoch*ring+4070n).toString();
    // Simulated anchor after a wrap: raw 4066 could be ancient or from the
    // recent epoch. The latter is also BEFORE top; if the actual tuple is
    // MVCC-visible, neither can be a current child. Do not try to read its
    // guessed historical CLOG or invent an original full-XID.
    expect(await check(syntheticTop,'4066')).toBe(true);
    // Equal low-bit, exact half-ring, future candidate, invalid and unknown.
    expect(await check(syntheticTop,'4070')).toBe(false);
    expect(await check(syntheticTop,'2147487718')).toBe(false);
    expect(await check(syntheticTop,'4072')).toBe(false);
    expect(await check(syntheticTop,'2')).toBe(false);
    expect(await check(syntheticTop,null)).toBe(false);
    // Cross-ring positive direction may be a child: no known committed
    // status for this synthetic candidate, so never publish on coincidence.
    expect(await check(((syntheticEpoch+1n)*ring-3n).toString(),'3')).toBe(false);
    expect(await check(top,low(top))).toBe(false);
    await conn.query('SAVEPOINT real_child');
    await conn.query('INSERT INTO xid_proof_probe VALUES(1)');
    const child=(await conn.query('SELECT xmin::text AS low FROM xid_proof_probe WHERE n=1')).rows[0].low;
    expect(await check(top,child)).toBe(false);
    await conn.query('RELEASE real_child');
    expect(await check(top,child)).toBe(false);
    // Positive distance with a real committed other transaction is not our
    // family; a real aborted transaction is still treated as unavailable.
    await other.query('BEGIN');
    const committed=(await other.query('SELECT pg_current_xact_id()::text AS full')).rows[0].full;
    await other.query('COMMIT');
    expect(BigInt(committed)).toBeGreaterThan(BigInt(top));
    expect(await check(top,low(committed))).toBe(true);
    await other.query('BEGIN');
    const aborted=(await other.query('SELECT pg_current_xact_id()::text AS full')).rows[0].full;
    await other.query('ROLLBACK');
    expect(await check(top,low(aborted))).toBe(false);
  } finally {
    await conn.query('ROLLBACK');await other.query('ROLLBACK');await conn.end();await other.end();
  }
});

it('119 preserves persisted states/UTC microseconds and pages by the final delivered tuple at ties', async () => {
  // Synthetic coordinates only: exercise the same PostgreSQL tuple ordering and real page presenter.
  // No administrative insertion or invented PARTIAL/FAILED producer into the actual business tables.
  const appPool=new pg.Pool({connectionString:process.env['DATABASE_URL']});
  const sql=`WITH coords AS (SELECT lpad(to_hex(n),8,'0')||'-0000-4000-8000-000000000000' AS id,
      '2026-12-06T12:34:56.123456Z'::timestamptz AS at FROM generate_series(1,52) g(n))
    SELECT id AS "requestId", to_char(at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "verifiedAt",
      '2026-12-13T12:34:56.123456Z'::text AS "onlineDueAt",'IN_PROGRESS'::text AS status,ARRAY['SOURCE'] AS "pendingCategories"
    FROM coords WHERE ($1::timestamptz IS NULL OR (at,id::uuid)<($1::timestamptz,$2::uuid))
    ORDER BY at DESC,id::uuid DESC LIMIT 51`;
  try {
    const {rows}=await appPool.query(sql,[null,null]);expect(rows).toHaveLength(51);
    const first=presentVerifiedProcessingPage(rows);expect(first.items).toHaveLength(50);
    const coordinates=Buffer.from(first.nextCursor!.slice(4),'base64url').toString().split('/');
    expect(coordinates).toEqual([first.items[49]!.verifiedAt,first.items[49]!.requestId]);
    const onward=presentVerifiedProcessingPage((await appPool.query(sql,coordinates)).rows);
    expect(onward.items).toHaveLength(2);expect(onward.nextCursor).toBe(null);
    expect(new Set([...first.items,...onward.items].map(row=>row.requestId)).size).toBe(52);
    for (const status of ['IN_PROGRESS','PARTIAL','FAILED']) expect(presentVerifiedProcessingPage([{...rows[0],status}]).items[0]!.status).toBe(status);
    for (const change of [{status:'COMPLETE'},{status:'PENDING'},{verifiedAt:'2026-12-06T12:34:56.123Z'},
      {pendingCategories:['SOURCE','SOURCE']},{pendingCategories:['EVIDENCE','SOURCE']},{pendingCategories:[]},{extra:'private'}])
      expect(()=>presentVerifiedProcessingPage([{...rows[0],...change}])).toThrow();
  } finally {await appPool.end();}
});

// Actual 038 bridge at the original ordinary-role TCP verification route.
import { initializeLedger, prepareVerifiedDeletion, readObligations, verificationReplayKey, captureReplayPublicationClock, replayPublicationGuard, type ReplayStore }
  from '../../apps/server/api/src/services/deletion-replay-ledger.js';
import fs, { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const newReplaySignatures = [
  'app.prepare_staff_own_replay_scope(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text)',
  'app.bind_staff_own_replay_scope(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text,jsonb,uuid,uuid,text)',
  'app.read_staff_own_replay_binding(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text)',
];
const toggleBridge = async (allow:boolean) => {
  for (const signature of [verifySignature,...newReplaySignatures]) await admin.query(allow
    ? `GRANT EXECUTE ON FUNCTION ${signature} TO xiaoshuyin_app`
    : `REVOKE EXECUTE ON FUNCTION ${signature} FROM xiaoshuyin_app`);
};
function makeReplayStore() {
  const root=mkdtempSync(join(tmpdir(),'xsy038-bind-'));
  const ledger=join(root,'ledger'),witness=join(root,'witness');
  mkdirSync(ledger,{mode:0o700}); mkdirSync(witness,{mode:0o700});
  const store={ledger,witness,ledgerId:randomUUID(),key:randomBytes(32)};
  initializeLedger(store);
  return { store,close:()=>rmSync(root,{recursive:true,force:true}) };
}
async function bridgeServer(store:ReplayStore,databaseURL=process.env['DATABASE_URL']!) {
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
    !/(OPENAI|ANTHROPIC|LLM|RAG|EMBEDDING|MODEL_PROVIDER)/i.test(key)));
  const server=await buildApp({env:{...env,DATABASE_URL:databaseURL,LOG_LEVEL:'error'},
    ownVerificationReplayStore:store,intakePublication:intakeTestConsumer(()=>intakeFixture)});
  const target=await server.listen({host:'127.0.0.1',port:0});
  return {server, target};
}
async function bridgeArgs(f:ScopeFixture,headers:Record<string,string>) {
  const token=verifyToken(f.staff.token,process.env['SESSION_SECRET']!,-1)!;
  const session=(await http('GET','/api/v1/staff/me',auth(f.staff.token))).json();
  const assignment=session.assignments.find((entry:{scope:string,caseId:string})=>entry.scope==='CASE'&&entry.caseId===f.caseId);
  return [f.caseId,f.requestId,token.epoch,new Date(token.exp*1000),assignment.id,assignment.parentGrantId,
    caseIdempotencyKeyBytes(headers['idempotency-key']!),hashPayload({caseId:f.caseId,requestId:f.requestId})];
}
const bindingRows=async(f:ScopeFixture,pool=admin)=>(await pool.query(
  'SELECT to_jsonb(b) AS binding FROM app.own_message_replay_bindings b WHERE request_id=$1',[f.requestId])).rows;
const prepareSql='SELECT app.prepare_staff_own_replay_scope($1,$2,$3,$4,$5,$6,$7,$8) AS result';
const bindSql='SELECT app.bind_staff_own_replay_scope($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)';
const readSql='SELECT app.read_staff_own_replay_binding($1,$2,$3,$4,$5,$6,$7,$8) AS result';
async function stageLedgerBinding(tx:pg.Client,f:ScopeFixture,headers:Record<string,string>,store:ReplayStore,nested=false) {
  const args=await bridgeArgs(f,headers);
  await tx.query('BEGIN');
  await tx.query("SELECT app.set_identity_context($1,'DATA_RIGHTS_STAFF_REVIEW')",[f.staff.accountId]);
  const start=captureReplayPublicationClock();
  const pre=(await tx.query(prepareSql,args)).rows[0].result;
  expect(pre.status).toBe('PENDING');
  const keyId=verificationReplayKey(store,f.staff.accountId,args[6] as Buffer);
  const proof=prepareVerifiedDeletion(store,{keyId,scope:pre.scope},replayPublicationGuard(pre.window,start));
  expect(proof.firstPublisher).toBe(true);
  expect(readObligations(store)).toEqual([expect.objectContaining({keyId,state:'PENDING'})]);
  if(nested)await tx.query('SAVEPOINT child_binding');
  await tx.query(bindSql,[...args,JSON.stringify(pre.scope),store.ledgerId,keyId,proof.receiptId]);
  if(nested)await tx.query('RELEASE SAVEPOINT child_binding');
  return {args,pre,proof,keyId};
}

it('038 exact isolated bridge binds only a physically settled original scope and recovers the original time',async()=>{
  const f=await claimFirstAnswer(false);
  const {store,close}=makeReplayStore();
  const path=f.requestPath+'/verify-scope',old=origin;
  const headers=commandHeaders(f.staff.token,'bind-original');
  const {server,target}=await bridgeServer(store);
  try {
    origin=target;
    const initial=await snapshotReceiptState(f);
    const blocked=await http('POST',path,headers,{});
    expect(blocked.statusCode).toBe(404);
    expect(readObligations(store)).toEqual([]);
    expect(await snapshotReceiptState(f)).toEqual(initial);
    await toggleBridge(true);
    const response=await http('POST',path,headers,{});
    expect(response.statusCode).toBe(200);
    const persisted=await snapshotReceiptState(f);
    const bindings=await bindingRows(f);
    expect(bindings).toHaveLength(1);
    expect(persisted.request.status).toBe('IN_PROGRESS'); expect(persisted.stopped).toBe(true);
    expect(persisted.slots).toHaveLength(1); expect(persisted.slots[0].response_body).toEqual(response.json());
    expect(Date.parse(response.json().onlineDueAt)-Date.parse(response.json().verifiedAt)).toBe(168*3600_000);
    const entries=readObligations(store);
    expect(entries).toHaveLength(1); expect(entries[0]).toMatchObject({state:'BOUND',scope:{requestId:f.requestId,messageId:f.messageId,scopeVersion:1}});
    expect(entries[0]!.scope.items).toHaveLength(persisted.propagation.length);
    expect(bindings[0].binding.key_id).toBe(entries[0]!.keyId);
    expect(bindings[0].binding.verify_slot_id).toBe(persisted.slots[0].id);
    expect((await http('POST','/api/v1/auth/logout',auth(f.staff.token))).statusCode).toBe(204);
    const fresh=await login(client,f.staffCode);
    const repeated=await http('POST',path,{...headers,...auth(fresh.token)},{});
    expect(repeated.statusCode).toBe(200); expect(repeated.json()).toEqual(response.json());
    expect((await http('POST',path,commandHeaders(fresh.token,'other-key'),{})).statusCode).not.toBe(200);
    expect((await http('POST',path,{...headers,...auth(f.parent.token)},{})).statusCode).not.toBe(200);
    expect(await snapshotReceiptState(f)).toEqual(persisted);
    expect(await bindingRows(f)).toEqual(bindings);
    expect(readObligations(store)).toEqual(entries);
    expect((await http('POST',`/api/v1/staff/capability-grants/${f.grantId}/revoke`,commandHeaders(f.operator.token,'binding-revoke'))).statusCode).toBe(200);
    expect((await http('POST',path,{...headers,...auth(fresh.token)},{})).statusCode).toBe(404);
    expect(readObligations(store)).toEqual(entries);
  } finally {origin=old;await server.close();await toggleBridge(false);close();}
},30000);

it('038 previously published PENDING and true rolled-back original cannot re-start verification',async()=>{
  const f=await claimFirstAnswer(false);
  const {store,close}=makeReplayStore();
  const old=origin;
  const headers=commandHeaders(f.staff.token,'bind-rollback');
  const path=f.requestPath+'/verify-scope';
  const tx=new pg.Client({connectionString:process.env['DATABASE_URL']});
  await tx.connect();await toggleBridge(true);
  const before=await snapshotReceiptState(f);
  try {
    const {args}=await stageLedgerBinding(tx,f,headers,store);
    expect(await snapshotReceiptState(f)).toEqual(before);
    expect(await bindingRows(f)).toEqual([]);
    await tx.query('SAVEPOINT inspect_own_bind');
    await expect(tx.query(readSql,args)).rejects.toMatchObject({code:'P9292'});
    await tx.query('ROLLBACK TO SAVEPOINT inspect_own_bind');
    const observer=new pg.Client({connectionString:process.env['DATABASE_URL']});
    await observer.connect();
    try {
      await observer.query('BEGIN');
      await observer.query("SELECT app.set_identity_context($1,'DATA_RIGHTS_STAFF_REVIEW')",[f.staff.accountId]);
      const pid=(await tx.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      const observed=observer.query(readSql,args).then(()=>null,error=>({code:error.code}));
      try {
        await expect.poll(async()=>Number((await admin.query(`SELECT count(*) FROM pg_stat_activity
          WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))`,[pid])).rows[0].count),{timeout:3000}).toBeGreaterThan(0);
      } finally {await tx.query('ROLLBACK');}
      expect(await observed).toEqual({code:'P9292'});
    } finally {await observer.query('ROLLBACK');await observer.end();}
    const pending=readObligations(store);expect(pending[0]!.state).toBe('PENDING');
    const {server,target}=await bridgeServer(store);
    try {
      origin=target;
      expect((await http('POST','/api/v1/auth/logout',auth(f.staff.token))).statusCode).toBe(204);
      const fresh=await login(client,f.staffCode);
      expect((await http('POST',path,{...headers,...auth(fresh.token)},{})).statusCode).toBe(503);
      expect(await snapshotReceiptState(f)).toEqual(before);
      expect(await bindingRows(f)).toEqual([]);
      expect(readObligations(store)).toEqual(pending);
    } finally {origin=old;await server.close();}
  } finally {await tx.query('ROLLBACK');await tx.end();await toggleBridge(false);close();}
},30000);

it('038 rejects current RELEASEd child binding and preserves independently published obligation',async()=>{
  const f=await claimFirstAnswer(false);
  const {store,close}=makeReplayStore();
  const headers=commandHeaders(f.staff.token,'bind-child');
  const tx=new pg.Client({connectionString:process.env['DATABASE_URL']});
  await tx.connect();await toggleBridge(true);
  const before=await snapshotReceiptState(f);
  try {
    const {args}=await stageLedgerBinding(tx,f,headers,store,true);
    expect(await bindingRows(f)).toEqual([]);
    await tx.query('SAVEPOINT inspect_child_bind');
    await expect(tx.query(readSql,args)).rejects.toMatchObject({code:'P9292'});
    await tx.query('ROLLBACK TO SAVEPOINT inspect_child_bind');
    await tx.query('ROLLBACK');
    expect(await snapshotReceiptState(f)).toEqual(before);
    expect(await bindingRows(f)).toEqual([]);
    expect(readObligations(store)[0]!.state).toBe('PENDING');
  } finally {await tx.query('ROLLBACK');await tx.end();await toggleBridge(false);close();}
},30000);

// Delay the real fsynced staging write, after the actual write, not a fake
// authorization time or simulated ledger. The app has already obtained the
// physical source, holds the original locks, and is about to link an intent.
function delayWitnessStage(store:ReplayStore,objects:number,deadline:number) {
  const root=fs.realpathSync(store.witness);
  const original=fs.writeFileSync;
  let count=0;let admittedAt:number|undefined;let releasedAt:number|undefined;
  const hook=vi.spyOn(fs,'writeFileSync').mockImplementation((...args:Parameters<typeof fs.writeFileSync>)=>{
    const result=original(...args);
    const file=args[0];
    if (count===0 && typeof file==='string' && file.startsWith(root+'/.stage-') &&
      fs.readdirSync(root).filter(name=>!name.startsWith('.stage-')).length===objects) {
      count++;
      admittedAt=Date.now();
      // The fixture uses real database and operating-system clocks. Keep the
      // filesystem's completed flush on disk across the actual cutoff.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,Math.max(0,deadline-admittedAt+35));
      releasedAt=Date.now();
    }
    return result;
  });
  syncBuiltinESMExports();
  return {restore(){hook.mockRestore();syncBuiltinESMExports();},
    assertCrossed(){
      expect(count).toBe(1);
      expect(admittedAt!).toBeLessThan(deadline);
      expect(releasedAt!).toBeGreaterThanOrEqual(deadline);
    }};
}

it.each([
  ['SESSION','PENDING',1],
  ['SESSION','BOUND',3],
  ['CASE','BOUND',3],
  ['GLOBAL','BOUND',3],
  ['SESSION','AFTER_BOUND_INTENT',4],
] as const)('038 actual %s deadline at real %s publication edge never authorizes a late new intent',async(kind,phase,witnessObjects)=>{
  const f=await claimFirstAnswer(false,kind==='SESSION'?undefined:kind);
  const {store,close}=makeReplayStore();
  const old=origin;
  const {server,target}=await bridgeServer(store);
  await toggleBridge(true);
  const initial=await snapshotReceiptState(f);
  try {
    origin=target;
    const payload=verifyToken(f.staff.token,process.env['SESSION_SECRET']!,-1)!;
    const deadline=kind==='SESSION' ? (Math.floor(Date.now()/1000)+6)*1000 : f.deadline!;
    const token=kind==='SESSION'?signToken({...payload,exp:deadline/1000},process.env['SESSION_SECRET']!):f.staff.token;
    const headers=commandHeaders(token,'deadline-edge');
    // Independently observe the actual earliest deadline in the private
    // protected SQL seam, rather than guessing it from the request token.
    const args=await bridgeArgs(f,headers);
    args[3]=new Date(payload.exp*1000);
    if(kind==='SESSION')args[3]=new Date(deadline);
    const probe=new pg.Client({connectionString:process.env['DATABASE_URL']});
    await probe.connect();
    try {
      await probe.query('BEGIN');
      await probe.query("SELECT app.set_identity_context($1,'DATA_RIGHTS_STAFF_REVIEW')",[f.staff.accountId]);
      const current=(await probe.query(prepareSql,args)).rows[0].result.window;
      expect(current.deadlineMs).toBe(deadline);
      expect(current.remainingMs).toBeGreaterThan(0);
      expect(current.remainingMs).toBeLessThanOrEqual(6500);
    } finally {await probe.query('ROLLBACK');await probe.end();}
    const delay=delayWitnessStage(store,witnessObjects,deadline);
    let result:Awaited<ReturnType<typeof http>>;
    try {
      result=await http('POST',f.requestPath+'/verify-scope',headers,{});
      delay.assertCrossed();
    } finally {delay.restore();}
    expect(result.statusCode).not.toBe(200);
    const entries=readObligations(store);
    const state=await snapshotReceiptState(f);
    if(phase==='PENDING'){
      expect(entries).toEqual([]);
      expect(fs.readdirSync(store.ledger)).toEqual([]);
      expect(fs.readdirSync(store.witness)).toEqual(['0']);
      expect(state).toEqual(initial);expect(await bindingRows(f)).toEqual([]);
    }else{
      expect(state.request.status).toBe('IN_PROGRESS');expect(state.slots).toHaveLength(1);
      expect(await bindingRows(f)).toHaveLength(1);
      expect(entries[0]!.state).toBe(phase==='BOUND'?'PENDING':'BOUND');
      expect(fs.readdirSync(store.witness).sort()).toEqual(phase==='BOUND'?['0','1','2']:['0','1','2','3','4']);
      if(phase==='AFTER_BOUND_INTENT'){
        // Renew only the expired session using the ordinary original
        // login. The prior authenticated BOUND intent genuinely exists.
        const already=fs.readFileSync(join(store.witness,'3'));
        const renewed=await login(client,f.staffCode);
        const resumed=await http('POST',f.requestPath+'/verify-scope',{...headers,...auth(renewed.token)},{});
        expect(resumed.statusCode).toBe(200);expect(resumed.json()).toEqual(state.slots[0].response_body);
        expect(fs.readFileSync(join(store.witness,'3'))).toEqual(already);
        expect(await snapshotReceiptState(f)).toEqual(state);
      }
    }
  } finally {origin=old;await server.close();await toggleBridge(false);close();}
},30000);

it('038 true committed verification followed by physical restore to claimed old point cannot re-start 168h',async()=>{
  const f=await claimFirstAnswer(false);
  const {store,close}=makeReplayStore();
  const headers=commandHeaders(f.staff.token,'bind-restore');
  const path=f.requestPath+'/verify-scope';
  const before=await snapshotReceiptState(f);
  await toggleBridge(true);
  const adminURL=new URL(process.env['TEST_ADMIN_DATABASE_URL']!);
  const db=adminURL.pathname.slice(1), clone='xsy038_restore_'+randomUUID().replaceAll('-','');
  expect(db).toMatch(/^xsy_goal_responsibility_[0-9a-f]{32}$/);
  adminURL.pathname='/postgres';
  const controller=new pg.Client({connectionString:adminURL.toString()});
  const originalEnv=Object.fromEntries(Object.entries(process.env).filter(([key])=>
    !/(OPENAI|ANTHROPIC|LLM|RAG|EMBEDDING|MODEL_PROVIDER)/i.test(key)));
  await controller.connect();
  let cloned=false;
  try {
    // An actual independent PostgreSQL database copy at the claimed state.
    // The true external store is not included in the backup or restore.
    await app.close();await admin.end();
    for (let i=0;i<100;i++) {
      if (!(await controller.query('SELECT 1 FROM pg_stat_activity WHERE datname=$1 AND backend_type=\'client backend\'',[db])).rowCount) break;
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    await controller.query(`CREATE DATABASE "${clone}" TEMPLATE "${db}" OWNER xiaoshuyin_migrator`);
    cloned=true;
    admin=createAdminPool();
    app=await buildApp({env:{...originalEnv,LOG_LEVEL:'error'},intakePublication:intakeTestConsumer(()=>intakeFixture)});
    origin=await app.listen({host:'127.0.0.1',port:0});
    const old=origin;
    const tx=new pg.Client({connectionString:process.env['DATABASE_URL']});
    await tx.connect();
    try {
      const {args}=await stageLedgerBinding(tx,f,headers,store);
      await tx.query('SAVEPOINT inspect_before_commit');
      await expect(tx.query(readSql,args)).rejects.toMatchObject({code:'P9292'});
      await tx.query('ROLLBACK TO SAVEPOINT inspect_before_commit');
      await tx.query('COMMIT');
    } finally {await tx.end();}
    const settled=await snapshotReceiptState(f);
    expect(settled.request.status).toBe('IN_PROGRESS');
    expect(settled.slots).toHaveLength(1);expect(await bindingRows(f)).toHaveLength(1);
    const pending=readObligations(store);
    expect(pending).toHaveLength(1);expect(pending[0]!.state).toBe('PENDING');
    const recoveredAdminURL=new URL(process.env['TEST_ADMIN_DATABASE_URL']!);recoveredAdminURL.pathname='/'+clone;
    const recoveredAppURL=new URL(process.env['DATABASE_URL']!);recoveredAppURL.pathname='/'+clone;
    const restoredPool=new pg.Pool({connectionString:recoveredAdminURL.toString()});
    const restored=await bridgeServer(store,recoveredAppURL.toString());
    try {
      expect((await restoredPool.query('SELECT to_jsonb(r) AS request FROM data_requests r WHERE id=$1',[f.requestId])).rows[0].request).toEqual(before.request);
      expect(await bindingRows(f,restoredPool)).toEqual([]);
      origin=restored.target;
      expect((await http('POST','/api/v1/auth/logout',auth(f.staff.token))).statusCode).toBe(204);
      const restoredStaff=await login(client,f.staffCode);
      expect((await http('POST',path,{...headers,...auth(restoredStaff.token)},{})).statusCode).toBe(503);
      expect((await restoredPool.query('SELECT to_jsonb(r) AS request FROM data_requests r WHERE id=$1',[f.requestId])).rows[0].request).toEqual(before.request);
      expect(await bindingRows(f,restoredPool)).toEqual([]);
      expect((await restoredPool.query("SELECT id FROM idempotency_keys WHERE actor_account_id=$1 AND command_type='DATA_REQUEST_VERIFY_SCOPE'",[f.staff.accountId])).rows).toEqual([]);
      expect(readObligations(store)).toEqual(pending);
    } finally {origin=old;await restored.server.close();await restoredPool.end();}
    // The original actual committed database, in contrast, can bind the same
    // independent intent on a fresh request, without writing a new clock.
    const current=await bridgeServer(store);
    try {
      origin=current.target;
      const success=await http('POST',path,headers,{});
      expect(success.statusCode).toBe(200);
      expect(success.json()).toEqual(settled.slots[0].response_body);
      expect(await snapshotReceiptState(f)).toEqual(settled);
      expect(readObligations(store)[0]!.state).toBe('BOUND');
    } finally {origin=old;await current.server.close();}
  } finally {
    if (cloned) {
      for(let i=0;i<100;i++){
        if (!(await controller.query('SELECT 1 FROM pg_stat_activity WHERE datname=$1 AND backend_type=\'client backend\'',[clone])).rowCount) break;
        await new Promise(resolve=>setTimeout(resolve,25));
      }
      await controller.query(`DROP DATABASE "${clone}"`);
    }
    await controller.end();await toggleBridge(false);close();
  }
},45000);
