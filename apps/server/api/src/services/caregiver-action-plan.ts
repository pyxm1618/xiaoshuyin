import { createHmac } from 'node:crypto';
import type pg from 'pg';
import type { z } from 'zod';
import { sql } from 'drizzle-orm';
import {
  type CaregiverDraftVersion, CaregiverDraftVersionResponse, type CaregiverInterventionOptions,
  type CaregiverInterventionSelectionRequest, CaregiverInterventionSelectionResponse, type CaregiverPlanProposalRequest,
} from '../../../../../packages/contracts/src/caregiver-action-plan-schemas.js';
import {
  canonicalJson,
  decideOrdinaryProgression,
  getCaseForUpdate,
  getSceneNodeState,
  isProblemFormulationAuthoritativeExecutionBasis,
  lockActiveGoal,
  lockGoalVersion,
  lockCurrentProblemFormulation,
  lockFamilyForPrimaryDecision,
  hashPayload,
  type InterventionEligibilityResult,
} from '@xiaoshuyin/domain';
import { caregiverOwnsDraftBaseline, readExactCaregiverDraft, readCaregiverDraftSelection, latestCaregiverDraftVersion, writeCaregiverDraft } from '../../../../../packages/domain/src/caregiver-action-plan.js';
import { PRODUCTION_DIGITAL_USE_INTERVENTION_INCLUSIONS } from '@xiaoshuyin/scenes/digital-use';
import { getExactInterventionDefinition, lockInterventionDefinitionChain } from '../../../../../packages/domain/src/intervention-definition-repository.js';
import { isKnownAuthorizationDenial, requireFamilyAction } from '../authz.js';
import { withDrizzleIdentityTransaction } from '../db/drizzle-tx.js';
import { requireCurrentFamily } from '../family-context.js';
import { runIdempotentCommandInTransaction } from '../idempotency.js';
import { evaluateCurrentInterventionEligibilityInTransaction, previewCurrentInterventionEligibilityInTransaction, productionInterventionOwnerAdapters, verifyCaregiverCatalogReleaseSet } from './intervention-eligibility.js';

function caseNotFound(): never {
  throw Object.assign(new Error('CASE_NOT_FOUND'), { code: 'CASE_NOT_FOUND', statusCode: 404 });
}

type Unavailable = Extract<CaregiverInterventionOptions, { availability: 'UNAVAILABLE' }>;

