import {execFileSync} from "node:child_process";
import {isDeepStrictEqual} from "node:util";
import {protectedTarget} from "../../scripts/ci-route.mjs";

// Only immutable records present in the shared history can count as inherited Main
// evidence on integration. Neither a candidate's files nor a newly advanced Main
// tip may authorize new cross-branch claims.
export function evidencePolicy(root, target = "main", base = "origin/main") {
  protectedTarget(target);
  const git = (...args) => execFileSync("git", args, {cwd: root, encoding: "utf8", stdio: "pipe"}).trim();
  let ancestor;
  const records = new Map();
  function inherited(file) {
    if (!ancestor) ancestor = git("merge-base", base, "refs/remotes/origin/main");
    if (!records.has(file)) {
      // Distinguish a missing file from an invalid/unreadable history object.
      const exists = git("ls-tree", "--name-only", ancestor, "--", file);
      records.set(file, exists ? JSON.parse(git("show", ancestor + ":" + file)) : null);
    }
    return records.get(file);
  }
  return {
    sourceAllowed(binding, source) {
      const declared = source?.baseBranch ?? "main";
      if (declared === target) return true;
      if (declared !== "main" || target === "main") return false;
      const old = inherited(".specify/task-provenance-registry.json")?.postMergeCloseouts
        ?.find(entry => entry.id === binding.id && entry.featureId === binding.featureId);
      return old?.sources?.some(entry => isDeepStrictEqual(entry, source)) === true;
    },
    implementationMatches(file, evidence, pr, repository) {
      const expected = target === "integration/dot-v1" && isDeepStrictEqual(inherited(file), evidence) ? "main" : target;
      return pr.number === evidence.implementationPr && pr.base?.repo?.full_name === repository &&
        pr.head?.repo?.full_name === repository && pr.base.ref === expected;
    },
  };
}

// This is the immutable, jointly reviewed Main/integration fork. An empty
// historical Actions association is tolerated only for its byte-identical
// pre-existing receipts (and their unchanged registered source binding). A
// later protected base cannot turn a newly registered receipt into legacy.
const LEGACY_RUN_ASSOCIATION_BASE = "f3a01fd45771c0a72da63b43fdcf9cae303670be";
export function frozenLegacyTaskReceipt(root, base, rel, raw, binding) {
  try {
    const opts = {cwd: root, stdio: "pipe"};
    execFileSync("git", ["merge-base", "--is-ancestor", LEGACY_RUN_ASSOCIATION_BASE, base], opts);
    const old = execFileSync("git", ["show", LEGACY_RUN_ASSOCIATION_BASE + ":" + rel], opts);
    if (!Buffer.isBuffer(raw) || !raw.equals(old)) return false;
    if (binding !== undefined) {
      const registry = JSON.parse(execFileSync("git", ["show", LEGACY_RUN_ASSOCIATION_BASE + ":.specify/task-provenance-registry.json"], opts));
      const oldBinding = registry.postMergeCloseouts?.find(entry => entry.id === binding.id && entry.featureId === binding.featureId);
      return isDeepStrictEqual(oldBinding, binding);
    }
    return true;
  } catch {
    return false;
  }
}

// GitHub's run head SHA alone is not a PR/target identity. Require the
// repository-scoped run to identify exactly one PR (not an ambiguous list of
// PRs with the same head) and that PR's actual target and head identity.
export function exactRunPrAssociation(remote, run, pr, frozenLegacy = false) {
  const id = pr?.base?.repo?.id;
  if (!Number.isSafeInteger(id) || id <= 0 || pr?.head?.repo?.id !== id ||
      remote.id !== run.runId || remote.repository?.id !== id || remote.head_repository?.id !== id ||
      !Array.isArray(remote.pull_requests)) return false;
  if (remote.pull_requests.length === 0) return frozenLegacy;
  if (remote.pull_requests.length !== 1) return false;
  const association = remote.pull_requests[0];
  return Number.isSafeInteger(pr.id) && pr.id > 0 && Number.isSafeInteger(pr.number) && pr.number > 0 &&
    typeof pr.base.ref === "string" && pr.base.ref.length > 0 &&
    typeof pr.head.ref === "string" && pr.head.ref.length > 0 &&
    /^[0-9a-f]{40}$/.test(pr.head.sha ?? "") && association?.id === pr.id && association.number === pr.number &&
    association.base?.repo?.id === id && association.base?.ref === pr.base.ref &&
    association.head?.repo?.id === id && association.head?.ref === pr.head.ref &&
    association.head?.sha === pr.head.sha && association.head.sha === run.headSha;
}
