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
  FAMILY_MEMORY_A1001_SLEEP_PREFIX,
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
  findCurrentA1001SleepStatements,
  isA1001SourceCurrent,
  lockCurrentA1001SourceAssertion,
  purgeDerivedMemory,
  readDerivedMemoryLinks,
  readDerivedMemoryRow,
  type FamilyMemoryProjection,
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

      const statements = await findCurrentA1001SleepStatements(ctx.tx, input.caseId);
      if (statements.length === 0) {
        throw new FamilyMemoryError(
          'FAMILY_MEMORY_SOURCE_UNAVAILABLE',
          'No current A1001 sleep-impact statement'
        );
      }
      if (statements.length > 1) {
        throw new FamilyMemoryError(
          'FAMILY_MEMORY_SOURCE_AMBIGUOUS',
          'Multiple current A1001 sleep-impact statements'
        );
      }
      const current = statements[0]!;
      if (input.assertionId !== undefined && input.assertionId !== current.id) {
        throw new FamilyMemoryError('FAMILY_MEMORY_SOURCE_NOT_FOUND');
      }
      if (
        current.family_id !== ctx.familyId ||
        current.case_id !== input.caseId ||
        current.subject_person_id !== targetPersonId
      ) {
        throw new FamilyMemoryError('FAMILY_MEMORY_SOURCE_NOT_FOUND');
      }
      if (current.source_person_id !== ctx.actor.personId) {
        throw new FamilyMemoryError('FAMILY_MEMORY_SOURCE_NOT_FOUND');
      }

      const locked = await lockCurrentA1001SourceAssertion(ctx.tx, {
        familyId: ctx.familyId,
        caseId: input.caseId,
        assertionId: current.id,
        subjectPersonId: targetPersonId,
      });
      if (!locked) {
        throw new FamilyMemoryError('FAMILY_MEMORY_SOURCE_UNAVAILABLE');
      }

      let candidate;
      try {
        candidate = buildA1001SleepMemoryCandidate(locked.content);
      } catch (error) {
        if (error instanceof FamilyMemoryError && error.code === 'FAMILY_MEMORY_SOURCE_UNRESOLVED') {
          throw new FamilyMemoryError('FAMILY_MEMORY_SOURCE_UNAVAILABLE', error.message);
        }
        throw error;
      }
      if (locked.content !== current.content) {
        throw new FamilyMemoryError('FAMILY_MEMORY_STALE_CANDIDATE');
      }

      const identity = identityFor(
        ctx.familyId,
        input.caseId,
        ctx.actor.personId,
        targetPersonId
      );
      const identityKey = buildFamilyMemoryIdentityKey(identity);
      const memoryId = deriveFamilyMemoryId(identityKey);
      const existing = await readDerivedMemoryRow(ctx.tx, memoryId);
      let existingLinks: Awaited<ReturnType<typeof readDerivedMemoryLinks>> = [];
      if (existing && existing.state !== 'PURGED') {
        existingLinks = await readDerivedMemoryLinks(ctx.tx, memoryId, existing.version);
        if (existingLinks.length !== 1 || existingLinks[0]!.source_id !== locked.id) {
          throw new FamilyMemoryError(
            'FAMILY_MEMORY_SOURCE_UNAVAILABLE',
            'existing generation is bound to a different source'
          );
        }
      }

      const events = await findA1001CompletionEvents(ctx.tx, {
        familyId: ctx.familyId,
        caseId: input.caseId,
        assertionId: locked.id,
      });
      if (events.length !== 1) {
        throw new FamilyMemoryError('FAMILY_MEMORY_SOURCE_EVENT_MISMATCH');
      }
      const event = events[0]!;
      if (input.eventId !== undefined && input.eventId !== event.id) {
        throw new FamilyMemoryError('FAMILY_MEMORY_SOURCE_EVENT_MISMATCH');
      }
      const { scenePackageVersion, nodeRevision } = sourceEventMetadata(event.metadata);

      if (existing && existing.state !== 'PURGED') {
        if (existingLinks[0]!.source_event_id !== event.id) {
          throw new FamilyMemoryError(
            'FAMILY_MEMORY_SOURCE_UNAVAILABLE',
            'existing generation is bound to a different source'
          );
        }
        const stillCurrent = await isA1001SourceCurrent(ctx.tx, {
          familyId: ctx.familyId,
          caseId: input.caseId,
          assertionId: locked.id,
          eventId: event.id,
          subjectPersonId: targetPersonId,
          reporterPersonId: ctx.actor.personId,
        });
        if (!stillCurrent) {
          throw new FamilyMemoryError('FAMILY_MEMORY_SOURCE_UNAVAILABLE');
        }
      }

      const release = await ctx.sampleReleaseClock();
      const asOf = input.asOf ?? release.releaseAt;
      assertPolicyWindow(policy, asOf);
      ctx.registerNonProtectedExpiry(
        policy.effectiveUntil ? new Date(policy.effectiveUntil) : null
      );

      const admissionKey = buildFamilyMemoryAdmissionKey({
        identity: identityKey,
        sourceEventId: event.id,
        sourceAssertionId: locked.id,
      });

      const admitted = await admitDerivedMemory(ctx.tx, {
        memoryId,
        version: 1,
        familyId: ctx.familyId,
        caseId: input.caseId,
        reporterPersonId: ctx.actor.personId,
        subjectPersonId: targetPersonId,
        content: {
          state: candidate.state,
          impacted: candidate.impacted,
        },
        admissionKey,
        expectedVersion: input.expectedVersion ?? null,
        link: {
          sourceId: locked.id,
          sourceEventId: event.id,
          sourcePackageVersion: scenePackageVersion,
          sourceRevision: nodeRevision,
          sourceDigest: deriveSourceContentDigest(locked.content),
          authorizationRef: `${FAMILY_MEMORY_A_PURPOSE}:v1`,
          authorizationValidFrom: policy.effectiveFrom
            ? new Date(policy.effectiveFrom)
            : release.releaseAt,
          authorizationValidUntil: policy.effectiveUntil
            ? new Date(policy.effectiveUntil)
            : null,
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

      const identity = identityFor(
        ctx.familyId,
        input.caseId,
        ctx.actor.personId,
        targetPersonId
      );
      const memoryId = deriveFamilyMemoryId(buildFamilyMemoryIdentityKey(identity));
      const memory = await readDerivedMemoryRow(ctx.tx, memoryId);

      const release = await ctx.sampleReleaseClock();
      const asOf = input.asOf ?? release.releaseAt;
      assertPolicyWindow(policy, asOf);
      ctx.registerNonProtectedExpiry(
        policy.effectiveUntil ? new Date(policy.effectiveUntil) : null
      );

      if (!memory) return { status: 'AUTHORIZED_EMPTY' };
      if (
        memory.state !== 'CURRENT' ||
        memory.purpose !== FAMILY_MEMORY_A_PURPOSE ||
        memory.audience !== FAMILY_MEMORY_A_AUDIENCE ||
        memory.logical_type !== 'REPORTED_SLEEP_IMPACT'
      ) {
        return { status: 'STALE' };
      }
      const asOfMs = asOf.getTime();
      if (
        asOfMs < memory.valid_from.getTime() ||
        (memory.valid_until !== null && asOfMs >= memory.valid_until.getTime())
      ) {
        return { status: 'STALE' };
      }

      const links = await readDerivedMemoryLinks(ctx.tx, memory.memory_id, memory.version);
      if (links.length === 0) return { status: 'STALE' };
      for (const link of links) {
        const current = await isA1001SourceCurrent(ctx.tx, {
          familyId: ctx.familyId,
          caseId: input.caseId,
          assertionId: link.source_id,
          eventId: link.source_event_id,
          subjectPersonId: targetPersonId,
          reporterPersonId: ctx.actor.personId,
        });
        if (!current) return { status: 'STALE' };
        if (
          link.subject_person_id !== targetPersonId ||
          link.reporter_person_id !== ctx.actor.personId ||
          link.family_id !== ctx.familyId ||
          link.case_id !== input.caseId
        ) {
          return { status: 'STALE' };
        }
      }

      const candidate = buildA1001SleepMemoryCandidate(
        `${FAMILY_MEMORY_A1001_SLEEP_PREFIX}${JSON.stringify(memory.content)}`
      );
      return {
        status: 'PRESENT',
        projection: buildFamilyMemoryProjection({
          memoryId: memory.memory_id,
          version: memory.version,
          content: { impacted: candidate.impacted },
          generatedBy: memory.generated_by,
          generationRevision: memory.generation_revision,
          createdAt: memory.created_at,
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
      const release = await ctx.sampleReleaseClock();
      assertPolicyWindow(policy, input.asOf ?? release.releaseAt);

      const purged = await purgeDerivedMemory(ctx.tx, {
        memoryId: input.memoryId,
        version: input.version,
        familyId: ctx.familyId,
        caseId: input.caseId,
        reporterPersonId: ctx.actor.personId,
      });
      return { purged: purged.purged, deletedLinks: purged.deletedLinks };
    },
  });
}
