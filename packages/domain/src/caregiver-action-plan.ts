import type { PoolClient } from 'pg';
import type { EvidenceRef } from './problem-formulations.js';
import { getAssertionSupersedeTarget, getDialogueMessageById, getObservationSupersedeTarget, isFamilyMember } from './repository.js';
import {
  assertMinorProcessingAllowed, CURRENT_GUARDIAN_CONSENT_POLICY_VERSION,
  getComplianceProfileForUpdate, getConsentRecordForGate, getCurrentNoticeHash,
  getCurrentNoticeVersion, type AgeBand,
} from '@xiaoshuyin/compliance';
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

type CaregiverFeasibilityAnswer = 'CAN_EXECUTE' | 'NEEDS_ADJUSTMENT' | 'UNSURE';
type CaregiverFeasibilityReason =
  | 'CAREGIVER_ADJUSTMENT_REQUIRED'
  | 'CAREGIVER_UNSURE'
  | 'PROTECTIVE_CONDITION_FAILED'
  | 'PROTECTIVE_CONDITION_UNVERIFIED';

export function decideCaregiverPlanFeasibility(
  answer: CaregiverFeasibilityAnswer, conditions: readonly InterventionGateState[],
): { outcome: 'READY_TO_CONFIRM' | 'NEEDS_ADJUSTMENT' | 'UNVERIFIED'; reasonCodes: CaregiverFeasibilityReason[] } {
  const reasonCodes: CaregiverFeasibilityReason[] = [];
  const failed = conditions.includes('BLOCK');
  const unverified = conditions.length === 0 || conditions.includes('UNKNOWN');
  if (answer === 'NEEDS_ADJUSTMENT') reasonCodes.push('CAREGIVER_ADJUSTMENT_REQUIRED');
  if (answer === 'UNSURE') reasonCodes.push('CAREGIVER_UNSURE');
  if (failed) reasonCodes.push('PROTECTIVE_CONDITION_FAILED');
  if (unverified) reasonCodes.push('PROTECTIVE_CONDITION_UNVERIFIED');
  const outcome = answer === 'NEEDS_ADJUSTMENT' || failed ? 'NEEDS_ADJUSTMENT'
    : answer === 'UNSURE' || unverified ? 'UNVERIFIED' : 'READY_TO_CONFIRM';
  return { outcome, reasonCodes };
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
  status: PlanBasis['status'];
  review_state: GoalReviewState;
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
  intervention_review_state: GoalReviewState;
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
    `SELECT p.id,p.version,p.content_hash,p.predecessor_plan_version_id,p.status,p.review_state,p.case_id,p.family_id,p.owner_person_id,
            p.goal_id,p.goal_version,p.problem_formulation_id,p.problem_formulation_version,link.intervention_instance_id,
            i.intervention_definition_id,i.intervention_definition_version,i.intervention_definition_hash,
            i.rationale AS intervention_rationale,i.review_state AS intervention_review_state,p.rationale,p.review_at,p.tasks,p.review_conditions,p.adjust_conditions,
            p.pause_conditions,p.safety_conditions
       FROM plan_versions p
       JOIN plan_version_interventions link ON link.plan_version_id=p.id AND link.position=1
         AND link.intervention_instance_id=p.intervention_instance_id
       JOIN intervention_instances i ON i.id=link.intervention_instance_id AND i.case_id=p.case_id
         AND i.family_id=p.family_id AND i.owner_person_id=p.owner_person_id
      WHERE p.id=$1 AND p.family_id=$2 AND p.owner_person_id=$3
        AND NOT EXISTS (SELECT 1 FROM plan_version_interventions extra
          WHERE extra.plan_version_id=p.id AND extra.position<>1)
        AND p.plan_format='ACTION_PLAN'`,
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
    const assertion = ref.type === 'ASSERTION' ? await getAssertionSupersedeTarget(tx, ref.id) : null;
    const row = ref.type === 'ASSERTION' ? assertion : await getObservationSupersedeTarget(tx, ref.id);
    if (!row || row.family_id !== scope.familyId || row.case_id !== scope.caseId ||
        row.source_person_id !== scope.personId) return false;
    if (row.source_kind === 'SELF_STATEMENT') {
      if (row.subject_person_id !== scope.personId || (assertion && assertion.kind !== 'STATEMENT')) return false;
      continue;
    }
    const guardianEvidence = ref.type === 'OBSERVATION'
      ? row.source_kind === 'GUARDIAN_OBSERVATION'
      : row.source_kind === 'GUARDIAN_RELAY' && assertion?.kind === 'STATEMENT';
    if (!guardianEvidence || !row.subject_person_id || row.subject_person_id === scope.personId ||
        !(await mayUseGuardianBaseline(tx, scope, row.subject_person_id))) return false;
  }
  return refs.length > 0;
}

