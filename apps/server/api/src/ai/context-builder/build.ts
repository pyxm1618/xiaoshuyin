import type { FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import type { Purpose } from '@xiaoshuyin/authorization';
import {
  assertOrdinaryProgressionAllowedRaw,
  getCaseById,
  getScenePackageBinding,
  SafetyError,
  type CaseRow,
} from '@xiaoshuyin/domain';
import { isKnownAuthorizationDenial, requireFamilyAction } from '../../authz.js';
import { assertIdentityContextMatches, withRlsTransaction } from '../../db/tx.js';
import { resolveTaskModelRoute } from '../task-model-registry/index.js';

type AuthenticatedActor = FastifyRequest['actor'];

interface OrdinaryControlScope {
  readonly familyId: string;
  readonly caseId: string;
  readonly purpose: Purpose;
  readonly assessmentScene: boolean;
}

interface OrdinaryControls {
  readonly familyId: string;
  readonly caseId: string;
  readonly status: CaseRow['status'];
  readonly phase: CaseRow['phase'];
  readonly version: number;
  readonly scenePackageVersion?: string;
}

type UnavailableControls = { status: 'DENIED' | 'DEPENDENCY_UNAVAILABLE' };
type RecheckResult =
  | UnavailableControls
  | { status: 'STALE' }
  | { status: 'CONTROLS_MATCHED'; controls: OrdinaryControls };

async function observeControls(
  pool: Pool,
  actor: NonNullable<AuthenticatedActor> & { personId: string },
  scope: OrdinaryControlScope,
): Promise<{ status: 'OBSERVED'; controls: OrdinaryControls } | UnavailableControls> {
  const { familyId, caseId, purpose, assessmentScene } = scope;
  const identity = { accountId: actor.accountId, personId: actor.personId, purpose };
  try {
    return await withRlsTransaction(
      pool,
      { ...identity, familyId, isolationLevel: 'REPEATABLE READ' },
      async (tx) => {
        await assertIdentityContextMatches(tx, identity);
        const authorization = { ...identity, familyId, caseId, resource: { type: 'CASE' as const, familyId, caseId } };
        await requireFamilyAction(tx, { ...authorization, action: 'CASE_READ' });
        if (assessmentScene) {
          await requireFamilyAction(tx, { ...authorization, action: 'CASE_READ_ASSESSMENT_SCENE' });
        }
        await assertOrdinaryProgressionAllowedRaw(tx, { caseId });
        const row = await getCaseById(tx, caseId);
        if (!row || row.id !== caseId || row.family_id !== familyId) return { status: 'DENIED' };
        const controls: OrdinaryControls = {
          familyId, caseId, status: row.status, phase: row.phase, version: row.version,
        };
        if (!assessmentScene) return { status: 'OBSERVED', controls };

        const scenePackageVersion = await getScenePackageBinding(tx, caseId);
        if (!scenePackageVersion) return { status: 'DEPENDENCY_UNAVAILABLE' };
        return { status: 'OBSERVED', controls: { ...controls, scenePackageVersion } };
      },
    );
  } catch (error) {
    const rlsDenied = error instanceof Error && 'code' in error && error.code === '42501' &&
      ['RLS_IDENTITY_CONTEXT_MISMATCH', 'FAMILY_MEMBERSHIP_REQUIRED'].includes(error.message);
    if (rlsDenied || isKnownAuthorizationDenial(error) || error instanceof SafetyError) {
      return { status: 'DENIED' };
    }
    return { status: 'DEPENDENCY_UNAVAILABLE' };
  }
}

/**
 * The application owner supplies its authenticated request actor at both
 * entries. Each entry establishes its own RLS transaction. A match describes
 * the ordinary controls at the second snapshot only.
 */
export async function beginControlObservation(
  pool: Pool,
  actor: AuthenticatedActor,
  scope: OrdinaryControlScope,
): Promise<UnavailableControls | {
  status: 'RECHECK_REQUIRED';
  recheck: (freshActor: AuthenticatedActor) => Promise<RecheckResult>;
}> {
  if (!actor?.personId || typeof scope?.assessmentScene !== 'boolean') return { status: 'DENIED' };
  const identity = { accountId: actor.accountId, personId: actor.personId };
  const exactScope = { ...scope };
  const first = await observeControls(pool, identity, exactScope);
  if (first.status !== 'OBSERVED') return first;
  let previous: OrdinaryControls | undefined = first.controls;

  return {
    status: 'RECHECK_REQUIRED',
    async recheck(freshActor) {
      const earlier = previous;
      previous = undefined;
      if (!earlier) return { status: 'STALE' };
      if (freshActor?.accountId !== identity.accountId || freshActor.personId !== identity.personId) {
        return { status: 'DENIED' };
      }
      const repeated = await observeControls(pool, identity, exactScope);
      if (repeated.status !== 'OBSERVED') return repeated;
      const current = repeated.controls;
      if (current.version !== earlier.version || current.phase !== earlier.phase ||
          current.status !== earlier.status || current.scenePackageVersion !== earlier.scenePackageVersion) {
        return { status: 'STALE' };
      }
      return { status: 'CONTROLS_MATCHED', controls: current };
    },
  };
}

/**
 * The trusted task owner supplies the bound request and clock. This entry
 * resolves budget metadata for controlled A2001 use only.
 */
export function resolveControlledRouteBudget(
  ownerRequest: Parameters<typeof resolveTaskModelRoute>[0],
  nowEpochMs: number | undefined,
) {
  if (nowEpochMs === undefined) return { status: 'REFUSED', reason: 'EVIDENCE_INVALID' } as const;
  const result = resolveTaskModelRoute(ownerRequest, nowEpochMs);
  if (result.status === 'REFUSED') return result;

  const use = ownerRequest.intendedUse;
  const { route } = result;
  const { contextBudget, operationalBudget } = route;
  if (route.taskRole !== 'bounded_decision' || use.purpose !== 'a2001_reply_intent' ||
      use.dataClass !== 'SYNTHETIC' || !use.externalProcessing || !use.requiredCapabilities.structuredOutput ||
      route.region !== 'cn-beijing' || !route.structuredOutput || route.streaming || route.toolCalling ||
      route.fallbackPolicy !== 'NONE' ||
      operationalBudget.max_foreground_calls !== 1 || operationalBudget.max_retries !== 0 ||
      contextBudget.memory_budget !== 0 || contextBudget.rag_budget !== 0 ||
      contextBudget.recent_conversation_budget !== 0) {
    return { status: 'REFUSED', reason: 'CONSTRAINT_MISMATCH' } as const;
  }

  return {
    status: 'ELIGIBLE',
    routeVersion: route.routeVersion,
    maxContextTokens: contextBudget.max_context_tokens,
    reservedOutputTokens: contextBudget.reserved_output_tokens,
    maxInputTokens: Math.min(
      operationalBudget.max_input_tokens,
      contextBudget.max_context_tokens - contextBudget.reserved_output_tokens,
    ),
    memoryTokens: contextBudget.memory_budget,
    ragTokens: contextBudget.rag_budget,
    recentConversationTokens: contextBudget.recent_conversation_budget,
    operationalBudget,
  } as const;
}
