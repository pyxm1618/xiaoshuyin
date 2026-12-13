/**
 * Slice 13 — canonical FAMILY_ALLIANCE execution inside the existing
 * Digital Use Scene transaction/idempotency shell.
 *
 * No topology is owned here: entry/advance derives from Slice 11 Manifest +
 * routeDigitalUseTopology. Target-family materialization filters the canonical
 * Manifest by business role; it never infers numeric adjacency.
 */
import type pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import {
  createServerFeatureDescriptor,
  evaluateComplianceAtTransactionTime,
  getComplianceProfileForUpdate,
  getConsentRecordForGate,
  getCurrentNoticeHash,
  lockComplianceFeatureEvaluationBasis,
  type ComplianceObligation,
} from '@xiaoshuyin/compliance';
import {
  assertOrdinaryProgressionAllowedRaw,
  casCompleteSceneNodeState,
  casRecompleteSceneNodeState,
  ensureSceneNodeAvailable,
  getCaseById,
  getCurrentDigitalUseTargetItem,
  getCurrentTargetSelectionRevision,
  getSceneNodeState,
  insertDigitalUseNodeCompletedAudit,
  insertDigitalUseNodeCompletedEvent,
  listCurrentDigitalUseTargetItems,
  lockCurrentProblemFormulation,
  lockFamilyForPrimaryDecision,
  lockSceneCase,
  readDigitalUseAssessmentTarget,
  validateSceneRefs,
  type FamilyAllianceTargetCode,
  type SceneNodeStateRow,
  type StoredSceneRef,
} from '@xiaoshuyin/domain';
import {
  DIGITAL_USE_PACKAGE_VERSION,
  DIGITAL_USE_SCENE_CODE,
  digitalUseNodeManifest,
  resolveDigitalUseRuntimeNode,
  routeDigitalUseTopology,
  type DigitalUseNodeManifestEntry,
} from '@xiaoshuyin/scenes/digital-use';
import { toHttpError } from '../plugins/error-handler.js';
import { evaluateAuthorizedCompliance } from '../compliance/evaluate-compliance.js';
import { withRlsTransaction } from '../db/tx.js';
import {
  currentSceneEnvelope,
  assertBoundAssessmentCompliance,
  materializeRoutedSceneNode,
  type DigitalUseActor,
} from './digital-use-assessment.js';
import {
  applyFamilyAllianceNodeSemantics,
  familyAllianceTargetIdentity,
  legacyEr1ProgressAvailableSince,
  InvalidFamilyAllianceEvidenceCharacter,
} from './family-alliance-semantics.js';
import {
  assertDigitalUseCaseLifecycle,
  assertRecordedDigitalUseSolutionStage,
} from './digital-use-case-lifecycle.js';
import { isUsableProblemFormulationExecutionBasis } from './problem-formulations.js';

const FAMILY_ALLIANCE_FEATURE = createServerFeatureDescriptor({
  featureCode: 'DIGITAL_USE_FAMILY_ALLIANCE_RUNTIME',
  featureContractRevision: 'v1',
  capabilityLabel: 'Digital Use Family Alliance Runtime',
});

const SUPPORTED_FAMILY_ALLIANCE_OBLIGATIONS = [
  'REQUIRE_GUARDIAN_CONSENT',
  'REQUIRE_MINOR_MODE',
] as const satisfies readonly ComplianceObligation[];

function familyHttpError(
  code: string,
  message?: string
): Error & { statusCode: number; code: string } {
  const mapped = toHttpError(code, message);
  return Object.assign(new Error(mapped.message), {
    statusCode: mapped.statusCode,
    code: mapped.code,
  });
}

function rethrowFamilyBusinessError(error: unknown): never {
  if (error instanceof InvalidFamilyAllianceEvidenceCharacter) {
    throw familyHttpError(
      'SCENE_RESPONSE_INVALID',
      'The response contains an invalid character. Edit the text and try again.'
    );
  }
  const code =
    typeof error === 'object' && error !== null
      ? (error as { code?: unknown }).code
      : undefined;
  if (typeof code === 'string') {
    const mapped = toHttpError(code);
    if (mapped.statusCode < 500 || code === 'DEPENDENCY_UNAVAILABLE') {
      throw familyHttpError(code);
    }
  }
  throw error;
}

