import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CompleteDigitalUseNodeRequest, DigitalUseSceneResponse } from '@xiaoshuyin/contracts';
import type { StoredSceneRef } from '@xiaoshuyin/domain';
import { buildApp } from '../../apps/server/api/src/app.js';
import type { SafetyDrizzleTx } from '../../apps/server/api/src/db/drizzle-tx.js';
import { completeDigitalUseNodeResponse } from '../../apps/server/api/src/services/digital-use-node-response.js';
import { auth, commandHeaders } from '../setup/api.js';
import { createAdminPool } from '../setup/db.js';
import { createFamilyMemoryTestDatabase } from '../setup/family-memory-database.js';
import {
  a1001ResponseForTest,
  getScene,
  prepareA1001OwnerScene,
  type PreparedA1001OwnerScene,
} from '../support/family-memory-owner-source.js';

let closeDatabase: (() => Promise<void>) | undefined;
let app: FastifyInstance;
let httpApp: FastifyInstance;
let admin: pg.Pool;
let appPool: pg.Pool;
let migrator: pg.Client;

beforeAll(async () => {
  closeDatabase = await createFamilyMemoryTestDatabase();
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/(OPENAI|ANTHROPIC|LLM|RAG|EMBEDDING|MODEL_PROVIDER)/i.test(key))
  );
  app = await buildApp({ env });
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  // The existing owner fixture takes an inject-shaped transport. Send its
  // actual requests through the production listener on a loopback socket.
  httpApp = {
    async inject(request: {
      method: string;
      url: string;
      headers?: Record<string, string>;
      payload?: unknown;
    }) {
      const headers = new Headers(request.headers);
      headers.set('connection', 'close');
      if (request.payload !== undefined) headers.set('content-type', 'application/json');
      const response = await fetch(new URL(request.url, origin), {
        method: request.method,
        headers,
        body: request.payload === undefined ? undefined : JSON.stringify(request.payload),
      });
      const body = await response.text();
      return {
        statusCode: response.status,
        headers: Object.fromEntries(response.headers),
        body,
        json: () => JSON.parse(body),
      };
    },
  } as FastifyInstance;
  admin = createAdminPool();
  appPool = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
  migrator = new pg.Client({ connectionString: process.env['MIGRATION_DATABASE_URL'] });
  await migrator.connect();
});

afterAll(async () => {
  await Promise.all([migrator?.end(), appPool?.end(), admin?.end(), app?.close()]);
  await closeDatabase?.();
});

async function prepareScene(label: string, publishMemoryPolicy = false) {
  return prepareA1001OwnerScene(httpApp, migrator, label, { publishMemoryPolicy });
}

async function makeNodeCommand(
  fixture: PreparedA1001OwnerScene,
  nodeCode: string,
  response: Record<string, unknown>,
) {
  const scene = DigitalUseSceneResponse.parse(
    await getScene(httpApp, fixture.manager.token, fixture.caseId)
  );
  const node = scene.nodes.find((item) => item.nodeCode === nodeCode);
  if (!node) throw new Error(`Current scene does not contain ${nodeCode}`);
  return CompleteDigitalUseNodeRequest.parse({
    targetPersonId: fixture.targetPersonId,
    expectedCaseVersion: scene.caseVersion,
    expectedNodeRevision: node.revision,
    expectedScenePackageVersion: scene.scenePackageVersion,
    response,
  });
}

async function respondOverHttp(
  fixture: PreparedA1001OwnerScene,
  nodeCode: string,
  response: Record<string, unknown>,
) {
  const result = await httpApp.inject({
    method: 'POST',
    url: `/api/v1/cases/${fixture.caseId}/scene/nodes/${nodeCode}/responses`,
    headers: commandHeaders(fixture.manager.token, randomUUID()),
    payload: await makeNodeCommand(fixture, nodeCode, response),
  });
  expect(result.statusCode, result.body).toBe(200);
  return DigitalUseSceneResponse.parse(result.json());
}

function sleepKnownWithStudyUnknown() {
  const response = a1001ResponseForTest(false);
  return {
    ...response,
    functionalImpact: {
      ...response.functionalImpact,
      studyOrNecessaryAffairs: { state: 'UNKNOWN' },
    },
  };
}

async function holdTriageForCorrection(fixture: PreparedA1001OwnerScene) {
  await respondOverHttp(fixture, '01002', { state: 'KNOWN', selections: ['A'] });
  const held = await respondOverHttp(fixture, '01003', { state: 'KNOWN', selection: 'A' });
  expect(held.recovery?.correctionTargetNodeCode).toBe('A1001');
}

async function prepareCorrection(label: string, publishMemoryPolicy = false) {
  const fixture = await prepareScene(label, publishMemoryPolicy);
  await respondOverHttp(fixture, 'A1001', sleepKnownWithStudyUnknown());
  await holdTriageForCorrection(fixture);
  return fixture;
}

