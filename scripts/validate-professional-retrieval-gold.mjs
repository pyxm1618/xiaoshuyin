#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import {
  assessGoldCoverage,
  assessGoldDependencyImpact,
  assessGoldRevalidationEvent,
  canonicalJsonV1,
  checkGoldPrivacy,
  checkGoldApprovalEvidence,
  checkGoldAuthorityEvidence,
  checkGoldOwnerFacts,
  describeGoldScopedReferences,
  goldDatasetVersion,
  goldFixtureKind,
  hashGoldPayload,
  matchGoldObservationScope,
  validateGoldDataset,
  parseGoldArtifactJson,
  parseGoldHistoryEvent,
  validateFormalGoldCandidate,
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
    timeout: 15000,
  });
  if (result.status !== 0) throw new InvalidStructure(error);
  return result.stdout;
}

function readBlob(repo, commit, path) {
  const listing = git(repo, ["ls-tree", "--full-tree", "-z", commit, "--", path], "TREE_UNAVAILABLE");
  if (listing.length === 0) throw new InvalidStructure("ARTIFACT_NOT_FOUND");
  const entry = /^(100644|100755) blob ([0-9a-f]+)\t([^\0]+)\0$/.exec(listing.toString("utf8"));
  if (!entry || entry[3] !== path) throw new InvalidStructure("ARTIFACT_NOT_REGULAR");
  const objectOid = entry[2];
  // The tree mode is a declaration; cat-file blob can peel a tag to a blob.
  const objectType = git(repo, ["cat-file", "-t", objectOid], "BLOB_UNAVAILABLE").toString().trim();
  if (objectType !== "blob") throw new InvalidStructure("ARTIFACT_NOT_REGULAR");
  const contents = git(repo, ["cat-file", "blob", objectOid], "BLOB_UNAVAILABLE");
  return { objectOid, contents };
}

function readArtifact(repo, commit, path) {
  const { contents } = readBlob(repo, commit, path);
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(contents));
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) throw new InvalidStructure("INVALID_ARTIFACT_JSON");
    throw error;
  }
}

function exactCommit(repository, suppliedOid, datasetVersion) {
  if (typeof repository !== "string" || !repository || typeof suppliedOid !== "string") {
    throw new InvalidStructure("INVALID_ARGUMENTS");
  }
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

  return { repo, commitOid, format };
}

const readArtifacts = new WeakMap();

function validate(args) {
  if (args.length !== 3) throw new InvalidStructure("INVALID_ARGUMENTS");
  const [repository, suppliedOid, datasetVersion] = args;
  const { repo, commitOid } = exactCommit(repository, suppliedOid, datasetVersion);
  const directory = "eval/professional-retrieval/synthetic/validator-self-test/" + datasetVersion;
  const manifest = readArtifact(repo, commitOid, directory + "/manifest.json");
  if (!goldFixtureKind.safeParse(manifest?.fixture_kind).success) throw new InvalidStructure("INVALID_FIXTURE_KIND");

  const artifacts = {
    manifest,
    corpusManifest: readArtifact(repo, commitOid, directory + "/corpus-manifest.json"),
    cases: readArtifact(repo, commitOid, directory + "/cases.json"),
    reviewBindings: readArtifact(repo, commitOid, directory + "/review-bindings.json"),
  };
  const result = validateGoldDataset(artifacts, datasetVersion);
  if (result.status !== "STRUCTURE_ONLY") return result;
  const read = { ...result, commitOid };
  readArtifacts.set(read, { artifacts, identity: structuredClone(read), scope: "TECHNICAL_ONLY" });
  return read;
}

const releaseFiles = {
  manifest: "manifest.json",
  corpusManifest: "corpus-manifest.json",
  cases: "cases.json",
  reviewBindings: "review-bindings.json",
};

function failure(error) {
  return {
    status: "STRUCTURE_INVALID",
    error: error instanceof InvalidStructure ? error.message : "VALIDATION_FAILED",
  };
}