export async function listCaregiverInterventionOptions(
  pool: pg.Pool,
  input: {
    actor: { accountId: string; personId: string };
    caseId: string;
  },
): Promise<CaregiverInterventionOptions> {
  return withDrizzleIdentityTransaction<CaregiverInterventionOptions>(
    pool,
    // The row and lifecycle locks protect the decision under READ COMMITTED.
    // The release owner must see retirements that committed before it acquired its chain lock.
    { ...input.actor, purpose: 'SELF_IDENTITY' },
    async (tx, client) => {
      // The Account owner permits this self-only status lock under SELF_IDENTITY.
      const actorAccount = await client.query<{ status: string }>(
        'SELECT status FROM accounts WHERE id=$1 FOR SHARE',
        [input.actor.accountId],
      );
      if (actorAccount.rows[0]?.status !== 'ACTIVE') {
        throw Object.assign(new Error('UNAUTHENTICATED'), { code: 'UNAUTHENTICATED', statusCode: 401 });
      }
      const familyId = await requireCurrentFamily(client, input.actor.personId);
      await tx.execute(sql`SELECT app.set_family_context(${familyId}, ${input.actor.personId}, 'FAMILY_MANAGEMENT')`);
      if (!(await lockFamilyForPrimaryDecision(client, familyId))) caseNotFound();
      try {
        await requireFamilyAction(client, {
          ...input.actor,
          familyId,
          caseId: input.caseId,
          purpose: 'FAMILY_MANAGEMENT',
          action: 'CASE_READ',
          resource: { type: 'CASE', familyId, caseId: input.caseId },
        });
      } catch (error) {
        if (isKnownAuthorizationDenial(error)) caseNotFound();
        throw error;
      }
      const caseRow = await getCaseForUpdate(client, input.caseId);
      if (caseRow === null || caseRow.family_id !== familyId) caseNotFound();

      const base = { caseId: caseRow.id, caseVersion: caseRow.version };
      const unavailable = (
        reasonCode: Unavailable['reasonCode'],
        goal: Unavailable['goal'] = null,
      ): Unavailable => ({ ...base, goal, availability: 'UNAVAILABLE', reasonCode, options: [] });

      const progression = decideOrdinaryProgression(caseRow.status);
      if (!progression.allowed && progression.code === 'SAFETY_HOLD_BLOCKED') {
        return unavailable(progression.code);
      }
      if (!caseRow.is_primary || caseRow.phase !== 'PLANNING' || caseRow.status !== 'OPEN') {
        return unavailable('CASE_NOT_CURRENT');
      }
      const formulation = await lockCurrentProblemFormulation(client, input.caseId);
      if (formulation === null || !isProblemFormulationAuthoritativeExecutionBasis(formulation)) {
        return unavailable('FORMULATION_NOT_CURRENT');
      }
      const goal = await lockActiveGoal(client, input.caseId);
      if (goal === null || goal.confirmation_state !== 'CONFIRMED' || goal.review_state !== 'CURRENT' ||
          goal.problem_formulation_id !== formulation.id ||
          goal.problem_formulation_version !== formulation.version) {
        return unavailable('GOAL_NOT_CURRENT');
      }
      const goalRef = { id: goal.goal_id, version: goal.version };
      const scene = await getSceneNodeState(client, input.caseId, 'A1001', true);
      if (scene === null) return unavailable('SCENE_PACKAGE_UNAVAILABLE', goalRef);
      const releases = PRODUCTION_DIGITAL_USE_INTERVENTION_INCLUSIONS.filter(
        (definition) => definition.scenePackageVersion === scene.scene_package_version,
      );
      if (releases.length === 0) return unavailable('NO_RELEASED_INTERVENTION', goalRef);

      // The release owner's post-lock read must see earlier retirements.
      const isolation = await client.query<{ transaction_isolation: string }>('SHOW transaction_isolation');
      if (isolation.rows[0]?.transaction_isolation !== 'read committed') {
        return unavailable('ELIGIBILITY_UNVERIFIED', goalRef);
      }

      const refs = releases.map(({ definitionId: id, definitionVersion: version, contentHash }) =>
        ({ id, version, contentHash }));
      if (new Set(refs.map(({ id }) => id)).size !== refs.length) {
        return unavailable('ELIGIBILITY_UNVERIFIED', goalRef);
      }
      if (refs.length > 1) {
        const chains = new Set<string>();
        for (const ref of refs) {
          const definition = await getExactInterventionDefinition(client, ref);
          if (!definition || definition.sceneId !== 'DIGITAL_USE') {
            return unavailable('ELIGIBILITY_UNVERIFIED', goalRef);
          }
          chains.add(definition.interventionCode);
        }
        for (const code of [...chains].sort()) {
          await lockInterventionDefinitionChain(client, 'DIGITAL_USE', code);
        }
      }

      const options: Extract<CaregiverInterventionOptions, { availability: 'AVAILABLE' }>['options'] = [];
      const decisions: InterventionEligibilityResult[] = [];
      let unresolved = false;
      for (const ref of refs) {
        const decision = await previewCurrentInterventionEligibilityInTransaction(
          client, { ...input, familyId, definition: ref }, productionInterventionOwnerAdapters,
        );
        if (!decision.allowed) {
          unresolved ||= decision.blockers.some(blocker => blocker.state === 'UNKNOWN');
          continue;
        }
        const definition = await getExactInterventionDefinition(client, ref);
        if (definition === null) return unavailable('ELIGIBILITY_UNVERIFIED', goalRef);
        if (definition.semantic.participation_and_consent_requirements.required_participation_refs.length) continue;
        decisions.push(decision);
        options.push({
          definitionId: definition.id,
          definitionVersion: definition.version,
          contentHash: definition.contentHash,
          interventionCode: definition.interventionCode,
          rationale: definition.semantic.rationale,
        });
      }
      if (options.length === 0) return unresolved
        ? unavailable('ELIGIBILITY_UNVERIFIED', goalRef)
        : { ...base, goal: goalRef, availability: 'NONE_ELIGIBLE', reasonCode: 'ELIGIBILITY_BLOCKED', options: [] };

      if (refs.length > 1 && !(await verifyCaregiverCatalogReleaseSet({
        familyId, caseId: caseRow.id, scenePackageVersion: scene.scene_package_version,
      }, decisions))) return unavailable('ELIGIBILITY_UNVERIFIED', goalRef);
      return { ...base, goal: goalRef, availability: 'AVAILABLE', reasonCode: null, options };
    },
  ).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === '40001') {
      throw Object.assign(new Error('STALE_CASE_VERSION'), { code: 'STALE_CASE_VERSION', statusCode: 409 });
    }
    throw error;
  });
}


