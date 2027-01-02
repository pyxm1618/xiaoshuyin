/**
 * Problem Formulation application service (Slice 8).
 *
 * One canonical transaction/lock/idempotency ordering for the public and
 * internal commands. AUTH-006 review-state mutation stays module-private here
 * so it cannot be invoked independently of authorization, evidence and audit.
 */

import type pg from 'pg';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import type { HistoricalProblemPrimaryType } from '@xiaoshuyin/contracts';
import { withAuthorizedCaseRead, type AuthorizedCaseReadInput } from '../auth/case-read-release.js';
import { readCaregiverWithdrawalHistory } from '../../../../../packages/domain/src/caregiver-withdrawal-history.js';
import { hasAuthenticatedSessionAuthority } from '../auth/account-authority.js';
import type { TokenPayload } from '../auth/session-token.js';
import { isLiveDeterministicPrimary } from './digital-use-problem-formulation.js';
import { assertAssessmentCompliance } from './digital-use-assessment.js';
import { projectIntegratedTriageEvidence } from './digital-use-triage-evidence.js';
import { DIGITAL_USE_PACKAGE_VERSION, evaluateIntegratedTriage } from '@xiaoshuyin/scenes/digital-use';
import {
  assertCaseGuards,
  assertProblemFormulationReviewCurrent,
  assertReviewEvidenceCoversAffectedDependencies,
  assertStatusAllows,
  assertTransferableStatus,
  assertVersionBound,
  bumpCaseVersionWithoutPhaseChange,
  canonicalDependencies,
  canonicalEvidenceKey,
  canonicalEvidenceRefs,
  caseVersionEtag,
  contentOf,
  getCaseById,
  getAccountById,
  getPersonByAccountId,
  lockPersonForRead,
  resolveCurrentFamily,
  readDigitalUseRecheckOrigin,
  readManualReviewHeaders, readManualReviewCreation, hasManualReviewInitialSceneOrigin, verifyManualReviewSelf, lockManualReviewSourceMessages,
  type ManualReviewHeader, type ManualReviewRecord, type ManualReviewRef, type ManualReviewCreation,

  sampleDatabaseReleaseClock,
  setProblemFormulationFamilyManagementIdentity,
  getSceneNodeState,
  getScenePackageBinding,
  listAccessibleDigitalUseRecheckTriageRefs,
  readAccessibleDigitalUseRecheckTriage,
  getLockedCaseCreationMode,
  getAssessmentInitialStatement,
  readAssessmentReturnHistory,
  readLastFormulationCreationAtClosure, readUniquePrimaryOrigin,
  lockAssessmentCaseParticipantPersonIds,
  isFamilyMember,
  type CaseRow,
  type ReservedIdempotency,
  deriveMandatoryDependencyRefs,
  deriveAuthoritativeEvidenceSet,
  getReservedIdempotency,
  deriveProcessingPersonIds,
  readDigitalUseAssessmentTarget,
  getCurrentProblemFormulation,
  getProblemFormulationByVersion,
  lockProblemFormulationByIdAndVersion,
  insertProblemFormulationAudit,
  insertProblemFormulationCaseEvent,
  insertProblemFormulationVersion,
  isDependencySubset,
  listFormulationAccessibleEvidenceRefs,
  isProblemFormulationAuthoritativeExecutionBasis,
  lockCaseForProblemFormulation,
  lockCurrentProblemFormulation,
  markCurrentFormulationSuperseded,
  mergeCorrection,
  nextFormulationVersion,
  openFormulationBusinessSavepoint,
  ProblemFormulationError,
  resolveActiveCaseParticipantPersonIds,
  resolveConflictGroup,
  resolveEvidenceRefs,
  resolveTraceableStatement,
  toProblemFormulationDto,
  transitionProblemFormulationStatus,
  validateFormulationConflicts,
  validateFormulationContent,
  validateDigitalUseRecheckFormulationContent,
  revalidateStoredEvidenceDependencies,
  reassessmentBasisFingerprint,
  validateReassessmentBasis,
  advanceCasePhaseAndVersion,
  pfError,
  type AuthoritativeEvidenceSet,
  type DependencyRef,
  type EvidenceRef,
  type ProblemFormulationContent,
  type ProblemFormulationDto,
  type ProblemFormulationRow,
  type ReassessmentBasis,
  type UserResponse,
  type Tx,
} from '@xiaoshuyin/domain';
import {
  ageGatePublicReasonCode,
  AGE_GATE_REASON_CODES,
  assertMinorProcessingAllowed,
  CURRENT_GUARDIAN_CONSENT_POLICY_VERSION,
  getComplianceProfileForUpdate,
  getComplianceProfileForGate,
  getConsentRecordForGate,
  lockGuardianConsentChainHead,
  getCurrentNoticeHash,
  getCurrentNoticeVersion,
  type AgeBand,
} from '@xiaoshuyin/compliance';
import {
  acquireIdempotencySlot,
  caseIdempotencyKeyBytes,
  completeIdempotency,
  hashPayload,
  lockFamilyForPrimaryDecision,
  lockIdempotencyKey,
  type IdempotencySlot,
} from '@xiaoshuyin/domain';
import { assertIdentityContextMatches, setFamilyContext, withIdentityTransaction, withRlsTransaction } from '../db/tx.js';
import { isKnownAuthorizationDenial, requireFamilyAction } from '../authz.js';
import { toHttpError } from '../plugins/error-handler.js';

export interface ServiceActor {
  accountId: string;
  personId: string;
}

export interface Envelope {
  caseVersion: number;
  current: ProblemFormulationDto | null;
}

function httpError(code: string, message?: string): Error & { statusCode: number; code: string } {
  const base = toHttpError(code, message);
  return Object.assign(new Error(base.message), {
    statusCode: base.statusCode,
    code: base.code,
  });
}

function mapServiceError(error: unknown): never {
  if (error instanceof ProblemFormulationError) {
    if (error.code === 'CORRECTION_NOOP' || error.code === 'REASSESSMENT_BASIS_INVALID') {
      throw httpError('VALIDATION_ERROR', error.message);
    }
    const base = toHttpError(error.code, error.message);
    throw Object.assign(new Error(base.message), {
      statusCode: base.statusCode,
      code: base.code,
    });
  }
  throw error;
}

async function authorize(
  tx: pg.PoolClient,
  input: {
    actor: ServiceActor;
    familyId: string;
    caseId: string;
    action:
      | 'CASE_START_ASSESSMENT'
      | 'CASE_PRESENT_PROBLEM_FORMULATION'
      | 'CASE_CONFIRM_PROBLEM_FORMULATION'
      | 'CASE_DISPUTE_PROBLEM_FORMULATION'
      | 'CASE_CORRECT_PROBLEM_FORMULATION'
      | 'CASE_RESPOND_ASSESSMENT_SCENE'
      | 'CASE_REASSESS_FROM_FORMULATION'
      | 'CASE_READ';
  }
): Promise<void> {
  try {
    await requireFamilyAction(tx, {
      accountId: input.actor.accountId,
      personId: input.actor.personId,
      familyId: input.familyId,
      action: input.action,
      purpose: 'FAMILY_MANAGEMENT',
      resource: { type: 'CASE', familyId: input.familyId, caseId: input.caseId },
      caseId: input.caseId,
    });
  } catch (error) {
    if (!isKnownAuthorizationDenial(error)) throw error;
    throw httpError('CASE_NOT_FOUND', 'Case not found');
  }
}

interface ComplianceOutcome {
  under14Consents: { id: string; version: number }[];
}

async function runComplianceGate(
  tx: pg.PoolClient,
  personIds: readonly string[],
  mode: 'INTERNAL' | 'PUBLIC' = 'INTERNAL',
  readOnly = false
): Promise<ComplianceOutcome> {
  const under14Consents: { id: string; version: number }[] = [];

  for (const personId of [...new Set(personIds)].sort()) {
    const profileRow = await (readOnly ? getComplianceProfileForGate : getComplianceProfileForUpdate)(tx, personId);
    const profile = profileRow
      ? {
          ageBand: profileRow.age_band as AgeBand,
          minorMode: profileRow.minor_mode as boolean,
          guardianPersonId: profileRow.guardian_person_id as string | null,
          guardianConsentRecordId: profileRow.guardian_consent_record_id as string | null,
          guardianConsentVersion: profileRow.guardian_consent_version as number | null,
          verifiedSource: profileRow.verified_source as string,
        }
      : null;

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
        consent && id.toLowerCase() === consent.id.toLowerCase() ? consent : null,
      getCurrentNoticeHash,
      getCurrentNoticeVersion,
      getCurrentPolicyVersion: () => CURRENT_GUARDIAN_CONSENT_POLICY_VERSION,
    });

    if (result.decision === 'BLOCK') {
      const publicReason = ageGatePublicReasonCode(result.reason);
      throw httpError(
        mode === 'PUBLIC' ? 'PROBLEM_FORMULATION_DEPENDENCY_INVALID' : publicReason,
        result.reason
      );
    }

    if (profile?.ageBand === 'UNDER_14') {
      if (
        !consent ||
        profile.guardianConsentRecordId === null ||
        profile.guardianConsentVersion === null ||
        consent.id.toLowerCase() !== profile.guardianConsentRecordId.toLowerCase() ||
        consent.version !== profile.guardianConsentVersion
      ) {
        throw httpError(
          mode === 'PUBLIC'
            ? 'PROBLEM_FORMULATION_DEPENDENCY_INVALID'
            : 'GUARDIAN_CONSENT_REQUIRED',
          'Stale consent pointer'
        );
      }
      under14Consents.push({
        id: profile.guardianConsentRecordId,
        version: profile.guardianConsentVersion,
      });
    }
  }

  return { under14Consents };
}

async function processingPersonIds(
  tx: pg.PoolClient,
  input: {
    actor: ServiceActor;
    caseRow: { id: string; created_by_person_id: string };
    authoritative: AuthoritativeEvidenceSet;
  }
): Promise<string[]> {
  const participants = await resolveActiveCaseParticipantPersonIds(tx, input.caseRow.id);
  const target = await readDigitalUseAssessmentTarget(tx, input.caseRow.id);
  return deriveProcessingPersonIds({
    actorPersonId: input.actor.personId,
    caseCreatorPersonId: input.caseRow.created_by_person_id,
    activeParticipantPersonIds: target ? [...participants, target] : participants,
    authoritativeMembers: input.authoritative.members,
  });
}

function mandatoryDependencies(
  authoritative: AuthoritativeEvidenceSet,
  compliance: ComplianceOutcome
) {
  return canonicalDependencies(
    deriveMandatoryDependencyRefs({
      authoritativeRefs: authoritative.refs,
      under14Consents: compliance.under14Consents,
    })
  );
}

/**
 * S8-FINAL-03: Confirm revalidates every stored dependency that current main
 * can authoritatively resolve. The server-mandatory subset check alone cannot
 * prove that an extra stored dependency (e.g. an additional Evidence ref) is
 * still valid; it only proves the mandatory refs were not omitted.
 *
 * EVIDENCE resolution lives in the domain package (single SQL owner).
 * CONSENT is checked against the existing compliance truth: the record must
 * still exist, still validate its frozen evidence schema, still be GRANTED,
 * and still match the stored version when one was pinned. POLICY / PACKAGE /
 * CONTENT_VERSION stay preserved without a fabricated validator.
 */
async function revalidateStoredDependencies(
  tx: pg.PoolClient,
  caseId: string,
  dependencyRefs: readonly DependencyRef[]
): Promise<void> {
  await revalidateStoredEvidenceDependencies(tx, caseId, dependencyRefs);
  for (const dep of dependencyRefs) {
    if (dep.type !== 'CONSENT') continue;
    const consent = await getConsentRecordForGate(tx, dep.id);
    if (!consent) {
      throw pfError(
        'PROBLEM_FORMULATION_DEPENDENCY_INVALID',
        'stored Consent dependency is no longer valid'
      );
    }
    if (consent.decision !== 'GRANTED' || !consent.is_chain_head) {
      throw pfError(
        'PROBLEM_FORMULATION_DEPENDENCY_INVALID',
        'stored Consent dependency is not GRANTED'
      );
    }
    if (dep.version !== undefined && Number(consent.version) !== dep.version) {
      throw pfError(
        'PROBLEM_FORMULATION_DEPENDENCY_INVALID',
        'stored Consent dependency version is stale'
      );
    }
  }
}

function formulationSourceRefs(content: ProblemFormulationContent): EvidenceRef[] {
  return canonicalEvidenceRefs([
    ...content.evidenceRefs,
    ...(content.primaryProblem.evidenceRefs ?? []),
    ...content.keyFactors.flatMap((factor) => factor.evidenceRefs),
    ...content.unknowns.flatMap((unknown) => unknown.evidenceRefs),
    ...content.conflicts.flatMap((conflict) => conflict.evidenceRefs ?? []),
    ...content.dependencyRefs.flatMap((dependency) => dependency.type === 'EVIDENCE' ? [dependency.evidence] : []),
  ]);
}

async function accessibleFormulationSources(
  tx: pg.PoolClient,
  caseId: string,
  content: ProblemFormulationContent,
  additionalRefs: readonly EvidenceRef[] = [],
  confirmedSourceOwner?: string,
  asOf?: Date
): Promise<EvidenceRef[] | null> {
  const groupRefs: EvidenceRef[] = [];
  for (const conflict of content.conflicts) {
    if (!conflict.conflictGroupId) continue;
    const group = await resolveConflictGroup(tx, caseId, conflict.conflictGroupId, asOf);
    if (group.refs.length < 2) return null;
    groupRefs.push(...group.refs);
  }
  const refs = canonicalEvidenceRefs([...formulationSourceRefs(content), ...groupRefs, ...additionalRefs]);
  const accessible = await listFormulationAccessibleEvidenceRefs(tx, caseId, refs, confirmedSourceOwner);
  return accessible.length === refs.length ? refs : null;
}

async function assertFormulationSourcesAccessible(
  tx: pg.PoolClient,
  caseId: string,
  content: ProblemFormulationContent,
  additionalRefs: readonly EvidenceRef[] = []
): Promise<void> {
  if (!await accessibleFormulationSources(tx, caseId, content, additionalRefs)) {
    throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID', 'formulation source is unavailable for this purpose');
  }
}

async function validateAccessibleFormulationContent(
  tx: pg.PoolClient,
  caseId: string,
  content: ProblemFormulationContent
): Promise<AuthoritativeEvidenceSet> {
  await assertFormulationSourcesAccessible(tx, caseId, content);
  return validateFormulationContent(tx, caseId, content);
}

async function hasCurrentFormulationConsent(
  tx: pg.PoolClient,
  dependencyRefs: readonly DependencyRef[]
): Promise<boolean> {
  for (const dep of dependencyRefs) {
    if (dep.type !== 'CONSENT') continue;
    const consent = await getConsentRecordForGate(tx, dep.id);
    if (consent?.decision !== 'GRANTED' || !consent.is_chain_head ||
        (dep.version !== undefined && Number(consent.version) !== dep.version)) return false;
  }
  return true;
}

/** Checks source authority and currentness without exposing formulation content. */
export async function isUsableProblemFormulationExecutionBasis(
  tx: pg.PoolClient,
  row: ProblemFormulationRow,
  scope: 'FAMILY_MANAGEMENT' | 'AUTHORIZED_CONTRACT_CONFIRMATION' = 'FAMILY_MANAGEMENT',
  asOf?: Date
): Promise<boolean> {
  const evaluation = await evaluateProblemFormulationExecutionBasis(tx, row, scope, asOf);
  return evaluation.usable;
}

async function evaluateProblemFormulationExecutionBasis(
  tx: pg.PoolClient,
  row: ProblemFormulationRow,
  scope: 'FAMILY_MANAGEMENT' | 'AUTHORIZED_CONTRACT_CONFIRMATION' = 'FAMILY_MANAGEMENT',
  asOf?: Date
): Promise<{ usable: boolean; earliestEvidenceExpiry: Date | null }> {
  if (!isProblemFormulationAuthoritativeExecutionBasis(row)) {
    return { usable: false, earliestEvidenceExpiry: null };
  }
  const sourceOwner = scope === 'AUTHORIZED_CONTRACT_CONFIRMATION' ? row.confirmed_by_person_id : null;
  if (scope === 'AUTHORIZED_CONTRACT_CONFIRMATION' && !sourceOwner) {
    return { usable: false, earliestEvidenceExpiry: null };
  }

  const content = contentOf(row);
  const refs = await accessibleFormulationSources(tx, row.case_id, content, [], sourceOwner ?? undefined, asOf);
  if (!refs?.length || !await hasCurrentFormulationConsent(tx, content.dependencyRefs)) {
    return { usable: false, earliestEvidenceExpiry: null };
  }
  const resolution = await resolveEvidenceRefs(tx, row.case_id, refs, asOf);
  const members = [...resolution.members.values()];
  if (resolution.missing.length > 0 || members.some((member) => !member.usable)) {
    return { usable: false, earliestEvidenceExpiry: null };
  }

  try {
    await validateFormulationConflicts(tx, row.case_id, content, { refs, members }, sourceOwner ?? undefined, asOf);
  } catch (error) {
    if (!(error instanceof ProblemFormulationError) || error.code !== 'PROBLEM_FORMULATION_EVIDENCE_INVALID') {
      throw error;
    }
    return { usable: false, earliestEvidenceExpiry: null };
  }

  let earliestEvidenceExpiry: Date | null = null;
  for (const member of members) {
    if (member.validUntil === null) continue;
    if (earliestEvidenceExpiry === null || member.validUntil.getTime() < earliestEvidenceExpiry.getTime()) {
      earliestEvidenceExpiry = member.validUntil;
    }
  }
  return { usable: true, earliestEvidenceExpiry };
}

