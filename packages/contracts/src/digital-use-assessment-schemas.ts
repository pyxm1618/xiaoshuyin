import { z } from 'zod';
import { FamilyAllianceReachableNode, FamilyAllianceTargetItemProjection } from './family-alliance-schemas.js';

export const UnresolvedState = z.enum([
  'UNKNOWN', 'NOT_COLLECTED', 'DECLINED', 'NOT_APPLICABLE',
]);

const Known01002 = z.strictObject({
  state: z.literal('KNOWN'),
  selections: z.array(z.enum(['A', 'B', 'C', 'D', 'E', 'F']))
    .min(1)
    .max(2)
    .refine((values) => new Set(values).size === values.length)
    .meta({ uniqueItems: true }),
});
export const Assessment01002Answer = z.union([
  Known01002,
  z.strictObject({ state: UnresolvedState }),
]);

export const Assessment01003Answer = z.union([
  z.strictObject({
    state: z.literal('KNOWN'),
    selection: z.enum(['A', 'B', 'C', 'D', 'E', 'F']),
  }),
  z.strictObject({ state: UnresolvedState }),
]);

export const DurationAnswer = z.union([
  z.strictObject({
    state: z.literal('KNOWN'),
    minutesPerDay: z.number().finite().min(0).max(1440),
    certainty: z.enum(['EXACT', 'ESTIMATE']),
  }),
  z.strictObject({ state: UnresolvedState }),
]);

const ImpactAnswer = z.union([
  z.strictObject({ state: z.literal('KNOWN'), impacted: z.boolean() }),
  z.strictObject({ state: UnresolvedState }),
]);

/** Existing A1001 input contract; user reports do not confer fact/approval authority. */
export const A1001Response = z.strictObject({
  reportedAgeYears: z.number().int().min(0).max(150).optional(),
  devices: z.array(z.enum([
    'PHONE', 'TABLET', 'COMPUTER', 'GAME_CONSOLE_OR_DEVICE', 'OTHER_RELATED_DIGITAL_DEVICE',
  ])).min(1).transform((values) => [...new Set(values)]),
  purposeDurations: z.strictObject({
    learningResearchHomework: DurationAnswer,
    necessaryContact: DurationAnswer,
    entertainmentGamingVideoSocialNonLearning: DurationAnswer,
  }),
  totalDuration: DurationAnswer.optional(),
  historicalDurationBand: z.enum(['A', 'B', 'C', 'D']).optional(),
  functionalImpact: z.strictObject({
    sleep: ImpactAnswer,
    studyOrNecessaryAffairs: ImpactAnswer,
    realWorldActivityDisplacement: ImpactAnswer,
  }),
}).superRefine((value, ctx) => {
  if (value.historicalDurationBand !== undefined && (
    value.reportedAgeYears === undefined || value.reportedAgeYears < 6 || value.reportedAgeYears > 18
  )) {
    ctx.addIssue({
      code: 'custom', path: ['historicalDurationBand'],
      message: 'historical duration band is only approved for reported ages 6–18',
    });
  }
});
export type A1001ResponseInput = z.input<typeof A1001Response>;
import {
  PG_INTEGER_MAX,
  CurrentFamilyAmbiguousError,
  CurrentFamilyNotFoundError,
  InternalError,
  UnauthenticatedError,
  ValidationError,
} from './schemas.js';

export const SceneNodeStatus = z.enum([
  'LOCKED', 'AVAILABLE', 'IN_PROGRESS', 'COMPLETED', 'SKIPPED', 'BLOCKED',
]);
export type SceneNodeStatusType = z.infer<typeof SceneNodeStatus>;

export const SceneRef = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('DIALOGUE_MESSAGE'), id: z.string().uuid() }),
  z.strictObject({ type: z.literal('ASSERTION'), id: z.string().uuid() }),
  z.strictObject({ type: z.literal('OBSERVATION'), id: z.string().uuid() }),
  z.strictObject({ type: z.literal('CONSENT'), id: z.string().uuid() }),
  z.strictObject({ type: z.literal('SCENE_ARTIFACT'), id: z.string().uuid() }),
  z.strictObject({ type: z.literal('TARGET_ITEM'), id: z.string().uuid() }),
  z.strictObject({
    type: z.literal('RECORD_MARKER'),
    markerCode: z.literal('A200401'),
    evidenceRefs: z.array(z.discriminatedUnion('type', [
      z.strictObject({ type: z.literal('DIALOGUE_MESSAGE'), id: z.string().uuid() }),
      z.strictObject({ type: z.literal('ASSERTION'), id: z.string().uuid() }),
      z.strictObject({ type: z.literal('OBSERVATION'), id: z.string().uuid() }),
    ])).min(1),
  }),
]);
export type SceneRefType = z.infer<typeof SceneRef>;

