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

const formalArtifactsSchema = artifactsSchema.extend({
  manifest: goldManifestSchema.omit({ fixture_kind: true }).extend({
    schema_version: z.literal("1"),
    lifecycle_status_at_release: z.literal("RELEASED"),
    released_at: timestamp,
  }),
});

export function validateGoldDataset(input: unknown, expectedDatasetVersion?: string) {
  return validateGoldStructure(input, expectedDatasetVersion, false);
}

export function validateFormalGoldCandidate(input: unknown, expectedDatasetVersion?: string) {
  const privacy = checkGoldPrivacy(input);
  if (privacy.status === "STRUCTURE_INVALID") return privacy;
  return validateGoldStructure(input, expectedDatasetVersion, true);
}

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

function invalid(error: string, reason?: string) {
  return { status: "STRUCTURE_INVALID", error, ...(reason ? { reason } : {}) } as const;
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

function validateGoldStructure(input: unknown, expectedDatasetVersion: string | undefined, formal: boolean) {
  let canonicalInput: string;
  try {
    canonicalInput = canonicalJsonV1(input);
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) return invalid("INVALID_ARTIFACT_JSON");
    throw error;
  }
  const parsed = (formal ? formalArtifactsSchema : artifactsSchema).safeParse(input);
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
    if (formal && entry.label_state !== "RESOLVED") return invalid("LABEL_CONTRADICTION", "UNRESOLVED_LABEL");
    if (formal && (entry.expected_relevant.length === 0) !== entry.expected_empty) {
      return invalid("LABEL_CONTRADICTION", "EXPECTED_EMPTY_CONFLICT");
    }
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

    if (formal && manifest.released_at) {
      const release = Date.parse(manifest.released_at);
      if (Date.parse(binding.reviewed_at) > release ||
          (binding.effective_from && Date.parse(binding.effective_from) > release) ||
          (binding.effective_until && Date.parse(binding.effective_until) <= release)) {
        return invalid("APPROVAL_RELEASE_TIME_MISMATCH");
      }
    }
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

function decimalIdentity(token: string): string {
  const [mantissa = "", exponent = "0"] = token.toLowerCase().split("e");
  const negative = mantissa.startsWith("-");
  const [whole, fraction = ""] = mantissa.replace(/^-/, "").split(".");
  const digits = (whole + fraction).replace(/^0+/, "");
  if (!digits) return "0";
  const significant = digits.replace(/0+$/, "");
  const scale = BigInt(exponent) - BigInt(fraction.length) + BigInt(digits.length - significant.length);
  return (negative ? "-" : "") + significant + "e" + scale;
}

export function parseGoldArtifactJson(bytes: Uint8Array): unknown {
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new SyntaxError("INVALID_ARTIFACT_JSON");
  }

  const tokenPattern = /[\x20\t\r\n]*("(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|true|false|null|[{}\[\],:])/y;
  let cursor = 0;
  const fail = (): never => { throw new SyntaxError("INVALID_ARTIFACT_JSON"); };
  const next = () => {
    tokenPattern.lastIndex = cursor;
    const match = tokenPattern.exec(source);
    if (!match?.[1]) return fail();
    cursor = tokenPattern.lastIndex;
    return match[1];
  };
  function read(token: string, depth: number): unknown {
    if (depth > 128) return fail();
    if (token === "{") {
      const object: Record<string, unknown> = Object.create(null);
      let keyToken = next();
      if (keyToken === "}") return object;
      while (keyToken.startsWith('"')) {
        const key: string = JSON.parse(keyToken);
        if (Object.hasOwn(object, key) || ["__proto__", "prototype", "constructor"].includes(key)) return fail();
        if (next() !== ":") return fail();
        object[key] = read(next(), depth + 1);
        const separator = next();
        if (separator === "}") return object;
        if (separator !== ",") return fail();
        keyToken = next();
      }
      return fail();
    }
    if (token === "[") {
      const array: unknown[] = [];
      let element = next();
      if (element === "]") return array;
      while (true) {
        array.push(read(element, depth + 1));
        const separator = next();
        if (separator === "]") return array;
        if (separator !== ",") return fail();
        element = next();
      }
    }
    if (token.startsWith('"') || token === "true" || token === "false" || token === "null") {
      return JSON.parse(token);
    }
    const number = Number(token);
    if (!Number.isFinite(number) || Object.is(number, -0) ||
        (Number.isInteger(number) && !Number.isSafeInteger(number)) ||
        decimalIdentity(token) !== decimalIdentity(String(number))) return fail();
    return number;
  }

  const artifact = read(next(), 0);
  if (!/^[\x20\t\r\n]*$/.test(source.slice(cursor))) return fail();
  return artifact;
}

export type GoldReleaseReadRequest = {
  repository: string;
  releaseCommitOid: string;
  datasetVersion: string;
  datasetName: string;
  manifestHash: string;
  corpusManifestVersion: string;
  corpusManifestHash: string;
};

export type GoldReadResult = Extract<ReturnType<typeof validateFormalGoldCandidate>, { status: "STRUCTURE_INVALID" }> |
  (Extract<ReturnType<typeof validateFormalGoldCandidate>, { status: "STRUCTURE_ONLY" }> & {
    releaseCommitOid: string;
    artifactIdentities: Record<"manifest" | "corpusManifest" | "cases" | "reviewBindings", {
      objectOid: string;
      rawHash: string;
      semanticHash: string;
    }>;
    formalEligibility: false;
    authorityError: "AUTHORITY_UNAVAILABLE";
  });

const authorityDependency = z.strictObject({
  owner: z.enum(["KNOWLEDGE", "SCENE", "STAFF", "QUALIFICATION", "SOURCE", "POLICY", "PRIVACY", "GOLD"]),
  type: exactId,
  id: exactId,
  version: exactId,
  hash: digest,
  scopeHash: digest,
});

const authorityRequest = z.strictObject({
  releaseCommitOid: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  manifestHash: digest,
  corpusManifestHash: digest,
  inventoryHash: digest,
  datasetName: exactId,
  datasetVersion: goldDatasetVersion,
  environment: exactId,
  purpose: exactId,
  sceneId: exactId,
  packageVersion: goldDatasetVersion,
  observationId: exactId,
  observedAt: timestamp,
  caseHashes,
  reviewBindingsHash: digest,
  dependencies: z.array(authorityDependency).min(1),
});

const authorityEvidence = z.strictObject({
  dependency: authorityDependency,
  requestHash: digest,
  proofId: exactId,
  effectiveRef: exactId,
  observedAt: timestamp,
  effectiveFrom: timestamp,
  expiresAt: timestamp,
  revocationCheckedAt: timestamp,
  status: z.enum(["RESOLVED_FACT", "INVALID", "UNAVAILABLE", "REVOKED"]),
});

export type GoldAuthorityResolutionRequest = z.infer<typeof authorityRequest>;
export type GoldAuthorityEvidence = z.infer<typeof authorityEvidence>;
export type GoldAuthorityResolutionResult =
  | { status: "TECHNICAL_MATCH"; formalEligibility: false }
  | { status: "BLOCKED"; error: string; formalEligibility: false };

const authorityOwners = authorityDependency.shape.owner.options;

function authorityKey(dependency: GoldAuthorityEvidence["dependency"]): string {
  return canonicalJsonV1([dependency.owner, dependency.type, dependency.id, dependency.version]);
}

export function checkGoldAuthorityEvidence(request: unknown, evidence: unknown): GoldAuthorityResolutionResult {
  const blocked = (error: string): GoldAuthorityResolutionResult => ({
    status: "BLOCKED", error, formalEligibility: false,
  });
  let requestJson: string;
  let evidenceJson: string;
  try {
    requestJson = canonicalJsonV1(request);
    evidenceJson = canonicalJsonV1(evidence);
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) return blocked("AUTHORITY_INVALID");
    throw error;
  }
  const parsedRequest = authorityRequest.safeParse(JSON.parse(requestJson));
  const parsedEvidence = z.array(authorityEvidence).safeParse(JSON.parse(evidenceJson));
  if (!parsedRequest.success || !parsedEvidence.success) return blocked("AUTHORITY_INVALID");

  const requestFacts = parsedRequest.data;
  const requestHash = hashGoldPayload(requestFacts);
  const observedAt = Date.parse(requestFacts.observedAt);
  const expected = new Map(requestFacts.dependencies.map((dependency) => [authorityKey(dependency), dependency]));
  if (expected.size !== requestFacts.dependencies.length) return blocked("AUTHORITY_INVALID");
  const owners = new Set(requestFacts.dependencies.map((dependency) => dependency.owner));
  if (!authorityOwners.every((owner) => owners.has(owner))) return blocked("AUTHORITY_UNAVAILABLE");

  const seen = new Set<string>();
  for (const fact of parsedEvidence.data) {
    const key = authorityKey(fact.dependency);
    const dependency = expected.get(key);
    if (!dependency || seen.has(key) || fact.requestHash !== requestHash ||
        dependency.hash !== fact.dependency.hash) return blocked("AUTHORITY_INVALID");
    if (dependency.scopeHash !== fact.dependency.scopeHash) return blocked("QUALIFICATION_SCOPE_MISMATCH");
    if (fact.status === "UNAVAILABLE") return blocked("AUTHORITY_UNAVAILABLE");
    if (fact.status === "REVOKED") return blocked("APPROVAL_STALE");
    if (fact.status !== "RESOLVED_FACT") return blocked("PROFESSIONAL_AUTHORITY_INVALID");
    if (Date.parse(fact.observedAt) !== observedAt || Date.parse(fact.revocationCheckedAt) !== observedAt ||
        Date.parse(fact.effectiveFrom) > observedAt || Date.parse(fact.expiresAt) <= observedAt) {
      return blocked("APPROVAL_STALE");
    }
    seen.add(key);
  }
  if (seen.size !== expected.size) return blocked("AUTHORITY_UNAVAILABLE");
  return { status: "TECHNICAL_MATCH", formalEligibility: false };
}

