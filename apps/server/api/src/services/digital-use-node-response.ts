/**
 * Slice 12 — canonical Digital Use node-response orchestration.
 *
 * One transaction shell owns authorization, idempotency, concurrency gates,
 * Safety/Compliance, node semantics, Slice 11 routing, Scene CAS/projection,
 * event/audit and (from T1216) the authoritative Problem Formulation handoff.
 */
import type pg from 'pg';
import { recheckDigitalUseProblemFormulation } from './problem-formulations.js';
import type { TokenPayload } from '../auth/session-token.js';
import { rethrowFeedbackFailure, settleOwnFeedback } from './digital-use-phone-contract.js';
import {
  assertOrdinaryProgressionAllowedRaw,
  casCompleteSceneNodeState,
  casInvalidateSceneNodeForRouteSupersession,
  casRecordSceneNodeProgress,
  rebindPendingTriageInputRefs,
  casRecompleteSceneNodeState,
  casReevaluateSceneNodeState,
  casReopenSceneNodeForRouteConvergence,
  ensureSceneNodeAvailable,
  getCaseById,
  getCurrentActivePhoneUseContract,
  getCurrentProblemFormulation,
  getLatestDigitalUseNodeCompletionRoute,
  getLatestSceneArtifact,
  getSceneNodeState,
  listSceneNodeStates,
  getScenePackageBinding,
  hashPayload,
  insertDigitalUseNodeCompletedAudit,
  insertDigitalUseNodeCompletedEvent,
  lockFamilyForPrimaryDecision,
  lockSceneCase,
  sampleDatabaseReleaseClock,
  validateSceneRefs,
  type SceneCaseRow,
  type SceneNodeStateRow,
  type StoredSceneRef,
} from '@xiaoshuyin/domain';
import {
  DIGITAL_USE_PACKAGE_VERSION,
  TIMELINE_REQUIRED_REASON,
  TIMELINE_REPAIRED_REASON,
  DIGITAL_USE_SCENE_CODE,
  evaluateIntegratedTriage,
  resolveDigitalUseRuntimeNode,
  routeDigitalUseTopology,
  type DigitalUseNodeManifestEntry,
  type DigitalUseRoutingResult,
} from '@xiaoshuyin/scenes/digital-use';
import {
  CompleteDigitalUseNodeAfterAdviceRequest,
  CompleteDigitalUseNodeRecheckRequest,
  type CompleteDigitalUseNodeAfterAdviceRequestType,
  type CompleteDigitalUseNodeRequestType,
  isProblemFormulationRecheckIntent,
  type DigitalUseSceneResponseType,
} from '@xiaoshuyin/contracts';
import { withDrizzleRlsTransaction, type SafetyDrizzleTx } from '../db/drizzle-tx.js';
import { withRlsTransaction } from '../db/tx.js';
import { isKnownAuthorizationDenial, requireFamilyAction } from '../authz.js';
import {
  runIdempotentCommandInTransaction,
  runPreparedIdempotentCommandInTransaction,
} from '../idempotency.js';
import { toHttpError } from '../plugins/error-handler.js';
import {
  assertBoundAssessmentCompliance,
  readDigitalUseRecheckSession,
  readDigitalUseRecheckSceneResponse,
  type DigitalUseRecheckAccess,
  evaluateA2001AfterAdviceEligibility,
  requireDigitalUseAssessmentTarget,
  currentSceneEnvelope,
  materializeRoutedSceneNode,
  resolveRequestedDigitalUseNode,
  exactIntakeQuestion,
  isIntakeQuestionNode,
  isRecoverableTriageProjection,
  openIntakePublication,
  runIntakePublicationTransaction,
  type A2001FirstAnswerAuthority,
  type DigitalUseActor,
  type IntakeQuestionConsumer,
  type UseIntakeQuestion,
} from './digital-use-assessment.js';
import {
  applyDigitalUseNodeSemantics,
  deriveRelationshipDecision,
  shouldPrepareProblemFormulationHandoff,
} from './digital-use-node-semantics.js';
import { loadIntegratedTriageEvidence } from './digital-use-triage-evidence.js';
import { buildOwnedDigitalUseRecheckCandidate,
  prepareDigitalUseProblemFormulationHandoff,
  prepareDigitalUseAfterAdviceReceipt,
  presentDigitalUseProblemFormulationInTransaction,
} from './digital-use-problem-formulation.js';
import type { PreparedPresentProblemFormulation } from './problem-formulations.js';
import {
  executeFamilyAllianceNodeInTransaction,
  pinAndAssertFamilyAllianceGates,
  revalidateFamilyAllianceGates,
} from './digital-use-family-alliance.js';
import {
  assertCurrentDigitalUseProblemFormulation,
  assertDigitalUseCaseLifecycle,
  canRefreshLegacySummary,
  assertRecordedDigitalUseSolutionStage,
} from './digital-use-case-lifecycle.js';
import {
  executeA5001ReviewInTransaction,
  prepareA5001ReviewFingerprintInTransaction,
  readA5001EntrySubject,
} from './digital-use-family-alliance-review.js';
import {
  executeA5002ReviewInTransaction,
  prepareA5002ReviewFingerprintInTransaction,
  readA5002EntrySubject,
} from './digital-use-phone-contract-review.js';
import {
  unavailableProductionProfessionalReviewContentProvider,
  readCurrentProfessionalReviewPresentation,
  type ProfessionalReviewContentProvider,
} from './digital-use-review-professional-content.js';

function nodeError(code: string, message?: string): Error & { statusCode: number; code: string } {
  const mapped = toHttpError(code, message);
  return Object.assign(new Error(mapped.message), {
    statusCode: mapped.statusCode,
    code: mapped.code,
  });
}

/** Translate only the existing explicitly known Core business denials to
 * the already supported Scene HTTP error contract. A genuine database,
 * lock/commit-unknown or infrastructure error remains an actual error. */
function rethrowRecheckKnownError(error:unknown):never {
  const code=typeof error==='object'&&error!==null&&'code' in error?error.code:undefined;
  switch(code){
    case 'PROBLEM_FORMULATION_STATE_CONFLICT':
    case 'PROBLEM_FORMULATION_DEPENDENCY_INVALID':
    case 'PROBLEM_FORMULATION_EVIDENCE_INVALID': throw nodeError('PROBLEM_FORMULATION_REQUIRED');
    case 'PROBLEM_FORMULATION_VERSION_CONFLICT': throw nodeError('STALE_CASE_VERSION');
    case 'CASE_CLOSED': throw nodeError('CASE_NOT_OPEN');
    default:
      if(typeof code==='string'&&[
        'UNAUTHENTICATED','CASE_NOT_FOUND','CASE_NOT_PRIMARY','CASE_NOT_OPEN','CASE_PHASE_CONFLICT',
        'STALE_CASE_VERSION','STALE_NODE_REVISION','STALE_SCENE_PACKAGE','SAFETY_HOLD_BLOCKED',
        'COMPLIANCE_BLOCKED','CONSENT_BLOCKED','IDEMPOTENCY_PAYLOAD_MISMATCH','SCENE_RESPONSE_INVALID',
        'PROBLEM_FORMULATION_REQUIRED',
      ].includes(code))throw nodeError(code);
      throw error;
  }
}

function rethrowKnownBusinessError(error: unknown): never {
  const code =
    typeof error === 'object' && error !== null
      ? (error as { code?: unknown }).code
      : undefined;
  if (typeof code === 'string') {
    const mapped = toHttpError(code);
    if (mapped.statusCode < 500) throw nodeError(code);
  }
  throw error;
}

export interface CompleteDigitalUseNodeInput extends CompleteDigitalUseNodeRequestType {
  readonly actor: DigitalUseActor;
  readonly familyId: string;
  readonly caseId: string;
  readonly nodeCode: string;
  readonly idempotencyKey: string;
  readonly requestEvidence?: {
    readonly clientIp: string | null;
    readonly userAgent: string | null;
    readonly pepper: string;
  };
}

export interface A1001CompletionSource {
  readonly familyId: string;
  readonly caseId: string;
  readonly actorAccountId: string;
  readonly targetPersonId: string;
  readonly eventId: string;
  readonly scenePackageVersion: typeof DIGITAL_USE_PACKAGE_VERSION;
  readonly nodeRevision: number;
  readonly outputRefs: readonly StoredSceneRef[];
}

type PublishA1001Completion = (source: A1001CompletionSource) => Promise<void>;

export function assertNodeCasePreconditions(
  caseRow: Pick<SceneCaseRow, 'status' | 'phase' | 'is_primary' | 'version'>,
  node: Pick<DigitalUseNodeManifestEntry, 'nodeCode' | 'stream'>,
  expectedCaseVersion: number
): void {
  try {
    assertDigitalUseCaseLifecycle(caseRow, node, expectedCaseVersion);
  } catch (error) {
    rethrowKnownBusinessError(error);
  }
}

const INTEGRATED_TRIAGE_INSUFFICIENT_REASON = 'INTEGRATED_TRIAGE_INSUFFICIENT';
const NORMAL_TRIAGE_OUTCOMES = new Set<string>([
  '01005',
  '01006',
  'A2001',
  'A2002',
  'A2003',
]);

function isHeldIntegratedTriageNode(node: SceneNodeStateRow): boolean {
  return (
    (node.node_code === '01002' || node.node_code === '01003') &&
    node.status === 'IN_PROGRESS' &&
    node.branch_reason_codes.includes(INTEGRATED_TRIAGE_INSUFFICIENT_REASON)
  );
}

/**
 * R1 — the only authorized post-completion A1001 re-entry.
 *
 * A1001 is ROUTED-only and has no manifest re-entry refs. It may be re-answered
 * after completion only while the server simultaneously proves:
 *   1. an Integrated Triage node is canonically held as INSUFFICIENT, and
 *   2. the deterministic evaluator's correction target is A1001.
 *
 * No client assertion or generic EXPANDED re-entry semantics can authorize it.
 */
async function isA1001CorrectionAuthorizedByInsufficientRecovery(
  tx: pg.PoolClient,
  caseId: string
): Promise<boolean> {
  const states = await listSceneNodeStates(tx, caseId);
  if (!states.some(isHeldIntegratedTriageNode)) return false;
  const triage = evaluateIntegratedTriage(
    await loadIntegratedTriageEvidence(tx, caseId)
  );
  return (
    triage.outcome === 'INSUFFICIENT' &&
    triage.correctionTargetNodeCode === 'A1001'
  );
}

async function heldIntegratedTriageNode(
  tx: pg.PoolClient,
  caseId: string
): Promise<SceneNodeStateRow | null> {
  const states = await listSceneNodeStates(tx, caseId);
  return (
    states
      .filter(isHeldIntegratedTriageNode)
      .sort((left, right) => left.node_code.localeCompare(right.node_code))[0] ??
    null
  );
}

/**
 * Recompute the same deterministic Integrated Triage after an authorized
 * A1001 correction and leave the INSUFFICIENT HOLD only when the new
 * authoritative Evidence snapshot proves a normal outcome.
 */
