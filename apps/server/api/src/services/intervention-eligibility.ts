import type pg from 'pg';
import {
  canonicalDependencyKey,
  canonicalEvidenceKey,
  contentOf,
  decideOrdinaryProgression,
  deriveAuthoritativeEvidenceSet,
  effectiveParticipationState,
  evaluateInterventionEligibility,
  getCaseForUpdate,
  insertInterventionEligibilityAuditBefore,
  isCurrentInterventionCase,
  lockParticipationById,
  getSceneNodeState,
  lockCurrentProblemFormulation,
  type InterventionDefinitionExactRef,
  type InterventionEligibilityInput,
  type InterventionEligibilityResult,
  type InterventionDefinitionRecord,
  type InterventionGateState,
} from '@xiaoshuyin/domain';
import {
  getExactInterventionDefinition,
  lockInterventionDefinitionChain,
} from '../../../../../packages/domain/src/intervention-definition-repository.js';
import { pinInterventionProtectedActorBinding } from '../../../../../packages/domain/src/intervention-protected-binding.js';
import {
  DIGITAL_USE_SUPPLEMENTAL_ASSESSMENT,
  getCurrentPurposeScopedConsentDecision,
} from '@xiaoshuyin/compliance';
import {
  productionDigitalUseInterventionInclusionProvider,
  type DigitalUseInterventionInclusionProvider,
} from '@xiaoshuyin/scenes/digital-use';
import { requireFamilyAction, type FamilyActionRequest } from '../authz.js';
import {
  ProtectedInterventionUseDenied,
  resolveInterventionProfessionalAuthority,
  requireScopedInterventionAuthority,
  runProtectedInterventionUse,
  unavailableProductionInterventionProfessionalAuthorityProvider,
  unavailableProductionInterventionProtectedUseLedger,
  type CaregiverProtectedUseScope,
  type InterventionProfessionalAuthorityProvider,
  type InterventionProfessionalAuthorityResult,
  type ProtectedInterventionBoundaryCheck,
  type ProtectedInterventionUseLedger,
  type ProtectedInterventionUseRequest,
} from './intervention-professional-authority.js';
import { isUsableProblemFormulationExecutionBasis } from './problem-formulations.js';

const UUID_REF =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface InterventionEligibilityOwnerAdapters {
  readonly resolveAgeDevelopment: (
    tx: pg.PoolClient,
    input: {
      familyId: string;
      caseId: string;
      actor: { accountId: string; personId: string };
    }
  ) => Promise<{ ageYears: number | null; developmentStages: readonly string[]; locale?: string }>;
  /**
   * The fact Owner checks these exact references, purpose and the earliest
   * deadline inside the actual read. No generic fact resolver grants access.
   */
  readonly resolveProtectedFacts?: (
    tx: pg.PoolClient,
    input: {
      familyId: string;
      caseId: string;
      caseVersion: number;
      actor: { accountId: string; personId: string };
      purpose: 'FAMILY_MANAGEMENT';
      definition: InterventionDefinitionExactRef;
      scenePackageVersion: string;
      requiredFactRefs: readonly string[];
      validUntil: string | null;
    }
  ) => Promise<InterventionEligibilityInput['facts']>;
  /**
   * The independent authorities attest the window for facts and any positive decision.
   * A returned null means proof is unavailable. Only a proof with validUntil: null
   * attests that these owners impose no additional deadline.
   */
  readonly resolveFactReadWindow?: (
    tx: pg.PoolClient,
    input: {
      familyId: string;
      caseId: string;
      actor: { accountId: string; personId: string };
      requiredPurposes: readonly string[];
    },
  ) => Promise<{ validUntil: string | null } | null>;
  readonly resolveParticipation: (
    tx: pg.PoolClient,
    input: {
      familyId: string;
      caseId: string;
      actor: { accountId: string; personId: string };
      requiredRefs: readonly string[];
    }
  ) => Promise<Readonly<Record<string, InterventionGateState>>>;
  readonly resolveConsent: (
    tx: pg.PoolClient,
    input: {
      familyId: string;
      caseId: string;
      actor: { accountId: string; personId: string };
      requiredPurposes: readonly string[];
    }
  ) => Promise<Readonly<Record<string, InterventionGateState>>>;
  readonly evaluateCompliance: (
    tx: pg.PoolClient,
    input: {
      familyId: string;
      caseId: string;
      actor: { accountId: string; personId: string };
    }
  ) => Promise<InterventionGateState>;
}

/**
 * Production owner composition is intentionally bounded to authority that
 * already exists today:
 * - exact case_participants refs use the existing Participation owner;
 * - the currently-approved case-scoped supplemental Consent purpose uses the
 *   existing Consent owner;
 * - no Slice 16 Compliance feature identity/legal authority exists, so
 *   Compliance remains UNKNOWN instead of inventing a policy;
 * - no target-person age/development identity is assigned by the frozen
 *   contract, so age/facts remain UNKNOWN unless a future authorized caller
 *   supplies an existing-owner adapter.
 */
