import { createHash } from 'node:crypto';
import {
  assertComplianceObligationsSupported,
  type ComplianceEvaluationResult,
  type ComplianceObligation,
} from '@xiaoshuyin/compliance';
import type { SafetyPrecheckDecision } from '@xiaoshuyin/domain';
import { validateTaskCandidate } from '../task-runtime/candidate.js';
import {
  bindTaskRequest,
  type AiTaskRequest,
  type AiTaskResult,
  type TaskSourceRef,
} from '../task-runtime/contracts.js';

const IDENTIFIER_PATTERN = /^[a-z][a-z0-9_]*$/;
const AUTHORITY_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/;
const TOP_LEVEL_KEYS = ['candidate', 'sourceRefs'] as const;
const CANDIDATE_KEYS = [
  'candidate_action',
  'risk',
  'missing_evidence',
  'proposed_assertions',
  'response_policy',
] as const;
const RISK_KEYS = ['level', 'signals'] as const;
const RESPONSE_POLICY_KEYS = ['mode', 'streaming_allowed'] as const;
const SOURCE_REF_KEYS = ['id', 'version'] as const;

export type CandidateVocabulary = Parameters<typeof validateTaskCandidate>[1];

export type JsonSchemaValidationResult =
  | { readonly valid: true }
  | { readonly valid: false; readonly reasonCode: 'JSON_SCHEMA_INVALID' };

export type ExecutionOrigin = 'AUTHENTIC_031_EXECUTION' | 'SYNTHETIC_FIXTURE' | 'UNVERIFIED';

export interface ExecutionProofBinding {
  readonly requestDigest?: string;
  readonly candidateDigest?: string;
  readonly caseVersion?: number;
  readonly inputRevision?: number;
  readonly contextRevision?: string;
  readonly policyVersion?: string;
  readonly scenePackageVersion?: string;
}

export interface DecisionExecutionInput {
  readonly status: 'SUCCESS' | 'FAILED' | 'STALE' | 'INTERRUPTED' | 'NOT_CLAIMED' | 'LOST' | 'MISSING';
  readonly result: AiTaskResult<unknown> | null;
  readonly executionAuthenticity?: {
    readonly origin: ExecutionOrigin;
    readonly executionProofId?: string;
    readonly proofBinding?: ExecutionProofBinding;
  };
}

export interface CurrentAuthorizationObservation {
  readonly decision: 'ALLOW' | 'DENY';
  readonly actorAccountId: string;
  readonly actorPersonId: string;
  readonly familyId: string;
  readonly caseId: string;
  readonly purpose: 'FAMILY_MANAGEMENT';
  readonly authorizationVersion: string;
}

export interface CurrentConsentObservation {
  readonly status: 'GRANTED' | 'REVOKED' | 'DENIED' | 'EXPIRED' | 'MISSING';
  readonly consentVersion: string;
  readonly purpose: string;
  readonly scopeCovered: boolean;
  readonly subjectPersonId: string;
}

export interface CurrentSafetyObservation {
  readonly safetyVersion: string;
  readonly caseStatus: 'OPEN' | 'WAITING' | 'LOST_CONTACT' | 'SAFETY_HOLD' | 'CLOSED';
  readonly decision: SafetyPrecheckDecision;
}

export interface CurrentComplianceObservation {
  readonly complianceVersion: string;
  readonly evaluation: ComplianceEvaluationResult;
  readonly supportedObligations: readonly ComplianceObligation[];
}

export interface CurrentTaskPolicy {
  readonly active: boolean;
  readonly taskName: AiTaskRequest['taskName'];
  readonly taskRole: AiTaskRequest['taskRole'];
  readonly taskOwnerVersion: string;
  readonly policyVersion: string;
  readonly scenePackageVersion: string;
  readonly allowedActions: readonly string[];
  readonly clarificationActions: readonly string[];
  readonly allowClarificationOnUnclear: boolean;
  readonly allowedResponseIntents: readonly string[];
  readonly clarificationResponseIntents?: readonly string[];
  readonly actionResponseIntents?: Readonly<Record<string, readonly string[]>>;
  readonly allowedAudience: readonly string[];
  readonly impactLevel: 'ordinary' | 'high_impact';
  readonly streamingAllowed: boolean;
  readonly mandatoryEvidenceMet: boolean;
  readonly requireExplicitClarificationSignal: boolean;
}

