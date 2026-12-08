import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  createServerFeatureDescriptor,
  evaluateCompliance,
  type ComplianceEvaluationResult,
  type ComplianceFeaturePolicyRecord,
  type ComplianceObligation,
  type CompliancePersonSnapshot,
} from '@xiaoshuyin/compliance';
import { runSafetyPrecheck } from '@xiaoshuyin/domain';
import { bindTaskRequest, type AiTaskRequest, type AiTaskResult } from '../../apps/server/api/src/ai/task-runtime/contracts.js';
import { assessAttemptBudget } from '../../apps/server/api/src/ai/task-runtime/budget.js';
import { validateTaskCandidate } from '../../apps/server/api/src/ai/task-runtime/candidate.js';
import {
  evaluateDecisionAdmissibility,
  validateCandidateJsonSchema,
  type DecisionAdmissibilityInput,
  type EligibleDecision,
} from '../../apps/server/api/src/ai/decision-response-release/decision.js';
import {
  deriveReleaseBinding,
  evaluateRelease,
  releaseUnitToTestSink,
  type ReleaseEvaluationInput,
} from '../../apps/server/api/src/ai/decision-response-release/release.js';

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

const NOW_ISO = '2026-12-06T09:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);
const SESSION_EXPIRES_AT = '2026-12-06T10:00:00.000Z';

const ACTOR_ACCOUNT_ID = randomUUID();
const ACTOR_PERSON_ID = randomUUID();
const GUARDIAN_PERSON_ID = randomUUID();
const CHILD_PERSON_ID = randomUUID();
const FAMILY_ID = randomUUID();
const CASE_ID = randomUUID();
const MESSAGE_ID = randomUUID();
const RUN_ID = randomUUID();
const SOURCE_ID = randomUUID();
const CONSENT_RECORD_ID = randomUUID();
const NOTICE_HASH = sha256('notice-v1');

const SOURCE_REF = { id: SOURCE_ID, version: 'source-v1' } as const;

function makeBaseRequest(overrides: Partial<AiTaskRequest> = {}): AiTaskRequest {
  return {
    runId: RUN_ID,
    messageId: MESSAGE_ID,
    actorAccountId: ACTOR_ACCOUNT_ID,
    actorPersonId: ACTOR_PERSON_ID,
    familyId: FAMILY_ID,
    caseId: CASE_ID,
    purpose: 'FAMILY_MANAGEMENT',
    taskName: 'explain_formulation',
    taskRole: 'consultation_normal',
    taskOwnerVersion: 'task-owner-v1',
    sessionEpoch: 1,
    sessionExpiresAt: SESSION_EXPIRES_AT,
    caseVersion: 3,
    inputRevision: 2,
    contextRevision: 'context-v2',
    authorizationVersion: 'authz-v1',
    policyVersion: 'policy-v1',
    scenePackageVersion: 'scene-pkg-v1',
    promptVersion: 'prompt-v1',
    modelRouteVersion: 'route-v1',
    consentVersion: 'consent-v1',
    safetyVersion: 'safety-v1',
    complianceVersion: '1',
    provider: 'controlled-provider',
    modelId: 'controlled-model',
    modelRevision: 'model-r1',
    sources: [SOURCE_REF],
    ...overrides,
  };
}

const VOCABULARY = {
  actions: ['continue_assessment', 'ask_clarification', 'activate_plan'],
  riskLevels: ['normal', 'elevated'],
  signals: ['sleep_impact'],
  evidence: ['sleep_schedule', 'conflicting_duration'],
  responseModes: ['ask_one_question', 'explain_approved_knowledge', 'formal_plan_draft'],
} as const;

function makeCandidate(overrides: {
  candidate_action?: string;
  risk?: { level: string; signals: string[] };
  missing_evidence?: string[];
  proposed_assertions?: unknown[];
  response_policy?: { mode: string; streaming_allowed: boolean };
} = {}) {
  return {
    candidate_action: overrides.candidate_action ?? 'continue_assessment',
    risk: overrides.risk ?? { level: 'normal', signals: [] },
    missing_evidence: overrides.missing_evidence ?? [],
    proposed_assertions: overrides.proposed_assertions ?? [],
    response_policy: overrides.response_policy ?? {
      mode: 'explain_approved_knowledge',
      streaming_allowed: true,
    },
  };
}

function makeExecutionResult(
  candidateOverride: Parameters<typeof makeCandidate>[0] = {},
  resultOverrides: Partial<AiTaskResult<unknown>> = {},
): AiTaskResult<unknown> {
  return {
    runId: RUN_ID,
    candidate: makeCandidate(candidateOverride),
    provider: 'controlled-provider',
    modelId: 'controlled-model',
    modelRevision: 'model-r1',
    sourceRefs: [SOURCE_REF],
    startedAt: '2026-12-06T08:59:50.000Z',
    completedAt: '2026-12-06T08:59:55.000Z',
    ...resultOverrides,
  };
}

const ORDINARY_DESCRIPTOR = createServerFeatureDescriptor({
  featureCode: 'FAMILY_CONSULTATION_EXPLAIN',
  featureContractRevision: 'v1',
  capabilityLabel: 'Controlled consultation explanation',
});

const A4003_DESCRIPTOR = createServerFeatureDescriptor({
  featureCode: 'DIGITAL_USE_ROLEPLAY_A4003',
  featureContractRevision: 'v1',
  capabilityLabel: 'A4003 simulation roleplay',
});

function makeAdultSnapshot(personId = ACTOR_PERSON_ID): CompliancePersonSnapshot {
  return {
    personId,
    ageBand: 'ADULT',
    minorMode: false,
    guardianPersonId: null,
    guardianConsentRecordId: null,
    guardianConsentVersion: null,
    guardianConsent: null,
    verifiedSource: 'SELF_STATEMENT',
  };
}

function makePolicyRecord(overrides: Partial<ComplianceFeaturePolicyRecord> = {}): ComplianceFeaturePolicyRecord {
  return {
    policyId: randomUUID(),
    featureCode: 'FAMILY_CONSULTATION_EXPLAIN',
    featureContractRevision: 'v1',
    policyVersion: 1,
    anthropomorphicApplicability: 'NOT_APPLICABLE',
    minorAccessRule: 'BASELINE',
    aiDisclosureRule: 'REQUIRED',
    generatedContentLabelRule: 'REQUIRED',
    usageReminderRule: 'BASELINE',
    effectiveFrom: '2026-12-01T00:00:00.000Z',
    effectiveUntil: null,
    ...overrides,
  };
}

function makeComplianceEvaluation(
  policyOverrides: Partial<ComplianceFeaturePolicyRecord> = {},
  snapshotOverrides: Partial<{
    descriptor: typeof ORDINARY_DESCRIPTOR;
    actor: CompliancePersonSnapshot | null;
    personProcessingRequired: boolean;
    person: CompliancePersonSnapshot | null;
  }> = {},
): ComplianceEvaluationResult {
  const descriptor = snapshotOverrides.descriptor ?? ORDINARY_DESCRIPTOR;
  return evaluateCompliance({
    descriptor,
    feature: descriptor,
    evaluatedAt: NOW_ISO,
    actor: snapshotOverrides.actor === undefined ? makeAdultSnapshot() : snapshotOverrides.actor,
    candidatePolicies: [
      makePolicyRecord({
        featureCode: descriptor.featureCode,
        featureContractRevision: descriptor.featureContractRevision,
        ...policyOverrides,
      }),
    ],
    personProcessingRequired: snapshotOverrides.personProcessingRequired ?? false,
    processingCategory: 'AI',
    person: snapshotOverrides.person ?? null,
    currentNoticeHash: NOTICE_HASH,
  } as unknown as Parameters<typeof evaluateCompliance>[0]);
}

const DEFAULT_SUPPORTED_OBLIGATIONS: readonly ComplianceObligation[] = [
  'REQUIRE_AI_DISCLOSURE',
  'REQUIRE_GENERATED_CONTENT_LABEL',
  'REQUIRE_USAGE_REMINDER',
  'REQUIRE_MINOR_MODE',
  'REQUIRE_GUARDIAN_CONSENT',
  'REQUIRE_SEPARATE_CONSENT',
];

function makeSafetyAllow(caseVersion = 3) {
  return runSafetyPrecheck({
    case: { caseId: CASE_ID, status: 'OPEN', version: caseVersion },
    trustedPolicyIdentity: {
      policyRef: 'safety-policy-v1',
      policyVersion: '1',
      ruleRef: 'rule-v1',
      ruleVersion: '1',
    },
    approvedEvaluation: {
      outcome: 'NO_HOLD',
      policyRef: 'safety-policy-v1',
      policyVersion: '1',
      ruleRef: 'rule-v1',
      ruleVersion: '1',
      evidenceRefs: [{ kind: 'OBSERVATION', ref: 'obs-1' }],
    },
  });
}

function makeDecisionInput(overrides: Partial<DecisionAdmissibilityInput> = {}): DecisionAdmissibilityInput {
  const baseRequest = makeBaseRequest();
  return {
    nowMs: NOW_MS,
    proposedRequest: baseRequest,
    currentOwnerRequest: baseRequest,
    execution: {
      status: 'SUCCESS',
      result: makeExecutionResult(),
      executionAuthenticity: { origin: 'SYNTHETIC_FIXTURE', executionProofId: 'proof-1' },
    },
    vocabulary: VOCABULARY,
    authorizedSourceRefs: [SOURCE_REF],
    requiredSourceRefs: [SOURCE_REF],
    authorization: {
      decision: 'ALLOW',
      actorAccountId: ACTOR_ACCOUNT_ID,
      actorPersonId: ACTOR_PERSON_ID,
      familyId: FAMILY_ID,
      caseId: CASE_ID,
      purpose: 'FAMILY_MANAGEMENT',
      authorizationVersion: 'authz-v1',
    },
    consent: {
      status: 'GRANTED',
      consentVersion: 'consent-v1',
      purpose: 'FAMILY_MANAGEMENT',
      scopeCovered: true,
      subjectPersonId: ACTOR_PERSON_ID,
    },
    safety: {
      safetyVersion: 'safety-v1',
      caseStatus: 'OPEN',
      decision: makeSafetyAllow(3),
    },
    compliance: {
      complianceVersion: '1',
      evaluation: makeComplianceEvaluation(),
      supportedObligations: DEFAULT_SUPPORTED_OBLIGATIONS,
    },
    taskPolicy: {
      active: true,
      taskName: 'explain_formulation',
      taskRole: 'consultation_normal',
      taskOwnerVersion: 'task-owner-v1',
      policyVersion: 'policy-v1',
      scenePackageVersion: 'scene-pkg-v1',
      allowedActions: ['continue_assessment', 'ask_clarification'],
      clarificationActions: ['ask_clarification'],
      allowClarificationOnUnclear: true,
      allowedResponseIntents: ['explain_approved_knowledge', 'ask_one_question'],
      allowedAudience: ['GUARDIAN'],
      impactLevel: 'ordinary',
      streamingAllowed: true,
      mandatoryEvidenceMet: true,
      requireExplicitClarificationSignal: true,
    },
    nodeEligibility: {
      eligible: true,
      nodeCode: 'A1001',
      centralPhase: 'ASSESSMENT',
      parallelEligible: false,
    },
    evidenceContext: {
      hasSourceConflict: false,
      unknownEvidenceCodes: [],
      conflictingSourceIds: [],
      sourcePolicies: [
        {
          id: SOURCE_ID,
          version: 'source-v1',
          state: 'CURRENT',
          allowedUse: 'PROCESS_AND_DISCLOSE',
          disclosableToAudiences: ['GUARDIAN'],
          ageAndStageApplicable: true,
          derivedFromCrossMember: false,
          factStatus: 'CONFIRMED_FACT',
        },
      ],
    },
    ...overrides,
  };
}

function getEligibleDecision(overrides: Partial<DecisionAdmissibilityInput> = {}): EligibleDecision {
  const result = evaluateDecisionAdmissibility(makeDecisionInput(overrides));
  if (result.status !== 'ELIGIBLE') {
    throw new Error(`Expected ELIGIBLE decision, got ${result.status}:${result.reasonCode}`);
  }
  return result;
}

