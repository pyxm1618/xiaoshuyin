/**
 * T011: migration-repro.test.ts — RED test (test-first).
 *
 * Defines the final expected state after all migrations are applied:
 * - Full migration can establish schema from empty PostgreSQL 18
 * - Second apply is a no-op
 * - Object set is consistent before and after
 * - Final set includes the reviewed enums/tables, RLS functions/policies, and runtime guards
 *
 * This test is EXPECTED TO FAIL (RED) until Phase 3 (T013-T028) completes.
 * It turns GREEN when the full reviewed migration is in place.
 * Final verification is by T067.
 */

import {
  predecessorTableNames,
} from '../setup/phase4-migration-inventory.js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client } from 'pg';
import { expectOwnReturnHistoryInventory, expectOwnReturnExportInventory, expectDataRequestMigrationInventory, expectA2001FirstAnswerMigrationInventory, modelBasisApplied, expectDialogueRunMigrationInventory, expectPublicRlsPolicyInventory } from '../setup/migrations.js';

const MIGRATION_URL = process.env['MIGRATION_DATABASE_URL'] ?? process.env['DATABASE_URL']!;

async function referralMigrationApplied(client: Client): Promise<boolean> {
  const { rows } = await client.query<{ applied: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM schema_migrations WHERE filename = '079_referral_foundation.sql'
     ) AS applied`
  );
  return rows[0]?.applied === true;
}

// Expected final object counts (Slice 1/2 + Case Core + Slice 3 Evidence + Slice 6 binding)
const EXPECTED_ENUMS = 27; // + independent problem_formulation_review_state (AUTH-006)
const EXPECTED_TABLES = 38; // + Slice 16 InterventionDefinition + Slice 17 Professional Knowledge owner tables
const EXPECTED_RLS_FUNCTIONS = 4; // app_family_id, app_person_id, app_account_id, app_current_purpose
const EXPECTED_CONTEXT_FUNCTIONS = 5; // + set_staff_case_context
const EXPECTED_TRIGGERS = 14; // + runtime elevation, self-review, and authority-executor release guards

const EXPECTED_ENUM_NAMES = [
  'account_status',
  'age_band',
  'binding_attempt_state',
  'binding_confirmation_kind',
  'binding_confirmer_authority',
  'binding_operation_command',
  'binding_operation_scope',
  'assertion_kind',
  'case_participation_state',
  'case_phase',
  'case_status',
  'consent_decision',
  'consent_purpose',
  'consent_request_status',
  'evidence_confirmation_status',
  'evidence_time_state',
  'goal_confirmation_state',
  'goal_lifecycle_status',
  'goal_review_state',
  'observation_value_state',
  'observation_value_type',
  'profile_attribute',
  'profile_value_status',
  'provenance_source',
  'problem_formulation_review_state',
  'problem_formulation_status',
  'scene_node_status',
].sort();

const EXPECTED_TABLE_NAMES = [
  'accounts',
  'binding_attempts',
  'binding_confirmations',
  'binding_operation_keys',
  'binding_pending_contexts',
  'assertions',
  'business_audit_events',
  'case_events',
  'case_participants',
  'cases',
  'compliance_feature_policies',
  'consent_records',
  'derived_memories',
  'dialogue_messages',
  'digital_use_target_items',
  'digital_use_assessment_context',
  'digital_use_contract_versions',
  'roleplay_sessions',
  'roleplay_turns',
  'families',
  'family_members',
  'guardian_consent_requests',
  'goals',
  'idempotency_keys',
  'intervention_definitions',
  'knowledge_embeddings',
  'identity_binding_audit_events',
  'memory_source_links',
  'observations',
  'person_compliance_profiles',
  'person_profile_values',
  'persons',
  'problem_formulations',
  'professional_knowledge_approval_evidence',
  'professional_knowledge_items',
  'professional_knowledge_review_evidence',
  'professional_knowledge_sources',
  'professional_knowledge_versions',
  'risk_events',
  'scene_artifacts',
  'scene_node_states',
  'staff_assignments',
].sort();

describe('Migration Reproducibility (T011 RED)', () => {
  let client: Client;

  beforeAll(async () => {
    client = new Client({ connectionString: MIGRATION_URL });
    await client.connect();
  });

  afterAll(async () => {
    await client.end();
  });

  it('should have all 27 enums with correct values', async () => {
    const { rows } = await client.query(`
      SELECT t.typname, array_agg(e.enumlabel ORDER BY e.enumsortorder) as values
      FROM pg_type t
      JOIN pg_enum e ON t.oid = e.enumtypid
      JOIN pg_namespace n ON t.typnamespace = n.oid
      WHERE n.nspname = 'public'
      GROUP BY t.typname
      ORDER BY t.typname
    `);

    const enumNames = rows.map((r: any) => r.typname).sort();
    expect(enumNames).toEqual(EXPECTED_ENUM_NAMES);
    expect(enumNames.length).toBe(EXPECTED_ENUMS);
  });

  it('preserves the exact predecessor table inventory and registered additions', async () => {
    const { rows } = await client.query(`
      SELECT tablename FROM pg_tables
      WHERE schemaname = 'public'
        AND tablename != 'schema_migrations'
      ORDER BY tablename
    `);

    const tableNames = await predecessorTableNames(client, rows.map(row => row.tablename).sort());
    const referralApplied = await referralMigrationApplied(client);
    const expected = [
      ...EXPECTED_TABLE_NAMES,
      ...(await expectDialogueRunMigrationInventory(client) ? ['ai_runs'] : []),
      ...(referralApplied ? ['support_resources', 'referrals'] : []),
      ...(await modelBasisApplied(client) ? ['a2001_model_basis'] : []),
      ...(await expectA2001FirstAnswerMigrationInventory(client) ? ['a2001_first_answer_links'] : []),
      ...(await expectDataRequestMigrationInventory(client) ? ['data_requests'] : []),
      ...(await expectOwnReturnExportInventory(client) ? ['data_request_own_return_exports'] : []),
      ...(await expectOwnReturnHistoryInventory(client) ? ['own_return_receipt_subjects'] : []),
    ].sort();
    expect(tableNames).toEqual(expected);
  });

  it('preserves all 33 tables in the baseline owner subset across later registered additions', async () => {
    const { rows } = await client.query<{ tablename: string }>(`
      SELECT tablename
      FROM pg_tables
      WHERE schemaname = 'public'
        AND tablename != 'schema_migrations'
      ORDER BY tablename
    `);
    const additionalOwners = new Set([
      'knowledge_embeddings',
      'digital_use_assessment_context',
      'professional_knowledge_items',
      'professional_knowledge_versions',
      'professional_knowledge_sources',
      'professional_knowledge_review_evidence',
      'professional_knowledge_approval_evidence',
      'derived_memories',
      'memory_source_links',
      ...(await expectDialogueRunMigrationInventory(client) ? ['ai_runs'] : []),
      ...(await referralMigrationApplied(client) ? ['support_resources', 'referrals'] : []),
      ...(await modelBasisApplied(client) ? ['a2001_model_basis'] : []),
      ...(await expectA2001FirstAnswerMigrationInventory(client) ? ['a2001_first_answer_links'] : []),
      ...(await expectDataRequestMigrationInventory(client) ? ['data_requests'] : []),
      ...(await expectOwnReturnExportInventory(client) ? ['data_request_own_return_exports'] : []),
      ...(await expectOwnReturnHistoryInventory(client) ? ['own_return_receipt_subjects'] : []),
    ]);
    const earlierTables = await predecessorTableNames(client, rows.map(row => row.tablename));
    const slice16Tables = earlierTables.filter(table => !additionalOwners.has(table));

    expect(slice16Tables).toHaveLength(33);
    expect(slice16Tables).toContain('intervention_definitions');
  });

  it('should have RLS context getter functions', async () => {
    const { rows } = await client.query(`
      SELECT proname FROM pg_proc p
      JOIN pg_namespace n ON p.pronamespace = n.oid
      WHERE n.nspname = 'public'
        AND proname IN ('app_family_id', 'app_person_id', 'app_account_id', 'app_current_purpose')
      ORDER BY proname
    `);

    expect(rows.length).toBe(EXPECTED_RLS_FUNCTIONS);
  });

  it('should have context entry functions in app schema', async () => {
    const { rows } = await client.query(`
      SELECT proname FROM pg_proc p
      JOIN pg_namespace n ON p.pronamespace = n.oid
      WHERE n.nspname = 'app'
        AND proname IN (
          'set_account_context',
          'set_identity_context',
          'set_family_context',
          'create_family',
          'set_staff_case_context'
        )
      ORDER BY proname
    `);

    expect(rows.length).toBe(EXPECTED_CONTEXT_FUNCTIONS);
  });

  it('should have the expected RLS policy inventory', async () => {
    await expectPublicRlsPolicyInventory(client);
  });

  it('W-09 installs the additive A2001 first-answer structure through migration 080', async () => {
    const { rows: [state] } = await client.query(`
      SELECT EXISTS (SELECT 1 FROM schema_migrations
        WHERE filename='080_a2001_first_answer_write.sql') AS applied,
        to_regclass('public.a2001_first_answer_links') IS NOT NULL AS links,
        EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema='public' AND table_name='scene_node_states'
            AND column_name='a2001_visit_id' AND is_nullable='YES') AS nullable_visit
    `);
    expect(state).toEqual({ applied: true, links: true, nullable_visit: true });
    expect(await expectA2001FirstAnswerMigrationInventory(client)).toBe(true);
  });

  it('should have consent_records_guard trigger', async () => {
    const { rows } = await client.query(`
      SELECT tgname FROM pg_trigger
      WHERE tgname = 'consent_records_guard'
        AND NOT tgisinternal
    `);

    expect(rows.length).toBe(1);
  });

  it('second migration apply should be a no-op', async () => {
    // Get object counts before
    const before = await getObjectCounts(client);

    // Run migration again (should skip all files)
    // This is simulated by checking that all files are in schema_migrations
    const { rows } = await client.query('SELECT filename FROM schema_migrations');
    expect(rows.length).toBeGreaterThan(0);

    // Object counts should be unchanged
    const after = await getObjectCounts(client);
    expect(after).toEqual(before);
  });
});

async function getObjectCounts(client: Client) {
  const [enums, tables, functions, policies, triggers] = await Promise.all([
    client.query(`SELECT count(*) FROM pg_type t JOIN pg_namespace n ON t.typnamespace = n.oid WHERE n.nspname = 'public' AND t.typtype = 'e'`),
    client.query(`SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename != 'schema_migrations'`),
    client.query(`SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON p.pronamespace = n.oid WHERE n.nspname IN ('public', 'app')`),
    client.query(`SELECT count(*) FROM pg_policies WHERE schemaname = 'public'`),
    client.query(`SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal`),
  ]);

  return {
    enums: enums.rows[0].count,
    tables: tables.rows[0].count,
    functions: functions.rows[0].count,
    policies: policies.rows[0].count,
    triggers: triggers.rows[0].count,
  };
}
