import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertShardCheckout, readCaseInventory, readConditionalSkips, trackedTestFiles, validateReport, verifyInventoryBaseline } from './g1-evidence.mjs';
import { runVerificationCommand } from './verification-command.mjs';

const root = process.cwd();
const { base, checkout, tree, files, route } = JSON.parse(process.env.CI_DECISION);
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
if (route !== 'targeted' || !Array.isArray(files) || files.length < 1 || files.length > 5 ||
    !files.every((file) => /^tests\/(?:domain|ai|architecture)\/[a-z0-9-]+\.test\.ts$/.test(file)) ||
    !/^[a-f0-9]{40}$/.test(base) || checkout !== git('rev-parse', 'HEAD') ||
    tree !== git('rev-parse', 'HEAD^{tree}')) {
  throw new Error('Invalid targeted CI decision');
}
assertShardCheckout(root, { checkout, tree }, 'before targeted tests');
const expected = readCaseInventory(root, trackedTestFiles(root));
verifyInventoryBaseline(root, { base, checkout }, expected);
const directory = mkdtempSync(join(process.env.RUNNER_TEMP, 'draft-targeted-'));
const report = join(directory, 'vitest-results.json');
const exit = await runVerificationCommand('bunx', [
  'vitest', 'run', '--allowOnly=false', '--retry=0', '--maxWorkers=1',
  '--reporter=verbose', '--reporter=json', `--outputFile.json=${report}`, ...files,
], { cwd: root, label: 'Draft targeted tests', timeout: 180_000 });
if (exit !== 0) process.exit(exit);
assertShardCheckout(root, { checkout, tree }, 'before checking targeted results');
const { passed, skipped } = validateReport(JSON.parse(readFileSync(report)), root,
  new Set(files), readConditionalSkips(), expected);
console.log(`Draft results only: ${passed} passed, ${skipped} known conditional skips`);
