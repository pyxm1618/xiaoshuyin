import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';

const note = '.specify/working-notes.md';
const sha = /^[a-f0-9]{40}$/;
const full = (reason) => ({ route: 'full', reason, files: [] });

const inventoryPath = 'scripts/g1-case-inventory.json';
const unitPath = /^tests\/domain\/[a-z0-9-]+\.test\.ts$/;
const planningPath = /^specs\/([a-z0-9-]+)\/(?:spec|plan|checklist|tasks|checklists\/[a-z0-9-]+)\.md$/;

function inventoryWithinScope(git, base, checkout, allowed) {
  const prior = JSON.parse(git('show', `${base}:${inventoryPath}`));
  const candidate = JSON.parse(git('show', `${checkout}:${inventoryPath}`));
  return [...new Set([...Object.keys(prior), ...Object.keys(candidate)])].every((file) =>
    isDeepStrictEqual(prior[file], candidate[file]) || allowed.has(file) && Object.hasOwn(candidate, file));
}

function planningOnly(root, git, base, files, modified) {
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
    if (planningOnly(root, git, base, files, modified)) {
      return { route: 'notes', reason: 'Scoped planning artifacts; Spec Governance remains mandatory', files };
    }
    const changedTests = files.filter((file) => file.endsWith('.test.ts'));
    const testsOnly = changedTests.length > 0 && changedTests.length <= 5 &&
      files.every((file) => file === inventoryPath || unitPath.test(file));
    if (testsOnly && (!files.includes(inventoryPath) ||
        inventoryWithinScope(git, base, checkout, new Set(changedTests)))) {
      return { route: 'targeted', reason: 'Scoped domain tests', files: changedTests };
    }
    return full('Delta includes unclassified, protected or shared paths');
  } catch {
    return full('Git comparison or policy input could not be verified');
  }
}

// Kept in this module: the classifier is copied from the event base to RUNNER_TEMP.
export function protectedTarget(target) {
  if (target !== 'main' && target !== 'integration/dot-v1') throw new Error('Unsupported protected branch');
  return target;
}

export function protectedEventIdentity(root, env = process.env) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
  const payload = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  const repository = env.GITHUB_REPOSITORY, event = env.GITHUB_EVENT_NAME, ref = env.GITHUB_REF;
  const checkout = git('rev-parse', 'HEAD'), tree = git('rev-parse', 'HEAD^{tree}');
  if (!repository || payload.repository?.full_name !== repository || checkout !== env.GITHUB_SHA) {
    throw new Error('Event repository or checkout mismatch');
  }
  let target, base, head;
  if (event === 'pull_request') {
    const pr = payload.pull_request, n = payload.number;
    target = protectedTarget(pr?.base?.ref);
    base = pr.base.sha; head = pr.head?.sha;
    if (!Number.isSafeInteger(n) || n <= 0 || ref !== `refs/pull/${n}/merge` ||
        pr.base.repo?.full_name !== repository || pr.head?.repo?.full_name !== repository ||
        !sha.test(base) || !sha.test(head) || git('rev-parse', `refs/remotes/origin/${target}`) !== base ||
        git('rev-parse', `refs/remotes/pull/${n}/merge`) !== checkout ||
        git('show', '-s', '--format=%P', checkout) !== `${base} ${head}`) {
      throw new Error('PR base, head, repository or checked-out merge identity mismatch');
    }
  } else if (event === 'push') {
    target = protectedTarget(ref?.replace(/^refs\/heads\//, ''));
    base = payload.before; head = payload.after;
    if (ref !== `refs/heads/${target}` || ref !== payload.ref || !sha.test(base) || !sha.test(head) ||
        head !== checkout || (target === 'integration/dot-v1' &&
        (base === head || git('merge-base', base, head) !== base ||
        git('rev-parse', `refs/remotes/origin/${target}`) !== head))) {
      throw new Error('Push before/after/ref or checkout mismatch');
    }
  } else throw new Error('Unsupported event');
  return {repository, event, ref, target, head, base, checkout, tree};
}

function classifyEvent(root) {
  if (process.env.GITHUB_EVENT_NAME !== 'pull_request') return full('Pushes require formal verification');
  const {base, head, checkout, tree} = protectedEventIdentity(root);
  const {pull_request: pr} = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  return { ...classify(root, base, checkout, pr.draft), head, base, checkout, tree };
}

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  try {
    console.log(JSON.stringify(classifyEvent(process.cwd())));
  } catch {
    console.log(JSON.stringify(full('Event or Git identity could not be verified')));
  }
}
