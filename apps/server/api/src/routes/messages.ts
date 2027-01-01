/**
 * Evidence Core public route: POST /api/v1/cases/:id/messages.
 *
 * The POST records raw Case messages and explicit initial statements. The
 * receipt GET reads only committed metadata in the authorized current Case.
 * Explicit dialogue submission records an input and its terminal run admission.
 *
 * Frozen order (plan.md D-7/D-8, contracts/security-idempotency.md §6–§7):
 *   authenticate → strict body parse → Idempotency-Key header → current Family
 *   → RLS-scoped Case load + Case authorization preflight → canonical hash
 *   → shared idempotent command (BEGIN → family context → lock → second lookup
 *   → re-read/re-authorize → INSERT message → INSERT audit → snapshot → COMMIT).
 *
 * Replay must never happen before the current specific-Case authorization: the
 * preflight therefore runs before `runIdempotentCommand`, whose internal peek
 * would otherwise answer a stored 201 first.
 */

import type { FastifyInstance, FastifyReply } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import {
  CreateCaseMessageRequest,
  CreateCaseMessageResponse,
  DialogueRunReceiptResponse,
  CaseMessageResponse,
  CaseResponse,
  InitialProblemStatementReceiptResponse,
  FirstGoalBaselineReceipt,
  type FirstGoalBaselineRequestType,
  type CurrentGoalObservationRequestType,
  A2001FirstAnswerUnavailableError,
  type CaseMessageResponseType,
  type InitialProblemStatementRequestType,
  ErrorSchema,
} from '@xiaoshuyin/contracts';
import {
  buildCaseMessageRequestHash,
  caseIdempotencyKeyBytes,
  getAccountById,
  getCaseById,
  getCaseForUpdate,
  lockCurrentProblemFormulation,
  lockFamilyMemberForRead,
  lockPersonForRead,
  sampleDatabaseReleaseClock,
  getCurrentPrimaryForUpdate,
  getIdempotencyKey,
  getReservedIdempotency,
  hashPayload,
  isLegacyTextLookupSafe,
  lockFamilyForPrimaryDecision,
} from '@xiaoshuyin/domain';
// AUD-II-001 / ULT-001: explicit *workspace-internal* seam.
//
// `@xiaoshuyin/domain` now closes its package subpaths via `exports`, so this
// module can only be reached through a workspace relative source reference.
// It is deliberately NOT a package export: the production Evidence public
// writer surface stays exactly the four frozen writers.
import {
  getDialogueMessageReceipt,
  firstGoalBinding,
  firstGoalOriginal,
  recordFirstGoalBaselineMessage,
  hasInitialProblemStatement,
  recordDialogueMessage,
} from '../../../../../packages/domain/src/internal/message-writer.js';
import {
  assertIdentityContextMatches,
  setFamilyContext,
  withIdentityTransaction,
  withRlsTransaction,
} from '../db/tx.js';
import {
  bindCurrentGoalObservation,
  currentGoalObservationPointer,
  firstGoalBaselineBasis,
  lockCurrentGoalObservationBasis,
  prepareCurrentGoalObservation,
} from '../services/goals.js';
import { withAuthorizedCaseRead } from '../auth/case-read-release.js';
import { requireCurrentFamily } from '../family-context.js';
import { lockA2001ModelPurpose } from '../services/a2001-model-purpose.js';
import { hasAuthenticatedSessionAuthority } from '../auth/account-authority.js';
import { parseTokenPayload, type TokenPayload } from '../auth/session-token.js';
import {
  lockIdempotentCommandInTransaction,
  peekIdempotentCommandInTransaction,
  readIdempotencyKey,
  runLockedIdempotentCommandInTransaction,
  runIdempotentCommand,
  sendCommandOutcome,
} from '../idempotency.js';
import { isKnownAuthorizationDenial, requireFamilyAction } from '../authz.js';
import { toHttpError } from '../plugins/error-handler.js';
import { readDialogueRun, recordFailedDialogueRun } from '../services/dialogue-run-ingress.js';
import {
  bindA2001FirstAnswer,
  lockA2001FirstAnswerPrompt,
  readA2001FirstAnswerSession,
  type A2001FirstAnswerAuthority,
  type CurrentA2001FirstAnswerPrompt,
} from '../services/digital-use-assessment.js';

const PURPOSE = 'FAMILY_MANAGEMENT' as const;
const COMMAND = 'CASE_MESSAGE_CREATE' as const;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The path parameter carries the frozen `format: uuid` for documentation but is
 * not a validation gate: a malformed id must converge to the uniform
 * anti-enumeration `404 CASE_NOT_FOUND`.
 */
const CaseIdParams = z.object({
  id: z.string().meta({ format: 'uuid' }),
});

const BEARER_SECURITY = [{ bearerAuth: [] }];

