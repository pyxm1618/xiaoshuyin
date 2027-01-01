import { recordGoalFixtureObservation, withGoalFixtureObservation } from '../support/goal-v3-observation-fixture.js';
import { buildIntakeFixtureApp, readIntakePublicationRef } from '../support/intake-publication.js';
import { updateHistoricalClosedCase } from '../setup/db.js';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { canonicalJson } from '../../packages/domain/src/idempotency.js';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import type { ReadProtectedCaregiverGoalFacts } from '../../apps/server/api/src/services/caregiver-action-plan.js';
import { createInterventionDefinitionCandidate } from '../../apps/server/api/src/services/intervention-definitions.js';
import { enterSafetyHold } from '../../apps/server/api/src/safety/enter-safety-hold.js';
import { resolveRisk } from '../../apps/server/api/src/safety/resolve-risk.js';
import { signToken } from '../../apps/server/api/src/auth/session-token.js';
import { recordObservation, recordStatement, assignConflictGroup, runSafetyPrecheck, type ApprovedPolicyIdentity } from '@xiaoshuyin/domain';
import { enqueueCaregiverFollowup } from '../../apps/server/api/src/db/caregiver-followup-queue.js';
import { withDrizzleRlsTransaction } from '../../apps/server/api/src/db/drizzle-tx.js';
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import { createAdminPool } from '../setup/db.js';
import { auth, commandHeaders, createFamily, createMember, login, type LoginResult } from '../setup/api.js';
import { createCase } from '../setup/participation.js';
import { interventionSemantic, TEST_ONLY_QUALIFICATION_PROVIDER } from '../support/intervention.js';
import {
  createPublicationRegistryLedger,
  publishProtectedIntervention,
  type ProtectedPublication,
  readIsolatedProtectedGoal,
} from '../support/protected-publication.js';

type EligibilityOwner = typeof import('../../apps/server/api/src/services/intervention-eligibility.js');
type FixtureAuthority = {
  familyId: string; personId: string; release: { definitionId: string; definitionVersion: number; contentHash: string };
  publication: ProtectedPublication | null;
  protectiveState: 'PASS' | 'BLOCK'; protectiveAvailable: boolean;
  protectiveExpiry: string | null;
  beforeProtectiveFacts?: (tx: pg.PoolClient) => Promise<void>;
  executionPlan?: { id: string; contentHash: string };
  isolatedExecutionAuthority: boolean;
  protectiveTransform?: (facts: any[]) => any[];
};
const publications = createPublicationRegistryLedger();
const owners = vi.hoisted(() => ({
  releases: [] as { scenePackageVersion: string; definitionId: string; definitionVersion: number; contentHash: string }[],
  cases: new Map<string, FixtureAuthority>(),
}));

vi.mock('@xiaoshuyin/scenes/digital-use', async (original) => {
  const scene = await original<typeof import('@xiaoshuyin/scenes/digital-use')>();
  return { ...scene, get PRODUCTION_DIGITAL_USE_INTERVENTION_INCLUSIONS() { return owners.releases; } };
});
vi.mock('../../apps/server/api/src/services/intervention-eligibility.js', async (original) => {
  const owner = await original<EligibilityOwner>();
  const wrap = (evaluate: EligibilityOwner['evaluateCurrentInterventionEligibilityInTransaction']) =>
    (
      tx: pg.PoolClient,
      input: Parameters<typeof evaluate>[1],
      adapters: Parameters<typeof evaluate>[2],
      authority: Parameters<typeof evaluate>[3],
      inclusion: Parameters<typeof evaluate>[4],
      boundary: Parameters<typeof evaluate>[5],
      protectedScope: Parameters<typeof evaluate>[6],
    ) => {
      const fixture = owners.cases.get(input.caseId);
      if (!fixture) return evaluate(tx, input, adapters, authority, inclusion, boundary, protectedScope);
      // Test-only compliance/admission owners; the acquired G1 publication
      // authority and boundary fence stay exactly as the service handed them.
      return evaluate(tx, input, { ...adapters, async evaluateCompliance() { return 'PASS' as const; },
        async resolveFactReadWindow() { return { validUntil: null }; } },
        authority, { async resolve(release) { return { status: 'INCLUDED' as const, inclusion: release }; } },
        boundary, protectedScope);
    };
  return { ...owner,
    evaluateCurrentInterventionEligibilityInTransaction: wrap(owner.evaluateCurrentInterventionEligibilityInTransaction),
    previewCurrentInterventionEligibilityInTransaction: wrap(owner.previewCurrentInterventionEligibilityInTransaction),
    prepareProtectedInterventionUseRequest: (
      tx: pg.PoolClient,
      input: Parameters<EligibilityOwner['prepareProtectedInterventionUseRequest']>[1],
      adapters: Parameters<EligibilityOwner['prepareProtectedInterventionUseRequest']>[2],
    ) => owner.prepareProtectedInterventionUseRequest(tx, input, {
      ...adapters,
    async resolveAgeDevelopment() { return { ageYears: 25, developmentStages: [], locale: 'zh-CN' }; }, async evaluateCompliance() { return 'PASS' as const; },
    }),
    verifyCaregiverCatalogReleaseSet: (
      scope: Parameters<EligibilityOwner['verifyCaregiverCatalogReleaseSet']>[0],
      decisions: Parameters<EligibilityOwner['verifyCaregiverCatalogReleaseSet']>[1],
      professionalOwner: Parameters<EligibilityOwner['verifyCaregiverCatalogReleaseSet']>[2],
    ) => owner.verifyCaregiverCatalogReleaseSet(scope, decisions, professionalOwner),
  };
});
vi.mock('../../apps/server/api/src/routes/caregiver-action-plan.js', async (original) => {
  const routes = await original<typeof import('../../apps/server/api/src/routes/caregiver-action-plan.js')>();
  const facts: ReadProtectedCaregiverGoalFacts = async (tx, input) => {
    const fixture = owners.cases.get(input.caseId);
    if (!fixture?.protectiveAvailable) return [];
    expect(input).toMatchObject({ familyId: fixture.familyId, personId: fixture.personId });
    await fixture.beforeProtectiveFacts?.(tx);
    if (!await readIsolatedProtectedGoal(tx, input, fixture.protectiveExpiry)) return null;
    const facts = input.conditions.map((condition, position) => ({ position, condition, state: fixture.protectiveState,
      revisionRef: `TEST_ONLY:T007:protection:${position}`, validUntil: fixture.protectiveExpiry }));
    return fixture.protectiveTransform ? fixture.protectiveTransform(facts) : facts;
  };
  const authorizedFacts = {
    readProtected: facts,
    async confirmIsolatedExecutionFixture(tx: pg.PoolClient, scope: {
      familyId: string; caseId: string; personId: string; planVersionId: string; planContentHash: string; transactionId: string;
    }) {
      const fixture = owners.cases.get(scope.caseId);
      if (!fixture?.isolatedExecutionAuthority || scope.familyId !== fixture.familyId || scope.personId !== fixture.personId ||
          scope.planVersionId !== fixture.executionPlan?.id || scope.planContentHash !== fixture.executionPlan.contentHash) return false;
      const { rows: [transaction] } = await tx.query<{ transaction_id: string }>('SELECT pg_current_xact_id()::text AS transaction_id');
      return transaction?.transaction_id === scope.transactionId;
    },
  };
  return { ...routes, registerCaregiverActionPlanRoutes: (app: FastifyInstance, pool: pg.Pool, secret: string) =>
    routes.registerCaregiverActionPlanRoutes(app, pool, secret, authorizedFacts, publications.ledger) };
});

type HttpResponse = { statusCode: number; body: string; headers: Record<string, string>; json(): any };
type HttpRequest = { method?: string; url: string; headers?: Record<string, string>; payload?: unknown; raw?: string };
type ActiveFixture = { manager: LoginResult; signInCode: string; familyId: string; caseId: string; childId: string;
  messageId: string; plan: any; authority: FixtureAuthority; definition: any };

