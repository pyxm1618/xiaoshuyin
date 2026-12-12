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

async function http(method: string, path: string, headers?: Record<string, string>, payload?: unknown) {
  const result = await fetch(new URL(path, origin), {
    method,
    headers: { ...headers, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  const body = await result.json();
  return { statusCode: result.status, headers: result.headers, json: () => body };
}

// Reuse the canonical #399 journey through the production TCP listener.
const client = { inject(input: { method: string; url: string; headers?: Record<string, string>; payload?: unknown }) {
  return http(input.method, input.url, input.headers, input.payload);
} } as unknown as FastifyInstance;

beforeAll(async () => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/(OPENAI|ANTHROPIC|LLM|RAG|EMBEDDING|MODEL_PROVIDER)/i.test(key)));
  app = await buildApp({ env });
  origin = await app.listen({ host: '127.0.0.1', port: 0 });
  admin = createAdminPool();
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
  const node = await http('GET', `${casePath}/scene/nodes/A2001`, auth(parent.token));
  expect(node.statusCode).toBe(200);
  const answer = await http('POST', `${casePath}/messages`, commandHeaders(parent.token, 's38-first-answer'), {
    mode: 'DIALOGUE', content: 'I need time to consider.', firstAnswerChallenge: node.json().content.firstAnswerChallenge,
  });
  expect(answer.statusCode).toBe(201);
  expect(answer.json()).toMatchObject({ message_id: expect.any(String), persisted: true, state: 'FAILED' });
  return { code, parent, caseId, familyId: family.json().id, messageId: answer.json().message_id };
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
  const nextSession = await login(client, code);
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
  expect(await source()).toEqual(before);
});
