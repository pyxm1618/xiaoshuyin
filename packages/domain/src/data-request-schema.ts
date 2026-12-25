import { sql } from 'drizzle-orm';
import { check, customType, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

export const dataRequests = pgTable('data_requests', {
  id: uuid('id').primaryKey().default(sql`uuidv7()`),
  requesterAccountId: uuid('requester_account_id').notNull(),
  requesterPersonId: uuid('requester_person_id').notNull(),
  familyId: uuid('family_id').notNull(),
  caseId: uuid('case_id').notNull(),
  messageId: uuid('message_id').notNull(),
  requestType: text('request_type').notNull().default('DELETE'),
  scopeKind: text('scope_kind').notNull().default('OWN_DIALOGUE_MESSAGE'),
  status: text('status').notNull().default('PENDING'),
  submittedAt: timestamp('submitted_at', { withTimezone: true, mode: 'string' }).notNull()
    .default(sql`clock_timestamp()`),
  verifiedAt: timestamp('verified_at', { withTimezone: true, mode: 'string' }),
  onlineDueAt: timestamp('online_due_at', { withTimezone: true, mode: 'string' }),
  scopeReviewClaimedAt: timestamp('scope_review_claimed_at', { withTimezone: true, mode: 'string' }),
  scopeReviewClaimAccountId: uuid('scope_review_claim_account_id'),
  scopeReviewClaimPersonId: uuid('scope_review_claim_person_id'),
  scopeReviewClaimAssignmentId: uuid('scope_review_claim_assignment_id'),
  scopeReviewClaimParentGrantId: uuid('scope_review_claim_parent_grant_id'),
}, (table) => [
  check('data_requests_scope_review_claim_complete', sql`num_nonnulls(${table.scopeReviewClaimedAt},
    ${table.scopeReviewClaimAccountId}, ${table.scopeReviewClaimPersonId}, ${table.scopeReviewClaimAssignmentId},
    ${table.scopeReviewClaimParentGrantId}) IN (0, 5)`),
  index('data_requests_unclaimed_scope_review').on(table.familyId, table.caseId, table.submittedAt.desc(), table.id.desc())
    .where(sql`${table.status} = 'PENDING' AND ${table.scopeReviewClaimedAt} IS NULL`),
  check('data_requests_request_type_check', sql`${table.requestType} = 'DELETE'`),
  check('data_requests_scope_kind_check', sql`${table.scopeKind} = 'OWN_DIALOGUE_MESSAGE'`),
  check('data_requests_status_check', sql`
    (${table.status} = 'PENDING' AND ${table.verifiedAt} IS NULL AND ${table.onlineDueAt} IS NULL)
    OR (${table.status} IN ('IN_PROGRESS','FAILED','PARTIAL')
      AND ${table.scopeReviewClaimedAt} IS NOT NULL AND ${table.verifiedAt} IS NOT NULL
      AND isfinite(${table.verifiedAt}) AND ${table.verifiedAt} >= ${table.scopeReviewClaimedAt}
      AND ${table.onlineDueAt} IS NOT NULL AND ${table.onlineDueAt} = ${table.verifiedAt} + interval '168 hours')`),
  uniqueIndex('data_requests_permanent_scope').on(table.requesterAccountId, table.requesterPersonId,
    table.requestType, table.scopeKind, table.familyId, table.caseId, table.messageId),
  uniqueIndex('data_requests_pending_scope').on(table.requesterAccountId, table.requesterPersonId,
    table.requestType, table.scopeKind, table.familyId, table.caseId, table.messageId)
    .where(sql`${table.status} = 'PENDING'`),
  index('data_requests_receipt_order').on(table.requesterAccountId, table.requesterPersonId,
    table.submittedAt.desc(), table.id.desc()),
]).enableRLS();

const binary = customType<{ data: Buffer }>({ dataType: () => 'bytea' });
export const dataRequestOwnReturnExports = pgTable('data_request_own_return_exports', {
  id: uuid('id').primaryKey().default(sql`uuidv7()`),
  requesterAccountId: uuid('requester_account_id').notNull(),
  requesterPersonId: uuid('requester_person_id').notNull(),
  familyId: uuid('family_id').notNull(),
  caseId: uuid('case_id').notNull(),
  planVersionId: uuid('plan_version_id').notNull(),
  reviewId: uuid('review_id').notNull(),
  sourceDigest: binary('source_digest').notNull(),
  attachment: binary('attachment').notNull(),
  generatedAt: timestamp('generated_at', { withTimezone: true, mode: 'string' }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'string' }).notNull(),
}, (table) => [
  index('data_request_return_expiry').on(table.expiresAt, table.id),
  index('data_request_return_source').on(table.requesterAccountId, table.caseId, table.reviewId, table.expiresAt),
  check('data_request_own_return_exports_source_digest_check', sql`octet_length(${table.sourceDigest}) = 32`),
  check('data_request_own_return_exports_attachment_check', sql`octet_length(${table.attachment}) BETWEEN 1 AND 1024`),
  check('data_request_own_return_exports_check', sql`isfinite(${table.expiresAt}) AND ${table.expiresAt} > ${table.generatedAt}`),
]).enableRLS();

// File payload and source identifiers never enter this durable identity binding.
export const ownReturnReceiptSubjects = pgTable('own_return_receipt_subjects', {
  eventId: uuid('event_id').primaryKey(),
  originalPersonId: uuid('original_person_id').notNull(),
}).enableRLS();
