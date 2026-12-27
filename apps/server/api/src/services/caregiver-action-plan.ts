import * as observations from './review-protection-observation.js';
import { createHash, createHmac } from 'node:crypto';
import type pg from 'pg';
import { z } from 'zod';
import { sql } from 'drizzle-orm';
import { getComplianceProfileForCaseAuthorization, getComplianceProfileForUpdate, getConsentRecordForGate, hasKnownAgeAuthority, lockGuardianConsentChainHead } from '@xiaoshuyin/compliance';
import {
  type CaregiverDraftVersion, CaregiverDraftVersionResponse, type CaregiverInterventionOptions,
  type CaregiverInterventionSelectionRequest, CaregiverInterventionSelectionResponse, type CaregiverPlanProposalRequest,
  type CaregiverPlanConfirmationRequest, type CaregiverPlanFeasibilityRequest, CaregiverPlanFeasibilityResponse,
  type CaregiverPlanVersion, CaregiverPlanVersionResponse,
  type CaregiverCheckin, CaregiverCheckinRequest, CaregiverCheckinReceipt,
  CaregiverExecutionTaskCollection, CaregiverCurrentPlanTasks, CaregiverOwnClosedExecutionReference, CaregiverExecutionFollowupCollection, type CaregiverCurrentConfirmedReturn, CaregiverCurrentResumedReturn, type CaregiverConfirmedReturnReviewEntry,
  CaregiverOpenReviewRequest, CaregiverReviewOpenView, CaregiverReviewCollection, CaregiverReviewSourceIndexEntry,
  CaregiverReviewPlanSnapshot, type CaregiverReviewSnapshot,
  CaregiverMaintenanceRequest, CaregiverMaintenanceView, CaregiverCompleteReviewRequest, CaregiverReviewCompletedView,
  CaregiverStoredReviewCollection, CaregiverReviewFullHistoryCollection, type CaregiverReviewCompletionRequest, type CaregiverCompletedReview,
  CaregiverVoluntaryPlanHistory, CaregiverVoluntaryPlanView, CaregiverVoluntaryPlanMutation, CaregiverVoluntaryPlanReceipt,
  CaregiverReviewWaitView, CaregiverReviewWaitRequest, CaregiverReviewWaitReceipt, CaregiverReviewWaitHistoryEntry,
} from '../../../../../packages/contracts/src/caregiver-action-plan-schemas.js';
import {
  canonicalJson,
  recordStatement, insertAuditEvent,
  decideOrdinaryProgression,
  getCaseForUpdate,
  getSceneNodeState,
  isProblemFormulationAuthoritativeExecutionBasis,
  lockActiveGoal,
  lockGoalVersion,
  lockCurrentProblemFormulation,
  lockFamilyForPrimaryDecision,
  hashPayload,
  type CaseRow,
  type InterventionEligibilityResult,
  type InterventionGateState,
} from '@xiaoshuyin/domain';
import { checkCaregiverPlanConfirmation, decideCaregiverPlanFeasibility, caregiverOwnsDraftBaseline, readExactCaregiverDraft, readCaregiverDraftSelection, latestCaregiverDraftVersion, writeCaregiverDraft,
  readActiveCaregiverPlanId, readSingletonOwnCaregiverPlanId, readOwnCaregiverPlanActivation, readCaregiverExecution, readCaregiverFollowups, readCaregiverCurrentConfirmedReturn, resolveCaregiverFeedbackSources, writeCaregiverCheckin,
  readCaregiverReviewSourceIndex, readCaregiverCaseReviews, writeCaregiverCaseReview,
  readPendingCaregiverCaseReview, readCaregiverCaseReviewReservation, lockCaregiverReviewCompletion, writeCaregiverReviewCompletion,
  readCaregiverReviewWait, commitCaregiverReviewWait, finishCaregiverReviewWaitResume,
  readCaregiverVoluntaryDecision, commitCaregiverVoluntaryDecision, readCaregiverResumedVersion, lockCaregiverVoluntaryDecision,
  decideCaregiverReviewCompletion,
  type CaregiverFeedbackSourceRef } from '../../../../../packages/domain/src/caregiver-action-plan.js';
import { readCaregiverWithdrawalHistory } from '../../../../../packages/domain/src/caregiver-withdrawal-history.js';
import { pinInterventionProtectedActorBinding } from '../../../../../packages/domain/src/intervention-protected-binding.js';
import { getProblemFormulationByVersion, toProblemFormulationDto, resolveConflictGroup, resolveEvidenceRefs,
  listFormulationAccessibleEvidenceRefs, type EvidenceRef } from '../../../../../packages/domain/src/problem-formulations.js';
import { ProblemFormulation } from '@xiaoshuyin/contracts';
import { PRODUCTION_DIGITAL_USE_INTERVENTION_INCLUSIONS } from '@xiaoshuyin/scenes/digital-use';
import { getExactInterventionDefinition, lockInterventionDefinitionChain } from '../../../../../packages/domain/src/intervention-definition-repository.js';
import { isKnownAuthorizationDenial, requireFamilyAction } from '../authz.js';
import { type SafetyDrizzleTx } from '../db/drizzle-tx.js';
import { requireCurrentFamily } from '../family-context.js';
import { runtimeMode } from '../runtime-env.js';
import { lockIdempotentCommandInTransaction, peekIdempotentCommandInTransaction,
  runIdempotentCommandInTransaction, runLockedIdempotentCommandInTransaction,
  type CommandOutcome, type CommandResponse, type IdempotentCommandConfig } from '../idempotency.js';
import { evaluateCurrentInterventionEligibilityInTransaction, prepareProtectedInterventionUseRequest, previewCurrentInterventionEligibilityInTransaction, productionInterventionOwnerAdapters, verifyCaregiverCatalogReleaseSet } from './intervention-eligibility.js';
import {
  ProtectedInterventionUseDenied,
  withCaregiverProtectedUseTransaction,
  hasConfirmedProtectedRollback,
  ProtectedCommitAcknowledgmentLost,
  type CaregiverProtectedUseScope,
  type InterventionProfessionalAuthorityProvider,
  type ProtectedInterventionBoundaryCheck,
  type ProtectedInterventionUseLedger,
  type ProtectedInterventionUseRequest,
  type ProtectedInterventionUseWitness,
} from './intervention-professional-authority.js';

import { enqueueCaregiverFollowup } from '../db/caregiver-followup-queue.js';

function caseNotFound(): never {
  throw Object.assign(new Error('CASE_NOT_FOUND'), { code: 'CASE_NOT_FOUND', statusCode: 404 });
}

type Unavailable = Extract<CaregiverInterventionOptions, { availability: 'UNAVAILABLE' }>;

