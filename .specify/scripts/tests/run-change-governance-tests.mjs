#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const validator = path.resolve(here, "..", "validate-change-governance.mjs");
const results = [];

function write(root, rel, content) {
  const target = path.join(root, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, "utf8");
}
function run(root, base, env = {}, args = []) {
  const r = spawnSync(process.execPath, [validator, "--base", base, "--head", "HEAD", ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, GOVERNANCE_TARGET:"main", ...env },
  });
  return { code: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") };
}
function git(root, args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}
function commit(root, message) {
  git(root, ["add", "-A"]);
  git(root, ["commit", "-m", message]);
  return git(root, ["rev-parse", "HEAD"]);
}
function blobSha(content) {
  const b = Buffer.isBuffer(content) ? content : Buffer.from(content);
  return crypto.createHash("sha1").update(Buffer.from("blob " + b.length + "\0")).update(b).digest("hex");
}
function taskDigest(records) {
  return blobSha(records.map((r) => r.id + "\0" + r.verify).join("\n"));
}
function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "xiaoshuyin-change-gov-"));
  git(root, ["init", "-q"]);
  git(root, ["config", "user.email", "governance-test@example.invalid"]);
  git(root, ["config", "user.name", "Governance Test"]);
  write(root, "README.md", "fixture\n");
  return root;
}
function record(name, expected, actual, marker = "") {
  let pass = actual.code === expected;
  if (pass && marker && !actual.out.includes(marker)) pass = false;
  results.push({ name, expected, actual: actual.code, marker, pass, out: actual.out });
}
function cleanup(root) {
  fs.rmSync(root, { recursive: true, force: true });
}
function addFeature(root, feature, spec = "# spec\n") {
  write(root, "specs/" + feature + "/spec.md", spec);
}
function addOwnership(root, rules) {
  write(root, ".specify/implementation-ownership.json", JSON.stringify({
    schemaVersion: 1,
    resolution: "LONGEST_MATCH",
    rules,
  }, null, 2) + "\n");
}
function ownershipRule(id, kind, matchPath, ownershipKind, features) {
  return { id, match: { kind, path: matchPath }, ownership: { kind: ownershipKind, features } };
}
function addTaskProvenanceRegistry(root, sharedRemediations = []) {
  write(root, ".specify/task-provenance-registry.json", JSON.stringify({
    schemaVersion: 2,
    sharedRemediations,
  }, null, 2) + "\n");
}
function addAuthorityBase(root, targetUnits) {
  const docs = [
    "Docs/总产品需求.md",
    "Docs/V1产品需求.md",
    "Docs/总体技术架构.md",
    "Docs/V1技术设计.md",
  ];
  const contents = new Map();
  for (const rel of docs) {
    const content = rel === "Docs/V1产品需求.md"
      ? "# V1\n## Normative A\nold normative\n## Metadata\nold reference\n"
      : "# Authority\nbody " + rel + "\n";
    contents.set(rel, content);
    write(root, rel, content);
  }
  writeAuthoritySnapshot(root, contents);
  const documents = docs.map((rel) => ({
    path: rel,
    units: rel === "Docs/V1产品需求.md" ? targetUnits : [{
      id: "UNIT-" + rel,
      selector: { kind: "MARKDOWN_SECTION_SHALLOW", heading: "# Authority" },
      normative: true,
      lifecycle: "FUTURE_UNIMPLEMENTED",
      futureReason: "fixture future authority",
      downstreamBindings: [],
    }],
  }));
  write(root, ".specify/authority-unit-registry.json", JSON.stringify({
    schemaVersion: 2,
    documents,
  }, null, 2) + "\n");
}

function writeAuthoritySnapshot(root, overrideMap = null) {
  const docs = [
    "Docs/总产品需求.md",
    "Docs/V1产品需求.md",
    "Docs/总体技术架构.md",
    "Docs/V1技术设计.md",
  ];
  const authorityInputs = docs.map((rel) => {
    const content = overrideMap?.get(rel) ?? fs.readFileSync(path.join(root, rel));
    return { path: rel, blobSha: blobSha(content) };
  });
  write(root, ".specify/authority-inputs.json", JSON.stringify({
    schemaVersion: 1,
    algorithm: "git-blob-sha1",
    authorityInputs,
  }, null, 2) + "\n");
}
function refreshSnapshot(root) {
  writeAuthoritySnapshot(root);
}
function authorityUnits({ bind = true } = {}) {
  return [
    {
      id: "AUTH-V1-ROOT",
      selector: { kind: "MARKDOWN_SECTION_SHALLOW", heading: "# V1" },
      normative: true,
      lifecycle: "FUTURE_UNIMPLEMENTED",
      futureReason: "fixture future authority",
      downstreamBindings: [],
    },
    {
      id: "AUTH-A",
      selector: { kind: "MARKDOWN_SECTION_SHALLOW", heading: "## Normative A" },
      normative: true,
      lifecycle: bind ? "IMPLEMENTED" : "FUTURE_UNIMPLEMENTED",
      ...(bind ? {} : { futureReason: "fixture future authority" }),
      downstreamBindings: bind ? [{
        feature: "001-feature-a",
        specPath: "specs/001-feature-a",
        requirements: [{
          id: "FR-001",
          selector: { kind: "MARKDOWN_SECTION", heading: "## FR-001 Contract" },
          requiredArtifacts: ["tests/a.test.ts"],
        }],
      }] : [],
    },
    {
      id: "AUTH-METADATA",
      selector: { kind: "MARKDOWN_SECTION_SHALLOW", heading: "## Metadata" },
      normative: false,
      lifecycle: "NON_NORMATIVE",
      downstreamBindings: [],
      allowedNoImpactKinds: ["NON_NORMATIVE_METADATA"],
    },
  ];
}

function impactManifest(root, base, unitImpacts, changeId = "authority-test") {
  const prev = Buffer.from(execFileSync("git", ["show", base + ":Docs/V1产品需求.md"], { cwd: root }));
  const next = fs.readFileSync(path.join(root, "Docs/V1产品需求.md"));
  write(root, ".specify/authority-impacts/test.json", JSON.stringify({
    schemaVersion: 2,
    changeId,
    status: "CONVERGED",
    authorityChanges: [{
      path: "Docs/V1产品需求.md",
      previousBlobSha: blobSha(prev),
      newBlobSha: blobSha(next),
    }],
    unitImpacts,
  }, null, 2) + "\n");
}

// G1-A: production implementation without binding still fails.
{
  const root = project();
  addFeature(root, "010-compliance-feature-policy-foundation");
  addOwnership(root, [ownershipRule("compliance", "PREFIX", "packages/compliance/", "FEATURE", ["010-compliance-feature-policy-foundation"])]);
  const base = commit(root, "base");
  write(root, "packages/compliance/src/new.ts", "export const x = 1;\n");
  commit(root, "no binding");
  record("G1-A production implementation without binding fails", 1, run(root, base), "Exactly one changed .specify/change-bindings");
  cleanup(root);
}

// G1: deletion and rename out of a protected production path still require ownership binding.
for (const rename of [false, true]) {
  const root = project();
  addFeature(root, "001-feature-a");
  addOwnership(root, [ownershipRule("owned", "PREFIX", "packages/owned/", "FEATURE", ["001-feature-a"])]);
  write(root, "packages/owned/old.ts", "export const old = 1;\n");
  const base = commit(root, "base");
  if (rename) {
    fs.mkdirSync(path.join(root, "Docs"), { recursive: true });
    fs.renameSync(path.join(root, "packages/owned/old.ts"), path.join(root, "Docs/old.ts"));
  } else fs.unlinkSync(path.join(root, "packages/owned/old.ts"));
  commit(root, "remove protected path");
  record("G1 protected production " + (rename ? "rename" : "deletion") + " requires binding", 1, run(root, base), "Exactly one changed .specify/change-bindings");
  cleanup(root);
}

// G1-C1: real production path cannot self-bind to unrelated existing spec.
{
  const root = project();
  addFeature(root, "010-compliance-feature-policy-foundation");
  addFeature(root, "001-family-identity-core");
  addOwnership(root, [ownershipRule("compliance", "PREFIX", "packages/compliance/", "FEATURE", ["010-compliance-feature-policy-foundation"])]);
  const base = commit(root, "base");
  write(root, "packages/compliance/src/new.ts", "export const x = 1;\n");
  write(root, ".specify/change-bindings/attack.json", JSON.stringify({
    schemaVersion: 2,
    changeId: "unrelated-spec",
    classification: "FEATURE_IMPLEMENTATION",
    featureBindings: [{
      feature: "001-family-identity-core",
      specPath: "specs/001-family-identity-core",
      implementationPaths: ["packages/compliance/src/new.ts"],
    }],
  }, null, 2) + "\n");
  commit(root, "attack");
  record("G1-C1 unrelated existing spec self-binding is rejected", 1, run(root, base), "Implementation ownership mismatch");
  cleanup(root);
}

