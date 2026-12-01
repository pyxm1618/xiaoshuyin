/**
 * Slice 17 — bounded family-facing Professional Knowledge consumption.
 *
 * There is deliberately no public route in this slice. The application seam
 * composes existing Authorization/RLS/Compliance/Safety owners and exact
 * Knowledge eligibility. Unauthorized protected-asset details collapse to one
 * non-enumerating denial; infrastructure dependency failures remain distinct.
 */
import type pg from 'pg';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  assertComplianceObligationsSupported,
  createServerFeatureDescriptor,
  evaluateCompliance,
  loadComplianceEvaluationSnapshot,
  type ComplianceObligation,
} from '@xiaoshuyin/compliance';
import {
  evaluateProfessionalKnowledgeEligibility,
  evaluateProfessionalKnowledgeLocalEligibility,
  getCaseById,
  getProfessionalKnowledgeVersion,
  hashProfessionalKnowledgeApprovalBinding,
  isFamilyMember,
  matchesCurrentProfessionalApprovalProof,
  validateProfessionalApproval,
  validateProfessionalKnowledgeVersionContract,
  verifyProfessionalKnowledgeConsumption,
  verifyProfessionalKnowledgePublicationBinding,
  type ProfessionalApprovalProvider,
  type ProfessionalApprovalValidation,
  type ProfessionalKnowledgeAgeBand,
  type ProfessionalKnowledgeRiskLevel,
  type ProfessionalKnowledgeVersionSnapshot,
  type ProfessionalQualificationProvider,
  type ScenePackageKnowledgeBindingResult,
} from '@xiaoshuyin/domain';
import {
  resolveDigitalUseProfessionalKnowledgeBinding,
} from '@xiaoshuyin/scenes/digital-use';
import { drizzle } from 'drizzle-orm/node-postgres';
import { withDrizzleRlsTransaction } from '../db/drizzle-tx.js';
import {
  isKnownAuthorizationDenial,
  requireFamilyAction,
} from '../authz.js';
import {
  readProfessionalApprovalProvider,
  readProfessionalQualificationProvider,
  resolveCurrentInterventionDefinition,
  type KnowledgeInterventionResolver,
} from './professional-knowledge.js';

const KNOWLEDGE_CONSUMPTION_FEATURE = createServerFeatureDescriptor({
  featureCode: 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION',
  featureContractRevision: 'v1',
  capabilityLabel: 'Professional Knowledge Consumption',
});

const KNOWLEDGE_CONSUMPTION_OBLIGATIONS = [
  'REQUIRE_GUARDIAN_CONSENT',
  'REQUIRE_MINOR_MODE',
] as const satisfies readonly ComplianceObligation[];

function protectedUnavailable(): never {
  throw Object.assign(new Error('PROTECTED_RESOURCE_NOT_FOUND'), {
    statusCode: 404,
    code: 'RESOURCE_NOT_FOUND',
  });
}

function blocked(code: string): never {
  throw Object.assign(new Error(code), {
    statusCode: 403,
    code,
  });
}

function dependencyUnavailable(dependency: string): never {
  throw Object.assign(new Error(dependency), {
    statusCode: 503,
    code: 'DEPENDENCY_UNAVAILABLE',
    dependency,
  });
}

export interface VerifiedKnowledgeEligibilityFacts {
  readonly stage: string | 'UNKNOWN' | null;
  readonly ageBand: ProfessionalKnowledgeAgeBand | 'UNKNOWN' | null;
  readonly locale: string | null;
  readonly applicabilityFacts: readonly string[] | null;
  readonly exclusionFacts: readonly string[] | null;
  readonly riskLevel: ProfessionalKnowledgeRiskLevel | 'UNKNOWN' | null;
}

export interface ProfessionalKnowledgeConsumptionDependencies {
  readonly resolveApproval: (
    tx: pg.PoolClient,
    version: ProfessionalKnowledgeVersionSnapshot
  ) => Promise<ProfessionalApprovalValidation>;
  readonly resolveEligibilityFacts: (
    tx: pg.PoolClient,
    input: {
      familyId: string;
      caseId: string;
      actorPersonId: string;
      targetPersonId: string;
      version: ProfessionalKnowledgeVersionSnapshot;
    }
  ) => Promise<VerifiedKnowledgeEligibilityFacts>;
  readonly resolveSceneBinding: (
    scenePackageVersion: string
  ) => ScenePackageKnowledgeBindingResult;
  readonly resolveIntervention?: KnowledgeInterventionResolver;
}