async function advanceHeldIntegratedTriageAfterCorrection(
  tx: pg.PoolClient,
  input: CompleteDigitalUseNodeInput
): Promise<void> {
  const held = await heldIntegratedTriageNode(tx, input.caseId);
  if (!held) return;

  const triage = evaluateIntegratedTriage(
    await loadIntegratedTriageEvidence(tx, input.caseId)
  );
  if (!NORMAL_TRIAGE_OUTCOMES.has(triage.outcome)) return;
  if (triage.outcome === 'A2003') {
    throw nodeError(
      'SCENE_ROUTE_BLOCKED',
      'A2003_REQUIRES_PROBLEM_FORMULATION_HANDOFF'
    );
  }

  const route = requireResolvedRoute(
    routeDigitalUseTopology({
      sceneCode: DIGITAL_USE_SCENE_CODE,
      packageVersion: DIGITAL_USE_PACKAGE_VERSION,
      currentNodeCode: held.node_code,
      conditions: triage.conditions,
      evidenceBasis: [
        'FUNCTIONAL_IMPACT',
        'SLEEP',
        'REAL_WORLD_ACTIVITY_DISPLACEMENT',
        'EMOTION',
        'FAMILY_RELATIONSHIP_OR_CONFLICT',
      ],
    })
  );

  const completed = await casCompleteSceneNodeState(tx, {
    caseId: input.caseId,
    nodeCode: held.node_code,
    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
    expectedRevision: held.revision,
    status: 'COMPLETED',
    branchReasonCodes: [triage.reasonCode],
    inputRefs: held.input_refs,
    outputRefs: held.output_refs,
  });
  if (!completed) throw nodeError('STALE_NODE_REVISION');

  const nextNodeCode = route.kind === 'NODE' ? route.nextNodeCode : null;
  const terminalCode = route.kind === 'TERMINAL' ? route.terminalCode : null;

  await convergeSupersededTriageRoute(tx, {
    caseId: input.caseId,
    sourceNodeCode: held.node_code,
    newNextNodeCode: nextNodeCode,
    branchReasonCode: triage.reasonCode,
    nextInputRefs: held.output_refs,
  });

  if (route.kind === 'NODE') {
    await ensureSceneNodeAvailable(tx, {
      familyId: input.familyId,
      caseId: input.caseId,
      scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
      nodeCode: route.nextNodeCode,
      sourceNodeCode: resolveDigitalUseRuntimeNode(route.nextNodeCode)
        .sourceNodeCode,
      branchReasonCodes: [triage.reasonCode],
      inputRefs: held.output_refs,
    });
  }

  await insertDigitalUseNodeCompletedEvent(tx, {
    familyId: input.familyId,
    caseId: input.caseId,
    actorAccountId: input.actor.accountId,
    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
    nodeCode: held.node_code,
    nodeRevision: completed.revision,
    routeReasonCode: triage.reasonCode,
    inputRefs: held.input_refs,
    outputRefs: held.output_refs,
    nextNodeCode,
    terminalCode,
  });
  await insertDigitalUseNodeCompletedAudit(tx, {
    familyId: input.familyId,
    caseId: input.caseId,
    actorAccountId: input.actor.accountId,
    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
    nodeCode: held.node_code,
    nodeRevision: completed.revision,
    routeReasonCode: triage.reasonCode,
    nextNodeCode,
    terminalCode,
  });
}

/** A previously answered intake question can be held or reopened while its
 * projection is no longer COMPLETED/BLOCKED. The durable same-package event,
 * newer exact row revision and actual held/reopened state distinguish this from
 * a first answer. This does not enlarge the original reevaluation CAS. */
async function isHistoricalTriageContinuation(tx:pg.PoolClient, current:SceneNodeStateRow):Promise<boolean> {
  if(!isIntakeQuestionNode(current.node_code)||current.scene_package_version!==DIGITAL_USE_PACKAGE_VERSION||
    (current.status!=='AVAILABLE'&&!(current.status==='IN_PROGRESS'&&current.branch_reason_codes.includes(INTEGRATED_TRIAGE_INSUFFICIENT_REASON))))return false;
  const prior=await getLatestDigitalUseNodeCompletionRoute(tx,current.case_id,current.node_code,DIGITAL_USE_PACKAGE_VERSION);
  return !!prior&&prior.nodeRevision<current.revision;
}

/** The old owner PRESENT is not a new handoff after a Case has moved past
 * ASSESSMENT. An already established A2003 projection may be re-entered for
 * re-assessment only against the actual old owner formulation in NEEDS_REVIEW.
 * This path never resolves the review, creates a formulation, changes phase,
 * or treats its old conclusion as execution authority. Family/Case are locked. */
async function hasExistingA2003ReviewBasis(tx:pg.PoolClient,input:Pick<CompleteDigitalUseNodeInput,'caseId'|'familyId'>):Promise<boolean>{
  const currentCase=await getCaseById(tx,input.caseId);
  if(!currentCase||currentCase.family_id!==input.familyId||currentCase.phase==='ASSESSMENT')return false;
  const former=await getSceneNodeState(tx,input.caseId,'A2003');
  if(!former||former.scene_package_version!==DIGITAL_USE_PACKAGE_VERSION)return false;
  const owner=await getCurrentProblemFormulation(tx,input.caseId);
  return !!owner&&owner.family_id===input.familyId&&owner.case_id===input.caseId&&owner.review_state==='NEEDS_REVIEW';
}

/**
 * 01002 and 01003 are successive questions, but both feed the decision made
 * after 01003. A correction leaving the first edge unchanged still changes
 * the inputs of the second edge. Do not resubmit 01003 or invent an answer.
 * Family/Case and command guards are held by the original 01002 transaction.
 */
async function refreshExistingRelationshipDecision(
  tx: pg.PoolClient, input: CompleteDigitalUseNodeInput, targetPersonId: string,
  inputRefs: readonly StoredSceneRef[],
): Promise<void> {
  const current = await getSceneNodeState(tx, input.caseId, '01003', true);
  if (!current || current.scene_package_version !== DIGITAL_USE_PACKAGE_VERSION) return;
  const prior = await getLatestDigitalUseNodeCompletionRoute(tx, input.caseId, '01003',DIGITAL_USE_PACKAGE_VERSION);
  if (!prior || (!isRecoverableTriageProjection('01003', current.status) && !await isHistoricalTriageContinuation(tx,current))) return;
  const semantic = await deriveRelationshipDecision({tx,caseId:input.caseId,targetPersonId,currentInputRefs:inputRefs});
  await assertSemanticRefs(tx, input, semantic);
  const route = semantic.progression === 'ROUTE'
    ? routeSemantic(resolveDigitalUseRuntimeNode('01003'), semantic) : undefined;
  const next = route?.kind === 'NODE' ? route.nextNodeCode : null;
  // A new A2003 transition requires the existing PRESENT owner/approval
  // transaction. Never mint a formulation or open its destination here.
  if (next === 'A2003' && (prior.nextNodeCode !== next || current.status !== 'COMPLETED') && !await hasExistingA2003ReviewBasis(tx,input)) {
    await convergeSupersededTriageRoute(tx, {caseId:input.caseId,sourceNodeCode:'01003',
      newNextNodeCode:null,branchReasonCode:'INTEGRATED_TRIAGE_INSUFFICIENT',nextInputRefs:inputRefs});
    if (current.status !== 'AVAILABLE') {
      const fields={caseId:input.caseId,nodeCode:'01003',scenePackageVersion:DIGITAL_USE_PACKAGE_VERSION,expectedRevision:current.revision,branchReasonCodes:['INTEGRATED_TRIAGE_INSUFFICIENT'],inputRefs,outputRefs:semantic.outputRefs};
      const held = isRecoverableTriageProjection('01003',current.status)?await casReevaluateSceneNodeState(tx,{...fields,status:'IN_PROGRESS'}):await casRecordSceneNodeProgress(tx,fields);
      if (!held) throw nodeError('STALE_NODE_REVISION');
    }
    return;
  }
  const reason = route?.reasonCode ?? semantic.blockReasonCode ?? semantic.holdReasonCode;
  if (!reason) throw nodeError('SCENE_ROUTE_UNRESOLVED');
  const status = route ? 'COMPLETED' : semantic.progression === 'BLOCKED' ? 'BLOCKED' : 'IN_PROGRESS';
  const fields = {caseId:input.caseId,nodeCode:'01003',scenePackageVersion:DIGITAL_USE_PACKAGE_VERSION,
    expectedRevision:current.revision,branchReasonCodes:[reason],inputRefs,outputRefs:semantic.outputRefs};
  const updated = current.status === 'AVAILABLE'||current.status === 'IN_PROGRESS'
    ? (status === 'IN_PROGRESS' ? await casRecordSceneNodeProgress(tx,fields) : await casCompleteSceneNodeState(tx,{...fields,status}))
    : await casReevaluateSceneNodeState(tx,{...fields,status});
  if (!updated) throw nodeError('STALE_NODE_REVISION');
  await convergeSupersededTriageRoute(tx,{caseId:input.caseId,sourceNodeCode:'01003',newNextNodeCode:next,
    branchReasonCode:reason,nextInputRefs:nextInputRefs(semantic)});
  if (next && (next !== prior.nextNodeCode || current.status !== 'COMPLETED')) {
    await materializeRoutedSceneNode(tx,{familyId:input.familyId,caseId:input.caseId,
      scenePackageVersion:DIGITAL_USE_PACKAGE_VERSION,nodeCode:next,predecessorNodeCode:'01003',
      targetSourceNodeCode:resolveDigitalUseRuntimeNode(next).sourceNodeCode,reasonCode:reason,inputRefs:nextInputRefs(semantic)});
  }
  const receipt = {familyId:input.familyId,caseId:input.caseId,actorAccountId:input.actor.accountId,
    scenePackageVersion:DIGITAL_USE_PACKAGE_VERSION,nodeCode:'01003',nodeRevision:updated.revision,
    routeReasonCode:reason,nextNodeCode:next,terminalCode:route?.kind==='TERMINAL'?route.terminalCode:null};
  await insertDigitalUseNodeCompletedEvent(tx,{...receipt,inputRefs,outputRefs:semantic.outputRefs});
  await insertDigitalUseNodeCompletedAudit(tx,receipt);
}

function manifestDescendants(nodeCode: string): ReadonlySet<string> {
  const visited = new Set<string>();
  const pending = [nodeCode];
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (visited.has(current)) continue;
    visited.add(current);
    const node = resolveDigitalUseRuntimeNode(current);
    for (const edge of node.allowedNext) {
      if (edge.kind === 'NODE' && !visited.has(edge.targetNodeCode)) {
        pending.push(edge.targetNodeCode);
      }
    }
    for (const parallelNodeCode of node.canRunInParallelWith as readonly string[]) {
      if (!visited.has(parallelNodeCode)) pending.push(parallelNodeCode);
    }
  }
  return visited;
}

async function convergeSupersededTriageRoute(
  tx: pg.PoolClient,
  input: {
    caseId: string;
    sourceNodeCode: string;
    newNextNodeCode: string | null;
    branchReasonCode: string;
    nextInputRefs: readonly StoredSceneRef[];
  }
): Promise<void> {
  const prior = await getLatestDigitalUseNodeCompletionRoute(
    tx,
    input.caseId,
    input.sourceNodeCode, DIGITAL_USE_PACKAGE_VERSION
  );
  const oldNext = prior?.nextNodeCode ?? null;
  if (oldNext !== null && oldNext !== input.newNextNodeCode) {
    const descendants = manifestDescendants(oldNext);
    const states = await listSceneNodeStates(tx, input.caseId);
    for (const state of states) {
      if (!descendants.has(state.node_code)) continue;
      if (state.node_code === input.newNextNodeCode) continue;
      if (state.status === 'SKIPPED') continue;
      const invalidated = await casInvalidateSceneNodeForRouteSupersession(tx, {
        caseId: input.caseId,
        nodeCode: state.node_code,
        scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
        expectedRevision: state.revision,
      });
      if (!invalidated) throw nodeError('STALE_NODE_REVISION');
    }
  }

  if (input.newNextNodeCode === null) return;
  const next = resolveDigitalUseRuntimeNode(input.newNextNodeCode);
  const existing = await getSceneNodeState(tx, input.caseId, next.nodeCode, true);
  if (existing && oldNext===next.nodeCode && ['01002','01003'].includes(input.sourceNodeCode)
      && (existing.status==='AVAILABLE' || existing.status==='IN_PROGRESS')) {
    await rebindPendingTriageInputRefs(tx,{caseId:input.caseId,nodeCode:next.nodeCode,scenePackageVersion:DIGITAL_USE_PACKAGE_VERSION,
      revision:existing.revision,inputRefs:input.nextInputRefs});
  }
  if (existing && (existing.status === 'SKIPPED' || existing.status === 'BLOCKED')) {
    const reopened = await casReopenSceneNodeForRouteConvergence(tx, {
      caseId: input.caseId,
      nodeCode: next.nodeCode,
      scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
      expectedRevision: existing.revision,
      branchReasonCodes: [input.branchReasonCode],
      inputRefs: input.nextInputRefs,
    });
    if (!reopened) throw nodeError('STALE_NODE_REVISION');
  }
}

export type ResolvedRoute =
  | { readonly kind: 'NODE'; readonly reasonCode: string; readonly nextNodeCode: string }
  | { readonly kind: 'TERMINAL'; readonly reasonCode: string; readonly terminalCode: string };

