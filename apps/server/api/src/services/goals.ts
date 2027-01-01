/**
 * Common Core Goal / ConfirmGoal application orchestration.
 *
 * SAVE persists one immutable Goal version and leaves Case.phase=GOALS.
 * CONFIRM targets an exact persisted Goal/version and is the only production
 * owner of GOALS -> PLANNING.
 */
import type pg from 'pg';
import { firstGoalBinding,firstGoalOriginal } from '../../../../../packages/domain/src/internal/message-writer.js';
import { verifyToken } from '../auth/session-token.js';
import { hasAuthenticatedSessionAuthority } from '../auth/account-authority.js';
import { requireCurrentFamily } from '../family-context.js';
import {
  getAccountById,
  lockFamilyMemberForRead,
  lockPersonForRead,
  type CaseRow,
  GoalRuntimeError,
  ProblemFormulationError,
  assertCaseGuards,
  assertGoalDependenciesCoverProblemFormulation,
  bumpCaseVersionWithoutPhaseChange,
  assertGoalResponsibilityEvidence,
  canonicalEvidenceRefs,
  caseVersionEtag,
  confirmGoalTransition,
  getSceneNodeState,
  getScenePackageBinding,
  goalContractFromRow,
  goalClarificationReady,
  type GoalClarification,
  type CurrentObservationSelection,
  hashPayload,
  insertGoalAudit,
  insertGoalVersion,
  isProblemFormulationAuthoritativeExecutionBasis,
  listFormulationAccessibleEvidenceRefs,
  lockActiveGoal,
  lockCaseForProblemFormulation,
  lockCurrentProblemFormulation,
  lockFamilyForPrimaryDecision,
  lockGoalVersion,
  normalizedGoalContract,
  readDigitalUseAssessmentTarget,
  resolveActiveCaseParticipantPersonIds,
  resolveEvidenceRefs,
  revalidateStoredEvidenceDependencies,
  sampleDatabaseReleaseClock,
  supersedeGoalVersion,
  validateGoalContract,
  type DependencyRef,
  type EvidenceRef,
  type GoalConfirmationState,
  type GoalContractInput,
  type GoalDependencyRef,
  type GoalLifecycleStatus,
  type GoalParticipantResponsibility,
  type GoalReviewState,
  type GoalRow,
  type ProblemFormulationReviewState,
  type ProblemFormulationStatus,
} from '@xiaoshuyin/domain';
import {
  assertMinorProcessingAllowed,
  CURRENT_GUARDIAN_CONSENT_POLICY_VERSION,
  getComplianceProfileForCaseAuthorization,
  hasKnownAgeAuthority,
  getComplianceProfileForUpdate,
  getConsentRecordForGate,
  getCurrentNoticeHash,
  getCurrentNoticeVersion,
  lockGuardianConsentChainHead,
  type AgeBand,
} from '@xiaoshuyin/compliance';
import { withAuthorizedCaseRead } from '../auth/case-read-release.js';
import { assertIdentityContextMatches, setFamilyContext, withRlsTransaction } from '../db/tx.js';
import { decideFamilyAction, isKnownAuthorizationDenial, requireFamilyAction } from '../authz.js';
import {
  runIdempotentCommandInTransaction,
  lockIdempotentCommandInTransaction,
  type CommandOutcome,
} from '../idempotency.js';
import { toHttpError } from '../plugins/error-handler.js';
import { readDigitalUseSolutionStageBasis } from './digital-use-case-lifecycle.js';
import {
  GOAL_CURRENT_READ_PROOF_PROTOCOL,
  signGoalCurrentReadProof,
} from './goal-responsibility.js';
import {
  isUsableProblemFormulationExecutionBasis,
  lockCurrentProblemFormulationForRead,
  lockExactProblemFormulationForRead,
  readCurrentFormulationDisclosure,
  readExactFormulationDisclosure,
} from './problem-formulations.js';

export interface GoalServiceActor {
  accountId: string;
  personId: string;
}

export interface SaveGoalInput {
  actor: GoalServiceActor;
  familyId: string;
  caseId: string;
  expectedCaseVersion: number;
  idempotencyKey: string;
  contract: GoalContractInput;
  currentObservationSelection?:CurrentObservationSelection;
  markedSourceSession?: {authorization: string | undefined; secret: string};
}

export interface ConfirmGoalInput {
  actor: GoalServiceActor;
  familyId: string;
  caseId: string;
  expectedCaseVersion: number;
  idempotencyKey: string;
  goalId: string;
  goalVersion: number;
  markedSourceSession?:{authorization:string|undefined;secret:string};
}

export interface GoalCommandResult {
  status: number;
  body: unknown;
  etag: string | null;
}

function httpError(
  code: string,
  message?: string
): Error & { statusCode: number; code: string } {
  const mapped = toHttpError(code, message);
  return Object.assign(new Error(mapped.message), {
    statusCode: mapped.statusCode,
    code: mapped.code,
  });
}

function rethrowKnown(error: unknown): never {
  if (error instanceof GoalRuntimeError) {
    throw httpError(error.code, error.message);
  }
  const code =
    typeof error === 'object' && error !== null
      ? (error as { code?: unknown }).code
      : undefined;
  if (
    code === '23514' &&
    error instanceof Error &&
    (error.message === 'GOAL_RESPONSIBILITY_BASIS_CHANGED'||error.message.startsWith('GOAL_OBSERVATION_')||error.message==='GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID')
  ) {
    throw httpError('CASE_PHASE_CONFLICT', 'Goal basis changed');
  }
  if (typeof code === 'string') {
    const mapped = toHttpError(code);
    if (mapped.statusCode < 500) {
      throw httpError(code, (error as Error).message);
    }
  }
  throw error;
}

async function authorizeGoal(
  tx: pg.PoolClient,
  input: {
    actor: GoalServiceActor;
    familyId: string;
    caseId: string;
    action: 'CASE_SAVE_GOAL' | 'CASE_CONFIRM_GOAL';
  }
): Promise<void> {
  try {
    await requireFamilyAction(tx, {
      accountId: input.actor.accountId,
      personId: input.actor.personId,
      familyId: input.familyId,
      caseId: input.caseId,
      action: input.action,
      purpose: 'FAMILY_MANAGEMENT',
      resource: {
        type: 'CASE',
        familyId: input.familyId,
        caseId: input.caseId,
      },
    });
  } catch (error) {
    if (!isKnownAuthorizationDenial(error)) throw error;
    throw httpError('CASE_NOT_FOUND', 'Case not found');
  }
}

const CONSENT_REASONS = new Set([
  'GUARDIAN_CONSENT_REQUIRED',
  'GUARDIAN_CONSENT_REVOKED',
  'CONSENT_RECORD_MISMATCH',
  'CONSENT_VERSION_MISMATCH',
  'CONSENT_PURPOSE_MISMATCH',
  'CONSENT_EVIDENCE_INVALID',
  'CONSENT_NOT_CURRENT_CHAIN_HEAD',
  'CONSENT_SUBJECT_MISMATCH',
  'NOTICE_VERSION_MISMATCH',
  'POLICY_VERSION_MISMATCH',
  'CONSENT_SCOPE_NOT_COVERED',
]);

async function assertGoalCompliance(
  tx: pg.PoolClient,
  personIds: readonly string[],
  holdGuardianConsent = false,
  requireEffectiveProfile = false
): Promise<void> {
  for (const personId of [...new Set(personIds)].sort()) {
    const profileRow = await getComplianceProfileForUpdate(tx, personId);
    // Explicit first-baseline processing requires a current effective profile for
    // every actual subject. Already hold the same row lock as the original gate.
    if (requireEffectiveProfile &&
        !(await getComplianceProfileForCaseAuthorization(tx,personId))?.is_effective)
      throw httpError('COMPLIANCE_BLOCKED');
    const profile = profileRow
      ? {
          ageBand: profileRow.age_band as AgeBand,
          minorMode: profileRow.minor_mode as boolean,
          guardianPersonId: profileRow.guardian_person_id as string | null,
          guardianConsentRecordId:
            profileRow.guardian_consent_record_id as string | null,
          guardianConsentVersion:
            profileRow.guardian_consent_version as number | null,
          verifiedSource: profileRow.verified_source as string,
        }
      : null;

    if (holdGuardianConsent && profile?.guardianConsentRecordId) {
      const chain = await lockGuardianConsentChainHead(tx, profile.guardianConsentRecordId);
      if (!chain || chain.target.id !== chain.head.id) throw httpError('CONSENT_BLOCKED');
    }
    const consentRow =
      profile?.guardianConsentRecordId
        ? await getConsentRecordForGate(tx, profile.guardianConsentRecordId)
        : null;
    const consent = consentRow
      ? {
          id: consentRow.id as string,
          version: consentRow.version as number,
          decision: consentRow.decision as 'GRANTED' | 'REVOKED',
          boundPersonId: consentRow.bound_person_id as string | null,
          noticeHash: consentRow.notice_hash as string,
          noticeVersion: (consentRow.notice_version ?? null) as string | null,
          policyVersion: (consentRow.policy_version ?? null) as string | null,
          guardianPersonId: consentRow.guardian_person_id as string,
          purpose: consentRow.purpose as string,
          isChainHead: consentRow.is_chain_head === true,
          evidenceValid: consentRow.evidence_valid === true,
        }
      : null;

    const result = assertMinorProcessingAllowed(personId, 'CASE', {
      getProfile: () => profile,
      getConsentRecord: (id: string) =>
        consent && id.toLowerCase() === consent.id.toLowerCase()
          ? consent
          : null,
      getCurrentNoticeHash,
      getCurrentNoticeVersion,
      getCurrentPolicyVersion: () => CURRENT_GUARDIAN_CONSENT_POLICY_VERSION,
    });

    if (result.decision === 'BLOCK') {
      const code = CONSENT_REASONS.has(result.reason)
        ? 'CONSENT_BLOCKED'
        : 'COMPLIANCE_BLOCKED';
      throw httpError(code, result.reason);
    }
  }
}