export async function listCaregiverInterventionOptions(
  pool: pg.Pool,
  input: {
    actor: { accountId: string; personId: string };
    session: CaregiverCommandInput['session'];
    caseId: string;
  },
  protectedUseLedger?: ProtectedInterventionUseLedger,
): Promise<CaregiverInterventionOptions> {
  let unavailableAfterProtection: Unavailable | undefined;
  return withCaregiverProtectedUseTransaction<CaregiverInterventionOptions>(
    pool,
    input.actor,
    async (tx, client, protectedScope) => {
      // The Account owner permits this self-only status lock under SELF_IDENTITY.
      const sessionExpiresAt = new Date(input.session.exp * 1000);
      const actorAccount = await client.query<{ status: string; session_epoch: number }>(
        'SELECT status, session_epoch FROM accounts WHERE id=$1 FOR SHARE',
        [input.actor.accountId],
      );
      if (actorAccount.rows[0]?.status !== 'ACTIVE' ||
          actorAccount.rows[0].session_epoch !== input.session.epoch ||
          !await draftDeadlineIsCurrent(client, sessionExpiresAt)) throwUnauthenticated();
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
      let invalid = false;
      try {
        const requests: ProtectedInterventionUseRequest[] = [];
        for (const ref of refs) {
          requests.push(await prepareProtectedInterventionUseRequest(
            client, { ...input, familyId, definition: ref }, productionInterventionOwnerAdapters,
          ));
        }
        await protectedScope.acquireSet(requests, async ({ items, checkBoundary: checkProfessionalBoundary }) => {
          const checkBoundary = Object.assign(async () => {
            if (!await draftDeadlineIsCurrent(client, sessionExpiresAt)) {
              return checkProfessionalBoundary.reject(unauthenticated());
            }
            return checkProfessionalBoundary();
          }, { restrictTo: checkProfessionalBoundary.restrictTo, reject: checkProfessionalBoundary.reject });
          Object.defineProperty(checkBoundary, 'validUntil', {
            get: () => cutoffAt(sessionExpiresAt, checkProfessionalBoundary.validUntil),
          });
          await checkBoundary();
          const acquiredByDefinition = new Map(items
            .filter((item) => item.status === 'ACQUIRED' && item.authority !== null && item.witness !== null)
            .map((item) => [item.request.definition.definitionId, item] as const));
          for (const ref of refs) {
            const item = acquiredByDefinition.get(ref.id);
            if (!item?.authority || !item.witness) {
              unresolved = true;
              continue;
            }
            const decision = await previewCurrentInterventionEligibilityInTransaction(
              client, { ...input, familyId, definition: ref }, productionInterventionOwnerAdapters,
              item.authority, undefined, checkBoundary,
            );
            if (!decision.allowed) {
              unresolved ||= decision.blockers.some(blocker => blocker.state === 'UNKNOWN');
              continue;
            }
            const definition = await getExactInterventionDefinition(client, ref);
            if (definition === null) {
              invalid = true;
              continue;
            }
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
          await checkBoundary();
          if (options.length > 0 && refs.length > 1) {
            const first = [...acquiredByDefinition.values()][0]!;
            const witnessOwner = {
              ...first.authority!,
              async verifyCaregiverReleaseSet(
                _scope: { familyId: string; caseId: string; scenePackageVersion: string },
                catalogDecisions: readonly InterventionEligibilityResult[],
              ) {
                return catalogDecisions.length > 0 && catalogDecisions.every((decision) =>
                  items.some((item) => item.status === 'ACQUIRED' && item.witness !== null &&
                    decision.definitionId === item.request.definition.definitionId &&
                    decision.definitionVersion === item.request.definition.definitionVersion &&
                    decision.definitionContentHash === item.request.definition.contentHash &&
                    decision.scenePackageVersion === item.request.scenePackageVersion &&
                    decision.approvalProofRef === item.witness.proof.proofId &&
                    decision.approvalArtifactIdentity === item.witness.artifactIdentity));
              },
            };
            if (!(await verifyCaregiverCatalogReleaseSet({
              familyId, caseId: caseRow.id, scenePackageVersion: scene.scene_package_version,
            }, decisions, witnessOwner))) invalid = true;
          }
          await checkBoundary();
        });
      } catch (error) {
        if (error instanceof ProtectedInterventionUseDenied) {
          unavailableAfterProtection = unavailable('ELIGIBILITY_UNVERIFIED', goalRef);
          throw error;
        }
        throw error;
      }
      if (invalid) return unavailable('ELIGIBILITY_UNVERIFIED', goalRef);
      if (options.length === 0) return unresolved
        ? unavailable('ELIGIBILITY_UNVERIFIED', goalRef)
        : { ...base, goal: goalRef, availability: 'NONE_ELIGIBLE', reasonCode: 'ELIGIBILITY_BLOCKED', options: [] };
      return { ...base, goal: goalRef, availability: 'AVAILABLE', reasonCode: null, options };
    },
    protectedUseLedger,
  ).catch((error: unknown) => {
    if (error instanceof ProtectedInterventionUseDenied && unavailableAfterProtection &&
        hasConfirmedProtectedRollback(error)) return unavailableAfterProtection;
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
  input: Pick<PlanCommandInput, 'actor' | 'session' | 'planVersionId'>,
  protectiveFacts?: CaregiverProtectiveFactsResolver,
  protectedUseLedger?: ProtectedInterventionUseLedger,
): Promise<CaregiverPlanVersion> {
  const read = (mode: 'current' | 'release' | 'historical') => withCaregiverProtectedUseTransaction<CaregiverPlanVersion>(
    pool, input.actor, async (tx, client, protectedScope) => {
      const sessionExpiresAt = new Date(input.session.exp * 1000);
      const { rows: [account] } = await client.query<{ status: string; session_epoch: number }>(
        'SELECT status,session_epoch FROM accounts WHERE id=$1 FOR SHARE', [input.actor.accountId],
      );
      if (account?.status !== 'ACTIVE' || account.session_epoch !== input.session.epoch ||
          !(await draftDeadlineIsCurrent(client, sessionExpiresAt))) throwUnauthenticated();
      const familyId = await requireCurrentFamily(client, input.actor.personId);
      await tx.execute(sql`SELECT app.set_family_context(${familyId}, ${input.actor.personId}, 'FAMILY_MANAGEMENT')`);
      if (!(await lockFamilyForPrimaryDecision(client, familyId))) caseNotFound();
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
      const scope = { ...input.actor, familyId, caseId };
      if (mode === 'historical') return projectCaregiverPlan(client, scope, caseRow, plan, {
        protectiveFacts: undefined, sessionExpiresAt,
      });
      return withProtectedUse(client, protectedScope, {
        actor: scope, familyId, caseId, sessionExpiresAt, definition: planRelease(plan),
      }, async (protectedUse) => projectCaregiverPlan(client, scope, caseRow, plan, {
        protectiveFacts, sessionExpiresAt, session: input.session, protectedUse, releaseOnly: mode === 'release',
      }));
    }, protectedUseLedger);
  const historicalFallback = (error: unknown) => {
    if (error instanceof ProtectedInterventionUseDenied && hasConfirmedProtectedRollback(error)) return read('historical');
    throw error;
  };
  return read('current').catch((error: unknown) => {
    if (error instanceof CaregiverGoalFactWindowClosed && hasConfirmedProtectedRollback(error)) {
      return read('release').catch(historicalFallback);
    }
    return historicalFallback(error);
  });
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

async function recoverProtectedReceipt<T>(run: (recovering: boolean) => Promise<T>): Promise<T> {
  try {
    return await run(false);
  } catch (error) {
    if (!(error instanceof ProtectedCommitAcknowledgmentLost)) throw error;
    return run(true);
  }
}

function requireRecoveryReceipt(recovering: boolean, receipt: CommandOutcome | null): void {
  if (recovering && receipt?.action !== 'REPLAY') {
    throw new Error('PROTECTED_COMMITTED_RECEIPT_UNAVAILABLE');
  }
}

async function persistProtectedCommand(
  client: pg.PoolClient,
  command: IdempotentCommandConfig,
  prior: CommandOutcome | null,
  sessionExpiresAt: Date,
  ownerDeadline: () => number,
  execute: () => Promise<CommandResponse>,
): Promise<CommandOutcome> {
  if (prior) return prior;
  const response = await execute();
  const deadline = ownerDeadline();
  const { rowCount } = await client.query(
    `WITH current_clock AS MATERIALIZED (SELECT clock_timestamp() AS checked_at)
     INSERT INTO idempotency_keys
       (actor_account_id, command_type, idempotency_key, request_hash, response_status, response_body)
     SELECT $1, $2, $3, $4, $5, $6 FROM current_clock
      WHERE checked_at < $7::timestamptz
        AND ($8::timestamptz IS NULL OR checked_at < $8::timestamptz)`,
    [command.accountId, command.commandType, command.idempotencyKey, command.requestHash,
      response.status, JSON.stringify(response.body), sessionExpiresAt,
      deadline === Infinity ? null : new Date(deadline)],
  );
  if (rowCount !== 1) {
    if (!await draftDeadlineIsCurrent(client, sessionExpiresAt)) throwUnauthenticated();
    if (command.commandType === 'CASE_ENTER_MAINTENANCE' && await draftDeadlineIsCurrent(client, new Date(deadline))) {
      throw new Error('MAINTENANCE_RECEIPT_NOT_PERSISTED');
    }
    draftConflict('ELIGIBILITY_UNVERIFIED');
  }
  return { action: 'EXECUTED', ...response };
}

function cutoffAt(sessionExpiresAt: Date, ownerExpiry: string | null | undefined): string {
  return new Date(Math.min(sessionExpiresAt.getTime(), ownerExpiry ? Date.parse(ownerExpiry) : Infinity)).toISOString();
}

type ProtectedUseContext = {
  readonly authority: InterventionProfessionalAuthorityProvider;
  readonly boundary: ProtectedInterventionBoundaryCheck;
  readonly witness: ProtectedInterventionUseWitness;
  readonly deadline: number;
};

/**
 * Enter the single protected interval of an owning Phase 4 transaction. The
 * exact owner locks and request construction happen first; the callback runs
 * only inside the acquired G1/publication interval and may re-verify the same
 * protected evidence as often as it needs without creating a second attempt.
 */
async function withProtectedUse<T>(
  client: pg.PoolClient,
  scope: CaregiverProtectedUseScope,
  input: {
    actor: { accountId: string; personId: string };
    familyId: string;
    caseId: string;
    sessionExpiresAt: Date;
    definition: { id: string; version: number; contentHash: string };
  },
  run: (use: ProtectedUseContext) => Promise<T>,
): Promise<T> {
  const request = await prepareProtectedInterventionUseRequest(client, input, productionInterventionOwnerAdapters);
  return scope.protect(request, async (_tx, witness, authority, checkBoundary) => {
    const boundary = Object.assign(async () => {
      if (!await draftDeadlineIsCurrent(client, input.sessionExpiresAt)) {
        return checkBoundary.reject(unauthenticated());
      }
      await checkBoundary();
    }, { restrictTo: checkBoundary.restrictTo, reject: checkBoundary.reject });
    Object.defineProperty(boundary, 'validUntil', {
      get: () => cutoffAt(input.sessionExpiresAt, checkBoundary.validUntil),
    });
    return run({
      authority, boundary, witness,
      get deadline() { return checkBoundary.validUntil ? Date.parse(checkBoundary.validUntil) : Infinity; },
    });
  });
}

/**
 * A protected Phase 4 command cannot distinguish "release not verifiable" from
 * "release changed" without disclosing the owner's reason, so every denial
 * surfaces as the command's existing eligibility conflict.
 */
async function guardedProtectedUse<T>(
  client: pg.PoolClient,
  scope: CaregiverProtectedUseScope,
  input: Parameters<typeof withProtectedUse>[2],
  run: (use: ProtectedUseContext) => Promise<T>,
): Promise<T> {
  try {
    return await withProtectedUse(client, scope, input, run);
  } catch (error) {
    if (error instanceof ProtectedInterventionUseDenied) draftConflict('ELIGIBILITY_UNVERIFIED');
    throw error;
  }
}

/**
 * The acquired witness is the owner attestation for exactly one release. Reuse
 * it as the catalog verifier so the complete-set check does not depend on a
 * second, caller-injectable provider.
 */
function witnessReleaseSetOwner(use: ProtectedUseContext): InterventionProfessionalAuthorityProvider & {
  verifyCaregiverReleaseSet(
    scope: { familyId: string; caseId: string; scenePackageVersion: string },
    decisions: readonly InterventionEligibilityResult[],
  ): Promise<boolean>;
} {
  return {
    ...use.authority,
    async verifyCaregiverReleaseSet(_scope, decisions) {
      return decisions.length > 0 && decisions.every((decision) =>
        decision.approvalProofRef === use.witness.proof.proofId &&
        decision.approvalArtifactIdentity === use.witness.artifactIdentity &&
        decision.scenePackageVersion === use.witness.request.scenePackageVersion);
    },
  };
}

async function prepareCaregiverDraftIntent(
  client: pg.PoolClient,
  scope: { familyId: string; caseId: string; accountId: string; personId: string },
  caseVersion: number,
  goalRef: SelectionRequest['goal'],
  release: SelectionRequest['release'],
  code: string,
  auditDecision = true,
  protectedUse?: ProtectedUseContext,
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
    productionInterventionOwnerAdapters, protectedUse?.authority, undefined, protectedUse?.boundary,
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

/**
 * Fixed-scope key pre-lock for the protected Phase 4 write commands. Only
 * the configured credential this process can sign with is pinned. A NOWAIT
 * conflict means an owner retirement/DDL writer is in flight; the whole
 * command rolls back as a retryable conflict instead of waiting inside the
 * protected interval.
 */
async function lockConfiguredCaregiverProtectedWriteKey(
  client: pg.PoolClient,
  operation: Command['action'] | PlanCommand['action'] | 'CASE_RECORD_EXECUTION' | 'CASE_COMPLETE_REVIEW' | 'CASE_ENTER_MAINTENANCE' | VoluntaryPlanAction | ReviewWaitAction,
  caseId: string,
  planId: string | null,
): Promise<number> {
  const keyId = process.env['CAREGIVER_DRAFT_COMMIT_KEY_ID'];
  const secret = process.env['CAREGIVER_DRAFT_COMMIT_KEY'];
  if (!keyId || !secret) return Infinity;
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(keyId) || !/^[a-f0-9]{64}$/.test(secret)) invalidDraftCommit('INVALID');
  const { rows: [binding] } = await client.query<{ context: string }>(
    "SELECT concat_ws(':', pg_current_xact_id(), app_account_id(), app_person_id(), app_family_id()) AS context",
  );
  if (!binding) invalidDraftCommit('INVALID');
  const challenge = ['xiaoshuyin.phase4.caregiver-key-prelock.v1', keyId, operation,
    binding.context, caseId, planId ?? ''].join(':');
  const mac = createHmac('sha256', Buffer.from(secret, 'hex')).update(challenge).digest();
  try {
    const { rows: [key] } = await client.query<{ accept_until: Date | null }>(
      'SELECT app.lock_caregiver_protected_write_key($1,$2,$3,$4,$5) AS accept_until',
      [keyId, operation, caseId, planId, mac],
    );
    if (!key) invalidDraftCommit('INVALID');
    return key.accept_until === null ? Infinity : key.accept_until.getTime();
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === '55P03') draftConflict('STALE_CASE_VERSION');
    throw error;
  }
}

function signCaregiverDraftCommit(payload: string, protocol = DRAFT_COMMIT_PROTOCOL) {
  const keyId = process.env['CAREGIVER_DRAFT_COMMIT_KEY_ID'];
  const key = process.env['CAREGIVER_DRAFT_COMMIT_KEY'];
  if (!keyId || !key) invalidDraftCommit('REQUIRED');
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(keyId) || !/^[a-f0-9]{64}$/.test(key) ||
      Buffer.byteLength(payload, 'utf8') > 1_048_576) invalidDraftCommit('INVALID');
  const rootKey = Buffer.from(key, 'hex');
  const signingKey = protocol === DRAFT_COMMIT_PROTOCOL ? rootKey
    : createHmac('sha256', rootKey).update(`${protocol}:signing-key`, 'utf8').digest();
  const mac = createHmac('sha256', signingKey)
    .update(`${protocol}:${keyId}:${payload}`, 'utf8').digest();
  return { keyId, mac };
}

async function verifyDraftRelease(scope: DraftScope, basis: DraftBasis, protectedUse?: ProtectedUseContext) {
  const { familyId, caseId } = scope;
  const releaseScope = { familyId, caseId, scenePackageVersion: basis.scenePackageVersion };
  const decision = basis.eligibilityResult;
  if (!decision.approvalProvenance || !(await verifyCaregiverCatalogReleaseSet(
    releaseScope, [decision], protectedUse ? witnessReleaseSetOwner(protectedUse) : undefined,
  ))) {
    draftConflict('ELIGIBILITY_UNVERIFIED');
  }
  return {
    scope: releaseScope,
    definitions: [{ id: basis.definitionId, version: basis.definitionVersion, contentHash: basis.definitionHash }],
    eligibilityDigest: hashPayload(decision),
  };
}

async function revalidateDraftBasis(client: pg.PoolClient, scope: DraftScope, expected: DraftBasis, protectedUse?: ProtectedUseContext) {
  const { intent } = await prepareCaregiverDraftIntent(
    client, scope, expected.caseVersion, { id: expected.goalId, version: expected.goalVersion },
    { definitionId: expected.definitionId, definitionVersion: expected.definitionVersion, contentHash: expected.definitionHash },
    expected.interventionCode, false, protectedUse,
  );
  if (hashPayload(intent) !== hashPayload(expected)) draftConflict('ELIGIBILITY_UNVERIFIED');
  return verifyDraftRelease(scope, intent, protectedUse);
}

function releaseDeadline(basis: DraftBasis): number {
  const proof = basis.eligibilityResult.approvalProvenance;
  if (!proof) draftConflict('ELIGIBILITY_UNVERIFIED');
  return proof.effectiveTo === null ? Infinity : Date.parse(proof.effectiveTo);
}

function draftExpiry(basis: DraftBasis, sessionExpiresAt: Date, issuedAt: Date, keyDeadline: number): Date {
  const issuedAtMs = issuedAt.getTime();
  const sessionDeadline = sessionExpiresAt.getTime();
  if (issuedAtMs >= sessionDeadline) {
    throw Object.assign(new Error('UNAUTHENTICATED'), { code: 'UNAUTHENTICATED', statusCode: 401 });
  }
  const approvalDeadline = releaseDeadline(basis);
  if (issuedAtMs >= approvalDeadline) draftConflict('ELIGIBILITY_UNVERIFIED');

  const expiresAt = new Date(Math.min(issuedAtMs + 30_000, sessionDeadline, approvalDeadline, keyDeadline));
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
  protectedUseLedger?: ProtectedInterventionUseLedger,
  recovering = false,
): Promise<z.infer<typeof CaregiverInterventionSelectionResponse> | CaregiverDraftVersion> {
  return withCaregiverProtectedUseTransaction(pool, input.actor, async (tx, client, protectedScope) => {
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
    const commandConfig = {
      ...input.actor, purpose: 'FAMILY_MANAGEMENT', commandType: command.action,
      idempotencyKey: input.idempotencyKey, requestHash,
    };
    // Frozen order: the canonical idempotency lock belongs to the command's own
    // row order and is taken before the protected publication interval.
    await lockIdempotentCommandInTransaction(client, commandConfig);
    const prior = await peekIdempotentCommandInTransaction(client, commandConfig);
    requireRecoveryReceipt(recovering, prior);
    if (prior?.action === 'MISMATCH') {
      draftConflict('IDEMPOTENCY_PAYLOAD_MISMATCH');
    }
    if (!prior) {
      const progression = decideOrdinaryProgression(kase.status);
      if (!progression.allowed) draftConflict(progression.code);
      if (!kase.is_primary || kase.phase !== 'PLANNING' || kase.status !== 'OPEN') draftConflict('CASE_NOT_CURRENT');
      if (input.expectedCaseVersion !== caseVersion) draftConflict('STALE_CASE_VERSION');
    }
    const proposalSelection = command.action === 'CASE_PROPOSE_PLAN'
      ? await readCaregiverDraftSelection(client, scope, command.body.interventionInstanceId)
      : null;
    if (command.action === 'CASE_PROPOSE_PLAN' && !proposalSelection) caseNotFound();
    const exactRelease = proposalSelection ? {
      definitionId: proposalSelection.intervention_definition_id,
      definitionVersion: proposalSelection.intervention_definition_version,
      contentHash: proposalSelection.intervention_definition_hash,
    } : command.action === 'CASE_SELECT_INTERVENTION' ? command.body.release : caseNotFound();
    let reservedProposalId: string | undefined;
    if (!prior && command.action === 'CASE_PROPOSE_PLAN') {
      const { rows: [reservation] } = await client.query<{ id: string }>('SELECT uuidv7() AS id');
      if (!reservation) invalidDraftCommit('INVALID');
      reservedProposalId = reservation.id;
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('PLAN_VERSION:' || $1::text, 0))",
        [reservedProposalId]);
    }
    const keyDeadline = prior ? Infinity
      : await lockConfiguredCaregiverProtectedWriteKey(client, command.action, scope.caseId, null);
    return guardedProtectedUse(client, protectedScope, {
      actor: scope, familyId, caseId: input.caseId, sessionExpiresAt,
      definition: {
        id: exactRelease.definitionId,
        version: exactRelease.definitionVersion,
        contentHash: exactRelease.contentHash,
      },
    }, async (protectedUse) => {
    let committed: { basis: DraftBasis; expiresAt: Date } | undefined;
    const submit = async (basis: DraftBasis, intent: DraftIntent) => {
      const releaseSetBasis = await revalidateDraftBasis(client, scope, basis, protectedUse);
      const { rows } = await client.query<{ transaction_id: string; issued_at: Date; result_id: string }>(
        'SELECT pg_current_xact_id()::text AS transaction_id, clock_timestamp() AS issued_at, COALESCE($1::uuid, uuidv7()) AS result_id',
        [reservedProposalId ?? null],
      );
      const clock = rows[0];
      if (!clock) invalidDraftCommit('INVALID');
      const expiresAt = draftExpiry(basis, sessionExpiresAt, clock.issued_at, Math.min(keyDeadline, protectedUse.deadline));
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
    const outcome = await persistProtectedCommand(client, commandConfig, prior, sessionExpiresAt,
      () => Math.min(protectedUse.deadline, committed?.expiresAt.getTime() ?? Infinity), async () => {
      let id: string;
      if (command.action === 'CASE_SELECT_INTERVENTION') {
        const { body, code } = command;
        const { intent } = await prepareCaregiverDraftIntent(client, scope, caseVersion, body.goal, body.release, code, true, protectedUse);
        const selection = { kind: 'SELECT_INTERVENTION' as const, ...intent };
        id = await submit(intent, selection);
      } else {
        const { body } = command;
        const selection = proposalSelection;
        if (selection === null) caseNotFound();
        if (selection.goal_id !== body.goal.id || selection.goal_version !== body.goal.version) draftConflict('GOAL_NOT_CURRENT');
        const release = {
          definitionId: selection.intervention_definition_id,
          definitionVersion: selection.intervention_definition_version,
          contentHash: selection.intervention_definition_hash,
        };
        const { intent, definition, goal } = await prepareCaregiverDraftIntent(
          client, scope, caseVersion, body.goal, release, selection.intervention_code, true, protectedUse,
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
      await revalidateDraftBasis(client, scope, committed.basis, protectedUse);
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
      client, scope, caseVersion, goal, release, selection.intervention_code, false, protectedUse,
    );
    if (selection.scene_package_version !== intent.scenePackageVersion ||
        selection.approval_proof_ref !== intent.eligibilityResult.approvalProofRef ||
        selection.approval_artifact_identity !== intent.eligibilityResult.approvalArtifactIdentity) {
      draftConflict('ELIGIBILITY_UNVERIFIED');
    }

    await verifyDraftRelease(scope, intent, protectedUse);
    await requireCurrentDraftDeadlines(client, sessionExpiresAt, intent);
    return receipt;
    });
  }, protectedUseLedger).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === '40001') draftConflict('STALE_CASE_VERSION');
    throw error;
  });
}

export function selectCaregiverIntervention(
  pool: pg.Pool, input: CaregiverCommandInput, code: string, body: SelectionRequest,
  protectedUseLedger?: ProtectedInterventionUseLedger,
) {
  return recoverProtectedReceipt(recovering => executeCaregiverDraft(
    pool, input, { action: 'CASE_SELECT_INTERVENTION', code, body }, protectedUseLedger, recovering,
  ));
}

export function proposeCaregiverActionPlan(
  pool: pg.Pool, input: CaregiverCommandInput, body: ProposalRequest,
  protectedUseLedger?: ProtectedInterventionUseLedger,
) {
  return recoverProtectedReceipt(recovering => executeCaregiverDraft(
    pool, input, { action: 'CASE_PROPOSE_PLAN', body }, protectedUseLedger, recovering,
  ));
}

type ExactCaregiverPlan = NonNullable<Awaited<ReturnType<typeof readExactCaregiverDraft>>>;
type FeasibilityAnswer = z.infer<typeof CaregiverPlanFeasibilityRequest>;
type FeasibilityResult = z.infer<typeof CaregiverPlanFeasibilityResponse>;
type ConfirmationRequest = z.infer<typeof CaregiverPlanConfirmationRequest>;
const feasibilityReceipt = z.strictObject({
  validationId: z.string().uuid(), result: CaregiverPlanFeasibilityResponse,
});
type PlanCommand =
  | { action: 'CASE_PLAN_FEASIBILITY'; body: FeasibilityAnswer }
  | { action: 'CASE_CONFIRM_PLAN'; body: ConfirmationRequest };

type ExecutionFixtureScope = Readonly<DraftScope & {
  planVersionId: string;
  planContentHash: string;
  transactionId: string;
}>;

export type ReadProtectedCaregiverGoalFacts = (
  tx: pg.PoolClient,
  input: Readonly<{
    familyId: string;
    caseId: string;
    personId: string;
    goalId: string;
    goalVersion: number;
    planVersionId: string;
    planContentHash: string;
    conditions: readonly string[];
    purpose: 'FAMILY_MANAGEMENT';
    validUntil: string;
  }>,
) => Promise<readonly Readonly<{
  position: number;
  condition: string;
  state: 'PASS' | 'BLOCK';
  revisionRef: string;
  validUntil: string | null;
}>[] | null>;

export interface CaregiverProtectiveFactsResolver {
  /** Returns null when the exact Goal source could not be read within its protected window. */
  readProtected: ReadProtectedCaregiverGoalFacts;
  /** Test harness only. Production has no owner fence in this composition. */
  confirmIsolatedExecutionFixture?: (tx: pg.PoolClient, scope: ExecutionFixtureScope) => Promise<boolean>;
}

class CaregiverGoalFactWindowClosed extends ProtectedInterventionUseDenied {
  constructor() { super('PROTECTED_USE_TIME_INVALID'); }
}

interface ValidationBasis {
  caseVersion: number;
  digest: string;
}

interface StoredValidation {
  validation_id: string;
  validation_result: FeasibilityResult;
  validation_basis: ValidationBasis;
  parent_confirmation: CaregiverPlanVersion['confirmation'];
  followup: CaregiverPlanVersion['followup'];
}

async function readPlanValidation(client: pg.PoolClient, planId: string) {
  const { rows: [validation] } = await client.query<StoredValidation>(
    'SELECT * FROM app.read_caregiver_plan_validation($1)', [planId],
  );
  return validation ?? null;
}

async function authorizePlanCommand(client: pg.PoolClient, scope: DraftScope) {
  // Hold the verified adult profile through the same-transaction mutation.
  const profile = await getComplianceProfileForUpdate(client, scope.personId);
  if (profile?.age_band !== 'ADULT') caseNotFound();
  try {
    await requireFamilyAction(client, {
      ...scope, purpose: 'FAMILY_MANAGEMENT', action: 'CASE_CONFIRM_PLAN',
      resource: { type: 'CASE', familyId: scope.familyId, caseId: scope.caseId },
    });
  } catch (error) {
    if (isKnownAuthorizationDenial(error)) caseNotFound();
    throw error;
  }
}

async function resolveCurrentPlanBasis(
  client: pg.PoolClient, scope: DraftScope, kase: CaseRow, plan: ExactCaregiverPlan,
  protectiveFacts?: CaregiverProtectiveFactsResolver,
  protectedUse?: ProtectedUseContext,
  releaseOnly = false,
) {
  const selection = await readCaregiverDraftSelection(client, scope, plan.intervention_instance_id);
  if (!selection) caseNotFound();
  const goalRef = { id: plan.goal_id, version: plan.goal_version };
  const release = {
    definitionId: plan.intervention_definition_id,
    definitionVersion: plan.intervention_definition_version,
    contentHash: plan.intervention_definition_hash,
  };
  const { intent, goal } = await prepareCaregiverDraftIntent(
    client, scope, kase.version, goalRef, release, selection.intervention_code, false, protectedUse,
  );
  if (plan.problem_formulation_id !== intent.formulationId ||
      plan.problem_formulation_version !== intent.formulationVersion ||
      selection.scene_package_version !== intent.scenePackageVersion ||
      selection.approval_proof_ref !== intent.eligibilityResult.approvalProofRef ||
      selection.approval_artifact_identity !== intent.eligibilityResult.approvalArtifactIdentity) {
    draftConflict('PLAN_EXECUTION_BASIS_UNAVAILABLE');
  }
  const releaseSetBasis = await verifyDraftRelease(scope, intent, protectedUse);

  const conditions = goal.protective_conditions;
  // The live Goal currently exposes descriptions only. A trusted operational
  // owner must attest current facts under this transaction before they can pass.
  const facts = !releaseOnly && conditions.length && protectiveFacts && protectedUse
    ? await protectiveFacts.readProtected(client, {
    familyId: scope.familyId, caseId: scope.caseId, personId: scope.personId,
    goalId: goalRef.id, goalVersion: goalRef.version, planVersionId: plan.id,
    planContentHash: plan.content_hash, conditions, purpose: 'FAMILY_MANAGEMENT',
    validUntil: protectedUse.boundary.validUntil!,
  }) : [];
  if (facts === null) {
    await protectedUse?.boundary();
    return protectedUse!.boundary.reject(new CaregiverGoalFactWindowClosed());
  }
  const { rows: [clock] } = await client.query<{ now_at: Date }>('SELECT clock_timestamp() AS now_at');
  if (!clock) draftConflict('PLAN_EXECUTION_BASIS_UNAVAILABLE');
  const interventionDeadline = Math.min(releaseDeadline(intent), protectedUse?.deadline ?? Infinity);
  if (Number.isNaN(interventionDeadline)) draftConflict('ELIGIBILITY_UNVERIFIED');
  let proofDeadline = interventionDeadline;
  const states: InterventionGateState[] = [];
  const conditionBasis = conditions.map((condition, position) => {
    const matching = facts.filter(fact => fact.position === position);
    const [fact] = matching;
    const expiry = fact?.validUntil === null ? Infinity : Date.parse(fact?.validUntil ?? '');
    if (matching.length !== 1 || !fact || fact.condition !== condition || !fact.revisionRef.trim() ||
        (expiry !== Infinity && !Number.isFinite(expiry)) || (fact.state !== 'PASS' && fact.state !== 'BLOCK')) {
      states.push('UNKNOWN');
      return null;
    }
    if (expiry <= clock.now_at.getTime()) return protectedUse!.boundary.reject(new CaregiverGoalFactWindowClosed());
    states.push(fact.state);
    proofDeadline = Math.min(proofDeadline, expiry);
    return fact;
  });

  // Confirmation itself increments Case version. Keep that revision as a
  // separate fence and digest all other owner facts without that self-change.
  const { caseRevision: _caseRevision, dependencyRevisionRefs, ...eligibility } = intent.eligibilityResult;
  const evidenceBasis = dependencyRevisionRefs.filter(ref => ref !== `CASE:${kase.id}:v${kase.version}`);
  const digest = hashPayload({
    plan: { id: plan.id, version: plan.version, contentHash: plan.content_hash },
    goal: goalRef, conditions: conditionBasis, eligibility, evidenceBasis, goalDependencies: intent.dependencyRefs,
  });
  const basis: ValidationBasis = { caseVersion: kase.version, digest };
  return { basis, states, goal, interventionDeadline, proofDeadline, intent, releaseSetBasis,
    protectiveProofs: facts, conditionBasis };
}

/** Fence independently expiring owner proofs against one authoritative DB clock. */
async function readPlanAuthorityLiveness(
  client: pg.PoolClient,
  current: { interventionDeadline: number; proofDeadline: number } | undefined,
  sessionExpiresAt?: Date,
) {
  const asTimestamp = (deadline: number) => deadline === Infinity ? null : new Date(deadline);
  const { rows: [live] } = await client.query<{
    session_live: boolean; release_live: boolean; proof_live: boolean;
  }>(
    `WITH current_clock AS MATERIALIZED (SELECT clock_timestamp() AS checked_at)
     SELECT ($1::timestamptz IS NULL OR checked_at < $1) AS session_live,
            ($2::timestamptz IS NULL OR checked_at < $2) AS release_live,
            ($3::timestamptz IS NULL OR checked_at < $3) AS proof_live
       FROM current_clock`,
    [sessionExpiresAt ?? null, current ? asTimestamp(current.interventionDeadline) : null,
      current ? asTimestamp(current.proofDeadline) : null],
  );
  if (!live) throw new Error('CAREGIVER_PLAN_CLOCK_UNAVAILABLE');
  return live;
}

function matchesCurrentValidation(
  validation: StoredValidation | null, basis: ValidationBasis, kase: CaseRow, plan: ExactCaregiverPlan,
) {
  if (!validation || validation.validation_basis.digest !== basis.digest) return false;
  const caseVersion = validation.validation_basis.caseVersion;
  return plan.status === 'ACTIVE'
    ? kase.phase === 'EXECUTION' && kase.version === caseVersion + 1
    : kase.phase === 'PLANNING' && kase.version === caseVersion;
}

function requireOrdinaryPlanCase(kase: CaseRow) {
  const progression = decideOrdinaryProgression(kase.status);
  if (!progression.allowed) draftConflict(progression.code);
  if (!kase.is_primary || kase.status !== 'OPEN') draftConflict('CASE_NOT_CURRENT');
}

async function projectCaregiverPlan(
  client: pg.PoolClient, scope: DraftScope, kase: CaseRow, plan: ExactCaregiverPlan,
  { protectiveFacts, checkedValidation, strictDraft, sessionExpiresAt, session, protectedUse, releaseOnly = false }: {
    protectiveFacts: CaregiverProtectiveFactsResolver | undefined;
    checkedValidation?: StoredValidation;
    // Only the independently authorized strict current read supplies an exact
    // snapshot. It still goes through normal matching, liveness and projection.
    strictDraft?: { current: Awaited<ReturnType<typeof resolveCurrentPlanBasis>>; validation: StoredValidation | null };
    session?: PlanCommandInput['session'];
    releaseOnly?: boolean;
    sessionExpiresAt?: Date;
    protectedUse?: ProtectedUseContext;
  },
): Promise<CaregiverPlanVersion> {
  const snapshot = await projectCaregiverDraft(client, scope, kase.version, plan);
  const validation = strictDraft ? strictDraft.validation : checkedValidation ?? await readPlanValidation(client, plan.id);
  let feasibility = checkedValidation?.validation_result;
  let interventionReviewState: CaregiverPlanVersion['intervention']['reviewState'] =
    checkedValidation ? plan.intervention_review_state : 'NEEDS_REVIEW';
  const mayDiscloseFeasibility = validation && (plan.status === 'DRAFT' || plan.review_state === 'CURRENT');
  let isLatest = strictDraft !== undefined;
  let current: Awaited<ReturnType<typeof resolveCurrentPlanBasis>> | undefined = strictDraft?.current;
  if (!strictDraft && !checkedValidation && protectedUse && (mayDiscloseFeasibility || plan.intervention_review_state === 'CURRENT') &&
      kase.is_primary && kase.status === 'OPEN' && (kase.phase === 'PLANNING' || kase.phase === 'EXECUTION')) {
    const latest = mayDiscloseFeasibility ? await latestCaregiverDraftVersion(client, scope) : null;
    isLatest = latest?.id === plan.id;
    if (isLatest || plan.intervention_review_state === 'CURRENT') {
      try {
        await authorizePlanCommand(client, scope);
        current = await resolveCurrentPlanBasis(client, scope, kase, plan, protectiveFacts, protectedUse, releaseOnly);
      } catch (error) {
        const status = (error as { statusCode?: unknown } | null)?.statusCode;
        if (error instanceof ProtectedInterventionUseDenied || (status !== 404 && status !== 409)) throw error;
        throw new ProtectedInterventionUseDenied('PROTECTED_USE_SOURCE_UNAVAILABLE');
      }
    }
  }
  const needsExecutionProof = current && validation && isLatest && plan.status === 'ACTIVE' &&
    kase.phase === 'EXECUTION' && validation.validation_basis.digest === current.basis.digest &&
    !matchesCurrentValidation(validation, current.basis, kase, plan);
  const matchesResumedExecution = current && needsExecutionProof
    ? await readCaregiverResumedVersion(client, { caseId: kase.id, planVersionId: plan.id,
      caseVersion: kase.version, executionDigest: current.basis.digest })
    : false;
  // A settled CONTINUE advances Case independently of Plan confirmation.
  // Only the latest signed, still scheduled return can explain this exact revision.
  const matchesContinuation = needsExecutionProof && !matchesResumedExecution &&
    !releaseOnly && session && sessionExpiresAt && await authorizedConfirmedReturn(
      client, scope, { actor: scope, session, caseId: kase.id, view: 'CURRENT_CONFIRMED_RETURN' },
      kase, sessionExpiresAt, plan.id,
    );
  if (current || sessionExpiresAt) {
    // This is the final database await even for a historical-only read.
    const live = await readPlanAuthorityLiveness(client, current, sessionExpiresAt);
    if (!live.session_live) throwUnauthenticated();
    if (current && !releaseOnly && (!live.release_live || !live.proof_live)) {
      return protectedUse!.boundary.reject(new CaregiverGoalFactWindowClosed());
    }
    if (current && live.release_live) interventionReviewState = plan.intervention_review_state;
    if (current && !releaseOnly && live.proof_live && isLatest && validation &&
        (matchesCurrentValidation(validation, current.basis, kase, plan) || matchesResumedExecution || matchesContinuation) &&
        (plan.status !== 'ACTIVE' || interventionReviewState === 'CURRENT')) {
      feasibility = validation.validation_result;
    }
  }
  return {
    ...snapshot, status: plan.status,
    intervention: { ...snapshot.intervention, reviewState: interventionReviewState },
    reviewState: plan.review_state === 'CURRENT' && !feasibility ? 'NEEDS_REVIEW' : plan.review_state,
    followup: validation?.followup ?? null, confirmation: validation?.parent_confirmation ?? null,
    ...(feasibility ? { feasibility } : {}),
  };
}

const PLAN_VALIDATION_PROTOCOL = 'xiaoshuyin.phase4.caregiver-plan.validation.v1';

async function commitPlanValidation(
  tx: SafetyDrizzleTx, client: pg.PoolClient, scope: DraftScope, input: PlanCommandInput,
  kase: CaseRow, command: PlanCommand, current: Awaited<ReturnType<typeof resolveCurrentPlanBasis>>,
  validation: StoredValidation | null, keyDeadline: number,
) {
  const { rows: [clock] } = await client.query<{ transaction_id: string; issued_at: Date; validation_id: string }>(
    'SELECT pg_current_xact_id()::text AS transaction_id, clock_timestamp() AS issued_at, uuidv7() AS validation_id',
  );
  if (!clock) invalidDraftCommit('INVALID');
  const { issued_at: issuedAt } = clock;
  const sessionExpiresAt = new Date(input.session.exp * 1000);
  const expiresAt = new Date(Math.min(issuedAt.getTime() + 30_000, sessionExpiresAt.getTime(), current.proofDeadline, keyDeadline));
  if (!(expiresAt > issuedAt)) {
    if (sessionExpiresAt <= issuedAt) throwUnauthenticated();
    draftConflict('PLAN_EXECUTION_BASIS_UNAVAILABLE');
  }

  let result: FeasibilityResult | null = null;
  if (command.action === 'CASE_PLAN_FEASIBILITY') {
    const decision = decideCaregiverPlanFeasibility(command.body.answer, current.states);
    result = { ...command.body, ...decision, checkedAt: issuedAt.toISOString() };
  }
  const payload = canonicalJson({
    protocol: PLAN_VALIDATION_PROTOCOL, operation: command.action, transactionId: clock.transaction_id,
    accountId: scope.accountId, personId: scope.personId, familyId: scope.familyId, caseId: scope.caseId,
    caseVersion: kase.version, planId: input.planVersionId, version: command.body.version,
    contentHash: command.body.contentHash, sessionEpoch: input.session.epoch,
    sessionExpiresAt: sessionExpiresAt.toISOString(),
    releaseExpiresAt: Number.isFinite(current.proofDeadline) ? new Date(current.proofDeadline).toISOString() : null,
    issuedAt: issuedAt.toISOString(), expiresAt: expiresAt.toISOString(), basis: current.basis,
    validationId: validation?.validation_id && !result ? validation.validation_id : clock.validation_id, result,
  });
  const signature = signCaregiverDraftCommit(payload, PLAN_VALIDATION_PROTOCOL);
  const { rows: [write] } = await client.query<{ schedule_id: string; schedule_revision: number; due_at: Date }>(
    'SELECT * FROM app.commit_caregiver_plan_validation($1,$2,$3)', [signature.keyId, payload, signature.mac],
  ).catch((error: unknown) => {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === 'P4D01') throwUnauthenticated();
    if (code === 'P4D02') draftConflict('PLAN_EXECUTION_BASIS_UNAVAILABLE');
    throw error;
  });
  if (result) return { validationId: clock.validation_id, result };

  if (!write?.schedule_id) invalidDraftCommit('INVALID');
  const job = await enqueueCaregiverFollowup(tx, {
    scheduleId: write.schedule_id, scheduleRevision: write.schedule_revision, dueAt: write.due_at,
  });
  if (!job) throw new Error('CAREGIVER_PLAN_FOLLOWUP_JOB_MISSING');
  return null;
}

type PlanCommandInput = Omit<CaregiverCommandInput, 'caseId'> & { planVersionId: string };

function unauthenticated() {
  return Object.assign(new Error('UNAUTHENTICATED'), { code: 'UNAUTHENTICATED', statusCode: 401 });
}

function throwUnauthenticated(): never {
  throw unauthenticated();
}