export type FormulationDisclosureResult =
  | {
      state: 'UNAVAILABLE';
      row: null;
      executionBasisUsable: false;
      earliestEvidenceExpiry: null;
    }
  | {
      state: 'AVAILABLE';
      formulationId: string;
      formulationVersion: number;
      status: ProblemFormulationRow['status'];
      reviewState: ProblemFormulationRow['review_state'];
      row: ProblemFormulationRow;
      executionBasisUsable: boolean;
      earliestEvidenceExpiry: Date | null;
    };

export type ExactFormulationDisclosureResult =
  | {
      state: 'UNAVAILABLE';
      row: null;
    }
  | {
      state: 'AVAILABLE';
      formulationId: string;
      formulationVersion: number;
      status: ProblemFormulationRow['status'];
      reviewState: ProblemFormulationRow['review_state'];
      row: ProblemFormulationRow;
    };

export async function lockCurrentProblemFormulationForRead(
  tx: pg.PoolClient,
  caseId: string
): Promise<ProblemFormulationRow | null> {
  return lockCurrentProblemFormulation(tx, caseId);
}

export async function lockExactProblemFormulationForRead(
  tx: pg.PoolClient,
  caseId: string,
  formulationId: string,
  version: number
): Promise<ProblemFormulationRow | null> {
  return lockProblemFormulationByIdAndVersion(tx, caseId, formulationId, version);
}

async function isFormulationMetadataDisclosable(
  tx: pg.PoolClient,
  row: ProblemFormulationRow,
  releaseAt?: Date
): Promise<boolean> {
  const content = contentOf(row);
  const accessible = await accessibleFormulationSources(tx, row.case_id, content, [], undefined, releaseAt);
  if (!accessible) return false;
  return hasCurrentFormulationConsent(tx, content.dependencyRefs);
}

/**
 * Shared 008 intra-transaction read disclosure seam for both Goal (`FE-006`)
 * and Case return (`FE-003 R2`). Preserves 008's source/consent disclosure
 * boundaries separately from execution-basis usability at the unified `releaseAt`.
 */
export async function readCurrentFormulationDisclosure(
  tx: pg.PoolClient,
  input: {
    caseId: string;
    row?: ProblemFormulationRow | null;
    releaseAt: Date;
  }
): Promise<FormulationDisclosureResult> {
  const row =
    input.row !== undefined
      ? input.row
      : await lockCurrentProblemFormulation(tx, input.caseId);
  if (!row || row.case_id !== input.caseId || row.status === 'SUPERSEDED') {
    return {
      state: 'UNAVAILABLE',
      row: null,
      executionBasisUsable: false,
      earliestEvidenceExpiry: null,
    };
  }

  const disclosable = await isFormulationMetadataDisclosable(tx, row, input.releaseAt);
  if (!disclosable) {
    return {
      state: 'UNAVAILABLE',
      row: null,
      executionBasisUsable: false,
      earliestEvidenceExpiry: null,
    };
  }

  const basis = await evaluateProblemFormulationExecutionBasis(
    tx,
    row,
    'FAMILY_MANAGEMENT',
    input.releaseAt
  );
  return {
    state: 'AVAILABLE',
    formulationId: row.id,
    formulationVersion: row.version,
    status: row.status,
    reviewState: row.review_state,
    row,
    executionBasisUsable: basis.usable,
    earliestEvidenceExpiry: basis.earliestEvidenceExpiry,
  };
}

/**
 * Exact-row disclosure check for Goal's persisted `boundFormulation` (`id + version`),
 * evaluated against that bound row's own sources and consents rather than substituting
 * the current Problem Formulation's permissions.
 */
export async function readExactFormulationDisclosure(
  tx: pg.PoolClient,
  input: {
    caseId: string;
    formulationId: string;
    formulationVersion: number;
    row?: ProblemFormulationRow | null;
    releaseAt: Date;
  }
): Promise<ExactFormulationDisclosureResult> {
  const row =
    input.row !== undefined
      ? input.row
      : await lockProblemFormulationByIdAndVersion(
          tx,
          input.caseId,
          input.formulationId,
          input.formulationVersion
        );
  if (
    !row ||
    row.case_id !== input.caseId ||
    row.id !== input.formulationId ||
    row.version !== input.formulationVersion
  ) {
    return { state: 'UNAVAILABLE', row: null };
  }

  const disclosable = await isFormulationMetadataDisclosable(tx, row, input.releaseAt);
  if (!disclosable) {
    return { state: 'UNAVAILABLE', row: null };
  }

  return {
    state: 'AVAILABLE',
    formulationId: row.id,
    formulationVersion: row.version,
    status: row.status,
    reviewState: row.review_state,
    row,
  };
}

export type ManualReviewAction = 'RECHECK_CURRENT_BASIS'|'REVIEW_SEPARATELY';
type ManualReviewItem = {kind:'RETAINED_APPEND'|'SEPARATE_REVIEW'|'REMOVED'|'UNAVAILABLE';text?:string;originalRecordedAt?:string;attribution?:'SELF'};
type ManualReviewScope = {actor:ServiceActor;familyId:string;caseId:string};
type ManualReviewLine = {header:ManualReviewHeader;creation:ManualReviewCreation};
async function exactManualHeader(tx:Tx,scope:{familyId:string;caseId:string}, version?:number){
  const rows=await readManualReviewHeaders(tx,{...scope,...(version===undefined?{}:{version})});
  return rows.length===1?rows[0]!:null;
}
async function readManualReviewLine(tx:Tx,h:ManualReviewHeader):Promise<ManualReviewLine|null>{
  const creation=await readManualReviewCreation(tx,h);
  return creation?{header:h,creation}:null;
}
async function automaticRoot(tx:Tx,h:ManualReviewHeader):Promise<ManualReviewHeader|null>{
  let head=h,lastCaseVersion=Infinity;
  for(let count=0;count<256;count++){
    const line=await readManualReviewLine(tx,head);
    if(!line||line.creation.caseVersion>=lastCaseVersion)return null;
    lastCaseVersion=line.creation.caseVersion;
    if(line.creation.kind==='RECHECK')return head;
    if(line.creation.kind==='INITIAL')return await hasManualReviewInitialSceneOrigin(tx,head,line.creation)?head:null;
    if(head.supersedesVersion===null)return null;
    const previous=await exactManualHeader(tx,head,head.supersedesVersion);
    if(!previous||previous.status!=='SUPERSEDED'||previous.version+1!==head.version)return null;
    head=previous;
  }
  return null;
}
export async function readDigitalUseRecheckFormulationMetadata(tx:Tx, scope:{familyId:string;caseId:string}){
  const current=await exactManualHeader(tx,scope);
  if(!current)return null;
  // Scene identity comes from the exact, immutable scene settlement lineage,
  // not the editable sceneFit description. Unknown lineage remains unavailable.
  const root=await automaticRoot(tx,current);
  if(!root)return null;
  return {id:current.id,familyId:current.familyId,caseId:current.caseId,version:current.version,status:current.status,
    reviewState:current.reviewState,sceneFit:current.sceneFit,evidenceRefs:current.evidenceRefs,dependencyRefs:current.dependencyRefs,
    supersedesVersion:current.supersedesVersion,originalAssessmentRefs:canonicalEvidenceRefs(root.dependencyRefs.flatMap(d=>d.type==='EVIDENCE'?[d.evidence]:[]))};
}
export async function authorizeDigitalUseRecheckAdditionalPersons(tx:Tx,personIds:readonly string[],readOnly=false):Promise<boolean>{
  try{await runComplianceGate(tx,personIds,'PUBLIC',readOnly);return true}
  catch(e){if(isAssessmentCaseComplianceDenial(e)||e instanceof ProblemFormulationError)return false;throw e}
}
async function manualHeaderAccessible(tx:Tx,h:ManualReviewHeader,asOf:Date,registerExpiry?:(d:Date)=>void):Promise<boolean>{
  const refs=canonicalEvidenceRefs(h.sourceRefs);
  // No history body is read before exact original source authority. A
  // superseded report may remain visible, but an expired/stopped report cannot.
  if((await listFormulationAccessibleEvidenceRefs(tx,h.caseId,refs)).length!==refs.length||
      !await hasCurrentFormulationConsent(tx,h.dependencyRefs))return false;
  const resolved=await resolveEvidenceRefs(tx,h.caseId,refs,asOf);
  if(resolved.missing.length||[...resolved.members.values()].some(m=>
    m.caseId!==h.caseId||m.familyId!==h.familyId||(m.validUntil!==null&&m.validUntil<=asOf)))return false;
  for(const dep of h.dependencyRefs.filter(d=>d.type==='CONSENT').sort((a,b)=>a.id.localeCompare(b.id))){
    const chain=await lockGuardianConsentChainHead(tx,dep.id);
    if(!chain||chain.target.id!==chain.head.id)return false;
    const consent=await getConsentRecordForGate(tx,dep.id);
    if(consent?.evidence_valid!==true)return false;
  }
  if(!await lockManualReviewSourceMessages(tx,h))return false;
  for(const member of resolved.members.values())if(member.validUntil)registerExpiry?.(member.validUntil);
  for(const groupId of h.conflictGroupIds){
    const group=await resolveConflictGroup(tx,h.caseId,groupId,asOf);
    if(group.refs.length<2||!group.refs.every(ref=>refs.some(x=>canonicalEvidenceKey(x)===canonicalEvidenceKey(ref)))||
      (await listFormulationAccessibleEvidenceRefs(tx,h.caseId,group.refs)).length!==group.refs.length)return false;
  }
  return true;
}
const sameText=(a:{text:string},b:{text:string})=>a.text===b.text;
const itemDigest=(item:{text:string})=>hashPayload(item);
async function authorizedHistoryContent(tx:Tx,h:ManualReviewHeader,asOf:Date,registerExpiry?:(d:Date)=>void){
  if(!await manualHeaderAccessible(tx,h,asOf,registerExpiry))return null;
  const row=await getProblemFormulationByVersion(tx,h.caseId,h.version);
  return row&&row.id===h.id&&row.family_id===h.familyId?contentOf(row):null;
}
async function resolveManualRef(tx:Tx,scope:ManualReviewScope,ref:ManualReviewRef,asOf:Date,registerExpiry?:(d:Date)=>void):Promise<ManualReviewItem>{
  const unavailable={kind:'UNAVAILABLE'} as const;
  const h=await exactManualHeader(tx,scope,ref.version);
  if(!h||h.id!==ref.id)return unavailable;
  const origin=await readManualReviewCreation(tx,h);
  if(!origin||origin.eventId!==ref.eventId||origin.kind!=='CORRECTION'||
     !await verifyManualReviewSelf(tx,h,origin,scope.actor))return unavailable;
  if(ref.kind==='REMOVED')return {kind:'REMOVED'}; // never attribute a deleted AUTO phrase to the parent
  const body=await authorizedHistoryContent(tx,h,asOf,registerExpiry);
  const item=body?.alternativeExplanations[ref.index];
  if(!item||itemDigest(item)!==ref.digest)return unavailable;
  return {kind:ref.kind,text:item.text,originalRecordedAt:origin.occurredAt.toISOString(),attribution:'SELF'};
}
async function storedManualRecord(tx:Tx,h:ManualReviewHeader){return (await readManualReviewCreation(tx,h))?.record??null}
async function projectManualRecord(tx:Tx,scope:ManualReviewScope,record:ManualReviewRecord,asOf:Date,registerExpiry?:(d:Date)=>void){
  const items:ManualReviewItem[]=[];for(const ref of record.refs)items.push(await resolveManualRef(tx,scope,ref,asOf,registerExpiry));return items;
}
async function classifyManualHistory(tx:Tx,scope:ManualReviewScope,h:ManualReviewHeader,candidate:ProblemFormulationContent,asOf:Date,registerExpiry?:(d:Date)=>void):Promise<ManualReviewRecord|null>{
  const root=await automaticRoot(tx,h);
  if(!root)return null;
  const chain:ManualReviewLine[]=[];
  let cur=h;
  while(cur.version>root.version){
    const line=await readManualReviewLine(tx,cur);
    if(!line||line.creation.kind!=='CORRECTION'||cur.supersedesVersion!==cur.version-1||chain.length>=256)return null;
    chain.unshift(line);
    const older=await exactManualHeader(tx,cur,cur.version-1);
    if(!older||older.status!=='SUPERSEDED')return null;
    cur=older;
  }
  const start=await authorizedHistoryContent(tx,root,asOf,registerExpiry);
  if(!start)return null;
  let previous=start;
  const inherited=await storedManualRecord(tx,root);
  // Reference-only items persisted on a prior recheck/correction are not
  // part of that row's raw automatic list. Track them separately from the
  // origins of actual raw personal additions in this history. A subsequent
  // correction's persisted record must not reset the latter.
  let persistedRefs:ManualReviewRef[]=[...(inherited?.refs??[])];
  let rawRefs:ManualReviewRef[]=[];
  let separate=inherited?.mode==='SEPARATE_REVIEW_REQUIRED';
  let neutral=inherited?.neutral===true;
  for(const line of chain){
    const current=await authorizedHistoryContent(tx,line.header,asOf,registerExpiry);
    if(!current)return null;
    if(line.creation.record){
      persistedRefs=[...line.creation.record.refs];
      separate ||= line.creation.record.mode==='SEPARATE_REVIEW_REQUIRED';
      neutral ||= line.creation.record.neutral===true;
    }
    const a=previous.alternativeExplanations,b=current.alternativeExplanations;
    const otherEqual=isDeepStrictEqual({...previous,alternativeExplanations:[]},{...current,alternativeExplanations:[]});
    const duplicate=new Set(b.map(x=>x.text)).size!==b.length;
    const prefix=b.length>=a.length&&a.every((x,i)=>sameText(x,b[i]!));
    const own=await verifyManualReviewSelf(tx,line.header,line.creation,scope.actor);
    const independent=prefix&&!duplicate&&otherEqual&&!line.creation.disputed&&line.creation.fromStatus!=='DISPUTED'&&own;
    if(!independent)separate=true;
    // Never choose an origin by its age, latest row or new array index.
    // Match the exact canonical value across adjacent immutable versions.
    // A unique survivor retains the ORIGINAL version/event/index. Reordering
    // changes the review mode, not authorship; a repeated value is ambiguous
    // and must not be treated as an independent freshly authored append.
    const counts=(items:readonly {text:string}[])=>{
      const result=new Map<string,number>();
      for(const item of items){const key=itemDigest(item);result.set(key,(result.get(key)??0)+1)}
      return result;
    };
    const priorCounts=counts(a),nextCounts=counts(b);
    const commonUnique=(items:readonly {text:string}[])=>items.map(itemDigest).filter(key=>priorCounts.get(key)===1&&nextCounts.get(key)===1);
    const reordered=!isDeepStrictEqual(commonUnique(a),commonUnique(b));
    rawRefs=rawRefs.flatMap(ref=>{
      if(ref.kind==='REMOVED')return [ref];
      const prior=priorCounts.get(ref.digest)??0,next=nextCounts.get(ref.digest)??0;
      if(next===0)return []; // actual deletion: no resurrection
      if(prior===0||prior>1&&next<prior){
        // With multiple indistinguishable occurrences, a reduction cannot
        // establish which origin survives. Keep a neutral review item but
        // do not reattribute a remaining string or recreate the old quote.
        separate=true;neutral=true;return [];
      }
      if(prior>1||next>1||reordered){
        separate=true;if(prior>1||next>1)neutral=true;
        return [{...ref,kind:'SEPARATE_REVIEW' as const}];
      }
      return [ref];
    });
    const created=new Set<string>();
    for(let i=0;i<b.length;i++){
      const item=b[i]!,digest=itemDigest(item);
      const prior=priorCounts.get(digest)??0,next=nextCounts.get(digest)??0;
      if(prior!==0){
        // A duplicate added alongside an existing identical entry cannot
        // be distinguished by array position. The previous reference (if
        // unambiguously continued) stays historical and separately visible.
        if(next>prior){separate=true;neutral=true}
        continue;
      }
      if(created.has(digest)){separate=true;neutral=true;continue}
      created.add(digest);
      if(next>1){separate=true;neutral=true}
      // A new exact value absent from the preceding row has one proven
      // creation event. Multiple identical additions in that same event
      // may be shown once for separate review, not as independent data.
      rawRefs.push({version:line.header.version,id:line.header.id,eventId:line.creation.eventId,index:i,digest,
        kind:independent&&next===1?'RETAINED_APPEND':'SEPARATE_REVIEW'});
    }
    const removed=[...priorCounts].filter(([digest,count])=>(nextCounts.get(digest)??0)<count);
    if(removed.length){
      separate=true;
      // Only the actual removing event is described. Do not expose a
      // deleted item or assign it as a new personal quote.
      rawRefs.push({version:line.header.version,id:line.header.id,eventId:line.creation.eventId,index:0,
        digest:hashPayload(removed.map(([digest,count])=>({digest,count:count-(nextCounts.get(digest)??0)}))),kind:'REMOVED'});
    }
    if(!own||!otherEqual||line.creation.disputed){separate=true;neutral=true}
    previous=current;
  }
  // Keep the two provenance ledgers independent. Only deduplicate the
  // very same immutable origin reference, never two authors/recordings
  // with matching text.
  let refs=[...new Map([...persistedRefs,...rawRefs].map(ref=>
    [`${ref.id}:${ref.eventId}:${ref.index}:${ref.digest}`,ref])).values()];
  const displayed:ManualReviewItem[]=[];for(const ref of refs)displayed.push(await resolveManualRef(tx,scope,ref,asOf,registerExpiry));
  const displayedCounts=new Map<string,number>();
  for(const item of displayed)if(item.text!==undefined)displayedCounts.set(item.text,(displayedCounts.get(item.text)??0)+1);
  refs=refs.map((ref,i)=>{
    const item=displayed[i];
    if(ref.kind==='RETAINED_APPEND'&&(!item?.text||candidate.alternativeExplanations.some(x=>x.text===item.text)||(displayedCounts.get(item.text)??0)>1)){
      separate=true;return {...ref,kind:'SEPARATE_REVIEW'};
    }
    return ref;
  });
  const mode=separate?'SEPARATE_REVIEW_REQUIRED':refs.length?'PRESERVABLE_APPEND':'AUTOMATIC_ONLY';
  return {mode,refs,rootId:root.id,rootVersion:root.version,...(neutral?{neutral:true}:{})};
}
export async function isDigitalUseRecheckCurrentBasisDisclosable(tx:Tx,input:ManualReviewScope&{formulationId:string;formulationVersion:number;releaseAt:Date;registerExpiry?:(d:Date)=>void}):Promise<boolean>{
  await authorize(tx,{...input,action:'CASE_READ'});
  const h=await exactManualHeader(tx,input);
  return h!==null&&h.id===input.formulationId&&h.version===input.formulationVersion&&!!await automaticRoot(tx,h)&&manualHeaderAccessible(tx,h,input.releaseAt,input.registerExpiry);
}
export async function readDigitalUseManualReview(tx:Tx,input:ManualReviewScope&{formulationId:string;formulationVersion:number;releaseAt:Date;candidate?:ProblemFormulationContent;registerExpiry?:(d:Date)=>void}){
  await authorize(tx,{...input,action:'CASE_READ'});
  const h=await exactManualHeader(tx,input);
  if(!h||h.id!==input.formulationId||h.version!==input.formulationVersion||!await automaticRoot(tx,h)||
    !await manualHeaderAccessible(tx,h,input.releaseAt,input.registerExpiry))return null;
  const record=input.candidate?await classifyManualHistory(tx,input,h,input.candidate,input.releaseAt,input.registerExpiry):await storedManualRecord(tx,h);
  if(!record)return null;
  const items=await projectManualRecord(tx,input,record,input.releaseAt,input.registerExpiry);
  if(record.neutral)items.push({kind:'UNAVAILABLE'});
  return {manualReview:record.mode,items,presentedRecheck:input.candidate===undefined};
}

