import type { PoolClient } from 'pg';
import type { EvidenceRef } from './problem-formulations.js';
import { getAssertionSupersedeTarget, getDialogueMessageById, getObservationSupersedeTarget } from './repository.js';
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

interface StoredCaregiverDraft {
  id: string;
  version: number;
  content_hash: string;
  predecessor_plan_version_id: string | null;
  case_id: string;
  family_id: string;
  owner_person_id: string;
  goal_id: string;
  goal_version: number;
  problem_formulation_id: string;
  problem_formulation_version: number;
  intervention_instance_id: string;
  intervention_definition_id: string;
  intervention_definition_version: number;
  intervention_definition_hash: string;
  intervention_rationale: string;
  rationale: string;
  review_at: Date;
  tasks: CaregiverDraftTask[];
  review_conditions: string[];
  adjust_conditions: string[];
  pause_conditions: string[];
  safety_conditions: string[];
}

interface CaregiverDraftTask {
  ownerPersonId: string;
  requiredCollaboratorPersonIds: [];
  action: string;
  triggerOrCadence: string;
  observationMethod: string;
  supportOrBarrierPlan: string;
}

/** The app role and 045 RLS expose only the current caregiver's scoped history. */
export async function readExactCaregiverDraft(tx: PoolClient, input: {
  id: string;
  familyId: string;
  ownerPersonId: string;
}): Promise<StoredCaregiverDraft | null> {
  const { rows } = await tx.query<StoredCaregiverDraft>(
    `SELECT p.id,p.version,p.content_hash,p.predecessor_plan_version_id,p.case_id,p.family_id,p.owner_person_id,
            p.goal_id,p.goal_version,p.problem_formulation_id,p.problem_formulation_version,p.intervention_instance_id,
            i.intervention_definition_id,i.intervention_definition_version,i.intervention_definition_hash,
            i.rationale AS intervention_rationale,p.rationale,p.review_at,p.tasks,p.review_conditions,p.adjust_conditions,
            p.pause_conditions,p.safety_conditions
       FROM plan_versions p
       JOIN intervention_instances i ON i.id=p.intervention_instance_id AND i.case_id=p.case_id
         AND i.family_id=p.family_id AND i.owner_person_id=p.owner_person_id
      WHERE p.id=$1 AND p.family_id=$2 AND p.owner_person_id=$3
        AND p.plan_format='ACTION_PLAN' AND p.status='DRAFT' AND p.review_state='NEEDS_REVIEW'`,
    [input.id, input.familyId, input.ownerPersonId],
  );
  return rows[0] ?? null;
}

export async function caregiverOwnsDraftBaseline(tx: PoolClient, scope: {
  familyId: string;
  caseId: string;
  accountId: string;
  personId: string;
}, refs: readonly EvidenceRef[]): Promise<boolean> {
  for (const ref of refs) {
    if (ref.type === 'DIALOGUE_MESSAGE') {
      const row = await getDialogueMessageById(tx, ref.id);
      if (!row || row.family_id !== scope.familyId || row.case_id !== scope.caseId ||
          row.actor_account_id !== scope.accountId || row.source_person_id !== scope.personId) return false;
      continue;
    }
    const row = ref.type === 'ASSERTION'
      ? await getAssertionSupersedeTarget(tx, ref.id)
      : await getObservationSupersedeTarget(tx, ref.id);
    if (!row || row.family_id !== scope.familyId || row.case_id !== scope.caseId ||
        row.source_kind !== 'SELF_STATEMENT' || row.source_person_id !== scope.personId ||
        row.subject_person_id !== scope.personId) return false;
  }
  return refs.length > 0;
}

export async function writeCaregiverDraft(tx: PoolClient, intent: { kind: 'SELECT_INTERVENTION' | 'PROPOSE_PLAN' }): Promise<string> {
  const { rows } = await tx.query<{ id: string }>(
    'SELECT app.write_caregiver_draft($1::jsonb) AS id', [JSON.stringify(intent)],
  );
  const id = rows[0]?.id;
  if (!id) throw new Error('CAREGIVER_DRAFT_WRITE_WITHOUT_ID');
  return id;
}

export async function readCaregiverDraftSelection(tx: PoolClient, scope: {
  caseId: string;
  familyId: string;
  personId: string;
}, selectionId: string) {
  const { rows } = await tx.query<{
    goal_id: string;
    goal_version: number;
    intervention_definition_id: string;
    intervention_definition_version: number;
    intervention_definition_hash: string;
    intervention_code: string;
    scene_package_version: string;
    rationale: string;
    approval_proof_ref: string | null;
    approval_artifact_identity: string | null;
  }>(
    `SELECT goal_id,goal_version,intervention_definition_id,intervention_definition_version,
            intervention_definition_hash,intervention_code,scene_package_version,rationale,
            eligibility_result->>'approvalProofRef' AS approval_proof_ref,
            eligibility_result->>'approvalArtifactIdentity' AS approval_artifact_identity
       FROM intervention_instances
      WHERE id=$1 AND case_id=$2 AND family_id=$3 AND owner_person_id=$4`,
    [selectionId, scope.caseId, scope.familyId, scope.personId],
  );
  return rows[0] ?? null;
}

export async function latestCaregiverDraftVersion(tx: PoolClient, scope: {
  caseId: string;
  familyId: string;
  personId: string;
}) {
  const { rows } = await tx.query<{ id: string; version: number }>(
    `SELECT id,version FROM plan_versions
      WHERE case_id=$1 AND family_id=$2 AND owner_person_id=$3
      ORDER BY version DESC LIMIT 1`,
    [scope.caseId, scope.familyId, scope.personId],
  );
  return rows[0] ?? null;
}
