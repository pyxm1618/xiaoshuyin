import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  checkTechnicalGoldAuthority,
  inspectGoldReleaseHistory,
  projectGoldEvaluationInput,
  readGoldRelease,
  readSyntheticGoldForTechnicalTest,
  revalidateGoldRelease,
} from "../../scripts/validate-professional-retrieval-gold.mjs";
import { assessGoldDependencyImpact, hashGoldPayload, type GoldImpactObservation } from "../../packages/contracts/src/professional-retrieval-gold.ts";
import { fixture, version } from "./professional-retrieval-gold-fixtures.ts";

test("imports the owner interface and projects only results created by the reader", () => {
  const repository = mkdtempSync(join(tmpdir(), "gold-consumer-"));
  try {
    const git = (...args: string[]) => execFileSync("git", ["-C", repository, ...args], { encoding: "utf8" }).trim();
    const commit = () => {
      git("add", ".");
      git("-c", "user.name=Technical", "-c", "user.email=technical@example.invalid",
        "-c", "commit.gpgsign=false", "commit", "-qm", "Isolated fixture");
      return git("rev-parse", "HEAD");
    };
    git("init", "-q");
    writeFileSync(join(repository, "README"), "isolated technical fixture");
    const historyStartOid = commit();
    const root = join(repository, "eval/professional-retrieval");
    for (const [kind, marker] of [["releases", null], ["synthetic/validator-self-test", "SYNTHETIC"]] as const) {
      const directory = join(root, kind, version);
      mkdirSync(directory, { recursive: true });
      const { manifest, cases, corpusManifest, reviewBindings } = fixture({ marker, caseScopedMember: true });
      for (const [name, value] of Object.entries({ manifest, cases, "corpus-manifest": corpusManifest, "review-bindings": reviewBindings })) {
        writeFileSync(join(directory, name + ".json"), JSON.stringify(value));
      }
    }
    const releaseCommitOid = commit();
    const { manifest } = fixture({ marker: null, caseScopedMember: true });
    const request = {
      repository, releaseCommitOid, datasetVersion: version, datasetName: manifest.dataset_name,
      manifestHash: manifest.manifest_hash, corpusManifestVersion: manifest.corpus_manifest_version,
      corpusManifestHash: manifest.corpus_manifest_hash,
    };
    const read = readGoldRelease(request);
    expect(read.status).toBe("STRUCTURE_ONLY");
    if (read.status !== "STRUCTURE_ONLY") throw new Error(read.error);
    expect(checkTechnicalGoldAuthority(read, {
      request: { releaseCommitOid: "a".repeat(40) },
      resolution: [], references: [], ownerFacts: {}, approvals: [],
    })).toMatchObject({ status: "BLOCKED", error: "RELEASE_IDENTITY_MISMATCH", formalEligibility: false });
    let providerCalled = false;
    const injected = {
      ...request, approved: true, formalEligibility: true,
      resolver: () => {
        providerCalled = true;
        return { status: "RESOLVED_FACT", approved: true };
      },
    };
    expect(readGoldRelease(injected)).toMatchObject({
      formalEligibility: false, authorityError: "AUTHORITY_UNAVAILABLE",
    });
    expect(providerCalled).toBe(false);
    const projection = projectGoldEvaluationInput(read);
    expect(projection).toMatchObject({
      status: "PROJECTED", scope: "STRUCTURE_ONLY", formalEligibility: false,
      cases: [
        { case_id: "git-case", expected_empty: false, expected_relevant: [{ gain: 2 }] },
        { case_id: "git-case-unaffected", expected_empty: true },
      ],
      members: [{ knowledge_id: "isolated-case-member" }],
      professionalApprovalBindingHash: manifest.professional_approval_binding_hash,
    });
    expect(projectGoldEvaluationInput(read)).toEqual(projection);
    expect(projectGoldEvaluationInput({ ...read })).toMatchObject({ error: "UNVERIFIED_READ_RESULT" });
    expect(projectGoldEvaluationInput(readSyntheticGoldForTechnicalTest({ repository, commitOid: releaseCommitOid, datasetVersion: version })))
      .toMatchObject({ scope: "TECHNICAL_ONLY", formalEligibility: false });
    expect(readGoldRelease({ ...request, corpusManifestVersion: "wrong" }))
      .toMatchObject({ error: "RELEASE_IDENTITY_MISMATCH" });
    expect(revalidateGoldRelease({ ...request, observation: { commitOid: releaseCommitOid, historyStartOid } }, read))
      .toMatchObject({ status: "BLOCKED", formalEligibility: false, error: "CURRENT_OBSERVATION_UNAVAILABLE" });
    const historical = inspectGoldReleaseHistory(request, { commitOid: releaseCommitOid, historyStartOid });
    if (historical.status !== "STRUCTURE_ONLY") throw new Error(historical.error);
    const state = {
      release: { lifecycle: "RELEASED", review: "CURRENT", validity: "VALID" },
      current: { lifecycle: "UNAVAILABLE", review: "UNAVAILABLE", validity: "UNAVAILABLE" },
    };
    expect(projectGoldEvaluationInput(historical)).toMatchObject({ scope: "HISTORICAL", formalEligibility: false, state });
    expect(checkTechnicalGoldAuthority(historical, {
      request: { releaseCommitOid, observationId: "a".repeat(40) },
      resolution: [], references: [], ownerFacts: {}, approvals: [],
    })).toMatchObject({ error: "OBSERVATION_IDENTITY_MISMATCH", formalEligibility: false });
    writeFileSync(join(repository, "README"), "new technical observation");
    const observationCommitOid = commit();
    if (projection.status !== "PROJECTED" || projection.referenceInventory?.status !== "MECHANICAL_ONLY") {
      throw new Error("Expected exact reference inventory");
    }
    const dependenciesByReference = new Map<string, GoldImpactObservation["dependencies"][number]>();
    for (const { owner, type, id, caseId } of projection.referenceInventory.references) {
      const key = JSON.stringify([owner, type, id]);
      const dependency = dependenciesByReference.get(key) ?? {
        dependency: { owner, type, id, version: "1", hash: hashGoldPayload("technical-before"),
          scopeHash: hashGoldPayload("technical-scope"), status: "VALID", effective_until: null },
        release_level: false, case_ids: [],
      };
      if (caseId === null) dependency.release_level = true;
      else dependency.case_ids.push(caseId);
      dependenciesByReference.set(key, dependency);
    }
    const before: GoldImpactObservation = {
      identity: {
        dataset_name: request.datasetName, dataset_version: request.datasetVersion,
        release_commit_oid: releaseCommitOid, manifest_hash: request.manifestHash,
      },
      observation_id: releaseCommitOid, observed_at: "2026-01-01T00:00:00Z",
      environment: "isolated", purpose: "technical", case_ids: manifest.case_ids,
      dependencies: [...dependenciesByReference.values()],
    };
    const observed: GoldImpactObservation = {
      ...before, observation_id: observationCommitOid, observed_at: "2026-01-02T00:00:00Z",
      dependencies: before.dependencies.map((entry) => ({
        ...entry, dependency: { ...entry.dependency, status: entry.dependency.owner === "PRIVACY" ? "INVALID" : "VALID" },
      })),
    };
    const comparison = {
      ...request, observation: { commitOid: observationCommitOid, historyStartOid },
      technicalComparison: { before, observed },
    };
    expect(revalidateGoldRelease(comparison, historical)).toMatchObject({
      status: "BLOCKED", formalEligibility: false,
      impact: {
        status: "INVALID", error: "DEPENDENCY_INVALID", releaseLevelImpact: true,
        affectedCaseIds: manifest.case_ids, unchangedCaseIds: [],
      },
    });
    for (const isAffected of [
      (dependency: GoldImpactObservation["dependencies"][number]["dependency"]) => dependency.owner === "KNOWLEDGE",
      (dependency: GoldImpactObservation["dependencies"][number]["dependency"]) =>
        dependency.owner === "QUALIFICATION" && dependency.id === "synthetic-qualification",
      (dependency: GoldImpactObservation["dependencies"][number]["dependency"]) =>
        dependency.owner === "STAFF" && dependency.id === "synthetic-reviewer",
    ]) {
      const localFailure: GoldImpactObservation = {
        ...observed,
        dependencies: before.dependencies.map((entry) => ({
          ...entry, dependency: { ...entry.dependency,
            status: isAffected(entry.dependency) ? "INVALID" : "VALID" },
        })),
      };
      expect(revalidateGoldRelease({
        ...comparison, technicalComparison: { before, observed: localFailure },
      }, historical)).toMatchObject({
        status: "BLOCKED", formalEligibility: false,
        impact: { status: "INVALID", releaseLevelImpact: true,
          affectedCaseIds: ["git-case"], unchangedCaseIds: ["git-case-unaffected"] },
      });
    }
    expect(revalidateGoldRelease(comparison, { ...historical }))
      .toMatchObject({ error: "RELEASE_IDENTITY_MISMATCH" });
    expect(revalidateGoldRelease({
      ...comparison,
      technicalComparison: { before, observed: { ...observed, case_ids: ["wrong-case"] } },
    }, historical)).toMatchObject({
      status: "BLOCKED", formalEligibility: false, comparisonError: "OBSERVATION_IDENTITY_MISMATCH",
      impact: undefined,
    });
    expect(revalidateGoldRelease({
      ...comparison,
      technicalComparison: { before, observed: { ...observed, observed_at: before.observed_at } },
    }, historical)).toMatchObject({
      status: "BLOCKED", formalEligibility: false, impact: { error: "CURRENT_OBSERVATION_STALE" },
    });
    for (const hideRequired of [true, false]) {
      const incomplete = (snapshot: GoldImpactObservation): GoldImpactObservation => ({
        ...snapshot,
        dependencies: hideRequired ? snapshot.dependencies.filter((entry) => entry.dependency.owner !== "PRIVACY") :
          snapshot.dependencies.map((entry) => entry.dependency.owner === "PRIVACY" ?
            { ...entry, release_level: false, case_ids: [] } : entry),
      });
      expect(revalidateGoldRelease({
        ...comparison, technicalComparison: { before: incomplete(before), observed: incomplete(observed) },
      }, historical)).toMatchObject({
        status: "BLOCKED", comparisonError: "OBSERVATION_DEPENDENCIES_INCOMPLETE",
        impact: undefined, formalEligibility: false,
      });
    }
    const impact = assessGoldDependencyImpact(before, observed);
    if (impact.status !== "INVALID") throw new Error("Expected isolated dependency failure");
    const event = {
      ...before.identity, schema_version: "1", event_id: "isolated-permanent-invalid",
      previous_event_hash: null, recorded_at: observed.observed_at, changed_dependencies: impact.changes,
      affected_case_ids: impact.affectedCaseIds, release_level_impact: impact.releaseLevelImpact,
      before_dependency_set_hash: impact.beforeDependencySetHash,
      observed_dependency_set_hash: impact.observedDependencySetHash,
      decision: "PERMANENT_INVALID", review_evidence_ref: "isolated-review-evidence",
      approval_binding_ref: "isolated-binding", approval_proof_ref: "isolated-proof",
      approval_proof_hash: hashGoldPayload("isolated-proof"),
    };
    const eventDirectory = join(root, "revalidations", version);
    mkdirSync(eventDirectory, { recursive: true });
    const eventHash = hashGoldPayload(event);
    writeFileSync(join(eventDirectory, event.event_id + ".json"), JSON.stringify({ ...event, event_hash: eventHash }));
    const eventCommit = commit();
    const reviewResult = revalidateGoldRelease({
      ...comparison, observation: { commitOid: eventCommit, historyStartOid },
      technicalComparison: { before, observed: { ...observed, observation_id: eventCommit } },
    }, historical);
    expect(reviewResult).toMatchObject({
      status: "BLOCKED", formalEligibility: false,
      technicalReview: { eventHash, status: "MECHANICAL_ONLY", lifecycle: "RELEASED",
        review: "NEEDS_REVIEW", validity: "INVALID", formalEligibility: false },
      historicalRead: { releaseCommitOid, observationCommitOid: eventCommit },
      state,
    });
    expect(reviewResult).not.toHaveProperty("current_revalidation_evidence_hash");
  } finally {
    rmSync(repository, { recursive: true, force: true });
  }
});