async function executeCaregiverPlan(
  pool: pg.Pool, input: PlanCommandInput, command: PlanCommand,
  protectiveFacts?: CaregiverProtectiveFactsResolver,
  protectedUseLedger?: ProtectedInterventionUseLedger,
  recovering = false,
) {
  return withCaregiverProtectedUseTransaction(pool, input.actor, async (tx, client, protectedScope) => {
    const sessionExpiresAt = new Date(input.session.exp * 1000);
    const { rows: [account] } = await client.query<{ status: string; session_epoch: number }>(
      'SELECT status,session_epoch FROM accounts WHERE id=$1 FOR SHARE', [input.actor.accountId],
    );
    if (account?.status !== 'ACTIVE' || account.session_epoch !== input.session.epoch ||
        !(await draftDeadlineIsCurrent(client, sessionExpiresAt))) throwUnauthenticated();

    const familyId = await requireCurrentFamily(client, input.actor.personId);
    await tx.execute(sql`SELECT app.set_family_context(${familyId}, ${input.actor.personId}, 'FAMILY_MANAGEMENT')`);
    if (!(await lockFamilyForPrimaryDecision(client, familyId))) caseNotFound();
    const locator = { id: input.planVersionId, familyId, ownerPersonId: input.actor.personId };
    const plan = await readExactCaregiverDraft(client, locator);
    if (!plan) caseNotFound();
    const scope = { ...input.actor, familyId, caseId: plan.case_id };
    const kase = await getCaseForUpdate(client, scope.caseId);
    if (!kase || kase.family_id !== familyId) caseNotFound();
    await authorizePlanCommand(client, scope);
    requireOrdinaryPlanCase(kase);

    const requestHash = hashPayload({
      familyId, caseId: kase.id, planVersionId: plan.id, caseVersion: input.expectedCaseVersion, command,
    });
    const idempotency = { ...input.actor, purpose: 'FAMILY_MANAGEMENT', commandType: command.action,
      idempotencyKey: input.idempotencyKey, requestHash };
    await lockIdempotentCommandInTransaction(client, idempotency);
    const receipt = await peekIdempotentCommandInTransaction(client, idempotency);
    requireRecoveryReceipt(recovering, receipt);
    if (receipt?.action === 'MISMATCH') draftConflict('IDEMPOTENCY_PAYLOAD_MISMATCH');
    const latest = await latestCaregiverDraftVersion(client, scope);
    if (latest?.id !== plan.id || command.body.version !== plan.version ||
        command.body.contentHash !== plan.content_hash) draftConflict('PLAN_VERSION_MISMATCH');

    const replayingActivation = receipt?.action === 'REPLAY' && command.action === 'CASE_CONFIRM_PLAN';
    if (replayingActivation ? kase.phase !== 'EXECUTION' || plan.status !== 'ACTIVE' ||
        plan.review_state !== 'CURRENT' || plan.intervention_review_state !== 'CURRENT'
      : kase.phase !== 'PLANNING' || (plan.status !== 'DRAFT' && plan.status !== 'PENDING_CONFIRMATION') ||
        (plan.status === 'PENDING_CONFIRMATION' && plan.review_state !== 'CURRENT')) {
      draftConflict('PLAN_NOT_CONFIRMABLE');
    }
    if (!replayingActivation && input.expectedCaseVersion !== kase.version) draftConflict('STALE_CASE_VERSION');
    const keyDeadline = receipt ? Infinity
      : await lockConfiguredCaregiverProtectedWriteKey(client, command.action, scope.caseId, plan.id);
    return guardedProtectedUse(client, protectedScope, {
      actor: scope, familyId, caseId: scope.caseId, sessionExpiresAt,
      definition: {
        id: plan.intervention_definition_id,
        version: plan.intervention_definition_version,
        contentHash: plan.intervention_definition_hash,
      },
    }, async (protectedUse) => {
    if (command.action === 'CASE_CONFIRM_PLAN' && !protectedUse.witness.proof.scope.stages.includes('EXECUTION')) {
      draftConflict('ELIGIBILITY_UNVERIFIED');
    }
    const validation = await readPlanValidation(client, plan.id);
    const current = await resolveCurrentPlanBasis(client, scope, kase, plan, protectiveFacts, protectedUse).catch(async (error: unknown) => {
      const status = (error as { statusCode?: unknown } | null)?.statusCode;
      if (receipt?.action === 'REPLAY' && (status === 404 || status === 409) &&
          !await draftDeadlineIsCurrent(client, sessionExpiresAt)) throwUnauthenticated();
      throw error;
    });

    if (receipt?.action === 'REPLAY') {
      let replay: FeasibilityResult | CaregiverPlanVersion | undefined;
      if (validation && matchesCurrentValidation(validation, current.basis, kase, plan)) {
        if (command.action === 'CASE_PLAN_FEASIBILITY') {
          const answer = feasibilityReceipt.parse(receipt.body);
          if (answer.validationId === validation.validation_id &&
              hashPayload(answer.result) === hashPayload(validation.validation_result)) replay = answer.result;
        } else {
          const activation = CaregiverPlanVersionResponse.parse(receipt.body);
          const refreshed = await projectCaregiverPlan(client, scope, kase, plan, { protectiveFacts, checkedValidation: validation });
          if (hashPayload(activation) === hashPayload(refreshed)) replay = activation;
        }
      }
      const live = await readPlanAuthorityLiveness(client, current, sessionExpiresAt);
      if (!live.session_live) throwUnauthenticated();
      if (!live.proof_live || !replay) draftConflict('PLAN_VALIDATION_STALE');
      return replay;
    }

    if (command.action === 'CASE_CONFIRM_PLAN') {
      const allowed = checkCaregiverPlanConfirmation({
        case: { id: kase.id, status: kase.status, phase: kase.phase, isPrimary: kase.is_primary },
        currentGoal: { ref: { id: current.goal.goal_id, version: current.goal.version },
          confirmationState: current.goal.confirmation_state, reviewState: current.goal.review_state },
        plan: { ref: { id: plan.id, version: plan.version, contentHash: plan.content_hash },
          caseId: plan.case_id, goal: { id: plan.goal_id, version: plan.goal_version },
          format: 'ACTION_PLAN', status: plan.status, reviewState: plan.review_state,
          ownerPersonId: plan.owner_person_id, tasks: plan.tasks },
        confirmation: { actorPersonId: scope.personId, plan: { id: plan.id, ...command.body } },
      });
      if (!allowed.allowed) draftConflict(allowed.code);
      if (validation?.validation_result.answer !== 'CAN_EXECUTE' ||
          validation.validation_result.outcome !== 'READY_TO_CONFIRM' ||
          !matchesCurrentValidation(validation, current.basis, kase, plan) ||
          decideCaregiverPlanFeasibility('CAN_EXECUTE', current.states).outcome !== 'READY_TO_CONFIRM') {
        draftConflict('PLAN_VALIDATION_STALE');
      }
    }

    const outcome = await persistProtectedCommand(client, idempotency, receipt, sessionExpiresAt,
      () => Math.min(current.proofDeadline, protectedUse.deadline), async () => {
      const result = await commitPlanValidation(tx, client, scope, input, kase, command, current, validation, keyDeadline);
      if (result) {
        const rechecked = await resolveCurrentPlanBasis(client, scope, kase, plan, protectiveFacts, protectedUse);
        if (rechecked.basis.digest !== current.basis.digest) draftConflict('PLAN_VALIDATION_STALE');
        return { status: 200, body: result };
      }
      const active = await readExactCaregiverDraft(client, locator);
      const activeCase = await getCaseForUpdate(client, kase.id);
      const committed = await readPlanValidation(client, plan.id);
      if (!active || active.intervention_review_state !== 'CURRENT' || !activeCase ||
          !committed?.followup || !committed.parent_confirmation) {
        invalidDraftCommit('INVALID');
      }
      const rechecked = await resolveCurrentPlanBasis(client, scope, activeCase, active, protectiveFacts, protectedUse);
      if (!matchesCurrentValidation(committed, rechecked.basis, activeCase, active)) draftConflict('PLAN_VALIDATION_STALE');
      const body = await projectCaregiverPlan(client, scope, activeCase, active, { protectiveFacts, checkedValidation: committed });
      return { status: 200, body };
    });
    if (outcome.action !== 'EXECUTED') invalidDraftCommit('INVALID');
    const live = await readPlanAuthorityLiveness(client, current, sessionExpiresAt);
    if (!live.session_live) throwUnauthenticated();
    if (!live.proof_live) draftConflict('PLAN_VALIDATION_STALE');
    return command.action === 'CASE_PLAN_FEASIBILITY'
      ? feasibilityReceipt.parse(outcome.body).result : CaregiverPlanVersionResponse.parse(outcome.body);
    });
  }, protectedUseLedger).catch((error: unknown) => {
    if ((error as { code?: unknown } | null)?.code === '40001') draftConflict('STALE_CASE_VERSION');
    throw error;
  });
}

export async function recordCaregiverPlanFeasibility(
  pool: pg.Pool, input: PlanCommandInput, body: FeasibilityAnswer,
  protectiveFacts?: CaregiverProtectiveFactsResolver, protectedUseLedger?: ProtectedInterventionUseLedger,
) {
  return CaregiverPlanFeasibilityResponse.parse(await recoverProtectedReceipt(recovering => executeCaregiverPlan(
    pool, input, { action: 'CASE_PLAN_FEASIBILITY', body }, protectiveFacts, protectedUseLedger, recovering,
  )));
}

export async function confirmCaregiverActionPlan(
  pool: pg.Pool, input: PlanCommandInput, body: ConfirmationRequest,
  protectiveFacts?: CaregiverProtectiveFactsResolver, protectedUseLedger?: ProtectedInterventionUseLedger,
) {
  return CaregiverPlanVersionResponse.parse(await recoverProtectedReceipt(recovering => executeCaregiverPlan(
    pool, input, { action: 'CASE_CONFIRM_PLAN', body }, protectiveFacts, protectedUseLedger, recovering,
  )));
}

type ExecutionReadInput = Pick<CaregiverCommandInput, 'actor' | 'session' | 'caseId'> & { planVersionId: string };
type ExecutionTasks = z.infer<typeof CaregiverExecutionTaskCollection>;
const CHECKIN_COMMIT_PROTOCOL = 'xiaoshuyin.phase4.caregiver-checkin.commit.v1';
const protectiveProof = z.strictObject({
  position: z.number().int().nonnegative(), condition: z.string().min(1).regex(/\S/),
  state: z.literal('PASS'), revisionRef: z.string().min(1).regex(/\S/), validUntil: z.iso.datetime().nullable(),
});

async function withCaregiverExecutionScope<T>(
  pool: pg.Pool, input: Pick<CaregiverCommandInput, 'actor' | 'session'> & ({ caseId: string } | { currentDraftId: string }),
  action: 'CASE_READ' | 'CASE_RECORD_REVIEW_PROTECTION_OBSERVATION' | 'CASE_RECORD_EXECUTION' | 'CASE_OPEN_REVIEW' | 'CASE_COMPLETE_REVIEW' | 'CASE_ENTER_MAINTENANCE' | VoluntaryPlanAction | ReviewWaitAction,
  run: (client: pg.PoolClient, scope: DraftScope, kase: CaseRow, sessionExpiresAt: Date,
    protectedScope: CaregiverProtectedUseScope, tx: SafetyDrizzleTx) => Promise<T>,
  protectedUseLedger?: ProtectedInterventionUseLedger,
): Promise<T> {
  return withCaregiverProtectedUseTransaction(pool, input.actor, async (tx, client, protectedScope) => {
    const sessionExpiresAt = new Date(input.session.exp * 1000);
    const { rows: [account] } = await client.query<{ status: string; session_epoch: number }>(
      'SELECT status,session_epoch FROM accounts WHERE id=$1 FOR SHARE', [input.actor.accountId],
    );
    if (account?.status !== 'ACTIVE' || account.session_epoch !== input.session.epoch ||
        !await draftDeadlineIsCurrent(client, sessionExpiresAt)) throwUnauthenticated();
    const familyId = await requireCurrentFamily(client, input.actor.personId);
    await tx.execute(sql`SELECT app.set_family_context(${familyId}, ${input.actor.personId}, 'FAMILY_MANAGEMENT')`);
    if (!await lockFamilyForPrimaryDecision(client, familyId) ||
        await requireCurrentFamily(client, input.actor.personId) !== familyId) caseNotFound();
    // In strict exact-detail mode the ID is only a scoped hint to the Case lock;
    // the current head and exact row will be read again *after* that lock.
    const caseId = 'caseId' in input ? input.caseId : (await readExactCaregiverDraft(client, {
      id: input.currentDraftId, familyId, ownerPersonId: input.actor.personId,
    }))?.case_id;
    if (!caseId) caseNotFound();
    const scope = { ...input.actor, familyId, caseId };
    try {
      await requireFamilyAction(client, { ...scope, action, purpose: 'FAMILY_MANAGEMENT',
        resource: { type: 'CASE', familyId, caseId } });
    } catch (error) {
      if (isKnownAuthorizationDenial(error)) caseNotFound();
      throw error;
    }
    const kase = await getCaseForUpdate(client, caseId);
    if (!await draftDeadlineIsCurrent(client, sessionExpiresAt)) throwUnauthenticated();
    if (!kase || kase.family_id !== familyId) caseNotFound();
    // The SQL reader/writer independently repeats the verified adult perimeter.
    const profile = await getComplianceProfileForUpdate(client, scope.personId);
    if (profile?.age_band !== 'ADULT') caseNotFound();
    const result = await run(client, scope, kase, sessionExpiresAt, protectedScope, tx);
    if (!await draftDeadlineIsCurrent(client, sessionExpiresAt)) throwUnauthenticated();
    return result;
  }, protectedUseLedger).catch((error: unknown) => {
    if ((error as { code?: unknown } | null)?.code === '40001' ||
      ((action === 'CASE_PAUSE_PLAN' || action === 'CASE_RESUME_PLAN') &&
        (error as { code?: unknown } | null)?.code === '55P03')) draftConflict('STALE_CASE_VERSION');
    throw error;
  });
}

type CurrentDraftRead = Pick<CaregiverCommandInput, 'actor' | 'session'> & ({ caseId: string } | { currentDraftId: string });

async function pinCurrentDraftReader(client: pg.PoolClient, scope: DraftScope) {
  const profile = await getComplianceProfileForCaseAuthorization(client, scope.personId);
  if (!profile?.is_effective || profile.age_band !== 'ADULT' || profile.minor_mode ||
      !hasKnownAgeAuthority({ ageBand: profile.age_band, verifiedSource: profile.verified_source }) ||
      !await pinInterventionProtectedActorBinding(client, scope) ||
      await requireCurrentFamily(client, scope.personId) !== scope.familyId) caseNotFound();
}

async function pinCurrentDraftSources(client: pg.PoolClient, scope: DraftScope, plan: ExactCaregiverPlan,
    goal: NonNullable<Awaited<ReturnType<typeof readAuthorizedDraftGoal>>>) {
  const formulation = await originalReviewFormulation(client, scope, plan);
  const deps = [...goal.dependency_refs, ...formulation.dependencyRefs];
  // The Formulation's own evidence visibility is not a claim that every
  // underlying source was authored by this caregiver. Only the Plan's
  // actually disclosed baseline is subject to caregiver source ownership.
  const formulationRefs = await reviewFormulationSources(client, scope, formulation);
  const goalEvidence = [...new Map(goal.dependency_refs.flatMap(d => d.type === 'EVIDENCE' ? [d.evidence] : [])
    .map(ref => [ref.type + ':' + ref.id, ref])).values()];
  if ((await listFormulationAccessibleEvidenceRefs(client, scope.caseId, goalEvidence)).length !== goalEvidence.length) caseNotFound();
  const sources = await resolveCaregiverFeedbackSources(client, { ...scope, planVersionId: plan.id }, goal.baseline_refs, []);
  const grants = new Set(deps.flatMap(d => d.type === 'CONSENT' ? [d.id] : []));
  for (const subject of new Set(sources.map(s => s.subjectPersonId))) {
    if (!subject || subject === scope.personId) continue;
    const profile = await getComplianceProfileForUpdate(client, subject);
    if (!profile?.guardian_consent_record_id) caseNotFound();
    grants.add(profile.guardian_consent_record_id);
  }
  for (const id of [...grants].sort()) {
    const chain = await lockGuardianConsentChainHead(client, id);
    if (!chain || chain.target.id !== chain.head.id) caseNotFound();
  }
  await reviewConsentDisclosure(client, deps);
  const {rows:[clock]} = await client.query<{at: Date}>('SELECT clock_timestamp() AS at');
  if (!clock) throw new Error('CAREGIVER_PLAN_CLOCK_UNAVAILABLE');
  const resolution = await resolveEvidenceRefs(client, scope.caseId, [...goal.baseline_refs, ...goalEvidence, ...formulationRefs], clock.at);
  if (resolution.missing.length) caseNotFound();
  let deadline = Infinity;
  for (const source of resolution.members.values()) {
    if (!source.usable || source.familyId !== scope.familyId) caseNotFound();
    if (source.validUntil) deadline = Math.min(deadline, source.validUntil.getTime());
  }
  return deadline;
}

// No plan IDs or feasibility values leave this transaction unless both source
// authorization and storage truth are established under the same protected use.
async function currentOwnDraft(pool: pg.Pool, input: CurrentDraftRead,
  protectiveFacts?: CaregiverProtectiveFactsResolver, ledger?: ProtectedInterventionUseLedger,
  mode: 'DRAFT' | 'PENDING_CONFIRMATION' = 'DRAFT') {
  const pending = mode === 'PENDING_CONFIRMATION';
  const read = (caseOnly: boolean) => withCaregiverExecutionScope(pool, input, 'CASE_READ', async (
    client, scope, kase, sessionExpiresAt, protectedScope,
  ) => {
    await pinCurrentDraftReader(client, scope);
    const none = { caseVersion: kase.version, plan: null };
    if (caseOnly || !kase.is_primary || kase.status !== 'OPEN' || kase.phase !== 'PLANNING') return none;
    const latest = await latestCaregiverDraftVersion(client, scope);
    if (!latest?.legacy_projection || ('currentDraftId' in input && latest.id !== input.currentDraftId)) return none;
    const plan = await readExactCaregiverDraft(client, { id: latest.id, familyId: scope.familyId, ownerPersonId: scope.personId });
    if (!plan || plan.case_id !== kase.id || plan.version !== latest.version || plan.status !== mode ||
        (pending && plan.review_state !== 'CURRENT')) return none;
    return withProtectedUse(client, protectedScope, { actor: scope, familyId: scope.familyId, caseId: scope.caseId,
      sessionExpiresAt, definition: planRelease(plan) }, async use => {
      try {
        const current = await resolveCurrentPlanBasis(client, scope, kase, plan, protectiveFacts, use);
        const sourceDeadline = await pinCurrentDraftSources(client, scope, plan, current.goal);
        if (Number.isFinite(sourceDeadline)) use.boundary.restrictTo(new Date(sourceDeadline).toISOString());
        use.boundary.restrictTo(sessionExpiresAt.toISOString());
        if (Number.isFinite(current.proofDeadline)) use.boundary.restrictTo(new Date(current.proofDeadline).toISOString());
        // 045 reader and 062 exact full validation reader share the same locked
        // actor/family predicate. Here (only here) zero rows means truly unanswered.
        const validation = await readPlanValidation(client, plan.id);
        // Both new reads promise the same usable, exact persisted feedback.
        // A damaged stored result is a server invariant failure, not absence
        // or authorization denial. Check before either response is released.
        if (validation && !CaregiverPlanFeasibilityResponse.safeParse(validation.validation_result).success) {
          throw new Error('CAREGIVER_PLAN_VALIDATION_RESULT_INVALID');
        }
        if (validation && (validation.parent_confirmation !== null || validation.followup !== null ||
            validation.validation_result.version !== plan.version || validation.validation_result.contentHash !== plan.content_hash ||
            !matchesCurrentValidation(validation, current.basis, kase, plan))) throw new ProtectedInterventionUseDenied('PROTECTED_USE_SOURCE_UNAVAILABLE');
        if (pending) {
          // A pending plan is never an unanswered draft. Its prior original
          // feedback must still match the exact current basis and the already
          // established confirmation prerequisites, without invoking a write.
          if (!validation || validation.validation_result.answer !== 'CAN_EXECUTE' ||
              validation.validation_result.outcome !== 'READY_TO_CONFIRM' ||
              validation.validation_result.reasonCodes.length !== 0 ||
              decideCaregiverPlanFeasibility('CAN_EXECUTE', current.states).outcome !== 'READY_TO_CONFIRM') {
            return use.boundary.reject(new ProtectedInterventionUseDenied('PROTECTED_USE_SOURCE_UNAVAILABLE'));
          }
          if (!await draftDeadlineIsCurrent(client, plan.review_at)) {
            return use.boundary.reject(new CaregiverGoalFactWindowClosed());
          }
          use.boundary.restrictTo(plan.review_at.toISOString());
        }
        const result = await projectCaregiverPlan(client, scope, kase, plan, { protectiveFacts, sessionExpiresAt,
          session: input.session, protectedUse: use, strictDraft: { current, validation } });
        if ((validation || pending) && !result.feasibility) return use.boundary.reject(new ProtectedInterventionUseDenied('PROTECTED_USE_SOURCE_UNAVAILABLE'));
        await pinCurrentDraftReader(client, scope);
        await use.boundary();
        return { caseVersion: kase.version, plan: result };
      } catch (error) {
        // Only existing source predicates become neutral; SQL/transport,
        // malformed persisted contracts and unknown errors remain failures.
        const failed = error as { statusCode?: number; code?: string } | null;
        if ((failed?.statusCode === 404 && failed.code === 'CASE_NOT_FOUND') ||
            (failed?.statusCode === 409 && ['FORMULATION_NOT_CURRENT','GOAL_NOT_CURRENT','SCENE_PACKAGE_UNAVAILABLE',
              'ELIGIBILITY_UNVERIFIED','ELIGIBILITY_BLOCKED','PLAN_EXECUTION_BASIS_UNAVAILABLE'].includes(failed.code ?? ''))) {
          return use.boundary.reject(new ProtectedInterventionUseDenied('PROTECTED_USE_SOURCE_UNAVAILABLE'));
        }
        throw error;
      }
    });
  }, ledger);
  try { return await read(false); }
  catch (error) {
    if ((error as {code?: string} | null)?.code === '55P03') draftConflict('STALE_CASE_VERSION');
    if (!(error instanceof ProtectedInterventionUseDenied) || !hasConfirmedProtectedRollback(error)) throw error;
    if ('currentDraftId' in input) caseNotFound();
    return read(true); // New authorization & current ETag, never historical fallback.
  }
}

export async function locateCurrentOwnDraft(pool: pg.Pool, input: Pick<CaregiverCommandInput, 'actor' | 'session' | 'caseId'>,
  facts?: CaregiverProtectiveFactsResolver, ledger?: ProtectedInterventionUseLedger) {
  const { caseVersion, plan } = await currentOwnDraft(pool, input, facts, ledger);
  return { caseVersion, collection: plan ? { state: 'AVAILABLE' as const, caseId: plan.caseId, id: plan.id,
    version: plan.version, contentHash: plan.contentHash } : { state: 'UNAVAILABLE' as const } };
}
export async function getStrictCurrentOwnDraft(pool: pg.Pool, input: Pick<CaregiverCommandInput, 'actor' | 'session'> & { currentDraftId: string },
  facts?: CaregiverProtectiveFactsResolver, ledger?: ProtectedInterventionUseLedger) {
  const { plan } = await currentOwnDraft(pool, input, facts, ledger);
  if (!plan) caseNotFound();
  return plan;
}

export async function locateCurrentOwnPendingConfirmation(pool: pg.Pool, input: Pick<CaregiverCommandInput, 'actor' | 'session' | 'caseId'>,
  facts?: CaregiverProtectiveFactsResolver, ledger?: ProtectedInterventionUseLedger) {
  const { caseVersion, plan } = await currentOwnDraft(pool, input, facts, ledger, 'PENDING_CONFIRMATION');
  return { caseVersion, collection: plan ? { state: 'AVAILABLE' as const, caseId: plan.caseId, id: plan.id,
    version: plan.version, contentHash: plan.contentHash } : { state: 'UNAVAILABLE' as const } };
}
export async function getStrictCurrentOwnPendingConfirmation(pool: pg.Pool, input: Pick<CaregiverCommandInput, 'actor' | 'session'> & { currentDraftId: string },
  facts?: CaregiverProtectiveFactsResolver, ledger?: ProtectedInterventionUseLedger) {
  const { plan } = await currentOwnDraft(pool, input, facts, ledger, 'PENDING_CONFIRMATION');
  if (!plan) caseNotFound();
  return plan;
}

async function readFeedbackCollection(client: pg.PoolClient, scope: DraftScope, planVersionId: string): Promise<ExecutionTasks> {
  const rows = await readCaregiverExecution(client, scope.caseId, planVersionId);
  if (rows === null) caseNotFound();
  const collection = CaregiverExecutionTaskCollection.parse(rows);
  if (collection.planVersionId !== planVersionId ||
      collection.items.some(task => task.ownerPersonId !== scope.personId) ||
      collection.checkins.some(report => report.caseId !== scope.caseId || report.planVersionId !== planVersionId ||
        report.submittedByPersonId !== scope.personId)) caseNotFound();
  return collection;
}

async function requireFeedbackGoalDisclosure(client: pg.PoolClient, scope: DraftScope, plan: ExactCaregiverPlan,
  requireCurrentConsent = false,
) {
  const goal = await readAuthorizedDraftGoal(client, scope, { goalId: plan.goal_id, goalVersion: plan.goal_version });
  if (!goal) caseNotFound();
  if (requireCurrentConsent) await reviewConsentDisclosure(client, goal.dependency_refs);
  await resolveCaregiverFeedbackSources(client, { ...scope, planVersionId: plan.id }, goal.baseline_refs, []);
}

// The original T007 exact historical read requires current disclosure, even
// though the original clinical execution basis and its facts may now be old.
// Hold the existing consent predecessor/head and source-owner locks through
// settlement; never treat a received locator (or a stored checkin) as consent.
async function requireClosedFeedbackDisclosure(client: pg.PoolClient, scope: DraftScope,
  plan: ExactCaregiverPlan, collection: ExecutionTasks) {
  const goal = await readAuthorizedDraftGoal(client, scope, { goalId: plan.goal_id, goalVersion: plan.goal_version });
  if (!goal) caseNotFound();
  const feedbackScope = { ...scope, planVersionId: plan.id };
  const refs = [...goal.baseline_refs, ...collection.checkins.flatMap(report => report.sourceRefs)];
  const sources = await resolveCaregiverFeedbackSources(client, feedbackScope, refs, collection.checkins);
  const goalEvidence = [...new Map(goal.dependency_refs.flatMap(dep => dep.type === 'EVIDENCE' ? [dep.evidence] : [])
    .map(ref => [ref.type + ':' + ref.id.toLowerCase(), ref])).values()];
  const grants = new Set(goal.dependency_refs.flatMap(dep => dep.type === 'CONSENT' ? [dep.id] : []));
  for (const subject of new Set(sources.map(source => source.subjectPersonId))) {
    if (!subject || subject === scope.personId) continue;
    const profile = await getComplianceProfileForUpdate(client, subject);
    if (!profile) caseNotFound();
    // The actual age/processing authority decides whether a consent record is
    // necessary. Do not invent an UNDER_14 condition for lawful older minors.
    if (profile.guardian_consent_record_id) grants.add(profile.guardian_consent_record_id);
  }
  for (const id of [...grants].sort()) {
    const chain = await lockGuardianConsentChainHead(client, id);
    if (!chain || chain.target.id !== chain.head.id) caseNotFound();
  }
  await reviewConsentDisclosure(client, goal.dependency_refs);
  if ((await listFormulationAccessibleEvidenceRefs(client, scope.caseId, goalEvidence)).length !== goalEvidence.length) caseNotFound();
  // Recheck the author/source and processing decision after waiting for the
  // applicable consent locks, not the old clinical fact/proof expiry.
  await resolveCaregiverFeedbackSources(client, feedbackScope, refs, collection.checkins);
}

