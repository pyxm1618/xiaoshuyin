import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  assessGoldDependencyImpact,
  assessGoldRevalidationEvent,
  hashGoldPayload,
  parseGoldHistoryEvent,
  describeGoldScopedReferences,
  type GoldImpactObservation,
} from "../../packages/contracts/src/professional-retrieval-gold";
import { inspectGoldReleaseHistory, revalidateGoldRelease } from "../../scripts/validate-professional-retrieval-gold.mjs";
import { fixture, version } from "./professional-retrieval-gold-fixtures";

const originalHash = hashGoldPayload("isolated technical fixture");
const original: GoldImpactObservation = {
  identity: {
    dataset_name: "synthetic", dataset_version: "1",
    release_commit_oid: "a".repeat(40), manifest_hash: originalHash,
  },
  observation_id: "first", observed_at: "2026-01-01T00:00:00Z",
  environment: "isolated", purpose: "test", case_ids: ["case-a", "case-b"],
  dependencies: [{ id: "first", cases: ["case-a"] }, { id: "unrelated", cases: [] }].map(({ id, cases }) => ({
    dependency: {
      owner: "KNOWLEDGE", type: "snapshot", id, version: "1",
      hash: originalHash, scopeHash: originalHash, status: "VALID", effective_until: null,
    },
    case_ids: cases, release_level: false,
  })),
};

function observe(index: number, change: Partial<GoldImpactObservation["dependencies"][number]["dependency"]>) {
  return {
    ...original, observation_id: "second", observed_at: "2026-01-02T00:00:00Z",
    dependencies: original.dependencies.map((entry, i) =>
      i === index ? { ...entry, dependency: { ...entry.dependency, ...change } } : entry),
  };
}

test("a changed relevant dependency selects only referencing cases", () => {
  expect(assessGoldDependencyImpact(original, observe(0, { version: "2", hash: hashGoldPayload("changed") })))
    .toMatchObject({
      status: "NEEDS_REVIEW", error: "REVALIDATION_REQUIRED", affectedCaseIds: ["case-a"],
      unchangedCaseIds: ["case-b"], releaseLevelImpact: false, formalEligibility: false,
    });
  expect(assessGoldDependencyImpact(original, observe(1, { hash: hashGoldPayload("changed") })))
    .toMatchObject({ status: "UNCHANGED", affectedCaseIds: [], formalEligibility: false });
});

// S18-R03/R04, T1828/T1829: elapsed time is evidence, not a stored-field mutation.
function expiryFixture() {
  const before: GoldImpactObservation = {
    ...original,
    dependencies: original.dependencies.map((entry, index) => index === 0 ? {
      ...entry, dependency: { ...entry.dependency, effective_until: "2026-01-02T00:00:00Z" },
    } : entry),
  };
  const observed = { ...before, observation_id: "second", observed_at: "2026-01-02T00:00:00Z" };
  const impact = assessGoldDependencyImpact(before, observed);
  if (impact.status !== "INVALID") throw new Error("Expected elapsed-time invalidation");
  const event = {
    ...before.identity, schema_version: "1", event_id: "elapsed-time-expiry", previous_event_hash: null,
    recorded_at: observed.observed_at, changed_dependencies: impact.changes,
    affected_case_ids: impact.affectedCaseIds, release_level_impact: impact.releaseLevelImpact,
    before_dependency_set_hash: impact.beforeDependencySetHash,
    observed_dependency_set_hash: impact.observedDependencySetHash,
    observation_window: { before_observed_at: before.observed_at, observed_at: observed.observed_at },
    decision: "PERMANENT_INVALID", review_evidence_ref: "isolated-review-evidence",
    approval_binding_ref: "isolated-binding", approval_proof_ref: "isolated-proof", approval_proof_hash: originalHash,
  };
  return { before, observed, impact, event };
}

function signed(payload: object) {
  return { ...payload, event_hash: hashGoldPayload(payload) };
}

test("unchanged dependency bytes and set hash can record a proven validity-to-expiry crossing", () => {
  const { before, observed, impact, event } = expiryFixture();
  expect(before.dependencies).toEqual(observed.dependencies);
  expect(impact.beforeDependencySetHash).toBe(impact.observedDependencySetHash);
  expect(impact).toMatchObject({ status: "INVALID", affectedCaseIds: ["case-a"], unchangedCaseIds: ["case-b"] });
  expect(parseGoldHistoryEvent("revalidations", signed(event))).toEqual(signed(event));
  expect(assessGoldRevalidationEvent(before, observed, signed(event))).toMatchObject({
    status: "MECHANICAL_ONLY", validity: "INVALID", review: "NEEDS_REVIEW", formalEligibility: false,
  });
});