function caseNotFound(): Error & { statusCode: number; code: string } {
  return Object.assign(new Error('Case not found'), {
    statusCode: 404,
    code: 'CASE_NOT_FOUND',
  });
}

function validationError(): Error & { statusCode: number; code: string } {
  const base = toHttpError('VALIDATION_ERROR', 'Invalid request body');
  return Object.assign(new Error(base.message), {
    statusCode: base.statusCode,
    code: base.code,
  });
}

interface CaseContext {
  accountId: string;
  personId: string;
  familyId: string;
  caseId: string;
}

interface A2001FirstAnswerSubmission {
  challenge: string;
  authorization: string | undefined;
  authority: A2001FirstAnswerAuthority | undefined;
}

/**
 * RLS-scoped Case existence + approved Case-management authorization.
 * Every *known authorization denial* is the same 404 body (anti-enumeration).
 *
 * ULT-002: only explicit business denials are collapsed into 404. Unknown
 * failures (PostgreSQL `42501` insufficient privilege, `57014` statement timeout,
 * connection loss, unexpected
 * infrastructure errors) propagate unchanged so the global error handler
 * answers 500 INTERNAL_ERROR instead of misreporting "Case not found".
 */
async function requireAuthorizedCase(tx: pg.PoolClient, ctx: CaseContext) {
  try {
    await requireFamilyAction(tx, {
      accountId: ctx.accountId,
      personId: ctx.personId,
      familyId: ctx.familyId,
      action: 'CASE_READ',
      purpose: PURPOSE,
      resource: { type: 'CASE', familyId: ctx.familyId, caseId: ctx.caseId },
      caseId: ctx.caseId,
    });
  } catch (err) {
    if (isKnownAuthorizationDenial(err)) throw caseNotFound();
    throw err;
  }

  if (!UUID_PATTERN.test(ctx.caseId)) throw caseNotFound();
  const found = await getCaseById(tx, ctx.caseId);
  if (!found) throw caseNotFound();
  return found;
}

const INITIAL_STATEMENT_CONFLICTS = {
  INITIAL_STATEMENT_RECHECK_REQUIRED: 'Recheck the current Case before submitting an initial statement',
  INITIAL_STATEMENT_ALREADY_RECORDED: 'An initial statement was already recorded',
  INITIAL_STATEMENT_START_NOT_CREATED: 'The specified ordinary start did not create this Case',
} as const;

function statementConflict(code: keyof typeof INITIAL_STATEMENT_CONFLICTS) {
  return Object.assign(new Error(INITIAL_STATEMENT_CONFLICTS[code]), { statusCode: 409, code });
}

function acceptsInitialStatement(kase: { is_primary: boolean; status: string; phase: string }): boolean {
  return kase.is_primary && kase.status === 'OPEN' && kase.phase === 'INTAKE';
}

function authenticatedMessageSession(authorization: string | undefined, accountId: string): TokenPayload {
  // onRequest authenticate already verified the signature of this exact header.
  // Reading its claims here lets the transaction recheck that same session.
  const parts = authorization?.startsWith('Bearer ') ? authorization.slice(7).split('.') : [];
  const encoded = parts[0];
  if (parts.length !== 2 || !encoded) throw toHttpError('UNAUTHENTICATED');

  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(encoded, 'base64url').toString());
  } catch (error) {
    if (error instanceof SyntaxError) throw toHttpError('UNAUTHENTICATED');
    throw error;
  }
  const claims = parseTokenPayload(raw);
  if (!claims || claims.accountId !== accountId) throw toHttpError('UNAUTHENTICATED');
  return claims;
}

async function requireCurrentMessageAccount(
  tx: pg.PoolClient,
  ctx: Pick<CaseContext, 'accountId' | 'personId' | 'familyId'>,
  session: TokenPayload,
  lock: boolean,
  requireBoundPerson = false
) {
  // Account authority is visible only to the caller in the SELF_IDENTITY context.
  // The write rechecks it after Case locking and holds it stable until commit.
  await tx.query("SELECT app.set_identity_context($1, 'SELF_IDENTITY')", [ctx.accountId]);
  await assertIdentityContextMatches(tx, { ...ctx, purpose: 'SELF_IDENTITY' });
  const account = await getAccountById(tx, ctx.accountId, lock ? 'FOR SHARE' : undefined);
  if (
    !account ||
    !hasAuthenticatedSessionAuthority({ status: account.status, sessionEpoch: account.session_epoch }, session.epoch) ||
    Date.now() / 1000 > session.exp
  ) {
    throw toHttpError('UNAUTHENTICATED');
  }
  if (requireBoundPerson) {
    const person = await lockPersonForRead(tx, ctx.personId);
    if (!person || person.account_id !== ctx.accountId) throw toHttpError('UNAUTHENTICATED');
  }
  await setFamilyContext(tx, ctx.familyId, ctx.personId, PURPOSE);
}

