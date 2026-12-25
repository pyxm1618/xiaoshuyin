import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync, readFileSync } from 'node:fs';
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

test('existing Case R2 planning requires full verification', (t) => {
  const f = fixture(t);
  const plan = 'specs/002-case-core/plan.md';
  f.add(plan, '# Plan\n\n## Verification Plan\nOriginal command\n\n## Scope\nOld scope');
  const base = f.commit();
  f.add(plan, '# Plan\n\n## Verification Plan\nOriginal command\n\n## Scope\nNew scope');
  assert.equal(classify(f.root, base, f.commit(), true).route, 'full');
  f.add(plan, '# Plan\n\n## Verification Plan\nChanged command\n\n## Scope\nNew scope');
  assert.equal(classify(f.root, base, f.commit(), true).route, 'full');
});

for (const [name, statement] of [
  ['authorization helper', 'if (nowEpochMs === 0) void observeControls(...([] as unknown as Parameters<typeof observeControls>));'],
  ['repository helper', 'if (nowEpochMs === 0) void getCaseById(...([] as unknown as Parameters<typeof getCaseById>));'],
  ['scheduled side effect', 'if (nowEpochMs === 0) setTimeout(() => { throw new Error("unexpected side effect"); }, 0);'],
]) {
  test(`production source with ${name} requires full verification`, (t) => {
    const f = fixture(t);
    const file = 'apps/server/api/src/ai/context-builder/build.ts';
    const ordinary = 'export function ordinaryAuthorization() { return false; }\n';
    f.add(file, ordinary);
    const base = f.commit();
    f.add(file, `import { resolveTaskModelRoute } from '../task-model-registry/index.js';
${ordinary}
/**
 * The trusted task owner supplies the bound request and clock.
 */
export function resolveControlledRouteBudget(
  ownerRequest: Parameters<typeof resolveTaskModelRoute>[0],
  nowEpochMs: number | undefined,
) {
  ${statement}
  return resolveTaskModelRoute(ownerRequest, nowEpochMs);
}
`);
    assert.equal(classify(f.root, base, f.commit(), true).route, 'full');
  });
}

test('a prospective planning file is protected if an executable baseline consumer already names it', (t) => {
  const f = fixture(t);
  f.add('tests/architecture/planning-input.test.ts', "readFileSync('specs/999-fixture/spec.md');");
  const base = f.commit();
  f.add('specs/999-fixture/spec.md');
  assert.equal(classify(f.root, base, f.commit(), true).route, 'full');
});


const ciWorkflow = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
const governanceWorkflow = readFileSync(new URL('../../.github/workflows/spec-governance.yml', import.meta.url), 'utf8');
const protectedPolicy = readFileSync(new URL('../ci-route.mjs', import.meta.url), 'utf8');

function runBlock(workflow, marker) {
  const tail = workflow.slice(workflow.indexOf(marker));
  assert.ok(tail.startsWith(marker), 'workflow step missing');
  const block = tail.match(/^        run: \|\n((?:^          .*\n)+)/m);
  assert.ok(block, 'workflow shell block missing');
  return block[1].split('\n').map(line => line.slice(10)).join('\n');
}

test('status-only transitions cannot start or supersede either formal workflow', () => {
  for (const workflow of [ciWorkflow, governanceWorkflow]) {
    const trigger = workflow.match(/^  pull_request:\n    branches: \[main, integration\/dot-v1\]\n    types: \[([^\]]+)\]/m);
    assert.ok(trigger);
    assert.deepEqual(trigger[1].split(', '), ['opened', 'synchronize', 'reopened']);
    assert.match(workflow, /^  push:\n    branches: \[main, integration\/dot-v1\]/m);
    assert.match(workflow, /cancel-in-progress:.*github\.event_name == 'pull_request'/);
  }
});

function routeFixture(t, change) {
  const f = fixture(t);
  f.add('scripts/ci-route.mjs', protectedPolicy);
  const base = f.commit();
  f.git('update-ref', 'refs/remotes/origin/main', base);
  f.git('update-ref', 'refs/remotes/origin/integration/dot-v1', base);
  change(f);
  const head = f.commit();
  const tree = f.git('rev-parse', 'HEAD^{tree}');
  const checkout = f.git('commit-tree', tree, '-p', base, '-p', head, '-m', 'synthetic PR merge');
  f.git('checkout', '--detach', checkout);
  f.git('update-ref', 'refs/remotes/pull/5/merge', checkout);
  const event = join(f.root, 'event.json');
  const output = join(f.root, 'output.txt');
  return {
    ...f,
    route({attempt = '1', draft = true, eventName = 'pull_request', eventBase = base, eventCheckout = checkout, target = 'main', repo = 'fixture/repo', ref = 'refs/pull/5/merge', eventHead = head} = {}) {
      writeFileSync(event, JSON.stringify({number:5, repository:{full_name:'fixture/repo'}, pull_request: {base: {ref:target, sha:eventBase, repo:{full_name:'fixture/repo'}}, head:{sha:eventHead, repo:{full_name:repo}}, draft}}));
      writeFileSync(output, '');
      const run = spawnSync('bash', ['-c', runBlock(ciWorkflow, '        id: classify')], {
        cwd: f.root, encoding: 'utf8', env: {...process.env, GITHUB_EVENT_NAME: eventName,
          GITHUB_REPOSITORY:'fixture/repo', GITHUB_REF:ref, GITHUB_RUN_ATTEMPT: attempt, GITHUB_EVENT_PATH: event, GITHUB_SHA: eventCheckout,
          EVENT_BASE: eventBase, RUNNER_TEMP: f.root, GITHUB_OUTPUT: output},
      });
      assert.equal(run.status, 0, run.stderr || run.error?.message);
      const fields = Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map(line => {
        const index = line.indexOf('=');
        return [line.slice(0, index), line.slice(index + 1)];
      }));
      const decision = JSON.parse(fields.decision);
      assert.equal(fields.mode, decision.route);
      return decision.route;
    },
    base, head,
    checkout,
  };
}