// Release-only metadata never enters an envelope, idempotency storage, or
// schema. The route uses it only when this response has C02 provenance.
const manualResponseExpiry=new WeakMap<object,number|null>();
export function manualFormulationResponseExpiry(body:unknown):number|null|undefined {
  return typeof body==='object'&&body!==null?manualResponseExpiry.get(body):undefined;
}
async function projectFormulationEnvelope(
  tx: pg.PoolClient,
  caseId: string,
  result: Envelope
): Promise<Envelope> {
  if (result.current && (
    !await accessibleFormulationSources(tx, caseId, result.current) ||
    !await hasCurrentFormulationConsent(tx, result.current.dependencyRefs)
  )) {
    // Free text can carry private material anywhere in the snapshot.
    return { caseVersion: result.caseVersion, current: null };
  }
  if(result.current){
    const familyId=await getCaseById(tx,caseId).then(row=>row?.family_id);
    if(familyId){
      const scope={familyId,caseId};
      const header=await exactManualHeader(tx,scope);
      // The original non-C02 response contract remains unchanged. For a
      // reference-bearing case, no old serialized receipt may revive a
      // withheld exact version. Recheck only the receipt's own source gate.
      if(header&&await storedManualRecord(tx,header)){
        await lockFamily(tx,familyId);
        await lockCase(tx,caseId);
        const exact=await exactManualHeader(tx,scope,result.current.version);
        const at=(await sampleDatabaseReleaseClock(tx)).releaseAt;
        let sourceUntil:number|null=null;
        if(!exact||exact.id!==result.current.id||!await manualHeaderAccessible(tx,exact,at,date=>{sourceUntil=Math.min(sourceUntil??Infinity,date.getTime())}))
          return {caseVersion:result.caseVersion,current:null};
        const final=(await sampleDatabaseReleaseClock(tx)).releaseAt.getTime();
        if(sourceUntil!==null&&sourceUntil<=final)return {caseVersion:result.caseVersion,current:null};
        manualResponseExpiry.set(result,sourceUntil);
      }
    }
  }
  return result;
}

function envelope(caseVersion: number, row: ProblemFormulationRow | null): Envelope {
  const dto = row ? toProblemFormulationDto(row) : null;
  return {
    caseVersion,
    current: dto && dto.status !== 'SUPERSEDED' ? dto : null,
  };
}

function requestHash(payload: Record<string, unknown>): string {
  return hashPayload(payload);
}

async function acquireSlot(
  tx: pg.PoolClient,
  actor: ServiceActor,
  commandType: string,
  keyBytes: Buffer,
  hash: string
): Promise<IdempotencySlot> {
  const slot = await acquireIdempotencySlot(tx, {
    actorAccountId: actor.accountId,
    commandType,
    keyBytes,
    requestHash: hash,
  });
  if (slot.kind === 'MISMATCH') {
    throw httpError('IDEMPOTENCY_PAYLOAD_MISMATCH', 'Idempotency payload mismatch');
  }
  if (slot.kind === 'POISONED' || slot.kind === 'CONTENTION') {
    throw httpError('INTERNAL_ERROR', 'Idempotency slot unavailable');
  }
  return slot;
}

export interface CommandResult {
  status: number;
  body: unknown;
  etag: string | null;
}

const CONFIRMED_ASSESSMENT_RECEIPT_CASE = 'confirmedPriorAssessmentCaseId';

function recordAssessmentConfirmationScope(body: unknown, caseId: string | undefined): unknown {
  if (caseId === undefined) return body;
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new Error('Assessment confirmation receipt must be an object');
  }
  return { ...body, [CONFIRMED_ASSESSMENT_RECEIPT_CASE]: caseId };
}

function publicAssessmentConfirmationReceipt(body: unknown): unknown {
  if (typeof body !== 'object' || body === null) return body;
  const { [CONFIRMED_ASSESSMENT_RECEIPT_CASE]: _, ...publicBody } = body as Record<string, unknown>;
  return publicBody;
}

async function executeIdempotentBusiness(
  tx: pg.PoolClient,
  input: {
    actor: ServiceActor;
    commandType: string;
    caseId: string;
    keyBytes: Buffer;
    slot: IdempotencySlot;
    confirmedAssessmentCaseId?: string;
  },
  business: () => Promise<CommandResult>
): Promise<CommandResult> {
  if (input.slot.kind === 'REPLAY') {
    const publicBody = input.confirmedAssessmentCaseId === undefined
      ? input.slot.body : publicAssessmentConfirmationReceipt(input.slot.body);
    const body = publicBody as Envelope | null;
    return {
      status: input.slot.status,
      body: body?.current
        ? await projectFormulationEnvelope(tx, input.caseId, body)
        : publicBody,
      etag:
        body && typeof body.caseVersion === 'number'
          ? caseVersionEtag(body.caseVersion)
          : null,
    };
  }
  const savepoint = await openFormulationBusinessSavepoint(tx);
  try {
    const result = await business();
    const body = result.body as Envelope | null;
    const projected = body?.current
      ? { ...result, body: await projectFormulationEnvelope(tx, input.caseId, body) }
      : result;
    await savepoint.release();
    await completeIdempotency(tx, {
      actorAccountId: input.actor.accountId,
      commandType: input.commandType as never,
      keyBytes: input.keyBytes,
      status: result.status,
      body: recordAssessmentConfirmationScope(result.body, input.confirmedAssessmentCaseId),
    });
    return projected;
  } catch (error) {
    const typed =
      error instanceof ProblemFormulationError
        ? error.code === 'CORRECTION_NOOP' || error.code === 'REASSESSMENT_BASIS_INVALID'
          ? { statusCode: 422, code: 'VALIDATION_ERROR', message: error.message }
          : toHttpError(error.code, error.message)
        : (error as { statusCode?: number; code?: string; message?: string });
    if (
      typeof typed.statusCode === 'number' &&
      typed.statusCode >= 400 &&
      typed.statusCode < 500 &&
      typeof typed.code === 'string'
    ) {
      await savepoint.rollback();
      const body = { code: typed.code, message: typed.message ?? typed.code };
      await completeIdempotency(tx, {
        actorAccountId: input.actor.accountId,
        commandType: input.commandType as never,
        keyBytes: input.keyBytes,
        status: typed.statusCode,
        body: recordAssessmentConfirmationScope(body, input.confirmedAssessmentCaseId),
      });
      return { status: typed.statusCode, body, etag: null };
    }
    throw error;
  }
}

async function lockFamily(
  tx: pg.PoolClient,
  familyId: string
): Promise<void> {
  const locked = await lockFamilyForPrimaryDecision(tx, familyId);
  if (!locked) throw httpError('INTERNAL_ERROR', 'Family not visible');
}

async function lockCase(
  tx: pg.PoolClient,
  caseId: string
) {
  const row = await lockCaseForProblemFormulation(tx, caseId);
  if (!row) throw httpError('CASE_NOT_FOUND', 'Case not found');
  return row;
}

export interface MutationInput {
  actor: ServiceActor;
  familyId: string;
  caseId: string;
  expectedCaseVersion: number;
  idempotencyKey: string;
  session?:TokenPayload;
}

export interface PresentProblemFormulationInput extends MutationInput {
  content: ProblemFormulationContent;
}

export interface PreparedPresentProblemFormulation {
  /** Continue the already locked PRESENT command with the now-authorized candidate. */
  present(content: ProblemFormulationContent): Promise<CommandResult>;
}

export interface PrepareProblemFormulationInput {
  actor: ServiceActor;
  familyId: string;
  caseId: string;
  content: ProblemFormulationContent;
}

export interface PreparedProblemFormulationOwnerResult {
  /**
   * Exact mandatory dependency set computed by the Slice 8 owner from the
   * authoritative Evidence + current Compliance facts. Callers may add
   * non-owner provenance dependencies, but must never recompute this set.
   */
  mandatoryDependencyRefs: DependencyRef[];
}

/**
 * Caller-owned preparation seam for downstream composers such as Slice 12.
 *
 * This is not a second Problem Formulation implementation. It exposes the
 * existing owner pipeline:
 *   authorize -> validateFormulationContent -> processingPersonIds
 *   -> runComplianceGate -> mandatoryDependencies
 *
 * Crucially it acquires NO Family/Case row lock. The caller can therefore use
 * it to build an owner-valid candidate before invoking
 * presentProblemFormulationInTransaction(), whose authoritative implementation
 * still owns Family -> Case -> Problem Formulation lock ordering.
 */
export async function prepareProblemFormulationInTransaction(
  tx: pg.PoolClient,
  input: PrepareProblemFormulationInput
): Promise<PreparedProblemFormulationOwnerResult> {
  await authorize(tx, {
    actor: input.actor,
    familyId: input.familyId,
    caseId: input.caseId,
    action: 'CASE_PRESENT_PROBLEM_FORMULATION',
  });

  const caseRow = await getCaseById(tx, input.caseId);
  if (!caseRow) throw httpError('CASE_NOT_FOUND', 'Case not found');

  const authoritative = await validateAccessibleFormulationContent(
    tx,
    input.caseId,
    input.content
  );
  const persons = await processingPersonIds(tx, {
    actor: input.actor,
    caseRow,
    authoritative,
  });
  const compliance = await runComplianceGate(tx, persons);

  return {
    mandatoryDependencyRefs: mandatoryDependencies(authoritative, compliance),
  };
}

/** The RLS context every Slice 8 command runs under (public and in-tx alike). */
function familyManagementRlsContext(input: {
  actor: ServiceActor;
  familyId: string;
}): { familyId: string; accountId: string; personId: string; purpose: string } {
  return {
    familyId: input.familyId,
    accountId: input.actor.accountId,
    personId: input.actor.personId,
    purpose: 'FAMILY_MANAGEMENT',
  };
}

function primaryBinding(row:ProblemFormulationRow) {
  return {producer:'DETERMINISTIC_DIGITAL_USE_V1', caseId:row.case_id, formulationId:row.id, version:row.version,
    digest:createHash('sha256').update(row.primary_problem.text,'utf8').digest('hex')};
}

export async function readHistoricalPrimary(
  input:Omit<AuthorizedCaseReadInput<unknown>,'callback'>,
): Promise<{ body: HistoricalProblemPrimaryType; sessionUntil: number; sourceUntil: number | null }> {
  return withAuthorizedCaseRead({...input, async callback(ctx) {
    const {tx,actor,caseRow,familyId}=ctx;
    const sessionEnd=ctx.tokenPayload.exp*1000;
    const hidden = { body: { sourceDisclosure: 'HIDDEN' } as const, sessionUntil: sessionEnd, sourceUntil: null };
    if (!await readCaregiverWithdrawalHistory(tx,caseRow,actor)) return hidden;
    const last=await readLastFormulationCreationAtClosure(tx,familyId,caseRow.id,caseRow.version);
    if (!last) return hidden;
    const requested=await getProblemFormulationByVersion(tx,caseRow.id,last.formulation_version);
    if (!requested || requested.family_id!==familyId) return hidden;
    const row=await lockProblemFormulationByIdAndVersion(tx,caseRow.id,requested.id,last.formulation_version);
    if (!row || row.family_id!==familyId) return hidden;
    const source=await readUniquePrimaryOrigin(tx,familyId,row.id);
    if (!source || source.actor_account_id!==last.actor_account_id || source.event_type!==last.event_type ||
        source.case_version!==last.case_version || !isDeepStrictEqual(source.binding,primaryBinding(row))) return hidden;
    const content=contentOf(row);
    const stored=canonicalEvidenceRefs(content.dependencyRefs.flatMap(d=>d.type==='EVIDENCE'?[d.evidence]:[]));
    if (!stored.length) return hidden;
    for(const dep of [...content.dependencyRefs].filter(d=>d.type==='CONSENT').sort((a,b)=>a.id.localeCompare(b.id))) {
      const chain=await lockGuardianConsentChainHead(tx,dep.id);
      if (!chain || chain.target.id!==chain.head.id) return hidden;
    }
    const participants=await lockAssessmentCaseParticipantPersonIds(tx,caseRow.id);
    const target=await readDigitalUseAssessmentTarget(tx,caseRow.id);
    if (!target) return hidden;
    try {
      const refs=canonicalEvidenceRefs([...content.evidenceRefs,...stored]);
      const authority=await deriveAuthoritativeEvidenceSet(tx,caseRow.id,{evidenceRefs:refs,conflicts:content.conflicts});
      const persons=deriveProcessingPersonIds({actorPersonId:actor.personId,caseCreatorPersonId:caseRow.created_by_person_id,
        activeParticipantPersonIds:[...participants,target],authoritativeMembers:authority.members});
      const compliance=await runComplianceGate(tx,persons);
      if (!isDependencySubset(mandatoryDependencies(authority,compliance),content.dependencyRefs)) return hidden;
      const {releaseAt}=await ctx.sampleReleaseClock();
      const exact=await readExactFormulationDisclosure(tx,{caseId:caseRow.id,formulationId:row.id,
        formulationVersion:row.version,row,releaseAt});
      if (exact.state!=='AVAILABLE') return hidden;
      const live=await deriveAuthoritativeEvidenceSet(tx,caseRow.id,{evidenceRefs:refs,conflicts:content.conflicts},releaseAt);
      if (!isDeepStrictEqual(canonicalEvidenceRefs(live.refs),stored) ||
          live.members.some(m=>!m.usable || m.caseId!==caseRow.id || m.familyId!==familyId) ||
          !await accessibleFormulationSources(tx,caseRow.id,content,stored,undefined,releaseAt)) return hidden;
      await revalidateStoredEvidenceDependencies(tx,caseRow.id,content.dependencyRefs,releaseAt);
      let sourceUntil: number | null = null;
      for(const m of live.members) if(m.validUntil) {
        ctx.registerNonProtectedExpiry(m.validUntil);
        sourceUntil = Math.min(sourceUntil ?? Infinity, m.validUntil.getTime());
      }
      return { body: {sourceDisclosure: 'DIRECT' as const, primaryProblem: row.primary_problem.text}, sessionUntil: sessionEnd, sourceUntil };
    } catch (e) {
      if (isAssessmentCaseComplianceDenial(e) ||
          e instanceof ProblemFormulationError && (e.code === 'PROBLEM_FORMULATION_EVIDENCE_INVALID' ||
          e.code === 'PROBLEM_FORMULATION_DEPENDENCY_INVALID')) return hidden;
      throw e;
    }
  }});
}

export async function getCurrentProblemFormulationView(
  pool: pg.Pool,
  input: { actor: ServiceActor; familyId: string; caseId: string }
): Promise<Envelope> {
  return withRlsTransaction(
    pool,
    {
      familyId: input.familyId,
      accountId: input.actor.accountId,
      personId: input.actor.personId,
      purpose: 'FAMILY_MANAGEMENT',
    },
    async (tx) => {
      await authorize(tx, {
        actor: input.actor,
        familyId: input.familyId,
        caseId: input.caseId,
        action: 'CASE_READ',
      });
      const caseRow = await getCaseById(tx, input.caseId);
      if (!caseRow) throw httpError('CASE_NOT_FOUND', 'Case not found');
      const current = await getCurrentProblemFormulation(tx, input.caseId);
      return projectFormulationEnvelope(tx, input.caseId, envelope(caseRow.version, current));
    }
  );
}

/** Ordinary HTTP current projection with session and original-source release.
 * The first lookup only asks whether a C02 record exists; its result cannot
 * authorize or produce history text. */
