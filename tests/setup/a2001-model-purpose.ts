import { hashPayload } from '@xiaoshuyin/domain';
import { createGoalResponsibilityTestDatabase } from '../setup/goal-responsibility-database.js';
import { intakeTestConsumer, prepareIntakeFixture, readIntakePublicationRef } from '../support/intake-publication.js';
import { request as httpRequest } from 'node:http';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { buildApp } from '../../apps/server/api/src/app.js';

import { afterAll, beforeAll, expect, vi } from 'vitest';
import { createAdminPool } from '../setup/db.js';
import { login, createFamily, createMember, auth, commandHeaders, type LoginResult } from '../setup/api.js';
import { createCase } from '../setup/participation.js';
export interface Fixture {
  manager: LoginResult;
  familyId: string;
  caseId: string;
  targetPersonId: string;
  scene: any;
}
function a1001(impact: boolean) {
  return {
    devices: ['PHONE'],
    purposeDurations: {
      learningResearchHomework: { state: 'KNOWN', minutesPerDay: 30, certainty: 'ESTIMATE' },
      necessaryContact: { state: 'KNOWN', minutesPerDay: 15, certainty: 'EXACT' },
      entertainmentGamingVideoSocialNonLearning: { state: 'KNOWN', minutesPerDay: 90, certainty: 'ESTIMATE' },
    },
    functionalImpact: {
      sleep: { state: 'KNOWN', impacted: impact },
      studyOrNecessaryAffairs: { state: 'KNOWN', impacted: false },
      realWorldActivityDisplacement: { state: 'KNOWN', impacted: false },
    },
  };
}

  export interface HttpResult {
    statusCode: number;
    headers: Record<string, string | string[] | undefined>;
    body: string;
    json(): any;
  }