export async function assertFamilyAllianceComplianceSnapshot(
  pool: pg.Pool,
  input: {
    actor: DigitalUseActor;
    familyId: string;
    caseId: string;
    targetPersonId: string;
  }
): Promise<void> {
  // Anti-enumeration boundary: prove the requested Case is visible in the
  // authenticated Family context before reading target compliance truth.
  // The policy/profile/consent decision remains one REPEATABLE READ snapshot.
  await withRlsTransaction(
    pool,
    {
      familyId: input.familyId,
      accountId: input.actor.accountId,
      personId: input.actor.personId,
      purpose: 'FAMILY_MANAGEMENT',
    },
    async (tx) => {
      const visibleCase = await getCaseById(tx, input.caseId);
      if (!visibleCase || visibleCase.family_id !== input.familyId) {
        throw familyHttpError('CASE_NOT_FOUND', 'Case not found');
      }
    }
  );

  const decision = await evaluateAuthorizedCompliance(pool, {
    actor: input.actor,
    familyId: input.familyId,
    authorization: {
      action: 'CASE_RESPOND_ASSESSMENT_SCENE',
      purpose: 'FAMILY_MANAGEMENT',
      resource: {
        type: 'CASE',
        familyId: input.familyId,
        caseId: input.caseId,
      },
      caseId: input.caseId,
    },
    descriptor: FAMILY_ALLIANCE_FEATURE,
    targetPersonId: input.targetPersonId,
    supportedObligations: SUPPORTED_FAMILY_ALLIANCE_OBLIGATIONS,
  });
  if (decision.decision === 'AUTHORIZATION_DENIED') {
    throw familyHttpError('CASE_NOT_FOUND', 'Case not found');
  }
  const result = decision.compliance;
  if (result.gate !== 'ALLOW') {
    if (
      result.reasonCode === 'COMPLIANCE_GUARDIAN_CONSENT_REQUIRED' ||
      result.reasonCode === 'COMPLIANCE_GUARDIAN_CONSENT_INVALID'
    ) {
      throw familyHttpError('CONSENT_BLOCKED', result.reasonCode);
    }
    throw familyHttpError(
      'COMPLIANCE_BLOCKED',
      result.reasonCode ?? 'COMPLIANCE_BLOCKED'
    );
  }
}

async function evaluateFamilyAllianceCompliance(
  tx: pg.PoolClient,
  actorPersonId: string,
  targetPersonId: string
): Promise<{ policyId: string | null; policyVersion: number | null }> {
  const db = drizzle(tx);
  const result = await evaluateComplianceAtTransactionTime(db, tx, {
    descriptor: FAMILY_ALLIANCE_FEATURE,
    processingCategory: 'FAMILY_ALLIANCE',
    actorPersonId,
    targetPersonId,
    supportedObligations: SUPPORTED_FAMILY_ALLIANCE_OBLIGATIONS,
  });
  if (result.gate !== 'ALLOW') {
    if (
      result.reasonCode === 'COMPLIANCE_GUARDIAN_CONSENT_REQUIRED' ||
      result.reasonCode === 'COMPLIANCE_GUARDIAN_CONSENT_INVALID'
    ) {
      throw familyHttpError('CONSENT_BLOCKED', result.reasonCode);
    }
    throw familyHttpError('COMPLIANCE_BLOCKED', result.reasonCode ?? 'COMPLIANCE_BLOCKED');
  }
  return { policyId: result.policyId, policyVersion: result.policyVersion };
}

