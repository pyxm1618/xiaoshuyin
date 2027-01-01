import { z } from 'zod';
import { ErrorSchema, InternalError, UnauthenticatedError, ProblemFormulation } from './schemas.js';

const version = z.number().int().min(1).max(2147483647);
const goalRef = z.strictObject({ id: z.string().uuid(), version });
const option = z.strictObject({
  definitionId: z.string().uuid(),
  definitionVersion: version,
  contentHash: z.string(),
  interventionCode: z.string(),
  rationale: z.string(),
});

// Keep the empty tuple at runtime and publish its zero length as an array bound.
const emptyTuple = z.tuple([]).meta({ prefixItems: undefined, items: undefined });

const base = {
  caseId: z.string().uuid(),
  caseVersion: version,
};

export const CaregiverInterventionOptionsResponse = z.discriminatedUnion('availability', [
  z.strictObject({
    ...base,
    goal: goalRef,
    availability: z.literal('AVAILABLE'),
    reasonCode: z.null(),
    options: z.array(option).min(1),
  }),
  z.strictObject({
    ...base,
    goal: goalRef.nullable(),
    availability: z.literal('UNAVAILABLE'),
    reasonCode: z.enum([
      'CASE_NOT_CURRENT',
      'SAFETY_HOLD_BLOCKED',
      'FORMULATION_NOT_CURRENT',
      'GOAL_NOT_CURRENT',
      'SCENE_PACKAGE_UNAVAILABLE',
      'NO_RELEASED_INTERVENTION',
      'ELIGIBILITY_UNVERIFIED',
    ]),
    options: emptyTuple,
  }),
  z.strictObject({
    ...base,
    goal: goalRef,
    availability: z.literal('NONE_ELIGIBLE'),
    reasonCode: z.literal('ELIGIBILITY_BLOCKED'),
    options: emptyTuple,
  }),
]);

export type CaregiverInterventionOptions = z.infer<typeof CaregiverInterventionOptionsResponse>;

const caregiverDraftTask = z.strictObject({
  ownerPersonId: z.string().uuid(),
  action: z.string().min(1),
  triggerOrCadence: z.string().min(1),
  observationMethod: z.string().min(1),
  supportOrBarrierPlan: z.string().min(1),
  requiredCollaboratorPersonIds: emptyTuple,
});
const textList = z.array(z.string());
const contentHash = z.string().regex(/^[a-f0-9]{64}$/);

const commandUuid = z.string().uuid().toLowerCase();
const commandGoalRef = goalRef.extend({ id: commandUuid });
const exactRelease = z.strictObject({ definitionId: commandUuid, definitionVersion: version, contentHash });

export const CaregiverInterventionSelectionRequest = z.strictObject({
  release: exactRelease,
  goal: commandGoalRef,
});

export const CaregiverPlanProposalRequest = z.strictObject({
  interventionInstanceId: commandUuid,
  goal: commandGoalRef,
  predecessorPlanVersionId: commandUuid.optional(),
  caregiverExecution: z.strictObject({
    triggerOrCadence: z.string().min(1),
    burden: z.string().min(1),
    barrierPlan: z.string().min(1),
  }),
  reviewAt: z.iso.datetime({ offset: true }),
});

export const CaregiverInterventionSelectionResponse = z.strictObject({
  ...base,
  interventionInstanceId: z.string().uuid(),
  release: exactRelease,
  goal: goalRef,
  rationale: z.string().min(1),
  reviewState: z.literal('NEEDS_REVIEW'),
});

const caregiverFeasibilityAnswer = z.enum(['CAN_EXECUTE', 'NEEDS_ADJUSTMENT', 'UNSURE']);
const exactPlan = { version, contentHash };
const constraintNote = z.string().min(1).max(2000).regex(/\S/).optional();

export const CaregiverCurrentOwnDraft = z.union([
  z.strictObject({ state: z.literal('AVAILABLE'), caseId: z.string().uuid(), id: z.string().uuid(), version, contentHash }),
  z.strictObject({ state: z.literal('UNAVAILABLE') }),
]);
export const CaregiverCurrentDraftView = z.literal('CURRENT_DRAFT');
export const CaregiverCurrentOwnPendingConfirmation = z.union([
  z.strictObject({ state: z.literal('AVAILABLE'), caseId: z.string().uuid(), id: z.string().uuid(), version, contentHash }),
  z.strictObject({ state: z.literal('UNAVAILABLE') }),
]);
export const CaregiverCurrentPlanReadView = z.enum(['CURRENT_DRAFT', 'CURRENT_PENDING_CONFIRMATION']);
export const CaregiverPlanFeasibilityRequest = z.strictObject({
  ...exactPlan,
  answer: caregiverFeasibilityAnswer,
  constraintNote,
});

