import type { InterventionProfessionalQualificationProvider } from './intervention-professional-authority.js';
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
  prepareInterventionDefinition,
  type InterventionDefinitionRecord,
  hashProfessionalKnowledgeSourceSet,
  writeDefinitionCreation,
  readDefinitionCreation,
  readDefinitionReview,
  appendConsumedProfessionalApprovalEvidence,
  appendProfessionalKnowledgeAudit,
  appendProfessionalKnowledgeAuthorityDenialReceipt,
  appendProfessionalKnowledgeReviewEvidence,
  applyProfessionalKnowledgeDependencyState,
  createProfessionalKnowledgeCandidate,
  createProfessionalKnowledgeSuccessor,
  editProfessionalKnowledgeCandidate,
  hashPayload,
  hashProfessionalKnowledgeContent,
  hashProfessionalKnowledgeApprovalBinding,
  getIdempotencyKey,
  getProfessionalKnowledgePredecessorId,
  getProfessionalKnowledgeCreatorIdentity,
  lockProfessionalKnowledgeVersion,
  listProfessionalCandidateMetadata,
  listProfessionalReleasedVersionMetadata,
  runInternalPublicationUse,
  type InternalPublicationUseBinding,
  markProfessionalKnowledgeVersionSuperseded,
  readProfessionalKnowledgeAuditHistory,
  releaseProfessionalKnowledgeVersionWithApprovalEvidence,
  resolveProfessionalReviewStaffAuthority,
  retireProfessionalKnowledgeVersion,
  setProfessionalKnowledgeAdminContext,
  evaluateProfessionalKnowledgeEligibility,
  evaluateProfessionalKnowledgeLocalEligibility,
  matchesCurrentProfessionalApprovalProof,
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
  type ScenePackageKnowledgeBindingResult,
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
  withRlsTransaction,
} from '../db/tx.js';
import { getExactInterventionDefinition } from '../../../../../packages/domain/src/intervention-definition-repository.js';

const protectedCreators = new WeakSet<InterventionProfessionalQualificationProvider>();

export function protectDefinitionCreation(provider: InterventionProfessionalQualificationProvider) {
  const wrapped: InterventionProfessionalQualificationProvider = Object.freeze({
    resolve: provider.resolve.bind(provider),
  });
  protectedCreators.add(wrapped);
  return wrapped;
}

export function isProtectedCreator(provider: InterventionProfessionalQualificationProvider) {
  return protectedCreators.has(provider);
}

function definitionTarget(row: InterventionDefinitionRecord) {
  return {
    id: row.id,
    sceneId: row.sceneId,
    interventionCode: row.interventionCode,
    version: row.version,
    revision: row.revision,
    supersedesId: row.supersedesId,
    contentHash: row.contentHash,
    sourceHash: hashPayload(row.semantic.professional_source_refs),
  };
}

