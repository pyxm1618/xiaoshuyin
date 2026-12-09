import type pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import {
  assertComplianceObligationsSupported,
  createServerFeatureDescriptor,
  evaluateCompliance,
  loadComplianceEvaluationSnapshot,
  lockComplianceFeatureEvaluationBasis,
  type ComplianceObligation,
} from '@xiaoshuyin/compliance';
import {
  FAMILY_MEMORY_A_AUDIENCE,
  FAMILY_MEMORY_A_PURPOSE,
  FamilyMemoryError,
  admitDerivedMemory,
  assertOrdinaryProgressionAllowedRaw,
  buildA1001SleepMemoryCandidate,
  buildFamilyMemoryAdmissionKey,
  buildFamilyMemoryIdentityKey,
  buildFamilyMemoryProjection,
  deriveFamilyMemoryId,
  deriveSourceContentDigest,
  findA1001CompletionEvents,
  findCurrentA1001SleepStatementRefs,
  isA1001SourceCurrent,
  lockCurrentA1001SourceAssertion,
  lockA1001SourceAssertionExact,
  lockDerivedMemory,
  purgeDerivedMemory,
  readCurrentA1001SourceContent,
  readDerivedMemoryLinks,
  readDerivedMemoryRow,
  type FamilyMemoryProjection,
  type FamilyMemoryScope,
} from '@xiaoshuyin/domain';
import { withAuthorizedCaseRead } from '../auth/case-read-release.js';
import {
  assertAssessmentCompliance,
  requireDigitalUseAssessmentTarget,
} from './digital-use-assessment.js';

export { FamilyMemoryError } from '@xiaoshuyin/domain';

const TECH_SCOPE_FEATURE = createServerFeatureDescriptor({
  featureCode: FAMILY_MEMORY_A_PURPOSE,
  featureContractRevision: 'v1',
  capabilityLabel: 'Family Memory Foundation A-TECH-v1',
});

const TECH_SCOPE_OBLIGATIONS = [
  'REQUIRE_MINOR_MODE',
] as const satisfies readonly ComplianceObligation[];

export interface FamilyMemoryActor {
  readonly accountId: string;
  readonly personId: string;
}

export interface FamilyMemoryRequestBase {
  readonly pool: pg.Pool;
  readonly actor: FamilyMemoryActor;
  readonly authorizationHeader?: string;
  readonly sessionSecret: string;
  readonly caseId: string;
  readonly targetPersonId?: string;
  readonly asOf?: Date;
}

export interface AdmitFamilyMemoryRequest extends FamilyMemoryRequestBase {
  readonly assertionId?: string;
  readonly eventId?: string;
  readonly expectedVersion?: number;
}

export interface PurgeFamilyMemoryRequest extends FamilyMemoryRequestBase {
  readonly memoryId: string;
  readonly version: number;
}

export interface AdmitFamilyMemoryResult {
  readonly inserted: boolean;
  readonly memoryId: string;
  readonly version: number;
  readonly state: 'CURRENT' | 'INVALIDATED' | 'PURGED';
  readonly createdAt: string;
}

export type FamilyMemoryReadStatus = 'PRESENT' | 'AUTHORIZED_EMPTY' | 'STALE';

export interface ReadFamilyMemoryResult {
  readonly status: FamilyMemoryReadStatus;
  readonly projection?: FamilyMemoryProjection;
}

export interface PurgeFamilyMemoryResult {
  readonly purged: boolean;
  readonly deletedLinks: number;
}

function identityFor(
  familyId: string,
  caseId: string,
  reporterPersonId: string,
  subjectPersonId: string
) {
  return {
    familyId,
    caseId,
    subjectPersonId,
    reporterPersonId,
    purpose: FAMILY_MEMORY_A_PURPOSE,
    audience: FAMILY_MEMORY_A_AUDIENCE,
  };
}

async function evaluateTechnicalScope(
  tx: pg.PoolClient,
  actorPersonId: string,
  targetPersonId: string
) {
  await lockComplianceFeatureEvaluationBasis(tx, TECH_SCOPE_FEATURE);
  const snapshot = await loadComplianceEvaluationSnapshot(drizzle(tx), tx, {
    descriptor: TECH_SCOPE_FEATURE,
    processingCategory: 'OTHER_FEATURE',
    actorPersonId,
    targetPersonId,
    supportedObligations: TECH_SCOPE_OBLIGATIONS,
  });
  return assertComplianceObligationsSupported(
    evaluateCompliance(snapshot),
    TECH_SCOPE_OBLIGATIONS
  );
}