test("expiry uses exclusive instant boundaries, including equivalent timezone offsets", () => {
  const { before } = expiryFixture();
  for (const [observed_at, status] of [
    ["2026-01-01T23:59:59.999Z", "UNCHANGED"],
    ["2026-01-02T00:00:00Z", "INVALID"],
    ["2026-01-02T08:00:00+08:00", "INVALID"],
    ["2026-01-02T00:00:00.001Z", "INVALID"],
  ] as const) {
    expect(assessGoldDependencyImpact(before, { ...before, observation_id: "second", observed_at }))
      .toMatchObject({ status, formalEligibility: false });
  }
  const { observed, event } = expiryFixture();
  expect(assessGoldRevalidationEvent(before, observed, signed({
    ...event, observation_window: { before_observed_at: "2026-01-01T08:00:00+08:00",
      observed_at: "2026-01-02T08:00:00+08:00" },
  }))).toMatchObject({ status: "MECHANICAL_ONLY", validity: "INVALID", formalEligibility: false });
});

test("mixed elapsed expiry and field changes require the same complete evidence and exact scope", () => {
  const { before, observed, event } = expiryFixture();
  const changedBefore: GoldImpactObservation = {
    ...before, dependencies: before.dependencies.map((entry, index) => index === 1 ? {
      ...entry, case_ids: ["case-b"],
    } : entry),
  };
  const changedObserved: GoldImpactObservation = {
    ...observed, dependencies: changedBefore.dependencies.map((entry, index) => index === 1 ? {
      ...entry, dependency: { ...entry.dependency, hash: hashGoldPayload("field-change") },
    } : entry),
  };
  const impact = assessGoldDependencyImpact(changedBefore, changedObserved);
  if (impact.status !== "INVALID") throw new Error("Expected mixed invalidation");
  const mixed = { ...event, changed_dependencies: impact.changes, affected_case_ids: impact.affectedCaseIds,
    before_dependency_set_hash: impact.beforeDependencySetHash, observed_dependency_set_hash: impact.observedDependencySetHash };
  expect(impact.beforeDependencySetHash).not.toBe(impact.observedDependencySetHash);
  expect(assessGoldRevalidationEvent(changedBefore, changedObserved, signed(mixed)))
    .toMatchObject({ status: "MECHANICAL_ONLY", validity: "INVALID" });
  expect(parseGoldHistoryEvent("revalidations", signed({ ...mixed,
    observed_dependency_set_hash: mixed.before_dependency_set_hash }))).toBeUndefined();
  expect(assessGoldRevalidationEvent(changedBefore, changedObserved, signed({ ...mixed,
    changed_dependencies: mixed.changed_dependencies.slice(0, 1) })))
    .toEqual({ status: "STRUCTURE_INVALID", error: "EVENT_CONFLICT" });
});