// G1-C2/C3: shared ownership is finite; unauthorized fails, explicitly authorized passes.
{
  const root = project();
  addFeature(root, "010-compliance-feature-policy-foundation");
  addFeature(root, "011-digital-use-node-manifest-routing-foundation");
  addFeature(root, "001-family-identity-core");
  addOwnership(root, [ownershipRule("shared", "PREFIX", "packages/shared/", "SHARED", [
    "010-compliance-feature-policy-foundation",
    "011-digital-use-node-manifest-routing-foundation",
  ])]);
  const base = commit(root, "base");
  write(root, "packages/shared/new.ts", "export const x = 1;\n");
  write(root, ".specify/change-bindings/attack.json", JSON.stringify({
    schemaVersion: 2, changeId: "shared-attack", classification: "FEATURE_IMPLEMENTATION",
    featureBindings: [{ feature: "001-family-identity-core", specPath: "specs/001-family-identity-core", implementationPaths: ["packages/shared/new.ts"] }],
  }, null, 2) + "\n");
  commit(root, "unauthorized");
  record("G1-C2 shared production path rejects unauthorized feature", 1, run(root, base), "Implementation ownership mismatch");
  cleanup(root);
}
{
  const root = project();
  addFeature(root, "010-compliance-feature-policy-foundation");
  addFeature(root, "011-digital-use-node-manifest-routing-foundation");
  addOwnership(root, [ownershipRule("shared", "PREFIX", "packages/shared/", "SHARED", [
    "010-compliance-feature-policy-foundation",
    "011-digital-use-node-manifest-routing-foundation",
  ])]);
  const base = commit(root, "base");
  write(root, "packages/shared/new.ts", "export const x = 1;\n");
  write(root, ".specify/change-bindings/valid.json", JSON.stringify({
    schemaVersion: 2, changeId: "shared-valid", classification: "FEATURE_IMPLEMENTATION",
    featureBindings: [{ feature: "010-compliance-feature-policy-foundation", specPath: "specs/010-compliance-feature-policy-foundation", implementationPaths: ["packages/shared/new.ts"] }],
  }, null, 2) + "\n");
  commit(root, "authorized");
  record("G1-C3 explicitly authorized shared ownership passes", 0, run(root, base), "Change governance PASS");
  cleanup(root);
}

// G1-C4: unknown production path fails closed.
{
  const root = project();
  addFeature(root, "010-compliance-feature-policy-foundation");
  addOwnership(root, [ownershipRule("known", "PREFIX", "packages/known/", "FEATURE", ["010-compliance-feature-policy-foundation"])]);
  const base = commit(root, "base");
  write(root, "packages/unknown/new.ts", "export const x = 1;\n");
  write(root, ".specify/change-bindings/unknown.json", JSON.stringify({
    schemaVersion: 2, changeId: "unknown-path", classification: "FEATURE_IMPLEMENTATION",
    featureBindings: [{ feature: "010-compliance-feature-policy-foundation", specPath: "specs/010-compliance-feature-policy-foundation", implementationPaths: ["packages/unknown/new.ts"] }],
  }, null, 2) + "\n");
  commit(root, "unknown");
  record("G1-C4 unknown production path fails closed", 1, run(root, base), "No registered implementation ownership");
  cleanup(root);
}

// G1-C5: production cannot be reclassified as repository infrastructure.
{
  const root = project();
  addFeature(root, "010-compliance-feature-policy-foundation");
  addOwnership(root, [ownershipRule("compliance", "PREFIX", "packages/compliance/", "FEATURE", ["010-compliance-feature-policy-foundation"])]);
  const base = commit(root, "base");
  write(root, "packages/compliance/src/new.ts", "export const x = 1;\n");
  write(root, ".specify/change-bindings/infra.json", JSON.stringify({
    schemaVersion: 2, changeId: "infra-attack", classification: "REPOSITORY_INFRASTRUCTURE",
    exemptionClass: "BUILD_TOOLING", paths: ["packages/compliance/src/new.ts"],
  }, null, 2) + "\n");
  commit(root, "infra attack");
  record("G1-C5 production-as-infrastructure attack fails", 1, run(root, base), "Product implementation changes require classification FEATURE_IMPLEMENTATION");
  cleanup(root);
}

// Exercise the actual Bun 1.4.4 lock transition, including source and integrity metadata.
const originalQueueLock = execFileSync("git", [
  "show", "d9c8e083c0bd4443af1297a48911551756b359f6:bun.lock",
], { cwd: here, encoding: "utf8" });
const queueLockPatch = path.join(here, "fixtures", "phase4-pg-boss-lock.patch");
for (const scenario of [
  { name: "exact queue dependency and lock pair", expected: 0 },
  { name: "missing lockfile", noLock: true, expected: 1 },
  { name: "missing API manifest", noApi: true, expected: 1 },
  { name: "lock-only infrastructure cannot stage the queue pin", infrastructure: true, expected: 1 },
  { name: "unrelated standalone lock maintenance", infrastructure: true, ordinaryLock: true, expected: 0 },
  { name: "unrelated feature", wrongOwner: true, expected: 1 },
  { name: "unrelated runtime dependency", extraDependency: true, expected: 1 },
  { name: "unrelated lock resolution", extraLockPackage: true, expected: 1 },
  { name: "missing queue transitive resolution", missingTransitive: true, expected: 1 },
  { name: "changed queue source with same package version", alteredSource: true, expected: 1 },
  { name: "normal API package edit after adoption", adopted: true, noLock: true, expected: 0 },
  { name: "remove adopted API pin without lock", adopted: true, removePin: true, noLock: true, expected: 1 },
  { name: "non-exact queue version", version: "^12.40.0", expected: 1 },
  { name: "missing build tooling declaration", noExemption: true, expected: 1 },
]) {
  const root = project();
  const queueFeature = "phase4-caregiver-action-plan";
  const otherFeature = "001-family-identity-core";
  const apiPath = "apps/server/api/package.json";
  const lockPath = "bun.lock";
  const otherPath = "packages/another/src/index.ts";
  addFeature(root, queueFeature);
  addFeature(root, otherFeature);
  addOwnership(root, [
    ownershipRule("queue-api-package", "EXACT", apiPath, "FEATURE", [queueFeature]),
    ownershipRule("another", "EXACT", otherPath, "FEATURE", [otherFeature]),
  ]);
  const api = { name: "@xiaoshuyin/server", dependencies: { pg: "^8.16.0" } };
  const pinnedApi = { ...api, dependencies: { ...api.dependencies, "pg-boss": "12.40.0" } };
  write(root, apiPath, JSON.stringify(scenario.adopted ? pinnedApi : api));
  write(root, lockPath, originalQueueLock);
  if (scenario.adopted) git(root, ["apply", "--unidiff-zero", queueLockPatch]);
  const base = commit(root, "base");
  if (scenario.noApi) {
    write(root, otherPath, "export const unrelated = true;\n");
  } else if (!scenario.infrastructure) {
    const candidate = scenario.adopted
      ? (scenario.removePin ? api : { ...pinnedApi, scripts: { dev: "bun src/server.ts" } })
      : { ...api, dependencies: { ...api.dependencies, "pg-boss": scenario.version ?? "12.40.0" } };
    if (scenario.extraDependency) candidate.dependencies.unrelated = "1.0.0";
    write(root, apiPath, JSON.stringify(candidate));
  }
  if (!scenario.noLock && !scenario.ordinaryLock) {
    git(root, ["apply", "--unidiff-zero", queueLockPatch]);
  }
  let lock = fs.readFileSync(path.join(root, lockPath), "utf8");
  if (scenario.missingTransitive) lock = lock.replace(/^    "luxon": \[.*\],\n/m, "");
  if (scenario.alteredSource) lock = lock.replace(
    /https:\/\/registry\.npmmirror\.com\/pg-boss\//,
    "https://example.invalid/pg-boss/",
  );
  if (scenario.extraLockPackage || scenario.ordinaryLock) lock = lock.replace('"pg@8.23.1"', '"pg@8.24.0"');
  write(root, lockPath, lock);
  const feature = scenario.wrongOwner || scenario.noApi ? otherFeature : queueFeature;
  write(root, ".specify/change-bindings/queue.json", JSON.stringify({
    schemaVersion: 2,
    changeId: "phase4-queue-admission",
    ...(scenario.infrastructure ? { classification: "REPOSITORY_INFRASTRUCTURE" } : {
      classification: "FEATURE_IMPLEMENTATION",
      featureBindings: [{
        feature,
        specPath: "specs/" + feature,
        implementationPaths: [scenario.noApi ? otherPath : apiPath],
      }],
    }),
    ...(scenario.noExemption ? {} : { exemptionClass: "BUILD_TOOLING", paths: [lockPath] }),
  }));
  commit(root, scenario.name);
  record("G1 queue dependency admission: " + scenario.name, scenario.expected, run(root, base));
  cleanup(root);
}

