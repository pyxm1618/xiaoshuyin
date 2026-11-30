import { readdirSync } from 'node:fs';
import type { Client } from 'pg';
import { expect } from 'vitest';

type CatalogReader = Pick<Client, 'query'>;

export const phase4DraftMigrationFile = '045_phase4_caregiver_action_plan.sql';
export const phase4DraftTables = ['intervention_instances', 'plan_versions'] as const;
export const phase4ExecutionMigrationFile = '053_phase4_caregiver_plan_execution.sql';
export const phase4ExecutionTables = ['case_followup_schedules', 'tasks'] as const;
const phase4CheckinMigrationFile = '054_phase4_caregiver_checkin.sql';
const phase4CheckinTables = ['checkins'] as const;
const phase4ExecutionInventory = [
  { filename: phase4ExecutionMigrationFile, tables: phase4ExecutionTables },
  { filename: phase4CheckinMigrationFile, tables: phase4CheckinTables },
];
const phase4ExecutionTableNames = [...phase4ExecutionTables, ...phase4CheckinTables];
export const phase4StorageTables = [...phase4DraftTables, ...phase4ExecutionTableNames] as const;
export const migrationInventory = readdirSync(new URL('../../db/migrations/', import.meta.url))
  .filter(filename => filename.endsWith('.sql')).sort();

export async function phase4DraftStorageApplied(client: CatalogReader): Promise<boolean> {
  const { rows: [migration] } = await client.query<{ applied: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied',
    [phase4DraftMigrationFile],
  );
  return migration!.applied;
}

export async function expectPhase4DraftTableInventory(client: CatalogReader): Promise<void> {
  const applied = await phase4DraftStorageApplied(client);
  const { rows } = await client.query(
    `SELECT relname, relrowsecurity, relforcerowsecurity
       FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
        AND relname = ANY($1::text[])
      ORDER BY relname`,
    [phase4DraftTables],
  );
  expect(rows).toEqual(applied ? phase4DraftTables.map(relname => ({
    relname, relrowsecurity: true, relforcerowsecurity: true,
  })) : []);
}

export async function expectPhase4DraftPolicyInventory(client: CatalogReader): Promise<void> {
  const applied = await phase4DraftStorageApplied(client);
  const { rows } = await client.query(
    `SELECT tablename, policyname, permissive, roles::text[] AS roles, cmd, qual, with_check
       FROM pg_policies
      WHERE schemaname = 'public' AND tablename = ANY($1::text[])
      ORDER BY tablename, policyname`,
    [phase4DraftTables],
  );
  const expected = phase4DraftTables.flatMap(tablename => [
    {
      tablename, policyname: tablename + '_caregiver_read', permissive: 'PERMISSIVE',
      roles: ['xiaoshuyin_app'], cmd: 'SELECT',
      qual: 'app.caregiver_draft_reader(family_id, owner_person_id)', with_check: null,
    },
    {
      tablename, policyname: tablename + '_migrator', permissive: 'PERMISSIVE',
      roles: ['xiaoshuyin_migrator'], cmd: 'ALL', qual: 'true', with_check: 'true',
    },
  ]);
  expect(rows).toEqual(applied ? expected : []);
}

export async function phase4DraftGatewayApplied(client: CatalogReader): Promise<boolean> {
  const { rows: [migration] } = await client.query<{ applied: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied',
    ['048_phase4_caregiver_draft_gateway.sql'],
  );
  return migration!.applied;
}

export async function expectPhase4GatewayDefinitionPolicy(client: CatalogReader): Promise<boolean> {
  const applied = await phase4DraftGatewayApplied(client);
  const { rows } = await client.query(
    `SELECT tablename, policyname, permissive, roles::text[] AS roles, cmd, qual, with_check
       FROM pg_policies
      WHERE schemaname = 'public' AND policyname = 'intervention_definitions_caregiver_gateway_read'`,
  );
  expect(rows).toEqual(applied ? [{
    tablename: 'intervention_definitions',
    policyname: 'intervention_definitions_caregiver_gateway_read',
    permissive: 'PERMISSIVE',
    roles: ['xiaoshuyin_migrator'],
    cmd: 'SELECT',
    qual: "((app_current_purpose() = 'FAMILY_MANAGEMENT'::text) AND app.caregiver_draft_reader(app_family_id(), app_person_id()))",
    with_check: null,
  }] : []);
  return applied;
}

export async function expectPhase4ExecutionInventory(client: CatalogReader): Promise<void> {
  const { rows: migrations } = await client.query<{ filename: string }>(
    'SELECT filename FROM schema_migrations WHERE filename = ANY($1::text[])',
    [phase4ExecutionInventory.map(({ filename }) => filename)],
  );
  const appliedFiles = new Set(migrations.map(({ filename }) => filename));
  const appliedTables = phase4ExecutionInventory
    .filter(({ filename }) => appliedFiles.has(filename))
    .flatMap(({ tables }) => [...tables])
    .sort();
  const { rows: tables } = await client.query(
    `SELECT relname, relrowsecurity, relforcerowsecurity
       FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
        AND relname = ANY($1::text[]) ORDER BY relname`,
    [phase4ExecutionTableNames],
  );
  expect(tables).toEqual(
    appliedTables.map(relname => ({ relname, relrowsecurity: true, relforcerowsecurity: true }))
  );
  const { rows: policies } = await client.query(
    `SELECT tablename, policyname, permissive, roles::text[] AS roles, cmd, qual, with_check
       FROM pg_policies WHERE schemaname = 'public' AND tablename = ANY($1::text[])
       ORDER BY tablename`,
    [phase4ExecutionTableNames],
  );
  expect(policies).toEqual(appliedTables.map(tablename => ({
    tablename, policyname: tablename + '_execution_owner', permissive: 'PERMISSIVE',
    roles: ['xiaoshuyin_migrator'], cmd: 'ALL', qual: 'true', with_check: 'true',
  })));
}

// Earlier slices retain their original absence and exact-inventory assertions.
export async function predecessorTableNames(
  client: CatalogReader,
  tableNames: readonly string[],
): Promise<string[]> {
  await expectPhase4DraftTableInventory(client);
  await expectPhase4ExecutionInventory(client);
  const storageTables = new Set<string>(phase4StorageTables);
  return tableNames.filter(tableName => !storageTables.has(tableName));
}
