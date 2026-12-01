#!/usr/bin/env node
/**
 * db-evidence.mjs — T067 final database / RLS / migration evidence.
 *
 * Prints REAL query output (never "should be") for every row of quickstart §1,
 * verifies an empty-database rebuild and a migration replay, and archives the
 * T011 / T012 green test output into tests/evidence/db-evidence.log.
 *
 * Connections (three distinct roles, unchanged):
 *   DATABASE_URL             → xiaoshuyin_app     (runtime, not used here)
 *   MIGRATION_DATABASE_URL   → xiaoshuyin_migrator (schema inspection + rebuild)
 *   TEST_ADMIN_DATABASE_URL  → superuser           (CREATE/DROP temp database)
 *
 * Never uses drizzle-kit push. Never prints secret values.
 */

import pg from 'pg';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const NO_ARCHIVE = process.argv.includes('--no-archive');
const lines = [];
let failures = 0;

function sanitize(value) {
  const home = process.env['HOME'] ?? '';
  const host = os.hostname();
  let out = String(value);
  if (ROOT) out = out.split(ROOT).join('<repo>');
  if (home) out = out.split(home).join('~');
  if (host) out = out.split(host).join('<host>');
  out = out.replace(/"pid":\d+/g, '"pid":<pid>');
  out = out.replace(/xiaoshuyin_evidence_\d+/g, 'xiaoshuyin_evidence_<tmp>');
  return out;
}

function log(line = '') {
  const clean = sanitize(line);
  console.log(clean);
  lines.push(clean);
}

function norm(v) {
  if (Array.isArray(v)) return JSON.stringify(v);
  if (v === null || v === undefined) return String(v);
  return String(v);
}

function check(name, expected, actual, predicate) {
  const ok = predicate ? predicate(actual) : norm(actual) === norm(expected);
  if (!ok) failures++;
  log(`| ${name} | ${norm(expected)} | ${norm(actual)} | ${ok ? 'PASS' : 'FAIL'} |`);
  return ok;
}

/** pg returns name[] as the literal "{A,B}" when no array parser is registered. */
function labelsOf(row) {
  const v = row?.labels;
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === 'string' && v.startsWith('{') && v.endsWith('}')) {
    return v.slice(1, -1).split(',').filter(Boolean);
  }
  return [];
}

