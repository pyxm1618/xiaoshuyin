import { hashGoldPayload } from "../../packages/contracts/src/professional-retrieval-gold.ts";

export const version = "s18-test.1";
export const timestamp = "2026-01-01T00:00:00Z";

export function fixture({
  marker = "SYNTHETIC", lifecycle = "RELEASED", datasetVersion = version,
  predecessorVersion, releasedAt = timestamp,
}: {
  marker?: string | null;
  lifecycle?: string;
  datasetVersion?: string;
  predecessorVersion?: string;
  releasedAt?: string;
} = {}) {
  const identity = { dataset_name: "git-fixture", dataset_version: datasetVersion };
  const context = { scene_id: "SYNTHETIC_SCENE", package_version: "v1" };
  const locale = "zh-CN";
  const corpus = { ...context, corpus_manifest_version: "synthetic.1", members: [] };
  const corpusManifest = { ...corpus, corpus_manifest_hash: hashGoldPayload(corpus) };
  const entry = {
    case_id: "git-case", dataset_version: datasetVersion, locale, query_text: "合成查询",
    query_origin_type: "PROFESSIONALLY_AUTHORED_SYNTHETIC", scenario: "git-structure",
    context, hard_filter_expectations: [], expected_relevant: [], forbidden_results: [],
    label_state: "RESOLVED", expected_empty: true, evaluation_dimensions: ["expected-empty"],
    rationale: "合成", requirement_refs: ["S18-A03"], professional_approval_binding_id: "git-binding",
  };
  const cases = [{ ...entry, case_hash: hashGoldPayload(entry) }];
  const caseHashes = { [entry.case_id]: hashGoldPayload(entry) };
  const binding = {
    ...identity, ...context, binding_id: entry.professional_approval_binding_id,
    real_staff_assignment_ref: "synthetic-staff", capability: "PROFESSIONAL_REVIEW",
    reviewer_identity_ref: "synthetic-reviewer", qualification_ref: "synthetic-qualification",
    qualification_scope: "synthetic", approval_scope: "synthetic", case_hashes: caseHashes,
    corpus_manifest_hash: corpusManifest.corpus_manifest_hash, source_refs: ["synthetic-source"],
    reviewed_at: timestamp, approval_status: "APPROVED", effective_ref: "synthetic-effective",
  };
  const reviewBindings = [{ ...binding, binding_hash: hashGoldPayload(binding) }];
  const manifest = {
    ...identity, ...(marker === null ? {} : { fixture_kind: marker }), locale, schema_version: "1",
    lifecycle_status_at_release: lifecycle, review_state: "CURRENT", validity: "VALID",
    corpus_manifest_version: corpus.corpus_manifest_version, corpus_manifest_hash: corpusManifest.corpus_manifest_hash,
    case_ids: [entry.case_id], case_hashes: caseHashes, review_bindings_hash: hashGoldPayload(reviewBindings),
    professional_approval_binding_hash: hashGoldPayload(binding), created_at: timestamp, released_at: releasedAt,
    ...(predecessorVersion ? { predecessor_dataset_version: predecessorVersion } : {}),
  };
  return { manifest: { ...manifest, manifest_hash: hashGoldPayload(manifest) }, corpusManifest, cases, reviewBindings };
}
