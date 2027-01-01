import { withPre126ChildGoal } from '../support/pre-126-child-goal.js';
import { recordGoalFixtureObservation, withGoalFixtureObservation } from '../support/goal-v3-observation-fixture.js';
import { intakeTestConsumer, prepareIntakeFixture, readIntakePublicationRef } from '../support/intake-publication.js';
import { readCurrentA2001FirstAnswerMetadata, type A1000ApprovedPolicy, type A1000ProfessionalContentSource } from '../../apps/server/api/src/services/digital-use-assessment.js';
import { updateHistoricalClosedCase } from '../setup/db.js';
import { execFile } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { Writable } from 'node:stream';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { buildApp } from '../../apps/server/api/src/app.js';
import { signToken, verifyToken } from '../../apps/server/api/src/auth/session-token.js';
import { selectCaregiverIntervention, type ReadProtectedCaregiverGoalFacts } from '../../apps/server/api/src/services/caregiver-action-plan.js';
import { assertAfterAdviceCandidateSubjects } from '../../apps/server/api/src/services/problem-formulations.js';
import { withRlsTransaction, withProfessionalKnowledgeAdminTransaction } from '../../apps/server/api/src/db/tx.js';
import { createAdminPool } from '../setup/db.js';
import {
  createKnowledgeCandidate,
  recordKnowledgeReview,
  releaseKnowledgeVersion,
} from '../../apps/server/api/src/services/professional-knowledge.js';
import { getProfessionalKnowledgeVersion } from '../../packages/domain/src/professional-knowledge-repository.js';
import {
  hashProfessionalKnowledgeApprovalBinding,
  hashProfessionalKnowledgeContent,
  hashProfessionalKnowledgeSourceSet,
  matchesCurrentProfessionalApprovalProof,
  type ProfessionalApprovalProof,
  type ProfessionalApprovalProvider,
  type ProfessionalApprovalProviderResult,
  type ProfessionalContentPackageRef,
  type ProfessionalKnowledgeSourceSnapshot,
  type ProfessionalKnowledgeVersionSnapshot,
  type ProfessionalQualificationProvider,
  type ProfessionalQualificationResult,
  type ScenePackageKnowledgeBindingResult,
} from '../../packages/domain/src/professional-knowledge.js';
import type { VerifiedKnowledgeEligibilityFacts } from '../../apps/server/api/src/services/professional-knowledge-consumption.js';
import {
  auth,
  commandHeaders,
  createConsentRequest,
  createFamily,
  createMember,
  grantConsent,
  login,
  loginWithLabel,
  revokeConsent,
  type LoginResult,
} from '../setup/api.js';
import { acceptInvite, createCase, invite } from '../setup/participation.js';
import { candidateSession, confirmerDecision, startBinding } from '../setup/identity-binding.js';
import { getCurrentNoticeHash } from '@xiaoshuyin/compliance';
import {
  runSafetyPrecheck,
  recordObservation,
  recordStatement,
  type ApprovedPolicyIdentity,
} from '@xiaoshuyin/domain';
import { enterSafetyHold } from '../../apps/server/api/src/safety/enter-safety-hold.js';

import {
  createInterventionDefinitionCandidate,
  retireInterventionDefinition,
} from '../../apps/server/api/src/services/intervention-definitions.js';
import {
  TEST_ONLY_QUALIFICATION_PROVIDER,
  interventionSemantic,
} from '../support/intervention.js';
import {
  createPublicationRegistryLedger,
  publishProtectedIntervention,
  type ProtectedPublication,
  readIsolatedProtectedGoal,
} from '../support/protected-publication.js';

type EligibilityPreview = typeof import('../../apps/server/api/src/services/intervention-eligibility.js').previewCurrentInterventionEligibilityInTransaction;

type ReleaseSetVerifier = typeof import('../../apps/server/api/src/services/intervention-eligibility.js').verifyCaregiverCatalogReleaseSet;

const publications = createPublicationRegistryLedger();

const catalogFixture = vi.hoisted(() => ({
  releases: [] as { scenePackageVersion: string; definitionId: string; definitionVersion: number; contentHash: string }[],
  beforeProtectedPreparation: undefined as (() => Promise<void>) | undefined,
  evaluate: undefined as EligibilityPreview | undefined,
  evaluateCommand: undefined as EligibilityPreview | undefined,
  verifyReleaseSet: undefined as ReleaseSetVerifier | undefined,
  resolveProtectiveFacts: undefined as ReadProtectedCaregiverGoalFacts | undefined,
}));

vi.mock('@xiaoshuyin/scenes/digital-use', async (importOriginal) => {
  const scene = await importOriginal<typeof import('@xiaoshuyin/scenes/digital-use')>();
  return {
    ...scene,
    get PRODUCTION_DIGITAL_USE_INTERVENTION_INCLUSIONS() {
      return catalogFixture.releases.length > 0
        ? catalogFixture.releases
        : scene.PRODUCTION_DIGITAL_USE_INTERVENTION_INCLUSIONS;
    },
  };
});

vi.mock('../../apps/server/api/src/services/intervention-eligibility.js', async (importOriginal) => {
  const owner = await importOriginal<typeof import('../../apps/server/api/src/services/intervention-eligibility.js')>();
  type Args = Parameters<EligibilityPreview>;
  // Test-only Compliance/Package owners; the acquired publication authority
  // and boundary fence stay exactly as the owning service handed them.
  const testAdapters = (adapters: Args[2]) => ({
    ...adapters,
    async resolveAgeDevelopment() { return { ageYears: 25, developmentStages: [], locale: 'zh-CN' }; },
    async evaluateCompliance() { return 'PASS' as const; },
    async resolveFactReadWindow() { return { validUntil: null }; },
  });
  const testInclusion: Args[4] = {
    async resolve(inclusion) { return { status: 'INCLUDED' as const, inclusion }; },
  };
  const preview: EligibilityPreview = (...args) =>
    (catalogFixture.evaluate ?? ((tx, input, adapters, authority, _inclusion, boundary, scope) =>
      owner.previewCurrentInterventionEligibilityInTransaction(
        tx, input, testAdapters(adapters), authority, testInclusion, boundary, scope,
      )))(...args);
  const evaluate: EligibilityPreview = (...args) =>
    (catalogFixture.evaluateCommand ?? ((tx, input, adapters, authority, _inclusion, boundary, scope) =>
      owner.evaluateCurrentInterventionEligibilityInTransaction(
        tx, input, testAdapters(adapters), authority, testInclusion, boundary, scope,
      )))(...args);
  const verifyReleaseSet: ReleaseSetVerifier = (...args) =>
    (catalogFixture.verifyReleaseSet ?? owner.verifyCaregiverCatalogReleaseSet)(...args);
  return { ...owner,
    previewCurrentInterventionEligibilityInTransaction: preview,
    evaluateCurrentInterventionEligibilityInTransaction: evaluate,
    prepareProtectedInterventionUseRequest: async (
      tx: pg.PoolClient,
      input: Parameters<typeof owner.prepareProtectedInterventionUseRequest>[1],
      adapters: Parameters<typeof owner.prepareProtectedInterventionUseRequest>[2],
    ) => {
      await catalogFixture.beforeProtectedPreparation?.();
      return owner.prepareProtectedInterventionUseRequest(tx, input, testAdapters(adapters));
    },
    verifyCaregiverCatalogReleaseSet: verifyReleaseSet };
});

vi.mock('../../apps/server/api/src/routes/caregiver-action-plan.js', async (importOriginal) => {
  const routes = await importOriginal<typeof import('../../apps/server/api/src/routes/caregiver-action-plan.js')>();
  return {
    ...routes,
    registerCaregiverActionPlanRoutes: (
      app: FastifyInstance, pool: pg.Pool, sessionSecret: string,
    ) => routes.registerCaregiverActionPlanRoutes(app, pool, sessionSecret,
      { readProtected: async (tx, input) => catalogFixture.resolveProtectiveFacts
        ? catalogFixture.resolveProtectiveFacts(tx, input) : [] },
      publications.ledger),
  };
});

interface Fixture {
  manager: LoginResult;
  familyId: string;
  caseId: string;
  targetPersonId: string;
  scene: any;
}

const MODEL_ENV_PATTERN = /(OPENAI|ANTHROPIC|LLM|RAG|EMBEDDING|MODEL_PROVIDER)/i;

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

function a2003Response() {
  return {
    expectedDuration: { state: 'KNOWN', minutesPerDay: 90, certainty: 'ESTIMATE' },
    reason: { state: 'KNOWN', text: 'Reduce disruption around daily routines.' },
    priorMethods: { state: 'UNKNOWN' },
    observedEffect: { state: 'UNKNOWN' },
    difficulties: { state: 'KNOWN', text: 'Transitions are difficult.' },
  };
}

describe('Slice 12 canonical no-model production orchestration', () => {
  let app: FastifyInstance;
  let admin: pg.Pool;
  let appPool: pg.Pool;
  let migrator: pg.Client;
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  let networkRouteTruthCalls = 0;
  const visitedNodes = new Set<string>();

  function track(scene: any) {
    for (const node of scene.nodes ?? []) visitedNodes.add(node.nodeCode);
    return scene;
  }

  function expectCurrent(scene: any, nodeCode: string) {
    expect(scene.currentNode?.nodeCode).toBe(nodeCode);
  }

  let intakeFixture: Awaited<ReturnType<typeof prepareIntakeFixture>>;
  const intakePublication = intakeTestConsumer(() => intakeFixture);

  beforeAll(async () => {
    const noModelEnv = { ...process.env };
    for (const key of Object.keys(noModelEnv)) {
      if (MODEL_ENV_PATTERN.test(key)) delete noModelEnv[key];
    }
    expect(Object.keys(noModelEnv).some((key) => MODEL_ENV_PATTERN.test(key))).toBe(false);

    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      networkRouteTruthCalls += 1;
      throw new Error('SLICE12_CANONICAL_FIXTURE_NETWORK_ROUTE_TRUTH_FORBIDDEN');
    });

    app = await buildApp({ env: noModelEnv, intakePublication });
    await app.ready();
    admin = createAdminPool();
    appPool = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
    intakeFixture = await prepareIntakeFixture(app, admin, appPool);
    migrator = new pg.Client({ connectionString: process.env['MIGRATION_DATABASE_URL'] });
    await migrator.connect();

    await migrator.query(
      `SELECT app.publish_compliance_feature_policy(
         'DIGITAL_USE_ASSESSMENT_RUNTIME','v1',NULL,1,
         'NOT_APPLICABLE','BASELINE','BASELINE','BASELINE','BASELINE',
         'Slice 12 canonical no-model reviewed basis','evidence://slice12/canonical-no-model',
         now() - interval '1 minute','migration:slice12-canonical-no-model'
       )`
    );
    await migrator.query(
      `SELECT app.publish_compliance_feature_policy(
         'DIGITAL_USE_FAMILY_ALLIANCE_RUNTIME','v1',NULL,1,
         'NOT_APPLICABLE','BASELINE','BASELINE','BASELINE','BASELINE',
         'Canonical Goal correction fixture','evidence://slice12/goal-correction',
         now() - interval '1 minute','migration:slice12-goal-correction'
       )`
    );
  });

  afterAll(async () => {
    await admin.query(
      `UPDATE compliance_feature_policies
          SET superseded_by_policy_id = NULL
        WHERE feature_code IN ('DIGITAL_USE_ASSESSMENT_RUNTIME','DIGITAL_USE_FAMILY_ALLIANCE_RUNTIME')
          AND feature_contract_revision='v1'`
    ).catch(() => undefined);
    await admin.query(
      `DELETE FROM compliance_feature_policies
        WHERE feature_code IN ('DIGITAL_USE_ASSESSMENT_RUNTIME','DIGITAL_USE_FAMILY_ALLIANCE_RUNTIME')
          AND feature_contract_revision='v1'`
    ).catch(() => undefined);
    await migrator.end().catch(() => undefined);
    await appPool.end().catch(() => undefined);
    await admin.end();
    await app.close();
    fetchSpy.mockRestore();
  });

  async function fixture(label: string, signInCode?: string): Promise<Fixture> {
    const manager = signInCode ? await login(app, signInCode) : await loginWithLabel(app, `du-canonical-${label}`);
    const family = await createFamily(app, manager.token, `du-canonical-${label}`);
    expect(family.statusCode, family.body).toBe(201);
    const familyId = family.json().id as string;

    const child = await createMember(app, manager.token, familyId, `du-canonical-target-${label}`, {
      ageBand: 'MINOR_14_17',
      ageBandSource: 'OTHER_MEMBER_RELAY',
    });
    expect(child.statusCode, child.body).toBe(201);
    const targetPersonId = child.json().personId as string;
    const kase = await createCase(app, manager.token, `du-canonical-${label}`);
    expect(kase.statusCode, kase.body).toBe(201);
    const caseId = kase.json().id as string;
    const initialVersion = kase.json().version as number;

    const message = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${caseId}/messages`,
      headers: commandHeaders(manager.token, `du-canonical-message-${label}`),
      payload: { content: 'I am concerned about the current digital-use problem.' },
    });
    expect(message.statusCode, message.body).toBe(201);

    const start = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${caseId}/assessments`,
      headers: commandHeaders(manager.token, `du-canonical-start-${label}`),
      payload: { expectedCaseVersion: initialVersion, targetPersonId },
    });
    expect(start.statusCode, start.body).toBe(200);
    const scene = track(start.json());
    expectCurrent(scene, 'A1001');
    return { manager, familyId, caseId, targetPersonId, scene };
  }

  async function respond(
    f: Fixture,
    scene: any,
    nodeCode: string,
    response: Record<string, unknown>,
    label: string
  ) {
    expectCurrent(scene, nodeCode);
    const result = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/scene/nodes/${nodeCode}/responses`,
      headers: {
        ...auth(f.manager.token),
        'idempotency-key': `du-canonical-${label}-${crypto.randomUUID()}`,
      },
      payload: {
        targetPersonId: f.targetPersonId,
        expectedCaseVersion: scene.caseVersion,
        expectedNodeRevision: scene.currentNode.revision,
        response,
        ...await readIntakePublicationRef(app, f.manager.token, f.caseId, nodeCode),
      },
    });
    expect(result.statusCode, result.body).toBe(200);
    return track(result.json());
  }

  async function triage(
    f: Fixture,
    impact: boolean,
    emotion: 'A' | 'B' | 'F',
    family?: 'A' | 'F'
  ) {
    let scene = await respond(f, f.scene, 'A1001', a1001(impact), 'a1001');
    expectCurrent(scene, '01002');
    scene = await respond(
      f,
      scene,
      '01002',
      { state: 'KNOWN', selections: [emotion] },
      '01002'
    );
    if (emotion === 'F') return scene;
    expectCurrent(scene, '01003');
    if (family === undefined) return scene;
    return respond(
      f,
      scene,
      '01003',
      { state: 'KNOWN', selection: family },
      '01003'
    );
  }

  async function confirmCurrentFormulation(f: Fixture, scene: any) {
    const current = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}/problem-formulations/current`,
      headers: auth(f.manager.token),
    });
    expect(current.statusCode, current.body).toBe(200);
    const formulation = current.json().current;
    expect(formulation?.status).toBe('PRESENTED');

    const confirmed = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/problem-formulations/${formulation.version}/confirm`,
      headers: {
        ...commandHeaders(
          f.manager.token,
          `du-canonical-confirm-${crypto.randomUUID()}`
        ),
        'if-match': `"case-v${scene.caseVersion}"`,
      },
      payload: {},
    });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    expect(confirmed.json().current?.status).toBe('CONFIRMED');

    const refreshed = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}/scene`,
      headers: auth(f.manager.token),
    });
    expect(refreshed.statusCode, refreshed.body).toBe(200);
    return track(refreshed.json());
  }

  function supportedGoalDependencies(formulation: any) {
    // Finding #1: Goal V1 dependencyRefs support EVIDENCE, CONSENT and PACKAGE.
    // PACKAGE must be preserved, never stripped: the Digital Use Problem
    // Formulation authority emits PACKAGE:DIGITAL_USE:<binding version> and the
    // Goal contract has to cover it exactly.
    const supported = (formulation.dependencyRefs ?? []).filter(
      (dependency: any) =>
        dependency.type === 'EVIDENCE' ||
        dependency.type === 'CONSENT' ||
        dependency.type === 'PACKAGE'
    );
    expect(supported.length).toBeGreaterThan(0);
    return supported;
  }

  async function confirmGoalCompatibleFormulation(f: Fixture, scene: any) {
    const current = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}/problem-formulations/current`,
      headers: auth(f.manager.token),
    });
    expect(current.statusCode, current.body).toBe(200);
    const formulation = current.json().current;
    expect(formulation?.status).toBe('PRESENTED');
    expect(
      formulation.dependencyRefs.some(
        (dependency: any) => dependency.type === 'PACKAGE'
      )
    ).toBe(true);

    const confirmed = await app.inject({
      method: 'POST',
      url:
        `/api/v1/cases/${f.caseId}/problem-formulations/` +
        formulation.version +
        '/confirm',
      headers: {
        ...commandHeaders(
          f.manager.token,
          `goal-v1-pf-confirm-${crypto.randomUUID()}`
        ),
        'if-match': `"case-v${scene.caseVersion}"`,
      },
      payload: {},
    });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    expect(confirmed.json().current?.status).toBe('CONFIRMED');

    const refreshed = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}/scene`,
      headers: auth(f.manager.token),
    });
    expect(refreshed.statusCode, refreshed.body).toBe(200);
    return track(refreshed.json());
  }

  async function enterA2004ForGoal(f: Fixture) {
    let scene = await triage(f, true, 'A', 'A');
    expectCurrent(scene, 'A2003');
    scene = await confirmGoalCompatibleFormulation(f, scene);
    expectCurrent(scene, 'A2003');
    scene = await respond(f, scene, 'A2003', a2003Response(), 'goal-a2003');
    expectCurrent(scene, 'A2004');
    return scene;
  }

  async function enterA2004(f: Fixture) {
    let scene = await triage(f, true, 'A', 'A');
    expectCurrent(scene, 'A2003');
    scene = await confirmCurrentFormulation(f, scene);
    expectCurrent(scene, 'A2003');
    scene = await respond(f, scene, 'A2003', a2003Response(), 'a2003');
    expectCurrent(scene, 'A2004');
    return scene;
  }

  describe('A2001 W real HTTP and PostgreSQL 18', () => {
    let origin: string;
    const sessionCodes = new WeakMap<Fixture, string>();
    interface HttpResult {
      statusCode: number;
      headers: Record<string, string | string[] | undefined>;
      body: string;
      json(): any;
    }
    async function http(input: {
      method: string; url: string; headers?: Record<string, string>; payload?: unknown;
    }): Promise<HttpResult> {
      return new Promise((resolve, reject) => {
        const body = input.payload === undefined ? undefined : JSON.stringify(input.payload);
        const request = httpRequest(new URL(input.url, origin), {
          method: input.method,
          headers: { ...input.headers, ...(body === undefined ? {} : {
            'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)),
          }) },
        }, response => {
          const chunks: Buffer[] = [];
          response.on('data', chunk => chunks.push(Buffer.from(chunk)));
          response.on('error', reject);
          response.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            resolve({ statusCode: response.statusCode!, headers: response.headers,
              body: text, json: () => JSON.parse(text) });
          });
        });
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

    async function realRespond(f: Fixture, nodeCode: string, response: Record<string, unknown>,
      publicationRef?: Awaited<ReturnType<typeof readIntakePublicationRef>>
    ) {
      const node = f.scene.nodes.find((entry: any) => entry.nodeCode === nodeCode);
      expect(node).toBeDefined();
      const result = await http({
        method: 'POST', url: `/api/v1/cases/${f.caseId}/scene/nodes/${nodeCode}/responses`,
        headers: commandHeaders(f.manager.token, 'a2001-w-response'),
        payload: { targetPersonId: f.targetPersonId, expectedCaseVersion: f.scene.caseVersion,
          expectedNodeRevision: node.revision, response,
          ...(publicationRef ?? await readIntakePublicationRef(httpClient, f.manager.token, f.caseId, nodeCode)) },
      });
      expect(result.statusCode).toBe(200);
      f.scene = result.json();
      return f.scene;
    }

    async function realFixture(label: string, primary = false): Promise<Fixture & { initialId: string }> {
      const loginCode = `a2001-w-${label}-${crypto.randomUUID()}`;
      const manager = await login(httpClient, loginCode);
      const family = await createFamily(httpClient, manager.token, `a2001-w-${label}`);
      expect(family.statusCode).toBe(201);
      const familyId = family.json().id as string;
      const child = await createMember(httpClient, manager.token, familyId, label, {
        ageBand:'MINOR_14_17',ageBandSource:'OTHER_MEMBER_RELAY',
      });
      expect(child.statusCode).toBe(201);
      const targetPersonId = child.json().personId as string;
      const headers = commandHeaders(manager.token, 'a2001-start-primary');
      const kase = primary
        ? await http({ method: 'POST', url: '/api/v1/cases', headers, payload: { mode: 'START_PRIMARY' } })
        : await createCase(httpClient, manager.token, `a2001-w-${label}`);
      expect(kase.statusCode).toBe(201);
      const caseId = kase.json().id as string;
      const message = await http({ method: 'POST', url: `/api/v1/cases/${caseId}/messages`,
        headers: commandHeaders(manager.token, 'a2001-w-initial-raw'),
        payload: { content: 'Concern about digital use.', ...(primary ? {
          mode: 'INITIAL_PROBLEM_STATEMENT', expectedCaseVersion: kase.json().version, source: 'SELF_STATEMENT',
          submission: { kind: 'W1_CREATED', startIdempotencyKey: headers['idempotency-key'] },
        } : {}) } });
      expect(message.statusCode).toBe(201);
      const start = await http({ method: 'POST', url: `/api/v1/cases/${caseId}/assessments`,
        headers: commandHeaders(manager.token, 'a2001-w-start'),
        payload: { expectedCaseVersion: kase.json().version, targetPersonId,
          ...(primary ? { mode: 'INITIAL_PROBLEM_STATEMENT', initialStatementId: message.json().id } : {}) } });
      expect(start.statusCode,start.json().code).toBe(200);
      const f = { manager, familyId, caseId, targetPersonId, scene: start.json(), initialId: message.json().id };
      sessionCodes.set(f, loginCode);
      await realRespond(f, 'A1001', a1001(false));
      await realRespond(f, '01002', { state: 'KNOWN', selections: ['A'] });
      await realRespond(f, '01003', { state: 'KNOWN', selection: 'A' });
      expectCurrent(f.scene, 'A2001');
      return f;
    }

    describe('A1000 frozen professional content read', () => {
      interface A1000KnowledgeFixture {
        readonly version: ProfessionalKnowledgeVersionSnapshot;
        readonly proof: ProfessionalApprovalProof;
        readonly qualification: Extract<ProfessionalQualificationResult, { status: 'RESOLVED' }>;
        readonly packageRef: ProfessionalContentPackageRef;
      }

      let configuredApp: FastifyInstance | null = null;
      let configuredOrigin = '';
      let docText = '';
      let docHash = '';
      let baseKnowledge: A1000KnowledgeFixture | undefined;
      let badSourceKnowledge: A1000KnowledgeFixture | undefined;
      let badPayloadKnowledge: A1000KnowledgeFixture | undefined;
      let consumptionPolicyVersion = 0;
      const publishedPolicyIds: string[] = [];

      const sourceCalls = { policy: 0, eligibility: 0, approval: 0, qualification: 0, sceneBinding: 0 };
      const sourceHooks: {
        onPolicy: ((call: number) => void) | undefined;
        onEligibility: ((call: number) => void) | undefined;
        onApprovalResolve: ((call: number) => void) | undefined;
        onApprovalRevalidate: ((call: number) => void) | undefined;
        onQualificationResolve: ((call: number) => void) | undefined;
        onSceneBinding: ((call: number) => void) | undefined;
      } = {
        onPolicy: undefined,
        onEligibility: undefined,
        onApprovalResolve: undefined,
        onApprovalRevalidate: undefined,
        onQualificationResolve: undefined,
        onSceneBinding: undefined,
      };
      let sourcePolicies: A1000ApprovedPolicy[] = [];
      let sourceFacts: VerifiedKnowledgeEligibilityFacts = {
        stage: 'UNKNOWN', ageBand: 'UNKNOWN', locale: null,
        applicabilityFacts: null, exclusionFacts: null, riskLevel: 'UNKNOWN',
      };
      let sourceApproval: ProfessionalApprovalProviderResult = {
        status: 'UNAVAILABLE', reason: 'PROVIDER_UNAVAILABLE',
      };
      let sourceQualification: ProfessionalQualificationResult = {
        status: 'UNAVAILABLE', reason: 'UNINITIALIZED',
      };
      let sourceBinding: ScenePackageKnowledgeBindingResult = {
        status: 'INVALID', reason: 'UNINITIALIZED',
      };
      let sourcePolicyError: Error | undefined;

      const scopes = new Map<string, Fixture>();
      let detachedPolicyInput: unknown;
      let detachedEligibilityInput: unknown;
      let suspendDetachedKind: 'policy' | 'eligibility' | undefined;
      let detachedBarrier: Promise<void> | undefined;
      let detachedEntered: (() => void) | undefined;
      let mutateDetachedPolicyPurpose: string | undefined;
      let detachedPolicyMutationApplied: boolean | undefined;
      const a1000Source: A1000ProfessionalContentSource = {
        localAuthority: {
          acquire(scope) {
            const f = scopes.get(scope.caseId);
            sourceHooks.onPolicy?.(++sourceCalls.policy);
            const p = sourcePolicies[0];
            if (!f || scope.actorPersonId !== f.manager.personId || scope.targetPersonId !== f.targetPersonId ||
                scope.familyId !== f.familyId || sourcePolicies.length !== 1 || !p ||
                scope.versionId !== p.versionId || scope.revision !== p.revision ||
                sourceApproval.status !== 'RESOLVED' || sourceQualification.status !== 'RESOLVED') {
              return {status:'UNAVAILABLE'};
            }
            const current = () => ({policy:sourcePolicies[0], sceneBinding:sourceBinding, facts:sourceFacts,
              proof:sourceApproval.status==='RESOLVED'?sourceApproval.proof:null, qualification:sourceQualification});
            const snapshot = JSON.stringify(current());
            let active = true;
            return {status:'ACQUIRED',scope:{familyId:f.familyId,caseId:f.caseId,actorPersonId:f.manager.personId,
              targetPersonId:f.targetPersonId,versionId:p.versionId,revision:p.revision},
              value:{policy:p,sceneBinding:sourceBinding,facts:sourceFacts,proof:sourceApproval.proof,qualification:sourceQualification},
              validFrom:new Date(p.effectiveFrom),validUntil:p.effectiveTo===null?null:new Date(p.effectiveTo),
              stillCurrent:()=>active && snapshot === JSON.stringify(current()),
              release:()=>{if(!active)throw new Error('duplicate release');active=false;}};
          },
        },
        async loadApprovedPolicies(selector) {
          detachedPolicyInput = selector;
          if (mutateDetachedPolicyPurpose !== undefined) {
            detachedPolicyMutationApplied = Reflect.set(selector, 'purpose', mutateDetachedPolicyPurpose);
          }
          sourceCalls.policy += 1;
          sourceHooks.onPolicy?.(sourceCalls.policy);
          if (sourcePolicyError !== undefined) throw sourcePolicyError;
          if (suspendDetachedKind === 'policy') {
            suspendDetachedKind = undefined;
            detachedEntered?.();
            await detachedBarrier;
          }
          return structuredClone(sourcePolicies);
        },
        async resolveEligibilityFacts(input) {
          detachedEligibilityInput = input;
          sourceCalls.eligibility += 1;
          sourceHooks.onEligibility?.(sourceCalls.eligibility);
          if (suspendDetachedKind === 'eligibility') {
            suspendDetachedKind = undefined;
            detachedEntered?.();
            await detachedBarrier;
          }
          return structuredClone(sourceFacts);
        },
        approvalProvider: {
          async resolve(_request) {
            sourceCalls.approval += 1;
            sourceHooks.onApprovalResolve?.(sourceCalls.approval);
            return structuredClone(sourceApproval);
          },
          async revalidate(_request) {
            sourceCalls.approval += 1;
            sourceHooks.onApprovalRevalidate?.(sourceCalls.approval);
            return structuredClone(sourceApproval);
          },
        },
        qualificationProvider: {
          async resolve(_request) {
            sourceCalls.qualification += 1;
            sourceHooks.onQualificationResolve?.(sourceCalls.qualification);
            return structuredClone(sourceQualification);
          },
        },
        resolveSceneBinding(_scenePackageVersion) {
          sourceCalls.sceneBinding += 1;
          sourceHooks.onSceneBinding?.(sourceCalls.sceneBinding);
          return structuredClone(sourceBinding);
        },
      };

      async function publishConsumptionPolicy(applicability: 'NOT_APPLICABLE' | 'UNKNOWN') {
        const expected = consumptionPolicyVersion === 0 ? null : consumptionPolicyVersion;
        const nextVersion = consumptionPolicyVersion + 1;
        const { rows } = await migrator.query<{ id: string | null }>(
          `SELECT app.publish_compliance_feature_policy(
             'PROFESSIONAL_KNOWLEDGE_CONSUMPTION','v1',$1,$2,$3,
             'BASELINE','BASELINE','BASELINE','BASELINE',$4,$5,
             clock_timestamp() - interval '1 minute','migration:slice12-a1000'
           ) AS id`,
          [
            expected,
            nextVersion,
            applicability,
            applicability === 'UNKNOWN' ? null : 'Slice 12 A1000 isolated consumption basis',
            applicability === 'UNKNOWN' ? null : 'evidence://slice12/a1000',
          ]
        );
        const id = rows[0]?.id;
        if (typeof id !== 'string' || id.length === 0) {
          throw new Error('publish_compliance_feature_policy returned no policy id');
        }
        publishedPolicyIds.push(id);
        consumptionPolicyVersion = nextVersion;
      }

      async function a1000Staff(label: string) {
        const actor = await loginWithLabel(app, label + crypto.randomUUID());
        const { rows: [assignment] } = await admin.query<{ id: string }>(
          `INSERT INTO staff_assignments (account_id, person_id, capability, scope_type, granted_by_account_id, valid_from)
           VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1,clock_timestamp() - interval '1 minute') RETURNING id`,
          [actor.accountId, actor.personId],
        );
        return { ...actor, assignmentId: assignment!.id };
      }

      function baseSources(): ProfessionalKnowledgeSourceSnapshot[] {
        return [{
          sourceRef: 'Docs/V1产品需求.md',
          sourceVersion: 'v3.9',
          sourceHash: docHash,
          locator: '1889–1935',
          metadata: {
            sourceBlob: '41a04a12db3d3a6ce59141e136de968f8a4944ee',
            sectionHeading: '使用手机的建议',
          },
        }];
      }

      const baseApprovalScope = {
        product: 'V1' as const,
        sceneCode: 'DIGITAL_USE',
        scenePackageVersion: 'v1',
        stages: ['ASSESSMENT'],
        ageBands: ['MINOR_14_17' as const],
        locale: 'zh-CN',
      };

      async function createA1000Knowledge(
        label: string,
        overrides: {
          readonly content?: Readonly<Record<string, unknown>>;
          readonly sources?: readonly ProfessionalKnowledgeSourceSnapshot[];
          readonly semanticVersion?: string;
        } = {}
      ): Promise<A1000KnowledgeFixture> {
        const author = await a1000Staff(`a1000-${label}-author-`);
        const reviewer = await a1000Staff(`a1000-${label}-reviewer-`);
        const content = overrides.content ?? { nodeCode: 'A1000', policyVersion: 1, body: docText };
        const sources = overrides.sources ?? baseSources();
        const packageRef: ProfessionalContentPackageRef = {
          packageId: 'digital-use-a1000-content',
          packageVersion: '3.9.0',
          contentHash: hashProfessionalKnowledgeContent(content),
        };
        const candidate = {
          knowledgeKey: `a1000-${label}-${crypto.randomUUID()}`,
          semanticVersion: overrides.semanticVersion ?? '1.0.0',
          content,
          sources,
          contentHash: hashProfessionalKnowledgeContent(content),
          sourceSetHash: hashProfessionalKnowledgeSourceSet(sources),
          scope: {
            ...baseApprovalScope,
            applicability: ['GENERAL_ADVICE'],
            exclusions: ['A1000_EXCLUDED'],
            riskLevels: ['LOW' as const],
            professionalContentPackageRef: packageRef,
          },
        };
        const created = await createKnowledgeCandidate({
          pool: appPool, ...author, idempotencyKey: crypto.randomUUID(), candidate,
        });
        const now = Date.now();
        const qualification: Extract<ProfessionalQualificationResult, { status: 'RESOLVED' }> = {
          status: 'RESOLVED',
          qualificationRef: `a1000-qualification-${label}`,
          reviewerIdentity: `a1000-reviewer-${label}`,
          reviewerAccountId: reviewer.accountId,
          reviewerPersonId: reviewer.personId,
          scope: baseApprovalScope,
          validFrom: new Date(now - 60_000).toISOString(),
          validTo: new Date(now + 15 * 60_000).toISOString(),
        };
        const qualificationProvider: ProfessionalQualificationProvider = {
          async resolve() { return qualification; },
        };
        await recordKnowledgeReview({
          pool: appPool, ...reviewer, idempotencyKey: crypto.randomUUID(),
          versionId: created.versionId, expectedRevision: created.revision,
          outcome: 'REVIEWED', qualificationProvider,
          reviewerIdentity: qualification.reviewerIdentity,
          qualificationRef: qualification.qualificationRef,
        });
        const versionBeforeRelease = await withProfessionalKnowledgeAdminTransaction(
          appPool, reviewer, (tx) => getProfessionalKnowledgeVersion(tx, created.versionId)
        );
        expect(versionBeforeRelease).not.toBeNull();
        const proof: ProfessionalApprovalProof = {
          proofId: `a1000-proof-${label}-${crypto.randomUUID()}`,
          knowledgeId: created.knowledgeId,
          semanticVersion: candidate.semanticVersion,
          contentHash: candidate.contentHash,
          sourceSetHash: candidate.sourceSetHash,
          semanticBindingHash: hashProfessionalKnowledgeApprovalBinding(versionBeforeRelease!),
          sourceRefs: sources.map((source) => source.sourceRef),
          scope: baseApprovalScope,
          professionalContentPackageRef: packageRef,
          reviewerIdentity: qualification.reviewerIdentity,
          reviewerAccountId: reviewer.accountId,
          reviewerPersonId: reviewer.personId,
          staffAssignmentRef: reviewer.assignmentId,
          staffCapability: 'PROFESSIONAL_REVIEW',
          qualificationRef: qualification.qualificationRef,
          qualificationScope: baseApprovalScope,
          approvalStatus: 'APPROVED',
          publicationStatus: 'EFFECTIVE',
          reviewedAt: new Date(now - 2_000).toISOString(),
          effectiveFrom: new Date(now - 2_000).toISOString(),
          effectiveTo: new Date(now + 15 * 60_000).toISOString(),
        };
        expect(matchesCurrentProfessionalApprovalProof(versionBeforeRelease!, proof, new Date())).toBe(true);
        const approvalProvider: ProfessionalApprovalProvider = {
          async resolve() { return { status: 'RESOLVED', proof }; },
          async revalidate() { return { status: 'RESOLVED', proof }; },
        };
        const released = await releaseKnowledgeVersion({
          pool: appPool, ...reviewer, idempotencyKey: crypto.randomUUID(),
          versionId: created.versionId, expectedRevision: versionBeforeRelease!.revision,
          approvalProofId: proof.proofId, qualificationProvider, approvalProvider,
          sceneBindingResolver(scenePackageVersion) {
            return {
              status: 'RESOLVED',
              sceneCode: baseApprovalScope.sceneCode,
              scenePackageVersion,
              refs: [{
                knowledgeId: proof.knowledgeId,
                semanticVersion: proof.semanticVersion,
                contentHash: proof.contentHash,
                sourceSetHash: proof.sourceSetHash,
              }],
            };
          },
        });
        const finalVersion = await withProfessionalKnowledgeAdminTransaction(
          appPool, reviewer, (tx) => getProfessionalKnowledgeVersion(tx, created.versionId)
        );
        expect(finalVersion).not.toBeNull();
        expect(finalVersion!.revision).toBe(released.revision);
        expect(matchesCurrentProfessionalApprovalProof(finalVersion!, proof, new Date())).toBe(true);
        return { version: finalVersion!, proof, qualification, packageRef };
      }

      function policyFor(
        knowledge: A1000KnowledgeFixture,
        overrides: Partial<A1000ApprovedPolicy> = {}
      ): A1000ApprovedPolicy {
        return {
          product: 'V1',
          sceneCode: 'DIGITAL_USE',
          scenePackageVersion: 'v1',
          nodeCode: 'A1000',
          purpose: 'GENERAL_ADVICE',
          policyVersion: 1,
          status: 'CURRENT',
          effectiveFrom: new Date(Date.now() - 60_000).toISOString(),
          effectiveTo: new Date(Date.now() + 15 * 60_000).toISOString(),
          professionalContentPackageRef: knowledge.packageRef,
          versionId: knowledge.version.id,
          revision: knowledge.version.revision,
          sceneRef: {
            knowledgeId: knowledge.version.knowledgeId,
            semanticVersion: knowledge.version.semanticVersion,
            contentHash: knowledge.version.contentHash,
            sourceSetHash: knowledge.version.sourceSetHash,
          },
          ...overrides,
        };
      }

      function sceneBindingFor(knowledge: A1000KnowledgeFixture): ScenePackageKnowledgeBindingResult {
        return {
          status: 'RESOLVED',
          sceneCode: 'DIGITAL_USE',
          scenePackageVersion: 'v1',
          refs: [{
            knowledgeId: knowledge.version.knowledgeId,
            semanticVersion: knowledge.version.semanticVersion,
            contentHash: knowledge.version.contentHash,
            sourceSetHash: knowledge.version.sourceSetHash,
          }],
        };
      }

      function resetSource() {
        const knowledge = baseKnowledge;
        if (!knowledge) throw new Error('A1000 base fixture not initialized');
        sourcePolicies = [policyFor(knowledge)];
        sourceFacts = {
          stage: 'ASSESSMENT',
          ageBand: 'MINOR_14_17',
          locale: 'zh-CN',
          applicabilityFacts: ['GENERAL_ADVICE'],
          exclusionFacts: [],
          riskLevel: 'LOW',
        };
        sourceApproval = { status: 'RESOLVED', proof: structuredClone(knowledge.proof) };
        sourceQualification = structuredClone(knowledge.qualification);
        sourceBinding = sceneBindingFor(knowledge);
        sourcePolicyError = undefined;
        detachedPolicyInput = undefined;
        detachedEligibilityInput = undefined;
        suspendDetachedKind = undefined;
        detachedBarrier = undefined;
        detachedEntered = undefined;
        mutateDetachedPolicyPurpose = undefined;
        detachedPolicyMutationApplied = undefined;
        sourceCalls.policy = 0;
        sourceCalls.eligibility = 0;
        sourceCalls.approval = 0;
        sourceCalls.qualification = 0;
        sourceCalls.sceneBinding = 0;
        sourceHooks.onPolicy = undefined;
        sourceHooks.onEligibility = undefined;
        sourceHooks.onApprovalResolve = undefined;
        sourceHooks.onApprovalRevalidate = undefined;
        sourceHooks.onQualificationResolve = undefined;
        sourceHooks.onSceneBinding = undefined;
      }

      function expectNoSourceCalls() {
        expect(sourceCalls).toEqual({
          policy: 0, eligibility: 0, approval: 0, qualification: 0, sceneBinding: 0,
        });
      }

      async function asConfigured<T>(operation: () => Promise<T>): Promise<T> {
        const previous = origin;
        origin = configuredOrigin;
        try {
          return await operation();
        } finally {
          origin = previous;
        }
      }

      async function enterA1000(label: string) {
        const f = await realFixture(`${label}-${crypto.randomUUID().slice(0, 8)}`);
        scopes.set(f.caseId, f);
        expectCurrent(f.scene, 'A2001');
        await realRespond(f, 'A2001', { choice: 'GENERAL_ADVICE' });
        expectCurrent(f.scene, 'A1000');
        return { f };
      }

      const readA1000 = (f: Pick<Fixture, 'caseId' | 'manager'>) => http({
        method: 'GET',
        url: `/api/v1/cases/${f.caseId}/scene/nodes/A1000`,
        headers: auth(f.manager.token),
      });

      const readScene = (f: Pick<Fixture, 'caseId' | 'manager'>) => http({
        method: 'GET',
        url: `/api/v1/cases/${f.caseId}/scene`,
        headers: auth(f.manager.token),
      });

      function expectA1000Unavailable(result: HttpResult, f: Fixture) {
        expect(result.statusCode).toBe(200);
        expect(result.headers['cache-control']).toBe('private, no-store');
        const body = result.json();
        expect(body.caseId).toBe(f.caseId);
        expect(body.targetPersonId).toBe(f.targetPersonId);
        expect(body.sceneCode).toBe('DIGITAL_USE');
        expect(body.scenePackageVersion).toBe('v1');
        expect(body.node.nodeCode).toBe('A1000');
        expect(body.content).toMatchObject({
          nodeCode: 'A1000',
          availability: 'UNAVAILABLE',
          authorityKind: null,
          provenance: null,
          body: null,
          question: null,
        });
        expect(body.content.missing).toEqual(expect.any(Array));
        expect(body.content.missing.length).toBeGreaterThan(0);
      }

      function waitForA1000TestDeadline<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
        return new Promise<T>((resolve, reject) => {
          const timer = setTimeout(() => {
            reject(new Error('A1000 HTTP regression exceeded its bounded test wait'));
          }, timeoutMs);
          promise.then(
            (value) => {
              clearTimeout(timer);
              resolve(value);
            },
            (error: unknown) => {
              clearTimeout(timer);
              reject(error);
            }
          );
        });
      }

      async function expectA1000ReturnMainHandoff(f: Fixture) {
        const scene = await readScene(f);
        expect(scene.statusCode).toBe(200);
        const body = scene.json();
        expect(body.caseId).toBe(f.caseId);
        expect(body.routeReasonCode).toBe('RETURN_MAIN');
        expect(body.activeNodes).toEqual([]);
        const a1000Nodes = (body.nodes as ReadonlyArray<{
          readonly nodeCode: string;
          readonly status: string;
          readonly branchReasonCodes?: readonly string[];
        }>).filter((node) => node.nodeCode === 'A1000');
        expect(a1000Nodes).toHaveLength(1);
        expect(a1000Nodes[0]!.status).toBe('COMPLETED');
        expect(a1000Nodes[0]!.branchReasonCodes).toContain('RETURN_MAIN');
      }

      function expectA1000Available(
        result: HttpResult,
        f: Fixture,
        knowledge: A1000KnowledgeFixture
      ) {
        expect(result.statusCode).toBe(200);
        expect(result.headers['cache-control']).toBe('private, no-store');
        const body = result.json();
        expect(Object.keys(body).sort()).toEqual([
          'activeNodes', 'artifacts', 'caseId', 'caseVersion', 'content', 'downstream',
          'node', 'reachableNodes', 'recovery', 'routeReasonCode', 'sceneCode',
          'scenePackageVersion', 'targetCatalog', 'targetPersonId',
          'targetSelectionRevision', 'targets',
        ]);
        expect(body.caseId).toBe(f.caseId);
        expect(body.targetPersonId).toBe(f.targetPersonId);
        expect(body.sceneCode).toBe('DIGITAL_USE');
        expect(body.scenePackageVersion).toBe('v1');
        expect(body.node.nodeCode).toBe('A1000');
        expect(Object.keys(body.content).sort()).toEqual([
          'authorityKind', 'availability', 'body', 'contentVersion', 'missing',
          'nodeCode', 'provenance', 'question',
        ]);
        expect(body.content).toMatchObject({
          nodeCode: 'A1000',
          contentVersion: knowledge.version.semanticVersion,
          availability: 'AVAILABLE',
          authorityKind: 'PROFESSIONAL_PUBLISHED',
          provenance: {
            authorityDocument: 'Docs/V1产品需求.md',
            authorityDocumentVersion: 'v3.9',
            sourceBlob: '41a04a12db3d3a6ce59141e136de968f8a4944ee',
            sectionHeading: '使用手机的建议',
            contentVersion: knowledge.version.semanticVersion,
          },
          question: null,
          missing: [],
        });
        expect(body.content.body).toEqual(expect.any(String));
        const returnedBody = body.content.body as string;
        expect(returnedBody.length).toBe(docText.length);
        const returnedHash = createHash('sha256').update(returnedBody, 'utf8').digest('hex');
        expect(returnedHash).toBe(docHash);
        expect(returnedHash).toBe('ba2c4d0c55a54e070f207fff2582a6fc7df632e276a73b1ce6e822cbbf86e1c7');
      }

      async function forceSafetyHold(caseId: string) {
        const held = await admin.query(
          "UPDATE cases SET status='SAFETY_HOLD',version=version+1 WHERE id=$1 AND status='OPEN'", [caseId]);
        expect(held.rowCount).toBe(1);
      }

      beforeAll(async () => {
        docText = readFileSync(new URL('../../Docs/V1产品需求.md', import.meta.url), 'utf8')
          .split('\n').slice(1888, 1935).join('\n') + '\n';
        docHash = createHash('sha256').update(docText, 'utf8').digest('hex');
        expect(docHash).toBe('ba2c4d0c55a54e070f207fff2582a6fc7df632e276a73b1ce6e822cbbf86e1c7');
        expect(docText.endsWith('\n')).toBe(true);

        await publishConsumptionPolicy('NOT_APPLICABLE');
        baseKnowledge = await createA1000Knowledge('base');
        badSourceKnowledge = await createA1000Knowledge('bad-source', {
          sources: [{
            sourceRef: 'Docs/Wrong.md',
            sourceVersion: 'v3.9',
            sourceHash: docHash,
            locator: '1889–1935',
            metadata: {
              sourceBlob: '41a04a12db3d3a6ce59141e136de968f8a4944ee',
              sectionHeading: '使用手机的建议',
            },
          }],
        });
        badPayloadKnowledge = await createA1000Knowledge('bad-payload', {
          content: {
            nodeCode: 'A1000',
            policyVersion: 1,
            body: docText,
            extra: 'unexpected',
          },
        });
        resetSource();

        const configuredEnv = { ...process.env };
        for (const key of Object.keys(configuredEnv)) {
          if (MODEL_ENV_PATTERN.test(key)) delete configuredEnv[key];
        }
        expect(Object.keys(configuredEnv).some((key) => MODEL_ENV_PATTERN.test(key))).toBe(false);
        configuredApp = await buildApp({
          env: configuredEnv,
          intakePublication,
          digitalUseA1000Source: a1000Source,
        });
        await configuredApp.ready();
        configuredOrigin = await configuredApp.listen({ host: '127.0.0.1', port: 0 });
      });

      afterAll(async () => {
        try {
          if (publishedPolicyIds.length === 0) return;
          const deleted = await admin.query(
            `DELETE FROM compliance_feature_policies
              WHERE id = ANY($1::uuid[])
                AND feature_code = 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION'
                AND feature_contract_revision = 'v1'
                AND publication_source_ref = 'migration:slice12-a1000'`,
            [publishedPolicyIds]
          );
          if (deleted.rowCount !== publishedPolicyIds.length) {
            throw new Error(
              `Expected to delete ${publishedPolicyIds.length} published policies, affected ${deleted.rowCount}`
            );
          }
        } finally {
          if (configuredApp) await configuredApp.close();
        }
      });

      async function reopenAfterAdvice(saved: boolean) {
        resetSource();
        const f = await realFixture(saved ? 'saved-advice' : 'open-advice', true);
        const entry = await visit(f);
        scopes.set(f.caseId, f);
        const before = await writes(f);
        if (saved) {
          const answer = await submit(f, await firstAnswer(f));
          expect(answer.statusCode).toBe(201);
          expect(answer.json().persisted).toBe(true);
          expect(answer.json().state).toBe('FAILED');
          expect(answer.json().error_code).toBe('DIALOGUE_RUNTIME_UNAVAILABLE');
          expectOneWrite(before, await writes(f));
        }
        const committed = await writes(f);
        expect(committed.links).toBe(saved ? 1 : 0);
        expect(committed.runs).toBe(saved ? 1 : 0);
        await realRespond(f, 'A2001', { choice: 'GENERAL_ADVICE' });
        expectCurrent(f.scene, 'A1000');
        const detail = await readA1000(f);
        if (saved) expectA1000Unavailable(detail, f);
        else {
          const knowledge = baseKnowledge;
          if (!knowledge) throw new Error('Missing configured A1000 knowledge fixture for after-advice test');
          expectA1000Available(detail, f, knowledge);
        }
        await realRespond(f, 'A1000', { action: 'RETURN_MAIN' });
        await expectA1000ReturnMainHandoff(f);
        expect((await http({ method: 'POST', url: '/api/v1/auth/logout', headers: auth(f.manager.token) })).statusCode).toBe(204);
        expect((await readScene(f)).statusCode).toBe(401);
        const manager = await login(httpClient, sessionCodes.get(f)!);
        expect(manager.personId).toBe(f.manager.personId);
        expect(manager.accountId).toBe(f.manager.accountId);
        const path = `/api/v1/cases/${f.caseId}`;
        async function read(suffix: string, viewStatus?: 'AVAILABLE' | 'UNAVAILABLE') {
          const result = await http({ method: 'GET', url: path + suffix, headers: auth(manager.token) });
          expect(result.statusCode, suffix).toBe(200);
          if (viewStatus) {
            expect(result.json().status, suffix).toBe(viewStatus);
            expect(result.headers['cache-control'] ?? '').toContain('no-store');
          }
          return result.json();
        }
        const scene = await read('/scene');
        expect(scene.caseId).toBe(f.caseId);
        expect(scene.targetPersonId).toBe(f.targetPersonId);
        expect(scene.activeNodes).toEqual([]);
        expect((await read('')).phase).toBe('ASSESSMENT');
        expect((await read('/problem-formulations/current')).current).toBeNull();
        const completed = (code: string) => {
          const matches = scene.nodes.filter((node: { nodeCode: string }) => node.nodeCode === code);
          expect(matches.length).toBe(1);
          expect(matches[0].status).toBe('COMPLETED');
          return matches[0];
        };
        const choice = completed('A2001');
        const advice = completed('A1000');
        const returned = await visit(f);
        expect(returned.a2001_visit_id).toBe(entry.a2001_visit_id);
        expect(returned.revision).toBe(choice.revision);
        async function expectUnchanged() {
          const latest = await read('/scene');
          expect(latest.caseVersion).toBe(scene.caseVersion);
          expect(latest.nodes).toEqual(scene.nodes);
          expect(latest.activeNodes).toEqual([]);
          expect((await read('')).phase).toBe('ASSESSMENT');
          expect((await read('/problem-formulations/current')).current).toBeNull();
          expect(await visit(f)).toEqual(returned);
          expect(await writes(f)).toEqual(committed);
        }
        return { f, path, manager, read, scene, choice, advice, returned, committed, expectUnchanged };
      }

      it.each([false, true])('R1 after advice: ordinary resume and choice stay at home (saved: %s)', async saved => {
        async function check() {
          const { path, manager, scene, choice, expectUnchanged } = await reopenAfterAdvice(saved);
          const payload = { targetPersonId: scene.targetPersonId, expectedCaseVersion: scene.caseVersion };
          const resume = await http({ method: 'POST', url: path + '/assessments',
            headers: commandHeaders(manager.token, 'resume-after-advice'), payload });
          expect(resume.statusCode).toBe(200);
          await expectUnchanged();
          const ordinary = await http({ method: 'POST', url: path + '/scene/nodes/A2001/responses',
            headers: commandHeaders(manager.token, 'ordinary-after-advice'),
            payload: { ...payload, expectedNodeRevision: choice.revision, response: { choice: 'CONTINUE_DIGITAL_USE' } },
          });
          expect(ordinary.statusCode).toBe(409);
          expect(ordinary.json().code).toBe('SCENE_NODE_UNREACHABLE');
          await expectUnchanged();
        }
        await (saved ? check() : asConfigured(check));
      });

      it.each([false, true])('R9 after advice: explicit new choice reaches understanding and goals (saved: %s)', async saved => {
        async function check() {
          const networkBefore = networkRouteTruthCalls;
          const { f, path, manager, read, scene, choice, advice, returned, committed, expectUnchanged } =
            await reopenAfterAdvice(saved);
          const view = '/scene?view=A2001_AFTER_ADVICE';
          const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
          expect(scene.caseId).toMatch(uuid);
          expect(scene.targetPersonId).toMatch(uuid);
          for (const revision of [scene.caseVersion, choice.revision, advice.revision]) {
            expect(Number.isInteger(revision) && revision >= 0 && revision <= 2147483647).toBe(true);
          }
          expect(scene.caseVersion).toBeGreaterThan(0);
          const available = await read(view, 'AVAILABLE');
          const expected = {
            status: 'AVAILABLE', caseId: scene.caseId, targetPersonId: scene.targetPersonId,
            caseVersion: scene.caseVersion, scenePackageVersion: 'v1', a2001NodeRevision: choice.revision,
            a1000NodeRevision: advice.revision, allowedChoices: ['CONTINUE_DIGITAL_USE'],
          };
          for (const result of [available, await read(view, 'AVAILABLE')]) {
            expect(Object.keys(result).sort()).toEqual(Object.keys(expected).sort());
            expect(result).toStrictEqual(expected);
          }
          await expectUnchanged();
          const { rows } = await admin.query(`SELECT metadata->>'nodeCode' AS code,
            (metadata->>'nodeRevision')::integer AS revision FROM case_events
            WHERE case_id=$1 AND event_type='CASE_DIGITAL_USE_NODE_COMPLETED'
            AND metadata->>'nodeCode' IN ('A1000','A2001') ORDER BY code`, [f.caseId]);
          expect(rows).toEqual([{ code: 'A1000', revision: advice.revision }, { code: 'A2001', revision: choice.revision }]);
          const response = await http({ method: 'POST', url: path + '/scene/nodes/A2001/responses',
            headers: { ...auth(manager.token), 'idempotency-key': crypto.randomUUID() },
            payload: { targetPersonId: available.targetPersonId, expectedCaseVersion: available.caseVersion,
              expectedNodeRevision: available.a2001NodeRevision, expectedScenePackageVersion: available.scenePackageVersion,
              response: { action: 'CONTINUE_AFTER_ADVICE', choice: 'CONTINUE_DIGITAL_USE',
                expectedAdviceRevision: available.a1000NodeRevision } },
          });
          expect(response.statusCode).toBe(200);
          expectCurrent(response.json(), 'A2003');
          const presented = await read('/scene');
          expectCurrent(presented, 'A2003');
          expect(presented.nodes.find((node: { nodeCode: string }) => node.nodeCode === 'A1000')).toEqual(advice);
          expect(await visit(f)).toMatchObject({ id: returned.id, a2001_visit_id: returned.a2001_visit_id,
            status: 'COMPLETED', revision: returned.revision + 1 });
          expect((await read('')).phase).toBe('PROBLEM_FORMULATION');
          const current = '/problem-formulations/current';
          const formulation = (await read(current)).current;
          expect(formulation.status).toBe('PRESENTED');
          const original = { type: 'DIALOGUE_MESSAGE', id: f.initialId };
          expect(formulation.primaryProblem.evidenceRefs).toEqual([original]);
          expect(formulation.evidenceRefs.filter((ref: { type: string }) => ref.type === 'DIALOGUE_MESSAGE')).toEqual([original]);
          const unavailable = await read(view, 'UNAVAILABLE');
          expect(Object.keys(unavailable)).toEqual(['status']);
          expect(unavailable.status).toBe('UNAVAILABLE');
          const confirm = await http({ method: 'POST', url: path + `/problem-formulations/${formulation.version}/confirm`,
            headers: { ...commandHeaders(manager.token, 'confirm-after-advice'), 'if-match': `"case-v${presented.caseVersion}"` },
            payload: {},
          });
          expect(confirm.statusCode).toBe(200);
          const confirmed = (await read(current)).current;
          expect(confirmed.status).toBe('CONFIRMED');
          expect(confirmed.version).toBe(formulation.version);
          expect(confirmed.primaryProblem.evidenceRefs).toEqual([original]);
          expect((await read('')).phase).toBe('GOALS');
          expectCurrent(await read('/scene'), 'A2003');
          expect((await read('/scene/nodes/A2003')).content.interview.fields).toHaveLength(5);
          const { rows: [sideEffects] } = await admin.query(`SELECT
            (SELECT count(*)::integer FROM ai_runs WHERE case_id=$1 AND
              (task_name IS NOT NULL OR task_binding IS NOT NULL OR started_at IS NOT NULL OR send_state IS NOT NULL)) AS executions,
            (SELECT count(*)::integer FROM tasks WHERE case_id=$1) AS tasks,
            (SELECT count(*)::integer FROM case_followup_schedules WHERE case_id=$1) AS schedules`, [f.caseId]);
          expect(sideEffects).toEqual({ executions: 0, tasks: 0, schedules: 0 });
          expect(await writes(f)).toEqual(committed);
          expect(networkRouteTruthCalls).toBe(networkBefore);
        }
        await (saved ? check() : asConfigured(check));
      });

      const adviceView = '/scene?view=A2001_AFTER_ADVICE';
      const choicePrefix = 'DUA:v1:a2001.user_choice:';
      const unchangedTables = [
        'dialogue_messages', 'digital_use_assessment_context', 'a2001_first_answer_links',
        'goals', 'plan_versions', 'intervention_instances', 'data_requests', 'case_followup_schedules',
        'tasks', 'ai_runs',
      ];

      async function prepareContinuation(saved = true) {
        const state = await reopenAfterAdvice(saved);
        const { f, manager, path, read } = state;
        const scopes = [
          ...[...unchangedTables, 'scene_node_states', 'case_events', 'assertions', 'problem_formulations']
            .map(table => [table, 'case_id', f.caseId] as const),
          ['cases', 'id', f.caseId],
          ['consent_records', 'family_id', f.familyId],
          ['business_audit_events', 'family_id', f.familyId],
          ['idempotency_keys', 'actor_account_id', manager.accountId],
        ] as const;
        async function snapshot() {
          const hashes: Record<string, string[]> = {};
          for (const [table, column, id] of scopes) {
            const { rows } = await admin.query<{ digest: string }>(
              `SELECT md5(to_jsonb(t)::text) AS digest FROM ${table} t WHERE ${column}=$1 ORDER BY digest`, [id]);
            hashes[table] = rows.map(row => row.digest);
          }
          return hashes;
        }
        const before = await snapshot();
        const view = await read(adviceView, 'AVAILABLE');
        const payload = {
          targetPersonId: view.targetPersonId, expectedCaseVersion: view.caseVersion,
          expectedNodeRevision: view.a2001NodeRevision, expectedScenePackageVersion: view.scenePackageVersion,
          response: { action: 'CONTINUE_AFTER_ADVICE', choice: 'CONTINUE_DIGITAL_USE',
            expectedAdviceRevision: view.a1000NodeRevision },
        };
        function post(body: unknown = payload, key: string = crypto.randomUUID(), actor = manager, node = 'A2001') {
          return http({ method: 'POST', url: path + `/scene/nodes/${node}/responses`,
            headers: { ...auth(actor.token), 'idempotency-key': key }, payload: body });
        }
        function rejected(result: HttpResult, status: number, code: string) {
          expect(result.statusCode).toBe(status);
          expect(result.json().code).toBe(code);
          expect(result.headers.location).toBeUndefined();
          expect([f.caseId, f.targetPersonId, 'CONTINUE_DIGITAL_USE', 'DUA:v1', 'A2003', 'GENERAL_ADVICE',
            'firstAnswerChallenge', 'routeReasonCode'].some(value => result.body.includes(value))).toBe(false);
        }
        async function unavailable() {
          const result = await read(adviceView, 'UNAVAILABLE');
          expect(Object.keys(result)).toEqual(['status']);
        }
        expect(await snapshot()).toEqual(before);
        const { rows } = await admin.query<{ id: string }>(
          `SELECT id FROM assertions WHERE case_id=$1 AND starts_with(content,$2)`, [f.caseId, choicePrefix]);
        expect(rows.length).toBe(1);
        return { ...state, view, payload, post, rejected, unavailable, snapshot, before, originalId: rows[0]!.id };
      }

      it('U16 historical primary: a new session reads only the original verified primary; evidence remains private', async () => {
        const { f, path, manager, read, post, snapshot } = await prepareContinuation();
        const historyPath = path + '/problem-formulations/current?view=HISTORICAL_PRIMARY';
        const get = (token: string, url = historyPath) => http({ method: 'GET', url, headers: auth(token) });
        expect((await get(manager.token)).json()).toStrictEqual({ sourceDisclosure: 'HIDDEN' });
        expect((await post()).statusCode).toBe(200);
        const current = await read('/problem-formulations/current');
        const text = current.current.primaryProblem.text;
        expect(text.length).toBeGreaterThan(3);
        const close = await http({ method: 'POST', url: path + '/close',
          headers: { ...commandHeaders(manager.token, 'u16-close'), 'if-match': `"case-v${current.caseVersion}"` },
          payload: { reason: 'USER_WITHDREW' } });
        expect(close.statusCode, close.body).toBe(200);
        expect((await http({ method:'POST', url:'/api/v1/auth/logout', headers:auth(manager.token) })).statusCode).toBe(204);
        expect((await get(manager.token)).statusCode).toBe(401);
        const renewed = await login(httpClient, sessionCodes.get(f)!);
        const other = await createCase(httpClient, renewed.token, 'U16-new-case');
        expect(other.statusCode).toBe(201);
        expect((await get(renewed.token, '/api/v1/cases/' + other.json().id + '/problem-formulations/current?view=HISTORICAL_PRIMARY')).json())
          .toStrictEqual({sourceDisclosure:'HIDDEN'});
        const before = await snapshot();
        const positive = await get(renewed.token);
        expect(positive.statusCode, positive.body).toBe(200);
        expect(positive.headers['cache-control']).toContain('no-store');
        expect(positive.json()).toStrictEqual({ sourceDisclosure:'DIRECT', primaryProblem:text });
        expect(await snapshot()).toEqual(before);
        const stranger = await loginWithLabel(httpClient, 'u16-stranger');
        await createFamily(httpClient, stranger.token, 'u16-elsewhere');
        expect((await get(stranger.token)).statusCode).toBe(404);
        const row = (await admin.query(`SELECT id,metadata FROM business_audit_events WHERE
          family_id=$1 AND resource_id=$2 AND event_type='CASE_PROBLEM_FORMULATION_PRESENTED'`,
          [f.familyId,current.current.id])).rows[0]!;
        const original = row.metadata;
        for (const metadata of [ {...original, primaryDisclosure: undefined},
          {...original, primaryDisclosure:{...original.primaryDisclosure, caseId:other.json().id}},
          {...original, primaryDisclosure:{...original.primaryDisclosure, version:current.current.version+1}},
          {...original, primaryDisclosure:{...original.primaryDisclosure, producer:'UNVERIFIED_AI_RESPONSE'}},
          {...original, primaryDisclosure:{...original.primaryDisclosure, digest:createHash('sha256').update(text + '!', 'utf8').digest('hex')}} ]) {
          await admin.query('UPDATE business_audit_events SET metadata=$2::jsonb WHERE id=$1',[row.id,JSON.stringify(metadata)]);
          const masked = await get(renewed.token);
          expect(masked.statusCode).toBe(200);
          expect(masked.json()).toStrictEqual({sourceDisclosure:'HIDDEN'});
        }
        await admin.query('UPDATE business_audit_events SET metadata=$2::jsonb WHERE id=$1',[row.id,JSON.stringify(original)]);
        const copy = (await admin.query(`INSERT INTO business_audit_events
          (family_id,actor_account_id,event_type,resource_type,resource_id,metadata)
          SELECT family_id,actor_account_id,event_type,resource_type,resource_id,metadata FROM business_audit_events WHERE id=$1 RETURNING id`,[row.id])).rows[0]!;
        expect((await get(renewed.token)).json()).toStrictEqual({sourceDisclosure:'HIDDEN'});
        await admin.query('DELETE FROM business_audit_events WHERE id=$1',[copy.id]);
        expect((await get(renewed.token)).json()).toStrictEqual({ sourceDisclosure:'DIRECT', primaryProblem:text });
        // Bring the actual subject under the existing consent regime and revoke through the real HTTP route.
        const profile = await admin.query('UPDATE person_compliance_profiles SET guardian_person_id=$1 WHERE person_id=$2',
          [renewed.personId, f.targetPersonId]);
        expect(profile.rowCount).toBe(1);
        const grant = await bindUnder14ConsentForDraft({ ...f, manager:renewed });
        const revoked = await revokeConsent(httpClient, renewed.token, crypto.randomUUID(), grant);
        expect(revoked.statusCode).toBe(200);
        expect(revoked.json().decision).toBe('REVOKED');
        const denied = await get(renewed.token);
        expect(denied.statusCode).toBe(200);
        expect(denied.json()).toStrictEqual({sourceDisclosure:'HIDDEN'});
      });

      it('U16 historical primary: a public correction with identical text cannot claim the previous version attestation', async () => {
        const { path, manager, read, post } = await prepareContinuation();
        expect((await post()).statusCode).toBe(200);
        const original = await read('/problem-formulations/current');
        const corrected = await http({
          method:'POST', url:path + '/problem-formulations/' + original.current.version + '/corrections',
          headers:{...commandHeaders(manager.token,'u16-correct'),'if-match':`"case-v${original.caseVersion}"`},
          payload:{changes:{primaryProblem:original.current.primaryProblem,unknowns:[
            ...original.current.unknowns,{topic:'Separate outstanding question',state:'UNKNOWN',evidenceRefs:[]},
          ]}},
        });
        expect(corrected.statusCode, corrected.body).toBe(201);
        const next = await read('/problem-formulations/current');
        expect(next.current.version).toBe(original.current.version+1);
        expect(next.current.primaryProblem.text).toBe(original.current.primaryProblem.text);
        const close = await http({method:'POST',url:path+'/close',
          headers:{...commandHeaders(manager.token,'u16-close-after-correction'),'if-match':`"case-v${next.caseVersion}"`},
          payload:{reason:'USER_WITHDREW'}});
        expect(close.statusCode,close.body).toBe(200);
        const result=await http({method:'GET',url:path+'/problem-formulations/current?view=HISTORICAL_PRIMARY',headers:auth(manager.token)});
        expect(result.statusCode,result.body).toBe(200);
        expect(result.json()).toStrictEqual({sourceDisclosure:'HIDDEN'});
        const unknown=await http({method:'GET',url:path+'/problem-formulations/current?view=UNKNOWN',headers:auth(manager.token)});
        expect(unknown.statusCode,unknown.body).toBe(422);
        expect(unknown.json().code).toBe('VALIDATION_ERROR');
        const marker=await admin.query("SELECT count(*)::integer AS n FROM business_audit_events WHERE resource_id=$1 AND metadata ? 'primaryDisclosure'",[next.current.id]);
        expect(marker.rows[0]?.n).toBe(0);
      });

      type CompletionEventRow = { id: string; actor_account_id: string; metadata: Record<string, unknown> };
      it.each([
        ['missing A1000 completion', 'A1000', 'metadata', 'nodeCode', 'A2003'],
        ['another account actor', 'A2001', 'actor', 'actor_account_id', null],
        ['wrong package version', 'A2001', 'metadata', 'scenePackageVersion', 'v2'],
        ['wrong route reason', 'A1000', 'metadata', 'routeReasonCode', 'USER_WANTS_GENERAL_ADVICE'],
        ['wrong terminal code', 'A1000', 'metadata', 'terminalCode', 'GENERAL_ADVICE'],
        ['missing A1000 input', 'A1000', 'metadata', 'inputRefs', []],
        ['missing A2001 choice output', 'A2001', 'metadata', 'outputRefs', []],
      ] as Array<[string, string, 'actor' | 'metadata', string, unknown]>)(
        'R10 after advice: %s synthetic completion invalidates a cached offer',
        async (_label, nodeCode, scope, field, nextValue) => {
          const { f, manager, snapshot, post, unavailable, rejected } = await prepareContinuation();
          const { rows } = await admin.query<CompletionEventRow>(
            `SELECT * FROM case_events
              WHERE family_id=$1 AND case_id=$2 AND event_type='CASE_DIGITAL_USE_NODE_COMPLETED'
                AND metadata->>'nodeCode'=$3`,
            [f.familyId, f.caseId, nodeCode],
          );
          expect(rows).toHaveLength(1);
          const event = rows[0]!;
          expect(event).toMatchObject({
            id: expect.any(String), actor_account_id: manager.accountId, family_id: f.familyId,
            case_id: f.caseId, event_type: 'CASE_DIGITAL_USE_NODE_COMPLETED', metadata: { nodeCode },
          });
          let value = nextValue;
          if (scope === 'actor') {
            const outsider = await login(httpClient, 'continuation-' + crypto.randomUUID());
            expect(outsider.accountId).not.toBe(manager.accountId);
            value = outsider.accountId;
          } else {
            expect(event.metadata[field]).not.toEqual(value);
          }
          const changedResult = scope === 'actor'
            ? await admin.query<CompletionEventRow>(
                `UPDATE case_events SET actor_account_id=$4
                  WHERE id=$1 AND family_id=$2 AND case_id=$3 AND event_type='CASE_DIGITAL_USE_NODE_COMPLETED'
                    AND metadata->>'nodeCode'=$5 AND actor_account_id=$6 RETURNING *`,
                [event.id, f.familyId, f.caseId, value, nodeCode, event.actor_account_id],
              )
            : await admin.query<CompletionEventRow>(
                `UPDATE case_events SET metadata=jsonb_set(metadata, ARRAY[$4::text], $5::jsonb, false)
                  WHERE id=$1 AND family_id=$2 AND case_id=$3 AND event_type='CASE_DIGITAL_USE_NODE_COMPLETED'
                    AND metadata->>'nodeCode'=$6 AND metadata->$4::text=$7::jsonb RETURNING *`,
                [event.id, f.familyId, f.caseId, field, JSON.stringify(value), nodeCode,
                  JSON.stringify(event.metadata[field])],
              );
          expect(changedResult.rowCount).toBe(1);
          expect(changedResult.rows).toHaveLength(1);
          const changed = changedResult.rows[0]!;
          expect(changed.id).toBe(event.id);
          expect(changed.actor_account_id).toBe(scope === 'actor' ? value : manager.accountId);
          if (scope === 'actor') {
            expect(changed.metadata).toEqual(event.metadata);
          } else {
            expect(changed.metadata[field]).toEqual(value);
            expect({ ...changed.metadata, [field]: event.metadata[field] }).toEqual(event.metadata);
          }
          const before = await snapshot();
          await unavailable();
          expect(await snapshot()).toEqual(before);
          rejected(await post(), 409, 'SCENE_NODE_UNREACHABLE');
          expect(await snapshot()).toEqual(before);
        },
      );

      it('R10 after advice: GET qualification runs in a PostgreSQL read-only transaction', async () => {
        const { read, snapshot } = await prepareContinuation();
        const before = await snapshot();
        const trace = vi.spyOn(pg.Client.prototype, 'query');
        try {
          expect((await read(adviceView, 'AVAILABLE')).status).toBe('AVAILABLE');
          const calls = trace.mock.calls.map(([q]) => typeof q === 'string' ? q : '');
          const readonly = calls.indexOf('SET TRANSACTION READ ONLY');
          const begin = calls.indexOf('BEGIN ISOLATION LEVEL REPEATABLE READ');
          expect(begin).toBeGreaterThanOrEqual(0);
          expect(readonly).toBeGreaterThan(begin);
          expect(calls.slice(readonly + 1).indexOf('COMMIT')).toBeGreaterThanOrEqual(0);
          expect(calls.slice(begin).some(q => /FOR (?:NO KEY |KEY )?(?:UPDATE|SHARE)|pg_advisory/i.test(q))).toBe(false);
        } finally { trace.mockRestore(); }
        expect(await snapshot()).toEqual(before);
      });

      it('R10 after advice: a missing original A1001 carrier cannot use another message', async () => {
        const { f, post, snapshot, unavailable, rejected } = await prepareContinuation();
        const changed = await admin.query(
          "UPDATE scene_node_states SET input_refs='[]'::jsonb,revision=revision+1 WHERE case_id=$1 AND node_code='A1001' RETURNING id",
          [f.caseId]
        );
        expect(changed.rowCount).toBe(1);
        const before = await snapshot();
        await unavailable();
        rejected(await post(), 409, 'SCENE_NODE_UNREACHABLE');
        expect(await snapshot()).toEqual(before);
      });

      it('R10 after advice: the original assessment includes an item unavailable to this actor', async () => {
        const { f, post, snapshot, unavailable, rejected } = await prepareContinuation();
        const changed = await admin.query(
          `UPDATE assertions SET source_kind='SELF_STATEMENT',source_person_id=$2,source_message_id=NULL
            WHERE case_id=$1 AND id=(
              SELECT (ref->>'id')::uuid FROM scene_node_states s CROSS JOIN LATERAL
                jsonb_array_elements(s.input_refs) ref
               WHERE s.case_id=$1 AND s.node_code='A2001' AND ref->>'type'='ASSERTION' LIMIT 1)
            RETURNING id`, [f.caseId, f.targetPersonId]
        );
        expect(changed.rowCount).toBe(1);
        const before = await snapshot();
        await unavailable();
        rejected(await post(), 409, 'SCENE_NODE_UNREACHABLE');
        expect(await snapshot()).toEqual(before);
      });

      it('R11 after advice: PRESENT serialization precedes Family and Case locks', async () => {
        const { f, post } = await prepareContinuation();
        const trace = vi.spyOn(pg.Client.prototype, 'query');
        try {
          expect((await post()).statusCode).toBe(200);
          const queries = trace.mock.calls.map(args => {
            const [text, values] = args as unknown as [unknown, unknown];
            return { text: typeof text === 'string' ? text : '', values: Array.isArray(values) ? values : [] };
          });
          const owner = queries.findIndex(q => q.text.includes('pg_advisory_xact_lock') &&
            q.values.some(v => typeof v === 'string' && v.includes(':PROBLEM_FORMULATION_PRESENT:')));
          const lock = (pattern: RegExp, id: string) => queries.findIndex(q => pattern.test(q.text) && q.values.includes(id));
          const family = lock(/FROM families\b[\s\S]*FOR UPDATE/i, f.familyId);
          const kase = lock(/FROM cases\b[\s\S]*FOR UPDATE/i, f.caseId);
          expect(owner).toBeGreaterThanOrEqual(0);
          expect(family).toBeGreaterThan(owner);
          expect(kase).toBeGreaterThan(family);
        } finally { trace.mockRestore(); }
      });

      async function insertProjection(
        familyId: string, caseId: string, nodeCode: string, status: string,
        branchReasons?: string[], revision?: number,
      ) {
        const existing = await admin.query(
          `SELECT node_code FROM scene_node_states WHERE family_id=$1 AND case_id=$2 AND node_code=$3`,
          [familyId, caseId, nodeCode],
        );
        expect(existing.rows).toHaveLength(0);
        const completedAt = status === 'LOCKED' ? null : new Date().toISOString();
        const inserted = await admin.query(
          branchReasons
            ? `INSERT INTO scene_node_states
                 (family_id, case_id, scene_package_version, node_code, source_node_code, status,
                  branch_reason_codes, completed_at, revision)
               VALUES ($1, $2, 'v1', $3, $3, $4::scene_node_status, $5, $6, $7) RETURNING *`
            : `INSERT INTO scene_node_states
                 (family_id, case_id, scene_package_version, node_code, source_node_code, status, completed_at)
               VALUES ($1, $2, 'v1', $3, $3, $4::scene_node_status, $5) RETURNING *`,
          branchReasons
            ? [familyId, caseId, nodeCode, status, branchReasons, completedAt, revision ?? 0]
            : [familyId, caseId, nodeCode, status, completedAt],
        );
        expect(inserted.rowCount).toBe(1);
        expect(inserted.rows).toHaveLength(1);
        const row = inserted.rows[0]!;
        expect(row).toMatchObject({
          family_id: familyId, case_id: caseId, scene_package_version: 'v1',
          node_code: nodeCode, source_node_code: nodeCode, status,
        });
        expect(row.completed_at === null).toBe(status === 'LOCKED');
        if (branchReasons === undefined && status === 'SKIPPED') {
          expect(row.branch_reason_codes ?? []).not.toContain('UPSTREAM_ROUTE_SUPERSEDED');
        }
        return row;
      }
      it.each([
        ['completed follow-up work', 'A2004', 'COMPLETED'],
        ['blocked pending work', 'A3000', 'BLOCKED'],
        ['locked residual understanding node', 'A2003', 'LOCKED'],
        ['skipped without supersession reason', 'A2002', 'SKIPPED'],
      ])('R10 after advice: projection %s keeps the offer unreachable', async (_label, nodeCode, status) => {
        const { f, snapshot, post, unavailable, rejected } = await prepareContinuation();
        await insertProjection(f.familyId, f.caseId, nodeCode, status);
        const before = await snapshot();
        await unavailable();
        expect(await snapshot()).toEqual(before);
        rejected(await post(), 409, 'SCENE_NODE_UNREACHABLE');
        expect(await snapshot()).toEqual(before);
      });
      it('R10 after advice: projection superseded skipped branch remains reachable', async () => {
        const { f, view, read, snapshot, post } = await prepareContinuation();
        const row = await insertProjection(
          f.familyId, f.caseId, 'A2002', 'SKIPPED', ['UPSTREAM_ROUTE_SUPERSEDED'], 2,
        );
        expect(row).toMatchObject({
          branch_reason_codes: ['UPSTREAM_ROUTE_SUPERSEDED'], output_refs: [], revision: 2,
        });
        const before = await snapshot();
        expect(await read(adviceView, 'AVAILABLE')).toEqual(view);
        expect(await snapshot()).toEqual(before);
        const result = await post();
        expect(result.statusCode).toBe(200);
        expectCurrent(result.json(), 'A2003');
      });

      it.each([false, true])('R9/R11 after advice: competing windows converge on one decision (saved: %s)', async saved => {
        const check = () => raceContinuation(saved);
        await (saved ? check() : asConfigured(check));
      });

      async function raceContinuation(saved: boolean) {
        const { f, manager, choice, advice, returned, scene, before, snapshot, post, read, unavailable,
          originalId, rejected } = await prepareContinuation(saved);
        const receipts = async () => (await admin.query(`SELECT
          count(*) FILTER (WHERE command_type='DIGITAL_USE_NODE_RESPONSE')::int AS responses,
          count(*) FILTER (WHERE command_type='PROBLEM_FORMULATION_PRESENT')::int AS presentations
          FROM idempotency_keys WHERE actor_account_id=$1`, [manager.accountId])).rows[0];
        const prior = await receipts();
        const results = await Promise.all([post(), post()]);
        expect(results.map(result => result.statusCode).sort()).toEqual([200, 409]);
        rejected(results.find(result => result.statusCode === 409)!, 409, 'STALE_CASE_VERSION');
        const success = results.find(result => result.statusCode === 200)!.json();
        const reread = await read('/scene');
        expect(reread.caseVersion).toBeGreaterThan(scene.caseVersion);
        for (const result of [success, reread]) {
          expect(result.caseVersion).toBe(reread.caseVersion);
          expect(result.caseId === f.caseId && result.targetPersonId === f.targetPersonId).toBe(true);
          expect(result.routeReasonCode).toBe('USER_CONTINUES_DIGITAL_USE');
          expectCurrent(result, 'A2003');
          expect(result.currentNode.status).toBe('AVAILABLE');
          expect(result.activeNodes).toHaveLength(1);
          expect(result.activeNodes[0]).toEqual(result.currentNode);
          const nodes = (code: string) => result.nodes.filter((node: { nodeCode: string }) => node.nodeCode === code);
          expect(nodes('A2003')).toEqual([result.currentNode]);
          expect(nodes('A1000')).toEqual([advice]);
          expect(advice.branchReasonCodes).toContain('RETURN_MAIN');
          expect(nodes('A2001')).toHaveLength(1);
          expect(nodes('A2001')[0]).toMatchObject({ status: 'COMPLETED', revision: choice.revision + 1 });
        }
        expect(await visit(f)).toMatchObject({ id: returned.id, a2001_visit_id: returned.a2001_visit_id,
          revision: returned.revision + 1 });
        await unavailable();
        const after = await snapshot();
        for (const table of [...unchangedTables, 'consent_records']) expect(after[table], table).toEqual(before[table]);
        for (const table of ['assertions', 'case_events', 'idempotency_keys']) {
          expect(after[table], table).toEqual(expect.arrayContaining(before[table]!));
        }
        const { rows } = await admin.query(`SELECT
          (SELECT count(*)::int FROM assertions WHERE case_id=$1 AND starts_with(content,$2)) AS choices,
          (SELECT count(*)::int FROM assertions WHERE case_id=$1 AND supersedes_id=$3
            AND content=$4) AS replacements,
          (SELECT count(*)::int FROM case_events WHERE case_id=$1 AND event_type='CASE_DIGITAL_USE_NODE_COMPLETED'
            AND metadata->>'nodeCode'='A2001' AND (metadata->>'nodeRevision')::int=$5) AS completions,
          (SELECT count(*)::int FROM scene_node_states WHERE case_id=$1 AND node_code='A2003') AS entries`,
          [f.caseId, choicePrefix, originalId, choicePrefix + '{"choice":"CONTINUE_DIGITAL_USE"}', choice.revision + 1]);
        expect(rows).toEqual([{ choices: 2, replacements: 1, completions: 1, entries: 1 }]);
        expect(await receipts()).toEqual({ responses: prior.responses + 1, presentations: prior.presentations + 1 });
      }

      it('R11 after advice: lost result, replay in a new session, then revoked authority', async () => {
        const { f, manager, post, read, snapshot, payload, rejected } = await prepareContinuation();
        const key = crypto.randomUUID();
        expect((await post(payload, key)).statusCode).toBe(200);
        const committed = await snapshot();
        const completionCount = await admin.query(`SELECT 1 FROM case_events WHERE case_id=$1
          AND event_type='CASE_DIGITAL_USE_NODE_COMPLETED' AND metadata->>'nodeCode'='A2001'
          AND (metadata->>'nodeRevision')::int=$2`, [f.caseId, payload.expectedNodeRevision + 1]);
        expect(completionCount.rowCount).toBe(1);
        const current = await read('/scene');
        expectCurrent(current, 'A2003');
        const replay = await post(payload, key);
        expect(replay.statusCode).toBe(200);
        expect(replay.json().caseVersion).toBe(current.caseVersion);
        const changed = { ...payload.response, expectedAdviceRevision: payload.response.expectedAdviceRevision + 1 };
        rejected(await post({ ...payload, response: changed }, key), 409, 'IDEMPOTENCY_PAYLOAD_MISMATCH');
        rejected(await post(), 409, 'STALE_CASE_VERSION');
        expect((await http({ method: 'POST', url: '/api/v1/auth/logout', headers: auth(manager.token) })).statusCode).toBe(204);
        rejected(await post(payload, key), 401, 'UNAUTHENTICATED');
        const reopened = await login(httpClient, sessionCodes.get(f)!);
        const retried = await post(payload, key, reopened);
        expect(retried.statusCode).toBe(200);
        expectCurrent(retried.json(), 'A2003');
        expect(retried.json().caseVersion).toBe(current.caseVersion);
        expect(await snapshot()).toEqual(committed);

        const profile = await admin.query('UPDATE person_compliance_profiles SET guardian_person_id=$1 WHERE person_id=$2',
          [reopened.personId, f.targetPersonId]);
        expect(profile.rowCount).toBe(1);
        const grant = await bindUnder14ConsentForDraft({ ...f, manager: reopened });
        const revoked = await revokeConsent(httpClient, reopened.token, crypto.randomUUID(), grant);
        expect(revoked.statusCode).toBe(200);
        expect(revoked.json().decision).toBe('REVOKED');
        const afterRevocation = await snapshot();
        rejected(await post(payload, key, reopened), 409, 'COMPLIANCE_BLOCKED');
        expect(await snapshot()).toEqual(afterRevocation);
      });

      it.each(['before handoff', 'after handoff'] as const)(
        'R11 after advice: current non-target participant compliance %s',
        async (when) => {
          const { f, manager, read, view, post, payload, rejected, unavailable, snapshot } =
            await prepareContinuation();
          const result = await createMember(httpClient, manager.token, f.familyId, 'continuation participant', {
            ageBand: 'MINOR_14_17', ageBandSource: 'OTHER_MEMBER_RELAY',
          });
          expect(result.statusCode, result.body).toBe(201);
          const participantId = result.json().personId;
          expect([manager.personId, f.targetPersonId]).not.toContain(participantId);
          expect((await admin.query(`INSERT INTO case_participants
              (family_id,case_id,person_id,state,invite_token_hash,invite_expires_at,created_by_person_id,accepted_at)
            VALUES ($1,$2,$3,'ACTIVE',$4,now()+interval '1 day',$5,now())`,
            [f.familyId, f.caseId, participantId, crypto.randomUUID().replaceAll('-', '').repeat(2), manager.personId]
          )).rowCount).toBe(1);
          expect(await read(adviceView, 'AVAILABLE')).toEqual(view);

          const key = crypto.randomUUID();
          let committedResponse;
          if (when === 'after handoff') {
            const committed = await post(payload, key);
            expect(committed.statusCode, committed.body).toBe(200);
            committedResponse = committed.json();
            expectCurrent(committedResponse, 'A2003');
          }
          async function setParticipantCompliance(ageBand: 'UNKNOWN' | 'MINOR_14_17') {
            expect((await admin.query(`UPDATE person_compliance_profiles
                SET age_band=$2,minor_mode=$3 WHERE person_id=$1`,
              [participantId, ageBand, ageBand === 'MINOR_14_17'])).rowCount).toBe(1);
          }
          await setParticipantCompliance('UNKNOWN');
          const before = await snapshot();
          if (when === 'before handoff') await unavailable();
          const denied = await post(payload, key);
          rejected(denied, 409, when === 'before handoff' ? 'SCENE_NODE_UNREACHABLE' : 'COMPLIANCE_BLOCKED');
          expect(denied.body).not.toContain(participantId);
          expect(await snapshot()).toEqual(before);

          await setParticipantCompliance('MINOR_14_17');
          if (when === 'before handoff') expect(await read(adviceView, 'AVAILABLE')).toEqual(view);
          const restored = await post(payload, key);
          expect(restored.statusCode, restored.body).toBe(200);
          expectCurrent(restored.json(), 'A2003');
          if (when === 'after handoff') {
            expect(restored.json()).toEqual(committedResponse);
            expect(await snapshot()).toEqual(before);
          }
        }
      );

      // Actual owner processing subjects are not limited to ACTIVE participants
      // or the 012 target. Each fixture uses real HTTP and ordinary DB roles.
      async function extraAfterAdviceMember(state: Awaited<ReturnType<typeof prepareContinuation>>, label: string) {
        const member = await createMember(httpClient, state.manager.token, state.f.familyId, label, {
          ageBand: 'MINOR_14_17', ageBandSource: 'OTHER_MEMBER_RELAY',
        });
        expect(member.statusCode, member.body).toBe(201);
        const id = member.json().personId as string;
        const active = await admin.query("SELECT 1 FROM case_participants WHERE case_id=$1 AND person_id=$2 AND state='ACTIVE'",
          [state.f.caseId, id]);
        expect(active.rowCount).toBe(0);
        return id;
      }

      async function selectEmotionSource(state: Awaited<ReturnType<typeof prepareContinuation>>) {
        const rows = await admin.query<{ id: string; valid_until: Date | null }>(
          "SELECT id,valid_until FROM assertions WHERE case_id=$1 AND content LIKE 'DUA:v1:01002.emotion:%'", [state.f.caseId]);
        expect(rows.rowCount).toBe(1);
        return rows.rows[0]!;
      }

      async function attachOtherSource(state: Awaited<ReturnType<typeof prepareContinuation>>, personId: string) {
        const source = await selectEmotionSource(state);
        expect((await admin.query("UPDATE assertions SET source_kind='OTHER_MEMBER_RELAY',source_person_id=$2,source_message_id=NULL WHERE id=$1",
          [source.id, personId])).rowCount).toBe(1);
        return source;
      }

      async function band(personId: string, ageBand: 'UNKNOWN' | 'ADULT' | 'MINOR_14_17') {
        expect((await admin.query("UPDATE person_compliance_profiles SET age_band=$2,minor_mode=$3 WHERE person_id=$1",
          [personId,ageBand,ageBand === 'MINOR_14_17'])).rowCount).toBe(1);
      }

      it.each(['actor', 'creator', 'evidence author'] as const)(
        'After advice subject contract: nonparticipant %s controls availability, commit and original-key replay',
        async (role) => {
          const state = await prepareContinuation();
          const { f, manager, read, view, payload, post, snapshot, rejected, unavailable } = state;
          const unrelated = await extraAfterAdviceMember(state, 'unrelated');
          await band(unrelated, 'UNKNOWN');
          let subject = manager.personId;
          let restoredBand: 'ADULT' | 'MINOR_14_17' = 'ADULT';
          if (role !== 'actor') {
            subject = await extraAfterAdviceMember(state, role);
            restoredBand = 'MINOR_14_17';
            if (role === 'creator') {
              expect((await admin.query('UPDATE cases SET created_by_person_id=$2 WHERE id=$1', [f.caseId, subject])).rowCount).toBe(1);
            } else {
              await attachOtherSource(state, subject);
            }
          }
          expect((await admin.query("SELECT 1 FROM case_participants WHERE case_id=$1 AND person_id=$2 AND state='ACTIVE'",
            [f.caseId, subject])).rowCount).toBe(0);
          expect(await read(adviceView, 'AVAILABLE')).toEqual(view);
          const key = crypto.randomUUID();
          await band(subject, 'UNKNOWN');
          const before = await snapshot();
          await unavailable();
          rejected(await post(payload, key),409,'SCENE_NODE_UNREACHABLE');
          expect(await snapshot()).toEqual(before);
          await band(subject, restoredBand);
          expect(await read(adviceView, 'AVAILABLE')).toEqual(view);
          const first = await post(payload,key);
          expect(first.statusCode,first.body).toBe(200);
          expectCurrent(first.json(),'A2003');
          await band(subject,'UNKNOWN');
          const committed = await snapshot();
          rejected(await post(payload,key),409,'COMPLIANCE_BLOCKED');
          expect(await snapshot()).toEqual(committed);
          await band(subject,restoredBand);
          const replay = await post(payload,key);
          expect(replay.statusCode,replay.body).toBe(200);
          expect(replay.json()).toEqual(first.json());
          expect(await snapshot()).toEqual(committed);
        }
      );

      it('After advice conflict proof: a group-only source subject is checked under the read-only snapshot', async () => {
        const state = await prepareContinuation();
        const { f, manager } = state;
        const subject = await extraAfterAdviceMember(state, 'group-only source');
        const group = crypto.randomUUID();
        const rows = await admin.query<{ id: string }>(
          "INSERT INTO assertions(family_id,case_id,subject_person_id,source_kind,source_person_id,occurred_time_state,confirmation_status,kind,content,conflict_group_id) VALUES ($1,$2,$3,'OTHER_MEMBER_RELAY',$4,'UNKNOWN','DISPUTED','STATEMENT','Synthetic conflicting report A',$5),($1,$2,$3,'OTHER_MEMBER_RELAY',$6,'UNKNOWN','DISPUTED','STATEMENT','Synthetic conflicting report B',$5) RETURNING id",
          [f.familyId,f.caseId,f.targetPersonId,manager.personId,group,subject]);
        expect(rows.rows).toHaveLength(2);
        // The production source predicate requires the recorder's existing audit
        // proof for relayed Evidence. Both synthetic group peers have that proof.
        for (const row of rows.rows) {
          expect((await admin.query(
            "INSERT INTO business_audit_events(family_id,actor_account_id,event_type,resource_type,resource_id) VALUES($1,$2,'ASSERTION_RECORDED','ASSERTION',$3)",
            [f.familyId,manager.accountId,row.id])).rowCount).toBe(1);
        }
        const check = () => withRlsTransaction(appPool, {
          familyId: f.familyId, accountId: manager.accountId, personId: manager.personId, purpose:'FAMILY_MANAGEMENT',
          isolationLevel: 'REPEATABLE READ',
        }, async tx => {
          await tx.query('SET TRANSACTION READ ONLY');
          return assertAfterAdviceCandidateSubjects(tx, {
            actor:manager,familyId:f.familyId,caseId:f.caseId,targetPersonId:f.targetPersonId,
          }, { evidenceRefs:[{type:'ASSERTION',id:rows.rows[0]!.id}], conflicts:[{topic:'Synthetic conflict',conflictGroupId:group}] },true);
        });
        await expect(check()).resolves.toBeUndefined();
        await band(subject,'UNKNOWN');
        await expect(check()).rejects.toMatchObject({code:'COMPLIANCE_BLOCKED'});
        await band(subject,'MINOR_14_17');
        await expect(check()).resolves.toBeUndefined();
      });

      it('After advice concurrent authorization: lock the actual evidence author, reread the committed change', async () => {
        const state = await prepareContinuation();
        const { post,payload,snapshot,rejected } = state;
        const author = await extraAfterAdviceMember(state,'concurrent evidence author');
        await attachOtherSource(state,author);
        const before = await snapshot();
        const blocker = await admin.connect();
        const pid = (await blocker.query<{pid:number}>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
        const key = crypto.randomUUID();
        let pending: ReturnType<typeof post> | undefined;
        try {
          await blocker.query('BEGIN');
          await blocker.query("UPDATE person_compliance_profiles SET age_band='UNKNOWN',minor_mode=false WHERE person_id=$1",[author]);
          pending=post(payload,key);
          let waiting=false;
          for (let attempt=0;attempt<100;attempt++) {
            const observed=await admin.query(
              "SELECT 1 FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid)) AND query ILIKE '%person_compliance_profiles%'",[pid]);
            if (observed.rowCount) { waiting=true; break; }
            await new Promise(resolve=>setTimeout(resolve,30));
          }
          expect(waiting).toBe(true);
          await blocker.query('COMMIT');
          rejected(await pending,409,'SCENE_NODE_UNREACHABLE');
          expect(await snapshot()).toEqual(before);
        } finally { await blocker.query('ROLLBACK'); blocker.release(); if (pending) await pending.catch(()=>undefined); }
        await band(author,'MINOR_14_17');
        expect((await post(payload,key)).statusCode).toBe(200);
      });

      it('After advice settlement: actual late evidence expiry rolls back both receipts and business writes', async () => {
        const state=await prepareContinuation();
        const {post,payload,snapshot,rejected}=state;
        const source=await selectEmotionSource(state);
        const before=await snapshot();
        const key=crypto.randomUUID();
        let expired=false;
        const real=pg.Client.prototype.query as (...args:unknown[])=>unknown;
        const spy=vi.spyOn(pg.Client.prototype,'query').mockImplementation(function(this:pg.Client,...args:unknown[]) {
          const [sql,values]=args;
          if (!expired && typeof sql==='string' && /INSERT INTO idempotency_keys/i.test(sql) &&
              Array.isArray(values) && values.includes('DIGITAL_USE_NODE_RESPONSE') && values.includes(key)) {
            expired=true;
            return Promise.resolve(real.apply(this,args)).then(async result=>{
              expect((await admin.query('UPDATE assertions SET valid_until=clock_timestamp() WHERE id=$1',[source.id])).rowCount).toBe(1);
              return result;
            }) as never;
          }
          return real.apply(this,args) as never;
        });
        try {
          rejected(await post(payload,key),409,'COMPLIANCE_BLOCKED');
          expect(expired).toBe(true);
        } finally {
          spy.mockRestore();
          await admin.query('UPDATE assertions SET valid_until=$2 WHERE id=$1',[source.id,source.valid_until]);
        }
        expect(await snapshot()).toEqual(before);
        const first=await post(payload,key);
        expect(first.statusCode,first.body).toBe(200);
        const after=await snapshot();
        const replay=await post(payload,key);
        expect(replay.statusCode,replay.body).toBe(200);
        expect(replay.json()).toEqual(first.json());
        expect(await snapshot()).toEqual(after);
      });

      it.each([
        ['evidence','execute'], ['evidence','replay'], ['policy','execute'], ['policy','replay'],
      ] as const)('After advice final release clock: %s expires inside final evidence IO (%s)', async (kind, operation) => {
        const state=await prepareContinuation();
        const {f,manager,post,payload,snapshot,rejected}=state;
        const source=await selectEmotionSource(state);
        const key=crypto.randomUUID();
        let original: HttpResult | undefined;
        if (operation==='replay') {
          original=await post(payload,key);
          expect(original.statusCode,original.body).toBe(200);
        }

        // A real, initially valid finite bound. Expiration below is natural;
        // the fault hook only delays finishing a real evidence query.
        let cutoff: Date;
        let policy: {id:string; policy_version:number} | undefined;
        if (kind==='evidence') {
          const changed=await admin.query<{valid_until:Date}>(
            "UPDATE assertions SET valid_until=clock_timestamp()+interval '6 seconds' WHERE id=$1 AND case_id=$2 RETURNING valid_until",
            [source.id,f.caseId]);
          expect(changed.rowCount).toBe(1);
          cutoff=changed.rows[0]!.valid_until;
        } else {
          const active=await admin.query<{id:string;policy_version:number}>(
            "SELECT id,policy_version FROM compliance_feature_policies WHERE feature_code='DIGITAL_USE_ASSESSMENT_RUNTIME' AND feature_contract_revision='v1' AND effective_from<=clock_timestamp() AND (effective_until IS NULL OR effective_until>clock_timestamp())");
          expect(active.rowCount).toBe(1);
          policy=active.rows[0]!;
          const changed=await admin.query<{effective_until:Date}>(
            "UPDATE compliance_feature_policies SET effective_until=clock_timestamp()+interval '6 seconds' WHERE id=$1 RETURNING effective_until",
            [policy.id]);
          expect(changed.rowCount).toBe(1);
          cutoff=changed.rows[0]!.effective_until;
        }

        const real=pg.Client.prototype.query as (...args:unknown[])=>unknown;
        // Identify the actual caller's serialized outer receipt. The clock
        // calls after this point belong to final settlement, not scene setup.
        async function observeSettlement(delayFinalIO: boolean, path: 'execute'|'replay') {
          let client:pg.Client|undefined;
          let delayedAt: Date|undefined;
          const samples: Date[]=[];
          const afterFinalSample: string[]=[];
          const spy=vi.spyOn(pg.Client.prototype,'query').mockImplementation(function(this:pg.Client,...args:unknown[]) {
            const [sql,values]=args;
            if (typeof sql==='string' && Array.isArray(values) &&
                values.includes('DIGITAL_USE_NODE_RESPONSE') && values.includes(key) &&
                (path==='execute' ? /INSERT INTO idempotency_keys/i.test(sql) : /FROM idempotency_keys/i.test(sql))) {
              client=this;
            }
            if (this===client && typeof sql==='string') {
              if (samples.length>=2) afterFinalSample.push(sql.trim());
              if (/pg_current_xact_id\(\).*clock_timestamp\(\).*release_at/i.test(sql)) {
                return Promise.resolve(real.apply(this,args)).then(answer=>{
                  const result=answer as pg.QueryResult<{release_at:Date}>;
                  samples.push(new Date(result.rows[0]!.release_at));
                  return result;
                }) as never;
              }
              if (delayFinalIO && samples.length===1 && !delayedAt &&
                  /WITH accessor AS/i.test(sql) && Array.isArray(values) &&
                  values.some(v=>Array.isArray(v) && v.includes(source.id))) {
                return Promise.resolve(real.apply(this,args)).then(async answer=>{
                  // The real accessibility query has executed. Let the finite
                  // authority expire before allowing its result to settle.
                  expect(samples[0]!.getTime()).toBeLessThan(cutoff.getTime());
                  await real.apply(this,[
                    "SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM ($1::timestamptz-clock_timestamp()))+0.02)::double precision)",
                    [cutoff],
                  ]);
                  const observed=await real.apply(this,['SELECT clock_timestamp() AS now']) as pg.QueryResult<{now:Date}>;
                  delayedAt=new Date(observed.rows[0]!.now);
                  return answer;
                }) as never;
              }
            }
            return real.apply(this,args) as never;
          });
          try {
            const answer=await post(payload,key);
            return {answer,samples,delayedAt,afterFinalSample};
          } finally { spy.mockRestore(); }
        }

        try {
          const before=await snapshot();
          // A finite authority is not a denial before its cutoff. The same
          // actual original receipt still returns while it is valid.
          if (operation==='replay') {
            const live=await observeSettlement(false,'replay');
            expect(live.answer.statusCode,live.answer.body).toBe(200);
            expect(live.answer.json()).toEqual(original!.json());
            expect(live.samples).toHaveLength(2);
            expect(live.samples[1]!.getTime()).toBeLessThan(cutoff.getTime());
            expect(live.afterFinalSample).toEqual(['COMMIT']);
            expect(await snapshot()).toEqual(before);
          }
          const expired=await observeSettlement(true,operation);
          rejected(expired.answer,409,'COMPLIANCE_BLOCKED');
          expect(expired.samples).toHaveLength(2);
          expect(expired.samples[0]!.getTime()).toBeLessThan(cutoff.getTime());
          expect(expired.delayedAt?.getTime()).toBeGreaterThanOrEqual(cutoff.getTime());
          expect(expired.samples[1]!.getTime()).toBeGreaterThanOrEqual(cutoff.getTime());
          expect(expired.afterFinalSample).toEqual(['ROLLBACK']);
          // Includes both receipts, all Scene nodes, Evidence, events, audits,
          // ProblemFormulation, Case version, and downstream side effects.
          expect(await snapshot()).toEqual(before);
        } finally {
          if (kind==='evidence') {
            await admin.query('UPDATE assertions SET valid_until=$2 WHERE id=$1',[source.id,source.valid_until]);
          } else if (policy) {
            // Do not reopen the expired policy. If the test failed early, wait
            // for its genuine finite interval to finish before publishing.
            await admin.query("SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM ($1::timestamptz-clock_timestamp()))+0.02)::double precision)",[cutoff]);
            await migrator.query(`SELECT app.publish_compliance_feature_policy(
              'DIGITAL_USE_ASSESSMENT_RUNTIME','v1',NULL,$1,'NOT_APPLICABLE','BASELINE','BASELINE','BASELINE','BASELINE',
              'After advice final clock isolated fixture restored','evidence://slice12/after-advice-final-clock-restored',
              now(),'migration:slice12-after-advice-final-clock-recovery')`,[policy.policy_version+1]);
          }
        }
        const beforeRetry=await snapshot();
        const recovered=await observeSettlement(false,operation);
        expect(recovered.answer.statusCode,recovered.answer.body).toBe(200);
        expect(recovered.samples).toHaveLength(2);
        expect(recovered.afterFinalSample).toEqual(['COMMIT']);
        if (operation==='replay') {
          expect(recovered.answer.json()).toEqual(original!.json());
          expect(await snapshot()).toEqual(beforeRetry);
        } else {
          expectCurrent(recovered.answer.json(),'A2003');
          const once=await snapshot();
          const replayed=await post(payload,key);
          expect(replayed.statusCode,replayed.body).toBe(200);
          expect(replayed.json()).toEqual(recovered.answer.json());
          expect(await snapshot()).toEqual(once);
        }
      });

      it('After advice subject proof: a real database error cannot become an unavailable offer', async () => {
        const state=await prepareContinuation();
        const {f,manager,path,snapshot,rejected}=state;
        const author=await extraAfterAdviceMember(state,'database failure author');
        await attachOtherSource(state,author);
        const before=await snapshot();
        let fault=false;
        const real=pg.Client.prototype.query as (...args:unknown[])=>unknown;
        const spy=vi.spyOn(pg.Client.prototype,'query').mockImplementation(function(this:pg.Client,...args:unknown[]) {
          const [sql,values]=args;
          if (typeof sql==='string' && /FROM person_compliance_profiles/i.test(sql) &&
              Array.isArray(values) && values.includes(author)) {
            fault=true;
            return real.apply(this,['SELECT 1/0']) as never;
          }
          return real.apply(this,args) as never;
        });
        try {
          const result=await http({method:'GET',url:path+adviceView,headers:auth(manager.token)});
          rejected(result,500,'INTERNAL_ERROR');
          expect(fault).toBe(true);
        } finally { spy.mockRestore(); }
        expect(await snapshot()).toEqual(before);
      });

      it('After advice original receipt: another version or missing inner proof cannot authorize a replay', async () => {
        const {f,manager,path,read,post,payload,snapshot,rejected}=await prepareContinuation();
        const key=crypto.randomUUID();
        const first=await post(payload,key);
        expect(first.statusCode,first.body).toBe(200);
        const initial=(await read('/problem-formulations/current')).current;
        const correction=await http({method:'POST',url:path+'/problem-formulations/'+initial.version+'/corrections',
          headers:{...commandHeaders(manager.token,'continuation-correction'),'if-match':'"case-v'+first.json().caseVersion+'"'},
          payload:{changes:{primaryProblem:{text:initial.primaryProblem.text+'（合成测试澄清）',evidenceRefs:initial.primaryProblem.evidenceRefs}}},
        });
        expect(correction.statusCode,correction.body).toBe(201);
        const newer=correction.json().current;
        expect(newer.version).toBe(initial.version+1);
        const unchanged=await snapshot();
        const replay=await post(payload,key);
        expect(replay.statusCode,replay.body).toBe(200);
        expect(replay.json()).toEqual(first.json());
        expect(await snapshot()).toEqual(unchanged);

        const receipts=await admin.query<{idempotency_key_bytes:Buffer;response_body:unknown}>(
          "SELECT idempotency_key_bytes,response_body FROM idempotency_keys WHERE actor_account_id=$1 AND command_type='PROBLEM_FORMULATION_PRESENT'",
          [manager.accountId]);
        expect(receipts.rowCount).toBe(1);
        const receipt=receipts.rows[0]!;
        const scope=[manager.accountId,receipt.idempotency_key_bytes];
        try {
          expect((await admin.query(
            "UPDATE idempotency_keys SET response_body=jsonb_set(response_body,'{current}',$3::jsonb) WHERE actor_account_id=$1 AND idempotency_key_bytes=$2 AND command_type='PROBLEM_FORMULATION_PRESENT'",
            [...scope,JSON.stringify(newer)])).rowCount).toBe(1);
          const inconsistent=await snapshot();
          rejected(await post(payload,key),409,'COMPLIANCE_BLOCKED');
          expect(await snapshot()).toEqual(inconsistent);
          await admin.query(
            "UPDATE idempotency_keys SET response_body=$3::jsonb WHERE actor_account_id=$1 AND idempotency_key_bytes=$2 AND command_type='PROBLEM_FORMULATION_PRESENT'",
            [...scope,JSON.stringify(receipt.response_body)]);
          expect(await snapshot()).toEqual(unchanged);
          const restored=await post(payload,key);
          expect(restored.statusCode,restored.body).toBe(200);
          expect(restored.json()).toEqual(first.json());
        } finally {
          await admin.query(
            "UPDATE idempotency_keys SET response_body=$3::jsonb WHERE actor_account_id=$1 AND idempotency_key_bytes=$2 AND command_type='PROBLEM_FORMULATION_PRESENT'",
            [...scope,JSON.stringify(receipt.response_body)]);
        }
        expect((await admin.query(
          "DELETE FROM idempotency_keys WHERE actor_account_id=$1 AND idempotency_key_bytes=$2 AND command_type='PROBLEM_FORMULATION_PRESENT'",scope)).rowCount).toBe(1);
        const noProof=await snapshot();
        rejected(await post(payload,key),409,'COMPLIANCE_BLOCKED');
        expect(await snapshot()).toEqual(noProof);
      });

      it('R11 after advice: late receipt failure rolls back the handoff and permits same-key retry', async () => {
        const { f, manager, before, post, payload, rejected, snapshot, originalId, unavailable } = await prepareContinuation();
        const probe = 'continuation_' + crypto.randomUUID().replaceAll('-', '');
        const key = crypto.randomUUID();
        await admin.query(`CREATE FUNCTION public.${probe}() RETURNS trigger LANGUAGE plpgsql AS $fault$
          BEGIN
            IF NEW.actor_account_id='${manager.accountId}'::uuid AND NEW.command_type='DIGITAL_USE_NODE_RESPONSE'
              AND EXISTS (SELECT 1 FROM public.assertions WHERE case_id='${f.caseId}'::uuid
                AND supersedes_id='${originalId}'::uuid AND content='DUA:v1:a2001.user_choice:{"choice":"CONTINUE_DIGITAL_USE"}')
              AND EXISTS (SELECT 1 FROM public.scene_node_states WHERE case_id='${f.caseId}'::uuid
                AND node_code='A2003' AND status='AVAILABLE')
            THEN RAISE EXCEPTION 'SYNTHETIC_RECEIPT_FAILURE' USING ERRCODE='XX000'; END IF;
            RETURN NEW;
          END $fault$;
          CREATE TRIGGER ${probe} BEFORE INSERT ON public.idempotency_keys
            FOR EACH ROW EXECUTE FUNCTION public.${probe}()`);
        try {
          rejected(await post(payload, key), 500, 'INTERNAL_ERROR');
        } finally {
          await admin.query(`DROP TRIGGER ${probe} ON public.idempotency_keys; DROP FUNCTION public.${probe}()`);
        }
        expect(await snapshot()).toEqual(before);
        const blocked = await admin.query(`SELECT 1 FROM scene_node_states WHERE case_id=$1 AND status='BLOCKED'
          UNION ALL SELECT 1 FROM case_events WHERE case_id=$1 AND (event_type LIKE '%BLOCKED%' OR metadata::text LIKE '%BLOCKED%')`,
          [f.caseId]);
        expect(blocked.rowCount).toBe(0);
        const retry = await post(payload, key);
        expect(retry.statusCode).toBe(200);
        expectCurrent(retry.json(), 'A2003');
        await unavailable();
      });

      it('R10 after advice: strict view, default history and rejected reads leave no writes', async () => {
        const { manager, path, scene, read, view, rejected, before, snapshot, post } = await prepareContinuation();
        const ordinary = await read('/scene');
        expect(Object.keys(ordinary).sort()).toEqual([
          'activeNodes', 'artifacts', 'caseId', 'caseVersion', 'currentNode', 'downstream', 'nodes',
          'reachableNodes', 'recovery', 'routeReasonCode', 'sceneCode', 'scenePackageVersion',
          'targetPersonId', 'targetSelectionRevision', 'targets',
        ]);
        expect(ordinary.nodes).toEqual(scene.nodes);
        expect(ordinary.activeNodes).toEqual([]);
        expect(await read(adviceView, 'AVAILABLE')).toEqual(view);
        expect(await snapshot()).toEqual(before);
        const outsider = await login(httpClient, 'continuation-' + crypto.randomUUID());
        expect((await createFamily(httpClient, outsider.token, 'continuation')).statusCode).toBe(201);
        for (const [suffix, headers, status, code] of [
          [adviceView, {}, 401, 'UNAUTHENTICATED'],
          [adviceView, auth(outsider.token), 404, 'CASE_NOT_FOUND'],
          ...['/scene?view=OTHER', '/scene?view=a2001_after_advice', adviceView + '&view=A2001_AFTER_ADVICE',
            adviceView + '&extra=1'].map(query => [query, auth(manager.token), 422, 'VALIDATION_ERROR'] as const),
        ] as const) {
          const result = await http({ method: 'GET', url: path + suffix, headers });
          expect(result.headers['cache-control']).toBe('private, no-store');
          rejected(result, status, code);
          expect(result.body.includes('AVAILABLE')).toBe(false);
          expect(await snapshot()).toEqual(before);
        }
        rejected(await post(undefined, crypto.randomUUID(), outsider), 404, 'CASE_NOT_FOUND');
        expect(await snapshot()).toEqual(before);
      });

      it('M1 review opt-in preserves real ordinary and after-advice HTTP reads and is strictly read-only when inapplicable', async () => {
        const { f, manager, path, read, view, snapshot, post, rejected } = await prepareContinuation();
        const outsider = await login(httpClient, 'm1-recheck-outsider-' + crypto.randomUUID());
        expect((await createFamily(httpClient, outsider.token, 'm1-unrelated')).statusCode).toBe(201);
        const ordinary = await read('/scene');
        const stable = await snapshot();
        const recheckView = '/scene?view=PROBLEM_FORMULATION_RECHECK';
        const trace = vi.spyOn(pg.Client.prototype, 'query');
        try {
          for (let i = 0; i < 2; i++) {
            const r = await http({method:'GET',url:path+recheckView,headers:auth(manager.token)});
            expect(r.statusCode,r.body).toBe(200);
            expect(r.headers['cache-control']).toBe('private, no-store');
            // This is an ASSESSMENT / after-advice Case, not an affected
            // GOALS formulation. The recheck path is legitimately inapplicable.
            expect(r.json()).toEqual({status:'UNAVAILABLE'});
          }
          const sql=trace.mock.calls.map(([q])=>typeof q==='string'?q:'');
          expect(sql.filter(q=>q==='SET TRANSACTION READ ONLY')).toHaveLength(2);
          expect(sql.filter(q=>q==='BEGIN ISOLATION LEVEL REPEATABLE READ')).toHaveLength(2);
          expect(sql.some(q=>/FOR (?:NO KEY |KEY )?(?:UPDATE|SHARE)|pg_advisory/i.test(q))).toBe(false);
        } finally { trace.mockRestore(); }
        for (const suffix of [
          recheckView+'&view=PROBLEM_FORMULATION_RECHECK',recheckView+'&v%69ew=A2001_AFTER_ADVICE',
          recheckView+'&extra=1',recheckView+'&%5F%5Fproto%5F%5F=x',
          '/scene?view=&view=PROBLEM_FORMULATION_RECHECK',
        ]){
          const result=await http({method:'GET',url:path+suffix,headers:auth(manager.token)});
          expect(result.headers['cache-control']).toBe('private, no-store');
          rejected(result,422,'VALIDATION_ERROR');
        }
        for(const [headers,status,code] of [
          [{},401,'UNAUTHENTICATED'],[auth(outsider.token),404,'CASE_NOT_FOUND']
        ] as const){
          const denied=await http({method:'GET',url:path+recheckView,headers});
          expect(denied.headers['cache-control']).toBe('private, no-store');
          rejected(denied,status,code);
        }
        const recheckBody={targetPersonId:f.targetPersonId,expectedCaseVersion:ordinary.caseVersion,
          expectedNodeRevision:1, expectedScenePackageVersion:'v1', response:{
            action:'RECHECK_PROBLEM_FORMULATION',expectedFormulationId:crypto.randomUUID(),
            expectedFormulationVersion:1,manualReviewAction:'RECHECK_CURRENT_BASIS'
          }};
        for(const [node,body] of [
          ['A2001',recheckBody],['01002',recheckBody],
          ['01003',{...recheckBody,response:{...recheckBody.response,selection:'B'}}],
          ['01003',{...recheckBody,expectedSelectionRevision:1}],
          ['01003',{...recheckBody,response:{...recheckBody.response,action:'UNKNOWN_RECHECK'}}],
        ] as const){
          const result=await post(body,crypto.randomUUID(),manager,node);
          expect(result.statusCode,result.body).toBe(422);
          expect(result.body).not.toContain(recheckBody.response.expectedFormulationId);
        }
        expect(await read('/scene')).toEqual(ordinary);
        expect(await read(adviceView,'AVAILABLE')).toEqual(view);
        expect(await snapshot()).toEqual(stable);
      });

      it('R10 after advice: another adult in the same family cannot read or use the original offer', async () => {
        const { f, path, read, view, snapshot, post, rejected } = await prepareContinuation();
        const adult = await loginWithLabel(httpClient, 'continuation-adult');
        expect(adult.accountId !== f.manager.accountId && adult.personId !== f.manager.personId).toBe(true);
        expect((await admin.query(`INSERT INTO person_compliance_profiles (person_id,age_band,minor_mode,verified_source)
          VALUES ($1,'ADULT',false,'SELF_STATEMENT')`, [adult.personId])).rowCount).toBe(1);
        expect((await admin.query('INSERT INTO family_members(family_id,person_id) VALUES ($1,$2)',
          [f.familyId, adult.personId])).rowCount).toBe(1);
        const before = await snapshot();
        const denied = await http({ method: 'GET', url: path + adviceView, headers: auth(adult.token) });
        expect(denied.headers['cache-control']).toBe('private, no-store');
        rejected(denied, 404, 'CASE_NOT_FOUND');
        expect(denied.body.includes('AVAILABLE')).toBe(false);
        const key = crypto.randomUUID();
        rejected(await post(undefined, key, adult), 404, 'CASE_NOT_FOUND');
        expect((await admin.query('SELECT 1 FROM idempotency_keys WHERE actor_account_id=$1 AND idempotency_key=$2',
          [adult.accountId, key])).rowCount).toBe(0);
        expect(await read(adviceView, 'AVAILABLE')).toEqual(view);
        expect(await snapshot()).toEqual(before);
      });

      it('R10 after advice: rebinding the assessment to another family member invalidates the old offer', async () => {
        const { f, manager, post, rejected, unavailable, snapshot } = await prepareContinuation();
        const child = await createMember(httpClient, manager.token, f.familyId, 'continuation-sibling', {
          ageBand: 'MINOR_14_17', ageBandSource: 'OTHER_MEMBER_RELAY',
        });
        expect(child.statusCode).toBe(201);
        const replacement = child.json().personId;
        expect(replacement).not.toBe(f.targetPersonId);
        const changed = await admin.query(`UPDATE digital_use_assessment_context SET target_person_id=$4
          WHERE case_id=$1 AND family_id=$2 AND target_person_id=$3`, [f.caseId, f.familyId, f.targetPersonId, replacement]);
        expect(changed.rowCount).toBe(1);
        const before = await snapshot();
        await unavailable();
        rejected(await post(), 403, 'TARGET_SCOPE_INVALID');
        expect(await snapshot()).toEqual(before);
      });

      it('R10 after advice: strict command, both old receipts and stale revisions cannot authorize progress', async () => {
        const { manager, f, payload, scene, post, rejected, snapshot, before } = await prepareContinuation();
        const { response, expectedScenePackageVersion, ...legacy } = payload;
        const invalid = [
          { ...legacy, response }, { ...payload, expectedScenePackageVersion: expectedScenePackageVersion + '0' },
          { ...payload, expectedSelectionRevision: 1 }, { ...payload, expectedTargetRevision: 1 },
          { ...payload, expectedIntakePublicationRef: 'test' }, { ...payload, extra: true },
          { ...payload, expectedCaseVersion: 0 }, { ...payload, expectedNodeRevision: -1 },
          ...[{ extra: true }, { choice: 'GENERAL_ADVICE' }, { choice: 'UNKNOWN' }, { expectedAdviceRevision: -1 },
            { expectedAdviceRevision: 2147483648 }, { expectedAdviceRevision: undefined }]
            .map(change => ({ ...payload, response: { ...response, ...change } })),
        ];
        for (const body of invalid) {
          rejected(await post(body), 422, 'VALIDATION_ERROR');
          expect(await snapshot()).toEqual(before);
        }
        for (const node of ['A1000', 'A2003']) {
          rejected(await post(payload, crypto.randomUUID(), manager, node), 422, 'SCENE_RESPONSE_INVALID');
        }
        for (const body of [{ ...response, action: 'UNKNOWN' }, { choice: 'CONTINUE_DIGITAL_USE' }]) {
          rejected(await post({ ...payload, response: body }), 409, 'SCENE_NODE_UNREACHABLE');
        }
        rejected(await post({ ...payload, targetPersonId: manager.personId }), 403, 'TARGET_SCOPE_INVALID');
        rejected(await post({ ...payload, expectedCaseVersion: scene.caseVersion + 1 }), 409, 'STALE_CASE_VERSION');
        rejected(await post({ ...payload, expectedNodeRevision: payload.expectedNodeRevision + 1 }), 409, 'STALE_NODE_REVISION');
        rejected(await post({ ...payload, response: { ...response, expectedAdviceRevision: response.expectedAdviceRevision + 1 } }),
          409, 'STALE_NODE_REVISION');
        for (const reason of ['USER_WANTS_GENERAL_ADVICE', 'RETURN_MAIN']) {
          const receipts = await admin.query<{ idempotency_key: string }>(`SELECT idempotency_key FROM idempotency_keys
            WHERE actor_account_id=$1 AND command_type='DIGITAL_USE_NODE_RESPONSE' AND response_body->>'caseId'=$2
              AND response_body->>'caseVersion'=$3 AND response_body->>'routeReasonCode'=$4`,
            [manager.accountId, f.caseId, String(scene.caseVersion), reason]);
          expect(receipts.rowCount).toBe(1);
          const oldKey = receipts.rows[0]!.idempotency_key;
          const replay = await post(payload, oldKey);
          rejected(replay, 409, 'IDEMPOTENCY_PAYLOAD_MISMATCH');
          expect(replay.body.includes(oldKey)).toBe(false);
          expect(await snapshot()).toEqual(before);
        }
      });

      it('R10 after advice: current compliance is required even with a cached valid offer', async () => {
        const { f, post, snapshot, unavailable, rejected } = await prepareContinuation();
        const profile = await admin.query(`UPDATE person_compliance_profiles SET age_band='UNKNOWN',minor_mode=false
          WHERE person_id=$1 AND age_band='MINOR_14_17'`, [f.targetPersonId]);
        expect(profile.rowCount).toBe(1);
        const before = await snapshot();
        await unavailable();
        rejected(await post(), 409, 'SCENE_NODE_UNREACHABLE');
        expect(await snapshot()).toEqual(before);
      });

      it('R10 after advice: a safety hold after the read prevents continuation', async () => {
        const { f, manager, scene, payload, unavailable, post, rejected, snapshot } = await prepareContinuation();
        const trustedPolicyIdentity: ApprovedPolicyIdentity = {
          policyRef: 'policy.continuation-test', policyVersion: '1', ruleRef: 'rule.continuation-test', ruleVersion: '1',
        };
        const held = await enterSafetyHold(appPool, {
          accountId: manager.accountId, personId: manager.personId, caseId: f.caseId,
          expectedCaseVersion: scene.caseVersion, idempotencyKey: crypto.randomUUID(), trustedPolicyIdentity,
          decision: runSafetyPrecheck({
            case: { caseId: f.caseId, status: 'OPEN', version: scene.caseVersion }, trustedPolicyIdentity,
            approvedEvaluation: { outcome: 'HOLD_REQUIRED', ...trustedPolicyIdentity,
              riskCategoryRef: 'CONTINUATION_TEST', evidenceRefs: [{ kind: 'EVIDENCE', ref: 'continuation-test' }] },
          }),
        });
        expect(held.status).toBe(200);
        const before = await snapshot();
        await unavailable();
        rejected(await post(), 409, 'STALE_CASE_VERSION');
        const { rows } = await admin.query("SELECT version FROM cases WHERE id=$1 AND status='SAFETY_HOLD'", [f.caseId]);
        expect(rows).toHaveLength(1);
        rejected(await post({ ...payload, expectedCaseVersion: rows[0].version }), 409, 'SCENE_NODE_UNREACHABLE');
        expect(await snapshot()).toEqual(before);
      });

      it.each([
        ['invalid device', 'devices', '["NOT_A_DEVICE"]'],
        ['repeated device', 'devices', '["PHONE","PHONE"]'],
        ['object device', 'devices', '[{"name":"PHONE"}]'],
        ['invalid duration', 'duration.learning_research_homework', '{"minutesPerDay":-1,"state":"KNOWN"}'],
        ['expired evidence', 'devices', null],
      ] as const)('R10 after advice: %s closes both paths', async (_label, field, value) => {
        const { f, post, rejected, snapshot, unavailable } = await prepareContinuation();
        const prefix = `DUA:v1:a1001.${field}:`;
        const changed = await admin.query(`UPDATE assertions SET
            content=COALESCE($3,content), valid_until=CASE WHEN $3::text IS NULL THEN now() ELSE valid_until END
          WHERE case_id=$1 AND starts_with(content,$2)`, [f.caseId, prefix, value === null ? null : prefix + value]);
        expect(changed.rowCount).toBe(1);
        const before = await snapshot();
        await unavailable();
        rejected(await post(), 409, 'SCENE_NODE_UNREACHABLE');
        expect(await snapshot()).toEqual(before);
      });

      it.each([
        ['duplicate completion', `INSERT INTO case_events (actor_account_id,case_id,family_id,event_type,metadata)
          SELECT actor_account_id,case_id,family_id,event_type,metadata FROM case_events WHERE case_id=$1
          AND event_type='CASE_DIGITAL_USE_NODE_COMPLETED' AND metadata->>'nodeCode'='A2001'`],
        ['added evidence', `INSERT INTO assertions (family_id,case_id,subject_person_id,source_kind,source_person_id,
          source_message_id,occurred_time_state,occurred_at,confirmation_status,kind,content)
          SELECT family_id,case_id,subject_person_id,source_kind,source_person_id,source_message_id,occurred_time_state,
            occurred_at,confirmation_status,kind,content FROM assertions
          WHERE case_id=$1 AND starts_with(content,'DUA:v1:a1001.devices:')`],
        ['expired choice', `UPDATE assertions SET valid_until=now() WHERE case_id=$1 AND id=$2`],
        ['wrong source', `UPDATE assertions SET source_person_id=$3 WHERE case_id=$1 AND id=$2 AND source_person_id=$4`],
        ['wrong subject', `UPDATE assertions SET subject_person_id=$3 WHERE case_id=$1 AND id=$2 AND subject_person_id=$4`],
        ['wrong phase', `UPDATE cases SET phase='GOALS' WHERE id=$1 AND phase='ASSESSMENT'`],
        ['unmatched revision', `UPDATE scene_node_states SET revision=revision+1
          WHERE case_id=$1 AND node_code='A1000' AND status='COMPLETED'`],
        ['unfinished advice', `UPDATE scene_node_states SET revision=revision+1,status='AVAILABLE',completed_at=NULL
          WHERE case_id=$1 AND node_code='A1000' AND status='COMPLETED'`],
      ])('R10 after advice: %s invalidates a cached offer', async (label, sql) => {
        const { f, originalId, manager, post, rejected, snapshot, unavailable, payload } = await prepareContinuation();
        const params = [f.caseId];
        if (label === 'expired choice') params.push(originalId);
        if (label === 'wrong subject' || label === 'wrong source') params.push(originalId, f.targetPersonId, manager.personId);
        expect((await admin.query(sql, params)).rowCount).toBe(1);
        const before = await snapshot();
        await unavailable();
        if (label === 'unmatched revision' || label === 'unfinished advice') {
          rejected(await post(), 409, 'STALE_NODE_REVISION');
          payload.response.expectedAdviceRevision++;
        }
        rejected(await post(), 409, 'SCENE_NODE_UNREACHABLE');
        expect(await snapshot()).toEqual(before);
      });

      it('A1000 default unconfigured keeps original UNAVAILABLE and RETURN_MAIN', async () => {
        resetSource();
        const { f } = await enterA1000('default');
        const result = await readA1000(f);
        expectA1000Unavailable(result, f);
        expectNoSourceCalls();
        await realRespond(f, 'A1000', { action: 'RETURN_MAIN' });
        expect(f.scene.routeReasonCode).toBe('RETURN_MAIN');
        await expectA1000ReturnMainHandoff(f);
      });

      it('A1000 configured returns full frozen body with stable facts, same-adult relogin and RETURN_MAIN', async () => {
        await asConfigured(async () => {
          resetSource();
          const { f } = await enterA1000('available');
          const beforeScene = await readScene(f);
          expect(beforeScene.statusCode).toBe(200);
          const before = beforeScene.json();
          const result = await readA1000(f);
          expectA1000Available(result, f, baseKnowledge!);
          const afterScene = await readScene(f);
          expect(afterScene.statusCode).toBe(200);
          const after = afterScene.json();
          expect({
            caseVersion: after.caseVersion,
            targetSelectionRevision: after.targetSelectionRevision,
            targets: after.targets,
            activeNodes: after.activeNodes,
            reachableNodes: after.reachableNodes,
          }).toEqual({
            caseVersion: before.caseVersion,
            targetSelectionRevision: before.targetSelectionRevision,
            targets: before.targets,
            activeNodes: before.activeNodes,
            reachableNodes: before.reachableNodes,
          });
          expect(result.json().caseVersion).toBe(before.caseVersion);

          const relogin = await login(httpClient, sessionCodes.get(f)!);
          expect((await readA1000(f)).statusCode).toBe(401);
          const session = { caseId: f.caseId, manager: relogin };
          const fresh = await readScene(session);
          expect(fresh.statusCode).toBe(200);
          const resumed = { ...f, ...session, scene: fresh.json() };
          expectCurrent(resumed.scene, 'A1000');
          const reloginResult = await readA1000(resumed);
          expectA1000Available(reloginResult, resumed, baseKnowledge!);
          await realRespond(resumed, 'A1000', { action: 'RETURN_MAIN' });
          expect(resumed.scene.routeReasonCode).toBe('RETURN_MAIN');
          await expectA1000ReturnMainHandoff(resumed);
        });
      });

      it('A1000 professional failures fail closed to original UNAVAILABLE and retry succeeds', async () => {
        await asConfigured(async () => {
          const { f } = await enterA1000('failures');
          const unavailable = async () => {
            const result = await readA1000(f);
            expectA1000Unavailable(result, f);
          };

          resetSource();
          sourcePolicies = [];
          await unavailable();

          resetSource();
          sourcePolicies = [policyFor(baseKnowledge!), policyFor(baseKnowledge!, { policyVersion: 2 })];
          await unavailable();

          resetSource();
          sourcePolicies = [{
            ...policyFor(baseKnowledge!),
            scenePackageVersion: 'v2',
          } as unknown as A1000ApprovedPolicy];
          await unavailable();

          resetSource();
          sourcePolicies = [policyFor(baseKnowledge!, { versionId: crypto.randomUUID() })];
          await unavailable();

          resetSource();
          sourcePolicies = [policyFor(baseKnowledge!, {
            revision: baseKnowledge!.version.revision + 1,
          })];
          await unavailable();

          resetSource();
          sourcePolicies = [policyFor(baseKnowledge!, {
            professionalContentPackageRef: {
              ...baseKnowledge!.packageRef,
              packageVersion: '9.9.9',
            },
          })];
          await unavailable();

          resetSource();
          sourceBinding = {
            status: 'RESOLVED', sceneCode: 'DIGITAL_USE', scenePackageVersion: 'v1', refs: [],
          };
          await unavailable();

          resetSource();
          const baseRef = sceneBindingFor(baseKnowledge!) as Extract<
            ScenePackageKnowledgeBindingResult, { status: 'RESOLVED' }
          >;
          sourceBinding = { ...baseRef, refs: [...baseRef.refs, ...baseRef.refs] };
          await unavailable();

          resetSource();
          sourcePolicies = [policyFor(badSourceKnowledge!)];
          sourceBinding = sceneBindingFor(badSourceKnowledge!);
          await unavailable();

          resetSource();
          sourcePolicies = [policyFor(badPayloadKnowledge!)];
          sourceBinding = sceneBindingFor(badPayloadKnowledge!);
          await unavailable();

          resetSource();
          sourceFacts = { ...sourceFacts, stage: 'UNKNOWN' };
          await unavailable();

          resetSource();
          sourceFacts = { ...sourceFacts, riskLevel: 'UNKNOWN' };
          await unavailable();

          resetSource();
          sourceFacts = { ...sourceFacts, exclusionFacts: ['A1000_EXCLUDED'] };
          await unavailable();

          resetSource();
          sourceFacts = { ...sourceFacts, applicabilityFacts: [] };
          await unavailable();

          resetSource();
          sourcePolicies = [policyFor(baseKnowledge!, {
            effectiveTo: new Date(Date.now() - 1_000).toISOString(),
          })];
          await unavailable();

          resetSource();
          sourcePolicies = [policyFor(baseKnowledge!, { status: 'SUPERSEDED' })];
          await unavailable();

          resetSource();
          sourceApproval = {
            status: 'RESOLVED',
            proof: { ...baseKnowledge!.proof, effectiveTo: new Date(Date.now() - 1_000).toISOString() },
          };
          await unavailable();

          resetSource();
          sourceApproval = {
            status: 'RESOLVED',
            proof: { ...baseKnowledge!.proof, approvalStatus: 'REVOKED' as const },
          };
          await unavailable();

          resetSource();
          sourceApproval = {
            status: 'RESOLVED',
            proof: { ...baseKnowledge!.proof, publicationStatus: 'WITHDRAWN' as const },
          };
          await unavailable();

          resetSource();
          sourceQualification = {
            ...baseKnowledge!.qualification,
            validTo: new Date(Date.now() - 1_000).toISOString(),
          };
          await unavailable();

          resetSource();
          sourceQualification = { status: 'INVALID', reason: 'QUALIFICATION_REVOKED' };
          await unavailable();

          resetSource();
          sourceApproval = { status: 'UNAVAILABLE', reason: 'TIMEOUT' };
          await unavailable();

          resetSource();
          expectA1000Available(await readA1000(f), f, baseKnowledge!);

          resetSource();
          sourcePolicies = [];
          expectA1000Unavailable(await readA1000(f), f);
          await realRespond(f, 'A1000', { action: 'RETURN_MAIN' });
          expect(f.scene.routeReasonCode).toBe('RETURN_MAIN');
        });
      });

      it('A1000 rejects mid-check policy, approval, qualification, Staff and final protection changes', async () => {
        await asConfigured(async () => {
          const { f } = await enterA1000('mid-check');
          const unavailable = async () => {
            expectA1000Unavailable(await readA1000(f), f);
          };

          resetSource();
          sourceHooks.onPolicy = (call) => {
            if (call === 2) {
              sourcePolicies = [policyFor(baseKnowledge!, { versionId: crypto.randomUUID() })];
            }
          };
          await unavailable();

          resetSource();
          sourceHooks.onPolicy = (call) => {
            if (call === 4) {
              sourceApproval = {
                status: 'RESOLVED',
                proof: { ...baseKnowledge!.proof, approvalStatus: 'REVOKED' },
              };
            }
          };
          await unavailable();

          resetSource();
          sourceHooks.onPolicy = (call) => {
            if (call === 4) {
              sourceQualification = { status: 'INVALID', reason: 'QUALIFICATION_REVOKED' };
            }
          };
          await unavailable();

          resetSource();
          sourceHooks.onPolicy = (call) => {
            if (call === 4) {
              sourceApproval = { status: 'INVALID', reason: 'STAFF_AUTHORITY_REVOKED' };
            }
          };
          await unavailable();

          resetSource();
          sourceHooks.onPolicy = (call) => {
            if (call === 4) {
              sourceApproval = { status: 'UNAVAILABLE', reason: 'TIMEOUT' };
            }
          };
          await unavailable();

          resetSource();
          expectA1000Available(await readA1000(f), f, baseKnowledge!);
        });
      });

      it('A1000 validates strict policy timestamp windows without Date.parse rollover', async () => {
        await asConfigured(async () => {
          resetSource();
          const { f } = await enterA1000('windows');
          const policyWithWindow = (overrides: Partial<A1000ApprovedPolicy>): A1000ApprovedPolicy =>
            ({ ...policyFor(baseKnowledge!), ...overrides } as unknown as A1000ApprovedPolicy);
          const invalidWindows: readonly Partial<A1000ApprovedPolicy>[] = [
            { effectiveFrom: '2020-02-31T00:00:00Z' },
            { effectiveFrom: '2023-02-29T00:00:00Z' },
            { effectiveFrom: '2024-01-01T24:00:00Z' },
            { effectiveFrom: '2024-01-01T00:60:00Z' },
            { effectiveFrom: '2024-01-01T00:00:60Z' },
            { effectiveFrom: '2024-01-01T00:00:00+24:00' },
            { effectiveFrom: '2024-01-01T00:00:00+00:60' },
            { effectiveTo: '2999-02-31T00:00:00Z' },
          ];
          for (const overrides of invalidWindows) {
            resetSource();
            sourcePolicies = [policyWithWindow(overrides)];
            expectA1000Unavailable(await readA1000(f), f);
          }

          resetSource();
          sourcePolicies = [policyWithWindow({
            effectiveFrom: '2000-02-29T23:30:00-05:00',
            effectiveTo: null,
          })];
          expectA1000Available(await readA1000(f), f, baseKnowledge!);

          resetSource();
          sourcePolicies = [policyWithWindow({
            effectiveFrom: '2000-02-29T00:00:00+14:00',
            effectiveTo: null,
          })];
          expectA1000Available(await readA1000(f), f, baseKnowledge!);
        });
      });

      it.each(['policy', 'eligibility'] as const)(
        'A1000 bounds detached %s snapshot calls and recovers after fallback',
        async (kind) => {
          await asConfigured(async () => {
            resetSource();
            const { f } = await enterA1000('timing-' + kind);
            const expectedPolicy = policyFor(baseKnowledge!);
            let releaseBarrier!: () => void;
            const barrier = new Promise<void>((resolve) => { releaseBarrier = resolve; });
            let enteredResolve!: () => void;
            const entered = new Promise<void>((resolve) => { enteredResolve = resolve; });
            suspendDetachedKind = kind;
            detachedBarrier = barrier;
            detachedEntered = enteredResolve;
            try {
              const pending = readA1000(f);
              await waitForA1000TestDeadline(entered, 8000);
              if (kind === 'policy') {
                expect(detachedPolicyInput).toEqual({
                  product: 'V1',
                  sceneCode: 'DIGITAL_USE',
                  scenePackageVersion: expectedPolicy.scenePackageVersion,
                  nodeCode: 'A1000',
                  purpose: 'GENERAL_ADVICE',
                });
                const input = detachedPolicyInput as Record<string, unknown>;
                expect(Object.keys(input).sort()).toEqual([
                  'nodeCode', 'product', 'purpose', 'sceneCode', 'scenePackageVersion',
                ]);
                expect(Object.values(input).every((value) => typeof value === 'string')).toBe(true);
              } else {
                expect(detachedEligibilityInput).toEqual({
                  familyId: f.familyId,
                  caseId: f.caseId,
                  actorPersonId: f.manager.personId,
                  targetPersonId: f.targetPersonId,
                  versionId: expectedPolicy.versionId,
                  revision: expectedPolicy.revision,
                });
                const input = detachedEligibilityInput as Record<string, unknown>;
                expect(Object.keys(input).sort()).toEqual([
                  'actorPersonId', 'caseId', 'familyId', 'revision', 'targetPersonId', 'versionId',
                ]);
                expect(Object.values(input).every((value) =>
                  typeof value === 'string' || (typeof value === 'number' && Number.isSafeInteger(value))
                )).toBe(true);
                expect(input).not.toHaveProperty('version');
                expect(input).not.toHaveProperty('client');
                expect(input).not.toHaveProperty('body');
              }
              const result = await waitForA1000TestDeadline(pending, 8000);
              expectA1000Unavailable(result, f);
            } finally {
              releaseBarrier();
              suspendDetachedKind = undefined;
              detachedBarrier = undefined;
              detachedEntered = undefined;
            }
            expectA1000Available(await readA1000(f), f, baseKnowledge!);
          });
        }
      );

      it('A1000 rejects a policy mismatched to the original purpose even if the provider mutates its copy', async () => {
        await asConfigured(async () => {
          resetSource();
          const { f } = await enterA1000('purpose-mismatch');
          const mismatchedPurpose = 'OTHER_PURPOSE' as unknown as A1000ApprovedPolicy['purpose'];
          const mismatchedPolicy: A1000ApprovedPolicy = {
            ...policyFor(baseKnowledge!),
            purpose: mismatchedPurpose,
          };
          mutateDetachedPolicyPurpose = mismatchedPurpose;
          detachedPolicyMutationApplied = undefined;
          sourcePolicies = [mismatchedPolicy];
          try {
            expectA1000Unavailable(await readA1000(f), f);
            expect(detachedPolicyMutationApplied).toBe(false);
          } finally {
            mutateDetachedPolicyPurpose = undefined;
            detachedPolicyMutationApplied = undefined;
          }
          resetSource();
          expectA1000Available(await readA1000(f), f, baseKnowledge!);
        });
      });

      it('A1000 rejects unreachable, cross-family and revoked authentication before any source call', async () => {
        await asConfigured(async () => {
          resetSource();
          const unreached = await realFixture(`unreached-${crypto.randomUUID().slice(0, 8)}`);
          const unreachable = await readA1000(unreached);
          expect(unreachable.statusCode).toBe(409);
          expect(unreachable.json().code).toBe('SCENE_NODE_UNREACHABLE');
          expectNoSourceCalls();

          resetSource();
          const { f } = await enterA1000('cross');
          const outsider = await login(httpClient, `a1000-outsider-${crypto.randomUUID()}`);
          const outsiderFamily = await createFamily(httpClient, outsider.token, 'a1000-outsider');
          expect(outsiderFamily.statusCode).toBe(201);
          const crossFamily = await readA1000({ caseId: f.caseId, manager: outsider });
          expect(crossFamily.statusCode).toBe(404);
          expect(crossFamily.json().code).toBe('CASE_NOT_FOUND');
          expectNoSourceCalls();

          resetSource();
          const revoked = await http({
            method: 'GET',
            url: `/api/v1/cases/${f.caseId}/scene/nodes/A1000`,
            headers: auth(`${f.manager.token}tampered`),
          });
          expect(revoked.statusCode).toBe(401);
          expectNoSourceCalls();
        });
      });

      it('A1000 preserves original Safety hold, Compliance denial and database failures', async () => {
        await asConfigured(async () => {
          resetSource();
          const safety = await enterA1000('safety');
          await forceSafetyHold(safety.f.caseId);
          const safetyResult = await readA1000(safety.f);
          expect(safetyResult.statusCode).toBe(403);
          expect(safetyResult.json().code).toBe('SAFETY_HOLD_BLOCKED');
          expectNoSourceCalls();

          resetSource();
          const compliance = await enterA1000('compliance');
          await publishConsumptionPolicy('UNKNOWN');
          try {
            const complianceResult = await readA1000(compliance.f);
            expect(complianceResult.statusCode).toBe(403);
            expect(complianceResult.json().code).toBe('COMPLIANCE_BLOCKED');
            expectNoSourceCalls();
          } finally {
            await publishConsumptionPolicy('NOT_APPLICABLE');
          }

          resetSource();
          sourcePolicyError = Object.assign(
            new Error('A1000 source database unavailable'),
            { code: '08006' },
          );
          const databaseResult = await readA1000(compliance.f);
          expect(databaseResult.statusCode).toBe(500);
          expect(sourceCalls.policy).toBeGreaterThanOrEqual(1);
        });
      });
    });

    async function visit(f: Fixture) {
      const { rows: [row] } = await admin.query<{
        id: string; a2001_visit_id: string | null; entered_at: Date; revision: number; status: string;
      }>(`SELECT id,a2001_visit_id,entered_at,revision,status,input_refs,output_refs,branch_reason_codes
        FROM scene_node_states WHERE case_id=$1 AND node_code='A2001'`, [f.caseId]);
      expect(row).toBeDefined();
      return row!;
    }

    const readQuestion = (f: Fixture, token = f.manager.token) => http({ method: 'GET',
      url: `/api/v1/cases/${f.caseId}/scene/nodes/A2001`, headers: auth(token) });

    async function writes(f: Fixture) {
      const { rows: [row] } = await admin.query(`SELECT
        (SELECT count(*)::integer FROM dialogue_messages WHERE case_id=$1) AS messages,
        (SELECT count(*)::integer FROM business_audit_events WHERE family_id=$2
          AND event_type='MESSAGE_RECORDED') AS audits,
        (SELECT count(*)::integer FROM a2001_first_answer_links WHERE case_id=$1) AS links,
        (SELECT count(*)::integer FROM ai_runs WHERE case_id=$1) AS runs,
        (SELECT count(*)::integer FROM idempotency_keys WHERE actor_account_id=$3
          AND command_type='CASE_MESSAGE_CREATE') AS receipts`, [f.caseId, f.familyId, f.manager.accountId]);
      return row as Record<'messages' | 'audits' | 'links' | 'runs' | 'receipts', number>;
    }

    const submit = (f: Fixture, payload: unknown, key = crypto.randomUUID(), token = f.manager.token) =>
      http({ method: 'POST', url: `/api/v1/cases/${f.caseId}/messages`,
        headers: { ...auth(token), 'idempotency-key': key }, payload });

    async function firstAnswer(f: Fixture) {
      const detail = await readQuestion(f);
      expect(detail.statusCode).toBe(200);
      const challenge = detail.json().content.firstAnswerChallenge;
      // The boolean assertion keeps a failure report from printing a credential.
      expect(typeof challenge === 'string' && challenge.length >= 1 && challenge.length <= 128).toBe(true);
      return { mode: 'DIALOGUE', content: 'I need time to consider.', firstAnswerChallenge: challenge };
    }

    function expectUnavailable(result: HttpResult) {
      expect(result.statusCode).toBe(409);
      expect(result.json()).toEqual({ code: 'A2001_FIRST_ANSWER_UNAVAILABLE',
        message: 'First-answer submission is unavailable' });
      expect(result.headers['location']).toBeUndefined();
    }

    function expectOneWrite(before: Awaited<ReturnType<typeof writes>>, after: Awaited<ReturnType<typeof writes>>) {
      expect(Object.fromEntries(Object.keys(before).map(key => [key,
        after[key as keyof typeof after] - before[key as keyof typeof before]])))
        .toEqual({ messages: 1, audits: 1, links: 1, runs: 1, receipts: 1 });
    }

    it.each([false, true])('A2001 explicit continuation from Case alone (saved answer and fresh login: %s)', async saved => {
      const f = await realFixture('continuation', true);
      const entry = await visit(f);
      const { caseId } = f;
      const before = await writes(f);
      expect(before.links).toBe(0);
      expect(before.runs).toBe(0);
      const networkBefore = networkRouteTruthCalls;
      const path = `/api/v1/cases/${caseId}`;
      if (saved) {
        const result = await submit(f, await firstAnswer(f));
        expect(result.statusCode).toBe(201);
        expect(result.json()).toMatchObject({
          persisted: true, state: 'FAILED', error_code: 'DIALOGUE_RUNTIME_UNAVAILABLE',
        });
        expectOneWrite(before, await writes(f));
        const later = await submit(f, { content: 'A separate follow-up about this concern.' });
        expect(later.statusCode).toBe(201);
        expect(later.json().id).not.toBe(f.initialId);
        expect((await http({ method: 'POST', url: '/api/v1/auth/logout', headers: auth(f.manager.token) })).statusCode).toBe(204);
        expect((await readQuestion(f)).statusCode).toBe(401);
        expect((await http({ method: 'GET', url: path + '/scene', headers: auth(f.manager.token) })).statusCode).toBe(401);
      }
      const manager = saved ? await login(httpClient, sessionCodes.get(f)!) : f.manager;
      expect(manager.personId).toBe(f.manager.personId);
      const committed = await writes(f);
      expect(committed.links).toBe(saved ? 1 : 0);
      expect(committed.runs).toBe(saved ? 1 : 0);
      expect(await visit(f)).toEqual(entry);
      async function read(suffix: string) {
        const result = await http({ method: 'GET', url: path + suffix, headers: auth(manager.token) });
        expect(result.statusCode, suffix).toBe(200);
        return result.json();
      }
      const scene = await read('/scene');
      expectCurrent(scene, 'A2001');
      expect(scene.caseId).toBe(caseId);
      expect(scene.targetPersonId).toBe(f.targetPersonId);
      expect((await read('')).phase).toBe('ASSESSMENT');
      const current = '/problem-formulations/current';
      expect((await read(current)).current).toBeNull();
      const { content } = await read('/scene/nodes/A2001');
      expect(Object.hasOwn(content, 'firstAnswerChallenge')).toBe(!saved);
      expect(content.question.options.map(({ value }: { value: string }) => value)).toEqual(['GENERAL_ADVICE']);
      const intent = content.explicitIntentSubmission;
      expect(intent).toEqual({
        when: 'USER_EXPLICITLY_STATES_INTENT', field: 'choice',
        acceptedValues: ['GENERAL_ADVICE', 'CONTINUE_DIGITAL_USE', 'OTHER_CONTENT'],
      });
      const choice = intent.acceptedValues.find((value: string) => value === 'CONTINUE_DIGITAL_USE');
      const response = await http({ method: 'POST', url: path + '/scene/nodes/A2001/responses',
        headers: commandHeaders(manager.token, 'explicit-continue'),
        payload: { targetPersonId: scene.targetPersonId, expectedCaseVersion: scene.caseVersion,
          expectedNodeRevision: scene.currentNode.revision, response: { [intent.field]: choice } },
      });
      expect(response.statusCode).toBe(200);
      expectCurrent(response.json(), 'A2003');
      const presented = await read('/scene');
      expectCurrent(presented, 'A2003');
      expect((await read('')).phase).toBe('PROBLEM_FORMULATION');
      const formulation = (await read(current)).current;
      expect(formulation.status).toBe('PRESENTED');
      const original = { type: 'DIALOGUE_MESSAGE', id: f.initialId };
      expect(formulation.primaryProblem.evidenceRefs).toEqual([original]);
      expect(formulation.evidenceRefs.filter((ref: { type: string }) => ref.type === 'DIALOGUE_MESSAGE')).toEqual([original]);
      const confirm = await http({ method: 'POST', url: path + `/problem-formulations/${formulation.version}/confirm`,
        headers: { ...commandHeaders(manager.token, 'confirm-understanding'), 'if-match': `"case-v${presented.caseVersion}"` },
        payload: {},
      });
      expect(confirm.statusCode).toBe(200);
      const confirmed = (await read(current)).current;
      expect(confirmed.status).toBe('CONFIRMED');
      expect(confirmed.version).toBe(formulation.version);
      expect(confirmed.primaryProblem.evidenceRefs).toEqual([original]);
      expect((await read('')).phase).toBe('GOALS');
      expectCurrent(await read('/scene'), 'A2003');
      expect((await read('/scene/nodes/A2003')).content.interview.fields).toHaveLength(5);
      const { rows: [sideEffects] } = await admin.query(`SELECT
        (SELECT count(*)::integer FROM ai_runs WHERE case_id=$1 AND
          (task_name IS NOT NULL OR task_binding IS NOT NULL OR started_at IS NOT NULL OR send_state IS NOT NULL)) AS executions,
        (SELECT count(*)::integer FROM tasks WHERE case_id=$1) AS tasks,
        (SELECT count(*)::integer FROM case_followup_schedules WHERE case_id=$1) AS schedules`, [caseId]);
      expect(sideEffects).toEqual({ executions: 0, tasks: 0, schedules: 0 });
      expect(await writes(f)).toEqual(committed);
      expect(networkRouteTruthCalls).toBe(networkBefore);
    });

    it('W-01 creates one visit on real routed entry; reads, resume and replay never create another', async () => {
      const f = await realFixture('entry');
      const first = await visit(f);
      expect(typeof first.a2001_visit_id).toBe('string');
      for (let index = 0; index < 2; index++) {
        const detail = await readQuestion(f);
        expect(detail.statusCode).toBe(200);
        expect(detail.json().content.question.text).toBe('您想了解更多数字使用建议吗？');
        expect(detail.json().content.firstAnswerChallenge).toEqual(expect.any(String));
        expect(detail.headers['cache-control']).toBe('private, no-store');
        expect(detail.body.includes('a2001_visit_id')).toBe(false);
      }
      const command = { method: 'POST', url: `/api/v1/cases/${f.caseId}/assessments`,
        headers: commandHeaders(f.manager.token, 'a2001-w-resume'),
        payload: { expectedCaseVersion: f.scene.caseVersion, targetPersonId: f.targetPersonId } };
      expect((await http(command)).statusCode).toBe(200);
      expect((await http(command)).statusCode).toBe(200);
      expect(await visit(f)).toEqual(first);
    });

    it('W-01 rotates only a legally superseded route visit and retains row identity and entry time', async () => {
      const f = await realFixture('reentry');
      const first = await visit(f);
      await realRespond(f, '01003', { state: 'KNOWN', selection: 'F' });
      expect((await visit(f)).status).toBe('SKIPPED');
      await realRespond(f, '01003', { state: 'KNOWN', selection: 'A' });
      const reopened = await visit(f);
      expect(reopened.status).toBe('AVAILABLE');
      expect(reopened.id).toBe(first.id);
      expect(reopened.entered_at).toEqual(first.entered_at);
      expect(reopened.a2001_visit_id).toEqual(expect.any(String));
      expect(reopened.a2001_visit_id === first.a2001_visit_id).toBe(false);
      expect(reopened.revision).toBe(first.revision + 2);
    });

    it('W-01/W-08 returns one coherent A2001 view across a concurrent legal reopen', async () => {
      const f = await realFixture('coherent-node-read');
      const supersededAnswer = await firstAnswer(f);
      await realRespond(f, '01003', { state: 'KNOWN', selection: 'F' });

      function readSnapshot(result: HttpResult) {
        expect(result.statusCode).toBe(200);
        const { node, activeNodes, caseVersion, content } = result.json();
        return {
          status: node.status,
          revision: node.revision,
          caseVersion,
          active: activeNodes.some((entry: { nodeCode: string }) => entry.nodeCode === 'A2001'),
          question: content.question?.text,
          hasChallenge: typeof content.firstAnswerChallenge === 'string' && content.firstAnswerChallenge.length > 0,
        };
      }

      const skipped = readSnapshot(await readQuestion(f));
      expect(skipped).toMatchObject({ status: 'SKIPPED', active: false, hasChallenge: false });
      const originalQuery = pg.Client.prototype.query as (...args: unknown[]) => unknown;
      let reopenedDuringRead = false;
      const querySpy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
        const [sql, values] = args;
        const result = originalQuery.apply(this, args);
        if (typeof sql !== 'string' || !sql.includes('FROM scene_node_states') ||
          !Array.isArray(values) || values[0] !== f.caseId || values[1] !== 'A2001') return result;
        // Let PostgreSQL return the real node row, then let the other window
        // commit its authorized HTTP correction before the GET reads the envelope.
        return Promise.resolve(result).then(async (rows) => {
          querySpy.mockRestore();
          await realRespond(f, '01003', { state: 'KNOWN', selection: 'A' });
          reopenedDuringRead = true;
          return rows;
        });
      });

      let interleaved: ReturnType<typeof readSnapshot>;
      try {
        interleaved = readSnapshot(await readQuestion(f));
      } finally {
        querySpy.mockRestore();
      }

      const available = readSnapshot(await readQuestion(f));
      expect(reopenedDuringRead).toBe(true);
      expect(available).toMatchObject({
        status: 'AVAILABLE', active: true, hasChallenge: true, question: '您想了解更多数字使用建议吗？',
      });
      expect(available.revision).toBe(skipped.revision + 1);
      expect([skipped, available]).toContainEqual(interleaved);

      const before = await writes(f);
      expectUnavailable(await submit(f, supersededAnswer));
      expect(await writes(f)).toEqual(before);
      expect((await submit(f, await firstAnswer(f))).statusCode).toBe(201);
      const modelDecisions = await admin.query(
        "SELECT id FROM consent_records WHERE family_id = $1 AND purpose = 'A2001_MODEL_PROCESSING'",
        [f.familyId]
      );
      expect(modelDecisions.rows).toEqual([]);
      expectOneWrite(before, await writes(f));
    });

    it('W-01 retains a completed single-predecessor visit instead of creating an unauthorized direct re-entry', async () => {
      const f = await realFixture('completed-single-predecessor');
      await realRespond(f, 'A2001', { choice:'GENERAL_ADVICE' });
      const completed = await visit(f);
      expect(completed.status).toBe('COMPLETED');
      await realRespond(f, '01003', { state:'KNOWN',selection:'A' });
      expect(await visit(f)).toEqual(completed);
      const detail = await readQuestion(f);
      expect(detail.statusCode).toBe(200);
      expect(Object.hasOwn(detail.json().content,'firstAnswerChallenge')).toBe(false);
    });

    it('W-09 uses the ordinary API role and refuses visit changes outside the approved re-entry', async () => {
      const f = await realFixture('visit-guard');
      const first = await visit(f);
      const scope = { familyId: f.familyId, accountId: f.manager.accountId,
        personId: f.manager.personId, purpose: 'FAMILY_MANAGEMENT' };
      const role = await withRlsTransaction(appPool, scope, async tx =>
        (await tx.query('SELECT current_user,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user')).rows[0]);
      expect(role).toEqual({ current_user: 'xiaoshuyin_app', rolsuper: false, rolbypassrls: false });
      for (const nodeCode of ['A2001', '01003']) {
        await expect(withRlsTransaction(appPool, scope, tx => tx.query(
          'UPDATE scene_node_states SET a2001_visit_id=uuidv7(),revision=revision+1 WHERE case_id=$1 AND node_code=$2',
          [f.caseId, nodeCode]))).rejects.toMatchObject({ code: '23514' });
      }
      expect(await visit(f)).toEqual(first);
    });

    it('reads only the current A2001 slot metadata and rejects a retired visit', async () => {
      const f = await realFixture('metadata-only-current-slot');
      const input = {
        pool: appPool, actor: f.manager, caseId: f.caseId,
        authorizationHeader: auth(f.manager.token).authorization,
        sessionSecret: process.env['SESSION_SECRET']!,
      };
      expect(await readCurrentA2001FirstAnswerMetadata(input)).toBeNull();
      const created = await submit(f, await firstAnswer(f));
      expect(created.statusCode).toBe(201);
      const before = await writes(f);
      const stored = await visit(f);
      const actual = await readCurrentA2001FirstAnswerMetadata(input);
      expect(actual).toEqual({
        actorAccountId: f.manager.accountId, actorPersonId: f.manager.personId, familyId: f.familyId,
        caseId: f.caseId, caseVersion: f.scene.caseVersion,
        nodeCode: 'A2001', sceneCode: 'DIGITAL_USE', scenePackageVersion: 'v1',
        nodeId: stored.id, visitId: stored.a2001_visit_id,
        caregiverPersonId: f.manager.personId,
        questionVersion: 'digital-use-family-triage-content-v1',
        messageId: created.json().message_id, recordedAt: expect.any(String),
        messageVersion: 'dialogue-message-immutable/v1',
      });
      expect(await writes(f)).toEqual(before);
      await expect(readCurrentA2001FirstAnswerMetadata({
        ...input, actor: { ...f.manager, personId: crypto.randomUUID() },
      })).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
      await realRespond(f, '01003', { state: 'KNOWN', selection: 'F' });
      expect(await readCurrentA2001FirstAnswerMetadata(input)).toBeNull();
      await realRespond(f, '01003', { state: 'KNOWN', selection: 'A' });
      expect(await readCurrentA2001FirstAnswerMetadata(input)).toBeNull();
    });

    it.each(['READ_FIRST', 'ROUTE_FIRST'])('M observes a real current-slot route change in %s order', async order => {
      const f = await realFixture(`metadata-route-${order}`);
      const answer = await submit(f, await firstAnswer(f));
      expect(answer.statusCode).toBe(201);
      const read = () => readCurrentA2001FirstAnswerMetadata({
        pool: appPool, actor: f.manager, caseId: f.caseId,
        authorizationHeader: auth(f.manager.token).authorization,
        sessionSecret: process.env['SESSION_SECRET']!,
      });
      // Resolve the publication first so the lock observer sees the POST, not its preparatory GET.
      const publicationRef = await readIntakePublicationRef(httpClient, f.manager.token, f.caseId, '01003');
      const route = () => realRespond(f, '01003', { state: 'KNOWN', selection: 'F' }, publicationRef);
      const lock = (tx: pg.PoolClient) => tx.query('SELECT id FROM families WHERE id=$1 FOR UPDATE', [f.familyId]);
      const metadata = order === 'READ_FIRST'
        ? (await runInObservedLockOrder(lock, read, route))[0]
        : (await runInObservedLockOrder(lock, route, read))[1];
      if (order === 'READ_FIRST') expect(metadata?.messageId).toBe(answer.json().message_id);
      else expect(metadata).toBeNull();
      expect(await read()).toBeNull();
    });

    it('M denies an expired token, a foreign case and an actually revoked session', async () => {
      const f = await realFixture('metadata-denials');
      const foreign = await realFixture('metadata-foreign-case');
      expect((await submit(f, await firstAnswer(f))).statusCode).toBe(201);
      const sessionSecret = process.env['SESSION_SECRET']!;
      const input = {
        pool: appPool, actor: f.manager, caseId: f.caseId,
        authorizationHeader: auth(f.manager.token).authorization, sessionSecret,
      };
      const claims = verifyToken(f.manager.token, sessionSecret, -1)!;
      const expired = signToken({ ...claims, exp: Math.floor(Date.now() / 1000) - 1 }, sessionSecret);
      await expect(readCurrentA2001FirstAnswerMetadata({
        ...input, authorizationHeader: auth(expired).authorization,
      })).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
      await expect(readCurrentA2001FirstAnswerMetadata({
        ...input, caseId: foreign.caseId,
      })).rejects.toMatchObject({ code: 'CASE_NOT_FOUND' });
      const logout = await http({ method: 'POST', url: '/api/v1/auth/logout', headers: auth(f.manager.token) });
      expect(logout.statusCode).toBe(204);
      await expect(readCurrentA2001FirstAnswerMetadata(input)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    });

    it('M withholds metadata when the current policy expires while its Scene read is waiting', async () => {
      const f = await realFixture('metadata-release-expiry');
      expect((await submit(f, await firstAnswer(f))).statusCode).toBe(201);
      const { rows: [active] } = await admin.query<{ id: string; policy_version: number }>(
        `SELECT id, policy_version FROM compliance_feature_policies
          WHERE feature_code='DIGITAL_USE_ASSESSMENT_RUNTIME' AND feature_contract_revision='v1'
            AND effective_from <= clock_timestamp()
            AND (effective_until IS NULL OR effective_until > clock_timestamp())`
      );
      expect(active).toBeDefined();
      const blocker = await admin.connect();
      let pending: ReturnType<typeof readCurrentA2001FirstAnswerMetadata> | undefined;
      let cutoff: Date | undefined;
      try {
        await blocker.query('BEGIN');
        await blocker.query("SELECT id FROM scene_node_states WHERE case_id=$1 AND node_code='A2001' FOR UPDATE", [f.caseId]);
        const { rows: [owner] } = await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
        const { rows: [window] } = await admin.query<{ effective_until: Date }>(
          `UPDATE compliance_feature_policies SET effective_until=clock_timestamp()+interval '1500 milliseconds'
            WHERE id=$1 RETURNING effective_until`, [active!.id]
        );
        cutoff = window!.effective_until;
        pending = readCurrentA2001FirstAnswerMetadata({
          pool: appPool, actor: f.manager, caseId: f.caseId,
          authorizationHeader: auth(f.manager.token).authorization, sessionSecret: process.env['SESSION_SECRET']!,
        });
        await Promise.race([
          vi.waitFor(async () => {
            const { rows: [state] } = await admin.query<{ before_cutoff: boolean; waiting: boolean }>(
              `SELECT clock_timestamp() < $2 AS before_cutoff,
                EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))) AS waiting`,
              [owner!.pid, cutoff]
            );
            expect(state).toEqual({ before_cutoff: true, waiting: true });
          }, { interval: 20, timeout: 1200 }),
          pending.then(() => { throw new Error('Metadata returned before the Scene lock barrier'); }),
        ]);
        await admin.query('SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM ($1::timestamptz - clock_timestamp()))))', [cutoff]);
        await blocker.query('COMMIT');
        expect(await pending).toBeNull();
      } finally {
        await blocker.query('ROLLBACK').finally(() => blocker.release());
        await Promise.allSettled([pending]);
        if (cutoff) {
          await migrator.query(`SELECT app.publish_compliance_feature_policy(
            'DIGITAL_USE_ASSESSMENT_RUNTIME','v1',NULL,$1,
            'NOT_APPLICABLE','BASELINE','BASELINE','BASELINE','BASELINE',
            'Restore test processing after M release cutoff','evidence://slice12/m-release-expiry',
            GREATEST(now(),$2::timestamptz),'migration:slice12-m-policy-recovery')`,
            [active!.policy_version + 1, cutoff]);
        }
      }
    });

    it('W-02 links the exact production message and returns only the original terminal receipt and Location', async () => {
      const f = await realFixture('first-message');
      const payload = await firstAnswer(f);
      const node = await visit(f);
      const before = await writes(f);
      const result = await submit(f, payload);
      expect(result.statusCode).toBe(201);
      const receipt = result.json();
      expect(Object.keys(receipt).sort()).toEqual(['error_code','message_id','persisted','run_id','state']);
      expect(receipt).toMatchObject({ message_id: expect.any(String), run_id: expect.any(String),
        persisted: true, state: 'FAILED', error_code: 'DIALOGUE_RUNTIME_UNAVAILABLE' });
      expect(result.headers['location']).toBe(`/api/v1/ai-runs/${receipt.run_id}`);
      expectOneWrite(before, await writes(f));
      const { rows: [link] } = await admin.query(`SELECT node_id,visit_id,caregiver_person_id,family_id,
        case_id,case_version,question_version,message_id FROM a2001_first_answer_links WHERE case_id=$1`, [f.caseId]);
      expect(link).toEqual({ node_id: node.id, visit_id: node.a2001_visit_id,
        caregiver_person_id: f.manager.personId, family_id: f.familyId, case_id: f.caseId,
        case_version: f.scene.caseVersion, question_version: 'digital-use-family-triage-content-v1',
        message_id: receipt.message_id });
      const { rows: [source] } = await admin.query(`SELECT actor_account_id,source_person_id,
        content=$2 AS exact_content,initial_statement_case_version,initial_statement_source
        FROM dialogue_messages WHERE id=$1`, [receipt.message_id, payload.content]);
      expect(source).toEqual({ actor_account_id: f.manager.accountId, source_person_id: f.manager.personId,
        exact_content: true, initial_statement_case_version: null, initial_statement_source: null });
      const status = await http({ method: 'GET', url: `/api/v1/ai-runs/${receipt.run_id}`, headers: auth(f.manager.token) });
      expect(status.statusCode).toBe(200);
      expect(status.json()).toEqual(receipt);
      const detail = await readQuestion(f);
      expect(Object.hasOwn(detail.json().content, 'firstAnswerChallenge')).toBe(false);
      expect(detail.json().content.question.options).toEqual([{ value: 'GENERAL_ADVICE', label: '愿意去获得更多建议' }]);
      expect(await visit(f)).toEqual(node);
    });

    it('W-02 accepts the existing UUID path casing without changing the exact question or Case binding', async () => {
      const f = await realFixture('uuid-casing');
      const payload = await firstAnswer(f);
      const before = await writes(f);
      const result = await http({ method:'POST',url:`/api/v1/cases/${f.caseId.toUpperCase()}/messages`,
        headers:commandHeaders(f.manager.token,'a2001-w-casing'),payload });
      expect(result.statusCode).toBe(201);
      expectOneWrite(before,await writes(f));
      const { rows:[link] } = await admin.query('SELECT case_id,message_id FROM a2001_first_answer_links WHERE case_id=$1',[f.caseId]);
      expect(link).toEqual({ case_id:f.caseId,message_id:result.json().message_id });
    });

    it('W-04 rejects a syntactically valid but forged credential with one non-disclosing 409 and zero writes', async () => {
      const f = await realFixture('forged');
      const before = await writes(f);
      const result = await submit(f, { mode: 'DIALOGUE', content: 'I need time to consider.',
        firstAnswerChallenge: 'v1.2000000000.' + 'A'.repeat(43) });
      expectUnavailable(result);
      expect(await writes(f)).toEqual(before);
    });

    it('W-07 replays the exact receipt before slot checks and keeps all three old request variants strict', async () => {
      const f = await realFixture('retry');
      const payload = await firstAnswer(f);
      const key = crypto.randomUUID();
      const result = await submit(f, payload, key);
      expect(result.statusCode).toBe(201);
      const before = await writes(f);
      const replay = await submit(f, payload, key);
      expect(replay.statusCode).toBe(201);
      expect(replay.json()).toEqual(result.json());
      expect(replay.headers['location']).toBe(result.headers['location']);
      expect(await writes(f)).toEqual(before);
      for (const changed of [
        { ...payload, content: 'Another explicit answer.' },
        { ...payload, firstAnswerChallenge: 'a different credential' },
        { content: payload.content },
        { mode: 'DIALOGUE', content: payload.content },
      ]) {
        const mismatch = await submit(f, changed, key);
        expect(mismatch.statusCode).toBe(409);
        expect(mismatch.json().code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');
        expect(await writes(f)).toEqual(before);
      }
      expectUnavailable(await submit(f, payload));
      expect(await writes(f)).toEqual(before);
    });

    it('W-03 refuses the real same-Family adult, guardian and invited actor without raising Assessment authority', async () => {
      const f = await realFixture('non-manager');
      const ordinary = await loginWithLabel(httpClient, 'a2001-w-ordinary');
      // Fixture membership/profile only; all business decisions use the unchanged
      // production Authorization owner and the actual authenticated Account.
      await admin.query(`INSERT INTO person_compliance_profiles
        (person_id,age_band,minor_mode,verified_source) VALUES ($1,'ADULT',false,'SELF_STATEMENT')`, [ordinary.personId]);
      await admin.query('INSERT INTO family_members(family_id,person_id) VALUES($1,$2)', [f.familyId, ordinary.personId]);
      await admin.query('UPDATE person_compliance_profiles SET guardian_person_id=$1 WHERE person_id=$2',
        [ordinary.personId, f.targetPersonId]);
      const invitation = await invite(httpClient, f.manager.token, f.caseId, ordinary.personId);
      expect(invitation.statusCode).toBe(201);
      expect((await acceptInvite(httpClient, ordinary.token, invitation.json().inviteToken)).statusCode).toBe(200);
      const payload = await firstAnswer(f);
      const before = await writes(f);
      const detail = await readQuestion(f, ordinary.token);
      expect(detail.statusCode).toBe(404);
      expect(detail.json()).toEqual({ code: 'CASE_NOT_FOUND', message: 'Case not found' });
      expect((await submit(f, payload, crypto.randomUUID(), ordinary.token)).statusCode).toBe(404);
      expect(await writes(f)).toEqual(before);
      const metadata = await withRlsTransaction(appPool, { ...ordinary,
        familyId: f.familyId, purpose: 'FAMILY_MANAGEMENT' }, tx => tx.query(
          'SELECT node_id,visit_id,caregiver_person_id FROM a2001_first_answer_links WHERE case_id=$1', [f.caseId]));
      expect(metadata.rows).toEqual([]);
      expect((await submit(f, payload)).statusCode).toBe(201);
    });

    it('W-03 isolates independent authorized caregivers and refuses cross-Family access with actual RLS', async () => {
      const first = await realFixture('caregiver-one');
      const second = await realFixture('caregiver-two');
      const payloads = await Promise.all([firstAnswer(first), firstAnswer(second)]);
      const before = await Promise.all([writes(first), writes(second)]);
      const cross = await submit(first, payloads[0], crypto.randomUUID(), second.manager.token);
      expect(cross.statusCode).toBe(404);
      expect(await writes(first)).toEqual(before[0]);
      const receipts = await Promise.all([submit(first, payloads[0]), submit(second, payloads[1])]);
      expect(receipts.map(result => result.statusCode)).toEqual([201, 201]);
      expectOneWrite(before[0]!, await writes(first));
      expectOneWrite(before[1]!, await writes(second));
      for (const [own, other] of [[first, second], [second, first]]) {
        const seen = await withRlsTransaction(appPool, { ...own!.manager, familyId: own!.familyId,
          purpose: 'FAMILY_MANAGEMENT' }, tx => tx.query(
            'SELECT case_id FROM a2001_first_answer_links WHERE case_id=ANY($1::uuid[])', [[own!.caseId, other!.caseId]]));
        expect(seen.rows).toEqual([{ case_id: own!.caseId }]);
      }
    });

    it('W-03/W-09 enforces actual insert scope, composite FKs, both uniqueness constraints and immutable metadata', async () => {
      const f = await realFixture('database-boundaries');
      const payload = await firstAnswer(f);
      const result = await submit(f, payload);
      expect(result.statusCode).toBe(201);
      const { rows: [link] } = await admin.query('SELECT * FROM a2001_first_answer_links WHERE case_id=$1', [f.caseId]);
      const keys = ['node_id','visit_id','caregiver_person_id','family_id','case_id','case_version','question_version','message_id'];
      const sql = `INSERT INTO a2001_first_answer_links(${keys.join(',')}) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`;
      const values = (patch: Record<string, unknown> = {}) => keys.map(key => ({ ...link,...patch })[key]);
      const scope = { ...f.manager,familyId:f.familyId,purpose:'FAMILY_MANAGEMENT' };
      const before = await writes(f);
      for (const patch of [
        { caregiver_person_id:f.targetPersonId }, { question_version:'wrong-question-version' },
        { case_version:f.scene.caseVersion + 1 }, { visit_id:crypto.randomUUID() },
      ]) {
        await expect(withRlsTransaction(appPool,scope,tx => tx.query(sql,values(patch))))
          .rejects.toMatchObject({ code:'42501' });
      }
      const outsider = await loginWithLabel(httpClient,'a2001-w-wrong-account');
      await expect(withRlsTransaction(appPool,scope,async tx => {
        // Deliberately corrupt only this test transaction's Account GUC. Even
        // beyond the production identity guard, the INSERT must fail closed.
        await tx.query("SELECT set_config('app.account_id',$1,true)",[outsider.accountId]);
        return tx.query(sql,values());
      })).rejects.toMatchObject({ code:'42501' });
      for (const command of ['UPDATE a2001_first_answer_links SET case_version=case_version WHERE case_id=$1',
        'DELETE FROM a2001_first_answer_links WHERE case_id=$1']) {
        await expect(withRlsTransaction(appPool,scope,tx => tx.query(command,[f.caseId])))
          .rejects.toMatchObject({ code:'42501' });
      }
      // The admin is only an observer/fault fixture here; every attempted
      // invalid row is rejected by the real SQL constraint and leaves no row.
      await expect(admin.query(sql,values())).rejects.toMatchObject({ code:'23505',constraint:'a2001_first_answer_links_pkey' });
      await expect(admin.query(sql,values({ visit_id:crypto.randomUUID() })))
        .rejects.toMatchObject({ code:'23505',constraint:'a2001_first_answer_links_message_key' });
      await expect(admin.query(sql,values({ visit_id:crypto.randomUUID(),message_id:crypto.randomUUID() })))
        .rejects.toMatchObject({ code:'23503' });
      await expect(admin.query(sql,values({ node_id:crypto.randomUUID(),message_id:crypto.randomUUID() })))
        .rejects.toMatchObject({ code:'23503' });
      for (const patch of [{ case_version:0 },{ question_version:'' }]) {
        await expect(admin.query(sql,values(patch))).rejects.toMatchObject({ code:'23514' });
      }
      expect(await writes(f)).toEqual(before);
      const seen = await withRlsTransaction(appPool,scope,tx => tx.query('SELECT * FROM a2001_first_answer_links WHERE case_id=$1',[f.caseId]));
      expect(seen.rows).toEqual([link]);
    });

    it('W-04 binds exact Bearer bytes even when two currently valid sessions have identical claims', async () => {
      const f = await realFixture('session-instance');
      const payload = await firstAnswer(f);
      const claims = verifyToken(f.manager.token, process.env['SESSION_SECRET']!, -1)!;
      const alternate = signToken({ epoch: claims.epoch, exp: claims.exp, accountId: claims.accountId },
        process.env['SESSION_SECRET']!);
      expect(alternate === f.manager.token).toBe(false);
      const before = await writes(f);
      expectUnavailable(await submit(f, payload, crypto.randomUUID(), alternate));
      expect(await writes(f)).toEqual(before);
      const detail = await readQuestion(f, alternate);
      expect(detail.statusCode).toBe(200);
      expect(typeof detail.json().content.firstAnswerChallenge === 'string').toBe(true);
      expect(detail.json().content.firstAnswerChallenge === payload.firstAnswerChallenge).toBe(false);
      expect((await submit(f, { ...payload, firstAnswerChallenge: detail.json().content.firstAnswerChallenge },
        crypto.randomUUID(), alternate)).statusCode).toBe(201);
    });

    it.each(['account', 'epoch', 'session-expiry', 'person', 'family', 'case', 'case-version',
      'scene', 'package', 'node', 'visit', 'question', 'purpose'])('W-04 rejects a valid MAC for the wrong %s binding', async field => {
      const f = await realFixture(`wrong-${field}`);
      const payload = await firstAnswer(f);
      const node = await visit(f);
      const claims = verifyToken(f.manager.token, process.env['SESSION_SECRET']!, -1)!;
      const expiry = Number(payload.firstAnswerChallenge.split('.')[1]);
      const input: (string | number | null)[] = ['a2001-first-answer/v1', 'v1', expiry,
        claims.accountId, claims.epoch, claims.exp, createHash('sha256').update(f.manager.token).digest('hex'),
        f.manager.personId, f.familyId, f.caseId, f.scene.caseVersion,
        'DIGITAL_USE', 'v1', node.id, node.a2001_visit_id, 'digital-use-family-triage-content-v1'];
      const key = createHmac('sha256', process.env['SESSION_SECRET']!).update('a2001-first-answer/v1/key').digest();
      const challenge = () => `v1.${expiry}.${createHmac('sha256', key).update(JSON.stringify(input)).digest('base64url')}`;
      // A negative crypto vector starts from, but never replaces, the real GET.
      expect(challenge() === payload.firstAnswerChallenge).toBe(true);
      const offsets: Record<string, number> = { account:3, epoch:4, 'session-expiry':5, person:7, family:8, case:9,
        'case-version':10, scene:11, package:12, node:13, visit:14, question:15, purpose:0 };
      const offset = offsets[field]!;
      input[offset] = typeof input[offset] === 'number' ? Number(input[offset]) + 1 : 'wrong-' + input[offset];
      const before = await writes(f);
      expectUnavailable(await submit(f, { ...payload, firstAnswerChallenge: challenge() }));
      expect(await writes(f)).toEqual(before);
    });

    it('W-04 expires credentials at the exact boundary; W-07 still replays the committed receipt', async () => {
      const f = await realFixture('challenge-expiry');
      const payload = await firstAnswer(f);
      const key = crypto.randomUUID();
      const result = await submit(f, payload, key);
      expect(result.statusCode).toBe(201);
      const before = await writes(f);
      const uncommitted = await realFixture('unused-challenge-expiry');
      const unused = await firstAnswer(uncommitted);
      const unusedBefore = await writes(uncommitted);
      const expired = vi.spyOn(Date, 'now').mockReturnValue(Number(unused.firstAnswerChallenge.split('.')[1]) * 1000);
      try {
        expectUnavailable(await submit(uncommitted, unused));
        expect(await writes(uncommitted)).toEqual(unusedBefore);
        expectUnavailable(await submit(f, payload));
        const replay = await submit(f, payload, key);
        expect(replay.statusCode).toBe(201);
        expect(replay.json()).toEqual(result.json());
        expect(replay.headers.location).toBe(result.headers.location);
        expect(await writes(f)).toEqual(before);
      } finally { expired.mockRestore(); }
    });

    it('W-04 caps the issue expiry by the authenticated session and preserves the existing 401 after session expiry', async () => {
      const f = await realFixture('session-expiry-cap');
      const claims = verifyToken(f.manager.token, process.env['SESSION_SECRET']!, -1)!;
      claims.exp = Math.floor(Date.now() / 1000) + 30;
      const short = signToken(claims, process.env['SESSION_SECRET']!);
      const detail = await readQuestion(f, short);
      expect(detail.statusCode).toBe(200);
      const challenge = detail.json().content.firstAnswerChallenge as string;
      expect(typeof challenge === 'string').toBe(true);
      expect(Number(challenge.split('.')[1])).toBe(claims.exp);
      const before = await writes(f);
      const expired = vi.spyOn(Date, 'now').mockReturnValue((claims.exp + 1) * 1000);
      try {
        const result = await submit(f, { mode: 'DIALOGUE', content: 'An explicit answer.', firstAnswerChallenge: challenge },
          crypto.randomUUID(), short);
        expect(result.statusCode).toBe(401);
        expect(result.json().code).toBe('UNAUTHENTICATED');
        expect(await writes(f)).toEqual(before);
      } finally { expired.mockRestore(); }
    });

    it('W-04 revokes a real session, rejects its old challenge with a fresh login and permits a new question', async () => {
      const f = await realFixture('logout');
      const payload = await firstAnswer(f);
      const before = await writes(f);
      const logout = await http({ method: 'POST', url: '/api/v1/auth/logout', headers: auth(f.manager.token) });
      expect(logout.statusCode).toBe(204);
      expect((await submit(f, payload)).statusCode).toBe(401);
      f.manager = await login(httpClient, sessionCodes.get(f)!);
      expectUnavailable(await submit(f, payload));
      expect(await writes(f)).toEqual(before);
      expect((await submit(f, await firstAnswer(f))).statusCode).toBe(201);
    });

    it('W-04/W-07 retains fresh authentication before both new commands and historical receipt replay', async () => {
      const f = await realFixture('disabled-account');
      const payload = await firstAnswer(f);
      const key = crypto.randomUUID();
      expect((await submit(f,payload,key)).statusCode).toBe(201);
      const before = await writes(f);
      const node = await visit(f);
      await admin.query("UPDATE accounts SET status='DISABLED' WHERE id=$1",[f.manager.accountId]);
      for (const attempt of [key,crypto.randomUUID()]) {
        const denied = await submit(f,payload,attempt);
        expect(denied.statusCode).toBe(401);
        expect(denied.json().code).toBe('UNAUTHENTICATED');
      }
      expect((await readQuestion(f)).statusCode).toBe(401);
      await admin.query("UPDATE accounts SET status='ACTIVE' WHERE id=$1",[f.manager.accountId]);
      expect((await submit(f,payload,key)).statusCode).toBe(401);
      f.manager = await login(httpClient,sessionCodes.get(f)!);
      const replay = await submit(f,payload,key);
      expect(replay.statusCode).toBe(201);
      expectUnavailable(await submit(f,payload));
      expect(await writes(f)).toEqual(before);
      expect(await visit(f)).toEqual(node);
    });

    it.each([false,true])('W-04/W-07 retains the existing UNDER_14 processing boundary and real consent revocation (committed=%s)', async committed => {
      const f = await realFixture(`guardian-revoke-${committed}`);
      const payload = await firstAnswer(f);
      const key = crypto.randomUUID();
      const original = committed ? await submit(f,payload,key) : null;
      const readMetadata = () => readCurrentA2001FirstAnswerMetadata({
        pool: appPool, actor: f.manager, caseId: f.caseId,
        authorizationHeader: auth(f.manager.token).authorization, sessionSecret: process.env['SESSION_SECRET']!,
      });
      if (original) {
        expect(original.statusCode).toBe(201);
        expect((await readMetadata())?.messageId).toBe(original.json().message_id);
      }
      // The lawful admission was made against MINOR_14_17. Change only this
      // test's current age/consent facts using the existing fixture. V1 D5
      // limits the v1 grant to consent administration even before revocation;
      // W must not add UNDER_14 Assessment authority to get a positive example.
      await admin.query('UPDATE person_compliance_profiles SET guardian_person_id=$1 WHERE person_id=$2',
        [f.manager.personId,f.targetPersonId]);
      const consentId = await bindUnder14ConsentForDraft(f);
      const before = await writes(f);
      expectUnavailable(await submit(f,payload));
      expect(await writes(f)).toEqual(before);
      const revoked = await revokeConsent(httpClient,f.manager.token,'a2001-w-revoke',consentId);
      expect(revoked.statusCode).toBe(200);
      expect(revoked.json()).toMatchObject({ decision:'REVOKED',version:2 });
      expect(await readMetadata()).toBeNull();
      expectUnavailable(await submit(f,payload));
      const detail = await readQuestion(f);
      expect(detail.statusCode).toBe(200);
      expect(Object.hasOwn(detail.json().content,'firstAnswerChallenge')).toBe(false);
      if (original) {
        const replay = await submit(f,payload,key);
        expect(replay.statusCode).toBe(201);
        expect(replay.json()).toEqual(original.json());
        expect(replay.headers.location).toBe(original.headers.location);
      }
      expect(await writes(f)).toEqual(before);
    });

    it.each(['WAITING', 'LOST_CONTACT', 'SAFETY_HOLD', 'CLOSED', 'INTAKE', 'VERSION', 'TARGET_UNKNOWN', 'TARGET_MISSING'])
      ('W-04 refuses the current unavailable %s state without any message-side write', async state => {
        const f = await realFixture(`state-${state}`);
        const payload = await firstAnswer(f);
        if (state === 'TARGET_UNKNOWN') {
          await admin.query("UPDATE person_compliance_profiles SET age_band='UNKNOWN',minor_mode=false WHERE person_id=$1", [f.targetPersonId]);
        } else if (state === 'TARGET_MISSING') {
          await admin.query('DELETE FROM digital_use_assessment_context WHERE case_id=$1', [f.caseId]);
        } else if (state === 'INTAKE') {
          await admin.query("UPDATE cases SET phase='INTAKE',version=version+1 WHERE id=$1", [f.caseId]);
        } else if (state === 'VERSION') {
          await admin.query('UPDATE cases SET version=version+1 WHERE id=$1', [f.caseId]);
        } else {
          const sql = `UPDATE cases SET status=$2::text::case_status,
            phase=CASE WHEN $2::text='CLOSED' THEN 'CLOSED'::case_phase ELSE phase END,
            version=version+1 WHERE id=$1`;
          if (state === 'CLOSED') await updateHistoricalClosedCase(admin, sql, [f.caseId, state]);
          else await admin.query(sql, [f.caseId, state]);
        }
        const before = await writes(f);
        expectUnavailable(await submit(f, payload));
        expect(await writes(f)).toEqual(before);
        if (state !== 'TARGET_MISSING') {
          const detail = await readQuestion(f);
          expect(detail.statusCode).toBe(200);
          expect(Object.hasOwn(detail.json().content, 'firstAnswerChallenge')).toBe(state === 'VERSION');
        }
      });

    it('W-04 observes real Assessment policy withdrawal and recovers only from its current policy', async () => {
      const f = await realFixture('policy-withdrawal');
      const payload = await firstAnswer(f);
      const metadataCase = await realFixture('metadata-policy-withdrawal');
      const saved = await submit(metadataCase, await firstAnswer(metadataCase));
      expect(saved.statusCode).toBe(201);
      const readMetadata = () => readCurrentA2001FirstAnswerMetadata({
        pool: appPool, actor: metadataCase.manager, caseId: metadataCase.caseId,
        authorizationHeader: auth(metadataCase.manager.token).authorization, sessionSecret: process.env['SESSION_SECRET']!,
      });
      expect((await readMetadata())?.messageId).toBe(saved.json().message_id);
      const { rows: [policy] } = await admin.query(`SELECT id,policy_version FROM compliance_feature_policies
        WHERE feature_code='DIGITAL_USE_ASSESSMENT_RUNTIME' AND feature_contract_revision='v1'
          AND effective_from <= now() AND (effective_until IS NULL OR effective_until > now())`);
      const before = await writes(f);
      try {
        await admin.query("UPDATE compliance_feature_policies SET effective_until=now()-interval '1 second' WHERE id=$1", [policy.id]);
        expectUnavailable(await submit(f, payload));
        expect(await readMetadata()).toBeNull();
        expect(await writes(f)).toEqual(before);
        const detail = await readQuestion(f);
        expect(detail.statusCode).toBe(200);
        expect(Object.hasOwn(detail.json().content, 'firstAnswerChallenge')).toBe(false);
      } finally {
        // Closure is immutable. Recovery provisions a genuine new version using
        // the existing policy publication owner; it never reopens old authority.
        await migrator.query(`SELECT app.publish_compliance_feature_policy(
          'DIGITAL_USE_ASSESSMENT_RUNTIME','v1',NULL,$1,
          'NOT_APPLICABLE','BASELINE','BASELINE','BASELINE','BASELINE',
          'W restored test processing basis','evidence://slice12/w-restored-policy',now(),
          'migration:slice12-w-policy-recovery')`, [policy.policy_version + 1]);
      }
      expect((await submit(f, await firstAnswer(f))).statusCode).toBe(201);
      expect((await readMetadata())?.messageId).toBe(saved.json().message_id);
    });

    it('W-04 rejects an exited and a new-visit credential; W-07 replays history without reoccupying the new slot', async () => {
      const f = await realFixture('visit-replay');
      const old = await firstAnswer(f);
      const node = await visit(f);
      const key = crypto.randomUUID();
      const committed = await submit(f, old, key);
      expect(committed.statusCode).toBe(201);
      await realRespond(f, '01003', { state: 'KNOWN', selection: 'F' });
      const before = await writes(f);
      expectUnavailable(await submit(f, old));
      const exited = await submit(f, old, key);
      expect(exited.statusCode).toBe(201);
      expect(exited.json()).toEqual(committed.json());
      await realRespond(f, '01003', { state: 'KNOWN', selection: 'A' });
      const reopened = await visit(f);
      expect(reopened.id).toBe(node.id);
      expect(reopened.a2001_visit_id === node.a2001_visit_id).toBe(false);
      expectUnavailable(await submit(f, old));
      const replay = await submit(f, old, key);
      expect(replay.statusCode).toBe(201);
      expect(replay.json()).toEqual(committed.json());
      expect(replay.headers.location).toBe(committed.headers.location);
      expect(await writes(f)).toEqual(before);
      expect((await submit(f, await firstAnswer(f))).statusCode).toBe(201);
      const { rows } = await admin.query('SELECT visit_id,message_id FROM a2001_first_answer_links WHERE case_id=$1', [f.caseId]);
      expect(rows).toHaveLength(2);
      expect(rows).toContainEqual({ visit_id: node.a2001_visit_id, message_id: committed.json().message_id });
    });

    it.each(['different', 'same'])('W-05 serializes two real simultaneous HTTP connections with %s keys', async mode => {
      const f = await realFixture(`concurrent-${mode}`);
      const payload = await firstAnswer(f);
      const key = crypto.randomUUID();
      const before = await writes(f);
      const results = await Promise.all([submit(f, payload, key), submit(f, payload, mode === 'same' ? key : crypto.randomUUID())]);
      expect(results.map(result => result.statusCode).sort()).toEqual(mode === 'same' ? [201,201] : [201,409]);
      if (mode === 'same') {
        expect(results[0]!.json()).toEqual(results[1]!.json());
        expect(results[0]!.headers.location).toBe(results[1]!.headers.location);
      } else expectUnavailable(results.find(result => result.statusCode === 409)!);
      expectOneWrite(before, await writes(f));
    });

    it.each(['SUBMIT_FIRST', 'ROUTE_FIRST'])('W-05 observes real Family-lock route convergence in %s order', async order => {
      const f = await realFixture(`route-lock-${order}`);
      const payload = await firstAnswer(f);
      const node = await visit(f);
      const before = await writes(f);
      const submission = () => submit(f, payload);
      const routePublicationRef = await readIntakePublicationRef(httpClient, f.manager.token, f.caseId, '01003');
      const change = async () => {
        await realRespond(f, '01003', { state: 'KNOWN', selection: 'F' }, routePublicationRef);
        return undefined;
      };
      const lock = (tx: pg.PoolClient) => tx.query('SELECT id FROM families WHERE id=$1 FOR UPDATE', [f.familyId]);
      let result: HttpResult;
      if (order === 'SUBMIT_FIRST') {
        const results = await runInObservedLockOrder(lock, submission, change);
        result = results[0];
        expect(result.statusCode).toBe(201);
        expectOneWrite(before, await writes(f));
      } else {
        const results = await runInObservedLockOrder(lock, change, submission);
        result = results[1];
        expectUnavailable(result);
        expect(await writes(f)).toEqual(before);
      }
      await realRespond(f, '01003', { state: 'KNOWN', selection: 'A' });
      expect((await visit(f)).a2001_visit_id === node.a2001_visit_id).toBe(false);
      const { rows } = await admin.query('SELECT visit_id FROM a2001_first_answer_links WHERE case_id=$1', [f.caseId]);
      expect(rows).toEqual(order === 'SUBMIT_FIRST' ? [{ visit_id: node.a2001_visit_id }] : []);
    });

    it.each(['SUBMIT_FIRST', 'SWITCH_FIRST'])('W-05 observes real primary Case change in %s order', async order => {
      const f = await realFixture(`case-lock-${order}`);
      const payload = await firstAnswer(f);
      const candidate = await http({ method: 'POST', url: '/api/v1/cases',
        headers: commandHeaders(f.manager.token, 'a2001-w-candidate'), payload: {} });
      expect(candidate.statusCode).toBe(201);
      const before = await writes(f);
      const submission = () => submit(f, payload);
      const change = () => http({ method: 'POST', url: `/api/v1/cases/${candidate.json().id}/switch-primary`,
        headers: commandHeaders(f.manager.token, 'a2001-w-switch'), payload: {
          reason: 'Switch the current concern.', expectedPrimaryCaseId: f.caseId, expectedPrimaryVersion: f.scene.caseVersion,
        } });
      const lock = (tx: pg.PoolClient) => tx.query('SELECT id FROM families WHERE id=$1 FOR UPDATE', [f.familyId]);
      if (order === 'SUBMIT_FIRST') {
        const [result, changed] = await runInObservedLockOrder(lock, submission, change);
        expect(result.statusCode).toBe(201);
        expect(changed.statusCode).toBe(200);
        expectOneWrite(before, await writes(f));
      } else {
        const [changed, result] = await runInObservedLockOrder(lock, change, submission);
        expect(changed.statusCode).toBe(200);
        expectUnavailable(result);
        expect(await writes(f)).toEqual(before);
      }
    });

    it.each(['a2001_first_answer_links', 'ai_runs'])('W-06 rolls back all five writes after the synthetic %s fault and permits same-key retry', async table => {
      const f = await realFixture(`rollback-${table}`);
      const payload = await firstAnswer(f);
      const key = crypto.randomUUID();
      const before = await writes(f);
      const probe = 'a2001_w_fault_' + crypto.randomUUID().replaceAll('-', '');
      // Only this disposable test database receives the fault. It fires after
      // the actual writer/audit (and, for ai_runs, the actual link) are visible.
      await admin.query(`CREATE FUNCTION public.${probe}() RETURNS trigger LANGUAGE plpgsql AS $fault$
        BEGIN
          IF NEW.case_id='${f.caseId}'::uuid AND EXISTS (
            SELECT 1 FROM dialogue_messages AS message JOIN business_audit_events AS audit
              ON audit.resource_id=message.id AND audit.event_type='MESSAGE_RECORDED'
            WHERE message.id=NEW.message_id AND message.case_id=NEW.case_id
          ) ${table === 'ai_runs' ? 'AND EXISTS (SELECT 1 FROM a2001_first_answer_links WHERE message_id=NEW.message_id)' : ''}
          THEN RAISE EXCEPTION 'A2001_W_SYNTHETIC_WRITE_FAILURE' USING ERRCODE='XX000'; END IF;
          RETURN NEW;
        END $fault$;
        CREATE TRIGGER ${probe} BEFORE INSERT ON public.${table} FOR EACH ROW EXECUTE FUNCTION public.${probe}();`);
      try {
        const result = await submit(f, payload, key);
        expect(result.statusCode).toBe(500);
        expect(result.json()).toEqual({ code: 'INTERNAL_ERROR', message: 'An internal error occurred' });
        expect(result.headers.location).toBeUndefined();
        expect(await writes(f)).toEqual(before);
      } finally {
        await admin.query(`DROP TRIGGER ${probe} ON public.${table}; DROP FUNCTION public.${probe}();`);
      }
      expect((await submit(f, payload, key)).statusCode).toBe(201);
      expectOneWrite(before, await writes(f));
    });

    it.each(['', null, 42, {}, 'x'.repeat(129)])('W-08 rejects invalid credential shape %# before any write', async challenge => {
      const f = await realFixture('bad-shape');
      const before = await writes(f);
      const result = await submit(f, { mode: 'DIALOGUE', content: 'An explicit answer.', firstAnswerChallenge: challenge });
      expect(result.statusCode).toBe(422);
      expect(result.json().code).toBe('VALIDATION_ERROR');
      expect(await writes(f)).toEqual(before);
    });

    it('W-08 preserves RAW, INITIAL, ordinary DIALOGUE and hidden fallback without exposing visits or credentials elsewhere', async () => {
      const f = await realFixture('compatibility');
      const payload = await firstAnswer(f);
      const before = await writes(f);
      for (const wrong of [{ content: payload.content, firstAnswerChallenge: payload.firstAnswerChallenge },
        { mode: 'INITIAL_PROBLEM_STATEMENT', content: payload.content, expectedCaseVersion: f.scene.caseVersion,
          source: 'SELF_STATEMENT', submission: { kind: 'CASE_SCOPED' }, firstAnswerChallenge: payload.firstAnswerChallenge }]) {
        const result = await submit(f, wrong);
        expect(result.statusCode).toBe(422);
        expect(result.json().code).toBe('VALIDATION_ERROR');
        expect(await writes(f)).toEqual(before);
      }
      const node = await visit(f);
      const ordinary = await submit(f, { mode: 'DIALOGUE', content: payload.content });
      const raw = await submit(f, { content: payload.content });
      expect(ordinary.statusCode).toBe(201);
      expect(raw.statusCode).toBe(201);
      expect(Object.keys(raw.json()).sort()).toEqual(['caseId','id','recordedAt']);
      expect(ordinary.json()).toMatchObject({ state: 'FAILED', error_code: 'DIALOGUE_RUNTIME_UNAVAILABLE' });
      const detail = await readQuestion(f);
      expect(detail.json().content.question.options.map((option: any) => option.value)).toEqual(['GENERAL_ADVICE']);
      expect(detail.json().content.missing).toContainEqual(expect.objectContaining({ contentKind: 'CLARIFICATION_STATE_UNAVAILABLE' }));
      const other = await http({ method: 'GET', url: `/api/v1/cases/${f.caseId}/scene/nodes/01003`, headers: auth(f.manager.token) });
      expect(other.statusCode).toBe(200);
      expect(Object.hasOwn(other.json().content, 'firstAnswerChallenge')).toBe(false);
      const envelope = await http({ method: 'GET', url: `/api/v1/cases/${f.caseId}/scene`, headers: auth(f.manager.token) });
      expect(envelope.statusCode).toBe(200);
      for (const result of [other, envelope, ordinary, raw]) {
        expect(result.body.includes('firstAnswerChallenge') || result.body.includes(node.a2001_visit_id!)).toBe(false);
      }
      expect(await visit(f)).toEqual(node);
      expect((await writes(f)).links).toBe(before.links);
    });

    it('W-09 creates no execution permit, queue job, repeat or fallback and stores only one raw answer', async () => {
      const f = await realFixture('zero-output');
      const payload = await firstAnswer(f);
      const node = await visit(f);
      const networkBefore = networkRouteTruthCalls;
      const result = await submit(f, payload);
      expect(result.statusCode).toBe(201);
      const { rows: [run] } = await admin.query(`SELECT task_name,task_binding,claim_token,attempt_count,
        reserved_at,started_at,reserved_estimated_cost,send_state FROM ai_runs WHERE id=$1`, [result.json().run_id]);
      expect(Object.values(run).every(value => value === null)).toBe(true);
      const { rows: [counts] } = await admin.query(`SELECT
        (SELECT count(*)::integer FROM dialogue_messages WHERE case_id=$1 AND content=$2) AS exact_raw,
        (SELECT count(*)::integer FROM tasks WHERE case_id=$1) AS tasks,
        (SELECT count(*)::integer FROM case_followup_schedules WHERE case_id=$1) AS schedules,
        (SELECT count(*)::integer FROM scene_artifacts WHERE case_id=$1) AS artifacts`, [f.caseId, payload.content]);
      expect(counts).toEqual({ exact_raw:1, tasks:0, schedules:0, artifacts:0 });
      expect(networkRouteTruthCalls).toBe(networkBefore);
      expect(await visit(f)).toEqual(node);
      const detail = await readQuestion(f);
      expect(detail.json().content.question.options).toHaveLength(1);
      expect(Object.hasOwn(detail.json().content, 'firstAnswerChallenge')).toBe(false);
    });

    it('W-09 does not disclose Bearer, challenge or answer in real HTTP logs and errors', async () => {
      const f = await realFixture('log-privacy');
      const logs: string[] = [];
      const stream = new Writable({ write(chunk, _encoding, next) { logs.push(chunk.toString()); next(); } });
      const loggedApp = await buildApp({ env: { ...process.env, LOG_LEVEL:'info' }, loggerStream: stream });
      const loggedOrigin = await loggedApp.listen({ host:'127.0.0.1',port:0 });
      let challenge = '';
      const content = 'A2001 private answer sentinel\u0000';
      try {
        const detail = await http({ method:'GET',url:`${loggedOrigin}/api/v1/cases/${f.caseId}/scene/nodes/A2001`,headers:auth(f.manager.token) });
        expect(detail.statusCode).toBe(200);
        challenge = detail.json().content.firstAnswerChallenge;
        expect(typeof challenge === 'string').toBe(true);
        const before = await writes(f);
        const failure = await http({ method:'POST',url:`${loggedOrigin}/api/v1/cases/${f.caseId}/messages`,
          headers:commandHeaders(f.manager.token,'a2001-w-log'),payload:{ mode:'DIALOGUE',content,firstAnswerChallenge:challenge } });
        expect(failure.statusCode).toBe(500);
        expect(failure.json()).toEqual({ code:'INTERNAL_ERROR',message:'An internal error occurred' });
        expect(await writes(f)).toEqual(before);
      } finally { await loggedApp.close(); }
      expect(logs.length > 0).toBe(true);
      const captured = logs.join('');
      expect(captured.includes(f.manager.token) || captured.includes(challenge) || captured.includes('private answer sentinel')).toBe(false);
    });
  });

  it.each([
    ['FURTHER_ASSESSMENT', '愿意做进一步评估', '01004'],
    ['OTHER_CONTENT', '希望了解一些其他内容', 'MAIN'],
    ['CONTINUE_DIGITAL_USE', '坚持认为孩子使用手机有问题', 'A2003'],
  ])('serves and accepts the A2002 choice %s after ordinary triage', async (choice, label, next) => {
    const f = await fixture(`read-a2002-${choice}`);
    const scene = await triage(f, false, 'B', 'A');
    expectCurrent(scene, 'A2002');
    const detail = await app.inject({
      method: 'GET', url: `/api/v1/cases/${f.caseId}/scene/nodes/A2002`,
      headers: auth(f.manager.token),
    });
    expect(detail.statusCode, detail.body).toBe(200);
    const content = detail.json().content;
    expect(content).toMatchObject({
      availability: 'AVAILABLE', authorityKind: 'PRODUCT_FROZEN', missing: [],
      question: { selection: 'SINGLE', submissionKind: 'CHOICE', minSelections: 1, maxSelections: 1 },
    });
    expect(content.question.options).toHaveLength(3);
    const option = content.question.options.find((item: { label: string }) => item.label === label);
    expect(option?.value).toBe(choice);
    const after = await respond(f, scene, 'A2002', { choice: option.value }, 'submit-read-choice');
    if (next === 'MAIN') {
      expect(after.routeReasonCode).toBe('USER_WANTS_OTHER_CONTENT');
      return;
    }
    expectCurrent(after, next);
    if (next === 'A2003') {
      const prompts = await app.inject({
        method: 'GET', url: `/api/v1/cases/${f.caseId}/scene/nodes/A2003`,
        headers: auth(f.manager.token),
      });
      expect(prompts.statusCode, prompts.body).toBe(200);
      const interview = prompts.json().content.interview;
      expect(interview.fields.map((field: { key: string }) => field.key)).toEqual([
        'expectedDuration', 'reason', 'priorMethods', 'observedEffect', 'difficulties',
      ]);
      expect(interview.unresolvedStates).toEqual(['UNKNOWN', 'NOT_COLLECTED', 'DECLINED', 'NOT_APPLICABLE']);
      const answers = Object.fromEntries(interview.fields.map((field: { key: string; kind: string; label: string }) => {
        if (field.kind === 'DURATION_MINUTES_PER_DAY') {
          return [field.key, { state: 'KNOWN', minutesPerDay: 60, certainty: 'ESTIMATE' }];
        }
        if (field.label === '效果') return [field.key, { state: 'KNOWN', text: '晚饭时放下了手机' }];
        return [field.key, { state: 'DECLINED' }];
      }));
      const recorded = await respond(f, after, 'A2003', answers, 'submit-five-read-fields');
      expectCurrent(recorded, 'A2004');
      const effect = await admin.query<{ id: string; content: string }>(
        `SELECT id, content FROM assertions
          WHERE case_id=$1 AND family_id=$2 AND source_person_id=$3 AND subject_person_id=$4
            AND content LIKE 'DUA:v1:a2003.observed_effect:%'`,
        [f.caseId, f.familyId, f.manager.personId, f.targetPersonId]
      );
      expect(effect.rows).toHaveLength(1);
      const savedEffect = effect.rows[0]!;
      expect(JSON.parse(savedEffect.content.slice('DUA:v1:a2003.observed_effect:'.length))).toEqual({
        state: 'KNOWN', text: '晚饭时放下了手机',
      });
      expect(recorded.nodes.find((node: { nodeCode: string }) => node.nodeCode === 'A2003')?.outputRefs)
        .toContainEqual(expect.objectContaining({
          type: 'RECORD_MARKER', markerCode: 'A200401',
          evidenceRefs: expect.arrayContaining([{ type: 'ASSERTION', id: savedEffect.id }]),
        }));
    }
  });

  it.each([
    ['GENERAL_ADVICE', 'A1000'],
    ['CONTINUE_DIGITAL_USE', 'A2003'],
    ['OTHER_CONTENT', 'MAIN'],
  ])('accepts the A2001 explicit intent %s from the read contract', async (intent, destination) => {
    const f = await fixture(`read-a2001-${intent}`);
    const scene = await triage(f, false, 'A', 'A');
    expectCurrent(scene, 'A2001');
    const detail = await app.inject({
      method: 'GET', url: `/api/v1/cases/${f.caseId}/scene/nodes/A2001`,
      headers: auth(f.manager.token),
    });
    expect(detail.statusCode, detail.body).toBe(200);
    const { question, explicitIntentSubmission, missing } = detail.json().content;
    expect(question.options.map((item: { value: string }) => item.value)).toEqual(['GENERAL_ADVICE']);
    expect(missing.map((item: { contentKind: string }) => item.contentKind)).toContain('CLARIFICATION_STATE_UNAVAILABLE');
    expect(explicitIntentSubmission).toEqual({
      when: 'USER_EXPLICITLY_STATES_INTENT', field: 'choice',
      acceptedValues: ['GENERAL_ADVICE', 'CONTINUE_DIGITAL_USE', 'OTHER_CONTENT'],
    });
    const value = explicitIntentSubmission.acceptedValues.find((item: string) => item === intent);
    const response = { [explicitIntentSubmission.field]: value };
    const after = await respond(f, scene, 'A2001', response, 'submit-clear-intent');
    if (destination === 'MAIN') expect(after.routeReasonCode).toBe('USER_WANTS_OTHER_CONTENT');
    else expectCurrent(after, destination);
  });

  it('keeps the A2001 fallback hidden when no validated intent decision or repeat release is supplied', async () => {
    // The suite disables model access. This fixture supplies no trusted intent
    // decision or repeat release, so these writes exercise raw capture only.
    const f = await fixture('a2001-raw-dialogue');
    const scene = await triage(f, false, 'A', 'A');
    expectCurrent(scene, 'A2001');

    const readNode = () => app.inject({
      method: 'GET', url: `/api/v1/cases/${f.caseId}/scene/nodes/A2001`,
      headers: auth(f.manager.token),
    });
    async function expectInitialInvitation() {
      const detail = await readNode();
      expect(detail.statusCode, detail.body).toBe(200);
      expect(detail.json().content.question.options.map((option: { value: string }) => option.value))
        .toEqual(['GENERAL_ADVICE']);
    }

    await expectInitialInvitation();
    for (const content of ['嗯，让我再想想', '我也说不清楚']) {
      const command = {
        method: 'POST' as const,
        url: `/api/v1/cases/${f.caseId}/messages`,
        headers: commandHeaders(f.manager.token),
        payload: { content },
      };
      const receipt = await app.inject(command);
      expect(receipt.statusCode, receipt.body).toBe(201);
      expect(receipt.json()).toMatchObject({
        id: expect.any(String), caseId: f.caseId, recordedAt: expect.any(String),
      });
      const replay = await app.inject(command);
      expect(replay.statusCode, replay.body).toBe(201);
      expect(replay.json()).toEqual(receipt.json());

      const stored = await admin.query(
        'SELECT id, content FROM dialogue_messages WHERE case_id = $1 AND content = $2',
        [f.caseId, content]
      );
      expect(stored.rows).toEqual([{ id: receipt.json().id, content }]);
      await expectInitialInvitation();
      await expectInitialInvitation();
    }
  });

  it('runs the full canonical Slice 12 production orchestration without LLM, RAG, or network route truth', async () => {
    visitedNodes.clear();
    networkRouteTruthCalls = 0;

    // Clean low-impact triage -> A2001 -> A1000 -> MAIN.
    let f = await fixture('a2001');
    let scene = await triage(f, false, 'A', 'A');
    expectCurrent(scene, 'A2001');
    const entry = await app.inject({
      method: 'GET', url: `/api/v1/cases/${f.caseId}/scene/nodes/A2001`,
      headers: auth(f.manager.token),
    });
    expect(entry.statusCode, entry.body).toBe(200);
    const invitation = entry.json().content;
    expect(invitation).toMatchObject({
      availability: 'AVAILABLE', authorityKind: 'PRODUCT_FROZEN',
      provenance: { sourceBlob: '139cbe39153fcc5303b46a9d0f2b77e37a547030', sectionHeading: '原始需求正文镜像 / A2001' },
      question: { text: '您想了解更多数字使用建议吗？', selection: 'SINGLE', submissionKind: 'CHOICE' },
      missing: [{ contentKind: 'CLARIFICATION_STATE_UNAVAILABLE' }],
    });
    for (const basis of ['用途', '时长', '功能影响', '睡眠', '情绪', '家庭关系', '冲突', '暂未发现', '仍然可以返回']) {
      expect(invitation.body).toContain(basis);
    }
    expect(invitation.question.options).toEqual([{ value: 'GENERAL_ADVICE', label: '愿意去获得更多建议' }]);
    scene = await respond(f, scene, 'A2001', { choice: invitation.question.options[0].value }, 'a2001-general');
    expectCurrent(scene, 'A1000');
    scene = await respond(f, scene, 'A1000', { action: 'RETURN_MAIN' }, 'a1000-return');
    expect(scene.routeReasonCode).toBe('RETURN_MAIN');

    // Other-needs positive triage -> A2002 -> consent -> truthful unavailable 01000.
    f = await fixture('a2002');
    scene = await triage(f, false, 'B', 'A');
    expectCurrent(scene, 'A2002');
    scene = await respond(
      f,
      scene,
      'A2002',
      { choice: 'FURTHER_ASSESSMENT' },
      'a2002-further'
    );
    expectCurrent(scene, '01004');
    scene = await respond(
      f,
      scene,
      '01004',
      { decision: 'GRANTED', confirmationStatementHash: 'a'.repeat(64) },
      '01004-grant'
    );
    expectCurrent(scene, '01000');
    scene = await respond(
      f,
      scene,
      '01000',
      { category: 'EMOTION' },
      '01000-unavailable'
    );
    expectCurrent(scene, '01000');
    expect(scene.currentNode.branchReasonCodes).toContain('APPROVED_INSTRUMENT_UNAVAILABLE');
    const boundary = scene.artifacts.find(
      (artifact: any) => artifact.type === 'SUPPLEMENTAL_ASSESSMENT_BOUNDARY'
    );
    expect(boundary?.data).toMatchObject({
      status: 'APPROVED_INSTRUMENT_UNAVAILABLE',
      approvedInstrument: null,
      questionnaire: null,
      scoring: null,
      cutoff: null,
      diagnosis: null,
      generated: false,
    });

    // 01002F priority exit.
    f = await fixture('01002f');
    scene = await triage(f, false, 'F');
    expectCurrent(scene, '01005');
    scene = await respond(f, scene, '01005', { action: 'EXIT' }, '01005-exit');
    expect(scene.routeReasonCode).toBe('PRIORITY_EMOTION_EXIT');

    // 01003F priority exit.
    f = await fixture('01003f');
    scene = await triage(f, false, 'A', 'F');
    expectCurrent(scene, '01006');
    scene = await respond(f, scene, '01006', { action: 'EXIT' }, '01006-exit');
    expect(scene.routeReasonCode).toBe('PRIORITY_CONFLICT_EXIT');

    // Positive direct impact -> Problem Formulation PRESENT -> CONFIRM -> GOALS,
    // while the still-incomplete A2003-A2010 flow remains valid. A2010 then
    // materializes the two authoritative parallel main-lane entries.
    f = await fixture('happy');
    scene = await enterA2004(f);
    const a2003 = scene.nodes.find((node: any) => node.nodeCode === 'A2003');
    expect(a2003.outputRefs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'RECORD_MARKER', markerCode: 'A200401' }),
      ])
    );
    scene = await respond(f, scene, 'A2004', { decision: 'YES' }, 'a2004-yes');
    expectCurrent(scene, 'A2005');
    scene = await respond(f, scene, 'A2005', { decision: 'WILLING' }, 'a2005-willing');
    expectCurrent(scene, 'A2007');
    scene = await respond(
      f,
      scene,
      'A2007',
      { timeline: { reviewDate: '2026-12-01', cadence: 'weekly' } },
      'a2007'
    );
    expectCurrent(scene, 'A2010');
    scene = await respond(f, scene, 'A2010', { action: 'GENERATE_SUMMARY' }, 'a2010');
    expect(scene.downstream).toEqual({
      routeIntent: null,
      available: true,
      reasonCode: null,
    });
    expect(scene.activeNodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ nodeCode: 'A3000', status: 'AVAILABLE' }),
      expect.objectContaining({ nodeCode: 'A4001', status: 'AVAILABLE' }),
    ]));
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A3000')?.status)
      .toBe('AVAILABLE');
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A4001')?.status)
      .toBe('AVAILABLE');
    expect(scene.artifacts.some((artifact: any) => artifact.type === 'SOLUTION_SUMMARY')).toBe(true);

    // Alternative branch: A2004 no -> A2006 willing -> A2005 unwilling
    // -> A2008 agree -> A2007. This mechanically exercises A2006 and A2008
    // with the A200401 marker propagated through real Scene refs.
    f = await fixture('a2006-a2008');
    scene = await enterA2004(f);
    scene = await respond(f, scene, 'A2004', { decision: 'NO' }, 'a2004-no');
    expectCurrent(scene, 'A2006');
    scene = await respond(f, scene, 'A2006', { decision: 'WILLING' }, 'a2006-willing');
    expectCurrent(scene, 'A2005');
    scene = await respond(f, scene, 'A2005', { decision: 'UNWILLING' }, 'a2005-unwilling');
    expectCurrent(scene, 'A2008');
    scene = await respond(f, scene, 'A2008', { decision: 'AGREE' }, 'a2008-agree');
    expectCurrent(scene, 'A2007');

    // Alternative branch: A2004 no -> A2006 unwilling -> A2009 -> 01004.
    f = await fixture('a2009');
    scene = await enterA2004(f);
    scene = await respond(f, scene, 'A2004', { decision: 'NO' }, 'a2004-no-a2009');
    expectCurrent(scene, 'A2006');
    scene = await respond(
      f,
      scene,
      'A2006',
      { decision: 'UNWILLING' },
      'a2006-unwilling'
    );
    expectCurrent(scene, 'A2009');
    scene = await respond(f, scene, 'A2009', { decision: 'AGREE' }, 'a2009-agree');
    expectCurrent(scene, '01004');

    const intendedSlice12Subgraph = [
      'A1001',
      '01002',
      '01003',
      'A2001',
      'A1000',
      'A2002',
      '01004',
      '01000',
      '01005',
      '01006',
      'A2003',
      'A2004',
      'A2005',
      'A2006',
      'A2007',
      'A2008',
      'A2009',
      'A2010',
    ];
    for (const nodeCode of intendedSlice12Subgraph) {
      expect(visitedNodes, `canonical fixture did not visit ${nodeCode}`).toContain(nodeCode);
    }
    expect(visitedNodes).toContain('A3000');
    expect(networkRouteTruthCalls).toBe(0);
  });

  it('keeps a non-time A2007 response open and produces a readable plan after correction', async () => {
    const f = await fixture('timeline-meaningful-input');
    let scene = await enterA2004(f);
    scene = await respond(f, scene, 'A2004', { decision: 'YES' }, 'timeline-a2004');
    scene = await respond(f, scene, 'A2005', { decision: 'WILLING' }, 'timeline-a2005');

    scene = await respond(f, scene, 'A2007', {
      timeline: { undecided: false },
    }, 'timeline-undecided');
    expect(scene.currentNode).toMatchObject({
      nodeCode: 'A2007',
      status: 'IN_PROGRESS',
      branchReasonCodes: ['A2007_TIMELINE_REQUIRED'],
    });
    expect(scene.nodes.some((node: any) =>
      ['A2010', 'A3000', 'A4001'].includes(node.nodeCode)
    )).toBe(false);
    expect(scene.artifacts).toHaveLength(0);

    scene = await respond(f, scene, 'A2007', {
      timeline: { allianceCommunicationDays: 6, reviewDate: '2026-12-01', cadence: 'weekly' },
    }, 'timeline-corrected');
    scene = await respond(f, scene, 'A2010', { action: 'GENERATE_SUMMARY' }, 'timeline-summary');
    const summary = scene.artifacts.find((artifact: any) => artifact.type === 'SOLUTION_SUMMARY');
    expect(summary.data.document).toMatchObject({
      title: '手机使用方案总结',
      timing: [
        { label: '与家庭成员沟通', time: '6 天' },
        { label: '回顾日期', time: '2026-12-01' },
        { label: '回顾频率', time: '每周' },
      ],
      nextSteps: [{ nodeCode: 'A3000' }, { nodeCode: 'A4001' }],
      reminderNote: expect.stringContaining('尚未安排提醒'),
    });
    expect(scene.activeNodes.map((node: any) => node.nodeCode)).toEqual(
      expect.arrayContaining(['A3000', 'A4001'])
    );
  });

  it.each(['AVAILABLE', 'COMPLETED'])(
    'repairs a historical invalid timeline from an %s A2010 projection',
    async (legacyStatus) => {
      const f = await fixture('timeline-legacy-invalid-' + legacyStatus.toLowerCase());
      let scene = await enterA2004(f);
      scene = await respond(f, scene, 'A2004', { decision: 'YES' }, 'legacy-a2004');
      scene = await respond(f, scene, 'A2005', { decision: 'WILLING' }, 'legacy-a2005');
      const legacyTimelineRevision = scene.currentNode.revision + 1;

      // Represent a timeline and route recorded by the first V1 implementation.
      const { legacyId, legacySummaryId } = await withRlsTransaction(appPool, {
        familyId: f.familyId,
        accountId: f.manager.accountId,
        personId: f.manager.personId,
        purpose: 'FAMILY_MANAGEMENT',
      }, async (tx) => {
        const legacy = await tx.query<{ id: string }>(
          `INSERT INTO scene_artifacts
             (family_id,case_id,scene_package_version,artifact_type,schema_version,source_node_code,
              data,owner_person_id,visibility,source_refs,revision)
           VALUES ($1,$2,'v1','TIMELINE','v1','A2007',
                   '{"timeline":{"undecided":false}}'::jsonb,$3,'FAMILY_AUTHORIZED','[]'::jsonb,1)
           RETURNING id`,
          [f.familyId, f.caseId, f.manager.personId]
        );
        const legacyId = legacy.rows[0]!.id;
        const oldRefs = JSON.stringify([{ type: 'SCENE_ARTIFACT', id: legacyId }]);
        await tx.query(
          `UPDATE scene_node_states SET status='COMPLETED',completed_at=now(),
             revision=revision+1,branch_reason_codes=ARRAY['TIMELINE_SET'],output_refs=$2
           WHERE case_id=$1 AND node_code='A2007'`,
          [f.caseId, oldRefs]
        );
        let legacySummaryId: string | null = null;
        if (legacyStatus === 'COMPLETED') {
          const old = await tx.query<{ id: string }>(
            `INSERT INTO scene_artifacts
               (family_id,case_id,scene_package_version,artifact_type,schema_version,source_node_code,
                data,owner_person_id,visibility,source_refs,revision)
             VALUES ($1,$2,'v1','SOLUTION_SUMMARY','v1','A2010',
                     $3::jsonb,$4,'FAMILY_AUTHORIZED',$5,1)
             RETURNING id`,
            [f.familyId, f.caseId, JSON.stringify({
              derivedFromTimelineArtifactId: legacyId,
              timeline: { timeline: { undecided: false } },
            }), f.manager.personId, oldRefs]
          );
          legacySummaryId = old.rows[0]!.id;
        }
        await tx.query(
          `INSERT INTO scene_node_states
             (family_id,case_id,scene_package_version,node_code,source_node_code,
              status,branch_reason_codes,input_refs,output_refs,completed_at,revision)
           VALUES ($1,$2,'v1','A2010','A 2010',$3,ARRAY['TIMELINE_SET'],$4,$5,
                   CASE WHEN $3::scene_node_status='COMPLETED' THEN now() END,1)`,
          [
            f.familyId, f.caseId, legacyStatus, oldRefs,
            JSON.stringify(legacySummaryId ? [{ type: 'SCENE_ARTIFACT', id: legacySummaryId }] : []),
          ]
        );
        if (legacySummaryId) {
          await tx.query(
            `INSERT INTO scene_node_states
               (family_id,case_id,scene_package_version,node_code,source_node_code,
                status,branch_reason_codes,completed_at,revision)
             VALUES
               ($1,$2,'v1','A3000','A3000','COMPLETED',ARRAY['FAMILY_ALLIANCE_SELF_ASSESSMENT_COMPLETE'],now(),1),
               ($1,$2,'v1','A4001','A4001','BLOCKED',ARRAY['LEGACY_CONTRACT_BLOCKED'],now(),1)`,
            [f.familyId, f.caseId]
          );
        }
        return { legacyId, legacySummaryId };
      });
      const reads = await app.inject({
        method: 'GET',
        url: `/api/v1/cases/${f.caseId}/scene`,
        headers: auth(f.manager.token),
      });
      expect(reads.statusCode, reads.body).toBe(200);
      const refreshed = reads.json();
      const historySummaryNode = refreshed.nodes.find((node: any) => node.nodeCode === 'A2010');
      const stopped = await app.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/scene/nodes/A2010/responses`,
        headers: commandHeaders(f.manager.token, `legacy-stop-${crypto.randomUUID()}`),
        payload: {
          targetPersonId: f.targetPersonId,
          expectedCaseVersion: refreshed.caseVersion,
          expectedNodeRevision: historySummaryNode.revision,
          response: { action: 'GENERATE_SUMMARY' },
        },
      });
      expect(stopped.statusCode, stopped.body).toBe(200);
      scene = stopped.json();
      expect(scene.currentNode).toMatchObject({
        nodeCode: 'A2007',
        status: 'IN_PROGRESS',
        branchReasonCodes: ['A2007_TIMELINE_REQUIRED'],
      });
      expect(scene.artifacts.map((artifact: any) => artifact.id)).toEqual(
        legacySummaryId ? [legacyId, legacySummaryId] : [legacyId]
      );
      expect(scene.activeNodes.some((node: any) => ['A3000', 'A4001'].includes(node.nodeCode))).toBe(false);

      const correctTimelineAt = (expectedNodeRevision: number) => app.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/scene/nodes/A2007/responses`,
        headers: commandHeaders(f.manager.token, `legacy-repair-${crypto.randomUUID()}`),
        payload: {
          targetPersonId: f.targetPersonId,
          expectedCaseVersion: scene.caseVersion,
          expectedNodeRevision,
          response: { timeline: { reviewDate: '2026-12-02' } },
        },
      });
      const oldRevision = await correctTimelineAt(legacyTimelineRevision);
      expect(oldRevision.statusCode, oldRevision.body).toBe(409);
      expect(oldRevision.json().code).toBe('STALE_NODE_REVISION');
      const attempts = await Promise.all([
        correctTimelineAt(scene.currentNode.revision),
        correctTimelineAt(scene.currentNode.revision),
      ]);
      expect(attempts.map((result) => result.statusCode).sort()).toEqual([200, 409]);
      scene = attempts.find((result) => result.statusCode === 200)!.json();
      const currentTimeline = scene.artifacts.find(
        (artifact: any) => artifact.type === 'TIMELINE' && artifact.revision === 2
      );
      expect(scene.currentNode.inputRefs).toEqual([{ type: 'SCENE_ARTIFACT', id: currentTimeline.id }]);
      scene = await respond(f, scene, 'A2010', { action: 'GENERATE_SUMMARY' }, 'legacy-summary');
      const summary = scene.artifacts.find((artifact: any) =>
        artifact.type === 'SOLUTION_SUMMARY' && artifact.revision === (legacySummaryId ? 2 : 1)
      );
      expect(summary.data.derivedFromTimelineArtifactId).toBe(currentTimeline.id);
      expect(summary.data.document.timing).toEqual([{ label: '回顾日期', time: '2026-12-02' }]);
      if (legacySummaryId) {
        expect(scene.nodes.find((node: any) => node.nodeCode === 'A3000')).toMatchObject({
          status: 'COMPLETED', revision: 1,
        });
        expect(scene.nodes.find((node: any) => node.nodeCode === 'A4001')).toMatchObject({
          status: 'BLOCKED', revision: 1,
        });
      }
      const sources = await admin.query(
        'SELECT source_refs, supersedes_id FROM scene_artifacts WHERE id=$1 OR id=$2 ORDER BY artifact_type DESC',
        [currentTimeline.id, summary.id]
      );
      expect(sources.rows).toEqual([
        expect.objectContaining({ supersedes_id: legacyId }),
        { supersedes_id: legacySummaryId, source_refs: [{ type: 'SCENE_ARTIFACT', id: currentTimeline.id }] },
      ]);
    }
  );

  it('gives an unsure parent communication guidance and preserves the final fallback as uncertainty', async () => {
    const f = await fixture('a2004-uncertain');
    let scene = await enterA2004(f);
    scene = await respond(f, scene, 'A2004', { decision: 'UNKNOWN' }, 'a2004-unsure');
    expect(scene.currentNode).toMatchObject({
      nodeCode: 'A2004',
      status: 'IN_PROGRESS',
      branchReasonCodes: ['A2004_DISCUSS_WITH_CHILD'],
    });
    const priorAnswer = scene.currentNode.outputRefs[0].id;

    scene = await respond(f, scene, 'A2004', { decision: 'UNDETERMINED' }, 'a2004-still-unsure');
    expectCurrent(scene, 'A2006');
    const completed = scene.nodes.find((node: any) => node.nodeCode === 'A2004');
    const stored = await admin.query(
      'SELECT content, supersedes_id FROM assertions WHERE id=$1',
      [completed.outputRefs[0].id]
    );
    expect(stored.rows[0]).toEqual({
      content: 'DUA:v1:a2004.collaborative_duration:{"decision":"UNDETERMINED"}',
      supersedes_id: priorAnswer,
    });
  });

  it.each(['ASKED_WHY', 'TRIED_BEFORE_NOT_WORKED', 'NO'])(
    'routes the A2004 response %s through A2006',
    async (decision) => {
      const f = await fixture('a2004-' + decision.toLowerCase());
      const scene = await enterA2004(f);
      expectCurrent(await respond(f, scene, 'A2004', { decision }, 'a2004-no-like'), 'A2006');
    }
  );

  it('guides A2005 questions and accepts a later willingness decision', async () => {
    const f = await fixture('a2005-questions');
    let scene = await enterA2004(f);
    scene = await respond(f, scene, 'A2004', { decision: 'YES' }, 'a2004-a2005-help');
    scene = await respond(f, scene, 'A2005', { decision: 'QUESTIONS' }, 'a2005-help');
    expect(scene.currentNode).toMatchObject({
      nodeCode: 'A2005',
      status: 'IN_PROGRESS',
      branchReasonCodes: ['A2005_LEARN_DURING_PRACTICE'],
    });
    expectCurrent(await respond(f, scene, 'A2005', { decision: 'WILLING' }, 'a2005-try'), 'A2007');
  });

  it.each(['UNDETERMINED', 'TRIED_BEFORE_NOT_WORKED', 'UNWILLING'])(
    'routes the A2005 response %s through A2008',
    async (decision) => {
      const f = await fixture('a2005-' + decision.toLowerCase());
      let scene = await enterA2004(f);
      scene = await respond(f, scene, 'A2004', { decision: 'YES' }, 'a2004-a2005-fallback');
      expectCurrent(await respond(f, scene, 'A2005', { decision }, 'a2005-no-like'), 'A2008');
    }
  );

  it.each([
    ['A2004', 'UNKNOWN', 'A2004_DISCUSS_WITH_CHILD', '先问问孩子希望怎么安排'],
    ['A2004', 'DECLINED', 'ASSESSMENT_RESPONSE_DECLINED', '已记录这次暂不回答'],
    ['A2005', 'UNKNOWN', 'A2005_LEARN_DURING_PRACTICE', '过程中再了解'],
    ['A2005', 'DECLINED', 'ASSESSMENT_RESPONSE_DECLINED', '已记录这次暂不回答'],
  ] as const)(
    'R07 guidance: ordinary %s %s response persists the hold and returns matching node content',
    async (nodeCode, decision, reason, guidance) => {
      const f = await fixture('guidance-' + nodeCode.toLowerCase() + '-' + decision.toLowerCase());
      let scene = await enterA2004(f);
      if (nodeCode === 'A2005') {
        scene = await respond(f, scene, 'A2004', { decision: 'YES' }, 'guidance-enter-a2005');
      }
      scene = await respond(f, scene, nodeCode, { decision }, 'guidance-hold');
      expect(scene.currentNode).toMatchObject({
        nodeCode,
        status: 'IN_PROGRESS',
        branchReasonCodes: [reason],
      });

      const persisted = await admin.query(
        `SELECT status, branch_reason_codes, completed_at
           FROM scene_node_states
          WHERE family_id=$1 AND case_id=$2 AND node_code=$3`,
        [f.familyId, f.caseId, nodeCode]
      );
      expect(persisted.rows).toEqual([{
        status: 'IN_PROGRESS',
        branch_reason_codes: [reason],
        completed_at: null,
      }]);

      const read = await app.inject({
        method: 'GET',
        url: `/api/v1/cases/${f.caseId}/scene/nodes/${nodeCode}`,
        headers: auth(f.manager.token),
      });
      expect(read.statusCode, read.body).toBe(200);
      expect(read.json().node).toMatchObject({
        nodeCode,
        revision: scene.currentNode.revision,
        status: 'IN_PROGRESS',
        branchReasonCodes: [reason],
      });
      expect(read.json().content).toMatchObject({
        nodeCode,
        availability: 'AVAILABLE',
        authorityKind: 'PRODUCT_FROZEN',
        body: expect.stringContaining(guidance),
        missing: [],
      });
    }
  );

  it('proves A200401 is marker-only across GET, POST, and A2003 recording', async () => {
    const f = await fixture('a200401');
    let scene = await triage(f, true, 'A', 'A');
    expectCurrent(scene, 'A2003');

    const getMarker = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}/scene/nodes/A200401`,
      headers: auth(f.manager.token),
    });
    expect(getMarker.statusCode, getMarker.body).toBe(404);
    expect(getMarker.json().code).toBe('SCENE_NODE_NOT_FOUND');

    const postMarker = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/scene/nodes/A200401/responses`,
      headers: {
        ...auth(f.manager.token),
        'idempotency-key': `du-canonical-a200401-post-${crypto.randomUUID()}`,
      },
      payload: {
        targetPersonId: f.targetPersonId,
        expectedCaseVersion: scene.caseVersion,
        expectedNodeRevision: scene.currentNode.revision,
        response: { decision: 'WILLING' },
      },
    });
    expect(postMarker.statusCode, postMarker.body).toBe(404);
    expect(postMarker.json().code).toBe('SCENE_NODE_NOT_FOUND');

    scene = await respond(f, scene, 'A2003', a2003Response(), 'a200401-record');
    expectCurrent(scene, 'A2004');
    const completedA2003 = scene.nodes.find((node: any) => node.nodeCode === 'A2003');
    const marker = completedA2003.outputRefs.find(
      (ref: any) => ref.type === 'RECORD_MARKER' && ref.markerCode === 'A200401'
    );
    expect(marker).toMatchObject({
      type: 'RECORD_MARKER',
      markerCode: 'A200401',
    });
    expect(marker.evidenceRefs).toHaveLength(5);

    const persistedNode = await admin.query(
      `SELECT count(*)::int AS n
         FROM scene_node_states
        WHERE case_id=$1 AND node_code='A200401'`,
      [f.caseId]
    );
    expect(persistedNode.rows[0].n).toBe(0);
    expect(networkRouteTruthCalls).toBe(0);
  });

  it.each([
    ['A2008', 'AGREE', 'FAMILY_ALLIANCE_AGREED', 'A2007'],
    ['A2008', 'DISAGREE', 'FAMILY_ALLIANCE_DECLINED', null],
    ['A2009', 'AGREE', 'RELATIONSHIP_ASSESSMENT_AGREED', '01004'],
    ['A2009', 'DISAGREE', 'RELATIONSHIP_ASSESSMENT_DECLINED', null],
  ] as const)('reads %s guidance before routing %s', async (nodeCode, decision, reason, next) => {
    const f = await fixture(`guidance-${nodeCode.toLowerCase()}-${decision.toLowerCase()}`);
    let scene = await enterA2004(f);
    const isAllianceExplanation = nodeCode === 'A2008';
    scene = await respond(f, scene, 'A2004', {
      decision: isAllianceExplanation ? 'YES' : 'NO',
    }, 'guidance-a2004');
    scene = await respond(f, scene, isAllianceExplanation ? 'A2005' : 'A2006', {
      decision: 'UNWILLING',
    }, 'guidance-predecessor');
    expectCurrent(scene, nodeCode);
    if (isAllianceExplanation) {
      expect(scene.currentNode.inputRefs).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'RECORD_MARKER', markerCode: 'A200401' }),
      ]));
    }

    const read = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}/scene/nodes/${nodeCode}`,
      headers: auth(f.manager.token),
    });
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json().node.revision).toBe(scene.currentNode.revision);
    const content = read.json().content;
    expect(content).toMatchObject({
      availability: 'AVAILABLE',
      authorityKind: 'PRODUCT_FROZEN',
      provenance: {
        authorityDocument: 'Docs/V1产品需求.md',
        sectionHeading: isAllianceExplanation ? '## 原始需求正文镜像' : '## 亲子关系潜在问题',
      },
      question: null,
      missing: [],
    });
    if (isAllianceExplanation) {
      expect(content.body).toContain('Transitions are difficult.');
      expect(content.body).toContain('支持');
      expect(content.body).toContain('愿意继续');
    } else {
      expect(content.body).toContain('可能');
      expect(content.body).toContain('愿意');
      expect(content.body).toContain('亲子关系评估');
      expect(content.body).not.toContain('Transitions are difficult.');
    }

    scene = await respond(f, scene, nodeCode, { decision }, 'guidance-decision');
    const route = await admin.query(
      `SELECT metadata->>'nextNodeCode' AS next,
              metadata->>'terminalCode' AS terminal,
              metadata->>'routeReasonCode' AS reason
         FROM case_events
        WHERE case_id=$1 AND event_type='CASE_DIGITAL_USE_NODE_COMPLETED'
          AND metadata->>'nodeCode'=$2`,
      [f.caseId, nodeCode]
    );
    expect(route.rows).toEqual([{ next, terminal: next === null ? 'MAIN' : null, reason }]);
    if (next === null) {
      expect(scene.activeNodes).toHaveLength(0);
      expect(scene.nodes.some((node: any) => ['A2007', '01004'].includes(node.nodeCode))).toBe(false);
    } else {
      expectCurrent(scene, next);
      expect(scene.currentNode.status).toBe('AVAILABLE');
    }
  });

  async function finishA2010ForGoal(f: Fixture) {
    let scene = await enterA2004ForGoal(f);
    scene = await respond(f, scene, 'A2004', { decision: 'YES' }, 'goal-a2004');
    scene = await respond(f, scene, 'A2005', { decision: 'WILLING' }, 'goal-a2005');
    scene = await respond(
      f,
      scene,
      'A2007',
      { timeline: { reviewDate: '2026-12-01', cadence: 'weekly' } },
      'goal-a2007'
    );
    scene = await respond(
      f,
      scene,
      'A2010',
      { action: 'GENERATE_SUMMARY' },
      'goal-a2010'
    );
    expect(scene.nodes.find((n: any) => n.nodeCode === 'A2010')?.status).toBe('COMPLETED');
    return scene;
  }

  async function currentGoalFormulation(f: Fixture) {
    const current = await app.inject({
      method: 'GET',
      url: '/api/v1/cases/' + f.caseId + '/problem-formulations/current',
      headers: auth(f.manager.token),
    });
    expect(current.statusCode, current.body).toBe(200);
    expect(current.json().current?.status).toBe('CONFIRMED');
    return current.json().current;
  }

  function goalSavePayload(formulation: any) {
    const baseline =
      formulation.evidenceRefs?.[0] ??
      formulation.primaryProblem?.evidenceRefs?.[0];
    expect(baseline).toBeTruthy();
    expect(formulation.dependencyRefs?.length).toBeGreaterThan(0);
    return {
      operation: 'SAVE',
      clarification: {"statementVersion":"PERSONAL_GOAL_V2","intent":"OBSERVABLE_CHANGE","observableChange":"Reduce disruptive evening device use while preserving required study contact.","reduction":"NO","protections":{"sleep":{"kind":"PROVIDED","index":1,"condition":"Usual bedtime stays unchanged.","caregiverAction":"I stop my own prompt before bedtime.","observation":"Record usual bedtime."},"necessaryLearningOrContact":{"kind":"PROVIDED","index":2,"condition":"Necessary learning and family contact stay available.","caregiverAction":"I keep essential access available.","observation":"Check whether an essential contact or task was missed."},"familyConflict":{"kind":"PROVIDED","index":3,"condition":"Pause discussion when disagreement escalates.","caregiverAction":"I pause my own discussion when conflict increases.","observation":"Record whether we stopped the discussion as agreed."}}} as const,
      problemFormulationId: formulation.id,
      problemFormulationVersion: formulation.version,
      baselineRefs: [baseline],
      targetDescription:
        'Reduce disruptive evening device use while preserving required study contact.',
      observationMethod:
        'Track bedtime, conflict intensity, and required-study access.',
      observationWindow: '14 days',
      protectiveConditions: [
        'Preserve schoolwork and necessary family contact.', 'Usual bedtime stays unchanged.', 'Necessary learning and family contact stay available.', 'Pause discussion when disagreement escalates.'],
      parentActions: [
        'Use one agreed transition prompt and avoid escalating conflict.',
      ],
      reviewPoint: 'Review after 14 days.',
      dependencyRefs: formulation.dependencyRefs,
      participantResponsibilities: [],
    };
  }

  // The source is prospective and first-only. Replays and successors use the same
  // original receipt, not another message or a source invented after SAVE.
  const goalObservations = new WeakMap<Fixture, Awaited<ReturnType<typeof recordGoalFixtureObservation>>>();
  async function ownGoalObservation(f: Fixture, caseVersion: number, formulation: any) {
    const existing = goalObservations.get(f);
    if (existing) return existing;
    const observation = await recordGoalFixtureObservation(app, {
      token: f.manager.token, caseId: f.caseId, caseVersion, formulationId: formulation.id, formulationVersion: formulation.version,
    });
    goalObservations.set(f, observation);
    return observation;
  }

  async function carryGoalObservation(f: Fixture, goalId: string, goalVersion: number) {
    const view = await app.inject({ url: `/api/v1/cases/${f.caseId}/goals/current?observationForGoalId=${goalId}&observationForGoalVersion=${goalVersion}&observationKind=ADOPTED`, headers: auth(f.manager.token) });
    expect(view.statusCode, view.body).toBe(200);
    const proof = view.json().ownCurrentObservation.proof;
    expect(proof.selectionToken).toEqual(expect.any(String));
    return { action: 'CARRY_ADOPTED' as const, goalId, goalVersion, expectedSelectionToken: proof.selectionToken };
  }

  async function saveGoalFor(
    f: Fixture,
    caseVersion: number,
    formulation: any,
    key: string,
    extra: Record<string, unknown> = {}
  ) {
    const observation = await ownGoalObservation(f, caseVersion, formulation);
    const payload = withGoalFixtureObservation({ ...goalSavePayload(formulation), ...extra }, observation);
    return postGoalSave(f, caseVersion, key, payload);
  }

  // These draft-only negative transport/business cases never attempt formal
  // confirmation. They must still exercise their original V2 payload unchanged.
  function saveDraftOnlyFor(
    f: Fixture,
    caseVersion: number,
    formulation: any,
    key: string,
    extra: Record<string, unknown> = {}
  ) {
    return postGoalSave(f, caseVersion, key, { ...goalSavePayload(formulation), ...extra });
  }

  function postGoalSave(f: Fixture, caseVersion: number, key: string, payload: Record<string, unknown>) {
    return app.inject({
      method: 'POST',
      url: '/api/v1/cases/' + f.caseId + '/goals',
      headers: {
        ...auth(f.manager.token),
        'idempotency-key': key,
        'if-match': '"case-v' + caseVersion + '"',
      },
      payload,
    });
  }

  async function confirmGoalFor(
    f: Fixture,
    caseVersion: number,
    goalId: string,
    goalVersion: number,
    key: string,
    extra: Record<string, unknown> = {}
  ) {
    return app.inject({
      method: 'POST',
      url: '/api/v1/cases/' + f.caseId + '/goals',
      headers: {
        ...auth(f.manager.token),
        'idempotency-key': key,
        'if-match': '"case-v' + caseVersion + '"',
      },
      payload: {
        operation: 'CONFIRM',
        goalId,
        goalVersion,
        ...extra,
      },
    });
  }

  it.each([
    ['POLICY', { type: 'POLICY', key: 'policy', version: 'v1' }],
    ['CONTENT_VERSION', { type: 'CONTENT_VERSION', key: 'content', version: 'v1' }],
  ] as const)(
    'rejects Goal SAVE with unsupported %s dependency at the transport boundary',
    async (type, dependency) => {
      const f = await fixture('goal-unsupported-' + type.toLowerCase());
      let scene = await triage(f, true, 'A', 'A');
      scene = await confirmCurrentFormulation(f, scene);
      const formulation = await currentGoalFormulation(f);
      const rejected = await saveDraftOnlyFor(
        f,
        scene.caseVersion,
        formulation,
        'goal-save-unsupported-' + type.toLowerCase() + '-' + crypto.randomUUID(),
        { dependencyRefs: [...formulation.dependencyRefs, dependency] }
      );
      expect(rejected.statusCode, rejected.body).toBe(422);
    }
  );

  it(
    'rejects Goal SAVE with invalid PACKAGE dependency key at the business boundary (#1)',
    async () => {
      // PACKAGE type is now valid at the transport boundary (Zod accepts it),
      // but the package key must match the case\'s actual A1001 package binding.
      // An unrecognised key is rejected at the service layer with 409.
      const f = await fixture('goal-unsupported-package');
      let scene = await triage(f, true, 'A', 'A');
      scene = await confirmCurrentFormulation(f, scene);
      const formulation = await currentGoalFormulation(f);
      const dependency = { type: 'PACKAGE' as const, key: 'package', version: 'v1' };
      const rejected = await saveDraftOnlyFor(
        f,
        scene.caseVersion,
        formulation,
        'goal-save-unsupported-package-' + crypto.randomUUID(),
        { dependencyRefs: [...formulation.dependencyRefs, dependency] }
      );
      expect(rejected.statusCode, rejected.body).toBe(409);
      expect(rejected.json().code).toBe('CASE_PHASE_CONFLICT');
    }
  );

  it('fails closed when the Goal contract does not cover the current Problem Formulation dependency', async () => {
    const f = await fixture('goal-pf-unsupported');
    let scene = await triage(f, true, 'A', 'A');
    scene = await confirmCurrentFormulation(f, scene);
    const formulation = await currentGoalFormulation(f);
    expect(
      formulation.dependencyRefs.some(
        (dependency: any) => dependency.type === 'PACKAGE'
      )
    ).toBe(true);

    // Finding #1: PACKAGE is now a supported Goal dependency, so the only
    // remaining fail-closed case is a Goal contract that does not cover the
    // current Problem Formulation. A submission that silently drops the
    // formulation's PACKAGE dependency must still be rejected.
    const rejected = await saveDraftOnlyFor(
      f,
      scene.caseVersion,
      formulation,
      'goal-save-pf-unsupported-' + crypto.randomUUID(),
      {
        dependencyRefs: formulation.dependencyRefs.filter(
          (dependency: any) => dependency.type !== 'PACKAGE'
        ),
      }
    );
    expect(rejected.statusCode, rejected.body).toBe(422);
    expect(rejected.json().code).toBe('VALIDATION_ERROR');

    const persisted = await admin.query(
      'SELECT count(*)::int AS n FROM goals WHERE case_id=$1',
      [f.caseId]
    );
    expect(persisted.rows[0].n).toBe(0);

    const kase = await app.inject({
      method: 'GET',
      url: '/api/v1/cases/' + f.caseId,
      headers: auth(f.manager.token),
    });
    expect(kase.json().phase).toBe('GOALS');
  });

  it('does not use an active child’s private participation response as shared Goal evidence', async () => {
    const f = await fixture('goal-private-child-action');
    const scene = await finishA2010ForGoal(f);
    const formulation = await currentGoalFormulation(f);
    const invitation = await invite(app, f.manager.token, f.caseId, f.targetPersonId);
    expect(invitation.statusCode, invitation.body).toBe(201);
    const { inviteToken, participationId } = invitation.json();
    const harness = { app, admin };
    const binding = await startBinding(harness, {
      guardian: f.manager, familyId: f.familyId, targetPersonId: f.targetPersonId,
      invitationToken: inviteToken, participationId,
    }, `goal_private_child_action_${crypto.randomUUID()}`);
    const confirmedBinding = await confirmerDecision(harness, f.manager.token, binding.attemptId, {
      personId: f.targetPersonId, decision: 'AFFIRM',
    });
    expect(confirmedBinding.statusCode, confirmedBinding.body).toBe(200);
    const candidate = await candidateSession(harness, binding.contextToken);
    expect(candidate.statusCode, candidate.body).toBe(200);
    const token = candidate.json().sessionToken;
    const accepted = await acceptInvite(app, token, inviteToken);
    expect(accepted.statusCode, accepted.body).toBe(200);

    const responsibility = 'I will leave my phone outside my bedroom on school nights.';
    const privateResponse = await app.inject({
      method: 'POST',
      url: `/api/v1/participations/${participationId}/responses`,
      headers: commandHeaders(token, 'goal-private-action'),
      payload: { content: responsibility },
    });
    expect(privateResponse.statusCode, privateResponse.body).toBe(201);
    const { id } = privateResponse.json();
    const rejected = await saveDraftOnlyFor(f, scene.caseVersion, formulation, 'goal-private-action-reuse', {
      participantResponsibilities: [{
        personId: f.targetPersonId, responsibility,
        evidenceRefs: [{ type: 'DIALOGUE_MESSAGE', id }],
      }],
    });
    expect(rejected.statusCode, rejected.body).toBe(422);
    expect(rejected.body).not.toContain(responsibility);
    expect((await admin.query('SELECT id FROM goals WHERE case_id=$1',[f.caseId])).rows).toEqual([]);
  });

  it('requires the Goal author to cite their own exact action when taking responsibility', async () => {
    const f = await fixture('goal-self-responsibility');
    const scene = await finishA2010ForGoal(f);
    const formulation = await currentGoalFormulation(f);
    const invitation = await invite(app, f.manager.token, f.caseId, f.manager.personId);
    expect(invitation.statusCode, invitation.body).toBe(201);
    const participation = await acceptInvite(app, f.manager.token, invitation.json().inviteToken);
    expect(participation.statusCode, participation.body).toBe(200);

    const responsibility = 'I will switch off my own phone during the family dinner each weekday.';
    const submitSource = async (content: string) => {
      const message = await app.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/messages`,
        headers: commandHeaders(f.manager.token, 'goal-responsibility-source'),
        payload: { content },
      });
      expect(message.statusCode, message.body).toBe(201);
      return { type: 'DIALOGUE_MESSAGE', id: message.json().id };
    };
    const unrelated = await submitSource('We had breakfast at the usual time.');
    const responsibilityFor = (id: string) => [{
      personId: f.manager.personId,
      responsibility,
      evidenceRefs: [{ type: 'DIALOGUE_MESSAGE' as const, id }],
    }];
    const saveWith = (id: string) => saveGoalFor(
      f, scene.caseVersion, formulation, `goal-responsibility-${id}`, {
        participantResponsibilities: responsibilityFor(id),
      }
    );
    const rejected = await saveWith(unrelated.id);
    expect(rejected.statusCode, rejected.body).toBe(422);

    const asManager = {
      accountId: f.manager.accountId, personId: f.manager.personId,
      familyId: f.familyId, purpose: 'FAMILY_MANAGEMENT',
    };
    // Reproduce the historical permissive-row condition without manufacturing a
    // Goal or an adoption proof. First SAVE real, valid evidence for both the
    // observed outcome and the responsibility. Only the latter, unmarked test
    // message is then changed into an unrelated statement.
    const legacyAction = await submitSource(responsibility);
    const initial = await saveWith(legacyAction.id);
    expect(initial.statusCode, initial.body).toBe(201);
    const { goalId: originalId, goalVersion: originalVersion, caseVersion: originalCaseVersion } = initial.json();
    const currentObservationSelection = await carryGoalObservation(f, originalId, originalVersion);
    const changed = await admin.query(
      'UPDATE dialogue_messages SET content=$1 WHERE id=$2 AND case_id=$3 AND actor_account_id=$4 AND content=$5',
      ['We had breakfast at the usual time.', legacyAction.id, f.caseId, f.manager.accountId, responsibility]
    );
    expect(changed.rowCount).toBe(1);
    const legacyConfirm = await confirmGoalFor(f, originalCaseVersion, originalId, originalVersion, 'goal-legacy-action-confirm');
    expect(legacyConfirm.statusCode, legacyConfirm.body).toBe(422);
    await expect(withRlsTransaction(appPool, asManager, (tx) => tx.query(
      'SELECT app.confirm_goal_transition($1,$2,$3,$4,$5)',
      [f.caseId, originalCaseVersion, originalId, originalVersion, f.manager.personId]
    ))).rejects.toThrow('GOAL_CONFIRM_TRANSITION_PARTICIPANT_EVIDENCE_INVALID');
    const oldState = await admin.query(
      'SELECT c.phase,c.version,g.confirmation_state FROM cases c JOIN goals g ON g.case_id=c.id WHERE g.goal_id=$1 AND g.version=$2',
      [originalId, originalVersion]
    );
    expect(oldState.rows).toEqual([{
      phase: 'GOALS', version: originalCaseVersion, confirmation_state: 'UNCONFIRMED',
    }]);

    const action = await submitSource(responsibility);
    const saved = await saveGoalFor(f, originalCaseVersion, formulation, `goal-responsibility-${action.id}`, {
      participantResponsibilities: responsibilityFor(action.id), currentObservationSelection,
    });
    expect(saved.statusCode, saved.body).toBe(201);
    const { goalId, goalVersion, caseVersion } = saved.json();
    const readGoal = () => admin.query(
      `SELECT c.phase, g.confirmation_state, g.parent_actions, g.participant_responsibilities
         FROM goals g JOIN cases c ON c.id=g.case_id
        WHERE g.goal_id=$1 AND g.version=$2`,
      [goalId, goalVersion]
    );
    const savedContract = {
      parent_actions: goalSavePayload(formulation).parentActions,
      participant_responsibilities: responsibilityFor(action.id),
    };
    expect((await readGoal()).rows).toEqual([{
      phase: 'GOALS', confirmation_state: 'UNCONFIRMED', ...savedContract,
    }]);

    const confirmed = await confirmGoalFor(
      f, caseVersion, goalId, goalVersion, `goal-confirm-self-action-${goalId}`
    );
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    expect(confirmed.json().phase).toBe('PLANNING');
    expect((await readGoal()).rows).toEqual([{
      phase: 'PLANNING', confirmation_state: 'CONFIRMED', ...savedContract,
    }]);
  });

  it('continues the canonical flow through SAVE and atomic ConfirmGoal to PLANNING', async () => {
    const f = await fixture('goal-happy');
    const scene = await finishA2010ForGoal(f);
    const formulation = await currentGoalFormulation(f);

    // Finding #1 positive basis: the current CONFIRMED Problem Formulation still
    // carries the Digital Use package dependency, unmodified.
    expect(formulation.dependencyRefs).toEqual(
      expect.arrayContaining([
        { type: 'PACKAGE', key: 'DIGITAL_USE', version: 'v1' },
      ])
    );

    const strictSave = goalSavePayload(formulation);
    const { participantResponsibilities: _omitted, ...missingParticipantField } =
      strictSave;
    const strictRejected = await app.inject({
      method: 'POST',
      url: '/api/v1/cases/' + f.caseId + '/goals',
      headers: {
        ...auth(f.manager.token),
        'idempotency-key': 'goal-save-missing-participant-field-' + crypto.randomUUID(),
        'if-match': '"case-v' + scene.caseVersion + '"',
      },
      payload: missingParticipantField,
    });
    expect(strictRejected.statusCode, strictRejected.body).toBe(422);

    const saved = await saveGoalFor(
      f,
      scene.caseVersion,
      formulation,
      'goal-save-happy-' + crypto.randomUUID()
    );
    expect(saved.statusCode, saved.body).toBe(201);
    expect(saved.json()).toMatchObject({
      operation: 'SAVE',
      phase: 'GOALS',
      confirmationState: 'UNCONFIRMED',
    });
    const saveBody = saved.json();

    const savedRow = await admin.query(
      `SELECT saved_by_person_id,confirmation_state,
              confirmed_by_person_id,confirmed_at,dependency_refs
         FROM goals
        WHERE case_id=$1 AND goal_id=$2 AND version=$3`,
      [f.caseId, saveBody.goalId, saveBody.goalVersion]
    );
    expect(savedRow.rows[0]).toMatchObject({
      saved_by_person_id: f.manager.personId,
      confirmation_state: 'UNCONFIRMED',
      confirmed_by_person_id: null,
      confirmed_at: null,
    });

    // Finding #1: the PACKAGE dependency survives SAVE verbatim, so CONFIRM
    // below exercises the real package-binding gate rather than a stripped
    // formulation.
    expect(savedRow.rows[0]!.dependency_refs).toEqual(
      expect.arrayContaining([
        { type: 'PACKAGE', key: 'DIGITAL_USE', version: 'v1' },
      ])
    );

    const afterSave = await app.inject({
      method: 'GET',
      url: '/api/v1/cases/' + f.caseId,
      headers: auth(f.manager.token),
    });
    expect(afterSave.json().phase).toBe('GOALS');

    const missingOperation = await app.inject({
      method: 'POST',
      url: '/api/v1/cases/' + f.caseId + '/goals',
      headers: {
        ...auth(f.manager.token),
        'idempotency-key': 'goal-missing-operation-' + crypto.randomUUID(),
        'if-match': '"case-v' + saveBody.caseVersion + '"',
      },
      payload: {
        goalId: saveBody.goalId,
        goalVersion: saveBody.goalVersion,
      },
    });
    expect(missingOperation.statusCode).toBe(422);

    const missingGoal = await confirmGoalFor(
      f,
      saveBody.caseVersion,
      crypto.randomUUID(),
      1,
      'goal-confirm-missing-' + crypto.randomUUID()
    );
    expect(missingGoal.statusCode).toBe(409);
    expect(missingGoal.json().code).toBe('CASE_PHASE_CONFLICT');

    const wrongGoalVersion = await confirmGoalFor(
      f,
      saveBody.caseVersion,
      saveBody.goalId,
      saveBody.goalVersion + 1,
      'goal-confirm-wrong-version-' + crypto.randomUUID()
    );
    expect(wrongGoalVersion.statusCode).toBe(409);
    expect(wrongGoalVersion.json().code).toBe('CASE_PHASE_CONFLICT');

    const mutation = await confirmGoalFor(
      f,
      saveBody.caseVersion,
      saveBody.goalId,
      saveBody.goalVersion,
      'goal-confirm-mutation-' + crypto.randomUUID(),
      { targetDescription: 'client mutation forbidden' }
    );
    expect(mutation.statusCode).toBe(422);

    const stale = await confirmGoalFor(
      f,
      scene.caseVersion,
      saveBody.goalId,
      saveBody.goalVersion,
      'goal-confirm-stale-' + crypto.randomUUID()
    );
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json().code).toBe('STALE_CASE_VERSION');

    const confirmKey = 'goal-confirm-happy-' + crypto.randomUUID();
    const confirmed = await confirmGoalFor(
      f,
      saveBody.caseVersion,
      saveBody.goalId,
      saveBody.goalVersion,
      confirmKey
    );
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    expect(confirmed.json()).toMatchObject({
      operation: 'CONFIRM',
      phase: 'PLANNING',
      confirmationState: 'CONFIRMED',
      confirmedBy: f.manager.personId,
    });

    const options = await app.inject({
      method: 'GET',
      url: '/api/v1/cases/' + f.caseId + '/interventions',
      headers: auth(f.manager.token),
    });
    expect(options.statusCode, options.body).toBe(200);
    expect(options.headers['cache-control']).toBe('no-store');
    expect(options.json()).toEqual({
      caseId: f.caseId,
      caseVersion: confirmed.json().caseVersion,
      goal: { id: saveBody.goalId, version: saveBody.goalVersion },
      availability: 'UNAVAILABLE',
      reasonCode: 'NO_RELEASED_INTERVENTION',
      options: [],
    });

    const outsider = await fixture('goal-intervention-outsider');
    const foreignOptions = await app.inject({
      method: 'GET',
      url: '/api/v1/cases/' + f.caseId + '/interventions',
      headers: auth(outsider.manager.token),
    });
    expect(foreignOptions.statusCode, foreignOptions.body).toBe(404);
    const unauthenticatedOptions = await app.inject({
      method: 'GET',
      url: '/api/v1/cases/' + f.caseId + '/interventions',
    });
    expect(unauthenticatedOptions.statusCode).toBe(401);
    const unregisteredHead = await app.inject({
      method: 'HEAD',
      url: '/api/v1/cases/' + f.caseId + '/interventions',
      headers: auth(f.manager.token),
    });
    expect(unregisteredHead.statusCode).toBe(404);

    const replay = await confirmGoalFor(
      f,
      saveBody.caseVersion,
      saveBody.goalId,
      saveBody.goalVersion,
      confirmKey
    );
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(confirmed.json());

    const mismatch = await confirmGoalFor(
      f,
      saveBody.caseVersion,
      saveBody.goalId,
      saveBody.goalVersion + 1,
      confirmKey
    );
    expect(mismatch.statusCode).toBe(409);
    expect(mismatch.json().code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');

    const duplicateNewKey = await confirmGoalFor(
      f,
      confirmed.json().caseVersion,
      saveBody.goalId,
      saveBody.goalVersion,
      'goal-confirm-duplicate-new-key-' + crypto.randomUUID()
    );
    expect(duplicateNewKey.statusCode).toBe(409);
    expect(duplicateNewKey.json().code).toBe('CASE_PHASE_CONFLICT');

    const duplicateTraces = await admin.query(
      `SELECT
         (SELECT count(*)::int FROM case_events
           WHERE case_id=$1 AND event_type='CASE_GOAL_CONFIRMED') AS events,
         (SELECT count(*)::int FROM business_audit_events
           WHERE family_id=$2
             AND resource_type='GOAL'
             AND resource_id=$3
             AND event_type='GOAL_CONFIRMED') AS audits`,
      [f.caseId, f.familyId, saveBody.goalId]
    );
    expect(duplicateTraces.rows[0]).toEqual({ events: 1, audits: 1 });

    const afterConfirm = await app.inject({
      method: 'GET',
      url: '/api/v1/cases/' + f.caseId,
      headers: auth(f.manager.token),
    });
    expect(afterConfirm.json().phase).toBe('PLANNING');

    const secondEndpoint = await app.inject({
      method: 'POST',
      url:
        '/api/v1/cases/' +
        f.caseId +
        '/goals/' +
        saveBody.goalId +
        '/confirm',
      headers: commandHeaders(
        f.manager.token,
        'goal-forbidden-second-endpoint'
      ),
      payload: {},
    });
    expect(secondEndpoint.statusCode).toBe(404);
    const trustedPolicyIdentity: ApprovedPolicyIdentity = {
      policyRef: 'policy.goal-intervention-test',
      policyVersion: '1',
      ruleRef: 'rule.goal-intervention-test',
      ruleVersion: '1',
    };
    const held = await enterSafetyHold(appPool, {
      accountId: f.manager.accountId,
      personId: f.manager.personId,
      caseId: f.caseId,
      idempotencyKey: 'goal-intervention-safety-' + crypto.randomUUID(),
      expectedCaseVersion: confirmed.json().caseVersion,
      decision: runSafetyPrecheck({
        case: { caseId: f.caseId, status: 'OPEN', version: confirmed.json().caseVersion },
        trustedPolicyIdentity,
        approvedEvaluation: {
          outcome: 'HOLD_REQUIRED',
          ...trustedPolicyIdentity,
          riskCategoryRef: 'GOAL_INTERVENTION_TEST',
          evidenceRefs: [{ kind: 'EVIDENCE', ref: 'goal-intervention-test' }],
        },
      }),
      trustedPolicyIdentity,
    });
    expect(held.status).toBe(200);
    const heldOptions = await app.inject({
      method: 'GET',
      url: '/api/v1/cases/' + f.caseId + '/interventions',
      headers: auth(f.manager.token),
    });
    expect(heldOptions.statusCode, heldOptions.body).toBe(200);
    expect(heldOptions.json()).toEqual({
      caseId: f.caseId,
      caseVersion: (held.body as { version: number }).version,
      goal: null,
      availability: 'UNAVAILABLE',
      reasonCode: 'SAFETY_HOLD_BLOCKED',
      options: [],
    });

  });

  async function runInObservedLockOrder<First, Second>(
    takeFixtureLock: (tx: pg.PoolClient) => Promise<unknown>,
    startFirst: () => Promise<First>,
    startSecond: () => Promise<Second>,
  ): Promise<[First, Second]> {
    const barrier = await admin.connect();
    let first: Promise<First> | undefined;
    let second: Promise<Second> | undefined;
    try {
      await barrier.query('BEGIN');
      await takeFixtureLock(barrier);
      const { rows: [gate] } = await barrier.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      const waitingBackend = (blockers: number[], earlierWaiter?: number) => vi.waitFor(async () => {
        const { rows } = await admin.query<{ pid: number }>(
          `SELECT pid FROM pg_stat_activity
            WHERE $1::int[] && pg_blocking_pids(pid)
              AND pid IS DISTINCT FROM $2::int`,
          [blockers, earlierWaiter ?? null],
        );
        expect(rows).toHaveLength(1);
        return rows[0]!.pid;
      }, { interval: 20, timeout: 3000 });

      first = startFirst();
      const firstWaiter = await Promise.race([
        waitingBackend([gate!.pid]),
        first.then(() => { throw new Error('First transaction finished before waiting for the fixture lock'); }),
      ]);
      second = startSecond();
      await Promise.race([
        waitingBackend([gate!.pid, firstWaiter], firstWaiter),
        second.then(() => { throw new Error('Second transaction finished before waiting for the fixture lock'); }),
      ]);
      await barrier.query('COMMIT');
      return await Promise.all([first, second]);
    } finally {
      await barrier.query('ROLLBACK').finally(() => barrier.release());
      await Promise.allSettled([first, second]);
    }
  }

  function answerParentAssessment(f: Fixture, answer: 'YES' | 'NO', caseVersion: number, nodeRevision: number) {
    return app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/scene/nodes/A3000/responses`,
      headers: commandHeaders(f.manager.token, `goal-source-${answer}-${crypto.randomUUID()}`),
      payload: {
        targetPersonId: f.targetPersonId,
        expectedCaseVersion: caseVersion,
        expectedNodeRevision: nodeRevision,
        expectedScenePackageVersion: 'v1',
        response: {
          kind: 'SELF_ASSESSMENT',
          answers: {
            emotionAttention: answer,
            negotiatedAgreement: 'YES',
            trustsAgreement: 'YES',
            familyCoordination: 'YES',
            parentEmotionFluctuation: 'YES',
            keepsPromises: 'YES',
          },
        },
      },
    });
  }

  async function prepareCatalogCase(label: string, caregiverMessage?: string, signInCode?: string, guardianEvidence: 'OBSERVATION' | 'RELAY' | null = null, pinUnboundConsent = false, useAssessmentBaseline = false) {
    const f = await fixture(label, signInCode);
    let caregiverMessageId: string | undefined;
    if (caregiverMessage !== undefined) {
      const message = await app.inject({
        method: 'POST', url: `/api/v1/cases/${f.caseId}/messages`,
        headers: commandHeaders(f.manager.token, crypto.randomUUID()),
        payload: { content: caregiverMessage },
      });
      expect(message.statusCode, message.body).toBe(201);
      caregiverMessageId = message.json().id as string;
    }
    let scene = await finishA2010ForGoal(f);
    const formulation = await currentGoalFormulation(f);
    let guardianBaseline: { type: 'ASSERTION' | 'OBSERVATION'; id: string } | undefined;
    if (guardianEvidence) {
      await admin.query('UPDATE person_compliance_profiles SET guardian_person_id=$1 WHERE person_id=$2',
        [f.manager.personId, f.targetPersonId]);
      const evidence = await withRlsTransaction(appPool, {
        ...f.manager, familyId: f.familyId, purpose: 'FAMILY_MANAGEMENT',
      }, tx => {
        const context = {
          familyId: f.familyId, caseId: f.caseId, actorAccountId: f.manager.accountId,
          actorPersonId: f.manager.personId, purpose: 'FAMILY_MANAGEMENT' as const,
        };
        const provenance = {
          subjectPersonId: f.targetPersonId, sourcePersonId: f.manager.personId,
          occurredTimeState: 'UNKNOWN' as const, confirmationStatus: 'UNCONFIRMED' as const,
        };
        return guardianEvidence === 'OBSERVATION'
          ? recordObservation(tx, context, {
              ...provenance, sourceKind: 'GUARDIAN_OBSERVATION', observationCode: 'family.transitions',
              value: { state: 'UNKNOWN' }, content: 'I observed a difficult transition.',
            })
          : recordStatement(tx, context, {
              ...provenance, sourceKind: 'GUARDIAN_RELAY',
              content: 'I am relaying what my child told me about a difficult transition.',
            });
      });
      guardianBaseline = { type: guardianEvidence === 'OBSERVATION' ? 'OBSERVATION' : 'ASSERTION', id: evidence.id };
    }
    let assessmentRevision: number | undefined;
    let assessmentBaseline: { type: 'ASSERTION'; id: string } | undefined;
    if (useAssessmentBaseline) {
      const node = scene.nodes.find((entry: { nodeCode: string }) => entry.nodeCode === 'A3000');
      const result = await answerParentAssessment(f, 'YES', scene.caseVersion, node?.revision ?? 0);
      expect(result.statusCode, result.body).toBe(200);
      scene = result.json();
      assessmentRevision = scene.nodes.find((entry: { nodeCode: string }) => entry.nodeCode === 'A3000').revision;
      const { rows: [assertion] } = await admin.query<{ id: string }>(
        "SELECT id FROM assertions WHERE case_id=$1 AND source_person_id=$2 AND content LIKE 'DUFA:v1:a3000.emotionAttention:%'",
        [f.caseId, f.manager.personId],
      );
      assessmentBaseline = { type: 'ASSERTION', id: assertion!.id };
    }
    const baseline = assessmentBaseline ?? guardianBaseline ??
      (caregiverMessageId ? { type: 'DIALOGUE_MESSAGE', id: caregiverMessageId } : undefined);
    let consentId: string | undefined;
    if (pinUnboundConsent) {
      // Exercise a real Goal dependency without claiming CASE processing
      // authority. The v1 grant remains unbound and no child profile changes.
      const label = crypto.randomUUID();
      const request = await createConsentRequest(app, f.manager.token, label);
      expect(request.statusCode, request.body).toBe(201);
      const grant = await grantConsent(app, f.manager.token, label, request.json().requestId);
      expect(grant.statusCode, grant.body).toBe(201);
      consentId = grant.json().id as string;
    }
    const saved = await saveGoalFor(f, scene.caseVersion, formulation, 'goal-catalog-save-' + crypto.randomUUID(), {
      ...(baseline ? { baselineRefs: [baseline] } : {}),
      ...(consentId ? { dependencyRefs: [...formulation.dependencyRefs, { type: 'CONSENT', id: consentId, version: 1 }] } : {}),
      ...(assessmentBaseline ? { dependencyRefs: [...formulation.dependencyRefs, { type: 'EVIDENCE', evidence: assessmentBaseline }] } : {}),
    });
    expect(saved.statusCode, saved.body).toBe(201);
    const { caseVersion, goalId, goalVersion } = saved.json();
    const confirmed = await confirmGoalFor(f, caseVersion, goalId, goalVersion, 'goal-catalog-confirm-' + crypto.randomUUID());
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    return { ...f, caregiverMessageId, consentId, assessmentRevision };
  }

  async function bindUnder14ConsentForDraft(f: Fixture): Promise<string> {
    const { rows: [grant] } = await admin.query(
      `WITH request AS (
         INSERT INTO guardian_consent_requests
           (family_id,guardian_person_id,subject_person_id,declared_age_band,
            notice_version,notice_hash,status,expires_at,completed_at)
         VALUES ($1,$2,$4,'UNDER_14','v1',$5,'GRANTED',now()+interval '1 hour',now())
         RETURNING id
       )
       INSERT INTO consent_records
         (family_id,guardian_person_id,guardian_account_id,purpose,decision,
          version,onboarding_request_id,bound_person_id,bound_at,
          notice_version,notice_hash,policy_version,evidence)
       SELECT $1,$2,$3,'UNDER_14_GUARDIAN_CONSENT','GRANTED',1,id,$4,now(),'v1',$5,'v1',$6::jsonb
       FROM request RETURNING id`,
      [f.familyId, f.manager.personId, f.manager.accountId, f.targetPersonId, getCurrentNoticeHash(),
        JSON.stringify({
          channel: 'TEST', accepted_text_hash: 'b'.repeat(64), declared_age_band: 'UNDER_14',
          client_ip_hash: 'c'.repeat(64), user_agent_hash: 'd'.repeat(64),
        })],
    );
    await admin.query(
      `UPDATE person_compliance_profiles SET age_band='UNDER_14',minor_mode=true,
          guardian_consent_record_id=$2,guardian_consent_version=1,verified_source='GUARDIAN_RELAY'
        WHERE person_id=$1 AND guardian_person_id=$3`,
      [f.targetPersonId, grant.id, f.manager.personId],
    );
    return grant.id;
  }

  async function createCatalogReviewer(db = { app, admin }) {
    const reviewer = await loginWithLabel(db.app, 'goal-catalog-reviewer-' + crypto.randomUUID());
    await db.admin.query(
      "INSERT INTO staff_assignments (account_id,person_id,capability,scope_type,granted_by_account_id) VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1)",
      [reviewer.accountId, reviewer.personId],
    );
    return { accountId: reviewer.accountId, personId: reviewer.personId };
  }

  async function createCatalogDefinition(
    actor: { accountId: string; personId: string },
    fixedReviewDay = false,
    requiredParticipation: readonly string[] = [],
    options: { effectiveTo?: string; approvalAvailable?: boolean; scheduleSeparately?: boolean } = {},
    db = { app, admin, appPool },
  ) {
    const semantic = interventionSemantic({
      ...(fixedReviewDay ? { review_window_and_criteria: { min_days: 7, max_days: 7, criteria: ['Review actual effort'] } } : {}),
      formulation_dependencies: [],
      supporting_evidence_requirements: [],
      applicable_conditions: [],
      exclusion_or_contraindication_conditions: [],
      age_and_development_scope: { min_age_years: null, max_age_years: null, development_stages: [] },
      participation_and_consent_requirements: { required_participation_refs: [...requiredParticipation], required_consent_purposes: [] },
    });
    const candidate = await createInterventionDefinitionCandidate(db.appPool, {
      actor,
      sceneId: 'DIGITAL_USE',
      interventionCode: 'TEST_CATALOG_' + crypto.randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase(),
      semantic,
      approvalScope: 'DIGITAL_USE',
      idempotencyKey: 'goal-catalog-create-' + crypto.randomUUID(),
    }, TEST_ONLY_QUALIFICATION_PROVIDER);
    // A real professional publication can only reference a retained CURRENT
    // definition; current application-role writes remain CANDIDATE-only.
    const currentDefinition = (await db.admin.query<{
      id: string; intervention_code: string; version: number; content_hash: string; revision: number;
    }>(
      `INSERT INTO intervention_definitions
       SELECT (jsonb_populate_record(NULL::intervention_definitions,
         to_jsonb(candidate) || jsonb_build_object(
           'id', uuidv7(), 'intervention_code', candidate.intervention_code || '_CURRENT',
           'definition_state', 'CURRENT'
         ))).*
       FROM intervention_definitions candidate WHERE candidate.id = $1
       RETURNING id, intervention_code, version, content_hash, revision`,
      [candidate.id],
    )).rows[0]!;
    const exactDefinition = {
      definitionId: currentDefinition.id,
      definitionVersion: currentDefinition.version,
      contentHash: currentDefinition.content_hash,
    };
    const publication = await publishProtectedIntervention({ admin: db.admin, pool: db.appPool, login: (label) => login(db.app, label) }, {
      definition: exactDefinition,
      semantic,
      scenePackageVersion: 'v1',
      approval: { effectiveTo: options.effectiveTo ?? new Date(Date.now() + 86_400_000).toISOString() },
    });
    if (!options.scheduleSeparately) {
      publications.add(publication, options.approvalAvailable === false ? { approvalAvailable: false } : undefined);
    }
    const definition = {
      id: currentDefinition.id,
      interventionCode: currentDefinition.intervention_code,
      version: currentDefinition.version,
      contentHash: currentDefinition.content_hash,
      revision: currentDefinition.revision,
    };
    return { definition, exactDefinition, publication };
  }

  it.each(['read committed', 'repeatable read'])('keeps the catalog current with %s session default', async (sessionIsolation) => {
    const f = await prepareCatalogCase('goal-catalog-retirement');
    const actor = await createCatalogReviewer();
    const { definition, exactDefinition } = await createCatalogDefinition(actor);
    const { previewCurrentInterventionEligibilityInTransaction: preview } = await vi.importActual<
      typeof import('../../apps/server/api/src/services/intervention-eligibility.js')
    >('../../apps/server/api/src/services/intervention-eligibility.js');
    const catalogDbUrl = new URL(process.env['DATABASE_URL']!);
    catalogDbUrl.searchParams.set('options', '-c default_transaction_isolation=' + sessionIsolation.replace(' ', '\\ '));
    const catalogApp = await buildApp({ env: { ...process.env, DATABASE_URL: catalogDbUrl.toString() } });

    let retireBeforeFinalRead = false;
    let complianceReads = 0;
    catalogFixture.releases.push({ ...exactDefinition, scenePackageVersion: 'v1' });
    catalogFixture.evaluate = (tx, input, adapters, authority, _inclusion, boundary, scope) =>
      preview(tx, input, {
        ...adapters,
        async evaluateCompliance() {
          complianceReads++;
          const { rows } = await tx.query('SHOW default_transaction_isolation');
          expect(rows[0]?.default_transaction_isolation).toBe(sessionIsolation);
          return 'PASS';
        },
        async resolveFactReadWindow() { return { validUntil: null }; },
      }, authority, {
        async resolve(inclusion) {
          return { status: 'INCLUDED', inclusion };
        },
      }, boundary, scope);
    catalogFixture.beforeProtectedPreparation = async () => {
      if (!retireBeforeFinalRead) return;
      const retired = await retireInterventionDefinition(appPool, {
        actor,
        definition: { id: definition.id, version: definition.version, contentHash: definition.contentHash, expectedRevision: definition.revision },
        approvalScope: 'DIGITAL_USE',
        idempotencyKey: 'goal-catalog-retire-' + crypto.randomUUID(),
      }, TEST_ONLY_QUALIFICATION_PROVIDER);
      expect(retired.state).toBe('RETIRED');
    };
    try {
      const beforeRetire = await catalogApp.inject({
        method: 'GET',
        url: '/api/v1/cases/' + f.caseId + '/interventions',
        headers: auth(f.manager.token),
      });
      expect(beforeRetire.statusCode, beforeRetire.body).toBe(200);
      if (sessionIsolation !== 'read committed') {
        expect(beforeRetire.json()).toMatchObject({
          availability: 'UNAVAILABLE',
          reasonCode: 'ELIGIBILITY_UNVERIFIED',
          options: [],
        });
        expect(complianceReads).toBe(0);
        return;
      }
      expect(beforeRetire.json()).toMatchObject({ availability: 'AVAILABLE', options: [exactDefinition] });

      retireBeforeFinalRead = true;
      const concurrent = await catalogApp.inject({
        method: 'GET',
        url: '/api/v1/cases/' + f.caseId + '/interventions',
        headers: auth(f.manager.token),
      });
      expect(concurrent.statusCode, concurrent.body).toBe(200);
      expect(concurrent.json()).toMatchObject({ availability: 'NONE_ELIGIBLE', options: [] });
    } finally {
      catalogFixture.beforeProtectedPreparation = undefined;
      catalogFixture.evaluate = undefined;
      catalogFixture.releases.length = 0;
      catalogFixture.resolveProtectiveFacts = undefined;
      await catalogApp.close();
    }
  });

  it('keeps an included release unavailable without a current professional proof', async () => {
    const f = await prepareCatalogCase('goal-catalog-no-proof');
    const actor = await createCatalogReviewer();
    const { exactDefinition } = await createCatalogDefinition(actor, false, [], { approvalAvailable: false });
    catalogFixture.releases.push({ ...exactDefinition, scenePackageVersion: 'v1' });
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/cases/' + f.caseId + '/interventions',
        headers: auth(f.manager.token),
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({
        availability: 'UNAVAILABLE',
        reasonCode: 'ELIGIBILITY_UNVERIFIED',
        options: [],
      });
    } finally {
      catalogFixture.releases.length = 0;
      catalogFixture.resolveProtectiveFacts = undefined;
    }
  });

  it('keeps a release that requires a participant out of the caregiver-only catalog', async () => {
    const f = await prepareCatalogCase('goal-catalog-participation');
    const actor = await createCatalogReviewer();
    const participant = crypto.randomUUID();
    await admin.query(
      `INSERT INTO case_participants
        (id,family_id,case_id,person_id,state,invite_token_hash,invite_expires_at,created_by_person_id,accepted_at)
       VALUES ($1,$2,$3,$4,'ACTIVE',$5,clock_timestamp()+interval '1 day',$4,clock_timestamp())`,
      [participant, f.familyId, f.caseId, f.manager.personId, createHash('sha256').update(participant).digest('hex')],
    );
    const { exactDefinition } = await createCatalogDefinition(actor, false, [participant]);
    const { previewCurrentInterventionEligibilityInTransaction: preview } = await vi.importActual<
      typeof import('../../apps/server/api/src/services/intervention-eligibility.js')
    >('../../apps/server/api/src/services/intervention-eligibility.js');
    catalogFixture.releases.push({ ...exactDefinition, scenePackageVersion: 'v1' });
    catalogFixture.evaluate = async (tx, input, adapters, authority, _inclusion, boundary, scope) => {
      const result = await preview(tx, input, {
        ...adapters,
        async evaluateCompliance() { return 'PASS'; },
        async resolveFactReadWindow() { return { validUntil: null }; },
      }, authority, {
        async resolve(inclusion) { return { status: 'INCLUDED', inclusion }; },
      }, boundary, scope);
      expect(result.allowed).toBe(true);
      return result;
    };
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/cases/' + f.caseId + '/interventions',
        headers: auth(f.manager.token),
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({
        availability: 'NONE_ELIGIBLE',
        reasonCode: 'ELIGIBILITY_BLOCKED',
        options: [],
      });
    } finally {
      catalogFixture.evaluate = undefined;
      catalogFixture.releases.length = 0;
      catalogFixture.resolveProtectiveFacts = undefined;
    }
  });

  it.each([true, false])('lists independently approved alternatives when the second approval is known=%s', async (secondApproved) => {
    const f = await prepareCatalogCase('goal-catalog-independent-alternatives');
    const actor = await createCatalogReviewer();
    const first = await createCatalogDefinition(actor);
    const second = await createCatalogDefinition(actor, false, [], { approvalAvailable: secondApproved });
    const releases = [first.exactDefinition, second.exactDefinition];
    const approved = secondApproved ? releases : [releases[0]!];
    const { verifyCaregiverCatalogReleaseSet } = await vi.importActual<
      typeof import('../../apps/server/api/src/services/intervention-eligibility.js')
    >('../../apps/server/api/src/services/intervention-eligibility.js');
    try {
      const fetchOptions = () => app.inject({
        method: 'GET',
        url: '/api/v1/cases/' + f.caseId + '/interventions',
        headers: auth(f.manager.token),
      });
      const inclusions = releases.map(release => ({ ...release, scenePackageVersion: 'v1' }));
      for (const inclusion of inclusions.filter(({ definitionId }) => approved.some(release => release.definitionId === definitionId))) {
        catalogFixture.releases.splice(0, catalogFixture.releases.length, inclusion);
        const standalone = await fetchOptions();
        expect(standalone.statusCode, standalone.body).toBe(200);
        expect(standalone.json()).toMatchObject({ availability: 'AVAILABLE', options: [{ definitionId: inclusion.definitionId }] });
      }

      catalogFixture.releases.splice(0, catalogFixture.releases.length, ...inclusions);
      const response = await fetchOptions();
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({ availability: 'AVAILABLE', reasonCode: null });
      expect(response.json().options.map((option: { definitionId: string }) => option.definitionId).sort())
        .toEqual(approved.map(({ definitionId }) => definitionId).sort());

      if (secondApproved) {
        for (const invalidation of ['rotated', 'revoked', 'package invalidated'] as const) {
          let ownerCalled = false;
          catalogFixture.verifyReleaseSet = (scope, decisions, professionalOwner?: unknown) =>
            verifyCaregiverCatalogReleaseSet(scope, decisions, {
              ...(professionalOwner as Parameters<typeof verifyCaregiverCatalogReleaseSet>[2]),
              async verifyCaregiverReleaseSet(sharedScope, proposed) {
                ownerCalled = true;
                const live = new Map([first, second].map(({ exactDefinition, publication }) =>
                  [exactDefinition.definitionId, publication.artifactIdentity]));
                let packageVersion = 'v1';
                if (invalidation === 'rotated') live.set(first.exactDefinition.definitionId, 'TEST_ROTATED_ARTIFACT');
                if (invalidation === 'revoked') live.delete(first.exactDefinition.definitionId);
                if (invalidation === 'package invalidated') packageVersion = 'retired';
                return sharedScope.scenePackageVersion === packageVersion &&
                  proposed.length === live.size &&
                  proposed.every(decision => live.get(decision.definitionId) === decision.approvalArtifactIdentity);
              },
            });
          const unavailable = await fetchOptions();
          expect(ownerCalled, invalidation).toBe(true);
          expect(unavailable.statusCode, unavailable.body).toBe(200);
          expect(unavailable.json(), invalidation).toMatchObject({
            availability: 'UNAVAILABLE', reasonCode: 'ELIGIBILITY_UNVERIFIED', options: [],
          });
        }

      }

    } finally {
      catalogFixture.evaluate = undefined;
      catalogFixture.verifyReleaseSet = undefined;
      catalogFixture.releases.length = 0;
      catalogFixture.resolveProtectiveFacts = undefined;
    }
  });

  it('D03 fences independently approved alternatives after actual PostgreSQL expiry', async () => {
    const f = await prepareCatalogCase('goal-catalog-real-expiry');
    const actor = await createCatalogReviewer();
    const { rows: [clock] } = await admin.query<{ expires_at: Date }>(
      "SELECT clock_timestamp() + interval '8 seconds' AS expires_at",
    );
    const expiry = clock!.expires_at.toISOString();
    const releases = [
      await createCatalogDefinition(actor, false, [], { effectiveTo: expiry }),
      await createCatalogDefinition(actor, false, [], { effectiveTo: expiry }),
    ].map(({ exactDefinition }) => ({ ...exactDefinition, scenePackageVersion: 'v1' }));
    catalogFixture.releases.push(...releases);
    const fetchOptions = () => app.inject({
      method: 'GET', url: `/api/v1/cases/${f.caseId}/interventions`, headers: auth(f.manager.token),
    });
    try {
      const live = await fetchOptions();
      expect(live.statusCode, live.body).toBe(200);
      expect(live.json().availability).toBe('AVAILABLE');
      expect(live.json().options.map((option: { definitionId: string }) => option.definitionId).sort())
        .toEqual(releases.map(release => release.definitionId).sort());
      await admin.query(
        "SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM ($1::timestamptz - clock_timestamp()))) + .02)",
        [expiry],
      );
      const expired = await fetchOptions();
      expect(expired.statusCode, expired.body).toBe(200);
      expect(expired.json()).toMatchObject({
        availability: 'UNAVAILABLE', reasonCode: 'ELIGIBILITY_UNVERIFIED', options: [],
      });
    } finally {
      catalogFixture.releases.length = 0;
    }
  });

  it('fences the exact Catalog mapping across a scheduled addition and rejects duplicate active mappings', async () => {
    const f = await prepareCatalogCase('goal-catalog-scheduled-addition');
    const actor = await createCatalogReviewer();
    const first = await createCatalogDefinition(actor);
    const next = await createCatalogDefinition(actor, false, [], { scheduleSeparately: true });
    const { rows: [clock] } = await admin.query<{ effective_at: Date }>(
      "SELECT clock_timestamp() + interval '5 seconds' AS effective_at",
    );
    const effectiveAt = clock!.effective_at.toISOString();
    const remove = publications.add(next.publication, undefined, effectiveAt);
    const inclusions = [first, next].map(({ exactDefinition }) => ({ ...exactDefinition, scenePackageVersion: 'v1' }));
    const fetchOptions = () => app.inject({ method: 'GET', url: `/api/v1/cases/${f.caseId}/interventions`,
      headers: auth(f.manager.token) });
    const owner = await vi.importActual<typeof import('../../apps/server/api/src/services/intervention-eligibility.js')>(
      '../../apps/server/api/src/services/intervention-eligibility.js',
    );
    try {
      catalogFixture.releases.push(...inclusions);
      const before = await fetchOptions();
      expect(before.statusCode, before.body).toBe(200);
      expect(before.json()).toMatchObject({ availability: 'AVAILABLE', options: [first.exactDefinition] });
      let crossed = false;
      catalogFixture.evaluate = async (tx, input, adapters, authority, _inclusion, boundary, scope) => {
        expect(boundary?.validUntil).toBe(effectiveAt);
        expect(() => remove()).toThrow('TEST_CATALOG_SET_PINNED');
        await tx.query(
          "SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM ($1::timestamptz - clock_timestamp()))) + .02)",
          [effectiveAt],
        );
        crossed = true;
        return owner.previewCurrentInterventionEligibilityInTransaction(tx, input, {
          ...adapters, async evaluateCompliance() { return 'PASS'; },
          async resolveFactReadWindow() { return { validUntil: null }; },
        }, authority, { async resolve(inclusion) { return { status: 'INCLUDED', inclusion }; } }, boundary, scope);
      };
      const stale = await fetchOptions();
      expect(crossed).toBe(true);
      expect(stale.statusCode, stale.body).toBe(200);
      expect(stale.json()).toMatchObject({ availability: 'UNAVAILABLE', options: [] });
      catalogFixture.evaluate = undefined;
      const after = await fetchOptions();
      expect(after.statusCode, after.body).toBe(200);
      expect(after.json().options.map((option: { definitionId: string }) => option.definitionId).sort())
        .toEqual(inclusions.map(inclusion => inclusion.definitionId).sort());
      const removeDuplicate = publications.add(next.publication, undefined, effectiveAt);
      try {
        const duplicate = await fetchOptions();
        expect(duplicate.statusCode, duplicate.body).toBe(200);
        expect(duplicate.json()).toMatchObject({ availability: 'UNAVAILABLE', options: [] });
      } finally {
        removeDuplicate();
      }
      remove();
      catalogFixture.releases.pop();
      const reduced = await fetchOptions();
      expect(reduced.statusCode, reduced.body).toBe(200);
      expect(reduced.json()).toMatchObject({ availability: 'AVAILABLE', options: [first.exactDefinition] });
    } finally {
      catalogFixture.releases.length = 0;
      catalogFixture.evaluate = undefined;
      remove();
    }
  });

  it('requires one live publishing lineage for an exact Catalog Definition', async () => {
    const f = await prepareCatalogCase('goal-catalog-unique-live-publication');
    const actor = await createCatalogReviewer();
    const { exactDefinition, publication } = await createCatalogDefinition(actor);
    const deps = { admin, pool: appPool, login: (label: string) => login(app, label) };
    const independent = await publishProtectedIntervention(deps, {
      definition: exactDefinition, semantic: publication.semantic,
    });
    expect(Date.parse(independent.proof.effectiveFrom)).toBeGreaterThan(Date.parse(publication.proof.effectiveFrom));
    const livePublications = await Promise.all([publication.refresh(), independent.refresh()]);
    expect(livePublications.map(version => version.lifecycleStatus)).toEqual(['PUBLISHED', 'PUBLISHED']);
    const fetchOptions = () => app.inject({
      method: 'GET', url: `/api/v1/cases/${f.caseId}/interventions`, headers: auth(f.manager.token),
    });
    catalogFixture.releases.push({ ...exactDefinition, scenePackageVersion: 'v1' });
    try {
      const single = await fetchOptions();
      expect(single.statusCode, single.body).toBe(200);
      expect(single.json()).toMatchObject({ availability: 'AVAILABLE', options: [exactDefinition] });
      const otherPackage = await publishProtectedIntervention(deps, {
        definition: exactDefinition, semantic: publication.semantic, scenePackageVersion: 'v2',
      });
      expect((await otherPackage.refresh()).lifecycleStatus).toBe('PUBLISHED');
      const removeOtherPackage = publications.add(otherPackage);
      try {
        const scoped = await fetchOptions();
        expect(scoped.statusCode, scoped.body).toBe(200);
        expect(scoped.json()).toMatchObject({ availability: 'AVAILABLE', options: [exactDefinition] });
      } finally {
        removeOtherPackage();
      }
      const removeIndependent = publications.add(independent);
      try {
        const ambiguous = await fetchOptions();
        expect(ambiguous.statusCode, ambiguous.body).toBe(200);
        expect(ambiguous.json()).toMatchObject({ availability: 'UNAVAILABLE', options: [] });
      } finally {
        removeIndependent();
      }

      const successor = await publishProtectedIntervention(deps, {
        definition: exactDefinition, semantic: publication.semantic,
        predecessor: { versionId: publication.versionId, expectedRevision: publication.snapshot.revision },
      });
      expect((await publication.refresh()).lifecycleStatus).toBe('SUPERSEDED');
      const removeSuccessor = publications.add(successor);
      try {
        const replaced = await fetchOptions();
        expect(replaced.statusCode, replaced.body).toBe(200);
        expect(replaced.json()).toMatchObject({ availability: 'AVAILABLE', options: [exactDefinition] });
      } finally {
        removeSuccessor();
      }
    } finally {
      catalogFixture.releases.length = 0;
    }
  });

  it('withholds a multi-candidate catalog when its release source can certify only one item at a time', async () => {
    const f = await prepareCatalogCase('goal-catalog-batch-freshness');
    const actor = await createCatalogReviewer();
    const first = await createCatalogDefinition(actor);
    const second = await createCatalogDefinition(actor);
    const releases = [first.exactDefinition, second.exactDefinition];
    const { previewCurrentInterventionEligibilityInTransaction: preview } = await vi.importActual<
      typeof import('../../apps/server/api/src/services/intervention-eligibility.js')
    >('../../apps/server/api/src/services/intervention-eligibility.js');
    let evaluated = 0;
    catalogFixture.releases.push(...releases.map(release => ({ ...release, scenePackageVersion: 'v1' })));
    catalogFixture.evaluate = (tx, input, adapters, authority, _inclusion, boundary, scope) => {
      evaluated++;
      return preview(tx, input, {
        ...adapters,
        async evaluateCompliance() { return 'PASS'; },
        async resolveFactReadWindow() { return { validUntil: null }; },
      }, authority, {
        async resolve(inclusion) { return { status: 'INCLUDED', inclusion }; },
      }, boundary, scope);
    };
    // Both per-item decisions can be individually valid, but this owner cannot
    // certify the aggregate set in one revision.
    catalogFixture.verifyReleaseSet = async () => false;

    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/cases/' + f.caseId + '/interventions',
        headers: auth(f.manager.token),
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({
        availability: 'UNAVAILABLE',
        reasonCode: 'ELIGIBILITY_UNVERIFIED',
        options: [],
      });
      expect(evaluated).toBe(2);
    } finally {
      catalogFixture.evaluate = undefined;
      catalogFixture.releases.length = 0;
      catalogFixture.resolveProtectiveFacts = undefined;
    }
  });

  let secondaryDraftCatalogRelease: Promise<Awaited<ReturnType<typeof createCatalogDefinition>>> | undefined;

  const draftScenarios = [
    { fixedReviewDay: false, guardianEvidence: null, safetyOrder: null, keyOrder: null, consentOrder: null, sourceOrder: null },
    { fixedReviewDay: true, guardianEvidence: 'OBSERVATION', safetyOrder: null, keyOrder: null, consentOrder: null, sourceOrder: null },
    { fixedReviewDay: true, guardianEvidence: 'RELAY', safetyOrder: null, keyOrder: null, consentOrder: null, sourceOrder: null },
    { fixedReviewDay: false, guardianEvidence: null, safetyOrder: 'HOLD_FIRST', keyOrder: null, consentOrder: null, sourceOrder: null },
    { fixedReviewDay: false, guardianEvidence: null, safetyOrder: 'DRAFT_FIRST', keyOrder: null, consentOrder: null, sourceOrder: null },
    { fixedReviewDay: false, guardianEvidence: null, safetyOrder: null, keyOrder: 'RETIRE_FIRST', consentOrder: null, sourceOrder: null },
    { fixedReviewDay: false, guardianEvidence: null, safetyOrder: null, keyOrder: 'DRAFT_FIRST', consentOrder: null, sourceOrder: null },
    { fixedReviewDay: false, guardianEvidence: null, safetyOrder: null, keyOrder: null, consentOrder: 'REVOKE_FIRST', sourceOrder: null },
    { fixedReviewDay: false, guardianEvidence: null, safetyOrder: null, keyOrder: null, consentOrder: 'DRAFT_FIRST', sourceOrder: null },
    { fixedReviewDay: false, guardianEvidence: null, safetyOrder: null, keyOrder: null, consentOrder: null, sourceOrder: 'CORRECT_FIRST' },
    { fixedReviewDay: false, guardianEvidence: null, safetyOrder: null, keyOrder: null, consentOrder: null, sourceOrder: 'DRAFT_FIRST' },
    { fixedReviewDay: false, guardianEvidence: null, safetyOrder: null, keyOrder: null, consentOrder: null, sourceOrder: null, commitExpiry: 'SESSION_IN_SQL' },
    { fixedReviewDay: false, guardianEvidence: null, safetyOrder: null, keyOrder: null, consentOrder: null, sourceOrder: null, commitExpiry: 'RELEASE_IN_SQL' },
    { fixedReviewDay: false, guardianEvidence: null, safetyOrder: null, keyOrder: null, consentOrder: null, sourceOrder: null, commitExpiry: 'SESSION_BEFORE_SQL' },
    { fixedReviewDay: false, guardianEvidence: null, safetyOrder: null, keyOrder: null, consentOrder: null, sourceOrder: null, commitExpiry: 'RELEASE_BEFORE_SQL' },
    { fixedReviewDay: true, guardianEvidence: null, safetyOrder: null, keyOrder: null, consentOrder: null, sourceOrder: null, activation: 'SUCCESS' },
    { fixedReviewDay: true, guardianEvidence: null, safetyOrder: null, keyOrder: null, consentOrder: null, sourceOrder: null, activation: 'CONSENT' },
    { fixedReviewDay: true, guardianEvidence: null, safetyOrder: null, keyOrder: null, consentOrder: null, sourceOrder: null, activation: 'CONSENT_AFTER_ACTIVE' },
    { fixedReviewDay: true, guardianEvidence: null, safetyOrder: null, keyOrder: null, consentOrder: null, sourceOrder: null, activation: 'SAFETY' },
    { fixedReviewDay: true, guardianEvidence: null, safetyOrder: null, keyOrder: null, consentOrder: null, sourceOrder: null, activation: 'EXPIRY_GET_RELEASE' },
    { fixedReviewDay: true, guardianEvidence: null, safetyOrder: null, keyOrder: null, consentOrder: null, sourceOrder: null, activation: 'EXPIRY_GET_PROTECTION' },
    { fixedReviewDay: true, guardianEvidence: null, safetyOrder: null, keyOrder: null, consentOrder: null, sourceOrder: null, activation: 'EXPIRY_QUEUE' },
    { fixedReviewDay: true, guardianEvidence: null, safetyOrder: null, keyOrder: null, consentOrder: null, sourceOrder: null, activation: 'EXPIRY_QUEUE_SIGNATURE_ONLY' },
    { fixedReviewDay: true, guardianEvidence: null, safetyOrder: null, keyOrder: null, consentOrder: null, sourceOrder: null, activation: 'EXPIRY_GET_PROTECTION_AFTER_READ' },
    { fixedReviewDay: true, guardianEvidence: null, safetyOrder: null, keyOrder: null, consentOrder: null, sourceOrder: null, activation: 'EXPIRY_VALIDATION_LOCK' },
    { fixedReviewDay: true, guardianEvidence: null, safetyOrder: null, keyOrder: null, consentOrder: null, sourceOrder: null, activation: 'COMMIT_ACK_LOST' },
    { fixedReviewDay: true, guardianEvidence: null, safetyOrder: null, keyOrder: null, consentOrder: null, sourceOrder: null, activation: 'EXPIRY_FEASIBILITY_REPLAY' },
    { fixedReviewDay: true, guardianEvidence: null, safetyOrder: null, keyOrder: null, consentOrder: null, sourceOrder: null, activation: 'EXPIRY_CONFIRM_REPLAY' },
    { fixedReviewDay: true, guardianEvidence: null, safetyOrder: null, keyOrder: null, consentOrder: null, sourceOrder: null, activation: 'EXPIRY_SESSION_REPLAY' },
    { fixedReviewDay: true, guardianEvidence: null, safetyOrder: null, keyOrder: null, consentOrder: null, sourceOrder: null, activation: 'EXPIRY_GET_SESSION' },
  ] as const;

  type DraftScenario = (typeof draftScenarios)[number];
  type DraftSegment = 'FULL' | 'SELECTION_REJECTIONS' | 'PROPOSAL_ROLLBACK' | 'LIFECYCLE_REPLAY';

  async function assertDraftScenario(scenario: DraftScenario, segment: DraftSegment = 'FULL', faultTable?: string) {
    const { fixedReviewDay, guardianEvidence, safetyOrder, keyOrder, consentOrder, sourceOrder } = scenario;
    const signInCode = `draft-command-${crypto.randomUUID()}`;
    const f = await prepareCatalogCase('caregiver-draft-command',
      fixedReviewDay && !('activation' in scenario) ? undefined : 'My child refused to sign. I am willing to change my own response.', signInCode, guardianEvidence,
      consentOrder !== null || ('activation' in scenario && scenario.activation.startsWith('CONSENT')),
      sourceOrder !== null);
    const reviewer = await createCatalogReviewer();
    const expiringActivationRelease = 'activation' in scenario && (
      scenario.activation === 'EXPIRY_GET_RELEASE' ||
      scenario.activation === 'EXPIRY_FEASIBILITY_REPLAY' ||
      scenario.activation === 'EXPIRY_CONFIRM_REPLAY'
    );
    let commitDeadline: Date | undefined;
    if (expiringActivationRelease || ('commitExpiry' in scenario && scenario.commitExpiry.startsWith('RELEASE_'))) {
      const { rows: [clock] } = await admin.query<{ expires_at: Date }>(
        "SELECT date_trunc('second', clock_timestamp()) + $1 * interval '1 second' AS expires_at",
        [expiringActivationRelease ? 18 : 9],
      );
      commitDeadline = clock!.expires_at;
    }
    const { definition, exactDefinition, publication } = await createCatalogDefinition(
      reviewer, fixedReviewDay, [],
      commitDeadline ? { effectiveTo: commitDeadline.toISOString() } : {},
    );
    const owner = await vi.importActual<
      typeof import('../../apps/server/api/src/services/intervention-eligibility.js')
    >('../../apps/server/api/src/services/intervention-eligibility.js');
    let attestControlWindow = true;
    const testAdapters = (adapters: Parameters<EligibilityPreview>[2]) => ({
      ...adapters,
      async evaluateCompliance() { return 'PASS' as const; },
      resolveFactReadWindow: attestControlWindow ? async () => ({ validUntil: null }) : undefined,
    });
    const testInclusion: Parameters<EligibilityPreview>[4] = {
      async resolve(inclusion) { return { status: 'INCLUDED' as const, inclusion }; },
    };
    const fixturePreview: EligibilityPreview = (tx, input, adapters, authority, _inclusion, boundary, scope) =>
      owner.previewCurrentInterventionEligibilityInTransaction(
        tx, input, testAdapters(adapters), authority, testInclusion, boundary, scope,
      );
    const evaluateCommand: EligibilityPreview = (tx, input, adapters, authority, _inclusion, boundary, scope) =>
      owner.evaluateCurrentInterventionEligibilityInTransaction(
        tx, input, testAdapters(adapters), authority, testInclusion, boundary, scope,
      );
    const baseVerify = (scope: Parameters<ReleaseSetVerifier>[0], decisions: Parameters<ReleaseSetVerifier>[1],
      professionalOwner?: unknown) =>
      owner.verifyCaregiverCatalogReleaseSet(scope, decisions,
        professionalOwner as Parameters<typeof owner.verifyCaregiverCatalogReleaseSet>[2]);
    catalogFixture.verifyReleaseSet = baseVerify;
    catalogFixture.releases.push({ ...exactDefinition, scenePackageVersion: 'v1' });

    try {
      const options = await app.inject({
        method: 'GET', url: `/api/v1/cases/${f.caseId}/interventions`, headers: auth(f.manager.token),
      });
      expect(options.statusCode, options.body).toBe(200);
      expect(options.json()).toMatchObject({ availability: 'AVAILABLE', options: [exactDefinition] });
      const otherRelease = (await (secondaryDraftCatalogRelease ??= createCatalogDefinition(reviewer))).exactDefinition;
      const otherInclusion = { ...otherRelease, scenePackageVersion: 'v1' };
      if (fixedReviewDay) catalogFixture.releases.unshift(otherInclusion);
      else catalogFixture.releases.push(otherInclusion);
      const { caseVersion, goal } = options.json();
      const selectionHeaders = { ...commandHeaders(f.manager.token), 'if-match': `"case-v${caseVersion}"` };
      const selectIntervention = (uppercase = false) => app.inject({
        method: 'POST', url: `/api/v1/cases/${f.caseId}/interventions/${definition.interventionCode}/select`,
        headers: selectionHeaders,
        payload: {
          release: { ...exactDefinition, definitionId: uppercase ? exactDefinition.definitionId.toUpperCase() : exactDefinition.definitionId },
          goal: { ...goal, id: uppercase ? goal.id.toUpperCase() : goal.id },
        },
      });
      if (safetyOrder !== null) {
        catalogFixture.evaluateCommand = evaluateCommand;
        const trustedPolicyIdentity: ApprovedPolicyIdentity = {
          policyRef: 'policy.draft-safety-order-fixture', policyVersion: '1',
          ruleRef: 'rule.draft-safety-order-fixture', ruleVersion: '1',
        };
        const hold = () => enterSafetyHold(appPool, {
          accountId: f.manager.accountId, personId: f.manager.personId, caseId: f.caseId,
          idempotencyKey: crypto.randomUUID(), expectedCaseVersion: caseVersion,
          trustedPolicyIdentity,
          decision: runSafetyPrecheck({
            case: { caseId: f.caseId, status: 'OPEN', version: caseVersion },
            trustedPolicyIdentity,
            approvedEvaluation: {
              outcome: 'HOLD_REQUIRED', ...trustedPolicyIdentity,
              riskCategoryRef: 'DRAFT_SAFETY_ORDER',
              evidenceRefs: [{ kind: 'EVIDENCE', ref: 'draft-safety-order-fixture' }],
            },
          }),
        });

        const familyLock = (tx: pg.PoolClient) => tx.query(
          'SELECT id FROM families WHERE id=$1 FOR UPDATE', [f.familyId],
        );
        if (safetyOrder === 'HOLD_FIRST') publications.suspend(exactDefinition.definitionId);
        const [held, selected] = await (safetyOrder === 'HOLD_FIRST'
          ? runInObservedLockOrder(familyLock, hold, () => selectIntervention())
          : runInObservedLockOrder(familyLock, () => selectIntervention(), hold)
            .then(([draft, safety]) => [safety, draft] as const)).finally(() => {
          if (safetyOrder === 'HOLD_FIRST') publications.resume(exactDefinition.definitionId);
        });

        expect(held).toMatchObject({ status: 200, body: { status: 'SAFETY_HOLD' } });
        expect(selected.statusCode, selected.body).toBe(safetyOrder === 'HOLD_FIRST' ? 409 : 201);
        if (safetyOrder === 'HOLD_FIRST') {
          expect(selected.json()).toMatchObject({ code: 'SAFETY_HOLD_BLOCKED' });
        }
        const { rows: [effects] } = await admin.query(
          `SELECT
             (SELECT count(*)::int FROM intervention_instances WHERE case_id=$1) AS selections,
             (SELECT count(*)::int FROM idempotency_keys WHERE actor_account_id=$2
              AND command_type='CASE_SELECT_INTERVENTION' AND idempotency_key=$3) AS receipts,
             (SELECT count(*)::int FROM business_audit_events WHERE family_id=$4
              AND event_type='INTERVENTION_ELIGIBILITY_EVALUATED') AS eligibility_audits`,
          [f.caseId, f.manager.accountId, selectionHeaders['idempotency-key'], f.familyId],
        );
        const committed = safetyOrder === 'DRAFT_FIRST' ? 1 : 0;
        expect(effects).toEqual({ selections: committed, receipts: committed, eligibility_audits: committed });
        expect((await selectIntervention()).statusCode).toBe(409);
        return;
      }
      const readDraftEffects = async () => (await admin.query(
        `SELECT
           ARRAY(SELECT to_jsonb(i) FROM intervention_instances i WHERE i.case_id=$1 ORDER BY i.id) AS selections,
           ARRAY(SELECT to_jsonb(p) FROM plan_versions p WHERE p.case_id=$1 ORDER BY p.id) AS drafts,
           ARRAY(SELECT to_jsonb(l) FROM plan_version_interventions l WHERE l.case_id=$1
                 ORDER BY l.plan_version_id, l.position) AS links,
           ARRAY(SELECT to_jsonb(a) FROM business_audit_events a WHERE a.family_id=$2 ORDER BY a.id) AS audits,
           ARRAY(SELECT to_jsonb(k) FROM idempotency_keys k WHERE k.actor_account_id=$3
                 AND k.command_type IN ('CASE_SELECT_INTERVENTION', 'CASE_PROPOSE_PLAN') ORDER BY k.id) AS receipts`,
        [f.caseId, f.familyId, f.manager.accountId],
      )).rows[0];

      if (scenario === draftScenarios[0] && segment === 'FULL') {
        const before = await readDraftEffects();
        catalogFixture.evaluateCommand = evaluateCommand;
        attestControlWindow = false;
        try {
          const denied = await selectIntervention();
          expect(denied.statusCode, denied.body).toBe(409);
          expect(denied.json()).toMatchObject({ code: 'ELIGIBILITY_UNVERIFIED' });
          expect(await readDraftEffects()).toEqual(before);
        } finally {
          attestControlWindow = true;
        }
      }

      if ('commitExpiry' in scenario) {
        const sessionExpires = scenario.commitExpiry.startsWith('SESSION_');
        let deadline: Date;
        if (sessionExpires) {
          const { rows: [clock] } = await admin.query<{ expires_at: Date }>(
            "SELECT date_trunc('second', clock_timestamp()) + interval '5 seconds' AS expires_at",
          );
          deadline = clock!.expires_at;
          // The release window stays open; only the session expires.
          expect(Date.parse(publication.proof.effectiveTo!)).toBeGreaterThan(deadline.getTime());
          const issuanceClock = vi.spyOn(Date, 'now').mockReturnValue(deadline.getTime() - 86_400_000);
          const session = await login(app, signInCode).finally(() => issuanceClock.mockRestore());
          Object.assign(selectionHeaders, auth(session.token));
        } else {
          // The real publication window is the deadline; the owner proof and the
          // ledger boundary therefore expire at exactly the same instant.
          deadline = new Date(publication.proof.effectiveTo!);
        }

        const before = await readDraftEffects();
        const expectExpired = async (response: Awaited<ReturnType<typeof selectIntervention>>) => {
          expect(await readDraftEffects()).toEqual(before);
          expect(response.statusCode, response.body).toBe(sessionExpires ? 401 : 409);
          expect(response.json()).toMatchObject({
            code: sessionExpires ? 'UNAUTHENTICATED' : 'ELIGIBILITY_UNVERIFIED',
          });
        };
        if (scenario.commitExpiry.endsWith('_BEFORE_SQL')) {
          const verifyRelease = catalogFixture.verifyReleaseSet;
          let verified = false;
          catalogFixture.verifyReleaseSet = async (scope, decisions, professionalOwner) => {
            const verifiedBasis = await verifyRelease(scope, decisions, professionalOwner);
            expect(verifiedBasis).toBe(true);
            const { rows: [timing] } = await admin.query<{ current: boolean }>(
              'SELECT clock_timestamp() < $1::timestamptz AS current', [deadline],
            );
            expect(timing?.current).toBe(true);
            await admin.query(
              'SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM ($1::timestamptz - clock_timestamp()))) + 0.02)',
              [deadline],
            );
            verified = true;
            return verifiedBasis;
          };
          const response = await selectIntervention();
          expect(verified, response.body).toBe(true);
          await expectExpired(response);
          return;
        }

        // The sequence survives rollback, so we can prove the real INSERT was
        // reached while authority was current and waited past the deadline.
        await admin.query(`
          CREATE SEQUENCE phase4_test_sql_expiry_observed;
          GRANT USAGE ON SEQUENCE phase4_test_sql_expiry_observed TO xiaoshuyin_migrator;
          CREATE FUNCTION phase4_test_cross_sql_expiry() RETURNS trigger LANGUAGE plpgsql AS $$
          DECLARE deadline timestamptz := TG_ARGV[0]::timestamptz;
          BEGIN
            IF clock_timestamp() >= deadline THEN
              RAISE EXCEPTION 'Fixture deadline reached before INSERT';
            END IF;
            PERFORM pg_sleep(EXTRACT(EPOCH FROM (deadline - clock_timestamp())) + 0.02);
            PERFORM nextval('phase4_test_sql_expiry_observed');
            RETURN NEW;
          END;
          $$;
        `);
        try {
          await admin.query(`
            CREATE TRIGGER phase4_test_cross_sql_expiry AFTER INSERT ON intervention_instances
            FOR EACH ROW WHEN (NEW.case_id = '${f.caseId}')
            EXECUTE FUNCTION phase4_test_cross_sql_expiry('${deadline.toISOString()}');
          `);
          try {
            const response = await selectIntervention();
            const { rows: [observation] } = await admin.query(
              'SELECT is_called FROM phase4_test_sql_expiry_observed',
            );
            expect(observation?.is_called, response.body).toBe(true);
            await expectExpired(response);
          } finally {
            await admin.query('DROP TRIGGER phase4_test_cross_sql_expiry ON intervention_instances');
          }
        } finally {
          await admin.query('DROP FUNCTION phase4_test_cross_sql_expiry(); DROP SEQUENCE phase4_test_sql_expiry_observed');
        }
        return;
      }

      if (sourceOrder !== null) {
        catalogFixture.evaluateCommand = evaluateCommand;
        const correct = () => answerParentAssessment(f, 'NO', caseVersion, f.assessmentRevision!);
        const familyLock = (tx: pg.PoolClient) => tx.query(
          'SELECT id FROM families WHERE id=$1 FOR UPDATE', [f.familyId],
        );
        const [corrected, selected] = sourceOrder === 'CORRECT_FIRST'
          ? await runInObservedLockOrder(familyLock, correct, () => selectIntervention())
          : await runInObservedLockOrder(familyLock, () => selectIntervention(), correct)
              .then(([draft, correction]) => [correction, draft] as const);

        expect(corrected.statusCode, corrected.body).toBe(200);
        expect(selected.statusCode, selected.body).toBe(sourceOrder === 'CORRECT_FIRST' ? 409 : 201);
        const { rows: [activeGoal] } = await admin.query(
          'SELECT review_state, confirmation_state FROM goals WHERE case_id=$1 AND goal_id=$2 AND version=$3',
          [f.caseId, goal.id, goal.version],
        );
        expect(activeGoal).toEqual({ review_state: 'NEEDS_REVIEW', confirmation_state: 'CONFIRMED' });
        const effects = await readDraftEffects();
        const committed = sourceOrder === 'DRAFT_FIRST' ? 1 : 0;
        expect(effects.selections).toHaveLength(committed);
        expect(effects.receipts).toHaveLength(committed);
        expect(effects.audits.filter((event: { event_type: string }) =>
          event.event_type === 'INTERVENTION_ELIGIBILITY_EVALUATED')).toHaveLength(committed);
        const replay = await selectIntervention();
        expect(replay.statusCode, replay.body).toBe(409);
        selectionHeaders['idempotency-key'] = crypto.randomUUID();
        selectionHeaders['if-match'] = `"case-v${corrected.json().caseVersion}"`;
        const next = await selectIntervention();
        expect(next.statusCode, next.body).toBe(409);
        expect(next.json()).toMatchObject({ code: 'GOAL_NOT_CURRENT' });
        expect(await readDraftEffects()).toEqual(effects);
        return;
      }

      if (consentOrder !== null) {
        catalogFixture.evaluateCommand = evaluateCommand;
        const revoke = () => revokeConsent(app, f.manager.token, crypto.randomUUID(), f.consentId!);
        const goalLock = (tx: pg.PoolClient) => tx.query(
          'SELECT goal_id FROM goals WHERE case_id=$1 AND goal_id=$2 AND version=$3 FOR UPDATE',
          [f.caseId, goal.id, goal.version],
        );
        const [revoked, selected] = consentOrder === 'REVOKE_FIRST'
          ? await runInObservedLockOrder(goalLock, revoke, () => selectIntervention())
          : await runInObservedLockOrder(goalLock, () => selectIntervention(), revoke)
              .then(([draft, revocation]) => [revocation, draft] as const);

        expect(revoked.statusCode, revoked.body).toBe(200);
        expect(revoked.json()).toMatchObject({ decision: 'REVOKED', version: 2 });
        expect(selected.statusCode, selected.body).toBe(consentOrder === 'REVOKE_FIRST' ? 409 : 201);
        if (consentOrder === 'REVOKE_FIRST') expect(selected.json()).toMatchObject({ code: 'GOAL_NOT_CURRENT' });
        const { rows: [activeGoal] } = await admin.query(
          'SELECT review_state, confirmation_state FROM goals WHERE case_id=$1 AND goal_id=$2 AND version=$3',
          [f.caseId, goal.id, goal.version],
        );
        expect(activeGoal).toEqual({ review_state: 'NEEDS_REVIEW', confirmation_state: 'CONFIRMED' });
        const effects = await readDraftEffects();
        const committed = consentOrder === 'DRAFT_FIRST' ? 1 : 0;
        expect(effects.selections).toHaveLength(committed);
        expect(effects.receipts).toHaveLength(committed);
        expect(effects.audits.filter((event: { event_type: string }) =>
          event.event_type === 'INTERVENTION_ELIGIBILITY_EVALUATED')).toHaveLength(committed);
        const replay = await selectIntervention();
        expect(replay.statusCode, replay.body).toBe(409);
        expect(replay.json()).toMatchObject({ code: 'GOAL_NOT_CURRENT' });
        expect(await readDraftEffects()).toEqual(effects);
        return;
      }

      if (keyOrder !== null) {
        const keyId = 'tc09-' + crypto.randomUUID();
        const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
        const provisioningUrl = new URL(process.env.TEST_ADMIN_DATABASE_URL!);
        provisioningUrl.searchParams.set('application_name', keyId);
        const provision = (action: 'install' | 'retire') => promisify(execFile)(
          process.execPath, ['db/operations/provision-caregiver-draft-commit-key.mjs', action], {
            env: {
              ...process.env,
              CAREGIVER_DRAFT_COMMIT_PROVISIONING_DATABASE_URL: provisioningUrl.href,
              CAREGIVER_DRAFT_COMMIT_KEY_ID: keyId,
              CAREGIVER_DRAFT_COMMIT_KEY: secret,
              CAREGIVER_DRAFT_COMMIT_ACCEPT_UNTIL: new Date(Date.now() - 60_000).toISOString(),
            },
          },
        );
        await provision('install');
        if (keyOrder === 'DRAFT_FIRST') {
          // A live finite key must permit a correctly capped credential and
          // still serialize the real retirement through physical settlement.
          await admin.query(
            "UPDATE app.caregiver_draft_commit_keys SET accept_until=clock_timestamp()+interval '18 seconds' WHERE key_id=$1",
            [keyId],
          );
        }
        vi.stubEnv('CAREGIVER_DRAFT_COMMIT_KEY_ID', keyId);
        vi.stubEnv('CAREGIVER_DRAFT_COMMIT_KEY', secret);

        catalogFixture.evaluateCommand = evaluateCommand;
        const before = await readDraftEffects();
        if (keyOrder === 'RETIRE_FIRST') {
          const barrier = await admin.connect();
          let selection: ReturnType<typeof selectIntervention> | undefined;
          try {
            await barrier.query('BEGIN');
            await barrier.query('SELECT id FROM cases WHERE id=$1 FOR UPDATE', [f.caseId]);
            const { rows: [backend] } = await barrier.query('SELECT pg_backend_pid() AS pid');
            selection = selectIntervention();
            await Promise.race([
              selection.then(result => { throw new Error(`Selection bypassed the Case lock: ${result.statusCode}`); }),
              vi.waitFor(async () => {
                const { rowCount } = await admin.query(
                  'SELECT 1 FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))',
                  [backend.pid],
                );
                expect(rowCount).toBe(1);
              }, { interval: 20, timeout: 3000 }),
            ]);
            await provision('retire');
            await barrier.query('COMMIT');
            const denied = await selection;
            expect(denied.statusCode, denied.body).toBe(500);
            expect(denied.json()).toEqual({ code: 'INTERNAL_ERROR', message: 'An internal error occurred' });
            expect(await readDraftEffects()).toEqual(before);
          } finally {
            await barrier.query('ROLLBACK');
            barrier.release();
            await Promise.allSettled([selection]);
            vi.unstubAllEnvs();
          }
          return;
        }
        const atBoundary = Promise.withResolvers<void>();
        const resumeDraft = Promise.withResolvers<void>();
        const verifyRelease = catalogFixture.verifyReleaseSet!;
        let releaseChecks = 0;
        catalogFixture.verifyReleaseSet = async (...args) => {
          if (++releaseChecks === 2) {
            atBoundary.resolve();
            await resumeDraft.promise;
          }
          return verifyRelease(...args);
        };

        const selection = selectIntervention();
        let retirement: ReturnType<typeof provision> | undefined;
        try {
          await Promise.race([
            atBoundary.promise,
            selection.then((response) => {
              throw new Error(`Selection completed before reaching the key ordering boundary: ${response.statusCode}`);
            }),
          ]);
          retirement = provision('retire');
          await Promise.race([
            retirement.then(() => { throw new Error('Retirement finished while the verifier held the key lock'); }),
            vi.waitFor(async () => {
              const { rowCount } = await admin.query(
                `SELECT 1 FROM pg_stat_activity
                 WHERE application_name=$1 AND cardinality(pg_blocking_pids(pid)) > 0`,
                [keyId],
              );
              expect(rowCount).toBe(1);
            }, { interval: 20, timeout: 3000 }),
          ]);
          resumeDraft.resolve();
          const accepted = await selection;
          expect(accepted.statusCode, accepted.body).toBe(201);
          await retirement;
          const committed = await readDraftEffects();
          expect(committed.selections).toHaveLength(1);
          expect(committed.receipts).toHaveLength(1);
          const replay = await selectIntervention();
          expect(replay.statusCode, replay.body).toBe(201);
          expect(replay.json()).toEqual(accepted.json());
          selectionHeaders['idempotency-key'] = crypto.randomUUID();
          const denied = await selectIntervention();
          expect(denied.statusCode, denied.body).toBe(500);
          expect(await readDraftEffects()).toEqual(committed);
        } finally {
          resumeDraft.resolve();
          await Promise.allSettled([selection, retirement]);
          vi.unstubAllEnvs();
        }
        return;
      }

      const expectDraftRollback = async (
        table: string, rowScope: string, request: () => ReturnType<typeof selectIntervention>,
      ) => {
        const before = await readDraftEffects();
        await admin.query(`
          CREATE FUNCTION phase4_test_fail_draft_insert() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            RAISE EXCEPTION 'Phase 4 rollback fixture: %', TG_TABLE_NAME;
          END;
          $$`);
        try {
          await admin.query(`
            CREATE TRIGGER phase4_test_fail_draft_insert AFTER INSERT ON ${table}
            FOR EACH ROW WHEN (${rowScope}) EXECUTE FUNCTION phase4_test_fail_draft_insert()`);
          try {
            const failed = await request();
            expect(failed.statusCode, `${table}: ${failed.body}`).toBe(500);
            expect(failed.json()).toEqual({ code: 'INTERNAL_ERROR', message: 'An internal error occurred' });
            expect(await readDraftEffects(), table).toEqual(before);
          } finally {
            await admin.query(`DROP TRIGGER phase4_test_fail_draft_insert ON ${table}`);
          }
        } finally {
          await admin.query('DROP FUNCTION phase4_test_fail_draft_insert()');
        }
      };

      const ordinaryDraft = fixedReviewDay ? guardianEvidence !== null : !('activation' in scenario);
      const ownsSelectionRejections = !ordinaryDraft || segment === 'SELECTION_REJECTIONS';
      catalogFixture.evaluateCommand = evaluateCommand;
      if (ownsSelectionRejections) {
      publications.suspend(exactDefinition.definitionId);
      try {
        const defaultSelect = await selectIntervention();
        expect(defaultSelect.statusCode, defaultSelect.body).toBe(409);
        expect(defaultSelect.json()).toMatchObject({ code: 'ELIGIBILITY_UNVERIFIED' });
        selectionHeaders['if-match'] = `"case-v${caseVersion + 1}"`;
        const staleWithoutPublication = await selectIntervention();
        expect(staleWithoutPublication.statusCode, staleWithoutPublication.body).toBe(409);
        expect(staleWithoutPublication.json().code).toBe('STALE_CASE_VERSION');
      } finally {
        selectionHeaders['if-match'] = `"case-v${caseVersion}"`;
        publications.resume(exactDefinition.definitionId);
      }
      catalogFixture.evaluateCommand = evaluateCommand;
      catalogFixture.releases.push({ ...exactDefinition, scenePackageVersion: 'v1' });
      const ambiguous = await selectIntervention();
      expect(ambiguous.statusCode, ambiguous.body).toBe(409);
      expect(ambiguous.json()).toMatchObject({ code: 'ELIGIBILITY_UNVERIFIED' });
      catalogFixture.releases.pop();
      vi.stubEnv('CAREGIVER_DRAFT_COMMIT_KEY_ID', '');
      vi.stubEnv('CAREGIVER_DRAFT_COMMIT_KEY', '');
      try {
        const missingCredential = await selectIntervention();
        expect(missingCredential.statusCode, missingCredential.body).toBe(500);
        expect(missingCredential.json()).toEqual({ code: 'INTERNAL_ERROR', message: 'An internal error occurred' });
      } finally {
        vi.unstubAllEnvs();
      }
      const writesWithoutCredential = await admin.query(
        'SELECT 1 FROM intervention_instances WHERE case_id=$1', [f.caseId],
      );
      expect(writesWithoutCredential.rowCount).toBe(0);
      if (!fixedReviewDay) {
        const observedWrites = async () => (await admin.query(
          `SELECT
             (SELECT count(*)::int FROM intervention_instances WHERE case_id=$1) AS selections,
             (SELECT count(*)::int FROM plan_versions WHERE case_id=$1) AS drafts,
             (SELECT count(*)::int FROM business_audit_events WHERE family_id=$2) AS audits,
             (SELECT count(*)::int FROM idempotency_keys WHERE actor_account_id=$3
               AND command_type='CASE_SELECT_INTERVENTION' AND idempotency_key=$4) AS receipts`,
          [f.caseId, f.familyId, f.manager.accountId, selectionHeaders['idempotency-key']],
        )).rows[0];
        const beforeDenied = await observedWrites();
        const expiringKeyId = 'test-expiring-' + crypto.randomUUID();
        const expiringKey = Buffer.from(crypto.getRandomValues(new Uint8Array(32)));
        await admin.query(
          "INSERT INTO app.caregiver_draft_commit_keys (key_id,secret,accept_until) " +
          "VALUES ($1,$2,clock_timestamp() + interval '10 seconds')",
          [expiringKeyId, expiringKey],
        );
        await expect(withRlsTransaction(appPool, {
          accountId: f.manager.accountId, personId: f.manager.personId, familyId: f.familyId, purpose: 'FAMILY_MANAGEMENT',
        }, tx => tx.query(
          'SELECT app.lock_caregiver_protected_write_key($1,$2,$3,NULL,$4)',
          [expiringKeyId, 'CASE_SELECT_INTERVENTION', f.caseId, Buffer.alloc(32)],
        ))).rejects.toMatchObject({ code: '42501', message: 'CAREGIVER_PROTECTED_WRITE_LOCK_UNAVAILABLE' });
        vi.stubEnv('CAREGIVER_DRAFT_COMMIT_KEY_ID', expiringKeyId);
        vi.stubEnv('CAREGIVER_DRAFT_COMMIT_KEY', expiringKey.toString('hex'));
        const query = pg.Client.prototype.query;
        let verifierRejection: unknown;
        const verifier = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (
          this: pg.Client, ...args: Parameters<typeof query>
        ) {
          const [statement, parameters] = args;
          if (typeof statement === 'string' && statement.includes('app.commit_caregiver_draft(') &&
              Array.isArray(parameters) && parameters[0] === expiringKeyId) {
            const original = JSON.parse(parameters[1]);
            const oldSignerDeadline = new Date(Date.parse(original.issuedAt) + 30_000).toISOString();
            expect(Date.parse(oldSignerDeadline)).toBeGreaterThan(Date.parse(original.expiresAt));
            const payload = JSON.stringify({ ...original, expiresAt: oldSignerDeadline });
            const mac = createHmac('sha256', expiringKey)
              .update(original.protocol + ':' + expiringKeyId + ':' + payload).digest();
            return query.call(this, statement, [expiringKeyId, payload, mac]).catch((error: unknown) => {
              verifierRejection = error;
              throw error;
            }) as never;
          }
          return Reflect.apply(query, this, args);
        } as typeof query);
        try {
          const beyondKeyCutoff = await selectIntervention();
          expect(beyondKeyCutoff.statusCode, beyondKeyCutoff.body).toBe(500);
          expect(beyondKeyCutoff.json()).toMatchObject({ code: 'INTERNAL_ERROR' });
          expect(verifierRejection).toMatchObject({ code: '42501', message: 'CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID' });
        } finally {
          verifier.mockRestore();
          vi.unstubAllEnvs();
        }
        expect(await observedWrites()).toEqual(beforeDenied);

        const verifyRelease = catalogFixture.verifyReleaseSet!;
        let releaseChecks = 0;
        catalogFixture.verifyReleaseSet = (...args) =>
          ++releaseChecks === 1 ? verifyRelease(...args) : Promise.resolve(false);
        try {
          const withdrawalDuringWrite = await selectIntervention();
          expect(withdrawalDuringWrite.statusCode, withdrawalDuringWrite.body).toBe(409);
          expect(withdrawalDuringWrite.json()).toMatchObject({ code: 'ELIGIBILITY_UNVERIFIED' });
        } finally {
          catalogFixture.verifyReleaseSet = verifyRelease;
        }
        expect(releaseChecks).toBe(2);
        expect(await observedWrites()).toEqual(beforeDenied);

        const { rows: [deadline] } = await admin.query<{ expiry: Date }>(
          "SELECT date_trunc('second', clock_timestamp()) + interval '3 seconds' AS expiry",
        );
        const expiry = deadline!.expiry.toISOString();
        // A real short-window republication of the same definition shadows the
        // earlier approval in the ledger, so both the witness proof and the
        // ledger boundary carry the same near deadline.
        const expiringPublication = await publishProtectedIntervention(
          { admin, pool: appPool, login: (label) => login(app, label) },
          {
            definition: exactDefinition,
            semantic: publication.semantic,
            scenePackageVersion: 'v1',
            approval: { effectiveTo: expiry },
          },
        );
        const removeExpiringPublication = publications.add(expiringPublication);
        let provisionalSelectionSeen = false;
        let expiringReleaseChecks = 0;
        catalogFixture.evaluate = async (tx, input, adapters, authority, inclusion, boundary, scope) => {
          if (expiringReleaseChecks === 1) {
            const provisional = await tx.query('SELECT id FROM intervention_instances WHERE case_id=$1', [f.caseId]);
            provisionalSelectionSeen = provisional.rowCount === 1;
          }
          return fixturePreview(tx, input, adapters, authority, inclusion, boundary, scope);
        };
        catalogFixture.evaluateCommand = evaluateCommand;
        catalogFixture.verifyReleaseSet = async (scope, decisions, professionalOwner?: unknown) => {
          if (++expiringReleaseChecks === 2) {
            expect(decisions[0]?.approvalProvenance?.effectiveTo).toBe(expiry);
            // Cross the actual release boundary during final revalidation,
            // after the first check allowed the in-transaction write.
            await admin.query(
              "SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM ($1::timestamptz - clock_timestamp()))) + 0.02)",
              [expiry],
            );
            // Reproduce a process clock trailing PostgreSQL only while the
            // real release owner compares the same fixture deadline.
            const processClock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(expiry) - 1);
            try {
              return await baseVerify(scope, decisions, professionalOwner);
            } finally {
              processClock.mockRestore();
            }
          }
          return baseVerify(scope, decisions, professionalOwner);
        };
        try {
          const expiredWhileRevalidating = await selectIntervention();
          expect(expiredWhileRevalidating.statusCode, expiredWhileRevalidating.body).toBe(409);
          expect(expiredWhileRevalidating.json()).toMatchObject({ code: 'ELIGIBILITY_UNVERIFIED' });
        } finally {
          catalogFixture.evaluate = fixturePreview;
          catalogFixture.evaluateCommand = evaluateCommand;
          catalogFixture.verifyReleaseSet = verifyRelease;
          removeExpiringPublication();
        }
        expect(expiringReleaseChecks).toBe(2);
        expect(provisionalSelectionSeen).toBe(true);
        expect(await observedWrites()).toEqual(beforeDenied);
      }
      if (!fixedReviewDay) {
        const beforeSessionExpiry = await readDraftEffects();
        const { rows: [clock] } = await admin.query<{ expires_at: Date }>(
          "SELECT date_trunc('second', clock_timestamp()) + interval '6 seconds' AS expires_at",
        );
        const sessionDeadline = clock!.expires_at;
        expect(Date.parse(publication.proof.effectiveTo!)).toBeGreaterThan(sessionDeadline.getTime());
        // Only issuance time is synthetic. The ordinary login route creates
        // its own session, then all requests and deadline checks use real clocks.
        const issueClock = vi.spyOn(Date, 'now').mockReturnValue(sessionDeadline.getTime() - 86_400_000);
        const shortLogin = await app.inject({
          method: 'POST', url: '/api/v1/auth/wechat', payload: { code: signInCode },
        }).finally(() => issueClock.mockRestore());
        expect(shortLogin.statusCode).toBe(200);
        const shortSession = shortLogin.json();
        expect(shortSession).toMatchObject({
          accountId: f.manager.accountId, person: { id: f.manager.personId },
          expiresAt: sessionDeadline.toISOString(),
        });
        Object.assign(selectionHeaders, auth(shortSession.sessionToken));
        const verifyRelease = catalogFixture.verifyReleaseSet!;
        let releaseChecks = 0;
        let provisionalSelectionSeen = false;
        catalogFixture.evaluate = async (tx, input, adapters, authority, inclusion, boundary, scope) => {
          if (releaseChecks === 1) {
            const { rows: [observed] } = await tx.query(
              `SELECT count(*)::int AS selections, clock_timestamp() < $2::timestamptz AS session_live
               FROM intervention_instances WHERE case_id=$1`, [f.caseId, sessionDeadline],
            );
            expect(observed).toEqual({ selections: 1, session_live: true });
            provisionalSelectionSeen = true;
          }
          return fixturePreview(tx, input, adapters, authority, inclusion, boundary, scope);
        };
        catalogFixture.verifyReleaseSet = async (scope, decisions, professionalOwner?: unknown) => {
          if (++releaseChecks === 2) {
            expect(decisions[0]?.approvalProvenance?.effectiveTo).toBe(publication.proof.effectiveTo);
            await admin.query(
              "SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM ($1::timestamptz - clock_timestamp()))) + 0.02)",
              [sessionDeadline],
            );
          }
          return verifyRelease(scope, decisions, professionalOwner);
        };
        try {
          const expired = await selectIntervention();
          expect(expired.statusCode, expired.body).toBe(401);
          expect(expired.json()).toMatchObject({ code: 'UNAUTHENTICATED' });
        } finally {
          catalogFixture.evaluate = fixturePreview;
          catalogFixture.verifyReleaseSet = verifyRelease;
        }
        expect(releaseChecks).toBe(2);
        expect(provisionalSelectionSeen).toBe(true);
        expect(await readDraftEffects()).toEqual(beforeSessionExpiry);
        f.manager = await login(app, signInCode);
        Object.assign(selectionHeaders, auth(f.manager.token));
      }
      if (!fixedReviewDay) {
        await expectDraftRollback('intervention_instances', 'TRUE', selectIntervention);
      }
      }
      if (segment === 'SELECTION_REJECTIONS') return;
      const [select, doubleSelection] = await Promise.all([selectIntervention(), selectIntervention()]);
      for (const result of [select, doubleSelection]) expect(result.statusCode, result.body).toBe(201);
      expect(doubleSelection.json()).toEqual(select.json());
      const uppercaseSelectionReplay = await selectIntervention(true);
      expect(uppercaseSelectionReplay.statusCode, uppercaseSelectionReplay.body).toBe(201);
      expect(uppercaseSelectionReplay.json()).toEqual(select.json());

      const proposalVersion = select.json().caseVersion as number;
      const reviewAt = new Date(Date.now() + (fixedReviewDay ? 7.5 : 8) * 86400000).toISOString();
      const proposalHeaders = { ...commandHeaders(f.manager.token), 'if-match': `"case-v${proposalVersion}"` };
      const propose = (payloadReviewAt: string, headers = proposalHeaders, exactGoal = goal, predecessorPlanVersionId?: string, uppercase = false, selectionId = select.json().interventionInstanceId) => app.inject({
        method: 'POST', url: `/api/v1/cases/${f.caseId}/plans/propose`, headers,
        payload: {
          interventionInstanceId: uppercase ? selectionId.toUpperCase() : selectionId,
          goal: exactGoal,
          caregiverExecution: { triggerOrCadence: 'Every evening', burden: 'One minute', barrierPlan: 'Use a written cue' },
          reviewAt: payloadReviewAt,
          predecessorPlanVersionId,
        },
      });
      publications.suspend(exactDefinition.definitionId);
      try {
        const defaultProposal = await propose(reviewAt);
        expect(defaultProposal.statusCode, defaultProposal.body).toBe(409);
        expect(defaultProposal.json()).toMatchObject({ code: 'ELIGIBILITY_UNVERIFIED' });
        const staleWithoutPublication = await propose(reviewAt, {
          ...proposalHeaders, 'if-match': `"case-v${proposalVersion + 1}"`,
        });
        expect(staleWithoutPublication.statusCode, staleWithoutPublication.body).toBe(409);
        expect(staleWithoutPublication.json().code).toBe('STALE_CASE_VERSION');
      } finally {
        publications.resume(exactDefinition.definitionId);
      }
      catalogFixture.evaluateCommand = evaluateCommand;
      const [draft, doubleProposal] = await Promise.all([propose(reviewAt), propose(reviewAt)]);
      for (const result of [draft, doubleProposal]) expect(result.statusCode, result.body).toBe(201);
      expect(doubleProposal.json()).toEqual(draft.json());
      const { rows: [uniqueWrites] } = await admin.query(
        `SELECT
           (SELECT array_agg(id) FROM intervention_instances WHERE case_id=$1) AS selected_ids,
           (SELECT array_agg(id) FROM plan_versions WHERE case_id=$1) AS draft_ids,
           (SELECT count(*)::int FROM idempotency_keys WHERE actor_account_id=$2
             AND command_type='CASE_SELECT_INTERVENTION' AND idempotency_key=$3) AS selection_receipts,
           (SELECT count(*)::int FROM idempotency_keys WHERE actor_account_id=$2
             AND command_type='CASE_PROPOSE_PLAN' AND idempotency_key=$4) AS draft_receipts`,
        [f.caseId, f.manager.accountId, selectionHeaders['idempotency-key'], proposalHeaders['idempotency-key']],
      );
      expect(uniqueWrites).toEqual({
        selected_ids: [select.json().interventionInstanceId], draft_ids: [draft.json().id],
        selection_receipts: 1, draft_receipts: 1,
      });
      expect(draft.json()).toMatchObject({
        status: 'DRAFT', planFormat: 'ACTION_PLAN', ownerPersonId: f.manager.personId,
        reviewAt, rationale: expect.any(String), confirmation: null, followup: null,
        tasks: [expect.objectContaining({ ownerPersonId: f.manager.personId, requiredCollaboratorPersonIds: [] })],
      });
      if ('activation' in scenario) {
        let exactDraft = draft.json();
        let caseVersion = proposalVersion;
        const activationHeaders = () => ({ ...commandHeaders(f.manager.token), 'if-match': `"case-v${caseVersion}"` });
        const exactIntent = () => ({ version: exactDraft.version, contentHash: exactDraft.contentHash });
        const answer = (value: string, headers = activationHeaders(), version = exactDraft) => app.inject({
          method: 'POST', url: `/api/v1/plans/${version.id}/feasibility`, headers,
          payload: { version: version.version, contentHash: version.contentHash,
            answer: value, constraintNote: 'Evenings work for me.' },
        });
        const confirm = (headers = activationHeaders(), intent = exactIntent()) => app.inject({
          method: 'POST', url: `/api/v1/plans/${exactDraft.id}/confirm`, headers,
          payload: { ...intent, decision: 'CONFIRM' },
        });
        const read = (token = f.manager.token, id = exactDraft.id) => app.inject({
          method: 'GET', url: `/api/v1/plans/${id}`, headers: auth(token),
        });
        const selectAnother = () => app.inject({
          method: 'POST', url: `/api/v1/cases/${f.caseId}/interventions/${definition.interventionCode}/select`,
          headers: activationHeaders(), payload: { release: exactDefinition, goal },
        });
        const effects = async () => (await admin.query(
          `SELECT c.phase,c.version,v.status,v.review_state,v.content_hash,r.parent_confirmation,i.review_state AS intervention_review_state,
             (SELECT count(*)::int FROM tasks WHERE plan_version_id=v.id) AS tasks,
             (SELECT count(*)::int FROM case_followup_schedules WHERE plan_version_id=v.id) AS schedules,
             (SELECT count(*)::int FROM pgboss.job j JOIN case_followup_schedules s
                 ON j.data->>'scheduleId'=s.id::text AND j.name='caregiver-followup'
                 WHERE s.plan_version_id=v.id) AS jobs,
             (SELECT count(*)::int FROM business_audit_events WHERE resource_id=c.id
                 AND event_type='CAREGIVER_PLAN_ACTIVATED') AS audits,
             (SELECT count(*)::int FROM case_events WHERE case_id=c.id
                 AND event_type='CAREGIVER_PLAN_ACTIVATED') AS events
             FROM cases c JOIN plan_versions v ON v.case_id=c.id
             LEFT JOIN app.caregiver_plan_version_validation r ON r.plan_version_id=v.id
             JOIN intervention_instances i ON i.id=v.intervention_instance_id
             WHERE v.id=$1`, [exactDraft.id],
        )).rows[0];
        const expectNoActivation = async () => expect(await effects()).toMatchObject({
          phase: 'PLANNING', version: caseVersion, parent_confirmation: null, intervention_review_state: 'NEEDS_REVIEW',
          tasks: 0, schedules: 0, jobs: 0, audits: 0, events: 0,
        });

        expect((await confirm()).statusCode).toBe(409);
        const noProofHeaders = activationHeaders();
        const unknown = await answer('CAN_EXECUTE', noProofHeaders);
        expect(unknown.statusCode, unknown.body).toBe(200);
        expect(unknown.json()).toMatchObject({ ...exactIntent(), answer: 'CAN_EXECUTE', outcome: 'UNVERIFIED',
          reasonCodes: ['PROTECTIVE_CONDITION_UNVERIFIED'], constraintNote: 'Evenings work for me.' });
        expect((await read()).json()).toMatchObject({ status: 'DRAFT', feasibility: unknown.json(), confirmation: null });
        expect((await answer('CAN_EXECUTE', noProofHeaders)).json()).toEqual(unknown.json());
        expect((await confirm()).statusCode).toBe(409);
        await expectNoActivation();

        let conditionState: 'PASS' | 'BLOCK' = 'PASS';
        let proofVersion = 1;
        let protectiveExpiry: Date | undefined;
        let waitForExpiry: Date | undefined;
        let reachedExpiryFixture = false;
        let readThenExpiredXid: string | undefined;
        const expiresAfterRead = scenario.activation === 'EXPIRY_GET_PROTECTION_AFTER_READ';
        catalogFixture.resolveProtectiveFacts = async (tx, input) => {
          if (waitForExpiry && !expiresAfterRead) {
            const { rows: [clock] } = await tx.query<{ still_current: boolean }>(
              'SELECT clock_timestamp() < $1::timestamptz AS still_current', [waitForExpiry],
            );
            expect(clock?.still_current).toBe(true);
            await tx.query(
              "SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM ($1::timestamptz - clock_timestamp()))) + 0.03)",
              [waitForExpiry],
            );
            reachedExpiryFixture = true;
          }
          expect(input).toMatchObject({
            familyId: f.familyId, caseId: f.caseId, personId: f.manager.personId, goalId: goal.id,
          });
          const sourceAvailable = await readIsolatedProtectedGoal(tx, input, protectiveExpiry?.toISOString() ?? null,
            waitForExpiry && !expiresAfterRead ? plan => expect(JSON.stringify(plan)).toMatch(
              /"Relation Name":"goals"[^}]*"Actual Loops":0/,
            ) : undefined);
          if (waitForExpiry && expiresAfterRead) {
            expect(sourceAvailable).toBe(true);
            const { rows: [transaction] } = await tx.query<{ xid: string }>('SELECT pg_current_xact_id()::text AS xid');
            readThenExpiredXid = transaction!.xid;
            await tx.query(
              "SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM ($1::timestamptz - clock_timestamp()))) + .03)",
              [waitForExpiry],
            );
            reachedExpiryFixture = true;
          } else if (waitForExpiry) expect(sourceAvailable).toBe(false);
          if (!sourceAvailable) return null;
          return input.conditions.map((condition, position) => ({
            position, condition, state: conditionState, revisionRef: `fixture:current-goal-protection:${proofVersion}:${position}`,
            validUntil: protectiveExpiry?.toISOString() ?? null,
          }));
        };
        const isProofExpiry = scenario.activation === 'EXPIRY_GET_PROTECTION' || expiresAfterRead || scenario.activation === 'EXPIRY_QUEUE' ||
          scenario.activation === 'EXPIRY_VALIDATION_LOCK';
        let expiry = expiringActivationRelease ? commitDeadline : undefined;
        if (isProofExpiry) {
          const { rows: [clock] } = await admin.query<{ expires_at: Date }>(
            "SELECT clock_timestamp() + interval '5 seconds' AS expires_at",
          );
          expiry = clock!.expires_at;
          protectiveExpiry = expiry;
        }

        const readinessHeaders = activationHeaders();
        const ready = await answer('CAN_EXECUTE', readinessHeaders);
        expect(ready.statusCode, ready.body).toBe(200);
        expect(ready.json()).toMatchObject({ outcome: 'READY_TO_CONFIRM', reasonCodes: [] });
        expect((await read()).json()).toMatchObject({ status: 'PENDING_CONFIRMATION', feasibility: ready.json() });
        await expectNoActivation();

        if (scenario.activation === 'EXPIRY_VALIDATION_LOCK') {
          const blocker = await admin.connect();
          const before = await effects();
          const launch = activationHeaders();
          let pending: ReturnType<typeof confirm> | undefined;
          try {
            await blocker.query('BEGIN');
            const { rows: [held] } = await blocker.query<{ pid: number }>(
              'SELECT pg_backend_pid() AS pid FROM app.caregiver_plan_version_validation WHERE plan_version_id=$1 FOR UPDATE',
              [exactDraft.id],
            );
            expect(held).toBeDefined();
            pending = confirm(launch);
            await vi.waitFor(async () => {
              const { rowCount } = await admin.query(
                `SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))
                  AND query LIKE '%app.commit_caregiver_plan_validation%'`,
                [held!.pid],
              );
              expect(rowCount).toBe(1);
            }, { timeout: 3200, interval: 15 });
            await blocker.query(
              "SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM ($1::timestamptz - clock_timestamp()))) + .025)",
              [expiry],
            );
            await blocker.query('COMMIT');
            const result = await pending;
            expect(result.statusCode, result.body).toBe(409);
            expect(result.json().code).toBe('PLAN_EXECUTION_BASIS_UNAVAILABLE');
            expect(await effects()).toEqual(before);
          } finally {
            await blocker.query('ROLLBACK');
            blocker.release();
            await Promise.allSettled([pending]);
          }
          return;
        }

        if (scenario.activation === 'EXPIRY_QUEUE' || scenario.activation === 'EXPIRY_QUEUE_SIGNATURE_ONLY') {
          const signatureOnly = scenario.activation === 'EXPIRY_QUEUE_SIGNATURE_ONLY';
          const shortKeyId = signatureOnly ? 'test-queue-key-' + crypto.randomUUID() : '';
          const { rows: [queue] } = await admin.query<{ table_name: string }>(
            "SELECT table_name FROM pgboss.queue WHERE name='caregiver-followup'",
          );
          expect(queue?.table_name).toMatch(/^[a-z_0-9]+$/);
          const probe = 'aa_phase4_queue_deadline_test';
          await admin.query(`
            CREATE SEQUENCE public.${probe}_entered;
            CREATE FUNCTION public.${probe}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
              SET search_path=pg_catalog,pg_temp AS $fixture$
            DECLARE deadline timestamptz;
            BEGIN
              SELECT v.activation_use_until INTO STRICT deadline
                FROM public.case_followup_schedules s
                JOIN app.caregiver_plan_version_validation v ON v.plan_version_id=s.plan_version_id
               WHERE s.id::text=NEW.data->>'scheduleId' AND s.plan_version_id=TG_ARGV[0]::uuid;
              IF TG_ARGV[1] <> '' THEN
                SELECT accept_until INTO STRICT deadline
                  FROM app.caregiver_draft_commit_keys WHERE key_id=TG_ARGV[1];
              END IF;
              IF clock_timestamp() >= deadline THEN RAISE EXCEPTION 'queue reached too late'; END IF;
              PERFORM nextval('public.${probe}_entered');
              PERFORM pg_sleep(EXTRACT(EPOCH FROM deadline-clock_timestamp()) + .025);
              RETURN NEW;
            END $fixture$;
            CREATE TRIGGER ${probe} BEFORE INSERT ON pgboss.${queue!.table_name}
              FOR EACH ROW EXECUTE FUNCTION public.${probe}('${exactDraft.id}', '${shortKeyId}');
          `);
          try {
            const launch = activationHeaders();
            const before = await effects();
            if (signatureOnly) {
              const key = Buffer.from(crypto.getRandomValues(new Uint8Array(32)));
              await admin.query(
                "INSERT INTO app.caregiver_draft_commit_keys (key_id,secret,accept_until) VALUES ($1,$2,clock_timestamp()+interval '5 seconds')",
                [shortKeyId, key],
              );
              vi.stubEnv('CAREGIVER_DRAFT_COMMIT_KEY_ID', shortKeyId);
              vi.stubEnv('CAREGIVER_DRAFT_COMMIT_KEY', key.toString('hex'));
            }
            const query = pg.Client.prototype.query;
            let queueRejection: unknown;
            const observeQueue = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (
              this: pg.Client, ...args: Parameters<typeof query>
            ) {
              const [statement] = args;
              const text = typeof statement === 'string' ? statement : (statement as { text?: string })?.text;
              const result = Reflect.apply(query, this, args);
              if (!text?.includes(queue!.table_name) || !/insert into/i.test(text)) return result;
              return Promise.resolve(result).catch((error: unknown) => {
                queueRejection = error;
                throw error;
              }) as never;
            } as typeof query);
            const result = await confirm(launch).finally(() => observeQueue.mockRestore());
            expect((await admin.query(`SELECT is_called FROM public.${probe}_entered`)).rows[0]?.is_called).toBe(true);
            if (signatureOnly) {
              expect(result.statusCode, result.body).toBe(200);
              expect(result.json()).toMatchObject({ status: 'ACTIVE' });
              expect(await effects()).toMatchObject({ phase: 'EXECUTION', schedules: 1, jobs: 1, audits: 1, events: 1 });
              expect((await confirm(launch)).json()).toEqual(result.json());
            } else {
              expect(result.statusCode, result.body).toBe(500);
              expect(queueRejection).toMatchObject({ code: 'P4D02', message: 'CAREGIVER_FOLLOWUP_AUTHORITY_EXPIRED' });
              expect(await effects()).toEqual(before);
              expect((await admin.query(
                "SELECT 1 FROM idempotency_keys WHERE actor_account_id=$1 AND command_type='CASE_CONFIRM_PLAN' AND idempotency_key=$2",
                [f.manager.accountId, launch['idempotency-key']],
              )).rowCount).toBe(0);
            }
          } finally {
            if (signatureOnly) vi.unstubAllEnvs();
            await admin.query(`DROP TRIGGER ${probe} ON pgboss.${queue!.table_name};
              DROP FUNCTION public.${probe}(); DROP SEQUENCE public.${probe}_entered;`);
          }
          return;
        }

        if (scenario.activation === 'COMMIT_ACK_LOST') {
          const launch = activationHeaders();
          const query = pg.Client.prototype.query;
          let discarded = false;
          let activationClient: pg.Client | undefined;
          const loseCommitAck = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (
            this: pg.Client, ...args: Parameters<typeof query>
          ) {
            const [statement, parameters] = args;
            const text = typeof statement === 'string' ? statement : (statement as { text?: string })?.text;
            if (text?.includes('INSERT INTO idempotency_keys') && Array.isArray(parameters) &&
                parameters[1] === 'CASE_CONFIRM_PLAN' && parameters[2] === launch['idempotency-key']) {
              activationClient = this;
            }
            if (!discarded && activationClient === this && text?.trim().toUpperCase() === 'COMMIT') {
              discarded = true;
              return Promise.resolve(Reflect.apply(query, this, args)).then(() => {
                throw Object.assign(new Error('isolated lost commit response'), { code: 'TEST_COMMIT_ACK_LOST' });
              }) as never;
            }
            return Reflect.apply(query, this, args);
          } as typeof query);
          try {
            const recovered = await confirm(launch);
            expect(discarded).toBe(true);
            expect(recovered.statusCode, recovered.body).toBe(200);
            expect(recovered.json().status).toBe('ACTIVE');
            expect((await confirm(launch)).json()).toEqual(recovered.json());
            expect(await effects()).toMatchObject({ phase: 'EXECUTION', schedules: 1, jobs: 1, audits: 1, events: 1 });
          } finally {
            loseCommitAck.mockRestore();
          }
          return;
        }

        if (scenario.activation.startsWith('EXPIRY')) {
          const isSessionExpiryRead = scenario.activation === 'EXPIRY_GET_SESSION';
          if (scenario.activation === 'EXPIRY_SESSION_REPLAY' || isSessionExpiryRead) {
            let activeReceipt: unknown;
            if (isSessionExpiryRead) {
              const active = await confirm();
              expect(active.statusCode, active.body).toBe(200);
              activeReceipt = active.json();
            }
            const { rows: [clock] } = await admin.query<{ expires_at: Date }>(
              "SELECT date_trunc('second', clock_timestamp()) + interval '4 seconds' AS expires_at",
            );
            const sessionDeadline = clock!.expires_at;
            const issuedAt = vi.spyOn(Date, 'now').mockReturnValue(sessionDeadline.getTime() - 86_400_000);
            const shortLogin = await app.inject({
              method: 'POST', url: '/api/v1/auth/wechat', payload: { code: signInCode },
            }).finally(() => issuedAt.mockRestore());
            expect(shortLogin.statusCode, shortLogin.body).toBe(200);
            expect(shortLogin.json().expiresAt).toBe(sessionDeadline.toISOString());
            waitForExpiry = sessionDeadline;
            const expiredSession = isSessionExpiryRead
              ? await read(shortLogin.json().sessionToken)
              : await answer('CAN_EXECUTE', { ...readinessHeaders, ...auth(shortLogin.json().sessionToken) });
            expect(reachedExpiryFixture).toBe(true);
            expect(expiredSession.statusCode, expiredSession.body).toBe(401);
            expect(expiredSession.json()).toMatchObject({ code: 'UNAUTHENTICATED' });
            if (isSessionExpiryRead) {
              waitForExpiry = undefined;
              const reopened = await login(app, signInCode);
              expect(reopened.personId).toBe(f.manager.personId);
              const history = await read(reopened.token);
              expect(history.statusCode, history.body).toBe(200);
              expect(history.json()).toEqual(activeReceipt);
            }
            return;
          }
          if (scenario.activation === 'EXPIRY_FEASIBILITY_REPLAY') {
            waitForExpiry = expiry;
            const replay = await answer('CAN_EXECUTE', readinessHeaders);
            expect(reachedExpiryFixture).toBe(true);
            expect(replay.statusCode, replay.body).toBe(409);
            await expectNoActivation();
            return;
          }

          const confirmHeaders = activationHeaders();
          const active = await confirm(confirmHeaders);
          expect(active.statusCode, active.body).toBe(200);
          waitForExpiry = expiry;
          const readback = scenario.activation === 'EXPIRY_CONFIRM_REPLAY' ? await confirm(confirmHeaders) : await read();
          expect(reachedExpiryFixture).toBe(true);
          if (expiresAfterRead) {
            expect(readThenExpiredXid).toBeDefined();
            expect((await admin.query('SELECT pg_xact_status($1::xid8) AS status', [readThenExpiredXid])).rows)
              .toEqual([{ status: 'aborted' }]);
          }
          if (scenario.activation === 'EXPIRY_CONFIRM_REPLAY') {
            expect(readback.statusCode, readback.body).toBe(409);
          } else {
            expect(readback.statusCode, readback.body).toBe(200);
            expect(readback.json()).toMatchObject({
              status: 'ACTIVE', reviewState: 'NEEDS_REVIEW', confirmation: active.json().confirmation,
              intervention: { reviewState: isProofExpiry ? 'CURRENT' : 'NEEDS_REVIEW' },
            });
            expect(readback.json()).not.toHaveProperty('feasibility');
          }
          return;
        }
        if (scenario.activation === 'CONSENT') {
          expect(f.consentId).toBeTruthy();
          const familyLock = (tx: pg.PoolClient) => tx.query('SELECT id FROM families WHERE id=$1 FOR UPDATE', [f.familyId]);
          const [revoked, denied] = await runInObservedLockOrder(
            familyLock, () => revokeConsent(app, f.manager.token, crypto.randomUUID(), f.consentId!), () => confirm(),
          );
          expect(revoked.statusCode, revoked.body).toBe(200);
          expect(denied.statusCode, denied.body).toBe(409);
          expect((await read()).json()).not.toHaveProperty('feasibility');
          await expectNoActivation();
          return;
        }
        if (scenario.activation === 'CONSENT_AFTER_ACTIVE') {
          expect(f.consentId).toBeTruthy();
          const launch = activationHeaders();
          const familyLock = (tx: pg.PoolClient) => tx.query('SELECT id FROM families WHERE id=$1 FOR UPDATE', [f.familyId]);
          const [active, revoked] = await runInObservedLockOrder(
            familyLock, () => confirm(launch), () => revokeConsent(app, f.manager.token, crypto.randomUUID(), f.consentId!),
          );
          expect(active.statusCode, active.body).toBe(200);
          expect(active.json()).toMatchObject({ status: 'ACTIVE', reviewState: 'CURRENT',
            intervention: { reviewState: 'CURRENT' } });
          expect(revoked.statusCode, revoked.body).toBe(200);
          const stale = await read();
          expect(stale.statusCode, stale.body).toBe(200);
          expect(stale.json()).toMatchObject({ status: 'ACTIVE', reviewState: 'NEEDS_REVIEW',
            intervention: { reviewState: 'NEEDS_REVIEW' }, confirmation: active.json().confirmation });
          expect(stale.json()).not.toHaveProperty('feasibility');
          expect((await confirm(launch)).statusCode).toBe(409);
          return;
        }
        if (scenario.activation === 'SAFETY') {
          const trustedPolicyIdentity: ApprovedPolicyIdentity = {
            policyRef: 'policy.plan-safety-fixture', policyVersion: '1',
            ruleRef: 'rule.plan-safety-fixture', ruleVersion: '1',
          };
          const held = await enterSafetyHold(appPool, {
            accountId: f.manager.accountId, personId: f.manager.personId, caseId: f.caseId,
            idempotencyKey: crypto.randomUUID(), expectedCaseVersion: proposalVersion,
            trustedPolicyIdentity,
            decision: runSafetyPrecheck({
              case: { caseId: f.caseId, status: 'OPEN', version: proposalVersion }, trustedPolicyIdentity,
              approvedEvaluation: {
                outcome: 'HOLD_REQUIRED', ...trustedPolicyIdentity, riskCategoryRef: 'PLAN_SAFETY',
                evidenceRefs: [{ kind: 'EVIDENCE', ref: 'plan-safety-fixture' }],
              },
            }),
          });
          expect(held).toMatchObject({ status: 200, body: { status: 'SAFETY_HOLD' } });
          const denied = await confirm();
          expect(denied.statusCode, denied.body).toBe(409);
          expect(denied.json()).toMatchObject({ code: 'SAFETY_HOLD_BLOCKED' });
          expect((await read()).json()).not.toHaveProperty('feasibility');
          expect(await effects()).toMatchObject({ status: 'PENDING_CONFIRMATION', parent_confirmation: null,
            tasks: 0, schedules: 0, jobs: 0, audits: 0, events: 0 });
          return;
        }

        const unchosen = await selectAnother();
        expect(unchosen.statusCode, unchosen.body).toBe(201);
        const unchosenSelection = unchosen.json().interventionInstanceId;
        const assertUnchosenNeedsReview = async () => expect((await admin.query(
          'SELECT review_state FROM intervention_instances WHERE id=$1 AND case_id=$2 AND family_id=$3',
          [unchosenSelection, f.caseId, f.familyId],
        )).rows).toEqual([{ review_state: 'NEEDS_REVIEW' }]);
        const outsider = await fixture('caregiver-activation-outsider');
        expect((await read(outsider.manager.token)).statusCode).toBe(404);
        expect((await confirm({ ...activationHeaders(), ...auth(outsider.manager.token) })).statusCode).toBe(404);
        expect((await confirm(activationHeaders(), { ...exactIntent(), contentHash: '0'.repeat(64) })).statusCode).toBe(409);
        expect((await answer('CAN_EXECUTE', noProofHeaders)).statusCode).toBe(409);
        proofVersion += 1;
        expect((await confirm()).statusCode).toBe(409);
        expect((await read()).json()).not.toHaveProperty('feasibility');
        conditionState = 'BLOCK';
        const failed = await answer('CAN_EXECUTE');
        expect(failed.statusCode, failed.body).toBe(200);
        expect(failed.json()).toMatchObject({ outcome: 'NEEDS_ADJUSTMENT', reasonCodes: ['PROTECTIVE_CONDITION_FAILED'] });
        expect((await read()).json()).toMatchObject({ status: 'DRAFT', feasibility: failed.json() });
        conditionState = 'PASS';
        const unsure = await answer('UNSURE');
        expect(unsure.statusCode, unsure.body).toBe(200);
        expect(unsure.json()).toMatchObject({ outcome: 'UNVERIFIED', reasonCodes: ['CAREGIVER_UNSURE'] });
        const readyBeforeRevision = await answer('CAN_EXECUTE');
        expect(readyBeforeRevision.statusCode, readyBeforeRevision.body).toBe(200);

        const predecessor = exactDraft;
        const successor = await propose(reviewAt, activationHeaders(), goal, predecessor.id);
        expect(successor.statusCode, successor.body).toBe(201);
        exactDraft = successor.json();
        expect(exactDraft).toMatchObject({ predecessorPlanVersionId: predecessor.id, version: predecessor.version + 1 });
        expect((await read(f.manager.token, predecessor.id)).json()).not.toHaveProperty('feasibility');
        expect((await answer('CAN_EXECUTE', activationHeaders(), predecessor)).statusCode).toBe(409);
        expect((await confirm()).statusCode).toBe(409);
        expect((await answer('CAN_EXECUTE')).statusCode).toBe(200);
        const familyLock = (tx: pg.PoolClient) => tx.query('SELECT id FROM families WHERE id=$1 FOR UPDATE', [f.familyId]);
        const [adjust, blockedConfirm] = await runInObservedLockOrder(
          familyLock, () => answer('NEEDS_ADJUSTMENT'), () => confirm(),
        );
        expect(adjust.statusCode, adjust.body).toBe(200);
        expect(adjust.json()).toMatchObject({
          outcome: 'NEEDS_ADJUSTMENT', reasonCodes: ['CAREGIVER_ADJUSTMENT_REQUIRED'],
        });
        expect(blockedConfirm.statusCode, blockedConfirm.body).toBe(409);
        expect((await answer('CAN_EXECUTE')).statusCode).toBe(200);
        await expectNoActivation();

        const { rows: [queue] } = await admin.query<{ table_name: string }>(
          "SELECT table_name FROM pgboss.queue WHERE name='caregiver-followup'",
        );
        expect(queue?.table_name).toMatch(/^[a-z_0-9]+$/);
        const enforceEnqueueRollback = async (
          launch: ReturnType<typeof activationHeaders>,
          afterFailure: (beforeFailure: unknown) => Promise<void>,
        ) => {
          const queueFailureFixture = 't006_fail_' + crypto.randomUUID().replaceAll('-', '');
          await admin.query(
            `CREATE FUNCTION public.${queueFailureFixture}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
               SET search_path=pg_catalog,pg_temp AS $fixture$
               BEGIN
                 IF EXISTS (SELECT 1 FROM public.case_followup_schedules s JOIN public.plan_versions p
                   ON p.id=s.plan_version_id AND p.status='ACTIVE'
                   JOIN public.intervention_instances i ON i.id=p.intervention_instance_id AND i.review_state='CURRENT'
                   JOIN public.tasks t ON t.plan_version_id=p.id
                   JOIN public.case_events e ON e.case_id=s.case_id AND e.event_type='CAREGIVER_PLAN_ACTIVATED'
                   WHERE s.id::text=NEW.data->>'scheduleId' AND p.id=TG_ARGV[0]::uuid) THEN
                   RAISE EXCEPTION 'fixture rejects the queue write after Plan, Task, Schedule and Case event' USING ERRCODE='P4006';
                 END IF;
                 RETURN NEW;
               END $fixture$;
               CREATE TRIGGER ${queueFailureFixture} BEFORE INSERT ON pgboss.${queue!.table_name}
               FOR EACH ROW EXECUTE FUNCTION public.${queueFailureFixture}('${exactDraft.id}');`,
          );
          const beforeFailure = await effects();
          try {
            const failedActivation = await confirm(launch);
            expect(failedActivation.statusCode, failedActivation.body).toBe(500);
            await afterFailure(beforeFailure);
          } finally {
            await admin.query(`DROP TRIGGER ${queueFailureFixture} ON pgboss.${queue!.table_name};
               DROP FUNCTION public.${queueFailureFixture}()`);
          }

        };
        const launch = activationHeaders();
        await enforceEnqueueRollback(launch, async beforeFailure => expect(await effects()).toEqual(beforeFailure));

        const [active, retry] = await Promise.all([confirm(launch), confirm(launch)]);
        expect(active.statusCode, active.body).toBe(200);
        expect(retry.statusCode, retry.body).toBe(200);
        expect(retry.json()).toEqual(active.json());
        expect(active.json()).toMatchObject({
          ...exactIntent(), status: 'ACTIVE', caseVersion: proposalVersion + 1, reviewState: 'CURRENT',
          confirmation: { actorPersonId: f.manager.personId },
          intervention: { reviewState: 'CURRENT', interventionInstanceId: exactDraft.intervention.interventionInstanceId },
          followup: { planVersionId: exactDraft.id, revision: 1, reviewAt, trackingMode: 'USER_INITIATED_RETURN' },
        });
        expect((await read()).json()).toEqual(active.json());
        await assertUnchosenNeedsReview();
        const reopened = await login(app, signInCode);
        expect(reopened.personId).toBe(f.manager.personId);
        const reopenedReceipt = await confirm({ ...launch, ...auth(reopened.token) });
        expect(reopenedReceipt.statusCode, reopenedReceipt.body).toBe(200);
        expect(reopenedReceipt.json()).toEqual(active.json());
        expect((await read(reopened.token)).json()).toEqual(active.json());
        f.manager = reopened;
        expect((await answer('UNSURE')).statusCode).toBe(409);
        expect((await confirm()).statusCode).toBe(409);
        expect(await effects()).toMatchObject({
          phase: 'EXECUTION', version: proposalVersion + 1, status: 'ACTIVE',
          content_hash: exactDraft.contentHash, intervention_review_state: 'CURRENT', tasks: active.json().tasks.length,
          schedules: 1, jobs: 1, audits: 1, events: 1,
        });

        const oldActive = exactDraft;
        const oldHistory = async () => (await admin.query(
          `SELECT p.status,p.content_hash,v.parent_confirmation,s.status AS followup_status,s.cancelled_at,
             i.review_state AS intervention_review_state,
             (SELECT array_agg(t.id ORDER BY t.position) FROM tasks t WHERE t.plan_version_id=p.id) AS task_ids,
             (SELECT j.id FROM pgboss.job j WHERE j.name='caregiver-followup' AND j.data->>'scheduleId'=s.id::text) AS job_id
             FROM plan_versions p JOIN app.caregiver_plan_version_validation v ON v.plan_version_id=p.id
             JOIN case_followup_schedules s ON s.plan_version_id=p.id AND s.schedule_revision=1
             JOIN intervention_instances i ON i.id=p.intervention_instance_id
             WHERE p.id=$1`, [oldActive.id],
        )).rows[0];
        const originalHistory = await oldHistory();
        // Supply the already-approved PLANNING state after a later Review.
        // T007 command handling remains outside this test; activation is real HTTP.
        const { rows: [returned] } = await admin.query<{ version: number }>(
          `UPDATE cases SET phase='PLANNING',version=version+1
             WHERE id=$1 AND family_id=$2 AND phase='EXECUTION' AND version=$3 RETURNING version`,
          [f.caseId, f.familyId, proposalVersion + 1],
        );
        expect(returned?.version).toBe(proposalVersion + 2);
        caseVersion = returned!.version;
        Object.assign(selectionHeaders, auth(f.manager.token));
        const historicalSelection = await selectIntervention();
        expect(historicalSelection.statusCode, historicalSelection.body).toBe(201);
        expect(historicalSelection.json()).toEqual(select.json());
        expect(historicalSelection.json().reviewState).toBe('NEEDS_REVIEW');
        const replacementSelection = await selectAnother();
        expect(replacementSelection.statusCode, replacementSelection.body).toBe(201);
        const replacementInstance = replacementSelection.json().interventionInstanceId;
        expect(replacementInstance).not.toBe(oldActive.intervention.interventionInstanceId);
        const replacementDraft = await propose(reviewAt, activationHeaders(), goal, oldActive.id, false, replacementInstance);
        expect(replacementDraft.statusCode, replacementDraft.body).toBe(201);
        exactDraft = replacementDraft.json();
        const replacementReady = await answer('CAN_EXECUTE');
        expect(replacementReady.statusCode, replacementReady.body).toBe(200);
        expect(replacementReady.json()).toMatchObject({ outcome: 'READY_TO_CONFIRM' });
        const replacementKey = activationHeaders();
        await enforceEnqueueRollback(replacementKey, async beforeFailure => {
          expect(await effects()).toEqual(beforeFailure);
          expect(await effects()).toMatchObject({ intervention_review_state: 'NEEDS_REVIEW' });
          expect(await oldHistory()).toEqual(originalHistory);
          expect((await read()).json()).toMatchObject({ status: 'PENDING_CONFIRMATION', confirmation: null });
        });
        const replacement = await confirm(replacementKey);
        expect(replacement.statusCode, replacement.body).toBe(200);
        expect(replacement.json()).toMatchObject({ status: 'ACTIVE', caseVersion: caseVersion + 1,
          predecessorPlanVersionId: oldActive.id,
          intervention: { interventionInstanceId: replacementInstance, reviewState: 'CURRENT' },
          followup: { planVersionId: exactDraft.id, revision: 1 } });
        expect(await oldHistory()).toEqual({
          ...originalHistory, status: 'SUPERSEDED', followup_status: 'CANCELLED', cancelled_at: expect.any(Date),
        });
        expect((await read(f.manager.token, oldActive.id)).json()).toMatchObject({
          status: 'SUPERSEDED', contentHash: oldActive.contentHash, confirmation: active.json().confirmation, followup: null,
        });
        const { rows: [replacementAudit] } = await admin.query(
          `SELECT metadata FROM business_audit_events WHERE family_id=$1 AND resource_id=$2
            AND event_type='CAREGIVER_PLAN_ACTIVATED' AND metadata->>'planVersionId'=$3`,
          [f.familyId, f.caseId, exactDraft.id],
        );
        expect(replacementAudit?.metadata).toMatchObject({ supersededPlanVersionId: oldActive.id });
        const retired = await retireInterventionDefinition(appPool, {
          actor: reviewer,
          definition: { id: definition.id, version: definition.version, contentHash: definition.contentHash, expectedRevision: definition.revision },
          approvalScope: 'DIGITAL_USE', idempotencyKey: 'plan-retire-fixture-' + crypto.randomUUID(),
        }, TEST_ONLY_QUALIFICATION_PROVIDER);
        expect(retired.state).toBe('RETIRED');
        const staleActive = await read();
        expect(staleActive.statusCode, staleActive.body).toBe(200);
        expect(staleActive.json()).toMatchObject({
          status: 'ACTIVE', reviewState: 'NEEDS_REVIEW', confirmation: replacement.json().confirmation,
          intervention: { interventionInstanceId: replacementInstance, reviewState: 'NEEDS_REVIEW' },
        });
        expect(staleActive.json()).not.toHaveProperty('feasibility');
        expect((await confirm(replacementKey)).statusCode).toBe(409);
        await assertUnchosenNeedsReview();
        return;
      }

      if (segment === 'PROPOSAL_ROLLBACK') {
        const observer = await login(app, signInCode);
        expect({ accountId: observer.accountId, personId: observer.personId }).toEqual({
          accountId: f.manager.accountId, personId: f.manager.personId,
        });
        // Normal login advances the account's session epoch. Keep the
        // mutation requests current while history runs in its own HTTP read.
        f.manager = observer;
        Object.assign(selectionHeaders, auth(observer.token));
        Object.assign(proposalHeaders, auth(observer.token));
        const successorHeaders = { ...proposalHeaders, 'idempotency-key': crypto.randomUUID() };
        const proposeSuccessor = () => propose(reviewAt, successorHeaders, goal, draft.json().id);
        const readOriginalDraft = async () => {
          const history = await app.inject({
            method: 'GET', url: `/api/v1/plans/${draft.json().id}`, headers: auth(observer.token),
          });
          expect(history.statusCode, history.body).toBe(200);
          expect(history.json()).toMatchObject({
            id: draft.json().id,
            version: draft.json().version,
            contentHash: draft.json().contentHash,
            predecessorPlanVersionId: draft.json().predecessorPlanVersionId,
            intervention: { interventionInstanceId: draft.json().intervention.interventionInstanceId },
          });
          // The history GET has no public ETag. The original command replay
          // does, so check its actual version header alongside the exact GET.
          const original = await propose(reviewAt, { ...proposalHeaders, ...auth(observer.token) });
          expect(original.statusCode, original.body).toBe(201);
          expect(original.body).toBe(draft.body);
          expect(original.headers.etag).toBe(draft.headers.etag);
          expect(original.headers.etag).toEqual(expect.any(String));
          return {
            history: history.body, historyEtag: history.headers.etag,
            originalEtag: original.headers.etag,
          };
        };
        for (const [table, rowScope] of [
          ['business_audit_events', "NEW.event_type = 'INTERVENTION_ELIGIBILITY_EVALUATED'"],
          ['plan_version_interventions', 'TRUE'],
          ['idempotency_keys', "NEW.command_type = 'CASE_PROPOSE_PLAN'"],
        ]) {
          if (table !== faultTable) continue;
          const before = await readOriginalDraft();
          await expectDraftRollback(table, rowScope, proposeSuccessor);
          expect(await readOriginalDraft(), table).toEqual(before);
        }

        return;
      }

      if (segment === 'FULL' && ordinaryDraft) return;

      const replay = await propose(reviewAt, proposalHeaders, { ...goal, id: goal.id.toUpperCase() }, undefined, true);
      expect(replay.statusCode, replay.body).toBe(201);
      expect(replay.json()).toEqual(draft.json());
      expect((await propose(new Date(Date.now() + 9 * 86400000).toISOString())).statusCode).toBe(409);

      const newProposalHeaders = () => ({ ...proposalHeaders, 'idempotency-key': crypto.randomUUID() });
      if (fixedReviewDay) {
        const outOfWindow = await propose(new Date(Date.now() + 8.1 * 86400000).toISOString(), newProposalHeaders(), goal, draft.json().id);
        expect(outOfWindow.statusCode, outOfWindow.body).toBe(409);
        expect(outOfWindow.json().code).toBe('PLAN_REVIEW_WINDOW_INVALID');
      }

      const other = await createCase(app, f.manager.token, 'draft-primary-other');
      expect(other.statusCode, other.body).toBe(201);
      const switchPrimary = (id: string, previousId: string, previousVersion: number) => app.inject({
        method: 'POST', url: `/api/v1/cases/${id}/switch-primary`,
        headers: commandHeaders(f.manager.token),
        payload: { reason: 'Verify current draft authority', expectedPrimaryCaseId: previousId, expectedPrimaryVersion: previousVersion },
      });
      const otherId = other.json().id as string;
      const away = await switchPrimary(otherId, f.caseId, proposalVersion);
      expect(away.statusCode, away.body).toBe(200);
      expect((await propose(reviewAt)).statusCode).toBe(409);
      const restored = await switchPrimary(f.caseId, otherId, away.json().primary.version);
      expect(restored.statusCode, restored.body).toBe(200);
      const restoredVersion = restored.json().primary.version as number;
      expect(restoredVersion).toBeGreaterThan(proposalVersion);
      const restoredSelection = await selectIntervention();
      expect(restoredSelection.statusCode, restoredSelection.body).toBe(201);
      expect(restoredSelection.json()).toEqual(select.json());
      const restoredReplay = await propose(reviewAt);
      expect(restoredReplay.statusCode, restoredReplay.body).toBe(201);
      expect(restoredReplay.json()).toEqual(draft.json());
      expect(restoredReplay.headers.etag).toBe(draft.headers.etag);
      const latestHeaders = () => ({ ...newProposalHeaders(), 'if-match': `"case-v${restoredVersion}"` });

      const staleGoal = await propose(reviewAt, latestHeaders(), { ...goal, version: goal.version + 1 });
      expect(staleGoal.statusCode, staleGoal.body).toBe(409);
      expect(staleGoal.json()).toMatchObject({ code: 'GOAL_NOT_CURRENT' });

      if (f.caregiverMessageId) {
        // Model a historical reference whose source scope has drifted. The
        // Account, release, consent and original request headers stay fixed.
        const moved = await admin.query(
          'UPDATE dialogue_messages SET case_id=$2 WHERE id=$1 AND case_id=$3 AND family_id=$4',
          [f.caregiverMessageId, otherId, f.caseId, f.familyId],
        );
        expect(moved.rowCount).toBe(1);
        try {
          const deniedSelect = await selectIntervention();
          expect(deniedSelect.statusCode, deniedSelect.body).toBe(404);
          expect(deniedSelect.json()).toMatchObject({ code: 'CASE_NOT_FOUND' });
          const deniedDraft = await propose(reviewAt);
          expect(deniedDraft.statusCode, deniedDraft.body).toBe(404);
          expect(deniedDraft.json()).toMatchObject({ code: 'CASE_NOT_FOUND' });
        } finally {
          const restoredSource = await admin.query(
            'UPDATE dialogue_messages SET case_id=$2 WHERE id=$1 AND case_id=$3 AND family_id=$4',
            [f.caregiverMessageId, f.caseId, otherId, f.familyId],
          );
          expect(restoredSource.rowCount).toBe(1);
        }
        const allowed = await propose(reviewAt);
        expect(allowed.statusCode, allowed.body).toBe(201);
        expect(allowed.json()).toEqual(draft.json());
      }

      if (guardianEvidence === 'OBSERVATION') {
        await admin.query('UPDATE person_compliance_profiles SET guardian_person_id=NULL WHERE person_id=$1',
          [f.targetPersonId]);
        const deniedSelection = await selectIntervention();
        expect(deniedSelection.statusCode, deniedSelection.body).toBe(404);
        const deniedProposal = await propose(reviewAt);
        expect(deniedProposal.statusCode, deniedProposal.body).toBe(404);
        await admin.query('UPDATE person_compliance_profiles SET guardian_person_id=$2 WHERE person_id=$1',
          [f.targetPersonId, f.manager.personId]);
      }

      if (!fixedReviewDay) {
        const accountEpoch = async () => (await admin.query<{ session_epoch: number }>(
          'SELECT session_epoch FROM accounts WHERE id=$1', [f.manager.accountId],
        )).rows[0]!.session_epoch;
        const epochBeforeLogout = await accountEpoch();
        const session = verifyToken(f.manager.token, process.env['SESSION_SECRET']!, epochBeforeLogout);
        expect(session?.accountId).toBe(f.manager.accountId);
        expect(session?.epoch).toBe(epochBeforeLogout);
        const actor = { accountId: f.manager.accountId, personId: f.manager.personId };
        const inFlightKey = crypto.randomUUID();
        const records = async () => (await admin.query(
          `SELECT
             (SELECT count(*)::int FROM intervention_instances WHERE case_id=$1) AS selections,
             (SELECT count(*)::int FROM plan_versions WHERE case_id=$1) AS drafts,
             (SELECT count(*)::int FROM business_audit_events WHERE family_id=$2) AS audits,
             (SELECT count(*)::int FROM idempotency_keys WHERE actor_account_id=$3
               AND command_type='CASE_SELECT_INTERVENTION' AND idempotency_key=$4) AS receipts`,
          [f.caseId, f.familyId, actor.accountId, inFlightKey],
        )).rows[0];
        const revokedSession = await app.inject({
          method: 'POST', url: '/api/v1/auth/logout', headers: auth(f.manager.token),
        });
        expect(revokedSession.statusCode).toBe(204);
        expect(await accountEpoch()).toBe(epochBeforeLogout + 1);
        const beforeInFlight = await records();
        // The route had already verified this session before logout. Enter
        // at the existing service boundary to exercise its account lock.
        await expect(selectCaregiverIntervention(appPool, {
          actor, session: { epoch: session!.epoch, exp: session!.exp },
          caseId: f.caseId, expectedCaseVersion: restoredVersion, idempotencyKey: inFlightKey,
        }, definition.interventionCode, { release: exactDefinition, goal }))
          .rejects.toMatchObject({ statusCode: 401, code: 'UNAUTHENTICATED' });
        expect(await records()).toEqual(beforeInFlight);
        const resumed = await login(app, signInCode);
        expect({ accountId: resumed.accountId, personId: resumed.personId }).toEqual(actor);
        f.manager = resumed;
        Object.assign(selectionHeaders, auth(resumed.token));
        Object.assign(proposalHeaders, auth(resumed.token));
      }

      const retire = () => retireInterventionDefinition(appPool, {
        actor: reviewer,
        definition: { id: definition.id, version: definition.version, contentHash: definition.contentHash, expectedRevision: definition.revision },
        approvalScope: 'DIGITAL_USE', idempotencyKey: 'phase4-retire-' + crypto.randomUUID(),
      }, TEST_ONLY_QUALIFICATION_PROVIDER);
      const successorHeaders = latestHeaders();
      const proposeSuccessor = () => propose(reviewAt, successorHeaders, goal, draft.json().id);
      let retired;
      if (!fixedReviewDay) {
        // The second release check runs after the provisional write while the
        // definition owner lock is held. Wait for the real retirement command
        // to queue on that exact lock before either transaction can continue.
        const beforeRetirement = Promise.withResolvers<void>();
        const allowCommit = Promise.withResolvers<void>();
        const verifyRelease = catalogFixture.verifyReleaseSet!;
        let releaseChecks = 0;
        catalogFixture.verifyReleaseSet = async (scope, decisions, professionalOwner) => {
          if (++releaseChecks === 2) {
            beforeRetirement.resolve();
            await allowCommit.promise;
          }
          return verifyRelease(scope, decisions, professionalOwner);
        };
        const successor = proposeSuccessor();
        let retirement: ReturnType<typeof retire> | undefined;
        try {
          await Promise.race([
            beforeRetirement.promise,
            successor.then((response) => {
              throw new Error(`Proposal finished before reaching the post-write check: ${response.statusCode}`);
            }),
          ]);
          retirement = retire();
          const retirementOutcome = retirement.then(
            () => { throw new Error('Retirement finished before the caregiver command released the lock'); },
            (error: unknown) => { throw error; },
          );
          await Promise.race([retirementOutcome, vi.waitFor(async () => {
            const { rows: [lock] } = await admin.query(
              `SELECT EXISTS (
                 SELECT 1 FROM pg_locks
                  WHERE locktype='advisory' AND NOT granted AND objsubid=1
                    AND classid::bigint=(hashtextextended($1, 0) >> 32 & 4294967295)
                    AND objid::bigint=(hashtextextended($1, 0) & 4294967295)
               ) AS waiting`,
              ['INTERVENTION_DEFINITION:DIGITAL_USE:' + definition.interventionCode],
            );
            expect(lock.waiting).toBe(true);
          }, { timeout: 3000, interval: 20 })]);
          allowCommit.resolve();
          const committed = await successor;
          expect(committed.statusCode, committed.body).toBe(201);
          expect(committed.json()).toMatchObject({ predecessorPlanVersionId: draft.json().id, version: 2 });
          retired = await retirement;
        } finally {
          allowCommit.resolve();
          catalogFixture.verifyReleaseSet = verifyRelease;
          await Promise.allSettled([successor, retirement]);
        }
        const retryAfterRetire = await proposeSuccessor();
        expect(retryAfterRetire.statusCode, retryAfterRetire.body).toBe(409);
        expect(retryAfterRetire.json()).toMatchObject({ code: 'ELIGIBILITY_BLOCKED' });
      } else if (guardianEvidence === 'OBSERVATION') {
        const atEligibility = Promise.withResolvers<void>();
        const resumeEligibility = Promise.withResolvers<void>();
        const beforeRetirement = await readDraftEffects();
        catalogFixture.beforeProtectedPreparation = async () => {
          atEligibility.resolve();
          await resumeEligibility.promise;
        };
        const proposal = proposeSuccessor();
        try {
          await Promise.race([
            atEligibility.promise,
            proposal.then((response) => {
              throw new Error(`Proposal completed before reaching Eligibility: ${response.statusCode}`);
            }),
          ]);
          retired = await retire();
          resumeEligibility.resolve();
          const denied = await proposal;
          expect(denied.statusCode, denied.body).toBe(409);
          expect(denied.json()).toMatchObject({ code: 'ELIGIBILITY_BLOCKED' });
          expect(await readDraftEffects()).toEqual(beforeRetirement);
        } finally {
          resumeEligibility.resolve();
          catalogFixture.beforeProtectedPreparation = undefined;
          await Promise.allSettled([proposal]);
        }
      } else {
        retired = await retire();
      }
      expect(retired.state).toBe('RETIRED');
      const staleReplay = await propose(reviewAt);
      expect(staleReplay.statusCode, staleReplay.body).toBe(409);
      const newAfterRetirement = await propose(reviewAt, latestHeaders());
      expect(newAfterRetirement.statusCode, newAfterRetirement.body).toBe(409);
      expect(newAfterRetirement.json()).toMatchObject({ code: 'ELIGIBILITY_BLOCKED' });

      const logout = await app.inject({
        method: 'POST', url: '/api/v1/auth/logout', headers: auth(f.manager.token),
      });
      expect(logout.statusCode).toBe(204);
      expect((await selectIntervention()).statusCode).toBe(401);
      const reopened = await login(app, signInCode);
      expect(reopened.personId).toBe(f.manager.personId);
      const read = await app.inject({
        method: 'GET', url: `/api/v1/plans/${draft.json().id}`, headers: auth(reopened.token),
      });
      expect(read.statusCode, read.body).toBe(200);
      expect(read.json()).toEqual({
        ...draft.json(), caseVersion: restoredVersion,
        intervention: { ...draft.json().intervention, caseVersion: restoredVersion },
      });

      if (guardianEvidence === 'OBSERVATION') {
        await admin.query('UPDATE person_compliance_profiles SET guardian_person_id=NULL WHERE person_id=$1',
          [f.targetPersonId]);
        const hidden = await app.inject({
          method: 'GET', url: `/api/v1/plans/${draft.json().id}`, headers: auth(reopened.token),
        });
        expect(hidden.statusCode, hidden.body).toBe(404);
      }

      if (guardianEvidence === 'RELAY') {
        const grantId = await bindUnder14ConsentForDraft(f);
        const readDraft = () => app.inject({
          method: 'GET', url: `/api/v1/plans/${draft.json().id}`, headers: auth(reopened.token),
        });
        // The current v1 grant covers consent administration only. A valid
        // grant therefore cannot authorize disclosure for Case processing.
        const missingScope = await readDraft();
        expect(missingScope.statusCode, missingScope.body).toBe(404);
        expect(missingScope.json()).toMatchObject({ code: 'CASE_NOT_FOUND' });
        const revoked = await revokeConsent(app, reopened.token, crypto.randomUUID(), grantId);
        expect(revoked.statusCode, revoked.body).toBe(200);
        const hidden = await readDraft();
        expect(hidden.statusCode, hidden.body).toBe(404);
        expect(hidden.json()).toMatchObject({ code: 'CASE_NOT_FOUND' });
      }

      const { rows } = await admin.query(
        `SELECT phase,
           (SELECT count(*)::int FROM plan_versions WHERE case_id=$1) AS drafts,
           (SELECT count(*)::int FROM intervention_instances WHERE case_id=$1) AS selected,
           (SELECT count(*)::int FROM digital_use_contract_versions WHERE case_id=$1) AS contracts
         FROM cases WHERE id=$1`, [f.caseId],
      );
      expect(rows).toEqual([{ phase: 'PLANNING', drafts: fixedReviewDay ? 1 : 2, selected: 1, contracts: 0 }]);
    } finally {
      catalogFixture.evaluate = undefined;
      catalogFixture.evaluateCommand = undefined;
      catalogFixture.verifyReleaseSet = undefined;
      catalogFixture.releases.length = 0;
      catalogFixture.resolveProtectiveFacts = undefined;
    }  }

  it.each(draftScenarios)('selects and proposes a caregiver draft over HTTP ($guardianEvidence, fixed day=$fixedReviewDay, Safety=$safetyOrder, key=$keyOrder, Consent=$consentOrder, source=$sourceOrder, commit expiry=$commitExpiry, activation=$activation)',
    scenario => assertDraftScenario(scenario));

  it.each(draftScenarios.slice(0, 3))(
    'D05–D07 Selection rejection and rollback over HTTP ($guardianEvidence, fixed day=$fixedReviewDay)',
    scenario => assertDraftScenario(scenario, 'SELECTION_REJECTIONS'),
  );

  it.each(['business_audit_events', 'plan_version_interventions', 'idempotency_keys'])(
    'D05 preserves the original Proposal receipt after the %s write fails',
    table => assertDraftScenario(draftScenarios[0], 'PROPOSAL_ROLLBACK', table),
  );

  it.each(draftScenarios.slice(0, 3))(
    'D05–D07 reauthorizes the exact draft across Case handoff, retirement and new sessions ($guardianEvidence)',
    scenario => assertDraftScenario(scenario, 'LIFECYCLE_REPLAY'),
  );

  it('rejects a child-sourced baseline at the caregiver selection endpoint', async () => {
    // Today this private source cannot even be adopted by the caregiver. An
    // early refusal does not, on its own, test the historical Selection guard.
    const f = await fixture('caregiver-private-child-baseline');
    const scene = await finishA2010ForGoal(f);
    const formulation = await currentGoalFormulation(f);
      const { rows: [childStatement] } = await admin.query(
        `INSERT INTO assertions (family_id,case_id,subject_person_id,source_kind,source_person_id,
          occurred_time_state,confirmation_status,kind,content)
         VALUES ($1,$2,$3,'SELF_STATEMENT',$3,'UNKNOWN','UNCONFIRMED','STATEMENT',
          'This statement is mine, not a caregiver observation.') RETURNING id`,
        [f.familyId, f.caseId, f.targetPersonId],
      );
    const rejected = await saveGoalFor(f, scene.caseVersion, formulation, crypto.randomUUID(), {
      baselineRefs: [{ type: 'ASSERTION', id: childStatement.id }],
    });
    expect(rejected.statusCode, rejected.body).toBe(409);
    expect(rejected.json().code).toBe('CASE_PHASE_CONFLICT');
    expect((await admin.query('SELECT id FROM goals WHERE case_id=$1',[f.caseId])).rows).toEqual([]);

    // Reopen the actual previously confirmed V2 Goal in its upgraded 125→126
    // database. Never rewrite an author's identity, evidence or Case phase.
    await withPre126ChildGoal(async ({admin, pool: appPool, env, cases}) => {
      const app = await buildApp({ env });
      try {
        const db = { app, admin, appPool };
        const reviewer = await createCatalogReviewer(db);
        const { definition, exactDefinition } = await createCatalogDefinition(reviewer, false, [], {}, db);
        catalogFixture.releases.push({ ...exactDefinition, scenePackageVersion: 'v1' });
        const [child, control] = cases;
        const select = async (f: typeof cases[number]) => {
          const actor = await login(app, f.code);
          expect(actor.personId).toBe(f.managerId);
          const { rows: [basis] } = await admin.query(
            `SELECT c.version,g.goal_id,g.version AS goal_version FROM cases c
             JOIN goals g ON g.case_id=c.id AND g.confirmation_state='CONFIRMED' WHERE c.id=$1`, [f.caseId]);
          return app.inject({
            method: 'POST', url: `/api/v1/cases/${f.caseId}/interventions/${definition.interventionCode}/select`,
            headers: { ...commandHeaders(actor.token), 'if-match': `"case-v${basis.version}"` },
            payload: { release: exactDefinition, goal: { id: basis.goal_id, version: basis.goal_version } },
          });
        };
        const allowed = await select(control!);
        expect(allowed.statusCode, allowed.body).toBe(201);
        const result = await select(child!);
        expect(result.statusCode, result.body).toBe(404);
        expect(result.json()).toMatchObject({ code: 'CASE_NOT_FOUND' });
        const absence = await admin.query('SELECT 1 FROM intervention_instances WHERE case_id=$1', [child!.caseId]);
        expect(absence.rows).toEqual([]);
      } finally {
        catalogFixture.releases.length = 0;
        catalogFixture.resolveProtectiveFacts = undefined;
        await app.close();
      }
    });
  }, 120_000);

  it('reads only the exact caregiver draft after a recorded refusal and real Goal confirmation', async () => {
    const signInCode = `draft-caregiver-${crypto.randomUUID()}`;
    const f = await prepareCatalogCase('caregiver-draft-history',
      'My child refused to sign. I am willing to change my own response.', signInCode);
    const { rows: [goal] } = await admin.query(
      "SELECT * FROM goals WHERE case_id=$1 AND confirmation_state='CONFIRMED'", [f.caseId],
    );
    expect(goal.confirmed_by_person_id).toBe(f.manager.personId);
    const reviewer = await createCatalogReviewer();
    const { definition } = await createCatalogDefinition(reviewer);
    const tasks = [{
      ownerPersonId: f.manager.personId, requiredCollaboratorPersonIds: [],
      action: 'Offer one calm transition prompt.',
      triggerOrCadence: 'At the evening transition.',
      observationMethod: 'Record if the prompt was given.',
      supportOrBarrierPlan: 'Use a written cue.',
    }];
    // The schema-owner fixtures exercise the historical GET while the
    // application-role selection and proposal writers are still unavailable.
    await migrator.query('BEGIN');
    let firstId: string;
    let firstReviewAt: string;
    let firstHash: string;
    let secondId: string;
    try {
      await migrator.query("SELECT app.set_identity_context($1,'FAMILY_MANAGEMENT')", [f.manager.accountId]);
      await migrator.query("SELECT app.set_family_context($1,$2,'FAMILY_MANAGEMENT')", [f.familyId, f.manager.personId]);
      const bind = [f.familyId,f.caseId,f.manager.personId,goal.goal_id,goal.version,
        goal.problem_formulation_id,goal.problem_formulation_version];
      const { rows: [selection] } = await migrator.query(
        `INSERT INTO intervention_instances (
          family_id,case_id,owner_person_id,goal_id,goal_version,problem_formulation_id,problem_formulation_version,
          scene_id,stream_code,scene_package_version,intervention_code,intervention_definition_id,
          intervention_definition_version,intervention_definition_hash,rationale,eligibility_result,dependency_refs)
        VALUES ($1,$2,$3,$4,$5,$6,$7,'DIGITAL_USE','FAMILY_ALLIANCE','v1',$8,$9,$10,$11,
          'Synthetic reviewed rationale','{"allowed":true}',$12) RETURNING id`,
        [...bind,definition.interventionCode,definition.id,definition.version,definition.contentHash,JSON.stringify(goal.dependency_refs)],
      );
      const insert = (version: number, predecessor: string | null, instruction: string) => migrator.query(
        `INSERT INTO plan_versions (
          family_id,case_id,owner_person_id,goal_id,goal_version,problem_formulation_id,problem_formulation_version,
          intervention_instance_id,version,predecessor_plan_version_id,rationale,tasks,review_at,
          review_conditions,adjust_conditions,pause_conditions,safety_conditions,dependency_refs)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'Caregiver draft ' || $9::int::text,$11,clock_timestamp()+make_interval(days => $9::int + 7),
          '["Review actual effort"]','["Adjust when burdensome"]','["Pause on distress"]',
          '["Use the Safety owner"]',$12) RETURNING id,content_hash,review_at`,
        [...bind,selection.id,version,predecessor,JSON.stringify([{ ...tasks[0], action: instruction }]),JSON.stringify(goal.dependency_refs)],
      );
      const { rows: [first] } = await insert(1, null, tasks[0]!.action);
      const { rows: [second] } = await insert(2, first.id, 'Offer the prompt earlier.');
      secondId = second.id;
      firstId = first.id;
      firstHash = first.content_hash;
      firstReviewAt = first.review_at.toISOString();
      await migrator.query('COMMIT');
    } catch (error) {
      await migrator.query('ROLLBACK');
      throw error;
    }
    const read = (token: string, id = firstId) => app.inject({
      method: 'GET', url: `/api/v1/plans/${id}`, headers: auth(token),
    });
    const historical = await read(f.manager.token);
    expect(historical.statusCode, historical.body).toBe(200);
    expect(historical.json()).toMatchObject({
      id: firstId, version: 1, contentHash: firstHash, caseId: f.caseId,
      goal: { goal: { id: goal.goal_id, version: goal.version } },
      ownerPersonId: f.manager.personId, status: 'DRAFT',
      reviewState: 'NEEDS_REVIEW', planFormat: 'ACTION_PLAN', tasks,
      rationale: 'Caregiver draft 1', reviewAt: firstReviewAt,
      followup: null, confirmation: null,
    });
    expect(historical.headers['cache-control']).toBe('no-store');
    const logout = await app.inject({
      method: 'POST', url: '/api/v1/auth/logout', headers: auth(f.manager.token),
    });
    expect(logout.statusCode).toBe(204);
    expect((await read(f.manager.token)).statusCode).toBe(401);
    const reopened = await login(app, signInCode);
    expect(reopened.personId).toBe(f.manager.personId);
    const reopenedDraft = await read(reopened.token);
    expect(reopenedDraft.statusCode, reopenedDraft.body).toBe(200);
    expect(reopenedDraft.json()).toEqual(historical.json());
    const successor = await read(reopened.token, secondId);
    expect(successor.statusCode, successor.body).toBe(200);
    expect(successor.json()).toMatchObject({ version: 2, predecessorPlanVersionId: firstId });
    const outsider = await fixture('caregiver-draft-outsider');
    expect((await read(outsider.manager.token)).statusCode).toBe(404);
    const { rows } = await admin.query(
      `SELECT phase,
        (SELECT count(*)::int FROM digital_use_contract_versions WHERE case_id=$1) AS contracts,
        (SELECT count(*)::int FROM dialogue_messages WHERE id=$2 AND actor_account_id=$3) AS caregiver_reports
        FROM cases WHERE id=$1`, [f.caseId, f.caregiverMessageId, f.manager.accountId],
    );
    expect(rows).toEqual([{ phase: 'PLANNING', contracts: 0, caregiver_reports: 1 }]);
    const removedSource = await admin.query(
      'DELETE FROM dialogue_messages WHERE id=$1 AND case_id=$2 AND actor_account_id=$3',
      [f.caregiverMessageId, f.caseId, f.manager.accountId],
    );
    expect(removedSource.rowCount).toBe(1);
    expect((await read(reopened.token)).statusCode).toBe(404);
  });

  it('keeps a Goal unconfirmed when its completed legacy timeline has no time', async () => {
    const family = await fixture('goal-invalid-historical-timeline');
    const scene = await finishA2010ForGoal(family);
    const formulation = await currentGoalFormulation(family);
    const saved = await saveGoalFor(family, scene.caseVersion, formulation, crypto.randomUUID());
    expect(saved.statusCode, saved.body).toBe(201);
    const goal = saved.json();
    // Represent an existing v1 row produced by the old A2007 contract.
    const old = await admin.query(
      `UPDATE scene_artifacts SET data = jsonb_set(data, '{timeline}', $2::jsonb)
       WHERE case_id=$1 AND artifact_type='TIMELINE' RETURNING id`,
      [family.caseId, JSON.stringify({ undecided: false })]
    );
    expect(old.rowCount).toBe(1);
    const confirmed = await confirmGoalFor(
      family, goal.caseVersion, goal.goalId, goal.goalVersion, crypto.randomUUID()
    );
    expect(confirmed.statusCode, confirmed.body).toBe(409);
    expect(confirmed.json().code).toBe('CASE_PHASE_CONFLICT');
    const stored = await admin.query(
      `SELECT c.phase, g.confirmation_state FROM cases c JOIN goals g ON g.case_id=c.id
       WHERE c.id=$1 AND g.goal_id=$2`,
      [family.caseId, goal.goalId]
    );
    expect(stored.rows).toEqual([{ phase: 'GOALS', confirmation_state: 'UNCONFIRMED' }]);
  });

  it('rejects ConfirmGoal while A2010 is incomplete and leaves the Case in GOALS', async () => {
    const f = await fixture('goal-a2010-incomplete');
    let scene = await triage(f, true, 'A', 'A');
    scene = await confirmGoalCompatibleFormulation(f, scene);
    expect(scene.currentNode?.nodeCode).toBe('A2003');
    const formulation = await currentGoalFormulation(f);

    const saveKey = 'goal-save-incomplete-' + crypto.randomUUID();
    const saved = await saveGoalFor(
      f,
      scene.caseVersion,
      formulation,
      saveKey
    );
    expect(saved.statusCode, saved.body).toBe(201);

    const replay = await saveGoalFor(
      f,
      scene.caseVersion,
      formulation,
      saveKey
    );
    expect(replay.statusCode, replay.body).toBe(201);
    expect(replay.json()).toEqual(saved.json());

    const mismatch = await saveGoalFor(
      f,
      scene.caseVersion,
      formulation,
      saveKey,
      { reviewPoint: 'Different replay payload.' }
    );
    expect(mismatch.statusCode, mismatch.body).toBe(409);
    expect(mismatch.json().code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');

    const result = await confirmGoalFor(
      f,
      saved.json().caseVersion,
      saved.json().goalId,
      saved.json().goalVersion,
      'goal-confirm-incomplete-' + crypto.randomUUID()
    );
    expect(result.statusCode, result.body).toBe(409);
    expect(result.json().code).toBe('CASE_PHASE_CONFLICT');

    const kase = await app.inject({
      method: 'GET',
      url: '/api/v1/cases/' + f.caseId,
      headers: auth(f.manager.token),
    });
    expect(kase.json().phase).toBe('GOALS');
  });

  it('re-checks primary authority after SAVE', async () => {
    const f = await fixture('goal-primary-change');
    const scene = await finishA2010ForGoal(f);
    const formulation = await currentGoalFormulation(f);
    const saved = await saveGoalFor(
      f,
      scene.caseVersion,
      formulation,
      'goal-save-primary-' + crypto.randomUUID()
    );
    expect(saved.statusCode).toBe(201);

    const other = await createCase(
      app,
      f.manager.token,
      'goal-primary-other'
    );
    expect(other.statusCode, other.body).toBe(201);

    const switched = await app.inject({
      method: 'POST',
      url:
        '/api/v1/cases/' +
        other.json().id +
        '/switch-primary',
      headers: commandHeaders(f.manager.token, 'goal-switch-primary'),
      payload: {
        reason: 'verify current advancement authority',
        expectedPrimaryCaseId: f.caseId,
        expectedPrimaryVersion: saved.json().caseVersion,
      },
    });
    expect(switched.statusCode, switched.body).toBe(200);

    const rejected = await confirmGoalFor(
      f,
      switched.json().previousPrimary.version,
      saved.json().goalId,
      saved.json().goalVersion,
      'goal-confirm-old-primary-' + crypto.randomUUID()
    );
    expect(rejected.statusCode, rejected.body).toBe(409);
    expect(rejected.json().code).toBe('CASE_NOT_PRIMARY');

    const kase = await app.inject({
      method: 'GET',
      url: '/api/v1/cases/' + f.caseId,
      headers: auth(f.manager.token),
    });
    expect(kase.json().phase).toBe('GOALS');
  });

  it('converges concurrent ConfirmGoal attempts to one authoritative confirmation', async () => {
    const f = await fixture('goal-concurrent');
    const scene = await finishA2010ForGoal(f);
    const formulation = await currentGoalFormulation(f);
    const saved = await saveGoalFor(
      f,
      scene.caseVersion,
      formulation,
      'goal-save-concurrent-' + crypto.randomUUID()
    );
    expect(saved.statusCode).toBe(201);

    const [a, b] = await Promise.all([
      confirmGoalFor(
        f,
        saved.json().caseVersion,
        saved.json().goalId,
        saved.json().goalVersion,
        'goal-confirm-concurrent-a-' + crypto.randomUUID()
      ),
      confirmGoalFor(
        f,
        saved.json().caseVersion,
        saved.json().goalId,
        saved.json().goalVersion,
        'goal-confirm-concurrent-b-' + crypto.randomUUID()
      ),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);

    const rows = await admin.query(
      'SELECT confirmation_state, count(*)::int AS n ' +
        'FROM goals WHERE case_id=$1 GROUP BY confirmation_state',
      [f.caseId]
    );
    expect(rows.rows).toEqual([
      expect.objectContaining({
        confirmation_state: 'CONFIRMED',
        n: 1,
      }),
    ]);

    const state = await admin.query(
      `SELECT phase,version FROM cases WHERE id=$1`,
      [f.caseId]
    );
    expect(state.rows[0]).toEqual({
      phase: 'PLANNING',
      version: saved.json().caseVersion + 1,
    });

    const traces = await admin.query(
      `SELECT
         (SELECT count(*)::int FROM case_events
           WHERE case_id=$1 AND event_type='CASE_GOAL_CONFIRMED') AS events,
         (SELECT count(*)::int FROM business_audit_events
           WHERE family_id=$2
             AND resource_type='GOAL'
             AND resource_id=$3
             AND event_type='GOAL_CONFIRMED') AS audits`,
      [f.caseId, f.familyId, saved.json().goalId]
    );
    expect(traces.rows[0]).toEqual({ events: 1, audits: 1 });
  });

  it('fails closed on Safety and Compliance at confirmation time', async () => {
    const safety = await fixture('goal-safety');
    let scene = await finishA2010ForGoal(safety);
    let formulation = await currentGoalFormulation(safety);
    let saved = await saveGoalFor(
      safety,
      scene.caseVersion,
      formulation,
      'goal-save-safety-' + crypto.randomUUID()
    );
    expect(saved.statusCode).toBe(201);
    const safetyIdentity: ApprovedPolicyIdentity = {
      policyRef: 'policy.goal-confirm-test',
      policyVersion: '1',
      ruleRef: 'rule.goal-confirm-test',
      ruleVersion: '1',
    };
    const safetyDecision = runSafetyPrecheck({
      case: {
        caseId: safety.caseId,
        status: 'OPEN',
        version: saved.json().caseVersion,
      },
      trustedPolicyIdentity: safetyIdentity,
      approvedEvaluation: {
        outcome: 'HOLD_REQUIRED',
        ...safetyIdentity,
        riskCategoryRef: 'GOAL_CONFIRM_TEST',
        evidenceRefs: [{ kind: 'EVIDENCE', ref: 'goal-confirm-test' }],
      },
    });
    const held = await enterSafetyHold(appPool, {
      accountId: safety.manager.accountId,
      personId: safety.manager.personId,
      caseId: safety.caseId,
      idempotencyKey: 'goal-safety-hold-' + crypto.randomUUID(),
      expectedCaseVersion: saved.json().caseVersion,
      decision: safetyDecision,
      trustedPolicyIdentity: safetyIdentity,
    });
    expect(held.status).toBe(200);
    let result = await confirmGoalFor(
      safety,
      (held.body as { version: number }).version,
      saved.json().goalId,
      saved.json().goalVersion,
      'goal-confirm-safety-' + crypto.randomUUID()
    );
    expect(result.statusCode).toBe(409);
    expect(result.json().code).toBe('SAFETY_HOLD_BLOCKED');

    const compliance = await fixture('goal-compliance');
    scene = await finishA2010ForGoal(compliance);
    formulation = await currentGoalFormulation(compliance);
    saved = await saveGoalFor(
      compliance,
      scene.caseVersion,
      formulation,
      'goal-save-compliance-' + crypto.randomUUID()
    );
    expect(saved.statusCode).toBe(201);
    await admin.query(
      "UPDATE person_compliance_profiles " +
        "SET age_band='UNKNOWN',minor_mode=false," +
        "guardian_person_id=NULL,guardian_consent_record_id=NULL," +
        "guardian_consent_version=NULL,verified_source='SELF_STATEMENT' " +
        'WHERE person_id=$1',
      [compliance.manager.personId]
    );
    result = await confirmGoalFor(
      compliance,
      saved.json().caseVersion,
      saved.json().goalId,
      saved.json().goalVersion,
      'goal-confirm-compliance-' + crypto.randomUUID()
    );
    expect(result.statusCode).toBe(409);
    expect(result.json().code).toBe('COMPLIANCE_BLOCKED');
  });


  it.each([
    ['NEEDS_REVIEW', 'CONFIRMED'],
    ['CURRENT', 'PRESENTED'],
  ] as const)(
    'rejects ConfirmGoal when the persisted formulation gate is %s / %s',
    async (reviewState, status) => {
      const f = await fixture(
        'goal-pf-gate-' + reviewState.toLowerCase() + '-' + status.toLowerCase()
      );
      const scene = await finishA2010ForGoal(f);
      const formulation = await currentGoalFormulation(f);
      const saved = await saveGoalFor(
        f,
        scene.caseVersion,
        formulation,
        'goal-save-pf-gate-' + crypto.randomUUID()
      );
      expect(saved.statusCode, saved.body).toBe(201);

      if (status === 'PRESENTED') {
        await admin.query(
          "UPDATE problem_formulations " +
            "SET status='PRESENTED',review_state=$2," +
            "confirmed_by_person_id=NULL,confirmed_at=NULL,updated_at=now() " +
            "WHERE id=$1",
          [formulation.id, reviewState]
        );
      } else {
        await admin.query(
          'UPDATE problem_formulations SET review_state=$2,updated_at=now() WHERE id=$1',
          [formulation.id, reviewState]
        );
      }

      const blocked = await confirmGoalFor(
        f,
        saved.json().caseVersion,
        saved.json().goalId,
        saved.json().goalVersion,
        'goal-confirm-pf-gate-' + crypto.randomUUID()
      );
      expect(blocked.statusCode, blocked.body).toBe(409);
      expect(blocked.json().code).toBe('CASE_PHASE_CONFLICT');

      const goal = await admin.query(
        "SELECT confirmation_state FROM goals " +
          "WHERE case_id=$1 AND lifecycle_status='ACTIVE'",
        [f.caseId]
      );
      expect(goal.rows[0].confirmation_state).toBe('UNCONFIRMED');
    }
  );

  it('rejects a saved Goal after a newer current formulation supersedes its exact binding', async () => {
    const f = await fixture('goal-stale-formulation');
    const scene = await finishA2010ForGoal(f);
    const formulation = await currentGoalFormulation(f);
    const saved = await saveGoalFor(
      f,
      scene.caseVersion,
      formulation,
      'goal-save-stale-formulation-' + crypto.randomUUID()
    );
    expect(saved.statusCode, saved.body).toBe(201);

    await admin.query('BEGIN');
    try {
      await admin.query(
        "UPDATE problem_formulations SET status='SUPERSEDED',updated_at=now() WHERE id=$1",
        [formulation.id]
      );
      await admin.query(
        `INSERT INTO problem_formulations (
           family_id,case_id,version,status,review_state,
           primary_problem,key_factors,evidence_refs,unknowns,conflicts,
           scene_fit,alternative_explanations,reassessment_conditions,
           exit_conditions,user_response,confirmed_by_person_id,confirmed_at,
           dependency_refs,supersedes_version
         )
         SELECT family_id,case_id,version+1,'CONFIRMED','CURRENT',
                primary_problem,key_factors,evidence_refs,unknowns,conflicts,
                scene_fit,alternative_explanations,reassessment_conditions,
                exit_conditions,
                jsonb_build_object(
                  'kind','CONFIRM',
                  'actorPersonId',$2::text,
                  'respondedAt',now()::text
                ),
                $2::uuid,now(),dependency_refs,version
           FROM problem_formulations
          WHERE id=$1`,
        [formulation.id, f.manager.personId]
      );
      await admin.query('COMMIT');
    } catch (error) {
      await admin.query('ROLLBACK');
      throw error;
    }

    const blocked = await confirmGoalFor(
      f,
      saved.json().caseVersion,
      saved.json().goalId,
      saved.json().goalVersion,
      'goal-confirm-stale-formulation-' + crypto.randomUUID()
    );
    expect(blocked.statusCode, blocked.body).toBe(409);
    expect(blocked.json().code).toBe('CASE_PHASE_CONFLICT');
  });

  it('supersedes an unconfirmed Goal version and rejects confirmation of the stale predecessor', async () => {
    const f = await fixture('goal-successor');
    const scene = await finishA2010ForGoal(f);
    const formulation = await currentGoalFormulation(f);

    const first = await saveGoalFor(
      f,
      scene.caseVersion,
      formulation,
      'goal-save-successor-v1-' + crypto.randomUUID()
    );
    expect(first.statusCode, first.body).toBe(201);

    const second = await saveGoalFor(
      f,
      first.json().caseVersion,
      formulation,
      'goal-save-successor-v2-' + crypto.randomUUID(),
      { reviewPoint: 'Review after 10 days.', currentObservationSelection: await carryGoalObservation(f, first.json().goalId, first.json().goalVersion) }
    );
    expect(second.statusCode, second.body).toBe(201);
    expect(second.json().goalId).toBe(first.json().goalId);
    expect(second.json().goalVersion).toBe(first.json().goalVersion + 1);

    const stale = await confirmGoalFor(
      f,
      second.json().caseVersion,
      first.json().goalId,
      first.json().goalVersion,
      'goal-confirm-stale-version-' + crypto.randomUUID()
    );
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json().code).toBe('CASE_PHASE_CONFLICT');

    const versions = await admin.query(
      'SELECT version,lifecycle_status,confirmation_state ' +
        'FROM goals WHERE case_id=$1 AND goal_id=$2 ORDER BY version',
      [f.caseId, first.json().goalId]
    );
    expect(versions.rows).toEqual([
      {
        version: first.json().goalVersion,
        lifecycle_status: 'SUPERSEDED',
        confirmation_state: 'UNCONFIRMED',
      },
      {
        version: second.json().goalVersion,
        lifecycle_status: 'ACTIVE',
        confirmation_state: 'UNCONFIRMED',
      },
    ]);
  });

  it('rolls back Goal confirmation and Case advancement when confirmation audit fails', async () => {
    const f = await fixture('goal-atomic-rollback');
    const scene = await finishA2010ForGoal(f);
    const formulation = await currentGoalFormulation(f);
    const saved = await saveGoalFor(
      f,
      scene.caseVersion,
      formulation,
      'goal-save-atomic-' + crypto.randomUUID()
    );
    expect(saved.statusCode, saved.body).toBe(201);

    await admin.query(`
      CREATE OR REPLACE FUNCTION goal_runtime_fail_confirm_audit()
      RETURNS trigger LANGUAGE plpgsql AS $goal$
      BEGIN
        IF NEW.event_type = 'GOAL_CONFIRMED'
           AND NEW.family_id = '${f.familyId}'::uuid THEN
          RAISE EXCEPTION 'GOAL_RUNTIME_CONFIRM_AUDIT_FAILURE';
        END IF;
        RETURN NEW;
      END $goal$;
      DROP TRIGGER IF EXISTS goal_runtime_fail_confirm_audit_trigger
        ON business_audit_events;
      CREATE TRIGGER goal_runtime_fail_confirm_audit_trigger
        BEFORE INSERT ON business_audit_events
        FOR EACH ROW EXECUTE FUNCTION goal_runtime_fail_confirm_audit();
    `);

    try {
      const failed = await confirmGoalFor(
        f,
        saved.json().caseVersion,
        saved.json().goalId,
        saved.json().goalVersion,
        'goal-confirm-atomic-failure-' + crypto.randomUUID()
      );
      expect(failed.statusCode, failed.body).toBe(500);
      expect(failed.json().code).toBe('INTERNAL_ERROR');

      const kase = await app.inject({
        method: 'GET',
        url: '/api/v1/cases/' + f.caseId,
        headers: auth(f.manager.token),
      });
      expect(kase.statusCode).toBe(200);
      expect(kase.json()).toMatchObject({
        phase: 'GOALS',
        version: saved.json().caseVersion,
      });

      const goal = await admin.query(
        'SELECT confirmation_state,confirmed_by_person_id,confirmed_at ' +
          'FROM goals WHERE case_id=$1 AND lifecycle_status=\'ACTIVE\'',
        [f.caseId]
      );
      expect(goal.rows[0]).toMatchObject({
        confirmation_state: 'UNCONFIRMED',
        confirmed_by_person_id: null,
        confirmed_at: null,
      });

      const traces = await admin.query(
        `SELECT
           (SELECT count(*)::int FROM case_events
             WHERE case_id=$1 AND event_type='CASE_GOAL_CONFIRMED') AS events,
           (SELECT count(*)::int FROM business_audit_events
             WHERE family_id=$2 AND event_type='GOAL_CONFIRMED') AS audits`,
        [f.caseId, f.familyId]
      );
      expect(traces.rows[0]).toEqual({ events: 0, audits: 0 });
    } finally {
      await admin.query(
        `DROP TRIGGER IF EXISTS goal_runtime_fail_confirm_audit_trigger
           ON business_audit_events;
         DROP FUNCTION IF EXISTS goal_runtime_fail_confirm_audit()`
      );
    }
  });

  it.each([false, true])('revalidates a pinned Goal Consent dependency after SAVE (revoked=%s)', async (revoked) => {
    const f = await fixture(revoked ? 'goal-consent-revoked-dependency' : 'goal-consent-current-dependency');
    const scene = await finishA2010ForGoal(f);
    const formulation = await currentGoalFormulation(f);
    const noticeHash = getCurrentNoticeHash();
    // An unbound grant affects neither the actor's Compliance profile nor the formulation.
    const { rows: [grant] } = await admin.query(
      `WITH request AS (
         INSERT INTO guardian_consent_requests
           (family_id,guardian_person_id,declared_age_band,notice_version,notice_hash,status,expires_at,completed_at)
         VALUES ($1,$2,'UNDER_14','v1',$4,'GRANTED',now()+interval '1 hour',now())
         RETURNING id
       )
       INSERT INTO consent_records
         (family_id,guardian_person_id,guardian_account_id,purpose,decision,
          version,onboarding_request_id,notice_version,notice_hash,policy_version,evidence)
       SELECT $1,$2,$3,'UNDER_14_GUARDIAN_CONSENT','GRANTED',1,id,'v1',$4,'v1',$5::jsonb
         FROM request RETURNING id`,
      [f.familyId, f.manager.personId, f.manager.accountId, noticeHash, JSON.stringify({
        channel: 'TEST',
        accepted_text_hash: 'b'.repeat(64),
        declared_age_band: 'UNDER_14',
        client_ip_hash: 'c'.repeat(64),
        user_agent_hash: 'd'.repeat(64),
      })]
    );
    const dependencyRefs = [
      ...formulation.dependencyRefs,
      { type: 'CONSENT', id: grant.id, version: 1 },
    ];
    const saved = await saveGoalFor(f, scene.caseVersion, formulation, crypto.randomUUID(), { dependencyRefs });
    expect(saved.statusCode, saved.body).toBe(201);

    if (revoked) {
      const revocation = await revokeConsent(app, f.manager.token, crypto.randomUUID(), grant.id);
      expect(revocation.statusCode, revocation.body).toBe(200);
      const { rows } = await admin.query(
        "SELECT decision,version FROM consent_records WHERE id=$1 OR supersedes_id=$1 ORDER BY version",
        [grant.id]
      );
      expect(rows).toEqual([
        { decision: 'GRANTED', version: 1 },
        { decision: 'REVOKED', version: 2 },
      ]);
    }

    const { caseVersion, goalId, goalVersion } = saved.json();
    const confirmation = await confirmGoalFor(f, caseVersion, goalId, goalVersion, crypto.randomUUID());
    expect(confirmation.statusCode, confirmation.body).toBe(revoked ? 409 : 200);
    if (revoked) {
      expect(confirmation.json().code).toBe('CONSENT_BLOCKED');
      const resave = await saveGoalFor(f, caseVersion, formulation, crypto.randomUUID(), { dependencyRefs });
      expect(resave.statusCode, resave.body).toBe(409);
      expect(resave.json().code).toBe('CONSENT_BLOCKED');

      const { rows } = await admin.query(
        `SELECT c.phase,c.version,g.confirmation_state
           FROM cases c JOIN goals g ON g.case_id=c.id
          WHERE c.id=$1 AND g.goal_id=$2`,
        [f.caseId, goalId]
      );
      expect(rows).toEqual([{ phase: 'GOALS', version: caseVersion, confirmation_state: 'UNCONFIRMED' }]);
    }
  });

  it('re-checks Authorization and Consent at confirmation time', async () => {
    const f = await fixture('goal-auth-consent');
    const scene = await finishA2010ForGoal(f);
    const formulation = await currentGoalFormulation(f);
    const saved = await saveGoalFor(
      f,
      scene.caseVersion,
      formulation,
      'goal-save-auth-consent-' + crypto.randomUUID()
    );
    expect(saved.statusCode, saved.body).toBe(201);

    const nonManager = await loginWithLabel(
      app,
      'goal-non-manager-' + crypto.randomUUID()
    );
    await admin.query(
      'INSERT INTO family_members (family_id,person_id) VALUES ($1,$2)',
      [f.familyId, nonManager.personId]
    );
    const denied = await app.inject({
      method: 'POST',
      url: '/api/v1/cases/' + f.caseId + '/goals',
      headers: {
        ...auth(nonManager.token),
        'idempotency-key': 'goal-auth-denied-' + crypto.randomUUID(),
        'if-match': '"case-v' + saved.json().caseVersion + '"',
      },
      payload: {
        operation: 'CONFIRM',
        goalId: saved.json().goalId,
        goalVersion: saved.json().goalVersion,
      },
    });
    expect(denied.statusCode).toBe(404);
    expect(denied.json().code).toBe('CASE_NOT_FOUND');

    const guardian = await loginWithLabel(
      app,
      'goal-guardian-' + crypto.randomUUID()
    );
    await admin.query(
      'INSERT INTO family_members (family_id,person_id) VALUES ($1,$2)',
      [f.familyId, guardian.personId]
    );

    const noticeHash = getCurrentNoticeHash();
    const request = await admin.query(
      `INSERT INTO guardian_consent_requests
         (family_id,guardian_person_id,subject_person_id,declared_age_band,
          notice_version,notice_hash,status,expires_at,completed_at)
       VALUES ($1,$2,$3,'UNDER_14','v1',$4,'GRANTED',
               now()+interval '1 hour',now())
       RETURNING id`,
      [f.familyId, guardian.personId, f.manager.personId, noticeHash]
    );
    const consent = await admin.query(
      `INSERT INTO consent_records
         (family_id,guardian_person_id,guardian_account_id,purpose,decision,
          version,onboarding_request_id,bound_person_id,bound_at,
          notice_version,notice_hash,policy_version,evidence)
       VALUES ($1,$2,$3,'UNDER_14_GUARDIAN_CONSENT','GRANTED',1,$4,$5,now(),
               'v1',$6,'v1',$7::jsonb)
       RETURNING id`,
      [
        f.familyId,
        guardian.personId,
        guardian.accountId,
        request.rows[0].id,
        f.manager.personId,
        noticeHash,
        JSON.stringify({
          channel: 'TEST',
          accepted_text_hash: 'b'.repeat(64),
          declared_age_band: 'UNDER_14',
          client_ip_hash: 'c'.repeat(64),
          user_agent_hash: 'd'.repeat(64),
        }),
      ]
    );
    await admin.query(
      `UPDATE person_compliance_profiles
          SET age_band='UNDER_14',
              minor_mode=true,
              guardian_person_id=$2,
              guardian_consent_record_id=$3,
              guardian_consent_version=1,
              verified_source='GUARDIAN_RELAY',
              updated_at=now()
        WHERE person_id=$1`,
      [f.manager.personId, guardian.personId, consent.rows[0].id]
    );

    const revoked = await revokeConsent(
      app,
      guardian.token,
      'goal-consent-revoke-' + crypto.randomUUID(),
      consent.rows[0].id
    );
    expect(revoked.statusCode, revoked.body).toBe(200);

    const blocked = await confirmGoalFor(
      f,
      saved.json().caseVersion,
      saved.json().goalId,
      saved.json().goalVersion,
      'goal-confirm-consent-blocked-' + crypto.randomUUID()
    );
    expect(blocked.statusCode, blocked.body).toBe(409);
    expect(blocked.json().code).toBe('CONSENT_BLOCKED');

    const kase = await app.inject({
      method: 'GET',
      url: '/api/v1/cases/' + f.caseId,
      headers: auth(f.manager.token),
    });
    expect(kase.json().phase).toBe('GOALS');
    const goal = await admin.query(
      'SELECT confirmation_state FROM goals WHERE case_id=$1 AND lifecycle_status=\'ACTIVE\'',
      [f.caseId]
    );
    expect(goal.rows[0].confirmation_state).toBe('UNCONFIRMED');
  });

  it('preserves a confirmed Goal when the same parent corrects supporting evidence', async () => {
    const f = await fixture('goal-source-correction');
    const prepared = await finishA2010ForGoal(f);
    const formulation = await currentGoalFormulation(f);
    const availableNode = prepared.nodes.find((node: { nodeCode: string }) => node.nodeCode === 'A3000');
    const originalResponse = await answerParentAssessment(f, 'YES', prepared.caseVersion, availableNode?.revision ?? 0);
    expect(originalResponse.statusCode, originalResponse.body).toBe(200);
    const originalScene = originalResponse.json();
    const originalNode = originalScene.nodes.find((node: { nodeCode: string }) => node.nodeCode === 'A3000');
    expect(originalNode.status).toBe('COMPLETED');

    const { rows: [original] } = await admin.query(
      `SELECT id, content, source_person_id FROM assertions
        WHERE case_id=$1 AND content LIKE 'DUFA:v1:a3000.emotionAttention:%'`,
      [f.caseId]
    );
    expect(original).toMatchObject({ source_person_id: f.manager.personId });
    const sourceRef = { type: 'ASSERTION', id: original.id };
    const saved = await saveGoalFor(f, originalScene.caseVersion, formulation, 'goal-save-source-correction', {
      baselineRefs: [sourceRef],
      dependencyRefs: [...formulation.dependencyRefs, { type: 'EVIDENCE', evidence: sourceRef }],
    });
    expect(saved.statusCode, saved.body).toBe(201);
    const { goalId, goalVersion, caseVersion } = saved.json();
    const confirmed = await confirmGoalFor(f, caseVersion, goalId, goalVersion, 'goal-confirm-source-correction');
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    expect(confirmed.json().phase).toBe('PLANNING');

    const readGoal = async () => (await admin.query(
      `SELECT review_state, to_jsonb(goals) - 'review_state' - 'updated_at' AS preserved
        FROM goals WHERE case_id=$1 AND goal_id=$2 AND version=$3`,
      [f.caseId, goalId, goalVersion]
    )).rows[0];
    const before = await readGoal();
    expect(before).toMatchObject({
      review_state: 'CURRENT',
      preserved: {
        lifecycle_status: 'ACTIVE',
        confirmation_state: 'CONFIRMED',
        confirmed_by_person_id: f.manager.personId,
        confirmed_at: expect.any(String),
      },
    });

    const correction = await answerParentAssessment(f, 'NO', confirmed.json().caseVersion, originalNode.revision);
    expect(correction.statusCode, correction.body).toBe(200);
    const { rows: evidenceHistory } = await admin.query(
      `SELECT id, content, source_person_id, supersedes_id
        FROM assertions WHERE id=$1 OR supersedes_id=$1 ORDER BY supersedes_id NULLS FIRST`,
      [original.id]
    );
    expect(evidenceHistory).toEqual([
      { ...original, supersedes_id: null },
      {
        id: expect.any(String),
        content: 'DUFA:v1:a3000.emotionAttention:{"state":"NO"}',
        source_person_id: f.manager.personId,
        supersedes_id: original.id,
      },
    ]);
    expect(await readGoal()).toEqual({ ...before, review_state: 'NEEDS_REVIEW' });
    const { rows: reviewAudit } = await admin.query(
      `SELECT actor_account_id, metadata FROM business_audit_events
        WHERE family_id=$1 AND resource_id=$2 AND event_type='GOAL_REVIEW_STATE_CHANGED'`,
      [f.familyId, goalId]
    );
    expect(reviewAudit).toEqual([{
      actor_account_id: f.manager.accountId,
      metadata: expect.objectContaining({
        goalId,
        goalVersion,
        fromReviewState: 'CURRENT',
        toReviewState: 'NEEDS_REVIEW',
        dependency: { type: 'EVIDENCE', evidence: sourceRef },
      }),
    }]);
    const { rows: [caseAfter] } = await admin.query('SELECT phase FROM cases WHERE id=$1', [f.caseId]);
    expect(caseAfter.phase).toBe('PLANNING');
  });

});