function verifiedObject(repo, format, type, oid) {
  const contents = git(repo, ["cat-file", type, oid], "OBJECT_UNAVAILABLE");
  const calculated = createHash(format).update(type + " " + contents.length + "\0").update(contents).digest("hex");
  if (calculated !== oid) throw new InvalidStructure("OBJECT_IDENTITY_MISMATCH");
  return contents;
}

function releaseTree(repo, format, commitOid, directory) {
  const commit = verifiedObject(repo, format, "commit", commitOid);
  let oid = /^tree ([0-9a-f]+)\n/.exec(commit.toString("utf8"))?.[1];
  for (const segment of directory.split("/")) {
    if (!oid || oid.length !== commitOid.length) throw new InvalidStructure("TREE_UNAVAILABLE");
    verifiedObject(repo, format, "tree", oid);
    const entry = git(repo, ["ls-tree", "-z", oid, "--", segment], "TREE_UNAVAILABLE").toString("utf8");
    const match = /^040000 tree ([0-9a-f]+)\t([^\0]+)\0$/.exec(entry);
    if (!match || match[2] !== segment) throw new InvalidStructure("RELEASE_INVENTORY_MISMATCH");
    oid = match[1];
  }
  if (oid.length !== commitOid.length) throw new InvalidStructure("TREE_UNAVAILABLE");
  verifiedObject(repo, format, "tree", oid);
  return oid;
}

export function readGoldRelease(request) {
  try {
    const { repository, releaseCommitOid, datasetVersion, datasetName, manifestHash,
      corpusManifestVersion, corpusManifestHash } = request;
    const { repo, commitOid, format } = exactCommit(repository, releaseCommitOid, datasetVersion);
    const directory = "eval/professional-retrieval/releases/" + datasetVersion;
    const treeOid = releaseTree(repo, format, commitOid, directory);
    const listing = git(repo, ["ls-tree", "-z", treeOid], "TREE_UNAVAILABLE")
      .toString("utf8").split("\0").filter(Boolean);
    const expectedPaths = new Set(Object.values(releaseFiles));
    if (!listing.some((entry) => entry.split("\t")[1] === releaseFiles.corpusManifest)) {
      throw new InvalidStructure("CORPUS_UNAVAILABLE");
    }
    if (listing.length !== expectedPaths.size ||
        !listing.every((entry) => expectedPaths.delete(entry.split("\t")[1]))) {
      throw new InvalidStructure("RELEASE_INVENTORY_MISMATCH");
    }

    const artifacts = {};
    const artifactIdentities = {};
    for (const [key, file] of Object.entries(releaseFiles)) {
      const { objectOid, contents } = readBlob(repo, commitOid, directory + "/" + file);
      const calculated = createHash(format).update("blob " + contents.length + "\0").update(contents).digest("hex");
      if (calculated !== objectOid) throw new InvalidStructure("OBJECT_IDENTITY_MISMATCH");
      try {
        artifacts[key] = parseGoldArtifactJson(contents);
      } catch (error) {
        if (error instanceof SyntaxError) throw new InvalidStructure("INVALID_ARTIFACT_JSON");
        throw error;
      }
      artifactIdentities[key] = {
        objectOid,
        rawHash: "sha256:" + createHash("sha256").update(contents).digest("hex"),
        semanticHash: hashGoldPayload(artifacts[key]),
      };
    }

    const result = validateFormalGoldCandidate(artifacts, datasetVersion);
    if (result.status !== "STRUCTURE_ONLY") return result;
    if (datasetName !== artifacts.manifest.dataset_name || manifestHash !== result.manifestHash ||
        corpusManifestVersion !== artifacts.corpusManifest.corpus_manifest_version ||
        corpusManifestHash !== result.corpusManifestHash) {
      throw new InvalidStructure("RELEASE_IDENTITY_MISMATCH");
    }
    const read = { ...result, releaseCommitOid: commitOid, artifactIdentities, formalEligibility: false,
      authorityError: "AUTHORITY_UNAVAILABLE" };
    readArtifacts.set(read, { artifacts, identity: structuredClone(read), scope: "STRUCTURE_ONLY" });
    return read;
  } catch (error) {
    return failure(error);
  }
}

