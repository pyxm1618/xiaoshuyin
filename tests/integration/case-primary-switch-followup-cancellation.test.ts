import { goalFixtureRaw, recordGoalFixtureObservation, withGoalFixtureObservation } from '../support/goal-v3-observation-fixture.js';
import { buildIntakeFixtureApp, readIntakePublicationRef } from '../support/intake-publication.js';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
    const baseGoal = {
        operation: 'SAVE', clarification: {"statementVersion":"PERSONAL_GOAL_V2","intent":"OBSERVABLE_CHANGE","observableChange":"改变本人的晚间回应并保护必要联系。","reduction":"NO","protections":{"sleep":{"kind":"PROVIDED","index":1,"condition":"Usual bedtime stays unchanged.","caregiverAction":"I stop my own prompt before bedtime.","observation":"Record usual bedtime."},"necessaryLearningOrContact":{"kind":"PROVIDED","index":2,"condition":"Necessary learning and family contact stay available.","caregiverAction":"I keep essential access available.","observation":"Check whether an essential contact or task was missed."},"familyConflict":{"kind":"PROVIDED","index":3,"condition":"Pause discussion when disagreement escalates.","caregiverAction":"I pause my own discussion when conflict increases.","observation":"Record whether we stopped the discussion as agreed."}}} as const, problemFormulationId: formulation.id, problemFormulationVersion: formulation.version,
        baselineRefs: [{ type: 'DIALOGUE_MESSAGE' as const, id: message.json().id }], targetDescription: '改变本人的晚间回应并保护必要联系。',
        observationMethod: '记录睡眠、冲突和本人回应。', observationWindow: '14天', protectiveConditions: ['保护必要学习和家庭联系。', 'Usual bedtime stays unchanged.', 'Necessary learning and family contact stay available.', 'Pause discussion when disagreement escalates.'],
        parentActions: ['本人使用一次平静提示。'], reviewPoint: '约定日期复盘。', dependencyRefs: formulation.dependencyRefs, participantResponsibilities: []
    };
    const save = (body: object, v: number) => request({ method: 'POST', url: `/api/v1/cases/${caseId}/goals`,
      headers: { ...commandHeaders(manager.token), 'if-match': `"case-v${v}"` }, payload: body });
    let saved;
    if (predecessorSignal) {
      // Historical upgrade checks require the entire 120 intent table to stay
      // empty. Use the other real path: author a draft, record 003's current
      // observation, read its pending selection and explicitly adopt it.
      const draft = await save({ ...baseGoal, clarification: { statementVersion: 'PERSONAL_GOAL_V3', adoption: 'DRAFT' } }, scene.caseVersion);
      expect(draft.statusCode, draft.body).toBe(201);
      const { caseVersion: v, goalId, goalVersion } = draft.json();
      const recorded = await request({ method: 'POST', url: `/api/v1/cases/${caseId}/messages`,
        headers: { ...commandHeaders(manager.token), 'if-match': `"case-v${v}"` }, payload: {
          mode: 'CURRENT_GOAL_OBSERVATION', expectedCaseVersion: v, formulationId: formulation.id, formulationVersion: formulation.version,
          goalId, goalVersion, content: goalFixtureRaw, selection: { action: 'RECORD_IF_NONE' } } });
      expect(recorded.statusCode, recorded.body).toBe(201);
      const pending = await request({ url: `/api/v1/cases/${caseId}/goals/current?observationForGoalId=${goalId}&observationForGoalVersion=${goalVersion}&observationKind=PENDING`,
        headers: auth(manager.token) });
      expect(pending.statusCode, pending.body).toBe(200);
      const selected = pending.json().ownCurrentObservation;
      expect(selected).toMatchObject({ state: 'AVAILABLE', kind: 'PENDING', messageId: recorded.json().id, content: goalFixtureRaw,
        goalVersion, proof: { selectionToken: expect.any(String) } });
      saved = await save({ ...withGoalFixtureObservation(baseGoal, recorded.json()), currentObservationSelection: {
        action: 'ADOPT_PENDING', goalId, goalVersion, expectedSelectionToken: selected.proof.selectionToken } }, v);
    } else {
      const observation = await recordGoalFixtureObservation(api, { token: manager.token, caseId, caseVersion: scene.caseVersion,
        formulationId: formulation.id, formulationVersion: formulation.version });
      saved = await save(withGoalFixtureObservation(baseGoal, observation), scene.caseVersion);
    }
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
  const firstGoalBaselineIntentMigration = '120_goal_baseline_message_intent.sql';
  const goalClarificationMigration = '125_common_core_goal_explicit_clarification.sql';
  const goalObservationMigration = '126_common_core_goal_observable_life_change.sql';
  // Current 003 observations require 099's original own-message rights check.
  // 089 and 092 are its real schema prerequisites, not stand-in functions.
  const observationRightsPrerequisites = [
    '089_data_rights_request_intake.sql', '092_data_rights_scope_review_claim.sql', '099_data_rights_own_message_scope.sql',
  ];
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
      expect(allMigrations).toContain(firstGoalBaselineIntentMigration);
      expect(allMigrations).toContain(goalClarificationMigration);
      expect(allMigrations).toContain(goalObservationMigration);
      if (installedSuccessor) expect(allMigrations).toContain(installedSuccessor);
      // The current HTTP runtime needs Evidence 094 on both sides of the 081
      // edge and the 120 binding reader even for ordinary Goal SAVE. Install
      // the actual empty-intent runtime prerequisite on both sides; neither
      // the 081/082 edge nor the independent 099 -> 100 edge is moved.
      // The current Goal SAVE also requires the actual 125 version-bound
      // clarification column/guard. Keep that real runtime prerequisite on
      // both sides; never bypass the formal current Goal confirmation gate.
      // Both sides also run today's live Digital Use Goal SAVE/CONFIRM.
      // Install its actual V3 gate; 126 is not part of the historical edge.
      for (const file of allMigrations.filter(file =>
        file === firstGoalBaselineIntentMigration || file === goalClarificationMigration || file === goalObservationMigration ||
        observationRightsPrerequisites.includes(file) ||
        (installedSuccessor === dispatchMigration ? file <= dispatchMigration :
          file <= primarySwitchMigration || file === installedSuccessor || file === familyAllianceEvidenceMigration)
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
      const intentPrerequisite = (await migrationLedger()).filter(({ row }) => row.filename === firstGoalBaselineIntentMigration);
      expect(intentPrerequisite).toEqual([{ row: expect.objectContaining({
        filename: firstGoalBaselineIntentMigration,
        content_checksum: createHash('sha256').update(readFileSync(join('db/migrations', firstGoalBaselineIntentMigration))).digest('hex'),
        checksum_origin: 'APPLIED',
      }) }]);
      const clarificationPrerequisite = (await migrationLedger()).filter(({ row }) => row.filename === goalClarificationMigration);
      expect(clarificationPrerequisite).toEqual([{ row: expect.objectContaining({
        filename: goalClarificationMigration,
        content_checksum: createHash('sha256').update(readFileSync(join('db/migrations', goalClarificationMigration))).digest('hex'),
        checksum_origin: 'APPLIED',
      }) }]);
      expect((await admin.query(`SELECT data_type FROM information_schema.columns
        WHERE table_schema='public' AND table_name='goals' AND column_name='clarification'`)).rows)
        .toEqual([{ data_type: 'jsonb' }]);
      const observationPrerequisite = (await migrationLedger()).filter(({ row }) => row.filename === goalObservationMigration);
      expect(observationPrerequisite).toEqual([{ row: expect.objectContaining({
        filename: goalObservationMigration,
        content_checksum: createHash('sha256').update(readFileSync(join('db/migrations', goalObservationMigration))).digest('hex'),
        checksum_origin: 'APPLIED',
      }) }]);
      const emptyIntents = async () => (await admin.query('SELECT count(*)::integer AS count FROM app.goal_baseline_message_intents')).rows;
      expect(await emptyIntents()).toEqual([{ count: 0 }]);
      await run(runScript);
      expect((await migrationLedger()).filter(({ row }) => row.filename === goalObservationMigration)).toEqual(observationPrerequisite);
      expect((await migrationLedger()).filter(({ row }) => row.filename === firstGoalBaselineIntentMigration)).toEqual(intentPrerequisite);
      expect((await migrationLedger()).filter(({ row }) => row.filename === goalClarificationMigration)).toEqual(clarificationPrerequisite);
      expect(await emptyIntents()).toEqual([{ count: 0 }]);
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

  async function withFollowupWorker(
    run: (service: pg.Pool, worker: { url: string; role: string }) => Promise<void>,
    beforeRegister?: (worker: { url: string; role: string }) => Promise<void>,
  ) {
    const role = 'followup_' + randomUUID().replaceAll('-', '');
    const url = new URL(process.env['TEST_ADMIN_DATABASE_URL']!);
    const database = (await admin.query('SELECT current_database() AS name')).rows[0].name;
    expect(database).toMatch(/^p4sw_[0-9a-f]{32}$/);
    url.pathname = '/' + database;
    url.username = role;
    url.password = randomUUID();
    await admin.query(`CREATE ROLE "${role}" LOGIN NOINHERIT NOBYPASSRLS PASSWORD '${url.password}'`);
    const workerUrl = url.toString();
    const service = new pg.Pool({ connectionString: workerUrl, connectionTimeoutMillis: 4000 });
    try {
      await admin.query(`GRANT USAGE ON SCHEMA caregiver_dispatch TO "${role}";
        GRANT EXECUTE ON FUNCTION caregiver_dispatch.claim(), caregiver_dispatch.settle() TO "${role}"`);
      await expect(consumeCaregiverFollowup(service)).rejects.toMatchObject({ cause: { code: '42501' } });
      if (beforeRegister) await beforeRegister({ url: workerUrl, role });
      await admin.query('INSERT INTO caregiver_dispatch.workers VALUES ($1::regrole)', [role]);
      for (const sql of ['SELECT * FROM pgboss.job', 'SELECT * FROM caregiver_dispatch.intents',
        'SELECT * FROM caregiver_dispatch.attempts', 'SELECT caregiver_dispatch.require_worker()']) {
        await expect(service.query(sql)).rejects.toMatchObject({ code: '42501' });
      }
      await expect(consumeCaregiverFollowup(pool)).rejects.toMatchObject({ cause: { code: '42501' } });
      await run(service, { url: workerUrl, role });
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

  async function prepareContinueReview(newFeedback: boolean) {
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
    return { f, before, schedule, job };
  }

  it.each([false, true])('binds CONTINUE feedback to its exact review checkpoint (new feedback %s)', async newFeedback => {
    await withPredecessor(async runScript => {
      await runScript('scripts/db-migrate.mjs');
      await withFollowupWorker(async service => {
        const { f, before, schedule, job } = await prepareContinueReview(newFeedback);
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
      expect(previous.slice(-4).map(({ row }) => row.filename)).toEqual([
        '099_data_rights_own_message_scope.sql', firstGoalBaselineIntentMigration, goalClarificationMigration, goalObservationMigration,
      ]);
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
      expect(applied.slice(-5).map(({ row }) => row.filename)).toEqual([
        '099_data_rights_own_message_scope.sql', dispatchMigration, firstGoalBaselineIntentMigration, goalClarificationMigration, goalObservationMigration,
      ]);
      expect(applied.filter(({ row }) => row.filename !== dispatchMigration)).toEqual(previous);
      expect(applied.filter(({ row }) => row.filename === dispatchMigration)).toEqual([{
        row: expect.objectContaining({ filename: dispatchMigration,
          content_checksum: createHash('sha256').update(readFileSync(join('db/migrations',dispatchMigration))).digest('hex') }),
      }]);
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

  const WORKER_ENTRY_URL = new URL('../../apps/server/api/src/worker/caregiver-followup.ts', import.meta.url);
  const WORKER_ENTRY_PATH = fileURLToPath(WORKER_ENTRY_URL);
  const WORKER_APP_PREFIX = 'followup-worker-';

  type ProcessOutcome = { code: number | null; signal: NodeJS.Signals | null };

  interface WorkerProcessHandle {
    child: ChildProcess;
    pid: number;
    appName: string;
    stdout: () => string;
    stderr: () => string;
    waitExit: (timeoutMs?: number) => Promise<ProcessOutcome>;
    waitForLog: (pattern: RegExp, timeoutMs?: number) => Promise<void>;
    stop: (signal: 'SIGINT' | 'SIGTERM', timeoutMs?: number) => Promise<ProcessOutcome>;
    killAndWait: (timeoutMs?: number) => Promise<ProcessOutcome>;
    cleanup: () => Promise<void>;
  }

  function summarizeWorkerOutput(out: string, err: string): string {
    const lines = `${out}\n${err}`.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const safe = lines.filter(line => /^followup-worker [a-z-]+(?: [A-Z0-9_]+)?$/.test(line)).slice(-6);
    return `events=[${safe.join('; ')}] redactedLines=${lines.length - safe.length}`;
  }

  async function withCleanups<T>(body: (defer: (fn: () => Promise<void>) => void) => Promise<T>): Promise<T> {
    const cleanups: Array<() => Promise<void>> = [];
    const defer = (fn: () => Promise<void>) => { cleanups.push(fn); };
    let primaryError: unknown;
    let hasPrimary = false;
    let result!: T;
    try {
      result = await body(defer);
    } catch (err) {
      primaryError = err;
      hasPrimary = true;
    }
    const cleanupErrors: unknown[] = [];
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      try {
        await cleanups[i]!();
      } catch (err) {
        cleanupErrors.push(err);
      }
    }
    if (hasPrimary) {
      if (cleanupErrors.length > 0) {
        throw new AggregateError([primaryError, ...cleanupErrors], 'Test failed with cleanup errors');
      }
      throw primaryError;
    }
    if (cleanupErrors.length === 1) throw cleanupErrors[0];
    if (cleanupErrors.length > 1) throw new AggregateError(cleanupErrors, 'Multiple cleanup errors');
    return result;
  }

  function spawnNodeProcess(args: string[], env: Record<string, string | undefined>): WorkerProcessHandle {
    const cleanEnv: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(env)) {
      if (value !== undefined) cleanEnv[key] = value;
    }
    const child = spawn(process.execPath, args, {
      env: cleanEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (!child.pid) throw new Error('Failed to spawn Node child process');
    const pid = child.pid;
    const appName = `${WORKER_APP_PREFIX}${pid}`;
    let out = '';
    let err = '';
    let exited = false;
    let closed = false;
    const waiters: Array<() => void> = [];
    const notify = () => {
      for (const fn of waiters.splice(0, waiters.length)) fn();
    };
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      out += chunk;
      notify();
    });
    child.stderr?.on('data', (chunk: string) => {
      err += chunk;
      notify();
    });
    child.once('exit', () => {
      exited = true;
      notify();
    });
    const closedPromise = new Promise<ProcessOutcome>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => {
        exited = true;
        closed = true;
        notify();
        resolve({ code, signal });
      });
    });

    const waitExit = async (timeoutMs = 8_000) => {
      const ac = new AbortController();
      try {
        return await Promise.race([
          closedPromise,
          waitForClock(timeoutMs, undefined, { signal: ac.signal }).then(() => {
            throw new Error(`Node child PID ${pid} did not close within ${timeoutMs}ms (${summarizeWorkerOutput(out, err)})`);
          }),
        ]);
      } finally {
        ac.abort();
      }
    };

    const waitForLog = async (pattern: RegExp, timeoutMs = 8_000) => {
      const deadline = performance.now() + timeoutMs;
      while (!pattern.test(out) && !pattern.test(err)) {
        if (closed) {
          throw new Error(`Worker closed before matching ${pattern} (${summarizeWorkerOutput(out, err)})`);
        }
        const remaining = Math.floor(deadline - performance.now());
        if (remaining <= 0) {
          throw new Error(`Timed out waiting for ${pattern} (${summarizeWorkerOutput(out, err)})`);
        }
        await Promise.race([
          new Promise<void>(resolve => { waiters.push(resolve); }),
          waitForClock(Math.min(100, remaining)),
        ]);
      }
    };

    const stop = async (signal: 'SIGINT' | 'SIGTERM', timeoutMs = 8_000) => {
      if (!exited) child.kill(signal);
      return waitExit(timeoutMs);
    };

    const killAndWait = async (timeoutMs = 8_000) => {
      if (!exited) child.kill('SIGKILL');
      return waitExit(timeoutMs);
    };

    const cleanup = async () => {
      if (!closed) {
        if (!exited) child.kill('SIGKILL');
        await waitExit(5_000);
      }
    };

    return {
      child,
      pid,
      appName,
      stdout: () => out,
      stderr: () => err,
      waitExit,
      waitForLog,
      stop,
      killAndWait,
      cleanup,
    };
  }

  function spawnWorkerProcess(env: Record<string, string | undefined>): WorkerProcessHandle {
    return spawnNodeProcess([WORKER_ENTRY_PATH], env);
  }

  async function waitForWorkerConnections(role: string, expectedCount: number, appName?: string, timeoutMs = 8_000) {
    const deadline = performance.now() + timeoutMs;
    do {
      const { rows } = appName
        ? await admin.query(
          `SELECT count(*)::int AS active FROM pg_stat_activity
           WHERE datname=current_database() AND usename=$1 AND application_name=$2`,
          [role, appName],
        )
        : await admin.query(
          `SELECT count(*)::int AS active FROM pg_stat_activity
           WHERE datname=current_database() AND usename=$1`,
          [role],
        );
      if (rows[0]?.active === expectedCount) return;
      await nextPoll();
    } while (performance.now() < deadline);
    throw new Error(`Worker connection count (${appName ?? 'role-total'}) did not reach ${expectedCount} within ${timeoutMs}ms`);
  }

  function spawnTrackedWorker(
    defer: (fn: () => Promise<void>) => void,
    worker: { url: string; role: string },
  ) {
    const proc = spawnWorkerProcess({ DATABASE_URL: worker.url });
    defer(() => waitForWorkerConnections(worker.role, 0, proc.appName));
    defer(() => proc.cleanup());
    return proc;
  }

  async function waitForBlockedWorkersByChain(blockerPid: number, role: string, appNames: string[], timeoutMs = 8_000) {
    const deadline = performance.now() + timeoutMs;
    do {
      const { rows } = await admin.query(
        `WITH RECURSIVE chain(pid) AS (
           SELECT $1::int
           UNION
           SELECT a.pid FROM pg_stat_activity a
           JOIN chain c ON c.pid = ANY(pg_blocking_pids(a.pid))
           WHERE a.datname = current_database()
         )
         SELECT a.pid, a.application_name
         FROM pg_stat_activity a
         JOIN chain c ON c.pid = a.pid
         WHERE a.datname = current_database()
           AND a.usename = $2
           AND a.application_name = ANY($3::text[])
         ORDER BY a.application_name`,
        [blockerPid, role, appNames],
      );
      const matched = new Set(rows.map(r => r.application_name as string));
      if (appNames.every(name => matched.has(name))) {
        return rows as Array<{ pid: number; application_name: string }>;
      }
      await nextPoll();
    } while (performance.now() < deadline);
    throw new Error(`Workers [${appNames.join(', ')}] were not all blocked on chain from PID ${blockerPid}`);
  }

  async function queryFollowupRecord(jobId: string) {
    return (await admin.query(
      `SELECT j.state AS job_state, i.id AS intent_id, a.id AS attempt_id, a.state, a.reason, a.settled_at
       FROM pgboss.job j
       LEFT JOIN caregiver_dispatch.intents i ON i.job_id = j.id
       LEFT JOIN caregiver_dispatch.attempts a ON a.intent_id = i.id
       WHERE j.name = 'caregiver-followup' AND j.id = $1`,
      [jobId],
    )).rows as Array<{
      job_state: string;
      intent_id: string | null;
      attempt_id: string | null;
      state: string | null;
      reason: string | null;
      settled_at: Date | null;
    }>;
  }

  async function waitForFollowupSettled(jobId: string, timeoutMs = 8_000) {
    const deadline = performance.now() + timeoutMs;
    do {
      const rows = await queryFollowupRecord(jobId);
      if (rows.length === 1 && rows[0]?.settled_at !== null && rows[0]?.state !== null) {
        return rows[0];
      }
      await nextPoll();
    } while (performance.now() < deadline);
    throw new Error(`Followup job ${jobId} did not settle within ${timeoutMs}ms`);
  }

  async function ageFollowupDue(scheduleId: string, scheduleRevision: number, jobId: string) {
    const changed = await admin.query(
      `WITH due AS (
         UPDATE public.case_followup_schedules s SET due_at=clock_timestamp()-interval '1 second'
         WHERE s.id=$1 AND s.status='SCHEDULED' AND s.schedule_revision=$2
         RETURNING s.due_at, to_jsonb(s) AS schedule)
       UPDATE pgboss.job SET start_after=due.due_at FROM due
       WHERE name='caregiver-followup' AND id=$3 AND state='created'
       RETURNING due.schedule`,
      [scheduleId, scheduleRevision, jobId],
    );
    expect(changed.rowCount).toBe(1);
    expect(changed.rows).toHaveLength(1);
    return changed.rows[0].schedule;
  }

  async function lockCaseRow(caseId: string) {
    const client = await admin.connect();
    let released = false;
    const release = async () => {
      if (released) return;
      released = true;
      let rollbackErr: unknown;
      try {
        await client.query('ROLLBACK');
      } catch (err) {
        rollbackErr = err;
      } finally {
        client.release(rollbackErr !== undefined);
      }
      if (rollbackErr !== undefined) throw rollbackErr;
    };
    try {
      await client.query('BEGIN');
      const pidRow = await client.query('SELECT pg_backend_pid() AS pid');
      const locked = await client.query('SELECT id FROM public.cases WHERE id=$1 FOR UPDATE', [caseId]);
      expect(locked.rowCount).toBe(1);
      return { pid: pidRow.rows[0].pid as number, release };
    } catch (err) {
      try {
        await release();
      } catch (rollbackErr) {
        throw new AggregateError([err, rollbackErr], 'Failed to lock case row and rollback');
      }
      throw err;
    }
  }

  async function acquireTrackedBarrier(defer: (fn: () => Promise<void>) => void, caseId: string) {
    const barrier = await lockCaseRow(caseId);
    defer(() => barrier.release());
    return barrier;
  }

  async function withIsolatedWorker(
    run: (service: pg.Pool, worker: { url: string; role: string }) => Promise<void>,
    beforeRegister?: (worker: { url: string; role: string }) => Promise<void>,
  ) {
    await withPredecessor(async runScript => {
      await runScript('scripts/db-migrate.mjs');
      let workerRole: string | undefined;
      await withCleanups(async defer => {
        defer(async () => {
          if (workerRole) await waitForWorkerConnections(workerRole, 0);
        });
        await withFollowupWorker(async (service, worker) => {
          workerRole = worker.role;
          await run(service, worker);
        }, beforeRegister ? async worker => {
          workerRole = worker.role;
          await beforeRegister(worker);
        } : undefined);
      });
    }, dispatchMigration);
  }

  it('rejects invalid config, unauthorized worker, and handles empty/not-due/due isolated process lifecycle', async () => {
    const validRole = `followup_${'a'.repeat(32)}`;
    const validDb = `p4sw_${'b'.repeat(32)}`;
    const invalidCases: Array<{ label: string; env: Record<string, string | undefined>; expected: string }> = [
      { label: 'missing-url', env: {}, expected: 'CONFIG_MISSING_DATABASE_URL' },
      { label: 'pg-env-override', env: { DATABASE_URL: `postgres://${validRole}:synthetic-pass@127.0.0.1:5432/${validDb}`, PGHOST: '127.0.0.1' }, expected: 'CONFIG_PG_ENV_FORBIDDEN' },
      { label: 'non-loopback', env: { DATABASE_URL: `postgres://${validRole}:synthetic-pass@example.invalid:5432/${validDb}` }, expected: 'CONFIG_NON_LOOPBACK_HOST' },
      { label: 'missing-port', env: { DATABASE_URL: `postgres://${validRole}:synthetic-pass@127.0.0.1/${validDb}` }, expected: 'CONFIG_PORT_REQUIRED' },
      { label: 'with-options', env: { DATABASE_URL: `postgres://${validRole}:synthetic-pass@127.0.0.1:5432/${validDb}?sslmode=disable` }, expected: 'CONFIG_OPTIONS_FORBIDDEN' },
      { label: 'with-fragment', env: { DATABASE_URL: `postgres://${validRole}:synthetic-pass@127.0.0.1:5432/${validDb}#frag` }, expected: 'CONFIG_OPTIONS_FORBIDDEN' },
      { label: 'app-role-rejected', env: { DATABASE_URL: `postgres://xiaoshuyin_app:synthetic-pass@127.0.0.1:5432/${validDb}` }, expected: 'CONFIG_ROLE_NOT_ALLOWED' },
      { label: 'migrator-role-rejected', env: { DATABASE_URL: `postgres://xiaoshuyin_migrator:synthetic-pass@127.0.0.1:5432/${validDb}` }, expected: 'CONFIG_ROLE_NOT_ALLOWED' },
      { label: 'shared-db-rejected', env: { DATABASE_URL: `postgres://${validRole}:synthetic-pass@127.0.0.1:5432/postgres` }, expected: 'CONFIG_DATABASE_NOT_ALLOWED' },
    ];

    for (const item of invalidCases) {
      await withCleanups(async defer => {
        const proc = spawnWorkerProcess(item.env);
        defer(() => proc.cleanup());
        const exited = await proc.waitExit();
        expect(exited.code, item.label).toBe(1);
        expect(exited.signal, item.label).toBeNull();
        const stderr = proc.stderr();
        expect(stderr, item.label).toContain(`followup-worker error ${item.expected}`);
        expect(stderr.includes('synthetic-pass'), item.label).toBe(false);
        expect(stderr.includes('127.0.0.1'), item.label).toBe(false);
        expect(stderr.includes('example.invalid'), item.label).toBe(false);
        expect(stderr.includes(validRole), item.label).toBe(false);
      });
    }

    // Both static import and dynamic argv[1] import must have zero side effects.
    const importChecks: Array<{ label: string; args: string[] }> = [
      {
        label: 'static-import',
        args: ['--input-type=module', '-e', `import { consumeCaregiverFollowup } from ${JSON.stringify(WORKER_ENTRY_URL.href)}; if (typeof consumeCaregiverFollowup !== 'function') process.exit(2);`],
      },
      {
        label: 'dynamic-argv1-import',
        args: ['--input-type=module', '-e', `const mod = await import(process.argv[1]); if (typeof mod.consumeCaregiverFollowup !== 'function') process.exit(2);`, WORKER_ENTRY_PATH],
      },
    ];
    for (const check of importChecks) {
      await withCleanups(async defer => {
        const proc = spawnNodeProcess(check.args, {});
        defer(() => proc.cleanup());
        const exited = await proc.waitExit();
        expect(exited, check.label).toEqual({ code: 0, signal: null });
        expect(proc.stdout(), check.label).toBe('');
        expect(proc.stderr(), check.label).toBe('');
      });
    }

    await withIsolatedWorker(async (_service, worker) => {
      // Empty queue + SIGINT stops cleanly with zero leaked connections.
      await withCleanups(async defer => {
        const emptyProc = spawnTrackedWorker(defer, worker);
        await emptyProc.waitForLog(/followup-worker started/);
        await waitForWorkerConnections(worker.role, 1, emptyProc.appName);
        const exited = await emptyProc.stop('SIGINT');
        expect(exited).toEqual({ code: 0, signal: null });
        expect(emptyProc.stdout()).toContain('followup-worker signal SIGINT');
        expect(emptyProc.stdout()).toContain('followup-worker stopped SIGINT');
        recordObservation('process-empty-sigint', { code: exited.code, signal: 'SIGINT' });
      });

      // Not-due job must remain untouched while process runs and stops on SIGINT.
      const notDueCase = await activeFixture();
      const notDueBefore = await snapshot(notDueCase);
      expect(notDueBefore.jobs).toHaveLength(1);
      expect(notDueBefore.schedules).toHaveLength(1);
      const notDueJobId = notDueBefore.jobs[0].id as string;
      await withCleanups(async defer => {
        const notDueProc = spawnTrackedWorker(defer, worker);
        await notDueProc.waitForLog(/followup-worker started/);
        await waitForWorkerConnections(worker.role, 1, notDueProc.appName);
        const exited = await notDueProc.stop('SIGINT');
        expect(exited).toEqual({ code: 0, signal: null });
        expect(await queryFollowupRecord(notDueJobId)).toEqual([{
          job_state: 'created',
          intent_id: null,
          attempt_id: null,
          state: null,
          reason: null,
          settled_at: null,
        }]);
        expect((await snapshot(notDueCase)).schedules).toEqual(notDueBefore.schedules);
        recordObservation('process-not-due', { code: exited.code, jobState: 'created', intents: 0 });
      });

      // Due job with no channel settles as BLOCKED/NO_CHANNEL without mutating its post-aging schedule.
      const agedSchedule = await ageFollowupDue(
        notDueBefore.schedules[0].id,
        notDueBefore.schedules[0].schedule_revision,
        notDueJobId,
      );
      await withCleanups(async defer => {
        const dueProc = spawnTrackedWorker(defer, worker);
        const settled = await waitForFollowupSettled(notDueJobId);
        expect(settled).toMatchObject({ job_state: 'cancelled', state: 'BLOCKED', reason: 'NO_CHANNEL' });
        expect((await snapshot(notDueCase)).schedules).toEqual([agedSchedule]);
        const exited = await dueProc.stop('SIGTERM');
        expect(exited).toEqual({ code: 0, signal: null });
        recordObservation('process-due-blocked', { code: exited.code, state: settled.state, reason: settled.reason, jobState: settled.job_state });
      });
    }, async worker => {
      // Reuse the fixture's unregistered temporary worker role before INSERT INTO workers to prove 42501 refusal.
      const parsed = new URL(worker.url);
      await withCleanups(async defer => {
        const unregProc = spawnTrackedWorker(defer, worker);
        const exited = await unregProc.waitExit();
        expect(exited).toEqual({ code: 1, signal: null });
        const stderr = unregProc.stderr();
        expect(stderr).toContain('followup-worker error DB_NOT_AUTHORIZED');
        expect(stderr.includes(worker.role)).toBe(false);
        expect(stderr.includes(parsed.password)).toBe(false);
        expect(stderr.includes(parsed.hostname)).toBe(false);
        recordObservation('process-unregistered-42501', { code: exited.code, category: 'DB_NOT_AUTHORIZED' });
      });
    });
  }, 90_000);

  it('drains in-flight settlement on SIGTERM without claiming a second due job', async () => {
    await withIsolatedWorker(async (_service, worker) => {
      const first = await dueFollowup();
      const second = await activeFixture();
      const secondSnap = await snapshot(second);
      const secondJobId = secondSnap.jobs[0].id as string;

      await withCleanups(async defer => {
        const barrier = await acquireTrackedBarrier(defer, first.f.caseId);
        const proc = spawnTrackedWorker(defer, worker);
        await waitForBlockedWorkersByChain(barrier.pid, worker.role, [proc.appName]);
        const agedSecondSchedule = await ageFollowupDue(
          secondSnap.schedules[0].id,
          secondSnap.schedules[0].schedule_revision,
          secondJobId,
        );
        proc.child.kill('SIGTERM');
        await proc.waitForLog(/followup-worker signal SIGTERM/);
        // Duplicate SIGTERM while draining must be ignored and not hijack shutdown.
        proc.child.kill('SIGTERM');
        await barrier.release();
        const exited = await proc.waitExit();
        expect(exited).toEqual({ code: 0, signal: null });
        expect(proc.stdout().match(/followup-worker signal SIGTERM/g)).toHaveLength(1);
        expect(proc.stdout()).toContain('followup-worker stopped SIGTERM');

        const firstAfter = await queryFollowupRecord(first.id);
        expect(firstAfter).toHaveLength(1);
        expect(firstAfter[0]).toMatchObject({ job_state: 'cancelled', state: 'BLOCKED', reason: 'NO_CHANNEL' });
        expect(firstAfter[0]?.settled_at).not.toBeNull();
        expect(await queryFollowupRecord(secondJobId)).toEqual([{
          job_state: 'created',
          intent_id: null,
          attempt_id: null,
          state: null,
          reason: null,
          settled_at: null,
        }]);
        expect((await snapshot(first.f)).schedules).toEqual([first.schedule]);
        expect((await snapshot(second)).schedules).toEqual([agedSecondSchedule]);
        recordObservation('process-inflight-sigterm', { code: exited.code, firstState: firstAfter[0]?.state, secondJobState: 'created' });
      });
    });
  }, 90_000);

  it('recovers stranded CREATED attempt after real SIGKILL before claiming new due work', async () => {
    await withIsolatedWorker(async (_service, worker) => {
      const first = await dueFollowup();
      const second = await activeFixture();
      const secondSnap = await snapshot(second);
      const secondJobId = secondSnap.jobs[0].id as string;

      // Real SIGKILL while blocked in settlement; hold barrier until orphaned PG backend rolls back and disconnects.
      await withCleanups(async defer => {
        const crashBarrier = await acquireTrackedBarrier(defer, first.f.caseId);
        const crashedProc = spawnTrackedWorker(defer, worker);
        await waitForBlockedWorkersByChain(crashBarrier.pid, worker.role, [crashedProc.appName]);
        const killed = await crashedProc.killAndWait();
        expect(killed).toEqual({ code: null, signal: 'SIGKILL' });
        await waitForWorkerConnections(worker.role, 0, crashedProc.appName);
        await crashBarrier.release();
      });

      const strandedRows = await queryFollowupRecord(first.id);
      expect(strandedRows).toHaveLength(1);
      expect(strandedRows[0]).toMatchObject({ job_state: 'active', state: 'CREATED', reason: null, settled_at: null });
      const strandedIntentId = strandedRows[0]!.intent_id;
      const strandedAttemptId = strandedRows[0]!.attempt_id;

      // Age second job and re-lock first case; fresh OS process must settle stranded first attempt before claiming second.
      const agedSecondSchedule = await ageFollowupDue(
        secondSnap.schedules[0].id,
        secondSnap.schedules[0].schedule_revision,
        secondJobId,
      );
      await withCleanups(async defer => {
        const recoveryBarrier = await acquireTrackedBarrier(defer, first.f.caseId);
        const recoveryProc = spawnTrackedWorker(defer, worker);
        await waitForBlockedWorkersByChain(recoveryBarrier.pid, worker.role, [recoveryProc.appName]);
        recoveryProc.child.kill('SIGTERM');
        await recoveryProc.waitForLog(/followup-worker signal SIGTERM/);
        await recoveryBarrier.release();
        const exited = await recoveryProc.waitExit();
        expect(exited).toEqual({ code: 0, signal: null });
        const recovered = await queryFollowupRecord(first.id);
        expect(recovered).toHaveLength(1);
        expect(recovered[0]).toMatchObject({
          job_state: 'cancelled',
          intent_id: strandedIntentId,
          attempt_id: strandedAttemptId,
          state: 'BLOCKED',
          reason: 'NO_CHANNEL',
        });
        expect(await queryFollowupRecord(secondJobId)).toEqual([{
          job_state: 'created',
          intent_id: null,
          attempt_id: null,
          state: null,
          reason: null,
          settled_at: null,
        }]);
        expect((await snapshot(first.f)).schedules).toEqual([first.schedule]);
        expect((await snapshot(second)).schedules).toEqual([agedSecondSchedule]);
        recordObservation('process-real-sigkill-recovery', {
          killedSignal: 'SIGKILL',
          recoveredState: recovered[0]?.state,
          secondUntouched: true,
        });
      });
    });
  }, 90_000);

  it('settles preset expired DISPATCHING to OUTCOME_UNKNOWN and does not replay across restart', async () => {
    await withIsolatedWorker(async (service, worker) => {
      const preset = await dueFollowup();
      const control = await activeFixture();
      const controlSnap = await snapshot(control);
      const controlJobId = controlSnap.jobs[0].id as string;

      // Only preset is due; claim must bind uniquely to preset.
      const claimed = await service.query('SELECT caregiver_dispatch.claim() AS claimed');
      expect(claimed.rows[0]?.claimed).toBe(true);
      const totalAttempts = await admin.query('SELECT count(*)::int AS total FROM caregiver_dispatch.attempts');
      expect(totalAttempts.rows[0]?.total).toBe(1);
      const presetPendingRows = await queryFollowupRecord(preset.id);
      expect(presetPendingRows).toHaveLength(1);
      const presetPending = presetPendingRows[0]!;
      expect(presetPending).toMatchObject({ job_state: 'active', state: 'CREATED', reason: null, settled_at: null });

      const updated = await admin.query(
        `UPDATE caregiver_dispatch.attempts SET state='DISPATCHING', expires_at=clock_timestamp() WHERE id=$1 AND state='CREATED'`,
        [presetPending.attempt_id],
      );
      expect(updated.rowCount).toBe(1);

      await withCleanups(async defer => {
        const proc1 = spawnTrackedWorker(defer, worker);
        const settled = await waitForFollowupSettled(preset.id);
        expect(settled).toMatchObject({
          job_state: 'cancelled',
          intent_id: presetPending.intent_id,
          attempt_id: presetPending.attempt_id,
          state: 'OUTCOME_UNKNOWN',
          reason: 'UNCONFIRMED_EXPOSURE',
        });
        const exited = await proc1.stop('SIGTERM');
        expect(exited).toEqual({ code: 0, signal: null });
      });

      const beforeRestart = await queryFollowupRecord(preset.id);
      // Age the unrelated control job only after the first worker has stopped and disconnected.
      const agedControlSchedule = await ageFollowupDue(
        controlSnap.schedules[0].id,
        controlSnap.schedules[0].schedule_revision,
        controlJobId,
      );

      await withCleanups(async defer => {
        const proc2 = spawnTrackedWorker(defer, worker);
        const controlSettled = await waitForFollowupSettled(controlJobId);
        expect(controlSettled).toMatchObject({ job_state: 'cancelled', state: 'BLOCKED', reason: 'NO_CHANNEL' });
        const exited = await proc2.stop('SIGTERM');
        expect(exited).toEqual({ code: 0, signal: null });
      });

      expect(await queryFollowupRecord(preset.id)).toEqual(beforeRestart);
      expect((await snapshot(preset.f)).schedules).toEqual([preset.schedule]);
      expect((await snapshot(control)).schedules).toEqual([agedControlSchedule]);
      recordObservation('process-preset-dispatching-unknown', {
        state: beforeRestart[0]?.state,
        reason: beforeRestart[0]?.reason,
        replayedAfterRestart: false,
      });
    });
  }, 90_000);

  it('serializes two competing OS processes on one due job and prevents replay after stopping one', async () => {
    await withIsolatedWorker(async (_service, worker) => {
      const first = await activeFixture();
      const second = await activeFixture();
      const firstSnap = await snapshot(first);
      const secondSnap = await snapshot(second);
      const firstJobId = firstSnap.jobs[0].id as string;
      const secondJobId = secondSnap.jobs[0].id as string;

      await withCleanups(async defer => {
        const barrier = await acquireTrackedBarrier(defer, first.caseId);
        const procA = spawnTrackedWorker(defer, worker);
        const procB = spawnTrackedWorker(defer, worker);
        await Promise.all([
          procA.waitForLog(/followup-worker started/),
          procB.waitForLog(/followup-worker started/),
        ]);
        await Promise.all([
          waitForWorkerConnections(worker.role, 1, procA.appName),
          waitForWorkerConnections(worker.role, 1, procB.appName),
        ]);
        const agedFirstSchedule = await ageFollowupDue(
          firstSnap.schedules[0].id,
          firstSnap.schedules[0].schedule_revision,
          firstJobId,
        );
        await waitForBlockedWorkersByChain(barrier.pid, worker.role, [procA.appName, procB.appName]);
        await barrier.release();

        const settledFirst = await waitForFollowupSettled(firstJobId);
        expect(settledFirst).toMatchObject({ job_state: 'cancelled', state: 'BLOCKED', reason: 'NO_CHANNEL' });
        const firstSnapshotAfter = await queryFollowupRecord(firstJobId);
        expect(firstSnapshotAfter).toHaveLength(1);

        // Stop procA cleanly; then age second job so procB proves a fresh pass without replaying job 1.
        const exitA = await procA.stop('SIGTERM');
        expect(exitA).toEqual({ code: 0, signal: null });
        await waitForWorkerConnections(worker.role, 0, procA.appName);

        const agedSecondSchedule = await ageFollowupDue(
          secondSnap.schedules[0].id,
          secondSnap.schedules[0].schedule_revision,
          secondJobId,
        );
        const settledSecond = await waitForFollowupSettled(secondJobId);
        expect(settledSecond).toMatchObject({ job_state: 'cancelled', state: 'BLOCKED', reason: 'NO_CHANNEL' });

        const exitB = await procB.stop('SIGTERM');
        expect(exitB).toEqual({ code: 0, signal: null });
        expect(await queryFollowupRecord(firstJobId)).toEqual(firstSnapshotAfter);
        expect((await snapshot(first)).schedules).toEqual([agedFirstSchedule]);
        expect((await snapshot(second)).schedules).toEqual([agedSecondSchedule]);
        recordObservation('process-dual-competition', {
          exitA: exitA.code,
          exitB: exitB.code,
          firstState: settledFirst.state,
          secondState: settledSecond.state,
        });
      });

      // Natural unbarriered competition: wait for both processes to finish startup before stopping.
      const natural = await dueFollowup();
      await withCleanups(async defer => {
        const natA = spawnTrackedWorker(defer, worker);
        const natB = spawnTrackedWorker(defer, worker);
        const [, , settledNatural] = await Promise.all([
          natA.waitForLog(/followup-worker started/),
          natB.waitForLog(/followup-worker started/),
          waitForFollowupSettled(natural.id),
        ]);
        expect(settledNatural).toMatchObject({ job_state: 'cancelled', state: 'BLOCKED', reason: 'NO_CHANNEL' });
        const [exitNatA, exitNatB] = await Promise.all([natA.stop('SIGTERM'), natB.stop('SIGTERM')]);
        expect(exitNatA).toEqual({ code: 0, signal: null });
        expect(exitNatB).toEqual({ code: 0, signal: null });
        expect(await queryFollowupRecord(natural.id)).toHaveLength(1);
        expect((await snapshot(natural.f)).schedules).toEqual([natural.schedule]);
        recordObservation('process-dual-natural-competition', {
          exitA: exitNatA.code,
          exitB: exitNatB.code,
          state: settledNatural.state,
        });
      });
    });
  }, 90_000);

  it.each([false, true])('settles CONTINUE followup in a standalone OS process without altering schedules (new feedback %s)', async newFeedback => {
    await withIsolatedWorker(async (_service, worker) => {
      const { f, before, job } = await prepareContinueReview(newFeedback);
      await withCleanups(async defer => {
        const proc = spawnTrackedWorker(defer, worker);
        const settled = await waitForFollowupSettled(job.id);
        expect(settled).toMatchObject({
          job_state: 'cancelled',
          state: newFeedback ? 'CANCELLED' : 'BLOCKED',
          reason: newFeedback ? 'FEEDBACK_RECORDED' : 'NO_CHANNEL',
        });
        expect((await snapshot(f)).schedules).toEqual(before.schedules);
        const exited = await proc.stop('SIGTERM');
        expect(exited).toEqual({ code: 0, signal: null });
        recordObservation(`process-continue-${newFeedback ? 'feedback' : 'no-feedback'}`, {
          code: exited.code,
          state: settled.state,
          reason: settled.reason,
        });
      });
    });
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
