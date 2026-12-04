import { describe, expect, test } from "vitest";
import { assessGoldCoverage, goldCoverageDimensions, canonicalJsonV1, hashGoldPayload, parseGoldArtifactJson, validateFormalGoldCandidate, validateGoldDataset } from "../../packages/contracts/src/professional-retrieval-gold";

const identity = { dataset_version: "s18-test.1", scene_id: "DIGITAL_USE", package_version: "v1" };
const timestamp = "2026-01-01T00:00:00Z";
const knowledge = {
  knowledge_id: "synthetic-member", knowledge_version: "1.0.0",
  knowledge_content_hash: "a".repeat(64), source_set_hash: "b".repeat(64),
};
const member = {
  ...knowledge, scene_id: identity.scene_id, package_version: identity.package_version,
  knowledge_lifecycle_state_at_snapshot: "PUBLISHED", knowledge_review_state_at_snapshot: "CURRENT",
  knowledge_validity_state_at_snapshot: "VALID", fixture_role: "PRODUCTION_MEMBER",
  production_eligible_at_snapshot: true,
};
const negative = {
  ...member, knowledge_id: "synthetic-negative",
  fixture_role: "NEGATIVE_FILTER_FIXTURE", production_eligible_at_snapshot: false,
};
const example = {
  case_id: "synthetic-case", dataset_version: identity.dataset_version, locale: "zh-CN",
  query_text: "合成结构样例", query_origin_type: "PROFESSIONALLY_AUTHORED_SYNTHETIC",
  scenario: "synthetic-scenario", context: { scene_id: identity.scene_id, package_version: identity.package_version },
  hard_filter_expectations: [{ dimension: "SCENE", expected_behavior: "ALLOW", authority_refs: ["synthetic-rule"], rationale: "合成" }],
  expected_relevant: [{ ...knowledge, relevance: "PRIMARY", label_rationale: "合成正例依据" }],
  forbidden_results: [{ ...knowledge, knowledge_id: negative.knowledge_id, reasons: ["INAPPLICABLE"], authority_refs: ["synthetic-rule"] }],
  expected_empty: false, label_state: "RESOLVED", evaluation_dimensions: ["terminology"],
  rationale: "合成数据", requirement_refs: ["S18-A04"], professional_approval_binding_id: "synthetic-review",
};

function fixture(options: {
  marker?: string | null;
  member?: Partial<typeof member>;
  cases?: (Omit<typeof example, "expected_relevant"> & {
    expected_relevant: (Omit<(typeof example.expected_relevant)[number], "label_rationale"> & {
      label_rationale?: string;
    })[];
  })[];
  review?: { case_hashes?: Record<string, string>; source_refs?: string[] };
  lifecycle?: string;
} = {}) {
  const corpusPayload = {
    corpus_manifest_version: "corpus.1", scene_id: identity.scene_id,
    package_version: identity.package_version, members: [{ ...member, ...options.member }, negative],
  };
  const corpusManifest = { ...corpusPayload, corpus_manifest_hash: hashGoldPayload(corpusPayload) };
  const cases = (options.cases ?? [example]).map((entry) => ({ ...entry, case_hash: hashGoldPayload(entry) }));
  const caseHashes = Object.fromEntries(cases.map((entry) => [entry.case_id, entry.case_hash]));
  const reviewPayload = {
    binding_id: "synthetic-review", ...identity, dataset_name: "synthetic-gold",
    real_staff_assignment_ref: "synthetic-assignment", capability: "PROFESSIONAL_REVIEW",
    reviewer_identity_ref: "synthetic-reviewer", qualification_ref: "synthetic-qualification",
    qualification_scope: "synthetic-scope", approval_scope: "synthetic-scope",
    case_hashes: caseHashes, corpus_manifest_hash: corpusManifest.corpus_manifest_hash,
    source_refs: ["synthetic-source"], reviewed_at: timestamp, approval_status: "APPROVED",
    effective_ref: "synthetic-effective", ...options.review,
  };
  const binding = { ...reviewPayload, binding_hash: hashGoldPayload(reviewPayload) };
  const reviewBindings = [binding];
  const manifestPayload = {
    ...(options.marker === null ? {} : { fixture_kind: options.marker ?? "SYNTHETIC" }),
    dataset_name: "synthetic-gold", dataset_version: identity.dataset_version, schema_version: "1",
    locale: "zh-CN", lifecycle_status_at_release: options.lifecycle ?? "RELEASED",
    review_state: "CURRENT", validity: "VALID", corpus_manifest_version: corpusManifest.corpus_manifest_version,
    corpus_manifest_hash: corpusManifest.corpus_manifest_hash, case_ids: cases.map((entry) => entry.case_id),
    case_hashes: caseHashes, review_bindings_hash: hashGoldPayload(reviewBindings),
    professional_approval_binding_hash: binding.binding_hash, created_at: timestamp, released_at: timestamp,
  };
  return { manifest: { ...manifestPayload, manifest_hash: hashGoldPayload(manifestPayload) }, corpusManifest, cases, reviewBindings };
}