export interface CurrentNodeEligibility {
  readonly eligible: boolean;
  readonly nodeCode: string;
  readonly centralPhase: string;
  readonly parallelEligible: boolean;
  readonly reasonCode?: string;
}

export interface SourcePolicyDescriptor {
  readonly id: string;
  readonly version: string;
  readonly sourceKind?: 'PROFESSIONAL_RAG' | 'DOMAIN_NON_RAG';
  readonly state: 'CURRENT' | 'RETIRED' | 'SUSPENDED' | 'STALE';
  readonly allowedUse: 'PROCESS_AND_DISCLOSE' | 'PROCESS_ONLY' | 'FORBIDDEN';
  readonly disclosableToAudiences: readonly string[];
  readonly ageAndStageApplicable: boolean;
  readonly derivedFromCrossMember: boolean;
  readonly factStatus: 'CONFIRMED_FACT' | 'STATEMENT' | 'HYPOTHESIS' | 'CONFLICT' | 'UNKNOWN';
}

export interface CurrentEvidenceContext {
  readonly hasSourceConflict: boolean;
  readonly unknownEvidenceCodes: readonly string[];
  readonly conflictingSourceIds: readonly string[];
  readonly sourcePolicies: readonly SourcePolicyDescriptor[];
}

export interface DecisionAdmissibilityInput {
  readonly nowMs: number;
  readonly proposedRequest: unknown;
  readonly currentOwnerRequest: unknown;
  readonly execution: DecisionExecutionInput;
  readonly vocabulary: CandidateVocabulary;
  readonly authorizedSourceRefs: readonly TaskSourceRef[];
  readonly requiredSourceRefs: readonly TaskSourceRef[];
  readonly expectedConsentSubjectPersonId?: string;
  readonly expectedConsentPurpose?: string;
  readonly authorization: CurrentAuthorizationObservation | null;
  readonly consent: CurrentConsentObservation | null;
  readonly safety: CurrentSafetyObservation | null;
  readonly compliance: CurrentComplianceObservation | null;
  readonly taskPolicy: CurrentTaskPolicy | null;
  readonly nodeEligibility: CurrentNodeEligibility | null;
  readonly evidenceContext: CurrentEvidenceContext | null;
}

export interface DecisionVersionPins {
  readonly sessionEpoch: number;
  readonly caseVersion: number;
  readonly inputRevision: number;
  readonly contextRevision: string;
  readonly authorizationVersion: string;
  readonly consentVersion: string;
  readonly policyVersion: string;
  readonly scenePackageVersion: string;
  readonly promptVersion: string;
  readonly modelRouteVersion: string;
  readonly safetyVersion: string;
  readonly complianceVersion: string;
  readonly taskOwnerVersion: string;
  readonly provider: string;
  readonly modelId: string;
  readonly modelRevision: string;
}

export interface EligibleDecision {
  readonly status: 'ELIGIBLE';
  readonly decisionId: string;
  readonly authenticityScope: 'CONTROLLED_FIXTURE_ONLY';
  readonly runId: string;
  readonly messageId: string;
  readonly actorAccountId: string;
  readonly actorPersonId: string;
  readonly familyId: string;
  readonly caseId: string;
  readonly purpose: 'FAMILY_MANAGEMENT';
  readonly taskName: AiTaskRequest['taskName'];
  readonly taskRole: AiTaskRequest['taskRole'];
  readonly decisionKind: 'BOUNDED_ACTION' | 'BOUNDED_CLARIFICATION';
  readonly approvedAction: string;
  readonly allowedResponseIntents: readonly string[];
  readonly allowedAudience: readonly string[];
  readonly impactLevel: 'ordinary' | 'high_impact';
  readonly streamingPermittedByDecision: boolean;
  readonly effectiveSourceScopes: readonly SourcePolicyDescriptor[];
  readonly preservedUnknowns: readonly string[];
  readonly preservedConflicts: readonly string[];
  readonly versionPins: DecisionVersionPins;
  readonly grantsDomainWrite: false;
  readonly grantsReleaseAuthority: false;
  readonly responseDispatchAllowed: true;
}

export interface RejectedDecision {
  readonly status: 'DENIED' | 'STALE' | 'UNAVAILABLE';
  readonly reasonCode: string;
  readonly grantsDomainWrite: false;
  readonly grantsReleaseAuthority: false;
  readonly responseDispatchAllowed: false;
}