async function makeA1001Command(
  fixture: PreparedA1001OwnerScene,
  response: Record<string, unknown>,
) {
  return {
    ...await makeNodeCommand(fixture, 'A1001', response),
    actor: { accountId: fixture.manager.accountId, personId: fixture.manager.personId },
    familyId: fixture.familyId,
    caseId: fixture.caseId,
    nodeCode: 'A1001',
    idempotencyKey: randomUUID(),
  };
}

interface CompletionSource {
  readonly familyId: string;
  readonly caseId: string;
  readonly actorAccountId: string;
  readonly targetPersonId: string;
  readonly eventId: string;
  readonly scenePackageVersion: string;
  readonly nodeRevision: number;
  readonly outputRefs: readonly StoredSceneRef[];
}

async function readCompletionEvent(connection: pg.Pool | pg.PoolClient, eventId: string) {
  const { rows: [event] } = await connection.query<{
    id: string;
    family_id: string;
    case_id: string;
    actor_account_id: string;
    transaction_id: string;
    metadata: {
      nodeCode: string;
      nodeRevision: number;
      scenePackageVersion: string;
      outputRefs: StoredSceneRef[];
    };
  }>(`SELECT id, family_id, case_id, actor_account_id, xmin::text AS transaction_id, metadata
        FROM case_events WHERE id = $1 AND event_type = 'CASE_DIGITAL_USE_NODE_COMPLETED'`, [eventId]);
  return event;
}

describe('A1001 completion source shared with the queue transaction', () => {
  it.each([
    { path: 'initial', impact: false, destination: '01002' },
    { path: 'ordinary correction', impact: false, destination: 'A2001' },
    { path: 'A2003 correction', impact: true, destination: 'A2003' },
  ])('supplies the persisted event and output refs for $path', async ({ path, impact, destination }) => {
    const label = path.replaceAll(' ', '-');
    const fixture = path === 'initial' ? await prepareScene(label) : await prepareCorrection(label);
    const command = await makeA1001Command(fixture, a1001ResponseForTest(impact));
    const observed: CompletionSource[] = [];
    const options = {
      a1001CompletionProducer: async (client: pg.PoolClient, _tx: SafetyDrizzleTx, source: CompletionSource) => {
        const event = await readCompletionEvent(client, source.eventId);
        expect(event).toMatchObject({
          id: source.eventId,
          family_id: fixture.familyId,
          case_id: fixture.caseId,
          actor_account_id: fixture.manager.accountId,
          metadata: {
            nodeCode: 'A1001',
            nodeRevision: source.nodeRevision,
            scenePackageVersion: source.scenePackageVersion,
            outputRefs: source.outputRefs,
          },
        });
        expect(await readCompletionEvent(admin, source.eventId)).toBeUndefined();
        const { rows: assertions } = await client.query<{
          id: string; supersedes_id: string | null; transaction_id: string;
        }>(`SELECT id, supersedes_id, xmin::text AS transaction_id FROM assertions
              WHERE case_id = $1 AND source_person_id = $2 AND subject_person_id = $3
                AND content LIKE 'DUA:v1:a1001.impact.sleep:%'
                AND id = ANY($4::uuid[])`,
        [fixture.caseId, fixture.manager.personId, fixture.targetPersonId,
          source.outputRefs.filter((ref) => ref.type === 'ASSERTION').map((ref) => ref.id)]);
        expect(assertions).toHaveLength(1);
        expect(assertions[0]?.transaction_id).toBe(event?.transaction_id);
        expect(assertions[0]?.supersedes_id).toEqual(path === 'initial' ? null : expect.any(String));
        observed.push(source);
      },
    };

    const completed = await completeDigitalUseNodeResponse(appPool, command, options);
    expect(completed.currentNode?.nodeCode).toBe(destination);
    expect(observed).toHaveLength(1);
    const source = observed[0]!;
    expect(source).toMatchObject({
      familyId: fixture.familyId,
      caseId: fixture.caseId,
      actorAccountId: fixture.manager.accountId,
      targetPersonId: fixture.targetPersonId,
      nodeRevision: completed.nodes.find((node) => node.nodeCode === 'A1001')?.revision,
      scenePackageVersion: completed.scenePackageVersion,
    });
    expect(await readCompletionEvent(admin, source.eventId)).toBeDefined();
    const replay = await completeDigitalUseNodeResponse(appPool, command, options);
    expect(replay).toEqual(completed);
    expect(observed).toHaveLength(1);
  });
});

