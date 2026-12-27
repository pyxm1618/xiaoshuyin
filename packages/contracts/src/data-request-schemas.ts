import { z } from 'zod';
import { MeResponse } from './schemas.js';

const RequestType = z.literal('DELETE');
const ScopeKind = z.literal('OWN_DIALOGUE_MESSAGE');
const PendingStatus = z.literal('PENDING');
export const DataRequestId = z.uuid();
export const DataRequestKey = z.string().min(8).max(128);
export const DataRequestView = z.literal('DATA_REQUEST_RECEIPTS');
export const DataRequestCursorQuery = z.string().min(1).max(128);
export const DataRequestIndexQuery = z.strictObject({
  view: DataRequestView,
  cursor: DataRequestCursorQuery.optional(),
});

export const CreateDataRequestBody = z.strictObject({
  type: RequestType,
  scope: z.strictObject({ kind: ScopeKind, caseId: DataRequestId, messageId: DataRequestId }),
});

export const DataRequestReceiptItem = z.strictObject({
  id: DataRequestId,
  type: RequestType,
  scopeKind: ScopeKind,
  submittedAt: z.iso.datetime(),
});
export const DataRequestReceipt = DataRequestReceiptItem.extend({ statusAtSubmission: PendingStatus });
export const DataRequestDetails = DataRequestReceiptItem.extend({ status: PendingStatus });
export const MeWithDataRequestReceiptsResponse = MeResponse.extend({
  dataRequestReceipts: z.strictObject({
    items: z.array(DataRequestReceiptItem).max(50),
    nextCursor: z.string().nullable(),
  }),
});
export const DataRequestCacheControl = z.literal('private, no-store');

export const DataRequestSourceChoiceView = z.literal('DATA_REQUEST_A2001_SOURCE_CHOICES');
export const DataRequestSourceSecond = z.iso.datetime({ precision: 0 }).refine(value => !value.startsWith('0000-'));
export const DataRequestSourceChoiceQuery = z.strictObject({
  view: DataRequestSourceChoiceView,
  caseId: DataRequestId,
  cursor: DataRequestSourceSecond.optional(),
});
const sourceChoiceFields = { kind: z.literal('A2001_FIRST_ANSWER'), recordedAt: DataRequestSourceSecond };
export const DataRequestSourceChoice = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('SELECTABLE'), ...sourceChoiceFields, messageId: DataRequestId }),
  z.strictObject({ state: z.literal('UNIDENTIFIABLE'), ...sourceChoiceFields }),
]);
export const MeWithDataRequestSourceChoicesResponse = MeResponse.extend({
  dataRequestSourceChoices: z.strictObject({
    items: z.array(DataRequestSourceChoice).max(50),
    hasUnavailableSource: z.boolean(),
    nextCursor: DataRequestSourceSecond.nullable(),
  }),
});

export const StaffDataRequestListQuery = z.strictObject({
  cursor: DataRequestCursorQuery.optional(),
  view: z.enum(['MY_CLAIMED_PENDING_SCOPE','MY_VERIFIED_PENDING_PROCESSING']).optional(),
});
export const StaffDataRequestClaimBody = z.strictObject({});
export const StaffDataRequestCaseParams = z.strictObject({ caseId: DataRequestId });
export const StaffDataRequestClaimParams = StaffDataRequestCaseParams.extend({ requestId: DataRequestId });
export const StaffDataRequestClaimReceipt = z.strictObject({ requestId: DataRequestId, claimedAt: z.iso.datetime() });
export const StaffDataRequestList = z.strictObject({
  items: z.array(DataRequestReceiptItem.omit({ id: true }).extend({ requestId: DataRequestId })).max(50),
  nextCursor: z.string().nullable(),
});
export const DataRequestClaimDetailQuery = z.strictObject({ view: z.literal('SCOPE_REVIEW_CLAIM') });
export const DataRequestDetailsWithClaim = DataRequestDetails.extend({
  scopeReviewClaim: StaffDataRequestClaimReceipt.omit({ requestId: true }).nullable(),
});

