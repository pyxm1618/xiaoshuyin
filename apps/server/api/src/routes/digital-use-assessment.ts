/**
 * Slice 12 — public Digital Use Assessment / Scene APIs.
 *
 * The final bounded remediation R07 delivers node content and the Case-specific
 * target catalog as additive fields on the already-approved node read; no new
 * public route was added.
 *
 * No hidden mutation/bypass route exists here. Family/package/phase/node route
 * authority is resolved server-side; request bodies contain only the frozen
 * optimistic-concurrency tokens and structured user response.
 */
import { Readable } from 'node:stream';
import { errorCodes, type FastifyInstance, type FastifyReply } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import {
  A4011FeedbackView,
  AssessmentStartConflictError,
  AssessmentStartValidationError,
  CompleteDigitalUseNodeAfterAdviceRequest,
  CompleteDigitalUseNodeRequest,
  CompleteDigitalUseNodeRecheckRequest,
  DigitalUseSceneNodeSubmissionRequest,
  DigitalUseProblemFormulationRecheckViewQuery,
  DigitalUseProblemFormulationRecheckViewResponse,
  isProblemFormulationRecheckIntent,
  type CompleteDigitalUseNodeRecheckRequestType,
  type CompleteDigitalUseNodeRequestType,
  DigitalUseAssessmentAfterAdviceViewQuery,
  DigitalUseAssessmentAfterAdviceViewResponse,
  DigitalUseNodeResponse,
  DigitalUseReviewEntryResponse,
  DigitalUseSceneResponse,
  DigitalUseApiError,
  ErrorSchema,
  StartDigitalUseAssessmentRequest,
} from '@xiaoshuyin/contracts';
import { parseTokenPayload, type TokenPayload } from '../auth/session-token.js';
import { readOwnFeedback } from '../services/digital-use-phone-contract.js';
import { withIdentityTransaction } from '../db/tx.js';
import { requireCurrentFamily } from '../family-context.js';
import { readIdempotencyKey } from '../idempotency.js';
import { toHttpError } from '../plugins/error-handler.js';
import {
  getDigitalUseAssessmentAfterAdviceView,
  getDigitalUseProblemFormulationRecheckView,
  getDigitalUseNode,
  getDigitalUseScene,
  readA2001FirstAnswerSession,
  startOrResumeDigitalUseAssessment,
  type A2001FirstAnswerAuthority,
  type IntakeQuestionConsumer,
  type A1000ProfessionalContentSource,
} from '../services/digital-use-assessment.js';
import { completeDigitalUseNodeResponse, getDigitalUseReviewEntry } from '../services/digital-use-node-response.js';
import type { ProfessionalReviewContentProvider } from '../services/digital-use-review-professional-content.js';

const A3112_BODY_LIMIT = 8 * 1024 * 1024;

function limitSceneResponseBody(payload: Readable, limit: number) {
  const bounded = Object.assign(Readable.from(chunks(), { objectMode: false }), {
    receivedEncodedLength: 0,
  });

  async function* chunks(): AsyncGenerator<Buffer> {
    // Fastify must be able to send a 413 before closing the connection. A
    // normal async iterator would destroy the incoming socket on early exit.
    for await (const chunk of payload.iterator({ destroyOnReturn: false })) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bounded.receivedEncodedLength += bytes.length;
      if (bounded.receivedEncodedLength > limit) {
        throw new errorCodes.FST_ERR_CTP_BODY_TOO_LARGE();
      }
      yield bytes;
    }
  }

  return bounded;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CaseIdParams = z.object({
  id: z.string().meta({ format: 'uuid' }),
});

const SceneNodeParams = z.object({
  id: z.string().meta({ format: 'uuid' }),
  nodeCode: z.string().min(1).max(64),
});

const BEARER_SECURITY = [{ bearerAuth: [] }];
const TAGS = ['digital-use-assessment'];

function httpError(code: string, message?: string): Error & { statusCode: number; code: string } {
  const mapped = toHttpError(code, message);
  return Object.assign(new Error(mapped.message), {
    statusCode: mapped.statusCode,
    code: mapped.code,
  });
}

