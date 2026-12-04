import { fixture, timestamp, version } from "./professional-retrieval-gold-fixtures";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test } from "vitest";
import { hashGoldPayload } from "../../packages/contracts/src/professional-retrieval-gold";
import { inspectGoldReleaseHistory, readGoldRelease } from "../../scripts/validate-professional-retrieval-gold.mjs";

const cli = fileURLToPath(new URL("../../scripts/validate-professional-retrieval-gold.mjs", import.meta.url));

let repo: string;
let directory: string;

function git(...args: string[]) {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "slice18-git-"));
  directory = join(repo, "eval/professional-retrieval/synthetic/validator-self-test", version);
  git("init", "-q", "-b", "main");
  mkdirSync(directory, { recursive: true });
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

function artifact(input = fixture()) {
  for (const [name, value] of Object.entries({
    manifest: input.manifest, "corpus-manifest": input.corpusManifest,
    cases: input.cases, "review-bindings": input.reviewBindings,
  })) writeFileSync(join(directory, name + ".json"), JSON.stringify(value));
}

function commit() {
  git("add", ".");
  git("-c", "user.name=Synthetic", "-c", "user.email=synthetic@example.invalid",
    "-c", "commit.gpgsign=false", "commit", "-qm", "Synthetic fixture");
  return git("rev-parse", "HEAD");
}

function run(oid: string, datasetVersion = version) {
  return spawnSync("bun", [cli, repo, oid, datasetVersion], { encoding: "utf8" });
}

function reject(oid: string, error: string, datasetVersion = version) {
  const result = run(oid, datasetVersion);
  expect(result.status).toBe(1);
  expect(JSON.parse(result.stdout)).toEqual({ status: "STRUCTURE_INVALID", error });
  expect(result.stderr).toBe("");
}

test("reads two real commits and ignores working tree and replace refs", () => {
  artifact();
  const first = commit();
  artifact(fixture({ lifecycle: "DRAFT" }));
  const second = commit();
  writeFileSync(join(directory, "manifest.json"), "uncommitted");
  git("replace", first, second);
  const firstRead = run(first);
  expect(firstRead.status).toBe(0);
  expect(firstRead.stdout).toBe(run(first).stdout);
  const secondRead = run(second);
  expect(secondRead.status).toBe(0);
  const one = JSON.parse(firstRead.stdout);
  const two = JSON.parse(secondRead.stdout);
  expect(one).toMatchObject({ status: "STRUCTURE_ONLY", authorityStatus: "UNAVAILABLE", commitOid: first, datasetVersion: version });
  expect(two).toMatchObject({ status: "STRUCTURE_ONLY", authorityStatus: "UNAVAILABLE", commitOid: second, datasetVersion: version });
  expect(one.manifestHash).not.toBe(two.manifestHash);
  expect(one.corpusManifestHash).toBe(two.corpusManifestHash);
});

test("rejects symbolic, short, missing and wrong-type objects and unsafe versions", () => {
  artifact();
  const oid = commit();
  git("tag", "synthetic-tag");
  git("-c", "user.name=Synthetic", "-c", "user.email=synthetic@example.invalid",
    "tag", "-am", "Synthetic tag", "annotated");
  reject(git("rev-parse", "annotated"), "NOT_A_COMMIT");
  for (const alias of ["main", "synthetic-tag", oid.slice(0, 12)]) reject(alias, "INVALID_COMMIT_OID");
  reject("f".repeat(40), "COMMIT_UNAVAILABLE");
  reject(git("rev-parse", "HEAD^{tree}"), "NOT_A_COMMIT");
  for (const alias of ["latest", "Current", "../escape", "dir/another", "a\\b"]) reject(oid, "INVALID_DATASET_VERSION", alias);
  reject(oid, "ARTIFACT_NOT_FOUND", version.toUpperCase());
});