export const productionInterventionOwnerAdapters:
  InterventionEligibilityOwnerAdapters = Object.freeze({
    async resolveAgeDevelopment() {
      return { ageYears: null, developmentStages: [] };
    },
    async resolveParticipation(
      tx: pg.PoolClient,
      input: {
        familyId: string;
        caseId: string;
        actor: { accountId: string; personId: string };
        requiredRefs: readonly string[];
      }
    ): Promise<Readonly<Record<string, InterventionGateState>>> {
      const result: Record<string, InterventionGateState> = {};
      // Deterministic owner-row lock order prevents two concurrent eligibility
      // reads with the same required Participation set in different semantic
      // array orders from creating an A<->B row-lock cycle.
      const orderedRefs = [...new Set(input.requiredRefs)].sort();
      for (const ref of orderedRefs) {
        if (!UUID_REF.test(ref)) {
          result[ref] = 'UNKNOWN';
          continue;
        }
        const row = await lockParticipationById(tx, ref);
        if (
          row === null ||
          row.family_id !== input.familyId ||
          row.case_id !== input.caseId
        ) {
          result[ref] = 'BLOCK';
          continue;
        }
        const state = effectiveParticipationState(
          row.state,
          row.invite_expires_at
        );
        result[ref] =
          state === 'ACTIVE'
            ? 'PASS'
            : state === 'PENDING'
              ? 'UNKNOWN'
              : 'BLOCK';
      }
      return result;
    },
    async resolveConsent(
      tx: pg.PoolClient,
      input: {
        familyId: string;
        caseId: string;
        actor: { accountId: string; personId: string };
        requiredPurposes: readonly string[];
      }
    ): Promise<Readonly<Record<string, InterventionGateState>>> {
      const result: Record<string, InterventionGateState> = {};
      for (const purpose of input.requiredPurposes) {
        if (purpose !== DIGITAL_USE_SUPPLEMENTAL_ASSESSMENT) {
          // No generic Consent owner is invented for unsupported purposes.
          result[purpose] = 'UNKNOWN';
          continue;
        }
        const current = await getCurrentPurposeScopedConsentDecision(tx, {
          familyId: input.familyId,
          caseId: input.caseId,
          actor: input.actor,
          purpose: DIGITAL_USE_SUPPLEMENTAL_ASSESSMENT,
        });
        result[purpose] =
          current === null
            ? 'BLOCK'
            : current.decision === 'GRANTED'
              ? 'PASS'
              : 'BLOCK';
      }
      return result;
    },
    async evaluateCompliance(): Promise<InterventionGateState> {
      // A Compliance Feature Descriptor / Legal Authority for Intervention
      // eligibility has not been assigned. Truthful fail-closed dependency.
      return 'UNKNOWN';
    },
  });

async function revalidateExactInterventionApproval(
  professionalProvider: InterventionProfessionalAuthorityProvider,
  definition: InterventionDefinitionRecord,
  professional: Extract<InterventionProfessionalAuthorityResult, { status: 'VALID' }>,
  now: () => number
): Promise<InterventionProfessionalAuthorityResult> {
  const revalidated = await resolveInterventionProfessionalAuthority(
    professionalProvider,
    {
      definitionId: definition.id,
      definitionVersion: definition.version,
      contentHash: definition.contentHash,
      sceneId: definition.sceneId,
      sourceRefs: definition.semantic.professional_source_refs,
      approvalScope: definition.sceneId,
    },
    'REVALIDATE',
    now,
    {
      approvalProofRef: professional.approvalProofRef,
      artifactIdentity: professional.artifactIdentity,
    }
  );
  if (revalidated.status !== 'VALID') return revalidated;
  return (
    revalidated.approvalProofRef === professional.approvalProofRef &&
    revalidated.artifactIdentity === professional.artifactIdentity &&
    revalidated.reviewerIdentityRef === professional.reviewerIdentityRef &&
    revalidated.qualificationRef === professional.qualificationRef &&
    revalidated.proof.staffAuthority.assignmentRef ===
      professional.proof.staffAuthority.assignmentRef &&
    revalidated.proof.staffAuthority.scopeRef ===
      professional.proof.staffAuthority.scopeRef &&
    revalidated.proof.professionalQualification.scopeRef ===
      professional.proof.professionalQualification.scopeRef &&
    revalidated.proof.reviewedAt === professional.proof.reviewedAt &&
    revalidated.proof.effectiveFrom === professional.proof.effectiveFrom &&
    revalidated.proof.effectiveTo === professional.proof.effectiveTo &&
    revalidated.proof.publishedAt === professional.proof.publishedAt
      ? revalidated
      : ({ status: 'INVALID', reason: 'APPROVAL_PROOF_CHANGED' } as const)
  );
}

