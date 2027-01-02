import { recordGoalFixtureObservation, withGoalFixtureObservation } from '../support/goal-v3-observation-fixture.js';
import { runIdempotentCommandInTransaction } from '../../apps/server/api/src/idempotency.js';
import { intakeTestConsumer, prepareIntakeFixture, readIntakePublicationRef } from '../support/intake-publication.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { buildApp } from '../../apps/server/api/src/app.js';
import type { RoleplayAdapter } from '../../apps/server/api/src/services/digital-use-roleplay-adapter.js';
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import { hashPayload, getRoleplaySession, readIntakeQuestionSceneSnapshot, recordStatement } from '@xiaoshuyin/domain';
import { resolveFamilyAllianceContent } from '@xiaoshuyin/scenes/digital-use';
import { createAdminPool } from '../setup/db.js';
import {
  auth,
  commandHeaders,
  createFamily,
  createMember,
  login,
  loginWithLabel,
  type LoginResult,
} from '../setup/api.js';
import {
  acceptInvite,
  createCase,
  declineParticipation,
  invite,
} from '../setup/participation.js';
import {
  candidateSession,
  confirmerDecision,
  startBinding,
} from '../setup/identity-binding.js';
import {
  TEST_A5001_PACKAGE,
  TEST_A5002_PACKAGE,
  TestProfessionalReviewContentProvider,
  TestPresentationProfessionalReviewProvider,
  normalizedReviewResponse,
} from '../support/digital-use-review-professional-content.js';

vi.mock('@xiaoshuyin/domain', async (importOriginal) => {
  const domain = await importOriginal<typeof import('@xiaoshuyin/domain')>();
  return { ...domain, getRoleplaySession: vi.fn(domain.getRoleplaySession) };
});

interface Fixture {
  manager: LoginResult;
  familyId: string;
  caseId: string;
  targetPersonId: string;
  scene: any;
}

