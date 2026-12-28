#!/usr/bin/env node
/**
 * guard-static.mjs — Zero-dependency static guard for Xiaoshuyin Slice 001.
 *
 * Scans only implementation directories (apps/, packages/, db/, scripts/, tests/)
 * and migration files. Does NOT scan Docs/ or specs/ text content.
 *
 * Checks (all must pass for exit 0):
 *  1. No `drizzle-kit push` in implementation code
 *  2. No `sql.raw` concatenation with family/person/purpose
 *  3. No password/secret literals in implementation code
 *  4. No family-scoped table access outside packages/**
 *  5. Accounts narrow access + no wechat_openid leak
 *  6. Scope guard: no forbidden directories or modules
 */

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;

const SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', '.workbuddy', '.specify', '.codeartsdoer',
  '.github', 'tests/evidence', 'Docs', 'specs',
]);
const SKIP_FILES = new Set([
  '.DS_Store', 'package-lock.json', 'bun.lock', 'bun.lockb',
  'guard-static.mjs',
]);

const CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs']);
const ALL_SCAN_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.sql', '.yml', '.yaml',
]);

let violations = [];

function scanDir(dir, callback, extensions) {
  let entries;
  try { entries = readdirSync(dir); } catch { return; }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry) || SKIP_FILES.has(entry)) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      scanDir(full, callback, extensions);
    } else {
      const ext = entry.slice(entry.lastIndexOf('.'));
      if ((extensions ?? ALL_SCAN_EXTENSIONS).has(ext)) {
        callback(full);
      }
    }
  }
}

function getRelPath(full) {
  return relative(ROOT, full);
}

function isComment(line) {
  const t = line.trim();
  return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('#');
}

function addViolation(rule, file, line, message) {
  violations.push({ rule, file, line, message });
}

// ─── Rule 1: No drizzle-kit push ───
scanDir(ROOT, (file) => {
  const content = readFileSync(file, 'utf-8');
  content.split('\n').forEach((line, i) => {
    if (/drizzle-kit\s+push/.test(line) && !isComment(line)) {
      addViolation('R1-no-drizzle-push', getRelPath(file), i + 1,
        'drizzle-kit push is forbidden; use reviewed migrations only');
    }
  });
});

// ─── Rule 2: No sql.raw with family/person/purpose ───
scanDir(ROOT, (file) => {
  const content = readFileSync(file, 'utf-8');
  content.split('\n').forEach((line, i) => {
    if (/sql\.raw/.test(line) && /family|person|purpose/i.test(line) && !isComment(line)) {
      addViolation('R2-no-sql-raw-concat', getRelPath(file), i + 1,
        'sql.raw must not concatenate family/person/purpose identifiers');
    }
  });
});

// ─── Rule 3: No password/secret literals ───
scanDir(ROOT, (file) => {
  const relPath = getRelPath(file);
  if (relPath.endsWith('.env.example')) return;
  if (relPath.startsWith('tests/')) return; // test fixtures may use test secrets
  const content = readFileSync(file, 'utf-8');
  content.split('\n').forEach((line, i) => {
    if (isComment(line)) return;
    const secretMatch = line.match(
      /(?:password|passwd|secret|pepper|token|app_secret)\s*[:=]\s*["']([^"']{4,})["']/i
    );
    if (secretMatch) {
      const value = secretMatch[1];
      if (!/^(placeholder|changeme|xxx|your[-_]|<.*>|\$\{|process\.env|a{16,}|b{16,}|test[-_])/i.test(value)) {
        addViolation('R3-no-secret-literal', relPath, i + 1,
          `Possible secret literal: ${secretMatch[0].replace(/["']([^"']+)["']/, '"***"')}`);
      }
    }
  });
});

// ─── Rule 4: No family-scoped table access in apps/ outside packages ───
const FAMILY_TABLES = [
  'families', 'family_members', 'guardian_consent_requests', 'consent_records',
  'person_compliance_profiles', 'person_profile_values', 'business_audit_events',
  'cases', 'case_events', 'staff_assignments', 'goals',
  'derived_memories', 'memory_source_links',
];

scanDir(ROOT, (file) => {
  const relPath = getRelPath(file);
  if (!relPath.startsWith('apps/')) return;
  if (!CODE_EXTENSIONS.has(relPath.slice(relPath.lastIndexOf('.')))) return;

  const content = readFileSync(file, 'utf-8');
  content.split('\n').forEach((line, i) => {
    if (isComment(line)) return;
    if (/^\s*import\s/.test(line)) return; // skip import statements
    for (const table of FAMILY_TABLES) {
      const regex = new RegExp(`\\b${table}\\b`, 'i');
      if (regex.test(line) && /(?:FROM|INTO|UPDATE|JOIN|TABLE)\s+/i.test(line)) {
        addViolation('R4-family-table-access', relPath, i + 1,
          `Family table '${table}' accessed in apps/ (use packages/ for data access)`);
      }
    }
  });
}, CODE_EXTENSIONS);

// ─── Rule 5: Accounts narrow access + wechat_openid leak ───
scanDir(ROOT, (file) => {
  const relPath = getRelPath(file);
  const content = readFileSync(file, 'utf-8');
  content.split('\n').forEach((line, i) => {
    // 5a: wechat_openid must not appear outside allowed locations
    if (/wechat_openid/.test(line)) {
      const isAllowed =
        relPath.startsWith('db/') ||
        relPath.startsWith('tests/') ||
        relPath.startsWith('scripts/') ||
        relPath.includes('/auth/') ||
        /(^|\/)auth\.(ts|js)$/.test(relPath) || // auth module files
        relPath.includes('env') ||
        relPath.endsWith('.yaml') ||
        relPath.endsWith('.yml') ||
        isComment(line);
      if (!isAllowed) {
        addViolation('R5-wechat-openid-leak', relPath, i + 1,
          'wechat_openid must not appear outside auth/db/tests');
      }
    }
    // 5b: non-auth commands/routes must not access accounts table
    if ((relPath.includes('/commands/') || relPath.includes('/routes/')) &&
        !relPath.includes('/auth/') &&
        !/(^|\/)auth\.(ts|js)$/.test(relPath)) {
      if (/\baccounts\b/.test(line) && /(?:FROM|INTO|UPDATE|SELECT)\s+/i.test(line)) {
        addViolation('R5-accounts-narrow-access', relPath, i + 1,
          'Non-auth commands/routes must not directly access accounts table');
      }
    }
  });
});

// ─── Rule 6: Scope guard ───
// Forbidden tables that remain out of scope after Slice 12 Assessment Runtime.
// `case_participants` (Slice 4) and `scene_node_states` / `scene_artifacts`
// (Slice 12) are explicit reviewed owners. Parallel Assessment fact stores and
// future-slice business tables remain forbidden.
const FORBIDDEN_TABLE_PATTERNS = [
  'participation_invites',
  'evidence_items',

  'assessments',
  'assessment_answers',
  'safety_states',
  'intervention_instances',
  'plan_versions',
  'plan_version_interventions',
  'tasks',
  'checkins',
  'reviews',
  'caregiver_case_review_proofs',
  'case_followup_schedules',
  'notifications',
  'notification_attempts',
  'ai_runs',
  'memory_[a-z0-9_]*',
  'derived_memor[a-z0-9_]*',
  'data_requests',
  'support_resources',
  'referrals',
];
const FORBIDDEN_TABLE_NAME = FORBIDDEN_TABLE_PATTERNS.join('|');

// A quoted or bare SQL identifier, optionally quoted schema-qualified.
const SQL_IDENT = '["\'`]?[A-Za-z_][A-Za-z0-9_]*["\'`]?';

// Whole-file DDL match: PostgreSQL allows the keywords, the schema qualifier
// and the table name to be separated by newlines, tabs and comments, so the
// regex must run on normalized content with `\s+` separators.
const FORBIDDEN_CREATE_TABLE = new RegExp(
  `\\bCREATE\\s+(?:UNLOGGED\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?` +
    `(?:${SQL_IDENT}\\s*\\.\\s*)?["'\`]?(${FORBIDDEN_TABLE_NAME})["'\`]?`,
  'gi'
);
const FORBIDDEN_PGTABLE = new RegExp(
  `pgTable\\s*\\(\\s*["'\`](${FORBIDDEN_TABLE_NAME})["'\`]`,
  'gi'
);

/**
 * Minimal SQL lexical normalizer used only for the scope guard.
 *
 * It is NOT a SQL parser: it walks the file once and produces a same-length
 * string where non-code regions are blanked (newlines preserved so reported
 * line numbers stay meaningful):
 *   - line comments      `-- …`                 → blanks
 *   - block comments     `/* … *\/`, nested     → blanks (depth counter)
 *   - single-quoted text `'…'`, `''` escape     → blanks (never DDL)
 *   - dollar-quoted text `$$…$$`, `$tag$…$tag$` → blanks (never DDL)
 *   - double-quoted identifiers `"…"`            → preserved (they ARE names)
 *
 * PostgreSQL allows nested block comments, so a boolean flag would end the
 * comment at the first `*\/` and let the rest of the statement leak through.
 */
function normalizeSql(content) {
  let out = '';
  let i = 0;
  let blockDepth = 0;
  let inLineComment = false;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let dollarTag = null;

  const blank = (ch) => (ch === '\n' ? '\n' : ' ');

  while (i < content.length) {
    const ch = content[i];
    const next = content[i + 1];

    if (blockDepth > 0) {
      if (ch === '/' && next === '*') {
        blockDepth += 1;
        out += '  ';
        i += 2;
        continue;
      }
      if (ch === '*' && next === '/') {
        blockDepth -= 1;
        out += '  ';
        i += 2;
        continue;
      }
      out += blank(ch);
      i += 1;
      continue;
    }

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        out += '\n';
      } else {
        out += ' ';
      }
      i += 1;
      continue;
    }

    if (dollarTag !== null) {
      if (content.startsWith(dollarTag, i)) {
        out += ' '.repeat(dollarTag.length);
        i += dollarTag.length;
        dollarTag = null;
        continue;
      }
      out += blank(ch);
      i += 1;
      continue;
    }

    if (inSingleQuote) {
      if (ch === "'" && next === "'") {
        out += '  ';
        i += 2;
        continue;
      }
      if (ch === "'") {
        inSingleQuote = false;
        out += ' ';
        i += 1;
        continue;
      }
      out += blank(ch);
      i += 1;
      continue;
    }

    if (inDoubleQuote) {
      if (ch === '"' && next === '"') {
        out += '""';
        i += 2;
        continue;
      }
      if (ch === '"') {
        inDoubleQuote = false;
      }
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '-' && next === '-') {
      inLineComment = true;
      out += '  ';
      i += 2;
      continue;
    }
    if (ch === '/' && next === '*') {
      blockDepth = 1;
      out += '  ';
      i += 2;
      continue;
    }
    if (ch === "'") {
      inSingleQuote = true;
      out += ' ';
      i += 1;
      continue;
    }
    if (ch === '"') {
      inDoubleQuote = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '$') {
      const tagMatch = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(content.slice(i));
      if (tagMatch) {
        dollarTag = tagMatch[0];
        out += ' '.repeat(dollarTag.length);
        i += dollarTag.length;
        continue;
      }
    }

    out += ch;
    i += 1;
  }

  return out;
}

