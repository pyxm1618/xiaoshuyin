import crypto from 'node:crypto';
import type pg from 'pg';
import {
  createKnowledgeCandidate,
  createKnowledgeSuccessor,
  recordKnowledgeReview,
  releaseKnowledgeVersion,
} from '../../apps/server/api/src/services/professional-knowledge.js';
import { withProfessionalKnowledgeAdminTransaction } from '../../apps/server/api/src/db/tx.js';
import { getProfessionalKnowledgeVersion } from '../../packages/domain/src/professional-knowledge-repository.js';
import {
  hashProfessionalKnowledgeApprovalBinding,
  hashProfessionalKnowledgeContent,
  hashProfessionalKnowledgeSourceSet,
  type ProfessionalApprovalProof,
  type ProfessionalKnowledgeVersionSnapshot,
} from '../../packages/domain/src/professional-knowledge.js';
import type {
  InterventionDefinitionSemanticPayload,
} from '../../packages/domain/src/index.js';
import {
  composeInterventionProtectedUseLedger,
  type ProtectedInterventionApprovalGuarantee,
  type ProtectedInterventionQualificationGuarantee,
  type ProtectedInterventionUseDependency,
  type ProtectedInterventionUseLedger,
  type ProtectedCatalogMember,
  type ProtectedInterventionUseRequest,
} from '../../apps/server/api/src/services/intervention-professional-authority.js';

export interface PublicationActor {
  readonly accountId: string;
  readonly personId: string;
}

export interface ProtectedPublicationInput {
  readonly definition: {
    readonly definitionId: string;
    readonly definitionVersion: number;
    readonly contentHash: string;
  };
  readonly semantic: InterventionDefinitionSemanticPayload;
  readonly scenePackageVersion?: string;
  /** Explicit test-only use scope; never broadens an existing publication. */
  readonly stages?: readonly string[];
  readonly qualification?: Partial<ProtectedInterventionQualificationGuarantee>;
  readonly approval?: Partial<ProtectedInterventionApprovalGuarantee>;
  /** Publish a real successor that atomically supersedes this predecessor. */
  readonly predecessor?: {
    readonly versionId: string;
    readonly expectedRevision: number;
  };
}

export interface ProtectedPublication {
  readonly versionId: string;
  readonly snapshot: ProfessionalKnowledgeVersionSnapshot;
  readonly proof: ProfessionalApprovalProof;
  readonly artifactIdentity: string;
  readonly qualification: ProtectedInterventionQualificationGuarantee;
  readonly approval: ProtectedInterventionApprovalGuarantee;
  readonly sourceRefs: readonly string[];
  readonly semantic: InterventionDefinitionSemanticPayload;
  readonly scenePackageVersion: string;
  readonly reviewer: PublicationActor & { readonly assignmentId: string };
  readonly dependencies: {
    qualification: ProtectedInterventionUseDependency<ProtectedInterventionQualificationGuarantee>;
    approval: ProtectedInterventionUseDependency<ProtectedInterventionApprovalGuarantee>;
  };
  /** New ledger over the currently persisted snapshot with controllable sources. */
  createLedger(overrides?: {
    qualification?: ProtectedInterventionQualificationGuarantee;
    approval?: ProtectedInterventionApprovalGuarantee;
    qualificationAvailable?: boolean;
    approvalAvailable?: boolean;
    now?: () => number;
  }): ProtectedInterventionUseLedger;
  /** Serialized test-only revoke: resolves only after the active lease releases. */
  revokeQualification(): Promise<void>;
  revokeApproval(): Promise<void>;
  restoreQualification(): void;
  restoreApproval(): void;
  activeLeases(): number;
  refresh(): Promise<ProfessionalKnowledgeVersionSnapshot>;
  request(
    actor: PublicationActor,
    familyId: string,
    caseId: string,
    caseVersion: number
  ): ProtectedInterventionUseRequest;
}

interface LeaseSource<T> {
  readonly dependency: ProtectedInterventionUseDependency<T>;
  revoke(): Promise<void>;
  restore(): void;
  activeLeases(): number;
}

