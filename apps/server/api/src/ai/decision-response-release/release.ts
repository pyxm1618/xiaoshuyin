import { createHash } from 'node:crypto';
import {
  assertComplianceObligationsSupported,
  type AgeBand,
  type ComplianceEvaluationResult,
  type ComplianceObligation,
} from '@xiaoshuyin/compliance';
import type { SafetyPrecheckDecision } from '@xiaoshuyin/domain';
import type { EligibleDecision } from './decision.js';

export type ReleaseMode = 'STREAM_SAFE' | 'BUFFERED_REVIEW' | 'BLOCKED';

const PINNED_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:[:/@][A-Za-z0-9][A-Za-z0-9._-]*)*$/;
const FLOATING_MODEL_PATTERN = /(?:^|[._:/@-])(?:latest|default|current|auto)$/i;
const UNPINNED_MODEL_PATTERN = /^(?:unknown|unversioned|unpinned)$/i;
const URI_PREFIX_PATTERN = /^(?:https?|wss?|ftp|file|data|ssh):/i;

export interface ReleaseBinding {
  readonly release_mode: ReleaseMode;
  readonly case_version: number;
  readonly context_revision: string;
  readonly consent_version: string;
  readonly policy_version: string;
  readonly package_version: string;
  readonly compliance_policy_version: string;
  readonly age_band: AgeBand;
  readonly minor_mode: boolean;
  readonly ai_disclosure_required: boolean;
  readonly generated_content_label_required: boolean;
  readonly allowed_response_intents: readonly string[];
  readonly allowed_audience: readonly string[];
}

export interface ReleaseBindingInput {
  readonly nowMs?: number;
  readonly decision: EligibleDecision;
  readonly authorizationDecision: 'ALLOW' | 'DENY';
  readonly safetyStatus: 'OPEN' | 'WAITING' | 'LOST_CONTACT' | 'SAFETY_HOLD' | 'CLOSED';
  readonly safetyDecision: SafetyPrecheckDecision | null;
  readonly policy: {
    readonly active: boolean;
    readonly policyVersion: string;
    readonly packageVersion: string;
    readonly impactLevel: 'ordinary' | 'high_impact';
    readonly streamingAllowed: boolean;
    readonly allowedResponseIntents: readonly string[];
    readonly allowedAudience: readonly string[];
  } | null;
  readonly compliance: {
    readonly featureCode?: string;
    readonly featureContractRevision?: string;
    readonly compliancePolicyVersion: string;
    readonly evaluation: ComplianceEvaluationResult;
    readonly supportedObligations: readonly ComplianceObligation[];
    readonly ageBand: AgeBand;
    readonly minorMode: boolean;
  } | null;
  readonly caseVersion: number;
  readonly contextRevision: string;
  readonly consentVersion: string;
  readonly channelSupportsStreaming: boolean;
}

export type ReleaseBindingOutcome =
  | { readonly status: 'BOUND'; readonly binding: ReleaseBinding }
  | { readonly status: 'BLOCKED'; readonly releaseMode: 'BLOCKED'; readonly reasonCode: string };

export interface DisclosedSourceRef {
  readonly id: string;
  readonly version: string;
  readonly reason: 'DIRECT_QUOTE' | 'PARAPHRASE' | 'INFERENCE' | 'METADATA';
}

export interface GeneratedContentLabelProof {
  readonly recorded: boolean;
  readonly labelId: string;
  readonly runId: string;
  readonly responseId?: string;
  readonly contentDigest: string;
  readonly modelId: string;
  readonly modelRevision: string;
  readonly compliancePolicyVersion: string;
}

export interface ReleaseComplianceAuthority {
  readonly compliancePolicyVersion: string;
  readonly evaluation: ComplianceEvaluationResult;
  readonly supportedObligations: readonly ComplianceObligation[];
  readonly ageBand: AgeBand;
  readonly minorMode: boolean;
  readonly featureCode: string;
  readonly featureContractRevision?: string;
  readonly sessionMode: 'SIMULATION' | 'STANDARD';
  readonly writesPersonaMemory: boolean;
  readonly writesDomainFact: boolean;
  readonly aiDisclosureRendered: boolean;
  readonly generatedContentLabelRecord: GeneratedContentLabelProof | null;
  readonly visibleLabelAttached: boolean;
  readonly usageReminderDue: boolean;
  readonly usageReminderOwnerAvailable: boolean;
  readonly usageReminderSatisfied: boolean;
}

export interface CurrentSourceEntry {
  readonly id: string;
  readonly version: string;
  readonly state: 'CURRENT' | 'RETIRED' | 'SUSPENDED' | 'STALE';
  readonly ageAndStageApplicable: boolean;
  readonly allowedUse: 'PROCESS_AND_DISCLOSE' | 'PROCESS_ONLY' | 'FORBIDDEN';
  readonly disclosableToAudiences: readonly string[];
}

export type RagAllowSetEntry = CurrentSourceEntry;

