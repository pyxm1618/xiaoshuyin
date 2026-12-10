import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * Slice 34 Group A typed projection of the two owned derived-Memory tables.
 * Migration 078 is the physical truth; this file only gives the domain layer a
 * typed, R4-safe read/write surface. It never declares any other memory table.
 */
export const derivedMemories = pgTable(
  'derived_memories',
  {
    memoryId: uuid('memory_id').notNull(),
    version: integer('version').notNull(),
    familyId: uuid('family_id').notNull(),
    caseId: uuid('case_id').notNull(),
    reporterPersonId: uuid('reporter_person_id').notNull(),
    subjectPersonId: uuid('subject_person_id').notNull(),
    logicalType: text('logical_type').notNull(),
    content: jsonb('content').notNull(),
    state: text('state').notNull(),
    purpose: text('purpose').notNull(),
    audience: text('audience').notNull(),
    generatedBy: text('generated_by').notNull(),
    generationRevision: text('generation_revision').notNull(),
    confidence: numeric('confidence'),
    admissionKey: text('admission_key').notNull(),
    validFrom: timestamp('valid_from', { withTimezone: true }).notNull(),
    validUntil: timestamp('valid_until', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    invalidatedAt: timestamp('invalidated_at', { withTimezone: true }),
    purgedAt: timestamp('purged_at', { withTimezone: true }),
  },
  (table) => [
    primaryKey({
      name: 'derived_memories_pkey',
      columns: [table.memoryId, table.version],
    }),
    unique('derived_memories_link_scope_key').on(
      table.memoryId,
      table.version,
      table.familyId,
      table.caseId
    ),
    unique('derived_memories_admission_key').on(table.admissionKey),
    uniqueIndex('derived_memories_identity_v1_key')
      .on(
        table.familyId,
        table.caseId,
        table.reporterPersonId,
        table.subjectPersonId,
        table.logicalType,
        table.purpose,
        table.audience
      )
      .where(sql`version = 1`),
    uniqueIndex('derived_memories_one_current')
      .on(table.memoryId)
      .where(sql`state = 'CURRENT'`),
    index('derived_memories_case_scope_idx').on(table.familyId, table.caseId, table.state),
    index('derived_memories_reporter_idx').on(table.reporterPersonId, table.state),
    check('derived_memories_version_positive', sql`version > 0`),
    check('derived_memories_logical_type_check', sql`logical_type = 'REPORTED_SLEEP_IMPACT'`),
    check('derived_memories_purpose_check', sql`purpose = 'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL'`),
    check('derived_memories_audience_check', sql`audience = 'REPORTING_MANAGER'`),
    check('derived_memories_state_check', sql`state IN ('CURRENT', 'INVALIDATED', 'PURGED')`),
  ]
).enableRLS();

export const memorySourceLinks = pgTable(
  'memory_source_links',
  {
    memoryId: uuid('memory_id').notNull(),
    version: integer('version').notNull(),
    familyId: uuid('family_id').notNull(),
    caseId: uuid('case_id').notNull(),
    sourceKind: text('source_kind').notNull(),
    sourceId: uuid('source_id').notNull(),
    sourceEventId: uuid('source_event_id').notNull(),
    sourceNodeCode: text('source_node_code').notNull(),
    sourcePackageVersion: text('source_package_version').notNull(),
    sourceNodeRevision: integer('source_node_revision').notNull(),
    sourceContentDigest: text('source_content_digest').notNull(),
    sourceOccurredTimeState: text('source_occurred_time_state').notNull(),
    sourceConfirmationStatus: text('source_confirmation_status').notNull(),
    subjectPersonId: uuid('subject_person_id').notNull(),
    reporterPersonId: uuid('reporter_person_id').notNull(),
    authorizationKind: text('authorization_kind').notNull(),
    authorizationRef: text('authorization_ref').notNull(),
    authorizationValidFrom: timestamp('authorization_valid_from', { withTimezone: true }).notNull(),
    authorizationValidUntil: timestamp('authorization_valid_until', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      name: 'memory_source_links_pkey',
      columns: [
        table.memoryId,
        table.version,
        table.sourceKind,
        table.sourceId,
      ],
    }),
    index('memory_source_links_reverse_idx').on(
      table.familyId,
      table.caseId,
      table.sourceKind,
      table.sourceId
    ),
    index('memory_source_links_event_idx').on(
      table.familyId,
      table.caseId,
      table.sourceEventId
    ),
    check('memory_source_links_kind_check', sql`source_kind = 'EVIDENCE_ASSERTION'`),
    check('memory_source_links_node_check', sql`source_node_code = 'A1001'`),
  ]
).enableRLS();