test("rejects missing files and committed symlinks without exposing content", () => {
  artifact();
  const path = join(directory, "cases.json");
  rmSync(path);
  reject(commit(), "ARTIFACT_NOT_FOUND");
  symlinkSync("manifest.json", path);
  reject(commit(), "ARTIFACT_NOT_REGULAR");
});

test.each([null, "REAL"])("rejects invalid marker %s before reading broken companion files", (marker) => {
  artifact(fixture({ marker }));
  reject(commit(), "INVALID_FIXTURE_KIND");
  writeFileSync(join(directory, "cases.json"), "private input body");
  reject(commit(), "INVALID_FIXTURE_KIND");
});

test("rejects directory artifacts and missing local blobs", () => {
  artifact();
  const path = join(directory, "cases.json");
  const oid = commit();
  const blob = git("rev-parse", oid + ":eval/professional-retrieval/synthetic/validator-self-test/" + version + "/cases.json");
  rmSync(join(repo, ".git", "objects", blob.slice(0, 2), blob.slice(2)));
  reject(oid, "BLOB_UNAVAILABLE");

  artifact();
  rmSync(path);
  mkdirSync(path);
  writeFileSync(join(path, "member"), "synthetic");
  git("rm", "--cached", "eval/professional-retrieval/synthetic/validator-self-test/" + version + "/cases.json");
  reject(commit(), "ARTIFACT_NOT_REGULAR");
});


test("rejects a tree entry declaring blob mode whose actual object is an annotated tag", () => {
  artifact();
  const original = commit();
  const path = relative(repo, join(directory, "cases.json"));
  const blob = git("rev-parse", original + ":" + path);
  git("-c", "user.name=Synthetic", "-c", "user.email=synthetic@example.invalid",
    "tag", "-am", "Synthetic blob tag", "synthetic-blob-tag", blob);
  let oldOid = blob;
  let newOid = git("rev-parse", "synthetic-blob-tag");
  const parts = path.split("/");
  parts.pop();

  // Write literal tree bytes because Git's normal tree writer rejects type mismatches.
  for (let depth = parts.length; depth >= 0; depth--) {
    const prefix = parts.slice(0, depth).join("/");
    const tree = git("rev-parse", prefix ? original + ":" + prefix : original + "^{tree}");
    const bytes = execFileSync("git", ["-C", repo, "cat-file", "tree", tree]);
    const offset = bytes.indexOf(Buffer.concat([Buffer.from([0]), Buffer.from(oldOid, "hex")]));
    expect(offset).toBeGreaterThanOrEqual(0);
    Buffer.from(newOid, "hex").copy(bytes, offset + 1);
    oldOid = tree;
    newOid = execFileSync("git", ["-C", repo, "hash-object", "-t", "tree", "--literally", "-w", "--stdin"],
      { input: bytes, encoding: "utf8" }).trim();
  }
  const malformedCommit = git("-c", "user.name=Synthetic", "-c", "user.email=synthetic@example.invalid",
    "commit-tree", newOid, "-p", original, "-m", "Synthetic type mismatch");
  reject(malformedCommit, "ARTIFACT_NOT_REGULAR");
});