async function readAuthorizedDraftGoal(
  client: pg.PoolClient,
  scope: { familyId: string; caseId: string; accountId: string; personId: string },
  ref: { goalId: string; goalVersion: number },
) {
  const goal = await lockGoalVersion(client, { ...ref, caseId: scope.caseId });
  if (goal === null || goal.saved_by_person_id !== scope.personId ||
      goal.confirmed_by_person_id !== scope.personId ||
      !(await caregiverOwnsDraftBaseline(client, scope, goal.baseline_refs))) return null;
  return goal;
}

export function getCaregiverDraftVersion(
  pool: pg.Pool,
  input: { actor: { accountId: string; personId: string }; planVersionId: string },
): Promise<CaregiverDraftVersion> {
  return withDrizzleIdentityTransaction<CaregiverDraftVersion>(
    pool, { ...input.actor, purpose: 'SELF_IDENTITY' }, async (tx, client) => {
      const account = await client.query<{ status: string }>(
        'SELECT status FROM accounts WHERE id=$1 FOR SHARE', [input.actor.accountId],
      );
      if (account.rows[0]?.status !== 'ACTIVE') {
        throw Object.assign(new Error('UNAUTHENTICATED'), { code: 'UNAUTHENTICATED', statusCode: 401 });
      }
      const familyId = await requireCurrentFamily(client, input.actor.personId);
      await tx.execute(sql`SELECT app.set_family_context(${familyId}, ${input.actor.personId}, 'FAMILY_MANAGEMENT')`);
      const plan = await readExactCaregiverDraft(client, {
        id: input.planVersionId, familyId, ownerPersonId: input.actor.personId,
      });
      if (plan === null) caseNotFound();
      const caseId = plan.case_id;
      try {
        await requireFamilyAction(client, {
          ...input.actor, familyId, caseId, purpose: 'FAMILY_MANAGEMENT',
          action: 'CASE_READ', resource: { type: 'CASE', familyId, caseId },
        });
      } catch (error) {
        if (isKnownAuthorizationDenial(error)) caseNotFound();
        throw error;
      }
      const caseRow = await getCaseForUpdate(client, caseId);
      if (caseRow === null || caseRow.family_id !== familyId) caseNotFound();
      return projectCaregiverDraft(client, { ...input.actor, familyId, caseId }, caseRow.version, plan);
    },
  );
}

async function projectCaregiverDraft(
  client: pg.PoolClient,
  scope: { familyId: string; caseId: string; accountId: string; personId: string },
  caseVersion: number,
  plan: NonNullable<Awaited<ReturnType<typeof readExactCaregiverDraft>>>,
): Promise<CaregiverDraftVersion> {
  const { caseId } = scope;
  const goal = await readAuthorizedDraftGoal(client, scope, { goalId: plan.goal_id, goalVersion: plan.goal_version });
  if (goal === null) caseNotFound();

  let predecessorPlanVersionId = null;
  if (plan.predecessor_plan_version_id) {
    const predecessor = await readExactCaregiverDraft(client, {
      id: plan.predecessor_plan_version_id, familyId: scope.familyId, ownerPersonId: scope.personId,
    });
    if (predecessor !== null && predecessor.case_id === caseId &&
        ((predecessor.goal_id === plan.goal_id && predecessor.goal_version === plan.goal_version) ||
        await readAuthorizedDraftGoal(client, scope, {
          goalId: predecessor.goal_id, goalVersion: predecessor.goal_version,
        }))) {
      predecessorPlanVersionId = predecessor.id;
    }
  }

  const base = { caseId, caseVersion };
  const goalRef = { id: plan.goal_id, version: plan.goal_version };
  return {
    ...base, id: plan.id, version: plan.version, contentHash: plan.content_hash,
    predecessorPlanVersionId,
    planFormat: 'ACTION_PLAN', status: 'DRAFT', reviewState: 'NEEDS_REVIEW', ownerPersonId: plan.owner_person_id,
    intervention: {
      ...base, interventionInstanceId: plan.intervention_instance_id, goal: goalRef, reviewState: 'NEEDS_REVIEW',
      release: {
        definitionId: plan.intervention_definition_id,
        definitionVersion: plan.intervention_definition_version,
        contentHash: plan.intervention_definition_hash,
      },
      rationale: plan.intervention_rationale,
    },
    goal: {
      goal: goalRef, formulation: { id: plan.problem_formulation_id, version: plan.problem_formulation_version },
      baselineRefs: goal.baseline_refs, targetDescription: goal.target_description,
      observationMethod: goal.observation_method, observationWindow: goal.observation_window,
      protectiveConditions: goal.protective_conditions, reviewPoint: goal.review_point, reviewState: goal.review_state,
    },
    rationale: plan.rationale, reviewAt: plan.review_at.toISOString(),
    tasks: plan.tasks, followup: null,
    reviewConditions: plan.review_conditions, adjustConditions: plan.adjust_conditions,
    pauseConditions: plan.pause_conditions, safetyConditions: plan.safety_conditions, confirmation: null,
  };
}