async function hasW1CreationReceipt(tx: pg.PoolClient, ctx: CaseContext, key: string): Promise<boolean> {
  // W1 takes its receipt row before Family. Never acquire that row under a
  // Family lock, which would reverse the order during a concurrent retry.
  const reserved = await getReservedIdempotency(tx, {
    actorAccountId: ctx.accountId,
    commandType: 'CASE_CREATE',
    keyBytes: caseIdempotencyKeyBytes(key),
    legacyKeyText: isLegacyTextLookupSafe(key) ? key : null,
  });
  const expectedHash = hashPayload({ familyId: ctx.familyId, body: { mode: 'START_PRIMARY' } });
  const created = CaseResponse.safeParse(reserved?.response_body);
  return reserved?.response_status === 201 &&
    reserved.request_hash === expectedHash &&
    created.success &&
    created.data.primary &&
    created.data.id === ctx.caseId;
}

async function readCurrentStatementReceipt(
  tx: pg.PoolClient,
  ctx: CaseContext,
  caseVersion: number,
  status: number,
  body: unknown
): Promise<CaseMessageResponseType | null> {
  // A valid conversational receipt in the shared key namespace is not a statement.
  if (status === 201 && DialogueRunReceiptResponse.safeParse(body).success) return null;
  const receipt = CaseMessageResponse.safeParse(body);
  if (status !== 201 || !receipt.success) throw new Error('Invalid committed Case message receipt');
  if (receipt.data.caseId !== ctx.caseId) return null;
  const row = await getDialogueMessageReceipt(tx, { ...ctx, id: receipt.data.id });
  if (!row || row.recorded_at.toISOString() !== receipt.data.recordedAt) {
    throw new Error('Invalid committed Case message metadata');
  }
  return row.initial_statement_case_version === caseVersion ? receipt.data : null;
}

async function recordInitialProblemStatement(
  pool: pg.Pool,
  ctx: CaseContext,
  session: TokenPayload,
  idempotencyKey: string,
  request: InitialProblemStatementRequestType
) {
  const config = {
    accountId: ctx.accountId,
    personId: ctx.personId,
    purpose: PURPOSE,
    commandType: COMMAND,
    idempotencyKey,
    requestHash: hashPayload({
      ...ctx,
      purpose: PURPOSE,
      body: request,
    }),
  };

  return withRlsTransaction(pool, { ...ctx, purpose: PURPOSE }, async (tx) => {
    await lockIdempotentCommandInTransaction(tx, config);
    await requireAuthorizedCase(tx, ctx);
    const validSubmission = request.submission.kind === 'CASE_SCOPED' ||
      await hasW1CreationReceipt(tx, ctx, request.submission.startIdempotencyKey);

    if (!(await lockFamilyForPrimaryDecision(tx, ctx.familyId))) throw caseNotFound();
    const primaries = await getCurrentPrimaryForUpdate(tx, ctx.familyId);
    if (primaries.length > 1) throw new Error('Multiple current primary Cases');
    const [primary] = primaries;
    await requireCurrentMessageAccount(tx, ctx, session, true);
    if (await requireCurrentFamily(tx, ctx.personId) !== ctx.familyId) throw caseNotFound();
    await requireAuthorizedCase(tx, ctx);
    if (
      !primary ||
      primary.id !== ctx.caseId ||
      !acceptsInitialStatement(primary) ||
      primary.version !== request.expectedCaseVersion
    ) {
      throw statementConflict('INITIAL_STATEMENT_RECHECK_REQUIRED');
    }

    const outcome = await runLockedIdempotentCommandInTransaction(tx, config, async (commandTx) => {
      if (!validSubmission) throw statementConflict('INITIAL_STATEMENT_START_NOT_CREATED');
      if (await hasInitialProblemStatement(commandTx, ctx.familyId, ctx.caseId)) {
        throw statementConflict('INITIAL_STATEMENT_ALREADY_RECORDED');
      }
      const message = await recordDialogueMessage(
        commandTx,
        {
          familyId: ctx.familyId,
          caseId: ctx.caseId,
          actorAccountId: ctx.accountId,
          actorPersonId: ctx.personId,
          purpose: PURPOSE,
        },
        request.content,
        { source: request.source, caseVersion: primary.version }
      );
      return {
        status: 201,
        body: { id: message.id, caseId: ctx.caseId, recordedAt: message.recordedAt.toISOString() },
      };
    });
    if (outcome.action !== 'REPLAY') return outcome;
    if (!validSubmission) throw statementConflict('INITIAL_STATEMENT_START_NOT_CREATED');
    const receipt = await readCurrentStatementReceipt(tx, ctx, primary.version, outcome.status, outcome.body);
    if (!receipt) throw new Error('Committed initial statement does not match its Case metadata');
    return { ...outcome, body: receipt };
  });
}

