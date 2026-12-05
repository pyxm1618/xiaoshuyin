import { fixture } from "./professional-retrieval-gold-fixtures";
import { expect, test } from "vitest";
import {
  assessGoldCoverage,
  goldCoverageDimensions,
  checkGoldAuthorityEvidence,
  checkGoldApprovalEvidence,
  checkGoldOwnerFacts,
  checkGoldScopedReferenceEvidence,
  describeGoldScopedReferences,
  hashGoldPayload,
  type GoldAuthorityResolutionRequest,
} from "../../packages/contracts/src/professional-retrieval-gold";

const hash = hashGoldPayload("technical-only");
const observedAt = "2026-01-02T00:00:00Z";
const owners = ["KNOWLEDGE", "SCENE", "STAFF", "QUALIFICATION", "SOURCE", "POLICY", "PRIVACY", "GOLD"] as const;
const request: GoldAuthorityResolutionRequest = {
  releaseCommitOid: "a".repeat(40), manifestHash: hash, corpusManifestHash: hash,
  inventoryHash: hash, datasetName: "technical-test", datasetVersion: "1",
  environment: "isolated-test", purpose: "mechanical-validation", sceneId: "DIGITAL_USE",
  packageVersion: "v1", observationId: "synthetic-observation", observedAt,
  caseHashes: { "technical-case": hash }, reviewBindingsHash: hash,
  dependencies: owners.map((owner) => ({
    owner, type: "technical-fact", id: "synthetic-" + owner, version: "1", hash, scopeHash: hash,
  })),
};
const facts = request.dependencies.map((dependency) => ({
  dependency, requestHash: hashGoldPayload(request), proofId: "synthetic-proof",
  effectiveRef: "synthetic-effective", observedAt, revocationCheckedAt: observedAt,
  effectiveFrom: "2026-01-01T00:00:00Z", expiresAt: "2026-01-03T00:00:00Z",
  status: "RESOLVED_FACT",
}));

test("mechanically matched evidence never grants formal eligibility", () => {
  expect(checkGoldAuthorityEvidence(request, facts)).toEqual({
    status: "TECHNICAL_MATCH", formalEligibility: false,
  });
  expect(checkGoldAuthorityEvidence(request, true)).toMatchObject({ error: "AUTHORITY_INVALID" });
  expect(checkGoldAuthorityEvidence(request, facts.slice(0, -1))).toMatchObject({ error: "AUTHORITY_UNAVAILABLE" });
  expect(checkGoldAuthorityEvidence({ ...request, environment: "another" }, facts))
    .toMatchObject({ error: "AUTHORITY_INVALID" });
});

test.each([
  [{ status: "REVOKED" }, "APPROVAL_STALE"],
  [{ expiresAt: observedAt }, "APPROVAL_STALE"],
  [{ status: "INVALID" }, "PROFESSIONAL_AUTHORITY_INVALID"],
  [{ dependency: { ...facts[0].dependency, scopeHash: hashGoldPayload("wrong-scope") } }, "QUALIFICATION_SCOPE_MISMATCH"],
])("blocks mismatched, revoked or stale evidence", (mutation, error) => {
  expect(checkGoldAuthorityEvidence(request, [{ ...facts[0], ...mutation }, ...facts.slice(1)])).toEqual({
    status: "BLOCKED", formalEligibility: false, error,
  });
});