const productionConsumptionDependencies:
  ProfessionalKnowledgeConsumptionDependencies = {
    async resolveApproval() {
      return {
        status: 'UNAVAILABLE',
        dependency: 'APPROVED PROFESSIONAL REVIEWER — UNASSIGNED',
      };
    },
    async resolveEligibilityFacts() {
      return {
        stage: 'UNKNOWN',
        ageBand: 'UNKNOWN',
        locale: null,
        applicabilityFacts: null,
        exclusionFacts: null,
        riskLevel: 'UNKNOWN',
      };
    },
    resolveSceneBinding: resolveDigitalUseProfessionalKnowledgeBinding,
    resolveIntervention: resolveCurrentInterventionDefinition,
  };

async function assertKnowledgeCompliance(
  tx: pg.PoolClient,
  actorPersonId: string,
  targetPersonId: string
) {
  const snapshot = await loadComplianceEvaluationSnapshot(
    drizzle(tx),
    tx,
    {
      descriptor: KNOWLEDGE_CONSUMPTION_FEATURE,
      processingCategory: 'OTHER_FEATURE',
      actorPersonId,
      targetPersonId,
      supportedObligations: KNOWLEDGE_CONSUMPTION_OBLIGATIONS,
    }
  );
  const { evaluatedAt: _evaluatedAt, ...decision } = assertComplianceObligationsSupported(
    evaluateCompliance(snapshot), KNOWLEDGE_CONSUMPTION_OBLIGATIONS,
  );
  if (decision.gate !== 'ALLOW') blocked('COMPLIANCE_BLOCKED');
  return {
    decision, actor: snapshot.actor, target: snapshot.person, notice: snapshot.currentNoticeHash,
  };
}

function isExplicitFamilyMembershipDenial(error: unknown): boolean {
  // Finding #22 — only ONE trustworthy identity may become a business denial:
  // a structured PostgreSQL error carrying SQLSTATE 42501 AND the known
  // `FAMILY_MEMBERSHIP_REQUIRED` RLS marker. Everything else propagates:
  // message-only fakes, class 08 connection failures, 57P01 admin shutdown,
  // ECONNRESET / timeouts, unknown SQLSTATEs and unknown wrapped causes.
  //
  // A structural wrapper (no SQLSTATE of its own) is traversed so a genuinely
  // wrapped RLS denial is still recognized, but the *leaf* must prove the full
  // identity. A message alone is never sufficient.
  return classifyFamilyMembershipDenial(error) === 'DENIED';
}

export type FamilyMembershipDenialClassification = 'DENIED' | 'PROPAGATE';

const MAX_CAUSE_DEPTH = 8;
const SQLSTATE_INSUFFICIENT_PRIVILEGE = '42501';
const FAMILY_MEMBERSHIP_REQUIRED_MARKER = 'FAMILY_MEMBERSHIP_REQUIRED';

/**
 * Classify one thrown error without converting infrastructure failures into a
 * business denial. Exported for the regression tests only.
 */
export function classifyFamilyMembershipDenial(
  error: unknown
): FamilyMembershipDenialClassification {
  let current: unknown = error;
  const seen = new Set<unknown>();

  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (typeof current !== 'object' || current === null) return 'PROPAGATE';
    if (seen.has(current)) return 'PROPAGATE';
    seen.add(current);

    const candidate = current as { code?: unknown; message?: unknown; cause?: unknown };
    if (typeof candidate.code === 'string') {
      if (candidate.code !== SQLSTATE_INSUFFICIENT_PRIVILEGE) return 'PROPAGATE';
      if (
        typeof candidate.message === 'string' &&
        candidate.message.includes(FAMILY_MEMBERSHIP_REQUIRED_MARKER)
      ) {
        return 'DENIED';
      }
      return 'PROPAGATE';
    }

    // No SQLSTATE on this node. It can only be a structural wrapper: the denial
    // identity still has to be proven further down. A bare message-only error
    // (no cause) is never accepted.
    if (typeof candidate.cause !== 'object' || candidate.cause === null) {
      return 'PROPAGATE';
    }
    current = candidate.cause;
  }

  return 'PROPAGATE';
}

