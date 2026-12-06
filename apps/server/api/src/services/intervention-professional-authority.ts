import type pg from 'pg';
import {
  matchesCurrentProfessionalApprovalProof,
  type ProfessionalApprovalProof,
  type ProfessionalApprovalScope,
  type ProfessionalKnowledgeAgeBand,
  type ProfessionalKnowledgeVersionSnapshot,
} from '../../../../../packages/domain/src/professional-knowledge.js';
import type {
  InternalPublicationUseBinding,
} from '../../../../../packages/domain/src/professional-knowledge-repository.js';
import {
  canonicalInterventionDefinitionJson,
  interventionDefinitionContentHash,
  parseInterventionDefinitionSemanticPayload,
  type InterventionDefinitionSemanticPayload,
} from '../../../../../packages/domain/src/intervention-definition-schema.js';
import {
  hashProfessionalKnowledgeContent,
  hashProfessionalKnowledgeSourceSet,
  validateProfessionalKnowledgeVersionContract,
} from '../../../../../packages/domain/src/professional-knowledge.js';
import { withDrizzleIdentityTransaction, withDrizzleRlsTransaction, type SafetyDrizzleTx } from '../db/drizzle-tx.js';
import { withInternalPublicationUse } from './professional-knowledge.js';

export type InterventionApprovalStatus = 'APPROVED' | 'DRAFT' | 'REJECTED' | 'REVOKED';
export type InterventionPublicationStatus = 'PUBLISHED' | 'UNPUBLISHED';
export type InterventionApprovalLifecycle = 'CURRENT' | 'RETIRED' | 'SUPERSEDED' | 'EXPIRED';

export interface InterventionProfessionalAuthorityRequest {
  readonly definitionId: string;
  readonly definitionVersion: number;
  readonly contentHash: string;
  readonly sceneId: string;
  readonly sourceRefs: readonly string[];
  readonly approvalScope: string;
}

export interface InterventionProfessionalAuthorityProof {
  readonly approvalProofRef: string;
  readonly artifactIdentity: string;
  readonly definitionId: string;
  readonly definitionVersion: number;
  readonly contentHash: string;
  readonly sourceRefs: readonly string[];
  readonly approvalScope: string;
  readonly reviewerIdentityRef: string;
  readonly staffAuthority: {
    readonly assignmentRef: string;
    readonly capability: 'PROFESSIONAL_REVIEW';
    readonly scopeRef: string;
    readonly status: 'VALID' | 'REVOKED' | 'EXPIRED' | 'UNVERIFIABLE';
  };
  readonly professionalQualification: {
    readonly qualificationRef: string;
    readonly scopeRef: string;
    readonly status: 'VALID' | 'REVOKED' | 'EXPIRED' | 'UNVERIFIABLE';
  };
  readonly reviewStatus: InterventionApprovalStatus;
  readonly publicationStatus: InterventionPublicationStatus;
  readonly lifecycleStatus: InterventionApprovalLifecycle;
  readonly reviewedAt: string;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
  readonly publishedAt: string;
}

export interface InterventionProfessionalAuthorityExactProofIdentity {
  readonly approvalProofRef: string;
  readonly artifactIdentity: string;
}

export interface InterventionProfessionalAuthorityRevalidationRequest
  extends InterventionProfessionalAuthorityRequest,
    InterventionProfessionalAuthorityExactProofIdentity {}

export interface InterventionProfessionalAuthorityProvider {
  resolve(input: InterventionProfessionalAuthorityRequest): Promise<InterventionProfessionalAuthorityProof | null>;
  revalidate(input: InterventionProfessionalAuthorityRevalidationRequest): Promise<InterventionProfessionalAuthorityProof | null>;
}

export const unavailableProductionInterventionProfessionalAuthorityProvider:
  InterventionProfessionalAuthorityProvider = Object.freeze({
    async resolve() { return null; },
    async revalidate() { return null; },
  });

export type InterventionProfessionalAuthorityFailureReason =
  | 'NOT_PROFESSIONALLY_APPROVED'
  | 'APPROVAL_PROOF_REF_MISSING'
  | 'ARTIFACT_IDENTITY_MISSING'
  | 'WRONG_DEFINITION'
  | 'WRONG_VERSION'
  | 'WRONG_HASH'
  | 'SOURCE_REFS_MISMATCH'
  | 'APPROVAL_SCOPE_MISMATCH'
  | 'REVIEWER_IDENTITY_MISSING'
  | 'STAFF_AUTHORITY_INVALID'
  | 'QUALIFICATION_MISSING'
  | 'APPROVAL_NOT_APPROVED'
  | 'UNPUBLISHED'
  | 'RETIRED'
  | 'SUPERSEDED'
  | 'APPROVAL_LIFECYCLE_INVALID'
  | 'APPROVAL_EXPIRED'
  | 'APPROVAL_PROOF_CHANGED'
  | 'DEPENDENCY_UNAVAILABLE';

export type InterventionProfessionalAuthorityResult =
  | {
      readonly status: 'VALID';
      readonly approvalProofRef: string;
      readonly artifactIdentity: string;
      readonly reviewerIdentityRef: string;
      readonly qualificationRef: string;
      readonly proof: InterventionProfessionalAuthorityProof;
    }
  | {
      readonly status: 'UNAVAILABLE' | 'INVALID';
      readonly reason: InterventionProfessionalAuthorityFailureReason;
    };