const releaseIdentity = z.strictObject({
  dataset_name: exactId,
  dataset_version: goldDatasetVersion,
  release_commit_oid: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  manifest_hash: digest,
});

const eventFields = {
  ...releaseIdentity.shape,
  schema_version: z.literal("1"),
  event_id: exactId,
  previous_event_hash: digest.nullable(),
  recorded_at: timestamp,
  event_hash: digest,
};

const retirementEvent = z.strictObject({
  ...eventFields,
  reason: text,
  owner_decision_ref: exactId,
});

const observedDependency = authorityDependency.extend({
  status: z.enum(["VALID", "INVALID", "UNKNOWN"]),
  effective_until: timestamp.nullable(),
});

const revalidationEvent = z.strictObject({
  ...eventFields,
  changed_dependencies: z.array(z.strictObject({
    before: observedDependency,
    observed: observedDependency,
  })).min(1),
  affected_case_ids: z.array(exactId),
  release_level_impact: z.boolean(),
  before_dependency_set_hash: digest,
  observed_dependency_set_hash: digest,
  // Optional for existing field-change events; required to prove elapsed-time-only expiry.
  // These times are bound to the actual comparison by assessGoldRevalidationEvent.
  observation_window: z.strictObject({
    before_observed_at: timestamp,
    observed_at: timestamp,
  }).optional(),
  decision: z.enum(["NO_MATERIAL_IMPACT", "MATERIAL_IMPACT", "PERMANENT_INVALID"]),
  review_evidence_ref: exactId,
  approval_binding_ref: exactId,
  approval_proof_ref: exactId,
  approval_proof_hash: digest,
  successor: releaseIdentity.optional(),
});

function dependencyRelationshipKey(dependency: Pick<z.infer<typeof observedDependency>, "owner" | "type" | "id">) {
  return canonicalJsonV1([dependency.owner, dependency.type, dependency.id]);
}