type CaregiverCommandInput = {
  actor: { accountId: string; personId: string };
  session: { epoch: number; exp: number };
  caseId: string;
  expectedCaseVersion: number;
  idempotencyKey: string;
};

type SelectionRequest = z.infer<typeof CaregiverInterventionSelectionRequest>;
type ProposalRequest = z.infer<typeof CaregiverPlanProposalRequest>;
type Command =
  | { action: 'CASE_SELECT_INTERVENTION'; code: string; body: SelectionRequest }
  | { action: 'CASE_PROPOSE_PLAN'; body: ProposalRequest };

function draftConflict(code: string): never {
  throw Object.assign(new Error(code), { code, statusCode: 409 });
}

async function prepareCaregiverDraftIntent(
  client: pg.PoolClient,
  scope: { familyId: string; caseId: string; accountId: string; personId: string },
  caseVersion: number,
  goalRef: SelectionRequest['goal'],
  release: SelectionRequest['release'],
  code: string,
  auditDecision = true,
) {
  const isolation = await client.query<{ transaction_isolation: string }>('SHOW transaction_isolation');
  if (isolation.rows[0]?.transaction_isolation !== 'read committed') draftConflict('ELIGIBILITY_UNVERIFIED');

  const formulation = await lockCurrentProblemFormulation(client, scope.caseId);
  if (formulation === null || !isProblemFormulationAuthoritativeExecutionBasis(formulation)) {
    draftConflict('FORMULATION_NOT_CURRENT');
  }
  const activeGoal = await lockActiveGoal(client, scope.caseId);
  if (activeGoal === null || activeGoal.goal_id !== goalRef.id || activeGoal.version !== goalRef.version ||
      activeGoal.confirmation_state !== 'CONFIRMED' || activeGoal.review_state !== 'CURRENT' ||
      activeGoal.problem_formulation_id !== formulation.id ||
      activeGoal.problem_formulation_version !== formulation.version) draftConflict('GOAL_NOT_CURRENT');
  const goal = await readAuthorizedDraftGoal(client, scope, { goalId: goalRef.id, goalVersion: goalRef.version });
  if (goal === null) caseNotFound();

  const scene = await getSceneNodeState(client, scope.caseId, 'A1001', true);
  if (scene === null) draftConflict('SCENE_PACKAGE_UNAVAILABLE');
  const includes = PRODUCTION_DIGITAL_USE_INTERVENTION_INCLUSIONS.filter(
    (entry) => entry.scenePackageVersion === scene.scene_package_version,
  );
  if (includes.filter((entry) =>
    entry.definitionId === release.definitionId && entry.definitionVersion === release.definitionVersion &&
    entry.contentHash === release.contentHash).length !== 1) draftConflict('ELIGIBILITY_UNVERIFIED');

  const definitionRef = { id: release.definitionId, version: release.definitionVersion, contentHash: release.contentHash };
  const evaluate = auditDecision
    ? evaluateCurrentInterventionEligibilityInTransaction
    : previewCurrentInterventionEligibilityInTransaction;
  const eligibilityResult = await evaluate(
    client, { actor: scope, familyId: scope.familyId, caseId: scope.caseId, definition: definitionRef },
    productionInterventionOwnerAdapters,
  );
  if (!eligibilityResult.allowed) draftConflict(eligibilityResult.blockers.some(({ state }) => state === 'UNKNOWN')
    ? 'ELIGIBILITY_UNVERIFIED' : 'ELIGIBILITY_BLOCKED');
  const definition = await getExactInterventionDefinition(client, definitionRef);
  const requirements = definition?.semantic.participation_and_consent_requirements;
  if (definition === null || definition.interventionCode !== code ||
      requirements?.required_participation_refs.length !== 0) draftConflict('ELIGIBILITY_BLOCKED');

  return {
    intent: {
      caseId: scope.caseId, familyId: scope.familyId, caseVersion,
      goalId: goalRef.id, goalVersion: goalRef.version,
      formulationId: formulation.id, formulationVersion: formulation.version,
      definitionId: release.definitionId, definitionVersion: release.definitionVersion, definitionHash: release.contentHash,
      scenePackageVersion: scene.scene_package_version, interventionCode: code,
      eligibilityResult, dependencyRefs: goal.dependency_refs, rationale: definition.semantic.rationale,
    },
    definition,
    goal,
  };
}