const verificationClock = {
  verifiedAt: z.iso.datetime({ precision: 6 }),
  onlineDueAt: z.iso.datetime({ precision: 6 }),
};
export const StaffDataRequestVerification = z.strictObject({ requestId: DataRequestId, ...verificationClock });
export const DataRequestProgress = DataRequestReceiptItem.extend({
  status: z.enum(['IN_PROGRESS', 'FAILED', 'PARTIAL']),
  ...verificationClock,
  pendingCategories: z.array(z.enum([
    'SOURCE', 'EVIDENCE', 'CASE_PLAN_TASK', 'AI_RUN_CONTEXT_CACHE', 'MEMORY_EMBEDDING_INDEX',
    'SCHEDULE_JOB', 'EXPORT', 'OBSERVABILITY', 'CONTROLLED_OBJECT',
  ])).min(1).max(9),
});
export const StaffVerifiedProcessingItem = z.strictObject({
  requestId: DataRequestId, status: DataRequestProgress.shape.status,
  ...verificationClock,
  pendingCategories: DataRequestProgress.shape.pendingCategories.refine(values => {
    const order = DataRequestProgress.shape.pendingCategories.element.options;
    return values.every((value,index) => index === 0 || order.indexOf(value) > order.indexOf(values[index-1]!));
  }).meta({ uniqueItems:true }),
});
export const StaffVerifiedProcessingList = z.strictObject({
  items: z.array(StaffVerifiedProcessingItem).max(50),
  nextCursor: z.string().min(5).max(128).regex(/^vp1\.[A-Za-z0-9_-]+$/).nullable(),
});
export const StaffWorkLists = z.union([StaffDataRequestList, StaffVerifiedProcessingList]);
export const DataRequestProgressWithClaim = DataRequestProgress.extend({
  scopeReviewClaim: StaffDataRequestClaimReceipt.omit({ requestId: true }),
});

export const OwnReturnAttachment = z.strictObject({
  state: z.enum(['SCHEDULED', 'CANCELLED']),
  dueAt: z.iso.datetime({ precision: 6 }),
  timezone: z.string().min(1),
});
export const CreateOwnReturnExport = z.strictObject({
  type: z.literal('EXPORT'),
  scope: z.strictObject({
    kind: z.literal('OWN_CONFIRMED_RETURN'),
    caseId: DataRequestId,
    expectedCaseVersion: z.number().int().min(1).max(2147483647),
    confirmedReturn: OwnReturnAttachment,
  }),
});
export const OwnReturnReceipt = z.strictObject({
  id: DataRequestId, type: z.literal('EXPORT'), scopeKind: z.literal('OWN_CONFIRMED_RETURN'),
  status: z.literal('READY'), expiresAt: z.iso.datetime(),
});
export const DataRequestSubmission = z.discriminatedUnion('type', [CreateDataRequestBody, CreateOwnReturnExport]);
export const DataRequestSubmissionReceipt = z.discriminatedUnion('type', [DataRequestReceipt, OwnReturnReceipt]);
export const OwnReturnDisposition = 'attachment; filename="confirmed-return.json"';

// Separate opt-in projections: DELETE receipts and staff views retain their old shapes.
export const OwnReturnReceiptScope = z.literal('OWN_CONFIRMED_RETURN');
export const OwnReturnHistoryQuery = DataRequestIndexQuery.extend({ scopeKind: OwnReturnReceiptScope });
export const OwnReturnDetailQuery = z.strictObject({ scopeKind: OwnReturnReceiptScope });
export const OwnReturnHistoryItem = z.strictObject({
  id: DataRequestId, type: z.literal('EXPORT'), scopeKind: OwnReturnReceiptScope,
  submittedAt: z.iso.datetime({ precision: 6 }),
});
export const OwnReturnHistoryResponse = z.strictObject({
  dataRequestReceipts: z.strictObject({ items: z.array(OwnReturnHistoryItem).max(50), nextCursor: z.string().nullable() }),
});
export const OwnReturnHistoryDetail = z.discriminatedUnion('availability', [
  OwnReturnHistoryItem.extend({ availability: z.literal('READY'), expiresAt: z.iso.datetime({ precision: 6 }) }),
  OwnReturnHistoryItem.extend({ availability: z.literal('UNAVAILABLE') }),
]);