it('W-02 re-reads the same A2001 after a first-answer save failure and advances only on explicit caregiver intent', async () => {
  const fixture = await prepareScene('a2001-explicit');
  await respondOverHttp(fixture, 'A1001', a1001ResponseForTest(false));
  await respondOverHttp(fixture, '01002', { state: 'KNOWN', selections: ['A'] });
  const opened = await respondOverHttp(fixture, '01003', { state: 'KNOWN', selection: 'A' });
  expect(opened.currentNode?.nodeCode).toBe('A2001');

  const questionUrl = `/api/v1/cases/${fixture.caseId}/scene/nodes/A2001`;
  const readQuestion = () => httpApp.inject({
    method: 'GET',
    url: questionUrl,
    headers: auth(fixture.manager.token),
  });
  const firstQuestion = await readQuestion();
  expect(firstQuestion.statusCode).toBe(200);
  const challenge: unknown = firstQuestion.json().content.firstAnswerChallenge;
  expect(typeof challenge === 'string' && challenge.length > 0 && challenge.length <= 128).toBe(true);
  const submission = {
    method: 'POST' as const,
    url: `/api/v1/cases/${fixture.caseId}/messages`,
    headers: commandHeaders(fixture.manager.token, 'a2001-first-answer'),
    payload: { mode: 'DIALOGUE', content: 'I need time to consider.', firstAnswerChallenge: challenge },
  };
  const before = await admin.query('SELECT id FROM dialogue_messages WHERE case_id = $1', [fixture.caseId]);
  const fault = 'a2001_save_fault_' + randomUUID().replaceAll('-', '');
  await admin.query(`CREATE FUNCTION public.${fault}() RETURNS trigger LANGUAGE plpgsql AS $fault$
    BEGIN
      IF NEW.case_id = '${fixture.caseId}'::uuid THEN
        RAISE EXCEPTION 'A2001_TEST_SAVE_FAILURE' USING ERRCODE = 'XX000';
      END IF;
      RETURN NEW;
    END;
    $fault$;
    CREATE TRIGGER ${fault} BEFORE INSERT ON public.a2001_first_answer_links
      FOR EACH ROW EXECUTE FUNCTION public.${fault}();`);
  try {
    const failedSave = await httpApp.inject(submission);
    expect(failedSave.statusCode).toBe(500);
    expect(failedSave.headers.location).toBeUndefined();
    expect((await admin.query('SELECT id FROM dialogue_messages WHERE case_id = $1', [fixture.caseId])).rows)
      .toEqual(before.rows);
    const afterFailedSave = await readQuestion();
    expect(afterFailedSave.statusCode).toBe(200);
    expect(typeof afterFailedSave.json().content.firstAnswerChallenge === 'string').toBe(true);
    expect(DigitalUseSceneResponse.parse(
      await getScene(httpApp, fixture.manager.token, fixture.caseId)
    ).currentNode?.nodeCode).toBe('A2001');
  } finally {
    await admin.query(`DROP TRIGGER ${fault} ON public.a2001_first_answer_links;
      DROP FUNCTION public.${fault}();`);
  }
  const answer = await httpApp.inject(submission);
  expect(answer.statusCode).toBe(201);
  const receipt = answer.json();
  expect(receipt).toMatchObject({
    persisted: true,
    state: 'FAILED',
    error_code: 'DIALOGUE_RUNTIME_UNAVAILABLE',
    message_id: expect.any(String),
    run_id: expect.any(String),
  });
  const { rows: links } = await admin.query(
    'SELECT message_id FROM a2001_first_answer_links WHERE case_id = $1',
    [fixture.caseId]
  );
  expect(links).toEqual([{ message_id: receipt.message_id }]);

  const reread = await readQuestion();
  expect(reread.statusCode).toBe(200);
  const content = reread.json().content;
  expect(Object.hasOwn(content, 'firstAnswerChallenge')).toBe(false);
  expect(content.question.options).toEqual([{ value: 'GENERAL_ADVICE', label: '愿意去获得更多建议' }]);
  expect(content.explicitIntentSubmission).toMatchObject({
    when: 'USER_EXPLICITLY_STATES_INTENT',
    field: 'choice',
    acceptedValues: expect.arrayContaining(['CONTINUE_DIGITAL_USE']),
  });
  expect(DigitalUseSceneResponse.parse(
    await getScene(httpApp, fixture.manager.token, fixture.caseId)
  ).currentNode?.nodeCode).toBe('A2001');

  const advanced = await respondOverHttp(fixture, 'A2001', {
    [content.explicitIntentSubmission.field]: 'CONTINUE_DIGITAL_USE',
  });
  expect(advanced.currentNode?.nodeCode).toBe('A2003');
  expect(DigitalUseSceneResponse.parse(
    await getScene(httpApp, fixture.manager.token, fixture.caseId)
  ).currentNode?.nodeCode).toBe('A2003');
});
