import { createHash } from "node:crypto";
import { z } from "zod";

const text = z.string().min(1).refine((value) => value.trim() === value && value.length > 0);
const exactId = text.refine((value) => !/(?:^|[/:@])(?:latest|current)$/i.test(value));
export const goldDatasetVersion = exactId.regex(/^[a-z0-9][a-z0-9._-]*$/i);
export const goldFixtureKind = z.literal("SYNTHETIC");
const digest = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const knowledgeDigest = z.string().regex(/^[0-9a-f]{64}$/);
const timestamp = z.iso.datetime({ offset: true });
const refs = z.array(exactId).min(1);
const caseHashes = z.record(exactId, digest);
const scenePackage = { scene_id: exactId, package_version: goldDatasetVersion };

export const goldManifestSchema = z.strictObject({
  fixture_kind: goldFixtureKind,
  dataset_name: exactId,
  dataset_version: goldDatasetVersion,
  schema_version: goldDatasetVersion,
  locale: text,
  lifecycle_status_at_release: z.enum(["DRAFT", "RELEASED", "RETIRED"]),
  review_state: z.enum(["CURRENT", "NEEDS_REVIEW"]),
  validity: z.enum(["VALID", "INVALID"]),
  corpus_manifest_version: goldDatasetVersion,
  corpus_manifest_hash: digest,
  case_ids: refs,
  case_hashes: caseHashes,
  review_bindings_hash: digest,
  professional_approval_binding_hash: digest,
  predecessor_dataset_version: goldDatasetVersion.optional(),
  created_at: timestamp,
  released_at: timestamp.optional(),
  manifest_hash: digest,
});

const knowledgeReference = {
  knowledge_id: exactId,
  knowledge_version: z.string().regex(/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/),
  knowledge_content_hash: knowledgeDigest,
  source_set_hash: knowledgeDigest,
};

// Snapshot vocabularies mirror Slice 17; this contract never loads runtime Knowledge.
const corpusMember = z.strictObject({
  ...knowledgeReference,
  ...scenePackage,
  knowledge_lifecycle_state_at_snapshot: z.enum(["CANDIDATE", "PUBLISHED", "SUPERSEDED", "RETIRED", "EXPIRED"]),
  knowledge_review_state_at_snapshot: z.enum(["PENDING", "CURRENT", "NEEDS_REVIEW"]),
  knowledge_validity_state_at_snapshot: z.enum(["UNKNOWN", "VALID", "INVALID"]),
  production_eligible_at_snapshot: z.boolean(),
  source_provenance_ref: exactId.optional(),
  fixture_role: z.enum(["PRODUCTION_MEMBER", "NEGATIVE_FILTER_FIXTURE"]),
});

export const goldCorpusManifestSchema = z.strictObject({
  corpus_manifest_version: goldDatasetVersion,
  ...scenePackage,
  members: z.array(corpusMember),
  corpus_manifest_hash: digest,
});

const hardFilterExpectation = z.strictObject({
  dimension: z.enum([
    "SCENE", "STAGE", "AGE_OR_DEVELOPMENT", "PACKAGE_VERSION", "LIFECYCLE",
    "APPLICABILITY", "EXCLUSION_OR_CONTRAINDICATION", "RISK_COMPATIBILITY",
  ]),
  expected_behavior: z.enum(["ALLOW", "EXCLUDE", "EXPECT_EMPTY"]),
  authority_refs: refs,
  rationale: text,
});

const forbiddenReason = z.enum([
  "WRONG_SCENE", "WRONG_STAGE", "WRONG_AGE_OR_DEVELOPMENT", "INAPPLICABLE",
  "EXCLUSION_OR_CONTRAINDICATION", "WRONG_PACKAGE_OR_VERSION", "NOT_PUBLISHED",
  "RETIRED", "SOURCE_OR_STATUS_INVALID", "SEMANTIC_NEGATION_OR_OPPOSITE",
]);