async function readCurrentInterventionEligibilityInTransaction(
  tx: pg.PoolClient,
  input: {
    actor: { accountId: string; personId: string };
    familyId: string;
    caseId: string;
    definition: { id: string; version: number; contentHash: string };
    consideredDefinitions?: readonly InterventionDefinitionExactRef[];
  },
  adapters: InterventionEligibilityOwnerAdapters,
  professionalProvider: InterventionProfessionalAuthorityProvider =
    unavailableProductionInterventionProfessionalAuthorityProvider,
  packageInclusionProvider: DigitalUseInterventionInclusionProvider =
    productionDigitalUseInterventionInclusionProvider,
  boundaryCheck?: ProtectedInterventionBoundaryCheck
): Promise<{ result: InterventionEligibilityResult; decisionTimestamp: number }> {
  // Authorization is first and uses the frozen CASE_READ + FAMILY_MANAGEMENT
  // composition. No protected professional/package/family details are read
  // before this succeeds.
  const authorization = {
    accountId: input.actor.accountId,
    personId: input.actor.personId,
    familyId: input.familyId,
    caseId: input.caseId,
    action: 'CASE_READ',
    purpose: 'FAMILY_MANAGEMENT',
    resource: { type: 'CASE', familyId: input.familyId, caseId: input.caseId },
  } satisfies FamilyActionRequest;
  await requireFamilyAction(tx, authorization);
  await requireScopedInterventionAuthority(tx, professionalProvider, input);

  // Decision-boundary authority pin: use the existing Case owner row lock.
  // Under READ COMMITTED this sees the latest committed authority and prevents
  // status/phase/primary/version writes from crossing this eligibility decision.
  const caseRow = await getCaseForUpdate(tx, input.caseId);
  if (caseRow === null || caseRow.family_id !== input.familyId) {
    throw Object.assign(new Error('CASE_NOT_FOUND'), {
      code: 'CASE_NOT_FOUND',
      statusCode: 404,
    });
  }

  const definition = await getExactInterventionDefinition(tx, input.definition);

  // The existing Formulation owner is also the serialization point used by
  // Evidence correction propagation (review_state -> NEEDS_REVIEW). Holding
  // this lock therefore prevents a relevant Evidence supersession commit from
  // crossing a positive decision.
  const formulation = await lockCurrentProblemFormulation(tx, input.caseId);
  const authoritativeFormulation =
    formulation !== null &&
    await isUsableProblemFormulationExecutionBasis(tx, formulation)
      ? formulation
      : null;

  // Read only Evidence required by this exact definition. The existing
  // Formulation/Evidence owner still derives authority/provenance; Slice 16
  // merely filters the returned owner snapshot to exact required refs.
  const requiredEvidence = new Set(
    definition?.semantic.supporting_evidence_requirements ?? []
  );
  const formulationContent = authoritativeFormulation === null
    ? null
    : contentOf(authoritativeFormulation);
  const evidenceSet =
    formulationContent === null || requiredEvidence.size === 0
      ? { refs: [], members: [] }
      : await deriveAuthoritativeEvidenceSet(tx, input.caseId, formulationContent);
  const explicitConflictRefs = new Set(
    formulationContent?.conflicts.flatMap(({ evidenceRefs }) =>
      (evidenceRefs ?? []).map(canonicalEvidenceKey)
    )
  );
  const evidence: Record<
    string,
    {
      state:
        | 'VALUE'
        | 'UNKNOWN'
        | 'DECLINED'
        | 'NOT_COLLECTED'
        | 'CONFLICTING'
        | 'NOT_APPLICABLE';
      revisionRef: string;
    }
  > = {};
  for (const member of evidenceSet.members) {
    const ref = canonicalEvidenceKey(member.ref);
    if (!requiredEvidence.has(ref)) continue;
    evidence[ref] = {
      state:
        member.conflictGroupId !== null || explicitConflictRefs.has(ref)
          ? 'CONFLICTING'
          : member.unknownState === null
            ? member.usable
              ? 'VALUE'
              : 'UNKNOWN'
            : member.unknownState,
      revisionRef: ref,
    };
  }

  // Pin the canonical A1001 package binding with the existing Scene runtime
  // row lock. No second package registry or package authority is introduced.
  const scenePackageEntry = await getSceneNodeState(tx, input.caseId, 'A1001', true);
  const scenePackageVersion = scenePackageEntry?.scene_package_version ?? null;
  const professional =
    definition === null
      ? ({ status: 'INVALID', reason: 'WRONG_DEFINITION' } as const)
      : await resolveInterventionProfessionalAuthority(
          professionalProvider,
          {
            definitionId: definition.id,
            definitionVersion: definition.version,
            contentHash: definition.contentHash,
            sceneId: definition.sceneId,
            sourceRefs: definition.semantic.professional_source_refs,
            approvalScope: definition.sceneId,
          },
          'RESOLVE'
        );

  const requiredParticipation =
    definition?.semantic.participation_and_consent_requirements
      .required_participation_refs ?? [];
  const requiredConsent =
    definition?.semantic.participation_and_consent_requirements
      .required_consent_purposes ?? [];

  const caseSnapshot = {
    id: caseRow.id,
    familyId: caseRow.family_id,
    status: caseRow.status,
    phase: caseRow.phase,
    version: caseRow.version,
    isPrimary: caseRow.is_primary,
  };
  const ownerContext = {
    actor: input.actor,
    familyId: caseSnapshot.familyId,
    caseId: caseSnapshot.id,
  };
  const consentContext = { ...ownerContext, requiredPurposes: requiredConsent };
  const [ageDevelopment, participation, initialConsent, initialCompliance] =
    await Promise.all([
      adapters.resolveAgeDevelopment(tx, ownerContext),
      adapters.resolveParticipation(tx, { ...ownerContext, requiredRefs: requiredParticipation }),
      adapters.resolveConsent(tx, consentContext),
      adapters.evaluateCompliance(tx, ownerContext),
    ]);
  let consent = initialConsent;
  let compliance = initialCompliance;
  const controlsAllowFactRead = () =>
    compliance === 'PASS' &&
    requiredConsent.every((purpose) => consent[purpose] === 'PASS');
  const refreshFactReadControls = async () => {
    // The existing production Consent owner pins the scoped decision through
    // commit. Check again for authorities that can expire during consumption.
    if (requiredConsent.length > 0) consent = await adapters.resolveConsent(tx, consentContext);
    compliance = await adapters.evaluateCompliance(tx, ownerContext);
    return controlsAllowFactRead();
  };

  // Safety consumes the existing single ordinary-progression rule. It remains
  // independent from Professional Approval and Compliance.
  const safety = decideOrdinaryProgression(caseRow.status).allowed
    ? ('PASS' as const)
    : ('BLOCK' as const);

  // Serialize the final exact-definition decision with the same lifecycle
  // chain lock used by professional mutations. Advisory locking does not
  // require UPDATE-RLS authority, so an authorized Family consumer remains a
  // read-only consumer while retire/supersede cannot cross this decision.
  if (definition !== null) {
    await lockInterventionDefinitionChain(
      tx,
      definition.sceneId,
      definition.interventionCode
    );
  }
  const finalDefinition =
    definition === null
      ? null
      : await getExactInterventionDefinition(tx, input.definition);

  let packageInclusion: InterventionGateState = 'UNKNOWN';
  if (finalDefinition !== null && scenePackageVersion !== null) {
    try {
      const inclusion = await packageInclusionProvider.resolve({
        scenePackageVersion,
        definitionId: finalDefinition.id,
        definitionVersion: finalDefinition.version,
        contentHash: finalDefinition.contentHash,
      });
      if (inclusion.status === 'NOT_INCLUDED') {
        packageInclusion = 'BLOCK';
      } else if (
        inclusion.status === 'INCLUDED' &&
        inclusion.inclusion.scenePackageVersion === scenePackageVersion &&
        inclusion.inclusion.definitionId === finalDefinition.id &&
        inclusion.inclusion.definitionVersion === finalDefinition.version &&
        inclusion.inclusion.contentHash === finalDefinition.contentHash
      ) {
        packageInclusion = 'PASS';
      }
    } catch {
      // Technical package-owner failure is not equivalent to "not included".
      packageInclusion = 'UNKNOWN';
    }
  }

  let facts: InterventionEligibilityInput['facts'] = {};
  let finalProfessional = professional;
  let decisionTimestamp = Date.now();
  let controlWindowProven = false;
  if (controlsAllowFactRead() && boundaryCheck && adapters.resolveFactReadWindow) {
    const window = await adapters.resolveFactReadWindow(tx, consentContext);
    if (window === null) {
      return boundaryCheck.reject(new ProtectedInterventionUseDenied('PROTECTED_USE_SOURCE_UNAVAILABLE'));
    }
    if (window.validUntil !== null && !Number.isFinite(Date.parse(window.validUntil))) {
      return boundaryCheck.reject(new ProtectedInterventionUseDenied('PROTECTED_USE_TIME_INVALID'));
    }
    // The final decision relies on these controls even when no facts are read.
    boundaryCheck.restrictTo(window.validUntil);
    controlWindowProven = true;
  }

  if (professional.status === 'VALID' && finalDefinition !== null) {
    const conditions = [
      ...finalDefinition.semantic.applicable_conditions,
      ...finalDefinition.semantic.exclusion_or_contraindication_conditions,
    ];
    const requiredFactRefs = [...new Set(conditions.map(({ fact_ref }) => fact_ref))];
    const revalidate = () => revalidateExactInterventionApproval(
      professionalProvider, finalDefinition, professional, () => {
        decisionTimestamp = Date.now();
        return decisionTimestamp;
      }
    );

    if (
      requiredFactRefs.length > 0 &&
      packageInclusion === 'PASS' &&
      scenePackageVersion !== null &&
      // The definition row tracks retirement/supersession. Approval and
      // publication are proven by the independent provider.
      finalDefinition.state !== 'RETIRED' &&
      finalDefinition.state !== 'SUPERSEDED' &&
      isCurrentInterventionCase(caseSnapshot) &&
      authoritativeFormulation !== null &&
      requiredParticipation.every((ref) => participation[ref] === 'PASS') &&
      controlsAllowFactRead()
    ) {
      // Recheck the current proof before the owner reads family evidence and
      // again at the decision boundary if facts were read.
      finalProfessional = await revalidate();
      if (finalProfessional.status === 'VALID') {
        await requireFamilyAction(tx, authorization);
        const controlsCurrent = await refreshFactReadControls();
        const approvalEndsAt = finalProfessional.proof.effectiveTo;
        if (controlsCurrent && controlWindowProven && boundaryCheck && adapters.resolveProtectedFacts) {
          boundaryCheck.restrictTo(approvalEndsAt);
          const validUntil = boundaryCheck.validUntil;
          if (validUntil === undefined) {
            return boundaryCheck.reject(new ProtectedInterventionUseDenied('PROTECTED_USE_SOURCE_UNAVAILABLE'));
          }
          const requestedFacts = await adapters.resolveProtectedFacts(tx, {
            ...ownerContext,
            purpose: 'FAMILY_MANAGEMENT',
            caseVersion: caseSnapshot.version,
            definition: {
              id: finalDefinition.id,
              version: finalDefinition.version,
              contentHash: finalDefinition.contentHash,
              sceneId: finalDefinition.sceneId,
              interventionCode: finalDefinition.interventionCode,
            },
            scenePackageVersion,
            requiredFactRefs,
            validUntil,
          });
          await boundaryCheck();
          await requireFamilyAction(tx, authorization);
          if (await refreshFactReadControls()) {
            facts = requestedFacts;
          }
        }
      }
    }
    if (finalProfessional.status === 'VALID') finalProfessional = await revalidate();
  }
  if (finalProfessional.status !== 'VALID') facts = {};

  await boundaryCheck?.();
  const result = evaluateInterventionEligibility({
    authorization: 'PASS',
    case: caseSnapshot,
    formulation:
      authoritativeFormulation === null
        ? null
        : {
            id: authoritativeFormulation.id,
            version: authoritativeFormulation.version,
            status: authoritativeFormulation.status,
            reviewState: authoritativeFormulation.review_state,
            dependencyRefs:
              authoritativeFormulation.dependency_refs.map(canonicalDependencyKey),
          },
    evidence,
    scenePackageVersion,
    expectedDefinition: {
      id: input.definition.id,
      sceneId: finalDefinition?.sceneId ?? '',
      interventionCode: finalDefinition?.interventionCode ?? '',
      version: input.definition.version,
      contentHash: input.definition.contentHash,
    },
    definition: finalDefinition,
    professionalAuthority: {
      state: finalProfessional.status,
      approvalProofRef:
        finalProfessional.status === 'VALID'
          ? finalProfessional.approvalProofRef
          : null,
      artifactIdentity:
        finalProfessional.status === 'VALID'
          ? finalProfessional.artifactIdentity
          : null,
      provenance:
        finalProfessional.status === 'VALID'
          ? {
              approvalProofRef: finalProfessional.proof.approvalProofRef,
              artifactIdentity: finalProfessional.proof.artifactIdentity,
              reviewerIdentityRef: finalProfessional.proof.reviewerIdentityRef,
              staffAssignmentRef: finalProfessional.proof.staffAuthority.assignmentRef,
              staffAuthorityScopeRef: finalProfessional.proof.staffAuthority.scopeRef,
              qualificationRef: finalProfessional.proof.professionalQualification.qualificationRef,
              qualificationScopeRef: finalProfessional.proof.professionalQualification.scopeRef,
              sourceRefs: finalProfessional.proof.sourceRefs,
              approvalScope: finalProfessional.proof.approvalScope,
              reviewedAt: finalProfessional.proof.reviewedAt,
              effectiveFrom: finalProfessional.proof.effectiveFrom,
              effectiveTo: finalProfessional.proof.effectiveTo,
              publicationStatus: finalProfessional.proof.publicationStatus,
              publishedAt: finalProfessional.proof.publishedAt,
            }
          : null,
      reason:
        finalProfessional.status === 'VALID' ? null : finalProfessional.reason,
    },
    packageInclusion,
    ageYears: ageDevelopment.ageYears,
    developmentStages: ageDevelopment.developmentStages,
    facts,
    participation,
    consent,
    consideredDefinitions: input.consideredDefinitions ?? [],
    compliance,
    safety,
    dependencyRevisionRefs: [
      'CASE:' + caseRow.id + ':v' + caseRow.version,
      ...(authoritativeFormulation
        ? [
            'FORMULATION:' +
              authoritativeFormulation.id +
              ':v' +
              authoritativeFormulation.version,
          ]
        : []),
      ...Object.values(evidence).map((item) => item.revisionRef),
      ...(scenePackageEntry
        ? [
            'PACKAGE:' + scenePackageEntry.scene_package_version,
            'PACKAGE:' +
              scenePackageEntry.scene_package_version +
              ':r' +
              scenePackageEntry.revision,
          ]
        : []),
    ],
  });

  if (result.allowed && !controlWindowProven) {
    const error = new ProtectedInterventionUseDenied('PROTECTED_USE_SOURCE_UNAVAILABLE');
    if (boundaryCheck) return boundaryCheck.reject(error);
    throw error;
  }

  return { result, decisionTimestamp };
}

