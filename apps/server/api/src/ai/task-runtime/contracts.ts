import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { TaskRole } from '../task-model-registry/index.js';

const taskRoles = {
  consultation_high_impact: true, consultation_normal: true, bounded_decision: true,
  background_extract: true, memory_extract: true, risk_review: true, rag_query: true,
} as const satisfies Record<TaskRole, true>;

const authorityId = z.string().max(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/)
  .refine(value => !['UNKNOWN', 'UNAVAILABLE', 'NOT_APPLICABLE'].includes(value.toUpperCase()));
// A1 bounds stored pin metadata at 512 ASCII characters. Slice 28 defines the
// grammar without a length ceiling. Never rewrite a pin to fit.
const modelPin = z.string().max(512)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*(?:[:/@][A-Za-z0-9][A-Za-z0-9._-]*)*$/)
  .refine(value => !/^(?:https?|wss?|ftp|file|data|ssh):/i.test(value) &&
    !/(?:^|[._:/@-])(?:latest|default|current|auto)$/i.test(value) &&
    !/^(?:unknown|unversioned|unpinned)$/i.test(value));
const revision = z.int().min(1).max(2_147_483_647);

export const taskSourceRef = z.strictObject({ id: authorityId, version: authorityId }).readonly();
const sources = z.array(taskSourceRef).max(64)
  .refine(refs => new Set(refs.map(ref => ref.id)).size === refs.length)
  .readonly();

const taskRequest = z.strictObject({
  runId: z.uuid(),
  messageId: z.uuid(),
  actorAccountId: z.uuid(),
  actorPersonId: z.uuid(),
  familyId: z.uuid(),
  caseId: z.uuid(),
  purpose: z.literal('FAMILY_MANAGEMENT'),
  taskName: z.enum([
    'extract_evidence', 'draft_problem_formulation', 'explain_formulation',
    'propose_plan', 'roleplay_child', 'support_execution_obstacle',
    'review_execution', 'extract_memory_candidate', 'risk_review', 'generate_response',
  ]),
  taskRole: z.enum(Object.keys(taskRoles) as TaskRole[]),
  taskOwnerVersion: authorityId,
  sessionEpoch: z.int().nonnegative(),
  sessionExpiresAt: z.iso.datetime(),
  caseVersion: revision,
  inputRevision: revision,
  contextRevision: authorityId,
  authorizationVersion: authorityId,
  policyVersion: authorityId,
  scenePackageVersion: authorityId,
  promptVersion: authorityId,
  modelRouteVersion: authorityId,
  consentVersion: authorityId,
  safetyVersion: authorityId,
  complianceVersion: authorityId,
  provider: authorityId,
  modelId: modelPin,
  modelRevision: modelPin,
  sources,
}).readonly();

export type AiTaskRequest = z.infer<typeof taskRequest>;
export type TaskSourceRef = z.infer<typeof taskSourceRef>;

export type AiTaskResult<Candidate> = Readonly<{
  runId: string;
  candidate: Candidate;
  provider: string;
  modelId: string;
  modelRevision: string;
  sourceRefs: readonly TaskSourceRef[];
  startedAt: string;
  completedAt: string;
  confidence?: number;
}>;

type TaskBinding =
  | { status: 'CURRENT'; request: AiTaskRequest }
  | { status: 'STALE' | 'UNKNOWN' };

/** Compare minimal metadata supplied by trusted owners without reporting rejected values. */
export function bindTaskRequest(proposed: unknown, currentOwnerBinding: unknown, nowMs: number): TaskBinding {
  const proposedRequest = taskRequest.safeParse(proposed);
  const current = taskRequest.safeParse(currentOwnerBinding);
  if (!proposedRequest.success || !current.success || !Number.isSafeInteger(nowMs) || nowMs < 0) {
    return { status: 'UNKNOWN' };
  }

  const { sources: proposedSources, ...proposedAuthority } = proposedRequest.data;
  const { sources: currentSources, ...currentAuthority } = current.data;
  const currentVersions = new Map(currentSources.map(ref => [ref.id, ref.version]));
  if (
    Date.parse(current.data.sessionExpiresAt) <= nowMs ||
    !isDeepStrictEqual(proposedAuthority, currentAuthority) ||
    proposedSources.length !== currentVersions.size ||
    proposedSources.some(ref => currentVersions.get(ref.id) !== ref.version)
  ) {
    return { status: 'STALE' };
  }
  return { status: 'CURRENT', request: current.data };
}

export function compareTaskRequest(proposed: unknown, currentOwnerBinding: unknown, nowMs: number) {
  return bindTaskRequest(proposed, currentOwnerBinding, nowMs).status;
}