test("reads only the exact four release blobs and distinguishes raw bytes from the manifest hash", () => {
  directory = join(repo, "eval/professional-retrieval/releases", version);
  mkdirSync(directory, { recursive: true });
  const input = fixture({ marker: null });
  artifact(input);
  const request = {
    repository: repo, releaseCommitOid: commit(), datasetVersion: version,
    datasetName: input.manifest.dataset_name, manifestHash: input.manifest.manifest_hash,
    corpusManifestVersion: input.corpusManifest.corpus_manifest_version,
    corpusManifestHash: input.corpusManifest.corpus_manifest_hash,
  };
  const initial = readGoldRelease(request);
  if (initial.status !== "STRUCTURE_ONLY") throw new Error(initial.error);
  expect(initial).toMatchObject({
    status: "STRUCTURE_ONLY", authorityStatus: "UNAVAILABLE", formalEligibility: false,
    manifestHash: request.manifestHash,
  });
  writeFileSync(join(directory, "manifest.json"), JSON.stringify(input.manifest, null, 2));
  const reformatted = readGoldRelease({ ...request, releaseCommitOid: commit() });
  expect(initial.status).toBe("STRUCTURE_ONLY");
  expect(reformatted.status).toBe("STRUCTURE_ONLY");
  if (reformatted.status !== "STRUCTURE_ONLY") throw new Error("Read failed");
  expect(reformatted.manifestHash).toBe(initial.manifestHash);
  expect(reformatted.artifactIdentities.manifest.rawHash).not.toBe(initial.artifactIdentities.manifest.rawHash);
  expect(reformatted.artifactIdentities.manifest.semanticHash).toBe(initial.artifactIdentities.manifest.semanticHash);
  expect(initial.artifactIdentities.cases.semanticHash).toBe(hashGoldPayload(input.cases));
  expect(readGoldRelease(request)).toEqual(initial);

  writeFileSync(join(directory, "extra.json"), "{}");
  expect(readGoldRelease({ ...request, releaseCommitOid: commit() })).toEqual({
    status: "STRUCTURE_INVALID", error: "RELEASE_INVENTORY_MISMATCH",
  });
});

test("distinguishes first publication from later observation and detects restored mutations", () => {
  writeFileSync(join(repo, "README"), "isolated history");
  const historyStartOid = commit();
  directory = join(repo, "eval/professional-retrieval/releases", version);
  mkdirSync(directory, { recursive: true });
  const input = fixture({ marker: null });
  artifact(input);
  const request = {
    repository: repo, releaseCommitOid: commit(), datasetVersion: version,
    datasetName: input.manifest.dataset_name, manifestHash: input.manifest.manifest_hash,
    corpusManifestVersion: input.corpusManifest.corpus_manifest_version,
    corpusManifestHash: input.corpusManifest.corpus_manifest_hash,
  };
  writeFileSync(join(repo, "README"), "later observation");
  const commitOid = commit();
  expect(inspectGoldReleaseHistory(request, { historyStartOid, commitOid })).toMatchObject({
    historyScope: "HISTORICAL", observationCommitOid: commitOid, formalEligibility: false,
    currentError: "CURRENT_OBSERVATION_UNAVAILABLE",
  });
  expect(inspectGoldReleaseHistory({ ...request, releaseCommitOid: commitOid }, { historyStartOid, commitOid }))
    .toEqual({ status: "STRUCTURE_INVALID", error: "RELEASE_INTRODUCTION_MISMATCH" });
  const retirementDirectory = join(repo, "eval/professional-retrieval/retirements");
  mkdirSync(retirementDirectory, { recursive: true });
  const retirement = {
    schema_version: "1", dataset_name: request.datasetName, dataset_version: version,
    release_commit_oid: request.releaseCommitOid, manifest_hash: request.manifestHash,
    event_id: "technical-retirement", previous_event_hash: null, recorded_at: timestamp,
    reason: "isolated technical fixture", owner_decision_ref: "synthetic-reference",
  };
  const eventPath = join(retirementDirectory, version + ".json");
  const eventJson = JSON.stringify({ ...retirement, event_hash: hashGoldPayload(retirement) });
  writeFileSync(join(retirementDirectory, "wrong-version.json"), eventJson);
  expect(inspectGoldReleaseHistory(request, { historyStartOid, commitOid: commit() }))
    .toEqual({ status: "STRUCTURE_INVALID", error: "EVENT_CONFLICT" });
  git("reset", "--hard", commitOid);
  mkdirSync(retirementDirectory, { recursive: true });
  writeFileSync(eventPath, eventJson);
  const retirementCommit = commit();
  expect(inspectGoldReleaseHistory(request, { historyStartOid, commitOid: retirementCommit })).toMatchObject({
    historicalEvents: [{ kind: "retirements", commitOid: retirementCommit }],
    currentError: "CURRENT_OBSERVATION_UNAVAILABLE", formalEligibility: false,
  });
  writeFileSync(eventPath, "{}");
  expect(inspectGoldReleaseHistory(request, { historyStartOid, commitOid: commit() }))
    .toEqual({ status: "STRUCTURE_INVALID", error: "EVENT_CONFLICT" });
  git("reset", "--hard", retirementCommit);
  writeFileSync(join(directory, "manifest.json"), "{}");
  commit();
  artifact(input);
  expect(inspectGoldReleaseHistory(request, { historyStartOid, commitOid: commit() }))
    .toEqual({ status: "STRUCTURE_INVALID", error: "IMMUTABLE_RELEASE_MODIFIED" });
});

