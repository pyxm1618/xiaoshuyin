import { readdirSync } from 'node:fs';
import type { Client } from 'pg';
import { expect } from 'vitest';
import {
  expectPhase4DraftPolicyInventory,
  expectPhase4BoundaryInventory,
  expectPhase4ExecutionInventory,
  phase4StorageTables,
} from './phase4-migration-inventory.js';

// Independently enumerate the inputs. Tests compare these with runner reports
// and PostgreSQL's ledger, without using the runner's migration discovery.
export const repoMigrationFiles = readdirSync(new URL('../../db/migrations/', import.meta.url))
  .filter((filename) => filename.endsWith('.sql'))
  .sort();

export async function expectPublicRlsPolicyInventory(client: Client): Promise<void> {
  const expectedAuditPolicies = [
    ['043_professional_knowledge_audit_and_self_review_boundary.sql', 'audit_professional_knowledge_formal_source'],
    ['050_professional_knowledge_audit_integrity.sql', 'audit_professional_knowledge_scope_integrity'],
  ] as const;
  const projectionMigration = '042_knowledge_embeddings.sql';
  const expectedProjectionPolicies = [
    ['knowledge_embeddings_admin_insert', 'INSERT'],
    ['knowledge_embeddings_current_read', 'SELECT'],
  ] as const;
  const consumptionMigration = '058_professional_knowledge_consumption_authority.sql';
  const expectedConsumptionPolicies = [
    ['professional_knowledge_versions_consumption_authority_read', 'professional_knowledge_versions'],
    ['professional_knowledge_approval_evidence_consumption_read', 'professional_knowledge_approval_evidence'],
    ['staff_assignments_knowledge_consumption_read', 'staff_assignments'],
  ] as const;
  const candidateInsertMigration = '063_intervention_definition_candidate_insert.sql';
  const { rows: appliedMigrations } = await client.query<{ filename: string }>(
    `SELECT filename FROM schema_migrations WHERE filename = ANY($1::text[])`,
    [[...expectedAuditPolicies.map(([filename]) => filename), projectionMigration,
      consumptionMigration, candidateInsertMigration]]
  );
  const { rows: policies } = await client.query(
    `SELECT policyname, tablename, permissive, roles::text[] AS roles, cmd
       FROM pg_policies
      WHERE schemaname = 'public'`
  );

  await expectPhase4DraftPolicyInventory(client);
  await expectPhase4ExecutionInventory(client);
  await expectPhase4BoundaryInventory(client);
  const phase4Tables = new Set<string>(phase4StorageTables);
  const consumptionApplied = appliedMigrations.some(({ filename }) => filename === consumptionMigration);
  const projectionApplied = appliedMigrations.some(({ filename }) => filename === projectionMigration);
  const candidateInsertApplied = appliedMigrations.some(({ filename }) => filename === candidateInsertMigration);
  const expectedAuditCount = expectedAuditPolicies.filter(([filename]) =>
    appliedMigrations.some((migration) => migration.filename === filename)).length;
  expect(policies.filter(({ tablename }) => !phase4Tables.has(tablename))).toHaveLength(
    113 + expectedAuditCount +
    (projectionApplied ? expectedProjectionPolicies.length : 0) +
    (consumptionApplied ? expectedConsumptionPolicies.length : 0) +
    (candidateInsertApplied ? 1 : 0)
  );
  expect(policies.filter(({ policyname }) => policyname === 'intervention_definitions_candidate_insert'))
    .toEqual(candidateInsertApplied ? [{
      policyname: 'intervention_definitions_candidate_insert',
      tablename: 'intervention_definitions',
      permissive: 'RESTRICTIVE',
      roles: ['xiaoshuyin_app'],
      cmd: 'INSERT',
    }] : []);
  for (const [policyname, cmd] of expectedProjectionPolicies) {
    expect(policies.filter((policy) => policy.policyname === policyname)).toEqual(projectionApplied ? [{
      policyname,
      tablename: 'knowledge_embeddings',
      permissive: 'PERMISSIVE',
      roles: ['xiaoshuyin_app'],
      cmd,
    }] : []);
  }
  for (const [filename, policyname] of expectedAuditPolicies) {
    const applied = appliedMigrations.some((migration) => migration.filename === filename);
    expect(policies.filter((policy) => policy.policyname === policyname)).toEqual(applied ? [{
      policyname,
      tablename: 'business_audit_events',
      permissive: 'RESTRICTIVE',
      roles: ['xiaoshuyin_app'],
      cmd: 'INSERT',
    }] : []);
  }
  for (const [policyname, tablename] of expectedConsumptionPolicies) {
    expect(policies.filter((policy) => policy.policyname === policyname)).toEqual(consumptionApplied ? [{
      policyname,
      tablename,
      permissive: 'PERMISSIVE',
      roles: ['xiaoshuyin_migrator'],
      cmd: 'SELECT',
    }] : []);
  }
}