describe("offline Gold structure", () => {
  test("canonicalizes recursively with lexical keys, preserving arrays and rejecting non-JSON", () => {
    expect(canonicalJsonV1({ "2": [{ z: 2, a: 1 }, 3], "10": true })).toBe('{"10":true,"2":[{"a":1,"z":2},3]}');
    expect(hashGoldPayload({ b: 2, a: 1 })).toBe("sha256:43258cff783fe7036d8a43033f830adfc60ec037382473548ac742b888292777");
    expect(hashGoldPayload([1, 2])).not.toBe(hashGoldPayload([2, 1]));
    for (const value of [undefined, NaN, Infinity, new Date(), [, 1], { x: undefined }, { [Symbol("hidden")]: true }]) {
      expect(() => canonicalJsonV1(value)).toThrow();
    }
  });

  test("accepts synthetic structure with an unavailable authority result", () => {
    expect(validateGoldDataset(fixture())).toMatchObject({ status: "STRUCTURE_ONLY", authorityStatus: "UNAVAILABLE" });
    expect(validateGoldDataset(fixture({ cases: [{ ...example, expected_relevant: [], expected_empty: true }] })).status)
      .toBe("STRUCTURE_ONLY");
    expect(validateGoldDataset(fixture({ lifecycle: "DRAFT", cases: [{ ...example, expected_relevant: [], label_state: "UNRESOLVED" }] })).status)
      .toBe("STRUCTURE_ONLY");
  });

  test.each([
    ["missing marker", () => fixture({ marker: null })],
    ["wrong marker", () => fixture({ marker: "REAL" })],
    ["negative role", () => fixture({ member: { fixture_role: "NEGATIVE_FILTER_FIXTURE" } })],
    ["ineligible snapshot", () => fixture({ member: { production_eligible_at_snapshot: false } })],
    ["wrong lifecycle", () => fixture({ member: { knowledge_lifecycle_state_at_snapshot: "DRAFT" } })],
    ["reviewed lifecycle", () => fixture({ member: { knowledge_lifecycle_state_at_snapshot: "REVIEWED" } })],
    ["pending review", () => fixture({ member: { knowledge_review_state_at_snapshot: "PENDING" } })],
    ["invalid knowledge", () => fixture({ member: { knowledge_validity_state_at_snapshot: "INVALID" } })],
    ["wrong content", () => fixture({ member: { knowledge_content_hash: "c".repeat(64) } })],
    ["wrong source", () => fixture({ member: { source_set_hash: "c".repeat(64) } })],
    ["wrong semantic version", () => fixture({ member: { knowledge_version: "1.1.0" } })],
    ["floating version", () => fixture({ member: { knowledge_version: "latest" } })],
    ["wrong approval reference", () => fixture({ cases: [{ ...example, professional_approval_binding_id: "missing" }] })],
    ["wrong approval hashes", () => fixture({ review: { case_hashes: {} } })],
    ["duplicate case", () => fixture({ cases: [example, example] })],
    ["overlap", () => fixture({ cases: [{ ...example, forbidden_results: [{ ...example.forbidden_results[0], ...knowledge }] }] })],
    ["unknown label", () => fixture({ cases: [{ ...example, label_state: "UNKNOWN" }] })],
    ["unresolved expected empty", () => fixture({ lifecycle: "DRAFT", cases: [{ ...example, label_state: "UNRESOLVED", expected_relevant: [], expected_empty: true }] })],
    ["positive expected empty", () => fixture({ cases: [{ ...example, expected_empty: true }] })],
    ["unresolved release", () => fixture({ cases: [{ ...example, label_state: "UNRESOLVED" }] })],
    ["wrong dataset version", () => fixture({ cases: [{ ...example, dataset_version: "s18-test.2" }] })],
  ] as const)("rejects %s even after hashes are recomputed", (_, build) => {
    expect(validateGoldDataset(build()).status).toBe("STRUCTURE_INVALID");
  });

  test("rejects a positive without its rationale after recomputing the entire hash chain", () => {
    const input = fixture({
      cases: [{ ...example, expected_relevant: example.expected_relevant.map(({ label_rationale, ...ref }) => ref) }],
    });
    expect(validateGoldDataset(input)).toEqual({ status: "STRUCTURE_INVALID", error: "INVALID_ARTIFACT_SCHEMA" });
  });

  test("rejects a stale hash and forged authority status", () => {
    const input = fixture();
    const [entry] = input.cases;
    expect(entry).toBeDefined();
    if (!entry) throw new Error("Missing synthetic case");
    entry.query_text = "modified";
    expect(validateGoldDataset(input).status).toBe("STRUCTURE_INVALID");
    expect(validateGoldDataset({ ...fixture(), authorityStatus: "APPROVED" }).status).toBe("STRUCTURE_INVALID");
  });
});

