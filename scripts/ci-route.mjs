import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const note = '.specify/working-notes.md';
const sha = /^[a-f0-9]{40}$/;
const full = (reason) => ({ route: 'full', reason, files: [] });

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
    for (let index = 0; index < entries.length; index += 2) {
      if (!/^:100644 100644 [a-f0-9]{40} [a-f0-9]{40} M$/.test(entries[index])) {
        return full('Additions, deletions and file mode changes require formal verification');
      }
      files.push(entries[index + 1]);
    }
    if (files.length === 1 && files[0] === note) {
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
    if (files.length <= 5 && files.every((file) => /^tests\/domain\/[a-z0-9-]+\.test\.ts$/.test(file))) {
      const inventory = JSON.parse(git('show', `${base}:scripts/g1-case-inventory.json`));
      if (files.every((file) => Object.hasOwn(inventory, file))) {
        return { route: 'targeted', reason: 'Only existing inventoried domain test files changed', files };
      }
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
