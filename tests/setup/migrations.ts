import { readdirSync } from 'node:fs';
import type { Client } from 'pg';
import { expect } from 'vitest';
import {
  expectPhase4DraftPolicyInventory,
  expectPhase4BoundaryInventory,
  expectPhase4ExecutionInventory,
  expectPhase4GatewayDefinitionPolicy,
  phase4StorageTables,
  expectPhase4ReviewInventory,
} from './phase4-migration-inventory.js';

// Independently enumerate the inputs. Tests compare these with runner reports
// and PostgreSQL's ledger, without using the runner's migration discovery.
export const repoMigrationFiles = readdirSync(new URL('../../db/migrations/', import.meta.url))
  .filter((filename) => filename.endsWith('.sql'))
  .sort();

const ownMessageScopeMigration = '099_data_rights_own_message_scope.sql';
export const verifyScopeVocabulary = {
  command: 'DATA_REQUEST_VERIFY_SCOPE',
  auditEvent: 'DATA_REQUEST_SCOPE_VERIFIED',
} as const;
export async function verifyScopeApplied(client: Pick<Client, 'query'>): Promise<boolean> {
  return (await client.query('SELECT 1 FROM schema_migrations WHERE filename=$1', [ownMessageScopeMigration])).rowCount === 1;
}

export const a2001AdmissionMigration = '102_a2001_task_admission.sql';

async function a2001AdmissionApplied(client: Pick<Client, 'query'>): Promise<boolean> {
  return (await client.query('SELECT 1 FROM schema_migrations WHERE filename=$1', [a2001AdmissionMigration])).rowCount === 1;
}

async function expectA2001PrivateInventory(client: Pick<Client, 'query'>): Promise<boolean> {
  const applied = await a2001AdmissionApplied(client);
  const { rows: tables } = await client.query(`
    SELECT c.relname, c.relowner::regrole::text AS owner, c.relrowsecurity, c.relforcerowsecurity,
      EXISTS (SELECT 1 FROM aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) acl
              WHERE acl.grantee <> c.relowner) AS external_grant,
      has_any_column_privilege('xiaoshuyin_app', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES') AS app_columns,
      has_table_privilege('xiaoshuyin_app', c.oid, 'DELETE,TRUNCATE,TRIGGER,MAINTAIN') AS app_commands
    FROM pg_class c WHERE c.relnamespace='app'::regnamespace AND c.relkind='r'
      AND c.relname IN ('a2001_reconciliation_workers','a2001_task_bindings') ORDER BY c.relname`);
  expect(tables).toEqual(applied ? [
    { relname: 'a2001_reconciliation_workers', owner: 'xiaoshuyin_migrator', relrowsecurity: false,
      relforcerowsecurity: false, external_grant: false, app_columns: false, app_commands: false },
    { relname: 'a2001_task_bindings', owner: 'xiaoshuyin_migrator', relrowsecurity: true,
      relforcerowsecurity: true, external_grant: false, app_columns: false, app_commands: false },
  ] : []);
  const { rows: policies } = await client.query(`
    SELECT tablename, policyname, roles::text[] AS roles, permissive, cmd, qual, with_check
    FROM pg_policies WHERE schemaname='app'
      AND tablename IN ('a2001_reconciliation_workers','a2001_task_bindings') ORDER BY policyname`);
  const binding = { tablename: 'a2001_task_bindings', roles: ['xiaoshuyin_migrator'], permissive: 'PERMISSIVE' };
  const worker = "(SESSION_USER = 'xiaoshuyin_a2001_worker'::name)";
  const hasDecisionBinding = (await client.query(
    "SELECT 1 FROM schema_migrations WHERE filename='112_a2001_decision_binding.sql'",
  )).rowCount === 1;
  const ownerScope = "(family_id = app_family_id()) AND (case_id = (NULLIF(current_setting('app.mp_case'::text, true), ''::text))::uuid) AND (actor_account_id = app_account_id()) AND (caregiver_person_id = app_person_id())";
  expect(policies).toEqual(applied ? [
    { ...binding, policyname: 'a2001_pending_binding', cmd: 'SELECT', with_check: null,
      qual: "((actor_account_id = app_account_id()) AND (caregiver_person_id = app_person_id()) AND (family_id = app_family_id()) AND (app_current_purpose() = 'FAMILY_MANAGEMENT'::text) AND (xmin = (pg_current_xact_id())::xid))" },
    { ...binding, policyname: 'a2001_terminal_bindings', cmd: 'SELECT', qual: worker, with_check: null },
    { ...binding, policyname: 'a2001_terminal_lock', cmd: 'UPDATE', qual: worker, with_check: 'false' },
    ...(hasDecisionBinding ? [
      { ...binding, policyname: 'decision_stop_read', cmd: 'SELECT', qual: 'app.in_a2001_successor()', with_check: null },
      { ...binding, policyname: 'decision_stop_update', cmd: 'UPDATE',
        qual: `(app.in_a2001_successor() AND ${ownerScope})`,
        with_check: `(app.in_a2001_successor() AND (revoked_at IS NOT NULL) AND ${ownerScope})` },
    ] : []),
  ] : []);
  return applied;
}

const expiryMigration = '097_ai_task_worker_expiry.sql';
export const aiTaskLifecycleMigration = '071_ai_task_runtime_lifecycle.sql';

export async function modelBasisApplied(client: Pick<Client, 'query'>): Promise<boolean> {
  return (await client.query(
    "SELECT 1 FROM schema_migrations WHERE filename='110_a2001_model_purpose.sql'",
  )).rowCount === 1;
}