async function resolveGoalProcessingPersonIds(
  tx: pg.PoolClient,
  input: {
    actorPersonId: string;
    caseId: string;
    caseCreatorPersonId: string;
  }
): Promise<string[]> {
  const activeParticipants =
    await resolveActiveCaseParticipantPersonIds(tx, input.caseId);
  const targetPersonId =
    await readDigitalUseAssessmentTarget(tx, input.caseId);
  return [
    input.actorPersonId,
    input.caseCreatorPersonId,
    ...activeParticipants,
    ...(targetPersonId ? [targetPersonId] : []),
  ];
}

async function assertGoalDependencyConsents(
  tx: pg.PoolClient,
  refs: GoalContractInput['dependencyRefs']
): Promise<void> {
  for (const ref of refs) {
    if (ref.type !== 'CONSENT') continue;
    const chain = await lockGuardianConsentChainHead(tx, ref.id);
    const consent =
      chain && chain.target.id === chain.head.id
        ? await getConsentRecordForGate(tx, ref.id)
        : null;
    if (
      !consent ||
      consent.decision !== 'GRANTED' ||
      (ref.version !== undefined && consent.version !== ref.version)
    ) {
      throw httpError(
        'CONSENT_BLOCKED',
        'Goal Consent dependency is no longer current'
      );
    }
  }
}

async function lockGoalBasis(
  tx: pg.PoolClient,
  input: {
    familyId: string;
    caseId: string;
    expectedCaseVersion: number;
  }
) {
  const familyLocked = await lockFamilyForPrimaryDecision(tx, input.familyId);
  if (!familyLocked) throw httpError('CASE_NOT_FOUND', 'Case not found');

  const caseRow = await lockCaseForProblemFormulation(tx, input.caseId);
  if (!caseRow) throw httpError('CASE_NOT_FOUND', 'Case not found');
  assertCaseGuards(caseRow, input.expectedCaseVersion, 'GOALS');

  const formulation = await lockCurrentProblemFormulation(tx, input.caseId);
  if (!formulation) {
    throw httpError(
      'CASE_PHASE_CONFLICT',
      'Current confirmed Problem Formulation required'
    );
  }

  return { caseRow, formulation };
}

async function assertCurrentFormulationExecutionBasis(
  tx: pg.PoolClient,
  formulation: NonNullable<Awaited<ReturnType<typeof lockCurrentProblemFormulation>>>
): Promise<void> {
  if (!await isUsableProblemFormulationExecutionBasis(tx, formulation)) {
    throw httpError('CASE_PHASE_CONFLICT', 'Current confirmed Problem Formulation required');
  }
}

function assertExactFormulation(
  formulation: {
    id: string;
    version: number;
    dependency_refs: DependencyRef[];
  },
  contract: GoalContractInput
): void {
  if (
    formulation.id.toLowerCase() !==
      contract.problemFormulationId.toLowerCase() ||
    formulation.version !== contract.problemFormulationVersion
  ) {
    throw httpError(
      'CASE_PHASE_CONFLICT',
      'Goal is bound to a stale Problem Formulation'
    );
  }

  assertGoalDependenciesCoverProblemFormulation(
    formulation.dependency_refs,
    contract.dependencyRefs
  );
}

interface PartitionedGoalEvidence {
  ownResponsibilities: GoalContractInput['participantResponsibilities'];
  nonProtectedDependencyRefs: GoalContractInput['dependencyRefs'];
  nonProtectedEvidenceRefs: ReturnType<typeof canonicalEvidenceRefs>;
}

function partitionGoalEvidenceDependencies(input: {
  actorPersonId: string;
  contract: GoalContractInput;
  formulationDependencies: readonly DependencyRef[];
}): PartitionedGoalEvidence {
  const { contract } = input;
  const actorPersonId = input.actorPersonId.toLowerCase();
  const ownResponsibilities = contract.participantResponsibilities.filter(
    (responsibility) => responsibility.personId.toLowerCase() === actorPersonId
  );

  const assertionDependencyIds = (dependencies: readonly DependencyRef[]) =>
    new Set(
      dependencies.flatMap((dependency) =>
        dependency.type === 'EVIDENCE' && dependency.evidence.type === 'ASSERTION'
          ? [dependency.evidence.id.toLowerCase()]
          : []
      )
    );
  const goalAssertions = assertionDependencyIds(contract.dependencyRefs);
  const formulationAssertions = assertionDependencyIds(input.formulationDependencies);
  const protectedCandidates = new Set<string>();
  for (const responsibility of contract.participantResponsibilities) {
    if (responsibility.personId.toLowerCase() === actorPersonId) continue;
    for (const ref of responsibility.evidenceRefs) {
      const id = ref.id.toLowerCase();
      if (ref.type !== 'ASSERTION' || !goalAssertions.has(id) || formulationAssertions.has(id)) {
        throw httpError('VALIDATION_ERROR', 'Participant responsibility requires an exact Goal assertion dependency');
      }
      protectedCandidates.add(id);
    }
  }

  // Marked sources remain inaccessible to the generic Evidence readers below.
  const nonProtectedDependencyRefs = contract.dependencyRefs.filter(
    (dependency) =>
      dependency.type !== 'EVIDENCE' ||
      dependency.evidence.type !== 'ASSERTION' ||
      !protectedCandidates.has(dependency.evidence.id.toLowerCase())
  );
  const nonProtectedEvidenceRefs = canonicalEvidenceRefs([
    ...contract.baselineRefs,
    ...nonProtectedDependencyRefs.flatMap((dep) => (dep.type === 'EVIDENCE' ? [dep.evidence] : [])),
  ]);

  return {
    ownResponsibilities,
    nonProtectedDependencyRefs,
    nonProtectedEvidenceRefs,
  };
}

async function assertGoalEvidenceTimeValidity(
  tx: pg.PoolClient,
  input: {
    caseId: string;
    nonProtectedDependencyRefs: GoalContractInput['dependencyRefs'];
    nonProtectedEvidenceRefs: ReturnType<typeof canonicalEvidenceRefs>;
    asOf?: Date;
  }
): Promise<Date | null> {
  const { caseId, nonProtectedDependencyRefs, nonProtectedEvidenceRefs, asOf } = input;
  await revalidateStoredEvidenceDependencies(tx, caseId, nonProtectedDependencyRefs, asOf);

  const resolved = await resolveEvidenceRefs(tx, caseId, nonProtectedEvidenceRefs, asOf);
  if (resolved.missing.length > 0) {
    throw httpError(
      'VALIDATION_ERROR',
      'Goal Evidence reference is missing or cross-Case'
    );
  }
  let earliestExpiry: Date | null = null;
  for (const member of resolved.members.values()) {
    if (!member.usable) {
      throw httpError('CASE_PHASE_CONFLICT', 'Goal Evidence is stale');
    }
    if (member.validUntil !== null) {
      if (earliestExpiry === null || member.validUntil.getTime() < earliestExpiry.getTime()) {
        earliestExpiry = member.validUntil;
      }
    }
  }
  return earliestExpiry;
}

async function assertGoalEvidence(
  tx: pg.PoolClient,
  input: {
    caseId: string;
    actorPersonId: string;
    contract: GoalContractInput;
    formulationDependencies: readonly DependencyRef[];
    asOf?: Date;
  }
): Promise<Date | null> {
  const partitioned = partitionGoalEvidenceDependencies({
    actorPersonId: input.actorPersonId,
    contract: input.contract,
    formulationDependencies: input.formulationDependencies,
  });
  await assertGoalResponsibilityEvidence(tx, input.caseId, partitioned.ownResponsibilities);
  return assertGoalEvidenceTimeValidity(tx, {
    caseId: input.caseId,
    nonProtectedDependencyRefs: partitioned.nonProtectedDependencyRefs,
    nonProtectedEvidenceRefs: partitioned.nonProtectedEvidenceRefs,
    ...(input.asOf !== undefined ? { asOf: input.asOf } : {}),
  });
}

async function assertGoalPackageDependencies(
  tx: pg.PoolClient,
  caseId: string,
  dependencyRefs: readonly GoalDependencyRef[]
): Promise<void> {
  const packageDeps = dependencyRefs.filter(
    (dep): dep is Extract<GoalDependencyRef, { type: 'PACKAGE' }> =>
      dep.type === 'PACKAGE'
  );
  if (packageDeps.length === 0) return;

  const binding = await getScenePackageBinding(tx, caseId);
  for (const dep of packageDeps) {
    if (dep.key !== 'DIGITAL_USE') {
      throw httpError(
        'CASE_PHASE_CONFLICT',
        `Unsupported package dependency key: ${dep.key}`
      );
    }
    if (binding === null || binding !== dep.version) {
      throw httpError(
        'CASE_PHASE_CONFLICT',
        `Package dependency version ${dep.version} does not match active Case binding ${binding ?? 'none'}`
      );
    }
  }
}