async function assertFamilyAllianceConsentOwnerGate(
  tx: pg.PoolClient,
  targetPersonId: string
): Promise<void> {
  const profile = await getComplianceProfileForUpdate(tx, targetPersonId);
  if (!profile || profile.age_band !== 'UNDER_14') return;

  if (
    !profile.guardian_person_id ||
    !profile.guardian_consent_record_id ||
    !profile.guardian_consent_version
  ) {
    throw familyHttpError('CONSENT_BLOCKED', 'GUARDIAN_CONSENT_REQUIRED');
  }

  const consent = await getConsentRecordForGate(
    tx,
    profile.guardian_consent_record_id
  );
  if (
    !consent ||
    consent.decision !== 'GRANTED' ||
    consent.version !== profile.guardian_consent_version ||
    consent.bound_person_id !== targetPersonId ||
    consent.guardian_person_id !== profile.guardian_person_id ||
    consent.notice_hash !== getCurrentNoticeHash()
  ) {
    throw familyHttpError('CONSENT_BLOCKED', 'GUARDIAN_CONSENT_INVALID');
  }
}

export async function pinAndAssertFamilyAllianceGates(
  tx: pg.PoolClient,
  caseId: string,
  actorPersonId: string,
  explicitTargetPersonId?: string
): Promise<{ policyId: string | null; policyVersion: number | null }> {
  const targetPersonId =
    explicitTargetPersonId ?? (await readDigitalUseAssessmentTarget(tx, caseId));
  if (!targetPersonId) {
    throw familyHttpError('TARGET_SCOPE_INVALID');
  }
  // Finding #4 — ownership split: the ACTOR owns Authorization (already decided
  // by the caller's `requireFamilyAction`), the TARGET CHILD alone owns
  // Compliance / Consent. The actor's own consent state is never a Family
  // Alliance precondition: an adult family manager processing a child needs no
  // guardian consent for themselves.
  await assertFamilyAllianceConsentOwnerGate(tx, targetPersonId);
  // Exact same advisory key as Slice 10 publisher/overlap guard.
  await lockComplianceFeatureEvaluationBasis(tx, FAMILY_ALLIANCE_FEATURE);
  const compliance = await evaluateFamilyAllianceCompliance(tx, actorPersonId, targetPersonId);
  await assertOrdinaryProgressionAllowedRaw(tx, { caseId });
  return compliance;
}

export async function revalidateFamilyAllianceGates(
  tx: pg.PoolClient,
  caseId: string,
  actorPersonId: string,
  explicitTargetPersonId?: string
): Promise<void> {
  const targetPersonId =
    explicitTargetPersonId ?? (await readDigitalUseAssessmentTarget(tx, caseId));
  if (!targetPersonId) {
    throw familyHttpError('TARGET_SCOPE_INVALID');
  }
  // Profile/policy locks are still held. Revalidate target Consent
  // independently, then Compliance, immediately before idempotency
  // success/commit. Actor authorization stays with the caller; no actor-side
  // consent gate exists (Finding #4).
  await assertFamilyAllianceConsentOwnerGate(tx, targetPersonId);
  await evaluateFamilyAllianceCompliance(tx, actorPersonId, targetPersonId);
  await assertOrdinaryProgressionAllowedRaw(tx, { caseId });
}

export interface FamilyAllianceExecutionInput {
  readonly actor: DigitalUseActor;
  readonly familyId: string;
  readonly caseId: string;
  readonly nodeCode: string;
  readonly expectedCaseVersion: number;
  readonly expectedNodeRevision: number;
  readonly expectedScenePackageVersion?: 'v1' | undefined;
  readonly expectedSelectionRevision?: number | undefined;
  readonly expectedTargetRevision?: number | undefined;
  readonly response: Readonly<Record<string, unknown>>;
}