function timestamp(value: unknown): number | null {
  if (typeof value !== 'string' || value.trim().length === 0) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function invalid(
  reason: InterventionProfessionalAuthorityFailureReason
): InterventionProfessionalAuthorityResult {
  return { status: 'INVALID', reason };
}

export async function resolveInterventionProfessionalAuthority(
  provider: InterventionProfessionalAuthorityProvider,
  request: InterventionProfessionalAuthorityRequest,
  mode: 'RESOLVE' | 'REVALIDATE',
  now: number | (() => number) = () => Date.now(),
  exactProofIdentity?: InterventionProfessionalAuthorityExactProofIdentity
): Promise<InterventionProfessionalAuthorityResult> {
  let proof: InterventionProfessionalAuthorityProof | null;
  let expectedExactProof: InterventionProfessionalAuthorityExactProofIdentity | null = null;
  if (mode === 'REVALIDATE') {
    if (
      exactProofIdentity === undefined ||
      exactProofIdentity.approvalProofRef.trim().length === 0 ||
      exactProofIdentity.artifactIdentity.trim().length === 0
    ) {
      return invalid('APPROVAL_PROOF_CHANGED');
    }
    expectedExactProof = exactProofIdentity;
  }
  try {
    proof =
      mode === 'RESOLVE'
        ? await provider.resolve(request)
        : await provider.revalidate({ ...request, ...expectedExactProof! });
  } catch {
    return { status: 'UNAVAILABLE', reason: 'DEPENDENCY_UNAVAILABLE' };
  }
  if (proof === null) return { status: 'UNAVAILABLE', reason: 'NOT_PROFESSIONALLY_APPROVED' };
  if (proof.approvalProofRef.trim().length === 0) return invalid('APPROVAL_PROOF_REF_MISSING');
  if (proof.artifactIdentity.trim().length === 0) return invalid('ARTIFACT_IDENTITY_MISSING');
  if (
    expectedExactProof !== null &&
    (proof.approvalProofRef !== expectedExactProof.approvalProofRef ||
      proof.artifactIdentity !== expectedExactProof.artifactIdentity)
  ) {
    return invalid('APPROVAL_PROOF_CHANGED');
  }
  if (proof.definitionId !== request.definitionId) return invalid('WRONG_DEFINITION');
  if (proof.definitionVersion !== request.definitionVersion) return invalid('WRONG_VERSION');
  if (proof.contentHash !== request.contentHash) return invalid('WRONG_HASH');
  if (!sameStringArray(proof.sourceRefs, request.sourceRefs)) return invalid('SOURCE_REFS_MISMATCH');
  if (proof.approvalScope !== request.approvalScope) return invalid('APPROVAL_SCOPE_MISMATCH');
  if (proof.reviewerIdentityRef.trim().length === 0) return invalid('REVIEWER_IDENTITY_MISSING');
  if (
    proof.staffAuthority.capability !== 'PROFESSIONAL_REVIEW' ||
    proof.staffAuthority.status !== 'VALID' ||
    proof.staffAuthority.assignmentRef.trim().length === 0 ||
    proof.staffAuthority.scopeRef.trim().length === 0
  ) return invalid('STAFF_AUTHORITY_INVALID');
  if (
    proof.professionalQualification.status !== 'VALID' ||
    proof.professionalQualification.qualificationRef.trim().length === 0 ||
    proof.professionalQualification.scopeRef !== proof.approvalScope
  ) return invalid('QUALIFICATION_MISSING');
  if (proof.reviewStatus !== 'APPROVED') return invalid('APPROVAL_NOT_APPROVED');
  if (proof.publicationStatus !== 'PUBLISHED') return invalid('UNPUBLISHED');
  const lifecycleStatus = (proof as { lifecycleStatus?: unknown }).lifecycleStatus;
  if (lifecycleStatus === 'RETIRED') return invalid('RETIRED');
  if (lifecycleStatus === 'SUPERSEDED') return invalid('SUPERSEDED');
  if (lifecycleStatus === 'EXPIRED') return invalid('APPROVAL_EXPIRED');
  if (lifecycleStatus !== 'CURRENT') return invalid('APPROVAL_LIFECYCLE_INVALID');

  // Evaluate temporal validity after the provider await. Production callers can
  // supply a callback to capture the exact synchronous decision-boundary time.
  const validationNow = typeof now === 'function' ? now() : now;
  const reviewedAt = timestamp(proof.reviewedAt);
  const effectiveFrom = timestamp(proof.effectiveFrom);
  const effectiveTo = proof.effectiveTo === null ? null : timestamp(proof.effectiveTo);
  const publishedAt = timestamp(proof.publishedAt);
  if (
    reviewedAt === null ||
    effectiveFrom === null ||
    publishedAt === null ||
    reviewedAt > validationNow ||
    effectiveFrom > validationNow ||
    publishedAt > validationNow ||
    (proof.effectiveTo !== null && (effectiveTo === null || effectiveTo <= validationNow))
  ) return invalid('APPROVAL_EXPIRED');

  return {
    status: 'VALID',
    approvalProofRef: proof.approvalProofRef,
    artifactIdentity: proof.artifactIdentity,
    reviewerIdentityRef: proof.reviewerIdentityRef,
    qualificationRef: proof.professionalQualification.qualificationRef,
    proof,
  };
}


export interface InterventionProfessionalQualificationProvider {
  resolve(input: {
    readonly reviewerIdentityRef: string;
    readonly approvalScope: string;
  }): Promise<{
    readonly qualificationRef: string;
    readonly scopeRef: string;
    readonly status: 'VALID' | 'REVOKED' | 'EXPIRED' | 'UNVERIFIABLE';
  } | null>;
}

export const unavailableProductionInterventionProfessionalQualificationProvider:
  InterventionProfessionalQualificationProvider = Object.freeze({
    async resolve() { return null; },
  });

export async function requireInterventionProfessionalQualification(
  provider: InterventionProfessionalQualificationProvider,
  input: { reviewerIdentityRef: string; approvalScope: string }
): Promise<{ qualificationRef: string; scopeRef: string }> {
  let proof: Awaited<ReturnType<InterventionProfessionalQualificationProvider['resolve']>>;
  try {
    proof = await provider.resolve(input);
  } catch {
    throw Object.assign(new Error('INTERVENTION_DEPENDENCY_UNAVAILABLE'), {
      code: 'INTERVENTION_DEPENDENCY_UNAVAILABLE',
    });
  }
  if (
    proof === null ||
    proof.status !== 'VALID' ||
    proof.qualificationRef.trim().length === 0 ||
    proof.scopeRef !== input.approvalScope
  ) {
    throw Object.assign(new Error('INTERVENTION_QUALIFICATION_MISSING'), {
      code: 'INTERVENTION_QUALIFICATION_MISSING',
    });
  }
  return { qualificationRef: proof.qualificationRef, scopeRef: proof.scopeRef };
}

/* ---------------------------------------------------------------------------
 * G2 protected-use port (IPU-T05 / IPU-T08).
 *
 * The owner supplies the exact Definition/Knowledge/approval mapping, both
 * independent guarantees and their lifetime. Production has no such source
 * composition yet, so the default is UNAVAILABLE and can never authorize work.
 * ------------------------------------------------------------------------- */

export interface ProtectedInterventionDefinitionRef {
  readonly definitionId: string;
  readonly definitionVersion: number;
  readonly contentHash: string;
  readonly sceneId: string;
  readonly interventionCode: string;
}

export interface ProtectedInterventionUseRequest {
  readonly actor: { readonly accountId: string; readonly personId: string };
  readonly familyId: string;
  readonly caseId: string;
  readonly caseVersion: number;
  readonly scenePackageVersion: string;
  readonly definition: ProtectedInterventionDefinitionRef;
  readonly definitionSemantic: InterventionDefinitionSemanticPayload;
  readonly sourceRefs: readonly string[];
  readonly approvalScope: string;
  readonly actualUse: {
    readonly stage: string;
    readonly ageBand: ProfessionalKnowledgeAgeBand | null;
    readonly locale: string | null;
  };
  readonly requiredFactRefs: readonly string[];
}

export interface ProtectedInterventionQualificationGuarantee {
  readonly qualificationRef: string;
  readonly scopeRef: string;
  readonly scope: ProfessionalApprovalScope;
  readonly reviewerIdentityRef: string;
  readonly reviewerAccountId: string;
  readonly reviewerPersonId: string;
  readonly staffAssignmentRef: string;
  readonly status: 'VALID' | 'REVOKED' | 'EXPIRED' | 'UNVERIFIABLE';
  readonly validFrom: string;
  readonly validTo: string | null;
}

export interface ProtectedInterventionApprovalGuarantee {
  readonly proofId: string;
  readonly artifactIdentity: string;
  readonly status: 'APPROVED' | 'REJECTED' | 'REVOKED';
  readonly publicationStatus: 'EFFECTIVE' | 'WITHDRAWN';
  readonly lifecycleStatus: 'CURRENT' | 'RETIRED' | 'SUPERSEDED' | 'EXPIRED';
  readonly reviewedAt: string;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
}

export interface ProtectedInterventionUseWitness {
  readonly publication: InternalPublicationUseBinding;
  readonly version: ProfessionalKnowledgeVersionSnapshot;
  readonly proof: ProfessionalApprovalProof;
  readonly artifactIdentity: string;
  readonly request: ProtectedInterventionUseRequest;
}

export type ProtectedInterventionUseDenialReason =
  | 'PROTECTED_USE_MAPPING_MISSING'
  | 'PROTECTED_USE_DEFINITION_MISMATCH'
  | 'PROTECTED_USE_SCENE_MISMATCH'
  | 'PROTECTED_USE_SOURCE_MISMATCH'
  | 'PROTECTED_USE_APPROVAL_MISMATCH'
  | 'PROTECTED_USE_QUALIFICATION_MISMATCH'
  | 'PROTECTED_USE_QUALIFICATION_UNAVAILABLE'
  | 'PROTECTED_USE_APPROVAL_UNAVAILABLE'
  | 'PROTECTED_USE_SOURCE_UNAVAILABLE'
  | 'PROTECTED_USE_SCENE_BINDING_MISMATCH'
  | 'PROTECTED_USE_TIME_INVALID'
  | 'PROTECTED_USE_ARTIFACT_IDENTITY_MISSING';

export interface ProtectedInterventionUseAcquisition {
  readonly status: 'ACQUIRED';
  readonly witness: ProtectedInterventionUseWitness;
  readonly authorityProvider: InterventionProfessionalAuthorityProvider;
  readonly finiteDeadline: string | null;
  releaseAfterSettlement?(): Promise<void>;
}

type UnavailableInterventionUse = { readonly status: 'UNAVAILABLE'; readonly reason: ProtectedInterventionUseDenialReason };
type RegisterProtectionRelease = (release: () => Promise<void>) => void;

export type ProtectedCatalogMember =
  | { readonly request: ProtectedInterventionUseRequest; readonly status: 'WITHOUT_APPROVAL' }
  | { readonly request: ProtectedInterventionUseRequest; readonly status: 'ACQUIRED'; readonly acquisition: ProtectedInterventionUseAcquisition };

export interface ProtectedInterventionUseLedger {
  protectCatalogSet?(
    tx: pg.PoolClient,
    requests: readonly ProtectedInterventionUseRequest[],
    bindRelease: RegisterProtectionRelease,
  ): Promise<{
    readonly members: readonly ProtectedCatalogMember[];
    readonly validUntil: string | null;
  } | null>;
  acquire(
    tx: pg.PoolClient,
    request: ProtectedInterventionUseRequest,
    bindRelease: RegisterProtectionRelease,
  ): Promise<ProtectedInterventionUseAcquisition | UnavailableInterventionUse>;
}

/** Independent authority source. A missing or revoked source never authorizes. */
export interface ProtectedInterventionUseDependency<T> {
  acquire(
    request: ProtectedInterventionUseRequest,
    tx: pg.PoolClient
  ): Promise<
    | { readonly status: 'ACQUIRED'; readonly value: T; release(): Promise<void> }
    | { readonly status: 'UNAVAILABLE' }
  >;
}

export const unavailableProductionInterventionProtectedUseLedger: ProtectedInterventionUseLedger =
  Object.freeze({
    async acquire() {
      return { status: 'UNAVAILABLE', reason: 'PROTECTED_USE_MAPPING_MISSING' } as const;
    },
  });

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function instant(value: unknown): number | null {
  if (typeof value !== 'string' || value.trim().length === 0) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizedRefs(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))].sort();
}

