import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import { compileFunction } from 'node:vm';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const note = '.specify/working-notes.md';
const sha = /^[a-f0-9]{40}$/;
const full = (reason) => ({ route: 'full', reason, files: [] });

const inventoryPath = 'scripts/g1-case-inventory.json';
const unitPath = /^tests\/domain\/[a-z0-9-]+\.test\.ts$/;
const planningPath = /^specs\/([a-z0-9-]+)\/(?:spec|plan|checklist|tasks|checklists\/[a-z0-9-]+)\.md$/;
const casePlanning = new Set([
  'specs/002-case-core/plan.md',
  'specs/002-case-core/r2-tasks.md',
  'specs/002-case-core/checklists/case-return-read.md',
]);
const buildPath = 'apps/server/api/src/ai/context-builder/build.ts';
const budgetTests = [
  'tests/ai/context-builder.test.ts',
  'tests/ai/context-builder-selection.test.ts',
  'tests/ai/task-model-registry.test.ts',
  'tests/architecture/context-builder-boundary.test.ts',
  'tests/architecture/task-model-registry-boundary.test.ts',
];
const budgetPaths = new Set([
  buildPath, ...budgetTests, inventoryPath,
  '.specify/change-bindings/029-context-builder-b2-p1.json',
  'tests/evidence/context-builder-b2-p1.json',
]);
const budgetImport = "import { resolveTaskModelRoute } from '../task-model-registry/index.js';\n";
const budgetComment = '/**\n * The trusted task owner supplies the bound request and clock.';
const budgetSignature = /export function resolveControlledRouteBudget\(\s*ownerRequest: Parameters<typeof resolveTaskModelRoute>\[0\],\s*nowEpochMs: number \| undefined,\s*\)\s*\{/;

function boundedBudgetSource(before, after) {
  // The ordinary authorization observation must stay byte-for-byte intact.
  const oldPrefix = before.split(budgetComment)[0].replace(budgetImport, '').trimEnd();
  const [prefix, declaration, extra] = after.split(budgetComment);
  if (extra !== undefined || !declaration || !prefix.includes(budgetImport) ||
      prefix.replace(budgetImport, '').trimEnd() !== oldPrefix) return false;
  const text = declaration.slice(declaration.indexOf('*/') + 2).trim();
  const signature = text.match(budgetSignature);
  if (signature?.index !== 0 || !text.endsWith('}')) return false;
  const body = text.slice(signature[0].length, -1);
  // Parse only. Wrapping and compiling the extracted body excludes a second
  // top-level statement without running candidate code in the classifier.
  const start = 'function budget() {';
  const javascript = stripTypeScriptTypes(`${start}${body}\n}`);
  const bodyWithoutTypes = javascript.slice(start.length, -1);
  if (/\b(?:withRlsTransaction|requireFamilyAction|beginControlObservation|fetch|process|globalThis|eval|require|import)\b/.test(bodyWithoutTypes)) {
    return false;
  }
  compileFunction(bodyWithoutTypes);
  return true;
}

function inventoryWithinScope(git, base, checkout, allowed) {
  const prior = JSON.parse(git('show', `${base}:${inventoryPath}`));
  const candidate = JSON.parse(git('show', `${checkout}:${inventoryPath}`));
  return [...new Set([...Object.keys(prior), ...Object.keys(candidate)])].every((file) =>
    isDeepStrictEqual(prior[file], candidate[file]) || allowed.has(file) && Object.hasOwn(candidate, file));
}

function planningOnly(root, git, base, checkout, files, modified) {
  if (files.every((file) => casePlanning.has(file))) {
    const plan = 'specs/002-case-core/plan.md';
    if (!files.includes(plan)) return true;
    if (!modified.has(plan)) return false;
    const verification = (contents) => contents.split(/^## /m).find((section) => section.startsWith('Verification Plan\n'));
    return verification(git('show', `${base}:${plan}`)) === verification(git('show', `${checkout}:${plan}`));
  }
  const feature = files[0].match(planningPath)?.[1];
  if (!feature || !files.every((file) => !modified.has(file) && file.match(planningPath)?.[1] === feature) ||
      git('ls-tree', base, '--', `specs/${feature}`).trim()) return false;
  const references = spawnSync('git', ['grep', '-lIF', `specs/${feature}`, base, '--',
    'apps', 'packages', 'db', 'scripts', 'tests', '.github'], { cwd: root });
  return references.status === 1;
}

export function classify(root, base, checkout, draft) {
  if (draft !== true) return full('Ready and Main require formal verification');
  if (!sha.test(base) || !sha.test(checkout)) return full('Invalid Git identity');
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' });
  try {
    if (git('merge-base', base, checkout).trim() !== base) return full('Base is not an ancestor');
    const entries = git('diff', '--raw', '--no-abbrev', '--no-ext-diff', '--no-renames', '-z', base, checkout, '--')
      .split('\0');
    if (entries.pop() !== '' || entries.length === 0 || entries.length % 2) return full('Empty or invalid delta');
    const files = [];
    const modified = new Set();
    for (let index = 0; index < entries.length; index += 2) {
      const metadata = entries[index];
      const file = entries[index + 1];
      if (/^:100644 100644 [a-f0-9]{40} [a-f0-9]{40} M$/.test(metadata)) modified.add(file);
      else if (!/^:000000 100644 0{40} [a-f0-9]{40} A$/.test(metadata)) {
        return full('Deletion or file-mode change requires formal verification');
      }
      files.push(file);
    }
    if (files.length === 1 && files[0] === note && modified.has(note)) {
      // Treat a new explicit consumer on protected Main as policy drift.
      const consumers = spawnSync('git', ['grep', '-lIF', 'working-notes.md', base, '--', '.',
        ':(exclude).specify/working-notes.md', ':(exclude).specify/README.md',
        ':(exclude)scripts/ci-route.mjs', ':(exclude)scripts/tests/ci-route.test.mjs'], { cwd: root });
      if (consumers.status !== 1) return full('Working note dependency scan found a reference or failed');
      const blob = execFileSync('git', ['show', `${checkout}:${note}`], { cwd: root, maxBuffer: 64 * 1024 });
      const contents = new TextDecoder('utf-8', { fatal: true }).decode(blob);
      if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(contents)) return full('Working note contains control bytes');
      return { route: 'notes', reason: 'Only the reviewed non-binding working note changed', files };
    }
    if (planningOnly(root, git, base, checkout, files, modified)) {
      return { route: 'notes', reason: 'Scoped planning artifacts; Spec Governance remains mandatory', files };
    }
    const changedTests = files.filter((file) => file.endsWith('.test.ts'));
    const testsOnly = changedTests.length > 0 && changedTests.length <= 5 &&
      files.every((file) => file === inventoryPath || unitPath.test(file));
    const budgetOnly = files.includes(buildPath) && modified.has(buildPath) && files.every((file) => budgetPaths.has(file)) &&
      boundedBudgetSource(git('show', `${base}:${buildPath}`), git('show', `${checkout}:${buildPath}`));
    if ((testsOnly || budgetOnly) && (!files.includes(inventoryPath) ||
        inventoryWithinScope(git, base, checkout, new Set(changedTests)))) {
      return { route: 'targeted', reason: budgetOnly ? 'Scoped Context Builder budget feedback' : 'Scoped domain tests',
        files: budgetOnly ? budgetTests : changedTests };
    }
    return full('Delta includes unclassified, protected or shared paths');
  } catch {
    return full('Git comparison or policy input could not be verified');
  }
}

function classifyEvent(root) {
  if (process.env.GITHUB_EVENT_NAME !== 'pull_request') return full('Main pushes require formal verification');
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const pr = event.pull_request;
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
  const checkout = git('rev-parse', 'HEAD');
  const tree = git('rev-parse', 'HEAD^{tree}');
  if (checkout !== process.env.GITHUB_SHA || pr.base.ref !== 'main' || pr.base.sha !== git('rev-parse', 'origin/main') ||
      git('show', '-s', '--format=%P', 'HEAD') !== `${pr.base.sha} ${pr.head.sha}`) {
    return full('Stale Main or mismatched candidate identity');
  }
  return { ...classify(root, pr.base.sha, checkout, pr.draft), head: pr.head.sha, base: pr.base.sha, checkout, tree };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    console.log(JSON.stringify(classifyEvent(process.cwd())));
  } catch {
    console.log(JSON.stringify(full('Event or Git identity could not be verified')));
  }
}