export const CaregiverPlanFeasibilityResponse = CaregiverPlanFeasibilityRequest.extend({
  outcome: z.enum(['READY_TO_CONFIRM', 'NEEDS_ADJUSTMENT', 'UNVERIFIED']),
  reasonCodes: z.array(z.enum([
    'CAREGIVER_ADJUSTMENT_REQUIRED', 'CAREGIVER_UNSURE',
    'PROTECTIVE_CONDITION_FAILED', 'PROTECTIVE_CONDITION_UNVERIFIED',
  ])),
  checkedAt: z.iso.datetime(),
});

export const CaregiverPlanConfirmationRequest = z.strictObject({
  ...exactPlan,
  decision: z.literal('CONFIRM'),
});

export const CaregiverDraftVersionResponse = z.strictObject({
  ...base,
  id: z.string().uuid(),
  version,
  contentHash,
  predecessorPlanVersionId: z.string().uuid().nullable(),
  planFormat: z.literal('ACTION_PLAN'),
  status: z.literal('DRAFT'),
  reviewState: z.literal('NEEDS_REVIEW'),
  ownerPersonId: z.string().uuid(),
  intervention: z.strictObject({
    ...base,
    interventionInstanceId: z.string().uuid(),
    release: exactRelease,
    goal: goalRef,
    rationale: z.string(),
    reviewState: z.literal('NEEDS_REVIEW'),
  }),
  goal: z.strictObject({
    goal: goalRef,
    formulation: goalRef,
    baselineRefs: z.array(z.strictObject({
      type: z.enum(['ASSERTION', 'OBSERVATION', 'DIALOGUE_MESSAGE']),
      id: z.string().uuid(),
    })),
    targetDescription: z.string(),
    observationMethod: z.string(),
    observationWindow: z.string(),
    protectiveConditions: textList,
    reviewPoint: z.string(),
    reviewState: z.enum(['CURRENT', 'NEEDS_REVIEW']),
  }),
  rationale: z.string().min(1),
  reviewAt: z.iso.datetime(),
  tasks: z.array(caregiverDraftTask).min(1),
  followup: z.null(),
  reviewConditions: textList,
  adjustConditions: textList,
  pauseConditions: textList,
  safetyConditions: textList,
  confirmation: z.null(),
});

export type CaregiverDraftVersion = z.infer<typeof CaregiverDraftVersionResponse>;

export const CaregiverPlanVersionResponse = CaregiverDraftVersionResponse.extend({
  intervention: CaregiverDraftVersionResponse.shape.intervention.extend({
    reviewState: z.enum(['CURRENT', 'NEEDS_REVIEW']),
  }),
  status: z.enum(['DRAFT', 'PENDING_CONFIRMATION', 'ACTIVE', 'SUPERSEDED', 'PAUSED']),
  reviewState: z.enum(['CURRENT', 'NEEDS_REVIEW']),
  feasibility: CaregiverPlanFeasibilityResponse.optional(),
  followup: z.strictObject({
    id: z.string().uuid(),
    planVersionId: z.string().uuid(),
    revision: version,
    reviewAt: z.iso.datetime(),
    trackingMode: z.literal('USER_INITIATED_RETURN'),
  }).nullable(),
  confirmation: z.strictObject({
    actorPersonId: z.string().uuid(),
    confirmedAt: z.iso.datetime(),
  }).nullable(),
});

export type CaregiverPlanVersion = z.infer<typeof CaregiverPlanVersionResponse>;

// T007: reported execution is not Task lifecycle or an Outcome conclusion.
const feedbackText = z.string().min(1).regex(/\S/);
const feedbackTextList = z.array(feedbackText);
const feedbackSourceRef = z.strictObject({
  type: z.enum(['ASSERTION', 'OBSERVATION', 'DIALOGUE_MESSAGE', 'CHECKIN']),
  id: commandUuid,
});
const feedbackSourceRefs = z.array(feedbackSourceRef).superRefine((refs, context) => {
  const keys = refs.map(ref => `${ref.type}:${ref.id}`);
  if (new Set(keys).size !== refs.length) context.addIssue({ code: 'custom', message: 'Duplicate source reference' });
}).meta({ uniqueItems: true });

const caregiverReportedExecution = z.enum(['UNKNOWN', 'IN_PROGRESS', 'PARTIAL', 'COMPLETED', 'NOT_EXECUTED', 'DECLINED']);
const feedbackTime = z.iso.datetime();
export const CaregiverFeedbackCaseEtag = z.string().regex(/^"case-v[1-9][0-9]{0,9}"$/);
export const CaregiverFeedbackError = ErrorSchema.strict();
export const CaregiverFeedbackUnauthenticated = UnauthenticatedError.extend({ code: z.literal('UNAUTHENTICATED') });
export const CaregiverFeedbackInternalError = InternalError.extend({ code: z.literal('INTERNAL_ERROR') });

