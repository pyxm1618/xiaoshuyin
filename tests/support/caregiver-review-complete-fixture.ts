import { recordGoalFixtureObservation, withGoalFixtureObservation } from './goal-v3-observation-fixture.js';
import { buildIntakeFixtureApp, readIntakePublicationRef } from './intake-publication.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { canonicalJson, hashPayload } from '../../packages/domain/src/idempotency.js';
import { createInterventionDefinitionCandidate } from '../../apps/server/api/src/services/intervention-definitions.js';
import type { ProtectedInterventionUseLedger } from '../../apps/server/api/src/services/intervention-professional-authority.js';
import { createAdminPool } from '../setup/db.js';
import { auth, commandHeaders, createConsentRequest, createFamily, createMember, grantConsent, login, type LoginResult } from '../setup/api.js';
import { createCase } from '../setup/participation.js';
import { interventionSemantic, TEST_ONLY_QUALIFICATION_PROVIDER } from './intervention.js';
import { createPublicationRegistryLedger, publishProtectedIntervention, readIsolatedProtectedGoal,
  type ProtectedPublication } from './protected-publication.js';

type EligibilityOwner = typeof import('../../apps/server/api/src/services/intervention-eligibility.js');
export type NextAction = 'CONTINUE' | 'ADJUST_PLAN' | 'REASSESS';
type FixtureAuthority = {
  familyId: string; personId: string; publication: ProtectedPublication;
  plan?: { id: string; contentHash: string };
  ruleAvailable: boolean; ruleState: 'PASS' | 'BLOCK' | 'UNKNOWN';
  protectiveState: 'PASS' | 'BLOCK'; ruleExpiry: string | null;
  protectiveAvailable: boolean; protectiveExpiry: string | null; isolatedExecutionAuthority: boolean;
  protectiveTransform?: (facts: any[]) => any[];
  beforeProtection?: (tx: pg.PoolClient) => Promise<void>;
  readDefinitions?: (tx: pg.PoolClient, input: any) => Promise<readonly unknown[]>;
  beforeRule?: (tx: pg.PoolClient, input: any) => Promise<void>;
  transformRule?: (result: any, input: any) => any;
};
export const publications = createPublicationRegistryLedger();
const owners = vi.hoisted(() => ({
  releases: [] as { scenePackageVersion: string; definitionId: string; definitionVersion: number; contentHash: string }[],
  cases: new Map<string, FixtureAuthority>(),
  planLedger: undefined as ProtectedInterventionUseLedger | undefined,
  omitRuleComposition: false,
}));

