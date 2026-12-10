/**
 * Slice 12 typed Drizzle projection of the reviewed Scene runtime tables.
 *
 * The SQL migration is the schema-change authority. This module is only a
 * type-safe projection and does not own Scene topology, routing or facts.
 */
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

export const sceneNodeStatus = pgEnum('scene_node_status', [
  'LOCKED',
  'AVAILABLE',
  'IN_PROGRESS',
  'COMPLETED',
  'SKIPPED',
  'BLOCKED',
]);

export const sceneNodeStates = pgTable('scene_node_states', {
  id: uuid('id').primaryKey().default(sql`uuidv7()`),
  familyId: uuid('family_id').notNull(),
  caseId: uuid('case_id').notNull(),
  scenePackageVersion: text('scene_package_version').notNull(),
  nodeCode: text('node_code').notNull(),
  sourceNodeCode: text('source_node_code').notNull(),
  status: sceneNodeStatus('status').notNull(),
  branchReasonCodes: text('branch_reason_codes').array().notNull().default(sql`ARRAY[]::text[]`),
  inputRefs: jsonb('input_refs').notNull().default(sql`'[]'::jsonb`),
  outputRefs: jsonb('output_refs').notNull().default(sql`'[]'::jsonb`),
  enteredAt: timestamp('entered_at', { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  revision: integer('revision').notNull().default(1),
  a2001VisitId: uuid('a2001_visit_id'),
}, table => [
  check('scene_node_states_a2001_visit_scope', sql`${table.nodeCode} = 'A2001' OR ${table.a2001VisitId} IS NULL`),
]);

/** W metadata only; the reviewed SQL owns the cross-table foreign keys and RLS. */
export const a2001FirstAnswerLinks = pgTable('a2001_first_answer_links', {
  nodeId: uuid('node_id').notNull(),
  visitId: uuid('visit_id').notNull(),
  caregiverPersonId: uuid('caregiver_person_id').notNull(),
  familyId: uuid('family_id').notNull(),
  caseId: uuid('case_id').notNull(),
  caseVersion: integer('case_version').notNull(),
  questionVersion: text('question_version').notNull(),
  messageId: uuid('message_id').notNull(),
}, table => [
  primaryKey({ name: 'a2001_first_answer_links_pkey', columns: [table.nodeId, table.visitId, table.caregiverPersonId] }),
  unique('a2001_first_answer_links_message_key').on(table.messageId),
  check('a2001_first_answer_links_case_version_positive', sql`${table.caseVersion} > 0`),
  check('a2001_first_answer_links_question_version_nonempty', sql`length(${table.questionVersion}) BETWEEN 1 AND 128 AND ${table.questionVersion} = btrim(${table.questionVersion})`),
]);

export const sceneArtifacts = pgTable('scene_artifacts', {
  id: uuid('id').primaryKey().default(sql`uuidv7()`),
  familyId: uuid('family_id').notNull(),
  caseId: uuid('case_id').notNull(),
  scenePackageVersion: text('scene_package_version').notNull(),
  artifactType: text('artifact_type').notNull(),
  schemaVersion: text('schema_version').notNull(),
  sourceNodeCode: text('source_node_code').notNull(),
  data: jsonb('data').notNull(),
  ownerPersonId: uuid('owner_person_id').notNull(),
  visibility: text('visibility').notNull(),
  sourceRefs: jsonb('source_refs').notNull().default(sql`'[]'::jsonb`),
  revision: integer('revision').notNull(),
  supersedesId: uuid('supersedes_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});


/**
 * Slice 13 bounded Target List projection. The SQL migration remains schema
 * authority; this is not a second target or workflow engine.
 */
export const digitalUseTargetItems = pgTable('digital_use_target_items', {
  id: uuid('id').primaryKey().default(sql`uuidv7()`),
  familyId: uuid('family_id').notNull(),
  caseId: uuid('case_id').notNull(),
  scenePackageVersion: text('scene_package_version').notNull(),
  targetCode: text('target_code').notNull(),
  selectionRevision: integer('selection_revision').notNull(),
  revision: integer('revision').notNull(),
  selected: boolean('selected').notNull(),
  concreteTargetText: text('concrete_target_text'),
  feasibilityPayload: jsonb('feasibility_payload'),
  progressPayload: jsonb('progress_payload'),
  progressEvidenceRefs: jsonb('progress_evidence_refs').notNull().default(sql`'[]'::jsonb`),
  helpHistoryRefs: jsonb('help_history_refs').notNull().default(sql`'[]'::jsonb`),
  sourceRefs: jsonb('source_refs').notNull().default(sql`'[]'::jsonb`),
  createdByPersonId: uuid('created_by_person_id').notNull(),
  supersedesId: uuid('supersedes_id'),
  supersededAt: timestamp('superseded_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