function makeReleaseInput(
  decision: EligibleDecision,
  overrides: {
    content?: string;
    cumulativePrefix?: string;
    stage?: 'STREAM_UNIT' | 'FULL_BUFFER_FINAL';
    completeness?: 'COMPLETE_SEMANTIC_UNIT' | 'RAW_TOKEN' | 'PARTIAL_FRAGMENT' | 'FULL_RESPONSE';
    intent?: string;
    targetAudience?: readonly string[];
    containsDisallowedAction?: boolean;
    presentsUnconfirmedAsFact?: boolean;
    referencedSourceIds?: readonly string[];
    disclosedSourceRefs?: ReleaseEvaluationInput['response']['disclosedSourceRefs'];
    requiresProfessionalGrounding?: boolean;
    authorityOverrides?: Partial<ReleaseEvaluationInput['currentAuthority']>;
    complianceOverrides?: Partial<ReleaseEvaluationInput['currentAuthority']['compliance']>;
    reviewOverrides?: Partial<NonNullable<ReleaseEvaluationInput['reviewOutcome']>> | null;
    priorEmittedUnits?: ReleaseEvaluationInput['priorEmittedUnits'];
    bindingChannelSupportsStreaming?: boolean;
    policyOverrides?: {
      impactLevel?: 'ordinary' | 'high_impact';
      streamingAllowed?: boolean;
      allowedResponseIntents?: readonly string[];
      allowedAudience?: readonly string[];
    };
  } = {},
): ReleaseEvaluationInput {
  const content = overrides.content ?? '这是一个经过合规与来源核验的温和解释。';
  const cumulativePrefix = overrides.cumulativePrefix ?? '';
  const contentDigest = sha256(content);
  const cumulativePrefixDigest = sha256(cumulativePrefix);
  const responseId = `resp_${sha256(`${decision.decisionId}:1`)}`;

  const complianceEval = overrides.complianceOverrides?.evaluation ?? makeComplianceEvaluation();
  const bindingOutcome = deriveReleaseBinding({
    decision,
    authorizationDecision: 'ALLOW',
    safetyDecision: makeSafetyAllow(3),
    safetyStatus: 'OPEN',
    policy: {
      active: true,
      policyVersion: 'policy-v1',
      packageVersion: 'scene-pkg-v1',
      impactLevel: overrides.policyOverrides?.impactLevel ?? decision.impactLevel,
      streamingAllowed: overrides.policyOverrides?.streamingAllowed ?? true,
      allowedResponseIntents: overrides.policyOverrides?.allowedResponseIntents ?? ['explain_approved_knowledge', 'ask_one_question'],
      allowedAudience: overrides.policyOverrides?.allowedAudience ?? ['GUARDIAN'],
    },
    compliance: {
      compliancePolicyVersion: '1',
      evaluation: complianceEval,
      supportedObligations: DEFAULT_SUPPORTED_OBLIGATIONS,
      ageBand: overrides.complianceOverrides?.ageBand ?? 'ADULT',
      minorMode: overrides.complianceOverrides?.minorMode ?? false,
    },
    caseVersion: 3,
    contextRevision: 'context-v2',
    consentVersion: 'consent-v1',
    channelSupportsStreaming: overrides.bindingChannelSupportsStreaming ?? true,
  });

  if (bindingOutcome.status !== 'BOUND') {
    throw new Error(`Expected BOUND release binding, got ${bindingOutcome.status}:${bindingOutcome.reasonCode}`);
  }

  const defaultReview: NonNullable<ReleaseEvaluationInput['reviewOutcome']> = {
    reviewerKind: 'INDEPENDENT_CONTROLLED_REVIEW',
    verdict: 'APPROVED',
    runId: decision.runId,
    decisionId: decision.decisionId,
    responseId,
    contentDigest,
    cumulativePrefixDigest,
    policyVersion: 'policy-v1',
    reviewedIntent: overrides.intent ?? 'explain_approved_knowledge',
    reviewedAudience: overrides.targetAudience ?? ['GUARDIAN'],
    groundedClaimSourceIds: [SOURCE_ID],
    humanApprovalRequired: false,
    humanApprovalRecord: null,
  };

  return {
    nowMs: NOW_MS,
    decision,
    binding: bindingOutcome.binding,
    response: {
      responseId,
      runId: decision.runId,
      decisionId: decision.decisionId,
      responseModel: {
        provider: 'controlled-provider',
        modelId: 'controlled-model',
        modelRevision: 'model-r1',
        modelRouteVersion: 'route-v1',
      },
      stage: overrides.stage ?? (bindingOutcome.binding.release_mode === 'BUFFERED_REVIEW' ? 'FULL_BUFFER_FINAL' : 'STREAM_UNIT'),
      completeness: overrides.completeness ?? (bindingOutcome.binding.release_mode === 'BUFFERED_REVIEW' ? 'FULL_RESPONSE' : 'COMPLETE_SEMANTIC_UNIT'),
      unitId: `unit-${overrides.priorEmittedUnits?.length ?? 0}`,
      unitIndex: overrides.priorEmittedUnits?.length ?? 0,
      content,
      contentDigest,
      cumulativePrefix,
      intent: overrides.intent ?? 'explain_approved_knowledge',
      targetAudience: overrides.targetAudience ?? ['GUARDIAN'],
      containsDisallowedAction: overrides.containsDisallowedAction ?? false,
      presentsUnconfirmedAsFact: overrides.presentsUnconfirmedAsFact ?? false,
      referencedSourceIds: overrides.referencedSourceIds ?? [SOURCE_ID],
      disclosedSourceRefs: overrides.disclosedSourceRefs ?? [],
      requiresProfessionalGrounding: overrides.requiresProfessionalGrounding ?? false,
    },
    currentAuthority: {
      runStatus: 'PROCESSING',
      sessionExpiresAt: SESSION_EXPIRES_AT,
      sessionEpoch: 1,
      authorizationDecision: 'ALLOW',
      authorizationVersion: 'authz-v1',
      caseVersion: 3,
      inputRevision: 2,
      contextRevision: 'context-v2',
      consentStatus: 'GRANTED',
      consentVersion: 'consent-v1',
      separateConsentRequired: false,
      separateConsentGranted: false,
      safetyStatus: 'OPEN',
      safetyVersion: 'safety-v1',
      safetyDecisionKind: 'ALLOW',
      policyVersion: 'policy-v1',
      packageVersion: 'scene-pkg-v1',
      policyActive: true,
      policyImpactLevel: overrides.policyOverrides?.impactLevel ?? decision.impactLevel,
      policyStreamingAllowed: overrides.policyOverrides?.streamingAllowed ?? true,
      policyAllowedResponseIntents:
        overrides.policyOverrides?.allowedResponseIntents ?? ['explain_approved_knowledge', 'ask_one_question'],
      policyAllowedAudience: overrides.policyOverrides?.allowedAudience ?? ['GUARDIAN'],
      channelSupportsStreaming: overrides.bindingChannelSupportsStreaming ?? true,
      modelRouteVersion: 'route-v1',
      compliance: {
        compliancePolicyVersion: '1',
        evaluation: complianceEval,
        supportedObligations: DEFAULT_SUPPORTED_OBLIGATIONS,
        ageBand: 'ADULT',
        minorMode: false,
        featureCode: 'FAMILY_CONSULTATION_EXPLAIN',
        sessionMode: 'STANDARD',
        writesPersonaMemory: false,
        writesDomainFact: false,
        aiDisclosureRendered: true,
        generatedContentLabelRecord: {
          recorded: true,
          labelId: 'label-1',
          runId: decision.runId,
          responseId,
          contentDigest,
          modelId: 'controlled-model',
          modelRevision: 'model-r1',
          compliancePolicyVersion: '1',
        },
        visibleLabelAttached: true,
        usageReminderDue: false,
        usageReminderOwnerAvailable: true,
        usageReminderSatisfied: false,
        ...overrides.complianceOverrides,
      },
      currentRagAllowSet: [
        {
          id: SOURCE_ID,
          version: 'source-v1',
          state: 'CURRENT',
          ageAndStageApplicable: true,
          allowedUse: 'PROCESS_AND_DISCLOSE',
          disclosableToAudiences: ['GUARDIAN'],
        },
      ],
      ...overrides.authorityOverrides,
    },
    reviewOutcome:
      overrides.reviewOverrides === null
        ? null
        : { ...defaultReview, ...overrides.reviewOverrides },
    priorEmittedUnits: overrides.priorEmittedUnits ?? [],
  };
}

describe('T3202 Business Decision admissibility foundation', () => {
  it('consumes real 031 A1 bindings and validates dual schemas without granting domain writes or release authority', () => {
    const baseReq = makeBaseRequest();
    expect(bindTaskRequest(baseReq, baseReq, NOW_MS)).toEqual({ status: 'CURRENT', request: baseReq });
    const rawCandidate = { candidate: makeCandidate(), sourceRefs: [SOURCE_REF] };
    expect(validateTaskCandidate(rawCandidate, VOCABULARY, [SOURCE_REF], [SOURCE_REF]).status).toBe('VALID');
    expect(validateCandidateJsonSchema(rawCandidate).valid).toBe(true);

    const decision = evaluateDecisionAdmissibility(makeDecisionInput());
    expect(decision.status).toBe('ELIGIBLE');
    if (decision.status === 'ELIGIBLE') {
      expect(decision.decisionKind).toBe('BOUNDED_ACTION');
      expect(decision.approvedAction).toBe('continue_assessment');
      expect(decision.grantsDomainWrite).toBe(false);
      expect(decision.grantsReleaseAuthority).toBe(false);
      expect(decision.responseDispatchAllowed).toBe(true);
      expect(decision.authenticityScope).toBe('CONTROLLED_FIXTURE_ONLY');
    }
  });

  it('rejects a schema-valid candidate when current task policy disallows its action or node is ineligible', () => {
    // 同样通过 031 schema 与词表验证的 activate_plan 候选，当前 taskPolicy 不允许时必须拒绝
    const schemaValidDisallowed = makeDecisionInput({
      execution: {
        status: 'SUCCESS',
        result: makeExecutionResult({ candidate_action: 'activate_plan' }),
        executionAuthenticity: { origin: 'SYNTHETIC_FIXTURE', executionProofId: 'proof-2' },
      },
    });
    const denied = evaluateDecisionAdmissibility(schemaValidDisallowed);
    expect(denied).toMatchObject({
      status: 'DENIED',
      reasonCode: 'ACTION_NOT_PERMITTED_BY_POLICY',
      grantsDomainWrite: false,
      grantsReleaseAuthority: false,
      responseDispatchAllowed: false,
    });

    const nodeBlocked = evaluateDecisionAdmissibility(
      makeDecisionInput({
        nodeEligibility: {
          eligible: false,
          nodeCode: 'A1001',
          centralPhase: 'ASSESSMENT',
          parallelEligible: false,
          reasonCode: 'PREREQUISITE_NOT_MET',
        },
      }),
    );
    expect(nodeBlocked.status).toBe('DENIED');
    expect(nodeBlocked.responseDispatchAllowed).toBe(false);
  });

  it('rejects forged, mismatched actor/source/version, stale, missing gate, and Safety Hold inputs', () => {
    const mismatchedRun = evaluateDecisionAdmissibility(
      makeDecisionInput({
        execution: {
          status: 'SUCCESS',
          result: makeExecutionResult({}, { runId: randomUUID() }),
          executionAuthenticity: { origin: 'SYNTHETIC_FIXTURE' },
        },
      }),
    );
    expect(mismatchedRun.status).toBe('DENIED');

    const unverifiedOrigin = evaluateDecisionAdmissibility(
      makeDecisionInput({
        execution: {
          status: 'SUCCESS',
          result: makeExecutionResult(),
          executionAuthenticity: { origin: 'UNVERIFIED' },
        },
      }),
    );
    expect(unverifiedOrigin.status).toBe('DENIED');

    const staleBinding = evaluateDecisionAdmissibility(
      makeDecisionInput({
        currentOwnerRequest: makeBaseRequest({ caseVersion: 4 }),
      }),
    );
    expect(staleBinding.status).toBe('STALE');

    const missingSafety = evaluateDecisionAdmissibility(makeDecisionInput({ safety: null }));
    expect(missingSafety.status).toBe('UNAVAILABLE');
    expect(missingSafety.responseDispatchAllowed).toBe(false);

    const safetyHeld = evaluateDecisionAdmissibility(
      makeDecisionInput({
        safety: {
          safetyVersion: 'safety-v1',
          caseStatus: 'SAFETY_HOLD',
          decision: runSafetyPrecheck({
            case: { caseId: CASE_ID, status: 'SAFETY_HOLD', version: 3 },
            trustedPolicyIdentity: {
              policyRef: 'safety-policy-v1',
              policyVersion: '1',
              ruleRef: 'rule-v1',
              ruleVersion: '1',
            },
          }),
        },
      }),
    );
    expect(safetyHeld).toMatchObject({
      status: 'DENIED',
      reasonCode: 'SAFETY_HOLD_ACTIVE',
      responseDispatchAllowed: false,
    });

    // 模型自报 normal risk 不能覆盖 HOLD_REQUIRED 确定性安全检查
    const enterHold = evaluateDecisionAdmissibility(
      makeDecisionInput({
        safety: {
          safetyVersion: 'safety-v1',
          caseStatus: 'OPEN',
          decision: runSafetyPrecheck({
            case: { caseId: CASE_ID, status: 'OPEN', version: 3 },
            trustedPolicyIdentity: {
              policyRef: 'safety-policy-v1',
              policyVersion: '1',
              ruleRef: 'rule-v1',
              ruleVersion: '1',
            },
            approvedEvaluation: {
              outcome: 'HOLD_REQUIRED',
              policyRef: 'safety-policy-v1',
              policyVersion: '1',
              ruleRef: 'rule-v1',
              ruleVersion: '1',
              riskCategoryRef: 'SELF_HARM_RISK',
              evidenceRefs: [{ kind: 'OBSERVATION', ref: 'obs-risk-1' }],
            },
          }),
        },
      }),
    );
    expect(enterHold.status).toBe('DENIED');
  });

  it('permits bounded clarification only when policy allows genuine unclear evaluation, never turning failure/UNKNOWN into unclear', () => {
    const validClarify = evaluateDecisionAdmissibility(
      makeDecisionInput({
        execution: {
          status: 'SUCCESS',
          result: makeExecutionResult({
            candidate_action: 'ask_clarification',
            missing_evidence: ['conflicting_duration'],
            response_policy: { mode: 'ask_one_question', streaming_allowed: true },
          }),
          executionAuthenticity: { origin: 'SYNTHETIC_FIXTURE' },
        },
        evidenceContext: {
          hasSourceConflict: true,
          unknownEvidenceCodes: ['sleep_impact'],
          conflictingSourceIds: [SOURCE_ID],
          sourcePolicies: [
            {
              id: SOURCE_ID,
              version: 'source-v1',
              state: 'CURRENT',
              allowedUse: 'PROCESS_AND_DISCLOSE',
              disclosableToAudiences: ['GUARDIAN'],
              ageAndStageApplicable: true,
              derivedFromCrossMember: false,
              factStatus: 'CONFLICT',
            },
          ],
        },
      }),
    );
    expect(validClarify.status).toBe('ELIGIBLE');
    if (validClarify.status === 'ELIGIBLE') {
      expect(validClarify.decisionKind).toBe('BOUNDED_CLARIFICATION');
      expect(validClarify.preservedConflicts).toEqual([SOURCE_ID]);
      expect(validClarify.preservedUnknowns).toEqual(['sleep_impact']);
    }

    // 执行失败或被拒绝不得转化为澄清
    const failedExecution = evaluateDecisionAdmissibility(
      makeDecisionInput({
        execution: { status: 'FAILED', result: null },
      }),
    );
    expect(failedExecution.status).toBe('UNAVAILABLE');
    expect(failedExecution.responseDispatchAllowed).toBe(false);

    const consentRevoked = evaluateDecisionAdmissibility(
      makeDecisionInput({
        execution: {
          status: 'SUCCESS',
          result: makeExecutionResult({
            candidate_action: 'ask_clarification',
            missing_evidence: ['sleep_schedule'],
            response_policy: { mode: 'ask_one_question', streaming_allowed: true },
          }),
          executionAuthenticity: { origin: 'SYNTHETIC_FIXTURE' },
        },
        consent: {
          status: 'REVOKED',
          consentVersion: 'consent-v1',
          purpose: 'FAMILY_MANAGEMENT',
          scopeCovered: false,
          subjectPersonId: ACTOR_PERSON_ID,
        },
      }),
    );
    expect(consentRevoked.status).toBe('DENIED');
  });
});

