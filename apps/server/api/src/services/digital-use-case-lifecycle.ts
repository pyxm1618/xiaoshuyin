/**
 * Digital Use vertical lifecycle authority.
 *
 * Case phase is Common Core coarse business-progress truth. Scene manifest
 * phase metadata is descriptive and must never become a second Case phase
 * machine. This seam therefore expresses only the minimum Common Core phase
 * required by each Digital Use lifecycle cohort and keeps later phases legal.
 */
import type pg from 'pg';
import {
  getLatestSceneArtifact,
  getSceneNodeState,
  lockCurrentProblemFormulation,
  type SceneArtifactRow,
  type SceneCaseRow,
  type SceneNodeStateRow,
  type StoredSceneRef,
} from '@xiaoshuyin/domain';
import {
  hasMeaningfulDigitalUseTimeline,
  TIMELINE_REQUIRED_REASON,
  TIMELINE_REPAIRED_REASON,
  type DigitalUseNodeManifestEntry,
} from '@xiaoshuyin/scenes/digital-use';
import { toHttpError } from '../plugins/error-handler.js';
import { isUsableProblemFormulationExecutionBasis } from './problem-formulations.js';

const CASE_PHASE_ORDER = [
  'INTAKE',
  'ASSESSMENT',
  'PROBLEM_FORMULATION',
  'GOALS',
  'PLANNING',
  'EXECUTION',
  'REVIEW',
  'MAINTENANCE',
  'CLOSED',
] as const;

type CasePhase = (typeof CASE_PHASE_ORDER)[number];

const FORMULATION_FLOW_NODES = new Set([
  'A2003',
  'A2004',
  'A2005',
  'A2006',
  'A2007',
  'A2008',
  'A2009',
  'A2010',
]);

function lifecycleError(code: string): never {
  // Only this observed lifecycle gate was erroneously escaping as a 500.
  // Unrelated exceptions (including actual database errors) still propagate.
  if (code === 'PROBLEM_FORMULATION_REQUIRED') {
    throw Object.assign(new Error(code), toHttpError(code));
  }
  throw Object.assign(new Error(code), { code });
}

/**
 * Streams whose business progress requires the Case to have reached GOALS.
 *
 * The `*_REVIEW` cohorts are the authoritative Manifest review streams
 * (A5001 / A5002). They are real stream identities and must be recognised
 * here directly: callers may never substitute a sibling stream identity to
 * obtain the required minimum phase.
 */
const GOALS_MINIMUM_STREAMS = new Set([
  'FAMILY_ALLIANCE',
  'PHONE_USE_CONTRACT',
  'FAMILY_ALLIANCE_REVIEW',
  'PHONE_USE_CONTRACT_REVIEW',
]);

export function minimumDigitalUseCasePhase(
  node: Pick<DigitalUseNodeManifestEntry, 'nodeCode' | 'stream'>
): 'ASSESSMENT' | 'PROBLEM_FORMULATION' | 'GOALS' {
  if (node.stream !== undefined && GOALS_MINIMUM_STREAMS.has(node.stream)) {
    return 'GOALS';
  }
  if (FORMULATION_FLOW_NODES.has(node.nodeCode)) {
    return 'PROBLEM_FORMULATION';
  }
  return 'ASSESSMENT';
}

export function isCasePhaseAtLeast(
  actual: CasePhase,
  minimum: CasePhase
): boolean {
  return CASE_PHASE_ORDER.indexOf(actual) >= CASE_PHASE_ORDER.indexOf(minimum);
}

