import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { buildApp } from '../../apps/server/api/src/app.js';
import type { CaregiverProtectiveFactsResolver } from '../../apps/server/api/src/services/caregiver-action-plan.js';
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
import { interventionSemantic, professionalProof, TEST_ONLY_QUALIFICATION_PROVIDER } from '../support/intervention.js';

type EligibilityOwner = typeof import('../../apps/server/api/src/services/intervention-eligibility.js');
type ProfessionalProvider = NonNullable<Parameters<EligibilityOwner['verifyCaregiverCatalogReleaseSet']>[2]>;
type FixtureAuthority = {
  familyId: string; personId: string; release: { definitionId: string; definitionVersion: number; contentHash: string };
  provider: ProfessionalProvider; protectiveState: 'PASS' | 'BLOCK'; protectiveAvailable: boolean;
  protectiveExpiry: string | null;
  releaseExpiry: string | null;
  beforeProtectiveFacts?: (tx: pg.PoolClient) => Promise<void>;
  releaseLive: boolean;
  executionPlan?: { id: string; contentHash: string };
  protectiveTransform?: (facts: any[]) => any[];
};
const owners = vi.hoisted(() => ({
  releases: [] as { scenePackageVersion: string; definitionId: string; definitionVersion: number; contentHash: string }[],
  cases: new Map<string, FixtureAuthority>(),
  fixtureCapabilityAvailable: true,
}));