export function parseGoldHistoryEvent(kind: "retirements" | "revalidations", input: unknown) {
  const result = (kind === "retirements" ? retirementEvent : revalidationEvent).safeParse(input);
  if (!result.success || !hasSelfHash(result.data, "event_hash")) return undefined;
  const event = result.data;
  if ("decision" in event) {
    const window = event.observation_window;
    if (window && (Date.parse(window.before_observed_at) >= Date.parse(window.observed_at) ||
        Date.parse(window.observed_at) > Date.parse(event.recorded_at))) return undefined;
    const sameSet = event.before_dependency_set_hash === event.observed_dependency_set_hash;
    if (new Set(event.affected_case_ids).size !== event.affected_case_ids.length ||
        (!event.affected_case_ids.length && !event.release_level_impact) ||
        (event.decision === "MATERIAL_IMPACT") !== (event.successor !== undefined)) return undefined;
    const changed = new Set<string>();
    for (const { before, observed } of event.changed_dependencies) {
      const key = dependencyRelationshipKey(before);
      const sameFact = canonicalJsonV1(before) === canonicalJsonV1(observed);
      // A no-op becomes a change only when a previously valid fact crosses its
      // existing exclusive expiry boundary. recorded_at alone is not observation evidence.
      const elapsedExpiry = sameFact && window !== undefined && before.status === "VALID" &&
        before.effective_until !== null &&
        Date.parse(window.before_observed_at) < Date.parse(before.effective_until) &&
        Date.parse(before.effective_until) <= Date.parse(window.observed_at);
      if (changed.has(key) || key !== dependencyRelationshipKey(observed) ||
          (sameSet && !sameFact) || (sameFact && !elapsedExpiry) ||
          (event.decision === "NO_MATERIAL_IMPACT" && (observed.status !== "VALID" ||
            (window && observed.effective_until !== null &&
              Date.parse(observed.effective_until) <= Date.parse(window.observed_at))))) return undefined;
      changed.add(key);
    }
  }
  return event;
}

const dependencyScope = z.strictObject({
  dependency: observedDependency,
  case_ids: z.array(exactId),
  release_level: z.boolean(),
});

const impactObservation = z.strictObject({
  identity: releaseIdentity,
  observation_id: exactId,
  observed_at: timestamp,
  environment: exactId,
  purpose: exactId,
  case_ids: refs,
  dependencies: z.array(dependencyScope).min(1),
});

export type GoldImpactObservation = z.infer<typeof impactObservation>;

function indexDependencyScope(observation: GoldImpactObservation) {
  const index = new Map<string, z.infer<typeof dependencyScope>>();
  const cases = new Set(observation.case_ids);
  if (cases.size !== observation.case_ids.length) return undefined;
  for (const entry of observation.dependencies) {
    const key = dependencyRelationshipKey(entry.dependency);
    if (index.has(key) || new Set(entry.case_ids).size !== entry.case_ids.length ||
        entry.case_ids.some((id) => !cases.has(id))) return undefined;
    index.set(key, entry);
  }
  return index;
}

export function assessGoldDependencyImpact(beforeInput: unknown, observedInput: unknown) {
  const unavailable = {
    scope: "TECHNICAL_ONLY", status: "UNAVAILABLE",
    error: "CURRENT_OBSERVATION_UNAVAILABLE", formalEligibility: false,
  } as const;
  const before = impactObservation.safeParse(beforeInput);
  const observed = impactObservation.safeParse(observedInput);
  if (!before.success || !observed.success) return unavailable;
  const left = before.data;
  const right = observed.data;
  if (canonicalJsonV1(left.identity) !== canonicalJsonV1(right.identity) ||
      left.environment !== right.environment || left.purpose !== right.purpose ||
      canonicalJsonV1(left.case_ids) !== canonicalJsonV1(right.case_ids)) return unavailable;
  const observedAt = Date.parse(right.observed_at);
  if (observedAt <= Date.parse(left.observed_at) || right.observation_id === left.observation_id) {
    return { ...unavailable, error: "CURRENT_OBSERVATION_STALE" } as const;
  }

  const expected = indexDependencyScope(left);
  const current = indexDependencyScope(right);
  if (!expected || !current || expected.size !== current.size) return unavailable;

  const affected = new Set<string>();
  let releaseLevelImpact = false;
  let allCaseImpact = false;
  let invalid = false;
  const changes: { before: z.infer<typeof observedDependency>; observed: z.infer<typeof observedDependency> }[] = [];
  for (const [key, prior] of expected) {
    const next = current.get(key);
    if (!next || next.release_level !== prior.release_level ||
        canonicalJsonV1([...next.case_ids].sort()) !== canonicalJsonV1([...prior.case_ids].sort())) return unavailable;
    const oldFact = prior.dependency;
    const newFact = next.dependency;
    const relevant = next.release_level || next.case_ids.length > 0;
    if (!relevant) continue;
    if (oldFact.status === "UNKNOWN" || newFact.status === "UNKNOWN") return unavailable;
    const expired = newFact.effective_until !== null && Date.parse(newFact.effective_until) <= observedAt;
    const unusable = newFact.status === "INVALID" || expired;
    if (!unusable && canonicalJsonV1(oldFact) === canonicalJsonV1(newFact)) continue;
    changes.push({ before: oldFact, observed: newFact });
    releaseLevelImpact ||= next.release_level;
    allCaseImpact ||= next.release_level &&
      (newFact.owner === "SCENE" || newFact.owner === "PRIVACY" ||
        (newFact.owner === "POLICY" && newFact.type === "source-use"));
    invalid ||= unusable;
    for (const id of next.case_ids) affected.add(id);
  }

  return {
    scope: "TECHNICAL_ONLY",
    status: invalid ? "INVALID" : changes.length ? "NEEDS_REVIEW" : "UNCHANGED",
    error: invalid ? "DEPENDENCY_INVALID" : changes.length ? "REVALIDATION_REQUIRED" : undefined,
    formalEligibility: false,
    releaseLevelImpact,
    affectedCaseIds: right.case_ids.filter((id) => allCaseImpact || affected.has(id)),
    unchangedCaseIds: right.case_ids.filter((id) => !allCaseImpact && !affected.has(id)),
    beforeDependencySetHash: hashGoldPayload(left.dependencies),
    observedDependencySetHash: hashGoldPayload(right.dependencies),
    changes,
  } as const;
}