const historyRoot = "eval/professional-retrieval";
const historyRoots = ["releases", "retirements", "revalidations"].map((root) => historyRoot + "/" + root);

function historyEntries(repo, commitOid, format) {
  const output = git(repo, ["ls-tree", "--full-tree", "-r", "-t", "-z", commitOid, "--",
    ...historyRoots], "HISTORY_INCOMPLETE");
  const entries = new Map();
  for (const record of output.toString("utf8").split("\0").filter(Boolean)) {
    const match = /^(040000 tree|100644 blob|100755 blob) ([0-9a-f]+)\t([^\t\r\n]+)$/.exec(record);
    if (!match) throw new InvalidStructure("HISTORY_INCOMPLETE");
    const [root, ...segments] = match[3].slice(historyRoot.length + 1).split("/");
    if (match[1] === "040000 tree") verifiedObject(repo, format, "tree", match[2]);
    if (segments.length === 0 && match[1] === "040000 tree") continue;
    if (root === "releases") {
      if (segments.length === 1 && match[1] === "040000 tree" &&
          goldDatasetVersion.safeParse(segments[0]).success) entries.set(match[3], match[2]);
      else if (segments.length !== 2 || !Object.values(releaseFiles).includes(segments[1]) ||
          !match[1].endsWith(" blob")) throw new InvalidStructure("RELEASE_INVENTORY_MISMATCH");
    } else if (root === "retirements" && segments.length === 1 && match[1].endsWith(" blob") &&
        segments[0].endsWith(".json") && goldDatasetVersion.safeParse(segments[0].slice(0, -5)).success) {
      entries.set(match[3], match[2]);
    } else if (root === "revalidations" && goldDatasetVersion.safeParse(segments[0]).success) {
      if (segments.length === 1 && match[1] === "040000 tree") continue;
      if (segments.length !== 2 || !match[1].endsWith(" blob") || !segments[1].endsWith(".json")) {
        throw new InvalidStructure("EVENT_CONFLICT");
      }
      entries.set(match[3], match[2]);
    } else {
      throw new InvalidStructure("EVENT_CONFLICT");
    }
  }
  return entries;
}

function isAncestor(snapshots, ancestor, descendant) {
  const pending = [descendant];
  const seen = new Set();
  while (pending.length) {
    const oid = pending.pop();
    if (oid === ancestor) return true;
    if (seen.has(oid)) continue;
    seen.add(oid);
    pending.push(...snapshots.get(oid).parents);
  }
  return false;
}

function readHistoricalReleases(repo, introduction, snapshots) {
  const releases = new Map();
  for (const [path, oid] of introduction) {
    if (!path.startsWith(historyRoot + "/releases/")) continue;
    const datasetVersion = path.split("/").at(-1);
    const { contents } = readBlob(repo, oid, path + "/manifest.json");
    const manifest = parseGoldArtifactJson(contents);
    const release = readGoldRelease({
      repository: repo, releaseCommitOid: oid, datasetVersion,
      datasetName: manifest?.dataset_name, manifestHash: manifest?.manifest_hash,
      corpusManifestVersion: manifest?.corpus_manifest_version, corpusManifestHash: manifest?.corpus_manifest_hash,
    });
    if (release.status !== "STRUCTURE_ONLY") throw new InvalidStructure(release.error);
    releases.set(datasetVersion, { oid, manifest });
  }

  const successors = new Map();
  for (const [version, { oid, manifest }] of releases) {
    const predecessorVersion = manifest.predecessor_dataset_version;
    if (predecessorVersion === undefined) continue;
    const predecessor = releases.get(predecessorVersion);
    if (!predecessor || predecessor.oid === oid || !isAncestor(snapshots, predecessor.oid, oid) ||
        predecessor.manifest.dataset_name !== manifest.dataset_name ||
        Date.parse(predecessor.manifest.released_at) >= Date.parse(manifest.released_at) ||
        successors.has(predecessorVersion)) throw new InvalidStructure("SUCCESSOR_INVALID");
    successors.set(predecessorVersion, version);
  }
  return { releases, successors };
}

