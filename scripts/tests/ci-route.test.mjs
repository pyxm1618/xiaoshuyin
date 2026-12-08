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
