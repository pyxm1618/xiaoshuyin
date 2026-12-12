import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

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
}, (table) => [
  check('data_requests_request_type_check', sql`${table.requestType} = 'DELETE'`),
  check('data_requests_scope_kind_check', sql`${table.scopeKind} = 'OWN_DIALOGUE_MESSAGE'`),
  check('data_requests_status_check', sql`${table.status} = 'PENDING'`),
  uniqueIndex('data_requests_pending_scope').on(table.requesterAccountId, table.requesterPersonId,
    table.requestType, table.scopeKind, table.familyId, table.caseId, table.messageId)
    .where(sql`${table.status} = 'PENDING'`),
  index('data_requests_receipt_order').on(table.requesterAccountId, table.requesterPersonId,
    table.submittedAt.desc(), table.id.desc()),
]).enableRLS();