test("expiry evidence cannot admit no-op, invalid prior state, false time, hash, dependency or scope", () => {
  const { before, observed, event } = expiryFixture();
  const mutations = [
    { observation_window: undefined },
    { observation_window: { before_observed_at: event.observation_window.observed_at, observed_at: observed.observed_at } },
    { observation_window: { before_observed_at: before.observed_at, observed_at: "2026-01-01T23:59:59Z" } },
    { observation_window: { before_observed_at: "2025-12-31T00:00:00Z", observed_at: observed.observed_at } },
    { observation_window: { before_observed_at: before.observed_at, observed_at: "2026-01-03T00:00:00Z" } },
    { recorded_at: "2026-01-01T23:59:59Z" },
    { observed_dependency_set_hash: hashGoldPayload("wrong-set") },
    { affected_case_ids: ["case-b"] },
    { affected_case_ids: ["case-a", "case-b"] },
    { release_level_impact: true },
    { changed_dependencies: event.changed_dependencies.map(({ before, observed }) => ({
      before: { ...before, id: "wrong" }, observed: { ...observed, id: "wrong" },
    })) },
    { decision: "NO_MATERIAL_IMPACT" },
  ];
  for (const mutation of mutations) {
    const payload = { ...event, ...mutation };
    // Omission is intentional; JSON cannot contain undefined.
    if (payload.observation_window === undefined) delete (payload as { observation_window?: unknown }).observation_window;
    expect(assessGoldRevalidationEvent(before, observed, signed(payload))).toEqual({
      status: "STRUCTURE_INVALID", error: "EVENT_CONFLICT",
    });
  }
  expect(parseGoldHistoryEvent("revalidations", { ...signed(event), event_hash: originalHash })).toBeUndefined();
  const notExpired = { ...event, observation_window: {
    before_observed_at: before.observed_at, observed_at: "2026-01-01T23:59:59Z",
  } };
  expect(parseGoldHistoryEvent("revalidations", signed(notExpired))).toBeUndefined();
  for (const status of ["INVALID", "UNKNOWN"] as const) {
    const changes = event.changed_dependencies.map(({ before, observed }) => ({
      before: { ...before, status }, observed: { ...observed, status },
    }));
    expect(parseGoldHistoryEvent("revalidations", signed({ ...event, changed_dependencies: changes }))).toBeUndefined();
  }
  const alreadyExpired = { ...before, observed_at: observed.observed_at };
  const later = { ...observed, observed_at: "2026-01-03T00:00:00Z" };
  expect(assessGoldRevalidationEvent(alreadyExpired, later, signed({
    ...event, recorded_at: later.observed_at,
    observation_window: { before_observed_at: alreadyExpired.observed_at, observed_at: later.observed_at },
  }))).toEqual({ status: "STRUCTURE_INVALID", error: "EVENT_CONFLICT" });
});

test("expiry cannot be reversed by a no-material-impact review of an unchanged expired dependency", () => {
  const { before, observed, event } = expiryFixture();
  expect(assessGoldRevalidationEvent(before, observed, signed({ ...event, decision: "NO_MATERIAL_IMPACT" })))
    .toEqual({ status: "STRUCTURE_INVALID", error: "EVENT_CONFLICT" });
  const later = { ...observed, observation_id: "third", observed_at: "2026-01-03T00:00:00Z" };
  expect(assessGoldDependencyImpact(observed, later)).toMatchObject({ status: "INVALID", formalEligibility: false });
  expect(assessGoldRevalidationEvent(observed, later, signed({
    ...event, decision: "NO_MATERIAL_IMPACT", recorded_at: later.observed_at,
    observation_window: { before_observed_at: observed.observed_at, observed_at: later.observed_at },
  }))).toEqual({ status: "STRUCTURE_INVALID", error: "EVENT_CONFLICT" });
});

