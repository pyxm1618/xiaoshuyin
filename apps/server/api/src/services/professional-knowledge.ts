import { createHmac } from 'node:crypto';
/**
 * Slice 17 Professional Knowledge command/application service.
 *
 * Production authority defaults fail closed. Tests may inject protocol fakes,
 * but no environment flag/configuration can select synthetic authority.
 */
import type pg from 'pg';
import { requireFamilyAction } from '../authz.js';
import {
  appendConsumedProfessionalApprovalEvidence,
  appendProfessionalKnowledgeAudit,
  appendProfessionalKnowledgeAuthorityDenialReceipt,
  appendProfessionalKnowledgeReviewEvidence,
  applyProfessionalKnowledgeDependencyState,
  createProfessionalKnowledgeCandidate,
  createProfessionalKnowledgeSuccessor,
  editProfessionalKnowledgeCandidate,
  hashPayload,
  hashProfessionalKnowledgeApprovalBinding,
  getIdempotencyKey,
  getProfessionalKnowledgePredecessorId,
  getProfessionalKnowledgeCreatorIdentity,
  lockProfessionalKnowledgeVersion,
  runInternalPublicationUse,
  type InternalPublicationUseBinding,
  markProfessionalKnowledgeVersionSuperseded,
  readProfessionalKnowledgeAuditHistory,
  releaseProfessionalKnowledgeVersionWithApprovalEvidence,
  resolveProfessionalReviewStaffAuthority,
  retireProfessionalKnowledgeVersion,
  setProfessionalKnowledgeAdminContext,
  evaluateProfessionalKnowledgeEligibility,
  projectProfessionalKnowledgeDependencyImpact,
  validateProfessionalApproval,
  validateProfessionalQualification,
  validateProfessionalKnowledgeVersionContract,
  type ProfessionalApprovalProof,
  type ProfessionalApprovalProvider,
  type ProfessionalApprovalProviderResult,
  type ProfessionalApprovalValidation,
  type ProfessionalKnowledgeScopeMetadata,
  type ProfessionalKnowledgeSourceSnapshot,
  type ProfessionalKnowledgeVersionSnapshot,
  type ProfessionalQualificationProvider,
  type ProfessionalQualificationResult,
} from '@xiaoshuyin/domain';
import {
  resolveDigitalUseProfessionalKnowledgeBinding,
} from '@xiaoshuyin/scenes/digital-use';
import {
  runIdempotentCommandInTransaction,
  type CommandOutcome,
} from '../idempotency.js';
import {
  assertIdentityContextMatches,
  withIdentityTransaction,
  withProfessionalKnowledgeAdminTransaction,
} from '../db/tx.js';
import { getExactInterventionDefinition } from '../../../../../packages/domain/src/intervention-definition-repository.js';

export const unavailableProductionProfessionalApprovalProvider:
  ProfessionalApprovalProvider = {
    async resolve(): Promise<ProfessionalApprovalProviderResult> {
      return { status: 'UNAVAILABLE', reason: 'PROVIDER_UNAVAILABLE' };
    },
    async revalidate(): Promise<ProfessionalApprovalProviderResult> {
      return { status: 'UNAVAILABLE', reason: 'PROVIDER_UNAVAILABLE' };
    },
  };

export const unavailableProductionProfessionalQualificationProvider:
  ProfessionalQualificationProvider = {
    async resolve(): Promise<ProfessionalQualificationResult> {
      return {
        status: 'UNAVAILABLE',
        reason: 'APPROVED PROFESSIONAL REVIEWER — UNASSIGNED',
      };
    },
  };

function conflict(code: string): never {
  throw Object.assign(new Error(code), { code, statusCode: 409 });
}

function unavailable(dependency: string): never {
  throw Object.assign(new Error(dependency), {
    code: 'DEPENDENCY_UNAVAILABLE',
    dependency,
    statusCode: 503,
  });
}

function signProfessionalKnowledgeCommit(payload: string): { keyId: string; mac: Buffer } {
  const keyId = process.env['PROFESSIONAL_KNOWLEDGE_COMMIT_KEY_ID'];
  const secret = process.env['PROFESSIONAL_KNOWLEDGE_COMMIT_KEY'];
  if (!keyId || !/^[a-zA-Z0-9_-]{1,64}$/.test(keyId) ||
      !secret || !/^[a-f0-9]{64}$/.test(secret)) {
    unavailable('PROFESSIONAL_KNOWLEDGE_TRUSTED_COMMIT');
  }
  return {
    keyId,
    mac: createHmac('sha256', Buffer.from(secret, 'hex')).update(`${keyId}:${payload}`, 'utf8').digest(),
  };
}

function invalidAuthority(reason: string): never {
  throw Object.assign(new Error(reason), {
    code: 'PROFESSIONAL_AUTHORITY_INVALID',
    reason,
    statusCode: 403,
  });
}

function assertVersionContract(version: ProfessionalKnowledgeVersionSnapshot): void {
  const issues = validateProfessionalKnowledgeVersionContract(version);
  if (issues.length > 0) {
    throw Object.assign(new Error('PROFESSIONAL_KNOWLEDGE_CONTRACT_INVALID'), {
      code: 'PROFESSIONAL_KNOWLEDGE_CONTRACT_INVALID',
      issues,
      statusCode: 422,
    });
  }
}

function commandResult<T>(outcome: CommandOutcome): T {
  if (outcome.action === 'MISMATCH') conflict('IDEMPOTENCY_PAYLOAD_MISMATCH');
  return outcome.body as T;
}

/**
 * Bind the caller-supplied personId to the authoritative account-derived
 * identity already established by the transaction. Rejects BEFORE any business
 * write or idempotency result, so a mismatched identity leaves no partial
 * business, revision, idempotency or audit state.
 */
async function assertActorIdentityBinding(
  tx: pg.PoolClient,
  input: { accountId: string; personId: string }
): Promise<void> {
  await assertIdentityContextMatches(tx, {
    accountId: input.accountId,
    personId: input.personId,
    purpose: 'PROFESSIONAL_KNOWLEDGE_ADMIN',
  });
}

export interface CandidatePayload {
  knowledgeKey: string;
  semanticVersion: string;
  content: Readonly<Record<string, unknown>>;
  contentHash: string;
  sourceSetHash: string;
  sources: readonly ProfessionalKnowledgeSourceSnapshot[];
  scope: ProfessionalKnowledgeScopeMetadata;
}