export async function recordDefinitionCreation(
  tx: pg.PoolClient,
  provider: InterventionProfessionalQualificationProvider,
  cfg: {
    accountId: string;
    personId: string;
    commandType: string;
    idempotencyKey: string;
    requestHash: string;
  },
  authority: { assignmentRef: string; qualificationRef: string }
) {
  const { takeFreshDefinition } = await import('./intervention-definitions.js');
  const row = takeFreshDefinition(tx);
  if (!row || !protectedCreators.has(provider)) invalidAuthority('DEFINITION_CREATOR_INVALID');
  await writeDefinitionCreation(
    tx,
    {
      operation:
        cfg.commandType === 'INTERVENTION_DEFINITION_CREATE' ? 'DEFINITION_CREATE' : 'DEFINITION_SUCCESSOR',
      accountId: cfg.accountId,
      personId: cfg.personId,
      assignmentId: authority.assignmentRef,
      requestHash: cfg.requestHash,
      idempotencyKeyHash: hashPayload(cfg.idempotencyKey),
      target: definitionTarget(row),
      evidence: { qualificationRef: authority.qualificationRef },
      authorityClockOffsetMs: 0,
    },
    signProfessionalKnowledgeCommit
  );
}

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

          // Historical CURRENT references and unlinked versions keep the
          // original review path, including on the pre-108 upgrade baseline.
          const ref = version.scope.interventionDefinitionRef;
          if (ref) {
            const linked = await getExactInterventionDefinition(tx, {
              id: ref.definitionId, version: ref.definitionVersion, contentHash: ref.contentHash,
            });
            if (linked?.state === 'CANDIDATE') {
              const author = await readDefinitionCreation(tx, version.id);
              if (author && (author.accountId === input.accountId || author.personId === input.personId)) {
                invalidAuthority('PROFESSIONAL_KNOWLEDGE_SELF_REVIEW_FORBIDDEN');
              }
            }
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

type DefinitionReview = NonNullable<Awaited<ReturnType<typeof readDefinitionReview>>>;
interface DefinitionProtection {
  // A successful acquisition serializes withdrawal for this exact Scene,
  // approval, and both qualifications until release after physical settlement.
  acquire(request: {
    transactionId: string;
    version: ProfessionalKnowledgeVersionSnapshot;
    review: DefinitionReview;
    proof: ProfessionalApprovalProof;
  }): Promise<{ status: 'ACQUIRED'; release(): Promise<void> } | { status: 'UNAVAILABLE' }>;
}
interface DefinitionLease {
  xid: string;
  release(): Promise<void>;
}

async function settleDefinitionLease(pool: pg.Pool, lease: DefinitionLease, committed: boolean) {
  if (!committed) {
    const {
      rows: [row],
    } = await pool.query<{ status: string }>('SELECT pg_xact_status($1::xid8) AS status', [lease.xid]);
    if (row?.status !== 'committed' && row?.status !== 'aborted') {
      throw Object.assign(new Error('DEFINITION_SETTLEMENT_UNKNOWN'), { transactionId: lease.xid });
    }
    committed = row.status === 'committed';
  }
  await lease.release();
  return committed;
}

async function authorizeDefinitionConversion(
  tx: pg.PoolClient,
  version: ProfessionalKnowledgeVersionSnapshot,
  row: InterventionDefinitionRecord,
  actor: { accountId: string; personId: string; assignmentId: string; approvalProofId: string },
  provider: ProfessionalApprovalProvider,
  qualifications: ProfessionalQualificationProvider,
  scene: KnowledgeSceneBindingResolver,
  protection: DefinitionProtection | undefined,
  retain: (lease: DefinitionLease) => void
) {
  const creation = await readDefinitionCreation(tx, version.id);
  const review = await readDefinitionReview(tx, version);
  const author = await getProfessionalKnowledgeCreatorIdentity(tx, version.id);
  if (
    !creation ||
    !review ||
    !author ||
    creation.personId !== row.createdByPersonId ||
    !creation.assignmentId ||
    !creation.evidence.qualificationRef ||
    creation.operation !== (row.supersedesId ? 'DEFINITION_SUCCESSOR' : 'DEFINITION_CREATE') ||
    hashPayload(creation.target) !== hashPayload(definitionTarget(row))
  )
    invalidAuthority('INTERVENTION_DEFINITION_INVALID');
  const embedded = version.content.interventionDefinition;
  const prepared = prepareInterventionDefinition(row);
  const refs = row.semantic.professional_source_refs;
  const sources = version.sources.map((source) => source.sourceRef);
  if (
    row.sceneId !== version.scope.sceneCode ||
    prepared.contentHash !== row.contentHash ||
    !embedded ||
    hashPayload(embedded) !== hashPayload(prepared.semantic) ||
    refs.length !== new Set(refs).size ||
    sources.length !== new Set(sources).size ||
    hashPayload([...refs].sort()) !== hashPayload(sources.sort()) ||
    hashProfessionalKnowledgeContent(version.content) !== version.contentHash ||
    hashProfessionalKnowledgeSourceSet(version.sources) !== version.sourceSetHash
  ) {
    invalidAuthority('INTERVENTION_DEFINITION_INVALID');
  }
  const resolved = await readProfessionalApprovalProvider(provider, version, 'RESOLVE');
  if (resolved.status === 'UNAVAILABLE') unavailable('APPROVAL:' + resolved.reason);
  if (resolved.status === 'INVALID') invalidAuthority('APPROVAL:' + resolved.reason);
  if (resolved.proof.proofId !== actor.approvalProofId) invalidAuthority('APPROVAL_PROOF_ID_MISMATCH');
  const proof = immutableIntakeValue(resolved.proof);
  const approver = {
    accountId: proof.reviewerAccountId,
    personId: proof.reviewerPersonId,
    assignmentRef: proof.staffAssignmentRef,
  };
  for (const signer of [review, approver]) {
    if (
      [author.accountId, creation.accountId].includes(signer.accountId) ||
      [author.personId, creation.personId].includes(signer.personId)
    )
      invalidAuthority('PROFESSIONAL_KNOWLEDGE_SELF_REVIEW_FORBIDDEN');
  }
  const staff = [
    review,
    approver,
    { accountId: actor.accountId, personId: actor.personId, assignmentRef: actor.assignmentId },
  ];
  for (const signer of staff.sort(
    (a, b) => a.accountId.localeCompare(b.accountId) || a.assignmentRef.localeCompare(b.assignmentRef)
  )) {
    const local = await resolveProfessionalReviewStaffAuthority(tx, signer);
    if (local.status === 'UNAVAILABLE') unavailable('STAFF_AUTHORITY');
    if (local.status !== 'RESOLVED') invalidAuthority('STAFF_AUTHORITY_INVALID');
  }
  if (!protection) unavailable('INTERVENTION_DEFINITION');
  const {
    rows: [transaction],
  } = await tx.query<{ xid: string }>('SELECT pg_current_xact_id()::text AS xid');
  if (!transaction) unavailable('INTERVENTION_DEFINITION');
  let lease;
  try {
    lease = await protection.acquire(
      immutableIntakeValue({ transactionId: transaction.xid, version, review, proof })
    );
  } catch {
    unavailable('INTERVENTION_DEFINITION');
  }
  if (lease?.status !== 'ACQUIRED' || typeof lease.release !== 'function')
    unavailable('INTERVENTION_DEFINITION');
  retain({ xid: transaction.xid, release: lease.release.bind(lease) });
  const binding = exactSceneBindingForVersion(version, scene);
  if (binding.status === 'UNAVAILABLE') unavailable('SCENE_PACKAGE_BINDING');
  if (binding.status !== 'RESOLVED') invalidAuthority('SCENE_PACKAGE_BINDING_INVALID');
  const { product, sceneCode, scenePackageVersion, stages, ageBands, locale } = version.scope;
  const { qualification } = await requireQualification({
    tx,
    provider: qualifications,
    reviewerAccountId: review.accountId,
    reviewerPersonId: review.personId,
    qualificationRef: review.qualificationRef,
    reviewerIdentity: review.reviewerIdentity,
    scope: { product, sceneCode, scenePackageVersion, stages, ageBands, locale },
  });
  const { validFrom, validTo } = qualification;
  const approval = await resolveAndValidateKnowledgeApproval({
    tx,
    version,
    provider,
    qualificationProvider: qualifications,
    mode: 'REVALIDATE',
    proofId: actor.approvalProofId,
  });
  if (approval.status === 'UNAVAILABLE') unavailable(approval.dependency);
  if (approval.status !== 'VALID') invalidAuthority(approval.reason);
  if (
    hashPayload(proof) !== hashPayload(approval.proof) ||
    proof.semanticBindingHash !== hashProfessionalKnowledgeApprovalBinding(version) ||
    proof.sourceRefs.length !== new Set(proof.sourceRefs).size ||
    hashPayload([...proof.sourceRefs].sort()) !== hashPayload(sources)
  )
    invalidAuthority('APPROVAL_BINDING_INVALID');
  const conversion = {
    revision: row.revision,
    decision: {
      ...review,
      revision: row.revision,
      creationHash: hashPayload(creation),
      validFrom,
      validTo,
      proofHash: hashPayload(proof),
    },
    async reread() {
      const result = await resolveCurrentInterventionDefinition(
        tx,
        version.scope.interventionDefinitionRef!
      );
      if (result.status === 'UNAVAILABLE') unavailable('INTERVENTION_DEFINITION');
      if (result.status !== 'RESOLVED') invalidAuthority('INTERVENTION_DEFINITION_INVALID');
    },
  };
  return { conversion, approval: { ...approval, proof } };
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
  definitionProtection?: DefinitionProtection;
  interventionResolver?: KnowledgeInterventionResolver;
  effectiveFrom?: Date;
  now?: Date;
}): Promise<{ versionId: string; revision: number; lifecycleStatus: 'PUBLISHED' }> {
  const approvalProvider = input.approvalProvider ?? unavailableProductionProfessionalApprovalProvider;
  const qualificationProvider =
    input.qualificationProvider ?? unavailableProductionProfessionalQualificationProvider;
  const sceneBindingResolver = input.sceneBindingResolver ?? resolveDigitalUseProfessionalKnowledgeBinding;
  const interventionResolver = input.interventionResolver ?? resolveCurrentInterventionDefinition;

  const requestHash = hashPayload({
    command: 'PROFESSIONAL_KNOWLEDGE_RELEASE',
    actor: { personId: input.personId, assignmentId: input.assignmentId },
    versionId: input.versionId,
    expectedRevision: input.expectedRevision,
    approvalProofId: input.approvalProofId,
    effectiveFrom: input.effectiveFrom?.toISOString() ?? null,
  });

  const held: { lease?: DefinitionLease } = {};
  let committed = false;
  try {
    const result = await withIdentityTransaction(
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

            const ref = version.scope.interventionDefinitionRef;
            const definition = ref
              ? await getExactInterventionDefinition(
                  tx,
                  {
                    id: ref.definitionId,
                    version: ref.definitionVersion,
                    contentHash: ref.contentHash,
                  },
                  true
                )
              : null;
            const reviewed =
              definition?.state === 'CANDIDATE'
                ? await authorizeDefinitionConversion(
                    tx,
                    version,
                    definition,
                    input,
                    approvalProvider,
                    qualificationProvider,
                    sceneBindingResolver,
                    input.definitionProtection,
                    (lease) => {
                      held.lease = lease;
                    }
                  )
                : null;
            if (ref && !reviewed && definition?.state !== 'CURRENT')
              invalidAuthority('INTERVENTION_DEFINITION_INVALID');
            if (!reviewed && version.scope.interventionDefinitionRef) {
              const intervention = await interventionResolver(tx, version.scope.interventionDefinitionRef);
              if (intervention.status === 'UNAVAILABLE') {
                unavailable('INTERVENTION_DEFINITION');
              }
              if (
                intervention.status !== 'RESOLVED' ||
                intervention.ref.definitionId !== version.scope.interventionDefinitionRef.definitionId ||
                intervention.ref.definitionVersion !==
                  version.scope.interventionDefinitionRef.definitionVersion ||
                intervention.ref.contentHash !== version.scope.interventionDefinitionRef.contentHash
              ) {
                invalidAuthority('INTERVENTION_DEFINITION_INVALID');
              }
            }

            const approval =
              reviewed?.approval ??
              (await resolveAndValidateKnowledgeApproval({
                tx,
                version,
                provider: approvalProvider,
                qualificationProvider,
                mode: 'REVALIDATE',
                proofId: input.approvalProofId,
                ...(input.now === undefined ? {} : { now: input.now }),
              }));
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
            const revision = await releaseProfessionalKnowledgeVersionWithApprovalEvidence(tx, {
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
              ...(reviewed ? { conversion: reviewed.conversion } : {}),
              sceneBindingRef,
            });

            const predecessorId = await getProfessionalKnowledgePredecessorId(tx, version.id);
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
        return commandResult<{ versionId: string; revision: number; lifecycleStatus: 'PUBLISHED' }>(
          outcome
        );
      }
    );
    committed = true;
    if (held.lease) await settleDefinitionLease(input.pool, held.lease, true);
    return result;
  } catch (error) {
    if (committed)
      throw Object.assign(new Error('DEFINITION_PROTECTION_RELEASE_FAILED', { cause: error }), {
        settlement: 'committed',
        transactionId: held.lease?.xid,
      });
    if (held.lease && (await settleDefinitionLease(input.pool, held.lease, false))) {
      throw new Error('DEFINITION_COMMIT_ACKNOWLEDGEMENT_LOST', { cause: error });
    }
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
        throw Object.assign(new Error('PROFESSIONAL_KNOWLEDGE_AUTHORITY_DENIAL_AUDIT_FAILED'), {
          code: 'PROFESSIONAL_KNOWLEDGE_AUTHORITY_DENIAL_AUDIT_FAILED',
          cause: error,
          auditError,
        });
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

type IntakeQuestionNodeCode = '01002' | '01003';

interface IntakeQuestionFamilyScope {
  readonly accountId: string;
  readonly personId: string;
  readonly familyId: string;
}

interface IntakeQuestionPublicationIdentity {
  readonly nodeCode: IntakeQuestionNodeCode;
  readonly sceneCode: 'DIGITAL_USE';
  readonly scenePackageVersion: string;
  readonly versionId: string;
  readonly revision: number;
  readonly knowledgeId: string;
  readonly semanticVersion: string;
  readonly contentHash: string;
  readonly sourceSetHash: string;
  readonly semanticBindingHash: string;
  readonly approvalProofId: string;
}

type IntakeQuestionUseRequest = {
  readonly caseId: string;
  readonly nodeCode: IntakeQuestionNodeCode;
  readonly nodeVersion: number;
  readonly sceneCode: 'DIGITAL_USE';
  readonly scenePackageVersion: string;
} & (
  | { readonly operation: 'READ'; readonly expectedPublication?: never }
  | { readonly operation: 'ANSWER'; readonly expectedPublication: IntakeQuestionPublicationIdentity }
);

interface IntakeQuestionPublicationCandidate {
  readonly nodeCode: IntakeQuestionNodeCode;
  readonly sceneCode: 'DIGITAL_USE';
  readonly scenePackageVersion: string;
  readonly version: ProfessionalKnowledgeVersionSnapshot;
  readonly proof: ProfessionalApprovalProof;
}

type IntakeQuestionCurrentCandidate =
  | { readonly status: 'CURRENT'; readonly candidate: IntakeQuestionPublicationCandidate }
  | { readonly status: 'UNAVAILABLE'; readonly reason: string }
  | { readonly status: 'INVALID'; readonly reason: string };

type IntakeQuestionUseLease<T> =
  | { readonly status: 'ACQUIRED'; readonly value: T; readonly validFrom: string;
      readonly validUntil: string | null; release(): Promise<void> }
  | { readonly status: 'UNAVAILABLE'; readonly reason: string };

interface IntakeQuestionPublicationAuthority {
  resolveSceneBinding(scenePackageVersion: string): ScenePackageKnowledgeBindingResult;
  selectCurrent(request: IntakeQuestionUseRequest, tx: pg.PoolClient): Promise<IntakeQuestionCurrentCandidate>;
  acquireQualification(candidate: IntakeQuestionPublicationCandidate, tx: pg.PoolClient): Promise<
    IntakeQuestionUseLease<Extract<ProfessionalQualificationResult, { readonly status: 'RESOLVED' }>>
  >;
  acquireApproval(candidate: IntakeQuestionPublicationCandidate, tx: pg.PoolClient): Promise<
    IntakeQuestionUseLease<IntakeQuestionPublicationCandidate>
  >;
}

interface PublishedIntakeQuestion {
  readonly identity: IntakeQuestionPublicationIdentity;
  readonly content: Readonly<Record<string, unknown>>;
}

type IntakeQuestionEligibilityFacts = Pick<
  Parameters<typeof evaluateProfessionalKnowledgeLocalEligibility>[0],
  'stage' | 'ageBand' | 'locale' | 'applicabilityFacts' | 'exclusionFacts' | 'riskLevel'
>;

type ResolveIntakeQuestionEligibilityFacts = (
  tx: pg.PoolClient,
  input: IntakeQuestionFamilyScope & Pick<IntakeQuestionUseRequest,
    'caseId' | 'nodeCode' | 'nodeVersion' | 'sceneCode' | 'scenePackageVersion'>,
) => Promise<IntakeQuestionEligibilityFacts>;

type UseCurrentIntakeQuestion = <Result>(
  request: IntakeQuestionUseRequest,
  resolveEligibilityFacts: ResolveIntakeQuestionEligibilityFacts,
  localUse: (tx: pg.PoolClient, question: PublishedIntakeQuestion,
    checkBoundary: () => Promise<void>) => Promise<Result>,
) => Promise<Result>;

const unavailableIntakeQuestionAuthority: IntakeQuestionPublicationAuthority = {
  resolveSceneBinding: resolveDigitalUseProfessionalKnowledgeBinding,
  async selectCurrent() { return { status: 'UNAVAILABLE', reason: 'NO_EXACT_INTAKE_PUBLICATION_PROVIDER' }; },
  async acquireQualification() { return { status: 'UNAVAILABLE', reason: 'PROFESSIONAL_QUALIFICATION' }; },
  async acquireApproval() { return { status: 'UNAVAILABLE', reason: 'PROFESSIONAL_APPROVAL' }; },
};

function intakeDenied(reason: string): Error & { code: string; statusCode: number } {
  return Object.assign(new Error(reason), { code: reason, statusCode: 409 });
}

function immutableIntakeValue<T>(value: T): T {
  const copy = structuredClone(value);
  const freeze = (part: unknown): void => {
    if (part !== null && typeof part === 'object') {
      for (const child of Object.values(part)) freeze(child);
      Object.freeze(part);
    }
  };
  freeze(copy);
  return copy;
}

function intakePublicationIdentity(candidate: IntakeQuestionPublicationCandidate): IntakeQuestionPublicationIdentity {
  const { nodeCode, sceneCode, scenePackageVersion, version, proof } = candidate;
  return { nodeCode, sceneCode, scenePackageVersion, versionId: version.id, revision: version.revision,
    knowledgeId: version.knowledgeId, semanticVersion: version.semanticVersion, contentHash: version.contentHash,
    sourceSetHash: version.sourceSetHash, semanticBindingHash: hashProfessionalKnowledgeApprovalBinding(version),
    approvalProofId: proof.proofId };
}

// Only trusted, parameterized, internal statements enter this capability. This
// is not an interface for client SQL. Reject utility/dynamic execution and
// context control before pg sees them; do not turn an xid check into prevention.
interface IntakeSqlToken { readonly word: string; readonly identifier?: string }

function intakeSqlTokens(sql: string): IntakeSqlToken[] {
  const tokens: IntakeSqlToken[] = [];
  let at = 0;
  while (at < sql.length) {
    const rest = sql.slice(at);
    // PostgreSQL scanner space/newline classes; JS \s also consumes Unicode
    // separators that this finite internal SQL capability does not support.
    const whitespace = /^[ \t\n\r\f\v]+/.exec(rest);
    if (whitespace) { at += whitespace[0].length; continue; }
    if (rest.startsWith('--')) {
      const end = sql.slice(at + 2).search(/[\n\r]/);
      at = end < 0 ? sql.length : at + 2 + end + 1;
      continue;
    }
    if (rest.startsWith('/*')) {
      let depth = 1;
      at += 2;
      while (at < sql.length && depth > 0) {
        if (sql.startsWith('/*', at)) { depth += 1; at += 2; }
        else if (sql.startsWith('*/', at)) { depth -= 1; at += 2; }
        else at += 1;
      }
      if (depth !== 0) throw intakeDenied('INTAKE_QUERY_SHAPE_UNSUPPORTED');
      continue;
    }
    const quote = sql[at];
    if (quote === "'" || quote === '"') {
      let value = '';
      let closed = false;
      at += 1;
      while (at < sql.length) {
        const char = sql[at++]!;
        if (char === '\\' || char === '\0') throw intakeDenied('INTAKE_QUERY_SHAPE_UNSUPPORTED');
        if (char === quote) {
          if (sql[at] === quote) { value += quote; at += 1; }
          else { closed = true; break; }
        } else value += char;
      }
      if (!closed) throw intakeDenied('INTAKE_QUERY_SHAPE_UNSUPPORTED');
      tokens.push(quote === '"' ? { word: value.toUpperCase(), identifier: value } : { word: '<literal>' });
      continue;
    }
    const parameter = /^\$[1-9][0-9]*/.exec(rest);
    if (parameter) { tokens.push({ word: '<parameter>' }); at += parameter[0].length; continue; }
    if (quote === '$') throw intakeDenied('INTAKE_QUERY_SHAPE_UNSUPPORTED');
    const identifier = /^[a-zA-Z_][a-zA-Z_0-9$]*/.exec(rest);
    if (identifier) {
      const word = identifier[0];
      at += word.length;
      // No escape-string, Unicode-identifier, or dollar-string SQL programs.
      if (sql[at] === "'" || (word.toUpperCase() === 'U' && sql[at] === '&')) {
        throw intakeDenied('INTAKE_QUERY_SHAPE_UNSUPPORTED');
      }
      tokens.push({ word: word.toUpperCase(), identifier: word.toLowerCase() });
      continue;
    }
    if (!quote || quote.charCodeAt(0) < 32 || quote.charCodeAt(0) > 126) {
      throw intakeDenied('INTAKE_QUERY_SHAPE_UNSUPPORTED');
    }
    tokens.push({ word: quote });
    at += 1;
  }
  if (tokens.at(-1)?.word === ';') tokens.pop();
  if (tokens.length === 0 || tokens.some(token => token.word === ';')) {
    throw intakeDenied('INTAKE_QUERY_CONTROL_DENIED');
  }
  return tokens;
}

function intakeQueryInput(args: readonly unknown[]): { text: string; config: pg.QueryConfig } {
  const first = args[0];
  if (args.length < 1 || args.length > 2) throw intakeDenied('INTAKE_QUERY_SHAPE_UNSUPPORTED');
  if (typeof first === 'string') {
    if (args[1] !== undefined && !Array.isArray(args[1])) throw intakeDenied('INTAKE_QUERY_SHAPE_UNSUPPORTED');
    return { text: first, config: { text: first, ...(args[1] ? { values: [...args[1] as unknown[]] } : {}) } };
  }
  if (args.length !== 1 || first === null || typeof first !== 'object' ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(first) as object | null)) {
    throw intakeDenied('INTAKE_QUERY_SHAPE_UNSUPPORTED');
  }
  const descriptors = Object.getOwnPropertyDescriptors(first);
  if (Reflect.ownKeys(descriptors).some(key => typeof key !== 'string' ||
      !['text', 'values', 'rowMode', 'name'].includes(key) || !('value' in descriptors[key]!))) {
    throw intakeDenied('INTAKE_QUERY_SHAPE_UNSUPPORTED');
  }
  // Never read or spread the original object again. A Proxy may return a
  // different text on each read; classification and pg must share this one
  // captured own data value and a newly constructed finite config.
  const ownValue = (key: string): unknown => Object.hasOwn(descriptors, key) ? descriptors[key]!.value : undefined;
  const text = ownValue('text');
  const values = ownValue('values');
  const name = ownValue('name');
  const rowMode = ownValue('rowMode');
  if (typeof text !== 'string' || (values !== undefined && !Array.isArray(values)) ||
      (name !== undefined && typeof name !== 'string') || (rowMode !== undefined && rowMode !== 'array')) {
    throw intakeDenied('INTAKE_QUERY_SHAPE_UNSUPPORTED');
  }
  const config: pg.QueryConfig & { rowMode?: 'array' } = { text };
  if (values !== undefined) config.values = [...values];
  if (name !== undefined) config.name = name;
  if (rowMode !== undefined) config.rowMode = rowMode;
  return { text, config };
}

