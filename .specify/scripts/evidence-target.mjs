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
