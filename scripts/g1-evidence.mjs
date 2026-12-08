import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';

// Rounded slow-file timings (seconds) from the successful main run 47771225508/2.
// Unlisted and newly added files still run, with the default weight.
const FILE_WEIGHTS = new Map([
  ['tests/integration/digital-use-canonical-no-model.test.ts', 283],
  ['tests/integration/phase4-caregiver-execution-feedback.test.ts', 224],
  ['tests/integration/intervention-eligibility-snapshot.test.ts', 46],
  ['tests/professional-publication-use-guard.integration.test.ts', 41],
  ['tests/integration/dense-sparse-hybrid-retrieval.test.ts', 34],
  ['tests/integration/digital-use-vertical-convergence.test.ts', 31],
  ['tests/integration/digital-use-review-runtime-authority-reconciled.test.ts', 29],
  ['tests/integration/intervention-protected-use-concurrency.test.ts', 29],
  ['tests/integration/digital-use-family-alliance-runtime.test.ts', 18],
  ['tests/db/dense-retrieval.integration.test.ts', 18],
  ['tests/integration/lexical-hybrid-retrieval.test.ts', 15],
  ['tests/integration/intervention-protected-use.test.ts', 15],
  ['tests/integration/digital-use-runtime-hardening.test.ts', 14],
  ['tests/integration/guard-scope.test.ts', 14],
]);
const weight = (file) => FILE_WEIGHTS.get(file) ?? 1;

export function partitionTests(files, count) {
  if (!Number.isInteger(count) || count < 1 || count > files.size) {
    throw new Error(`Invalid G1 shard count: ${count}`);
  }
  const shards = Array.from({ length: count }, () => ({ files: new Set(), weight: 0 }));
  const ordered = [...files].sort().sort((a, b) => weight(b) - weight(a));
  for (const file of ordered) {
    const shard = shards.reduce((lightest, next) => next.weight < lightest.weight ? next : lightest);
    shard.files.add(file);
    shard.weight += weight(file);
  }
  return shards.map((shard) => shard.files);
}

export function trackedTestFiles(root) {
  const listing = execFileSync('git', ['ls-files', '-z', '--', 'tests/'], { cwd: root, encoding: 'utf8' });
  return new Set(listing.split('\0').filter((file) => file.endsWith('.test.ts')));
}

export function readConditionalSkips() {
  // Exact assertion identities from the reviewed main CI run
  // 47771225508 (attempt 2). Opt-in suites retain their dedicated execution paths.
  const skips = JSON.parse(readFileSync(new URL('./g1-conditional-skips.json', import.meta.url), 'utf8'));
  return new Set(skips.map((entry) => JSON.stringify(entry)));
}

const CASE_INVENTORY = 'scripts/g1-case-inventory.json';
// Independently reviewed first-admission inventory, before Main contains one.
// Full-history checkouts fetch this repository tag independently of PR branches.
const FIRST_REVIEWED_INVENTORY_REF = 'refs/tags/g1-inventory-bootstrap-v1';
const FIRST_REVIEWED_INVENTORY = '907dd714f9696b126e092dc6b7466c0666e122f4';