test("requires every case-scoped reference and binds its exact owner, locator and request", () => {
  const input = fixture({ marker: null });
  const scoped = describeGoldScopedReferences(input);
  if (scoped.status !== "MECHANICAL_ONLY") throw new Error(scoped.error);
  expect(scoped.references).toContainEqual({
    owner: "POLICY", type: "requirement", id: "S18-A03", caseId: "git-case",
  });
  const dependencies = [...new Map(scoped.references.map(({ owner, type, id }) => [
    JSON.stringify([owner, type, id]), { owner, type, id, version: "1", hash, scopeHash: hash },
  ])).values()];
  const scopedRequest = {
    ...request, datasetName: input.manifest.dataset_name, datasetVersion: input.manifest.dataset_version,
    manifestHash: input.manifest.manifest_hash, corpusManifestHash: input.manifest.corpus_manifest_hash,
    inventoryHash: hashGoldPayload(input.corpusManifest.members), sceneId: input.corpusManifest.scene_id,
    packageVersion: input.corpusManifest.package_version, caseHashes: input.manifest.case_hashes,
    reviewBindingsHash: input.manifest.review_bindings_hash, dependencies,
  };
  const proof = scoped.references.map((ref) => {
    const payload = { ref, version: "1", contentHash: hash, locator: "isolated-source-locator" };
    return { ...ref, version: payload.version, contentHash: payload.contentHash, locator: payload.locator,
      bindingHash: hashGoldPayload({ requestHash: hashGoldPayload(scopedRequest), ...payload }) };
  });
  expect(checkGoldScopedReferenceEvidence(input, scopedRequest, proof))
    .toMatchObject({ status: "MECHANICAL_ONLY", formalEligibility: false });
  expect(checkGoldScopedReferenceEvidence(input, scopedRequest, proof.slice(1)))
    .toMatchObject({ error: "REFERENCE_UNAVAILABLE" });
  expect(checkGoldScopedReferenceEvidence(input, scopedRequest, proof.map((item) => ({ ...item, locator: "elsewhere" }))))
    .toMatchObject({ error: "REFERENCE_INVALID" });
});

function coverageFixture() {
  const input = fixture({ marker: null });
  const scene = "DIGITAL_USE";
  const source = "isolated-coverage-source";
  const production = {
    knowledge_id: "isolated-primary", knowledge_version: "1.0.0",
    knowledge_content_hash: "a".repeat(64), source_set_hash: "b".repeat(64),
    scene_id: scene, package_version: "v1", knowledge_lifecycle_state_at_snapshot: "PUBLISHED",
    knowledge_review_state_at_snapshot: "CURRENT", knowledge_validity_state_at_snapshot: "VALID",
    production_eligible_at_snapshot: true, fixture_role: "PRODUCTION_MEMBER", source_provenance_ref: source,
  };
  const second = { ...production, knowledge_id: "isolated-support-a" };
  const third = { ...production, knowledge_id: "isolated-support-b" };
  const excluded = {
    ...production, knowledge_id: "isolated-retired", scene_id: "OTHER_SCENE", package_version: "v2",
    knowledge_lifecycle_state_at_snapshot: "RETIRED", fixture_role: "NEGATIVE_FILTER_FIXTURE",
    production_eligible_at_snapshot: false,
  };
  const exact = (member: typeof production) => ({
    knowledge_id: member.knowledge_id, knowledge_version: member.knowledge_version,
    knowledge_content_hash: member.knowledge_content_hash, source_set_hash: member.source_set_hash,
  });
  const base = {
    ...input.cases[0],
    context: { scene_id: scene, package_version: "v1", stage_id: "isolated-stage",
      age_or_development_ref: "isolated-development", applicability_refs: ["isolated-applicability"],
      exclusion_refs: ["isolated-exclusion"] },
  };
  const resolved = {
    ...base, expected_empty: false, query_origin_type: "PROFESSIONALLY_AUTHORED_TERMINOLOGY_OR_NEGATION",
    expected_relevant: [production, second, third].map((member, index) => ({
      ...exact(member), relevance: index === 0 ? "PRIMARY" : "SUPPORTING", label_rationale: "隔离覆盖依据",
    })),
    forbidden_results: [{
      ...exact(excluded), authority_refs: ["isolated-restriction"],
      reasons: ["WRONG_SCENE", "WRONG_STAGE", "WRONG_AGE_OR_DEVELOPMENT", "INAPPLICABLE",
        "EXCLUSION_OR_CONTRAINDICATION", "WRONG_PACKAGE_OR_VERSION", "NOT_PUBLISHED",
        "RETIRED", "SEMANTIC_NEGATION_OR_OPPOSITE"],
    }],
    hard_filter_expectations: ["SCENE", "STAGE", "AGE_OR_DEVELOPMENT", "PACKAGE_VERSION",
      "EXCLUSION_OR_CONTRAINDICATION"].map((dimension) => ({
      dimension, expected_behavior: "EXCLUDE", authority_refs: ["isolated-restriction"], rationale: "隔离过滤依据",
    })),
    evaluation_dimensions: goldCoverageDimensions.filter((dimension) =>
      dimension !== "PARAPHRASE" && dimension !== "EXPECTED_EMPTY"),
  };
  return {
    ...input,
    manifest: { ...input.manifest, case_ids: [resolved.case_id, "isolated-paraphrase", "isolated-empty"] },
    corpusManifest: { ...input.corpusManifest, scene_id: scene, members: [production, second, third, excluded] },
    reviewBindings: input.reviewBindings.map((binding) => ({ ...binding, scene_id: scene, source_refs: [source] })),
    cases: [
      resolved,
      { ...resolved, case_id: "isolated-paraphrase", evaluation_dimensions: ["PARAPHRASE"],
        query_origin_type: "PROFESSIONALLY_REVIEWED_SYNTHETIC_PARAPHRASE" },
      { ...base, case_id: "isolated-empty", evaluation_dimensions: ["EXPECTED_EMPTY"] },
    ],
  };
}