function validateHistoricalEvents(repo, format, introduction, snapshots, releases, successors) {
  const eventIds = new Set();
  const byPredecessor = new Map();
  for (const [path, oid] of introduction) {
    const kind = path.split("/")[2];
    if (kind === "releases") continue;
    const { objectOid } = readBlob(repo, oid, path);
    const contents = verifiedObject(repo, format, "blob", objectOid);
    const event = parseGoldHistoryEvent(kind, parseGoldArtifactJson(contents));
    const release = releases.get(event?.dataset_version);
    const expectedPath = event && historyRoot + "/" + kind + "/" + event.dataset_version +
      (kind === "retirements" ? ".json" : "/" + event.event_id + ".json");
    if (!event || path !== expectedPath || !release || eventIds.has(event.event_id) || eventIds.has(event.event_hash) ||
        event.release_commit_oid !== release.oid || event.dataset_name !== release.manifest.dataset_name ||
        event.manifest_hash !== release.manifest.manifest_hash || !isAncestor(snapshots, release.oid, oid) ||
        Date.parse(event.recorded_at) < Date.parse(release.manifest.released_at)) {
      throw new InvalidStructure("EVENT_CONFLICT");
    }
    if (event.affected_case_ids?.some((id) => !Object.hasOwn(release.manifest.case_hashes, id))) {
      throw new InvalidStructure("EVENT_CONFLICT");
    }
    if (event.successor) {
      const successorVersion = successors.get(event.dataset_version);
      const successor = releases.get(successorVersion);
      if (!successor || successorVersion !== event.successor.dataset_version ||
          successor.oid !== event.successor.release_commit_oid ||
          successor.manifest.dataset_name !== event.successor.dataset_name ||
          successor.manifest.manifest_hash !== event.successor.manifest_hash ||
          !isAncestor(snapshots, successor.oid, oid)) throw new InvalidStructure("SUCCESSOR_INVALID");
    }
    eventIds.add(event.event_id);
    eventIds.add(event.event_hash);
    const key = JSON.stringify([event.dataset_version, event.previous_event_hash]);
    if (byPredecessor.has(key)) throw new InvalidStructure("EVENT_CONFLICT");
    byPredecessor.set(key, { event, oid, kind });
  }

  const history = new Map();
  const eventsByVersion = new Map();
  let consumed = 0;
  for (const [version, release] of releases) {
    let prior = { oid: release.oid, time: Date.parse(release.manifest.released_at), hash: null };
    const events = [];
    const eventPayloads = [];
    while (true) {
      const next = byPredecessor.get(JSON.stringify([version, prior.hash]));
      if (!next) break;
      const { event, oid, kind } = next;
      const time = Date.parse(event.recorded_at);
      if (events.length >= byPredecessor.size || time < prior.time || !isAncestor(snapshots, prior.oid, oid) ||
          (events.length > 0 && prior.oid === oid) ||
          events.some((entry) => entry.kind === "retirements") ||
          (events.some((entry) => entry.decision === "PERMANENT_INVALID") && kind !== "retirements")) {
        throw new InvalidStructure("EVENT_CONFLICT");
      }
      events.push({ kind, eventHash: event.event_hash, decision: event.decision, commitOid: oid });
      eventPayloads.push({ kind, event, commitOid: oid });
      prior = { oid, time, hash: event.event_hash };
      consumed += 1;
    }
    history.set(version, events);
    eventsByVersion.set(version, eventPayloads);
  }
  if (consumed !== byPredecessor.size) throw new InvalidStructure("EVENT_CONFLICT");
  return { history, eventsByVersion };
}