function leaseSource<T>(initial: T): LeaseSource<T> {
  let value = initial;
  let revoked = false;
  const leases = new Set<symbol>();
  let waiting: (() => void) | null = null;
  let revokeSettled = false;

  const settle = () => {
    if (revoked && leases.size === 0 && waiting !== null) {
      waiting();
      waiting = null;
      revokeSettled = true;
    }
  };

  return {
    dependency: {
      async acquire() {
        if (revoked) return { status: 'UNAVAILABLE' } as const;
        const token = Symbol('lease');
        leases.add(token);
        let released = false;
        return {
          status: 'ACQUIRED' as const,
          value,
          async release() {
            if (released) return;
            released = true;
            leases.delete(token);
            settle();
          },
        };
      },
    },
    revoke() {
      if (revoked && revokeSettled) return Promise.resolve();
      revoked = true;
      if (leases.size === 0) {
        revokeSettled = true;
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => { waiting = resolve; });
    },
    restore() {
      revoked = false;
      revokeSettled = false;
    },
    activeLeases() {
      return leases.size;
    },
  };
}

function sourceHash(index: number): string {
  return String(index + 1).padStart(64, '0');
}

export interface PublicationDeps {
  readonly admin: pg.Pool;
  readonly pool: pg.Pool;
  readonly login: (label: string) => Promise<PublicationActor>;
}

async function createStaff(
  deps: PublicationDeps,
  label: string
): Promise<PublicationActor & { readonly assignmentId: string }> {
  const actor = await deps.login(label + crypto.randomUUID());
  const { rows: [assignment] } = await deps.admin.query<{ id: string }>(
    `INSERT INTO staff_assignments
       (account_id, person_id, capability, scope_type, granted_by_account_id, valid_from)
     VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1,clock_timestamp() - interval '1 minute')
     RETURNING id`,
    [actor.accountId, actor.personId]
  );
  return { ...actor, assignmentId: assignment!.id };
}