export const SceneArtifact = z.strictObject({
  id: z.string().uuid(),
  type: z.enum([
    'SUPPLEMENTAL_ASSESSMENT_BOUNDARY', 'TIMELINE', 'SOLUTION_SUMMARY', 'FAMILY_ALLIANCE_SELF_ASSESSMENT',
    'PHONE_USE_CONTRACT_QUIZ_ATTEMPT', 'PHONE_USE_ROLEPLAY_SELECTION', 'PHONE_USE_CONTRACT_TOOL_SELECTION',
    'PHONE_USE_DURATION_COMPONENT', 'PHONE_USE_SUPERVISION_COMPONENT', 'PHONE_USE_SUPERVISION_LOG',
    'PHONE_USE_INCENTIVE_COMPONENT', 'PHONE_USE_BREACH_COMPONENT',
    'PARENT_SELF_REGULATION_CHECKLIST', 'PHONE_USE_CONTRACT_DOCUMENT',
    'PHONE_USE_CONTRACT_SUPPORT_LOG', 'DIGITAL_USE_A5001_EFFECT_EVALUATION',
    'DIGITAL_USE_A5002_EFFECT_EVALUATION',
  ]),
  schemaVersion: z.string().min(1).max(64),
  sourceNodeCode: z.enum([
    '01000', 'A2007', 'A2010', 'A3000',
    'A4001', 'A4003', 'A4004', 'A4005', 'A4006', 'A4007', 'A4008', 'A4009', 'A4010', 'A4011', 'A4012',
    'A5001', 'A5002',
  ]),
  revision: z.number().int().min(1).max(PG_INTEGER_MAX),
  data: z.record(z.string(), z.unknown()),
  sourceRefs: z.array(SceneRef),
  createdAt: z.string().datetime(),
});
export type SceneArtifactType = z.infer<typeof SceneArtifact>;

export const SceneNodeProjection = z.strictObject({
  nodeCode: z.string().min(1).max(64),
  sourceNodeCode: z.string().min(1).max(64),
  status: SceneNodeStatus,
  revision: z.number().int().min(1).max(PG_INTEGER_MAX),
  branchReasonCodes: z.array(z.string()),
  inputRefs: z.array(SceneRef),
  outputRefs: z.array(SceneRef),
  enteredAt: z.string().datetime(),
  completedAt: z.string().datetime().nullable(),
});
export type SceneNodeProjectionType = z.infer<typeof SceneNodeProjection>;

export const DownstreamAvailability = z.strictObject({
  routeIntent: z.string().nullable(),
  available: z.boolean(),
  reasonCode: z.string().nullable(),
});

export const DigitalUseRecoveryMissingRequirement = z.strictObject({
  nodeCode: z.enum(['A1001', '01002', '01003']),
  evidenceCode: z.string().min(1).max(128),
  evidenceFamily: z.enum([
    'EMOTION',
    'FAMILY_RELATIONSHIP',
    'SLEEP',
    'STUDY_OR_NECESSARY_AFFAIRS',
    'REAL_WORLD_ACTIVITY_DISPLACEMENT',
    'OTHER_APPROVED',
  ]),
  missingState: z.enum([
    'NO_RECORD',
    'UNKNOWN',
    'NOT_COLLECTED',
    'DECLINED',
    'NOT_APPLICABLE',
  ]),
  reasonCode: z.string().min(1),
});
export type DigitalUseRecoveryMissingRequirementType =
  z.infer<typeof DigitalUseRecoveryMissingRequirement>;

export const DigitalUseRecovery = z.strictObject({
  reasonCode: z.string().min(1),
  missingRequirements: z.array(DigitalUseRecoveryMissingRequirement).min(1),
  correctionTargetNodeCode: z.enum(['A1001', '01002', '01003']),
});
export type DigitalUseRecoveryType = z.infer<typeof DigitalUseRecovery>;

export const DigitalUseSceneResponse = z.strictObject({
  targetPersonId: z.string().uuid(),
  caseId: z.string().uuid(),
  caseVersion: z.number().int().min(1).max(PG_INTEGER_MAX),
  sceneCode: z.literal('DIGITAL_USE'),
  scenePackageVersion: z.literal('v1'),
  currentNode: SceneNodeProjection.nullable(),
  activeNodes: z.array(SceneNodeProjection),
  reachableNodes: z.array(FamilyAllianceReachableNode),
  nodes: z.array(SceneNodeProjection),
  artifacts: z.array(SceneArtifact),
  targetSelectionRevision: z.number().int().min(0).max(PG_INTEGER_MAX),
  targets: z.array(FamilyAllianceTargetItemProjection),
  routeReasonCode: z.string().nullable(),
  recovery: DigitalUseRecovery.nullable(),
  downstream: DownstreamAvailability,
});
export type DigitalUseSceneResponseType = z.infer<typeof DigitalUseSceneResponse>;

export const DigitalUseAssessmentAfterAdviceAvailableResponse = z.strictObject({
  status: z.literal('AVAILABLE'),
  caseId: z.string().uuid(),
  targetPersonId: z.string().uuid(),
  caseVersion: z.number().int().min(1).max(PG_INTEGER_MAX),
  scenePackageVersion: z.literal('v1'),
  a2001NodeRevision: z.number().int().min(0).max(PG_INTEGER_MAX),
  a1000NodeRevision: z.number().int().min(0).max(PG_INTEGER_MAX),
  allowedChoices: z.array(z.literal('CONTINUE_DIGITAL_USE')).length(1),
});
export type DigitalUseAssessmentAfterAdviceAvailableResponseType =
  z.infer<typeof DigitalUseAssessmentAfterAdviceAvailableResponse>;