export function assertDigitalUseCaseLifecycle(
  caseRow: Pick<SceneCaseRow, 'status' | 'phase' | 'is_primary' | 'version'>,
  node: Pick<DigitalUseNodeManifestEntry, 'nodeCode' | 'stream'>,
  expectedCaseVersion: number
): void {
  if (caseRow.status === 'CLOSED') lifecycleError('CASE_CLOSED');
  if (caseRow.status === 'SAFETY_HOLD') lifecycleError('SAFETY_HOLD_BLOCKED');
  if (caseRow.status !== 'OPEN') lifecycleError('CASE_NOT_OPEN');
  if (!caseRow.is_primary) lifecycleError('CASE_NOT_PRIMARY');
  if (caseRow.version !== expectedCaseVersion) lifecycleError('STALE_CASE_VERSION');

  const minimum = minimumDigitalUseCasePhase(node);
  if (!isCasePhaseAtLeast(caseRow.phase, minimum)) {
    lifecycleError('CASE_PHASE_CONFLICT');
  }
}

/**
 * Shared stream gate. Family Alliance and Phone Use Contract both require the
 * same current CONFIRMED Problem Formulation authority, independent of their
 * parallel Scene progression.
 */
export async function assertCurrentDigitalUseProblemFormulation(
  tx: pg.PoolClient,
  caseId: string,
  scope: 'FAMILY_MANAGEMENT' | 'AUTHORIZED_CONTRACT_CONFIRMATION' = 'FAMILY_MANAGEMENT'
): Promise<void> {
  const formulation = await lockCurrentProblemFormulation(tx, caseId);
  // An authorized child confirms the shared contract and consumes only the
  // validity of the manager's formulation basis.
  if (!formulation || !await isUsableProblemFormulationExecutionBasis(tx, formulation, scope)) {
    lifecycleError('PROBLEM_FORMULATION_REQUIRED');
  }
}

function referencesArtifact(refs: readonly StoredSceneRef[], id: string): boolean {
  return refs.some((ref) => ref.type === 'SCENE_ARTIFACT' && ref.id === id);
}

function solutionSummaryReferencesTimeline(
  summary: SceneArtifactRow,
  timeline: SceneArtifactRow,
  packageVersion: string
): boolean {
  return (
    summary.artifact_type === 'SOLUTION_SUMMARY' &&
    summary.source_node_code === 'A2010' &&
    summary.scene_package_version === packageVersion &&
    summary.schema_version === 'v1' &&
    timeline.artifact_type === 'TIMELINE' &&
    timeline.source_node_code === 'A2007' &&
    timeline.scene_package_version === packageVersion &&
    timeline.schema_version === 'v1' &&
    timeline.family_id === summary.family_id &&
    timeline.case_id === summary.case_id &&
    summary.data.derivedFromTimelineArtifactId === timeline.id &&
    referencesArtifact(summary.source_refs, timeline.id)
  );
}

export function solutionSummaryUsesTimeline(
  summary: SceneArtifactRow, timeline: SceneArtifactRow, packageVersion: string
): boolean {
  return solutionSummaryReferencesTimeline(summary, timeline, packageVersion) &&
    hasMeaningfulDigitalUseTimeline(timeline.data.timeline);
}

export function canRefreshLegacySummary(
  completion: SceneNodeStateRow, summary: SceneArtifactRow | null, actorPersonId: string | null
): boolean {
  return completion.node_code === 'A2010' && completion.status === 'COMPLETED' &&
    summary !== null && summary.source_node_code === 'A2010' &&
    summary.owner_person_id === actorPersonId && !Object.hasOwn(summary.data, 'document') &&
    referencesArtifact(completion.output_refs, summary.id);
}

type SolutionStageBasis =
  | { status: 'UNRECORDED' | 'INCOMPLETE' | 'INVALID' }
  | { status: 'READY'; summary: SceneArtifactRow };

/** The caller already holds the Case write lock shared by both streams and Goal. */
export async function readDigitalUseSolutionStageBasis(
  tx: pg.PoolClient,
  caseId: string,
  packageVersion: string,
  completion: SceneNodeStateRow | null
): Promise<SolutionStageBasis> {
  const timeline = await getLatestSceneArtifact(tx, caseId, 'TIMELINE');
  const summary = await getLatestSceneArtifact(tx, caseId, 'SOLUTION_SUMMARY');
  return digitalUseSolutionStageBasis(packageVersion, completion, timeline, summary);
}