type EligibilityInputs = Parameters<typeof readCurrentInterventionEligibilityInTransaction>;

/**
 * Catalog previews preserve the eligibility gates without recording a command decision.
 * Call under READ COMMITTED so that the post-chain-lock read sees earlier retirements.
 */
export async function previewCurrentInterventionEligibilityInTransaction(
  tx: pg.PoolClient,
  input: EligibilityInputs[1],
  adapters: EligibilityInputs[2],
  authority?: EligibilityInputs[3],
  packageInclusion?: EligibilityInputs[4],
  boundaryCheck?: EligibilityInputs[5],
  protectedScope?: Pick<CaregiverProtectedUseScope, 'protect'>,
): Promise<InterventionEligibilityResult> {
  // Internal seam: the caller is the owning protected continuation and supplies
  // its already-acquired authority. Omitting it stays fail-closed.
  if (protectedScope) {
    const request = await prepareProtectedInterventionUseRequest(tx, input, adapters);
    return protectedScope.protect(request, async (_protectedTx, _witness, acquiredAuthority, checkBoundary) =>
      (await readCurrentInterventionEligibilityInTransaction(
        tx, input, adapters, acquiredAuthority, packageInclusion, checkBoundary,
      )).result);
  }
  return (await readCurrentInterventionEligibilityInTransaction(
    tx,
    input,
    adapters,
    authority ?? unavailableProductionInterventionProfessionalAuthorityProvider,
    packageInclusion,
    boundaryCheck
  )).result;
}