export function requireResolvedRoute(result: DigitalUseRoutingResult): ResolvedRoute {
  if (result.kind === 'NODE_ROUTE') {
    return {
      kind: 'NODE',
      reasonCode: result.reasonCode,
      nextNodeCode: result.nextNodeCode,
    };
  }
  if (result.kind === 'TERMINAL_ROUTE') {
    return {
      kind: 'TERMINAL',
      reasonCode: result.reasonCode,
      terminalCode: result.terminalCode,
    };
  }
  if (result.kind === 'UNKNOWN') {
    throw nodeError('SCENE_ROUTE_UNRESOLVED', result.code);
  }
  throw nodeError('SCENE_ROUTE_BLOCKED', result.code);
}

async function isLegacySummaryRefresh(
  tx: pg.PoolClient,
  current: SceneNodeStateRow,
  actorPersonId: string
): Promise<boolean> {
  if (current.node_code !== 'A2010' || current.status !== 'COMPLETED') return false;
  const previous = await getLatestSceneArtifact(tx, current.case_id, 'SOLUTION_SUMMARY');
  return canRefreshLegacySummary(current, previous, actorPersonId);
}

async function reopenHistoricalTimeline(
  tx: pg.PoolClient,
  summary: SceneNodeStateRow
): Promise<void> {
  const timeline = await getSceneNodeState(tx, summary.case_id, 'A2007', true);
  if (!timeline) throw nodeError('SCENE_NODE_UNREACHABLE');
  if (
    (timeline.status === 'AVAILABLE' || timeline.status === 'IN_PROGRESS') &&
    timeline.branch_reason_codes.includes(TIMELINE_REQUIRED_REASON)
  ) return;
  const sharedTimeline = summary.input_refs.find((ref) =>
    ref.type === 'SCENE_ARTIFACT' &&
    timeline.output_refs.some((output) => output.type === 'SCENE_ARTIFACT' && output.id === ref.id)
  );
  if (timeline.status !== 'COMPLETED' || sharedTimeline === undefined) {
    throw nodeError('SCENE_NODE_UNREACHABLE');
  }
  // A2010 has just verified the exact A2007 artifact is unusable. The repair
  // advances the existing projection while retaining its artifact and events.
  const reopened = await casReevaluateSceneNodeState(tx, {
    caseId: summary.case_id,
    nodeCode: 'A2007',
    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
    expectedRevision: timeline.revision,
    status: 'IN_PROGRESS',
    branchReasonCodes: [TIMELINE_REQUIRED_REASON],
    inputRefs: timeline.input_refs,
    outputRefs: [],
  });
  if (!reopened) throw nodeError('STALE_NODE_REVISION');
}

function nextInputRefs(
  semantic: Awaited<ReturnType<typeof applyDigitalUseNodeSemantics>>
): readonly StoredSceneRef[] {
  return semantic.nextInputRefs ?? semantic.outputRefs;
}

function parseContinueAfterAdviceInstruction(
  input: CompleteDigitalUseNodeInput
): CompleteDigitalUseNodeAfterAdviceRequestType | undefined {
  if (input.response['action'] !== 'CONTINUE_AFTER_ADVICE') return undefined;
  if (input.nodeCode !== 'A2001') throw nodeError('SCENE_RESPONSE_INVALID');
  const candidate = {
    targetPersonId: input.targetPersonId,
    expectedCaseVersion: input.expectedCaseVersion,
    expectedNodeRevision: input.expectedNodeRevision,
    ...(input.expectedScenePackageVersion === undefined
      ? {}
      : { expectedScenePackageVersion: input.expectedScenePackageVersion }),
    ...(input.expectedSelectionRevision === undefined
      ? {}
      : { expectedSelectionRevision: input.expectedSelectionRevision }),
    ...(input.expectedTargetRevision === undefined
      ? {}
      : { expectedTargetRevision: input.expectedTargetRevision }),
    ...(input.expectedIntakePublicationRef === undefined
      ? {}
      : { expectedIntakePublicationRef: input.expectedIntakePublicationRef }),
    response: input.response,
  };
  const parsed = CompleteDigitalUseNodeAfterAdviceRequest.safeParse(candidate);
  if (!parsed.success) throw nodeError('SCENE_RESPONSE_INVALID');
  return parsed.data;
}

async function authorizeDigitalUseNodeResponse(
  tx: pg.PoolClient,
  input: Pick<CompleteDigitalUseNodeInput,'actor'|'familyId'|'caseId'>
): Promise<void> {
  try {
    await requireFamilyAction(tx, {
      accountId: input.actor.accountId,
      personId: input.actor.personId,
      familyId: input.familyId,
      caseId: input.caseId,
      action: 'CASE_RESPOND_ASSESSMENT_SCENE',
      purpose: 'FAMILY_MANAGEMENT',
      resource: { type: 'CASE', familyId: input.familyId, caseId: input.caseId },
    });
  } catch (error) {
    if (!isKnownAuthorizationDenial(error)) throw error;
    throw nodeError('CASE_NOT_FOUND', 'Case not found');
  }
}

async function assertAfterAdviceSettlement(
  tx: pg.PoolClient,
  input: CompleteDigitalUseNodeInput,
  targetPersonId: string
): Promise<void> {
  // The outer key is serialized; the exact 008 receipt takes its own key
  // before Family/Case and mutable subject locks. For a fresh command these
  // locks and both receipts are already part of this very transaction.
  const verifyEvidence = await prepareDigitalUseAfterAdviceReceipt(tx, {
    actor: input.actor, familyId: input.familyId, caseId: input.caseId,
    nodeCode: input.nodeCode, expectedCaseVersion: input.expectedCaseVersion,
    outerIdempotencyKey: input.idempotencyKey, targetPersonId,
  });
  const binding = await getScenePackageBinding(tx, input.caseId);
  if (binding !== DIGITAL_USE_PACKAGE_VERSION) throw nodeError('STALE_SCENE_PACKAGE');
  await authorizeDigitalUseNodeResponse(tx, input);
  await assertOrdinaryProgressionAllowedRaw(tx, { caseId: input.caseId });
  const until = await assertBoundAssessmentCompliance(tx, { ...input, targetPersonId });
  const { releaseAt: basisAt } = await sampleDatabaseReleaseClock(tx);
  if (until !== null && until <= basisAt) throw nodeError('COMPLIANCE_BLOCKED');
  const evidenceUntil = await verifyEvidence(basisAt);
  // All authority/receipt queries have returned under the transaction locks.
  // This is the final database action before COMMIT, so an expiry during
  // those queries cannot be hidden by the earlier consistent basis clock.
  const { releaseAt } = await sampleDatabaseReleaseClock(tx);
  if ((until !== null && until <= releaseAt) ||
      (evidenceUntil !== null && evidenceUntil <= releaseAt)) {
    throw nodeError('COMPLIANCE_BLOCKED');
  }
}

async function readHandoffPreconditions(
  tx: pg.PoolClient,
  input: CompleteDigitalUseNodeInput,
  node: DigitalUseNodeManifestEntry,
  lockNode = false
): Promise<SceneNodeStateRow> {
  const caseRow = await getCaseById(tx, input.caseId);
  if (!caseRow) throw nodeError('CASE_NOT_FOUND', 'Case not found');
  assertNodeCasePreconditions(caseRow, node, input.expectedCaseVersion);
  await assertOrdinaryProgressionAllowedRaw(tx, { caseId: input.caseId });
  await assertBoundAssessmentCompliance(tx, input);

  const binding = await getScenePackageBinding(tx, input.caseId);
  if (binding === null) throw nodeError('SCENE_NODE_UNREACHABLE');
  if (binding !== DIGITAL_USE_PACKAGE_VERSION) throw nodeError('STALE_SCENE_PACKAGE');

  const current = await getSceneNodeState(tx, input.caseId, node.nodeCode, lockNode);
  if (!current) throw nodeError('SCENE_NODE_UNREACHABLE');
  if (current.scene_package_version !== DIGITAL_USE_PACKAGE_VERSION) {
    throw nodeError('STALE_SCENE_PACKAGE');
  }
  if (current.revision !== input.expectedNodeRevision) {
    throw nodeError('STALE_NODE_REVISION');
  }
  if (
    current.status !== 'AVAILABLE' &&
    current.status !== 'IN_PROGRESS' &&
    !isRecoverableTriageProjection(node.nodeCode, current.status)
  ) {
    throw nodeError('SCENE_NODE_UNREACHABLE');
  }
  return current;
}

async function applySemanticForCurrentNode(
  tx: pg.PoolClient,
  input: CompleteDigitalUseNodeInput,
  node: DigitalUseNodeManifestEntry,
  current: SceneNodeStateRow
) {
  try {
    return await applyDigitalUseNodeSemantics({
      tx,
      actor: input.actor,
      familyId: input.familyId,
      caseId: input.caseId,
      targetPersonId: await requireDigitalUseAssessmentTarget(tx, input.caseId, input.targetPersonId),
      nodeCode: node.nodeCode,
      response: input.response,
      currentInputRefs: current.input_refs,
      ...(input.requestEvidence === undefined
        ? {}
        : { requestEvidence: input.requestEvidence }),
    });
  } catch (error) {
    rethrowKnownBusinessError(error);
  }
}

async function assertSemanticRefs(
  tx: pg.PoolClient,
  input: CompleteDigitalUseNodeInput,
  semantic: Awaited<ReturnType<typeof applyDigitalUseNodeSemantics>>
): Promise<void> {
  if (
    !(await validateSceneRefs(tx, {
      familyId: input.familyId,
      caseId: input.caseId,
      refs: [...semantic.inputRefs, ...semantic.outputRefs],
    }))
  ) {
    throw nodeError('SCENE_RESPONSE_INVALID', 'Scene refs are outside the authorized Case');
  }
}

function routeSemantic(
  node: DigitalUseNodeManifestEntry,
  semantic: Awaited<ReturnType<typeof applyDigitalUseNodeSemantics>>
): ResolvedRoute {
  return requireResolvedRoute(
    routeDigitalUseTopology({
      sceneCode: DIGITAL_USE_SCENE_CODE,
      packageVersion: DIGITAL_USE_PACKAGE_VERSION,
      currentNodeCode: node.nodeCode,
      conditions: semantic.conditions,
      ...(semantic.evidenceBasis === undefined
        ? {}
        : { evidenceBasis: semantic.evidenceBasis }),
    })
  );
}

async function recordBlockedHandoffCandidate(
  tx: pg.PoolClient,
  input: CompleteDigitalUseNodeInput,
  node: DigitalUseNodeManifestEntry,
  semantic: Awaited<ReturnType<typeof applyDigitalUseNodeSemantics>>,
  reasonCode: string
): Promise<DigitalUseSceneResponseType> {
  // No Slice 8 owner call occurred. Acquire the canonical Family -> Case ->
  // Scene locks now, then revalidate every mutable precondition before
  // materializing the fail-closed Scene result.
  if (!(await lockFamilyForPrimaryDecision(tx, input.familyId))) {
    throw nodeError('CASE_NOT_FOUND', 'Case not found');
  }
  const caseRow = await lockSceneCase(tx, input.caseId);
  if (!caseRow) throw nodeError('CASE_NOT_FOUND', 'Case not found');
  assertNodeCasePreconditions(caseRow, node, input.expectedCaseVersion);
  await assertOrdinaryProgressionAllowedRaw(tx, { caseId: input.caseId });
  await assertBoundAssessmentCompliance(tx, input);

  const current = await getSceneNodeState(tx, input.caseId, node.nodeCode, true);
  if (
    !current ||
    current.scene_package_version !== DIGITAL_USE_PACKAGE_VERSION ||
    current.revision !== input.expectedNodeRevision ||
    (current.status !== 'AVAILABLE' &&
      current.status !== 'IN_PROGRESS' &&
      !isRecoverableTriageProjection(node.nodeCode, current.status))
  ) {
    throw nodeError('STALE_NODE_REVISION');
  }

  const blocked = isRecoverableTriageProjection(node.nodeCode, current.status)
    ? await casReevaluateSceneNodeState(tx, {
        caseId: input.caseId,
        nodeCode: node.nodeCode,
        scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
        expectedRevision: input.expectedNodeRevision,
        status: 'BLOCKED',
        branchReasonCodes: [reasonCode],
        inputRefs: semantic.inputRefs,
        outputRefs: semantic.outputRefs,
      })
    : await casCompleteSceneNodeState(tx, {
    caseId: input.caseId,
    nodeCode: node.nodeCode,
    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
    expectedRevision: input.expectedNodeRevision,
    status: 'BLOCKED',
    branchReasonCodes: [reasonCode],
    inputRefs: semantic.inputRefs,
    outputRefs: semantic.outputRefs,
  });
  if (!blocked) throw nodeError('STALE_NODE_REVISION');

  await insertDigitalUseNodeCompletedEvent(tx, {
    familyId: input.familyId,
    caseId: input.caseId,
    actorAccountId: input.actor.accountId,
    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
    nodeCode: node.nodeCode,
    nodeRevision: blocked.revision,
    routeReasonCode: reasonCode,
    inputRefs: semantic.inputRefs,
    outputRefs: semantic.outputRefs,
    nextNodeCode: null,
    terminalCode: null,
  });
  await insertDigitalUseNodeCompletedAudit(tx, {
    familyId: input.familyId,
    caseId: input.caseId,
    actorAccountId: input.actor.accountId,
    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
    nodeCode: node.nodeCode,
    nodeRevision: blocked.revision,
    routeReasonCode: reasonCode,
    nextNodeCode: null,
    terminalCode: null,
  });
  return currentSceneEnvelope(tx, input.caseId);
}