function quoteIdent(name) {
  return '"' + String(name).replace(/"/g, '""') + '"';
}

const RLS_TABLES = [
  'accounts', 'assertions', 'business_audit_events', 'case_events', 'cases', 'consent_records',
  'compliance_feature_policies',
  'dialogue_messages', 'families', 'family_members', 'guardian_consent_requests',
  'idempotency_keys', 'observations', 'person_compliance_profiles',
  'person_profile_values', 'persons',
];

// Slice 006 (repo feature 006 / business Slice 5) additive objects. Evidence
// must cover them without weakening the Slice 1 baseline checks below.
const SLICE5_TABLES = [
  'binding_pending_contexts', 'binding_attempts', 'binding_confirmations',
  'binding_operation_keys', 'identity_binding_audit_events',
].sort();
const SLICE5_ENUMS = [
  'binding_attempt_state', 'binding_confirmation_kind', 'binding_confirmer_authority',
  'binding_operation_command', 'binding_operation_scope',
].sort();
const SLICE5_POLICIES = [
  'binding_context_token_scope', 'binding_context_attempt_scope',
  'binding_context_no_attempt_identity_scope',
  'binding_attempts_identity_scope', 'binding_attempts_operation_replay',
  'binding_attempts_target_scope', 'binding_attempts_commit_scope',
  'binding_attempts_confirmer_replay',
  'binding_confirmations_attempt_scope', 'binding_confirmations_target_scope',
  'binding_operation_keys_scope', 'binding_operation_keys_bootstrap_fingerprint',
  'identity_binding_audit_insert_scope', 'persons_binding_target_read',
  'persons_binding_candidate_account_read', 'persons_binding_commit_update',
  'families_binding_read', 'family_members_binding_read', 'pcp_binding_read',
  'consent_binding_read',
  'persons_binding_lock', 'persons_binding_candidate_lock', 'families_binding_lock',
  'family_members_binding_lock', 'pcp_binding_lock', 'consent_binding_lock',
];
const SLICE5_TRIGGERS = [
  'binding_confirmations_no_update_delete', 'identity_binding_audit_no_update_delete',
];

const EXPECTED_TABLES = [
  'accounts', 'assertions', 'business_audit_events', 'case_events', 'cases',
  'compliance_feature_policies',
  'consent_records', 'dialogue_messages', 'families', 'family_members',
  'guardian_consent_requests', 'idempotency_keys', 'observations',
  'person_compliance_profiles', 'person_profile_values', 'persons',
  'problem_formulations',
].sort();

const EXPECTED_ENUMS = [
  'account_status', 'age_band', 'assertion_kind', 'case_phase', 'case_status',
  'consent_decision', 'consent_purpose', 'consent_request_status',
  'evidence_confirmation_status', 'evidence_time_state', 'observation_value_state',
  'observation_value_type', 'profile_attribute', 'profile_value_status',
  'provenance_source', 'problem_formulation_status', 'problem_formulation_review_state',
].sort();

const EXPECTED_UUIDV7_TABLES = [
  'accounts', 'assertions', 'business_audit_events', 'case_events', 'cases',
  'compliance_feature_policies',
  'consent_records', 'dialogue_messages', 'families', 'family_members',
  'guardian_consent_requests', 'idempotency_keys', 'observations',
  'person_profile_values', 'persons', 'problem_formulations',
].sort();

async function q(client, sql) {
  return (await client.query(sql)).rows;
}

/** Object fingerprint used to prove replay is a no-op. */
async function objectFingerprint(client) {
  const rows = await q(client, `
    SELECT 'enum' AS kind, t.typname AS name
      FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
      JOIN pg_namespace n ON n.oid = t.typnamespace
     WHERE n.nspname = 'public' GROUP BY t.typname
    UNION ALL
    SELECT 'table', tablename FROM pg_tables
     WHERE schemaname = 'public' AND tablename <> 'schema_migrations'
    UNION ALL
    SELECT 'policy', policyname FROM pg_policies WHERE schemaname = 'public'
    UNION ALL
    SELECT 'trigger', tgname FROM pg_trigger WHERE NOT tgisinternal
    ORDER BY kind, name
  `);
  return rows.map((r) => `${r.kind}:${r.name}`).join('|');
}

async function collect(client) {
  return {
    rls: await q(client, `
      SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
             pg_get_userbyid(c.relowner) AS owner
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY c.relname
    `),
    uuidv7: await q(client, `
      SELECT table_name, column_name, column_default
        FROM information_schema.columns
       WHERE table_schema = 'public' AND column_default LIKE '%uuidv7%'
       ORDER BY table_name
    `),
    enums: await q(client, `
      SELECT t.typname, array_agg(e.enumlabel ORDER BY e.enumsortorder) AS labels
        FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
        JOIN pg_namespace n ON n.oid = t.typnamespace
       WHERE n.nspname = 'public' GROUP BY t.typname ORDER BY t.typname
    `),
    tables: await q(client, `
      SELECT tablename FROM pg_tables
       WHERE schemaname = 'public' AND tablename <> 'schema_migrations'
       ORDER BY tablename
    `),
    policies: await q(client, `
      SELECT tablename, policyname FROM pg_policies
       WHERE schemaname = 'public' ORDER BY tablename, policyname
    `),
    triggers: await q(client, `
      SELECT tgname FROM pg_trigger WHERE NOT tgisinternal ORDER BY tgname
    `),
    roles: await q(client, `
      SELECT rolname, rolbypassrls FROM pg_roles
       WHERE rolname IN ('xiaoshuyin_app','xiaoshuyin_migrator') ORDER BY rolname
    `),
    personsCols: await q(client, `
      SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'persons'
    `),
    familyMemberCols: await q(client, `
      SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'family_members'
    `),
    personsIdx: await q(client, `
      SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'persons'
    `),
    enumLabels: await q(client, `
      SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
       WHERE t.typname = 'profile_attribute'
    `),
    pairingCols: await q(client, `
      SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'binding_pending_contexts'
         AND column_name LIKE 'pairing%'
       ORDER BY column_name
    `),
  };
}

function verifyStructure(label, d) {
  log('');
  log(`## ${label} — quickstart §1 期望表逐项核对（真实查询输出）`);
  log('');
  log('| 检查 | 期望 | 实际 | 结果 |');
  log('|---|---|---|---|');

  const rlsMap = Object.fromEntries(d.rls.map((r) => [r.relname, r]));
  const rlsFlags = RLS_TABLES.map((t) => `${t}=${rlsMap[t]?.relrowsecurity}/${rlsMap[t]?.relforcerowsecurity}`);
  check(`${RLS_TABLES.length} 张业务表 relrowsecurity/relforcerowsecurity`,
    `true/true × ${RLS_TABLES.length}`,
    rlsFlags,
    (a) => a.length === RLS_TABLES.length && a.every((s) => s.endsWith('=true/true')));
  const slice5RlsFlags = SLICE5_TABLES.map(
    (t) => `${t}=${rlsMap[t]?.relrowsecurity}/${rlsMap[t]?.relforcerowsecurity}`
  );
  check('5 张 006 binding 表 relrowsecurity/relforcerowsecurity', 'true/true × 5',
    slice5RlsFlags,
    (a) => a.length === 5 && a.every((s) => s.endsWith('=true/true')));
  check('accounts ENABLE + FORCE RLS', 'true/true',
    `${rlsMap['accounts']?.relrowsecurity}/${rlsMap['accounts']?.relforcerowsecurity}`);

  const owners = [...new Set(EXPECTED_TABLES.map((t) => rlsMap[t]?.owner))];
  check('业务表 owner', 'xiaoshuyin_migrator', owners,
    (a) => a.length === 1 && a[0] === 'xiaoshuyin_migrator');

  const appRole = d.roles.find((r) => r.rolname === 'xiaoshuyin_app');
  check('xiaoshuyin_app rolbypassrls', 'false', appRole?.rolbypassrls);
  const migratorRole = d.roles.find((r) => r.rolname === 'xiaoshuyin_migrator');
  check('xiaoshuyin_migrator rolbypassrls', 'false', migratorRole?.rolbypassrls);

  const uuidTables = d.uuidv7.map((r) => r.table_name).sort();
  const expectedUuidTables = [...EXPECTED_UUIDV7_TABLES, ...SLICE5_TABLES].sort();
  check(`uuidv7() 默认值的 ${expectedUuidTables.length} 张 id 表`, JSON.stringify(expectedUuidTables), uuidTables,
    (a) => expectedUuidTables.every((t) => a.includes(t)));
  check('uuidv7 默认值表达式', `uuidv7() × ${expectedUuidTables.length}`,
    [...new Set(d.uuidv7.map((r) => r.column_default))],
    (a) => a.length === 1 && a[0] === 'uuidv7()');

  const actualEnums = d.enums.map((r) => r.typname).sort();
  const expectedEnums = [...EXPECTED_ENUMS, ...SLICE5_ENUMS].sort();
  check(`枚举覆盖 Slice 1 + 3 + 006（${expectedEnums.length}）`, JSON.stringify(expectedEnums),
    actualEnums,
    (a) => expectedEnums.every((e) => a.includes(e)));
  const ageBand = d.enums.find((r) => r.typname === 'age_band');
  check('age_band enum', 'ADULT,MINOR_14_17,UNDER_14,UNKNOWN', labelsOf(ageBand).join(','));
  const profileAttr = d.enums.find((r) => r.typname === 'profile_attribute');
  check('profile_attribute enum', 'DISPLAY_NAME', labelsOf(profileAttr).join(','));
  check('不存在 RELATION_DESCRIPTOR enum label', 0,
    d.enums.flatMap(labelsOf).filter((l) => l === 'RELATION_DESCRIPTOR').length);

  const actualTables = d.tables.map((r) => r.tablename).sort();
  const expectedTables = [...EXPECTED_TABLES, ...SLICE5_TABLES].sort();
  check(`业务表覆盖 Slice 1 + 3 + 006（${expectedTables.length}）`, JSON.stringify(expectedTables),
    actualTables,
    (a) => expectedTables.every((t) => a.includes(t)));
  const actualPolicies = d.policies.map((r) => r.policyname);
  check('RLS policy 覆盖 006 追加策略', JSON.stringify(SLICE5_POLICIES),
    actualPolicies.filter((p) => SLICE5_POLICIES.includes(p)).sort(),
    (a) => SLICE5_POLICIES.every((p) => a.includes(p)));
  check('RLS policy 总数 >= Slice 1/3 基线 + 006（45）', '>= 45', d.policies.length,
    (n) => Number(n) >= 45);
  const pairingCols = (d.pairingCols ?? []).map((r) => r.column_name).sort();
  check('H-01 pairing issuance columns', 'pairing_expires_at,pairing_issued_at,pairing_issuance_id',
    pairingCols, (a) => a.length === 3 && a.includes('pairing_issued_at') &&
      a.includes('pairing_expires_at') && a.includes('pairing_issuance_id'));
  const actualTriggers = d.triggers.map((r) => r.tgname);
  check('consent + binding 不可变触发器', JSON.stringify(['consent_records_guard', ...SLICE5_TRIGGERS]),
    actualTriggers,
    (a) => ['consent_records_guard', ...SLICE5_TRIGGERS].every((t) => a.includes(t)));

  const personCols = d.personsCols.map((r) => r.column_name);
  check('persons 无 family_id / source_kind / role', '0',
    personCols.filter((c) => ['family_id', 'source_kind', 'source', 'role', 'is_guardian'].includes(c)).length);
  check('persons.account_id UNIQUE', 'true',
    d.personsIdx.some((r) => r.indexname === 'persons_account_id_key' && r.indexdef.includes('UNIQUE')));

  const fmCols = d.familyMemberCols.map((r) => r.column_name);
  check('family_members 无 role/creator/guardian 列', '0',
    fmCols.filter((c) => /role|creator|guardian|is_admin|is_owner/i.test(c)).length);
}

async function rebuildFromEmpty() {
  log('');
  log('## 空库重建 + migration replay（真实执行）');

  const adminUrl = process.env['TEST_ADMIN_DATABASE_URL'];
  const migrationUrl = process.env['MIGRATION_DATABASE_URL'];
  if (!adminUrl || !migrationUrl) {
    throw new Error('TEST_ADMIN_DATABASE_URL and MIGRATION_DATABASE_URL are required for empty-DB rebuild');
  }

  const tmpDb = `xiaoshuyin_evidence_${Date.now()}`;
  const migrationParsed = new URL(migrationUrl);
  const migratorRole = decodeURIComponent(migrationParsed.username);
  const tmpUrl = new URL(migrationUrl);
  tmpUrl.pathname = `/${tmpDb}`;

  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${quoteIdent(tmpDb)} OWNER ${quoteIdent(migratorRole)}`);
  await admin.end();
  log(`  CREATE DATABASE ${tmpDb} OWNER ${migratorRole} — OK`);

  let tmpClient;
  try {
    const first = execFileSync('node', ['scripts/db-migrate.mjs'], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, MIGRATION_DATABASE_URL: tmpUrl.toString() },
    });
    log('  第一次 db:migrate (空库):');
    first.trim().split('\n').forEach((l) => log(`    ${l}`));

    tmpClient = new pg.Client({ connectionString: tmpUrl.toString() });
    await tmpClient.connect();
    const before = await objectFingerprint(tmpClient);
    const d = await collect(tmpClient);
    verifyStructure('空库重建结果', d);

    const replay = execFileSync('node', ['scripts/db-migrate.mjs'], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, MIGRATION_DATABASE_URL: tmpUrl.toString() },
    });
    log('  第二次 db:migrate (replay):');
    replay.trim().split('\n').forEach((l) => log(`    ${l}`));

    const after = await objectFingerprint(tmpClient);
    check('migration replay 为 no-op（对象集合不变）', before, after);
    check('replay 输出声明 0 new', 'true',
      /Migration complete: 0 new/.test(replay));
    await tmpClient.end();
    tmpClient = undefined;
  } finally {
    if (tmpClient) { try { await tmpClient.end(); } catch { /* ignore */ } }
    const cleanup = new pg.Client({ connectionString: adminUrl });
    await cleanup.connect();
    await cleanup.query(`DROP DATABASE IF EXISTS ${quoteIdent(tmpDb)} WITH (FORCE)`);
    await cleanup.end();
    log(`  DROP DATABASE ${tmpDb} — OK`);
  }
}

const THROUGH_003 = [
  '001_initial_schema.sql',
  '002_case_core.sql',
  '003_case_idempotency_key_bytes.sql',
];
const THROUGH_007 = [
  ...THROUGH_003,
  '004_evidence_core.sql',
  '004_identity_binding_runtime.sql',
  '005_case_participant_core.sql',
  '006_case_status_paused_removal.sql',
  '007_case_primary_switch.sql',
];

const FORMULATION_MIGRATION = '008_problem_formulation_core.sql';
const UPGRADE_ROLES_SQL =
  "SELECT rolname, rolbypassrls FROM pg_roles WHERE rolname IN ('xiaoshuyin_app','xiaoshuyin_migrator') ORDER BY rolname";

function runBaselineMigrator(url, migrationsDir = join(ROOT, 'db', 'migrations')) {
  const output = execFileSync('node', ['scripts/db-migrate.mjs'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, MIGRATION_DATABASE_URL: url.toString(), MIGRATIONS_DIR: migrationsDir },
  });
  output.trim().split('\n').forEach((line) => log(`    ${line}`));
  return output;
}

async function withMigrationPrefix(files, verify) {
  const prefix = mkdtempSync(join(os.tmpdir(), 'xiaoshuyin-migrations-prefix-'));
  try {
    for (const file of files) {
      copyFileSync(join(ROOT, 'db', 'migrations', file), join(prefix, file));
    }
    return await verify(prefix);
  } finally {
    rmSync(prefix, { recursive: true, force: true });
  }
}

async function verify007To008(tmpUrl, adminUrl, beforeRecords, beforeRoles) {
  const expectedFiles = [...THROUGH_007, FORMULATION_MIGRATION];
  await withMigrationPrefix(expectedFiles, async (prefix) => {
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    try {

      // Populate the exact pre-008 schema with representative Case and Evidence rows.
      const [{ id: accountId }] = await q(admin,
        "INSERT INTO accounts (wechat_openid) VALUES ('t834-upgrade-fixture') RETURNING id");
      const { rows: [{ id: personId }] } = await admin.query(
        'INSERT INTO persons (account_id, created_by_account_id) VALUES ($1, $1) RETURNING id',
        [accountId]);
      const [{ id: familyId }] = await q(admin, 'SELECT uuidv7() AS id');
      await admin.query('SELECT app.create_family($1, $2, $3)', [familyId, personId, 'T834']);
      await admin.query('INSERT INTO family_members (family_id, person_id) VALUES ($1, $2)', [familyId, personId]);
      const { rows: [{ id: caseId }] } = await admin.query(
        `INSERT INTO cases (family_id, created_by_person_id, status, phase, is_primary, version)
         VALUES ($1, $2, 'OPEN', 'INTAKE', true, 1) RETURNING id`, [familyId, personId]);
      await admin.query(
        `INSERT INTO dialogue_messages (family_id, case_id, actor_account_id, source_person_id, content)
         VALUES ($1, $2, $3, $4, 'pre-008 evidence fixture')`, [familyId, caseId, accountId, personId]);

      const readRows = async () => (await admin.query(
        `SELECT (SELECT to_jsonb(c) FROM cases c WHERE c.id = $1) AS case_row,
                (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM dialogue_messages m WHERE m.case_id = $1) AS messages`,
        [caseId])).rows;
      const readLedger = () => q(admin, 'SELECT * FROM schema_migrations ORDER BY filename');
      const tableExists = async () => (await q(admin,
        "SELECT to_regclass('public.problem_formulations') IS NOT NULL AS found"))[0].found;
      const originalRows = await readRows();
      check('pre-008 formulation table is absent', false, await tableExists());

      log('  Exact 001–007 → 008 upgrade:');
      const output = runBaselineMigrator(tmpUrl, prefix);
      check('pre-008 upgrade skips the complete 001–007 baseline in order', THROUGH_007,
        [...output.matchAll(/^\s*SKIP (\S+\.sql) /gm)].map((match) => match[1]));
      check('pre-008 upgrade applies only 008', [FORMULATION_MIGRATION],
        [...output.matchAll(/^\s*APPLY (\S+\.sql)$/gm)].map((match) => match[1]));
      check('008 creates the formulation table before later migrations', true, await tableExists());
      const boundaryLedger = await readLedger();
      check('008 boundary ledger contains only the exact prefix', expectedFiles,
        boundaryLedger.map((row) => row.filename));
      check('008 preserves baseline migration timestamps', true,
        beforeRecords.rows.every((row, index) =>
          boundaryLedger[index]?.applied_at.getTime() === row.applied_at.getTime()));
      check('008 preserves populated legacy Case and dialogue rows', originalRows, await readRows());
      check('008 preserves runtime and migration roles', beforeRoles.rows, await q(admin, UPGRADE_ROLES_SQL));

      const boundaryObjects = await objectFingerprint(admin);
      log('  Exact 008-boundary replay:');
      const replay = runBaselineMigrator(tmpUrl, prefix);
      check('008-boundary replay applies zero new migrations', true,
        replay.includes(`Migration complete: 0 new, ${expectedFiles.length} previously applied.`));
      check('008-boundary replay preserves the ledger', boundaryLedger, await readLedger());
      check('008-boundary replay preserves the object inventory', boundaryObjects, await objectFingerprint(admin));
      check('008-boundary replay preserves populated legacy rows', originalRows, await readRows());
      check('008-boundary replay preserves roles', beforeRoles.rows, await q(admin, UPGRADE_ROLES_SQL));
    } finally {
      await admin.end();
    }
  });
}

async function upgradeFromBaseline(baseline, baselineFiles, { verify008 = false } = {}) {
  log('');
  log(`## ${baseline} baseline upgrade via db:migrate`);

  const adminUrl = process.env['TEST_ADMIN_DATABASE_URL'];
  const migrationUrl = process.env['MIGRATION_DATABASE_URL'];
  if (!adminUrl || !migrationUrl) {
    throw new Error('TEST_ADMIN_DATABASE_URL and MIGRATION_DATABASE_URL are required for upgrade evidence');
  }

  const tmpDb = `xiaoshuyin_evidence_${Date.now()}`;
  const parsed = new URL(migrationUrl);
  const migratorRole = decodeURIComponent(parsed.username);
  const tmpUrl = new URL(migrationUrl);
  tmpUrl.pathname = `/${tmpDb}`;

  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${quoteIdent(tmpDb)} OWNER ${quoteIdent(migratorRole)}`);
  await admin.end();
  log(`  CREATE DATABASE ${tmpDb} OWNER ${migratorRole} — OK`);

  let client;
  try {
    // Apply only the baseline migrations and record them in the historical
    // ledger format. The canonical migrator applies the forward migrations.
    client = new pg.Client({ connectionString: tmpUrl.toString() });
    await client.connect();
    if (verify008) {
      log('  Build 001–007 baseline with the canonical migrator:');
      await withMigrationPrefix(baselineFiles, (prefix) => runBaselineMigrator(tmpUrl, prefix));
    } else {
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          filename   text PRIMARY KEY,
          applied_at timestamptz NOT NULL DEFAULT now()
        )
      `);
      for (const file of baselineFiles) {
        const sql = readFileSync(join(ROOT, 'db', 'migrations', file), 'utf-8');
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file]);
        await client.query('COMMIT');
        log(`  BASELINE APPLY ${file}`);
      }
    }
    const beforeRecords = await client.query(
      'SELECT filename, applied_at FROM schema_migrations ORDER BY filename'
    );
    const beforeFingerprint = await objectFingerprint(client);
    const beforeRoles = await client.query(UPGRADE_ROLES_SQL);
    await client.end();
    client = undefined;

    const alreadyApplied = [...baselineFiles];
    if (verify008) {
      const tmpAdminUrl = new URL(adminUrl);
      tmpAdminUrl.pathname = `/${tmpDb}`;
      await verify007To008(tmpUrl, tmpAdminUrl.toString(), beforeRecords, beforeRoles);
      alreadyApplied.push(FORMULATION_MIGRATION);
    }
    log('  Full db:migrate on the upgraded historical database:');
    const output = runBaselineMigrator(tmpUrl);
    check('upgrade skips the applied migrations in order', alreadyApplied,
      [...output.matchAll(/^\s*SKIP (\S+\.sql) /gm)].map((match) => match[1]));
    const allMigrationFiles = readdirSync(join(ROOT, 'db', 'migrations'))
      .filter((file) => file.endsWith('.sql'))
      .sort();
    const forwardFiles = allMigrationFiles.filter(
      (file) => !alreadyApplied.includes(file)
    );
    check('upgrade applies every current forward migration exactly once and in order',
      forwardFiles, [...output.matchAll(/^\s*APPLY (\S+\.sql)$/gm)].map((match) => match[1]));
    check(
      `upgrade result is ${forwardFiles.length} new / ${alreadyApplied.length} previously applied`,
      true,
      output.includes(
        `Migration complete: ${forwardFiles.length} new, ${alreadyApplied.length} previously applied.`
      )
    );

    client = new pg.Client({ connectionString: tmpUrl.toString() });
    await client.connect();
    const afterRecords = await client.query(
      'SELECT * FROM schema_migrations ORDER BY filename'
    );
    check(
      'schema_migrations records added for every current migration',
      allMigrationFiles,
      afterRecords.rows.map((r) => r.filename)
    );
    check(
      `${baseline} original ledger timestamps preserved`,
      true,
      beforeRecords.rows.every(
        (r) => afterRecords.rows.find((a) => a.filename === r.filename)?.applied_at?.getTime() === r.applied_at.getTime()
      )
    );

    const d = await collect(client);
    verifyStructure(`${baseline} upgrade result`, d);

    const afterFingerprint = await objectFingerprint(client);
    const afterSet = new Set(afterFingerprint.split('|'));
    check(
      `${baseline} original objects preserved`,
      true,
      beforeFingerprint.split('|').every((entry) => afterSet.has(entry))
    );
    const afterRoles = await client.query(
      "SELECT rolname, rolbypassrls FROM pg_roles WHERE rolname IN ('xiaoshuyin_app','xiaoshuyin_migrator') ORDER BY rolname"
    );
    check(
      'roles 与 upgrade 前一致',
      beforeRoles.rows.map((r) => `${r.rolname}=${r.rolbypassrls}`).join(','),
      afterRoles.rows.map((r) => `${r.rolname}=${r.rolbypassrls}`).join(',')
    );
  } finally {
    if (client) { try { await client.end(); } catch { /* ignore */ } }
    const cleanup = new pg.Client({ connectionString: adminUrl });
    await cleanup.connect();
    await cleanup.query(`DROP DATABASE IF EXISTS ${quoteIdent(tmpDb)} WITH (FORCE)`);
    await cleanup.end();
    log(`  DROP DATABASE ${tmpDb} — OK`);
  }
}