export async function readPublicManualCurrent(input:Omit<AuthorizedCaseReadInput<unknown>,'callback'> & ManualReviewScope){
  const found=await withRlsTransaction(input.pool,familyManagementRlsContext(input),async(tx)=>{
    await authorize(tx,{...input,action:'CASE_READ'});
    const h=await exactManualHeader(tx,input);
    return h!==null&&(await storedManualRecord(tx,h))!==null;
  });
  if(!found)return null;
  return withAuthorizedCaseRead({...input,callback:async ctx=>{
    const scope={actor:ctx.actor,familyId:ctx.familyId,caseId:ctx.caseRow.id};
    const h=await exactManualHeader(ctx.tx,scope);
    const empty={caseVersion:ctx.caseRow.version,current:null};
    if(!h)return {body:empty,sessionUntil:ctx.tokenPayload.exp*1000,sourceUntil:null};
    const {releaseAt}=await sampleDatabaseReleaseClock(ctx.tx);
    let sourceUntil:number|null=null;
    const register=(date:Date)=>{ctx.registerNonProtectedExpiry(date);sourceUntil=Math.min(sourceUntil??Infinity,date.getTime())};
    if(!await manualHeaderAccessible(ctx.tx,h,releaseAt,register))return {body:empty,sessionUntil:ctx.tokenPayload.exp*1000,sourceUntil};
    const row=await getProblemFormulationByVersion(ctx.tx,scope.caseId,h.version);
    if(!row||row.id!==h.id)return {body:empty,sessionUntil:ctx.tokenPayload.exp*1000,sourceUntil};
    const body=envelope(ctx.caseRow.version,row);
    const record=await storedManualRecord(ctx.tx,h);
    if(record&&body.current){
      const items=await projectManualRecord(ctx.tx,scope,record,releaseAt,register);
      body.current.alternativeExplanations=[...body.current.alternativeExplanations,...items.flatMap(x=>x.kind==='RETAINED_APPEND'&&x.text!==undefined?[{text:x.text}]:[])];
    }
    await ctx.sampleReleaseClock();
    return {body,sessionUntil:ctx.tokenPayload.exp*1000,sourceUntil};
  }});
}
async function withVerifiedManualMutation<T>(pool:pg.Pool,input:MutationInput,work:(tx:Tx)=>Promise<T>):Promise<T>{
  if(!input.session)return withRlsTransaction(pool,familyManagementRlsContext(input),work);
  return withIdentityTransaction(pool,{accountId:input.actor.accountId,purpose:'SELF_IDENTITY'},async tx=>{
    await assertIdentityContextMatches(tx,{...input.actor,purpose:'SELF_IDENTITY'});
    const account=await getAccountById(tx,input.actor.accountId,'FOR SHARE');
    const person=await getPersonByAccountId(tx,input.actor.accountId);
    if(!account||!person||person.id!==input.actor.personId||input.session!.accountId!==input.actor.accountId||
      !hasAuthenticatedSessionAuthority({status:account.status,sessionEpoch:account.session_epoch},input.session!.epoch)||
      (await lockPersonForRead(tx,person.id))?.account_id!==input.actor.accountId)throw httpError('UNAUTHENTICATED');
    await setProblemFormulationFamilyManagementIdentity(tx, input.actor.accountId);
    await assertIdentityContextMatches(tx,familyManagementRlsContext(input));
    const family=await resolveCurrentFamily(tx,input.actor.personId);
    if(family.status!=='RESOLVED'||family.family.id!==input.familyId)throw httpError('CASE_NOT_FOUND');
    await setFamilyContext(tx,input.familyId,input.actor.personId,'FAMILY_MANAGEMENT');
    await assertIdentityContextMatches(tx,familyManagementRlsContext(input));
    if((await sampleDatabaseReleaseClock(tx)).releaseAt.getTime()>=input.session!.exp*1000)throw httpError('UNAUTHENTICATED');
    const result=await work(tx);
    const releaseAt=(await sampleDatabaseReleaseClock(tx)).releaseAt.getTime();
    if(releaseAt>=input.session!.exp*1000)throw httpError('UNAUTHENTICATED');
    const body=(result as {body?:unknown})?.body;
    const until=manualFormulationResponseExpiry(body);
    if(until!==undefined&&until!==null&&releaseAt>=until)throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID');
    return result;
  });
}

async function resolveAssessmentStatement(
  tx: pg.PoolClient,
  input: AssessmentStartInput,
  caseVersion: number,
): Promise<EvidenceRef | null> {
  if (!input.digitalUse) return resolveTraceableStatement(tx, input.caseId);
  const initial = await getAssessmentInitialStatement(tx, input.familyId, input.caseId);
  const receiptId = input.digitalUse.initialStatementId;
  if (!initial) return receiptId === undefined ? resolveTraceableStatement(tx, input.caseId) : null;
  if (
    initial.initial_statement_case_version !== caseVersion ||
    initial.actor_account_id !== input.actor.accountId ||
    initial.source_person_id !== input.actor.personId ||
    (receiptId !== undefined && receiptId !== initial.id)
  ) return null;
  return { type: 'DIALOGUE_MESSAGE', id: initial.id };
}

type AssessmentScope = { actor: ServiceActor; familyId: string; caseId: string };

export function isAssessmentCaseComplianceDenial(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) return false;
  const { code } = error;
  return AGE_GATE_REASON_CODES.some((reason) => ageGatePublicReasonCode(reason) === code);
}

/** Apply the existing 008 CASE gate to a proposed target as well as the shared basis. */
export async function assertAssessmentCaseTargetCompliance(tx: pg.PoolClient, personId: string): Promise<void> {
  await runComplianceGate(tx, [personId]);
}

async function readOwnedAssessmentStatement(
  tx: pg.PoolClient, input: AssessmentScope, caseRow: CaseRow, versionBasis: 'CURRENT' | 'PRIOR' = 'PRIOR',
) {
  await authorize(tx, { ...input, action: 'CASE_READ' });
  const initial = await getAssessmentInitialStatement(tx, input.familyId, caseRow.id);
  if (!initial || initial.actor_account_id !== input.actor.accountId ||
      initial.source_person_id !== input.actor.personId ||
      (versionBasis === 'CURRENT'
        ? initial.initial_statement_case_version !== caseRow.version
        : initial.initial_statement_case_version >= caseRow.version)) {
    throw httpError('TRACEABLE_PROBLEM_STATEMENT_REQUIRED');
  }

  const carrier = { type: 'DIALOGUE_MESSAGE', id: initial.id } as const;
  const { members } = await resolveEvidenceRefs(tx, caseRow.id, [carrier]);
  const source = members.get(canonicalEvidenceKey(carrier));
  if (!source?.usable || source.caseId !== caseRow.id || source.familyId !== input.familyId) {
    throw httpError('TRACEABLE_PROBLEM_STATEMENT_REQUIRED');
  }
  return { initial, carrier, source };
}

async function assertAssessmentSourceCaseCompliance(
  tx: pg.PoolClient, input: AssessmentScope, caseRow: CaseRow,
  source: Awaited<ReturnType<typeof readOwnedAssessmentStatement>>['source'],
  targetPersonId?: string,
): Promise<void> {
  const participants = await lockAssessmentCaseParticipantPersonIds(tx, caseRow.id);
  await runComplianceGate(tx, deriveProcessingPersonIds({
    actorPersonId: input.actor.personId,
    caseCreatorPersonId: caseRow.created_by_person_id,
    activeParticipantPersonIds: targetPersonId === undefined ? participants : [...participants, targetPersonId],
    authoritativeMembers: [source],
  }));
}

/** Internal 012 qualification of the actual 008 candidate evidence, not client ids.
 * The read-only path uses an MVCC snapshot; mutation callers hold Family/Case
 * before reading the locked participant set and then sorted compliance rows.
 */
export async function assertAfterAdviceCandidateSubjects(
  tx: pg.PoolClient,
  input: AssessmentScope & { targetPersonId: string },
  basis: Pick<ProblemFormulationContent, 'evidenceRefs' | 'conflicts'>,
  readOnly: boolean
): Promise<void> {
  try {
    await authorize(tx, { ...input, action: 'CASE_PRESENT_PROBLEM_FORMULATION' });
    const caseRow = await getCaseById(tx, input.caseId);
    if (!caseRow || caseRow.family_id !== input.familyId) throw httpError('CASE_NOT_FOUND');
    if (await readDigitalUseAssessmentTarget(tx, input.caseId) !== input.targetPersonId) {
      throw httpError('COMPLIANCE_BLOCKED');
    }
    const participants = await (readOnly ? resolveActiveCaseParticipantPersonIds : lockAssessmentCaseParticipantPersonIds)(tx, caseRow.id);
    const authoritative = await deriveAuthoritativeEvidenceSet(tx, caseRow.id, basis);
    if (authoritative.members.some(member => !member.usable || member.caseId !== caseRow.id ||
        member.familyId !== input.familyId) ||
        (await listFormulationAccessibleEvidenceRefs(tx, caseRow.id, authoritative.refs)).length !== authoritative.refs.length) {
      throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID');
    }
    await runComplianceGate(tx, deriveProcessingPersonIds({
      actorPersonId: input.actor.personId,
      caseCreatorPersonId: caseRow.created_by_person_id,
      activeParticipantPersonIds: [...participants, input.targetPersonId],
      authoritativeMembers: authoritative.members,
    }), 'INTERNAL', readOnly);
  } catch (error) {
    if (isAssessmentCaseComplianceDenial(error) ||
        (error instanceof ProblemFormulationError && error.code === 'PROBLEM_FORMULATION_EVIDENCE_INVALID')) {
      throw httpError('COMPLIANCE_BLOCKED');
    }
    throw error;
  }
}

/**
 * A successful outer 012 command may return only its original 008 PRESENT
 * receipt under current authority. Do not rebuild a new candidate or use the
 * current formulation. Lock the same inner key before Family/Case.
 */
export async function prepareAfterAdviceOriginalReceipt(
  tx: pg.PoolClient,
  input: MutationInput & { targetPersonId: string }
): Promise<(asOf: Date) => Promise<Date | null>> {
  try {
    const deny = () => httpError('COMPLIANCE_BLOCKED');
    await authorize(tx, { ...input, action: 'CASE_PRESENT_PROBLEM_FORMULATION' });
    const keyBytes = caseIdempotencyKeyBytes(input.idempotencyKey);
    await lockIdempotencyKey(tx, input.actor.accountId, 'PROBLEM_FORMULATION_PRESENT',
      `CASE_IDEMPOTENCY_BYTES_V1:${keyBytes.toString('hex')}`);
    if (!await lockFamilyForPrimaryDecision(tx, input.familyId)) throw httpError('CASE_NOT_FOUND');
    const caseRow = await lockCase(tx, input.caseId);
    if (caseRow.family_id !== input.familyId || caseRow.status !== 'OPEN' || !caseRow.is_primary) {
      throw httpError('CASE_NOT_FOUND');
    }
    if (await readDigitalUseAssessmentTarget(tx, input.caseId) !== input.targetPersonId) throw deny();
    const receipt = await getReservedIdempotency(tx, {
      actorAccountId: input.actor.accountId, commandType: 'PROBLEM_FORMULATION_PRESENT',
      keyBytes, legacyKeyText: null,
    });
    const envelope = receipt?.response_body as Envelope | null;
    const proof = envelope?.current;
    if (receipt?.response_status !== 200 || !proof || proof.caseId !== input.caseId ||
        proof.sceneFit !== 'DIGITAL_USE' || proof.status !== 'PRESENTED' ||
        envelope!.caseVersion !== input.expectedCaseVersion + 1 || caseRow.version < envelope!.caseVersion ||
        typeof proof.id !== 'string' || !Number.isSafeInteger(proof.version) || proof.version < 1) throw deny();
    const original = await lockProblemFormulationByIdAndVersion(tx, input.caseId, proof.id, proof.version);
    if (!original || original.family_id !== input.familyId) throw deny();
    const content = contentOf(original);
    const proofContent = Object.fromEntries(Object.keys(content).map(key => [key, proof[key as keyof typeof proof]]));
    if (!isDeepStrictEqual(proofContent, content) ||
        receipt.request_hash !== requestHash({
          familyId: input.familyId, caseId: input.caseId,
          expectedCaseVersion: input.expectedCaseVersion, candidate: content,
        })) throw deny();

    const participants = await lockAssessmentCaseParticipantPersonIds(tx, caseRow.id);
    // The original stored Evidence dependencies also include the full
    // conflict-group member set captured at original PRESENT.
    const storedRefs = canonicalEvidenceRefs(content.dependencyRefs.flatMap(
      dep => dep.type === 'EVIDENCE' ? [dep.evidence] : []));
    const originalRefs = canonicalEvidenceRefs([...content.evidenceRefs, ...storedRefs]);
    const readAuthority = async (asOf?: Date) => {
      const authority = await deriveAuthoritativeEvidenceSet(tx, caseRow.id, {
        evidenceRefs: originalRefs, conflicts: content.conflicts,
      }, asOf);
      if (!isDeepStrictEqual(canonicalEvidenceRefs(authority.refs), storedRefs) ||
          authority.members.some(member => !member.usable || member.caseId !== caseRow.id ||
            member.familyId !== input.familyId) ||
          !await accessibleFormulationSources(tx, caseRow.id, content, storedRefs, undefined, asOf)) throw deny();
      return authority;
    };
    const authority = await readAuthority();
    const persons = deriveProcessingPersonIds({
      actorPersonId: input.actor.personId, caseCreatorPersonId: caseRow.created_by_person_id,
      activeParticipantPersonIds: [...participants, input.targetPersonId],
      authoritativeMembers: authority.members,
    });
    const compliance = await runComplianceGate(tx, persons);
    if (!isDependencySubset(mandatoryDependencies(authority, compliance), content.dependencyRefs)) throw deny();
    // Recheck the complete original authority and all stored dependencies.
    // Its finite earliest deadline covers the dependency snapshot and all
    // conflict-group peers, not just the client-visible evidence refs.
    // The caller compares this bound with the final post-query DB clock.
    return async (asOf: Date) => {
      try {
        const verified = await readAuthority(asOf);
        await revalidateStoredEvidenceDependencies(tx, caseRow.id, content.dependencyRefs, asOf);
        if (!await hasCurrentFormulationConsent(tx, content.dependencyRefs)) throw deny();
        let earliestEvidenceExpiry: Date | null = null;
        for (const member of verified.members) {
          if (member.validUntil !== null &&
              (earliestEvidenceExpiry === null || member.validUntil < earliestEvidenceExpiry)) {
            earliestEvidenceExpiry = member.validUntil;
          }
        }
        return earliestEvidenceExpiry;
      } catch (error) {
        if (error instanceof ProblemFormulationError) throw deny();
        throw error;
      }
    };
  } catch (error) {
    if (isAssessmentCaseComplianceDenial(error) || error instanceof ProblemFormulationError) {
      throw httpError('COMPLIANCE_BLOCKED');
    }
    throw error;
  }
}

function confirmedAssessmentRequestHash(scope: {
  familyId: string; caseId: string; expectedCaseVersion: number; targetPersonId: string;
}): string {
  return requestHash({
    familyId: scope.familyId,
    caseId: scope.caseId,
    expectedCaseVersion: scope.expectedCaseVersion,
    targetPersonId: scope.targetPersonId,
    mode: 'CONFIRMED_PRIOR_INITIAL_PROBLEM_STATEMENT',
  });
}

export function isConfirmedAssessmentReceiptForCase(
  receipt: ReservedIdempotency | null,
  scope: { familyId: string; caseId: string; targetPersonId: string },
): boolean {
  if (receipt === null || typeof receipt.response_body !== 'object' || receipt.response_body === null) return false;
  const body = receipt.response_body as Record<string, unknown>;
  if (Object.hasOwn(body, CONFIRMED_ASSESSMENT_RECEIPT_CASE)) {
    return body[CONFIRMED_ASSESSMENT_RECEIPT_CASE] === scope.caseId;
  }
  // A successful response from before the internal scope was added includes
  // the advanced version. Its existing digest still proves the exact mode,
  // Case and originally bound target without reading or changing the receipt.
  return receipt.response_status === 200 && isPositiveCaseVersion(body.caseVersion) && body.caseVersion > 1 &&
    receipt.request_hash === confirmedAssessmentRequestHash({ ...scope, expectedCaseVersion: body.caseVersion - 1 });
}

function isPositiveCaseVersion(version: unknown): version is number {
  return typeof version === 'number' && Number.isSafeInteger(version) && version > 0;
}

async function authorizeAssessmentIntake(tx: pg.PoolClient, input: AssessmentScope, caseRow: CaseRow) {
  await authorize(tx, { ...input, action: 'CASE_START_ASSESSMENT' });
  if (caseRow.phase !== 'INTAKE' || caseRow.status !== 'OPEN' || !caseRow.is_primary) {
    throw httpError('TRACEABLE_PROBLEM_STATEMENT_REQUIRED');
  }
}

export async function requireCurrentAssessmentStatement(
  tx: pg.PoolClient, input: AssessmentScope, caseRow: CaseRow, assertUnstartedProjection: () => Promise<void>,
): Promise<string> {
  await authorizeAssessmentIntake(tx, input, caseRow);
  const { carrier, source } = await readOwnedAssessmentStatement(tx, input, caseRow, 'CURRENT');
  await assertUnstartedProjection();
  await assertAssessmentSourceCaseCompliance(tx, input, caseRow, source);
  return carrier.id;
}

/** Shared by the locked Case read and the authoritative first-start transaction. */
export async function requireReturnedAssessmentBasis(
  tx: pg.PoolClient,
  input: AssessmentScope,
  caseRow: CaseRow,
  assertUnstartedProjection: () => Promise<void>,
) {
  await authorizeAssessmentIntake(tx, input, caseRow);
  const { initial, carrier, source } = await readOwnedAssessmentStatement(tx, input, caseRow);
  const [assigned, revoked] = await readAssessmentReturnHistory(tx, input.familyId, caseRow.id);
  if (assigned?.event_type !== 'CASE_PRIMARY_ASSIGNED' || revoked?.event_type !== 'CASE_PRIMARY_REVOKED' ||
      !isPositiveCaseVersion(assigned.version) || !isPositiveCaseVersion(revoked.version) ||
      assigned.primary !== true || revoked.primary !== false ||
      typeof assigned.other_case_id !== 'string' || assigned.other_case_id === caseRow.id ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(assigned.other_case_id) ||
      assigned.other_case_id !== revoked.other_case_id ||
      !(initial.initial_statement_case_version < revoked.version &&
        revoked.version < assigned.version && assigned.version <= caseRow.version)) {
    throw httpError('TRACEABLE_PROBLEM_STATEMENT_REQUIRED');
  }
  await assertUnstartedProjection();
  if (assigned.started) throw httpError('TRACEABLE_PROBLEM_STATEMENT_REQUIRED');
  await assertAssessmentSourceCaseCompliance(tx, input, caseRow, source);
  return { carrier, sourceCaseVersion: initial.initial_statement_case_version };
}