export type DecisionAdmissibilityResult = EligibleDecision | RejectedDecision;

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function isExactPlainRecord(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.length !== keys.length) return false;
  return keys.every(key => Object.prototype.hasOwnProperty.call(value, key));
}

function isClosedLabel(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 80 && IDENTIFIER_PATTERN.test(value);
}

function isAuthorityId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 128 &&
    AUTHORITY_ID_PATTERN.test(value) &&
    !['UNKNOWN', 'UNAVAILABLE', 'NOT_APPLICABLE'].includes(value.toUpperCase())
  );
}

/**
 * Closed JSON-Schema-equivalent structural validation for the §17 Decision Envelope.
 * Paired independently with 031 `validateTaskCandidate` (Zod) to enforce dual Authority schemas.
 */
export function validateCandidateJsonSchema(raw: unknown): JsonSchemaValidationResult {
  const fail = { valid: false, reasonCode: 'JSON_SCHEMA_INVALID' } as const;
  if (!isExactPlainRecord(raw, TOP_LEVEL_KEYS)) return fail;

  const { candidate, sourceRefs } = raw;
  if (!isExactPlainRecord(candidate, CANDIDATE_KEYS)) return fail;
  if (!isClosedLabel(candidate['candidate_action'])) return fail;

  const risk = candidate['risk'];
  if (!isExactPlainRecord(risk, RISK_KEYS) || !isClosedLabel(risk['level'])) return fail;
  if (!Array.isArray(risk['signals']) || risk['signals'].length > 32 || !risk['signals'].every(isClosedLabel)) {
    return fail;
  }

  const missingEvidence = candidate['missing_evidence'];
  if (!Array.isArray(missingEvidence) || missingEvidence.length > 32 || !missingEvidence.every(isClosedLabel)) {
    return fail;
  }

  const assertions = candidate['proposed_assertions'];
  if (!Array.isArray(assertions) || assertions.length !== 0) return fail;

  const responsePolicy = candidate['response_policy'];
  if (!isExactPlainRecord(responsePolicy, RESPONSE_POLICY_KEYS)) return fail;
  if (!isClosedLabel(responsePolicy['mode']) || typeof responsePolicy['streaming_allowed'] !== 'boolean') {
    return fail;
  }

  if (!Array.isArray(sourceRefs) || sourceRefs.length > 64) return fail;
  const seenIds = new Set<string>();
  for (const ref of sourceRefs) {
    if (!isExactPlainRecord(ref, SOURCE_REF_KEYS)) return fail;
    if (!isAuthorityId(ref['id']) || !isAuthorityId(ref['version']) || seenIds.has(ref['id'])) return fail;
    seenIds.add(ref['id']);
  }

  return { valid: true };
}

function reject(status: 'DENIED' | 'STALE' | 'UNAVAILABLE', reasonCode: string): RejectedDecision {
  return {
    status,
    reasonCode,
    grantsDomainWrite: false,
    grantsReleaseAuthority: false,
    responseDispatchAllowed: false,
  };
}

function computeRequestDigest(request: AiTaskRequest): string {
  return sha256(JSON.stringify(request));
}

function computeCandidateDigest(result: AiTaskResult<unknown>): string {
  return sha256(JSON.stringify({ candidate: result.candidate, sourceRefs: result.sourceRefs }));
}

