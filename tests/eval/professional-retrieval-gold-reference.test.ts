import { fixture } from "./professional-retrieval-gold-fixtures";
import { expect, test } from "vitest";
import {
  checkGoldAuthorityEvidence,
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