function assertPolicyGate(
  result: Awaited<ReturnType<typeof evaluateTechnicalScope>>
): void {
  if (result.gate !== 'ALLOW') {
    throw new FamilyMemoryError('FAMILY_MEMORY_POLICY_BLOCKED', result.reasonCode ?? 'blocked');
  }
}

function assertPolicyWindow(
  result: Awaited<ReturnType<typeof evaluateTechnicalScope>>,
  asOf: Date
): void {
  if (result.gate !== 'ALLOW') {
    throw new FamilyMemoryError('FAMILY_MEMORY_POLICY_BLOCKED', result.reasonCode ?? 'blocked');
  }
  const asOfMs = asOf.getTime();
  const fromMs = result.effectiveFrom ? Date.parse(result.effectiveFrom) : null;
  const untilMs = result.effectiveUntil ? Date.parse(result.effectiveUntil) : null;
  if (fromMs !== null && asOfMs < fromMs) {
    throw new FamilyMemoryError('FAMILY_MEMORY_POLICY_STALE', 'policy not effective yet');
  }
  if (untilMs !== null && asOfMs >= untilMs) {
    throw new FamilyMemoryError('FAMILY_MEMORY_POLICY_STALE', 'policy window lapsed');
  }
}

function sourceEventMetadata(metadata: Record<string, unknown>): {
  scenePackageVersion: string;
  nodeRevision: number;
} {
  const packageVersion = metadata['scenePackageVersion'];
  const revision = metadata['nodeRevision'];
  if (
    typeof packageVersion !== 'string' ||
    packageVersion.length === 0 ||
    typeof revision !== 'number' ||
    !Number.isInteger(revision) ||
    revision < 1
  ) {
    throw new FamilyMemoryError(
      'FAMILY_MEMORY_SOURCE_EVENT_MISMATCH',
      'A1001 completion event metadata is incomplete'
    );
  }
  return { scenePackageVersion: packageVersion, nodeRevision: revision };
}

