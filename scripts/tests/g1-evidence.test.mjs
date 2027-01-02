import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  checkoutIdentity, g1ShardTimeout, partitionTests, readCaseInventory, readShardReports, sha256, validateReport, validateIdentity, verifyInventoryBaseline,
} from '../g1-evidence.mjs';
import { runVerificationCommand } from '../verification-command.mjs';

const root = '/checkout';
const files = new Set(['tests/case.test.ts', 'tests/special.test.ts']);
const expected = new Map([
  ['tests/case.test.ts', new Map([[JSON.stringify(['case']), 1]])],
  ['tests/special.test.ts', new Map([[JSON.stringify(['special']), 1]])],
]);
const skips = new Set([JSON.stringify(['tests/special.test.ts', 'special'])]);

function report() {
  return {
    success: true, numTotalTests: 2, numPassedTests: 1, numPendingTests: 1,
    numFailedTests: 0, numTodoTests: 0, numFailedTestSuites: 0, snapshot: { failure: false },
    numTotalTestSuites: 2, numPassedTestSuites: 2, numPendingTestSuites: 0,
    testResults: [
      { name: '/checkout/tests/case.test.ts', status: 'passed',
        assertionResults: [{ fullName: 'case', title: 'case', ancestorTitles: [], status: 'passed' }] },
      { name: '/checkout/tests/special.test.ts', status: 'passed',
        assertionResults: [{ fullName: 'special', title: 'special', ancestorTitles: [], status: 'skipped' }] },
    ],
  };
}

test('reconciles each expected file, test result and known conditional skip', () => {
  assert.deepEqual(validateReport(report(), root, files, skips, expected), { passed: 1, skipped: 1 });
});

for (const [name, change, error] of [
  ['missing file', (r) => r.testResults.pop(), /missing test file/],
  ['duplicate file', (r) => r.testResults.push(r.testResults[0]), /duplicate test file/],
  ['outside checkout', (r) => { r.testResults[0].name = '/old/tests/case.test.ts'; }, /unexpected test file/],
  ['file without assertions', (r) => r.testResults[0].assertionResults.pop(), /no assertions/],
  ['assertion failure', (r) => { r.testResults[0].assertionResults[0].status = 'failed'; }, /unexpected status failed/],
  ['unexpected skip', (r) => { r.testResults[0].assertionResults[0].status = 'skipped'; }, /unexpected skip/],
  ['runner failure', (r) => { r.success = false; }, /Vitest did not succeed/],
  ['inconsistent counts', (r) => { r.numTotalTests = 1; }, /inconsistent assertion totals/],
  ['retries', (r) => { r.testResults[0].assertionResults[0].retryCount = 1; }, /retried/],
]) {
  test(`rejects ${name}`, () => {
    const result = report();
    change(result);
    assert.throws(() => validateReport(result, root, files, skips, expected), error);
  });
}

test('binds evidence to every candidate and run identity field', () => {
  const identity = {
    repository: 'owner/repo', event: 'pull_request', ref: 'refs/pull/5/merge',
    head: 'head', base: 'base', mergeBase: 'base', checkout: 'merge', tree: 'tree',
    runId: '42', runAttempt: '2',
  };
  validateIdentity({ ...identity }, identity);
  for (const field of Object.keys(identity)) {
    assert.throws(() => validateIdentity({ ...identity, [field]: 'previous' }, identity),
      new RegExp(field));
  }
  assert.throws(() => validateIdentity(null, identity), /missing execution identity/);
});