export function locateOwnClosedExecutionReference(
  pool: pg.Pool, input: Omit<ExecutionReadInput, 'planVersionId'>,
  protectedUseLedger?: ProtectedInterventionUseLedger,
) {
  const unavailable = { view: 'OWN_CLOSED_EXECUTION_REFERENCE', state: 'UNAVAILABLE' } as const;
  return withCaregiverExecutionScope(pool, input, 'CASE_READ', async (client, scope, kase) => {
    try {
      if (!await readCaregiverWithdrawalHistory(client, kase, scope) ||
          !await pinInterventionProtectedActorBinding(client, scope) ||
          await requireCurrentFamily(client, scope.personId) !== scope.familyId) return unavailable;
      // Choose nothing from a filtered or recently updated collection. Inspect
      // all own scoped Plan formats/statuses BEFORE testing any source or proof.
      const id = await readSingletonOwnCaregiverPlanId(client, scope);
      if (!id) return unavailable;
      const plan = await readExactCaregiverDraft(client, { id, familyId: scope.familyId, ownerPersonId: scope.personId });
      if (!plan || plan.case_id !== scope.caseId || plan.status === 'DRAFT' || plan.status === 'PENDING_CONFIRMATION') return unavailable;
      const validation = await readPlanValidation(client, id);
      const result = CaregiverPlanFeasibilityResponse.safeParse(validation?.validation_result);
      const confirmation = CaregiverPlanVersionResponse.shape.confirmation.safeParse(validation?.parent_confirmation);
      if (!validation || !result.success || result.data.answer !== 'CAN_EXECUTE' ||
          result.data.outcome !== 'READY_TO_CONFIRM' || result.data.version !== plan.version ||
          result.data.contentHash !== plan.content_hash || !confirmation.success ||
          confirmation.data?.actorPersonId !== scope.personId) return unavailable;

      const observed = await readOwnCaregiverPlanActivation(client, scope, id);
      const event = z.strictObject({ caseId: z.uuid(), planVersionId: z.uuid(), version: z.number().int(),
        contentHash: z.string(), validationId: z.uuid(), supersededPlanVersionId: z.uuid().nullable() }).safeParse(observed);
      if (!event.success || event.data.caseId !== scope.caseId || event.data.planVersionId !== id ||
          event.data.version !== plan.version || event.data.contentHash !== plan.content_hash ||
          event.data.validationId !== validation.validation_id || event.data.supersededPlanVersionId !== null) return unavailable;
      const collection = await readFeedbackCollection(client, scope, id);
      if (collection.items.length === 0 || collection.items.length !== plan.tasks.length) return unavailable;
      await requireClosedFeedbackDisclosure(client, scope, plan, collection);
      return CaregiverOwnClosedExecutionReference.parse({ view: 'OWN_CLOSED_EXECUTION_REFERENCE', state: 'AVAILABLE', planVersionId: id });
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === 'CASE_NOT_FOUND') return unavailable;
      throw error;
    }
  }, protectedUseLedger);
}

function requireCurrentExecutionCase(kase: CaseRow) {
  const progression = decideOrdinaryProgression(kase.status);
  if (!progression.allowed && progression.code === 'SAFETY_HOLD_BLOCKED') {
    draftConflict('SAFETY_HOLD_BLOCKED');
  }
  if (kase.status !== 'OPEN' || kase.phase !== 'EXECUTION' || !kase.is_primary) draftConflict('CASE_NOT_CURRENT');
}

async function requireIsolatedExecutionFixture(
  client: pg.PoolClient, scope: DraftScope, plan: ExactCaregiverPlan, transactionId: string,
  protectiveFacts?: CaregiverProtectiveFactsResolver,
) {
  // A live read plus a short deadline cannot fence an external withdrawal.
  // Only the explicitly injected transaction-scoped test fixture can run
  // the write mechanism until the real owners provide that guarantee.
  if (runtimeMode() !== 'test' ||
      await protectiveFacts?.confirmIsolatedExecutionFixture?.(client, {
        ...scope, planVersionId: plan.id, planContentHash: plan.content_hash, transactionId,
      }) !== true) draftConflict('PLAN_EXECUTION_BASIS_UNAVAILABLE');
}

async function resolveExecutionFeedbackBasis(
  client: pg.PoolClient, scope: DraftScope, kase: CaseRow, plan: ExactCaregiverPlan,
  protectiveFacts?: CaregiverProtectiveFactsResolver, protectedUse?: ProtectedUseContext,
) {
  requireCurrentExecutionCase(kase);
  const latest = await latestCaregiverDraftVersion(client, scope);
  if (latest?.id !== plan.id || plan.status !== 'ACTIVE' || plan.review_state !== 'CURRENT' ||
      plan.intervention_review_state !== 'CURRENT' || plan.tasks.length === 0 ||
      plan.tasks.some(task => task.ownerPersonId !== scope.personId || task.requiredCollaboratorPersonIds.length !== 0)) {
    draftConflict('PLAN_EXECUTION_BASIS_UNAVAILABLE');
  }
  const validation = await readPlanValidation(client, plan.id);
  if (!validation || validation.validation_result.answer !== 'CAN_EXECUTE' ||
      validation.validation_result.outcome !== 'READY_TO_CONFIRM' ||
      validation.validation_result.version !== plan.version || validation.validation_result.contentHash !== plan.content_hash ||
      validation.parent_confirmation?.actorPersonId !== scope.personId) draftConflict('PLAN_EXECUTION_BASIS_UNAVAILABLE');
  const current = await resolveCurrentPlanBasis(client, scope, kase, plan, protectiveFacts, protectedUse).catch((error: unknown) => {
    const code = (error as { code?: unknown } | null)?.code;
    if (error instanceof CaregiverGoalFactWindowClosed || code === 'FORMULATION_NOT_CURRENT' ||
        code === 'GOAL_NOT_CURRENT' || code === 'SCENE_PACKAGE_UNAVAILABLE') {
      draftConflict('PLAN_EXECUTION_BASIS_UNAVAILABLE');
    }
    throw error;
  });
  const proofs = z.array(protectiveProof).safeParse(current.protectiveProofs);
  if (!proofs.success || proofs.data.length !== current.goal.protective_conditions.length || proofs.data.length === 0 ||
      current.states.some(state => state !== 'PASS') || current.basis.digest !== validation.validation_basis.digest) {
    draftConflict('PLAN_EXECUTION_BASIS_UNAVAILABLE');
  }
  const orderedProofs = current.conditionBasis.map(proof => protectiveProof.parse(proof));
  return { current, basis: {
    goal: { id: plan.goal_id, version: plan.goal_version },
    formulation: { id: plan.problem_formulation_id, version: plan.problem_formulation_version },
    interventionInstanceId: plan.intervention_instance_id,
    definition: { id: plan.intervention_definition_id, version: plan.intervention_definition_version, contentHash: plan.intervention_definition_hash },
    scenePackageVersion: current.intent.scenePackageVersion,
    validationId: validation.validation_id, validationDigest: validation.validation_basis.digest,
    executionDigest: current.basis.digest, releaseSetBasis: current.releaseSetBasis, protectiveProofs: orderedProofs,
  } };
}

function planRelease(plan: ExactCaregiverPlan) {
  return {
    id: plan.intervention_definition_id,
    version: plan.intervention_definition_version,
    contentHash: plan.intervention_definition_hash,
  };
}

type CurrentPlanTasksInput = Omit<ExecutionReadInput, 'planVersionId'> & { view: 'CURRENT_CAREGIVER_PLAN' };

export function listCaregiverPlanTasks(
  pool: pg.Pool, input: ExecutionReadInput | CurrentPlanTasksInput, protectiveFacts?: CaregiverProtectiveFactsResolver,
  protectedUseLedger?: ProtectedInterventionUseLedger,
) {
  const currentView = 'view' in input;
  const read = (historical: boolean) => withCaregiverExecutionScope(pool, input, 'CASE_READ', async (client, scope, kase, sessionExpiresAt, protectedScope) => {
    const unavailable = { caseVersion: kase.version, collection: { view: 'CURRENT_CAREGIVER_PLAN', state: 'UNAVAILABLE' } } as const;
    if (currentView && (!kase.is_primary || kase.status !== 'OPEN' || kase.phase !== 'EXECUTION')) return unavailable;

    const planVersionId = currentView ? await readActiveCaregiverPlanId(client, scope) : input.planVersionId;
    if (!planVersionId) return unavailable;
    const exact = { id: planVersionId, familyId: scope.familyId, ownerPersonId: scope.personId };
    let plan: ExactCaregiverPlan;
    let collection: ExecutionTasks;
    try {
      // For the current view, read under the execution reader's Plan, link
      // and intervention locks before deciding that the located version is current.
      const lockedCollection = currentView ? await readFeedbackCollection(client, scope, planVersionId) : undefined;
      const exactPlan = await readExactCaregiverDraft(client, exact);
      if (!exactPlan || exactPlan.case_id !== scope.caseId) caseNotFound();
      if (currentView) {
        if (exactPlan.status !== 'ACTIVE' || exactPlan.review_state !== 'CURRENT') return unavailable;
        const validation = await readPlanValidation(client, exactPlan.id);
        if (validation?.parent_confirmation?.actorPersonId !== scope.personId ||
            validation.validation_result.answer !== 'CAN_EXECUTE' ||
            validation.validation_result.outcome !== 'READY_TO_CONFIRM' ||
            validation.validation_result.version !== exactPlan.version ||
            validation.validation_result.contentHash !== exactPlan.content_hash) return unavailable;
      }
      plan = exactPlan;
      collection = lockedCollection ?? await readFeedbackCollection(client, scope, plan.id);
      if (!currentView && kase.status === 'CLOSED') {
        await requireClosedFeedbackDisclosure(client, scope, plan, collection);
      } else {
        await requireFeedbackGoalDisclosure(client, scope, plan, currentView);
        const refs = collection.checkins.flatMap(report => report.sourceRefs);
        await resolveCaregiverFeedbackSources(client, { ...scope, planVersionId: plan.id }, refs, collection.checkins);
      }
    } catch (error) {
      if (currentView && (error as { code?: unknown } | null)?.code === 'CASE_NOT_FOUND') return unavailable;
      throw error;
    }
    const project = (current: boolean) => {
      const tasks = CaregiverExecutionTaskCollection.parse({ ...collection,
        items: collection.items.map(task => ({ ...task, reviewState: current ? task.reviewState : 'NEEDS_REVIEW' })),
      });
      return { caseVersion: kase.version, collection: currentView
        ? CaregiverCurrentPlanTasks.parse({ ...tasks, view: input.view, state: 'AVAILABLE' })
        : tasks };
    };
    if (historical) {
      if (!await draftDeadlineIsCurrent(client, sessionExpiresAt)) throwUnauthenticated();
      return project(false);
    }
    return withProtectedUse(client, protectedScope, {
      actor: scope, familyId: scope.familyId, caseId: scope.caseId, sessionExpiresAt, definition: planRelease(plan),
    }, async (use) => {
      const basis = await resolveExecutionFeedbackBasis(client, scope, kase, plan, protectiveFacts, use);
      const { rows: [transaction] } = await client.query<{ transaction_id: string }>(
        'SELECT pg_current_xact_id()::text AS transaction_id',
      );
      if (!transaction) throw new Error('CAREGIVER_EXECUTION_TRANSACTION_UNAVAILABLE');
      await requireIsolatedExecutionFixture(client, scope, plan, transaction.transaction_id, protectiveFacts);
      const projection = project(true);
      const live = await readPlanAuthorityLiveness(client, basis.current, sessionExpiresAt);
      if (!live.session_live) throwUnauthenticated();
      if (!live.release_live || !live.proof_live) throw new CaregiverGoalFactWindowClosed();
      return projection;
    });
  }, protectedUseLedger);
  return read(false).catch((error: unknown) => {
    const status = (error as { statusCode?: unknown } | null)?.statusCode;
    if ((status === 404 || status === 409) && hasConfirmedProtectedRollback(error)) return read(true);
    throw error;
  });
}

export function listCaregiverPlanFollowups(pool: pg.Pool, input: ExecutionReadInput,
  protectedUseLedger?: ProtectedInterventionUseLedger,
) {
  return withCaregiverExecutionScope(pool, input, 'CASE_READ', async (client, scope, kase) => {
    const plan = await readExactCaregiverDraft(client, { id: input.planVersionId, familyId: scope.familyId, ownerPersonId: scope.personId });
    if (!plan || plan.case_id !== scope.caseId) caseNotFound();
    await requireFeedbackGoalDisclosure(client, scope, plan);
    const rows = await readCaregiverFollowups(client, scope.caseId, plan.id);
    if (rows === null) caseNotFound();
    const collection = CaregiverExecutionFollowupCollection.parse(rows);
    if (collection.planVersionId !== plan.id || collection.items.some(item => item.planVersionId !== plan.id)) caseNotFound();
    return { caseVersion: kase.version, collection };
  }, protectedUseLedger);
}

/** Append one authenticated report; never advance Task state, Case, or Outcome. */
export function recordCaregiverPlanCheckin(
  pool: pg.Pool, input: CaregiverCommandInput, body: CaregiverCheckin,
  protectiveFacts?: CaregiverProtectiveFactsResolver, protectedUseLedger?: ProtectedInterventionUseLedger,
) {
  const report = CaregiverCheckinRequest.parse(body);
  return recoverProtectedReceipt(recovering => withCaregiverExecutionScope(pool, input, 'CASE_RECORD_EXECUTION', async (client, scope, kase, sessionExpiresAt, protectedScope) => {
    requireCurrentExecutionCase(kase);
    const command = { action: 'CASE_RECORD_EXECUTION' as const, body: report };
    const request = { familyId: scope.familyId, caseId: scope.caseId, expectedCaseVersion: input.expectedCaseVersion, command };
    const idempotency = { ...input.actor, purpose: 'FAMILY_MANAGEMENT', commandType: command.action,
      idempotencyKey: input.idempotencyKey, requestHash: hashPayload(request) };
    await lockIdempotentCommandInTransaction(client, idempotency);
    const prior = await peekIdempotentCommandInTransaction(client, idempotency);
    requireRecoveryReceipt(recovering, prior);
    if (prior?.action === 'MISMATCH') draftConflict('IDEMPOTENCY_PAYLOAD_MISMATCH');
    const plan = await readExactCaregiverDraft(client, { id: report.planVersionId, familyId: scope.familyId, ownerPersonId: scope.personId });
    if (!plan || plan.case_id !== scope.caseId) caseNotFound();
    const keyDeadline = prior ? Infinity
      : await lockConfiguredCaregiverProtectedWriteKey(client, command.action, scope.caseId, plan.id);
    return guardedProtectedUse(client, protectedScope, {
      actor: scope, familyId: scope.familyId, caseId: scope.caseId, sessionExpiresAt, definition: planRelease(plan),
    }, async (use) => {
    let history = await readFeedbackCollection(client, scope, plan.id);
    await requireFeedbackGoalDisclosure(client, scope, plan);
    if (report.taskId) {
      const task = history.items.find(task => task.id === report.taskId);
      if (!task || task.ownerPersonId !== scope.personId) caseNotFound();
      if (task.reviewState !== 'CURRENT' || task.state === 'PAUSED' || task.state === 'CANCELLED') draftConflict('PLAN_EXECUTION_BASIS_UNAVAILABLE');
    }
    const checked = await resolveExecutionFeedbackBasis(client, scope, kase, plan, protectiveFacts, use);
    const sourceScope = { ...scope, planVersionId: plan.id };
    const sourceAuthority = await resolveCaregiverFeedbackSources(client, sourceScope, report.sourceRefs, history.checkins);
    if (!prior && input.expectedCaseVersion !== kase.version) draftConflict('STALE_CASE_VERSION');
    if (!prior && history.checkins.some(previous => previous.clientSubmissionId === report.clientSubmissionId)) draftConflict('CHECKIN_SUBMISSION_CONFLICT');
    const { rows: [transaction] } = await client.query<{ id: string }>('SELECT pg_current_xact_id()::text AS id');
    if (!transaction) invalidDraftCommit('INVALID');
    await requireIsolatedExecutionFixture(client, scope, plan, transaction.id, protectiveFacts);

    let expiresAt: Date | undefined;
    const outcome = await persistProtectedCommand(client, idempotency, prior, sessionExpiresAt,
      () => Math.min(use.deadline, checked.current.proofDeadline, expiresAt?.getTime() ?? Infinity), async () => {
      const rechecked = await resolveExecutionFeedbackBasis(client, scope, kase, plan, protectiveFacts, use);
      if (hashPayload(rechecked.basis) !== hashPayload(checked.basis)) draftConflict('PLAN_EXECUTION_BASIS_UNAVAILABLE');
      const { rows: [clock] } = await client.query<{ issued_at: Date; result_id: string }>(
        'SELECT clock_timestamp() AS issued_at,uuidv7() AS result_id',
      );
      if (!clock) invalidDraftCommit('INVALID');
      expiresAt = new Date(Math.min(clock.issued_at.getTime() + 30_000, sessionExpiresAt.getTime(), rechecked.current.proofDeadline, keyDeadline));
      if (!await draftDeadlineIsCurrent(client, sessionExpiresAt)) throwUnauthenticated();
      if (!(expiresAt > clock.issued_at)) draftConflict('PLAN_EXECUTION_BASIS_UNAVAILABLE');
      const protectiveDeadline = Math.min(...rechecked.basis.protectiveProofs.map(proof => proof.validUntil === null ? Infinity : Date.parse(proof.validUntil)));
      const payload = canonicalJson({
        protocol: CHECKIN_COMMIT_PROTOCOL, operation: command.action, transactionId: transaction.id,
        ...scope, purpose: 'FAMILY_MANAGEMENT', sessionEpoch: input.session.epoch, sessionExpiresAt: sessionExpiresAt.toISOString(),
        expectedCaseVersion: kase.version, planVersionId: plan.id, planVersion: plan.version, planContentHash: plan.content_hash,
        requestCanonical: canonicalJson(request), requestHash: idempotency.requestHash, idempotencyKeyHash: hashPayload(input.idempotencyKey),
        issuedAt: clock.issued_at.toISOString(), expiresAt: expiresAt.toISOString(),
        releaseExpiresAt: rechecked.current.interventionDeadline === Infinity ? null : new Date(rechecked.current.interventionDeadline).toISOString(),
        protectiveExpiresAt: protectiveDeadline === Infinity ? null : new Date(protectiveDeadline).toISOString(),
        basis: rechecked.basis, sourceAuthority, intent: { resultId: clock.result_id, submittedAt: clock.issued_at.toISOString(), report },
      });
      const written = await writeCaregiverCheckin(client, { ...signCaregiverDraftCommit(payload, CHECKIN_COMMIT_PROTOCOL), payload }).catch((error: unknown) => {
        const code = (error as { code?: unknown } | null)?.code;
        if (code === 'P4E01') throwUnauthenticated();
        if (code === 'P4E02') draftConflict('PLAN_EXECUTION_BASIS_UNAVAILABLE');
        if (code === 'P4E03') draftConflict('CHECKIN_SUBMISSION_CONFLICT');
        if (code === 'P4E04') caseNotFound();
        if (code === 'P4E05') draftConflict('SAFETY_HOLD_BLOCKED');
        throw error;
      });
      if (written.id !== clock.result_id || written.submitted_at.getTime() !== clock.issued_at.getTime()) invalidDraftCommit('INVALID');
      return { status: 201, body: { caseId: scope.caseId, caseVersion: kase.version, planVersionId: plan.id,
        id: written.id, submittedByPersonId: scope.personId, submittedAt: written.submitted_at.toISOString() } };
    });
    if (outcome.action === 'MISMATCH') draftConflict('IDEMPOTENCY_PAYLOAD_MISMATCH');
    const receipt = CaregiverCheckinReceipt.parse(outcome.body);
    history = await readFeedbackCollection(client, scope, plan.id);
    const stored = history.checkins.find(previous => previous.id === receipt.id);
    if (!stored || receipt.caseId !== scope.caseId || receipt.planVersionId !== plan.id || receipt.submittedByPersonId !== scope.personId ||
        receipt.submittedAt !== stored.submittedAt || receipt.caseVersion !== input.expectedCaseVersion) caseNotFound();
    const storedReport = { clientSubmissionId: stored.clientSubmissionId, planVersionId: stored.planVersionId,
      ...(stored.taskId ? { taskId: stored.taskId } : {}), executionState: stored.executionState,
      barriers: stored.barriers, observedChanges: stored.observedChanges, newConcerns: stored.newConcerns, sourceRefs: stored.sourceRefs };
    if (hashPayload(storedReport) !== hashPayload(report)) caseNotFound();
    await requireFeedbackGoalDisclosure(client, scope, plan);
    const rechecked = await resolveExecutionFeedbackBasis(client, scope, kase, plan, protectiveFacts, use);
    if (hashPayload(rechecked.basis) !== hashPayload(checked.basis) ||
        hashPayload(await resolveCaregiverFeedbackSources(client, sourceScope, report.sourceRefs, history.checkins)) !== hashPayload(sourceAuthority)) {
      draftConflict('PLAN_EXECUTION_BASIS_UNAVAILABLE');
    }
    await requireIsolatedExecutionFixture(client, scope, plan, transaction.id, protectiveFacts);
    const live = await readPlanAuthorityLiveness(client, rechecked.current, sessionExpiresAt);
    if (!live.session_live) throwUnauthenticated();
    // SQL binds this exact signed deadline to the locked key cutoff.
    if (!live.release_live || !live.proof_live || (expiresAt && !await draftDeadlineIsCurrent(client, expiresAt))) {
      draftConflict('PLAN_EXECUTION_BASIS_UNAVAILABLE');
    }
    return { caseVersion: kase.version, receipt };
    });
  }, protectedUseLedger));
}

const REVIEW_COMMIT_PROTOCOL = 'xiaoshuyin.phase4.caregiver-case-review.commit.v1';
const REVIEW_READ_PROTOCOL = 'xiaoshuyin.phase4.caregiver-case-review.read.v1';

async function reviewEnvelope(
  client: pg.PoolClient, scope: DraftScope, input: ExecutionReadInput, caseVersion: number,
  sessionExpiresAt: Date, operation: 'CASE_READ' | 'CASE_OPEN_REVIEW', request: unknown,
  snapshot: unknown = null, idempotencyKey = '',
) {
  const { rows: [clock] } = await client.query<{ transaction_id: string; issued_at: Date; result_id: string }>(
    'SELECT pg_current_xact_id()::text AS transaction_id,clock_timestamp() AS issued_at,uuidv7() AS result_id',
  );
  if (!clock) throw new Error('REVIEW_CLOCK_UNAVAILABLE');
  const keyId = process.env['CAREGIVER_DRAFT_COMMIT_KEY_ID'];
  const key = process.env['CAREGIVER_DRAFT_COMMIT_KEY'];
  if (!keyId || !key) invalidDraftCommit('REQUIRED');
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(keyId) || !/^[a-f0-9]{64}$/.test(key)) invalidDraftCommit('INVALID');
  const challenge = ['xiaoshuyin.phase4.caregiver-review-read-key.v1', keyId, clock.transaction_id,
    scope.accountId, scope.personId, scope.familyId, scope.caseId, input.planVersionId].join(':');
  const readKeyMac = createHmac('sha256', Buffer.from(key, 'hex')).update(challenge).digest();
  const { rows: [readKey] } = await client.query<{ accept_until: Date | null }>(
    'SELECT app.lock_caregiver_review_read_key($1,$2,$3,$4) AS accept_until',
    [keyId, scope.caseId, input.planVersionId, readKeyMac],
  ).catch((error: unknown) => {
    if ((error as { code?: unknown } | null)?.code === '55P03') draftConflict('STALE_CASE_VERSION');
    return translateReviewError(error);
  });
  if (!readKey) invalidDraftCommit('INVALID');
  const credentialDeadline = readKey.accept_until?.getTime() ?? Infinity;
  const expiresAt = new Date(Math.min(clock.issued_at.getTime()+30_000,sessionExpiresAt.getTime(),credentialDeadline));
  if (expiresAt<=clock.issued_at) {
    if (sessionExpiresAt<=clock.issued_at) throwUnauthenticated();
    draftConflict('REVIEW_EVIDENCE_UNVERIFIED');
  }
  const protocol = operation === 'CASE_OPEN_REVIEW' ? REVIEW_COMMIT_PROTOCOL : REVIEW_READ_PROTOCOL;
  // PostgreSQL hashes its own JSONB representation on both sides of the
  // signature. The signed envelope stays bounded as persisted history grows.
  const snapshotDigest = snapshot === null ? null : (await client.query<{ digest: string }>(
    "SELECT encode(sha256(convert_to($1::jsonb::text,'UTF8')),'hex') AS digest", [JSON.stringify(snapshot)],
  )).rows[0]!.digest;
  const payload = canonicalJson({ protocol, operation, transactionId: clock.transaction_id, ...scope,
    purpose: 'FAMILY_MANAGEMENT', sessionEpoch: input.session.epoch, sessionExpiresAt: sessionExpiresAt.toISOString(),
    expectedCaseVersion: caseVersion, planVersionId: input.planVersionId, requestCanonical: canonicalJson(request),
    requestHash: hashPayload(request), idempotencyKeyHash: hashPayload(idempotencyKey),
    issuedAt: clock.issued_at.toISOString(), expiresAt: expiresAt.toISOString(), resultId: clock.result_id, snapshot: snapshotDigest });
  return { commit: { ...signCaregiverDraftCommit(payload, protocol), payload }, expiresAt };
}

async function originalReviewFormulation(client: pg.PoolClient, scope: DraftScope, plan: ExactCaregiverPlan) {
  await client.query('SELECT id FROM problem_formulations WHERE id=$1 AND case_id=$2 AND family_id=$3 AND version=$4 FOR SHARE',
    [plan.problem_formulation_id,scope.caseId,scope.familyId,plan.problem_formulation_version]);
  const row = await getProblemFormulationByVersion(client, scope.caseId, plan.problem_formulation_version);
  if (!row || row.id !== plan.problem_formulation_id || row.family_id !== scope.familyId) caseNotFound();
  return ProblemFormulation.parse(toProblemFormulationDto(row));
}

