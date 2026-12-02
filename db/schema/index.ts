/**
 * drizzle-kit schema entry (V1技术设计 §7.0).
 *
 * The typed projection lives in `packages/domain/src/safety/schema.ts` so that
 * Slice 9 data access stays inside `packages/**`. This file exists only because
 * `db/drizzle.config.ts` points drizzle-kit at `./db/schema`.
 *
 * Never duplicate table definitions here: one Drizzle schema truth only.
 */

import { sql } from 'drizzle-orm';
import { check, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export * from '../../packages/domain/src/safety/schema.js';export * from '../../packages/domain/src/compliance/schema.js';
export * from '../../packages/domain/src/scene-runtime-schema.js';
export * from '../../packages/domain/src/phone-use-contract-schema.js';

export * from '../../packages/domain/src/intervention-definition-schema.js';

export * from '../../packages/domain/src/dense-retrieval-schema.js';

export const aiRuns = pgTable('ai_runs', {
  id: uuid('id').primaryKey().default(sql`uuidv7()`),
  messageId: uuid('message_id').notNull().unique(),
  familyId: uuid('family_id').notNull(),
  caseId: uuid('case_id').notNull(),
  actorAccountId: uuid('actor_account_id').notNull(),
  actorPersonId: uuid('actor_person_id').notNull(),
  caseVersion: integer('case_version').notNull(),
  purpose: text('purpose').notNull(),
  status: text('status').notNull(),
  errorCode: text('error_code').notNull(),
  completedAt: timestamp('completed_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
}, (table) => [
  check('ai_runs_case_version_positive', sql`${table.caseVersion} > 0`),
  check('ai_runs_ingress_purpose', sql`${table.purpose} = 'FAMILY_MANAGEMENT'`),
  check('ai_runs_ingress_status', sql`${table.status} = 'FAILED'`),
  check('ai_runs_ingress_error', sql`${table.errorCode} = 'DIALOGUE_RUNTIME_UNAVAILABLE'`),
]).enableRLS();