export type SuccessorCandidatePayload = Omit<CandidatePayload, 'knowledgeKey'>;

export async function createKnowledgeCandidate(input: {
  pool: pg.Pool;
  accountId: string;
  personId: string;
  assignmentId: string;
  idempotencyKey: string;
  candidate: CandidatePayload;
}): Promise<{ knowledgeId: string; versionId: string; revision: number }> {
  return withIdentityTransaction(
    input.pool,
    { accountId: input.accountId, purpose: 'PROFESSIONAL_KNOWLEDGE_ADMIN' },
    async (tx) => {
      const requestHash = hashPayload({
        command: 'PROFESSIONAL_KNOWLEDGE_CANDIDATE_CREATE',
        actor: { personId: input.personId, assignmentId: input.assignmentId },
        candidate: input.candidate,
      });
      const outcome = await runIdempotentCommandInTransaction(
        tx,
        {
          accountId: input.accountId,
          personId: input.personId,
          purpose: 'PROFESSIONAL_KNOWLEDGE_ADMIN',
          commandType: 'PROFESSIONAL_KNOWLEDGE_CANDIDATE_CREATE',
          idempotencyKey: input.idempotencyKey,
          requestHash,
        },
        async () => {
          // Settled replay and semantic mismatch are decided by the shared
          // idempotency owner before Staff/revision-sensitive execution.
          await setProfessionalKnowledgeAdminContext(tx, input.assignmentId);
          const created = await createProfessionalKnowledgeCandidate(tx, {
            ...input.candidate,
            accountId: input.accountId,
            personId: input.personId,
          });
          const version = await lockProfessionalKnowledgeVersion(tx, created.versionId);
          if (!version) throw new Error('PROFESSIONAL_KNOWLEDGE_CREATE_READBACK_FAILED');
          assertVersionContract(version);
          await appendProfessionalKnowledgeAudit(tx, {
            actorAccountId: input.accountId,
            eventType: 'PROFESSIONAL_KNOWLEDGE_CANDIDATE_CREATED',
            versionId: created.versionId,
            metadata: {
              knowledgeId: created.knowledgeId,
              semanticVersion: input.candidate.semanticVersion,
              contentHash: input.candidate.contentHash,
              sourceSetHash: input.candidate.sourceSetHash,
              revision: created.revision,
            },
          });
          return { status: 201, body: created };
        }
      );
      return commandResult(outcome);
    }
  );
}

export async function editKnowledgeCandidate(input: {
  pool: pg.Pool;
  accountId: string;
  personId: string;
  assignmentId: string;
  idempotencyKey: string;
  versionId: string;
  expectedRevision: number;
  content: Readonly<Record<string, unknown>>;
  contentHash: string;
  sourceSetHash: string;
  sources: readonly ProfessionalKnowledgeSourceSnapshot[];
  scope: ProfessionalKnowledgeScopeMetadata;
}): Promise<{ versionId: string; revision: number }> {
  return withIdentityTransaction(
    input.pool,
    { accountId: input.accountId, purpose: 'PROFESSIONAL_KNOWLEDGE_ADMIN' },
    async (tx) => {
      await assertActorIdentityBinding(tx, input);
      const requestHash = hashPayload({
        command: 'PROFESSIONAL_KNOWLEDGE_CANDIDATE_EDIT',
        actor: { personId: input.personId, assignmentId: input.assignmentId },
        versionId: input.versionId,
        expectedRevision: input.expectedRevision,
        content: input.content,
        contentHash: input.contentHash,
        sourceSetHash: input.sourceSetHash,
        sources: input.sources,
        scope: input.scope,
      });
      const outcome = await runIdempotentCommandInTransaction(
        tx,
        {
          accountId: input.accountId,
          personId: input.personId,
          purpose: 'PROFESSIONAL_KNOWLEDGE_ADMIN',
          commandType: 'PROFESSIONAL_KNOWLEDGE_CANDIDATE_EDIT',
          idempotencyKey: input.idempotencyKey,
          requestHash,
        },
        async () => {
          // Settled replay and semantic mismatch are decided by the shared
          // idempotency owner before Staff/revision-sensitive execution.
          await setProfessionalKnowledgeAdminContext(tx, input.assignmentId);
          const revision = await editProfessionalKnowledgeCandidate(tx, {
            versionId: input.versionId,
            expectedRevision: input.expectedRevision,
            content: input.content,
            contentHash: input.contentHash,
            sourceSetHash: input.sourceSetHash,
            sources: input.sources,
            scope: input.scope,
          });
          const version = await lockProfessionalKnowledgeVersion(tx, input.versionId);
          if (!version) throw new Error('PROFESSIONAL_KNOWLEDGE_EDIT_READBACK_FAILED');
          assertVersionContract(version);
          await appendProfessionalKnowledgeAudit(tx, {
            actorAccountId: input.accountId,
            eventType: 'PROFESSIONAL_KNOWLEDGE_CANDIDATE_EDITED',
            versionId: input.versionId,
            metadata: {
              semanticVersion: version.semanticVersion,
              contentHash: version.contentHash,
              sourceSetHash: version.sourceSetHash,
              revision,
            },
          });
          return { status: 200, body: { versionId: input.versionId, revision } };
        }
      );
      return commandResult(outcome);
    }
  );
}

async function readProfessionalAuthorityClock(tx: pg.PoolClient, now?: Date) {
  const { rows: [clock] } = await tx.query<{ authority_at: Date }>(
    'SELECT clock_timestamp() AS authority_at'
  );
  if (!clock) unavailable('PROFESSIONAL_KNOWLEDGE_TRUSTED_COMMIT');
  const validatedAt = now ?? clock.authority_at;
  return {
    validatedAt,
    // An injected authority clock advances from this validation sample.
    // Live submissions always use the database wall clock without an offset.
    authorityClockOffsetMs: now === undefined
      ? 0
      : validatedAt.getTime() - clock.authority_at.getTime(),
  };
}