export async function admitFamilyMemoryFromA1001(
  input: AdmitFamilyMemoryRequest
): Promise<AdmitFamilyMemoryResult> {
  return withAuthorizedCaseRead({
    pool: input.pool,
    actor: input.actor,
    authorizationHeader: input.authorizationHeader,
    sessionSecret: input.sessionSecret,
    caseId: input.caseId,
    callback: async (ctx) => {
      await assertOrdinaryProgressionAllowedRaw(ctx.tx, { caseId: input.caseId });
      const targetPersonId = await requireDigitalUseAssessmentTarget(
        ctx.tx,
        input.caseId,
        input.targetPersonId
      );
      await assertAssessmentCompliance(ctx.tx, ctx.actor.personId, targetPersonId);
      const policy = await evaluateTechnicalScope(ctx.tx, ctx.actor.personId, targetPersonId);
      assertPolicyGate(policy);
      const policyValidUntil = policy.effectiveUntil
        ? new Date(policy.effectiveUntil)
        : null;
      const scope: FamilyMemoryScope = {
        familyId: ctx.familyId,
        caseId: input.caseId,
        reporterPersonId: ctx.actor.personId,
        subjectPersonId: targetPersonId,
      };

      const refs = await findCurrentA1001SleepStatementRefs(ctx.tx, input.caseId);
      if (refs.length === 0) {
        throw new FamilyMemoryError(
          'FAMILY_MEMORY_SOURCE_UNAVAILABLE',
          'No current A1001 sleep-impact statement'
        );
      }
      if (refs.length > 1) {
        throw new FamilyMemoryError(
          'FAMILY_MEMORY_SOURCE_AMBIGUOUS',
          'Multiple current A1001 sleep-impact statements'
        );
      }
      const ref = refs[0]!;
      if (input.assertionId !== undefined && input.assertionId !== ref.id) {
        throw new FamilyMemoryError('FAMILY_MEMORY_SOURCE_NOT_FOUND');
      }
      if (
        ref.family_id !== ctx.familyId ||
        ref.case_id !== input.caseId ||
        ref.subject_person_id !== targetPersonId ||
        ref.source_person_id !== ctx.actor.personId
      ) {
        throw new FamilyMemoryError('FAMILY_MEMORY_SOURCE_NOT_FOUND');
      }

      const locked = await lockCurrentA1001SourceAssertion(ctx.tx, {
        familyId: ctx.familyId,
        caseId: input.caseId,
        assertionId: ref.id,
        subjectPersonId: targetPersonId,
        reporterPersonId: ctx.actor.personId,
      });
      if (!locked) {
        throw new FamilyMemoryError('FAMILY_MEMORY_SOURCE_UNAVAILABLE');
      }

      const source = await readCurrentA1001SourceContent(ctx.tx, {
        familyId: ctx.familyId,
        caseId: input.caseId,
        assertionId: locked.id,
        subjectPersonId: targetPersonId,
        reporterPersonId: ctx.actor.personId,
      });
      if (!source) {
        throw new FamilyMemoryError('FAMILY_MEMORY_STALE_CANDIDATE');
      }

      let candidate;
      try {
        candidate = buildA1001SleepMemoryCandidate(source.content);
      } catch (error) {
        if (error instanceof FamilyMemoryError && error.code === 'FAMILY_MEMORY_SOURCE_UNRESOLVED') {
          throw new FamilyMemoryError('FAMILY_MEMORY_SOURCE_UNAVAILABLE', error.message);
        }
        throw error;
      }

      const identity = identityFor(
        ctx.familyId,
        input.caseId,
        ctx.actor.personId,
        targetPersonId
      );
      const identityKey = buildFamilyMemoryIdentityKey(identity);
      const memoryId = deriveFamilyMemoryId(identityKey);
      const existing = await readDerivedMemoryRow(ctx.tx, memoryId, scope);

      let existingLink: Awaited<ReturnType<typeof readDerivedMemoryLinks>>[number] | null =
        null;
      let correctionCandidate = false;
      if (existing && existing.state !== 'PURGED') {
        const existingLinks = await readDerivedMemoryLinks(
          ctx.tx,
          memoryId,
          existing.version,
          scope
        );
        if (existingLinks.length !== 1) {
          throw new FamilyMemoryError(
            'FAMILY_MEMORY_SOURCE_UNAVAILABLE',
            'existing generation is not bound to exactly one source'
          );
        }
        existingLink = existingLinks[0]!;
        correctionCandidate = existingLink.source_id !== locked.id;
      }

      const events = await findA1001CompletionEvents(ctx.tx, {
        familyId: ctx.familyId,
        caseId: input.caseId,
        assertionId: locked.id,
        actorAccountId: ctx.actor.accountId,
      });
      if (events.length !== 1) {
        if (correctionCandidate) {
          // A source that supersedes the retained generation without a real
          // actor-bound 012 completion event is not a lawful correction.
          throw new FamilyMemoryError(
            'FAMILY_MEMORY_SOURCE_UNAVAILABLE',
            'no real 012 completion event for the correcting source'
          );
        }
        throw new FamilyMemoryError('FAMILY_MEMORY_SOURCE_EVENT_MISMATCH');
      }
      const event = events[0]!;
      if (input.eventId !== undefined && input.eventId !== event.id) {
        throw new FamilyMemoryError('FAMILY_MEMORY_SOURCE_EVENT_MISMATCH');
      }
      const { scenePackageVersion, nodeRevision } = sourceEventMetadata(event.metadata);

      let version = 1;
      let expectedVersion: number | null = input.expectedVersion ?? null;
      if (existing && existing.state !== 'PURGED' && existingLink) {
        if (existingLink.source_id === locked.id) {
          if (existingLink.source_event_id !== event.id) {
            throw new FamilyMemoryError('FAMILY_MEMORY_SOURCE_EVENT_MISMATCH');
          }
          version = existing.version;
        } else {
          if (existing.state !== 'CURRENT') {
            throw new FamilyMemoryError('FAMILY_MEMORY_STALE_CANDIDATE');
          }
          if (existingLink.source_event_id === event.id) {
            throw new FamilyMemoryError('FAMILY_MEMORY_SOURCE_EVENT_MISMATCH');
          }
          if (locked.supersedes_id !== existingLink.source_id) {
            throw new FamilyMemoryError(
              'FAMILY_MEMORY_SOURCE_UNAVAILABLE',
              'new source does not supersede the retained generation source'
            );
          }
          const oldStillCurrent = await isA1001SourceCurrent(ctx.tx, {
            familyId: ctx.familyId,
            caseId: input.caseId,
            assertionId: existingLink.source_id,
            eventId: existingLink.source_event_id,
            subjectPersonId: targetPersonId,
            reporterPersonId: ctx.actor.personId,
            actorAccountId: ctx.actor.accountId,
          });
          if (oldStillCurrent) {
            throw new FamilyMemoryError(
              'FAMILY_MEMORY_SOURCE_AMBIGUOUS',
              'superseded generation source is still current'
            );
          }
          version = existing.version + 1;
          expectedVersion = input.expectedVersion ?? existing.version;
        }
      } else if (existing && existing.state === 'PURGED') {
        version = existing.version;
      }

      const release = await ctx.sampleReleaseClock();
      const asOf = input.asOf ?? release.releaseAt;
      assertPolicyWindow(policy, asOf);
      ctx.registerNonProtectedExpiry(policyValidUntil);

      const admissionKey = buildFamilyMemoryAdmissionKey({
        identity: identityKey,
        sourceEventId: event.id,
        sourceAssertionId: locked.id,
      });

      const admitted = await admitDerivedMemory(ctx.tx, {
        memoryId,
        version,
        familyId: ctx.familyId,
        caseId: input.caseId,
        reporterPersonId: ctx.actor.personId,
        subjectPersonId: targetPersonId,
        content: {
          state: candidate.state,
          impacted: candidate.impacted,
        },
        admissionKey,
        expectedVersion,
        actorAccountId: ctx.actor.accountId,
        link: {
          sourceId: locked.id,
          sourceEventId: event.id,
          sourcePackageVersion: scenePackageVersion,
          sourceRevision: nodeRevision,
          sourceDigest: deriveSourceContentDigest(source.content),
          authorizationRef: `${FAMILY_MEMORY_A_PURPOSE}:v1`,
          authorizationValidFrom: policy.effectiveFrom
            ? new Date(policy.effectiveFrom)
            : release.releaseAt,
          authorizationValidUntil: policyValidUntil,
        },
        createdAt: release.releaseAt,
      });

      return {
        inserted: admitted.inserted,
        memoryId: admitted.memoryId,
        version: admitted.version,
        state: admitted.state,
        createdAt: admitted.createdAt.toISOString(),
      };
    },
  });
}