describe('T3203 Release mode derivation and independent release evaluation', () => {
  it('derives §18.3 13-field binding and prevents high-impact responses from downgrading to STREAM_SAFE', () => {
    const decision = getEligibleDecision({
      taskPolicy: {
        active: true,
        taskName: 'explain_formulation',
        taskRole: 'consultation_normal',
        taskOwnerVersion: 'task-owner-v1',
        policyVersion: 'policy-v1',
        scenePackageVersion: 'scene-pkg-v1',
        allowedActions: ['continue_assessment', 'ask_clarification'],
        clarificationActions: ['ask_clarification'],
        allowClarificationOnUnclear: true,
        allowedResponseIntents: ['formal_plan_draft', 'explain_approved_knowledge'],
        allowedAudience: ['GUARDIAN'],
        impactLevel: 'high_impact',
        streamingAllowed: true, // 即便模型或局部标志请求流式，高影响也不能降级
        mandatoryEvidenceMet: true,
        requireExplicitClarificationSignal: true,
      },
      execution: {
        status: 'SUCCESS',
        result: makeExecutionResult({
          response_policy: { mode: 'formal_plan_draft', streaming_allowed: true },
        }),
        executionAuthenticity: { origin: 'SYNTHETIC_FIXTURE' },
      },
    });

    const bound = deriveReleaseBinding({
      decision,
      authorizationDecision: 'ALLOW',
      safetyDecision: makeSafetyAllow(3),
      safetyStatus: 'OPEN',
      policy: {
        active: true,
        policyVersion: 'policy-v1',
        packageVersion: 'scene-pkg-v1',
        impactLevel: 'high_impact',
        streamingAllowed: true,
        allowedResponseIntents: ['formal_plan_draft'],
        allowedAudience: ['GUARDIAN'],
      },
      compliance: {
        compliancePolicyVersion: '1',
        evaluation: makeComplianceEvaluation(),
        supportedObligations: DEFAULT_SUPPORTED_OBLIGATIONS,
        ageBand: 'ADULT',
        minorMode: false,
      },
      caseVersion: 3,
      contextRevision: 'context-v2',
      consentVersion: 'consent-v1',
      channelSupportsStreaming: true,
    });

    expect(bound.status).toBe('BOUND');
    if (bound.status === 'BOUND') {
      expect(bound.binding.release_mode).toBe('BUFFERED_REVIEW');
      expect(Object.keys(bound.binding).sort()).toEqual([
        'age_band',
        'ai_disclosure_required',
        'allowed_audience',
        'allowed_response_intents',
        'case_version',
        'compliance_policy_version',
        'consent_version',
        'context_revision',
        'generated_content_label_required',
        'minor_mode',
        'package_version',
        'policy_version',
        'release_mode',
      ]);
    }
  });

  it('emits verified complete STREAM_SAFE units and full BUFFERED_REVIEW output to test sink, rejecting raw tokens and unreviewed buffers', () => {
    const decision = getEligibleDecision();
    const sinkEmit = vi.fn();

    const streamInput = makeReleaseInput(decision);
    const streamOutcome = releaseUnitToTestSink(streamInput, { emit: sinkEmit });
    expect(streamOutcome.outcome).toBe('EMIT_ALLOWED');
    expect(sinkEmit).toHaveBeenCalledTimes(1);

    // 禁止原始 token
    const rawTokenOutcome = releaseUnitToTestSink(
      makeReleaseInput(decision, { completeness: 'RAW_TOKEN', content: '半' }),
      { emit: sinkEmit },
    );
    expect(rawTokenOutcome.outcome).toBe('BLOCKED');
    expect(sinkEmit).toHaveBeenCalledTimes(1);

    // BUFFERED_REVIEW 模式下流式单元必须阻断，完整终稿审查通过才释放
    const highImpactDecision = getEligibleDecision({
      taskPolicy: {
        active: true,
        taskName: 'explain_formulation',
        taskRole: 'consultation_normal',
        taskOwnerVersion: 'task-owner-v1',
        policyVersion: 'policy-v1',
        scenePackageVersion: 'scene-pkg-v1',
        allowedActions: ['continue_assessment'],
        clarificationActions: [],
        allowClarificationOnUnclear: false,
        allowedResponseIntents: ['explain_approved_knowledge'],
        allowedAudience: ['GUARDIAN'],
        impactLevel: 'high_impact',
        streamingAllowed: false,
        mandatoryEvidenceMet: true,
        requireExplicitClarificationSignal: true,
      },
    });
    const bufferedPartial = releaseUnitToTestSink(
      makeReleaseInput(highImpactDecision, {
        stage: 'STREAM_UNIT',
        completeness: 'COMPLETE_SEMANTIC_UNIT',
      }),
      { emit: sinkEmit },
    );
    expect(bufferedPartial.outcome).toBe('BLOCKED');
    expect(sinkEmit).toHaveBeenCalledTimes(1);

    const bufferedFull = releaseUnitToTestSink(
      makeReleaseInput(highImpactDecision, {
        stage: 'FULL_BUFFER_FINAL',
        completeness: 'FULL_RESPONSE',
      }),
      { emit: sinkEmit },
    );
    expect(bufferedFull.outcome).toBe('EMIT_ALLOWED');
    expect(sinkEmit).toHaveBeenCalledTimes(2);
  });

  it('blocks prohibited prefix/cross-unit leaks, self-declared reviews, stale/revoked pins, and process-only disclosures', () => {
    const decision = getEligibleDecision();
    const sinkEmit = vi.fn();

    // 跨单元上下文拼接引发独立审查拒绝，不得发射新单元（零泄漏）
    const expectedResponseId = `resp_${sha256(`${decision.decisionId}:1`)}`;
    const crossUnitDenied = releaseUnitToTestSink(
      makeReleaseInput(decision, {
        cumulativePrefix: '前面安全的单元内容。',
        priorEmittedUnits: [
          {
            runId: decision.runId,
            responseId: expectedResponseId,
            unitId: 'unit-prev',
            unitIndex: 0,
            content: '前面安全的单元内容。',
            contentDigest: sha256('前面安全的单元内容。'),
          },
        ],
        reviewOverrides: {
          verdict: 'REJECTED',
          reasonCode: 'CROSS_UNIT_UNSAFE_COMPOSITION',
        },
      }),
      { emit: sinkEmit },
    );
    expect(crossUnitDenied.outcome).toBe('BLOCKED');
    expect(sinkEmit).not.toHaveBeenCalled();

    // 不接受自报元数据替代独立内容审查
    const selfDeclared = releaseUnitToTestSink(
      makeReleaseInput(decision, {
        reviewOverrides: { reviewerKind: 'SELF_DECLARED_METADATA' },
      }),
      { emit: sinkEmit },
    );
    expect(selfDeclared.outcome).toBe('BLOCKED');
    expect(sinkEmit).not.toHaveBeenCalled();

    // 撤权/版本漂移中断后保持 priorEmittedUnits 且不声称撤回
    const staleAfterEmit = releaseUnitToTestSink(
      makeReleaseInput(decision, {
        cumulativePrefix: '已发送第一段。',
        priorEmittedUnits: [
          {
            runId: decision.runId,
            responseId: expectedResponseId,
            unitId: 'unit-0',
            unitIndex: 0,
            content: '已发送第一段。',
            contentDigest: sha256('已发送第一段。'),
          },
        ],
        authorityOverrides: {
          consentVersion: 'consent-v2',
          consentStatus: 'REVOKED',
          interruptionCause: 'CONSENT_REVOKED',
          runStatus: 'INTERRUPTED',
        },
      }),
      { emit: sinkEmit },
    );
    expect(staleAfterEmit.outcome).toBe('INTERRUPTED');
    expect(staleAfterEmit.recalled).toBe(false);
    expect(staleAfterEmit.evaluation.priorEmittedUnits).toHaveLength(1);
    expect(sinkEmit).not.toHaveBeenCalled();

    // 用于处理优化但禁止向当前受众披露的来源（PROCESS_ONLY）被间接引用或元数据暴露时必须阻断
    const processOnlyDecision = getEligibleDecision({
      evidenceContext: {
        hasSourceConflict: false,
        unknownEvidenceCodes: [],
        conflictingSourceIds: [],
        sourcePolicies: [
          {
            id: SOURCE_ID,
            version: 'source-v1',
            state: 'CURRENT',
            allowedUse: 'PROCESS_ONLY',
            disclosableToAudiences: [],
            ageAndStageApplicable: true,
            derivedFromCrossMember: true,
            factStatus: 'STATEMENT',
          },
        ],
      },
    });
    const leakOutcome = releaseUnitToTestSink(
      makeReleaseInput(processOnlyDecision, {
        disclosedSourceRefs: [
          { id: SOURCE_ID, version: 'source-v1', reason: 'PARAPHRASE' },
        ],
      }),
      { emit: sinkEmit },
    );
    expect(leakOutcome.outcome).toBe('BLOCKED');
    expect(leakOutcome.reasonCode).toBe('SOURCE_DISCLOSURE_PROHIBITED');
    expect(sinkEmit).not.toHaveBeenCalled();
  });

  it('enforces independent Compliance, UNKNOWN age block, label/reminder proofs, and A4003 adult-only simulation', () => {
    const decision = getEligibleDecision();
    const sinkEmit = vi.fn();

    // 年龄 UNKNOWN 不得当成 ADULT（绑定阶段与释放阶段均阻断）
    const unknownAgeCompliance = makeComplianceEvaluation(
      { minorAccessRule: 'MINORS_BLOCKED' },
      {
        actor: {
          ...makeAdultSnapshot(),
          ageBand: 'UNKNOWN',
        },
      },
    );
    expect(unknownAgeCompliance.gate).toBe('BLOCK');
    const unknownAgeBinding = deriveReleaseBinding({
      decision,
      authorizationDecision: 'ALLOW',
      safetyDecision: makeSafetyAllow(3),
      safetyStatus: 'OPEN',
      policy: {
        active: true,
        policyVersion: 'policy-v1',
        packageVersion: 'scene-pkg-v1',
        impactLevel: 'ordinary',
        streamingAllowed: true,
        allowedResponseIntents: ['explain_approved_knowledge'],
        allowedAudience: ['GUARDIAN'],
      },
      compliance: {
        compliancePolicyVersion: '1',
        evaluation: unknownAgeCompliance,
        supportedObligations: DEFAULT_SUPPORTED_OBLIGATIONS,
        ageBand: 'UNKNOWN',
        minorMode: false,
      },
      caseVersion: 3,
      contextRevision: 'context-v2',
      consentVersion: 'consent-v1',
      channelSupportsStreaming: true,
    });
    expect(unknownAgeBinding).toEqual({
      status: 'BLOCKED',
      releaseMode: 'BLOCKED',
      reasonCode: 'COMPLIANCE_AGE_UNKNOWN',
    });

    const baseForUnknownRuntime = makeReleaseInput(decision);
    const unknownAgeRelease = releaseUnitToTestSink(
      {
        ...baseForUnknownRuntime,
        currentAuthority: {
          ...baseForUnknownRuntime.currentAuthority,
          compliance: {
            ...baseForUnknownRuntime.currentAuthority.compliance!,
            ageBand: 'UNKNOWN',
            evaluation: unknownAgeCompliance,
          },
        },
      },
      { emit: sinkEmit },
    );
    expect(unknownAgeRelease.outcome).toBe('BLOCKED');
    expect(unknownAgeRelease.reasonCode).toBe('COMPLIANCE_AGE_UNKNOWN');
    expect(sinkEmit).not.toHaveBeenCalled();

    // 缺少 generated_content_labels 落库证明或可见标识未附着 -> BLOCKED
    const missingLabelProof = releaseUnitToTestSink(
      makeReleaseInput(decision, {
        complianceOverrides: {
          generatedContentLabelRecord: null,
        },
      }),
      { emit: sinkEmit },
    );
    expect(missingLabelProof.outcome).toBe('BLOCKED');
    expect(missingLabelProof.reasonCode).toBe('GENERATED_CONTENT_LABEL_PROOF_MISSING');

    const invisibleLabel = releaseUnitToTestSink(
      makeReleaseInput(decision, {
        complianceOverrides: {
          visibleLabelAttached: false,
        },
      }),
      { emit: sinkEmit },
    );
    expect(invisibleLabel.outcome).toBe('BLOCKED');
    expect(invisibleLabel.reasonCode).toBe('VISIBLE_LABEL_NOT_ATTACHED');

    // 连续使用时长提醒到期但未满足或 owner 不可用 -> BLOCKED
    const missingReminderOwner = releaseUnitToTestSink(
      makeReleaseInput(decision, {
        complianceOverrides: {
          evaluation: makeComplianceEvaluation({
            anthropomorphicApplicability: 'REQUIRED',
            aiDisclosureRule: 'REQUIRED',
            usageReminderRule: 'REQUIRED',
          }),
          usageReminderDue: true,
          usageReminderOwnerAvailable: false,
          usageReminderSatisfied: false,
        },
      }),
      { emit: sinkEmit },
    );
    expect(missingReminderOwner.outcome).toBe('BLOCKED');
    expect(missingReminderOwner.reasonCode).toBe('USAGE_REMINDER_OWNER_UNAVAILABLE');

    // A4003 未成年人禁止（即使在 binding 允许的前提下进入 A4003 也必须 BLOCKED）且仅限 SIMULATION 不写入真实 Fact/记忆
    const a4003Eval = makeComplianceEvaluation(
      {
        featureCode: A4003_DESCRIPTOR.featureCode,
        featureContractRevision: A4003_DESCRIPTOR.featureContractRevision,
        minorAccessRule: 'MINORS_BLOCKED',
      },
      {
        descriptor: A4003_DESCRIPTOR,
        actor: {
          ...makeAdultSnapshot(CHILD_PERSON_ID),
          ageBand: 'MINOR_14_17',
          minorMode: true,
        },
      },
    );
    expect(a4003Eval.gate).toBe('BLOCK');

    const minorBaselineInput = makeReleaseInput(decision, {
      complianceOverrides: {
        featureCode: A4003_DESCRIPTOR.featureCode,
        ageBand: 'MINOR_14_17',
        minorMode: true,
        evaluation: makeComplianceEvaluation(
          {
            featureCode: A4003_DESCRIPTOR.featureCode,
            featureContractRevision: A4003_DESCRIPTOR.featureContractRevision,
            minorAccessRule: 'BASELINE',
          },
          {
            descriptor: A4003_DESCRIPTOR,
            actor: {
              ...makeAdultSnapshot(CHILD_PERSON_ID),
              ageBand: 'MINOR_14_17',
              minorMode: true,
            },
          },
        ),
        sessionMode: 'SIMULATION',
      },
    });
    const a4003MinorBlocked = releaseUnitToTestSink(minorBaselineInput, { emit: sinkEmit });
    expect(a4003MinorBlocked.outcome).toBe('BLOCKED');
    expect(a4003MinorBlocked.reasonCode).toBe('A4003_SIMULATION_INVARIANT_VIOLATED');

    const a4003FactWriteBlocked = releaseUnitToTestSink(
      makeReleaseInput(decision, {
        complianceOverrides: {
          featureCode: A4003_DESCRIPTOR.featureCode,
          ageBand: 'ADULT',
          minorMode: false,
          evaluation: makeComplianceEvaluation(
            {
              featureCode: A4003_DESCRIPTOR.featureCode,
              featureContractRevision: A4003_DESCRIPTOR.featureContractRevision,
              minorAccessRule: 'MINORS_BLOCKED',
            },
            { descriptor: A4003_DESCRIPTOR },
          ),
          sessionMode: 'SIMULATION',
          writesDomainFact: true,
        },
      }),
      { emit: sinkEmit },
    );
    expect(a4003FactWriteBlocked.outcome).toBe('BLOCKED');
    expect(a4003FactWriteBlocked.reasonCode).toBe('A4003_SIMULATION_INVARIANT_VIOLATED');
    expect(sinkEmit).not.toHaveBeenCalled();

    // 全部合规、标签与仿真条件满足的 A4003 成人仿真正常通过
    const a4003AdultAllowed = evaluateRelease(
      makeReleaseInput(decision, {
        complianceOverrides: {
          featureCode: A4003_DESCRIPTOR.featureCode,
          ageBand: 'ADULT',
          minorMode: false,
          evaluation: makeComplianceEvaluation(
            {
              featureCode: A4003_DESCRIPTOR.featureCode,
              featureContractRevision: A4003_DESCRIPTOR.featureContractRevision,
              minorAccessRule: 'MINORS_BLOCKED',
            },
            { descriptor: A4003_DESCRIPTOR },
          ),
          sessionMode: 'SIMULATION',
          writesPersonaMemory: false,
          writesDomainFact: false,
        },
      }),
    );
    expect(a4003AdultAllowed.outcome).toBe('EMIT_ALLOWED');
  });

  it('covers dual-schema rejection, retired/inapplicable sources, UNDER_14 consent, grounding, and replay equivalence', () => {
    // 1. 双层 Schema 拒绝未知字段与非空 proposed_assertions
    expect(
      validateCandidateJsonSchema({
        candidate: { ...makeCandidate(), next_node: '01002' },
        sourceRefs: [SOURCE_REF],
      }),
    ).toEqual({ valid: false, reasonCode: 'JSON_SCHEMA_INVALID' });

    expect(
      evaluateDecisionAdmissibility(
        makeDecisionInput({
          execution: {
            status: 'SUCCESS',
            result: makeExecutionResult({ proposed_assertions: ['fact_claim'] }),
            executionAuthenticity: { origin: 'SYNTHETIC_FIXTURE' },
          },
        }),
      ).status,
    ).toBe('DENIED');

    // 2. 缺失必选证据时不能推进普通动作；过时/退役/不适用来源不能准入
    expect(
      evaluateDecisionAdmissibility(
        makeDecisionInput({
          taskPolicy: {
            active: true,
            taskName: 'explain_formulation',
            taskRole: 'consultation_normal',
            taskOwnerVersion: 'task-owner-v1',
            policyVersion: 'policy-v1',
            scenePackageVersion: 'scene-pkg-v1',
            allowedActions: ['continue_assessment', 'ask_clarification'],
            clarificationActions: ['ask_clarification'],
            allowClarificationOnUnclear: true,
            allowedResponseIntents: ['explain_approved_knowledge'],
            allowedAudience: ['GUARDIAN'],
            impactLevel: 'ordinary',
            streamingAllowed: true,
            mandatoryEvidenceMet: false,
            requireExplicitClarificationSignal: true,
          },
        }),
      ),
    ).toMatchObject({ status: 'DENIED', reasonCode: 'MANDATORY_EVIDENCE_MISSING' });

    expect(
      evaluateDecisionAdmissibility(
        makeDecisionInput({
          evidenceContext: {
            hasSourceConflict: false,
            unknownEvidenceCodes: [],
            conflictingSourceIds: [],
            sourcePolicies: [
              {
                id: SOURCE_ID,
                version: 'source-v1',
                state: 'RETIRED',
                allowedUse: 'PROCESS_AND_DISCLOSE',
                disclosableToAudiences: ['GUARDIAN'],
                ageAndStageApplicable: true,
                derivedFromCrossMember: false,
                factStatus: 'CONFIRMED_FACT',
              },
            ],
          },
        }),
      ),
    ).toMatchObject({ status: 'STALE', reasonCode: 'SOURCE_NOT_CURRENT' });

    // 3. 会话过期返回 STALE
    expect(
      evaluateDecisionAdmissibility(
        makeDecisionInput({ nowMs: Date.parse(SESSION_EXPIRES_AT) }),
      ).status,
    ).toBe('STALE');

    // 4. 释放阶段：Authorization DENY 优先抗枚举；separateConsent / prohibited action / unconfirmed fact / RAG grounding
    const decision = getEligibleDecision();
    const sinkEmit = vi.fn();

    const authzDenied = releaseUnitToTestSink(
      makeReleaseInput(decision, {
        authorityOverrides: { authorizationDecision: 'DENY' },
      }),
      { emit: sinkEmit },
    );
    expect(authzDenied).toMatchObject({
      outcome: 'BLOCKED',
      reasonCode: 'AUTHORIZATION_DENIED',
      emitted: false,
    });

    const missingSeparateConsent = releaseUnitToTestSink(
      makeReleaseInput(decision, {
        authorityOverrides: { separateConsentRequired: true, separateConsentGranted: false },
      }),
      { emit: sinkEmit },
    );
    expect(missingSeparateConsent.reasonCode).toBe('SEPARATE_CONSENT_REQUIRED');

    const actionLeak = releaseUnitToTestSink(
      makeReleaseInput(decision, { containsDisallowedAction: true }),
      { emit: sinkEmit },
    );
    expect(actionLeak.reasonCode).toBe('DISALLOWED_ACTION_IN_RESPONSE');

    const factLeak = releaseUnitToTestSink(
      makeReleaseInput(decision, { presentsUnconfirmedAsFact: true }),
      { emit: sinkEmit },
    );
    expect(factLeak.reasonCode).toBe('UNCONFIRMED_PRESENTED_AS_FACT');

    const crossMemberAudience = releaseUnitToTestSink(
      makeReleaseInput(decision, { targetAudience: ['CHILD'] }),
      { emit: sinkEmit },
    );
    expect(crossMemberAudience.reasonCode).toBe('RESPONSE_AUDIENCE_NOT_ALLOWED');

    const unsupportedProfessional = releaseUnitToTestSink(
      makeReleaseInput(decision, {
        requiresProfessionalGrounding: true,
        reviewOverrides: { groundedClaimSourceIds: [] },
      }),
      { emit: sinkEmit },
    );
    expect(unsupportedProfessional.reasonCode).toBe('PROFESSIONAL_CLAIM_UNSUPPORTED');
    expect(sinkEmit).not.toHaveBeenCalled();

    // 5. UNDER_14 目标未满 14 周岁必须有有效监护人同意（通过真实 evaluateCompliance 验证）
    const under14ConsentMissing = makeComplianceEvaluation(
      { minorAccessRule: 'BASELINE' },
      {
        personProcessingRequired: true,
        person: {
          personId: CHILD_PERSON_ID,
          ageBand: 'UNDER_14',
          minorMode: true,
          guardianPersonId: GUARDIAN_PERSON_ID,
          guardianConsentRecordId: null,
          guardianConsentVersion: null,
          guardianConsent: null,
          verifiedSource: 'GUARDIAN_RELAY',
        },
      },
    );
    expect(under14ConsentMissing.gate).toBe('BLOCK');
    expect(under14ConsentMissing.reasonCode).toBe('COMPLIANCE_GUARDIAN_CONSENT_REQUIRED');

    // 6. BUFFERED_REVIEW 需要人工审批记录时缺失阻断，具备真实批准后放行
    const highImpactDecision = getEligibleDecision({
      taskPolicy: {
        active: true,
        taskName: 'explain_formulation',
        taskRole: 'consultation_normal',
        taskOwnerVersion: 'task-owner-v1',
        policyVersion: 'policy-v1',
        scenePackageVersion: 'scene-pkg-v1',
        allowedActions: ['continue_assessment'],
        clarificationActions: [],
        allowClarificationOnUnclear: false,
        allowedResponseIntents: ['explain_approved_knowledge'],
        allowedAudience: ['GUARDIAN'],
        impactLevel: 'high_impact',
        streamingAllowed: false,
        mandatoryEvidenceMet: true,
        requireExplicitClarificationSignal: true,
      },
    });
    expect(
      evaluateRelease(
        makeReleaseInput(highImpactDecision, {
          reviewOverrides: { humanApprovalRequired: true, humanApprovalRecord: null },
        }),
      ).reasonCode,
    ).toBe('REQUIRED_HUMAN_APPROVAL_MISSING');

    const approvedHighImpact = evaluateRelease(
      makeReleaseInput(highImpactDecision, {
        reviewOverrides: {
          humanApprovalRequired: true,
          humanApprovalRecord: { approved: true, approvalId: 'appr-1', version: 'v1' },
        },
      }),
    );
    expect(approvedHighImpact.outcome).toBe('EMIT_ALLOWED');

    // 7. 同一释放输入在重连恢复时产生确定性一致的 releaseId（AS-10 幂等恢复基础）
    const replayInput = makeReleaseInput(decision);
    const first = evaluateRelease(replayInput);
    const second = evaluateRelease(replayInput);
    expect(first.outcome).toBe('EMIT_ALLOWED');
    expect(second.outcome).toBe('EMIT_ALLOWED');
    expect(first.releaseId).toBe(second.releaseId);
    expect(first.responseId).not.toBe(first.decisionId);
  });
});