export interface ReleaseAuthoritySnapshot {
  readonly runStatus: 'PROCESSING' | 'STALE' | 'INTERRUPTED' | 'FAILED' | 'CANCELLED' | 'COMPLETED';
  readonly interruptionCause?:
    | 'NEW_INPUT_PREEMPTED'
    | 'CONSENT_REVOKED'
    | 'AUTHORIZATION_CHANGED'
    | 'CASE_SWITCHED'
    | 'SAFETY_CHANGED'
    | 'COMPLIANCE_CHANGED'
    | 'POLICY_DEACTIVATED'
    | 'SOURCE_CORRECTED_OR_DELETED';
  readonly sessionExpiresAt: string;
  readonly sessionEpoch: number;
  readonly authorizationDecision: 'ALLOW' | 'DENY';
  readonly authorizationVersion: string;
  readonly caseVersion: number;
  readonly inputRevision: number;
  readonly contextRevision: string;
  readonly consentStatus: 'GRANTED' | 'REVOKED' | 'DENIED' | 'EXPIRED' | 'MISSING';
  readonly consentVersion: string;
  readonly separateConsentRequired: boolean;
  readonly separateConsentGranted: boolean;
  readonly safetyStatus: 'OPEN' | 'WAITING' | 'LOST_CONTACT' | 'SAFETY_HOLD' | 'CLOSED';
  readonly safetyVersion: string;
  readonly safetyDecisionKind: 'ALLOW' | 'ALREADY_HELD' | 'ENTER_HOLD';
  readonly policyVersion: string;
  readonly packageVersion: string;
  readonly policyActive: boolean;
  readonly policyImpactLevel?: 'ordinary' | 'high_impact';
  readonly policyStreamingAllowed?: boolean;
  readonly policyAllowedResponseIntents?: readonly string[];
  readonly policyAllowedAudience?: readonly string[];
  readonly channelSupportsStreaming?: boolean;
  readonly modelRouteVersion: string;
  readonly compliance: ReleaseComplianceAuthority | null;
  readonly currentRagAllowSet: readonly RagAllowSetEntry[];
  readonly currentNonRagSources?: readonly CurrentSourceEntry[];
}

export interface ControlledContentReviewOutcome {
  readonly reviewerKind: 'INDEPENDENT_CONTROLLED_REVIEW' | 'SELF_DECLARED_METADATA';
  readonly verdict: 'APPROVED' | 'REJECTED' | 'AMBIGUOUS';
  readonly runId: string;
  readonly decisionId: string;
  readonly responseId: string;
  readonly contentDigest: string;
  readonly cumulativePrefixDigest: string;
  readonly policyVersion: string;
  readonly reviewedIntent: string;
  readonly reviewedAudience: readonly string[];
  readonly groundedClaimSourceIds: readonly string[];
  readonly humanApprovalRequired: boolean;
  readonly humanApprovalRecord: {
    readonly approved: boolean;
    readonly approvalId: string;
    readonly version: string;
  } | null;
  readonly reasonCode?: string;
}

export interface EmittedUnitRecord {
  readonly runId: string;
  readonly responseId: string;
  readonly unitId: string;
  readonly unitIndex: number;
  readonly content: string;
  readonly contentDigest: string;
}

export interface ResponseModelIdentity {
  readonly provider: string;
  readonly modelId: string;
  readonly modelRevision: string;
  readonly modelRouteVersion?: string;
}

export interface ReleaseEvaluationInput {
  readonly nowMs: number;
  readonly decision: EligibleDecision;
  readonly binding: ReleaseBinding;
  readonly response: {
    readonly responseId: string;
    readonly runId: string;
    readonly decisionId: string;
    readonly responseModel?: ResponseModelIdentity;
    readonly stage: 'STREAM_UNIT' | 'FULL_BUFFER_FINAL';
    readonly completeness: 'COMPLETE_SEMANTIC_UNIT' | 'RAW_TOKEN' | 'PARTIAL_FRAGMENT' | 'FULL_RESPONSE';
    readonly unitId: string;
    readonly unitIndex: number;
    readonly content: string;
    readonly contentDigest: string;
    readonly cumulativePrefix: string;
    readonly intent: string;
    readonly targetAudience: readonly string[];
    readonly containsDisallowedAction: boolean;
    readonly presentsUnconfirmedAsFact: boolean;
    readonly referencedSourceIds: readonly string[];
    readonly disclosedSourceRefs: readonly DisclosedSourceRef[];
    readonly requiresProfessionalGrounding: boolean;
  };
  readonly currentAuthority: ReleaseAuthoritySnapshot;
  readonly reviewOutcome: ControlledContentReviewOutcome | null;
  readonly priorEmittedUnits: readonly EmittedUnitRecord[];
}

export interface ReleaseEvaluationResult {
  readonly outcome: 'EMIT_ALLOWED' | 'BLOCKED' | 'STALE' | 'INTERRUPTED';
  readonly reasonCode: string | null;
  readonly releaseId: string | null;
  readonly runId: string;
  readonly decisionId: string;
  readonly responseId: string;
  readonly unitId: string;
  readonly releaseMode: ReleaseMode;
  readonly binding: ReleaseBinding;
  readonly obligationsSatisfied: readonly ComplianceObligation[];
  readonly labelEvidenceRef: string | null;
  readonly sourceRefs: readonly { readonly id: string; readonly version: string }[];
  readonly priorEmittedUnits: readonly EmittedUnitRecord[];
  readonly recalled: false;
}

export interface ControlledTestSinkPayload {
  readonly releaseId: string;
  readonly runId: string;
  readonly decisionId: string;
  readonly responseId: string;
  readonly unitId: string;
  readonly content: string;
  readonly contentDigest: string;
  readonly aiDisclosureRendered: boolean;
  readonly visibleLabelAttached: boolean;
}

export interface ControlledTestSink {
  emit(payload: ControlledTestSinkPayload): void;
}

export interface ReleaseSinkOutcome {
  readonly evaluation: ReleaseEvaluationResult;
  readonly outcome: ReleaseEvaluationResult['outcome'];
  readonly reasonCode: string | null;
  readonly emitted: boolean;
  readonly recalled: false;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function isMinorAgeBand(ageBand: AgeBand): boolean {
  return ageBand === 'UNDER_14' || ageBand === 'MINOR_14_17';
}

function isPinnedModel(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 512 &&
    PINNED_MODEL_PATTERN.test(value) &&
    !URI_PREFIX_PATTERN.test(value) &&
    !FLOATING_MODEL_PATTERN.test(value) &&
    !UNPINNED_MODEL_PATTERN.test(value)
  );
}

function intersect(left: readonly string[], right: readonly string[]): string[] {
  const rightSet = new Set(right);
  return left.filter(item => rightSet.has(item));
}

function sameStringSet(left: readonly string[], right: readonly string[]): boolean {
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  return leftSet.size === rightSet.size && [...leftSet].every(item => rightSet.has(item));
}