const restrictedField = /^(?:(?:family|minor|child|account|person|customer|patient|user|real_case|private_chat)(?:_?(?:id|name|ref|export|text|transcript|raw))?|email|phone|mobile|address|password|secret|api_?key|access_?token)$/i;
const restrictedText = /(?:[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b(?:1[3-9]\d{9}|\d{3}[-. ]\d{3}[-. ]\d{4})\b|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|Bearer\s+[A-Za-z0-9._~-]{16,}))/i;

export function checkGoldPrivacy(input: unknown) {
  let root: unknown;
  try {
    root = JSON.parse(canonicalJsonV1(input));
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) return invalid("INVALID_ARTIFACT_JSON");
    throw error;
  }
  const pending = [root];
  while (pending.length) {
    const node = pending.pop();
    if (typeof node === "string" && restrictedText.test(node)) return invalid("PRIVACY_GUARD_FAILED");
    if (node === null || typeof node !== "object") continue;
    for (const [key, value] of Object.entries(node)) {
      if (restrictedField.test(key) || restrictedText.test(key)) return invalid("PRIVACY_GUARD_FAILED");
      pending.push(value);
    }
  }
  return { status: "MECHANICAL_ONLY", privacyAttestation: "UNAVAILABLE" } as const;
}

type CoverageContext = {
  entry: Case;
  negative: (reason: z.infer<typeof forbiddenReason>, condition?: (member: KnowledgeReference) => boolean) => boolean;
  filter: (dimension: z.infer<typeof hardFilterExpectation>["dimension"], behavior?: "ALLOW" | "EXCLUDE" | "EXPECT_EMPTY") => boolean;
  sources: boolean;
  primary: number;
  supporting: number;
};

const coverageWitnesses = {
  TERMINOLOGY: ({ entry }: CoverageContext) =>
    entry.query_origin_type === "PROFESSIONALLY_AUTHORED_TERMINOLOGY_OR_NEGATION" && /\p{Script=Han}/u.test(entry.query_text),
  PARAPHRASE: ({ entry, sources }: CoverageContext) =>
    entry.query_origin_type === "PROFESSIONALLY_REVIEWED_SYNTHETIC_PARAPHRASE" && entry.expected_relevant.length > 0 && sources,
  SHORT_AMBIGUOUS: ({ entry }: CoverageContext) => entry.label_state === "RESOLVED",
  NEGATION: ({ negative }: CoverageContext) => negative("SEMANTIC_NEGATION_OR_OPPOSITE"),
  EXCLUSION: ({ entry, negative, filter }: CoverageContext) =>
    !!entry.context.exclusion_refs && negative("EXCLUSION_OR_CONTRAINDICATION") &&
    filter("EXCLUSION_OR_CONTRAINDICATION", "EXCLUDE"),
  AGE_DEVELOPMENT: ({ entry, negative, filter }: CoverageContext) =>
    !!entry.context.age_or_development_ref && negative("WRONG_AGE_OR_DEVELOPMENT") && filter("AGE_OR_DEVELOPMENT", "EXCLUDE"),
  STAGE: ({ entry, negative, filter }: CoverageContext) =>
    !!entry.context.stage_id && negative("WRONG_STAGE") && filter("STAGE", "EXCLUDE"),
  SCENE: ({ entry, negative, filter }: CoverageContext) =>
    negative("WRONG_SCENE", (member) => member.scene_id !== entry.context.scene_id) && filter("SCENE", "EXCLUDE"),
  PACKAGE_VERSION: ({ entry, negative, filter }: CoverageContext) =>
    negative("WRONG_PACKAGE_OR_VERSION", (member) => member.package_version !== entry.context.package_version) &&
    filter("PACKAGE_VERSION", "EXCLUDE"),
  NOT_PUBLISHED: ({ negative }: CoverageContext) =>
    negative("NOT_PUBLISHED", (member) => member.knowledge_lifecycle_state_at_snapshot !== "PUBLISHED"),
  RETIRED: ({ negative }: CoverageContext) =>
    negative("RETIRED", (member) => member.knowledge_lifecycle_state_at_snapshot === "RETIRED"),
  SEMANTIC_WRONG: ({ negative }: CoverageContext) =>
    negative("INAPPLICABLE") || negative("SEMANTIC_NEGATION_OR_OPPOSITE"),
  MULTIPLE_SUPPORTING: ({ supporting }: CoverageContext) => supporting >= 2,
  PRIMARY_SUPPORTING: ({ primary, supporting }: CoverageContext) => primary === 1 && supporting >= 1,
  EXPECTED_EMPTY: ({ entry }: CoverageContext) =>
    entry.label_state === "RESOLVED" && entry.expected_empty && entry.expected_relevant.length === 0,
  SOURCE_FIDELITY: ({ sources }: CoverageContext) => sources,
  EXAMPLE_NOT_RULE: ({ entry, sources }: CoverageContext) =>
    sources && !!entry.context.applicability_refs && !!entry.context.exclusion_refs,
  DIGITAL_USE_LEXICAL_DENSE: ({ entry, sources }: CoverageContext) =>
    sources && entry.context.scene_id === "DIGITAL_USE" &&
    entry.query_origin_type === "PROFESSIONALLY_AUTHORED_TERMINOLOGY_OR_NEGATION",
};

export type GoldCoverageDimension = keyof typeof coverageWitnesses;
export const goldCoverageDimensions = Object.freeze(Object.keys(coverageWitnesses) as GoldCoverageDimension[]);