async function modelWriterInstalled(client: Pick<Client, 'query'>): Promise<boolean> {
  return (await client.query(`
    SELECT 1 FROM pg_proc WHERE oid=to_regprocedure('app.append_a2001_decision(jsonb)')
      AND pg_get_userbyid(proowner)='xsy_mp_executor' AND prosecdef
  `)).rowCount === 1;
}

async function modelPolicies(client: Client) {
  const expected = [
    ['model_own_only','consent_records','RESTRICTIVE'],
    ['model_basis_read','a2001_model_basis','PERMISSIVE'],
    ['model_receipts','idempotency_keys','RESTRICTIVE'],
    ['model_audit','business_audit_events','RESTRICTIVE'],
  ].map(([policyname,tablename,permissive]) => ({policyname,tablename,permissive,roles:['public'],cmd:'ALL'}));
  if (!await modelBasisApplied(client)) return [];
  if (await modelWriterInstalled(client)) {
    const roles = ['xsy_mp_consent','xsy_mp_executor'];
    expected.push(
      {policyname:'mp_first',tablename:'a2001_first_answer_links',permissive:'PERMISSIVE',roles,cmd:'SELECT'},
      {policyname:'mp_self',tablename:'accounts',permissive:'PERMISSIVE',roles,cmd:'ALL'},
      {policyname:'mp_compliance',tablename:'compliance_feature_policies',permissive:'PERMISSIVE',
        roles:['xsy_mp_consent'],cmd:'SELECT'},
      ...['families','cases','persons','family_members','scene_node_states','person_compliance_profiles',
        'consent_records','a2001_model_basis'].map(tablename => ({
          policyname:'mp_lock_only',tablename,roles,cmd:'UPDATE',permissive:'RESTRICTIVE',
        })),
    );
  }
  return expected;
}

export async function expectA2001FirstAnswerMigrationInventory(client: Pick<Client, 'query'>): Promise<boolean> {
  const { rows: [state] } = await client.query(`
    SELECT EXISTS (SELECT 1 FROM schema_migrations
      WHERE filename='080_a2001_first_answer_write.sql') AS applied,
      relation.oid IS NOT NULL AS table_exists,
      COALESCE(relation.relrowsecurity,false) AS rls_enabled,
      COALESCE(relation.relforcerowsecurity,false) AS rls_forced
    FROM (SELECT to_regclass('public.a2001_first_answer_links') AS oid) AS lookup
    LEFT JOIN pg_class AS relation ON relation.oid=lookup.oid
  `);
  expect(state).toEqual({ applied: state.applied, table_exists: state.applied,
    rls_enabled: state.applied, rls_forced: state.applied });
  if (!state.applied) return false;
  const { rows: columns } = await client.query(`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema='public' AND table_name='a2001_first_answer_links' ORDER BY ordinal_position
  `);
  expect(columns.map(row => row.column_name)).toEqual([
    'node_id','visit_id','caregiver_person_id','family_id','case_id','case_version','question_version','message_id',
  ]);
  const { rows: policies } = await client.query(`
    SELECT policyname,roles::text[] AS roles,permissive,cmd FROM pg_policies
    WHERE schemaname='public' AND tablename='a2001_first_answer_links' ORDER BY policyname
  `);
  expect(policies).toEqual([
    { policyname:'a2001_first_answer_links_insert_own',roles:['xiaoshuyin_app'],permissive:'PERMISSIVE',cmd:'INSERT' },
    { policyname:'a2001_first_answer_links_read_own',roles:['xiaoshuyin_app'],permissive:'PERMISSIVE',cmd:'SELECT' },
    ...(await a2001AdmissionApplied(client) ? [
      { policyname:'a2001_pending_answer',roles:['xiaoshuyin_migrator'],permissive:'PERMISSIVE',cmd:'SELECT' },
    ] : []),
    ...(await modelWriterInstalled(client) ? [
      { policyname:'mp_first',roles:['xsy_mp_consent','xsy_mp_executor'],permissive:'PERMISSIVE',cmd:'SELECT' },
    ] : []),
    ...(await verifyScopeApplied(client) ? [
      { policyname:'verify_a2001_first_answer_links',roles:['xiaoshuyin_migrator'],permissive:'PERMISSIVE',cmd:'SELECT' },
    ] : []),
  ]);
  const { rows: [grants] } = await client.query(`
    SELECT has_table_privilege('xiaoshuyin_app','public.a2001_first_answer_links','SELECT') AS can_read,
      has_table_privilege('xiaoshuyin_app','public.a2001_first_answer_links','INSERT') AS can_insert,
      has_any_column_privilege('xiaoshuyin_app','public.a2001_first_answer_links','UPDATE') AS can_update,
      has_table_privilege('xiaoshuyin_app','public.a2001_first_answer_links','DELETE') AS can_delete,
      has_column_privilege('xiaoshuyin_app','public.scene_node_states','a2001_visit_id','UPDATE') AS can_enter_visit
  `);
  expect(grants).toEqual({ can_read:true,can_insert:true,can_update:false,can_delete:false,can_enter_visit:true });
  const { rows: constraints } = await client.query(`
    SELECT conname,contype FROM pg_constraint WHERE conrelid='public.a2001_first_answer_links'::regclass ORDER BY conname
  `);
  expect(constraints).toEqual([
    { conname:'a2001_first_answer_links_caregiver_person_id_fkey',contype:'f' },
    { conname:'a2001_first_answer_links_caregiver_person_id_not_null',contype:'n' },
    { conname:'a2001_first_answer_links_case_id_not_null',contype:'n' },
    { conname:'a2001_first_answer_links_case_version_not_null',contype:'n' },
    { conname:'a2001_first_answer_links_case_version_positive',contype:'c' },
    { conname:'a2001_first_answer_links_family_id_not_null',contype:'n' },
    { conname:'a2001_first_answer_links_message_id_not_null',contype:'n' },
    { conname:'a2001_first_answer_links_message_key',contype:'u' },
    { conname:'a2001_first_answer_links_message_scope_fk',contype:'f' },
    { conname:'a2001_first_answer_links_node_id_not_null',contype:'n' },
    { conname:'a2001_first_answer_links_node_scope_fk',contype:'f' },
    { conname:'a2001_first_answer_links_pkey',contype:'p' },
    { conname:'a2001_first_answer_links_question_version_nonempty',contype:'c' },
    { conname:'a2001_first_answer_links_question_version_not_null',contype:'n' },
    { conname:'a2001_first_answer_links_visit_id_not_null',contype:'n' },
  ]);
  return true;
}