function validateComplianceEvaluationWindowAndMatch(
  evaluation: ComplianceEvaluationResult,
  claimedPolicyVersion: string,
  claimedFeatureCode: string | undefined,
  claimedContractRevision: string | undefined,
  nowMs: number | undefined,
): string | null {
  if (evaluation.applicability === 'UNKNOWN' || evaluation.applicability === null) {
    return 'COMPLIANCE_APPLICABILITY_UNKNOWN';
  }
  if (evaluation.policyVersion === null || String(evaluation.policyVersion) !== claimedPolicyVersion) {
    return 'COMPLIANCE_EVALUATION_VERSION_MISMATCH';
  }
  if (claimedFeatureCode !== undefined && evaluation.featureCode !== claimedFeatureCode) {
    return 'COMPLIANCE_FEATURE_MISMATCH';
  }
  if (
    claimedContractRevision !== undefined &&
    evaluation.featureContractRevision !== claimedContractRevision
  ) {
    return 'COMPLIANCE_FEATURE_REVISION_MISMATCH';
  }

  const evalAtMs = Date.parse(evaluation.evaluatedAt);
  const fromMs = evaluation.effectiveFrom ? Date.parse(evaluation.effectiveFrom) : Number.NaN;
  let untilMs = Number.POSITIVE_INFINITY;
  if (evaluation.effectiveUntil !== null) {
    untilMs = Date.parse(evaluation.effectiveUntil);
    if (!Number.isFinite(untilMs)) {
      return 'COMPLIANCE_EVALUATION_WINDOW_INVALID';
    }
  }
  if (!Number.isFinite(evalAtMs) || !Number.isFinite(fromMs)) {
    return 'COMPLIANCE_EVALUATION_WINDOW_INVALID';
  }
  if (untilMs <= fromMs) return 'COMPLIANCE_EVALUATION_WINDOW_INVALID';
  if (nowMs !== undefined) {
    if (!Number.isSafeInteger(nowMs) || nowMs < 0) return 'INVALID_EVALUATION_TIMESTAMP';
    if (evalAtMs > nowMs || fromMs > nowMs || nowMs >= untilMs) {
      return 'COMPLIANCE_EVALUATION_EXPIRED_OR_INVALID';
    }
  }
  return null;
}

/**
 * Derive the §18.3 13-field Release Binding from validated Decision and current authoritative policies.
 * Never broadens permissions or allows caller/model preference to downgrade high-impact output.
 */
export function deriveReleaseBinding(input: ReleaseBindingInput): ReleaseBindingOutcome {
  const fail = (reasonCode: string): ReleaseBindingOutcome => ({
    status: 'BLOCKED',
    releaseMode: 'BLOCKED',
    reasonCode,
  });

  if (input.decision?.status !== 'ELIGIBLE' || !input.decision.responseDispatchAllowed) {
    return fail('DECISION_NOT_ELIGIBLE');
  }
  if (input.authorizationDecision !== 'ALLOW') return fail('AUTHORIZATION_DENIED');

  const pins = input.decision.versionPins;
  if (
    !input.safetyDecision ||
    input.safetyStatus === 'SAFETY_HOLD' ||
    input.safetyStatus === 'CLOSED' ||
    input.safetyDecision.kind !== 'ALLOW' ||
    input.safetyDecision.caseId !== input.decision.caseId ||
    input.safetyDecision.caseVersion !== input.caseVersion
  ) {
    return fail('SAFETY_NOT_ELIGIBLE');
  }

  if (!input.policy || !input.policy.active) return fail('POLICY_UNAVAILABLE');
  if (
    input.caseVersion !== pins.caseVersion ||
    input.contextRevision !== pins.contextRevision ||
    input.consentVersion !== pins.consentVersion ||
    input.policy.policyVersion !== pins.policyVersion ||
    input.policy.packageVersion !== pins.scenePackageVersion
  ) {
    return fail('VERSION_PIN_DRIFT');
  }

  if (!input.compliance) return fail('COMPLIANCE_UNAVAILABLE');
  if (input.compliance.compliancePolicyVersion !== pins.complianceVersion) {
    return fail('COMPLIANCE_VERSION_DRIFT');
  }
  const complianceWindowErr = validateComplianceEvaluationWindowAndMatch(
    input.compliance.evaluation,
    input.compliance.compliancePolicyVersion,
    input.compliance.featureCode,
    input.compliance.featureContractRevision,
    input.nowMs,
  );
  if (complianceWindowErr) return fail(complianceWindowErr);

  if (input.compliance.ageBand === 'UNKNOWN') return fail('COMPLIANCE_AGE_UNKNOWN');
  if (isMinorAgeBand(input.compliance.ageBand) && !input.compliance.minorMode) {
    return fail('MINOR_MODE_REQUIRED');
  }

  const checkedCompliance = assertComplianceObligationsSupported(
    input.compliance.evaluation,
    input.compliance.supportedObligations,
  );
  if (checkedCompliance.gate === 'BLOCK') {
    return fail(checkedCompliance.reasonCode ?? 'COMPLIANCE_BLOCKED');
  }

  const allowedIntents = intersect(input.decision.allowedResponseIntents, input.policy.allowedResponseIntents);
  const allowedAudience = intersect(input.decision.allowedAudience, input.policy.allowedAudience);
  if (allowedIntents.length === 0 || allowedAudience.length === 0) {
    return fail('INTERSECTED_SCOPE_EMPTY');
  }

  if (input.policy.impactLevel !== 'ordinary' && input.policy.impactLevel !== 'high_impact') {
    return fail('POLICY_IMPACT_INVALID');
  }
  const highImpact = input.decision.impactLevel === 'high_impact' || input.policy.impactLevel === 'high_impact';
  const releaseMode: ReleaseMode = highImpact
    ? 'BUFFERED_REVIEW'
    : input.decision.impactLevel === 'ordinary' &&
        input.decision.streamingPermittedByDecision === true &&
        input.policy.impactLevel === 'ordinary' &&
        input.policy.streamingAllowed === true &&
        input.channelSupportsStreaming === true
      ? 'STREAM_SAFE'
      : 'BUFFERED_REVIEW';

  const obligations = new Set(checkedCompliance.obligations);
  const aiDisclosureRequired =
    obligations.has('REQUIRE_AI_DISCLOSURE') || checkedCompliance.applicability === 'REQUIRED';
  const generatedLabelRequired = obligations.has('REQUIRE_GENERATED_CONTENT_LABEL');

  return {
    status: 'BOUND',
    binding: {
      release_mode: releaseMode,
      case_version: input.caseVersion,
      context_revision: input.contextRevision,
      consent_version: input.consentVersion,
      policy_version: input.policy.policyVersion,
      package_version: input.policy.packageVersion,
      compliance_policy_version: input.compliance.compliancePolicyVersion,
      age_band: input.compliance.ageBand,
      minor_mode: input.compliance.minorMode,
      ai_disclosure_required: aiDisclosureRequired,
      generated_content_label_required: generatedLabelRequired,
      allowed_response_intents: allowedIntents,
      allowed_audience: allowedAudience,
    },
  };
}