test('reconciles independent reports and rejects missing, replaced or stale evidence', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'g1-evidence-test-'));
  t.after(() => rmSync(directory, { recursive: true }));
  const identity = { head: 'candidate', runId: '100', runAttempt: '3' };
  const shards = partitionTests(files, 2);
  for (const [index, file] of report().testResults.entries()) {
    const artifact = join(directory, `g1-shard-3-${index + 1}`);
    mkdirSync(artifact);
    const shardReport = report();
    shardReport.testResults = [file];
    shardReport.numTotalTests = 1;
    shardReport.numTotalTestSuites = shardReport.numPassedTestSuites = 1;
    shardReport.numPassedTests = index === 0 ? 1 : 0;
    shardReport.numPendingTests = 1 - shardReport.numPassedTests;
    const raw = JSON.stringify(shardReport);
    writeFileSync(join(artifact, 'vitest-results.json'), raw);
    writeFileSync(join(artifact, 'identity.json'), JSON.stringify({
      identity, shard: index + 1, count: 2, workspace: root, reportSha256: sha256(raw),
    }));
  }

  const caseInventory = expected;
  const reconcile = (expected = identity) => readShardReports(directory, '/consumer', shards, skips, expected, caseInventory);
  const merged = reconcile();
  assert.deepEqual(validateReport(merged, '/consumer', files, skips, expected), { passed: 1, skipped: 1 });
  assert.throws(() => reconcile({ ...identity, head: 'new-candidate' }), /identity mismatch: head/);
  assert.throws(() => reconcile({ ...identity, runId: 'previous' }), /identity mismatch: runId/);
  assert.throws(() => reconcile({ ...identity, runAttempt: '4' }), /artifact set mismatch/);
  const second = join(directory, 'g1-shard-3-2', 'vitest-results.json');
  writeFileSync(second, '{}');
  assert.throws(() => reconcile(), /report digest mismatch/);
  unlinkSync(second);
  assert.throws(() => reconcile(), /ENOENT.*vitest-results.json/);
  rmSync(join(directory, 'g1-shard-3-2'), { recursive: true });
  assert.throws(() => reconcile(), /missing: g1-shard-3-2/);
});

test('streams live output and treats a timeout as a failure', async () => {
  const lines = [];
  const code = await runVerificationCommand(process.execPath, ['-e',
    "console.log('started'); setInterval(() => {}, 1000)",
  ], { label: 'test', timeout: 500, log: (line) => lines.push(line) });
  assert.equal(code, 124);
  const output = lines.indexOf('[test] | started');
  assert.ok(output >= 0 && output < lines.findIndex((line) => line.includes('TIMEOUT')));
});

test('rejects omissions and same-count replacement while allowing duplicate display identities', () => {
  const inventory = new Map(expected);
  inventory.set('tests/case.test.ts', new Map([
    [JSON.stringify(['case']), 2], [JSON.stringify(['another case']), 1],
  ]));
  const result = report();
  const cases = result.testResults[0].assertionResults;
  cases.push({ ...cases[0] }, { ...cases[0], title: 'another case', fullName: 'another case' });
  result.numTotalTests = 4;
  result.numPassedTests = 3;
  assert.deepEqual(validateReport(result, root, files, skips, inventory), { passed: 3, skipped: 1 });
  cases[2] = { ...cases[0] };
  assert.throws(() => validateReport(result, root, files, skips, inventory), /unexpected or excess test case/);
  cases.pop();
  result.numTotalTests--;
  result.numPassedTests--;
  assert.throws(() => validateReport(result, root, files, skips, inventory), /missing test case/);
});

for (const [name, change] of [
  ['all suites pending', (r) => { r.numPendingTestSuites = r.numTotalTestSuites; r.numPassedTestSuites = 0; }],
  ['failed suite', (r) => { r.numFailedTestSuites = 1; }],
  ['failed snapshot', (r) => { r.snapshot.failure = true; }],
  ['missing snapshot status', (r) => { delete r.snapshot; }],
]) {
  test(`rejects contradictory ${name} summary`, () => {
    const result = report();
    change(result);
    assert.throws(() => validateReport(result, root, files, skips, expected), /Vitest did not succeed|inconsistent suite terminal states/);
  });
}

const repo = fileURLToPath(new URL('../..', import.meta.url));
const fixturePath = 'tests/a.test.ts';
const fixtureSource = `import { it } from 'vitest';
it('always runs', () => {});
if (process.env.G1_REGISTER_EXTRA === '1') it('sometimes omitted', () => {});
`;