async function materializeLegalA3000Entry(
  tx: pg.PoolClient,
  input: FamilyAllianceExecutionInput,
  node: DigitalUseNodeManifestEntry
): Promise<SceneNodeStateRow> {
  if (node.nodeCode !== 'A3000' || input.expectedNodeRevision !== 0) {
    throw familyHttpError('SCENE_NODE_UNREACHABLE');
  }

  const a2010 = await getSceneNodeState(tx, input.caseId, 'A2010', true);
  if (!a2010 || a2010.status !== 'COMPLETED') {
    throw familyHttpError('FAMILY_ALLIANCE_ENTRY_BLOCKED');
  }

  const formulation = await lockCurrentProblemFormulation(tx, input.caseId);
  if (!formulation || !await isUsableProblemFormulationExecutionBasis(tx, formulation)) {
    throw familyHttpError('PROBLEM_FORMULATION_REQUIRED');
  }

  const route = routeDigitalUseTopology({
    sceneCode: DIGITAL_USE_SCENE_CODE,
    packageVersion: DIGITAL_USE_PACKAGE_VERSION,
    currentNodeCode: 'A2010',
    conditions: { SOLUTION_STAGE_READY: true },
  });
  if (
    route.kind !== 'NODE_ROUTE' ||
    route.nextNodeCode !== node.nodeCode
  ) {
    throw familyHttpError('FAMILY_ALLIANCE_ENTRY_BLOCKED');
  }

  return ensureSceneNodeAvailable(tx, {
    familyId: input.familyId,
    caseId: input.caseId,
    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
    nodeCode: node.nodeCode,
    sourceNodeCode: node.sourceNodeCode,
    branchReasonCodes: [route.reasonCode],
    inputRefs: a2010.output_refs,
  });
}

function reentryAllowed(node: DigitalUseNodeManifestEntry): boolean {
  if (node.nodeCode === 'A3000') return true;
  return node.entryMode.includes('USER_INITIATED') ||
    node.entryMode.includes('SCHEDULED') ||
    node.helpOrReentryRefs.length > 0;
}

function entryModeFor(
  node: DigitalUseNodeManifestEntry,
  before: SceneNodeStateRow,
  wasInitialA3000Entry: boolean
): string {
  if (wasInitialA3000Entry) return 'ROUTED';
  if (before.status === 'COMPLETED') {
    return node.nodeCode === 'A3000' ? 'REASSESSMENT' : 'RE_ENTRY';
  }
  if (node.entryMode.includes('USER_INITIATED')) return 'USER_INITIATED';
  if (node.entryMode.includes('SCHEDULED')) return 'SCHEDULED';
  return 'ROUTED';
}

async function materializeLegacyEr1Progress(
  tx: pg.PoolClient,
  input: FamilyAllianceExecutionInput,
  node: DigitalUseNodeManifestEntry
): Promise<SceneNodeStateRow> {
  const target = await getCurrentDigitalUseTargetItem(tx, input.caseId, 'EMOTION_REGULATION_1', true);
  const definition = await getSceneNodeState(tx, input.caseId, 'A3080');
  const feasibility = await getSceneNodeState(tx, input.caseId, 'A3081');
  if (!target || !legacyEr1ProgressAvailableSince(definition, feasibility, target)) {
    throw familyHttpError('SCENE_NODE_UNREACHABLE');
  }
  return ensureSceneNodeAvailable(tx, {
    familyId: input.familyId,
    caseId: input.caseId,
    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
    nodeCode: node.nodeCode,
    sourceNodeCode: node.sourceNodeCode,
    branchReasonCodes: ['TARGET_SELECTED'],
    inputRefs: [{ type: 'TARGET_ITEM', id: target.id }],
  });
}

async function currentNodeBasis(
  tx: pg.PoolClient,
  input: FamilyAllianceExecutionInput,
  node: DigitalUseNodeManifestEntry
): Promise<{ current: SceneNodeStateRow; initialA3000: boolean }> {
  let current = await getSceneNodeState(tx, input.caseId, node.nodeCode, true);
  let initialA3000 = false;
  if (current === null && node.nodeCode === 'A3082') {
    current = await materializeLegacyEr1Progress(tx, input, node);
  }
  if (current === null) {
    current = await materializeLegalA3000Entry(tx, input, node);
    initialA3000 = true;
  } else if (current.revision !== input.expectedNodeRevision) {
    throw familyHttpError('STALE_NODE_REVISION');
  }

  if (
    current.status !== 'AVAILABLE' &&
    current.status !== 'IN_PROGRESS' &&
    !(current.status === 'COMPLETED' && reentryAllowed(node))
  ) {
    throw familyHttpError('SCENE_NODE_UNREACHABLE');
  }

  return { current, initialA3000 };
}

function isEmotionRegulation1Feasibility(
  node: Pick<DigitalUseNodeManifestEntry, 'stream' | 'role'>
): boolean {
  const identity = familyAllianceTargetIdentity(node);
  return (
    identity !== null &&
    identity.role === 'FEASIBILITY' &&
    identity.targetCode === 'EMOTION_REGULATION_1'
  );
}