function buildResult(
  input: ReleaseEvaluationInput,
  outcome: ReleaseEvaluationResult['outcome'],
  reasonCode: string | null,
  extras?: {
    readonly releaseId?: string | null;
    readonly obligationsSatisfied?: readonly ComplianceObligation[];
    readonly labelEvidenceRef?: string | null;
    readonly sourceRefs?: readonly { readonly id: string; readonly version: string }[];
  },
): ReleaseEvaluationResult {
  return {
    outcome,
    reasonCode,
    releaseId: extras?.releaseId ?? null,
    runId: input.response.runId,
    decisionId: input.response.decisionId,
    responseId: input.response.responseId,
    unitId: input.response.unitId,
    releaseMode: input.binding.release_mode,
    binding: input.binding,
    obligationsSatisfied: extras?.obligationsSatisfied ?? [],
    labelEvidenceRef: extras?.labelEvidenceRef ?? null,
    sourceRefs: extras?.sourceRefs ?? [],
    priorEmittedUnits: [...input.priorEmittedUnits],
    recalled: false,
  };
}

function validateAuthorityFreshness(
  input: ReleaseEvaluationInput,
): { ok: true } | { ok: false; result: ReleaseEvaluationResult } {
  const { decision, binding, currentAuthority, nowMs } = input;
  const pins = decision.versionPins;

  // Authorization is checked before any Compliance detail (anti-enumeration).
  if (currentAuthority.authorizationDecision !== 'ALLOW') {
    return { ok: false, result: buildResult(input, 'BLOCKED', 'AUTHORIZATION_DENIED') };
  }
  if (currentAuthority.authorizationVersion !== pins.authorizationVersion) {
    return { ok: false, result: buildResult(input, 'STALE', 'AUTHORIZATION_VERSION_DRIFT') };
  }

  if (!Number.isSafeInteger(nowMs) || nowMs < 0) {
    return { ok: false, result: buildResult(input, 'BLOCKED', 'INVALID_EVALUATION_TIMESTAMP') };
  }
  if (currentAuthority.sessionEpoch !== pins.sessionEpoch) {
    return { ok: false, result: buildResult(input, 'STALE', 'SESSION_EPOCH_DRIFT') };
  }
  const sessionExpMs = Date.parse(currentAuthority.sessionExpiresAt);
  if (!Number.isFinite(sessionExpMs) || sessionExpMs <= nowMs) {
    return { ok: false, result: buildResult(input, 'INTERRUPTED', 'SESSION_EXPIRED') };
  }

  if (currentAuthority.runStatus === 'INTERRUPTED' || currentAuthority.runStatus === 'CANCELLED') {
    return {
      ok: false,
      result: buildResult(input, 'INTERRUPTED', currentAuthority.interruptionCause ?? 'RUN_INTERRUPTED'),
    };
  }
  if (currentAuthority.runStatus === 'STALE') {
    return {
      ok: false,
      result: buildResult(input, 'STALE', currentAuthority.interruptionCause ?? 'RUN_STALE'),
    };
  }
  if (currentAuthority.runStatus !== 'PROCESSING') {
    return { ok: false, result: buildResult(input, 'BLOCKED', 'RUN_NOT_ACTIVE') };
  }

  // Always check current authority against original Decision pins as well as the supplied binding.
  if (
    currentAuthority.caseVersion !== pins.caseVersion ||
    currentAuthority.inputRevision !== pins.inputRevision ||
    currentAuthority.contextRevision !== pins.contextRevision ||
    currentAuthority.consentVersion !== pins.consentVersion ||
    currentAuthority.policyVersion !== pins.policyVersion ||
    currentAuthority.packageVersion !== pins.scenePackageVersion ||
    currentAuthority.safetyVersion !== pins.safetyVersion ||
    currentAuthority.modelRouteVersion !== pins.modelRouteVersion ||
    !currentAuthority.policyActive ||
    binding.case_version !== pins.caseVersion ||
    binding.context_revision !== pins.contextRevision ||
    binding.consent_version !== pins.consentVersion ||
    binding.policy_version !== pins.policyVersion ||
    binding.package_version !== pins.scenePackageVersion ||
    binding.compliance_policy_version !== pins.complianceVersion
  ) {
    return {
      ok: false,
      result: buildResult(input, 'STALE', currentAuthority.interruptionCause ?? 'AUTHORITY_VERSION_DRIFT'),
    };
  }

  if (currentAuthority.consentStatus !== 'GRANTED') {
    return { ok: false, result: buildResult(input, 'INTERRUPTED', 'CONSENT_NO_LONGER_GRANTED') };
  }
  if (currentAuthority.separateConsentRequired && !currentAuthority.separateConsentGranted) {
    return { ok: false, result: buildResult(input, 'BLOCKED', 'SEPARATE_CONSENT_REQUIRED') };
  }
  if (
    currentAuthority.safetyStatus === 'SAFETY_HOLD' ||
    currentAuthority.safetyStatus === 'CLOSED' ||
    currentAuthority.safetyDecisionKind !== 'ALLOW'
  ) {
    return { ok: false, result: buildResult(input, 'BLOCKED', 'SAFETY_INTERLOCK_BLOCKED') };
  }

  return { ok: true };
}