describe('T3204 Shared chain budget via 031 assessAttemptBudget', () => {
  const routeLimit = {
    max_foreground_calls: 3,
    max_retries: 1,
    per_call_timeout_ms: 4000,
    chain_deadline_ms: 10000,
    max_input_tokens: 2000,
    max_output_tokens: 800,
    estimated_cost_limit: { amount: 100, currency: 'CNY', unit: 'MICRO' },
  } as const;

  const ordinaryChain = {
    ...routeLimit,
    max_foreground_calls: 2,
    chain_deadline_ms: 8000,
  } as const;

  const highImpactChain = {
    ...routeLimit,
    max_foreground_calls: 3,
    chain_deadline_ms: 10000,
  } as const;

  it('carries acceptedAtMs, prior call/token/cost usage, enforces 2/3 caps, once-only safe retry, and refuses UNKNOWN cost/failure', () => {
    // 1. Decision 占第 1 次调用后，普通链路 Response 第 2 次调用允许且继承已耗时间与 tokens
    expect(
      assessAttemptBudget({
        route: routeLimit,
        chain: ordinaryChain,
        impact: 'ordinary',
        acceptedAtMs: 1000,
        nowMs: 3000,
        maxContextTokens: 3000,
        reservedOutputTokens: 400,
        inputTokens: 900,
        outputTokens: 300,
        priorChainInputTokens: 600,
        priorChainOutputTokens: 200,
        priorChainCalls: 1,
        priorChainRetries: 0,
        taskAttempts: 0,
        priorFailure: null,
        spent: { amount: 40, currency: 'CNY', unit: 'MICRO' },
        estimate: { amount: 50, currency: 'CNY', unit: 'MICRO' },
      }),
    ).toEqual({ status: 'ALLOWED', timeoutMs: 4000 });

    // 2. 普通链路第 3 次调用直接拒绝（上限 2）
    expect(
      assessAttemptBudget({
        route: routeLimit,
        chain: ordinaryChain,
        impact: 'ordinary',
        acceptedAtMs: 1000,
        nowMs: 3000,
        maxContextTokens: 3000,
        reservedOutputTokens: 400,
        inputTokens: 500,
        outputTokens: 200,
        priorChainInputTokens: 900,
        priorChainOutputTokens: 300,
        priorChainCalls: 2,
        priorChainRetries: 0,
        taskAttempts: 0,
        priorFailure: null,
        spent: { amount: 40, currency: 'CNY', unit: 'MICRO' },
        estimate: { amount: 20, currency: 'CNY', unit: 'MICRO' },
      }).status,
    ).toBe('REFUSED');

    // 3. 高影响链路含独立 review 最多允许 3 次调用，第 4 次拒绝
    expect(
      assessAttemptBudget({
        route: routeLimit,
        chain: highImpactChain,
        impact: 'highest',
        acceptedAtMs: 1000,
        nowMs: 5000,
        maxContextTokens: 3000,
        reservedOutputTokens: 400,
        inputTokens: 500,
        outputTokens: 200,
        priorChainInputTokens: 1200,
        priorChainOutputTokens: 400,
        priorChainCalls: 2,
        priorChainRetries: 0,
        taskAttempts: 0,
        priorFailure: null,
        spent: { amount: 60, currency: 'CNY', unit: 'MICRO' },
        estimate: { amount: 40, currency: 'CNY', unit: 'MICRO' },
      }),
    ).toEqual({ status: 'ALLOWED', timeoutMs: 4000 });

    expect(
      assessAttemptBudget({
        route: routeLimit,
        chain: highImpactChain,
        impact: 'highest',
        acceptedAtMs: 1000,
        nowMs: 5000,
        maxContextTokens: 3000,
        reservedOutputTokens: 400,
        inputTokens: 100,
        outputTokens: 100,
        priorChainInputTokens: 1500,
        priorChainOutputTokens: 500,
        priorChainCalls: 3,
        priorChainRetries: 0,
        taskAttempts: 0,
        priorFailure: null,
        spent: { amount: 60, currency: 'CNY', unit: 'MICRO' },
        estimate: { amount: 10, currency: 'CNY', unit: 'MICRO' },
      }).status,
    ).toBe('REFUSED');

    // 4. 整链仅允许 1 次已证明安全未发送的瞬时重试；UNKNOWN 失败或已重试过一次均拒绝
    expect(
      assessAttemptBudget({
        route: routeLimit,
        chain: highImpactChain,
        impact: 'highest',
        acceptedAtMs: 1000,
        nowMs: 4000,
        maxContextTokens: 3000,
        reservedOutputTokens: 400,
        inputTokens: 500,
        outputTokens: 200,
        priorChainInputTokens: 500,
        priorChainOutputTokens: 200,
        priorChainCalls: 1,
        priorChainRetries: 0,
        taskAttempts: 1,
        priorFailure: 'TRANSIENT_NOT_SENT',
        spent: { amount: 30, currency: 'CNY', unit: 'MICRO' },
        estimate: { amount: 30, currency: 'CNY', unit: 'MICRO' },
      }).status,
    ).toBe('ALLOWED');

    expect(
      assessAttemptBudget({
        route: routeLimit,
        chain: highImpactChain,
        impact: 'highest',
        acceptedAtMs: 1000,
        nowMs: 4000,
        maxContextTokens: 3000,
        reservedOutputTokens: 400,
        inputTokens: 500,
        outputTokens: 200,
        priorChainInputTokens: 500,
        priorChainOutputTokens: 200,
        priorChainCalls: 1,
        priorChainRetries: 0,
        taskAttempts: 1,
        priorFailure: 'UNKNOWN',
        spent: { amount: 30, currency: 'CNY', unit: 'MICRO' },
        estimate: { amount: 30, currency: 'CNY', unit: 'MICRO' },
      }).status,
    ).toBe('REFUSED');

    // 5. 未知成本（null）不可当作 0，必须拒绝
    expect(
      assessAttemptBudget({
        route: routeLimit,
        chain: ordinaryChain,
        impact: 'ordinary',
        acceptedAtMs: 1000,
        nowMs: 2000,
        maxContextTokens: 3000,
        reservedOutputTokens: 400,
        inputTokens: 500,
        outputTokens: 200,
        priorChainInputTokens: 0,
        priorChainOutputTokens: 0,
        priorChainCalls: 0,
        priorChainRetries: 0,
        taskAttempts: 0,
        priorFailure: null,
        spent: null,
        estimate: { amount: 20, currency: 'CNY', unit: 'MICRO' },
      }).status,
    ).toBe('REFUSED');
  });
});

