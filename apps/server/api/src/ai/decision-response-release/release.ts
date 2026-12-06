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

export interface RagAllowSetEntry {
  readonly id: string;
  readonly version: string;
  readonly state: 'CURRENT' | 'RETIRED' | 'SUSPENDED' | 'STALE';
  readonly ageAndStageApplicable: boolean;
  readonly allowedUse: 'PROCESS_AND_DISCLOSE' | 'PROCESS_ONLY' | 'FORBIDDEN';
  readonly disclosableToAudiences: readonly string[];
}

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
  readonly modelRouteVersion: string;
  readonly compliance: ReleaseComplianceAuthority | null;
  readonly currentRagAllowSet: readonly RagAllowSetEntry[];
}

export interface ControlledContentReviewOutcome {
  readonly reviewerKind: 'INDEPENDENT_CONTROLLED_REVIEW' | 'SELF_DECLARED_METADATA';
  readonly verdict: 'APPROVED' | 'REJECTED' | 'AMBIGUOUS';
  readonly runId: string;
  readonly responseId: string;
  readonly contentDigest: string;
  readonly cumulativePrefixDigest: string;
  readonly policyVersion: string;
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
  readonly unitId: string;
  readonly unitIndex: number;
  readonly content: string;
  readonly contentDigest: string;
}