function validateExecutionMetadata(
  execution: DecisionExecutionInput,
  request: AiTaskRequest,
  nowMs: number,
):
  | { ok: true; result: AiTaskResult<unknown>; authenticityScope: EligibleDecision['authenticityScope'] }
  | { ok: false; rejected: RejectedDecision } {
  if (execution.status === 'STALE') return { ok: false, rejected: reject('STALE', 'EXECUTION_STALE') };
  if (execution.status !== 'SUCCESS' || execution.result === null) {
    return { ok: false, rejected: reject('UNAVAILABLE', 'EXECUTION_NOT_SUCCESS') };
  }

  const auth = execution.executionAuthenticity;
  if (!auth) {
    return { ok: false, rejected: reject('DENIED', 'EXECUTION_ORIGIN_UNVERIFIED') };
  }
  // Group A has no real 031 production execution authenticator; never let arbitrary input elevate to AUTHENTIC_031_EXECUTION.
  if (auth.origin === 'AUTHENTIC_031_EXECUTION') {
    return { ok: false, rejected: reject('UNAVAILABLE', 'AUTHENTIC_031_EXECUTION_UNAVAILABLE') };
  }
  if (auth.origin !== 'SYNTHETIC_FIXTURE') {
    return { ok: false, rejected: reject('DENIED', 'EXECUTION_ORIGIN_UNVERIFIED') };
  }
  if (auth.executionProofId !== undefined && auth.executionProofId.trim() === '') {
    return { ok: false, rejected: reject('DENIED', 'EXECUTION_PROOF_EMPTY') };
  }

  const result = execution.result;
  if (
    result.runId !== request.runId ||
    result.provider !== request.provider ||
    result.modelId !== request.modelId ||
    result.modelRevision !== request.modelRevision
  ) {
    return { ok: false, rejected: reject('DENIED', 'EXECUTION_IDENTITY_MISMATCH') };
  }

  if (auth.proofBinding) {
    const binding = auth.proofBinding;
    if (
      (binding.requestDigest !== undefined && binding.requestDigest !== computeRequestDigest(request)) ||
      (binding.candidateDigest !== undefined && binding.candidateDigest !== computeCandidateDigest(result)) ||
      (binding.caseVersion !== undefined && binding.caseVersion !== request.caseVersion) ||
      (binding.inputRevision !== undefined && binding.inputRevision !== request.inputRevision) ||
      (binding.contextRevision !== undefined && binding.contextRevision !== request.contextRevision) ||
      (binding.policyVersion !== undefined && binding.policyVersion !== request.policyVersion) ||
      (binding.scenePackageVersion !== undefined && binding.scenePackageVersion !== request.scenePackageVersion)
    ) {
      return { ok: false, rejected: reject('DENIED', 'EXECUTION_PROOF_BINDING_MISMATCH') };
    }
  }

  const startedMs = Date.parse(result.startedAt);
  const completedMs = Date.parse(result.completedAt);
  if (!Number.isFinite(startedMs) || !Number.isFinite(completedMs) || completedMs < startedMs || completedMs > nowMs) {
    return { ok: false, rejected: reject('DENIED', 'EXECUTION_TIMESTAMPS_INVALID') };
  }

  return {
    ok: true,
    result,
    authenticityScope: 'CONTROLLED_FIXTURE_ONLY',
  };
}