export const CaregiverCheckinRequest = z.strictObject({
  clientSubmissionId: commandUuid,
  planVersionId: commandUuid,
  taskId: commandUuid.optional(),
  executionState: caregiverReportedExecution,
  barriers: feedbackTextList,
  observedChanges: feedbackTextList,
  newConcerns: feedbackTextList,
  sourceRefs: feedbackSourceRefs,
});
export type CaregiverCheckin = z.infer<typeof CaregiverCheckinRequest>;

export const CaregiverCheckinReceipt = z.strictObject({
  ...base,
  planVersionId: commandUuid,
  id: commandUuid,
  submittedByPersonId: commandUuid,
  submittedAt: feedbackTime,
});
export const CaregiverCheckinView = CaregiverCheckinRequest.extend({
  ...CaregiverCheckinReceipt.omit({ caseVersion: true }).shape,
  taskId: commandUuid.nullable(),
});

export const CaregiverExecutionTaskView = z.strictObject({
  id: commandUuid,
  ownerPersonId: commandUuid,
  action: feedbackText,
  triggerOrCadence: feedbackText,
  observationMethod: feedbackText,
  supportOrBarrierPlan: feedbackText,
  state: z.enum(['PENDING', 'IN_PROGRESS', 'PARTIAL', 'COMPLETED', 'NOT_EXECUTED', 'PAUSED', 'CANCELLED']),
  reviewState: z.enum(['CURRENT', 'NEEDS_REVIEW']),
  dueAt: feedbackTime.optional(),
});
export const CaregiverExecutionTaskCollection = z.strictObject({
  planVersionId: commandUuid,
  items: z.array(CaregiverExecutionTaskView),
  checkins: z.array(CaregiverCheckinView),
});
const currentCaregiverPlanView = z.literal('CURRENT_CAREGIVER_PLAN');
export const CaregiverCurrentPlanTasks = z.union([
  z.strictObject({ view: currentCaregiverPlanView, state: z.literal('UNAVAILABLE') }),
  CaregiverExecutionTaskCollection.extend({ view: currentCaregiverPlanView, state: z.literal('AVAILABLE') }),
]);

const ownClosedExecutionReferenceView = z.literal('OWN_CLOSED_EXECUTION_REFERENCE');
export const CaregiverOwnClosedExecutionReference = z.union([
  z.strictObject({ view: ownClosedExecutionReferenceView, state: z.literal('UNAVAILABLE') }),
  z.strictObject({ view: ownClosedExecutionReferenceView, state: z.literal('AVAILABLE'), planVersionId: commandUuid }),
]);

const CaregiverExecutionFollowupView = z.strictObject({
  id: commandUuid,
  planVersionId: commandUuid,
  revision: version,
  reviewAt: feedbackTime,
  trackingMode: z.literal('USER_INITIATED_RETURN'),
  status: z.enum(['SCHEDULED', 'CANCELLED']),
  cancelledAt: feedbackTime.nullable(),
});
export const CaregiverExecutionFollowupCollection = z.strictObject({
  planVersionId: commandUuid,
  items: z.array(CaregiverExecutionFollowupView),
});

const currentConfirmedReturnView = z.literal('CURRENT_CONFIRMED_RETURN');
export const CaregiverCurrentConfirmedReturn = z.union([
  z.strictObject({ view: currentConfirmedReturnView, state: z.literal('UNAVAILABLE') }),
  z.strictObject({
    view: currentConfirmedReturnView,
    state: z.enum(['SCHEDULED', 'CANCELLED']),
    dueAt: z.iso.datetime({ precision: 6 }),
    timezone: z.string().min(1),
    trackingMode: z.literal('USER_INITIATED_RETURN'),
  }),
]);

const currentResumedReturnView = z.literal('CURRENT_RESUMED_RETURN');
export const CaregiverCurrentResumedReturn = z.union([
  z.strictObject({ view: currentResumedReturnView, state: z.literal('UNAVAILABLE') }),
  z.strictObject({
    view: currentResumedReturnView, state: z.literal('SCHEDULED'),
    dueAt: z.iso.datetime({ precision: 6 }), timezone: z.string().min(1),
    trackingMode: z.literal('USER_INITIATED_RETURN'),
  }),
]);