export async function publishProtectedIntervention(
  deps: PublicationDeps,
  input: ProtectedPublicationInput
): Promise<ProtectedPublication> {
  const scenePackageVersion = input.scenePackageVersion ?? 'v1';
  const sceneCode = 'DIGITAL_USE';
  const scope = {
    product: 'V1' as const,
    sceneCode,
    scenePackageVersion,
    stages: [...(input.stages ?? ['ASSESSMENT', 'GOALS', 'PLANNING', 'EXECUTION'])],
    ageBands: ['ADULT' as const],
    locale: 'zh-CN',
  };
  const sourceRefs = [...input.semantic.professional_source_refs];
  if (sourceRefs.length === 0) {
    throw new Error('PROTECTED_PUBLICATION_FIXTURE_REQUIRES_SOURCE_REFS');
  }
  const sources = sourceRefs.map((sourceRef, index) => ({
    sourceRef,
    sourceVersion: String(index + 1),
    sourceHash: sourceHash(index),
    locator: null,
    metadata: {},
  }));
  const content = { interventionDefinition: input.semantic };
  const candidate = {
    knowledgeKey: 'protected-' + crypto.randomUUID(),
    semanticVersion: input.predecessor === undefined ? '1.0.0' : '1.0.1',
    content,
    sources,
    contentHash: hashProfessionalKnowledgeContent(content),
    sourceSetHash: hashProfessionalKnowledgeSourceSet(sources),
    scope: {
      ...scope,
      applicability: [],
      exclusions: [],
      riskLevels: ['LOW' as const],
      professionalContentPackageRef: null,
      interventionDefinitionRef: input.definition,
    },
  };
  const author = await createStaff(deps, 'protected-author');
  const reviewer = await createStaff(deps, 'protected-reviewer');
  const created = input.predecessor === undefined
    ? await createKnowledgeCandidate({
        pool: deps.pool,
        ...author,
        idempotencyKey: crypto.randomUUID(),
        candidate,
      })
    : await (async () => {
        const { rows: [predecessor] } = await deps.admin.query<{ knowledge_id: string }>(
          'SELECT knowledge_id FROM professional_knowledge_versions WHERE id = $1',
          [input.predecessor.versionId]
        );
        if (!predecessor) {
          throw new Error('PROTECTED_PUBLICATION_FIXTURE_PREDECESSOR_MISSING');
        }
        const { knowledgeKey: _knowledgeKey, ...successorCandidate } = candidate;
        const successor = await createKnowledgeSuccessor({
          pool: deps.pool,
          ...author,
          idempotencyKey: crypto.randomUUID(),
          knowledgeId: predecessor.knowledge_id,
          predecessorVersionId: input.predecessor.versionId,
          expectedPredecessorRevision: input.predecessor.expectedRevision,
          candidate: successorCandidate,
        });
        return {
          knowledgeId: predecessor.knowledge_id,
          versionId: successor.versionId,
          revision: successor.revision,
        };
      })();
  const now = Date.now();
  const qualificationResult = {
    status: 'RESOLVED' as const,
    qualificationRef: 'protected-qualification-' + crypto.randomUUID(),
    reviewerIdentity: 'protected-reviewer-' + crypto.randomUUID(),
    reviewerAccountId: reviewer.accountId,
    reviewerPersonId: reviewer.personId,
    scope,
    validFrom: input.qualification?.validFrom ?? new Date(now - 60_000).toISOString(),
    validTo: input.qualification?.validTo === undefined ? null : input.qualification.validTo,
  };
  const qualificationProvider = { async resolve() { return qualificationResult; } };
  await recordKnowledgeReview({
    pool: deps.pool,
    ...reviewer,
    idempotencyKey: crypto.randomUUID(),
    versionId: created.versionId,
    expectedRevision: created.revision,
    outcome: 'REVIEWED',
    qualificationProvider,
    reviewerIdentity: qualificationResult.reviewerIdentity,
    qualificationRef: qualificationResult.qualificationRef,
  });
  const reviewed = await withProfessionalKnowledgeAdminTransaction(deps.pool, reviewer,
    (tx) => getProfessionalKnowledgeVersion(tx, created.versionId));
  if (reviewed === null) throw new Error('PROTECTED_PUBLICATION_FIXTURE_REVIEW_MISSING');
  const proof: ProfessionalApprovalProof = {
    proofId: 'protected-proof-' + crypto.randomUUID(),
    knowledgeId: created.knowledgeId,
    semanticVersion: candidate.semanticVersion,
    contentHash: candidate.contentHash,
    sourceSetHash: candidate.sourceSetHash,
    semanticBindingHash: hashProfessionalKnowledgeApprovalBinding(reviewed),
    sourceRefs,
    scope,
    professionalContentPackageRef: null,
    reviewerIdentity: qualificationResult.reviewerIdentity,
    reviewerAccountId: reviewer.accountId,
    reviewerPersonId: reviewer.personId,
    staffAssignmentRef: reviewer.assignmentId,
    staffCapability: 'PROFESSIONAL_REVIEW',
    qualificationRef: qualificationResult.qualificationRef,
    qualificationScope: scope,
    approvalStatus: 'APPROVED',
    publicationStatus: 'EFFECTIVE',
    reviewedAt: input.approval?.reviewedAt ?? new Date(now - 1000).toISOString(),
    effectiveFrom: input.approval?.effectiveFrom ?? new Date(now - 1000).toISOString(),
    effectiveTo: input.approval?.effectiveTo === undefined ? null : input.approval.effectiveTo,
  };
  await releaseKnowledgeVersion({
    pool: deps.pool,
    ...reviewer,
    idempotencyKey: crypto.randomUUID(),
    versionId: created.versionId,
    expectedRevision: reviewed.revision,
    approvalProofId: proof.proofId,
    qualificationProvider,
    approvalProvider: {
      async resolve() { return { status: 'RESOLVED', proof }; },
      async revalidate() { return { status: 'RESOLVED', proof }; },
    },
    sceneBindingResolver() {
      return {
        status: 'RESOLVED',
        sceneCode,
        scenePackageVersion,
        refs: [{
          knowledgeId: proof.knowledgeId,
          semanticVersion: proof.semanticVersion,
          contentHash: proof.contentHash,
          sourceSetHash: proof.sourceSetHash,
        }],
      };
    },
  });
  const snapshot = await withProfessionalKnowledgeAdminTransaction(deps.pool, reviewer,
    (tx) => getProfessionalKnowledgeVersion(tx, created.versionId));
  if (snapshot === null) throw new Error('PROTECTED_PUBLICATION_FIXTURE_RELEASE_MISSING');

  const artifactIdentity = 'protected-artifact:' + proof.proofId;
  const qualification: ProtectedInterventionQualificationGuarantee = {
    qualificationRef: proof.qualificationRef,
    scopeRef: sceneCode,
    scope: qualificationResult.scope,
    reviewerIdentityRef: proof.reviewerIdentity,
    reviewerAccountId: proof.reviewerAccountId,
    reviewerPersonId: proof.reviewerPersonId,
    staffAssignmentRef: proof.staffAssignmentRef,
    status: 'VALID',
    validFrom: proof.effectiveFrom,
    validTo: qualificationResult.validTo,
    ...input.qualification,
  };
  const approval: ProtectedInterventionApprovalGuarantee = {
    proofId: proof.proofId,
    artifactIdentity,
    status: 'APPROVED',
    publicationStatus: 'EFFECTIVE',
    lifecycleStatus: 'CURRENT',
    reviewedAt: proof.reviewedAt,
    effectiveFrom: proof.effectiveFrom,
    effectiveTo: proof.effectiveTo,
    ...input.approval,
  };

  const qualificationSource = leaseSource(qualification);
  const approvalSource = leaseSource(approval);

  return {
    versionId: snapshot.id,
    snapshot,
    proof,
    artifactIdentity,
    qualification,
    approval,
    sourceRefs,
    semantic: input.semantic,
    scenePackageVersion,
    reviewer,
    dependencies: { qualification: qualificationSource.dependency, approval: approvalSource.dependency },
    createLedger(overrides = {}) {
      const qualificationDependency =
        overrides.qualificationAvailable === false
          ? unavailableDependency()
          : overrides.qualification === undefined
            ? qualificationSource.dependency
            : fixedDependency(overrides.qualification);
      const approvalDependency =
        overrides.approvalAvailable === false
          ? unavailableDependency()
          : overrides.approval === undefined
            ? approvalSource.dependency
            : fixedDependency(overrides.approval);
      return composeInterventionProtectedUseLedger({
        version: snapshot,
        proof,
        artifactIdentity,
        qualification: qualificationDependency,
        approval: approvalDependency,
        now: overrides.now,
      });
    },
    revokeQualification() {
      return qualificationSource.revoke();
    },
    revokeApproval() {
      return approvalSource.revoke();
    },
    restoreQualification() {
      qualificationSource.restore();
    },
    restoreApproval() {
      approvalSource.restore();
    },
    activeLeases() {
      return qualificationSource.activeLeases() + approvalSource.activeLeases();
    },
    refresh() {
      return withProfessionalKnowledgeAdminTransaction(deps.pool, reviewer,
        (tx) => getProfessionalKnowledgeVersion(tx, snapshot.id)).then((next) => {
          if (next === null) throw new Error('PROTECTED_PUBLICATION_FIXTURE_REFRESH_MISSING');
          return next;
        });
    },
    request(actor, familyId, caseId, caseVersion) {
      return {
        actor: { accountId: actor.accountId, personId: actor.personId },
        familyId,
        caseId,
        caseVersion,
        scenePackageVersion,
        definition: {
          definitionId: input.definition.definitionId,
          definitionVersion: input.definition.definitionVersion,
          contentHash: input.definition.contentHash,
          sceneId: sceneCode,
          interventionCode: '',
        },
        definitionSemantic: input.semantic,
        sourceRefs,
        approvalScope: sceneCode,
        actualUse: { stage: 'GOALS', ageBand: 'ADULT', locale: scope.locale },
        requiredFactRefs: [
          ...new Set([
            ...input.semantic.applicable_conditions,
            ...input.semantic.exclusion_or_contraindication_conditions,
          ].map(({ fact_ref }) => fact_ref)),
        ],
      };
    },
  };
}