type DraftScope = { familyId: string; caseId: string; accountId: string; personId: string };
type DraftBasis = Awaited<ReturnType<typeof prepareCaregiverDraftIntent>>['intent'];
type DraftIntent = DraftBasis & (
  | { kind: 'SELECT_INTERVENTION' }
  | {
      kind: 'PROPOSE_PLAN'; interventionInstanceId: string; version: number;
      predecessorPlanVersionId: string | null;
      tasks: readonly {
        ownerPersonId: string; requiredCollaboratorPersonIds: readonly string[]; action: string;
        triggerOrCadence: string; observationMethod: string; supportOrBarrierPlan: string;
      }[];
      reviewAt: string; reviewConditions: readonly string[]; adjustConditions: readonly string[];
      pauseConditions: readonly string[]; safetyConditions: readonly string[];
    }
);

const DRAFT_COMMIT_PROTOCOL = 'xiaoshuyin.phase4.caregiver-draft.commit.v1';

function invalidDraftCommit(reason: 'REQUIRED' | 'INVALID'): never {
  throw Object.assign(new Error('CAREGIVER_DRAFT_TRUSTED_COMMIT_' + reason), { code: '42501' });
}

function signCaregiverDraftCommit(payload: string) {
  const keyId = process.env['CAREGIVER_DRAFT_COMMIT_KEY_ID'];
  const key = process.env['CAREGIVER_DRAFT_COMMIT_KEY'];
  if (!keyId || !key) invalidDraftCommit('REQUIRED');
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(keyId) || !/^[a-f0-9]{64}$/.test(key) ||
      Buffer.byteLength(payload, 'utf8') > 1_048_576) invalidDraftCommit('INVALID');
  const mac = createHmac('sha256', Buffer.from(key, 'hex'))
    .update(`${DRAFT_COMMIT_PROTOCOL}:${keyId}:${payload}`, 'utf8').digest();
  return { keyId, mac };
}

async function verifyDraftRelease(scope: DraftScope, basis: DraftBasis) {
  const { familyId, caseId } = scope;
  const releaseScope = { familyId, caseId, scenePackageVersion: basis.scenePackageVersion };
  const decision = basis.eligibilityResult;
  if (!decision.approvalProvenance || !(await verifyCaregiverCatalogReleaseSet(releaseScope, [decision]))) {
    draftConflict('ELIGIBILITY_UNVERIFIED');
  }
  return {
    scope: releaseScope,
    definitions: [{ id: basis.definitionId, version: basis.definitionVersion, contentHash: basis.definitionHash }],
    eligibilityDigest: hashPayload(decision),
  };
}

async function revalidateDraftBasis(client: pg.PoolClient, scope: DraftScope, expected: DraftBasis) {
  const { intent } = await prepareCaregiverDraftIntent(
    client, scope, expected.caseVersion, { id: expected.goalId, version: expected.goalVersion },
    { definitionId: expected.definitionId, definitionVersion: expected.definitionVersion, contentHash: expected.definitionHash },
    expected.interventionCode, false,
  );
  if (hashPayload(intent) !== hashPayload(expected)) draftConflict('ELIGIBILITY_UNVERIFIED');
  return verifyDraftRelease(scope, intent);
}

function releaseDeadline(basis: DraftBasis): number {
  const proof = basis.eligibilityResult.approvalProvenance;
  if (!proof) draftConflict('ELIGIBILITY_UNVERIFIED');
  return proof.effectiveTo === null ? Infinity : Date.parse(proof.effectiveTo);
}

function draftExpiry(basis: DraftBasis, sessionExpiresAt: Date, issuedAt: Date): Date {
  const issuedAtMs = issuedAt.getTime();
  const sessionDeadline = sessionExpiresAt.getTime();
  if (issuedAtMs >= sessionDeadline) {
    throw Object.assign(new Error('UNAUTHENTICATED'), { code: 'UNAUTHENTICATED', statusCode: 401 });
  }
  const approvalDeadline = releaseDeadline(basis);
  if (issuedAtMs >= approvalDeadline) draftConflict('ELIGIBILITY_UNVERIFIED');

  const expiresAt = new Date(Math.min(issuedAtMs + 30_000, sessionDeadline, approvalDeadline));
  if (!(expiresAt > issuedAt)) invalidDraftCommit('INVALID');
  return expiresAt;
}