const confirmedReturnReviewEntryView = z.literal('CURRENT_CONFIRMED_RETURN_REVIEW_ENTRY');
export const CaregiverConfirmedReturnReviewEntry = z.union([
  z.strictObject({ view: confirmedReturnReviewEntryView, state: z.literal('UNAVAILABLE') }),
  z.strictObject({
    view: confirmedReturnReviewEntryView,
    state: z.literal('SCHEDULED'),
    dueAt: z.iso.datetime({ precision: 6 }),
    timezone: z.string().min(1),
    trackingMode: z.literal('USER_INITIATED_RETURN'),
    planVersionId: commandUuid,
  }),
]);

export const caregiverExecutionFeedbackSchemas = {
  CaregiverFeedbackId: commandUuid,
  CaregiverFeedbackVersion: version,
  CaregiverFeedbackTime: feedbackTime,
  CaregiverFeedbackText: feedbackText,
  CaregiverFeedbackTextList: feedbackTextList,
  CaregiverFeedbackSourceRef: feedbackSourceRef,
  CaregiverFeedbackSourceRefs: feedbackSourceRefs,
  CaregiverReportedExecution: caregiverReportedExecution,
  CaregiverCheckinRequest,
  CaregiverCheckinReceipt,
  CaregiverCheckinView,
  CaregiverExecutionTaskView,
  CaregiverExecutionTaskCollection,
  CaregiverExecutionFollowupView,
  CaregiverExecutionFollowupCollection,
  CaregiverFeedbackError,
  CaregiverFeedbackUnauthenticated,
  CaregiverFeedbackInternalError,
};

// T007: the mechanical OPEN contract remains byte-for-byte compatible. Complete
// is a separate strict branch; no other-scope command is admitted.
export const CaregiverOpenReviewRequest = z.strictObject({
  operation: z.literal('OPEN'), planVersionId: commandUuid,
});
const completeReview = {
  operation: z.literal('COMPLETE'), planVersionId: commandUuid,
  review: z.strictObject({ id: commandUuid, version }),
  rationale: feedbackText, sourceRefs: feedbackSourceRefs,
};
export const CaregiverCompleteReviewRequest = z.discriminatedUnion('requestedNextAction', [
  z.strictObject({ ...completeReview, requestedNextAction: z.literal('CONTINUE'),
    nextReview: z.strictObject({ dueAt: z.iso.datetime({ offset: true }), timezone: feedbackText }) }),
  z.strictObject({ ...completeReview, requestedNextAction: z.literal('ADJUST_PLAN') }),
  z.strictObject({ ...completeReview, requestedNextAction: z.literal('REASSESS') }),
]);
export type CaregiverReviewCompletionRequest = z.infer<typeof CaregiverCompleteReviewRequest>;
const voluntaryPlan = z.strictObject({ id: commandUuid, version, contentHash });
const pauseReview = z.strictObject({ id: commandUuid, version: z.literal(1) });
const resumedReview = z.strictObject({ id: commandUuid, version: z.literal(2) });
const resumeNode = z.strictObject({ dueAt: z.iso.datetime({ offset: true }), timezone: feedbackText });
export const CaregiverPausePlanRequest = z.strictObject({
  operation: z.literal('PAUSE_PLAN'), planVersionId: commandUuid, review: pauseReview,
});
export const CaregiverResumePlanRequest = z.strictObject({
  operation: z.literal('RESUME_PLAN'), planVersionId: commandUuid, review: resumedReview, nextReview: resumeNode,
});
export const CaregiverVoluntaryPlanMutation = z.discriminatedUnion('operation', [CaregiverPausePlanRequest, CaregiverResumePlanRequest]);
const waitText = feedbackText.max(8000);
const waitObservationState = z.enum(['NO_CHANGE', 'UNKNOWN', 'NOT_OBSERVED']);
const waitObservationAnswer = z.union([
  z.strictObject({ state: z.literal('OBSERVED_CHANGE'), statement: waitText }),
  z.strictObject({ state: waitObservationState, statement: waitText.optional() }),
]);
const reviewWaitChoice = z.strictObject({ taskId: commandUuid, checkinId: commandUuid, observationMethod: feedbackText });
const waitReviewRef = { planVersionId: commandUuid, review: pauseReview };
export const CaregiverReviewWaitRequest = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('WAIT'), ...waitReviewRef, taskId: commandUuid, checkinId: commandUuid, reason: waitText }),
  z.strictObject({ operation: z.literal('REPORT_WAIT_OBSERVATION'), waitId: commandUuid, answer: waitObservationAnswer }),
  z.strictObject({ operation: z.literal('RESUME_AFTER_INFORMATION'), waitId: commandUuid, reportId: commandUuid }),
]);
const waitReceiptFields = { caseId: commandUuid, caseVersion: version, waitId: commandUuid,
  actorPersonId: commandUuid, recordedAt: feedbackTime };