export async function readFamilyMemoryProjection(
  input: FamilyMemoryRequestBase
): Promise<ReadFamilyMemoryResult> {
  return withAuthorizedCaseRead({
    pool: input.pool,
    actor: input.actor,
    authorizationHeader: input.authorizationHeader,
    sessionSecret: input.sessionSecret,
    caseId: input.caseId,
    callback: async (ctx) => {
      const targetPersonId = await requireDigitalUseAssessmentTarget(
        ctx.tx,
        input.caseId,
        input.targetPersonId
      );
      await assertAssessmentCompliance(ctx.tx, ctx.actor.personId, targetPersonId);
      const policy = await evaluateTechnicalScope(ctx.tx, ctx.actor.personId, targetPersonId);
      assertPolicyGate(policy);
      const policyValidUntil = policy.effectiveUntil
        ? new Date(policy.effectiveUntil)
        : null;
      const scope: FamilyMemoryScope = {
        familyId: ctx.familyId,
        caseId: input.caseId,
        reporterPersonId: ctx.actor.personId,
        subjectPersonId: targetPersonId,
      };

      const identity = identityFor(
        ctx.familyId,
        input.caseId,
        ctx.actor.personId,
        targetPersonId
      );
      const memoryId = deriveFamilyMemoryId(buildFamilyMemoryIdentityKey(identity));
      const discovered = await readDerivedMemoryRow(ctx.tx, memoryId, scope);

      if (!discovered) {
        const release = await ctx.sampleReleaseClock();
        assertPolicyWindow(policy, input.asOf ?? release.releaseAt);
        ctx.registerNonProtectedExpiry(policyValidUntil);
        return { status: 'AUTHORIZED_EMPTY' };
      }
      if (
        discovered.state !== 'CURRENT' ||
        discovered.purpose !== FAMILY_MEMORY_A_PURPOSE ||
        discovered.audience !== FAMILY_MEMORY_A_AUDIENCE ||
        discovered.logical_type !== 'REPORTED_SLEEP_IMPACT'
      ) {
        const release = await ctx.sampleReleaseClock();
        assertPolicyWindow(policy, input.asOf ?? release.releaseAt);
        ctx.registerNonProtectedExpiry(policyValidUntil);
        return { status: 'STALE' };
      }

      const discoveredLinks = await readDerivedMemoryLinks(
        ctx.tx,
        memoryId,
        discovered.version,
        scope
      );
      if (discoveredLinks.length === 0) {
        const release = await ctx.sampleReleaseClock();
        assertPolicyWindow(policy, input.asOf ?? release.releaseAt);
        ctx.registerNonProtectedExpiry(policyValidUntil);
        return { status: 'STALE' };
      }

      // Frozen order: exact source locks (deterministic UUID order) before the
      // own version lock; content is not read in the lock query.
      const sortedLinks = [...discoveredLinks].sort((left, right) =>
        left.source_id.localeCompare(right.source_id)
      );
      for (const link of sortedLinks) {
        const lockedSource = await lockCurrentA1001SourceAssertion(ctx.tx, {
          familyId: ctx.familyId,
          caseId: input.caseId,
          assertionId: link.source_id,
          subjectPersonId: targetPersonId,
          reporterPersonId: ctx.actor.personId,
        });
        if (!lockedSource) return { status: 'STALE' };
      }

      const lockedMemory = await lockDerivedMemory(ctx.tx, {
        memoryId,
        version: discovered.version,
        scope,
      });
      if (!lockedMemory) return { status: 'STALE' };

      const confirmedLinks = await readDerivedMemoryLinks(
        ctx.tx,
        memoryId,
        lockedMemory.version,
        scope
      );
      if (
        confirmedLinks.length !== sortedLinks.length ||
        confirmedLinks.some((link, index) => {
          const original = sortedLinks[index]!;
          return (
            link.source_id !== original.source_id ||
            link.source_event_id !== original.source_event_id ||
            link.source_content_digest !== original.source_content_digest ||
            link.source_kind !== original.source_kind
          );
        })
      ) {
        return { status: 'STALE' };
      }

      // The single release clock is sampled only after all exact locks.
      const release = await ctx.sampleReleaseClock();
      const asOf = input.asOf ?? release.releaseAt;
      assertPolicyWindow(policy, asOf);
      ctx.registerNonProtectedExpiry(policyValidUntil);

      const asOfMs = asOf.getTime();
      if (
        asOfMs < lockedMemory.valid_from.getTime() ||
        (lockedMemory.valid_until !== null && asOfMs >= lockedMemory.valid_until.getTime())
      ) {
        return { status: 'STALE' };
      }

      let impacted: boolean | null = null;
      for (const link of confirmedLinks) {
        if (
          link.subject_person_id !== targetPersonId ||
          link.reporter_person_id !== ctx.actor.personId ||
          link.family_id !== ctx.familyId ||
          link.case_id !== input.caseId ||
          link.authorization_kind !== 'TECHNICAL_USE_POLICY' ||
          link.authorization_valid_from.getTime() > asOfMs ||
          (link.authorization_valid_until !== null &&
            asOfMs >= link.authorization_valid_until.getTime())
        ) {
          return { status: 'STALE' };
        }
        const current = await isA1001SourceCurrent(ctx.tx, {
          familyId: ctx.familyId,
          caseId: input.caseId,
          assertionId: link.source_id,
          eventId: link.source_event_id,
          subjectPersonId: targetPersonId,
          reporterPersonId: ctx.actor.personId,
          actorAccountId: ctx.actor.accountId,
        });
        if (!current) return { status: 'STALE' };
        const content = await readCurrentA1001SourceContent(ctx.tx, {
          familyId: ctx.familyId,
          caseId: input.caseId,
          assertionId: link.source_id,
          subjectPersonId: targetPersonId,
          reporterPersonId: ctx.actor.personId,
        });
        if (!content) return { status: 'STALE' };
        if (deriveSourceContentDigest(content.content) !== link.source_content_digest) {
          return { status: 'STALE' };
        }
        const candidate = buildA1001SleepMemoryCandidate(content.content);
        const stored = lockedMemory.content['impacted'] === true;
        if (candidate.impacted !== stored) return { status: 'STALE' };
        impacted = candidate.impacted;
      }
      if (impacted === null) return { status: 'STALE' };

      return {
        status: 'PRESENT',
        projection: buildFamilyMemoryProjection({
          memoryId: lockedMemory.memory_id,
          version: lockedMemory.version,
          content: { impacted },
          generatedBy: lockedMemory.generated_by,
          generationRevision: lockedMemory.generation_revision,
          createdAt: lockedMemory.created_at,
        }),
      };
    },
  });
}