async function requireQualification(input: {
  tx: pg.PoolClient;
  provider: ProfessionalQualificationProvider;
  qualificationRef: string;
  reviewerIdentity: string;
  reviewerAccountId: string;
  reviewerPersonId: string;
  scope: Parameters<ProfessionalQualificationProvider['resolve']>[0]['scope'];
  now?: Date;
}): Promise<{
  qualification: Extract<ProfessionalQualificationResult, { status: 'RESOLVED' }>;
  validatedAt: Date;
  authorityClockOffsetMs: number;
}> {
  let result: ProfessionalQualificationResult;
  try {
    result = await input.provider.resolve({
      qualificationRef: input.qualificationRef,
      reviewerIdentity: input.reviewerIdentity,
      reviewerAccountId: input.reviewerAccountId,
      reviewerPersonId: input.reviewerPersonId,
      scope: input.scope,
    });
  } catch {
    unavailable('PROFESSIONAL_QUALIFICATION');
  }
  const clock = await readProfessionalAuthorityClock(input.tx, input.now);
  const validation = validateProfessionalQualification({
    result,
    expected: {
      qualificationRef: input.qualificationRef,
      reviewerIdentity: input.reviewerIdentity,
      reviewerAccountId: input.reviewerAccountId,
      reviewerPersonId: input.reviewerPersonId,
      scope: input.scope,
    },
    now: clock.validatedAt,
  });
  if (validation.status === 'UNAVAILABLE') unavailable(validation.dependency);
  if (validation.status === 'INVALID') invalidAuthority(validation.reason);
  return { qualification: validation.qualification, ...clock };
}

export async function recordKnowledgeReview(input: {
  pool: pg.Pool;
  accountId: string;
  personId: string;
  assignmentId: string;
  idempotencyKey: string;
  versionId: string;
  expectedRevision: number;
  reviewerIdentity: string;
  qualificationRef: string;
  qualificationProvider?: ProfessionalQualificationProvider;
  outcome: 'REVIEWED' | 'NEEDS_REVIEW' | 'NO_MATERIAL_IMPACT';
  reasonCode?: string | null;
  reviewedAt?: Date;
  /** deterministic authority clock injection; not part of caller command semantics */
  now?: Date;
}): Promise<{ versionId: string; revision: number; reviewState: string; validityState: string }> {
  const qualificationProvider =
    input.qualificationProvider ?? unavailableProductionProfessionalQualificationProvider;

  return withIdentityTransaction(
    input.pool,
    { accountId: input.accountId, purpose: 'PROFESSIONAL_KNOWLEDGE_ADMIN' },
    async (tx) => {
      const requestHash = hashPayload({
        command: 'PROFESSIONAL_KNOWLEDGE_REVIEW_RECORD',
        actor: { personId: input.personId, assignmentId: input.assignmentId },
        versionId: input.versionId,
        expectedRevision: input.expectedRevision,
        reviewerIdentity: input.reviewerIdentity,
        qualificationRef: input.qualificationRef,
        outcome: input.outcome,
        reasonCode: input.reasonCode ?? null,
        reviewedAt: input.reviewedAt?.toISOString() ?? null,
      });
      const outcome = await runIdempotentCommandInTransaction(
        tx,
        {
          accountId: input.accountId,
          personId: input.personId,
          purpose: 'PROFESSIONAL_KNOWLEDGE_ADMIN',
          commandType: 'PROFESSIONAL_KNOWLEDGE_REVIEW_RECORD',
          idempotencyKey: input.idempotencyKey,
          requestHash,
        },
        async () => {
          // Settled replay and semantic mismatch are decided by the shared
          // idempotency owner before Staff/revision-sensitive execution.
          await setProfessionalKnowledgeAdminContext(tx, input.assignmentId);
          const version = await lockProfessionalKnowledgeVersion(tx, input.versionId);
          if (!version || version.revision !== input.expectedRevision) {
            conflict('PROFESSIONAL_KNOWLEDGE_STALE_REVISION');
          }

          const creator = await getProfessionalKnowledgeCreatorIdentity(tx, version.id);
          if (creator === null) {
            conflict('PROFESSIONAL_KNOWLEDGE_STALE_REVISION');
          }
          if (
            creator.accountId === input.accountId ||
            creator.personId === input.personId
          ) {
            invalidAuthority('PROFESSIONAL_KNOWLEDGE_SELF_REVIEW_FORBIDDEN');
          }

          const staff = await resolveProfessionalReviewStaffAuthority(tx, {
            assignmentRef: input.assignmentId,
            accountId: input.accountId,
            personId: input.personId,
          });
          if (staff.status === 'INVALID') invalidAuthority('STAFF_AUTHORITY_INVALID');
          if (staff.status === 'UNAVAILABLE') unavailable('STAFF_AUTHORITY');

          const scope = {
            product: version.scope.product,
            sceneCode: version.scope.sceneCode,
            scenePackageVersion: version.scope.scenePackageVersion,
            stages: version.scope.stages,
            ageBands: version.scope.ageBands,
            locale: version.scope.locale,
          } as const;
          const { qualification, validatedAt, authorityClockOffsetMs } = await requireQualification({
            tx,
            provider: qualificationProvider,
            qualificationRef: input.qualificationRef,
            reviewerIdentity: input.reviewerIdentity,
            reviewerAccountId: input.accountId,
            reviewerPersonId: input.personId,
            scope,
            ...(input.now === undefined ? {} : { now: input.now }),
          });

          const reviewedAt = input.reviewedAt ?? validatedAt;
          if (!Number.isFinite(reviewedAt.getTime()) || reviewedAt > validatedAt) {
            invalidAuthority('REVIEWED_AT_INVALID');
          }

          const next =
            input.outcome === 'NEEDS_REVIEW'
              ? { reviewState: 'NEEDS_REVIEW' as const, validityState: 'UNKNOWN' as const }
              : { reviewState: 'CURRENT' as const, validityState: 'VALID' as const };

          const revision = await appendProfessionalKnowledgeReviewEvidence(tx, {
            version,
            reviewerIdentity: input.reviewerIdentity,
            qualificationRef: qualification.qualificationRef,
            authorization: {
              accountId: input.accountId,
              personId: input.personId,
              assignmentId: input.assignmentId,
              idempotencyKeyHash: hashPayload(input.idempotencyKey),
              requestHash,
              authorityClockOffsetMs,
              qualificationValidFrom: qualification.validFrom,
              qualificationValidTo: qualification.validTo,
              sign: signProfessionalKnowledgeCommit,
            },
            reviewOutcome: input.outcome,
            reviewReasonCode: input.reasonCode ?? null,
            reviewedAt,
            nextReviewState: next.reviewState,
            nextValidityState: next.validityState,
          });
          return {
            status: 200,
            body: {
              versionId: version.id,
              revision,
              reviewState: next.reviewState,
              validityState: next.validityState,
            },
          };
        }
      );
      return commandResult(outcome);
    }
  );
}