function countCaseIdentities(cases, file) {
  if (!Array.isArray(cases) || !cases.length || cases.some((parts) =>
    !Array.isArray(parts) || !parts.length || parts.some((part) => typeof part !== 'string'))) {
    throw new Error(`Invalid G1 case inventory for ${file}`);
  }
  const counts = new Map();
  for (const parts of cases) {
    const key = JSON.stringify(parts);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

export function readCaseInventory(root, files) {
  const inventory = JSON.parse(readFileSync(join(root, CASE_INVENTORY), 'utf8'));
  const missing = [...files].filter((file) => !Object.hasOwn(inventory, file));
  const obsolete = Object.keys(inventory).filter((file) => !files.has(file));
  if (missing.length || obsolete.length) {
    throw new Error(`G1 case inventory file mismatch (missing: ${missing.join(', ')}; obsolete: ${obsolete.join(', ')})`);
  }
  const casesByFile = new Map();
  for (const file of files) {
    const { sourceSha256, cases } = inventory[file];
    if (sha256(readFileSync(join(root, file))) !== sourceSha256) {
      throw new Error(`Stale G1 case inventory for ${file}. Run node scripts/update-g1-case-inventory.mjs and review the diff.`);
    }
    casesByFile.set(file, countCaseIdentities(cases, file));
  }
  return casesByFile;
}

export function verifyInventoryBaseline(root, identity, casesByFile) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  let baseline = identity.base;
  if (!git('ls-tree', baseline, '--', CASE_INVENTORY).trim()) {
    let bootstrap;
    try {
      bootstrap = git('rev-parse', '--verify', FIRST_REVIEWED_INVENTORY_REF + '^{commit}').trim();
    } catch (cause) {
      throw new Error(`Missing first G1 inventory ref ${FIRST_REVIEWED_INVENTORY_REF}; fetch repository tags`, { cause });
    }
    if (bootstrap !== FIRST_REVIEWED_INVENTORY) {
      throw new Error(`First G1 inventory ref must resolve to reviewed commit ${FIRST_REVIEWED_INVENTORY}`);
    }
    baseline = bootstrap;
  }
  const reviewed = JSON.parse(git('show', `${baseline}:${CASE_INVENTORY}`));
  const testBlobs = (revision) => {
    const byPath = new Map();
    for (const entry of git('ls-tree', '-r', '-z', revision, '--', 'tests/').split('\0')) {
      const separator = entry.indexOf('\t');
      const path = entry.slice(separator + 1);
      if (path.endsWith('.test.ts')) byPath.set(path, entry.slice(0, separator).split(' ')[2]);
    }
    return byPath;
  };
  const oldBlobs = testBlobs(baseline);
  const newBlobs = testBlobs(identity.checkout);
  const removedByBlob = new Map();
  for (const [file, blob] of oldBlobs) {
    if (!Object.hasOwn(reviewed, file)) throw new Error(`Missing reviewed G1 inventory for ${file} at ${baseline}`);
    if (!newBlobs.has(file)) {
      const paths = removedByBlob.get(blob) ?? [];
      paths.push(file);
      removedByBlob.set(blob, paths);
    }
  }
  for (const [file, cases] of casesByFile) {
    const blob = newBlobs.get(file);
    if (!blob) throw new Error(`G1 inventory test file is absent from checkout: ${file}`);
    let oldFiles = [];
    if (oldBlobs.get(file) === blob) oldFiles = [file];
    // Preserve coverage across byte-identical moves as well as unchanged paths.
    else if (!oldBlobs.has(file)) oldFiles = removedByBlob.get(blob) ?? [];
    for (const oldFile of oldFiles) {
      for (const [key, count] of countCaseIdentities(reviewed[oldFile].cases, oldFile)) {
        if ((cases.get(key) ?? 0) < count) {
          throw new Error(`G1 inventory lost a reviewed case in unchanged test source ${file}: ${key} (reviewed at ${baseline})`);
        }
      }
    }
  }
  return baseline;
}

export function validateReport(report, root, expectedFiles, allowedSkips, casesByFile) {
  if (report?.success !== true || report.numFailedTests !== 0 || report.numTodoTests !== 0 ||
      report.numFailedTestSuites !== 0 || report.snapshot?.failure !== false) {
    throw new Error('Vitest did not succeed');
  }
  if (!Array.isArray(report.testResults) || expectedFiles.size === 0) {
    throw new Error('Missing test report results or empty expected test inventory');
  }
  const suiteCounts = [report.numTotalTestSuites, report.numPassedTestSuites, report.numPendingTestSuites];
  if (suiteCounts.some((count) => !Number.isSafeInteger(count) || count < 0) ||
      report.numTotalTestSuites !== report.numPassedTestSuites + report.numPendingTestSuites) {
    throw new Error('inconsistent suite totals');
  }
  // Vitest 3.2.7 counts file roots and nested suites. Skip is terminal and
  // contributes to its residual passed-suite count; run, queued and todo do not.
  if (report.numPendingTestSuites !== 0) throw new Error('inconsistent suite terminal states: pending suites in completed G1');
  const seen = new Set();
  let minimumSuites = 0;
  const seenSkips = new Set();
  let passed = 0;
  let skipped = 0;
  for (const file of report.testResults) {
    const path = typeof file?.name === 'string' && isAbsolute(file.name) ? relative(root, file.name) : '';
    if (!expectedFiles.has(path)) throw new Error(`unexpected test file: ${file?.name}`);
    if (seen.has(path)) throw new Error(`duplicate test file: ${path}`);
    seen.add(path);
    if (file.status !== 'passed') throw new Error(`unexpected file status ${file.status}: ${path}`);
    if (!Array.isArray(file.assertionResults) || file.assertionResults.length === 0) {
      throw new Error(`no assertions in test file: ${path}`);
    }
    const expectedCases = casesByFile.get(path);
    if (!expectedCases?.size) throw new Error(`missing expected test cases: ${path}`);
    const remaining = new Map(expectedCases);
    const suitePaths = new Set();
    for (const assertion of file.assertionResults) {
      const label = `${path}: ${assertion.fullName}`;
      if (typeof assertion.fullName !== 'string' || !assertion.fullName) {
        throw new Error(`missing assertion identity: ${path}`);
      }
      if (!Array.isArray(assertion.ancestorTitles) ||
          assertion.ancestorTitles.some((title) => typeof title !== 'string') ||
          typeof assertion.title !== 'string') {
        throw new Error(`missing structured test case identity: ${label}`);
      }
      for (let depth = 1; depth <= assertion.ancestorTitles.length; depth++) {
        suitePaths.add(JSON.stringify(assertion.ancestorTitles.slice(0, depth)));
      }
      const parts = [...assertion.ancestorTitles, assertion.title];
      if (parts.join(' ') !== assertion.fullName) throw new Error(`inconsistent test case identity: ${label}`);
      const key = JSON.stringify(parts);
      const count = remaining.get(key);
      if (!count) throw new Error(`unexpected or excess test case: ${path}: ${key}`);
      if (count === 1) remaining.delete(key);
      else remaining.set(key, count - 1);
      if (assertion.retryCount > 0) throw new Error(`retried assertion: ${label}`);
      if (assertion.status === 'passed') {
        passed++;
      } else if (assertion.status === 'skipped') {
        const identity = JSON.stringify([path, assertion.fullName]);
        if (!allowedSkips.has(identity) || seenSkips.has(identity)) {
          throw new Error(`unexpected skip: ${label}`);
        }
        seenSkips.add(identity);
        skipped++;
      } else {
        throw new Error(`unexpected status ${assertion.status}: ${label}`);
      }
    }
    minimumSuites += 1 + suitePaths.size;
    if (remaining.size) {
      const omissions = [...remaining].map(([key, count]) => `${key} × ${count}`);
      throw new Error(`missing test case: ${path}: ${omissions.join(', ')}`);
    }
  }
  const missing = [...expectedFiles].filter((file) => !seen.has(file));
  if (missing.length) throw new Error(`missing test files: ${missing.join(', ')}`);
  if (report.numTotalTestSuites < minimumSuites) throw new Error('inconsistent suite totals');
  if (report.numTotalTests !== passed + skipped || report.numPassedTests !== passed ||
      report.numPendingTests !== skipped) {
    throw new Error('inconsistent assertion totals');
  }
  return { passed, skipped };
}

export function sha256(contents) {
  return createHash('sha256').update(contents).digest('hex');
}

export function readShardReports(directory, root, shards, allowedSkips, identity, casesByFile) {
  const artifactNames = shards.map((_, index) => shardArtifactName(identity.runAttempt, index + 1));
  const actualNames = new Set(readdirSync(directory));
  const missing = artifactNames.filter((name) => !actualNames.delete(name));
  if (missing.length || actualNames.size) {
    throw new Error(`G1 artifact set mismatch (missing: ${missing.join(', ')}; unexpected: ${[...actualNames].join(', ')})`);
  }
  const testResults = [];
  let numPassedTests = 0;
  let numPendingTests = 0;
  let numPassedTestSuites = 0;
  let numPendingTestSuites = 0;
  for (const [index, name] of artifactNames.entries()) {
    const shardDir = join(directory, name);
    const manifest = JSON.parse(readFileSync(join(shardDir, 'identity.json'), 'utf8'));
    validateIdentity(manifest.identity, identity);
    if (manifest.shard !== index + 1 || manifest.count !== shards.length ||
        !isAbsolute(manifest.workspace ?? '')) {
      throw new Error(`Invalid G1 shard manifest: ${name}`);
    }
    const raw = readFileSync(join(shardDir, 'vitest-results.json'));
    if (sha256(raw) !== manifest.reportSha256) throw new Error(`G1 report digest mismatch: ${name}`);
    const report = JSON.parse(raw);
    const { passed, skipped } = validateReport(report, manifest.workspace, shards[index], allowedSkips, casesByFile);
    numPassedTests += passed;
    numPendingTests += skipped;
    numPassedTestSuites += report.numPassedTestSuites;
    numPendingTestSuites += report.numPendingTestSuites;
    for (const file of report.testResults) {
      testResults.push({ ...file, name: join(root, relative(manifest.workspace, file.name)) });
    }
  }
  return {
    success: true, testResults, numPassedTests, numPendingTests,
    numTotalTests: numPassedTests + numPendingTests, numFailedTests: 0, numTodoTests: 0,
    numTotalTestSuites: numPassedTestSuites + numPendingTestSuites,
    numPassedTestSuites, numPendingTestSuites, numFailedTestSuites: 0, snapshot: { failure: false },
  };
}

export function shardArtifactName(attempt, shard) {
  return `g1-shard-${attempt}-${shard}`;
}

export function validateIdentity(actual, expected) {
  if (!actual || typeof actual !== 'object') throw new Error('missing execution identity');
  for (const [field, value] of Object.entries(expected)) {
    if (!value || actual[field] !== value) throw new Error(`execution identity mismatch: ${field}`);
  }
}

export function checkoutIdentity(root, env = process.env) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const checkout = git('rev-parse', 'HEAD');
  const tree = git('rev-parse', 'HEAD^{tree}');
  const { GITHUB_ACTIONS, GITHUB_EVENT_NAME, GITHUB_EVENT_PATH, GITHUB_REF, GITHUB_REPOSITORY,
    GITHUB_RUN_ATTEMPT, GITHUB_RUN_ID, GITHUB_SHA } = env;
  if (GITHUB_ACTIONS !== 'true') {
    const base = git('rev-parse', 'origin/main');
    return {
      repository: 'local', event: 'local', ref: git('rev-parse', '--abbrev-ref', 'HEAD'),
      head: checkout, base, checkout, tree, mergeBase: git('merge-base', base, checkout),
      runId: GITHUB_RUN_ID || `local-${process.pid}`, runAttempt: GITHUB_RUN_ATTEMPT || '1',
    };
  }
  const payload = JSON.parse(readFileSync(GITHUB_EVENT_PATH, 'utf8'));
  if (!['pull_request', 'push'].includes(GITHUB_EVENT_NAME) || checkout !== GITHUB_SHA ||
      GITHUB_REPOSITORY !== payload.repository?.full_name ||
      !GITHUB_RUN_ID || !GITHUB_RUN_ATTEMPT || !GITHUB_REF) {
    throw new Error('Invalid Actions checkout or run identity');
  }
  const head = GITHUB_EVENT_NAME === 'pull_request' ? payload.pull_request.head.sha : payload.after;
  const base = GITHUB_EVENT_NAME === 'pull_request' ? payload.pull_request.base.sha : payload.before;
  if (GITHUB_EVENT_NAME === 'pull_request') {
    const parents = git('show', '-s', '--format=%P', 'HEAD');
    if (parents !== `${base} ${head}`) throw new Error('PR merge checkout does not match event base and head');
  } else if (head !== checkout || payload.ref !== GITHUB_REF) {
    throw new Error('Main checkout does not match push event');
  }
  return {
    repository: GITHUB_REPOSITORY, event: GITHUB_EVENT_NAME, ref: GITHUB_REF, head, base,
    mergeBase: git('merge-base', base, head), checkout, tree,
    runId: GITHUB_RUN_ID, runAttempt: GITHUB_RUN_ATTEMPT,
  };
}

export function assertShardCheckout(root, identity, phase) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const status = git('status', '--porcelain', '--untracked-files=no', '--ignore-submodules=none');
  if (status) throw new Error(`${phase}: dirty tracked working tree\n${status}`);
  const [checkout, tree] = git('rev-parse', 'HEAD', 'HEAD^{tree}').split('\n');
  if (checkout !== identity.checkout || tree !== identity.tree) {
    throw new Error(`${phase}: checkout or tree changed (HEAD ${checkout}, Tree ${tree}; expected ${identity.checkout}, ${identity.tree})`);
  }
}