async function requireUsableDialogueSource(
  tx: pg.PoolClient, familyId: string, caseId: string, messageId: string
): Promise<void> {
  try {
    const { rows } = await tx.query<{ allowed: boolean }>(
      'SELECT app.lock_own_message_for_use($1,$2,$3) AS allowed', [familyId, caseId, messageId]
    );
    if (rows[0]?.allowed !== true) throw caseNotFound();
  } catch (error) {
    // A competing stop or stale snapshot must abort the complete read/replay transaction.
    if (error && typeof error === 'object' && 'code' in error &&
        (error.code === '55P03' || error.code === '40001')) throw caseNotFound();
    throw error;
  }
}

async function recordDialogueAdmission(
  pool: pg.Pool,
  ctx: CaseContext,
  session: TokenPayload,
  idempotencyKey: string,
  content: string,
  firstAnswer?: A2001FirstAnswerSubmission
) {
  const config = {
    accountId: ctx.accountId,
    personId: ctx.personId,
    purpose: PURPOSE,
    commandType: COMMAND,
    idempotencyKey,
    requestHash: hashPayload({
      ...ctx,
      purpose: PURPOSE,
      body: firstAnswer === undefined
        ? { mode: 'DIALOGUE', content }
        : { mode: 'DIALOGUE', content, firstAnswerChallenge: firstAnswer.challenge },
    }),
  };

  const execute = () => withRlsTransaction(pool, { ...ctx, purpose: PURPOSE }, async (tx) => {
    await lockIdempotentCommandInTransaction(tx, config);
    await requireAuthorizedCase(tx, ctx);
    if (!(await lockFamilyForPrimaryDecision(tx, ctx.familyId))) throw caseNotFound();
    const currentCase = await getCaseForUpdate(tx, ctx.caseId);
    if (!currentCase) throw caseNotFound();
    await requireCurrentMessageAccount(tx, ctx, session, true);
    if (await requireCurrentFamily(tx, ctx.personId) !== ctx.familyId) throw caseNotFound();
    await requireAuthorizedCase(tx, ctx);

    const outcome = await runLockedIdempotentCommandInTransaction(tx, config, async (commandTx) => {
      // Replay/mismatch retain the old fresh authorization above and never
      // parse a W session or revalidate a historical prompt/visit/slot.
      let prompt: CurrentA2001FirstAnswerPrompt | undefined;
      if (firstAnswer !== undefined) {
        if (firstAnswer.authority === undefined) {
          throw Object.assign(new Error('First-answer submission is unavailable'), {
            statusCode: 409,
            code: 'A2001_FIRST_ANSWER_UNAVAILABLE',
          });
        }
        const firstAnswerSession = readA2001FirstAnswerSession(
          firstAnswer.authorization, ctx.accountId, firstAnswer.authority
        );
        prompt = await lockA2001FirstAnswerPrompt(commandTx, {
          actor: { accountId: ctx.accountId, personId: ctx.personId },
          familyId: ctx.familyId,
          caseId: ctx.caseId,
          caseRow: currentCase,
          session: firstAnswerSession,
        }, firstAnswer.challenge);
        // Free text cannot establish an exclusive data subject or approved processor.
        await lockA2001ModelPurpose(commandTx, {
          prompt, keyDigest: hashPayload(idempotencyKey), requestHash: config.requestHash,
          source: 'UNKNOWN', sourceDigest: null, processor: null, destination: null,
        });
      }
      const message = await recordDialogueMessage(commandTx, {
        ...ctx,
        actorAccountId: ctx.accountId,
        actorPersonId: ctx.personId,
        purpose: PURPOSE,
      }, content);
      if (prompt !== undefined) await bindA2001FirstAnswer(commandTx, prompt, message.id);
      const receipt = await recordFailedDialogueRun(commandTx, {
        ...ctx,
        caseId: firstAnswer === undefined ? ctx.caseId : currentCase.id,
        messageId: message.id,
        caseVersion: currentCase.version,
      });
      return { status: 201, body: receipt };
    });
    if (outcome.action === 'REPLAY') {
      const receipt = DialogueRunReceiptResponse.parse(outcome.body);
      await requireUsableDialogueSource(tx, ctx.familyId, ctx.caseId, receipt.message_id);
    }
    return outcome;
  });
  // Only the new directed operation may encounter a model-purpose NOWAIT conflict.
  // Retry the whole command, including authentication, idempotency and the prompt.
  if (firstAnswer === undefined) return execute();
  for (let attempt = 0; ; attempt++) {
    try {
      return await execute();
    } catch (error) {
      if (attempt >= 2 || !['55P03', '40001', '40P01'].includes(String((error as {code?: unknown}).code))) throw error;
    }
  }
}

function baselineUnavailable() {
  return Object.assign(new Error('First Goal baseline is unavailable'),{statusCode:409,code:'CASE_PHASE_CONFLICT'});
}