export const DigitalUseAssessmentAfterAdviceUnavailableResponse = z.strictObject({
  status: z.literal('UNAVAILABLE'),
});
export type DigitalUseAssessmentAfterAdviceUnavailableResponseType =
  z.infer<typeof DigitalUseAssessmentAfterAdviceUnavailableResponse>;

export const DigitalUseAssessmentAfterAdviceViewResponse = z.discriminatedUnion('status', [
  DigitalUseAssessmentAfterAdviceAvailableResponse,
  DigitalUseAssessmentAfterAdviceUnavailableResponse,
]);
export type DigitalUseAssessmentAfterAdviceViewResponseType =
  z.infer<typeof DigitalUseAssessmentAfterAdviceViewResponse>;

export const DigitalUseAssessmentAfterAdviceViewQuery = z.strictObject({
  view: z.literal('A2001_AFTER_ADVICE'),
});
export type DigitalUseAssessmentAfterAdviceViewQueryType =
  z.infer<typeof DigitalUseAssessmentAfterAdviceViewQuery>;

// This opt-in is independent of the ordinary Scene and A2001 view contracts.
export const DigitalUseProblemFormulationRecheckViewQuery = z.strictObject({
  view: z.literal('PROBLEM_FORMULATION_RECHECK'),
});
export const DigitalUseProblemFormulationRecheckManualAction = z.enum([
  'RECHECK_CURRENT_BASIS', 'REVIEW_SEPARATELY',
]);
export const DigitalUseProblemFormulationRecheckManualReview = z.enum([
  'AUTOMATIC_ONLY', 'PRESERVABLE_APPEND', 'SEPARATE_REVIEW_REQUIRED',
]);

// The 008 owner alone establishes that this person's actual historical words
// may be attributed and released now. A missing origin, time or permission
// is an unavailable item, not a guessed attribution or a hidden payload.
export const DigitalUseProblemFormulationRecheckManualItem = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('RETAINED_APPEND'), text: z.string().min(1),
    originalRecordedAt: z.iso.datetime(), attribution: z.literal('SELF') }),
  z.strictObject({ kind: z.literal('SEPARATE_REVIEW'), text: z.string().min(1),
    originalRecordedAt: z.iso.datetime(), attribution: z.literal('SELF') }),
  z.strictObject({ kind: z.literal('REMOVED') }),
  z.strictObject({ kind: z.literal('UNAVAILABLE') }),
]);

const RecheckViewIdentity = z.strictObject({
  caseId: z.string().uuid(),
  targetPersonId: z.string().uuid(),
  caseVersion: z.number().int().min(1).max(PG_INTEGER_MAX),
  scenePackageVersion: z.literal('v1'),
  nodeRevision: z.number().int().min(0).max(PG_INTEGER_MAX),
  formulationId: z.string().uuid(),
  formulationVersion: z.number().int().min(1).max(PG_INTEGER_MAX),
  manualReview: DigitalUseProblemFormulationRecheckManualReview,
  items: z.array(DigitalUseProblemFormulationRecheckManualItem),
});
export const DigitalUseProblemFormulationRecheckAvailable = RecheckViewIdentity.extend({
  status: z.literal('AVAILABLE'),
  allowedActions: z.tuple([z.literal('RECHECK_PROBLEM_FORMULATION')]),
  // The new deterministic lead, never an old source's raw message/body or
  // caller-editable successor. The existing current formulation endpoint
  // independently reads the actual persisted formulation after recheck.
  currentBasis: z.strictObject({
    primaryProblem: z.string().min(1),
    alternativeExplanations: z.array(z.string().min(1)).min(1),
  }),
});
export const DigitalUseProblemFormulationRecheckPresented = RecheckViewIdentity.extend({
  status: z.literal('PRESENTED_RECHECK'),
});
export const DigitalUseProblemFormulationRecheckUnavailable = z.strictObject({
  status: z.literal('UNAVAILABLE'),
});
// Only this explicit private view uses its own status discriminant. The outer
// Scene endpoint response is a union, not a status-only discrimination between
// this shape and the existing after-advice AVAILABLE shape.
export const DigitalUseProblemFormulationRecheckViewResponse = z.discriminatedUnion('status', [
  DigitalUseProblemFormulationRecheckAvailable,
  DigitalUseProblemFormulationRecheckPresented,
  DigitalUseProblemFormulationRecheckUnavailable,
]).refine(value => value.status==='UNAVAILABLE' || value.manualReview!=='AUTOMATIC_ONLY' || value.items.length===0);
export type DigitalUseProblemFormulationRecheckViewResponseType =
  z.infer<typeof DigitalUseProblemFormulationRecheckViewResponse>;