export function assessGoldCoverage(input: unknown) {
  const structure = validateFormalGoldCandidate(input);
  if (structure.status !== "STRUCTURE_ONLY") return structure;
  const parsed = formalArtifactsSchema.safeParse(input);
  if (!parsed.success) return invalid("INVALID_ARTIFACT_SCHEMA");
  const { cases, corpusManifest, manifest, reviewBindings } = parsed.data;
  const members = new Map(corpusManifest.members.map((member) => [knowledgeKey(member), member]));
  const casesById = new Map(cases.map((entry) => [entry.case_id, entry]));
  const bindingById = new Map(reviewBindings.map((binding) => [binding.binding_id, binding]));
  const dimensions = Object.fromEntries(goldCoverageDimensions.map((dimension) => [dimension, new Array<string>()])) as
    Record<GoldCoverageDimension, string[]>;
  for (const caseId of manifest.case_ids) {
    const entry = casesById.get(caseId);
    if (!entry) return invalid("CASE_INDEX_MISMATCH");
    const references = [...entry.expected_relevant, ...entry.forbidden_results];
    const binding = bindingById.get(entry.professional_approval_binding_id);
    const context: CoverageContext = {
      entry,
      negative: (reason, condition = () => true) => entry.forbidden_results.some((ref) => {
        const member = exactMember(ref, members);
        return !!member && ref.reasons.includes(reason) && condition(member);
      }),
      filter: (dimension, behavior) => entry.hard_filter_expectations.some((expectation) =>
        expectation.dimension === dimension && (!behavior || behavior === expectation.expected_behavior)),
      sources: references.length > 0 && references.every((ref) => {
        const source = exactMember(ref, members)?.source_provenance_ref;
        return source !== undefined && binding?.source_refs.includes(source) === true;
      }),
      primary: entry.expected_relevant.filter((ref) => ref.relevance === "PRIMARY").length,
      supporting: entry.expected_relevant.filter((ref) => ref.relevance === "SUPPORTING").length,
    };
    const seen = new Set<string>();
    for (const dimension of entry.evaluation_dimensions) {
      if (!Object.hasOwn(coverageWitnesses, dimension) || seen.has(dimension) ||
          !coverageWitnesses[dimension as GoldCoverageDimension](context)) return invalid("COVERAGE_WITNESS_INVALID");
      seen.add(dimension);
      dimensions[dimension as GoldCoverageDimension].push(caseId);
    }
  }
  const missing = goldCoverageDimensions.filter((dimension) => !dimensions[dimension].length);
  return {
    status: missing.length ? "COVERAGE_INCOMPLETE" : "MECHANICAL_ONLY",
    dimensions,
    missing,
    formalEligibility: false,
  } as const;
}

export type GoldReadFailure = Extract<GoldReadResult, { status: "STRUCTURE_INVALID" }>;
export type GoldFormalRead = Extract<GoldReadResult, { status: "STRUCTURE_ONLY" }>;
export type GoldTechnicalRead = Extract<ReturnType<typeof validateGoldDataset>, { status: "STRUCTURE_ONLY" }> & {
  commitOid: string;
};
export type GoldHistoricalRead = GoldFormalRead & {
  historyScope: "HISTORICAL";
  historicalEvents: readonly {
    kind: "retirements" | "revalidations";
    eventHash: string;
    commitOid: string;
    decision: "NO_MATERIAL_IMPACT" | "MATERIAL_IMPACT" | "PERMANENT_INVALID" | undefined;
  }[];
  observationCommitOid: string;
  historyStartOid: string;
  currentError: "CURRENT_OBSERVATION_UNAVAILABLE";
};
export type GoldHistoryObservation = { commitOid: string; historyStartOid: string };
export type GoldEvaluationState = {
  release: {
    lifecycle: z.infer<typeof goldManifestSchema>["lifecycle_status_at_release"];
    review: z.infer<typeof goldManifestSchema>["review_state"];
    validity: z.infer<typeof goldManifestSchema>["validity"];
  };
  current: { lifecycle: "UNAVAILABLE"; review: "UNAVAILABLE"; validity: "UNAVAILABLE" };
};

export type GoldEvaluationProjection = {
  status: "PROJECTED";
  scope: "STRUCTURE_ONLY" | "HISTORICAL" | "TECHNICAL_ONLY";
  formalEligibility: false;
  identity: GoldFormalRead | GoldTechnicalRead | GoldHistoricalRead;
  datasetName: string;
  state: GoldEvaluationState;
  corpusManifestVersion: string;
  sceneId: string;
  packageVersion: string;
  members: readonly KnowledgeReference[];
  cases: readonly (Omit<Case, "expected_relevant"> & {
    expected_relevant: readonly (Case["expected_relevant"][number] & { gain: 1 | 2 })[];
  })[];
  coverage: ReturnType<typeof assessGoldCoverage> | undefined;
  referenceInventory: ReturnType<typeof describeGoldScopedReferences> | undefined;
  professionalApprovalBindingHash: string;
  approvalBindings: readonly { bindingId: string; bindingHash: string }[];
};
export type GoldRevalidationRequest = GoldReleaseReadRequest & {
  observation: GoldHistoryObservation;
  technicalComparison?: { before: GoldImpactObservation; observed: GoldImpactObservation };
};

const scopedReference = z.strictObject({
  owner: authorityDependency.shape.owner,
  type: exactId,
  id: exactId,
  caseId: exactId.nullable(),
});
type GoldScopedReference = z.infer<typeof scopedReference>;

const referenceEvidence = scopedReference.extend({
  version: exactId,
  contentHash: digest,
  locator: text,
  sourceSetHash: knowledgeDigest.optional(),
  bindingHash: digest,
});

