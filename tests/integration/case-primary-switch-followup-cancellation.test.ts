import { buildIntakeFixtureApp, readIntakePublicationRef } from '../support/intake-publication.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as nextPoll, setTimeout as waitForClock } from 'node:timers/promises';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { hashPayload } from '../../packages/domain/src/idempotency.js';
import { consumeCaregiverFollowup } from '../../apps/server/api/src/worker/caregiver-followup.js';
import { createInterventionDefinitionCandidate } from '../../apps/server/api/src/services/intervention-definitions.js';
import type { ReadProtectedCaregiverGoalFacts } from '../../apps/server/api/src/services/caregiver-action-plan.js';
import { auth, commandHeaders, createFamily, createMember, login, type LoginResult } from '../setup/api.js';
import { createCase } from '../setup/participation.js';
import { interventionSemantic, TEST_ONLY_QUALIFICATION_PROVIDER } from '../support/intervention.js';
import { createPublicationRegistryLedger, publishProtectedIntervention, readIsolatedProtectedGoal,
  type ProtectedPublication } from '../support/protected-publication.js';

// Reuse the existing #345/#358 network activation fixture and its isolated
// publication/qualification adapters. No EXECUTION/Plan/Task/Schedule/job seed.
// These technical fixture assets are NOT professional Gold or production approval.
type EligibilityOwner = typeof import('../../apps/server/api/src/services/intervention-eligibility.js');
type FixtureAuthority = { feedbackPlan?: { id: string; contentHash: string }; familyId: string; personId: string; release: { definitionId: string; definitionVersion: number; contentHash: string };
  publication: ProtectedPublication | null; protectiveState: 'PASS' | 'BLOCK'; protectiveAvailable: boolean; protectiveExpiry: string | null };
