import type { Client } from 'pg';
import { expect } from 'vitest';

type CatalogReader = Pick<Client, 'query'>;

export const phase4DraftMigrationFile = '045_phase4_caregiver_action_plan.sql';
export const phase4DraftTables = ['intervention_instances', 'plan_versions'] as const;
export const phase4ExecutionMigrationFile = '053_phase4_caregiver_plan_execution.sql';
export const phase4PlanActivationMigrationFile = '062_phase4_caregiver_plan_feasibility.sql';
export const phase4PlanActivationCaseEvents = ['CAREGIVER_PLAN_ACTIVATED'] as const;
export const phase4PlanActivationAuditEvents = ['CAREGIVER_PLAN_FEASIBILITY_RECORDED', 'CAREGIVER_PLAN_ACTIVATED'] as const;
export const phase4PlanActivationCommands = ['CASE_PLAN_FEASIBILITY', 'CASE_CONFIRM_PLAN'] as const;

export async function phase4PlanActivationApplied(client: CatalogReader): Promise<boolean> {
  const { rows: [migration] } = await client.query<{ applied: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied',
    [phase4PlanActivationMigrationFile],
  );
  return migration!.applied;
}

export const phase4ExecutionTables = ['case_followup_schedules', 'tasks'] as const;
export const phase4CheckinMigrationFile = '054_phase4_caregiver_checkin.sql';
export const phase4CheckinAuditEvents = ['CAREGIVER_CHECKIN_RECORDED'] as const;
export const phase4CheckinCommands = ['CASE_RECORD_EXECUTION'] as const;
export async function phase4CheckinApplied(client: CatalogReader): Promise<boolean> {
  const { rows: [migration] } = await client.query<{ applied: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied',
    [phase4CheckinMigrationFile],
  );
  return migration!.applied;
}
const phase4CheckinTable = 'checkins';
const phase4BoundaryMigrationFile = '056_phase4_caregiver_plan_boundary.sql';
const phase4BoundaryTable = 'plan_version_interventions';
export const phase4ReviewMigrationFile = '073_phase4_caregiver_case_review.sql';
export const phase4ReviewAuditEvents = ['CAREGIVER_REVIEW_OPENED'] as const;
export const phase4ReviewCommands = ['CASE_OPEN_REVIEW'] as const;
export const phase4ReviewCompletionMigrationFile = '076_phase4_caregiver_review_complete.sql';
export const phase4ReviewCompletionAuditEvents = ['CAREGIVER_REVIEW_COMPLETED'] as const;
export const phase4ReviewCompletionCommands = ['CASE_COMPLETE_REVIEW'] as const;
export async function phase4ReviewCompletionApplied(client: CatalogReader): Promise<boolean> {
  const { rows: [migration] } = await client.query<{ applied: boolean }>(
    'SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE filename=$1) AS applied', [phase4ReviewCompletionMigrationFile]);
  return migration!.applied;
}
export async function phase4ReviewApplied(client: CatalogReader): Promise<boolean> {
  const { rows: [migration] } = await client.query<{ applied: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename=$1) AS applied', [phase4ReviewMigrationFile],
  );
  return migration!.applied;
}
export const phase4StorageTables = [...phase4DraftTables, ...phase4ExecutionTables, phase4BoundaryTable, phase4CheckinTable, 'reviews'] as const;

// OR2/RO09: enumerate the exact independently admitted additions. Never
// weaken the pre-existing owner's exact table/policy inventory or FORCE RLS.
export async function expectPhase4ReviewInventory(client: CatalogReader): Promise<void> {
  const applied = await phase4ReviewApplied(client);
  const { rows: tables } = await client.query(`
    SELECT n.nspname AS schema, c.relname, c.relkind, c.relrowsecurity, c.relforcerowsecurity,
           c.relowner::regrole::text AS owner,
           EXISTS (SELECT 1 FROM aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) acl
                   WHERE acl.grantee = 0) AS public_access,
           has_table_privilege('xiaoshuyin_app', c.oid,
             'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN') AS app_access
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE (n.nspname,c.relname) IN (('public','reviews'),('app','caregiver_case_review_proofs'))
     ORDER BY n.nspname,c.relname`);
  const reviewTables = [
    { schema: 'app', relname: 'caregiver_case_review_proofs', policy: 'caregiver_case_review_proof_owner' },
    { schema: 'public', relname: 'reviews', policy: 'reviews_owner' },
  ];
  expect(tables).toEqual(applied ? reviewTables.map(({ schema, relname }) => ({
    schema, relname, relkind: 'r', relrowsecurity: true, relforcerowsecurity: true,
    owner: 'xiaoshuyin_migrator', public_access: false, app_access: false,
  })) : []);

  const { rows: policies } = await client.query(`
    SELECT schemaname, tablename, policyname, permissive, roles::text[] AS roles, cmd, qual, with_check
      FROM pg_policies
     WHERE (schemaname,tablename) IN (('public','reviews'),('app','caregiver_case_review_proofs'))
     ORDER BY schemaname,tablename,policyname`);
  expect(policies).toEqual(applied ? reviewTables.map(({ schema, relname, policy }) => ({
    schemaname: schema, tablename: relname, policyname: policy, permissive: 'PERMISSIVE',
    roles: ['xiaoshuyin_migrator'], cmd: 'ALL', qual: 'true', with_check: 'true',
  })) : []);
}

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
  const { rows: applied } = await client.query<{ filename: string }>(
    'SELECT filename FROM schema_migrations WHERE filename=ANY($1::text[])',
    [[phase4ExecutionMigrationFile, phase4CheckinMigrationFile]],
  );
  const expectedTables = applied.flatMap(({ filename }) => filename === phase4ExecutionMigrationFile
    ? [...phase4ExecutionTables] : [phase4CheckinTable]).sort();
  const inventory = [...phase4ExecutionTables, phase4CheckinTable];
  const { rows: tables } = await client.query(
    `SELECT relname, relrowsecurity, relforcerowsecurity
       FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
        AND relname = ANY($1::text[]) ORDER BY relname`,
    [inventory],
  );
  expect(tables).toEqual(expectedTables.map(relname => ({
    relname, relrowsecurity: true, relforcerowsecurity: true,
  })));
  const { rows: policies } = await client.query(
    `SELECT tablename, policyname, permissive, roles::text[] AS roles, cmd, qual, with_check
       FROM pg_policies WHERE schemaname = 'public' AND tablename = ANY($1::text[])
       ORDER BY tablename`,
    [inventory],
  );
  expect(policies).toEqual(expectedTables.map(tablename => ({
    tablename, policyname: tablename + '_execution_owner', permissive: 'PERMISSIVE',
    roles: ['xiaoshuyin_migrator'], cmd: 'ALL', qual: 'true', with_check: 'true',
  })));
}

