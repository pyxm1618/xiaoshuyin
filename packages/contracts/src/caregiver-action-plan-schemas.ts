import { z } from 'zod';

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
const emptyOptions = z.tuple([]).meta({ prefixItems: undefined, items: undefined });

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
    options: emptyOptions,
  }),
  z.strictObject({
    ...base,
    goal: goalRef,
    availability: z.literal('NONE_ELIGIBLE'),
    reasonCode: z.literal('ELIGIBILITY_BLOCKED'),
    options: emptyOptions,
  }),
]);

export type CaregiverInterventionOptions = z.infer<typeof CaregiverInterventionOptionsResponse>;

const caregiverDraftTask = z.strictObject({
  ownerPersonId: z.string().uuid(),
  action: z.string().min(1),
  triggerOrCadence: z.string().min(1),
  observationMethod: z.string().min(1),
  supportOrBarrierPlan: z.string().min(1),
  requiredCollaboratorPersonIds: z.tuple([]),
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
