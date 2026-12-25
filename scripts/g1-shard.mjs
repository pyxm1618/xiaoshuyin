import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertShardCheckout, checkoutIdentity, g1ShardTimeout, partitionTests, readCaseInventory, readConditionalSkips,
  sha256, trackedTestFiles, validateReport, verifyInventoryBaseline,
} from './g1-evidence.mjs';
import { runVerificationCommand } from './verification-command.mjs';

async function main() {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const [shardArg, countArg, directory] = process.argv.slice(2);
  const shard = Number(shardArg);
  const count = Number(countArg);
  if (!directory || !Number.isInteger(shard) || shard < 1 || shard > count) {
    throw new Error('Expected G1 shard index, shard count and a fresh report directory');
  }
  const identity = checkoutIdentity(root);
  const trackedFiles = trackedTestFiles(root);
  const files = partitionTests(trackedFiles, count)[shard - 1];
  assertShardCheckout(root, identity, 'before tests');
  const casesByFile = readCaseInventory(root, trackedFiles);
  const baseline = verifyInventoryBaseline(root, identity, casesByFile);
  const skips = readConditionalSkips();
  mkdirSync(directory);
  const reportPath = join(directory, 'vitest-results.json');
  const timeout = g1ShardTimeout(identity);
  console.log(`G1 shard ${shard}/${count}, ${files.size} files, inventory baseline=${baseline}, timeout=${timeout}ms, identity=${JSON.stringify(identity)}`);
  const code = await runVerificationCommand('bunx', [
    'vitest', 'run', '--allowOnly=false', '--retry=0', '--maxWorkers=1',
    '--reporter=verbose', '--reporter=json', `--outputFile.json=${reportPath}`, ...files,
  ], {
    label: `G1 ${shard}/${count}`,
    cwd: root,
    env: { ...process.env, COVERAGE_EXECUTION_EVIDENCE: reportPath },
    timeout,
  });
  if (code !== 0) {
    process.exitCode = code;
    return;
  }
  const raw = readFileSync(reportPath);
  const { passed, skipped } = validateReport(JSON.parse(raw), root, files, skips, casesByFile);
  assertShardCheckout(root, identity, 'before evidence');
  writeFileSync(join(directory, 'identity.json'), JSON.stringify({
    identity, shard, count, workspace: root, reportSha256: sha256(raw),
  }, null, 2) + '\n', { flag: 'wx' });
  console.log(`G1 shard ${shard}/${count}: ${passed} passed, ${skipped} conditional skips, tracked checkout verified before tests and evidence`);
}

main().catch((error) => {
  console.error(`G1 shard failed: ${error.message}`);
  process.exitCode = 1;
});