export interface ReleaseEvaluationInput {
  readonly nowMs: number;
  readonly decision: EligibleDecision;
  readonly binding: ReleaseBinding;
  readonly response: {
    readonly responseId: string;
    readonly runId: string;
    readonly decisionId: string;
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

function intersect(left: readonly string[], right: readonly string[]): string[] {
  const rightSet = new Set(right);
  return left.filter(item => rightSet.has(item));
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

  const highImpact = input.decision.impactLevel === 'high_impact' || input.policy.impactLevel === 'high_impact';
  const releaseMode: ReleaseMode = highImpact
    ? 'BUFFERED_REVIEW'
    : input.decision.streamingPermittedByDecision &&
        input.policy.streamingAllowed &&
        input.channelSupportsStreaming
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

  if (
    currentAuthority.caseVersion !== binding.case_version ||
    currentAuthority.inputRevision !== pins.inputRevision ||
    currentAuthority.contextRevision !== binding.context_revision ||
    currentAuthority.consentVersion !== binding.consent_version ||
    currentAuthority.policyVersion !== binding.policy_version ||
    currentAuthority.packageVersion !== binding.package_version ||
    currentAuthority.safetyVersion !== pins.safetyVersion ||
    currentAuthority.modelRouteVersion !== pins.modelRouteVersion ||
    !currentAuthority.policyActive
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

function validateComplianceObligations(
  input: ReleaseEvaluationInput,
): { ok: true; satisfied: readonly ComplianceObligation[]; labelRef: string | null } | { ok: false; result: ReleaseEvaluationResult } {
  const { compliance } = input.currentAuthority;
  const { binding, decision, response } = input;
  if (!compliance) return { ok: false, result: buildResult(input, 'BLOCKED', 'COMPLIANCE_UNAVAILABLE') };

  if (compliance.compliancePolicyVersion !== binding.compliance_policy_version) {
    return { ok: false, result: buildResult(input, 'STALE', 'COMPLIANCE_VERSION_DRIFT') };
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

  const obligations = new Set<ComplianceObligation>(checked.obligations);
  if ((binding.ai_disclosure_required || obligations.has('REQUIRE_AI_DISCLOSURE')) && !compliance.aiDisclosureRendered) {
    return { ok: false, result: buildResult(input, 'BLOCKED', 'AI_DISCLOSURE_NOT_RENDERED') };
  }

  let labelRef: string | null = null;
  if (binding.generated_content_label_required || obligations.has('REQUIRE_GENERATED_CONTENT_LABEL')) {
    const rec = compliance.generatedContentLabelRecord;
    const validRecord =
      rec !== null &&
      rec.recorded === true &&
      rec.labelId.trim().length > 0 &&
      rec.runId === decision.runId &&
      rec.contentDigest === response.contentDigest &&
      rec.modelId === decision.versionPins.modelId &&
      rec.modelRevision === decision.versionPins.modelRevision &&
      rec.compliancePolicyVersion === binding.compliance_policy_version;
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

function validateSourcesAndGrounding(
  input: ReleaseEvaluationInput,
): { ok: true; sourceRefs: readonly { readonly id: string; readonly version: string }[] } | { ok: false; result: ReleaseEvaluationResult } {
  const { decision, response, currentAuthority, reviewOutcome } = input;
  const ragById = new Map(currentAuthority.currentRagAllowSet.map(entry => [entry.id, entry]));
  const decisionScopeById = new Map(decision.effectiveSourceScopes.map(entry => [entry.id, entry]));
  const usedRefs = new Map<string, string>();

  const checkAudienceDisclosure = (id: string, disclosableToAudiences: readonly string[], allowedUse: string) => {
    if (allowedUse !== 'PROCESS_AND_DISCLOSE') return false;
    return response.targetAudience.every(aud => disclosableToAudiences.includes(aud));
  };

  for (const disclosed of response.disclosedSourceRefs) {
    const ragEntry = ragById.get(disclosed.id);
    const decisionEntry = decisionScopeById.get(disclosed.id);
    const effective = ragEntry ?? decisionEntry;
    if (!effective || effective.version !== disclosed.version) {
      return { ok: false, result: buildResult(input, 'BLOCKED', 'DISCLOSED_SOURCE_NOT_CURRENT') };
    }
    if (effective.state !== 'CURRENT' || !effective.ageAndStageApplicable) {
      return { ok: false, result: buildResult(input, 'BLOCKED', 'SOURCE_NOT_CURRENT_OR_INAPPLICABLE') };
    }
    if (!checkAudienceDisclosure(disclosed.id, effective.disclosableToAudiences, effective.allowedUse)) {
      return { ok: false, result: buildResult(input, 'BLOCKED', 'SOURCE_DISCLOSURE_PROHIBITED') };
    }
    if (decisionEntry && !checkAudienceDisclosure(disclosed.id, decisionEntry.disclosableToAudiences, decisionEntry.allowedUse)) {
      return { ok: false, result: buildResult(input, 'BLOCKED', 'SOURCE_DISCLOSURE_PROHIBITED') };
    }
    usedRefs.set(disclosed.id, effective.version);
  }

  for (const sourceId of response.referencedSourceIds) {
    const ragEntry = ragById.get(sourceId);
    const decisionEntry = decisionScopeById.get(sourceId);
    if (!ragEntry) {
      return { ok: false, result: buildResult(input, 'BLOCKED', 'SOURCE_OUTSIDE_CURRENT_ALLOW_SET') };
    }
    if (ragEntry.state !== 'CURRENT' || !ragEntry.ageAndStageApplicable || ragEntry.allowedUse === 'FORBIDDEN') {
      return { ok: false, result: buildResult(input, 'BLOCKED', 'SOURCE_NOT_CURRENT_OR_INAPPLICABLE') };
    }
    if (!checkAudienceDisclosure(sourceId, ragEntry.disclosableToAudiences, ragEntry.allowedUse)) {
      return { ok: false, result: buildResult(input, 'BLOCKED', 'SOURCE_DISCLOSURE_PROHIBITED') };
    }
    if (decisionEntry) {
      if (decisionEntry.version !== ragEntry.version) {
        return { ok: false, result: buildResult(input, 'STALE', 'SOURCE_VERSION_DRIFT') };
      }
      if (!checkAudienceDisclosure(sourceId, decisionEntry.disclosableToAudiences, decisionEntry.allowedUse)) {
        return { ok: false, result: buildResult(input, 'BLOCKED', 'SOURCE_DISCLOSURE_PROHIBITED') };
      }
    }
    usedRefs.set(sourceId, ragEntry.version);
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
 * Enforces Compliance obligations first, exact Decision/Response/prefix binding, currentness, and semantic review.
 */
export function evaluateRelease(input: ReleaseEvaluationInput): ReleaseEvaluationResult {
  const freshness = validateAuthorityFreshness(input);
  if (!freshness.ok) return freshness.result;

  const compliance = validateComplianceObligations(input);
  if (!compliance.ok) return compliance.result;

  const { decision, binding, response, reviewOutcome, priorEmittedUnits } = input;
  if (binding.release_mode === 'BLOCKED') {
    return buildResult(input, 'BLOCKED', 'RELEASE_MODE_BLOCKED');
  }
  if (
    decision.status !== 'ELIGIBLE' ||
    response.runId !== decision.runId ||
    response.decisionId !== decision.decisionId ||
    response.responseId === decision.decisionId ||
    response.responseId.trim() === ''
  ) {
    return buildResult(input, 'BLOCKED', 'DECISION_RESPONSE_BINDING_INVALID');
  }

  if (sha256(response.content) !== response.contentDigest) {
    return buildResult(input, 'BLOCKED', 'CONTENT_DIGEST_MISMATCH');
  }
  const reconstructedPrefix = priorEmittedUnits.map(unit => unit.content).join('');
  if (
    response.unitIndex !== priorEmittedUnits.length ||
    reconstructedPrefix !== response.cumulativePrefix
  ) {
    return buildResult(input, 'BLOCKED', 'PREFIX_CONTINUITY_MISMATCH');
  }

  if (binding.release_mode === 'STREAM_SAFE' && response.completeness !== 'COMPLETE_SEMANTIC_UNIT') {
    return buildResult(input, 'BLOCKED', 'RAW_OR_PARTIAL_UNIT_FORBIDDEN');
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
    reviewOutcome.responseId !== response.responseId ||
    reviewOutcome.contentDigest !== response.contentDigest ||
    reviewOutcome.cumulativePrefixDigest !== sha256(response.cumulativePrefix) ||
    reviewOutcome.policyVersion !== binding.policy_version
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