async function lockGoalConfirmStaticBasis(
  tx: pg.PoolClient,
  input: {
    caseId: string;
    actorPersonId: string;
    goal: GoalRow;
    formulation: {
      id: string;
      version: number;
      dependency_refs: DependencyRef[];
    };
  }
): Promise<PartitionedGoalEvidence> {
  if (
    input.goal.lifecycle_status !== 'ACTIVE' ||
    input.goal.confirmation_state !== 'UNCONFIRMED' ||
    input.goal.review_state !== 'CURRENT'
  ) {
    throw httpError('CASE_PHASE_CONFLICT', 'Goal version is stale');
  }

  const contract = goalContractFromRow(input.goal);
  validateGoalContract(contract);
  assertExactFormulation(input.formulation, contract);
  const partitioned = partitionGoalEvidenceDependencies({
    actorPersonId: input.actorPersonId,
    contract,
    formulationDependencies: input.formulation.dependency_refs,
  });
  await assertGoalResponsibilityEvidence(tx, input.caseId, partitioned.ownResponsibilities);
  await assertGoalDependencyConsents(tx, contract.dependencyRefs);
  await assertGoalPackageDependencies(tx, input.caseId, contract.dependencyRefs);
  return partitioned;
}

async function assertStoredGoalCurrent(
  tx: pg.PoolClient,
  input: {
    caseId: string;
    actorPersonId: string;
    goal: GoalRow;
    formulation: {
      id: string;
      version: number;
      dependency_refs: DependencyRef[];
    };
    asOf?: Date;
  }
): Promise<{ contract: GoalContractInput; earliestExpiry: Date | null }> {
  if (
    input.goal.lifecycle_status !== 'ACTIVE' ||
    input.goal.confirmation_state !== 'UNCONFIRMED'
  ) {
    throw httpError('CASE_PHASE_CONFLICT', 'Goal version is stale');
  }

  const contract = goalContractFromRow(input.goal);
  validateGoalContract(contract);
  assertExactFormulation(input.formulation, contract);
  const earliestExpiry = await assertGoalEvidence(tx, {
    caseId: input.caseId,
    actorPersonId: input.actorPersonId,
    contract,
    formulationDependencies: input.formulation.dependency_refs,
    ...(input.asOf !== undefined ? { asOf: input.asOf } : {}),
  });
  await assertGoalDependencyConsents(tx, contract.dependencyRefs);
  await assertGoalPackageDependencies(tx, input.caseId, contract.dependencyRefs);

  if (input.goal.review_state !== 'CURRENT') {
    throw httpError('CASE_PHASE_CONFLICT', 'Goal version is stale');
  }

  return { contract, earliestExpiry };
}

async function assertA2010Completed(
  tx: pg.PoolClient,
  caseId: string
): Promise<void> {
  const binding = await getScenePackageBinding(tx, caseId);
  const a2010 = await getSceneNodeState(tx, caseId, 'A2010', true);
  if (
    binding === null ||
    a2010 === null ||
    a2010.scene_package_version !== binding ||
    a2010.status !== 'COMPLETED'
  ) {
    throw httpError(
      'CASE_PHASE_CONFLICT',
      'A2010 solution-stage prerequisite is incomplete'
    );
  }
  const basis = await readDigitalUseSolutionStageBasis(tx, caseId, binding, a2010);
  if (basis.status !== 'READY') {
    throw httpError('CASE_PHASE_CONFLICT', 'Review the Digital Use timeline and regenerate the solution summary before confirming this Goal');
  }
}

function commandResult(outcome: CommandOutcome): GoalCommandResult {
  if (outcome.action === 'MISMATCH') {
    throw httpError(
      'IDEMPOTENCY_PAYLOAD_MISMATCH',
      'Idempotency payload mismatch'
    );
  }
  const body = outcome.body as { caseVersion?: unknown };
  const etag =
    typeof body?.caseVersion === 'number'
      ? caseVersionEtag(body.caseVersion)
      : null;
  return { status: outcome.status, body: outcome.body, etag };
}

/** Same currently executable and actually disclosable F used by the original Goal
 * surface. This read by itself is never permission to disclose message content. */
export async function firstGoalBaselineBasis(tx: pg.PoolClient, actor: GoalServiceActor, kase: CaseRow,
  formulation: Awaited<ReturnType<typeof lockCurrentProblemFormulation>>, asOf: Date,
  allowExisting = false) {
  if (kase.status!=='OPEN' || !kase.is_primary || kase.phase!=='GOALS' || !formulation ||
      !isProblemFormulationAuthoritativeExecutionBasis(formulation)) return null;
  if (!await isFamilyGoalActionAllowed(tx,{...actor,familyId:kase.family_id,caseId:kase.id,action:'CASE_SAVE_GOAL'})) return null;
  if (!allowExisting && await lockActiveGoal(tx,kase.id)) return null;
  const view = await readCurrentFormulationDisclosure(tx, {caseId:kase.id,row:formulation,releaseAt:asOf});
  if (view.state !== 'AVAILABLE' || !view.executionBasisUsable) return null;
  try {
    const refs = canonicalEvidenceRefs([...formulation.evidence_refs, ...formulation.dependency_refs.flatMap(
      d => d.type === 'EVIDENCE' ? [d.evidence] : [])]);
    const resolved = await resolveEvidenceRefs(tx, kase.id, refs, asOf);
    if (resolved.missing.length || [...resolved.members.values()].some(m => !m.usable)) return null;
    const subjects = await resolveGoalProcessingPersonIds(tx, {
      actorPersonId:actor.personId, caseId:kase.id, caseCreatorPersonId:kase.created_by_person_id,
    });
    await assertGoalPackageDependencies(tx,kase.id,formulation.dependency_refs.filter(d=>d.type==='PACKAGE'));
    await assertGoalCompliance(tx, [...subjects, ...[...resolved.members.values()].flatMap(m => m.personIds)], true, true);
    const profile = await getComplianceProfileForCaseAuthorization(tx,actor.personId);
    if (!profile?.is_effective || profile.age_band!=='ADULT' || profile.minor_mode ||
        !hasKnownAgeAuthority({ageBand:profile.age_band,verifiedSource:profile.verified_source})) return null;
    await assertGoalDependencyConsents(tx,formulation.dependency_refs.filter(d=>d.type==='CONSENT'));
    return view;
  } catch(error) {
    if (!isExpectedBusinessRejection(error)) throw error;
    return null;
  }
}

export interface CurrentGoalObservationBasisInput {
  actor: GoalServiceActor; familyId:string; caseId:string; expectedCaseVersion:number;
  formulationId:string; formulationVersion:number; goalId:string; goalVersion:number;
}
export async function lockCurrentGoalObservationBasis(tx:pg.PoolClient,input:CurrentGoalObservationBasisInput) {
  await authorizeGoal(tx,{...input,action:'CASE_SAVE_GOAL'});
  await requireFamilyAction(tx,{...input.actor,familyId:input.familyId,caseId:input.caseId,action:'CASE_READ',purpose:'FAMILY_MANAGEMENT',
    resource:{type:'CASE',familyId:input.familyId,caseId:input.caseId}});
  const {caseRow,formulation}=await lockGoalBasis(tx,input);
  const active=await lockActiveGoal(tx,input.caseId);
  if(!active || active.goal_id!==input.goalId.toLowerCase() || active.version!==input.goalVersion ||
      active.saved_by_person_id!==input.actor.personId || active.lifecycle_status!=='ACTIVE' ||
      active.review_state!=='CURRENT' || active.confirmation_state!=='UNCONFIRMED' ||
      formulation.id!==input.formulationId.toLowerCase() || formulation.version!==input.formulationVersion ||
      active.problem_formulation_id!==formulation.id || active.problem_formulation_version!==formulation.version)
    throw httpError('CASE_PHASE_CONFLICT','Current observation unavailable');
  await assertCurrentFormulationExecutionBasis(tx,formulation);
  const clock=await sampleDatabaseReleaseClock(tx);
  const basis=await firstGoalBaselineBasis(tx,input.actor,caseRow,formulation,clock.releaseAt,true);
  if(!basis) throw httpError('CASE_PHASE_CONFLICT','Current observation unavailable');
  const contract=goalContractFromRow(active);
  assertExactFormulation(formulation,contract);
  const expiry=await assertGoalEvidence(tx,{caseId:input.caseId,actorPersonId:input.actor.personId,contract,formulationDependencies:formulation.dependency_refs});
  await assertGoalDependencyConsents(tx,contract.dependencyRefs);
  await assertGoalPackageDependencies(tx,input.caseId,contract.dependencyRefs);
  const end=Math.min(expiry?.getTime()??Infinity,basis.earliestEvidenceExpiry?.getTime()??Infinity);
  return {earliestExpiry:Number.isFinite(end)?new Date(end):null};
}
type CaptureSelection={action:'RECORD_IF_NONE'}|{action:'REPLACE_PENDING';expectedSelectionToken:string};
function rethrowObservation(error:unknown):never {
  if(error instanceof Error && (error as {code?:string}).code==='23514' && error.message.startsWith('GOAL_OBSERVATION_'))
    throw httpError('CASE_PHASE_CONFLICT','Current observation unavailable');
  throw error;
}
export async function prepareCurrentGoalObservation(tx:pg.PoolClient,input:CurrentGoalObservationBasisInput & {selection:CaptureSelection;content:string}) {
  const basis=await lockCurrentGoalObservationBasis(tx,input);
  try {
    const {rows}=await tx.query<{ticket:string}>('SELECT app.prepare_current_goal_observation($1,$2,$3,$4,$5,$6,$7,$8,$9) AS ticket',
      [input.caseId,input.expectedCaseVersion,input.formulationId,input.formulationVersion,input.goalId,input.goalVersion,input.selection.action,
        input.selection.action==='REPLACE_PENDING'?input.selection.expectedSelectionToken:null,input.content]);
    if(!rows[0]?.ticket) throw new Error('Missing current observation ticket');
    return {...basis,ticket:rows[0].ticket};
  } catch(error){return rethrowObservation(error);}
}
export async function bindCurrentGoalObservation(tx:pg.PoolClient,input:{ticket:string;messageId:string;recordedAt:Date}):Promise<void> {
  try {await tx.query('SELECT app.bind_current_goal_observation($1,$2,$3)',[input.ticket,input.messageId,input.recordedAt]);}
  catch(error){return rethrowObservation(error);}
}
export async function currentGoalObservationPointer(tx:pg.PoolClient,input:{caseId:string;goalId:string;goalVersion:number;kind:'PENDING'|'ADOPTED'}) {
  const {rows}=await tx.query<{source_id:string;recorded_at:Date;selection_token:string|null;adopted_goal_version:number|null}>(
    'SELECT * FROM app.current_goal_observation($1,$2,$3,$4)',[input.caseId,input.goalId,input.goalVersion,input.kind]);
  return rows.length===1?rows[0]!:null;
}