export function inspectGoldReleaseHistory(request, observation) {
  try {
    const release = readGoldRelease(request);
    if (release.status !== "STRUCTURE_ONLY") return release;
    const { repository, datasetVersion } = request;
    const { repo, commitOid, format } = exactCommit(repository, observation.commitOid, datasetVersion);
    const { commitOid: start } = exactCommit(repository, observation.historyStartOid, datasetVersion);
    if (git(repo, ["rev-parse", "--is-shallow-repository"], "HISTORY_INCOMPLETE").toString().trim() !== "false") {
      throw new InvalidStructure("HISTORY_INCOMPLETE");
    }

    const graftFile = git(repo, ["rev-parse", "--path-format=absolute", "--git-path", "info/grafts"],
      "HISTORY_INCOMPLETE").toString().trim();
    if (!graftFile || lstatSync(graftFile, { throwIfNoEntry: false })) {
      throw new InvalidStructure("HISTORY_INCOMPLETE");
    }
    const priorChanges = git(repo, ["rev-list", "--full-history", "--max-count=1", start, "--", ...historyRoots],
      "HISTORY_INCOMPLETE").toString().trim();
    if (priorChanges) throw new InvalidStructure("HISTORY_INCOMPLETE");
    const priorCommits = new Set(git(repo, ["rev-list", start], "HISTORY_INCOMPLETE")
      .toString().trim().split("\n"));

    const snapshots = new Map();
    const pending = [commitOid];
    while (pending.length) {
      const oid = pending.pop();
      if (snapshots.has(oid)) continue;
      if (snapshots.size >= 2048) throw new InvalidStructure("HISTORY_INCOMPLETE");
      if (priorCommits.has(oid)) {
        verifiedObject(repo, format, "commit", oid);
        const entries = historyEntries(repo, oid, format);
        if (entries.size) throw new InvalidStructure("HISTORY_INCOMPLETE");
        snapshots.set(oid, { parents: [], entries });
        continue;
      }
      const commit = verifiedObject(repo, format, "commit", oid);
      const header = commit.subarray(0, commit.indexOf("\n\n")).toString("utf8");
      const parents = header.split("\n").filter((line) => line.startsWith("parent "))
        .map((line) => line.slice(7));
      if (!parents.every((parent) => parent.length === oid.length && /^[0-9a-f]+$/.test(parent))) {
        throw new InvalidStructure("HISTORY_INCOMPLETE");
      }
      const gitParents = git(repo, ["rev-list", "--parents", "-1", oid], "HISTORY_INCOMPLETE")
        .toString().trim().split(" ");
      if (gitParents.join(" ") !== [oid, ...parents].join(" ")) throw new InvalidStructure("HISTORY_INCOMPLETE");
      const rootTreeOid = /^tree ([0-9a-f]+)\n/.exec(header)?.[1];
      if (!rootTreeOid || rootTreeOid.length !== oid.length) throw new InvalidStructure("HISTORY_INCOMPLETE");
      verifiedObject(repo, format, "tree", rootTreeOid);
      snapshots.set(oid, { parents, entries: historyEntries(repo, oid, format) });
      pending.push(...parents);
    }

    if (!snapshots.has(start) || snapshots.get(start).entries.size !== 0) {
      throw new InvalidStructure("HISTORY_INCOMPLETE");
    }
    const introduction = new Map();
    for (const [oid, { parents, entries }] of snapshots) {
      const inherited = new Set();
      for (const parent of parents) {
        for (const [path, objectOid] of snapshots.get(parent).entries) {
          if (entries.get(path) !== objectOid) {
            throw new InvalidStructure(path.startsWith(historyRoot + "/releases/") ?
              "IMMUTABLE_RELEASE_MODIFIED" : "EVENT_CONFLICT");
          }
          inherited.add(path);
        }
      }
      for (const path of entries.keys()) {
        if (inherited.has(path)) continue;
        if (!isAncestor(snapshots, start, oid)) throw new InvalidStructure("HISTORY_INCOMPLETE");
        if (introduction.has(path)) throw new InvalidStructure("EVENT_CONFLICT");
        introduction.set(path, oid);
      }
    }
    const releasePath = historyRoot + "/releases/" + datasetVersion;
    if (introduction.get(releasePath) !== release.releaseCommitOid) {
      throw new InvalidStructure("RELEASE_INTRODUCTION_MISMATCH");
    }
    const { releases, successors } = readHistoricalReleases(repo, introduction, snapshots);
    const { history, eventsByVersion } = validateHistoricalEvents(repo, format, introduction, snapshots, releases, successors);
    const read = {
      ...release,
      historicalEvents: history.get(datasetVersion),
      historyScope: "HISTORICAL",
      observationCommitOid: commitOid,
      historyStartOid: start,
      currentError: "CURRENT_OBSERVATION_UNAVAILABLE",
    };
    readArtifacts.set(read, {
      ...readArtifacts.get(release), identity: structuredClone(read), scope: "HISTORICAL",
      events: eventsByVersion.get(datasetVersion),
      ancestry: new Set(snapshots.keys()),
    });
    return read;
  } catch (error) {
    return failure(error);
  }
}

