import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { classify } from '../ci-route.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ci-route-'));
  t.after(() => rmSync(root, { recursive: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'user.name', 'fixture');
  const add = (path, contents = 'fixture\n') => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents);
    git('add', '--', path);
  };
  const commit = () => { git('commit', '-qm', 'fixture'); return git('rev-parse', 'HEAD'); };
  const note = '.specify/working-notes.md';
  add(note);
  add('scripts/ci-route.mjs');
  add('tests/domain/example.test.ts');
  add('scripts/g1-case-inventory.json', JSON.stringify({'tests/domain/example.test.ts': {}}));
  add('packages/domain/src/shared.ts');
  add('Docs/V1技术设计.md');
  add('specs/001-family-identity-core/plan.md');
  const base = commit();
  return { root, git, add, commit, base, note };
}

for (const [name, change, expected] of [
  ['reviewed working note', ({add, note}) => add(note, 'draft agenda\n'), 'notes'],
  ['tracked unit test', ({add}) => add('tests/domain/example.test.ts', 'new test source\n'), 'targeted'],
  ['public dependency and note', ({add, note}) => { add(note, 'new'); add('packages/domain/src/shared.ts', 'new'); }, 'full'],
  ['immutable gate policy and note', ({add, note}) => { add(note, 'new'); add('scripts/ci-route.mjs', 'new'); }, 'full'],
  ['Authority Markdown', ({add}) => add('Docs/V1技术设计.md', 'new'), 'full'],
  ['active verification plan', ({add}) => add('specs/001-family-identity-core/plan.md', 'new'), 'full'],
  ['Markdown disguised symlink', ({root, git, note}) => {
    rmSync(join(root, note));
    symlinkSync('../Docs/V1技术设计.md', join(root, note));
    git('add', '--', note);
  }, 'full'],
  ['source renamed into notes', ({root, git, note}) => { git('rm', note); mkdirSync(dirname(join(root, note)), { recursive: true }); git('mv', 'packages/domain/src/shared.ts', note); }, 'full'],
]) {
  test(name, (t) => {
    const f = fixture(t);
    change(f);
    const head = f.commit();
    assert.equal(classify(f.root, f.base, head, true).route, expected);
    assert.equal(classify(f.root, f.base, head, false).route, 'full');
  });
}

test('unknown identity and empty delta require full verification', (t) => {
  const { root, base } = fixture(t);
  assert.equal(classify(root, base, base, true).route, 'full');
  assert.equal(classify(root, '0'.repeat(40), base, true).route, 'full');
});

test('a consumer admitted on the base revokes the notes route', (t) => {
  const f = fixture(t);
  f.add('tests/architecture/fixture.test.ts', "readFileSync('.specify/working-notes.md');");
  const base = f.commit();
  f.add(f.note, 'new heading');
  assert.equal(classify(f.root, base, f.commit(), true).route, 'full');
});

test('accepts canonical planning artifacts in a new feature, but routes its runtime contract to full', (t) => {
  const f = fixture(t);
  for (const name of ['spec.md', 'plan.md', 'checklist.md', 'tasks.md']) {
    f.add('specs/999-fixture/' + name, '# Planning fixture');
  }
  assert.equal(classify(f.root, f.base, f.commit(), true).route, 'notes');
  f.add('specs/999-fixture/contracts/contract.md');
  assert.equal(classify(f.root, f.base, f.commit(), true).route, 'full');
});

test('accepts inventory changes only for the same changed domain test', (t) => {
  const f = fixture(t);
  f.add('tests/domain/example.test.ts', 'new test contents');
  f.add('scripts/g1-case-inventory.json', JSON.stringify({'tests/domain/example.test.ts': {cases: [['new case']]}}));
  assert.equal(classify(f.root, f.base, f.commit(), true).route, 'targeted');
  f.add('scripts/g1-case-inventory.json', JSON.stringify({
    'tests/domain/example.test.ts': {cases: [['new case']]},
    'tests/domain/unrelated.test.ts': {cases: [['unrelated']]},
  }));
  assert.equal(classify(f.root, f.base, f.commit(), true).route, 'full');
});

test('Case R2 can update planning detail while preserving its verification plan', (t) => {
  const f = fixture(t);
  const plan = 'specs/002-case-core/plan.md';
  f.add(plan, '# Plan\n\n## Verification Plan\nOriginal command\n\n## Scope\nOld scope');
  const base = f.commit();
  f.add(plan, '# Plan\n\n## Verification Plan\nOriginal command\n\n## Scope\nNew scope');
  assert.equal(classify(f.root, base, f.commit(), true).route, 'notes');
  f.add(plan, '# Plan\n\n## Verification Plan\nChanged command\n\n## Scope\nNew scope');
  assert.equal(classify(f.root, base, f.commit(), true).route, 'full');
});

test('Context Builder profile preserves the shared authorization source and rejects extra top-level code', (t) => {
  const f = fixture(t);
  const file = 'apps/server/api/src/ai/context-builder/build.ts';
  const ordinary = 'export function ordinaryAuthorization() { return false; }\n';
  const routeImport = "import { resolveTaskModelRoute } from '../task-model-registry/index.js';\n";
  const budget = `/**
 * The trusted task owner supplies the bound request and clock.
 */
export function resolveControlledRouteBudget(
  ownerRequest: Parameters<typeof resolveTaskModelRoute>[0],
  nowEpochMs: number | undefined,
) {
  return resolveTaskModelRoute(ownerRequest, nowEpochMs);
}
`;
  f.add(file, ordinary);
  const base = f.commit();
  f.add(file, routeImport + ordinary + '\n' + budget);
  assert.equal(classify(f.root, base, f.commit(), true).route, 'targeted');
  f.add(file, routeImport + ordinary.replace('false', 'true') + '\n' + budget);
  assert.equal(classify(f.root, base, f.commit(), true).route, 'full');
  f.add(file, routeImport + ordinary + '\n' + budget + 'function extra() {}\n');
  assert.equal(classify(f.root, base, f.commit(), true).route, 'full');
});

test('a prospective planning file is protected if an executable baseline consumer already names it', (t) => {
  const f = fixture(t);
  f.add('tests/architecture/planning-input.test.ts', "readFileSync('specs/999-fixture/spec.md');");
  const base = f.commit();
  f.add('specs/999-fixture/spec.md');
  assert.equal(classify(f.root, base, f.commit(), true).route, 'full');
});
