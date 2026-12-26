import { z } from 'zod';

export const CreateCaseRecurrenceRequest = z.strictObject({
  intent: z.literal('CREATE_RECURRENCE'),
});

export const CreateCaseRecurrenceReceipt = z.strictObject({
  sourceCaseId: z.uuid(),
  caseId: z.uuid(),
  caseVersionAtCreation: z.literal(1),
  primaryAtCreation: z.boolean(),
});

export const CaseRecurrenceError = z.strictObject({
  code: z.string(),
  message: z.string(),
});

export const CaseRecurrenceNotFound = CaseRecurrenceError.extend({
  code: z.literal('CASE_NOT_FOUND'),
});

/** GET is indexed by the new round; the existing POST is indexed by the old one. */
export const CaseRecurrenceSourceQuery = z.strictObject({ view: z.literal('SOURCE') });
export const CaseRecurrenceSourceReceipt = z.strictObject({ view: z.literal('SOURCE'), sourceCaseId: z.uuid() });
