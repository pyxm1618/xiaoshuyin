import type { CasePhaseValue, CaseStatusValue } from './cases.js';
import type { GoalConfirmationState, GoalReviewState } from './goal-runtime.js';
import type { InterventionGateState } from './intervention-eligibility.js';
import { decideOrdinaryProgression, type OrdinaryProgressionDecision } from './safety/guard.js';

type VersionRef = Readonly<{ id: string; version: number }>;
type PlanVersionRef = VersionRef & Readonly<{ contentHash: string }>;
type CaseBasis = Readonly<{
  id: string;
  phase: CasePhaseValue;
  status: CaseStatusValue;
  isPrimary: boolean;
}>;
type PlanBasis = Readonly<{
  ref: PlanVersionRef;
  caseId: string;
  goal: VersionRef;
  format: 'ACTION_PLAN' | 'FAMILY_AGREEMENT';
  status: 'DRAFT' | 'PENDING_CONFIRMATION' | 'ACTIVE' | 'SUPERSEDED' | 'PAUSED';
  reviewState: GoalReviewState;
}>;
type CaseDenial = Extract<OrdinaryProgressionDecision, { allowed: false }> |
  { allowed: false; code: 'CASE_NOT_CURRENT' };

export interface CaregiverPlanConfirmationInput {
  readonly case: CaseBasis;
  readonly currentGoal: Readonly<{
    ref: VersionRef;
    confirmationState: GoalConfirmationState;
    reviewState: GoalReviewState;
  }> | null;
  readonly plan: PlanBasis & Readonly<{
    ownerPersonId: string;
    tasks: readonly Readonly<{
      ownerPersonId: string;
      requiredCollaboratorPersonIds: readonly string[];
    }>[];
  }>;
  readonly confirmation: Readonly<{
    actorPersonId: string;
    plan: PlanVersionRef;
  }>;
}

type PlanConfirmationCheck =
  | { allowed: true }
  | CaseDenial
  | {
      allowed: false;
      code:
        | 'PLAN_CASE_MISMATCH'
        | 'PLAN_VERSION_MISMATCH'
        | 'GOAL_NOT_CURRENT'
        | 'CAREGIVER_CONFIRMATION_MISMATCH'
        | 'PLAN_NOT_CONFIRMABLE'
        | 'PARENT_ONLY_ACTION_REQUIRED';
    };

const NEXT_REVIEW_PHASE = {
  CONTINUE: 'EXECUTION',
  ADJUST_PLAN: 'PLANNING',
  REASSESS: 'ASSESSMENT',
} as const;

type ReviewAction = keyof typeof NEXT_REVIEW_PHASE;

export interface CaregiverReviewCompletionInput {
  readonly case: CaseBasis;
  readonly plan: PlanBasis;
  readonly review: Readonly<{
    ref: VersionRef;
    scope: 'CASE_OVERALL' | 'FAMILY_ALLIANCE_TARGET_LIST' | 'PHONE_USE_CONTRACT';
    caseId: string;
    plan: PlanVersionRef;
    goal: VersionRef;
  }>;
  readonly requestedReview: VersionRef;
  readonly action: ReviewAction;
  /** Verified by the command owner for the requested action and exact Review. */
  readonly ownerEvidence: InterventionGateState;
}

type ReviewCompletionDecision =
  | { allowed: true; nextPhase: (typeof NEXT_REVIEW_PHASE)[ReviewAction] }
  | CaseDenial
  | {
      allowed: false;
      code:
        | 'REVIEW_BASIS_MISMATCH'
        | 'PLAN_NOT_CURRENT'
        | 'REVIEW_EVIDENCE_UNVERIFIED'
        | 'REVIEW_EVIDENCE_BLOCKED';
    };

function sameVersion(first: VersionRef, second: VersionRef): boolean {
  return first.id === second.id && first.version === second.version;
}

function samePlanVersion(first: PlanVersionRef, second: PlanVersionRef): boolean {
  return sameVersion(first, second) && first.contentHash === second.contentHash;
}

function checkCurrentCase(caseBasis: CaseBasis, phase: 'PLANNING' | 'REVIEW'): CaseDenial | null {
  const progression = decideOrdinaryProgression(caseBasis.status);
  if (!progression.allowed) return progression;
  if (!caseBasis.isPrimary || caseBasis.status !== 'OPEN' || caseBasis.phase !== phase) {
    return { allowed: false, code: 'CASE_NOT_CURRENT' };
  }
  return null;
}

/** Check the frozen version and parent-owned responsibility before an activation command. */
export function checkCaregiverPlanConfirmation(input: CaregiverPlanConfirmationInput): PlanConfirmationCheck {
  const { plan, confirmation, currentGoal } = input;
  const caseDenial = checkCurrentCase(input.case, 'PLANNING');
  if (caseDenial) return caseDenial;
  if (plan.caseId !== input.case.id) return { allowed: false, code: 'PLAN_CASE_MISMATCH' };
  if (!samePlanVersion(plan.ref, confirmation.plan)) return { allowed: false, code: 'PLAN_VERSION_MISMATCH' };
  if (plan.status !== 'PENDING_CONFIRMATION' || plan.reviewState !== 'CURRENT') {
    return { allowed: false, code: 'PLAN_NOT_CONFIRMABLE' };
  }
  if (!currentGoal || currentGoal.confirmationState !== 'CONFIRMED' ||
      currentGoal.reviewState !== 'CURRENT' || !sameVersion(plan.goal, currentGoal.ref)) {
    return { allowed: false, code: 'GOAL_NOT_CURRENT' };
  }
  if (plan.ownerPersonId !== confirmation.actorPersonId) {
    return { allowed: false, code: 'CAREGIVER_CONFIRMATION_MISMATCH' };
  }
  if (plan.format !== 'ACTION_PLAN' || plan.tasks.length === 0 || plan.tasks.some(task =>
    task.ownerPersonId !== plan.ownerPersonId || task.requiredCollaboratorPersonIds.length !== 0
  )) {
    return { allowed: false, code: 'PARENT_ONLY_ACTION_REQUIRED' };
  }
  return { allowed: true };
}

/** Project only the three ordinary Common Core Review transitions in this slice. */
export function decideCaregiverReviewCompletion(input: CaregiverReviewCompletionInput): ReviewCompletionDecision {
  const { action, plan, review, requestedReview } = input;
  const caseDenial = checkCurrentCase(input.case, 'REVIEW');
  if (caseDenial) return caseDenial;
  if (plan.format !== 'ACTION_PLAN' || review.scope !== 'CASE_OVERALL' ||
      review.caseId !== input.case.id ||
      plan.caseId !== input.case.id || !sameVersion(review.ref, requestedReview) ||
      !samePlanVersion(plan.ref, review.plan) || !sameVersion(plan.goal, review.goal)) {
    return { allowed: false, code: 'REVIEW_BASIS_MISMATCH' };
  }
  if (input.ownerEvidence !== 'PASS') {
    return {
      allowed: false,
      code: input.ownerEvidence === 'BLOCK' ? 'REVIEW_EVIDENCE_BLOCKED' : 'REVIEW_EVIDENCE_UNVERIFIED',
    };
  }
  const hasReviewableExecution = plan.status === 'ACTIVE' || plan.status === 'PAUSED';
  const unchangedBasis = plan.status === 'ACTIVE' && plan.reviewState === 'CURRENT';
  if (!hasReviewableExecution || (action === 'CONTINUE' && !unchangedBasis)) {
    return { allowed: false, code: 'PLAN_NOT_CURRENT' };
  }
  return { allowed: true, nextPhase: NEXT_REVIEW_PHASE[action] };
}
