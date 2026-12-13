import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { ErrorSchema } from '@xiaoshuyin/contracts';
import { toHttpError } from '../plugins/error-handler.js';
import { z } from 'zod';
import {
  OwnReturnDisposition, OwnReturnAttachment, DataRequestSubmission, DataRequestCacheControl, DataRequestClaimDetailQuery, DataRequestDetails,
  DataRequestDetailsWithClaim, DataRequestId, DataRequestKey, DataRequestSubmissionReceipt,
  StaffDataRequestCaseParams, StaffDataRequestClaimBody, StaffDataRequestClaimParams,
  StaffDataRequestClaimReceipt, StaffDataRequestList, StaffDataRequestListQuery,
} from '../../../../../packages/contracts/src/data-request-schemas.js';
import { accessSelfReturnFile, claimDataRightsWorkItem, createSelfDataRequest, getSelfDataRequestDetails, listDataRightsWorkItems } from '../services/data-requests.js';

export function setPrivateDataRequestCache(reply: FastifyReply): void {
  reply.header('Cache-Control', DataRequestCacheControl.value);
}

export function registerDataRequestRoutes(app: FastifyInstance, pool: pg.Pool, sessionSecret: string, ttlMs?: number) {
  const prepare = {
    onRequest: async (req: FastifyRequest, reply: FastifyReply) => {
      setPrivateDataRequestCache(reply);
      await app.authenticate(req);
    },
  };

  app.post<{ Body: z.infer<typeof DataRequestSubmission> }>('/api/v1/data-requests', {
    ...prepare,
    schema: { body: DataRequestSubmission, headers: z.object({ 'idempotency-key': DataRequestKey }),
      response: { 200: DataRequestSubmissionReceipt, 201: DataRequestSubmissionReceipt } },
  }, async (req, reply) => {
    const idempotencyKey = DataRequestKey.parse(req.headers['idempotency-key']);
    if (req.body.type === 'EXPORT') {
      const result = await accessSelfReturnFile(pool, {
        actor: req.actor, authorization: req.headers.authorization, sessionSecret,
      }, { body: req.body, idempotencyKey, ttlMs });
      return reply.code(result.status).send(result.body);
    }
    const result = await createSelfDataRequest(pool, {
      actor: req.actor, authorization: req.headers.authorization, sessionSecret, body: req.body, idempotencyKey,
    });
    return reply.code(result.status).send(result.body);
  });

  app.get<{ Params: { id: string } }>('/api/v1/data-requests/:id/download', {
    ...prepare,
    schema: { params: z.strictObject({ id: DataRequestId }), response: { 200: OwnReturnAttachment } },
  }, async (req, reply) => {
    const file = await accessSelfReturnFile(pool, {
      actor: req.actor, authorization: req.headers.authorization, sessionSecret,
    }, { id: req.params.id });
    if (!file.bytes) throw toHttpError('INTERNAL_ERROR');
    return reply.type('application/json').header('Content-Disposition', OwnReturnDisposition).send(file.bytes);
  });

  app.get<{ Params: { id: string } }>('/api/v1/data-requests/:id', {
    ...prepare,
    schema: { params: z.strictObject({ id: DataRequestId }),
      response: { 200: z.union([DataRequestDetails, DataRequestDetailsWithClaim]) } },
  }, async (req, reply) => {
    const query = req.query;
    const includeClaim = typeof query === 'object' && query !== null && Object.hasOwn(query, 'view');
    if (includeClaim && !DataRequestClaimDetailQuery.safeParse(query).success) throw toHttpError('VALIDATION_ERROR');
    const details = await getSelfDataRequestDetails(pool, {
      actor: req.actor, authorization: req.headers.authorization, sessionSecret,
    }, req.params.id, includeClaim);
    return reply.code(200).send(details);
  });

  const staffErrors = { 401: ErrorSchema, 404: ErrorSchema, 422: ErrorSchema, 503: ErrorSchema, 500: ErrorSchema };
  const security = [{ bearerAuth: [] }];
  app.get<{ Params: z.infer<typeof StaffDataRequestCaseParams>; Querystring: z.infer<typeof StaffDataRequestListQuery> }>(
    '/api/v1/staff/cases/:caseId/data-requests', {
      ...prepare,
      schema: { operationId: 'listStaffCaseDataRequests', security, params: StaffDataRequestCaseParams,
        querystring: StaffDataRequestListQuery, response: { ...staffErrors, 200: StaffDataRequestList } },
    }, async (req) => listDataRightsWorkItems(pool, {
      actor: req.actor, authorization: req.headers.authorization, sessionSecret,
    }, req.params.caseId.toLowerCase(), req.query.cursor));
  app.post<{ Params: z.infer<typeof StaffDataRequestClaimParams> }>(
    '/api/v1/staff/cases/:caseId/data-requests/:requestId/claim', {
      ...prepare,
      schema: { operationId: 'claimStaffDataRequestScopeReview', security, params: StaffDataRequestClaimParams,
        body: StaffDataRequestClaimBody, headers: z.object({ 'idempotency-key': DataRequestKey }),
        response: { ...staffErrors, 409: ErrorSchema, 200: StaffDataRequestClaimReceipt } },
    }, async (req) => claimDataRightsWorkItem(pool, {
      actor: req.actor, authorization: req.headers.authorization, sessionSecret,
    }, req.params.caseId.toLowerCase(), req.params.requestId.toLowerCase(), DataRequestKey.parse(req.headers['idempotency-key'])));
}