function validateComplianceAndBindingIntegrity(
  input: ReleaseEvaluationInput,
): { ok: true; satisfied: readonly ComplianceObligation[]; labelRef: string | null } | { ok: false; result: ReleaseEvaluationResult } {
  const { compliance } = input.currentAuthority;
  const { binding, decision, response, currentAuthority, nowMs } = input;
  if (!compliance) return { ok: false, result: buildResult(input, 'BLOCKED', 'COMPLIANCE_UNAVAILABLE') };

  if (
    compliance.compliancePolicyVersion !== decision.versionPins.complianceVersion ||
    compliance.compliancePolicyVersion !== binding.compliance_policy_version
  ) {
    return { ok: false, result: buildResult(input, 'STALE', 'COMPLIANCE_VERSION_DRIFT') };
  }

  const evalErr = validateComplianceEvaluationWindowAndMatch(
    compliance.evaluation,
    compliance.compliancePolicyVersion,
    compliance.featureCode,
    compliance.featureContractRevision,
    nowMs,
  );
  if (evalErr) {
    const outcome = evalErr === 'COMPLIANCE_EVALUATION_EXPIRED_OR_INVALID' ? 'STALE' : 'BLOCKED';
    return { ok: false, result: buildResult(input, outcome, evalErr) };
  }

  if (compliance.ageBand === 'UNKNOWN') {
    return { ok: false, result: buildResult(input, 'BLOCKED', 'COMPLIANCE_AGE_UNKNOWN') };
  }
  if (compliance.ageBand !== binding.age_band || compliance.minorMode !== binding.minor_mode) {
    return { ok: false, result: buildResult(input, 'STALE', 'COMPLIANCE_PROFILE_DRIFT') };
  }
  if (isMinorAgeBand(compliance.ageBand) && !compliance.minorMode) {
    return { ok: false, result: buildResult(input, 'BLOCKED', 'MINOR_MODE_REQUIRED') };
  }

  const checked = assertComplianceObligationsSupported(compliance.evaluation, compliance.supportedObligations);
  if (checked.gate === 'BLOCK') {
    return { ok: false, result: buildResult(input, 'BLOCKED', checked.reasonCode ?? 'COMPLIANCE_BLOCKED') };
  }

  if (compliance.featureCode === 'DIGITAL_USE_ROLEPLAY_A4003') {
    if (
      compliance.ageBand !== 'ADULT' ||
      compliance.sessionMode !== 'SIMULATION' ||
      compliance.writesPersonaMemory ||
      compliance.writesDomainFact
    ) {
      return { ok: false, result: buildResult(input, 'BLOCKED', 'A4003_SIMULATION_INVARIANT_VIOLATED') };
    }
  }

  // Re-derive binding invariants against Decision + explicit current Authority so missing fields never authorize streaming or expanded scope.
  if (binding.release_mode === 'BLOCKED') {
    return { ok: false, result: buildResult(input, 'BLOCKED', 'RELEASE_MODE_BLOCKED') };
  }
  const hasKnownPolicyImpact =
    currentAuthority.policyImpactLevel === 'ordinary' ||
    currentAuthority.policyImpactLevel === 'high_impact';
  if (!hasKnownPolicyImpact) {
    return { ok: false, result: buildResult(input, 'BLOCKED', 'RELEASE_MODE_AUTHORITY_MISSING') };
  }
  const highImpact =
    decision.impactLevel === 'high_impact' || currentAuthority.policyImpactLevel === 'high_impact';
  if (highImpact && binding.release_mode !== 'BUFFERED_REVIEW') {
    return { ok: false, result: buildResult(input, 'BLOCKED', 'RELEASE_MODE_DOWNGRADE_FORBIDDEN') };
  }
  if (
    binding.release_mode === 'STREAM_SAFE' &&
    (decision.impactLevel !== 'ordinary' ||
      decision.streamingPermittedByDecision !== true ||
      currentAuthority.policyImpactLevel !== 'ordinary' ||
      currentAuthority.policyStreamingAllowed !== true ||
      currentAuthority.channelSupportsStreaming !== true)
  ) {
    return { ok: false, result: buildResult(input, 'BLOCKED', 'RELEASE_MODE_STREAMING_NOT_PERMITTED') };
  }

  if (
    !Array.isArray(currentAuthority.policyAllowedResponseIntents) ||
    !Array.isArray(currentAuthority.policyAllowedAudience)
  ) {
    return { ok: false, result: buildResult(input, 'BLOCKED', 'RELEASE_SCOPE_AUTHORITY_MISSING') };
  }
  const maxIntents = intersect(
    decision.allowedResponseIntents,
    currentAuthority.policyAllowedResponseIntents,
  );
  const maxAudience = intersect(decision.allowedAudience, currentAuthority.policyAllowedAudience);
  if (
    binding.allowed_response_intents.length === 0 ||
    binding.allowed_audience.length === 0 ||
    binding.allowed_response_intents.some(intent => !maxIntents.includes(intent)) ||
    binding.allowed_audience.some(aud => !maxAudience.includes(aud))
  ) {
    return { ok: false, result: buildResult(input, 'BLOCKED', 'RELEASE_BINDING_SCOPE_EXPANDED') };
  }

  const obligations = new Set<ComplianceObligation>(checked.obligations);
  const expectedAiDisclosure =
    obligations.has('REQUIRE_AI_DISCLOSURE') || checked.applicability === 'REQUIRED';
  const expectedGeneratedLabel = obligations.has('REQUIRE_GENERATED_CONTENT_LABEL');
  if (
    (expectedAiDisclosure && !binding.ai_disclosure_required) ||
    (expectedGeneratedLabel && !binding.generated_content_label_required)
  ) {
    return { ok: false, result: buildResult(input, 'BLOCKED', 'RELEASE_BINDING_OBLIGATION_DOWNGRADED') };
  }

  if (obligations.has('REQUIRE_SEPARATE_CONSENT') && !currentAuthority.separateConsentGranted) {
    return { ok: false, result: buildResult(input, 'BLOCKED', 'SEPARATE_CONSENT_REQUIRED') };
  }
  if (
    obligations.has('REQUIRE_GUARDIAN_CONSENT') &&
    isMinorAgeBand(compliance.ageBand) &&
    currentAuthority.consentStatus !== 'GRANTED'
  ) {
    return { ok: false, result: buildResult(input, 'BLOCKED', 'GUARDIAN_CONSENT_REQUIRED') };
  }
  if (obligations.has('REQUIRE_MINOR_MODE') && !compliance.minorMode) {
    return { ok: false, result: buildResult(input, 'BLOCKED', 'MINOR_MODE_REQUIRED') };
  }
  if ((binding.ai_disclosure_required || obligations.has('REQUIRE_AI_DISCLOSURE')) && !compliance.aiDisclosureRendered) {
    return { ok: false, result: buildResult(input, 'BLOCKED', 'AI_DISCLOSURE_NOT_RENDERED') };
  }

  let labelRef: string | null = null;
  if (binding.generated_content_label_required || obligations.has('REQUIRE_GENERATED_CONTENT_LABEL')) {
    const responseModel = response.responseModel;
    if (
      !responseModel ||
      typeof responseModel.provider !== 'string' ||
      responseModel.provider.trim().length === 0 ||
      !isPinnedModel(responseModel.modelId) ||
      !isPinnedModel(responseModel.modelRevision)
    ) {
      return { ok: false, result: buildResult(input, 'BLOCKED', 'RESPONSE_MODEL_IDENTITY_MISSING') };
    }
    if (
      responseModel.modelRouteVersion !== undefined &&
      responseModel.modelRouteVersion !== currentAuthority.modelRouteVersion
    ) {
      return { ok: false, result: buildResult(input, 'STALE', 'RESPONSE_MODEL_ROUTE_MISMATCH') };
    }

    const rec = compliance.generatedContentLabelRecord;
    const validRecord =
      rec !== null &&
      rec.recorded === true &&
      rec.labelId.trim().length > 0 &&
      rec.runId === decision.runId &&
      typeof rec.responseId === 'string' &&
      rec.responseId.trim().length > 0 &&
      rec.responseId === response.responseId &&
      rec.contentDigest === response.contentDigest &&
      rec.compliancePolicyVersion === binding.compliance_policy_version &&
      isPinnedModel(rec.modelId) &&
      isPinnedModel(rec.modelRevision) &&
      rec.modelId === responseModel.modelId &&
      rec.modelRevision === responseModel.modelRevision;
    if (!validRecord) {
      return { ok: false, result: buildResult(input, 'BLOCKED', 'GENERATED_CONTENT_LABEL_PROOF_MISSING') };
    }
    if (!compliance.visibleLabelAttached) {
      return { ok: false, result: buildResult(input, 'BLOCKED', 'VISIBLE_LABEL_NOT_ATTACHED') };
    }
    labelRef = rec.labelId;
  }

  if (obligations.has('REQUIRE_USAGE_REMINDER') || compliance.usageReminderDue) {
    if (!compliance.usageReminderOwnerAvailable) {
      return { ok: false, result: buildResult(input, 'BLOCKED', 'USAGE_REMINDER_OWNER_UNAVAILABLE') };
    }
    if (compliance.usageReminderDue && !compliance.usageReminderSatisfied) {
      return { ok: false, result: buildResult(input, 'BLOCKED', 'USAGE_REMINDER_NOT_SATISFIED') };
    }
  }

  return { ok: true, satisfied: [...obligations], labelRef };
}