/**
 * Slice 8 same-transaction composition seam (post-merge owner remediation).
 *
 * Slice 12 must be able to run an authoritative Slice 8 command inside a
 * CALLER-OWNED transaction so that
 *   `StartAssessment` + `A1001 initialization`
 * and
 *   `Assessment final Scene effects` + `PresentProblemFormulation`
 * commit or roll back as one atomic unit.
 *
 * There is exactly ONE authoritative implementation per command:
 *
 *   startAssessment(pool)            --withRlsTransaction--> startAssessmentAuthoritativeCommand(tx)
 *   startAssessmentInTransaction(tx) ----------------------> startAssessmentAuthoritativeCommand(tx)
 *
 * Caller-owned contract (this seam NEVER opens a second transaction):
 * 1. the caller owns BEGIN / COMMIT / ROLLBACK; this seam issues none of them
 *    and never rolls back the caller transaction itself;
 * 2. the passed client is the ONLY connection used — no second pool checkout;
 * 3. the caller has already established the identity + Family RLS context for
 *    `input.actor` / `input.familyId` (`app.set_identity_context` +
 *    `app.set_family_context`, purpose `FAMILY_MANAGEMENT`). This seam never
 *    re-establishes or overwrites that context, so authorization and RLS stay
 *    exactly as fail-closed as the public path;
 * 4. the caller MUST NOT hold a row lock on the target Case before calling.
 *    The canonical lock order Family -> Case -> Problem Formulation resources
 *    is acquired INSIDE this seam; pre-locking the Case in the caller would
 *    invert that order and reintroduce deadlock risk;
 * 5. idempotency (`CASE_START_ASSESSMENT`) stays owned by this authoritative
 *    core. Slot acquisition, the business SAVEPOINT and completion all belong
 *    to the caller's outer transaction and therefore roll back with it.
 *
 * Return value, HTTP status and error vocabulary are identical to the public
 * command; no second error mapping exists.
 */
async function startAssessmentAuthoritativeCommand(
  tx: pg.PoolClient,
  input: AssessmentStartInput
): Promise<CommandResult> {
  await authorize(tx, {
    actor: input.actor,
    familyId: input.familyId,
    caseId: input.caseId,
    action: 'CASE_START_ASSESSMENT',
  });

  const hash = input.digitalUse?.returnConfirmation
    ? confirmedAssessmentRequestHash({ ...input, targetPersonId: input.digitalUse.targetPersonId })
    : requestHash({
        familyId: input.familyId,
        caseId: input.caseId,
        expectedCaseVersion: input.expectedCaseVersion,
        ...(input.digitalUse ? { targetPersonId: input.digitalUse.targetPersonId } : {}),
        ...(input.digitalUse?.initialStatementId === undefined
          ? {}
          : { mode: 'INITIAL_PROBLEM_STATEMENT', initialStatementId: input.digitalUse.initialStatementId }),
      });
  const keyBytes = caseIdempotencyKeyBytes(input.idempotencyKey);
  const slot = await acquireSlot(
    tx,
    input.actor,
    'CASE_START_ASSESSMENT',
    keyBytes,
    hash
  );
  const lockAssessmentCase = async () => {
    await lockFamily(tx, input.familyId);
    return lockCase(tx, input.caseId);
  };
  if (input.digitalUse?.returnConfirmation && slot.kind === 'REPLAY' && slot.status === 200) {
    const caseRow = await lockAssessmentCase();
    await authorize(tx, { ...input, action: 'CASE_START_ASSESSMENT' });
    const { source } = await readOwnedAssessmentStatement(tx, input, caseRow);
    if (!(await isFamilyMember(tx, input.familyId, input.digitalUse.targetPersonId))) {
      throw httpError('TARGET_SCOPE_INVALID');
    }
    await assertAssessmentSourceCaseCompliance(tx, input, caseRow, source, input.digitalUse.targetPersonId);
  }
  let sceneCarrier: EvidenceRef | undefined;
  const result = await executeIdempotentBusiness(
    tx,
    {
      actor: input.actor,
      commandType: 'CASE_START_ASSESSMENT',
      caseId: input.caseId,
      keyBytes,
      slot,
      ...(input.digitalUse?.returnConfirmation ? { confirmedAssessmentCaseId: input.caseId } : {}),
    },
    async () => {
      const caseRow = await lockAssessmentCase();
      assertCaseGuards(caseRow, input.expectedCaseVersion, 'INTAKE');
      let carrier: EvidenceRef;
      let confirmationAudit: Record<string, unknown> = {};
      if (input.digitalUse?.returnConfirmation) {
        const confirmation = input.digitalUse.returnConfirmation;
        const basis = await requireReturnedAssessmentBasis(tx, input, caseRow,
          () => confirmation.assertUnstartedProjection(tx, caseRow.id));
        await confirmation.confirmTarget(tx);
        await input.digitalUse.bindTarget(tx);
        carrier = basis.carrier;
        confirmationAudit = {
          mode: 'CONFIRMED_PRIOR_INITIAL_PROBLEM_STATEMENT',
          sourceMessageId: carrier.id,
          sourceCaseVersion: basis.sourceCaseVersion,
          confirmedCaseVersion: input.expectedCaseVersion,
          confirmedByPersonId: input.actor.personId,
          targetPersonId: input.digitalUse.targetPersonId,
        };
      } else {
        if (input.digitalUse?.initialStatementId === undefined &&
            await getLockedCaseCreationMode(tx, caseRow.id) === 'START_PRIMARY') {
          throw pfError('TRACEABLE_PROBLEM_STATEMENT_REQUIRED');
        }
        await input.digitalUse?.bindTarget(tx);

        const statement = await resolveAssessmentStatement(tx, input, caseRow.version);
        if (!statement) throw pfError('TRACEABLE_PROBLEM_STATEMENT_REQUIRED');
        carrier = statement;

        const carrierResolution = await resolveEvidenceRefs(tx, input.caseId, [carrier]);
        const carrierMember = carrierResolution.members.get(canonicalEvidenceKey(carrier));
        if (
          !carrierMember ||
          !carrierMember.usable ||
          carrierMember.caseId !== input.caseId ||
          carrierMember.familyId !== input.familyId ||
          (carrier.type === 'ASSERTION' && carrierMember.assertionKind !== 'STATEMENT')
        ) {
          throw pfError('TRACEABLE_PROBLEM_STATEMENT_REQUIRED');
        }
        const carrierMembers = [carrierMember];
        const participants = await resolveActiveCaseParticipantPersonIds(tx, input.caseId);
        const target = await readDigitalUseAssessmentTarget(tx, input.caseId);
        const personIds = deriveProcessingPersonIds({
          actorPersonId: input.actor.personId,
          caseCreatorPersonId: caseRow.created_by_person_id,
          activeParticipantPersonIds: target ? [...participants, target] : participants,
          authoritativeMembers: carrierMembers,
        });
        await runComplianceGate(tx, personIds);
      }

      const updated = await advanceCasePhaseAndVersion(tx, {
        caseId: input.caseId,
        expectedVersion: input.expectedCaseVersion,
        fromPhase: 'INTAKE',
        toPhase: 'ASSESSMENT',
      });

      await insertProblemFormulationCaseEvent(tx, {
        familyId: input.familyId,
        caseId: input.caseId,
        actorAccountId: input.actor.accountId,
        eventType: 'CASE_ASSESSMENT_STARTED',
        metadata: {
          fromPhase: 'INTAKE',
          toPhase: 'ASSESSMENT',
          version: updated.version,
        },
      });
      await insertProblemFormulationAudit(tx, {
        familyId: input.familyId,
        caseId: input.caseId,
        actorAccountId: input.actor.accountId,
        eventType: 'CASE_ASSESSMENT_STARTED',
        resourceType: 'CASE',
        resourceId: input.caseId,
        metadata: {
          fromPhase: 'INTAKE',
          toPhase: 'ASSESSMENT',
          version: updated.version,
          ...confirmationAudit,
        },
      });

      sceneCarrier = carrier;
      const body = envelope(updated.version, null);
      return { status: 200, body, etag: caseVersionEtag(updated.version) };
    }
  );
  // Keep Scene initialization outside sticky business rejections but inside
  // the caller transaction. A failed write also rolls back the owner's slot.
  if (result.status === 200 && sceneCarrier) {
    await input.digitalUse?.initializeScene(tx, sceneCarrier);
  }
  return result;
}

/**
 * Public entry point. External behavior is unchanged: this function owns its
 * RLS transaction and delegates to the same authoritative core as the in-tx
 * seam.
 */
export async function startAssessment(
  pool: pg.Pool,
  input: MutationInput
): Promise<CommandResult> {
  try {
    return await withRlsTransaction(pool, familyManagementRlsContext(input), (tx) =>
      startAssessmentAuthoritativeCommand(tx, input)
    );
  } catch (error) {
    return mapServiceError(error);
  }
}

/**
 * Caller-owned transaction entry point. The caller owns BEGIN / COMMIT /
 * ROLLBACK and has already established the RLS context; see the contract on
 * `startAssessmentAuthoritativeCommand` for the full precondition list.
 */
type AssessmentStartInput = MutationInput & {
  readonly digitalUse?: {
    readonly targetPersonId: string;
    readonly initialStatementId?: string;
    readonly returnConfirmation?: {
      readonly assertUnstartedProjection: (tx: pg.PoolClient, caseId: string) => Promise<void>;
      readonly confirmTarget: (tx: pg.PoolClient) => Promise<void>;
    };
    readonly bindTarget: (tx: pg.PoolClient) => Promise<void>;
    readonly initializeScene: (tx: pg.PoolClient, carrier: EvidenceRef) => Promise<void>;
  };
};

export async function startAssessmentInTransaction(
  tx: pg.PoolClient,
  input: AssessmentStartInput
): Promise<CommandResult> {
  try {
    return await startAssessmentAuthoritativeCommand(tx, input);
  } catch (error) {
    return mapServiceError(error);
  }
}

/**
 * Candidate-independent PRESENT lock preparation for downstream protected use.
 *
 * This seam intentionally does NOT build/inspect candidate content, compute the
 * final request hash, reserve the idempotency row slot, open the business
 * savepoint, enforce the ASSESSMENT phase, or write any business fact.
 *
 * It only establishes the blocking owner boundary that every PRESENT path now
 * shares, in this exact order:
 *   idempotency serialization -> Family -> Case -> current formulation.
 *
 * The returned continuation is bound to the same pg.PoolClient / transaction.
 * Callers may take their own downstream locks after this function returns and
 * only then enter protected local-use code. The eventual present() call reuses
 * the original hash/slot/savepoint/business implementation below.
 */
export async function preparePresentProblemFormulationInTransaction(
  tx: pg.PoolClient,
  input: MutationInput
): Promise<PreparedPresentProblemFormulation> {
  await authorize(tx, {
    actor: input.actor,
    familyId: input.familyId,
    caseId: input.caseId,
    action: 'CASE_PRESENT_PROBLEM_FORMULATION',
  });

  const keyBytes = caseIdempotencyKeyBytes(input.idempotencyKey);
  await lockIdempotencyKey(
    tx,
    input.actor.accountId,
    'PROBLEM_FORMULATION_PRESENT',
    `CASE_IDEMPOTENCY_BYTES_V1:${keyBytes.toString('hex')}`
  );

  await lockFamily(tx, input.familyId);
  const caseRow = await lockCase(tx, input.caseId);
  const current = await lockCurrentProblemFormulation(tx, input.caseId);

  return {
    present: async (content: ProblemFormulationContent) => {
      try {
        return await presentProblemFormulationAfterOwnerLocks(
          tx,
          { ...input, content },
          { caseRow, current, keyBytes }
        );
      } catch (error) {
        return mapServiceError(error);
      }
    },
  };
}

async function presentProblemFormulationAfterOwnerLocks(
  tx: pg.PoolClient,
  input: PresentProblemFormulationInput,
  prepared: {
    caseRow: CaseRow;
    current: ProblemFormulationRow | null;
    keyBytes: Buffer;
  }
): Promise<CommandResult> {
  const hash = requestHash({
    familyId: input.familyId,
    caseId: input.caseId,
    expectedCaseVersion: input.expectedCaseVersion,
    candidate: input.content,
  });
  const slot = await acquireSlot(
    tx,
    input.actor,
    'PROBLEM_FORMULATION_PRESENT',
    prepared.keyBytes,
    hash
  );

  return executeIdempotentBusiness(
    tx,
    {
      actor: input.actor,
      commandType: 'PROBLEM_FORMULATION_PRESENT',
      caseId: input.caseId,
      keyBytes: prepared.keyBytes,
      slot,
    },
    async () => {
      assertCaseGuards(prepared.caseRow, input.expectedCaseVersion, 'ASSESSMENT');

      const authoritative = await validateAccessibleFormulationContent(
        tx,
        input.caseId,
        input.content
      );
      const persons = await processingPersonIds(tx, {
        actor: input.actor,
        caseRow: prepared.caseRow,
        authoritative,
      });
      const compliance = await runComplianceGate(tx, persons);

      const mandatory = mandatoryDependencies(authoritative, compliance);
      if (!isDependencySubset(mandatory, input.content.dependencyRefs)) {
        throw pfError(
          'PROBLEM_FORMULATION_DEPENDENCY_INVALID',
          'mandatory dependency refs are missing from the candidate'
        );
      }

      const version = nextFormulationVersion(prepared.current);
      if (prepared.current) {
        await markCurrentFormulationSuperseded(tx, {
          id: prepared.current.id,
          caseId: input.caseId,
          expectedStatus: prepared.current.status,
        });
      }

      const inserted = await insertProblemFormulationVersion(tx, {
        familyId: input.familyId,
        caseId: input.caseId,
        version,
        content: input.content,
        userResponse: null,
        supersedesVersion: prepared.current ? prepared.current.version : null,
      });

      const updated = await advanceCasePhaseAndVersion(tx, {
        caseId: input.caseId,
        expectedVersion: input.expectedCaseVersion,
        fromPhase: 'ASSESSMENT',
        toPhase: 'PROBLEM_FORMULATION',
      });

      await insertProblemFormulationCaseEvent(tx, {
        familyId: input.familyId,
        caseId: input.caseId,
        actorAccountId: input.actor.accountId,
        eventType: 'CASE_PROBLEM_FORMULATION_PRESENTED',
        metadata: {
          formulationVersion: inserted.version,
          fromPhase: 'ASSESSMENT',
          toPhase: 'PROBLEM_FORMULATION',
          version: updated.version,
        },
      });
      await insertProblemFormulationAudit(tx, {
        familyId: input.familyId,
        caseId: input.caseId,
        actorAccountId: input.actor.accountId,
        eventType: 'CASE_PROBLEM_FORMULATION_PRESENTED',
        resourceType: 'PROBLEM_FORMULATION',
        resourceId: inserted.id,
        metadata: {
          ...(isLiveDeterministicPrimary(tx,input,inserted.primary_problem.text)
            ? {primaryDisclosure:primaryBinding(inserted)} : {}),
          formulationVersion: inserted.version,
          fromPhase: 'ASSESSMENT',
          toPhase: 'PROBLEM_FORMULATION',
          version: updated.version,
        },
      });

      const body = envelope(updated.version, inserted);
      return { status: 200, body, etag: caseVersionEtag(updated.version) };
    }
  );
}

/**
 * The existing public and caller-owned PRESENT entry points both converge here.
 * This preserves one authoritative implementation while ensuring they share
 * the candidate-independent serialization/owner-lock boundary above.
 */
async function presentProblemFormulationAuthoritativeCommand(
  tx: pg.PoolClient,
  input: PresentProblemFormulationInput
): Promise<CommandResult> {
  const prepared = await preparePresentProblemFormulationInTransaction(tx, input);
  return prepared.present(input.content);
}

/**
 * Public entry point. External behavior is unchanged: this function owns its
 * RLS transaction and delegates to the same authoritative core as the in-tx
 * seam.
 */
export async function presentProblemFormulation(
  pool: pg.Pool,
  input: PresentProblemFormulationInput
): Promise<CommandResult> {
  try {
    return await withRlsTransaction(pool, familyManagementRlsContext(input), (tx) =>
      presentProblemFormulationAuthoritativeCommand(tx, input)
    );
  } catch (error) {
    return mapServiceError(error);
  }
}

/**
 * Caller-owned transaction entry point. The caller owns BEGIN / COMMIT /
 * ROLLBACK and has already established the RLS context; see the contract on
 * `presentProblemFormulationAuthoritativeCommand` for the full precondition
 * list.
 */
export async function presentProblemFormulationInTransaction(
  tx: pg.PoolClient,
  input: PresentProblemFormulationInput
): Promise<CommandResult> {
  try {
    return await presentProblemFormulationAuthoritativeCommand(tx, input);
  } catch (error) {
    return mapServiceError(error);
  }
}

async function lockCurrentForResponse(
  tx: pg.PoolClient,
  input: { caseId: string; formulationVersion: number }
): Promise<ProblemFormulationRow> {
  const current = await lockCurrentProblemFormulation(tx, input.caseId);
  if (!current) throw pfError('PROBLEM_FORMULATION_STATE_CONFLICT');
  if (current.version !== input.formulationVersion) {
    throw pfError('PROBLEM_FORMULATION_VERSION_CONFLICT');
  }
  return current;
}

async function revalidateCurrent(
  tx: pg.PoolClient,
  caseId: string,
  current: ProblemFormulationRow
): Promise<AuthoritativeEvidenceSet> {
  return validateAccessibleFormulationContent(tx, caseId, contentOf(current));
}