vi.mock('@xiaoshuyin/scenes/digital-use', async original => {
  const scene = await original<typeof import('@xiaoshuyin/scenes/digital-use')>();
  return { ...scene, get PRODUCTION_DIGITAL_USE_INTERVENTION_INCLUSIONS() { return owners.releases; } };
});
vi.mock('../../apps/server/api/src/services/intervention-eligibility.js', async original => {
  const owner = await original<EligibilityOwner>();
  const wrap = (evaluate: EligibilityOwner['evaluateCurrentInterventionEligibilityInTransaction']) =>
    (...args: Parameters<typeof evaluate>) => {
      if (!owners.cases.has(args[1].caseId)) return evaluate(...args);
      const [tx, input, adapters, authority, , boundary, scope] = args;
      return evaluate(tx, input, { ...adapters, async evaluateCompliance() { return 'PASS' as const; },
        async resolveFactReadWindow() { return { validUntil: null }; } }, authority,
        { async resolve(inclusion) { return { status: 'INCLUDED' as const, inclusion }; } }, boundary, scope);
    };
  return { ...owner,
    evaluateCurrentInterventionEligibilityInTransaction: wrap(owner.evaluateCurrentInterventionEligibilityInTransaction),
    previewCurrentInterventionEligibilityInTransaction: wrap(owner.previewCurrentInterventionEligibilityInTransaction),
    prepareProtectedInterventionUseRequest: (tx: pg.PoolClient,
      input: Parameters<EligibilityOwner['prepareProtectedInterventionUseRequest']>[1],
      adapters: Parameters<EligibilityOwner['prepareProtectedInterventionUseRequest']>[2]) =>
      owner.prepareProtectedInterventionUseRequest(tx, input, { ...adapters,
        async resolveAgeDevelopment() { return { ageYears: 25, developmentStages: [], locale: 'zh-CN' }; },
        async evaluateCompliance() { return 'PASS' as const; } }),
  };
});
vi.mock('../../apps/server/api/src/routes/caregiver-action-plan.js', async original => {
  const routes = await original<typeof import('../../apps/server/api/src/routes/caregiver-action-plan.js')>();
  const facts = {
    async readProtected(tx: pg.PoolClient, input: any) {
      const fixture = owners.cases.get(input.caseId);
      if (!fixture?.protectiveAvailable || !await readIsolatedProtectedGoal(tx, input, fixture.protectiveExpiry)) return null;
      await fixture.beforeProtection?.(tx);
      const facts = input.conditions.map((condition: string, position: number) => ({ condition, position,
        state: fixture.protectiveState, revisionRef: `TEST_ONLY:T007:protection:${position}`, validUntil: fixture.protectiveExpiry }));
      return fixture.protectiveTransform ? fixture.protectiveTransform(facts) : facts;
    },
    async confirmIsolatedExecutionFixture(tx: pg.PoolClient, input: any) {
      const fixture = owners.cases.get(input.caseId);
      const { rows: [physical] } = await tx.query('SELECT pg_current_xact_id()::text AS id');
      return !!fixture?.isolatedExecutionAuthority && fixture.familyId === input.familyId && fixture.personId === input.personId &&
        fixture.plan?.id === input.planVersionId && fixture.plan.contentHash === input.planContentHash &&
        physical.id === input.transactionId;
    },
  };
  // Isolated rule-owner contract, not a professional rule or a production grant.
  // It leaves the observed outcome UNKNOWN and attests only the requested test
  // action under the exact acquired publication/physical transaction.
  const rules = {
    async readProtectionDefinitions(tx: pg.PoolClient, input: any) {
      return owners.cases.get(input.caseId)?.readDefinitions?.(tx, input) ?? [];
    },
    async readProtected(tx: pg.PoolClient, input: any) {
      const fixture = owners.cases.get(input.caseId);
      if (!fixture?.ruleAvailable) return null;
      expect(input).toMatchObject({ familyId: fixture.familyId, personId: fixture.personId,
        plan: { id: fixture.plan?.id, contentHash: fixture.plan?.contentHash },
        release: { approvalProofRef: fixture.publication.proof.proofId } });
      const { rows: [physical] } = await tx.query('SELECT pg_current_xact_id()::text AS id');
      expect(physical.id).toBe(input.transactionId);
      await fixture.beforeRule?.(tx, input);
      const result = { state: fixture.ruleState, bindingDigest: hashPayload(input),
        policy: { key: 'TEST_ONLY_T007_REVIEW_RULE', version: '1', contentHash: hashPayload('TEST_ONLY_T007_REVIEW_RULE:1') },
        criteriaDigest: hashPayload(input.criteria), release: input.release,
        action: input.request.requestedNextAction,
        actionSupport: ({ CONTINUE: 'UNCHANGED_PLAN', ADJUST_PLAN: 'MATERIAL_PLAN_ADJUSTMENT',
          REASSESS: 'MATERIAL_FORMULATION_CHANGE' } as const)[input.request.requestedNextAction as NextAction],
        evidenceRefs: input.request.sourceRefs.length ? input.request.sourceRefs : [input.snapshot.goal.baselineRefs[0]],
        outcomeCandidate: 'UNKNOWN', benefits: [], adverseObservations: [], protectiveConditionObservations: [],
        uncertainty: ['TEST_ONLY:真实生活效果仍未知'], validUntil: fixture.ruleExpiry };
      return fixture.transformRule ? fixture.transformRule(result, input) : result;
    },
  };
  return { ...routes, registerCaregiverActionPlanRoutes: (app: FastifyInstance, pool: pg.Pool, secret: string) =>
    routes.registerCaregiverActionPlanRoutes(app, pool, secret, facts, owners.planLedger ?? publications.ledger, owners.omitRuleComposition ? undefined : rules) };
});

type HttpRequest = { method?: string; url: string; headers?: Record<string, string>; payload?: unknown; raw?: string };
type HttpResponse = { statusCode: number; body: string; headers: Record<string, string>; json(): any };
export type ActiveFixture = { manager: LoginResult; signInCode: string; familyId: string; caseId: string; childId: string;
  correctAssessment: (status?: 200 | 409) => Promise<unknown>; assertion?: { type: string; id: string };
  messageId: string; consentId?: string; plan: any; authority: FixtureAuthority; release: any; interventionCode: string };

