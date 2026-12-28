/**
 * T918 — executable scope negatives and production-surface inventory.
 *
 * Combines git changed-path scanning, schema enumeration, route/OpenAPI
 * enumeration and import/export scanning so the negatives are mechanical, not
 * prose claims.
 */

import { predecessorTableNames } from '../setup/phase4-migration-inventory.js';
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import * as domain from '../../packages/domain/src/index.js';
import { createAdminPool } from '../setup/db.js';

const ROOT = new URL('../..', import.meta.url).pathname;

// Slice 9 is audited over its immutable historical change range. A mutable
// "current main versus HEAD" comparison cannot express it: once the feature
// branch is merged, the branch head and main are identical, so it is empty by
// construction.
const SLICE9_PRE_MERGE_BASE_SHA = '8e393c990be53c888c2e68d881bd8b23f9c37638';
const SLICE9_AUDITED_FEATURE_HEAD_SHA = '7b4f5796ef1c6ac1126f9b7bb687293df8a8ceef';
const SLICE9_HISTORICAL_RANGE = `${SLICE9_PRE_MERGE_BASE_SHA}..${SLICE9_AUDITED_FEATURE_HEAD_SHA}`;
const SLICE9_MIGRATION_PATH = 'db/migrations/009_safety_hold_control_foundation.sql';
const REFERRAL_MIGRATION_PATH = 'db/migrations/079_referral_foundation.sql';
const REFERRAL_OWNED_TABLES = ['referrals', 'support_resources'];
const REFERRAL_IMPORTS = new Map([
  ['apps/server/api/src/app.ts', ['./routes/referrals.js']],
  ['apps/server/api/src/openapi-spec.ts', ['../../../../packages/contracts/src/referral-schemas.js']],
  ['apps/server/api/src/routes/referrals.ts', [
    '../services/referrals.js',
    '../../../../../packages/contracts/src/referral-schemas.js',
  ]],
  ['apps/server/api/src/services/referrals.ts', ['../../../../../packages/contracts/src/referral-schemas.js']],
  ['packages/domain/src/index.ts', ['./referral.js', './referral-schema.js']],
  ['packages/domain/src/referral.ts', ['./referral-schema.js']],
]);
const REFERRAL_WORKTREE_PATHS = new Set([
  ...REFERRAL_IMPORTS.keys(),
  REFERRAL_MIGRATION_PATH,
  'packages/contracts/src/referral-schemas.ts',
  'packages/domain/src/referral-schema.ts',
  'tests/architecture/referral-boundary.test.ts',
  'tests/db/referral.test.ts',
  'tests/domain/referral.test.ts',
  'tests/fixtures/referral/technical-v1.json',
  'tests/integration/referral-openapi.test.ts',
  'tests/integration/referral.test.ts',
  'tests/support/referral-source.ts',
]);

const FORBIDDEN_PATH_PATTERNS = [
  /support[_-]?resources?/i,
  /referrals?/i,
  /staff[_-]?(queue|assignment|account)/i,
  /operations[_-]?dashboard/i,
  /guardrails?/i,
  /risk[_-]?review/i,
  /digital[_-]?use/i,
  /node[_-]?manifest/i,
  /goals?\.(ts|sql)$/i,
  /interventions?\.(ts|sql)$/i,
  /plans?\.(ts|sql)$/i,
  /tasks?\.(ts|sql)$/i,
  /reviews?\.(ts|sql)$/i,
  /follow[_-]?up/i,
  /safety[_-]?states?/i,
];

function git(args: string[]): string {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });
}

function isAncestor(ancestor: string, descendant: string): boolean {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', ancestor, descendant], { cwd: ROOT });
    return true;
  } catch {
    return false;
  }
}