const publications = createPublicationRegistryLedger();
const owners = vi.hoisted(() => ({
  releases: [] as { scenePackageVersion: string; definitionId: string; definitionVersion: number; contentHash: string }[],
  cases: new Map<string, FixtureAuthority>(),
}));
vi.mock('@xiaoshuyin/scenes/digital-use', async original => {
  const scene = await original<typeof import('@xiaoshuyin/scenes/digital-use')>();
  return { ...scene, get PRODUCTION_DIGITAL_USE_INTERVENTION_INCLUSIONS() { return owners.releases; } };
});
vi.mock('../../apps/server/api/src/services/intervention-eligibility.js', async original => {
  const owner = await original<EligibilityOwner>();
  const wrap = (evaluate: EligibilityOwner['evaluateCurrentInterventionEligibilityInTransaction']) =>
    (tx: pg.PoolClient, input: Parameters<typeof evaluate>[1], adapters: Parameters<typeof evaluate>[2],
      authority: Parameters<typeof evaluate>[3], inclusion: Parameters<typeof evaluate>[4],
      boundary: Parameters<typeof evaluate>[5], protectedScope: Parameters<typeof evaluate>[6]) => {
      if (!owners.cases.has(input.caseId)) return evaluate(tx, input, adapters, authority, inclusion, boundary, protectedScope);
      return evaluate(tx, input, { ...adapters, async evaluateCompliance() { return 'PASS' as const; },
        async resolveFactReadWindow() { return { validUntil: null }; } }, authority,
      { async resolve(release) { return { status: 'INCLUDED' as const, inclusion: release }; } }, boundary, protectedScope);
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
  const readProtected: ReadProtectedCaregiverGoalFacts = async (tx, input) => {
    const fixture = owners.cases.get(input.caseId);
    if (!fixture?.protectiveAvailable) return [];
    expect(input).toMatchObject({ familyId: fixture.familyId, personId: fixture.personId });
    if (!await readIsolatedProtectedGoal(tx, input, fixture.protectiveExpiry)) return null;
    return input.conditions.map((condition, position) => ({ position, condition, state: fixture.protectiveState,
      revisionRef: `TEST_ONLY:T007:protection:${position}`, validUntil: fixture.protectiveExpiry }));
  };
  return { ...routes, registerCaregiverActionPlanRoutes: (app: FastifyInstance, pool: pg.Pool, secret: string) =>
    routes.registerCaregiverActionPlanRoutes(app, pool, secret, { readProtected,
      async confirmIsolatedExecutionFixture(tx, input) {
        const fixture = owners.cases.get(input.caseId);
        const { rows: [physical] } = await tx.query('SELECT pg_current_xact_id()::text AS id');
        return !!fixture?.feedbackPlan && fixture.familyId === input.familyId && fixture.personId === input.personId &&
          fixture.feedbackPlan.id === input.planVersionId && fixture.feedbackPlan.contentHash === input.planContentHash &&
          physical.id === input.transactionId;
      },
    }, publications.ledger, {
      async readProtected(tx, input) {
        const fixture = owners.cases.get(input.caseId);
        if (!fixture?.feedbackPlan || !fixture.publication || input.request.requestedNextAction !== 'CONTINUE') return null;
        expect(input).toMatchObject({ familyId: fixture.familyId, personId: fixture.personId, plan: fixture.feedbackPlan,
          release: { approvalProofRef: fixture.publication.proof.proofId } });
        expect((await tx.query('SELECT pg_current_xact_id()::text AS id')).rows[0].id).toBe(input.transactionId);
        return { state: 'PASS', bindingDigest: hashPayload(input),
          policy: { key: 'TEST_ONLY_T007_REVIEW_RULE', version: '1', contentHash: hashPayload('TEST_ONLY_T007_REVIEW_RULE:1') },
          criteriaDigest: hashPayload(input.criteria), release: input.release, action: 'CONTINUE', actionSupport: 'UNCHANGED_PLAN',
          evidenceRefs: input.request.sourceRefs, outcomeCandidate: 'UNKNOWN', benefits: [], adverseObservations: [],
          protectiveConditionObservations: [], uncertainty: ['TEST_ONLY:真实生活效果仍未知'], validUntil: null };
      },
    }) };
});

describe('Phase 4 primary switch follow-up cancellation over TCP HTTP', () => {
  let app: FastifyInstance;
  let api: FastifyInstance;
  let base: string;
  let admin: pg.Pool;
  let pool: pg.Pool;
  let migrator: pg.Client;
  let policyIds: string[] = [];
  let predecessorSignal: AbortSignal | undefined;
  const runNode = promisify(execFile);
  const connections = () => ({ app, api, base, admin, pool, migrator, policyIds });
  let sharedConnections: ReturnType<typeof connections> | undefined;
  async function request(input: { method?: string; url: string; headers?: Record<string, string>; payload?: unknown }) {
    const response = await fetch(base + input.url, { method: input.method ?? 'GET',
      headers: { ...(input.payload === undefined ? {} : { 'content-type': 'application/json' }), ...input.headers },
      body: input.payload === undefined ? undefined : JSON.stringify(input.payload),
      signal: AbortSignal.any([AbortSignal.timeout(20_000), ...(predecessorSignal ? [predecessorSignal] : [])]) });
    const text = await response.text();
    const body = text ? JSON.parse(text) : null;
    return { statusCode: response.status, body: text, json: () => body, headers: Object.fromEntries(response.headers) };
  }
  async function connect(env = process.env) {
    app = await buildIntakeFixtureApp({ env });
    admin = new pg.Pool({ connectionString: env['TEST_ADMIN_DATABASE_URL'], connectionTimeoutMillis: 5_000 });
    pool = new pg.Pool({ connectionString: env['DATABASE_URL'], connectionTimeoutMillis: 5_000 });
    migrator = new pg.Client({ connectionString: env['MIGRATION_DATABASE_URL'], connectionTimeoutMillis: 5_000 });
    policyIds = [];
    base = await app.listen({ host: '127.0.0.1', port: 0 });
    api = { inject: request } as unknown as FastifyInstance;
    await migrator.connect();
    await migrator.query("SET lock_timeout = '210s'");
    for (const feature of ['DIGITAL_USE_ASSESSMENT_RUNTIME', 'DIGITAL_USE_FAMILY_ALLIANCE_RUNTIME']) {
      // Match the policy leases used by the other Digital Use TCP fixtures.
      await migrator.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [`test:compliance-policy:${feature}:v1`]);
      const { rows: [current] } = await migrator.query<{ policy_version: number; compatible: boolean }>(
        `SELECT policy_version, (effective_from <= now()
                AND anthropomorphic_applicability = 'NOT_APPLICABLE'
                AND minor_access_rule = 'BASELINE' AND ai_disclosure_rule = 'BASELINE'
                AND generated_content_label_rule = 'BASELINE' AND usage_reminder_rule = 'BASELINE') AS compatible
           FROM compliance_feature_policies
          WHERE feature_code = $1 AND feature_contract_revision = 'v1' AND effective_until IS NULL`,
        [feature],
      );
      if (current) {
        if (!current.compatible) {
          throw new Error(`Primary switch fixture requires an effective baseline policy for ${feature} v1 (existing version ${current.policy_version})`);
        }
        continue;
      }

      const { rows: [revision] } = await admin.query(`SELECT coalesce(max(policy_version),0)+1 AS revision
        FROM compliance_feature_policies WHERE feature_code=$1 AND feature_contract_revision='v1'`, [feature]);
      const { rows: [published] } = await migrator.query(`SELECT app.publish_compliance_feature_policy($1,'v1',NULL,$2,
        'NOT_APPLICABLE','BASELINE','BASELINE','BASELINE','BASELINE','TEST_ONLY switch fixture',
        'evidence://test-only/backend-defects-sol',now()-interval '1 minute','fixture:backend-defects-sol') AS id`, [feature, revision.revision]);
      policyIds.push(published.id);
    }
  }
  async function disconnect(connection: ReturnType<typeof connections>, removePolicies = true) {
    const { app, admin, pool, migrator, policyIds } = connection;
    try {
      if (removePolicies && admin && policyIds.length) {
        await admin.query('DELETE FROM compliance_feature_policies WHERE id=ANY($1::uuid[])', [policyIds]);
      }
    } finally {
      await Promise.all([app?.close(), pool?.end(), admin?.end(), migrator?.end()]);
    }
  }

  beforeAll(async () => {
    try {
      await connect();
    } finally {
      sharedConnections = connections();
    }
  }, 450_000);
  afterAll(async () => {
    if (sharedConnections) await disconnect(sharedConnections);
    owners.cases.clear();
    owners.releases.length = 0;
    publications.clear();
  });

  type PrimarySubject = { manager: LoginResult; familyId: string; childId: string; caseId: string; caseVersion: number };

  async function createPrimarySubject(): Promise<PrimarySubject> {
    const label = `triage-switch-${randomUUID()}`;
    const manager = await login(api, label);
    const family = await createFamily(api, manager.token, label);
    expect(family.statusCode, family.body).toBe(201);
    const familyId = family.json().id;
    const child = await createMember(api, manager.token, familyId, label, { ageBand: 'MINOR_14_17', ageBandSource: 'OTHER_MEMBER_RELAY' });
    expect(child.statusCode, child.body).toBe(201);
    const childId = child.json().personId;
    const created = await createCase(api, manager.token, label);
    expect(created.statusCode, created.body).toBe(201);
    return { manager, familyId, childId, caseId: created.json().id, caseVersion: created.json().version };
  }

  async function publishFixtureIntervention(continued = false) {
    const reviewer = await login(api, `triage-reviewer-${randomUUID()}`);
    await admin.query(`INSERT INTO staff_assignments(account_id,person_id,capability,scope_type,granted_by_account_id)
      VALUES($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1)`, [reviewer.accountId, reviewer.personId]);
    const semantic = interventionSemantic({
      ...(continued ? { review_window_and_criteria: {
        min_days: 0, max_days: 14, criteria: ['TEST_ONLY_REVIEW_CRITERION'],
      } } : {}), formulation_dependencies: [], supporting_evidence_requirements: [], applicable_conditions: [], exclusion_or_contraindication_conditions: [],
      age_and_development_scope: { min_age_years: null, max_age_years: null, development_stages: [] },
      participation_and_consent_requirements: { required_participation_refs: [], required_consent_purposes: [] } });
    const definition = await createInterventionDefinitionCandidate(pool, { actor: reviewer, sceneId: 'DIGITAL_USE',
      interventionCode: `TEST_TRIAGE_${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`, semantic,
      approvalScope: 'DIGITAL_USE', idempotencyKey: `triage-definition-${randomUUID()}` }, TEST_ONLY_QUALIFICATION_PROVIDER);
    const currentDefinition = (await admin.query(`INSERT INTO intervention_definitions
      SELECT (jsonb_populate_record(NULL::intervention_definitions,to_jsonb(candidate)||jsonb_build_object(
        'id',uuidv7(),'intervention_code',candidate.intervention_code||'_CURRENT','definition_state','CURRENT'))).*
      FROM intervention_definitions candidate WHERE candidate.id=$1 RETURNING id,intervention_code`, [definition.id])).rows[0];
    const release = { definitionId: currentDefinition.id, definitionVersion: definition.version, contentHash: definition.contentHash };
    const publication = await publishProtectedIntervention({ admin, pool, login: label => login(api, label) }, { definition: release, semantic, scenePackageVersion: 'v1',
      ...(continued ? { stages: ['ASSESSMENT', 'GOALS', 'PLANNING', 'EXECUTION', 'REVIEW'] } : {}) });
    // PostgreSQL may stamp the real publication slightly ahead of the API clock.
    // Wait for that real boundary before assembling the selection command.
    const publishedAt = Date.parse(publication.snapshot.releasedAt ?? '');
    const untilPublished = publishedAt - Date.now();
    expect(Number.isFinite(untilPublished)).toBe(true);
    expect(untilPublished).toBeLessThan(5_000);
    if (untilPublished > 0) await waitForClock(untilPublished + 1);
    expect(Date.now()).toBeGreaterThanOrEqual(publishedAt);
    owners.releases.push({ ...release, scenePackageVersion: 'v1' });
    publications.add(publication);
    return { code: currentDefinition.intervention_code as string, release, publication };
  }

  let predecessorIntervention: ReturnType<typeof publishFixtureIntervention> | undefined;

  async function activeFixture(activate = true, subject?: PrimarySubject, continued = false) {
    const { manager, familyId, childId, caseId, caseVersion } = subject ?? await createPrimarySubject();
    const message = await request({ method: 'POST', url: `/api/v1/cases/${caseId}/messages`, headers: commandHeaders(manager.token),
      payload: { content: '孩子拒绝签合约，我愿意改变本人的晚间回应方式。' } });
    expect(message.statusCode, message.body).toBe(201);
    const start = await request({ method: 'POST', url: `/api/v1/cases/${caseId}/assessments`, headers: commandHeaders(manager.token),
      payload: { expectedCaseVersion: caseVersion, targetPersonId: childId } });
    expect(start.statusCode, start.body).toBe(200);
    let scene = start.json();
    async function respond(node: string, response: unknown) {
      expect(scene.currentNode.nodeCode).toBe(node);
      const result = await request({ method: 'POST', url: `/api/v1/cases/${caseId}/scene/nodes/${node}/responses`, headers: commandHeaders(manager.token),
        payload: { targetPersonId: childId, expectedCaseVersion: scene.caseVersion, expectedNodeRevision: scene.currentNode.revision, response,
          ...await readIntakePublicationRef(app, manager.token, caseId, node) } });
      expect(result.statusCode, result.body).toBe(200); scene = result.json();
    }
    await respond('A1001', { devices: ['PHONE'], purposeDurations: {
      learningResearchHomework: { state: 'KNOWN', minutesPerDay: 30, certainty: 'ESTIMATE' },
      necessaryContact: { state: 'KNOWN', minutesPerDay: 15, certainty: 'EXACT' },
      entertainmentGamingVideoSocialNonLearning: { state: 'KNOWN', minutesPerDay: 90, certainty: 'ESTIMATE' },
    }, functionalImpact: { sleep: { state: 'KNOWN', impacted: true }, studyOrNecessaryAffairs: { state: 'KNOWN', impacted: false },
      realWorldActivityDisplacement: { state: 'KNOWN', impacted: false } } });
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
    const saved = await request({ method: 'POST', url: `/api/v1/cases/${caseId}/goals`,
      headers: { ...commandHeaders(manager.token), 'if-match': `"case-v${scene.caseVersion}"` }, payload: {
        operation: 'SAVE', problemFormulationId: formulation.id, problemFormulationVersion: formulation.version,
        baselineRefs: [{ type: 'DIALOGUE_MESSAGE', id: message.json().id }], targetDescription: '改变本人的晚间回应并保护必要联系。',
        observationMethod: '记录睡眠、冲突和本人回应。', observationWindow: '14天', protectiveConditions: ['保护必要学习和家庭联系。'],
        parentActions: ['本人使用一次平静提示。'], reviewPoint: '约定日期复盘。', dependencyRefs: formulation.dependencyRefs, participantResponsibilities: [] } });
    expect(saved.statusCode, saved.body).toBe(201);
    const goal = { id: saved.json().goalId, version: saved.json().goalVersion };
    const goalConfirmed = await request({ method: 'POST', url: `/api/v1/cases/${caseId}/goals`,
      headers: { ...commandHeaders(manager.token), 'if-match': `"case-v${saved.json().caseVersion}"` },
      payload: { operation: 'CONFIRM', goalId: goal.id, goalVersion: goal.version } });
    expect(goalConfirmed.statusCode, goalConfirmed.body).toBe(200);

    const { code, release, publication } = continued ? await publishFixtureIntervention(true) : predecessorSignal
      ? await (predecessorIntervention ??= publishFixtureIntervention())
      : await publishFixtureIntervention();
    owners.cases.set(caseId, { familyId, personId: manager.personId, release, publication,
      protectiveState: 'PASS', protectiveAvailable: true, protectiveExpiry: null });
    const headers = () => ({ ...commandHeaders(manager.token), 'if-match': `"case-v${goalConfirmed.json().caseVersion}"` });
    const selected = await request({ method: 'POST', url: `/api/v1/cases/${caseId}/interventions/${code}/select`,
      headers: headers(), payload: { release, goal } });
    expect(selected.statusCode, selected.body).toBe(201);
    const proposed = await request({ method: 'POST', url: `/api/v1/cases/${caseId}/plans/propose`, headers: headers(), payload: {
      interventionInstanceId: selected.json().interventionInstanceId, goal,
      caregiverExecution: { triggerOrCadence: '每晚本人回应前', burden: '一分钟', barrierPlan: '困难时先留记录' },
      reviewAt: new Date(Date.now() + 8 * 86400000).toISOString() } });
    expect(proposed.statusCode, proposed.body).toBe(201);
    const draft = { manager, familyId, childId, caseId, messageId: message.json().id, plan: proposed.json(), caseVersion: goalConfirmed.json().caseVersion as number };
    if (!activate) return draft;
    const activated = await activatePlan(draft, draft.caseVersion);
    expect(activated.statusCode, activated.body).toBe(200);
    expect(activated.json().status).toBe('ACTIVE');
    return { ...draft, plan: activated.json(), caseVersion: activated.json().caseVersion as number };
  }

  type Fixture = Awaited<ReturnType<typeof activeFixture>>;
  const versionHeaders = (f: Fixture, version: number) =>
    ({ ...commandHeaders(f.manager.token), 'if-match': `"case-v${version}"` });
  const planIdentity = (f: Fixture) => ({ version: f.plan.version, contentHash: f.plan.contentHash });

  async function preparePlan(f: Fixture, version: number) {
    const feasible = await request({ method: 'POST', url: `/api/v1/plans/${f.plan.id}/feasibility`,
      headers: versionHeaders(f, version), payload: { ...planIdentity(f), answer: 'CAN_EXECUTE' } });
    expect(feasible.statusCode, feasible.body).toBe(200);
  }

  function confirmPlan(f: Fixture, version: number) {
    return request({ method: 'POST', url: `/api/v1/plans/${f.plan.id}/confirm`,
      headers: versionHeaders(f, version), payload: { ...planIdentity(f), decision: 'CONFIRM' } });
  }

  async function activatePlan(f: Fixture, version: number) {
    await preparePlan(f, version);
    return confirmPlan(f, version);
  }

  async function createCandidate(f: Fixture) {
    const response = await createCase(api, f.manager.token, `candidate-${randomUUID()}`);
    expect(response.statusCode, response.body).toBe(201);
    return response.json().id as string;
  }

  function switchCase(f: Fixture, targetId: string, primaryId: string, version: number,
    headers = commandHeaders(f.manager.token)) {
    return request({ method: 'POST', url: `/api/v1/cases/${targetId}/switch-primary`, headers,
      payload: { reason: 'TEST_ONLY primary switch', expectedPrimaryCaseId: primaryId, expectedPrimaryVersion: version } });
  }

  async function switchAway(f: Fixture, candidateId: string) {
    const result = await switchCase(f, candidateId, f.caseId, f.caseVersion);
    expect(result.statusCode, result.body).toBe(200);
    return result.json();
  }

  async function switchBack(f: Fixture, candidateId: string, version: number) {
    const result = await switchCase(f, f.caseId, candidateId, version);
    expect(result.statusCode, result.body).toBe(200);
    return result.json().primary.version as number;
  }

  function recordObservation(scenario: string, observation: object) {
    const evidencePath = process.env['P4SW_STATE_EVIDENCE'];
    if (evidencePath) appendFileSync(evidencePath, JSON.stringify({ scenario, ...observation }) + '\n');
  }

  function followupState(state: Awaited<ReturnType<typeof snapshot>>) {
    return {
      schedules: state.schedules?.map(({ id, status, cancelled_at }: { id: string; status: string; cancelled_at: string | null }) =>
        ({ id, status, cancelledAt: cancelled_at })) ?? [],
      jobs: state.jobs?.map(({ id, state, completed_on }: { id: string; state: string; completed_on: string | null }) =>
        ({ id, state, completedOn: completed_on })) ?? [],
    };
  }

  async function snapshot(f: Awaited<ReturnType<typeof activeFixture>>) {
    return (await admin.query(`SELECT
      (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM cases c WHERE c.family_id=$1) AS cases,
      (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM plan_versions p WHERE p.case_id=$2) AS plans,
      (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM tasks t WHERE t.case_id=$2) AS tasks,
      (SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM intervention_instances i WHERE i.case_id=$2) AS interventions,
      (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id) FROM case_followup_schedules s WHERE s.case_id=$2) AS schedules,
      (SELECT jsonb_agg(to_jsonb(j) ORDER BY j.id) FROM pgboss.job j JOIN case_followup_schedules s ON j.data->>'scheduleId'=s.id::text WHERE s.case_id=$2) AS jobs,
      (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM case_events e WHERE e.family_id=$1) AS events,
      (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM business_audit_events a WHERE a.family_id=$1 AND a.event_type='CASE_PRIMARY_SWITCHED') AS switch_audits,
      (SELECT jsonb_agg(to_jsonb(k) ORDER BY k.idempotency_key_bytes) FROM idempotency_keys k WHERE k.actor_account_id=$3 AND k.command_type='CASE_SWITCH_PRIMARY') AS switch_receipts`, [f.familyId, f.caseId, f.manager.accountId])).rows[0];
  }

  it('cancels the old mainline future schedule and exact ordinary job atomically, without reactivation on return', async () => {
    const identity = (await pool.query(`SELECT version(),current_user,rolbypassrls,rolsuper FROM pg_roles WHERE rolname=current_user`)).rows[0];
    expect(identity.version).toMatch(/PostgreSQL 18\./); expect(identity.current_user).toBe('xiaoshuyin_app');
    expect(identity.rolbypassrls).toBe(false); expect(identity.rolsuper).toBe(false);
    const f = await activeFixture();
    const candidateId = await createCandidate(f);
    const before = await snapshot(f);
    expect(before.schedules).toHaveLength(1); expect(before.jobs).toHaveLength(1);
    expect(before.schedules[0].status).toBe('SCHEDULED'); expect(before.jobs[0].state).toBe('created');
    const h = commandHeaders(f.manager.token);
    const switchBody = { reason: 'TEST_ONLY demotion', expectedPrimaryCaseId: f.caseId, expectedPrimaryVersion: f.plan.caseVersion };
    const away = await request({ method: 'POST', url: `/api/v1/cases/${candidateId}/switch-primary`, headers: h, payload: switchBody });
    expect(away.statusCode, away.body).toBe(200);
    const afterAway = await snapshot(f);
    const replay = await request({ method: 'POST', url: `/api/v1/cases/${candidateId}/switch-primary`, headers: h, payload: switchBody });
    expect(replay.statusCode, replay.body).toBe(200); expect(replay.json()).toEqual(away.json());
    expect(await snapshot(f)).toEqual(afterAway);
    const returned = await request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/switch-primary`, headers: commandHeaders(f.manager.token),
      payload: { reason: 'TEST_ONLY return', expectedPrimaryCaseId: candidateId, expectedPrimaryVersion: away.json().primary.version } });
    expect(returned.statusCode, returned.body).toBe(200);
    const afterReturn = await snapshot(f);
    for (const unchanged of ['plans', 'tasks', 'interventions']) {
      expect(afterAway[unchanged]).toEqual(before[unchanged]);
      expect(afterReturn[unchanged]).toEqual(before[unchanged]);
    }
    expect(afterAway.cases.find((row: { id: string }) => row.id === f.caseId))
      .toMatchObject({ is_primary: false, status: 'OPEN', phase: 'EXECUTION', version: f.caseVersion + 1 });
    expect(afterReturn.cases.find((row: { id: string }) => row.id === f.caseId))
      .toMatchObject({ is_primary: true, status: 'OPEN', phase: 'EXECUTION', version: f.caseVersion + 2 });
    const history = await request({ url: `/api/v1/cases/${f.caseId}`, headers: auth(f.manager.token) });
    expect(history.statusCode, history.body).toBe(200);
    expect(afterAway.schedules[0].status).toBe('CANCELLED');
    expect(afterAway.schedules[0].cancelled_at).not.toBeNull();
    expect(afterAway.jobs[0].state).toBe('cancelled');
    expect(afterReturn.schedules).toEqual(afterAway.schedules);
    expect(afterReturn.jobs).toEqual(afterAway.jobs);
    recordObservation('switch-away-replay-return', {
      identity, before: followupState(before), afterAway: followupState(afterAway), afterReturn: followupState(afterReturn),
      replayUnchanged: true, receiptsAfterAway: afterAway.switch_receipts.length, auditsAfterAway: afterAway.switch_audits.length,
    });
  });
  async function installFault(table: string, operation: string, predicate: string) {
    const trigger = `p4sw_fault_${randomUUID().replaceAll('-', '')}`;
    await admin.query(`
      CREATE FUNCTION public.${trigger}() RETURNS trigger LANGUAGE plpgsql AS $fault$
      BEGIN RAISE EXCEPTION 'TEST_ONLY phase 4 switch injected failure'; END $fault$;
      CREATE TRIGGER ${trigger} BEFORE ${operation} ON ${table}
      FOR EACH ROW WHEN (${predicate}) EXECUTE FUNCTION public.${trigger}();
    `);
    return () => admin.query(`DROP TRIGGER ${trigger} ON ${table}; DROP FUNCTION public.${trigger}()`);
  }

  it('rolls back Schedule, job, promotion, events, audit and receipt failures and retries the same key once', async () => {
    const f = await activeFixture();
    const candidateId = await createCandidate(f);
    const before = await snapshot(f);
    const headers = commandHeaders(f.manager.token);
    const faults = [
      ['public.case_followup_schedules', 'UPDATE OF status', `NEW.id = '${before.schedules[0].id}'::uuid AND NEW.status = 'CANCELLED'`],
      ['pgboss.job', 'UPDATE OF state', `NEW.id = '${before.jobs[0].id}'::uuid AND NEW.state = 'cancelled'`],
      ['public.cases', 'UPDATE OF is_primary', `NEW.id = '${candidateId}'::uuid AND NEW.is_primary`],
      ['public.case_events', 'INSERT', `NEW.family_id = '${f.familyId}'::uuid AND NEW.event_type = 'CASE_PRIMARY_REVOKED'`],
      ['public.case_events', 'INSERT', `NEW.family_id = '${f.familyId}'::uuid AND NEW.event_type = 'CASE_PRIMARY_ASSIGNED'`],
      ['public.business_audit_events', 'INSERT', `NEW.family_id = '${f.familyId}'::uuid AND NEW.event_type = 'CASE_PRIMARY_SWITCHED'`],
      ['public.idempotency_keys', 'UPDATE', `NEW.actor_account_id = '${f.manager.accountId}'::uuid AND NEW.command_type = 'CASE_SWITCH_PRIMARY'`],
    ];
    for (const [table, operation, predicate] of faults) {
      const removeFault = await installFault(table!, operation!, predicate!);
      try {
        const failed = await switchCase(f, candidateId, f.caseId, f.caseVersion, headers);
        expect(failed.statusCode, failed.body).toBe(500);
        expect(await snapshot(f), table).toEqual(before);
      } finally {
        await removeFault();
      }
    }
    const successful = await switchCase(f, candidateId, f.caseId, f.caseVersion, headers);
    expect(successful.statusCode, successful.body).toBe(200);
    const cancelled = await snapshot(f);
    expect(cancelled.schedules[0].status).toBe('CANCELLED');
    expect(cancelled.jobs[0].state).toBe('cancelled');
    expect(cancelled.switch_receipts).toHaveLength(1);
    expect(cancelled.switch_audits).toHaveLength(1);
    const replay = await switchCase(f, candidateId, f.caseId, f.caseVersion, headers);
    expect(replay.json()).toEqual(successful.json());
    expect(await snapshot(f)).toEqual(cancelled);
  });

  it('closes an owner-activated primary only after its exact claimed job can be cancelled, and rolls back queue failures', async () => {
    const unrelated = await activeFixture();
    const otherBefore = await snapshot(unrelated);
    const f = await activeFixture();
    const open = await snapshot(f);
    const jobId = open.jobs[0].id;
    await admin.query("UPDATE pgboss.job SET state='active', started_on=clock_timestamp() WHERE id=$1", [jobId]);
    const before = await snapshot(f);
    const headers = { ...commandHeaders(f.manager.token), 'if-match': `"case-v${f.caseVersion}"` };
    const submit = () => request({
      method: 'POST', url: `/api/v1/cases/${f.caseId}/close`, headers, payload: { reason: 'USER_WITHDREW' },
    });
    const removeFault = await installFault('pgboss.job', 'UPDATE OF state',
      `NEW.id = '${jobId}'::uuid AND NEW.state = 'cancelled'`);
    try {
      const failed = await submit();
      expect(failed.statusCode, failed.body).toBe(500);
      expect(await snapshot(f)).toEqual(before);
      expect((await admin.query('SELECT 1 FROM app.case_caregiver_closures WHERE case_id=$1', [f.caseId])).rowCount).toBe(0);
    } finally {
      await removeFault();
    }

    const gate = await admin.connect();
    let closing: ReturnType<typeof submit> | undefined;
    try {
      await gate.query('BEGIN');
      const { rows: [backend] } = await gate.query('SELECT pg_backend_pid() AS pid');
      await gate.query('SELECT id FROM pgboss.job WHERE id=$1 FOR UPDATE', [jobId]);
      closing = submit();
      await waitForBlockedBackend(backend.pid);
      expect(await snapshot(f)).toEqual(before);
      await gate.query('COMMIT');
      const closed = await closing;
      expect(closed.statusCode, closed.body).toBe(200);
      const after = await snapshot(f);
      expect(after.schedules[0]).toMatchObject({ status: 'CANCELLED', cancelled_at: expect.any(String) });
      expect(after.jobs[0]).toMatchObject({ state: 'cancelled', completed_on: expect.any(String) });
      expect(after.cases.find((row: { id: string }) => row.id === f.caseId))
        .toMatchObject({ status: 'CLOSED', phase: 'CLOSED', is_primary: false, version: f.caseVersion + 1 });
      for (const field of ['plans', 'tasks', 'interventions']) expect(after[field]).toEqual(before[field]);
      const replay = await submit();
      expect(replay.statusCode, replay.body).toBe(200);
      expect(replay.json()).toEqual(closed.json());
      expect(await snapshot(f)).toEqual(after);
      expect(await snapshot(unrelated)).toEqual(otherBefore);
    } finally {
      await gate.query('ROLLBACK');
      gate.release();
      if (closing) await closing;
    }
  });

  it('cancels only exact live queue jobs and leaves all mismatched, terminal and other Family rows untouched', async () => {
    const unrelated = await activeFixture();
    const unrelatedBefore = await snapshot(unrelated);
    const otherQueue = `p4sw-test-${randomUUID()}`;
    await admin.query('SELECT pgboss.create_queue($1, $2::jsonb)', [otherQueue, { policy: 'standard' }]);
    try {
      for (const state of ['created', 'retry', 'active'] as const) {
        const f = await activeFixture();
        const candidateId = await createCandidate(f);
        const before = await snapshot(f);
        const schedule = before.schedules[0];
        const exact = before.jobs[0];
        await admin.query('UPDATE pgboss.job SET state=$1::pgboss.job_state WHERE name=$2 AND id=$3',
          [state, exact.name, exact.id]);
        const payload = { scheduleId: schedule.id, scheduleRevision: schedule.schedule_revision };
        const variants = [
          [otherQueue, 'created', exact.singleton_key, payload],
          [exact.name, 'created', null, payload],
          [exact.name, 'created', `${schedule.id}:bad-revision`, { ...payload, scheduleRevision: payload.scheduleRevision + 1 }],
          [exact.name, 'created', `${schedule.id}:bad-id`, { ...payload, scheduleId: randomUUID() }],
          [exact.name, 'created', exact.singleton_key, { ...payload, extra: true }],
          ...['completed', 'failed', 'cancelled'].map(terminal => [exact.name, terminal, exact.singleton_key, payload]),
        ];
        const controls = await Promise.all(variants.map(async ([name, disposition, singleton, jobPayload]) => {
          const id = randomUUID();
          // Insert a queue-only fixture, then alter its binding to exercise
          // legacy/malformed rows without replacing the real activation producer.
          await admin.query(`INSERT INTO pgboss.job(id,name,state,policy,singleton_key,data)
            VALUES($1,$2,$3::pgboss.job_state,'standard',$4,'{}')`, [id, name, disposition, singleton]);
          await admin.query('UPDATE pgboss.job SET data=$1 WHERE name=$2 AND id=$3', [jobPayload, name, id]);
          return id;
        }));
        const readControls = () => admin.query('SELECT to_jsonb(j) AS row FROM pgboss.job j WHERE j.id=ANY($1::uuid[]) ORDER BY j.id', [controls]);
        const beforeControls = (await readControls()).rows;
        expect(beforeControls).toHaveLength(variants.length);
        const wrongFamily = await request({ method: 'POST', url: `/api/v1/cases/${candidateId}/switch-primary`,
          headers: commandHeaders(unrelated.manager.token),
          payload: { reason: 'TEST_ONLY wrong Family', expectedPrimaryCaseId: f.caseId, expectedPrimaryVersion: f.caseVersion } });
        expect(wrongFamily.statusCode, wrongFamily.body).toBe(404);
        const result = await switchAway(f, candidateId);
        expect(result.primary.id).toBe(candidateId);
        const after = await snapshot(f);
        expect(after.jobs.find((row: {id: string}) => row.id === exact.id)).toMatchObject({ state: 'cancelled', completed_on: after.schedules[0].cancelled_at });
        expect((await readControls()).rows).toEqual(beforeControls);
        expect(await snapshot(unrelated)).toEqual(unrelatedBefore);
        await admin.query('DELETE FROM pgboss.job WHERE id=ANY($1::uuid[])', [controls]);
      }
    } finally {
      await admin.query('SELECT pgboss.delete_queue($1)', [otherQueue]);
    }
  });


  type HttpResult = Awaited<ReturnType<typeof request>>;

  async function waitForBlockedBackend(blockerPid: number, loginName = 'xiaoshuyin_app') {
    const deadline = performance.now() + 8_000;
    do {
      const { rows } = await admin.query(`SELECT pid FROM pg_stat_activity
        WHERE datname=current_database() AND usename=$2
          AND $1=ANY(pg_blocking_pids(pid))`, [blockerPid,loginName]);
      if (rows.length === 1) return rows[0].pid as number;
      expect(rows).toHaveLength(0);
      await nextPoll();
    } while (performance.now() < deadline);
    throw new Error(`No app backend blocked by the observed PostgreSQL PID ${blockerPid}`);
  }

  async function raceAtCaseWrite(f: Fixture, column: 'is_primary' | 'phase',
    first: () => Promise<HttpResult>, second: () => Promise<HttpResult>) {
    const name = `p4sw_barrier_${randomUUID().replaceAll('-', '')}`;
    const blocker = await admin.connect();
    const requests: Promise<HttpResult>[] = [];
    let installed = false;
    try {
      const { rows: [{ pid }] } = await blocker.query(`SELECT pg_backend_pid() AS pid, pg_advisory_lock(hashtext($1))`, [f.caseId]);
      await blocker.query(`
        CREATE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql AS $gate$
        BEGIN
          PERFORM pg_advisory_xact_lock(hashtext(NEW.id::text));
          RETURN NEW;
        END $gate$;
        CREATE TRIGGER ${name} BEFORE UPDATE OF ${column} ON public.cases
        FOR EACH ROW WHEN (NEW.id='${f.caseId}'::uuid) EXECUTE FUNCTION public.${name}();
      `);
      installed = true;
      requests.push(first());
      const firstPid = await waitForBlockedBackend(pid);
      requests.push(second());
      expect(await waitForBlockedBackend(firstPid)).not.toBe(firstPid);
    } finally {
      try {
        await blocker.query('SELECT pg_advisory_unlock(hashtext($1))', [f.caseId]);
        await Promise.allSettled(requests);
        if (installed) await blocker.query(`DROP TRIGGER ${name} ON public.cases; DROP FUNCTION public.${name}()`);
      } finally {
        blocker.release();
      }
    }
    const [firstResult, secondResult] = await Promise.all(requests);
    return { firstResult: firstResult!, secondResult: secondResult! };
  }

  it.each(['activation', 'review'] as const)('serializes %s and switch in both observed Case-lock orders', async operation => {
    for (const switchFirst of [false, true]) {
      const f = await activeFixture(operation === 'review');
      if (operation === 'activation') await preparePlan(f, f.caseVersion);
      const candidateId = await createCandidate(f);
      const switchPrimary = () => switchCase(f, candidateId, f.caseId, f.caseVersion);
      const phaseWrite = () => operation === 'activation' ? confirmPlan(f, f.caseVersion)
        : request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/reviews`, headers: versionHeaders(f, f.caseVersion),
          payload: { operation: 'OPEN', planVersionId: f.plan.id } });
      const { firstResult, secondResult } = switchFirst
        ? await raceAtCaseWrite(f, 'is_primary', switchPrimary, phaseWrite)
        : await raceAtCaseWrite(f, 'phase', phaseWrite, switchPrimary);
      expect(firstResult.statusCode, firstResult.body).toBe(200);
      expect(secondResult.statusCode, secondResult.body).toBe(409);

      const after = await snapshot(f);
      if (switchFirst && operation === 'activation') {
        expect(after.schedules).toBeNull();
        expect(after.jobs).toBeNull();
        expect(after.plans[0].status).toBe('PENDING_CONFIRMATION');
      } else if (switchFirst || operation === 'review') {
        expect(after.schedules[0].status).toBe('CANCELLED');
        expect(after.jobs[0].state).toBe('cancelled');
      } else {
        expect(after.schedules[0].status).toBe('SCHEDULED');
        expect(after.jobs[0].state).toBe('created');
      }
      if (!switchFirst) {
        const retry = await switchCase(f, candidateId, f.caseId, firstResult.json().caseVersion);
        expect(retry.statusCode, retry.body).toBe(200);
        const stopped = await snapshot(f);
        expect(stopped.schedules[0].status).toBe('CANCELLED');
        expect(stopped.jobs[0].state).toBe('cancelled');
        if (operation === 'review') {
          expect(stopped.schedules).toEqual(after.schedules);
          expect(stopped.jobs).toEqual(after.jobs);
        }
      }
    }
  });

  it.each(['switch', 'activation', 'review'] as const)('serializes closure and %s in both observed write orders', async operation => {
    for (const closeFirst of [false, true]) {
      const f = await activeFixture(operation !== 'activation');
      if (operation === 'activation') await preparePlan(f, f.caseVersion);
      const candidate = operation === 'switch' ? await createCandidate(f) : null;
      const close = (version = f.caseVersion) => request({
        method: 'POST', url: `/api/v1/cases/${f.caseId}/close`,
        headers: versionHeaders(f, version), payload: { reason: 'USER_WITHDREW' },
      });
      const ordinaryWrite = () => operation === 'switch' && candidate
        ? switchCase(f, candidate, f.caseId, f.caseVersion)
        : operation === 'activation' ? confirmPlan(f, f.caseVersion)
        : request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/reviews`,
          headers: versionHeaders(f, f.caseVersion), payload: { operation: 'OPEN', planVersionId: f.plan.id } });
      const { firstResult, secondResult } = closeFirst
        ? await raceAtCaseWrite(f, 'is_primary', close, ordinaryWrite)
        : await raceAtCaseWrite(f, operation === 'switch' ? 'is_primary' : 'phase', ordinaryWrite, close);
      expect(firstResult.statusCode, firstResult.body).toBe(200);
      expect(secondResult.statusCode, secondResult.body).toBe(409);
      const { rows: [state] } = await admin.query(
        'SELECT status, phase, is_primary, version FROM cases WHERE id=$1', [f.caseId],
      );
      expect(state.version).toBe(f.caseVersion + 1);
      if (closeFirst) {
        expect(state).toMatchObject({ status: 'CLOSED', phase: 'CLOSED', is_primary: false });
      } else {
        expect(state.status).toBe('OPEN');
        if (operation !== 'switch') {
          const retry = await close(state.version);
          expect(retry.statusCode, retry.body).toBe(200);
        }
      }
      const after = await snapshot(f);
      if (closeFirst && operation === 'activation') {
        expect(after.schedules).toBeNull();
        expect(after.jobs).toBeNull();
      } else {
        expect(after.schedules[0].status).toBe('CANCELLED');
        expect(after.jobs[0].state).toBe('cancelled');
      }
    }
  });

  it('waits for the exact queue job while an identical switch waits for its receipt', async () => {
    const f = await activeFixture();
    const candidateId = await createCandidate(f);
    const before = await snapshot(f);
    const headers = commandHeaders(f.manager.token);
    const blocker = await admin.connect();
    const requests: Promise<HttpResult>[] = [];
    try {
      await blocker.query('BEGIN');
      const { rows: [{ pid }] } = await blocker.query('SELECT pg_backend_pid() AS pid');
      await blocker.query("SELECT id FROM pgboss.job WHERE name='caregiver-followup' AND id=$1 FOR UPDATE", [before.jobs[0].id]);
      const attempt = () => switchCase(f, candidateId, f.caseId, f.caseVersion, headers);
      requests.push(attempt());
      const firstPid = await waitForBlockedBackend(pid);
      requests.push(attempt());
      expect(await waitForBlockedBackend(firstPid)).not.toBe(firstPid);
      expect(await snapshot(f)).toEqual(before);
    } finally {
      try {
        await blocker.query('COMMIT');
        await Promise.allSettled(requests);
      } finally {
        blocker.release();
      }
    }
    const [switched, replay] = await Promise.all(requests);
    expect(switched!.statusCode, switched!.body).toBe(200);
    expect(replay!.statusCode, replay!.body).toBe(200);
    expect(replay!.json()).toEqual(switched!.json());
    const after = await snapshot(f);
    expect(after.schedules[0].status).toBe('CANCELLED');
    expect(after.jobs[0].state).toBe('cancelled');
    expect(after.jobs[0].completed_on).toBe(after.schedules[0].cancelled_at);
    expect(after.switch_receipts).toHaveLength(1);
    expect(after.switch_audits).toHaveLength(1);
  });

  const dispatchMigration = '100_caregiver_followup_dispatch.sql';
  const primarySwitchMigration = '081_phase4_primary_switch_followups.sql';
  const memoryPolicyMigration = '082_family_memory_reader_policy_currentness.sql';
  const familyAllianceEvidenceMigration = '094_family_alliance_assertion_bodies.sql';
  const migrationLedger = async () => (await admin.query<{ row: { filename: string } }>(
    'SELECT to_jsonb(m) AS row FROM schema_migrations m ORDER BY filename',
  )).rows;

  async function expectOnlyPrimarySwitchMigrationAdded(previousLedger: Awaited<ReturnType<typeof migrationLedger>>) {
    expect(previousLedger.some(({ row }) => row.filename === primarySwitchMigration)).toBe(false);
    const appliedLedger = await migrationLedger();
    expect(appliedLedger.filter(({ row }) => row.filename !== primarySwitchMigration)).toEqual(previousLedger);
    expect(appliedLedger.filter(({ row }) => row.filename === primarySwitchMigration)).toEqual([{
      row: expect.objectContaining({
        filename: primarySwitchMigration,
        content_checksum: createHash('sha256').update(readFileSync(join('db/migrations', primarySwitchMigration))).digest('hex'),
        checksum_origin: 'APPLIED',
        applied_at: expect.any(String),
        checksum_bound_at: expect.any(String),
      }),
    }]);
    return appliedLedger;
  }

  async function withPredecessor(
    run: (runScript: (script: string, migrationsDir?: string) => Promise<{ stdout: string; stderr: string }>) => Promise<void>,
    installedSuccessor?: typeof memoryPolicyMigration | typeof dispatchMigration,
  ) {
    const database = `p4sw_${randomUUID().replaceAll('-', '')}`;
    const predecessor = mkdtempSync(join(tmpdir(), 'p4sw-predecessor-'));
    const upgrade = join(predecessor, 'upgrade');
    mkdirSync(upgrade);
    const original = connections();
    const deadline = AbortSignal.timeout(installedSuccessor === dispatchMigration ? 85_000 : 36_000);
    const env = { ...process.env };
    for (const key of ['DATABASE_URL', 'MIGRATION_DATABASE_URL', 'TEST_ADMIN_DATABASE_URL']) {
      const url = new URL(env[key]!);
      url.pathname = `/${database}`;
      env[key] = url.toString();
    }
    env['CAREGIVER_DRAFT_COMMIT_PROVISIONING_DATABASE_URL'] = env['TEST_ADMIN_DATABASE_URL'];
    env['PROFESSIONAL_KNOWLEDGE_COMMIT_PROVISIONING_DATABASE_URL'] = env['TEST_ADMIN_DATABASE_URL'];

    const runScript = (script: string, migrationsDir = upgrade) =>
      runNode(process.execPath, [script], { env: { ...env, MIGRATIONS_DIR: migrationsDir }, signal: deadline, timeout: 12_000 });

    const maintenance = new pg.Client({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'],
      connectionTimeoutMillis: 5_000, statement_timeout: 8_000 });
    let created = false;
    try {
      await maintenance.connect();
      await maintenance.query(`CREATE DATABASE "${database}" OWNER xiaoshuyin_migrator`);
      created = true;
      // The CI G1 database has this setting. A separately created database
      // does not inherit it and would otherwise compile each protected query.
      await maintenance.query(`ALTER DATABASE "${database}" SET jit TO off`);
      await maintenance.query(`ALTER DATABASE "${database}" SET statement_timeout TO '8s'`);
      const extensionAdmin = new pg.Client({ connectionString: env['TEST_ADMIN_DATABASE_URL'], connectionTimeoutMillis: 5_000 });
      await extensionAdmin.connect();
      try {
        await extensionAdmin.query('CREATE EXTENSION IF NOT EXISTS vector');
      } finally {
        await extensionAdmin.end();
      }
      const allMigrations = readdirSync('db/migrations').filter(file => file.endsWith('.sql'));
      expect(allMigrations).toContain(primarySwitchMigration);
      expect(allMigrations).toContain(familyAllianceEvidenceMigration);
      if (installedSuccessor) expect(allMigrations).toContain(installedSuccessor);
      // The current HTTP runtime needs the Evidence schema from 094 on both
      // sides of the independent 081 migration edge.
      for (const file of allMigrations.filter(file =>
        installedSuccessor === dispatchMigration ? file <= dispatchMigration :
          file <= primarySwitchMigration || file === installedSuccessor || file === familyAllianceEvidenceMigration
      )) {
        const source = join('db/migrations', file);
        cpSync(source, join(upgrade, file));
        if (file !== (installedSuccessor === dispatchMigration ? dispatchMigration : primarySwitchMigration)) {
          cpSync(source, join(predecessor, file));
        }
      }
      await runScript('scripts/db-migrate.mjs', predecessor);
      for (const key of ['professional-knowledge-commit', 'caregiver-draft-commit']) {
        await runNode(process.execPath, [`db/operations/provision-${key}-key.mjs`, 'install'],
          { env, signal: deadline, timeout: 8_000 });
      }
      predecessorSignal = deadline;
      await connect(env);
      const { rows: [{ jit }] } = await pool.query('SHOW jit');
      expect(jit).toBe('off');
      await run(runScript);
    } finally {
      const scratch = connections();
      ({ app, api, base, admin, pool, migrator, policyIds } = original);
      predecessorSignal = undefined;
      predecessorIntervention = undefined;
      try {
        if (scratch.app !== original.app) await disconnect(scratch, false);
      } finally {
        try {
          if (created) await maintenance.query(`DROP DATABASE "${database}"`);
        } finally {
          await maintenance.end();
          rmSync(predecessor, { recursive: true, force: true });
        }
      }
    }
  }

  async function withFollowupWorker(run: (service: pg.Pool) => Promise<void>) {
    const role = 'followup_' + randomUUID().replaceAll('-', '');
    const url = new URL(process.env['TEST_ADMIN_DATABASE_URL']!);
    const database = (await admin.query('SELECT current_database() AS name')).rows[0].name;
    expect(database).toMatch(/^p4sw_[0-9a-f]{32}$/);
    url.pathname = '/' + database;
    url.username = role;
    url.password = randomUUID();
    await admin.query(`CREATE ROLE "${role}" LOGIN NOINHERIT NOBYPASSRLS PASSWORD '${url.password}'`);
    const service = new pg.Pool({ connectionString: url.toString(), connectionTimeoutMillis: 4000 });
    try {
      await admin.query(`GRANT USAGE ON SCHEMA caregiver_dispatch TO "${role}";
        GRANT EXECUTE ON FUNCTION caregiver_dispatch.claim(), caregiver_dispatch.settle() TO "${role}"`);
      await expect(consumeCaregiverFollowup(service)).rejects.toMatchObject({ cause: { code: '42501' } });
      await admin.query('INSERT INTO caregiver_dispatch.workers VALUES ($1::regrole)', [role]);
      for (const sql of ['SELECT * FROM pgboss.job', 'SELECT * FROM caregiver_dispatch.intents',
        'SELECT * FROM caregiver_dispatch.attempts', 'SELECT caregiver_dispatch.require_worker()']) {
        await expect(service.query(sql)).rejects.toMatchObject({ code: '42501' });
      }
      await expect(consumeCaregiverFollowup(pool)).rejects.toMatchObject({ cause: { code: '42501' } });
      await run(service);
    } finally {
      await service.end();
      await admin.query(`DROP OWNED BY "${role}"; DROP ROLE "${role}"`);
    }
  }

  async function dueFollowup() {
    const f = await activeFixture();
    const state = await snapshot(f);
    expect(state.jobs).toHaveLength(1);
    expect(state.schedules).toHaveLength(1);
    const id = state.jobs[0].id;
    const schedule = state.schedules[0];
    // Age only this synthetic schedule and its matching job after HTTP activation.
    // No replacement producer or clock override enters the claim or final gate.
    const changed = await admin.query(`WITH due AS (
      UPDATE public.case_followup_schedules SET due_at=clock_timestamp()-interval '1 second'
      WHERE id=$1 AND status='SCHEDULED' AND schedule_revision=$2 RETURNING due_at)
      UPDATE pgboss.job SET start_after=due.due_at FROM due
      WHERE name='caregiver-followup' AND id=$3 AND state='created'`, [schedule.id,schedule.schedule_revision,id]);
    expect(changed.rowCount).toBe(1);
    return { f, id, schedule: (await snapshot(f)).schedules[0] };
  }

  async function dispatchSnapshot(id: string) {
    return (await admin.query(`SELECT j.state AS job, a.id, a.state, a.reason,
        (SELECT count(*)::int FROM test_followup.receipt r WHERE r.attempt_id=a.id) AS observations
      FROM pgboss.job j JOIN caregiver_dispatch.intents i ON i.job_id=j.id
      JOIN caregiver_dispatch.attempts a ON a.intent_id=i.id
      WHERE j.name='caregiver-followup' AND j.id=$1`, [id])).rows;
  }

  async function raceFollowupAuthority(service: pg.Pool, workerFirst: boolean) {
    const { f, id, schedule } = await dueFollowup();
    expect((await service.query('SELECT caregiver_dispatch.claim() AS claimed')).rows[0].claimed).toBe(true);
    const first = await (workerFirst ? service : admin).connect();
    const second = await (workerFirst ? admin : service).connect();
    const disable = "UPDATE accounts SET status='DISABLED',session_epoch=session_epoch+1 WHERE id=$1";
    const settle = 'SELECT caregiver_dispatch.settle() AS state';
    try {
      await first.query('BEGIN');
      const { rows: [{ pid }] } = await first.query('SELECT pg_backend_pid() AS pid');
      const { rows: [{ login }] } = await second.query('SELECT session_user AS login');
      if (workerFirst) expect((await first.query(settle)).rows[0].state).toBe('BLOCKED');
      else expect((await first.query(disable,[f.manager.accountId])).rowCount).toBe(1);
      const pending = workerFirst ? second.query(disable,[f.manager.accountId]) : second.query(settle);
      try {
        await waitForBlockedBackend(pid,login);
        expect((await dispatchSnapshot(id))[0].state).toBe('CREATED');
      } finally {
        await first.query('COMMIT');
        expect((await pending).rowCount).toBe(1);
      }
      expect(await dispatchSnapshot(id)).toMatchObject([{ state:'BLOCKED', job:'cancelled',
        reason:workerFirst?'NO_CHANNEL':'RECIPIENT_UNAVAILABLE',observations:0 }]);
      expect((await snapshot(f)).schedules[0]).toEqual(schedule);
    } finally {
      first.release(true);
      second.release(true);
    }
  }

  it.each([false, true])('binds CONTINUE feedback to its exact review checkpoint (new feedback %s)', async newFeedback => {
    await withPredecessor(async runScript => {
      await runScript('scripts/db-migrate.mjs');
      await withFollowupWorker(async service => {
        const f = await activeFixture(true, undefined, true);
        owners.cases.get(f.caseId)!.feedbackPlan = { id: f.plan.id, contentHash: f.plan.contentHash };
        const report = async (version: number) => {
          const response = await request({ method: 'POST', url: `/api/v1/cases/${f.caseId}/checkins`,
            headers: versionHeaders(f, version), payload: { clientSubmissionId: randomUUID(), planVersionId: f.plan.id,
              executionState: 'UNKNOWN', barriers: [], observedChanges: [], newConcerns: [], sourceRefs: [] } });
          expect(response.statusCode, response.body).toBe(201);
          return response.json().id;
        };
        const previous = await report(f.caseVersion);
        const reviews = `/api/v1/cases/${f.caseId}/reviews`;
        const opened = await request({ method: 'POST', url: reviews, headers: versionHeaders(f, f.caseVersion),
          payload: { operation: 'OPEN', planVersionId: f.plan.id } });
        expect(opened.statusCode, opened.body).toBe(200);
        const review = opened.json();
        expect(review.checkinRefs).toEqual([{ type: 'CHECKIN', id: previous }]);
        const dueAt = new Date(Date.now() + 2500).toISOString();
        const completed = await request({ method: 'POST', url: reviews, headers: versionHeaders(f, review.caseVersion),
          payload: { operation: 'COMPLETE', planVersionId: f.plan.id, review: { id: review.id, version: 1 },
            requestedNextAction: 'CONTINUE', rationale: '本人按原计划继续，效果未知。',
            sourceRefs: [{ type: 'DIALOGUE_MESSAGE', id: f.messageId }], nextReview: { dueAt, timezone: 'Asia/Shanghai' } } });
        expect(completed.statusCode, completed.body).toBe(200);
        const receipt = completed.json();
        expect(receipt.checkinRefs).toEqual(review.checkinRefs);
        if (newFeedback) expect(await report(receipt.caseVersion)).not.toBe(previous);
        const before = await snapshot(f);
        const schedule = before.schedules.find((s: {schedule_revision: number}) => s.schedule_revision === 2);
        expect(schedule).toMatchObject({ review_id: review.id, review_version: 2, status: 'SCHEDULED' });
        const job = before.jobs.find((j: {data: {scheduleId: string}}) => j.data.scheduleId === schedule.id);
        await admin.query('SELECT pg_sleep_until($1::timestamptz)', [dueAt]);
        expect(await consumeCaregiverFollowup(service)).toBe(newFeedback ? 'CANCELLED' : 'BLOCKED');
        const { rows } = await admin.query(`SELECT a.reason, j.state FROM caregiver_dispatch.attempts a
          JOIN caregiver_dispatch.intents i ON i.id=a.intent_id
          JOIN pgboss.job j ON j.id=i.job_id AND j.name='caregiver-followup'
          WHERE i.job_id=$1 AND i.schedule_id=$2 AND i.revision=2`, [job.id, schedule.id]);
        expect(rows).toEqual([{ reason: newFeedback ? 'FEEDBACK_RECORDED' : 'NO_CHANNEL', state: 'cancelled' }]);
        expect((await snapshot(f)).schedules).toEqual(before.schedules);
        expect(await consumeCaregiverFollowup(service)).toBe('IDLE');
      });
    }, dispatchMigration);
  }, 90_000);

  it('upgrades 099 and settles exact due follow-ups under a restricted login without sending', async () => {
    await withPredecessor(async runScript => {
      const previous = await migrationLedger();
      expect(previous.at(-1)?.row.filename).toBe('099_data_rights_own_message_scope.sql');
      await admin.query(`CREATE FUNCTION public.fail_dispatch_ledger() RETURNS trigger LANGUAGE plpgsql AS $f$
        BEGIN RAISE EXCEPTION 'TEST_ONLY_DISPATCH_LEDGER'; END $f$;
        CREATE TRIGGER fail_dispatch_ledger BEFORE INSERT ON schema_migrations
        FOR EACH ROW WHEN (NEW.filename='${dispatchMigration}') EXECUTE FUNCTION public.fail_dispatch_ledger()`);
      await expect(runScript('scripts/db-migrate.mjs')).rejects.toThrow(/TEST_ONLY_DISPATCH_LEDGER/);
      expect(await migrationLedger()).toEqual(previous);
      expect((await admin.query("SELECT to_regnamespace('caregiver_dispatch') AS schema")).rows[0].schema).toBeNull();
      await admin.query('DROP TRIGGER fail_dispatch_ledger ON schema_migrations; DROP FUNCTION public.fail_dispatch_ledger()');
      await runScript('scripts/db-migrate.mjs');
      const applied = await migrationLedger();
      expect(applied.slice(0,-1)).toEqual(previous);
      expect(applied.at(-1)?.row).toMatchObject({ filename: dispatchMigration,
        content_checksum: createHash('sha256').update(readFileSync(join('db/migrations',dispatchMigration))).digest('hex') });
      await runScript('scripts/db-migrate.mjs');
      expect(await migrationLedger()).toEqual(applied);
      // An isolated observer records a local receipt only. The real command
      // always reports BLOCKED for a current schedule without a real channel.
      await admin.query(`CREATE SCHEMA test_followup;
        CREATE TABLE test_followup.permission (
          job_id uuid PRIMARY KEY, revoked boolean NOT NULL DEFAULT false,
          expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '1 minute',
          quiet boolean NOT NULL DEFAULT false, limited boolean NOT NULL DEFAULT false);
        CREATE TABLE test_followup.receipt (attempt_id uuid PRIMARY KEY);
        CREATE FUNCTION test_followup.observe() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
        SET search_path=pg_catalog,pg_temp AS $f$
        BEGIN
          INSERT INTO test_followup.receipt
          SELECT NEW.id FROM test_followup.permission p JOIN caregiver_dispatch.intents i ON i.job_id=p.job_id
          WHERE i.id=NEW.intent_id AND NOT p.revoked AND NOT p.quiet AND NOT p.limited
            AND p.expires_at>clock_timestamp();
          RETURN NEW;
        END $f$;
        REVOKE ALL ON FUNCTION test_followup.observe() FROM PUBLIC;
        CREATE TRIGGER observe AFTER UPDATE ON caregiver_dispatch.attempts FOR EACH ROW
          WHEN (NEW.reason='NO_CHANNEL') EXECUTE FUNCTION test_followup.observe()`);
      await withFollowupWorker(async service => {
        const claim = async () => (await service.query('SELECT caregiver_dispatch.claim() AS claimed')).rows[0].claimed;
        await raceFollowupAuthority(service,true);
        await raceFollowupAuthority(service,false);
        const future = await activeFixture();
        expect(await claim()).toBe(false);
        expect((await snapshot(future)).jobs[0].state).toBe('created');
        for (const scenario of ['allowed','permission-revoked','account-disabled','primary-switched',
          'expired','quiet','frequency','feedback','absent','ambiguous','stale','rollback'] as const) {
          const { f, id, schedule } = await dueFollowup();
          if (scenario === 'allowed') {
            await admin.query("UPDATE pgboss.job SET start_after=start_after-interval '1 microsecond' WHERE name='caregiver-followup' AND id=$1",[id]);
            expect(await claim()).toBe(false);
            await admin.query("UPDATE pgboss.job SET start_after=start_after+interval '1 microsecond' WHERE name='caregiver-followup' AND id=$1",[id]);
            await admin.query("UPDATE pgboss.queue SET paused_on=clock_timestamp() WHERE name='caregiver-followup'");
            expect(await claim()).toBe(false);
            await admin.query("UPDATE pgboss.queue SET paused_on=NULL WHERE name='caregiver-followup'");
            for (const invalid of [{scheduleId:schedule.id,scheduleRevision:schedule.schedule_revision+1},
              {scheduleId:randomUUID(),scheduleRevision:schedule.schedule_revision},
              {scheduleId:schedule.id,scheduleRevision:schedule.schedule_revision,extra:true}]) {
              await admin.query("UPDATE pgboss.job SET data=$2::jsonb WHERE name='caregiver-followup' AND id=$1", [id, invalid]);
              expect(await claim()).toBe(false);
            }
            await admin.query("UPDATE pgboss.job SET data=$2::jsonb WHERE name='caregiver-followup' AND id=$1",
              [id,{scheduleId:schedule.id,scheduleRevision:schedule.schedule_revision}]);
          }
          expect((await Promise.all([claim(),claim()])).sort()).toEqual([false,true]);
          const [pending] = await dispatchSnapshot(id);
          expect(pending).toMatchObject({state:'CREATED',job:'active',observations:0});
          if (scenario !== 'absent') await admin.query('INSERT INTO test_followup.permission(job_id) VALUES ($1)', [id]);
          if (scenario === 'primary-switched') await switchAway(f,await createCandidate(f));
          if (scenario === 'account-disabled') {
            expect((await admin.query("UPDATE accounts SET status='DISABLED',session_epoch=session_epoch+1 WHERE id=$1",
              [f.manager.accountId])).rowCount).toBe(1);
          }
          if (scenario === 'feedback') {
            owners.cases.get(f.caseId)!.feedbackPlan = { id: f.plan.id, contentHash: f.plan.contentHash };
            const report = await request({method:'POST',url:`/api/v1/cases/${f.caseId}/checkins`,
              headers:versionHeaders(f,f.caseVersion),payload:{clientSubmissionId:randomUUID(),planVersionId:f.plan.id,
                executionState:'UNKNOWN',barriers:[],observedChanges:[],newConcerns:[],sourceRefs:[]}});
            expect(report.statusCode,report.body).toBe(201);
          }
          if (['permission-revoked','expired','quiet','frequency'].includes(scenario)) {
            const edited = await admin.query(`UPDATE test_followup.permission SET revoked=$2='permission-revoked',
              quiet=$2='quiet', limited=$2='frequency',
              expires_at=CASE WHEN $2='expired' THEN clock_timestamp() ELSE expires_at END WHERE job_id=$1`, [id,scenario]);
            expect(edited.rowCount).toBe(1);
          }
          if (scenario === 'ambiguous') {
            await admin.query("UPDATE caregiver_dispatch.attempts SET state='DISPATCHING', expires_at=clock_timestamp() WHERE id=$1",
              [pending.id]);
          }
          if (scenario === 'stale') {
            await admin.query("UPDATE pgboss.job SET retry_count=retry_count+1 WHERE name='caregiver-followup' AND id=$1", [id]);
          }
          if (scenario === 'rollback') {
            await admin.query(`CREATE FUNCTION test_followup.suppress() RETURNS trigger LANGUAGE plpgsql AS $f$
              BEGIN RETURN NULL; END $f$;
              CREATE TRIGGER suppress BEFORE UPDATE ON caregiver_dispatch.attempts
                FOR EACH ROW EXECUTE FUNCTION test_followup.suppress()`);
            await expect(consumeCaregiverFollowup(service)).rejects.toMatchObject({ cause: { message: 'FOLLOWUP_ATTEMPT_FENCE_LOST' } });
            expect(await dispatchSnapshot(id)).toEqual([pending]);
            await admin.query('DROP TRIGGER suppress ON caregiver_dispatch.attempts');
          }
          if (scenario === 'absent') {
            const blocker = await admin.connect();
            try {
              await blocker.query('BEGIN');
              await blocker.query('SELECT id FROM cases WHERE id=$1 FOR UPDATE',[f.caseId]);
              await expect(consumeCaregiverFollowup(service)).rejects.toMatchObject({ cause:{ code:'55P03' } });
              expect(await dispatchSnapshot(id)).toEqual([pending]);
            } finally {
              await blocker.query('ROLLBACK');
              blocker.release();
            }
          }
          const expected = scenario === 'primary-switched' || scenario === 'feedback' ? 'CANCELLED' :
            scenario === 'ambiguous' ? 'OUTCOME_UNKNOWN' : 'BLOCKED';
          const results = await Promise.all([consumeCaregiverFollowup(service),consumeCaregiverFollowup(service)]);
          expect(results.sort()).toEqual([expected,'IDLE'].sort());
          expect(await consumeCaregiverFollowup(service)).toBe('IDLE');
          expect(await claim()).toBe(false);
          const observations = await dispatchSnapshot(id);
          expect(observations).toHaveLength(1);
          expect(observations[0]).toMatchObject({id:pending.id,state:expected,
            job:scenario==='stale'?'active':'cancelled',observations:['allowed','rollback'].includes(scenario)?1:0});
          const after = (await snapshot(f)).schedules[0];
          if (scenario === 'primary-switched') expect(after.status).toBe('CANCELLED');
          else expect(after).toEqual(schedule);
          recordObservation('dispatch-' + scenario,observations[0]);
        }
      });
    },dispatchMigration);
  }, 90_000);

  it('classifies four owner-created historical states before mutation, rolls back corrupt and write-failed upgrades, and replays with zero changes', async () => {
    await withPredecessor(async runScript => {
      // Families have independent owner transactions. Build their HTTP
      // histories together, preserving the sequential commands within each Family.
      const [neverSwitched, demotedHistory, returnedHistory, firstActivationHistory] = await Promise.allSettled([
        activeFixture(),
        (async () => {
          const stillDemoted = await activeFixture();
          const targetId = await createCandidate(stillDemoted);
          const demoted = await switchAway(stillDemoted, targetId);
          const sameFamilyOtherCase = await activeFixture(true, {
            manager: stillDemoted.manager, familyId: stillDemoted.familyId, childId: stillDemoted.childId,
            caseId: targetId, caseVersion: demoted.primary.version,
          });
          return { stillDemoted, sameFamilyOtherCase };
        })(),
        (async () => {
          const switchedBack = await activeFixture();
          const switchedBackTarget = await createCandidate(switchedBack);
          const former = await switchAway(switchedBack, switchedBackTarget);
          await switchBack(switchedBack, switchedBackTarget, former.primary.version);
          return { switchedBack, switchedBackTarget, former };
        })(),
        (async () => {
          const draft = await activeFixture(false);
          expect((await snapshot(draft)).schedules).toBeNull();
          const draftTarget = await createCandidate(draft);
          const afterDraftDemotion = await switchAway(draft, draftTarget);
          const newBasis = await switchBack(draft, draftTarget, afterDraftDemotion.primary.version);
          const newActivation = await activatePlan(draft, newBasis);
          expect(newActivation.statusCode, newActivation.body).toBe(200);
          return { draft, afterDraftDemotion, newActivation };
        })(),
      ] as const);
      if (neverSwitched.status === 'rejected' || demotedHistory.status === 'rejected'
        || returnedHistory.status === 'rejected' || firstActivationHistory.status === 'rejected') {
        const failures = [neverSwitched, demotedHistory, returnedHistory, firstActivationHistory]
          .flatMap(result => result.status === 'rejected' ? [result.reason] : []);
        if (failures.length === 1) throw failures[0];
        const summaries = failures.map(failure => failure instanceof Error ? failure.message : String(failure));
        throw new AggregateError(failures, `Could not build predecessor Case histories: ${summaries.join(' | ')}`);
      }
      const { stillDemoted, sameFamilyOtherCase } = demotedHistory.value;
      const { switchedBack, switchedBackTarget, former } = returnedHistory.value;
      const { draft, afterDraftDemotion, newActivation } = firstActivationHistory.value;

      const fixtures = [neverSwitched.value, stillDemoted, switchedBack, draft, sameFamilyOtherCase];
      const readStates = () => Promise.all(fixtures.map(snapshot));
      const stillDemotedSchedule = (await snapshot(stillDemoted)).schedules[0];
      await admin.query("UPDATE case_followup_schedules SET due_at=clock_timestamp()-interval '1 day' WHERE id=$1", [stillDemotedSchedule.id]);
      const before = await readStates();
      for (const state of before) {
        expect(state.schedules[0].status).toBe('SCHEDULED');
        expect(state.jobs[0].state).toBe('created');
      }
      const oldRevoke = former.previousPrimary.version as number;
      expect(oldRevoke).toBeGreaterThan(switchedBack.caseVersion);
      expect(afterDraftDemotion.previousPrimary.version).toBeLessThan(newActivation.json().caseVersion);

      const previousLedger = await migrationLedger();
      const runMigration = () => runScript('scripts/db-migrate.mjs');
      async function expectFailedUpgrade(message: string) {
        await expect(runMigration()).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining(message) });
        expect(await migrationLedger()).toEqual(previousLedger);
        const { rows: [catalog] } = await admin.query(`SELECT
          to_regprocedure('app.consume_primary_switch_followups()') AS consumer,
          to_regprocedure('app.cancel_primary_switch_followups(uuid,uuid,uuid[])') AS helper,
          EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='cases_primary_switch_followups') AS trigger`);
        expect(catalog).toEqual({ consumer: null, helper: null, trigger: false });
      }

      const oldSchedule = before[2].schedules[0];
      const validation = await admin.query('SELECT validation_basis FROM app.caregiver_plan_version_validation WHERE plan_version_id=$1',
        [switchedBack.plan.id]);
      const originalBasis = validation.rows[0].validation_basis;
      try {
        for (const invalid of [null, String(originalBasis.caseVersion), 6.5, 2_147_483_648]) {
          await admin.query('UPDATE app.caregiver_plan_version_validation SET validation_basis=$2 WHERE plan_version_id=$1',
            [switchedBack.plan.id, { ...originalBasis, caseVersion: invalid }]);
          await expectFailedUpgrade(`Case ${switchedBack.caseId}, Schedule ${oldSchedule.id}`);
          expect(await readStates()).toEqual(before);
        }
      } finally {
        await admin.query('UPDATE app.caregiver_plan_version_validation SET validation_basis=$2 WHERE plan_version_id=$1',
          [switchedBack.plan.id, originalBasis]);
      }
      const { rows: [revoke] } = await admin.query(
        "SELECT *,occurred_at::text AS occurred_at_exact FROM public.case_events WHERE case_id=$1 AND event_type='CASE_PRIMARY_REVOKED'",
        [switchedBack.caseId],
      );
      const mutateRevoke = (metadata: object) => admin.query('UPDATE public.case_events SET metadata=$2 WHERE id=$1', [revoke.id, metadata]);
      try {
        for (const invalid of [switchedBack.caseVersion, 2_147_483_648]) {
          await mutateRevoke({ ...revoke.metadata, version: invalid });
          const corrupted = await readStates();
          await expectFailedUpgrade(`Case ${switchedBack.caseId}, Schedule ${oldSchedule.id}`);
          expect(await readStates()).toEqual(corrupted);
        }
      } finally {
        await mutateRevoke(revoke.metadata);
      }
      const insertEvent = (id: string) => admin.query(`INSERT INTO public.case_events
        (id, family_id, case_id, actor_account_id, event_type, metadata, occurred_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, revoke.family_id, revoke.case_id, revoke.actor_account_id, revoke.event_type, revoke.metadata, revoke.occurred_at_exact]);
      const duplicateId = randomUUID();
      await insertEvent(duplicateId);
      try {
        const corrupted = await readStates();
        await expectFailedUpgrade(`Case ${switchedBack.caseId}, Schedule ${oldSchedule.id}`);
        expect(await readStates()).toEqual(corrupted);
      } finally {
        await admin.query('DELETE FROM public.case_events WHERE id=$1', [duplicateId]);
      }
      await admin.query('DELETE FROM public.case_events WHERE id=$1', [revoke.id]);
      try {
        const corrupted = await readStates();
        await expectFailedUpgrade(`Case ${switchedBack.caseId}, Schedule ${oldSchedule.id}`);
        expect(await readStates()).toEqual(corrupted);

        const assignment = await admin.query(`SELECT e.id, to_jsonb(e) AS record FROM public.case_events e
          WHERE family_id=$1 AND case_id=$2 AND event_type='CASE_PRIMARY_ASSIGNED'
            AND metadata->>'previousPrimaryCaseId'=$3`, [switchedBack.familyId, switchedBackTarget, switchedBack.caseId]);
        expect(assignment.rowCount).toBe(1);
        const { rows: [switchAudit] } = await admin.query(`SELECT id, to_jsonb(a) AS record FROM public.business_audit_events a
          WHERE family_id=$1 AND resource_id=$2 AND event_type='CASE_PRIMARY_SWITCHED'
            AND metadata->>'previousPrimaryCaseId'=$3`, [switchedBack.familyId, switchedBackTarget, switchedBack.caseId]);
        expect(switchAudit.record.metadata.previousVersion).toBe(oldRevoke);
        await admin.query('DELETE FROM public.business_audit_events WHERE id=$1', [switchAudit.id]);
        try {
          const partiallyMissing = await readStates();
          await expectFailedUpgrade(`Case ${switchedBack.caseId}, Schedule ${oldSchedule.id}`);
          expect(await readStates()).toEqual(partiallyMissing);
        } finally {
          await admin.query(`INSERT INTO public.business_audit_events
            SELECT restored.* FROM jsonb_populate_record(NULL::public.business_audit_events, $1) restored`,
          [switchAudit.record]);
        }

        const assignedEvent = assignment.rows[0];
        await admin.query('DELETE FROM public.case_events WHERE id=$1', [assignedEvent.id]);
        try {
          await admin.query("UPDATE public.business_audit_events SET metadata=metadata-'targetCaseId' WHERE id=$1",
            [switchAudit.id]);
          const malformedAudit = await readStates();
          await expectFailedUpgrade(`Case ${switchedBack.caseId}, Schedule ${oldSchedule.id}`);
          expect(await readStates()).toEqual(malformedAudit);
        } finally {
          await admin.query('UPDATE public.business_audit_events SET metadata=$2 WHERE id=$1',
            [switchAudit.id, switchAudit.record.metadata]);
          await admin.query(`INSERT INTO public.case_events
            SELECT restored.* FROM jsonb_populate_record(NULL::public.case_events, $1) restored`,
          [assignedEvent.record]);
        }
      } finally {
        await insertEvent(revoke.id);
      }
      const removeFault = await installFault('pgboss.job', 'UPDATE OF state',
        `NEW.id = '${before[2].jobs[0].id}'::uuid AND NEW.state = 'cancelled'`);
      try {
        await expectFailedUpgrade('TEST_ONLY phase 4 switch injected failure');
        expect(await readStates()).toEqual(before);
      } finally {
        await removeFault();
      }

      const upgraded = await runMigration();
      expect(upgraded.stdout).toContain('Migration complete: 1 new');
      const appliedLedger = await expectOnlyPrimarySwitchMigrationAdded(previousLedger);
      const after = await readStates();
      for (const index of [0, 3, 4]) expect(after[index]).toEqual(before[index]);
      for (const index of [1, 2]) {
        const { schedules, jobs, ...unchanged } = after[index];
        const { schedules: previousSchedules, jobs: previousJobs, ...expectedUnchanged } = before[index];
        expect(unchanged).toEqual(expectedUnchanged);
        expect(schedules).toEqual([{ ...previousSchedules[0], status: 'CANCELLED', cancelled_at: expect.any(String) }]);
        expect(jobs).toEqual([{ ...previousJobs[0], state: 'cancelled', completed_on: schedules[0].cancelled_at }]);
      }

      const replay = await runMigration();
      expect(replay.stdout).toContain('Migration complete: 0 new');
      expect(await migrationLedger()).toEqual(appliedLedger);
      expect(await readStates()).toEqual(after);
      const caseNames = ['never-switched', 'still-demoted-overdue', 'returned-old-schedule', 'returned-first-activation', 'different-case-same-family'];
      recordObservation('populated-predecessor-upgrade', {
        legacyLedgerRows: previousLedger.length, appliedLedgerRows: appliedLedger.length,
        newlyAppliedOnReplay: 0, oldActivationCaseVersion: switchedBack.caseVersion, oldRevokeCaseVersion: oldRevoke,
        firstActivationCaseVersion: newActivation.json().caseVersion,
        firstActivationPriorRevoke: afterDraftDemotion.previousPrimary.version,
        cases: caseNames.map((caseState, i) => ({ caseState, before: followupState(before[i]), after: followupState(after[i]) })),
      });
    });
  }, 45_000);

  it('preserves the already-installed 082 ledger row when applying and replaying 081', async () => {
    await withPredecessor(async runScript => {
      const f = await activeFixture();
      await switchAway(f, await createCandidate(f));
      const before = await snapshot(f);
      expect(before.schedules[0].status).toBe('SCHEDULED');
      expect(before.jobs[0].state).toBe('created');
      const previousLedger = await migrationLedger();
      expect(previousLedger.some(({ row }) => row.filename === memoryPolicyMigration)).toBe(true);

      const upgraded = await runScript('scripts/db-migrate.mjs');
      expect(upgraded.stdout).toContain('Migration complete: 1 new');
      const appliedLedger = await expectOnlyPrimarySwitchMigrationAdded(previousLedger);
      const after = await snapshot(f);
      expect(after.schedules[0].status).toBe('CANCELLED');
      expect(after.jobs[0].state).toBe('cancelled');

      const replay = await runScript('scripts/db-migrate.mjs');
      expect(replay.stdout).toContain('Migration complete: 0 new');
      expect(await migrationLedger()).toEqual(appliedLedger);
      expect(await snapshot(f)).toEqual(after);
    }, memoryPolicyMigration);
  }, 45_000);

});