async function reviewFormulationSources(client: pg.PoolClient, scope: DraftScope, formulation: CaregiverReviewSnapshot['formulationSnapshot']) {
  const refs: EvidenceRef[] = [ ...formulation.evidenceRefs, ...formulation.primaryProblem.evidenceRefs,
    ...formulation.keyFactors.flatMap(k => k.evidenceRefs), ...formulation.unknowns.flatMap(u => u.evidenceRefs),
    ...formulation.conflicts.flatMap(c => c.evidenceRefs ?? []),
    ...formulation.dependencyRefs.flatMap(d => d.type === 'EVIDENCE' ? [d.evidence] : []) ];
  const groupIds = new Set<string>();
  for (const conflict of formulation.conflicts) {
    if (conflict.conflictGroupId) {
      groupIds.add(conflict.conflictGroupId);
      continue;
    }
    const pair = await resolveEvidenceRefs(client, scope.caseId, conflict.evidenceRefs ?? []);
    if (pair.missing.length) caseNotFound();
    for (const member of pair.members.values()) {
      if (member.conflictGroupId) groupIds.add(member.conflictGroupId);
    }
  }
  for (const groupId of groupIds) {
    const group = await resolveConflictGroup(client, scope.caseId, groupId);
    if (group.refs.length < 2) caseNotFound();
    refs.push(...group.refs);
  }
  const unique = [...new Map(refs.map(ref => [`${ref.type}:${ref.id.toLowerCase()}`, ref])).values()];
  if ((await listFormulationAccessibleEvidenceRefs(client, scope.caseId, unique)).length !== unique.length) caseNotFound();
  return unique;
}

async function reviewConsentDisclosure(client: pg.PoolClient, dependencies: { type: string; id?: string | undefined; version?: number | string | undefined }[]) {
  for (const dep of dependencies) {
    if (dep.type !== 'CONSENT' || !dep.id) continue;
    const consent = await getConsentRecordForGate(client, dep.id);
    if (!consent || consent.decision !== 'GRANTED' || !consent.is_chain_head || consent.evidence_valid !== true ||
      (dep.version !== undefined && consent.version !== dep.version)) caseNotFound();
  }
}

async function reviewSnapshotSources(client: pg.PoolClient, scope: DraftScope,
  plan: ExactCaregiverPlan, formulation: CaregiverReviewSnapshot['formulationSnapshot'],
  execution: ExecutionTasks, extra: readonly CaregiverFeedbackSourceRef[] = [],
) {
  const goal = await readAuthorizedDraftGoal(client, scope, { goalId: plan.goal_id, goalVersion: plan.goal_version });
  if (!goal) caseNotFound();
  await reviewConsentDisclosure(client, [...formulation.dependencyRefs,...goal.dependency_refs]);
  const formulationRefs = await reviewFormulationSources(client, scope, formulation);
  const refs = [ ...goal.baseline_refs, ...formulationRefs,
    ...goal.dependency_refs.flatMap(d => d.type === 'EVIDENCE' ? [d.evidence] : []),
    ...execution.checkins.map(report => ({ type: 'CHECKIN' as const, id: report.id })),
    ...execution.checkins.flatMap(report => report.sourceRefs), ...extra ];
  return z.array(CaregiverReviewSourceIndexEntry).parse(
    await readCaregiverReviewSourceIndex(client, { ...scope, planVersionId: plan.id }, refs, execution.checkins),
  );
}

async function authorizeStoredReview(client: pg.PoolClient, scope: DraftScope,
  snapshot: z.infer<typeof CaregiverStoredReviewCollection>['items'][number]) {
  if (snapshot.caseId !== scope.caseId || snapshot.reviewerSource !== scope.personId) caseNotFound();
  const plan = await readExactCaregiverDraft(client, { id: snapshot.planVersionId, familyId: scope.familyId, ownerPersonId: scope.personId });
  if (!plan || plan.case_id !== scope.caseId || plan.content_hash !== snapshot.planSnapshot.contentHash ||
    plan.version !== snapshot.planSnapshot.version || plan.problem_formulation_id !== snapshot.formulationSnapshot.id ||
    plan.problem_formulation_version !== snapshot.formulationSnapshot.version) caseNotFound();
  const currentSources = await reviewSnapshotSources(client, scope, plan, snapshot.formulationSnapshot,
    snapshot.executionSnapshot, [...snapshot.sourceIndex.map(entry => entry.ref),
      ...snapshot.benefits, ...snapshot.adverseObservations, ...snapshot.protectiveConditionObservations]);
  if (snapshot.nextAction === 'MAINTENANCE' && hashPayload(currentSources) !== hashPayload(snapshot.sourceIndex)) caseNotFound();
  const storedKeys = new Set(snapshot.sourceIndex.map(entry => `${entry.ref.type}:${entry.ref.id}`));
  // A later conflict peer must neither disappear nor silently enter old free text.
  if (currentSources.some(entry => !storedKeys.has(`${entry.ref.type}:${entry.ref.id}`))) caseNotFound();
  return plan;
}

function translateReviewError(error: unknown): never {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'P4R01') throwUnauthenticated();
  if (code === 'P4R04') caseNotFound();
  const errors: Record<string,string> = { P4R02: 'REVIEW_BASIS_MISMATCH', P4R03: 'REVIEW_ALREADY_OPEN',
    P4R05: 'SAFETY_HOLD_BLOCKED', P4R06: 'CASE_NOT_CURRENT', P4R07: 'STALE_CASE_VERSION',
    P4R08: 'REVIEW_ALREADY_COMPLETE', P4R09: 'REVIEW_EVIDENCE_UNVERIFIED',
    P4R10: 'REVIEW_EVIDENCE_BLOCKED', P4R11: 'PLAN_NOT_CURRENT' };
  if (typeof code === 'string' && errors[code]) draftConflict(errors[code]);
  throw error;
}

type ReviewReadInput = ExecutionReadInput & { view?: 'FULL_HISTORY' | undefined; review?: { id: string; version: number } };

function reviewReadRequest(scope: DraftScope, input: ReviewReadInput) {
  return { familyId: scope.familyId, caseId: scope.caseId, operation: 'READ', planVersionId: input.planVersionId,
    ...(input.view ? { view: input.view } : {}), ...(input.review ? { review: input.review } : {}) };
}

async function signedReviewRows(client: pg.PoolClient, scope: DraftScope, input: ReviewReadInput,
  kase: CaseRow, sessionExpiresAt: Date,
) {
  const signed = await reviewEnvelope(client, scope, input, kase.version, sessionExpiresAt,
    'CASE_READ', reviewReadRequest(scope, input));
  const collection = CaregiverStoredReviewCollection.parse(await readCaregiverCaseReviews(client, signed.commit).catch(translateReviewError));
  if (collection.planVersionId !== input.planVersionId) caseNotFound();
  if (!await draftDeadlineIsCurrent(client, signed.expiresAt)) draftConflict('REVIEW_BASIS_MISMATCH');
  return collection;
}

async function requireMaintenanceProfiles(client: pg.PoolClient, scope: DraftScope,
  sources: Awaited<ReturnType<typeof resolveCaregiverFeedbackSources>>) {
  // The execution scope locks the adult profile and feedback resolution locks
  // guardian subjects. Legacy 003 observations need the same DB-clock check
  // even when they have no protection binding.
  const people = new Set([scope.personId]);
  for (const source of sources) {
    if (source.ref.type !== 'OBSERVATION') continue;
    people.add(source.sourcePersonId);
    if (source.subjectPersonId) people.add(source.subjectPersonId);
  }
  for (const personId of people) {
    const profile = await getComplianceProfileForCaseAuthorization(client, personId);
    if (!profile?.is_effective ||
        !hasKnownAgeAuthority({ ageBand: profile.age_band, verifiedSource: profile.verified_source }) ||
        (personId === scope.personId && (profile.age_band !== 'ADULT' || profile.minor_mode))) caseNotFound();
  }
}

async function discloseReviewVersion(client: pg.PoolClient, scope: DraftScope,
  snapshot: z.infer<typeof CaregiverStoredReviewCollection>['items'][number]) {
  await authorizeStoredReview(client, scope, snapshot);
  if (snapshot.nextAction === 'MAINTENANCE') {
    const sources = await resolveCaregiverFeedbackSources(client, { ...scope, planVersionId: snapshot.planVersionId },
      snapshot.protectiveConditionObservations, snapshot.executionSnapshot.checkins);
    await requireMaintenanceProfiles(client, scope, sources);
    const { rows: [row] } = await client.query<{ observation_clock: Date }>('SELECT clock_timestamp() AS observation_clock');
    const now = row?.observation_clock.getTime();
    const completed = Date.parse(snapshot.completedAt);
    const refs = snapshot.protectiveConditionObservations;
    if (now === undefined || !Number.isFinite(now) || !Number.isFinite(completed) || completed > now ||
        !refs.length || new Set(refs.map(ref => ref.id)).size !== refs.length) caseNotFound();
    let expired = false;
    for (const ref of refs) {
      const source = snapshot.sourceIndex.find(entry => entry.ref.type === ref.type && entry.ref.id === ref.id);
      if (ref.type !== 'OBSERVATION' || !source || source.observationValueState !== 'KNOWN' ||
          source.confirmationStatus === 'DISPUTED' || source.conflictGroupId !== null) caseNotFound();
      if (source.validFrom !== null && !(Date.parse(source.validFrom) <= completed)) caseNotFound();
      if (source.validUntil === null) continue;
      const end = Date.parse(source.validUntil);
      if (!(end > completed)) caseNotFound();
      if (end <= now) expired = true;
    }
    if (expired) return { id: snapshot.id, version: 2, completedAt: snapshot.completedAt,
      state: 'COMPLETED_BASIS_EXPIRED' } as const;
  }
  if (snapshot.version === 1 || snapshot.completionBasis === null) return snapshot;
  // Only independently restricted completion text may be redacted. The base
  // and every public result/source-index field were authorized above.
  try {
    await resolveCaregiverFeedbackSources(client, { ...scope, planVersionId: snapshot.planVersionId },
      snapshot.completionBasis.sourceRefs, snapshot.executionSnapshot.checkins);
    return snapshot;
  } catch (error) {
    if ((error as { statusCode?: unknown } | null)?.statusCode !== 404) throw error;
    return { ...snapshot, completionBasis: null };
  }
}

const confirmedReturnCandidate = z.strictObject({
  planVersionId: z.uuid(),
  reviewId: z.uuid(),
  state: z.enum(['SCHEDULED', 'CANCELLED']),
  dueAt: z.iso.datetime({ precision: 6 }),
  timezone: z.string().min(1),
});

type ConfirmedReturnInput = Pick<ExecutionReadInput, 'actor' | 'session' | 'caseId'>;
type ConfirmedReturnView = 'CURRENT_CONFIRMED_RETURN' | 'CURRENT_CONFIRMED_RETURN_REVIEW_ENTRY';

async function authorizedConfirmedReturn(client: pg.PoolClient, scope: DraftScope,
  input: ConfirmedReturnInput & { view: ConfirmedReturnView }, kase: CaseRow, sessionExpiresAt: Date,
  executionPlanId?: string,
) {
  const row = await readCaregiverCurrentConfirmedReturn(client, scope.caseId);
  if (!row) caseNotFound();
  const { view } = input;
  if (row.candidate === null) return null;
  const candidate = confirmedReturnCandidate.parse(row.candidate);
  const { planVersionId, reviewId, state } = candidate;
  if (executionPlanId && (state !== 'SCHEDULED' || planVersionId !== executionPlanId)) return null;
  if (view === 'CURRENT_CONFIRMED_RETURN_REVIEW_ENTRY') {
    if (state !== 'SCHEDULED' || !kase.is_primary || kase.status !== 'OPEN' || kase.phase !== 'EXECUTION') return null;
    try {
      await requireFamilyAction(client, { ...scope, action: 'CASE_OPEN_REVIEW', purpose: 'FAMILY_MANAGEMENT',
        resource: { type: 'CASE', familyId: scope.familyId, caseId: scope.caseId } });
    } catch (error) {
      if (isKnownAuthorizationDenial(error)) return null;
      throw error;
    }
  }
  try {
    const plan = await readExactCaregiverDraft(client, { id: planVersionId, familyId: scope.familyId, ownerPersonId: scope.personId });
    if (!plan || plan.case_id !== scope.caseId) return null;
    await requireFeedbackGoalDisclosure(client, scope, plan);
    const { items } = await signedReviewRows(client, scope, { ...input, planVersionId,
      view: 'FULL_HISTORY', review: { id: reviewId, version: 2 } }, kase, sessionExpiresAt);
    // The signed reader returns both versions of the requested Review ID.
    const completed = items.filter(snapshot => snapshot.id === reviewId && snapshot.version === 2);
    const [snapshot] = completed;
    if (completed.length !== 1 || !snapshot || snapshot.planVersionId !== planVersionId ||
        snapshot.nextAction !== 'CONTINUE') return null;
    if (executionPlanId && snapshot.caseVersion !== kase.version) return null;
    await authorizeStoredReview(client, scope, snapshot);
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 'CASE_NOT_FOUND') return null;
    throw error;
  }
  return candidate;
}

// Keep the Case lock and original disclosure checks through the caller's transaction.
// Only the internal consumer receives the source IDs needed to bind its own operation.
export function withCurrentConfirmedCaregiverReturn<T>(
  pool: pg.Pool, input: ConfirmedReturnInput,
  run: (client: pg.PoolClient, scope: DraftScope,
    source: z.infer<typeof confirmedReturnCandidate> & { caseVersion: number }) => Promise<T>,
) {
  return withCaregiverExecutionScope(pool, input, 'CASE_READ', async (client, scope, kase, sessionExpiresAt) => {
    const candidate = await authorizedConfirmedReturn(client, scope, { ...input, view: 'CURRENT_CONFIRMED_RETURN' },
      kase, sessionExpiresAt);
    if (!candidate) caseNotFound();
    return run(client, scope, { ...candidate, caseVersion: kase.version });
  });
}

export function readCurrentConfirmedCaregiverReturn(
  pool: pg.Pool, input: ConfirmedReturnInput & { view: ConfirmedReturnView },
) {
  return withCaregiverExecutionScope(pool, input, 'CASE_READ', async (client, scope, kase, sessionExpiresAt) => {
    const candidate = await authorizedConfirmedReturn(client, scope, input, kase, sessionExpiresAt);
    const { view } = input;
    const unavailable = { caseVersion: kase.version, collection: { view, state: 'UNAVAILABLE' } } as const;
    if (!candidate) return unavailable;
    const { planVersionId, state, dueAt, timezone } = candidate;
    if (view === 'CURRENT_CONFIRMED_RETURN_REVIEW_ENTRY') {
      const exact = { actor: input.actor, session: input.session, caseId: input.caseId, planVersionId };
      const pendingRead = await reviewEnvelope(client, scope, exact, kase.version, sessionExpiresAt,
        'CASE_READ', reviewReadRequest(scope, exact));
      if (await readCaregiverCaseReviewReservation(client, pendingRead.commit).catch(translateReviewError) !== 'NONE') return unavailable;
      if (!await draftDeadlineIsCurrent(client, pendingRead.expiresAt)) draftConflict('REVIEW_BASIS_MISMATCH');
      const collection: z.infer<typeof CaregiverConfirmedReturnReviewEntry> = {
        view, state: 'SCHEDULED', dueAt, timezone, trackingMode: 'USER_INITIATED_RETURN', planVersionId,
      };
      return { caseVersion: kase.version, collection };
    }
    const collection: z.infer<typeof CaregiverCurrentConfirmedReturn> = {
      view, state, dueAt, timezone, trackingMode: 'USER_INITIATED_RETURN',
    };
    return { caseVersion: kase.version, collection };
  });
}

async function signedReviewHistory(client: pg.PoolClient, scope: DraftScope, input: ReviewReadInput,
  kase: CaseRow, sessionExpiresAt: Date, discover: boolean, rules?: CaregiverReviewRulesResolver,
) {
  const collection = await signedReviewRows(client, scope, input, kase, sessionExpiresAt);
  const maintenance = collection.items.filter(item => item.nextAction === 'MAINTENANCE');
  if (discover && (maintenance.length !== 1 || maintenance[0]?.caseVersion !== kase.version)) caseNotFound();
  if (maintenance.length && kase.status === 'SAFETY_HOLD') caseNotFound();
  const disclosures = new Map<string, { grantUntil: number; observationUntil: number }>();
  for (const completion of maintenance) {
    const originals = collection.items.filter(item => item.version === 1 && item.id === completion.id);
    if (input.view !== 'FULL_HISTORY' || completion.planVersionId !== input.planVersionId ||
        originals.length !== 1 || originals[0]?.planVersionId !== input.planVersionId) caseNotFound();
    const original = originals[0];
    if (!original || original.version !== 1) caseNotFound();
    const limits = await checkProtectionHistory(client, scope, input, kase, sessionExpiresAt, original,
      completion.protectiveConditionObservations, rules);
    if (limits) disclosures.set(original.id, limits);
  }
  const items = [];
  for (const snapshot of collection.items) items.push(await discloseReviewVersion(client, scope, snapshot));
  // Even an empty history needs current access to the exact original basis.
  if (!collection.items.length) {
    const plan = await readExactCaregiverDraft(client, { id: input.planVersionId, familyId: scope.familyId, ownerPersonId: scope.personId });
    if (!plan || plan.case_id !== scope.caseId) caseNotFound();
    await reviewSnapshotSources(client, scope, plan, await originalReviewFormulation(client, scope, plan),
      await readFeedbackCollection(client, scope, plan.id));
  }
  if (!await draftDeadlineIsCurrent(client, sessionExpiresAt)) throwUnauthenticated();
  if (disclosures.size) {
    // The original authorization may expire during any of the asynchronous
    // disclosures above. Only natural observation expiry permits a thin row.
    const { rows: [clock] } = await client.query('SELECT clock_timestamp() AS at');
    const now = clock.at.getTime();
    for (const [index, item] of items.entries()) {
      if (item.version !== 2) continue;
      const limits = disclosures.get(item.id);
      if (!limits) continue;
      if (now >= limits.grantUntil) caseNotFound();
      if (now >= limits.observationUntil) items[index] = { id: item.id, version: 2, completedAt: item.completedAt,
        state: 'COMPLETED_BASIS_EXPIRED' } as const;
    }
  }
  return input.view === 'FULL_HISTORY'
    ? CaregiverReviewFullHistoryCollection.parse({ ...collection, items })
    : CaregiverReviewCollection.parse({ ...collection, items });
}

export function listCaregiverPlanReviews(pool: pg.Pool, input: ReviewReadInput |
  (Omit<ExecutionReadInput, 'planVersionId'> & { view: 'FULL_HISTORY' }), rules?: CaregiverReviewRulesResolver) {
  return withCaregiverExecutionScope(pool, input, 'CASE_READ', async (client, scope, kase, sessionExpiresAt) => {
    const discover = !('planVersionId' in input);
    if (discover && (input.view !== 'FULL_HISTORY' || kase.status !== 'OPEN' || !kase.is_primary ||
        kase.phase !== 'MAINTENANCE')) caseNotFound();
    const planVersionId = discover ? await readActiveCaregiverPlanId(client, scope) : input.planVersionId;
    if (!planVersionId) caseNotFound();
    const collection = await signedReviewHistory(client, scope, { ...input, planVersionId }, kase, sessionExpiresAt, discover, rules);
    return { caseVersion: kase.version, collection };
  });
}

export function openCaregiverPlanReview(pool: pg.Pool, input: CaregiverCommandInput,
  body: z.infer<typeof CaregiverOpenReviewRequest>,
) {
  const requestBody = CaregiverOpenReviewRequest.parse(body);
  return withCaregiverExecutionScope(pool, input, 'CASE_OPEN_REVIEW', async (client, scope, kase, sessionExpiresAt) => {
    const readInput = { ...input, planVersionId: requestBody.planVersionId };
    const request = { familyId: scope.familyId, caseId: scope.caseId, expectedCaseVersion: input.expectedCaseVersion,
      command: { action: 'CASE_OPEN_REVIEW', body: requestBody } };
    const idempotency = { ...input.actor, purpose: 'FAMILY_MANAGEMENT', commandType: 'CASE_OPEN_REVIEW' as const,
      idempotencyKey: input.idempotencyKey, requestHash: hashPayload(request) };
    await lockIdempotentCommandInTransaction(client, idempotency);
    const prior = await peekIdempotentCommandInTransaction(client, idempotency);
    if (prior?.action === 'MISMATCH') draftConflict('IDEMPOTENCY_CONFLICT');
    if (prior?.action === 'REPLAY') {
      const receipt = CaregiverReviewOpenView.parse(prior.body);
      const history = await signedReviewRows(client, scope, { ...readInput, review: { id: receipt.id, version: 1 } }, kase, sessionExpiresAt);
      const persisted = history.items.find(item => item.id === receipt.id && item.version === 1);
      if (!persisted || hashPayload(persisted)!==hashPayload(receipt)) caseNotFound();
      await authorizeStoredReview(client, scope, persisted);
      return { caseVersion: kase.version, receipt };
    }
    const progression = decideOrdinaryProgression(kase.status);
    if (!progression.allowed) draftConflict(progression.code === 'SAFETY_HOLD_BLOCKED' ? progression.code : 'CASE_NOT_CURRENT');
    if (!kase.is_primary || kase.status !== 'OPEN') draftConflict('CASE_NOT_CURRENT');
    if (kase.phase === 'REVIEW') draftConflict('REVIEW_ALREADY_OPEN');
    if (kase.phase !== 'EXECUTION') draftConflict('CASE_NOT_CURRENT');
    if (kase.version !== input.expectedCaseVersion) draftConflict('STALE_CASE_VERSION');
    const pendingRead = await reviewEnvelope(client, scope, readInput, kase.version, sessionExpiresAt,
      'CASE_READ', reviewReadRequest(scope, readInput));
    if (await readPendingCaregiverCaseReview(client, pendingRead.commit).catch(translateReviewError) !== null) {
      draftConflict('REVIEW_ALREADY_OPEN');
    }
    const plan = await readExactCaregiverDraft(client, { id: requestBody.planVersionId, familyId: scope.familyId, ownerPersonId: scope.personId });
    if (!plan || plan.case_id !== scope.caseId) caseNotFound();
    const goal = await readAuthorizedDraftGoal(client, scope, { goalId: plan.goal_id, goalVersion: plan.goal_version });
    const validation = await readPlanValidation(client, plan.id);
    if (!goal || !validation?.parent_confirmation || !['ACTIVE','PAUSED'].includes(plan.status)) draftConflict('REVIEW_BASIS_MISMATCH');
    const formulationSnapshot = await originalReviewFormulation(client, scope, plan);
    const executionSnapshot = await readFeedbackCollection(client, scope, plan.id);
    const sourceIndex = await reviewSnapshotSources(client, scope, plan, formulationSnapshot, executionSnapshot);
    const snapshot = { formulationSnapshot, executionSnapshot, sourceIndex, goalParentActions: goal.parent_actions,
      goal: { goal: { id: plan.goal_id, version: plan.goal_version },
        formulation: { id: plan.problem_formulation_id, version: plan.problem_formulation_version },
        baselineRefs: goal.baseline_refs, targetDescription: goal.target_description, observationMethod: goal.observation_method,
        observationWindow: goal.observation_window, protectiveConditions: goal.protective_conditions,
        reviewPoint: goal.review_point, reviewState: goal.review_state },
      planSnapshot: CaregiverReviewPlanSnapshot.parse({ id: plan.id, version: plan.version, contentHash: plan.content_hash,
        caseId: scope.caseId, ownerPersonId: plan.owner_person_id, planFormat: 'ACTION_PLAN', rationale: plan.rationale,
        tasks: plan.tasks, reviewAt: plan.review_at.toISOString(), reviewConditions: plan.review_conditions,
        adjustConditions: plan.adjust_conditions, pauseConditions: plan.pause_conditions, safetyConditions: plan.safety_conditions,
        release: { definitionId: plan.intervention_definition_id, definitionVersion: plan.intervention_definition_version,
          contentHash: plan.intervention_definition_hash }, interventionInstanceId: plan.intervention_instance_id,
        interventionRationale: plan.intervention_rationale, confirmation: validation.parent_confirmation }) };
    const signed = await reviewEnvelope(client, scope, readInput, kase.version, sessionExpiresAt,
      'CASE_OPEN_REVIEW', request, snapshot, input.idempotencyKey);
    const outcome = await runLockedIdempotentCommandInTransaction(client, idempotency, async () => ({ status: 200,
      body: CaregiverReviewOpenView.parse(await writeCaregiverCaseReview(client, signed.commit).catch(translateReviewError)) }));
    if (outcome.action === 'MISMATCH') draftConflict('IDEMPOTENCY_CONFLICT');
    const receipt = CaregiverReviewOpenView.parse(outcome.body);
    await authorizeStoredReview(client, scope, receipt);
    if (!await draftDeadlineIsCurrent(client, signed.expiresAt)) draftConflict('REVIEW_BASIS_MISMATCH');
    return { caseVersion: receipt.caseVersion, receipt };
  });
}

type MaintenanceRequest = z.infer<typeof CaregiverMaintenanceRequest>;
const maintenanceProtocol = 'xiaoshuyin.phase4.caregiver-case-review.maintenance.v1';