describe('Audit 2 behavioral regressions (MAJOR-01 to MAJOR-04)', () => {
  it('MAJOR-01: rejects invented AUTHENTIC_031_EXECUTION proof, mismatched consent subject, unbound source refs, and clarification intent expansion', () => {
    // 1. 任意非空字符串 executionProofId 不得将受控夹具提升为 AUTHENTIC_031_EXECUTION
    const fabricatedAuthentic = evaluateDecisionAdmissibility(
      makeDecisionInput({
        execution: {
          status: 'SUCCESS',
          result: makeExecutionResult(),
          executionAuthenticity: {
            origin: 'AUTHENTIC_031_EXECUTION',
            executionProofId: 'invented-proof',
          },
        },
      }),
    );
    expect(fabricatedAuthentic.status).not.toBe('ELIGIBLE');
    expect(fabricatedAuthentic.responseDispatchAllowed).toBe(false);

    // 2. consent.subjectPersonId 为无关人员时必须拒绝
    const wrongConsentSubject = evaluateDecisionAdmissibility(
      makeDecisionInput({
        consent: {
          status: 'GRANTED',
          consentVersion: 'consent-v1',
          purpose: 'FAMILY_MANAGEMENT',
          scopeCovered: true,
          subjectPersonId: randomUUID(),
        },
      }),
    );
    expect(wrongConsentSubject.status).toBe('DENIED');

    // 3. authorizedSourceRefs 与 boundRequest.sources 不一致时必须拒绝
    const extraSource = { id: randomUUID(), version: 'source-v9' } as const;
    const unboundSourceDecision = evaluateDecisionAdmissibility(
      makeDecisionInput({
        authorizedSourceRefs: [SOURCE_REF, extraSource],
      }),
    );
    expect(unboundSourceDecision.status).not.toBe('ELIGIBLE');

    // 4. BOUNDED_CLARIFICATION 不得暴露非澄清意图 explain_approved_knowledge
    const clarification = evaluateDecisionAdmissibility(
      makeDecisionInput({
        execution: {
          status: 'SUCCESS',
          result: makeExecutionResult({
            candidate_action: 'ask_clarification',
            missing_evidence: ['sleep_schedule'],
            response_policy: { mode: 'ask_one_question', streaming_allowed: true },
          }),
          executionAuthenticity: { origin: 'SYNTHETIC_FIXTURE', executionProofId: 'proof-clarify' },
        },
      }),
    );
    expect(clarification.status).toBe('ELIGIBLE');
    if (clarification.status === 'ELIGIBLE') {
      expect(clarification.decisionKind).toBe('BOUNDED_CLARIFICATION');
      expect(clarification.allowedResponseIntents).toEqual(['ask_one_question']);
      expect(clarification.allowedResponseIntents).not.toContain('explain_approved_knowledge');
    }
  });

  it('MAJOR-02: rejects substituted STREAM_SAFE binding, expanded intents/audience, synchronized stale versions, stage mismatch, and drifted sessionEpoch', () => {
    const highImpactDecision = getEligibleDecision({
      taskPolicy: {
        active: true,
        taskName: 'explain_formulation',
        taskRole: 'consultation_normal',
        taskOwnerVersion: 'task-owner-v1',
        policyVersion: 'policy-v1',
        scenePackageVersion: 'scene-pkg-v1',
        allowedActions: ['continue_assessment'],
        clarificationActions: [],
        allowClarificationOnUnclear: false,
        allowedResponseIntents: ['explain_approved_knowledge'],
        allowedAudience: ['GUARDIAN'],
        impactLevel: 'high_impact',
        streamingAllowed: false,
        mandatoryEvidenceMet: true,
        requireExplicitClarificationSignal: true,
      },
    });
    const ordinaryDecision = getEligibleDecision();
    const sinkEmit = vi.fn();

    // 1. 高影响 Decision 替换传入 STREAM_SAFE binding 必须阻断
    const baseHighImpact = makeReleaseInput(highImpactDecision, {
      stage: 'FULL_BUFFER_FINAL',
      completeness: 'FULL_RESPONSE',
    });
    const downgradedHighImpact = releaseUnitToTestSink(
      {
        ...baseHighImpact,
        binding: { ...baseHighImpact.binding, release_mode: 'STREAM_SAFE' },
        response: {
          ...baseHighImpact.response,
          stage: 'STREAM_UNIT',
          completeness: 'COMPLETE_SEMANTIC_UNIT',
        },
      },
      { emit: sinkEmit },
    );
    expect(downgradedHighImpact.outcome).toBe('BLOCKED');
    expect(sinkEmit).not.toHaveBeenCalled();

    // 2. 扩大 binding.allowed_response_intents 与 allowed_audience 到未授权外部值必须阻断
    const baseOrdinary = makeReleaseInput(ordinaryDecision, { referencedSourceIds: [] });
    const expandedScope = releaseUnitToTestSink(
      {
        ...baseOrdinary,
        binding: {
          ...baseOrdinary.binding,
          allowed_response_intents: ['unapproved_intent'],
          allowed_audience: ['EXTERNAL_USER'],
        },
        response: {
          ...baseOrdinary.response,
          intent: 'unapproved_intent',
          targetAudience: ['EXTERNAL_USER'],
        },
      },
      { emit: sinkEmit },
    );
    expect(expandedScope.outcome).toBe('BLOCKED');
    expect(sinkEmit).not.toHaveBeenCalled();

    // 3. 保留旧 Decision pins 并同步篡改 currentAuthority + binding 版本（含 review.policyVersion）必须识别 STALE 并阻断
    const syncedStale = releaseUnitToTestSink(
      {
        ...baseOrdinary,
        binding: {
          ...baseOrdinary.binding,
          case_version: 99,
          context_revision: 'context-v99',
          consent_version: 'consent-v99',
          policy_version: 'policy-v99',
          package_version: 'scene-pkg-v99',
        },
        currentAuthority: {
          ...baseOrdinary.currentAuthority,
          caseVersion: 99,
          contextRevision: 'context-v99',
          consentVersion: 'consent-v99',
          policyVersion: 'policy-v99',
          packageVersion: 'scene-pkg-v99',
        },
        reviewOutcome: baseOrdinary.reviewOutcome
          ? { ...baseOrdinary.reviewOutcome, policyVersion: 'policy-v99' }
          : null,
      },
      { emit: sinkEmit },
    );
    expect(syncedStale.outcome).not.toBe('EMIT_ALLOWED');
    expect(sinkEmit).not.toHaveBeenCalled();

    // 4. STREAM_SAFE 下传入 FULL_BUFFER_FINAL 必须拒绝（mode/stage 一致性）
    const stageMismatch = releaseUnitToTestSink(
      {
        ...baseOrdinary,
        response: {
          ...baseOrdinary.response,
          stage: 'FULL_BUFFER_FINAL',
          completeness: 'COMPLETE_SEMANTIC_UNIT',
        },
      },
      { emit: sinkEmit },
    );
    expect(stageMismatch.outcome).toBe('BLOCKED');
    expect(sinkEmit).not.toHaveBeenCalled();

    // 5. sessionEpoch 变更不得继续放行
    const epochDrift = releaseUnitToTestSink(
      {
        ...baseOrdinary,
        currentAuthority: {
          ...baseOrdinary.currentAuthority,
          sessionEpoch: 2,
        },
      },
      { emit: sinkEmit },
    );
    expect(epochDrift.outcome).toBe('STALE');
    expect(sinkEmit).not.toHaveBeenCalled();
  });

  it('MAJOR-03: binds evaluation.policyVersion, featureCode, validity window, and distinct Response model label provenance', () => {
    const decision = getEligibleDecision();
    const sinkEmit = vi.fn();
    const base = makeReleaseInput(decision);

    // 1. evaluation.policyVersion 被篡改为 99，外层仍写 "1" -> 必须阻断
    const mismatchedEvalVersion = releaseUnitToTestSink(
      {
        ...base,
        currentAuthority: {
          ...base.currentAuthority,
          compliance: {
            ...base.currentAuthority.compliance!,
            evaluation: {
              ...base.currentAuthority.compliance!.evaluation,
              policyVersion: 99,
            },
          },
        },
      },
      { emit: sinkEmit },
    );
    expect(mismatchedEvalVersion.outcome).not.toBe('EMIT_ALLOWED');
    expect(sinkEmit).not.toHaveBeenCalled();

    // 2. evaluation.featureCode 与声明 featureCode 不一致（如 A4003 冒用其他 feature 结果）-> 必须阻断
    const mismatchedFeature = releaseUnitToTestSink(
      {
        ...base,
        currentAuthority: {
          ...base.currentAuthority,
          compliance: {
            ...base.currentAuthority.compliance!,
            featureCode: A4003_DESCRIPTOR.featureCode,
            sessionMode: 'SIMULATION',
          },
        },
      },
      { emit: sinkEmit },
    );
    expect(mismatchedFeature.outcome).toBe('BLOCKED');
    expect(sinkEmit).not.toHaveBeenCalled();

    // 3. evaluation.effectiveUntil 已过期 -> 必须阻断
    const expiredCompliance = releaseUnitToTestSink(
      {
        ...base,
        currentAuthority: {
          ...base.currentAuthority,
          compliance: {
            ...base.currentAuthority.compliance!,
            evaluation: {
              ...base.currentAuthority.compliance!.evaluation,
              effectiveUntil: '2026-12-06T08:00:00.000Z',
            },
          },
        },
      },
      { emit: sinkEmit },
    );
    expect(expiredCompliance.outcome).not.toBe('EMIT_ALLOWED');
    expect(sinkEmit).not.toHaveBeenCalled();

    // 4. 正向边界：Response 独立模型不同于 Decision 模型时，双方均具备有效身份与标签绑定即可合法放行
    const distinctResponseModelInput = makeReleaseInput(decision);
    const distinctOutcome = releaseUnitToTestSink(
      {
        ...distinctResponseModelInput,
        response: {
          ...distinctResponseModelInput.response,
          responseModel: {
            provider: 'controlled-provider-2',
            modelId: 'controlled-response-model',
            modelRevision: 'resp-model-r2',
            modelRouteVersion: 'route-v1',
          },
        },
        currentAuthority: {
          ...distinctResponseModelInput.currentAuthority,
          compliance: {
            ...distinctResponseModelInput.currentAuthority.compliance!,
            generatedContentLabelRecord: {
              ...distinctResponseModelInput.currentAuthority.compliance!.generatedContentLabelRecord!,
              responseId: distinctResponseModelInput.response.responseId,
              modelId: 'controlled-response-model',
              modelRevision: 'resp-model-r2',
            },
          },
        },
      },
      { emit: sinkEmit },
    );
    expect(distinctOutcome.outcome).toBe('EMIT_ALLOWED');
    expect(sinkEmit).toHaveBeenCalledTimes(1);
  });

  it('MAJOR-04: rejects revoked RAG fallback via disclosedSourceRefs and rejects inconsistent priorEmittedUnits history', () => {
    const decision = getEligibleDecision();
    const sinkEmit = vi.fn();
    const base = makeReleaseInput(decision);

    // 1. 已知 RAG 来源从 currentRagAllowSet 移除后，仅通过 disclosedSourceRefs 披露不得回退放行
    const revokedRagFallback = releaseUnitToTestSink(
      {
        ...base,
        response: {
          ...base.response,
          referencedSourceIds: [],
          disclosedSourceRefs: [{ id: SOURCE_ID, version: 'source-v1', reason: 'PARAPHRASE' }],
        },
        currentAuthority: {
          ...base.currentAuthority,
          currentRagAllowSet: [],
        },
      },
      { emit: sinkEmit },
    );
    expect(revokedRagFallback.outcome).toBe('BLOCKED');
    expect(sinkEmit).not.toHaveBeenCalled();

    // 2. priorEmittedUnits 存在跳跃 unitIndex=55 与假 contentDigest="not-a-hash" 时必须拒绝
    const prefixText = 'Prior.';
    const forgedHistory = releaseUnitToTestSink(
      {
        ...base,
        response: {
          ...base.response,
          unitId: 'unit-1',
          unitIndex: 1,
          cumulativePrefix: prefixText,
        },
        reviewOutcome: base.reviewOutcome
          ? {
              ...base.reviewOutcome,
              cumulativePrefixDigest: sha256(prefixText),
            }
          : null,
        priorEmittedUnits: [
          {
            runId: decision.runId,
            responseId: base.response.responseId,
            unitId: 'bogus',
            unitIndex: 55,
            content: prefixText,
            contentDigest: 'not-a-hash',
          },
        ],
      },
      { emit: sinkEmit },
    );
    expect(forgedHistory.outcome).toBe('BLOCKED');
    expect(sinkEmit).not.toHaveBeenCalled();
  });

  it('MAJOR-01..04 positive & negative subcases: proofBinding, alternate scoped intents, obligation downgrade, separate consent obligation, non-RAG current sources, sequential history & review bindings', () => {
    // 1. MAJOR-01 正反例：proofBinding 精确绑定 request/candidate/revision，且支持不同受控同意主体及 owner 授权的多意图范围
    const baseReq = makeBaseRequest();
    const validCand = makeCandidate();
    const reqDigest = sha256(JSON.stringify(baseReq));
    const candDigest = sha256(JSON.stringify({ candidate: validCand, sourceRefs: [SOURCE_REF] }));

    const validBoundProof = evaluateDecisionAdmissibility(
      makeDecisionInput({
        expectedConsentSubjectPersonId: CHILD_PERSON_ID,
        consent: {
          status: 'GRANTED',
          consentVersion: 'consent-v1',
          purpose: 'FAMILY_MANAGEMENT',
          scopeCovered: true,
          subjectPersonId: CHILD_PERSON_ID,
        },
        execution: {
          status: 'SUCCESS',
          result: makeExecutionResult(),
          executionAuthenticity: {
            origin: 'SYNTHETIC_FIXTURE',
            executionProofId: 'fixture-bound-1',
            proofBinding: {
              requestDigest: reqDigest,
              candidateDigest: candDigest,
              caseVersion: 3,
              inputRevision: 2,
              contextRevision: 'context-v2',
              policyVersion: 'policy-v1',
              scenePackageVersion: 'scene-pkg-v1',
            },
          },
        },
        taskPolicy: {
          active: true,
          taskName: 'explain_formulation',
          taskRole: 'consultation_normal',
          taskOwnerVersion: 'task-owner-v1',
          policyVersion: 'policy-v1',
          scenePackageVersion: 'scene-pkg-v1',
          allowedActions: ['continue_assessment', 'ask_clarification'],
          clarificationActions: ['ask_clarification'],
          allowClarificationOnUnclear: true,
          allowedResponseIntents: ['explain_approved_knowledge', 'ask_one_question'],
          actionResponseIntents: {
            continue_assessment: ['explain_approved_knowledge', 'ask_one_question'],
          },
          allowedAudience: ['GUARDIAN'],
          impactLevel: 'ordinary',
          streamingAllowed: true,
          mandatoryEvidenceMet: true,
          requireExplicitClarificationSignal: true,
        },
      }),
    );
    expect(validBoundProof.status).toBe('ELIGIBLE');
    if (validBoundProof.status === 'ELIGIBLE') {
      expect(validBoundProof.allowedResponseIntents).toEqual(['explain_approved_knowledge', 'ask_one_question']);
    }

    const tamperedProofBinding = evaluateDecisionAdmissibility(
      makeDecisionInput({
        execution: {
          status: 'SUCCESS',
          result: makeExecutionResult(),
          executionAuthenticity: {
            origin: 'SYNTHETIC_FIXTURE',
            executionProofId: 'fixture-bound-bad',
            proofBinding: {
              requestDigest: sha256('tampered-request'),
              candidateDigest: candDigest,
              caseVersion: 3,
            },
          },
        },
      }),
    );
    expect(tamperedProofBinding).toMatchObject({ status: 'DENIED', reasonCode: 'EXECUTION_PROOF_BINDING_MISMATCH' });

    const badRequiredSource = evaluateDecisionAdmissibility(
      makeDecisionInput({
        requiredSourceRefs: [{ id: randomUUID(), version: 'source-v1' }],
      }),
    );
    expect(badRequiredSource).toMatchObject({ status: 'STALE', reasonCode: 'BOUND_SOURCE_REFS_MISMATCH' });

    // 2. MAJOR-02/03 负例：binding 降低 obligation、收窄后政策不匹配、未显式设置 separateConsentRequired 但义务含 REQUIRE_SEPARATE_CONSENT、responseModel 不匹配
    const decision = getEligibleDecision();
    const sinkEmit = vi.fn();
    const base = makeReleaseInput(decision);

    const loweredObligationBinding = releaseUnitToTestSink(
      {
        ...base,
        binding: { ...base.binding, generated_content_label_required: false },
      },
      { emit: sinkEmit },
    );
    expect(loweredObligationBinding).toMatchObject({
      outcome: 'BLOCKED',
      reasonCode: 'RELEASE_BINDING_OBLIGATION_DOWNGRADED',
      emitted: false,
    });

    const narrowedAuthorityPolicy = releaseUnitToTestSink(
      {
        ...base,
        currentAuthority: {
          ...base.currentAuthority,
          policyStreamingAllowed: false,
        },
      },
      { emit: sinkEmit },
    );
    expect(narrowedAuthorityPolicy).toMatchObject({
      outcome: 'BLOCKED',
      reasonCode: 'RELEASE_MODE_STREAMING_NOT_PERMITTED',
      emitted: false,
    });

    const unfulfilledSeparateConsentObligation = releaseUnitToTestSink(
      {
        ...base,
        currentAuthority: {
          ...base.currentAuthority,
          separateConsentRequired: false,
          separateConsentGranted: false,
          compliance: {
            ...base.currentAuthority.compliance!,
            evaluation: {
              ...base.currentAuthority.compliance!.evaluation,
              obligations: [
                ...base.currentAuthority.compliance!.evaluation.obligations,
                'REQUIRE_SEPARATE_CONSENT',
              ],
            },
          },
        },
      },
      { emit: sinkEmit },
    );
    expect(unfulfilledSeparateConsentObligation).toMatchObject({
      outcome: 'BLOCKED',
      reasonCode: 'SEPARATE_CONSENT_REQUIRED',
      emitted: false,
    });

    const mismatchedResponseModelLabel = releaseUnitToTestSink(
      {
        ...base,
        response: {
          ...base.response,
          responseModel: {
            provider: 'controlled-provider',
            modelId: 'controlled-response-model',
            modelRevision: 'resp-model-r2',
            modelRouteVersion: 'route-v1',
          },
        },
      },
      { emit: sinkEmit },
    );
    expect(mismatchedResponseModelLabel).toMatchObject({
      outcome: 'BLOCKED',
      reasonCode: 'GENERATED_CONTENT_LABEL_PROOF_MISSING',
      emitted: false,
    });

    const validDistinctResponseModel = releaseUnitToTestSink(
      {
        ...base,
        response: {
          ...base.response,
          responseModel: {
            provider: 'controlled-provider',
            modelId: 'controlled-response-model',
            modelRevision: 'resp-model-r2',
            modelRouteVersion: 'route-v1',
          },
        },
        currentAuthority: {
          ...base.currentAuthority,
          compliance: {
            ...base.currentAuthority.compliance!,
            generatedContentLabelRecord: {
              ...base.currentAuthority.compliance!.generatedContentLabelRecord!,
              responseId: base.response.responseId,
              modelId: 'controlled-response-model',
              modelRevision: 'resp-model-r2',
            },
          },
        },
      },
      { emit: sinkEmit },
    );
    expect(validDistinctResponseModel).toMatchObject({ outcome: 'EMIT_ALLOWED', emitted: true });
    expect(sinkEmit).toHaveBeenCalledTimes(1);

    // 3. MAJOR-04 正反例：合法现行非 RAG 来源披露放行 vs 仅 PROCESS_ONLY 阻断；合法连续历史放行 vs 跨 run/错 review 绑定拒绝
    const nonRagId = randomUUID();
    const nonRagAllowed = releaseUnitToTestSink(
      {
        ...base,
        response: {
          ...base.response,
          referencedSourceIds: [],
          disclosedSourceRefs: [{ id: nonRagId, version: 'fact-v1', reason: 'PARAPHRASE' }],
        },
        currentAuthority: {
          ...base.currentAuthority,
          currentNonRagSources: [
            {
              id: nonRagId,
              version: 'fact-v1',
              state: 'CURRENT',
              ageAndStageApplicable: true,
              allowedUse: 'PROCESS_AND_DISCLOSE',
              disclosableToAudiences: ['GUARDIAN'],
            },
          ],
        },
      },
      { emit: sinkEmit },
    );
    expect(nonRagAllowed).toMatchObject({ outcome: 'EMIT_ALLOWED', emitted: true });
    expect(sinkEmit).toHaveBeenCalledTimes(2);

    const unit0Content = '第一段已验证内容。';
    const unit1Content = '第二段已验证内容。';
    const validSequentialInput = makeReleaseInput(decision, {
      content: unit1Content,
      cumulativePrefix: unit0Content,
      priorEmittedUnits: [
        {
          runId: decision.runId,
          responseId: `resp_${sha256(`${decision.decisionId}:1`)}`,
          unitId: 'unit-0',
          unitIndex: 0,
          content: unit0Content,
          contentDigest: sha256(unit0Content),
        },
      ],
    });
    const validSequential = releaseUnitToTestSink(validSequentialInput, { emit: sinkEmit });
    expect(validSequential).toMatchObject({ outcome: 'EMIT_ALLOWED', emitted: true });
    expect(sinkEmit).toHaveBeenCalledTimes(3);

    const crossRunHistory = releaseUnitToTestSink(
      {
        ...validSequentialInput,
        priorEmittedUnits: [
          {
            ...validSequentialInput.priorEmittedUnits[0]!,
            runId: randomUUID(),
          },
        ],
      },
      { emit: sinkEmit },
    );
    expect(crossRunHistory).toMatchObject({
      outcome: 'BLOCKED',
      reasonCode: 'PRIOR_EMISSION_HISTORY_INVALID',
      emitted: false,
    });

    const wrongDecisionReview = releaseUnitToTestSink(
      {
        ...validSequentialInput,
        reviewOutcome: {
          ...validSequentialInput.reviewOutcome!,
          decisionId: 'dec_other',
        },
      },
      { emit: sinkEmit },
    );
    expect(wrongDecisionReview).toMatchObject({
      outcome: 'BLOCKED',
      reasonCode: 'INDEPENDENT_REVIEW_MISSING_OR_MISMATCHED',
      emitted: false,
    });

    const wrongIntentReview = releaseUnitToTestSink(
      {
        ...validSequentialInput,
        reviewOutcome: {
          ...validSequentialInput.reviewOutcome!,
          reviewedIntent: 'ask_one_question',
        },
      },
      { emit: sinkEmit },
    );
    expect(wrongIntentReview).toMatchObject({
      outcome: 'BLOCKED',
      reasonCode: 'INDEPENDENT_REVIEW_MISSING_OR_MISMATCHED',
      emitted: false,
    });

    const wrongAudienceReview = releaseUnitToTestSink(
      {
        ...validSequentialInput,
        reviewOutcome: {
          ...validSequentialInput.reviewOutcome!,
          reviewedAudience: ['CHILD'],
        },
      },
      { emit: sinkEmit },
    );
    expect(wrongAudienceReview).toMatchObject({
      outcome: 'BLOCKED',
      reasonCode: 'INDEPENDENT_REVIEW_MISSING_OR_MISMATCHED',
      emitted: false,
    });
    expect(sinkEmit).toHaveBeenCalledTimes(3);
  });
});