for (const [name, source, dirtyBefore, error] of [
  ['conditional registration omission', fixtureSource, false, /missing test case/],
  ['dirty before launch', fixtureSource, true, /before tests.*tracked working tree/],
  ['clean run', fixtureSource, false, null],
  ['dirty during execution',
    `import { it } from 'vitest'; import { appendFileSync } from 'node:fs';
    it('always runs', () => appendFileSync('${fixturePath}', '\\n// drift'));
`,
    false, /before evidence.*tracked working tree/],
  ['same-tree HEAD drift during execution',
    `import { it } from 'vitest'; import { execFileSync } from 'node:child_process';
    it('always runs', () => execFileSync('git', ['commit', '--allow-empty', '-qm', 'changed HEAD']));
`,
    false, /before evidence.*checkout/],
]) {
  test(`shard evidence for ${name}`, (t) => {
    const fixture = mkdtempSync(join(tmpdir(), 'g1-shard-fixture-'));
    t.after(() => rmSync(fixture, { recursive: true }));
    const git = (...args) => execFileSync('git', args, { cwd: fixture, env, stdio: 'pipe' });
    const env = { ...process.env, GITHUB_ACTIONS: 'false', G1_REGISTER_EXTRA: '0' };
    for (const file of ['ci-route.mjs', 'g1-shard.mjs', 'g1-evidence.mjs', 'g1-conditional-skips.json', 'verification-command.mjs']) {
      mkdirSync(join(fixture, 'scripts'), { recursive: true });
      copyFileSync(join(repo, 'scripts', file), join(fixture, 'scripts', file));
    }
    symlinkSync(join(repo, 'node_modules'), join(fixture, 'node_modules'), 'dir');
    mkdirSync(dirname(join(fixture, fixturePath)));
    writeFileSync(join(fixture, fixturePath), source);
    const names = name === 'conditional registration omission' ? ['always runs', 'sometimes omitted'] : ['always runs'];
    writeFileSync(join(fixture, 'scripts/g1-case-inventory.json'), JSON.stringify({
      [fixturePath]: { sourceSha256: sha256(source), cases: names.map((title) => [title]) },
    }));
    git('init', '-q');
    git('config', 'user.name', 'G1 fixture');
    git('config', 'user.email', 'g1@example.invalid');
    git('add', 'scripts', 'tests');
    git('commit', '-qm', 'fixture');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    if (dirtyBefore) {
      writeFileSync(join(fixture, fixturePath), source + '\n// tracked worktree drift\n');
    }
    const directory = join(fixture, 'evidence');
    const run = spawnSync(process.execPath, ['scripts/g1-shard.mjs', '1', '1', directory], {
      cwd: fixture, env, encoding: 'utf8', timeout: 30_000,
    });
    assert.ifError(run.error);
    const output = run.stdout + run.stderr;
    assert.equal(run.status, error ? 1 : 0, output);
    if (error) assert.match(output, error);
    if (!error) assert.match(output, /timeout=1800000ms/);
    assert.equal(existsSync(join(directory, 'identity.json')), !error);
    if (name === 'clean run') {
      // Exercise the actual shard entry point, not just the budget selector,
      // with an isolated two-parent PR checkout and checked Git refs.
      const base = git('rev-parse', 'HEAD').toString().trim();
      git('commit', '--allow-empty', '-qm', 'fixture head');
      const head = git('rev-parse', 'HEAD').toString().trim();
      const checkout = git('commit-tree', 'HEAD^{tree}', '-p', base, '-p', head, '-m', 'fixture PR merge').toString().trim();
      git('checkout', '--detach', checkout);
      git('update-ref', 'refs/remotes/origin/integration/dot-v1', base);
      git('update-ref', 'refs/remotes/pull/9/merge', checkout);
      const eventPath = join(fixture, '.git', 'event.json');
      const repository = {full_name:'fixture/repo'};
      for (const [target, timeout] of [['main', 1_800_000], ['integration/dot-v1', 3_600_000]]) {
        writeFileSync(eventPath, JSON.stringify({repository,number:9,pull_request:{
          base:{ref:target,repo:repository,sha:base},head:{repo:repository,sha:head},
        }}));
        const runDir = join(fixture, 'verified-' + timeout);
        const actual = spawnSync(process.execPath, ['scripts/g1-shard.mjs', '1', '1', runDir], {
          cwd:fixture, encoding:'utf8', timeout:30_000, env:{...env, GITHUB_ACTIONS:'true',
            GITHUB_REPOSITORY:repository.full_name, GITHUB_RUN_ID:'42', GITHUB_RUN_ATTEMPT:'1',
            GITHUB_EVENT_PATH:eventPath, GITHUB_REF:'refs/pull/9/merge', GITHUB_EVENT_NAME:'pull_request',
            GITHUB_SHA:checkout, GOVERNANCE_TARGET:'integration/dot-v1'},
        });
        assert.ifError(actual.error);
        assert.equal(actual.status,0,actual.stdout + actual.stderr);
        assert.match(actual.stdout, new RegExp('timeout=' + timeout + 'ms'));
        assert.equal(existsSync(join(runDir, 'identity.json')), true);
      }
    }
  });
}

