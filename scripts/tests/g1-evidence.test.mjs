import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  partitionTests, readShardReports, sha256, validateReport, validateIdentity,
} from '../g1-evidence.mjs';
import { runVerificationCommand } from '../verification-command.mjs';

const root = '/checkout';
const files = new Set(['tests/case.test.ts', 'tests/special.test.ts']);
const skips = new Set([JSON.stringify(['tests/special.test.ts', 'special'])]);

function report() {
  return {
    success: true, numTotalTests: 2, numPassedTests: 1, numPendingTests: 1,
    numFailedTests: 0, numTodoTests: 0,
    testResults: [
      { name: '/checkout/tests/case.test.ts', status: 'passed',
        assertionResults: [{ fullName: 'case', status: 'passed' }] },
      { name: '/checkout/tests/special.test.ts', status: 'passed',
        assertionResults: [{ fullName: 'special', status: 'skipped' }] },
    ],
  };
}

test('reconciles each expected file, test result and known conditional skip', () => {
  assert.deepEqual(validateReport(report(), root, files, skips), { passed: 1, skipped: 1 });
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
    assert.throws(() => validateReport(result, root, files, skips), error);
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
    shardReport.numPassedTests = index === 0 ? 1 : 0;
    shardReport.numPendingTests = 1 - shardReport.numPassedTests;
    const raw = JSON.stringify(shardReport);
    writeFileSync(join(artifact, 'vitest-results.json'), raw);
    writeFileSync(join(artifact, 'identity.json'), JSON.stringify({
      identity, shard: index + 1, count: 2, workspace: root, reportSha256: sha256(raw),
    }));
  }

  const reconcile = (expected = identity) => readShardReports(directory, '/consumer', shards, skips, expected);
  const merged = reconcile();
  assert.deepEqual(validateReport(merged, '/consumer', files, skips), { passed: 1, skipped: 1 });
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