export const goldCasesSchema = z.array(z.strictObject({
  case_id: exactId,
  dataset_version: goldDatasetVersion,
  locale: text,
  query_text: text,
  query_origin_type: z.enum([
    "PROFESSIONALLY_AUTHORED_SYNTHETIC", "PROFESSIONALLY_REVIEWED_SYNTHETIC_PARAPHRASE",
    "PROFESSIONALLY_AUTHORED_TERMINOLOGY_OR_NEGATION",
  ]),
  scenario: text,
  context: z.strictObject({
    ...scenePackage,
    stage_id: exactId.optional(),
    age_or_development_ref: exactId.optional(),
    applicability_refs: refs.optional(),
    exclusion_refs: refs.optional(),
    lifecycle_expectation: corpusMember.shape.knowledge_lifecycle_state_at_snapshot.optional(),
  }),
  hard_filter_expectations: z.array(hardFilterExpectation),
  expected_relevant: z.array(z.strictObject({
    ...knowledgeReference,
    relevance: z.enum(["PRIMARY", "SUPPORTING"]),
    label_rationale: text,
  })),
  forbidden_results: z.array(z.strictObject({
    ...knowledgeReference, reasons: z.array(forbiddenReason).min(1), authority_refs: refs,
  })),
  expected_empty: z.boolean(),
  label_state: z.enum(["RESOLVED", "UNRESOLVED"]),
  evaluation_dimensions: refs,
  rationale: text,
  requirement_refs: refs,
  professional_approval_binding_id: exactId,
  case_hash: digest,
})).min(1);

const reviewBinding = z.strictObject({
  binding_id: exactId,
  dataset_name: exactId,
  dataset_version: goldDatasetVersion,
  ...scenePackage,
  real_staff_assignment_ref: exactId,
  capability: z.literal("PROFESSIONAL_REVIEW"),
  reviewer_identity_ref: exactId,
  qualification_ref: exactId,
  qualification_scope: text,
  approval_scope: text,
  case_hashes: caseHashes,
  corpus_manifest_hash: digest,
  source_refs: refs,
  reviewed_at: timestamp,
  approval_status: z.literal("APPROVED"),
  effective_ref: exactId.optional(),
  effective_from: timestamp.optional(),
  effective_until: timestamp.optional(),
  binding_hash: digest,
}).refine((binding) => {
  if (binding.effective_until && (!binding.effective_from ||
    Date.parse(binding.effective_until) <= Date.parse(binding.effective_from))) return false;
  return binding.effective_ref !== undefined || binding.effective_from !== undefined;
});

export const goldReviewBindingsSchema = z.array(reviewBinding).min(1);

const artifactsSchema = z.strictObject({
  manifest: goldManifestSchema,
  corpusManifest: goldCorpusManifestSchema,
  cases: goldCasesSchema,
  reviewBindings: goldReviewBindingsSchema,
});

export function canonicalJsonV1(value: unknown): string {
  return encodeCanonical(value, new Set());
}

function encodeCanonical(value: unknown, ancestors: Set<object>): string {
  if (value === null || typeof value === "string" || typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))) return JSON.stringify(value);

  if (typeof value !== "object" || ancestors.has(value)) throw new TypeError("Expected a JSON value");
  ancestors.add(value);
  try {
    const keys = Object.keys(value);
    if (Array.isArray(value)) {
      if (keys.length !== value.length || Reflect.ownKeys(value).length !== value.length + 1 ||
          !keys.every((key, index) => key === String(index))) throw new TypeError("Expected a dense JSON array");
      return "[" + keys.map((key) => encodeCanonical(ownJsonValue(value, key), ancestors)).join(",") + "]";
    }
    if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
      throw new TypeError("Expected a JSON object");
    }
    if (keys.length !== Reflect.ownKeys(value).length) throw new TypeError("Expected JSON object keys");
    return "{" + keys.sort().map((key) =>
      JSON.stringify(key) + ":" + encodeCanonical(ownJsonValue(value, key), ancestors)).join(",") + "}";
  } finally {
    ancestors.delete(value);
  }
}

function ownJsonValue(value: object, key: string): unknown {
  const property = Object.getOwnPropertyDescriptor(value, key);
  if (!property || !("value" in property)) throw new TypeError("Expected a JSON data property");
  return property.value;
}