export async function confirmProblemFormulation(
  pool: pg.Pool,
  input: MutationInput & {
    formulationVersion: number;
    body: { note?: string };
  }
): Promise<{ status: number; body: unknown; etag: string | null }> {
  try {
    return await withVerifiedManualMutation(pool,input,
      async (tx) => {
        await authorize(tx, {
          actor: input.actor,
          familyId: input.familyId,
          caseId: input.caseId,
          action: 'CASE_CONFIRM_PROBLEM_FORMULATION',
        });

        const hash = requestHash({
          familyId: input.familyId,
          caseId: input.caseId,
          formulationVersion: input.formulationVersion,
          expectedCaseVersion: input.expectedCaseVersion,
          body: input.body,
        });
        const keyBytes = caseIdempotencyKeyBytes(input.idempotencyKey);
        const slot = await acquireSlot(
          tx,
          input.actor,
          'PROBLEM_FORMULATION_CONFIRM',
          keyBytes,
          hash
        );
        return executeIdempotentBusiness(
          tx,
          {
            actor: input.actor,
            commandType: 'PROBLEM_FORMULATION_CONFIRM',
            caseId: input.caseId,
            keyBytes,
            slot,
          },
          async () => {

        await lockFamily(tx, input.familyId);
        const caseRow = await lockCase(tx, input.caseId);
        assertCaseGuards(caseRow, input.expectedCaseVersion, 'PROBLEM_FORMULATION');

        const current = await lockCurrentForResponse(tx, {
          caseId: input.caseId,
          formulationVersion: input.formulationVersion,
        });
        assertStatusAllows('CONFIRM', current.status);
        const c02Header=await exactManualHeader(tx,input,current.version);
        if(c02Header&&await storedManualRecord(tx,c02Header)&&
          !await manualHeaderAccessible(tx,c02Header,(await sampleDatabaseReleaseClock(tx)).releaseAt))
          throw pfError('PROBLEM_FORMULATION_DEPENDENCY_INVALID');
        assertTransferableStatus(current.status);
        assertProblemFormulationReviewCurrent(current.review_state);

        const authoritative = await revalidateCurrent(tx, input.caseId, current);
        const persons = await processingPersonIds(tx, {
          actor: input.actor,
          caseRow,
          authoritative,
        });
        const compliance = await runComplianceGate(tx, persons, 'PUBLIC');

        const mandatory = mandatoryDependencies(authoritative, compliance);
        await revalidateStoredDependencies(tx, input.caseId, current.dependency_refs);
        if (!isDependencySubset(mandatory, current.dependency_refs)) {
          throw pfError(
            'PROBLEM_FORMULATION_DEPENDENCY_INVALID',
            'mandatory dependency refs are missing from the stored current formulation'
          );
        }

        const confirmedAt = new Date();
        const response: UserResponse = {
          kind: 'CONFIRM',
          actorPersonId: input.actor.personId,
          respondedAt: confirmedAt.toISOString(),
          ...(input.body.note !== undefined ? { note: input.body.note } : {}),
        };

        const confirmed = await transitionProblemFormulationStatus(tx, {
          id: current.id,
          caseId: input.caseId,
          expectedStatus: current.status,
          nextStatus: 'CONFIRMED',
          userResponse: response,
          confirmedByPersonId: input.actor.personId,
          confirmedAt,
        });

        const updated = await advanceCasePhaseAndVersion(tx, {
          caseId: input.caseId,
          expectedVersion: input.expectedCaseVersion,
          fromPhase: 'PROBLEM_FORMULATION',
          toPhase: 'GOALS',
        });

        await insertProblemFormulationCaseEvent(tx, {
          familyId: input.familyId,
          caseId: input.caseId,
          actorAccountId: input.actor.accountId,
          eventType: 'CASE_PROBLEM_FORMULATION_CONFIRMED',
          metadata: {
            formulationVersion: confirmed.version,
            fromStatus: current.status,
            toStatus: 'CONFIRMED',
            fromPhase: 'PROBLEM_FORMULATION',
            toPhase: 'GOALS',
            version: updated.version,
          },
        });
        await insertProblemFormulationAudit(tx, {
          familyId: input.familyId,
          caseId: input.caseId,
          actorAccountId: input.actor.accountId,
          eventType: 'CASE_PROBLEM_FORMULATION_CONFIRMED',
          resourceType: 'PROBLEM_FORMULATION',
          resourceId: confirmed.id,
          metadata: {
            formulationVersion: confirmed.version,
            fromStatus: current.status,
            toStatus: 'CONFIRMED',
            fromPhase: 'PROBLEM_FORMULATION',
            toPhase: 'GOALS',
            version: updated.version,
          },
        });

        const body = envelope(updated.version, confirmed);
        return { status: 200, body, etag: caseVersionEtag(updated.version) };
          }
        );
      }
    );
  } catch (error) {
    return mapServiceError(error);
  }
}

export async function disputeProblemFormulation(
  pool: pg.Pool,
  input: MutationInput & {
    formulationVersion: number;
    body: { note?: string };
  }
): Promise<{ status: number; body: unknown; etag: string | null }> {
  try {
    return await withVerifiedManualMutation(pool,input,
      async (tx) => {
        await authorize(tx, {
          actor: input.actor,
          familyId: input.familyId,
          caseId: input.caseId,
          action: 'CASE_DISPUTE_PROBLEM_FORMULATION',
        });

        const hash = requestHash({
          familyId: input.familyId,
          caseId: input.caseId,
          formulationVersion: input.formulationVersion,
          expectedCaseVersion: input.expectedCaseVersion,
          body: input.body,
        });
        const keyBytes = caseIdempotencyKeyBytes(input.idempotencyKey);
        const slot = await acquireSlot(
          tx,
          input.actor,
          'PROBLEM_FORMULATION_DISPUTE',
          keyBytes,
          hash
        );
        return executeIdempotentBusiness(
          tx,
          {
            actor: input.actor,
            commandType: 'PROBLEM_FORMULATION_DISPUTE',
            caseId: input.caseId,
            keyBytes,
            slot,
          },
          async () => {

        await lockFamily(tx, input.familyId);
        const caseRow = await lockCase(tx, input.caseId);
        assertCaseGuards(caseRow, input.expectedCaseVersion, 'PROBLEM_FORMULATION');

        const current = await lockCurrentForResponse(tx, {
          caseId: input.caseId,
          formulationVersion: input.formulationVersion,
        });
        assertStatusAllows('DISPUTE', current.status);
        const c02Header=await exactManualHeader(tx,input,current.version);
        if(c02Header&&await storedManualRecord(tx,c02Header)&&
          !await manualHeaderAccessible(tx,c02Header,(await sampleDatabaseReleaseClock(tx)).releaseAt))
          throw pfError('PROBLEM_FORMULATION_DEPENDENCY_INVALID');

        const authoritative = await revalidateCurrent(tx, input.caseId, current);
        const persons = await processingPersonIds(tx, {
          actor: input.actor,
          caseRow,
          authoritative,
        });
        await runComplianceGate(tx, persons, 'PUBLIC');

        const response: UserResponse = {
          kind: 'DISPUTE',
          actorPersonId: input.actor.personId,
          respondedAt: new Date().toISOString(),
          ...(input.body.note !== undefined ? { note: input.body.note } : {}),
        };

        const disputed = await transitionProblemFormulationStatus(tx, {
          id: current.id,
          caseId: input.caseId,
          expectedStatus: current.status,
          nextStatus: 'DISPUTED',
          userResponse: response,
          confirmedByPersonId: null,
          confirmedAt: null,
        });

        const updated = await bumpCaseVersionWithoutPhaseChange(tx, {
          caseId: input.caseId,
          expectedVersion: input.expectedCaseVersion,
        });

        await insertProblemFormulationCaseEvent(tx, {
          familyId: input.familyId,
          caseId: input.caseId,
          actorAccountId: input.actor.accountId,
          eventType: 'CASE_PROBLEM_FORMULATION_DISPUTED',
          metadata: {
            formulationVersion: disputed.version,
            fromStatus: current.status,
            toStatus: 'DISPUTED',
            version: updated.version,
          },
        });
        await insertProblemFormulationAudit(tx, {
          familyId: input.familyId,
          caseId: input.caseId,
          actorAccountId: input.actor.accountId,
          eventType: 'CASE_PROBLEM_FORMULATION_DISPUTED',
          resourceType: 'PROBLEM_FORMULATION',
          resourceId: disputed.id,
          metadata: {
            formulationVersion: disputed.version,
            fromStatus: current.status,
            toStatus: 'DISPUTED',
            version: updated.version,
          },
        });

        const body = envelope(updated.version, disputed);
        return { status: 200, body, etag: caseVersionEtag(updated.version) };
          }
        );
      }
    );
  } catch (error) {
    return mapServiceError(error);
  }
}

export async function correctProblemFormulation(
  pool: pg.Pool,
  input: MutationInput & {
    formulationVersion: number;
    changes: Partial<ProblemFormulationContent>;
    note?: string;
  }
): Promise<{ status: number; body: unknown; etag: string | null }> {
  try {
    return await withVerifiedManualMutation(pool,input,
      async (tx) => {
        await authorize(tx, {
          actor: input.actor,
          familyId: input.familyId,
          caseId: input.caseId,
          action: 'CASE_CORRECT_PROBLEM_FORMULATION',
        });

        const hash = requestHash({
          familyId: input.familyId,
          caseId: input.caseId,
          formulationVersion: input.formulationVersion,
          expectedCaseVersion: input.expectedCaseVersion,
          changes: input.changes,
          note: input.note ?? null,
        });
        const keyBytes = caseIdempotencyKeyBytes(input.idempotencyKey);
        const slot = await acquireSlot(
          tx,
          input.actor,
          'PROBLEM_FORMULATION_CORRECT',
          keyBytes,
          hash
        );
        return executeIdempotentBusiness(
          tx,
          {
            actor: input.actor,
            commandType: 'PROBLEM_FORMULATION_CORRECT',
            caseId: input.caseId,
            keyBytes,
            slot,
          },
          async () => {

        await lockFamily(tx, input.familyId);
        const caseRow = await lockCase(tx, input.caseId);
        assertCaseGuards(caseRow, input.expectedCaseVersion, 'PROBLEM_FORMULATION');

        const current = await lockCurrentForResponse(tx, {
          caseId: input.caseId,
          formulationVersion: input.formulationVersion,
        });
        assertStatusAllows('CORRECTION', current.status);
        const c02Header=await exactManualHeader(tx,input,current.version);
        if(c02Header&&await storedManualRecord(tx,c02Header)&&
          !await manualHeaderAccessible(tx,c02Header,(await sampleDatabaseReleaseClock(tx)).releaseAt))
          throw pfError('PROBLEM_FORMULATION_DEPENDENCY_INVALID');

        await assertFormulationSourcesAccessible(tx, input.caseId, contentOf(current));
        const header=await exactManualHeader(tx,input,current.version);
        const record=header?await storedManualRecord(tx,header):null;
        let nextRecord=record, changes=input.changes, referenceChanged=false;
        if(record&&changes.alternativeExplanations!==undefined){
          if(!input.session)throw pfError('PROBLEM_FORMULATION_STATE_CONFLICT');
          const asOf=(await sampleDatabaseReleaseClock(tx)).releaseAt;
          const projected=await projectManualRecord(tx,input,record,asOf);
          const newRefs:ManualReviewRef[]=[];
          const incoming=[...changes.alternativeExplanations];
          for(let i=0;i<record.refs.length;i++){
            const ref=record.refs[i]!,visible=projected[i];
            if(ref.kind==='REMOVED'){newRefs.push(ref);continue}
            // A repeated current automatic item has its original meaning; it
            // is not adoption of an identical historical personal remark.
            const digestMatches=incoming.map((item,index)=>({item,index})).filter(x=>itemDigest(x.item)===ref.digest);
            const existingAutomatic=current.alternative_explanations.filter(item=>itemDigest(item)===ref.digest).length;
            if(digestMatches.length>existingAutomatic+1)
              throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID','historical reference cannot be duplicated');
            const hit=digestMatches[existingAutomatic]?.index??-1;
            if(hit>=0){
              if(visible?.kind==='UNAVAILABLE')throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID');
              incoming.splice(hit,1);
              newRefs.push({...ref,kind:'RETAINED_APPEND'});
              referenceChanged ||= ref.kind!=='RETAINED_APPEND';
            }else if(ref.kind==='SEPARATE_REVIEW'||visible?.kind==='UNAVAILABLE'){newRefs.push(ref)}
            else referenceChanged=true;
          }
          changes={...changes,alternativeExplanations:incoming};
          nextRecord={...record,refs:newRefs};
        }
        let merged:ProblemFormulationContent;
        try{merged=mergeCorrection(contentOf(current),changes)}
        catch(e){if(referenceChanged&&e instanceof ProblemFormulationError&&e.code==='CORRECTION_NOOP')merged=contentOf(current);else throw e}
        const authoritative = await validateAccessibleFormulationContent(tx, input.caseId, merged);
        const persons = await processingPersonIds(tx, {
          actor: input.actor,
          caseRow,
          authoritative,
        });
        const compliance = await runComplianceGate(tx, persons, 'PUBLIC');

        const mandatory = mandatoryDependencies(authoritative, compliance);
        if (!isDependencySubset(mandatory, merged.dependencyRefs)) {
          throw pfError(
            'PROBLEM_FORMULATION_DEPENDENCY_INVALID',
            'mandatory dependency refs are missing from the corrected formulation'
          );
        }

        const response: UserResponse = {
          kind: 'CORRECTION',
          actorPersonId: input.actor.personId,
          respondedAt: new Date().toISOString(),
          ...(input.note !== undefined ? { note: input.note } : {}),
        };

        await markCurrentFormulationSuperseded(tx, {
          id: current.id,
          caseId: input.caseId,
          expectedStatus: current.status,
        });

        const inserted = await insertProblemFormulationVersion(tx, {
          familyId: input.familyId,
          caseId: input.caseId,
          version: nextFormulationVersion(current),
          content: merged,
          userResponse: response,
          supersedesVersion: current.version,
        });

        const updated = await bumpCaseVersionWithoutPhaseChange(tx, {
          caseId: input.caseId,
          expectedVersion: input.expectedCaseVersion,
        });

        await insertProblemFormulationCaseEvent(tx, {
          familyId: input.familyId,
          caseId: input.caseId,
          actorAccountId: input.actor.accountId,
          eventType: 'CASE_PROBLEM_FORMULATION_CORRECTED',
          metadata: {
            fromFormulationVersion: current.version,
            toFormulationVersion: inserted.version,
            fromStatus: current.status,
            toStatus: 'PRESENTED',
            version: updated.version,
          },
        });
        await insertProblemFormulationAudit(tx, {
          familyId: input.familyId,
          caseId: input.caseId,
          actorAccountId: input.actor.accountId,
          eventType: 'CASE_PROBLEM_FORMULATION_CORRECTED',
          resourceType: 'PROBLEM_FORMULATION',
          resourceId: inserted.id,
          metadata: {
            ...(nextRecord?{manualReview:nextRecord}:{}),
            fromFormulationVersion: current.version,
            toFormulationVersion: inserted.version,
            fromStatus: current.status,
            toStatus: 'PRESENTED',
            version: updated.version,
          },
        });

        const body = envelope(updated.version, inserted);
        return { status: 201, body, etag: caseVersionEtag(updated.version) };
          }
        );
      }
    );
  } catch (error) {
    return mapServiceError(error);
  }
}

async function resolveProblemFormulationReviewState(
  tx: Tx,
  input: {
    id: string;
    caseId: string;
    version: number;
    decision: 'NO_MATERIAL_IMPACT' | 'MATERIAL_CHANGE';
    successorContent: ProblemFormulationContent | null;
    successorUserResponse: UserResponse | null;
    automaticRecheck?: true;
    expectedCaseVersion: number;
  }
) {
  if (input.decision === 'NO_MATERIAL_IMPACT') {
    const updated = await tx.query(
      `UPDATE problem_formulations
          SET review_state = 'CURRENT',
              updated_at = now()
        WHERE id = $1
          AND case_id = $2
          AND version = $3
          AND status = 'CONFIRMED'
          AND review_state = 'NEEDS_REVIEW'`,
      [input.id, input.caseId, input.version]
    );
    if (updated.rowCount !== 1) {
      throw pfError('PROBLEM_FORMULATION_STATE_CONFLICT');
    }
    const resolved = await getProblemFormulationByVersion(
      tx,
      input.caseId,
      input.version
    );
    if (!resolved) {
      throw pfError('PROBLEM_FORMULATION_STATE_CONFLICT');
    }
    return { resolved, successor: null, caseRow: null };
  }

  if (input.successorContent === null || (input.successorUserResponse === null && input.automaticRecheck !== true)) {
    throw pfError(
      'PROBLEM_FORMULATION_STATE_CONFLICT',
      'material change requires successor content'
    );
  }

  const superseded = await tx.query(
    `UPDATE problem_formulations
        SET status = 'SUPERSEDED',
            updated_at = now()
      WHERE id = $1
        AND case_id = $2
        AND version = $3
        AND status = 'CONFIRMED'
        AND review_state = 'NEEDS_REVIEW'`,
    [input.id, input.caseId, input.version]
  );
  if (superseded.rowCount !== 1) {
    throw pfError('PROBLEM_FORMULATION_STATE_CONFLICT');
  }

  const reviewed = await getProblemFormulationByVersion(
    tx,
    input.caseId,
    input.version
  );
  if (!reviewed) {
    throw pfError('PROBLEM_FORMULATION_STATE_CONFLICT');
  }

  const successor = await insertProblemFormulationVersion(tx, {
    familyId: reviewed.family_id,
    caseId: input.caseId,
    version: nextFormulationVersion(reviewed),
    content: input.successorContent,
    userResponse: input.successorUserResponse,
    supersedesVersion: reviewed.version,
  });

  const caseRow = await advanceCasePhaseAndVersion(tx, {
    caseId: input.caseId,
    expectedVersion: input.expectedCaseVersion,
    fromPhase: 'GOALS',
    toPhase: 'PROBLEM_FORMULATION',
  });

  return { resolved: reviewed, successor, caseRow };
}