export const DigitalUseContentProvenance = z.strictObject({
  authorityDocument: z.string().min(1),
  authorityDocumentVersion: z.string().min(1),
  sourceBlob: z.string().regex(/^[0-9a-f]{40}$/),
  sectionHeading: z.string().min(1),
  contentVersion: z.string().min(1),
});
export type DigitalUseContentProvenanceType = z.infer<typeof DigitalUseContentProvenance>;

export const DigitalUseContentQuestion = z.strictObject({
  text: z.string().min(1),
  selection: z.enum(['SINGLE', 'MULTI']),
  submissionKind: z.enum(['TARGET_SELECTION', 'CHOICE']),
  minSelections: z.number().int().min(0),
  maxSelections: z.number().int().min(1),
  options: z.array(
    z.strictObject({
      value: z.string().min(1),
      label: z.string().min(1),
    })
  ).min(1),
});
export type DigitalUseContentQuestionType = z.infer<typeof DigitalUseContentQuestion>;

export const DigitalUseMissingContentItem = z.strictObject({
  contentKind: z.enum([
    'PROFESSIONAL_APPROVED_CONTENT',
    'APPROVED_CONTENT_VERSION',
    'CLARIFICATION_STATE_UNAVAILABLE',
    'INTEGRATED_TRIAGE_EVIDENCE',
    'NODE_CONTENT_NOT_REGISTERED',
  ]),
  authorityRef: z.string().min(1),
  reason: z.string().min(1),
});
export type DigitalUseMissingContentItemType = z.infer<typeof DigitalUseMissingContentItem>;

export const A2001ChoiceResponse = z.strictObject({
  choice: z.enum(['GENERAL_ADVICE', 'CONTINUE_DIGITAL_USE', 'OTHER_CONTENT']),
});

const IntakePublicationRef = z.string().regex(/^[A-Za-z0-9_-]+$/).min(40).max(4096);

export const DigitalUseNodeContentResponse = z.strictObject({
  intakePublicationRef: IntakePublicationRef.optional(),
  firstAnswerChallenge: z.string().min(1).max(128).optional(),
  quiz: z.strictObject({
    preparationSectionHeading: z.string().min(1),
    items: z.array(z.strictObject({
      id: z.enum(['Q1', 'Q2', 'Q3', 'Q4', 'Q5']),
      statement: z.string().min(1),
    })).length(5),
    options: z.array(z.strictObject({ value: z.boolean(), label: z.string().min(1) })).length(2),
  }).optional(),
  explicitIntentSubmission: z.strictObject({
    when: z.literal('USER_EXPLICITLY_STATES_INTENT'),
    field: z.literal('choice'),
    acceptedValues: z.array(A2001ChoiceResponse.shape.choice),
  }).optional(),
  interview: z.strictObject({
    fields: z.array(z.strictObject({
      key: z.enum(['expectedDuration', 'reason', 'priorMethods', 'observedEffect', 'difficulties']),
      label: z.string().min(1),
      kind: z.enum(['DURATION_MINUTES_PER_DAY', 'TEXT']),
    })).length(5),
    unresolvedStates: z.array(z.enum(['UNKNOWN', 'NOT_COLLECTED', 'DECLINED', 'NOT_APPLICABLE'])),
  }).optional(),
  nodeCode: z.string().min(1).max(64),
  contentVersion: z.string().min(1),
  availability: z.enum(['AVAILABLE', 'UNAVAILABLE']),
  authorityKind: z.enum(['PRODUCT_FROZEN', 'PROFESSIONAL_PUBLISHED']).nullable(),
  provenance: DigitalUseContentProvenance.nullable(),
  body: z.string().nullable(),
  question: DigitalUseContentQuestion.nullable(),
  missing: z.array(DigitalUseMissingContentItem),
  disclosure: z.strictObject({
    reference: z.string().min(1),
    version: z.string().min(1),
    hash: z.string().regex(/^[0-9a-f]{64}$/),
  }).optional(),
  navigation: z.strictObject({
    nodeCode: z.string().min(1).max(64),
    label: z.string().min(1),
  }).optional(),
});
export type DigitalUseNodeContentResponseType = z.infer<typeof DigitalUseNodeContentResponse>;

export const DigitalUseTargetCatalogTarget = z.strictObject({
  code: z.string().min(1),
  displayName: z.string().min(1),
  mandatoryBasis: z.string().min(1),
  mandatory: z.boolean().nullable(),
  selected: z.boolean(),
  targetRevision: z.number().int().min(1).nullable(),
});
export type DigitalUseTargetCatalogTargetType = z.infer<typeof DigitalUseTargetCatalogTarget>;

export const DigitalUseTargetCatalogGuidance = z.strictObject({
  code: z.literal('MANDATORY_TARGETS_UNSELECTED'),
  message: z.string().min(1),
  missingMandatoryTargets: z.array(z.string().min(1)).min(1),
  requiredSelection: z.literal('MULTI'),
});
export type DigitalUseTargetCatalogGuidanceType = z.infer<typeof DigitalUseTargetCatalogGuidance>;

