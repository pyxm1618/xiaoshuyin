import { readdirSync } from 'node:fs';
import type { Client } from 'pg';
import { expect } from 'vitest';
import {
  expectPhase4DraftPolicyInventory,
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
  const { rows: [migration] } = await client.query<{ applied: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied`,
    ['043_professional_knowledge_audit_and_self_review_boundary.sql']
  );
  const { rows: policies } = await client.query(
    `SELECT policyname, tablename, permissive, roles::text[] AS roles, cmd
       FROM pg_policies
      WHERE schemaname = 'public'`
  );

  await expectPhase4DraftPolicyInventory(client);
  await expectPhase4ExecutionInventory(client);
  const gatewayApplied = await expectPhase4GatewayDefinitionPolicy(client);
  const phase4Tables = new Set<string>(phase4StorageTables);
  expect(policies.filter(({ tablename }) => !phase4Tables.has(tablename)))
    .toHaveLength(113 + Number(migration.applied) + Number(gatewayApplied));
  expect(policies.filter((policy) => policy.policyname === 'audit_professional_knowledge_formal_source'))
    .toEqual(migration.applied ? [{
      policyname: 'audit_professional_knowledge_formal_source',
      tablename: 'business_audit_events',
      permissive: 'RESTRICTIVE',
      roles: ['xiaoshuyin_app'],
      cmd: 'INSERT',
    }] : []);
}