async function draftDeadlineIsCurrent(client: pg.PoolClient, deadline: Date): Promise<boolean> {
  if (!Number.isFinite(deadline.getTime())) return false;
  const { rows } = await client.query<{ valid: boolean }>(
    'SELECT clock_timestamp() < $1::timestamptz AS valid', [deadline],
  );
  return rows[0]?.valid === true;
}

async function requireCurrentDraftDeadlines(client: pg.PoolClient, sessionExpiresAt: Date, basis: DraftBasis) {
  if (!(await draftDeadlineIsCurrent(client, sessionExpiresAt))) {
    throw Object.assign(new Error('UNAUTHENTICATED'), { code: 'UNAUTHENTICATED', statusCode: 401 });
  }
  const approvalDeadline = releaseDeadline(basis);
  if (approvalDeadline !== Infinity && !(await draftDeadlineIsCurrent(client, new Date(approvalDeadline)))) {
    draftConflict('ELIGIBILITY_UNVERIFIED');
  }
}

async function readDraftCommandReceipt(
  client: pg.PoolClient,
  scope: { familyId: string; caseId: string; accountId: string; personId: string },
  action: Command['action'],
  id: string,
  caseVersion: number,
) {
  if (action === 'CASE_PROPOSE_PLAN') {
    const plan = await readExactCaregiverDraft(client, { id, familyId: scope.familyId, ownerPersonId: scope.personId });
    if (plan === null || plan.case_id !== scope.caseId) caseNotFound();
    return projectCaregiverDraft(client, scope, caseVersion, plan);
  }
  const selection = await readCaregiverDraftSelection(client, scope, id);
  if (selection === null) caseNotFound();
  return {
    caseId: scope.caseId, caseVersion, interventionInstanceId: id, reviewState: 'NEEDS_REVIEW' as const,
    release: {
      definitionId: selection.intervention_definition_id,
      definitionVersion: selection.intervention_definition_version,
      contentHash: selection.intervention_definition_hash,
    },
    goal: { id: selection.goal_id, version: selection.goal_version },
    rationale: selection.rationale,
  };
}