async function targetInputBasis(
  tx: pg.PoolClient,
  input: FamilyAllianceExecutionInput,
  node: DigitalUseNodeManifestEntry,
  fallbackRefs: readonly StoredSceneRef[]
): Promise<readonly StoredSceneRef[]> {
  const identity = familyAllianceTargetIdentity(node);
  if (identity === null) return fallbackRefs;
  if (
    input.expectedSelectionRevision === undefined ||
    input.expectedTargetRevision === undefined
  ) {
    throw familyHttpError('STALE_TARGET_REVISION');
  }
  const current = await getCurrentDigitalUseTargetItem(
    tx,
    input.caseId,
    identity.targetCode,
    true
  );
  if (!current || !current.selected) throw familyHttpError('TARGET_NOT_SELECTED');
  if (current.selection_revision !== input.expectedSelectionRevision) {
    throw familyHttpError('STALE_SELECTION_REVISION');
  }
  if (current.revision !== input.expectedTargetRevision) {
    throw familyHttpError('STALE_TARGET_REVISION');
  }

  // Layer 2 invariant (Finding #13 scope): TARGET -> FEASIBILITY -> PROGRESS.
  // HELP deliberately keeps its frozen behaviour and is not gated on
  // FEASIBILITY: the manifest prerequisites for every HELP node remain
  // A3002_SELECTED_TARGET_<code>, exactly as for PROGRESS, and the HELP command
  // only records content/version/history refs.
  //
  // Owner-approved Emotion Regulation 1 exception: that target asks the parent
  // to change their own interaction behaviour, so it records task progress
  // without a feasibility assessment. Every other target keeps the gate.
  if (identity.role === 'FEASIBILITY' && !current.concrete_target_text) {
    throw familyHttpError('TARGET_SELECTION_STATE_INVALID');
  }
  if (identity.role === 'PROGRESS') {
    // Layer 2 invariant, Owner decision D1: every other target keeps
    // TARGET -> FEASIBILITY -> PROGRESS. Emotion Regulation 1 has no
    // feasibility assessment, so its PROGRESS step requires the TARGET
    // definition instead; skipping that is not allowed.
    const prerequisiteMet =
      identity.targetCode === 'EMOTION_REGULATION_1'
        ? Boolean(current.concrete_target_text)
        : Boolean(current.feasibility_payload);
    if (!prerequisiteMet) {
      throw familyHttpError('TARGET_SELECTION_STATE_INVALID');
    }
  }

  return [{ type: 'TARGET_ITEM', id: current.id }];
}

function routeFamilyNode(
  node: DigitalUseNodeManifestEntry,
  conditions: Readonly<Record<string, boolean>>
): { reasonCode: string; nextNodeCode: string | null } {
  if (node.allowedNext.length === 0) {
    return {
      reasonCode:
        node.nodeCode === 'A3002'
          ? 'TARGET_SELECTION_RECORDED'
          : 'FAMILY_ALLIANCE_NODE_RECORDED',
      nextNodeCode: null,
    };
  }

  const route = routeDigitalUseTopology({
    sceneCode: DIGITAL_USE_SCENE_CODE,
    packageVersion: DIGITAL_USE_PACKAGE_VERSION,
    currentNodeCode: node.nodeCode,
    conditions,
  });
  if (route.kind !== 'NODE_ROUTE') {
    const code =
      route.kind === 'BLOCKED' ? 'SCENE_ROUTE_BLOCKED' : 'SCENE_ROUTE_UNRESOLVED';
    const detail =
      route.kind === 'BLOCKED' || route.kind === 'UNKNOWN'
        ? route.code
        : route.terminalCode;
    throw familyHttpError(code, detail);
  }
  return { reasonCode: route.reasonCode, nextNodeCode: route.nextNodeCode };
}