async function executeProblemFormulationHandoffPath(
  tx: pg.PoolClient,
  input: CompleteDigitalUseNodeInput,
  node: DigitalUseNodeManifestEntry,
  prepared?: PreparedPresentProblemFormulation,
  afterAdviceRequest?: CompleteDigitalUseNodeAfterAdviceRequestType
): Promise<DigitalUseSceneResponseType> {
  let current: SceneNodeStateRow;
  let semanticInput: CompleteDigitalUseNodeInput = input;
  if (afterAdviceRequest) {
    if (node.nodeCode !== 'A2001') throw nodeError('SCENE_RESPONSE_INVALID');
    // 008 serializes PRESENT idempotency before locking Family, Case and current
    // formulation. Preserve that order before taking any Scene node lock.
    const owner = await prepareDigitalUseProblemFormulationHandoff(tx, {
      actor: input.actor, familyId: input.familyId, caseId: input.caseId,
      nodeCode: node.nodeCode, expectedCaseVersion: input.expectedCaseVersion,
      outerIdempotencyKey: input.idempotencyKey,
    });
    const lockedCase = await lockSceneCase(tx, input.caseId);
    if (!lockedCase) throw nodeError('CASE_NOT_FOUND', 'Case not found');
    if (lockedCase.family_id !== input.familyId) {
      throw nodeError('CASE_NOT_FOUND', 'Case not found');
    }
    if (lockedCase.version !== input.expectedCaseVersion) {
      throw nodeError('STALE_CASE_VERSION');
    }
    const lockedA2001 = await getSceneNodeState(tx, input.caseId, node.nodeCode, true);
    if (!lockedA2001) throw nodeError('SCENE_NODE_UNREACHABLE');
    if (lockedA2001.scene_package_version !== DIGITAL_USE_PACKAGE_VERSION) {
      throw nodeError('STALE_SCENE_PACKAGE');
    }
    if (lockedA2001.revision !== input.expectedNodeRevision) {
      throw nodeError('STALE_NODE_REVISION');
    }
    const lockedA1000 = await getSceneNodeState(tx, input.caseId, 'A1000', true);
    if (!lockedA1000) throw nodeError('SCENE_NODE_UNREACHABLE');
    if (lockedA1000.scene_package_version !== DIGITAL_USE_PACKAGE_VERSION) {
      throw nodeError('STALE_SCENE_PACKAGE');
    }
    if (lockedA1000.revision !== afterAdviceRequest.response.expectedAdviceRevision) {
      throw nodeError('STALE_NODE_REVISION');
    }
    const eligibility = await evaluateA2001AfterAdviceEligibility(tx, {
      actor: input.actor,
      familyId: input.familyId,
      caseId: input.caseId,
      targetPersonId: input.targetPersonId,
    });
    if (eligibility.status !== 'AVAILABLE') throw nodeError('SCENE_NODE_UNREACHABLE');
    if (eligibility.caseVersion !== lockedCase.version) {
      throw nodeError('STALE_CASE_VERSION');
    }
    if (
      eligibility.a2001NodeRevision !== input.expectedNodeRevision ||
      lockedA2001.revision !== eligibility.a2001NodeRevision
    ) {
      throw nodeError('STALE_NODE_REVISION');
    }
    if (
      eligibility.a1000NodeRevision !== afterAdviceRequest.response.expectedAdviceRevision ||
      lockedA1000.revision !== eligibility.a1000NodeRevision
    ) {
      throw nodeError('STALE_NODE_REVISION');
    }
    // Pin the actual candidate supplied to the sole writer, not just its preview.
    prepared = { present: content => {
      const messages = content.evidenceRefs.filter(ref => ref.type === 'DIALOGUE_MESSAGE');
      const has = (refs: typeof content.evidenceRefs, type: string, id: string) =>
        refs.some(ref => ref.type === type && ref.id === id);
      if (messages.length !== 1 || messages[0]?.id !== eligibility.originalMessageId ||
          !has(content.primaryProblem.evidenceRefs, 'DIALOGUE_MESSAGE', eligibility.originalMessageId) ||
          !eligibility.originalInputRefs.every(ref => has(content.evidenceRefs, ref.type, ref.id))) {
        throw nodeError('SCENE_NODE_UNREACHABLE');
      }
      return owner.present(content);
    } };
    current = lockedA2001;
    semanticInput = { ...input, response: { choice: 'CONTINUE_DIGITAL_USE' } };
  } else {
    current = await readHandoffPreconditions(tx, input, node);
  }
  const semantic = await applySemanticForCurrentNode(tx, semanticInput, node, current);
  await assertSemanticRefs(tx, input, semantic);

  if (semantic.progression !== undefined && semantic.progression !== 'ROUTE') {
    // The read-only preview was invalidated by current Evidence before the
    // actual semantics ran. Roll back this attempt instead of choosing a stale
    // handoff outcome.
    throw nodeError('STALE_NODE_REVISION');
  }

  const route = routeSemantic(node, semantic);
  if (route.kind !== 'NODE') {
    throw nodeError('SCENE_ROUTE_UNRESOLVED', 'Handoff preview no longer matches route');
  }
  const routedNext = resolveDigitalUseRuntimeNode(route.nextNodeCode);
  // The actual handoff decision is bound to Slice 11 manifest phase metadata,
  // never numeric adjacency or a hard-coded A2003 target.
  if (routedNext.phase !== 'PROBLEM_FORMULATION') {
    throw nodeError('SCENE_ROUTE_UNRESOLVED', 'Handoff preview no longer matches manifest phase');
  }

  const handoff = await presentDigitalUseProblemFormulationInTransaction(tx, {
    actor: input.actor,
    familyId: input.familyId,
    caseId: input.caseId,
    nodeCode: node.nodeCode,
    expectedCaseVersion: input.expectedCaseVersion,
    outerIdempotencyKey: input.idempotencyKey,
  }, prepared);

  if (handoff.kind === 'UNAVAILABLE') {
    if (afterAdviceRequest) throw nodeError('SCENE_NODE_UNREACHABLE');
    return recordBlockedHandoffCandidate(
      tx,
      input,
      node,
      semantic,
      handoff.reasonCode
    );
  }

  // Slice 8 has now acquired Family -> Case itself and moved only to
  // PROBLEM_FORMULATION. Re-read the Scene node under its lock; if a concurrent
  // writer changed revision before the owner lock converged, the whole outer
  // transaction (including formulation/event/idempotency) rolls back.
  const postCase = await lockSceneCase(tx, input.caseId);
  if (
    !postCase ||
    postCase.status !== 'OPEN' ||
    !postCase.is_primary ||
    postCase.phase !== 'PROBLEM_FORMULATION' ||
    postCase.version !== handoff.caseVersion
  ) {
    throw nodeError('STALE_CASE_VERSION');
  }

  // Re-run independent mutable gates after the Slice 8 owner has converged its
  // Family/Case lock. A Safety or Compliance change racing the unlocked preview
  // must roll back formulation + Scene + Evidence as one transaction.
  await assertOrdinaryProgressionAllowedRaw(tx, { caseId: input.caseId });
  await assertBoundAssessmentCompliance(tx, input);

  const binding = await getScenePackageBinding(tx, input.caseId);
  if (binding !== DIGITAL_USE_PACKAGE_VERSION) throw nodeError('STALE_SCENE_PACKAGE');
  const lockedNode = await getSceneNodeState(tx, input.caseId, node.nodeCode, true);
  if (!lockedNode) throw nodeError('STALE_NODE_REVISION');
  if (afterAdviceRequest) {
    if (
      lockedNode.scene_package_version !== DIGITAL_USE_PACKAGE_VERSION ||
      lockedNode.revision !== input.expectedNodeRevision ||
      lockedNode.status !== 'COMPLETED'
    ) {
      throw nodeError('STALE_NODE_REVISION');
    }
    const lockedAdvice = await getSceneNodeState(tx, input.caseId, 'A1000', true);
    if (
      !lockedAdvice ||
      lockedAdvice.scene_package_version !== DIGITAL_USE_PACKAGE_VERSION ||
      lockedAdvice.revision !== afterAdviceRequest.response.expectedAdviceRevision ||
      lockedAdvice.status !== 'COMPLETED'
    ) {
      throw nodeError('STALE_NODE_REVISION');
    }
  } else if (
    lockedNode.revision !== input.expectedNodeRevision ||
    (lockedNode.status !== 'AVAILABLE' &&
      lockedNode.status !== 'IN_PROGRESS' &&
      !isRecoverableTriageProjection(node.nodeCode, lockedNode.status))
  ) {
    throw nodeError('STALE_NODE_REVISION');
  }

  const completed = afterAdviceRequest
    ? await casRecompleteSceneNodeState(tx, {
        caseId: input.caseId,
        nodeCode: node.nodeCode,
        scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
        expectedRevision: input.expectedNodeRevision,
        branchReasonCodes: [route.reasonCode],
        inputRefs: semantic.inputRefs,
        outputRefs: semantic.outputRefs,
      })
    : isRecoverableTriageProjection(node.nodeCode, lockedNode.status)
      ? await casReevaluateSceneNodeState(tx, {
          caseId: input.caseId,
          nodeCode: node.nodeCode,
          scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
          expectedRevision: input.expectedNodeRevision,
          status: 'COMPLETED',
          branchReasonCodes: [route.reasonCode],
          inputRefs: semantic.inputRefs,
          outputRefs: semantic.outputRefs,
        })
      : await casCompleteSceneNodeState(tx, {
        caseId: input.caseId,
        nodeCode: node.nodeCode,
        scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
        expectedRevision: input.expectedNodeRevision,
        status: semantic.completionStatus ?? 'COMPLETED',
        branchReasonCodes: [route.reasonCode],
        inputRefs: semantic.inputRefs,
        outputRefs: semantic.outputRefs,
      });
  if (!completed) throw nodeError('STALE_NODE_REVISION');

  if (!afterAdviceRequest && isRecoverableTriageProjection(node.nodeCode, lockedNode.status)) {
    await convergeSupersededTriageRoute(tx, {
      caseId: input.caseId,
      sourceNodeCode: node.nodeCode,
      newNextNodeCode: routedNext.nodeCode,
      branchReasonCode: route.reasonCode,
      nextInputRefs: nextInputRefs(semantic),
    });
  }

  await materializeRoutedSceneNode(tx, {
    familyId: input.familyId,
    caseId: input.caseId,
    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
    nodeCode: routedNext.nodeCode,
    predecessorNodeCode: node.nodeCode,
    targetSourceNodeCode: routedNext.sourceNodeCode,
    reasonCode: route.reasonCode,
    inputRefs: nextInputRefs(semantic),
  });

  await insertDigitalUseNodeCompletedEvent(tx, {
    familyId: input.familyId,
    caseId: input.caseId,
    actorAccountId: input.actor.accountId,
    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
    nodeCode: node.nodeCode,
    nodeRevision: completed.revision,
    routeReasonCode: route.reasonCode,
    inputRefs: semantic.inputRefs,
    outputRefs: semantic.outputRefs,
    nextNodeCode: routedNext.nodeCode,
    terminalCode: null,
  });
  await insertDigitalUseNodeCompletedAudit(tx, {
    familyId: input.familyId,
    caseId: input.caseId,
    actorAccountId: input.actor.accountId,
    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
    nodeCode: node.nodeCode,
    nodeRevision: completed.revision,
    routeReasonCode: route.reasonCode,
    nextNodeCode: routedNext.nodeCode,
    terminalCode: null,
  });

  return currentSceneEnvelope(tx, input.caseId);
}