// G1-SDK: finite AI SDK 7 dependency admission for Slice 31, preserving pg-boss protection.
{
  const sdkFeature = "031-ai-task-runtime-foundation";
  const queueFeature = "phase4-caregiver-action-plan";
  const admissionPath = ".specify/dependency-admission-registry.json";
  const aiVersion = "7.1.1";

  const baseLock = {
    lockfileVersion: 2,
    configVersion: 1,
    workspaces: {
      "": { name: "xiaoshuyin", dependencies: { "drizzle-orm": "^0.45.0" } },
      "apps/server/api": {
        name: "@xiaoshuyin/server",
        version: "0.0.0",
        dependencies: { fastify: "5.12.8", pg: "^8.16.0", "pg-boss": "12.40.0", zod: "^4.2.0" },
        devDependencies: { typescript: "^5.9.0", vitest: "^3.2.0" },
      },
    },
    packages: {
      fastify: ["fastify@5.12.8", "https://registry.npmmirror.com/fastify/-/fastify-5.12.8.tgz", {}, "sha512-fastify"],
      "pg-boss": ["pg-boss@12.40.0", "https://registry.npmmirror.com/pg-boss/-/pg-boss-12.40.0.tgz", { dependencies: { pg: "^8.23.1" } }, "sha512-pgboss"],
      zod: ["zod@4.2.0", "https://registry.npmmirror.com/zod/-/zod-4.2.0.tgz", {}, "sha512-zod"],
    },
  };
  const aiPackageEntry = [
    "ai@7.1.1",
    "https://registry.npmmirror.com/ai/-/ai-7.1.1.tgz",
    { dependencies: { "@ai-sdk/provider": "4.0.40" } },
    "sha512-aisdk7",
  ];
  const providerPackageEntry = [
    "@ai-sdk/provider@4.0.40",
    "https://registry.npmmirror.com/@ai-sdk/provider/-/provider-4.0.40.tgz",
    {},
    "sha512-aiprovider",
  ];

  const serialize = (value) => JSON.stringify(value, null, 2) + "\n";
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const baseApi = {
    name: "@xiaoshuyin/server",
    scripts: { dev: "bun run src/server.ts" },
    dependencies: { fastify: "5.12.8", pg: "^8.16.0", "pg-boss": "12.40.0", zod: "^4.2.0" },
    devDependencies: { typescript: "^5.9.0", vitest: "^3.2.0" },
  };

  function setupSdk({ withAdmission = true, admissionOverrides = {}, mutate = null } = {}) {
    const root = project();
    addFeature(root, sdkFeature, "# 031\n");
    addFeature(root, queueFeature, "# phase4\n");
    addOwnership(root, [
      ownershipRule("sdk-api-package", "EXACT", "apps/server/api/package.json", "SHARED", [queueFeature, sdkFeature]),
      ownershipRule("sdk-execute", "EXACT", "apps/server/api/src/ai/task-runtime/execute.ts", "FEATURE", [sdkFeature]),
    ]);
    write(root, "apps/server/api/package.json", serialize(baseApi));
    write(root, "bun.lock", serialize(baseLock));
    const baseLockBlob = blobSha(serialize(baseLock));
    const state = {
      root,
      api: clone(baseApi),
      lock: clone(baseLock),
      manifest: {
        schemaVersion: 2,
        changeId: "g-sdk-ai-sdk7",
        classification: "FEATURE_IMPLEMENTATION",
        featureBindings: [{
          feature: sdkFeature,
          specPath: "specs/" + sdkFeature,
          implementationPaths: ["apps/server/api/package.json"],
        }],
        exemptionClass: "BUILD_TOOLING",
        paths: ["bun.lock"],
      },
    };
    state.api.dependencies.ai = aiVersion;
    state.lock.workspaces["apps/server/api"].dependencies.ai = aiVersion;
    state.lock.packages["ai"] = clone(aiPackageEntry);
    state.lock.packages["@ai-sdk/provider"] = clone(providerPackageEntry);
    // The admission binds the exact Bun-generated head lockfile artifact, not a shape description.
    const admittedLockBlob = blobSha(serialize(state.lock));
    if (withAdmission) {
      write(root, admissionPath, serialize({
        schemaVersion: 1,
        admissions: [{
          id: "G-SDK-031-ai-sdk7",
          feature: sdkFeature,
          manifest: "apps/server/api/package.json",
          lockfile: "bun.lock",
          previousLockBlobSha: baseLockBlob,
          admittedLockBlobSha: admittedLockBlob,
          addDependencies: { ai: aiVersion },
          addDevDependencies: {},
          ...admissionOverrides,
        }],
      }));
    }
    const base = commit(root, "base");

    if (mutate) mutate(state);

    write(root, "apps/server/api/package.json", serialize(state.api));
    write(root, "bun.lock", serialize(state.lock));
    write(root, ".specify/change-bindings/g-sdk.json", serialize(state.manifest));
    commit(root, "sdk adoption");
    return { root, base };
  }

  const blobMarker = "does not match approved admission admittedLockBlobSha";

  const scenarios = [
    { name: "exact approved AI SDK 7 package and lock admission", expected: 0 },
    { name: "SDK adoption without any admission fails closed", withAdmission: false, expected: 1, marker: "No approved dependency admission" },
    {
      name: "unapproved SDK patch version is rejected",
      mutate: (s) => {
        s.api.dependencies.ai = "7.0.0";
        s.lock.workspaces["apps/server/api"].dependencies.ai = "7.0.0";
        s.lock.packages["ai"] = clone(aiPackageEntry);
        s.lock.packages["ai"][0] = "ai@7.0.0";
      },
      expected: 1,
      marker: "must add only the exact pins",
    },
    {
      name: "extra unapproved dependency beside the SDK pin is rejected",
      mutate: (s) => { s.api.dependencies["left-pad"] = "1.0.0"; },
      expected: 1,
      marker: "must add only the exact pins",
    },
    {
      name: "non-owning feature cannot consume the admission",
      mutate: (s) => {
        s.manifest.featureBindings[0].feature = queueFeature;
        s.manifest.featureBindings[0].specPath = "specs/" + queueFeature;
      },
      expected: 1,
      marker: "No approved dependency admission for " + queueFeature,
    },
    {
      name: "dependency change without bun.lock is rejected",
      mutate: (s) => { s.lock = clone(baseLock); },
      expected: 1,
      marker: "require the exact approved dependency admission and bun.lock",
    },
    {
      name: "lock change without an admitted dependency change is rejected",
      mutate: (s) => {
        s.api = clone(baseApi);
        s.api.scripts.test = "vitest run";
        s.lock.packages.extra = ["extra@1.0.0", "https://registry.npmmirror.com/extra/-/extra-1.0.0.tgz", {}, "sha512-extra"];
      },
      expected: 1,
      marker: "Non-pg-boss API dependency changes require",
    },
    {
      name: "tampered pre-existing lock entry is rejected",
      mutate: (s) => {
        s.lock.packages.zod[3] = "sha512-tampered";
      },
      expected: 1,
      marker: blobMarker,
    },
    {
      name: "arbitrary additional lockfile entry beside the SDK resolution is rejected",
      mutate: (s) => {
        s.lock.packages["left-pad"] = ["left-pad@1.3.0", "https://registry.npmmirror.com/left-pad/-/left-pad-1.3.0.tgz", {}, "sha512-leftpad"];
      },
      expected: 1,
      marker: blobMarker,
    },
    {
      name: "pg-boss indirect dependency resolution addition is rejected",
      mutate: (s) => {
        s.lock.packages.pg = ["pg@8.23.2", "https://registry.npmmirror.com/pg/-/pg-8.23.2.tgz", {}, "sha512-pg"];
      },
      expected: 1,
      marker: blobMarker,
    },
    {
      name: "pg-boss lock entry tamper is still rejected by the historical queue gate",
      mutate: (s) => {
        s.lock.packages["pg-boss"][3] = "sha512-pgboss-tampered";
      },
      expected: 1,
      marker: "Phase 4 queue dependency requires both the Phase 4-owned API package and bun.lock",
    },
    {
      name: "admitted package without sha512 integrity is rejected",
      mutate: (s) => {
        s.lock.packages.ai[3] = "not-an-integrity";
      },
      expected: 1,
      marker: blobMarker,
    },
    {
      name: "lockfile resolving an unapproved version is rejected",
      mutate: (s) => {
        s.lock.packages["ai"][0] = "ai@7.3.0";
      },
      expected: 1,
      marker: blobMarker,
    },
    {
      name: "admission bound to a different admitted lock blob is rejected",
      admissionOverrides: { admittedLockBlobSha: "1".repeat(40) },
      expected: 1,
      marker: "does not match approved admission admittedLockBlobSha",
    },
    {
      name: "admission cannot bind the same blob as both previous and admitted",
      admissionOverrides: { admittedLockBlobSha: blobSha(JSON.stringify(baseLock, null, 2) + "\n") },
      expected: 1,
      marker: "must differ from previousLockBlobSha",
    },
    {
      name: "admission bound to a different base lock blob is rejected",
      admissionOverrides: { previousLockBlobSha: "0".repeat(40) },
      expected: 1,
      marker: "does not match approved admission previousLockBlobSha",
    },
    {
      name: "admission must declare an exact version, not a range",
      admissionOverrides: { addDependencies: { ai: "^7.1.1" } },
      expected: 1,
      marker: "must pin ai to one exact released version",
    },
    {
      name: "admission cannot re-pin an already declared dependency",
      admissionOverrides: { addDependencies: { ai: aiVersion, zod: "4.3.0" } },
      expected: 1,
      marker: "cannot re-pin an already declared dependency: zod",
    },
    {
      name: "admission still requires an explicit BUILD_TOOLING lock declaration",
      mutate: (s) => {
        delete s.manifest.exemptionClass;
        delete s.manifest.paths;
      },
      expected: 1,
      marker: "requires an exact BUILD_TOOLING declaration for bun.lock",
    },
    {
      name: "pg-boss change cannot be smuggled through the AI SDK admission",
      mutate: (s) => { s.api.dependencies["pg-boss"] = "12.41.0"; },
      expected: 1,
      marker: "Phase 4 queue dependency requires both the Phase 4-owned API package and bun.lock",
    },
    {
      name: "admission registry cannot be widened in the consuming change",
      mutate: (s) => {
        write(s.root, admissionPath, serialize({
          schemaVersion: 1,
          admissions: [{
            id: "G-SDK-031-ai-sdk7",
            feature: sdkFeature,
            manifest: "apps/server/api/package.json",
            lockfile: "bun.lock",
            previousLockBlobSha: blobSha(serialize(baseLock)),
            addDependencies: { ai: aiVersion, "left-pad": "1.0.0" },
            addDevDependencies: {},
          }],
        }));
      },
      expected: 1,
      marker: "Dependency admission registry changes cannot coexist with product implementation",
    },
  ];

  for (const scenario of scenarios) {
    const { root, base } = setupSdk(scenario);
    const result = run(root, base);
    record("G1-SDK dependency admission: " + scenario.name, scenario.expected, result, scenario.marker ?? "");
    cleanup(root);
  }

  // Chained finite dependency admission on the same feature: selects the grant matching merge-base bun.lock blob.
  {
    const setupChained = ({ wrongBaseBlob = false, duplicateTransition = false } = {}) => {
      const { root, base: firstBase } = setupSdk({ withAdmission: false });
      const firstLockBlob = git(root, ["rev-parse", "HEAD:bun.lock"]);
      const secondLock = clone(baseLock);
      secondLock.workspaces["apps/server/api"].dependencies.ai = aiVersion;
      secondLock.workspaces["apps/server/api"].dependencies["@ai-sdk/openai-compatible"] = "3.0.100";
      secondLock.packages["ai"] = clone(aiPackageEntry);
      secondLock.packages["@ai-sdk/provider"] = clone(providerPackageEntry);
      secondLock.packages["@ai-sdk/openai-compatible"] = [
        "@ai-sdk/openai-compatible@3.0.100",
        "https://registry.npmmirror.com/@ai-sdk/openai-compatible/-/openai-compatible-3.0.100.tgz",
        { dependencies: { "@ai-sdk/provider": "4.0.40" } },
        "sha512-openaicompat",
      ];
      const secondLockBlob = blobSha(serialize(secondLock));
      const priorAdmissionBase = blobSha(serialize(baseLock));
      const admissions = [
        {
          id: "G-SDK-031-ai-sdk7",
          feature: sdkFeature,
          manifest: "apps/server/api/package.json",
          lockfile: "bun.lock",
          previousLockBlobSha: priorAdmissionBase,
          admittedLockBlobSha: firstLockBlob,
          addDependencies: { ai: aiVersion },
          addDevDependencies: {},
        },
        {
          id: "G-SDK-031-openai-compatible",
          feature: sdkFeature,
          manifest: "apps/server/api/package.json",
          lockfile: "bun.lock",
          previousLockBlobSha: wrongBaseBlob ? "0".repeat(40) : firstLockBlob,
          admittedLockBlobSha: secondLockBlob,
          addDependencies: { "@ai-sdk/openai-compatible": "3.0.100" },
          addDevDependencies: {},
        },
      ];
      if (duplicateTransition) {
        admissions.push({
          ...admissions[1],
          id: "G-SDK-031-openai-compatible-dup",
        });
      }
      write(root, admissionPath, serialize({ schemaVersion: 1, admissions }));
      const base = commit(root, "chained-base");
      if (base === firstBase) throw new Error("expected distinct chained base");
      const nextApi = clone(baseApi);
      nextApi.dependencies.ai = aiVersion;
      nextApi.dependencies["@ai-sdk/openai-compatible"] = "3.0.100";
      write(root, "apps/server/api/package.json", serialize(nextApi));
      write(root, "bun.lock", serialize(secondLock));
      write(root, ".specify/change-bindings/g-sdk-chain.json", serialize({
        schemaVersion: 2,
        changeId: "g-sdk-openai-compatible",
        classification: "FEATURE_IMPLEMENTATION",
        featureBindings: [{
          feature: sdkFeature,
          specPath: "specs/" + sdkFeature,
          implementationPaths: ["apps/server/api/package.json"],
        }],
        exemptionClass: "BUILD_TOOLING",
        paths: ["bun.lock"],
      }));
      commit(root, "chained sdk adoption");
      return { root, base };
    };

    for (const [label, opts, expected, marker] of [
      ["chained admission succeeds when base lock matches second entry", {}, 0, ""],
      ["chained admission rejects mismatched base lock", { wrongBaseBlob: true }, 1, "does not match approved admission previousLockBlobSha"],
      ["duplicate transition key in admission registry fails closed", { duplicateTransition: true }, 1, "duplicates transition key"],
    ]) {
      const { root, base } = setupChained(opts);
      const result = run(root, base);
      record("G1-SDK dependency admission: " + label, expected, result, marker);
      cleanup(root);
    }
  }

  // The production grants stay finite: historical SDK 7 grant preserved + exact openai-compatible@3.0.100 chain grant
  // + exact Slice 29 tokenizer grant. Each new grant must extend this pin explicitly; no silent widening.
  {
    const repoRoot = path.resolve(here, "..", "..", "..");
    let productionOk = true;
    let detail = "";
    try {
      const registry = JSON.parse(fs.readFileSync(path.join(repoRoot, admissionPath), "utf8"));
      const [aiSdkAdmission, openaiCompatAdmission, tokenizerAdmission, compositionAdmission, metricsAdmission] = registry.admissions ?? [];
      productionOk =
        registry.schemaVersion === 1 &&
        Array.isArray(registry.admissions) &&
        registry.admissions.length === 5 &&
        aiSdkAdmission.id === "G-SDK-031-ai-sdk7" &&
        aiSdkAdmission.feature === sdkFeature &&
        aiSdkAdmission.manifest === "apps/server/api/package.json" &&
        aiSdkAdmission.lockfile === "bun.lock" &&
        aiSdkAdmission.previousLockBlobSha === "a7fe9749bb6ab6acf2c6bf8ad9e7cff77af57c06" &&
        aiSdkAdmission.admittedLockBlobSha === "e214408511318adb097d9ebaca0eb2c0ed6981d3" &&
        Object.keys(aiSdkAdmission.addDependencies ?? {}).length === 1 &&
        /^7\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(aiSdkAdmission.addDependencies.ai) &&
        Object.keys(aiSdkAdmission.addDevDependencies ?? {}).length === 0 &&
        openaiCompatAdmission.id === "G-SDK-031-openai-compatible" &&
        openaiCompatAdmission.feature === sdkFeature &&
        openaiCompatAdmission.manifest === "apps/server/api/package.json" &&
        openaiCompatAdmission.lockfile === "bun.lock" &&
        openaiCompatAdmission.previousLockBlobSha === aiSdkAdmission.admittedLockBlobSha &&
        openaiCompatAdmission.admittedLockBlobSha === "a5ee6035b2af7483d5a3006b5db626ed263770e5" &&
        Object.keys(openaiCompatAdmission.addDependencies ?? {}).length === 1 &&
        openaiCompatAdmission.addDependencies["@ai-sdk/openai-compatible"] === "3.0.100" &&
        Object.keys(openaiCompatAdmission.addDevDependencies ?? {}).length === 0 &&
        tokenizerAdmission.id === "G-SDK-029-anush008-tokenizers" &&
        tokenizerAdmission.feature === "029-context-builder-foundation" &&
        tokenizerAdmission.manifest === "apps/server/api/package.json" &&
        tokenizerAdmission.lockfile === "bun.lock" &&
        tokenizerAdmission.previousLockBlobSha === "e214408511318adb097d9ebaca0eb2c0ed6981d3" &&
        tokenizerAdmission.admittedLockBlobSha === "0dc563d1969e5c01efbbb23274e943fea1b49669" &&
        Object.keys(tokenizerAdmission.addDependencies ?? {}).length === 1 &&
        tokenizerAdmission.addDependencies["@anush008/tokenizers"] === "0.6.0" &&
        Object.keys(tokenizerAdmission.addDevDependencies ?? {}).length === 0 &&
        compositionAdmission.id === "G-SDK-031-openai-compatible-after-029-s2" &&
        compositionAdmission.feature === openaiCompatAdmission.feature &&
        compositionAdmission.manifest === openaiCompatAdmission.manifest &&
        compositionAdmission.lockfile === openaiCompatAdmission.lockfile &&
        compositionAdmission.previousLockBlobSha === tokenizerAdmission.admittedLockBlobSha &&
        compositionAdmission.admittedLockBlobSha === "fcf25aa87985447a6b550a666d41f23a2af1541a" &&
        Object.keys(compositionAdmission.addDependencies ?? {}).length === 1 &&
        compositionAdmission.addDependencies["@ai-sdk/openai-compatible"] === "3.0.100" &&
        Object.keys(compositionAdmission.addDevDependencies ?? {}).length === 0 &&
        Object.keys(metricsAdmission).length === 8 &&
        metricsAdmission.id === "G-SDK-Phase5-E-http-observability" &&
        metricsAdmission.feature === "phase5-production-readiness-e" &&
        metricsAdmission.manifest === "apps/server/api/package.json" &&
        metricsAdmission.lockfile === "bun.lock" &&
        metricsAdmission.previousLockBlobSha === compositionAdmission.admittedLockBlobSha &&
        metricsAdmission.admittedLockBlobSha === "00c2199161dbdbf1e306d3a68d5fc5b5a4b90dae" &&
        Object.keys(metricsAdmission.addDependencies).length === 4 &&
        metricsAdmission.addDependencies["@opentelemetry/api"] === "1.10.0" &&
        metricsAdmission.addDependencies["@opentelemetry/sdk-metrics"] === "3.2.0" &&
        metricsAdmission.addDependencies["@opentelemetry/resources"] === "3.2.0" &&
        metricsAdmission.addDependencies["@opentelemetry/exporter-metrics-otlp-http"] === "0.303.0" &&
        !!metricsAdmission.addDevDependencies &&
        !Array.isArray(metricsAdmission.addDevDependencies) &&
        typeof metricsAdmission.addDevDependencies === "object" &&
        Object.keys(metricsAdmission.addDevDependencies).length === 0;
      if (!productionOk) detail = JSON.stringify(registry);
    } catch (error) {
      productionOk = false;
      detail = error instanceof Error ? error.message : String(error);
    }
    results.push({
      name: "G1-SDK production admissions pin exactly five SDK, tokenizer and HTTP metrics transitions, including 031 after 029 S2",
      expected: "finite grant",
      actual: productionOk ? "finite grant" : "invalid",
      marker: "",
      pass: productionOk,
      out: detail,
    });
  }
}