vi.mock('@xiaoshuyin/scenes/digital-use', async (original) => {
  const scene = await original<typeof import('@xiaoshuyin/scenes/digital-use')>();
  return { ...scene, get PRODUCTION_DIGITAL_USE_INTERVENTION_INCLUSIONS() { return owners.releases; } };
});
vi.mock('../../apps/server/api/src/services/intervention-eligibility.js', async (original) => {
  const owner = await original<EligibilityOwner>();
  const wrap = (evaluate: EligibilityOwner['evaluateCurrentInterventionEligibilityInTransaction']) =>
    (tx: pg.PoolClient, input: Parameters<typeof evaluate>[1], adapters: Parameters<typeof evaluate>[2]) => {
      const fixture = owners.cases.get(input.caseId);
      if (!fixture) return evaluate(tx, input, adapters);
      // Test-only publication/applicability owners, all other real gates retained.
      return evaluate(tx, input, { ...adapters, async evaluateCompliance() { return 'PASS' as const; } }, fixture.provider, {
        async resolve(inclusion) { return { status: 'INCLUDED' as const, inclusion }; },
      });
    };
  return { ...owner,
    evaluateCurrentInterventionEligibilityInTransaction: wrap(owner.evaluateCurrentInterventionEligibilityInTransaction),
    previewCurrentInterventionEligibilityInTransaction: wrap(owner.previewCurrentInterventionEligibilityInTransaction),
    verifyCaregiverCatalogReleaseSet: (scope: Parameters<EligibilityOwner['verifyCaregiverCatalogReleaseSet']>[0], decisions: Parameters<EligibilityOwner['verifyCaregiverCatalogReleaseSet']>[1]) =>
      owner.verifyCaregiverCatalogReleaseSet(scope, decisions, owners.cases.get(scope.caseId)?.provider),
  };
});
vi.mock('../../apps/server/api/src/routes/caregiver-action-plan.js', async (original) => {
  const routes = await original<typeof import('../../apps/server/api/src/routes/caregiver-action-plan.js')>();
  const facts: CaregiverProtectiveFactsResolver = async (tx, input) => {
    const fixture = owners.cases.get(input.caseId);
    if (!fixture?.protectiveAvailable) return [];
    expect(input).toMatchObject({ familyId: fixture.familyId, personId: fixture.personId });
    await fixture.beforeProtectiveFacts?.(tx);
    const { rows: [goal] } = await tx.query('SELECT version FROM goals WHERE goal_id=$1 AND version=$2', [input.goalId, input.goalVersion]);
    expect(goal?.version).toBe(input.goalVersion);
    const facts = input.conditions.map((condition, position) => ({ position, condition, state: fixture.protectiveState,
      revisionRef: `TEST_ONLY:T007:protection:${position}`, validUntil: fixture.protectiveExpiry }));
    return fixture.protectiveTransform ? fixture.protectiveTransform(facts) : facts;
  };
  async function confirmIsolatedExecutionFixture(tx: pg.PoolClient, scope: {
    familyId: string; caseId: string; personId: string; planVersionId: string; planContentHash: string; transactionId: string;
  }) {
    const fixture = owners.cases.get(scope.caseId);
    if (!fixture || scope.familyId !== fixture.familyId || scope.personId !== fixture.personId ||
        scope.planVersionId !== fixture.executionPlan?.id || scope.planContentHash !== fixture.executionPlan.contentHash) return false;
    const { rows: [transaction] } = await tx.query<{ transaction_id: string }>('SELECT pg_current_xact_id()::text AS transaction_id');
    return transaction?.transaction_id === scope.transactionId;
  }
  const authorizedFacts = Object.defineProperty(facts, 'confirmIsolatedExecutionFixture', {
    get: () => owners.fixtureCapabilityAvailable ? confirmIsolatedExecutionFixture : undefined,
  });
  return { ...routes, registerCaregiverActionPlanRoutes: (app: FastifyInstance, pool: pg.Pool, secret: string) =>
    routes.registerCaregiverActionPlanRoutes(app, pool, secret, authorizedFacts) };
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
    app = await buildApp();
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
    owners.cases.clear(); owners.releases.length = 0;
  });

  async function activeFixture(expiringProof?: 'protective' | 'release'): Promise<ActiveFixture> {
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
        payload: { targetPersonId: childId, expectedCaseVersion: scene.caseVersion, expectedNodeRevision: scene.currentNode.revision, response } });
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
    const saved = await request({ method: 'POST', url: `/api/v1/cases/${caseId}/goals`, headers: { ...commandHeaders(manager.token), 'if-match': `"case-v${scene.caseVersion}"` },
      payload: { operation: 'SAVE', problemFormulationId: formulation.id, problemFormulationVersion: formulation.version,
        baselineRefs: [{ type: 'DIALOGUE_MESSAGE', id: message.json().id }], targetDescription: '改变本人的晚间回应并保护必要联系。',
        observationMethod: '记录睡眠、冲突和本人回应。', observationWindow: '14天', protectiveConditions: ['保护必要学习和家庭联系。'],
        parentActions: ['本人使用一次平静提示。'], reviewPoint: '约定日期复盘。', dependencyRefs: formulation.dependencyRefs, participantResponsibilities: [] } });
    expect(saved.statusCode, saved.body).toBe(201);
    const goal = { id: saved.json().goalId, version: saved.json().goalVersion };
    const goalConfirmed = await request({ method: 'POST', url: `/api/v1/cases/${caseId}/goals`, headers: { ...commandHeaders(manager.token), 'if-match': `"case-v${saved.json().caseVersion}"` },
      payload: { operation: 'CONFIRM', goalId: goal.id, goalVersion: goal.version } });
    expect(goalConfirmed.statusCode, goalConfirmed.body).toBe(200);

    const reviewer = await login(api, `t007-reviewer-${randomUUID()}`);
    await admin.query("INSERT INTO staff_assignments(account_id,person_id,capability,scope_type,granted_by_account_id) VALUES($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1)", [reviewer.accountId, reviewer.personId]);
    const definition = await createInterventionDefinitionCandidate(pool, { actor: reviewer, sceneId: 'DIGITAL_USE', interventionCode: `TEST_T007_${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`,
      semantic: interventionSemantic({ formulation_dependencies: [], supporting_evidence_requirements: [], applicable_conditions: [], exclusion_or_contraindication_conditions: [],
        age_and_development_scope: { min_age_years: null, max_age_years: null, development_stages: [] }, participation_and_consent_requirements: { required_participation_refs: [], required_consent_purposes: [] } }),
      approvalScope: 'DIGITAL_USE', idempotencyKey: `t007-definition-${randomUUID()}` }, TEST_ONLY_QUALIFICATION_PROVIDER);
    const release = { definitionId: definition.id, definitionVersion: definition.version, contentHash: definition.contentHash };
    const proofDeadline = expiringProof ? new Date(Date.now() + 6_000).toISOString() : null;
    const proof = professionalProof({ ...release, effectiveTo: expiringProof === 'release' ? proofDeadline : null });
    const authority: FixtureAuthority = {
      familyId, personId: manager.personId, release, protectiveState: 'PASS', protectiveAvailable: true,
      protectiveExpiry: expiringProof === 'protective' ? proofDeadline : null, releaseExpiry: proof.effectiveTo, releaseLive: true,
      provider: {
        async resolve() { return authority.releaseLive ? proof : null; },
        async revalidate() { return authority.releaseLive ? proof : null; },
        async verifyCaregiverReleaseSet(scope, decisions) {
          return authority.releaseLive && scope.familyId === familyId && scope.caseId === caseId && decisions.length === 1 &&
            decisions[0]?.definitionId === release.definitionId && decisions[0].definitionVersion === release.definitionVersion &&
            decisions[0].definitionContentHash === release.contentHash && decisions[0].approvalProofRef === proof.approvalProofRef;
        },
      } };
    owners.cases.set(caseId, authority); owners.releases.push({ ...release, scenePackageVersion: 'v1' });
    const headers = () => ({ ...commandHeaders(manager.token), 'if-match': `"case-v${goalConfirmed.json().caseVersion}"` });
    const selected = await request({ method: 'POST', url: `/api/v1/cases/${caseId}/interventions/${definition.interventionCode}/select`, headers: headers(), payload: { release, goal } });
    expect(selected.statusCode, selected.body).toBe(201);
    const proposed = await request({ method: 'POST', url: `/api/v1/cases/${caseId}/plans/propose`, headers: headers(), payload: {
      interventionInstanceId: selected.json().interventionInstanceId, goal, caregiverExecution: { triggerOrCadence: '每晚本人回应前', burden: '一分钟', barrierPlan: '困难时先留记录' },
      reviewAt: new Date(Date.now() + 8 * 86400000).toISOString(),
    } });
    expect(proposed.statusCode, proposed.body).toBe(201);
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
  const logout = (f: ActiveFixture) => request({ method: 'POST', url: '/api/v1/auth/logout', headers: auth(f.manager.token) });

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
      (SELECT jsonb_agg(to_jsonb(k) ORDER BY k.idempotency_key) FROM idempotency_keys k
        WHERE k.actor_account_id=$2 AND k.command_type='CASE_RECORD_EXECUTION') AS receipts,
      (SELECT jsonb_agg(to_jsonb(k) ORDER BY k.idempotency_key) FROM idempotency_keys k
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
        : recordObservation(tx, ctx, { ...draft, observationCode: `test_only_t007_${randomUUID()}`, value: { state: valueState } });
    });
  }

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
    for (const path of ['checkins','reviews']) {
      const response = await request({ url: `/api/v1/cases/${f.caseId}/${path}`, headers: auth(f.manager.token) });
      expect(response.statusCode).toBe(404);
    }
  });

  it('keeps reported UNKNOWN, not-executed, completion and negative text without changing any other business fact', async () => {
    const f = await activeFixture();
    const before = await executionSnapshot(f);
    const actualTask = (await tasks(f)).json().items[0].id;
    const reports = [report(f), report(f, { taskId: actualTask, executionState: 'NOT_EXECUTED', barriers: ['不愿回答原因。'] }),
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
    const f = await activeFixture(); const body = report(f); const h = headers(f);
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
    f.authority.releaseLive=false;
    const denied = await submit(f,report(f)); expect(denied.statusCode,denied.body).toBe(409);
    expect(['ELIGIBILITY_UNVERIFIED','ELIGIBILITY_BLOCKED']).toContain(denied.json().code);
    const old = await tasks(f); expect(old.statusCode,old.body).toBe(200); expect(old.json().checkins[0].id).toBe(created.json().id);
  });

  it('keeps writes and replay closed when test proofs lack explicit transaction-scoped authority', async () => {
    const f = await activeFixture();
    const body = report(f);
    const h = headers(f);
    const created = await submit(f, body, h);
    expect(created.statusCode, created.body).toBe(201);

    owners.fixtureCapabilityAvailable = false;
    try {
      await expectDenied(f, report(f), 'PLAN_EXECUTION_BASIS_UNAVAILABLE', 409);
      await expectDenied(f, body, 'PLAN_EXECUTION_BASIS_UNAVAILABLE', 409, h);
      const history = await tasks(f);
      expect(history.statusCode, history.body).toBe(200);
      expect(history.json().checkins.map((item: { id: string }) => item.id)).toEqual([created.json().id]);
    } finally {
      owners.fixtureCapabilityAvailable = true;
    }
  });

  it('invalidates logout, disabled/re-enabled and expired credentials, but a new authenticated session can replay its own report', async () => {
    const f = await activeFixture(); const body = report(f); const h = headers(f);
    const created = await submit(f,body,h); expect(created.statusCode,created.body).toBe(201);
    const revoked = await logout(f);
    expect(revoked.statusCode, revoked.body).toBe(204);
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
    const originalHeaders = headers(f);
    const first=await submit(f,body,originalHeaders); expect(first.statusCode,first.body).toBe(201);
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
    await expectDenied(f, body, 'PLAN_EXECUTION_BASIS_UNAVAILABLE', 409, originalHeaders);
    const second=await submit(f,report(f,{ observedChanges:['v2 独立记录。'] })); expect(second.statusCode,second.body).toBe(201);
    expect((await tasks(old)).json().checkins).toHaveLength(1); expect((await tasks(f)).json().checkins).toHaveLength(1);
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
      const { rows: [wait] } = await admin.query<{ pid: number }>(
        'SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))',
        [blockingPid],
      );
      if (wait) return wait.pid;
      await delay(15);
    }
    throw new Error('No command reached the expected PostgreSQL lock');
  }

  function pauseAtProtectiveFacts(f: ActiveFixture) {
    const reached = Promise.withResolvers<number>();
    const proceed = Promise.withResolvers<void>();
    f.authority.beforeProtectiveFacts = async tx => {
      delete f.authority.beforeProtectiveFacts;
      const { rows: [connection] } = await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      reached.resolve(connection!.pid);
      await proceed.promise;
    };
    return {
      waitForReport: (submitted: Promise<HttpResponse>) => Promise.race([
        reached.promise,
        submitted.then(response => { throw new Error(`Report finished before lock observation: ${response.statusCode} ${response.body}`); }),
      ]),
      resume: () => proceed.resolve(),
    };
  }

  it('denies an in-flight report when real logout acquires the Account lock first', async () => {
    const f = await activeFixture();
    const before = await executionSnapshot(f);
    const name = `t007_logout_${randomUUID().replaceAll('-', '')}`;
    const lock = await admin.connect();
    let revoking: Promise<HttpResponse> | undefined;
    let submitted: Promise<HttpResponse> | undefined;
    try {
      // The real UPDATE has obtained its row lock by the time this trigger runs.
      await admin.query(`CREATE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql AS $test$
        BEGIN
          IF OLD.id='${f.manager.accountId}'::uuid AND NEW.session_epoch > OLD.session_epoch THEN
            PERFORM pg_advisory_xact_lock(hashtextextended('${name}',0));
          END IF;
          RETURN NEW;
        END $test$`);
      await admin.query(`CREATE TRIGGER ${name} BEFORE UPDATE OF session_epoch ON public.accounts FOR EACH ROW EXECUTE FUNCTION public.${name}()`);
      await lock.query('BEGIN');
      await lock.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [name]);
      const { rows: [connection] } = await lock.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      revoking = logout(f);
      const logoutPid = await waitForDatabaseWaiter(connection!.pid);
      submitted = submit(f, report(f));
      await waitForDatabaseWaiter(logoutPid);
    } finally {
      await lock.query('ROLLBACK');
      lock.release();
      try {
        await Promise.all([revoking, submitted]);
      } finally {
        await admin.query(`DROP TRIGGER IF EXISTS ${name} ON public.accounts`);
        await admin.query(`DROP FUNCTION IF EXISTS public.${name}()`);
      }
    }
    const [revoked, denied] = await Promise.all([revoking, submitted]);
    expect(revoked?.statusCode, revoked?.body).toBe(204);
    expect(denied?.statusCode, denied?.body).toBe(401);
    expect(denied?.json().code).toBe('UNAUTHENTICATED');
    expect(await executionSnapshot(f)).toEqual(before);
  });

  it('commits exactly one report when its Account guard wins and denies later writes and replay after real logout', async () => {
    const f = await activeFixture();
    const before = await executionSnapshot(f);
    const body = report(f);
    const h = headers(f);
    const barrier = pauseAtProtectiveFacts(f);
    const submitted = submit(f, body, h);
    let revoking: Promise<HttpResponse> | undefined;
    try {
      const blockingPid = await barrier.waitForReport(submitted);
      revoking = logout(f);
      await waitForDatabaseWaiter(blockingPid);
    } finally {
      barrier.resume();
    }
    const [created, revoked] = await Promise.all([submitted, revoking]);
    expect(created.statusCode, created.body).toBe(201);
    expect(revoked?.statusCode, revoked?.body).toBe(204);
    await expectDenied(f, body, 'UNAUTHENTICATED', 401, h);
    await expectDenied(f, report(f), 'UNAUTHENTICATED', 401);
    const after = await executionSnapshot(f);
    expect(after.checkins).toEqual([expect.objectContaining({ id: created.json().id, client_submission_id: body.clientSubmissionId })]);
    expect(after.audits).toHaveLength(1);
    expect(after.receipts).toHaveLength(1);
    expect({ ...after, checkins: before.checkins, audits: before.audits, receipts: before.receipts }).toEqual(before);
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

  it.each(['protective', 'release'] as const)('rolls back when a valid %s proof expires while the report insert waits', async proofKind => {
    const f = await activeFixture(proofKind);
    const expiresAt = proofKind === 'protective' ? f.authority.protectiveExpiry : f.authority.releaseExpiry;
    expect(expiresAt).toEqual(expect.any(String));
    const before = await executionSnapshot(f);
    const lock = await admin.connect();
    const name = `t007_expiry_${randomUUID().replaceAll('-', '')}`;
    let submitted: Promise<HttpResponse> | undefined;
    try {
      await admin.query(`CREATE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql AS $test$
        BEGIN
          IF NEW.case_id='${f.caseId}'::uuid THEN
            PERFORM pg_advisory_xact_lock(hashtextextended('${name}',0));
          END IF;
          RETURN NEW;
        END $test$`);
      await admin.query(`CREATE TRIGGER ${name} BEFORE INSERT ON public.checkins FOR EACH ROW EXECUTE FUNCTION public.${name}()`);
      await lock.query('BEGIN');
      await lock.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [name]);
      const { rows: [connection] } = await lock.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      submitted = submit(f, report(f));
      await waitForDatabaseWaiter(connection!.pid);
      await lock.query(`SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM ($1::timestamptz-clock_timestamp())))+0.025)`, [expiresAt]);
    } finally {
      await lock.query('ROLLBACK');
      lock.release();
      if (submitted) await submitted;
      await admin.query(`DROP TRIGGER IF EXISTS ${name} ON public.checkins`);
      await admin.query(`DROP FUNCTION IF EXISTS public.${name}()`);
    }
    const denied = await submitted;
    expect(denied?.statusCode, denied?.body).toBe(409);
    expect(denied?.json().code).toBe('PLAN_EXECUTION_BASIS_UNAVAILABLE');
    expect(await executionSnapshot(f)).toEqual(before);
    const history = await tasks(f);
    expect(history.statusCode, history.body).toBe(200);
    expect(history.json().items[0].reviewState).toBe('NEEDS_REVIEW');
  });

  it('allows a report already holding the Case lock once before real Safety Hold suppresses later work', async () => {
    const f = await activeFixture();
    const input = await holdInput(f);
    const body = report(f);
    const h = headers(f);
    const barrier = pauseAtProtectiveFacts(f);
    const submitted = submit(f, body, h);
    let entered: ReturnType<typeof enterSafetyHold> | undefined;
    try {
      const blockingPid = await barrier.waitForReport(submitted);
      entered = enterSafetyHold(pool, input);
      await waitForDatabaseWaiter(blockingPid);
    } finally {
      barrier.resume();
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
        cause: { code: 'P0001', message: 'TEST_ONLY T007 schedule suppression failure' },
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
    const reviewMessage = await request({
      method: 'POST', url: `/api/v1/cases/${f.caseId}/messages`, headers: commandHeaders(f.manager.token),
      payload: { content: 'TEST_ONLY 安全复核记录。' },
    });
    expect(reviewMessage.statusCode, reviewMessage.body).toBe(201);
    const resolver = await login(api, `t007-resolver-${randomUUID()}`);
    const { rows: [capability] } = await admin.query<{ id: string }>(`
      INSERT INTO staff_assignments
        (account_id,person_id,capability,scope_type,granted_by_account_id,valid_from,valid_until)
      VALUES($1,$2,'SAFETY_RESOLVE','GLOBAL',$3,now()-interval '1 minute',now()+interval '1 hour') RETURNING id`,
      [resolver.accountId, resolver.personId, f.manager.accountId],
    );
    await admin.query(`INSERT INTO staff_assignments
      (account_id,person_id,capability,scope_type,family_id,case_id,capability_grant_id,granted_by_account_id,valid_from,valid_until)
      VALUES($1,$2,'SAFETY_RESOLVE','CASE',$3,$4,$5,$6,now()-interval '1 minute',now()+interval '1 hour')`,
      [resolver.accountId, resolver.personId, f.familyId, f.caseId, capability!.id, f.manager.accountId],
    );
    const resolved = await resolveRisk(pool, {
      accountId: resolver.accountId, personId: resolver.personId, caseId: f.caseId,
      expectedCaseVersion: (entered.body as { version: number }).version, idempotencyKey: `t007-resolve-${randomUUID()}`,
      trustedPolicyIdentity: input.trustedPolicyIdentity,
      reviewEvidenceRefs: [{ kind: 'MESSAGE', ref: reviewMessage.json().id }],
    });
    expect(resolved).toMatchObject({ status:200,body:{ status:'WAITING' } });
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
      .rejects.toMatchObject({ cause: { code: '23514', message: 'CAREGIVER_FOLLOWUP_SAFETY_BLOCKED' } });
    expect(await executionSnapshot(f)).toEqual(before);
  });
});