export function describeGoldScopedReferences(input: unknown) {
  const validated = validateFormalGoldCandidate(input);
  if (validated.status !== "STRUCTURE_ONLY") return validated;
  const { manifest, corpusManifest, cases, reviewBindings } = formalArtifactsSchema.parse(input);
  const references = new Map<string, GoldScopedReference>();
  const add = (owner: GoldScopedReference["owner"], type: string, id: string, caseId: string | null) => {
    const ref = { owner, type, id, caseId };
    references.set(canonicalJsonV1(ref), ref);
  };
  add("SCENE", "package", corpusManifest.scene_id + "/" + corpusManifest.package_version, null);
  add("PRIVACY", "attestation", manifest.dataset_name, null);
  add("POLICY", "source-use", manifest.dataset_name, null);

  const members = new Map(corpusManifest.members.map((member) => [knowledgeKey(member), member]));
  for (const member of corpusManifest.members) {
    add("KNOWLEDGE", "snapshot", member.knowledge_id + "@" + member.knowledge_version, null);
    if (member.source_provenance_ref) add("SOURCE", "locator", member.source_provenance_ref, null);
  }
  for (const binding of reviewBindings) {
    const scopes = [null, ...Object.keys(binding.case_hashes)];
    for (const caseId of scopes) {
      add("STAFF", "assignment", binding.real_staff_assignment_ref, caseId);
      add("STAFF", "reviewer", binding.reviewer_identity_ref, caseId);
      add("QUALIFICATION", "scope", binding.qualification_ref, caseId);
      add("GOLD", "approval", binding.binding_id, caseId);
      for (const source of binding.source_refs) add("SOURCE", "locator", source, caseId);
    }
  }
  for (const entry of cases) {
    const caseId = entry.case_id;
    for (const ref of entry.requirement_refs) add("POLICY", "requirement", ref, caseId);
    for (const ref of [...entry.hard_filter_expectations, ...entry.forbidden_results]) {
      for (const id of ref.authority_refs) add("POLICY", "authority", id, caseId);
    }
    const { context } = entry;
    if (context.stage_id) add("POLICY", "stage", context.stage_id, caseId);
    if (context.age_or_development_ref) add("POLICY", "development", context.age_or_development_ref, caseId);
    for (const id of context.applicability_refs ?? []) add("POLICY", "applicability", id, caseId);
    for (const id of context.exclusion_refs ?? []) add("POLICY", "exclusion", id, caseId);
    for (const ref of [...entry.expected_relevant, ...entry.forbidden_results]) {
      add("KNOWLEDGE", "snapshot", ref.knowledge_id + "@" + ref.knowledge_version, caseId);
      const member = exactMember(ref, members);
      if (member?.source_provenance_ref) add("SOURCE", "locator", member.source_provenance_ref, caseId);
    }
  }
  return { status: "MECHANICAL_ONLY", references: [...references.values()], formalEligibility: false } as const;
}

export function checkGoldScopedReferenceEvidence(input: unknown, authorityInput: unknown, evidence: unknown) {
  const scoped = describeGoldScopedReferences(input);
  if (scoped.status !== "MECHANICAL_ONLY") return scoped;
  const request = authorityRequest.safeParse(authorityInput);
  const proof = z.array(referenceEvidence).safeParse(evidence);
  const structure = formalArtifactsSchema.parse(input);
  const { manifest, corpusManifest } = structure;
  if (!request.success || !proof.success || request.data.datasetName !== manifest.dataset_name ||
      request.data.datasetVersion !== manifest.dataset_version || request.data.manifestHash !== manifest.manifest_hash ||
      request.data.corpusManifestHash !== manifest.corpus_manifest_hash ||
      request.data.sceneId !== corpusManifest.scene_id || request.data.packageVersion !== corpusManifest.package_version ||
      request.data.inventoryHash !== hashGoldPayload(corpusManifest.members) ||
      request.data.reviewBindingsHash !== manifest.review_bindings_hash ||
      canonicalJsonV1(request.data.caseHashes) !== canonicalJsonV1(manifest.case_hashes)) {
    return invalid("REFERENCE_INVALID");
  }
  const expected = new Set(scoped.references.map((ref) => canonicalJsonV1(ref)));
  const dependencies = new Map(request.data.dependencies.map((dependency) => [authorityKey(dependency), dependency]));
  if (dependencies.size !== request.data.dependencies.length) return invalid("REFERENCE_INVALID");
  const knowledge = new Map(corpusManifest.members.map((member) => [
    member.knowledge_id + "@" + member.knowledge_version, member,
  ]));
  const requestHash = hashGoldPayload(request.data);
  for (const fact of proof.data) {
    const { version, contentHash, locator, sourceSetHash, bindingHash, ...ref } = fact;
    if (ref.owner === "KNOWLEDGE") {
      const snapshot = knowledge.get(ref.id);
      if (!snapshot || version !== snapshot.knowledge_version ||
          contentHash !== "sha256:" + snapshot.knowledge_content_hash ||
          sourceSetHash !== snapshot.source_set_hash) return invalid("KNOWLEDGE_REFERENCE_MISMATCH");
    }
    const linked = dependencies.get(authorityKey({ ...ref, version, hash: contentHash, scopeHash: bindingHash }));
    if (!linked || linked.hash !== contentHash || !expected.delete(canonicalJsonV1(ref)) ||
        bindingHash !== hashGoldPayload({ requestHash, ref, version, contentHash, locator,
          ...(sourceSetHash === undefined ? {} : { sourceSetHash }) })) {
      return invalid("REFERENCE_INVALID");
    }
  }
  if (expected.size) return invalid("REFERENCE_UNAVAILABLE");
  return scoped;
}

export function assessGoldRevalidationEvent(beforeInput: unknown, observedInput: unknown, eventInput: unknown) {
  const impact = assessGoldDependencyImpact(beforeInput, observedInput);
  if (impact.status === "UNAVAILABLE" || impact.status === "UNCHANGED") return invalid("REVALIDATION_REQUIRED");
  const event = parseGoldHistoryEvent("revalidations", eventInput);
  const observed = impactObservation.safeParse(observedInput);
  if (!event || !("decision" in event) || !observed.success) return invalid("EVENT_CONFLICT");
  const { identity, observed_at } = observed.data;
  const before = impactObservation.parse(beforeInput);
  const window = event.observation_window;
  const sortChanges = (changes: typeof impact.changes) => changes.map(canonicalJsonV1).sort();
  if (event.release_commit_oid !== identity.release_commit_oid || event.dataset_name !== identity.dataset_name ||
      event.dataset_version !== identity.dataset_version || event.manifest_hash !== identity.manifest_hash ||
      Date.parse(event.recorded_at) < Date.parse(observed_at) ||
      (window && (Date.parse(window.before_observed_at) !== Date.parse(before.observed_at) ||
        Date.parse(window.observed_at) !== Date.parse(observed_at))) ||
      event.before_dependency_set_hash !== impact.beforeDependencySetHash ||
      event.observed_dependency_set_hash !== impact.observedDependencySetHash ||
      event.release_level_impact !== impact.releaseLevelImpact ||
      canonicalJsonV1([...event.affected_case_ids].sort()) !== canonicalJsonV1([...impact.affectedCaseIds].sort()) ||
      canonicalJsonV1(sortChanges(event.changed_dependencies)) !== canonicalJsonV1(sortChanges(impact.changes)) ||
      (impact.status === "INVALID" && event.decision === "NO_MATERIAL_IMPACT")) {
    return invalid("EVENT_CONFLICT");
  }
  return {
    scope: "TECHNICAL_ONLY",
    status: "MECHANICAL_ONLY",
    formalEligibility: false,
    lifecycle: "RELEASED",
    review: "NEEDS_REVIEW",
    validity: event.decision === "PERMANENT_INVALID" || impact.status === "INVALID" ? "INVALID" : "UNAVAILABLE",
    decision: event.decision,
    eventHash: event.event_hash,
    impact,
  } as const;
}