export async function readProfessionalApprovalProvider(
  provider: ProfessionalApprovalProvider,
  version: ProfessionalKnowledgeVersionSnapshot,
  mode: 'RESOLVE' | 'REVALIDATE',
  proofId?: string,
): Promise<ProfessionalApprovalProviderResult> {
  const request = {
    knowledgeId: version.knowledgeId,
    semanticVersion: version.semanticVersion,
    contentHash: version.contentHash,
    sourceSetHash: version.sourceSetHash,
    semanticBindingHash: hashProfessionalKnowledgeApprovalBinding(version),
  };
  try {
    if (mode === 'RESOLVE') return await provider.resolve(request);
    if (!proofId) return { status: 'INVALID', reason: 'PROOF_ID_REQUIRED' };
    return await provider.revalidate({ ...request, proofId });
  } catch {
    return { status: 'UNAVAILABLE', reason: 'TRANSPORT' };
  }
}

export async function readProfessionalQualificationProvider(
  provider: ProfessionalQualificationProvider,
  proof: ProfessionalApprovalProof,
): Promise<ProfessionalQualificationResult> {
  try {
    return await provider.resolve({
      qualificationRef: proof.qualificationRef,
      reviewerIdentity: proof.reviewerIdentity,
      reviewerAccountId: proof.reviewerAccountId,
      reviewerPersonId: proof.reviewerPersonId,
      scope: proof.qualificationScope,
    });
  } catch {
    return { status: 'UNAVAILABLE', reason: 'PROFESSIONAL_QUALIFICATION_UNAVAILABLE' };
  }
}

export async function resolveAndValidateKnowledgeApproval(input: {
  tx: pg.PoolClient;
  version: ProfessionalKnowledgeVersionSnapshot;
  provider: ProfessionalApprovalProvider;
  qualificationProvider: ProfessionalQualificationProvider;
  mode: 'RESOLVE' | 'REVALIDATE';
  proofId?: string;
  now?: Date;
}): Promise<Exclude<ProfessionalApprovalValidation, { status: 'VALID' }> |
    (Extract<ProfessionalApprovalValidation, { status: 'VALID' }> & {
      qualification: Extract<ProfessionalQualificationResult, { status: 'RESOLVED' }>;
      validatedAt: Date;
      authorityClockOffsetMs: number;
    })> {
  if (input.mode === 'REVALIDATE' && !input.proofId) {
    return { status: 'INVALID', reason: 'APPROVAL_PROOF_ID_REQUIRED' };
  }
  const providerResult = await readProfessionalApprovalProvider(
    input.provider, input.version, input.mode, input.proofId,
  );
  if (providerResult.status === 'INVALID') {
    return { status: 'INVALID', reason: `APPROVAL:${providerResult.reason}` };
  }
  if (providerResult.status === 'UNAVAILABLE') {
    return { status: 'UNAVAILABLE', dependency: `APPROVAL:${providerResult.reason}` };
  }

  const proof = providerResult.proof;
  if (
    input.mode === 'REVALIDATE' &&
    input.proofId !== undefined &&
    proof.proofId !== input.proofId
  ) {
    return { status: 'INVALID', reason: 'APPROVAL_PROOF_ID_MISMATCH' };
  }

  const staff = await resolveProfessionalReviewStaffAuthority(input.tx, {
    assignmentRef: proof.staffAssignmentRef,
    accountId: proof.reviewerAccountId,
    personId: proof.reviewerPersonId,
  });
  if (staff.status === 'INVALID') {
    return { status: 'INVALID', reason: 'STAFF_AUTHORITY_INVALID' };
  }
  if (staff.status === 'UNAVAILABLE') {
    return { status: 'UNAVAILABLE', dependency: 'STAFF_AUTHORITY' };
  }

  const qualification = await readProfessionalQualificationProvider(input.qualificationProvider, proof);
  const clock = await readProfessionalAuthorityClock(input.tx, input.now);
  const validation = validateProfessionalApproval({
    version: input.version,
    provider: providerResult,
    staffAuthority: staff,
    qualification,
    now: clock.validatedAt,
  });
  if (validation.status !== 'VALID') return validation;
  if (qualification.status !== 'RESOLVED') throw new Error('Validated approval requires resolved qualification');
  return { ...validation, qualification, ...clock };
}

/**
 * Used by release only after final external revalidation. The snapshot is
 * evidence of the consumed proof, never a local Approval Authority.
 */
export async function persistValidatedApprovalEvidence(
  tx: pg.PoolClient,
  versionId: string,
  validation: ProfessionalApprovalValidation,
  sceneBindingRef: {
    readonly sceneCode: string;
    readonly scenePackageVersion: string;
    readonly knowledgeId: string;
    readonly semanticVersion: string;
    readonly contentHash: string;
    readonly sourceSetHash: string;
  }
): Promise<void> {
  if (validation.status !== 'VALID') {
    throw new Error('PROFESSIONAL_APPROVAL_MUST_BE_VALID');
  }
  await appendConsumedProfessionalApprovalEvidence(
    tx, versionId, validation.proof, sceneBindingRef
  );
}

