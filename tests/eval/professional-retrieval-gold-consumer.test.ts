import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  projectGoldEvaluationInput,
  readGoldRelease,
  readSyntheticGoldForTechnicalTest,
  revalidateGoldRelease,
} from "../../scripts/validate-professional-retrieval-gold.mjs";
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
      const { manifest, cases, corpusManifest, reviewBindings } = fixture({ marker });
      for (const [name, value] of Object.entries({ manifest, cases, "corpus-manifest": corpusManifest, "review-bindings": reviewBindings })) {
        writeFileSync(join(directory, name + ".json"), JSON.stringify(value));
      }
    }
    const releaseCommitOid = commit();
    const { manifest } = fixture({ marker: null });
    const request = {
      repository, releaseCommitOid, datasetVersion: version, datasetName: manifest.dataset_name,
      manifestHash: manifest.manifest_hash, corpusManifestVersion: manifest.corpus_manifest_version,
      corpusManifestHash: manifest.corpus_manifest_hash,
    };
    const read = readGoldRelease(request);
    expect(read.status).toBe("STRUCTURE_ONLY");
    if (read.status !== "STRUCTURE_ONLY") throw new Error(read.error);
    const projection = projectGoldEvaluationInput(read);
    expect(projection).toMatchObject({
      status: "PROJECTED", scope: "HISTORICAL", formalEligibility: false,
      cases: [{ case_id: "git-case", expected_empty: true }], members: [],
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
  } finally {
    rmSync(repository, { recursive: true, force: true });
  }
});