async function currentMaintenance(client: pg.PoolClient, scope: DraftScope, input: ExecutionReadInput,
  kase: CaseRow, sessionExpiresAt: Date, rules?: CaregiverReviewRulesResolver) {
  if (kase.status !== 'OPEN' || !kase.is_primary || kase.phase !== 'MAINTENANCE') caseNotFound();
  const read = { ...input, view: 'FULL_HISTORY' as const };
  const signed = await reviewEnvelope(client, scope, read, kase.version, sessionExpiresAt,
    'CASE_READ', reviewReadRequest(scope, read));
  const { keyId, payload, mac } = signed.commit;
  const { rows: [row] } = await client.query<{ entry: unknown }>(
    'SELECT app.read_case_maintenance($1,$2,$3) AS entry', [keyId, payload, mac]
  ).catch(translateReviewError);
  if (!row?.entry) caseNotFound();
  const { receipt, sourceRefs } = z.strictObject({
    receipt: CaregiverMaintenanceView, sourceRefs: CaregiverMaintenanceRequest.shape.sourceRefs,
  }).parse(row.entry);
  const execution = await readFeedbackCollection(client, scope, input.planVersionId);
  const sources = await resolveCaregiverFeedbackSources(client, { ...scope, planVersionId: input.planVersionId }, sourceRefs, execution.checkins);
  await requireMaintenanceProfiles(client, scope, sources);
  if (receipt.planVersionId !== input.planVersionId || receipt.caseVersion !== kase.version) caseNotFound();
  const history = await signedReviewRows(client, scope, read, kase, sessionExpiresAt);
  const original = history.items.find(item => item.id === receipt.review.id && item.version === 1);
  if (!original || original.version !== 1) caseNotFound();
  const plan = await authorizeStoredReview(client, scope, original);
  // A correction can invalidate the exact Goal without advancing the Case.
  // Gate current advice and replay here, leaving historical disclosure intact.
  const formulation = await lockCurrentProblemFormulation(client, scope.caseId);
  const goal = await lockActiveGoal(client, scope.caseId);
  if (!goal || goal.goal_id !== plan.goal_id || goal.version !== plan.goal_version ||
      goal.goal_id !== original.goal.goal.id || goal.version !== original.goal.goal.version ||
      goal.confirmation_state !== 'CONFIRMED' || goal.review_state !== 'CURRENT' ||
      !formulation || formulation.id !== plan.problem_formulation_id || formulation.version !== plan.problem_formulation_version ||
      !isProblemFormulationAuthoritativeExecutionBasis(formulation) || plan.intervention_review_state !== 'CURRENT' ||
      (await latestCaregiverDraftVersion(client, scope))?.id !== plan.id) caseNotFound();
  const limits = await checkProtectionHistory(client, scope, input, kase, sessionExpiresAt, original, sourceRefs, rules);
  if (!await draftDeadlineIsCurrent(client, signed.expiresAt)) draftConflict('REVIEW_EVIDENCE_UNVERIFIED');
  if (limits) {
    const cutoff = Math.min(limits.grantUntil, limits.observationUntil);
    if (Number.isFinite(cutoff) && !await draftDeadlineIsCurrent(client, new Date(cutoff))) caseNotFound();
  }
  return receipt;
}

export function readCaregiverMaintenance(pool: pg.Pool, input: ExecutionReadInput, rules?: CaregiverReviewRulesResolver) {
  return withCaregiverExecutionScope(pool, input, 'CASE_READ', async (client, scope, kase, sessionExpiresAt) => ({
    caseVersion: kase.version, collection: await currentMaintenance(client, scope, input, kase, sessionExpiresAt, rules),
  }));
}

const REVIEW_COMPLETE_PROTOCOL = 'xiaoshuyin.phase4.caregiver-case-review.complete.v1';
const ruleRefList = CaregiverReviewCompletedView.shape.benefits;
const reviewRuleRelease = z.strictObject({
  definitionId: z.string().uuid(), definitionVersion: z.number().int().positive(),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/), scenePackageVersion: z.string().min(1),
  approvalProofRef: z.string().min(1), approvalArtifactIdentity: z.string().min(1),
});
const reviewRuleDecision = z.strictObject({
  state: z.enum(['PASS', 'BLOCK', 'UNKNOWN']), bindingDigest: z.string().regex(/^[a-f0-9]{64}$/),
  policy: z.strictObject({ key: z.string().min(1).regex(/\S/), version: z.string().min(1).regex(/\S/),
    contentHash: z.string().regex(/^[a-f0-9]{64}$/) }),
  criteriaDigest: z.string().regex(/^[a-f0-9]{64}$/), release: reviewRuleRelease,
  action: z.enum(['CONTINUE', 'ADJUST_PLAN', 'REASSESS']),
  actionSupport: z.enum(['UNCHANGED_PLAN', 'MATERIAL_PLAN_ADJUSTMENT', 'MATERIAL_FORMULATION_CHANGE']),
  evidenceRefs: ruleRefList.min(1), outcomeCandidate: z.enum(['IMPROVED', 'NO_CHANGE', 'WORSENED', 'UNKNOWN']),
  benefits: ruleRefList, adverseObservations: ruleRefList, protectiveConditionObservations: ruleRefList,
  uncertainty: CaregiverReviewCompletedView.shape.uncertainty,
  validUntil: z.iso.datetime().nullable(),
});
const maintenanceDecision = reviewRuleDecision.extend({
  state: z.literal('PASS'), action: z.literal('MAINTENANCE'), actionSupport: z.literal('PROTECTED_IMPROVEMENT'),
  outcomeCandidate: z.literal('IMPROVED'), protectiveConditionObservations: ruleRefList.min(1),
  validUntil: z.iso.datetime(),
  protectionEvidence: z.array(z.strictObject({ conditionIndex: z.number().int().nonnegative(),
    observation: z.strictObject({ type: z.literal('OBSERVATION'), id: z.string().uuid() }) })).min(1),
  maintenance: CaregiverMaintenanceView.pick({ stableConditions: true, retainedPractices: true,
    checkpoints: true, relapseSignals: true, reentryConditions: true }),
});
type ReviewCriteria = NonNullable<Awaited<ReturnType<typeof getExactInterventionDefinition>>>['semantic']['review_window_and_criteria'];

export type CaregiverReviewRuleInput = Readonly<DraftScope & {
  purpose: 'FAMILY_MANAGEMENT'; transactionId: string; caseVersion: number;
  review: { id: string; version: 1 }; plan: { id: string; version: number; contentHash: string };
  release: z.infer<typeof reviewRuleRelease>; criteria: ReviewCriteria;
  snapshot: CaregiverReviewSnapshot; request: CaregiverReviewCompletionRequest | MaintenanceRequest;
  selectedProtections?: readonly observations.Selection[];
  currentSources: readonly z.infer<typeof CaregiverReviewSourceIndexEntry>[];
  currentValidity: { plan: string; intervention: string; goal: string; formulation: string };
}>;

/** The existing versioned Policy/criteria owner, not an AI decision provider.
 * It must read the exact input under this physical transaction and keep the
 * approved rule/use/evidence protection through settlement. Missing composition
 * returns no grant. A free-text criterion, request or stored receipt is never a
 * default implementation. The isolated test source is explicitly TEST_ONLY. */
export interface CaregiverReviewRulesResolver extends observations.ProtectionOwner {
  readProtected(tx: pg.PoolClient, input: CaregiverReviewRuleInput): Promise<z.infer<typeof reviewRuleDecision> | z.infer<typeof maintenanceDecision> | null>;
}

async function requireSupportedReviewRule(client: pg.PoolClient, input: CaregiverReviewRuleInput,
  owner: CaregiverReviewRulesResolver, use: ProtectedUseContext) {
  const rule = input.request.operation === 'ENTER_MAINTENANCE' ? maintenanceDecision : reviewRuleDecision;
  const parsed = rule.safeParse(await owner.readProtected(client, input));
  if (!parsed.success) draftConflict('REVIEW_EVIDENCE_UNVERIFIED');
  const result = parsed.data;
  if (result.state !== 'PASS') draftConflict(result.state === 'BLOCK' ? 'REVIEW_EVIDENCE_BLOCKED' : 'REVIEW_EVIDENCE_UNVERIFIED');
  const support = { CONTINUE: 'UNCHANGED_PLAN', ADJUST_PLAN: 'MATERIAL_PLAN_ADJUSTMENT',
    REASSESS: 'MATERIAL_FORMULATION_CHANGE' } as const;
  if (input.request.operation === 'ENTER_MAINTENANCE') {
    const observed = result.protectiveConditionObservations;
    const conditions = input.snapshot.goal.protectiveConditions;
    if (input.selectedProtections?.some((entry,index) => entry.observation.id !== observed[index]?.id ||
        result.policy.key !== entry.policyKey || result.policy.version !== String(entry.policyVersion) ||
        result.policy.contentHash !== entry.policyHash)) observations.invalidObservation();
    if (result.action !== 'MAINTENANCE' || conditions.length === 0 || observed.length !== conditions.length ||
        result.protectionEvidence.length !== conditions.length || new Set(observed.map(ref => ref.id)).size !== observed.length ||
        result.protectionEvidence.some((pair, index) => pair.conditionIndex !== index || pair.observation.id !== observed[index]?.id) ||
        observed.some(ref => ref.type !== 'OBSERVATION' ||
          !input.request.sourceRefs.some(requested => requested.type === ref.type && requested.id === ref.id) ||
          !input.currentSources.some(source =>
          source.ref.type === ref.type && source.ref.id === ref.id && source.observationValueState === 'KNOWN' &&
          source.confirmationStatus !== 'DISPUTED' && source.conflictGroupId === null))) {
      draftConflict('REVIEW_EVIDENCE_UNVERIFIED');
    }
    for (const ref of observed) {
      const source = input.currentSources.find(entry => entry.ref.type === ref.type && entry.ref.id === ref.id);
      if (source?.validUntil) use.boundary.restrictTo(source.validUntil);
    }
  } else if (result.action !== input.request.requestedNextAction || result.actionSupport !== support[input.request.requestedNextAction]) {
    draftConflict('REVIEW_EVIDENCE_BLOCKED');
  }
  if (result.bindingDigest !== hashPayload(input) || result.criteriaDigest !== hashPayload(input.criteria) ||
      hashPayload(result.release) !== hashPayload(input.release)) draftConflict('REVIEW_EVIDENCE_UNVERIFIED');
  const available = new Set(input.currentSources.map(entry => `${entry.ref.type}:${entry.ref.id}`));
  const evidence = new Set(result.evidenceRefs.map(ref => `${ref.type}:${ref.id}`));
  if (result.evidenceRefs.some(ref => !available.has(`${ref.type}:${ref.id}`)) ||
      [...result.benefits, ...result.adverseObservations, ...result.protectiveConditionObservations]
        .some(ref => !evidence.has(`${ref.type}:${ref.id}`))) draftConflict('REVIEW_EVIDENCE_UNVERIFIED');
  use.boundary.restrictTo(result.validUntil);
  await use.boundary();
  return result;
}

function translateCompletionFailure(error: unknown): never {
  if (error instanceof ProtectedCommitAcknowledgmentLost) throw error;
  if (error instanceof ProtectedInterventionUseDenied) draftConflict('REVIEW_EVIDENCE_UNVERIFIED');
  // Drizzle wraps deferred-constraint/COMMIT errors. Keep their real public
  // contract, without treating an unknown failure or acknowledgment as success.
  let cause = (error as { cause?: unknown } | null)?.cause;
  for (let depth = 0; cause && depth < 8; depth++) {
    const state = (cause as { code?: unknown }).code;
    if (typeof state === 'string' && /^P4R(0[1-9]|1[01])$/.test(state)) return translateReviewError(cause);
    cause = (cause as { cause?: unknown }).cause;
  }
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'ELIGIBILITY_BLOCKED') draftConflict('REVIEW_EVIDENCE_BLOCKED');
  if (['ELIGIBILITY_UNVERIFIED', 'PLAN_EXECUTION_BASIS_UNAVAILABLE', 'PLAN_VALIDATION_STALE',
    'FORMULATION_NOT_CURRENT', 'GOAL_NOT_CURRENT', 'SCENE_PACKAGE_UNAVAILABLE'].includes(String(code))) {
    draftConflict('REVIEW_EVIDENCE_UNVERIFIED');
  }
  return translateReviewError(error);
}

/** One Review command; SQL owns the Case transition and finite action effects,
 * while the existing Drizzle transaction owns its pg-boss INSERT and receipt. */
export function completeCaregiverPlanReview(pool: pg.Pool, input: CaregiverCommandInput,
  body: CaregiverReviewCompletionRequest | MaintenanceRequest, protectiveFacts?: CaregiverProtectiveFactsResolver,
  protectedUseLedger?: ProtectedInterventionUseLedger, reviewRules?: CaregiverReviewRulesResolver,
) {
  const requestBody = body.operation === 'ENTER_MAINTENANCE'
    ? CaregiverMaintenanceRequest.parse(body) : CaregiverCompleteReviewRequest.parse(body);
  const action = requestBody.operation === 'ENTER_MAINTENANCE' ? 'CASE_ENTER_MAINTENANCE' : 'CASE_COMPLETE_REVIEW';
  const protocol = requestBody.operation === 'ENTER_MAINTENANCE' ? maintenanceProtocol : REVIEW_COMPLETE_PROTOCOL;
  return recoverProtectedReceipt(recovering => withCaregiverExecutionScope(pool, input, action,
    async (client, scope, kase, sessionExpiresAt, protectedScope, tx) => {
    const readInput: ReviewReadInput = { ...input, planVersionId: requestBody.planVersionId,
      view: 'FULL_HISTORY', review: requestBody.review };
    const request = { familyId: scope.familyId, caseId: scope.caseId, expectedCaseVersion: input.expectedCaseVersion,
      command: { action, body: requestBody } };
    const idempotency = { ...input.actor, purpose: 'FAMILY_MANAGEMENT', commandType: action as typeof action,
      idempotencyKey: input.idempotencyKey, requestHash: hashPayload(request) };
    await lockIdempotentCommandInTransaction(client, idempotency);
    const prior = await peekIdempotentCommandInTransaction(client, idempotency);
    requireRecoveryReceipt(recovering, prior);
    if (prior?.action === 'MISMATCH') draftConflict('IDEMPOTENCY_CONFLICT');
    const rows = await signedReviewRows(client, scope, readInput, kase, sessionExpiresAt);
    const original = rows.items.find((row): row is CaregiverReviewSnapshot => row.id === requestBody.review.id && row.version === 1);
    if (!original || original.planVersionId !== requestBody.planVersionId) caseNotFound();
    await authorizeStoredReview(client, scope, original);
    const completed = rows.items.find((row): row is CaregiverCompletedReview => row.id === original.id && row.version === 2 && row.nextAction !== 'MAINTENANCE');
    if (prior?.action === 'REPLAY') {
      if (requestBody.operation === 'ENTER_MAINTENANCE') {
        const receipt = await currentMaintenance(client, scope, { ...input, planVersionId: requestBody.planVersionId }, kase, sessionExpiresAt, reviewRules);
        if (receipt.review.id !== original.id || hashPayload(receipt) !== hashPayload(prior.body)) caseNotFound();
        return { caseVersion: kase.version, receipt };
      }
      const receipt = CaregiverReviewCompletedView.parse(prior.body);
      if (!completed || hashPayload(completed) !== hashPayload(receipt) || requestBody.review.version !== 1) caseNotFound();
      const disclosed = CaregiverReviewCompletedView.parse(await discloseReviewVersion(client, scope, completed));
      return { caseVersion: kase.version, receipt: disclosed };
    }
    if (requestBody.review.version !== 1) draftConflict('REVIEW_BASIS_MISMATCH');
    if (completed || (await readVoluntaryDecisionRows(client, scope, readInput, kase, sessionExpiresAt))
      .history.some(decision => decision.pause.review.id === original.id)) draftConflict('REVIEW_ALREADY_COMPLETE');
    const progression = decideOrdinaryProgression(kase.status);
    if (!progression.allowed) draftConflict(progression.code === 'SAFETY_HOLD_BLOCKED' ? progression.code : 'CASE_NOT_CURRENT');
    if (kase.status !== 'OPEN' || !kase.is_primary || kase.phase !== 'REVIEW') draftConflict('CASE_NOT_CURRENT');
    if (input.expectedCaseVersion !== kase.version) draftConflict('STALE_CASE_VERSION');
    if (!reviewRules) draftConflict('REVIEW_EVIDENCE_UNVERIFIED');
    const keyDeadline = await lockConfiguredCaregiverProtectedWriteKey(client, action, scope.caseId, requestBody.planVersionId);
    // The read verifier binds the exact Review; every mutable dependent is
    // locked at its write strength before the professional interval is acquired.
    const lock = await reviewEnvelope(client, scope, readInput, kase.version, sessionExpiresAt,
      'CASE_READ', reviewReadRequest(scope, readInput));
    const targets = await lockCaregiverReviewCompletion(client, lock.commit).catch(translateCompletionFailure);
    const plan = await readExactCaregiverDraft(client, { id: requestBody.planVersionId, familyId: scope.familyId, ownerPersonId: scope.personId });
    if (!plan || plan.case_id !== scope.caseId || plan.content_hash !== original.planSnapshot.contentHash ||
        plan.version !== original.planSnapshot.version) draftConflict('REVIEW_BASIS_MISMATCH');
    const goal = await readAuthorizedDraftGoal(client, scope, { goalId: plan.goal_id, goalVersion: plan.goal_version });
    if (!goal) caseNotFound();
    const formulation = await originalReviewFormulation(client, scope, plan);
    const execution = await readFeedbackCollection(client, scope, plan.id);
    const currentSources = await reviewSnapshotSources(client, scope, plan, original.formulationSnapshot,
      original.executionSnapshot, requestBody.sourceRefs);
    const sourceAuthority = await resolveCaregiverFeedbackSources(client, { ...scope, planVersionId: plan.id }, requestBody.sourceRefs, execution.checkins);
    if (requestBody.operation === 'ENTER_MAINTENANCE') await requireMaintenanceProfiles(client, scope, sourceAuthority);
    const selected = await selectedProtections(client, scope, readInput, kase, sessionExpiresAt,
      original, requestBody.sourceRefs, reviewRules, requestBody.operation === 'ENTER_MAINTENANCE');
    return withProtectedUse(client, protectedScope, {
      actor: scope, familyId: scope.familyId, caseId: scope.caseId, sessionExpiresAt, definition: planRelease(plan),
    }, async use => {
      if (!use.witness.proof.scope.stages.includes('REVIEW') ||
          (requestBody.operation === 'COMPLETE' && requestBody.requestedNextAction === 'CONTINUE' && !use.witness.proof.scope.stages.includes('EXECUTION'))) {
        draftConflict('REVIEW_EVIDENCE_UNVERIFIED');
      }
      const criteria = use.witness.request.definitionSemantic.review_window_and_criteria;
      if (!criteria.criteria.length || hashPayload(criteria.criteria) !== hashPayload(plan.review_conditions)) {
        draftConflict('REVIEW_EVIDENCE_UNVERIFIED');
      }
      const { rows: [physical] } = await client.query<{ id: string }>('SELECT pg_current_xact_id()::text AS id');
      if (!physical) throw new Error('REVIEW_TRANSACTION_UNAVAILABLE');
      let executionBasis: Awaited<ReturnType<typeof resolveCurrentPlanBasis>> | undefined;
      if (requestBody.operation === 'COMPLETE' && requestBody.requestedNextAction === 'CONTINUE') {
        const latest = await latestCaregiverDraftVersion(client, scope);
        const validation = await readPlanValidation(client, plan.id);
        executionBasis = await resolveCurrentPlanBasis(client, scope, kase, plan, protectiveFacts, use);
        if (executionBasis.states.includes('BLOCK')) draftConflict('REVIEW_EVIDENCE_BLOCKED');
        if (executionBasis.states.length === 0 || executionBasis.states.includes('UNKNOWN')) draftConflict('REVIEW_EVIDENCE_UNVERIFIED');
        if (latest?.id !== plan.id || plan.status !== 'ACTIVE' || plan.review_state !== 'CURRENT' ||
            plan.intervention_review_state !== 'CURRENT' || execution.items.length !== plan.tasks.length ||
            execution.items.some(task => task.reviewState !== 'CURRENT' || task.state === 'PAUSED' || task.state === 'CANCELLED') ||
            validation?.parent_confirmation?.actorPersonId !== scope.personId ||
            validation.validation_basis.digest !== executionBasis.basis.digest) draftConflict('PLAN_NOT_CURRENT');
        await requireIsolatedExecutionFixture(client, scope, plan, physical.id, protectiveFacts);
        const { rows: [node] } = await client.query<{ valid: boolean }>(`WITH time AS MATERIALIZED (SELECT clock_timestamp() AS at)
          SELECT EXISTS(SELECT 1 FROM pg_timezone_names WHERE name=$2) AND $1::timestamptz>at
            AND $1::timestamptz>=at+($3::double precision*interval '1 day')
            AND ($4::double precision IS NULL OR CASE WHEN $3::double precision=$4 AND $3=trunc($3::numeric)
              THEN $1::timestamptz<at+(($3::double precision+1)*interval '1 day')
              ELSE $1::timestamptz<=at+($4::double precision*interval '1 day') END) AS valid FROM time`,
        [requestBody.nextReview.dueAt, requestBody.nextReview.timezone, criteria.min_days, criteria.max_days]);
        if (node?.valid !== true) draftConflict('REVIEW_EVIDENCE_UNVERIFIED');
        use.boundary.restrictTo(Number.isFinite(executionBasis.proofDeadline) ? new Date(executionBasis.proofDeadline).toISOString() : null);
      }
      if (selected) await selected.verify(use);
      const ruleInput: CaregiverReviewRuleInput = { ...scope,
        ...(selected ? { selectedProtections: selected.mapping } : {}), purpose: 'FAMILY_MANAGEMENT', transactionId: physical.id,
        caseVersion: kase.version, review: { id: original.id, version: 1 },
        plan: { id: plan.id, version: plan.version, contentHash: plan.content_hash },
        release: { ...original.planSnapshot.release, scenePackageVersion: use.witness.request.scenePackageVersion,
          approvalProofRef: use.witness.proof.proofId, approvalArtifactIdentity: use.witness.artifactIdentity },
        criteria, snapshot: original, request: requestBody, currentSources,
        currentValidity: { plan: plan.review_state, intervention: plan.intervention_review_state,
          goal: goal.review_state, formulation: formulation.reviewState } };
      const decision = await requireSupportedReviewRule(client, ruleInput, reviewRules, use);
      if (requestBody.operation === 'ENTER_MAINTENANCE') {
        if (plan.status !== 'ACTIVE' || Object.values(ruleInput.currentValidity).some(state => state !== 'CURRENT') ||
            (await latestCaregiverDraftVersion(client, scope))?.id !== plan.id) draftConflict('PLAN_NOT_CURRENT');
      } else {
        const allowed = decideCaregiverReviewCompletion({
          case: { id: kase.id, phase: kase.phase, status: kase.status, isPrimary: kase.is_primary },
          plan: { ref: ruleInput.plan, caseId: plan.case_id, goal: { id: plan.goal_id, version: plan.goal_version },
            format: 'ACTION_PLAN', status: plan.status, reviewState: plan.review_state },
          review: { ref: ruleInput.review, scope: 'CASE_OVERALL', caseId: original.caseId,
            plan: { id: original.planSnapshot.id, version: original.planSnapshot.version, contentHash: original.planSnapshot.contentHash }, goal: original.goal.goal },
          requestedReview: requestBody.review, action: requestBody.requestedNextAction, ownerEvidence: decision.state,
        });
        if (!allowed.allowed) draftConflict(allowed.code);
      }
      // Re-read all permission-dependent input after the rule await; neither an
      // old candidate nor a changed source scope can survive into the signer.
      const repeatedSources = await reviewSnapshotSources(client, scope, plan, original.formulationSnapshot,
        original.executionSnapshot, requestBody.sourceRefs);
      if (hashPayload(repeatedSources) !== hashPayload(currentSources) ||
          hashPayload(await resolveCaregiverFeedbackSources(client, { ...scope, planVersionId: plan.id }, requestBody.sourceRefs, execution.checkins)) !== hashPayload(sourceAuthority) ||
          hashPayload(await requireSupportedReviewRule(client, ruleInput, reviewRules, use)) !== hashPayload(decision)) {
        draftConflict('REVIEW_EVIDENCE_UNVERIFIED');
      }
      await use.boundary();
      if (selected) await selected.verify(use);
      const publicRefs = new Set([...decision.benefits, ...decision.adverseObservations, ...decision.protectiveConditionObservations]
        .map(ref => `${ref.type}:${ref.id}`));
      const oldEntries = new Map(original.sourceIndex.map(entry => [`${entry.ref.type}:${entry.ref.id}`, entry]));
      const publicSourceIndex = currentSources.filter(entry => oldEntries.has(`${entry.ref.type}:${entry.ref.id}`) || publicRefs.has(`${entry.ref.type}:${entry.ref.id}`))
        .map(entry => oldEntries.get(`${entry.ref.type}:${entry.ref.id}`) ?? entry);
      const { rows: [clock] } = await client.query<{ issued_at: Date; result_id: string; snapshot_digest: string }>(
        "SELECT clock_timestamp() AS issued_at,uuidv7() AS result_id,encode(sha256(convert_to($1::jsonb::text,'UTF8')),'hex') AS snapshot_digest",
        [JSON.stringify(original)]);
      if (!clock) throw new Error('REVIEW_CLOCK_UNAVAILABLE');
      const expiresAt = new Date(Math.min(clock.issued_at.getTime()+30_000, sessionExpiresAt.getTime(), keyDeadline,
        use.deadline, executionBasis?.proofDeadline ?? Infinity));
      if (!await draftDeadlineIsCurrent(client, sessionExpiresAt)) throwUnauthenticated();
      if (expiresAt <= clock.issued_at) draftConflict('REVIEW_EVIDENCE_UNVERIFIED');
      // The signed credential binds exact full input bytes by digest. Neither a
      // legitimate large OPEN snapshot nor its source metadata is trimmed to
      // fit the credential; SQL authenticates and revalidates the complete input.
      const completionInput = canonicalJson({ requestCanonical: canonicalJson(request),
        decision: { bindingCanonical: canonicalJson(ruleInput), result: decision, targets, publicSourceIndex,
          publication: use.witness.publication, executionBasis: executionBasis?.basis ?? null }, sourceAuthority });
      const payload = canonicalJson({ protocol, operation: action,
        transactionId: physical.id, ...scope, purpose: 'FAMILY_MANAGEMENT', sessionEpoch: input.session.epoch,
        sessionExpiresAt: sessionExpiresAt.toISOString(), expectedCaseVersion: kase.version, planVersionId: plan.id,
        requestHash: idempotency.requestHash,
        idempotencyKeyHash: hashPayload(input.idempotencyKey), issuedAt: clock.issued_at.toISOString(),
        expiresAt: expiresAt.toISOString(), resultId: clock.result_id, snapshot: clock.snapshot_digest,
        inputDigest: createHash('sha256').update(completionInput).digest('hex') });
      if (requestBody.operation === 'ENTER_MAINTENANCE') {
        const { keyId, mac } = signCaregiverDraftCommit(payload, protocol);
        const { rows: [row] } = await client.query<{ result: unknown }>(
          'SELECT app.enter_case_maintenance($1,$2,$3,$4) AS result', [keyId, payload, mac, completionInput]
        ).catch(translateCompletionFailure);
        const receipt = CaregiverMaintenanceView.parse(row?.result);
        if (decision.action !== 'MAINTENANCE' || receipt.review.id !== original.id ||
            receipt.planVersionId !== plan.id || receipt.caseVersion !== kase.version + 1 ||
            hashPayload(receipt) !== hashPayload({ ...receipt, ...decision.maintenance })) {
          throw new Error('MAINTENANCE_RESULT_MISMATCH');
        }
        await use.boundary();
        const outcome = await persistProtectedCommand(client, idempotency, null, sessionExpiresAt,
          () => Math.min(expiresAt.getTime(), use.deadline), async () => ({ status: 200, body: receipt }));
        if (outcome.action !== 'EXECUTED') throw new Error('MAINTENANCE_RECEIPT_NOT_PERSISTED');
        await use.boundary();
        return { caseVersion: receipt.caseVersion, receipt };
      }
      const written = z.strictObject({ snapshot: CaregiverReviewCompletedView,
        schedule: z.strictObject({ id: z.string().uuid(), revision: z.number().int().positive(), dueAt: z.iso.datetime() }).nullable(),
        effects: z.array(z.unknown()) }).parse(await writeCaregiverReviewCompletion(client,
          { ...signCaregiverDraftCommit(payload, REVIEW_COMPLETE_PROTOCOL), payload, input: completionInput }).catch(translateCompletionFailure));
      if (written.snapshot.id !== original.id || written.snapshot.caseVersion !== kase.version+1 ||
          written.snapshot.nextAction !== requestBody.requestedNextAction || written.snapshot.completionBasis === null ||
          hashPayload(written.snapshot.completionBasis) !== hashPayload({ rationale: requestBody.rationale, sourceRefs: requestBody.sourceRefs })) {
        throw new Error('REVIEW_COMPLETION_RESULT_MISMATCH');
      }
      if (requestBody.operation === 'COMPLETE' && requestBody.requestedNextAction === 'CONTINUE') {
        if (!written.schedule) throw new Error('REVIEW_CONTINUE_NODE_MISSING');
        // Compare the exact persisted PostgreSQL instant, including microseconds
        // and the confirmed offset, without passing either time through Date.
        const { rows: [node] } = await client.query<{ matches: boolean }>(
          'SELECT $1::timestamptz=$2::timestamptz AS matches', [written.schedule.dueAt, requestBody.nextReview.dueAt]);
        if (node?.matches !== true) throw new Error('REVIEW_CONTINUE_NODE_MISSING');
        const jobId = await enqueueCaregiverFollowup(tx, { scheduleId: written.schedule.id,
          scheduleRevision: written.schedule.revision, dueAt: written.schedule.dueAt });
        if (!jobId) throw new Error('REVIEW_CONTINUE_JOB_MISSING');
      } else if (written.schedule !== null || written.effects.length === 0) throw new Error('REVIEW_ACTION_EFFECTS_MISSING');
      await use.boundary();
      const outcome = await persistProtectedCommand(client, idempotency, null, sessionExpiresAt,
        () => Math.min(expiresAt.getTime(), use.deadline), async () => ({ status: 200, body: written.snapshot }));
      if (outcome.action !== 'EXECUTED') throw new Error('REVIEW_RECEIPT_NOT_PERSISTED');
      await authorizeStoredReview(client, scope, written.snapshot);
      await use.boundary();
      if (!await draftDeadlineIsCurrent(client, expiresAt)) draftConflict('REVIEW_EVIDENCE_UNVERIFIED');
      return { caseVersion: written.snapshot.caseVersion, receipt: written.snapshot };
    });
  }, protectedUseLedger).catch(translateCompletionFailure));
}