export const goalResponsibilityMigration = '059_goal_self_responsibility.sql';
export const referralMigration = '079_referral_foundation.sql';
export const returnHistoryMigration = '116_data_rights_own_confirmed_return_receipts.sql';
const exportMigration = '096_data_rights_own_confirmed_return_export.sql';
export const ownReturnExportVocabulary = {
  auditEvent: 'DATA_REQUEST_EXPORT_READY',
  auditResource: 'DATA_REQUEST_EXPORT',
  command: 'DATA_REQUEST_EXPORT_CREATE_SELF',
} as const;

export async function expectOwnReturnHistoryInventory(client: Pick<Client,'query'>): Promise<boolean> {
  const {rows:[row]} = await client.query(`SELECT EXISTS(SELECT FROM schema_migrations WHERE filename=$1) AS applied,
    EXISTS(SELECT FROM pg_class WHERE oid=to_regclass('public.own_return_receipt_subjects') AND relrowsecurity AND relforcerowsecurity) AS secured`,[returnHistoryMigration]);
  expect(row.secured).toBe(row.applied);
  return row.applied;
}

export async function expectOwnReturnExportInventory(client: Pick<Client, 'query'>): Promise<boolean> {
  const { rows: [state] } = await client.query(`
    SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied,
      c.oid IS NOT NULL AS table_exists, coalesce(c.relrowsecurity, false) AS rls,
      coalesce(c.relforcerowsecurity, false) AS forced
    FROM (SELECT to_regclass('public.data_request_own_return_exports') AS oid) lookup
    LEFT JOIN pg_class c ON c.oid = lookup.oid`, [exportMigration]);
  expect(state).toEqual({ applied: state.applied, table_exists: state.applied, rls: state.applied, forced: state.applied });
  return state.applied;
}

export const dataRequestScopeReviewMigration = '092_data_rights_scope_review_claim.sql';
export const dataRequestScopeReviewVocabulary = {
  auditEvent: 'DATA_REQUEST_SCOPE_REVIEW_CLAIMED',
  command: 'DATA_REQUEST_SCOPE_REVIEW_CLAIM',
} as const;
export async function dataRequestScopeReviewApplied(client: Pick<Client, 'query'>): Promise<boolean> {
  const { rows: [state] } = await client.query(
    'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename=$1) AS applied', [dataRequestScopeReviewMigration]);
  return state.applied === true;
}

export const dataRequestMigration = '089_data_rights_request_intake.sql';
export const dataRequestIntakeVocabulary = {
  auditEvent: 'DATA_REQUEST_SUBMITTED',
  auditResource: 'DATA_REQUEST',
  command: 'DATA_REQUEST_CREATE_SELF',
} as const;

export async function expectDataRequestMigrationInventory(client: Pick<Client, 'query'>): Promise<boolean> {
  const { rows: [state] } = await client.query(`
    SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied,
      c.oid IS NOT NULL AS table_exists, coalesce(c.relrowsecurity, false) AS rls,
      coalesce(c.relforcerowsecurity, false) AS forced
    FROM (SELECT to_regclass('public.data_requests') AS oid) lookup
    LEFT JOIN pg_class c ON c.oid = lookup.oid`, [dataRequestMigration]);
  expect(state).toEqual({ applied: state.applied, table_exists: state.applied, rls: state.applied, forced: state.applied });

  const { rows: columns } = await client.query(`
    SELECT attname AS name,
      has_column_privilege('xiaoshuyin_app', attrelid, attnum, 'INSERT') AS insertable
    FROM pg_attribute WHERE attrelid = to_regclass('public.data_requests')
       AND attnum > 0 AND NOT attisdropped ORDER BY attnum`);
  const expected = [
    ['id', false], ['requester_account_id', true], ['requester_person_id', true],
    ['family_id', true], ['case_id', true], ['message_id', true],
    ['request_type', false], ['scope_kind', false], ['status', false], ['submitted_at', false],
  ];
  if (await dataRequestScopeReviewApplied(client)) {
    for (const name of ['scope_review_claimed_at', 'scope_review_claim_account_id', 'scope_review_claim_person_id',
      'scope_review_claim_assignment_id', 'scope_review_claim_parent_grant_id']) expected.push([name, false]);
  }
  if ((await client.query('SELECT 1 FROM schema_migrations WHERE filename=$1', [ownMessageScopeMigration])).rowCount === 1) {
    expected.push(['verified_at', false], ['online_due_at', false]);
  }
  expect(columns).toEqual(state.applied ? expected.map(([name, insertable]) => ({ name, insertable })) : []);

  const { rows: triggers } = await client.query(`
    SELECT tgname FROM pg_trigger
    WHERE (tgrelid = 'public.idempotency_keys'::regclass
      AND tgname IN ('data_request_receipt_must_settle', 'data_request_receipt_settlement'))
      OR (tgrelid = to_regclass('public.data_requests') AND tgname = 'data_request_intake_must_settle')
    ORDER BY tgname`);
  expect(triggers.map(row => row.tgname)).toEqual(
    state.applied ? ['data_request_intake_must_settle', 'data_request_receipt_must_settle', 'data_request_receipt_settlement'] : []);
  return state.applied;
}