describe("formal raw JSON", () => {
  test.each([
    '{"a": {"x": 1, "x": 2}}',
    String.raw`{"x": 1, "\u0078": 2}`,
    '{"constructor": 1}',
    '{"x": 9007199254740993}',
    '{"x": 1e400}',
    '{"x": 0.10000000000000001}',
    '{"x": [1,]}',
  ])("rejects ambiguous or invalid JSON %s", (source) => {
    expect(() => parseGoldArtifactJson(new TextEncoder().encode(source))).toThrow(SyntaxError);
  });

  test("preserves exact decimal values and decoded keys", () => {
    expect(parseGoldArtifactJson(new TextEncoder().encode('{"x":[0.1,1e2,true,null]}')))
      .toEqual({ x: [0.1, 100, true, null] });
  });
});

test("formal candidate shape cannot confer authority", () => {
  expect(validateFormalGoldCandidate(fixture({ marker: null }))).toMatchObject({
    status: "STRUCTURE_ONLY",
    authorityStatus: "UNAVAILABLE",
  });
  expect(validateFormalGoldCandidate(fixture()).status).toBe("STRUCTURE_INVALID");
  expect(validateFormalGoldCandidate(fixture({ marker: null, lifecycle: "DRAFT" })).status)
    .toBe("STRUCTURE_INVALID");
  expect(validateFormalGoldCandidate(fixture({
    marker: null, cases: [{ ...example, expected_relevant: [] }],
  }))).toEqual({ status: "STRUCTURE_INVALID", error: "LABEL_CONTRADICTION", reason: "EXPECTED_EMPTY_CONFLICT" });
  expect(validateFormalGoldCandidate(fixture({
    marker: null, cases: [{ ...example, label_state: "UNRESOLVED" }],
  }))).toEqual({ status: "STRUCTURE_INVALID", error: "LABEL_CONTRADICTION", reason: "UNRESOLVED_LABEL" });
});

test("coverage maps witnessed cases and reports every missing frozen dimension", () => {
  const covered = {
    ...example, expected_relevant: [], expected_empty: true, evaluation_dimensions: ["EXPECTED_EMPTY"],
  };
  const result = assessGoldCoverage(fixture({ marker: null, cases: [covered] }));
  expect(goldCoverageDimensions).toHaveLength(18);
  expect(result).toMatchObject({
    status: "COVERAGE_INCOMPLETE", formalEligibility: false,
    dimensions: { EXPECTED_EMPTY: [covered.case_id] },
    missing: goldCoverageDimensions.filter((dimension) => dimension !== "EXPECTED_EMPTY"),
  });
  for (const dimensions of [
    ["EXPECTED_EMPTY", "EXPECTED_EMPTY"], ["UNKNOWN_DIMENSION"], ["PRIMARY_SUPPORTING"],
  ]) {
    expect(assessGoldCoverage(fixture({ marker: null, cases: [{ ...covered, evaluation_dimensions: dimensions }] })))
      .toEqual({ status: "STRUCTURE_INVALID", error: "COVERAGE_WITNESS_INVALID" });
  }
});