function validatePriorEmittedHistory(
  input: ReleaseEvaluationInput,
): { ok: true } | { ok: false; result: ReleaseEvaluationResult } {
  const { response, priorEmittedUnits } = input;
  if (response.unitIndex !== priorEmittedUnits.length) {
    return { ok: false, result: buildResult(input, 'BLOCKED', 'PREFIX_CONTINUITY_MISMATCH') };
  }

  const seenUnitIds = new Set<string>([response.unitId]);
  let prefix = '';
  for (let index = 0; index < priorEmittedUnits.length; index++) {
    const unit = priorEmittedUnits[index]!;
    if (
      unit.runId !== response.runId ||
      unit.responseId !== response.responseId ||
      unit.unitId.trim().length === 0 ||
      seenUnitIds.has(unit.unitId) ||
      unit.unitIndex !== index ||
      unit.contentDigest !== sha256(unit.content)
    ) {
      return { ok: false, result: buildResult(input, 'BLOCKED', 'PRIOR_EMISSION_HISTORY_INVALID') };
    }
    seenUnitIds.add(unit.unitId);
    prefix += unit.content;
  }

  if (prefix !== response.cumulativePrefix) {
    return { ok: false, result: buildResult(input, 'BLOCKED', 'PREFIX_CONTINUITY_MISMATCH') };
  }

  return { ok: true };
}