async function recordFirstGoalBaseline(pool:pg.Pool,ctx:CaseContext,session:TokenPayload,
  idempotencyKey:string,body:FirstGoalBaselineRequestType) {
  const cmd={accountId:ctx.accountId,personId:ctx.personId,purpose:PURPOSE,commandType:COMMAND,idempotencyKey,
    requestHash:hashPayload({...ctx,purpose:PURPOSE,body})};
  return withRlsTransaction(pool,{...ctx,purpose:PURPOSE},async tx=>{
    await lockIdempotentCommandInTransaction(tx,cmd);
    await requireCurrentMessageAccount(tx,ctx,session,true);
    const person=await lockPersonForRead(tx,ctx.personId);
    if (!person || person.account_id!==ctx.accountId) throw toHttpError('UNAUTHENTICATED');
    if (!await lockFamilyForPrimaryDecision(tx,ctx.familyId) || !await lockFamilyMemberForRead(tx,ctx.familyId,ctx.personId)
      || await requireCurrentFamily(tx,ctx.personId)!==ctx.familyId) throw caseNotFound();
    await requireAuthorizedCase(tx,ctx);
    const kase=await getCaseForUpdate(tx,ctx.caseId,{nowait:true});
    if(!kase || kase.family_id!==ctx.familyId) throw caseNotFound();
    if(kase.version!==body.expectedCaseVersion) throw baselineUnavailable();
    const f=await lockCurrentProblemFormulation(tx,ctx.caseId);
    if(!f || f.id!==body.formulationId.toLowerCase() || f.version!==body.formulationVersion) throw baselineUnavailable();
    const basis=await firstGoalBaselineBasis(tx,ctx,kase,f,(await sampleDatabaseReleaseClock(tx)).releaseAt);
    if(!basis) throw baselineUnavailable();
    const outcome=await runLockedIdempotentCommandInTransaction(tx,cmd, async client=>{
      const msg=await recordFirstGoalBaselineMessage(client,{...ctx,actorAccountId:ctx.accountId,
        actorPersonId:ctx.personId,purpose:PURPOSE},body);
      return {status:201,body:{id:msg.id,caseId:kase.id,recordedAt:msg.recordedAt.toISOString()}};
    });
    if(outcome.action==='REPLAY') {
      const receipt=CaseMessageResponse.parse(outcome.body);
      if(outcome.status!==201 || receipt.caseId!==kase.id) throw new Error('Invalid explicit baseline receipt');
      const binding=await firstGoalBinding(tx,kase.id,f.id,f.version,receipt.id);
      const original = binding.disposition==='BOUND' && binding.source_id===receipt.id ?
        await firstGoalOriginal(tx,{...ctx,actorAccountId:ctx.accountId,actorPersonId:ctx.personId,purpose:PURPOSE},receipt.id) : null;
      if(!original || original.recordedAt!==receipt.recordedAt || original.content!==body.content) throw baselineUnavailable();
    }
    const at=(await sampleDatabaseReleaseClock(tx)).releaseAt.getTime();
    if(at>=session.exp*1000) throw toHttpError('UNAUTHENTICATED');
    if(basis.earliestEvidenceExpiry && at>=basis.earliestEvidenceExpiry.getTime()) throw baselineUnavailable();
    return outcome;
  });
}

function observationUnavailable() {
  return Object.assign(new Error('Current Goal observation is unavailable'), {
    statusCode: 409, code: 'CASE_PHASE_CONFLICT',
  });
}

/** Record, never adopt. A matching old receipt is only releasable for the
 * still selected source, with the same live Goal authority as a fresh write. */
