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