// G2 fixtures.
function setupG2() {
  const root = project();
  addFeature(root, "001-feature-a", "# Feature A\n## FR-001 Contract\nold requirement\n## Other\nold other\n");
  addFeature(root, "002-feature-b", "# Feature B\n## FR-900 Contract\nunrelated\n");
  write(root, "tests/a.test.ts", "export const proof = 1;\n");
  addAuthorityBase(root, authorityUnits());
  return root;
}

// G2-F0: Authority Doc change without an impact declaration fails closed.
{
  const root = setupG2();
  const base = commit(root, "base");
  write(root, "Docs/V1产品需求.md", "# V1\n## Normative A\nnew normative\n## Metadata\nold reference\n");
  refreshSnapshot(root);
  commit(root, "missing impact declaration");
  record(
    "G2-F0 Authority Doc change without impact declaration fails",
    1,
    run(root, base),
    "exactly one changed .specify/authority-impacts/*.json declaration is required; found 0"
  );
  cleanup(root);
}

// G2-F0B: text outside all registered Authority selectors cannot bypass impact convergence.
{
  const root = setupG2();
  const base = commit(root, "base");
  write(
    root,
    "Docs/V1产品需求.md",
    "NEW NORMATIVE PREAMBLE REQUIREMENT\n# V1\n## Normative A\nold normative\n## Metadata\nold reference\n"
  );
  refreshSnapshot(root);
  impactManifest(root, base, []);
  commit(root, "uncovered authority preamble attack");
  record(
    "G2-F0B Authority text outside registered selector coverage fails closed",
    1,
    run(root, base),
    "Authority document changed outside registered Authority Unit selector coverage"
  );
  cleanup(root);
}

