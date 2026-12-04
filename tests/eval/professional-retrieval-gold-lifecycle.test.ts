import { expect, test } from "vitest";
import {
  assessGoldDependencyImpact,
  assessGoldRevalidationEvent,
  hashGoldPayload,
  type GoldImpactObservation,
} from "../../packages/contracts/src/professional-retrieval-gold";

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