function fixedDependency<T>(value: T): ProtectedInterventionUseDependency<T> {
  return {
    async acquire() {
      return { status: 'ACQUIRED', value, release: async () => undefined };
    },
  };
}

function unavailableDependency<T>(): ProtectedInterventionUseDependency<T> {
  return {
    async acquire() {
      return { status: 'UNAVAILABLE' };
    },
  };
}

type Acquisition = Awaited<ReturnType<ProtectedInterventionUseLedger['acquire']>>;

/**
 * Route-level ledger for fixtures that each publish their own version. The
 * owning service hands over an exact request, so routing by definition
 * identity keeps every fixture independent without a caller-injected provider.
 */
export function createPublicationRegistryLedger(): {
  readonly ledger: ProtectedInterventionUseLedger;
  add(
    publication: ProtectedPublication,
    overrides?: Parameters<ProtectedPublication['createLedger']>[0],
    scheduledFrom?: string,
  ): () => void;
  /** Fail this exact definition closed without deleting the publication. */
  suspend(definitionId: string): void;
  resume(definitionId: string): void;
  clear(): void;
} {
  const entries: Array<{
    definition: NonNullable<ProfessionalKnowledgeVersionSnapshot['scope']['interventionDefinitionRef']>;
    publication: ProtectedPublication;
    ledger: ProtectedInterventionUseLedger;
    suspended: boolean;
    withoutApproval: boolean;
    effectiveFrom: string;
  }> = [];
  let activeCatalogReads = 0;
  function requireUnpinnedCatalog() {
    if (activeCatalogReads > 0) throw new Error('TEST_CATALOG_SET_PINNED');
  }
  return {
    ledger: {
      async protectCatalogSet(tx, requests, bindRelease) {
        activeCatalogReads += 1;
        bindRelease(async () => { activeCatalogReads -= 1; });
        const { rows: [clock] } = await tx.query<{ now_at: Date }>('SELECT clock_timestamp() AS now_at');
        if (!clock) return null;
        const members: ProtectedCatalogMember[] = [];
        let nextEffectiveAt = Infinity;
        for (const request of requests) {
          const candidates = entries.filter(({ definition, publication }) => {
            const scope = publication.proof.scope;
            const { stage, ageBand, locale } = request.actualUse;
            return definition.definitionId === request.definition.definitionId &&
              definition.definitionVersion === request.definition.definitionVersion &&
              definition.contentHash === request.definition.contentHash &&
              scope.sceneCode === request.definition.sceneId &&
              scope.scenePackageVersion === request.scenePackageVersion &&
              scope.stages.includes(stage) &&
              ageBand !== null && scope.ageBands.includes(ageBand) &&
              scope.locale === locale;
          });

          if (!candidates.length || candidates.some(entry => entry.suspended)) return null;
          for (const candidate of candidates) {
            const effectiveAt = Date.parse(candidate.effectiveFrom);
            if (effectiveAt > clock.now_at.getTime()) nextEffectiveAt = Math.min(nextEffectiveAt, effectiveAt);
          }
          const now = clock.now_at.getTime();
          const current = candidates.filter(entry => {
            const until = entry.publication.proof.effectiveTo;
            return Date.parse(entry.effectiveFrom) <= now && (until === null || Date.parse(until) > now);
          });
          const eligible = current.length <= 1 ? current : (await Promise.all(current.map(async entry => {
            const snapshot = await entry.publication.refresh();
            // An overlap can only be resolved using positive evidence that an
            // older publication is no longer live. A query error fails the root.
            return snapshot.lifecycleStatus === 'SUPERSEDED' || snapshot.lifecycleStatus === 'RETIRED'
              ? null : entry;
          }))).filter(entry => entry !== null);
          if (eligible.length > 1) return null;
          const entry = eligible[0];
          if (!entry || entry.withoutApproval) {
            members.push({ status: 'WITHOUT_APPROVAL', request });
            continue;
          }
          const acquisition = await entry.ledger.acquire(tx, request, bindRelease);
          if (acquisition.status !== 'ACQUIRED') return null;
          if (acquisition.releaseAfterSettlement) bindRelease(acquisition.releaseAfterSettlement);
          members.push({ status: 'ACQUIRED', request, acquisition: { ...acquisition, releaseAfterSettlement: undefined } });
        }
        return { members, validUntil: nextEffectiveAt === Infinity ? null : new Date(nextEffectiveAt).toISOString() };
      },
      async acquire(tx, request, bindRelease): Promise<Acquisition> {
        // Later registrations shadow earlier ones for the same definition, so
        // an expiring re-publication can be staged and then withdrawn.
        let entry: (typeof entries)[number] | undefined;
        for (let index = entries.length - 1; index >= 0; index -= 1) {
          if (entries[index]!.definition.definitionId === request.definition.definitionId) {
            entry = entries[index]!;
            break;
          }
        }
        if (entry === undefined || entry.suspended) {
          return { status: 'UNAVAILABLE', reason: 'PROTECTED_USE_MAPPING_MISSING' } as const;
        }
        return entry.ledger.acquire(tx, request, bindRelease);
      },
    },
    add(publication, overrides, scheduledFrom) {
      requireUnpinnedCatalog();
      const definition = publication.snapshot.scope.interventionDefinitionRef;
      if (definition == null) throw new Error('PROTECTED_PUBLICATION_FIXTURE_DEFINITION_MISSING');
      const ledger = publication.createLedger(overrides);
      const effectiveFrom = scheduledFrom ?? publication.proof.effectiveFrom;
      if (!Number.isFinite(Date.parse(effectiveFrom)) || Date.parse(effectiveFrom) < Date.parse(publication.proof.effectiveFrom)) {
        throw new Error('TEST_CATALOG_INVALID_EFFECTIVE_FROM');
      }
      const entry = {
        definition, publication, ledger, suspended: false, effectiveFrom,
        withoutApproval: overrides?.approvalAvailable === false,
      };
      entries.push(entry);
      return () => {
        requireUnpinnedCatalog();
        const index = entries.indexOf(entry);
        if (index >= 0) entries.splice(index, 1);
      };
    },
    suspend(definitionId) {
      requireUnpinnedCatalog();
      for (const entry of entries) if (entry.definition.definitionId === definitionId) entry.suspended = true;
    },
    resume(definitionId) {
      requireUnpinnedCatalog();
      for (const entry of entries) if (entry.definition.definitionId === definitionId) entry.suspended = false;
    },
    clear() {
      requireUnpinnedCatalog();
      entries.length = 0;
    },
  };
}