export function digitalUseSolutionStageBasis(
  packageVersion: string, completion: SceneNodeStateRow | null,
  timeline: SceneArtifactRow | null, summary: SceneArtifactRow | null
): SolutionStageBasis {
  // A generic scene-artifact dependency alone is not a solution-stage chain.
  // Both generations of A2007 persisted the user input under the timeline key.
  if (
    (timeline === null || !Object.hasOwn(timeline.data, 'timeline')) &&
    summary === null &&
    !completion?.input_refs.some((ref) => ref.type === 'SCENE_ARTIFACT') &&
    !completion?.output_refs.some((ref) => ref.type === 'SCENE_ARTIFACT') &&
    !completion?.branch_reason_codes.includes(TIMELINE_REQUIRED_REASON)
  ) {
    return { status: 'UNRECORDED' };
  }
  if (completion?.status !== 'COMPLETED' || completion.scene_package_version !== packageVersion) {
    return { status: 'INCOMPLETE' };
  }
  if (
    !timeline ||
    !summary ||
    !solutionSummaryUsesTimeline(summary, timeline, packageVersion) ||
    !referencesArtifact(completion.input_refs, timeline.id) ||
    !referencesArtifact(completion.output_refs, summary.id)
  ) {
    return { status: 'INVALID' };
  }
  return { status: 'READY', summary };
}

/** The write path can repair only the owner's linked A2007/A2010 history. */
export function historicalSolutionCorrectionNode(
  packageVersion: string, nodes: readonly SceneNodeStateRow[], timeline: SceneArtifactRow | null,
  summary: SceneArtifactRow | null, actorPersonId: string | null
): 'A2007' | 'A2010' | null {
  const completion = nodes.find((node) => node.node_code === 'A2010');
  const timelineNode = nodes.find((node) => node.node_code === 'A2007');
  if (!completion || !timelineNode || !timeline || !summary || !actorPersonId ||
      completion.scene_package_version !== packageVersion || timelineNode.scene_package_version !== packageVersion ||
      timeline.owner_person_id !== actorPersonId || summary.owner_person_id !== actorPersonId ||
      !referencesArtifact(completion.input_refs, timeline.id)) return null;

  if (completion.status === 'IN_PROGRESS') {
    if (completion.branch_reason_codes.includes(TIMELINE_REQUIRED_REASON) &&
        timelineNode.status === 'IN_PROGRESS' && timelineNode.branch_reason_codes.includes(TIMELINE_REQUIRED_REASON)) {
      return 'A2007';
    }
    if (completion.branch_reason_codes.includes(TIMELINE_REPAIRED_REASON) &&
        timelineNode.status === 'COMPLETED' && referencesArtifact(timelineNode.output_refs, timeline.id)) {
      return 'A2010';
    }
  }
  if (canRefreshLegacySummary(completion, summary, actorPersonId) &&
      timelineNode.status === 'COMPLETED' && referencesArtifact(timelineNode.output_refs, timeline.id) &&
      solutionSummaryReferencesTimeline(summary, timeline, packageVersion)) return 'A2010';
  return null;
}

export async function assertRecordedDigitalUseSolutionStage(
  tx: pg.PoolClient,
  caseId: string,
  packageVersion: string
): Promise<StoredSceneRef | undefined> {
  const completion = await getSceneNodeState(tx, caseId, 'A2010', true);
  const basis = await readDigitalUseSolutionStageBasis(tx, caseId, packageVersion, completion);
  if (basis.status === 'UNRECORDED') return undefined;
  if (basis.status !== 'READY') {
    const error = toHttpError(
      'CASE_PHASE_CONFLICT',
      'Review the Digital Use timeline and regenerate the solution summary before continuing'
    );
    throw Object.assign(new Error(error.message), error);
  }
  return { type: 'SCENE_ARTIFACT', id: basis.summary.id };
}