describe('T007 real network caregiver execution feedback', () => {
  let app: FastifyInstance;
  let api: FastifyInstance;
  let base: string;
  let admin: pg.Pool;
  let pool: pg.Pool;
  let migrator: pg.Client;
  let networkRequests = 0;
  const policyIds: string[] = [];

  async function request(input: HttpRequest): Promise<HttpResponse> {
    networkRequests += 1;
    const response = await fetch(base + input.url, { method: input.method ?? 'GET',
      headers: { ...(input.payload !== undefined || input.raw !== undefined ? { 'content-type': 'application/json' } : {}), ...input.headers },
      body: input.raw ?? (input.payload === undefined ? undefined : JSON.stringify(input.payload)), signal: AbortSignal.timeout(20_000),
    });
    const body = await response.text();
    return { statusCode: response.status, body, headers: Object.fromEntries(response.headers), json: () => JSON.parse(body) };
  }

  beforeAll(async () => {
    app = await buildIntakeFixtureApp();
    base = await app.listen({ host: '127.0.0.1', port: 0 });
    // Shared helpers call this facade, never Fastify.inject: every family-user
    // request, including login/assessment/Goal/activation, crosses a TCP socket.
    api = { inject: request } as unknown as FastifyInstance;
    admin = createAdminPool();
    pool = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
    migrator = new pg.Client({ connectionString: process.env['MIGRATION_DATABASE_URL'] });
    await migrator.connect();
    for (const feature of ['DIGITAL_USE_ASSESSMENT_RUNTIME', 'DIGITAL_USE_FAMILY_ALLIANCE_RUNTIME']) {
      const { rows: [revision] } = await admin.query(
        'SELECT coalesce(max(policy_version),0)+1 AS revision FROM compliance_feature_policies WHERE feature_code=$1 AND feature_contract_revision=\'v1\'', [feature],
      );
      const { rows: [published] } = await migrator.query(
        `SELECT app.publish_compliance_feature_policy($1,'v1',NULL,$2,
          'NOT_APPLICABLE','BASELINE','BASELINE','BASELINE','BASELINE',
          'TEST_ONLY T007 network fixture','evidence://test-only/t007',
          now()-interval '1 minute','fixture:t007') AS id`, [feature, revision.revision],
      );
      if (published?.id) policyIds.push(published.id);
    }
  });

  afterAll(async () => {
    if (admin) {
      await admin.query('UPDATE compliance_feature_policies SET superseded_by_policy_id=NULL WHERE superseded_by_policy_id=ANY($1::uuid[])', [policyIds]);
      await admin.query('DELETE FROM compliance_feature_policies WHERE id=ANY($1::uuid[])', [policyIds]);
    }
    await Promise.all([app?.close(), pool?.end(), admin?.end(), migrator?.end()]);
    owners.cases.clear(); owners.releases.length = 0; publications.clear();
  });

  async function publishFixtureRelease() {
    const reviewer = await login(api, `t007-reviewer-${randomUUID()}`);
    await admin.query("INSERT INTO staff_assignments(account_id,person_id,capability,scope_type,granted_by_account_id) VALUES($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1)", [reviewer.accountId, reviewer.personId]);
    const semantic = interventionSemantic({ formulation_dependencies: [], supporting_evidence_requirements: [], applicable_conditions: [], exclusion_or_contraindication_conditions: [],
      age_and_development_scope: { min_age_years: null, max_age_years: null, development_stages: [] }, participation_and_consent_requirements: { required_participation_refs: [], required_consent_purposes: [] } });
    const definition = await createInterventionDefinitionCandidate(pool, { actor: reviewer, sceneId: 'DIGITAL_USE', interventionCode: `TEST_T007_${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`,
      semantic, approvalScope: 'DIGITAL_USE', idempotencyKey: `t007-definition-${randomUUID()}` }, TEST_ONLY_QUALIFICATION_PROVIDER);
    // A real professional publication can only reference a retained CURRENT
    // definition; current application-role writes remain CANDIDATE-only.
    const currentDefinition = (await admin.query<{ id: string; intervention_code: string }>(
      `INSERT INTO intervention_definitions
       SELECT (jsonb_populate_record(NULL::intervention_definitions,
         to_jsonb(candidate) || jsonb_build_object(
           'id', uuidv7(), 'intervention_code', candidate.intervention_code || '_CURRENT',
           'definition_state', 'CURRENT'
         ))).*
       FROM intervention_definitions candidate WHERE candidate.id = $1
       RETURNING id, intervention_code`,
      [definition.id]
    )).rows[0]!;
    const release = { definitionId: currentDefinition.id, definitionVersion: definition.version, contentHash: definition.contentHash };
    const publication = await publishProtectedIntervention({ admin, pool, login: (label) => login(api, label) }, {
      definition: release, semantic, scenePackageVersion: 'v1',
    });
    owners.releases.push({ ...release, scenePackageVersion: 'v1' });
    publications.add(publication);
    return { release, publication, definition, interventionCode: currentDefinition.intervention_code };
  }

  // Ordinary cases share one real 051 publication. Each still creates its
  // own Case, Goal, Plan and Task through the same TCP entry points.
  let ordinaryPublication: ReturnType<typeof publishFixtureRelease> | undefined;

  async function activeFixture(activate = true, isolatedPublication = false): Promise<ActiveFixture> {
    const signInCode = `t007-network-${randomUUID()}`;
    const manager = await login(api, signInCode);
    const family = await createFamily(api, manager.token, signInCode);
    expect(family.statusCode, family.body).toBe(201);
    const familyId = family.json().id;
    const child = await createMember(api, manager.token, familyId, signInCode, { ageBand: 'MINOR_14_17', ageBandSource: 'OTHER_MEMBER_RELAY' });
    expect(child.statusCode, child.body).toBe(201);
    const childId = child.json().personId;
    const created = await createCase(api, manager.token, signInCode);
    expect(created.statusCode, created.body).toBe(201);
    const caseId = created.json().id;
    const message = await request({ method: 'POST', url: `/api/v1/cases/${caseId}/messages`, headers: commandHeaders(manager.token),
      payload: { content: '孩子拒绝签合约，我愿意改变本人的晚间回应方式。' } });
    expect(message.statusCode, message.body).toBe(201);
    const started = await request({ method: 'POST', url: `/api/v1/cases/${caseId}/assessments`, headers: commandHeaders(manager.token),
      payload: { expectedCaseVersion: created.json().version, targetPersonId: childId } });
    expect(started.statusCode, started.body).toBe(200);
    let scene = started.json();
    const respond = async (node: string, response: unknown) => {
      expect(scene.currentNode.nodeCode).toBe(node);
      const result = await request({ method: 'POST', url: `/api/v1/cases/${caseId}/scene/nodes/${node}/responses`, headers: commandHeaders(manager.token),
        payload: { targetPersonId: childId, expectedCaseVersion: scene.caseVersion, expectedNodeRevision: scene.currentNode.revision, response,
          ...await readIntakePublicationRef(app, manager.token, caseId, node) } });
      expect(result.statusCode, result.body).toBe(200); scene = result.json();
    };
    await respond('A1001', { devices: ['PHONE'], purposeDurations: {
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
    await respond('A2007', { timeline: { reviewDate: '2026-12-01', cadence: 'weekly' } });
    await respond('A2010', { action: 'GENERATE_SUMMARY' });
    const observation = await recordGoalFixtureObservation(api, {
      token: manager.token, caseId, caseVersion: scene.caseVersion, formulationId: formulation.id, formulationVersion: formulation.version,
    });
    const saved = await request({ method: 'POST', url: `/api/v1/cases/${caseId}/goals`, headers: { ...commandHeaders(manager.token), 'if-match': `"case-v${scene.caseVersion}"` },
      payload: withGoalFixtureObservation({ operation: 'SAVE', clarification: {"statementVersion":"PERSONAL_GOAL_V2","intent":"OBSERVABLE_CHANGE","observableChange":"改变本人的晚间回应并保护必要联系。","reduction":"NO","protections":{"sleep":{"kind":"PROVIDED","index":1,"condition":"Usual bedtime stays unchanged.","caregiverAction":"I stop my own prompt before bedtime.","observation":"Record usual bedtime."},"necessaryLearningOrContact":{"kind":"PROVIDED","index":2,"condition":"Necessary learning and family contact stay available.","caregiverAction":"I keep essential access available.","observation":"Check whether an essential contact or task was missed."},"familyConflict":{"kind":"PROVIDED","index":3,"condition":"Pause discussion when disagreement escalates.","caregiverAction":"I pause my own discussion when conflict increases.","observation":"Record whether we stopped the discussion as agreed."}}} as const, problemFormulationId: formulation.id, problemFormulationVersion: formulation.version,
        baselineRefs: [{ type: 'DIALOGUE_MESSAGE', id: message.json().id }], targetDescription: '改变本人的晚间回应并保护必要联系。',
        observationMethod: '记录睡眠、冲突和本人回应。', observationWindow: '14天', protectiveConditions: ['保护必要学习和家庭联系。', 'Usual bedtime stays unchanged.', 'Necessary learning and family contact stay available.', 'Pause discussion when disagreement escalates.'],
        parentActions: ['本人使用一次平静提示。'], reviewPoint: '约定日期复盘。', dependencyRefs: formulation.dependencyRefs, participantResponsibilities: [] }, observation) });
    expect(saved.statusCode, saved.body).toBe(201);
    const goal = { id: saved.json().goalId, version: saved.json().goalVersion };
    const goalConfirmed = await request({ method: 'POST', url: `/api/v1/cases/${caseId}/goals`, headers: { ...commandHeaders(manager.token), 'if-match': `"case-v${saved.json().caseVersion}"` },
      payload: { operation: 'CONFIRM', goalId: goal.id, goalVersion: goal.version } });
    expect(goalConfirmed.statusCode, goalConfirmed.body).toBe(200);

    const { release, publication, definition, interventionCode } = isolatedPublication
      ? await publishFixtureRelease()
      : await (ordinaryPublication ??= publishFixtureRelease());
    const authority: FixtureAuthority = { familyId, personId: manager.personId, release, publication,
      protectiveState: 'PASS', protectiveAvailable: true, protectiveExpiry: null, isolatedExecutionAuthority: true };
    owners.cases.set(caseId, authority);
    const headers = () => ({ ...commandHeaders(manager.token), 'if-match': `"case-v${goalConfirmed.json().caseVersion}"` });
    const selected = await request({ method: 'POST', url: `/api/v1/cases/${caseId}/interventions/${interventionCode}/select`, headers: headers(), payload: { release, goal } });
    expect(selected.statusCode, selected.body).toBe(201);
    const proposed = await request({ method: 'POST', url: `/api/v1/cases/${caseId}/plans/propose`, headers: headers(), payload: {
      interventionInstanceId: selected.json().interventionInstanceId, goal, caregiverExecution: { triggerOrCadence: '每晚本人回应前', burden: '一分钟', barrierPlan: '困难时先留记录' },
      reviewAt: new Date(Date.now() + 8 * 86400000).toISOString(),
    } });
    expect(proposed.statusCode, proposed.body).toBe(201);
    if (!activate) {
      return { manager, signInCode, familyId, caseId, childId, messageId: message.json().id,
        plan: { ...proposed.json(), caseVersion: goalConfirmed.json().caseVersion }, authority, definition };
    }
    const exact = { version: proposed.json().version, contentHash: proposed.json().contentHash };
    const feasible = await request({ method: 'POST', url: `/api/v1/plans/${proposed.json().id}/feasibility`, headers: headers(), payload: { ...exact, answer: 'CAN_EXECUTE' } });
    expect(feasible.statusCode, feasible.body).toBe(200); expect(feasible.json().outcome).toBe('READY_TO_CONFIRM');
    const activated = await request({ method: 'POST', url: `/api/v1/plans/${proposed.json().id}/confirm`, headers: headers(), payload: { ...exact, decision: 'CONFIRM' } });
    expect(activated.statusCode, activated.body).toBe(200); expect(activated.json().status).toBe('ACTIVE');
    authority.executionPlan = { id: activated.json().id, contentHash: activated.json().contentHash };
    return { manager, signInCode, familyId, caseId, childId, messageId: message.json().id, plan: activated.json(), authority, definition };
  }

  function report(f: ActiveFixture, extra: Record<string, unknown> = {}) {
    return { clientSubmissionId: randomUUID(), planVersionId: f.plan.id, executionState: 'UNKNOWN', barriers: [], observedChanges: [], newConcerns: [], sourceRefs: [], ...extra };
  }
  function headers(f: ActiveFixture) { return { ...commandHeaders(f.manager.token), 'if-match': `"case-v${f.plan.caseVersion}"` }; }
  const tasks = (f: ActiveFixture) => request({ url: `/api/v1/cases/${f.caseId}/tasks?planVersionId=${f.plan.id}`, headers: auth(f.manager.token) });
  const followups = (f: ActiveFixture) => request({ url: `/api/v1/cases/${f.caseId}/followups?planVersionId=${f.plan.id}`, headers: auth(f.manager.token) });
  const submit = (f: ActiveFixture, payload: unknown, requestHeaders = headers(f)) => request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/checkins`, headers: requestHeaders, payload });

  // T007/OR1 / RO01: consume #345's real ordinary HTTP activation fixture,
  // never seed an EXECUTION phase or duplicate the feedback implementation.
  it('RO01 opens an exact confirmed and materialized Plan without feedback over TCP', async () => {
    const f = await activeFixture();
    const before = await executionSnapshot(f);
    const h = headers(f);
    const body = { operation: 'OPEN', planVersionId: f.plan.id };
    const opened = await request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/reviews`, headers: h, payload: body });
    expect(opened.statusCode, opened.body).toBe(200);
    const review = opened.json();
    expect(review).toMatchObject({
      version: 1, caseId: f.caseId, caseVersion: f.plan.caseVersion + 1,
      planVersionId: f.plan.id, review_scope: 'CASE_OVERALL', executionState: 'UNKNOWN',
      assessmentStatus: 'NOT_ASSESSED', nextAction: null, completionBasis: null,
      benefits: [], adverseObservations: [], protectiveConditionObservations: [], checkinRefs: [],
      goal: f.plan.goal, goalParentActions: ['本人使用一次平静提示。'],
      formulationSnapshot: { id: f.plan.goal.formulation.id, version: f.plan.goal.formulation.version },
      planSnapshot: { id: f.plan.id, version: f.plan.version, contentHash: f.plan.contentHash,
        tasks: f.plan.tasks, confirmation: f.plan.confirmation },
      executionSnapshot: { planVersionId: f.plan.id, checkins: [] },
      reviewerSource: f.manager.personId, trigger: 'MANUAL',
    });
    expect(review.uncertainty).toContain('NOT_ASSESSED');
    expect(Object.keys(review.formulationSnapshot)).toHaveLength(21);
    expect(opened.headers.etag).toBe(`"case-v${f.plan.caseVersion + 1}"`);
    const after = await executionSnapshot(f);
    expect(after.kase).toMatchObject({ phase: 'REVIEW', version: f.plan.caseVersion + 1, status: 'OPEN' });
    for (const field of ['plans','tasks','validations','checkins','contracts','assertions','observations','consents']) {
      expect(after[field], field).toEqual(before[field]);
    }
    // OPEN must add its own receipt; every pre-existing command receipt stays
    // byte-identical. The feedback helper excludes only its own command.
    expect(after.earlier_receipts.filter((row: any) => row.command_type !== 'CASE_OPEN_REVIEW')).toEqual(before.earlier_receipts);
    expect(after.earlier_receipts.filter((row: any) => row.command_type === 'CASE_OPEN_REVIEW')).toHaveLength(1);
    expect(after.schedules).toHaveLength(1);expect(after.schedules[0]).toMatchObject({status:'CANCELLED',plan_version_id:f.plan.id});
    expect(after.schedules[0].cancelled_at).not.toBeNull();
    expect(after.jobs).toHaveLength(1);expect(after.jobs[0].state).toBe('cancelled');
    await expect(withDrizzleRlsTransaction(pool,{...f.manager,familyId:f.familyId,purpose:'FAMILY_MANAGEMENT'},tx=>
      enqueueCaregiverFollowup(tx,{scheduleId:after.schedules[0].id,scheduleRevision:after.schedules[0].schedule_revision,dueAt:new Date(after.schedules[0].due_at)})))
      .rejects.toMatchObject({cause:{code:'23514',message:'CAREGIVER_FOLLOWUP_SAFETY_BLOCKED'}});
    expect(await executionSnapshot(f)).toEqual(after);
    const replay = await request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/reviews`, headers: h, payload: body });
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toEqual(review);
    const history = await request({ url: `/api/v1/cases/${f.caseId}/reviews?planVersionId=${f.plan.id}`, headers: auth(f.manager.token) });
    expect(history.statusCode, history.body).toBe(200);
    expect(history.json()).toEqual({ planVersionId: f.plan.id, items: [review] });
    expect(history.headers.etag).toBe(`"case-v${f.plan.caseVersion + 1}"`);
  });

  const openReview = (f: ActiveFixture, h = headers(f), body: unknown = { operation: 'OPEN', planVersionId: f.plan.id }) =>
    request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/reviews`, headers: h, payload: body });
  const reviewHistory = (f: ActiveFixture) => request({ url: `/api/v1/cases/${f.caseId}/reviews?planVersionId=${f.plan.id}`, headers: auth(f.manager.token) });
  async function reviewEffects(f: ActiveFixture) {
    return { execution: await executionSnapshot(f), ...((await admin.query(`SELECT
      (SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]') FROM reviews r WHERE r.case_id=$1) AS reviews,
      (SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.nonce),'[]') FROM app.caregiver_case_review_proofs p WHERE p.case_id=$1) AS proofs,
      (SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.id),'[]') FROM business_audit_events a
        WHERE a.family_id=$2 AND a.event_type='CAREGIVER_REVIEW_OPENED') AS review_audits`,[f.caseId,f.familyId])).rows[0]) };
  }

  it.each(['DUE', 'MISSING'] as const)('RO02 opens an eligible Plan with a %s Review schedule', async scheduleState => {
    const f = await activeFixture();
    const unrelated = await activeFixture();
    const unrelatedBefore = await reviewEffects(unrelated);
    if (scheduleState === 'DUE') {
      await admin.query(
        "UPDATE case_followup_schedules SET due_at=clock_timestamp()-interval '1 second' WHERE plan_version_id=$1",
        [f.plan.id],
      );
    } else {
      await admin.query('DELETE FROM case_followup_schedules WHERE plan_version_id=$1 AND case_id=$2', [f.plan.id, f.caseId]);
      await migrator.query("UPDATE plan_versions SET review_state='NEEDS_REVIEW' WHERE id=$1", [f.plan.id]);
    }
    const before = await reviewEffects(f);
    const opened = await openReview(f);
    expect(opened.statusCode, opened.body).toBe(200);
    expect(opened.json()).toMatchObject({
      trigger: scheduleState === 'DUE' ? 'DUE' : 'MANUAL',
      assessmentStatus: 'NOT_ASSESSED',
      executionState: 'UNKNOWN',
    });
    expect(opened.json().uncertainty.includes('REVIEW_SCHEDULE_MISSING')).toBe(scheduleState === 'MISSING');
    const after = await reviewEffects(f);
    for (const field of ['plans', 'validations', 'tasks', 'checkins', 'contracts']) {
      expect(after.execution[field], field).toEqual(before.execution[field]);
    }
    expect(after.execution.schedules?.[0]?.status ?? null).toBe(scheduleState === 'DUE' ? 'CANCELLED' : null);
    expect(after.execution.jobs?.[0]?.state ?? null).toBe(scheduleState === 'DUE' ? 'cancelled' : null);
    expect(await reviewEffects(unrelated)).toEqual(unrelatedBefore);
  });

  it('RO02 rejects an exact draft lacking confirmation and materialized execution', async () => {
    const f = await activeFixture(false);
    const before = await reviewEffects(f);
    expect(before.execution.kase.phase).toBe('PLANNING');
    expect(before.execution.plans[0].status).toBe('DRAFT');
    expect(before.execution.tasks).toBeNull();
    const rejected = await openReview(f);
    expect(rejected.statusCode, rejected.body).toBe(409);
    expect(rejected.json().code).toBe('CASE_NOT_CURRENT');
    expect(await reviewEffects(f)).toEqual(before);
  });

  it.each(['completed', 'mismatched-revision', 'mismatched-payload'] as const)(
    'RO07 cancels the schedule while preserving a %s job',
    async jobState => {
      const f = await activeFixture();
      const { rows: [schedule] } = await admin.query(
        'SELECT id,schedule_revision FROM case_followup_schedules WHERE plan_version_id=$1', [f.plan.id],
      );
      if (jobState === 'completed') {
        await admin.query("UPDATE pgboss.job SET state='completed',completed_on=clock_timestamp() WHERE data->>'scheduleId'=$1", [schedule.id]);
      } else if (jobState === 'mismatched-revision') {
        await admin.query(`UPDATE pgboss.job SET data=jsonb_set(data,'{scheduleRevision}',to_jsonb($2::int))
          WHERE data->>'scheduleId'=$1`, [schedule.id, schedule.schedule_revision + 1]);
      } else {
        await admin.query(`UPDATE pgboss.job SET data=data||'{"testOnlyExtra":true}'::jsonb
          WHERE data->>'scheduleId'=$1`, [schedule.id]);
      }
      const before = await executionSnapshot(f);
      const opened = await openReview(f);
      expect(opened.statusCode, opened.body).toBe(200);
      const after = await executionSnapshot(f);
      expect(after.schedules[0]).toMatchObject({ id: schedule.id, status: 'CANCELLED' });
      expect(after.jobs).toEqual(before.jobs);
      expect(after.tasks).toEqual(before.tasks);
      expect(after.plans).toEqual(before.plans);
      expect(after.validations).toEqual(before.validations);
    },
  );

  it('RO14 excludes a generic Case Review from HTTP history and preserves its unresolved reservation', async () => {
    const f = await activeFixture();
    await admin.query(`INSERT INTO reviews
      (review_id,version,family_id,case_id,review_scope,plan_version_id,plan_version,plan_content_hash,
       uncertainty,reviewer_source,opened_at)
      VALUES ($1,1,$2,$3,'CASE_OVERALL',$4,$5,$6,'[]',$7,clock_timestamp())`,
      [randomUUID(), f.familyId, f.caseId, f.plan.id, f.plan.version, f.plan.contentHash, f.manager.personId],
    );
    const before = await reviewEffects(f);
    const history = await reviewHistory(f);
    expect(history.statusCode, history.body).toBe(200);
    expect(history.json()).toEqual({ planVersionId: f.plan.id, items: [] });
    const rejected = await openReview(f);
    expect(rejected.statusCode, rejected.body).toBe(409);
    expect(rejected.json().code).toBe('REVIEW_ALREADY_OPEN');
    expect(await reviewEffects(f)).toEqual(before);
  });

  it('RO08 rejects Review after a real Safety Hold wins without changing the held state', async () => {
    const f = await activeFixture();
    await hold(f);
    const before = await reviewEffects(f);
    expect(before.execution.kase.status).toBe('SAFETY_HOLD');
    const rejected = await openReview(f);
    expect(rejected.statusCode, rejected.body).toBe(409);
    expect(rejected.json().code).toBe('SAFETY_HOLD_BLOCKED');
    expect(await reviewEffects(f)).toEqual(before);
  });

  it('RO03 opens and replays an accepted Checkin history larger than the signed envelope limit', async () => {
    const f = await activeFixture();
    const originals = [];
    for (let index = 0; index < 8; index++) {
      const saved = await submit(f, report(f, { observedChanges: [`${index}-${'记录'.repeat(25_000)}`] }));
      expect(saved.statusCode, saved.body.slice(0, 400)).toBe(201);
      originals.push(saved.json());
    }
    const execution = await tasks(f);
    expect(execution.statusCode, execution.body.slice(0, 400)).toBe(200);
    expect(Buffer.byteLength(execution.body, 'utf8')).toBeGreaterThan(1_048_576);
    expect(execution.json().checkins.map((row: { id: string }) => row.id)).toEqual(originals.map(row => row.id));

    const h = headers(f);
    const opened = await openReview(f, h);
    expect(opened.statusCode, opened.body.slice(0, 400)).toBe(200);
    const digest = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex');
    expect(digest(opened.json().executionSnapshot)).toBe(digest(execution.json()));
    expect(digest((await openReview(f, h)).json())).toBe(digest(opened.json()));
    const history = await reviewHistory(f);
    expect(history.statusCode, history.body.slice(0, 400)).toBe(200);
    expect(digest(history.json().items)).toBe(digest([opened.json()]));
  });

  it.each(['ADVANCE', 'INSERT'] as const)('RO06 rejects direct Case Review %s under a valid app Family context', async operation => {
    const f = await activeFixture(false);
    const before = await reviewEffects(f);
    expect(before.execution.kase.phase).toBe('PLANNING');
    const { sql, args } = operation === 'ADVANCE'
      ? { sql: "UPDATE cases SET phase='REVIEW',version=version+1 WHERE id=$1", args: [f.caseId] }
      : { sql: "INSERT INTO cases (family_id,created_by_person_id,status,phase,is_primary,version) VALUES ($1,$2,'OPEN','REVIEW',false,1)",
        args: [f.familyId, f.manager.personId] };
    await expect(withRlsTransaction(pool, { ...f.manager, familyId: f.familyId, purpose: 'FAMILY_MANAGEMENT' },
      client => client.query(sql, args))).rejects.toMatchObject({ code: '23514', message: 'REVIEW_REQUIRES_EXECUTION' });
    expect(await reviewEffects(f)).toEqual(before);
  });

  it.each(['CLOSED', 'LOST_CONTACT'] as const)('RO10 returns a frozen conflict for a previously executed %s Case', async status => {
    const f = await activeFixture();
    const seedState = 'UPDATE cases SET status=$2,is_primary=$3,version=version+1 WHERE id=$1';
    if (status === 'CLOSED') await updateHistoricalClosedCase(admin, seedState, [f.caseId, status, false]);
    else await admin.query(seedState, [f.caseId, status, true]);
    const before = await reviewEffects(f);
    const result = await openReview(f);
    expect(result.statusCode, result.body).toBe(409);
    expect(result.json()).toMatchObject({ code: 'CASE_NOT_CURRENT' });
    expect(await reviewEffects(f)).toEqual(before);
  });

  it('RO05 serializes two real concurrent Open requests into one Review and one Case increment', async () => {
    const f = await activeFixture();
    const results = await Promise.all([openReview(f),openReview(f)]);
    expect(results.map(r => r.statusCode).sort()).toEqual([200,409]);
    expect(results.find(r => r.statusCode===409)?.json().code).toBe('REVIEW_ALREADY_OPEN');
    const state = await reviewEffects(f);
    expect(state.reviews).toHaveLength(1); expect(state.proofs).toHaveLength(1); expect(state.proofs[0].consumed).toBe(true);
    expect(state.review_audits).toHaveLength(1);
    expect(state.execution.kase).toMatchObject({ phase:'REVIEW',version:f.plan.caseVersion+1 });
  });

  it('RO05 replays simultaneous same-key Open requests from one committed receipt', async () => {
    const f = await activeFixture();
    const h = headers(f);
    const [first, second] = await Promise.all([openReview(f, h), openReview(f, h)]);
    expect(first.statusCode, first.body).toBe(200);
    expect(second.statusCode, second.body).toBe(200);
    expect(second.json()).toEqual(first.json());
    const after = await reviewEffects(f);
    expect(after.reviews).toHaveLength(1);
    expect(after.proofs).toHaveLength(1);
    expect(after.review_audits).toHaveLength(1);
    expect(after.execution.earlier_receipts.filter((receipt: { command_type: string }) =>
      receipt.command_type === 'CASE_OPEN_REVIEW')).toHaveLength(1);
    expect(after.execution.kase.version).toBe(f.plan.caseVersion + 1);
  });

  it('RO05 distinguishes changed canonical body from duplicate Open and replays only under a fresh current session', async () => {
    const f = await activeFixture(); const h = headers(f);
    const opened = await openReview(f,h); expect(opened.statusCode,opened.body).toBe(200);
    const before = await reviewEffects(f);
    const duplicate = await openReview(f); expect(duplicate.statusCode).toBe(409); expect(duplicate.json().code).toBe('REVIEW_ALREADY_OPEN');
    // Same command key but a changed expected version is a changed canonical request.
    const changed = await openReview(f,{ ...h,'if-match':`"case-v${f.plan.caseVersion+1}"` });
    expect(changed.statusCode).toBe(409); expect(changed.json().code).toBe('IDEMPOTENCY_CONFLICT');
    const logout = await request({ method:'POST',url:'/api/v1/auth/logout',headers:auth(f.manager.token),payload:{} });
    expect(logout.statusCode,logout.body).toBe(204);
    const expired = await openReview(f,h); expect(expired.statusCode).toBe(401);
    f.manager = await login(api,f.signInCode);
    const replay = await openReview(f,{ ...h,...auth(f.manager.token) });
    expect(replay.statusCode,replay.body).toBe(200); expect(replay.json()).toEqual(opened.json());
    expect(await reviewEffects(f)).toEqual(before);
  });

  it('RO04 conceals the whole historical snapshot and replay after a required subject processing gate is lost', async () => {
    const f = await activeFixture(); const h=headers(f);
    const opened = await openReview(f,h); expect(opened.statusCode,opened.body).toBe(200);
    await admin.query("UPDATE person_compliance_profiles SET age_band='UNKNOWN',minor_mode=false WHERE person_id=$1",[f.childId]);
    const before = await reviewEffects(f);
    for (const response of [await reviewHistory(f),await openReview(f,h)]) {
      expect(response.statusCode,response.body).toBe(404);
      expect(response.json()).toEqual({ code:'CASE_NOT_FOUND',message:'Case not found' });
      expect(response.body).not.toContain(f.childId);
    }
    expect(await reviewEffects(f)).toEqual(before);
  });

  it('RO03 retains original adverse and UNKNOWN reports without inventing professional categories', async () => {
    const f = await activeFixture();
    const first=await submit(f,report(f,{ executionState:'NOT_EXECUTED',barriers:['本人未执行，负担较大。'],newConcerns:['原始不良描述。'] }));
    expect(first.statusCode,first.body).toBe(201);
    const second=await submit(f,report(f,{ observedChanges:['仍不清楚。'],sourceRefs:[{ type:'CHECKIN',id:first.json().id }] }));
    expect(second.statusCode,second.body).toBe(201);
    const originalExecution=(await tasks(f)).json();
    const opened=await openReview(f); expect(opened.statusCode,opened.body).toBe(200);
    expect(opened.json()).toMatchObject({ executionState:'UNKNOWN',benefits:[],adverseObservations:[],protectiveConditionObservations:[],nextAction:null });
    expect(opened.json().executionSnapshot).toEqual(originalExecution);
    expect(opened.json().executionSnapshot.checkins[0]).toMatchObject({id:first.json().id,executionState:'NOT_EXECUTED',barriers:['本人未执行，负担较大。'],newConcerns:['原始不良描述。']});
    expect(opened.json().sourceIndex.filter((entry:any)=>entry.ref.type==='CHECKIN')).toHaveLength(2);
    expect((await reviewHistory(f)).json().items).toEqual([opened.json()]);
  });

  it('RO04 retains expired and declined source metadata without promoting it to a fact', async () => {
    const f = await activeFixture();
    await admin.query('UPDATE person_compliance_profiles SET guardian_person_id=$1 WHERE person_id=$2', [f.manager.personId, f.childId]);
    const expired = await source(f, 'GUARDIAN_OBSERVATION');
    const declined = await source(f, 'GUARDIAN_OBSERVATION', 'DECLINED');
    await withRlsTransaction(pool, { ...f.manager, familyId: f.familyId, purpose: 'FAMILY_MANAGEMENT' }, tx =>
      assignConflictGroup(tx, { familyId: f.familyId, caseId: f.caseId, actorAccountId: f.manager.accountId,
        actorPersonId: f.manager.personId, purpose: 'FAMILY_MANAGEMENT' },
      [{ kind: 'OBSERVATION', id: expired.id }, { kind: 'OBSERVATION', id: declined.id }]));
    await admin.query("UPDATE observations SET valid_until=clock_timestamp()-interval '1 minute' WHERE id=$1", [expired.id]);
    const observed = (await admin.query('SELECT id,valid_until,conflict_group_id FROM observations WHERE id=ANY($1::uuid[])',
      [[expired.id, declined.id]])).rows;
    const recorded = await submit(f, report(f, { sourceRefs: [expired, declined].map(item => ({ type: 'OBSERVATION', id: item.id })) }));
    expect(recorded.statusCode, recorded.body).toBe(201);
    const opened = await openReview(f);
    expect(opened.statusCode, opened.body).toBe(200);
    const review = opened.json();
    for (const [sourceRow, observationValueState] of [[expired, 'UNKNOWN'], [declined, 'DECLINED']] as const) {
      const original = observed.find(row => row.id === sourceRow.id);
      expect(review.sourceIndex).toContainEqual(expect.objectContaining({
        ref: { type: 'OBSERVATION', id: sourceRow.id },
        observationValueState,
        conflictGroupId: original.conflict_group_id,
        validUntil: original.valid_until?.toISOString() ?? null,
        assertionKind: null,
      }));
    }
    expect(review.assessmentStatus).toBe('NOT_ASSESSED');
    expect((await reviewHistory(f)).json().items).toEqual([review]);
  });

  it('RO04 resolves explicit conflict pairs against all current Evidence owner peers', async () => {
    const f = await activeFixture();
    const h = headers(f);
    await admin.query('UPDATE person_compliance_profiles SET guardian_person_id=$1 WHERE person_id=$2', [f.manager.personId, f.childId]);
    const observations = [];
    for (let index = 0; index < 4; index++) observations.push(await source(f, 'GUARDIAN_OBSERVATION'));
    const refs = observations.map(item => ({ type: 'OBSERVATION' as const, id: item.id }));
    const assign = (members: typeof refs) => withRlsTransaction(pool,
      { ...f.manager, familyId: f.familyId, purpose: 'FAMILY_MANAGEMENT' }, client => assignConflictGroup(client,
        { familyId: f.familyId, caseId: f.caseId, actorAccountId: f.manager.accountId,
          actorPersonId: f.manager.personId, purpose: 'FAMILY_MANAGEMENT' },
        members.map(ref => ({ kind: ref.type, id: ref.id }))));
    await assign(refs.slice(0, 2));
    await admin.query('UPDATE problem_formulations SET conflicts=$1::jsonb WHERE id=$2 AND case_id=$3',
      [JSON.stringify([{ topic: '来源存在分歧', evidenceRefs: refs.slice(0, 2) }]), f.plan.goal.formulation.id, f.caseId]);
    await assign([refs[0]!, refs[2]!]);

    const opened = await openReview(f, h);
    expect(opened.statusCode, opened.body).toBe(200);
    expect(opened.json().formulationSnapshot.conflicts).toEqual([{ topic: '来源存在分歧', evidenceRefs: refs.slice(0, 2) }]);
    expect(opened.json().sourceIndex.map((entry: { ref: unknown }) => entry.ref)).toEqual(expect.arrayContaining(refs.slice(0, 3)));

    await assign([refs[0]!, refs[3]!]);
    const persisted = await reviewEffects(f);
    for (const denied of [await reviewHistory(f), await openReview(f, h)]) {
      expect(denied.statusCode, denied.body).toBe(404);
      expect(denied.json()).toEqual({ code: 'CASE_NOT_FOUND', message: 'Case not found' });
    }
    expect(await reviewEffects(f)).toEqual(persisted);
  });

  it('RO10 requires exact history query and rejects all Complete/authority/parser inputs with zero effects', async () => {
    const f = await activeFixture(); const before=await reviewEffects(f);
    const empty=await reviewHistory(f); expect(empty.statusCode,empty.body).toBe(200); expect(empty.json()).toEqual({ planVersionId:f.plan.id,items:[] });
    for (const extra of [{operation:'COMPLETE'},{scope:'PHONE_USE_CONTRACT'},{review_scope:'FAMILY_ALLIANCE_TARGET_LIST'},
      {phase:'REVIEW'},{status:'OPEN'},{PASS:true},{metadata:{allowed:true}},{actorPersonId:f.childId}]) {
      const rejected=await openReview(f,headers(f),{operation:'OPEN',planVersionId:f.plan.id,...extra});
      expect(rejected.statusCode,rejected.body).toBe(422); expect(rejected.json().code).toBe('VALIDATION_ERROR');
    }
    for (const query of ['',`?planVersionId=${f.plan.id}&other=1`,`?planVersionId=${f.plan.id}&planVersionId=${f.plan.id}`]) {
      const rejected=await request({url:`/api/v1/cases/${f.caseId}/reviews${query}`,headers:auth(f.manager.token)});
      expect(rejected.statusCode,rejected.body).toBe(422);
    }
    for (const raw of ['', '{',JSON.stringify({operation:'OPEN',planVersionId:f.plan.id,extra:'x'.repeat(1_048_576)})]) {
      const rejected=await request({method:'POST',url:`/api/v1/cases/${f.caseId}/reviews`,headers:headers(f),raw});
      expect(rejected.statusCode,rejected.body).toBe(422);
    }
    for (const lexical of ['"case-v0"','"case-v01"','"case-v2147483648"','"case-v1", "case-v2"']) {
      const rejected=await openReview(f,{...headers(f),'if-match':lexical});expect(rejected.statusCode,rejected.body).toBe(422);
    }
    expect(await reviewEffects(f)).toEqual(before);
  });

  it('RO06 rejects an owner-level naked EXECUTION to REVIEW transition and keeps signed history immutable', async () => {
    const f=await activeFixture(); const before=await reviewEffects(f);
    await expect(admin.query("UPDATE cases SET phase='REVIEW',version=version+1 WHERE id=$1",[f.caseId])).rejects.toMatchObject({code:'23514'});
    expect(await reviewEffects(f)).toEqual(before);
    const opened=await openReview(f); expect(opened.statusCode,opened.body).toBe(200);
    const persisted=await reviewEffects(f);
    for (const sql of ["UPDATE reviews SET uncertainty='[]' WHERE case_id=$1",'DELETE FROM reviews WHERE case_id=$1',
      "UPDATE cases SET phase='EXECUTION',version=version+1 WHERE id=$1","UPDATE cases SET phase='PLANNING',version=version+1 WHERE id=$1",
      "UPDATE cases SET phase='ASSESSMENT',version=version+1 WHERE id=$1"]) {
      await expect(admin.query(sql,[f.caseId])).rejects.toMatchObject({code:'23514'});
    }
    expect(await reviewEffects(f)).toEqual(persisted);
  });

  it.each(['reviews','cases','case_followup_schedules','business_audit_events','idempotency_keys','pgboss.job'])
    ('RO08 rolls back Review, proof, Case, schedules, jobs, audit and receipt when %s fails',async table=>{
      const f=await activeFixture();const before=await reviewEffects(f);const name=`t007_review_fault_${randomUUID().replaceAll('-','')}`;
      await admin.query(`CREATE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        RAISE EXCEPTION 'TEST_ONLY review rollback fault'; END $$`);
      const relation = table === 'pgboss.job' ? table : `public.${table}`;
      const operation = ['cases', 'case_followup_schedules', 'pgboss.job'].includes(table) ? 'UPDATE' : 'INSERT';
      await admin.query(`CREATE TRIGGER ${name} BEFORE ${operation}
        ON ${relation} FOR EACH ROW EXECUTE FUNCTION public.${name}()`);
      try {
        const failed=await openReview(f);expect(failed.statusCode,failed.body).toBe(500);expect(failed.json().code).toBe('INTERNAL_ERROR');
        expect(await reviewEffects(f)).toEqual(before);
      } finally {
        await admin.query(`DROP TRIGGER ${name} ON ${relation}`);await admin.query(`DROP FUNCTION public.${name}()`);
      }
      const retry=await openReview(f);expect(retry.statusCode,retry.body).toBe(200);
    });

  async function holdInput(f: ActiveFixture) {
    const { rows: [kase] } = await admin.query('SELECT version,status FROM cases WHERE id=$1', [f.caseId]);
    const identity: ApprovedPolicyIdentity = { policyRef: 'TEST_ONLY:T007:safety', policyVersion: '1', ruleRef: 'TEST_ONLY:T007:safety-rule', ruleVersion: '1' };
    return { accountId: f.manager.accountId, personId: f.manager.personId, caseId: f.caseId, expectedCaseVersion: kase.version,
      idempotencyKey: `t007-hold-${randomUUID()}`, trustedPolicyIdentity: identity, decision: runSafetyPrecheck({
        case: { caseId: f.caseId, status: kase.status, version: kase.version }, trustedPolicyIdentity: identity,
        approvedEvaluation: { ...identity, outcome: 'HOLD_REQUIRED', riskCategoryRef: 'TEST_ONLY:T007:execution-risk', evidenceRefs: [{ kind: 'EVIDENCE', ref: f.messageId }] },
      }) };
  }
  const hold = async (f: ActiveFixture) => enterSafetyHold(pool, await holdInput(f));

  async function executionSnapshot(f: ActiveFixture) {
    const { rows: [snapshot] } = await admin.query(`SELECT
      (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM checkins c WHERE c.case_id=$1) AS checkins,
      (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM business_audit_events a
        WHERE a.resource_id=$1 AND a.event_type='CAREGIVER_CHECKIN_RECORDED') AS audits,
      (SELECT jsonb_agg(to_jsonb(k) ORDER BY k.idempotency_key,k.id) FROM idempotency_keys k
        WHERE k.actor_account_id=$2 AND k.command_type='CASE_RECORD_EXECUTION') AS receipts,
      (SELECT jsonb_agg(to_jsonb(k) ORDER BY k.idempotency_key,k.id) FROM idempotency_keys k
        WHERE k.actor_account_id=$2 AND k.command_type<>'CASE_RECORD_EXECUTION') AS earlier_receipts,
      (SELECT to_jsonb(c) FROM cases c WHERE c.id=$1) AS kase,
      (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.version) FROM plan_versions p WHERE p.case_id=$1) AS plans,
      (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM tasks t WHERE t.case_id=$1) AS tasks,
      (SELECT jsonb_agg(to_jsonb(v) ORDER BY v.plan_version_id) FROM app.caregiver_plan_version_validation v WHERE v.case_id=$1) AS validations,
      (SELECT count(*)::int FROM assertions WHERE case_id=$1) AS assertions,
      (SELECT count(*)::int FROM observations WHERE case_id=$1) AS observations,
      (SELECT count(*)::int FROM consent_records WHERE family_id=$3) AS consents,
      to_regclass('public.outcomes') AS outcomes,
      (SELECT count(*)::int FROM digital_use_contract_versions WHERE case_id=$1) AS contracts,
      (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id) FROM case_followup_schedules s WHERE s.case_id=$1) AS schedules,
      (SELECT jsonb_agg(to_jsonb(j) ORDER BY j.id) FROM pgboss.job j JOIN case_followup_schedules s
        ON j.name='caregiver-followup' AND j.data->>'scheduleId'=s.id::text WHERE s.case_id=$1) AS jobs`,
    [f.caseId,f.manager.accountId,f.familyId]);
    return snapshot;
  }

  async function expectDenied(f: ActiveFixture, body: unknown, code: string, status = 404, h = headers(f)) {
    const before = await executionSnapshot(f);
    const denied = await submit(f, body, h);
    expect(denied.statusCode, denied.body).toBe(status);
    expect(denied.json()).toMatchObject({ code });
    if (status === 404) expect(Object.keys(denied.json()).sort()).toEqual(['code','message']);
    expect(await executionSnapshot(f)).toEqual(before);
    return denied;
  }

  async function source(f: ActiveFixture, kind: 'SELF_STATEMENT' | 'GUARDIAN_OBSERVATION' | 'GUARDIAN_RELAY', valueState: 'UNKNOWN' | 'DECLINED' = 'UNKNOWN') {
    return withRlsTransaction(pool, { ...f.manager, familyId: f.familyId, purpose: 'FAMILY_MANAGEMENT' }, tx => {
      const ctx = { familyId: f.familyId, caseId: f.caseId, actorAccountId: f.manager.accountId,
        actorPersonId: f.manager.personId, purpose: 'FAMILY_MANAGEMENT' as const };
      const draft = { subjectPersonId: kind === 'SELF_STATEMENT' ? f.manager.personId : f.childId,
        sourcePersonId: f.manager.personId, sourceKind: kind, occurredTimeState: 'UNKNOWN' as const,
        confirmationStatus: 'UNCONFIRMED' as const, content: 'TEST_ONLY 本人观察；不确认效果，也不替孩子表态。' };
      return kind !== 'GUARDIAN_OBSERVATION' ? recordStatement(tx, ctx, draft)
        : recordObservation(tx, ctx, { ...draft, observationCode: `test_only.t007.${randomUUID()}`, value: { state: valueState } });
    });
  }

  async function assertRejectedCheckinCredentials(testPart: "scope" | "expiry" | "mac-first" | "mac-second" | "mac-third" | "mac-fourth") {
    const f = await activeFixture();
    const protocol = 'xiaoshuyin.phase4.caregiver-checkin.commit.v1';
    const root = Buffer.from(process.env.CAREGIVER_DRAFT_COMMIT_KEY!, 'hex');
    const retiredKeyId = `t007-retired-${randomUUID()}`;
    const provisionEnv = { ...process.env,
      CAREGIVER_DRAFT_COMMIT_PROVISIONING_DATABASE_URL: process.env.TEST_ADMIN_DATABASE_URL!,
      CAREGIVER_DRAFT_COMMIT_KEY_ID: retiredKeyId,
      CAREGIVER_DRAFT_COMMIT_ACCEPT_UNTIL: new Date(Date.now()-1000).toISOString() };
    for (const action of ['install','retire']) execFileSync(process.execPath,
      ['db/operations/provision-caregiver-draft-commit-key.mjs',action], { env: provisionEnv, stdio:'ignore' });
    const waitKeyId = `t007-wait-${randomUUID()}`;
    execFileSync(process.execPath,['db/operations/provision-caregiver-draft-commit-key.mjs','install'],
      { env:{ ...provisionEnv,CAREGIVER_DRAFT_COMMIT_KEY_ID:waitKeyId },stdio:'ignore' });
    type Mutation = { name: string; change?: (envelope: any) => void; raw?: (payload: string) => string; domain?: string; flip?: number; keyId?: string; crossConnection?: boolean; wait?: 'key'|'release'|'protective' };
    const mutations: Mutation[] = [
      { name: 'duplicate protocol', raw: p => p.replace('{', '{"protocol":"contradiction",') },
      { name: 'duplicate report state', raw: p => p.replace('"executionState":"UNKNOWN"', '"executionState":"COMPLETED","executionState":"UNKNOWN"') },
      { name: 'duplicate canonical request', change: e => {
        e.requestCanonical = e.requestCanonical.replace('{', '{"familyId":"contradiction",');
      } },
      { name: 'numeric eligibility digest', raw: p => p.replace(/"eligibilityDigest":"[a-f0-9]{64}"/, '"eligibilityDigest":'+ '1'.repeat(64)) },
      { name: 'numeric validation digest', change: e => { e.basis.validationDigest = Number('1'.repeat(64)); e.basis.executionDigest = e.basis.validationDigest; } },
      { name: 'wrong Case', change: e => { e.caseId = randomUUID(); } },
      { name: 'wrong Plan hash', change: e => { e.planContentHash = 'f'.repeat(64); } },
      { name: 'wrong transaction', change: e => { e.transactionId = '1'; } },
      { name: 'cross connection', crossConnection: true },
      { name: 'retired key', keyId: retiredKeyId },
      { name: 'key deadline during lock wait',keyId:waitKeyId,wait:'key' },
      { name: 'release deadline during lock wait',keyId:waitKeyId,wait:'release' },
      { name: 'protective deadline during lock wait',keyId:waitKeyId,wait:'protective' },
      { name: 'expired signed window', change: e => {
        e.issuedAt = new Date(Date.now()-20000).toISOString(); e.intent.submittedAt=e.issuedAt;
        e.expiresAt = new Date(Date.now()-10000).toISOString();
      } },
      { name: 'contradictory nested report', change: e => { e.intent.report.newConcerns=['changed signed report']; } },
      { name: 'draft domain', domain: 'xiaoshuyin.phase4.caregiver-draft.commit.v1' },
      { name: 'activation domain', domain: 'xiaoshuyin.phase4.caregiver-plan.validation.v1' },
      { name: 'Professional domain', domain: 'xiaoshuyin.professional-knowledge.commit.v1' },
      ...Array.from({ length: 32 }, (_, flip) => ({ name: `MAC byte ${flip}`, flip })),
    ];
    const credentialTests = {
      scope: mutations.slice(0, 10),
      expiry: mutations.slice(10, 18),
      'mac-first': mutations.slice(18, 26),
      'mac-second': mutations.slice(26, 34),
      'mac-third': mutations.slice(34, 42),
      'mac-fourth': mutations.slice(42),
    };
    for (const mutation of credentialTests[testPart]) {
      const before = await executionSnapshot(f);
      let denial: { code: string; message: string } | undefined;
      let intercepted = false;
      let installed = false;
      f.authority.beforeProtectiveFacts = async tx => {
        if (installed) return;
        installed = true;
        const original = tx.query.bind(tx);
        tx.query = ((text: any, values: any) => {
          if (typeof text !== 'string' || !text.includes('app.commit_caregiver_checkin')) return original(text, values);
          tx.query = original as typeof tx.query;
          intercepted = true;
          const envelope = JSON.parse(values[1]); mutation.change?.(envelope);
          const deadline = new Date(Date.now()+1000).toISOString();
          if (mutation.wait) {
            envelope.expiresAt=deadline;
            if (mutation.wait==='release') envelope.releaseExpiresAt=deadline;
            if (mutation.wait==='protective') {
              envelope.protectiveExpiresAt=deadline;
              envelope.basis.protectiveProofs=envelope.basis.protectiveProofs.map((p: any)=>({ ...p,validUntil:deadline }));
            }
          }
          if (mutation.name === 'duplicate canonical request') {
            envelope.requestHash = createHash('sha256').update(envelope.requestCanonical).digest('hex');
          }
          const payload = mutation.raw?.(canonicalJson(envelope)) ?? canonicalJson(envelope);
          const domain = mutation.domain ?? protocol;
          const professional = mutation.name === 'Professional domain';
          const keyId = professional ? process.env.PROFESSIONAL_KNOWLEDGE_COMMIT_KEY_ID!
            : mutation.keyId ?? values[0];
          const key = professional ? Buffer.from(process.env.PROFESSIONAL_KNOWLEDGE_COMMIT_KEY!,'hex')
            : mutation.name === 'draft domain' ? root
            : createHmac('sha256', root).update(domain+':signing-key').digest();
          const mac = createHmac('sha256', key).update(professional
            ? keyId+':'+payload : domain+':'+keyId+':'+payload).digest();
          if (mutation.flip !== undefined) mac[mutation.flip] ^= 1;
          const executed = (async () => {
            if (mutation.wait) {
              const blocker=await admin.connect();
              try {
                await blocker.query('BEGIN');
                await blocker.query('UPDATE app.caregiver_draft_commit_keys SET accept_until=$2 WHERE key_id=$1',
                  [keyId,mutation.wait==='key'?deadline:null]);
                const { rows:[identity] }=await blocker.query('SELECT pg_backend_pid() AS pid');
                const pending = original(text, [keyId, payload, mac]).then(
                  value => ({ ok: true as const, value }),
                  error => ({ ok: false as const, error }),
                );
                // Observe actual database blocking, not a timing-only race.
                await waitForDatabaseWaiter(identity.pid);
                await delay(1200);
                await blocker.query('COMMIT');
                const outcome = await pending;
                if (!outcome.ok) throw outcome.error;
                return outcome.value;
              } finally { await blocker.query('ROLLBACK');blocker.release(); }
            }
            return mutation.crossConnection
              ? withRlsTransaction(pool,{ ...f.manager,familyId:f.familyId,purpose:'FAMILY_MANAGEMENT' },
                  other => other.query(text,[keyId,payload,mac]))
              : original(text,[keyId,payload,mac]);
          })();
          return executed.catch(error => {
            denial = { code: error.code, message: error.message }; throw error;
          });
        }) as typeof tx.query;
      };
      const result = await submit(f, report(f));
      expect(intercepted, mutation.name).toBe(true);
      expect(result.statusCode, `${mutation.name}: ${result.body}`).not.toBe(201);
      expect(denial, mutation.name).toBeDefined();
      expect(denial!.code, mutation.name).toMatch(/^(42501|P4E0[1-4])$/);
      expect(await executionSnapshot(f), mutation.name).toEqual(before);
    }
    f.authority.beforeProtectiveFacts = undefined;
    const control = await submit(f, report(f));
    expect(control.statusCode, control.body).toBe(201);
  }

  it('EF11 rejects correctly signed contradictory raw JSON, types, scope, expiry and cross-domain MACs',
    () => assertRejectedCheckinCredentials('scope'));

  it('EF11 rejects expiry during the real SQL lock wait and rejects signatures from other domains',
    () => assertRejectedCheckinCredentials('expiry'));

  it.each(['mac-first', 'mac-second', 'mac-third', 'mac-fourth'] as const)(
    'EF11 rejects each modified MAC byte over real HTTP (%s)',
    part => assertRejectedCheckinCredentials(part),
  );

  it('reads actual exact Tasks and follow-up over TCP, with absent feedback UNKNOWN', async () => {
    const f = await activeFixture();
    const result = await tasks(f);
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json()).toMatchObject({ planVersionId: f.plan.id, checkins: [], items: [expect.objectContaining({ ownerPersonId: f.manager.personId, state: 'PENDING', reviewState: 'CURRENT' })] });
    const tracking = await followups(f);
    expect(tracking.statusCode, tracking.body).toBe(200);
    expect(tracking.json()).toMatchObject({ planVersionId: f.plan.id, items: [expect.objectContaining({ status: 'SCHEDULED', cancelledAt: null, trackingMode: 'USER_INITIATED_RETURN' })] });
    const { rows: actualTasks } = await admin.query('SELECT id FROM tasks WHERE plan_version_id=$1 ORDER BY position,id', [f.plan.id]);
    expect(result.json().items.map((t: any) => t.id)).toEqual(actualTasks.map(t => t.id));
    for (const response of [result,tracking]) {
      expect(response.headers.etag).toBe(`"case-v${f.plan.caseVersion}"`);
      expect(response.headers['cache-control']).toBe('no-store');
    }
    expect(networkRequests).toBeGreaterThan(20);
  });

  it('commits the same caregiver report once and reads exact original feedback after real relogin', async () => {
    const f = await activeFixture();
    const taskId = (await tasks(f)).json().items[0].id;
    const before = await executionSnapshot(f);
    const body = report(f, { taskId, executionState: 'PARTIAL', barriers: ['  本人下班晚，没有完成全部提示。  '], observedChanges: ['睡眠没有变好，冲突更强。'], newConcerns: ['新的担忧尚未确认。'], sourceRefs: [{ type: 'DIALOGUE_MESSAGE', id: f.messageId }] });
    const key = headers(f);
    const [created, retry] = await Promise.all([submit(f, body, key), submit(f, body, key)]);
    expect(created.statusCode, created.body).toBe(201); expect(retry.statusCode, retry.body).toBe(201);
    expect(retry.json()).toEqual(created.json());
    expect(created.headers.etag).toBe(`"case-v${f.plan.caseVersion}"`);
    expect(created.headers['cache-control']).toBe('no-store');
    expect(created.json()).toMatchObject({ caseId: f.caseId, caseVersion: f.plan.caseVersion, planVersionId: f.plan.id, submittedByPersonId: f.manager.personId });
    const reopened = await login(api, f.signInCode); expect(reopened.personId).toBe(f.manager.personId); f.manager = reopened;
    const replay = await submit(f, body, { ...key, ...auth(reopened.token) });
    expect(replay.statusCode, replay.body).toBe(201); expect(replay.json()).toEqual(created.json());
    const history = await tasks(f); expect(history.statusCode, history.body).toBe(200);
    const { caseVersion: _version, ...receipt } = created.json();
    expect(history.json().checkins).toEqual([{ ...body, ...receipt }]);
    const readPlan = await request({ url: `/api/v1/plans/${f.plan.id}`, headers: auth(reopened.token) });
    expect(readPlan.statusCode, readPlan.body).toBe(200); expect(readPlan.json()).toEqual(f.plan);
    const after = await executionSnapshot(f);
    expect(after.checkins).toEqual([expect.objectContaining({
      id: receipt.id, family_id: f.familyId, case_id: f.caseId, plan_version_id: f.plan.id, task_id: taskId,
      submitted_by_person_id: f.manager.personId, client_submission_id: body.clientSubmissionId,
      source_refs: body.sourceRefs,
    })]);
    expect(after.audits).toHaveLength(1);
    expect(after.receipts).toHaveLength(1);
    expect({ ...after, checkins: before.checkins, audits: before.audits, receipts: before.receipts }).toEqual(before);
  });

  it('consumes the existing deterministic Safety command without changing original content', async () => {
    const f = await activeFixture();
    const unrelated = await activeFixture();
    const before = await executionSnapshot(f);
    const unrelatedBefore = await executionSnapshot(unrelated);
    const entered = await hold(f); expect(entered).toMatchObject({ status: 200, body: { status: 'SAFETY_HOLD' } });
    const { rows: [stopped] } = await admin.query(
      `SELECT p.status,p.review_state,p.content_hash,i.review_state AS intervention_review_state,t.state,t.review_state AS task_review_state,
        s.status AS schedule_status,j.state AS job_state
        FROM plan_versions p JOIN intervention_instances i ON i.id=p.intervention_instance_id
        JOIN tasks t ON t.plan_version_id=p.id JOIN case_followup_schedules s ON s.plan_version_id=p.id
        JOIN pgboss.job j ON j.name='caregiver-followup' AND j.data->>'scheduleId'=s.id::text WHERE p.id=$1`, [f.plan.id],
    );
    expect(stopped).toEqual({ status: 'ACTIVE', review_state: 'NEEDS_REVIEW', content_hash: f.plan.contentHash,
      intervention_review_state: 'NEEDS_REVIEW', state: 'PAUSED', task_review_state: 'NEEDS_REVIEW', schedule_status: 'CANCELLED', job_state: 'cancelled' });
    const denied = await submit(f, report(f)); expect(denied.statusCode, denied.body).toBe(409);
    expect(denied.json().code).toBe('SAFETY_HOLD_BLOCKED');
    expect(await executionSnapshot(unrelated)).toEqual(unrelatedBefore);
    const after = await executionSnapshot(f);
    expect(after.jobs).toEqual(before.jobs.map((job: Record<string, unknown>) => ({
      ...job, state: 'cancelled', completed_on: expect.any(String),
    })));
    expect(after.validations).toEqual(before.validations);
    expect(after.checkins).toEqual(before.checkins);
  });

  it('normalizes malformed and empty JSON before schema validation at the real endpoint', async () => {
    const manager = await login(api, `t007-parser-${randomUUID()}`);
    for (const raw of ['{', '']) {
      const response = await request({ method: 'POST', url: `/api/v1/cases/${randomUUID()}/checkins`, headers: { ...commandHeaders(manager.token), 'if-match': '"case-v1"' }, raw });
      expect(response.statusCode, response.body).toBe(422); expect(response.json().code).toBe('VALIDATION_ERROR');
    }
  });

  it('rejects strict bodies, normalized duplicate sources, query/header and oversized parser inputs', async () => {
    const f = await activeFixture();
    const valid = report(f);
    for (const field of Object.keys(valid)) {
      const missing = { ...valid } as Record<string, unknown>; delete missing[field];
      await expectDenied(f, missing, 'VALIDATION_ERROR', 422);
    }
    for (const extra of [{ submittedByPersonId: f.childId }, { familyId: f.familyId }, { highRisk: true }, { taskId: null },
      { barriers: ['\t\n'] }, { sourceRefs: [{ type: 'DIALOGUE_MESSAGE', id: f.messageId }, { type: 'DIALOGUE_MESSAGE', id: f.messageId.toUpperCase() }] },
      { sourceRefs: [{ type: 'ASSERTION', id: f.messageId, allowed: true }] }, { executionState: 'IMPROVED' }]) {
      await expectDenied(f, { ...valid, ...extra }, 'VALIDATION_ERROR', 422);
    }
    for (const extra of [{ 'if-match': '"case-v0"' }, { 'if-match': '"case-v2147483648"' }, { 'if-match': '"case-v01"' },
      { 'if-match': '"case-v1", "case-v2"' }, { 'idempotency-key': 'short' }]) {
      await expectDenied(f, valid, 'VALIDATION_ERROR', 422, { ...headers(f), ...extra });
    }
    for (const query of ['', `?planVersionId=${f.plan.id}&other=1`, `?planVersionId=${f.plan.id}&planVersionId=${f.plan.id}`]) {
      const response = await request({ url: `/api/v1/cases/${f.caseId}/tasks${query}`, headers: auth(f.manager.token) });
      expect(response.statusCode, response.body).toBe(422);
    }
    const oversized = await request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/checkins`, headers: headers(f),
      raw: JSON.stringify({ ...valid, barriers: ['x'.repeat(1_048_576)] }) });
    expect(oversized.statusCode, oversized.body).toBe(422); expect(oversized.json().code).toBe('VALIDATION_ERROR');
    for (const path of ['checkins']) {
      const response = await request({ url: `/api/v1/cases/${f.caseId}/${path}`, headers: auth(f.manager.token) });
      expect(response.statusCode).toBe(404);
    }
    // The frozen Open/Read route now exists and requires exact planVersionId.
    // Missing query is structural rejection, never a successful history read.
    const missingReviewQuery = await request({ url: `/api/v1/cases/${f.caseId}/reviews`, headers: auth(f.manager.token) });
    expect(missingReviewQuery.statusCode).toBe(422);
    expect(missingReviewQuery.json().code).toBe('VALIDATION_ERROR');
  });

  it('keeps reported UNKNOWN, not-executed, completion and negative text without changing any other business fact', async () => {
    const f = await activeFixture();
    const before = await executionSnapshot(f);
    const actualTask = (await tasks(f)).json().items[0].id;
    const reports = [report(f), report(f, { executionState: 'DECLINED' }), report(f, { taskId: actualTask, executionState: 'NOT_EXECUTED', barriers: ['不愿回答原因。'] }),
      report(f, { taskId: actualTask, executionState: 'COMPLETED', observedChanges: ['屏幕时间下降，但睡眠更差。'], newConcerns: ['冲突升级，尚未判断。'] })];
    const ids: string[] = [];
    for (const body of reports) {
      const created = await submit(f, body); expect(created.statusCode, created.body).toBe(201);
      expect(Object.keys(created.json()).sort()).toEqual(['caseId','caseVersion','id','planVersionId','submittedAt','submittedByPersonId']);
      ids.push(created.json().id);
    }
    const collection = (await tasks(f)).json();
    expect(collection.checkins.map((c: any) => c.id)).toEqual(ids);
    expect(collection.checkins.map(({ id: _id, caseId: _case, submittedByPersonId: _author, submittedAt: _time, ...r }: any) => r))
      .toEqual(reports.map(r => ({ taskId: null, ...r })));
    const after = await executionSnapshot(f);
    expect({ ...after, checkins: before.checkins, audits: before.audits, receipts: before.receipts }).toEqual(before);
    const exact = await request({ url: `/api/v1/plans/${f.plan.id}`, headers: auth(f.manager.token) });
    expect(exact.statusCode, exact.body).toBe(200); expect(exact.json()).toEqual(f.plan);
  });

  it('binds every idempotent report field while canonical UUID retry returns the original receipt', async () => {
    const f = await activeFixture();
    const taskId = (await tasks(f)).json().items[0].id;
    const body = report(f, { taskId, barriers: ['先','后'], sourceRefs: [{ type: 'DIALOGUE_MESSAGE', id: f.messageId }] });
    const h = headers(f);
    const created = await submit(f, body, h); expect(created.statusCode, created.body).toBe(201);
    const upper = { ...body, planVersionId: f.plan.id.toUpperCase(), taskId: taskId.toUpperCase(),
      clientSubmissionId: body.clientSubmissionId.toUpperCase(), sourceRefs: [{ type: 'DIALOGUE_MESSAGE', id: f.messageId.toUpperCase() }] };
    const retry = await submit(f, upper, h); expect(retry.statusCode, retry.body).toBe(201); expect(retry.json()).toEqual(created.json());
    for (const delta of [{ clientSubmissionId: randomUUID() }, { planVersionId: randomUUID() }, { taskId: randomUUID() },
      { executionState: 'NOT_EXECUTED' }, { barriers: ['后','先'] }, { observedChanges: ['未知'] }, { newConcerns: ['新的担忧'] }, { sourceRefs: [] }]) {
      await expectDenied(f, { ...body, ...delta }, 'IDEMPOTENCY_PAYLOAD_MISMATCH', 409, h);
    }
    await expectDenied(f, body, 'CHECKIN_SUBMISSION_CONFLICT', 409);
    await expectDenied(f, report(f), 'STALE_CASE_VERSION', 409, { ...headers(f), 'if-match': '"case-v1"' });
    const independent = await Promise.all([submit(f, report(f)), submit(f, report(f))]);
    expect(independent.map(r => r.statusCode)).toEqual([201,201]);
    expect((await tasks(f)).json().checkins).toHaveLength(3);
  });

  it('checks exact Task, Case, Family and authenticated source ownership without disclosing the failing reference', async () => {
    const f = await activeFixture(); const foreign = await activeFixture();
    const foreignTask = (await tasks(foreign)).json().items[0].id;
    for (const delta of [{ planVersionId: foreign.plan.id }, { taskId: foreignTask }, { taskId: randomUUID() },
      { sourceRefs: [{ type: 'DIALOGUE_MESSAGE', id: foreign.messageId }] },
      { sourceRefs: [{ type: 'DIALOGUE_MESSAGE', id: randomUUID() }] }, { sourceRefs: [{ type: 'CHECKIN', id: randomUUID() }] }]) {
      await expectDenied(f, report(f, delta), 'CASE_NOT_FOUND');
    }
    const denied = await tasks({ ...f, manager: foreign.manager });
    expect(denied.statusCode, denied.body).toBe(404); expect(denied.json().code).toBe('CASE_NOT_FOUND');
    const otherMember = await login(api, `t007-private-${randomUUID()}`);
    await admin.query('INSERT INTO family_members(family_id,person_id) VALUES($1,$2)', [f.familyId,otherMember.personId]);
    await admin.query("INSERT INTO person_compliance_profiles(person_id,age_band,minor_mode,verified_source) VALUES($1,'ADULT',false,'SELF_STATEMENT')", [otherMember.personId]);
    const privateMessage = await request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/messages`, headers: commandHeaders(otherMember.token),
      payload: { content: 'TEST_ONLY 其他成员的私人陈述。' } });
    expect([201, 403, 404], privateMessage.body).toContain(privateMessage.statusCode);
    // When the public producer is unavailable to this member, seed one
    // ordinary owner row so T007 must still verify actual source identity.
    const privateId = privateMessage.statusCode === 201 ? privateMessage.json().id : (await admin.query(
      `INSERT INTO dialogue_messages(family_id,case_id,actor_account_id,source_person_id,content)
       VALUES($1,$2,$3,$4,'TEST_ONLY private') RETURNING id`,
      [f.familyId, f.caseId, otherMember.accountId, otherMember.personId],
    )).rows[0].id;
    await expectDenied(f, report(f), 'CASE_NOT_FOUND', 404, { ...headers(f), ...auth(otherMember.token) });
    for (const read of [tasks, followups]) {
      const concealed = await read({ ...f, manager: otherMember });
      expect(concealed.statusCode, concealed.body).toBe(404);
      expect(concealed.json().code).toBe('CASE_NOT_FOUND');
    }
    await expectDenied(f, report(f, { sourceRefs: [{ type: 'DIALOGUE_MESSAGE', id: privateId }] }), 'CASE_NOT_FOUND');
  });

  it('preserves legitimate self, guardian observation/relay and complete Checkin chains; revoke conceals the entire exact collection', async () => {
    const f = await activeFixture();
    // Existing 14–17 subject/profile owner; this fixture does not extend UNDER_14 CASE scope.
    await admin.query('UPDATE person_compliance_profiles SET guardian_person_id=$1 WHERE person_id=$2', [f.manager.personId,f.childId]);
    const own = await source(f,'SELF_STATEMENT'); const observed = await source(f,'GUARDIAN_OBSERVATION','DECLINED'); const relayed = await source(f,'GUARDIAN_RELAY');
    const refs = [{ type: 'ASSERTION', id: own.id }, { type: 'OBSERVATION', id: observed.id }, { type: 'ASSERTION', id: relayed.id }];
    const body = report(f, { sourceRefs: refs, observedChanges: ['本人转述；孩子本人尚未确认。'] });
    const h = headers(f);
    const first = await submit(f,body,h); expect(first.statusCode, first.body).toBe(201);
    const second = await submit(f,report(f,{ sourceRefs: [{ type: 'CHECKIN', id: first.json().id }] }));
    expect(second.statusCode, second.body).toBe(201);
    expect((await tasks(f)).json().checkins.map((r: any) => r.sourceRefs)).toEqual([refs,[{ type: 'CHECKIN',id: first.json().id }]]);
    expect((await admin.query('SELECT value_state,confirmation_status FROM observations WHERE id=$1',[observed.id])).rows)
      .toEqual([{ value_state: 'DECLINED',confirmation_status: 'UNCONFIRMED' }]);
    await admin.query('UPDATE person_compliance_profiles SET guardian_person_id=NULL WHERE person_id=$1',[f.childId]);
    await expectDenied(f,body,'CASE_NOT_FOUND',404,h);
    await expectDenied(f,report(f,{ sourceRefs: [{ type: 'CHECKIN',id: second.json().id }] }),'CASE_NOT_FOUND');
    const hidden = await tasks(f); expect(hidden.statusCode, hidden.body).toBe(404); expect(hidden.json().code).toBe('CASE_NOT_FOUND');
    expect(Object.keys(hidden.json()).sort()).toEqual(['code','message']);
  });

  async function seedCheckin(f: ActiveFixture, id: string, refs: { type: string; id: string }[], offset: number) {
    await admin.query(
      `INSERT INTO checkins (id,client_submission_id,plan_version_id,case_id,family_id,
          submitted_by_person_id,execution_state,barriers,observed_changes,new_concerns,source_refs,submitted_at)
        VALUES ($1,$2,$3,$4,$5,$6,'UNKNOWN','[]','[]','[]',$7,
          timestamptz '2026-01-01T00:00:00Z'+$8::int*interval '1 millisecond')`,
      [id, randomUUID(), f.plan.id, f.caseId, f.familyId, f.manager.personId, JSON.stringify(refs), offset],
    );
  }

  const checkinRef = (id: string) => ({ type: 'CHECKIN', id });

  it('commits a legal Checkin history with shared ancestors within a bounded database statement', async () => {
    const f = await activeFixture();
    const checkinIds = Array.from({ length: 23 }, () => randomUUID());
    // More than four million paths through 23 nodes, including a valid edge
    // between reports with the same timestamp.
    for (const [index, id] of checkinIds.entries()) {
      await seedCheckin(f, id, checkinIds.slice(0, index).map(checkinRef), Math.max(0, index - 1));
    }
    let writerReached = false;
    let writerError: string | undefined;
    f.authority.beforeProtectiveFacts = async tx => {
      f.authority.beforeProtectiveFacts = undefined;
      const query = tx.query.bind(tx);
      tx.query = ((sql: string, values: unknown[]) => {
        if (typeof sql !== 'string' || !sql.includes('app.commit_caregiver_checkin')) return query(sql, values);
        tx.query = query as typeof tx.query;
        writerReached = true;
        return query("SET LOCAL statement_timeout = '3s'")
          .then(() => query(sql, values))
          .catch(error => { writerError = error.code; throw error; });
      }) as typeof tx.query;
    };
    const refs = [checkinRef(checkinIds.at(-1)!)];
    const created = await submit(f, report(f, { sourceRefs: refs }));
    expect(writerReached).toBe(true);
    expect(writerError).toBeUndefined();
    expect(created.statusCode, created.body).toBe(201);
    const stored = await admin.query('SELECT source_refs FROM checkins WHERE id=$1', [created.json().id]);
    expect(stored.rows).toEqual([{ source_refs: refs }]);
  });

  it('rejects invalid stored Checkin edges inside the trusted writer without side effects', async () => {
    const f = await activeFixture();
    const foreign = await activeFixture();
    const valid = randomUUID(), older = randomUUID(), unordered = randomUUID(), cycle = randomUUID();
    const foreignCheckin = randomUUID(), foreignEdge = randomUUID(), foreignEvidence = randomUUID(), missing = randomUUID();
    await seedCheckin(f, valid, [], 1);
    await seedCheckin(f, older, [checkinRef(valid)], 0);
    // Visit valid first. Its already-completed state must not suppress the
    // ordering check on the later edge from older.
    await seedCheckin(f, unordered, [checkinRef(valid), checkinRef(older)], 2);
    await seedCheckin(f, cycle, [checkinRef(cycle)], 0);
    await seedCheckin(foreign, foreignCheckin, [], 0);
    await seedCheckin(f, foreignEdge, [checkinRef(foreignCheckin)], 2);
    await seedCheckin(f, foreignEvidence, [{ type: 'DIALOGUE_MESSAGE', id: foreign.messageId }], 2);
    await seedCheckin(f, missing, [checkinRef(randomUUID())], 2);
    const before = await executionSnapshot(f);
    for (const [name, invalid] of Object.entries({ unordered, cycle, foreignEdge, foreignEvidence, missing })) {
      let writerDenial: string | undefined;
      f.authority.beforeProtectiveFacts = async tx => {
        f.authority.beforeProtectiveFacts = undefined;
        const query = tx.query.bind(tx);
        tx.query = ((sql: string, values: [string, string, Buffer]) => {
          if (typeof sql !== 'string' || !sql.includes('app.commit_caregiver_checkin')) return query(sql, values);
          tx.query = query as typeof tx.query;
          // Test-only signing, after the service resolves a valid source, to
          // exercise the independent database backstop with each stored graph.
          const [keyId, original] = values;
          const envelope = JSON.parse(original.replaceAll(valid, invalid));
          envelope.requestHash = createHash('sha256').update(envelope.requestCanonical).digest('hex');
          const payload = canonicalJson(envelope);
          const protocol = 'xiaoshuyin.phase4.caregiver-checkin.commit.v1';
          const key = createHmac('sha256', Buffer.from(process.env.CAREGIVER_DRAFT_COMMIT_KEY!, 'hex'))
            .update(protocol + ':signing-key').digest();
          const mac = createHmac('sha256', key).update(protocol + ':' + keyId + ':' + payload).digest();
          return query(sql, [keyId, payload, mac]).catch(error => { writerDenial = error.code; throw error; });
        }) as typeof tx.query;
      };
      const denied = await submit(f, report(f, { sourceRefs: [checkinRef(valid)] }));
      expect(writerDenial, name).toBe('P4E04');
      expect(denied.statusCode, name).toBe(404);
      expect(denied.json().code, name).toBe('CASE_NOT_FOUND');
      expect(await executionSnapshot(f), name).toEqual(before);
    }
  });

  it('keeps accessible expired/conflicting source context as history, not a current Fact or an automatic success', async () => {
    const f = await activeFixture();
    await admin.query('UPDATE person_compliance_profiles SET guardian_person_id=$1 WHERE person_id=$2',[f.manager.personId,f.childId]);
    const first = await source(f,'GUARDIAN_OBSERVATION'); const second = await source(f,'GUARDIAN_OBSERVATION','DECLINED');
    await withRlsTransaction(pool,{ ...f.manager,familyId: f.familyId,purpose: 'FAMILY_MANAGEMENT' },tx => assignConflictGroup(tx,
      { familyId: f.familyId,caseId: f.caseId,actorAccountId: f.manager.accountId,actorPersonId: f.manager.personId,purpose: 'FAMILY_MANAGEMENT' },
      [{ kind: 'OBSERVATION',id: first.id },{ kind: 'OBSERVATION',id: second.id }]));
    await admin.query("UPDATE observations SET valid_until=clock_timestamp()-interval '1 minute' WHERE id=$1",[first.id]);
    const created = await submit(f,report(f,{ sourceRefs: [{ type: 'OBSERVATION',id: first.id }],newConcerns: ['来源冲突，无法确认。'] }));
    expect(created.statusCode, created.body).toBe(201);
    const history = await tasks(f); expect(history.statusCode, history.body).toBe(200);
    expect(history.json().checkins[0]).toMatchObject({ executionState: 'UNKNOWN',newConcerns: ['来源冲突，无法确认。'],sourceRefs: [{ type: 'OBSERVATION',id: first.id }] });
    expect((await admin.query('SELECT count(*)::int AS facts FROM assertions WHERE case_id=$1 AND kind=\'FACT\'',[f.caseId])).rows[0].facts).toBe(0);
  });

  it('denies missing, duplicate, unknown, blocked, altered and expired live proof while leaving authorized history readable', async () => {
    const f = await activeFixture(true, true); const body = report(f); const h = headers(f);
    const created = await submit(f,body,h); expect(created.statusCode, created.body).toBe(201);
    const variants: ((a: FixtureAuthority) => void)[] = [
      a => { a.protectiveAvailable=false; }, a => { a.protectiveState='BLOCK'; },
      a => { a.protectiveTransform=facts => [...facts,...facts]; },
      a => { a.protectiveTransform=facts => facts.map(fact => ({ ...fact,state: 'UNKNOWN' })); },
      a => { a.protectiveTransform=facts => facts.map(fact => ({ ...fact,revisionRef: 'TEST_ONLY:changed' })); },
      a => { a.protectiveExpiry=new Date(Date.now()-1000).toISOString(); },
      a => { a.protectiveTransform=facts => facts.map(fact => ({ ...fact,validUntil: 'infinity' })); },
    ];
    for (const change of variants) {
      f.authority.protectiveAvailable=true; f.authority.protectiveState='PASS'; f.authority.protectiveExpiry=null;
      delete f.authority.protectiveTransform; change(f.authority);
      await expectDenied(f,report(f),'PLAN_EXECUTION_BASIS_UNAVAILABLE',409);
      await expectDenied(f,body,'PLAN_EXECUTION_BASIS_UNAVAILABLE',409,h);
      const old = await tasks(f); expect(old.statusCode,old.body).toBe(200);
      expect(old.json().checkins[0].id).toBe(created.json().id); expect(old.json().items[0].reviewState).toBe('NEEDS_REVIEW');
    }
    f.authority.protectiveAvailable=true; f.authority.protectiveState='PASS'; f.authority.protectiveExpiry=null; delete f.authority.protectiveTransform;
    await f.authority.publication!.revokeApproval();
    const denied = await submit(f,report(f)); expect(denied.statusCode,denied.body).toBe(409);
    expect(['ELIGIBILITY_UNVERIFIED','ELIGIBILITY_BLOCKED']).toContain(denied.json().code);
    const old = await tasks(f); expect(old.statusCode,old.body).toBe(200); expect(old.json().checkins[0].id).toBe(created.json().id);
    expect(old.json().items[0].reviewState).toBe('NEEDS_REVIEW');
  });

  it('keeps writes and replay closed when test proofs lack explicit transaction-scoped authority', async () => {
    const f = await activeFixture();
    const body = report(f);
    const h = headers(f);
    const created = await submit(f, body, h);
    expect(created.statusCode, created.body).toBe(201);

    f.authority.isolatedExecutionAuthority = false;
    await expectDenied(f, report(f), 'PLAN_EXECUTION_BASIS_UNAVAILABLE', 409);
    await expectDenied(f, body, 'PLAN_EXECUTION_BASIS_UNAVAILABLE', 409, h);
    const history = await tasks(f);
    expect(history.statusCode, history.body).toBe(200);
    expect(history.json().checkins.map((item: { id: string }) => item.id)).toEqual([created.json().id]);
    expect(history.json().items[0].reviewState).toBe('NEEDS_REVIEW');
  });

  it('EF12 serializes real logout before and after an in-flight authenticated report', async () => {
    const f=await activeFixture();
    const reached=Promise.withResolvers<number>();
    const proceed=Promise.withResolvers<void>();
    let first=true;
    f.authority.beforeProtectiveFacts=async tx => {
      if (!first) return;first=false;
      const { rows:[row] }=await tx.query('SELECT pg_backend_pid() AS pid');
      reached.resolve(row.pid);await proceed.promise;
    };
    const submitted=submit(f,report(f));
    const pid=await reached.promise;
    const revoked=request({ method:'POST',url:'/api/v1/auth/logout',headers:auth(f.manager.token) });
    try { await waitForDatabaseWaiter(pid); } finally { proceed.resolve(); }
    const [created,logout]=await Promise.all([submitted,revoked]);
    expect(created.statusCode,created.body).toBe(201);
    expect(logout.statusCode,logout.body).toBe(204);
    await expectDenied(f,report(f),'UNAUTHENTICATED',401);
    const g=await activeFixture();
    const earlier=await request({ method:'POST',url:'/api/v1/auth/logout',headers:auth(g.manager.token) });
    expect(earlier.statusCode).toBe(204);
    await expectDenied(g,report(g),'UNAUTHENTICATED',401);
  });

  it('invalidates logout, disabled/re-enabled and expired credentials, but a new authenticated session can replay its own report', async () => {
    const f = await activeFixture(); const body = report(f); const h = headers(f);
    const created = await submit(f,body,h); expect(created.statusCode,created.body).toBe(201);
    const logout = await request({ method: 'POST',url: '/api/v1/auth/logout',headers: auth(f.manager.token) });
    expect(logout.statusCode,logout.body).toBe(204);
    expect(logout.body).toBe('');
    await expectDenied(f,body,'UNAUTHENTICATED',401,h);
    f.manager=await login(api,f.signInCode);
    const replay = await submit(f,body,{ ...h,...auth(f.manager.token) }); expect(replay.statusCode,replay.body).toBe(201); expect(replay.json()).toEqual(created.json());
    const oldToken=f.manager.token;
    await admin.query("UPDATE accounts SET status='DISABLED' WHERE id=$1",[f.manager.accountId]);
    await expectDenied(f,report(f),'UNAUTHENTICATED',401);
    await admin.query("UPDATE accounts SET status='ACTIVE' WHERE id=$1",[f.manager.accountId]);
    await expectDenied(f,report(f),'UNAUTHENTICATED',401,{ ...headers(f),...auth(oldToken) });
    f.manager=await login(api,f.signInCode);
    const { rows: [account] }=await admin.query('SELECT session_epoch FROM accounts WHERE id=$1',[f.manager.accountId]);
    const expired=signToken({ accountId: f.manager.accountId,epoch: account.session_epoch,exp: Date.now()/1000-1 },process.env.SESSION_SECRET!);
    await expectDenied(f,report(f),'UNAUTHENTICATED',401,{ ...headers(f),...auth(expired) });
  });

  it('keeps v1 original reports after v2 activation, with an explicitly TEST_ONLY Review prerequisite', async () => {
    const f=await activeFixture(); const originalPlan=f.plan; const body=report(f,{ observedChanges: ['v1 原始记录。'] });
    const first=await submit(f,body); expect(first.statusCode,first.body).toBe(201);
    const oldTask=(await tasks(f)).json().items[0].id;
    // CASE_OVERALL Review storage/transition is not delivered. This isolated
    // owner precondition is NOT evidence of a real Review or full parent loop.
    await admin.query("UPDATE cases SET phase='PLANNING',version=version+1 WHERE id=$1",[f.caseId]);
    const { rows: [kase] }=await admin.query('SELECT version FROM cases WHERE id=$1',[f.caseId]);
    const h={ ...commandHeaders(f.manager.token),'if-match': `"case-v${kase.version}"` };
    const proposed=await request({ method:'POST',url:`/api/v1/cases/${f.caseId}/plans/propose`,headers:h,payload:{
      interventionInstanceId:originalPlan.intervention.interventionInstanceId,goal:originalPlan.goal.goal,
      predecessorPlanVersionId:originalPlan.id,caregiverExecution:{ triggerOrCadence:'本人在回应前',burden:'两分钟',barrierPlan:'未执行仍留原始反馈' },
      reviewAt:new Date(Date.now()+9*86400000).toISOString() } });
    expect(proposed.statusCode,proposed.body).toBe(201);
    const exact={ version:proposed.json().version,contentHash:proposed.json().contentHash };
    const feasible=await request({ method:'POST',url:`/api/v1/plans/${proposed.json().id}/feasibility`,headers:{ ...h,...commandHeaders(f.manager.token) },payload:{ ...exact,answer:'CAN_EXECUTE' } });
    expect(feasible.statusCode,feasible.body).toBe(200);
    const confirmed=await request({ method:'POST',url:`/api/v1/plans/${proposed.json().id}/confirm`,headers:{ ...h,...commandHeaders(f.manager.token) },payload:{ ...exact,decision:'CONFIRM' } });
    expect(confirmed.statusCode,confirmed.body).toBe(200); f.plan=confirmed.json();
    f.authority.executionPlan = { id: f.plan.id, contentHash: f.plan.contentHash };
    const old={ ...f,plan:originalPlan };
    const history=await tasks(old); expect(history.statusCode,history.body).toBe(200);
    expect(history.json().checkins[0]).toMatchObject({ ...body,id:first.json().id });
    expect(history.json().items[0].reviewState).toBe('NEEDS_REVIEW');
    const schedules=await followups(old); expect(schedules.statusCode,schedules.body).toBe(200);
    expect(schedules.json().items[0]).toMatchObject({ id:originalPlan.followup.id,status:'CANCELLED',revision:1,reviewAt:originalPlan.reviewAt });
    expect(schedules.json().items[0].cancelledAt).toEqual(expect.any(String));
    expect((await tasks(f)).json().checkins).toEqual([]);
    await expectDenied(f,report(f,{ taskId:oldTask }),'CASE_NOT_FOUND');
    await expectDenied(f,report(f,{ sourceRefs:[{ type:'CHECKIN',id:first.json().id }] }),'CASE_NOT_FOUND');
    await expectDenied(f,{ ...body,clientSubmissionId:randomUUID() },'PLAN_EXECUTION_BASIS_UNAVAILABLE',409);
    const second=await submit(f,report(f,{ observedChanges:['v2 独立记录。'] })); expect(second.statusCode,second.body).toBe(201);
    expect((await tasks(old)).json().checkins).toHaveLength(1); expect((await tasks(f)).json().checkins).toHaveLength(1);
    const oldSnapshot = async () => (await admin.query(`SELECT
      (SELECT to_jsonb(p) FROM plan_versions p WHERE p.id=$1) AS plan,
      (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM tasks t WHERE t.plan_version_id=$1) AS tasks,
      (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id) FROM case_followup_schedules s WHERE s.plan_version_id=$1) AS schedules,
      (SELECT jsonb_agg(to_jsonb(j) ORDER BY j.id) FROM pgboss.job j JOIN case_followup_schedules s
        ON j.data->>'scheduleId'=s.id::text WHERE s.plan_version_id=$1) AS jobs`,[originalPlan.id])).rows[0];
    const unaffected = await oldSnapshot();
    await hold(f);
    expect(await oldSnapshot()).toEqual(unaffected);
    expect((await tasks(old)).json().checkins).toHaveLength(1);
  });

  it.each(['checkins','business_audit_events','idempotency_keys'])('rolls back the entire report when %s insertion fails', async table => {
    const f=await activeFixture(); const before=await executionSnapshot(f); const name=`t007_fail_${randomUUID().replaceAll('-','')}`;
    const condition=table==='checkins' ? `NEW.case_id='${f.caseId}'::uuid` : table==='business_audit_events'
      ? `NEW.event_type='CAREGIVER_CHECKIN_RECORDED' AND NEW.resource_id='${f.caseId}'::uuid`
      : `NEW.command_type='CASE_RECORD_EXECUTION' AND NEW.actor_account_id='${f.manager.accountId}'::uuid`;
    await admin.query(`CREATE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql AS $test$
      BEGIN IF ${condition} THEN RAISE EXCEPTION 'TEST_ONLY T007 insertion failure'; END IF; RETURN NEW; END $test$`);
    await admin.query(`CREATE TRIGGER ${name} BEFORE INSERT ON public.${table} FOR EACH ROW EXECUTE FUNCTION public.${name}()`);
    try {
      const failed=await submit(f,report(f)); expect(failed.statusCode,failed.body).toBe(500); expect(failed.json().code).toBe('INTERNAL_ERROR');
      expect(await executionSnapshot(f)).toEqual(before);
    } finally {
      await admin.query(`DROP TRIGGER ${name} ON public.${table}`); await admin.query(`DROP FUNCTION public.${name}()`);
    }
  });

  async function waitForDatabaseWaiter(blockingPid: number) {
    for (let attempt = 0; attempt < 200; attempt++) {
      const { rows: [wait] } = await admin.query<{ blocked: boolean }>(
        `SELECT EXISTS (SELECT FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))) AS blocked`,
        [blockingPid],
      );
      if (wait?.blocked) return;
      await delay(15);
    }
    throw new Error('No command reached the expected PostgreSQL lock');
  }

  it('RO08 rejects Review when an authenticated session expires while waiting for the Case lock', async () => {
    const f = await activeFixture();
    const before = await reviewEffects(f);
    const lock = await admin.connect();
    let pending: Promise<HttpResponse> | undefined;
    try {
      await lock.query('BEGIN');
      await lock.query('SELECT id FROM cases WHERE id=$1 FOR UPDATE', [f.caseId]);
      const { rows: [session] } = await lock.query<{ session_epoch: number; pid: number; expiry: number }>(
        'SELECT session_epoch, pg_backend_pid() AS pid, EXTRACT(EPOCH FROM clock_timestamp())::float8 + 2 AS expiry FROM accounts WHERE id=$1',
        [f.manager.accountId],
      );
      const token = signToken({ accountId: f.manager.accountId, epoch: session!.session_epoch, exp: session!.expiry }, process.env.SESSION_SECRET!);
      pending = openReview(f, { ...headers(f), ...auth(token) });
      await waitForDatabaseWaiter(session!.pid);
      await lock.query('SELECT pg_sleep(GREATEST(0,$1-EXTRACT(EPOCH FROM clock_timestamp()))+0.025)', [session!.expiry]);
    } finally {
      await lock.query('ROLLBACK');
      lock.release();
    }
    const denied = await pending;
    expect(denied?.statusCode, denied?.body).toBe(401);
    expect(denied?.json().code).toBe('UNAUTHENTICATED');
    expect(await reviewEffects(f)).toEqual(before);
  });

  it('rejects a previously valid session that expires while its ordinary report waits for the Case lock', async () => {
    const f = await activeFixture();
    const before = await executionSnapshot(f);
    const lock = await admin.connect();
    let submitted: Promise<HttpResponse> | undefined;
    try {
      await lock.query('BEGIN');
      await lock.query('SELECT id FROM cases WHERE id=$1 FOR UPDATE', [f.caseId]);
      const { rows: [session] } = await lock.query<{ session_epoch: number; pid: number; expiry: number }>(
        'SELECT session_epoch, pg_backend_pid() AS pid, EXTRACT(EPOCH FROM clock_timestamp())::float8 + 2 AS expiry FROM accounts WHERE id=$1',
        [f.manager.accountId],
      );
      const token = signToken({ accountId: f.manager.accountId, epoch: session!.session_epoch, exp: session!.expiry }, process.env.SESSION_SECRET!);
      submitted = submit(f, report(f), { ...headers(f), ...auth(token) });
      await waitForDatabaseWaiter(session!.pid);
      await lock.query('SELECT pg_sleep(GREATEST(0,$1-EXTRACT(EPOCH FROM clock_timestamp()))+0.025)', [session!.expiry]);
    } finally {
      await lock.query('ROLLBACK');
      lock.release();
    }
    const denied = await submitted;
    expect(denied?.statusCode, denied?.body).toBe(401);
    expect(denied?.json().code).toBe('UNAUTHENTICATED');
    expect(await executionSnapshot(f)).toEqual(before);
  });

  it('allows a report already holding the Case lock once before real Safety Hold suppresses later work', async () => {
    const f = await activeFixture();
    const input = await holdInput(f);
    const body = report(f);
    const h = headers(f);
    const reached = Promise.withResolvers<number>();
    const proceed = Promise.withResolvers<void>();
    f.authority.beforeProtectiveFacts = async tx => {
      delete f.authority.beforeProtectiveFacts;
      const { rows: [connection] } = await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      reached.resolve(connection!.pid);
      await proceed.promise;
    };
    const submitted = submit(f, body, h);
    const blockingPid = await Promise.race([
      reached.promise,
      submitted.then(response => { throw new Error(`Report finished before lock observation: ${response.statusCode} ${response.body}`); }),
    ]);
    const entered = enterSafetyHold(pool, input);
    try {
      await waitForDatabaseWaiter(blockingPid);
    } finally {
      proceed.resolve();
    }
    const [created, stopped] = await Promise.all([submitted, entered]);
    expect(created.statusCode, created.body).toBe(201);
    expect(stopped).toMatchObject({ status: 200, body: { status: 'SAFETY_HOLD' } });
    await expectDenied(f, body, 'SAFETY_HOLD_BLOCKED', 409, h);
    const history = await tasks(f);
    expect(history.statusCode, history.body).toBe(200);
    expect(history.json().checkins.map((item: { id: string }) => item.id)).toEqual([created.json().id]);
    expect(history.json().items[0]).toMatchObject({ state: 'PAUSED', reviewState: 'NEEDS_REVIEW' });
  });

  async function assertSafetySuppression(indices: readonly number[]) {
    const states = ['PENDING','IN_PROGRESS','PARTIAL','NOT_EXECUTED','COMPLETED','CANCELLED','PAUSED'];
    const jobs = ['created','retry','active','completed','cancelled','failed','created'];
    for (const index of indices) {
      const f = await activeFixture();
      // Isolated owner preconditions only: no generic Task writer is delivered.
      await admin.query('UPDATE tasks SET state=$2 WHERE plan_version_id=$1',[f.plan.id,states[index]]);
      await admin.query(`UPDATE pgboss.job j SET state=$2 FROM case_followup_schedules s
        WHERE s.plan_version_id=$1 AND j.data->>'scheduleId'=s.id::text`,[f.plan.id,jobs[index]]);
      const before = await executionSnapshot(f);
      const input = await holdInput(f);
      await enterSafetyHold(pool,input);
      const after = await executionSnapshot(f);
      expect(after.tasks[0].state, states[index]).toBe(index<4?'PAUSED':states[index]);
      expect(after.tasks[0].review_state).toBe('NEEDS_REVIEW');
      const cancellable = ['created','retry','active'].includes(jobs[index]);
      expect(after.jobs[0].state, jobs[index]).toBe(cancellable?'cancelled':jobs[index]);
      if (!cancellable) expect(after.jobs).toEqual(before.jobs);
      expect(after.plans[0].content_hash).toBe(before.plans[0].content_hash);
      const held = await executionSnapshot(f);
      await enterSafetyHold(pool,input);
      expect(await executionSnapshot(f)).toEqual(held);
    }
  }

  it('EF13–EF15 suppresses every unfinished state while preserving terminal tasks/jobs and mismatched jobs',
    () => assertSafetySuppression([0, 1, 2, 3]));

  it('EF13–EF15 retains terminal and previously paused Task state under real Safety Hold',
    () => assertSafetySuppression([4, 5, 6]));

  it('EF13–EF15 preserves jobs whose revision, key or payload is mismatched', async () => {
    for (const mismatch of ['revision','key','payload']) {
      const f=await activeFixture();
      const { rows: [schedule] }=await admin.query('SELECT id,schedule_revision FROM case_followup_schedules WHERE plan_version_id=$1',[f.plan.id]);
      if (mismatch==='revision') await admin.query(`UPDATE pgboss.job SET data=jsonb_set(data,'{scheduleRevision}',to_jsonb($2::int))
        WHERE data->>'scheduleId'=$1`,[schedule.id,schedule.schedule_revision+1]);
      if (mismatch==='key') await admin.query(`UPDATE pgboss.job SET singleton_key=$2 WHERE data->>'scheduleId'=$1`,[schedule.id,`wrong:${randomUUID()}`]);
      if (mismatch==='payload') await admin.query(`UPDATE pgboss.job SET data=data||'{"testOnlyExtra":true}'::jsonb WHERE data->>'scheduleId'=$1`,[schedule.id]);
      const before=await executionSnapshot(f);
      await hold(f);
      expect((await executionSnapshot(f)).jobs,mismatch).toEqual(before.jobs);
    }
  });

  it('rolls back the real Safety command when related schedule suppression fails', async () => {
    const f = await activeFixture();
    const before = await executionSnapshot(f);
    const input = await holdInput(f);
    const name = `t007_hold_failure_${randomUUID().replaceAll('-', '')}`;
    try {
      await admin.query(`CREATE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql AS $test$
        BEGIN
          IF NEW.case_id='${f.caseId}'::uuid AND NEW.status='CANCELLED' THEN
            RAISE EXCEPTION 'TEST_ONLY T007 schedule suppression failure';
          END IF;
          RETURN NEW;
        END $test$`);
      await admin.query(`CREATE TRIGGER ${name} BEFORE UPDATE ON public.case_followup_schedules FOR EACH ROW EXECUTE FUNCTION public.${name}()`);
      await expect(enterSafetyHold(pool, input)).rejects.toMatchObject({
        cause: { message: 'TEST_ONLY T007 schedule suppression failure' },
      });
      expect(await executionSnapshot(f)).toEqual(before);
    } finally {
      await admin.query(`DROP TRIGGER IF EXISTS ${name} ON public.case_followup_schedules`);
      await admin.query(`DROP FUNCTION IF EXISTS public.${name}()`);
    }
    expect(await enterSafetyHold(pool, input)).toMatchObject({ status: 200, body: { status: 'SAFETY_HOLD' } });
  });

  it('retains feedback under Hold and ResolveRisk→WAITING with no automatic execution or reminder restoration', async () => {
    const f=await activeFixture(); const body=report(f); const h=headers(f);
    const created=await submit(f,body,h); expect(created.statusCode,created.body).toBe(201);
    const input=await holdInput(f); const entered=await enterSafetyHold(pool,input);
    expect(await enterSafetyHold(pool,input)).toEqual(entered);
    const historical=await tasks(f); expect(historical.statusCode,historical.body).toBe(200);
    expect(historical.json().checkins[0].id).toBe(created.json().id); expect(historical.json().items[0]).toMatchObject({ state:'PAUSED',reviewState:'NEEDS_REVIEW' });
    const cancelled=(await followups(f)).json().items[0]; expect(cancelled.status).toBe('CANCELLED'); expect(cancelled.cancelledAt).toEqual(expect.any(String));
    await expectDenied(f,body,'SAFETY_HOLD_BLOCKED',409,h);
    const resolver=await login(api,`t007-resolver-${randomUUID()}`);
    const { rows: [grant] } = await admin.query(`INSERT INTO staff_assignments
      (account_id,person_id,capability,scope_type,granted_by_account_id)
      VALUES($1,$2,'SAFETY_RESOLVE','GLOBAL',$3) RETURNING id`,
      [resolver.accountId,resolver.personId,f.manager.accountId]);
    await admin.query(`INSERT INTO staff_assignments
      (account_id,person_id,capability,scope_type,family_id,case_id,capability_grant_id,granted_by_account_id)
      VALUES($1,$2,'SAFETY_RESOLVE','CASE',$3,$4,$5,$6)`,
      [resolver.accountId,resolver.personId,f.familyId,f.caseId,grant.id,f.manager.accountId]);
    const resolved=await resolveRisk(pool,{ accountId:resolver.accountId,personId:resolver.personId,caseId:f.caseId,
      expectedCaseVersion:(entered.body as any).version,idempotencyKey:`t007-resolve-${randomUUID()}`,
      trustedPolicyIdentity:input.trustedPolicyIdentity,
      reviewEvidenceRefs:[{ kind:'MESSAGE',ref:f.messageId }] });
    expect(resolved).toMatchObject({ status:200,body:{ status:'WAITING' } });
    const waiting = await reviewEffects(f);
    const reviewDenied = await openReview(f);
    expect(reviewDenied.statusCode, reviewDenied.body).toBe(409);
    expect(reviewDenied.json()).toMatchObject({ code: 'CASE_NOT_CURRENT' });
    expect(await reviewEffects(f)).toEqual(waiting);
    expect((await tasks(f)).json()).toEqual(historical.json()); expect((await followups(f)).json().items[0]).toEqual(cancelled);
    await expectDenied(f,report(f),'CASE_NOT_CURRENT',409);
    const { rows: [job] }=await admin.query("SELECT state FROM pgboss.job WHERE name='caregiver-followup' AND data->>'scheduleId'=$1",[cancelled.id]);
    expect(job.state).toBe('cancelled');
  });

  it('rejects raw app re-enqueue of the exact cancelled revision without changing other jobs', async () => {
    const f=await activeFixture(); await hold(f); const cancelled=(await followups(f)).json().items[0];
    const before=await executionSnapshot(f);
    await expect(withDrizzleRlsTransaction(pool,{ ...f.manager,familyId:f.familyId,purpose:'FAMILY_MANAGEMENT' },tx =>
      enqueueCaregiverFollowup(tx,{ scheduleId:cancelled.id,scheduleRevision:cancelled.revision,dueAt:new Date(cancelled.reviewAt) })))
      .rejects.toMatchObject({ cause: { code:'23514',message:'CAREGIVER_FOLLOWUP_SAFETY_BLOCKED' } });
    expect(await executionSnapshot(f)).toEqual(before);
  });
});