export const DigitalUseTargetCatalogResponse = z.strictObject({
  sceneCode: z.string().min(1),
  scenePackageVersion: z.string().min(1),
  catalogVersion: z.string().min(1),
  authority: DigitalUseContentProvenance,
  selectionRevision: z.number().int().min(0),
  mandatoryStatus: z.enum(['RESOLVED', 'UNAVAILABLE']),
  targets: z.array(DigitalUseTargetCatalogTarget).length(10),
  guidance: DigitalUseTargetCatalogGuidance.nullable(),
  missing: z.array(DigitalUseMissingContentItem),
});
export type DigitalUseTargetCatalogResponseType = z.infer<typeof DigitalUseTargetCatalogResponse>;

export const DigitalUseNodeResponse = z.strictObject({
  targetPersonId: z.string().uuid(),
  caseId: z.string().uuid(),
  caseVersion: z.number().int().min(1).max(PG_INTEGER_MAX),
  sceneCode: z.literal('DIGITAL_USE'),
  scenePackageVersion: z.literal('v1'),
  node: SceneNodeProjection,
  activeNodes: z.array(SceneNodeProjection),
  reachableNodes: z.array(FamilyAllianceReachableNode),
  artifacts: z.array(SceneArtifact),
  targetSelectionRevision: z.number().int().min(0).max(PG_INTEGER_MAX),
  targets: z.array(FamilyAllianceTargetItemProjection),
  routeReasonCode: z.string().nullable(),
  recovery: DigitalUseRecovery.nullable(),
  downstream: DownstreamAvailability,
  content: DigitalUseNodeContentResponse,
  targetCatalog: DigitalUseTargetCatalogResponse.nullable(),
});
export type DigitalUseNodeResponseType = z.infer<typeof DigitalUseNodeResponse>;

const LegacyAssessmentStartRequest = z.strictObject({
  targetPersonId: z.string().uuid(),
  expectedCaseVersion: z.number().int().min(1).max(PG_INTEGER_MAX),
});
export const StartDigitalUseAssessmentRequest = z.union([
  LegacyAssessmentStartRequest,
  LegacyAssessmentStartRequest.extend({
    mode: z.literal('INITIAL_PROBLEM_STATEMENT'),
    initialStatementId: z.string().uuid(),
  }),
  LegacyAssessmentStartRequest.extend({
    mode: z.literal('CONFIRMED_PRIOR_INITIAL_PROBLEM_STATEMENT'),
  }),
]);
export type StartDigitalUseAssessmentRequestType =
  z.infer<typeof StartDigitalUseAssessmentRequest>;

export const StartDigitalUseAssessmentResponse = DigitalUseSceneResponse;
export type StartDigitalUseAssessmentResponseType =
  z.infer<typeof StartDigitalUseAssessmentResponse>;

const A4011Version = z.strictObject({
  contractVersionId: z.string().uuid(),
  contractVersion: z.number().int().positive().max(PG_INTEGER_MAX),
});
export const A4011FeedbackRequest = A4011Version.extend({
  action: z.literal('EXECUTION_FEEDBACK'),
  note: z.string().trim().min(1).max(4000).refine(value => value.length <= 4000 && value.isWellFormed() && !value.includes('\0')),
});
export const A4011FeedbackQuery = A4011Version.extend({
  view: z.literal('OWN_EXECUTION_FEEDBACK'),
  contractVersion: z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(A4011Version.shape.contractVersion),
});
export const A4011FeedbackView = A4011Version.extend({
  items: z.array(z.strictObject({
    id: z.string().uuid(),
    note: z.string().min(1).max(4000),
    recordedAt: z.iso.datetime(),
  })),
});

export const CompleteDigitalUseNodeRequest = z.strictObject({
  targetPersonId: z.string().uuid(),
  expectedCaseVersion: z.number().int().min(1).max(PG_INTEGER_MAX),
  expectedNodeRevision: z.number().int().min(0).max(PG_INTEGER_MAX),
  expectedScenePackageVersion: z.literal('v1').optional(),
  expectedSelectionRevision: z.number().int().min(0).max(PG_INTEGER_MAX).optional(),
  expectedTargetRevision: z.number().int().min(1).max(PG_INTEGER_MAX).optional(),
  expectedIntakePublicationRef: IntakePublicationRef.optional(),
  response: z.record(z.string(), z.unknown()),
});
export type CompleteDigitalUseNodeRequestType =
  z.infer<typeof CompleteDigitalUseNodeRequest>;

export const A2001ContinueAfterAdviceResponse = z.strictObject({
  action: z.literal('CONTINUE_AFTER_ADVICE'),
  choice: z.literal('CONTINUE_DIGITAL_USE'),
  expectedAdviceRevision: z.number().int().min(0).max(PG_INTEGER_MAX),
});
export type A2001ContinueAfterAdviceResponseType =
  z.infer<typeof A2001ContinueAfterAdviceResponse>;

export const CompleteDigitalUseNodeAfterAdviceRequest = z.strictObject({
  targetPersonId: z.string().uuid(),
  expectedCaseVersion: z.number().int().min(1).max(PG_INTEGER_MAX),
  expectedNodeRevision: z.number().int().min(0).max(PG_INTEGER_MAX),
  expectedScenePackageVersion: z.literal('v1'),
  response: A2001ContinueAfterAdviceResponse,
});
export type CompleteDigitalUseNodeAfterAdviceRequestType =
  z.infer<typeof CompleteDigitalUseNodeAfterAdviceRequest>;

