import { withIdentityTransaction } from '../../apps/server/api/src/db/tx.js';
import { verifyToken } from '../../apps/server/api/src/auth/session-token.js';
import { createGoalResponsibilityTestDatabase } from '../setup/goal-responsibility-database.js';
import { readCurrentA2001FirstAnswerMetadata } from '../../apps/server/api/src/services/digital-use-assessment.js';
import { intakeTestConsumer, prepareIntakeFixture, readIntakePublicationRef } from '../support/intake-publication.js';
import { randomBytes, randomUUID } from 'node:crypto';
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
  app = await buildApp({ env, intakePublication: intakeTestConsumer(() => intakeFixture) });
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

async function claimFirstAnswer(recurrent: boolean) {
  const { code, parent, caseId, familyId, messageId } = await firstAnswerFixture(recurrent);
  const operator = await login(client, randomUUID());
  const staff = await login(client, randomUUID());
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
  const global = await grant({ ...authority, scope: 'GLOBAL' });
  expect(global.statusCode).toBe(200);
  const child = await grant({ ...authority, scope: 'CASE', caseId, familyId, parentGrantId: global.json().id });
  expect(child.statusCode).toBe(200);
  const requestPath = `/api/v1/staff/cases/${caseId}/data-requests/${requestId}`;
  const claimHeaders = commandHeaders(staff.token, 'scope-claim');
  const claimed = await http('POST', `${requestPath}/claim`, claimHeaders, {});
  expect(claimed.statusCode).toBe(200);
  return { code, operator, grantId: global.json().id, parent, caseId, familyId, messageId, staff, requestPath, requestId, createHeaders,
    accepted, submission, claimHeaders, claimed };
}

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
