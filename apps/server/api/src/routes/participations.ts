/**
 * Slice 4 — Case Participant Core routes.
 *
 * Exactly six operations. Routes orchestrate only; all case_participants SQL
 * lives in packages/domain/src/participants.ts.
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import {
  AcceptParticipationRequest,
  CreateParticipationInviteRequest,
  CreateParticipationInviteResponse,
  DeclineParticipationRequest,
  ErrorSchema,
  GoalResponsibilityParticipationReceipt,
  GoalResponsibilityParticipationRequest,
  InternalError,
  InvitationNotAvailableError,
  OwnActiveParticipationIdsResponse,
  ParticipationAlreadyExistsError,
  ParticipationInvitePublicView,
  ParticipationNotFoundError,
  ParticipationResource,
  ParticipationResponseDto,
  ParticipationStateConflictError,
  ParticipationTargetIneligibleError,
  ParticipationValidationError,
  UnauthenticatedError,
  WithdrawParticipationRequest,
  CreateParticipationResponseRequest,
} from '@xiaoshuyin/contracts';
import {
  allocateParticipationId,
  activateParticipation,
  buildParticipationAcceptRequestHash,
  buildParticipationInviteCreateRequestHash,
  buildParticipationResourceCommandHash,
  declineParticipation,
  deriveParticipationInviteToken,
  getCaseById,
  getOwnParticipationByTokenHash,
  getParticipationById,
  getPublicParticipationInvite,
  hasLiveParticipation,
  hashParticipationInviteToken,
  hashPayload,
  insertParticipationAudit,
  insertParticipationInvite,
  isFamilyMember,
  isParticipationProcessingAllowed,
  listOwnActiveParticipationCandidates,
  lockParticipationById,
  lockExpiredPendingParticipationByCasePerson,
  materializeParticipationExpiry,
  PARTICIPATION_NOTICE,
  planParticipationCommand,
  withdrawParticipation,
  type LockedParticipationRow,
  type ParticipationAuthorizationFacts,
  type ParticipationRow,
} from '@xiaoshuyin/domain';
import { authorize } from '@xiaoshuyin/authorization';
import {
  assertIdentityContextMatches,
  setFamilyContext,
  withIdentityTransaction,
  setInviteTokenContext,
  withInviteTokenTransaction,
  withRlsTransaction,
} from '../db/tx.js';
import { requireCurrentFamily } from '../family-context.js';
import {
  isKnownAuthorizationDenial,
  requireFamilyAction,
} from '../authz.js';
import {
  lockIdempotentCommandInTransaction,
  runLockedIdempotentCommandInTransaction,
  participationInviteSnapshot,
  rehydrateParticipationInviteReplay,
  runIdempotentCommand,
  runIdempotentCommandInTransaction,
  sendCommandOutcome,
  type CommandResponse,
  type CommandOutcome,
  type IdempotentCommandConfig,
} from '../idempotency.js';
import { toHttpError } from '../plugins/error-handler.js';
import { executeGoalResponsibilityCommand } from '../services/goal-responsibility.js';
import { recordDialogueMessage } from '../../../../../packages/domain/src/internal/message-writer.js';

const TAG = ['participation'];
const BEARER = [{ bearerAuth: [] }];
const IdParams = z.object({ id: z.string().meta({ format: 'uuid' }) });
const ParticipationIdParams = z.object({ id: z.string().uuid() });
const ParticipationResponseRequest = z.union([
  CreateParticipationResponseRequest,
  GoalResponsibilityParticipationRequest,
]);
const TokenParams = z.object({ token: z.string() });
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ParticipationRouteOptions {
  inviteTtlSeconds: number;
  inviteTokenSecret: string;
  sessionSecret: string;
}

function typedError(code: string, message: string): Error & {
  statusCode: number;
  code: string;
} {
  const mapped = toHttpError(code, message);
  return Object.assign(new Error(mapped.message), mapped);
}

function caseNotFound(): Error {
  return typedError('CASE_NOT_FOUND', 'Case not found');
}

function targetIneligible(): Error {
  return typedError('PARTICIPATION_TARGET_INELIGIBLE', 'Participation target is not eligible');
}

function participationNotFound(): Error {
  return typedError('PARTICIPATION_NOT_FOUND', 'Participation not found');
}

function invitationUnavailable(): Error {
  return typedError('INVITATION_NOT_AVAILABLE', 'Invitation not available');
}

function stateConflict(state: ParticipationRow['state']): CommandResponse {
  return {
    status: 409,
    body: {
      code: 'PARTICIPATION_STATE_CONFLICT',
      message: 'Participation state conflict',
      currentState: state,
    },
  };
}

function isLiveUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === '23505' &&
    (error as { constraint?: unknown }).constraint ===
      'case_participants_one_live_per_case_person'
  );
}

function participationBody(row: ParticipationRow) {
  return {
    id: row.id,
    caseId: row.case_id,
    personId: row.person_id,
    state: row.state,
    createdAt: new Date(row.created_at).toISOString(),
    acceptedAt: row.accepted_at ? new Date(row.accepted_at).toISOString() : null,
    declinedAt: row.declined_at ? new Date(row.declined_at).toISOString() : null,
    expiredAt: row.expired_at ? new Date(row.expired_at).toISOString() : null,
    withdrawnAt: row.withdrawn_at ? new Date(row.withdrawn_at).toISOString() : null,
  };
}

function inviteCreateBody(row: ParticipationRow, token: string) {
  return {
    participationId: row.id,
    caseId: row.case_id,
    personId: row.person_id,
    state: 'PENDING' as const,
    inviteToken: token,
    expiresAt: new Date(row.invite_expires_at).toISOString(),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

async function rehydrateVerifiedInviteReplay(
  pool: pg.Pool,
  outcome: Awaited<ReturnType<typeof runIdempotentCommand>>,
  input: {
    familyId: string;
    accountId: string;
    personId: string;
    secret: string;
  }
) {
  if (outcome.action !== 'REPLAY' || outcome.status !== 201) return outcome;

  if (
    typeof outcome.body !== 'object' ||
    outcome.body === null ||
    typeof (outcome.body as { participationId?: unknown }).participationId !== 'string'
  ) {
    throw typedError('INTERNAL_ERROR', 'Invalid participation invite replay snapshot');
  }

  const participationId=(outcome.body as { participationId: string }).participationId;
  const stored=await withRlsTransaction(
    pool,
    {
      familyId: input.familyId,
      accountId: input.accountId,
      personId: input.personId,
      purpose: 'FAMILY_MANAGEMENT',
    },
    (tx)=>getParticipationById(tx,participationId)
  );
  if (!stored) {
    throw typedError('INTERNAL_ERROR', 'Participation replay resource missing');
  }

  const hydrated=rehydrateParticipationInviteReplay(outcome,input.secret);
  if (hydrated.action !== 'REPLAY') {
    throw typedError('INTERNAL_ERROR', 'Invalid participation invite replay outcome');
  }
  const token=(hydrated.body as { inviteToken?: unknown }).inviteToken;
  if (
    typeof token !== 'string' ||
    hashParticipationInviteToken(token) !== stored.invite_token_hash
  ) {
    // Deployment secret changed (or snapshot/resource corruption). Never
    // silently emit a different bearer capability for an old idempotency key.
    throw typedError('INTERNAL_ERROR', 'Participation replay token mismatch');
  }
  return hydrated;
}

async function recordExpiry(
  tx: pg.PoolClient,
  locked: ParticipationRow,
  accountId: string,
  materializedOnAccess = true
): Promise<ParticipationRow | null> {
  const expired = await materializeParticipationExpiry(tx, locked.id);
  if (!expired) return null;
  await insertParticipationAudit(tx, {
    familyId: expired.family_id,
    actorAccountId: accountId,
    participationId: expired.id,
    eventType: 'PARTICIPATION_EXPIRED',
    metadata: {
      caseId: expired.case_id,
      personId: expired.person_id,
      fromState: 'PENDING',
      toState: 'EXPIRED',
      expiresAt: new Date(expired.invite_expires_at).toISOString(),
      materializedOnAccess,
    },
  });
  return expired;
}

function selfDecision(
  accountId: string,
  personId: string,
  row: ParticipationAuthorizationFacts,
  action:
    | 'PARTICIPATION_READ_SELF'
    | 'PARTICIPATION_ACCEPT_SELF'
    | 'PARTICIPATION_DECLINE_SELF'
    | 'PARTICIPATION_WITHDRAW_SELF'
) {
  return authorize({
    actor: { accountId, personId },
    product: 'V1',
    family: null,
    case: null,
    participation: {
      participationId: row.id,
      familyId: row.family_id,
      caseId: row.case_id,
      personId: row.person_id,
      state: row.state,
    },
    resource: { type: 'PARTICIPATION', participationId: row.id },
    action,
    purpose: 'PARTICIPATION',
  });
}

function requireSelfDecision(...args: Parameters<typeof selfDecision>): void {
  if (selfDecision(...args).decision === 'DENY') throw participationNotFound();
}

async function resolveOwnByToken(
  pool: pg.Pool,
  accountId: string,
  personId: string,
  tokenHash: string
): Promise<ParticipationRow> {
  const row = await withIdentityTransaction(
    pool,
    { accountId, purpose: 'PARTICIPATION' },
    async (tx) => {
      await setInviteTokenContext(tx, tokenHash);
      return getOwnParticipationByTokenHash(tx, tokenHash);
    }
  );
  if (!row) throw participationNotFound();
  requireSelfDecision(accountId, personId, row, 'PARTICIPATION_ACCEPT_SELF');
  return row;
}

async function runSelfStateCommand(
  tx: pg.PoolClient,
  input: {
    accountId: string;
    personId: string;
    participationId: string;
    action:
      | 'PARTICIPATION_ACCEPT_SELF'
      | 'PARTICIPATION_DECLINE_SELF'
      | 'PARTICIPATION_WITHDRAW_SELF';
    command: 'ACCEPT' | 'DECLINE' | 'WITHDRAW';
    requireCompliance: boolean;
  }
): Promise<CommandResponse> {
  const visible = await getParticipationById(tx, input.participationId);
  if (!visible) throw participationNotFound();
  requireSelfDecision(
    input.accountId,
    input.personId,
    visible,
    input.action
  );

  await setFamilyContext(
    tx,
    visible.family_id,
    input.personId,
    'PARTICIPATION'
  );
  if (input.command === 'WITHDRAW') {
    await tx.query('SELECT app.lock_goal_responsibility_family($1::uuid)', [visible.id]);
  }

  const locked = await lockParticipationById(tx, visible.id);
  if (!locked) throw participationNotFound();
  requireSelfDecision(
    input.accountId,
    input.personId,
    locked,
    input.action
  );

  if (locked.state === 'PENDING') {
    const expired = await recordExpiry(tx, locked, input.accountId);
    if (expired) return stateConflict('EXPIRED');
  }

  const plan = planParticipationCommand(
    locked.state,
    input.command,
    locked.invite_expires_at,
    (locked as LockedParticipationRow).database_now
  );

  if (plan.action === 'CONVERGED') {
    return { status: 200, body: participationBody(locked) };
  }
  if (plan.action === 'CONFLICT' || plan.action === 'EXPIRE_AND_CONFLICT') {
    return stateConflict(plan.currentState);
  }

  if (input.command === 'ACCEPT') {
    const caseRow = await getCaseById(tx, locked.case_id);
    if (!caseRow) throw participationNotFound();
    if (caseRow.status === 'CLOSED') {
      throw typedError('CASE_CLOSED', 'Case is closed');
    }
  }

  if (
    input.command === 'ACCEPT' &&
    input.requireCompliance &&
    !(await isParticipationProcessingAllowed(tx, locked.person_id))
  ) {
    throw participationNotFound();
  }

  let changed: ParticipationRow | null = null;
  let event:
    | 'PARTICIPATION_ACCEPTED'
    | 'PARTICIPATION_DECLINED'
    | 'PARTICIPATION_WITHDRAWN';
  if (input.command === 'ACCEPT') {
    changed = await activateParticipation(tx, locked.id);
    event = 'PARTICIPATION_ACCEPTED';
  } else if (input.command === 'DECLINE') {
    changed = await declineParticipation(tx, locked.id);
    event = 'PARTICIPATION_DECLINED';
  } else {
    changed = await withdrawParticipation(tx, locked.id);
    event = 'PARTICIPATION_WITHDRAWN';
  }

  // The deadline can cross between lock/check and the conditional UPDATE.
  if (!changed && locked.state === 'PENDING') {
    const expired = await recordExpiry(tx, locked, input.accountId);
    if (expired) return stateConflict('EXPIRED');
  }
  if (!changed) {
    throw Object.assign(new Error('Participation transition lost after row lock'), {
      statusCode: 500,
      code: 'INTERNAL_ERROR',
    });
  }

  await insertParticipationAudit(tx, {
    familyId: changed.family_id,
    actorAccountId: input.accountId,
    participationId: changed.id,
    eventType: event,
    metadata: {
      caseId: changed.case_id,
      personId: changed.person_id,
      fromState: plan.from,
      toState: plan.to,
    },
  });

  return { status: 200, body: participationBody(changed) };
}

export function registerParticipationRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  options: ParticipationRouteOptions
) {
  app.post(
    '/api/v1/cases/:id/participation-invites',
    {
      onRequest: app.authenticate,
      schema: {
        operationId: 'createParticipationInvite',
        summary: 'Create a Case participation invitation',
        tags: TAG,
        security: BEARER,
        params: IdParams,
        body: CreateParticipationInviteRequest,
        response: {
          201: CreateParticipationInviteResponse,
          401: ErrorSchema,
          403: ParticipationTargetIneligibleError,
          404: ErrorSchema,
          409: z.union([ParticipationAlreadyExistsError, ErrorSchema]),
          422: ParticipationValidationError,
          500: ErrorSchema,
        },
      },
    },
    async (req, reply: FastifyReply) => {
      const actor = req.actor;
      if (!actor?.accountId || !actor.personId) throw typedError('UNAUTHENTICATED', 'Unauthenticated');

      const parsed = CreateParticipationInviteRequest.safeParse(req.body ?? {});
      if (!parsed.success) throw typedError('VALIDATION_ERROR', 'Invalid request body');
      const caseId = (req.params as { id: string }).id;
      if (!UUID_PATTERN.test(caseId)) throw caseNotFound();

      const familyId = await withIdentityTransaction(
        pool,
        { accountId: actor.accountId, purpose: 'FAMILY_MANAGEMENT' },
        (tx) => requireCurrentFamily(tx, actor.personId!)
      );

      const requestHash = buildParticipationInviteCreateRequestHash({
        familyId,
        caseId,
        personId: parsed.data.personId,
      });

      const outcome = await withRlsTransaction(
        pool,
        {
          familyId,
          accountId: actor.accountId,
          personId: actor.personId,
          purpose: 'FAMILY_MANAGEMENT',
        },
        async (tx) => {
          // Frozen create-invite order
          // (contracts/authorization-rls-and-idempotency.md §6.1 steps 3–5):
          // read the current Family manager fact and authorize
          // PARTICIPATION_INVITE_CREATE BEFORE any idempotency REPLAY /
          // MISMATCH decision. An unexpected authorization-fact failure
          // therefore propagates to the generic 500 handler and can never be
          // bypassed by an already-persisted exact replay snapshot.
          try {
            await requireFamilyAction(tx, {
              accountId: actor.accountId,
              personId: actor.personId!,
              familyId,
              caseId,
              action: 'PARTICIPATION_INVITE_CREATE',
              purpose: 'FAMILY_MANAGEMENT',
              resource: { type: 'CASE', familyId, caseId },
            });
          } catch (error) {
            if (isKnownAuthorizationDenial(error)) throw caseNotFound();
            throw error;
          }

          // Only after authorization: idempotency lock → lookup → decision,
          // then the business mutation in this same RLS transaction.
          return runIdempotentCommandInTransaction(
            tx,
            {
              accountId: actor.accountId,
              personId: actor.personId!,
              purpose: 'FAMILY_MANAGEMENT',
              commandType: 'PARTICIPATION_INVITE_CREATE',
              idempotencyKey: parsed.data.idempotencyKey,
              requestHash,
              persistResponseBody: participationInviteSnapshot,
            },
            async (tx) => {
              const caseRow = await getCaseById(tx, caseId);
              if (!caseRow) throw caseNotFound();
              if (caseRow.status === 'CLOSED') {
                throw typedError('CASE_CLOSED', 'Case is closed');
              }

              const targetMember = await isFamilyMember(tx, familyId, parsed.data.personId);
              if (!targetMember) throw targetIneligible();
              if (!(await isParticipationProcessingAllowed(tx, parsed.data.personId))) {
                throw targetIneligible();
              }

              // Normalize the one stale PENDING row under a real row lock before
              // evaluating the live-participation uniqueness rule. The existing
              // expiry transition + audit remain the sole state-change seam.
              const stalePending = await lockExpiredPendingParticipationByCasePerson(
                tx,
                caseId,
                parsed.data.personId
              );
              if (stalePending) {
                await recordExpiry(tx, stalePending, actor.accountId, false);
              }

              if (await hasLiveParticipation(tx, caseId, parsed.data.personId)) {
                return {
                  status: 409,
                  body: {
                    code: 'PARTICIPATION_ALREADY_EXISTS',
                    message: 'Participation already exists',
                  },
                };
              }

              const participationId = await allocateParticipationId(tx);
              const inviteToken = deriveParticipationInviteToken(
                options.inviteTokenSecret,
                participationId
              );
              const inviteTokenHash = hashParticipationInviteToken(inviteToken);

              let row: ParticipationRow;
              try {
                row = await insertParticipationInvite(tx, {
                  id: participationId,
                  familyId,
                  caseId,
                  personId: parsed.data.personId,
                  inviteTokenHash,
                  ttlSeconds: options.inviteTtlSeconds,
                  createdByPersonId: actor.personId!,
                });
              } catch (error) {
                if (isLiveUniqueViolation(error)) {
                  return {
                    status: 409,
                    body: {
                      code: 'PARTICIPATION_ALREADY_EXISTS',
                      message: 'Participation already exists',
                    },
                  };
                }
                throw error;
              }

              await insertParticipationAudit(tx, {
                familyId,
                actorAccountId: actor.accountId,
                participationId: row.id,
                eventType: 'PARTICIPATION_INVITE_CREATED',
                metadata: {
                  caseId: row.case_id,
                  personId: row.person_id,
                  state: 'PENDING',
                  expiresAt: new Date(row.invite_expires_at).toISOString(),
                },
              });

              return { status: 201, body: inviteCreateBody(row, inviteToken) };
            }
          );
        }
      );

      return sendCommandOutcome(
        reply,
        await rehydrateVerifiedInviteReplay(pool, outcome, {
          familyId,
          accountId: actor.accountId,
          personId: actor.personId,
          secret: options.inviteTokenSecret,
        })
      );
    }
  );

  app.get(
    '/api/v1/participation-invites/:token',
    {
      exposeHeadRoute: false,
      schema: {
        operationId: 'getParticipationInvite',
        summary: 'Read the public participation invitation view',
        tags: TAG,
        params: TokenParams,
        response: {
          200: ParticipationInvitePublicView,
          404: InvitationNotAvailableError,
          500: ErrorSchema,
        },
      },
    },
    async (req, reply: FastifyReply) => {
      const token = (req.params as { token: string }).token;
      if (token.length < 1 || token.length > 256) throw invitationUnavailable();
      const tokenHash = hashParticipationInviteToken(token);
      const row = await withInviteTokenTransaction(
        pool,
        { tokenHash },
        (tx) => getPublicParticipationInvite(tx)
      );
      if (!row) throw invitationUnavailable();
      return reply.status(200).send({
        participationId: row.participation_id,
        state: 'PENDING',
        expiresAt: new Date(row.expires_at).toISOString(),
        notice: PARTICIPATION_NOTICE,
      });
    }
  );

  app.post(
    '/api/v1/participation-invites/:token/accept',
    {
      onRequest: app.authenticate,
      schema: {
        operationId: 'acceptParticipationInvite',
        summary: 'Accept a participation invitation',
        tags: TAG,
        security: BEARER,
        params: TokenParams,
        body: AcceptParticipationRequest,
        response: {
          200: ParticipationResource,
          401: ErrorSchema,
          404: ParticipationNotFoundError,
          409: z.union([ParticipationStateConflictError, ErrorSchema]),
          422: ParticipationValidationError,
          500: ErrorSchema,
        },
      },
    },
    async (req, reply: FastifyReply) => {
      const actor = req.actor;
      if (!actor?.accountId || !actor.personId) throw typedError('UNAUTHENTICATED', 'Unauthenticated');
      const parsed = AcceptParticipationRequest.safeParse(req.body ?? {});
      if (!parsed.success) throw typedError('VALIDATION_ERROR', 'Invalid request body');
      const token = (req.params as { token: string }).token;
      if (token.length < 1 || token.length > 256) throw participationNotFound();
      const inviteTokenHash = hashParticipationInviteToken(token);

      const prelim = await resolveOwnByToken(
        pool,
        actor.accountId,
        actor.personId,
        inviteTokenHash
      );
      const requestHash = buildParticipationAcceptRequestHash({
        inviteTokenHash,
        participationId: prelim.id,
      });

      const outcome = await runIdempotentCommand(
        pool,
        {
          accountId: actor.accountId,
          personId: actor.personId,
          purpose: 'PARTICIPATION',
          commandType: 'PARTICIPATION_ACCEPT',
          idempotencyKey: parsed.data.idempotencyKey,
          requestHash,
        },
        async (tx) => {
          await setInviteTokenContext(tx, inviteTokenHash);
          const current = await getOwnParticipationByTokenHash(tx, inviteTokenHash);
          if (!current || current.id !== prelim.id) throw participationNotFound();
          return runSelfStateCommand(tx, {
            accountId: actor.accountId,
            personId: actor.personId!,
            participationId: current.id,
            action: 'PARTICIPATION_ACCEPT_SELF',
            command: 'ACCEPT',
            requireCompliance: true,
          });
        }
      );
      return sendCommandOutcome(reply, outcome);
    }
  );

  app.post(
    '/api/v1/participations/:id/decline',
    {
      onRequest: app.authenticate,
      schema: {
        operationId: 'declineParticipation',
        summary: 'Decline a participation invitation',
        tags: TAG,
        security: BEARER,
        params: IdParams,
        body: DeclineParticipationRequest,
        response: {
          200: ParticipationResource,
          401: ErrorSchema,
          404: ParticipationNotFoundError,
          409: z.union([ParticipationStateConflictError, ErrorSchema]),
          422: ParticipationValidationError,
          500: ErrorSchema,
        },
      },
    },
    async (req, reply: FastifyReply) => {
      const actor = req.actor;
      if (!actor?.accountId || !actor.personId) throw typedError('UNAUTHENTICATED', 'Unauthenticated');
      const parsed = DeclineParticipationRequest.safeParse(req.body ?? {});
      if (!parsed.success) throw typedError('VALIDATION_ERROR', 'Invalid request body');
      const participationId = (req.params as { id: string }).id;
      if (!UUID_PATTERN.test(participationId)) throw participationNotFound();

      const prelim = await withIdentityTransaction(
        pool,
        { accountId: actor.accountId, purpose: 'PARTICIPATION' },
        (tx) => getParticipationById(tx, participationId)
      );
      if (!prelim) throw participationNotFound();
      requireSelfDecision(actor.accountId, actor.personId, prelim, 'PARTICIPATION_DECLINE_SELF');

      const outcome = await runIdempotentCommand(
        pool,
        {
          accountId: actor.accountId,
          personId: actor.personId,
          purpose: 'PARTICIPATION',
          commandType: 'PARTICIPATION_DECLINE',
          idempotencyKey: parsed.data.idempotencyKey,
          requestHash: buildParticipationResourceCommandHash(participationId),
        },
        (tx) =>
          runSelfStateCommand(tx, {
            accountId: actor.accountId,
            personId: actor.personId!,
            participationId,
            action: 'PARTICIPATION_DECLINE_SELF',
            command: 'DECLINE',
            requireCompliance: false,
          })
      );
      return sendCommandOutcome(reply, outcome);
    }
  );

  app.post(
    '/api/v1/participations/:id/withdraw',
    {
      onRequest: app.authenticate,
      schema: {
        operationId: 'withdrawParticipation',
        summary: 'Withdraw an active participation',
        tags: TAG,
        security: BEARER,
        params: IdParams,
        body: WithdrawParticipationRequest,
        response: {
          200: ParticipationResource,
          401: ErrorSchema,
          404: ParticipationNotFoundError,
          409: z.union([ParticipationStateConflictError, ErrorSchema]),
          422: ParticipationValidationError,
          500: ErrorSchema,
        },
      },
    },
    async (req, reply: FastifyReply) => {
      const actor = req.actor;
      if (!actor?.accountId || !actor.personId) throw typedError('UNAUTHENTICATED', 'Unauthenticated');
      const parsed = WithdrawParticipationRequest.safeParse(req.body ?? {});
      if (!parsed.success) throw typedError('VALIDATION_ERROR', 'Invalid request body');
      const participationId = (req.params as { id: string }).id;
      if (!UUID_PATTERN.test(participationId)) throw participationNotFound();

      const prelim = await withIdentityTransaction(
        pool,
        { accountId: actor.accountId, purpose: 'PARTICIPATION' },
        (tx) => getParticipationById(tx, participationId)
      );
      if (!prelim) throw participationNotFound();
      requireSelfDecision(actor.accountId, actor.personId, prelim, 'PARTICIPATION_WITHDRAW_SELF');

      const outcome = await runIdempotentCommand(
        pool,
        {
          accountId: actor.accountId,
          personId: actor.personId,
          purpose: 'PARTICIPATION',
          commandType: 'PARTICIPATION_WITHDRAW',
          idempotencyKey: parsed.data.idempotencyKey,
          requestHash: buildParticipationResourceCommandHash(participationId),
        },
        (tx) =>
          runSelfStateCommand(tx, {
            accountId: actor.accountId,
            personId: actor.personId!,
            participationId,
            action: 'PARTICIPATION_WITHDRAW_SELF',
            command: 'WITHDRAW',
            requireCompliance: false,
          })
      );
      return sendCommandOutcome(reply, outcome);
    }
  );

  app.get(
    '/api/v1/participations/self/active',
    {
      exposeHeadRoute: false,
      onRequest: app.authenticate,
      schema: {
        operationId: 'listOwnActiveParticipationIds',
        summary: 'List the authenticated Person’s own active participation identifiers',
        tags: TAG,
        security: BEARER,
        response: {
          200: OwnActiveParticipationIdsResponse,
          401: UnauthenticatedError,
          500: InternalError,
        },
      },
    },
    async (req, reply) => {
      const { accountId, personId } = req.actor ?? {};
      if (!accountId || !personId) throw typedError('UNAUTHENTICATED', 'Unauthenticated');

      const purpose = 'PARTICIPATION';
      const participationIds = await withIdentityTransaction(pool, { accountId, purpose }, async (tx) => {
        try {
          await assertIdentityContextMatches(tx, { accountId, personId, purpose });
        } catch (error) {
          if (error instanceof Error && error.message === 'RLS_IDENTITY_CONTEXT_MISMATCH' &&
              (error as { code?: string }).code === '42501') {
            throw typedError('UNAUTHENTICATED', 'Unauthenticated');
          }
          throw error;
        }

        const candidates = await listOwnActiveParticipationCandidates(tx, personId);
        const allowedIds: string[] = [];
        for (const row of candidates) {
          if (selfDecision(accountId, personId, row, 'PARTICIPATION_READ_SELF').decision !== 'ALLOW') continue;
          if (!(await isFamilyMember(tx, row.family_id, personId))) continue;
          // Consent RLS uses the verified candidate’s family. Candidate enumeration
          // stays in the identity scope above, before any family context is set.
          await setFamilyContext(tx, row.family_id, personId, purpose);
          if (await isParticipationProcessingAllowed(tx, personId)) allowedIds.push(row.id);
        }
        return allowedIds;
      });

      return reply.header('Cache-Control', 'private, no-store').send({ participationIds });
    }
  );

  app.get(
    '/api/v1/participations/:id',
    {
      exposeHeadRoute: false,
      onRequest: app.authenticate,
      schema: {
        operationId: 'getParticipation',
        summary: 'Read minimal participation state',
        tags: TAG,
        security: BEARER,
        params: IdParams,
        response: {
          200: ParticipationResource,
          401: ErrorSchema,
          404: ParticipationNotFoundError,
          500: ErrorSchema,
        },
      },
    },
    async (req, reply: FastifyReply) => {
      const actor = req.actor;
      if (!actor?.accountId || !actor.personId) throw typedError('UNAUTHENTICATED', 'Unauthenticated');
      const participationId = (req.params as { id: string }).id;
      if (!UUID_PATTERN.test(participationId)) throw participationNotFound();

      const self = await withIdentityTransaction(
        pool,
        { accountId: actor.accountId, purpose: 'PARTICIPATION' },
        async (tx) => {
          const visible = await getParticipationById(tx, participationId);
          if (!visible) return null;
          requireSelfDecision(actor.accountId, actor.personId!, visible, 'PARTICIPATION_READ_SELF');
          await setFamilyContext(tx, visible.family_id, actor.personId!, 'PARTICIPATION');
          const locked = await lockParticipationById(tx, visible.id);
          if (!locked) return null;
          if (locked.state === 'PENDING') {
            const expired = await recordExpiry(tx, locked, actor.accountId);
            if (expired) return expired;
          }
          return locked;
        }
      );
      if (self) return reply.status(200).send(participationBody(self));

      let familyId: string;
      try {
        familyId = await withIdentityTransaction(
          pool,
          { accountId: actor.accountId, purpose: 'FAMILY_MANAGEMENT' },
          (tx) => requireCurrentFamily(tx, actor.personId!)
        );
      } catch (error) {
        const code = (error as { code?: unknown })?.code;
        if (code === 'CURRENT_FAMILY_NOT_FOUND' || code === 'CURRENT_FAMILY_AMBIGUOUS') {
          throw participationNotFound();
        }
        throw error;
      }

      const managed = await withRlsTransaction(
        pool,
        {
          familyId,
          accountId: actor.accountId,
          personId: actor.personId,
          purpose: 'FAMILY_MANAGEMENT',
        },
        async (tx) => {
          const visible = await getParticipationById(tx, participationId);
          if (!visible) return null;
          try {
            await requireFamilyAction(tx, {
              accountId: actor.accountId,
              personId: actor.personId!,
              familyId,
              action: 'PARTICIPATION_READ_MANAGER',
              purpose: 'FAMILY_MANAGEMENT',
              resource: { type: 'PARTICIPATION', participationId: visible.id },
              participation: {
                participationId: visible.id,
                familyId: visible.family_id,
                caseId: visible.case_id,
                personId: visible.person_id,
                state: visible.state,
              },
            });
          } catch (error) {
            if (isKnownAuthorizationDenial(error)) return null;
            throw error;
          }

          const locked = await lockParticipationById(tx, visible.id);
          if (!locked) return null;
          if (locked.state === 'PENDING') {
            const expired = await recordExpiry(tx, locked, actor.accountId);
            if (expired) return expired;
          }
          return locked;
        }
      );

      if (!managed) throw participationNotFound();
      return reply.status(200).send(participationBody(managed));
    }
  );

  app.post(
    '/api/v1/participations/:id/responses',
    {
      onRequest: app.authenticate,
      schema: {
        tags: TAG,
        summary: 'Submit an own participation response or Goal responsibility',
        security: BEARER,
        params: ParticipationIdParams,
        body: ParticipationResponseRequest,
        response: {
          201: z.union([ParticipationResponseDto, GoalResponsibilityParticipationReceipt]),
          401: ErrorSchema,
          403: ErrorSchema,
          404: ParticipationNotFoundError,
          409: z.union([ParticipationStateConflictError, ErrorSchema]),
          422: ParticipationValidationError,
        },
      },
    },
    async (req, reply) => {
      const actor = req.actor;
      if (!actor?.accountId || !actor.personId) throw typedError('UNAUTHENTICATED', 'Unauthenticated');
      const actorAccountId = actor.accountId;
      const actorPersonId = actor.personId;

      const params = ParticipationIdParams.safeParse(req.params);
      if (!params.success) {
        throw typedError('VALIDATION_ERROR', 'Invalid participation id');
      }
      const participationId = params.data.id;

      const parsed = ParticipationResponseRequest.safeParse(req.body);
      if (!parsed.success) {
        throw typedError('VALIDATION_ERROR', 'Invalid response body');
      }
      const idempotencyKey =
        (req.headers['idempotency-key'] as string | undefined) ??
        parsed.data.idempotencyKey;
      if (!idempotencyKey || idempotencyKey.length < 8 || idempotencyKey.length > 128) {
        throw typedError('VALIDATION_ERROR', 'Valid idempotencyKey is required');
      }

      if ('operation' in parsed.data) {
        const outcome = await executeGoalResponsibilityCommand(pool, {
          actor: { accountId: actorAccountId, personId: actorPersonId },
          ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}),
          sessionSecret: options.sessionSecret,
          participationId,
          command: parsed.data,
          idempotencyKey,
        });
        return sendCommandOutcome(reply, outcome);
      }

      const content = parsed.data.content;
      const requestHash = hashPayload({ participationId, content });

      // Finding #32: current authorization and idempotency replay must share
      // one transaction. The generic fast path would otherwise allow a stale
      // result after withdrawal or a change of processing authority.
      const cfg: IdempotentCommandConfig = {
        accountId: actorAccountId,
        personId: actorPersonId,
        purpose: 'PARTICIPATION',
        commandType: 'CASE_MESSAGE_CREATE',
        idempotencyKey,
        requestHash,
      };
      const checkResponse = (row: ParticipationRow): CommandResponse | null => {
        const decision = authorize({
          actor: { accountId: actorAccountId, personId: actorPersonId },
          product: 'V1',
          family: null,
          case: null,
          participation: {
            participationId: row.id,
            familyId: row.family_id,
            caseId: row.case_id,
            personId: row.person_id,
            state: row.state,
          },
          resource: { type: 'PARTICIPATION', participationId },
          action: 'PARTICIPATION_RESPOND_SELF',
          purpose: 'PARTICIPATION',
        });

        if (decision.decision === 'DENY') {
          if (decision.reason === 'NOT_PARTICIPANT') throw participationNotFound();
          if (decision.reason === 'PARTICIPATION_NOT_ACTIVE') return stateConflict(row.state);
          throw typedError('FORBIDDEN', decision.reason);
        }
        return null;
      };

      const outcome = await withIdentityTransaction(
        pool,
        { accountId: actorAccountId, purpose: 'PARTICIPATION' },
        async (tx): Promise<CommandOutcome> => {
          await assertIdentityContextMatches(tx, cfg);
          const visible = await getParticipationById(tx, participationId);
          if (!visible) throw participationNotFound();
          const initialConflict = checkResponse(visible);
          if (initialConflict) return { action: 'EXECUTED', ...initialConflict };

          await setFamilyContext(tx, visible.family_id, actorPersonId, 'PARTICIPATION');

          // Preserve the command lock-before-business-lock order used by
          // accept/withdraw. No cached body is read before current authority.
          await lockIdempotentCommandInTransaction(tx, cfg);
          const locked = await lockParticipationById(tx, participationId);
          if (!locked) throw participationNotFound();
          const currentConflict = checkResponse(locked);
          if (currentConflict) return { action: 'EXECUTED', ...currentConflict };

          // The participation row and the compliance profile remain locked
          // through both the replay decision and any new message commit.
          if (!(await isParticipationProcessingAllowed(tx, locked.person_id))) {
            throw typedError('FORBIDDEN', 'PARTICIPATION_PROCESSING_DISALLOWED');
          }

          return runLockedIdempotentCommandInTransaction(tx, cfg, async (tx) => {
            const message = await recordDialogueMessage(
              tx,
              {
                familyId: locked.family_id,
                caseId: locked.case_id,
                actorAccountId,
                actorPersonId,
                purpose: 'PARTICIPATION',
              },
              content
            );
            return {
              status: 201,
              body: {
                id: message.id,
                caseId: locked.case_id,
                participationId: locked.id,
                authorPersonId: actorPersonId,
                content,
                createdAt: message.recordedAt.toISOString(),
              },
            };
          });
        }
      );

      return sendCommandOutcome(reply, outcome);
    }
  );
}