/**
 * Conservative, schema-agnostic pre-lock filter for an authorized A1001
 * correction that may re-route Integrated Triage to A2003.
 *
 * This is NOT a second triage decision: after the A1001 Evidence write, the
 * single deterministic evaluator re-decides the outcome and any mismatch rolls
 * the whole transaction back.
 */
function hasPositiveDirectImpactPreview(response: unknown): boolean {
  if (typeof response !== 'object' || response === null) return false;
  const functionalImpact = (response as { functionalImpact?: unknown })
    .functionalImpact;
  if (typeof functionalImpact !== 'object' || functionalImpact === null) {
    return false;
  }
  return [
    'sleep',
    'studyOrNecessaryAffairs',
    'realWorldActivityDisplacement',
  ].some((key) => {
    const answer = (functionalImpact as Record<string, unknown>)[key];
    return (
      typeof answer === 'object' &&
      answer !== null &&
      (answer as { state?: unknown }).state === 'KNOWN' &&
      (answer as { impacted?: unknown }).impacted === true
    );
  });
}

/**
 * Lock-free preview: does this authorized A1001 correction deterministically
 * re-route Integrated Triage to A2003?
 *
 * A2003 lives in PROBLEM_FORMULATION, so it must never be exposed by a plain
 * Scene update; it requires the existing owner-controlled formulation handoff.
 */
async function shouldPrepareA1001CorrectionHandoff(
  tx: pg.PoolClient,
  input: CompleteDigitalUseNodeInput,
  node: DigitalUseNodeManifestEntry
): Promise<boolean> {
  if (node.nodeCode !== 'A1001') return false;
  const current = await getSceneNodeState(tx, input.caseId, 'A1001');
  if (!current || current.status !== 'COMPLETED') return false;
  if (!hasPositiveDirectImpactPreview(input.response)) return false;
  return isA1001CorrectionAuthorizedByInsufficientRecovery(tx, input.caseId);
}

/**
 * A1001 correction that re-routes to A2003.
 *
 * This reuses the one canonical handoff seam
 * (`presentDigitalUseProblemFormulationInTransaction`, Slice 8 owner locks and
 * idempotency) and then completes the previously held triage node before
 * exposing A2003. No second formulation writer or direct phase update exists.
 */
async function executeA1001CorrectionProblemFormulationHandoffPath(
  tx: pg.PoolClient,
  input: CompleteDigitalUseNodeInput,
  node: DigitalUseNodeManifestEntry,
  targetPersonId: string,
  publishA1001Completion?: PublishA1001Completion
): Promise<DigitalUseSceneResponseType> {
  const caseRow = await getCaseById(tx, input.caseId);
  if (!caseRow) throw nodeError('CASE_NOT_FOUND', 'Case not found');
  assertNodeCasePreconditions(caseRow, node, input.expectedCaseVersion);
  await assertOrdinaryProgressionAllowedRaw(tx, { caseId: input.caseId });
  await assertBoundAssessmentCompliance(tx, input);

  const binding = await getScenePackageBinding(tx, input.caseId);
  if (binding === null) throw nodeError('SCENE_NODE_UNREACHABLE');
  if (binding !== DIGITAL_USE_PACKAGE_VERSION) throw nodeError('STALE_SCENE_PACKAGE');

  const a1001 = await getSceneNodeState(tx, input.caseId, 'A1001');
  if (!a1001 || a1001.status !== 'COMPLETED') throw nodeError('SCENE_NODE_UNREACHABLE');
  if (a1001.revision !== input.expectedNodeRevision) throw nodeError('STALE_NODE_REVISION');
  if (!(await heldIntegratedTriageNode(tx, input.caseId))) {
    throw nodeError('SCENE_NODE_UNREACHABLE');
  }

  const semantic = await applySemanticForCurrentNode(tx, input, node, a1001);
  await assertSemanticRefs(tx, input, semantic);
  if (semantic.progression !== undefined && semantic.progression !== 'ROUTE') {
    throw nodeError('STALE_NODE_REVISION');
  }
  const a1001Route = routeSemantic(node, semantic);
  if (a1001Route.kind !== 'NODE' || a1001Route.nextNodeCode !== '01002') {
    throw nodeError('SCENE_ROUTE_UNRESOLVED');
  }

  const triageAfterWrite = evaluateIntegratedTriage(
    await loadIntegratedTriageEvidence(tx, input.caseId)
  );
  if (triageAfterWrite.outcome !== 'A2003') throw nodeError('STALE_NODE_REVISION');
  const held = await heldIntegratedTriageNode(tx, input.caseId);
  if (!held) throw nodeError('STALE_NODE_REVISION');

  // Slice 8 owns Family -> Case -> Problem Formulation lock ordering, so this
  // must run before this transaction takes any Scene/Case write lock.
  const handoff = await presentDigitalUseProblemFormulationInTransaction(tx, {
    actor: input.actor,
    familyId: input.familyId,
    caseId: input.caseId,
    nodeCode: held.node_code,
    expectedCaseVersion: input.expectedCaseVersion,
    outerIdempotencyKey: input.idempotencyKey,
  });
  if (handoff.kind === 'UNAVAILABLE') {
    throw nodeError('SCENE_ROUTE_BLOCKED', handoff.reasonCode);
  }

  const postCase = await lockSceneCase(tx, input.caseId);
  if (
    !postCase ||
    postCase.status !== 'OPEN' ||
    !postCase.is_primary ||
    postCase.phase !== 'PROBLEM_FORMULATION' ||
    postCase.version !== handoff.caseVersion
  ) {
    throw nodeError('STALE_CASE_VERSION');
  }
  await assertOrdinaryProgressionAllowedRaw(tx, { caseId: input.caseId });
  await assertBoundAssessmentCompliance(tx, input);
  if ((await getScenePackageBinding(tx, input.caseId)) !== DIGITAL_USE_PACKAGE_VERSION) {
    throw nodeError('STALE_SCENE_PACKAGE');
  }

  const lockedA1001 = await getSceneNodeState(tx, input.caseId, 'A1001', true);
  if (
    !lockedA1001 ||
    lockedA1001.status !== 'COMPLETED' ||
    lockedA1001.revision !== input.expectedNodeRevision
  ) {
    throw nodeError('STALE_NODE_REVISION');
  }
  const lockedHeld = await getSceneNodeState(tx, input.caseId, held.node_code, true);
  if (!lockedHeld || !isHeldIntegratedTriageNode(lockedHeld)) {
    throw nodeError('STALE_NODE_REVISION');
  }
  const triageLocked = evaluateIntegratedTriage(
    await loadIntegratedTriageEvidence(tx, input.caseId)
  );
  if (triageLocked.outcome !== 'A2003') throw nodeError('STALE_NODE_REVISION');

  const completedA1001 = await casRecompleteSceneNodeState(tx, {
    caseId: input.caseId,
    nodeCode: 'A1001',
    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
    expectedRevision: input.expectedNodeRevision,
    branchReasonCodes: [a1001Route.reasonCode],
    inputRefs: semantic.inputRefs,
    outputRefs: semantic.outputRefs,
  });
  if (!completedA1001) throw nodeError('STALE_NODE_REVISION');

  const completedHeld = await casCompleteSceneNodeState(tx, {
    caseId: input.caseId,
    nodeCode: lockedHeld.node_code,
    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
    expectedRevision: lockedHeld.revision,
    status: 'COMPLETED',
    branchReasonCodes: [triageLocked.reasonCode],
    inputRefs: lockedHeld.input_refs,
    outputRefs: lockedHeld.output_refs,
  });
  if (!completedHeld) throw nodeError('STALE_NODE_REVISION');

  await convergeSupersededTriageRoute(tx, {
    caseId: input.caseId,
    sourceNodeCode: lockedHeld.node_code,
    newNextNodeCode: 'A2003',
    branchReasonCode: triageLocked.reasonCode,
    nextInputRefs: lockedHeld.output_refs,
  });

  const a2003 = resolveDigitalUseRuntimeNode('A2003');
  await ensureSceneNodeAvailable(tx, {
    familyId: input.familyId,
    caseId: input.caseId,
    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
    nodeCode: 'A2003',
    sourceNodeCode: a2003.sourceNodeCode,
    branchReasonCodes: [triageLocked.reasonCode],
    inputRefs: lockedHeld.output_refs,
  });

  const eventId = await insertDigitalUseNodeCompletedEvent(tx, {
    familyId: input.familyId,
    caseId: input.caseId,
    actorAccountId: input.actor.accountId,
    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
    nodeCode: 'A1001',
    nodeRevision: completedA1001.revision,
    routeReasonCode: a1001Route.reasonCode,
    inputRefs: semantic.inputRefs,
    outputRefs: semantic.outputRefs,
    nextNodeCode: '01002',
    terminalCode: null,
  });
  await insertDigitalUseNodeCompletedAudit(tx, {
    familyId: input.familyId,
    caseId: input.caseId,
    actorAccountId: input.actor.accountId,
    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
    nodeCode: 'A1001',
    nodeRevision: completedA1001.revision,
    routeReasonCode: a1001Route.reasonCode,
    nextNodeCode: '01002',
    terminalCode: null,
  });
  await insertDigitalUseNodeCompletedEvent(tx, {
    familyId: input.familyId,
    caseId: input.caseId,
    actorAccountId: input.actor.accountId,
    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
    nodeCode: completedHeld.node_code,
    nodeRevision: completedHeld.revision,
    routeReasonCode: triageLocked.reasonCode,
    inputRefs: lockedHeld.input_refs,
    outputRefs: lockedHeld.output_refs,
    nextNodeCode: 'A2003',
    terminalCode: null,
  });
  await insertDigitalUseNodeCompletedAudit(tx, {
    familyId: input.familyId,
    caseId: input.caseId,
    actorAccountId: input.actor.accountId,
    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
    nodeCode: completedHeld.node_code,
    nodeRevision: completedHeld.revision,
    routeReasonCode: triageLocked.reasonCode,
    nextNodeCode: 'A2003',
    terminalCode: null,
  });

  if (publishA1001Completion) {
    await publishA1001Completion({
      familyId: input.familyId,
      caseId: input.caseId,
      actorAccountId: input.actor.accountId,
      targetPersonId,
      eventId,
      scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
      nodeRevision: completedA1001.revision,
      outputRefs: semantic.outputRefs,
    });
  }

  return currentSceneEnvelope(tx, input.caseId);
}

/**
 * Complete one currently reachable node.
 *
 * Authorization is re-established before idempotency replay. Ordinary nodes
 * keep mutable business gates execution-only. Professional review nodes are a
 * deliberate exception: under the existing idempotency lock they prepare the
 * exact subject/package authority and package-owned normalized response because
 * those facts are part of the frozen canonical request fingerprint.
 */