export { validateFormalGoldCandidate };

export function readSyntheticGoldForTechnicalTest(request) {
  try {
    return validate([request.repository, request.commitOid, request.datasetVersion]);
  } catch (error) {
    return failure(error);
  }
}

export function checkTechnicalGoldAuthority(readResult, input) {
  const resolved = readArtifacts.get(readResult);
  const blocked = (error) => ({ status: "BLOCKED", error, formalEligibility: false });
  if (!resolved || resolved.scope === "TECHNICAL_ONLY") return blocked("UNVERIFIED_READ_RESULT");
  if (input?.request?.releaseCommitOid !== resolved.identity.releaseCommitOid) {
    return blocked("RELEASE_IDENTITY_MISMATCH");
  }
  if (resolved.identity.observationCommitOid && input.request.observationId !== resolved.identity.observationCommitOid) {
    return blocked("OBSERVATION_IDENTITY_MISMATCH");
  }
  const authority = checkGoldAuthorityEvidence(input.request, input.resolution);
  if (authority.status !== "TECHNICAL_MATCH") return authority;
  const owners = checkGoldOwnerFacts(resolved.artifacts, input.request, input.references, input.ownerFacts);
  if (owners.status !== "TECHNICAL_MATCH") return owners;
  return checkGoldApprovalEvidence(resolved.artifacts, input.request, input.approvals, input.resolution);
}

function evaluationState(manifest) {
  return {
    release: { lifecycle: manifest.lifecycle_status_at_release, review: manifest.review_state, validity: manifest.validity },
    current: { lifecycle: "UNAVAILABLE", review: "UNAVAILABLE", validity: "UNAVAILABLE" },
  };
}

export function projectGoldEvaluationInput(readResult) {
  const resolved = readArtifacts.get(readResult);
  if (!resolved) return failure(new InvalidStructure("UNVERIFIED_READ_RESULT"));
  const { artifacts, identity, scope } = resolved;
  const privacy = checkGoldPrivacy(artifacts);
  if (privacy.status === "STRUCTURE_INVALID") return privacy;
  const { manifest, corpusManifest, cases, reviewBindings } = artifacts;
  const coverage = scope !== "TECHNICAL_ONLY" ? assessGoldCoverage(artifacts) : undefined;
  const referenceInventory = scope !== "TECHNICAL_ONLY" ? describeGoldScopedReferences(artifacts) : undefined;
  const indexed = new Map(cases.map((entry) => [entry.case_id, entry]));
  return structuredClone({
    status: "PROJECTED",
    scope,
    formalEligibility: false,
    identity,
    datasetName: manifest.dataset_name,
    state: evaluationState(manifest),
    corpusManifestVersion: corpusManifest.corpus_manifest_version,
    sceneId: corpusManifest.scene_id,
    packageVersion: corpusManifest.package_version,
    members: corpusManifest.members,
    cases: manifest.case_ids.map((id) => {
      const entry = indexed.get(id);
      return {
        ...entry,
        expected_relevant: entry.expected_relevant.map((ref) => ({
          ...ref, gain: ref.relevance === "PRIMARY" ? 2 : 1,
        })),
      };
    }),
    coverage,
    referenceInventory,
    professionalApprovalBindingHash: manifest.professional_approval_binding_hash,
    approvalBindings: reviewBindings.map((binding) => ({
      bindingId: binding.binding_id, bindingHash: binding.binding_hash,
    })),
  });
}