function sameRefs(a: readonly string[], b: readonly string[]): boolean {
  const left = normalizedRefs(a);
  const right = normalizedRefs(b);
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function earliestInstant(values: readonly (string | null)[]): string | null {
  let earliest: { raw: string; at: number } | null = null;
  for (const value of values) {
    if (value === null) continue;
    const at = instant(value);
    if (at === null) return value;
    if (earliest === null || at < earliest.at) earliest = { raw: value, at };
  }
  return earliest?.raw ?? null;
}

function earlierDeadline(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  const left = instant(a);
  const right = instant(b);
  if (left === null) return a;
  if (right === null) return b;
  return left <= right ? a : b;
}

function withinWindow(from: string, to: string | null, now: number): boolean {
  const startsAt = instant(from);
  const endsAt = to === null ? null : instant(to);
  return startsAt !== null && startsAt <= now && (to === null || (endsAt !== null && endsAt > now));
}

/**
 * Exact mapping verification across Definition, Knowledge semantics/sources,
 * Scene/package, approval proof, reviewer/Staff, qualification and time.
 * Every ambiguity or unrepresentable value denies the use.
 */
function coversApprovalScope(
  qualification: ProfessionalApprovalScope,
  approval: ProfessionalApprovalScope,
): boolean {
  return qualification.product === approval.product &&
    qualification.sceneCode === approval.sceneCode &&
    qualification.scenePackageVersion === approval.scenePackageVersion &&
    qualification.locale === approval.locale &&
    approval.stages.every(stage => qualification.stages.includes(stage)) &&
    approval.ageBands.every(ageBand => qualification.ageBands.includes(ageBand));
}

export function verifyProtectedInterventionUseMapping(input: {
  readonly request: ProtectedInterventionUseRequest;
  readonly version: ProfessionalKnowledgeVersionSnapshot;
  readonly proof: ProfessionalApprovalProof;
  readonly artifactIdentity: string;
  readonly qualification: ProtectedInterventionQualificationGuarantee;
  readonly approval: ProtectedInterventionApprovalGuarantee;
  readonly now: number;
}): ProtectedInterventionUseDenialReason | null {
  const { request, version, proof, qualification, approval, now } = input;

  if (!nonEmpty(input.artifactIdentity)) return 'PROTECTED_USE_ARTIFACT_IDENTITY_MISSING';

  const exactDefinition = version.scope.interventionDefinitionRef ?? null;
  if (
    exactDefinition === null ||
    exactDefinition.definitionId !== request.definition.definitionId ||
    exactDefinition.definitionVersion !== request.definition.definitionVersion ||
    exactDefinition.contentHash !== request.definition.contentHash
  ) {
    return 'PROTECTED_USE_DEFINITION_MISMATCH';
  }
  // The reviewed asset must embed the exact canonical definition payload, not
  // merely point at the same definition identity.
  if (
    interventionDefinitionContentHash(request.definitionSemantic) !==
    request.definition.contentHash
  ) {
    return 'PROTECTED_USE_DEFINITION_MISMATCH';
  }
  const embeddedDefinition = (version.content as { interventionDefinition?: unknown })
    .interventionDefinition;
  if (embeddedDefinition === undefined) return 'PROTECTED_USE_DEFINITION_MISMATCH';
  try {
    if (
      canonicalInterventionDefinitionJson(
        parseInterventionDefinitionSemanticPayload(embeddedDefinition)
      ) !== canonicalInterventionDefinitionJson(request.definitionSemantic)
    ) {
      return 'PROTECTED_USE_DEFINITION_MISMATCH';
    }
  } catch {
    return 'PROTECTED_USE_DEFINITION_MISMATCH';
  }

  if (
    version.scope.sceneCode !== request.definition.sceneId ||
    version.scope.scenePackageVersion !== request.scenePackageVersion ||
    proof.scope.sceneCode !== request.definition.sceneId ||
    proof.scope.scenePackageVersion !== request.scenePackageVersion
  ) {
    return 'PROTECTED_USE_SCENE_MISMATCH';
  }

  if (
    !sameRefs(version.sources.map((source) => source.sourceRef), request.sourceRefs) ||
    validateProfessionalKnowledgeVersionContract(version).length > 0 ||
    version.contentHash !== hashProfessionalKnowledgeContent(version.content) ||
    version.sourceSetHash !== hashProfessionalKnowledgeSourceSet(version.sources)
  ) {
    return 'PROTECTED_USE_SOURCE_MISMATCH';
  }

  if (
    version.lifecycleStatus !== 'PUBLISHED' ||
    version.reviewState !== 'CURRENT' ||
    version.validityState !== 'VALID' ||
    version.releasedAt === null ||
    !matchesCurrentProfessionalApprovalProof(version, proof, new Date(now))
  ) {
    return 'PROTECTED_USE_APPROVAL_MISMATCH';
  }

  if (
    !proof.scope.stages.includes(request.actualUse.stage) ||
    request.actualUse.ageBand === null ||
    !proof.scope.ageBands.includes(request.actualUse.ageBand) ||
    request.actualUse.locale !== proof.scope.locale ||
    approval.proofId !== proof.proofId ||
    approval.artifactIdentity !== input.artifactIdentity ||
    approval.status !== 'APPROVED' ||
    approval.publicationStatus !== 'EFFECTIVE' ||
    approval.lifecycleStatus !== 'CURRENT' ||
    approval.reviewedAt !== proof.reviewedAt ||
    approval.effectiveFrom !== proof.effectiveFrom ||
    approval.effectiveTo !== proof.effectiveTo ||
    !withinWindow(approval.effectiveFrom, approval.effectiveTo, now)
  ) {
    return 'PROTECTED_USE_APPROVAL_MISMATCH';
  }

  if (
    qualification.qualificationRef !== proof.qualificationRef ||
    qualification.reviewerIdentityRef !== proof.reviewerIdentity ||
    qualification.reviewerAccountId !== proof.reviewerAccountId ||
    qualification.reviewerPersonId !== proof.reviewerPersonId ||
    qualification.staffAssignmentRef !== proof.staffAssignmentRef ||
    !qualification.scope || !coversApprovalScope(qualification.scope, proof.scope) ||
    qualification.scopeRef !== request.approvalScope
  ) {
    return 'PROTECTED_USE_QUALIFICATION_MISMATCH';
  }
  if (qualification.status !== 'VALID') return 'PROTECTED_USE_QUALIFICATION_UNAVAILABLE';
  if (!withinWindow(qualification.validFrom, qualification.validTo, now)) {
    return 'PROTECTED_USE_TIME_INVALID';
  }

  const sceneBinding = version as {
    readonly knowledgeId?: string;
    readonly semanticVersion?: string;
    readonly contentHash?: string;
    readonly sourceSetHash?: string;
  };
  if (
    sceneBinding.knowledgeId !== proof.knowledgeId ||
    sceneBinding.semanticVersion !== proof.semanticVersion ||
    sceneBinding.contentHash !== proof.contentHash ||
    sceneBinding.sourceSetHash !== proof.sourceSetHash
  ) {
    return 'PROTECTED_USE_SCENE_BINDING_MISMATCH';
  }

  return null;
}

function matchesAuthorityRequest(
  left: InterventionProfessionalAuthorityRequest,
  right: ProtectedInterventionUseRequest
): boolean {
  return (
    left.definitionId === right.definition.definitionId &&
    left.definitionVersion === right.definition.definitionVersion &&
    left.contentHash === right.definition.contentHash &&
    left.sceneId === right.definition.sceneId &&
    left.approvalScope === right.approvalScope &&
    sameRefs(left.sourceRefs, right.sourceRefs)
  );
}

function authorityProof(
  request: ProtectedInterventionUseRequest,
  witness: {
    readonly proof: ProfessionalApprovalProof;
    readonly artifactIdentity: string;
    readonly version: ProfessionalKnowledgeVersionSnapshot;
    readonly qualification: ProtectedInterventionQualificationGuarantee;
    readonly approval: ProtectedInterventionApprovalGuarantee;
  }
): InterventionProfessionalAuthorityProof {
  const { proof, qualification, approval, version, artifactIdentity } = witness;
  return {
    approvalProofRef: proof.proofId,
    artifactIdentity,
    definitionId: request.definition.definitionId,
    definitionVersion: request.definition.definitionVersion,
    contentHash: request.definition.contentHash,
    sourceRefs: [...request.sourceRefs],
    approvalScope: request.approvalScope,
    reviewerIdentityRef: qualification.reviewerIdentityRef,
    staffAuthority: {
      assignmentRef: qualification.staffAssignmentRef,
      capability: 'PROFESSIONAL_REVIEW',
      scopeRef: 'GLOBAL',
      status: qualification.status,
    },
    professionalQualification: {
      qualificationRef: qualification.qualificationRef,
      scopeRef: request.approvalScope,
      status: qualification.status,
    },
    reviewStatus: approval.status,
    publicationStatus: 'PUBLISHED',
    lifecycleStatus: approval.lifecycleStatus,
    reviewedAt: proof.reviewedAt,
    effectiveFrom: proof.effectiveFrom,
    effectiveTo: proof.effectiveTo,
    publishedAt: version.releasedAt ?? proof.effectiveFrom,
  };
}

function authorityProvider(
  request: ProtectedInterventionUseRequest,
  witness: {
    readonly proof: ProfessionalApprovalProof;
    readonly artifactIdentity: string;
    readonly version: ProfessionalKnowledgeVersionSnapshot;
    readonly qualification: ProtectedInterventionQualificationGuarantee;
    readonly approval: ProtectedInterventionApprovalGuarantee;
  }
): InterventionProfessionalAuthorityProvider {
  return {
    async resolve(input) {
      return matchesAuthorityRequest(input, request)
        ? authorityProof(request, witness)
        : null;
    },
    async revalidate(input) {
      return matchesAuthorityRequest(input, request) &&
        input.approvalProofRef === witness.proof.proofId &&
        input.artifactIdentity === witness.artifactIdentity
        ? authorityProof(request, witness)
        : null;
    },
  };
}

/**
 * Compose the exact mapping with two independent, revocable authority sources.
 * Both guarantees must agree with the persisted Knowledge/approval facts, and
 * both are released only after the owning transaction has settled.
 */
export function composeInterventionProtectedUseLedger(input: {
  readonly version: ProfessionalKnowledgeVersionSnapshot;
  readonly proof: ProfessionalApprovalProof;
  readonly artifactIdentity: string;
  readonly qualification: ProtectedInterventionUseDependency<ProtectedInterventionQualificationGuarantee>;
  readonly approval: ProtectedInterventionUseDependency<ProtectedInterventionApprovalGuarantee>;
  readonly now?: () => number;
}): ProtectedInterventionUseLedger {
  return {
    async acquire(tx, request, bindRelease) {
      const now = (input.now ?? Date.now)();
      const qualification = await input.qualification.acquire(request, tx);
      if (qualification.status !== 'ACQUIRED') {
        return { status: 'UNAVAILABLE', reason: 'PROTECTED_USE_QUALIFICATION_UNAVAILABLE' } as const;
      }
      bindRelease(() => qualification.release());
      const approval = await input.approval.acquire(request, tx);
      if (approval.status !== 'ACQUIRED') {
        return { status: 'UNAVAILABLE', reason: 'PROTECTED_USE_APPROVAL_UNAVAILABLE' } as const;
      }
      bindRelease(() => approval.release());
      const denial = verifyProtectedInterventionUseMapping({
        request,
        version: input.version,
        proof: input.proof,
        artifactIdentity: input.artifactIdentity,
        qualification: qualification.value,
        approval: approval.value,
        now,
      });
      if (denial !== null) {
        return { status: 'UNAVAILABLE', reason: denial } as const;
      }
      const witness: ProtectedInterventionUseWitness = {
        publication: {
          accountId: request.actor.accountId,
          personId: request.actor.personId,
          familyId: request.familyId,
          caseId: request.caseId,
          purpose: 'FAMILY_MANAGEMENT',
          versionId: input.version.id,
          revision: input.version.revision,
          proof: {
            proofId: input.proof.proofId,
            knowledgeId: input.proof.knowledgeId,
            semanticVersion: input.proof.semanticVersion,
            contentHash: input.proof.contentHash,
            sourceSetHash: input.proof.sourceSetHash,
            semanticBindingHash: input.proof.semanticBindingHash!,
            scope: input.proof.scope,
            reviewerIdentity: input.proof.reviewerIdentity,
            reviewerAccountId: input.proof.reviewerAccountId,
            reviewerPersonId: input.proof.reviewerPersonId,
            staffAssignmentRef: input.proof.staffAssignmentRef,
            qualificationRef: input.proof.qualificationRef,
            qualificationScope: input.proof.qualificationScope,
            reviewedAt: input.proof.reviewedAt,
            effectiveFrom: input.proof.effectiveFrom,
            effectiveTo: input.proof.effectiveTo,
            professionalContentPackageRef: input.proof.professionalContentPackageRef ?? null,
          },
        },
        version: input.version,
        proof: input.proof,
        artifactIdentity: input.artifactIdentity,
        request,
      };
      return {
        status: 'ACQUIRED',
        witness,
        authorityProvider: authorityProvider(request, {
          proof: input.proof,
          artifactIdentity: input.artifactIdentity,
          version: input.version,
          qualification: qualification.value,
          approval: approval.value,
        }),
        finiteDeadline: earliestInstant([
          input.proof.effectiveTo,
          qualification.value.validTo,
          approval.value.effectiveTo,
        ]),
      } as const;
    },
  };
}

export class ProtectedInterventionUseDenied extends Error {
  readonly code = 'INTERVENTION_PROTECTED_USE_UNAVAILABLE';
  readonly statusCode = 409;
  constructor(readonly reason: ProtectedInterventionUseDenialReason, cause?: Error) {
    super(cause?.message ?? reason, { cause });
  }
}

export class ProtectedCommitAcknowledgmentLost extends Error {
  constructor(cause: unknown) {
    super('PROTECTED_COMMIT_ACKNOWLEDGMENT_LOST', { cause });
  }
}

const confirmedProtectedRollbacks = new WeakSet<Error>();

export function hasConfirmedProtectedRollback(error: unknown): boolean {
  return error instanceof Error && confirmedProtectedRollbacks.delete(error);
}

async function withKnownPublicationDenials<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof Error && error.message === 'PROFESSIONAL_PUBLICATION_USE_DENIED') {
      throw new ProtectedInterventionUseDenied('PROTECTED_USE_APPROVAL_UNAVAILABLE', error);
    }
    if (error instanceof Error && error.message === 'PROFESSIONAL_PUBLICATION_USE_EXPIRED') {
      throw new ProtectedInterventionUseDenied('PROTECTED_USE_TIME_INVALID', error);
    }
    throw error;
  }
}