for (const [expected, change] of [
  ['notes', ({add}) => add('specs/999-new/spec.md', '# Planning')],
  ['targeted', ({add}) => add('tests/domain/example.test.ts', 'new test source')],
  ['full', ({add}) => add('packages/domain/src/shared.ts', 'production change')],
]) {
  test('actual route step: ' + expected + ' first attempt and explicit formal re-run', (t) => {
    const f = routeFixture(t, change);
    assert.equal(f.route(), expected);
    assert.equal(f.route({target:'integration/dot-v1'}), expected);
    assert.equal(f.route({target:'other'}), 'full');
    assert.equal(f.route({repo:'fork/repo'}), 'full');
    assert.equal(f.route({eventHead:f.base}), 'full');
    assert.equal(f.route({ref:'refs/pull/4/merge'}), 'full');
    f.git('update-ref', 'refs/remotes/origin/integration/dot-v1', f.checkout);
    assert.equal(f.route({target:'integration/dot-v1'}), 'full');
    assert.equal(f.route({attempt: '2'}), 'full');
    assert.equal(f.route({attempt: '3'}), 'full');
    assert.equal(f.route({attempt: ''}), 'full');
    assert.equal(f.route({draft: false}), 'full');
    assert.equal(f.route({eventName: 'push'}), 'full');
    assert.equal(f.route({eventBase: '0'.repeat(40)}), 'full');
    assert.equal(f.route({eventCheckout: '0'.repeat(40)}), 'full');
    f.git('update-ref', 'refs/remotes/origin/main', f.checkout);
    assert.equal(f.route(), 'full');
  });
}

test('formal required-check wrapper cannot turn feedback-only, failed or skipped work green', () => {
  const shell = runBlock(ciWorkflow, '      - name: Require a passing formal job');
  for (const [route, formal, expected] of [
    ['notes', 'skipped', 1], ['targeted', 'success', 1], ['full', 'failure', 1],
    ['full', 'cancelled', 1], ['full', 'skipped', 1], ['full', '', 1], ['full', 'success', 0],
  ]) {
    const run = spawnSync('bash', ['-c', shell], {encoding: 'utf8', env: {...process.env, ROUTE: route, FORMAL_RESULT: formal}});
    assert.equal(run.status, expected, route + '/' + formal);
  }
});

test('the governance workflow exports a verified target and comparison base or stops', t => {
  const f = routeFixture(t, ({add}) => add('tests/domain/example.test.ts','changed'));
  const run = (payload, eventName, ref, sha, expected) => {
    const path=join(f.root,'.git','event.json'), out=join(f.root,'.git','env');
    writeFileSync(out,''); writeFileSync(path,JSON.stringify(payload));
    const result=spawnSync('bash',['-e','-o','pipefail','-c',
      runBlock(governanceWorkflow,'      - name: Bind both governance checks')],{cwd:f.root,encoding:'utf8',
      env:{...process.env,GITHUB_EVENT_PATH:path,GITHUB_EVENT_NAME:eventName,GITHUB_REF:ref,
        GITHUB_ENV:out,GITHUB_REPOSITORY:'fixture/repo',GITHUB_SHA:sha}});
    if (!expected) {assert.notEqual(result.status,0);assert.equal(readFileSync(out,'utf8'),'');return;}
    assert.equal(result.status,0,result.stderr);
    assert.deepEqual(readFileSync(out,'utf8').trim().split('\n'),expected);
  };
  const target='integration/dot-v1', repo={full_name:'fixture/repo'};
  const pr={number:5,repository:repo,pull_request:{base:{repo,ref:target,sha:f.base},head:{repo,sha:f.head}}};
  run(pr,'pull_request','refs/pull/5/merge',f.checkout,['GOVERNANCE_TARGET='+target,'GOVERNANCE_BASE='+f.base]);
  run(pr,'pull_request','refs/pull/4/merge',f.checkout,null);
  f.git('checkout','--detach',f.head);
  for(const branch of [target,'main']) {
    const ref='refs/heads/'+branch;
    f.git('update-ref','refs/remotes/origin/'+branch,f.head);
    run({repository:repo,before:f.base,after:f.head,ref},'push',ref,f.head,
      ['GOVERNANCE_TARGET='+branch,'GOVERNANCE_BASE='+(branch==='main'?f.head:f.base)]);
  }
  assert.equal((governanceWorkflow.match(/secrets\.GOVERNANCE_READ_TOKEN/g)||[]).length,1);
  assert.match(governanceWorkflow,/github.event_name == 'push' && github.ref == 'refs\/heads\/main' && github.ref_protected && secrets.GOVERNANCE_READ_TOKEN/);
});