type IntakeSavepointCommand = { readonly kind: 'SAVEPOINT' | 'RELEASE' | 'ROLLBACK'; readonly name: string };

function intakeQueryControl(text: string): IntakeSavepointCommand | null {
  const tokens = intakeSqlTokens(text);
  const first = tokens[0]!.word;
  if (first === 'SAVEPOINT' || first === 'RELEASE' || first === 'ROLLBACK') {
    let nameIndex = 1;
    if (first === 'ROLLBACK') {
      if (tokens[1]?.word !== 'TO') throw intakeDenied('INTAKE_QUERY_CONTROL_DENIED');
      nameIndex = 2;
    }
    if (tokens[nameIndex]?.word === 'SAVEPOINT') nameIndex += 1;
    const name = tokens[nameIndex]?.identifier;
    if (name === undefined || Buffer.byteLength(name, 'utf8') > 63 || tokens.length !== nameIndex + 1) {
      throw intakeDenied('INTAKE_QUERY_CONTROL_DENIED');
    }
    return { kind: first, name };
  }
  if (!['SELECT', 'WITH', 'INSERT', 'UPDATE', 'DELETE'].includes(first)) {
    throw intakeDenied('INTAKE_QUERY_CONTROL_DENIED');
  }
  for (let i = 0; i < tokens.length; i += 1) {
    const word = tokens[i]!.word;
    if (tokens[i + 1]?.word === '(' && (
      word === 'SET_CONFIG' || /^(?:SET|RESET)_.*(?:CONTEXT|ROLE)$/.test(word) ||
      /^(?:DBLINK|QUERY_TO_XML|CURSOR_TO_XML)/.test(word) ||
      ['LO_IMPORT', 'LO_EXPORT'].includes(word)
    )) throw intakeDenied('INTAKE_QUERY_CONTROL_DENIED');
  }
  return null;
}