async function resolveFamily(
  pool: pg.Pool,
  accountId: string,
  personId: string
): Promise<string> {
  return withIdentityTransaction(
    pool,
    { accountId, purpose: 'FAMILY_MANAGEMENT' },
    (tx) => requireCurrentFamily(tx, personId)
  );
}

function actorOf(req: { actor?: { accountId: string; personId: string | null } | null }) {
  const actor = req.actor;
  if (!actor?.accountId || !actor.personId) throw httpError('UNAUTHENTICATED');
  return { accountId: actor.accountId, personId: actor.personId };
}

function caseIdOf(raw: string): string {
  const caseId = raw.toLowerCase();
  if (!UUID_PATTERN.test(caseId)) throw httpError('CASE_NOT_FOUND', 'Case not found');
  return caseId;
}

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function rawSceneQuery(rawUrl: string): URLSearchParams {
  const index = rawUrl.indexOf('?');
  return new URLSearchParams(index >= 0 ? rawUrl.slice(index + 1) : '');
}

function hasSceneView(rawQuery: unknown, rawUrl: string): boolean {
  const viewKey = (key: string) => key === 'view' || key.startsWith('view[');
  return (isJsonRecord(rawQuery) && Object.keys(rawQuery).some(viewKey)) ||
    [...rawSceneQuery(rawUrl).keys()].some(viewKey);
}

/** Match the decoded raw query as well as Fastify's parsed query. A parser
 * must never silently discard a repeated or unexpected key on a private view. */
export function readDigitalUseSceneViewQuery(
  rawQuery: unknown, rawUrl: string
): 'A2001_AFTER_ADVICE' | 'PROBLEM_FORMULATION_RECHECK' | null {
  if (!hasSceneView(rawQuery, rawUrl)) return null;
  const query = rawSceneQuery(rawUrl);
  const values = query.getAll('view');
  if (values.length !== 1 || [...query.keys()].length !== 1 ||
      !isJsonRecord(rawQuery) || !Object.hasOwn(rawQuery, 'view') || rawQuery.view !== values[0]) {
    throw httpError('VALIDATION_ERROR');
  }
  const recheck = DigitalUseProblemFormulationRecheckViewQuery.safeParse(rawQuery);
  if (recheck.success) return recheck.data.view;
  const advice = DigitalUseAssessmentAfterAdviceViewQuery.safeParse(rawQuery);
  if (advice.success) return advice.data.view;
  throw httpError('VALIDATION_ERROR');
}

type ParsedDigitalUseSubmission =
  | { kind: 'RECHECK'; body: CompleteDigitalUseNodeRecheckRequestType }
  | { kind: 'LEGACY'; body: CompleteDigitalUseNodeRequestType };

/** A reserved recheck action or fields must get the strict variant on 01003,
 * never an ordinary answer or the earlier after-advice action. */
export function parseDigitalUseNodeSubmission(nodeCode: string, rawBody: unknown): ParsedDigitalUseSubmission {
  const response = isJsonRecord(rawBody) ? rawBody.response : undefined;
  if (isProblemFormulationRecheckIntent(response)) {
    if (nodeCode !== '01003') throw httpError('SCENE_RESPONSE_INVALID');
    const recheck = CompleteDigitalUseNodeRecheckRequest.safeParse(rawBody);
    if (!recheck.success) throw httpError('VALIDATION_ERROR');
    return { kind: 'RECHECK', body: recheck.data };
  }
  if (nodeCode === '01003' && isJsonRecord(response) && Object.hasOwn(response, 'action')) {
    throw httpError('SCENE_RESPONSE_INVALID');
  }
  const legacy = CompleteDigitalUseNodeRequest.parse(rawBody);
  if (legacy.response.action === 'CONTINUE_AFTER_ADVICE') {
    if (nodeCode !== 'A2001') throw httpError('SCENE_RESPONSE_INVALID');
    const parsed = CompleteDigitalUseNodeAfterAdviceRequest.safeParse(rawBody);
    if (!parsed.success) throw httpError('VALIDATION_ERROR');
    return { kind: 'LEGACY', body: parsed.data };
  }
  return { kind: 'LEGACY', body: legacy };
}