async function materializeParallelNodes(
  tx: pg.PoolClient,
  input: FamilyAllianceExecutionInput,
  sourceNodeCode: string,
  routedNode: DigitalUseNodeManifestEntry,
  inputRefs: readonly StoredSceneRef[],
  reasonCode: string
): Promise<void> {
  // Finding #7: a Manifest-declared routed edge may land on a node that already
  // COMPLETED (A2009 → 01004). The controlled reactivation lives in one shared
  // helper; anything not authorized by the Manifest stays untouched.
  await materializeRoutedSceneNode(tx, {
    familyId: input.familyId,
    caseId: input.caseId,
    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
    nodeCode: routedNode.nodeCode,
    predecessorNodeCode: sourceNodeCode,
    targetSourceNodeCode: routedNode.sourceNodeCode,
    reasonCode,
    inputRefs,
  });

  for (const parallelCode of routedNode.canRunInParallelWith) {
    const parallel: DigitalUseNodeManifestEntry =
      resolveDigitalUseRuntimeNode(parallelCode);
    if (parallel.stream !== 'FAMILY_ALLIANCE') continue;
    await ensureSceneNodeAvailable(tx, {
      familyId: input.familyId,
      caseId: input.caseId,
      scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
      nodeCode: parallel.nodeCode,
      sourceNodeCode: parallel.sourceNodeCode,
      branchReasonCodes: ['MANIFEST_PARALLEL_AVAILABLE'],
      inputRefs,
    });
  }
}

async function materializeSelectedTargetNodes(
  tx: pg.PoolClient,
  input: FamilyAllianceExecutionInput,
  selectedTargets: readonly FamilyAllianceTargetCode[]
): Promise<void> {
  const selected = new Set(selectedTargets);
  const currentTargets = await listCurrentDigitalUseTargetItems(tx, input.caseId);
  const selectedRowByCode = new Map(
    currentTargets
      .filter((row) => row.selected)
      .map((row) => [row.target_code, row])
  );

  for (const candidate of digitalUseNodeManifest as readonly DigitalUseNodeManifestEntry[]) {
    if (candidate.stream !== 'FAMILY_ALLIANCE') continue;
    const identity = familyAllianceTargetIdentity(candidate);
    if (identity === null || !selected.has(identity.targetCode)) continue;
    // Emotion Regulation 1 has no feasibility assessment in the new flow, so
    // its frozen FEASIBILITY node is never newly materialized. Historical rows
    // remain untouched and readable.
    if (
      identity.role === 'FEASIBILITY' &&
      identity.targetCode === 'EMOTION_REGULATION_1'
    ) {
      continue;
    }
    const row = selectedRowByCode.get(identity.targetCode);
    if (!row) throw familyHttpError('TARGET_SELECTION_STATE_INVALID');

    // Layer 1 invariant (Finding #13 scope): TARGET -> FEASIBILITY -> PROGRESS.
    // FEASIBILITY needs the target definition produced by its TARGET node.
    if (identity.role === 'FEASIBILITY' && !row.concrete_target_text) {
      continue;
    }
    // PROGRESS needs the feasibility evaluation produced by its FEASIBILITY node,
    // except Emotion Regulation 1, which has no feasibility step: its PROGRESS
    // step requires the TARGET definition instead.
    // HELP is not gated here: its frozen manifest prerequisite is only
    // A3002_SELECTED_TARGET_<code>, so the remediation must not tighten it.
    if (identity.role === 'PROGRESS') {
      const prerequisiteMet =
        identity.targetCode === 'EMOTION_REGULATION_1'
          ? Boolean(row.concrete_target_text)
          : Boolean(row.feasibility_payload);
      if (!prerequisiteMet) continue;
    }

    await ensureSceneNodeAvailable(tx, {
      familyId: input.familyId,
      caseId: input.caseId,
      scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
      nodeCode: candidate.nodeCode,
      sourceNodeCode: candidate.sourceNodeCode,
      branchReasonCodes: ['TARGET_SELECTED'],
      inputRefs: [{ type: 'TARGET_ITEM', id: row.id }],
    });
  }
}

