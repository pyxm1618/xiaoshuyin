import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { ErrorSchema, InternalError, UnauthenticatedError } from '@xiaoshuyin/contracts';
import { caseVersionEtag } from '@xiaoshuyin/domain';
import { verifyToken } from '../auth/session-token.js';
import { readIdempotencyKey } from '../idempotency.js';
import { errorHandler, toHttpError } from '../plugins/error-handler.js';
import {
  CaregiverCurrentOwnDraft, CaregiverCurrentOwnPendingConfirmation, CaregiverCurrentPlanReadView, CaregiverDraftVersionResponse, CaregiverInterventionOptionsResponse,
  CaregiverInterventionSelectionRequest, CaregiverInterventionSelectionResponse, CaregiverPlanProposalRequest,
  CaregiverPlanConfirmationRequest, CaregiverPlanFeasibilityRequest, CaregiverPlanFeasibilityResponse, CaregiverPlanVersionResponse,
  CaregiverCheckinRequest, CaregiverCheckinReceipt, CaregiverExecutionTaskCollection, CaregiverExecutionFollowupCollection,
  CaregiverCurrentPlanTasks, CaregiverOwnClosedExecutionReference, CaregiverCurrentConfirmedReturn, CaregiverCurrentResumedReturn, CaregiverConfirmedReturnReviewEntry, CaregiverFeedbackCaseEtag, CaregiverFeedbackError, CaregiverFeedbackUnauthenticated, CaregiverFeedbackInternalError,
  CaregiverOpenReviewRequest, CaregiverReviewOpenView, CaregiverReviewCollection,
  CaregiverReviewMutationRequest, CaregiverReviewMutationResponse, CaregiverReviewReadResponse, CaregiverReviewHistoryQuery,
  CaregiverReviewNotFound, CaregiverReviewInvalid, CaregiverReviewConflict,
  CaregiverReviewUnauthenticated, CaregiverReviewInternalError,
} from '../../../../../packages/contracts/src/caregiver-action-plan-schemas.js';
import { confirmCaregiverActionPlan, getCaregiverDraftVersion, getStrictCurrentOwnDraft, locateCurrentOwnDraft, getStrictCurrentOwnPendingConfirmation, locateCurrentOwnPendingConfirmation, listCaregiverInterventionOptions, proposeCaregiverActionPlan,
  recordCaregiverPlanFeasibility, selectCaregiverIntervention, type CaregiverProtectiveFactsResolver,
  recordCaregiverPlanCheckin, listCaregiverPlanTasks, locateOwnClosedExecutionReference, listCaregiverPlanFollowups, readCurrentConfirmedCaregiverReturn, readCurrentResumedCaregiverReturn,
  openCaregiverPlanReview, completeCaregiverPlanReview, listCaregiverPlanReviews, readCaregiverMaintenance,
  listCaregiverVoluntaryPause, mutateCaregiverVoluntaryPlan, listCaregiverReviewWait, mutateCaregiverReviewWait, reviewProtectionObservations,
  type CaregiverReviewRulesResolver } from '../services/caregiver-action-plan.js';
import type { ProtectedInterventionUseLedger } from '../services/intervention-professional-authority.js';

const commandHeaders = z.object({
  'if-match': z.string().regex(/^"case-v[1-9][0-9]{0,9}"$/),
  'idempotency-key': z.string().min(8).max(128),
});

function readCaregiverSession(request: FastifyRequest, sessionSecret: string) {
  const actor = request.actor;
  const authorization = request.headers.authorization;
  const session = authorization?.startsWith('Bearer ')
    ? verifyToken(authorization.slice(7), sessionSecret, -1)
    : null;
  if (!actor?.accountId || !actor.personId || session?.accountId !== actor.accountId) {
    throw Object.assign(new Error('UNAUTHENTICATED'), { code: 'UNAUTHENTICATED', statusCode: 401 });
  }
  return {
    actor: { accountId: actor.accountId, personId: actor.personId },
    session: { epoch: session.epoch, exp: session.exp },
  };
}