function validateGates(
  request: AiTaskRequest,
  nowMs: number,
  expectedConsentSubjectPersonId: string | undefined,
  expectedConsentPurpose: string | undefined,
  authorization: CurrentAuthorizationObservation,
  consent: CurrentConsentObservation,
  safety: CurrentSafetyObservation,
  compliance: CurrentComplianceObservation,
): RejectedDecision | null {
  if (authorization.decision !== 'ALLOW') return reject('DENIED', 'AUTHORIZATION_DENIED');
  if (
    authorization.actorAccountId !== request.actorAccountId ||
    authorization.actorPersonId !== request.actorPersonId ||
    authorization.familyId !== request.familyId ||
    authorization.caseId !== request.caseId ||
    authorization.purpose !== request.purpose ||
    authorization.authorizationVersion !== request.authorizationVersion
  ) {
    return reject('STALE', 'AUTHORIZATION_BINDING_MISMATCH');
  }

  const expectedSubject = expectedConsentSubjectPersonId ?? request.actorPersonId;
  const expectedPurpose = expectedConsentPurpose ?? request.purpose;
  if (typeof expectedSubject !== 'string' || expectedSubject.trim() === '') {
    return reject('DENIED', 'CONSENT_EXPECTED_SUBJECT_MISSING');
  }
  if (consent.subjectPersonId !== expectedSubject) {
    return reject('DENIED', 'CONSENT_SUBJECT_MISMATCH');
  }
  if (consent.purpose !== expectedPurpose) {
    return reject('DENIED', 'CONSENT_PURPOSE_MISMATCH');
  }
  if (consent.consentVersion !== request.consentVersion) {
    return reject('STALE', 'CONSENT_VERSION_MISMATCH');
  }
  if (consent.status !== 'GRANTED' || !consent.scopeCovered) {
    return reject('DENIED', 'CONSENT_DENIED_OR_REVOKED');
  }

  if (
    safety.safetyVersion !== request.safetyVersion ||
    safety.decision.caseId !== request.caseId ||
    safety.decision.caseVersion !== request.caseVersion
  ) {
    return reject('STALE', 'SAFETY_STALE');
  }
  if (
    safety.caseStatus === 'SAFETY_HOLD' ||
    safety.decision.kind === 'ALREADY_HELD' ||
    safety.decision.kind === 'ENTER_HOLD'
  ) {
    return reject('DENIED', 'SAFETY_HOLD_ACTIVE');
  }
  if (safety.caseStatus === 'CLOSED') return reject('DENIED', 'CASE_CLOSED');
  if (safety.decision.kind !== 'ALLOW') return reject('DENIED', 'SAFETY_DENIED');

  if (compliance.complianceVersion !== request.complianceVersion) {
    return reject('STALE', 'COMPLIANCE_VERSION_MISMATCH');
  }
  if (
    compliance.evaluation.policyVersion === null ||
    String(compliance.evaluation.policyVersion) !== request.complianceVersion
  ) {
    return reject('STALE', 'COMPLIANCE_POLICY_PIN_MISMATCH');
  }

  const evalAtMs = Date.parse(compliance.evaluation.evaluatedAt);
  const fromMs = compliance.evaluation.effectiveFrom ? Date.parse(compliance.evaluation.effectiveFrom) : Number.NaN;
  let untilMs = Number.POSITIVE_INFINITY;
  if (compliance.evaluation.effectiveUntil !== null) {
    untilMs = Date.parse(compliance.evaluation.effectiveUntil);
    if (!Number.isFinite(untilMs)) {
      return reject('STALE', 'COMPLIANCE_EVALUATION_EXPIRED_OR_INVALID');
    }
  }
  if (
    !Number.isFinite(evalAtMs) ||
    evalAtMs > nowMs ||
    !Number.isFinite(fromMs) ||
    fromMs > nowMs ||
    untilMs <= fromMs ||
    nowMs >= untilMs
  ) {
    return reject('STALE', 'COMPLIANCE_EVALUATION_EXPIRED_OR_INVALID');
  }

  const checkedCompliance = assertComplianceObligationsSupported(
    compliance.evaluation,
    compliance.supportedObligations,
  );
  if (checkedCompliance.gate === 'BLOCK') {
    const status = checkedCompliance.reasonCode === 'COMPLIANCE_CAPABILITY_UNAVAILABLE' ? 'UNAVAILABLE' : 'DENIED';
    return reject(status, checkedCompliance.reasonCode ?? 'COMPLIANCE_BLOCKED');
  }

  return null;
}

function validateBoundSourceParams(
  boundSources: readonly TaskSourceRef[],
  authorizedSourceRefs: readonly TaskSourceRef[],
  requiredSourceRefs: readonly TaskSourceRef[],
): RejectedDecision | null {
  const boundMap = new Map(boundSources.map(ref => [ref.id, ref.version]));
  const authMap = new Map(authorizedSourceRefs.map(ref => [ref.id, ref.version]));
  if (
    boundMap.size !== boundSources.length ||
    authMap.size !== authorizedSourceRefs.length ||
    boundMap.size !== authMap.size ||
    boundSources.some(ref => authMap.get(ref.id) !== ref.version) ||
    requiredSourceRefs.some(ref => boundMap.get(ref.id) !== ref.version)
  ) {
    return reject('STALE', 'BOUND_SOURCE_REFS_MISMATCH');
  }
  return null;
}

function validateEvidenceSourcePolicies(
  boundSources: readonly TaskSourceRef[],
  candidateSourceRefs: readonly TaskSourceRef[],
  evidenceContext: CurrentEvidenceContext,
): { ok: true; effectiveScopes: readonly SourcePolicyDescriptor[] } | { ok: false; rejected: RejectedDecision } {
  const boundMap = new Map(boundSources.map(ref => [ref.id, ref.version]));
  const policyById = new Map(evidenceContext.sourcePolicies.map(item => [item.id, item]));
  for (const boundRef of boundSources) {
    const policyDesc = policyById.get(boundRef.id);
    if (!policyDesc || policyDesc.version !== boundRef.version) {
      return { ok: false, rejected: reject('STALE', 'SOURCE_VERSION_MISMATCH') };
    }
    if (policyDesc.state !== 'CURRENT') {
      return { ok: false, rejected: reject('STALE', 'SOURCE_NOT_CURRENT') };
    }
    if (!policyDesc.ageAndStageApplicable || policyDesc.allowedUse === 'FORBIDDEN') {
      return { ok: false, rejected: reject('DENIED', 'SOURCE_USE_FORBIDDEN') };
    }
  }

  const effectiveScopes: SourcePolicyDescriptor[] = [];
  for (const ref of candidateSourceRefs) {
    const descriptor = policyById.get(ref.id);
    if (!descriptor || descriptor.version !== ref.version || boundMap.get(ref.id) !== ref.version) {
      return { ok: false, rejected: reject('STALE', 'SOURCE_VERSION_MISMATCH') };
    }
    effectiveScopes.push(descriptor);
  }

  return { ok: true, effectiveScopes };
}