const liveAttempts = new WeakSet<ProtectedInterventionUseAttempt>();

function protectedUseDenied(
  reason: ProtectedInterventionUseDenialReason = 'PROTECTED_USE_MAPPING_MISSING'
): ProtectedInterventionUseDenied {
  return new ProtectedInterventionUseDenied(reason);
}

/**
 * Transaction-owned, single-use protected interval. Only a root in this module
 * constructs one; it is bound to the exact checked-out client and the physical
 * READ COMMITTED transaction (`pg_current_xact_id`) that was open at creation.
 * No request, environment or test mode can select a weaker settlement.
 */
class ProtectedInterventionUseAttempt {
  readonly #client: pg.PoolClient;
  readonly #ledger: ProtectedInterventionUseLedger;
  readonly #xactId: string;
  readonly #releases: Array<() => Promise<void>> = [];
  #used = false;
  #released = false;
  #failure: unknown = null;

  constructor(client: pg.PoolClient, ledger: ProtectedInterventionUseLedger, xactId: string) {
    this.#client = client;
    this.#ledger = ledger;
    this.#xactId = xactId;
    liveAttempts.add(this);
  }

  get client(): pg.PoolClient { return this.#client; }
  get ledger(): ProtectedInterventionUseLedger { return this.#ledger; }
  get failure(): unknown { return this.#failure; }
  get holdsProtection(): boolean { return this.#releases.length > 0; }

  /** Re-prove the same client, physical transaction and ordinary RC isolation. */
  async assertSamePhysicalTransaction(tx: pg.PoolClient): Promise<void> {
    if (tx !== this.#client || this.#released) throw protectedUseDenied();
    const { rows: [state] } = await tx.query<{ transaction_id: string; isolation: string }>(
      `SELECT pg_current_xact_id()::text AS transaction_id,
              current_setting('transaction_isolation') AS isolation`
    );
    if (state?.transaction_id !== this.#xactId || state.isolation !== 'read committed') {
      throw protectedUseDenied();
    }
  }

  bindRelease(release: () => Promise<void>): void {
    this.#releases.push(release);
  }

  take(): boolean {
    if (this.#used || this.#released) return false;
    this.#used = true;
    return true;
  }

  fail(error: unknown): void {
    if (this.#failure === null) this.#failure = error ?? protectedUseDenied();
  }

  reject(error: unknown): never {
    this.fail(error);
    throw error;
  }

  async guard<T>(operation: () => Promise<T>): Promise<T> {
    if (this.#failure !== null) throw this.#failure;
    try {
      return await operation();
    } catch (error) {
      return this.reject(error);
    }
  }

  invalidate(): void {
    liveAttempts.delete(this);
  }

  async readSettlement(pool: pg.Pool): Promise<'committed' | 'aborted' | null> {
    try {
      const { rows } = await pool.query<{ status: string | null }>(
        'SELECT pg_xact_status($1::xid8) AS status', [this.#xactId],
      );
      const status = rows[0]?.status;
      return status === 'committed' || status === 'aborted' ? status : null;
    } catch {
      return null;
    }
  }

  async releaseAfterSettlement(pool: pg.Pool, committed: boolean, failure?: unknown): Promise<'committed' | 'aborted' | null> {
    if (this.#released) return null;
    this.#released = true;
    this.invalidate();
    const status = committed ? 'committed' : await this.readSettlement(pool);
    if (status === null) return null;
    const releases = await Promise.allSettled(this.#releases.map(async release => release()));
    const failures = releases.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
    if (failures.length > 0) throw new AggregateError(failures, 'PROTECTED_USE_RELEASE_FAILED');
    if (status === 'aborted' && failure instanceof Error) confirmedProtectedRollbacks.add(failure);
    return status;
  }

}

async function openProtectedInterventionUseAttempt(
  client: pg.PoolClient,
  ledger: ProtectedInterventionUseLedger
): Promise<ProtectedInterventionUseAttempt> {
  const { rows: [state] } = await client.query<{ transaction_id: string }>(
    'SELECT pg_current_xact_id()::text AS transaction_id'
  );
  if (!state?.transaction_id) throw protectedUseDenied();
  return new ProtectedInterventionUseAttempt(client, ledger, state.transaction_id);
}

function isLiveAttempt(value: unknown): value is ProtectedInterventionUseAttempt {
  return value instanceof ProtectedInterventionUseAttempt && liveAttempts.has(value);
}

interface PublicationDeadline {
  readonly valid: boolean;
  readonly validUntil: string | null;
}

async function readPublicationDeadline(
  tx: pg.PoolClient,
  binding: InternalPublicationUseBinding,
  startedAt: Date
): Promise<PublicationDeadline & { readonly remainingMs: number | null }> {
  const { accountId, personId, familyId, caseId, purpose, versionId, revision, proof } = binding;
  const witness = JSON.stringify({ accountId, personId, familyId, caseId, purpose, versionId, revision, proof });
  const { rows: [decision] } = await tx.query<{
    valid: boolean;
    valid_until: Date | null;
    remaining_ms: number | null;
  }>(
    `SELECT valid, valid_until,
            CASE WHEN valid_until IS NULL THEN NULL
                 ELSE extract(epoch FROM valid_until - $2::timestamptz)::double precision * 1000
            END AS remaining_ms
       FROM app.validate_professional_publication_use($1)`,
    [witness, startedAt]
  );
  return {
    valid: decision?.valid === true,
    validUntil: decision?.valid_until ? decision.valid_until.toISOString() : null,
    remainingMs: decision?.remaining_ms ?? null,
  };
}

async function fenceDeadline(tx: pg.PoolClient, validUntil: string | null): Promise<void> {
  if (validUntil === null) return;
  const { rows: [fence] } = await tx.query<{ valid: boolean }>(
    'SELECT clock_timestamp() < $1::timestamptz AS valid',
    [validUntil]
  );
  if (fence?.valid !== true) throw new ProtectedInterventionUseDenied('PROTECTED_USE_TIME_INVALID');
}

const scopedAuthorities = new WeakMap<InterventionProfessionalAuthorityProvider, {
  attempt: ProtectedInterventionUseAttempt;
  request: ProtectedInterventionUseRequest;
}>();

export async function requireScopedInterventionAuthority(
  tx: pg.PoolClient, authority: InterventionProfessionalAuthorityProvider,
  expected: {
    actor: CaregiverProtectedActor;
    familyId: string;
    caseId: string;
    definition: { id: string; version: number; contentHash: string };
  },
): Promise<void> {
  if (authority === unavailableProductionInterventionProfessionalAuthorityProvider) return;
  const scoped = scopedAuthorities.get(authority);
  if (!scoped || !isLiveAttempt(scoped.attempt)) throw protectedUseDenied();
  const { attempt, request } = scoped;
  if (request.actor.accountId !== expected.actor.accountId ||
      request.actor.personId !== expected.actor.personId ||
      request.familyId !== expected.familyId || request.caseId !== expected.caseId ||
      request.definition.definitionId !== expected.definition.id ||
      request.definition.definitionVersion !== expected.definition.version ||
      request.definition.contentHash !== expected.definition.contentHash) return attempt.reject(protectedUseDenied());
  await attempt.guard(() => attempt.assertSamePhysicalTransaction(tx));
}

function scopeInterventionAuthority(
  attempt: ProtectedInterventionUseAttempt,
  request: ProtectedInterventionUseRequest,
  provider: InterventionProfessionalAuthorityProvider,
): InterventionProfessionalAuthorityProvider {
  const authority = {
    resolve: (input: Parameters<typeof provider.resolve>[0]) => attempt.guard(() => provider.resolve(input)),
    revalidate: (input: Parameters<typeof provider.revalidate>[0]) => attempt.guard(() => provider.revalidate(input)),
  };
  scopedAuthorities.set(authority, { attempt, request });
  return authority;
}

export type ProtectedInterventionBoundaryCheck = (() => Promise<void>) & {
  readonly validUntil?: string | null;
  restrictTo(validUntil: string | null): void;
  reject(error: Error): never;
};

export type ProtectedInterventionLocalUse<T> = (
  tx: pg.PoolClient,
  witness: ProtectedInterventionUseWitness,
  authority: InterventionProfessionalAuthorityProvider,
  checkBoundary: ProtectedInterventionBoundaryCheck,
  validUntil: string | null,
) => Promise<T>;

/**
 * Narrow operation on the exact checked-out transaction that the root opened.
 * The attempt is private to that root: it proves the same physical READ
 * COMMITTED transaction, is single-use, and is released by the root only after
 * physical settlement. Independent sources are acquired before G1; G1 supplies
 * the internal publication/Staff interval; the DB-clock deadline comes from the
 * existing 072 entry point and is enforced before and after protected work,
 * including over finite owner windows.
 */
async function withProtectedInterval<T>(
  tx: pg.PoolClient,
  request: ProtectedInterventionUseRequest,
  attempt: ProtectedInterventionUseAttempt,
  localUse: ProtectedInterventionLocalUse<T>
): Promise<T> {
  if (!isLiveAttempt(attempt) || attempt.client !== tx) throw protectedUseDenied();
  await attempt.assertSamePhysicalTransaction(tx);
  if (!attempt.take()) throw protectedUseDenied();

  const { rows: [start] } = await tx.query<{ started_at: Date }>(
    'SELECT clock_timestamp() AS started_at'
  );
  const acquired = await attempt.ledger.acquire(tx, request, release => attempt.bindRelease(release));
  if (acquired.status !== 'ACQUIRED') throw new ProtectedInterventionUseDenied(acquired.reason);
  if (acquired.releaseAfterSettlement) attempt.bindRelease(acquired.releaseAfterSettlement);

  return withKnownPublicationDenials(() => withInternalPublicationUse(tx, acquired.witness.publication, async (protectedTx) => {
    if (protectedTx !== tx) throw protectedUseDenied();

    const deadline = await readPublicationDeadline(tx, acquired.witness.publication, start!.started_at);
    if (!deadline.valid || (deadline.remainingMs !== null && deadline.remainingMs <= 0)) {
      throw new ProtectedInterventionUseDenied('PROTECTED_USE_TIME_INVALID');
    }
    let effectiveDeadline = earlierDeadline(deadline.validUntil, acquired.finiteDeadline);
    const checkBoundary = Object.assign(() => attempt.guard(() => fenceDeadline(tx, effectiveDeadline)), {
      reject: (error: Error) => attempt.reject(error),
      restrictTo(validUntil: string | null) { effectiveDeadline = earlierDeadline(effectiveDeadline, validUntil); },
    });
    Object.defineProperty(checkBoundary, 'validUntil', { get: () => effectiveDeadline });
    await checkBoundary();
    const authority = scopeInterventionAuthority(attempt, request, acquired.authorityProvider);
    try {
      const result = await localUse(protectedTx, acquired.witness, authority, checkBoundary, effectiveDeadline);
      if (attempt.failure !== null) throw attempt.failure;
      await checkBoundary();
      return result;
    } finally {
      scopedAuthorities.delete(authority);
    }
  }));
}

export interface CaregiverProtectedActor {
  readonly accountId: string;
  readonly personId: string;
}

/**
 * One exact catalog candidate in a complete-set acquisition. `UNAVAILABLE`
 * records the owner's current conclusion (including a definite missing
 * approval); it is not a fallback grant.
 */
export interface CaregiverProtectedUseSetItem {
  readonly request: ProtectedInterventionUseRequest;
  readonly status: 'ACQUIRED' | 'UNAVAILABLE';
  readonly reason: ProtectedInterventionUseDenialReason | null;
  readonly witness: ProtectedInterventionUseWitness | null;
  readonly authority: InterventionProfessionalAuthorityProvider | null;
}

export interface CaregiverProtectedUseSet {
  readonly items: readonly CaregiverProtectedUseSetItem[];
  readonly checkBoundary: ProtectedInterventionBoundaryCheck;
}

function protectedDefinitionKey(request: ProtectedInterventionUseRequest): string {
  return `${request.definition.definitionId}:${request.definition.definitionVersion}:${request.definition.contentHash}`;
}

/**
 * Acquire every considered exact candidate under one attempt in stable order,
 * nesting the existing G1 interval for each acquired publication, and run the
 * complete-set continuation inside the combined protected interval. A missing
 * approval is a recorded per-item conclusion; an invalid G1 fails the root.
 */
async function withProtectedSet(
  tx: pg.PoolClient,
  requests: readonly ProtectedInterventionUseRequest[],
  attempt: ProtectedInterventionUseAttempt,
  localUse: (set: CaregiverProtectedUseSet) => Promise<void>
): Promise<CaregiverProtectedUseSet> {
  if (!isLiveAttempt(attempt) || attempt.client !== tx) throw protectedUseDenied();
  await attempt.assertSamePhysicalTransaction(tx);
  if (!attempt.take()) throw protectedUseDenied();

  const { rows: [start] } = await tx.query<{ started_at: Date }>(
    'SELECT clock_timestamp() AS started_at'
  );
  const ordered = [...requests].sort((left, right) => protectedDefinitionKey(left).localeCompare(protectedDefinitionKey(right)));
  if (new Set(ordered.map(request => request.definition.definitionId)).size !== ordered.length) {
    throw protectedUseDenied();
  }
  const bindRelease = (release: () => Promise<void>) => attempt.bindRelease(release);
  const completeSet = await attempt.ledger.protectCatalogSet?.(tx, ordered, bindRelease);
  if (!completeSet || completeSet.members.length !== ordered.length) throw protectedUseDenied();
  let deadline = completeSet.validUntil;
  const items: CaregiverProtectedUseSetItem[] = [];
  const acquired: Array<{
    readonly witness: ProtectedInterventionUseWitness;
    readonly authority: InterventionProfessionalAuthorityProvider;
  }> = [];
  const proofIds = new Set<string>();
  for (const [index, request] of ordered.entries()) {
    const member = completeSet.members[index];
    if (member?.request !== request) throw protectedUseDenied();
    if (member.status === 'WITHOUT_APPROVAL') {
      items.push({ request, status: 'UNAVAILABLE', reason: 'PROTECTED_USE_APPROVAL_UNAVAILABLE', witness: null, authority: null });
      continue;
    }
    const result = member.acquisition;
    if (result.releaseAfterSettlement) bindRelease(result.releaseAfterSettlement);
    if (result.witness.request !== request || proofIds.has(result.witness.proof.proofId)) {
      throw protectedUseDenied('PROTECTED_USE_APPROVAL_MISMATCH');
    }
    proofIds.add(result.witness.proof.proofId);
    deadline = earlierDeadline(deadline, result.finiteDeadline);
    const authority = scopeInterventionAuthority(attempt, request, result.authorityProvider);
    acquired.push({ witness: result.witness, authority });
    items.push({
      request, status: 'ACQUIRED', reason: null,
      witness: result.witness, authority,
    });
  }

  const checkBoundary: ProtectedInterventionBoundaryCheck = Object.assign(() => attempt.guard(() => fenceDeadline(tx, deadline)), {
    reject: (error: Error) => attempt.reject(error),
    restrictTo(validUntil: string | null) { deadline = earlierDeadline(deadline, validUntil); },
  });
  Object.defineProperty(checkBoundary, 'validUntil', { get: () => deadline });
  const nest = async (index: number): Promise<void> => {
    if (index >= acquired.length) {
      await checkBoundary();
      await localUse({ items, checkBoundary });
      if (attempt.failure !== null) throw attempt.failure;
      await checkBoundary();
      return;
    }
    const current = acquired[index]!;
    await withKnownPublicationDenials(() => withInternalPublicationUse(tx, current.witness.publication, async (protectedTx) => {
      if (protectedTx !== tx) throw protectedUseDenied();
      const publication = await readPublicationDeadline(tx, current.witness.publication, start!.started_at);
      if (!publication.valid || (publication.remainingMs !== null && publication.remainingMs <= 0)) {
        throw new ProtectedInterventionUseDenied('PROTECTED_USE_TIME_INVALID');
      }
      deadline = earlierDeadline(deadline, publication.validUntil);
      await nest(index + 1);
    }));
  };
  try {
    await nest(0);
    return { items, checkBoundary };
  } finally {
    for (const { authority } of acquired) scopedAuthorities.delete(authority);
  }
}

/**
 * Root-scoped handle. It carries no client and cannot be constructed by a
 * caller; the only instance is handed to the owning `run` callback and dies
 * with its transaction.
 */
export interface CaregiverProtectedUseScope {
  protect<T>(
    request: ProtectedInterventionUseRequest,
    localUse: ProtectedInterventionLocalUse<T>
  ): Promise<T>;
  acquireSet(
    requests: readonly ProtectedInterventionUseRequest[],
    localUse: (set: CaregiverProtectedUseSet) => Promise<void>
  ): Promise<CaregiverProtectedUseSet>;
}

/**
 * Sole Phase 4 protected-write transaction root. Fixes the trusted
 * `SELF_IDENTITY` identity context on the existing WithDrizzle owner, creates
 * one private attempt bound to this physical transaction, and releases the
 * acquired protections only after that transaction has settled. Callers get
 * the same `(tx, client, scope)` triple; there is no public attempt factory,
 * no caller-chosen client and no rollback-only mode.
 */
export async function withCaregiverProtectedUseTransaction<T>(
  pool: pg.Pool,
  actor: CaregiverProtectedActor,
  run: (tx: SafetyDrizzleTx, client: pg.PoolClient, scope: CaregiverProtectedUseScope) => Promise<T>,
  ledger: ProtectedInterventionUseLedger = unavailableProductionInterventionProtectedUseLedger
): Promise<T> {
  const state: { attempt?: ProtectedInterventionUseAttempt } = {};
  let committed = false;
  let failure: unknown;
  try {
    const result = await withDrizzleIdentityTransaction(
      pool,
      { accountId: actor.accountId, personId: actor.personId, purpose: 'SELF_IDENTITY' },
      async (tx, client) => {
        const attempt = await openProtectedInterventionUseAttempt(client, ledger);
        state.attempt = attempt;
        const preserveFailure = async <Result>(operation: () => Promise<Result>): Promise<Result> => {
          try {
            return await operation();
          } catch (error) {
            if (attempt.holdsProtection) attempt.fail(error);
            throw error;
          }
        };
        try {
          const reply = await run(tx, client, {
            protect: (request, localUse) =>
              preserveFailure(() => withProtectedInterval(client, request, attempt, localUse)),
            acquireSet: (requests, localUse) =>
              preserveFailure(() => withProtectedSet(client, requests, attempt, localUse)),
          });
          if (attempt.failure !== null) throw attempt.failure;
          await client.query('SELECT 1');
          return reply;
        } finally {
          attempt.invalidate();
        }
      }
    );
    committed = true;
    return result;
  } catch (error) {
    failure = error;
    if (error instanceof Error) confirmedProtectedRollbacks.delete(error);
    throw error;
  } finally {
    const status = await state.attempt?.releaseAfterSettlement(pool, committed, failure);
    if (!committed && status === 'committed') throw new ProtectedCommitAcknowledgmentLost(failure);
  }

}

/**
 * Standalone 016 root that prepares its own exact request inside the owning
 * READ COMMITTED transaction. It uses the same private attempt and falls back
 * to the explicit-unavailable production ledger when none is supplied, so it
 * remains fail-closed by default.
 */
export async function runProtectedInterventionUse<T>(input: {
  readonly pool: pg.Pool;
  readonly scope: {
    readonly familyId: string;
    readonly accountId: string;
    readonly personId: string;
  };
  readonly prepare: (tx: pg.PoolClient) => Promise<ProtectedInterventionUseRequest>;
  readonly ledger: ProtectedInterventionUseLedger;
  readonly localUse: ProtectedInterventionLocalUse<T>;
}): Promise<T> {
  const state: { attempt: ProtectedInterventionUseAttempt | null } = { attempt: null };
  let committed = false;
  try {
    const result = await withDrizzleRlsTransaction(
      input.pool,
      {
        familyId: input.scope.familyId,
        accountId: input.scope.accountId,
        personId: input.scope.personId,
        purpose: 'FAMILY_MANAGEMENT',
      },
      async (_tx, client) => {
        const request = await input.prepare(client);
        state.attempt = await openProtectedInterventionUseAttempt(client, input.ledger);
        const result = await withProtectedInterval(client, request, state.attempt, input.localUse);
        await client.query('SELECT 1');
        if (state.attempt.failure !== null) throw state.attempt.failure;
        return result;
      }
    );
    committed = true;
    return result;
  } finally {
    const pending = state.attempt;
    if (pending !== null) await pending.releaseAfterSettlement(input.pool, committed);
  }
}
