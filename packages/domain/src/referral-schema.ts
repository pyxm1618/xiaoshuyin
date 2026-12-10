/**
 * Slice 35 typed Drizzle projection; migration 079 is schema authority.
 * The transition graph, append-only guards and scope consistency checks are
 * enforced in the database; this projection mirrors only the stable columns.
 */
import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { cases } from './safety/schema.js';

export const REFERRAL_STATUSES = [
  'PROPOSED',
  'ACCEPTED',
  'CONTACTED',
  'CONNECTED',
  'DECLINED',
  'UNREACHABLE',
] as const;

export type ReferralStatus = (typeof REFERRAL_STATUSES)[number];

export const REFERRAL_STATUS = {
  PROPOSED: 'PROPOSED',
  ACCEPTED: 'ACCEPTED',
  CONTACTED: 'CONTACTED',
  CONNECTED: 'CONNECTED',
  DECLINED: 'DECLINED',
  UNREACHABLE: 'UNREACHABLE',
} as const satisfies Record<ReferralStatus, ReferralStatus>;

export const REFERRAL_PROVENANCES = ['APPROVED', 'TEST'] as const;
export type ReferralProvenance = (typeof REFERRAL_PROVENANCES)[number];

export const REFERRAL_APPROVAL_STATUSES = ['APPROVED', 'WITHDRAWN'] as const;
export type ReferralApprovalStatus = (typeof REFERRAL_APPROVAL_STATUSES)[number];

export const supportResources = pgTable('support_resources', {
  id: uuid('id').primaryKey().default(sql`uuidv7()`),
  resourceId: uuid('resource_id').notNull(),
  resourceVersion: integer('resource_version').notNull(),
  provenance: text('provenance').notNull(),
  sourceId: text('source_id').notNull(),
  sourceRecordId: text('source_record_id').notNull(),
  sourceRecordVersion: text('source_record_version').notNull(),
  contentHash: text('content_hash').notNull(),
  approvalRef: text('approval_ref').notNull(),
  approvalStatus: text('approval_status').notNull(),
  displayName: text('display_name').notNull(),
  contactPath: text('contact_path').notNull(),
  applicableAudience: text('applicable_audience').notNull(),
  applicableRegion: text('applicable_region').notNull(),
  applicablePurpose: text('applicable_purpose').notNull(),
  validFrom: timestamp('valid_from', { withTimezone: true }).notNull(),
  validUntil: timestamp('valid_until', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  unique('support_resources_version_identity_key').on(table.resourceId, table.resourceVersion),
  check('support_resources_version_check', sql`${table.resourceVersion} BETWEEN 1 AND 2147483647`),
  check('support_resources_provenance_check', sql`${table.provenance} IN ('APPROVED', 'TEST')`),
  check('support_resources_approval_status_check', sql`${table.approvalStatus} IN ('APPROVED', 'WITHDRAWN')`),
  check(
    'support_resources_validity_window_check',
    sql`${table.validUntil} IS NULL OR ${table.validUntil} > ${table.validFrom}`
  ),
]);

export const referrals = pgTable('referrals', {
  id: uuid('id').primaryKey().default(sql`uuidv7()`),
  caseId: uuid('case_id').notNull(),
  familyId: uuid('family_id').notNull(),
  resourceId: uuid('resource_id').notNull(),
  resourceVersion: integer('resource_version').notNull(),
  status: text('status').notNull().default('PROPOSED'),
  version: integer('version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  foreignKey({
    name: 'referrals_case_family_fk',
    columns: [table.caseId, table.familyId],
    foreignColumns: [cases.id, cases.familyId],
  }).onDelete('restrict'),
  foreignKey({
    name: 'referrals_resource_version_fk',
    columns: [table.resourceId, table.resourceVersion],
    foreignColumns: [supportResources.resourceId, supportResources.resourceVersion],
  }).onDelete('restrict'),
  index('referrals_family_case_idx').on(table.familyId, table.caseId, table.createdAt, table.id),
  index('referrals_case_idx').on(table.caseId, table.createdAt, table.id),
  check('referrals_status_check', sql`${table.status} IN ('PROPOSED', 'ACCEPTED', 'CONTACTED', 'CONNECTED', 'DECLINED', 'UNREACHABLE')`),
  check('referrals_version_check', sql`${table.version} BETWEEN 1 AND 2147483647`),
]);