type ConsumptionScope = {
  pool: pg.Pool;
  actor: { accountId: string; personId: string };
  familyId: string;
  caseId: string;
  targetPersonId: string;
};

export async function assertProfessionalKnowledgeConsumptionInTransaction(
  tx: pg.PoolClient,
  input: Omit<ConsumptionScope, 'pool'>,
) {
  try {
    await requireFamilyAction(tx, {
      accountId: input.actor.accountId,
      personId: input.actor.personId,
      familyId: input.familyId,
      caseId: input.caseId,
      action: 'CASE_READ_PROFESSIONAL_KNOWLEDGE',
      purpose: 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION',
      resource: {
        type: 'CASE',
        familyId: input.familyId,
        caseId: input.caseId,
      },
    });
  } catch (error) {
    if (isKnownAuthorizationDenial(error)) protectedUnavailable();
    throw error;
  }

  const caseRow = await getCaseById(tx, input.caseId);
  if (!caseRow || caseRow.family_id !== input.familyId) protectedUnavailable();
  if (caseRow.status !== 'OPEN' && caseRow.status !== 'SAFETY_HOLD') protectedUnavailable();

  if (!await isFamilyMember(tx, input.familyId, input.targetPersonId)) {
    protectedUnavailable();
  }

  const compliance = await assertKnowledgeCompliance(tx, input.actor.personId, input.targetPersonId);

  if (caseRow.status === 'SAFETY_HOLD') blocked('SAFETY_HOLD_BLOCKED');
  return { caseVersion: caseRow.version, casePhase: caseRow.phase, compliance };
}

async function readConsumptionEligibility(
  tx: pg.PoolClient,
  input: Omit<ConsumptionScope, 'pool'>,
  version: ProfessionalKnowledgeVersionSnapshot,
  dependencies: Omit<ProfessionalKnowledgeConsumptionDependencies, 'resolveApproval'>,
  scenePackageVersion = version.scope.scenePackageVersion,
) {
  const facts = await dependencies.resolveEligibilityFacts(tx, {
    familyId: input.familyId,
    caseId: input.caseId,
    actorPersonId: input.actor.personId,
    targetPersonId: input.targetPersonId,
    version,
  });
  const sceneBinding = dependencies.resolveSceneBinding(
    scenePackageVersion
  );
  const intervention = version.scope.interventionDefinitionRef
    ? await (
        dependencies.resolveIntervention ?? resolveCurrentInterventionDefinition
      )(tx, version.scope.interventionDefinitionRef)
    : { status: 'NOT_REQUIRED' as const };
  return { ...facts, sceneBinding, intervention };
}

function assertKnowledgeEligibility(
  version: ProfessionalKnowledgeVersionSnapshot,
  approval: ProfessionalApprovalValidation,
  observed: Awaited<ReturnType<typeof readConsumptionEligibility>>,
  now?: Date,
): void {
  const eligibility = evaluateProfessionalKnowledgeEligibility({
    version,
    approval,
    ...observed,
    ...(now === undefined ? {} : { now }),
  });
  if (eligibility.status === 'UNAVAILABLE') {
    dependencyUnavailable(eligibility.dependency);
  }
  if (eligibility.status !== 'ELIGIBLE') protectedUnavailable();
}

type VerifiedConsumptionDependencies = Omit<
  ProfessionalKnowledgeConsumptionDependencies, 'resolveApproval'
> & {
  approvalProvider: ProfessionalApprovalProvider;
  qualificationProvider: ProfessionalQualificationProvider;
};

type ConsumptionCandidate = {
  version: ProfessionalKnowledgeVersionSnapshot;
  eligibility: Awaited<ReturnType<typeof readConsumptionEligibility>>;
};