const DIGITAL_USE_RECHECK_INTENT = 'DIGITAL_USE_01003_MATERIAL_RECHECK/v1';

export interface DigitalUseProblemFormulationRecheckInput extends MutationInput {
  // Parsed/verified server-side token from the authenticated 012 entry, never
  // from the request body. Same intent can replay after a valid new login.
  session: TokenPayload;
  targetPersonId: string;
  scenePackageVersion: string;
  expectedNodeRevision: number;
  formulationId: string;
  formulationVersion: number;
  manualReviewAction?: ManualReviewAction;
}

/**
 * 008 owns the transaction & material supersession. The sole downstream
 * producer (012) must supply a complete, current deterministic candidate from
 * this very client, after owner locks, or null on an unresolved basis. It
 * must not start another transaction or use client-provided formulation text.
 * This is NOT a public review decision / PRESENT endpoint.
 */
export async function recheckDigitalUseProblemFormulation(
  pool: pg.Pool,
  input: DigitalUseProblemFormulationRecheckInput,
  supplyCandidate: (tx: pg.PoolClient) => Promise<ProblemFormulationContent | null>,
  supplyCurrentBasis?: (tx:Tx,scope:{originalAssessmentRefs:EvidenceRef[];
    authorizeAdditionalProcessingPersons:(tx:Tx,ids:readonly string[],scope:unknown)=>Promise<boolean>})=>Promise<{
      content:ProblemFormulationContent;triageOutcome:string;authorizedTriageRefs:EvidenceRef[];
      current01003Refs:EvidenceRef[];nextSourceActivationAt:Date|null;
      assertCurrentSettlement:(tx:Tx)=>Promise<boolean>
    }|null>
): Promise<CommandResult> {
  try {
    return await withIdentityTransaction(pool, {accountId:input.actor.accountId,purpose:'SELF_IDENTITY'}, async (tx) => {
      await assertIdentityContextMatches(tx, {...input.actor,purpose:'SELF_IDENTITY'});
      const session = input.session;
      const account = await getAccountById(tx, input.actor.accountId, 'FOR SHARE');
      if (!session || !account || session.accountId !== input.actor.accountId ||
          !Number.isSafeInteger(session.epoch) || !Number.isFinite(session.exp) ||
          !hasAuthenticatedSessionAuthority({status:account.status,sessionEpoch:account.session_epoch},session.epoch)) {
        throw httpError('UNAUTHENTICATED');
      }
      const person = await getPersonByAccountId(tx, input.actor.accountId);
      if (person?.id !== input.actor.personId ||
          (await lockPersonForRead(tx, input.actor.personId))?.account_id !== input.actor.accountId) {
        throw httpError('UNAUTHENTICATED');
      }
      const assertReleaseDeadline = async (policyUntil: Date | null = null, evidenceUntil: Date | null = null): Promise<Date> => {
        const {releaseAt} = await sampleDatabaseReleaseClock(tx);
        if (releaseAt.getTime() >= session.exp * 1000) throw httpError('UNAUTHENTICATED');
        if (policyUntil !== null && releaseAt.getTime() >= policyUntil.getTime()) {
          throw httpError('COMPLIANCE_BLOCKED');
        }
        if (evidenceUntil !== null && releaseAt.getTime() >= evidenceUntil.getTime()) {
          throw pfError('PROBLEM_FORMULATION_DEPENDENCY_INVALID');
        }
        return releaseAt;
      };
      await assertReleaseDeadline();
      // Existing identity-to-current-Family entry seam: the Account and
      // Person remain pinned in this very transaction; all case business
      // reads/locks/slots use FAMILY_MANAGEMENT after the explicit switch.
      await setProblemFormulationFamilyManagementIdentity(tx, input.actor.accountId);
      await assertIdentityContextMatches(tx, familyManagementRlsContext(input));
      const family = await resolveCurrentFamily(tx, input.actor.personId);
      if (family.status !== 'RESOLVED' || family.family.id !== input.familyId) throw httpError('CASE_NOT_FOUND');
      await setFamilyContext(tx, input.familyId, input.actor.personId, 'FAMILY_MANAGEMENT');
      await assertIdentityContextMatches(tx, familyManagementRlsContext(input));
      const authorizeRecheck = async () => {
        await authorize(tx, { ...input, action: 'CASE_CORRECT_PROBLEM_FORMULATION' });
        await authorize(tx, { ...input, action: 'CASE_RESPOND_ASSESSMENT_SCENE' });
      };
      await authorizeRecheck();
      const commandType = 'PROBLEM_FORMULATION_REVIEW_RESOLVE';
      const keyBytes = caseIdempotencyKeyBytes(input.idempotencyKey);
      // Intention and exact observed basis only: never hash downstream candidate.
      // The existing review slot is reused without changing its original hash protocol.
      const hash = requestHash({
        intent: DIGITAL_USE_RECHECK_INTENT,
        ...(input.manualReviewAction===undefined?{}:{manualReviewAction:input.manualReviewAction}),
        accountId: input.actor.accountId,
        personId: input.actor.personId,
        familyId: input.familyId,
        caseId: input.caseId,
        expectedCaseVersion: input.expectedCaseVersion,
        sceneCode: 'DIGITAL_USE',
        scenePackageVersion: input.scenePackageVersion,
        targetPersonId: input.targetPersonId,
        nodeCode: '01003',
        expectedNodeRevision: input.expectedNodeRevision,
        formulationId: input.formulationId,
        formulationVersion: input.formulationVersion,
      });
      const slot = await acquireSlot(tx, input.actor, commandType, keyBytes, hash);
      const ownerLocks = async () => {
        await lockFamily(tx, input.familyId);
        const caseRow = await lockCase(tx, input.caseId);
        const current = await lockCurrentProblemFormulation(tx, input.caseId);
        await authorizeRecheck();
        if (caseRow.family_id !== input.familyId ||
            input.scenePackageVersion !== DIGITAL_USE_PACKAGE_VERSION ||
            await getScenePackageBinding(tx, input.caseId) !== input.scenePackageVersion ||
            await readDigitalUseAssessmentTarget(tx, input.caseId) !== input.targetPersonId) {
          throw pfError('PROBLEM_FORMULATION_STATE_CONFLICT');
        }
        return { caseRow, current };
      };
      const ensureCurrentProcessing = async (caseRow: CaseRow) => {
        const participants = await lockAssessmentCaseParticipantPersonIds(tx, caseRow.id);
        await runComplianceGate(tx, [
          input.actor.personId, caseRow.created_by_person_id, input.targetPersonId, ...participants,
        ], 'PUBLIC');
        try {
          return await assertAssessmentCompliance(tx, input.actor.personId, input.targetPersonId);
        } catch (e) {
          if (typeof e === 'object' && e !== null && 'code' in e && e.code === 'COMPLIANCE_BLOCKED') {
            throw httpError('COMPLIANCE_BLOCKED');
          }
          throw e;
        }
      };
      const currentEvidenceDeadline = async (refs: readonly EvidenceRef[], asOf: Date): Promise<Date | null> => {
        const resolution = await resolveEvidenceRefs(tx, input.caseId, refs, asOf);
        const members = [...resolution.members.values()];
        if (resolution.missing.length > 0 || members.some((member) =>
          !member.usable || member.familyId !== input.familyId || member.caseId !== input.caseId)) {
          throw pfError('PROBLEM_FORMULATION_DEPENDENCY_INVALID');
        }
        return members.reduce<Date | null>((earliest, member) =>
          member.validUntil !== null && (earliest === null || member.validUntil < earliest)
            ? member.validUntil : earliest, null);
      };
      const idempotency = { actor: input.actor, commandType, caseId: input.caseId, keyBytes, slot };
      if (slot.kind === 'REPLAY') {
        // The successful recheck itself moved phase/version. Permission and
        // purpose are still checked, but don't reapply the old version guard,
        // rerun the supplier or return old free-text from a cached envelope.
        const { caseRow, current } = await ownerLocks();
        assertCaseGuards(caseRow, caseRow.version, caseRow.phase);
        const policyUntil = await ensureCurrentProcessing(caseRow);
        const result = await executeIdempotentBusiness(tx, idempotency, async () => {
          throw new Error('RECHECK_REPLAY_MUST_NOT_EXECUTE');
        });
        const basisAt = await assertReleaseDeadline(policyUntil);
        let evidenceUntil: Date | null = null;
        if (result.status === 201 && current !== null) {
          const content = contentOf(current);
          const refs = await accessibleFormulationSources(tx, input.caseId, content, [], undefined, basisAt);
          if (refs === null) throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID');
          if (!await hasCurrentFormulationConsent(tx, content.dependencyRefs)) {
            throw pfError('PROBLEM_FORMULATION_DEPENDENCY_INVALID');
          }
          // A subsequent lawful change may already have put the Case back
          // into NEEDS_REVIEW. The minimal receipt is not a current basis
          // and never revives that older version.
          if (current.review_state === 'CURRENT') {
            evidenceUntil = await currentEvidenceDeadline(refs, basisAt);
          }
        }
        await assertReleaseDeadline(policyUntil, evidenceUntil);
        return result;
      }
      let finalizeSuccess: (() => Promise<void>) | undefined;
      const result = await executeIdempotentBusiness(tx, idempotency, async () => {
        const { caseRow, current } = await ownerLocks();
        assertCaseGuards(caseRow, input.expectedCaseVersion, 'GOALS');
        if (!current || current.id !== input.formulationId ||
            current.version !== input.formulationVersion || current.status !== 'CONFIRMED' ||
            current.review_state !== 'NEEDS_REVIEW') {
          throw pfError('PROBLEM_FORMULATION_STATE_CONFLICT');
        }
        const node = await getSceneNodeState(tx, input.caseId, '01003', true);
        if (!node || node.family_id !== input.familyId ||
            node.scene_package_version !== input.scenePackageVersion ||
            node.revision !== input.expectedNodeRevision) {
          throw httpError('STALE_NODE_REVISION');
        }
        if (node.status !== 'COMPLETED') throw pfError('PROBLEM_FORMULATION_STATE_CONFLICT');
        const policyUntil = await ensureCurrentProcessing(caseRow);
        const triageAsOf = await assertReleaseDeadline(policyUntil);
        const triageScope = { familyId: input.familyId, caseId: input.caseId, targetPersonId: input.targetPersonId };
        // Preserve the already audited C01 internal contract; the explicit
        // public intent uses only its own strict 012 source snapshot.
        const strict=input.manualReviewAction!==undefined;
        if(strict&&!supplyCurrentBasis)throw pfError('PROBLEM_FORMULATION_STATE_CONFLICT');
        const old=contentOf(current);
        await assertFormulationSourcesAccessible(tx,input.caseId,old);
        const nonEvidence=old.dependencyRefs.filter(dep=>dep.type!=='EVIDENCE');
        await revalidateStoredDependencies(tx,input.caseId,nonEvidence);
        const header=await exactManualHeader(tx,input);
        const root=header&&header.id===current.id&&header.version===current.version?await automaticRoot(tx,header):null;
        if(!root)throw pfError('PROBLEM_FORMULATION_STATE_CONFLICT');
        const supplied=strict?await supplyCurrentBasis!(tx,{originalAssessmentRefs:root.dependencyRefs.flatMap(d=>d.type==='EVIDENCE'?[d.evidence]:[]),
          authorizeAdditionalProcessingPersons:async(client,ids)=>client===tx&&authorizeDigitalUseRecheckAdditionalPersons(tx,ids)}):null;
        const legacy=strict?null:await readAccessibleDigitalUseRecheckTriage(tx,{...triageScope,asOf:triageAsOf});
        if(strict&&!supplied||!strict&&!legacy)throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID','formulation source unavailable');
        const triage={
          refs: supplied?.authorizedTriageRefs??legacy!.refs,
          nextSourceActivationAt:supplied?.nextSourceActivationAt??legacy?.nextSourceActivationAt??null,
          current01003Refs:supplied?.current01003Refs??legacy?.rows.filter(row=>row.content.startsWith('DUA:v1:01003.family_relationship:')).map((row):EvidenceRef=>({type:'ASSERTION',id:row.id}))??[]
        };
        await assertReleaseDeadline(policyUntil,triage.nextSourceActivationAt);
        if((supplied?.triageOutcome??evaluateIntegratedTriage(projectIntegratedTriageEvidence(legacy!.rows)).outcome)!=='A2003')throw pfError('PROBLEM_FORMULATION_STATE_CONFLICT');
        if(!strict){
          const origin=await readDigitalUseRecheckOrigin(tx,{familyId:input.familyId,caseId:input.caseId,formulationId:current.id,formulationVersion:current.version,supersedesVersion:current.supersedes_version});
          if(origin==='MANUAL_OR_UNCERTAIN'||header&&await storedManualRecord(tx,header))
            throw pfError('PROBLEM_FORMULATION_STATE_CONFLICT','previous formulation amendments need separate review');
        }
        const candidate=supplied?.content??await supplyCandidate(tx);
        if(!candidate)throw pfError('PROBLEM_FORMULATION_STATE_CONFLICT','current review basis unavailable');
        let manualUntil:Date|null=null;
        const registerManualExpiry=(until:Date)=>{if(manualUntil===null||until<manualUntil)manualUntil=until};
        const manual=strict&&header?await classifyManualHistory(tx,input,header,candidate,triageAsOf,registerManualExpiry):null;
        if(strict&&(!manual||(manual.mode==='SEPARATE_REVIEW_REQUIRED'?'REVIEW_SEPARATELY':'RECHECK_CURRENT_BASIS')!==input.manualReviewAction))
          throw pfError('PROBLEM_FORMULATION_STATE_CONFLICT','manual review intent differs from current basis');
        if (candidate.sceneFit !== 'DIGITAL_USE') throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID');
        await assertFormulationSourcesAccessible(tx, input.caseId, candidate);
        const authoritative = await validateDigitalUseRecheckFormulationContent(tx, {
          ...triageScope, asOf: triageAsOf, authorizedTriageRefs: triage.refs,
        }, candidate);
        const persons = await processingPersonIds(tx, { actor: input.actor, caseRow, authoritative });
        const compliance = await runComplianceGate(tx, persons, 'PUBLIC');
        const mandatory = mandatoryDependencies(authoritative, compliance);
        if(supplied)candidate.dependencyRefs=canonicalDependencies([...candidate.dependencyRefs,...mandatory,...nonEvidence]);
        const candidateKeys = new Set(authoritative.refs.map(canonicalEvidenceKey));
        const oldEvidence = old.dependencyRefs.filter(
          (dep): dep is Extract<DependencyRef, { type: 'EVIDENCE' }> => dep.type === 'EVIDENCE'
        );
        const resolution = await resolveEvidenceRefs(tx, input.caseId, oldEvidence.map((dep) => dep.evidence));
        const unchanged = oldEvidence.filter((dep) =>
          resolution.members.get(canonicalEvidenceKey(dep.evidence))?.usable === true
        );
        if (triage.refs.some((ref) => !candidateKeys.has(canonicalEvidenceKey(ref)))) {
          throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID', 'current triage evidence not covered');
        }
        if (unchanged.some((dep) => !candidateKeys.has(canonicalEvidenceKey(dep.evidence))) ||
            !isDependencySubset([...mandatory, ...nonEvidence, ...unchanged], candidate.dependencyRefs)) {
          throw pfError('PROBLEM_FORMULATION_DEPENDENCY_INVALID');
        }
        await revalidateStoredDependencies(tx, input.caseId, candidate.dependencyRefs);
        await assertReviewEvidenceCoversAffectedDependencies(
          tx, input.caseId, old.dependencyRefs, authoritative.refs
        );

        // Prove at least one affected old dependency is actually superseded
        // by the persisted current 01003 output, not just unrelated same-case
        // Evidence or a repeated selection.
        const nodeOutputs = new Set(node.output_refs
          .filter((ref): ref is EvidenceRef => ref.type === 'ASSERTION')
          .map(canonicalEvidenceKey));
        const revised = triage.current01003Refs.filter((ref) => nodeOutputs.has(canonicalEvidenceKey(ref)) && candidateKeys.has(canonicalEvidenceKey(ref)));
        let real01003Change = false;
        for (const dep of oldEvidence) {
          if (resolution.members.get(canonicalEvidenceKey(dep.evidence))?.usable !== false) continue;
          try {
            await assertReviewEvidenceCoversAffectedDependencies(tx, input.caseId, [dep], revised);
            real01003Change = true;
            break;
          } catch (e) {
            if (!(e instanceof ProblemFormulationError) || e.code !== 'PROBLEM_FORMULATION_EVIDENCE_INVALID') throw e;
          }
        }
        if (!real01003Change) throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID', 'current 01003 lineage not established');

        const assertCurrentSettlement = async (deadline: Date | null = policyUntil) => {
          const basisAt = await assertReleaseDeadline(deadline);
          const refs = await accessibleFormulationSources(tx, input.caseId, candidate, [], undefined, basisAt);
          if (!await accessibleFormulationSources(tx, input.caseId, old, [], undefined, basisAt) || refs === null) {
            throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID', 'formulation source unavailable at settlement');
          }
          await revalidateStoredEvidenceDependencies(tx, input.caseId, candidate.dependencyRefs, basisAt);
          if (!await hasCurrentFormulationConsent(tx, candidate.dependencyRefs)) {
            throw pfError('PROBLEM_FORMULATION_DEPENDENCY_INVALID');
          }
          if(supplied){
            if(!await supplied.assertCurrentSettlement(tx))throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID');
          }else{
            const currentTriageRefs=await listAccessibleDigitalUseRecheckTriageRefs(tx,{...triageScope,asOf:basisAt});
            if(currentTriageRefs===null||!isDeepStrictEqual(currentTriageRefs,triage.refs))throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID');
          }
          if(manual){
            const finalManual=await classifyManualHistory(tx,input,(await exactManualHeader(tx,input,current.version))!,candidate,basisAt,registerManualExpiry);
            if(!isDeepStrictEqual(finalManual,manual))throw pfError('PROBLEM_FORMULATION_STATE_CONFLICT');
          }
          const evidenceUntil = await currentEvidenceDeadline(refs, basisAt);
          const activationAt = triage.nextSourceActivationAt;
          const sourceUntil = activationAt !== null && (evidenceUntil === null || activationAt < evidenceUntil)
            ? activationAt : evidenceUntil;
          // Both disappearance of an admitted source and appearance of a new
          // applicable source invalidate the earlier candidate. The release
          // clock must still be the final SQL after all of these reads.
          await assertReleaseDeadline(deadline, manualUntil!==null&&(sourceUntil===null||manualUntil<sourceUntil)?manualUntil:sourceUntil);
        };
        await assertCurrentSettlement();
        const resolutionResult = await resolveProblemFormulationReviewState(tx, {
          id: current.id,
          caseId: input.caseId,
          version: current.version,
          decision: 'MATERIAL_CHANGE',
          successorContent: candidate,
          // The actor requests review; the candidate is not their correction
          // text, confirmation or professional opinion.
          successorUserResponse: null,
          automaticRecheck: true,
          expectedCaseVersion: input.expectedCaseVersion,
        });
        const successor = resolutionResult.successor;
        const updated = resolutionResult.caseRow;
        if (!successor || !updated) throw pfError('PROBLEM_FORMULATION_STATE_CONFLICT');
        await insertProblemFormulationCaseEvent(tx, {
          familyId: input.familyId, caseId: input.caseId, actorAccountId: input.actor.accountId,
          eventType: 'CASE_PROBLEM_FORMULATION_CORRECTED',
          metadata: {
            fromFormulationVersion: current.version, toFormulationVersion: successor.version,
            fromStatus: 'CONFIRMED', toStatus: 'PRESENTED', version: updated.version,
          },
        });
        await insertProblemFormulationAudit(tx, {
          familyId: input.familyId, caseId: input.caseId, actorAccountId: input.actor.accountId,
          eventType: 'CASE_PROBLEM_FORMULATION_MATERIAL_CHANGE_RESOLVED',
          resourceType: 'PROBLEM_FORMULATION', resourceId: successor.id,
          metadata: {
            ...(manual?{manualReview:manual}:{}),
            trigger: DIGITAL_USE_RECHECK_INTENT, reviewDecision: 'MATERIAL_CHANGE',
            requestedByPersonId: input.actor.personId,
            formulationId: current.id, formulationVersion: current.version,
            targetPersonId: input.targetPersonId, nodeCode: '01003', nodeRevision: node.revision,
            reviewEvidenceRefs: revised,
            successorId: successor.id, successorVersion: successor.version,
            fromReviewState: 'NEEDS_REVIEW', toReviewState: 'CURRENT',
            fromPhase: 'GOALS', toPhase: 'PROBLEM_FORMULATION', version: updated.version,
          },
        });
        // This verification runs only after the shared idempotent helper
        // has released its savepoint and written the successful receipt.
        // A denial there must roll back the outer transaction, including that
        // receipt, rather than be converted into a cached business error.
        finalizeSuccess = async () => {
          const settled = await ownerLocks();
          assertCaseGuards(settled.caseRow, updated.version, 'PROBLEM_FORMULATION');
          if (settled.current?.id !== successor.id || settled.current.version !== successor.version ||
              settled.current.status !== 'PRESENTED' || settled.current.review_state !== 'CURRENT') {
            throw pfError('PROBLEM_FORMULATION_STATE_CONFLICT');
          }
          const currentPolicyUntil = await ensureCurrentProcessing(settled.caseRow);
          const currentCompliance = await runComplianceGate(tx, persons, 'PUBLIC');
          if (!isDependencySubset(mandatoryDependencies(authoritative, currentCompliance), candidate.dependencyRefs)) {
            throw pfError('PROBLEM_FORMULATION_DEPENDENCY_INVALID');
          }
          const deadline = policyUntil !== null && (currentPolicyUntil === null || policyUntil < currentPolicyUntil)
            ? policyUntil : currentPolicyUntil;
          await assertCurrentSettlement(deadline);
        };
        return {
          status: 201,
          body: { action: 'MATERIAL_RECHECK', caseId: input.caseId, caseVersion: updated.version, formulationVersion: successor.version },
          etag: caseVersionEtag(updated.version),
        };
      });
      if (result.status === 201) {
        if (!finalizeSuccess) throw new Error('RECHECK_SETTLEMENT_MISSING');
        // The final release clock is the last database action before COMMIT.
        await finalizeSuccess();
      }
      return result;
    });
  } catch (error) {
    return mapServiceError(error);
  }
}