export async function executeFamilyAllianceNodeInTransaction(
  tx: pg.PoolClient,
  input: FamilyAllianceExecutionInput,
  node: DigitalUseNodeManifestEntry
) {
  try {
    if (node.stream !== 'FAMILY_ALLIANCE') {
      throw familyHttpError('SCENE_NODE_UNREACHABLE');
    }
    if (input.expectedScenePackageVersion !== DIGITAL_USE_PACKAGE_VERSION) {
      throw familyHttpError('STALE_SCENE_PACKAGE');
    }

    if (!(await lockFamilyForPrimaryDecision(tx, input.familyId))) {
      throw familyHttpError('CASE_NOT_FOUND', 'Case not found');
    }
    const caseRow = await lockSceneCase(tx, input.caseId);
    if (!caseRow) throw familyHttpError('CASE_NOT_FOUND', 'Case not found');
    assertDigitalUseCaseLifecycle(
      caseRow,
      node,
      input.expectedCaseVersion
    );

    // Owner decision D1: Emotion Regulation 1 asks the parent to change their
    // own interaction behaviour, so the new flow offers no feasibility
    // assessment at all. The frozen node identity stays readable for historical
    // rows, but no new A3081 feasibility submission is accepted.
    if (isEmotionRegulation1Feasibility(node)) {
      throw familyHttpError('FEASIBILITY_NOT_APPLICABLE');
    }

    // Pin the single Slice 12 package anchor in the caller-owned transaction.
    // This prevents an owner-side package replacement from racing after the
    // basis check but before Family Alliance business effects commit.
    const packageAnchor = await getSceneNodeState(tx, input.caseId, 'A1001', true);
    const binding = packageAnchor?.scene_package_version ?? null;
    if (binding !== DIGITAL_USE_PACKAGE_VERSION) {
      throw familyHttpError(
        binding === null ? 'SCENE_PACKAGE_MISMATCH' : 'STALE_SCENE_PACKAGE'
      );
    }

    const formulation = await lockCurrentProblemFormulation(tx, input.caseId);
    if (!formulation || !await isUsableProblemFormulationExecutionBasis(tx, formulation)) {
      throw familyHttpError('PROBLEM_FORMULATION_REQUIRED');
    }

    const targetPersonId = await readDigitalUseAssessmentTarget(tx, input.caseId);
    if (!targetPersonId) {
      throw familyHttpError('TARGET_SCOPE_INVALID');
    }

    const compliance = await pinAndAssertFamilyAllianceGates(
      tx,
      input.caseId,
      input.actor.personId,
      targetPersonId
    );

    await assertBoundAssessmentCompliance(tx, input);
    const solutionSummaryRef = await assertRecordedDigitalUseSolutionStage(tx, input.caseId, binding);
    const { current, initialA3000 } = await currentNodeBasis(tx, input, node);
    const semanticInputRefs = await targetInputBasis(
      tx,
      input,
      node,
      node.nodeCode === 'A3000' && solutionSummaryRef ? [solutionSummaryRef] : current.input_refs
    );
    const nextNodeRevision = current.revision + 1;

    const semantic = await applyFamilyAllianceNodeSemantics({
      tx,
      actor: input.actor,
      familyId: input.familyId,
      caseId: input.caseId,
      node,
      response: input.response,
      currentInputRefs: semanticInputRefs,
      nextNodeRevision,
      ...(input.expectedSelectionRevision === undefined
        ? {}
        : { expectedSelectionRevision: input.expectedSelectionRevision }),
      ...(input.expectedTargetRevision === undefined
        ? {}
        : { expectedTargetRevision: input.expectedTargetRevision }),
    });

    if (
      !(await validateSceneRefs(tx, {
        familyId: input.familyId,
        caseId: input.caseId,
        refs: [...semantic.inputRefs, ...semantic.outputRefs],
      }))
    ) {
      throw familyHttpError('SCENE_RESPONSE_INVALID');
    }

    const route = routeFamilyNode(node, semantic.conditions);
    const reasonCode =
      current.status === 'COMPLETED'
        ? `REENTRY_${route.reasonCode}`
        : route.reasonCode;

    const completed =
      current.status === 'COMPLETED'
        ? await casRecompleteSceneNodeState(tx, {
            caseId: input.caseId,
            nodeCode: node.nodeCode,
            scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
            expectedRevision: current.revision,
            branchReasonCodes: [reasonCode],
            inputRefs: semantic.inputRefs,
            outputRefs: semantic.outputRefs,
          })
        : await casCompleteSceneNodeState(tx, {
            caseId: input.caseId,
            nodeCode: node.nodeCode,
            scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
            expectedRevision: current.revision,
            status: 'COMPLETED',
            branchReasonCodes: [reasonCode],
            inputRefs: semantic.inputRefs,
            outputRefs: semantic.outputRefs,
          });
    if (!completed) throw familyHttpError('STALE_NODE_REVISION');

    if (route.nextNodeCode !== null) {
      const next: DigitalUseNodeManifestEntry =
        resolveDigitalUseRuntimeNode(route.nextNodeCode);
      if (next.stream !== 'FAMILY_ALLIANCE') {
        throw familyHttpError('SCENE_ROUTE_UNRESOLVED');
      }
      await materializeParallelNodes(
        tx,
        input,
        node.nodeCode,
        next,
        semantic.outputRefs,
        route.reasonCode
      );
    }

    if (semantic.selectedTargets !== undefined) {
      await materializeSelectedTargetNodes(tx, input, semantic.selectedTargets);
    }

    const targetIdentity = familyAllianceTargetIdentity(node);
    if (targetIdentity !== null) {
      await materializeSelectedTargetNodes(tx, input, [targetIdentity.targetCode]);
    }
    const selectionRevision = await getCurrentTargetSelectionRevision(
      tx,
      input.caseId
    );
    const entryMode = entryModeFor(node, current, initialA3000);

    await insertDigitalUseNodeCompletedEvent(tx, {
      familyId: input.familyId,
      caseId: input.caseId,
      actorAccountId: input.actor.accountId,
      scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
      nodeCode: node.nodeCode,
      nodeRevision: completed.revision,
      routeReasonCode: reasonCode,
      inputRefs: semantic.inputRefs,
      outputRefs: semantic.outputRefs,
      nextNodeCode: route.nextNodeCode,
      terminalCode: null,
    });
    await insertDigitalUseNodeCompletedAudit(tx, {
      familyId: input.familyId,
      caseId: input.caseId,
      actorAccountId: input.actor.accountId,
      scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
      nodeCode: node.nodeCode,
      nodeRevision: completed.revision,
      priorNodeRevision: current.revision,
      routeReasonCode: reasonCode,
      nextNodeCode: route.nextNodeCode,
      terminalCode: null,
      sourceNodeCode: node.sourceNodeCode,
      entryMode,
      ...(targetIdentity === null ? {} : { targetCode: targetIdentity.targetCode }),
      ...(selectionRevision === 0 ? {} : { selectionRevision }),
      ...(semantic.targetRow === undefined
        ? {}
        : { targetRevision: semantic.targetRow.revision }),
      inputRefs: semantic.inputRefs,
      outputRefs: semantic.outputRefs,
      idempotencyOutcome: 'EXECUTED',
    });

    // Final race gate. Case, formulation, Consent profile and feature policy
    // bases remain locked by owner seams; Safety/Compliance are re-read here.
    const finalCase = await lockSceneCase(tx, input.caseId);
    if (!finalCase) {
      throw familyHttpError('CASE_NOT_FOUND', 'Case not found');
    }
    assertDigitalUseCaseLifecycle(
      finalCase,
      node,
      input.expectedCaseVersion
    );
    const finalFormulation = await lockCurrentProblemFormulation(tx, input.caseId);
    if (
      !finalFormulation ||
      finalFormulation.id !== formulation.id ||
      finalFormulation.version !== formulation.version ||
      !await isUsableProblemFormulationExecutionBasis(tx, finalFormulation)
    ) {
      throw familyHttpError('PROBLEM_FORMULATION_REQUIRED');
    }
    await revalidateFamilyAllianceGates(tx, input.caseId, input.actor.personId, targetPersonId);
    await assertBoundAssessmentCompliance(tx, input);

    void compliance;
    return await currentSceneEnvelope(tx, input.caseId);
  } catch (error) {
    rethrowFamilyBusinessError(error);
  }
}
