import { buildIntakeFixtureApp, readIntakePublicationRef } from '../support/intake-publication.js';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CompleteDigitalUseNodeRequest, DigitalUseSceneResponse } from '@xiaoshuyin/contracts';
import type { StoredSceneRef } from '@xiaoshuyin/domain';
import { produceA1001FamilyMemory } from '../../apps/server/api/src/db/family-memory-queue.js';
import { admitFamilyMemoryFromA1001, purgeFamilyMemoryForTechnicalDeletion, readFamilyMemoryProjection } from '../../apps/server/api/src/services/family-memory.js';
import { authorizeFamilyMemoryA1001Producer, publishFamilyMemoryTechnicalPolicy } from '../support/family-memory-technical-scope.js';
import { withDrizzleRlsTransaction, type SafetyDrizzleTx } from '../../apps/server/api/src/db/drizzle-tx.js';
import { completeDigitalUseNodeResponse, type A1001CompletionSource as CompletionSource } from '../../apps/server/api/src/services/digital-use-node-response.js';
import { auth, commandHeaders } from '../setup/api.js';
import { createAdminPool } from '../setup/db.js';
import { createFamilyMemoryTestDatabase } from '../setup/family-memory-database.js';
import {
  a1001ResponseForTest,
  unresolvedA1001ResponseForTest,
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
  app = await buildIntakeFixtureApp({ env });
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
    payload: { ...await makeNodeCommand(fixture, nodeCode, response),
      ...await readIntakePublicationRef(httpApp, fixture.manager.token, fixture.caseId, nodeCode) },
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

const producerOptions = { a1001CompletionProducer: produceA1001FamilyMemory };

function memoryRequest(fixture: PreparedA1001OwnerScene) {
  return {
    pool: appPool,
    actor: { accountId: fixture.manager.accountId, personId: fixture.manager.personId },
    authorizationHeader: `Bearer ${fixture.manager.token}`,
    sessionSecret: process.env['SESSION_SECRET']!,
    caseId: fixture.caseId,
    targetPersonId: fixture.targetPersonId,
  };
}

async function authorizeProducer(fixture: PreparedA1001OwnerScene) {
  await authorizeFamilyMemoryA1001Producer(admin, {
    familyId: fixture.familyId,
    caseId: fixture.caseId,
    actorAccountId: fixture.manager.accountId,
    reporterPersonId: fixture.manager.personId,
    targetPersonId: fixture.targetPersonId,
  });
}

async function expectCommittedFamilyMemorySource(
  fixture: PreparedA1001OwnerScene,
  command: Awaited<ReturnType<typeof makeA1001Command>>,
  expectedKind: 'EXTRACT' | 'REBUILD' | 'CLEANUP',
  correctionExpectation?: { jobId: string; totalJobs: number; priorJobAssertionId?: string },
) {
  expect(command.expectedScenePackageVersion).toBe('v1');
  const { rows: jobCountRows } = await admin.query<{ count: number }>(
    `SELECT count(*)::int AS count
       FROM pgboss.job j JOIN case_events e ON e.id = (j.data->>'eventId')::uuid
      WHERE j.name = 'family-memory-a1001' AND e.case_id = $1`, [fixture.caseId],
  );
  expect(jobCountRows[0]?.count).toBe(correctionExpectation?.totalJobs ?? 1);
  const { rows } = await admin.query<{
    job_data: Record<string, unknown>;
    job_state: string;
    job_xid: string;
    event_id: string;
    assertion_id: string;
    supersedes_id: string | null;
    same_transaction: boolean;
    singleton_key_matches: boolean;
  }>(
    `SELECT j.data AS job_data, j.state AS job_state, j.xmin::text AS job_xid,
            e.id::text AS event_id, a.id::text AS assertion_id, a.supersedes_id,
            (e.xmin::text = j.xmin::text AND a.xmin::text = j.xmin::text
             AND receipt.xmin::text = j.xmin::text) AS same_transaction,
            (j.singleton_key = app.family_memory_a1001_job_key(
              e.id, a.id, e.family_id, e.case_id, e.actor_account_id,
              a.source_person_id, a.subject_person_id,
              e.metadata->>'scenePackageVersion', (e.metadata->>'nodeRevision')::int,
              $9, p.effective_from, p.effective_until
            )) AS singleton_key_matches
       FROM pgboss.job j
       JOIN case_events e ON e.id = (j.data->>'eventId')::uuid
        AND e.family_id = $2 AND e.case_id = $1 AND e.actor_account_id = $3
        AND e.event_type = 'CASE_DIGITAL_USE_NODE_COMPLETED'
        AND e.metadata->>'nodeCode' = 'A1001'
        AND (e.metadata->>'nodeRevision')::int = $7
        AND e.metadata->>'scenePackageVersion' = $8
       JOIN assertions a ON a.id = (j.data->>'assertionId')::uuid
        AND a.family_id = $2 AND a.case_id = $1
        AND a.source_person_id = $4 AND a.subject_person_id = $5
        AND a.rights_stopped IS FALSE AND a.source_message_id IS NULL
       JOIN idempotency_keys receipt ON receipt.actor_account_id = $3
        AND receipt.command_type = 'DIGITAL_USE_NODE_RESPONSE'
        AND receipt.idempotency_key = $6
       JOIN compliance_feature_policies p ON p.feature_code = 'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL'
        AND p.feature_contract_revision = 'v1'
        AND p.effective_from <= j.created_on
        AND (p.effective_until IS NULL OR p.effective_until > j.created_on)
      WHERE j.name = 'family-memory-a1001'
        AND ($10::uuid IS NULL OR j.id = $10::uuid)
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(e.metadata->'outputRefs') ref
           WHERE ref->>'type' = 'ASSERTION' AND ref->>'id' = a.id::text
        )`,
    [
      fixture.caseId, fixture.familyId, fixture.manager.accountId, fixture.manager.personId,
      fixture.targetPersonId, command.idempotencyKey, command.expectedNodeRevision + 1,
      command.expectedScenePackageVersion, expectedKind, correctionExpectation?.jobId ?? null,
    ],
  );
  expect(rows).toHaveLength(1);
  const committed = rows[0]!;
  expect(committed.job_state).toBe('created');
  expect(Object.keys(committed.job_data).sort()).toEqual(['assertionId', 'eventId', 'kind']);
  expect(committed.job_data).toEqual({
    kind: expectedKind,
    eventId: committed.event_id,
    assertionId: committed.assertion_id,
  });
  expect(committed.same_transaction).toBe(true);
  expect(committed.singleton_key_matches).toBe(true);
  const scope = [fixture.familyId, fixture.caseId, fixture.manager.personId, fixture.targetPersonId];
  if (expectedKind === 'EXTRACT') {
    const { rows: generations } = await admin.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM derived_memories
        WHERE family_id = $1 AND case_id = $2
          AND reporter_person_id = $3 AND subject_person_id = $4`, scope,
    );
    expect(generations[0]?.count).toBe(0);
    if (!correctionExpectation) {
      expect(committed.supersedes_id).toBeNull();
      return;
    }
    expect(committed.supersedes_id).toEqual(expect.any(String));
    if (correctionExpectation.priorJobAssertionId !== undefined) {
      expect(committed.supersedes_id).toBe(correctionExpectation.priorJobAssertionId);
    }
    const { rows: priorEvents } = await admin.query<{ count: number }>(
      `SELECT count(*)::int AS count
         FROM assertions prior
         JOIN case_events prev ON prev.family_id = $2 AND prev.case_id = $1
          AND prev.actor_account_id = $3 AND prev.id <> $5
          AND prev.event_type = 'CASE_DIGITAL_USE_NODE_COMPLETED'
          AND prev.metadata->>'nodeCode' = 'A1001'
         JOIN jsonb_array_elements(prev.metadata->'outputRefs') ref
          ON ref->>'type' = 'ASSERTION' AND ref->>'id' = prior.id::text
        WHERE prior.id = $4 AND prior.family_id = $2 AND prior.case_id = $1
          AND prior.source_person_id = $6 AND prior.subject_person_id = $7
          AND prior.rights_stopped IS FALSE AND prior.source_message_id IS NULL`,
      [
        fixture.caseId, fixture.familyId, fixture.manager.accountId,
        committed.supersedes_id, committed.event_id, fixture.manager.personId,
        fixture.targetPersonId,
      ],
    );
    expect(priorEvents[0]?.count).toBe(1);
    return;
  }
  expect(committed.supersedes_id).toEqual(expect.any(String));
  const { rows: predecessors } = await admin.query<{ xid: string; source_id: string | null }>(
    `SELECT m.xmin::text AS xid, l.source_id
       FROM derived_memories m
       LEFT JOIN memory_source_links l ON l.memory_id = m.memory_id
        AND l.version = m.version AND l.family_id = m.family_id
        AND l.case_id = m.case_id AND l.reporter_person_id = m.reporter_person_id
        AND l.subject_person_id = m.subject_person_id
        AND l.source_kind = 'EVIDENCE_ASSERTION' AND l.source_id = $5
      WHERE m.family_id = $1 AND m.case_id = $2
        AND m.reporter_person_id = $3 AND m.subject_person_id = $4
        AND m.state = 'INVALIDATED'`, [...scope, committed.supersedes_id],
  );
  expect(predecessors).toEqual([{ xid: committed.job_xid, source_id: committed.supersedes_id }]);
}

async function memoryJobs(caseId: string) {
  const { rows } = await admin.query<{
    id: string;
    state: string;
    data: { kind: string; eventId: string; assertionId: string };
    xid: string;
  }>(`SELECT j.id, j.state, j.data, j.xmin::text AS xid
        FROM pgboss.job j JOIN case_events e ON e.id = (j.data->>'eventId')::uuid
       WHERE j.name = 'family-memory-a1001' AND e.case_id = $1`, [caseId]);
  return rows;
}

// Observe a real cleanup transaction after pg-boss complete and before its
// standalone COMMIT. No SQL result or job is synthesized by this probe.
async function observeCleanupCommit<T>(
  run: () => Promise<T>,
  atCommit: (client: pg.Client, commit: () => Promise<unknown>) => Promise<unknown>,
) {
  const query = pg.Client.prototype.query;
  let worker: pg.Client | undefined;
  let observed = false;
  const probe = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (
    this: pg.Client, ...args: Parameters<typeof query>
  ) {
    const statement = args[0];
    const text = typeof statement === 'string' ? statement : (statement as { text?: string })?.text;
    if (text?.includes('SELECT app.cleanup_family_memory_a1001(')) worker = this;
    if (this === worker && text?.trim().toUpperCase() === 'COMMIT' && !observed) {
      observed = true;
      return atCommit(this, () => Promise.resolve(Reflect.apply(query, this, args))) as never;
    }
    return Reflect.apply(query, this, args);
  } as typeof query);
  try {
    return await run();
  } finally {
    probe.mockRestore();
    expect(observed).toBe(true);
  }
}

async function withCleanupWorker(
  fixture: PreparedA1001OwnerScene,
  verify: (pool: pg.Pool, run: (pool: pg.Pool) => Promise<'COMPLETED' | 'IDLE'>) => Promise<void>,
) {
  const role = 'cleanup_' + randomUUID().replaceAll('-', '');
  const url = new URL(process.env['TEST_ADMIN_DATABASE_URL']!);
  url.username = role;
  url.password = randomUUID();
  await admin.query(`CREATE ROLE "${role}" LOGIN NOINHERIT NOBYPASSRLS PASSWORD '${url.password}'`);
  const service = new pg.Pool({ connectionString: url.toString() });
  try {
    await admin.query('SELECT app.install_family_memory_cleanup_worker($1::regrole)', [role]);
    const { runFamilyMemoryCleanup } = await import('../../apps/server/api/src/worker/family-memory-a1001-cleanup.js');
    expect(await runFamilyMemoryCleanup(service)).toBe('IDLE');
    const binding = await admin.query(`
      INSERT INTO app.family_memory_cleanup_grants
        (job_id, job_key, login_oid, family_id, case_id, actor_account_id, reporter_person_id, target_person_id, expires_at)
      SELECT j.id, j.singleton_key, $1::regrole, t.*, clock_timestamp() + interval '1 minute'
        FROM pgboss.job j JOIN case_events e ON j.data->>'eventId'=e.id::text
        JOIN app.family_memory_a1001_technical_scopes t ON t.case_id=e.case_id
       WHERE j.name='family-memory-a1001' AND e.case_id=$2 AND j.data->>'kind'='CLEANUP'`,
      [role, fixture.caseId]);
    expect(binding.rowCount).toBe(1);
    await verify(service, runFamilyMemoryCleanup);
  } finally {
    await service.end();
    await admin.query(`DROP OWNED BY "${role}"; DROP ROLE "${role}"`);
  }
}

async function prepareCleanupJob(label: string, publish = true) {
  const fixture = await prepareCorrection(label, publish);
  await authorizeProducer(fixture);
  const admission = await admitFamilyMemoryFromA1001(memoryRequest(fixture));
  const command = await makeA1001Command(fixture, unresolvedA1001ResponseForTest('UNKNOWN'));
  const receipt = await completeDigitalUseNodeResponse(appPool, command, producerOptions);
  const jobs = await memoryJobs(fixture.caseId);
  expect(jobs).toMatchObject([{ state: 'created', data: { kind: 'CLEANUP' } }]);
  return { fixture, admission, command, receipt, job: jobs[0]! };
}

describe('A1001 dedicated pg-boss producer', () => {
  it.each([
    { path: 'initial false', impact: false, correction: false, destination: '01002' },
    { path: 'initial true', impact: true, correction: false, destination: '01002' },
    { path: 'ordinary correction', impact: false, correction: true, destination: 'A2001' },
    { path: 'A2003 correction', impact: true, correction: true, destination: 'A2003' },
  ])('commits $path with the source, audit, receipt and exact job in one transaction', async ({
    path, impact, correction, destination,
  }) => {
    const label = `queue-${path.replaceAll(' ', '-')}`;
    const fixture = correction ? await prepareCorrection(label, true) : await prepareScene(label, true);
    await authorizeProducer(fixture);
    if (correction) {
      await admitFamilyMemoryFromA1001(memoryRequest(fixture));
      expect((await readFamilyMemoryProjection(memoryRequest(fixture))).status).toBe('PRESENT');
    }
    const command = await makeA1001Command(fixture, a1001ResponseForTest(impact));
    const result = await completeDigitalUseNodeResponse(appPool, command, {
      a1001CompletionProducer: async (client, tx, source) => {
        await produceA1001FamilyMemory(client, tx, source);
        await produceA1001FamilyMemory(client, tx, source);
        expect(await memoryJobs(fixture.caseId)).toEqual([]);
      },
    });
    expect(result.currentNode?.nodeCode).toBe(destination);
    const jobs = await memoryJobs(fixture.caseId);
    expect(jobs).toHaveLength(1);
    const job = jobs[0]!;
    expect(job.state).toBe('created');
    expect(job.data).toEqual({
      kind: correction ? 'REBUILD' : 'EXTRACT',
      eventId: expect.any(String),
      assertionId: expect.any(String),
    });
    const event = await readCompletionEvent(admin, job.data.eventId);
    expect(event?.metadata).toMatchObject({ nodeCode: 'A1001', nodeRevision: command.expectedNodeRevision + 1 });
    expect(event?.metadata.outputRefs).toContainEqual({ type: 'ASSERTION', id: job.data.assertionId });
    const { rows: [persisted] } = await admin.query(
      `SELECT a.xmin::text AS assertion_xid, a.content, a.supersedes_id,
              audit.xmin::text AS audit_xid, receipt.xmin::text AS receipt_xid
         FROM assertions a
         JOIN business_audit_events audit ON audit.resource_id = a.case_id
          AND audit.event_type = 'DIGITAL_USE_NODE_COMPLETED'
          AND audit.metadata->>'nodeCode' = 'A1001'
          AND audit.metadata->'nodeRevision' = to_jsonb($2::integer)
         JOIN idempotency_keys receipt ON receipt.actor_account_id = audit.actor_account_id
          AND receipt.command_type = 'DIGITAL_USE_NODE_RESPONSE'
          AND receipt.idempotency_key = $3
        WHERE a.id = $1`,
      [job.data.assertionId, event?.metadata.nodeRevision, command.idempotencyKey],
    );
    expect(persisted).toMatchObject({
      assertion_xid: job.xid,
      audit_xid: job.xid,
      receipt_xid: job.xid,
      supersedes_id: correction ? expect.any(String) : null,
    });
    expect(persisted.content).toMatch(/^DUA:v1:a1001\.impact\.sleep:/);
    expect(JSON.parse(persisted.content.slice('DUA:v1:a1001.impact.sleep:'.length))).toEqual({ state: 'KNOWN', impacted: impact });
    expect(event?.transaction_id).toBe(job.xid);
    if (correction) {
      const { rows } = await admin.query(
        `SELECT m.state, m.xmin::text AS xid, l.source_id
           FROM derived_memories m JOIN memory_source_links l USING (memory_id, version)
          WHERE m.case_id = $1`, [fixture.caseId],
      );
      expect(rows).toEqual([{ state: 'INVALIDATED', xid: job.xid, source_id: persisted.supersedes_id }]);
      expect((await readFamilyMemoryProjection(memoryRequest(fixture))).status).toBe('STALE');
    }
    await expectCommittedFamilyMemorySource(fixture, command, correction ? 'REBUILD' : 'EXTRACT');
    await expect(completeDigitalUseNodeResponse(appPool, command, producerOptions)).resolves.toEqual(result);
    expect(await memoryJobs(fixture.caseId)).toEqual(jobs);
  });

  it.each([
    { path: 'without authorization', wrongTarget: false },
    { path: 'with a wrong target', wrongTarget: true },
  ])('completes to 01002 without enqueuing a job $path', async ({ path, wrongTarget }) => {
    const label = `queue-denied-${path.replaceAll(' ', '-')}`;
    if (!wrongTarget) {
      const other = await prepareScene(`${label}-other`, true);
      await authorizeProducer(other);
    }
    const fixture = await prepareScene(label, true);
    if (wrongTarget) {
      await authorizeFamilyMemoryA1001Producer(admin, {
        familyId: fixture.familyId,
        caseId: fixture.caseId,
        actorAccountId: fixture.manager.accountId,
        reporterPersonId: fixture.manager.personId,
        targetPersonId: randomUUID(),
      });
    }
    const command = await makeA1001Command(fixture, a1001ResponseForTest(true));
    let producerRuns = 0;
    const observer: typeof producerOptions = {
      a1001CompletionProducer: async (client, tx, source) => {
        await produceA1001FamilyMemory(client, tx, source);
        producerRuns += 1;
      },
    };
    const result = await completeDigitalUseNodeResponse(appPool, command, observer);
    expect(result.currentNode?.nodeCode).toBe('01002');
    expect(producerRuns).toBe(1);
    expect(await memoryJobs(fixture.caseId)).toEqual([]);
    await expect(completeDigitalUseNodeResponse(appPool, command, observer)).resolves.toEqual(result);
    expect(producerRuns).toBe(1);
    expect(await memoryJobs(fixture.caseId)).toEqual([]);
  });

  it.each([
    { label: 'queue-correction-without-prior-job', pendingExtract: false },
    { label: 'queue-correction-with-pending-extract', pendingExtract: true },
  ])('adds one superseding EXTRACT for $label without a derived generation', async ({
    label, pendingExtract,
  }) => {
    const fixture = pendingExtract
      ? await prepareScene(label, true)
      : await prepareCorrection(label, true);
    await authorizeProducer(fixture);
    if (pendingExtract) {
      const first = await makeA1001Command(fixture, sleepKnownWithStudyUnknown());
      await completeDigitalUseNodeResponse(appPool, first, producerOptions);
      const initialJobs = await memoryJobs(fixture.caseId);
      expect(initialJobs).toHaveLength(1);
      expect(initialJobs[0]!).toMatchObject({ state: 'created', data: { kind: 'EXTRACT' } });
      await holdTriageForCorrection(fixture);
    }
    const oldJobs = await memoryJobs(fixture.caseId);
    expect(oldJobs).toHaveLength(pendingExtract ? 1 : 0);
    const command = await makeA1001Command(fixture, a1001ResponseForTest(true));
    const result = await completeDigitalUseNodeResponse(appPool, command, producerOptions);
    expect(result.currentNode?.nodeCode).toBe('A2003');
    const jobsAfter = await memoryJobs(fixture.caseId);
    expect(jobsAfter).toHaveLength(oldJobs.length + 1);
    expect(jobsAfter).toEqual(expect.arrayContaining(oldJobs));
    const addedJobs = jobsAfter.filter((job) => !oldJobs.some((old) => old.id === job.id));
    expect(addedJobs).toHaveLength(1);
    const addedJob = addedJobs[0]!;
    expect(addedJob.state).toBe('created');
    expect(Object.keys(addedJob.data).sort()).toEqual(['assertionId', 'eventId', 'kind']);
    expect(addedJob.data).toEqual({
      kind: 'EXTRACT',
      eventId: expect.any(String),
      assertionId: expect.any(String),
    });
    const correctionExpectation = pendingExtract
      ? {
        jobId: addedJob.id,
        totalJobs: jobsAfter.length,
        priorJobAssertionId: oldJobs[0]!.data.assertionId,
      }
      : { jobId: addedJob.id, totalJobs: jobsAfter.length };
    await expectCommittedFamilyMemorySource(fixture, command, 'EXTRACT', correctionExpectation);
    await expect(completeDigitalUseNodeResponse(appPool, command, producerOptions)).resolves.toEqual(result);
    const replayedJobs = await memoryJobs(fixture.caseId);
    expect(replayedJobs).toHaveLength(jobsAfter.length);
    expect(replayedJobs).toEqual(expect.arrayContaining(jobsAfter));
  });

  it.each(['UNKNOWN', 'NOT_COLLECTED', 'DECLINED', 'NOT_APPLICABLE'])(
    'does not enqueue %s without a dependent generation',
    async (state) => {
      const fixture = await prepareScene(`queue-empty-${state}`, true);
      await authorizeProducer(fixture);
      const command = await makeA1001Command(fixture, unresolvedA1001ResponseForTest(state));
      await completeDigitalUseNodeResponse(appPool, command, producerOptions);
      expect(await memoryJobs(fixture.caseId)).toEqual([]);
    },
  );

  it.each(['UNKNOWN', 'DECLINED', 'NOT_COLLECTED', 'NOT_APPLICABLE'] as const)(
    'cleans up the exact predecessor for %s sleep and preserves another Case generation', async (state) => {
      const fixture = await prepareCorrection(`queue-cleanup-${state}`, true);
      const unrelated = await prepareCorrection(`queue-unrelated-${state}`, false);
      await authorizeProducer(fixture);
      await admitFamilyMemoryFromA1001(memoryRequest(fixture));
      await admitFamilyMemoryFromA1001(memoryRequest(unrelated));
      const command = await makeA1001Command(fixture, unresolvedA1001ResponseForTest(state));
      expect((await readFamilyMemoryProjection(memoryRequest(fixture))).status).toBe('PRESENT');
      const receipt = await completeDigitalUseNodeResponse(appPool, command, producerOptions);
      expect(await memoryJobs(fixture.caseId)).toMatchObject([{ data: { kind: 'CLEANUP' } }]);
      expect(await memoryJobs(unrelated.caseId)).toEqual([]);
      await expectCommittedFamilyMemorySource(fixture, command, 'CLEANUP');
      expect((await admin.query(
        'SELECT case_id, state FROM derived_memories WHERE case_id = ANY($1::uuid[])',
        [[fixture.caseId, unrelated.caseId]],
      )).rows).toEqual(expect.arrayContaining([
        { case_id: fixture.caseId, state: 'INVALIDATED' },
        { case_id: unrelated.caseId, state: 'CURRENT' },
      ]));
      const before = await readCommandPersistence(fixture, command.idempotencyKey);
      await withCleanupWorker(fixture, async (service, runFamilyMemoryCleanup) => {
        await expect(service.query('SELECT content FROM derived_memories')).rejects.toMatchObject({ code: '42501' });
        await expect(appPool.query('SELECT app.cleanup_family_memory_a1001($1,0)', [randomUUID()]))
          .rejects.toMatchObject({ code: '42501' });
        await admin.query('UPDATE app.family_memory_cleanup_grants SET revoked_at=now() WHERE case_id=$1', [fixture.caseId]);
        expect(await runFamilyMemoryCleanup(service)).toBe('IDLE');
        await admin.query('UPDATE app.family_memory_cleanup_grants SET revoked_at=NULL WHERE case_id=$1', [fixture.caseId]);
        if (state === 'UNKNOWN') {
          await expect(observeCleanupCommit(() => runFamilyMemoryCleanup(service), async (client, commit) => {
            await client.query('SET CONSTRAINTS ALL IMMEDIATE');
            return commit();
          })).rejects.toMatchObject({ cause: { message: 'FAMILY_MEMORY_FINAL_COMMIT_REQUIRED' } });
        }
        if (state === 'UNKNOWN') {
          await admin.query(`
            CREATE FUNCTION app.reject_cleanup_commit() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN RAISE EXCEPTION 'TEST_CLEANUP_COMMIT_FAILED'; END $$;
            CREATE CONSTRAINT TRIGGER reject_cleanup_commit AFTER UPDATE ON app.family_memory_cleanup_grants
            DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.reject_cleanup_commit()`);
          try {
            await expect(runFamilyMemoryCleanup(service)).rejects.toThrow(/TEST_CLEANUP_COMMIT_FAILED|commit/i);
            expect((await admin.query(`
              SELECT m.state, j.state AS job, j.retry_count, g.cleaned_at FROM derived_memories m
              JOIN app.family_memory_cleanup_grants g ON g.case_id=m.case_id
              JOIN pgboss.job j ON j.id=g.job_id WHERE m.case_id=$1`, [fixture.caseId])).rows)
              .toEqual([{ state: 'INVALIDATED', job: 'created', retry_count: 0, cleaned_at: null }]);
          } finally {
            await admin.query('DROP TRIGGER reject_cleanup_commit ON app.family_memory_cleanup_grants; DROP FUNCTION app.reject_cleanup_commit()');
          }
        }
        if (state === 'DECLINED') {
          await admin.query(`
            CREATE FUNCTION app.expire_cleanup_grant() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN NEW.expires_at := clock_timestamp(); RETURN NEW; END $$;
            CREATE TRIGGER expire_cleanup_grant BEFORE UPDATE OF cleaned_at ON app.family_memory_cleanup_grants
            FOR EACH ROW EXECUTE FUNCTION app.expire_cleanup_grant()`);
          try {
            await expect(runFamilyMemoryCleanup(service)).rejects.toThrow('FAMILY_MEMORY_CLEANUP_NOT_SETTLED');
            expect((await admin.query('SELECT state FROM derived_memories WHERE case_id=$1', [fixture.caseId])).rows)
              .toEqual([{ state: 'INVALIDATED' }]);
          } finally {
            await admin.query('DROP TRIGGER expire_cleanup_grant ON app.family_memory_cleanup_grants; DROP FUNCTION app.expire_cleanup_grant()');
          }
        }
        const results = await Promise.all([runFamilyMemoryCleanup(service), runFamilyMemoryCleanup(service)]);
        expect(results.sort()).toEqual(['COMPLETED', 'IDLE']);
        expect(await runFamilyMemoryCleanup(service)).toBe('IDLE');
        expect((await admin.query(`
          SELECT m.state, m.content, j.state AS job, NOT EXISTS (
            SELECT FROM memory_source_links l WHERE (l.memory_id,l.version)=(m.memory_id,m.version)
          ) AS empty FROM derived_memories m JOIN app.family_memory_cleanup_grants g
          ON (g.memory_id,g.version,g.cleaned_at)=(m.memory_id,m.version,m.purged_at)
          JOIN pgboss.job j ON j.id=g.job_id AND j.singleton_key=g.job_key
          WHERE m.case_id=$1`, [fixture.caseId])).rows).toEqual([
          { state: 'PURGED', content: { purged: true }, job: 'completed', empty: true },
        ]);
        const proof = async () => (await admin.query(`
          SELECT g.cleaned_at::text AS stamp, g.attempt, j.retry_count FROM app.family_memory_cleanup_grants g
          JOIN pgboss.job j ON j.id=g.job_id WHERE g.case_id=$1`, [fixture.caseId])).rows;
        const original = await proof();
        expect(original).toEqual([{ stamp: expect.any(String), attempt: 0, retry_count: 0 }]);
        await admin.query(`
          UPDATE pgboss.job j SET state='retry',completed_on=NULL,start_after=clock_timestamp()
          FROM app.family_memory_cleanup_grants g WHERE j.name='family-memory-a1001'
            AND g.job_id=j.id AND g.case_id=$1 AND j.state='completed'`, [fixture.caseId]);
        expect(await runFamilyMemoryCleanup(service)).toBe('COMPLETED');
        expect(await proof()).toEqual([{ stamp: original[0].stamp, attempt: 1, retry_count: 1 }]);
        await expect(completeDigitalUseNodeResponse(appPool, command, producerOptions)).resolves.toEqual(receipt);
        expect(await readCommandPersistence(fixture, command.idempotencyKey)).toEqual(before);
      });
      expect((await readFamilyMemoryProjection(memoryRequest(unrelated))).status).toBe('PRESENT');
    },
  );
});

async function readCommandPersistence(fixture: PreparedA1001OwnerScene, key: string) {
  const { rows: [snapshot] } = await admin.query(
    `SELECT
       (SELECT count(*)::int FROM assertions WHERE case_id = $1) AS assertions,
       (SELECT count(*)::int FROM case_events WHERE case_id = $1) AS events,
       (SELECT count(*)::int FROM business_audit_events WHERE resource_id = $1) AS audits,
       (SELECT count(*)::int FROM idempotency_keys WHERE actor_account_id = $2 AND idempotency_key = $3) AS receipts,
       (SELECT version FROM cases WHERE id = $1) AS case_version,
       (SELECT jsonb_agg(jsonb_build_array(node_code, status, revision) ORDER BY node_code)
          FROM scene_node_states WHERE case_id = $1) AS nodes`,
    [fixture.caseId, fixture.manager.accountId, key],
  );
  return snapshot;
}

describe('A1001 queue failure boundaries', () => {
  it.each(['invalidation', 'queue write', 'missing equivalent', 'private payload field'] as const)(
    'rolls back the complete A2003 handoff on %s and retries with the original key',
    async (boundary) => {
      const fixture = await prepareCorrection(`queue-rollback-${boundary.replaceAll(' ', '-')}`, true);
      await authorizeProducer(fixture);
      await admitFamilyMemoryFromA1001(memoryRequest(fixture));
      const command = await makeA1001Command(fixture, a1001ResponseForTest(true));
      const before = await readCommandPersistence(fixture, command.idempotencyKey);
      const { rows: [partition] } = await admin.query<{ table_name: string }>(
        "SELECT table_name FROM pgboss.queue WHERE name = 'family-memory-a1001'",
      );
      expect(partition?.table_name).toMatch(/^j[0-9a-f]{56}$/);
      const table = boundary === 'invalidation' ? 'public.derived_memories' : `pgboss."${partition!.table_name}"`;
      const operation = boundary === 'invalidation' ? 'UPDATE' : 'INSERT';
      const triggerEffects = {
        invalidation: "RAISE EXCEPTION 'test rejected A1001 write';",
        'queue write': "RAISE EXCEPTION 'test rejected A1001 write';",
        'missing equivalent': 'RETURN NULL;',
        'private payload field': `NEW.data := NEW.data || '{"private":"synthetic text"}'::jsonb; RETURN NEW;`,
      };
      const effect = triggerEffects[boundary];
      await admin.query(`CREATE FUNCTION app.test_reject_a1001_write() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN ${effect} END $$`);
      try {
        await admin.query(`CREATE TRIGGER test_reject_a1001_write BEFORE ${operation} ON ${table}
          FOR EACH ROW EXECUTE FUNCTION app.test_reject_a1001_write()`);
        try {
          const expected = boundary === 'missing equivalent' ? 'FAMILY_MEMORY_A1001_JOB_NOT_EQUIVALENT' : 'test rejected A1001 write';
          const operationResult = completeDigitalUseNodeResponse(appPool, command, producerOptions);
          if (boundary === 'queue write') {
            await expect(operationResult).rejects.toMatchObject({ cause: { message: expected } });
          } else if (boundary === 'private payload field') {
            await expect(operationResult).rejects.toMatchObject({ cause: { code: '42501' } });
          } else {
            await expect(operationResult).rejects.toThrow(expected);
          }
          expect(await readCommandPersistence(fixture, command.idempotencyKey)).toEqual(before);
          expect(await memoryJobs(fixture.caseId)).toEqual([]);
          expect((await readFamilyMemoryProjection(memoryRequest(fixture))).status).toBe('PRESENT');
        } finally {
          await admin.query(`DROP TRIGGER test_reject_a1001_write ON ${table}`);
        }
      } finally {
        await admin.query('DROP FUNCTION app.test_reject_a1001_write()');
      }
      const retry = await completeDigitalUseNodeResponse(appPool, command, producerOptions);
      expect(retry.currentNode?.nodeCode).toBe('A2003');
      expect(await memoryJobs(fixture.caseId)).toMatchObject([{ data: { kind: 'REBUILD' } }]);
      const committed = await readCommandPersistence(fixture, command.idempotencyKey);
      expect(committed.receipts).toBe(1);

      const [job] = await memoryJobs(fixture.caseId);
      await admin.query("UPDATE pgboss.job SET state = 'failed' WHERE name = 'family-memory-a1001' AND id = $1", [job?.id]);
      await expect(completeDigitalUseNodeResponse(appPool, command, producerOptions)).resolves.toEqual(retry);
      expect(await memoryJobs(fixture.caseId)).toMatchObject([{ state: 'failed' }]);
      expect(await readCommandPersistence(fixture, command.idempotencyKey)).toEqual(committed);
    },
  );
});

it('continues default HTTP and unscoped command execution when the Memory queue cannot insert', async () => {
  const ordinary = await prepareScene('queue-default', true);
  const unscoped = await prepareScene('queue-unscoped');
  const { rows: [partition] } = await admin.query<{ table_name: string }>(
    "SELECT table_name FROM pgboss.queue WHERE name = 'family-memory-a1001'",
  );
  expect(partition?.table_name).toMatch(/^j[0-9a-f]{56}$/);
  const table = `pgboss."${partition!.table_name}"`;
  await admin.query(`CREATE FUNCTION app.test_stop_a1001_queue() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'isolated queue unavailable'; END $$`);
  try {
    await admin.query(`CREATE TRIGGER test_stop_a1001_queue BEFORE INSERT ON ${table}
      FOR EACH ROW EXECUTE FUNCTION app.test_stop_a1001_queue()`);
    try {
      expect((await respondOverHttp(ordinary, 'A1001', a1001ResponseForTest(true))).currentNode?.nodeCode).toBe('01002');
      const command = await makeA1001Command(unscoped, a1001ResponseForTest(true));
      expect((await completeDigitalUseNodeResponse(appPool, command, producerOptions)).currentNode?.nodeCode).toBe('01002');
      expect(await memoryJobs(ordinary.caseId)).toEqual([]);
      expect(await memoryJobs(unscoped.caseId)).toEqual([]);
    } finally {
      await admin.query(`DROP TRIGGER test_stop_a1001_queue ON ${table}`);
    }
  } finally {
    await admin.query('DROP FUNCTION app.test_stop_a1001_queue()');
  }
});

it('serializes concurrent receipt reuse and rejects an old producer input after technical authorization ends', async () => {
  const fixture = await prepareScene('queue-concurrent', true);
  await authorizeProducer(fixture);
  const command = await makeA1001Command(fixture, a1001ResponseForTest(true));
  const observed: CompletionSource[] = [];
  const options = {
    a1001CompletionProducer: async (client: pg.PoolClient, tx: SafetyDrizzleTx, source: CompletionSource) => {
      await produceA1001FamilyMemory(client, tx, source);
      observed.push(source);
    },
  };
  const [successful, replay] = await Promise.all([
    completeDigitalUseNodeResponse(appPool, command, options),
    completeDigitalUseNodeResponse(appPool, command, options),
  ]);
  expect(replay).toEqual(successful);
  expect(observed).toHaveLength(1);
  const [source] = observed;
  const jobs = await memoryJobs(fixture.caseId);
  expect(jobs).toHaveLength(1);
  await admitFamilyMemoryFromA1001(memoryRequest(fixture));
  expect((await readFamilyMemoryProjection(memoryRequest(fixture))).status).toBe('PRESENT');

  await publishFamilyMemoryTechnicalPolicy(migrator, {
    policyOverrides: { generatedContentLabelRule: 'REQUIRED' },
  });
  await expect(readFamilyMemoryProjection(memoryRequest(fixture))).rejects.toMatchObject({
    code: 'FAMILY_MEMORY_POLICY_BLOCKED',
  });
  await expect(admitFamilyMemoryFromA1001(memoryRequest(fixture))).rejects.toMatchObject({
    code: 'FAMILY_MEMORY_POLICY_BLOCKED',
  });
  await expect(completeDigitalUseNodeResponse(appPool, command, options)).resolves.toEqual(successful);
  await expect(withDrizzleRlsTransaction(appPool, {
    accountId: fixture.manager.accountId, personId: fixture.manager.personId,
    familyId: fixture.familyId, purpose: 'FAMILY_MANAGEMENT',
  }, (tx, client) => produceA1001FamilyMemory(client, tx, source!))).rejects.toMatchObject({ code: 'P0002' });
  expect(await memoryJobs(fixture.caseId)).toEqual(jobs);
});

it('keeps a Safety-held A1001 out of the producer even in an authorized technical scope', async () => {
  const fixture = await prepareScene('queue-held', true);
  await authorizeProducer(fixture);
  const command = await makeA1001Command(fixture, a1001ResponseForTest(true));
  await admin.query("UPDATE cases SET status = 'SAFETY_HOLD' WHERE id = $1", [fixture.caseId]);
  let producerCalls = 0;
  await expect(completeDigitalUseNodeResponse(appPool, command, {
    a1001CompletionProducer: async (client, tx, source) => {
      producerCalls++;
      await produceA1001FamilyMemory(client, tx, source);
    },
  })).rejects.toMatchObject({ code: 'SAFETY_HOLD_BLOCKED' });
  expect(producerCalls).toBe(0);
  expect(await memoryJobs(fixture.caseId)).toEqual([]);
});

describe('A1001 authorization at transaction settlement', () => {
  it.each(['blocked', 'allowed successor'] as const)(
    'rolls back when the original policy expires after receipt insertion with a %s',
    async (successor) => {
      const label = successor.replaceAll(' ', '-');
      const fixture = await prepareCorrection(`queue-commit-${label}`, true);
      const unrelated = await prepareScene(`queue-commit-unrelated-${label}`);
      await authorizeProducer(fixture);
      await admitFamilyMemoryFromA1001(memoryRequest(fixture));
      const command = await makeA1001Command(fixture, a1001ResponseForTest(true));
      const before = await readCommandPersistence(fixture, command.idempotencyKey);
      const { rows: [clock] } = await admin.query<{ cutoff: Date }>(
        "SELECT clock_timestamp() + interval '1.5 seconds' AS cutoff",
      );
      const cutoff = clock!.cutoff;
      await publishFamilyMemoryTechnicalPolicy(migrator, {
        effectiveFrom: cutoff,
        ...(successor === 'blocked' ? { policyOverrides: { generatedContentLabelRule: 'REQUIRED' } } : {}),
      });
      const barrier = await admin.connect();
      const lockKey = randomUUID();
      try {
        await barrier.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [lockKey]);
        await admin.query(`
          CREATE FUNCTION app.test_a1001_settlement_pause() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            IF NEW.idempotency_key = '${command.idempotencyKey}' THEN
              PERFORM pg_advisory_xact_lock(hashtextextended('${lockKey}', 0));
            END IF;
            RETURN NEW;
          END $$;
          CREATE TRIGGER test_a1001_settlement_pause AFTER INSERT ON public.idempotency_keys
          FOR EACH ROW EXECUTE FUNCTION app.test_a1001_settlement_pause()
        `);
        try {
          let backend: number | undefined;
          const completing = completeDigitalUseNodeResponse(appPool, command, {
            a1001CompletionProducer: async (client, tx, source) => {
              await produceA1001FamilyMemory(client, tx, source);
              const { rows: [state] } = await client.query<{ pid: number; before_cutoff: boolean }>(
                'SELECT pg_backend_pid() AS pid, clock_timestamp() < $1 AS before_cutoff',
                [cutoff],
              );
              expect(state?.before_cutoff).toBe(true);
              backend = state!.pid;
            },
          }).then(() => null, (error: unknown) => error);
          let suspended = false;
          try {
            for (let attempt = 0; attempt < 100; attempt++) {
              const { rows: [wait] } = await admin.query<{ blocked: boolean }>(
                `SELECT EXISTS (
                  SELECT 1 FROM pg_locks WHERE pid = $1 AND locktype = 'advisory' AND NOT granted
                ) AS blocked`, [backend ?? null],
              );
              if (wait?.blocked) { suspended = true; break; }
              await new Promise((resolve) => setTimeout(resolve, 15));
            }
            expect(suspended).toBe(true);
            expect(await readCommandPersistence(fixture, command.idempotencyKey)).toEqual(before);
            expect(await memoryJobs(fixture.caseId)).toEqual([]);
            await barrier.query("SELECT pg_sleep_until($1::timestamptz + interval '20 milliseconds')", [cutoff]);
          } finally {
            await barrier.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [lockKey]);
          }
          expect(await completing).toMatchObject({
            query: 'commit',
            cause: {
              code: 'P0001',
              message: successor === 'blocked' ? 'FAMILY_MEMORY_POLICY_BLOCKED' : 'FAMILY_MEMORY_A1001_RELEASE_STALE',
            },
          });
        } finally {
          await admin.query('DROP TRIGGER test_a1001_settlement_pause ON public.idempotency_keys');
          await admin.query('DROP FUNCTION app.test_a1001_settlement_pause()');
        }
      } finally {
        barrier.release();
      }

      expect(await readCommandPersistence(fixture, command.idempotencyKey)).toEqual(before);
      expect(await memoryJobs(fixture.caseId)).toEqual([]);
      expect((await admin.query('SELECT state FROM derived_memories WHERE case_id = $1', [fixture.caseId])).rows)
        .toEqual([{ state: 'CURRENT' }]);
      expect((await respondOverHttp(unrelated, 'A1001', a1001ResponseForTest(false))).currentNode?.nodeCode)
        .toBe('01002');
      expect(await memoryJobs(unrelated.caseId)).toEqual([]);
      if (successor === 'blocked') await publishFamilyMemoryTechnicalPolicy(migrator);
      const retry = await completeDigitalUseNodeResponse(appPool, command, producerOptions);
      expect(retry.currentNode?.nodeCode).toBe('A2003');
      expect((await readCommandPersistence(fixture, command.idempotencyKey)).receipts).toBe(1);
      expect(await memoryJobs(fixture.caseId)).toMatchObject([{ data: { kind: 'REBUILD' } }]);
    },
  );
});

describe('A1001 cleanup exact evidence and final release', () => {
  it.each(['event', 'package', 'revision', 'scope', 'predecessor', 'window', '078 tombstone'] as const)(
    'retains the uncompleted job on mismatched %s', async (fault) => {
      const { fixture, admission, job } = await prepareCleanupJob('cleanup-' + fault.replace(' ', '-'));
      await withCleanupWorker(fixture, async (pool, run) => {
        const mutations = {
          event: "UPDATE pgboss.job SET data=jsonb_set(data,'{eventId}',to_jsonb(uuidv7())) WHERE id=$1",
          package: `WITH rebound AS (
            UPDATE pgboss.job j SET singleton_key=app.family_memory_a1001_job_key(
              (j.data->>'eventId')::uuid,(j.data->>'assertionId')::uuid,g.family_id,g.case_id,g.actor_account_id,
              g.reporter_person_id,g.target_person_id,s.scene_package_version||'-wrong',s.revision,'CLEANUP',
              w.effective_from,w.effective_until)
            FROM app.family_memory_cleanup_grants g JOIN scene_node_states s ON s.case_id=g.case_id AND s.node_code='A1001'
            CROSS JOIN LATERAL app.family_memory_policy_window(clock_timestamp(),g.target_person_id) w
            WHERE j.id=g.job_id AND g.case_id=$1 RETURNING j.id,j.singleton_key)
            UPDATE app.family_memory_cleanup_grants g SET job_key=r.singleton_key FROM rebound r WHERE r.id=g.job_id`,
          revision: "UPDATE scene_node_states SET revision=revision+1 WHERE case_id=$1 AND node_code='A1001'",
          scope: 'UPDATE app.family_memory_cleanup_grants SET target_person_id=uuidv7() WHERE case_id=$1',
          predecessor: 'UPDATE memory_source_links SET source_id=uuidv7() WHERE case_id=$1',
          window: "UPDATE derived_memories SET valid_until=clock_timestamp() WHERE case_id=$1 AND state='INVALIDATED'",
        };
        if (fault === '078 tombstone') {
          const result = await purgeFamilyMemoryForTechnicalDeletion({
            ...memoryRequest(fixture), memoryId: admission.memoryId, version: admission.version,
          });
          expect(result.purged).toBe(true);
        } else {
          expect((await admin.query(mutations[fault], [fault === 'event' ? job.id : fixture.caseId])).rowCount).toBe(1);
        }
        const snapshot = async () => (await admin.query(`
          SELECT to_jsonb(j) AS job, g.cleaned_at, to_jsonb(m) AS memory,
                 (SELECT jsonb_agg(l) FROM memory_source_links l WHERE l.memory_id=m.memory_id) AS links
            FROM pgboss.job j JOIN app.family_memory_cleanup_grants g ON g.job_id=j.id
            JOIN derived_memories m ON m.case_id=g.case_id WHERE j.id=$1`, [job.id])).rows;
        const before = await snapshot();
        expect(before).toMatchObject([{ job: { state: 'created', retry_count: 0 }, cleaned_at: null }]);
        if (fault === 'predecessor' || fault === 'window' || fault === '078 tombstone') {
          await expect(run(pool)).rejects.toMatchObject({ cause: { code: 'P0002' } });
        } else {
          expect(await run(pool)).toBe('IDLE');
        }
        expect(await snapshot()).toEqual(before);
      });
    },
  );

  it('skips earlier ungranted and other-kind work, retaining each unrelated queue row across lost COMMIT reply', async () => {
    const earlier = await prepareCleanupJob('cleanup-earlier');
    const other = await prepareScene('cleanup-extract');
    await authorizeProducer(other);
    const initial = await makeA1001Command(other, a1001ResponseForTest(true));
    await completeDigitalUseNodeResponse(appPool, initial, producerOptions);
    const [extract] = await memoryJobs(other.caseId);
    expect(extract?.data.kind).toBe('EXTRACT');
    const { rows: [followup] } = await admin.query(`
      INSERT INTO pgboss.job (name,policy,singleton_key,data)
      SELECT 'caregiver-followup','exclusive',id::text||':1',
        jsonb_build_object('scheduleId',id,'scheduleRevision',1) FROM (SELECT uuidv7() AS id) f RETURNING id`);
    const { fixture, job, receipt, command } = await prepareCleanupJob('cleanup-selected', false);
    const unrelated = async () => (await admin.query(`
      SELECT to_jsonb(j) AS job,j.xmin::text AS xid FROM pgboss.job j
       WHERE j.id=ANY($1::uuid[]) AND j.created_on < (SELECT created_on FROM pgboss.job WHERE id=$2)
       ORDER BY j.id`, [[earlier.job.id, extract!.id, followup.id], job.id])).rows;
    const before = await unrelated();
    expect(before).toHaveLength(3);
    await withCleanupWorker(fixture, async (pool, run) => {
      await expect(observeCleanupCommit(() => run(pool), async (_, commit) => {
        await commit();
        throw new Error('TEST_COMMIT_REPLY_LOST');
      })).rejects.toMatchObject({ cause: { message: 'TEST_COMMIT_REPLY_LOST' } });
      expect(await run(pool)).toBe('IDLE');
      expect((await admin.query(`
        SELECT j.state,g.attempt,m.state AS memory FROM pgboss.job j
        JOIN app.family_memory_cleanup_grants g ON g.job_id=j.id
        JOIN derived_memories m ON (m.memory_id,m.version,m.purged_at)=(g.memory_id,g.version,g.cleaned_at)
        WHERE j.id=$1`, [job.id])).rows).toEqual([{ state: 'completed', attempt: 0, memory: 'PURGED' }]);
      expect(await unrelated()).toEqual(before);
      await expect(completeDigitalUseNodeResponse(appPool, command, producerOptions)).resolves.toEqual(receipt);
    });
  });

  it('pins live authorities against independent writers and rejects expiration at the actual COMMIT', async () => {
    const { fixture, job } = await prepareCleanupJob('cleanup-commit-guard');
    await withCleanupWorker(fixture, async (pool, run) => {
      await admin.query(`UPDATE app.family_memory_cleanup_grants SET expires_at=clock_timestamp()+interval '1 second'
        WHERE job_id=$1`, [job.id]);
      await expect(observeCleanupCommit(() => run(pool), async (_, commit) => {
        for (const table of ['cases', 'app.family_memory_a1001_technical_scopes', 'digital_use_assessment_context',
          'app.family_memory_cleanup_grants']) {
          await expect(admin.query(`SELECT FROM ${table} WHERE ${table === 'cases' ? 'id' : 'case_id'}=$1 FOR UPDATE NOWAIT`,
            [fixture.caseId])).rejects.toMatchObject({ code: '55P03' });
        }
        expect((await admin.query(`SELECT pg_try_advisory_xact_lock(hashtextextended(
          'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL'||chr(31)||'v1',0)) AS available`)).rows).toEqual([{ available: false }]);
        await admin.query("SELECT pg_sleep_until(expires_at+interval '5 milliseconds') FROM app.family_memory_cleanup_grants WHERE job_id=$1", [job.id]);
        return commit();
      })).rejects.toMatchObject({ cause: { message: 'FAMILY_MEMORY_SETTLEMENT_REJECTED' } });
      expect(await memoryJobs(fixture.caseId)).toEqual([job]);
      expect((await admin.query('SELECT state FROM derived_memories WHERE case_id=$1', [fixture.caseId])).rows)
        .toEqual([{ state: 'INVALIDATED' }]);
    });
  });
});

async function withAttemptLogin(verify: (pool: pg.Pool, role: string) => Promise<void>) {
  const role = 'attempt_' + randomUUID().replaceAll('-', '');
  const url = new URL(process.env['TEST_ADMIN_DATABASE_URL']!);
  url.username = role;
  url.password = randomUUID();
  await admin.query(`CREATE ROLE "${role}" LOGIN NOINHERIT NOBYPASSRLS PASSWORD '${url.password}'`);
  const service = new pg.Pool({ connectionString: url.toString() });
  try {
    await verify(service, role);
  } finally {
    await service.end();
    await admin.query(`DROP OWNED BY "${role}"; DROP ROLE "${role}"`);
  }
}

async function bindAttempt(role: string, id: string) {
  const result = await admin.query(`
    INSERT INTO app.family_memory_attempt_grants
    (job_id,job_key,login_oid,kind,family_id,case_id,actor_account_id,reporter_person_id,target_person_id,expires_at)
    SELECT j.id,j.singleton_key,$1::regrole,j.data->>'kind',t.*,clock_timestamp()+interval '1 minute'
    FROM pgboss.job j JOIN case_events e ON e.id::text=j.data->>'eventId'
    JOIN app.family_memory_a1001_technical_scopes t ON t.case_id=e.case_id
    WHERE j.name='family-memory-a1001' AND j.id=$2`, [role, id]);
  expect(result.rowCount).toBe(1);
}

async function prepareAttempt(path: string) {
  const fixture = await prepareScene('attempt-' + path, true);
  await authorizeProducer(fixture);
  const first = await makeA1001Command(fixture, sleepKnownWithStudyUnknown());
  await completeDigitalUseNodeResponse(appPool, first, producerOptions);
  const [original] = await memoryJobs(fixture.caseId);
  expect(original?.data.kind).toBe('EXTRACT');
  return { fixture, first, job: original! };
}

async function observeAttempt(
  pool: pg.Pool,
  inspect: (client: pg.Client) => Promise<void>,
  phase: 'verify' | 'rollback' = 'verify',
) {
  const { runFamilyMemoryAttempt } = await import('../../apps/server/api/src/worker/family-memory-a1001-attempt.js');
  const query = pg.Client.prototype.query;
  let observations = 0;
  const probe = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (
    this: pg.Client, ...args: Parameters<typeof query>
  ) {
    const statement = args[0];
    const text = typeof statement === 'string' ? statement : (statement as { text?: string })?.text;
    const boundary = phase === 'verify'
      ? text?.includes('SELECT app.verify_family_memory_attempt(')
      : text?.trim().toUpperCase() === 'ROLLBACK';
    if (boundary && observations === 0) {
      observations++;
      return inspect(this).then(() => Reflect.apply(query, this, args)) as never;
    }
    return Reflect.apply(query, this, args);
  } as typeof query);
  try {
    return await runFamilyMemoryAttempt(pool);
  } finally {
    probe.mockRestore();
    expect(observations).toBe(1);
  }
}

describe('A1001 rollback-only native attempts', () => {
  it.each(['initial', 'correction', 'rebuild'])('claims only the exact %s job and preserves the obligation', async (path) => {
    const { fixture, first, job } = await prepareAttempt(path);
    const { runFamilyMemoryAttempt: run } = await import('../../apps/server/api/src/worker/family-memory-a1001-attempt.js');
    await withAttemptLogin(async (pool, role) => {
      await admin.query('SELECT app.install_family_memory_attempt_worker($1::regrole)', [role]);
      expect(await run(pool)).toBe('IDLE');
      await bindAttempt(role, job.id);
      let current = job;
      if (path !== 'initial') {
        await holdTriageForCorrection(fixture);
        if (path === 'rebuild') await admitFamilyMemoryFromA1001(memoryRequest(fixture));
        const correction = await makeA1001Command(fixture, a1001ResponseForTest(true));
        await completeDigitalUseNodeResponse(appPool, correction, producerOptions);
        expect(await run(pool)).toBe('IDLE');
        await admin.query('DELETE FROM app.family_memory_attempt_grants WHERE job_id=$1', [job.id]);
        current = (await memoryJobs(fixture.caseId)).find(row => row.id !== job.id)!;
        await bindAttempt(role, current.id);
      }
      expect(current.data.kind).toBe(path === 'rebuild' ? 'REBUILD' : 'EXTRACT');
      expect(Object.keys(current.data).sort()).toEqual(['assertionId', 'eventId', 'kind']);
      const part = (await admin.query("SELECT table_name FROM pgboss.queue WHERE name='family-memory-a1001'")).rows[0].table_name;
      const jobs = await memoryJobs(fixture.caseId);
      const persistence = await readCommandPersistence(fixture, first.idempotencyKey);
      const snapshot = async () => (await admin.query(`
        SELECT
          (SELECT count(*)::int FROM ai_runs WHERE case_id=$1) AS runs,
          (SELECT jsonb_agg(jsonb_build_array(m.memory_id,m.version,m.state,m.invalidated_at,m.xmin)
            ORDER BY m.version) FROM derived_memories m WHERE m.case_id=$1) AS generations,
          (SELECT jsonb_agg(jsonb_build_array(l.memory_id,l.version,l.source_id,l.xmin)
            ORDER BY l.version) FROM memory_source_links l WHERE l.case_id=$1) AS links,
          (SELECT jsonb_agg(jsonb_build_array(a.id,a.xmin) ORDER BY a.id) FROM assertions a WHERE a.case_id=$1) AS sources,
          (SELECT jsonb_agg(jsonb_build_array(j.id,j.singleton_key,j.retry_count,j.started_on,j.xmin) ORDER BY j.id)
             FROM pgboss.job j JOIN case_events e ON j.data->>'eventId'=e.id::text
            WHERE j.name='family-memory-a1001' AND e.case_id=$1) AS queue`, [fixture.caseId])).rows[0];
      const before = await snapshot();
      if (path === 'rebuild') {
        expect(before.generations).toHaveLength(1);
        expect(before.generations[0][2]).toBe('INVALIDATED');
        expect(before.links[0].slice(0, 3)).toEqual([...before.generations[0].slice(0, 2), job.data.assertionId]);
      } else {
        expect(before.generations).toBeNull();
        expect(before.links).toBeNull();
      }
      const active = async (client: pg.Client) => {
        expect((await client.query(`SELECT id,state,data,retry_count FROM pgboss.${part}`)).rows)
          .toEqual([{ id: current.id, state: 'active', data: current.data, retry_count: 0 }]);
        expect(await memoryJobs(fixture.caseId)).toEqual(jobs);
        await expect(run(pool)).rejects.toMatchObject({ cause: { code: '55P03' } });
        await client.query('SAVEPOINT late');
        await expect(client.query('SELECT app.verify_family_memory_attempt($1,1)', [current.id])).rejects.toThrow();
        await client.query('ROLLBACK TO late');
        await expect(client.query(`UPDATE pgboss.${part} SET state='completed' WHERE id=$1`, [current.id]))
          .rejects.toThrow(/INVALID_ATTEMPT/);
        await client.query('ROLLBACK TO late');
      };
      expect(await observeAttempt(pool, active)).toBe('BLOCKED');
      expect(await observeAttempt(pool, active)).toBe('BLOCKED');
      await expect(pool.query('SELECT app.verify_family_memory_attempt($1,0)', [current.id]))
        .rejects.toThrow(/ATTEMPT_DENIED/);
      await expect(pool.query('SELECT content FROM public.assertions')).rejects.toMatchObject({ code: '42501' });
      await expect(pool.query('SELECT * FROM public.derived_memories')).rejects.toThrow();
      await expect(pool.query('SELECT * FROM app.family_memory_attempt_grants')).rejects.toMatchObject({ code: '42501' });
      await expect(pool.query('SELECT app.install_family_memory_attempt_worker(session_user::regrole)'))
        .rejects.toMatchObject({ code: '42501' });
      await expect(pool.query(`UPDATE pgboss.${part} SET data=data WHERE id=$1`, [current.id]))
        .rejects.toMatchObject({ code: '42501' });
      await expect(pool.query(`UPDATE pgboss.${part} SET state='active',started_on=now(),heartbeat_on=now(),
        retry_count=retry_count+1 WHERE id=$1`, [current.id])).rejects.toThrow(/INVALID_ATTEMPT/);
      await expect(pool.query(`UPDATE pgboss.${part} SET state='completed' WHERE id=$1`, [current.id])).rejects.toThrow();
      await expect(pool.query(`UPDATE pgboss.${part} SET state='failed' WHERE id=$1`, [current.id]))
        .rejects.toMatchObject({ code: '42501' });
      await expect(pool.query(`UPDATE pgboss.${part} SET state='active',started_on=now(),heartbeat_on=now() WHERE id=$1`,
        [current.id])).rejects.toThrow(/ROLLBACK_REQUIRED/);
      expect(await memoryJobs(fixture.caseId)).toEqual(jobs);
      expect(await readCommandPersistence(fixture, first.idempotencyKey)).toEqual(persistence);
      expect(await snapshot()).toEqual(before);
      if (path === 'rebuild') {
        expect((await admin.query('UPDATE memory_source_links SET source_event_id=uuidv7() WHERE case_id=$1',
          [fixture.caseId])).rowCount).toBe(1);
        expect(await run(pool)).toBe('IDLE');
      }
    });
  });

  it('isolates CLEANUP and rejects dual service identities', async () => {
    const { fixture, job } = await prepareCleanupJob('attempt-cleanup');
    await withAttemptLogin(async (pool, role) => {
      await admin.query('SELECT app.install_family_memory_attempt_worker($1::regrole)', [role]);
      await expect(bindAttempt(role, job.id)).rejects.toThrow();
      const { runFamilyMemoryAttempt } = await import('../../apps/server/api/src/worker/family-memory-a1001-attempt.js');
      expect(await runFamilyMemoryAttempt(pool)).toBe('IDLE');
    });
    await withCleanupWorker(fixture, async (pool, run) => {
      const role = (await pool.query('SELECT session_user')).rows[0].session_user;
      await expect(admin.query('SELECT app.install_family_memory_attempt_worker($1::regrole)', [role])).rejects.toThrow();
      expect(await run(pool)).toBe('COMPLETED');
    });
  });
});

describe('A1001 attempt authority and rollback races', () => {
  it.each(['revoke', 'stop', 'correction', 'scope', 'expire', 'expired-source', 'future', 'safety', 'retry', 'policy', 'disconnect', 'expiry-in-flight'] as const)(
    'preserves the original queue across %s', async (fault) => {
      const { fixture, job } = await prepareAttempt(fault);
      const { runFamilyMemoryAttempt: run } = await import('../../apps/server/api/src/worker/family-memory-a1001-attempt.js');
      await withAttemptLogin(async (pool, role) => {
        await admin.query('SELECT app.install_family_memory_attempt_worker($1::regrole)', [role]);
        await bindAttempt(role, job.id);
        const mutations = {
          revoke: ['UPDATE app.family_memory_attempt_grants SET revoked_at=clock_timestamp() WHERE job_id=$1', job.id],
          stop: ['UPDATE assertions SET rights_stopped=true WHERE id=$1', job.data.assertionId],
          correction: ["UPDATE scene_node_states SET revision=revision+1 WHERE case_id=$1 AND node_code='A1001'", fixture.caseId],
          scope: ['UPDATE app.family_memory_attempt_grants SET target_person_id=uuidv7() WHERE job_id=$1', job.id],
          safety: ["UPDATE cases SET status='SAFETY_HOLD' WHERE id=$1", fixture.caseId],
          'expired-source': ["UPDATE assertions SET valid_until=clock_timestamp() WHERE id=$1", job.data.assertionId],
          expire: ["UPDATE app.family_memory_attempt_grants SET expires_at=clock_timestamp()-interval '1 second' WHERE job_id=$1", job.id],
        } as const;
        if (fault === 'disconnect') {
          await expect(observeAttempt(pool, async client => {
            await client.end();
          }, 'rollback')).rejects.toThrow(/closed|not queryable|terminated|rollback/i);
          expect(await run(pool)).toBe('BLOCKED');
        } else if (fault === 'expiry-in-flight') {
          await admin.query("UPDATE app.family_memory_attempt_grants SET expires_at=clock_timestamp()+interval '1 second' WHERE job_id=$1", [job.id]);
          await expect(observeAttempt(pool, async () => {
            await admin.query('SELECT pg_sleep(1.05)');
          })).rejects.toMatchObject({ cause: { code: '42501' } });
          expect(await run(pool)).toBe('IDLE');
        } else if (fault === 'retry') {
          const part = (await admin.query("SELECT table_name FROM pgboss.queue WHERE name='family-memory-a1001'")).rows[0].table_name;
          await admin.query(`UPDATE pgboss.job SET state='retry', started_on=now()-interval '1 minute', retry_count=1
            WHERE id=$1 AND name='family-memory-a1001'`, [job.id]);
          const previous = await memoryJobs(fixture.caseId);
          expect(await observeAttempt(pool, async client => {
            expect((await client.query(`SELECT state,retry_count FROM pgboss.${part} WHERE id=$1`, [job.id])).rows)
              .toEqual([{ state: 'active', retry_count: 2 }]);
            await client.query('SAVEPOINT previous_attempt');
            await expect(client.query('SELECT app.verify_family_memory_attempt($1,1)', [job.id]))
              .rejects.toMatchObject({ code: '42501' });
            await client.query('ROLLBACK TO previous_attempt');
          })).toBe('BLOCKED');
          expect(await memoryJobs(fixture.caseId)).toEqual(previous);
          return;
        } else if (fault === 'future') {
          await admin.query("UPDATE pgboss.job SET start_after=now()+interval '1 hour' WHERE id=$1 AND name='family-memory-a1001'", [job.id]);
          const delayed = await memoryJobs(fixture.caseId);
          expect(await run(pool)).toBe('IDLE');
          expect(await memoryJobs(fixture.caseId)).toEqual(delayed);
          return;
        } else if (fault === 'policy') {
          await publishFamilyMemoryTechnicalPolicy(migrator);
          expect(await run(pool)).toBe('IDLE');
        } else {
          const [statement, id] = mutations[fault];
          expect(await observeAttempt(pool, async () => {
            const writer = await admin.connect();
            try {
              await writer.query('BEGIN');
              await writer.query("SET LOCAL lock_timeout='100ms'");
              await expect(writer.query(statement, [id])).rejects.toMatchObject({ code: '55P03' });
            } finally {
              await writer.query('ROLLBACK');
              writer.release();
            }
          })).toBe('BLOCKED');
          if (fault === 'correction') {
            await holdTriageForCorrection(fixture);
            const correction = await makeA1001Command(fixture, a1001ResponseForTest(true));
            await completeDigitalUseNodeResponse(appPool, correction, producerOptions);
          } else {
            expect((await admin.query(statement, [id])).rowCount).toBe(1);
          }
          expect(await run(pool)).toBe('IDLE');
        }
        expect((await memoryJobs(fixture.caseId)).find(row => row.id === job.id)).toEqual(job);
      });
    });
});