type LoadConsumptionCandidates = (tx: pg.PoolClient) => Promise<{
  targetPersonId: string;
  sceneCode: string;
  scenePackageVersion: string;
  versionIds: readonly string[];
}>;

async function readConsumptionCandidates(
  tx: pg.PoolClient,
  scope: Omit<ConsumptionScope, 'pool'>,
  loadCandidates: LoadConsumptionCandidates,
  dependencies: VerifiedConsumptionDependencies,
) {
  const gates = await assertProfessionalKnowledgeConsumptionInTransaction(tx, scope);
  const { targetPersonId, sceneCode, scenePackageVersion, versionIds } = await loadCandidates(tx);
  if (targetPersonId !== scope.targetPersonId || !sceneCode.trim() || !scenePackageVersion.trim() ||
      new Set(versionIds).size !== versionIds.length) {
    protectedUnavailable();
  }

  const candidates: ConsumptionCandidate[] = [];
  for (const versionId of [...versionIds].sort()) {
    const version = await getProfessionalKnowledgeVersion(tx, versionId);
    if (!version || validateProfessionalKnowledgeVersionContract(version).length > 0) {
      protectedUnavailable();
    }
    const eligibility = await readConsumptionEligibility(tx, scope, version, dependencies, scenePackageVersion);
    const { sceneBinding } = eligibility;
    if (sceneBinding.status === 'RESOLVED' &&
        (sceneBinding.sceneCode !== sceneCode || sceneBinding.scenePackageVersion !== scenePackageVersion)) {
      protectedUnavailable();
    }
    candidates.push({ version, eligibility: structuredClone(eligibility) });
  }
  return { targetPersonId, sceneCode, scenePackageVersion, gates, candidates };
}

function selectLocallyEligibleCandidates(candidates: readonly ConsumptionCandidate[], now: Date) {
  return candidates.filter(({ version, eligibility }) => {
    const result = evaluateProfessionalKnowledgeLocalEligibility({ version, ...eligibility, now });
    if (result.status === 'UNAVAILABLE') dependencyUnavailable(result.dependency);
    if (result.status === 'INELIGIBLE' && result.reason === 'METADATA_UNKNOWN') {
      dependencyUnavailable('PROFESSIONAL_KNOWLEDGE_ELIGIBILITY_FACTS');
    }
    return result.status === 'ELIGIBLE';
  });
}

async function readConsumptionAuthority(
  version: ProfessionalKnowledgeVersionSnapshot,
  dependencies: VerifiedConsumptionDependencies,
) {
  const approval = structuredClone(await readProfessionalApprovalProvider(dependencies.approvalProvider, version, 'RESOLVE'));
  if (approval.status === 'UNAVAILABLE') dependencyUnavailable(`APPROVAL:${approval.reason}`);
  if (approval.status === 'INVALID') return { status: 'APPROVAL_INVALID' as const, approval };
  if (approval.status !== 'RESOLVED') dependencyUnavailable('APPROVAL');
  const { proof } = approval;
  if (proof.knowledgeId !== version.knowledgeId ||
      proof.semanticVersion !== version.semanticVersion ||
      proof.contentHash !== version.contentHash ||
      proof.sourceSetHash !== version.sourceSetHash ||
      proof.semanticBindingHash !== hashProfessionalKnowledgeApprovalBinding(version) ||
      proof.approvalStatus !== 'APPROVED' || proof.publicationStatus !== 'EFFECTIVE') {
    protectedUnavailable();
  }
  const qualification = await readProfessionalQualificationProvider(
    dependencies.qualificationProvider, structuredClone(proof),
  );
  if (qualification.status === 'UNAVAILABLE') dependencyUnavailable('PROFESSIONAL_QUALIFICATION');
  if (qualification.status === 'INVALID') return { status: 'QUALIFICATION_INVALID' as const, approval, qualification };
  if (qualification.status !== 'RESOLVED') dependencyUnavailable('PROFESSIONAL_QUALIFICATION');
  return { status: 'RESOLVED' as const, approval, qualification: structuredClone(qualification) };
}