function bindCoverageFixture(input: ReturnType<typeof coverageFixture>, entries = input.cases) {
  const { corpus_manifest_hash: _corpusHash, ...corpus } = input.corpusManifest;
  const corpusManifest = { ...corpus, corpus_manifest_hash: hashGoldPayload(corpus) };
  const cases = entries.map(({ case_hash: _caseHash, ...entry }) => ({
    ...entry, case_hash: hashGoldPayload(entry),
  }));
  const caseHashes = Object.fromEntries(cases.map((entry) => [entry.case_id, entry.case_hash]));
  const reviewBindings = input.reviewBindings.map(({ binding_hash: _bindingHash, ...binding }) => {
    const payload = { ...binding, case_hashes: caseHashes, corpus_manifest_hash: corpusManifest.corpus_manifest_hash };
    return { ...payload, binding_hash: hashGoldPayload(payload) };
  });
  const { manifest_hash: _manifestHash, ...manifest } = input.manifest;
  const payload = {
    ...manifest, case_ids: cases.map((entry) => entry.case_id), case_hashes: caseHashes,
    corpus_manifest_hash: corpusManifest.corpus_manifest_hash, review_bindings_hash: hashGoldPayload(reviewBindings),
    professional_approval_binding_hash: reviewBindings[0].binding_hash,
  };
  return { manifest: { ...payload, manifest_hash: hashGoldPayload(payload) }, cases, corpusManifest, reviewBindings };
}

test("every frozen dimension requires an independent nonempty witness", () => {
  const input = coverageFixture();
  const result = assessGoldCoverage(bindCoverageFixture(input));
  expect(result).toMatchObject({ status: "MECHANICAL_ONLY", missing: [], formalEligibility: false });
  if (result.status !== "MECHANICAL_ONLY") throw new Error(JSON.stringify(result));
  expect(Object.values(result.dimensions).every((caseIds) => caseIds.length === 1)).toBe(true);

  for (const dimension of goldCoverageDimensions) {
    const cases = input.cases.map((entry) => ({
      ...entry, evaluation_dimensions: entry.evaluation_dimensions.filter((value) => value !== dimension),
    })).filter((entry) => entry.evaluation_dimensions.length > 0);
    expect(assessGoldCoverage(bindCoverageFixture(input, cases))).toMatchObject({
      status: "COVERAGE_INCOMPLETE", missing: [dimension], formalEligibility: false,
    });
  }
});

