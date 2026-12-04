import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test } from "vitest";
import { hashGoldPayload } from "../../packages/contracts/src/professional-retrieval-gold";

const cli = fileURLToPath(new URL("../../scripts/validate-professional-retrieval-gold.mjs", import.meta.url));
const version = "s18-test.1";
const timestamp = "2026-01-01T00:00:00Z";

function fixture({ marker = "SYNTHETIC", lifecycle = "RELEASED" }: {
  marker?: string | null;
  lifecycle?: string;
} = {}) {
  const identity = { dataset_name: "git-fixture", dataset_version: version };
  const context = { scene_id: "SYNTHETIC_SCENE", package_version: "v1" };
  const locale = "zh-CN";
  const corpus = { ...context, corpus_manifest_version: "synthetic.1", members: [] };
  const corpusManifest = { ...corpus, corpus_manifest_hash: hashGoldPayload(corpus) };
  const entry = {
    case_id: "git-case", dataset_version: version, locale, query_text: "合成查询",
    query_origin_type: "PROFESSIONALLY_AUTHORED_SYNTHETIC", scenario: "git-structure",
    context, hard_filter_expectations: [], expected_relevant: [], forbidden_results: [],
    label_state: "RESOLVED", expected_empty: true, evaluation_dimensions: ["expected-empty"],
    rationale: "合成", requirement_refs: ["S18-A03"], professional_approval_binding_id: "git-binding",
  };
  const cases = [{ ...entry, case_hash: hashGoldPayload(entry) }];
  const caseHashes = { [entry.case_id]: hashGoldPayload(entry) };
  const binding = {
    ...identity, ...context, binding_id: entry.professional_approval_binding_id,
    real_staff_assignment_ref: "synthetic-staff", capability: "PROFESSIONAL_REVIEW",
    reviewer_identity_ref: "synthetic-reviewer", qualification_ref: "synthetic-qualification",
    qualification_scope: "synthetic", approval_scope: "synthetic", case_hashes: caseHashes,
    corpus_manifest_hash: corpusManifest.corpus_manifest_hash, source_refs: ["synthetic-source"],
    reviewed_at: timestamp, approval_status: "APPROVED", effective_ref: "synthetic-effective",
  };
  const reviewBindings = [{ ...binding, binding_hash: hashGoldPayload(binding) }];
  const manifest = {
    ...identity, ...(marker === null ? {} : { fixture_kind: marker }), locale, schema_version: "1",
    lifecycle_status_at_release: lifecycle, review_state: "CURRENT", validity: "VALID",
    corpus_manifest_version: corpus.corpus_manifest_version, corpus_manifest_hash: corpusManifest.corpus_manifest_hash,
    case_ids: [entry.case_id], case_hashes: caseHashes, review_bindings_hash: hashGoldPayload(reviewBindings),
    professional_approval_binding_hash: hashGoldPayload(binding), created_at: timestamp, released_at: timestamp,
  };
  return { manifest: { ...manifest, manifest_hash: hashGoldPayload(manifest) }, corpusManifest, cases, reviewBindings };
}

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
