// Run with the CI Node version after staging new or removed test files. Review
// the resulting case changes against the source changes before committing. Collection loads
// test modules without running their test bodies or hooks. Keep conditional cases
// registered with skipIf/runIf so every collection includes their identities.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVitest } from 'vitest/node';
import { PINNED_PGVECTOR_IMAGE_REF, PINNED_PGVECTOR_VERSION } from '../tests/helpers/sparsevec-readiness.ts';
import { sha256, trackedTestFiles } from './g1-evidence.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const files = trackedTestFiles(root);
process.env.TEST = 'true';
process.env.VITEST = 'true';
process.env.NODE_ENV ??= 'test';
process.env.TEST_ADMIN_DATABASE_URL ??= 'postgres://localhost:5432/xiaoshuyin_test';
// Collect the same sparsevec suite as formal G1, using its existing local opt-in.
process.env.SPARSEVEC_DB_READINESS_TEST = '1';
process.env.PGVECTOR_EXPECTED_VERSION = PINNED_PGVECTOR_VERSION;
process.env.PGVECTOR_IMAGE_REF = PINNED_PGVECTOR_IMAGE_REF;
const sourceHashes = new Map([...files].map((file) => [file, sha256(readFileSync(join(root, file)))]));
const vitest = await createVitest('test', { root, watch: false, run: true, allowOnly: false, maxWorkers: 4 });
try {
  const { testModules, unhandledErrors } = await vitest.collect([...files]);
  if (unhandledErrors.length) throw new AggregateError(unhandledErrors, 'G1 case collection failed');
  const casesByFile = new Map();
  for (const testModule of testModules) {
    const file = relative(root, testModule.moduleId);
    if (!files.has(file) || casesByFile.has(file)) throw new Error(`Unexpected collected file: ${file}`);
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
  const entries = [...files].sort().map((file) => {
    const cases = casesByFile.get(file);
    if (!cases) throw new Error(`Missing collected file: ${file}`);
    const sourceSha256 = sourceHashes.get(file);
    if (sourceSha256 !== sha256(readFileSync(join(root, file)))) {
      throw new Error(`Test source changed during collection: ${file}`);
    }
    return `  ${JSON.stringify(file)}: { "sourceSha256": "${sourceSha256}", "cases": [\n    ${cases.join(',\n    ')}\n  ] }`;
  });
  writeFileSync(join(root, 'scripts/g1-case-inventory.json'), `{\n${entries.join(',\n')}\n}\n`);
  console.log(`Collected ${casesByFile.size} files and ${[...casesByFile.values()].reduce((count, cases) => count + cases.length, 0)} cases`);
} finally {
  await vitest.close();
}