export function hashGoldPayload(payload: unknown): string {
  return "sha256:" + createHash("sha256").update(canonicalJsonV1(payload), "utf8").digest("hex");
}

function hasSelfHash<Key extends string>(value: Record<Key, string>, key: Key): boolean {
  const { [key]: digest, ...payload } = value;
  return hashGoldPayload(payload) === digest;
}

function invalid(error: string) {
  return { status: "STRUCTURE_INVALID", error } as const;
}

type KnowledgeReference = z.infer<typeof corpusMember>;
type KnowledgeIdentity = Pick<KnowledgeReference, keyof typeof knowledgeReference>;
type Case = z.infer<typeof goldCasesSchema>[number];

function knowledgeKey(ref: KnowledgeIdentity): string {
  return JSON.stringify([ref.knowledge_id, ref.knowledge_version]);
}

function samePackage(left: { scene_id: string; package_version: string }, right: typeof left): boolean {
  return left.scene_id === right.scene_id && left.package_version === right.package_version;
}

function isPublishedAndValid(member: KnowledgeReference): boolean {
  return member.knowledge_lifecycle_state_at_snapshot === "PUBLISHED" &&
    member.knowledge_review_state_at_snapshot === "CURRENT" &&
    member.knowledge_validity_state_at_snapshot === "VALID";
}

function exactMember(ref: KnowledgeIdentity, members: Map<string, KnowledgeReference>) {
  const member = members.get(knowledgeKey(ref));
  return member?.knowledge_content_hash === ref.knowledge_content_hash &&
    member.source_set_hash === ref.source_set_hash ? member : undefined;
}

function checkLabels(entry: Case, members: Map<string, KnowledgeReference>, releaseShape: boolean): string | undefined {
  if ((releaseShape && entry.label_state !== "RESOLVED") ||
      (entry.expected_empty && (entry.label_state !== "RESOLVED" || entry.expected_relevant.length !== 0))) {
    return "LABEL_CONTRADICTION";
  }
  const seen = new Set<string>();
  for (const ref of entry.expected_relevant) {
    const key = knowledgeKey(ref);
    if (seen.has(key)) return "DUPLICATE_KNOWLEDGE_REFERENCE";
    seen.add(key);
    const member = exactMember(ref, members);
    if (!member) return "KNOWLEDGE_REFERENCE_MISMATCH";
    if (entry.label_state !== "RESOLVED" || !isPublishedAndValid(member) ||
        member.fixture_role !== "PRODUCTION_MEMBER" || !member.production_eligible_at_snapshot) {
      return "INELIGIBLE_POSITIVE";
    }
  }
  for (const ref of entry.forbidden_results) {
    const key = knowledgeKey(ref);
    if (seen.has(key)) return "DUPLICATE_OR_OVERLAPPING_KNOWLEDGE_REFERENCE";
    seen.add(key);
    if (!exactMember(ref, members)) return "KNOWLEDGE_REFERENCE_MISMATCH";
  }
}