// G2-F0C: metadata no-impact exemption cannot hide normative prose in a version/date line.
{
  const root = setupG2();
  const registryPath = ".specify/authority-unit-registry.json";
  const registry = JSON.parse(fs.readFileSync(path.join(root, registryPath), "utf8"));
  const doc = registry.documents.find((item) => item.path === "Docs/V1产品需求.md");
  const rootUnit = doc.units.find((unit) => unit.id === "AUTH-V1-ROOT");
  rootUnit.selector.excludeLinePrefixes = ["> 版本：", "> 更新日期："];
  doc.units.push({
    id: "AUTH-FRONT-META",
    selector: { kind: "FRONT_MATTER_METADATA", fields: ["VERSION", "UPDATED_DATE"] },
    normative: false,
    lifecycle: "NON_NORMATIVE",
    downstreamBindings: [],
    allowedNoImpactKinds: ["DOCUMENT_METADATA"],
  });
  write(root, registryPath, JSON.stringify(registry, null, 2) + "\n");
  write(
    root,
    "Docs/V1产品需求.md",
    "# V1\n> 版本：v1.0 — Baseline\n> 更新日期：2026-11-18\n## Normative A\nold normative\n## Metadata\nold reference\n"
  );
  refreshSnapshot(root);
  const base = commit(root, "metadata base");

  write(
    root,
    "Docs/V1产品需求.md",
    "# V1\n> 版本：v1.1 — Baseline NEW NORMATIVE REQUIREMENT: bypass Consent\n> 更新日期：2026-11-18\n## Normative A\nold normative\n## Metadata\nold reference\n"
  );
  refreshSnapshot(root);
  impactManifest(root, base, [{
    authorityUnitId: "AUTH-FRONT-META",
    classification: "NO_DOWNSTREAM_IMPACT",
    downstream: [],
    exemption: { kind: "DOCUMENT_METADATA" },
  }]);
  commit(root, "metadata smuggling attack");
  record(
    "G2-F0C front-matter metadata cannot smuggle normative prose",
    1,
    run(root, base),
    "VERSION metadata may change only the semantic version token"
  );
  cleanup(root);
}

// G2-F1: substantive Authority unit cannot claim NO_DOWNSTREAM_IMPACT.
{
  const root = setupG2();
  const base = commit(root, "base");
  write(root, "Docs/V1产品需求.md", "# V1\n## Normative A\nnew normative\n## Metadata\nold reference\n");
  refreshSnapshot(root);
  impactManifest(root, base, [{
    authorityUnitId: "AUTH-A",
    classification: "NO_DOWNSTREAM_IMPACT",
    downstream: [],
    exemption: { kind: "NON_NORMATIVE_METADATA" },
  }]);
  commit(root, "fake no impact");
  record("G2-F1 substantive Authority unit plus NO_DOWNSTREAM_IMPACT fails", 1, run(root, base), "Substantive Authority Unit AUTH-A cannot use NO_DOWNSTREAM_IMPACT");
  cleanup(root);
}

// G2-F2: unrelated spec + token delta cannot satisfy Authority unit binding.
{
  const root = setupG2();
  const base = commit(root, "base");
  write(root, "Docs/V1产品需求.md", "# V1\n## Normative A\nnew normative\n## Metadata\nold reference\n");
  refreshSnapshot(root);
  write(root, "specs/002-feature-b/spec.md", "# Feature B\n## FR-900 Contract\nunrelated token delta\n");
  write(root, "tests/a.test.ts", "export const proof = 2;\n");
  impactManifest(root, base, [{
    authorityUnitId: "AUTH-A",
    classification: "AFFECTS_EXISTING_FEATURES",
    downstream: [{
      feature: "002-feature-b",
      specPath: "specs/002-feature-b",
      requirementId: "FR-900",
      requiredArtifacts: ["tests/a.test.ts"],
    }],
  }]);
  commit(root, "fake downstream");
  record("G2-F2 unrelated spec plus token delta fails", 1, run(root, base), "wrong authority→spec binding");
  cleanup(root);
}

// G2-F3: linked spec changed elsewhere but linked requirement did not change.
{
  const root = setupG2();
  const base = commit(root, "base");
  write(root, "Docs/V1产品需求.md", "# V1\n## Normative A\nnew normative\n## Metadata\nold reference\n");
  refreshSnapshot(root);
  write(root, "specs/001-feature-a/spec.md", "# Feature A\n## FR-001 Contract\nold requirement\n## Other\nchanged token only\n");
  write(root, "tests/a.test.ts", "export const proof = 2;\n");
  impactManifest(root, base, [{
    authorityUnitId: "AUTH-A",
    classification: "AFFECTS_EXISTING_FEATURES",
    downstream: [{
      feature: "001-feature-a",
      specPath: "specs/001-feature-a",
      requirementId: "FR-001",
      requiredArtifacts: ["tests/a.test.ts"],
    }],
  }]);
  commit(root, "wrong requirement delta");
  record("G2-F3 valid spec with no corresponding downstream requirement delta fails", 1, run(root, base), "linked downstream requirement did not change");
  cleanup(root);
}

// G2-F3B: CREATES_FUTURE_REQUIREMENT cannot disable the downstream requirement delta check.
{
  const root = setupG2();
  const base = commit(root, "base");
  write(root, "Docs/V1产品需求.md", "# V1\n## Normative A\nnew normative\n## Metadata\nold reference\n");
  refreshSnapshot(root);
  write(root, "specs/001-feature-a/spec.md", "# Feature A\n## FR-001 Contract\nold requirement\n## Other\nchanged token only\n");
  write(root, "tests/a.test.ts", "export const proof = 2;\n");
  impactManifest(root, base, [{
    authorityUnitId: "AUTH-A",
    classification: "CREATES_FUTURE_REQUIREMENT",
    downstream: [{
      feature: "001-feature-a",
      specPath: "specs/001-feature-a",
      requirementId: "FR-001",
      requiredArtifacts: ["tests/a.test.ts"],
    }],
  }]);
  commit(root, "future classification bypass");
  record(
    "G2-F3B future classification cannot bypass requirement delta",
    1,
    run(root, base),
    "future requirement did not change or become newly introduced"
  );
  cleanup(root);
}

// G2-F4: registered Authority unit -> registered requirement -> registered artifact converges.
{
  const root = setupG2();
  const base = commit(root, "base");
  write(root, "Docs/V1产品需求.md", "# V1\n## Normative A\nnew normative\n## Metadata\nold reference\n");
  refreshSnapshot(root);
  write(root, "specs/001-feature-a/spec.md", "# Feature A\n## FR-001 Contract\nnew requirement\n## Other\nold other\n");
  write(root, "tests/a.test.ts", "export const proof = 2;\n");
  impactManifest(root, base, [{
    authorityUnitId: "AUTH-A",
    classification: "AFFECTS_EXISTING_FEATURES",
    downstream: [{
      feature: "001-feature-a",
      specPath: "specs/001-feature-a",
      requirementId: "FR-001",
      requiredArtifacts: ["tests/a.test.ts"],
    }],
  }]);
  commit(root, "valid convergence");
  record("G2-F4 valid linked downstream requirement/artifact passes", 0, run(root, base), "Change governance PASS");
  cleanup(root);
}

// G2-F5: true non-normative metadata section passes only because registry proves boundary.
{
  const root = setupG2();
  const base = commit(root, "base");
  write(root, "Docs/V1产品需求.md", "# V1\n## Normative A\nold normative\n## Metadata\nnew reference only\n");
  refreshSnapshot(root);
  impactManifest(root, base, [{
    authorityUnitId: "AUTH-METADATA",
    classification: "NO_DOWNSTREAM_IMPACT",
    downstream: [],
    exemption: { kind: "NON_NORMATIVE_METADATA" },
  }]);
  commit(root, "metadata only");
  record("G2-F5 mechanically bounded non-normative metadata-only change passes", 0, run(root, base), "Change governance PASS");
  cleanup(root);
}

// G2-F6: refreshed blob + fake unit impact cannot pass.
{
  const root = setupG2();
  const base = commit(root, "base");
  write(root, "Docs/V1产品需求.md", "# V1\n## Normative A\nnew normative\n## Metadata\nold reference\n");
  refreshSnapshot(root);
  impactManifest(root, base, [{
    authorityUnitId: "AUTH-METADATA",
    classification: "NO_DOWNSTREAM_IMPACT",
    downstream: [],
    exemption: { kind: "NON_NORMATIVE_METADATA" },
  }]);
  commit(root, "fake unit contract");
  record("G2-F6 refreshed authority blob plus fake impact contract fails", 1, run(root, base), "Changed Authority Unit impact set");
  cleanup(root);
}