async function recordCurrentGoalObservation(
  pool: pg.Pool, ctx: CaseContext, session: TokenPayload,
  idempotencyKey: string, body: CurrentGoalObservationRequestType
) {
  const config = {
    accountId: ctx.accountId, personId: ctx.personId, purpose: PURPOSE,
    commandType: COMMAND, idempotencyKey, requestHash: hashPayload({ ...ctx, purpose: PURPOSE, body }),
  };
  const scope = {
    actor: { accountId: ctx.accountId, personId: ctx.personId }, familyId: ctx.familyId,
    caseId: ctx.caseId, expectedCaseVersion: body.expectedCaseVersion,
    formulationId: body.formulationId, formulationVersion: body.formulationVersion,
    goalId: body.goalId, goalVersion: body.goalVersion,
  };
  return withRlsTransaction(pool, { ...ctx, purpose: PURPOSE }, async tx => {
    // No historical receipt (or mismatch) before the live author and Case checks.
    await requireAuthorizedCase(tx, ctx);
    await lockIdempotentCommandInTransaction(tx, config);
    await requireCurrentMessageAccount(tx, ctx, session, true, true);
    if (!await lockFamilyForPrimaryDecision(tx, ctx.familyId) ||
        !await lockFamilyMemberForRead(tx, ctx.familyId, ctx.personId) ||
        await requireCurrentFamily(tx, ctx.personId) !== ctx.familyId) throw caseNotFound();
    await requireAuthorizedCase(tx, ctx);

    let earliestExpiry: Date | null = null;
    const stored = await peekIdempotentCommandInTransaction(tx, config);
    let outcome;
    if (stored) {
      ({ earliestExpiry } = await lockCurrentGoalObservationBasis(tx, scope));
      if (stored.action === 'REPLAY') {
        const receipt = CaseMessageResponse.parse(stored.body);
        if (stored.status !== 201 || receipt.caseId !== ctx.caseId) throw new Error('Invalid Goal observation receipt');
        const pointer = await currentGoalObservationPointer(tx, {
          caseId: ctx.caseId, goalId: body.goalId, goalVersion: body.goalVersion, kind: 'PENDING',
        });
        if (!pointer || pointer.source_id !== receipt.id || pointer.recorded_at.toISOString() !== receipt.recordedAt) {
          throw observationUnavailable();
        }
        await requireUsableDialogueSource(tx, ctx.familyId, ctx.caseId, pointer.source_id);
      }
      outcome = stored;
    } else {
      outcome = await runLockedIdempotentCommandInTransaction(tx, config, async client => {
        const capture = await prepareCurrentGoalObservation(client, {
          ...scope, selection: body.selection, content: body.content,
        });
        earliestExpiry = capture.earliestExpiry;
        const message = await recordDialogueMessage(client, {
          familyId: ctx.familyId, caseId: ctx.caseId, actorAccountId: ctx.accountId,
          actorPersonId: ctx.personId, purpose: PURPOSE,
        }, body.content);
        await bindCurrentGoalObservation(client, {
          ticket: capture.ticket, messageId: message.id, recordedAt: message.recordedAt,
        });
        return {status: 201, body: {id: message.id, caseId: ctx.caseId, recordedAt: message.recordedAt.toISOString()}};
      });
    }

    // Sample again after every lock, the raw+audit and the stored receipt.
    const release = (await sampleDatabaseReleaseClock(tx)).releaseAt;
    if (release.getTime() >= session.exp * 1000) throw toHttpError('UNAUTHENTICATED');
    if (earliestExpiry !== null && release >= earliestExpiry) throw observationUnavailable();
    return outcome;
  });
}