export async function createKnowledgeSuccessor(input: {
  pool: pg.Pool;
  accountId: string;
  personId: string;
  assignmentId: string;
  idempotencyKey: string;
  knowledgeId: string;
  predecessorVersionId: string;
  expectedPredecessorRevision: number;
  candidate: SuccessorCandidatePayload;
}): Promise<{ versionId: string; revision: number }> {
  return withIdentityTransaction(
    input.pool,
    { accountId: input.accountId, purpose: 'PROFESSIONAL_KNOWLEDGE_ADMIN' },
    async (tx) => {
      const requestHash = hashPayload({
        command: 'PROFESSIONAL_KNOWLEDGE_SUCCESSOR_CREATE',
        actor: { personId: input.personId, assignmentId: input.assignmentId },
        knowledgeId: input.knowledgeId,
        predecessorVersionId: input.predecessorVersionId,
        expectedPredecessorRevision: input.expectedPredecessorRevision,
        candidate: input.candidate,
      });
      const outcome = await runIdempotentCommandInTransaction(
        tx,
        {
          accountId: input.accountId,
          personId: input.personId,
          purpose: 'PROFESSIONAL_KNOWLEDGE_ADMIN',
          commandType: 'PROFESSIONAL_KNOWLEDGE_SUCCESSOR_CREATE',
          idempotencyKey: input.idempotencyKey,
          requestHash,
        },
        async () => {
          // Settled replay and semantic mismatch are decided by the shared
          // idempotency owner before Staff/revision-sensitive execution.
          await setProfessionalKnowledgeAdminContext(tx, input.assignmentId);
          const created = await createProfessionalKnowledgeSuccessor(tx, {
            knowledgeId: input.knowledgeId,
            predecessorVersionId: input.predecessorVersionId,
            expectedPredecessorRevision: input.expectedPredecessorRevision,
            ...input.candidate,
            accountId: input.accountId,
            personId: input.personId,
          });
          const version = await lockProfessionalKnowledgeVersion(tx, created.versionId);
          if (!version) {
            throw new Error('PROFESSIONAL_KNOWLEDGE_SUCCESSOR_READBACK_FAILED');
          }
          assertVersionContract(version);
          await appendProfessionalKnowledgeAudit(tx, {
            actorAccountId: input.accountId,
            eventType: 'PROFESSIONAL_KNOWLEDGE_CANDIDATE_CREATED',
            versionId: created.versionId,
            metadata: {
              knowledgeId: input.knowledgeId,
              predecessorVersionId: input.predecessorVersionId,
              semanticVersion: input.candidate.semanticVersion,
              contentHash: input.candidate.contentHash,
              sourceSetHash: input.candidate.sourceSetHash,
              revision: created.revision,
            },
          });
          return { status: 201, body: created };
        }
      );
      return commandResult(outcome);
    }
  );
}

export async function createKnowledgeSuccessorInTransaction(
  tx: pg.PoolClient,
  input: Parameters<typeof createProfessionalKnowledgeSuccessor>[1]
) {
  return createProfessionalKnowledgeSuccessor(tx, input);
}

export async function reassertProfessionalKnowledgeAdminContext(
  tx: pg.PoolClient,
  assignmentId: string
): Promise<void> {
  await setProfessionalKnowledgeAdminContext(tx, assignmentId);
}


export type KnowledgeSceneBindingResolver = (
  scenePackageVersion: string
) => ReturnType<typeof resolveDigitalUseProfessionalKnowledgeBinding>;

export type KnowledgeInterventionResolver = (
  tx: pg.PoolClient,
  ref: NonNullable<ProfessionalKnowledgeScopeMetadata['interventionDefinitionRef']>
) => Promise<
  | { readonly status: 'RESOLVED'; readonly ref: NonNullable<ProfessionalKnowledgeScopeMetadata['interventionDefinitionRef']> }
  | { readonly status: 'INVALID'; readonly reason: string }
  | { readonly status: 'UNAVAILABLE'; readonly reason: string }
>;

export const resolveCurrentInterventionDefinition:
  KnowledgeInterventionResolver = async (tx, ref) => {
    try {
      const definition = await getExactInterventionDefinition(
        tx,
        {
          id: ref.definitionId,
          version: ref.definitionVersion,
          contentHash: ref.contentHash,
        },
        false
      );
      if (definition === null) {
        return { status: 'INVALID', reason: 'INTERVENTION_DEFINITION_NOT_EXACT' };
      }
      if (definition.state !== 'CURRENT') {
        if (
          definition.state === 'CANDIDATE' ||
          definition.state === 'SUPERSEDED' ||
          definition.state === 'RETIRED'
        ) {
          return {
            status: 'INVALID',
            reason: `INTERVENTION_DEFINITION_${definition.state}`,
          };
        }
        return {
          status: 'INVALID',
          reason: 'INTERVENTION_DEFINITION_INVALID',
        };
      }
      return {
        status: 'RESOLVED',
        ref: {
          definitionId: definition.id,
          definitionVersion: definition.version,
          contentHash: definition.contentHash,
        },
      };
    } catch {
      return { status: 'UNAVAILABLE', reason: 'INTERVENTION_DEFINITION_DEPENDENCY_UNAVAILABLE' };
    }
  };

function exactSceneBindingForVersion(
  version: ProfessionalKnowledgeVersionSnapshot,
  resolver: KnowledgeSceneBindingResolver
) {
  let binding: ReturnType<KnowledgeSceneBindingResolver>;
  try {
    binding = resolver(version.scope.scenePackageVersion);
  } catch {
    return { status: 'UNAVAILABLE' as const, reason: 'SCENE_BINDING_RESOLVER_FAILURE' };
  }
  if (binding.status !== 'RESOLVED') return binding;
  if (
    binding.sceneCode !== version.scope.sceneCode ||
    binding.scenePackageVersion !== version.scope.scenePackageVersion
  ) {
    return { status: 'INVALID' as const, reason: 'SCENE_PACKAGE_IDENTITY_MISMATCH' };
  }
  const exact = binding.refs.some(
    (ref) =>
      ref.knowledgeId === version.knowledgeId &&
      ref.semanticVersion === version.semanticVersion &&
      ref.contentHash === version.contentHash &&
      ref.sourceSetHash === version.sourceSetHash
  );
  return exact ? binding : { status: 'INVALID' as const, reason: 'KNOWLEDGE_NOT_BOUND' };
}

type ReleaseAuthorityDenial = Parameters<
  typeof appendProfessionalKnowledgeAuthorityDenialReceipt
>[1];