test('requires a reviewed inventory for additions, edits and deletions of test files', (t) => {
  const fixture = mkdtempSync(join(tmpdir(), 'g1-inventory-fixture-'));
  t.after(() => rmSync(fixture, { recursive: true }));
  const file = 'tests/a.test.ts';
  const path = join(fixture, file);
  const list = join(fixture, 'scripts/g1-case-inventory.json');
  mkdirSync(dirname(path));
  mkdirSync(dirname(list));
  writeFileSync(path, 'initial source');
  writeFileSync(list, JSON.stringify({
    [file]: { sourceSha256: sha256('initial source'), cases: [['case']] },
  }));
  assert.equal(readCaseInventory(fixture, new Set([file])).size, 1);
  assert.throws(() => readCaseInventory(fixture, new Set([file, 'tests/new.test.ts'])), /missing: tests\/new.test.ts/);
  assert.throws(() => readCaseInventory(fixture, new Set()), /obsolete: tests\/a.test.ts/);
  writeFileSync(path, 'edited source');
  assert.throws(() => readCaseInventory(fixture, new Set([file])), /Stale G1 case inventory/);
  writeFileSync(list, JSON.stringify({
    [file]: { sourceSha256: sha256('edited source'), cases: [['renamed case']] },
  }));
  assert.equal(readCaseInventory(fixture, new Set([file])).get(file).get('["renamed case"]'), 1);
});

test('rejects a real incomplete shard after a shared registration change and inventory refresh', (t) => {
  const fixture = mkdtempSync(join(tmpdir(), 'g1-baseline-fixture-'));
  t.after(() => rmSync(fixture, { recursive: true }));
  const env = { ...process.env, GITHUB_ACTIONS: 'false' };
  const git = (...args) => execFileSync('git', args, { cwd: fixture, env, encoding: 'utf8' }).trim();
  const write = (path, contents) => writeFileSync(join(fixture, path), contents);
  mkdirSync(join(fixture, 'scripts'));
  mkdirSync(join(fixture, 'tests/helpers'), { recursive: true });
  for (const file of ['ci-route.mjs', 'g1-evidence.mjs', 'g1-shard.mjs', 'g1-conditional-skips.json',
    'verification-command.mjs', 'update-g1-case-inventory.mjs']) {
    copyFileSync(join(repo, 'scripts', file), join(fixture, 'scripts', file));
  }
  copyFileSync(join(repo, 'tests/helpers/sparsevec-readiness.ts'),
    join(fixture, 'tests/helpers/sparsevec-readiness.ts'));
  symlinkSync(join(repo, 'node_modules'), join(fixture, 'node_modules'), 'dir');
  write(fixturePath, `import { it } from 'vitest';
import { includeRequiredCase } from './registration-profile.mjs';
it('control', () => {});
if (includeRequiredCase) it('required case', () => {});
`);
  write('tests/registration-profile.mjs', 'export const includeRequiredCase = true;\n');
  git('init', '-q');
  git('config', 'user.name', 'G1 fixture');
  git('config', 'user.email', 'g1@example.invalid');
  git('add', 'scripts', 'tests');
  const collect = (...args) => execFileSync(process.execPath, ['scripts/update-g1-case-inventory.mjs', ...args],
    { cwd: fixture, env, encoding: 'utf8' });
  collect();
  git('add', 'scripts/g1-case-inventory.json');
  git('commit', '-qm', 'previously reviewed inventory');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const originalSource = git('rev-parse', 'HEAD:' + fixturePath);
  write('tests/registration-profile.mjs', 'export const includeRequiredCase = false;\n');
  assert.match(collect(), /Collected 0 of 1 tracked test files/);
  collect('--full');
  git('add', 'tests/registration-profile.mjs', 'scripts/g1-case-inventory.json');
  git('commit', '-qm', 'shared profile change and refreshed inventory');
  assert.equal(git('rev-parse', 'HEAD:' + fixturePath), originalSource);
  const inventory = readCaseInventory(fixture, new Set([fixturePath]));
  assert.equal(inventory.get(fixturePath).size, 1);
  const evidence = join(fixture, 'evidence');
  const run = spawnSync(process.execPath, ['scripts/g1-shard.mjs', '1', '1', evidence], {
    cwd: fixture, env, encoding: 'utf8', timeout: 30_000,
  });
  assert.ifError(run.error);
  const output = run.stdout + run.stderr;
  assert.equal(run.status, 1, output + '\nmanifest=' + existsSync(join(evidence, 'identity.json')));
  assert.match(output, /G1 inventory lost a reviewed case in unchanged test source.*required case/);
  assert.equal(existsSync(join(evidence, 'identity.json')), false);

  const verify = () => {
    const files = new Set(git('ls-files', 'tests/*.test.ts').split('\n'));
    const identity = { base: git('rev-parse', 'origin/main'), checkout: git('rev-parse', 'HEAD') };
    return verifyInventoryBaseline(fixture, identity, readCaseInventory(fixture, files));
  };
  git('mv', fixturePath, 'tests/renamed.test.ts');
  assert.match(collect(), /Collected 1 of 1 tracked test files/);
  git('add', 'scripts/g1-case-inventory.json');
  git('commit', '-qm', 'byte-identical rename');
  assert.throws(verify, /unchanged test source tests\/renamed.test.ts/);

  write('tests/renamed.test.ts', "import { it } from 'vitest'; it('replacement for the explicitly revised test file', () => {});");
  write('tests/new.test.ts', "import { it } from 'vitest'; it('new test file', () => {});");
  git('add', 'tests');
  assert.match(collect(), /Collected 2 of 2 tracked test files/);
  git('add', 'scripts/g1-case-inventory.json');
  git('commit', '-qm', 'explicit test replacement and addition');
  assert.equal(verify(), git('rev-parse', 'origin/main'));

  git('rm', 'tests/renamed.test.ts');
  assert.match(collect(), /Collected 0 of 1 tracked test files/);
  git('add', 'scripts/g1-case-inventory.json');
  git('commit', '-qm', 'remove obsolete test file');
  assert.equal(verify(), git('rev-parse', 'origin/main'));
});

