import { z } from 'zod';

export const uuid = z.uuid().overwrite((value) => value.toLowerCase());
export const idempotencyKey = z.string().min(8).max(128);
const identity = { accountId: uuid, personId: uuid };
const grantFields = {
  ...identity,
  capability: z.string().min(1),
  validFrom: z.iso.datetime({ offset: true }),
  validUntil: z.iso.datetime({ offset: true }).nullable(),
};
export const grantInput = z.discriminatedUnion('scope', [
  z.strictObject({ ...grantFields, scope: z.literal('GLOBAL') }),
  z.strictObject({
    ...grantFields,
    scope: z.literal('CASE'),
    familyId: uuid,
    caseId: uuid,
    parentGrantId: uuid,
  }),
]);
export const revokeInput = z.strictObject({ assignmentId: uuid });
export const readInput = z.union([
  z.strictObject(identity),
  z.strictObject({ caseId: uuid }),
]);
export const assignment = z.strictObject({
  id: uuid,
  account_id: uuid,
  person_id: uuid,
  capability: z.string(),
  scope_type: z.enum(['GLOBAL', 'CASE']),
  family_id: uuid.nullable(),
  case_id: uuid.nullable(),
  capability_grant_id: uuid.nullable(),
  granted_by_account_id: uuid,
  granted_at: z.string(),
  valid_from: z.string(),
  valid_until: z.string().nullable(),
  revoked_by_account_id: uuid.nullable(),
  revoked_at: z.string().nullable(),
  created_at: z.string(),
});
export const inventoryEntry = assignment.extend({
  status: z.enum(['ACTIVE', 'REVOKED', 'EXPIRED', 'FUTURE', 'DISABLED', 'INVALID_PARENT']),
});

export const staffCapability = z.enum([
  'PROFESSIONAL_REVIEW', 'SAFETY_REVIEW', 'SAFETY_RESOLVE', 'DATA_RIGHTS',
  'QUALITY_REVIEW', 'EXCEPTION_SUPPORT', 'SERVICE_CONTROL',
]);
const [globalGrant, caseGrant] = grantInput.options;
export const staffGrantRequest = z.discriminatedUnion('scope', [
  globalGrant.extend({ capability: staffCapability }),
  caseGrant.extend({ capability: staffCapability }),
]);
export const staffMutationResponse = assignment.extend({ capability: staffCapability });
export const staffMutationHeaders = z.looseObject({ 'idempotency-key': idempotencyKey });
export const staffRevokeParams = z.strictObject({ grantId: uuid });
export const staffMeResponse = z.strictObject({
  staffPrincipal: z.strictObject(identity).nullable(),
  assignments: z.array(z.strictObject({
    id: uuid,
    capability: staffCapability,
    scope: z.enum(['GLOBAL', 'CASE']),
    familyId: uuid.nullable(),
    caseId: uuid.nullable(),
    parentGrantId: uuid.nullable(),
  })),
});

export const professionalCandidateQuery = z.strictObject({ after: uuid.optional() });
export const professionalCandidateList = z.strictObject({
  reviewEligibility: z.literal('NOT_ASSESSED'),
  items: z.array(z.strictObject({
    knowledgeId: uuid, versionId: uuid, semanticVersion: z.string(),
    revision: z.number().int().positive(), reviewState: z.enum(['PENDING', 'NEEDS_REVIEW']),
    updatedAt: z.iso.datetime({ precision: 3 }), sourceCount: z.number().int().nonnegative(),
  })).max(20),
  nextAfter: uuid.nullable(),
});

export const professionalReleasedVersionList = z.strictObject({
  reviewEligibility: z.literal('NOT_ASSESSED'),
  items: z.array(z.strictObject({
    versionId: uuid, semanticVersion: z.string().regex(/^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$/),
    revision: z.number().int().positive(), lifecycleStatus: z.enum(['PUBLISHED', 'SUPERSEDED', 'RETIRED', 'EXPIRED']),
    reviewState: z.enum(['PENDING', 'CURRENT', 'NEEDS_REVIEW']), validityState: z.enum(['UNKNOWN','VALID','INVALID']),
    releasedAt: z.iso.datetime({ precision: 3 }), updatedAt: z.iso.datetime({ precision: 3 }),
  })).max(20),
  nextAfter: uuid.nullable(),
});

// This is the only public selector shape. The old grant body remains identical.
export const staffTargetLabel = z.string().min(1).max(64).regex(/^[^\p{Cc}\p{Cf}]+$/u);
export const staffTargetChoice = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('GRANT'), displayLabel: staffTargetLabel, grant: staffGrantRequest }),
  z.strictObject({ action: z.literal('REVOKE'), displayLabel: staffTargetLabel, grantId: uuid,
    capability: staffCapability, scope: z.enum(['GLOBAL', 'CASE']) }),
]);
export const staffTargetSelectionResponse = z.strictObject({ items: z.array(staffTargetChoice).max(20) });

// SH01 is an administrative registration receipt, not a risk conclusion.
export const staffCurrentHoldParams = z.strictObject({ caseId: uuid });
export const staffCurrentHoldResponse = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('REGISTERED'), recordedAt: z.iso.datetime({ precision: 6 }) }),
  z.strictObject({ state: z.literal('NOT_REGISTERED') }),
  z.strictObject({ state: z.literal('UNAVAILABLE') }),
]);
export type StaffCurrentHoldResponse = z.infer<typeof staffCurrentHoldResponse>;