function classifyReleaseAuthorityDenial(error: unknown): Omit<ReleaseAuthorityDenial, 'versionId' | 'denialFingerprint'> | null {
  const value = error as { code?: unknown; reason?: unknown; dependency?: unknown; message?: unknown };
  const code = typeof value?.code === 'string' ? value.code : '';
  const reason = typeof value?.reason === 'string'
    ? value.reason
    : typeof value?.message === 'string' ? value.message : '';
  const dependency = typeof value?.dependency === 'string' ? value.dependency : '';

  if (
    code === '42501' &&
    (
      reason.includes('PROFESSIONAL_REVIEW_ASSIGNMENT_REQUIRED') ||
      reason.includes('PROFESSIONAL_REVIEW_TARGET_AUTHORITY_REQUIRED')
    )
  ) {
    return {
      decisionCategory: 'INVALID',
      reasonCode: 'STAFF_AUTHORITY_INVALID',
      dependencyCategory: 'STAFF_AUTHORITY',
    };
  }

  if (code === '42501' && reason === 'PROFESSIONAL_KNOWLEDGE_COMMIT_QUALIFICATION_INVALID') {
    return {
      decisionCategory: 'INVALID',
      reasonCode: 'PROFESSIONAL_QUALIFICATION_INVALID',
      dependencyCategory: 'PROFESSIONAL_QUALIFICATION',
    };
  }
  if (code === '42501' && reason === 'PROFESSIONAL_KNOWLEDGE_COMMIT_APPROVAL_INVALID') {
    return {
      decisionCategory: 'INVALID',
      reasonCode: 'APPROVAL_INVALID',
      dependencyCategory: 'APPROVAL',
    };
  }

  if (code === 'PROFESSIONAL_AUTHORITY_INVALID') {
    if (reason === 'APPROVAL_PROOF_ID_MISMATCH') {
      return {
        decisionCategory: 'INVALID',
        reasonCode: 'APPROVAL_PROOF_ID_MISMATCH',
        dependencyCategory: 'APPROVAL',
      };
    }
    if (reason.startsWith('STAFF_AUTHORITY')) {
      return {
        decisionCategory: 'INVALID',
        reasonCode: 'STAFF_AUTHORITY_INVALID',
        dependencyCategory: 'STAFF_AUTHORITY',
      };
    }
    if (reason.startsWith('PROFESSIONAL_QUALIFICATION')) {
      return {
        decisionCategory: 'INVALID',
        reasonCode: 'PROFESSIONAL_QUALIFICATION_INVALID',
        dependencyCategory: 'PROFESSIONAL_QUALIFICATION',
      };
    }
    if (reason.startsWith('SCENE_PACKAGE_BINDING')) {
      return {
        decisionCategory: 'INVALID',
        reasonCode: 'SCENE_PACKAGE_BINDING_INVALID',
        dependencyCategory: 'SCENE_PACKAGE_BINDING',
      };
    }
    if (reason.startsWith('INTERVENTION_DEFINITION')) {
      return {
        decisionCategory: 'INVALID',
        reasonCode: 'INTERVENTION_DEFINITION_INVALID',
        dependencyCategory: 'INTERVENTION_DEFINITION',
      };
    }
    return {
      decisionCategory: 'INVALID',
      reasonCode: 'APPROVAL_INVALID',
      dependencyCategory: 'APPROVAL',
    };
  }

  if (code === 'DEPENDENCY_UNAVAILABLE') {
    if (dependency.startsWith('APPROVAL:')) {
      return {
        decisionCategory: 'UNAVAILABLE',
        reasonCode: 'APPROVAL_UNAVAILABLE',
        dependencyCategory: 'APPROVAL',
      };
    }
    if (dependency === 'STAFF_AUTHORITY') {
      return {
        decisionCategory: 'UNAVAILABLE',
        reasonCode: 'STAFF_AUTHORITY_UNAVAILABLE',
        dependencyCategory: 'STAFF_AUTHORITY',
      };
    }
    if (dependency === 'PROFESSIONAL_QUALIFICATION') {
      return {
        decisionCategory: 'UNAVAILABLE',
        reasonCode: 'PROFESSIONAL_QUALIFICATION_UNAVAILABLE',
        dependencyCategory: 'PROFESSIONAL_QUALIFICATION',
      };
    }
    if (dependency === 'SCENE_PACKAGE_BINDING') {
      return {
        decisionCategory: 'UNAVAILABLE',
        reasonCode: 'SCENE_PACKAGE_BINDING_UNAVAILABLE',
        dependencyCategory: 'SCENE_PACKAGE_BINDING',
      };
    }
    if (dependency === 'INTERVENTION_DEFINITION') {
      return {
        decisionCategory: 'UNAVAILABLE',
        reasonCode: 'INTERVENTION_DEFINITION_UNAVAILABLE',
        dependencyCategory: 'INTERVENTION_DEFINITION',
      };
    }
  }
  return null;
}