export const goalResponsibilityAssertionPolicies = [
  ['assertions_goal_responsibility_insert', 'INSERT', 'PERMISSIVE', 'xiaoshuyin_migrator'],
  ['assertions_goal_responsibility_insert_fence', 'INSERT', 'RESTRICTIVE', 'xiaoshuyin_migrator'],
  ['assertions_goal_responsibility_lock', 'UPDATE', 'PERMISSIVE', 'xiaoshuyin_migrator'],
  ['assertions_goal_responsibility_lock_fence', 'UPDATE', 'RESTRICTIVE', 'xiaoshuyin_migrator'],
  ['assertions_goal_responsibility_read', 'SELECT', 'PERMISSIVE', 'xiaoshuyin_migrator'],
  ['assertions_goal_responsibility_read_fence', 'SELECT', 'RESTRICTIVE', 'xiaoshuyin_migrator'],
  ['assertions_responsibility_marker_insert', 'INSERT', 'RESTRICTIVE', 'xiaoshuyin_app'],
  ['assertions_responsibility_marker_read', 'SELECT', 'RESTRICTIVE', 'xiaoshuyin_app'],
  ['assertions_responsibility_marker_update', 'UPDATE', 'RESTRICTIVE', 'xiaoshuyin_app'],
] as const;

export async function expectDialogueRunMigrationInventory(
  client: Pick<Client, 'query'>
): Promise<boolean> {
  const { rows: [state] } = await client.query<{
    applied: boolean;
    lifecycle_applied: boolean;
    expiry_applied: boolean;
    scope_applied: boolean;
    table_exists: boolean;
    rls_enabled: boolean;
    rls_forced: boolean;
  }>(
    `SELECT EXISTS (
       SELECT 1 FROM schema_migrations WHERE filename = '070_dialogue_run_ingress.sql'
     ) AS applied,
     EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS lifecycle_applied,
     EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $2) AS expiry_applied,
     EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $3) AS scope_applied,
     relation.oid IS NOT NULL AS table_exists,
     COALESCE(relation.relrowsecurity, false) AS rls_enabled,
     COALESCE(relation.relforcerowsecurity, false) AS rls_forced
     FROM (SELECT to_regclass('public.ai_runs') AS oid) AS lookup
     LEFT JOIN pg_class AS relation ON relation.oid = lookup.oid`,
    [aiTaskLifecycleMigration, expiryMigration, ownMessageScopeMigration]
  );
  expect(state).toEqual({
    applied: state.applied, lifecycle_applied: state.lifecycle_applied, expiry_applied: state.expiry_applied,
    scope_applied: state.scope_applied, table_exists: state.applied, rls_enabled: state.applied, rls_forced: state.applied,
  });

  const { rows: policies } = await client.query(
    `SELECT policyname, roles::text[] AS roles, permissive, cmd
       FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ai_runs' ORDER BY policyname`
  );
  expect(policies).toEqual(state.applied ? [
    ...(await a2001AdmissionApplied(client) ? [
      { policyname: 'a2001_terminal_runs', roles: ['xiaoshuyin_migrator'], permissive: 'PERMISSIVE', cmd: 'SELECT' },
    ] : []),
    ...(state.lifecycle_applied ? [
      { policyname: 'ai_runs_execution_read', roles: ['xiaoshuyin_migrator'], permissive: 'PERMISSIVE', cmd: 'SELECT' },
      { policyname: 'ai_runs_execution_update', roles: ['xiaoshuyin_migrator'], permissive: 'PERMISSIVE', cmd: 'UPDATE' },
    ] : []),
    ...(state.expiry_applied ? [
      { policyname: 'ai_runs_expiry_read', roles: ['xiaoshuyin_migrator'], permissive: 'PERMISSIVE', cmd: 'SELECT' },
      { policyname: 'ai_runs_expiry_update', roles: ['xiaoshuyin_migrator'], permissive: 'PERMISSIVE', cmd: 'UPDATE' },
    ] : []),
    { policyname: 'ai_runs_insert_own', roles: ['xiaoshuyin_app'], permissive: 'PERMISSIVE', cmd: 'INSERT' },
    { policyname: 'ai_runs_read_own', roles: ['xiaoshuyin_app'], permissive: 'PERMISSIVE', cmd: 'SELECT' },
    ...(state.scope_applied ? [
      { policyname: 'ai_runs_rights_stop', roles: ['public'], permissive: 'RESTRICTIVE', cmd: 'ALL' },
      { policyname: 'verify_ai_runs', roles: ['xiaoshuyin_migrator'], permissive: 'PERMISSIVE', cmd: 'SELECT' },
    ] : []),
  ] : []);
  if (state.applied) {
    const { rows: [grants] } = await client.query(
      `SELECT
         has_table_privilege('xiaoshuyin_app', 'public.ai_runs', 'SELECT') AS can_read,
         has_column_privilege('xiaoshuyin_app', 'public.ai_runs', 'id', 'SELECT') AS can_read_receipt,
         has_column_privilege('xiaoshuyin_app', 'public.ai_runs', 'case_version', 'INSERT') AS can_insert_source,
         has_column_privilege('xiaoshuyin_app', 'public.ai_runs', 'id', 'INSERT') AS can_insert_id,
         has_column_privilege('xiaoshuyin_app', 'public.ai_runs', 'completed_at', 'INSERT') AS can_insert_completed_at,
         has_any_column_privilege('xiaoshuyin_app', 'public.ai_runs', 'UPDATE') AS can_update,
         has_table_privilege('xiaoshuyin_app', 'public.ai_runs', 'DELETE') AS can_delete`
    );
    expect(grants).toEqual({
      can_read: !state.lifecycle_applied,
      can_read_receipt: true,
      can_insert_source: true,
      can_insert_id: false,
      can_insert_completed_at: false,
      can_update: false,
      can_delete: false,
    });
  }
  return state.applied;
}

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
  const publicationUseMigration = '072_professional_publication_use_guard.sql';
  const stopPolicies = [
    ...['families', 'family_members', 'persons', 'person_compliance_profiles', 'cases',
      'scene_node_states', 'dialogue_messages', 'a2001_first_answer_links', 'ai_runs', 'assertions',
      'observations', 'idempotency_keys', 'business_audit_events', 'case_events']
      .map(table => [`verify_${table}`, table, 'PERMISSIVE', 'SELECT', 'xiaoshuyin_migrator'] as const),
    ...['families', 'family_members', 'persons', 'person_compliance_profiles', 'cases',
      'scene_node_states', 'dialogue_messages']
      .map(table => [`verify_${table}_lock`, table, 'PERMISSIVE', 'UPDATE', 'xiaoshuyin_migrator'] as const),
    ['verify_audit_hidden', 'business_audit_events', 'RESTRICTIVE', 'ALL', 'xiaoshuyin_app'],
    ['verify_slot_hidden', 'idempotency_keys', 'RESTRICTIVE', 'ALL', 'xiaoshuyin_app'],
    ['verify_audit_insert', 'business_audit_events', 'PERMISSIVE', 'INSERT', 'xiaoshuyin_migrator'],
    ['verify_audit_read', 'business_audit_events', 'PERMISSIVE', 'SELECT', 'xiaoshuyin_migrator'],
    ['verify_self_request', 'data_requests', 'PERMISSIVE', 'SELECT', 'xiaoshuyin_migrator'],
    ['messages_rights_stop', 'dialogue_messages', 'RESTRICTIVE', 'ALL', 'public'],
    ['messages_rights_use_lock', 'dialogue_messages', 'PERMISSIVE', 'UPDATE', 'xiaoshuyin_migrator'],
    ['assertions_rights_stop', 'assertions', 'RESTRICTIVE', 'ALL', 'public'],
    ['observations_rights_stop', 'observations', 'RESTRICTIVE', 'ALL', 'public'],
    ['ai_runs_rights_stop', 'ai_runs', 'RESTRICTIVE', 'ALL', 'public'],
  ] as const;
  const expectedStaffClaimPolicies = [
    ['data_rights_review_staff_self', 'staff_assignments', 'PERMISSIVE', 'SELECT', 'xiaoshuyin_migrator'],
    ['data_rights_review_exact_rows', 'data_requests', 'PERMISSIVE', 'SELECT', 'xiaoshuyin_migrator'],
    ['data_rights_review_exact_update', 'data_requests', 'PERMISSIVE', 'UPDATE', 'xiaoshuyin_migrator'],
    ['data_rights_review_audit_migrator', 'business_audit_events', 'PERMISSIVE', 'ALL', 'xiaoshuyin_migrator'],
    ['data_rights_review_audit_hidden', 'business_audit_events', 'RESTRICTIVE', 'ALL', 'xiaoshuyin_app'],
    ['data_rights_review_receipt_hidden', 'idempotency_keys', 'RESTRICTIVE', 'ALL', 'xiaoshuyin_app'],
  ] as const;
  const expectedDataRequestPolicies = [
    ['data_requests_self_read', 'data_requests', 'PERMISSIVE', 'SELECT'],
    ['data_requests_self_insert', 'data_requests', 'PERMISSIVE', 'INSERT'],
    ['data_request_audit_hidden', 'business_audit_events', 'RESTRICTIVE', 'SELECT'],
    ['data_request_audit_insert', 'business_audit_events', 'RESTRICTIVE', 'INSERT'],
    ['data_request_idempotency_scope', 'idempotency_keys', 'RESTRICTIVE', 'ALL'],
  ] as const;
  const expectedReferralPolicies = [
    ['accounts_runtime_referral_staff_self_read', 'accounts', 'PERMISSIVE', ['xiaoshuyin_app'], 'SELECT'],
    ['cases_referral_staff_lock_read', 'cases', 'PERMISSIVE', ['xiaoshuyin_migrator'], 'SELECT'],
    ['cases_referral_staff_lock', 'cases', 'PERMISSIVE', ['xiaoshuyin_migrator'], 'UPDATE'],
    ['staff_assignments_referral_case_lock', 'staff_assignments', 'PERMISSIVE', ['xiaoshuyin_migrator'], 'SELECT'],
    ['audit_staff_referral_history_read', 'business_audit_events', 'PERMISSIVE', ['xiaoshuyin_app', 'xiaoshuyin_migrator'], 'SELECT'],
    ['case_events_staff_referral_history_read', 'case_events', 'PERMISSIVE', ['xiaoshuyin_app', 'xiaoshuyin_migrator'], 'SELECT'],
    ['family_members_referral_subject_read', 'family_members', 'PERMISSIVE', ['xiaoshuyin_migrator'], 'SELECT'],
    ['pcp_referral_subject_read', 'person_compliance_profiles', 'PERMISSIVE', ['xiaoshuyin_migrator'], 'SELECT'],
    ['pcp_referral_subject_lock', 'person_compliance_profiles', 'PERMISSIVE', ['xiaoshuyin_migrator'], 'UPDATE'],
    ['audit_staff_referral_insert', 'business_audit_events', 'PERMISSIVE', ['xiaoshuyin_migrator'], 'INSERT'],
    ['case_events_staff_referral_insert', 'case_events', 'PERMISSIVE', ['xiaoshuyin_migrator'], 'INSERT'],
    ['referrals_family_scope', 'referrals', 'PERMISSIVE', ['xiaoshuyin_app', 'xiaoshuyin_migrator'], 'ALL'],
    ['referrals_staff_select', 'referrals', 'PERMISSIVE', ['xiaoshuyin_app', 'xiaoshuyin_migrator'], 'SELECT'],
    ['referrals_staff_update', 'referrals', 'PERMISSIVE', ['xiaoshuyin_migrator'], 'UPDATE'],
    ['support_resources_migrator', 'support_resources', 'PERMISSIVE', ['xiaoshuyin_migrator'], 'ALL'],
    ['audit_referral_history_scope', 'business_audit_events', 'RESTRICTIVE', ['xiaoshuyin_app'], 'SELECT'],
    ['case_events_referral_history_scope', 'case_events', 'RESTRICTIVE', ['xiaoshuyin_app'], 'SELECT'],
  ] as const;
  const expectedPublicationUsePolicies = [
    ['professional_publication_use_read', 'professional_knowledge_versions', 'SELECT', 'PERMISSIVE'],
    ['professional_publication_use_lock', 'professional_knowledge_versions', 'UPDATE', 'PERMISSIVE'],
    ['professional_publication_use_no_write', 'professional_knowledge_versions', 'UPDATE', 'RESTRICTIVE'],
    ['professional_publication_use_evidence_read', 'professional_knowledge_approval_evidence', 'SELECT', 'PERMISSIVE'],
    ['professional_publication_use_staff_read', 'staff_assignments', 'SELECT', 'PERMISSIVE'],
  ] as const;
  const familyMemoryMigration = '078_family_memory_foundation.sql';
  const historyPolicies = [
    ['own_return_receipt_bind','own_return_receipt_subjects','INSERT'],
    ['own_return_receipt_subject_read','own_return_receipt_subjects','SELECT'],
    ['own_return_receipt_audit_read','business_audit_events','SELECT'],
  ] as const;
  const exportPolicies = [
    ['own_return_source', 'data_request_own_return_exports', 'PERMISSIVE', 'ALL', 'xiaoshuyin_migrator'],
    ['own_return_expired', 'data_request_own_return_exports', 'PERMISSIVE', 'SELECT', 'xiaoshuyin_migrator'],
    ['own_return_expiry_lock', 'data_request_own_return_exports', 'PERMISSIVE', 'UPDATE', 'xiaoshuyin_migrator'],
    ['own_return_sweep', 'data_request_own_return_exports', 'PERMISSIVE', 'DELETE', 'xiaoshuyin_migrator'],
    ['own_return_private_audit', 'business_audit_events', 'RESTRICTIVE', 'ALL', 'xiaoshuyin_app'],
    ['own_return_private_receipt', 'idempotency_keys', 'RESTRICTIVE', 'ALL', 'xiaoshuyin_app'],
  ] as const;
  const cleanupMigration = '095_family_memory_a1001_cleanup.sql';
  const cleanupPolicies = [
    ['cleanup_profile', 'person_compliance_profiles', 'SELECT'],
    ['cleanup_profile_lock', 'person_compliance_profiles', 'UPDATE'],
    ['cleanup_family', 'families', 'SELECT'],
    ['cleanup_family_lock', 'families', 'UPDATE'],
    ['cleanup_member', 'family_members', 'SELECT'],
    ['cleanup_member_lock', 'family_members', 'UPDATE'],
    ['cleanup_reporter', 'persons', 'SELECT'],
    ['cleanup_reporter_lock', 'persons', 'UPDATE'],
    ['cleanup_case', 'cases', 'SELECT'],
    ['cleanup_case_lock', 'cases', 'UPDATE'],
    ['cleanup_context', 'digital_use_assessment_context', 'SELECT'],
    ['cleanup_context_lock', 'digital_use_assessment_context', 'UPDATE'],
    ['cleanup_event', 'case_events', 'SELECT'],
    ['cleanup_event_lock', 'case_events', 'UPDATE'],
    ['cleanup_node', 'scene_node_states', 'SELECT'],
    ['cleanup_node_lock', 'scene_node_states', 'UPDATE'],
    ['cleanup_sleep', 'assertions', 'SELECT'],
    ['cleanup_sleep_lock', 'assertions', 'UPDATE'],
  ] as const;
  const attemptMigration = '104_family_memory_a1001_attempt.sql';
  const attemptPolicies = [
    ['attempt_profile', 'person_compliance_profiles', 'SELECT'],
    ['attempt_family', 'families', 'SELECT'],
    ['attempt_member', 'family_members', 'SELECT'],
    ['attempt_reporter', 'persons', 'SELECT'],
    ['attempt_case', 'cases', 'SELECT'],
    ['attempt_context', 'digital_use_assessment_context', 'SELECT'],
    ['attempt_event', 'case_events', 'SELECT'],
    ['attempt_node', 'scene_node_states', 'SELECT'],
    ['attempt_sleep', 'assertions', 'SELECT'],
    ['attempt_sleep_lock', 'assertions', 'UPDATE'],
    ['attempt_profile_lock', 'person_compliance_profiles', 'UPDATE'],
    ['attempt_family_lock', 'families', 'UPDATE'],
    ['attempt_member_lock', 'family_members', 'UPDATE'],
    ['attempt_reporter_lock', 'persons', 'UPDATE'],
    ['attempt_case_lock', 'cases', 'UPDATE'],
    ['attempt_context_lock', 'digital_use_assessment_context', 'UPDATE'],
    ['attempt_event_lock', 'case_events', 'UPDATE'],
    ['attempt_node_lock', 'scene_node_states', 'UPDATE'],
  ] as const;
  const expectedFamilyMemoryPolicies = [
    ['derived_memories_migrator_all', 'derived_memories', 'ALL', 'PERMISSIVE', 'xiaoshuyin_migrator'],
    ['memory_source_links_migrator_all', 'memory_source_links', 'ALL', 'PERMISSIVE', 'xiaoshuyin_migrator'],
  ] as const;
  const { rows: appliedMigrations } = await client.query<{ filename: string }>(
    `SELECT filename FROM schema_migrations WHERE filename = ANY($1::text[])`,
    [[...expectedAuditPolicies.map(([filename]) => filename), projectionMigration, consumptionMigration,
      goalResponsibilityMigration, candidateInsertMigration, aiTaskLifecycleMigration, expiryMigration, ownMessageScopeMigration, publicationUseMigration,
      referralMigration, familyMemoryMigration, cleanupMigration, attemptMigration, exportMigration, returnHistoryMigration]]
  );
  const { rows: policies } = await client.query(
    `SELECT policyname, tablename, permissive, roles::text[] AS roles, cmd
       FROM pg_policies
      WHERE schemaname = 'public'`
  );

  const dataRequestApplied = await expectDataRequestMigrationInventory(client);
  const stopApplied = appliedMigrations.some(({ filename }) => filename === ownMessageScopeMigration);
  for (const [policyname, tablename, permissive, cmd, role] of stopPolicies) {
    expect(policies.filter(policy => policy.policyname === policyname))
      .toEqual(stopApplied ? [{ policyname, tablename, permissive, cmd, roles: [role] }] : []);
  }
  const claimApplied = await dataRequestScopeReviewApplied(client);
  const admissionApplied = await expectA2001PrivateInventory(client);
  const dialogueRunApplied = await expectDialogueRunMigrationInventory(client);
  const a2001FirstAnswerApplied = await expectA2001FirstAnswerMigrationInventory(client);
  await expectPhase4DraftPolicyInventory(client);
  await expectPhase4ExecutionInventory(client);
  await expectPhase4BoundaryInventory(client);
  await expectPhase4ReviewInventory(client);
  const gatewayApplied = await expectPhase4GatewayDefinitionPolicy(client);
  const dispatchApplied = (await client.query(
    "SELECT 1 FROM schema_migrations WHERE filename='100_caregiver_followup_dispatch.sql'",
  )).rowCount === 1;
  const dispatchTables = ['cases', 'families', 'family_members', 'persons'];
  for (const [policyname, cmd] of [['followup_inspect', 'SELECT'], ['followup_lock', 'UPDATE']]) {
    expect(policies.filter(policy => policy.policyname === policyname)
      .sort((a, b) => a.tablename.localeCompare(b.tablename)))
      .toEqual(dispatchApplied ? dispatchTables.map(tablename => ({
        policyname, tablename, permissive: 'PERMISSIVE', roles: ['xiaoshuyin_migrator'], cmd,
      })) : []);
  }
  const model = await modelPolicies(client);
  const observedModel = policies.filter(p => p.policyname.startsWith('model_') || p.policyname.startsWith('mp_'));
  expect(observedModel).toHaveLength(model.length);
  for (const policy of model) expect(observedModel).toContainEqual(policy);
  const conversionApplied = (await client.query(
    "SELECT 1 FROM schema_migrations WHERE filename='108_reviewed_intervention_definition.sql'",
  )).rowCount === 1;
  const conversionPolicies = [
    ['rd_creator_staff', 'staff_assignments', 'SELECT'],
    ['rd_creator_definition', 'intervention_definitions', 'SELECT'],
    ['rd_convert', 'intervention_definitions', 'UPDATE'],
    ['rd_review_read', 'professional_knowledge_review_evidence', 'SELECT'],
    ['rd_approval_read', 'professional_knowledge_approval_evidence', 'SELECT'],
    ['rd_release_read', 'business_audit_events', 'SELECT'],
    ['rd_creator_audit', 'business_audit_events', 'SELECT'],
    ['rd_creator_receipt', 'idempotency_keys', 'SELECT'],
  ] as const;
  for (const [policyname, tablename, cmd] of conversionPolicies) {
    expect(policies.filter(policy => policy.policyname === policyname)).toEqual(conversionApplied ? [{
      policyname, tablename, permissive: 'PERMISSIVE', roles: ['xiaoshuyin_migrator'], cmd,
    }] : []);
  }
  const phase4Tables = new Set<string>(phase4StorageTables);
  const consumptionApplied = appliedMigrations.some(({ filename }) => filename === consumptionMigration);
  const projectionApplied = appliedMigrations.some(({ filename }) => filename === projectionMigration);
  const goalResponsibilityApplied = appliedMigrations.some(({ filename }) => filename === goalResponsibilityMigration);
  const candidateInsertApplied = appliedMigrations.some(({ filename }) => filename === candidateInsertMigration);
  const publicationUseApplied = appliedMigrations.some(({ filename }) => filename === publicationUseMigration);
  const referralApplied = appliedMigrations.some(({ filename }) => filename === referralMigration);
  const historyApplied = appliedMigrations.some(({filename}) => filename === returnHistoryMigration);
  const exportApplied = appliedMigrations.some(({ filename }) => filename === exportMigration);
  const cleanupApplied = appliedMigrations.some(({ filename }) => filename === cleanupMigration);
  const attemptApplied = appliedMigrations.some(({ filename }) => filename === attemptMigration);
  const familyMemoryApplied = appliedMigrations.some(({ filename }) => filename === familyMemoryMigration);
  const expectedAuditCount = expectedAuditPolicies.filter(([filename]) =>
    appliedMigrations.some((migration) => migration.filename === filename)).length;
  expect(policies.filter(({ tablename }) => !phase4Tables.has(tablename))).toHaveLength(
    113 + model.length + expectedAuditCount + Number(gatewayApplied) + (dispatchApplied ? 2 * dispatchTables.length : 0) +
    (conversionApplied ? conversionPolicies.length : 0) +
    (projectionApplied ? expectedProjectionPolicies.length : 0) +
    (consumptionApplied ? expectedConsumptionPolicies.length : 0) +
    (goalResponsibilityApplied ? goalResponsibilityAssertionPolicies.length : 0) +
    (candidateInsertApplied ? 1 : 0) +
    (dialogueRunApplied ? 2 : 0) +
    (appliedMigrations.some(({ filename }) => filename === aiTaskLifecycleMigration) ? 2 : 0) +
    (appliedMigrations.some(({ filename }) => filename === expiryMigration) ? 2 : 0) +
    (publicationUseApplied ? expectedPublicationUsePolicies.length : 0) +
    (referralApplied ? expectedReferralPolicies.length : 0) +
    (a2001FirstAnswerApplied ? 2 : 0) +
    (admissionApplied ? 2 : 0) +
    (familyMemoryApplied ? expectedFamilyMemoryPolicies.length : 0) +
    (stopApplied ? stopPolicies.length : 0) +
    (exportApplied ? exportPolicies.length : 0) + (historyApplied ? historyPolicies.length : 0) +
    (cleanupApplied ? cleanupPolicies.length : 0) +
    (attemptApplied ? attemptPolicies.length : 0) +
    (dataRequestApplied ? expectedDataRequestPolicies.length : 0) + (claimApplied ? expectedStaffClaimPolicies.length : 0)
  );
  for (const [policyname,tablename,cmd] of historyPolicies) {
    expect(policies.filter(policy => policy.policyname === policyname))
      .toEqual(historyApplied ? [{policyname,tablename,cmd,roles:['xiaoshuyin_migrator'],permissive:'PERMISSIVE'}] : []);
  }
  for (const [policyname, tablename, permissive, cmd, role] of exportPolicies) {
    expect(policies.filter(policy => policy.policyname === policyname))
      .toEqual(exportApplied ? [{ policyname, tablename, permissive, roles: [role], cmd }] : []);
  }
  for (const [policyname, tablename, cmd] of cleanupPolicies) {
    expect(policies.filter(policy => policy.policyname === policyname)).toEqual(cleanupApplied ? [{
      policyname, tablename, permissive: 'PERMISSIVE', roles: ['xiaoshuyin_migrator'], cmd,
    }] : []);
  }
  for (const [policyname, tablename, cmd] of attemptPolicies) {
    expect(policies.filter(policy => policy.policyname === policyname)).toEqual(attemptApplied ? [{
      policyname, tablename, permissive: 'PERMISSIVE', roles: ['xiaoshuyin_migrator'], cmd,
    }] : []);
  }
  for (const [policyname, tablename, permissive, cmd, role] of expectedStaffClaimPolicies) {
    expect(policies.filter(policy => policy.policyname === policyname))
      .toEqual(claimApplied ? [{ policyname, tablename, permissive, roles: [role], cmd }] : []);
  }
  for (const [policyname, tablename, permissive, cmd] of expectedDataRequestPolicies) {
    expect(policies.filter(policy => policy.policyname === policyname))
      .toEqual(dataRequestApplied ? [{ policyname, tablename, permissive, roles: ['xiaoshuyin_app'], cmd }] : []);
  }
  for (const [policyname, tablename, permissive, roles, cmd] of expectedReferralPolicies) {
    expect(policies.filter((policy) => policy.policyname === policyname)).toEqual(referralApplied ? [{
      policyname,
      tablename,
      permissive,
      roles: [...roles],
      cmd,
    }] : []);
  }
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
  for (const [policyname, cmd, permissive, role] of goalResponsibilityAssertionPolicies) {
    expect(policies.filter((policy) => policy.policyname === policyname)).toEqual(goalResponsibilityApplied ? [{
      policyname,
      tablename: 'assertions',
      permissive,
      roles: [role],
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
  for (const [policyname, tablename, cmd, permissive] of expectedPublicationUsePolicies) {
    expect(policies.filter((policy) => policy.policyname === policyname)).toEqual(publicationUseApplied ? [{
      policyname,
      tablename,
      permissive,
      roles: ['xiaoshuyin_migrator'],
      cmd,
    }] : []);
  }
  for (const [policyname, tablename, cmd, permissive, role] of expectedFamilyMemoryPolicies) {
    expect(policies.filter((policy) => policy.policyname === policyname)).toEqual(familyMemoryApplied ? [{
      policyname,
      tablename,
      permissive,
      roles: [role],
      cmd,
    }] : []);
  }
}