function resolveDecisionIntents(
  policy: CurrentTaskPolicy,
  candidateAction: string,
  candidateMode: string,
  isClarification: boolean,
): readonly string[] {
  const taskAllowed = new Set(policy.allowedResponseIntents);
  if (isClarification) {
    const clarifyPool = policy.clarificationResponseIntents ?? [candidateMode];
    return clarifyPool.filter(intent => taskAllowed.has(intent));
  }
  const actionPool = policy.actionResponseIntents?.[candidateAction] ?? [candidateMode];
  return actionPool.filter(intent => taskAllowed.has(intent));
}

/**
 * Evaluate independent business Decision admissibility over a validated 031 candidate.
 * Grants bounded Response generation eligibility only; never grants domain writes or release authority.
 */
export function evaluateDecisionAdmissibility(input: DecisionAdmissibilityInput): DecisionAdmissibilityResult {
  if (!Number.isSafeInteger(input.nowMs) || input.nowMs < 0) {
    return reject('DENIED', 'INVALID_EVALUATION_TIMESTAMP');
  }
  if (
    !input.authorization ||
    !input.consent ||
    !input.safety ||
    !input.compliance ||
    !input.taskPolicy ||
    !input.nodeEligibility ||
    !input.evidenceContext
  ) {
    return reject('UNAVAILABLE', 'OWNER_OBSERVATION_UNAVAILABLE');
  }

  const bound = bindTaskRequest(input.proposedRequest, input.currentOwnerRequest, input.nowMs);
  if (bound.status !== 'CURRENT') {
    return bound.status === 'STALE'
      ? reject('STALE', 'REQUEST_BINDING_STALE')
      : reject('DENIED', 'REQUEST_BINDING_INVALID');
  }
  const request = bound.request;

  const execCheck = validateExecutionMetadata(input.execution, request, input.nowMs);
  if (!execCheck.ok) return execCheck.rejected;

  const rawEnvelope = {
    candidate: execCheck.result.candidate,
    sourceRefs: execCheck.result.sourceRefs,
  };
  if (!validateCandidateJsonSchema(rawEnvelope).valid) {
    return reject('DENIED', 'CANDIDATE_JSON_SCHEMA_INVALID');
  }

  const boundSourceParamErr = validateBoundSourceParams(
    request.sources,
    input.authorizedSourceRefs,
    input.requiredSourceRefs,
  );
  if (boundSourceParamErr) return boundSourceParamErr;

  const candidateCheck = validateTaskCandidate(
    rawEnvelope,
    input.vocabulary,
    request.sources,
    input.requiredSourceRefs,
  );
  if (candidateCheck.status !== 'VALID') {
    return reject('DENIED', 'CANDIDATE_ZOD_OR_SOURCE_INVALID');
  }

  const sourceCheck = validateEvidenceSourcePolicies(
    request.sources,
    candidateCheck.sourceRefs,
    input.evidenceContext,
  );
  if (!sourceCheck.ok) return sourceCheck.rejected;

  const gateRejection = validateGates(
    request,
    input.nowMs,
    input.expectedConsentSubjectPersonId,
    input.expectedConsentPurpose,
    input.authorization,
    input.consent,
    input.safety,
    input.compliance,
  );
  if (gateRejection) return gateRejection;

  const policy = input.taskPolicy;
  if (!policy.active) return reject('STALE', 'TASK_POLICY_INACTIVE');
  if (
    policy.taskName !== request.taskName ||
    policy.taskRole !== request.taskRole ||
    policy.taskOwnerVersion !== request.taskOwnerVersion ||
    policy.policyVersion !== request.policyVersion ||
    policy.scenePackageVersion !== request.scenePackageVersion
  ) {
    return reject('STALE', 'TASK_POLICY_VERSION_MISMATCH');
  }

  if (!input.nodeEligibility.eligible) {
    return reject('DENIED', input.nodeEligibility.reasonCode ?? 'NODE_NOT_ELIGIBLE');
  }

  const candidate = candidateCheck.candidate;
  if (!policy.allowedActions.includes(candidate.candidate_action)) {
    return reject('DENIED', 'ACTION_NOT_PERMITTED_BY_POLICY');
  }
  if (!policy.allowedResponseIntents.includes(candidate.response_policy.mode)) {
    return reject('DENIED', 'RESPONSE_INTENT_NOT_PERMITTED');
  }
  if (policy.allowedAudience.length === 0) {
    return reject('DENIED', 'AUDIENCE_SCOPE_EMPTY');
  }

  const isClarification = policy.clarificationActions.includes(candidate.candidate_action);
  if (!policy.mandatoryEvidenceMet && (!isClarification || !policy.allowClarificationOnUnclear)) {
    return reject('DENIED', 'MANDATORY_EVIDENCE_MISSING');
  }
  if (isClarification) {
    if (!policy.allowClarificationOnUnclear) {
      return reject('DENIED', 'CLARIFICATION_NOT_PERMITTED');
    }
    const hasSignal =
      candidate.missing_evidence.length > 0 ||
      input.evidenceContext.hasSourceConflict ||
      input.evidenceContext.unknownEvidenceCodes.length > 0;
    if (policy.requireExplicitClarificationSignal && !hasSignal) {
      return reject('DENIED', 'CLARIFICATION_NOT_JUSTIFIED');
    }
  }

  const scopedIntents = resolveDecisionIntents(
    policy,
    candidate.candidate_action,
    candidate.response_policy.mode,
    isClarification,
  );
  if (!scopedIntents.includes(candidate.response_policy.mode)) {
    return reject('DENIED', 'RESPONSE_INTENT_NOT_PERMITTED_FOR_DECISION');
  }

  const decisionId =
    'dec_' +
    sha256(
      JSON.stringify({
        runId: request.runId,
        messageId: request.messageId,
        caseId: request.caseId,
        caseVersion: request.caseVersion,
        inputRevision: request.inputRevision,
        policyVersion: request.policyVersion,
        scenePackageVersion: request.scenePackageVersion,
        candidate,
      }),
    );

  return {
    status: 'ELIGIBLE',
    decisionId,
    authenticityScope: execCheck.authenticityScope,
    runId: request.runId,
    messageId: request.messageId,
    actorAccountId: request.actorAccountId,
    actorPersonId: request.actorPersonId,
    familyId: request.familyId,
    caseId: request.caseId,
    purpose: request.purpose,
    taskName: request.taskName,
    taskRole: request.taskRole,
    decisionKind: isClarification ? 'BOUNDED_CLARIFICATION' : 'BOUNDED_ACTION',
    approvedAction: candidate.candidate_action,
    allowedResponseIntents: scopedIntents,
    allowedAudience: [...policy.allowedAudience],
    impactLevel: policy.impactLevel,
    streamingPermittedByDecision:
      policy.impactLevel === 'ordinary' &&
      policy.streamingAllowed &&
      candidate.response_policy.streaming_allowed,
    effectiveSourceScopes: sourceCheck.effectiveScopes,
    preservedUnknowns: [...input.evidenceContext.unknownEvidenceCodes],
    preservedConflicts: [...input.evidenceContext.conflictingSourceIds],
    versionPins: {
      sessionEpoch: request.sessionEpoch,
      caseVersion: request.caseVersion,
      inputRevision: request.inputRevision,
      contextRevision: request.contextRevision,
      authorizationVersion: request.authorizationVersion,
      consentVersion: request.consentVersion,
      policyVersion: request.policyVersion,
      scenePackageVersion: request.scenePackageVersion,
      promptVersion: request.promptVersion,
      modelRouteVersion: request.modelRouteVersion,
      safetyVersion: request.safetyVersion,
      complianceVersion: request.complianceVersion,
      taskOwnerVersion: request.taskOwnerVersion,
      provider: request.provider,
      modelId: request.modelId,
      modelRevision: request.modelRevision,
    },
    grantsDomainWrite: false,
    grantsReleaseAuthority: false,
    responseDispatchAllowed: true,
  };
}