export async function releaseKnowledgeVersion(input: {
  pool: pg.Pool;
  accountId: string;
  personId: string;
  assignmentId: string;
  idempotencyKey: string;
  versionId: string;
  expectedRevision: number;
  approvalProofId: string;
  approvalProvider?: ProfessionalApprovalProvider;
  qualificationProvider?: ProfessionalQualificationProvider;
  sceneBindingResolver?: KnowledgeSceneBindingResolver;
  interventionResolver?: KnowledgeInterventionResolver;
  effectiveFrom?: Date;
  now?: Date;
}): Promise<{ versionId: string; revision: number; lifecycleStatus: 'PUBLISHED' }> {
  const approvalProvider =
    input.approvalProvider ?? unavailableProductionProfessionalApprovalProvider;
  const qualificationProvider =
    input.qualificationProvider ?? unavailableProductionProfessionalQualificationProvider;
  const sceneBindingResolver =
    input.sceneBindingResolver ?? resolveDigitalUseProfessionalKnowledgeBinding;
  const interventionResolver =
    input.interventionResolver ?? resolveCurrentInterventionDefinition;

  const requestHash = hashPayload({
    command: 'PROFESSIONAL_KNOWLEDGE_RELEASE',
    actor: { personId: input.personId, assignmentId: input.assignmentId },
    versionId: input.versionId,
    expectedRevision: input.expectedRevision,
    approvalProofId: input.approvalProofId,
    effectiveFrom: input.effectiveFrom?.toISOString() ?? null,
  });

  try {
    return await withIdentityTransaction(
      input.pool,
      { accountId: input.accountId, purpose: 'PROFESSIONAL_KNOWLEDGE_ADMIN' },
      async (tx) => {
        const outcome = await runIdempotentCommandInTransaction(
          tx,
          {
            accountId: input.accountId,
            personId: input.personId,
            purpose: 'PROFESSIONAL_KNOWLEDGE_ADMIN',
            commandType: 'PROFESSIONAL_KNOWLEDGE_RELEASE',
            idempotencyKey: input.idempotencyKey,
            requestHash,
          },
          async () => {
            // Settled exact replay is decided before current authority checks.
            await setProfessionalKnowledgeAdminContext(tx, input.assignmentId);
            const version = await lockProfessionalKnowledgeVersion(tx, input.versionId);
            if (!version || version.revision !== input.expectedRevision) {
              conflict('PROFESSIONAL_KNOWLEDGE_STALE_REVISION');
            }
            assertVersionContract(version);
            if (
              version.lifecycleStatus !== 'CANDIDATE' ||
              version.reviewState !== 'CURRENT' ||
              version.validityState !== 'VALID'
            ) {
              conflict('PROFESSIONAL_KNOWLEDGE_RELEASE_STATE_INVALID');
            }

            const sceneBinding = exactSceneBindingForVersion(version, sceneBindingResolver);
            if (sceneBinding.status === 'UNAVAILABLE') {
              unavailable('SCENE_PACKAGE_BINDING');
            }
            if (sceneBinding.status !== 'RESOLVED') {
              invalidAuthority('SCENE_PACKAGE_BINDING_INVALID');
            }

            if (version.scope.interventionDefinitionRef) {
              const intervention = await interventionResolver(
                tx,
                version.scope.interventionDefinitionRef
              );
              if (intervention.status === 'UNAVAILABLE') {
                unavailable('INTERVENTION_DEFINITION');
              }
              if (
                intervention.status !== 'RESOLVED' ||
                intervention.ref.definitionId !==
                  version.scope.interventionDefinitionRef.definitionId ||
                intervention.ref.definitionVersion !==
                  version.scope.interventionDefinitionRef.definitionVersion ||
                intervention.ref.contentHash !==
                  version.scope.interventionDefinitionRef.contentHash
              ) {
                invalidAuthority('INTERVENTION_DEFINITION_INVALID');
              }
            }

            const approval = await resolveAndValidateKnowledgeApproval({
              tx,
              version,
              provider: approvalProvider,
              qualificationProvider,
              mode: 'REVALIDATE',
              proofId: input.approvalProofId,
              ...(input.now === undefined ? {} : { now: input.now }),
            });
            if (approval.status === 'UNAVAILABLE') unavailable(approval.dependency);
            if (approval.status !== 'VALID') invalidAuthority(approval.reason);

            const sceneBindingRef = {
              sceneCode: sceneBinding.sceneCode,
              scenePackageVersion: sceneBinding.scenePackageVersion,
              knowledgeId: version.knowledgeId,
              semanticVersion: version.semanticVersion,
              contentHash: version.contentHash,
              sourceSetHash: version.sourceSetHash,
            };

            // HIGH-001: the app session cannot UPDATE/INSERT authority state
            // directly. The narrow DB primitive revalidates the exact target
            // Staff tuple and atomically persists approval evidence, publication
            // state and the release success audit.
            const revision =
              await releaseProfessionalKnowledgeVersionWithApprovalEvidence(tx, {
                version,
                effectiveFrom: input.effectiveFrom ?? approval.validatedAt,
                proof: approval.proof,
                authorization: {
                  accountId: input.accountId,
                  personId: input.personId,
                  assignmentId: input.assignmentId,
                  idempotencyKeyHash: hashPayload(input.idempotencyKey),
                  requestHash,
                  authorityClockOffsetMs: approval.authorityClockOffsetMs,
                  qualificationValidFrom: approval.qualification.validFrom,
                  qualificationValidTo: approval.qualification.validTo,
                  sign: signProfessionalKnowledgeCommit,
                },
                sceneBindingRef,
              });

            const predecessorId = await getProfessionalKnowledgePredecessorId(
              tx,
              version.id
            );
            if (predecessorId) {
              await markProfessionalKnowledgeVersionSuperseded(tx, {
                versionId: predecessorId,
              });
              await appendProfessionalKnowledgeAudit(tx, {
                actorAccountId: input.accountId,
                eventType: 'PROFESSIONAL_KNOWLEDGE_SUPERSEDED',
                versionId: predecessorId,
                metadata: { successorVersionId: version.id },
              });
            }

            return {
              status: 200,
              body: {
                versionId: version.id,
                revision,
                lifecycleStatus: 'PUBLISHED' as const,
              },
            };
          }
        );
        return commandResult(outcome);
      }
    );
  } catch (error) {
    const denial = classifyReleaseAuthorityDenial(error);
    if (denial !== null) {
      const denialFingerprint = hashPayload({
        command: 'PROFESSIONAL_KNOWLEDGE_RELEASE_DENIAL',
        accountId: input.accountId,
        idempotencyKey: input.idempotencyKey,
        requestHash,
      });
      try {
        await withIdentityTransaction(
          input.pool,
          { accountId: input.accountId, purpose: 'PROFESSIONAL_KNOWLEDGE_ADMIN' },
          async (tx) => {
            await appendProfessionalKnowledgeAuthorityDenialReceipt(tx, {
              versionId: input.versionId,
              denialFingerprint,
              ...denial,
            });
          }
        );
      } catch (auditError) {
        throw Object.assign(
          new Error('PROFESSIONAL_KNOWLEDGE_AUTHORITY_DENIAL_AUDIT_FAILED'),
          {
            code: 'PROFESSIONAL_KNOWLEDGE_AUTHORITY_DENIAL_AUDIT_FAILED',
            cause: error,
            auditError,
          }
        );
      }
    }
    throw error;
  }
}

export async function retireKnowledgeVersion(input: {
  pool: pg.Pool;
  accountId: string;
  personId: string;
  assignmentId: string;
  idempotencyKey: string;
  versionId: string;
  expectedRevision: number;
}): Promise<{ versionId: string; revision: number; lifecycleStatus: 'RETIRED' }> {
  return withIdentityTransaction(
    input.pool,
    { accountId: input.accountId, purpose: 'PROFESSIONAL_KNOWLEDGE_ADMIN' },
    async (tx) => {
      await assertActorIdentityBinding(tx, input);
      const requestHash = hashPayload({
        command: 'PROFESSIONAL_KNOWLEDGE_RETIRE',
        actor: { personId: input.personId, assignmentId: input.assignmentId },
        versionId: input.versionId,
        expectedRevision: input.expectedRevision,
      });
      const outcome = await runIdempotentCommandInTransaction(
        tx,
        {
          accountId: input.accountId,
          personId: input.personId,
          purpose: 'PROFESSIONAL_KNOWLEDGE_ADMIN',
          commandType: 'PROFESSIONAL_KNOWLEDGE_RETIRE',
          idempotencyKey: input.idempotencyKey,
          requestHash,
        },
        async () => {
          // Settled replay and semantic mismatch are decided by the shared
          // idempotency owner before Staff/revision-sensitive execution.
          await setProfessionalKnowledgeAdminContext(tx, input.assignmentId);
          const revision = await retireProfessionalKnowledgeVersion(tx, {
            versionId: input.versionId,
            expectedRevision: input.expectedRevision,
          });
          await appendProfessionalKnowledgeAudit(tx, {
            actorAccountId: input.accountId,
            eventType: 'PROFESSIONAL_KNOWLEDGE_RETIRED',
            versionId: input.versionId,
            metadata: { revision },
          });
          return {
            status: 200,
            body: {
              versionId: input.versionId,
              revision,
              lifecycleStatus: 'RETIRED' as const,
            },
          };
        }
      );
      return commandResult(outcome);
    }
  );
}