type VoluntaryPlanAction = 'CASE_PAUSE_PLAN' | 'CASE_RESUME_PLAN';
type VoluntaryMutation = z.infer<typeof CaregiverVoluntaryPlanMutation>;
type VoluntaryReceipt = z.infer<typeof CaregiverVoluntaryPlanReceipt>;
const noVoluntaryPlan = { view: 'VOLUNTARY_PAUSE', state: 'UNAVAILABLE' } as const;
const voluntaryDecisionRows = z.strictObject({
  history: CaregiverVoluntaryPlanHistory,
  pending: CaregiverReviewOpenView.nullable(),
});

function voluntaryAction(operation: VoluntaryMutation['operation']): VoluntaryPlanAction {
  return operation === 'PAUSE_PLAN' ? 'CASE_PAUSE_PLAN' : 'CASE_RESUME_PLAN';
}

async function readVoluntaryDecisionRows(client: pg.PoolClient, scope: DraftScope,
  input: ReviewReadInput, kase: CaseRow, sessionExpiresAt: Date, purpose: 'FULL_HISTORY' | 'LATEST_RESUME' = 'FULL_HISTORY',
) {
  const proof = await reviewEnvelope(client, scope, input, kase.version, sessionExpiresAt, 'CASE_READ', reviewReadRequest(scope, input));
  const rows = voluntaryDecisionRows.parse(await readCaregiverVoluntaryDecision(client, proof.commit).catch(translateReviewError));
  // Do not make an unrelated old pause or an unrequested pending review a prerequisite for one current appointment.
  const history = purpose === 'LATEST_RESUME' ? rows.history.slice(-1).filter(entry => entry.resume !== null) : rows.history;
  if (history.length) {
    const review = purpose === 'LATEST_RESUME' ? { review: history[0]!.pause.review } : {};
    const originalRows = await signedReviewRows(client, scope, { ...input, view: 'FULL_HISTORY', ...review }, kase, sessionExpiresAt);
    for (const decision of history) {
      const original = originalRows.items.find(row => row.version === 1 && row.id === decision.pause.review.id);
      if (!original) caseNotFound();
      await authorizeStoredReview(client, scope, original);
    }
  }
  if (purpose === 'FULL_HISTORY' && rows.pending) await authorizeStoredReview(client, scope, rows.pending);
  if (!await draftDeadlineIsCurrent(client, proof.expiresAt)) draftConflict('REVIEW_EVIDENCE_UNVERIFIED');
  return rows;
}

// A RESUME receipt is not a CONTINUE review, an export entitlement, or consent to contact.
// Read in the same family/Case/session transaction; never replay RESUME to discover its result.
export function readCurrentResumedCaregiverReturn(pool: pg.Pool, input: ConfirmedReturnInput) {
  return withCaregiverExecutionScope(pool, input, 'CASE_READ', async (client, scope, kase, sessionExpiresAt) => {
    const view = 'CURRENT_RESUMED_RETURN' as const;
    const unavailable = { caseVersion: kase.version, collection: { view, state: 'UNAVAILABLE' } } as const;
    if (!kase.is_primary || kase.status !== 'OPEN' || kase.phase !== 'EXECUTION') return unavailable;
    const planVersionId = await readActiveCaregiverPlanId(client, scope);
    if (!planVersionId) return unavailable;
    try {
      // 076 locks the exact owned plan/intervention and returns the physical, revision-ordered schedules.
      const raw = await readCaregiverFollowups(client, scope.caseId, planVersionId);
      if (!raw) return unavailable;
      const schedules = CaregiverExecutionFollowupCollection.parse(raw);
      const latest = schedules.items.at(-1);
      if (!latest || schedules.planVersionId !== planVersionId || latest.planVersionId !== planVersionId ||
          latest.status !== 'SCHEDULED' || latest.cancelledAt !== null ||
          schedules.items.filter(row => row.status === 'SCHEDULED').length !== 1) return unavailable;

      const plan = await readExactCaregiverDraft(client, { id: planVersionId, familyId: scope.familyId, ownerPersonId: scope.personId });
      if (!plan || plan.case_id !== scope.caseId || plan.status !== 'ACTIVE' ||
          plan.review_state !== 'CURRENT' || plan.intervention_review_state !== 'CURRENT') return unavailable;
      const validation = await readPlanValidation(client, plan.id);
      if (validation?.parent_confirmation?.actorPersonId !== scope.personId ||
          validation.validation_result.answer !== 'CAN_EXECUTE' || validation.validation_result.outcome !== 'READY_TO_CONFIRM' ||
          validation.validation_result.version !== plan.version || validation.validation_result.contentHash !== plan.content_hash) return unavailable;
      await requireFeedbackGoalDisclosure(client, scope, plan, true);
      const decisions = await readVoluntaryDecisionRows(client, scope, { ...input, planVersionId }, kase, sessionExpiresAt, 'LATEST_RESUME');
      const last = decisions.history.at(-1);
      const resume = last?.resume;
      if (!last || !resume || resume.review.id !== last.pause.review.id ||
          resume.actorPersonId !== scope.personId || resume.caseId !== scope.caseId ||
          resume.plan.id !== planVersionId || resume.plan.version !== plan.version || resume.plan.contentHash !== plan.content_hash ||
          resume.nextReview.id !== latest.id || resume.nextReview.revision !== latest.revision ||
          decisions.history.filter(row => row.resume?.nextReview.id === latest.id).length !== 1) return unavailable;

      // 087 atomically stored the original IANA zone and exact UTC instant with this schedule identity.
      // 076 supplies the current instant at millisecond OR microsecond precision. Never round through Date.
      const agreed = resume.nextReview;
      const { rows: [match] } = await client.query<{ same: boolean }>(
        'SELECT $1::timestamptz = $2::timestamptz AS same', [latest.reviewAt, agreed.dueAt]);
      if (!match?.same) return unavailable;
      return { caseVersion: kase.version, collection: CaregiverCurrentResumedReturn.parse({
        view, state: 'SCHEDULED', dueAt: agreed.dueAt, timezone: agreed.timezone, trackingMode: latest.trackingMode,
      }) };
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === 'CASE_NOT_FOUND') return unavailable;
      throw error;
    }
  });
}

function getVoluntaryReviewTarget(plan: ExactCaregiverPlan, rows: z.infer<typeof voluntaryDecisionRows>) {
  if (plan.status === 'ACTIVE' && rows.pending) {
    return { operation: 'PAUSE_PLAN', review: { id: rows.pending.id, version: 1 } } as const;
  }
  const last = rows.history.at(-1);
  if (plan.status === 'PAUSED' && last && last.resume === null) {
    return { operation: 'RESUME_PLAN', review: last.pause.review } as const;
  }
  return null;
}

async function resolveVoluntaryResumeBasis(client: pg.PoolClient, scope: DraftScope, kase: CaseRow,
  plan: ExactCaregiverPlan, protectedUse: ProtectedUseContext, protectiveFacts?: CaregiverProtectiveFactsResolver,
  expectedStatus: 'PAUSED' | 'ACTIVE' = 'PAUSED',
) {
  if (!protectedUse.witness.proof.scope.stages.includes('REVIEW') || !protectedUse.witness.proof.scope.stages.includes('EXECUTION')) {
    draftConflict('REVIEW_EVIDENCE_UNVERIFIED');
  }
  const criteria = protectedUse.witness.request.definitionSemantic.review_window_and_criteria;
  if (!criteria.criteria.length || hashPayload(criteria.criteria) !== hashPayload(plan.review_conditions)) {
    draftConflict('REVIEW_EVIDENCE_UNVERIFIED');
  }
  const validation = await readPlanValidation(client, plan.id);
  const execution = await readFeedbackCollection(client, scope, plan.id);
  const { rows: [physical] } = await client.query<{ id: string }>('SELECT pg_current_xact_id()::text AS id');
  const basis = await resolveCurrentPlanBasis(client, scope, kase, plan, protectiveFacts, protectedUse);
  if (basis.states.includes('BLOCK')) draftConflict('REVIEW_EVIDENCE_BLOCKED');
  if (basis.states.length === 0 || basis.states.includes('UNKNOWN')) draftConflict('REVIEW_EVIDENCE_UNVERIFIED');
  if (plan.status !== expectedStatus || plan.review_state !== 'CURRENT' || plan.intervention_review_state !== 'CURRENT' ||
      execution.items.length !== plan.tasks.length || execution.items.some(task => task.reviewState !== 'CURRENT' || task.state === 'CANCELLED') ||
      validation?.parent_confirmation?.actorPersonId !== scope.personId || validation.validation_basis.digest !== basis.basis.digest) {
    draftConflict('PLAN_NOT_CURRENT');
  }
  if (!physical) throw new Error('REVIEW_TRANSACTION_UNAVAILABLE');
  await requireIsolatedExecutionFixture(client, scope, plan, physical.id, protectiveFacts);
  protectedUse.boundary.restrictTo(Number.isFinite(basis.proofDeadline) ? new Date(basis.proofDeadline).toISOString() : null);
  await protectedUse.boundary();
  return { criteria, basis };
}

export function listCaregiverVoluntaryPause(pool: pg.Pool,
  input: Omit<ExecutionReadInput, 'planVersionId'> & { planVersionId?: string },
  protectiveFacts?: CaregiverProtectiveFactsResolver, protectedUseLedger?: ProtectedInterventionUseLedger,
) {
  const read = (checkEligibility: boolean) => withCaregiverExecutionScope(pool, input, 'CASE_READ', async (client, scope, kase, sessionExpiresAt, protectedScope) => {
    const latest = await latestCaregiverDraftVersion(client, scope);
    const wanted = input.planVersionId ?? latest?.id;
    if (!wanted) return { caseVersion: kase.version, collection: noVoluntaryPlan };
    const plan = await readExactCaregiverDraft(client, { id: wanted, familyId: scope.familyId, ownerPersonId: scope.personId });
    if (!plan || plan.case_id !== scope.caseId) caseNotFound();
    if (plan.status !== 'ACTIVE' && plan.status !== 'PAUSED' && plan.status !== 'SUPERSEDED') {
      return { caseVersion: kase.version, collection: noVoluntaryPlan };
    }
    const rows = await readVoluntaryDecisionRows(client, scope, { ...input, planVersionId: wanted }, kase, sessionExpiresAt);
    if (rows.history.length === 0 && !rows.pending) return { caseVersion: kase.version, collection: noVoluntaryPlan };
    let target = checkEligibility && latest?.id === wanted && kase.is_primary && kase.status === 'OPEN' && kase.phase === 'REVIEW'
      ? getVoluntaryReviewTarget(plan, rows) : null;
    if (target) {
      try {
        await requireFamilyAction(client, { ...scope, action: voluntaryAction(target.operation), purpose: 'FAMILY_MANAGEMENT',
          resource: { type: 'CASE', familyId: scope.familyId, caseId: scope.caseId } });
      } catch (error) {
        if (!isKnownAuthorizationDenial(error)) throw error;
        target = null;
      }
    }
    if (target?.operation === 'RESUME_PLAN') {
      await withProtectedUse(client, protectedScope, {
        actor: scope, familyId: scope.familyId, caseId: scope.caseId, sessionExpiresAt, definition: planRelease(plan),
      }, use => resolveVoluntaryResumeBasis(client, scope, kase, plan, use, protectiveFacts));
    }
    if (!input.planVersionId && !target && rows.history.length === 0) {
      return { caseVersion: kase.version, collection: noVoluntaryPlan };
    }
    return { caseVersion: kase.version, collection: CaregiverVoluntaryPlanView.parse({
      view: 'VOLUNTARY_PAUSE', state: 'AVAILABLE', review_scope: 'CASE_OVERALL',
      plan: { id: plan.id, version: plan.version, contentHash: plan.content_hash },
      planStatus: plan.status, target, history: rows.history,
    }) };
  }, protectedUseLedger);
  return read(true).catch((error: unknown) => {
    const status = (error as { statusCode?: unknown } | null)?.statusCode;
    if ((error instanceof ProtectedInterventionUseDenied || status === 404 || status === 409) &&
        hasConfirmedProtectedRollback(error)) return read(false);
    throw error;
  });
}

function receiptForVoluntaryReview(rows: z.infer<typeof voluntaryDecisionRows>, body: VoluntaryMutation) {
  const history = rows.history.find(entry => entry.pause.review.id === body.review.id);
  return body.operation === 'PAUSE_PLAN' ? history?.pause : history?.resume;
}

export function mutateCaregiverVoluntaryPlan(pool: pg.Pool, input: CaregiverCommandInput, body: VoluntaryMutation,
  protectiveFacts?: CaregiverProtectiveFactsResolver, protectedUseLedger?: ProtectedInterventionUseLedger,
) {
  const command = CaregiverVoluntaryPlanMutation.parse(body);
  const action = voluntaryAction(command.operation);
  const protocol = command.operation === 'PAUSE_PLAN'
    ? 'xiaoshuyin.phase4.caregiver-case-review.pause.v1' : 'xiaoshuyin.phase4.caregiver-case-review.resume.v1';
  return recoverProtectedReceipt(recovering => withCaregiverExecutionScope(pool, input, action,
    async (client, scope, kase, sessionExpiresAt, protectedScope, tx) => {
      const request = { familyId: scope.familyId, caseId: scope.caseId, expectedCaseVersion: input.expectedCaseVersion,
        command: { action, body: command } };
      const idempotency = { ...input.actor, purpose: 'FAMILY_MANAGEMENT', commandType: action,
        idempotencyKey: input.idempotencyKey, requestHash: hashPayload(request) };
      await lockIdempotentCommandInTransaction(client, idempotency);
      const prior = await peekIdempotentCommandInTransaction(client, idempotency);
      requireRecoveryReceipt(recovering, prior);
      if (prior?.action === 'MISMATCH') draftConflict('IDEMPOTENCY_CONFLICT');
      const readInput = { ...input, planVersionId: command.planVersionId };
      const rows = await readVoluntaryDecisionRows(client, scope, readInput, kase, sessionExpiresAt);
      if (prior?.action === 'REPLAY') {
        const receipt = CaregiverVoluntaryPlanReceipt.parse(prior.body);
        const saved = receiptForVoluntaryReview(rows, command);
        if (!saved || hashPayload(saved) !== hashPayload(receipt)) caseNotFound();
        return { caseVersion: kase.version, receipt };
      }
      const progression = decideOrdinaryProgression(kase.status);
      if (!progression.allowed) draftConflict(progression.code === 'SAFETY_HOLD_BLOCKED' ? progression.code : 'CASE_NOT_CURRENT');
      if (kase.status !== 'OPEN' || !kase.is_primary || kase.phase !== 'REVIEW') draftConflict('CASE_NOT_CURRENT');
      if (input.expectedCaseVersion !== kase.version) draftConflict('STALE_CASE_VERSION');
      const keyDeadline = await lockConfiguredCaregiverProtectedWriteKey(client, action, scope.caseId, command.planVersionId);
      const plan = await readExactCaregiverDraft(client, { id: command.planVersionId, familyId: scope.familyId, ownerPersonId: scope.personId });
      if (!plan || plan.case_id !== scope.caseId) caseNotFound();
      const latest = await latestCaregiverDraftVersion(client, scope);
      const target = getVoluntaryReviewTarget(plan, rows);
      if (receiptForVoluntaryReview(rows, command)) draftConflict('REVIEW_ALREADY_COMPLETE');
      if (latest?.id !== plan.id || !target || target.operation !== command.operation || target.review.id !== command.review.id) {
        draftConflict('PLAN_NOT_CURRENT');
      }
      const original = (await signedReviewRows(client, scope, { ...readInput, view: 'FULL_HISTORY', review: command.review },
        kase, sessionExpiresAt)).items.find(row => row.version === 1 && row.id === command.review.id);
      if (!original) caseNotFound();
      await authorizeStoredReview(client, scope, original);
      const lockInput = { ...readInput, review: command.review };
      const lock = await reviewEnvelope(client, scope, lockInput, kase.version, sessionExpiresAt, 'CASE_READ', reviewReadRequest(scope, lockInput));
      await lockCaregiverVoluntaryDecision(client, lock.commit).catch(translateCompletionFailure);
      const commit = async (use?: ProtectedUseContext): Promise<{caseVersion: number; receipt: VoluntaryReceipt}> => {
        const current = use ? await resolveVoluntaryResumeBasis(client, scope, kase, plan, use, protectiveFacts) : null;
        const { rows: [clock] } = await client.query<{ id: string; issued_at: Date; snapshot_digest: string; pause_digest: string | null }>(
          `SELECT pg_current_xact_id()::text AS id, clock_timestamp() AS issued_at,
            encode(sha256(convert_to($1::jsonb::text,'UTF8')),'hex') AS snapshot_digest,
            encode(sha256(convert_to($2::jsonb::text,'UTF8')),'hex') AS pause_digest`,
          [JSON.stringify(original), command.operation === 'RESUME_PLAN'
            ? JSON.stringify(rows.history.find(entry => entry.pause.review.id === command.review.id)?.pause) : null],
        );
        if (!clock) throw new Error('REVIEW_CLOCK_UNAVAILABLE');
        const expires = Math.min(clock.issued_at.getTime() + 30_000, sessionExpiresAt.getTime(), keyDeadline,
          use?.deadline ?? Infinity, current?.basis.proofDeadline ?? Infinity);
        if (expires <= clock.issued_at.getTime()) draftConflict('REVIEW_EVIDENCE_UNVERIFIED');
        const privateInput = canonicalJson({
          requestCanonical: canonicalJson(request),
          publication: use?.witness.publication ?? null,
          executionDigest: current?.basis.basis.digest ?? null,
          criteria: current?.criteria ?? null,
          pauseReceiptDigest: clock.pause_digest,
        });
        const payload = canonicalJson({ protocol, operation: action, transactionId: clock.id, ...scope,
          purpose: 'FAMILY_MANAGEMENT', sessionEpoch: input.session.epoch, sessionExpiresAt: sessionExpiresAt.toISOString(),
          expectedCaseVersion: kase.version, planVersionId: plan.id, planVersion: plan.version, planContentHash: plan.content_hash,
          requestHash: idempotency.requestHash, idempotencyKeyHash: hashPayload(input.idempotencyKey),
          issuedAt: clock.issued_at.toISOString(), expiresAt: new Date(expires).toISOString(),
          snapshot: clock.snapshot_digest, inputDigest: createHash('sha256').update(privateInput).digest('hex') });
        const receipt = CaregiverVoluntaryPlanReceipt.parse(await commitCaregiverVoluntaryDecision(client, {
          ...signCaregiverDraftCommit(payload, protocol), payload, input: privateInput,
        }).catch(translateCompletionFailure));
        if (receipt.operation !== command.operation || receipt.caseVersion !== kase.version + 1 ||
            receipt.review.id !== command.review.id || receipt.plan.id !== plan.id) throw new Error('VOLUNTARY_PLAN_RECEIPT_MISMATCH');
        if (receipt.operation === 'RESUME_PLAN' && !await enqueueCaregiverFollowup(tx, {
          scheduleId: receipt.nextReview.id, scheduleRevision: receipt.nextReview.revision, dueAt: receipt.nextReview.dueAt,
        })) throw new Error('VOLUNTARY_PLAN_FOLLOWUP_MISSING');
        await use?.boundary();
        const outcome = await persistProtectedCommand(client, idempotency, null, sessionExpiresAt, () => expires,
          async () => ({ status: 200, body: receipt }));
        if (outcome.action !== 'EXECUTED') throw new Error('VOLUNTARY_PLAN_RECEIPT_NOT_PERSISTED');
        await authorizeStoredReview(client, scope, original);
        await use?.boundary();
        return { caseVersion: receipt.caseVersion, receipt };
      };
      return command.operation === 'PAUSE_PLAN' ? commit() : withProtectedUse(client, protectedScope, {
        actor: scope, familyId: scope.familyId, caseId: scope.caseId, sessionExpiresAt, definition: planRelease(plan),
      }, commit);
    }, protectedUseLedger).catch(translateCompletionFailure));
}

const reviewWaitAction = {
  WAIT: 'CASE_WAIT_FOR_INFORMATION',
  REPORT_WAIT_OBSERVATION: 'CASE_REPORT_WAIT_OBSERVATION',
  RESUME_AFTER_INFORMATION: 'CASE_RESUME_AFTER_INFORMATION',
} as const;
type ReviewWaitAction = (typeof reviewWaitAction)[keyof typeof reviewWaitAction];
type ReviewWaitInput = Omit<ExecutionReadInput, 'planVersionId'>;
type WaitHistoryEntry = z.infer<typeof CaregiverReviewWaitHistoryEntry>;
const [storedWait, storedWaitReport, storedWaitResume] = CaregiverReviewWaitReceipt.options;
const storedWaitHistory = z.array(z.strictObject({
  wait: storedWait, report: storedWaitReport.nullable(), resume: storedWaitResume.nullable(), current: z.boolean(),
}));
const waitUnavailable = { view: 'WAIT_FOR_OWN_OBSERVATION', state: 'UNAVAILABLE' } as const;
type WaitReadTarget = NonNullable<Extract<z.infer<typeof CaregiverReviewWaitView>, { state: 'AVAILABLE' }>['target']>;

async function waitReadProof(client: pg.PoolClient, scope: DraftScope, input: ReviewWaitInput, kase: CaseRow,
  sessionExpiresAt: Date, planVersionId: string,
) {
  const exact = { ...input, planVersionId };
  return reviewEnvelope(client, scope, exact, kase.version, sessionExpiresAt, 'CASE_READ', reviewReadRequest(scope, exact));
}

async function waitReviewSnapshot(client: pg.PoolClient, scope: DraftScope, input: ReviewWaitInput, kase: CaseRow,
  sessionExpiresAt: Date, planVersionId: string, reviewId: string,
) {
  const { items } = await signedReviewRows(client, scope, { ...input, planVersionId,
    view: 'FULL_HISTORY', review: { id: reviewId, version: 1 } }, kase, sessionExpiresAt);
  const snapshot = items.find(item => item.version === 1 && item.id === reviewId);
  if (!snapshot || snapshot.version !== 1) caseNotFound();
  await authorizeStoredReview(client, scope, snapshot);
  return snapshot;
}