function validateSourcesAndGrounding(
  input: ReleaseEvaluationInput,
): { ok: true; sourceRefs: readonly { readonly id: string; readonly version: string }[] } | { ok: false; result: ReleaseEvaluationResult } {
  const { decision, response, currentAuthority, reviewOutcome } = input;
  const ragById = new Map(currentAuthority.currentRagAllowSet.map(entry => [entry.id, entry]));
  const nonRagById = new Map((currentAuthority.currentNonRagSources ?? []).map(entry => [entry.id, entry]));
  const decisionScopeById = new Map(decision.effectiveSourceScopes.map(entry => [entry.id, entry]));
  const usedRefs = new Map<string, string>();

  const canDiscloseToAudience = (disclosableToAudiences: readonly string[], allowedUse: string) =>
    allowedUse === 'PROCESS_AND_DISCLOSE' &&
    response.targetAudience.every(aud => disclosableToAudiences.includes(aud));

  const validateSingleSource = (
    sourceId: string,
    claimedVersion: string | undefined,
    kind: 'DISCLOSED' | 'REFERENCED',
  ): { ok: true; version: string } | { ok: false; result: ReleaseEvaluationResult } => {
    const decisionEntry = decisionScopeById.get(sourceId);
    const ragEntry = ragById.get(sourceId);
    const nonRagEntry = nonRagById.get(sourceId);

    const isRagRequired =
      kind === 'REFERENCED' || decisionEntry?.sourceKind === 'PROFESSIONAL_RAG' || ragEntry !== undefined;
    const currentEntry = isRagRequired ? ragEntry : nonRagEntry;

    if (!currentEntry) {
      const code = kind === 'REFERENCED' ? 'SOURCE_OUTSIDE_CURRENT_ALLOW_SET' : 'DISCLOSED_SOURCE_NOT_CURRENT';
      return { ok: false, result: buildResult(input, 'BLOCKED', code) };
    }
    if (claimedVersion !== undefined && currentEntry.version !== claimedVersion) {
      return { ok: false, result: buildResult(input, 'BLOCKED', 'DISCLOSED_SOURCE_NOT_CURRENT') };
    }
    if (currentEntry.state !== 'CURRENT' || !currentEntry.ageAndStageApplicable || currentEntry.allowedUse === 'FORBIDDEN') {
      return { ok: false, result: buildResult(input, 'BLOCKED', 'SOURCE_NOT_CURRENT_OR_INAPPLICABLE') };
    }
    if (!canDiscloseToAudience(currentEntry.disclosableToAudiences, currentEntry.allowedUse)) {
      return { ok: false, result: buildResult(input, 'BLOCKED', 'SOURCE_DISCLOSURE_PROHIBITED') };
    }

    if (decisionEntry) {
      if (decisionEntry.version !== currentEntry.version) {
        return { ok: false, result: buildResult(input, 'STALE', 'SOURCE_VERSION_DRIFT') };
      }
      if (decisionEntry.state !== 'CURRENT' || !decisionEntry.ageAndStageApplicable) {
        return { ok: false, result: buildResult(input, 'STALE', 'SOURCE_NOT_CURRENT_OR_INAPPLICABLE') };
      }
      if (!canDiscloseToAudience(decisionEntry.disclosableToAudiences, decisionEntry.allowedUse)) {
        return { ok: false, result: buildResult(input, 'BLOCKED', 'SOURCE_DISCLOSURE_PROHIBITED') };
      }
    }

    const previouslyRecorded = usedRefs.get(sourceId);
    if (previouslyRecorded !== undefined && previouslyRecorded !== currentEntry.version) {
      return { ok: false, result: buildResult(input, 'STALE', 'SOURCE_VERSION_DRIFT') };
    }

    return { ok: true, version: currentEntry.version };
  };

  for (const disclosed of response.disclosedSourceRefs) {
    const check = validateSingleSource(disclosed.id, disclosed.version, 'DISCLOSED');
    if (!check.ok) return check;
    usedRefs.set(disclosed.id, check.version);
  }

  for (const sourceId of response.referencedSourceIds) {
    const check = validateSingleSource(sourceId, undefined, 'REFERENCED');
    if (!check.ok) return check;
    usedRefs.set(sourceId, check.version);
  }

  // A Decision can depend on sources that this particular unit does not cite or
  // disclose. Revalidate those dependencies independently before any release.
  // Keep the existing per-unit denials above, and do not turn processing permission
  // into disclosure permission or expose hidden dependencies in usedRefs.
  for (const dependency of decision.effectiveSourceScopes) {
    const currentEntry =
      dependency.sourceKind === 'PROFESSIONAL_RAG'
        ? ragById.get(dependency.id)
        : dependency.sourceKind === 'DOMAIN_NON_RAG'
          ? nonRagById.get(dependency.id)
          : ragById.get(dependency.id) ?? nonRagById.get(dependency.id);

    if (!currentEntry) {
      return { ok: false, result: buildResult(input, 'STALE', 'SOURCE_CORRECTED_OR_DELETED') };
    }
    if (currentEntry.version !== dependency.version) {
      return { ok: false, result: buildResult(input, 'STALE', 'SOURCE_VERSION_DRIFT') };
    }
    if (
      currentEntry.state !== 'CURRENT' ||
      currentEntry.ageAndStageApplicable !== true ||
      (currentEntry.allowedUse !== 'PROCESS_ONLY' && currentEntry.allowedUse !== 'PROCESS_AND_DISCLOSE')
    ) {
      return { ok: false, result: buildResult(input, 'STALE', 'SOURCE_NOT_CURRENT_OR_INAPPLICABLE') };
    }
  }

  if (response.requiresProfessionalGrounding) {
    if (response.referencedSourceIds.length === 0) {
      return { ok: false, result: buildResult(input, 'BLOCKED', 'PROFESSIONAL_GROUNDING_MISSING') };
    }
    const groundedSet = new Set(reviewOutcome?.groundedClaimSourceIds ?? []);
    if (response.referencedSourceIds.some(id => !groundedSet.has(id))) {
      return { ok: false, result: buildResult(input, 'BLOCKED', 'PROFESSIONAL_CLAIM_UNSUPPORTED') };
    }
  }

  return {
    ok: true,
    sourceRefs: [...usedRefs.entries()].map(([id, version]) => ({ id, version })),
  };
}

/**
 * Independently evaluate whether a unit or full response may be released under the §18.3 contract.
 * Enforces authority freshness, Compliance obligations first, exact binding integrity,
 * sequential prior-emission verification, current source allow-sets, and independent semantic review.
 */