async function executeCaregiverDraft(
  pool: pg.Pool,
  input: CaregiverCommandInput,
  command: Command,
): Promise<z.infer<typeof CaregiverInterventionSelectionResponse> | CaregiverDraftVersion> {
  return withDrizzleIdentityTransaction(pool, { ...input.actor, purpose: 'SELF_IDENTITY' }, async (tx, client) => {
    const sessionExpiresAt = new Date(input.session.exp * 1000);
    const account = await client.query<{ status: string; session_epoch: number }>(
      'SELECT status, session_epoch FROM accounts WHERE id=$1 FOR SHARE', [input.actor.accountId],
    );
    if (account.rows[0]?.status !== 'ACTIVE' || account.rows[0].session_epoch !== input.session.epoch ||
        !(await draftDeadlineIsCurrent(client, sessionExpiresAt))) {
      throw Object.assign(new Error('UNAUTHENTICATED'), { code: 'UNAUTHENTICATED', statusCode: 401 });
    }
    const familyId = await requireCurrentFamily(client, input.actor.personId);
    await tx.execute(sql`SELECT app.set_family_context(${familyId}, ${input.actor.personId}, 'FAMILY_MANAGEMENT')`);
    if (!(await lockFamilyForPrimaryDecision(client, familyId))) caseNotFound();
    const scope = { ...input.actor, familyId, caseId: input.caseId };
    try {
      await requireFamilyAction(client, {
        ...scope, action: command.action, purpose: 'FAMILY_MANAGEMENT',
        resource: { type: 'CASE', familyId, caseId: input.caseId },
      });
    } catch (error) {
      if (isKnownAuthorizationDenial(error)) caseNotFound();
      throw error;
    }
    const kase = await getCaseForUpdate(client, input.caseId);
    if (kase === null || kase.family_id !== familyId) caseNotFound();
    const caseVersion = kase.version;
    const request = { familyId, caseId: input.caseId, expectedCaseVersion: input.expectedCaseVersion, command };
    const requestHash = hashPayload(request);
    let committed: { basis: DraftBasis; expiresAt: Date } | undefined;
    const submit = async (basis: DraftBasis, intent: DraftIntent) => {
      const releaseSetBasis = await revalidateDraftBasis(client, scope, basis);
      const { rows } = await client.query<{ transaction_id: string; issued_at: Date; result_id: string }>(
        'SELECT pg_current_xact_id()::text AS transaction_id, clock_timestamp() AS issued_at, uuidv7() AS result_id',
      );
      const clock = rows[0];
      if (!clock) invalidDraftCommit('INVALID');
      const expiresAt = draftExpiry(basis, sessionExpiresAt, clock.issued_at);
      const payload = canonicalJson({
        protocol: DRAFT_COMMIT_PROTOCOL, operation: command.action, transactionId: clock.transaction_id,
        ...scope, purpose: 'FAMILY_MANAGEMENT', sessionEpoch: input.session.epoch,
        sessionExpiresAt: sessionExpiresAt.toISOString(), requestCanonical: canonicalJson(request),
        requestHash, idempotencyKeyHash: hashPayload(input.idempotencyKey),
        issuedAt: clock.issued_at.toISOString(), expiresAt: expiresAt.toISOString(),
        releaseSetBasis, intent: { ...intent, resultId: clock.result_id },
      });
      const id = await writeCaregiverDraft(client, { ...signCaregiverDraftCommit(payload), payload }).catch((error: unknown) => {
        if (error instanceof Error && 'code' in error) {
          if (error.code === 'P4D01') {
            throw Object.assign(new Error('UNAUTHENTICATED'), { code: 'UNAUTHENTICATED', statusCode: 401 });
          }
          if (error.code === 'P4D02') draftConflict('ELIGIBILITY_UNVERIFIED');
        }
        throw error;
      });
      if (id !== clock.result_id) invalidDraftCommit('INVALID');
      committed = { basis, expiresAt };
      return id;
    };
    const outcome = await runIdempotentCommandInTransaction(client, {
      ...input.actor, purpose: 'FAMILY_MANAGEMENT', commandType: command.action,
      idempotencyKey: input.idempotencyKey,
      requestHash,
    }, async () => {
      const progression = decideOrdinaryProgression(kase.status);
      if (!progression.allowed) draftConflict(progression.code);
      if (!kase.is_primary || kase.phase !== 'PLANNING' || kase.status !== 'OPEN') draftConflict('CASE_NOT_CURRENT');
      if (input.expectedCaseVersion !== caseVersion) draftConflict('STALE_CASE_VERSION');
      let id: string;
      if (command.action === 'CASE_SELECT_INTERVENTION') {
        const { body, code } = command;
        const { intent } = await prepareCaregiverDraftIntent(client, scope, caseVersion, body.goal, body.release, code);
        const selection = { kind: 'SELECT_INTERVENTION' as const, ...intent };
        id = await submit(intent, selection);
      } else {
        const { body } = command;
        const selection = await readCaregiverDraftSelection(client, scope, body.interventionInstanceId);
        if (selection === null) caseNotFound();
        if (selection.goal_id !== body.goal.id || selection.goal_version !== body.goal.version) draftConflict('GOAL_NOT_CURRENT');
        const release = {
          definitionId: selection.intervention_definition_id,
          definitionVersion: selection.intervention_definition_version,
          contentHash: selection.intervention_definition_hash,
        };
        const { intent, definition, goal } = await prepareCaregiverDraftIntent(
          client, scope, caseVersion, body.goal, release, selection.intervention_code,
        );
        if (selection.scene_package_version !== intent.scenePackageVersion) draftConflict('SCENE_PACKAGE_UNAVAILABLE');
        const latest = await latestCaregiverDraftVersion(client, scope);
        if (latest && !latest.legacy_projection) draftConflict('PLAN_VERSION_CONFLICT');
        if ((latest?.id ?? null) !== (body.predecessorPlanVersionId ?? null)) draftConflict('PLAN_VERSION_CONFLICT');
        const semantic = definition.semantic;
        const review = semantic.review_window_and_criteria;
        const reviewInDays = (Date.parse(body.reviewAt) - Date.now()) / 86_400_000;
        // A fixed integer day names the whole elapsed day instead of one exact
        // instant that an HTTP caller cannot reliably time.
        const fixedDay = review.max_days === review.min_days && Number.isInteger(review.min_days);
        const exceedsReviewWindow = fixedDay
          ? reviewInDays >= review.min_days + 1
          : review.max_days !== null && reviewInDays > review.max_days;
        if (!Number.isFinite(reviewInDays) || reviewInDays < review.min_days || exceedsReviewWindow) {
          draftConflict('PLAN_REVIEW_WINDOW_INVALID');
        }
        const execution = body.caregiverExecution;
        if (!execution.triggerOrCadence.trim() || !execution.burden.trim() || !execution.barrierPlan.trim()) {
          draftConflict('PLAN_EXECUTION_CONTEXT_REQUIRED');
        }
        if (selection.approval_proof_ref !== intent.eligibilityResult.approvalProofRef ||
            selection.approval_artifact_identity !== intent.eligibilityResult.approvalArtifactIdentity) {
          draftConflict('ELIGIBILITY_UNVERIFIED');
        }
        if ([review.criteria, semantic.burden_and_barriers, semantic.adverse_or_worsening_signals,
            semantic.stop_reassess_safety_referral_conditions].some((conditions) => conditions.length === 0)) {
          draftConflict('PLAN_EXECUTION_BASIS_UNAVAILABLE');
        }
        const proposal = {
          ...intent, kind: 'PROPOSE_PLAN' as const, interventionInstanceId: body.interventionInstanceId,
          version: (latest?.version ?? 0) + 1, predecessorPlanVersionId: latest?.id ?? null,
          tasks: semantic.intervention_steps.map((action) => ({
            ownerPersonId: scope.personId, requiredCollaboratorPersonIds: [],
            action, triggerOrCadence: execution.triggerOrCadence,
            observationMethod: goal.observation_method,
            supportOrBarrierPlan: execution.burden + '\n' + execution.barrierPlan,
          })),
          reviewAt: body.reviewAt, reviewConditions: review.criteria,
          adjustConditions: semantic.burden_and_barriers, pauseConditions: semantic.adverse_or_worsening_signals,
          safetyConditions: semantic.stop_reassess_safety_referral_conditions,
        };
        id = await submit(intent, proposal);
      }
      const receipt = await readDraftCommandReceipt(client, scope, command.action, id, caseVersion);
      return { status: 201, body: receipt };
    });
    if (outcome.action === 'MISMATCH') draftConflict('IDEMPOTENCY_PAYLOAD_MISMATCH');

    const receipt = command.action === 'CASE_SELECT_INTERVENTION'
      ? CaregiverInterventionSelectionResponse.parse(outcome.body)
      : CaregiverDraftVersionResponse.parse(outcome.body);
    const receiptId = 'id' in receipt ? receipt.id : receipt.interventionInstanceId;
    if (outcome.action === 'EXECUTED') {
      if (!committed) invalidDraftCommit('INVALID');
      const current = await readDraftCommandReceipt(client, scope, command.action, receiptId, receipt.caseVersion);
      if (hashPayload(current) !== hashPayload(receipt)) caseNotFound();
      await revalidateDraftBasis(client, scope, committed.basis);
      if (!(await draftDeadlineIsCurrent(client, committed.expiresAt))) {
        await requireCurrentDraftDeadlines(client, sessionExpiresAt, committed.basis);
        invalidDraftCommit('INVALID');
      }
      return receipt;
    }

    if (!kase.is_primary || kase.phase !== 'PLANNING' || kase.status !== 'OPEN') draftConflict('CASE_NOT_CURRENT');
    const selectionId = 'id' in receipt ? receipt.intervention.interventionInstanceId : receipt.interventionInstanceId;
    const selection = await readCaregiverDraftSelection(client, scope, selectionId);
    if (selection === null) caseNotFound();
    const release = {
      definitionId: selection.intervention_definition_id,
      definitionVersion: selection.intervention_definition_version,
      contentHash: selection.intervention_definition_hash,
    };
    const current = await readDraftCommandReceipt(client, scope, command.action, receiptId, receipt.caseVersion);
    // A receipt may carry an exact predecessor or source that can no longer be disclosed.
    if (hashPayload(current) !== hashPayload(receipt)) caseNotFound();

    const goal = { id: selection.goal_id, version: selection.goal_version };
    const { intent } = await prepareCaregiverDraftIntent(
      client, scope, caseVersion, goal, release, selection.intervention_code, false,
    );
    if (selection.scene_package_version !== intent.scenePackageVersion ||
        selection.approval_proof_ref !== intent.eligibilityResult.approvalProofRef ||
        selection.approval_artifact_identity !== intent.eligibilityResult.approvalArtifactIdentity) {
      draftConflict('ELIGIBILITY_UNVERIFIED');
    }

    await verifyDraftRelease(scope, intent);
    await requireCurrentDraftDeadlines(client, sessionExpiresAt, intent);
    return receipt;
  }).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === '40001') draftConflict('STALE_CASE_VERSION');
    throw error;
  });
}

export function selectCaregiverIntervention(
  pool: pg.Pool, input: CaregiverCommandInput, code: string, body: SelectionRequest,
) {
  return executeCaregiverDraft(pool, input, { action: 'CASE_SELECT_INTERVENTION', code, body });
}

export function proposeCaregiverActionPlan(
  pool: pg.Pool, input: CaregiverCommandInput, body: ProposalRequest,
) {
  return executeCaregiverDraft(pool, input, { action: 'CASE_PROPOSE_PLAN', body });
}