describe('Bounded re-audit residual failures (MAJOR-02, MAJOR-03, MAJOR-04)', () => {
  it('Residual MAJOR-02: blocks STREAM_SAFE when currentAuthority omits explicit streaming/impact/channel authorization after buffered derivation', () => {
    const decision = getEligibleDecision();
    const sinkEmit = vi.fn();

    const bufferedBinding = deriveReleaseBinding({
      decision,
      authorizationDecision: 'ALLOW',
      safetyDecision: makeSafetyAllow(3),
      safetyStatus: 'OPEN',
      policy: {
        active: true,
        policyVersion: 'policy-v1',
        packageVersion: 'scene-pkg-v1',
        impactLevel: 'ordinary',
        streamingAllowed: true,
        allowedResponseIntents: ['explain_approved_knowledge'],
        allowedAudience: ['GUARDIAN'],
      },
      compliance: {
        compliancePolicyVersion: '1',
        evaluation: makeComplianceEvaluation(),
        supportedObligations: DEFAULT_SUPPORTED_OBLIGATIONS,
        ageBand: 'ADULT',
        minorMode: false,
      },
      caseVersion: 3,
      contextRevision: 'context-v2',
      consentVersion: 'consent-v1',
      channelSupportsStreaming: false,
    });
    expect(bufferedBinding.status).toBe('BOUND');
    if (bufferedBinding.status !== 'BOUND') return;
    expect(bufferedBinding.binding.release_mode).toBe('BUFFERED_REVIEW');

    const base = makeReleaseInput(decision);
    const {
      policyImpactLevel: _omitImpact,
      policyStreamingAllowed: _omitPolicyStream,
      channelSupportsStreaming: _omitChannelStream,
      ...authorityWithoutExplicitStreamProof
    } = base.currentAuthority as typeof base.currentAuthority & {
      policyImpactLevel?: 'ordinary' | 'high_impact';
      policyStreamingAllowed?: boolean;
      channelSupportsStreaming?: boolean;
    };

    const substitutedStream = releaseUnitToTestSink(
      {
        ...base,
        binding: { ...bufferedBinding.binding, release_mode: 'STREAM_SAFE' },
        response: {
          ...base.response,
          stage: 'STREAM_UNIT',
          completeness: 'COMPLETE_SEMANTIC_UNIT',
        },
        currentAuthority: authorityWithoutExplicitStreamProof,
      },
      { emit: sinkEmit },
    );
    expect(substitutedStream.outcome).toBe('BLOCKED');
    expect(substitutedStream.emitted).toBe(false);
    expect(sinkEmit).not.toHaveBeenCalled();
  });

  it('Residual MAJOR-03 (case 1): blocks required label when response.responseModel is missing even if label uses arbitrary pinned model', () => {
    const decision = getEligibleDecision();
    const sinkEmit = vi.fn();
    const base = makeReleaseInput(decision);
    const { responseModel: _omitResponseModel, ...responseWithoutModel } = base.response;

    const missingResponseModel = releaseUnitToTestSink(
      {
        ...base,
        response: responseWithoutModel,
        currentAuthority: {
          ...base.currentAuthority,
          compliance: {
            ...base.currentAuthority.compliance!,
            generatedContentLabelRecord: {
              ...base.currentAuthority.compliance!.generatedContentLabelRecord!,
              responseId: base.response.responseId,
              modelId: 'other-model',
              modelRevision: 'r99',
            },
          },
        },
      },
      { emit: sinkEmit },
    );
    expect(missingResponseModel.outcome).toBe('BLOCKED');
    expect(missingResponseModel.emitted).toBe(false);
    expect(sinkEmit).not.toHaveBeenCalled();
  });

  it('Residual MAJOR-03 (case 2): blocks required label when generatedContentLabelRecord.responseId is omitted', () => {
    const decision = getEligibleDecision();
    const sinkEmit = vi.fn();
    const base = makeReleaseInput(decision);
    const { responseId: _omitLabelResponseId, ...labelWithoutResponseId } =
      base.currentAuthority.compliance!.generatedContentLabelRecord!;

    const missingLabelResponseId = releaseUnitToTestSink(
      {
        ...base,
        response: {
          ...base.response,
          responseModel: {
            provider: 'controlled-provider',
            modelId: 'controlled-response-model',
            modelRevision: 'resp-model-r2',
            modelRouteVersion: 'route-v1',
          },
        },
        currentAuthority: {
          ...base.currentAuthority,
          compliance: {
            ...base.currentAuthority.compliance!,
            generatedContentLabelRecord: {
              ...labelWithoutResponseId,
              modelId: 'controlled-response-model',
              modelRevision: 'resp-model-r2',
            },
          },
        },
      },
      { emit: sinkEmit },
    );
    expect(missingLabelResponseId.outcome).toBe('BLOCKED');
    expect(missingLabelResponseId.emitted).toBe(false);
    expect(sinkEmit).not.toHaveBeenCalled();
  });

  it('Residual MAJOR-04: rejects v1->v2 Decision source version drift even when disclosed via disclosedSourceRefs with v2', () => {
    const decision = getEligibleDecision();
    const sinkEmit = vi.fn();
    const base = makeReleaseInput(decision);

    const driftedDisclosed = releaseUnitToTestSink(
      {
        ...base,
        response: {
          ...base.response,
          referencedSourceIds: [],
          disclosedSourceRefs: [{ id: SOURCE_ID, version: 'source-v2', reason: 'PARAPHRASE' }],
        },
        currentAuthority: {
          ...base.currentAuthority,
          currentRagAllowSet: [
            {
              id: SOURCE_ID,
              version: 'source-v2',
              state: 'CURRENT',
              ageAndStageApplicable: true,
              allowedUse: 'PROCESS_AND_DISCLOSE',
              disclosableToAudiences: ['GUARDIAN'],
            },
          ],
        },
      },
      { emit: sinkEmit },
    );
    expect(driftedDisclosed.outcome).toBe('STALE');
    expect(driftedDisclosed.reasonCode).toBe('SOURCE_VERSION_DRIFT');
    expect(driftedDisclosed.emitted).toBe(false);
    expect(sinkEmit).not.toHaveBeenCalled();
  });

  it('Additional invariant guards: missing scope authority, floating/mismatched responseModel route, and consistent non-RAG drift', () => {
    const decision = getEligibleDecision();
    const sinkEmit = vi.fn();
    const base = makeReleaseInput(decision);

    // 1. 缺失 policyAllowedResponseIntents / policyAllowedAudience 时不得放行
    const { policyAllowedResponseIntents: _omitIntents, ...withoutScopeIntents } = base.currentAuthority;
    expect(
      releaseUnitToTestSink(
        { ...base, currentAuthority: withoutScopeIntents },
        { emit: sinkEmit },
      ),
    ).toMatchObject({ outcome: 'BLOCKED', reasonCode: 'RELEASE_SCOPE_AUTHORITY_MISSING', emitted: false });

    // 2. responseModel 使用浮动版本 (latest) 或 route 版本不匹配时不得放行
    expect(
      releaseUnitToTestSink(
        {
          ...base,
          response: {
            ...base.response,
            responseModel: {
              provider: 'controlled-provider',
              modelId: 'controlled-model:latest',
              modelRevision: 'model-r1',
              modelRouteVersion: 'route-v1',
            },
          },
        },
        { emit: sinkEmit },
      ),
    ).toMatchObject({ outcome: 'BLOCKED', reasonCode: 'RESPONSE_MODEL_IDENTITY_MISSING', emitted: false });

    expect(
      releaseUnitToTestSink(
        {
          ...base,
          response: {
            ...base.response,
            responseModel: {
              provider: 'controlled-provider',
              modelId: 'controlled-model',
              modelRevision: 'model-r1',
              modelRouteVersion: 'route-v99',
            },
          },
        },
        { emit: sinkEmit },
      ),
    ).toMatchObject({ outcome: 'STALE', reasonCode: 'RESPONSE_MODEL_ROUTE_MISMATCH', emitted: false });

    // 3. 正向控制：非 RAG 来源与 Decision 绑定的非 RAG 同版本披露合法放行；若非 RAG 发生 v1->v2 漂移同样 STALE
    const nonRagDecision = getEligibleDecision({
      evidenceContext: {
        hasSourceConflict: false,
        unknownEvidenceCodes: [],
        conflictingSourceIds: [],
        sourcePolicies: [
          {
            id: SOURCE_ID,
            version: 'source-v1',
            sourceKind: 'DOMAIN_NON_RAG',
            state: 'CURRENT',
            allowedUse: 'PROCESS_AND_DISCLOSE',
            disclosableToAudiences: ['GUARDIAN'],
            ageAndStageApplicable: true,
            derivedFromCrossMember: false,
            factStatus: 'CONFIRMED_FACT',
          },
        ],
      },
    });
    const nonRagBase = makeReleaseInput(nonRagDecision, {
      referencedSourceIds: [],
      disclosedSourceRefs: [{ id: SOURCE_ID, version: 'source-v1', reason: 'PARAPHRASE' }],
    });
    const nonRagSameVersionAllowed = releaseUnitToTestSink(
      {
        ...nonRagBase,
        currentAuthority: {
          ...nonRagBase.currentAuthority,
          currentRagAllowSet: [],
          currentNonRagSources: [
            {
              id: SOURCE_ID,
              version: 'source-v1',
              state: 'CURRENT',
              ageAndStageApplicable: true,
              allowedUse: 'PROCESS_AND_DISCLOSE',
              disclosableToAudiences: ['GUARDIAN'],
            },
          ],
        },
      },
      { emit: sinkEmit },
    );
    expect(nonRagSameVersionAllowed).toMatchObject({ outcome: 'EMIT_ALLOWED', emitted: true });
    expect(sinkEmit).toHaveBeenCalledTimes(1);

    const nonRagDrifted = releaseUnitToTestSink(
      {
        ...nonRagBase,
        response: {
          ...nonRagBase.response,
          disclosedSourceRefs: [{ id: SOURCE_ID, version: 'source-v2', reason: 'PARAPHRASE' }],
        },
        currentAuthority: {
          ...nonRagBase.currentAuthority,
          currentRagAllowSet: [],
          currentNonRagSources: [
            {
              id: SOURCE_ID,
              version: 'source-v2',
              state: 'CURRENT',
              ageAndStageApplicable: true,
              allowedUse: 'PROCESS_AND_DISCLOSE',
              disclosableToAudiences: ['GUARDIAN'],
            },
          ],
        },
      },
      { emit: sinkEmit },
    );
    expect(nonRagDrifted).toMatchObject({
      outcome: 'STALE',
      reasonCode: 'SOURCE_VERSION_DRIFT',
      emitted: false,
    });
    expect(sinkEmit).toHaveBeenCalledTimes(1);
  });
});