export const CompleteDigitalUseNodeRecheckRequest = z.strictObject({
  targetPersonId: z.string().uuid(),
  expectedCaseVersion: z.number().int().min(1).max(PG_INTEGER_MAX),
  expectedNodeRevision: z.number().int().min(0).max(PG_INTEGER_MAX),
  expectedScenePackageVersion: z.literal('v1'),
  response: z.strictObject({
    action: z.literal('RECHECK_PROBLEM_FORMULATION'),
    expectedFormulationId: z.string().uuid(),
    expectedFormulationVersion: z.number().int().min(1).max(PG_INTEGER_MAX),
    manualReviewAction: DigitalUseProblemFormulationRecheckManualAction,
  }),
});
export type CompleteDigitalUseNodeRecheckRequestType =
  z.infer<typeof CompleteDigitalUseNodeRecheckRequest>;

/** Prevent a malformed narrowly scoped recheck from falling through the
 * legacy open response record. Ordinary node answers remain unchanged.
 * The published OpenAPI expresses the equivalent exclusion on its legacy
 * branch; the transit schema actually enforces it. */
export function isProblemFormulationRecheckIntent(response: unknown): boolean {
  if (typeof response !== 'object' || response === null || Array.isArray(response)) return false;
  const record = response as Record<string, unknown>;
  return record.action === 'RECHECK_PROBLEM_FORMULATION' ||
    ['expectedFormulationId', 'expectedFormulationVersion', 'manualReviewAction']
      .some(key => Object.hasOwn(record, key));
}
export const DigitalUseSceneNodeSubmissionRequest = z.union([
  CompleteDigitalUseNodeRecheckRequest,
  CompleteDigitalUseNodeRequest.refine(body => !isProblemFormulationRecheckIntent(body.response)),
]);

export const CompleteDigitalUseNodeResponse = DigitalUseSceneResponse;
export type CompleteDigitalUseNodeResponseType =
  z.infer<typeof CompleteDigitalUseNodeResponse>;

export const SceneNodePathParams = z.strictObject({
  id: z.string().uuid(),
  nodeCode: z.string().min(1).max(64),
});
export const CasePathParams = z.strictObject({ id: z.string().uuid() });

export const SceneRuntimeError = z.strictObject({
  code: z.enum([
    'CASE_NOT_FOUND',
    'CASE_NOT_PRIMARY',
    'CASE_PHASE_CONFLICT',
    'CASE_NOT_OPEN',
    'STALE_CASE_VERSION',
    'SAFETY_HOLD_BLOCKED',
    'SCENE_NODE_NOT_FOUND',
    'SCENE_NODE_UNREACHABLE',
    'SCENE_PACKAGE_MISMATCH',
    'STALE_SCENE_PACKAGE',
    'STALE_NODE_REVISION',
    'STALE_SELECTION_REVISION',
    'STALE_TARGET_REVISION',
    'TARGET_SELECTION_INVALID',
    'TARGET_CODE_INVALID',
    'TARGET_NOT_SELECTED',
    'TARGET_SCOPE_INVALID',
    'TARGET_SELECTION_STATE_INVALID',
    'FAMILY_ALLIANCE_ENTRY_BLOCKED',
    'FEASIBILITY_NOT_APPLICABLE',
    'PROBLEM_FORMULATION_REQUIRED',
    'CONSENT_BLOCKED',
    'DEPENDENCY_UNAVAILABLE',
    'SCENE_RESPONSE_INVALID',
    'SCENE_ROUTE_BLOCKED',
    'SCENE_ROUTE_UNRESOLVED',
    'IDEMPOTENCY_PAYLOAD_MISMATCH',
    'INTEGRATED_TRIAGE_INSUFFICIENT',
    'INTEGRATED_TRIAGE_BLOCKED',
    'SUPPLEMENTAL_ASSESSMENT_CONSENT_REQUIRED',
    'SUPPLEMENTAL_ASSESSMENT_CONSENT_DECLINED',
    'APPROVED_INSTRUMENT_UNAVAILABLE',
    'DOWNSTREAM_RUNTIME_UNAVAILABLE',
    'COMPLIANCE_BLOCKED',
    'PHONE_USE_CONTRACT_NOT_FOUND',
    'PHONE_USE_CONTRACT_STALE_REVISION',
    'PHONE_USE_CONTRACT_CONSENT_BLOCKED',
    'DOWNSTREAM_AI_UNAVAILABLE',
    'PHONE_USE_FOLLOWUP_DOWNSTREAM_UNAVAILABLE',
    'VALIDATION_ERROR',
    'INTERNAL_ERROR',
  ]),
  message: z.string(),
});


export const DigitalUseApiError = z.union([
  UnauthenticatedError,
  CurrentFamilyNotFoundError,
  CurrentFamilyAmbiguousError,
  ValidationError,
  InternalError,
  SceneRuntimeError,
]);
export type DigitalUseApiErrorType = z.infer<typeof DigitalUseApiError>;