test("real Git expiry history is append-only, case-exact and remains non-authoritative through the owner reader", () => {
  const repository = mkdtempSync(join(tmpdir(), "gold-expiry-history-"));
  try {
    const git = (...args: string[]) => execFileSync("git", ["-C", repository, ...args], { encoding: "utf8" }).trim();
    const commit = () => {
      git("add", ".");
      git("-c", "user.name=Technical", "-c", "user.email=technical@example.invalid",
        "-c", "commit.gpgsign=false", "commit", "-qm", "Isolated SYNTHETIC expiry fixture");
      return git("rev-parse", "HEAD");
    };
    git("init", "-q");
    writeFileSync(join(repository, "README"), "SYNTHETIC technical history, not a professional release");
    const historyStartOid = commit();
    const artifacts = fixture({ marker: null, caseScopedMember: true });
    const releaseDirectory = join(repository, "eval/professional-retrieval/releases", version);
    mkdirSync(releaseDirectory, { recursive: true });
    for (const [name, value] of Object.entries({
      manifest: artifacts.manifest, cases: artifacts.cases,
      "corpus-manifest": artifacts.corpusManifest, "review-bindings": artifacts.reviewBindings,
    })) writeFileSync(join(releaseDirectory, name + ".json"), JSON.stringify(value));
    const releaseCommitOid = commit();
    const { manifest } = artifacts;
    const request = {
      repository, releaseCommitOid, datasetVersion: version, datasetName: manifest.dataset_name,
      manifestHash: manifest.manifest_hash, corpusManifestVersion: manifest.corpus_manifest_version,
      corpusManifestHash: manifest.corpus_manifest_hash,
    };
    const historical = inspectGoldReleaseHistory(request, { commitOid: releaseCommitOid, historyStartOid });
    if (historical.status !== "STRUCTURE_ONLY") throw new Error(historical.error);
    const scoped = describeGoldScopedReferences(artifacts);
    if (scoped.status !== "MECHANICAL_ONLY") throw new Error(scoped.error);
    const index = new Map<string, GoldImpactObservation["dependencies"][number]>();
    for (const { owner, type, id, caseId } of scoped.references) {
      const key = JSON.stringify([owner, type, id]);
      const entry: GoldImpactObservation["dependencies"][number] = index.get(key) ?? {
        dependency: { owner, type, id, version: "1", hash: originalHash, scopeHash: originalHash,
          status: "VALID", effective_until: owner === "KNOWLEDGE" ? "2026-01-02T00:00:00Z" : null },
        case_ids: [], release_level: false,
      };
      if (caseId === null) entry.release_level = true;
      else entry.case_ids.push(caseId);
      index.set(key, entry);
    }
    const before: GoldImpactObservation = {
      identity: { dataset_name: request.datasetName, dataset_version: version,
        release_commit_oid: releaseCommitOid, manifest_hash: manifest.manifest_hash },
      observation_id: releaseCommitOid, observed_at: "2026-01-01T00:00:00Z",
      environment: "isolated", purpose: "technical", case_ids: manifest.case_ids, dependencies: [...index.values()],
    };
    const observed = { ...before, observation_id: "pending-observation", observed_at: "2026-01-02T00:00:00Z" };
    const impact = assessGoldDependencyImpact(before, observed);
    if (impact.status !== "INVALID") throw new Error("Expected elapsed expiry");
    expect(impact.beforeDependencySetHash).toBe(impact.observedDependencySetHash);
    const payload = {
      ...before.identity, schema_version: "1", event_id: "isolated-expiry", previous_event_hash: null,
      recorded_at: observed.observed_at, changed_dependencies: impact.changes,
      affected_case_ids: impact.affectedCaseIds, release_level_impact: impact.releaseLevelImpact,
      before_dependency_set_hash: impact.beforeDependencySetHash, observed_dependency_set_hash: impact.observedDependencySetHash,
      observation_window: { before_observed_at: before.observed_at, observed_at: observed.observed_at },
      decision: "PERMANENT_INVALID", review_evidence_ref: "isolated-review", approval_binding_ref: "isolated-binding",
      approval_proof_ref: "isolated-proof", approval_proof_hash: originalHash,
    };
    const event = signed(payload);
    const eventDirectory = join(repository, "eval/professional-retrieval/revalidations", version);
    mkdirSync(eventDirectory, { recursive: true });
    const path = join(eventDirectory, payload.event_id + ".json");
    const bytes = JSON.stringify(event);
    writeFileSync(path, bytes);
    const commitOid = commit();
    const result = revalidateGoldRelease({ ...request, observation: { commitOid, historyStartOid },
      technicalComparison: { before, observed: { ...observed, observation_id: commitOid } },
    }, historical);
    expect(result).toMatchObject({
      status: "BLOCKED", error: "CURRENT_OBSERVATION_UNAVAILABLE", formalEligibility: false,
      impact: { status: "INVALID", affectedCaseIds: ["git-case"], unchangedCaseIds: ["git-case-unaffected"] },
      technicalReview: { status: "MECHANICAL_ONLY", validity: "INVALID", formalEligibility: false, eventHash: event.event_hash },
      historicalRead: { releaseCommitOid, artifactIdentities: historical.artifactIdentities,
        historicalEvents: [{ eventHash: event.event_hash, commitOid }] },
    });
    expect(readFileSync(path, "utf8")).toBe(bytes);
    expect(git("diff", releaseCommitOid, commitOid, "--", releaseDirectory)).toBe("");
    // A later changed-field event is structurally legal, but cannot restore a permanently invalid history.
    const restoration = { ...payload, event_id: "illegal-restoration", previous_event_hash: event.event_hash,
      recorded_at: "2026-01-03T00:00:00Z", decision: "NO_MATERIAL_IMPACT",
      observed_dependency_set_hash: hashGoldPayload("attempted-restoration"),
      changed_dependencies: payload.changed_dependencies.map(({ before, observed }) => ({
        before, observed: { ...observed, effective_until: null, hash: hashGoldPayload("attempted-restoration") },
      })),
    };
    expect(parseGoldHistoryEvent("revalidations", signed(restoration))).toBeDefined();
    writeFileSync(join(eventDirectory, restoration.event_id + ".json"), JSON.stringify(signed(restoration)));
    const restorationCommit = commit();
    expect(inspectGoldReleaseHistory(request, { commitOid: restorationCommit, historyStartOid }))
      .toEqual({ status: "STRUCTURE_INVALID", error: "EVENT_CONFLICT" });
    // Fixed history does not consult the dirty worktree; changing already committed event bytes is rejected.
    writeFileSync(path, JSON.stringify(signed({ ...payload, review_evidence_ref: "tampered" })));
    expect(inspectGoldReleaseHistory(request, { commitOid, historyStartOid })).toMatchObject({ status: "STRUCTURE_ONLY" });
    const tamperedCommit = commit();
    expect(inspectGoldReleaseHistory(request, { commitOid: tamperedCommit, historyStartOid }))
      .toEqual({ status: "STRUCTURE_INVALID", error: "EVENT_CONFLICT" });
  } finally {
    rmSync(repository, { recursive: true, force: true });
  }
});