test("formal Git reading rejects missing artifacts, marker, wrong schema version and duplicate keys", () => {
  directory = join(repo, "eval/professional-retrieval/releases", version);
  mkdirSync(directory, { recursive: true });
  const input = fixture({ marker: null });
  artifact(input);
  const base = commit();
  const request = {
    repository: repo, releaseCommitOid: base, datasetVersion: version,
    datasetName: input.manifest.dataset_name, manifestHash: input.manifest.manifest_hash,
    corpusManifestVersion: input.corpusManifest.corpus_manifest_version,
    corpusManifestHash: input.corpusManifest.corpus_manifest_hash,
  };
  const manifestPath = join(directory, "manifest.json");
  const casesPath = join(directory, "cases.json");
  const mutations: [() => void, string][] = [
    [() => rmSync(casesPath), "RELEASE_INVENTORY_MISMATCH"],
    [() => rmSync(join(directory, "corpus-manifest.json")), "CORPUS_UNAVAILABLE"],
    [() => artifact(), "INVALID_ARTIFACT_SCHEMA"],
    [() => writeFileSync(manifestPath, JSON.stringify({ ...input.manifest, schema_version: "2" })), "INVALID_ARTIFACT_SCHEMA"],
    [() => writeFileSync(manifestPath, '{"schema_version":"2",' + JSON.stringify(input.manifest).slice(1)), "INVALID_ARTIFACT_JSON"],
  ];
  for (const [mutate, error] of mutations) {
    mutate();
    expect(readGoldRelease({ ...request, releaseCommitOid: commit() })).toEqual({
      status: "STRUCTURE_INVALID", error,
    });
    git("reset", "--hard", base);
  }
});

test("checks every merge parent, rejects alternate introduction and detects grafted ancestry", () => {
  writeFileSync(join(repo, "README"), "isolated root");
  const historyStartOid = commit();
  directory = join(repo, "eval/professional-retrieval/releases", version);
  mkdirSync(directory, { recursive: true });
  const input = fixture({ marker: null });
  artifact(input);
  const releaseCommitOid = commit();
  const request = {
    repository: repo, releaseCommitOid, datasetVersion: version,
    datasetName: input.manifest.dataset_name, manifestHash: input.manifest.manifest_hash,
    corpusManifestVersion: input.corpusManifest.corpus_manifest_version,
    corpusManifestHash: input.corpusManifest.corpus_manifest_hash,
  };
  const releaseTree = git("rev-parse", releaseCommitOid + "^{tree}");
  const priorTree = git("rev-parse", historyStartOid + "^{tree}");
  const historyCommit = (tree: string, description: string, ...parents: string[]) =>
    git("-c", "user.name=Technical", "-c", "user.email=technical@example.invalid",
      "commit-tree", tree, ...parents.flatMap((parent) => ["-p", parent]), "-m", description);
  const unrelated = historyCommit(priorTree, "Unrelated pre-release branch", historyStartOid);
  const merge = historyCommit(releaseTree, "Merge with unrelated pre-release branch", releaseCommitOid, unrelated);
  expect(inspectGoldReleaseHistory(request, { historyStartOid, commitOid: merge })).toMatchObject({
    historyScope: "HISTORICAL", observationCommitOid: merge, formalEligibility: false,
  });
  const alternate = historyCommit(releaseTree, "Second branch independently introduces same release", historyStartOid);
  const conflict = historyCommit(releaseTree, "Merge duplicate introduction", releaseCommitOid, alternate);
  expect(inspectGoldReleaseHistory(request, { historyStartOid, commitOid: conflict }))
    .toEqual({ status: "STRUCTURE_INVALID", error: "EVENT_CONFLICT" });

  const removed = historyCommit(priorTree, "Other parent removes release", releaseCommitOid);
  const restored = historyCommit(releaseTree, "Merge restores release", releaseCommitOid, removed);
  expect(inspectGoldReleaseHistory(request, { historyStartOid, commitOid: restored }))
    .toEqual({ status: "STRUCTURE_INVALID", error: "IMMUTABLE_RELEASE_MODIFIED" });

  writeFileSync(join(repo, ".git", "info", "grafts"), merge + " " + releaseCommitOid + "\n");
  expect(inspectGoldReleaseHistory(request, { historyStartOid, commitOid: merge }))
    .toEqual({ status: "STRUCTURE_INVALID", error: "HISTORY_INCOMPLETE" });
});