export async function completeDigitalUseNodeResponse(
  pool: pg.Pool,
  input: CompleteDigitalUseNodeInput,
  options: {
    readonly feedbackSession?: TokenPayload;
    readonly recheckAccess?: DigitalUseRecheckAccess;
    readonly professionalReviewContent?: ProfessionalReviewContentProvider;
    readonly intakePublication?: IntakeQuestionConsumer;
    readonly intakeReferenceAuthority?: A2001FirstAnswerAuthority;
    readonly a1001CompletionProducer?: (
      client: pg.PoolClient,
      tx: SafetyDrizzleTx,
      source: A1001CompletionSource
    ) => Promise<void>;
  } = {}
): Promise<DigitalUseSceneResponseType> {
  if (isProblemFormulationRecheckIntent(input.response)) {
    if (input.nodeCode !== '01003') throw nodeError('SCENE_RESPONSE_INVALID');
    const parsed=CompleteDigitalUseNodeRecheckRequest.safeParse({
      targetPersonId:input.targetPersonId,expectedCaseVersion:input.expectedCaseVersion,
      expectedNodeRevision:input.expectedNodeRevision,expectedScenePackageVersion:input.expectedScenePackageVersion,
      ...(input.expectedIntakePublicationRef===undefined?{}:{expectedIntakePublicationRef:input.expectedIntakePublicationRef}),
      ...(input.expectedSelectionRevision===undefined?{}:{expectedSelectionRevision:input.expectedSelectionRevision}),
      ...(input.expectedTargetRevision===undefined?{}:{expectedTargetRevision:input.expectedTargetRevision}),
      response:input.response,
    });
    if(!parsed.success)throw nodeError('SCENE_RESPONSE_INVALID');
    if(!options.recheckAccess)throw nodeError('UNAUTHENTICATED');
    const request=parsed.data,access=options.recheckAccess;
    const session=readDigitalUseRecheckSession(access,input.actor.accountId);
    // 008 alone owns the new material supersession transaction. No ordinary
    // Scene answer transaction, CASE_PRESENT, answer CAS, or publication
    // consumption occurs for this intent. The legacy internal supplier is
    // deliberately absent; the explicit manual intent requires the true
    // narrowly scoped current basis supplier.
    let result:Awaited<ReturnType<typeof recheckDigitalUseProblemFormulation>>;
    try{
      result=await recheckDigitalUseProblemFormulation(pool,{
        actor:input.actor,familyId:input.familyId,caseId:input.caseId,session,
        idempotencyKey:input.idempotencyKey,expectedCaseVersion:request.expectedCaseVersion,
        expectedNodeRevision:request.expectedNodeRevision,scenePackageVersion:request.expectedScenePackageVersion,
        targetPersonId:request.targetPersonId,formulationId:request.response.expectedFormulationId,
        formulationVersion:request.response.expectedFormulationVersion,manualReviewAction:request.response.manualReviewAction,
      },async()=>null,(tx,ownerScope)=>buildOwnedDigitalUseRecheckCandidate(tx,{
        familyId:input.familyId,caseId:input.caseId,targetPersonId:request.targetPersonId,
        actorPersonId:input.actor.personId,actorAccountId:input.actor.accountId,mode:'locked-write',
        originalAssessmentRefs:ownerScope.originalAssessmentRefs,
        authorizeAdditionalProcessingPersons:ownerScope.authorizeAdditionalProcessingPersons,
      }));
    }catch(error){
      rethrowRecheckKnownError(error);
    }
    if(result.status!==201){
      rethrowRecheckKnownError(result.body);
    }
    return readDigitalUseRecheckSceneResponse(pool,input,access);
  }
  if (input.nodeCode === '01003' && Object.hasOwn(input.response, 'action')) {
    throw nodeError('SCENE_RESPONSE_INVALID');
  }
  const afterAdviceRequest = parseContinueAfterAdviceInstruction(input);
  const scope = {
    familyId: input.familyId,
    accountId: input.actor.accountId,
    personId: input.actor.personId,
    purpose: 'FAMILY_MANAGEMENT' as const,
  };
  const producer = input.nodeCode === 'A1001' ? options.a1001CompletionProducer : undefined;
  const inTransaction = (
    execute: (
      client: pg.PoolClient,
      publishA1001Completion?: PublishA1001Completion,
      useIntakeQuestion?: UseIntakeQuestion
    ) => Promise<DigitalUseSceneResponseType>
  ) =>
    isIntakeQuestionNode(input.nodeCode)
      ? runIntakePublicationTransaction(pool, scope,
          (tx, useQuestion) => execute(tx, undefined, useQuestion), options.intakePublication?.authority)
      : producer
      ? withDrizzleRlsTransaction(pool, scope, (drizzleTx, client) =>
          execute(client, (source) => producer(client, drizzleTx, source))
        )
      : withRlsTransaction(pool, scope, execute);

  return inTransaction(
    async (tx, publishA1001Completion, useIntakeQuestion) => {
      await authorizeDigitalUseNodeResponse(tx, input);

      const visibleCase = await getCaseById(tx, input.caseId);
      if (!visibleCase || visibleCase.family_id !== input.familyId) {
        throw nodeError('CASE_NOT_FOUND', 'Case not found');
      }
      // Manifest identity is resolved only after authorization, so fabricated
      // node codes do not become a cross-Family existence oracle.
      const node: DigitalUseNodeManifestEntry =
        resolveRequestedDigitalUseNode(input.nodeCode);
      if (!input.targetPersonId) throw nodeError('TARGET_SCOPE_INVALID');
      const targetPersonId = await requireDigitalUseAssessmentTarget(tx, input.caseId, input.targetPersonId);
      const professionalReviewContent =
        options.professionalReviewContent ??
        unavailableProductionProfessionalReviewContentProvider;
      const idempotencyBase = {
        accountId: input.actor.accountId,
        personId: input.actor.personId,
        purpose: 'FAMILY_MANAGEMENT',
        commandType: 'DIGITAL_USE_NODE_RESPONSE' as const,
        idempotencyKey: input.idempotencyKey,
      };

      if (
        node.stream === 'FAMILY_ALLIANCE_REVIEW' ||
        node.stream === 'PHONE_USE_CONTRACT_REVIEW'
      ) {
        const reviewReplayDiscriminator = hashPayload({
          actor: {
            accountId: input.actor.accountId,
            personId: input.actor.personId,
          },
          familyId: input.familyId,
          caseId: input.caseId,
          node: node.nodeCode,
          stream: node.stream,
          expectedCaseVersion: input.expectedCaseVersion,
          expectedNodeRevision: input.expectedNodeRevision,
          expectedScenePackageVersion:
            input.expectedScenePackageVersion ?? null,
          expectedSelectionRevision:
            input.expectedSelectionRevision ?? null,
          expectedTargetRevision: input.expectedTargetRevision ?? null,
          response: input.response,
        });
        const {
          packageResponse: _packageResponse,
          ...reviewResponseAuthorityIdentity
        } = input.response;
        const reviewAuthorityDiscriminator = hashPayload({
          actor: {
            accountId: input.actor.accountId,
            personId: input.actor.personId,
          },
          familyId: input.familyId,
          caseId: input.caseId,
          node: node.nodeCode,
          stream: node.stream,
          expectedCaseVersion: input.expectedCaseVersion,
          expectedNodeRevision: input.expectedNodeRevision,
          expectedScenePackageVersion:
            input.expectedScenePackageVersion ?? null,
          expectedSelectionRevision:
            input.expectedSelectionRevision ?? null,
          expectedTargetRevision: input.expectedTargetRevision ?? null,
          response: reviewResponseAuthorityIdentity,
        });
        const reviewOutcome = await runPreparedIdempotentCommandInTransaction(
          tx,
          {
            ...idempotencyBase,
            replayDiscriminator: reviewReplayDiscriminator,
            authorityDiscriminator: reviewAuthorityDiscriminator,
          },
          async () => {
            const fingerprint =
              node.stream === 'FAMILY_ALLIANCE_REVIEW'
                ? await prepareA5001ReviewFingerprintInTransaction(
                    tx,
                    input,
                    node,
                    professionalReviewContent
                  )
                : await prepareA5002ReviewFingerprintInTransaction(
                    tx,
                    input,
                    node,
                    professionalReviewContent
                  );
            return hashPayload(fingerprint);
          },
          async () => ({
            status: 200,
            body:
              node.stream === 'FAMILY_ALLIANCE_REVIEW'
                ? await executeA5001ReviewInTransaction(
                    tx,
                    input,
                    node,
                    professionalReviewContent
                  )
                : await executeA5002ReviewInTransaction(
                    tx,
                    input,
                    node,
                    professionalReviewContent
                  ),
          })
        );
        if (reviewOutcome.action === 'MISMATCH') {
          throw nodeError('IDEMPOTENCY_PAYLOAD_MISMATCH');
        }
        return reviewOutcome.body as DigitalUseSceneResponseType;
      }

      const isFeedback = node.nodeCode === 'A4011' && input.response['action'] === 'EXECUTION_FEEDBACK';
      const requestHash = afterAdviceRequest
        ? hashPayload({
            actorAccountId: input.actor.accountId,
            actorPersonId: input.actor.personId,
            familyId: input.familyId,
            caseId: input.caseId,
            nodeCode: node.nodeCode,
            targetPersonId: afterAdviceRequest.targetPersonId,
            expectedCaseVersion: afterAdviceRequest.expectedCaseVersion,
            expectedNodeRevision: afterAdviceRequest.expectedNodeRevision,
            expectedScenePackageVersion: afterAdviceRequest.expectedScenePackageVersion,
            response: afterAdviceRequest.response,
          })
        : hashPayload({
            ...(isFeedback ? { targetPersonId, actorPersonId: input.actor.personId,
              expectedIntakePublicationRef: input.expectedIntakePublicationRef ?? null } : {}),
            familyId: input.familyId,
            caseId: input.caseId,
            nodeCode: node.nodeCode,
            expectedCaseVersion: input.expectedCaseVersion,
            expectedNodeRevision: input.expectedNodeRevision,
            expectedScenePackageVersion: input.expectedScenePackageVersion ?? null,
            expectedSelectionRevision: input.expectedSelectionRevision ?? null,
            expectedTargetRevision: input.expectedTargetRevision ?? null,
            response: input.response,
            ...(isIntakeQuestionNode(node.nodeCode) && input.expectedIntakePublicationRef !== undefined
              ? { expectedIntakePublicationRef: input.expectedIntakePublicationRef }
              : {}),
          });

      const outcome = await runIdempotentCommandInTransaction(
        tx,
        {
          ...idempotencyBase,
          requestHash,
        },
        async () => {
          if (node.stream === 'FAMILY_ALLIANCE') {
            return {
              status: 200,
              body: await executeFamilyAllianceNodeInTransaction(tx, input, node),
            };
          }

          const previewCase = await getCaseById(tx, input.caseId);
          if (!previewCase) throw nodeError('CASE_NOT_FOUND', 'Case not found');
          if (!afterAdviceRequest) {
            assertNodeCasePreconditions(previewCase, node, input.expectedCaseVersion);
          }
          const previewNode = afterAdviceRequest
            ? null
            : await getSceneNodeState(tx, input.caseId, node.nodeCode);
          const recoveringAfterFormulation =
            !afterAdviceRequest &&
            previewCase.phase !== 'ASSESSMENT' &&
            previewNode !== null &&
            (isRecoverableTriageProjection(node.nodeCode, previewNode.status)||await isHistoricalTriageContinuation(tx,previewNode));
          const a1001CorrectionHandoff =
            !afterAdviceRequest &&
            !recoveringAfterFormulation &&
            (await shouldPrepareA1001CorrectionHandoff(tx, input, node));
          // 01003's preview reads decision Evidence before it knows whether
          // this command needs PRESENT. Establish the owner lock order using
          // only the already authorized command identity.
          const prepared =
            !afterAdviceRequest && node.nodeCode === '01003' && previewCase.phase === 'ASSESSMENT'
              ? await prepareDigitalUseProblemFormulationHandoff(tx, {
                  actor: input.actor,
                  familyId: input.familyId,
                  caseId: input.caseId,
                  nodeCode: node.nodeCode,
                  expectedCaseVersion: input.expectedCaseVersion,
                  outerIdempotencyKey: input.idempotencyKey,
                })
              : undefined;
          if (prepared) await readHandoffPreconditions(tx, input, node, true);

          const executeResponse = async () => {
            const handoffCandidate =
              !recoveringAfterFormulation &&
              (!isIntakeQuestionNode(node.nodeCode)||previewCase.phase==='ASSESSMENT')&&
              !a1001CorrectionHandoff &&
              await shouldPrepareProblemFormulationHandoff({
                tx,
                targetPersonId,
                actor: input.actor,
                familyId: input.familyId,
                caseId: input.caseId,
                nodeCode: node.nodeCode,
                response: afterAdviceRequest
                  ? { choice: afterAdviceRequest.response.choice }
                  : input.response,
              });
            if (afterAdviceRequest && !handoffCandidate) {
              throw nodeError('SCENE_NODE_UNREACHABLE');
            }
            if (a1001CorrectionHandoff) {
              return {
                status: 200,
                body:
                  await executeA1001CorrectionProblemFormulationHandoffPath(
                    tx,
                    input,
                    node,
                    targetPersonId,
                    publishA1001Completion
                  ),
              };
            }
            if (handoffCandidate) {
              return {
                status: 200,
                body: await executeProblemFormulationHandoffPath(
                  tx,
                  input,
                  node,
                  prepared,
                  afterAdviceRequest
                ),
              };
            }

            // Canonical write lock order: Family -> Case -> Scene node.
            if (!(await lockFamilyForPrimaryDecision(tx, input.familyId))) {
              throw nodeError('CASE_NOT_FOUND', 'Case not found');
            }
            const caseRow = await lockSceneCase(tx, input.caseId);
            if (!caseRow) throw nodeError('CASE_NOT_FOUND', 'Case not found');

            // A rebound Account can manage this Family without being its signing
            // Account. Deny before returning any Case-specific progression errors.
            // This preview cannot grant access. Settlement still locks and verifies
            // the exact ACTIVE version and both signing identities, even on replay.
            if (isFeedback) {
              const active = await getCurrentActivePhoneUseContract(tx, input.caseId);
              if (active && (active.parent_confirmation?.accountId !== input.actor.accountId ||
                  active.parent_confirmation.personId !== input.actor.personId)) {
                throw nodeError('CASE_NOT_FOUND');
              }
            }
            assertNodeCasePreconditions(caseRow, node, input.expectedCaseVersion);
            await assertOrdinaryProgressionAllowedRaw(tx, { caseId: input.caseId });
            await assertBoundAssessmentCompliance(tx, input);
            if (
              node.nodeCode === 'A2010' ||
              node.stream === 'PHONE_USE_CONTRACT'
            ) {
              await assertCurrentDigitalUseProblemFormulation(tx, input.caseId);
            }

            const binding = await getScenePackageBinding(tx, input.caseId);
            if (binding === null) throw nodeError('SCENE_NODE_UNREACHABLE');
            if (binding !== DIGITAL_USE_PACKAGE_VERSION) throw nodeError('STALE_SCENE_PACKAGE');

            const solutionSummaryRef = node.stream === 'PHONE_USE_CONTRACT'
              ? await assertRecordedDigitalUseSolutionStage(tx, input.caseId, binding)
              : undefined;
            let current = await getSceneNodeState(tx, input.caseId, node.nodeCode, true);
            const refreshingLegacySummary = current !== null &&
              await isLegacySummaryRefresh(tx, current, input.actor.personId);
            let recompleting = refreshingLegacySummary;
            let reevaluatingTriage = false;
            let a1001RecoveryCorrection = false;
            if (
              current?.status === 'COMPLETED' &&
              (node.entryMode as readonly string[]).includes('USER_INITIATED') &&
              node.helpOrReentryRefs.length > 0
            ) {
              if (current.revision !== input.expectedNodeRevision) {
                throw nodeError('STALE_NODE_REVISION');
              }
              recompleting = true;
            }
            if (current?.status === 'COMPLETED' && node.nodeCode === 'A1001') {
              a1001RecoveryCorrection =
                await isA1001CorrectionAuthorizedByInsufficientRecovery(
                  tx,
                  input.caseId
                );
              if (a1001RecoveryCorrection) {
                if (current.revision !== input.expectedNodeRevision) {
                  throw nodeError('STALE_NODE_REVISION');
                }
                recompleting = true;
              }
            }
            if (
              current !== null &&
              isRecoverableTriageProjection(node.nodeCode, current.status)
            ) {
              if (current.revision !== input.expectedNodeRevision) {
                throw nodeError('STALE_NODE_REVISION');
              }
              reevaluatingTriage = true;
            }
            if (
              !current &&
              ['A4005','A4006','A4007','A4008','A4009'].includes(node.nodeCode) &&
              (node.entryMode as readonly string[]).includes('USER_INITIATED')
            ) {
              const catalog = await getSceneNodeState(tx, input.caseId, 'A4004', true);
              if (!catalog || catalog.status !== 'COMPLETED') {
                throw nodeError('SCENE_NODE_UNREACHABLE');
              }
              current = await ensureSceneNodeAvailable(tx, {
                familyId: input.familyId,
                caseId: input.caseId,
                scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
                nodeCode: node.nodeCode,
                sourceNodeCode: node.sourceNodeCode,
                branchReasonCodes: ['PHONE_USE_CONTRACT_TOOL_USER_INITIATED'],
                inputRefs: catalog.output_refs,
              });
            }
            if (!current) throw nodeError('SCENE_NODE_UNREACHABLE');
            if (current.scene_package_version !== DIGITAL_USE_PACKAGE_VERSION) {
              throw nodeError('STALE_SCENE_PACKAGE');
            }
            if (current.revision !== input.expectedNodeRevision) {
              throw nodeError('STALE_NODE_REVISION');
            }
            if (
              current.status !== 'AVAILABLE' &&
              current.status !== 'IN_PROGRESS' &&
              !(recompleting && current.status === 'COMPLETED') &&
              !reevaluatingTriage
            ) {
              throw nodeError('SCENE_NODE_UNREACHABLE');
            }

            const convergingTriage=reevaluatingTriage||await isHistoricalTriageContinuation(tx,current);

            // The original receipt and private entry commit atomically. No shared projection is written.
            if (isFeedback) return { status: 200, body: await currentSceneEnvelope(tx, input.caseId) };

            const semantic = await applySemanticForCurrentNode(
              tx,
              input,
              node,
              node.nodeCode === 'A4001' && solutionSummaryRef
                ? { ...current, input_refs: [solutionSummaryRef] }
                : current
            );
            await assertSemanticRefs(tx, input, semantic);

            if (semantic.progression === 'HOLD') {
              const reasonCode = semantic.holdReasonCode ?? 'INTEGRATED_TRIAGE_INSUFFICIENT';
              if (node.nodeCode === 'A2010' && reasonCode === TIMELINE_REQUIRED_REASON) {
                await reopenHistoricalTimeline(tx, current);
              }
              const progressed = reevaluatingTriage || refreshingLegacySummary
                ? await casReevaluateSceneNodeState(tx, {
                    caseId: input.caseId,
                    nodeCode: node.nodeCode,
                    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
                    expectedRevision: input.expectedNodeRevision,
                    status: 'IN_PROGRESS',
                    branchReasonCodes: [reasonCode],
                    inputRefs: semantic.inputRefs,
                    outputRefs: semantic.outputRefs,
                  })
                : await casRecordSceneNodeProgress(tx, {
                    caseId: input.caseId,
                    nodeCode: node.nodeCode,
                    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
                    expectedRevision: input.expectedNodeRevision,
                    branchReasonCodes: [reasonCode],
                    inputRefs: semantic.inputRefs,
                    outputRefs: semantic.outputRefs,
                  });
              if (!progressed) throw nodeError('STALE_NODE_REVISION');
              if (convergingTriage) {
                await convergeSupersededTriageRoute(tx, {
                  caseId: input.caseId,
                  sourceNodeCode: node.nodeCode,
                  newNextNodeCode: null,
                  branchReasonCode: reasonCode,
                  nextInputRefs: nextInputRefs(semantic),
                });
              }
              return {
                status: 200,
                body: await currentSceneEnvelope(tx, input.caseId),
              };
            }

            if (semantic.progression === 'BLOCKED') {
              const reasonCode = semantic.blockReasonCode ?? 'INTEGRATED_TRIAGE_BLOCKED';
              const blocked = reevaluatingTriage
                ? await casReevaluateSceneNodeState(tx, {
                    caseId: input.caseId,
                    nodeCode: node.nodeCode,
                    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
                    expectedRevision: input.expectedNodeRevision,
                    status: 'BLOCKED',
                    branchReasonCodes: [reasonCode],
                    inputRefs: semantic.inputRefs,
                    outputRefs: semantic.outputRefs,
                  })
                : await casCompleteSceneNodeState(tx, {
                    caseId: input.caseId,
                    nodeCode: node.nodeCode,
                    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
                    expectedRevision: input.expectedNodeRevision,
                    status: 'BLOCKED',
                    branchReasonCodes: [reasonCode],
                    inputRefs: semantic.inputRefs,
                    outputRefs: semantic.outputRefs,
                  });
              if (!blocked) throw nodeError('STALE_NODE_REVISION');
              if (convergingTriage) {
                await convergeSupersededTriageRoute(tx, {
                  caseId: input.caseId,
                  sourceNodeCode: node.nodeCode,
                  newNextNodeCode: null,
                  branchReasonCode: reasonCode,
                  nextInputRefs: nextInputRefs(semantic),
                });
              }
              await insertDigitalUseNodeCompletedEvent(tx, {
                familyId: input.familyId,
                caseId: input.caseId,
                actorAccountId: input.actor.accountId,
                scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
                nodeCode: node.nodeCode,
                nodeRevision: blocked.revision,
                routeReasonCode: reasonCode,
                inputRefs: semantic.inputRefs,
                outputRefs: semantic.outputRefs,
                nextNodeCode: null,
                terminalCode: null,
              });
              await insertDigitalUseNodeCompletedAudit(tx, {
                familyId: input.familyId,
                caseId: input.caseId,
                actorAccountId: input.actor.accountId,
                scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
                nodeCode: node.nodeCode,
                nodeRevision: blocked.revision,
                routeReasonCode: reasonCode,
                nextNodeCode: null,
                terminalCode: null,
              });
              return {
                status: 200,
                body: await currentSceneEnvelope(tx, input.caseId),
              };
            }

            if (semantic.progression === 'COMPLETE_NO_ROUTE') {
              const reasonCode = semantic.completeReasonCode ?? 'SCENE_NODE_COMPLETED';
              const completed = recompleting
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
                    status: semantic.completionStatus ?? 'COMPLETED',
                    branchReasonCodes: [reasonCode],
                    inputRefs: semantic.inputRefs,
                    outputRefs: semantic.outputRefs,
                  });
              if (!completed) throw nodeError('STALE_NODE_REVISION');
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
                nextNodeCode: null,
                terminalCode: null,
              });
              await insertDigitalUseNodeCompletedAudit(tx, {
                familyId: input.familyId,
                caseId: input.caseId,
                actorAccountId: input.actor.accountId,
                scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
                nodeCode: node.nodeCode,
                nodeRevision: completed.revision,
                routeReasonCode: reasonCode,
                nextNodeCode: null,
                terminalCode: null,
              });
              return { status: 200, body: await currentSceneEnvelope(tx, input.caseId) };
            }

            const route = routeSemantic(node, semantic);
            if(isIntakeQuestionNode(node.nodeCode)&&route.kind==='NODE'&&route.nextNodeCode==='A2003'&&caseRow.phase!=='ASSESSMENT'&&!await hasExistingA2003ReviewBasis(tx,input)){
              if(convergingTriage)await convergeSupersededTriageRoute(tx,{caseId:input.caseId,sourceNodeCode:node.nodeCode,newNextNodeCode:null,branchReasonCode:'PROBLEM_FORMULATION_CARRIER_UNAVAILABLE',nextInputRefs:nextInputRefs(semantic)});
              return {status:200,body:await recordBlockedHandoffCandidate(tx,input,node,semantic,'PROBLEM_FORMULATION_CARRIER_UNAVAILABLE')};
            }

            const completed = reevaluatingTriage
              ? await casReevaluateSceneNodeState(tx, {
                  caseId: input.caseId,
                  nodeCode: node.nodeCode,
                  scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
                  expectedRevision: current.revision,
                  status: 'COMPLETED',
                  branchReasonCodes: [route.reasonCode],
                  inputRefs: semantic.inputRefs,
                  outputRefs: semantic.outputRefs,
                })
              : recompleting
                ? await casRecompleteSceneNodeState(tx, {
                    caseId: input.caseId,
                    nodeCode: node.nodeCode,
                    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
                    expectedRevision: current.revision,
                    branchReasonCodes: [route.reasonCode],
                    inputRefs: semantic.inputRefs,
                    outputRefs: semantic.outputRefs,
                  })
                : await casCompleteSceneNodeState(tx, {
                  caseId: input.caseId,
                  nodeCode: node.nodeCode,
                  scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
                  expectedRevision: current.revision,
                  status: semantic.completionStatus ?? 'COMPLETED',
                  branchReasonCodes: [route.reasonCode],
                  inputRefs: semantic.inputRefs,
                  outputRefs: semantic.outputRefs,
                });
            if (!completed) throw nodeError('STALE_NODE_REVISION');

            let nextNodeCode: string | null = null;
            let terminalCode: string | null = null;
            if (route.kind === 'NODE') {
              nextNodeCode = route.nextNodeCode;
            } else {
              terminalCode = route.terminalCode;
            }

            if (convergingTriage) {
              await convergeSupersededTriageRoute(tx, {
                caseId: input.caseId,
                sourceNodeCode: node.nodeCode,
                newNextNodeCode: nextNodeCode,
                branchReasonCode: route.reasonCode,
                nextInputRefs: nextInputRefs(semantic),
              });
            }

            if (route.kind === 'NODE') {
              const next = resolveDigitalUseRuntimeNode(route.nextNodeCode);
              // Finding #7: a Manifest-declared routed edge may land on a node
              // that already COMPLETED (A2002/A2009 → 01004). The shared helper
              // inserts when absent and performs the controlled CAS reactivation
              // only when the exact `source → target` edge is authorized.
              const routed = await materializeRoutedSceneNode(tx, {
                familyId: input.familyId,
                caseId: input.caseId,
                scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
                nodeCode: next.nodeCode,
                predecessorNodeCode: node.nodeCode,
                targetSourceNodeCode: next.sourceNodeCode,
                reasonCode: route.reasonCode,
                inputRefs: nextInputRefs(semantic),
              });
              if (convergingTriage && node.nodeCode === '01002' && next.nodeCode === '01003') {
                await refreshExistingRelationshipDecision(tx, input, targetPersonId, nextInputRefs(semantic));
              }
              if (
                node.nodeCode === 'A2007' &&
                routed.node_code === 'A2010' &&
                routed.status === 'IN_PROGRESS' &&
                routed.branch_reason_codes.includes(TIMELINE_REQUIRED_REASON)
              ) {
                const updated = await casRecordSceneNodeProgress(tx, {
                  caseId: input.caseId,
                  nodeCode: routed.node_code,
                  scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
                  expectedRevision: routed.revision,
                  branchReasonCodes: [TIMELINE_REPAIRED_REASON, route.reasonCode],
                  inputRefs: nextInputRefs(semantic),
                  outputRefs: routed.output_refs,
                });
                if (!updated) throw nodeError('STALE_NODE_REVISION');
              }

              if (route.nextNodeCode === 'A3000') {
                const familyEntry = next;
                const parallelCodes = familyEntry.canRunInParallelWith as readonly string[];
                if (!parallelCodes.includes('A4001')) {
                  throw nodeError('SCENE_ROUTE_UNRESOLVED', 'A3000/A4001 parallel authority missing');
                }
                const contractEntry = resolveDigitalUseRuntimeNode('A4001');
                const reciprocal = contractEntry.canRunInParallelWith as readonly string[];
                if (!reciprocal.includes('A3000')) {
                  throw nodeError('SCENE_ROUTE_UNRESOLVED', 'A4001/A3000 parallel authority missing');
                }
                const existingContract = await getSceneNodeState(
                  tx,
                  input.caseId,
                  contractEntry.nodeCode,
                  true
                );
                if (!existingContract) {
                  await ensureSceneNodeAvailable(tx, {
                    familyId: input.familyId,
                    caseId: input.caseId,
                    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
                    nodeCode: contractEntry.nodeCode,
                    sourceNodeCode: contractEntry.sourceNodeCode,
                    branchReasonCodes: [route.reasonCode],
                    inputRefs: nextInputRefs(semantic),
                  });
                } else if (
                  !refreshingLegacySummary &&
                  !current.branch_reason_codes.includes(TIMELINE_REPAIRED_REASON) &&
                  (existingContract.status === 'SKIPPED' || existingContract.status === 'BLOCKED')
                ) {
                  const reopened = await casReopenSceneNodeForRouteConvergence(tx, {
                    caseId: input.caseId,
                    nodeCode: contractEntry.nodeCode,
                    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
                    expectedRevision: existingContract.revision,
                    branchReasonCodes: [route.reasonCode],
                    inputRefs: nextInputRefs(semantic),
                  });
                  if (!reopened) throw nodeError('STALE_NODE_REVISION');
                }
              }
            }

            const eventId = await insertDigitalUseNodeCompletedEvent(tx, {
              familyId: input.familyId,
              caseId: input.caseId,
              actorAccountId: input.actor.accountId,
              scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
              nodeCode: node.nodeCode,
              nodeRevision: completed.revision,
              routeReasonCode: route.reasonCode,
              inputRefs: semantic.inputRefs,
              outputRefs: semantic.outputRefs,
              nextNodeCode,
              terminalCode,
            });
            await insertDigitalUseNodeCompletedAudit(tx, {
              familyId: input.familyId,
              caseId: input.caseId,
              actorAccountId: input.actor.accountId,
              scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
              nodeCode: node.nodeCode,
              nodeRevision: completed.revision,
              routeReasonCode: route.reasonCode,
              nextNodeCode,
              terminalCode,
            });

            if (a1001RecoveryCorrection) {
              await advanceHeldIntegratedTriageAfterCorrection(tx, input);
            }

            if (node.nodeCode === 'A1001' && publishA1001Completion) {
              await publishA1001Completion({
                familyId: input.familyId,
                caseId: input.caseId,
                actorAccountId: input.actor.accountId,
                targetPersonId,
                eventId,
                scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
                nodeRevision: completed.revision,
                outputRefs: semantic.outputRefs,
              });
            }

            return {
              status: 200,
              body: await currentSceneEnvelope(tx, input.caseId),
            };
          };
          if (!isIntakeQuestionNode(node.nodeCode)) return executeResponse();
          if (!useIntakeQuestion || !options.intakePublication || !options.intakeReferenceAuthority) {
            throw nodeError('DEPENDENCY_UNAVAILABLE');
          }
          if (!input.expectedIntakePublicationRef) throw nodeError('STALE_NODE_REVISION');

          // PRESENT obtains its owner locks first when applicable. The
          // ordinary branch obtains the same Family/Case order before use.
          if (!prepared && !await lockFamilyForPrimaryDecision(tx, input.familyId)) {
            throw nodeError('CASE_NOT_FOUND');
          }
          const lockedCase = await lockSceneCase(tx, input.caseId);
          if (!lockedCase) throw nodeError('CASE_NOT_FOUND');
          assertNodeCasePreconditions(lockedCase, node, input.expectedCaseVersion);
          const lockedNode = await readHandoffPreconditions(tx, input, node, true);
          const nodeCode = node.nodeCode;
          return useIntakeQuestion({
            operation: 'ANSWER',
            caseId: input.caseId,
            nodeCode,
            nodeVersion: lockedNode.revision,
            sceneCode: 'DIGITAL_USE',
            scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
            expectedPublication: openIntakePublication(
              options.intakeReferenceAuthority, input, nodeCode, lockedNode.revision, input.expectedIntakePublicationRef
            ),
          }, options.intakePublication.resolveEligibilityFacts, async (_protectedTx, published) => {
            exactIntakeQuestion(nodeCode, published.content);
            return executeResponse();
          });
        }
      );

      if (outcome.action === 'MISMATCH') {
        throw nodeError('IDEMPOTENCY_PAYLOAD_MISMATCH');
      }
      if (afterAdviceRequest) {
        await assertAfterAdviceSettlement(tx, input, targetPersonId);
      }
      if (isFeedback) {
        await settleOwnFeedback(tx, input, options.feedbackSession, outcome.action === 'REPLAY');
      }
      return outcome.body as DigitalUseSceneResponseType;
    }
  ).catch(error => {
    if (input.nodeCode === 'A4011' && input.response['action'] === 'EXECUTION_FEEDBACK') rethrowFeedbackFailure(error);
    throw error;
  });
}