test("invalid, stale and unavailable observations remain distinct", () => {
  expect(assessGoldDependencyImpact(original, observe(0, { status: "INVALID" })))
    .toMatchObject({ status: "INVALID", error: "DEPENDENCY_INVALID" });
  expect(assessGoldDependencyImpact(original, observe(0, { effective_until: "2026-01-02T00:00:00Z" })))
    .toMatchObject({ status: "INVALID", error: "DEPENDENCY_INVALID" });
  expect(assessGoldDependencyImpact(original, observe(0, { status: "UNKNOWN" })))
    .toMatchObject({ status: "UNAVAILABLE", error: "CURRENT_OBSERVATION_UNAVAILABLE" });
  expect(assessGoldDependencyImpact(original, original))
    .toMatchObject({ status: "UNAVAILABLE", error: "CURRENT_OBSERVATION_STALE" });
  expect(assessGoldDependencyImpact(original, { ...observe(0, {}), dependencies: original.dependencies.slice(1) }))
    .toMatchObject({ status: "UNAVAILABLE", error: "CURRENT_OBSERVATION_UNAVAILABLE" });
});

test("binds append-only review decisions to the complete observed changes without conferring currentness", () => {
  const observed = observe(0, { hash: hashGoldPayload("updated-technical-reference") });
  const impact = assessGoldDependencyImpact(original, observed);
  if (impact.status === "UNAVAILABLE") throw new Error(impact.error);
  const event = {
    ...original.identity, schema_version: "1", event_id: "technical-revalidation", previous_event_hash: null,
    recorded_at: observed.observed_at, changed_dependencies: impact.changes,
    affected_case_ids: impact.affectedCaseIds, release_level_impact: impact.releaseLevelImpact,
    before_dependency_set_hash: impact.beforeDependencySetHash,
    observed_dependency_set_hash: impact.observedDependencySetHash,
    decision: "NO_MATERIAL_IMPACT", review_evidence_ref: "technical-evidence",
    approval_binding_ref: "technical-binding", approval_proof_ref: "technical-proof",
    approval_proof_hash: originalHash,
  };
  const bind = (payload: typeof event) => ({ ...payload, event_hash: hashGoldPayload(payload) });
  expect(parseGoldHistoryEvent("revalidations", bind(event))).toEqual(bind(event));
  expect(assessGoldRevalidationEvent(original, observed, bind(event))).toMatchObject({
    status: "MECHANICAL_ONLY", formalEligibility: false, lifecycle: "RELEASED", review: "NEEDS_REVIEW",
    validity: "UNAVAILABLE", decision: "NO_MATERIAL_IMPACT",
  });
  for (const mutation of [{ affected_case_ids: ["case-b"] }, { observed_dependency_set_hash: originalHash }]) {
    expect(assessGoldRevalidationEvent(original, observed, bind({ ...event, ...mutation })))
      .toEqual({ status: "STRUCTURE_INVALID", error: "EVENT_CONFLICT" });
  }
});

test("a corpus-wide dependency failure retains case-specific impact", () => {
  const shared = {
    ...original, dependencies: original.dependencies.map((entry, index) =>
      index === 0 ? { ...entry, release_level: true } : entry),
  };
  const next = observe(0, { status: "INVALID" });
  const observed = {
    ...next, dependencies: next.dependencies.map((entry, index) =>
      index === 0 ? { ...entry, release_level: true } : entry),
  };
  expect(assessGoldDependencyImpact(shared, observed)).toMatchObject({
    status: "INVALID", releaseLevelImpact: true, formalEligibility: false,
    affectedCaseIds: ["case-a"], unchangedCaseIds: ["case-b"],
  });
});
