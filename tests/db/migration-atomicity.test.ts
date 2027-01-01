/**
 * migration-atomicity.test.ts
 *
 * Comprehensive end-to-end and unit verification of migration execution atomicity (Finding #16 remediation).
 *
 * Verifies:
 * 1. Fresh database rebuild: every checked-in migration applied in a single clean run, checksums recorded, replay is a no-op.
 * 2. Existing database upgrade: legacy 001-003 state upgrades cleanly without rewriting historical timestamps.
 * 3. Migration SQL failure rollback through REAL PRODUCTION RUNNER: when a migration statement fails,
 *    the runner rolls back the transaction, DDL is absent, schema_migrations row is absent, and later migrations are skipped.
 * 4. Deterministic metadata failure rollback through REAL PRODUCTION RUNNER: when DDL succeeds but schema_migrations
 *    INSERT fails deterministically via a trigger, the runner-owned transaction rolls back all DDL effects.
 * 5. Checksum mismatch fail-closed: any tampered checksum in schema_migrations causes fail-closed before later migrations.
 * 6. Future migration transaction guard: unauthorized top-level transaction controls and fingerprint mismatches fail closed.
 */

import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { a2001AdmissionMigration, modelBasisApplied, dataRequestScopeReviewMigration, dataRequestScopeReviewApplied, dataRequestMigration, expectDataRequestMigrationInventory, expectPublicRlsPolicyInventory, aiTaskLifecycleMigration, referralMigration, repoMigrationFiles, returnHistoryMigration } from '../setup/migrations.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  LEGACY_TRANSACTION_WRAPPED_MIGRATIONS,
  scanTopLevelTransactionStatements,
  sha256,
  validateAndPrepareMigrationSql,
} from '../../scripts/db-migrate.mjs';

import {
  phase4DraftGatewayApplied,
  phase4DraftStorageApplied,
  phase4PlanActivationApplied,
  phase4CheckinApplied,
  expectPhase4ReviewInventory,
  phase4ReviewApplied,
  phase4ReviewMigrationFile,
  phase4ReviewCompletionApplied,
  phase4ReviewCompletionMigrationFile,
  phase4VoluntaryPlanApplied,
  phase4VoluntaryPlanMigrationFile,
} from '../setup/phase4-migration-inventory.js';

const processingMigration = '119_data_rights_staff_verified_processing_read.sql';
const baselineIntentMigration = '120_goal_baseline_message_intent.sql';
const verifyReceiptMigration = '118_data_rights_staff_verify_receipt_read.sql';
const sourceReadMigration = '117_case_recurrence_source_read.sql';
const ROOT = new URL('../..', import.meta.url).pathname;
const MIGRATIONS_DIR = join(ROOT, 'db', 'migrations');

// Fallback to local .env if run directly without exported environment
function loadEnvFallback() {
  if (process.env['TEST_ADMIN_DATABASE_URL'] && process.env['MIGRATION_DATABASE_URL']) return;
  const envPath = join(ROOT, '.env');
  if (existsSync(envPath)) {
    const content = readFileSync(envPath, 'utf8');
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq > 0) {
        const k = trimmed.slice(0, eq).trim();
        const v = trimmed.slice(eq + 1).trim();
        if (!process.env[k]) {
          process.env[k] = v;
        }
      }
    }
  }
}
loadEnvFallback();

const TEST_ADMIN_URL = process.env['TEST_ADMIN_DATABASE_URL'];
const BASE_MIGRATION_URL = process.env['MIGRATION_DATABASE_URL'];