async function mayUseGuardianBaseline(
  tx: PoolClient,
  scope: { familyId: string; personId: string },
  subjectPersonId: string,
): Promise<boolean> {
  if (!(await isFamilyMember(tx, scope.familyId, subjectPersonId))) return false;
  const subject = await getComplianceProfileForUpdate(tx, subjectPersonId);
  if (!subject || subject.guardian_person_id !== scope.personId ||
      !['UNDER_14', 'MINOR_14_17'].includes(subject.age_band)) return false;
  const consent = subject.guardian_consent_record_id
    ? await getConsentRecordForGate(tx, subject.guardian_consent_record_id)
    : null;
  return assertMinorProcessingAllowed(subjectPersonId, 'CASE', {
    getProfile: () => ({
      ageBand: subject.age_band as AgeBand,
      minorMode: subject.minor_mode,
      guardianPersonId: subject.guardian_person_id,
      guardianConsentRecordId: subject.guardian_consent_record_id,
      guardianConsentVersion: subject.guardian_consent_version,
      verifiedSource: subject.verified_source,
    }),
    getConsentRecord: () => consent ? {
      id: consent.id, version: consent.version, decision: consent.decision as 'GRANTED' | 'REVOKED',
      boundPersonId: consent.bound_person_id, noticeHash: consent.notice_hash,
      noticeVersion: consent.notice_version, policyVersion: consent.policy_version,
      guardianPersonId: consent.guardian_person_id, purpose: consent.purpose,
      isChainHead: consent.is_chain_head === true, evidenceValid: consent.evidence_valid === true,
    } : null,
    getCurrentNoticeHash,
    getCurrentNoticeVersion,
    getCurrentPolicyVersion: () => CURRENT_GUARDIAN_CONSENT_POLICY_VERSION,
  }).decision === 'ALLOW';
}

export async function writeCaregiverDraft(
  tx: PoolClient,
  commit: { keyId: string; payload: string; mac: Buffer },
): Promise<string> {
  const { rows } = await tx.query<{ id: string }>(
    'SELECT app.commit_caregiver_draft($1::text, $2::text, $3::bytea) AS id',
    [commit.keyId, commit.payload, commit.mac],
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
      WHERE id=$1 AND case_id=$2 AND family_id=$3 AND owner_person_id=$4
        AND scene_id='DIGITAL_USE' AND stream_code='FAMILY_ALLIANCE'`,
    [selectionId, scope.caseId, scope.familyId, scope.personId],
  );
  return rows[0] ?? null;
}

export async function latestCaregiverDraftVersion(tx: PoolClient, scope: {
  caseId: string;
  familyId: string;
  personId: string;
}) {
  const { rows } = await tx.query<{ id: string; version: number; legacy_projection: boolean }>(
    `SELECT id,version,intervention_instance_id IS NOT NULL AS legacy_projection FROM plan_versions
      WHERE case_id=$1 AND family_id=$2 AND owner_person_id=$3
      ORDER BY version DESC LIMIT 1`,
    [scope.caseId, scope.familyId, scope.personId],
  );
  return rows[0] ?? null;
}