async function assertExplicitGoalSources(tx: pg.PoolClient,input:SaveGoalInput,kase:CaseRow,
    formulation: NonNullable<Awaited<ReturnType<typeof lockCurrentProblemFormulation>>>,active:GoalRow|null) {
  let bound=false;
  for(const ref of canonicalEvidenceRefs(input.contract.baselineRefs)) {
    if(ref.type!=='DIALOGUE_MESSAGE') continue;
    const binding=await firstGoalBinding(tx,kase.id,formulation.id,formulation.version,ref.id);
    if(binding.disposition==='ORDINARY') continue;
    if(binding.disposition!=='BOUND' || binding.source_id!==ref.id.toLowerCase() ||
       (active && !(active.saved_by_person_id===input.actor.personId &&
         active.baseline_refs.some(r=>r.type==='DIALOGUE_MESSAGE' && r.id.toLowerCase()===ref.id.toLowerCase()))))
      throw httpError('CASE_PHASE_CONFLICT','Explicit original baseline is unavailable');
    bound=true;
  }
  if (!bound) return null;
  const auth=input.markedSourceSession;
  const session=auth?.authorization?.startsWith('Bearer ') ?
    verifyToken(auth.authorization.slice(7),auth.secret,-1):null;
  if (!session || session.accountId!==input.actor.accountId) throw httpError('UNAUTHENTICATED');
  await tx.query("SELECT app.set_identity_context($1,'SELF_IDENTITY')",[input.actor.accountId]);
  await assertIdentityContextMatches(tx,{...input.actor,purpose:'SELF_IDENTITY'});
  const account=await getAccountById(tx,input.actor.accountId,'FOR SHARE');
  const person=await lockPersonForRead(tx,input.actor.personId);
  if(!account || !person || person.account_id!==account.id ||
    !hasAuthenticatedSessionAuthority({status:account.status,sessionEpoch:account.session_epoch},session.epoch))
    throw httpError('UNAUTHENTICATED');
  await setFamilyContext(tx,input.familyId,input.actor.personId,'FAMILY_MANAGEMENT');
  if(!await lockFamilyMemberForRead(tx,input.familyId,input.actor.personId) ||
     await requireCurrentFamily(tx,input.actor.personId)!==input.familyId) throw httpError('CASE_NOT_FOUND');
  await requireFamilyAction(tx,{...input.actor,familyId:input.familyId,caseId:kase.id,action:'CASE_READ',purpose:'FAMILY_MANAGEMENT',
    resource:{type:'CASE',familyId:input.familyId,caseId:kase.id}});
  const {releaseAt}=await sampleDatabaseReleaseClock(tx);
  const basis=await firstGoalBaselineBasis(tx,input.actor,kase,formulation,releaseAt,active!==null);
  if(!basis) throw httpError('CASE_PHASE_CONFLICT','Explicit original baseline is unavailable');
  return Math.min(session.exp*1000,basis.earliestEvidenceExpiry?.getTime()??Infinity);
}

async function verifyGoalWriteSession(tx:pg.PoolClient,input:{actor:GoalServiceActor;familyId:string;markedSourceSession?:{authorization:string|undefined;secret:string}}) {
  const auth=input.markedSourceSession;
  const session=auth?.authorization?.startsWith('Bearer ')?verifyToken(auth.authorization.slice(7),auth.secret,-1):null;
  if(!session||session.accountId!==input.actor.accountId) throw httpError('UNAUTHENTICATED');
  await tx.query("SELECT app.set_identity_context($1,'SELF_IDENTITY')",[input.actor.accountId]);
  await assertIdentityContextMatches(tx,{...input.actor,purpose:'SELF_IDENTITY'});
  const account=await getAccountById(tx,input.actor.accountId,'FOR SHARE');
  const person=await lockPersonForRead(tx,input.actor.personId);
  if(!account||!person||person.account_id!==account.id||!hasAuthenticatedSessionAuthority({status:account.status,sessionEpoch:account.session_epoch},session.epoch))
    throw httpError('UNAUTHENTICATED');
  await setFamilyContext(tx,input.familyId,input.actor.personId,'FAMILY_MANAGEMENT');
  if(!await lockFamilyMemberForRead(tx,input.familyId,input.actor.personId)||await requireCurrentFamily(tx,input.actor.personId)!==input.familyId) throw httpError('CASE_NOT_FOUND');
  return session.exp*1000;
}
async function prepareObservationSave(tx:pg.PoolClient,input:SaveGoalInput,active:GoalRow|null) {
  const c=input.contract.clarification;
  const selection=input.currentObservationSelection;
  if(c?.statementVersion!=='PERSONAL_GOAL_V3') {
    if(selection) throw httpError('VALIDATION_ERROR','Observation selection requires the V3 contract');
    return null;
  }
  if(selection&&(!active||active.goal_id!==selection.goalId.toLowerCase()||active.version!==selection.goalVersion)) throw httpError('CASE_PHASE_CONFLICT','Observation selection changed');
  const source=c.realityChange?.baseline?.ref?.id??null;
  let action:string|null=selection?.action??null;
  if(c.adoption==='ADOPTED'&&!action){
    if(active?.clarification?.statementVersion==='PERSONAL_GOAL_V3'&&active.clarification.adoption==='ADOPTED'&&hashPayload(active.clarification)===hashPayload(c)) return null;
    action='FIRST_ADOPT';
  }
  if(!action) return null;
  const {rows}=await tx.query<{ticket:string}>('SELECT app.prepare_goal_observation_save($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10) AS ticket',[
    input.caseId,input.expectedCaseVersion,input.contract.problemFormulationId,input.contract.problemFormulationVersion,active?.goal_id??null,active?.version??null,
    action,selection?.expectedSelectionToken??null,JSON.stringify(c),source]);
  if(!rows[0]?.ticket) throw new Error('Missing observation SAVE ticket');
  return rows[0].ticket;
}
export async function saveGoal(
  pool: pg.Pool,
  input: SaveGoalInput
): Promise<GoalCommandResult> {
  try {
    validateGoalContract(input.contract,'DRAFT_SAVE');

    return await withRlsTransaction(
      pool,
      {
        familyId: input.familyId,
        accountId: input.actor.accountId,
        personId: input.actor.personId,
        purpose: 'FAMILY_MANAGEMENT',
      },
      async (tx) => {
        await authorizeGoal(tx, {
          actor: input.actor,
          familyId: input.familyId,
          caseId: input.caseId,
          action: 'CASE_SAVE_GOAL',
        });

        const requestHash = hashPayload({
          familyId: input.familyId,
          caseId: input.caseId,
          expectedCaseVersion: input.expectedCaseVersion,
          operation: 'SAVE',
          contract: normalizedGoalContract(input.contract),
          ...(input.currentObservationSelection?{currentObservationSelection:input.currentObservationSelection}:{}),
        });

        const isV3=input.contract.clarification?.statementVersion==='PERSONAL_GOAL_V3';
        let observationReleaseEnd=Infinity;
        if(isV3){
          await lockIdempotentCommandInTransaction(tx,{accountId:input.actor.accountId,commandType:'GOAL_SAVE',idempotencyKey:input.idempotencyKey});
          observationReleaseEnd=await verifyGoalWriteSession(tx,input);
        }
        const outcome = await runIdempotentCommandInTransaction(
          tx,
          {
            accountId: input.actor.accountId,
            personId: input.actor.personId,
            purpose: 'FAMILY_MANAGEMENT',
            commandType: 'GOAL_SAVE',
            idempotencyKey: input.idempotencyKey,
            requestHash,
          },
          async () => {
            const { caseRow, formulation } = await lockGoalBasis(tx, input);
            const active = await lockActiveGoal(tx, input.caseId);
            await assertCurrentFormulationExecutionBasis(tx, formulation);
            assertExactFormulation(formulation, input.contract);
            const evidenceExpiry=await assertGoalEvidence(tx, {
              caseId: input.caseId,
              actorPersonId: input.actor.personId,
              contract: input.contract,
              formulationDependencies: formulation.dependency_refs,
            });
            await assertGoalDependencyConsents(
              tx,
              input.contract.dependencyRefs
            );
            await assertGoalPackageDependencies(
              tx,
              input.caseId,
              input.contract.dependencyRefs
            );

            await assertGoalCompliance(
              tx,
              await resolveGoalProcessingPersonIds(tx, {
                actorPersonId: input.actor.personId,
                caseId: input.caseId,
                caseCreatorPersonId: caseRow.created_by_person_id,
              })
            );

            if (active?.confirmation_state === 'CONFIRMED') {
              throw httpError(
                'CASE_PHASE_CONFLICT',
                'Confirmed Goal cannot be replaced'
              );
            }

            const baselineExpiry = await assertExplicitGoalSources(tx,input,caseRow,formulation,active);
            if(isV3&&input.contract.clarification?.adoption==='ADOPTED'&&!goalClarificationReady(input.contract.clarification,input.contract.protectiveConditions,
              (await getScenePackageBinding(tx,input.caseId))!==null,input.contract.targetDescription,input.contract))
              throw httpError('CASE_PHASE_CONFLICT','Goal observation is incomplete');
            const observationTicket=await prepareObservationSave(tx,input,active);
            const nextVersion = active ? active.version + 1 : 1;
            if (nextVersion > 2147483647) {
              throw httpError(
                'CASE_PHASE_CONFLICT',
                'Goal version exhausted'
              );
            }

            if (active) {
              await supersedeGoalVersion(tx, {
                goalId: active.goal_id,
                goalVersion: active.version,
              });
            }

            const goal = await insertGoalVersion(tx, {
              goalId: active?.goal_id ?? null,
              familyId: input.familyId,
              caseId: input.caseId,
              version: nextVersion,
              supersedesVersion: active?.version ?? null,
              savedByPersonId: input.actor.personId,
              contract: input.contract,
            });

            const updatedCase = await bumpCaseVersionWithoutPhaseChange(tx, {
              caseId: input.caseId,
              expectedVersion: input.expectedCaseVersion,
            });

            await insertGoalAudit(tx, {
              familyId: input.familyId,
              actorAccountId: input.actor.accountId,
              eventType: 'GOAL_SAVED',
              goalId: goal.goal_id,
              metadata: {
                goalVersion: goal.version,
                caseId: input.caseId,
                caseVersion: updatedCase.version,
                problemFormulationId: goal.problem_formulation_id,
                problemFormulationVersion:
                  goal.problem_formulation_version,
              },
            });

            if(observationTicket) await tx.query('SELECT app.finish_goal_observation_save($1,$2,$3)',[observationTicket,goal.goal_id,goal.version]);
            else if(isV3&&goal.clarification?.adoption==='ADOPTED'&&
              !await currentGoalObservationPointer(tx,{caseId:input.caseId,goalId:goal.goal_id,goalVersion:goal.version,kind:'ADOPTED'}))
              throw httpError('CASE_PHASE_CONFLICT','A new Goal version requires actual adoption');
            if(isV3) observationReleaseEnd=Math.min(observationReleaseEnd,evidenceExpiry?.getTime()??Infinity,baselineExpiry??Infinity);
            if (baselineExpiry!==null && (await sampleDatabaseReleaseClock(tx)).releaseAt.getTime()>=baselineExpiry)
              throw httpError('CASE_PHASE_CONFLICT','Explicit original baseline expired');
            return {
              status: 201,
              body: {
                operation: 'SAVE',
                goalId: goal.goal_id,
                goalVersion: goal.version,
                caseVersion: updatedCase.version,
                phase: 'GOALS',
                confirmationState: 'UNCONFIRMED',
              },
            };
          }
        );

        if(isV3&&(await sampleDatabaseReleaseClock(tx)).releaseAt.getTime()>=observationReleaseEnd)
          throw httpError('CASE_PHASE_CONFLICT','Goal observation expired');
        return commandResult(outcome);
      }
    );
  } catch (error) {
    return rethrowKnown(error);
  }
}