async function readConsumptionDecisionTime(tx: pg.PoolClient): Promise<Date> {
  const { rows: [clock] } = await tx.query<{ now: Date }>('SELECT clock_timestamp() AS now');
  if (!clock || !Number.isFinite(clock.now.getTime())) {
    throw new Error('Professional Knowledge consumption authority clock unavailable');
  }
  return clock.now;
}

/**
 * Server-only owner seam for one admission or release decision. Discovery
 * supplies the owner-bound target, Scene package and complete visible cohort
 * from the checked local transaction. Both callbacks are local DB-only.
 * An explicit Provider INVALID excludes only its candidate from admission.
 * The callback receives no rejected identities or reasons. The opaque
 * fingerprint binds the complete cohort and decisions for later comparison.
 * Call again for each decision to get fresh external and local authority.
 */
export async function withVerifiedProfessionalKnowledgeConsumption<T>(
  input: ConsumptionScope & {
    loadCandidates: LoadConsumptionCandidates;
    dependencies: VerifiedConsumptionDependencies;
  },
  decide: (
    tx: pg.PoolClient,
    admission: {
      versions: readonly ProfessionalKnowledgeVersionSnapshot[];
      validUntil: Date | null;
      authorityFingerprint: string;
    },
  ) => Promise<T>,
): Promise<T> {
  const { pool, familyId, caseId, targetPersonId, loadCandidates, dependencies } = input;
  const actor = { ...input.actor };
  const scope = { actor, familyId, caseId, targetPersonId };
  const context = {
    ...actor, familyId,
    purpose: 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION',
    isolationLevel: 'REPEATABLE READ' as const,
  };
  const read = (tx: pg.PoolClient) => readConsumptionCandidates(tx, scope, loadCandidates, dependencies);

  try {
    const { preflight, locallyEligible } = await withDrizzleRlsTransaction(pool, context, async (_drizzle, tx) => {
      const preflight = await read(tx);
      const now = await readConsumptionDecisionTime(tx);
      return { preflight, locallyEligible: selectLocallyEligibleCandidates(preflight.candidates, now) };
    });
    const authorities = new Map<string, Awaited<ReturnType<typeof readConsumptionAuthority>>>();
    for (const { version } of locallyEligible) {
      authorities.set(version.id, await readConsumptionAuthority(version, dependencies));
    }

    return await withDrizzleRlsTransaction(pool, context, async (_drizzle, tx) => {
      const current = await read(tx);
      if (!isDeepStrictEqual(current, preflight)) protectedUnavailable();

      const requiredIds = new Set(locallyEligible.map(({ version }) => version.id));
      const required = current.candidates.filter(({ version }) => requiredIds.has(version.id));
      const decisions = [];
      const excludedBindings = [];
      for (const candidate of required) {
        const { version } = candidate;
        const authority = authorities.get(version.id);
        if (!authority) throw new Error('Professional Knowledge candidate authority missing');
        if (authority.status === 'APPROVAL_INVALID') continue;
        if (authority.status === 'QUALIFICATION_INVALID') {
          const { proof } = authority.approval;
          const binding = await verifyProfessionalKnowledgePublicationBinding(tx, { caseId, version, proof });
          if (!binding.valid) protectedUnavailable();
          excludedBindings.push({ version, proof, validUntil: binding.validUntil });
          continue;
        }
        const decision = await verifyProfessionalKnowledgeConsumption(tx, {
          caseId, version, proof: authority.approval.proof, qualification: authority.qualification,
        });
        if (!decision.valid) protectedUnavailable();
        decisions.push({ candidate, authority, validUntil: decision.validUntil });
      }

      const evidence = {
        scope,
        cohort: current,
        authorities: [...authorities],
        databaseBounds: decisions.map(({ candidate, validUntil }) => [candidate.version.id, validUntil]),
        excludedBindingBounds: excludedBindings.map(({ version, validUntil }) => [version.id, validUntil]),
      };
      const authorityFingerprint = createHash('sha256').update(JSON.stringify(evidence, (_key, value: unknown) => {
        if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
        return Object.fromEntries(Object.entries(value).sort(([left], [right]) =>
          left < right ? -1 : left > right ? 1 : 0
        ));
      })).digest('hex');
      const decisionTime = await readConsumptionDecisionTime(tx);
      const currentLocal = selectLocallyEligibleCandidates(current.candidates, decisionTime);
      if (!isDeepStrictEqual(currentLocal, required)) protectedUnavailable();
      let excludedBindingEnd = Infinity;
      for (const { version, proof, validUntil } of excludedBindings) {
        if (!matchesCurrentProfessionalApprovalProof(version, proof, decisionTime)) protectedUnavailable();
        excludedBindingEnd = Math.min(
          excludedBindingEnd,
          validUntil?.getTime() ?? Infinity,
          proof.effectiveTo === null ? Infinity : Date.parse(proof.effectiveTo),
        );
      }
      const complianceEnd = current.gates.compliance.decision.effectiveUntil;
      let earliest = complianceEnd === null ? Infinity : Date.parse(complianceEnd);
      for (const { candidate: { version, eligibility }, authority, validUntil } of decisions) {
        const { approval, qualification } = authority;
        const { proof } = approval;
        const validation = validateProfessionalApproval({
          version,
          provider: approval,
          qualification,
          staffAuthority: {
            status: 'RESOLVED', assignmentRef: proof.staffAssignmentRef,
            accountId: proof.reviewerAccountId, personId: proof.reviewerPersonId,
            capability: 'PROFESSIONAL_REVIEW', scope: 'GLOBAL',
          },
          now: decisionTime,
        });
        assertKnowledgeEligibility(version, validation, eligibility, decisionTime);
        earliest = Math.min(
          earliest,
          validUntil?.getTime() ?? Infinity,
          proof.effectiveTo === null ? Infinity : Date.parse(proof.effectiveTo),
          qualification.validTo === null ? Infinity : Date.parse(qualification.validTo),
        );
      }
      const decisionEnd = Math.min(earliest, excludedBindingEnd);
      if (Number.isNaN(decisionEnd) || decisionEnd <= decisionTime.getTime()) protectedUnavailable();
      const result = await decide(tx, {
        versions: decisions.map(({ candidate }) => candidate.version),
        authorityFingerprint,
        validUntil: earliest === Infinity ? null : new Date(earliest),
      });
      const releaseTime = await readConsumptionDecisionTime(tx);
      if (decisionEnd <= releaseTime.getTime()) protectedUnavailable();
      return result;
    });
  } catch (error) {
    if (isExplicitFamilyMembershipDenial(error)) protectedUnavailable();
    throw error;
  }
}