export async function propagateKnowledgeDependencyImpact(input: {
  pool: pg.Pool;
  accountId: string;
  personId: string;
  assignmentId: string;
  idempotencyKey: string;
  versionId: string;
  expectedRevision: number;
  impact: Parameters<typeof projectProfessionalKnowledgeDependencyImpact>[0]['impact'];
  exactDependent: boolean;
  materialImpact?: boolean;
}): Promise<{ versionId: string; revision: number; changed: boolean }> {
  return withIdentityTransaction(
    input.pool,
    { accountId: input.accountId, purpose: 'PROFESSIONAL_KNOWLEDGE_ADMIN' },
    async (tx) => {
      await assertActorIdentityBinding(tx, input);
      const requestHash = hashPayload({
        command: 'PROFESSIONAL_KNOWLEDGE_DEPENDENCY_PROPAGATE',
        actor: { personId: input.personId, assignmentId: input.assignmentId },
        versionId: input.versionId,
        expectedRevision: input.expectedRevision,
        impact: input.impact,
        exactDependent: input.exactDependent,
        materialImpact: input.materialImpact ?? null,
      });
      const outcome = await runIdempotentCommandInTransaction(
        tx,
        {
          accountId: input.accountId,
          personId: input.personId,
          purpose: 'PROFESSIONAL_KNOWLEDGE_ADMIN',
          commandType: 'PROFESSIONAL_KNOWLEDGE_DEPENDENCY_PROPAGATE',
          idempotencyKey: input.idempotencyKey,
          requestHash,
        },
        async () => {
          // Settled replay and semantic mismatch are decided by the shared
          // idempotency owner before Staff/revision-sensitive execution.
          await setProfessionalKnowledgeAdminContext(tx, input.assignmentId);
          const version = await lockProfessionalKnowledgeVersion(tx, input.versionId);
          if (!version || version.revision !== input.expectedRevision) {
            conflict('PROFESSIONAL_KNOWLEDGE_STALE_REVISION');
          }
          const projected = projectProfessionalKnowledgeDependencyImpact({
            current: { reviewState: version.reviewState, validityState: version.validityState },
            impact: input.impact,
            exactDependent: input.exactDependent,
            ...(input.materialImpact === undefined ? {} : { materialImpact: input.materialImpact }),
          });
          const stateChanged =
            projected.reviewState !== version.reviewState ||
            projected.validityState !== version.validityState;
          if (!stateChanged) {
            return { status: 200, body: { versionId: version.id, revision: version.revision, changed: false } };
          }
          const revision = await applyProfessionalKnowledgeDependencyState(tx, {
            versionId: version.id,
            expectedRevision: version.revision,
            reviewState: projected.reviewState,
            validityState: projected.validityState,
          });
          await appendProfessionalKnowledgeAudit(tx, {
            actorAccountId: input.accountId,
            eventType: 'PROFESSIONAL_KNOWLEDGE_VALIDITY_CHANGED',
            versionId: version.id,
            metadata: {
              impact: input.impact,
              reviewState: projected.reviewState,
              validityState: projected.validityState,
              revision,
            },
          });
          return { status: 200, body: { versionId: version.id, revision, changed: true } };
        }
      );
      return commandResult(outcome);
    }
  );
}

export type ProfessionalKnowledgeMutationCommand =
  | 'PROFESSIONAL_KNOWLEDGE_CANDIDATE_CREATE'
  | 'PROFESSIONAL_KNOWLEDGE_SUCCESSOR_CREATE'
  | 'PROFESSIONAL_KNOWLEDGE_CANDIDATE_EDIT'
  | 'PROFESSIONAL_KNOWLEDGE_REVIEW_RECORD'
  | 'PROFESSIONAL_KNOWLEDGE_RELEASE'
  | 'PROFESSIONAL_KNOWLEDGE_RETIRE'
  | 'PROFESSIONAL_KNOWLEDGE_DEPENDENCY_PROPAGATE';

export async function readProfessionalKnowledgeMutationOutcome(input: {
  pool: pg.Pool;
  accountId: string;
  assignmentId: string;
  commandType: ProfessionalKnowledgeMutationCommand;
  idempotencyKey: string;
  versionId?: string;
}) {
  return withProfessionalKnowledgeAdminTransaction(
    input.pool,
    { accountId: input.accountId, assignmentId: input.assignmentId },
    async (tx) => {
      const row = await getIdempotencyKey(
        tx,
        input.accountId,
        input.commandType,
        input.idempotencyKey
      );
      if (!row || row.response_status == null || row.response_body == null) {
        return { status: 'OUTCOME_UNKNOWN' as const };
      }
      const history =
        input.versionId === undefined
          ? []
          : await readProfessionalKnowledgeAuditHistory(tx, input.versionId);
      return {
        status: 'SETTLED' as const,
        responseStatus: Number(row.response_status),
        responseBody: row.response_body,
        requestHash: String(row.request_hash),
        history,
      };
    }
  );
}

/**
 * Run local protected work on the caller's authenticated RC transaction.
 * Acquire existing owner locks before entry. The callback may use only this
 * client and must not acquire new blocking locks, cross a network boundary,
 * change identity, or control the transaction. Propagate every error to the
 * transaction owner for full rollback. Publish the result only after COMMIT.
 *
 * This protects internal publication and Staff authority. Qualification and
 * independent approval-source use guarantees belong to their respective owners.
 */
export async function withInternalPublicationUse<T>(
  tx: pg.PoolClient,
  binding: InternalPublicationUseBinding,
  localUse: (tx: pg.PoolClient) => Promise<T>,
): Promise<T> {
  await requireFamilyAction(tx, {
    accountId: binding.accountId,
    personId: binding.personId,
    familyId: binding.familyId,
    caseId: binding.caseId,
    purpose: binding.purpose,
    action: binding.purpose === 'FAMILY_MANAGEMENT' ? 'CASE_READ' : 'CASE_READ_PROFESSIONAL_KNOWLEDGE',
    resource: { type: 'CASE', familyId: binding.familyId, caseId: binding.caseId },
  });
  return runInternalPublicationUse(tx, binding, () => localUse(tx));
}