const goldApprovalEvidence = z.strictObject({
  kind: z.literal("GOLD_APPROVAL"),
  requestHash: digest,
  bindingId: exactId,
  bindingHash: digest,
  staffAssignmentRef: exactId,
  reviewerIdentityRef: exactId,
  qualificationRef: exactId,
  qualificationScope: text,
  approvalScope: text,
  actorKind: z.enum(["PROFESSIONAL_STAFF", "AI", "DEVELOPER", "FAMILY", "ADMIN", "FIXTURE"]),
  capability: z.literal("PROFESSIONAL_REVIEW"),
  caseHashes,
  sourceRefs: refs,
  privacyAttestationRef: exactId,
  permittedUseRef: exactId,
  publishedApprovalRef: exactId,
  evidence: authorityEvidence,
});

export type GoldApprovalEvidence = z.infer<typeof goldApprovalEvidence>;

export function checkGoldApprovalEvidence(input: unknown, requestInput: unknown, proofsInput: unknown, resolutionInput?: unknown): GoldAuthorityResolutionResult {
  const blocked = (error: string): GoldAuthorityResolutionResult => ({
    status: "BLOCKED", error, formalEligibility: false,
  });
  const structure = validateFormalGoldCandidate(input);
  if (structure.status !== "STRUCTURE_ONLY") return blocked(structure.error);
  const { manifest, corpusManifest, reviewBindings } = formalArtifactsSchema.parse(input);
  const request = authorityRequest.safeParse(requestInput);
  const proofs = z.array(goldApprovalEvidence).safeParse(proofsInput);
  if (!request.success || !proofs.success) return blocked("PROFESSIONAL_AUTHORITY_INVALID");
  const exact = request.data;
  if (exact.datasetName !== manifest.dataset_name || exact.datasetVersion !== manifest.dataset_version ||
      exact.manifestHash !== manifest.manifest_hash || exact.corpusManifestHash !== manifest.corpus_manifest_hash ||
      exact.inventoryHash !== hashGoldPayload(corpusManifest.members) ||
      exact.sceneId !== corpusManifest.scene_id || exact.packageVersion !== corpusManifest.package_version ||
      exact.reviewBindingsHash !== manifest.review_bindings_hash ||
      canonicalJsonV1(exact.caseHashes) !== canonicalJsonV1(manifest.case_hashes)) {
    return blocked("APPROVAL_BINDING_MISMATCH");
  }
  const resolution = resolutionInput === undefined ? undefined : z.array(authorityEvidence).safeParse(resolutionInput);
  if (resolution && !resolution.success) return blocked("PROFESSIONAL_AUTHORITY_INVALID");
  const resolvedProofs = resolution?.success ? new Map(resolution.data.map((fact) => [authorityKey(fact.dependency), fact])) : undefined;
  const expected = new Map(reviewBindings.map((binding) => [binding.binding_id, binding]));
  const requestHash = hashGoldPayload(exact);
  const observedAt = Date.parse(exact.observedAt);
  for (const proof of proofs.data) {
    const binding = expected.get(proof.bindingId);
    if (!binding || proof.requestHash !== requestHash || proof.evidence.requestHash !== requestHash ||
        proof.actorKind !== "PROFESSIONAL_STAFF" || proof.staffAssignmentRef !== binding.real_staff_assignment_ref ||
        proof.reviewerIdentityRef !== binding.reviewer_identity_ref || proof.qualificationRef !== binding.qualification_ref) {
      return blocked("PROFESSIONAL_AUTHORITY_INVALID");
    }
    if (proof.qualificationScope !== binding.qualification_scope || proof.approvalScope !== binding.approval_scope) {
      return blocked("QUALIFICATION_SCOPE_MISMATCH");
    }
    const fact = proof.evidence;
    if (resolvedProofs) {
      const confirmed = resolvedProofs.get(authorityKey(fact.dependency));
      if (!confirmed || canonicalJsonV1(confirmed) !== canonicalJsonV1(fact)) return blocked("APPROVAL_BINDING_MISMATCH");
    }
    if (fact.dependency.owner !== "GOLD" || fact.dependency.type !== "approval" ||
        fact.dependency.id !== binding.binding_id || fact.dependency.hash !== binding.binding_hash ||
        proof.bindingHash !== binding.binding_hash || proof.publishedApprovalRef !== fact.effectiveRef ||
        (binding.effective_ref !== undefined && binding.effective_ref !== fact.effectiveRef) ||
        canonicalJsonV1(proof.caseHashes) !== canonicalJsonV1(binding.case_hashes) ||
        canonicalJsonV1(proof.sourceRefs) !== canonicalJsonV1(binding.source_refs)) {
      return blocked("APPROVAL_BINDING_MISMATCH");
    }
    const dependencies = exact.dependencies;
    const scopedReference = (owner: string, type: string, id: string) =>
      dependencies.some((dependency) => dependency.owner === owner && dependency.type === type && dependency.id === id);
    if (!scopedReference("STAFF", "assignment", proof.staffAssignmentRef) ||
        !scopedReference("STAFF", "reviewer", proof.reviewerIdentityRef) ||
        !scopedReference("QUALIFICATION", "scope", proof.qualificationRef) ||
        !scopedReference("PRIVACY", "attestation", proof.privacyAttestationRef) ||
        !scopedReference("POLICY", "source-use", proof.permittedUseRef) ||
        !dependencies.some((dependency) => canonicalJsonV1(dependency) === canonicalJsonV1(fact.dependency))) {
      return blocked("AUTHORITY_UNAVAILABLE");
    }
    if (fact.status === "UNAVAILABLE") return blocked("AUTHORITY_UNAVAILABLE");
    if (fact.status === "REVOKED") return blocked("APPROVAL_STALE");
    if (fact.status !== "RESOLVED_FACT") return blocked("PROFESSIONAL_AUTHORITY_INVALID");
    if (Date.parse(fact.observedAt) !== observedAt || Date.parse(fact.revocationCheckedAt) !== observedAt ||
        Date.parse(fact.effectiveFrom) > observedAt || Date.parse(fact.expiresAt) <= observedAt ||
        (binding.effective_until && Date.parse(binding.effective_until) <= observedAt)) {
      return blocked("APPROVAL_STALE");
    }
    expected.delete(proof.bindingId);
  }
  return expected.size === 0 ? { status: "TECHNICAL_MATCH", formalEligibility: false } : blocked("AUTHORITY_UNAVAILABLE");
}