export function validateGoldDataset(input: unknown, expectedDatasetVersion?: string) {
  let canonicalInput: string;
  try {
    canonicalInput = canonicalJsonV1(input);
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) return invalid("INVALID_ARTIFACT_JSON");
    throw error;
  }
  const parsed = artifactsSchema.safeParse(input);
  if (!parsed.success || canonicalJsonV1(parsed.data) !== canonicalInput) return invalid("INVALID_ARTIFACT_SCHEMA");
  const { manifest, corpusManifest, cases, reviewBindings } = parsed.data;
  const releaseShape = manifest.lifecycle_status_at_release !== "DRAFT";

  if ((expectedDatasetVersion !== undefined && manifest.dataset_version !== expectedDatasetVersion) ||
      manifest.predecessor_dataset_version === manifest.dataset_version ||
      manifest.corpus_manifest_version !== corpusManifest.corpus_manifest_version ||
      (releaseShape && !manifest.released_at) ||
      (manifest.released_at && Date.parse(manifest.released_at) < Date.parse(manifest.created_at))) {
    return invalid("MANIFEST_IDENTITY_MISMATCH");
  }

  if (!hasSelfHash(manifest, "manifest_hash") || !hasSelfHash(corpusManifest, "corpus_manifest_hash") ||
      manifest.corpus_manifest_hash !== corpusManifest.corpus_manifest_hash ||
      manifest.review_bindings_hash !== hashGoldPayload(reviewBindings)) {
    return invalid("ARTIFACT_HASH_MISMATCH");
  }

  const members = new Map<string, KnowledgeReference>();
  for (const member of corpusManifest.members) {
    const key = knowledgeKey(member);
    if (members.has(key)) return invalid("DUPLICATE_CORPUS_MEMBER");
    const production = member.fixture_role === "PRODUCTION_MEMBER";
    if ((production && (member.knowledge_lifecycle_state_at_snapshot !== "PUBLISHED" ||
        !samePackage(member, corpusManifest))) ||
        (member.production_eligible_at_snapshot && (!production || !isPublishedAndValid(member)))) {
      return invalid("CORPUS_MEMBER_CONTRADICTION");
    }
    members.set(key, member);
  }

  const casesById = new Map<string, Case>();
  for (const entry of cases) {
    if (casesById.has(entry.case_id)) return invalid("DUPLICATE_CASE");
    if (entry.dataset_version !== manifest.dataset_version || entry.locale !== manifest.locale ||
        !samePackage(entry.context, corpusManifest)) return invalid("CASE_IDENTITY_MISMATCH");
    if (!hasSelfHash(entry, "case_hash") ||
        !Object.hasOwn(manifest.case_hashes, entry.case_id) ||
        manifest.case_hashes[entry.case_id] !== entry.case_hash) return invalid("CASE_HASH_MISMATCH");
    const labelError = checkLabels(entry, members, releaseShape);
    if (labelError) return invalid(labelError);
    casesById.set(entry.case_id, entry);
  }
  if (Object.keys(manifest.case_hashes).length !== cases.length ||
      new Set(manifest.case_ids).size !== cases.length ||
      manifest.case_ids.length !== cases.length ||
      !manifest.case_ids.every((caseId) => casesById.has(caseId))) return invalid("CASE_INDEX_MISMATCH");

  const bindingIds = new Set<string>();
  const approvedCases = new Set<string>();
  for (const binding of reviewBindings) {
    if (bindingIds.has(binding.binding_id) || binding.dataset_name !== manifest.dataset_name ||
        binding.dataset_version !== manifest.dataset_version || !samePackage(binding, corpusManifest) ||
        binding.corpus_manifest_hash !== corpusManifest.corpus_manifest_hash ||
        !hasSelfHash(binding, "binding_hash")) return invalid("APPROVAL_BINDING_MISMATCH");

    const approvedHashes = Object.entries(binding.case_hashes);
    if (approvedHashes.length === 0) return invalid("APPROVAL_CASE_MISMATCH");
    for (const [caseId, hash] of approvedHashes) {
      const entry = casesById.get(caseId);
      if (entry?.case_hash !== hash || entry.professional_approval_binding_id !== binding.binding_id) {
        return invalid("APPROVAL_CASE_MISMATCH");
      }
      approvedCases.add(caseId);
    }
    bindingIds.add(binding.binding_id);
  }
  const bindingHashes = reviewBindings.map((binding) => binding.binding_hash);
  // A single binding keeps its own identity; a group binds the hashes in file order.
  const approvalHash = bindingHashes.length === 1 ? bindingHashes[0] : hashGoldPayload(bindingHashes);
  if (approvedCases.size !== cases.length || manifest.professional_approval_binding_hash !== approvalHash) {
    return invalid("APPROVAL_BINDING_MISMATCH");
  }

  return {
    status: "STRUCTURE_ONLY",
    authorityStatus: "UNAVAILABLE",
    datasetVersion: manifest.dataset_version,
    manifestHash: manifest.manifest_hash,
    corpusManifestHash: corpusManifest.corpus_manifest_hash,
    caseHashes: manifest.case_hashes,
    reviewBindingsHash: manifest.review_bindings_hash,
  } as const;
}