export async function confirmGoal(
  pool: pg.Pool,
  input: ConfirmGoalInput
): Promise<GoalCommandResult> {
  try {
    return await withRlsTransaction(
      pool,
      {
        familyId: input.familyId,
        accountId: input.actor.accountId,
        personId: input.actor.personId,
        purpose: 'FAMILY_MANAGEMENT',
      },
      async (tx) => {
        await authorizeGoal(tx, {
          actor: input.actor,
          familyId: input.familyId,
          caseId: input.caseId,
          action: 'CASE_CONFIRM_GOAL',
        });

        const requestHash = hashPayload({
          familyId: input.familyId,
          caseId: input.caseId,
          expectedCaseVersion: input.expectedCaseVersion,
          operation: 'CONFIRM',
          goalId: input.goalId.toLowerCase(),
          goalVersion: input.goalVersion,
        });

        let observationReleaseEnd=Infinity;
        if(input.markedSourceSession){
          await lockIdempotentCommandInTransaction(tx,{accountId:input.actor.accountId,commandType:'GOAL_CONFIRM',idempotencyKey:input.idempotencyKey});
          observationReleaseEnd=await verifyGoalWriteSession(tx,input);
        }
        const outcome = await runIdempotentCommandInTransaction(
          tx,
          {
            accountId: input.actor.accountId,
            personId: input.actor.personId,
            purpose: 'FAMILY_MANAGEMENT',
            commandType: 'GOAL_CONFIRM',
            idempotencyKey: input.idempotencyKey,
            requestHash,
          },
          async () => {
            const { caseRow, formulation } = await lockGoalBasis(tx, input);
            const goal = await lockGoalVersion(tx, {
              caseId: input.caseId,
              goalId: input.goalId,
              goalVersion: input.goalVersion,
            });
            if (!goal) {
              throw httpError(
                'CASE_PHASE_CONFLICT',
                'Goal version does not exist for this Case'
              );
            }

            await assertCurrentFormulationExecutionBasis(tx, formulation);
            if (!goalClarificationReady(goal.clarification, goal.protective_conditions,(await getScenePackageBinding(tx,input.caseId))!==null,goal.target_description,{observationMethod:goal.observation_method,observationWindow:goal.observation_window,parentActions:goal.parent_actions,reviewPoint:goal.review_point})) throw httpError('CASE_PHASE_CONFLICT','Goal needs explicit clarification');
            const stored=await assertStoredGoalCurrent(tx, {
              caseId: input.caseId,
              actorPersonId: input.actor.personId,
              goal,
              formulation,
            });

            if(goal.clarification?.statementVersion==='PERSONAL_GOAL_V3'){
              if(!input.markedSourceSession) throw httpError('UNAUTHENTICATED');
              observationReleaseEnd=Math.min(observationReleaseEnd,stored.earliestExpiry?.getTime()??Infinity);
            }
            await assertGoalCompliance(
              tx,
              await resolveGoalProcessingPersonIds(tx, {
                actorPersonId: input.actor.personId,
                caseId: input.caseId,
                caseCreatorPersonId: caseRow.created_by_person_id,
              })
            );
            await assertA2010Completed(tx, input.caseId);
            if(goal.clarification?.statementVersion==='PERSONAL_GOAL_V3'&&
              !await currentGoalObservationPointer(tx,{caseId:input.caseId,goalId:goal.goal_id,goalVersion:goal.version,kind:'ADOPTED'}))
              throw httpError('CASE_PHASE_CONFLICT','Goal observation unavailable');

            const transition = await confirmGoalTransition(tx, {
              caseId: input.caseId,
              expectedCaseVersion: input.expectedCaseVersion,
              goalId: input.goalId,
              goalVersion: input.goalVersion,
              actorPersonId: input.actor.personId,
              fromPhase: 'GOALS',
              toPhase: 'PLANNING',
            });
            const updatedCase = { version: transition.caseVersion };
            const confirmed = transition.goal;

            return {
              status: 200,
              body: {
                operation: 'CONFIRM',
                goalId: confirmed.goal_id,
                goalVersion: confirmed.version,
                caseVersion: updatedCase.version,
                phase: 'PLANNING',
                confirmationState: 'CONFIRMED',
                confirmedBy: confirmed.confirmed_by_person_id,
                confirmedAt:
                  confirmed.confirmed_at?.toISOString() ?? null,
              },
            };
          }
        );

        if((await sampleDatabaseReleaseClock(tx)).releaseAt.getTime()>=observationReleaseEnd)
          throw httpError('CASE_PHASE_CONFLICT','Goal observation expired');
        return commandResult(outcome);
      }
    );
  } catch (error) {
    return rethrowKnown(error);
  }
}

export type CurrentFormulationReadSummary =
  | {
      state: 'AVAILABLE';
      formulationId: string;
      formulationVersion: number;
      status: ProblemFormulationStatus;
      reviewState: ProblemFormulationReviewState;
    }
  | { state: 'UNAVAILABLE' };

export type BoundFormulationReadSummary =
  | {
      state: 'AVAILABLE';
      formulationId: string;
      formulationVersion: number;
    }
  | { state: 'UNAVAILABLE' };