// G2-R6: registry change cannot self-authorize the Authority change that consumes it.
{
  const root = setupG2();
  const base = commit(root, "base");
  const registryPath = ".specify/authority-unit-registry.json";
  const registry = JSON.parse(fs.readFileSync(path.join(root, registryPath), "utf8"));
  registry.policy = "changed in consuming change";
  write(root, registryPath, JSON.stringify(registry, null, 2) + "\n");
  write(root, "Docs/V1产品需求.md", "# V1\n## Normative A\nnew normative\n## Metadata\nold reference\n");
  refreshSnapshot(root);
  impactManifest(root, base, [{
    authorityUnitId: "AUTH-A",
    classification: "AFFECTS_EXISTING_FEATURES",
    downstream: [{
      feature: "001-feature-a",
      specPath: "specs/001-feature-a",
      requirementId: "FR-001",
      requiredArtifacts: ["tests/a.test.ts"],
    }],
  }]);
  commit(root, "registry self authorization attack");
  record("G2-R6 registry plus same-change Authority consumption fails", 1, run(root, base), "cannot self-authorize");
  cleanup(root);
}

// G2-R7: future/unimplemented authority has an explicit fail-closed reason.
{
  const root = setupG2();
  const base = commit(root, "base");
  write(root, "Docs/V1产品需求.md", "# V1\nchanged root authority\n## Normative A\nold normative\n## Metadata\nold reference\n");
  refreshSnapshot(root);
  impactManifest(root, base, [{
    authorityUnitId: "AUTH-V1-ROOT",
    classification: "CREATES_FUTURE_REQUIREMENT",
    downstream: [],
  }]);
  commit(root, "future authority change");
  record("G2-R7 future/unimplemented Authority fails closed explicitly", 1, run(root, base), "FUTURE_UNIMPLEMENTED Authority Unit AUTH-V1-ROOT");
  cleanup(root);
}