/**
 * A release owner may attest an exact set in one decision. Single-release
 * resolve/revalidate calls cannot implement this contract by iteration.
 */
export type CaregiverCatalogReleaseSetVerifier = (
  scope: Readonly<{ familyId: string; caseId: string; scenePackageVersion: string }>,
  decisions: readonly InterventionEligibilityResult[],
) => Promise<boolean>;

type CatalogProfessionalAuthority = InterventionProfessionalAuthorityProvider & {
  verifyCaregiverReleaseSet?: CaregiverCatalogReleaseSetVerifier;
};

export async function verifyCaregiverCatalogReleaseSet(
  scope: Parameters<CaregiverCatalogReleaseSetVerifier>[0],
  decisions: readonly InterventionEligibilityResult[],
  professionalOwner: CatalogProfessionalAuthority = unavailableProductionInterventionProfessionalAuthorityProvider,
): Promise<boolean> {
  if (decisions.length === 0 || decisions.some((decision) =>
    !decision.allowed || decision.scenePackageVersion !== scope.scenePackageVersion ||
    !decision.approvalProofRef || !decision.approvalArtifactIdentity || !decision.approvalProvenance)) return false;
  if (!professionalOwner.verifyCaregiverReleaseSet) return false;
  if (!(await professionalOwner.verifyCaregiverReleaseSet(scope, decisions))) return false;
  const now = Date.now();
  return decisions.every(({ approvalProvenance }) => {
    const proof = approvalProvenance!;
    return Date.parse(proof.effectiveFrom) <= now &&
      (proof.effectiveTo === null || Date.parse(proof.effectiveTo) > now);
  });
}