// T007/RC1–RC4; TC-AS01–TC-AS06. All family-user requests cross TCP; admin
// writes create isolated professional/Compliance test assets, never Case phases.
export function registerCaregiverReviewCompleteFixture(beforePlanCommand?: (
  command: HttpRequest, context: Pick<ActiveFixture, 'manager' | 'caseId' | 'familyId' | 'messageId'>,
  publication: ProtectedPublication,
) => Promise<void>, planLedger?: ProtectedInterventionUseLedger) {
  let app: FastifyInstance;
  let api: FastifyInstance;
  let base: string;
  let admin: pg.Pool;
  let pool: pg.Pool;
  let migrator: pg.Client;
  const policyIds: string[] = [];

  async function request(input: HttpRequest): Promise<HttpResponse> {
    const response = await fetch(base + input.url, { method: input.method ?? 'GET',
      headers: { ...(input.payload !== undefined || input.raw !== undefined ? { 'content-type': 'application/json' } : {}), ...input.headers },
      body: input.raw ?? (input.payload === undefined ? undefined : JSON.stringify(input.payload)),
      signal: AbortSignal.timeout(20_000) });
    const body = await response.text();
    return { statusCode: response.status, body, headers: Object.fromEntries(response.headers), json: () => JSON.parse(body) };
  }

  beforeAll(async () => {
    owners.planLedger = planLedger;
    app = await buildIntakeFixtureApp();
    base = await app.listen({ host: '127.0.0.1', port: 0 });
    api = { inject: request } as unknown as FastifyInstance;
    admin = createAdminPool();
    pool = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
    migrator = new pg.Client({ connectionString: process.env['MIGRATION_DATABASE_URL'], connectionTimeoutMillis: 5_000 });
    await migrator.connect();
    await migrator.query("SET lock_timeout = '210s'");
    for (const feature of ['DIGITAL_USE_ASSESSMENT_RUNTIME', 'DIGITAL_USE_FAMILY_ALLIANCE_RUNTIME']) {
      // Match the Digital Use integration suites' lock keys and order. Closing
      // this dedicated connection releases both leases after owned-row cleanup.
      await migrator.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [`test:compliance-policy:${feature}:v1`]);
      const { rows: [current] } = await migrator.query<{ compatible: boolean; policy_version: number }>(`
        SELECT policy_version, (effective_from <= now()
          AND anthropomorphic_applicability = 'NOT_APPLICABLE'
          AND minor_access_rule = 'BASELINE' AND ai_disclosure_rule = 'BASELINE'
          AND generated_content_label_rule = 'BASELINE' AND usage_reminder_rule = 'BASELINE') AS compatible
        FROM compliance_feature_policies
        WHERE feature_code=$1 AND feature_contract_revision='v1' AND effective_until IS NULL`, [feature]);
      if (current) {
        if (!current.compatible) {
          throw new Error(`T007 fixture requires an effective baseline Compliance policy for ${feature} v1 (existing version ${current.policy_version})`);
        }
        continue;
      }
      const { rows: [published] } = await migrator.query(`SELECT app.publish_compliance_feature_policy($1,'v1',NULL,
        (SELECT coalesce(max(policy_version),0)+1 FROM compliance_feature_policies WHERE feature_code=$1 AND feature_contract_revision='v1'),
        'NOT_APPLICABLE','BASELINE','BASELINE','BASELINE','BASELINE','TEST_ONLY T007 Complete TCP fixture',
        'evidence://test-only/t007-complete',now(),'fixture:t007-complete') AS id`, [feature]);
      policyIds.push(published.id);
    }
  }, 450_000); // Includes two bounded waits for other suites' policy leases.
  afterAll(async () => {
    try {
      if (policyIds.length > 0) {
        await admin.query('DELETE FROM compliance_feature_policies WHERE id=ANY($1::uuid[])', [policyIds]);
      }
    } finally {
      owners.planLedger = undefined;
      owners.cases.clear(); owners.releases.length = 0; publications.clear();
      await Promise.all([app?.close(), pool?.end(), admin?.end(), migrator?.end()]);
    }
  });

  async function publishFixtureRelease(expiringApproval = false, immediateReviewFixture = false) {
    const reviewer = await login(api, `t007-complete-reviewer-${randomUUID()}`);
    await admin.query("INSERT INTO staff_assignments(account_id,person_id,capability,scope_type,granted_by_account_id) VALUES($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1)", [reviewer.accountId, reviewer.personId]);
    const semantic = interventionSemantic({ formulation_dependencies: [], supporting_evidence_requirements: [],
      applicable_conditions: [], exclusion_or_contraindication_conditions: [],
      ...(immediateReviewFixture ? { review_window_and_criteria: {
        min_days: 0, max_days: 14, criteria: ['TEST_ONLY_REVIEW_CRITERION'],
      } } : {}),
      age_and_development_scope: { min_age_years: null, max_age_years: null, development_stages: [] },
      participation_and_consent_requirements: { required_participation_refs: [], required_consent_purposes: [] } });
    const definition = await createInterventionDefinitionCandidate(pool, { actor: reviewer, sceneId: 'DIGITAL_USE',
      interventionCode: `TEST_T007_RC_${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`, semantic,
      approvalScope: 'DIGITAL_USE', idempotencyKey: randomUUID() }, TEST_ONLY_QUALIFICATION_PROVIDER);
    const { rows: [current] } = await admin.query(`INSERT INTO intervention_definitions
      SELECT (jsonb_populate_record(NULL::intervention_definitions,to_jsonb(candidate) || jsonb_build_object(
        'id',uuidv7(),'intervention_code',candidate.intervention_code || '_CURRENT','definition_state','CURRENT'))).*
      FROM intervention_definitions candidate WHERE candidate.id=$1 RETURNING id,intervention_code`, [definition.id]);
    const release = { definitionId: current.id, definitionVersion: definition.version, contentHash: definition.contentHash };
    const approvalExpiry = expiringApproval
      ? (await admin.query("SELECT to_char((clock_timestamp()+interval '20 seconds') AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS at")).rows[0].at
      : null;
    const publication = await publishProtectedIntervention({ admin, pool, login: label => login(api, label) }, {
      definition: release, semantic, stages: ['ASSESSMENT', 'GOALS', 'PLANNING', 'EXECUTION', 'REVIEW'],
      ...(approvalExpiry === null ? {} : { approval: { effectiveTo: approvalExpiry } }) });
    owners.releases.push({ ...release, scenePackageVersion: 'v1' });
    if (!planLedger) publications.add(publication);
    return { release, publication, interventionCode: current.intervention_code };
  }
  let ordinaryPublication: ReturnType<typeof publishFixtureRelease> | undefined;

  async function activeFixture(withGoalHistory = false, isolatedPublication = false,
    initialDeadline?: 'APPROVAL' | 'PROTECTION', withGoalConsent = false, immediateReviewFixture = false,
    scenario?: 'linked' | 'unrelated' | { guardian: boolean; conditions: string[]; assessment?: 'linked' | 'unrelated' }, stopAfterPropose = false): Promise<ActiveFixture> {
    const protection = typeof scenario === 'object' ? scenario : undefined;
    const assessment = typeof scenario === 'string' ? scenario : protection?.assessment;
    const signInCode = `t007-complete-${randomUUID()}`;
    const manager = await login(api, signInCode);
    const family = await createFamily(api, manager.token, signInCode);
    expect(family.statusCode, family.body).toBe(201);
    const familyId = family.json().id;
    const child = await createMember(api, manager.token, familyId, signInCode, { ageBand: 'MINOR_14_17', ageBandSource: 'OTHER_MEMBER_RELAY' });
    expect(child.statusCode, child.body).toBe(201);
    const childId = child.json().personId;
    if (protection?.guardian) {
      // Pre-existing isolated relation before a Case, Goal or Review exists.
      const relation = await admin.query('UPDATE person_compliance_profiles SET guardian_person_id=$1 WHERE person_id=$2 AND guardian_person_id IS NULL',
        [manager.personId, childId]);
      expect(relation.rowCount).toBe(1);
    }
    const created = await createCase(api, manager.token, signInCode);
    expect(created.statusCode, created.body).toBe(201);
    const caseId = created.json().id;
    const message = await request({ method: 'POST', url: `/api/v1/cases/${caseId}/messages`, headers: commandHeaders(manager.token),
      payload: { content: '孩子拒绝签合约，我愿意改变本人的晚间回应方式。' } });
    expect(message.statusCode, message.body).toBe(201);
    const start = await request({ method: 'POST', url: `/api/v1/cases/${caseId}/assessments`, headers: commandHeaders(manager.token),
      payload: { expectedCaseVersion: created.json().version, targetPersonId: childId } });
    expect(start.statusCode, start.body).toBe(200);
    let scene = start.json();
    const respond = async (node: string, response: unknown) => {
      expect(scene.currentNode.nodeCode).toBe(node);
      const result = await request({ method: 'POST', url: `/api/v1/cases/${caseId}/scene/nodes/${node}/responses`, headers: commandHeaders(manager.token),
        payload: { targetPersonId: childId, expectedCaseVersion: scene.caseVersion, expectedNodeRevision: scene.currentNode.revision, response,
          ...await readIntakePublicationRef(app, manager.token, caseId, node) } });
      expect(result.statusCode, result.body).toBe(200); scene = result.json();
    };
    await respond('A1001', { devices: ['PHONE', 'COMPUTER'], purposeDurations: {
      learningResearchHomework: { state: 'KNOWN', minutesPerDay: 30, certainty: 'ESTIMATE' },
      necessaryContact: { state: 'KNOWN', minutesPerDay: 15, certainty: 'EXACT' },
      entertainmentGamingVideoSocialNonLearning: { state: 'KNOWN', minutesPerDay: 90, certainty: 'ESTIMATE' },
    }, functionalImpact: { sleep: { state: 'KNOWN', impacted: true }, studyOrNecessaryAffairs: { state: 'KNOWN', impacted: false }, realWorldActivityDisplacement: { state: 'KNOWN', impacted: false } } });
    await respond('01002', { state: 'KNOWN', selections: ['A'] });
    await respond('01003', { state: 'KNOWN', selection: 'A' });
    const current = await request({ url: `/api/v1/cases/${caseId}/problem-formulations/current`, headers: auth(manager.token) });
    expect(current.statusCode, current.body).toBe(200);
    const formulation = current.json().current;
    const confirmed = await request({ method: 'POST', url: `/api/v1/cases/${caseId}/problem-formulations/${formulation.version}/confirm`,
      headers: { ...commandHeaders(manager.token), 'if-match': `"case-v${scene.caseVersion}"` }, payload: {} });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    scene = (await request({ url: `/api/v1/cases/${caseId}/scene`, headers: auth(manager.token) })).json();
    await respond('A2003', { expectedDuration: { state: 'KNOWN', minutesPerDay: 90, certainty: 'ESTIMATE' }, reason: { state: 'KNOWN', text: '保持睡眠和必要联系。' },
      priorMethods: { state: 'UNKNOWN' }, observedEffect: { state: 'UNKNOWN' }, difficulties: { state: 'KNOWN', text: '晚间过渡困难。' } });
    await respond('A2004', { decision: 'YES' });
    await respond('A2005', { decision: 'WILLING' });
    await respond('A2007', { timeline: { reviewDate: '2026-12-20', cadence: 'weekly' } });
    await respond('A2010', { action: 'GENERATE_SUMMARY' });
    async function submitAssessment(answer: 'YES' | 'NO', status = 200) {
      const currentScene = await request({ url: `/api/v1/cases/${caseId}/scene`, headers: auth(manager.token) });
      expect(currentScene.statusCode).toBe(200);
      const { nodes, caseVersion } = currentScene.json();
      const node = nodes.find((item: { nodeCode: string }) => item.nodeCode === 'A3000');
      const result = await request({ method: 'POST', url: `/api/v1/cases/${caseId}/scene/nodes/A3000/responses`,
        headers: commandHeaders(manager.token), payload: { targetPersonId: childId, expectedCaseVersion: caseVersion,
          expectedNodeRevision: node?.revision ?? 0, expectedScenePackageVersion: 'v1',
          response: { kind: 'SELF_ASSESSMENT', answers: { emotionAttention: answer, negotiatedAgreement: answer,
            trustsAgreement: answer, familyCoordination: answer, parentEmotionFluctuation: answer, keepsPromises: answer } } } });
      expect(result.statusCode, result.body).toBe(status);
      return result.json();
    }
    let assertion;
    if (assessment) {
      scene = await submitAssessment('YES');
      assertion = scene.nodes.find((node: { nodeCode: string }) => node.nodeCode === 'A3000')
        .outputRefs.find((ref: { type: string }) => ref.type === 'ASSERTION');
      expect(assertion).toBeDefined();
    }
    let consentId: string | undefined;
    if (withGoalConsent) {
      const consentRequest = await createConsentRequest(api, manager.token, signInCode);
      expect(consentRequest.statusCode, consentRequest.body).toBe(201);
      const granted = await grantConsent(api, manager.token, signInCode, consentRequest.json().requestId);
      expect(granted.statusCode, granted.body).toBe(201);
      consentId = granted.json().id;
    }
    const originalProtection=protection?.conditions ?? ['保护必要学习和家庭联系。'];
    // These test-only scenarios do not implement digital-use intervention criteria. Preserve the
    // exact review condition-index matrix, declaring only the fixture caregiver's own actions.
    const actualTarget=protection?'本人改为先平静听孩子，再记录测试中约定的两项观察，不改变其作息、学习联系或原家庭安排。':'改变本人的晚间回应并保护必要联系。';
    const clarification={
      statementVersion:'PERSONAL_GOAL_V2',intent:'OBSERVABLE_CHANGE',observableChange:actualTarget,reduction:'NO',
      protections:{
        sleep:{kind:'NOT_APPLICABLE',reason:'本合成场景只观察日常回应，不改变原作息或睡眠安排。'},
        necessaryLearningOrContact:protection?
          {kind:'NOT_APPLICABLE',reason:'此场景只验证两项既有合成观察，原学习与联系安排保持不变。'}:
          {kind:'PROVIDED',index:0,condition:'保护必要学习和家庭联系。',caregiverAction:'本人保留必要的学习及联系渠道。',observation:'记录必要学习和联系是否仍可用。'},
        familyConflict:{kind:'NOT_APPLICABLE',reason:'本人只记录自己的独立回应，不要求孩子执行新规则或加入新协商。'}
      }
    } as const;
    const observation = await recordGoalFixtureObservation(api, {
      token: manager.token, caseId, caseVersion: scene.caseVersion, formulationId: formulation.id, formulationVersion: formulation.version,
    });
    const goalPayload = withGoalFixtureObservation({ operation: 'SAVE', clarification, problemFormulationId: formulation.id, problemFormulationVersion: formulation.version,
        baselineRefs: [{ type: 'DIALOGUE_MESSAGE' as const, id: message.json().id }], targetDescription: actualTarget,
        observationMethod: '记录睡眠、冲突和本人回应。', observationWindow: '14天', protectiveConditions: originalProtection,
        parentActions: ['本人使用一次平静提示。'], reviewPoint: '约定日期复盘。', dependencyRefs: [...formulation.dependencyRefs,
          ...(assessment === 'linked' ? [{ type: 'EVIDENCE', evidence: assertion }] : []), ...(consentId ? [{ type: 'CONSENT', id: consentId, version: 1 }] : [])],
        participantResponsibilities: [] }, observation);
    let saved = await request({ method: 'POST', url: `/api/v1/cases/${caseId}/goals`, headers: { ...commandHeaders(manager.token), 'if-match': `"case-v${scene.caseVersion}"` }, payload: withGoalHistory ? { ...goalPayload, clarification: { ...goalPayload.clarification, adoption: 'DRAFT' } } : goalPayload });
    expect(saved.statusCode, saved.body).toBe(201);
    if (withGoalHistory) {
      saved = await request({ method: 'POST', url: `/api/v1/cases/${caseId}/goals`, headers: { ...commandHeaders(manager.token), 'if-match': `"case-v${saved.json().caseVersion}"` },
        payload: { ...goalPayload, targetDescription: '本人修订后再确认的目标；保留先前未确认版本。',clarification:{...goalPayload.clarification,observableChange:'本人修订后再确认的目标；保留先前未确认版本。'} } });
      expect(saved.statusCode, saved.body).toBe(201); expect(saved.json().goalVersion).toBe(2);
    }
    const goal = { id: saved.json().goalId, version: saved.json().goalVersion };
    const goalConfirmed = await request({ method: 'POST', url: `/api/v1/cases/${caseId}/goals`, headers: { ...commandHeaders(manager.token), 'if-match': `"case-v${saved.json().caseVersion}"` },
      payload: { operation: 'CONFIRM', goalId: goal.id, goalVersion: goal.version } });
    expect(goalConfirmed.statusCode, goalConfirmed.body).toBe(200);
    const { release, publication, interventionCode } = isolatedPublication || initialDeadline === 'APPROVAL' || immediateReviewFixture
      ? await publishFixtureRelease(initialDeadline === 'APPROVAL', immediateReviewFixture) : await (ordinaryPublication ??= publishFixtureRelease());
    const protectiveExpiry = initialDeadline === 'PROTECTION'
      ? (await admin.query("SELECT to_char((clock_timestamp()+interval '20 seconds') AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS at")).rows[0].at
      : null;
    const authority: FixtureAuthority = { familyId, personId: manager.personId, publication,
      ruleAvailable: true, ruleState: 'PASS', protectiveState: 'PASS', ruleExpiry: null,
      protectiveAvailable: true, protectiveExpiry, isolatedExecutionAuthority: true };
    owners.cases.set(caseId, authority);
    const h = () => ({ ...commandHeaders(manager.token), 'if-match': `"case-v${goalConfirmed.json().caseVersion}"` });
    const sendPlanCommand = async (command: HttpRequest) => {
      await beforePlanCommand?.(command, { manager, caseId, familyId, messageId:message.json().id }, publication);
      return request(command);
    };
    const selected = await sendPlanCommand({ method: 'POST', url: `/api/v1/cases/${caseId}/interventions/${interventionCode}/select`, headers: h(), payload: { release, goal } });
    expect(selected.statusCode, selected.body).toBe(201);
    const proposed = await sendPlanCommand({ method: 'POST', url: `/api/v1/cases/${caseId}/plans/propose`, headers: h(), payload: {
      interventionInstanceId: selected.json().interventionInstanceId, goal, caregiverExecution: { triggerOrCadence: '每晚本人回应前', burden: '一分钟', barrierPlan: '困难时先留记录' },
      reviewAt: new Date(Date.now() + 8 * 86400000).toISOString() } });
    expect(proposed.statusCode, proposed.body).toBe(201);
    if (stopAfterPropose) {
      authority.plan = { id: proposed.json().id, contentHash: proposed.json().contentHash };
      return { correctAssessment: status => submitAssessment('NO', status), assertion, manager, signInCode, familyId, caseId, childId,
        messageId: message.json().id, plan: proposed.json(), ...(consentId ? { consentId } : {}), authority, release, interventionCode };
    }
    const exact = { version: proposed.json().version, contentHash: proposed.json().contentHash };
    const feasible = await sendPlanCommand({ method: 'POST', url: `/api/v1/plans/${proposed.json().id}/feasibility`, headers: h(), payload: { ...exact, answer: 'CAN_EXECUTE' } });
    expect(feasible.statusCode, feasible.body).toBe(200); expect(feasible.json().outcome).toBe('READY_TO_CONFIRM');
    const activated = await sendPlanCommand({ method: 'POST', url: `/api/v1/plans/${proposed.json().id}/confirm`, headers: h(), payload: { ...exact, decision: 'CONFIRM' } });
    expect(activated.statusCode, activated.body).toBe(200); expect(activated.json().status).toBe('ACTIVE');
    authority.plan = { id: activated.json().id, contentHash: activated.json().contentHash };
    return { correctAssessment: status => submitAssessment('NO', status), assertion, manager, signInCode, familyId, caseId, childId, messageId: message.json().id,
      plan: activated.json(), ...(consentId ? { consentId } : {}), authority, release, interventionCode };
  }

  const headers = (f: ActiveFixture, version = f.plan.caseVersion) => ({ ...commandHeaders(f.manager.token), 'if-match': `"case-v${version}"` });
  const mutate = (f: ActiveFixture, payload: unknown, h: Record<string, string>) => request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/reviews`, headers: h, payload });
  const history = (f: ActiveFixture, full = false) => request({ url: `/api/v1/cases/${f.caseId}/reviews?planVersionId=${f.plan.id}${full ? '&view=FULL_HISTORY' : ''}`, headers: auth(f.manager.token) });
  async function open(f: ActiveFixture, version = f.plan.caseVersion) {
    const h = headers(f, version);
    const payload = { operation: 'OPEN', planVersionId: f.plan.id };
    const result = await mutate(f, payload, h);
    expect(result.statusCode, result.body).toBe(200);
    return { review: result.json(), headers: h, payload };
  }
  function completeBody(f: ActiveFixture, review: any, action: NextAction) {
    return { operation: 'COMPLETE', planVersionId: f.plan.id, review: { id: review.id, version: review.version },
      requestedNextAction: action, rationale: '本人看过原版本并确认本次测试支持的下一步；生活结果仍未知。',
      sourceRefs: [{ type: 'DIALOGUE_MESSAGE', id: f.messageId }],
      ...(action === 'CONTINUE' ? { nextReview: { dueAt: new Date(Date.now() + 8 * 86400000).toISOString(), timezone: 'Asia/Shanghai' } } : {}) };
  }
  async function effects(f: Pick<ActiveFixture, 'manager' | 'caseId' | 'familyId'>) {
    return (await admin.query(`SELECT
      (SELECT to_jsonb(c) FROM cases c WHERE c.id=$1) AS kase,
      (SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.review_id,r.version),'[]') FROM reviews r WHERE r.case_id=$1) AS reviews,
      (SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.id),'[]') FROM plan_versions p WHERE p.case_id=$1) AS plans,
      (SELECT coalesce(jsonb_agg(to_jsonb(i) ORDER BY i.id),'[]') FROM intervention_instances i WHERE i.case_id=$1) AS interventions,
      (SELECT coalesce(jsonb_agg(to_jsonb(g) ORDER BY g.version),'[]') FROM goals g WHERE g.case_id=$1) AS goals,
      (SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.version),'[]') FROM problem_formulations p WHERE p.case_id=$1) AS formulations,
      (SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.position,t.id),'[]') FROM tasks t WHERE t.case_id=$1) AS tasks,
      (SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.schedule_revision,s.id),'[]') FROM case_followup_schedules s WHERE s.case_id=$1) AS schedules,
      (SELECT coalesce(jsonb_agg(to_jsonb(j) ORDER BY j.id),'[]') FROM pgboss.job j JOIN case_followup_schedules s
        ON j.name='caregiver-followup' AND j.singleton_key=s.id::text||':'||s.schedule_revision::text WHERE s.case_id=$1) AS jobs,
      (SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.id),'[]') FROM business_audit_events a WHERE a.family_id=$2) AS audits,
      (SELECT coalesce(jsonb_agg(to_jsonb(k) ORDER BY k.command_type,k.idempotency_key),'[]') FROM idempotency_keys k WHERE k.actor_account_id=$3) AS receipts,
      (SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.nonce),'[]') FROM app.caregiver_case_review_proofs p WHERE p.case_id=$1) AS proofs`,
      [f.caseId, f.familyId, f.manager.accountId])).rows[0];
  }

  async function independentEffects(f: ActiveFixture) {
    return (await admin.query(`SELECT
      (SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY c.id),'[]') FROM checkins c WHERE c.case_id=$1) AS checkins,
      (SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY c.id),'[]') FROM digital_use_contract_versions c WHERE c.case_id=$1) AS contracts,
      (SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.id),'[]') FROM scene_artifacts a WHERE a.case_id=$1) AS artifacts,
      (SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id),'[]') FROM digital_use_target_items t WHERE t.case_id=$1) AS targets,
      (SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]') FROM reviews r WHERE r.case_id=$1 AND r.review_scope<>'CASE_OVERALL') AS "streamReviews",
      (SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.id),'[]') FROM assertions a WHERE a.case_id=$1) AS assertions,
      (SELECT coalesce(jsonb_agg(to_jsonb(o) ORDER BY o.id),'[]') FROM observations o WHERE o.case_id=$1) AS observations`, [f.caseId])).rows[0];
  }

  const followups = (f: ActiveFixture) => request({ url: `/api/v1/cases/${f.caseId}/followups?planVersionId=${f.plan.id}`, headers: auth(f.manager.token) });

  const draftFixture = (withGoalConsent = false) => activeFixture(false, false, undefined, withGoalConsent, false, undefined, true);
  return { activeFixture, draftFixture, request, headers, mutate, history, open, completeBody, effects, independentEffects, followups, publishFixtureRelease,
    get api() { return api; }, get admin() { return admin; }, get pool() { return pool; }, get migrator() { return migrator; },
    get base() { return base; }, set base(value: string) { base = value; } };
}

export { owners };

export const maintenanceAgeCases = ['ACTOR_SOURCE', 'SUBJECT_SOURCE', 'ACTOR_FUTURE', 'SUBJECT_FUTURE',
  'UNRELATED_FUTURE', 'SUBJECT_FUTURE_BEFORE_ENTRY'] as const;

export async function checkMaintenanceAge(
  fixture: ReturnType<typeof registerCaregiverReviewCompleteFixture>,
  scenario: typeof maintenanceAgeCases[number],
  { f, body, headers }: { f: ActiveFixture; body: unknown; headers: Record<string, string> },
) {
  const enter = () => fixture.mutate(f, body, headers);
  const read = (view: string) => fixture.request({
    url: `/api/v1/cases/${f.caseId}/reviews?view=${view}`, headers: auth(f.manager.token),
  });
  const inspect = async () => [
    await read('FULL_HISTORY'), await fixture.history(f, true),
    await read('MAINTENANCE&planVersionId=' + f.plan.id), await enter(),
  ];
  const postpone = "UPDATE person_compliance_profiles SET effective_at=clock_timestamp()+interval '1 day' WHERE person_id=$1";
  if (scenario === 'SUBJECT_FUTURE_BEFORE_ENTRY') {
    const original = await fixture.admin.query<{ effective_at: string }>(
      'SELECT effective_at::text AS effective_at FROM person_compliance_profiles WHERE person_id=$1 AND effective_at<=clock_timestamp()',
      [f.childId],
    );
    expect(original.rowCount).toBe(1);
    const effectiveAt = original.rows[0]!.effective_at;
    expect((await fixture.admin.query(postpone, [f.childId])).rowCount).toBe(1);
    const before = await fixture.effects(f);
    const denied = await enter();
    expect(denied.statusCode).toBe(404);
    expect(denied.json().retainedPractices).toBeUndefined();
    expect(await fixture.effects(f)).toEqual(before);
    expect(before.reviews).toHaveLength(1);
    const initialReview = before.reviews[0]!;
    expect(initialReview.version).toBe(1);
    expect(initialReview.completed_at).toBeNull();
    const restored = await fixture.admin.query<{ effective_at: string }>(
      'UPDATE person_compliance_profiles SET effective_at=$2 WHERE person_id=$1 RETURNING effective_at::text AS effective_at',
      [f.childId, effectiveAt],
    );
    expect(restored.rowCount).toBe(1);
    expect(restored.rows[0]!.effective_at).toBe(effectiveAt);
    const receipt = await enter();
    expect(receipt.statusCode, receipt.body).toBe(200);
    const completed = receipt.json();
    const after = await fixture.effects(f);
    expect(after.kase.version).toBe(before.kase.version + 1);
    expect(after.kase.phase).toBe('MAINTENANCE');
    expect(completed.caseVersion).toBe(after.kase.version);
    expect(completed.planVersionId).toBe(f.plan.id);
    expect(completed.review.version).toBe(2);
    expect(initialReview.review_id).toBe(completed.review.id);
    expect(after.reviews).toEqual([
      expect.objectContaining({ review_id: initialReview.review_id, version: 1 }),
      expect.objectContaining({
        review_id: initialReview.review_id, version: 2, next_action: 'MAINTENANCE',
      }),
    ]);
    const completedV1 = after.reviews[0]!;
    const completedV2 = after.reviews[1]!;
    for (const review of [completedV1, completedV2]) {
      expect(review.completed_at).not.toBeNull();
      expect(Number.isFinite(new Date(review.completed_at).getTime())).toBe(true);
    }
    expect(completedV1.completed_at).toStrictEqual(completedV2.completed_at);
    expect(completedV1).toStrictEqual({ ...initialReview, completed_at: completedV1.completed_at });
    const observed = await inspect();
    expect(observed.map(r => r.statusCode)).toEqual([200, 200, 200, 200]);
    for (const reply of observed.slice(0, 2)) {
      expect(reply.json().items).toContainEqual(expect.objectContaining({
        id: completed.review.id,
        version: 2,
        nextAction: 'MAINTENANCE',
        planVersionId: f.plan.id,
      }));
    }
    expect(observed[2]!.json()).toEqual(completed);
    expect(observed[3]!.json()).toEqual(completed);
    expect(await fixture.effects(f)).toEqual(after);
    return;
  }
  const receipt = await enter();
  expect(receipt.statusCode, receipt.body).toBe(200);
  const baseline = await inspect();
  expect(baseline.map(r => r.statusCode)).toEqual([200, 200, 200, 200]);
  let personId = scenario.startsWith('ACTOR') ? f.manager.personId : f.childId;
  if (scenario === 'UNRELATED_FUTURE') {
    const member = await createMember(fixture.api, f.manager.token, f.familyId, randomUUID(),
      { ageBand: 'MINOR_14_17', ageBandSource: 'OTHER_MEMBER_RELAY' });
    expect(member.statusCode, member.body).toBe(201);
    personId = member.json().personId;
  }
  const change = scenario.endsWith('_SOURCE')
    ? "UPDATE person_compliance_profiles SET verified_source='STAFF_RECORD' WHERE person_id=$1"
    : postpone;
  expect((await fixture.admin.query(change, [personId])).rowCount).toBe(1);
  const before = await fixture.effects(f);
  const observed = await inspect();
  expect(await fixture.effects(f)).toEqual(before);
  if (scenario === 'UNRELATED_FUTURE') {
    expect(observed.map(r => r.json())).toEqual(baseline.map(r => r.json()));
  } else {
    expect(observed.map(r => r.statusCode)).toEqual([404, 404, 404, 404]);
    for (const reply of observed) expect(reply.json().retainedPractices).toBeUndefined();
  }
}
