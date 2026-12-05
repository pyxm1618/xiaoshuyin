import type pg from 'pg';
import {
  matchesCurrentProfessionalApprovalProof,
  type ProfessionalApprovalProof,
  type ProfessionalKnowledgeVersionSnapshot,
} from '../../../../../packages/domain/src/professional-knowledge.js';
import type {
  InternalPublicationUseBinding,
} from '../../../../../packages/domain/src/professional-knowledge-repository.js';
import { withDrizzleRlsTransaction } from '../db/drizzle-tx.js';
import {
  type InterventionProfessionalAuthorityProof,
  type InterventionProfessionalAuthorityProvider,
  type InterventionProfessionalAuthorityRequest,
} from './intervention-professional-authority.js';
import { withInternalPublicationUse } from './professional-knowledge.js';

/**
 * Narrow server-only consumer of an already authorized InterventionDefinition
 * use. The owner supplies the exact Definition/Knowledge/approval mapping, the
 * independent qualification and approval guarantees, and the lifetime of those
 * guarantees. Production has no such owner composition yet, so the default
 * source is UNAVAILABLE and can never authorize protected work.
 */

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
  readonly scenePackageVersion: string;
  readonly definition: ProtectedInterventionDefinitionRef;
  readonly sourceRefs: readonly string[];
  readonly approvalScope: string;
}

export interface ProtectedInterventionQualificationGuarantee {
  readonly qualificationRef: string;
  readonly scopeRef: string;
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
  | 'PROTECTED_USE_SCENE_BINDING_MISMATCH'
  | 'PROTECTED_USE_TIME_INVALID'
  | 'PROTECTED_USE_ARTIFACT_IDENTITY_MISSING';

export interface ProtectedInterventionUseLedger {
  acquire(
    tx: pg.PoolClient,
    request: ProtectedInterventionUseRequest
  ): Promise<
    | {
        readonly status: 'ACQUIRED';
        readonly witness: ProtectedInterventionUseWitness;
        readonly authorityProvider: InterventionProfessionalAuthorityProvider;
        releaseAfterSettlement(): Promise<void>;
      }
    | { readonly status: 'UNAVAILABLE'; readonly reason: ProtectedInterventionUseDenialReason }
  >;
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

function withinWindow(
  from: string,
  to: string | null,
  now: number
): boolean {
  const startsAt = instant(from);
  const endsAt = to === null ? null : instant(to);
  return (
    startsAt !== null &&
    startsAt <= now &&
    (to === null || (endsAt !== null && endsAt > now))
  );
}

/**
 * Exact mapping verification across the Definition, Knowledge semantics and
 * sources, Scene/package binding, approval/proof, reviewer/Staff, qualification
 * and time. Called with owner-supplied facts; every ambiguity denies.
 */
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

  if (
    version.scope.sceneCode !== request.definition.sceneId ||
    version.scope.scenePackageVersion !== request.scenePackageVersion ||
    proof.scope.sceneCode !== request.definition.sceneId ||
    proof.scope.scenePackageVersion !== request.scenePackageVersion
  ) {
    return 'PROTECTED_USE_SCENE_MISMATCH';
  }

  if (!sameRefs(version.sources.map((source) => source.sourceRef), request.sourceRefs)) {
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
  const publishedAt = version.releasedAt ?? proof.effectiveFrom;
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
    publishedAt,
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
 * both are released only after the caller's transaction has settled.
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
    async acquire(_tx, request) {
      const now = (input.now ?? Date.now)();
      const qualification = await input.qualification.acquire(request, _tx);
      if (qualification.status !== 'ACQUIRED') {
        return { status: 'UNAVAILABLE', reason: 'PROTECTED_USE_QUALIFICATION_UNAVAILABLE' } as const;
      }
      const approval = await input.approval.acquire(request, _tx);
      if (approval.status !== 'ACQUIRED') {
        await qualification.release();
        return { status: 'UNAVAILABLE', reason: 'PROTECTED_USE_APPROVAL_UNAVAILABLE' } as const;
      }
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
        await approval.release();
        await qualification.release();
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
        async releaseAfterSettlement() {
          await approval.release();
          await qualification.release();
        },
      } as const;
    },
  };
}

export class ProtectedInterventionUseDenied extends Error {
  readonly code = 'INTERVENTION_PROTECTED_USE_UNAVAILABLE';
  readonly statusCode = 409;
  constructor(readonly reason: ProtectedInterventionUseDenialReason) {
    super(reason);
  }
}

type AcquiredProtectedInterventionUse = Extract<
  Awaited<ReturnType<ProtectedInterventionUseLedger['acquire']>>,
  { status: 'ACQUIRED' }
>;

/**
 * Root-owned protected interval. The owning READ COMMITTED transaction is
 * created here; the exact request is prepared inside it, the independent
 * guarantees are acquired before the G1 publication locks, facts/evaluator/audit
 * run inside the callback, and guarantees are released only after the
 * transaction has actually settled.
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
  readonly localUse: (
    tx: pg.PoolClient,
    witness: ProtectedInterventionUseWitness,
    authority: InterventionProfessionalAuthorityProvider
  ) => Promise<T>;
}): Promise<T> {
  const state: { acquired: AcquiredProtectedInterventionUse | null } = { acquired: null };
  try {
    return await withDrizzleRlsTransaction(
      input.pool,
      {
        familyId: input.scope.familyId,
        accountId: input.scope.accountId,
        personId: input.scope.personId,
        purpose: 'FAMILY_MANAGEMENT',
      },
      async (_tx, client) => {
        const request = await input.prepare(client);
        const result = await input.ledger.acquire(client, request);
        if (result.status !== 'ACQUIRED') {
          throw new ProtectedInterventionUseDenied(result.reason);
        }
        state.acquired = result;
        return withInternalPublicationUse(client, result.witness.publication, (protectedTx) =>
          input.localUse(protectedTx, result.witness, result.authorityProvider)
        );
      }
    );
  } finally {
    const pending = state.acquired;
    if (pending !== null) await pending.releaseAfterSettlement();
  }
}
