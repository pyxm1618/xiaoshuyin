import { z } from 'zod';
import { ErrorSchema, InternalError, UnauthenticatedError } from './schemas.js';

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

const caregiverReportedExecution = z.enum(['UNKNOWN', 'IN_PROGRESS', 'PARTIAL', 'COMPLETED', 'NOT_EXECUTED']);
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