export interface GoalReadContent {
  clarification?:GoalClarification;
  targetDescription: string;
  observationMethod: string;
  observationWindow: string;
  protectiveConditions: string[];
  parentActions: string[];
  reviewPoint: string;
  baselineRefs:
    | { state: 'AVAILABLE'; value: EvidenceRef[] }
    | { state: 'MASKED' };
  dependencyRefs:
    | { state: 'AVAILABLE'; value: GoalDependencyRef[] }
    | { state: 'MASKED' };
  participantResponsibilities:
    | { state: 'AVAILABLE'; value: GoalParticipantResponsibility[] }
    | { state: 'MASKED' };
}

export type GoalConfirmationReadSummary =
  | {
      state: 'AVAILABLE';
      confirmedBy: string;
      confirmedAt: string;
    }
  | { state: 'UNAVAILABLE' };

export type GoalReadSummary =
  | { state: 'ABSENT' }
  | { state: 'MASKED' }
  | {
      state: 'PRESENT';
      goalId: string;
      goalVersion: number;
      lifecycleStatus: 'ACTIVE';
      confirmationState: GoalConfirmationState;
      reviewState: GoalReviewState;
      boundFormulation: BoundFormulationReadSummary;
      content:
        | { state: 'AVAILABLE'; value: GoalReadContent }
        | { state: 'MASKED' };
      confirmation: GoalConfirmationReadSummary;
    };

export type GoalSaveReadDecision =
  | {
      decision: 'ALLOWED';
      basis: {
        caseVersion: number;
        formulationId: string;
        formulationVersion: number;
      };
    }
  | { decision: 'BLOCKED' }
  | { decision: 'UNKNOWN' };

export type GoalConfirmReadDecision =
  | {
      decision: 'ALLOWED';
      basis: {
        caseVersion: number;
        goalId: string;
        goalVersion: number;
      };
    }
  | { decision: 'BLOCKED' }
  | { decision: 'UNKNOWN' };

type OriginalBaselineView = {state:'UNAVAILABLE'}|{state:'AVAILABLE';caseId:string;caseVersion:number;goalId:string;goalVersion:number;formulationId:string;formulationVersion:number;messageId:string;recordedAt:string;content:string};
type OwnObservationView={state:'UNAVAILABLE'}|({state:'AVAILABLE';kind:'PENDING'|'ADOPTED';proof:{kind:'DIRECT';selectionToken:string}|{kind:'RESPONSIBILITY_SUCCESSOR';adoptedGoalVersion:number}}&Omit<Extract<OriginalBaselineView,{state:'AVAILABLE'}>,'state'>);
export interface CurrentGoalReadView {
  ownCurrentObservation?:OwnObservationView;
  ownOriginalBaseline?:OriginalBaselineView;
  caseId: string;
  caseVersion: number;
  currentFormulation: CurrentFormulationReadSummary;
  goal: GoalReadSummary;
  save: GoalSaveReadDecision;
  confirm: GoalConfirmReadDecision;
}

export interface GetCurrentGoalViewInput {
  ownOriginalFor?:{goalId:string;goalVersion:number};
  ownObservationFor?:{goalId:string;goalVersion:number;kind:'PENDING'|'ADOPTED'};
  pool: pg.Pool;
  actor: { accountId: string | null | undefined; personId: string | null | undefined } | null | undefined;
  authorizationHeader: string | undefined;
  sessionSecret: string;
  caseId: string;
}

function isExpectedBusinessRejection(error: unknown): boolean {
  if (error instanceof GoalRuntimeError) return true;
  if (error instanceof ProblemFormulationError) return true;
  if (
    typeof error === 'object' &&
    error !== null &&
    'statusCode' in error &&
    typeof (error as { statusCode: unknown }).statusCode === 'number'
  ) {
    const status = (error as { statusCode: number }).statusCode;
    return status >= 400 && status < 500 && status !== 401;
  }
  return false;
}

function isProofInvalidError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === '42501'
  );
}

type GoalReadProofBridgeOutcome =
  | { kind: 'OK'; verified: boolean }
  | { kind: 'UNKNOWN' };

async function invokeGoalCurrentReadProofBridge(
  tx: pg.PoolClient,
  input: {
    command: 'PREFLIGHT_CURRENT_GOAL_READ_PROOF_LOCKS' | 'VERIFY_CURRENT_GOAL_READ_PROOF';
    actor: { accountId: string; personId: string };
    tokenPayload: { epoch: number; exp: number };
    familyId: string;
    caseRow: { id: string; version: number };
    goal: { goal_id: string; version: number };
    transactionId: string;
    clockAt: Date;
  }
): Promise<GoalReadProofBridgeOutcome> {
  const payload = JSON.stringify({
    protocol: GOAL_CURRENT_READ_PROOF_PROTOCOL,
    command: input.command,
    accountId: input.actor.accountId,
    personId: input.actor.personId,
    sessionEpoch: input.tokenPayload.epoch,
    sessionExp: input.tokenPayload.exp,
    familyId: input.familyId,
    caseId: input.caseRow.id,
    caseVersion: input.caseRow.version,
    goalId: input.goal.goal_id,
    goalVersion: input.goal.version,
    transactionId: input.transactionId,
    releaseAt: input.clockAt.toISOString(),
    issuedAt: input.clockAt.toISOString(),
    expiresAt: new Date(
      Math.min(input.clockAt.getTime() + 30_000, input.tokenPayload.exp * 1000)
    ).toISOString(),
  });
  const signed = signGoalCurrentReadProof(payload);
  if (!signed) {
    return { kind: 'UNKNOWN' };
  }

  // Run 077 inside a SAVEPOINT so a 42501 proof-rejection never leaves
  // the outer read transaction aborted (25P02) and silently rolled back on COMMIT.
  await tx.query('SAVEPOINT goal_current_read_proof');
  try {
    const { rows } = await tx.query<{ ok: boolean }>(
      'SELECT app.verify_goal_current_read_protected_proof($1::text, $2::text, $3::bytea) AS ok',
      [signed.keyId, payload, signed.mac]
    );
    await tx.query('RELEASE SAVEPOINT goal_current_read_proof');
    return { kind: 'OK', verified: rows[0]?.ok === true };
  } catch (err) {
    if (isProofInvalidError(err)) {
      await tx.query('ROLLBACK TO SAVEPOINT goal_current_read_proof');
      await tx.query('RELEASE SAVEPOINT goal_current_read_proof');
      if (
        input.clockAt.getTime() >= input.tokenPayload.exp * 1000 ||
        Date.now() >= input.tokenPayload.exp * 1000
      ) {
        throw httpError('UNAUTHENTICATED');
      }
      return { kind: 'UNKNOWN' };
    }
    throw err;
  }
}

async function isFamilyGoalActionAllowed(
  tx: pg.PoolClient,
  input: {
    accountId: string;
    personId: string;
    familyId: string;
    caseId: string;
    action: 'CASE_SAVE_GOAL' | 'CASE_CONFIRM_GOAL';
  }
): Promise<boolean> {
  const decision = await decideFamilyAction(tx, {
    accountId: input.accountId,
    personId: input.personId,
    familyId: input.familyId,
    caseId: input.caseId,
    action: input.action,
    purpose: 'FAMILY_MANAGEMENT',
    resource: { type: 'CASE', familyId: input.familyId, caseId: input.caseId },
  });
  return decision.decision === 'ALLOW';
}

async function isConsentDependencyDisclosable(
  tx: pg.PoolClient,
  refs: readonly GoalDependencyRef[]
): Promise<boolean> {
  for (const dep of refs) {
    if (dep.type !== 'CONSENT') continue;
    // consent_records RLS enforces app_family_id() isolation on this connection.
    const row = await getConsentRecordForGate(tx, dep.id);
    if (!row) {
      return false;
    }
  }
  return true;
}

async function buildGoalContentDisclosure(
  tx: pg.PoolClient,
  input: {
    caseId: string;
    actorPersonId: string;
    goal: GoalRow;
    boundFormulationDisclosable: boolean;
  }
): Promise<{ state: 'AVAILABLE'; value: GoalReadContent } | { state: 'MASKED' }> {
  const { goal, actorPersonId, caseId, boundFormulationDisclosable } = input;
  if (!boundFormulationDisclosable || goal.saved_by_person_id !== actorPersonId) {
    return { state: 'MASKED' };
  }

  const baselineCanonical = canonicalEvidenceRefs(goal.baseline_refs);
  const accessibleBaseline = await listFormulationAccessibleEvidenceRefs(
    tx,
    caseId,
    baselineCanonical
  );
  if (accessibleBaseline.length !== baselineCanonical.length) {
    return { state: 'MASKED' };
  }

  const hasProtectedResponsibility = goal.participant_responsibilities.some(
    (item) => item.personId.toLowerCase() !== actorPersonId.toLowerCase()
  );

  const depEvidenceCanonical = canonicalEvidenceRefs(
    goal.dependency_refs.flatMap((dep) => (dep.type === 'EVIDENCE' ? [dep.evidence] : []))
  );
  const accessibleDepEvidence =
    hasProtectedResponsibility || depEvidenceCanonical.length === 0
      ? []
      : await listFormulationAccessibleEvidenceRefs(tx, caseId, depEvidenceCanonical);

  const dependencyRefs: GoalReadContent['dependencyRefs'] =
    !hasProtectedResponsibility &&
    accessibleDepEvidence.length === depEvidenceCanonical.length &&
    (await isConsentDependencyDisclosable(tx, goal.dependency_refs))
      ? { state: 'AVAILABLE', value: goal.dependency_refs }
      : { state: 'MASKED' };

  let participantResponsibilities: GoalReadContent['participantResponsibilities'] = {
    state: 'MASKED',
  };
  if (goal.participant_responsibilities.length === 0) {
    participantResponsibilities = { state: 'AVAILABLE', value: [] };
  } else if (!hasProtectedResponsibility) {
    const respEvidenceCanonical = canonicalEvidenceRefs(
      goal.participant_responsibilities.flatMap((item) => item.evidenceRefs)
    );
    const accessibleRespEvidence = await listFormulationAccessibleEvidenceRefs(
      tx,
      caseId,
      respEvidenceCanonical
    );
    if (accessibleRespEvidence.length === respEvidenceCanonical.length) {
      participantResponsibilities = {
        state: 'AVAILABLE',
        value: goal.participant_responsibilities,
      };
    }
  }

  return {
    state: 'AVAILABLE',
    value: {
      ...(goal.clarification ? {clarification:goal.clarification} : {}),
      targetDescription: goal.target_description,
      observationMethod: goal.observation_method,
      observationWindow: goal.observation_window,
      protectiveConditions: goal.protective_conditions,
      parentActions: goal.parent_actions,
      reviewPoint: goal.review_point,
      baselineRefs: { state: 'AVAILABLE', value: goal.baseline_refs },
      dependencyRefs,
      participantResponsibilities,
    },
  };
}

