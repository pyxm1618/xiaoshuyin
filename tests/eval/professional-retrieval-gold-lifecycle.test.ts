import { expect, test } from "vitest";
import {
  assessGoldDependencyImpact,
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
  expect(assessGoldDependencyImpact(original, observe(0, { hash: hashGoldPayload("changed") })))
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