export const phase4VoluntaryPlanMigrationFile = '087_phase4_caregiver_voluntary_plan_pause.sql';
export const phase4VoluntaryPlanAuditEvents = ['CAREGIVER_PLAN_PAUSED', 'CAREGIVER_PLAN_RESUMED'];
export const phase4VoluntaryPlanCommands = ['CASE_PAUSE_PLAN', 'CASE_RESUME_PLAN'];

export async function phase4VoluntaryPlanApplied(client: CatalogReader): Promise<boolean> {
  const { rows: [migration] } = await client.query<{ applied: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied',
    [phase4VoluntaryPlanMigrationFile],
  );
  return migration?.applied === true;
}

export async function expectPhase4BoundaryInventory(client: CatalogReader): Promise<void> {
  const { rows: [migration] } = await client.query<{ applied: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied',
    [phase4BoundaryMigrationFile],
  );
  const { rows: tables } = await client.query(
    `SELECT relname, relrowsecurity, relforcerowsecurity
       FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname = $1`,
    [phase4BoundaryTable],
  );
  expect(tables).toEqual(migration!.applied
    ? [{ relname: phase4BoundaryTable, relrowsecurity: true, relforcerowsecurity: true }]
    : []);
  const { rows: policies } = await client.query(
    `SELECT policyname, roles::text[] AS roles, cmd, qual, with_check
       FROM pg_policies WHERE schemaname = 'public' AND tablename = $1 ORDER BY policyname`,
    [phase4BoundaryTable],
  );
  expect(policies).toEqual(migration!.applied ? [
    { policyname: phase4BoundaryTable + '_caregiver_read', roles: ['xiaoshuyin_app'],
      cmd: 'SELECT', qual: 'app.caregiver_draft_reader(family_id, plan_owner_person_id)', with_check: null },
    { policyname: phase4BoundaryTable + '_migrator', roles: ['xiaoshuyin_migrator'],
      cmd: 'ALL', qual: 'true', with_check: 'true' },
  ] : []);
}

// Earlier slices retain their original absence and exact-inventory assertions.
export async function predecessorTableNames(
  client: CatalogReader,
  tableNames: readonly string[],
): Promise<string[]> {
  await expectPhase4DraftTableInventory(client);
  await expectPhase4ExecutionInventory(client);
  await expectPhase4BoundaryInventory(client);
  await expectPhase4ReviewInventory(client);
  const storageTables = new Set<string>(phase4StorageTables);
  return tableNames.filter(tableName => !storageTables.has(tableName));
}

export const phase4ReviewWaitMigrationFile = '093_phase4_caregiver_review_wait.sql';
export const phase4ReviewWaitAuditEvents = [
  'CAREGIVER_REVIEW_WAIT_STARTED', 'CAREGIVER_REVIEW_WAIT_REPORTED', 'CAREGIVER_REVIEW_WAIT_RESUMED',
];
export const phase4ReviewWaitCommands = [
  'CASE_WAIT_FOR_INFORMATION', 'CASE_REPORT_WAIT_OBSERVATION', 'CASE_RESUME_AFTER_INFORMATION',
];

export async function phase4ReviewWaitApplied(client: CatalogReader): Promise<boolean> {
  const { rows } = await client.query<{ applied: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied',
    [phase4ReviewWaitMigrationFile],
  );
  return rows[0]?.applied === true;
}
