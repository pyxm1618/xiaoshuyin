import { readdirSync } from 'node:fs';
import type { Client } from 'pg';
import { expect } from 'vitest';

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
  const { rows: appliedMigrations } = await client.query<{ filename: string }>(
    `SELECT filename FROM schema_migrations WHERE filename = ANY($1::text[])`,
    [[...expectedAuditPolicies.map(([filename]) => filename), projectionMigration]]
  );
  const { rows: policies } = await client.query(
    `SELECT policyname, tablename, permissive, roles::text[] AS roles, cmd
       FROM pg_policies
      WHERE schemaname = 'public'`
  );

  const projectionApplied = appliedMigrations.some(({ filename }) => filename === projectionMigration);
  const auditMigrationsApplied = appliedMigrations.length - Number(projectionApplied);
  expect(policies).toHaveLength(113 + auditMigrationsApplied + 2 * Number(projectionApplied));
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
}
