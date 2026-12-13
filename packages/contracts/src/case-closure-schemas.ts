import { z } from 'zod';

const caregiverWithdrawal = z.literal('USER_WITHDREW');

export const CloseCaseRequest = z.strictObject({ reason: caregiverWithdrawal });
export const CloseCaseReceipt = z.strictObject({
  caseId: z.string().uuid(),
  status: z.literal('CLOSED'),
  phase: z.literal('CLOSED'),
  caseVersion: z.number().int().min(2).max(2147483647),
  closureReason: caregiverWithdrawal,
  closedAt: z.iso.datetime(),
});

export const CaregiverCaseClosure = z.strictObject({
  caseId: z.string().uuid(),
  closureReason: caregiverWithdrawal,
  closedAt: z.iso.datetime({ precision: 3 }),
});