function intakeAuthorityTime(value: unknown): number {
  if (typeof value !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    throw intakeDenied('INTAKE_PUBLICATION_TIME_INVALID');
  }
  const date = new Date(`${value.slice(0, 10)}T00:00:00Z`);
  const time = Date.parse(value);
  if (!Number.isFinite(time) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value.slice(0, 10)) {
    throw intakeDenied('INTAKE_PUBLICATION_TIME_INVALID');
  }
  return time;
}

function assertIntakeEligibilityFacts(value: unknown): asserts value is IntakeQuestionEligibilityFacts {
  const fields = ['stage', 'ageBand', 'locale', 'riskLevel', 'applicabilityFacts', 'exclusionFacts'] as const;
  if (value === null || typeof value !== 'object' || Array.isArray(value) ||
      fields.some(field => !Object.hasOwn(value, field))) {
    throw intakeDenied('INTAKE_PUBLICATION_FACTS_INVALID');
  }
  const facts = value as Record<string, unknown>;
  const knownString = (item: unknown): item is string => typeof item === 'string' &&
    item.length > 0 && item.trim() === item && item !== 'UNKNOWN';
  const knownFacts = (items: unknown): boolean => {
    if (!Array.isArray(items)) return false;
    // Array.every skips holes. Every position must be an explicit known fact;
    // an explicitly supplied, empty array remains a valid known empty set.
    for (let index = 0; index < items.length; index += 1) {
      if (!Object.hasOwn(items, index) || !knownString(items[index])) return false;
    }
    return true;
  };
  if (!knownString(facts.stage) || !knownString(facts.locale) ||
      !knownString(facts.ageBand) || !['ADULT', 'MINOR_14_17', 'UNDER_14'].includes(facts.ageBand) ||
      !knownString(facts.riskLevel) || !['LOW', 'MODERATE', 'ELEVATED'].includes(facts.riskLevel) ||
      !knownFacts(facts.applicabilityFacts) || !knownFacts(facts.exclusionFacts)) {
    throw intakeDenied('INTAKE_PUBLICATION_FACTS_INVALID');
  }
}