test("Gold approval evidence binds the professional, review scope, cases and use receipts", () => {
  const input = fixture({ marker: null });
  const binding = input.reviewBindings[0];
  const dependency = (owner: GoldAuthorityResolutionRequest["dependencies"][number]["owner"], type: string, id: string, contentHash = hash) =>
    ({ owner, type, id, version: "1", hash: contentHash, scopeHash: hash });
  const gold = dependency("GOLD", "approval", binding.binding_id, binding.binding_hash);
  const scopedRequest = {
    ...request, datasetName: input.manifest.dataset_name, datasetVersion: input.manifest.dataset_version,
    manifestHash: input.manifest.manifest_hash, corpusManifestHash: input.manifest.corpus_manifest_hash,
    inventoryHash: hashGoldPayload(input.corpusManifest.members), sceneId: input.corpusManifest.scene_id,
    packageVersion: input.corpusManifest.package_version, caseHashes: input.manifest.case_hashes,
    reviewBindingsHash: input.manifest.review_bindings_hash,
    dependencies: [
      gold, dependency("STAFF", "assignment", binding.real_staff_assignment_ref),
      dependency("STAFF", "reviewer", binding.reviewer_identity_ref),
      dependency("QUALIFICATION", "scope", binding.qualification_ref),
      dependency("PRIVACY", "attestation", "technical-privacy"),
      dependency("POLICY", "source-use", "technical-use"),
    ],
  };
  const requestHash = hashGoldPayload(scopedRequest);
  const proof = {
    kind: "GOLD_APPROVAL", requestHash, bindingId: binding.binding_id, bindingHash: binding.binding_hash,
    staffAssignmentRef: binding.real_staff_assignment_ref, reviewerIdentityRef: binding.reviewer_identity_ref,
    qualificationRef: binding.qualification_ref, qualificationScope: binding.qualification_scope,
    approvalScope: binding.approval_scope, actorKind: "PROFESSIONAL_STAFF", capability: "PROFESSIONAL_REVIEW",
    caseHashes: binding.case_hashes, sourceRefs: binding.source_refs, privacyAttestationRef: "technical-privacy",
    permittedUseRef: "technical-use", publishedApprovalRef: binding.effective_ref,
    evidence: { ...facts[0], dependency: gold, requestHash, effectiveRef: binding.effective_ref },
  };
  expect(checkGoldApprovalEvidence(input, scopedRequest, [proof]))
    .toEqual({ status: "TECHNICAL_MATCH", formalEligibility: false });
  expect(checkGoldApprovalEvidence(input, scopedRequest, [proof], [{ ...proof.evidence, proofId: "another" }]))
    .toEqual({ status: "BLOCKED", formalEligibility: false, error: "APPROVAL_BINDING_MISMATCH" });
  for (const [mutation, error] of [
    [{ actorKind: "AI" }, "PROFESSIONAL_AUTHORITY_INVALID"],
    [{ kind: "KNOWLEDGE_APPROVAL" }, "PROFESSIONAL_AUTHORITY_INVALID"],
    [{ qualificationScope: "wrong" }, "QUALIFICATION_SCOPE_MISMATCH"],
    [{ permittedUseRef: "wrong" }, "AUTHORITY_UNAVAILABLE"],
    [{ sourceRefs: ["wrong"] }, "APPROVAL_BINDING_MISMATCH"],
    [{ evidence: { ...proof.evidence, expiresAt: observedAt } }, "APPROVAL_STALE"],
  ] as const) {
    expect(checkGoldApprovalEvidence(input, scopedRequest, [{ ...proof, ...mutation }]))
      .toEqual({ status: "BLOCKED", formalEligibility: false, error });
  }
});