/** Isolated Goal Owner read. The exact lookup is nested under a materialized DB-clock fence. */
export async function readIsolatedProtectedGoal(
  tx: pg.PoolClient,
  input: Parameters<import('../../apps/server/api/src/services/caregiver-action-plan.js').ReadProtectedCaregiverGoalFacts>[1],
  ownerValidUntil: string | null,
  assertNoLookup?: (plan: unknown) => void,
): Promise<boolean> {
  const lookup = `WITH live_use AS MATERIALIZED (
       SELECT $3::uuid AS goal_id, $4::integer AS version, $5::uuid AS case_id,
              $6::uuid AS family_id, $7::uuid AS person_id
       WHERE clock_timestamp() < LEAST($1::timestamptz, $2::timestamptz)
         AND app_current_purpose() = $8
         AND app_person_id() = $7
         AND app_family_id() = $6
     )
     SELECT exact_goal.version FROM live_use
     CROSS JOIN LATERAL (
       SELECT g.version FROM goals g
       JOIN plan_versions p ON p.id=$9 AND p.content_hash=$10
         AND p.case_id=g.case_id AND p.family_id=g.family_id
         AND p.goal_id=g.goal_id AND p.goal_version=g.version
         AND p.owner_person_id=live_use.person_id
       WHERE g.goal_id=live_use.goal_id AND g.version=live_use.version
         AND g.case_id=live_use.case_id AND g.family_id=live_use.family_id
         AND g.saved_by_person_id=live_use.person_id
       OFFSET 0
     ) exact_goal`;
  const bindings = [input.validUntil, ownerValidUntil, input.goalId, input.goalVersion,
    input.caseId, input.familyId, input.personId, input.purpose, input.planVersionId, input.planContentHash];
  if (assertNoLookup) {
    const { rows: [plan] } = await tx.query('EXPLAIN (ANALYZE, FORMAT JSON) ' + lookup, bindings);
    assertNoLookup(plan?.['QUERY PLAN']);
  }
  const { rowCount } = await tx.query(lookup, bindings);
  return rowCount === 1;
}