function quoteIdent(name: string): string {
  return '"' + String(name).replace(/"/g, '""') + '"';
}

function getMigratorRole(url: string): string {
  const parsed = new URL(url);
  return decodeURIComponent(parsed.username);
}

function buildDbUrl(baseUrl: string, dbName: string): string {
  const u = new URL(baseUrl);
  u.pathname = `/${dbName}`;
  return u.toString();
}

type SecurityDefinerRow = {
  schema_name: string;
  proname: string;
  signature: string;
  result_type: string;
  volatility: string;
  owner_name: string;
  proconfig: string[] | null;
  public_execute: boolean;
  app_execute: boolean;
  unauthorized_execute: boolean;
};

const FINDING15_EXPECTED_DEFINERS: Record<
  string,
  { searchPath: string; appExecute: boolean }
> = {
  'public.scene_artifacts_insert_guard': {
    searchPath: 'pg_catalog, public, pg_temp',
    appExecute: false,
  },
  'app.confirm_goal_transition': {
    searchPath: 'pg_catalog, public, pg_temp',
    appExecute: true,
  },
  'app.dependency_review_propagation_authorized': {
    searchPath: 'pg_catalog, app, pg_temp',
    appExecute: true,
  },
  'app.verify_professional_knowledge_consumption': {
    searchPath: 'pg_catalog, pg_temp',
    appExecute: true,
  },
  'app.verify_professional_knowledge_publication_binding': {
    searchPath: 'pg_catalog, pg_temp',
    appExecute: true,
  },
  'app.commit_professional_knowledge': {
    searchPath: 'pg_catalog, pg_temp',
    appExecute: true,
  },
  'app.commit_professional_knowledge_review': {
    searchPath: 'pg_catalog, public, app, pg_temp',
    appExecute: false,
  },
  'app.commit_professional_knowledge_release': {
    searchPath: 'pg_catalog, public, app, pg_temp',
    appExecute: false,
  },
  'app.require_staff_authority_control': {
    searchPath: 'pg_catalog, public, pg_temp',
    appExecute: true,
  },
  'app.grant_staff_authority': {
    searchPath: 'pg_catalog, public, pg_temp',
    appExecute: true,
  },
  'app.revoke_staff_authority': {
    searchPath: 'pg_catalog, public, pg_temp',
    appExecute: true,
  },
  'app.read_staff_authority': {
    searchPath: 'pg_catalog, public, pg_temp',
    appExecute: true,
  },
  'app.propagate_downstream_dependency_review': {
    searchPath: 'pg_catalog, public, pg_temp',
    appExecute: true,
  },
};

const REVIEW_DEFINERS: Record<string, { signature: string; result_type: string; appExecute: boolean }> = {
  'app.bind_review_subject': { signature: '', result_type: 'trigger', appExecute: false },
  'app.guard_case_review_edge': { signature: '', result_type: 'trigger', appExecute: false },
  'app.transition_case_for_review': { signature: 'uuid, uuid, integer', result_type: 'void', appExecute: false },
  'app.verify_caregiver_case_review_envelope': { signature: 'text, text, bytea, text', result_type: 'jsonb', appExecute: false },
  'app.caregiver_review_source_index': { signature: 'uuid, uuid, jsonb', result_type: 'jsonb', appExecute: false },
  'app.commit_caregiver_case_review': { signature: 'text, text, bytea', result_type: 'jsonb', appExecute: true },
  'app.read_caregiver_case_reviews': { signature: 'text, text, bytea', result_type: 'jsonb', appExecute: true },
};

// RC4: additive 076 inventory; never permit these on an Open-only predecessor.
const REVIEW_COMPLETION_DEFINERS: Record<string, { signature: string; result_type: string; appExecute: boolean; volatility: string }> = {
  'app.guard_review_history': { signature: '', result_type: 'trigger', appExecute: false, volatility: 'v' },
  'app.lock_caregiver_review_read_key': { signature: 'text, uuid, uuid, bytea', result_type: 'timestamp with time zone', appExecute: true, volatility: 'v' },
  'app.read_pending_caregiver_case_review': { signature: 'text, text, bytea', result_type: 'jsonb', appExecute: true, volatility: 'v' },
  'app.lock_caregiver_case_review_completion': { signature: 'text, text, bytea', result_type: 'jsonb', appExecute: true, volatility: 'v' },
  'app.caregiver_review_reassessment_targets': { signature: 'uuid, uuid, uuid', result_type: 'jsonb', appExecute: false, volatility: 's' },
  'app.caregiver_review_adjusted_predecessor': { signature: 'uuid, uuid', result_type: 'boolean', appExecute: false, volatility: 's' },
  'app.verify_caregiver_review_completion_envelope': { signature: 'text, text, bytea, text', result_type: 'jsonb', appExecute: false, volatility: 'v' },
  'app.propagate_caregiver_review_reassessment': { signature: 'uuid', result_type: 'jsonb', appExecute: false, volatility: 'v' },
  'app.complete_caregiver_case_review': { signature: 'text, text, bytea, text', result_type: 'jsonb', appExecute: true, volatility: 'v' },
  'app.require_caregiver_review_completion_settlement': { signature: '', result_type: 'trigger', appExecute: false, volatility: 'v' },
};

const VOLUNTARY_PLAN_DEFINERS: typeof REVIEW_COMPLETION_DEFINERS = {
  'app.commit_caregiver_voluntary_decision': { signature: 'text, text, bytea, text', result_type: 'jsonb', appExecute: true, volatility: 'v' },
  'app.is_caregiver_voluntary_resume_current': { signature: 'uuid, uuid, integer, text', result_type: 'boolean', appExecute: true, volatility: 'v' },
  'app.lock_caregiver_voluntary_decision': { signature: 'text, text, bytea', result_type: 'void', appExecute: true, volatility: 'v' },
  'app.read_caregiver_voluntary_decisions': { signature: 'text, text, bytea', result_type: 'jsonb', appExecute: true, volatility: 'v' },
  'app.require_caregiver_voluntary_settlement': { signature: '', result_type: 'trigger', appExecute: false, volatility: 'v' },
  'app.verify_caregiver_voluntary_decision': { signature: 'text, text, bytea, text', result_type: 'jsonb', appExecute: false, volatility: 'v' },
};

const familyAllianceAssertionBodiesMigration = '094_family_alliance_assertion_bodies.sql';
const FAMILY_ALLIANCE_ASSERTION_DEFINERS = {
  'app.family_alliance_assertion_completion': {
    signature: '', result_type: 'trigger', volatility: 'v', appExecute: false,
  },
  'app.family_alliance_assertion_has_completion': {
    signature: 'uuid, uuid, uuid, uuid, text', result_type: 'boolean', volatility: 's', appExecute: true,
  },
  'app.read_family_alliance_assertion_body': {
    signature: 'uuid, uuid, uuid, uuid, uuid, text', result_type: 'text', volatility: 's', appExecute: true,
  },
  'app.write_family_alliance_assertion': {
    signature: 'uuid, uuid, uuid, uuid, text, uuid, provenance_source, uuid, assertion_kind, uuid, evidence_time_state, timestamp with time zone, timestamp with time zone, timestamp with time zone, evidence_confirmation_status, uuid, text',
    result_type: 'TABLE(id uuid, recorded_at timestamp with time zone)', volatility: 'v', appExecute: true,
  },
} satisfies Record<string, Pick<SecurityDefinerRow, 'signature' | 'result_type' | 'volatility'> & { appExecute: boolean }>;

const currentConfirmedReturnMigration = '088_phase4_caregiver_current_confirmed_return.sql';
const currentConfirmedReturnReader = 'app.read_caregiver_current_confirmed_return';
const reviewWaitMigration = '093_phase4_caregiver_review_wait.sql';
const REVIEW_WAIT_DEFINERS: typeof REVIEW_COMPLETION_DEFINERS = {
  'app.assert_caregiver_review_wait_settled': { signature: '', result_type: 'trigger', appExecute: false, volatility: 'v' },
  'app.commit_caregiver_review_wait': { signature: 'text, text, bytea, text, bytea', result_type: 'jsonb', appExecute: true, volatility: 'v' },
  'app.finish_caregiver_review_wait_resume': { signature: 'text, text, bytea, text, bytea', result_type: 'void', appExecute: true, volatility: 'v' },
  'app.guard_caregiver_review_wait_case_edge': { signature: '', result_type: 'trigger', appExecute: false, volatility: 'v' },
  'app.read_caregiver_review_wait': { signature: 'text, text, bytea', result_type: 'jsonb', appExecute: true, volatility: 'v' },
  'app.verify_caregiver_review_wait_intent': { signature: 'text, text, text, bytea', result_type: 'jsonb', appExecute: false, volatility: 'v' },
};
const reviewedGoalMigration = '105_phase4_reassess_reviewed_goal.sql';
const reviewReservationMigration = '091_phase4_caregiver_confirmed_return_pending_review.sql';
const reviewReservationReader = 'app.read_caregiver_case_review_reservation';
const modelPurposeMigrations = ['107_a2001_model_purpose_enum.sql', '110_a2001_model_purpose.sql', '112_a2001_decision_binding.sql'];
const observationMigration = '106_phase4_review_protection_observation.sql';
const maintenanceEntryMigration = '101_case_maintenance_entry.sql';
const followupDispatchMigration = '100_caregiver_followup_dispatch.sql';
const ownMessageScopeMigration = '099_data_rights_own_message_scope.sql';
const feedbackMigration = '098_a4011_own_execution_feedback.sql';
const exportMigration = '096_data_rights_own_confirmed_return_export.sql';
const exportDefiners: Record<string, Pick<SecurityDefinerRow, 'signature' | 'result_type' | 'volatility'>> = {
  'app.locate_own_return_export': { signature: 'uuid', result_type: 'uuid', volatility: 'v' },
  'app.own_return_export_file': { signature: 'uuid, integer, jsonb, uuid, bytea, text, integer',
    result_type: 'TABLE(status integer, receipt jsonb, payload bytea, original_expiry text)', volatility: 'v' },
  'app.require_own_return_export_settlement': { signature: '', result_type: 'trigger', volatility: 'v' },
  'app.sweep_own_return_exports': { signature: '', result_type: 'integer', volatility: 'v' },
};
// 116 is an additive, exact history receipt contract, not a wildcard
// exemption for later SECURITY DEFINER routines.
const returnHistoryDefiners: Record<string, Pick<SecurityDefinerRow, 'signature' | 'result_type' | 'volatility'> & { appExecute: boolean }> = {
  'app.bind_own_return_receipt_subject': {
    signature: '', result_type: 'trigger', volatility: 'v', appExecute: false,
  },
  'app.read_own_return_receipts': {
    signature: 'uuid, uuid, timestamp with time zone, uuid, integer',
    result_type: 'TABLE(id uuid, submitted_at text)', volatility: 'v', appExecute: true,
  },
};
const familyMemoryCleanupMigration = '095_family_memory_a1001_cleanup.sql';
const cleanupDefiners: Record<string, Pick<SecurityDefinerRow, 'signature' | 'result_type' | 'volatility'>> = {
  'app.family_memory_cleanup_allowed': { signature: 'uuid, text, jsonb', result_type: 'boolean', volatility: 'v' },
  'app.cleanup_family_memory_a1001': { signature: 'uuid, integer', result_type: 'void', volatility: 'v' },
  'app.guard_family_memory_cleanup_transition': { signature: '', result_type: 'trigger', volatility: 'v' },
  'app.check_family_memory_cleanup_settlement': { signature: '', result_type: 'trigger', volatility: 'v' },
};
const familyMemoryAttemptMigration = '104_family_memory_a1001_attempt.sql';
const attemptDefiners: Record<string, Pick<SecurityDefinerRow, 'signature' | 'result_type' | 'volatility'>> = {
  'app.family_memory_attempt_allowed': { signature: 'uuid, text, jsonb', result_type: 'boolean', volatility: 'v' },
  'app.reserve_family_memory_attempt': { signature: '', result_type: 'uuid', volatility: 'v' },
  'app.verify_family_memory_attempt': { signature: 'uuid, integer', result_type: 'void', volatility: 'v' },
  'app.guard_family_memory_attempt': { signature: '', result_type: 'trigger', volatility: 'v' },
};
const familyMemoryQueueMigration = '090_family_memory_a1001_queue.sql';
const familyMemoryQueueDefiners: Record<string, Pick<SecurityDefinerRow, 'signature' | 'result_type' | 'volatility'>> = {
  'app.family_memory_a1001_scope_ok': {
    signature: 'uuid, uuid, uuid, uuid', result_type: 'boolean', volatility: 's',
  },
  'app.prepare_family_memory_a1001_job': {
    signature: 'uuid, uuid, uuid, uuid, uuid, text, integer, jsonb',
    result_type: 'TABLE(assertion_id uuid, kind text, job_key text)', volatility: 'v',
  },
  'app.family_memory_a1001_job_ok': {
    signature: 'jsonb, text', result_type: 'boolean', volatility: 'v',
  },
  'app.family_memory_a1001_job_equivalent': {
    signature: 'jsonb, text', result_type: 'boolean', volatility: 'v',
  },
  'app.check_family_memory_a1001_release': {
    signature: '', result_type: 'trigger', volatility: 'v',
  },
};

function finding15SearchPath(row: SecurityDefinerRow): string | undefined {
  const entry = (row.proconfig ?? []).find((value) => value.startsWith('search_path='));
  return entry?.slice('search_path='.length).replace(/\s+/g, ' ').trim();
}

async function assertFinding15SecurityDefinerPosture(
  client: Client,
  migratorRole: string,
  unauthorizedRole: string
): Promise<void> {
  const { rows } = await client.query<SecurityDefinerRow>(`
    SELECT n.nspname AS schema_name,
           p.proname,
           oidvectortypes(p.proargtypes) AS signature,
           pg_get_function_result(p.oid) AS result_type,
           p.provolatile AS volatility,
           owner_role.rolname AS owner_name,
           p.proconfig,
           EXISTS (
             SELECT 1
               FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
              WHERE acl.grantee = 0
                AND acl.privilege_type = 'EXECUTE'
           ) AS public_execute,
           has_function_privilege('xiaoshuyin_app', p.oid, 'EXECUTE') AS app_execute,
           has_function_privilege($1::name, p.oid, 'EXECUTE') AS unauthorized_execute
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      JOIN pg_roles owner_role ON owner_role.oid = p.proowner
     WHERE p.prosecdef = true
       AND n.nspname IN ('app', 'public')
     ORDER BY n.nspname, p.proname
  `, [unauthorizedRole]);

  const phase4Applied = await phase4DraftStorageApplied(client);
  const gatewayApplied = await phase4DraftGatewayApplied(client);
  const { rows: [{ applied: trustedCommitApplied }] } = await client.query<{ applied: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied',
    ['057_phase4_caregiver_draft_trusted_commit.sql'],
  );
  const expectedDefiners = { ...FINDING15_EXPECTED_DEFINERS };
  if (phase4Applied) {
    expectedDefiners['app.caregiver_draft_reader'] = {
      searchPath: 'pg_catalog, public, pg_temp',
      appExecute: true,
    };
  }
  if (gatewayApplied) {
    expectedDefiners['app.write_caregiver_draft'] = {
      searchPath: 'pg_catalog, public, pg_temp',
      appExecute: !trustedCommitApplied,
    };
  }
  if (trustedCommitApplied) {
    expectedDefiners['app.commit_caregiver_draft'] = {
      searchPath: 'pg_catalog, pg_temp',
      appExecute: true,
    };
  }

  if (await phase4PlanActivationApplied(client)) {
    Object.assign(expectedDefiners, {
      'app.commit_caregiver_plan_validation': { searchPath: 'pg_catalog, pg_temp', appExecute: true },
      'app.read_caregiver_plan_validation': { searchPath: 'pg_catalog, pg_temp', appExecute: true },
      'app.require_caregiver_activation_job': { searchPath: 'pg_catalog, pg_temp', appExecute: false },
    });
  }
  if (await phase4CheckinApplied(client)) {
    // T007 contract §3: exact verifier/readers, no runtime helper permission.
    Object.assign(expectedDefiners, {
      'app.commit_caregiver_checkin': { searchPath: 'pg_catalog, pg_temp', appExecute: true },
      'app.read_caregiver_execution': { searchPath: 'pg_catalog, pg_temp', appExecute: true },
      'app.read_caregiver_followups': { searchPath: 'pg_catalog, pg_temp', appExecute: true },
      'app.suppress_caregiver_execution_for_safety': { searchPath: 'pg_catalog, pg_temp', appExecute: false },
      'app.consume_caregiver_safety_hold': { searchPath: 'pg_catalog, pg_temp', appExecute: false },
      'app.guard_caregiver_followup_safety': { searchPath: 'pg_catalog, pg_temp', appExecute: false },
    });
  }

  const { rows: [responsibilityMigration] } = await client.query(
    "SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = '059_goal_self_responsibility.sql') AS applied"
  );
  if (responsibilityMigration.applied) {
    const { rows: privateTables } = await client.query(`
      SELECT c.relname, r.rolname AS owner_name,
             EXISTS (
               SELECT 1
                 FROM aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) acl
                WHERE acl.grantee = 0
             ) AS public_access,
             has_table_privilege('xiaoshuyin_app', c.oid,
               'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN') AS app_access
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_roles r ON r.oid = c.relowner
       WHERE n.nspname = 'app'
         AND c.relname IN ('goal_responsibility_access', 'goal_responsibility_commit_keys')
       ORDER BY c.relname
    `);
    expect(privateTables).toEqual([
      { relname: 'goal_responsibility_access', owner_name: migratorRole, public_access: false, app_access: false },
      { relname: 'goal_responsibility_commit_keys', owner_name: migratorRole, public_access: false, app_access: false },
    ]);
    Object.assign(expectedDefiners, {
      'app.commit_goal_responsibility': { searchPath: 'pg_catalog, pg_temp', appExecute: true },
      'app.goal_self_responsibility_valid': { searchPath: 'pg_catalog, pg_temp', appExecute: false },
      'app.guard_goal_responsibility_confirmation': { searchPath: 'pg_catalog, pg_temp', appExecute: false },
      'app.guard_goal_self_responsibility_insert': { searchPath: 'pg_catalog, pg_temp', appExecute: false },
      'app.invalidate_withdrawn_goal_responsibilities': { searchPath: 'pg_catalog, pg_temp', appExecute: false },
      'app.lock_goal_responsibility_family': { searchPath: 'pg_catalog, pg_temp', appExecute: true },
      'app.validate_goal_self_responsibility_delta': { searchPath: 'pg_catalog, pg_temp', appExecute: false },
    });
  }

  const { rows: [{ applied: aiTaskLifecycleApplied }] } = await client.query<{ applied: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied',
    [aiTaskLifecycleMigration],
  );
  if (aiTaskLifecycleApplied) {
    expectedDefiners['app.transition_ai_task_run'] = { searchPath: 'pg_catalog, pg_temp', appExecute: true };
  }

  const { rows: [{ applied: publicationUseApplied }] } = await client.query<{ applied: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied',
    ['072_professional_publication_use_guard.sql'],
  );
  if (publicationUseApplied) {
    Object.assign(expectedDefiners, {
      'app.lock_professional_publication_use': { searchPath: 'pg_catalog, pg_temp', appExecute: true },
      'app.validate_professional_publication_use': { searchPath: 'pg_catalog, pg_temp', appExecute: true },
    });
  }

  const { rows: [{ applied: executionEvidenceApplied }] } = await client.query<{ applied: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied',
    ['074_ai_task_runtime_execution_evidence.sql'],
  );
  if (executionEvidenceApplied) {
    Object.assign(expectedDefiners, {
      'app.check_ai_task_execution': { searchPath: 'pg_catalog, pg_temp', appExecute: true },
      'app.transition_ai_task_run_evidence': { searchPath: 'pg_catalog, pg_temp', appExecute: true },
    });
  }

  const { rows: [{ applied: protectedWriteLocksApplied }] } = await client.query<{ applied: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied',
    ['075_phase4_caregiver_protected_write_locks.sql'],
  );
  if (protectedWriteLocksApplied) {
    expectedDefiners['app.lock_caregiver_protected_write_key'] = {
      searchPath: 'pg_catalog, public, pg_temp',
      appExecute: true,
    };
  }

  const { rows: [{ applied: goalCurrentReadApplied }] } = await client.query<{ applied: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied',
    ['077_goal_current_read_proof.sql'],
  );
  if (goalCurrentReadApplied) {
    Object.assign(expectedDefiners, {
      'app.goal_self_responsibility_valid_at': { searchPath: 'pg_catalog, pg_temp', appExecute: false },
      'app.validate_goal_self_responsibility_delta_at': { searchPath: 'pg_catalog, pg_temp', appExecute: false },
      'app.verify_goal_current_read_protected_proof': { searchPath: 'pg_catalog, pg_temp', appExecute: true },
    });
  }

  const { rows: [{ applied: referralsApplied }] } = await client.query<{ applied: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied',
    [referralMigration],
  );
  if (referralsApplied) {
    expectedDefiners['app.lock_staff_referral_case'] = {
      searchPath: 'pg_catalog, pg_temp',
      appExecute: true,
    };
    expectedDefiners['app.referral_resource_current'] = {
      searchPath: 'pg_catalog, pg_temp',
      appExecute: false,
    };
    expectedDefiners['app.referral_resource_projection_matches'] = {
      searchPath: 'pg_catalog, pg_temp',
      appExecute: false,
    };
    expectedDefiners['app.referral_resource_successor_at'] = {
      searchPath: 'pg_catalog, pg_temp',
      appExecute: false,
    };
    expectedDefiners['app.referral_original_decline_receipt'] = {
      searchPath: 'pg_catalog, pg_temp',
      appExecute: true,
    };
    expectedDefiners['app.write_referral_command'] = {
      searchPath: 'pg_catalog, pg_temp',
      appExecute: true,
    };
    expectedDefiners['app.referral_current_handoff_reference'] = {
      searchPath: 'pg_catalog, pg_temp',
      appExecute: true,
    };
    expectedDefiners['app.referral_subject_processing_allowed'] = {
      searchPath: 'pg_catalog, pg_temp',
      appExecute: true,
    };
  }

  const { rows: [{ applied: familyMemoryApplied }] } = await client.query<{ applied: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied',
    ['078_family_memory_foundation.sql'],
  );
  if (familyMemoryApplied) {
    Object.assign(expectedDefiners, {
      'app.admit_derived_memory': { searchPath: 'pg_catalog, pg_temp', appExecute: true },
      'app.lock_derived_memory': { searchPath: 'pg_catalog, pg_temp', appExecute: true },
      'app.purge_derived_memory': { searchPath: 'pg_catalog, pg_temp', appExecute: true },
      'app.read_derived_memory_links': { searchPath: 'pg_catalog, pg_temp', appExecute: true },
      'app.read_latest_derived_memory': { searchPath: 'pg_catalog, pg_temp', appExecute: true },
    });
  }

  const { rows: [{ applied: primarySwitchFollowupsApplied }] } = await client.query<{ applied: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied',
    ['081_phase4_primary_switch_followups.sql'],
  );
  if (primarySwitchFollowupsApplied) {
    expectedDefiners['app.consume_primary_switch_followups'] = { searchPath: 'pg_catalog, pg_temp', appExecute: false };
  }

  const { rows: [{ applied: caregiverClosureApplied }] } = await client.query<{ applied: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied',
    ['083_case_caregiver_closure.sql'],
  );
  if (caregiverClosureApplied) {
    Object.assign(expectedDefiners, {
      'app.assert_caregiver_closure_settled': { searchPath: 'pg_catalog, pg_temp', appExecute: false },
      'app.commit_caregiver_case_closure': { searchPath: 'pg_catalog, pg_temp', appExecute: true },
      'app.guard_caregiver_closure_case_edge': { searchPath: 'pg_catalog, pg_temp', appExecute: false },
      'app.guard_caregiver_closure_event': { searchPath: 'pg_catalog, pg_temp', appExecute: false },
      'app.guard_caregiver_closure_slot': { searchPath: 'pg_catalog, pg_temp', appExecute: false },
      'app.verify_caregiver_closure_envelope': { searchPath: 'pg_catalog, pg_temp', appExecute: false },
    });
  }

  const { rows: [{ applied: caseRecurrenceApplied }] } = await client.query<{ applied: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied',
    ['085_case_recurrence.sql'],
  );
  if (caseRecurrenceApplied) {
    Object.assign(expectedDefiners, {
      'app.assert_case_recurrence_settled': { searchPath: 'pg_catalog, pg_temp', appExecute: false },
      'app.guard_case_recurrence_slot': { searchPath: 'pg_catalog, pg_temp', appExecute: false },
      'app.authorize_case_recurrence': { searchPath: 'pg_catalog, pg_temp', appExecute: true },
      'app.verify_case_recurrence_envelope': { searchPath: 'pg_catalog, pg_temp', appExecute: false },
    });
  }

  await expectPhase4ReviewInventory(client);
  if (await phase4ReviewApplied(client)) {
    for (const [name, { appExecute }] of Object.entries(REVIEW_DEFINERS)) {
      expectedDefiners[name] = { searchPath: 'pg_catalog, pg_temp', appExecute };
    }
  }
  if (await phase4ReviewCompletionApplied(client)) {
    for (const [name, { appExecute }] of Object.entries(REVIEW_COMPLETION_DEFINERS)) {
      expectedDefiners[name] = { searchPath: 'pg_catalog, pg_temp', appExecute };
    }
  }

  if (await phase4VoluntaryPlanApplied(client)) {
    for (const [name, { appExecute }] of Object.entries(VOLUNTARY_PLAN_DEFINERS)) {
      expectedDefiners[name] = { searchPath: 'pg_catalog, pg_temp', appExecute };
    }
  }

  const { rows: [{ applied: currentConfirmedReturnApplied }] } = await client.query<{ applied: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied',
    [currentConfirmedReturnMigration],
  );
  if (currentConfirmedReturnApplied) {
    expectedDefiners[currentConfirmedReturnReader] = { searchPath: 'pg_catalog, pg_temp', appExecute: true };
  }

  const { rows: [{ applied: familyMemoryQueueApplied }] } = await client.query<{ applied: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied',
    [familyMemoryQueueMigration],
  );
  if (familyMemoryQueueApplied) {
    for (const name of Object.keys(familyMemoryQueueDefiners)) {
      expectedDefiners[name] = { searchPath: 'pg_catalog, pg_temp', appExecute: false };
    }
  }

  if (await expectDataRequestMigrationInventory(client)) {
    expectedDefiners['app.require_data_request_intake_at_commit'] = {
      searchPath: 'pg_catalog, pg_temp', appExecute: false,
    };
  }

  if (await dataRequestScopeReviewApplied(client)) {
    for (const name of ['staff_data_rights_scope', 'list_staff_data_rights_requests', 'claim_staff_data_rights_request']) {
      expectedDefiners[`app.${name}`] = { searchPath: 'pg_catalog, pg_temp', appExecute: true };
    }
    expectedDefiners['app.require_staff_data_rights_claim_settlement'] = { searchPath: 'pg_catalog, pg_temp', appExecute: false };
  }

  const { rows: [{ applied: reviewReservationApplied }] } = await client.query<{ applied: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied',
    [reviewReservationMigration],
  );
  if (reviewReservationApplied) {
    expectedDefiners[reviewReservationReader] = { searchPath: 'pg_catalog, pg_temp', appExecute: true };
  }

  const { rows: [{ applied: reviewWaitApplied }] } = await client.query<{ applied: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied', [reviewWaitMigration],
  );
  if (reviewWaitApplied) {
    for (const [name, { appExecute }] of Object.entries(REVIEW_WAIT_DEFINERS)) {
      expectedDefiners[name] = { searchPath: 'pg_catalog, pg_temp', appExecute };
    }
  }

  const { rows: [{ applied: familyAllianceAssertionBodiesApplied }] } = await client.query<{ applied: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied',
    [familyAllianceAssertionBodiesMigration],
  );
  if (familyAllianceAssertionBodiesApplied) {
    for (const [name, { appExecute }] of Object.entries(FAMILY_ALLIANCE_ASSERTION_DEFINERS)) {
      expectedDefiners[name] = { searchPath: 'pg_catalog, pg_temp', appExecute };
    }
  }

  if ((await client.query('SELECT 1 FROM schema_migrations WHERE filename=$1', [exportMigration])).rowCount === 1) {
    for (const name of Object.keys(exportDefiners)) {
      expectedDefiners[name] = { searchPath: 'pg_catalog, pg_temp', appExecute: name !== 'app.require_own_return_export_settlement' };
    }
  }
  const cleanup = await client.query('SELECT 1 FROM schema_migrations WHERE filename=$1', [familyMemoryCleanupMigration]);
  if (cleanup.rowCount === 1) {
    for (const name of Object.keys(cleanupDefiners)) {
      expectedDefiners[name] = { searchPath: 'pg_catalog, pg_temp', appExecute: false };
    }
  }
  const attempt = await client.query('SELECT 1 FROM schema_migrations WHERE filename=$1', [familyMemoryAttemptMigration]);
  if (attempt.rowCount === 1) {
    for (const name of Object.keys(attemptDefiners)) {
      expectedDefiners[name] = { searchPath: 'pg_catalog, pg_temp', appExecute: false };
    }
  }

  if ((await client.query('SELECT 1 FROM schema_migrations WHERE filename=$1', [feedbackMigration])).rowCount === 1) {
    expectedDefiners['app.a4011_access_own_feedback'] = { searchPath: 'pg_catalog, pg_temp', appExecute: true };
    expectedDefiners['app.a4011_feedback_settlement'] = { searchPath: 'pg_catalog, pg_temp', appExecute: false };
  }
  if ((await client.query('SELECT 1 FROM schema_migrations WHERE filename=$1', [ownMessageScopeMigration])).rowCount === 1) {
    expectedDefiners['app.recheck_stopped_evidence'] = { searchPath: 'pg_catalog, pg_temp', appExecute: false };
    expectedDefiners['app.own_scope_progress'] = { searchPath: 'pg_catalog, pg_temp', appExecute: true };
    expectedDefiners['app.own_verified_submission'] = { searchPath: 'pg_catalog, pg_temp', appExecute: true };
    expectedDefiners['app.verify_staff_own_message_scope'] = { searchPath: 'pg_catalog, pg_temp', appExecute: false };
    expectedDefiners['app.require_verified_own_scope'] = { searchPath: 'pg_catalog, pg_temp', appExecute: false };
    expectedDefiners['app.lock_own_message_for_use'] = { searchPath: 'pg_catalog, pg_temp', appExecute: true };
  }
  if ((await client.query('SELECT 1 FROM schema_migrations WHERE filename=$1', [a2001AdmissionMigration])).rowCount === 1) {
    expectedDefiners['app.require_a2001_pointer'] = { searchPath: 'pg_catalog, pg_temp', appExecute: false };
    expectedDefiners['app.reconcile_a2001_jobs'] = { searchPath: 'pg_catalog, pg_temp', appExecute: false };
  }
  if ((await client.query('SELECT 1 FROM schema_migrations WHERE filename=$1', [maintenanceEntryMigration])).rowCount === 1) {
    expectedDefiners['app.enter_case_maintenance'] = { searchPath: 'pg_catalog, pg_temp', appExecute: true };
    expectedDefiners['app.read_case_maintenance'] = { searchPath: 'pg_catalog, pg_temp', appExecute: true };
    expectedDefiners['app.guard_maintenance_event'] = { searchPath: 'pg_catalog, pg_temp', appExecute: false };
    expectedDefiners['app.verify_maintenance_envelope'] = { searchPath: 'pg_catalog, pg_temp', appExecute: false };
    expectedDefiners['app.require_maintenance_settlement'] = { searchPath: 'pg_catalog, pg_temp', appExecute: false };
  }
  if ((await client.query('SELECT 1 FROM schema_migrations WHERE filename=$1', [observationMigration])).rowCount === 1) {
    expectedDefiners['app.review_protection_observations'] = { searchPath: 'pg_catalog, pg_temp', appExecute: true };
    for (const name of ['app.track_review_protection_insert', 'app.settle_review_protection_binding', 'app.check_maintenance_protection_bindings', 'app.guard_review_protection_record']) {
      expectedDefiners[name] = { searchPath: 'pg_catalog, pg_temp', appExecute: false };
    }
  }
  if (await modelBasisApplied(client)) {
    for (const name of ['app.append_a2001_decision', 'app.lock_a2001_choice']) {
      expectedDefiners[name] = { searchPath: 'pg_catalog, public, pg_temp', appExecute: false };
    }
  }
  if ((await client.query(
    "SELECT 1 FROM schema_migrations WHERE filename='108_reviewed_intervention_definition.sql'",
  )).rowCount === 1) {
    expectedDefiners['app.check_definition_creation'] = { searchPath: 'pg_catalog, pg_temp', appExecute: false };
    expectedDefiners['app.check_definition_publication'] = { searchPath: 'pg_catalog, pg_temp', appExecute: false };
    expectedDefiners['app.read_definition_creation'] = { searchPath: 'pg_catalog, pg_temp', appExecute: true };
  }
  const staffPendingScope = '111_data_rights_staff_own_pending_scope.sql';
  if ((await client.query('SELECT 1 FROM schema_migrations WHERE filename=$1', [staffPendingScope])).rowCount === 1) {
    expectedDefiners['app.list_staff_own_pending_scope'] = { searchPath: 'pg_catalog, pg_temp', appExecute: true };
  }
  if ((await client.query("SELECT 1 FROM schema_migrations WHERE filename='112_a2001_decision_binding.sql'")).rowCount === 1) {
    expectedDefiners['app.stop_a2001_predecessor'] = { searchPath: 'pg_catalog, pg_temp', appExecute: false };
  }
  if ((await client.query('SELECT 1 FROM schema_migrations WHERE filename=$1',[processingMigration])).rowCount === 1) {
    expectedDefiners['app.list_staff_own_verified_processing'] = { searchPath:'pg_catalog, pg_temp',appExecute:true };
    const { rows } = await client.query(`SELECT oidvectortypes(p.proargtypes) AS args,p.proowner::regrole::text AS owner,
      p.proretset AS returns_set,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='app' AND p.proname='list_staff_own_verified_processing'`);
    expect(rows).toEqual([{args:'uuid, integer, timestamp with time zone, uuid, uuid, timestamp with time zone, uuid',
      owner:migratorRole,returns_set:true,result:'record'}]);
  }
  if ((await client.query("SELECT 1 FROM schema_migrations WHERE filename='121_data_rights_verified_replay_binding.sql'")).rowCount===1) {
    const names=['bind_staff_own_replay_scope','prepare_staff_own_replay_scope','read_staff_own_replay_binding'];
    for(const name of names) expectedDefiners['app.'+name]={searchPath:'pg_catalog, pg_temp',appExecute:false};
    const sig='uuid, uuid, integer, timestamp with time zone, uuid, uuid, bytea, text';
    const {rows:signatures}=await client.query(`SELECT proname,oidvectortypes(proargtypes) AS args,
      prorettype::regtype::text AS result,proowner::regrole::text AS owner FROM pg_proc
      WHERE pronamespace='app'::regnamespace AND proname=ANY($1::text[]) ORDER BY proname`,[names]);
    expect(signatures).toEqual([
      {proname:names[0],args:sig+', jsonb, uuid, uuid, text',result:'void',owner:migratorRole},
      {proname:names[1],args:sig,result:'jsonb',owner:migratorRole},
      {proname:names[2],args:sig,result:'jsonb',owner:migratorRole},
    ]);
    const {rows:table}=await client.query(`SELECT c.relowner::regrole::text AS owner,
      c.relrowsecurity AS rls,c.relforcerowsecurity AS forced,
      EXISTS(SELECT FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) acl WHERE acl.grantee=0) AS public_access,
      has_table_privilege('xiaoshuyin_app',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN') AS app_access,
      has_any_column_privilege('xiaoshuyin_app',c.oid,'SELECT,INSERT,UPDATE,REFERENCES') AS app_columns,
      has_table_privilege($1::name,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN') AS unauthorized_access
      FROM pg_class c WHERE c.oid='app.own_message_replay_bindings'::regclass`,[unauthorizedRole]);
    expect(table).toEqual([{owner:migratorRole,rls:true,forced:true,public_access:false,app_access:false,app_columns:false,unauthorized_access:false}]);
    const {rows:helpers}=await client.query(`SELECT proname,prosecdef,has_function_privilege('xiaoshuyin_app',oid,'EXECUTE') AS app_execute,
      has_function_privilege($1::name,oid,'EXECUTE') AS unauthorized_execute FROM pg_proc
      WHERE pronamespace='app'::regnamespace AND proname IN ('own_replay_binding_context','own_replay_publication_window','own_replay_versions_committed') ORDER BY proname`,[unauthorizedRole]);
    expect(helpers).toEqual(['own_replay_binding_context','own_replay_publication_window','own_replay_versions_committed'].map(proname=>({
      proname,prosecdef:false,app_execute:false,unauthorized_execute:false,
    })));
  }
  if ((await client.query('SELECT 1 FROM schema_migrations WHERE filename=$1',[baselineIntentMigration])).rowCount === 1) {
    expectedDefiners['app.record_first_goal_baseline'] = { searchPath: 'pg_catalog, pg_temp', appExecute: true };
    expectedDefiners['app.first_goal_baseline_binding'] = { searchPath: 'pg_catalog, pg_temp', appExecute: true };
    const {rows} = await client.query(`SELECT proname, oidvectortypes(proargtypes) AS args, prorettype::regtype::text AS result,
      proowner::regrole::text AS owner FROM pg_proc WHERE pronamespace='app'::regnamespace
      AND proname IN ('record_first_goal_baseline','first_goal_baseline_binding') ORDER BY proname`);
    expect(rows).toEqual([
      {proname:'first_goal_baseline_binding',args:'uuid, uuid, integer, uuid',result:'record',owner:migratorRole},
      {proname:'record_first_goal_baseline',args:'uuid, integer, uuid, integer, text',result:'record',owner:migratorRole},
    ]);
  }
  if ((await client.query('SELECT 1 FROM schema_migrations WHERE filename=$1',[verifyReceiptMigration])).rowCount === 1) {
    expectedDefiners['app.read_staff_own_scope_verification'] = { searchPath: 'pg_catalog, pg_temp', appExecute: true };
    const sig = await client.query(`SELECT oidvectortypes(p.proargtypes) AS args,p.prorettype::regtype::text AS result,
      p.proowner::regrole::text AS owner FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='app' AND p.proname='read_staff_own_scope_verification'`);
    expect(sig.rows).toEqual([{args:'uuid, uuid, integer, timestamp with time zone, uuid, uuid, bytea, text',
      result:'jsonb',owner:migratorRole}]);
  }
  if ((await client.query('SELECT 1 FROM schema_migrations WHERE filename=$1', [sourceReadMigration])).rowCount === 1) {
    expectedDefiners['app.read_own_case_recurrence_source'] = { searchPath: 'pg_catalog, pg_temp', appExecute: true };
    const {rows: signatures} = await client.query(`
      SELECT oidvectortypes(p.proargtypes) AS args, p.prorettype::regtype::text AS result, p.proowner::regrole::text AS owner
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='app' AND p.proname='read_own_case_recurrence_source'`);
    expect(signatures).toEqual([{args:'text, text, bytea',result:'uuid',owner:migratorRole}]);
  }
  if ((await client.query('SELECT 1 FROM schema_migrations WHERE filename=$1', [returnHistoryMigration])).rowCount === 1) {
    for (const [name, { appExecute }] of Object.entries(returnHistoryDefiners)) {
      expectedDefiners[name] = { searchPath: 'pg_catalog, pg_temp', appExecute };
    }
    const { rows: roles } = await client.query(`
      SELECT rolname, rolsuper, rolbypassrls FROM pg_roles
       WHERE rolname IN ('xiaoshuyin_app', 'xiaoshuyin_migrator') ORDER BY rolname`);
    expect(roles).toEqual([
      { rolname: 'xiaoshuyin_app', rolsuper: false, rolbypassrls: false },
      { rolname: 'xiaoshuyin_migrator', rolsuper: false, rolbypassrls: false },
    ]);
    expect(migratorRole).toBe('xiaoshuyin_migrator');
    const { rows: privateTables } = await client.query(`
      SELECT c.relname, c.relowner::regrole::text AS owner_name,
        c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
        EXISTS (SELECT FROM aclexplode(coalesce(c.relacl, acldefault('r',c.relowner))) acl
          WHERE acl.grantee=0) AS public_access,
        has_table_privilege('xiaoshuyin_app',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN') AS app_access,
        has_any_column_privilege('xiaoshuyin_app',c.oid,'SELECT,INSERT,UPDATE,REFERENCES') AS app_columns,
        has_table_privilege($1::name,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN') AS unauthorized_access,
        has_any_column_privilege($1::name,c.oid,'SELECT,INSERT,UPDATE,REFERENCES') AS unauthorized_columns
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind='r'
        AND c.relname IN ('data_request_own_return_exports','own_return_receipt_subjects')
      ORDER BY c.relname`, [unauthorizedRole]);
    expect(privateTables).toEqual(['data_request_own_return_exports', 'own_return_receipt_subjects'].map(relname => ({
      relname, owner_name: migratorRole, rls: true, forced: true, public_access: false,
      app_access: false, app_columns: false, unauthorized_access: false, unauthorized_columns: false,
    })));
  }
  const goalClarificationApplied = (await client.query(
    'SELECT 1 FROM schema_migrations WHERE filename=$1',
    ['125_common_core_goal_explicit_clarification.sql'])).rowCount === 1;
  if (goalClarificationApplied) {
    expectedDefiners['app.guard_goal_explicit_clarification'] = {
      searchPath: 'pg_catalog, pg_temp', appExecute: false,
    };
  }
  const goalObservationApplied=(await client.query(
    'SELECT 1 FROM schema_migrations WHERE filename=$1',
    ['126_common_core_goal_observable_life_change.sql'])).rowCount===1;
  const observationDefiners:Record<string,{signature:string;result_type:string;appExecute:boolean}>={
    'app.goal_observation_dependency_scope':{signature:'uuid, uuid, integer, uuid',result_type:'boolean',appExecute:false},
    'app.goal_observation_scope':{signature:'uuid, uuid, integer, boolean',result_type:'goals',appExecute:false},
    'app.goal_capture_must_settle':{signature:'',result_type:'trigger',appExecute:false},
    'app.prepare_current_goal_observation':{signature:'uuid, integer, uuid, integer, uuid, integer, text, uuid, text',result_type:'uuid',appExecute:true},
    'app.bind_current_goal_observation':{signature:'uuid, uuid, timestamp with time zone',result_type:'void',appExecute:true},
    'app.current_goal_observation':{signature:'uuid, uuid, integer, text',result_type:'TABLE(source_id uuid, recorded_at timestamp with time zone, selection_token uuid, adopted_goal_version integer)',appExecute:true},
    'app.goal_v3_witness_valid':{signature:'goals, uuid',result_type:'boolean',appExecute:false},
    'app.goal_save_observation_must_settle':{signature:'',result_type:'trigger',appExecute:false},
    'app.goal_observation_selected_source':{signature:'goals, app.goal_observation_selections',result_type:'boolean',appExecute:false},
    'app.prepare_goal_observation_save':{signature:'uuid, integer, uuid, integer, uuid, integer, text, uuid, jsonb, uuid',result_type:'uuid',appExecute:true},
    'app.finish_goal_observation_save':{signature:'uuid, uuid, integer',result_type:'void',appExecute:true},
    'app.goal_observation_adopted':{signature:'goals',result_type:'TABLE(source_id uuid, selection_token uuid, adopted_goal_version integer)',appExecute:false},
  };
  if(goalObservationApplied){
    for(const [name,contract] of Object.entries(observationDefiners))
      expectedDefiners[name]={searchPath:'pg_catalog, pg_temp',appExecute:contract.appExecute};
    // The owner-only prospect tables intentionally keep internal access across
    // a context change until their deferred transaction-end guard settles.
    // Nobody outside the migrator-owned functions may read or modify them.
    const {rows:tables}=await client.query(`
      SELECT c.relname,c.relowner::regrole::text AS owner_name,c.relrowsecurity AS rls,c.relforcerowsecurity AS forced,
        EXISTS (SELECT FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a WHERE a.grantee=0) AS public_access,
        has_table_privilege('xiaoshuyin_app',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN') AS app_access,
        has_any_column_privilege('xiaoshuyin_app',c.oid,'SELECT,INSERT,UPDATE,REFERENCES') AS app_columns,
        has_table_privilege($1::name,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN') AS unauthorized_access,
        has_any_column_privilege($1::name,c.oid,'SELECT,INSERT,UPDATE,REFERENCES') AS unauthorized_columns
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='app' AND c.relkind='r'
        AND c.relname IN ('goal_observation_capture_intents','goal_observation_save_intents','goal_observation_selections','goal_observation_sources') ORDER BY c.relname`,[unauthorizedRole]);
    expect(tables).toEqual(['goal_observation_capture_intents','goal_observation_save_intents','goal_observation_selections','goal_observation_sources'].map(relname=>({
      relname,owner_name:migratorRole,rls:true,forced:false,public_access:false,app_access:false,app_columns:false,unauthorized_access:false,unauthorized_columns:false})));
    const {rows:settleTriggers}=await client.query(`SELECT tgname,tgdeferrable,tginitdeferred,tgenabled FROM pg_trigger WHERE tgname IN ('goal_capture_must_settle','goal_save_observation_must_settle') ORDER BY tgname`);
    expect(settleTriggers).toEqual(['goal_capture_must_settle','goal_save_observation_must_settle'].map(tgname=>({tgname,tgdeferrable:true,tginitdeferred:true,tgenabled:'O'})));
    const {rows:helpers}=await client.query(`SELECT proname,prosecdef,
      has_function_privilege('xiaoshuyin_app',p.oid,'EXECUTE') AS app_execute,
      has_function_privilege($1::name,p.oid,'EXECUTE') AS unauthorized_execute,
      EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl WHERE acl.grantee=0 AND acl.privilege_type='EXECUTE') AS public_execute
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='app' AND proname IN ('goal_clarification_valid_v2','goal_clarification_valid','goal_v3_keys','goal_v3_uint','goal_v3_span','goal_v3_value','goal_v3_reality_valid','goal_v3_quote','goal_v3_integer_word','goal_v3_actual_value') ORDER BY proname`,[unauthorizedRole]);
    expect(helpers).toEqual(['goal_clarification_valid','goal_clarification_valid_v2','goal_v3_actual_value','goal_v3_integer_word','goal_v3_keys','goal_v3_quote','goal_v3_reality_valid','goal_v3_span','goal_v3_uint','goal_v3_value'].map(proname=>({
      proname,prosecdef:false,app_execute:false,unauthorized_execute:false,public_execute:false})));
    // The value gate always receives original source + scalar span + measure;
    // no text-only alternate signature can bypass actual token boundaries.
    const valueInterpreter=await client.query(`SELECT oidvectortypes(p.proargtypes) AS signature,p.prorettype::regtype::text AS result_type,p.provolatile AS volatility
        FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='app' AND p.proname='goal_v3_actual_value'`);
    expect(valueInterpreter.rows).toEqual([{signature:'text, jsonb, jsonb',result_type:'jsonb',volatility:'i'}]);
  }
  // Assert presence iff the exact forward migration was applied, including
  // the real row guard and its independently frozen trigger boundary.
  const { rows: clarificationTriggers } = await client.query(`
    SELECT n.nspname AS function_schema, p.proname AS function_name,
      t.tgenabled AS enabled, t.tgtype::integer AS trigger_type,
      ARRAY(SELECT a.attname::text FROM unnest(t.tgattr::smallint[]) AS col(attnum)
        JOIN pg_attribute a ON a.attrelid=t.tgrelid AND a.attnum=col.attnum) AS update_columns
    FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE t.tgrelid=to_regclass('public.goals') AND NOT t.tgisinternal
      AND t.tgname='goals_guard_explicit_clarification'`);
  expect(clarificationTriggers).toEqual(goalClarificationApplied ? [{
    function_schema: 'app', function_name: 'guard_goal_explicit_clarification',
    enabled: 'O', trigger_type: 23, update_columns: ['clarification'],
  }] : []);
  const actualKeys = rows
    .map((row) => `${row.schema_name}.${row.proname}`)
    .sort();
  expect(actualKeys).toEqual(Object.keys(expectedDefiners).sort());

  for (const row of rows) {
    const key = `${row.schema_name}.${row.proname}`;
    const expected = expectedDefiners[key]!;
    if(goalObservationApplied&&observationDefiners[key]){const {signature,result_type}=observationDefiners[key]!;expect(row).toMatchObject({signature,result_type,volatility:'v'});}
    if (key === 'app.read_definition_creation') {
      expect(row).toMatchObject({ signature: 'uuid', result_type: 'jsonb', volatility: 'v' });
    }
    if (key === 'app.guard_goal_explicit_clarification') {
      expect(row).toMatchObject({ signature: '', result_type: 'trigger', volatility: 'v' });
    }
    if (key === 'app.check_definition_creation' || key === 'app.check_definition_publication') {
      expect(row).toMatchObject({ signature: '', result_type: 'trigger', volatility: 'v' });
    }
    if (key === 'app.lock_own_message_for_use') {
      expect(row).toMatchObject({ signature: 'uuid, uuid, uuid', result_type: 'boolean', volatility: 'v' });
    }
    const queueDefiner = familyMemoryQueueDefiners[key] ?? cleanupDefiners[key] ?? attemptDefiners[key] ?? exportDefiners[key];
    if (queueDefiner) expect(row).toMatchObject(queueDefiner);
    const returnHistoryDefiner = returnHistoryDefiners[key];
    if (returnHistoryDefiner) {
      const { signature, result_type, volatility } = returnHistoryDefiner;
      expect(row).toMatchObject({ signature, result_type, volatility });
    }
    const familyAlliance = FAMILY_ALLIANCE_ASSERTION_DEFINERS[key as keyof typeof FAMILY_ALLIANCE_ASSERTION_DEFINERS];
    if (familyAlliance) {
      const { signature, result_type, volatility } = familyAlliance;
      expect(row).toMatchObject({ signature, result_type, volatility });
    }
    const review = REVIEW_DEFINERS[key];
    if (review) {
      expect(row).toMatchObject({
        signature: review.signature,
        result_type: review.result_type,
        volatility: 'v',
      });
    }
    const completion = REVIEW_COMPLETION_DEFINERS[key] ?? VOLUNTARY_PLAN_DEFINERS[key] ?? REVIEW_WAIT_DEFINERS[key];
    if (completion) expect(row).toMatchObject({ signature: completion.signature, result_type: completion.result_type, volatility: completion.volatility });
    if (key === reviewReservationReader) {
      expect(row).toMatchObject({ signature: 'text, text, bytea', result_type: 'text', volatility: 'v' });
    }
    if (key === currentConfirmedReturnReader) {
      expect(row).toMatchObject({ signature: 'uuid', result_type: 'TABLE(candidate jsonb)', volatility: 'v' });
    }
    if (key === 'app.transition_ai_task_run') {
      expect(row).toMatchObject({
        signature: 'uuid, uuid, uuid, text, integer, uuid, integer, text, text, timestamp with time zone, integer, integer, numeric, text, text, integer, boolean, integer, integer',
        result_type: 'TABLE(state text, generation integer, token uuid, expires_at timestamp with time zone, attempts smallint)',
        volatility: 'v',
      });
    }
    if (key === 'app.commit_goal_responsibility') {
      expect(row).toMatchObject({
        signature: 'text, text, bytea',
        result_type: 'TABLE(assertion_id uuid, goal_id uuid, basis_goal_version integer, recorded_at timestamp with time zone)',
        volatility: 'v',
      });
    }
    if (key === 'app.lock_goal_responsibility_family') {
      expect(row).toMatchObject({ signature: 'uuid', result_type: 'void', volatility: 'v' });
    }
    if (key === 'app.lock_staff_referral_case') {
      expect(row).toMatchObject({ signature: 'uuid, uuid', result_type: 'boolean', volatility: 'v' });
    }
    if (key === 'app.caregiver_draft_reader') {
      expect(row).toMatchObject({ signature: 'uuid, uuid', result_type: 'boolean', volatility: 's' });
    }
    if (key === 'app.write_caregiver_draft') {
      expect(row).toMatchObject({ signature: 'jsonb', result_type: 'uuid', volatility: 'v' });
    }
    if (key === 'app.commit_caregiver_draft') {
      expect(row).toMatchObject({ signature: 'text, text, bytea', result_type: 'uuid', volatility: 'v' });
    }
    if (key === 'app.commit_caregiver_plan_validation') {
      expect(row).toMatchObject({
        signature: 'text, text, bytea',
        result_type: 'TABLE(schedule_id uuid, schedule_revision integer, due_at timestamp with time zone)',
        volatility: 'v',
      });
    }
    if (key === 'app.read_caregiver_plan_validation') {
      expect(row).toMatchObject({
        signature: 'uuid',
        result_type: 'TABLE(validation_id uuid, validation_result jsonb, validation_basis jsonb, parent_confirmation jsonb, followup jsonb)',
        volatility: 's',
      });
    }
    if (key === 'app.require_caregiver_activation_job') {
      expect(row).toMatchObject({ signature: '', result_type: 'trigger', volatility: 'v' });
    }
    if (key === 'app.verify_professional_knowledge_publication_binding') {
      expect(row).toMatchObject({
        signature: 'uuid, uuid, integer, text, text, uuid, uuid, text, uuid, text, jsonb, jsonb',
        result_type: 'TABLE(valid boolean, valid_until timestamp with time zone)',
        volatility: 'v',
      });
    }
    if (key === 'app.lock_caregiver_protected_write_key') {
      expect(row).toMatchObject({ signature: 'text, text, uuid, uuid, bytea', result_type: 'timestamp with time zone', volatility: 'v' });
    }
    if (key === 'app.lock_professional_publication_use') {
      expect(row).toMatchObject({ signature: 'jsonb', result_type: 'boolean', volatility: 'v' });
    }
    if (key === 'app.validate_professional_publication_use') {
      expect(row).toMatchObject({
        signature: 'jsonb',
        result_type: 'TABLE(valid boolean, valid_until timestamp with time zone)',
        volatility: 'v',
      });
    }
    if (key === 'app.referral_resource_current') {
      expect(row).toMatchObject({
        signature: 'uuid, integer',
        result_type: 'boolean',
        volatility: 'v',
      });
    }
    expect(row.owner_name, `${key} owner`).toBe(migratorRole);
    expect(finding15SearchPath(row), `${key} search_path`).toBe(expected.searchPath);
    expect(row.public_execute, `${key} PUBLIC EXECUTE`).toBe(false);
    expect(row.app_execute, `${key} xiaoshuyin_app EXECUTE`).toBe(expected.appExecute);
    expect(row.unauthorized_execute, `${key} unauthorized EXECUTE`).toBe(false);
  }

  const schemaAcl = await client.query<{
    nspname: string;
    public_create: boolean;
  }>(`
    SELECT n.nspname,
           EXISTS (
             SELECT 1
               FROM aclexplode(COALESCE(n.nspacl, acldefault('n', n.nspowner))) acl
              WHERE acl.grantee = 0
                AND acl.privilege_type = 'CREATE'
           ) AS public_create
      FROM pg_namespace n
     WHERE n.nspname IN ('app', 'public')
     ORDER BY n.nspname
  `);
  expect(schemaAcl.rows).toEqual([
    { nspname: 'app', public_create: false },
    { nspname: 'public', public_create: false },
  ]);

  const rolePrivileges = (await client.query<{
    app_public_create: boolean;
    app_app_create: boolean;
    app_temp: boolean;
    unauthorized_public_create: boolean;
    unauthorized_app_create: boolean;
    unauthorized_temp: boolean;
  }>(`
    SELECT has_schema_privilege('xiaoshuyin_app', 'public', 'CREATE') AS app_public_create,
           has_schema_privilege('xiaoshuyin_app', 'app', 'CREATE') AS app_app_create,
           has_database_privilege('xiaoshuyin_app', current_database(), 'TEMP') AS app_temp,
           has_schema_privilege($1::name, 'public', 'CREATE') AS unauthorized_public_create,
           has_schema_privilege($1::name, 'app', 'CREATE') AS unauthorized_app_create,
           has_database_privilege($1::name, current_database(), 'TEMP') AS unauthorized_temp
  `, [unauthorizedRole])).rows[0]!;
  expect(rolePrivileges.app_public_create).toBe(false);
  expect(rolePrivileges.app_app_create).toBe(false);
  expect(rolePrivileges.unauthorized_public_create).toBe(false);
  expect(rolePrivileges.unauthorized_app_create).toBe(false);

  // TEMP remains available to the runtime role, so pg_temp must be explicit
  // and last; safety must not depend on assuming temporary objects are absent.
  expect(rolePrivileges.app_temp).toBe(true);
  expect(rolePrivileges.unauthorized_temp).toBe(true);
}

describe('Migration Execution Atomicity (E1 Finding #16)', () => {
  let adminClient: Client;
  const createdDbs: string[] = [];
  const tempDirs: string[] = [];
  let finding15UnauthorizedRole = '';

  beforeAll(async () => {
    if (!TEST_ADMIN_URL || !BASE_MIGRATION_URL) {
      throw new Error('TEST_ADMIN_DATABASE_URL and MIGRATION_DATABASE_URL are required for migration atomicity tests');
    }
    adminClient = new Client({ connectionString: TEST_ADMIN_URL });
    await adminClient.connect();
    finding15UnauthorizedRole = `finding15_probe_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    await adminClient.query(
      `CREATE ROLE ${quoteIdent(finding15UnauthorizedRole)} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`
    );
  });

  afterAll(async () => {
    if (adminClient) {
      for (const db of createdDbs) {
        try {
          await adminClient.query(`DROP DATABASE IF EXISTS ${quoteIdent(db)} WITH (FORCE)`);
        } catch {
          // ignore cleanup errors
        }
      }
      if (finding15UnauthorizedRole) {
        try {
          await adminClient.query(`DROP ROLE IF EXISTS ${quoteIdent(finding15UnauthorizedRole)}`);
        } catch {
          // ignore cleanup errors
        }
      }
      await adminClient.end();
    }
    for (const dir of tempDirs) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  });

  async function createTempDatabase(prefix: string): Promise<{ dbName: string; dbUrl: string }> {
    const dbName = `${prefix}_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const migratorRole = getMigratorRole(BASE_MIGRATION_URL!);
    await adminClient.query(`CREATE DATABASE ${quoteIdent(dbName)} OWNER ${quoteIdent(migratorRole)}`);
    createdDbs.push(dbName);
    return { dbName, dbUrl: buildDbUrl(BASE_MIGRATION_URL!, dbName) };
  }

  function createTempMigrationDir(): string {
    const dir = mkdtempSync(join(ROOT, 'tests', '.tmp-atomicity-migrations-'));
    tempDirs.push(dir);
    return dir;
  }

  // ─── 1. Fresh Database Rebuild ───
  it('fresh database rebuild applies every checked-in migration with correct checksums, and replay is 0 new', async () => {
    const { dbName, dbUrl } = await createTempDatabase('xsy_atom_fresh');

    const firstRun = execFileSync('node', ['scripts/db-migrate.mjs'], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, MIGRATION_DATABASE_URL: dbUrl },
    });

    expect(firstRun).toContain(`Migration complete: ${repoMigrationFiles.length} new, 0 previously applied.`);

    const client = new Client({ connectionString: dbUrl });
    await client.connect();
    try {
      const { rows } = await client.query(`
        SELECT filename, content_checksum, checksum_origin
          FROM schema_migrations
         ORDER BY filename
      `);
      expect(rows).toEqual(repoMigrationFiles.map((filename) => ({
        filename,
        content_checksum: createHash('sha256').update(readFileSync(join(MIGRATIONS_DIR, filename))).digest('hex'),
        checksum_origin: 'APPLIED',
      })));

      const version = (await client.query<{ version: string }>('SELECT version() AS version')).rows[0]!.version;
      expect(version).toMatch(/^PostgreSQL 18\./);
      await assertFinding15SecurityDefinerPosture(client, getMigratorRole(dbUrl), finding15UnauthorizedRole);

      for (const [legacyName, expectedHash] of LEGACY_TRANSACTION_WRAPPED_MIGRATIONS.entries()) {
        const row = rows.find((r: any) => r.filename === legacyName);
        expect(row).toBeDefined();
        expect(row.content_checksum).toBe(expectedHash);
        expect(row.checksum_origin).toBe('APPLIED');
      }

      // Replay must be a complete no-op (0 new migrations)
      const secondRun = execFileSync('node', ['scripts/db-migrate.mjs'], {
        cwd: ROOT,
        encoding: 'utf8',
        env: { ...process.env, MIGRATION_DATABASE_URL: dbUrl },
      });
      expect(secondRun).toContain(`Migration complete: 0 new, ${repoMigrationFiles.length} previously applied.`);
    } finally {
      await client.end();
    }
  });

  it('upgrades the exact pre-073 migration history without changing earlier ledger rows', async () => {
    const { dbUrl } = await createTempDatabase('xsy_atom_review_073');
    const predecessor = createTempMigrationDir();
    const openOnly = createTempMigrationDir();
    // Preserve this historical Open-only upgrade contract. The dependent 076
    // transition is verified separately; it cannot precede its required 073.
    const openOnlyFiles = repoMigrationFiles.filter(filename =>
      filename !== reviewedGoalMigration &&
      filename !== phase4ReviewCompletionMigrationFile && filename !== phase4VoluntaryPlanMigrationFile &&
      filename !== currentConfirmedReturnMigration &&
      filename !== dataRequestMigration && filename !== familyMemoryQueueMigration && filename !== familyMemoryCleanupMigration && filename !== familyMemoryAttemptMigration && filename !== reviewReservationMigration &&
      filename !== dataRequestScopeReviewMigration && filename !== reviewWaitMigration && filename !== exportMigration &&
      filename !== returnHistoryMigration && filename !== sourceReadMigration && filename !== verifyReceiptMigration && filename !== processingMigration && filename !== baselineIntentMigration &&
      !modelPurposeMigrations.includes(filename) &&
      filename !== ownMessageScopeMigration && filename !== followupDispatchMigration && filename !== maintenanceEntryMigration && filename !== observationMigration &&
      filename !== '121_data_rights_verified_replay_binding.sql' && filename !== '126_common_core_goal_observable_life_change.sql' && filename !== a2001AdmissionMigration);
    for (const filename of openOnlyFiles) {
      copyFileSync(join(MIGRATIONS_DIR, filename), join(openOnly, filename));
    }
    for (const filename of openOnlyFiles.filter(filename => filename !== phase4ReviewMigrationFile)) {
      copyFileSync(join(MIGRATIONS_DIR, filename), join(predecessor, filename));
    }
    const migrate = (directory: string) => execFileSync('node', ['scripts/db-migrate.mjs'], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, MIGRATION_DATABASE_URL: dbUrl, MIGRATIONS_DIR: directory },
    });
    expect(migrate(predecessor)).toContain(
      `Migration complete: ${openOnlyFiles.length - 1} new, 0 previously applied.`,
    );

    const client = new Client({ connectionString: dbUrl });
    await client.connect();
    try {
      const ledger = async () => (await client.query('SELECT * FROM schema_migrations ORDER BY filename')).rows;
      const before = await ledger();
      expect(before.some(row => row.filename === '054_phase4_caregiver_checkin.sql')).toBe(true);
      await assertFinding15SecurityDefinerPosture(client, getMigratorRole(dbUrl), finding15UnauthorizedRole);

      expect(migrate(openOnly)).toContain(`APPLY ${phase4ReviewMigrationFile}`);
      const after = await ledger();
      expect(after.filter(row => row.filename !== phase4ReviewMigrationFile)).toEqual(before);
      expect(after.find(row => row.filename === phase4ReviewMigrationFile)).toMatchObject({
        content_checksum: sha256(readFileSync(join(MIGRATIONS_DIR, phase4ReviewMigrationFile), 'utf8')),
        checksum_origin: 'APPLIED',
      });
      await assertFinding15SecurityDefinerPosture(client, getMigratorRole(dbUrl), finding15UnauthorizedRole);
      expect(await phase4ReviewCompletionApplied(client)).toBe(false);
      expect((await client.query("SELECT to_regprocedure('app.complete_caregiver_case_review(text,text,bytea,text)') AS complete")).rows[0].complete).toBeNull();
      expect(migrate(openOnly)).toContain(
        `Migration complete: 0 new, ${openOnlyFiles.length} previously applied.`,
      );
      expect(await ledger()).toEqual(after);
    } finally {
      await client.end();
    }
  });

  it('applies only 076 to the exact pre-076 ledger, preserves the original source-event owners and replays as NOOP', async () => {
    const { dbUrl } = await createTempDatabase('xsy_atom_review_076');
    const predecessor = createTempMigrationDir();
    const completeOnly = createTempMigrationDir();
    const completeOnlyFiles = repoMigrationFiles.filter(filename =>
      filename !== reviewedGoalMigration &&
      filename !== phase4VoluntaryPlanMigrationFile && filename !== currentConfirmedReturnMigration &&
      filename !== dataRequestMigration && filename !== familyMemoryQueueMigration && filename !== familyMemoryCleanupMigration && filename !== familyMemoryAttemptMigration && filename !== reviewReservationMigration &&
      filename !== dataRequestScopeReviewMigration && filename !== reviewWaitMigration && filename !== exportMigration &&
      filename !== returnHistoryMigration && filename !== sourceReadMigration && filename !== verifyReceiptMigration && filename !== processingMigration && filename !== baselineIntentMigration &&
      !modelPurposeMigrations.includes(filename) &&
      filename !== ownMessageScopeMigration && filename !== followupDispatchMigration && filename !== maintenanceEntryMigration && filename !== observationMigration &&
      filename !== '121_data_rights_verified_replay_binding.sql' && filename !== '126_common_core_goal_observable_life_change.sql' && filename !== a2001AdmissionMigration);
    const beforeFiles = completeOnlyFiles.filter(filename => filename !== phase4ReviewCompletionMigrationFile);
    for (const filename of completeOnlyFiles) copyFileSync(join(MIGRATIONS_DIR, filename), join(completeOnly, filename));
    for (const filename of beforeFiles) copyFileSync(join(MIGRATIONS_DIR, filename), join(predecessor, filename));
    const migrate = (directory: string) => execFileSync('node', ['scripts/db-migrate.mjs'], {
      cwd: ROOT, encoding: 'utf8',
      env: { ...process.env, MIGRATION_DATABASE_URL: dbUrl, MIGRATIONS_DIR: directory },
    });
    expect(migrate(predecessor)).toContain(`Migration complete: ${beforeFiles.length} new, 0 previously applied.`);
    const client = new Client({ connectionString: dbUrl }); await client.connect();
    try {
      const ledger = async () => (await client.query('SELECT * FROM schema_migrations ORDER BY filename')).rows;
      const sourceOwners = async () => (await client.query(`SELECT p.oid::regprocedure::text AS signature,pg_get_functiondef(p.oid) AS body
        FROM pg_proc p WHERE p.oid IN ('app.propagate_downstream_dependency_review(uuid,uuid,jsonb)'::regprocedure,
          'app.caregiver_review_source_index(uuid,uuid,jsonb)'::regprocedure,'app.bind_review_subject()'::regprocedure)
        ORDER BY signature`)).rows;
      const before = await ledger(); const owners = await sourceOwners();
      expect(await phase4ReviewApplied(client)).toBe(true); expect(await phase4ReviewCompletionApplied(client)).toBe(false);
      expect((await client.query("SELECT to_regprocedure('app.complete_caregiver_case_review(text,text,bytea,text)') AS writer")).rows[0].writer).toBeNull();
      await assertFinding15SecurityDefinerPosture(client, getMigratorRole(dbUrl), finding15UnauthorizedRole);
      const output = migrate(completeOnly);
      expect(output).toContain(`APPLY ${phase4ReviewCompletionMigrationFile}`);
      expect(output).toContain(`Migration complete: 1 new, ${beforeFiles.length} previously applied.`);
      const after = await ledger();
      expect(after.filter(row => row.filename !== phase4ReviewCompletionMigrationFile)).toEqual(before);
      expect(after.find(row => row.filename === phase4ReviewCompletionMigrationFile)).toMatchObject({
        content_checksum: sha256(readFileSync(join(MIGRATIONS_DIR, phase4ReviewCompletionMigrationFile), 'utf8')), checksum_origin: 'APPLIED',
      });
      expect(await sourceOwners()).toEqual(owners);
      await assertFinding15SecurityDefinerPosture(client, getMigratorRole(dbUrl), finding15UnauthorizedRole);
      expect(migrate(completeOnly)).toContain(`Migration complete: 0 new, ${completeOnlyFiles.length} previously applied.`);
      expect(await ledger()).toEqual(after);
    } finally { await client.end(); }
  });

  // ─── 2. Existing Database Upgrade ───
  it('replaces only the installed Complete writer at 105 and restores it on ledger failure', async () => {
    const { dbUrl } = await createTempDatabase('xsy_atom_review_105');
    const directory = createTempMigrationDir();
    const predecessor = repoMigrationFiles.filter(filename => filename < reviewedGoalMigration);
    expect(predecessor).toContain(phase4ReviewCompletionMigrationFile);
    expect(predecessor).toContain(maintenanceEntryMigration);
    for (const filename of predecessor) copyFileSync(join(MIGRATIONS_DIR, filename), join(directory, filename));
    const migrate = () => execFileSync('node', ['scripts/db-migrate.mjs'], {
      cwd: ROOT, encoding: 'utf8', env: { ...process.env, MIGRATION_DATABASE_URL: dbUrl, MIGRATIONS_DIR: directory },
    });
    expect(migrate()).toContain(`Migration complete: ${predecessor.length} new, 0 previously applied.`);
    const client = new Client({ connectionString: dbUrl });
    await client.connect();
    try {
      const ledger = async () => (await client.query('SELECT * FROM schema_migrations ORDER BY filename')).rows;
      const writer = async () => (await client.query(`SELECT oid,proowner::regrole::text AS owner,proacl::text AS acl,
        proconfig,prosecdef,pg_get_functiondef(oid) AS definition FROM pg_proc
        WHERE oid='app.complete_caregiver_case_review(text,text,bytea,text)'::regprocedure`)).rows[0];
      const before = await ledger(); const original = await writer();
      expect(before.map(row => row.filename)).toEqual(predecessor);
      expect(original).toMatchObject({ owner: 'xiaoshuyin_migrator', prosecdef: true, proconfig: ['search_path=pg_catalog, pg_temp'] });
      await client.query(`CREATE FUNCTION public.test_abort_105_registration() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'TEST_REASSESS_105_LEDGER_FAILURE'; END; $$;
        CREATE TRIGGER test_abort_105_registration BEFORE INSERT ON schema_migrations
          FOR EACH ROW WHEN (NEW.filename = '${reviewedGoalMigration}')
          EXECUTE FUNCTION public.test_abort_105_registration()`);
      copyFileSync(join(MIGRATIONS_DIR, reviewedGoalMigration), join(directory, reviewedGoalMigration));
      expect(migrate).toThrow('TEST_REASSESS_105_LEDGER_FAILURE');
      expect(await ledger()).toEqual(before);
      expect(await writer()).toEqual(original);
      await client.query('DROP TRIGGER test_abort_105_registration ON schema_migrations; DROP FUNCTION public.test_abort_105_registration()');
      expect(migrate()).toContain(`Migration complete: 1 new, ${predecessor.length} previously applied.`);
      const after = await ledger(); const replacement = await writer();
      expect(after.slice(0, -1)).toEqual(before);
      expect(after.at(-1)).toMatchObject({ filename: reviewedGoalMigration, checksum_origin: 'APPLIED',
        content_checksum: sha256(readFileSync(join(MIGRATIONS_DIR, reviewedGoalMigration), 'utf8')) });
      expect(replacement.definition).not.toEqual(original.definition);
      expect(replacement).toEqual({ ...original, definition: replacement.definition });
      expect(migrate()).toContain(`Migration complete: 0 new, ${after.length} previously applied.`);
      expect(await ledger()).toEqual(after);
      expect(await writer()).toEqual(replacement);
    } finally { await client.end(); }
  });

  it('existing database upgrade preserves 001-003 applied timestamps and transitions legacy rows to LEGACY_BASELINE', async () => {
    const { dbName, dbUrl } = await createTempDatabase('xsy_atom_upg');

    const client = new Client({ connectionString: dbUrl });
    await client.connect();

    try {
      await client.query(`
        CREATE TABLE schema_migrations (
          filename text PRIMARY KEY,
          applied_at timestamptz NOT NULL DEFAULT now()
        )
      `);

      const baselineFiles = ['001_initial_schema.sql', '002_case_core.sql', '003_case_idempotency_key_bytes.sql'];
      for (const file of baselineFiles) {
        const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file]);
        await client.query('COMMIT');
      }

      // Finding #15 upgrade fixture: reproduce legacy schema CREATE grants.
      // Migration 036 must remove both PUBLIC and direct runtime-role CREATE.
      await client.query(`
        GRANT CREATE ON SCHEMA public TO PUBLIC;
        GRANT CREATE ON SCHEMA app TO PUBLIC;
        GRANT CREATE ON SCHEMA public, app TO xiaoshuyin_app;
      `);
      const preFinding15Privileges = (await client.query<{
        app_public_create: boolean;
        app_app_create: boolean;
      }>(`
        SELECT has_schema_privilege('xiaoshuyin_app', 'public', 'CREATE') AS app_public_create,
               has_schema_privilege('xiaoshuyin_app', 'app', 'CREATE') AS app_app_create
      `)).rows[0]!;
      expect(preFinding15Privileges.app_public_create).toBe(true);
      expect(preFinding15Privileges.app_app_create).toBe(true);

      const preRows = (await client.query('SELECT filename, applied_at FROM schema_migrations ORDER BY filename')).rows;
      await client.end();

      const upgradeRun = execFileSync('node', ['scripts/db-migrate.mjs'], {
        cwd: ROOT,
        encoding: 'utf8',
        env: { ...process.env, MIGRATION_DATABASE_URL: dbUrl },
      });

      expect(upgradeRun).toContain('SKIP 001_initial_schema.sql');
      expect(upgradeRun).toContain('SKIP 002_case_core.sql');
      expect(upgradeRun).toContain('SKIP 003_case_idempotency_key_bytes.sql');
      expect(upgradeRun).toContain(
        `Migration complete: ${repoMigrationFiles.length - baselineFiles.length} new, ${baselineFiles.length} previously applied.`
      );

      const clientAfter = new Client({ connectionString: dbUrl });
      await clientAfter.connect();
      try {
        const postRows = (await clientAfter.query(`
          SELECT filename, applied_at, content_checksum, checksum_origin
            FROM schema_migrations
           ORDER BY filename
        `)).rows;

        expect(postRows.map(({ filename }) => filename)).toEqual(repoMigrationFiles);
        await assertFinding15SecurityDefinerPosture(clientAfter, getMigratorRole(dbUrl), finding15UnauthorizedRole);

        for (const pre of preRows) {
          const post = postRows.find((r: any) => r.filename === pre.filename);
          expect(post).toBeDefined();
          expect(post.applied_at.getTime()).toBe(pre.applied_at.getTime());
          expect(post.checksum_origin).toBe('LEGACY_BASELINE');
          expect(post.content_checksum).toMatch(/^[0-9a-f]{64}$/);
        }
      } finally {
        await clientAfter.end();
      }
    } finally {
      // client ended
    }
  });

  // ─── 3. Migration SQL Failure Rollback Through REAL Production Runner (HIGH-001) ───
  it('migration SQL failure through real production runner rolls back DDL and records no metadata', async () => {
    const { dbName, dbUrl } = await createTempDatabase('xsy_atom_fail_runner_sql');

    // Create an isolated temporary migration directory
    const tempDir = createTempMigrationDir();

    // Migration 001: creates a table, then fails deterministically on invalid SQL
    writeFileSync(
      join(tempDir, '001_succeeds_then_fails.sql'),
      `
        CREATE TABLE real_runner_sql_canary (id int PRIMARY KEY);
        -- Intentional error in middle of migration
        SELECT * FROM non_existent_table_for_real_runner_fail;
      `
    );

    // Migration 002: should NEVER be executed
    writeFileSync(
      join(tempDir, '002_should_never_execute.sql'),
      `CREATE TABLE real_runner_later_table (id int PRIMARY KEY);`
    );

    let runnerFailed = false;
    let runnerOutput = '';

    try {
      execFileSync('node', ['scripts/db-migrate.mjs'], {
        cwd: ROOT,
        encoding: 'utf8',
        env: {
          ...process.env,
          MIGRATIONS_DIR: tempDir,
          MIGRATION_DATABASE_URL: dbUrl,
        },
      });
    } catch (err: any) {
      runnerFailed = true;
      runnerOutput = `${err.stdout ?? ''}\n${err.stderr ?? ''}`;
    }

    expect(runnerFailed).toBe(true);
    expect(runnerOutput).toContain('FAIL 001_succeeds_then_fails.sql');

    // Connect to database and verify atomicity
    const client = new Client({ connectionString: dbUrl });
    await client.connect();

    try {
      // 1. Canary table must NOT exist in the database (rolled back)
      const { rows: tableRows } = await client.query(`
        SELECT tablename FROM pg_tables
         WHERE schemaname = 'public' AND tablename = 'real_runner_sql_canary'
      `);
      expect(tableRows.length).toBe(0);

      // 2. Later migration table must NOT exist
      const { rows: laterRows } = await client.query(`
        SELECT tablename FROM pg_tables
         WHERE schemaname = 'public' AND tablename = 'real_runner_later_table'
      `);
      expect(laterRows.length).toBe(0);

      // 3. schema_migrations must contain NO row for the failing migration
      const { rows: metaRows } = await client.query(`
        SELECT filename FROM schema_migrations WHERE filename = '001_succeeds_then_fails.sql'
      `);
      expect(metaRows.length).toBe(0);
    } finally {
      await client.end();
    }
  });

  // ─── 4. Deterministic Metadata Failure Rollback Through REAL Production Runner (HIGH-001) ───
  it('deterministic metadata registration failure through real production runner rolls back DDL completely', async () => {
    const { dbName, dbUrl } = await createTempDatabase('xsy_atom_fail_runner_meta');

    // Create an isolated temporary migration directory
    const tempDir = createTempMigrationDir();

    // Migration 001: Valid DDL that creates a table and a custom type
    const targetFile = '001_valid_ddl_failing_meta.sql';
    writeFileSync(
      join(tempDir, targetFile),
      `
        CREATE TABLE real_runner_meta_canary (id serial PRIMARY KEY, note text);
        CREATE TYPE real_runner_meta_enum AS ENUM ('ALPHA', 'BETA');
      `
    );

    // Pre-initialize schema_migrations table and attach a deterministic trigger
    const client = new Client({ connectionString: dbUrl });
    await client.connect();
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          filename text PRIMARY KEY,
          applied_at timestamptz NOT NULL DEFAULT now(),
          content_checksum text,
          checksum_origin text,
          checksum_bound_at timestamptz
        );

        CREATE OR REPLACE FUNCTION trg_fail_real_runner_meta()
        RETURNS trigger AS $$
        BEGIN
          IF NEW.filename = '${targetFile}' THEN
            RAISE EXCEPTION 'MOCK_DETERMINISTIC_METADATA_INSERT_FAILURE';
          END IF;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;

        CREATE TRIGGER test_fail_meta_insert
          BEFORE INSERT ON schema_migrations
          FOR EACH ROW
          EXECUTE FUNCTION trg_fail_real_runner_meta();
      `);
    } finally {
      await client.end();
    }

    // Execute the real production runner
    let runnerFailed = false;
    let runnerOutput = '';

    try {
      execFileSync('node', ['scripts/db-migrate.mjs'], {
        cwd: ROOT,
        encoding: 'utf8',
        env: {
          ...process.env,
          MIGRATIONS_DIR: tempDir,
          MIGRATION_DATABASE_URL: dbUrl,
        },
      });
    } catch (err: any) {
      runnerFailed = true;
      runnerOutput = `${err.stdout ?? ''}\n${err.stderr ?? ''}`;
    }

    expect(runnerFailed).toBe(true);
    expect(runnerOutput).toContain('MOCK_DETERMINISTIC_METADATA_INSERT_FAILURE');

    // Verify DDL changes were completely rolled back by runner-owned transaction
    const clientVerify = new Client({ connectionString: dbUrl });
    await clientVerify.connect();
    try {
      // Table must NOT exist
      const { rows: tableRows } = await clientVerify.query(`
        SELECT tablename FROM pg_tables
         WHERE schemaname = 'public' AND tablename = 'real_runner_meta_canary'
      `);
      expect(tableRows.length).toBe(0);

      // Enum type must NOT exist
      const { rows: typeRows } = await clientVerify.query(`
        SELECT typname FROM pg_type t
          JOIN pg_namespace n ON n.oid = t.typnamespace
         WHERE n.nspname = 'public' AND typname = 'real_runner_meta_enum'
      `);
      expect(typeRows.length).toBe(0);

      // schema_migrations must have NO entry
      const { rows: metaRows } = await clientVerify.query(`
        SELECT filename FROM schema_migrations WHERE filename = '${targetFile}'
      `);
      expect(metaRows.length).toBe(0);
    } finally {
      await clientVerify.end();
    }
  });

  // ─── 4b. Real Legacy Stripping Path Through REAL Production Runner (HIGH) ───
  it(
    'real legacy migration stripping path rolls back schema effects when metadata insert fails deterministically',
    async () => {
      const { dbUrl } = await createTempDatabase('xsy_atom_legacy_runner');
      const targetFile = '023_digital_use_review_runtime_authority_reconciled.sql';
      const expectedHash = LEGACY_TRANSACTION_WRAPPED_MIGRATIONS.get(targetFile)!;
      const targetBytes = readFileSync(join(MIGRATIONS_DIR, targetFile));

      // The repository file must be byte-identical to the frozen fingerprint and
      // must genuinely take the runtime stripping path (never a fake fixture).
      expect(sha256(targetBytes)).toBe(expectedHash);
      const stripped = validateAndPrepareMigrationSql(
        targetFile,
        targetBytes.toString('utf8'),
        expectedHash
      );
      expect(stripped.stripped).toBe(true);

      // Stage real prerequisite migrations byte-for-byte (all files before 023).
      const tempDir = createTempMigrationDir();
      const prerequisiteFiles = readdirSync(MIGRATIONS_DIR)
        .filter((f) => f.endsWith('.sql') && f.slice(0, 3) < '023')
        .sort();
      expect(prerequisiteFiles.length).toBe(23);
      for (const file of prerequisiteFiles) {
        copyFileSync(join(MIGRATIONS_DIR, file), join(tempDir, file));
      }

      // Apply prerequisites through the real production runner.
      const prerequisiteRun = execFileSync('node', ['scripts/db-migrate.mjs'], {
        cwd: ROOT,
        encoding: 'utf8',
        env: { ...process.env, MIGRATIONS_DIR: tempDir, MIGRATION_DATABASE_URL: dbUrl },
      });
      expect(prerequisiteRun).toContain(
        `Migration complete: ${prerequisiteFiles.length} new, 0 previously applied.`
      );

      // Install a deterministic BEFORE INSERT failure bound to the real legacy
      // filename. No random network or timing failure injection is used.
      const client = new Client({ connectionString: dbUrl });
      await client.connect();
      try {
        await client.query(`
          CREATE OR REPLACE FUNCTION trg_fail_legacy_meta()
          RETURNS trigger AS $$
          BEGIN
            IF NEW.filename = '${targetFile}' THEN
              RAISE EXCEPTION 'MOCK_DETERMINISTIC_LEGACY_METADATA_INSERT_FAILURE';
            END IF;
            RETURN NEW;
          END;
          $$ LANGUAGE plpgsql;

          CREATE TRIGGER test_fail_legacy_meta_insert
            BEFORE INSERT ON schema_migrations
            FOR EACH ROW
            EXECUTE FUNCTION trg_fail_legacy_meta();
        `);
      } finally {
        await client.end();
      }

      // Stage the real legacy migration byte-for-byte into the same directory.
      copyFileSync(join(MIGRATIONS_DIR, targetFile), join(tempDir, targetFile));
      expect(sha256(readFileSync(join(tempDir, targetFile)))).toBe(expectedHash);

      let runnerFailed = false;
      let runnerOutput = '';

      try {
        execFileSync('node', ['scripts/db-migrate.mjs'], {
          cwd: ROOT,
          encoding: 'utf8',
          env: { ...process.env, MIGRATIONS_DIR: tempDir, MIGRATION_DATABASE_URL: dbUrl },
        });
      } catch (err: any) {
        runnerFailed = true;
        runnerOutput = `${err.stdout ?? ''}\n${err.stderr ?? ''}`;
      }

      expect(runnerFailed).toBe(true);
      expect(runnerOutput).toContain(`APPLY ${targetFile}`);
      expect(runnerOutput).toContain('MOCK_DETERMINISTIC_LEGACY_METADATA_INSERT_FAILURE');

      const verify = new Client({ connectionString: dbUrl });
      await verify.connect();
      try {
        // 023 widens these three scene_artifacts CHECK constraints with the
        // Digital Use vocabulary; a rollback must restore the pre-023 definitions.
        const { rows: constraintRows } = await verify.query(`
          SELECT conname, pg_get_constraintdef(oid, true) AS def
            FROM pg_constraint
           WHERE conrelid = 'scene_artifacts'::regclass
             AND conname IN (
               'scene_artifacts_type_check',
               'scene_artifacts_source_node_check',
               'scene_artifacts_type_source_check'
             )
           ORDER BY conname
        `);
        expect(constraintRows.length).toBe(3);
        for (const row of constraintRows) {
          expect(row.def).not.toContain('DIGITAL_USE_A5001_EFFECT_EVALUATION');
          expect(row.def).not.toContain('DIGITAL_USE_A5002_EFFECT_EVALUATION');
        }

        const { rows: metaRows } = await verify.query(
          'SELECT filename FROM schema_migrations WHERE filename = $1',
          [targetFile]
        );
        expect(metaRows.length).toBe(0);
      } finally {
        await verify.end();
      }
    },
    120000
  );

  it('rolls back the exact Referral migration on registration failure, then applies it once on retry', async () => {
    const { dbUrl } = await createTempDatabase('xsy_atom_referral_079');
    const migrationDir = createTempMigrationDir();
    const prerequisiteFiles = repoMigrationFiles.filter((filename) => filename < referralMigration);
    for (const filename of prerequisiteFiles) {
      copyFileSync(join(MIGRATIONS_DIR, filename), join(migrationDir, filename));
    }

    const runMigrations = () => execFileSync('node', ['scripts/db-migrate.mjs'], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, MIGRATIONS_DIR: migrationDir, MIGRATION_DATABASE_URL: dbUrl },
      stdio: 'pipe',
    });
    expect(runMigrations()).toContain(
      `Migration complete: ${prerequisiteFiles.length} new, 0 previously applied.`
    );

    const client = new Client({ connectionString: dbUrl });
    await client.connect();
    try {
      const readAuthority = async () => (await client.query<{
        family_scope: string;
        vocabulary: string[];
        referral_objects: string[];
      }>(`
        SELECT pg_get_functiondef('public.app_family_id()'::regprocedure) AS family_scope,
          ARRAY(
            SELECT pg_get_constraintdef(oid, true)
              FROM pg_constraint
             WHERE (conrelid, conname) IN (
               ('public.idempotency_keys'::regclass, 'idempotency_keys_command_type_check'),
               ('public.business_audit_events'::regclass, 'business_audit_events_resource_type_check'),
               ('public.business_audit_events'::regclass, 'business_audit_events_event_type_check'),
               ('public.case_events'::regclass, 'case_events_event_type_check'),
               ('public.case_events'::regclass, 'case_events_metadata_shape_check')
             )
             ORDER BY conname
          ) AS vocabulary,
          ARRAY(
            SELECT object_name FROM (
              SELECT relname::text AS object_name FROM pg_class
               WHERE relnamespace = 'public'::regnamespace
              UNION ALL
              SELECT proname::text FROM pg_proc WHERE pronamespace = 'app'::regnamespace
              UNION ALL
              SELECT tgname::text FROM pg_trigger WHERE NOT tgisinternal
              UNION ALL
              SELECT policyname::text FROM pg_policies WHERE schemaname = 'public'
            ) AS objects
             WHERE object_name ~ '(referral|support_resource)'
             ORDER BY object_name
          ) AS referral_objects
      `)).rows[0]!;
      const readLedger = async () => (await client.query(
        'SELECT * FROM schema_migrations ORDER BY filename'
      )).rows;

      const priorAuthority = await readAuthority();
      const priorLedger = await readLedger();
      expect(priorAuthority.vocabulary).toHaveLength(5);
      expect(priorLedger.map(({ filename }) => filename)).toEqual(prerequisiteFiles);

      // The runner reaches this trigger only after executing the real 079 SQL.
      await client.query(`
        CREATE FUNCTION test_fail_079_registration() RETURNS trigger
        LANGUAGE plpgsql AS $test$
        BEGIN
          IF NEW.filename = '${referralMigration}' THEN
            RAISE EXCEPTION 'TEST_REFERRAL_MIGRATION_LEDGER_FAILURE';
          END IF;
          RETURN NEW;
        END;
        $test$;
        CREATE TRIGGER test_fail_079_registration
          BEFORE INSERT ON schema_migrations
          FOR EACH ROW EXECUTE FUNCTION test_fail_079_registration();
      `);

      const targetPath = join(migrationDir, referralMigration);
      copyFileSync(join(MIGRATIONS_DIR, referralMigration), targetPath);
      const checksum = sha256(readFileSync(targetPath));
      expect(runMigrations).toThrow(
        `FAIL ${referralMigration}: TEST_REFERRAL_MIGRATION_LEDGER_FAILURE`
      );
      expect(await readAuthority()).toEqual(priorAuthority);
      expect(await readLedger()).toEqual(priorLedger);

      await client.query('DROP TRIGGER test_fail_079_registration ON schema_migrations');
      expect(runMigrations()).toContain(
        `Migration complete: 1 new, ${prerequisiteFiles.length} previously applied.`
      );
      const appliedAuthority = await readAuthority();
      expect(appliedAuthority.referral_objects).toEqual(expect.arrayContaining([
        'referrals', 'support_resources', 'referrals_transition_guard', 'case_events_referral_transition_unique',
      ]));
      expect(appliedAuthority.family_scope).toContain('REFERRAL_EXCEPTION_SUPPORT');
      expect(appliedAuthority.vocabulary.every((definition) => definition.includes('REFERRAL'))).toBe(true);
      const appliedLedger = await readLedger();
      expect(appliedLedger).toEqual([...priorLedger, expect.objectContaining({
        filename: referralMigration, content_checksum: checksum, checksum_origin: 'APPLIED',
      })]);

      expect(runMigrations()).toContain(
        `Migration complete: 0 new, ${prerequisiteFiles.length + 1} previously applied.`
      );
      expect(await readAuthority()).toEqual(appliedAuthority);
      expect(await readLedger()).toEqual(appliedLedger);
    } finally {
      await client.end();
    }
  }, 120000);

  // ─── 5. Checksum Mismatch Fail-Closed ───
  it('applies 089 after the exact 088 ledger and rolls back its complete DDL when registration fails', async () => {
    const { dbUrl } = await createTempDatabase('xsy_atom_data_rights_089');
    const directory = createTempMigrationDir();
    const predecessor = repoMigrationFiles.filter(filename => filename < dataRequestMigration);
    for (const filename of predecessor) copyFileSync(join(MIGRATIONS_DIR, filename), join(directory, filename));
    const migrate = () => execFileSync('node', ['scripts/db-migrate.mjs'], {
      cwd: ROOT, encoding: 'utf8', env: { ...process.env, MIGRATION_DATABASE_URL: dbUrl, MIGRATIONS_DIR: directory },
    });
    expect(predecessor.at(-1)).toBe(currentConfirmedReturnMigration);
    expect(migrate()).toContain(`Migration complete: ${predecessor.length} new, 0 previously applied.`);
    const client = new Client({ connectionString: dbUrl });
    await client.connect();
    try {
      const ledger = async () => (await client.query('SELECT * FROM schema_migrations ORDER BY filename')).rows;
      const before = await ledger();
      expect(await expectDataRequestMigrationInventory(client)).toBe(false);
      await client.query(`CREATE FUNCTION public.test_abort_089_registration() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'TEST_DATA_REQUEST_MIGRATION_LEDGER_FAILURE'; END; $$;
        CREATE TRIGGER test_abort_089_registration BEFORE INSERT ON schema_migrations
          FOR EACH ROW WHEN (NEW.filename = '${dataRequestMigration}')
          EXECUTE FUNCTION public.test_abort_089_registration()`);
      copyFileSync(join(MIGRATIONS_DIR, dataRequestMigration), join(directory, dataRequestMigration));
      expect(migrate).toThrow('TEST_DATA_REQUEST_MIGRATION_LEDGER_FAILURE');
      expect(await ledger()).toEqual(before);
      expect(await expectDataRequestMigrationInventory(client)).toBe(false);
      await expectPublicRlsPolicyInventory(client);
      await client.query('DROP TRIGGER test_abort_089_registration ON schema_migrations; DROP FUNCTION public.test_abort_089_registration()');
      expect(migrate()).toContain(`Migration complete: 1 new, ${predecessor.length} previously applied.`);
      expect(await expectDataRequestMigrationInventory(client)).toBe(true);
      await expectPublicRlsPolicyInventory(client);
      const after = await ledger();
      expect(after.slice(0, -1)).toEqual(before);
      expect(migrate()).toContain(`Migration complete: 0 new, ${predecessor.length + 1} previously applied.`);
      expect(await ledger()).toEqual(after);
    } finally {
      await client.end();
    }
  });

  it('rolls back 092 on ledger failure and applies it exactly once to the actual predecessor chain', async () => {
    const { dbUrl } = await createTempDatabase('xsy_atom_scope_review_092');
    const directory = createTempMigrationDir();
    const predecessor = repoMigrationFiles.filter(filename => filename < dataRequestScopeReviewMigration);
    expect(predecessor).toContain(dataRequestMigration);
    for (const filename of predecessor) copyFileSync(join(MIGRATIONS_DIR, filename), join(directory, filename));
    const migrate = () => execFileSync('node', ['scripts/db-migrate.mjs'], {
      cwd: ROOT, encoding: 'utf8', env: { ...process.env, MIGRATION_DATABASE_URL: dbUrl, MIGRATIONS_DIR: directory },
    });
    expect(migrate()).toContain(`Migration complete: ${predecessor.length} new, 0 previously applied.`);
    const client = new Client({ connectionString: dbUrl });
    await client.connect();
    try {
      const ledger = async () => (await client.query('SELECT * FROM schema_migrations ORDER BY filename')).rows;
      const before = await ledger();
      expect(await expectDataRequestMigrationInventory(client)).toBe(true);
      expect(await dataRequestScopeReviewApplied(client)).toBe(false);
      await client.query(`CREATE FUNCTION public.test_abort_092_registration() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'TEST_SCOPE_REVIEW_092_LEDGER_FAILURE'; END; $$;
        CREATE TRIGGER test_abort_092_registration BEFORE INSERT ON schema_migrations
          FOR EACH ROW WHEN (NEW.filename = '${dataRequestScopeReviewMigration}')
          EXECUTE FUNCTION public.test_abort_092_registration()`);
      copyFileSync(join(MIGRATIONS_DIR, dataRequestScopeReviewMigration), join(directory, dataRequestScopeReviewMigration));
      expect(migrate).toThrow('TEST_SCOPE_REVIEW_092_LEDGER_FAILURE');
      expect(await ledger()).toEqual(before);
      await expectPublicRlsPolicyInventory(client);
      await client.query('DROP TRIGGER test_abort_092_registration ON schema_migrations; DROP FUNCTION public.test_abort_092_registration()');
      expect(migrate()).toContain(`Migration complete: 1 new, ${predecessor.length} previously applied.`);
      expect(await dataRequestScopeReviewApplied(client)).toBe(true);
      await expectPublicRlsPolicyInventory(client);
      const after = await ledger();
      expect(after.slice(0, -1)).toEqual(before);
      expect(migrate()).toContain(`Migration complete: 0 new, ${predecessor.length + 1} previously applied.`);
      expect(await ledger()).toEqual(after);
    } finally {
      await client.end();
    }
  });

  it('rolls back 095 on ledger failure and applies it exactly once to the actual predecessor chain', async () => {
    const { dbUrl } = await createTempDatabase('xsy_atom_cleanup_095');
    const directory = createTempMigrationDir();
    const predecessor = repoMigrationFiles.filter(filename => filename < familyMemoryCleanupMigration);
    expect(predecessor).toContain(familyAllianceAssertionBodiesMigration);
    for (const filename of predecessor) copyFileSync(join(MIGRATIONS_DIR, filename), join(directory, filename));
    const migrate = () => execFileSync('node', ['scripts/db-migrate.mjs'], {
      cwd: ROOT, encoding: 'utf8', env: { ...process.env, MIGRATION_DATABASE_URL: dbUrl, MIGRATIONS_DIR: directory },
    });
    expect(migrate()).toContain(`Migration complete: ${predecessor.length} new, 0 previously applied.`);
    const client = new Client({ connectionString: dbUrl });
    await client.connect();
    try {
      const ledger = async () => (await client.query('SELECT * FROM schema_migrations ORDER BY filename')).rows;
      const before = await ledger();
      const cleanupInstalled = async () => (await client.query(
        "SELECT to_regclass('app.family_memory_cleanup_grants') IS NOT NULL AS installed",
      )).rows[0].installed;
      expect(await cleanupInstalled()).toBe(false);
      await client.query(`CREATE FUNCTION public.test_abort_095_registration() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'TEST_CLEANUP_095_LEDGER_FAILURE'; END; $$;
        CREATE TRIGGER test_abort_095_registration BEFORE INSERT ON schema_migrations
          FOR EACH ROW WHEN (NEW.filename = '${familyMemoryCleanupMigration}')
          EXECUTE FUNCTION public.test_abort_095_registration()`);
      copyFileSync(join(MIGRATIONS_DIR, familyMemoryCleanupMigration), join(directory, familyMemoryCleanupMigration));
      expect(migrate).toThrow('TEST_CLEANUP_095_LEDGER_FAILURE');
      expect(await ledger()).toEqual(before);
      expect(await cleanupInstalled()).toBe(false);
      await expectPublicRlsPolicyInventory(client);
      await client.query('DROP TRIGGER test_abort_095_registration ON schema_migrations; DROP FUNCTION public.test_abort_095_registration()');
      expect(migrate()).toContain(`Migration complete: 1 new, ${predecessor.length} previously applied.`);
      expect(await cleanupInstalled()).toBe(true);
      await expectPublicRlsPolicyInventory(client);
      const after = await ledger();
      expect(after.slice(0, -1)).toEqual(before);
      expect(migrate()).toContain(`Migration complete: 0 new, ${predecessor.length + 1} previously applied.`);
      expect(await ledger()).toEqual(after);
    } finally {
      await client.end();
    }
  });

  it('rolls back 096 on ledger failure and applies it exactly once to the actual predecessor chain', async () => {
    const { dbUrl } = await createTempDatabase('xsy_atom_export_096');
    const directory = createTempMigrationDir();
    const predecessor = repoMigrationFiles.filter(filename => filename < exportMigration);
    expect(predecessor).toContain(familyMemoryCleanupMigration);
    for (const filename of predecessor) copyFileSync(join(MIGRATIONS_DIR, filename), join(directory, filename));
    const migrate = () => execFileSync('node', ['scripts/db-migrate.mjs'], {
      cwd: ROOT, encoding: 'utf8', env: { ...process.env, MIGRATION_DATABASE_URL: dbUrl, MIGRATIONS_DIR: directory },
    });
    expect(migrate()).toContain(`Migration complete: ${predecessor.length} new, 0 previously applied.`);
    const client = new Client({ connectionString: dbUrl });
    await client.connect();
    try {
      const ledger = async () => (await client.query('SELECT * FROM schema_migrations ORDER BY filename')).rows;
      const before = await ledger();
      const exportInstalled = async () => (await client.query(
        "SELECT to_regclass('public.data_request_own_return_exports') IS NOT NULL AS installed",
      )).rows[0].installed;
      expect(await exportInstalled()).toBe(false);
      await client.query(`CREATE FUNCTION public.test_abort_096_registration() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'TEST_EXPORT_096_LEDGER_FAILURE'; END; $$;
        CREATE TRIGGER test_abort_096_registration BEFORE INSERT ON schema_migrations
          FOR EACH ROW WHEN (NEW.filename = '${exportMigration}')
          EXECUTE FUNCTION public.test_abort_096_registration()`);
      copyFileSync(join(MIGRATIONS_DIR, exportMigration), join(directory, exportMigration));
      expect(migrate).toThrow('TEST_EXPORT_096_LEDGER_FAILURE');
      expect(await ledger()).toEqual(before);
      expect(await exportInstalled()).toBe(false);
      await expectPublicRlsPolicyInventory(client);
      await client.query('DROP TRIGGER test_abort_096_registration ON schema_migrations; DROP FUNCTION public.test_abort_096_registration()');
      expect(migrate()).toContain(`Migration complete: 1 new, ${predecessor.length} previously applied.`);
      expect(await exportInstalled()).toBe(true);
      await expectPublicRlsPolicyInventory(client);
      const after = await ledger();
      expect(after.slice(0, -1)).toEqual(before);
      expect(migrate()).toContain(`Migration complete: 0 new, ${predecessor.length + 1} previously applied.`);
      expect(await ledger()).toEqual(after);
    } finally {
      await client.end();
    }
  });

  it('rolls back 098 on ledger failure and applies it exactly once to the actual predecessor chain', async () => {
    const { dbUrl } = await createTempDatabase('xsy_atom_feedback_098');
    const directory = createTempMigrationDir();
    const predecessor = repoMigrationFiles.filter(filename => filename < feedbackMigration);
    expect(predecessor).toContain('097_ai_task_worker_expiry.sql');
    for (const filename of predecessor) copyFileSync(join(MIGRATIONS_DIR, filename), join(directory, filename));
    const migrate = () => execFileSync('node', ['scripts/db-migrate.mjs'], {
      cwd: ROOT, encoding: 'utf8', env: { ...process.env, MIGRATION_DATABASE_URL: dbUrl, MIGRATIONS_DIR: directory },
    });
    expect(migrate()).toContain(`Migration complete: ${predecessor.length} new, 0 previously applied.`);
    const client = new Client({ connectionString: dbUrl });
    await client.connect();
    try {
      const ledger = async () => (await client.query('SELECT * FROM schema_migrations ORDER BY filename')).rows;
      const before = await ledger();
      const feedbackInstalled = async () => (await client.query(
        "SELECT to_regclass('app.a4011_own_execution_feedback') IS NOT NULL AS installed",
      )).rows[0].installed;
      expect(await feedbackInstalled()).toBe(false);
      await client.query(`CREATE FUNCTION public.test_abort_098_registration() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'TEST_FEEDBACK_098_LEDGER_FAILURE'; END; $$;
        CREATE TRIGGER test_abort_098_registration BEFORE INSERT ON schema_migrations
          FOR EACH ROW WHEN (NEW.filename = '${feedbackMigration}')
          EXECUTE FUNCTION public.test_abort_098_registration()`);
      copyFileSync(join(MIGRATIONS_DIR, feedbackMigration), join(directory, feedbackMigration));
      expect(migrate).toThrow('TEST_FEEDBACK_098_LEDGER_FAILURE');
      expect(await ledger()).toEqual(before);
      expect(await feedbackInstalled()).toBe(false);
      await expectPublicRlsPolicyInventory(client);
      await client.query('DROP TRIGGER test_abort_098_registration ON schema_migrations; DROP FUNCTION public.test_abort_098_registration()');
      expect(migrate()).toContain(`Migration complete: 1 new, ${predecessor.length} previously applied.`);
      expect(await feedbackInstalled()).toBe(true);
      await expectPublicRlsPolicyInventory(client);
      const after = await ledger();
      expect(after.slice(0, -1)).toEqual(before);
      expect(migrate()).toContain(`Migration complete: 0 new, ${predecessor.length + 1} previously applied.`);
      expect(await ledger()).toEqual(after);
    } finally {
      await client.end();
    }
  });

  it('rolls back 099 on ledger failure and applies it exactly once to the actual predecessor chain', async () => {
    const { dbUrl } = await createTempDatabase('xsy_atom_scope_099');
    const directory = createTempMigrationDir();
    const predecessor = repoMigrationFiles.filter(filename => filename < ownMessageScopeMigration);
    expect(predecessor).toContain('098_a4011_own_execution_feedback.sql');
    for (const filename of predecessor) copyFileSync(join(MIGRATIONS_DIR, filename), join(directory, filename));
    const migrate = () => execFileSync('node', ['scripts/db-migrate.mjs'], {
      cwd: ROOT, encoding: 'utf8', env: { ...process.env, MIGRATION_DATABASE_URL: dbUrl, MIGRATIONS_DIR: directory },
    });
    expect(migrate()).toContain(`Migration complete: ${predecessor.length} new, 0 previously applied.`);
    const client = new Client({ connectionString: dbUrl });
    await client.connect();
    try {
      const ledger = async () => (await client.query('SELECT * FROM schema_migrations ORDER BY filename')).rows;
      const before = await ledger();
      const scopeInstalled = async () => (await client.query(
        "SELECT to_regclass('app.own_message_propagation') IS NOT NULL AS installed",
      )).rows[0].installed;
      expect(await scopeInstalled()).toBe(false);
      await client.query(`CREATE FUNCTION public.test_abort_099_registration() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'TEST_SCOPE_099_LEDGER_FAILURE'; END; $$;
        CREATE TRIGGER test_abort_099_registration BEFORE INSERT ON schema_migrations
          FOR EACH ROW WHEN (NEW.filename = '${ownMessageScopeMigration}')
          EXECUTE FUNCTION public.test_abort_099_registration()`);
      copyFileSync(join(MIGRATIONS_DIR, ownMessageScopeMigration), join(directory, ownMessageScopeMigration));
      expect(migrate).toThrow('TEST_SCOPE_099_LEDGER_FAILURE');
      expect(await ledger()).toEqual(before);
      expect(await scopeInstalled()).toBe(false);
      await expectPublicRlsPolicyInventory(client);
      await client.query('DROP TRIGGER test_abort_099_registration ON schema_migrations; DROP FUNCTION public.test_abort_099_registration()');
      expect(migrate()).toContain(`Migration complete: 1 new, ${predecessor.length} previously applied.`);
      expect(await scopeInstalled()).toBe(true);
      await expectPublicRlsPolicyInventory(client);
      const after = await ledger();
      expect(after.slice(0, -1)).toEqual(before);
      expect(migrate()).toContain(`Migration complete: 0 new, ${predecessor.length + 1} previously applied.`);
      expect(await ledger()).toEqual(after);
    } finally {
      await client.end();
    }
  });

  it('rolls back the 102 private tables and partition on ledger failure, then upgrades 101 exactly once', async () => {
    const { dbUrl } = await createTempDatabase('xsy_atom_admission_102');
    const directory = createTempMigrationDir();
    const predecessor = repoMigrationFiles.filter(filename => filename < a2001AdmissionMigration);
    expect(predecessor.at(-1)).toBe(maintenanceEntryMigration);
    for (const filename of predecessor) copyFileSync(join(MIGRATIONS_DIR, filename), join(directory, filename));
    const migrate = () => execFileSync('node', ['scripts/db-migrate.mjs'], {
      cwd: ROOT, encoding: 'utf8', env: { ...process.env, MIGRATION_DATABASE_URL: dbUrl, MIGRATIONS_DIR: directory },
    });
    expect(migrate()).toContain(`Migration complete: ${predecessor.length} new, 0 previously applied.`);
    const client = new Client({ connectionString: dbUrl });
    await client.connect();
    try {
      const ledger = async () => (await client.query('SELECT * FROM schema_migrations ORDER BY filename')).rows;
      const before = await ledger();
      const checkAdmission = async (applied: boolean) => {
        await expectPublicRlsPolicyInventory(client);
        await assertFinding15SecurityDefinerPosture(client, getMigratorRole(dbUrl), finding15UnauthorizedRole);
        const { rows } = await client.query(`
          SELECT EXISTS (SELECT FROM pgboss.queue WHERE name='a2001-task') AS queue,
            to_regclass('pgboss.j' || encode(sha224(convert_to('a2001-task','UTF8')), 'hex')) IS NOT NULL AS partition`);
        expect(rows).toEqual([{ queue: applied, partition: applied }]);
      };
      await checkAdmission(false);
      await client.query(`CREATE FUNCTION public.test_abort_102_registration() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'TEST_ADMISSION_102_LEDGER_FAILURE'; END; $$;
        CREATE TRIGGER test_abort_102_registration BEFORE INSERT ON schema_migrations
          FOR EACH ROW WHEN (NEW.filename = '${a2001AdmissionMigration}')
          EXECUTE FUNCTION public.test_abort_102_registration()`);
      copyFileSync(join(MIGRATIONS_DIR, a2001AdmissionMigration), join(directory, a2001AdmissionMigration));
      expect(migrate).toThrow('TEST_ADMISSION_102_LEDGER_FAILURE');
      expect(await ledger()).toEqual(before);
      await checkAdmission(false);
      await client.query('DROP TRIGGER test_abort_102_registration ON schema_migrations; DROP FUNCTION public.test_abort_102_registration()');
      expect(migrate()).toContain(`Migration complete: 1 new, ${predecessor.length} previously applied.`);
      await checkAdmission(true);
      const after = await ledger();
      expect(after.slice(0, -1)).toEqual(before);
      expect(after.at(-1).filename).toBe(a2001AdmissionMigration);
      expect(migrate()).toContain(`Migration complete: 0 new, ${after.length} previously applied.`);
      expect(await ledger()).toEqual(after);
    } finally {
      await client.end();
    }
  });

  it('rolls back 104 on ledger failure and applies it exactly once after all other migrations', async () => {
    const { dbUrl } = await createTempDatabase('xsy_atom_attempt_104');
    const directory = createTempMigrationDir();
    const predecessor = repoMigrationFiles.filter(filename => filename !== familyMemoryAttemptMigration);
    expect(predecessor).toContain('103_ai_run_stage_evidence.sql');
    expect(predecessor).toContain('115_a2001_adult_age_authority.sql');
    for (const filename of predecessor) copyFileSync(join(MIGRATIONS_DIR, filename), join(directory, filename));
    const migrate = () => execFileSync('node', ['scripts/db-migrate.mjs'], {
      cwd: ROOT, encoding: 'utf8', env: { ...process.env, MIGRATION_DATABASE_URL: dbUrl, MIGRATIONS_DIR: directory },
    });
    expect(migrate()).toContain(`Migration complete: ${predecessor.length} new, 0 previously applied.`);
    const client = new Client({ connectionString: dbUrl });
    await client.connect();
    try {
      const ledger = async () => (await client.query('SELECT * FROM schema_migrations ORDER BY filename')).rows;
      const before = await ledger();
      expect(before.some((row: { filename: string }) => row.filename === familyMemoryAttemptMigration)).toBe(false);
      const part = (await client.query(
        "SELECT table_name FROM pgboss.queue WHERE name='family-memory-a1001' AND partition",
      )).rows[0].table_name;
      const attemptFunctionNames = [
        'family_memory_attempt_login', 'family_memory_attempt_allowed', 'reserve_family_memory_attempt',
        'verify_family_memory_attempt', 'guard_family_memory_attempt', 'install_family_memory_attempt_worker',
      ];
      const functions = async () => (await client.query(`
        SELECT p.proname AS name,
          p.prosecdef AS definer,
          p.provolatile AS volatility,
          p.prorettype::regtype::text AS result_type,
          CASE WHEN array_length(p.proconfig, 1) = 1
            THEN regexp_replace(p.proconfig[1], '[[:space:]"]+', '', 'g') END AS config,
          has_function_privilege('xiaoshuyin_app', p.oid, 'EXECUTE') AS app_execute
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'app' AND p.proname = ANY($1::text[])
        ORDER BY p.proname`, [attemptFunctionNames])).rows;
      const relations = async () => (await client.query(`
        SELECT c.relname AS name, c.relkind::text AS kind,
          coalesce(c.reloptions @> ARRAY['security_invoker=true'], false) AS security_invoker,
          has_table_privilege('xiaoshuyin_app', c.oid, 'SELECT') AS app_select,
          has_table_privilege('xiaoshuyin_app', c.oid, 'INSERT') AS app_insert,
          has_table_privilege('xiaoshuyin_app', c.oid, 'UPDATE') AS app_update,
          has_table_privilege('xiaoshuyin_app', c.oid, 'DELETE') AS app_delete
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'app' AND c.relname = ANY($1::text[])
        ORDER BY c.relname`, [['family_memory_attempt_grants', 'family_memory_attempt_scope']])).rows;
      const attemptTriggers = async () => (await client.query(`
        SELECT t.tgname AS name,
          (t.tgtype::integer & 1) = 1 AS row_level,
          (t.tgtype::integer & 2) = 2 AS before_update,
          (t.tgtype::integer & 16) = 16 AS on_update,
          (t.tgtype::integer & 64) = 0 AS not_instead_of,
          t.tgconstraint <> 0::oid AS constraint_trigger,
          t.tgdeferrable AS deferrable,
          t.tginitdeferred AS initially_deferred,
          t.tgqual IS NOT NULL AS has_when,
          pn.nspname || '.' || p.proname AS function_name
        FROM pg_trigger t
        JOIN pg_proc p ON p.oid = t.tgfoid
        JOIN pg_namespace pn ON pn.oid = p.pronamespace
        JOIN pg_class c ON c.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'pgboss' AND c.relname = $1
          AND t.tgname IN ('attempt_transition', 'attempt_rollback') AND NOT t.tgisinternal
        ORDER BY t.tgname`, [part])).rows;
      const partitionTriggers = async () => (await client.query(`
        SELECT t.tgname AS name, t.tgtype, t.tgdeferrable, t.tginitdeferred,
          p.oid::regprocedure::text AS function_name
        FROM pg_trigger t
        JOIN pg_proc p ON p.oid = t.tgfoid
        JOIN pg_class c ON c.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'pgboss' AND c.relname = $1 AND NOT t.tgisinternal
        ORDER BY t.tgname`, [part])).rows;
      const grants = async () => (await client.query(
        'SELECT count(*)::int AS count FROM app.family_memory_attempt_grants',
      )).rows[0].count;
      const triggersBefore = await partitionTriggers();
      expect(await functions()).toEqual([]);
      expect(await relations()).toEqual([]);
      expect(await attemptTriggers()).toEqual([]);
      await expectPublicRlsPolicyInventory(client);
      await client.query(`CREATE FUNCTION public.test_abort_104_registration() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'TEST_ATTEMPT_104_LEDGER_FAILURE'; END; $$;
        CREATE TRIGGER test_abort_104_registration BEFORE INSERT ON schema_migrations
          FOR EACH ROW WHEN (NEW.filename = '${familyMemoryAttemptMigration}')
          EXECUTE FUNCTION public.test_abort_104_registration()`);
      copyFileSync(join(MIGRATIONS_DIR, familyMemoryAttemptMigration), join(directory, familyMemoryAttemptMigration));
      expect(migrate).toThrow('TEST_ATTEMPT_104_LEDGER_FAILURE');
      expect(await ledger()).toEqual(before);
      expect(await functions()).toEqual([]);
      expect(await relations()).toEqual([]);
      expect(await attemptTriggers()).toEqual([]);
      expect(await partitionTriggers()).toEqual(triggersBefore);
      await expectPublicRlsPolicyInventory(client);
      await assertFinding15SecurityDefinerPosture(client, getMigratorRole(dbUrl), finding15UnauthorizedRole);
      await client.query('DROP TRIGGER test_abort_104_registration ON schema_migrations; DROP FUNCTION public.test_abort_104_registration()');
      expect(migrate()).toContain(`Migration complete: 1 new, ${predecessor.length} previously applied.`);
      const after = await ledger();
      expect(after).toHaveLength(before.length + 1);
      expect(after.filter((row: { filename: string }) => row.filename !== familyMemoryAttemptMigration)).toEqual(before);
      const added = after.filter((row: { filename: string }) => row.filename === familyMemoryAttemptMigration);
      expect(added).toHaveLength(1);
      expect(added[0].filename).toBe(familyMemoryAttemptMigration);
      expect(added[0].content_checksum).toBe(createHash('sha256')
        .update(readFileSync(join(MIGRATIONS_DIR, familyMemoryAttemptMigration)))
        .digest('hex'));
      expect(added[0].checksum_origin).toBe('APPLIED');
      expect(after.map((row: { filename: string }) => row.filename)).toEqual(repoMigrationFiles);
      expect(await grants()).toBe(0);
      expect(await functions()).toEqual([
        { name: 'family_memory_attempt_allowed', definer: true, volatility: 'v', result_type: 'boolean', config: 'search_path=pg_catalog,pg_temp', app_execute: false },
        { name: 'family_memory_attempt_login', definer: false, volatility: 's', result_type: 'boolean', config: 'search_path=pg_catalog,pg_temp', app_execute: false },
        { name: 'guard_family_memory_attempt', definer: true, volatility: 'v', result_type: 'trigger', config: 'search_path=pg_catalog,pg_temp', app_execute: false },
        { name: 'install_family_memory_attempt_worker', definer: false, volatility: 'v', result_type: 'void', config: 'search_path=pg_catalog,pg_temp', app_execute: false },
        { name: 'reserve_family_memory_attempt', definer: true, volatility: 'v', result_type: 'uuid', config: 'search_path=pg_catalog,pg_temp', app_execute: false },
        { name: 'verify_family_memory_attempt', definer: true, volatility: 'v', result_type: 'void', config: 'search_path=pg_catalog,pg_temp', app_execute: false },
      ]);
      expect(await relations()).toEqual([
        { name: 'family_memory_attempt_grants', kind: 'r', security_invoker: false, app_select: false, app_insert: false, app_update: false, app_delete: false },
        { name: 'family_memory_attempt_scope', kind: 'v', security_invoker: true, app_select: false, app_insert: false, app_update: false, app_delete: false },
      ]);
      expect(await attemptTriggers()).toEqual([
        { name: 'attempt_rollback', row_level: true, before_update: false, on_update: true, not_instead_of: true, constraint_trigger: true, deferrable: true, initially_deferred: true, has_when: true, function_name: 'app.guard_family_memory_attempt' },
        { name: 'attempt_transition', row_level: true, before_update: true, on_update: true, not_instead_of: true, constraint_trigger: false, deferrable: false, initially_deferred: false, has_when: true, function_name: 'app.guard_family_memory_attempt' },
      ]);
      expect((await partitionTriggers()).filter((row: { name: string }) => !['attempt_transition', 'attempt_rollback'].includes(row.name))).toEqual(triggersBefore);
      await expectPublicRlsPolicyInventory(client);
      await assertFinding15SecurityDefinerPosture(client, getMigratorRole(dbUrl), finding15UnauthorizedRole);
      const installed = {
        ledger: after,
        functions: await functions(),
        relations: await relations(),
        attemptTriggers: await attemptTriggers(),
        partitionTriggers: await partitionTriggers(),
        grants: await grants(),
      };
      expect(migrate()).toContain(`Migration complete: 0 new, ${predecessor.length + 1} previously applied.`);
      expect(await ledger()).toEqual(installed.ledger);
      expect(await functions()).toEqual(installed.functions);
      expect(await relations()).toEqual(installed.relations);
      expect(await attemptTriggers()).toEqual(installed.attemptTriggers);
      expect(await partitionTriggers()).toEqual(installed.partitionTriggers);
      expect(await grants()).toBe(installed.grants);
      await expectPublicRlsPolicyInventory(client);
      await assertFinding15SecurityDefinerPosture(client, getMigratorRole(dbUrl), finding15UnauthorizedRole);
    } finally {
      await client.end();
    }
  });

  it('applies 116 once to the exact 115 predecessor ledger and rejects changed reader signature or access', async () => {
    const { dbUrl } = await createTempDatabase('xsy_atom_return_history_116');
    const directory = createTempMigrationDir();
    const predecessor = repoMigrationFiles.filter(filename => filename < returnHistoryMigration);
    expect(predecessor).toHaveLength(110);
    expect(predecessor.at(-1)).toBe('115_a2001_adult_age_authority.sql');
    for (const filename of predecessor) copyFileSync(join(MIGRATIONS_DIR, filename), join(directory, filename));
    const migrate = () => execFileSync('node', ['scripts/db-migrate.mjs'], {
      cwd: ROOT, encoding: 'utf8',
      env: { ...process.env, MIGRATION_DATABASE_URL: dbUrl, MIGRATIONS_DIR: directory },
    });
    expect(migrate()).toContain('Migration complete: 110 new, 0 previously applied.');
    const client = new Client({ connectionString: dbUrl });
    await client.connect();
    try {
      // Keep the full original timestamp string, including PostgreSQL's
      // fractional precision, instead of comparing millisecond JS Dates.
      const ledger = async () => (await client.query(`
        SELECT filename,content_checksum,checksum_origin,applied_at::text AS applied_at
          FROM schema_migrations ORDER BY filename`)).rows;
      const before = await ledger();
      expect(before.map(row => row.filename)).toEqual(predecessor);
      for (const row of before) {
        expect(row.content_checksum).toBe(sha256(readFileSync(join(MIGRATIONS_DIR, row.filename), 'utf8')));
        expect(row.checksum_origin).toBe('APPLIED');
        expect(row.applied_at).toBeTypeOf('string');
      }
      // Check *all* functions with the exact two names, even a non-definer.
      const names = async () => (await client.query(`
        SELECT p.proname AS name, oidvectortypes(p.proargtypes) AS signature, p.prosecdef AS definer
        FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='app' AND p.proname IN ('bind_own_return_receipt_subject','read_own_return_receipts')
        ORDER BY p.proname,p.oid`)).rows;
      expect(await names()).toEqual([]);
      expect((await client.query("SELECT to_regclass('public.own_return_receipt_subjects') AS receipt")).rows[0].receipt).toBeNull();
      await expectPublicRlsPolicyInventory(client);
      await assertFinding15SecurityDefinerPosture(client, getMigratorRole(dbUrl), finding15UnauthorizedRole);

      copyFileSync(join(MIGRATIONS_DIR, returnHistoryMigration), join(directory, returnHistoryMigration));
      const output = migrate();
      expect(output).toContain(`APPLY ${returnHistoryMigration}`);
      expect(output).toContain('Migration complete: 1 new, 110 previously applied.');
      const after = await ledger();
      expect(after).toHaveLength(111);
      expect(after.slice(0, -1)).toEqual(before);
      expect(after.at(-1)).toMatchObject({
        filename: returnHistoryMigration, checksum_origin: 'APPLIED',
        content_checksum: sha256(readFileSync(join(MIGRATIONS_DIR, returnHistoryMigration), 'utf8')),
        applied_at: expect.any(String),
      });
      const expectedNames = [
        { name: 'bind_own_return_receipt_subject', signature: '', definer: true },
        { name: 'read_own_return_receipts', signature: 'uuid, uuid, timestamp with time zone, uuid, integer', definer: true },
      ];
      expect(await names()).toEqual(expectedNames);
      const posture = () => assertFinding15SecurityDefinerPosture(client, getMigratorRole(dbUrl), finding15UnauthorizedRole);
      await expectPublicRlsPolicyInventory(client);
      await posture();

      // Synthetic-database negative controls, always rolled back. The exact
      // old name set is not sufficient if the reader's signature or ACL drifts.
      await client.query('BEGIN');
      try {
        await client.query('REVOKE EXECUTE ON FUNCTION app.read_own_return_receipts(uuid,uuid,timestamptz,uuid,integer) FROM xiaoshuyin_app');
        expect(await names()).toEqual(expectedNames);
        await expect(posture()).rejects.toThrow('app.read_own_return_receipts xiaoshuyin_app EXECUTE');
      } finally { await client.query('ROLLBACK'); }
      await posture();

      await client.query('BEGIN');
      try {
        await client.query(`
          DROP FUNCTION app.read_own_return_receipts(uuid,uuid,timestamptz,uuid,integer);
          CREATE FUNCTION app.read_own_return_receipts(uuid)
          RETURNS TABLE(id uuid,submitted_at text) LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS
          $$ SELECT NULL::uuid,NULL::text WHERE false $$;
          REVOKE ALL ON FUNCTION app.read_own_return_receipts(uuid) FROM PUBLIC;
          GRANT EXECUTE ON FUNCTION app.read_own_return_receipts(uuid) TO xiaoshuyin_app;`);
        expect((await names()).map(row => row.name)).toEqual(expectedNames.map(row => row.name));
        await expect(posture()).rejects.toMatchObject({
          actual: expect.objectContaining({ signature: 'uuid' }),
          expected: expect.objectContaining({ signature: 'uuid, uuid, timestamp with time zone, uuid, integer' }),
        });
      } finally { await client.query('ROLLBACK'); }

      expect(await names()).toEqual(expectedNames);
      await posture();
      expect(migrate()).toContain('Migration complete: 0 new, 111 previously applied.');
      expect(await ledger()).toEqual(after);
      await expectPublicRlsPolicyInventory(client);
      await posture();
    } finally { await client.end(); }
  });

  it('upgrades 116 to 117 once without changing the prior ledger or underlying recurrence ACLs', async () => {
    const {dbUrl} = await createTempDatabase('xsy_atom_source_117');
    const directory = createTempMigrationDir();
    const previous = repoMigrationFiles.filter(name => name < sourceReadMigration);
    expect(previous.at(-1)).toBe(returnHistoryMigration);
    for (const n of previous) copyFileSync(join(MIGRATIONS_DIR,n),join(directory,n));
    const run = () => execFileSync('node',['scripts/db-migrate.mjs'],{cwd:ROOT, encoding:'utf8',
      env:{...process.env, MIGRATIONS_DIR:directory, MIGRATION_DATABASE_URL:dbUrl}});
    run();
    const client = new Client({connectionString:dbUrl});
    await client.connect();
    try {
      const ledger = async () => (await client.query('SELECT filename,content_checksum,applied_at::text FROM schema_migrations ORDER BY filename')).rows;
      const before = await ledger();
      expect(before.map(x=>x.filename)).toEqual(previous);
      expect((await client.query("SELECT to_regprocedure('app.read_own_case_recurrence_source(text,text,bytea)') AS r")).rows).toEqual([{r:null}]);
      copyFileSync(join(MIGRATIONS_DIR,sourceReadMigration),join(directory,sourceReadMigration));
      await client.query(`CREATE FUNCTION test_fail_117_registration() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'TEST_RECURRENCE_READ_117_LEDGER_FAILURE'; END; $$;
        CREATE TRIGGER test_fail_117_registration BEFORE INSERT ON schema_migrations
          FOR EACH ROW WHEN (NEW.filename='117_case_recurrence_source_read.sql')
          EXECUTE FUNCTION test_fail_117_registration()`);
      expect(run).toThrow('TEST_RECURRENCE_READ_117_LEDGER_FAILURE');
      expect(await ledger()).toEqual(before);
      expect((await client.query("SELECT to_regprocedure('app.read_own_case_recurrence_source(text,text,bytea)') AS r")).rows).toEqual([{r:null}]);
      await client.query('DROP TRIGGER test_fail_117_registration ON schema_migrations; DROP FUNCTION test_fail_117_registration()');
      expect(run()).toContain('1 new, 111 previously applied.');
      const after = await ledger();
      expect(after.slice(0,-1)).toEqual(before);
      expect(after.at(-1)).toMatchObject({filename:sourceReadMigration,content_checksum:sha256(readFileSync(join(MIGRATIONS_DIR,sourceReadMigration),'utf8'))});
      await assertFinding15SecurityDefinerPosture(client,getMigratorRole(dbUrl),finding15UnauthorizedRole);
      expect(run()).toContain('0 new, 112 previously applied.');
      expect(await ledger()).toEqual(after);
    } finally { await client.end(); }
  });

  it('installs only the bounded 118 reader after 117; failed registration leaves the original activation unchanged', async () => {
    const {dbUrl} = await createTempDatabase('xsy_atom_038_receipt');
    const dir = createTempMigrationDir();
    const previous = repoMigrationFiles.filter(name => name < verifyReceiptMigration);
    expect(previous.at(-1)).toBe(sourceReadMigration);
    for (const name of previous) copyFileSync(join(MIGRATIONS_DIR,name),join(dir,name));
    const run = () => execFileSync('node',['scripts/db-migrate.mjs'],{cwd:ROOT,encoding:'utf8',
      env:{...process.env,MIGRATIONS_DIR:dir,MIGRATION_DATABASE_URL:dbUrl}});
    run();
    const client = new Client({connectionString:dbUrl}); await client.connect();
    try {
      const ledger = async () => (await client.query('SELECT filename,content_checksum,applied_at::text FROM schema_migrations ORDER BY filename')).rows;
      const posture = () => assertFinding15SecurityDefinerPosture(client,getMigratorRole(dbUrl),finding15UnauthorizedRole);
      const sig = '(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text)';
      const reader = 'app.read_staff_own_scope_verification'+sig;
      const writer = 'app.verify_staff_own_message_scope'+sig;
      const acl = async () => (await client.query("SELECT to_regprocedure($1)::text AS reader,has_function_privilege('xiaoshuyin_app',$2,'EXECUTE') AS active",[reader,writer])).rows[0];
      const before = await ledger();
      expect(before.map(i=>i.filename)).toEqual(previous);
      const off = {reader:null,active:false}; expect(await acl()).toEqual(off);
      copyFileSync(join(MIGRATIONS_DIR,verifyReceiptMigration),join(dir,verifyReceiptMigration));
      await client.query(`CREATE FUNCTION test_118_abort() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'TEST_118_LEDGER_ABORT'; END; $$;
        CREATE TRIGGER test_118_abort BEFORE INSERT ON schema_migrations FOR EACH ROW
        WHEN (NEW.filename='118_data_rights_staff_verify_receipt_read.sql') EXECUTE FUNCTION test_118_abort()`);
      expect(run).toThrow('TEST_118_LEDGER_ABORT'); expect(await acl()).toEqual(off); expect(await ledger()).toEqual(before);
      await client.query('DROP TRIGGER test_118_abort ON schema_migrations; DROP FUNCTION test_118_abort()');
      expect(run()).toContain(`1 new, ${previous.length} previously applied.`);
      const after = await ledger();
      expect(after.slice(0,-1)).toEqual(before);
      expect(after.at(-1)).toMatchObject({filename:verifyReceiptMigration,content_checksum:sha256(readFileSync(join(dir,verifyReceiptMigration),'utf8'))});
      expect(await acl()).toMatchObject({reader:expect.any(String),active:false});
      await posture();
      await client.query('BEGIN');
      try {
        await client.query('REVOKE EXECUTE ON FUNCTION '+reader+' FROM xiaoshuyin_app');
        await expect(posture()).rejects.toThrow('app.read_staff_own_scope_verification xiaoshuyin_app EXECUTE');
      } finally { await client.query('ROLLBACK'); }
      expect(run()).toContain(`0 new, ${previous.length+1} previously applied.`);
      expect(await ledger()).toEqual(after); await posture();
    } finally { await client.end(); }
  });

  it('installs only the bounded 119 reader after 118; failed registration leaves the original activation unchanged', async () => {
    const {dbUrl} = await createTempDatabase('xsy_atom_038_processing');
    const dir = createTempMigrationDir();
    const previous = repoMigrationFiles.filter(name => name < processingMigration);
    expect(previous.at(-1)).toBe(verifyReceiptMigration);
    for (const name of previous) copyFileSync(join(MIGRATIONS_DIR,name),join(dir,name));
    const run = () => execFileSync('node',['scripts/db-migrate.mjs'],{cwd:ROOT,encoding:'utf8',
      env:{...process.env,MIGRATIONS_DIR:dir,MIGRATION_DATABASE_URL:dbUrl}});
    run();
    const client = new Client({connectionString:dbUrl}); await client.connect();
    try {
      const ledger = async () => (await client.query('SELECT filename,content_checksum,applied_at::text FROM schema_migrations ORDER BY filename')).rows;
      const posture = () => assertFinding15SecurityDefinerPosture(client,getMigratorRole(dbUrl),finding15UnauthorizedRole);
      const sig = '(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text)';
      const reader = 'app.list_staff_own_verified_processing(uuid,integer,timestamptz,uuid,uuid,timestamptz,uuid)';
      const writer = 'app.verify_staff_own_message_scope'+sig;
      const acl = async () => (await client.query("SELECT to_regprocedure($1)::text AS reader,has_function_privilege('xiaoshuyin_app',$2,'EXECUTE') AS active",[reader,writer])).rows[0];
      const index = async () => (await client.query("SELECT to_regclass('public.data_requests_verified_processing_order')::text AS name")).rows[0].name;
      const before = await ledger(); expect(await index()).toBe(null);
      expect(before.map(i=>i.filename)).toEqual(previous);
      const off = {reader:null,active:false}; expect(await acl()).toEqual(off);
      copyFileSync(join(MIGRATIONS_DIR,processingMigration),join(dir,processingMigration));
      await client.query(`CREATE FUNCTION test_119_abort() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'TEST_119_LEDGER_ABORT'; END; $$;
        CREATE TRIGGER test_119_abort BEFORE INSERT ON schema_migrations FOR EACH ROW
        WHEN (NEW.filename='119_data_rights_staff_verified_processing_read.sql') EXECUTE FUNCTION test_119_abort()`);
      expect(run).toThrow('TEST_119_LEDGER_ABORT'); expect(await index()).toBe(null); expect(await acl()).toEqual(off); expect(await ledger()).toEqual(before);
      await client.query('DROP TRIGGER test_119_abort ON schema_migrations; DROP FUNCTION test_119_abort()');
      expect(run()).toContain(`1 new, ${previous.length} previously applied.`);
      const after = await ledger();
      expect(after.slice(0,-1)).toEqual(before);
      expect(after.at(-1)).toMatchObject({filename:processingMigration,content_checksum:sha256(readFileSync(join(dir,processingMigration),'utf8'))});
      expect(await acl()).toMatchObject({reader:expect.any(String),active:false});
      expect(await index()).toBe('data_requests_verified_processing_order');
      const idx=await client.query(`SELECT pg_get_indexdef(i.indexrelid) AS def,i.indisvalid AS valid,
        i.indisunique AS is_unique FROM pg_index i WHERE i.indexrelid='public.data_requests_verified_processing_order'::regclass`);
      expect(idx.rows).toEqual([{valid:true,is_unique:false,def:expect.stringContaining(
        '(family_id, case_id, scope_review_claim_account_id, scope_review_claim_person_id, scope_review_claim_assignment_id, scope_review_claim_parent_grant_id, verified_at DESC, id DESC) WHERE')}]);
      for (const term of ['DELETE','OWN_DIALOGUE_MESSAGE','IN_PROGRESS','PARTIAL','FAILED','verified_at IS NOT NULL'])
        expect(idx.rows[0].def).toContain(term);
      await posture();
      await client.query('BEGIN');
      try {
        await client.query('REVOKE EXECUTE ON FUNCTION '+reader+' FROM xiaoshuyin_app');
        await expect(posture()).rejects.toThrow('app.list_staff_own_verified_processing xiaoshuyin_app EXECUTE');
      } finally { await client.query('ROLLBACK'); }
      expect(run()).toContain(`0 new, ${previous.length+1} previously applied.`);
      expect(await ledger()).toEqual(after); await posture();
    } finally { await client.end(); }
  });

  it('installs only the disabled 121 exact binding after 120 and rolls back all DDL on registration failure', async () => {
    const name='121_data_rights_verified_replay_binding.sql';
    const {dbUrl}=await createTempDatabase('xsy_atom_038_replay_binding');
    const dir=createTempMigrationDir();
    const previous=repoMigrationFiles.filter(file=>file<name);
    expect(previous.at(-1)).toBe(baselineIntentMigration);
    for(const file of previous)copyFileSync(join(MIGRATIONS_DIR,file),join(dir,file));
    const run=()=>execFileSync('node',['scripts/db-migrate.mjs'],{cwd:ROOT,encoding:'utf8',
      env:{...process.env,MIGRATIONS_DIR:dir,MIGRATION_DATABASE_URL:dbUrl}});
    run();
    const client=new Client({connectionString:dbUrl});await client.connect();
    try {
      const ledger=async()=>(await client.query('SELECT filename,content_checksum,applied_at::text FROM schema_migrations ORDER BY filename')).rows;
      const posture=()=>assertFinding15SecurityDefinerPosture(client,getMigratorRole(dbUrl),finding15UnauthorizedRole);
      const state=async()=>(await client.query(`SELECT to_regclass('app.own_message_replay_bindings')::text AS binding,
        to_regprocedure('app.read_staff_own_replay_binding(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text)')::text AS reader,
        has_function_privilege('xiaoshuyin_app',
        'app.verify_staff_own_message_scope(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text)','EXECUTE') AS active`)).rows[0];
      const before=await ledger(),off={binding:null,reader:null,active:false};
      expect(await state()).toEqual(off);
      copyFileSync(join(MIGRATIONS_DIR,name),join(dir,name));
      await client.query(`CREATE FUNCTION test_121_abort() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'TEST_121_LEDGER_ABORT'; END; $$;
        CREATE TRIGGER test_121_abort BEFORE INSERT ON schema_migrations FOR EACH ROW WHEN
        (NEW.filename='121_data_rights_verified_replay_binding.sql') EXECUTE FUNCTION test_121_abort()`);
      expect(run).toThrow('TEST_121_LEDGER_ABORT');
      expect(await state()).toEqual(off);expect(await ledger()).toEqual(before);
      await client.query('DROP TRIGGER test_121_abort ON schema_migrations; DROP FUNCTION test_121_abort()');
      expect(run()).toContain(`1 new, ${previous.length} previously applied.`);
      const after=await ledger();expect(after.slice(0,-1)).toEqual(before);
      expect(after.at(-1)).toMatchObject({filename:name,content_checksum:sha256(readFileSync(join(dir,name),'utf8'))});
      expect(await state()).toMatchObject({binding:'app.own_message_replay_bindings',reader:expect.any(String),active:false});
      await posture();
      expect(run()).toContain(`0 new, ${previous.length+1} previously applied.`);
      expect(await ledger()).toEqual(after);await posture();
    } finally {await client.end();}
  });

  it('checksum mismatch causes runner to fail closed before applying any new migration', async () => {
    const { dbName, dbUrl } = await createTempDatabase('xsy_atom_mismatch');

    // Run first migration to completion
    execFileSync('node', ['scripts/db-migrate.mjs'], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, MIGRATION_DATABASE_URL: dbUrl },
    });

    const client = new Client({ connectionString: dbUrl });
    await client.connect();

    try {
      // Corrupt a recorded checksum
      await client.query(`
        UPDATE schema_migrations
           SET content_checksum = 'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff'
         WHERE filename = '001_initial_schema.sql'
      `);
      await client.end();

      // Running migrate must throw MIGRATION_CHECKSUM_MISMATCH
      let failed = false;
      let output = '';
      try {
        execFileSync('node', ['scripts/db-migrate.mjs'], {
          cwd: ROOT,
          encoding: 'utf8',
          env: { ...process.env, MIGRATION_DATABASE_URL: dbUrl },
        });
      } catch (err: any) {
        failed = true;
        output = `${err.stdout ?? ''}${err.stderr ?? ''}`;
      }

      expect(failed).toBe(true);
      expect(output).toContain('MIGRATION_CHECKSUM_MISMATCH 001_initial_schema.sql');
    } finally {
      // client ended
    }
  });

  // ─── 6. Future Migration Transaction-Control Guard & Adversarial Verification ───
  it('future migration transaction guard enforces fail-closed on transaction control statements', () => {
    // 6a: Normal DDL without transaction control passes
    const valid = validateAndPrepareMigrationSql('031_new_feature.sql', 'CREATE TABLE test (id int);', 'any_checksum');
    expect(valid.stripped).toBe(false);
    expect(valid.executableSql).toBe('CREATE TABLE test (id int);');

    // 6b: Top-level BEGIN in new migration is rejected
    expect(() => {
      validateAndPrepareMigrationSql('031_unauthorized.sql', 'BEGIN;\nCREATE TABLE test (id int);\nCOMMIT;', 'checksum');
    }).toThrow(/MIGRATION_UNAUTHORIZED_TRANSACTION_CONTROL/);

    // 6c: ABORT in new migration is rejected (BLOCKER-001)
    expect(() => {
      validateAndPrepareMigrationSql('031_unauthorized_abort.sql', 'CREATE TABLE canary(id int);\nABORT;', 'checksum');
    }).toThrow(/MIGRATION_UNAUTHORIZED_TRANSACTION_CONTROL/);

    // 6d: Top-level COMMIT hidden behind E'...' string is rejected (BLOCKER-002)
    expect(() => {
      validateAndPrepareMigrationSql('031_unauthorized_estring.sql', "SELECT E'it\\'s okay';\nCOMMIT;", 'checksum');
    }).toThrow(/MIGRATION_UNAUTHORIZED_TRANSACTION_CONTROL/);

    // 6e: SQL-language BEGIN ATOMIC function body is preserved and accepted (MEDIUM-001)
    const atomicSql = `
      CREATE FUNCTION f()
      RETURNS integer
      LANGUAGE SQL
      BEGIN ATOMIC
        SELECT 1;
      END;
    `;
    const atomicResult = validateAndPrepareMigrationSql('031_atomic.sql', atomicSql, 'checksum');
    expect(atomicResult.stripped).toBe(false);
    expect(atomicResult.executableSql).toBe(atomicSql);

    // 6f: Whitelisted legacy filename with drifted fingerprint is rejected
    const legacyName = '023_digital_use_review_runtime_authority_reconciled.sql';
    expect(() => {
      validateAndPrepareMigrationSql(legacyName, 'BEGIN;\nCREATE TABLE t (id int);\nCOMMIT;', 'wrong_tampered_fingerprint');
    }).toThrow(/MIGRATION_LEGACY_FINGERPRINT_MISMATCH/);

    // 6g: Whitelisted legacy filename with invalid structure is rejected
    const expectedHash = LEGACY_TRANSACTION_WRAPPED_MIGRATIONS.get(legacyName)!;
    expect(() => {
      validateAndPrepareMigrationSql(legacyName, 'BEGIN;\nBEGIN;\nCREATE TABLE t (id int);\nCOMMIT;', expectedHash);
    }).toThrow(/MIGRATION_LEGACY_STRUCTURE_INVALID/);
  });
});