export function revalidateGoldRelease(request, previousExactIdentity) {
  const read = inspectGoldReleaseHistory(request, request.observation);
  if (read.status !== "STRUCTURE_ONLY") return read;
  const original = readArtifacts.get(previousExactIdentity);
  if (!original || original.scope === "TECHNICAL_ONLY" ||
      original.identity.releaseCommitOid !== read.releaseCommitOid ||
      original.identity.manifestHash !== read.manifestHash ||
      original.identity.corpusManifestHash !== read.corpusManifestHash ||
      canonicalJsonV1(original.identity.artifactIdentities) !== canonicalJsonV1(read.artifactIdentities)) {
    return failure(new InvalidStructure("RELEASE_IDENTITY_MISMATCH"));
  }
  const current = readArtifacts.get(read);
  if (original.identity.observationCommitOid &&
      (original.identity.historyStartOid !== read.historyStartOid ||
        !current.ancestry.has(original.identity.observationCommitOid))) {
    return failure(new InvalidStructure("HISTORY_INCOMPLETE"));
  }
  const before = request.technicalComparison?.before;
  const observed = request.technicalComparison?.observed;
  const exact = { dataset_name: request.datasetName, dataset_version: request.datasetVersion,
    release_commit_oid: read.releaseCommitOid, manifest_hash: read.manifestHash };
  const matches = (snapshot, observationId) => {
    try {
      return snapshot?.observation_id === observationId &&
        canonicalJsonV1(snapshot.identity) === canonicalJsonV1(exact) &&
        canonicalJsonV1(snapshot.case_ids) === canonicalJsonV1(current.artifacts.manifest.case_ids);
    } catch (error) {
      if (error instanceof TypeError || error instanceof RangeError) return false;
      throw error;
    }
  };
  const comparisonMatches = original.identity.observationCommitOid &&
    matches(before, original.identity.observationCommitOid) && matches(observed, read.observationCommitOid);
  const scopeMatches = comparisonMatches && matchGoldObservationScope(current.artifacts, before) &&
    matchGoldObservationScope(current.artifacts, observed);
  const impact = scopeMatches ? assessGoldDependencyImpact(before, observed) : undefined;
  let comparisonError;
  if (request.technicalComparison && !comparisonMatches) comparisonError = "OBSERVATION_IDENTITY_MISMATCH";
  else if (comparisonMatches && !scopeMatches) comparisonError = "OBSERVATION_DEPENDENCIES_INCOMPLETE";
  const events = current.events;
  const currentEvent = events.at(-1);
  const originalEvents = new Set((original.events ?? []).map((entry) => entry.event.event_hash));
  const technicalReview = impact && currentEvent?.kind === "revalidations" &&
    !originalEvents.has(currentEvent.event.event_hash) ?
    assessGoldRevalidationEvent(before, observed, currentEvent.event) : undefined;
  return {
    status: "BLOCKED",
    technicalReview,
    comparisonError,
    formalEligibility: false,
    error: "CURRENT_OBSERVATION_UNAVAILABLE",
    historicalRead: read,
    state: evaluationState(current.artifacts.manifest),
    impact,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let result;
  try {
    result = validate(process.argv.slice(2));
  } catch (error) {
    result = failure(error);
  }
  process.stdout.write(JSON.stringify(result) + "\n");
  process.exitCode = result.status === "STRUCTURE_ONLY" ? 0 : 1;
}