test("accepts only a unique successor of an earlier exact release", () => {
  writeFileSync(join(repo, "README"), "isolated root");
  const historyStartOid = commit();
  const roots = join(repo, "eval/professional-retrieval/releases");
  directory = join(roots, version);
  mkdirSync(directory, { recursive: true });
  const input = fixture({ marker: null });
  artifact(input);
  const releaseCommitOid = commit();
  const request = {
    repository: repo, releaseCommitOid, datasetVersion: version,
    datasetName: input.manifest.dataset_name, manifestHash: input.manifest.manifest_hash,
    corpusManifestVersion: input.corpusManifest.corpus_manifest_version,
    corpusManifestHash: input.corpusManifest.corpus_manifest_hash,
  };
  const successor = (datasetVersion: string, predecessorVersion: string, releasedAt = "2026-01-02T00:00:00Z") => {
    directory = join(roots, datasetVersion);
    mkdirSync(directory, { recursive: true });
    artifact(fixture({ marker: null, datasetVersion, predecessorVersion, releasedAt }));
    return commit();
  };
  const valid = successor("s18-test.2", version);
  expect(inspectGoldReleaseHistory(request, { historyStartOid, commitOid: valid }))
    .toMatchObject({ historyScope: "HISTORICAL", formalEligibility: false });
  expect(inspectGoldReleaseHistory(request, { historyStartOid, commitOid: successor("s18-test.3", version) }))
    .toEqual({ status: "STRUCTURE_INVALID", error: "SUCCESSOR_INVALID" });
  git("reset", "--hard", valid);
  expect(inspectGoldReleaseHistory(request, { historyStartOid, commitOid: successor("s18-test.3", "missing.1") }))
    .toEqual({ status: "STRUCTURE_INVALID", error: "SUCCESSOR_INVALID" });
  git("reset", "--hard", valid);
  expect(inspectGoldReleaseHistory(request, { historyStartOid, commitOid: successor("s18-test.3", "s18-test.2", timestamp) }))
    .toEqual({ status: "STRUCTURE_INVALID", error: "SUCCESSOR_INVALID" });
  git("reset", "--hard", valid);
  const exactSuccessor = fixture({ marker: null, datasetVersion: "s18-test.2",
    predecessorVersion: version, releasedAt: "2026-01-02T00:00:00Z" }).manifest;
  const before = {
    owner: "KNOWLEDGE", type: "snapshot", id: "isolated-dependency", version: "1",
    hash: hashGoldPayload("before-technical"), scopeHash: hashGoldPayload("isolated-scope"),
    status: "VALID", effective_until: null,
  };
  const observed = { ...before, hash: hashGoldPayload("observed-technical") };
  const review = {
    schema_version: "1", dataset_name: request.datasetName, dataset_version: request.datasetVersion,
    release_commit_oid: releaseCommitOid, manifest_hash: request.manifestHash,
    event_id: "isolated-material-review", previous_event_hash: null, recorded_at: "2026-01-03T00:00:00Z",
    changed_dependencies: [{ before, observed }], affected_case_ids: input.manifest.case_ids,
    release_level_impact: false, before_dependency_set_hash: hashGoldPayload([before]),
    observed_dependency_set_hash: hashGoldPayload([observed]), decision: "MATERIAL_IMPACT",
    review_evidence_ref: "isolated-review", approval_binding_ref: "isolated-binding",
    approval_proof_ref: "isolated-proof", approval_proof_hash: hashGoldPayload("isolated-proof"),
    successor: {
      dataset_name: exactSuccessor.dataset_name, dataset_version: exactSuccessor.dataset_version,
      release_commit_oid: valid, manifest_hash: exactSuccessor.manifest_hash,
    },
  };
  const reviewPath = join(repo, "eval/professional-retrieval/revalidations", version, review.event_id + ".json");
  const writeReview = (payload: typeof review) => {
    mkdirSync(join(repo, "eval/professional-retrieval/revalidations", version), { recursive: true });
    writeFileSync(reviewPath, JSON.stringify({ ...payload, event_hash: hashGoldPayload(payload) }));
    return commit();
  };
  const forgedSuccessor = { ...review, successor: { ...review.successor, manifest_hash: hashGoldPayload("wrong") } };
  expect(inspectGoldReleaseHistory(request, { historyStartOid, commitOid: writeReview(forgedSuccessor) }))
    .toEqual({ status: "STRUCTURE_INVALID", error: "SUCCESSOR_INVALID" });
  git("reset", "--hard", valid);
  const reviewed = writeReview(review);
  expect(inspectGoldReleaseHistory(request, { historyStartOid, commitOid: reviewed })).toMatchObject({
    historicalEvents: [{ kind: "revalidations", decision: "MATERIAL_IMPACT", commitOid: reviewed }],
    currentError: "CURRENT_OBSERVATION_UNAVAILABLE", formalEligibility: false,
  });

});

