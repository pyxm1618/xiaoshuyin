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

export const StaffDataRequestListQuery = z.strictObject({ cursor: DataRequestCursorQuery.optional() });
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