function readCommand(request: FastifyRequest, sessionSecret: string) {
  const identity = readCaregiverSession(request, sessionSecret);
  const raw = request.headers['if-match'] as string;
  const expectedCaseVersion = Number(raw.slice(7, -1));
  if (!Number.isInteger(expectedCaseVersion) || expectedCaseVersion < 1 || expectedCaseVersion > 2147483647) {
    const error = toHttpError('VALIDATION_ERROR', 'If-Match version is out of range');
    throw Object.assign(new Error(error.message), error);
  }
  return {
    ...identity, expectedCaseVersion, idempotencyKey: readIdempotencyKey(request),
  };
}

export function registerCaregiverActionPlanRoutes(
  app: FastifyInstance, pool: pg.Pool, sessionSecret: string, protectiveFacts?: CaregiverProtectiveFactsResolver,
  protectedUseLedger?: ProtectedInterventionUseLedger,
  reviewRules?: CaregiverReviewRulesResolver,
): void {
  app.get('/api/v1/cases/:id/interventions', {
    onRequest: app.authenticate,
    exposeHeadRoute: false,
    schema: {
      operationId: 'listCaregiverInterventionOptions',
      summary: 'Read current professionally eligible Intervention options for planning',
      tags: ['case'],
      security: [{ bearerAuth: [] }],
      params: z.strictObject({ id: z.string().uuid() }),
      response: {
        200: CaregiverInterventionOptionsResponse,
        401: UnauthenticatedError,
        404: ErrorSchema,
        409: ErrorSchema,
        422: ErrorSchema,
        500: InternalError,
      },
    },
  }, async (request, reply) => {
    const identity = readCaregiverSession(request, sessionSecret);
    const caseId = (request.params as { id: string }).id.toLowerCase();
    const result = await listCaregiverInterventionOptions(
      pool, { ...identity, caseId }, protectedUseLedger,
    );
    return reply.header('Cache-Control', 'no-store').send(result);
  });
  app.post('/api/v1/cases/:id/interventions/:code/select', {
    onRequest: app.authenticate,
    schema: {
      operationId: 'selectCaregiverIntervention',
      summary: 'Select an exact eligible caregiver Intervention',
      tags: ['case'], security: [{ bearerAuth: [] }],
      params: z.strictObject({ id: z.string().uuid(), code: z.string().min(1) }),
      headers: commandHeaders,
      body: CaregiverInterventionSelectionRequest,
      response: { 201: CaregiverInterventionSelectionResponse, 401: UnauthenticatedError, 404: ErrorSchema,
        409: ErrorSchema, 422: ErrorSchema, 500: InternalError },
    },
  }, async (request, reply) => {
    const { id, code } = request.params as { id: string; code: string };
    const body = request.body as z.infer<typeof CaregiverInterventionSelectionRequest>;
    const selection = await selectCaregiverIntervention(pool, { ...readCommand(request, sessionSecret), caseId: id.toLowerCase() }, code, body, protectedUseLedger);
    return reply.code(201).header('ETag', caseVersionEtag(selection.caseVersion))
      .header('Cache-Control', 'no-store').send(selection);
  });
  app.post('/api/v1/cases/:id/plans/propose', {
    onRequest: app.authenticate,
    schema: {
      operationId: 'proposeCaregiverActionPlan',
      summary: 'Propose an immutable caregiver action plan draft',
      tags: ['case'], security: [{ bearerAuth: [] }],
      params: z.strictObject({ id: z.string().uuid() }),
      headers: commandHeaders,
      body: CaregiverPlanProposalRequest,
      response: { 201: CaregiverDraftVersionResponse, 401: UnauthenticatedError, 404: ErrorSchema,
        409: ErrorSchema, 422: ErrorSchema, 500: InternalError },
    },
  }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = request.body as z.infer<typeof CaregiverPlanProposalRequest>;
    const draft = await proposeCaregiverActionPlan(pool, { ...readCommand(request, sessionSecret), caseId: id.toLowerCase() }, body, protectedUseLedger);
    return reply.code(201).header('ETag', caseVersionEtag(draft.caseVersion))
      .header('Cache-Control', 'no-store').send(draft);
  });
  const planParams = z.strictObject({ id: z.string().uuid().toLowerCase() });
  const planResponseErrors = { 401: UnauthenticatedError, 404: ErrorSchema, 409: ErrorSchema,
    422: ErrorSchema, 500: InternalError };
  app.post('/api/v1/plans/:id/feasibility', {
    onRequest: app.authenticate,
    schema: {
      operationId: 'recordCaregiverPlanFeasibility',
      summary: 'Record feasibility for an exact caregiver Plan version',
      tags: ['case'], security: [{ bearerAuth: [] }], params: planParams, headers: commandHeaders,
      body: CaregiverPlanFeasibilityRequest,
      response: { 200: CaregiverPlanFeasibilityResponse, ...planResponseErrors },
    },
  }, async (request, reply) => {
    const { id } = request.params as z.infer<typeof planParams>;
    const command = readCommand(request, sessionSecret);
    const body = request.body as z.infer<typeof CaregiverPlanFeasibilityRequest>;
    const result = await recordCaregiverPlanFeasibility(pool, { ...command, planVersionId: id }, body, protectiveFacts, protectedUseLedger);
    return reply.header('ETag', caseVersionEtag(command.expectedCaseVersion))
      .header('Cache-Control', 'no-store').send(result);
  });
  app.post('/api/v1/plans/:id/confirm', {
    onRequest: app.authenticate,
    schema: {
      operationId: 'confirmCaregiverActionPlan',
      summary: 'Confirm and activate an exact caregiver Plan version',
      tags: ['case'], security: [{ bearerAuth: [] }], params: planParams, headers: commandHeaders,
      body: CaregiverPlanConfirmationRequest,
      response: { 200: CaregiverPlanVersionResponse, ...planResponseErrors },
    },
  }, async (request, reply) => {
    const { id } = request.params as z.infer<typeof planParams>;
    const command = readCommand(request, sessionSecret);
    const body = request.body as z.infer<typeof CaregiverPlanConfirmationRequest>;
    const active = await confirmCaregiverActionPlan(pool, { ...command, planVersionId: id }, body, protectiveFacts, protectedUseLedger);
    return reply.header('ETag', caseVersionEtag(active.caseVersion))
      .header('Cache-Control', 'no-store').send(active);
  });
  const invalidDraftRead = () => { const e = toHttpError('VALIDATION_ERROR', 'Invalid current draft request'); throw Object.assign(new Error(e.message), e); };
  function requireNoDraftBody(req: FastifyRequest) {
    if (req.body !== undefined || req.headers['transfer-encoding'] !== undefined ||
        (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0')) invalidDraftRead();
  }
  app.get('/api/v1/cases/:id/plans/current-draft', {
    onRequest: app.authenticate, exposeHeadRoute: false,
    schema: { operationId: 'getCurrentOwnCaregiverDraft', tags: ['case'], security: [{ bearerAuth: [] }],
      params: planParams, querystring: z.strictObject({}), response: { 200: CaregiverCurrentOwnDraft, ...planResponseErrors } },
  }, async (request, reply) => {
    requireNoDraftBody(request);
    const { id: caseId } = request.params as z.infer<typeof planParams>;
    const result = await locateCurrentOwnDraft(pool, { ...readCaregiverSession(request, sessionSecret), caseId }, protectiveFacts, protectedUseLedger);
    return reply.header('ETag', caseVersionEtag(result.caseVersion)).header('Cache-Control', 'no-store').send(result.collection);
  });
  app.get('/api/v1/cases/:id/plans/current-pending-confirmation', {
    onRequest: app.authenticate, exposeHeadRoute: false,
    schema: { operationId: 'getCurrentOwnCaregiverPendingConfirmation', tags: ['case'], security: [{ bearerAuth: [] }],
      params: planParams, querystring: z.strictObject({}), response: { 200: CaregiverCurrentOwnPendingConfirmation, ...planResponseErrors } },
  }, async (request, reply) => {
    requireNoDraftBody(request);
    const { id: caseId } = request.params as z.infer<typeof planParams>;
    const result = await locateCurrentOwnPendingConfirmation(pool, { ...readCaregiverSession(request, sessionSecret), caseId }, protectiveFacts, protectedUseLedger);
    return reply.header('ETag', caseVersionEtag(result.caseVersion)).header('Cache-Control', 'no-store').send(result.collection);
  });
  app.get('/api/v1/plans/:id', {
    onRequest: app.authenticate,
    exposeHeadRoute: false,
    schema: {
      operationId: 'getCaregiverActionPlanVersion',
      querystring: z.looseObject({ view: CaregiverCurrentPlanReadView.optional() }),
      summary: 'Read an authorized exact caregiver Plan version',
      tags: ['case'],
      security: [{ bearerAuth: [] }],
      params: z.strictObject({ id: z.string().uuid() }),
      response: { 200: CaregiverPlanVersionResponse, 401: UnauthenticatedError, 404: ErrorSchema,
        409: ErrorSchema, 422: ErrorSchema, 500: InternalError },
    },
  }, async (request, reply) => {
    const identity = readCaregiverSession(request, sessionSecret);
    const planVersionId = (request.params as { id: string }).id.toLowerCase();
    const query = new URL(request.raw.url!, 'http://localhost').searchParams;
    if (query.has('view')) {
      requireNoDraftBody(request);
      const parsed = CaregiverCurrentPlanReadView.safeParse(query.get('view'));
      if (query.size !== 1 || !parsed.success) return invalidDraftRead();
      const read = parsed.data === 'CURRENT_DRAFT' ? getStrictCurrentOwnDraft : getStrictCurrentOwnPendingConfirmation;
      const current = await read(pool, { ...identity, currentDraftId: planVersionId }, protectiveFacts, protectedUseLedger);
      return reply.header('Cache-Control', 'no-store').send(current);
    }
    const version = await getCaregiverDraftVersion(pool, { ...identity, planVersionId }, protectiveFacts, protectedUseLedger);
    return reply.header('Cache-Control', 'no-store').send(version);
  });
  const feedbackErrors = {
    401: CaregiverFeedbackUnauthenticated,
    404: CaregiverFeedbackError,
    409: CaregiverFeedbackError,
    422: CaregiverFeedbackError,
    500: CaregiverFeedbackInternalError,
  };
  const executionQuery = z.strictObject({ planVersionId: z.string().uuid().toLowerCase() });
  const tasksQuery = z.union([executionQuery, z.strictObject({ view: z.enum(['CURRENT_CAREGIVER_PLAN', 'OWN_CLOSED_EXECUTION_REFERENCE']) })]);
  app.get('/api/v1/cases/:id/tasks', {
    onRequest: app.authenticate, exposeHeadRoute: false,
    schema: { operationId: 'listCaregiverPlanTasks', tags: ['case'], security: [{ bearerAuth: [] }],
      params: planParams, querystring: tasksQuery,
      response: { 200: z.union([CaregiverExecutionTaskCollection, CaregiverCurrentPlanTasks, CaregiverOwnClosedExecutionReference]), ...feedbackErrors } },
  }, async (request, reply) => {
    const { id: caseId } = request.params as z.infer<typeof planParams>;
    const query = request.query as z.infer<typeof tasksQuery>;
    const input = { ...readCaregiverSession(request, sessionSecret), caseId };
    if ('view' in query && query.view === 'OWN_CLOSED_EXECUTION_REFERENCE') {
      const result = await locateOwnClosedExecutionReference(pool, input, protectedUseLedger);
      return reply.header('Cache-Control', 'no-store').send(result);
    }
    const result = await listCaregiverPlanTasks(pool, 'planVersionId' in query
      ? { ...input, planVersionId: query.planVersionId } : { ...input, view: 'CURRENT_CAREGIVER_PLAN' },
      protectiveFacts, protectedUseLedger);
    return reply.header('ETag', caseVersionEtag(result.caseVersion)).header('Cache-Control', 'no-store').send(result.collection);
  });
  const followupQuery = z.union([executionQuery, z.strictObject({
    view: z.enum(['CURRENT_CONFIRMED_RETURN', 'CURRENT_CONFIRMED_RETURN_REVIEW_ENTRY', 'CURRENT_RESUMED_RETURN']),
  })]);
  app.get('/api/v1/cases/:id/followups', {
    onRequest: app.authenticate, exposeHeadRoute: false,
    schema: { operationId: 'listCaregiverPlanFollowups', tags: ['case'], security: [{ bearerAuth: [] }],
      params: planParams, querystring: followupQuery,
      response: { 200: z.union([CaregiverExecutionFollowupCollection, CaregiverCurrentConfirmedReturn, CaregiverConfirmedReturnReviewEntry, CaregiverCurrentResumedReturn]), ...feedbackErrors } },
  }, async (request, reply) => {
    const { id: caseId } = request.params as z.infer<typeof planParams>;
    const query = request.query as z.infer<typeof followupQuery>;
    const input = { ...readCaregiverSession(request, sessionSecret), caseId };
    const result = 'planVersionId' in query
      ? await listCaregiverPlanFollowups(pool, { ...input, planVersionId: query.planVersionId }, protectedUseLedger)
      : query.view === 'CURRENT_RESUMED_RETURN'
        ? await readCurrentResumedCaregiverReturn(pool, input)
        : await readCurrentConfirmedCaregiverReturn(pool, { ...input, view: query.view });
    return reply.header('ETag', caseVersionEtag(result.caseVersion)).header('Cache-Control', 'no-store').send(result.collection);
  });
  app.post('/api/v1/cases/:id/checkins', {
    onRequest: app.authenticate,
    // Parser-before-schema normalization belongs only to this admitted route;
    // unrelated endpoints retain their existing global error semantics.
    errorHandler(error, request, reply) {
      if (['FST_ERR_CTP_INVALID_JSON_BODY', 'FST_ERR_CTP_EMPTY_JSON_BODY', 'FST_ERR_CTP_BODY_TOO_LARGE', 'FST_ERR_CTP_INVALID_MEDIA_TYPE'].includes(error.code)) {
        return reply.code(422).send({ code: 'VALIDATION_ERROR', message: 'Invalid request body' });
      }
      return errorHandler(error, request, reply);
    },
    schema: { operationId: 'recordCaregiverPlanCheckin', tags: ['case'], security: [{ bearerAuth: [] }],
      params: planParams, headers: commandHeaders.extend({ 'if-match': CaregiverFeedbackCaseEtag }), querystring: z.strictObject({}), body: CaregiverCheckinRequest,
      response: { 201: CaregiverCheckinReceipt, ...feedbackErrors } },
  }, async (request, reply) => {
    const { id: caseId } = request.params as z.infer<typeof planParams>;
    const body = request.body as z.infer<typeof CaregiverCheckinRequest>;
    const result = await recordCaregiverPlanCheckin(pool, { ...readCommand(request, sessionSecret), caseId }, body, protectiveFacts, protectedUseLedger);
    return reply.code(201).header('ETag', caseVersionEtag(result.caseVersion)).header('Cache-Control', 'no-store').send(result.receipt);
  });
  const reviewErrors = { 401: CaregiverReviewUnauthenticated, 404: CaregiverReviewNotFound,
    409: CaregiverReviewConflict, 422: CaregiverReviewInvalid, 500: CaregiverReviewInternalError };
  const reviewErrorHandler: NonNullable<Parameters<FastifyInstance['route']>[0]['errorHandler']> = (error, request, reply) => {
    if (error.statusCode === 404) return reply.code(404).send({ code: 'CASE_NOT_FOUND', message: 'Case not found' });
    if (['FST_ERR_CTP_INVALID_JSON_BODY','FST_ERR_CTP_EMPTY_JSON_BODY','FST_ERR_CTP_BODY_TOO_LARGE','FST_ERR_CTP_INVALID_MEDIA_TYPE'].includes(error.code)) {
      return reply.code(422).send({ code: 'VALIDATION_ERROR', message: 'Invalid request body' });
    }
    return errorHandler(error, request, reply);
  };
  app.get('/api/v1/cases/:id/reviews', {
    onRequest: app.authenticate, exposeHeadRoute: false, errorHandler: reviewErrorHandler,
    schema: { operationId: 'listCaregiverPlanReviews', tags: ['case'], security: [{ bearerAuth: [] }],
      params: planParams, querystring: CaregiverReviewHistoryQuery, response: { 200: CaregiverReviewReadResponse, ...reviewErrors } },
  }, async (request, reply) => {
    const { id: caseId } = request.params as z.infer<typeof planParams>;
    const query = request.query as z.infer<typeof CaregiverReviewHistoryQuery>;
    const scope = { ...readCaregiverSession(request, sessionSecret), caseId };
    const result = query.view === 'REVIEW_PROTECTION_OBSERVATIONS'
      ? await reviewProtectionObservations(pool, scope, null, protectiveFacts, protectedUseLedger, reviewRules)
      : query.view === 'MAINTENANCE'
      ? await readCaregiverMaintenance(pool, { ...scope, planVersionId: query.planVersionId }, reviewRules)
      : query.view === 'WAIT_FOR_OWN_OBSERVATION'
      ? await listCaregiverReviewWait(pool, scope)
      : query.view === 'VOLUNTARY_PAUSE'
      ? await listCaregiverVoluntaryPause(pool, { ...scope, ...(query.planVersionId ? { planVersionId: query.planVersionId } : {}) }, protectiveFacts, protectedUseLedger)
      : await listCaregiverPlanReviews(pool, { ...scope, ...query }, reviewRules);
    return reply.header('ETag', caseVersionEtag(result.caseVersion))
      .header('Cache-Control', query.view === 'VOLUNTARY_PAUSE' ? 'private, no-store' : 'no-store').send(result.collection);
  });
  app.post('/api/v1/cases/:id/reviews', {
    onRequest: app.authenticate, errorHandler: reviewErrorHandler,
    schema: { operationId: 'mutateCaregiverPlanReview', tags: ['case'], security: [{ bearerAuth: [] }],
      params: planParams, headers: commandHeaders.extend({ 'if-match': CaregiverFeedbackCaseEtag }),
      querystring: z.strictObject({}), body: CaregiverReviewMutationRequest, response: { 200: CaregiverReviewMutationResponse, ...reviewErrors } },
  }, async (request, reply) => {
    const { id: caseId } = request.params as z.infer<typeof planParams>;
    const body = request.body as z.infer<typeof CaregiverReviewMutationRequest>;
    const input = { ...readCommand(request, sessionSecret), caseId };
    const result = body.operation === 'RECORD_REVIEW_PROTECTION_OBSERVATION'
      ? await reviewProtectionObservations(pool, input, { input, body }, protectiveFacts, protectedUseLedger, reviewRules)
      : body.operation === 'OPEN'
      ? await openCaregiverPlanReview(pool, input, body)
      : body.operation === 'COMPLETE' || body.operation === 'ENTER_MAINTENANCE'
        ? await completeCaregiverPlanReview(pool, input, body, protectiveFacts, protectedUseLedger, reviewRules)
        : body.operation === 'PAUSE_PLAN' || body.operation === 'RESUME_PLAN'
          ? await mutateCaregiverVoluntaryPlan(pool, input, body, protectiveFacts, protectedUseLedger)
          : await mutateCaregiverReviewWait(pool, input, body, protectiveFacts, protectedUseLedger);
    return reply.header('ETag', caseVersionEtag(result.caseVersion)).header('Cache-Control','no-store').send(result.receipt);
  });
}