test("Knowledge evidence must match the exact published content and source set in the inventory", () => {
  const input = bindCoverageFixture(coverageFixture());
  const scoped = describeGoldScopedReferences(input);
  if (scoped.status !== "MECHANICAL_ONLY") throw new Error(scoped.error);
  const build = (wrongSourceSet: boolean) => {
    const payloads = scoped.references.map((ref) => {
      const member = input.corpusManifest.members.find((entry) =>
        ref.owner === "KNOWLEDGE" && ref.id === entry.knowledge_id + "@" + entry.knowledge_version);
      return {
        ref, version: member?.knowledge_version ?? "1",
        contentHash: member ? "sha256:" + member.knowledge_content_hash : hash,
        locator: "isolated-locator",
        ...(member ? { sourceSetHash: wrongSourceSet ? "c".repeat(64) : member.source_set_hash } : {}),
      };
    });
    const dependencies = [...new Map(payloads.map(({ ref, version, contentHash }) => {
      const { owner, type, id } = ref;
      return [JSON.stringify([owner, type, id, version]), { owner, type, id, version, hash: contentHash, scopeHash: hash }];
    })).values()];
    const scopedRequest = {
      ...request, datasetName: input.manifest.dataset_name, datasetVersion: input.manifest.dataset_version,
      manifestHash: input.manifest.manifest_hash, corpusManifestHash: input.manifest.corpus_manifest_hash,
      inventoryHash: hashGoldPayload(input.corpusManifest.members), sceneId: input.corpusManifest.scene_id,
      packageVersion: input.corpusManifest.package_version, caseHashes: input.manifest.case_hashes,
      reviewBindingsHash: input.manifest.review_bindings_hash, dependencies,
    };
    const requestHash = hashGoldPayload(scopedRequest);
    const proofs = payloads.map(({ ref, ...payload }) => ({
      ...ref, ...payload, bindingHash: hashGoldPayload({ requestHash, ref, ...payload }),
    }));
    return { scopedRequest, proofs };
  };
  const verify = (wrong: boolean) => {
    const { scopedRequest, proofs } = build(wrong);
    return checkGoldScopedReferenceEvidence(input, scopedRequest, proofs);
  };
  expect(verify(false)).toMatchObject({ status: "MECHANICAL_ONLY", formalEligibility: false });
  expect(verify(true)).toMatchObject({ error: "KNOWLEDGE_REFERENCE_MISMATCH" });
  const { scopedRequest, proofs } = build(false);
  const ownerFacts = {
    requestHash: hashGoldPayload(scopedRequest),
    scene: {
      scene_id: input.corpusManifest.scene_id, package_version: input.corpusManifest.package_version,
      productionMembers: input.corpusManifest.members.filter((member) => member.fixture_role === "PRODUCTION_MEMBER")
        .map(({ knowledge_id, knowledge_version, knowledge_content_hash, source_set_hash }) =>
          ({ knowledge_id, knowledge_version, knowledge_content_hash, source_set_hash })),
    },
    knowledge: input.corpusManifest.members.map(({ fixture_role: _role, ...snapshot }) => snapshot),
    sources: [...new Map(proofs.filter((proof) => proof.owner === "SOURCE").map((proof) => [
      proof.id, { ref: proof.id, version: proof.version, contentHash: proof.contentHash, locator: proof.locator },
    ])).values()],
  };
  const check = (facts: unknown) => checkGoldOwnerFacts(input, scopedRequest, proofs, facts);
  expect(check(ownerFacts)).toEqual({ status: "TECHNICAL_MATCH", formalEligibility: false });
  expect(check({ ...ownerFacts, scene: { ...ownerFacts.scene, productionMembers: [] } }))
    .toMatchObject({ error: "CORPUS_MISMATCH" });
  expect(check({ ...ownerFacts, knowledge: ownerFacts.knowledge.map((snapshot, i) =>
    i === 0 ? { ...snapshot, knowledge_review_state_at_snapshot: "NEEDS_REVIEW" } : snapshot) }))
    .toMatchObject({ error: "KNOWLEDGE_REFERENCE_MISMATCH" });
  expect(check({ ...ownerFacts, sources: ownerFacts.sources.map((source) => ({ ...source, locator: "different" })) }))
    .toMatchObject({ error: "REFERENCE_INVALID" });
});