function assertImmutableSlice9Range(): void {
  for (const rev of [SLICE9_PRE_MERGE_BASE_SHA, SLICE9_AUDITED_FEATURE_HEAD_SHA]) {
    try {
      git(['rev-parse', '--verify', `${rev}^{commit}`]);
    } catch {
      throw new Error(
        `S9PM_RANGE_UNAVAILABLE: ${rev} is not resolvable in this clone. ` +
          'The immutable Slice 9 audit range requires full history (CI checkout: fetch-depth: 0).'
      );
    }
  }

  expect(
    isAncestor(SLICE9_PRE_MERGE_BASE_SHA, SLICE9_AUDITED_FEATURE_HEAD_SHA),
    `S9PM_RANGE_NOT_ANCESTOR: ${SLICE9_PRE_MERGE_BASE_SHA} is not an ancestor of ${SLICE9_AUDITED_FEATURE_HEAD_SHA}`
  ).toBe(true);
  expect(
    isAncestor(SLICE9_AUDITED_FEATURE_HEAD_SHA, 'HEAD'),
    `S9PM_RANGE_NOT_ANCESTOR: ${SLICE9_AUDITED_FEATURE_HEAD_SHA} is not an ancestor of HEAD`
  ).toBe(true);
}

describe('T918 executable scope negatives', () => {
  it('touches no forbidden path in the audited Slice 9 range 8e393c99..7b4f5796 or the working tree', () => {
    assertImmutableSlice9Range();

    const historicalChanged = git(['diff', '--name-only', SLICE9_HISTORICAL_RANGE])
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);

    expect(
      historicalChanged.length,
      `S9PM_RANGE_EMPTY: ${SLICE9_HISTORICAL_RANGE} resolved to zero changed paths`
    ).toBeGreaterThan(0);
    expect(historicalChanged).toContain(SLICE9_MIGRATION_PATH);
    expect(historicalChanged.some((path) => path.startsWith('packages/domain/src/safety/'))).toBe(
      true
    );

    // Phase 5 R1/R2 is the approved owner of these Digital Use / contract paths.
// The immutable Slice 9 historical range below is still scanned in full; only
// the mutable working-tree portion excludes this explicitly authorized slice.
const PHASE5_R1_R2_AUTHORIZED_WORKTREE_PATHS = new Set([
  'apps/server/api/src/services/digital-use-assessment.ts',
  'apps/server/api/src/services/digital-use-node-response.ts',
  'apps/server/api/src/services/digital-use-phone-contract.ts',
  'apps/server/api/src/openapi-spec.ts',
  'packages/scenes/digital-use/integrated-triage.ts',
  'packages/contracts/src/digital-use-assessment-schemas.ts',
  'packages/contracts/src/digital-use-phone-use-contract-schemas.ts',
  'packages/generated/openapi.json',
  'packages/generated/openapi.d.ts',
  'scripts/openapi-check.mjs',
  'specs/012-digital-use-assessment-runtime/contracts/digital-use-phone-contract-api.openapi.yaml',
  'tests/scenes/digital-use/integrated-triage-recovery.test.ts',
  'tests/domain/digital-use-scene-read.test.ts',
  'tests/integration/digital-use-vertical-convergence.test.ts',
  'tests/integration/openapi.test.ts',
  'tests/integration/openapi-cases.test.ts',
  'tests/integration/case-primary-switch-scope.test.ts',
  'tests/integration/safety-scope-negative.test.ts',
]);

    const workingTreeChanged = [
      ...git(['diff', '--name-only']).split('\n'),
      ...git(['ls-files', '--others', '--exclude-standard']).split('\n'),
    ]
      .map((line) => line.trim())
      .filter(Boolean)
      .filter((path) => !PHASE5_R1_R2_AUTHORIZED_WORKTREE_PATHS.has(path) && !REFERRAL_WORKTREE_PATHS.has(path));

    const changed = [...historicalChanged, ...workingTreeChanged];

    expect(changed.length).toBeGreaterThan(0);
    for (const path of changed) {
      for (const pattern of FORBIDDEN_PATH_PATTERNS) {
        expect(pattern.test(path), `forbidden path changed: ${path}`).toBe(false);
      }
    }

    // Liveness control: the inherited pattern set must still reject a forbidden
    // path and accept an in-scope Slice 9 path, so a non-matching regex can never
    // produce a vacuous PASS.
    expect(
      FORBIDDEN_PATH_PATTERNS.some((pattern) => pattern.test('docs/support_resources/example.md'))
    ).toBe(true);
    expect(
      FORBIDDEN_PATH_PATTERNS.some((pattern) => pattern.test('packages/domain/src/safety/guard.ts'))
    ).toBe(false);
  });

  it('adds no forbidden database object', async () => {
    const admin = createAdminPool();
    try {
      const { rows: tables } = await admin.query<{ tablename: string }>(
        `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`
      );
      const names = await predecessorTableNames(admin, tables.map(row => row.tablename));
      const { rows: [migration] } = await admin.query<{ applied: boolean }>(
        'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied',
        [REFERRAL_MIGRATION_PATH.split('/').at(-1)]
      );
      expect(names.filter((name) => REFERRAL_OWNED_TABLES.includes(name)).sort()).toEqual(
        migration?.applied ? REFERRAL_OWNED_TABLES : []
      );
      const safetyScope = migration?.applied
        ? names.filter((name) => !REFERRAL_OWNED_TABLES.includes(name))
        : names;
      for (const forbidden of [
        'safety_states',
        'support_resources',
        'referrals',
        'staff_queue',
        'risk_reviews',
        'intervention_instances',
        'plan_versions',
        'tasks',
        'reviews',
      ]) {
        expect(safetyScope, forbidden).not.toContain(forbidden);
      }
      expect(names).toContain('risk_events');
    } finally {
      await admin.end();
    }
  });

  it('has no Safety current-state column on risk_events (cases.status stays the only truth)', async () => {
    const admin = createAdminPool();
    try {
      const { rows } = await admin.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'risk_events'`
      );
      const columns = rows.map((row) => row.column_name);
      for (const forbidden of ['current_status', 'current_state', 'is_held', 'active']) {
        expect(columns).not.toContain(forbidden);
      }
    } finally {
      await admin.end();
    }
  });

  it('registers no public Safety mutation route or OpenAPI path', async () => {
    const openapi = JSON.parse(
      readFileSync(join(ROOT, 'packages/generated/openapi.json'), 'utf-8')
    ) as { paths?: Record<string, Record<string, unknown>> };
    const admitted='/api/v1/staff/cases/{caseId}/safety/current-hold';
    expect(Object.keys(openapi.paths?.[admitted]??{})).toEqual(['get']);
    expect(openapi.paths?.[admitted]?.get).toMatchObject({operationId:'getStaffCaseCurrentHold'});
    for (const path of Object.keys(openapi.paths ?? {})) {
      if(path===admitted)continue; // only after confirming exactly the sole GET
      expect(path).not.toMatch(/safety|resolve-risk|enter-hold/i);
    }

    const routeDir = join(ROOT, 'apps/server/api/src/routes');
    const routeFiles = (await import('node:fs')).readdirSync(routeDir)
      .filter((name) => name.endsWith('.ts'))
      .map((name) => join(routeDir, name));
    const routeSources = [join(ROOT, 'apps/server/api/src/app.ts'),
      join(ROOT,'apps/server/api/src/staff-authority/routes.ts'), ...routeFiles];
    for (const file of routeSources) {
      const content = readFileSync(file, 'utf-8');
      expect(content).not.toMatch(/\b(app)\.(post|put|patch)\(\s*['"`][^'"`]*(safety|resolve-risk|enter-hold)/i);
    }
  });

  it('keeps the controlled resolver out of the production export graph', () => {
    // Domain production surface must not expose any test-only capability.
    for (const name of Object.keys(domain)) {
      expect(name).not.toMatch(/test.*(resolver|authority)|verified.*authority/i);
    }
    expect(domain).not.toHaveProperty('createVerifiedTestSafetyResolutionAuthoritySource');
    expect(domain).not.toHaveProperty('TEST_SAFETY_AUTHORITY_REF');

    // Production app composition never imports the test tree.
    for (const file of ['apps/server/api/src/app.ts', 'apps/server/api/src/server.ts']) {
      const content = readFileSync(join(ROOT, file), 'utf-8');
      expect(content).not.toContain('tests/setup');
      expect(content).not.toContain('safety-resolver');
    }

    // AUTH-007 removes the old injectable resolver entirely. There is one
    // production authority source and no test-provider parallel path.
    expect(existsSync(join(ROOT, 'tests/setup/safety-resolver.ts'))).toBe(false);
    expect(existsSync(join(ROOT, 'packages/domain/src/safety/resolver-test.ts'))).toBe(false);
  });

  it('rejects forbidden provider and safety-scope imports outside the admitted Slice 31 SDK edge', async () => {
    const { readdirSync, statSync } = await import('node:fs');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        if (['node_modules', 'dist', '.git'].includes(entry)) continue;
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.(ts|mjs|js)$/.test(full)) files.push(full);
      }
    };
    walk(join(ROOT, 'apps'));
    walk(join(ROOT, 'packages'));

    const forbidden = ['guardrails', 'dashscope', 'openai', 'anthropic', 'ollama', 'risk_review', 'support_resources', 'referral'];
    const admittedSdkFile = join(ROOT, 'apps/server/api/src/ai/task-runtime/execute.ts');
    for (const file of files) {
      const content = readFileSync(file, 'utf-8');
      // #373 admits this exact static Slice 31 import. Scan all remaining imports.
      const admittedSdkSpecifier = '@ai-sdk/openai-compatible';
      const admittedSdkImport = `import { createOpenAICompatible } from '${admittedSdkSpecifier}';`;
      const lines = content.split('\n');
      const admittedLine = file === admittedSdkFile ? lines.indexOf(admittedSdkImport) : -1;
      if (admittedLine !== -1) lines[admittedLine] = '';
      const scannedContent = lines.join('\n');
      const dependencySpecifiers = [
        ...scannedContent.matchAll(
          /(?:from\s+|import\s*\(|require\s*\()\s*['"]([^'"]+)['"]/g
        ),
      ].filter(([expression, specifier]) => {
        const owned = REFERRAL_IMPORTS.get(file.slice(ROOT.length).replace(/^\//, ''));
        return !expression.startsWith('from') || !owned?.includes(specifier);
      }).map((match) => match[1] ?? '').join('\\n');
      for (const token of forbidden) {
        expect(
          dependencySpecifiers.toLowerCase(),
          `${file} must not import ${token} dependency`
        ).not.toContain(token);
      }
    }
  });

  it('keeps exactly one formal entry and one formal exit in production code', async () => {
    const { readdirSync, statSync } = await import('node:fs');
    const entryFiles: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        if (['node_modules', 'dist', '.git'].includes(entry)) continue;
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.ts$/.test(full)) entryFiles.push(full);
      }
    };
    walk(join(ROOT, 'apps'));
    walk(join(ROOT, 'packages'));

    const callers: string[] = [];
    for (const file of entryFiles) {
      const content = readFileSync(file, 'utf-8');
      if (/transitionCaseStatus\s*\(/.test(content)) {
        callers.push(file.replace(ROOT, '').replace(/^\//, ''));
      }
    }
    // Definition file + the two Safety commands only.
    expect(callers.sort()).toEqual([
      'apps/server/api/src/safety/enter-safety-hold.ts',
      'apps/server/api/src/safety/resolve-risk.ts',
      'packages/domain/src/safety/case-transition.ts',
    ]);
  });

  it('keeps the generic Case status writer out of the production package surface (S9-H01)', () => {
    const rootBarrel = readFileSync(join(ROOT, 'packages/domain/src/index.ts'), 'utf-8');
    const safetyBarrel = readFileSync(join(ROOT, 'packages/domain/src/safety/index.ts'), 'utf-8');
    const packageJson = JSON.parse(
      readFileSync(join(ROOT, 'packages/domain/package.json'), 'utf-8')
    ) as { exports: Record<string, string> };

    // 1. The root barrel must not re-export the internal transition module.
    expect(rootBarrel).not.toMatch(/^\s*export\b[^;\n]*from\s+['"][^'"]*case-transition/m);
    // 2. The Safety barrel must not re-export it either.
    expect(safetyBarrel).not.toMatch(/^\s*export\b[^;\n]*from\s+['"][^'"]*case-transition/m);
    // The Safety surface itself must still be reachable from the root barrel.
    expect(rootBarrel).toMatch(/from\s+['"]\.\/safety\/index\.js['"]/);
    // 3. Package exports must not open the internal module as a deep subpath.
    expect(Object.keys(packageJson.exports)).toEqual(['.']);
    expect(packageJson.exports['.']).toBe('./src/index.ts');

    // 4. The production package root must expose no generic Case status writer.
    const exported = domain as Record<string, unknown>;
    expect(exported.transitionCaseStatus).toBeUndefined();
    const genericStatusWriters = Object.keys(exported).filter((name) =>
      /(?:case.*status.*(?:transition|update|set|write|mutate))|(?:(?:transition|update|set|write|mutate).*case.*status)/i.test(
        name
      )
    );
    expect(genericStatusWriters).toEqual([]);
  });
});
