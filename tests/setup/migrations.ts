import { readdirSync } from 'node:fs';
import type { Client } from 'pg';
import { expect } from 'vitest';
import {
  expectPhase4DraftPolicyInventory,
  expectPhase4BoundaryInventory,
  expectPhase4ExecutionInventory,
  expectPhase4GatewayDefinitionPolicy,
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
  const { rows: appliedMigrations } = await client.query<{ filename: string }>(
    `SELECT filename FROM schema_migrations WHERE filename = ANY($1::text[])`,
    [expectedAuditPolicies.map(([filename]) => filename)]
  );
  const { rows: policies } = await client.query(
    `SELECT policyname, tablename, permissive, roles::text[] AS roles, cmd
       FROM pg_policies
      WHERE schemaname = 'public'`
  );

  await expectPhase4DraftPolicyInventory(client);
  await expectPhase4ExecutionInventory(client);
  await expectPhase4BoundaryInventory(client);
  const gatewayApplied = await expectPhase4GatewayDefinitionPolicy(client);
  const phase4Tables = new Set<string>(phase4StorageTables);
  expect(policies.filter(({ tablename }) => !phase4Tables.has(tablename)))
    .toHaveLength(113 + appliedMigrations.length + Number(gatewayApplied));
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
}