async function insertEligibilityDecisionAudit(
  tx: pg.PoolClient,
  input: EligibilityInputs[1],
  result: InterventionEligibilityResult,
  decisionTimestamp: number,
  boundaryCheck?: ProtectedInterventionBoundaryCheck,
): Promise<void> {
  const metadata = {
    definitionVersion: input.definition.version,
    contentHash: input.definition.contentHash,
    sceneId: result.sceneId,
    scenePackageVersion: result.scenePackageVersion,
    approvalProofRef: result.approvalProofRef,
    approvalArtifactIdentity: result.approvalArtifactIdentity,
    approvalProvenance: result.approvalProvenance,
    approvalStatus: result.approvalStatus,
    allowed: result.allowed,
    reasonCodes: result.reasonCodes,
    caseRevision: result.caseRevision,
    formulationVersion: result.formulationVersion,
    dependencyRevisionRefs: result.dependencyRevisionRefs,
    decisionAt: new Date(decisionTimestamp).toISOString(),
  };
  const inserted = await insertInterventionEligibilityAuditBefore(tx, {
    familyId: input.familyId,
    accountId: input.actor.accountId,
    definitionId: input.definition.id,
    allowed: result.allowed,
    metadata,
    validUntil: boundaryCheck?.validUntil ?? null,
  });
  if (!inserted) {
    await boundaryCheck?.();
    const error = new ProtectedInterventionUseDenied('PROTECTED_USE_TIME_INVALID');
    if (boundaryCheck) return boundaryCheck.reject(error);
    throw error;
  }
}

export async function evaluateCurrentInterventionEligibilityInTransaction(
  tx: pg.PoolClient,
  input: EligibilityInputs[1],
  adapters: EligibilityInputs[2],
  authority?: EligibilityInputs[3],
  packageInclusion?: EligibilityInputs[4],
  boundaryCheck?: EligibilityInputs[5],
  protectedScope?: Pick<CaregiverProtectedUseScope, 'protect'>,
): Promise<InterventionEligibilityResult> {
  // Internal seam: the caller is the owning protected continuation and supplies
  // its already-acquired authority. Omitting it stays fail-closed.
  if (protectedScope) {
    const request = await prepareProtectedInterventionUseRequest(tx, input, adapters);
    return protectedScope.protect(request, async (_protectedTx, _witness, acquiredAuthority, checkBoundary) =>
      evaluateInProtectedTransaction(
        tx, input, adapters, acquiredAuthority, packageInclusion, checkBoundary, true,
      ));
  }
  const { result, decisionTimestamp } = await readCurrentInterventionEligibilityInTransaction(
    tx,
    input,
    adapters,
    authority ?? unavailableProductionInterventionProfessionalAuthorityProvider,
    packageInclusion,
    boundaryCheck
  );
  await insertEligibilityDecisionAudit(tx, input, result, decisionTimestamp, boundaryCheck);
  return result;
}