export const AssessmentStartConflictError = z.union([
  ...DigitalUseApiError.options,
  z.strictObject({ code: z.literal('CASE_CLOSED'), message: z.string() }),
]);

export const AssessmentStartValidationError = z.union([
  ...DigitalUseApiError.options,
  z.strictObject({ code: z.literal('TRACEABLE_PROBLEM_STATEMENT_REQUIRED'), message: z.string() }),
]);

// M2: narrow package-owned presentation, not a generic clinical form engine.
import { A5001FamilyAllianceSubjectExpectation, A5002PhoneUseContractSubject, ProfessionalReviewPackageExpectation } from './digital-use-review-schemas.js';
const reviewKey = z.string().min(1).max(80).regex(/^[A-Za-z][A-Za-z0-9_]*$/)
  .refine((key) => !Object.hasOwn(Object.prototype, key) && key !== 'prototype');
// Recognize independent URI markers, not suffixes of ordinary words or
// compound identifiers. Preserve the executable javascript marker, and for
// other opaque schemes distinguish actual URI syntax from prose headings.
function hasOpaqueReviewLabelUrl(text: string): boolean {
  for (const match of text.matchAll(/[a-z0-9+._-]+:/gi)) {
    const scheme = match[0].slice(0, -1).replace(/^[0-9+._-]+/, '').toLowerCase();
    const raw = text.slice(match.index + match[0].length);
    const payload = raw.trimStart();
    const spaced = payload.length !== raw.length;
    if (scheme === 'javascript') return true;
    if (scheme === 'data') {
      // A data URI has a comma separating its resource descriptor and data.
      // Ordinary prose following a spaced colon is not a MIME descriptor.
      const comma = payload.indexOf(',');
      if (comma !== -1) {
        const descriptor = payload.slice(0, comma).trim();
        if ((!spaced && !/\s/.test(descriptor)) || descriptor === '' ||
          /^[^,;\s]+\/[^,;\s]+(?:\s*;[^,]*)?$/.test(descriptor) || /^;[^,]*$/.test(descriptor)) return true;
      }
    } else if (scheme === 'file') {
      // Keep unspaced file identifiers and explicit paths after whitespace.
      // A spaced natural-language heading does not supply a file path.
      if (payload && (!spaced || /^(?:[\\/]|\.{1,2}[\\/]|[a-z]:[\\/])/i.test(payload))) return true;
    } else if (scheme === 'mailto') {
      // An empty mailto URI can itself open a composer. A spaced readable
      // mailbox/query is still a link; prose without either is not.
      if (!payload || !spaced || /^(?:\?|[^\s@]+@[^\s@]+)/.test(payload)) return true;
    }
  }
  return false;
}
// A lexical check for complete regular static markup, not a renderer or
// HTML error-recovery parser. Preserve the existing regular name class and
// distinguish HTML's ASCII-start names/attribute forms from XML-like names.
// Literal comparisons and separators are not markup merely because a later
// angle sign closes the character interval.
function markupSpaceEnd(text: string, start: number): number {
  let i = start;
  while (i < text.length && /[ \t\r\n\f]/.test(text.charAt(i))) i++;
  return i;
}
function markupNameEnd(text: string, start: number): number {
  const name = /^[\p{L}_:][\p{L}\p{N}\p{M}_.:-]*/u.exec(text.slice(start));
  return name ? start + name[0].length : -1;
}
function completeReviewLabelTag(text: string, start: number, html: boolean): boolean {
  let i = start + 1;
  const closing = text[i] === '/';
  if (closing) i++;
  if (html && !/^[A-Za-z]/.test(text.slice(i))) return false;
  i = markupNameEnd(text, i);
  if (i < 0) return false;
  if (closing) return text[markupSpaceEnd(text, i)] === '>';

  while (i < text.length) {
    if (text[i] === '>' || text.startsWith('/>', i)) return true;
    const afterSpace = markupSpaceEnd(text, i);
    if (afterSpace === i) return false;
    i = afterSpace;
    if (text[i] === '>' || text.startsWith('/>', i)) return true;

    // A name must be followed by an actual separated attribute. In
    // particular, a slash by itself is not an attribute or a closing token.
    const attribute = html
      ? /^[^ \t\r\n\f"'<>/=\u0000-\u001f\u007f]+/u.exec(text.slice(i))
      : null;
    const afterName = html ? (attribute ? i + attribute[0].length : -1) : markupNameEnd(text, i);
    if (afterName < 0) return false;
    const equals = markupSpaceEnd(text, afterName);
    if (text[equals] !== '=') {
      // Ordinary HTML permits valueless attributes. XML requires a quoted
      // assignment. Do not swallow the separating whitespace for the next one.
      if (!html) return false;
      i = afterName;
      continue;
    }
    i = markupSpaceEnd(text, equals + 1);
    const quote = text[i];
    if (quote === '"' || quote === "'") {
      const end = text.indexOf(quote, i + 1);
      if (end < 0 || (!html && text.slice(i + 1, end).includes('<'))) return false;
      i = end + 1;
      continue;
    }
    if (!html) return false;
    // A regular unquoted HTML attribute value may include a slash; it
    // cannot include whitespace, quotes, equals or angle delimiters.
    const value = /^[^ \t\r\n\f"'`=<>\u0000-\u001f\u007f]+/u.exec(text.slice(i));
    if (!value) return false;
    i += value[0].length;
  }
  return false;
}
function completeReviewLabelDirective(text: string, start: number): boolean {
  if (text.startsWith('<!--', start)) return text.indexOf('-->', start + 4) !== -1;
  if (text.startsWith('<![CDATA[', start)) return text.indexOf(']]>', start + 9) !== -1;
  if (text.startsWith('<?', start)) {
    const end = markupNameEnd(text, start + 2);
    return end >= 0 && (text.startsWith('?>', end) ||
      (markupSpaceEnd(text, end) > end && text.indexOf('?>', end) !== -1));
  }

  // Recognize explicit markup declaration syntax, not every "<!" followed
  // by prose. A quoted delimiter is not the end of a declaration.
  const declaration = /^(?:<![Dd][Oo][Cc][Tt][Yy][Pp][Ee]|<!(?:ELEMENT|ATTLIST|ENTITY|NOTATION))(?=[ \t\r\n\f])/u
    .exec(text.slice(start));
  if (!declaration) return false;
  let i = markupSpaceEnd(text, start + declaration[0].length);
  if (declaration[0] === '<!ENTITY' && text[i] === '%') i = markupSpaceEnd(text, i + 1);
  i = markupNameEnd(text, i);
  if (i < 0 || (text[i] !== '>' && text[i] !== '[' && markupSpaceEnd(text, i) === i)) return false;
  let quote: string | undefined;
  for (; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = undefined;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '>') return true;
  }
  return false;
}
function hasReviewLabelMarkup(text: string): boolean {
  for (let i = text.indexOf('<'); i >= 0; i = text.indexOf('<', i + 1)) {
    if (completeReviewLabelDirective(text, i) ||
      completeReviewLabelTag(text, i, false) || completeReviewLabelTag(text, i, true)) return true;
  }
  return false;
}
// Full hierarchical URLs, www followed by hostname syntax (including
// internationalized hosts), markup and control bytes remain disallowed.
// A quoted/standalone www. with no host is just ordinary display text.
const reviewLabel = z.string().min(1).max(200).refine((text) => text.length <= 200 && text.trim().length > 0 &&
  !/[\u0000-\u001f\u007f]|[a-z][a-z0-9+.-]*:\/\//i.test(text) &&
  !/www\.(?:[\p{L}\p{N}\p{M}_-]|%[0-9a-f]{2})/iu.test(text) &&
  !hasOpaqueReviewLabelUrl(text) &&
  !hasReviewLabelMarkup(text));
const reviewFieldBase = { key: reviewKey, label: reviewLabel, required: z.boolean() };
export const ProfessionalReviewPresentationField = z.discriminatedUnion('kind', [
  z.strictObject({...reviewFieldBase, kind:z.literal('SINGLE_CHOICE'), options:z.array(z.strictObject({
    value:z.string().min(1).max(120), label:reviewLabel,
  })).min(1).max(16).refine(options=>new Set(options.map(option=>option.value)).size===options.length)}),
  z.strictObject({...reviewFieldBase, kind:z.literal('TEXT'), maxLength:z.number().int().min(1).max(8000)}),
]);
export const ProfessionalReviewPresentationFields = z.array(ProfessionalReviewPresentationField).min(1).max(16)
  .refine(fields=>new Set(fields.map(field=>field.key)).size===fields.length);
const reviewEntryCommon = {
  kind:z.literal('READY'), caseId:z.string().uuid(), expectedCaseVersion:z.number().int().min(1).max(PG_INTEGER_MAX),
  expectedScenePackageVersion:z.literal('v1'), expectedNodeRevision:z.number().int().min(0).max(PG_INTEGER_MAX),
  targetPersonId:z.string().uuid(), actorPersonId:z.string().uuid(),
  professionalPackage:ProfessionalReviewPackageExpectation.extend({contentHash:z.string().regex(/^sha256:[a-f0-9]{64}$/)}),
  fields:ProfessionalReviewPresentationFields,
};
export const DigitalUseReviewEntryResponse = z.discriminatedUnion('nodeCode', [
  z.strictObject({...reviewEntryCommon,nodeCode:z.literal('A5001'),stream:z.literal('FAMILY_ALLIANCE_REVIEW'),
    expectedSelectionRevision:z.number().int().min(1).max(PG_INTEGER_MAX),subject:A5001FamilyAllianceSubjectExpectation}),
  z.strictObject({...reviewEntryCommon,nodeCode:z.literal('A5002'),stream:z.literal('PHONE_USE_CONTRACT_REVIEW'),
    subject:A5002PhoneUseContractSubject}),
]).refine(value=>value.nodeCode!=='A5001'||value.expectedSelectionRevision===value.subject.selectionRevision);
