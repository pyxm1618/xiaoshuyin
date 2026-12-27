import type { PoolClient } from 'pg';
import { listFormulationAccessibleEvidenceRefs, type EvidenceRef } from './problem-formulations.js';
import { hashPayload } from './idempotency.js';
import { getAssertionSupersedeTarget, getDialogueMessageById, getObservationSupersedeTarget, isFamilyMember } from './repository.js';
import {
  assertMinorProcessingAllowed, CURRENT_GUARDIAN_CONSENT_POLICY_VERSION,
  getComplianceProfileForCaseAuthorization, getComplianceProfileForUpdate, getConsentRecordForGate, getCurrentNoticeHash,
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

export async function readActiveCaregiverPlanId(tx: PoolClient, scope: {
  caseId: string;
  familyId: string;
  personId: string;
}): Promise<string | null> {
  const { rows: [plan] } = await tx.query<{ id: string }>(
    `SELECT id FROM plan_versions
      WHERE case_id=$1 AND family_id=$2 AND owner_person_id=$3
        AND plan_format='ACTION_PLAN' AND status='ACTIVE' AND review_state='CURRENT'`,
    [scope.caseId, scope.familyId, scope.personId],
  );
  return plan?.id ?? null;
}

/** No filtering by state, format, or source: own history must actually be singular. */
export async function readSingletonOwnCaregiverPlanId(tx: PoolClient, scope: {
  caseId: string; familyId: string; personId: string;
}): Promise<string | null> {
  const { rows } = await tx.query<{ id: string }>(
    'SELECT id FROM plan_versions WHERE case_id=$1 AND family_id=$2 AND owner_person_id=$3 LIMIT 2',
    [scope.caseId, scope.familyId, scope.personId],
  );
  return rows.length === 1 ? rows[0]!.id : null;
}

/** Original same-case 075 activation evidence, not a grant or an event history API. */
export async function readOwnCaregiverPlanActivation(tx: PoolClient, scope: {
  caseId: string; familyId: string; accountId: string;
}, planVersionId: string): Promise<unknown | null> {
  const { rows } = await tx.query<{ actor_account_id: string; metadata: unknown }>(
    `SELECT actor_account_id, metadata FROM case_events
      WHERE case_id=$1 AND family_id=$2 AND event_type='CAREGIVER_PLAN_ACTIVATED'
        AND (actor_account_id=$3 OR metadata->>'planVersionId'=$4)
      LIMIT 2`, [scope.caseId, scope.familyId, scope.accountId, planVersionId],
  );
  return rows.length === 1 && rows[0]!.actor_account_id === scope.accountId ? rows[0]!.metadata : null;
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

export type CaregiverFeedbackSourceRef = EvidenceRef | Readonly<{ type: 'CHECKIN'; id: string }>;
export interface CaregiverFeedbackSourceAuthority {
  ref: CaregiverFeedbackSourceRef;
  sourcePersonId: string;
  subjectPersonId: string | null;
  disclosureDecision: 'ALLOW';
  processingDecision: 'ALLOW' | 'NOT_APPLICABLE';
  scopeDigest: string;
}
type FeedbackScope = {
  accountId: string; personId: string; familyId: string; caseId: string; planVersionId: string;
};
type FeedbackSourceHistory = Readonly<{
  id: string; caseId: string; planVersionId: string; submittedByPersonId: string;
  submittedAt: string; sourceRefs: readonly CaregiverFeedbackSourceRef[];
}>;

function feedbackSourceDenied(): never {
  // Absence, private sources, invalid chains and revoked processing are
  // indistinguishable. No denied ref or position is returned to the caller.
  throw Object.assign(new Error('CASE_NOT_FOUND'), { code: 'CASE_NOT_FOUND', statusCode: 404 });
}

async function readFeedbackEvidenceAuthority(
  tx: PoolClient, scope: FeedbackScope, ref: EvidenceRef,
): Promise<CaregiverFeedbackSourceAuthority> {
  // Evidence has its own source/visibility boundary; Family RLS is not enough.
  if ((await listFormulationAccessibleEvidenceRefs(tx, scope.caseId, [ref])).length !== 1) feedbackSourceDenied();
  if (ref.type === 'DIALOGUE_MESSAGE') {
    const row = await getDialogueMessageById(tx, ref.id);
    if (!row || row.family_id !== scope.familyId || row.case_id !== scope.caseId ||
        row.actor_account_id !== scope.accountId || row.source_person_id !== scope.personId) feedbackSourceDenied();
    return { ref, sourcePersonId: scope.personId, subjectPersonId: null, disclosureDecision: 'ALLOW',
      processingDecision: 'NOT_APPLICABLE', scopeDigest: hashPayload({ scope, ref, source: row }) };
  }

  // The shared Evidence owner permits these row locks. Freeze provenance and
  // conflict membership, without turning an expired/declined report into Fact.
  const statement = ref.type === 'ASSERTION';
  const { rows: [row] } = await tx.query<{
    id: string; family_id: string; case_id: string; source_person_id: string | null;
    subject_person_id: string | null; source_kind: string; source_message_id: string | null;
    kind?: string; [column: string]: unknown;
  }>(`SELECT * FROM ${statement ? 'assertions' : 'observations'} WHERE id=$1 FOR SHARE`, [ref.id]);
  if (!row || row.family_id !== scope.familyId || row.case_id !== scope.caseId ||
      row.source_person_id !== scope.personId || (statement && row.kind !== 'STATEMENT')) feedbackSourceDenied();

  let processing: unknown = { purpose: 'CASE', personId: scope.personId };
  if (row.source_kind === 'SELF_STATEMENT') {
    if (row.subject_person_id !== scope.personId) feedbackSourceDenied();
  } else {
    const guardianSource = statement ? row.source_kind === 'GUARDIAN_RELAY' : row.source_kind === 'GUARDIAN_OBSERVATION';
    if (!guardianSource || !row.subject_person_id || row.subject_person_id === scope.personId ||
        !(await mayUseGuardianBaseline(tx, scope, row.subject_person_id))) feedbackSourceDenied();
    const profile = await getComplianceProfileForUpdate(tx, row.subject_person_id);
    const consent = profile?.guardian_consent_record_id
      ? await getConsentRecordForGate(tx, profile.guardian_consent_record_id) : null;
    processing = { purpose: 'CASE', personId: row.subject_person_id, profile, consent,
      noticeVersion: getCurrentNoticeVersion(), noticeHash: getCurrentNoticeHash(),
      policyVersion: CURRENT_GUARDIAN_CONSENT_POLICY_VERSION };
  }
  // Re-evaluate the owner's whole conflict group after waiting for row/profile
  // locks. A newly inaccessible peer cannot be silently dropped from history.
  if ((await listFormulationAccessibleEvidenceRefs(tx, scope.caseId, [ref])).length !== 1) feedbackSourceDenied();
  return { ref, sourcePersonId: scope.personId, subjectPersonId: row.subject_person_id,
    disclosureDecision: 'ALLOW', processingDecision: 'ALLOW', scopeDigest: hashPayload({ scope, ref, source: row, processing }) };
}

/** Current per-source disclosure/processing, including the complete Checkin chain. */
export async function resolveCaregiverFeedbackSources(
  tx: PoolClient, scope: FeedbackScope, refs: readonly CaregiverFeedbackSourceRef[],
  history: readonly FeedbackSourceHistory[],
): Promise<CaregiverFeedbackSourceAuthority[]> {
  const reports = new Map(history.map(row => [row.id, row]));
  const authorities = new Map<string, CaregiverFeedbackSourceAuthority>();
  const visiting = new Set<string>();
  // Iterative post-order traversal avoids a stack overflow for long legitimate
  // history. Memoization is transaction-local only, never an authorization cache.
  const pending = refs.toReversed().map(ref => ({ ref, entered: false }));
  while (pending.length) {
    const entry = pending[pending.length - 1]!;
    const key = `${entry.ref.type}:${entry.ref.id}`;
    if (authorities.has(key)) { pending.pop(); continue; }
    if (entry.ref.type !== 'CHECKIN') {
      authorities.set(key, await readFeedbackEvidenceAuthority(tx, scope, entry.ref));
      pending.pop(); continue;
    }
    const report = reports.get(entry.ref.id);
    if (!report || report.caseId !== scope.caseId || report.planVersionId !== scope.planVersionId ||
        report.submittedByPersonId !== scope.personId || !Number.isFinite(Date.parse(report.submittedAt))) feedbackSourceDenied();
    if (!entry.entered) {
      if (visiting.has(key)) feedbackSourceDenied();
      visiting.add(key); entry.entered = true;
      for (const ref of report.sourceRefs.toReversed()) {
        if (ref.type === 'CHECKIN') {
          const previous = reports.get(ref.id);
          if (!previous || Date.parse(previous.submittedAt) > Date.parse(report.submittedAt)) feedbackSourceDenied();
        }
        pending.push({ ref, entered: false });
      }
      continue;
    }
    const sources = report.sourceRefs.map(ref => authorities.get(`${ref.type}:${ref.id}`));
    if (sources.some(source => !source)) feedbackSourceDenied();
    authorities.set(key, { ref: entry.ref, sourcePersonId: scope.personId, subjectPersonId: null,
      disclosureDecision: 'ALLOW', processingDecision: 'NOT_APPLICABLE', scopeDigest: hashPayload({ scope, report, sources }) });
    visiting.delete(key); pending.pop();
  }
  return refs.map(ref => authorities.get(`${ref.type}:${ref.id}`)!);
}

/** Narrow SQL seams: execution tables remain unavailable for direct app reads. */
export async function readCaregiverExecution(tx: PoolClient, caseId: string, planVersionId: string): Promise<unknown | null> {
  const { rows: [row] } = await tx.query<{ collection: unknown }>(
    'SELECT * FROM app.read_caregiver_execution($1,$2)', [caseId, planVersionId],
  );
  return row?.collection ?? null;
}
export async function readCaregiverFollowups(tx: PoolClient, caseId: string, planVersionId: string): Promise<unknown | null> {
  const { rows: [row] } = await tx.query<{ collection: unknown }>(
    'SELECT * FROM app.read_caregiver_followups($1,$2)', [caseId, planVersionId],
  );
  return row?.collection ?? null;
}
export async function readCaregiverCurrentConfirmedReturn(tx: PoolClient, caseId: string) {
  const { rows: [row] } = await tx.query<{ candidate: unknown }>(
    'SELECT candidate FROM app.read_caregiver_current_confirmed_return($1)', [caseId],
  );
  return row;
}
export async function writeCaregiverCheckin(tx: PoolClient, commit: { keyId: string; payload: string; mac: Buffer }) {
  const { rows: [row] } = await tx.query<{ id: string; submitted_at: Date }>(
    'SELECT * FROM app.commit_caregiver_checkin($1,$2,$3)', [commit.keyId, commit.payload, commit.mac],
  );
  if (!row) throw new Error('CAREGIVER_CHECKIN_WRITE_WITHOUT_ID');
  return row;
}

/** Review sources retain original metadata; this is disclosure, not usability
 * or clinical classification. History may legitimately be expired/disputed. */
export async function readCaregiverReviewSourceIndex(
  tx: PoolClient, scope: FeedbackScope, refs: readonly CaregiverFeedbackSourceRef[],
  history: readonly FeedbackSourceHistory[],
) {
  const reports = new Map(history.map(report => [report.id, report]));
  const unique = new Map(refs.map(ref => [`${ref.type}:${ref.id.toLowerCase()}`, { ...ref, id: ref.id.toLowerCase() }]));
  const sorted = [...unique.values()].sort((a, b) => `${a.type}:${a.id}`.localeCompare(`${b.type}:${b.id}`));
  const reportRefs = sorted.filter(ref => ref.type === 'CHECKIN');
  await resolveCaregiverFeedbackSources(tx, scope, reportRefs, history);
  const index = [];
  const iso = (value: unknown) => value === null || value === undefined ? null
    : value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
  for (const ref of sorted) {
    const empty = { ref, sourcePersonId: null as string | null, subjectPersonId: null as string | null,
      sourceKind: null as string | null, occurredTimeState: null as string | null, occurredAt: null as string | null,
      recordedAt: '', validFrom: null as string | null, validUntil: null as string | null,
      confirmationStatus: null as string | null, conflictGroupId: null as string | null,
      assertionKind: null as string | null, observationValueState: null as string | null };
    if (ref.type === 'CHECKIN') {
      const report = reports.get(ref.id);
      if (!report) feedbackSourceDenied();
      index.push({ ...empty, sourcePersonId: report.submittedByPersonId, recordedAt: report.submittedAt });
      continue;
    }
    if ((await listFormulationAccessibleEvidenceRefs(tx, scope.caseId, [ref])).length !== 1) feedbackSourceDenied();
    if (ref.type === 'DIALOGUE_MESSAGE') {
      const { rows: [message] } = await tx.query<{ source_person_id: string; actor_account_id: string; recorded_at: Date }>(
        'SELECT source_person_id,actor_account_id,recorded_at FROM dialogue_messages WHERE id=$1 AND case_id=$2 AND family_id=$3',
        [ref.id,scope.caseId,scope.familyId],
      );
      if (!message || message.source_person_id !== scope.personId || message.actor_account_id !== scope.accountId) feedbackSourceDenied();
      index.push({ ...empty, sourcePersonId: message.source_person_id, recordedAt: message.recorded_at.toISOString() });
      continue;
    }
    const { rows: [row] } = await tx.query<Record<string, unknown>>(
      `SELECT * FROM ${ref.type === 'ASSERTION' ? 'assertions' : 'observations'} WHERE id=$1 AND case_id=$2 AND family_id=$3 FOR SHARE`,
      [ref.id,scope.caseId,scope.familyId],
    );
    if (!row || row['source_person_id'] !== scope.personId) feedbackSourceDenied();
    // Formulation disclosure uses its Evidence owner, not the narrower
    // Checkin report admission rule. Reuse the CASE processing age gate;
    // UNDER_14 remains blocked even with a consent-administration record.
    for (const personId of [...new Set([row['source_person_id'],row['subject_person_id']])].filter((id): id is string => typeof id === 'string').sort()) {
      const profile = await getComplianceProfileForUpdate(tx, personId);
      const consent = profile?.guardian_consent_record_id
        ? await getConsentRecordForGate(tx, profile.guardian_consent_record_id) : null;
      if (assertMinorProcessingAllowed(personId, 'CASE', {
        getProfile: () => profile ? { ageBand: profile.age_band as AgeBand, minorMode: profile.minor_mode,
          guardianPersonId: profile.guardian_person_id, guardianConsentRecordId: profile.guardian_consent_record_id,
          guardianConsentVersion: profile.guardian_consent_version, verifiedSource: profile.verified_source } : null,
        getConsentRecord: () => consent ? { id: consent.id, version: consent.version, decision: consent.decision as 'GRANTED' | 'REVOKED',
          boundPersonId: consent.bound_person_id, noticeHash: consent.notice_hash, noticeVersion: consent.notice_version,
          policyVersion: consent.policy_version, guardianPersonId: consent.guardian_person_id, purpose: consent.purpose,
          isChainHead: consent.is_chain_head === true, evidenceValid: consent.evidence_valid === true } : null,
        getCurrentNoticeHash, getCurrentNoticeVersion,
        getCurrentPolicyVersion: () => CURRENT_GUARDIAN_CONSENT_POLICY_VERSION,
      }).decision !== 'ALLOW') feedbackSourceDenied();
    }
    if ((await listFormulationAccessibleEvidenceRefs(tx, scope.caseId, [ref])).length !== 1) feedbackSourceDenied();
    index.push({ ...empty, sourcePersonId: row['source_person_id'] as string, subjectPersonId: row['subject_person_id'] as string | null,
      sourceKind: row['source_kind'] as string, occurredTimeState: row['occurred_time_state'] as string,
      occurredAt: iso(row['occurred_at']), recordedAt: iso(row['recorded_at'])!, validFrom: iso(row['valid_from']), validUntil: iso(row['valid_until']),
      confirmationStatus: row['confirmation_status'] as string, conflictGroupId: row['conflict_group_id'] as string | null,
      assertionKind: ref.type === 'ASSERTION' ? row['kind'] as string : null,
      observationValueState: ref.type === 'OBSERVATION' ? row['value_state'] as string : null });
  }
  return index;
}

export async function writeCaregiverCaseReview(tx: PoolClient, commit: { keyId: string; payload: string; mac: Buffer }) {
  const { rows: [row] } = await tx.query<{ snapshot: unknown }>(
    'SELECT app.commit_caregiver_case_review($1,$2,$3) AS snapshot', [commit.keyId,commit.payload,commit.mac],
  );
  if (!row) throw new Error('REVIEW_WRITE_WITHOUT_SNAPSHOT');
  return row.snapshot;
}
export async function readCaregiverCaseReviews(tx: PoolClient, commit: { keyId: string; payload: string; mac: Buffer }) {
  const { rows: [row] } = await tx.query<{ collection: unknown }>(
    'SELECT app.read_caregiver_case_reviews($1,$2,$3) AS collection', [commit.keyId,commit.payload,commit.mac],
  );
  if (!row) throw new Error('REVIEW_READ_WITHOUT_COLLECTION');
  return row.collection;
}

/** Signed, same-transaction lock/read seams. They expose no direct table rights. */
export async function readPendingCaregiverCaseReview(tx: PoolClient, commit: { keyId: string; payload: string; mac: Buffer }): Promise<unknown | null> {
  const { rows: [row] } = await tx.query<{ snapshot: unknown | null }>(
    'SELECT app.read_pending_caregiver_case_review($1,$2,$3) AS snapshot', [commit.keyId, commit.payload, commit.mac],
  );
  if (!row) throw new Error('REVIEW_PENDING_READ_WITHOUT_RESULT');
  return row.snapshot;
}

export async function readCaregiverCaseReviewReservation(tx: PoolClient, commit: { keyId: string; payload: string; mac: Buffer }) {
  const { rows: [row] } = await tx.query<{ reservation: unknown }>(
    'SELECT app.read_caregiver_case_review_reservation($1,$2,$3) AS reservation', [commit.keyId, commit.payload, commit.mac],
  );
  const reservation = row?.reservation;
  if (reservation !== 'NONE' && reservation !== 'LEGACY_RESERVATION' && reservation !== 'PENDING_SNAPSHOT') {
    throw new Error('REVIEW_RESERVATION_READ_INVALID');
  }
  return reservation;
}

export async function lockCaregiverReviewCompletion(tx: PoolClient, commit: { keyId: string; payload: string; mac: Buffer }) {
  const { rows: [row] } = await tx.query<{ targets: unknown }>(
    'SELECT app.lock_caregiver_case_review_completion($1,$2,$3) AS targets', [commit.keyId, commit.payload, commit.mac],
  );
  if (!row) throw new Error('REVIEW_COMPLETION_LOCK_WITHOUT_RESULT');
  return row.targets;
}

export async function writeCaregiverReviewCompletion(tx: PoolClient, commit: { keyId: string; payload: string; mac: Buffer; input: string }) {
  const { rows: [row] } = await tx.query<{ result: unknown }>(
    'SELECT app.complete_caregiver_case_review($1,$2,$3,$4) AS result', [commit.keyId, commit.payload, commit.mac, commit.input],
  );
  if (!row) throw new Error('REVIEW_COMPLETION_WRITE_WITHOUT_RESULT');
  return row.result;
}

export async function readCaregiverVoluntaryDecision(
  tx: PoolClient, proof: { keyId: string; payload: string; mac: Buffer },
) {
  const { rows: [row] } = await tx.query<{ result: unknown }>(
    'SELECT app.read_caregiver_voluntary_decisions($1,$2,$3) AS result', [proof.keyId, proof.payload, proof.mac],
  );
  if (!row) throw new Error('VOLUNTARY_PLAN_READ_WITHOUT_RESULT');
  return row.result;
}

export async function readCaregiverResumedVersion(
  tx: PoolClient, scope: { caseId: string; planVersionId: string; caseVersion: number; executionDigest: string },
) {
  const { rows: [row] } = await tx.query<{ restored: boolean }>(
    'SELECT app.is_caregiver_voluntary_resume_current($1,$2,$3,$4) AS restored',
    [scope.caseId, scope.planVersionId, scope.caseVersion, scope.executionDigest],
  );
  return row?.restored === true;
}

export async function lockCaregiverVoluntaryDecision(
  tx: PoolClient, proof: { keyId: string; payload: string; mac: Buffer },
) {
  await tx.query('SELECT app.lock_caregiver_voluntary_decision($1,$2,$3)', [proof.keyId, proof.payload, proof.mac]);
}

export async function commitCaregiverVoluntaryDecision(
  tx: PoolClient, proof: { keyId: string; payload: string; mac: Buffer; input: string },
) {
  const { rows: [row] } = await tx.query<{ result: unknown }>(
    'SELECT app.commit_caregiver_voluntary_decision($1,$2,$3,$4) AS result',
    [proof.keyId, proof.payload, proof.mac, proof.input],
  );
  if (!row) throw new Error('VOLUNTARY_PLAN_WRITE_WITHOUT_RESULT');
  return row.result;
}

type ReviewWaitCredential = { keyId: string; payload: string; mac: Buffer };
type ReviewWaitIntent = { payload: string; mac: Buffer };

export async function readCaregiverReviewWait(tx: PoolClient, proof: ReviewWaitCredential): Promise<unknown> {
  const { rows: [row] } = await tx.query<{ history: unknown }>(
    'SELECT app.read_caregiver_review_wait($1,$2,$3) AS history', [proof.keyId, proof.payload, proof.mac],
  );
  if (!row) throw new Error('REVIEW_WAIT_HISTORY_MISSING');
  return row.history;
}

export async function commitCaregiverReviewWait(tx: PoolClient, read: ReviewWaitCredential, intent: ReviewWaitIntent): Promise<unknown> {
  const { rows: [row] } = await tx.query<{ receipt: unknown }>(
    'SELECT app.commit_caregiver_review_wait($1,$2,$3,$4,$5) AS receipt',
    [read.keyId, read.payload, read.mac, intent.payload, intent.mac],
  );
  if (!row) throw new Error('REVIEW_WAIT_RECEIPT_MISSING');
  return row.receipt;
}

export async function finishCaregiverReviewWaitResume(tx: PoolClient, read: ReviewWaitCredential, intent: ReviewWaitIntent) {
  await tx.query('SELECT app.finish_caregiver_review_wait_resume($1,$2,$3,$4,$5)',
    [read.keyId, read.payload, read.mac, intent.payload, intent.mac]);
}

/** CASE processing is necessary but does not grant collection or disclosure. */
export async function canProcessReviewObservation(tx: PoolClient,
  scope: { familyId: string; personId: string }, subjectPersonId: string) {
  if (scope.personId === subjectPersonId || !await isFamilyMember(tx, scope.familyId, scope.personId)) return false;
  const source = await getComplianceProfileForUpdate(tx, scope.personId);
  if (!source || source.age_band !== 'ADULT' || source.minor_mode ||
    assertMinorProcessingAllowed(scope.personId, 'CASE', {
      getProfile: () => ({ ageBand: 'ADULT', minorMode: source.minor_mode, verifiedSource: source.verified_source,
        guardianPersonId: source.guardian_person_id, guardianConsentRecordId: source.guardian_consent_record_id,
        guardianConsentVersion: source.guardian_consent_version }),
      getConsentRecord: () => null, getCurrentNoticeHash, getCurrentNoticeVersion,
      getCurrentPolicyVersion: () => CURRENT_GUARDIAN_CONSENT_POLICY_VERSION,
    }).decision !== 'ALLOW') return false;
  if (!await mayUseGuardianBaseline(tx, scope, subjectPersonId)) return false;
  const effectiveSource = await getComplianceProfileForCaseAuthorization(tx, scope.personId);
  const subject = await getComplianceProfileForCaseAuthorization(tx, subjectPersonId);
  return effectiveSource?.is_effective === true && subject?.is_effective === true && subject.minor_mode;
}