function waitChoices(snapshot: CaregiverReviewSnapshot) {
  return snapshot.executionSnapshot.items.flatMap(task =>
    snapshot.executionSnapshot.checkins.filter(report => report.taskId === task.id &&
      (report.executionState === 'PARTIAL' || report.executionState === 'COMPLETED')).map(report => ({
        taskId: task.id, checkinId: report.id, observationMethod: task.observationMethod,
      })));
}

async function discloseWaitReport(client: pg.PoolClient, scope: DraftScope, planVersionId: string,
  report: z.infer<typeof storedWaitReport>,
) {
  if (!('sourceRef' in report.result)) return report;
  const ref = report.result.sourceRef;
  await resolveCaregiverFeedbackSources(client, { ...scope, planVersionId }, [ref], []);
  const { rows: [assertion] } = await client.query<{ content: string }>(
    `SELECT content FROM assertions WHERE id=$1 AND case_id=$2 AND family_id=$3 AND subject_person_id=$4
      AND source_person_id=$4 AND source_kind='SELF_STATEMENT' AND kind='STATEMENT' FOR SHARE`,
    [ref.id, scope.caseId, scope.familyId, scope.personId],
  );
  if (!assertion || assertion.content !== report.result.statement) caseNotFound();
  return { ...report, result: { ...report.result, statement: assertion.content } };
}

async function discloseWaitHistoryEntry(client: pg.PoolClient, scope: DraftScope, input: ReviewWaitInput, kase: CaseRow,
  sessionExpiresAt: Date, entry: z.infer<typeof storedWaitHistory>[number],
): Promise<WaitHistoryEntry | null> {
  try {
    await waitReviewSnapshot(client, scope, input, kase, sessionExpiresAt, entry.wait.planVersionId, entry.wait.review.id);
  } catch (error) {
    if ((error as { code?: unknown })?.code === 'CASE_NOT_FOUND') return null;
    throw error;
  }
  if (entry.report === null) return { wait: entry.wait, report: { state: 'NOT_REPORTED' }, resume: null };
  try {
    return { wait: entry.wait, report: { state: 'REPORTED', receipt:
      await discloseWaitReport(client, scope, entry.wait.planVersionId, entry.report) }, resume: entry.resume };
  } catch (error) {
    if ((error as { code?: unknown })?.code !== 'CASE_NOT_FOUND') throw error;
    return { wait: entry.wait, report: { state: 'UNAVAILABLE' }, resume: null };
  }
}

export function listCaregiverReviewWait(pool: pg.Pool, input: ReviewWaitInput) {
  return withCaregiverExecutionScope(pool, input, 'CASE_READ', async (client, scope, kase, sessionExpiresAt) => {
    const latest = await latestCaregiverDraftVersion(client, scope);
    const reply = (collection: z.infer<typeof CaregiverReviewWaitView>) => ({ caseVersion: kase.version, collection });
    if (!latest) return reply(waitUnavailable);
    const plan = await readExactCaregiverDraft(client, { id: latest.id, familyId: scope.familyId, ownerPersonId: scope.personId });
    if (!plan || plan.case_id !== scope.caseId) return reply(waitUnavailable);
    const proof = await waitReadProof(client, scope, input, kase, sessionExpiresAt, plan.id);
    const rows = storedWaitHistory.parse(await readCaregiverReviewWait(client, proof.commit).catch(translateReviewError));
    const history: WaitHistoryEntry[] = [];
    let target: WaitReadTarget | null = null;
    for (const entry of rows) {
      const disclosed = await discloseWaitHistoryEntry(client, scope, input, kase, sessionExpiresAt, entry);
      if (!disclosed) continue;
      history.push(disclosed);
      if (!entry.current || disclosed.report.state === 'UNAVAILABLE' || entry.wait.planVersionId !== plan.id ||
          plan.status !== 'ACTIVE' || plan.review_state !== 'CURRENT') continue;
      const { waitId, taskId, observationMethod, planVersionId, review } = disclosed.wait;
      if (disclosed.report.state === 'REPORTED') {
        target = { operation: 'RESUME_AFTER_INFORMATION', planVersionId, review, waitId, reportId: disclosed.report.receipt.reportId };
      } else {
        target = { operation: 'REPORT_WAIT_OBSERVATION', planVersionId, review, waitId, taskId, observationMethod };
      }
    }
    if (kase.status === 'OPEN' && kase.is_primary && kase.phase === 'REVIEW' &&
      plan.status === 'ACTIVE' && plan.review_state === 'CURRENT') {
      const pending = await readPendingCaregiverCaseReview(client, proof.commit).catch(translateReviewError);
      if (pending !== null) {
        const snapshot = CaregiverReviewOpenView.parse(pending);
        if (snapshot.planVersionId === plan.id && snapshot.reviewerSource === scope.personId) {
          try {
            await authorizeStoredReview(client, scope, snapshot);
            const items = waitChoices(snapshot);
            if (items.length) target = { operation: 'WAIT', planVersionId: plan.id,
              review: { id: snapshot.id, version: 1 }, items };
          } catch (error) {
            if ((error as { code?: unknown })?.code !== 'CASE_NOT_FOUND') throw error;
          }
        }
      }
    }
    if (target) {
      try {
        await requireFamilyAction(client, { ...scope, action: reviewWaitAction[target.operation], purpose: 'FAMILY_MANAGEMENT',
          resource: { type: 'CASE', familyId: scope.familyId, caseId: scope.caseId } });
      } catch (error) {
        if (!isKnownAuthorizationDenial(error)) throw error;
        target = null;
      }
    }
    if (!await draftDeadlineIsCurrent(client, proof.expiresAt)) draftConflict('REVIEW_BASIS_MISMATCH');
    if (!target && !history.length) return reply(waitUnavailable);
    return reply(CaregiverReviewWaitView.parse({ view: 'WAIT_FOR_OWN_OBSERVATION', state: 'AVAILABLE',
      review_scope: 'CASE_OVERALL', target, history }));
  });
}

function signWaitIntent(read: { payload: string }, fields: Record<string, unknown>) {
  const payload = canonicalJson({ ...fields, readHash: createHash('sha256').update(read.payload).digest('hex') });
  return { ...signCaregiverDraftCommit(payload, 'xiaoshuyin.phase4.caregiver-review-wait.v1'), payload };
}

export function mutateCaregiverReviewWait(pool: pg.Pool, input: CaregiverCommandInput,
  body: z.infer<typeof CaregiverReviewWaitRequest>, protectiveFacts?: CaregiverProtectiveFactsResolver,
  protectedUseLedger?: ProtectedInterventionUseLedger,
) {
  const command = CaregiverReviewWaitRequest.parse(body);
  const action = reviewWaitAction[command.operation];
  return recoverProtectedReceipt(recovering => withCaregiverExecutionScope(pool, input, action,
    async (client, scope, kase, sessionExpiresAt, protectedScope) => {
      const request = { familyId: scope.familyId, caseId: scope.caseId, expectedCaseVersion: input.expectedCaseVersion,
        command: { action, body: command } };
      const idempotency = { ...input.actor, purpose: 'FAMILY_MANAGEMENT', commandType: action,
        idempotencyKey: input.idempotencyKey, requestHash: hashPayload(request) };
      await lockIdempotentCommandInTransaction(client, idempotency);
      const prior = await peekIdempotentCommandInTransaction(client, idempotency);
      requireRecoveryReceipt(recovering, prior);
      if (prior?.action === 'MISMATCH') draftConflict('IDEMPOTENCY_CONFLICT');
      const replay = prior?.action === 'REPLAY' ? CaregiverReviewWaitReceipt.parse(prior.body) : undefined;
      if (!replay && input.expectedCaseVersion !== kase.version) draftConflict('STALE_CASE_VERSION');
      const latest = await latestCaregiverDraftVersion(client, scope);
      if (!latest) draftConflict('REVIEW_BASIS_MISMATCH');
      const proof = await waitReadProof(client, scope, input, kase, sessionExpiresAt, latest.id);
      const rows = storedWaitHistory.parse(await readCaregiverReviewWait(client, proof.commit).catch(translateReviewError));
      if (replay) {
        const row = rows.find(entry => entry.wait.waitId === replay.waitId);
        if (!row) caseNotFound();
        const disclosed = await discloseWaitHistoryEntry(client, scope, input, kase, sessionExpiresAt, row);
        const stored = replay.operation === 'WAIT' ? disclosed?.wait : replay.operation === 'RESUME_AFTER_INFORMATION'
          ? disclosed?.resume : disclosed?.report.state === 'REPORTED' ? disclosed.report.receipt : null;
        if (!stored || hashPayload(stored) !== hashPayload(replay)) caseNotFound();
        return { caseVersion: kase.version, receipt: replay };
      }
      if (kase.status === 'SAFETY_HOLD') draftConflict('SAFETY_HOLD_BLOCKED');
      if (!kase.is_primary || kase.phase !== 'REVIEW' ||
          kase.status !== (command.operation === 'WAIT' ? 'OPEN' : 'WAITING')) draftConflict('CASE_NOT_CURRENT');
      const existing = command.operation === 'WAIT' ? undefined :
        rows.find(entry => entry.current && entry.wait.waitId === command.waitId);
      if (command.operation !== 'WAIT' && !existing) draftConflict('REVIEW_BASIS_MISMATCH');
      const planId = existing?.wait.planVersionId ?? (command.operation === 'WAIT' ? command.planVersionId : latest.id);
      const reviewId = existing?.wait.review.id ?? (command.operation === 'WAIT' ? command.review.id : '');
      if (latest.id !== planId) draftConflict('PLAN_NOT_CURRENT');
      const plan = await readExactCaregiverDraft(client, { id: planId, familyId: scope.familyId, ownerPersonId: scope.personId });
      if (!plan || plan.case_id !== scope.caseId || plan.status !== 'ACTIVE' || plan.review_state !== 'CURRENT') draftConflict('PLAN_NOT_CURRENT');
      const snapshot = await waitReviewSnapshot(client, scope, input, kase, sessionExpiresAt, plan.id, reviewId);
      const choice = command.operation === 'WAIT' ? command : existing!.wait;
      if (!waitChoices(snapshot).some(item => item.taskId === choice.taskId && item.checkinId === choice.checkinId)) {
        draftConflict('REVIEW_BASIS_MISMATCH');
      }
      if (command.operation === 'RESUME_AFTER_INFORMATION') {
        if (!existing?.report || existing.report.reportId !== command.reportId) draftConflict('REVIEW_BASIS_MISMATCH');
        await discloseWaitReport(client, scope, plan.id, existing.report);
      }
      if (command.operation === 'REPORT_WAIT_OBSERVATION' && existing?.report) draftConflict('REVIEW_BASIS_MISMATCH');
      const assertion = command.operation === 'REPORT_WAIT_OBSERVATION' && command.answer.statement !== undefined
        ? await recordStatement(client, { familyId: scope.familyId, caseId: scope.caseId,
          actorAccountId: scope.accountId, actorPersonId: scope.personId, purpose: 'FAMILY_MANAGEMENT' }, {
          subjectPersonId: scope.personId, sourceKind: 'SELF_STATEMENT', sourcePersonId: scope.personId,
          occurredTimeState: 'UNKNOWN', confirmationStatus: 'UNCONFIRMED', content: command.answer.statement,
        }) : null;
      const receipt = CaregiverReviewWaitReceipt.parse(await commitCaregiverReviewWait(client, proof.commit,
        signWaitIntent(proof.commit, { requestCanonical: canonicalJson(request), idempotencyKeyHash: hashPayload(input.idempotencyKey),
          assertionId: assertion?.id ?? null })).catch(translateReviewError));
      if (receipt.operation !== command.operation || receipt.caseVersion !== kase.version + 1 || receipt.caseId !== kase.id) {
        throw new Error('REVIEW_WAIT_RECEIPT_MISMATCH');
      }
      const persist = async (deadline: number) => {
        const outcome = await persistProtectedCommand(client, idempotency, null, sessionExpiresAt, () => deadline,
          async () => ({ status: 200, body: receipt }));
        if (outcome.action !== 'EXECUTED') throw new Error('REVIEW_WAIT_RECEIPT_NOT_PERSISTED');
        return { caseVersion: receipt.caseVersion, receipt };
      };
      if (receipt.operation !== 'RESUME_AFTER_INFORMATION') return persist(proof.expiresAt.getTime());
      const resumed = await getCaseForUpdate(client, scope.caseId);
      if (!resumed || resumed.status !== 'OPEN' || resumed.phase !== 'REVIEW' || resumed.version !== receipt.caseVersion) {
        draftConflict('REVIEW_BASIS_MISMATCH');
      }
      return withProtectedUse(client, protectedScope, {
        actor: scope, familyId: scope.familyId, caseId: scope.caseId, sessionExpiresAt, definition: planRelease(plan),
      }, async use => {
        const { basis } = await resolveVoluntaryResumeBasis(client, scope, resumed, plan, use, protectiveFacts, 'ACTIVE');
        await waitReviewSnapshot(client, scope, input, resumed, sessionExpiresAt, plan.id, reviewId);
        await discloseWaitReport(client, scope, plan.id, existing!.report!);
        const final = await waitReadProof(client, scope, input, resumed, sessionExpiresAt, plan.id);
        await use.boundary();
        const deadline = Math.min(proof.expiresAt.getTime(), final.expiresAt.getTime(), use.deadline, basis.proofDeadline);
        await finishCaregiverReviewWaitResume(client, final.commit, signWaitIntent(final.commit, {
          receipt, executionDigest: basis.basis.digest, validUntil: new Date(deadline).toISOString(),
        })).catch(translateReviewError);
        const result = await persist(deadline);
        await use.boundary();
        return result;
      });
    }, protectedUseLedger).catch(translateCompletionFailure));
}

async function protectionBindings(client: pg.PoolClient, scope: DraftScope, input: ExecutionReadInput,
  caseVersion: number, sessionExpiresAt: Date, query: observations.BindingQuery,
  write?: { request: unknown; key: string; deadline: number }) {
  const observationIds = query.operation === 'RESOLVE' ? query.observationIds : [];
  const request = write?.request ?? { familyId: scope.familyId, caseId: scope.caseId, expectedCaseVersion: caseVersion,
    operation: query.operation, planVersionId: input.planVersionId, observationIds };
  const signed = await reviewEnvelope(client, scope, input, caseVersion, sessionExpiresAt,
    'CASE_READ', request, null, write?.key);
  const envelope = JSON.parse(signed.commit.payload);
  const binding = query.operation === 'BIND' ? query.binding : null;
  const expiresAt = new Date(Math.min(signed.expiresAt.getTime(), write?.deadline ?? Infinity));
  const payload = canonicalJson({ ...envelope, protocol: observations.protectionProtocol, operation: query.operation,
    observationIds, binding, expiresAt: expiresAt.toISOString(), resultId: binding?.observationId ?? envelope.resultId });
  const { keyId, mac } = signCaregiverDraftCommit(payload, observations.protectionProtocol);
  const { rows: [row] } = await client.query(
    'SELECT app.review_protection_observations($1,$2,$3) AS result', [keyId, payload, mac]).catch(translateReviewError);
  if (!await draftDeadlineIsCurrent(client, expiresAt)) observations.invalidObservation();
  if (binding && hashPayload(row.result) !== hashPayload(binding)) throw new Error('REVIEW_BINDING_MISMATCH');
  return observations.bindings.parse(binding ? [row.result] : row.result);
}

const noObservations = { view: 'REVIEW_PROTECTION_OBSERVATIONS', state: 'UNAVAILABLE' } as const;
type ObservationWrite = { input: CaregiverCommandInput; body: observations.ObservationCommand };

export function reviewProtectionObservations(pool: pg.Pool, input: ReviewWaitInput, write: ObservationWrite | null,
  facts?: CaregiverProtectiveFactsResolver, ledger?: ProtectedInterventionUseLedger, rules?: CaregiverReviewRulesResolver) {
  const action = 'CASE_RECORD_REVIEW_PROTECTION_OBSERVATION' as const;
  return recoverProtectedReceipt(recovering => withCaregiverExecutionScope(pool, input, write ? action : 'CASE_READ',
    async (client, scope, kase, sessionExpiresAt, protectedScope) => {
      const unavailable = () => {
        if (write) caseNotFound();
        return { caseVersion: kase.version, collection: noObservations, receipt: undefined };
      };
      const request = write && { familyId: scope.familyId, caseId: scope.caseId,
        expectedCaseVersion: write.input.expectedCaseVersion, command: { action, body: write.body } };
      const command = write && { ...input.actor, purpose: 'FAMILY_MANAGEMENT', commandType: action,
        idempotencyKey: write.input.idempotencyKey, requestHash: hashPayload(request) };
      if (command) await lockIdempotentCommandInTransaction(client, command);
      const prior = command && await peekIdempotentCommandInTransaction(client, command);
      requireRecoveryReceipt(recovering, prior);
      if (prior?.action === 'MISMATCH') draftConflict('IDEMPOTENCY_CONFLICT');
      if (write && write.input.expectedCaseVersion !== kase.version) draftConflict('STALE_CASE_VERSION');
      const progression = decideOrdinaryProgression(kase.status);
      if (!progression.allowed && progression.code === 'SAFETY_HOLD_BLOCKED') draftConflict(progression.code);
      if (!progression.allowed || !kase.is_primary || kase.status !== 'OPEN' || kase.phase !== 'REVIEW' ||
          !rules?.readProtectionDefinitions) return unavailable();
      const planVersionId = await readActiveCaregiverPlanId(client, scope);
      if (!planVersionId || (await latestCaregiverDraftVersion(client, scope))?.id !== planVersionId) return unavailable();
      const exact = { ...input, planVersionId };
      const proof = await waitReadProof(client, scope, input, kase, sessionExpiresAt, planVersionId);
      const pending = await readPendingCaregiverCaseReview(client, proof.commit).catch(translateReviewError);
      if (!pending) return unavailable();
      const snapshot = CaregiverReviewOpenView.parse(pending);
      if (snapshot.planVersionId !== planVersionId || snapshot.reviewerSource !== scope.personId ||
          snapshot.caseId !== scope.caseId) return unavailable();
      const read = { ...exact, view: 'FULL_HISTORY' as const, review: { id: snapshot.id, version: 1 } };
      const history = await signedReviewRows(client, scope, read, kase, sessionExpiresAt);
      if (history.items.length !== 1 || hashPayload(history.items[0]) !== hashPayload(snapshot)) return unavailable();
      const lock = await reviewEnvelope(client, scope, read, kase.version, sessionExpiresAt,
        'CASE_READ', reviewReadRequest(scope, read));
      await lockCaregiverReviewCompletion(client, lock.commit).catch(translateCompletionFailure);
      const plan = await readExactCaregiverDraft(client, { id: planVersionId, familyId: scope.familyId, ownerPersonId: scope.personId });
      if (!plan || plan.status !== 'ACTIVE' || plan.review_state !== 'CURRENT' || plan.intervention_review_state !== 'CURRENT' ||
          plan.content_hash !== snapshot.planSnapshot.contentHash || plan.version !== snapshot.planSnapshot.version) return unavailable();
      await authorizeStoredReview(client, scope, snapshot);
      const validation = await readPlanValidation(client, plan.id);
      if (validation?.parent_confirmation?.actorPersonId !== scope.personId) return unavailable();
      const ctx = { ...scope, caseVersion: kase.version, snapshot };
      const entries = await protectionBindings(client, scope, exact, kase.version, sessionExpiresAt, { operation: 'LIST' });
      const allowed = await observations.lockObservations(client, ctx, entries);
      const purpose = write ? 'COLLECT' : 'READ';
      const initial = await observations.protections(client, ctx, purpose, rules);
      if (!initial.size) return unavailable();
      return withProtectedUse(client, protectedScope, { actor: scope, familyId: scope.familyId, caseId: scope.caseId,
        sessionExpiresAt, definition: planRelease(plan) }, async use => {
        if (!use.witness.proof.scope.stages.includes('REVIEW')) observations.invalidObservation();
        const basis = await resolveCurrentPlanBasis(client, scope, kase, plan, facts, use);
        if (!basis.states.length || basis.states.some(state => state !== 'PASS') ||
            basis.basis.digest !== validation.validation_basis.digest ||
            hashPayload(basis.goal.protective_conditions) !== hashPayload(snapshot.goal.protectiveConditions) ||
            basis.goal.observation_method !== snapshot.goal.observationMethod) observations.invalidObservation();
        use.boundary.restrictTo(Number.isFinite(basis.proofDeadline) ? new Date(basis.proofDeadline).toISOString() : null);
        const verify = async () => {
          const current = await observations.protections(client, ctx, purpose, rules);
          if (hashPayload([...current]) !== hashPayload([...initial])) caseNotFound();
          for (const access of current.values()) {
            if (Number.isFinite(access.deadline)) use.boundary.restrictTo(new Date(access.deadline).toISOString());
          }
          await use.boundary();
        };
        await verify();
        if (!write || !command) {
          const collection = observations.observationView(ctx, initial, entries, allowed);
          await verify();
          return { caseVersion: kase.version, collection, receipt: undefined };
        }
        const access = await observations.validateInput(client, ctx, write.body, initial);
        if (prior?.action === 'REPLAY') {
          const entry = entries.find(e => e.requestHash === command.requestHash &&
            hashPayload(observations.observationReceipt(e)) === hashPayload(prior.body));
          if (!entry || !allowed.has(entry.observationId) || !observations.accessFor(ctx, entry, initial)) caseNotFound();
          await verify();
          return { caseVersion: kase.version, receipt: observations.observationReceipt(entry), collection: undefined };
        }
        const binding = await observations.appendObservation(client, ctx, write.body, access, command.requestHash);
        await protectionBindings(client, scope, exact, kase.version, sessionExpiresAt, { operation: 'BIND', binding },
          { request, key: command.idempotencyKey, deadline: use.deadline });
        const receipt = observations.observationReceipt(binding);
        await insertAuditEvent(client, scope.familyId, scope.accountId, 'CAREGIVER_REVIEW_PROTECTION_OBSERVATION_RECORDED',
          'CASE', scope.caseId, { reviewId: snapshot.id, reviewVersion: 1, planVersionId,
            caseVersion: kase.version, conditionIndex: binding.conditionIndex, observationId: binding.observationId });
        await verify();
        const result = await persistProtectedCommand(client, command, null, sessionExpiresAt, () => use.deadline,
          async () => ({ status: 200, body: receipt }));
        if (result.action !== 'EXECUTED') throw new Error('OBSERVATION_RECEIPT_NOT_PERSISTED');
        await verify();
        return { caseVersion: kase.version, receipt, collection: undefined };
      });
    }, ledger).catch(translateCompletionFailure));
}

async function resolveBindings(client: pg.PoolClient, scope: DraftScope, input: ExecutionReadInput, kase: CaseRow,
  sessionExpiresAt: Date, refs: readonly CaregiverFeedbackSourceRef[]) {
  const observationIds = refs.filter(ref => ref.type === 'OBSERVATION').map(ref => ref.id).sort();
  if (!observationIds.length) return [];
  return protectionBindings(client, scope, input, kase.version, sessionExpiresAt, { operation: 'RESOLVE', observationIds });
}

async function checkProtectionHistory(client: pg.PoolClient, scope: DraftScope, input: ExecutionReadInput, kase: CaseRow,
  sessionExpiresAt: Date, snapshot: CaregiverReviewSnapshot, refs: readonly CaregiverFeedbackSourceRef[],
  rules?: CaregiverReviewRulesResolver) {
  const entries = await resolveBindings(client, scope, input, kase, sessionExpiresAt, refs);
  if (!entries.length) return;
  const ctx = { ...scope, snapshot, caseVersion: kase.version };
  // A new 003 successor does not modify its predecessor. Recheck the live
  // relation as well as the unchanged source index on every historical path.
  const authorized = await observations.lockObservations(client, ctx, entries, true);
  const access = await observations.protections(client, ctx, 'HISTORY', rules);
  let grantUntil = Infinity;
  let observationUntil = Infinity;
  for (const entry of entries) {
    const grant = observations.accessFor(ctx, entry, access);
    if (!grant || !authorized.has(entry.observationId)) caseNotFound();
    grantUntil = Math.min(grantUntil, grant.deadline);
    const end = entry.observation['valid_until'];
    if (end !== null) {
      const until = Date.parse(String(end));
      if (!Number.isFinite(until)) caseNotFound();
      observationUntil = Math.min(observationUntil, until);
    }
  }
  return { grantUntil, observationUntil };
}

async function selectedProtections(client: pg.PoolClient, scope: DraftScope, input: ExecutionReadInput, kase: CaseRow,
  sessionExpiresAt: Date, snapshot: CaregiverReviewSnapshot, refs: readonly CaregiverFeedbackSourceRef[],
  rules: CaregiverReviewRulesResolver, maintenance: boolean) {
  const selected = await resolveBindings(client, scope, input, kase, sessionExpiresAt, refs);
  if (!selected.length) return;
  if (!maintenance) observations.invalidObservation();
  const entries = await protectionBindings(client, scope, input, kase.version, sessionExpiresAt, { operation: 'LIST' });
  const ctx = { ...scope, snapshot, caseVersion: kase.version };
  const allowed = await observations.lockObservations(client, ctx, entries);
  const resolve = async () => {
    const visible = observations.selection(ctx, selected, entries, allowed,
      await observations.protections(client, ctx, 'READ', rules));
    const permitted = observations.selection(ctx, selected, entries, allowed,
      await observations.protections(client, ctx, 'REVIEW', rules));
    return { ...permitted, visibility: visible.grants, deadline: Math.min(visible.deadline, permitted.deadline) };
  };
  const selection = await resolve();
  return { mapping: selection.mapping, verify: async (use: ProtectedUseContext) => {
    if (hashPayload(await resolve()) !== hashPayload(selection)) observations.invalidObservation();
    if (Number.isFinite(selection.deadline)) use.boundary.restrictTo(new Date(selection.deadline).toISOString());
    await use.boundary();
  } };
}