export interface ReviewResolutionInput extends MutationInput {
  formulationId: string;
  formulationVersion: number;
  decision: 'NO_MATERIAL_IMPACT' | 'MATERIAL_CHANGE';
  reviewBasis: string;
  reviewEvidenceRefs?: EvidenceRef[];
  successorChanges?: Partial<ProblemFormulationContent>;
  note?: string;
}

/**
 * AUTH-006 single authoritative Problem Formulation review-resolution command.
 *
 * This is the only application operation allowed to turn
 * review_state=NEEDS_REVIEW back into CURRENT. It binds an authorized Family
 * V1 formulation actor, the exact Family/Case/formulation id/version, an
 * explicit review decision and review basis, current dependency validity and
 * an authoritative review-resolution audit event in one transaction.
 *
 * It is internal: the product authority does not define a public review API.
 */
export async function resolveProblemFormulationReview(
  pool: pg.Pool,
  input: ReviewResolutionInput
): Promise<{ status: number; body: unknown; etag: string | null }> {
  try {
    const reviewBasis = input.reviewBasis.trim();
    if (reviewBasis.length === 0 || reviewBasis.length > 500) {
      return {
        status: 422,
        body: {
          code: 'VALIDATION_ERROR',
          message: 'reviewBasis must be 1..500 characters',
        },
        etag: null,
      };
    }

    const reviewEvidenceRefs = canonicalEvidenceRefs(
      input.reviewEvidenceRefs ?? []
    );

    return await withRlsTransaction(
      pool,
      {
        familyId: input.familyId,
        accountId: input.actor.accountId,
        personId: input.actor.personId,
        purpose: 'FAMILY_MANAGEMENT',
      },
      async (tx) => {
        await authorize(tx, {
          actor: input.actor,
          familyId: input.familyId,
          caseId: input.caseId,
          action:
            input.decision === 'NO_MATERIAL_IMPACT'
              ? 'CASE_CONFIRM_PROBLEM_FORMULATION'
              : 'CASE_CORRECT_PROBLEM_FORMULATION',
        });

        const hash = requestHash({
          familyId: input.familyId,
          caseId: input.caseId,
          formulationId: input.formulationId,
          formulationVersion: input.formulationVersion,
          expectedCaseVersion: input.expectedCaseVersion,
          decision: input.decision,
          reviewBasis,
          reviewEvidenceRefs,
          successorChanges: input.successorChanges ?? null,
          note: input.note ?? null,
        });
        const keyBytes = caseIdempotencyKeyBytes(input.idempotencyKey);
        const slot = await acquireSlot(
          tx,
          input.actor,
          'PROBLEM_FORMULATION_REVIEW_RESOLVE',
          keyBytes,
          hash
        );
        return executeIdempotentBusiness(
          tx,
          {
            actor: input.actor,
            commandType: 'PROBLEM_FORMULATION_REVIEW_RESOLVE',
            caseId: input.caseId,
            keyBytes,
            slot,
          },
          async () => {
            await lockFamily(tx, input.familyId);
            const caseRow = await lockCase(tx, input.caseId);
            assertCaseGuards(caseRow, input.expectedCaseVersion, 'GOALS');

            const current = await lockCurrentForResponse(tx, {
              caseId: input.caseId,
              formulationVersion: input.formulationVersion,
            });
            if (current.id !== input.formulationId) {
              throw pfError('PROBLEM_FORMULATION_STATE_CONFLICT');
            }
            if (
              current.status !== 'CONFIRMED' ||
              current.review_state !== 'NEEDS_REVIEW'
            ) {
              throw pfError('PROBLEM_FORMULATION_STATE_CONFLICT');
            }

            if (input.decision === 'NO_MATERIAL_IMPACT') {
              if (reviewEvidenceRefs.length === 0) {
                throw httpError(
                  'VALIDATION_ERROR',
                  'no-material-impact review requires reviewEvidenceRefs'
                );
              }
              const reviewResolution = await resolveEvidenceRefs(
                tx,
                input.caseId,
                reviewEvidenceRefs
              );
              if (reviewResolution.missing.length > 0) {
                throw pfError(
                  'PROBLEM_FORMULATION_EVIDENCE_INVALID',
                  'reviewed Evidence does not exist in this Case'
                );
              }
              for (const ref of reviewEvidenceRefs) {
                const member = reviewResolution.members.get(
                  canonicalEvidenceKey(ref)
                );
                if (
                  !member ||
                  !member.usable ||
                  member.caseId.toLowerCase() !== input.caseId.toLowerCase()
                ) {
                  throw pfError(
                    'PROBLEM_FORMULATION_EVIDENCE_INVALID',
                    'reviewed Evidence is not current-valid in this Case'
                  );
                }
              }
              await assertReviewEvidenceCoversAffectedDependencies(
                tx,
                input.caseId,
                current.dependency_refs,
                reviewEvidenceRefs
              );

              await assertFormulationSourcesAccessible(
                tx, input.caseId, contentOf(current), reviewEvidenceRefs
              );
              const authoritative: AuthoritativeEvidenceSet = {
                refs: reviewEvidenceRefs,
                members: [...reviewResolution.members.values()],
              };
              const persons = await processingPersonIds(tx, {
                actor: input.actor,
                caseRow,
                authoritative,
              });
              await runComplianceGate(tx, persons, 'PUBLIC');

              const resolution = await resolveProblemFormulationReviewState(tx, {
                id: current.id,
                caseId: input.caseId,
                version: current.version,
                decision: 'NO_MATERIAL_IMPACT',
                successorContent: null,
                successorUserResponse: null,
                expectedCaseVersion: input.expectedCaseVersion,
              });

              await insertProblemFormulationAudit(tx, {
                familyId: input.familyId,
                caseId: input.caseId,
                actorAccountId: input.actor.accountId,
                eventType: 'CASE_PROBLEM_FORMULATION_REVIEW_RESOLVED',
                resourceType: 'PROBLEM_FORMULATION',
                resourceId: resolution.resolved.id,
                metadata: {
                  formulationId: resolution.resolved.id,
                  formulationVersion: resolution.resolved.version,
                  reviewDecision: 'NO_MATERIAL_IMPACT',
                  reviewBasis,
                  reviewEvidenceRefs,
                  fromReviewState: 'NEEDS_REVIEW',
                  toReviewState: 'CURRENT',
                  version: caseRow.version,
                },
              });

              return {
                status: 200,
                body: envelope(caseRow.version, resolution.resolved),
                etag: caseVersionEtag(caseRow.version),
              };
            }

            const changes = input.successorChanges ?? {};
            if (Object.keys(changes).length === 0) {
              throw httpError(
                'VALIDATION_ERROR',
                'material change requires successor content'
              );
            }
            await assertFormulationSourcesAccessible(tx, input.caseId, contentOf(current));
            const merged = mergeCorrection(contentOf(current), changes);
            const authoritative = await validateAccessibleFormulationContent(
              tx,
              input.caseId,
              merged
            );
            const persons = await processingPersonIds(tx, {
              actor: input.actor,
              caseRow,
              authoritative,
            });
            const compliance = await runComplianceGate(tx, persons, 'PUBLIC');
            const mandatory = mandatoryDependencies(authoritative, compliance);
            if (!isDependencySubset(mandatory, merged.dependencyRefs)) {
              throw pfError(
                'PROBLEM_FORMULATION_DEPENDENCY_INVALID',
                'mandatory dependency refs are missing from the successor formulation'
              );
            }

            const response: UserResponse = {
              kind: 'CORRECTION',
              actorPersonId: input.actor.personId,
              respondedAt: new Date().toISOString(),
              ...(input.note !== undefined ? { note: input.note } : {}),
            };

            const resolution = await resolveProblemFormulationReviewState(tx, {
              id: current.id,
              caseId: input.caseId,
              version: current.version,
              decision: 'MATERIAL_CHANGE',
              successorContent: merged,
              successorUserResponse: response,
              expectedCaseVersion: input.expectedCaseVersion,
            });
            const successor = resolution.successor;
            const updatedCase = resolution.caseRow;
            if (successor === null || updatedCase === null) {
              throw pfError('PROBLEM_FORMULATION_STATE_CONFLICT');
            }

            await insertProblemFormulationCaseEvent(tx, {
              familyId: input.familyId,
              caseId: input.caseId,
              actorAccountId: input.actor.accountId,
              eventType: 'CASE_PROBLEM_FORMULATION_CORRECTED',
              metadata: {
                fromFormulationVersion: current.version,
                toFormulationVersion: successor.version,
                fromStatus: 'CONFIRMED',
                toStatus: 'PRESENTED',
                version: updatedCase.version,
              },
            });
            await insertProblemFormulationAudit(tx, {
              familyId: input.familyId,
              caseId: input.caseId,
              actorAccountId: input.actor.accountId,
              eventType:
                'CASE_PROBLEM_FORMULATION_MATERIAL_CHANGE_RESOLVED',
              resourceType: 'PROBLEM_FORMULATION',
              resourceId: successor.id,
              metadata: {
                formulationId: current.id,
                formulationVersion: current.version,
                reviewDecision: 'MATERIAL_CHANGE',
                reviewBasis,
                successorId: successor.id,
                successorVersion: successor.version,
                fromReviewState: 'NEEDS_REVIEW',
                toReviewState: 'CURRENT',
                fromPhase: 'GOALS',
                toPhase: 'PROBLEM_FORMULATION',
                version: updatedCase.version,
              },
            });

            return {
              status: 201,
              body: envelope(updatedCase.version, successor),
              etag: caseVersionEtag(updatedCase.version),
            };
          }
        );
      }
    );
  } catch (error) {
    return mapServiceError(error);
  }
}

export async function reassessFromFormulation(
  pool: pg.Pool,
  input: MutationInput & { formulationVersion: number; basis: ReassessmentBasis }
): Promise<{ status: number; body: unknown; etag: string | null }> {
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
        await authorize(tx, {
          actor: input.actor,
          familyId: input.familyId,
          caseId: input.caseId,
          action: 'CASE_REASSESS_FROM_FORMULATION',
        });

        const validatedBasisFingerprint = reassessmentBasisFingerprint(input.basis);
        const hash = requestHash({
          familyId: input.familyId,
          caseId: input.caseId,
          formulationVersion: input.formulationVersion,
          expectedCaseVersion: input.expectedCaseVersion,
          validatedBasisFingerprint,
        });
        const keyBytes = caseIdempotencyKeyBytes(input.idempotencyKey);
        const slot = await acquireSlot(
          tx,
          input.actor,
          'CASE_REASSESS_FROM_FORMULATION',
          keyBytes,
          hash
        );
        return executeIdempotentBusiness(
          tx,
          {
            actor: input.actor,
            commandType: 'CASE_REASSESS_FROM_FORMULATION',
            caseId: input.caseId,
            keyBytes,
            slot,
          },
          async () => {

        await lockFamily(tx, input.familyId);
        const caseRow = await lockCase(tx, input.caseId);
        assertCaseGuards(caseRow, input.expectedCaseVersion, 'PROBLEM_FORMULATION');

        const current = await lockCurrentProblemFormulation(tx, input.caseId);
        if (!current) throw pfError('PROBLEM_FORMULATION_STATE_CONFLICT');
        if (current.version !== input.formulationVersion) {
          throw pfError('PROBLEM_FORMULATION_VERSION_CONFLICT');
        }
        assertProblemFormulationReviewCurrent(current.review_state);
        await validateReassessmentBasis(tx, current, input.basis);

        const authoritative = await revalidateCurrent(tx, input.caseId, current);
        const persons = await processingPersonIds(tx, {
          actor: input.actor,
          caseRow,
          authoritative,
        });
        await runComplianceGate(tx, persons);

        const updated = await advanceCasePhaseAndVersion(tx, {
          caseId: input.caseId,
          expectedVersion: input.expectedCaseVersion,
          fromPhase: 'PROBLEM_FORMULATION',
          toPhase: 'ASSESSMENT',
        });

        await insertProblemFormulationCaseEvent(tx, {
          familyId: input.familyId,
          caseId: input.caseId,
          actorAccountId: input.actor.accountId,
          eventType: 'CASE_REASSESSMENT_STARTED',
          metadata: {
            formulationVersion: current.version,
            fromPhase: 'PROBLEM_FORMULATION',
            toPhase: 'ASSESSMENT',
            version: updated.version,
          },
        });
        await insertProblemFormulationAudit(tx, {
          familyId: input.familyId,
          caseId: input.caseId,
          actorAccountId: input.actor.accountId,
          eventType: 'CASE_REASSESSMENT_STARTED',
          resourceType: 'CASE',
          resourceId: input.caseId,
          metadata: {
            formulationVersion: current.version,
            fromPhase: 'PROBLEM_FORMULATION',
            toPhase: 'ASSESSMENT',
            version: updated.version,
          },
        });

        const body = envelope(updated.version, current);
        return { status: 200, body, etag: caseVersionEtag(updated.version) };
          }
        );
      }
    );
  } catch (error) {
    return mapServiceError(error);
  }
}

export function formulationVersionRef(
  refs: readonly EvidenceRef[]
): string[] {
  return refs.map((ref) => canonicalEvidenceKey(ref));
}

export function assertSafeVersion(value: number): void {
  assertVersionBound(value);
}

export async function findFormulationByVersion(
  tx: pg.PoolClient,
  caseId: string,
  version: number
): Promise<ProblemFormulationRow | null> {
  return getProblemFormulationByVersion(tx, caseId, version);
}