const ReadErrors = {
  401: DigitalUseApiError,
  404: DigitalUseApiError,
  409: DigitalUseApiError,
  422: DigitalUseApiError,
  500: DigitalUseApiError,
  503: DigitalUseApiError,
} as const;

const MutationErrors = {
  401: DigitalUseApiError,
  404: DigitalUseApiError,
  409: DigitalUseApiError,
  422: DigitalUseApiError,
  500: DigitalUseApiError,
  503: DigitalUseApiError,
} as const;

export function registerDigitalUseAssessmentRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  options: {
    readonly evidencePepper: string;
    readonly firstAnswerAuthority?: A2001FirstAnswerAuthority;
    readonly intakePublication?: IntakeQuestionConsumer;
    readonly professionalReviewContent?: ProfessionalReviewContentProvider;
    readonly a1000Source?: A1000ProfessionalContentSource;
  }
): void {
  app.post(
    '/api/v1/cases/:id/assessments',
    {
      onRequest: app.authenticate,
      schema: {
        operationId: 'startDigitalUseAssessment',
        summary: 'Start or resume the Digital Use Assessment',
        tags: TAGS,
        security: BEARER_SECURITY,
        params: CaseIdParams,
        body: StartDigitalUseAssessmentRequest,
        response: {
          200: DigitalUseSceneResponse,
          ...MutationErrors,
          403: ErrorSchema,
          409: AssessmentStartConflictError,
          422: AssessmentStartValidationError,
        },
      },
    },
    async (req, reply) => {
      const actor = actorOf(req);
      const caseId = caseIdOf((req.params as { id: string }).id);
      const body = StartDigitalUseAssessmentRequest.parse(req.body);
      const confirmedPriorStatement = 'mode' in body && body.mode === 'CONFIRMED_PRIOR_INITIAL_PROBLEM_STATEMENT';
      const idempotencyKey = readIdempotencyKey(req);
      const familyId = await resolveFamily(pool, actor.accountId, actor.personId);
      const result = await startOrResumeDigitalUseAssessment(pool, {
        actor,
        familyId,
        caseId,
        targetPersonId: confirmedPriorStatement ? body.targetPersonId.toLowerCase() : body.targetPersonId,
        expectedCaseVersion: body.expectedCaseVersion,
        idempotencyKey,
        ...('mode' in body && body.mode === 'INITIAL_PROBLEM_STATEMENT'
          ? { initialStatementId: body.initialStatementId.toLowerCase() } : {}),
        confirmedPriorStatement,
      });
      if ('status' in result) return (reply as FastifyReply).status(result.status).send(result.body);
      return reply.status(200).send(result);
    }
  );

  app.get(
    '/api/v1/cases/:id/scene',
    {
      onRequest: async (req, reply) => {
        if (hasSceneView(req.query, req.raw.url ?? '')) {
          reply.header('Cache-Control', 'private, no-store');
        }
        await app.authenticate(req);
      },
      exposeHeadRoute: false,
      schema: {
        operationId: 'getDigitalUseScene',
        summary: 'Read the authorized current Digital Use Scene projection',
        tags: TAGS,
        security: BEARER_SECURITY,
        params: CaseIdParams,
        response: {
          200: z.union([DigitalUseSceneResponse, DigitalUseAssessmentAfterAdviceViewResponse,DigitalUseProblemFormulationRecheckViewResponse]),
          ...ReadErrors,
        },
      },
    },
    async (req, reply) => {
      const actor = actorOf(req);
      const caseId = caseIdOf((req.params as { id: string }).id);
      const view = readDigitalUseSceneViewQuery(req.query, req.raw.url ?? '');
      if (view) {
        reply.header('Cache-Control', 'private, no-store');
        const familyId = await resolveFamily(pool, actor.accountId, actor.personId);
        const result = view === 'PROBLEM_FORMULATION_RECHECK'
          ? await getDigitalUseProblemFormulationRecheckView(pool, { actor, familyId, caseId }, {authorizationHeader:req.headers.authorization,authority:options.firstAnswerAuthority})
          : await getDigitalUseAssessmentAfterAdviceView(pool, { actor, familyId, caseId });
        return reply.status(200).send(result);
      }
      const familyId = await resolveFamily(pool, actor.accountId, actor.personId);
      const result = await getDigitalUseScene(pool, { actor, familyId, caseId });
      return reply.status(200).send(result);
    }
  );

  // Capture claims only from the exact Bearer that the authentication hook just verified.
  // Recheck both the epoch and the deadline under the final database locks.
  const feedbackSessions = new WeakMap<object, TokenPayload>();
  const authenticateNode: typeof app.authenticate = async req => {
    await app.authenticate(req);
    if ((req.params as { nodeCode: string }).nodeCode !== 'A4011') return;
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw httpError('UNAUTHENTICATED');
    const payload = parseTokenPayload(JSON.parse(Buffer.from(header.slice(7).split('.')[0]!, 'base64url').toString()));
    if (!payload || payload.accountId !== req.actor?.accountId) throw httpError('UNAUTHENTICATED');
    feedbackSessions.set(req, payload);
  };

  app.get('/api/v1/cases/:id/digital-use/review-entry/:nodeCode',{
    onRequest:[async(_req,reply)=>{reply.header('Cache-Control','private, no-store');},app.authenticate,async(req)=>{if(Number(req.headers['content-length']??'0')!==0||req.headers['transfer-encoding']!==undefined)throw httpError('SCENE_RESPONSE_INVALID');}],
    exposeHeadRoute:false,
    schema:{
      operationId:'getDigitalUseReviewEntry',summary:'Read current eligible independent Digital Use review entry',
      tags:TAGS,security:BEARER_SECURITY,
      params:z.strictObject({id:z.string().meta({format:'uuid'}),nodeCode:z.enum(['A5001','A5002'])}),
      querystring:z.strictObject({}),response:{200:DigitalUseReviewEntryResponse,...ReadErrors},
    },
  },async(req,reply)=>{
    const actor=actorOf(req);const params=req.params as {id:string;nodeCode:'A5001'|'A5002'};
    const caseId=caseIdOf(params.id);
    const familyId=await resolveFamily(pool,actor.accountId,actor.personId);
    return reply.status(200).send(DigitalUseReviewEntryResponse.parse(await getDigitalUseReviewEntry(pool,
      {actor,familyId,caseId,nodeCode:params.nodeCode},options.professionalReviewContent)));
  });

  app.get(
    '/api/v1/cases/:id/scene/nodes/:nodeCode',
    {
      onRequest: authenticateNode,
      exposeHeadRoute: false,
      schema: {
        operationId: 'getDigitalUseSceneNode',
        summary: 'Read one authorized reachable Digital Use Scene node',
        tags: TAGS,
        security: BEARER_SECURITY,
        params: SceneNodeParams,
        response: {
          200: z.union([DigitalUseNodeResponse, A4011FeedbackView]),
          ...ReadErrors,
        },
      },
    },
    async (req, reply) => {
      const actor = actorOf(req);
      const params = req.params as { id: string; nodeCode: string };
      const caseId = caseIdOf(params.id);
      const familyId = await resolveFamily(pool, actor.accountId, actor.personId);
      const query = req.query as Record<string, unknown>;
      const hasFeedbackQuery = ['view', 'contractVersionId', 'contractVersion'].some(key => Object.hasOwn(query, key));
      if (hasFeedbackQuery || (params.nodeCode === 'A4011' && Object.keys(query).length > 0)) {
        reply.header('Cache-Control', 'private, no-store');
        if (params.nodeCode !== 'A4011') throw httpError('SCENE_RESPONSE_INVALID');
        const result = await readOwnFeedback(pool, { actor, familyId, caseId }, query, feedbackSessions.get(req));
        return reply.status(200).send(result);
      }
      const result = await getDigitalUseNode(pool, {
        actor,
        familyId,
        caseId,
        nodeCode: params.nodeCode,
        ...(params.nodeCode === 'A2001' && options.firstAnswerAuthority
          ? { firstAnswerSession: readA2001FirstAnswerSession(
              req.headers.authorization, actor.accountId, options.firstAnswerAuthority
            ) }
          : {}),
      }, options.intakePublication, options.firstAnswerAuthority, options.a1000Source);
      if (params.nodeCode === 'A1000' || result.content.firstAnswerChallenge !== undefined || result.content.intakePublicationRef !== undefined) reply.header('Cache-Control', 'private, no-store');
      return reply.status(200).send(result);
    }
  );

  app.post(
    '/api/v1/cases/:id/scene/nodes/:nodeCode/responses',
    {
      onRequest: authenticateNode,
      bodyLimit: A3112_BODY_LIMIT,
      preParsing(req, reply, payload, done) {
        const params = req.params as { nodeCode: string };
        if (params.nodeCode === 'A3112') return done();

        const mediaType = req.mediaType;
        if (!mediaType || !app.hasContentTypeParser(mediaType)) {
          // Let the default parser handle missing and unsupported media types.
          return done();
        }

        const ordinaryLimit = app.initialConfig.bodyLimit ?? 1024 * 1024;
        if (Number(req.headers['content-length']) > ordinaryLimit) {
          reply.header('connection', 'close');
          return done(new errorCodes.FST_ERR_CTP_BODY_TOO_LARGE());
        }

        return done(null, limitSceneResponseBody(payload as Readable, ordinaryLimit));
      },
      schema: {
        operationId: 'completeDigitalUseSceneNode',
        summary: 'Record one structured response for the current Digital Use node',
        tags: TAGS,
        security: BEARER_SECURITY,
        params: SceneNodeParams,
        body: DigitalUseSceneNodeSubmissionRequest,
        response: {
          200: DigitalUseSceneResponse,
          ...MutationErrors,
        },
      },
    },
    async (req, reply) => {
      const actor = actorOf(req);
      const params = req.params as { id: string; nodeCode: string };
      const caseId = caseIdOf(params.id);
      const submission = parseDigitalUseNodeSubmission(params.nodeCode, req.body);
      const requestBody = submission.body;
      if(submission.kind==='RECHECK')reply.header('Cache-Control','private, no-store');
      const idempotencyKey = readIdempotencyKey(req);
      const familyId = await resolveFamily(pool, actor.accountId, actor.personId);
      const userAgentRaw = req.headers['user-agent'];
      const userAgent = Array.isArray(userAgentRaw)
        ? userAgentRaw[0] ?? null
        : typeof userAgentRaw === 'string'
          ? userAgentRaw
          : null;

      const result = await completeDigitalUseNodeResponse(pool, {
        actor,
        familyId,
        caseId,
        nodeCode: params.nodeCode,
        ...requestBody,
        response: { ...requestBody.response },
        idempotencyKey,
        requestEvidence: {
          clientIp: req.ip ?? null,
          userAgent,
          pepper: options.evidencePepper,
        },
      }, {
        ...(feedbackSessions.has(req) ? { feedbackSession: feedbackSessions.get(req)! } : {}),
        ...(submission.kind==='RECHECK'?{recheckAccess:{authorizationHeader:req.headers.authorization,authority:options.firstAnswerAuthority}}:{}),
        ...(options.firstAnswerAuthority ? { intakeReferenceAuthority: options.firstAnswerAuthority } : {}),
        ...(options.intakePublication ? { intakePublication: options.intakePublication } : {}),
        ...(options.professionalReviewContent === undefined
          ? {}
          : { professionalReviewContent: options.professionalReviewContent }),
      });
      return reply.status(200).send(result);
    }
  );
}