const waitReceipt = reviewWaitChoice.extend({
  operation: z.literal('WAIT'), ...waitReceiptFields, ...waitReviewRef, reason: waitText,
  nextAction: z.literal('WAIT'), expectedInformation: z.literal('CAREGIVER_OBSERVATION_REPORT'),
  reentryCondition: z.literal('CAREGIVER_REPORT_AND_CONFIRM_RESUME'),
});
const waitStatementSource = { statement: waitText, sourceRef: z.strictObject({ type: z.literal('ASSERTION'), id: commandUuid }) };
const waitReportResult = z.union([
  z.strictObject({ state: z.enum(['OBSERVED_CHANGE', 'NO_CHANGE', 'UNKNOWN', 'NOT_OBSERVED']), ...waitStatementSource }),
  z.strictObject({ state: waitObservationState }),
]);
const waitReportReceipt = z.strictObject({
  operation: z.literal('REPORT_WAIT_OBSERVATION'), ...waitReceiptFields, reportId: commandUuid, result: waitReportResult,
});
const waitResumeReceipt = z.strictObject({
  operation: z.literal('RESUME_AFTER_INFORMATION'), ...waitReceiptFields, ...waitReviewRef, reportId: commandUuid,
});
export const CaregiverReviewWaitReceipt = z.discriminatedUnion('operation', [waitReceipt, waitReportReceipt, waitResumeReceipt]);
export const CaregiverReviewWaitHistoryEntry = z.strictObject({
  wait: waitReceipt,
  report: z.union([z.strictObject({ state: z.enum(['NOT_REPORTED', 'UNAVAILABLE']) }),
    z.strictObject({ state: z.literal('REPORTED'), receipt: waitReportReceipt })]),
  resume: waitResumeReceipt.nullable(),
});
const waitView = z.literal('WAIT_FOR_OWN_OBSERVATION');
export const CaregiverReviewWaitView = z.discriminatedUnion('state', [
  z.strictObject({ view: waitView, state: z.literal('UNAVAILABLE') }),
  z.strictObject({ view: waitView, state: z.literal('AVAILABLE'), review_scope: z.literal('CASE_OVERALL'),
    target: z.discriminatedUnion('operation', [
      z.strictObject({ operation: z.literal('WAIT'), ...waitReviewRef, items: z.array(reviewWaitChoice).min(1) }),
      z.strictObject({ operation: z.literal('REPORT_WAIT_OBSERVATION'), ...waitReviewRef, waitId: commandUuid,
        taskId: commandUuid, observationMethod: feedbackText }),
      z.strictObject({ operation: z.literal('RESUME_AFTER_INFORMATION'), ...waitReviewRef, waitId: commandUuid, reportId: commandUuid }),
    ]).nullable(),
    history: z.array(CaregiverReviewWaitHistoryEntry),
  }),
]);

export const CaregiverMaintenanceRequest = z.strictObject({
  operation: z.literal('ENTER_MAINTENANCE'), planVersionId: commandUuid,
  review: pauseReview, sourceRefs: feedbackSourceRefs.min(1),
});
const maintenanceItems = z.array(feedbackText).min(1);
export const CaregiverMaintenanceView = z.strictObject({
  id: commandUuid, version: z.literal(1), review: resumedReview, planVersionId: commandUuid,
  caseVersion: version, enteredAt: feedbackTime, stableConditions: maintenanceItems,
  retainedPractices: maintenanceItems, checkpoints: z.array(z.iso.datetime()).min(1),
  relapseSignals: maintenanceItems, reentryConditions: maintenanceItems,
});
const protectionView = z.literal('REVIEW_PROTECTION_OBSERVATIONS');
const protectionOperation = z.literal('RECORD_REVIEW_PROTECTION_OBSERVATION');
const protectionDefinitionRef = z.string().regex(/^[a-f0-9]{64}$/);
const protectionConditionIndex = z.number().int().nonnegative();
const protectionSource = z.strictObject({ type: z.literal('OBSERVATION'), id: commandUuid });
const knownObservation = z.discriminatedUnion('type', [
  z.strictObject({ state: z.literal('KNOWN'), type: z.literal('TEXT'), valueText: z.string() }),
  z.strictObject({ state: z.literal('KNOWN'), type: z.literal('NUMBER'), valueNumber: z.number(), unit: z.string().optional() }),
  z.strictObject({ state: z.literal('KNOWN'), type: z.literal('BOOLEAN'), valueBoolean: z.boolean() }),
]);
const observationValue = z.union([knownObservation,
  z.strictObject({ state: z.enum(['UNKNOWN', 'NOT_COLLECTED', 'DECLINED', 'NOT_APPLICABLE']) }),
]);
const knownTime = { occurredTimeState: z.literal('KNOWN'), occurredAt: feedbackTime };
const unknownTime = { occurredTimeState: z.literal('UNKNOWN'), occurredAt: z.null() };
const protectionTarget = {
  planVersionId: commandUuid, review: pauseReview, goal: z.strictObject({ id: commandUuid, version }),
};
const protectionCommand = { operation: protectionOperation, ...protectionTarget,
  conditionIndex: protectionConditionIndex, definitionRef: protectionDefinitionRef };