async function evaluateInProtectedTransaction(
  tx: pg.PoolClient,
  input: EligibilityInputs[1],
  adapters: EligibilityInputs[2],
  authority: InterventionProfessionalAuthorityProvider,
  packageInclusion: EligibilityInputs[4],
  boundaryCheck: ProtectedInterventionBoundaryCheck,
  audit: boolean
): Promise<InterventionEligibilityResult> {
  const { result, decisionTimestamp } = await readCurrentInterventionEligibilityInTransaction(
    tx,
    input,
    adapters,
    authority,
    packageInclusion,
    boundaryCheck
  );
  if (audit) {
    await insertEligibilityDecisionAudit(tx, input, result, decisionTimestamp, boundaryCheck);
    await boundaryCheck();
  }
  return result;
}

function isProtectedUseLedger(value: unknown): value is ProtectedInterventionUseLedger {
  return typeof (value as { acquire?: unknown } | null)?.acquire === 'function';
}

/**
 * Root-owned protected command decision. A legacy point provider is not a
 * protected-use source and cannot authorize; only an owner-supplied ledger is
 * accepted, and production defaults to UNAVAILABLE.
 */
export function evaluateCurrentInterventionEligibility(
  pool: pg.Pool,
  input: Parameters<
    typeof evaluateCurrentInterventionEligibilityInTransaction
  >[1],
  adapters: InterventionEligibilityOwnerAdapters =
    productionInterventionOwnerAdapters,
  ledger: ProtectedInterventionUseLedger | InterventionProfessionalAuthorityProvider =
    unavailableProductionInterventionProtectedUseLedger,
  packageInclusionProvider: DigitalUseInterventionInclusionProvider =
    productionDigitalUseInterventionInclusionProvider
): Promise<InterventionEligibilityResult> {
  // A missing/production-default ledger denies before any owner read: no
  // transaction, no participation/consent/compliance read, no protected fact.
  if (!isProtectedUseLedger(ledger) || ledger === unavailableProductionInterventionProtectedUseLedger) {
    return Promise.reject(new ProtectedInterventionUseDenied('PROTECTED_USE_SOURCE_UNAVAILABLE'));
  }
  return runProtectedInterventionUse({
    pool,
    scope: {
      familyId: input.familyId,
      accountId: input.actor.accountId,
      personId: input.actor.personId,
    },
    prepare: (tx) => prepareProtectedInterventionUseRequest(tx, input, adapters),
    ledger: isProtectedUseLedger(ledger)
      ? ledger
      : unavailableProductionInterventionProtectedUseLedger,
    localUse: (tx, _witness, authority, checkBoundary) =>
      evaluateInProtectedTransaction(
        tx,
        input,
        adapters,
        authority,
        packageInclusionProvider,
        checkBoundary,
        true
      ),
  });
}

function protectedUseUnavailable(): never {
  throw new ProtectedInterventionUseDenied('PROTECTED_USE_MAPPING_MISSING');
}

/**
 * Pre-entry owner lock acquisition in the frozen order. These locks are held
 * until transaction settlement and are re-entered by the deterministic reader
 * inside the protected interval.
 */
/**
 * Exact owner locks and request construction for an owning protected
 * continuation. Must run inside the same READ COMMITTED transaction that will
 * call `scope.protect`; it reads no protected fact value.
 */