export async function purgeFamilyMemoryForTechnicalDeletion(
  input: PurgeFamilyMemoryRequest
): Promise<PurgeFamilyMemoryResult> {
  return withAuthorizedCaseRead({
    pool: input.pool,
    actor: input.actor,
    authorizationHeader: input.authorizationHeader,
    sessionSecret: input.sessionSecret,
    caseId: input.caseId,
    callback: async (ctx) => {
      const targetPersonId = await requireDigitalUseAssessmentTarget(
        ctx.tx,
        input.caseId,
        input.targetPersonId
      );
      await assertAssessmentCompliance(ctx.tx, ctx.actor.personId, targetPersonId);
      const policy = await evaluateTechnicalScope(ctx.tx, ctx.actor.personId, targetPersonId);
      assertPolicyGate(policy);
      const policyValidUntil = policy.effectiveUntil
        ? new Date(policy.effectiveUntil)
        : null;

      // The policy cutoff is enforced again inside the command with its own
      // post-lock DB clock; sampling the session clock afterwards rolls back
      // the whole purge if the session/policy lapsed while waiting.
      const scope: FamilyMemoryScope = {
        familyId: ctx.familyId,
        caseId: input.caseId,
        reporterPersonId: ctx.actor.personId,
        subjectPersonId: targetPersonId,
      };
      const links = await readDerivedMemoryLinks(
        ctx.tx,
        input.memoryId,
        input.version,
        scope
      );
      if (links.length > 0) {
        // Frozen lock order: exact A1001 source rows before the own version
        // row. Holding this transaction back here makes a concurrent source
        // correction or purge serialize instead of committing underneath it.
        const ordered = [...links].sort((left, right) =>
          left.source_id < right.source_id ? -1 : left.source_id > right.source_id ? 1 : 0
        );
        for (const link of ordered) {
          const locked = await lockA1001SourceAssertionExact(ctx.tx, {
            familyId: ctx.familyId,
            caseId: input.caseId,
            assertionId: link.source_id,
            subjectPersonId: targetPersonId,
            reporterPersonId: ctx.actor.personId,
          });
          if (!locked) {
            throw new FamilyMemoryError(
              'FAMILY_MEMORY_PURGE_INVALID',
              'retained generation source is not the exact scoped A1001 row'
            );
          }
        }
        const rechecked = await readDerivedMemoryLinks(
          ctx.tx,
          input.memoryId,
          input.version,
          scope
        );
        if (
          rechecked.length !== ordered.length ||
          rechecked.some(
            (link, index) =>
              link.source_id !== ordered[index]!.source_id ||
              link.source_kind !== 'EVIDENCE_ASSERTION'
          )
        ) {
          throw new FamilyMemoryError(
            'FAMILY_MEMORY_PURGE_INVALID',
            'generation source link set changed while locking'
          );
        }
      }

      const purged = await purgeDerivedMemory(ctx.tx, {
        memoryId: input.memoryId,
        version: input.version,
        familyId: ctx.familyId,
        caseId: input.caseId,
        reporterPersonId: ctx.actor.personId,
        subjectPersonId: targetPersonId,
        policyValidUntil,
      });
      const release = await ctx.sampleReleaseClock();
      assertPolicyWindow(policy, input.asOf ?? release.releaseAt);
      if (
        purged.purgedAt !== null &&
        policyValidUntil !== null &&
        purged.purgedAt.getTime() >= policyValidUntil.getTime()
      ) {
        throw new FamilyMemoryError('FAMILY_MEMORY_POLICY_STALE');
      }
      ctx.registerNonProtectedExpiry(policyValidUntil);
      return { purged: purged.purged, deletedLinks: purged.deletedLinks };
    },
  });
}