export const CaregiverProtectionObservationRequest = z.discriminatedUnion('occurredTimeState', [
  z.strictObject({ ...protectionCommand, ...knownTime, value: observationValue }),
  z.strictObject({ ...protectionCommand, ...unknownTime, value: observationValue }),
]);
const protectionCase = { caseId: commandUuid, caseVersion: version };
const observationIdentity = { sourceRef: protectionSource, recordedAt: feedbackTime };
export const CaregiverProtectionObservationReceipt = z.strictObject({
  ...protectionCommand, ...protectionCase, ...observationIdentity,
});
const protectionChoice = z.discriminatedUnion('occurredTimeState', [
  z.strictObject({ ...observationIdentity, ...knownTime, value: knownObservation }),
  z.strictObject({ ...observationIdentity, ...unknownTime, value: knownObservation }),
]);
const protectionInput = {
  valueStates: z.array(z.enum(['KNOWN','UNKNOWN','NOT_COLLECTED','DECLINED','NOT_APPLICABLE'])).min(1),
  occurredTimeStates: z.array(z.enum(['KNOWN','UNKNOWN'])).min(1),
};
export const CaregiverProtectionObservationView = z.discriminatedUnion('state', [
  z.strictObject({ view: protectionView, state: z.literal('UNAVAILABLE') }),
  z.strictObject({ view: protectionView, state: z.literal('AVAILABLE'), ...protectionCase, ...protectionTarget,
    conditions: z.array(z.strictObject({ conditionIndex: protectionConditionIndex, condition: feedbackText,
      observationMethod: feedbackText, definitionRef: protectionDefinitionRef,
      input: z.union([
        z.strictObject({ valueType: z.literal('NUMBER'), unit: z.string().optional(), ...protectionInput }),
        z.strictObject({ valueType: z.enum(['TEXT','BOOLEAN']), ...protectionInput }),
      ]), choices: z.array(protectionChoice),
    })).min(1),
  }),
]);

