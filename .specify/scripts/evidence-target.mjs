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

// The official checkout step prints the actual tested commit, not the PR
// head reported by the workflow run endpoint. Only accept the exact checkout
// command and its SHA within the platform-reported checkout step.
export function checkoutFromJobLog(log, step) {
  const start = Date.parse(step.started_at), end = Date.parse(step.completed_at);
  if (typeof log !== "string" || !Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  const lines = log.split(/\r?\n/).map(line => {
    const match = /^(\S+) (.*)$/.exec(line);
    return match ? {time: Date.parse(match[1]), text: match[2]} : {};
  });
  // GitHub's job step times are only second-resolution.
  const within = line => line && line.time >= start && line.time < end + 1000;
  const groups = lines.flatMap((line, i) => within(line) && line.text === "##[group]Run actions/checkout@v4" ? [i] : []);
  const commands = lines.flatMap((line, i) => within(line) && line.text === "[command]/usr/bin/git log -1 --format=%H" ? [i] : []);
  if (groups.length !== 1 || commands.length !== 1 || groups[0] >= commands[0] ||
      lines.slice(groups[0] + 1, commands[0]).some(line => line.text?.startsWith("##[group]Run "))) return null;
  const result = lines[commands[0] + 1];
  if (!within(result) || result.time < lines[commands[0]].time || !/^[0-9a-f]{40}$/.test(result.text ?? "")) return null;
  return result.text;
}

// The run association's base SHA is not itself checkout evidence. Compare
// the real Actions checkout commit (from the successful route/governance
// job and every applicable successful checkout in that run) to GitHub's actual merged commit. Never use a moving branch tip or
// the historical PR API base SHA as a substitute for the tested parent.
export async function exactTestedMerge(remote, run, pr, github) {
  const sha = value => typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
  const base = remote.pull_requests?.[0]?.base?.sha;
  if (!sha(base) || !sha(pr?.merge_commit_sha) || !sha(pr?.head?.sha) ||
      pr.merged !== true || !pr.merged_at || !Number.isSafeInteger(remote.run_attempt) || remote.run_attempt < 1) {
    throw new Error("Missing exact CI base/merged PR/attempt identity.");
  }
  const workflow = remote.name === "CI" && remote.path === ".github/workflows/ci.yml"
    ? {job: "CI route", checkout: "Run actions/checkout@v4", verify: "Classify with the exact protected base policy"}
    : remote.name === "Spec Governance" && remote.path === ".github/workflows/spec-governance.yml"
      ? {job: "Spec Governance", checkout: "Checkout", verify: "Validate implementation binding, authority convergence, and task evidence"}
      : null;
  if (!workflow) throw new Error("No supported official checkout evidence for this workflow.");
  const jobList = await github("/actions/runs/" + run.runId + "/attempts/" + remote.run_attempt + "/jobs?per_page=100");
  if (!Array.isArray(jobList.jobs) || jobList.total_count !== jobList.jobs.length || jobList.jobs.length > 100) {
    throw new Error("Incomplete exact-attempt job metadata.");
  }
  const jobIds = new Set();
  for (const job of jobList.jobs) {
    if (!Number.isSafeInteger(job?.id) || job.id <= 0 || jobIds.has(job.id) ||
        job.run_id !== run.runId || job.run_attempt !== remote.run_attempt || job.head_sha !== pr.head.sha ||
        job.status !== "completed" || (job.conclusion === "success" && !Array.isArray(job.steps))) {
      throw new Error("Incomplete, duplicate or inconsistent exact-attempt job identity.");
    }
    jobIds.add(job.id);
  }
  const matching = jobList.jobs.filter(job => job.name === workflow.job);
  if (matching.length !== 1) throw new Error("Missing unique exact-attempt route/governance job.");
  const anchor = matching[0];
  function successfulStep(job, name) {
    const steps = job.steps.filter(step => step.name === name);
    if (steps.length !== 1 || steps[0].status !== "completed" || steps[0].conclusion !== "success" ||
        !Number.isSafeInteger(steps[0].number)) throw new Error("Missing successful official " + name + " step.");
    return steps[0];
  }
  const applicable = jobList.jobs.filter(job => job === anchor || (job.conclusion === "success" &&
    Array.isArray(job.steps) && job.steps.some(step => step.name === "Checkout" || step.name === "Run actions/checkout@v4")));
  let testedSha;
  for (const job of applicable) {
    if (!Number.isSafeInteger(job.id) || job.id <= 0 || job.run_id !== run.runId ||
        job.run_attempt !== remote.run_attempt || job.head_sha !== pr.head.sha ||
        job.status !== "completed" || job.conclusion !== "success" || !Array.isArray(job.steps)) {
      throw new Error("Missing successful exact-attempt checkout job.");
    }
    const checkoutSteps = job.steps.filter(step => step.name === "Checkout" || step.name === "Run actions/checkout@v4");
    if (checkoutSteps.length !== 1) throw new Error("Missing or ambiguous official checkout step.");
    const checkoutStep = successfulStep(job, checkoutSteps[0].name);
    if (job === anchor) {
      const verifyStep = successfulStep(job, workflow.verify);
      if (checkoutStep.name !== workflow.checkout || checkoutStep.number >= verifyStep.number) {
        throw new Error("Official checkout does not precede verification.");
      }
    }
    const checkout = checkoutFromJobLog(await github("/actions/jobs/" + job.id + "/logs", "text"), checkoutStep);
    if (!checkout) throw new Error("Exact checkout commit not proven by official job log.");
    if (testedSha && testedSha !== checkout) throw new Error("Official run jobs checked out different candidates.");
    testedSha = checkout;
  }
  async function commit(id) {
    const object = await github("/git/commits/" + id);
    if (object.sha !== id || !sha(object.tree?.sha) || !Array.isArray(object.parents) ||
        object.parents.some(parent => !sha(parent.sha))) throw new Error("Missing exact Git commit/tree/parents.");
    return {tree: object.tree.sha, parents: object.parents.map(parent => parent.sha)};
  }
  const tested = await commit(testedSha);
  const merged = await commit(pr.merge_commit_sha);
  if (tested.parents.length !== 2 || tested.parents[0] !== base || tested.parents[1] !== pr.head.sha) {
    throw new Error("Tested merge parents do not match run base and PR head.");
  }
  if (tested.tree !== merged.tree) throw new Error("Tested merge tree differs from actual merged tree.");
  if (merged.parents.length === 2 && merged.parents[0] === base && merged.parents[1] === pr.head.sha) return;
  // Squash and single-commit rebase have an exact one-parent landing. For a
  // multi-commit rebase, the complete bounded linear landing chain must be
  // proven to end at the same tested base after the PR's actual commit count.
  if (merged.parents.length !== 1) throw new Error("Actual merge parents do not match tested candidate.");
  if (merged.parents[0] === base) return;
  if (!Number.isSafeInteger(pr.commits) || pr.commits < 2 || pr.commits > 250) {
    throw new Error("Actual linear landing base cannot be verified.");
  }
  let parent = merged.parents[0];
  for (let i = 1; i < pr.commits; i++) {
    if (parent === base) throw new Error("Actual linear landing chain is shorter than the PR.");
    const prior = await commit(parent);
    if (prior.parents.length !== 1) throw new Error("Actual linear landing chain is not single-parent.");
    parent = prior.parents[0];
  }
  if (parent !== base) throw new Error("Actual linear landing base differs from tested base.");
}