export function purposeFixture() {
  let admin: pg.Pool, appPool: pg.Pool, writer: pg.Pool;
  let dropDatabase: (() => Promise<void>) | undefined;
  let ownsRoles = false;
  const role = 'mp_test_' + crypto.randomUUID().replaceAll('-', '');

  let app: FastifyInstance;
  let origin: string;
  function expectCurrent(scene: any, nodeCode: string) {
    expect(scene.currentNode?.nodeCode).toBe(nodeCode);
  }

  let intakeFixture: Awaited<ReturnType<typeof prepareIntakeFixture>>;
  const intakePublication = intakeTestConsumer(() => intakeFixture);

  beforeAll(async () => {
    dropDatabase = await createGoalResponsibilityTestDatabase();
    admin = createAdminPool();
    appPool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    if (process.env.MP_TEST_URL) {
      const url = new URL(process.env.MP_TEST_URL);
      const db = new URL(process.env.DATABASE_URL!);
      if (url.host !== db.host) throw new Error('Isolated role must use the same PG cluster');
      url.pathname = db.pathname;
      await admin.query('SELECT app.install_mp_consent($1::regrole)', [url.username]);
      writer = new pg.Pool({ connectionString: url.toString() });
    } else {
      // Fail on pre-existing role names. Never adopt or modify another login.
      const password = crypto.randomUUID().replaceAll('-', '');
      await admin.query(`CREATE ROLE xsy_mp_consent NOLOGIN NOINHERIT;
        CREATE ROLE xsy_mp_executor NOLOGIN NOINHERIT;
        CREATE ROLE ${role} LOGIN NOINHERIT PASSWORD '${password}';
        GRANT xsy_mp_consent TO ${role};`);
      ownsRoles = true;
      await admin.query('SELECT app.install_mp_consent($1::regrole)', [role]);
      const url = new URL(process.env.DATABASE_URL!);
      url.username = role;
      url.password = password;
      writer = new pg.Pool({ connectionString: url.toString() });
    }
    const keyId = crypto.randomUUID();
    const signingKey = crypto.getRandomValues(new Uint8Array(32));
    await admin.query('INSERT INTO app.caregiver_draft_commit_keys(key_id, secret) VALUES ($1, $2)', [keyId, signingKey]);
    vi.stubEnv('CAREGIVER_DRAFT_COMMIT_KEY_ID', keyId);
    vi.stubEnv('CAREGIVER_DRAFT_COMMIT_KEY', Buffer.from(signingKey).toString('hex'));
    app = await buildApp({ intakePublication, modelConsentPool: writer });
    await app.ready();
    intakeFixture = await prepareIntakeFixture(app, admin, appPool);
    const migrator = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await migrator.connect();
    try {
      await migrator.query(
        `SELECT app.publish_compliance_feature_policy(
         'DIGITAL_USE_ASSESSMENT_RUNTIME','v1',NULL,1,
         'NOT_APPLICABLE','BASELINE','BASELINE','BASELINE','BASELINE',
         'Slice 12 canonical no-model reviewed basis','evidence://slice12/canonical-no-model',
         now() - interval '1 minute','migration:slice12-canonical-no-model'
       )`,
      );
    } finally {
      await migrator.end();
    }
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await app?.close();
    await writer?.end();
    await appPool?.end();
    await admin?.end();
    await dropDatabase?.();
    if (ownsRoles) {
      const owner = createAdminPool();
      try {
        await owner.query(`DROP ROLE ${role},xsy_mp_consent,xsy_mp_executor`);
      } finally {
        await owner.end();
      }
    }
  });
  const sessionCodes = new WeakMap<Fixture, string>();
  async function http(input: {
    method: string;
    url: string;
    headers?: Record<string, string>;
    signal?: AbortSignal;
    payload?: unknown;
  }): Promise<HttpResult> {
    return new Promise((resolve, reject) => {
      const body = input.payload === undefined ? undefined : JSON.stringify(input.payload);
      const request = httpRequest(
        new URL(input.url, origin),
        {
          method: input.method,
          signal: input.signal,
          headers: {
            ...input.headers,
            ...(body === undefined
              ? {}
              : {
                  'content-type': 'application/json',
                  'content-length': String(Buffer.byteLength(body)),
                }),
          },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
          response.on('error', reject);
          response.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            resolve({
              statusCode: response.statusCode!,
              headers: response.headers,
              body: text,
              json: () => JSON.parse(text),
            });
          });
        },
      );
      request.on('error', reject);
      request.end(body);
    });
  }
  // A transport adapter only: every helper sends a real HTTP request to the
  // production buildApp listener. No business/Authorization owner is replaced.
  const httpClient = { inject: http } as unknown as FastifyInstance;

  beforeAll(async () => {
    origin = await app.listen({ host: '127.0.0.1', port: 0 });
  });

  async function realRespond(
    f: Fixture,
    nodeCode: string,
    response: Record<string, unknown>,
    publicationRef?: Awaited<ReturnType<typeof readIntakePublicationRef>>,
  ) {
    const node = f.scene.nodes.find((entry: any) => entry.nodeCode === nodeCode);
    expect(node).toBeDefined();
    const result = await http({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/scene/nodes/${nodeCode}/responses`,
      headers: commandHeaders(f.manager.token, 'a2001-w-response'),
      payload: {
        targetPersonId: f.targetPersonId,
        expectedCaseVersion: f.scene.caseVersion,
        expectedNodeRevision: node.revision,
        response,
        ...(publicationRef ??
          (await readIntakePublicationRef(httpClient, f.manager.token, f.caseId, nodeCode))),
      },
    });
    expect(result.statusCode).toBe(200);
    f.scene = result.json();
    return f.scene;
  }

  async function realFixture(label: string): Promise<Fixture> {
    const loginCode = `a2001-w-${label}-${crypto.randomUUID()}`;
    const manager = await login(httpClient, loginCode);
    const family = await createFamily(httpClient, manager.token, `a2001-w-${label}`);
    expect(family.statusCode).toBe(201);
    const familyId = family.json().id as string;
    const child = await createMember(httpClient, manager.token, familyId, label, {
      ageBand: 'MINOR_14_17',
      ageBandSource: 'OTHER_MEMBER_RELAY',
    });
    expect(child.statusCode).toBe(201);
    const targetPersonId = child.json().personId as string;
    const kase = await createCase(httpClient, manager.token, `a2001-w-${label}`);
    expect(kase.statusCode).toBe(201);
    const caseId = kase.json().id as string;
    const message = await http({
      method: 'POST',
      url: `/api/v1/cases/${caseId}/messages`,
      headers: commandHeaders(manager.token, 'a2001-w-initial-raw'),
      payload: { content: 'Concern about digital use.' },
    });
    expect(message.statusCode).toBe(201);
    const start = await http({
      method: 'POST',
      url: `/api/v1/cases/${caseId}/assessments`,
      headers: commandHeaders(manager.token, 'a2001-w-start'),
      payload: { expectedCaseVersion: kase.json().version, targetPersonId },
    });
    expect(start.statusCode, start.json().code).toBe(200);
    const f = { manager, familyId, caseId, targetPersonId, scene: start.json() };
    sessionCodes.set(f, loginCode);
    await realRespond(f, 'A1001', a1001(false));
    await realRespond(f, '01002', { state: 'KNOWN', selections: ['A'] });
    await realRespond(f, '01003', { state: 'KNOWN', selection: 'A' });
    expectCurrent(f.scene, 'A2001');
    return f;
  }

  const readQuestion = (f: Fixture, token = f.manager.token) =>
    http({ method: 'GET', url: `/api/v1/cases/${f.caseId}/scene/nodes/A2001`, headers: auth(token) });

  async function writes(f: Fixture) {
    const {
      rows: [row],
    } = await admin.query(
      `SELECT
        (SELECT count(*)::integer FROM dialogue_messages WHERE case_id=$1) AS messages,
        (SELECT count(*)::integer FROM business_audit_events WHERE family_id=$2
          AND event_type='MESSAGE_RECORDED') AS audits,
        (SELECT count(*)::integer FROM a2001_first_answer_links WHERE case_id=$1) AS links,
        (SELECT count(*)::integer FROM ai_runs WHERE case_id=$1) AS runs,
        (SELECT count(*)::integer FROM idempotency_keys WHERE actor_account_id=$3
          AND command_type='CASE_MESSAGE_CREATE') AS receipts`,
      [f.caseId, f.familyId, f.manager.accountId],
    );
    return row as Record<'messages' | 'audits' | 'links' | 'runs' | 'receipts', number>;
  }

  const submit = (f: Fixture, payload: unknown, key = crypto.randomUUID(), token = f.manager.token) =>
    http({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/messages`,
      headers: { ...auth(token), 'idempotency-key': key },
      payload,
    });

  async function firstAnswer(f: Fixture) {
    const detail = await readQuestion(f);
    expect(detail.statusCode).toBe(200);
    const challenge = detail.json().content.firstAnswerChallenge;
    // The boolean assertion keeps a failure report from printing a credential.
    expect(typeof challenge === 'string' && challenge.length >= 1 && challenge.length <= 128).toBe(true);
    return { mode: 'DIALOGUE', content: 'I need time to consider.', firstAnswerChallenge: challenge };
  }
  const purpose = 'A2001_MODEL_PROCESSING';
  const get = (f: Pick<Fixture, 'caseId' | 'manager'>, id?: string) =>
    http({
      method: 'GET',
      url: `/api/v1/consents?purpose=${purpose}&caseId=${f.caseId}${id ? '&decisionId=' + id : ''}`,
      headers: auth(f.manager.token),
    });
  const post = (
    f: Pick<Fixture, 'caseId' | 'manager'>,
    payload: unknown,
    key = crypto.randomUUID(),
    id?: string,
    signal?: AbortSignal,
  ) =>
    http({
      ...(signal && { signal }),
      method: 'POST',
      url: '/api/v1/consents' + (id ? '/' + id + '/revoke' : ''),
      headers: { ...auth(f.manager.token), 'idempotency-key': key },
      payload,
    });
  const material = {
    sourceDigest: hashPayload(['synthetic', 'self']),
    requestHash: hashPayload('request'),
    keyDigest: hashPayload('test key'),
    source: 'CONTROLLED_SELF' as const,
    processor: 'test-only',
    destination: 'isolated',
  };
  async function seed(f: Fixture, seconds = 600) {
    await admin.query(
      `INSERT INTO a2001_model_basis(family_id,case_id,person_id,account_id,node_id,visit_id,
      question_version,scene_package_version,notice_version,notice_text,notice_hash,policy_version,
      compliance_reference,purpose_text,category,processor,destination,withdrawal_path,withdrawal_effect,
      source_digest,request_digest,key_digest,valid_from,valid_until)
      SELECT family_id,case_id,$2,$3,id,a2001_visit_id,'digital-use-family-triage-content-v1','v1','synthetic-v1',
        'synthetic notice',encode(sha256('synthetic notice'::bytea),'hex'),$4,
        'test://review','single test','OWN_SINGLE_FIRST_ANSWER','test-only','isolated','revoke','block',
        $6,$7,$8,clock_timestamp()-interval '1 minute',clock_timestamp()+$5*interval '1 second'
      FROM scene_node_states WHERE case_id=$1 AND node_code='A2001'`,
      [
        f.caseId,
        f.manager.personId,
        f.manager.accountId,
        crypto.randomUUID(),
        seconds,
        material.sourceDigest,
        material.requestHash,
        material.keyDigest,
      ],
    );
  }
  function choice(view: any, decision = 'GRANTED') {
    const { noticeVersion, noticeHash, policyVersion } = view.notice;
    return {
      ...view.scope,
      noticeVersion,
      noticeHash,
      policyVersion,
      decision,
      expectedDecisionId: view.record?.decisionId ?? null,
      expectedVersion: view.record?.version ?? null,
    };
  }
  return {
    get admin() { return admin; },
    get writer() { return writer; },
    get appPool() { return appPool; },
    sessionCodes, http, httpClient, realRespond, realFixture, writes, submit, firstAnswer,
    purpose, get, post, material, seed, choice,
  };
}