/** Independent first/reentry read; an absent node requires expected revision 0,
 * never materializing a Scene node or success receipt for a GET. */
export async function getDigitalUseReviewEntry(
 pool:pg.Pool,input:Pick<CompleteDigitalUseNodeInput,'actor'|'familyId'|'caseId'>&{nodeCode:'A5001'|'A5002'},
 provider:ProfessionalReviewContentProvider=unavailableProductionProfessionalReviewContentProvider
){
 try{return await withRlsTransaction(pool,{accountId:input.actor.accountId,personId:input.actor.personId,
  familyId:input.familyId,purpose:'FAMILY_MANAGEMENT'},async tx=>{
  await authorizeDigitalUseNodeResponse(tx,input);
  if(!await lockFamilyForPrimaryDecision(tx,input.familyId))throw nodeError('CASE_NOT_FOUND');
  const row=await lockSceneCase(tx,input.caseId);
  if(!row||row.family_id!==input.familyId)throw nodeError('CASE_NOT_FOUND');
  const node=resolveRequestedDigitalUseNode(input.nodeCode);
  const path=input.nodeCode;
  const stream=path==='A5001'?'FAMILY_ALLIANCE_REVIEW':'PHONE_USE_CONTRACT_REVIEW';
  if(node.nodeCode!==path||node.stream!==stream||!node.entryMode.includes('USER_INITIATED')||
    !node.helpOrReentryRefs.includes('USER_TIMELINE_REVIEW'))throw nodeError('SCENE_NODE_UNREACHABLE');
  const gates=async()=>{
    await authorizeDigitalUseNodeResponse(tx,input);
    if(row.status==='CLOSED')throw nodeError('CASE_NOT_OPEN');
    assertNodeCasePreconditions(row,node,row.version);
    await assertOrdinaryProgressionAllowedRaw(tx,{caseId:input.caseId});
    await assertCurrentDigitalUseProblemFormulation(tx,input.caseId);
    const binding=await getScenePackageBinding(tx,input.caseId);
    if(binding!==DIGITAL_USE_PACKAGE_VERSION)throw nodeError(binding===null?'SCENE_NODE_UNREACHABLE':'STALE_SCENE_PACKAGE');
    const targetPersonId=await requireDigitalUseAssessmentTarget(tx,input.caseId);
    if(path==='A5001')await pinAndAssertFamilyAllianceGates(tx,input.caseId,input.actor.personId,targetPersonId);
    await assertBoundAssessmentCompliance(tx,{...input,targetPersonId});
    const current=await getSceneNodeState(tx,input.caseId,path,true);
    if(current&&(current.scene_package_version!==binding||current.source_node_code!==path))
      throw nodeError('STALE_SCENE_PACKAGE');
    if(current&&!['AVAILABLE','IN_PROGRESS','COMPLETED'].includes(current.status))throw nodeError('SCENE_NODE_UNREACHABLE');
    return {targetPersonId,expectedNodeRevision:current?.revision??0};
  };
  const first=await gates();
  const readSubject=()=>path==='A5001'?readA5001EntrySubject(tx,input):readA5002EntrySubject(tx,input);
  const subject=await readSubject();
  const scope={stream,scenePackageVersion:DIGITAL_USE_PACKAGE_VERSION} as const;
  const content=await readCurrentProfessionalReviewPresentation(provider,scope);
  const again=await gates();const subjectAgain=await readSubject();
  if(hashPayload(first)!==hashPayload(again)||hashPayload(subject)!==hashPayload(subjectAgain))
    throw nodeError('SCENE_RESPONSE_INVALID');
  if(path==='A5001')await revalidateFamilyAllianceGates(tx,input.caseId,input.actor.personId,first.targetPersonId);
  // Final owner release check: a changed selector or presentation cannot be output.
  const released=await readCurrentProfessionalReviewPresentation(provider,scope);
  if(hashPayload(content)!==hashPayload(released))throw nodeError('DEPENDENCY_UNAVAILABLE');
  await assertBoundAssessmentCompliance(tx,{...input,targetPersonId:first.targetPersonId});
  const common={kind:'READY' as const,caseId:input.caseId,actorPersonId:input.actor.personId,
   expectedCaseVersion:row.version,expectedScenePackageVersion:DIGITAL_USE_PACKAGE_VERSION,...first,...released};
  if(path==='A5001'&&'selectionRevision' in subject)
   return {...common,nodeCode:'A5001' as const,stream:'FAMILY_ALLIANCE_REVIEW' as const,
    expectedSelectionRevision:subject.selectionRevision,subject};
  if(path==='A5002'&&'contractId' in subject)return {...common,nodeCode:'A5002' as const,stream:'PHONE_USE_CONTRACT_REVIEW' as const,subject};
  throw nodeError('SCENE_RESPONSE_INVALID');
 });}catch(error){rethrowKnownBusinessError(error);}
}
