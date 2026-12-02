import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { buildApp } from '../../apps/server/api/src/app.js';
import type { CaregiverProtectiveFactsResolver } from '../../apps/server/api/src/services/caregiver-action-plan.js';
import { createInterventionDefinitionCandidate, retireInterventionDefinition } from '../../apps/server/api/src/services/intervention-definitions.js';
import { enterSafetyHold } from '../../apps/server/api/src/safety/enter-safety-hold.js';
import { canonicalJson, hashPayload, recordObservation, recordStatement, runSafetyPrecheck, type ApprovedPolicyIdentity } from '@xiaoshuyin/domain';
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
  protectiveExpiry: string | null; waitUntil?: Date; releaseLive: boolean;
};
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
    if (fixture.waitUntil) await tx.query(
      'SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM ($1::timestamptz-clock_timestamp())))+0.03)', [fixture.waitUntil],
    );
    const { rows: [goal] } = await tx.query('SELECT version FROM goals WHERE goal_id=$1 AND version=$2', [input.goalId, input.goalVersion]);
    expect(goal?.version).toBe(input.goalVersion);
    return input.conditions.map((condition, position) => ({ position, condition, state: fixture.protectiveState,
      revisionRef: `TEST_ONLY:T007:protection:${position}`, validUntil: fixture.protectiveExpiry }));
  };
  return { ...routes, registerCaregiverActionPlanRoutes: (app: FastifyInstance, pool: pg.Pool, secret: string) =>
    routes.registerCaregiverActionPlanRoutes(app, pool, secret, facts) };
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

  async function activeFixture(): Promise<ActiveFixture> {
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
    const proof = professionalProof(release);
    const authority: FixtureAuthority = { familyId, personId: manager.personId, release, protectiveState: 'PASS', protectiveAvailable: true, protectiveExpiry: null, releaseLive: true,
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
    return { manager, signInCode, familyId, caseId, childId, messageId: message.json().id, plan: activated.json(), authority, definition };
  }

  function report(f: ActiveFixture, extra: Record<string, unknown> = {}) {
    return { clientSubmissionId: randomUUID(), planVersionId: f.plan.id, executionState: 'UNKNOWN', barriers: [], observedChanges: [], newConcerns: [], sourceRefs: [], ...extra };
  }
  function headers(f: ActiveFixture) { return { ...commandHeaders(f.manager.token), 'if-match': `"case-v${f.plan.caseVersion}"` }; }
  const tasks = (f: ActiveFixture) => request({ url: `/api/v1/cases/${f.caseId}/tasks?planVersionId=${f.plan.id}`, headers: auth(f.manager.token) });
  const followups = (f: ActiveFixture) => request({ url: `/api/v1/cases/${f.caseId}/followups?planVersionId=${f.plan.id}`, headers: auth(f.manager.token) });
  const submit = (f: ActiveFixture, payload: unknown, requestHeaders = headers(f)) => request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/checkins`, headers: requestHeaders, payload });

  async function hold(f: ActiveFixture) {
    const { rows: [kase] } = await admin.query('SELECT version,status FROM cases WHERE id=$1', [f.caseId]);
    const identity: ApprovedPolicyIdentity = { policyRef: 'TEST_ONLY:T007:safety', policyVersion: '1', ruleRef: 'TEST_ONLY:T007:safety-rule', ruleVersion: '1' };
    return enterSafetyHold(pool, { accountId: f.manager.accountId, personId: f.manager.personId, caseId: f.caseId, expectedCaseVersion: kase.version,
      idempotencyKey: `t007-hold-${randomUUID()}`, trustedPolicyIdentity: identity, decision: runSafetyPrecheck({
        case: { caseId: f.caseId, status: kase.status, version: kase.version }, trustedPolicyIdentity: identity,
        approvedEvaluation: { ...identity, outcome: 'HOLD_REQUIRED', riskCategoryRef: 'TEST_ONLY:T007:execution-risk', evidenceRefs: [{ kind: 'EVIDENCE', ref: f.messageId }] },
      }) });
  }

  it('reads actual exact Tasks and follow-up over TCP, with absent feedback UNKNOWN', async () => {
    const f = await activeFixture();
    const result = await tasks(f);
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json()).toMatchObject({ planVersionId: f.plan.id, checkins: [], items: [expect.objectContaining({ ownerPersonId: f.manager.personId, state: 'PENDING', reviewState: 'CURRENT' })] });
    const tracking = await followups(f);
    expect(tracking.statusCode, tracking.body).toBe(200);
    expect(tracking.json()).toMatchObject({ planVersionId: f.plan.id, items: [expect.objectContaining({ status: 'SCHEDULED', cancelledAt: null, trackingMode: 'USER_INITIATED_RETURN' })] });
    expect(networkRequests).toBeGreaterThan(20);
  });

  it('commits the same caregiver report once and reads exact original feedback after real relogin', async () => {
    const f = await activeFixture();
    const body = report(f, { executionState: 'PARTIAL', barriers: ['  本人下班晚，没有完成全部提示。  '], observedChanges: ['睡眠没有变好，冲突更强。'], newConcerns: ['新的担忧尚未确认。'], sourceRefs: [{ type: 'DIALOGUE_MESSAGE', id: f.messageId }] });
    const key = headers(f);
    const [created, retry] = await Promise.all([submit(f, body, key), submit(f, body, key)]);
    expect(created.statusCode, created.body).toBe(201); expect(retry.statusCode, retry.body).toBe(201);
    expect(retry.json()).toEqual(created.json());
    expect(created.json()).toMatchObject({ caseId: f.caseId, caseVersion: f.plan.caseVersion, planVersionId: f.plan.id, submittedByPersonId: f.manager.personId });
    const reopened = await login(api, f.signInCode); expect(reopened.personId).toBe(f.manager.personId); f.manager = reopened;
    const history = await tasks(f); expect(history.statusCode, history.body).toBe(200);
    expect(history.json().checkins).toEqual([{ ...body, ...created.json(), taskId: null, caseVersion: undefined }].map(({ caseVersion: _unused, ...view }) => view));
    const readPlan = await request({ url: `/api/v1/plans/${f.plan.id}`, headers: auth(reopened.token) });
    expect(readPlan.statusCode, readPlan.body).toBe(200); expect(readPlan.json()).toEqual(f.plan);
    const { rows: [stored] } = await admin.query(
      `SELECT (SELECT count(*)::int FROM checkins WHERE plan_version_id=$1) AS reports,
        (SELECT count(*)::int FROM business_audit_events WHERE event_type='CAREGIVER_CHECKIN_RECORDED' AND metadata->>'planVersionId'=$1::text) AS audits,
        (SELECT version FROM cases WHERE id=$2) AS case_version,
        (SELECT state FROM tasks WHERE plan_version_id=$1 LIMIT 1) AS task_state`, [f.plan.id, f.caseId],
    );
    expect(stored).toEqual({ reports: 1, audits: 1, case_version: f.plan.caseVersion, task_state: 'PENDING' });
  });

  it('consumes the existing deterministic Safety command without changing original content', async () => {
    const f = await activeFixture();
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
  });

  it('normalizes malformed and empty JSON before schema validation at the real endpoint', async () => {
    const manager = await login(api, `t007-parser-${randomUUID()}`);
    for (const raw of ['{', '']) {
      const response = await request({ method: 'POST', url: `/api/v1/cases/${randomUUID()}/checkins`, headers: { ...commandHeaders(manager.token), 'if-match': '"case-v1"' }, raw });
      expect(response.statusCode, response.body).toBe(422); expect(response.json().code).toBe('VALIDATION_ERROR');
    }
  });
});