export const CaregiverReviewMutationRequest = z.union([
  CaregiverOpenReviewRequest, CaregiverCompleteReviewRequest, CaregiverVoluntaryPlanMutation, CaregiverReviewWaitRequest, CaregiverMaintenanceRequest, CaregiverProtectionObservationRequest,
]);
const voluntaryDecision = {
  caseId: commandUuid, caseVersion: version, plan: voluntaryPlan, review: resumedReview,
  review_scope: z.literal('CASE_OVERALL'), actorPersonId: commandUuid, decidedAt: feedbackTime,
};
export const CaregiverPausePlanReceipt = z.strictObject({
  operation: z.literal('PAUSE_PLAN'), ...voluntaryDecision, nextAction: z.literal('PAUSE'),
  basis: z.literal('CAREGIVER_CHOICE'), planStatus: z.literal('PAUSED'),
});
export const CaregiverResumePlanReceipt = z.strictObject({
  operation: z.literal('RESUME_PLAN'), ...voluntaryDecision, planStatus: z.literal('ACTIVE'),
  nextReview: z.strictObject({ id: commandUuid, revision: version, dueAt: feedbackTime, timezone: feedbackText }),
});
export const CaregiverVoluntaryPlanReceipt = z.discriminatedUnion('operation', [CaregiverPausePlanReceipt, CaregiverResumePlanReceipt]);
export const CaregiverVoluntaryPlanHistory = z.array(z.strictObject({
  pause: CaregiverPausePlanReceipt, resume: CaregiverResumePlanReceipt.nullable(),
}));
const voluntaryView = z.literal('VOLUNTARY_PAUSE');
export const CaregiverVoluntaryPlanView = z.discriminatedUnion('state', [
  z.strictObject({ view: voluntaryView, state: z.literal('UNAVAILABLE') }),
  z.strictObject({
    view: voluntaryView, state: z.literal('AVAILABLE'), review_scope: z.literal('CASE_OVERALL'),
    plan: voluntaryPlan, planStatus: z.enum(['ACTIVE', 'PAUSED', 'SUPERSEDED']),
    target: z.discriminatedUnion('operation', [
      z.strictObject({ operation: z.literal('PAUSE_PLAN'), review: pauseReview }),
      z.strictObject({ operation: z.literal('RESUME_PLAN'), review: resumedReview }),
    ]).nullable(),
    history: CaregiverVoluntaryPlanHistory,
  }),
]);
export const CaregiverReviewHistoryQuery = z.union([
  z.strictObject({ view: z.literal('FULL_HISTORY') }),
  z.strictObject({ planVersionId: commandUuid, view: z.literal('FULL_HISTORY').optional() }),
  z.strictObject({ planVersionId: commandUuid.optional(), view: voluntaryView }),
  z.strictObject({ view: waitView }),
  z.strictObject({ view: protectionView }),
  z.strictObject({ view: z.literal('MAINTENANCE'), planVersionId: commandUuid }),
]);
const reviewGoal = CaregiverDraftVersionResponse.shape.goal.extend({
  targetDescription: z.string().min(1), observationMethod: z.string().min(1),
  observationWindow: z.string().min(1), reviewPoint: z.string().min(1),
  baselineRefs: feedbackSourceRefs,
});
export const CaregiverReviewPlanSnapshot = z.strictObject({
  id: commandUuid, version, contentHash, caseId: commandUuid, ownerPersonId: commandUuid,
  planFormat: z.literal('ACTION_PLAN'), rationale: z.string(), tasks: z.array(caregiverDraftTask),
  reviewAt: feedbackTime, reviewConditions: textList, adjustConditions: textList,
  pauseConditions: textList, safetyConditions: textList, release: exactRelease,
  interventionInstanceId: commandUuid, interventionRationale: z.string(),
  confirmation: z.strictObject({ actorPersonId: commandUuid, confirmedAt: feedbackTime }),
});
export const CaregiverReviewSourceIndexEntry = z.strictObject({
  ref: feedbackSourceRef, sourcePersonId: commandUuid.nullable(), subjectPersonId: commandUuid.nullable(),
  sourceKind: z.enum(['SELF_STATEMENT','GUARDIAN_OBSERVATION','GUARDIAN_RELAY','OTHER_MEMBER_RELAY',
    'MANUAL_DEVICE_DATA','STAFF_RECORD','AI_HYPOTHESIS','SOURCE_CONFIRMED']).nullable(),
  occurredTimeState: z.enum(['KNOWN','UNKNOWN']).nullable(), occurredAt: feedbackTime.nullable(),
  recordedAt: feedbackTime, validFrom: feedbackTime.nullable(), validUntil: feedbackTime.nullable(),
  confirmationStatus: z.enum(['UNCONFIRMED','SOURCE_CONFIRMED','DISPUTED']).nullable(),
  conflictGroupId: commandUuid.nullable(), assertionKind: z.enum(['STATEMENT','FACT','HYPOTHESIS']).nullable(),
  observationValueState: z.enum(['KNOWN','UNKNOWN','NOT_COLLECTED','DECLINED','NOT_APPLICABLE']).nullable(),
});
const reviewUncertainty = textList.min(1).superRefine((values, context) => {
  if (!values.includes('NOT_ASSESSED')) context.addIssue({ code: 'custom', message: 'NOT_ASSESSED is required' });
}).meta({ contains: { const: 'NOT_ASSESSED' } });
export const CaregiverReviewOpenView = z.strictObject({
  id: commandUuid, version: z.literal(1), caseId: commandUuid, caseVersion: version,
  planVersionId: commandUuid, review_scope: z.literal('CASE_OVERALL'),
  goal: reviewGoal, goalParentActions: textList, formulationSnapshot: ProblemFormulation.safeExtend({
    // Preserve the original runtime refinements and project their frozen JSON
    // constraints; do not change the shared Formulation schema or source owner.
    conflicts: z.array(ProblemFormulation.shape.conflicts.element.safeExtend({
      evidenceRefs: ProblemFormulation.shape.conflicts.element.shape.evidenceRefs.unwrap().meta({ uniqueItems: true }).optional(),
    }).meta({ anyOf: [{ required: ['conflictGroupId'] },
      { required: ['evidenceRefs'], properties: { evidenceRefs: { minItems: 2 } } }] })),
  }),
  planSnapshot: CaregiverReviewPlanSnapshot, executionSnapshot: CaregiverExecutionTaskCollection,
  sourceIndex: z.array(CaregiverReviewSourceIndexEntry), checkinRefs: feedbackSourceRefs,
  executionState: caregiverReportedExecution,
  benefits: z.array(feedbackSourceRef).max(0), adverseObservations: z.array(feedbackSourceRef).max(0),
  protectiveConditionObservations: z.array(feedbackSourceRef).max(0), uncertainty: reviewUncertainty,
  nextAction: z.null(), completionBasis: z.null(), reviewerSource: commandUuid, openedAt: feedbackTime,
  trigger: z.enum(['DUE','MANUAL']), assessmentStatus: z.literal('NOT_ASSESSED'),
});
export const CaregiverReviewCollection = z.strictObject({ planVersionId: commandUuid, items: z.array(CaregiverReviewOpenView) });
export const CaregiverReviewCompletionBasis = z.strictObject({ rationale: feedbackText, sourceRefs: feedbackSourceRefs });
export const CaregiverReviewCompletedView = CaregiverReviewOpenView.omit({ assessmentStatus: true }).extend({
  version: z.literal(2), nextAction: z.enum(['CONTINUE', 'ADJUST_PLAN', 'REASSESS']),
  completedAt: feedbackTime, completionBasis: CaregiverReviewCompletionBasis.nullable(),
  benefits: feedbackSourceRefs, adverseObservations: feedbackSourceRefs,
  protectiveConditionObservations: feedbackSourceRefs, uncertainty: textList,
});
export type CaregiverCompletedReview = z.infer<typeof CaregiverReviewCompletedView>;
export const CaregiverReviewVersionView = z.discriminatedUnion('version', [CaregiverReviewOpenView, CaregiverReviewCompletedView]);
export const CaregiverStoredReviewCollection = z.strictObject({ planVersionId: commandUuid, items: z.array(z.union([
  CaregiverReviewVersionView, CaregiverReviewCompletedView.extend({ nextAction: z.literal('MAINTENANCE'), completionBasis: z.null() }),
])) });
// A historical marker is never accepted as a signed database snapshot.
export const CaregiverReviewFullHistoryCollection = CaregiverStoredReviewCollection.extend({
  items: z.array(z.union([
    ...CaregiverStoredReviewCollection.shape.items.element.options,
    z.strictObject({ id: commandUuid, version: z.literal(2), completedAt: feedbackTime,
      state: z.literal('COMPLETED_BASIS_EXPIRED') }),
  ])),
});
export const CaregiverReviewMutationResponse = z.union([CaregiverReviewVersionView, CaregiverVoluntaryPlanReceipt, CaregiverReviewWaitReceipt, CaregiverMaintenanceView, CaregiverProtectionObservationReceipt]);
export const CaregiverReviewReadResponse = z.union([CaregiverReviewFullHistoryCollection, CaregiverVoluntaryPlanView, CaregiverReviewWaitView, CaregiverMaintenanceView, CaregiverProtectionObservationView]);
export const CaregiverReviewNotFound = CaregiverFeedbackError.extend({ code: z.literal('CASE_NOT_FOUND') });
export const CaregiverReviewUnauthenticated = CaregiverFeedbackError.extend({ code: z.literal('UNAUTHENTICATED') });
export const CaregiverReviewInternalError = CaregiverFeedbackError.extend({ code: z.literal('INTERNAL_ERROR') });
export const CaregiverReviewInvalid = CaregiverFeedbackError.extend({ code: z.literal('VALIDATION_ERROR') });
export const CaregiverReviewConflict = CaregiverFeedbackError.extend({ code: z.enum(['STALE_CASE_VERSION','REVIEW_ALREADY_OPEN',
  'REVIEW_BASIS_MISMATCH','CASE_NOT_CURRENT','SAFETY_HOLD_BLOCKED','IDEMPOTENCY_CONFLICT',
  'REVIEW_EVIDENCE_UNVERIFIED','REVIEW_EVIDENCE_BLOCKED','PLAN_NOT_CURRENT','REVIEW_ALREADY_COMPLETE']) });
export type CaregiverReviewSnapshot = z.infer<typeof CaregiverReviewOpenView>;
export const caregiverReviewSchemas = {
  CaregiverProtectionObservationRequest, CaregiverProtectionObservationReceipt, CaregiverProtectionObservationView,
  CaregiverOpenReviewRequest, CaregiverReviewOpenView, CaregiverReviewCollection,
  CaregiverCompleteReviewRequest, CaregiverReviewMutationRequest, CaregiverReviewHistoryQuery,
  CaregiverReviewCompletionBasis, CaregiverReviewCompletedView, CaregiverReviewVersionView, CaregiverReviewFullHistoryCollection,
  CaregiverPausePlanRequest, CaregiverResumePlanRequest, CaregiverPausePlanReceipt, CaregiverResumePlanReceipt,
  CaregiverVoluntaryPlanView, CaregiverReviewMutationResponse, CaregiverReviewReadResponse,
  CaregiverReviewPlanSnapshot, CaregiverReviewSourceIndexEntry,
  CaregiverReviewNotFound, CaregiverReviewInvalid, CaregiverReviewConflict,
  CaregiverReviewUnauthenticated, CaregiverReviewInternalError,
};