interface IntakeTransactionState {
  xid: string; pid: number; isolation: string; role: string;
  account_id: string; person_id: string; family_id: string; purpose: string; now: Date;
}

/** Private state for one ordinary family RC transaction, never an asset ledger. */
class IntakePublicationAttempt {
  readonly client: pg.PoolClient;
  readonly #raw: pg.PoolClient;
  readonly #scope: IntakeQuestionFamilyScope;
  readonly #initial: IntakeTransactionState;
  readonly #releases: Array<() => Promise<void>> = [];
  readonly #queries = new Set<Promise<unknown>>();
  readonly #savepoints: Array<{ name: string; protected: boolean }> = [];
  readonly #windows: Array<{ from: number; until: number | null }> = [];
  #failure: unknown = null;
  #closed = false;
  #accepting = true;
  #used = false;
  #insideGuard = false;
  #pendingUse: Promise<unknown> | null = null;
  #usePending = false;
  #monotonicDeadline = Number.POSITIVE_INFINITY;

  constructor(raw: pg.PoolClient, scope: IntakeQuestionFamilyScope, initial: IntakeTransactionState) {
    this.#raw = raw;
    this.#scope = scope;
    this.#initial = initial;
    const query = (...args: unknown[]): Promise<pg.QueryResult> => {
      const pending = this.#query(args);
      this.#queries.add(pending);
      void pending.then(() => this.#queries.delete(pending), () => this.#queries.delete(pending));
      return pending;
    };
    const target = Object.freeze(Object.assign(Object.create(null) as object, { query }));
    this.client = new Proxy(target, {
      get: (_target, key) => key === 'query' ? query : this.reject(intakeDenied('INTAKE_CLIENT_CAPABILITY_DENIED')),
      set: () => this.reject(intakeDenied('INTAKE_CLIENT_CAPABILITY_DENIED')),
      defineProperty: () => this.reject(intakeDenied('INTAKE_CLIENT_CAPABILITY_DENIED')),
      deleteProperty: () => this.reject(intakeDenied('INTAKE_CLIENT_CAPABILITY_DENIED')),
      setPrototypeOf: () => this.reject(intakeDenied('INTAKE_CLIENT_CAPABILITY_DENIED')),
    }) as pg.PoolClient;
  }

  get xid(): string { return this.#initial.xid; }
  get hasProtection(): boolean { return this.#releases.length > 0; }

  fail(error: unknown): void { if (this.#failure === null) this.#failure = error ?? intakeDenied('INTAKE_PUBLICATION_DENIED'); }
  reject(error: unknown): never { this.fail(error); throw this.#failure; }
  #assertLive(): void {
    if (this.#closed || !this.#accepting) this.reject(intakeDenied('INTAKE_PUBLICATION_CAPABILITY_CLOSED'));
    if (this.#failure !== null) throw this.#failure;
  }

  async boundary(final = false): Promise<Date> {
    if (!final) this.#assertLive();
    else if (this.#failure !== null) throw this.#failure;
    try {
      const started = performance.now();
      const { rows: [state] } = await this.#raw.query<IntakeTransactionState>(
        `SELECT pg_current_xact_id()::text AS xid, pg_backend_pid() AS pid,
                current_setting('transaction_isolation') AS isolation, current_user AS role,
                app_account_id()::text AS account_id, app_person_id()::text AS person_id,
                app_family_id()::text AS family_id, app_current_purpose() AS purpose, clock_timestamp() AS now`,
      );
      if (!state || state.xid !== this.#initial.xid || state.pid !== this.#initial.pid ||
          state.role !== this.#initial.role || state.isolation !== 'read committed' ||
          state.account_id !== this.#scope.accountId || state.person_id !== this.#scope.personId ||
          state.family_id !== this.#scope.familyId || state.purpose !== 'FAMILY_MANAGEMENT' ||
          !(state.now instanceof Date) || !Number.isFinite(state.now.getTime())) {
        throw intakeDenied('INTAKE_PUBLICATION_TRANSACTION_MISMATCH');
      }
      const now = state.now.getTime();
      for (const window of this.#windows) {
        if (window.from > now || (window.until !== null && window.until <= now)) {
          throw intakeDenied('INTAKE_PUBLICATION_TIME_INVALID');
        }
        if (window.until !== null) this.#monotonicDeadline = Math.min(
          // pg Date truncates the DB clock's sub-millisecond fraction. Charge
          // its full worst-case 1ms loss as well as the entire round trip.
          this.#monotonicDeadline, started + window.until - now - 1,
        );
      }
      if (performance.now() >= this.#monotonicDeadline) throw intakeDenied('INTAKE_PUBLICATION_TIME_INVALID');
      if (this.#failure !== null) throw this.#failure;
      return state.now;
    } catch (error) { return this.reject(error); }
  }

  async #query(args: readonly unknown[]): Promise<pg.QueryResult> {
    let input: ReturnType<typeof intakeQueryInput>;
    let savepoint: IntakeSavepointCommand | null;
    let pointIndex = -1;
    try {
      if (this.#closed || !this.#accepting) throw intakeDenied('INTAKE_PUBLICATION_CAPABILITY_CLOSED');
      input = intakeQueryInput(args);
      savepoint = intakeQueryControl(input.text);
      if (savepoint && savepoint.kind !== 'SAVEPOINT') {
        pointIndex = this.#savepoints.findLastIndex(point => point.name === savepoint!.name);
        if (pointIndex < 0) throw intakeDenied('INTAKE_SAVEPOINT_UNKNOWN');
        if (savepoint.kind === 'ROLLBACK' && this.#insideGuard && !this.#savepoints[pointIndex]!.protected &&
            this.#failure === null) throw intakeDenied('INTAKE_SAVEPOINT_CROSSES_PUBLICATION_GUARD');
      }
      // Only tracked owner cleanup is permitted after a sticky failure.
      if (this.#failure !== null && (!savepoint || savepoint.kind === 'SAVEPOINT')) throw this.#failure;
    } catch (error) { return this.reject(error); }
    try {
      // ROLLBACK TO must remain usable while pg is in an error state.
      if (!savepoint) await this.boundary();
      const result = await this.#raw.query(input.config);
      if (savepoint?.kind === 'SAVEPOINT') this.#savepoints.push({ name: savepoint.name, protected: this.#insideGuard });
      if (savepoint?.kind === 'RELEASE') this.#savepoints.splice(pointIndex);
      if (savepoint?.kind === 'ROLLBACK') this.#savepoints.splice(pointIndex + 1);
      if (this.#failure === null) await this.boundary();
      return result;
    } catch (error) {
      if (this.#used) this.fail(error);
      throw error;
    }
  }

  #window(from: unknown, until: unknown): void {
    const parsedStart = intakeAuthorityTime(from);
    // Date has millisecond precision. Round a finer start upward, never grant
    // the sub-millisecond interval before the provider's actual validFrom.
    const fraction = typeof from === 'string' ? /\.(\d+)(?:Z|[+-])/.exec(from)?.[1] : undefined;
    const start = parsedStart + (fraction && /[1-9]/.test(fraction.slice(3)) ? 1 : 0);
    const end = until === null ? null : intakeAuthorityTime(until);
    if (end !== null && end <= start) this.reject(intakeDenied('INTAKE_PUBLICATION_TIME_INVALID'));
    this.#windows.push({ from: start, until: end });
  }

  #acquired<T>(lease: IntakeQuestionUseLease<T>, dependency: string): T {
    if (lease.status !== 'ACQUIRED') unavailable(dependency);
    if (typeof lease.release !== 'function') this.reject(intakeDenied('INTAKE_PUBLICATION_LEASE_INVALID'));
    // Registration precedes every validation, including a root that was sealed
    // while acquisition was in flight. Never lose the first acquired hold.
    this.#releases.push(lease.release.bind(lease));
    this.#window(lease.validFrom, lease.validUntil);
    this.#assertLive();
    return immutableIntakeValue(lease.value);
  }

  use<Result>(requestInput: IntakeQuestionUseRequest, facts: ResolveIntakeQuestionEligibilityFacts,
    localUse: (tx: pg.PoolClient, question: PublishedIntakeQuestion, checkBoundary: () => Promise<void>) => Promise<Result>,
    authority: IntakeQuestionPublicationAuthority): Promise<Result> {
    try {
      this.#assertLive();
      if (this.#used || this.#queries.size > 0) throw intakeDenied('INTAKE_PUBLICATION_USE_ALREADY_STARTED');
      this.#used = true;
      this.#usePending = true;
    } catch (error) {
      this.fail(error);
      return Promise.reject(this.#failure);
    }
    const pending = this.#use(requestInput, facts, localUse, authority).catch(error => this.reject(error));
    this.#pendingUse = pending;
    void pending.then(() => { this.#usePending = false; }, () => { this.#usePending = false; });
    return pending;
  }

  async #use<Result>(requestInput: IntakeQuestionUseRequest, facts: ResolveIntakeQuestionEligibilityFacts,
    localUse: (tx: pg.PoolClient, question: PublishedIntakeQuestion, checkBoundary: () => Promise<void>) => Promise<Result>,
    authority: IntakeQuestionPublicationAuthority): Promise<Result> {
    const request = immutableIntakeValue(requestInput);
    if (!['01002', '01003'].includes(request.nodeCode) || request.sceneCode !== 'DIGITAL_USE' ||
        !Number.isSafeInteger(request.nodeVersion) || request.nodeVersion < 1 ||
        typeof request.caseId !== 'string' || request.caseId.trim() !== request.caseId || !request.caseId ||
        typeof request.scenePackageVersion !== 'string' || !request.scenePackageVersion ||
        request.scenePackageVersion.trim() !== request.scenePackageVersion ||
        !['READ', 'ANSWER'].includes(request.operation)) throw intakeDenied('INTAKE_PUBLICATION_REQUEST_INVALID');
    await this.boundary();
    const selected = await authority.selectCurrent(request, this.client);
    await this.boundary();
    if (selected.status === 'UNAVAILABLE') unavailable('INTAKE_QUESTION_PUBLICATION');
    if (selected.status !== 'CURRENT') throw intakeDenied('INTAKE_PUBLICATION_SELECTION_INVALID');
    const candidate = immutableIntakeValue(selected.candidate);
    const { version, proof } = candidate;
    assertVersionContract(version);
    if (candidate.nodeCode !== request.nodeCode || candidate.sceneCode !== request.sceneCode ||
        candidate.scenePackageVersion !== request.scenePackageVersion || version.scope.sceneCode !== request.sceneCode ||
        version.scope.scenePackageVersion !== request.scenePackageVersion || !Number.isSafeInteger(version.revision) ||
        version.revision < 1) throw intakeDenied('INTAKE_PUBLICATION_SELECTION_MISMATCH');
    this.#window(version.effectiveFrom, version.effectiveTo);
    this.#window(proof.effectiveFrom, proof.effectiveTo);
    const selectedAt = await this.boundary();
    if (!matchesCurrentProfessionalApprovalProof(version, proof, selectedAt)) {
      throw intakeDenied('INTAKE_PUBLICATION_APPROVAL_MISMATCH');
    }
    const identity = intakePublicationIdentity(candidate);
    if (request.operation === 'ANSWER' && (!request.expectedPublication ||
        hashProfessionalKnowledgeContent({ ...request.expectedPublication }) !== hashProfessionalKnowledgeContent({ ...identity }))) {
      throw intakeDenied('INTAKE_PUBLICATION_EXPECTED_MISMATCH');
    }
    const qualification = this.#acquired(await authority.acquireQualification(candidate, this.client),
      'PROFESSIONAL_QUALIFICATION');
    this.#window(qualification.validFrom, qualification.validTo);
    const qualifiedAt = await this.boundary();
    const qualificationCheck = validateProfessionalQualification({ result: qualification, now: qualifiedAt, expected: {
      qualificationRef: proof.qualificationRef, reviewerIdentity: proof.reviewerIdentity,
      reviewerAccountId: proof.reviewerAccountId, reviewerPersonId: proof.reviewerPersonId, scope: proof.qualificationScope,
    } });
    if (qualificationCheck.status !== 'VALID') throw intakeDenied('INTAKE_PUBLICATION_QUALIFICATION_MISMATCH');
    const approved = this.#acquired(await authority.acquireApproval(candidate, this.client), 'PROFESSIONAL_APPROVAL');
    const approvedAt = await this.boundary();
    if (hashProfessionalKnowledgeContent({ ...approved }) !== hashProfessionalKnowledgeContent({ ...candidate }) ||
        !matchesCurrentProfessionalApprovalProof(approved.version, approved.proof, approvedAt)) {
      throw intakeDenied('INTAKE_PUBLICATION_CURRENT_APPROVAL_MISMATCH');
    }
    const binding: InternalPublicationUseBinding = { ...this.#scope, caseId: request.caseId, purpose: 'FAMILY_MANAGEMENT',
      versionId: version.id, revision: version.revision, proof };
    this.#insideGuard = true;
    return withInternalPublicationUse(this.client, binding, async () => {
      const { rows: [internal] } = await this.#raw.query<{ valid: boolean; valid_until: Date | null }>(
        'SELECT valid, valid_until FROM app.validate_professional_publication_use($1)', [JSON.stringify(binding)],
      );
      if (internal?.valid !== true) throw intakeDenied('INTAKE_PUBLICATION_INTERNAL_INVALID');
      if (internal.valid_until !== null) {
        if (!(internal.valid_until instanceof Date) || !Number.isFinite(internal.valid_until.getTime())) {
          throw intakeDenied('INTAKE_PUBLICATION_TIME_INVALID');
        }
        this.#windows.push({ from: Number.NEGATIVE_INFINITY, until: internal.valid_until.getTime() });
      }
      await this.boundary();
      const sceneBinding = immutableIntakeValue(authority.resolveSceneBinding(request.scenePackageVersion));
      const actualFacts = immutableIntakeValue(await facts(this.client, immutableIntakeValue({ ...this.#scope,
        caseId: request.caseId, nodeCode: request.nodeCode, nodeVersion: request.nodeVersion,
        sceneCode: request.sceneCode, scenePackageVersion: request.scenePackageVersion })));
      assertIntakeEligibilityFacts(actualFacts);
      const now = await this.boundary();
      const eligibility = evaluateProfessionalKnowledgeLocalEligibility({ version, sceneBinding,
        stage: actualFacts.stage, ageBand: actualFacts.ageBand, locale: actualFacts.locale,
        riskLevel: actualFacts.riskLevel, applicabilityFacts: actualFacts.applicabilityFacts,
        exclusionFacts: actualFacts.exclusionFacts, intervention: { status: 'NOT_REQUIRED' }, now });
      if (eligibility.status === 'UNAVAILABLE') unavailable(eligibility.dependency);
      if (eligibility.status !== 'ELIGIBLE') throw intakeDenied('INTAKE_PUBLICATION_INELIGIBLE');
      const checkBoundary = async (): Promise<void> => { await this.boundary(); };
      // 012 performs its existing exact display/answer mapping here, before
      // disclosure or semantic use. No new QUESTION wrapper is manufactured.
      const result = await localUse(this.client, immutableIntakeValue({ identity, content: version.content }), checkBoundary);
      await this.boundary();
      return result;
    });
  }

  async finish(): Promise<void> {
    this.#accepting = false;
    if (this.#usePending || this.#queries.size > 0) this.fail(intakeDenied('INTAKE_PUBLICATION_UNAWAITED_WORK'));
    if (this.#pendingUse) await this.#pendingUse.catch(() => {});
    while (this.#queries.size > 0) await Promise.allSettled([...this.#queries]);
    try { await this.boundary(true); } finally { this.#closed = true; }
  }

  async settle(pool: pg.Pool, committed: boolean, cause: unknown): Promise<'committed' | 'aborted' | null> {
    this.#closed = true;
    let status: 'committed' | 'aborted' | null = committed ? 'committed' : null;
    if (!committed) {
      try {
        const { rows: [row] } = await pool.query<{ status: string | null }>(
          'SELECT pg_xact_status($1::xid8) AS status', [this.xid],
        );
        if (row?.status === 'committed' || row?.status === 'aborted') status = row.status;
      } catch { /* Unknown physical settlement retains external protection. */ }
    }
    if (status === null) return null;
    const outcomes = await Promise.allSettled(this.#releases.map(async release => release()));
    const failures = outcomes.flatMap(outcome => outcome.status === 'rejected' ? [outcome.reason] : []);
    if (failures.length > 0) throw Object.assign(
      new AggregateError(failures, 'INTAKE_PUBLICATION_RELEASE_FAILED', { cause }),
      { code: 'INTAKE_PUBLICATION_RELEASE_FAILED', settlement: status, transactionId: this.xid },
    );
    return status;
  }
}

/**
 * Two intake questions only. The caller first obtains its canonical owner
 * locks and existing Case/Consent/Compliance/Safety permission, then calls use
 * before parsing answers or inspecting protected Evidence. External providers
 * must implement real revoke/use exclusion; synthetic DI is not publication.
 * No result is returned before physical settlement and release accounting.
 */
export async function withIntakeQuestionPublicationTransaction<T>(
  pool: pg.Pool,
  scopeInput: IntakeQuestionFamilyScope,
  run: (tx: pg.PoolClient, useCurrentQuestion: UseCurrentIntakeQuestion) => Promise<T>,
  authority: IntakeQuestionPublicationAuthority = unavailableIntakeQuestionAuthority,
): Promise<T> {
  const scope = immutableIntakeValue(scopeInput);
  const state: { attempt?: IntakePublicationAttempt } = {};
  let committed = false;
  let failure: unknown = null;
  let result: T | undefined;
  try {
    result = await withRlsTransaction(pool, { ...scope, purpose: 'FAMILY_MANAGEMENT' }, async raw => {
      const { rows: [initial] } = await raw.query<IntakeTransactionState>(
        `SELECT pg_current_xact_id()::text AS xid, pg_backend_pid() AS pid,
                current_setting('transaction_isolation') AS isolation, current_user AS role,
                app_account_id()::text AS account_id, app_person_id()::text AS person_id,
                app_family_id()::text AS family_id, app_current_purpose() AS purpose, clock_timestamp() AS now`,
      );
      if (!initial?.xid || initial.isolation !== 'read committed') throw intakeDenied('INTAKE_PUBLICATION_TRANSACTION_MISMATCH');
      const attempt = new IntakePublicationAttempt(raw, scope, initial);
      state.attempt = attempt;
      await attempt.boundary();
      let value: T | undefined;
      try {
        value = await run(attempt.client, (request, facts, localUse) => attempt.use(request, facts, localUse, authority));
      } catch (error) { attempt.fail(error); }
      await attempt.finish();
      return value as T;
    });
    committed = true;
  } catch (error) { failure = error; }
  const settlement = await state.attempt?.settle(pool, committed, failure);
  if (!committed) {
    if (settlement === 'committed') throw Object.assign(
      new Error('INTAKE_PUBLICATION_COMMIT_ACKNOWLEDGEMENT_LOST', { cause: failure }),
      { code: 'INTAKE_PUBLICATION_COMMIT_ACKNOWLEDGEMENT_LOST', settlement, transactionId: state.attempt?.xid },
    );
    if (settlement === null && state.attempt?.hasProtection) throw Object.assign(
      new Error('INTAKE_PUBLICATION_SETTLEMENT_UNKNOWN', { cause: failure }),
      { code: 'INTAKE_PUBLICATION_SETTLEMENT_UNKNOWN', settlement: 'unknown', transactionId: state.attempt.xid },
    );
    throw failure;
  }
  return result as T;
}

/** Caller resolves the staff grant from the authenticated account's self projection.
 * The actual authorization is the original 017 lock/context, not that discovery result.
 * Locks last through COMMIT; the final time check does not claim to freeze future revocations.
 */
type StaffMetadataActor = { accountId: string; personId: string; epoch: number; exp: number };
type StaffMetadataGrant = { id: string; validUntil: string | null };

export function readProfessionalCandidateMetadata(
  pool: pg.Pool, actor: StaffMetadataActor, grant: StaffMetadataGrant, after: string | null,
) {
  return withStaffMetadataAccess(pool, actor, grant, tx => listProfessionalCandidateMetadata(tx, after));
}

export function readProfessionalReleasedVersions(
  pool: pg.Pool, actor: StaffMetadataActor, grant: StaffMetadataGrant, after: string | null,
) {
  return withStaffMetadataAccess(pool, actor, grant, tx => listProfessionalReleasedVersionMetadata(tx, after));
}

async function withStaffMetadataAccess<T>(
  pool: pg.Pool, actor: StaffMetadataActor, grant: StaffMetadataGrant, read: (tx: pg.PoolClient) => Promise<T>,
) {
  const unauthenticated = () => Object.assign(new Error('Authentication required'), { statusCode: 401, code: 'UNAUTHENTICATED' });
  const forbidden = () => Object.assign(new Error('Forbidden'), { statusCode: 403, code: 'FORBIDDEN' });
  const result = await withIdentityTransaction(pool, { accountId: actor.accountId, purpose: 'SELF_IDENTITY' }, async tx => {
    await assertIdentityContextMatches(tx, { ...actor, purpose: 'SELF_IDENTITY' });
    // Stabilize both session epoch and the underlying Account→Person association.
    const principal = await tx.query(
      `SELECT a.status, a.session_epoch FROM accounts a JOIN persons p ON p.account_id=a.id
       WHERE a.id=$1 AND p.id=$2 FOR SHARE OF a,p`, [actor.accountId,actor.personId]);
    const current = principal.rows[0];
    if (current?.status !== 'ACTIVE' || current.session_epoch !== actor.epoch) throw unauthenticated();
    await tx.query('SELECT app.set_identity_context($1, $2)', [actor.accountId, 'PROFESSIONAL_KNOWLEDGE_ADMIN']);
    await assertIdentityContextMatches(tx, { ...actor, purpose: 'PROFESSIONAL_KNOWLEDGE_ADMIN' });
    await setProfessionalKnowledgeAdminContext(tx, grant.id);
    const currentAccess = async () => {
      const { rows } = await tx.query<{ session_ok:boolean; staff_ok:boolean }>(
        `SELECT clock_timestamp() < to_timestamp($1) AS session_ok,
           app.validate_professional_review_assignment($2,$3,$4) AS staff_ok`,
        [actor.exp,grant.id,actor.accountId,actor.personId]);
      if (rows[0]?.session_ok !== true) throw unauthenticated();
      if (rows[0]?.staff_ok !== true) throw forbidden();
    };
    await currentAccess();
    const page = await read(tx);
    await currentAccess();
    return page;
  });
  if (Date.now() >= actor.exp * 1000) throw unauthenticated();
  if (grant.validUntil !== null && Date.now() >= Date.parse(grant.validUntil)) throw forbidden();
  return result;
}