export async function getCurrentGoalView(
  input: GetCurrentGoalViewInput
): Promise<CurrentGoalReadView> {
  return withAuthorizedCaseRead({
    pool: input.pool,
    actor: input.actor,
    authorizationHeader: input.authorizationHeader,
    sessionSecret: input.sessionSecret,
    caseId: input.caseId,
    callback: async (ctx) => {
      const { tx, actor, familyId, caseRow, tokenPayload } = ctx;

      // Acquire ALL blocking downstream locks before sampling the unified DB clock_timestamp(),
      // following confirmGoal's lock order: F -> Goal -> Participants -> Consents -> Compliance -> A2010.
      const rawCurrentFormulation = await lockCurrentProblemFormulationForRead(tx, caseRow.id);
      const activeGoal = await lockActiveGoal(tx, caseRow.id);
      const rawBoundFormulation =
        activeGoal === null
          ? null
          : rawCurrentFormulation !== null &&
              activeGoal.problem_formulation_id === rawCurrentFormulation.id &&
              activeGoal.problem_formulation_version === rawCurrentFormulation.version
            ? rawCurrentFormulation
            : await lockExactProblemFormulationForRead(
                tx,
                caseRow.id,
                activeGoal.problem_formulation_id,
                activeGoal.problem_formulation_version
              );

      const canSaveAction = await isFamilyGoalActionAllowed(tx, {
        accountId: actor.accountId,
        personId: actor.personId,
        familyId,
        caseId: caseRow.id,
        action: 'CASE_SAVE_GOAL',
      });
      const canConfirmAction = await isFamilyGoalActionAllowed(tx, {
        accountId: actor.accountId,
        personId: actor.personId,
        familyId,
        caseId: caseRow.id,
        action: 'CASE_CONFIRM_GOAL',
      });

      const caseEligibleForGoals =
        caseRow.status === 'OPEN' && caseRow.phase === 'GOALS' && caseRow.is_primary === true;
      const confirmEligibleStructure =
        activeGoal !== null &&
        canConfirmAction &&
        caseEligibleForGoals &&
        activeGoal.lifecycle_status === 'ACTIVE' &&
        activeGoal.confirmation_state === 'UNCONFIRMED' &&
        activeGoal.review_state === 'CURRENT' &&
        rawCurrentFormulation !== null &&
        isProblemFormulationAuthoritativeExecutionBasis(rawCurrentFormulation);

      let partitionedConfirmEvidence: PartitionedGoalEvidence | null = null;
      let confirmStaticOk = confirmEligibleStructure;
      if (confirmEligibleStructure) {
        try {
          partitionedConfirmEvidence = await lockGoalConfirmStaticBasis(tx, {
            caseId: caseRow.id,
            actorPersonId: actor.personId,
            goal: activeGoal,
            formulation: rawCurrentFormulation,
          });
        } catch (err) {
          if (!isExpectedBusinessRejection(err)) throw err;
          confirmStaticOk = false;
        }
      }

      const processingPersonIds = await resolveGoalProcessingPersonIds(tx, {
        actorPersonId: actor.personId,
        caseId: caseRow.id,
        caseCreatorPersonId: caseRow.created_by_person_id,
      });

      let complianceAllowed = true;
      try {
        await assertGoalCompliance(tx, processingPersonIds);
      } catch (err) {
        if (!isExpectedBusinessRejection(err)) throw err;
        complianceAllowed = false;
      }

      if (confirmEligibleStructure && confirmStaticOk && complianceAllowed) {
        try {
          await assertA2010Completed(tx, caseRow.id);
        } catch (err) {
          if (!isExpectedBusinessRejection(err)) throw err;
          confirmStaticOk = false;
        }
      }

      const hasProtected =
        activeGoal !== null &&
        activeGoal.participant_responsibilities.some(
          (item) => item.personId.toLowerCase() !== actor.personId.toLowerCase()
        );
      let preflightNeedsUnknown = false;
      if (confirmEligibleStructure && confirmStaticOk && complianceAllowed && hasProtected) {
        const preflightClock = await sampleDatabaseReleaseClock(tx);
        if (preflightClock.releaseAt.getTime() >= tokenPayload.exp * 1000) {
          throw httpError('UNAUTHENTICATED');
        }
        const preflightOutcome = await invokeGoalCurrentReadProofBridge(tx, {
          command: 'PREFLIGHT_CURRENT_GOAL_READ_PROOF_LOCKS',
          actor,
          tokenPayload,
          familyId,
          caseRow,
          goal: activeGoal,
          transactionId: preflightClock.transactionId,
          clockAt: preflightClock.releaseAt,
        });
        if (preflightOutcome.kind === 'UNKNOWN') {
          preflightNeedsUnknown = true;
        }
      }

      // This is not a general source lookup. Lock only an exact immutable Goal version and
      // marked original actually belonging to its author before sampling the shared release clock.
      let baselineSource:string|null=null;
      let baselineExpires:Date|null=null;
      const asked=input.ownOriginalFor;
      if(asked && canSaveAction && caseEligibleForGoals && activeGoal?.goal_id===asked.goalId && activeGoal.version===asked.goalVersion
          && activeGoal.saved_by_person_id===actor.personId && activeGoal.lifecycle_status==='ACTIVE' && activeGoal.confirmation_state==='UNCONFIRMED'
          && activeGoal.review_state==='CURRENT' && rawCurrentFormulation && activeGoal.problem_formulation_id===rawCurrentFormulation.id
          && activeGoal.problem_formulation_version===rawCurrentFormulation.version && isProblemFormulationAuthoritativeExecutionBasis(rawCurrentFormulation)){
        let ambiguous=false;
        for (const ref of canonicalEvidenceRefs(activeGoal.baseline_refs)) {
          if (ref.type!=='DIALOGUE_MESSAGE') continue;
          const b=await firstGoalBinding(tx,caseRow.id,rawCurrentFormulation.id,rawCurrentFormulation.version,ref.id);
          if (b.disposition==='ORDINARY') continue;
          if (b.disposition!=='BOUND'||b.source_id!==ref.id.toLowerCase()||baselineSource!==null){ambiguous=true;break;}
          baselineSource=b.source_id;
        }
        if(ambiguous) baselineSource=null;
        if(baselineSource){
          const basis=await firstGoalBaselineBasis(tx,actor,caseRow,rawCurrentFormulation,(await sampleDatabaseReleaseClock(tx)).releaseAt,true);
          if(!basis) baselineSource=null; else baselineExpires=basis.earliestEvidenceExpiry;
        }
      }
      const askedObservation=input.ownObservationFor;
      let observationPointer:Awaited<ReturnType<typeof currentGoalObservationPointer>>=null;
      let observationExpiry:Date|null=null;
      if(askedObservation&&canSaveAction&&caseEligibleForGoals&&activeGoal?.goal_id===askedObservation.goalId&&activeGoal.version===askedObservation.goalVersion&&
        activeGoal.saved_by_person_id===actor.personId&&rawCurrentFormulation){
        try {
          const basis=await lockCurrentGoalObservationBasis(tx,{actor,familyId,caseId:caseRow.id,expectedCaseVersion:caseRow.version,
            formulationId:rawCurrentFormulation.id,formulationVersion:rawCurrentFormulation.version,goalId:askedObservation.goalId,goalVersion:askedObservation.goalVersion});
          observationExpiry=basis.earliestExpiry;
          observationPointer=await currentGoalObservationPointer(tx,{caseId:caseRow.id,...askedObservation});
        }catch(error){if(!isExpectedBusinessRejection(error)) throw error;}
      }
      let observationReadyForRead=true;
      if(confirmEligibleStructure&&activeGoal?.clarification?.statementVersion==='PERSONAL_GOAL_V3'){
        observationReadyForRead=!!await currentGoalObservationPointer(tx,{caseId:caseRow.id,goalId:activeGoal.goal_id,goalVersion:activeGoal.version,kind:'ADOPTED'});
      }
      const digitalUseGoal = confirmEligibleStructure && (await getScenePackageBinding(tx,caseRow.id))!==null;
      // Sample releaseAt only after every blocking row lock above (including protected 059 locks) is held.
      const { transactionId, releaseAt } = await ctx.sampleReleaseClock();

      const currentFormulationResult = await readCurrentFormulationDisclosure(tx, {
        caseId: caseRow.id,
        row: rawCurrentFormulation,
        releaseAt,
      });
      const currentFormulation: CurrentFormulationReadSummary =
        currentFormulationResult.state === 'AVAILABLE'
          ? {
              state: 'AVAILABLE',
              formulationId: currentFormulationResult.formulationId,
              formulationVersion: currentFormulationResult.formulationVersion,
              status: currentFormulationResult.status,
              reviewState: currentFormulationResult.reviewState,
            }
          : { state: 'UNAVAILABLE' };

      const boundFormulationResult =
        activeGoal === null
          ? null
          : await readExactFormulationDisclosure(tx, {
              caseId: caseRow.id,
              formulationId: activeGoal.problem_formulation_id,
              formulationVersion: activeGoal.problem_formulation_version,
              row: rawBoundFormulation,
              releaseAt,
            });
      const boundFormulation: BoundFormulationReadSummary =
        boundFormulationResult?.state === 'AVAILABLE'
          ? {
              state: 'AVAILABLE',
              formulationId: boundFormulationResult.formulationId,
              formulationVersion: boundFormulationResult.formulationVersion,
            }
          : { state: 'UNAVAILABLE' };

      let goalSummary: GoalReadSummary;
      if (activeGoal === null) {
        goalSummary = { state: 'ABSENT' };
      } else if (activeGoal.lifecycle_status !== 'ACTIVE') {
        goalSummary = { state: 'MASKED' };
      } else {
        const content = await buildGoalContentDisclosure(tx, {
          caseId: caseRow.id,
          actorPersonId: actor.personId,
          goal: activeGoal,
          boundFormulationDisclosable: boundFormulation.state === 'AVAILABLE',
        });

        const confirmation: GoalConfirmationReadSummary =
          activeGoal.confirmation_state === 'CONFIRMED' &&
          activeGoal.confirmed_by_person_id === actor.personId &&
          activeGoal.confirmed_at !== null
            ? {
                state: 'AVAILABLE',
                confirmedBy: activeGoal.confirmed_by_person_id,
                confirmedAt: activeGoal.confirmed_at.toISOString(),
              }
            : { state: 'UNAVAILABLE' };

        goalSummary = {
          state: 'PRESENT',
          goalId: activeGoal.goal_id,
          goalVersion: activeGoal.version,
          lifecycleStatus: 'ACTIVE',
          confirmationState: activeGoal.confirmation_state,
          reviewState: activeGoal.review_state,
          boundFormulation,
          content,
          confirmation,
        };
      }

      let saveDecision: GoalSaveReadDecision;
      if (
        !canSaveAction ||
        !caseEligibleForGoals ||
        activeGoal?.confirmation_state === 'CONFIRMED' ||
        rawCurrentFormulation === null ||
        !isProblemFormulationAuthoritativeExecutionBasis(rawCurrentFormulation)
      ) {
        saveDecision = { decision: 'BLOCKED' };
      } else if (currentFormulationResult.state !== 'AVAILABLE') {
        saveDecision = { decision: 'UNKNOWN' };
      } else if (!currentFormulationResult.executionBasisUsable || !complianceAllowed) {
        saveDecision = { decision: 'BLOCKED' };
      } else {
        ctx.registerNonProtectedExpiry(currentFormulationResult.earliestEvidenceExpiry);
        saveDecision = {
          decision: 'ALLOWED',
          basis: {
            caseVersion: caseRow.version,
            formulationId: currentFormulationResult.formulationId,
            formulationVersion: currentFormulationResult.formulationVersion,
          },
        };
      }

      let confirmDecision: GoalConfirmReadDecision;
      if (!confirmEligibleStructure) {
        confirmDecision = { decision: 'BLOCKED' };
      } else if (currentFormulationResult.state !== 'AVAILABLE') {
        confirmDecision = { decision: 'UNKNOWN' };
      } else if (!currentFormulationResult.executionBasisUsable || !complianceAllowed) {
        confirmDecision = { decision: 'BLOCKED' };
      } else if (goalSummary.state !== 'PRESENT' || goalSummary.content.state !== 'AVAILABLE') {
        confirmDecision = {decision:'UNKNOWN'};
      } else if (!observationReadyForRead||!goalClarificationReady(activeGoal.clarification, activeGoal.protective_conditions,digitalUseGoal,activeGoal.target_description,{observationMethod:activeGoal.observation_method,observationWindow:activeGoal.observation_window,parentActions:activeGoal.parent_actions,reviewPoint:activeGoal.review_point})) {
        confirmDecision = {decision:'BLOCKED'};
      } else {
        let nonProtectedGoalExpiry: Date | null = null;
        let gatesOk = confirmStaticOk;
        let needsUnknown = false;

        if (gatesOk && partitionedConfirmEvidence !== null) {
          try {
            nonProtectedGoalExpiry = await assertGoalEvidenceTimeValidity(tx, {
              caseId: caseRow.id,
              nonProtectedDependencyRefs: partitionedConfirmEvidence.nonProtectedDependencyRefs,
              nonProtectedEvidenceRefs: partitionedConfirmEvidence.nonProtectedEvidenceRefs,
              asOf: releaseAt,
            });
          } catch (err) {
            if (!isExpectedBusinessRejection(err)) throw err;
            gatesOk = false;
          }
        }

        if (gatesOk && hasProtected) {
          if (preflightNeedsUnknown) {
            needsUnknown = true;
          } else {
            const verifyOutcome = await invokeGoalCurrentReadProofBridge(tx, {
              command: 'VERIFY_CURRENT_GOAL_READ_PROOF',
              actor,
              tokenPayload,
              familyId,
              caseRow,
              goal: activeGoal,
              transactionId,
              clockAt: releaseAt,
            });
            if (verifyOutcome.kind === 'UNKNOWN') {
              needsUnknown = true;
            } else if (!verifyOutcome.verified) {
              gatesOk = false;
            }
          }
        }

        if (!gatesOk) {
          confirmDecision = { decision: 'BLOCKED' };
        } else if (needsUnknown) {
          confirmDecision = { decision: 'UNKNOWN' };
        } else {
          ctx.registerNonProtectedExpiry(currentFormulationResult.earliestEvidenceExpiry);
          ctx.registerNonProtectedExpiry(nonProtectedGoalExpiry);
          confirmDecision = {
            decision: 'ALLOWED',
            basis: {
              caseVersion: caseRow.version,
              goalId: activeGoal.goal_id,
              goalVersion: activeGoal.version,
            },
          };
        }
      }

      let ownOriginalBaseline:OriginalBaselineView={state:'UNAVAILABLE'};
      if(asked && baselineSource && (!baselineExpires || baselineExpires>releaseAt) && rawCurrentFormulation
        && goalSummary.state==='PRESENT' && goalSummary.content.state==='AVAILABLE'
        && goalSummary.content.value.baselineRefs.state==='AVAILABLE' && saveDecision.decision==='ALLOWED') {
        const original=await firstGoalOriginal(tx,{actorAccountId:actor.accountId,actorPersonId:actor.personId,
          familyId,caseId:caseRow.id,purpose:'FAMILY_MANAGEMENT'},baselineSource);
        if(original) {
          ctx.registerNonProtectedExpiry(baselineExpires);
          ownOriginalBaseline={state:'AVAILABLE',caseId:caseRow.id,caseVersion:caseRow.version,goalId:asked.goalId,
            goalVersion:asked.goalVersion,formulationId:rawCurrentFormulation.id,formulationVersion:rawCurrentFormulation.version,...original};
        }
      }
      let ownCurrentObservation:OwnObservationView={state:'UNAVAILABLE'};
      if(askedObservation&&observationPointer&&(!observationExpiry||observationExpiry>releaseAt)&&rawCurrentFormulation&&
        goalSummary.state==='PRESENT'&&goalSummary.content.state==='AVAILABLE'&&saveDecision.decision==='ALLOWED'){
        const original=await firstGoalOriginal(tx,{actorAccountId:actor.accountId,actorPersonId:actor.personId,
          familyId,caseId:caseRow.id,purpose:'FAMILY_MANAGEMENT'},observationPointer.source_id);
        const proof=observationPointer.selection_token?{kind:'DIRECT' as const,selectionToken:observationPointer.selection_token}:
          observationPointer.adopted_goal_version?{kind:'RESPONSIBILITY_SUCCESSOR' as const,adoptedGoalVersion:observationPointer.adopted_goal_version}:null;
        if(original&&proof){
          ctx.registerNonProtectedExpiry(observationExpiry);
          ownCurrentObservation={state:'AVAILABLE',kind:askedObservation.kind,caseId:caseRow.id,caseVersion:caseRow.version,
            goalId:askedObservation.goalId,goalVersion:askedObservation.goalVersion,formulationId:rawCurrentFormulation.id,formulationVersion:rawCurrentFormulation.version,...original,proof};
        }
      }
      return {
        ...(asked?{ownOriginalBaseline}:{}),
        ...(askedObservation?{ownCurrentObservation}:{}),
        caseId: caseRow.id,
        caseVersion: caseRow.version,
        currentFormulation,
        goal: goalSummary,
        save: saveDecision,
        confirm: confirmDecision,
      };
    },
  });
}
