import { expect, test } from "vitest";
import {
  checkGoldAuthorityEvidence,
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