function a1001(impact = true) {
  return {
    devices: ['PHONE'],
    purposeDurations: {
      learningResearchHomework: {
        state: 'KNOWN',
        minutesPerDay: 30,
        certainty: 'ESTIMATE',
      },
      necessaryContact: {
        state: 'KNOWN',
        minutesPerDay: 15,
        certainty: 'EXACT',
      },
      entertainmentGamingVideoSocialNonLearning: {
        state: 'KNOWN',
        minutesPerDay: 90,
        certainty: 'ESTIMATE',
      },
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
    expectedDuration: {
      state: 'KNOWN',
      minutesPerDay: 90,
      certainty: 'ESTIMATE',
    },
    reason: {
      state: 'KNOWN',
      text: 'Reduce disruption around daily routines.',
    },
    priorMethods: { state: 'UNKNOWN' },
    observedEffect: { state: 'UNKNOWN' },
    difficulties: {
      state: 'KNOWN',
      text: 'Transitions are difficult.',
    },
  };
}

function familySelfAssessment() {
  return {
    kind: 'SELF_ASSESSMENT',
    answers: {
      emotionAttention: 'YES',
      negotiatedAgreement: 'YES',
      trustsAgreement: 'YES',
      familyCoordination: 'YES',
      parentEmotionFluctuation: 'YES',
      keepsPromises: 'YES',
    },
  };
}

const COMPLIANCE_POLICY_TEST_LOCK_PREFIX =
  'test:compliance-policy:';

function compliancePolicyTestLockKey(featureCode: string): string {
  return `${COMPLIANCE_POLICY_TEST_LOCK_PREFIX}${featureCode}:v1`;
}

async function ensureVerticalCompliancePolicy(
  client: pg.Client,
  featureCode: string,
  minorAccessRule: 'BASELINE' | 'MINORS_BLOCKED'
): Promise<void> {
  const { rows } = await client.query<{
    policy_version: number;
    anthropomorphic_applicability: string;
    minor_access_rule: string;
    ai_disclosure_rule: string;
    generated_content_label_rule: string;
    usage_reminder_rule: string;
  }>(
    `SELECT policy_version,anthropomorphic_applicability,minor_access_rule,
            ai_disclosure_rule,generated_content_label_rule,usage_reminder_rule
       FROM compliance_feature_policies
      WHERE feature_code=$1
        AND feature_contract_revision='v1'
        AND superseded_by_policy_id IS NULL
      ORDER BY policy_version DESC
      LIMIT 1`,
    [featureCode]
  );
  const current = rows[0] ?? null;
  if (
    current !== null &&
    current.anthropomorphic_applicability === 'NOT_APPLICABLE' &&
    current.minor_access_rule === minorAccessRule &&
    current.ai_disclosure_rule === 'BASELINE' &&
    current.generated_content_label_rule === 'BASELINE' &&
    current.usage_reminder_rule === 'BASELINE'
  ) {
    return;
  }

  const { rows: maxRows } = await client.query<{ max_version: number | null }>(
    `SELECT max(policy_version)::int AS max_version
       FROM compliance_feature_policies
      WHERE feature_code=$1
        AND feature_contract_revision='v1'`,
    [featureCode]
  );
  const nextVersion = (maxRows[0]?.max_version ?? 0) + 1;
  await client.query(
    `SELECT app.publish_compliance_feature_policy(
       $1,'v1',$2,$3,
       'NOT_APPLICABLE',$4,'BASELINE','BASELINE','BASELINE',
       'Digital Use vertical convergence test basis',
       'evidence://vertical-convergence/test',
       now() - interval '1 minute',
       $5
     )`,
    [
      featureCode,
      current?.policy_version ?? null,
      nextVersion,
      minorAccessRule,
      `test:vertical-convergence:${featureCode}:${nextVersion}`,
    ]
  );
}

describe('Digital Use vertical convergence', () => {
  let app: FastifyInstance;
  let noPublicationApp: FastifyInstance;
  let intakeFixture: Awaited<ReturnType<typeof prepareIntakeFixture>>;
  let productionBoundaryApp: FastifyInstance;
  let readableReviewApp:FastifyInstance;
  let admin: pg.Pool;
  let appPool: pg.Pool;
  let migrator: pg.Client;
  let adapterAvailable = false;
  const professionalReviewProvider = new TestProfessionalReviewContentProvider();
  const readableReviewProvider=new TestPresentationProfessionalReviewProvider();

  let roleplayAdapterRef='test:vertical-roleplay-v1';
  let rotateAdapterOnAvailability: string | null = null;
  let rotateAdapterOnAuthority: { remaining: number; ref: string } | null = null;
  const roleplayProfessionalSource={status:'APPROVED_PUBLISHED' as const,version:'test-professional-roleplay-v1',authorityRef:'test-authority:vertical-roleplay-v1'};
  const roleplayBinding={modelRef:'test-model:vertical-v1',promptVersionRef:'test-prompt:vertical-v1',modelAuthorityRef:'test-authority:model:vertical-v1',promptAuthorityRef:'test-authority:prompt:vertical-v1'};
  let rotateSourceOnAuthority: {remaining:number; apply:()=>void} | null=null;

  const roleplayAdapter: RoleplayAdapter = {
    get adapterRef(){return roleplayAdapterRef;},
    async isAvailable() {
      if (rotateAdapterOnAvailability !== null) {
        roleplayAdapterRef = rotateAdapterOnAvailability;
        rotateAdapterOnAvailability = null;
      }
      return adapterAvailable;
    },
    async createTurn(input) {
      return {
        simulatedParentOutput: `vertical-parent:${input.simulatedChildInput}`,
        adapterRef:roleplayAdapterRef,
        modelRef: input.expectedModelRef,
        promptVersionRef: input.expectedPromptVersionRef,
      };
    },
  };

  const intakePublication = intakeTestConsumer(() => intakeFixture);

  beforeAll(async () => {
    app = await buildApp({
      intakePublication,
      phoneUseContract: {
        roleplayAdapter,
        roleplayProfessionalContent: roleplayProfessionalSource,
        roleplayModelPromptAuthority: async () => {
          if (rotateAdapterOnAuthority !== null && --rotateAdapterOnAuthority.remaining === 0) {
            roleplayAdapterRef = rotateAdapterOnAuthority.ref;
            rotateAdapterOnAuthority = null;
          }
          if(rotateSourceOnAuthority!==null&&--rotateSourceOnAuthority.remaining===0){
            const apply=rotateSourceOnAuthority.apply;rotateSourceOnAuthority=null;apply();
          }
          return {
            model:{status:'CURRENT_APPROVED',modelRef:roleplayBinding.modelRef,authorityRef:roleplayBinding.modelAuthorityRef},
            prompt:{status:'CURRENT_APPROVED',promptVersionRef:roleplayBinding.promptVersionRef,authorityRef:roleplayBinding.promptAuthorityRef},
          };
        },
      },
      digitalUseReview: {
        professionalContent: professionalReviewProvider,
      },
    });
    await app.ready();
    noPublicationApp = await buildApp();
    await noPublicationApp.ready();
    productionBoundaryApp = await buildApp({ intakePublication });
    await productionBoundaryApp.ready();
    readableReviewApp=await buildApp({intakePublication,digitalUseReview:{professionalContent:readableReviewProvider}});
    await readableReviewApp.ready();
    admin = createAdminPool();
    appPool = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
    migrator = new pg.Client({
      connectionString: process.env['MIGRATION_DATABASE_URL'],
    });
    await migrator.connect();
    intakeFixture = await prepareIntakeFixture(app, admin, appPool);

    for (const [featureCode, ageRule] of [
      ['DIGITAL_USE_ASSESSMENT_RUNTIME', 'BASELINE'],
      ['DIGITAL_USE_FAMILY_ALLIANCE_RUNTIME', 'BASELINE'],
      ['DIGITAL_USE_ROLEPLAY_A4003', 'MINORS_BLOCKED'],
    ] as const) {
      // These policies are global test fixtures. Hold a session advisory lock
      // for the full suite so another integration file cannot temporarily
      // supersede the policy while Golden E2E is executing.
      await migrator.query(
        'SELECT pg_advisory_lock(hashtextextended($1,0))',
        [compliancePolicyTestLockKey(featureCode)]
      );
      await ensureVerticalCompliancePolicy(migrator, featureCode, ageRule);
    }
  });

  afterAll(async () => {
    await admin.query(
      `UPDATE compliance_feature_policies
          SET superseded_by_policy_id = NULL
        WHERE feature_code IN (
          'DIGITAL_USE_ASSESSMENT_RUNTIME',
          'DIGITAL_USE_FAMILY_ALLIANCE_RUNTIME',
          'DIGITAL_USE_ROLEPLAY_A4003'
        )
          AND feature_contract_revision='v1'`
    ).catch(() => undefined);
    await admin.query(
      `DELETE FROM compliance_feature_policies
        WHERE feature_code IN (
          'DIGITAL_USE_ASSESSMENT_RUNTIME',
          'DIGITAL_USE_FAMILY_ALLIANCE_RUNTIME',
          'DIGITAL_USE_ROLEPLAY_A4003'
        )
          AND feature_contract_revision='v1'`
    ).catch(() => undefined);
    for (const featureCode of [
      'DIGITAL_USE_ASSESSMENT_RUNTIME',
      'DIGITAL_USE_FAMILY_ALLIANCE_RUNTIME',
      'DIGITAL_USE_ROLEPLAY_A4003',
    ] as const) {
      await migrator.query(
        'SELECT pg_advisory_unlock(hashtextextended($1,0))',
        [compliancePolicyTestLockKey(featureCode)]
      ).catch(() => undefined);
    }
    await migrator.end().catch(() => undefined);
    await appPool.end().catch(() => undefined);
    await admin.end().catch(() => undefined);
    await noPublicationApp.close();
    await productionBoundaryApp.close();
    await readableReviewApp.close();
    await app.close();
  });

  async function fixture(
    label: string,
    targetApp: FastifyInstance = app,
    knownManager?: LoginResult
  ): Promise<Fixture> {
    const manager = knownManager ?? await loginWithLabel(targetApp, `du-vertical-${label}`);
    const family = await createFamily(targetApp, manager.token, `du-vertical-${label}`);
    expect(family.statusCode, family.body).toBe(201);
    const familyId = family.json().id as string;

    const child = await createMember(targetApp, manager.token, familyId, `du-vertical-target-${label}`, {
      ageBand: 'MINOR_14_17',
      ageBandSource: 'OTHER_MEMBER_RELAY',
    });
    expect(child.statusCode, child.body).toBe(201);
    const targetPersonId = child.json().personId as string;

    const kase = await createCase(targetApp, manager.token, `du-vertical-${label}`);
    expect(kase.statusCode, kase.body).toBe(201);
    const caseId = kase.json().id as string;

    const message = await targetApp.inject({
      method: 'POST',
      url: `/api/v1/cases/${caseId}/messages`,
      headers: commandHeaders(manager.token, `du-vertical-msg-${label}`),
      payload: {
        content: 'Digital use is disrupting current family routines.',
      },
    });
    expect(message.statusCode, message.body).toBe(201);

    const start = await targetApp.inject({
      method: 'POST',
      url: `/api/v1/cases/${caseId}/assessments`,
      headers: commandHeaders(manager.token, `du-vertical-start-${label}`),
      payload: { expectedCaseVersion: kase.json().version, targetPersonId },
    });
    expect(start.statusCode, start.body).toBe(200);
    expect(start.json().targetPersonId).toBe(targetPersonId);
    expect(start.json().currentNode?.nodeCode).toBe('A1001');

    return {
      manager,
      familyId,
      caseId,
      targetPersonId,
      scene: start.json(),
    };
  }

  async function getScene(
    f: Fixture,
    targetApp: FastifyInstance = app
  ): Promise<any> {
    const response = await targetApp.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}/scene`,
      headers: auth(f.manager.token),
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().targetPersonId).toBe(f.targetPersonId);
    return response.json();
  }

  async function respondNode(
    f: Fixture,
    nodeCode: string,
    response: Record<string, unknown>,
    extra: Record<string, unknown> = {},
    targetApp: FastifyInstance = app
  ): Promise<any> {
    const scene = await getScene(f, targetApp);
    const node = scene.nodes.find((item: any) => item.nodeCode === nodeCode);
    expect(node, `${nodeCode} must be materialized before response`).toBeTruthy();

    let intakeReference: string | undefined;
    if ((nodeCode === '01002' || nodeCode === '01003') && extra.expectedIntakePublicationRef === undefined) {
      const prompt = await targetApp.inject({
        method: 'GET', url: `/api/v1/cases/${f.caseId}/scene/nodes/${nodeCode}`,
        headers: auth(f.manager.token),
      });
      expect(prompt.statusCode, prompt.body).toBe(200);
      intakeReference = prompt.json().content.intakePublicationRef;
      expect(intakeReference).toBeTruthy();
    }

    const result = await targetApp.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/scene/nodes/${nodeCode}/responses`,
      headers: commandHeaders(
        f.manager.token,
        `du-vertical-${nodeCode.toLowerCase()}-${crypto.randomUUID()}`
      ),
      payload: {
        targetPersonId: f.targetPersonId,
        expectedCaseVersion: scene.caseVersion,
        expectedNodeRevision: node.revision,
        expectedScenePackageVersion: scene.scenePackageVersion,
        response,
        ...(intakeReference ? { expectedIntakePublicationRef: intakeReference } : {}),
        ...extra,
      },
    });
    expect(result.statusCode, result.body).toBe(200);
    return result.json();
  }

  async function confirmCurrentFormulation(
    f: Fixture,
    targetApp: FastifyInstance = app
  ): Promise<any> {
    const current = await targetApp.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}/problem-formulations/current`,
      headers: auth(f.manager.token),
    });
    expect(current.statusCode, current.body).toBe(200);
    expect(current.json().current?.status).toBe('PRESENTED');

    const scene = await getScene(f, targetApp);
    const formulation = current.json().current;
    const confirmed = await targetApp.inject({
      method: 'POST',
      url:
        `/api/v1/cases/${f.caseId}/problem-formulations/` +
        `${formulation.version}/confirm`,
      headers: {
        ...commandHeaders(f.manager.token, 'du-vertical-pf-confirm'),
        'if-match': `"case-v${scene.caseVersion}"`,
      },
      payload: {},
    });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    expect(confirmed.json().current?.status).toBe('CONFIRMED');

    const refreshed = await getScene(f, targetApp);
    const caseRow = await admin.query(
      `SELECT phase::text AS phase FROM cases WHERE id=$1`,
      [f.caseId]
    );
    expect(caseRow.rows[0].phase).toBe('GOALS');
    return refreshed;
  }

  function supportedGoalDependencies(formulation: any) {
    const supported = (formulation.dependencyRefs ?? []).filter(
      (dependency: any) =>
        dependency.type === 'EVIDENCE' || dependency.type === 'CONSENT'
    );
    expect(supported.length).toBeGreaterThan(0);
    return supported;
  }

  async function confirmGoalCompatibleFormulation(
    f: Fixture,
    scene: any
  ): Promise<any> {
    const current = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}/problem-formulations/current`,
      headers: auth(f.manager.token),
    });
    expect(current.statusCode, current.body).toBe(200);
    const formulation = current.json().current;
    expect(formulation?.status).toBe('PRESENTED');

    const supportedDependencies = supportedGoalDependencies(formulation);
    let confirmVersion = formulation.version as number;
    let confirmCaseVersion = scene.caseVersion as number;

    if (supportedDependencies.length !== formulation.dependencyRefs.length) {
      const corrected = await app.inject({
        method: 'POST',
        url:
          `/api/v1/cases/${f.caseId}/problem-formulations/` +
          formulation.version +
          '/corrections',
        headers: {
          ...commandHeaders(
            f.manager.token,
            `phase2-t1-pf-correction-${crypto.randomUUID()}`
          ),
          'if-match': `"case-v${scene.caseVersion}"`,
        },
        payload: {
          changes: {
            dependencyRefs: supportedDependencies,
          },
          note: 'Use only dependencies that Goal V1 can authoritatively revalidate.',
        },
      });
      expect(corrected.statusCode, corrected.body).toBe(201);
      expect(corrected.json().current?.status).toBe('PRESENTED');
      expect(
        corrected.json().current?.dependencyRefs.every(
          (dependency: any) =>
            dependency.type === 'EVIDENCE' || dependency.type === 'CONSENT'
        )
      ).toBe(true);
      confirmVersion = corrected.json().current.version;
      confirmCaseVersion = corrected.json().caseVersion;
    }

    const confirmed = await app.inject({
      method: 'POST',
      url:
        `/api/v1/cases/${f.caseId}/problem-formulations/` +
        confirmVersion +
        '/confirm',
      headers: {
        ...commandHeaders(
          f.manager.token,
          `phase2-t1-pf-confirm-${crypto.randomUUID()}`
        ),
        'if-match': `"case-v${confirmCaseVersion}"`,
      },
      payload: {},
    });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    expect(confirmed.json().current?.status).toBe('CONFIRMED');

    const refreshed = await getScene(f);
    const caseRow = await admin.query(
      'SELECT phase::text AS phase FROM cases WHERE id=$1',
      [f.caseId]
    );
    expect(caseRow.rows[0].phase).toBe('GOALS');
    return refreshed;
  }

  async function advanceToGoalReady(f: Fixture): Promise<any> {
    await respondNode(f, 'A1001', a1001(true));
    await respondNode(f, '01002', {
      state: 'KNOWN',
      selections: ['A'],
    });
    let scene = await respondNode(f, '01003', {
      state: 'KNOWN',
      selection: 'A',
    });
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A2003')?.status)
      .toBe('AVAILABLE');

    scene = await confirmGoalCompatibleFormulation(f, scene);
    await respondNode(f, 'A2003', a2003Response());
    await respondNode(f, 'A2004', { decision: 'YES' });
    await respondNode(f, 'A2005', { decision: 'WILLING' });
    await respondNode(f, 'A2007', {
      timeline: {
        reviewDate: '2026-12-01',
        cadence: 'weekly',
      },
    });
    scene = await respondNode(f, 'A2010', {
      action: 'GENERATE_SUMMARY',
    });
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A2010')?.status)
      .toBe('COMPLETED');
    return scene;
  }

  async function currentConfirmedGoalFormulation(f: Fixture): Promise<any> {
    const current = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}/problem-formulations/current`,
      headers: auth(f.manager.token),
    });
    expect(current.statusCode, current.body).toBe(200);
    const formulation = current.json().current;
    expect(formulation?.status).toBe('CONFIRMED');

    const persisted = await admin.query<{
      case_id: string;
      version: number;
      status: string;
      review_state: string;
    }>(
      `SELECT case_id,version,status::text AS status,review_state::text AS review_state
         FROM problem_formulations
        WHERE case_id=$1 AND version=$2`,
      [f.caseId, formulation.version]
    );
    expect(persisted.rows).toHaveLength(1);
    expect(persisted.rows[0]).toEqual({
      case_id: f.caseId,
      version: formulation.version,
      status: 'CONFIRMED',
      review_state: 'CURRENT',
    });
    return formulation;
  }

  function phase2T1GoalSavePayload(formulation: any) {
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

  async function savePhase2T1Goal(
    f: Fixture,
    caseVersion: number,
    formulation: any
  ) {
    return app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/goals`,
      headers: {
        ...auth(f.manager.token),
        'idempotency-key': `phase2-t1-goal-save-${crypto.randomUUID()}`,
        'if-match': `"case-v${caseVersion}"`,
      },
      payload: withGoalFixtureObservation(phase2T1GoalSavePayload(formulation), await recordGoalFixtureObservation(app, {
        token: f.manager.token, caseId: f.caseId, caseVersion, formulationId: formulation.id, formulationVersion: formulation.version,
      })),
    });
  }

  async function confirmPhase2T1Goal(
    f: Fixture,
    caseVersion: number,
    goalId: string,
    goalVersion: number
  ) {
    return app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/goals`,
      headers: {
        ...auth(f.manager.token),
        'idempotency-key': `phase2-t1-goal-confirm-${crypto.randomUUID()}`,
        'if-match': `"case-v${caseVersion}"`,
      },
      payload: {
        operation: 'CONFIRM',
        goalId,
        goalVersion,
      },
    });
  }

  async function advanceToParallelLanes(
    f: Fixture,
    targetApp: FastifyInstance = app
  ): Promise<any> {
    await respondNode(f, 'A1001', a1001(true), {}, targetApp);
    await respondNode(f, '01002', {
      state: 'KNOWN',
      selections: ['A'],
    }, {}, targetApp);
    let scene = await respondNode(f, '01003', {
      state: 'KNOWN',
      selection: 'A',
    }, {}, targetApp);
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A2003')?.status)
      .toBe('AVAILABLE');

    scene = await confirmCurrentFormulation(f, targetApp);
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A2003')?.status)
      .toBe('AVAILABLE');

    await respondNode(f, 'A2003', a2003Response(), {}, targetApp);
    await respondNode(f, 'A2004', { decision: 'YES' }, {}, targetApp);
    await respondNode(f, 'A2005', { decision: 'WILLING' }, {}, targetApp);
    await respondNode(f, 'A2007', {
      timeline: {
        reviewDate: '2026-12-01',
        cadence: 'weekly',
      },
    }, {}, targetApp);
    scene = await respondNode(f, 'A2010', {
      action: 'GENERATE_SUMMARY',
    }, {}, targetApp);

    expect(scene.activeNodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ nodeCode: 'A3000', status: 'AVAILABLE' }),
      expect.objectContaining({ nodeCode: 'A4001', status: 'AVAILABLE' }),
    ]));
    return scene;
  }


  async function bindAndRespondCanonicalParticipant(
    f: Fixture,
    label: string,
    personId = f.targetPersonId,
    decision: 'ACCEPT' | 'DECLINE' = 'ACCEPT'
  ): Promise<{ personId: string; participationId: string; token: string }> {
    const created = await invite(
      app,
      f.manager.token,
      f.caseId,
      personId,
      `phase3-${label}-invite-${crypto.randomUUID()}`
    );
    expect(created.statusCode, created.body).toBe(201);
    expect(created.json().state).toBe('PENDING');

    const target = {
      guardian: f.manager,
      familyId: f.familyId,
      targetPersonId: personId,
      invitationToken: created.json().inviteToken as string,
      participationId: created.json().participationId as string,
    };
    const runtime = { app, admin };
    const { contextToken, attemptId } = await startBinding(
      runtime,
      target,
      `phase3_${label}_binding_${crypto.randomUUID()}`
    );
    const confirmed = await confirmerDecision(
      runtime,
      f.manager.token,
      attemptId,
      { personId, decision: 'AFFIRM' }
    );
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    expect(confirmed.json().state).toBe('COMMITTED');

    const session = await candidateSession(runtime, contextToken);
    expect(session.statusCode, session.body).toBe(200);
    expect(session.json().binding).toBe('COMMITTED');
    const token = session.json().sessionToken as string;

    const response = decision === 'ACCEPT'
      ? await acceptInvite(app, token, target.invitationToken, `phase3-${label}-accept`)
      : await declineParticipation(app, token, target.participationId, `phase3-${label}-decline`);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({
      id: target.participationId,
      personId,
      state: decision === 'ACCEPT' ? 'ACTIVE' : 'DECLINED',
    });
    return { personId, participationId: target.participationId, token };
  }

  async function completeCanonicalSleepRuntime(f: Fixture): Promise<any> {
    let scene = await respondNode(f, 'A3000', familySelfAssessment());
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A3002')?.status)
      .toBe('AVAILABLE');

    scene = await respondNode(
      f,
      'A3002',
      {
        kind: 'TARGET_SELECTION',
        confirmed: true,
        selectedTargets: ['SLEEP'],
      },
      { expectedSelectionRevision: scene.targetSelectionRevision ?? 0 }
    );
    let sleep = scene.targets.find((target: any) => target.targetCode === 'SLEEP');
    expect(sleep?.selected).toBe(true);

    scene = await respondNode(
      f,
      'A3010',
      {
        kind: 'TARGET_DEFINITION',
        concreteTargetText: 'Keep a consistent sleep schedule this week.',
      },
      {
        expectedSelectionRevision: sleep.selectionRevision,
        expectedTargetRevision: sleep.revision,
      }
    );
    sleep = scene.targets.find((target: any) => target.targetCode === 'SLEEP');

    scene = await respondNode(
      f,
      'A3011',
      {
        kind: 'FEASIBILITY',
        feasibility: {
          problemBehavior: {
            concreteBehavior: { state: 'KNOWN', text: 'Bedtime is currently inconsistent.' },
            need: { state: 'KNOWN', text: 'Evening decompression.' },
            motivationBenefit: { state: 'KNOWN', text: 'More rest the next day.' },
            abilityConditions: { state: 'KNOWN', text: 'Family can prepare earlier.' },
            challengeResistance: { state: 'UNKNOWN' },
          },
          replacementBehavior: {
            concreteQuantified: {
              state: 'KNOWN',
              concreteTargetText: 'Keep a consistent sleep schedule this week.',
            },
            need: { state: 'KNOWN', rating: 8 },
            motivationBenefit: { state: 'KNOWN', rating: 8 },
            abilityPossibility: { state: 'KNOWN', rating: 7 },
            challengeResistance: { state: 'UNKNOWN' },
          },
        },
      },
      {
        expectedSelectionRevision: sleep.selectionRevision,
        expectedTargetRevision: sleep.revision,
      }
    );
    sleep = scene.targets.find((target: any) => target.targetCode === 'SLEEP');

    scene = await respondNode(
      f,
      'A3012',
      {
        kind: 'PROGRESS',
        progress: {
          kind: 'GENERAL_MATRIX',
          taskPlan: { state: 'KNOWN', text: 'Start the bedtime routine earlier.' },
          communication: {
            needMatch: { state: 'KNOWN', text: 'Need discussed.' },
            motivationMatch: { state: 'KNOWN', text: 'Benefit discussed.' },
            abilityMatch: { state: 'KNOWN', text: 'Ability discussed.' },
            challengeResistance: { state: 'KNOWN', text: 'One barrier discussed.' },
          },
          childFeedback: {
            needMatch: { state: 'NOT_COLLECTED' },
            motivationMatch: { state: 'NOT_COLLECTED' },
            abilityMatch: { state: 'NOT_COLLECTED' },
            challengeResistance: { state: 'NOT_COLLECTED' },
          },
          userObservation: {
            needMatch: { state: 'KNOWN', text: 'Routine started earlier.' },
            motivationMatch: { state: 'KNOWN', text: 'Less bedtime resistance.' },
            abilityMatch: { state: 'KNOWN', text: 'Schedule was feasible.' },
            challengeResistance: { state: 'KNOWN', text: 'Late homework remains a barrier.' },
          },
          otherFamilyFeedback: {
            needMatch: { state: 'NOT_COLLECTED' },
            motivationMatch: { state: 'NOT_COLLECTED' },
            abilityMatch: { state: 'NOT_COLLECTED' },
            challengeResistance: { state: 'NOT_COLLECTED' },
          },
          modifyTarget: 'NO',
        },
        note: 'Phase 3 canonical A5001 E2E observation.',
      },
      {
        expectedSelectionRevision: sleep.selectionRevision,
        expectedTargetRevision: sleep.revision,
      }
    );
    return scene;
  }

  async function submitCanonicalA5001(f: Fixture, scene: any) {
    const selectedTargets = scene.targets
      .filter((target: any) => target.selected)
      .map((target: any) => ({
        targetId: target.id,
        targetCode: target.targetCode,
        targetRevision: target.revision,
      }));
    const node = scene.nodes.find((item: any) => item.nodeCode === 'A5001');
    return app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/scene/nodes/A5001/responses`,
      headers: commandHeaders(
        f.manager.token,
        `phase3-a5001-${crypto.randomUUID()}`
      ),
      payload: {
        targetPersonId: f.targetPersonId,
        expectedCaseVersion: scene.caseVersion,
        expectedNodeRevision: node?.revision ?? 0,
        expectedScenePackageVersion: 'v1',
        expectedSelectionRevision: scene.targetSelectionRevision,
        response: {
          kind: 'FAMILY_ALLIANCE_REVIEW',
          subject: {
            selectionRevision: scene.targetSelectionRevision,
            selectedTargets,
          },
          professionalPackage: TEST_A5001_PACKAGE,
          packageResponse: normalizedReviewResponse,
          evidenceRefs: [],
          provenance: [{
            kind: 'PARENT_AUTHORED_OBSERVATION',
            sourcePersonId: f.manager.personId,
          }],
        },
      },
    });
  }

  it('reads a legacy solution document from its exact timeline without writing it back', async () => {
    const f = await fixture('legacy-solution-read');
    const initial = await advanceToParallelLanes(f);
    const summary = initial.artifacts.find((artifact: any) => artifact.type === 'SOLUTION_SUMMARY');
    const timeline = initial.artifacts.find((artifact: any) => artifact.type === 'TIMELINE');
    await admin.query("UPDATE scene_artifacts SET data=data-'document' WHERE id=$1", [summary.id]);

    const scene = await getScene(f);
    expect(scene.downstream.available).toBe(true);
    expect(scene.reachableNodes.map((node: any) => node.nodeCode)).not.toContain('A2010');
    expect(scene.artifacts.find((artifact: any) => artifact.id === summary.id)).toEqual(summary);
    const node = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}/scene/nodes/A2010`,
      headers: auth(f.manager.token),
    });
    expect(node.statusCode, node.body).toBe(200);
    expect(node.json().artifacts).toEqual([summary]);
    const persisted = await admin.query('SELECT data,revision FROM scene_artifacts WHERE id=$1', [summary.id]);
    expect(persisted.rows[0]).toMatchObject({
      data: { derivedFromTimelineArtifactId: timeline.id },
      revision: summary.revision,
    });
    expect(persisted.rows[0].data).not.toHaveProperty('document');

    await withRlsTransaction(appPool, {
      familyId: f.familyId,
      accountId: f.manager.accountId,
      personId: f.manager.personId,
      purpose: 'FAMILY_MANAGEMENT',
    }, (tx) => tx.query(
      `INSERT INTO scene_artifacts
         (family_id,case_id,scene_package_version,artifact_type,schema_version,source_node_code,
          data,owner_person_id,visibility,source_refs,revision,supersedes_id)
       SELECT family_id,case_id,scene_package_version,artifact_type,schema_version,source_node_code,
              jsonb_set(data,'{timeline}','{"reviewDate":"2026-12-09"}'),
              owner_person_id,visibility,source_refs,revision+1,id
         FROM scene_artifacts WHERE id=$1`,
      [timeline.id]
    ));
    const historical = await getScene(f);
    expect(historical.artifacts.find((artifact: any) => artifact.id === summary.id)).toEqual(summary);

    await admin.query("UPDATE scene_artifacts SET source_refs='[]'::jsonb WHERE id=$1", [summary.id]);
    const unbound = await getScene(f);
    expect(unbound.artifacts.find((artifact: any) => artifact.id === summary.id).data)
      .not.toHaveProperty('document');
  });

  it('holds new work in both legacy lanes until the exact repaired solution is complete', async () => {
    const f = await fixture('legacy-solution-progression');
    const initial = await advanceToParallelLanes(f);
    const timeline = initial.artifacts.find((artifact: any) => artifact.type === 'TIMELINE');
    const summary = initial.artifacts.find((artifact: any) => artifact.type === 'SOLUTION_SUMMARY');
    const laneActions = [
      ['A3000', familySelfAssessment()],
      ['A4001', { contentVersion: 'phone-use-contract-v1', answers: [true, false, false, false, false] }],
    ] as const;
    const laneRequests = laneActions.map(([nodeCode, response]) => ({
      method: 'POST' as const,
      url: `/api/v1/cases/${f.caseId}/scene/nodes/${nodeCode}/responses`,
      headers: commandHeaders(f.manager.token, `legacy-lane-${nodeCode}-${crypto.randomUUID()}`),
      payload: {
        targetPersonId: f.targetPersonId,
        expectedCaseVersion: initial.caseVersion,
        expectedNodeRevision: initial.nodes.find((node: any) => node.nodeCode === nodeCode).revision,
        expectedScenePackageVersion: initial.scenePackageVersion,
        response,
      },
    }));
    const quizReplay = {
      ...laneRequests[1]!,
      headers: commandHeaders(f.manager.token, `legacy-lane-replay-${crypto.randomUUID()}`),
      payload: {
        ...laneRequests[1]!.payload,
        response: { contentVersion: 'phone-use-contract-v1', answers: [true, true, true, true, true] },
      },
    };
    const accepted = await app.inject(quizReplay);
    expect(accepted.statusCode, accepted.body).toBe(200);
    laneRequests[1]!.payload.expectedNodeRevision =
      accepted.json().nodes.find((node: any) => node.nodeCode === 'A4001').revision;

    await admin.query("UPDATE scene_artifacts SET data=data-'document' WHERE id=$1", [summary.id]);
    await admin.query(
      "UPDATE scene_artifacts SET data=jsonb_set(data,'{timeline}','{\"undecided\":false}') WHERE id=$1",
      [timeline.id]
    );
    const heldLanes = async () => {
      for (const request of laneRequests) {
        const held = await app.inject(request);
        expect(held.statusCode, held.body).toBe(409);
        expect(held.json().code).toBe('CASE_PHASE_CONFLICT');
      }
    };
    await heldLanes();
    const replay = await app.inject(quizReplay);
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toEqual(accepted.json());

    await admin.query('UPDATE scene_artifacts SET owner_person_id=$1 WHERE id=$2', [f.targetPersonId, summary.id]);
    const otherAuthor = await getScene(f);
    expect(otherAuthor.downstream).toMatchObject({ available: false, routeIntent: null });
    expect(otherAuthor.reachableNodes.map((node: any) => node.nodeCode)).not.toContain('A2010');
    await admin.query('UPDATE scene_artifacts SET owner_person_id=$1 WHERE id=$2', [f.manager.personId, summary.id]);

    const readCorrection = async (expected: 'A2007' | 'A2010') => {
      const scene = await getScene(f);
      expect(scene.downstream).toMatchObject({ available: false, routeIntent: expected });
      expect(scene.currentNode.nodeCode).toBe(expected);
      expect(scene.reachableNodes.map((node: any) => node.nodeCode)).toContain(expected);
      for (const nodes of [scene.activeNodes, scene.reachableNodes]) {
        expect(nodes.map((node: any) => node.nodeCode)).not.toContain('A3000');
        expect(nodes.map((node: any) => node.nodeCode)).not.toContain('A4001');
      }
      return scene.downstream.routeIntent;
    };
    await respondNode(f, await readCorrection('A2010'), { action: 'GENERATE_SUMMARY' });
    await heldLanes();
    await respondNode(f, await readCorrection('A2007'), { timeline: { reviewDate: '2026-12-03' } });
    await heldLanes();
    const repaired = await respondNode(f, await readCorrection('A2010'), { action: 'GENERATE_SUMMARY' });
    expect(repaired.downstream.available).toBe(true);
    expect(repaired.artifacts.find((artifact: any) => artifact.id === summary.id).data)
      .not.toHaveProperty('document');

    for (const request of laneRequests) {
      const resumed = await app.inject(request);
      expect(resumed.statusCode, resumed.body).toBe(200);
    }
    const final = await getScene(f);
    expect(final.activeNodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ nodeCode: 'A3001' }),
      expect.objectContaining({ nodeCode: 'A4002' }),
    ]));
    const newSummary = repaired.artifacts.find((artifact: any) =>
      artifact.type === 'SOLUTION_SUMMARY' && artifact.revision === 2
    );
    for (const [nodeCode] of laneActions) {
      expect(final.nodes.find((node: any) => node.nodeCode === nodeCode).inputRefs)
        .toEqual([{ type: 'SCENE_ARTIFACT', id: newSummary.id }]);
    }
  });

  it('rechecks the recorded solution for independent roleplay and contract commands', async () => {
    const f = await fixture('legacy-solution-direct-commands');
    const initial = await advanceToParallelLanes(f);
    await respondNode(f, 'A4001', {
      contentVersion: 'phone-use-contract-v1',
      answers: [true, false, false, false, false],
    });
    await respondNode(f, 'A4002', {
      contentVersion: 'phone-use-contract-v1',
      action: 'ACKNOWLEDGE_TEMPLATE',
    });
    const timeline = initial.artifacts.find((artifact: any) => artifact.type === 'TIMELINE');
    const summary = initial.artifacts.find((artifact: any) => artifact.type === 'SOLUTION_SUMMARY');
    await admin.query("UPDATE scene_artifacts SET data=data-'document' WHERE id=$1", [summary.id]);
    await admin.query(
      `UPDATE scene_artifacts SET data=jsonb_set(data,'{timeline}','{"undecided":false}') WHERE id=$1`,
      [timeline.id]
    );

    const roleplayRequest = {
      method: 'POST' as const,
      url: `/api/v1/cases/${f.caseId}/digital-use/roleplays`,
      headers: commandHeaders(f.manager.token, `legacy-roleplay-${crypto.randomUUID()}`),
      payload: {
        expectedCaseVersion: initial.caseVersion,
        professionalContentVersion: 'test-professional-roleplay-v1',
      },
    };
    const draft = { state: 'PENDING' };
    const draftRequest = {
      method: 'POST' as const,
      url: `/api/v1/cases/${f.caseId}/digital-use/contract/drafts`,
      headers: commandHeaders(f.manager.token, `legacy-contract-draft-${crypto.randomUUID()}`),
      payload: {
        expectedCaseVersion: initial.caseVersion,
        adultPartyPersonId: f.manager.personId,
        childPartyPersonId: f.targetPersonId,
        sourceTemplateVersion: 'phone-use-contract-v1',
        dependencyRefs: [],
        terms: {
          purpose: draft, phoneUseRules: draft, executionPeriod: draft, parentSupportMeasures: draft,
          supervisionMeasures: draft, incentives: draft, breachResponsibilities: draft,
        },
      },
    };
    for (const request of [roleplayRequest, draftRequest]) {
      const held = await app.inject(request);
      expect(held.statusCode, held.body).toBe(409);
      expect(held.json().code).toBe('CASE_PHASE_CONFLICT');
    }
    const effects = await admin.query(
      `SELECT (SELECT count(*)::int FROM roleplay_sessions WHERE case_id=$1) AS sessions,
              (SELECT count(*)::int FROM digital_use_contract_versions WHERE case_id=$1) AS contracts`,
      [f.caseId]
    );
    expect(effects.rows).toEqual([{ sessions: 0, contracts: 0 }]);

    await respondNode(f, 'A2010', { action: 'GENERATE_SUMMARY' });
    await respondNode(f, 'A2007', { timeline: { reviewDate: '2026-12-03' } });
    await respondNode(f, 'A2010', { action: 'GENERATE_SUMMARY' });
    adapterAvailable = true;
    try {
      const resumed = await app.inject(roleplayRequest);
      expect(resumed.statusCode, resumed.body).toBe(201);
    } finally {
      adapterAvailable = false;
    }
    const draftPrerequisites = await app.inject(draftRequest);
    expect(draftPrerequisites.statusCode, draftPrerequisites.body).toBe(409);
    expect(draftPrerequisites.json().code).toBe('PHONE_USE_CONTRACT_ILLEGAL_ENTRY');
  });

  it('A3000 serves six original v2 hints on first and cold reads without writing or gating the six answers', async () => {
    const code = `t_du_v2_${crypto.randomUUID()}`;
    const manager = await login(productionBoundaryApp, code);
    const f = await fixture('a3000-original-hints', productionBoundaryApp, manager);
    const reader = await buildApp();
    const origin = await reader.listen({ port: 0, host: '127.0.0.1' });
    const nodeUrl = origin + `/api/v1/cases/${f.caseId}/scene/nodes/A3000`;
    const read = (token?: string) => fetch(nodeUrl, { headers: token ? auth(token) : {} });
    // Compare the actual scoped rows, not just counts: reads may not mutate an existing row either.
    const snapshot = async () => (await admin.query(`SELECT
      (SELECT to_jsonb(c) FROM cases c WHERE c.id=$1) AS kase,
      (SELECT jsonb_agg(to_jsonb(n) ORDER BY n.id) FROM scene_node_states n WHERE n.case_id=$1) AS nodes,
      (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM scene_artifacts a WHERE a.case_id=$1) AS artifacts,
      (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM case_events e WHERE e.case_id=$1) AS events,
      (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM dialogue_messages m WHERE m.case_id=$1) AS messages,
      (SELECT jsonb_agg(to_jsonb(b) ORDER BY b.id) FROM business_audit_events b WHERE b.resource_id::text=$1::text) AS audit,
      (SELECT jsonb_agg(to_jsonb(k) ORDER BY k.id) FROM idempotency_keys k WHERE k.actor_account_id=$2) AS receipts`,
      [f.caseId, manager.accountId])).rows[0];
    const expectDenied = async (token: string | undefined, expected: number) => {
      const response = await read(token);
      expect(response.status).toBe(expected);
      const body = await response.json() as Record<string,unknown>;
      expect(body).not.toHaveProperty('content');
      expect(JSON.stringify(body)).not.toContain('自我评估提示');
    };
    try {
      await expectDenied(manager.token, 409); // Not yet materialized; reading cannot start the lane.
      await advanceToParallelLanes(f, productionBoundaryApp);
      const before = await snapshot();
      const first = await read(manager.token);
      expect(first.status).toBe(200);
      const content = (await first.json() as { content: { body: string } }).content;
      const v2 = 'digital-use-a3000-content-v2';
      expect(content).toMatchObject({ nodeCode: 'A3000', contentVersion: v2, availability: 'AVAILABLE',
        authorityKind: 'PRODUCT_FROZEN', question: null, missing: [],
        provenance: { contentVersion: v2, authorityDocument: 'Docs/V1产品需求.md',
          authorityDocumentVersion: 'v3.9', sourceBlob: '8eb660cd905d8fba4b52fe0f74bbc214b3113117',
          sectionHeading: '家庭手机使用联盟' } });
      expect(Buffer.byteLength(content.body, 'utf8')).toBe(3948);
      expect(createHash('sha256').update(content.body).digest('hex'))
        .toBe('4a7393e8f38c7e23c24d4290c9f10bf106d7b8412c4751ce7063c2e6dfd24075');
      expect(await snapshot()).toEqual(before);

      const allYes = familySelfAssessment();
      const allNo = { kind: allYes.kind, answers: Object.fromEntries(Object.keys(allYes.answers).map(k => [k, 'NO'])) };
      for (const answers of [allNo, allYes]) {
        const result = await respondNode(f, 'A3000', answers, {}, productionBoundaryApp);
        expect(result.nodes).toEqual(expect.arrayContaining([
          expect.objectContaining({ nodeCode: 'A3001' }), expect.objectContaining({ nodeCode: 'A3002' }),
        ]));
      }
      const artifacts = await admin.query(`SELECT revision, data FROM scene_artifacts
        WHERE case_id=$1 AND artifact_type='FAMILY_ALLIANCE_SELF_ASSESSMENT' ORDER BY revision`, [f.caseId]);
      expect(artifacts.rows.map(a => a.revision)).toEqual([1, 2]);
      for (const { data } of artifacts.rows) {
        expect(data).toMatchObject({ blockingResult: false, contentRef: {
          nodeCode: 'A3000', contentVersion: 'family-alliance-product-v1', sourceBlob: '8eb660cd905d8fba4b52fe0f74bbc214b3113117' } });
        expect(data.displayProjection.map((item: {key: string}) => item.key)).toEqual(Object.keys(allYes.answers));
      }
      expect((await fetch(origin + '/api/v1/auth/logout', { method: 'POST', headers: auth(manager.token) })).status).toBe(204);
      await expectDenied(manager.token, 401);
      const relogin = await fetch(origin + '/api/v1/auth/wechat', { method: 'POST', headers: {'content-type':'application/json'},
        body: JSON.stringify({ code }) });
      expect(relogin.status).toBe(200);
      const actor = await relogin.json() as { accountId:string; person:{id:string}; sessionToken:string };
      expect(actor.accountId).toBe(manager.accountId);
      expect(actor.person.id).toBe(manager.personId);
      expect(actor.sessionToken).not.toBe(manager.token);
      const outsider = await loginWithLabel(reader, 'original-hints-outsider');
      expect((await createFamily(reader, outsider.token, 'original-hints-outsider')).statusCode).toBe(201);
      const afterAnswers = await snapshot();
      const repeat = await read(actor.sessionToken);
      expect(repeat.status).toBe(200);
      expect((await repeat.json() as {content:unknown}).content).toEqual(content);
      await expectDenied(outsider.token, 404);
      await expectDenied(undefined, 401);
      expect(await snapshot()).toEqual(afterAnswers);
      // The fixture removes only this synthetic actor's current manager fact. This is NOT a transfer API.
      const adult = await createMember(reader, actor.sessionToken, f.familyId, 'original-hints-adult',
        { ageBand: 'ADULT', ageBandSource: 'OTHER_MEMBER_RELAY' });
      expect(adult.statusCode, adult.body).toBe(201);
      expect((await admin.query('UPDATE families SET created_by_person_id=$3 WHERE id=$1 AND created_by_person_id=$2',
        [f.familyId, manager.personId, adult.json().personId])).rowCount).toBe(1);
      const withdrawn = await snapshot();
      await expectDenied(actor.sessionToken, 404);
      expect(await snapshot()).toEqual(withdrawn);
    } finally {
      await reader.close();
    }
  });

  it('Golden E2E reaches real authority boundary without business-state fabrication', async () => {
    const f = await fixture('golden-e2e', productionBoundaryApp);
    const quizRequest = {
      method: 'GET' as const,
      url: `/api/v1/cases/${f.caseId}/scene/nodes/A4001`,
      headers: auth(f.manager.token),
    };
    const beforeEntry = await productionBoundaryApp.inject(quizRequest);
    expect(beforeEntry.statusCode, beforeEntry.body).toBe(409);
    expect(beforeEntry.json().code).toBe('SCENE_NODE_UNREACHABLE');
    let scene = await advanceToParallelLanes(f, productionBoundaryApp);
    const questionPage = await productionBoundaryApp.inject(quizRequest);
    expect(questionPage.statusCode, questionPage.body).toBe(200);
    const quizContent = questionPage.json().content;
    expect(quizContent).toMatchObject({
      availability: 'AVAILABLE', authorityKind: 'PRODUCT_FROZEN',
      contentVersion: 'phone-use-contract-v1', missing: [],
      quiz: { options: [{ value: true, label: '对' }, { value: false, label: '错' }] },
    });
    const product = readFileSync('Docs/V1产品需求.md', 'utf8');
    const preparation = product.split('## 制订手机使用合约的准备工作')[1]!.split('正误判断题：')[0]!.trim();
    expect(quizContent.body).toBe(preparation + '\n\n接下来请回答 5 道正误判断题。');
    expect(quizContent.quiz.preparationSectionHeading).toBe('## 制订手机使用合约的准备工作');
    expect(quizContent.quiz.items.map((item: { id: string }) => item.id)).toEqual(['Q1', 'Q2', 'Q3', 'Q4', 'Q5']);
    for (const item of quizContent.quiz.items) {
      expect(Object.keys(item).sort()).toEqual(['id', 'statement']);
      expect(item.statement.length).toBeGreaterThan(0);
    }
    // Wrong quiz answers are a real retry, not a forced node transition.
    scene = await respondNode(
      f,
      'A4001',
      {
        contentVersion: quizContent.contentVersion,
        answers: quizContent.quiz.items.map(() => quizContent.quiz.options[0].value),
      },
      {},
      productionBoundaryApp
    );
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A4001')?.status)
      .toBe('IN_PROGRESS');
    expect(scene.nodes.some((node: any) => node.nodeCode === 'A4002')).toBe(false);

    const feedbackPage = await productionBoundaryApp.inject(quizRequest);
    expect(feedbackPage.statusCode, feedbackPage.body).toBe(200);
    const feedback = feedbackPage.json().artifacts.find((item: { type: string }) => item.type === 'PHONE_USE_CONTRACT_QUIZ_ATTEMPT');
    expect(feedback.data.results.filter((item: { correct: boolean }) => !item.correct)).toEqual(
      ['Q2', 'Q3', 'Q4', 'Q5'].map(questionId => expect.objectContaining({
        questionId, explanation: expect.any(String),
      }))
    );
    const wrongAttempt = await admin.query<{ data: any }>(
      `SELECT data
         FROM scene_artifacts
        WHERE case_id=$1
          AND artifact_type='PHONE_USE_CONTRACT_QUIZ_ATTEMPT'
        ORDER BY revision DESC
        LIMIT 1`,
      [f.caseId]
    );
    expect(wrongAttempt.rows[0]?.data.allCorrect).toBe(false);
    expect(wrongAttempt.rows[0]?.data.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          correct: false,
          explanation: expect.any(String),
        }),
      ])
    );

    scene = await respondNode(
      f,
      'A4001',
      {
        contentVersion: 'phone-use-contract-v1',
        answers: [true, false, false, false, false],
      },
      {},
      productionBoundaryApp
    );
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A4002')?.status)
      .toBe('AVAILABLE');

    // Product-frozen template is readable. Professional examples are not
    // silently promoted when no Professional Reviewer authority is assigned.
    const template = await productionBoundaryApp.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}/digital-use/contract/template`,
      headers: auth(f.manager.token),
    });
    expect(template.statusCode, template.body).toBe(200);
    expect(template.json().meta).toMatchObject({
      contentVersion: 'phone-use-contract-v1',
      approved: true,
    });
    expect(template.json().meta).not.toHaveProperty('professionalApproval');

    const examples = await productionBoundaryApp.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}/digital-use/contract/examples`,
      headers: auth(f.manager.token),
    });
    expect(examples.statusCode, examples.body).toBe(409);
    expect(examples.json()).toMatchObject({
      code: 'PHONE_USE_CONTRACT_CONTENT_STALE',
    });

    scene = await respondNode(
      f,
      'A4002',
      {
        contentVersion: 'phone-use-contract-v1',
        action: 'ACKNOWLEDGE_TEMPLATE',
      },
      {},
      productionBoundaryApp
    );
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A4003')?.status)
      .toBe('AVAILABLE');

    // Production has no assigned Professional Content authority. A4003 must
    // HOLD without creating fake sessions/selections or unlocking A4004.
    const beforeHold = await getScene(f, productionBoundaryApp);
    const hold = await productionBoundaryApp.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/digital-use/roleplays`,
      headers: commandHeaders(f.manager.token, 'du-golden-a4003-hold'),
      payload: {
        expectedCaseVersion: beforeHold.caseVersion,
        professionalContentVersion: 'unassigned-production-roleplay',
      },
    });
    expect(hold.statusCode, hold.body).toBe(200);
    expect(hold.json()).toMatchObject({
      kind: 'HOLD',
      nodeCode: 'A4003',
      status: 'IN_PROGRESS',
      reasonCode: 'PROFESSIONAL_CONTENT_UNAVAILABLE',
    });

    const roleplayReadback = await admin.query(
      `SELECT
         (SELECT count(*)::int FROM roleplay_sessions WHERE case_id=$1) AS sessions,
         (SELECT count(*)::int FROM scene_artifacts
           WHERE case_id=$1
             AND artifact_type='PHONE_USE_ROLEPLAY_SELECTION') AS selections,
         (SELECT count(*)::int FROM scene_node_states
           WHERE case_id=$1 AND node_code='A4004') AS a4004`,
      [f.caseId]
    );
    expect(roleplayReadback.rows[0]).toEqual({
      sessions: 0,
      selections: 0,
      a4004: 0,
    });

    // Family Alliance continues independently on the same Case while A4003 is held.
    scene = await respondNode(
      f,
      'A3000',
      familySelfAssessment(),
      {},
      productionBoundaryApp
    );
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A4003')?.status)
      .toBe('IN_PROGRESS');
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A3002')?.status)
      .toBe('AVAILABLE');

    const a3000Artifact = await admin.query<{ data: any }>(
      `SELECT data
         FROM scene_artifacts
        WHERE case_id=$1
          AND artifact_type='FAMILY_ALLIANCE_SELF_ASSESSMENT'
        ORDER BY revision DESC
        LIMIT 1`,
      [f.caseId]
    );
    const a3000ContentRef = a3000Artifact.rows[0]?.data.contentRef;
    expect(a3000ContentRef).toMatchObject({
      nodeCode: 'A3000',
      contentVersion: 'family-alliance-product-v1',
      authorityDocument: 'Docs/V1产品需求.md',
      authorityDocumentVersion: 'v3.9',
      sourceBlob: '8eb660cd905d8fba4b52fe0f74bbc214b3113117',
    });
    expect(
      resolveFamilyAllianceContent(
        a3000ContentRef.nodeCode,
        a3000ContentRef.contentVersion
      ).body.length
    ).toBeGreaterThan(0);

    scene = await respondNode(
      f,
      'A3002',
      {
        kind: 'TARGET_SELECTION',
        confirmed: true,
        selectedTargets: ['SLEEP'],
      },
      { expectedSelectionRevision: scene.targetSelectionRevision ?? 0 },
      productionBoundaryApp
    );
    let sleep = scene.targets.find((target: any) => target.targetCode === 'SLEEP');
    expect(sleep?.selected).toBe(true);

    scene = await respondNode(
      f,
      'A3010',
      {
        kind: 'TARGET_DEFINITION',
        concreteTargetText: 'Keep a consistent sleep schedule this week.',
      },
      {
        expectedSelectionRevision: sleep.selectionRevision,
        expectedTargetRevision: sleep.revision,
      },
      productionBoundaryApp
    );
    sleep = scene.targets.find((target: any) => target.targetCode === 'SLEEP');

    scene = await respondNode(
      f,
      'A3011',
      {
        kind: 'FEASIBILITY',
        feasibility: {
          problemBehavior: {
            concreteBehavior: { state: 'KNOWN', text: 'Bedtime is currently inconsistent.' },
            need: { state: 'KNOWN', text: 'Evening decompression.' },
            motivationBenefit: { state: 'KNOWN', text: 'More rest the next day.' },
            abilityConditions: { state: 'KNOWN', text: 'Family can prepare earlier.' },
            challengeResistance: { state: 'UNKNOWN' },
          },
          replacementBehavior: {
            concreteQuantified: {
              state: 'KNOWN',
              concreteTargetText: 'Keep a consistent sleep schedule this week.',
            },
            need: { state: 'KNOWN', rating: 8 },
            motivationBenefit: { state: 'KNOWN', rating: 8 },
            abilityPossibility: { state: 'KNOWN', rating: 7 },
            challengeResistance: { state: 'UNKNOWN' },
          },
        },
      },
      {
        expectedSelectionRevision: sleep.selectionRevision,
        expectedTargetRevision: sleep.revision,
      },
      productionBoundaryApp
    );
    sleep = scene.targets.find((target: any) => target.targetCode === 'SLEEP');
    expect(sleep.feasibility).not.toHaveProperty('score');
    expect(sleep.feasibility).not.toHaveProperty('cutoff');

    scene = await respondNode(
      f,
      'A3012',
      {
        kind: 'PROGRESS',
        progress: {
          kind: 'GENERAL_MATRIX',
          taskPlan: { state: 'KNOWN', text: 'Start the bedtime routine earlier.' },
          communication: {
            needMatch: { state: 'KNOWN', text: 'Need discussed.' },
            motivationMatch: { state: 'KNOWN', text: 'Benefit discussed.' },
            abilityMatch: { state: 'KNOWN', text: 'Ability discussed.' },
            challengeResistance: { state: 'KNOWN', text: 'One barrier discussed.' },
          },
          childFeedback: {
            needMatch: { state: 'NOT_COLLECTED' },
            motivationMatch: { state: 'NOT_COLLECTED' },
            abilityMatch: { state: 'NOT_COLLECTED' },
            challengeResistance: { state: 'NOT_COLLECTED' },
          },
          userObservation: {
            needMatch: { state: 'KNOWN', text: 'Routine started earlier.' },
            motivationMatch: { state: 'KNOWN', text: 'Less bedtime resistance.' },
            abilityMatch: { state: 'KNOWN', text: 'Schedule was feasible.' },
            challengeResistance: { state: 'KNOWN', text: 'Late homework remains a barrier.' },
          },
          otherFamilyFeedback: {
            needMatch: { state: 'NOT_COLLECTED' },
            motivationMatch: { state: 'NOT_COLLECTED' },
            abilityMatch: { state: 'NOT_COLLECTED' },
            challengeResistance: { state: 'NOT_COLLECTED' },
          },
          modifyTarget: 'NO',
        },
        note: 'Golden E2E sleep progress observation.',
      },
      {
        expectedSelectionRevision: sleep.selectionRevision,
        expectedTargetRevision: sleep.revision,
      },
      productionBoundaryApp
    );
    sleep = scene.targets.find((target: any) => target.targetCode === 'SLEEP');

    scene = await respondNode(
      f,
      'A3013',
      { kind: 'HELP', action: 'VIEWED' },
      {
        expectedSelectionRevision: sleep.selectionRevision,
        expectedTargetRevision: sleep.revision,
      },
      productionBoundaryApp
    );
    sleep = scene.targets.find((target: any) => target.targetCode === 'SLEEP');
    expect(sleep.helpHistoryRefs).toHaveLength(1);

    const sleepHelpReadback = await admin.query<{ help_history_refs: any[] }>(
      `SELECT help_history_refs
         FROM digital_use_target_items
        WHERE case_id=$1
          AND target_code='SLEEP'
          AND superseded_at IS NULL`,
      [f.caseId]
    );
    const sleepHelpContentRef = sleepHelpReadback.rows[0]?.help_history_refs[0]?.contentRef;
    expect(sleepHelpContentRef).toMatchObject({
      nodeCode: 'A3013',
      contentVersion: 'family-alliance-product-v1',
      sourceBlob: '8eb660cd905d8fba4b52fe0f74bbc214b3113117',
    });
    expect(
      resolveFamilyAllianceContent(
        sleepHelpContentRef.nodeCode,
        sleepHelpContentRef.contentVersion
      ).body.length
    ).toBeGreaterThan(0);

    expect(scene.nodes.find((node: any) => node.nodeCode === 'A4003')?.status)
      .toBe('IN_PROGRESS');
    expect(scene.nodes.some((node: any) => node.nodeCode === 'A4004')).toBe(false);

    const caseReadback = await admin.query(
      `SELECT phase::text AS phase,status::text AS status
         FROM cases WHERE id=$1`,
      [f.caseId]
    );
    expect(caseReadback.rows[0]).toEqual({ phase: 'GOALS', status: 'OPEN' });
  });

  it.each([[false,'B','C','A2002'],[true,'B','C','A2003']] as const)('family review correction retained edge impact=%s binds only the corrected inputs and replays once',async(impact,from,to,branch)=>{
    const f=await fixture('same-route-'+branch);
    await respondNode(f,'A1001',a1001(impact));
    await respondNode(f,'01002',{state:'KNOWN',selections:[from]});
    const before=await respondNode(f,'01003',{state:'KNOWN',selection:'A'});
    const load=async()=> (await admin.query('SELECT node_code,status,revision,input_refs,output_refs FROM scene_node_states WHERE case_id=$1 AND node_code=ANY($2::text[]) ORDER BY node_code',[f.caseId,['01002','01003',branch]])).rows;
    const saved=await load();expect(saved[2]).toMatchObject({node_code:branch,status:'AVAILABLE'});
    const read=await app.inject({method:'GET',url:`/api/v1/cases/${f.caseId}/scene/nodes/01002`,headers:auth(f.manager.token)});
    expect(read.statusCode,read.body).toBe(200);
    const cmd={method:'POST' as const,url:`/api/v1/cases/${f.caseId}/scene/nodes/01002/responses`,
      headers:commandHeaders(f.manager.token,'same-route-'+crypto.randomUUID()),payload:{
        targetPersonId:f.targetPersonId,expectedCaseVersion:before.caseVersion,expectedNodeRevision:before.nodes.find((x:any)=>x.nodeCode==='01002').revision,
        expectedScenePackageVersion:before.scenePackageVersion,expectedIntakePublicationRef:read.json().content.intakePublicationRef,response:{state:'KNOWN',selections:[to]}}};
    const after=await app.inject(cmd);expect(after.statusCode,after.body).toBe(200);
    const now=await load();expect(now[2].status).toBe('AVAILABLE');expect(now[2].revision).toBeGreaterThan(saved[2].revision);
    const changed=now[0].output_refs.filter((r:any)=>!saved[0].output_refs.some((s:any)=>s.id===r.id));
    const old=saved[0].output_refs.filter((r:any)=>!now[0].output_refs.some((s:any)=>s.id===r.id));
    expect(changed.length).toBeGreaterThan(0);expect(old.length).toBeGreaterThan(0);
    for(const x of changed) expect(now[2].input_refs).toContainEqual(x);
    for(const x of old) {expect(saved[2].input_refs).toContainEqual(x);expect(now[2].input_refs).not.toContainEqual(x);}
    const relationship=await admin.query("SELECT id FROM assertions WHERE case_id=$1 AND content LIKE 'DUA:v1:01003.family_relationship:%'",[f.caseId]);
    expect(relationship.rows).toHaveLength(1);expect(now[2].input_refs).toContainEqual({type:'ASSERTION',id:relationship.rows[0].id});
    const repeated=await app.inject(cmd);expect(repeated.statusCode,repeated.body).toBe(200);expect(repeated.json()).toEqual(after.json());expect(await load()).toEqual(now);
  });

  it.each(['B','C','D','E'].flatMap(option => [
    ['A',option,'A2001','A2002'],[option,'A','A2002','A2001'],
  ]))(
    'family review correction %s to %s recalculates the already answered relationship without a new statement',
    async (initial,corrected,oldNode,newNode) => {
      const f=await fixture('family-review-'+initial+'-'+corrected);
      await respondNode(f,'A1001',a1001(false));
      await respondNode(f,'01002',{state:'KNOWN',selections:[initial]});
      const before=await respondNode(f,'01003',{state:'KNOWN',selection:'A'});
      const old=before.nodes.find((item:any)=>item.nodeCode===oldNode);
      expect(old?.status).toBe('AVAILABLE');
      const statements=()=>admin.query("select id from assertions where case_id=$1 and content like 'DUA:v1:01003.family_relationship:%' order by id",[f.caseId]);
      const original=(await statements()).rows;
      expect(original).toHaveLength(1);
      const after=await respondNode(f,'01002',{state:'KNOWN',selections:[corrected]});
      for(const view of [after,await getScene(f)]) {
        expect(view.nodes.find((n:any)=>n.nodeCode===newNode)?.status).toBe('AVAILABLE');
        expect(view.nodes.find((n:any)=>n.nodeCode===oldNode)?.status).toBe('SKIPPED');
      }
      expect((await statements()).rows).toEqual(original);
      // The same current inputs given directly must reach the same ordinary branch.
      const direct = await fixture('direct-'+initial+'-'+corrected);
      await respondNode(direct, 'A1001', a1001(false));
      await respondNode(direct, '01002', {state:'KNOWN',selections:[corrected]});
      const directResult = await respondNode(direct, '01003', {state:'KNOWN',selection:'A'});
      const active = (view:any) => view.activeNodes.map((n:any)=>n.nodeCode).sort();
      expect(active(after)).toEqual(active(directResult));
      const stale=await app.inject({method:'POST',url:`/api/v1/cases/${f.caseId}/scene/nodes/${oldNode}/responses`,
        headers:commandHeaders(f.manager.token,'stale-'+crypto.randomUUID()),payload:{
          targetPersonId:f.targetPersonId,expectedCaseVersion:before.caseVersion,expectedNodeRevision:old.revision,
          expectedScenePackageVersion:before.scenePackageVersion,response:{choice:'OTHER_CONTENT'},
        }});
      expect(stale.statusCode,stale.body).toBe(409);
      expect(['STALE_NODE_REVISION','SCENE_NODE_UNREACHABLE']).toContain(stale.json().code);
    }
  );


  const responseForTriage = (node:string, value:string):Record<string,unknown> =>
    value==='UNKNOWN'||value==='DECLINED'?{state:value}:node==='01002'?{state:'KNOWN',selections:[value]}:{state:'KNOWN',selection:value};
  it.each([false,true].flatMap(impact=>['01002','01003'].flatMap(node=>['UNKNOWN','DECLINED','F'].flatMap(intermediate=>
    (impact?['B']:['A','B']).map(final=>[impact,node,intermediate,final] as const)))))('family multistep recovery actual final evidence and usable route %s/%s/%s/%s',async(impact,node,intermediate,final)=>{
    const f=await fixture(`multistep-${impact}-${node}-${intermediate}-${final}`), direct=await fixture(`multistep-direct-${impact}-${node}-${intermediate}-${final}`);
    const other=node==='01002'?'01003':'01002';const prefix=(x:string)=>x==='01002'?'DUA:v1:01002.emotion:%':'DUA:v1:01003.family_relationship:%';
    const history=async(fx:Fixture,x:string)=>(await admin.query('SELECT id,supersedes_id,content FROM assertions WHERE case_id=$1 AND content LIKE $2 ORDER BY recorded_at,id',[fx.caseId,prefix(x)])).rows;
    await respondNode(f,'A1001',a1001(impact));await respondNode(f,'01002',responseForTriage('01002','A'));const before=await respondNode(f,'01003',responseForTriage('01003','A'));
    const originalBranch=impact?'A2003':'A2001';expect(before.nodes.find((n:any)=>n.nodeCode===originalBranch)?.status).toBe('AVAILABLE');
    const retained=await history(f,other);expect(retained).toHaveLength(1);const original=await history(f,node);expect(original).toHaveLength(1);
    const pfHistory=async()=>(await admin.query('SELECT id,version,status::text,review_state::text FROM problem_formulations WHERE case_id=$1 ORDER BY version',[f.caseId])).rows;
    const oldPf=await pfHistory();if(impact)expect(oldPf).toHaveLength(1);
    const intermediateView=await respondNode(f,node,responseForTriage(node,intermediate));expect(intermediateView.nodes.find((n:any)=>n.nodeCode===originalBranch)?.status).toBe('SKIPPED');
    if(intermediate==='F')expect(intermediateView.nodes.find((n:any)=>n.nodeCode===(node==='01002'?'01005':'01006'))?.status).toBe('AVAILABLE');
    else expect(intermediateView.nodes.find((n:any)=>n.nodeCode===node)?.status).toBe('IN_PROGRESS');
    const after=await respondNode(f,node,responseForTriage(node,final));
    await respondNode(direct,'A1001',a1001(impact));await respondNode(direct,'01002',responseForTriage('01002',node==='01002'?final:'A'));const directView=await respondNode(direct,'01003',responseForTriage('01003',node==='01003'?final:'A'));
    const branch=impact?'A2003':final==='A'?'A2001':'A2002';const active=(view:any)=>view.activeNodes.map((n:any)=>n.nodeCode).sort();
    expect(after.nodes.find((n:any)=>n.nodeCode===branch)?.status).toBe('AVAILABLE');expect(active(after)).toEqual(active(directView));expect(active(await getScene(f))).toEqual(active(directView));
    const current=await history(f,node);expect(current).toHaveLength(3);expect(current[0].id).toBe(original[0].id);expect(current[1].supersedes_id).toBe(current[0].id);expect(current[2].supersedes_id).toBe(current[1].id);expect(JSON.parse(current[2].content.slice(prefix(node).length-1))).toEqual(responseForTriage(node,final));
    expect(await history(f,other)).toEqual(retained);
    if(impact){const pfs=await pfHistory();const prior=pfs.find((x:any)=>x.id===oldPf[0].id);expect(prior).toBeDefined();expect(prior.review_state).toBe('NEEDS_REVIEW');}
    const next=await app.inject({method:'GET',url:`/api/v1/cases/${f.caseId}/scene/nodes/${branch}`,headers:auth(f.manager.token)});expect(next.statusCode,next.body).toBe(200);expect(next.json().node.status).toBe('AVAILABLE');
    const continued=await respondNode(f,branch,branch==='A2003'?a2003Response():{choice:'OTHER_CONTENT'});expect(continued.nodes.find((n:any)=>n.nodeCode===branch)?.status).toBe('COMPLETED');
    if(impact){const pfs=await pfHistory();expect(pfs.find((x:any)=>x.id===oldPf[0].id).review_state).toBe('NEEDS_REVIEW');}
  },60000);

  it.each(['UNKNOWN','DECLINED','F'])('family multistep recovery actual confirmed old formulation retains prior history in GOALS through %s',async(intermediate)=>{
    const f=await fixture(`multistep-confirmed-${intermediate}`);
    await respondNode(f,'A1001',a1001(true));await respondNode(f,'01002',responseForTriage('01002','A'));
    await respondNode(f,'01003',responseForTriage('01003','A'));await confirmCurrentFormulation(f);
    const getCurrent=async()=>(await admin.query('SELECT id,status::text,review_state::text FROM problem_formulations WHERE case_id=$1 ORDER BY version',[f.caseId])).rows;
    const old=await getCurrent();expect(old).toHaveLength(1);expect(old[0].status).toBe('CONFIRMED');
    await respondNode(f,'01003',responseForTriage('01003',intermediate));
    const after=await respondNode(f,'01003',responseForTriage('01003','B'));
    expect(after.nodes.find((n:any)=>n.nodeCode==='A2003')?.status).toBe('AVAILABLE');
    const continued=await respondNode(f,'A2003',a2003Response());expect(continued.nodes.find((n:any)=>n.nodeCode==='A2003')?.status).toBe('COMPLETED');
    expect(await getCurrent()).toEqual([{...old[0],review_state:'NEEDS_REVIEW'}]);
    expect((await admin.query('SELECT phase::text AS phase FROM cases WHERE id=$1',[f.caseId])).rows[0].phase).toBe('GOALS');
  },60000);

  it('recovers INSUFFICIENT Evidence in place without false completion', async () => {
    const f = await fixture('insufficient');
    await respondNode(f, 'A1001', a1001(false));

    let scene = await respondNode(f, '01002', { state: 'UNKNOWN' });
    const held = scene.nodes.find((node: any) => node.nodeCode === '01002');
    expect(held).toMatchObject({ status: 'IN_PROGRESS' });
    expect(held.branchReasonCodes).toContain('INTEGRATED_TRIAGE_INSUFFICIENT');
    expect(scene.nodes.some((node: any) => node.nodeCode === '01003')).toBe(false);

    async function readQuestionNode(nodeCode: '01002' | '01003') {
      const response = await app.inject({
        method: 'GET',
        url: `/api/v1/cases/${f.caseId}/scene/nodes/${nodeCode}`,
        headers: auth(f.manager.token),
      });
      expect(response.statusCode, response.body).toBe(200);
      return response.json();
    }
    const heldRead = await readQuestionNode('01002');
    expect(heldRead.node).toEqual(held);
    expect(heldRead.recovery).toEqual(scene.recovery);
    expect(heldRead.recovery).toMatchObject({ correctionTargetNodeCode: '01002' });

    scene = await withRlsTransaction(appPool, {
      familyId: f.familyId,
      accountId: f.manager.accountId,
      personId: f.manager.personId,
      purpose: 'FAMILY_MANAGEMENT',
    }, async (reader) => {
      const isolation = await reader.query('SHOW transaction_isolation');
      expect(isolation.rows[0].transaction_isolation).toBe('read committed');
      const before = await readIntakeQuestionSceneSnapshot(reader, f.caseId);
      expect(before?.nodes.find((node) => node.node_code === '01002')?.status).toBe('IN_PROGRESS');
      expect(before?.evidence.some((entry) => entry.content.startsWith('DUA:v1:01002.emotion:'))).toBe(true);

      const corrected = await respondNode(f, '01002', { state: 'KNOWN', selections: ['A'] });
      const after = await readIntakeQuestionSceneSnapshot(reader, f.caseId);
      expect(after?.nodes.find((node) => node.node_code === '01002')?.status).toBe('COMPLETED');
      expect(after?.nodes.find((node) => node.node_code === '01003')?.status).toBe('AVAILABLE');
      expect(after?.evidence).toEqual([]);
      return corrected;
    });
    expect(scene.nodes.find((node: any) => node.nodeCode === '01002')?.status)
      .toBe('COMPLETED');
    expect(scene.nodes.find((node: any) => node.nodeCode === '01003')?.status)
      .toBe('AVAILABLE');
    const nextRead = await readQuestionNode('01003');
    expect(nextRead.node).toEqual(scene.nodes.find((node: any) => node.nodeCode === '01003'));
    expect(nextRead.recovery).toEqual(scene.recovery);
    expect(nextRead.targetPersonId).toBe(scene.targetPersonId);

    const history = await admin.query(
      `SELECT id,supersedes_id
         FROM assertions
        WHERE case_id=$1
          AND content LIKE 'DUA:v1:01002.emotion:%'
        ORDER BY recorded_at,id`,
      [f.caseId]
    );
    expect(history.rows.length).toBeGreaterThanOrEqual(2);
    expect(history.rows.some((row) => row.supersedes_id !== null)).toBe(true);
  });

  it('uses exact published 01002 and 01003 over the authenticated HTTP routes', async () => {
    const { inputs } = intakeFixture;
    const consumerApp = app;
    const f=await fixture('protected-exact-intake', consumerApp);
    await respondNode(f,'A1001',a1001(true),{},consumerApp);
    let previousRef: string | undefined;
    for (const item of inputs) {
      const url=`/api/v1/cases/${f.caseId}/scene/nodes/${item.nodeCode}`;
      const read=await consumerApp.inject({method:'GET',url,headers:auth(f.manager.token)});
      expect(read.statusCode,read.body).toBe(200);
      expect(read.headers['cache-control']).toBe('private, no-store');
      expect(read.json().content.question).toEqual(item.content);
      const token=read.json().content.intakePublicationRef;
      expect(token).toBeTruthy();
      const versioned = read.json();
      if (previousRef) {
        const wrong = await consumerApp.inject({method:'POST',url:url+'/responses',
          headers:commandHeaders(f.manager.token,crypto.randomUUID()),payload:{
            targetPersonId:f.targetPersonId,expectedCaseVersion:versioned.caseVersion,expectedNodeRevision:versioned.node.revision,
            expectedIntakePublicationRef:previousRef,response:{state:'KNOWN',selection:'F'},
          }});
        expect(wrong.statusCode, wrong.body).toBe(409);
      }
      const response = item.nodeCode==='01002' ? {state:'KNOWN',selections:['A']} : {state:'KNOWN',selection:'F'};
      const changed=await respondNode(f,item.nodeCode,response,{expectedIntakePublicationRef:token},consumerApp);
      if (item.nodeCode==='01003') expect(changed.nodes.some((node:any)=>node.nodeCode==='01006')).toBe(true);
      previousRef=token;
    }
  });

  it.each(['01002', '01003'] as const)(
    'serializes %s HTTP answers and publication withdrawal in both orders',
    async nodeCode => {
      const publication = await prepareIntakeFixture(app, admin, appPool);
      const entered = Promise.withResolvers<number>();
      const resume = Promise.withResolvers<void>();
      let pause = false;
      const consumerApp = await buildApp({ intakePublication: {
        authority: publication.authority,
        async resolveEligibilityFacts(tx, input) {
          if (pause) {
            const { rows } = await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
            entered.resolve(rows[0]!.pid);
            await resume.promise;
          }
          return intakePublication.resolveEligibilityFacts(tx, input);
        },
      } });
      const cases = [];
      try {
        for (const name of ['answer-first', 'withdraw-first']) {
          const f = await fixture(`${nodeCode}-${name}`, consumerApp);
          await respondNode(f, 'A1001', a1001(true), {}, consumerApp);
          if (nodeCode === '01003') {
            await respondNode(f, '01002', { state: 'KNOWN', selections: ['A'] }, {}, consumerApp);
          }
          const url = `/api/v1/cases/${f.caseId}/scene/nodes/${nodeCode}`;
          const prompt = await consumerApp.inject({ method: 'GET', url, headers: auth(f.manager.token) });
          expect(prompt.statusCode, prompt.body).toBe(200);
          const body = prompt.json();
          cases.push({ f, answer: () => consumerApp.inject({
            method: 'POST', url: `${url}/responses`,
            headers: commandHeaders(f.manager.token, crypto.randomUUID()),
            payload: { targetPersonId: f.targetPersonId, expectedCaseVersion: body.caseVersion,
              expectedNodeRevision: body.node.revision, expectedIntakePublicationRef: body.content.intakePublicationRef,
              response: nodeCode === '01002' ? { state: 'KNOWN', selections: ['A', 'F'] }
                : { state: 'KNOWN', selection: 'A' } },
          }) });
        }

        pause = true;
        const answer = cases[0]!.answer();
        const pid = await Promise.race([entered.promise, answer.then(response => {
          throw new Error(`Answer ended before acquisition: ${response.statusCode} ${response.body}`);
        })]);
        const withdrawal = publication.retire(nodeCode);
        const outcomes = Promise.all([answer, withdrawal]);
        try {
          await expect.poll(async () => {
            const { rows } = await admin.query<{ waiting: boolean }>(
              'SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))) AS waiting',
              [pid]
            );
            return rows[0]!.waiting;
          }).toBe(true);
        } finally {
          pause = false;
          resume.resolve();
          await outcomes;
        }
        const [accepted, retired] = await outcomes;
        expect(accepted.statusCode, accepted.body).toBe(200);
        const nextNode = nodeCode === '01002' ? '01005' : 'A2003';
        expect(accepted.json().nodes.some((node: any) => node.nodeCode === nextNode)).toBe(true);
        expect(retired.lifecycleStatus).toBe('RETIRED');
        const before = await getScene(cases[1]!.f, consumerApp);
        const rejected = await cases[1]!.answer();
        expect(rejected.statusCode, rejected.body).toBe(503);
        expect(await getScene(cases[1]!.f, consumerApp)).toEqual(before);
      } finally {
        resume.resolve();
        await consumerApp.close();
      }
    }
  );

  it('requires the new exact publication reference after the selected version changes', async () => {
    let publication = await prepareIntakeFixture(app, admin, appPool);
    const consumer = await buildApp({ intakePublication: intakeTestConsumer(() => publication) });
    try {
      const f = await fixture('replacement-intake-version', consumer);
      const scene = await respondNode(f, 'A1001', a1001(true), {}, consumer);
      const node = scene.nodes.find((row: any) => row.nodeCode === '01002');
      const url = `/api/v1/cases/${f.caseId}/scene/nodes/01002`;
      const original = await readIntakePublicationRef(consumer, f.manager.token, f.caseId, '01002');
      publication = await prepareIntakeFixture(app, admin, appPool);
      const stale = await consumer.inject({
        method: 'POST', url: url + '/responses', headers: commandHeaders(f.manager.token, crypto.randomUUID()),
        payload: { ...original, targetPersonId: f.targetPersonId, expectedCaseVersion: scene.caseVersion,
          expectedNodeRevision: node.revision, response: { state: 'KNOWN', selections: ['A'] } },
      });
      expect(stale.statusCode, stale.body).toBe(409);
      expect(await getScene(f, consumer)).toEqual(scene);
      await respondNode(f, '01002', { state: 'KNOWN', selections: ['A'] }, {}, consumer);
    } finally {
      await consumer.close();
    }
  });

  it.each(['acquireQualification', 'acquireApproval'] as const)(
    'holds the synthetic external %s lease until HTTP answer settlement',
    async method => {
      const publication = await prepareIntakeFixture(app, admin, appPool);
      const authority = { ...publication.authority };
      const reached = Promise.withResolvers<void>();
      const continueWrite = Promise.withResolvers<void>();
      let activeRelease: Promise<void> | undefined;
      let protectedXid: string | undefined;
      let revoked = false;
      let pause = false;
      // Test provider owns the lease and the revoke operation. The application
      // must release it only after the actual PostgreSQL transaction settles.
      const acquire = <T extends { status: string; release?: () => Promise<void> }>(
        access: () => Promise<T>
      ) => async (): Promise<T | { status: 'UNAVAILABLE'; reason: string }> => {
        if (revoked) return { status: 'UNAVAILABLE', reason: 'FIXTURE_REVOKED' };
        const value = await access();
        if (value.status !== 'ACQUIRED' || !pause) return value;
        const released = Promise.withResolvers<void>();
        activeRelease = released.promise;
        return { ...value, async release() {
          expect(protectedXid).toBeDefined();
          const { rows: [settlement] } = await admin.query<{ status: string }>(
            'SELECT pg_xact_status($1::xid8) AS status', [protectedXid]
          );
          expect(settlement?.status).toBe('committed');
          await value.release?.();
          released.resolve();
        } };
      };
      if (method === 'acquireQualification') {
        authority.acquireQualification = (...args) => acquire(() => publication.authority.acquireQualification(...args))();
      } else {
        authority.acquireApproval = (...args) => acquire(() => publication.authority.acquireApproval(...args))();
      }
      const consumer = await buildApp({ intakePublication: {
        authority,
        async resolveEligibilityFacts(tx, input) {
          if (pause) {
            const { rows: [identity] } = await tx.query<{ xid: string }>(
              'SELECT pg_current_xact_id()::text AS xid'
            );
            protectedXid = identity!.xid;
            reached.resolve();
            await continueWrite.promise;
          }
          return intakePublication.resolveEligibilityFacts(tx, input);
        },
      } });
      try {
        const commands = [];
        for (const order of ['first-answer', 'first-withdrawal']) {
          const f = await fixture(`${method}-${order}`, consumer);
          const scene = await respondNode(f, 'A1001', a1001(true), {}, consumer);
          const node = scene.nodes.find((row: any) => row.nodeCode === '01002');
          const version = await readIntakePublicationRef(consumer, f.manager.token, f.caseId, '01002');
          commands.push({ f, scene, send: () => consumer.inject({
            method: 'POST', url: `/api/v1/cases/${f.caseId}/scene/nodes/01002/responses`,
            headers: commandHeaders(f.manager.token, crypto.randomUUID()),
            payload: { ...version, targetPersonId: f.targetPersonId, expectedCaseVersion: scene.caseVersion,
              expectedNodeRevision: node.revision, response: { state: 'KNOWN', selections: ['A'] } },
          }) });
        }
        pause = true;
        const pending = commands[0]!.send();
        await Promise.race([reached.promise, pending.then(result => {
          throw new Error(`Answer ended before acquiring protection: ${result.statusCode}`);
        })]);
        expect(activeRelease).toBeDefined();
        const withdrawal = (async () => { await activeRelease; revoked = true; })();
        await Promise.resolve();
        expect(revoked).toBe(false);
        pause = false;
        continueWrite.resolve();
        const [accepted] = await Promise.all([pending, withdrawal]);
        expect(accepted.statusCode, accepted.body).toBe(200);
        expect(revoked).toBe(true);
        const denied = await commands[1]!.send();
        expect(denied.statusCode, denied.body).toBe(503);
        expect(await getScene(commands[1]!.f, consumer)).toEqual(commands[1]!.scene);
      } finally {
        continueWrite.resolve();
        await consumer.close();
      }
    }
  );

  it('replays the exact pre-upgrade no-reference HTTP receipt without using a publication', async () => {
    const f = await fixture('legacy-intake-replay');
    const scene = await respondNode(f, 'A1001', a1001(true));
    const nodeCode = '01002';
    const node = scene.nodes.find((row: any) => row.nodeCode === nodeCode);
    const payload = {
      targetPersonId: f.targetPersonId, expectedCaseVersion: scene.caseVersion,
      expectedNodeRevision: node.revision, response: { state: 'KNOWN', selections: ['A'] },
    };
    const committed = await respondNode(f, nodeCode, payload.response);
    const key = crypto.randomUUID();
    const identity = { familyId: f.familyId, accountId: f.manager.accountId, personId: f.manager.personId,
      purpose: 'FAMILY_MANAGEMENT' as const };
    // Upgrade fixture: materialize the pre-442 fingerprint and receipt in the
    // actual idempotency repository, using the real committed Scene response.
    await withRlsTransaction(appPool, identity, tx => runIdempotentCommandInTransaction(tx, {
      ...identity, commandType: 'DIGITAL_USE_NODE_RESPONSE', idempotencyKey: key,
      requestHash: hashPayload({
        familyId: f.familyId, caseId: f.caseId, nodeCode,
        expectedCaseVersion: payload.expectedCaseVersion, expectedNodeRevision: payload.expectedNodeRevision,
        expectedScenePackageVersion: null, expectedSelectionRevision: null, expectedTargetRevision: null,
        response: payload.response,
      }),
    }, async () => ({ status: 200, body: committed })));
    const sql = 'SELECT count(*) AS count FROM assertions WHERE case_id=$1';
    const before = (await admin.query(sql, [f.caseId])).rows;
    const result = await noPublicationApp.inject({
      method: 'POST', url: `/api/v1/cases/${f.caseId}/scene/nodes/${nodeCode}/responses`,
      headers: { ...auth(f.manager.token), 'idempotency-key': key }, payload,
    });
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json()).toEqual(committed);
    expect((await admin.query(sql, [f.caseId])).rows).toEqual(before);
  });

  it('withholds intake content and rejects a new HTTP answer without a current publication', async () => {
    const f = await fixture('intake-no-publication');
    const scene = await respondNode(f, 'A1001', a1001(true), {}, noPublicationApp);
    const node = scene.nodes.find((entry: any) => entry.nodeCode === '01002');
    const url = `/api/v1/cases/${f.caseId}/scene/nodes/01002`;
    const read = await noPublicationApp.inject({ method: 'GET', url, headers: auth(f.manager.token) });
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json().content).toMatchObject({ availability: 'UNAVAILABLE', question: null });
    expect(read.json().content).not.toHaveProperty('intakePublicationRef');
    const answer = await noPublicationApp.inject({
      method: 'POST',
      url: `${url}/responses`,
      headers: commandHeaders(f.manager.token, `missing-publication-${crypto.randomUUID()}`),
      payload: {
        targetPersonId: f.targetPersonId,
        expectedCaseVersion: scene.caseVersion,
        expectedNodeRevision: node.revision,
        response: { state: 'KNOWN', selections: ['A'] },
      },
    });
    expect(answer.statusCode, answer.body).toBe(503);
    expect((await getScene(f, noPublicationApp)).nodes.find((entry: any) => entry.nodeCode === '01002')).toEqual(node);
  });

  it('locks 01003 PRESENT and Scene state before the HTTP response reads triage Evidence', async () => {
    const f = await fixture('01003-present-prelock');
    await respondNode(f, 'A1001', a1001(true));
    await respondNode(f, '01002', { state: 'KNOWN', selections: ['A'] });

    const prompt = await app.inject({
      method: 'GET', url: `/api/v1/cases/${f.caseId}/scene/nodes/01003`, headers: auth(f.manager.token),
    });
    expect(prompt.statusCode, prompt.body).toBe(200);
    const expectedIntakePublicationRef = prompt.json().content.intakePublicationRef;
    expect(expectedIntakePublicationRef).toBeTruthy();
    const query = vi.spyOn(pg.Client.prototype, 'query');
    try {
      const scene = await respondNode(f, '01003', { state: 'KNOWN', selection: 'A' }, { expectedIntakePublicationRef });
      expect(scene.nodes.find((node: any) => node.nodeCode === 'A2003')?.status)
        .toBe('AVAILABLE');

      const statements = query.mock.calls.map((args: readonly unknown[]) => {
        const command = args[0];
        return typeof command === 'string'
          ? { sql: command, values: Array.isArray(args[1]) ? args[1] : [] }
          : { sql: (command as pg.QueryConfig | undefined)?.text ?? '',
              values: (command as pg.QueryConfig | undefined)?.values ?? [] };
      });
      const presentLock = statements.findIndex(({ sql, values }) =>
        sql.includes('pg_advisory_xact_lock') &&
        typeof values[0] === 'string' &&
        values[0].startsWith(f.manager.accountId + ':PROBLEM_FORMULATION_PRESENT:'));
      const sceneLock = statements.findIndex(({ sql, values }) =>
        sql.includes('FROM scene_node_states') && sql.includes('FOR UPDATE') &&
        values[0] === f.caseId && values[1] === '01003');
      const preview = statements.findIndex(({ sql, values }) =>
        sql.includes('FROM assertions a') && values[0] === f.caseId && values[1] === 'DUA:v1:%');
      expect(presentLock).toBeGreaterThanOrEqual(0);
      expect(sceneLock).toBeGreaterThan(presentLock);
      expect(preview).toBeGreaterThan(sceneLock);
      expect(statements.filter(({ sql, values }) =>
        sql.includes('pg_advisory_xact_lock') &&
        typeof values[0] === 'string' &&
        values[0].startsWith(f.manager.accountId + ':PROBLEM_FORMULATION_PRESENT:')))
        .toHaveLength(1);
    } finally {
      query.mockRestore();
    }
  });

  it('recovers an A1001 direct-impact INSUFFICIENT through the authorized correction path', async () => {
    const f = await fixture('a1001-insufficient-recovery');
    const unknownSleepA1001 = {
      ...a1001(false),
      functionalImpact: {
        sleep: { state: 'UNKNOWN' },
        studyOrNecessaryAffairs: { state: 'KNOWN', impacted: false },
        realWorldActivityDisplacement: { state: 'KNOWN', impacted: false },
      },
    };

    const completed = await respondNode(f, 'A1001', unknownSleepA1001);
    expect(completed.reachableNodes.some((n: any) => n.nodeCode === 'A1001')).toBe(false);
    await respondNode(f, '01002', { state: 'KNOWN', selections: ['A'] });
    let scene = await respondNode(f, '01003', { state: 'KNOWN', selection: 'A' });

    const held = scene.nodes.find((node: any) => node.nodeCode === '01003');
    expect(held).toMatchObject({ status: 'IN_PROGRESS' });
    expect(held.branchReasonCodes).toContain('INTEGRATED_TRIAGE_INSUFFICIENT');
    expect(scene.recovery).toEqual({
      reasonCode: 'DIRECT_IMPACT_MISSING_FAMILY',
      correctionTargetNodeCode: 'A1001',
      missingRequirements: [
        {
          nodeCode: 'A1001',
          evidenceCode: 'a1001.impact.sleep',
          evidenceFamily: 'SLEEP',
          missingState: 'UNKNOWN',
          reasonCode: 'DIRECT_IMPACT_MISSING_FAMILY',
        },
      ],
    });

    const beforeCorrection = await getScene(f);
    const a1001Node = beforeCorrection.nodes.find(
      (node: any) => node.nodeCode === 'A1001'
    );
    const readDetail = () => app.inject({
      method: 'GET', url: `/api/v1/cases/${f.caseId}/scene/nodes/A1001`, headers: auth(f.manager.token),
    });
    const detail = await readDetail();
    expect(detail.statusCode).toBe(200);
    expect(detail.json().node).toMatchObject({ status: 'COMPLETED', revision: a1001Node.revision });
    for (const view of [scene, beforeCorrection, detail.json()]) {
      expect(view.recovery).toEqual(scene.recovery);
      expect(view.reachableNodes.filter((n: any) => n.nodeCode === 'A1001')).toEqual([
        expect.objectContaining({ reasonCode: 'DIRECT_IMPACT_MISSING_FAMILY' }),
      ]);
      expect(view.activeNodes.some((n: any) => n.nodeCode === 'A1001')).toBe(false);
    }
    const stale = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/scene/nodes/A1001/responses`,
      headers: commandHeaders(
        f.manager.token,
        `du-vertical-a1001-stale-${crypto.randomUUID()}`
      ),
      payload: {
        targetPersonId: f.targetPersonId,
        expectedCaseVersion: beforeCorrection.caseVersion,
        expectedNodeRevision: a1001Node.revision + 1,
        expectedScenePackageVersion: beforeCorrection.scenePackageVersion,
        response: a1001(false),
      },
    });
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json().code).toBe('STALE_NODE_REVISION');

    const corrected = await respondNode(f, 'A1001', a1001(false));
    const refreshed = await readDetail();
    expect(refreshed.statusCode).toBe(200);
    expect(refreshed.json().node.revision).toBeGreaterThan(a1001Node.revision);
    for (const view of [corrected, await getScene(f), refreshed.json()]) {
      expect(view.recovery).toBeNull();
      expect(view.reachableNodes.some((n: any) => n.nodeCode === 'A1001')).toBe(false);
    }
    expect(corrected.recovery).toBeNull();
    expect(
      corrected.nodes.find((node: any) => node.nodeCode === 'A1001')?.status
    ).toBe('COMPLETED');
    expect(
      corrected.nodes.find((node: any) => node.nodeCode === '01003')?.status
    ).toBe('COMPLETED');
    expect(
      corrected.nodes.find((node: any) => node.nodeCode === 'A2001')?.status
    ).toBe('AVAILABLE');

    const history = await admin.query(
      `SELECT id,supersedes_id
         FROM assertions
        WHERE case_id=$1
          AND content LIKE 'DUA:v1:a1001.impact.sleep:%'
        ORDER BY recorded_at,id`,
      [f.caseId]
    );
    expect(history.rows.length).toBeGreaterThanOrEqual(2);
    expect(history.rows.some((row) => row.supersedes_id !== null)).toBe(true);

    const events = await admin.query(
      `SELECT metadata
         FROM case_events
        WHERE case_id=$1
          AND event_type='CASE_DIGITAL_USE_NODE_COMPLETED'
          AND metadata->>'nodeCode'='A1001'`,
      [f.caseId]
    );
    expect(events.rows.length).toBeGreaterThanOrEqual(2);

    const afterNormal = await getScene(f);
    const afterNode = afterNormal.nodes.find(
      (node: any) => node.nodeCode === 'A1001'
    );
    const rejected = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/scene/nodes/A1001/responses`,
      headers: commandHeaders(
        f.manager.token,
        `du-vertical-a1001-unauthorized-${crypto.randomUUID()}`
      ),
      payload: {
        targetPersonId: f.targetPersonId,
        expectedCaseVersion: afterNormal.caseVersion,
        expectedNodeRevision: afterNode.revision,
        expectedScenePackageVersion: afterNormal.scenePackageVersion,
        response: a1001(false),
      },
    });
    expect(rejected.statusCode, rejected.body).toBe(409);
    expect(rejected.json().code).toBe('SCENE_NODE_UNREACHABLE');
  });

  it('routes an A1001 correction that re-evaluates to A2003 through the canonical Problem Formulation handoff', async () => {
    const f = await fixture('a1001-a2003-handoff');
    const unknownSleepA1001 = {
      ...a1001(false),
      functionalImpact: {
        sleep: { state: 'UNKNOWN' },
        studyOrNecessaryAffairs: { state: 'KNOWN', impacted: false },
        realWorldActivityDisplacement: { state: 'KNOWN', impacted: false },
      },
    };

    await respondNode(f, 'A1001', unknownSleepA1001);
    await respondNode(f, '01002', { state: 'KNOWN', selections: ['A'] });
    let scene = await respondNode(f, '01003', { state: 'KNOWN', selection: 'A' });
    expect(scene.recovery).toMatchObject({
      reasonCode: 'DIRECT_IMPACT_MISSING_FAMILY',
      correctionTargetNodeCode: 'A1001',
    });

    const corrected = await respondNode(f, 'A1001', a1001(true));
    expect(corrected.recovery).toBeNull();
    expect(
      corrected.nodes.find((node: any) => node.nodeCode === 'A1001')?.status
    ).toBe('COMPLETED');
    expect(
      corrected.nodes.find((node: any) => node.nodeCode === '01003')?.status
    ).toBe('COMPLETED');
    expect(
      corrected.nodes.find((node: any) => node.nodeCode === 'A2003')?.status
    ).toBe('AVAILABLE');

    const casePhase = await admin.query<{ phase: string }>(
      'SELECT phase::text AS phase FROM cases WHERE id=$1',
      [f.caseId]
    );
    expect(casePhase.rows[0]?.phase).toBe('PROBLEM_FORMULATION');

    const currentFormulation = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}/problem-formulations/current`,
      headers: auth(f.manager.token),
    });
    expect(currentFormulation.statusCode, currentFormulation.body).toBe(200);
    expect(currentFormulation.json().current?.status).toBe('PRESENTED');

    const a2003 = await respondNode(f, 'A2003', a2003Response());
    expect(
      a2003.nodes.find((node: any) => node.nodeCode === 'A2003')?.status
    ).toBe('COMPLETED');
  });

  it('recovers a real Evidence conflict and rewinds only route-dependent Scene projections', async () => {
    const f = await fixture('conflict-recovery');
    const member = await createMember(
      app,
      f.manager.token,
      f.familyId,
      'du-vertical-conflict-member',
      {
        ageBand: 'MINOR_14_17',
        ageBandSource: 'OTHER_MEMBER_RELAY',
      }
    );
    expect(member.statusCode, member.body).toBe(201);
    const reporterPersonId = member.json().personId as string;

    await respondNode(f, 'A1001', a1001(true));
    await respondNode(f, '01002', {
      state: 'KNOWN',
      selections: ['A'],
    });

    const relayF = await withRlsTransaction(
      appPool,
      {
        familyId: f.familyId,
        accountId: f.manager.accountId,
        personId: f.manager.personId,
        purpose: 'FAMILY_MANAGEMENT',
      },
      (tx) => recordStatement(
        tx,
        {
          familyId: f.familyId,
          caseId: f.caseId,
          actorAccountId: f.manager.accountId,
          actorPersonId: f.manager.personId,
          purpose: 'FAMILY_MANAGEMENT',
        },
        {
          subjectPersonId: f.targetPersonId,
          sourceKind: 'OTHER_MEMBER_RELAY',
          sourcePersonId: reporterPersonId,
          occurredTimeState: 'UNKNOWN',
          confirmationStatus: 'UNCONFIRMED',
          content:
            'DUA:v1:01002.emotion:' +
            JSON.stringify({ state: 'KNOWN', selections: ['F'] }),
        }
      )
    );

    let scene = await respondNode(f, '01002', {
      state: 'KNOWN',
      selections: ['A'],
    });
    expect(scene.nodes.find((node: any) => node.nodeCode === '01002')?.status)
      .toBe('BLOCKED');
    expect(scene.nodes.find((node: any) => node.nodeCode === '01003')?.status)
      .toBe('SKIPPED');
    const skipped = await app.inject({
      method: 'GET', url: `/api/v1/cases/${f.caseId}/scene/nodes/01003`,
      headers: auth(f.manager.token),
    });
    expect(skipped.statusCode, skipped.body).toBe(409);
    expect(skipped.json()).toMatchObject({ code: 'SCENE_NODE_UNREACHABLE' });


    const relayA = await withRlsTransaction(
      appPool,
      {
        familyId: f.familyId,
        accountId: f.manager.accountId,
        personId: f.manager.personId,
        purpose: 'FAMILY_MANAGEMENT',
      },
      (tx) => recordStatement(
        tx,
        {
          familyId: f.familyId,
          caseId: f.caseId,
          actorAccountId: f.manager.accountId,
          actorPersonId: f.manager.personId,
          purpose: 'FAMILY_MANAGEMENT',
        },
        {
          subjectPersonId: f.targetPersonId,
          sourceKind: 'OTHER_MEMBER_RELAY',
          sourcePersonId: reporterPersonId,
          occurredTimeState: 'UNKNOWN',
          confirmationStatus: 'UNCONFIRMED',
          supersedesId: relayF.id,
          content:
            'DUA:v1:01002.emotion:' +
            JSON.stringify({ state: 'KNOWN', selections: ['A'] }),
        }
      )
    );

    scene = await respondNode(f, '01002', {
      state: 'KNOWN',
      selections: ['A'],
    });
    expect(scene.nodes.find((node: any) => node.nodeCode === '01002')?.status)
      .toBe('COMPLETED');
    expect(scene.nodes.find((node: any) => node.nodeCode === '01003')?.status)
      .toBe('AVAILABLE');

    scene = await respondNode(f, '01003', {
      state: 'KNOWN',
      selection: 'A',
    });
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A2003')?.status)
      .toBe('AVAILABLE');

    // Confirm through the real Common Core lifecycle. Subsequent Evidence
    // supersession must still be able to re-enter triage from GOALS and mark
    // this confirmed formulation for review rather than freezing the old route.
    scene = await confirmCurrentFormulation(f);
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A2003')?.status)
      .toBe('AVAILABLE');

    await withRlsTransaction(
      appPool,
      {
        familyId: f.familyId,
        accountId: f.manager.accountId,
        personId: f.manager.personId,
        purpose: 'FAMILY_MANAGEMENT',
      },
      (tx) => recordStatement(
        tx,
        {
          familyId: f.familyId,
          caseId: f.caseId,
          actorAccountId: f.manager.accountId,
          actorPersonId: f.manager.personId,
          purpose: 'FAMILY_MANAGEMENT',
        },
        {
          subjectPersonId: f.targetPersonId,
          sourceKind: 'OTHER_MEMBER_RELAY',
          sourcePersonId: reporterPersonId,
          occurredTimeState: 'UNKNOWN',
          confirmationStatus: 'UNCONFIRMED',
          supersedesId: relayA.id,
          content:
            'DUA:v1:01002.emotion:' +
            JSON.stringify({ state: 'KNOWN', selections: ['F'] }),
        }
      )
    );

    scene = await respondNode(f, '01002', {
      state: 'KNOWN',
      selections: ['F'],
    });
    expect(scene.nodes.find((node: any) => node.nodeCode === '01005')?.status)
      .toBe('AVAILABLE');
    expect(scene.nodes.find((node: any) => node.nodeCode === '01003')?.status)
      .toBe('SKIPPED');
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A2003')?.status)
      .toBe('SKIPPED');

    const evidenceHistory = await admin.query(
      `SELECT id,supersedes_id
         FROM assertions
        WHERE case_id=$1
          AND content LIKE 'DUA:v1:01002.emotion:%'
        ORDER BY recorded_at,id`,
      [f.caseId]
    );
    expect(evidenceHistory.rows.length).toBeGreaterThanOrEqual(6);
    expect(evidenceHistory.rows.filter((row) => row.supersedes_id !== null).length)
      .toBeGreaterThanOrEqual(3);

    const lineage = await admin.query(
      `SELECT
         (SELECT count(*)::int
            FROM case_events
           WHERE case_id=$1
             AND event_type='CASE_DIGITAL_USE_NODE_COMPLETED'
             AND metadata->>'nodeCode'='01002') AS events,
         (SELECT count(*)::int
            FROM business_audit_events
           WHERE resource_id::text=$1::text
             AND event_type='DIGITAL_USE_NODE_COMPLETED'
             AND metadata->>'nodeCode'='01002') AS audits`,
      [f.caseId]
    );
    expect(lineage.rows[0].events).toBeGreaterThanOrEqual(4);
    expect(lineage.rows[0].audits).toBeGreaterThanOrEqual(4);

    const formulation = await admin.query(
      `SELECT status::text AS status,review_state::text AS review_state
         FROM problem_formulations
        WHERE case_id=$1
        ORDER BY version DESC
        LIMIT 1`,
      [f.caseId]
    );
    expect(formulation.rows[0]).toMatchObject({
      status: 'CONFIRMED',
      review_state: 'NEEDS_REVIEW',
    });
  });

  it('runs GOALS continuity, parallel lanes, A4003 HOLD independence and retry recovery end to end', async () => {
    adapterAvailable = false;
    const f = await fixture('parallel-roleplay-recovery');
    let scene = await advanceToParallelLanes(f);

    // Phone Contract progresses while Family Alliance entry is still untouched.
    scene = await respondNode(f, 'A4001', {
      contentVersion: 'phone-use-contract-v1',
      answers: [true, false, false, false, false],
    });
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A3000')?.status)
      .toBe('AVAILABLE');
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A4002')?.status)
      .toBe('AVAILABLE');

    scene = await respondNode(f, 'A4002', {
      contentVersion: 'phone-use-contract-v1',
      action: 'ACKNOWLEDGE_TEMPLATE',
    });
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A4003')?.status)
      .toBe('AVAILABLE');

    const beforeHold = await getScene(f);
    const holdKey = `du-vertical-roleplay-hold-${crypto.randomUUID()}`;
    const holdRequest = () => app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/digital-use/roleplays`,
      headers: {
        ...auth(f.manager.token),
        'idempotency-key': holdKey,
      },
      payload: {
        expectedCaseVersion: beforeHold.caseVersion,
        professionalContentVersion: 'test-professional-roleplay-v1',
      },
    });
    const hold = await holdRequest();
    expect(hold.statusCode, hold.body).toBe(200);
    expect(hold.json()).toMatchObject({
      kind: 'HOLD',
      nodeCode: 'A4003',
      status: 'IN_PROGRESS',
      reasonCode: 'DOWNSTREAM_AI_UNAVAILABLE',
    });
    const holdReplay = await holdRequest();
    expect(holdReplay.statusCode, holdReplay.body).toBe(200);
    expect(holdReplay.json()).toEqual(hold.json());

    scene = await getScene(f);
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A4003')?.status)
      .toBe('IN_PROGRESS');
    expect(scene.nodes.some((node: any) => node.nodeCode === 'A4004')).toBe(false);
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A3000')?.status)
      .toBe('AVAILABLE');

    const fakeBefore = await admin.query(
      `SELECT
         (SELECT count(*)::int FROM roleplay_sessions WHERE case_id=$1) AS sessions,
         (SELECT count(*)::int FROM scene_artifacts
           WHERE case_id=$1
             AND artifact_type='PHONE_USE_ROLEPLAY_SELECTION') AS selections`,
      [f.caseId]
    );
    expect(fakeBefore.rows[0]).toEqual({ sessions: 0, selections: 0 });

    // The Family Alliance lane stays legal while A4003 is held.
    scene = await respondNode(f, 'A3000', familySelfAssessment());
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A4003')?.status)
      .toBe('IN_PROGRESS');
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A3001')?.status)
      .toBe('AVAILABLE');
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A3002')?.status)
      .toBe('AVAILABLE');

    adapterAvailable = true;
    const beforeRetry = await getScene(f);
    const retry = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/digital-use/roleplays`,
      headers: commandHeaders(f.manager.token, 'du-vertical-roleplay-retry'),
      payload: {
        expectedCaseVersion: beforeRetry.caseVersion,
        professionalContentVersion: 'test-professional-roleplay-v1',
      },
    });
    expect(retry.statusCode, retry.body).toBe(201);
    const session = retry.json();

    const turn = await app.inject({
      method: 'POST',
      url:
        `/api/v1/cases/${f.caseId}/digital-use/roleplays/` +
        `${session.id}/turns`,
      headers: commandHeaders(f.manager.token, 'du-vertical-roleplay-turn'),
      payload: {
        expectedCaseVersion: beforeRetry.caseVersion,
        expectedSessionRevision: session.revision,
        simulatedChildInput: 'I want more phone time tonight.',
      },
    });
    expect(turn.statusCode, turn.body).toBe(201);
    expect(turn.json()).toMatchObject({
      provenance: 'SIMULATION',
      modelRef: 'test-model:vertical-v1',
      promptVersionRef: 'test-prompt:vertical-v1',
    });

    const rating = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/digital-use/roleplays/${session.id}/rate`,
      headers: commandHeaders(f.manager.token, 'du-vertical-roleplay-rate'),
      payload: { expectedCaseVersion: beforeRetry.caseVersion, turnId: turn.json().id, rating: 4 },
    });
    expect(rating.statusCode, rating.body).toBe(200);
    const secondTurn = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/digital-use/roleplays/${session.id}/turns`,
      headers: commandHeaders(f.manager.token, 'du-vertical-roleplay-second-turn'),
      payload: {
        expectedCaseVersion: beforeRetry.caseVersion,
        expectedSessionRevision: session.revision,
        simulatedChildInput: 'What if we choose the rule together?',
      },
    });
    expect(secondTurn.statusCode, secondTurn.body).toBe(201);
    const beforeSelect = await getScene(f);
    const a4003 = beforeSelect.nodes.find(
      (node: any) => node.nodeCode === 'A4003'
    );
    const selected = await app.inject({
      method: 'POST',
      url:
        `/api/v1/cases/${f.caseId}/digital-use/roleplays/` +
        `${session.id}/select`,
      headers: commandHeaders(f.manager.token, 'du-vertical-roleplay-select'),
      payload: {
        expectedCaseVersion: beforeSelect.caseVersion,
        expectedSessionRevision: session.revision,
        turnId: turn.json().id,
        expectedNodeRevision: a4003.revision,
      },
    });
    expect(selected.statusCode, selected.body).toBe(200);
    expect(selected.json().selectedTurn.provenance).toBe('SIMULATION');

    scene = await getScene(f);
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A4003')?.status)
      .toBe('COMPLETED');
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A4004')?.status)
      .toBe('AVAILABLE');
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A3001')?.status)
      .toBe('AVAILABLE');
  });

  it('T1 canonical deterministic E2E reaches PLANNING only through formal ConfirmGoal', async () => {
    const f = await fixture('phase2-t1-final-closeout');
    const scene = await advanceToGoalReady(f);
    const formulation = await currentConfirmedGoalFormulation(f);

    const afterA2010 = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}`,
      headers: auth(f.manager.token),
    });
    expect(afterA2010.statusCode, afterA2010.body).toBe(200);
    expect(afterA2010.json().phase).toBe('GOALS');

    const saved = await savePhase2T1Goal(
      f,
      scene.caseVersion,
      formulation
    );
    expect(saved.statusCode, saved.body).toBe(201);
    expect(saved.json()).toMatchObject({
      operation: 'SAVE',
      phase: 'GOALS',
      confirmationState: 'UNCONFIRMED',
    });
    const saveBody = saved.json();
    expect(saveBody.goalId).toEqual(expect.any(String));
    expect(saveBody.goalVersion).toEqual(expect.any(Number));

    const savedGoal = await admin.query<{
      goal_id: string;
      version: number;
      confirmation_state: string;
      saved_by_person_id: string;
      confirmed_by_person_id: string | null;
      confirmed_at: Date | null;
    }>(
      `SELECT goal_id,version,confirmation_state::text AS confirmation_state,
              saved_by_person_id,confirmed_by_person_id,confirmed_at
         FROM goals
        WHERE case_id=$1 AND goal_id=$2 AND version=$3`,
      [f.caseId, saveBody.goalId, saveBody.goalVersion]
    );
    expect(savedGoal.rows).toHaveLength(1);
    expect(savedGoal.rows[0]).toMatchObject({
      goal_id: saveBody.goalId,
      version: saveBody.goalVersion,
      confirmation_state: 'UNCONFIRMED',
      saved_by_person_id: f.manager.personId,
      confirmed_by_person_id: null,
      confirmed_at: null,
    });

    const afterSave = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}`,
      headers: auth(f.manager.token),
    });
    expect(afterSave.statusCode, afterSave.body).toBe(200);
    expect(afterSave.json().phase).toBe('GOALS');

    const confirmed = await confirmPhase2T1Goal(
      f,
      saveBody.caseVersion,
      saveBody.goalId,
      saveBody.goalVersion
    );
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    expect(confirmed.json()).toMatchObject({
      operation: 'CONFIRM',
      goalId: saveBody.goalId,
      goalVersion: saveBody.goalVersion,
      phase: 'PLANNING',
      confirmationState: 'CONFIRMED',
      confirmedBy: f.manager.personId,
    });

    const confirmedGoal = await admin.query<{
      confirmation_state: string;
      confirmed_by_person_id: string | null;
      confirmed_at: Date | null;
    }>(
      `SELECT confirmation_state::text AS confirmation_state,
              confirmed_by_person_id,confirmed_at
         FROM goals
        WHERE case_id=$1 AND goal_id=$2 AND version=$3`,
      [f.caseId, saveBody.goalId, saveBody.goalVersion]
    );
    expect(confirmedGoal.rows).toHaveLength(1);
    expect(confirmedGoal.rows[0]?.confirmation_state).toBe('CONFIRMED');
    expect(confirmedGoal.rows[0]?.confirmed_by_person_id).toBe(
      f.manager.personId
    );
    expect(confirmedGoal.rows[0]?.confirmed_at).toBeTruthy();

    const traces = await admin.query<{
      events: number;
      audits: number;
    }>(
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
    expect(traces.rows[0]).toEqual({ events: 1, audits: 1 });

    const afterConfirm = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}`,
      headers: auth(f.manager.token),
    });
    expect(afterConfirm.statusCode, afterConfirm.body).toBe(200);
    expect(afterConfirm.json().phase).toBe('PLANNING');
  });

  it('preserves the canonical Family Alliance path through A5001 without admin SQL business-state fabrication', async () => {
    professionalReviewProvider.restore('FAMILY_ALLIANCE_REVIEW');
    const f = await fixture('phase3-a5001-canonical');
    await advanceToParallelLanes(f);
    const scene = await completeCanonicalSleepRuntime(f);
    const review = await submitCanonicalA5001(f, scene);
    expect(review.statusCode, review.body).toBe(200);
    expect(review.json().nodes.find((node: any) => node.nodeCode === 'A5001'))
      .toMatchObject({ status: 'COMPLETED' });
    const artifact = review.json().artifacts.find(
      (item: any) => item.type === 'DIGITAL_USE_A5001_EFFECT_EVALUATION'
    );
    expect(artifact?.data).toMatchObject({
      stream: 'FAMILY_ALLIANCE_REVIEW',
      completion: 'REVIEW_COMPLETE',
      professionalPackage: TEST_A5001_PACKAGE,
    });
    const casePhase = await admin.query<{ phase: string }>(
      'SELECT phase FROM cases WHERE id=$1',
      [f.caseId]
    );
    expect(casePhase.rows[0]?.phase).toBe('GOALS');
  });

  it('M2 A5001 first read chooses an exact authorized presentation with no persisted review row',async()=>{
    const f=await fixture('m2-a5001-readable');
    await advanceToParallelLanes(f);
    const path='/api/v1/cases/'+f.caseId+'/digital-use/review-entry/A5001';
    const headers=auth(f.manager.token);
    const early=await readableReviewApp.inject({method:'GET',url:path,headers});
    expect(early.statusCode).toBe(409);
    await completeCanonicalSleepRuntime(f);
    const before=await admin.query('select * from scene_node_states where case_id=$1 order by id',[f.caseId]);
    expect(before.rows.some(row=>row.node_code==='A5001')).toBe(false);
    const defaultRead=await app.inject({method:'GET',url:path,headers});
    expect(defaultRead.statusCode).toBe(503);
    const read=await readableReviewApp.inject({method:'GET',url:path,headers});
    expect(read.statusCode,read.body).toBe(200);
    expect(read.headers['cache-control']).toBe('private, no-store');
    const entry=read.json();
    expect(entry).toMatchObject({caseId:f.caseId,actorPersonId:f.manager.personId,targetPersonId:f.targetPersonId,expectedNodeRevision:0,nodeCode:'A5001',kind:'READY'});
    expect(entry.fields.map((field:any)=>field.key)).toEqual(['outcome','note']);
    expect((await admin.query('select * from scene_node_states where case_id=$1 order by id',[f.caseId])).rows).toEqual(before.rows);
    const {targetPersonId,expectedCaseVersion,expectedScenePackageVersion,expectedNodeRevision,expectedSelectionRevision,stream,subject,professionalPackage}=entry;
    const response=await readableReviewApp.inject({method:'POST',url:'/api/v1/cases/'+f.caseId+'/scene/nodes/A5001/responses',
      headers:commandHeaders(f.manager.token,'m2-readable-a5001'),payload:{targetPersonId,expectedCaseVersion,expectedScenePackageVersion,expectedNodeRevision,expectedSelectionRevision,
        response:{kind:stream,subject,professionalPackage,packageResponse:{outcome:'SAME',note:'  explicit technical test input  '},evidenceRefs:[],provenance:[]}}});
    expect(response.statusCode,response.body).toBe(200);
    expect(response.json().artifacts.find((artifact:any)=>artifact.type==='DIGITAL_USE_A5001_EFFECT_EVALUATION')?.data).toMatchObject({
      professionalPackage,submittedBy:{personId:f.manager.personId},completion:'REVIEW_COMPLETE'});
    const after=await readableReviewApp.inject({method:'GET',url:path,headers});
    expect(after.statusCode,after.body).toBe(200);expect(after.json().expectedNodeRevision).toBeGreaterThan(0);
  });

  it('preserves a child’s recorded participation refusal while the parent continues Family Alliance', async () => {
    professionalReviewProvider.restore('FAMILY_ALLIANCE_REVIEW');
    const f = await fixture('phase3-declined-alliance');
    await advanceToParallelLanes(f);
    await respondNode(f, 'A4001', {
      contentVersion: 'phone-use-contract-v1',
      answers: [true, false, false, false, false],
    });
    const refusal = await bindAndRespondCanonicalParticipant(f, 'declined-alliance', f.targetPersonId, 'DECLINE');

    const continued = await completeCanonicalSleepRuntime(f);
    const review = await submitCanonicalA5001(f, continued);
    expect(review.statusCode, review.body).toBe(200);
    expect(review.json().nodes.find((node: any) => node.nodeCode === 'A5001'))
      .toMatchObject({ status: 'COMPLETED' });
    const state = await admin.query(
      `SELECT state::text,declined_at IS NOT NULL AS declined,
              (SELECT count(*)::int FROM digital_use_contract_versions WHERE case_id=$2) AS contracts
         FROM case_participants WHERE id=$1`,
      [refusal.participationId, f.caseId]
    );
    expect(state.rows).toEqual([{ state: 'DECLINED', declined: true, contracts: 0 }]);
    expect(review.json().nodes.some((node: any) => node.nodeCode === 'A4011')).toBe(false);
  });

  it('rechecks the same manager’s current adult eligibility before releasing saved A4003 turns', async () => {
    const f = await fixture('a4003-replay-age-correction');
    await advanceToParallelLanes(f);
    await respondNode(f, 'A4001', {
      contentVersion: 'phone-use-contract-v1',
      answers: [true, false, false, false, false],
    });
    const scene = await respondNode(f, 'A4002', {
      contentVersion: 'phone-use-contract-v1',
      action: 'ACKNOWLEDGE_TEMPLATE',
    });
    const roleplayUrl = `/api/v1/cases/${f.caseId.toUpperCase()}/digital-use/roleplays`;
    const priorAdapterAvailability = adapterAvailable;
    adapterAvailable = true;
    try {
      const create = await app.inject({
        method: 'POST',
        url: roleplayUrl,
        headers: commandHeaders(f.manager.token, 'a4003-replay-eligibility-create'),
        payload: {
          expectedCaseVersion: scene.caseVersion,
          professionalContentVersion: 'test-professional-roleplay-v1',
        },
      });
      expect(create.statusCode, create.body).toBe(201);
      const session = create.json();
      const request = (operation: string, key: string, payload: Record<string, unknown>) => ({
        method: 'POST' as const,
        url: `${roleplayUrl}/${session.id.toUpperCase()}/${operation}`,
        headers: commandHeaders(f.manager.token, key),
        payload: { expectedCaseVersion: scene.caseVersion, ...payload },
      });

      const firstInput = 'I want to keep the phone after our agreed stopping time.';
      const turnRequest = request('turns', 'a4003-replay-eligibility-turn', {
        expectedSessionRevision: session.revision, simulatedChildInput: firstInput,
      });
      const turn = await app.inject(turnRequest);
      expect(turn.statusCode, turn.body).toBe(201);
      const savedResponse = turn.json();
      expect(savedResponse.simulatedParentOutput).toContain(firstInput);

      const rateRequest = request('rate', 'a4003-replay-eligibility-rate', {
        turnId: savedResponse.id, rating: 4,
      });
      const rating = await app.inject(rateRequest);
      expect(rating.statusCode, rating.body).toBe(200);
      expect(rating.json().simulatedParentOutput).toBe(savedResponse.simulatedParentOutput);

      const second = await app.inject(request('turns', 'a4003-replay-eligibility-second-turn', {
        expectedSessionRevision: session.revision, simulatedChildInput: 'How can we change the rule together?',
      }));
      expect(second.statusCode, second.body).toBe(201);
      const beforeSelect = await getScene(f);
      const selectRequest = request('select', 'a4003-replay-eligibility-select', {
        turnId: savedResponse.id,
        expectedSessionRevision: session.revision,
        expectedNodeRevision: beforeSelect.nodes.find((node: any) => node.nodeCode === 'A4003').revision,
      });
      const selection = await app.inject(selectRequest);
      expect(selection.statusCode, selection.body).toBe(200);
      expect(selection.json().selectedTurn.simulatedParentOutput).toBe(savedResponse.simulatedParentOutput);
      const replayRequests = [turnRequest, rateRequest, selectRequest];
      const expectedResults = [turn, rating, selection].map((response) => ({
        status: response.statusCode, body: response.json(),
      }));
      const replay = async () => {
        const results = [];
        for (const replayRequest of replayRequests) {
          const response = await app.inject(replayRequest);
          results.push({ status: response.statusCode, body: response.json() });
        }
        return results;
      };
      expect(await replay()).toEqual(expectedResults);

      const withLowercaseCase = await app.inject({
        ...turnRequest,
        url: turnRequest.url.replace(f.caseId.toUpperCase(), f.caseId),
      });
      expect(withLowercaseCase.statusCode, withLowercaseCase.body).toBe(201);
      expect(withLowercaseCase.json()).toEqual(savedResponse);

      const withLowercaseSession = await app.inject({
        ...turnRequest,
        url: turnRequest.url.replace(session.id.toUpperCase(), session.id),
      });
      expect(withLowercaseSession.statusCode, withLowercaseSession.body).toBe(409);
      expect(withLowercaseSession.json()).toMatchObject({ code: 'IDEMPOTENCY_PAYLOAD_MISMATCH' });

      const correctAge = async (ageBand: 'ADULT' | 'MINOR_14_17' | 'UNKNOWN') => {
        const corrected = await admin.query(
          `UPDATE person_compliance_profiles
              SET age_band=$2::age_band, minor_mode=($2::age_band='MINOR_14_17'), updated_at=now()
            WHERE person_id=$1 AND verified_source='SELF_STATEMENT'`,
          [f.manager.personId, ageBand]
        );
        expect(corrected.rowCount).toBe(1);
      };
      const deniedResults = [];
      for (const [ageBand, code] of [
        ['MINOR_14_17', 'FORBIDDEN'],
        ['UNKNOWN', 'AGE_BAND_UNKNOWN'],
      ] as const) {
        await correctAge(ageBand);
        deniedResults.push({ ageBand, code, outcomes: await replay() });
      }
      await correctAge('ADULT');
      expect(await replay()).toEqual(expectedResults);

      for (const { ageBand, code, outcomes } of deniedResults) {
        expect(outcomes.map(({ status, body }) => ({ status, code: body.code })), ageBand)
          .toEqual(Array.from({ length: 3 }, () => ({ status: 403, code })));
        expect(JSON.stringify(outcomes)).not.toContain(firstInput);
      }

      // Keep the original Case URL and keys. A repository snapshot belonging
      // to a different Case or session cannot establish this request's scope.
      const sessionLookup = vi.mocked(getRoleplaySession);
      const readSession = sessionLookup.getMockImplementation()!;
      try {
        for (const unexpectedScope of [
          { case_id: crypto.randomUUID() },
          { id: crypto.randomUUID() },
        ]) {
          sessionLookup.mockImplementation(async (...args) => {
            const stored = await readSession(...args);
            return stored === null ? null : { ...stored, ...unexpectedScope };
          });
          const mismatched = await replay();
          expect(mismatched.map(({ status, body }) => ({ status, code: body.code })))
            .toEqual(Array.from({ length: 3 }, () => ({
              status: 404, code: 'PHONE_USE_CONTRACT_NOT_FOUND',
            })));
          expect(JSON.stringify(mismatched)).not.toContain(firstInput);
        }
      } finally {
        sessionLookup.mockImplementation(readSession);
      }
      expect(await replay()).toEqual(expectedResults);
    } finally {
      adapterAvailable = priorAdapterAvailability;
    }
  });

  it('M2 A4003 START requires the same currently available persistable adapter identity, without changing the frozen create command', async () => {
    const previousAvailability=adapterAvailable, previousRef=roleplayAdapterRef;
    adapterAvailable=true;
    try{
      const f=await fixture('m2-roleplay-adapter-durable-identity');
      await advanceToParallelLanes(f);
      await respondNode(f,'A4001',{contentVersion:'phone-use-contract-v1',answers:[true,false,false,false,false]});
      await respondNode(f,'A4002',{contentVersion:'phone-use-contract-v1',action:'ACKNOWLEDGE_TEMPLATE'});
      const scene=await getScene(f),path='/api/v1/cases/'+f.caseId+'/digital-use/roleplays';
      const snapshot=async()=>{
        const out:Record<string,unknown>={};
        for(const t of ['roleplay_sessions','roleplay_turns','scene_node_states','scene_artifacts','case_events'])
          out[t]=(await admin.query('select to_jsonb(t) as row from '+t+' t where case_id=$1 order by id',[f.caseId])).rows;
        out.audit=(await admin.query('select * from business_audit_events where family_id=$1 order by id',[f.familyId])).rows;
        out.idempotency=(await admin.query('select * from idempotency_keys where actor_account_id=$1 order by id',[f.manager.accountId])).rows;
        return out;
      };
      const read=async(sessionId?:string)=>{
        const before=await snapshot();
        const r=await app.inject({method:'GET',url:path+'/entry'+(sessionId?'?sessionId='+sessionId:''),headers:auth(f.manager.token)});
        expect(r.statusCode,r.body).toBe(200);expect(r.headers['cache-control']).toBe('private, no-store');
        expect(await snapshot()).toEqual(before);return r.json();
      };
      const held=async()=>{
        const result=await read();expect(result).toMatchObject({kind:'HOLD',reasonCode:'DOWNSTREAM_AI_UNAVAILABLE'});
        expect(result).not.toHaveProperty('mode');expect(result).not.toHaveProperty('session');expect(result).not.toHaveProperty('professionalContentVersion');
        expect((await getScene(f)).nodes.some((n:any)=>n.nodeCode==='A4004')).toBe(false);
      };
      const create=()=>app.inject({method:'POST',url:path,headers:commandHeaders(f.manager.token,crypto.randomUUID()),payload:{
        expectedCaseVersion:scene.caseVersion,professionalContentVersion:'test-professional-roleplay-v1',
      }});
      for(const invalid of ['', 'x'.repeat(257),'𐀀'.repeat(257),'x\0y','x\ud800']){
        roleplayAdapterRef=invalid;await held();
        // Exclude lossy UTF-16 from the old command exercise: node-pg may
        // encode a replacement scalar; the read must never promise that identity.
        if(invalid!=='x\ud800'){
          const before=await snapshot();const old=await create();
          expect(old.statusCode,old.body).toBe(500);expect(old.json().code).toBe('INTERNAL_ERROR');
          expect(await snapshot()).toEqual(before);
        }
      }
      for(const later of ['','test:another-valid-adapter']){
        roleplayAdapterRef=previousRef;rotateAdapterOnAvailability=later;await held();
        roleplayAdapterRef=previousRef;rotateAdapterOnAuthority={remaining:3,ref:later};await held();
      }
      // PostgreSQL UTF8 text length counts Unicode scalars, not JS UTF16 units
      // or grapheme clusters. A space is a legal length-one stored identity;
      // this tests storage compatibility, not a new naming convention.
      for(const legal of [' ','𐀀'.repeat(256),previousRef]){
        roleplayAdapterRef=legal;
        const ready=await read();expect(ready).toMatchObject({kind:'READY',mode:'START'});
        const created=await create();expect(created.statusCode,created.body).toBe(201);
        expect(created.json().adapterRef).toBe(legal);
        const stored=await admin.query('select adapter_ref,length(adapter_ref) as characters from roleplay_sessions where id=$1',[created.json().id]);
        expect(stored.rows).toEqual([{adapter_ref:legal,characters:[...legal].length}]);
        expect(await read(created.json().id)).toMatchObject({kind:'READY',mode:'RESUME',session:{id:created.json().id,revision:created.json().revision}});
      }
      expect((await getScene(f)).nodes.some((n:any)=>n.nodeCode==='A4004')).toBe(false);
    }finally{
      adapterAvailable=previousAvailability;roleplayAdapterRef=previousRef;
      rotateAdapterOnAvailability=null;rotateAdapterOnAuthority=null;
    }
  });

  it('M2 A4003 capability verifies durable professional version and every persisted current Model/Prompt reference without changing prior commands',async()=>{
    const previousAvailability=adapterAvailable,priorSource={...roleplayProfessionalSource},priorBinding={...roleplayBinding};
    adapterAvailable=true;
    try{
      const f=await fixture('m2-roleplay-current-persisted-sources');
      await advanceToParallelLanes(f);
      await respondNode(f,'A4001',{contentVersion:'phone-use-contract-v1',answers:[true,false,false,false,false]});
      await respondNode(f,'A4002',{contentVersion:'phone-use-contract-v1',action:'ACKNOWLEDGE_TEMPLATE'});
      const scene=await getScene(f),path='/api/v1/cases/'+f.caseId+'/digital-use/roleplays';
      const snap=async()=>{
        const out:Record<string,unknown>={};
        for(const t of ['roleplay_sessions','roleplay_turns','scene_node_states','scene_artifacts','case_events'])
          out[t]=(await admin.query('select to_jsonb(t) as row from '+t+' t where case_id=$1 order by id',[f.caseId])).rows;
        out.audit=(await admin.query('select * from business_audit_events where family_id=$1 order by id',[f.familyId])).rows;
        out.idempotency=(await admin.query('select * from idempotency_keys where actor_account_id=$1 order by id',[f.manager.accountId])).rows;return out;
      };
      const read=async(sessionId?:string,expectedStatus=200)=>{
        const before=await snap();const r=await app.inject({method:'GET',url:path+'/entry'+(sessionId?'?sessionId='+sessionId:''),headers:auth(f.manager.token)});
        expect(r.statusCode,r.body).toBe(expectedStatus);expect(r.headers['cache-control']).toBe('private, no-store');expect(await snap()).toEqual(before);return r.json();
      };
      const held=async(reason:string,sessionId?:string)=>{
        const result=await read(sessionId);expect(result).toMatchObject({kind:'HOLD',reasonCode:reason});
        expect(result).not.toHaveProperty('professionalContentVersion');expect(result).not.toHaveProperty('mode');expect(result).not.toHaveProperty('session');
        expect((await getScene(f)).nodes.some((n:any)=>n.nodeCode==='A4004')).toBe(false);
      };
      const create=async(version:string)=>app.inject({method:'POST',url:path,headers:commandHeaders(f.manager.token,crypto.randomUUID()),payload:{expectedCaseVersion:scene.caseVersion,professionalContentVersion:version}});
      for(const invalid of ['一月试用版\0','一月试用版\ud800','','   ','中'.repeat(129),'𐀀'.repeat(65)]){
        roleplayProfessionalSource.version=invalid;await held('PROFESSIONAL_CONTENT_UNAVAILABLE');
      }
      const bad='一月试用版\0';roleplayProfessionalSource.version=bad;const prior=await snap();
      const old=await create(bad);expect(old.statusCode,old.body).toBe(500);expect(old.json().code).toBe('INTERNAL_ERROR');expect(await snap()).toEqual(prior);
      for(const good of ['一月试用版','中'.repeat(128),'𐀀'.repeat(64)]){
        roleplayProfessionalSource.version=good;
        const ready=await read();expect(ready).toMatchObject({kind:'READY',mode:'START',professionalContentVersion:good});
        const started=await create(ready.professionalContentVersion);expect(started.statusCode,started.body).toBe(201);expect(started.json().professionalContentVersion).toBe(good);
        const persisted=await admin.query('select professional_content_version,length(professional_content_version) as chars from roleplay_sessions where id=$1',[started.json().id]);
        expect(persisted.rows).toEqual([{professional_content_version:good,chars:[...good].length}]);
        roleplayProfessionalSource.version=bad;expect((await read(started.json().id,409)).code).toBe('PHONE_USE_CONTRACT_PACKAGE_DRIFT');
        roleplayProfessionalSource.version=good;expect(await read(started.json().id)).toMatchObject({kind:'READY',mode:'RESUME',professionalContentVersion:good});
      }
      Object.assign(roleplayProfessionalSource,priorSource);
      for(const key of Object.keys(roleplayBinding) as (keyof typeof roleplayBinding)[]){
        for(const invalid of ['来源\0','来源\ud800']){
          Object.assign(roleplayBinding,priorBinding);roleplayBinding[key]=invalid;await held('DOWNSTREAM_AI_UNAVAILABLE');
        }
        Object.assign(roleplayBinding,priorBinding);
        rotateSourceOnAuthority={remaining:3,apply:()=>{roleplayBinding[key]='来源\0';}};await held('DOWNSTREAM_AI_UNAVAILABLE');
      }
      Object.assign(roleplayBinding,priorBinding);rotateSourceOnAuthority={remaining:3,apply:()=>{roleplayProfessionalSource.version=bad;}};await held('PROFESSIONAL_CONTENT_UNAVAILABLE');
      Object.assign(roleplayProfessionalSource,priorSource);
      // Existing source refs are unbounded PG text/JSONB, not the bounded
      // session identifiers; preserve legitimate non-English long identifiers.
      Object.assign(roleplayBinding,{modelRef:'模型'.repeat(150),promptVersionRef:'提示词一月版',modelAuthorityRef:'模型来源一月版',promptAuthorityRef:'提示词来源'.repeat(80)});
      const ready=await read();expect(ready).toMatchObject({kind:'READY',mode:'START'});
      const started=await create(ready.professionalContentVersion);expect(started.statusCode,started.body).toBe(201);
      const session=started.json();
      const rounds=[];
      for(const input of ['隔离技术合成练习第一轮','隔离技术合成练习第二轮']){
        const turn=await app.inject({method:'POST',url:path+'/'+session.id+'/turns',headers:commandHeaders(f.manager.token,crypto.randomUUID()),payload:{expectedCaseVersion:scene.caseVersion,expectedSessionRevision:session.revision,simulatedChildInput:input}});
        expect(turn.statusCode,turn.body).toBe(201);expect(turn.json()).toMatchObject({modelRef:roleplayBinding.modelRef,promptVersionRef:roleplayBinding.promptVersionRef});rounds.push(turn.json());
      }
      const rated=await app.inject({method:'POST',url:path+'/'+session.id+'/rate',headers:commandHeaders(f.manager.token,crypto.randomUUID()),payload:{expectedCaseVersion:scene.caseVersion,turnId:rounds[0].id,rating:4}});expect(rated.statusCode,rated.body).toBe(200);
      const current=await getScene(f);
      const selected=await app.inject({method:'POST',url:path+'/'+session.id+'/select',headers:commandHeaders(f.manager.token,crypto.randomUUID()),payload:{expectedCaseVersion:current.caseVersion,expectedSessionRevision:session.revision,turnId:rounds[0].id,expectedNodeRevision:current.nodes.find((x:any)=>x.nodeCode==='A4003').revision}});
      expect(selected.statusCode,selected.body).toBe(200);
      const artifact=(await admin.query("select data from scene_artifacts where case_id=$1 and artifact_type='PHONE_USE_ROLEPLAY_SELECTION' order by revision desc limit 1",[f.caseId])).rows[0].data;
      expect(artifact).toMatchObject(roleplayBinding);
      roleplayProfessionalSource.version=bad;roleplayBinding.modelRef='来源\0';
      expect(await read()).toMatchObject({kind:'HISTORY'});
    }finally{
      adapterAvailable=previousAvailability;Object.assign(roleplayProfessionalSource,priorSource);Object.assign(roleplayBinding,priorBinding);rotateSourceOnAuthority=null;
    }
  });

  it('preserves the canonical roleplay and formal Contract path through A5002 without admin SQL business-state fabrication', async () => {
    professionalReviewProvider.restore('PHONE_USE_CONTRACT_REVIEW');
    adapterAvailable = true;
    const f = await fixture('phase3-a5002-canonical');
    let scene = await advanceToParallelLanes(f);

    scene = await respondNode(f, 'A4001', {
      contentVersion: 'phone-use-contract-v1',
      answers: [true, false, false, false, false],
    });
    scene = await respondNode(f, 'A4002', {
      contentVersion: 'phone-use-contract-v1',
      action: 'ACKNOWLEDGE_TEMPLATE',
    });

    const beforeRoleplay = await getScene(f);
    const roleplayEntryPath='/api/v1/cases/'+f.caseId+'/digital-use/roleplays/entry';
    const beforeEntry=await admin.query('select * from roleplay_sessions where case_id=$1',[f.caseId]);
    const roleplayEntry=await app.inject({method:'GET',url:roleplayEntryPath,headers:auth(f.manager.token)});
    expect(roleplayEntry.statusCode,roleplayEntry.body).toBe(200);
    expect(roleplayEntry.headers['cache-control']).toBe('private, no-store');
    expect(roleplayEntry.json()).toMatchObject({kind:'READY',mode:'START',professionalContentVersion:'test-professional-roleplay-v1'});
    const heldEntry=await productionBoundaryApp.inject({method:'GET',url:roleplayEntryPath,headers:auth(f.manager.token)});
    expect(heldEntry.statusCode,heldEntry.body).toBe(200);expect(heldEntry.json()).toMatchObject({kind:'HOLD',reasonCode:'PROFESSIONAL_CONTENT_UNAVAILABLE'});
    expect((await admin.query('select * from roleplay_sessions where case_id=$1',[f.caseId])).rows).toEqual(beforeEntry.rows);
    const created = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/digital-use/roleplays`,
      headers: commandHeaders(
        f.manager.token,
        `phase3-roleplay-create-${crypto.randomUUID()}`
      ),
      payload: {
        expectedCaseVersion: beforeRoleplay.caseVersion,
        professionalContentVersion: 'test-professional-roleplay-v1',
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const resumeEntry=await app.inject({method:'GET',url:roleplayEntryPath+'?sessionId='+created.json().id,headers:auth(f.manager.token)});
    expect(resumeEntry.statusCode,resumeEntry.body).toBe(200);expect(resumeEntry.json()).toMatchObject({kind:'READY',mode:'RESUME',session:{id:created.json().id,revision:created.json().revision}});
    const driftSnapshot=async()=>{
      const out:Record<string,unknown>={};
      for(const table of ['roleplay_sessions','roleplay_turns','scene_node_states','scene_artifacts','case_events'])
        out[table]=(await admin.query('select to_jsonb(t) as row from '+table+' t where case_id=$1 order by id',[f.caseId])).rows;
      out.audit=(await admin.query('select * from business_audit_events where family_id=$1 order by id',[f.familyId])).rows;
      out.idempotency=(await admin.query('select * from idempotency_keys where actor_account_id=$1 order by id',[f.manager.accountId])).rows;
      return out;
    };
    const initial=await driftSnapshot();
    try{
      // Same actor, case and content authority; the operational fixture now
      // exposes an incompatible adapter. The old session identity is immutable.
      roleplayAdapterRef='test:vertical-roleplay-v2';
      const drifted=await app.inject({method:'GET',url:roleplayEntryPath+'?sessionId='+created.json().id,headers:auth(f.manager.token)});
      expect(drifted.statusCode,drifted.body).toBe(409);
      expect(drifted.json().code).toBe('PHONE_USE_CONTRACT_PACKAGE_DRIFT');
      expect(drifted.headers['cache-control']).toBe('private, no-store');
      expect(await driftSnapshot()).toStrictEqual(initial);
      const refused=await app.inject({method:'POST',url:'/api/v1/cases/'+f.caseId+'/digital-use/roleplays/'+created.json().id+'/turns',
        headers:commandHeaders(f.manager.token,'m2-roleplay-drift-adapter'),payload:{expectedCaseVersion:beforeRoleplay.caseVersion,expectedSessionRevision:created.json().revision,simulatedChildInput:'Explicit synthetic drift control'}});
      expect(refused.statusCode,refused.body).toBe(409);expect(refused.json().code).toBe('PHONE_USE_CONTRACT_PACKAGE_DRIFT');
      expect(await driftSnapshot()).toStrictEqual(initial);
    }finally{roleplayAdapterRef='test:vertical-roleplay-v1';}
    const recovered=await app.inject({method:'GET',url:roleplayEntryPath+'?sessionId='+created.json().id,headers:auth(f.manager.token)});
    expect(recovered.statusCode,recovered.body).toBe(200);expect(recovered.json()).toStrictEqual(resumeEntry.json());


    const turn = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/digital-use/roleplays/${created.json().id}/turns`,
      headers: commandHeaders(
        f.manager.token,
        `phase3-roleplay-turn-${crypto.randomUUID()}`
      ),
      payload: {
        expectedCaseVersion: beforeRoleplay.caseVersion,
        expectedSessionRevision: created.json().revision,
        simulatedChildInput: 'I want to keep using my phone later tonight.',
      },
    });
    expect(turn.statusCode, turn.body).toBe(201);
    expect(turn.json().provenance).toBe('SIMULATION');

    const beforeSelect = await getScene(f);
    const a4003 = beforeSelect.nodes.find(
      (node: any) => node.nodeCode === 'A4003'
    );
    const select = (turnId: string, idempotencyKey: string) => app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/digital-use/roleplays/${created.json().id}/select`,
      headers: { ...auth(f.manager.token), 'idempotency-key': idempotencyKey },
      payload: {
        expectedCaseVersion: beforeSelect.caseVersion,
        expectedSessionRevision: created.json().revision,
        turnId,
        expectedNodeRevision: a4003.revision,
      },
    });
    const rate = (turnId: string) => app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/digital-use/roleplays/${created.json().id}/rate`,
      headers: commandHeaders(f.manager.token, `phase3-roleplay-rate-${turnId}`),
      payload: { expectedCaseVersion: beforeSelect.caseVersion, turnId, rating: 4 },
    });
    const premature = await select(turn.json().id, 'phase3-roleplay-selection');
    expect(premature.statusCode, premature.body).toBe(422);
    expect((await rate(turn.json().id)).statusCode).toBe(200);
    const ratedButSingleRound = await select(turn.json().id, 'phase3-roleplay-selection');
    expect(ratedButSingleRound.statusCode, ratedButSingleRound.body).toBe(422);

    const secondTurn = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/digital-use/roleplays/${created.json().id}/turns`,
      headers: commandHeaders(f.manager.token, 'phase3-roleplay-second-turn'),
      payload: {
        expectedCaseVersion: beforeSelect.caseVersion,
        expectedSessionRevision: created.json().revision,
        simulatedChildInput: 'What if I need the phone to call a friend?',
      },
    });
    expect(secondTurn.statusCode, secondTurn.body).toBe(201);
    expect(secondTurn.json().roundNumber).toBe(2);
    const unratedSelection = await select(secondTurn.json().id, 'phase3-roleplay-unrated');
    expect(unratedSelection.statusCode, unratedSelection.body).toBe(422);
    expect(await getScene(f)).toEqual(beforeSelect);

    const selected = await select(turn.json().id, 'phase3-roleplay-selection');
    expect(selected.statusCode, selected.body).toBe(200);
    expect(selected.json().selectedTurn).toMatchObject({
      id: turn.json().id,
      userRating: 4,
      provenance: 'SIMULATION',
    });
    const replay = await select(turn.json().id, 'phase3-roleplay-selection');
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toEqual(selected.json());
    const historyEntry=await app.inject({method:'GET',url:roleplayEntryPath,headers:auth(f.manager.token)});
    expect(historyEntry.statusCode,historyEntry.body).toBe(200);expect(historyEntry.json().kind).toBe('HISTORY');
    try{
      roleplayAdapterRef='test:vertical-roleplay-v2';
      const historic=await app.inject({method:'GET',url:roleplayEntryPath,headers:auth(f.manager.token)});
      expect(historic.statusCode,historic.body).toBe(200);expect(historic.json()).toStrictEqual(historyEntry.json());
    }finally{roleplayAdapterRef='test:vertical-roleplay-v1';}


    scene = await respondNode(f, 'A4004', { tool: 'DURATION' });
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A4005')?.status)
      .toBe('AVAILABLE');

    const participant = await bindAndRespondCanonicalParticipant(
      f,
      'a5002-contract-party'
    );
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    const versionsPath = `/api/v1/cases/${f.caseId}/digital-use/contract/current/versions`;
    const include = '?include=CHILD_CONFIRMATION_CONTEXT';
    const readVersions = (token: string, query = '') =>
      fetch(origin + versionsPath + query, { headers: auth(token) });
    const beforeDraft = await getScene(f);
    const term = (value: string) => ({ state: 'VALUE' as const, value });
    const terms = {
      purpose: term('Reduce conflict while preserving agreed access.'),
      phoneUseRules: term('No phone after the agreed bedtime.'),
      executionPeriod: term('Two weeks.'),
      parentSupportMeasures: term('Parent gives one calm reminder.'),
      supervisionMeasures: term('Check the shared charging location.'),
      incentives: term('Extra family activity after consistent execution.'),
      breachResponsibilities: term('Discuss breach and reset the next day.'),
    };
    const sibling = await createMember(app, f.manager.token, f.familyId, 'contract-sibling', {
      ageBand: 'MINOR_14_17', ageBandSource: 'OTHER_MEMBER_RELAY',
    });
    expect(sibling.statusCode, sibling.body).toBe(201);
    const otherParticipant = await bindAndRespondCanonicalParticipant(f, 'contract-sibling', sibling.json().personId);
    const contractEffects = async () => (await admin.query(
      `SELECT
        (SELECT count(*) FROM digital_use_contract_versions WHERE case_id=$1) AS contracts,
        (SELECT count(*) FROM case_events WHERE case_id=$1) AS events,
        (SELECT count(*) FROM business_audit_events WHERE resource_id::text=$1::text) AS audits,
        (SELECT count(*) FROM idempotency_keys WHERE command_type='PHONE_USE_CONTRACT_CONFIRM'
          AND actor_account_id IN ($2,$3)) AS confirmation_receipts`,
      [f.caseId, f.manager.accountId, participant.accountId]
    )).rows;
    const beforeRejectedDraft = await contractEffects();
    expect(beforeRejectedDraft[0].contracts).toBe('0');
    const rejectedDraft = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/digital-use/contract/drafts`,
      headers: commandHeaders(f.manager.token, 'wrong-contract-child'),
      payload: {
        expectedCaseVersion: beforeDraft.caseVersion,
        adultPartyPersonId: f.manager.personId,
        childPartyPersonId: otherParticipant.personId,
        childParticipationId: otherParticipant.participationId,
        sourceTemplateVersion: 'phone-use-contract-v1',
        dependencyRefs: [],
        terms,
      },
    });
    expect(rejectedDraft.json().code).toBe('PHONE_USE_CONTRACT_INVALID_PAYLOAD');
    expect(await contractEffects()).toEqual(beforeRejectedDraft);
    expect(await getScene(f)).toEqual(beforeDraft);
    const pending = Object.fromEntries(Object.keys(terms).map((field) => [field, { state: 'PENDING' }]));
    const draft = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/digital-use/contract/drafts`,
      headers: commandHeaders(
        f.manager.token,
        `phase3-contract-draft-${crypto.randomUUID()}`
      ),
      payload: {
        expectedCaseVersion: beforeDraft.caseVersion,
        adultPartyPersonId: f.manager.personId,
        childPartyPersonId: participant.personId,
        childParticipationId: participant.participationId,
        sourceTemplateVersion: 'phone-use-contract-v1',
        dependencyRefs: [],
        terms: pending,
      },
    });
    expect(draft.statusCode, draft.body).toBe(201);
    expect(draft.json()).toMatchObject({
      version: 1,
      draftRevision: 1,
      status: 'DRAFT',
    });

    const pendingDefault = await readVersions(participant.token);
    expect(pendingDefault.status).toBe(200);
    const pendingVersions = await pendingDefault.json();
    expect(pendingVersions).toEqual({ activeVersion: null, openRevision: draft.json() });
    const pendingChoice = await readVersions(participant.token, include);
    expect(pendingChoice.headers.get('cache-control')).toBe('private, no-store');
    expect(await pendingChoice.json()).toEqual({ ...pendingVersions, expectedCaseVersion: null });

    for (const query of ['?include=INVALID', `${include}&include=CHILD_CONFIRMATION_CONTEXT`]) {
      const invalid = await readVersions(participant.token, query);
      expect(invalid.status).toBe(422);
      expect((await invalid.json()).code).toBe('VALIDATION_ERROR');
    }

    const emptyConfirmations = await Promise.all([f.manager, participant].map((actor, index) => app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
      headers: commandHeaders(actor.token, `phase3-contract-empty-${index}`),
      payload: { expectedCaseVersion: beforeDraft.caseVersion, expectedDraftRevision: 1 },
    })));
    expect(emptyConfirmations.map((result) => result.statusCode)).toEqual([422, 422]);
    const stillDraft = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}/digital-use/contract/current`,
      headers: auth(f.manager.token),
    });
    expect(stillDraft.json()).toMatchObject({
      status: 'DRAFT', parentConfirmation: null, childConfirmation: null, activatedAt: null,
    });
    expect((await getScene(f)).nodes.some((node: any) => node.nodeCode === 'A4011')).toBe(false);

    const concreteDraft = await app.inject({
      method: 'PATCH',
      url: `/api/v1/cases/${f.caseId}/digital-use/contract/drafts/1`,
      headers: commandHeaders(f.manager.token, 'phase3-contract-concrete-draft'),
      payload: {
        expectedCaseVersion: beforeDraft.caseVersion,
        expectedDraftRevision: 1,
        dependencyRefs: [],
        terms: {
          ...pending,
          phoneUseRules: terms.phoneUseRules,
          incentives: { state: 'NOT_APPLICABLE', reason: 'We agreed on no rewards.' },
        },
      },
    });
    expect(concreteDraft.statusCode, concreteDraft.body).toBe(200);
    expect(concreteDraft.json()).toMatchObject({ status: 'DRAFT', draftRevision: 2 });

    const beforeAdultConfirm = await getScene(f);
    const adultConfirm = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
      headers: commandHeaders(
        f.manager.token,
        `phase3-contract-adult-confirm-${crypto.randomUUID()}`
      ),
      payload: {
        expectedCaseVersion: beforeAdultConfirm.caseVersion,
        expectedDraftRevision: 2,
      },
    });
    expect(adultConfirm.statusCode, adultConfirm.body).toBe(200);
    expect(adultConfirm.json().status).toBe('PENDING_CONFIRMATION');

    const beforeChildRead = await contractEffects();
    const childChoice = await readVersions(participant.token, include);
    expect(childChoice.status).toBe(200);
    expect(childChoice.headers.get('cache-control')).toBe('private, no-store');
    const childContext = await childChoice.json();
    expect(childContext).toEqual({
      activeVersion: null, openRevision: adultConfirm.json(), expectedCaseVersion: beforeAdultConfirm.caseVersion,
    });
    const managerChoice = await readVersions(f.manager.token, include);
    expect(managerChoice.status).toBe(200);
    expect(await managerChoice.json()).toEqual({ ...childContext, expectedCaseVersion: null });
    expect(await contractEffects()).toEqual(beforeChildRead);

    const childConfirmResponse = await fetch(
      `${origin}/api/v1/cases/${f.caseId}/digital-use/contract/${childContext.openRevision.version}/confirm`, {
        method: 'POST',
        headers: { ...commandHeaders(participant.token, 'phase3-contract-child-confirm'), 'content-type': 'application/json' },
        body: JSON.stringify({
          expectedCaseVersion: childContext.expectedCaseVersion,
          expectedDraftRevision: childContext.openRevision.draftRevision,
        }),
      }
    );
    expect(childConfirmResponse.status).toBe(200);
    const childContract = await childConfirmResponse.json();
    expect(childContract).toMatchObject({
      version: 1, draftRevision: 2, status: 'ACTIVE', childParticipationId: participant.participationId,
    });
    const activatedChoice = await readVersions(participant.token, include);
    expect(activatedChoice.status).toBe(200);
    expect(await activatedChoice.json()).toEqual({
      activeVersion: { contract: childContract, execution: { status: 'EXECUTABLE' } },
      openRevision: null, expectedCaseVersion: null,
    });

    scene = await getScene(f);
    expect(scene.nodes.find((node: any) => node.nodeCode === 'A4011')?.status)
      .toBe('AVAILABLE');
    const a5002 = scene.nodes.find((node: any) => node.nodeCode === 'A5002');
    const reviewEntryPath='/api/v1/cases/'+f.caseId+'/digital-use/review-entry/A5002';
    const reviewEntry=await readableReviewApp.inject({method:'GET',url:reviewEntryPath,headers:auth(f.manager.token)});
    expect(reviewEntry.statusCode,reviewEntry.body).toBe(200);
    expect(reviewEntry.json()).toMatchObject({kind:'READY',expectedNodeRevision:0,subject:{contractId:childContract.id,contractVersion:1,contractRevision:2}});
    const review = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/scene/nodes/A5002/responses`,
      headers: commandHeaders(
        f.manager.token,
        `phase3-a5002-${crypto.randomUUID()}`
      ),
      payload: {
        targetPersonId: f.targetPersonId,
        expectedCaseVersion: scene.caseVersion,
        expectedNodeRevision: a5002?.revision ?? 0,
        expectedScenePackageVersion: 'v1',
        response: {
          kind: 'PHONE_USE_CONTRACT_REVIEW',
          subject: {
            contractId: childContract.id,
            contractVersion: childContract.version,
            contractRevision: childContract.draftRevision,
            contractStatus: childContract.status,
          },
          professionalPackage: TEST_A5002_PACKAGE,
          packageResponse: normalizedReviewResponse,
          evidenceRefs: [],
          provenance: [{
            kind: 'PARENT_AUTHORED_OBSERVATION',
            sourcePersonId: f.manager.personId,
          }],
        },
      },
    });
    expect(review.statusCode, review.body).toBe(200);
    expect(review.json().nodes.find((node: any) => node.nodeCode === 'A5002'))
      .toMatchObject({ status: 'COMPLETED' });
    const artifact = review.json().artifacts.find(
      (item: any) => item.type === 'DIGITAL_USE_A5002_EFFECT_EVALUATION'
    );
    expect(artifact?.data).toMatchObject({
      stream: 'PHONE_USE_CONTRACT_REVIEW',
      completion: 'REVIEW_COMPLETE',
      professionalPackage: TEST_A5002_PACKAGE,
      subject: {
        contractId: childContract.id,
        contractVersion: 1,
        contractRevision: 2,
        contractStatus: 'ACTIVE',
      },
    });
    const casePhase = await admin.query<{ phase: string }>(
      'SELECT phase FROM cases WHERE id=$1',
      [f.caseId]
    );
    expect(casePhase.rows[0]?.phase).toBe('GOALS');
  });

  it('returns the documented 422 for empty and truncated JSON on Phone Contract and Roleplay commands', async () => {
    const f = await fixture('phone-contract-json');
    const base = `/api/v1/cases/${f.caseId}/digital-use`;
    const sessionId = crypto.randomUUID();
    const commands = [
      ['POST', 'contract/drafts'],
      ['PATCH', 'contract/drafts/1'],
      ['POST', 'contract/1/confirm'],
      ['POST', 'contract/1/revise'],
      ['POST', 'contract/1/review'],
      ['POST', 'roleplays'],
      ['POST', `roleplays/${sessionId}/turns`],
      ['POST', `roleplays/${sessionId}/rate`],
      ['POST', `roleplays/${sessionId}/select`],
    ] as const;

    for (const [method, path] of commands) {
      for (const payload of ['', '{']) {
        const response = await app.inject({
          method,
          url: `${base}/${path}`,
          headers: { ...commandHeaders(f.manager.token), 'content-type': 'application/json' },
          payload,
        });
        expect.soft(
          [response.statusCode, response.json().code],
          `${method} ${path} with ${payload ? 'truncated' : 'empty'} JSON`
        ).toEqual([422, 'VALIDATION_ERROR']);
      }
    }
  });

  it('exposes every formal Phone Contract / Roleplay runtime route in canonical OpenAPI and keeps malformed requests at 422', async () => {
    const generated = JSON.parse(
      readFileSync('packages/generated/openapi.json', 'utf-8')
    ) as {
      paths: Record<string, Record<string, any>>;
      components: { schemas: Record<string, any> };
    };

    const phoneOperations = Object.entries(generated.paths).filter(
      ([path]) =>
        path.includes('/digital-use/contract/') ||
        path.includes('/digital-use/roleplays')
    );
    // The original fourteen Phone Contract / Roleplay paths remain exact;
    // G2 adds only the adult roleplay entry GET. A5001/A5002 review-entry
    // remains a separate Assessment operation, not a Phone Contract route.
    const roleplayEntryPath = '/api/v1/cases/{id}/digital-use/roleplays/entry';
    expect(phoneOperations.filter(([path]) => path !== roleplayEntryPath)).toHaveLength(14);
    expect(phoneOperations).toHaveLength(15);
    expect(phoneOperations.flatMap(([path, methods]) =>
      Object.entries(methods).map(([method, operation]) => `${method.toUpperCase()} ${path} ${operation.operationId}`)
    ).sort()).toEqual([
      'GET /api/v1/cases/{id}/digital-use/contract/template getPhoneUseContractTemplate',
      'GET /api/v1/cases/{id}/digital-use/contract/examples getPhoneUseContractExamples',
      'GET /api/v1/cases/{id}/digital-use/contract/current getCurrentPhoneUseContract',
      'GET /api/v1/cases/{id}/digital-use/contract/current/versions getCurrentPhoneUseContractVersions',
      'POST /api/v1/cases/{id}/digital-use/contract/drafts createPhoneUseContractDraft',
      'PATCH /api/v1/cases/{id}/digital-use/contract/drafts/{version} updatePhoneUseContractDraft',
      'POST /api/v1/cases/{id}/digital-use/contract/{version}/confirm confirmPhoneUseContractVersion',
      'POST /api/v1/cases/{id}/digital-use/contract/{version}/revise revisePhoneUseContractVersion',
      'POST /api/v1/cases/{id}/digital-use/contract/{version}/review reviewPhoneUseContractVersion',
      'GET /api/v1/cases/{id}/digital-use/contract/faq getPhoneUseContractFaq',
      'POST /api/v1/cases/{id}/digital-use/roleplays createPhoneUseRoleplay',
      'POST /api/v1/cases/{id}/digital-use/roleplays/{sessionId}/turns addPhoneUseRoleplayTurn',
      'POST /api/v1/cases/{id}/digital-use/roleplays/{sessionId}/rate ratePhoneUseRoleplayTurn',
      'POST /api/v1/cases/{id}/digital-use/roleplays/{sessionId}/select selectPhoneUseRoleplayTurn',
      'GET /api/v1/cases/{id}/digital-use/roleplays/entry getPhoneUseRoleplayEntry',
    ].sort());
    expect(generated.paths['/api/v1/cases/{id}/digital-use/contract/current/versions'])
      .toEqual({ get: expect.objectContaining({ operationId: 'getCurrentPhoneUseContractVersions' }) });

    for (const [path, methods] of phoneOperations) {
      const runtimeUrl = path
        .replace('{id}', ':id')
        .replace('{version}', ':version')
        .replace('{sessionId}', ':sessionId');
      for (const method of Object.keys(methods)) {
        expect(
          app.hasRoute({
            method: method.toUpperCase() as any,
            url: runtimeUrl,
          }),
          `${method} ${runtimeUrl}`
        ).toBe(true);
      }
      for (const method of Object.keys(methods)) {
        const operation = methods[method];
        expect(operation.security).toEqual([{ bearerAuth: [] }]);
        const bodyRef =
          operation.requestBody?.content?.['application/json']?.schema?.$ref;
        if (bodyRef !== undefined) {
          const schemaName = bodyRef.replace('#/components/schemas/', '');
          expect(
            generated.components.schemas[schemaName],
            `${operation.operationId} request schema`
          ).toBeTruthy();
        }
        expect(Object.keys(operation.responses).sort()).toEqual(
          expect.arrayContaining(['401', '403', '404', '409', '422', '500'])
        );
      }
    }

    const f = await fixture('phone-contract-openapi');
    const malformedDraft = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/digital-use/contract/drafts`,
      headers: commandHeaders(
        f.manager.token,
        `phone-openapi-draft-${crypto.randomUUID()}`
      ),
      payload: {},
    });
    expect(malformedDraft.statusCode, malformedDraft.body).toBe(422);
    expect(malformedDraft.json().code).toBe('VALIDATION_ERROR');

    const malformedVersion = await app.inject({
      method: 'PATCH',
      url: `/api/v1/cases/${f.caseId}/digital-use/contract/drafts/not-a-number`,
      headers: commandHeaders(
        f.manager.token,
        `phone-openapi-version-${crypto.randomUUID()}`
      ),
      payload: {},
    });
    expect(malformedVersion.statusCode, malformedVersion.body).toBe(422);
    expect(malformedVersion.json().code).toBe('VALIDATION_ERROR');

    const malformedTurn = await app.inject({
      method: 'POST',
      url:
        `/api/v1/cases/${f.caseId}/digital-use/roleplays/` +
        '00000000-0000-7000-8000-000000000001/turns',
      headers: commandHeaders(
        f.manager.token,
        `phone-openapi-turn-${crypto.randomUUID()}`
      ),
      payload: {},
    });
    expect(malformedTurn.statusCode, malformedTurn.body).toBe(422);
    expect(malformedTurn.json().code).toBe('VALIDATION_ERROR');

    // New read contracts retain the original strict runtime validation and
    // the separate authorization boundary; invalid query/enum cannot open a node.
    for (const suffix of [
      'roleplays/entry?sessionId=not-a-uuid',
      'roleplays/entry?unexpected=true',
      'review-entry/A5001?unexpected=true',
      'review-entry/A4003',
    ]) {
      const malformedRead = await app.inject({
        method: 'GET',
        url: `/api/v1/cases/${f.caseId}/digital-use/${suffix}`,
        headers: auth(f.manager.token),
      });
      expect(malformedRead.statusCode, malformedRead.body).toBe(422);
      expect(malformedRead.json().code).toBe('VALIDATION_ERROR');
      expect(malformedRead.headers['cache-control']).toBe('private, no-store');
      expect(malformedRead.json()).not.toHaveProperty('fields');
      expect(malformedRead.json()).not.toHaveProperty('session');
      expect(malformedRead.json()).not.toHaveProperty('subject');
      expect(malformedRead.json()).not.toHaveProperty('professionalPackage');
    }
    for (const suffix of ['roleplays/entry', 'review-entry/A5001']) {
      const unauthenticatedRead = await app.inject({
        method: 'GET', url: `/api/v1/cases/${f.caseId}/digital-use/${suffix}`,
      });
      expect(unauthenticatedRead.statusCode, unauthenticatedRead.body).toBe(401);
      expect(unauthenticatedRead.json().code).toBe('UNAUTHENTICATED');
    }

    const unknownCase = await app.inject({
      method: 'GET',
      url:
        '/api/v1/cases/00000000-0000-7000-8000-000000000099/' +
        'digital-use/contract/template',
      headers: auth(f.manager.token),
    });
    expect(unknownCase.statusCode, unknownCase.body).toBe(404);
    expect(unknownCase.json().code).toBe('CASE_NOT_FOUND');
  });

});
