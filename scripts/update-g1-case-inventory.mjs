// Stage new, renamed or removed test paths first. By default, collect only new
// or edited test files. Use --full after shared registration changes and review
// the inventory diff alongside the test sources. Formal G1 checks the reviewed
// baseline independently of this tool.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVitest } from 'vitest/node';
import { PINNED_PGVECTOR_IMAGE_REF, PINNED_PGVECTOR_VERSION } from '../tests/helpers/sparsevec-readiness.ts';
import { sha256, trackedTestFiles } from './g1-evidence.mjs';

async function collectCases(root, files) {
  process.env.TEST = 'true';
  process.env.VITEST = 'true';
  process.env.NODE_ENV ??= 'test';
  process.env.TEST_ADMIN_DATABASE_URL ??= 'postgres://localhost:5432/xiaoshuyin_test';
  // Collect the formal G1 sparsevec suite through its existing local opt-in.
  process.env.SPARSEVEC_DB_READINESS_TEST = '1';
  process.env.PGVECTOR_EXPECTED_VERSION = PINNED_PGVECTOR_VERSION;
  process.env.PGVECTOR_IMAGE_REF = PINNED_PGVECTOR_IMAGE_REF;
  const vitest = await createVitest('test', { root, watch: false, run: true, allowOnly: false, maxWorkers: 4 });
  try {
    const specs = (await vitest.getRelevantTestSpecifications([...files]))
      .filter((spec) => files.has(relative(root, spec.moduleId)));
    const { testModules, unhandledErrors } = await vitest.collectTests(specs);
    if (unhandledErrors.length) throw new AggregateError(unhandledErrors, 'G1 case collection failed');
    const casesByFile = new Map();
    for (const testModule of testModules) {
      const file = relative(root, testModule.moduleId);
      if (casesByFile.has(file)) throw new Error(`Duplicate collected file: ${file}`);
      const suites = [testModule, ...testModule.children.allSuites()];
      const errors = suites.flatMap((suite) => suite.errors());
      if (errors.length) throw new AggregateError(errors, `Collection failed: ${file}`);
      const cases = [];
      for (const test of testModule.children.allTests()) {
        const identity = [test.name];
        for (let parent = test.parent; parent.type === 'suite'; parent = parent.parent) {
          identity.unshift(parent.name);
        }
        cases.push(JSON.stringify(identity));
      }
      if (!cases.length) throw new Error(`No collected cases: ${file}`);
      casesByFile.set(file, cases.sort());
    }
    return casesByFile;
  } finally {
    await vitest.close();
  }
}

const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== '--full')) {
  throw new Error('Usage: node scripts/update-g1-case-inventory.mjs [--full]');
}
const root = fileURLToPath(new URL('..', import.meta.url));
const inventoryPath = join(root, 'scripts/g1-case-inventory.json');
const existing = existsSync(inventoryPath) ? JSON.parse(readFileSync(inventoryPath, 'utf8')) : {};
const files = [...trackedTestFiles(root)].sort();
const sourceHashes = new Map(files.map((file) => [file, sha256(readFileSync(join(root, file)))]));
const selected = new Set(files.filter((file) => args.length || existing[file]?.sourceSha256 !== sourceHashes.get(file)));
const collected = selected.size ? await collectCases(root, selected) : new Map();
const entries = files.map((file) => {
  const sourceSha256 = sourceHashes.get(file);
  if (sourceSha256 !== sha256(readFileSync(join(root, file)))) {
    throw new Error(`Test source changed during collection: ${file}`);
  }
  const cases = selected.has(file) ? collected.get(file) : existing[file].cases.map((parts) => JSON.stringify(parts));
  if (!cases) throw new Error(`Missing collected file: ${file}`);
  return `  ${JSON.stringify(file)}: { "sourceSha256": "${sourceSha256}", "cases": [\n    ${cases.join(',\n    ')}\n  ] }`;
});
writeFileSync(inventoryPath, `{\n${entries.join(',\n')}\n}\n`);
console.log(`Collected ${collected.size} of ${files.length} tracked test files`);
