/**
 * Slice 35 — Referral transport contracts.
 *
 * Strict, closed request shapes only. Clients never supply actor, authority,
 * evidence truth, resource approval or Referral status.
 */
import { z } from 'zod';

const MAX_INT = 2147483647;
const UUID = z.string().uuid();
const POSITIVE_INT = z.number().int().min(1).max(MAX_INT);

const OPAQUE_LOCATOR = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);

export const ReferralEvidenceRefSchema = z.strictObject({
  sourceId: OPAQUE_LOCATOR,
  recordId: OPAQUE_LOCATOR,
  recordVersion: OPAQUE_LOCATOR,
});

export const ReferralStatusSchema = z.enum([
  'PROPOSED',
  'ACCEPTED',
  'CONTACTED',
  'CONNECTED',
  'DECLINED',
  'UNREACHABLE',
]);

export const CreateReferralRequest = z.strictObject({
  resourceId: UUID,
  resourceVersion: POSITIVE_INT,
});

/** Accept/Decline carry no client facts. */
export const ReferralCommandRequest = z.strictObject({});

export const StaffReferralContactedRequest = z.strictObject({
  evidenceRef: ReferralEvidenceRefSchema,
});

export const StaffReferralConnectedRequest = z.strictObject({
  handoffEvidenceRef: ReferralEvidenceRefSchema,
});

export const StaffReferralUnreachableRequest = z.strictObject({
  evidenceRefs: z.array(ReferralEvidenceRefSchema).min(1),
});

export const ReferralReceiptResponse = z.strictObject({
  id: UUID,
  caseId: UUID,
  status: ReferralStatusSchema,
  version: POSITIVE_INT,
  recordedAt: z.iso.datetime(),
});

export const StaffReferralWorkItemsResponse = z.strictObject({
  caseId: UUID,
  items: z.array(z.strictObject({
    referralId: UUID,
    status: z.enum(['ACCEPTED', 'CONTACTED']),
    version: POSITIVE_INT,
    recordedAt: z.iso.datetime(),
  })),
});

export const StaffReferralViewQuery = z.strictObject({ view: z.enum(['CONTACT_SELECTION', 'OUTCOME_SELECTION']).optional() });
export const StaffReferralContactSelectionResponse = z.strictObject({
  caseId: UUID,
  items: z.array(z.strictObject({
    referralId: UUID, status: z.literal('ACCEPTED'), version: POSITIVE_INT,
    serviceLabel: z.string().trim().min(1).max(80),
    contactEvents: z.array(z.strictObject({
      occurredAt: z.iso.datetime({offset:true}), description: z.string().trim().min(1).max(120),
      evidenceRef: ReferralEvidenceRefSchema,
    })).min(1),
  })),
});

const approvedDescription = z.string().trim().min(1).max(120);
const occurrenceTime = z.iso.datetime({offset:true});
export const StaffReferralOutcomeSelectionResponse = z.strictObject({
  caseId: UUID,
  items: z.array(z.strictObject({
    referralId: UUID, status: z.literal('CONTACTED'), version: POSITIVE_INT,
    serviceLabel: z.string().trim().min(1).max(80),
    outcomes: z.array(z.discriminatedUnion('kind', [
      z.strictObject({kind:z.literal('CONNECTED'), occurredAt:occurrenceTime, description:approvedDescription, handoffEvidenceRef:ReferralEvidenceRefSchema}),
      z.strictObject({kind:z.literal('UNREACHABLE'), description:approvedDescription,
        attempts:z.array(z.strictObject({occurredAt:occurrenceTime, evidenceRef:ReferralEvidenceRefSchema})).min(1)}),
    ])).min(1),
  })),
});
// Empty items is valid in every view; the outer schema must be anyOf.
export const StaffReferralReadResponse = z.union([StaffReferralWorkItemsResponse, StaffReferralContactSelectionResponse, StaffReferralOutcomeSelectionResponse]);

const ReferralResourceProjection = z.discriminatedUnion('availability', [
  z.strictObject({
    resourceId: UUID,
    resourceVersion: POSITIVE_INT,
    availability: z.literal('CURRENT'),
    displayName: z.string().min(1).max(200),
    contactPath: z.string().min(1).max(500),
  }),
  z.strictObject({
    resourceId: UUID,
    resourceVersion: POSITIVE_INT,
    availability: z.enum(['UNAVAILABLE', 'UNKNOWN']),
  }),
]);

export const ReferralListResponse = z.discriminatedUnion('resultKind', [
  z.strictObject({
    resultKind: z.literal('COMPLETE'),
    items: z.array(
      z.strictObject({
        id: UUID,
        status: ReferralStatusSchema,
        version: POSITIVE_INT,
        recordedAt: z.iso.datetime(),
        resource: ReferralResourceProjection,
      })
    ),
  }),
  z.strictObject({ resultKind: z.literal('UNKNOWN') }),
  z.strictObject({ resultKind: z.literal('UNAVAILABLE') }),
]);

export type ReferralReceiptResponseValue = z.infer<typeof ReferralReceiptResponse>;
export type ReferralListResponseValue = z.infer<typeof ReferralListResponse>;
