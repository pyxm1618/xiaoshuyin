import { execFileSync } from 'node:child_process';
import { protectedTarget, protectedEventIdentity } from './ci-route.mjs';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';

// Reviewed protected-run timing snapshot, in seconds. Refresh/verify via g1-shard-timings.md.
// This is a scheduling hint only: the tracked test inventory chooses what runs.
const FILE_WEIGHTS = new Map([
  ['tests/ai-eval/professional-retrieval/integration.test.ts', 7],
  ['tests/ai/dense-sparse-hybrid-retrieval-live.test.ts', 2],
  ['tests/architecture/intervention-authority-guard.test.ts', 4],
  ['tests/architecture/task-model-registry-boundary.test.ts', 2],
  ['tests/db/case-maintenance-entry.test.ts', 5],
  ['tests/db/compliance-feature-policy-schema.test.ts', 2],
  ['tests/db/current-goal-observation-source.test.ts', 3],
  ['tests/db/dense-retrieval.integration.test.ts', 19],
  ['tests/db/family-alliance-assertion-bodies.test.ts', 5],
  ['tests/db/family-memory.test.ts', 5],
  ['tests/db/finding21-effective-window-db.test.ts', 5],
  ['tests/db/goal-responsibility-evidence-upgrade.test.ts', 2],
  ['tests/db/goal-self-responsibility-commit.test.ts', 15],
  ['tests/db/migration-atomicity.test.ts', 42],
  ['tests/db/migration-case-primary-switch-upgrade.test.ts', 2],
  ['tests/db/migration-case-status-paused-removal.test.ts', 4],
  ['tests/db/migration-consent-supplemental-upgrade.test.ts', 5],
  ['tests/db/migration-upgrade-evidence.test.ts', 2],
  ['tests/db/phase4-caregiver-current-confirmed-return.test.ts', 14],
  ['tests/db/phase4-caregiver-draft-persistence.test.ts', 16],
  ['tests/db/phase4-caregiver-review-protection-observation.test.ts', 22],
  ['tests/db/phase4-caregiver-review-wait.test.ts', 4],
  ['tests/db/problem-formulations-main009-upgrade.test.ts', 2],
  ['tests/db/referral.test.ts', 2],
  ['tests/eval/professional-retrieval-gold-consumer.test.ts', 2],
  ['tests/eval/professional-retrieval-gold-validator.test.ts', 7],
  ['tests/integration/a2001-model-purpose.test.ts', 29],
  ['tests/integration/a2001-purpose-consumption.test.ts', 10],
  ['tests/integration/ai-task-expiry.test.ts', 52],
  ['tests/integration/ai-task-runtime-a2001-seam.test.ts', 4],
  ['tests/integration/ai-task-runtime-host.test.ts', 96],
  ['tests/integration/ai-task-runtime-lifecycle.test.ts', 6],
  ['tests/integration/ai-task-runtime-sdk.test.ts', 6],
  ['tests/integration/case-caregiver-closure.test.ts', 29],
  ['tests/integration/case-maintenance-entry.test.ts', 82],
  ['tests/integration/case-primary-switch-authorization-fault.test.ts', 2],
  ['tests/integration/case-primary-switch-followup-cancellation.test.ts', 162],
  ['tests/integration/case-recurrence.test.ts', 7],
  ['tests/integration/case-return-read.test.ts', 26],
  ['tests/integration/cases-authorization-error-classification.test.ts', 6],
  ['tests/integration/consent-revoke-serialization.test.ts', 7],
  ['tests/integration/consent-revoke.test.ts', 2],
  ['tests/integration/current-goal-observation-source.test.ts', 130],
  ['tests/integration/current-goal-read.test.ts', 41],
  ['tests/integration/data-request-own-message-scope.test.ts', 50],
  ['tests/integration/data-request-scope-review-claim.test.ts', 6],
  ['tests/integration/data-requests.test.ts', 7],
  ['tests/integration/dense-sparse-hybrid-retrieval.test.ts', 36],
  ['tests/integration/digital-use-01004-routed-reactivation.test.ts', 5],
  ['tests/integration/digital-use-a5001-authority-reconciled.test.ts', 6],
  ['tests/integration/digital-use-canonical-no-model.test.ts', 413],
  ['tests/integration/digital-use-content-contract.test.ts', 4],
  ['tests/integration/digital-use-family-alliance-capacity.test.ts', 8],
  ['tests/integration/digital-use-family-alliance-runtime.test.ts', 11],
  ['tests/integration/digital-use-m1-recheck-narrow-source.test.ts', 19],
  ['tests/integration/digital-use-m1-same-case-recheck.test.ts', 36],
  ['tests/integration/digital-use-return-initial-statement-confirmation.test.ts', 14],
  ['tests/integration/digital-use-review-runtime-authority-reconciled.test.ts', 11],
  ['tests/integration/digital-use-runtime-hardening.test.ts', 38],
  ['tests/integration/digital-use-vertical-convergence.test.ts', 81],
  ['tests/integration/family-memory-policy-cutoff.test.ts', 14],
  ['tests/integration/family-memory-queue.test.ts', 58],
  ['tests/integration/family-memory.test.ts', 6],
  ['tests/integration/first-goal-baseline-recovery.test.ts', 22],
  ['tests/integration/goal-self-responsibility.test.ts', 4],
  ['tests/integration/guard-scope.test.ts', 47],
  ['tests/integration/identity-binding-gate2-barrier-matrix.test.ts', 6],
  ['tests/integration/identity-binding-slice4-e2e.test.ts', 2],
  ['tests/integration/intervention-eligibility-snapshot.test.ts', 22],
  ['tests/integration/intervention-protected-use-concurrency.test.ts', 11],
  ['tests/integration/intervention-protected-use.test.ts', 6],
  ['tests/integration/lexical-hybrid-retrieval.test.ts', 16],
  ['tests/integration/messages-authorization-error-classification.test.ts', 3],
  ['tests/integration/openapi-semantic-equivalence.test.ts', 6],
  ['tests/integration/own-confirmed-return-export.test.ts', 62],
  ['tests/integration/own-observed-member-names.test.ts', 5],
  ['tests/integration/participations-compliance.test.ts', 2],
  ['tests/integration/participations-create-authorization-order.test.ts', 5],
  ['tests/integration/phase4-caregiver-current-confirmed-return.test.ts', 56],
  ['tests/integration/phase4-caregiver-current-own-draft.test.ts', 34],
  ['tests/integration/phase4-caregiver-current-own-pending-confirmation.test.ts', 50],
  ['tests/integration/phase4-caregiver-execution-feedback.test.ts', 174],
  ['tests/integration/phase4-caregiver-own-closed-execution-reference.test.ts', 21],
  ['tests/integration/phase4-caregiver-relogin.test.ts', 35],
  ['tests/integration/phase4-caregiver-review-complete.test.ts', 447],
  ['tests/integration/phase4-caregiver-review-protection-observation.test.ts', 129],
  ['tests/integration/phase4-caregiver-review-wait.test.ts', 35],
  ['tests/integration/phase4-caregiver-trusted-commit.test.ts', 2],
  ['tests/integration/phase4-caregiver-voluntary-plan-pause.test.ts', 33],
  ['tests/integration/phase5-e-http-observability.test.ts', 18],
  ['tests/integration/problem-formulation-m1-manual-provenance.test.ts', 52],
  ['tests/integration/problem-formulation-material-recheck.test.ts', 63],
  ['tests/integration/problem-formulation-review-state-authority.test.ts', 2],
  ['tests/integration/problem-formulations-concurrency.test.ts', 2],
  ['tests/integration/problem-formulations-remediation-evidence.test.ts', 2],
  ['tests/integration/problem-formulations-t835-idempotency.test.ts', 3],
  ['tests/integration/referral.test.ts', 32],
  ['tests/integration/safety-resolver-staff-authority.test.ts', 4],
  ['tests/integration/safety-saved-message.test.ts', 6],
  ['tests/integration/sleep-intervention.test.ts', 11],
  ['tests/integration/staff-authority-target-selection.test.ts', 16],
  ['tests/integration/staff-current-safety-hold.test.ts', 17],
  ['tests/integration/staff-professional-knowledge-candidate-list.test.ts', 4],
  ['tests/integration/staff-professional-knowledge-released-versions.test.ts', 14],
  ['tests/integration/workline-c-remediation.test.ts', 5],
  ['tests/professional-knowledge-audit2-remediation.integration.test.ts', 3],
  ['tests/professional-knowledge-consumption.integration.test.ts', 4],
  ['tests/professional-knowledge-reviewed-definition.integration.test.ts', 32],
  ['tests/professional-publication-use-guard.integration.test.ts', 35],
  ['tests/scenes/digital-use/architecture-guard.test.ts', 2],
  ['tests/unit/sleep-intervention.test.ts', 3],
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
  const { GITHUB_ACTIONS, GITHUB_RUN_ATTEMPT, GITHUB_RUN_ID } = env;
  if (GITHUB_ACTIONS !== 'true') {
    const target = protectedTarget(env.GOVERNANCE_TARGET ?? 'main');
    const base = git('rev-parse', `refs/remotes/origin/${target}`);
    return {
      repository: 'local', event: 'local', ref: git('rev-parse', '--abbrev-ref', 'HEAD'), target,
      head: checkout, base, checkout, tree, mergeBase: git('merge-base', base, checkout),
      runId: GITHUB_RUN_ID || `local-${process.pid}`, runAttempt: GITHUB_RUN_ATTEMPT || '1',
    };
  }
  if (!GITHUB_RUN_ID || !GITHUB_RUN_ATTEMPT) throw new Error('Invalid Actions run identity');
  const identity = protectedEventIdentity(root, env);
  return {...identity, mergeBase: git('merge-base', identity.base, identity.head),
    runId: GITHUB_RUN_ID, runAttempt: GITHUB_RUN_ATTEMPT};
}

// Select only from the checkoutIdentity result, after the shard preflight.
// Local GOVERNANCE_TARGET (or another raw environment override) does not
// qualify for the longer protected-integration budget.
export function g1ShardTimeout(identity) {
  return identity.target === 'integration/dot-v1' &&
    (identity.event === 'pull_request' || identity.event === 'push') ? 3_600_000 : 1_800_000;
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