async function archiveT011T012() {
  log('');
  log('## T011 / T012 红灯测试转绿（真实命令输出归档）');
  const cmd = 'bunx vitest run tests/db/migration-repro.test.ts tests/db/roles.test.ts';
  log(`  $ ${cmd}`);
  const result = spawnSync('bunx', ['vitest', 'run', 'tests/db/migration-repro.test.ts', 'tests/db/roles.test.ts'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
  });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  output.trim().split('\n').forEach((l) => log(`    ${l}`));
  // GitHub Actions may still inject ANSI colour codes; strip them before the
  // mechanical "2 passed" assertion so the evidence is host-independent.
  const plain = output.replace(/\u001b\[[0-9;]*m/g, '');
  check('T011 migration-repro + T012 roles exit code', 0, result.status);
  check('T011/T012 测试全绿', 'true', /Test Files\s+2 passed/.test(plain));
}

async function main() {
  log('# T067 — Database / RLS / Migration Evidence');
  log(`生成时间: ${new Date().toISOString()}`);
  log('');
  log('说明：以下每个数值均来自 pg_catalog / information_schema 的真实查询输出；');
  log('空库重建与 replay 为真实执行的 db:migrate，不是描述性声明。');

  const migrationUrl = process.env['MIGRATION_DATABASE_URL'];
  if (!migrationUrl) throw new Error('MIGRATION_DATABASE_URL is required');

  const client = new pg.Client({ connectionString: migrationUrl });
  await client.connect();
  try {
    const d = await collect(client);
    verifyStructure('当前主库（已迁移）', d);
  } finally {
    await client.end();
  }

  await rebuildFromEmpty();
  await upgradeFromBaseline('001–003', THROUGH_003);
  await upgradeFromBaseline('001–007', THROUGH_007, { verify008: true });
  await archiveT011T012();

  log('');
  log(`db-evidence: ${failures === 0 ? 'PASS' : `FAIL (${failures} checks failed)`}`);

  // `--no-archive` keeps the canonical verify-all run on a clean tracked tree:
  // the full output is captured by the caller (Actions log / artifact) instead
  // of rewriting a tracked evidence file.
  if (!NO_ARCHIVE) {
    mkdirSync(join(ROOT, 'tests', 'evidence'), { recursive: true });
    writeFileSync(join(ROOT, 'tests', 'evidence', 'db-evidence.log'), lines.join('\n') + '\n');
  }

  if (failures > 0) process.exit(1);
}

main().catch((err) => {
  log(`db-evidence: ERROR — ${err.message}`);
  if (!NO_ARCHIVE) {
    mkdirSync(join(ROOT, 'tests', 'evidence'), { recursive: true });
    writeFileSync(join(ROOT, 'tests', 'evidence', 'db-evidence.log'), lines.join('\n') + '\n');
  }
  console.error(err);
  process.exit(1);
});
