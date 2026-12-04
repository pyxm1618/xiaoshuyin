#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import {
  goldDatasetVersion,
  goldFixtureKind,
  validateGoldDataset,
} from "../packages/contracts/src/professional-retrieval-gold.ts";

class InvalidStructure extends Error {}

const gitEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_NO_REPLACE_OBJECTS: "1",
  GIT_NO_LAZY_FETCH: "1",
  // An empty allowlist also denies transports on Git versions without NO_LAZY_FETCH.
  GIT_ALLOW_PROTOCOL: "",
  GIT_TERMINAL_PROMPT: "0",
};

function git(repo, args, error, input) {
  const result = spawnSync("git", ["--literal-pathspecs", "-C", repo, ...args], {
    env: gitEnv,
    input,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.status !== 0) throw new InvalidStructure(error);
  return result.stdout;
}

function readArtifact(repo, commit, path) {
  const listing = git(repo, ["ls-tree", "--full-tree", "-z", commit, "--", path], "TREE_UNAVAILABLE");
  if (listing.length === 0) throw new InvalidStructure("ARTIFACT_NOT_FOUND");
  const entry = /^(100644|100755) blob ([0-9a-f]+)\t([^\0]+)\0$/.exec(listing.toString("utf8"));
  if (!entry || entry[3] !== path) throw new InvalidStructure("ARTIFACT_NOT_REGULAR");
  const objectOid = entry[2];
  // The tree mode is a declaration; cat-file blob can peel a tag to a blob.
  const objectType = git(repo, ["cat-file", "-t", objectOid], "BLOB_UNAVAILABLE").toString().trim();
  if (objectType !== "blob") throw new InvalidStructure("ARTIFACT_NOT_REGULAR");
  const contents = git(repo, ["cat-file", "blob", objectOid], "BLOB_UNAVAILABLE");
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(contents));
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) throw new InvalidStructure("INVALID_ARTIFACT_JSON");
    throw error;
  }
}

function validate(args) {
  if (args.length !== 3 || !args[0]) throw new InvalidStructure("INVALID_ARGUMENTS");
  const [repository, suppliedOid, datasetVersion] = args;
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(suppliedOid)) throw new InvalidStructure("INVALID_COMMIT_OID");
  if (!goldDatasetVersion.safeParse(datasetVersion).success) throw new InvalidStructure("INVALID_DATASET_VERSION");

  const repo = resolve(repository);
  const format = git(repo, ["rev-parse", "--show-object-format"], "INVALID_REPOSITORY").toString().trim();
  const oidLength = { sha1: 40, sha256: 64 }[format];
  if (suppliedOid.length !== oidLength) throw new InvalidStructure("INVALID_COMMIT_OID");
  const commitOid = suppliedOid.toLowerCase();
  const identity = git(repo, ["cat-file", "--batch-check=%(objectname) %(objecttype)"],
    "COMMIT_UNAVAILABLE", commitOid + "\n").toString().trim();
  const [resolvedOid, objectType] = identity.split(" ");
  if (resolvedOid !== commitOid || objectType === "missing") throw new InvalidStructure("COMMIT_UNAVAILABLE");
  if (objectType !== "commit") throw new InvalidStructure("NOT_A_COMMIT");

  const directory = "eval/professional-retrieval/synthetic/validator-self-test/" + datasetVersion;
  const manifest = readArtifact(repo, commitOid, directory + "/manifest.json");
  if (!goldFixtureKind.safeParse(manifest?.fixture_kind).success) throw new InvalidStructure("INVALID_FIXTURE_KIND");

  const result = validateGoldDataset({
    manifest,
    corpusManifest: readArtifact(repo, commitOid, directory + "/corpus-manifest.json"),
    cases: readArtifact(repo, commitOid, directory + "/cases.json"),
    reviewBindings: readArtifact(repo, commitOid, directory + "/review-bindings.json"),
  }, datasetVersion);
  return result.status === "STRUCTURE_ONLY" ? { ...result, commitOid } : result;
}

let result;
try {
  result = validate(process.argv.slice(2));
} catch (error) {
  result = {
    status: "STRUCTURE_INVALID",
    error: error instanceof InvalidStructure ? error.message : "VALIDATION_FAILED",
  };
}
process.stdout.write(JSON.stringify(result) + "\n");
process.exitCode = result.status === "STRUCTURE_ONLY" ? 0 : 1;