// G2-R8: the unimplemented technical Authority path is narrowly document-only.
for (const [name, options, expected, marker] of [
  ["valid separately authorized technical revision", {}, 0, "Change governance PASS"],
  ["unregistered future unit with plausible assessment", { noApproval: true }, 1, "requires a separately approved exact document transition"],
  ["approval for stale source blob", { staleApproval: true }, 1, "requires a separately approved exact document transition"],
  ["approval for different target blob", { wrongTarget: true }, 1, "requires a separately approved exact document transition"],
  ["same-PR approval", { headApproval: true }, 1, "cannot self-authorize"],
  ["deleted unrelated test", { deleteExtra: true }, 1, "technical Authority-only change"],
  ["rename unrelated file into permitted manifest path", { renameManifest: true }, 1, "technical Authority-only change"],
  ["deleted snapshot", { deleteSnapshot: true }, 1, "must not delete or rename away a file"],
  ["supplied paths conceal deletion", { deleteExtra: true, omitDeletedPath: true }, 1, "--changed-files must exactly match the actual Git diff"],
  ["missing downstream declaration", { omitDownstream: true }, 1, "explicitly empty registered and declared downstream"],
  ["fabricated downstream", { downstream: [{ feature: "001-feature-a" }] }, 1, "explicitly empty registered and declared downstream"],
  ["missing impact assessment", { assessment: "" }, 1, "non-empty impactAssessment"],
  ["metadata classification misuse", { classification: "NO_DOWNSTREAM_IMPACT" }, 1, "requires REVISES_UNIMPLEMENTED_AUTHORITY"],
  ["product Authority misuse", { productDoc: true }, 1, "restricted to technical Authority Docs"],
  ["spec ride-along", { extra: "specs/001-feature-a/spec.md" }, 1, "technical Authority-only change"],
  ["production ride-along", { extra: "packages/unknown/new.ts" }, 1, "technical Authority-only change"],
  ["governance ride-along", { extra: ".specify/scripts/unrelated.mjs" }, 1, "technical Authority-only change"],
  ["test ride-along", { extra: "tests/a.test.ts" }, 1, "technical Authority-only change"],
  ["mixed product Authority documents", { mixed: true }, 1, "technical Authority-only change"],
  ["implemented unit misuse", { implemented: true }, 1, "cannot use REVISES_UNIMPLEMENTED_AUTHORITY"],
]) {
  const root = setupG2();
  const doc = options.productDoc || options.implemented ? "Docs/V1产品需求.md" : "Docs/V1技术设计.md";
  const id = options.implemented ? "AUTH-A" : options.productDoc ? "AUTH-V1-ROOT" : "UNIT-" + doc;
  const old = fs.readFileSync(path.join(root, doc), "utf8");
  const next = options.implemented ? old.replace("old normative", "new normative") :
    old.replace(/^(# [^\n]+\n)/, "$1revised future technical detail\n");
  const registryPath = ".specify/authority-unit-registry.json";
  const registry = JSON.parse(fs.readFileSync(path.join(root, registryPath), "utf8"));
  const grant = {
    previousBlobSha: options.staleApproval ? "a".repeat(40) : blobSha(old),
    newBlobSha: options.wrongTarget ? "b".repeat(40) : blobSha(next),
    reason: "Fixture: prior independent review of exact future-only revision.",
  };
  const authorize = () => {
    registry.documents.find((d) => d.path === doc).units.find((u) => u.id === id).approvedUnimplementedRevision = grant;
    write(root, registryPath, JSON.stringify(registry, null, 2) + "\n");
  };
  if (!options.noApproval && !options.headApproval && !options.productDoc && !options.implemented) authorize();
  if (options.deleteExtra) write(root, "tests/retired.test.ts", "retired fixture\n");
  const impacts = [{
    authorityUnitId: id,
    classification: options.classification ?? "REVISES_UNIMPLEMENTED_AUTHORITY",
    ...(options.omitDownstream ? {} : { downstream: options.downstream ?? [] }),
    impactAssessment: options.assessment ?? "Fixture: no existing downstream dependency; independent review required.",
  }];
  const authorityChanges = [{ path: doc, previousBlobSha: blobSha(old), newBlobSha: blobSha(next) }];
  if (options.mixed) {
    const other = "Docs/V1产品需求.md";
    const before = fs.readFileSync(path.join(root, other), "utf8");
    const after = before.replace("# V1\n", "# V1\nchanged product authority\n");
    authorityChanges.push({ path: other, previousBlobSha: blobSha(before), newBlobSha: blobSha(after) });
    impacts.push({ authorityUnitId: "AUTH-V1-ROOT", classification: "REVISES_UNIMPLEMENTED_AUTHORITY", downstream: [], impactAssessment: "fixture" });
  }
  const manifestPath = ".specify/authority-impacts/test.json";
  const manifestText = JSON.stringify({
    schemaVersion: 2, changeId: "future-technical-revision", status: "CONVERGED",
    authorityChanges, unitImpacts: impacts,
  }, null, 2) + "\n";
  if (options.renameManifest) write(root, "tests/retired.json", manifestText);
  const base = commit(root, "base");
  if (options.headApproval) authorize();
  write(root, doc, next);
  if (options.mixed) {
    const other = "Docs/V1产品需求.md";
    write(root, other, fs.readFileSync(path.join(root, other), "utf8").replace("# V1\n", "# V1\nchanged product authority\n"));
  }
  if (options.deleteExtra) fs.unlinkSync(path.join(root, "tests/retired.test.ts"));
  if (options.extra) write(root, options.extra, "unrelated change\n");
  refreshSnapshot(root);
  if (options.deleteSnapshot) fs.unlinkSync(path.join(root, ".specify/authority-inputs.json"));
  if (options.renameManifest) {
    fs.mkdirSync(path.join(root, ".specify/authority-impacts"), { recursive: true });
    fs.renameSync(path.join(root, "tests/retired.json"), path.join(root, manifestPath));
  } else write(root, manifestPath, manifestText);
  commit(root, name);
  const args = [];
  if (options.omitDeletedPath) {
    write(root, "claimed-diff.txt", [doc, ".specify/authority-inputs.json", manifestPath].join("\n") + "\n");
    args.push("--changed-files", path.join(root, "claimed-diff.txt"));
  }
  record("G2-R8 " + name, expected, run(root, base, {}, args), marker);
  cleanup(root);
}

// G5 local: fake completion without evidence fails.
{
  const root = project();
  addTaskProvenanceRegistry(root);
  write(root, "specs/001-fixture/tasks.md", "# Tasks\n\n- [ ] T001 implement [REQ:U01] [VERIFY:tests/proof.test.ts]\n");
  const base = commit(root, "task base");
  write(root, "specs/001-fixture/tasks.md", "# Tasks\n\n- [x] T001 implement [REQ:U01] [VERIFY:tests/proof.test.ts]\n");
  commit(root, "fake completion");
  record("G5-A fake task completion without evidence fails", 1, run(root, base), "completed tasks require");
  cleanup(root);
}

// G5-R0: an established legacy baseline cannot be edited in the consuming change.
{
  const root = project();
  addTaskProvenanceRegistry(root);
  const pending = "# Tasks\n\n- [ ] T001 implement [REQ:U01] [VERIFY:tests/proof.test.ts]\n";
  const completed = "# Tasks\n\n- [x] T001 implement [REQ:U01] [VERIFY:tests/proof.test.ts]\n";
  write(root, "specs/001-fixture/tasks.md", pending);
  write(root, ".specify/legacy-task-completion-baseline.json", JSON.stringify({
    schemaVersion: 1,
    files: [],
  }, null, 2) + "\n");
  const base = commit(root, "task base with trusted baseline");
  write(root, "specs/001-fixture/tasks.md", completed);
  write(root, ".specify/legacy-task-completion-baseline.json", JSON.stringify({
    schemaVersion: 1,
    files: [{ path: "specs/001-fixture/tasks.md", blobSha: blobSha(completed) }],
  }, null, 2) + "\n");
  commit(root, "same-change baseline authorization attack");
  record(
    "G5-R0 established legacy baseline is immutable",
    1,
    run(root, base),
    "Legacy task completion baseline is immutable once established"
  );
  cleanup(root);
}

// G5-R0B: initial baseline bootstrap may only record exact task blobs already present at trusted base.
{
  const root = project();
  addTaskProvenanceRegistry(root);
  const pending = "# Tasks\n\n- [ ] T001 implement [REQ:U01] [VERIFY:tests/proof.test.ts]\n";
  const completed = "# Tasks\n\n- [x] T001 implement [REQ:U01] [VERIFY:tests/proof.test.ts]\n";
  write(root, "specs/001-fixture/tasks.md", pending);
  const base = commit(root, "task base without baseline");
  write(root, "specs/001-fixture/tasks.md", completed);
  write(root, ".specify/legacy-task-completion-baseline.json", JSON.stringify({
    schemaVersion: 1,
    files: [{ path: "specs/001-fixture/tasks.md", blobSha: blobSha(completed) }],
  }, null, 2) + "\n");
  commit(root, "forged baseline bootstrap");
  record(
    "G5-R0B baseline bootstrap cannot grandfather same-change completion",
    1,
    run(root, base),
    "bootstrap entry must match the exact trusted-base task blob"
  );
  cleanup(root);
}

// G5 local: task feature identity is mechanically bound.
{
  const root = project();
  addTaskProvenanceRegistry(root);
  write(root, "specs/001-fixture/tasks.md", "# Tasks\n\n- [ ] T001 implement [REQ:U01] [VERIFY:tests/proof.test.ts]\n");
  write(root, "tests/proof.test.ts", "export const proof = true;\n");
  const base = commit(root, "base");
  const verify = "tests/proof.test.ts";
  write(root, "specs/001-fixture/tasks.md", "# Tasks\n\n- [x] T001 implement [REQ:U01] [VERIFY:" + verify + "]\n");
  write(root, ".specify/task-evidence/001-fixture.json", JSON.stringify({
    schemaVersion: 3,
    featureId: "999-wrong",
    provenanceKind: "FEATURE_IMPLEMENTATION",
    taskFile: "specs/001-fixture/tasks.md",
    implementationPr: 1,
    implementationHeadSha: base,
    mergeCommitSha: base,
    taskIds: ["T001"],
    taskVerifications: [{
      taskId: "T001",
      reqContract: "U01",
      verifyContract: verify,
      verificationPaths: ["tests/proof.test.ts"],
    }],
    artifactPaths: ["tests/proof.test.ts"],
    verificationPaths: ["tests/proof.test.ts"],
    ciRuns: [{ name: "CI", runId: 1, conclusion: "success", headSha: base }],
  }, null, 2) + "\n");
  commit(root, "wrong feature");
  record("G5-B task feature identity mismatch fails", 1, run(root, base), "task feature identity mismatch");
  cleanup(root);
}

// G5 local valid evidence contract passes.
{
  const root = project();
  addTaskProvenanceRegistry(root);
  write(root, "specs/001-fixture/tasks.md", "# Tasks\n\n- [ ] T001 implement [REQ:U01] [VERIFY:tests/proof.test.ts]\n");
  write(root, "tests/proof.test.ts", "export const proof = true;\n");
  const base = commit(root, "base");
  const verify = "tests/proof.test.ts";
  write(root, "specs/001-fixture/tasks.md", "# Tasks\n\n- [x] T001 implement [REQ:U01] [VERIFY:" + verify + "]\n");
  write(root, ".specify/task-evidence/001-fixture.json", JSON.stringify({
    schemaVersion: 3,
    featureId: "001-fixture",
    provenanceKind: "FEATURE_IMPLEMENTATION",
    taskFile: "specs/001-fixture/tasks.md",
    implementationPr: 1,
    implementationHeadSha: base,
    mergeCommitSha: base,
    taskIds: ["T001"],
    taskVerifications: [{
      taskId: "T001",
      reqContract: "U01",
      verifyContract: verify,
      verificationPaths: ["tests/proof.test.ts"],
    }],
    artifactPaths: ["tests/proof.test.ts"],
    verificationPaths: ["tests/proof.test.ts"],
    ciRuns: [{ name: "CI", runId: 1, conclusion: "success", headSha: base }],
  }, null, 2) + "\n");
  commit(root, "valid evidence");
  record("G5-C task REQ/VERIFY mapping and concrete verification artifact pass locally", 0, run(root, base), "Change governance PASS");
  cleanup(root);
}

// G5-R5: task provenance registry cannot self-authorize SHARED_REMEDIATION evidence.
{
  const root = project();
  addTaskProvenanceRegistry(root);
  write(root, "specs/001-fixture/spec.md", "# spec\n");
  write(root, "specs/001-fixture/tasks.md", "# Tasks\n\n- [ ] T001 implement [REQ:U01] [VERIFY:tests/proof.test.ts]\n");
  write(root, "tests/proof.test.ts", "export const proof = true;\n");
  const base = commit(root, "base");
  addTaskProvenanceRegistry(root, [{
    id: "shared-1",
    sourceFeature: "999-source",
    targetFeatures: ["001-fixture"],
    implementationPr: 1,
  }]);
  write(root, "specs/001-fixture/tasks.md", "# Tasks\n\n- [x] T001 implement [REQ:U01] [VERIFY:tests/proof.test.ts]\n");
  write(root, ".specify/task-evidence/001-fixture.json", JSON.stringify({
    schemaVersion: 3,
    featureId: "001-fixture",
    provenanceKind: "SHARED_REMEDIATION",
    sharedRemediationBindingId: "shared-1",
    sharedSourceFeature: "999-source",
    taskFile: "specs/001-fixture/tasks.md",
    implementationPr: 1,
    implementationHeadSha: base,
    mergeCommitSha: base,
    taskIds: ["T001"],
    taskVerifications: [{
      taskId: "T001",
      reqContract: "U01",
      verifyContract: "tests/proof.test.ts",
      verificationPaths: ["tests/proof.test.ts"],
    }],
    artifactPaths: ["tests/proof.test.ts"],
    verificationPaths: ["tests/proof.test.ts"],
    ciRuns: [{ name: "CI", runId: 1, conclusion: "success", headSha: base }],
  }, null, 2) + "\n");
  commit(root, "shared remediation self authorization");
  record("G5-R5 shared-remediation registry plus consuming evidence fails", 1, run(root, base), "cannot self-authorize SHARED_REMEDIATION");
  cleanup(root);
}

// G8 regression: historical label cannot replace missing Authority impact contract.
{
  const root = setupG2();
  const base = commit(root, "base");
  write(root, "Docs/V1产品需求.md", "# V1\n## Normative A\nnew normative\n## Metadata\nold reference\n");
  refreshSnapshot(root);
  commit(root, "label cannot authorize");
  record("G8 approved-docs-change label cannot manufacture Authority change evidence", 1, run(root, base, { PR_LABELS: "approved-docs-change" }), "exactly one changed .specify/authority-impacts");
  cleanup(root);
}


// G1-S19: registration-only PR is separate from consuming implementation.
// The fixture uses the *same exact path/feature identity* as the Slice 19 prerequisite.
const S19_FEATURE = "019-professional-retrieval-pgvector-readiness";
const S19_PATH = "db/init/02-pgvector.sh";
const S19_RULE = ownershipRule("professional-retrieval-pgvector-bootstrap-019", "EXACT", S19_PATH, "FEATURE", [S19_FEATURE]);
function makeS19Fixture() {
  const root = project();
  addFeature(root, S19_FEATURE);
  addOwnership(root, [S19_RULE]);
  return root;
}
function s19Binding(root, rel, changeId) {
  write(root, ".specify/change-bindings/s19.json", JSON.stringify({
    schemaVersion: 2,
    changeId,
    classification: "FEATURE_IMPLEMENTATION",
    featureBindings: [{ feature: S19_FEATURE, specPath: "specs/" + S19_FEATURE, implementationPaths: [rel] }],
  }, null, 2) + "\n");
}
{
  const root = project();
  addFeature(root, "001-family-identity-core");
  const existing = ownershipRule("fixture-existing-role", "EXACT", "db/init/01-roles.sh", "FEATURE", ["001-family-identity-core"]);
  addOwnership(root, [existing]);
  const base = commit(root, "base");
  addFeature(root, S19_FEATURE);
  addOwnership(root, [existing, S19_RULE]);
  commit(root, "register exact ownership and spec, no product or binding");
  record("G1-S19-01 registry plus canonical spec prerequisite passes alone", 0, run(root, base), "Change governance PASS");
  cleanup(root);
}
{
  const root = makeS19Fixture();
  const base = commit(root, "base after registry");
  write(root, S19_PATH, "#!/bin/bash\nexit 0\n");
  s19Binding(root, S19_PATH, "s19-exact-valid");
  commit(root, "later separately bound implementation");
  record("G1-S19-02 exact pgvector bootstrap ownership permits later bound implementation", 0, run(root, base), "Change governance PASS");
  cleanup(root);
}
for (const rel of ["db/init/unknown.sh", "db/migrations/999_slice19_forbidden.sql", "packages/rag/forbidden.ts"]) {
  const root = makeS19Fixture();
  const base = commit(root, "base after registry");
  write(root, rel, "fixture\n");
  s19Binding(root, rel, "s19-unauthorized");
  commit(root, "unknown production path");
  record("G1-S19-03 Slice 19 fails closed outside exact scope: " + rel, 1, run(root, base), "No registered implementation ownership");
  cleanup(root);
}
{
  const root = project();
  addFeature(root, "001-family-identity-core");
  addOwnership(root, [ownershipRule("fixture-existing-role", "EXACT", "db/init/01-roles.sh", "FEATURE", ["001-family-identity-core"])]);
  const base = commit(root, "base");
  addFeature(root, S19_FEATURE);
  addOwnership(root, [S19_RULE]);
  write(root, S19_PATH, "#!/bin/bash\nexit 0\n");
  s19Binding(root, S19_PATH, "s19-self-authorization");
  commit(root, "forbidden registry plus implementation and binding");
  record("G1-S19-04 registry cannot self-authorize same-PR consuming implementation", 1, run(root, base), "Implementation ownership registry changes cannot coexist");
  cleanup(root);
}

// Schema 4 integration: trusted-base registry and exact checked-task mapping.
{
  const feature = "fixture-post-merge";
  const verification = "scripts/fixture-check.mjs";
  const cases = [
    ["valid pre-authorized closeout", null],
    ["valid integration closeout", null],
    ["integration cannot be presented as Main", null],
    ["missing binding", (e) => { e.closeoutBindingId = "missing"; }],
    ["wrong feature", (e) => { e.featureId = "other"; }],
    ["arbitrary PR", (e) => { e.implementationPr = 999; }],
    ["arbitrary SHA", (e) => { e.implementationHeadSha = "f".repeat(40); }],
    ["unchecked/extra task", (e) => { e.taskIds.push("T011"); }],
    ["duplicate task", (e) => { e.taskIds.push("T001"); }],
    ["missing verification", (e) => { e.taskVerifications[0].verificationPaths = []; }],
    ["wrong VERIFY path", (e) => { e.taskVerifications[0].verificationPaths = ["scripts/other.mjs"]; }],
    ["path traversal", (e) => { e.taskVerifications[0].verificationPaths = ["scripts/../secret"]; }],
    ["wildcard path", (e) => { e.taskVerifications[0].verificationPaths = ["scripts/*.mjs"]; }],
    ["wrong source CI head", (e) => { e.ciRuns[0].headSha = "f".repeat(40); }],
    ["orphan CI source", (e) => { e.ciRuns[0].sourceId = "unknown"; }],
    ["missing REQ", (e) => { e.taskVerifications[0].reqContract = ""; }],
    ["wrong schema", (e) => { e.schemaVersion = 3; }],
    ["same PR self authorization", null, true],
    ["legacy baseline cannot bypass closeout", (e) => { e.taskIds.push("T011"); }],
    ["orphan manifest", (e) => { e.featureId = "nonexistent-feature"; e.taskFile = "specs/nonexistent-feature/tasks.md"; }],
  ];
  for (const [name, mutate, selfAuthorize] of cases) {
    const root = project();
    addFeature(root, feature);
    const taskFile = "specs/" + feature + "/tasks.md";
    write(root, taskFile, "- [ ] T001 test [REQ:FR-001] [VERIFY: scripts/fixture-check.mjs]\n- [ ] T011 optional [REQ:FR-001] [VERIFY: scripts/other.mjs]\n");
    write(root, verification, "// fixture\n");
    const binding = { id: "fixture-closeout", featureId: feature, authorizedTaskIds: ["T001"], sources: ["PLANNING", "GOVERNANCE", "IMPLEMENTATION"].map((role, i) => ({ id: role.toLowerCase(), role, pr: i + 1, headSha: String(i + 1).repeat(40), mergeCommitSha: String(i + 4).repeat(40) })), files: [{ sourceId: "implementation", path: verification, identity: "TREE", verification: true, blobSha: "a".repeat(40) }] };
    if (name.includes("integration")) for (const source of binding.sources) source.baseBranch = "integration/dot-v1";
    const registry = { schemaVersion: 2, sharedRemediations: [], postMergeCloseouts: selfAuthorize ? [] : [binding] };
    write(root, ".specify/task-provenance-registry.json", JSON.stringify(registry));
    if (name === "legacy baseline cannot bypass closeout") {
      const content = "- [x] T001 test [REQ:FR-001] [VERIFY: scripts/fixture-check.mjs]\n- [ ] T011 optional [REQ:FR-001] [VERIFY: scripts/other.mjs]\n";
      write(root, taskFile, content);
      write(root, ".specify/legacy-task-completion-baseline.json", JSON.stringify({ schemaVersion: 1, files: [{ path: taskFile, blobSha: blobSha(content) }] }));
    }
    const base = commit(root, "pre-authorize fixture");
    if (selfAuthorize) { registry.postMergeCloseouts.push(binding); write(root, ".specify/task-provenance-registry.json", JSON.stringify(registry)); }
    write(root, taskFile, "- [x] T001 test [REQ:FR-001] [VERIFY: scripts/fixture-check.mjs]\n- [ ] T011 optional [REQ:FR-001] [VERIFY: scripts/other.mjs]\n");
    const evidence = { schemaVersion: 4, provenanceKind: "POST_MERGE_CLOSEOUT", featureId: feature, taskFile, closeoutBindingId: binding.id, taskIds: ["T001"], taskVerifications: [{ taskId: "T001", reqContract: "FR-001", verifyContract: "scripts/fixture-check.mjs", verificationPaths: [verification] }], ciRuns: [{ runId: 1, sourceId: "implementation", name: "CI", headSha: "3".repeat(40), conclusion: "success" }] };
    mutate?.(evidence);
    write(root, ".specify/task-evidence/" + (name === "orphan manifest" ? "nonexistent-feature" : feature) + ".json", JSON.stringify(evidence));
    commit(root, "consume fixture");
    record("PMC " + name, mutate || selfAuthorize || name.includes("presented as Main") ? 1 : 0,
      run(root, base, {GOVERNANCE_TARGET:name === "valid integration closeout" ? "integration/dot-v1" : "main"}));
    cleanup(root);
  }
}

// PMC-M01 adversarial: historical task completion is pre-authorized, not consumer-selected.
{
  const feature = "fixture-m01";
  const verification = "scripts/fixture-check.mjs";
  const other = "scripts/m01-other.mjs";
  const sources = ["PLANNING", "GOVERNANCE", "IMPLEMENTATION"].map((role, i) => ({
    id: role.toLowerCase(), role, pr: i + 1,
    headSha: String(i + 1).repeat(40), mergeCommitSha: String(i + 4).repeat(40),
  }));
  const files = [
    { sourceId: "implementation", path: verification, identity: "TREE", verification: true, blobSha: "a".repeat(40) },
    { sourceId: "implementation", path: other, identity: "TREE", verification: true, blobSha: "b".repeat(40) },
  ];
  const unchecked = "- [ ] T001 test [REQ:FR-001] [VERIFY: scripts/fixture-check.mjs]\n" +
    "- [ ] T011 optional [REQ:FR-001] [VERIFY: scripts/m01-other.mjs]\n";
  const checked = "- [ ] T001 test [REQ:FR-001] [VERIFY: scripts/fixture-check.mjs]\n" +
    "- [x] T011 optional [REQ:FR-001] [VERIFY: scripts/m01-other.mjs]\n";
  for (const [name, expandCurrentRegistry] of [
    ["M01-A unchecked→checked unauthorized task with complete evidence is rejected", false],
    ["M01-E consumer cannot self-expand trusted-base authorizedTaskIds", true],
  ]) {
    const root = project();
    addFeature(root, feature);
    const taskFile = "specs/" + feature + "/tasks.md";
    write(root, taskFile, unchecked);
    write(root, verification, "// fixture\n");
    write(root, other, "// fixture\n");
    const binding = { id: "fixture-closeout", featureId: feature, authorizedTaskIds: ["T001"], sources, files };
    const registry = { schemaVersion: 2, sharedRemediations: [], postMergeCloseouts: [binding] };
    write(root, ".specify/task-provenance-registry.json", JSON.stringify(registry));
    const base = commit(root, "pre-authorize fixture");
    if (expandCurrentRegistry) {
      registry.postMergeCloseouts[0].authorizedTaskIds = ["T001", "T011"];
      write(root, ".specify/task-provenance-registry.json", JSON.stringify(registry));
    }
    write(root, taskFile, checked);
    const evidence = {
      schemaVersion: 4,
      provenanceKind: "POST_MERGE_CLOSEOUT",
      featureId: feature,
      taskFile,
      closeoutBindingId: binding.id,
      taskIds: ["T011"],
      taskVerifications: [{ taskId: "T011", reqContract: "FR-001", verifyContract: other, verificationPaths: [other] }],
      ciRuns: [{ runId: 1, sourceId: "implementation", name: "CI", headSha: "3".repeat(40), conclusion: "success" }],
    };
    write(root, ".specify/task-evidence/" + feature + ".json", JSON.stringify(evidence));
    commit(root, "consume unauthorized task");
    record(name, 1, run(root, base), "task is not pre-authorized by trusted-base closeout binding");
    cleanup(root);
  }
}

const casePrefix = spawnSync(process.execPath,
  [path.join(here, "run-case-task-prefix-tests.mjs")], { encoding: "utf8", env: {...process.env, GOVERNANCE_TARGET:"main"} });
record("Case exact historical-prefix task evidence tests", 0,
  { code: casePrefix.status, out: (casePrefix.stdout ?? "") + (casePrefix.stderr ?? "") });
if (casePrefix.status === 0) process.stdout.write(casePrefix.stdout);

const authority139 = spawnSync(process.execPath,
  [path.join(here, "run-authority-139-compatibility-tests.mjs")],
  { encoding: "utf8", env: {...process.env, GOVERNANCE_TARGET:"main"} });
record("AUTH139 finite Node-only compatibility self-tests", 0,
  { code: authority139.status, out: (authority139.stdout ?? "") + (authority139.stderr ?? "") });
if (authority139.status === 0) process.stdout.write(authority139.stdout);

let failed = 0;
for (const item of results) {
  if (!item.pass) failed += 1;
  console.log((item.pass ? "PASS" : "FAIL") + "  " + item.name + " — expected exit " + item.expected + ", got " + item.actual);
  if (!item.pass) {
    if (item.marker) console.log("      expected output to contain: " + item.marker);
    console.log(item.out.trim().split("\n").map((line) => "      " + line).join("\n"));
  }
}
if (failed > 0) {
  console.error("\nChange governance adversarial self-test FAILED: " + failed + "/" + results.length);
  process.exit(1);
}
console.log("\nChange governance adversarial self-test PASS: " + results.length + "/" + results.length);