export async function consumeProfessionalKnowledge(input: {
  pool: pg.Pool;
  actor: { accountId: string; personId: string };
  familyId: string;
  caseId: string;
  targetPersonId: string;
  versionId: string;
  dependencies?: ProfessionalKnowledgeConsumptionDependencies;
}): Promise<{
  versionId: string;
  semanticVersion: string;
  content: Readonly<Record<string, unknown>>;
}> {
  const dependencies = input.dependencies ?? productionConsumptionDependencies;
  try {
    return await withDrizzleRlsTransaction(
      input.pool,
      {
        familyId: input.familyId,
        accountId: input.actor.accountId,
        personId: input.actor.personId,
        purpose: 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION',
        isolationLevel: 'REPEATABLE READ',
      },
      async (_drizzleTx, tx) => {
      await assertProfessionalKnowledgeConsumptionInTransaction(tx, input);
      // RLS itself hides candidate/unpublished/non-current/invalid versions.
      const version = await getProfessionalKnowledgeVersion(tx, input.versionId);
      if (!version) protectedUnavailable();

      const approval = await dependencies.resolveApproval(tx, version);
      if (approval.status === 'UNAVAILABLE') {
        dependencyUnavailable(approval.dependency);
      }
      if (approval.status !== 'VALID') protectedUnavailable();

      const observed = await readConsumptionEligibility(tx, input, version, dependencies);
      assertKnowledgeEligibility(version, approval, observed);
      return {
        versionId: version.id,
        semanticVersion: version.semanticVersion,
        content: version.content,
      };
    }
    );
  } catch (error) {
    if (isExplicitFamilyMembershipDenial(error)) protectedUnavailable();
    throw error;
  }
}