test('formal evidence binds both protected destinations and rejects stale or unrelated checkouts', t => {
  const dir = mkdtempSync(join(tmpdir(), 'g1-target-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const git = (...args) => execFileSync('git', args, {cwd:dir,encoding:'utf8',stdio:'pipe'}).trim();
  git('init','-q'); git('config','user.email','ci@example.invalid'); git('config','user.name','fixture');
  const commit = (value) => {writeFileSync(join(dir,'file'),value); git('add','file'); git('commit','-qm','fixture'); return git('rev-parse','HEAD');};
  const rootCommit=commit('root'), base=commit('base'), intermediate=commit('intermediate'), head=commit('head');
  const checkout=git('commit-tree','HEAD^{tree}','-p',base,'-p',head,'-m','fixture merge');
  const path=join(dir,'.git','event.json'), repo={full_name:'fixture/repo'}, target='integration/dot-v1';
  const env={GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:repo.full_name,GITHUB_RUN_ID:'1',GITHUB_RUN_ATTEMPT:'1',
    GITHUB_EVENT_PATH:path,GITHUB_REF:'refs/pull/9/merge',GITHUB_EVENT_NAME:'pull_request',GITHUB_SHA:checkout};
  const identity=(payload,overrides={})=>{writeFileSync(path,JSON.stringify(payload));return checkoutIdentity(dir,{...env,...overrides});};
  const pr=(ref,opts={})=>({repository:repo,number:9,pull_request:{base:{ref,repo,sha:base},head:{repo,sha:head},...opts}});
  git('checkout','--detach',checkout);
  git('update-ref','refs/remotes/pull/9/merge',checkout);
  for (const branch of ['main', target]) {
    git('update-ref','refs/remotes/origin/'+branch,base);
    const verified = identity(pr(branch));
    assert.equal(verified.target,branch);
    assert.equal(g1ShardTimeout(verified), branch === target ? 3_600_000 : 1_800_000);
  }
  assert.equal(g1ShardTimeout(identity(pr('main'), {GOVERNANCE_TARGET:target})), 1_800_000);
  assert.throws(()=>identity(pr('unknown'), {GOVERNANCE_TARGET:target}));
  assert.throws(()=>identity(pr(target), {GITHUB_EVENT_NAME:'workflow_dispatch', GOVERNANCE_TARGET:target}));
  assert.throws(()=>identity(pr(target,{head:{repo:{full_name:'other/repo'},sha:head}})));
  assert.throws(()=>identity(pr(target,{head:{repo,sha:intermediate}})));
  assert.throws(()=>identity(pr(target),{GITHUB_SHA:base}));
  git('update-ref','refs/remotes/origin/'+target,head);
  assert.throws(()=>identity(pr(target))); // real base drift, even with a matching merge checkout
  git('update-ref','refs/remotes/origin/'+target,base);
  git('update-ref','refs/remotes/pull/9/merge',base);
  assert.throws(()=>identity(pr(target)));
  const ref='refs/heads/'+target;
  git('checkout','--detach',head); git('update-ref','refs/remotes/origin/'+target,head);
  const push={repository:repo,before:base,after:head,ref};
  const pushed=(patch={},extra={})=>identity({...push,...patch},{GITHUB_REF:ref,GITHUB_EVENT_NAME:'push',GITHUB_SHA:head,...extra});
  assert.equal(pushed().base,base); // multi-commit fast forward
  assert.equal(g1ShardTimeout(pushed()),3_600_000);
  const mainRef='refs/heads/main';
  assert.equal(g1ShardTimeout(identity({...push,ref:mainRef},{GITHUB_REF:mainRef,GITHUB_EVENT_NAME:'push',GITHUB_SHA:head,GOVERNANCE_TARGET:target})),1_800_000);
  assert.throws(()=>pushed({before:checkout})); // sibling graph
  assert.throws(()=>pushed({before:'0'.repeat(40)}));
  assert.throws(()=>pushed({after:rootCommit}));
  assert.throws(()=>pushed({ref:'refs/heads/main'}));
  const locally=checkoutIdentity(dir,{GOVERNANCE_TARGET:target});
  assert.equal(locally.base,head); assert.equal(locally.repository,'local');
  assert.equal(g1ShardTimeout(locally),1_800_000);
  assert.equal(g1ShardTimeout({target:'unknown', event:'pull_request'}),1_800_000);
  assert.equal(g1ShardTimeout({target, event:'local'}),1_800_000);
  assert.equal(checkoutIdentity(dir,{}).base,base);
  assert.throws(()=>checkoutIdentity(dir,{GOVERNANCE_TARGET:'unknown'}));
});

test('balances the previously unweighted review and switch suites using protected-run timings', () => {
  // #53222768073: review=447s, canonical=413s, switch=162s, new=1s.
  // The old 14-entry table put BOTH review and switch on the same executor
  // (and gave the largest known run to the other executor by itself).
  const review = 'tests/integration/phase4-caregiver-review-complete.test.ts';
  const canonical = 'tests/integration/digital-use-canonical-no-model.test.ts';
  const switched = 'tests/integration/case-primary-switch-followup-cancellation.test.ts';
  const fresh = 'tests/integration/new-uncalibrated.test.ts';
  const snapshot = new Set([fresh, switched, canonical, review]);
  const bins = partitionTests(snapshot, 2);
  assert.deepEqual(bins, [new Set([review, fresh]), new Set([canonical, switched])]);
  assert.deepEqual(bins, partitionTests(new Set([...snapshot].reverse()), 2));
});

test('assigns every current tracked test and an unseen file exactly once, without resurrecting removed tests', () => {
  const current = new Set(execFileSync('git', ['ls-files', '-z', '--', 'tests/'], {
    cwd: fileURLToPath(new URL('../..', import.meta.url)), encoding: 'utf8',
  }).split('\0').filter((name) => name.endsWith('.test.ts')));
  const removed = 'tests/integration/phase4-caregiver-review-complete.test.ts';
  current.delete(removed);
  current.add('tests/ci-sharding-new.test.ts');
  const bins = partitionTests(current, 2);
  const seen = [...bins[0], ...bins[1]];
  assert.equal(seen.length, current.size);
  assert.deepEqual(new Set(seen), current);
  assert.deepEqual(bins, partitionTests(new Set([...current].reverse()), 2));
});