export function registerMessageRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  sessionSecret: string,
  firstAnswerAuthority?: A2001FirstAnswerAuthority
) {
  app.post(
    '/api/v1/cases/:id/messages',
    {
      exposeHeadRoute: false,
      // Authentication precedes schema validation (frozen order step 0).
      onRequest: app.authenticate,
      schema: {
        operationId: 'createCaseMessage',
        summary: 'Record one raw dialogue message for an authorized Case',
        tags: ['case'],
        security: BEARER_SECURITY,
        params: CaseIdParams,
        body: CreateCaseMessageRequest,
        response: {
          201: CreateCaseMessageResponse,
          401: ErrorSchema,
          404: ErrorSchema,
          409: z.union([A2001FirstAnswerUnavailableError, ErrorSchema]),
          422: ErrorSchema,
          500: ErrorSchema,
        },
      },
    },
    async (req, reply: FastifyReply) => {
      const actor = req.actor;
      if (!actor?.accountId || !actor.personId) {
        const err = toHttpError('UNAUTHENTICATED');
        return reply.status(err.statusCode).send(err);
      }
      const accountId = actor.accountId;
      const personId = actor.personId;
      const caseId = (req.params as { id: string }).id;

      // All request modes are strict; whitespace-only is not a message.
      const parsed = CreateCaseMessageRequest.safeParse(req.body ?? {});
      if (!parsed.success || parsed.data.content.trim().length === 0) {
        const err = validationError();
        return reply.status(err.statusCode).send({ code: err.code, message: err.message });
      }
      const content = parsed.data.content;

      // Transport header (never a body field), 8..128 characters.
      const idempotencyKey = readIdempotencyKey(req);

      // Current Family resolution (Slice 1 semantics, no new error codes).
      const familyId = await withIdentityTransaction(
        pool,
        { accountId, purpose: PURPOSE },
        (tx) => requireCurrentFamily(tx, personId)
      );

      const ctx: CaseContext = { accountId, personId, familyId, caseId };
      try {
        if ('mode' in parsed.data) {
          const session = authenticatedMessageSession(req.headers.authorization, accountId);
          if (parsed.data.mode === 'CURRENT_GOAL_OBSERVATION') {
            reply.header('Cache-Control', 'no-store');
            // The strict version range in the body and the one canonical Goal
            // ETag together reject weak, list, stale and mismatched validators.
            if (req.headers['if-match'] !== '"case-v' + parsed.data.expectedCaseVersion + '"') throw validationError();
            return sendCommandOutcome(reply, await recordCurrentGoalObservation(pool, ctx, session, idempotencyKey, parsed.data));
          }
          if(parsed.data.mode==='FIRST_GOAL_BASELINE') {
            reply.header('Cache-Control','no-store');
            return sendCommandOutcome(reply,await recordFirstGoalBaseline(pool,ctx,session,idempotencyKey,parsed.data));
          }
          if (parsed.data.mode === 'DIALOGUE') {
            const outcome = await recordDialogueAdmission(
              pool, ctx, session, idempotencyKey, content,
              parsed.data.firstAnswerChallenge === undefined ? undefined : {
                challenge: parsed.data.firstAnswerChallenge,
                authorization: req.headers.authorization,
                authority: firstAnswerAuthority,
              }
            );
            if (outcome.action !== 'MISMATCH') {
              if (outcome.status !== 201) throw new Error('Invalid committed dialogue admission status');
              const receipt = DialogueRunReceiptResponse.parse(outcome.body);
              reply.header('Location', `/api/v1/ai-runs/${receipt.run_id}`);
            }
            return sendCommandOutcome(reply, outcome);
          }
          const outcome = await recordInitialProblemStatement(pool, ctx, session, idempotencyKey, parsed.data);
          return sendCommandOutcome(reply, outcome);
        }
        const requestHash = buildCaseMessageRequestHash({ familyId, caseId, content });
        // Authorization preflight BEFORE any replay fast path.
        await withRlsTransaction(
          pool,
          { familyId, accountId, personId, purpose: PURPOSE },
          (tx) => requireAuthorizedCase(tx, ctx)
        );

        const outcome = await runIdempotentCommand(
          pool,
          {
            accountId,
            personId,
            purpose: PURPOSE,
            commandType: COMMAND,
            idempotencyKey,
            requestHash,
          },
          async (tx) => {
            // Re-establish context inside the command transaction and revalidate
            // (context drift between preflight and write must fail closed).
            try {
              await setFamilyContext(tx, familyId, personId, PURPOSE);
              await requireAuthorizedCase(tx, ctx);
            } catch (err: any) {
              if (err?.code === 'CASE_NOT_FOUND') {
                throw caseNotFound();
              }
              throw err;
            }

            // AUD-II-001: use the public domain message writer; the raw
            // repository insert is package-internal. Message + audit stay in
            // this transaction, and audit metadata remains `{}`.
            const message = await recordDialogueMessage(
              tx,
              {
                familyId,
                caseId,
                actorAccountId: accountId,
                actorPersonId: personId,
                purpose: PURPOSE,
              },
              content
            );

            return {
              status: 201,
              body: {
                id: message.id,
                caseId,
                recordedAt: message.recordedAt.toISOString(),
              },
            };
          }
        );

        return sendCommandOutcome(reply, outcome);
      } catch (err: any) {
        // 4xx keep their frozen contract body; anything 5xx is rethrown so the
        // single generic INTERNAL_ERROR contract in errorHandler answers.
        if (err?.statusCode && err.statusCode < 500) {
          return reply.status(err.statusCode).send({ code: err.code, message: err.message });
        }
        throw err;
      }
    }
  );
  app.get('/api/v1/cases/:id/messages/first-goal-baseline-receipt',{
    exposeHeadRoute:false,onRequest:[async (_req, reply) => { reply.header('Cache-Control','no-store'); },app.authenticate],schema:{
      operationId:'getFirstGoalBaselineReceipt',summary:'Recover one explicitly recorded original baseline for its author',
      tags:['case'],security:BEARER_SECURITY,params:CaseIdParams,querystring:z.strictObject({}),
      response:{200:FirstGoalBaselineReceipt,401:ErrorSchema,404:ErrorSchema,409:ErrorSchema,422:ErrorSchema,500:ErrorSchema}
    }
  },async(req,reply)=>{
    reply.header('Cache-Control','no-store');
    const caseId=(req.params as {id:string}).id.toLowerCase();
    if(!UUID_PATTERN.test(caseId)) throw caseNotFound();
    const body=await withAuthorizedCaseRead({pool,actor:req.actor,caseId,sessionSecret,
      authorizationHeader:req.headers.authorization,callback:async ctx=>{
        const unavailable={state:'UNAVAILABLE' as const};
        const {tx,actor,caseRow:kase,familyId}=ctx;
        if(!kase.is_primary || kase.status!=='OPEN' || kase.phase!=='GOALS') return unavailable;
        const f=await lockCurrentProblemFormulation(tx,kase.id);
        if(!f || f.status!=='CONFIRMED' || f.review_state!=='CURRENT') return unavailable;
        const bound=await firstGoalBinding(tx,kase.id,f.id,f.version,null);
        if(bound.disposition!=='BOUND' || !bound.source_id) return unavailable;
        const basis=await firstGoalBaselineBasis(tx,actor,kase,f,(await sampleDatabaseReleaseClock(tx)).releaseAt);
        if(!basis) return unavailable;
        const row=await firstGoalOriginal(tx,{actorAccountId:actor.accountId,actorPersonId:actor.personId,
          familyId,caseId:kase.id,purpose:PURPOSE},bound.source_id);
        if(!row) return unavailable;
        if(basis.earliestEvidenceExpiry && (await ctx.sampleReleaseClock()).releaseAt>=basis.earliestEvidenceExpiry) return unavailable;
        ctx.registerNonProtectedExpiry(basis.earliestEvidenceExpiry);
        return {state:'AVAILABLE' as const,caseId:kase.id,caseVersion:kase.version,
          formulationId:f.id,formulationVersion:f.version,...row};
      }});
    return reply.status(200).send(body);
  });
  app.get(
    '/api/v1/ai-runs/:id',
    {
      exposeHeadRoute: false,
      onRequest: app.authenticate,
      schema: {
        operationId: 'getDialogueRun',
        summary: 'Recover the current status of an authorized dialogue run',
        tags: ['case'],
        security: BEARER_SECURITY,
        params: CaseIdParams,
        response: {
          200: DialogueRunReceiptResponse,
          401: ErrorSchema,
          404: ErrorSchema,
          409: ErrorSchema,
          500: ErrorSchema,
        },
      },
    },
    async (req, reply) => {
      const actor = req.actor;
      if (!actor?.accountId || !actor.personId) throw toHttpError('UNAUTHENTICATED');
      const { accountId, personId } = actor;
      const runId = (req.params as { id: string }).id;
      if (!UUID_PATTERN.test(runId)) throw caseNotFound();
      const session = authenticatedMessageSession(req.headers.authorization, accountId);
      const familyId = await withIdentityTransaction(
        pool, { accountId, purpose: PURPOSE }, (tx) => requireCurrentFamily(tx, personId)
      );
      const context = { accountId, personId, familyId, purpose: PURPOSE };
      const receipt = await withRlsTransaction(
        pool,
        { ...context, isolationLevel: 'REPEATABLE READ' },
        async (tx) => {
          await requireCurrentMessageAccount(tx, context, session, false);
          if (await requireCurrentFamily(tx, personId) !== familyId) throw caseNotFound();
          const run = await readDialogueRun(tx, runId);
          if (!run) throw caseNotFound();
          await requireAuthorizedCase(tx, { ...context, caseId: run.caseId });
          await requireUsableDialogueSource(tx, familyId, run.caseId, run.receipt.message_id);
          return run.receipt;
        }
      );
      return reply.status(200).send(receipt);
    }
  );
  app.get(
    '/api/v1/cases/:id/messages/initial-statement-receipt',
    {
      exposeHeadRoute: false,
      onRequest: app.authenticate,
      schema: {
        operationId: 'getInitialProblemStatementReceipt',
        summary: 'Recover a current initial problem statement receipt',
        tags: ['case'],
        security: BEARER_SECURITY,
        params: CaseIdParams,
        response: {
          200: InitialProblemStatementReceiptResponse,
          401: ErrorSchema,
          404: ErrorSchema,
          409: ErrorSchema,
          422: ErrorSchema,
          500: ErrorSchema,
        },
      },
    },
    async (req, reply) => {
      const actor = req.actor;
      if (!actor?.accountId || !actor.personId) {
        const err = toHttpError('UNAUTHENTICATED');
        return reply.status(401).send({ code: err.code, message: err.message });
      }
      const { accountId, personId } = actor;
      const caseId = (req.params as { id: string }).id;
      const idempotencyKey = readIdempotencyKey(req);
      const familyId = await withIdentityTransaction(
        pool,
        { accountId, purpose: PURPOSE },
        (tx) => requireCurrentFamily(tx, personId)
      );
      const ctx = { accountId, personId, familyId, caseId };
      const session = authenticatedMessageSession(req.headers.authorization, accountId);
      const receipt = await withRlsTransaction(
        pool,
        { ...ctx, purpose: PURPOSE, isolationLevel: 'REPEATABLE READ' },
        async (tx) => {
          await requireCurrentMessageAccount(tx, ctx, session, false);
          if (await requireCurrentFamily(tx, personId) !== familyId) throw caseNotFound();
          const kase = await requireAuthorizedCase(tx, ctx);
          if (!acceptsInitialStatement(kase)) return null;
          const stored = await getIdempotencyKey(tx, accountId, COMMAND, idempotencyKey);
          if (!stored) return null;
          return readCurrentStatementReceipt(tx, ctx, kase.version, stored.response_status, stored.response_body);
        }
      );
      return reply.status(200).send({ receipt });
    }
  );
}