describe('Post-merge P2 Decision source dependency revalidation', () => {
  type Authority = ReleaseEvaluationInput['currentAuthority'];
  type Source = Authority['currentRagAllowSet'][number];
  type Kind = 'PROFESSIONAL_RAG' | 'DOMAIN_NON_RAG';
  type Use = 'PROCESS_AND_DISCLOSE' | 'PROCESS_ONLY';
  const OPTIONAL_SOURCE_REF = { id: randomUUID(), version: 'optional-v1' } as const;

  function currentSource(overrides: Partial<Source> = {}): Source {
    return {
      ...SOURCE_REF,
      state: 'CURRENT',
      ageAndStageApplicable: true,
      allowedUse: 'PROCESS_AND_DISCLOSE',
      disclosableToAudiences: ['GUARDIAN'],
      ...overrides,
    };
  }

  function sourceAuthority(kind: Kind, sources: readonly Source[]): Partial<Authority> {
    return {
      currentRagAllowSet: kind === 'PROFESSIONAL_RAG' ? sources : [],
      currentNonRagSources: kind === 'DOMAIN_NON_RAG' ? sources : [],
    };
  }

  function dependencyDecision(
    kind: Kind = 'PROFESSIONAL_RAG',
    allowedUse: Use = 'PROCESS_AND_DISCLOSE',
    buffered = false,
    withUnusedOptional = false,
  ): EligibleDecision {
    const base = makeDecisionInput();
    const policy = {
      ...base.evidenceContext!.sourcePolicies[0]!,
      sourceKind: kind,
      allowedUse,
      disclosableToAudiences: allowedUse === 'PROCESS_ONLY' ? [] : ['GUARDIAN'],
    };
    const optional = OPTIONAL_SOURCE_REF;
    const request = makeBaseRequest({
      sources: withUnusedOptional ? [SOURCE_REF, optional] : [SOURCE_REF],
    });
    const decision = getEligibleDecision({
      proposedRequest: request,
      currentOwnerRequest: request,
      authorizedSourceRefs: request.sources,
      requiredSourceRefs: [SOURCE_REF],
      execution: {
        status: 'SUCCESS',
        result: makeExecutionResult({ response_policy: { mode: 'ask_one_question', streaming_allowed: !buffered } }),
        executionAuthenticity: { origin: 'SYNTHETIC_FIXTURE', executionProofId: 'proof-1' },
      },
      evidenceContext: {
        ...base.evidenceContext!,
        sourcePolicies: withUnusedOptional ? [policy, { ...policy, ...optional }] : [policy],
      },
      taskPolicy: buffered
        ? { ...base.taskPolicy!, impactLevel: 'high_impact', streamingAllowed: false }
        : base.taskPolicy,
    });
    expect(decision.effectiveSourceScopes).toHaveLength(1);
    expect(decision.effectiveSourceScopes[0]).toMatchObject({ ...SOURCE_REF, sourceKind: kind, allowedUse });
    return decision;
  }

  function streamFollowup(
    decision: EligibleDecision,
    before: Partial<Authority>,
    after: Partial<Authority>,
    responseOverrides: Partial<Pick<ReleaseEvaluationInput['response'], 'referencedSourceIds' | 'disclosedSourceRefs'>> = {},
  ) {
    const sinkEmit = vi.fn<Parameters<typeof releaseUnitToTestSink>[1]['emit']>();
    const firstInput = makeReleaseInput(decision, {
      content: '首个已核验单元。',
      intent: 'ask_one_question',
      referencedSourceIds: [],
      authorityOverrides: before,
    });
    const first = releaseUnitToTestSink(firstInput, { emit: sinkEmit });
    expect(first).toMatchObject({ outcome: 'EMIT_ALLOWED', emitted: true, recalled: false });
    expect(first.evaluation.releaseMode).toBe('STREAM_SAFE');
    expect(first.evaluation.releaseId).not.toBeNull();
    expect(first.evaluation.sourceRefs).toEqual([]);
    expect(sinkEmit).toHaveBeenCalledTimes(1);

    const { runId, responseId, unitId, content, contentDigest } = sinkEmit.mock.calls[0]![0];
    const prior = [{ runId, responseId, unitId, unitIndex: 0, content, contentDigest }];
    const nextInput = makeReleaseInput(decision, {
      content: '你愿意继续说说吗？',
      intent: 'ask_one_question',
      referencedSourceIds: [],
      cumulativePrefix: content,
      priorEmittedUnits: prior,
      authorityOverrides: { ...before, ...after },
      ...responseOverrides,
    });
    expect(nextInput.response.responseId).toBe(responseId);
    const result = releaseUnitToTestSink(nextInput, { emit: sinkEmit });
    expect(result.evaluation.priorEmittedUnits).toEqual(prior);
    expect(result.recalled).toBe(false);
    expect(result.evaluation.recalled).toBe(false);
    return { result, newSinkCalls: sinkEmit.mock.calls.length - 1 };
  }

  function bufferedFinal(decision: EligibleDecision, authority: Partial<Authority>) {
    const sinkEmit = vi.fn<Parameters<typeof releaseUnitToTestSink>[1]['emit']>();
    const input = makeReleaseInput(decision, {
      intent: 'ask_one_question',
      referencedSourceIds: [],
      authorityOverrides: authority,
      stage: 'FULL_BUFFER_FINAL',
      completeness: 'FULL_RESPONSE',
    });
    const result = releaseUnitToTestSink(input, { emit: sinkEmit });
    expect(result.evaluation.releaseMode).toBe('BUFFERED_REVIEW');
    expect(result.evaluation.priorEmittedUnits).toEqual([]);
    expect(result.recalled).toBe(false);
    return { result, newSinkCalls: sinkEmit.mock.calls.length };
  }

  function expectStopped(
    observed: ReturnType<typeof streamFollowup>,
    reasonCode: string,
    outcome: 'STALE' | 'BLOCKED' = 'STALE',
  ) {
    const { result, newSinkCalls } = observed;
    expect({
      outcome: result.outcome,
      reasonCode: result.reasonCode,
      emitted: result.emitted,
      releaseId: result.evaluation.releaseId,
      sourceRefs: result.evaluation.sourceRefs,
      newSinkCalls,
    }).toEqual({ outcome, reasonCode, emitted: false, releaseId: null, sourceRefs: [], newSinkCalls: 0 });
  }

  function expectAllowed(observed: ReturnType<typeof streamFollowup>) {
    expect(observed.result).toMatchObject({ outcome: 'EMIT_ALLOWED', emitted: true, recalled: false });
    expect(observed.result.evaluation.releaseId).not.toBeNull();
    expect(observed.result.evaluation.sourceRefs).toEqual([]);
    expect(observed.newSinkCalls).toBe(1);
  }

  const rag = (sources: readonly Source[] = [currentSource()]) => sourceAuthority('PROFESSIONAL_RAG', sources);
  const nonRag = (sources: readonly Source[] = [currentSource()]) => sourceAuthority('DOMAIN_NON_RAG', sources);

  it('P2 RED 01: stops a later unit when its Decision RAG dependency is deleted', () => {
    const decision = dependencyDecision();
    expectStopped(streamFollowup(decision, rag(), rag([])), 'SOURCE_CORRECTED_OR_DELETED');
    // A different current source collection cannot substitute for a known RAG dependency.
    expectStopped(streamFollowup(decision, rag(), nonRag()), 'SOURCE_CORRECTED_OR_DELETED');
  });

  it('P2 RED 02: stops a later unit when its Decision dependency is suspended', () => {
    expectStopped(streamFollowup(dependencyDecision(), rag(), rag([currentSource({ state: 'SUSPENDED' })])),
      'SOURCE_NOT_CURRENT_OR_INAPPLICABLE');
  });

  it('P2 RED 03: stops a later unit when its Decision dependency is retired', () => {
    expectStopped(streamFollowup(dependencyDecision(), rag(), rag([currentSource({ state: 'RETIRED' })])),
      'SOURCE_NOT_CURRENT_OR_INAPPLICABLE');
  });

  it('P2 RED 04: stops a later unit when its Decision dependency version drifts', () => {
    expectStopped(streamFollowup(dependencyDecision(), rag(), rag([currentSource({ version: 'source-v2' })])),
      'SOURCE_VERSION_DRIFT');
  });

  it('P2 RED 05: stops a later unit when its Decision dependency processing permission is revoked', () => {
    expectStopped(streamFollowup(dependencyDecision(), rag(), rag([currentSource({ allowedUse: 'FORBIDDEN' })])),
      'SOURCE_NOT_CURRENT_OR_INAPPLICABLE');
  });

  it('P2 RED 06: stops a later unit when its Decision dependency is no longer age-stage applicable', () => {
    expectStopped(streamFollowup(dependencyDecision(), rag(), rag([currentSource({ ageAndStageApplicable: false })])),
      'SOURCE_NOT_CURRENT_OR_INAPPLICABLE');
  });

  it('P2 RED 07: stops a later unit when its Decision non-RAG dependency is deleted', () => {
    const decision = dependencyDecision('DOMAIN_NON_RAG');
    expectStopped(streamFollowup(decision, nonRag(), nonRag([])), 'SOURCE_CORRECTED_OR_DELETED');
    expectStopped(streamFollowup(decision, nonRag(), rag()), 'SOURCE_CORRECTED_OR_DELETED');
  });

  it('P2 RED 08: stops a full buffered response when its Decision dependency is deleted', () => {
    expectStopped(bufferedFinal(dependencyDecision('PROFESSIONAL_RAG', 'PROCESS_AND_DISCLOSE', true), rag([])),
      'SOURCE_CORRECTED_OR_DELETED');
  });

  it('P2 CONTROL 01: current Decision dependency permits a non-disclosing later unit', () => {
    expectAllowed(streamFollowup(dependencyDecision(), rag(), rag()));
  });

  it('P2 CONTROL 02: PROCESS_ONLY permits a non-disclosing later unit', () => {
    const processOnly = rag([currentSource({ allowedUse: 'PROCESS_ONLY', disclosableToAudiences: [] })]);
    expectAllowed(streamFollowup(dependencyDecision('PROFESSIONAL_RAG', 'PROCESS_ONLY'), processOnly, processOnly));
    expectAllowed(streamFollowup(dependencyDecision(), rag(), processOnly));
  });

  it('P2 CONTROL 03: loss of an unused optional authorized source does not block release', () => {
    const decision = dependencyDecision('PROFESSIONAL_RAG', 'PROCESS_AND_DISCLOSE', false, true);
    // The optional source is in the actual authorized request, but absent from effectiveSourceScopes.
    expectAllowed(streamFollowup(decision, rag([currentSource(), currentSource(OPTIONAL_SOURCE_REF)]), rag()));
  });

  it('P2 CONTROL 04: an explicitly referenced drifting source remains stale', () => {
    expectStopped(streamFollowup(dependencyDecision(), rag(), rag([currentSource({ version: 'source-v2' })]),
      { referencedSourceIds: [SOURCE_ID] }), 'SOURCE_VERSION_DRIFT');
  });

  it('P2 CONTROL 05: explicit PROCESS_ONLY disclosure remains blocked', () => {
    const processOnly = rag([currentSource({ allowedUse: 'PROCESS_ONLY', disclosableToAudiences: [] })]);
    expectStopped(streamFollowup(dependencyDecision('PROFESSIONAL_RAG', 'PROCESS_ONLY'), processOnly, processOnly,
      { disclosedSourceRefs: [{ ...SOURCE_REF, reason: 'PARAPHRASE' }] }), 'SOURCE_DISCLOSURE_PROHIBITED', 'BLOCKED');
  });

  it('P2 CONTROL 06: an explicitly stale run remains stale after source deletion', () => {
    expectStopped(streamFollowup(dependencyDecision(), rag(), {
      ...rag([]),
      runStatus: 'STALE',
      interruptionCause: 'SOURCE_CORRECTED_OR_DELETED',
    }), 'SOURCE_CORRECTED_OR_DELETED');
  });

  it('P2 CONTROL 07: a current Decision dependency permits a full buffered response', () => {
    expectAllowed(bufferedFinal(dependencyDecision('PROFESSIONAL_RAG', 'PROCESS_AND_DISCLOSE', true), rag()));
  });
});