test("bounds Gold history at a verified empty anchor even with thousands of earlier commits", () => {
  const actualBase = process.env.GOLD_HISTORY_TEST_BASE;
  if (actualBase) {
    git("fetch", process.cwd(), actualBase);
    git("checkout", "--detach", "FETCH_HEAD");
    expect(Number(git("rev-list", "--count", "HEAD"))).toBeGreaterThan(2048);
  } else {
    const epoch = 1_760_000_000;
    const commits = Array.from({ length: 2050 }, (_, index) =>
      "commit refs/heads/main\ncommitter Technical <technical@example.invalid> " + (epoch + index) +
      " +0000\ndata 4\nbase\n\n").join("");
    execFileSync("git", ["-C", repo, "fast-import", "--quiet"], { input: commits });
    git("checkout", "--detach", "refs/heads/main");
  }
  const historyStartOid = git("rev-parse", "HEAD");
  directory = join(repo, "eval/professional-retrieval/releases", version);
  mkdirSync(directory, { recursive: true });
  const input = fixture({ marker: null });
  artifact(input);
  const releaseCommitOid = commit();
  const release = {
    repository: repo, releaseCommitOid, datasetVersion: version, datasetName: input.manifest.dataset_name,
    manifestHash: input.manifest.manifest_hash, corpusManifestVersion: input.corpusManifest.corpus_manifest_version,
    corpusManifestHash: input.corpusManifest.corpus_manifest_hash,
  };
  expect(inspectGoldReleaseHistory(release, { historyStartOid, commitOid: releaseCommitOid }))
    .toMatchObject({ historyScope: "HISTORICAL", formalEligibility: false });
}, 15000);