export function matchGoldObservationScope(artifacts: unknown, observationInput: unknown): boolean {
  const scoped = describeGoldScopedReferences(artifacts);
  const observation = impactObservation.safeParse(observationInput);
  if (scoped.status !== "MECHANICAL_ONLY" || !observation.success) return false;
  const expected = new Map<string, { releaseLevel: boolean; cases: Set<string> }>();
  const key = (ref: Pick<GoldScopedReference, "owner" | "type" | "id">) =>
    canonicalJsonV1([ref.owner, ref.type, ref.id]);
  for (const ref of scoped.references) {
    const identity = key(ref);
    const entry = expected.get(identity) ?? { releaseLevel: false, cases: new Set<string>() };
    if (ref.caseId === null) entry.releaseLevel = true;
    else entry.cases.add(ref.caseId);
    expected.set(identity, entry);
  }
  const matched = new Set<string>();
  for (const entry of observation.data.dependencies) {
    const identity = key(entry.dependency);
    const required = expected.get(identity);
    if (!required) {
      if (entry.release_level || entry.case_ids.length > 0) return false;
      continue;
    }
    if (matched.has(identity) || entry.release_level !== required.releaseLevel ||
        entry.case_ids.length !== required.cases.size ||
        new Set(entry.case_ids).size !== entry.case_ids.length ||
        entry.case_ids.some((id) => !required.cases.has(id))) return false;
    matched.add(identity);
  }
  return matched.size === expected.size;
}

const ownerSourceFact = z.strictObject({
  ref: exactId,
  version: exactId,
  contentHash: digest,
  locator: text,
});

const goldOwnerFacts = z.strictObject({
  requestHash: digest,
  scene: z.strictObject({
    ...scenePackage,
    productionMembers: z.array(z.strictObject(knowledgeReference)),
  }),
  knowledge: z.array(corpusMember.omit({ fixture_role: true })),
  sources: z.array(ownerSourceFact),
});

export type GoldOwnerFacts = z.infer<typeof goldOwnerFacts>;

export function checkGoldOwnerFacts(input: unknown, requestInput: unknown, referencesInput: unknown, factsInput: unknown): GoldAuthorityResolutionResult {
  const blocked = (error: string): GoldAuthorityResolutionResult => ({
    status: "BLOCKED", error, formalEligibility: false,
  });
  const references = checkGoldScopedReferenceEvidence(input, requestInput, referencesInput);
  if (references.status !== "MECHANICAL_ONLY") return blocked(references.error);
  const { corpusManifest } = formalArtifactsSchema.parse(input);
  const facts = goldOwnerFacts.safeParse(factsInput);
  if (!facts.success) return blocked("REFERENCE_UNAVAILABLE");
  const request = authorityRequest.parse(requestInput);
  if (facts.data.requestHash !== hashGoldPayload(request)) return blocked("REFERENCE_INVALID");

  const identity = ({ knowledge_id, knowledge_version, knowledge_content_hash, source_set_hash }: KnowledgeIdentity) =>
    ({ knowledge_id, knowledge_version, knowledge_content_hash, source_set_hash });
  const sorted = (items: readonly unknown[]) => items.map(canonicalJsonV1).sort();
  const production = corpusManifest.members.filter((member) => member.fixture_role === "PRODUCTION_MEMBER");
  if (!samePackage(facts.data.scene, corpusManifest) ||
      canonicalJsonV1(sorted(facts.data.scene.productionMembers)) !== canonicalJsonV1(sorted(production.map(identity)))) {
    return blocked("CORPUS_MISMATCH");
  }

  const knowledge = new Map(facts.data.knowledge.map((member) => [knowledgeKey(member), member]));
  if (knowledge.size !== facts.data.knowledge.length || knowledge.size !== corpusManifest.members.length) {
    return blocked("REFERENCE_UNAVAILABLE");
  }
  for (const { fixture_role: role, ...expected } of corpusManifest.members) {
    const actual = knowledge.get(knowledgeKey(expected));
    if (!actual || canonicalJsonV1(actual) !== canonicalJsonV1(expected)) return blocked("KNOWLEDGE_REFERENCE_MISMATCH");
    if (role === "PRODUCTION_MEMBER" && (!isPublishedAndValid({ ...actual, fixture_role: role }) ||
      !actual.production_eligible_at_snapshot)) return blocked("DEPENDENCY_INVALID");
  }

  const sourceEvidence = z.array(referenceEvidence).parse(referencesInput).filter((entry) => entry.owner === "SOURCE");
  const sources = new Map(facts.data.sources.map((source) => [source.ref, source]));
  if (sources.size !== facts.data.sources.length ||
      sources.size !== new Set(sourceEvidence.map((entry) => entry.id)).size) return blocked("REFERENCE_UNAVAILABLE");
  for (const reference of sourceEvidence) {
    const source = sources.get(reference.id);
    if (!source) return blocked("REFERENCE_UNAVAILABLE");
    if (source.version !== reference.version || source.contentHash !== reference.contentHash ||
        source.locator !== reference.locator) return blocked("REFERENCE_INVALID");
  }
  if (checkGoldPrivacy(facts.data).status === "STRUCTURE_INVALID") return blocked("PRIVACY_GUARD_FAILED");
  return { status: "TECHNICAL_MATCH", formalEligibility: false };
}