function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

const FORBIDDEN_PATHS = [
  'apps/miniprogram',
  'apps/operations',
  'packages/ai',
  'packages/rag',
  'packages/memory',
  'packages/notifications',
];

for (const p of FORBIDDEN_PATHS) {
  if (existsSync(join(ROOT, p))) {
    addViolation('R6-scope-guard', p, 0,
      `Forbidden path exists: ${p} (not in Slice 001 scope)`);
  }
}

// Phase 4 admits these declarations only in its registered draft migration.
// Keep the names in the forbidden pattern list for all other declarations.
const PHASE4_DRAFT_MIGRATION = 'db/migrations/045_phase4_caregiver_action_plan.sql';
const PHASE4_DRAFT_TABLE = /^CREATE\s+TABLE\s+(?:intervention_instances|plan_versions)\s*\(/i;
const PHASE4_EXECUTION_MIGRATION = 'db/migrations/053_phase4_caregiver_plan_execution.sql';
const PHASE4_BOUNDARY_MIGRATION = 'db/migrations/056_phase4_caregiver_plan_boundary.sql';
const PHASE4_BOUNDARY_TABLE = /^CREATE\s+TABLE\s+plan_version_interventions\s*\(/i;
const PHASE4_EXECUTION_TABLE = /^CREATE\s+TABLE\s+(?:tasks|case_followup_schedules)\s*\(/i;
const PHASE4_CHECKIN_MIGRATION = 'db/migrations/054_phase4_caregiver_checkin.sql';
const PHASE4_CHECKIN_TABLE = /^CREATE\s+TABLE\s+checkins\s*\(/i;
const PHASE4_REVIEW_MIGRATION = 'db/migrations/073_phase4_caregiver_case_review.sql';
const PHASE4_REVIEW_TABLE = /^CREATE\s+TABLE\s+(?:reviews|app\s*\.\s*caregiver_case_review_proofs)\s*\(/i;
const DIALOGUE_RUN_MIGRATION = 'db/migrations/070_dialogue_run_ingress.sql';
const DIALOGUE_RUN_TABLE = /^CREATE\s+TABLE\s+public\s*\.\s*ai_runs\s*\(/i;
const DIALOGUE_RUN_SCHEMA = 'db/schema/index.ts';
const DATA_REQUEST_MIGRATION = 'db/migrations/089_data_rights_request_intake.sql';
const DATA_REQUEST_SCHEMA = 'packages/domain/src/data-request-schema.ts';
const DATA_REQUEST_TABLE = /^CREATE\s+TABLE\s+public\.data_requests\s*\(/i;

const REFERRAL_MIGRATION = 'db/migrations/079_referral_foundation.sql';
const REFERRAL_SCHEMA = 'packages/domain/src/referral-schema.ts';
const REFERRAL_TABLES = new Set(['support_resources', 'referrals']);

// Slice 34 Group A owns exactly two derived-Memory tables. Only the reviewed
// migration may declare them physically, and only the reviewed typed schema may
// declare them via pgTable(). Every other memory/derived declaration and path
// stays rejected; re-export from db/schema is not a declaration.
const FAMILY_MEMORY_MIGRATION = 'db/migrations/078_family_memory_foundation.sql';
const FAMILY_MEMORY_SQL_TABLE =
  /^CREATE\s+TABLE\s+public\s*\.\s*(?:derived_memories|memory_source_links)\s*\(/i;
const FAMILY_MEMORY_SCHEMA = 'packages/domain/src/family-memory-schema.ts';
const FAMILY_MEMORY_TABLE_NAMES = new Set(['derived_memories', 'memory_source_links']);

scanDir(join(ROOT, 'db'), (file) => {
  const relPath = getRelPath(file);
  const raw = readFileSync(file, 'utf-8');
  const normalized = normalizeSql(raw);

  for (const match of normalized.matchAll(FORBIDDEN_CREATE_TABLE)) {
    const offset = match.index ?? 0;
    if (relPath === PHASE4_DRAFT_MIGRATION && PHASE4_DRAFT_TABLE.test(normalized.slice(offset))) continue;
    if (relPath === PHASE4_EXECUTION_MIGRATION && PHASE4_EXECUTION_TABLE.test(normalized.slice(offset))) continue;
    if (relPath === PHASE4_BOUNDARY_MIGRATION && PHASE4_BOUNDARY_TABLE.test(normalized.slice(offset))) continue;
    if (relPath === PHASE4_CHECKIN_MIGRATION && PHASE4_CHECKIN_TABLE.test(normalized.slice(offset))) continue;
    if (relPath === PHASE4_REVIEW_MIGRATION && PHASE4_REVIEW_TABLE.test(normalized.slice(offset))) continue;
    if (relPath === DIALOGUE_RUN_MIGRATION && DIALOGUE_RUN_TABLE.test(normalized.slice(offset))) continue;
    if (relPath === DATA_REQUEST_MIGRATION && DATA_REQUEST_TABLE.test(normalized.slice(offset))) continue;
    if (relPath === REFERRAL_MIGRATION && REFERRAL_TABLES.has(match[1].toLowerCase())) continue;
    if (relPath === FAMILY_MEMORY_MIGRATION && FAMILY_MEMORY_SQL_TABLE.test(normalized.slice(offset))) continue;
    addViolation('R6-scope-guard', relPath, lineOf(normalized, offset),
      `Forbidden out-of-scope table definition: ${match[1]}`);
  }
  // pgTable() takes the table name as a string literal, which the normalizer
  // intentionally blanks for DDL matching; scan the raw text for it instead.
  for (const match of raw.matchAll(FORBIDDEN_PGTABLE)) {
    if (relPath === DIALOGUE_RUN_SCHEMA && match[1].toLowerCase() === 'ai_runs') continue;
    addViolation('R6-scope-guard', relPath, lineOf(raw, match.index ?? 0),
      `Forbidden out-of-scope table declared via pgTable: ${match[1]}`);
  }
});

const REFERRAL_PGTABLE = /\bpgTable\s*\(\s*['"](support_resources|referrals)['"]/gi;
const REFERRAL_SQL_ACCESS = /\b(?:FROM|JOIN|INTO|UPDATE|TRUNCATE(?:\s+TABLE)?)\s+(?:public\s*\.\s*)?["`]?(support_resources|referrals)\b/gi;
scanDir(ROOT, (file) => {
  const relPath = getRelPath(file);
  if (!/^(?:apps|packages)\//.test(relPath)) return;
  const raw = readFileSync(file, 'utf-8');
  if (relPath !== REFERRAL_SCHEMA) {
    for (const match of raw.matchAll(REFERRAL_PGTABLE)) {
      addViolation('R6-scope-guard', relPath, lineOf(raw, match.index ?? 0),
        `Referral table declared outside its schema owner: ${match[1]}`);
    }
  }
  if (relPath !== 'packages/domain/src/referral.ts') {
    for (const match of raw.matchAll(REFERRAL_SQL_ACCESS)) {
      if (isComment(raw.split('\n')[lineOf(raw, match.index ?? 0) - 1])) continue;
      addViolation('R6-scope-guard', relPath, lineOf(raw, match.index ?? 0),
        `Direct Referral table access outside its domain owner: ${match[1]}`);
    }
  }
}, CODE_EXTENSIONS);

const DATA_REQUEST_SQL_ACCESS = /\b(?:FROM|JOIN|INTO|UPDATE|TRUNCATE(?:\s+TABLE)?)\s+(?:public\s*\.\s*)?["'`]?data_requests\b/gi;
scanDir(ROOT, (file) => {
  const relPath = getRelPath(file);
  if (!/^(?:apps|packages)\//.test(relPath)) return;
  const raw = readFileSync(file, 'utf-8');
  const standaloneSql = relPath.endsWith('.sql');
  const ddl = standaloneSql ? normalizeSql(raw) : raw;
  for (const match of ddl.matchAll(FORBIDDEN_CREATE_TABLE)) {
    const offset = match.index ?? 0;
    if (match[1].toLowerCase() !== 'data_requests' || /[\w$]/.test(ddl[offset + match[0].length] ?? '')) continue;
    addViolation('R6-scope-guard', relPath, lineOf(ddl, offset),
      'Data request SQL declaration belongs only to migration 089');
  }
  if (standaloneSql) return;
  if (relPath.startsWith('apps/')) {
    for (const match of raw.matchAll(FORBIDDEN_PGTABLE)) {
      if (match[1].toLowerCase() !== 'data_requests') continue;
      addViolation('R6-scope-guard', relPath, lineOf(raw, match.index ?? 0),
        'Data request declaration belongs only to its domain schema');
    }
  }
  if (relPath !== 'packages/domain/src/data-requests.ts') {
    for (const match of raw.matchAll(DATA_REQUEST_SQL_ACCESS)) {
      if (isComment(raw.split('\n')[lineOf(raw, match.index ?? 0) - 1])) continue;
      addViolation('R6-scope-guard', relPath, lineOf(raw, match.index ?? 0),
        'Data request SQL access belongs only to its domain owner');
    }
  }
}, new Set([...CODE_EXTENSIONS, '.sql']));

// Typed declarations outside db/ are scanned too: the reviewed family-memory
// and Referral schemas are the only files allowed to declare their tables.
scanDir(join(ROOT, 'packages'), (file) => {
  const relPath = getRelPath(file);
  if (!CODE_EXTENSIONS.has(relPath.slice(relPath.lastIndexOf('.')))) return;
  const raw = readFileSync(file, 'utf-8');
  for (const match of raw.matchAll(FORBIDDEN_PGTABLE)) {
    if (
      relPath === FAMILY_MEMORY_SCHEMA &&
      FAMILY_MEMORY_TABLE_NAMES.has(match[1].toLowerCase())
    ) continue;
    if (relPath === DATA_REQUEST_SCHEMA && match[1].toLowerCase() === 'data_requests') continue;
    if (relPath === REFERRAL_SCHEMA && REFERRAL_TABLES.has(match[1].toLowerCase())) continue;
    addViolation('R6-scope-guard', relPath, lineOf(raw, match.index ?? 0),
      `Forbidden out-of-scope table declared via pgTable: ${match[1]}`);
  }
});

// ─── Rule 7: Slice 9 — unique Safety entry/exit ───
// EnterSafetyHold is the only formal production path INTO SAFETY_HOLD;
// ResolveRisk is the only formal production path OUT of it. Every Case status
// write must go through the one reviewed transition primitive.

const SAFETY_TRANSITION_FILE = 'packages/domain/src/safety/case-transition.ts';
const SAFETY_COMMAND_FILES = new Set([
  'apps/server/api/src/safety/enter-safety-hold.ts',
  'apps/server/api/src/safety/resolve-risk.ts',
]);

function checkSafetyUniqueEntry(relPath, content, report) {
  // Test fixtures may construct state directly; production may not.
  if (relPath.startsWith('tests/')) return;

  content.split('\n').forEach((line, i) => {
    if (isComment(line)) return;

    if (relPath !== SAFETY_TRANSITION_FILE) {
      if (/\bUPDATE\s+cases\b/i.test(line) && /\bstatus\s*=/i.test(line)) {
        report('R7-safety-unique-entry', relPath, i + 1,
          'Direct SQL status write on cases outside the reviewed Safety transition');
      }
      if (/\.update\(\s*cases\s*\)/.test(line)) {
        report('R7-safety-unique-entry', relPath, i + 1,
          'Drizzle cases UPDATE outside the reviewed Safety transition');
      }
      if (
        !SAFETY_COMMAND_FILES.has(relPath) &&
        /status\s*:\s*'SAFETY_HOLD'/.test(line)
      ) {
        report('R7-safety-unique-entry', relPath, i + 1,
          'SAFETY_HOLD may only be written by EnterSafetyHold');
      }
    }

    if (
      /transitionCaseStatus\s*\(/.test(line) &&
      relPath !== SAFETY_TRANSITION_FILE &&
      !SAFETY_COMMAND_FILES.has(relPath) &&
      !relPath.startsWith('tests/')
    ) {
      report('R7-safety-unique-entry', relPath, i + 1,
        'transitionCaseStatus called outside EnterSafetyHold / ResolveRisk');
    }
  });
}

// ─── Rule 8: Slice 9 — executable scope negatives ───
const FORBIDDEN_SAFETY_IMPORTS = [
  'guardrails',
  'dashscope',
  'openai',
  'anthropic',
  'ollama',
  'langchain',
  '@alicloud',
  'risk_review',
  'support_resources',
  'referral',
  'staff_queue',
];

const ADMITTED_OPENAI_COMPAT_IMPORTER = 'apps/server/api/src/ai/task-runtime/execute.ts';
const REFERRAL_IMPORTS = new Map([
  ['apps/server/api/src/app.ts', new Set(['./routes/referrals.js'])],
  ['apps/server/api/src/openapi-spec.ts', new Set(['../../../../packages/contracts/src/referral-schemas.js'])],
  ['apps/server/api/src/routes/referrals.ts', new Set(['../services/referrals.js', '../../../../../packages/contracts/src/referral-schemas.js'])],
  ['apps/server/api/src/services/referrals.ts', new Set(['../../../../../packages/contracts/src/referral-schemas.js'])],
  ['db/schema/index.ts', new Set(['../../packages/domain/src/referral-schema.js'])],
  ['packages/domain/src/index.ts', new Set(['./referral.js', './referral-schema.js'])],
  ['packages/domain/src/referral.ts', new Set(['./referral-schema.js'])],
  ['tests/architecture/referral-boundary.test.ts', new Set(['./referral.js'])],
  ['tests/db/referral.test.ts', new Set(['../support/referral-source.js'])],
  ['tests/domain/referral.test.ts', new Set(['../../packages/domain/src/referral.js', '../../packages/domain/src/referral-schema.js'])],
  ['tests/integration/referral.test.ts', new Set(['../support/referral-source.js', '../../apps/server/api/src/services/referrals.js'])],
  ['tests/integration/referral-openapi.test.ts', new Set(['../../packages/contracts/src/referral-schemas.js'])],
]);

// SH01 is the sole reviewed administrative GET exception; an exact source
// registration is not permission to register another method or another path.
const SH01_OWNER = 'apps/server/api/src/staff-authority/routes.ts';
const SH01_GET_LINE = "  app.get('/api/v1/staff/cases/:caseId/safety/current-hold', {";
const SH01_NO_HEAD = '    exposeHeadRoute: false,';

function checkSafetyScopeNegatives(relPath, content, report) {
  if (!/\.(ts|tsx|js|mjs|cjs)$/.test(relPath)) return;

  const lines=content.split('\n');
  const exactCount=lines.filter(line=>line===SH01_GET_LINE).length;
  lines.forEach((line, i) => {
    if (isComment(line)) return;
    const importMatch = /from\s+['"]([^'"]+)['"]/.exec(line);
    if (importMatch) {
      const rawSpecifier = importMatch[1];
      const specifier = rawSpecifier.toLowerCase();
      const isAdmittedCompatImport =
        relPath === ADMITTED_OPENAI_COMPAT_IMPORTER &&
        rawSpecifier === '@ai-sdk/openai-compatible';
      for (const forbidden of FORBIDDEN_SAFETY_IMPORTS) {
        if (forbidden === 'openai' && isAdmittedCompatImport) continue;
        if (forbidden === 'referral' && REFERRAL_IMPORTS.get(relPath)?.has(rawSpecifier)) continue;
        if (specifier.includes(forbidden)) {
          report('R8-safety-scope', relPath, i + 1,
            `Forbidden Safety-adjacent dependency: ${forbidden}`);
        }
      }
    }

    // Preserve the original public Safety route prohibition and include HEAD
    // and the other direct Fastify method spellings. Real onRoute enumeration
    // independently rejects all other actual registrations, including aliases.
    if (
      relPath.startsWith('apps/') &&
      /\b(app|server)\.(get|post|put|patch|delete|head|options|all|trace|connect)\s*(?:<[^>]*>)?\s*\(\s*['"`][^'"`]*(safety|enter-hold|resolve-risk)/i.test(line)
    ) {
      const admittedSH01 = relPath===SH01_OWNER && exactCount===1 &&
        line===SH01_GET_LINE && lines[i+1]===SH01_NO_HEAD;
      if (!admittedSH01) {
        report('R8-safety-scope', relPath, i + 1,
          'Public Safety mutation route registered (Slice 9 forbids it)');
      }
    }
  });
}

function runSafetyRules() {
  scanDir(ROOT, (file) => {
    const relPath = getRelPath(file);
    if (!CODE_EXTENSIONS.has(relPath.slice(relPath.lastIndexOf('.')))) return;
    const content = readFileSync(file, 'utf-8');
    checkSafetyUniqueEntry(relPath, content, (rule, f, line, message) =>
      addViolation(rule, f, line, message)
    );
    checkSafetyScopeNegatives(relPath, content, (rule, f, line, message) =>
      addViolation(rule, f, line, message)
    );
  }, CODE_EXTENSIONS);
}

runSafetyRules();

// ─── Rule 9: Slice 10 — compliance feature-policy scope negatives ───
// Narrow mechanical negatives. They forbid shipping a policy product or a
// later-phase runtime, without forbidding future Scene-owned descriptor
// registration (which enters only as data).
const FORBIDDEN_COMPLIANCE_TABLES = [
  'interaction_usage_sessions',
  'usage_sessions',
  'compliance_release_evidence',
  'pipia_assessments',
  'pipia_reviews',
  'feature_policy_admin_users',
  'compliance_policy_reviews',
];
const FORBIDDEN_COMPLIANCE_TABLE_NAME = FORBIDDEN_COMPLIANCE_TABLES.join('|');
const FORBIDDEN_COMPLIANCE_CREATE_TABLE = new RegExp(
  `\\bCREATE\\s+(?:UNLOGGED\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?` +
    `(?:${SQL_IDENT}\\s*\\.\\s*)?["'\`]?(${FORBIDDEN_COMPLIANCE_TABLE_NAME})["'\`]?`,
  'gi'
);
const FORBIDDEN_COMPLIANCE_PGTABLE = new RegExp(
  `pgTable\\s*\\(\\s*["'\`](${FORBIDDEN_COMPLIANCE_TABLE_NAME})["'\`]`,
  'gi'
);

function checkComplianceScopeNegatives(relPath, content, report) {
  content.split('\n').forEach((line, i) => {
    if (isComment(line)) return;

    if (
      relPath.startsWith('apps/') &&
      /\b(app|server)\.(get|post|put|patch|delete)\s*\(\s*['"`][^'"`]*(?:feature-polic|compliance-polic|\/polic(?:y|ies))/i.test(line)
    ) {
      report('R9-compliance-scope', relPath, i + 1,
        'Public compliance policy route registered (Slice 10 forbids it)');
    }

    if (
      relPath.startsWith('apps/server/api/src/routes/') &&
      /\bfeatureCode\b|\bfeature_code\b/.test(line)
    ) {
      report('R9-compliance-scope', relPath, i + 1,
        'Client route must not accept a feature code as policy authority');
    }

    if (
      relPath.startsWith('packages/compliance/src/') &&
      /===\s*['"](?:A4003|DIGITAL_USE_[A-Z0-9_]*)['"]/.test(line)
    ) {
      report('R9-compliance-scope', relPath, i + 1,
        'Scene-specific product branch in Common Core compliance evaluator');
    }
  });

  if (relPath.startsWith('db/')) {
    const normalized = normalizeSql(content);
    for (const match of normalized.matchAll(FORBIDDEN_COMPLIANCE_CREATE_TABLE)) {
      report('R9-compliance-scope', relPath, lineOf(normalized, match.index ?? 0),
        `Forbidden later-phase table definition: ${match[1]}`);
    }
  }

  if (relPath.startsWith('packages/') && content.includes('pgTable')) {
    for (const match of content.matchAll(FORBIDDEN_COMPLIANCE_PGTABLE)) {
      report('R9-compliance-scope', relPath, lineOf(content, match.index ?? 0),
        `Forbidden later-phase table declared via pgTable: ${match[1]}`);
    }
  }
}

function runComplianceRules() {
  scanDir(ROOT, (file) => {
    const relPath = getRelPath(file);
    if (!CODE_EXTENSIONS.has(relPath.slice(relPath.lastIndexOf('.')))) return;
    const content = readFileSync(file, 'utf-8');
    checkComplianceScopeNegatives(relPath, content, (rule, f, line, message) =>
      addViolation(rule, f, line, message)
    );
  }, CODE_EXTENSIONS);
}

runComplianceRules();

// ─── Rule 10: Slice 11 — Digital Use Scene foundation architecture ───
const DIGITAL_USE_SCENE_ROOT = 'packages/scenes/digital-use/';
const DIGITAL_USE_MANIFEST = `${DIGITAL_USE_SCENE_ROOT}node-manifest.ts`;
const DIGITAL_USE_ROUTING = `${DIGITAL_USE_SCENE_ROOT}routing.ts`;

function checkSceneFoundationFile(relPath, content, report) {
  const isProduction = relPath.startsWith('apps/') || relPath.startsWith('packages/');

  if (
    isProduction &&
    /tests[\\/]+fixtures[\\/]+digital-use|tests\/fixtures\/digital-use/.test(content)
  ) {
    report('R10-scenes-single-truth', relPath, 1,
      'Production code must never import/reference the Digital Use canonical test snapshot');
  }

  if (isProduction && relPath !== DIGITAL_USE_MANIFEST) {
    const literalRegistryShape =
      /nodeCode\s*:\s*['"][A0-9]/.test(content) &&
      /sourceNodeCode\s*:\s*['"][A0-9]/.test(content) &&
      /allowedNext\s*:\s*\[/.test(content);
    if (literalRegistryShape) {
      report('R10-scenes-single-truth', relPath, 1,
        'Second registry-shaped Digital Use node table detected outside node-manifest.ts');
    }
  }

  if (!relPath.startsWith(DIGITAL_USE_SCENE_ROOT)) return;

  if (/node[-_]registry\.(?:ts|tsx|js|mjs|cjs)$/i.test(relPath)) {
    report('R10-scenes-single-truth', relPath, 1,
      'node-registry is forbidden; node-manifest.ts is the only production node truth');
  }

  if (relPath === DIGITAL_USE_MANIFEST) {
    content.split('\n').forEach((line, i) => {
      if (isComment(line)) return;
      if (/\bArray\.from\b|\bnew\s+Array\b|\.fill\s*\(|\bfor\s*\(|\bwhile\s*\(/.test(line)) {
        report('R10-scenes-numeric-generation', relPath, i + 1,
          'Manifest identities must be explicit; range/loop generation is forbidden');
      }
      if (/parseInt\s*\([^)]*node|Number\s*\([^)]*node|\+\s*1\b/.test(line)) {
        report('R10-scenes-numeric-generation', relPath, i + 1,
          'Numeric next-node inference is forbidden');
      }
    });
  }

  if (relPath === DIGITAL_USE_ROUTING) {
    let importsManifest = false;
    content.split('\n').forEach((line, i) => {
      if (isComment(line)) return;
      const importMatch = /from\s+['"]([^'"]+)['"]/.exec(line);
      if (importMatch) {
        const specifier = importMatch[1].toLowerCase();
        if (specifier === './node-manifest.js' || specifier === './node-manifest') {
          importsManifest = true;
        }
        if (
          /(^|\/)(?:pg|fastify|xstate|axios|undici)(?:$|\/)|openai|anthropic|langchain|rag|provider|model|\/db(?:\/|$)|database/.test(specifier)
        ) {
          report('R10-scenes-routing-purity', relPath, i + 1,
            `Forbidden deterministic-routing dependency: ${importMatch[1]}`);
        }
      }
      if (/\bfetch\s*\(/.test(line)) {
        report('R10-scenes-routing-purity', relPath, i + 1,
          'Network fetch is forbidden in deterministic routing');
      }
    });
    if (!importsManifest) {
      report('R10-scenes-single-truth', relPath, 1,
        'routing.ts must consume node-manifest.ts instead of a second route table');
    }
  }
}

function runSceneFoundationRules() {
  const manifestPaths = [];
  scanDir(join(ROOT, 'packages', 'scenes'), (file) => {
    const relPath = getRelPath(file);
    if (!CODE_EXTENSIONS.has(relPath.slice(relPath.lastIndexOf('.')))) return;
    if (relPath.endsWith('/node-manifest.ts') || relPath === 'packages/scenes/node-manifest.ts') {
      manifestPaths.push(relPath);
    }
  }, CODE_EXTENSIONS);

  if (manifestPaths.length !== 1 || manifestPaths[0] !== DIGITAL_USE_MANIFEST) {
    addViolation('R10-scenes-single-truth', 'packages/scenes', 0,
      `Expected exactly one Digital Use production node-manifest.ts at ${DIGITAL_USE_MANIFEST}; found ${manifestPaths.join(', ') || 'none'}`);
  }

  scanDir(ROOT, (file) => {
    const relPath = getRelPath(file);
    if (!CODE_EXTENSIONS.has(relPath.slice(relPath.lastIndexOf('.')))) return;
    checkSceneFoundationFile(relPath, readFileSync(file, 'utf-8'), (rule, f, line, message) =>
      addViolation(rule, f, line, message)
    );
  }, CODE_EXTENSIONS);
}

runSceneFoundationRules();


// ─── Rule 11: Slice 12 — Assessment runtime owner boundaries ───
const ASSESSMENT_SERVICE_ROOT = 'apps/server/api/src/services/';
const ASSESSMENT_RUNTIME_FILES = new Set([
  'apps/server/api/src/services/digital-use-assessment.ts',
  'apps/server/api/src/services/digital-use-node-response.ts',
  'apps/server/api/src/services/digital-use-node-semantics.ts',
  'apps/server/api/src/services/digital-use-triage-evidence.ts',
  'apps/server/api/src/services/digital-use-problem-formulation.ts',
  'packages/scenes/digital-use/integrated-triage.ts',
]);

function checkAssessmentRuntimeBoundaries(relPath, content, report) {
  const isProduction = relPath.startsWith('apps/') || relPath.startsWith('packages/');
  if (!isProduction) return;

  if (
    /(?:assessment[-_]router|slice12[-_]node[-_]manifest|assessment[-_]node[-_]manifest)\.(?:ts|tsx|js|mjs|cjs)$/i.test(relPath)
  ) {
    report(
      'R11-assessment-single-owner',
      relPath,
      1,
      'Slice 12 must consume the Slice 11 manifest/router; parallel Assessment routing files are forbidden'
    );
  }

  const isAssessmentRuntime =
    ASSESSMENT_RUNTIME_FILES.has(relPath) ||
    (
      relPath.startsWith(ASSESSMENT_SERVICE_ROOT) &&
      /digital-use[^/]*\.(?:ts|tsx|js|mjs|cjs)$/i.test(relPath)
    );
  if (!isAssessmentRuntime) return;

  content.split('\n').forEach((line, i) => {
    if (isComment(line)) return;
    const importMatch = /from\s+['"]([^'"]+)['"]/.exec(line);
    if (importMatch) {
      const specifier = importMatch[1].toLowerCase();
      if (
        /openai|anthropic|langchain|@xiaoshuyin\/(?:ai|rag|memory)|(^|\/)xstate(?:$|\/)/.test(specifier)
      ) {
        report(
          'R11-assessment-no-model-truth',
          relPath,
          i + 1,
          `Forbidden model/workflow dependency in Assessment runtime: ${importMatch[1]}`
        );
      }
      if (/pg-boss|@xiaoshuyin\/notifications?/.test(specifier)) {
        report(
          'R11-assessment-no-scheduler',
          relPath,
          i + 1,
          `Forbidden scheduler/notification dependency in Slice 12: ${importMatch[1]}`
        );
      }
    }
    if (/\bfetch\s*\(/.test(line) && relPath.endsWith('integrated-triage.ts')) {
      report(
        'R11-assessment-no-model-truth',
        relPath,
        i + 1,
        'Network access is forbidden in Integrated Triage'
      );
    }
  });

  const directPfSql =
    /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+problem_formulations\b/i;
  const pfMatch = directPfSql.exec(content);
  if (pfMatch) {
    report(
      'R11-assessment-problem-formulation-owner',
      relPath,
      lineOf(content, pfMatch.index),
      'Slice 12 must use the Slice 8 Problem Formulation owner seam, never direct SQL'
    );
  }
  const schedulerSql =
    /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(?:case_followup_schedules|notifications|notification_attempts)\b/i;
  const schedulerMatch = schedulerSql.exec(content);
  if (schedulerMatch) {
    report(
      'R11-assessment-no-scheduler',
      relPath,
      lineOf(content, schedulerMatch.index),
      'Slice 12 may create follow-up basis metadata but no scheduler/notification business truth'
    );
  }

  if (
    /ensureSceneNodeAvailable\s*\([\s\S]{0,500}?nodeCode\s*:\s*['"]A3000['"]/.test(content)
  ) {
    report(
      'R11-assessment-no-a3000-runtime',
      relPath,
      1,
      'Slice 12 may expose A3000 route intent but must not materialize A3000 runtime state'
    );
  }
  if (
    /(?:getSceneNodeState|ensureSceneNodeAvailable|casCompleteSceneNodeState|casRecordSceneNodeProgress)\s*\([\s\S]{0,300}?['"]A200401['"]/.test(content)
  ) {
    report(
      'R11-assessment-marker-only',
      relPath,
      1,
      'A200401 is a record marker only and must never be a Scene node state'
    );
  }
}

function runAssessmentRuntimeRules() {
  scanDir(ROOT, (file) => {
    const relPath = getRelPath(file);
    if (!CODE_EXTENSIONS.has(relPath.slice(relPath.lastIndexOf('.')))) return;
    checkAssessmentRuntimeBoundaries(
      relPath,
      readFileSync(file, 'utf-8'),
      (rule, f, line, message) => addViolation(rule, f, line, message)
    );
  }, CODE_EXTENSIONS);
}

runAssessmentRuntimeRules();

// ─── Rule 12: Common Core Goal — single GOALS -> PLANNING writer ───
const GOAL_PHASE_WRITER = 'apps/server/api/src/services/goals.ts';

function checkGoalSinglePhaseWriter(relPath, content, report) {
  if (!(relPath.startsWith('apps/') || relPath.startsWith('packages/'))) return;
  if (relPath === GOAL_PHASE_WRITER) return;

  const patterns = [
    /advanceCasePhaseAndVersion\s*\([\s\S]{0,600}?toPhase\s*:\s*['"]PLANNING['"]/,
    /\bUPDATE\s+cases\b[\s\S]{0,300}?\bSET\s+phase\s*=\s*['"]?PLANNING['"]?/i,
    /\.update\(\s*cases\s*\)[\s\S]{0,300}?\.set\(\s*\{[^}]*phase\s*:\s*['"]PLANNING['"]/s,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(content);
    if (match) {
      report(
        'R12-goal-single-phase-writer',
        relPath,
        lineOf(content, match.index ?? 0),
        'GOALS -> PLANNING may only be written by Common Core ConfirmGoal'
      );
      return;
    }
  }
}

function runGoalRules() {
  scanDir(ROOT, (file) => {
    const relPath = getRelPath(file);
    if (!CODE_EXTENSIONS.has(relPath.slice(relPath.lastIndexOf('.')))) return;
    checkGoalSinglePhaseWriter(
      relPath,
      readFileSync(file, 'utf-8'),
      (rule, f, line, message) => addViolation(rule, f, line, message)
    );
  }, CODE_EXTENSIONS);

  const goalServicePath = join(ROOT, GOAL_PHASE_WRITER);
  if (existsSync(goalServicePath)) {
    const content = readFileSync(goalServicePath, 'utf-8');
    if (
      !content.includes("'A2010'") ||
      !content.includes("a2010.status !== 'COMPLETED'") ||
      !/fromPhase\s*:\s*['"]GOALS['"]/.test(content) ||
      !/toPhase\s*:\s*['"]PLANNING['"]/.test(content)
    ) {
      addViolation(
        'R12-goal-a2010-gate',
        GOAL_PHASE_WRITER,
        1,
        'ConfirmGoal must require A2010 COMPLETED before the sole GOALS -> PLANNING transition'
      );
    }
  }
}

runGoalRules();

// ─── Rule 17: Slice 17 Professional Knowledge production boundary ───
// Synthetic authority is test-only. Professional Knowledge production files
// must not acquire RAG/AI runtime, test-fixture imports, env-selected approval,
// or a second owner for approval/Scene/audit/idempotency/source ingestion.
const SLICE17_FORBIDDEN_OWNER_TABLES = [
  'knowledge_embeddings',
  'knowledge_chunks',
  'knowledge_package_inclusions',
  'scene_packages',
  'reviewers',
  'qualifications',
  'professional_approvals',
  'knowledge_audit_ledger',
  'knowledge_idempotency',
];

function checkProfessionalKnowledgeBoundaries(relPath, content, report) {
  const isSlice17Production =
    !relPath.startsWith('tests/') &&
    (
      relPath.includes('professional-knowledge') ||
      relPath.includes('025_professional_knowledge_foundation.sql')
    );
  if (!isSlice17Production) return;

  if (/\.(?:ts|tsx|js|mjs|cjs)$/.test(relPath)) {
    content.split('\n').forEach((line, i) => {
      if (isComment(line)) return;

      const importMatch = /from\s+['"]([^'"]+)['"]/.exec(line);
      if (importMatch) {
        const specifier = importMatch[1];
        if (/(?:^|\/)(?:tests|fixtures)(?:\/|$)/i.test(specifier)) {
          report(
            'R17-professional-knowledge-production-authority',
            relPath,
            i + 1,
            `Production Slice 17 import reaches test/fixture authority: ${specifier}`
          );
        }
        if (
          /(?:@xiaoshuyin\/(?:rag|ai)|pgvector|sparsevec|pg_jieba|promptfoo|langchain|openai|anthropic)/i.test(
            specifier
          )
        ) {
          report(
            'R17-professional-knowledge-no-rag-runtime',
            relPath,
            i + 1,
            `Forbidden Slice 18/19 or model runtime dependency: ${specifier}`
          );
        }
      }

      if (
        /process\.env[^\n]*(?:APPROV|QUALIF|SYNTHETIC|FAKE|REVIEWER)/i.test(line)
      ) {
        report(
          'R17-professional-knowledge-production-authority',
          relPath,
          i + 1,
          'Production authority must not be selectable by environment/config'
        );
      }

      if (/\bapproved\s*=\s*true\b/i.test(line)) {
        report(
          'R17-professional-knowledge-production-authority',
          relPath,
          i + 1,
          'approved=true must never manufacture Professional Approval'
        );
      }

      if (
        /\b(?:TaskModelRegistry|Context\s+Builder|AI\s+Task\s+Runtime|Jev\s+runtime|RRF|reranker|hybrid[-_ ]search)\b/i.test(
          line
        )
      ) {
        report(
          'R17-professional-knowledge-no-rag-runtime',
          relPath,
          i + 1,
          'Forbidden Slice 18/19 retrieval/model runtime in Slice 17'
        );
      }
    });
  }

  if (relPath.startsWith('db/')) {
    const normalized = normalizeSql(content);
    for (const table of SLICE17_FORBIDDEN_OWNER_TABLES) {
      const pattern = new RegExp(
        `\\bCREATE\\s+(?:UNLOGGED\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(?:${SQL_IDENT}\\s*\\.\\s*)?[\"']?${table}[\"']?\\b`,
        'i'
      );
      const match = pattern.exec(normalized);
      if (match) {
        report(
          'R17-professional-knowledge-single-owner',
          relPath,
          lineOf(normalized, match.index),
          `Forbidden duplicate/out-of-scope Slice 17 owner table: ${table}`
        );
      }
    }
  }
}

function runProfessionalKnowledgeRules() {
  scanDir(ROOT, (file) => {
    const relPath = getRelPath(file);
    const content = readFileSync(file, 'utf-8');
    checkProfessionalKnowledgeBoundaries(
      relPath,
      content,
      (rule, f, line, message) => addViolation(rule, f, line, message)
    );
  }, ALL_SCAN_EXTENSIONS);
}

runProfessionalKnowledgeRules();

// ─── Rule 19: Slice 19 — pgvector readiness scope/security boundary ───
// This rule protects the narrow readiness foundation. It deliberately does not
// ban pgvector itself; it bans route-specific retrieval/RAG work, permanent
// readiness stores and privilege escalation. The one sanctioned CREATE
// EXTENSION owner is db/init/02-pgvector.sh.
// Scope-specific prohibitions are strictly bound to Slice 19's own implementation
// surface and must not permanently freeze future independent slices.
const PGVECTOR_BOOTSTRAP_FILE = 'db/init/02-pgvector.sh';
const SLICE19_IMPLEMENTATION_FILES = new Set([
  'db/init/02-pgvector.sh',
  'scripts/pgvector-readiness.mjs',
  'scripts/lib/pgvector-readiness.mjs',
]);

function isSlice19ImplementationSurface(relPath) {
  if (SLICE19_IMPLEMENTATION_FILES.has(relPath)) {
    return true;
  }
  if (
    (relPath.startsWith('scripts/') || relPath.startsWith('db/init/')) &&
    /(?:^|\/)pgvector[-_]readiness\.[a-z0-9]+$/i.test(relPath)
  ) {
    return true;
  }
  return false;
}

function checkPgvectorReadinessScope(relPath, content, report) {
  if (relPath.startsWith('tests/') || relPath.startsWith('specs/') || relPath.startsWith('Docs/')) {
    return;
  }

  // Slice-specific negative boundary: only applies to Slice 19 implementation surface
  if (isSlice19ImplementationSurface(relPath)) {
    const lower = content.toLowerCase();
    const forbiddenTokens = [
      ['knowledge_embeddings', 'production Knowledge embedding persistence'],
      ['sparsevec', 'sparse-vector retrieval'],
      ['pg_jieba', 'pg_jieba lexical retrieval'],
      ['pg_textsearch', 'pg_textsearch lexical retrieval'],
      ['hnsw', 'HNSW index/tuning'],
      ['ivfflat', 'IVFFlat index/tuning'],
    ];
    for (const [token, label] of forbiddenTokens) {
      const index = lower.indexOf(token);
      if (index >= 0) {
        report(
          'R19-pgvector-scope',
          relPath,
          lineOf(content, index),
          `Slice 19 forbids ${label}: ${token}`
        );
      }
    }

    const adapter =
      /(?:^|\/)(?:embedding|reranker)[-_]?adapter\.(?:ts|tsx|js|mjs|cjs)$/i.test(relPath) ||
      /\b(?:EmbeddingAdapter|RerankerAdapter)\b/.test(content);
    if (adapter) {
      report(
        'R19-pgvector-scope',
        relPath,
        1,
        'EmbeddingAdapter and RerankerAdapter are out of scope for Slice 19'
      );
    }
  }

  // Global architectural invariant: no persistent pgvector_readiness tables in db/
  if (relPath.startsWith('db/')) {
    const normalized = normalizeSql(content);
    const permanentTable =
      /\bCREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:[a-zA-Z0-9_]+\s*\.\s*)?["']?pgvector_readiness["']?\b/i.exec(
        normalized
      );
    if (permanentTable) {
      report(
        'R19-pgvector-scope',
        relPath,
        lineOf(normalized, permanentTable.index),
        'Permanent pgvector readiness tables are forbidden; use dynamic evidence'
      );
    }
  }

  // Global security invariant: CREATE EXTENSION vector is reserved exclusively for bootstrap
  if (relPath !== PGVECTOR_BOOTSTRAP_FILE) {
    const createExtension = /\bCREATE\s+EXTENSION\b[^\n;]*\bvector\b/i.exec(content);
    if (createExtension) {
      report(
        'R19-pgvector-security',
        relPath,
        lineOf(content, createExtension.index),
        'CREATE EXTENSION vector is reserved exclusively for db/init/02-pgvector.sh'
      );
    }
  }

  // Global security invariant: runtime role privilege escalation
  const bypassRls = /\bALTER\s+ROLE\b[^\n;]*\bxiaoshuyin_app\b[^\n;]*\bBYPASSRLS\b/i.exec(content);
  if (bypassRls) {
    report(
      'R19-pgvector-security',
      relPath,
      lineOf(content, bypassRls.index),
      'Runtime role must not receive BYPASSRLS'
    );
  }

  const schemaCreate = /\bGRANT\s+CREATE\s+ON\s+SCHEMA\s+public\s+TO\s+xiaoshuyin_app\b/i.exec(content);
  if (schemaCreate) {
    report(
      'R19-pgvector-security',
      relPath,
      lineOf(content, schemaCreate.index),
      'Runtime role must not receive public schema CREATE'
    );
  }
}

function runPgvectorReadinessRules() {
  const pgvectorScanExtensions = new Set([...ALL_SCAN_EXTENSIONS, '.sh']);
  scanDir(ROOT, (file) => {
    const relPath = getRelPath(file);
    checkPgvectorReadinessScope(
      relPath,
      readFileSync(file, 'utf-8'),
      (guardRule, f, line, message) => addViolation(guardRule, f, line, message)
    );
  }, pgvectorScanExtensions);
}

runPgvectorReadinessRules();

// ─── Self-test: synthetic forbidden bypass fixtures ───
// `node scripts/guard-static.mjs --self-test` proves the Safety rules detect a
// bypass even when the real tree is clean. Not part of `bun run guard:static`.
if (process.argv.includes('--self-test')) {
  const synthetic = [
    {
      name: 'direct SQL status write',
      path: 'apps/server/api/src/routes/evil.ts',
      content: "await tx.query(\"UPDATE cases SET status = 'SAFETY_HOLD' WHERE id = $1\", [id]);",
      rule: 'R7-safety-unique-entry',
    },
    {
      name: 'drizzle cases update',
      path: 'packages/domain/src/evil.ts',
      content: 'await tx.update(cases).set({ status: \'WAITING\' });',
      rule: 'R7-safety-unique-entry',
    },
    {
      name: 'safety hold literal write',
      path: 'apps/server/api/src/routes/evil2.ts',
      content: "const patch = { status: 'SAFETY_HOLD' };",
      rule: 'R7-safety-unique-entry',
    },
    {
      name: 'transition called outside commands',
      path: 'apps/server/api/src/routes/evil3.ts',
      content: 'await transitionCaseStatus(tx, input);',
      rule: 'R7-safety-unique-entry',
    },
    {
      name: 'public safety route',
      path: 'apps/server/api/src/routes/evil4.ts',
      content: "app.post('/api/v1/safety/resolve-risk', handler);",
      rule: 'R8-safety-scope',
    },
    {
      name: 'SH01 sole owner exact administrative GET with no HEAD',
      path: SH01_OWNER,
      content: SH01_GET_LINE + '\n' + SH01_NO_HEAD,
      rule: 'R8-safety-scope',
      expectViolation: false,
    },
    {
      name: 'SH01 exact GET outside its sole registration owner',
      path: 'apps/server/api/src/routes/evil-sh01.ts',
      content: SH01_GET_LINE + '\n' + SH01_NO_HEAD,
      rule: 'R8-safety-scope',
    },
    {
      name: 'SH01 automatic HEAD is not admitted',
      path: SH01_OWNER,
      content: SH01_GET_LINE + '\n    exposeHeadRoute: true,',
      rule: 'R8-safety-scope',
    },
    {
      name: 'SH01 explicit HEAD is not admitted',
      path: SH01_OWNER,
      content: SH01_GET_LINE.replace('app.get(', 'app.head(') + '\n' + SH01_NO_HEAD,
      rule: 'R8-safety-scope',
    },
    {
      name: 'SH01 same path mutation is not admitted',
      path: SH01_OWNER,
      content: SH01_GET_LINE.replace('app.get(', 'app.post(') + '\n' + SH01_NO_HEAD,
      rule: 'R8-safety-scope',
    },
    {
      name: 'SH01 near-path GET is not admitted',
      path: SH01_OWNER,
      content: SH01_GET_LINE.replace('current-hold', 'current-hold/history') + '\n' + SH01_NO_HEAD,
      rule: 'R8-safety-scope',
    },
    {
      name: 'SH01 duplicate exact GET is not admitted',
      path: SH01_OWNER,
      content: [SH01_GET_LINE,SH01_NO_HEAD,SH01_GET_LINE,SH01_NO_HEAD].join('\n'),
      rule: 'R8-safety-scope',
    },
    {
      name: 'guardrails dependency',
      path: 'packages/domain/src/evil5.ts',
      content: "import { Guard } from '@alibaba/guardrails';",
      rule: 'R8-safety-scope',
    },
    {
      name: 'admitted openai-compatible import in execute.ts passes R8',
      path: 'apps/server/api/src/ai/task-runtime/execute.ts',
      content: "import { createOpenAICompatible } from '@ai-sdk/openai-compatible';",
      rule: 'R8-safety-scope',
      expectViolation: false,
    },
    {
      name: 'openai-compatible import outside execute.ts fails R8',
      path: 'apps/server/api/src/routes/evil-compat.ts',
      content: "import { createOpenAICompatible } from '@ai-sdk/openai-compatible';",
      rule: 'R8-safety-scope',
    },
    {
      name: 'direct openai import in execute.ts still fails R8',
      path: 'apps/server/api/src/ai/task-runtime/execute.ts',
      content: "import OpenAI from 'openai';",
      rule: 'R8-safety-scope',
    },
    {
      name: 'public compliance policy route',
      path: 'apps/server/api/src/routes/evil6.ts',
      content: "app.get('/api/v1/compliance/feature-policy', handler);",
      rule: 'R9-compliance-scope',
    },
    {
      name: 'client-authoritative feature code',
      path: 'apps/server/api/src/routes/evil7.ts',
      content: 'const featureCode = request.body.featureCode;',
      rule: 'R9-compliance-scope',
    },
    {
      name: 'scene branch in common core',
      path: 'packages/compliance/src/evil8.ts',
      content: "if (featureCode === 'A4003') { return true; }",
      rule: 'R9-compliance-scope',
    },
    {
      name: 'usage runtime table',
      path: 'db/migrations/evil9.sql',
      content: 'CREATE TABLE usage_sessions (id uuid PRIMARY KEY);',
      rule: 'R9-compliance-scope',
    },
    {
      name: 'second digital-use node registry',
      path: 'packages/scenes/digital-use/node-registry.ts',
      content: "export const registry = [{ nodeCode: 'A1001', sourceNodeCode: 'A1001', allowedNext: [] }];",
      rule: 'R10-scenes-single-truth',
    },
    {
      name: 'apps tree digital-use node registry bypass',
      path: 'apps/server/api/src/digital-use-node-registry.ts',
      content: "export const registry = [{ nodeCode: 'A1001', sourceNodeCode: 'A1001', allowedNext: [] }];",
      rule: 'R10-scenes-single-truth',
    },
    {
      name: 'packages tree digital-use topology bypass',
      path: 'packages/other/src/digital-use-topology.ts',
      content: "export const topology = [{ nodeCode: 'A3001', sourceNodeCode: 'A3001', allowedNext: [] }];",
      rule: 'R10-scenes-single-truth',
    },
    {
      name: 'isolated production node reference remains allowed',
      path: 'apps/server/api/src/digital-use-link.ts',
      content: "export const currentNodeCode = 'A3001';\nexport function useNodeCode(nodeCode) { return nodeCode; }",
      rule: 'R10-scenes-single-truth',
      expectViolation: false,
    },
    {
      name: 'production snapshot import',
      path: 'packages/scenes/digital-use/evil-snapshot.ts',
      content: "import snapshot from '../../../tests/fixtures/digital-use/v1-product-node-manifest.snapshot.json';",
      rule: 'R10-scenes-single-truth',
    },
    {
      name: 'routing database dependency',
      path: 'packages/scenes/digital-use/routing.ts',
      content: "import { pool } from '../../../apps/server/api/src/db/pool.js';\nimport { digitalUseNodeManifest } from './node-manifest.js';",
      rule: 'R10-scenes-routing-purity',
    },
    {
      name: 'numeric manifest generation',
      path: 'packages/scenes/digital-use/node-manifest.ts',
      content: "const nodes = Array.from({length: 10}, (_, i) => ({ nodeCode: 'A' + (3000 + i) }));",
      rule: 'R10-scenes-numeric-generation',
    },
    {
      name: 'duplicate route table shape',
      path: 'packages/scenes/digital-use/evil-routes.ts',
      content: "export const x = [{ nodeCode: 'A1001', sourceNodeCode: 'A1001', allowedNext: [] }];",
      rule: 'R10-scenes-single-truth',
    },
    {
      name: 'direct Problem Formulation SQL in Slice 12',
      path: 'apps/server/api/src/services/digital-use-evil.ts',
      content: "await tx.query('INSERT INTO problem_formulations (id) VALUES ($1)', [id]);",
      rule: 'R11-assessment-problem-formulation-owner',
    },
    {
      name: 'Assessment model dependency',
      path: 'apps/server/api/src/services/digital-use-node-semantics.ts',
      content: "import OpenAI from 'openai';",
      rule: 'R11-assessment-no-model-truth',
    },
    {
      name: 'Assessment scheduler dependency',
      path: 'apps/server/api/src/services/digital-use-assessment.ts',
      content: "import PgBoss from 'pg-boss';",
      rule: 'R11-assessment-no-scheduler',
    },
    {
      name: 'Slice 19 surface Knowledge embeddings persistence',
      path: 'db/init/02-pgvector.sh',
      content: 'CREATE TABLE knowledge_embeddings (id uuid PRIMARY KEY);',
      rule: 'R19-pgvector-scope',
    },
    {
      name: 'Slice 19 surface sparsevec retrieval',
      path: 'scripts/lib/pgvector-readiness.mjs',
      content: "const sql = 'embedding sparsevec(1000)';",
      rule: 'R19-pgvector-scope',
    },
    {
      name: 'Slice 19 surface pg_jieba lexical retrieval',
      path: 'scripts/pgvector-readiness.mjs',
      content: "const ext = 'pg_jieba';",
      rule: 'R19-pgvector-scope',
    },
    {
      name: 'Slice 19 surface pg_textsearch lexical retrieval',
      path: 'scripts/pgvector-readiness.mjs',
      content: "const ext = 'pg_textsearch';",
      rule: 'R19-pgvector-scope',
    },
    {
      name: 'Slice 19 surface hnsw index',
      path: 'db/init/02-pgvector.sh',
      content: 'CREATE INDEX ON chunks USING hnsw (embedding vector_cosine_ops);',
      rule: 'R19-pgvector-scope',
    },
    {
      name: 'Slice 19 surface ivfflat index',
      path: 'db/init/02-pgvector.sh',
      content: 'CREATE INDEX ON chunks USING ivfflat (embedding vector_l2_ops);',
      rule: 'R19-pgvector-scope',
    },
    {
      name: 'Slice 19 surface embedding adapter',
      path: 'scripts/lib/pgvector-readiness.mjs',
      content: 'export class EmbeddingAdapter {}',
      rule: 'R19-pgvector-scope',
    },
    {
      name: 'Slice 19 surface reranker adapter',
      path: 'scripts/lib/pgvector-readiness.mjs',
      content: 'export class RerankerAdapter {}',
      rule: 'R19-pgvector-scope',
    },
    {
      name: 'Future independent path embedding adapter passes R19',
      path: 'packages/domain/src/embedding-adapter.ts',
      content: 'export class EmbeddingAdapter {}',
      rule: 'R19-pgvector-scope',
      expectViolation: false,
    },
    {
      name: 'Future independent path reranker adapter passes R19',
      path: 'packages/domain/src/reranker-adapter.ts',
      content: 'export class RerankerAdapter {}',
      rule: 'R19-pgvector-scope',
      expectViolation: false,
    },
    {
      name: 'Future independent path sparsevec passes R19',
      path: 'packages/domain/src/future-search.ts',
      content: "const sql = 'embedding sparsevec(1000)';",
      rule: 'R19-pgvector-scope',
      expectViolation: false,
    },
    {
      name: 'Future independent path pg_jieba passes R19',
      path: 'packages/domain/src/future-search.ts',
      content: "const ext = 'pg_jieba';",
      rule: 'R19-pgvector-scope',
      expectViolation: false,
    },
    {
      name: 'Future independent path hnsw passes R19',
      path: 'db/migrations/040_future_hnsw.sql',
      content: 'CREATE INDEX ON chunks USING hnsw (embedding vector_cosine_ops);',
      rule: 'R19-pgvector-scope',
      expectViolation: false,
    },
    {
      name: 'Future independent path knowledge_embeddings passes R19',
      path: 'db/migrations/041_knowledge_embeddings.sql',
      content: 'CREATE TABLE knowledge_embeddings (id uuid PRIMARY KEY);',
      rule: 'R19-pgvector-scope',
      expectViolation: false,
    },
    {
      name: 'runtime CREATE EXTENSION vector',
      path: 'scripts/evil-runtime-vector.mjs',
      content: "await client.query('CREATE EXTENSION vector');",
      rule: 'R19-pgvector-security',
    },
    {
      name: 'runtime BYPASSRLS escalation',
      path: 'db/init/evil-role.sql',
      content: 'ALTER ROLE xiaoshuyin_app BYPASSRLS;',
      rule: 'R19-pgvector-security',
    },
    {
      name: 'runtime public schema CREATE escalation',
      path: 'db/init/evil-grant.sql',
      content: 'GRANT CREATE ON SCHEMA public TO xiaoshuyin_app;',
      rule: 'R19-pgvector-security',
    },
    {
      name: 'permanent readiness registry',
      path: 'db/init/evil-registry.sql',
      content: 'CREATE TABLE pgvector_readiness (environment text PRIMARY KEY);',
      rule: 'R19-pgvector-scope',
    },
  ];

  let selfTestFailures = 0;
  for (const sample of synthetic) {
    const hits = [];
    const report = (rule, file, line, message) => hits.push({ rule, message });
    if (sample.rule === 'R8-safety-scope') {
      checkSafetyScopeNegatives(sample.path, sample.content, report);
    } else if (sample.rule === 'R9-compliance-scope') {
      checkComplianceScopeNegatives(sample.path, sample.content, report);
    } else if (sample.rule.startsWith('R10-scenes-')) {
      checkSceneFoundationFile(sample.path, sample.content, report);
    } else if (sample.rule.startsWith('R11-assessment-')) {
      checkAssessmentRuntimeBoundaries(sample.path, sample.content, report);
    } else if (sample.rule.startsWith('R19-pgvector-')) {
      checkPgvectorReadinessScope(sample.path, sample.content, report);
    } else {
      checkSafetyUniqueEntry(sample.path, sample.content, report);
    }
    const hasExpectedRuleHit = hits.some((hit) => hit.rule === sample.rule);
    const expectsViolation = sample.expectViolation !== false;
    if (expectsViolation ? !hasExpectedRuleHit : hasExpectedRuleHit) {
      selfTestFailures += 1;
      console.error(
        `guard-static self-test: ${expectsViolation ? 'MISSED' : 'FALSE POSITIVE'} ${sample.name}`
      );
    }
  }
  if (selfTestFailures === 0) {
    console.log(`guard-static self-test: PASS (${synthetic.length} synthetic fixtures validated)`);
    process.exit(0);
  }
  console.error(`guard-static self-test: FAIL (${selfTestFailures} missed)`);
  process.exit(1);
}

// ─── Report ───
if (violations.length === 0) {
  console.log('guard-static: PASS (0 violations)');
  process.exit(0);
} else {
  console.error(`guard-static: FAIL (${violations.length} violations)`);
  for (const v of violations) {
    console.error(`  [${v.rule}] ${v.file}:${v.line} — ${v.message}`);
  }
  process.exit(1);
}