export async function prepareProtectedInterventionUseRequest(
  tx: pg.PoolClient,
  input: Parameters<typeof evaluateCurrentInterventionEligibilityInTransaction>[1],
  adapters: InterventionEligibilityOwnerAdapters
): Promise<ProtectedInterventionUseRequest> {
  await requireFamilyAction(tx, {
    accountId: input.actor.accountId,
    personId: input.actor.personId,
    familyId: input.familyId,
    caseId: input.caseId,
    action: 'CASE_READ',
    purpose: 'FAMILY_MANAGEMENT',
    resource: { type: 'CASE', familyId: input.familyId, caseId: input.caseId },
  } satisfies FamilyActionRequest);

  const caseRow = await getCaseForUpdate(tx, input.caseId);
  if (caseRow === null || caseRow.family_id !== input.familyId) {
    throw Object.assign(new Error('CASE_NOT_FOUND'), {
      code: 'CASE_NOT_FOUND',
      statusCode: 404,
    });
  }

  const definition = await getExactInterventionDefinition(tx, input.definition);
  if (definition === null) protectedUseUnavailable();

  await lockCurrentProblemFormulation(tx, input.caseId);
  const scenePackageEntry = await getSceneNodeState(tx, input.caseId, 'A1001', true);
  const scenePackageVersion = scenePackageEntry?.scene_package_version ?? null;
  if (scenePackageVersion === null) protectedUseUnavailable();

  // Frozen lock order: Formulation → Scene → Definition chain → the required
  // Consent/Compliance/Participation owners. The reader re-enters the same
  // owner operations inside the interval, where every row lock is already
  // held by this same client and therefore acquires without a new wait edge.
  await lockInterventionDefinitionChain(
    tx,
    definition.sceneId,
    definition.interventionCode
  );

  const requirement = definition.semantic.participation_and_consent_requirements;
  const requiredParticipation = [...new Set(requirement.required_participation_refs)].sort();
  const requiredConsent = requirement.required_consent_purposes;
  const ownerContext = {
    actor: input.actor,
    familyId: input.familyId,
    caseId: input.caseId,
  };
  for (const ref of requiredParticipation) {
    if (UUID_REF.test(ref)) await lockParticipationById(tx, ref);
  }
  const { ageYears, locale } = await adapters.resolveAgeDevelopment(tx, ownerContext);
  await adapters.resolveParticipation(tx, { ...ownerContext, requiredRefs: requiredParticipation });
  if (requiredConsent.length > 0) {
    await adapters.resolveConsent(tx, { ...ownerContext, requiredPurposes: requiredConsent });
  }
  await adapters.evaluateCompliance(tx, ownerContext);

  // Pin the exact authorized actor binding without introducing a wait edge.
  // authz.ts reads Family/member rows without a lock; a committed membership
  // change must not cross the protected decision. These narrow same-context
  // reads use rows the existing app role can already see.
  const bindingPinned = await pinInterventionProtectedActorBinding(tx, {
    accountId: input.actor.accountId,
    personId: input.actor.personId,
    familyId: input.familyId,
  });
  if (!bindingPinned) protectedUseUnavailable();
  await requireFamilyAction(tx, {
    accountId: input.actor.accountId,
    personId: input.actor.personId,
    familyId: input.familyId,
    caseId: input.caseId,
    action: 'CASE_READ',
    purpose: 'FAMILY_MANAGEMENT',
    resource: { type: 'CASE', familyId: input.familyId, caseId: input.caseId },
  } satisfies FamilyActionRequest);

  const requiredFactRefs = [
    ...new Set(
      [
        ...definition.semantic.applicable_conditions,
        ...definition.semantic.exclusion_or_contraindication_conditions,
      ].map(({ fact_ref }) => fact_ref)
    ),
  ];

  return {
    actor: input.actor,
    familyId: input.familyId,
    caseId: input.caseId,
    caseVersion: caseRow.version,
    scenePackageVersion,
    definition: {
      definitionId: definition.id,
      definitionVersion: definition.version,
      contentHash: definition.contentHash,
      sceneId: definition.sceneId,
      interventionCode: definition.interventionCode,
    },
    definitionSemantic: definition.semantic,
    sourceRefs: definition.semantic.professional_source_refs,
    approvalScope: definition.sceneId,
    actualUse: {
      stage: caseRow.phase,
      ageBand: ageYears === null || !Number.isFinite(ageYears) || ageYears < 0 ? null
        : ageYears < 14 ? 'UNDER_14' : ageYears < 18 ? 'MINOR_14_17' : 'ADULT',
      locale: locale ?? null,
    },
    requiredFactRefs,
  };
}

/**
 * Protected command decision. The exact owner mapping and independent
 * qualification/approval guarantees are acquired before the G1 publication
 * locks, facts/evaluator/command audit run inside the protected callback, and
 * the result is returned only after the owning transaction commits.
 */
export const evaluateCurrentInterventionEligibilityProtected =
  evaluateCurrentInterventionEligibility;

/** Protected preview. No command audit is recorded. */
export function previewCurrentInterventionEligibilityProtected(
  pool: pg.Pool,
  input: Parameters<typeof evaluateCurrentInterventionEligibilityInTransaction>[1],
  adapters: InterventionEligibilityOwnerAdapters =
    productionInterventionOwnerAdapters,
  ledger: ProtectedInterventionUseLedger | InterventionProfessionalAuthorityProvider =
    unavailableProductionInterventionProtectedUseLedger,
  packageInclusionProvider: DigitalUseInterventionInclusionProvider =
    productionDigitalUseInterventionInclusionProvider
): Promise<InterventionEligibilityResult> {
  // Preview obeys the same fail-closed default as the command path.
  if (!isProtectedUseLedger(ledger) || ledger === unavailableProductionInterventionProtectedUseLedger) {
    return Promise.reject(new ProtectedInterventionUseDenied('PROTECTED_USE_SOURCE_UNAVAILABLE'));
  }
  return runProtectedInterventionUse({
    pool,
    scope: {
      familyId: input.familyId,
      accountId: input.actor.accountId,
      personId: input.actor.personId,
    },
    prepare: (tx) => prepareProtectedInterventionUseRequest(tx, input, adapters),
    ledger: isProtectedUseLedger(ledger) ? ledger : unavailableProductionInterventionProtectedUseLedger,
    localUse: (tx, _witness, authority, checkBoundary) =>
      evaluateInProtectedTransaction(
        tx,
        input,
        adapters,
        authority,
        packageInclusionProvider,
        checkBoundary,
        false
      ),
  });
}
