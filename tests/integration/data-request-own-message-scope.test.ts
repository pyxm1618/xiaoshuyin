import { readCurrentA2001FirstAnswerMetadata } from '../../apps/server/api/src/services/digital-use-assessment.js';
import { intakeTestConsumer, prepareIntakeFixture, readIntakePublicationRef } from '../support/intake-publication.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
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
  return { parent, caseId, familyId: family.json().id, messageId };
}

async function claimFirstAnswer() {
  const { parent, caseId, familyId, messageId } = await firstAnswerFixture();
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
  return { parent, caseId, familyId, messageId, staff, requestPath, requestId, createHeaders,
    accepted, submission, claimHeaders, claimed };
}

it('requires explicit verification after a real claim and preserves both historical receipts', async () => {
  const { parent, caseId, familyId, messageId, staff, requestPath, requestId, createHeaders,
    accepted, submission, claimHeaders, claimed } = await claimFirstAnswer();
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
    expect(await read()).toMatchObject({ caseId, messageId, familyId, caregiverPersonId: parent.personId });
    const headers = commandHeaders(staff.token, 'scope-verify');
    const verify = () => http('POST', `${requestPath}/verify-scope`, headers, {});
    const response = await verify();
    expect(response.statusCode).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const utc = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
    expect(response.json()).toEqual({ requestId, verifiedAt: utc, onlineDueAt: utc });
    const { verifiedAt, onlineDueAt } = response.json();
    expect(Date.parse(onlineDueAt) - Date.parse(verifiedAt)).toBe(168 * 3600_000);
    expect((await verify()).json()).toEqual(response.json());
    expect(await read()).toBeNull();
    expect((await detail()).json()).toMatchObject({
      id: requestId, status: 'IN_PROGRESS', verifiedAt, onlineDueAt,
      pendingCategories: expect.arrayContaining(['SOURCE', 'AI_RUN_CONTEXT_CACHE']),
    });
    expect((await http('POST', '/api/v1/data-requests', createHeaders, submission)).json()).toEqual(accepted.json());
    expect((await http('POST', `${requestPath}/claim`, claimHeaders, {})).json()).toEqual(claimed.json());
  } finally {
    await pool.end();
  }
});