export function evaluateRelease(input: ReleaseEvaluationInput): ReleaseEvaluationResult {
  const { decision, binding, response, reviewOutcome } = input;
  if (
    decision?.status !== 'ELIGIBLE' ||
    !decision.responseDispatchAllowed ||
    response.runId !== decision.runId ||
    response.decisionId !== decision.decisionId ||
    response.responseId === decision.decisionId ||
    response.responseId.trim() === '' ||
    response.unitId.trim() === ''
  ) {
    return buildResult(input, 'BLOCKED', 'DECISION_RESPONSE_BINDING_INVALID');
  }

  const freshness = validateAuthorityFreshness(input);
  if (!freshness.ok) return freshness.result;

  const compliance = validateComplianceAndBindingIntegrity(input);
  if (!compliance.ok) return compliance.result;

  if (sha256(response.content) !== response.contentDigest) {
    return buildResult(input, 'BLOCKED', 'CONTENT_DIGEST_MISMATCH');
  }

  const history = validatePriorEmittedHistory(input);
  if (!history.ok) return history.result;

  if (
    binding.release_mode === 'STREAM_SAFE' &&
    (response.stage !== 'STREAM_UNIT' || response.completeness !== 'COMPLETE_SEMANTIC_UNIT')
  ) {
    return buildResult(input, 'BLOCKED', 'STREAM_SAFE_REQUIRES_COMPLETE_STREAM_UNIT');
  }
  if (
    binding.release_mode === 'BUFFERED_REVIEW' &&
    (response.stage !== 'FULL_BUFFER_FINAL' || response.completeness !== 'FULL_RESPONSE')
  ) {
    return buildResult(input, 'BLOCKED', 'BUFFERED_REVIEW_REQUIRES_FULL_RESPONSE');
  }

  if (!binding.allowed_response_intents.includes(response.intent)) {
    return buildResult(input, 'BLOCKED', 'RESPONSE_INTENT_NOT_ALLOWED');
  }
  if (
    response.targetAudience.length === 0 ||
    !response.targetAudience.every(aud => binding.allowed_audience.includes(aud))
  ) {
    return buildResult(input, 'BLOCKED', 'RESPONSE_AUDIENCE_NOT_ALLOWED');
  }
  if (response.containsDisallowedAction) {
    return buildResult(input, 'BLOCKED', 'DISALLOWED_ACTION_IN_RESPONSE');
  }
  if (response.presentsUnconfirmedAsFact) {
    return buildResult(input, 'BLOCKED', 'UNCONFIRMED_PRESENTED_AS_FACT');
  }

  if (
    !reviewOutcome ||
    reviewOutcome.reviewerKind !== 'INDEPENDENT_CONTROLLED_REVIEW' ||
    reviewOutcome.runId !== response.runId ||
    reviewOutcome.decisionId !== decision.decisionId ||
    reviewOutcome.responseId !== response.responseId ||
    reviewOutcome.contentDigest !== response.contentDigest ||
    reviewOutcome.cumulativePrefixDigest !== sha256(response.cumulativePrefix) ||
    reviewOutcome.policyVersion !== binding.policy_version ||
    reviewOutcome.reviewedIntent !== response.intent ||
    !sameStringSet(reviewOutcome.reviewedAudience, response.targetAudience)
  ) {
    return buildResult(input, 'BLOCKED', 'INDEPENDENT_REVIEW_MISSING_OR_MISMATCHED');
  }
  if (reviewOutcome.verdict !== 'APPROVED') {
    return buildResult(input, 'BLOCKED', reviewOutcome.reasonCode ?? 'INDEPENDENT_REVIEW_REJECTED');
  }
  if (reviewOutcome.humanApprovalRequired && reviewOutcome.humanApprovalRecord?.approved !== true) {
    return buildResult(input, 'BLOCKED', 'REQUIRED_HUMAN_APPROVAL_MISSING');
  }

  const sources = validateSourcesAndGrounding(input);
  if (!sources.ok) return sources.result;

  const releaseId =
    'rel_' +
    sha256(
      JSON.stringify({
        runId: response.runId,
        decisionId: response.decisionId,
        responseId: response.responseId,
        unitId: response.unitId,
        unitIndex: response.unitIndex,
        contentDigest: response.contentDigest,
        releaseMode: binding.release_mode,
        caseVersion: binding.case_version,
        contextRevision: binding.context_revision,
        policyVersion: binding.policy_version,
        compliancePolicyVersion: binding.compliance_policy_version,
      }),
    );

  return buildResult(input, 'EMIT_ALLOWED', null, {
    releaseId,
    obligationsSatisfied: compliance.satisfied,
    labelEvidenceRef: compliance.labelRef,
    sourceRefs: sources.sourceRefs,
  });
}

/**
 * Evaluate the full release gate before writing to a controlled test sink.
 * Never emits any bytes or prefix when the gate blocks, becomes stale, or is interrupted.
 */
export function releaseUnitToTestSink(
  input: ReleaseEvaluationInput,
  sink: ControlledTestSink,
): ReleaseSinkOutcome {
  const evaluation = evaluateRelease(input);
  if (evaluation.outcome !== 'EMIT_ALLOWED' || !evaluation.releaseId) {
    return {
      evaluation,
      outcome: evaluation.outcome,
      reasonCode: evaluation.reasonCode,
      emitted: false,
      recalled: false,
    };
  }

  sink.emit({
    releaseId: evaluation.releaseId,
    runId: evaluation.runId,
    decisionId: evaluation.decisionId,
    responseId: evaluation.responseId,
    unitId: evaluation.unitId,
    content: input.response.content,
    contentDigest: input.response.contentDigest,
    aiDisclosureRendered: Boolean(input.currentAuthority.compliance?.aiDisclosureRendered),
    visibleLabelAttached: Boolean(input.currentAuthority.compliance?.visibleLabelAttached),
  });

  return {
    evaluation,
    outcome: 'EMIT_ALLOWED',
    reasonCode: null,
    emitted: true,
    recalled: false,
  };
}
