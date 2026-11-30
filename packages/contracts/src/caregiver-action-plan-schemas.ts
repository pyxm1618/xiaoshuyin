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
