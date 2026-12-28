import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import type { ReplayStore } from '../services/deletion-replay-ledger.js';
import { ErrorSchema } from '@xiaoshuyin/contracts';
import { toHttpError } from '../plugins/error-handler.js';
import { z } from 'zod';
import {
  OwnReturnDetailQuery, OwnReturnHistoryDetail, OwnReturnDisposition, OwnReturnAttachment, DataRequestSubmission, DataRequestCacheControl, DataRequestClaimDetailQuery, DataRequestDetails,
  DataRequestDetailsWithClaim, DataRequestId, DataRequestKey, DataRequestSubmissionReceipt,
  StaffDataRequestCaseParams, StaffDataRequestClaimBody, StaffDataRequestClaimParams,
  DataRequestProgress, DataRequestProgressWithClaim, StaffDataRequestVerification,
  StaffDataRequestClaimReceipt, StaffWorkLists, StaffVerifiedProcessingList, StaffDataRequestListQuery,
} from '../../../../../packages/contracts/src/data-request-schemas.js';
import { readVerifiedProcessingPage, recoverStaffVerificationReceipt, getOwnReturnHistoryDetail, verifyDataRightsWorkItem, accessSelfReturnFile, checkOwnReturnRelease, claimDataRightsWorkItem, createSelfDataRequest, getSelfDataRequestDetails, listDataRightsWorkItems } from '../services/data-requests.js';

export function setPrivateDataRequestCache(reply: FastifyReply): void {
  reply.header('Cache-Control', DataRequestCacheControl.value);
}

export function registerDataRequestRoutes(app: FastifyInstance, pool: pg.Pool, sessionSecret: string, ttlMs?: number, replayStore?:ReplayStore) {
  const pendingRelease = new WeakMap<FastifyReply, { id: string; expiry: string }>();
  const checkRelease = async (req: FastifyRequest, reply: FastifyReply, payload: unknown) => {
    if (reply.statusCode !== 200 && reply.statusCode !== 201) return payload;
    if (req.method === 'POST' && (req.body as z.infer<typeof DataRequestSubmission>).type === 'DELETE') return payload;
    const release = pendingRelease.get(reply);
    pendingRelease.delete(reply);
    if (!release) throw new Error('MISSING_EXPORT_RELEASE');
    await checkOwnReturnRelease(pool, { actor: req.actor, authorization: req.headers.authorization, sessionSecret }, release);
    if (req.method === 'GET') reply.header('Content-Disposition', OwnReturnDisposition);
    return payload;
  };
  const prepare = {
    onRequest: async (req: FastifyRequest, reply: FastifyReply) => {
      setPrivateDataRequestCache(reply);
      await app.authenticate(req);
    },
  };

  app.post<{ Body: z.infer<typeof DataRequestSubmission> }>('/api/v1/data-requests', {
    ...prepare, onSend: checkRelease,
    schema: { body: DataRequestSubmission, headers: z.object({ 'idempotency-key': DataRequestKey }),
      response: { 200: DataRequestSubmissionReceipt, 201: DataRequestSubmissionReceipt } },
  }, async (req, reply) => {
    const idempotencyKey = DataRequestKey.parse(req.headers['idempotency-key']);
    if (req.body.type === 'EXPORT') {
      const result = await accessSelfReturnFile(pool, {
        actor: req.actor, authorization: req.headers.authorization, sessionSecret,
      }, { body: req.body, idempotencyKey, ttlMs });
      pendingRelease.set(reply, result.release);
      return reply.code(result.status).send(result.body);
    }
    const result = await createSelfDataRequest(pool, {
      actor: req.actor, authorization: req.headers.authorization, sessionSecret, body: req.body, idempotencyKey,
    });
    return reply.code(result.status).send(result.body);
  });

  app.get<{ Params: { id: string } }>('/api/v1/data-requests/:id/download', {
    ...prepare, onSend: checkRelease, exposeHeadRoute: false,
    schema: { params: z.strictObject({ id: DataRequestId }), response: { 200: OwnReturnAttachment } },
  }, async (req, reply) => {
    const file = await accessSelfReturnFile(pool, {
      actor: req.actor, authorization: req.headers.authorization, sessionSecret,
    }, { id: req.params.id });
    if (!file.bytes) throw toHttpError('INTERNAL_ERROR');
    pendingRelease.set(reply, file.release);
    return reply.type('application/json').send(file.bytes);
  });

  app.get<{ Params: { id: string } }>('/api/v1/data-requests/:id', {
    ...prepare,
    schema: { params: z.strictObject({ id: DataRequestId }),
      response: { 200: z.union([DataRequestDetails, DataRequestDetailsWithClaim, DataRequestProgress, DataRequestProgressWithClaim, OwnReturnHistoryDetail]) } },
  }, async (req, reply) => {
    const query = req.query;
    if (typeof query === 'object' && query !== null && Object.hasOwn(query, 'scopeKind')) {
      if (!OwnReturnDetailQuery.safeParse(query).success) throw toHttpError('VALIDATION_ERROR');
      return reply.code(200).send(await getOwnReturnHistoryDetail(pool, {
        actor: req.actor, authorization: req.headers.authorization, sessionSecret,
      }, req.params.id));
    }
    const includeClaim = typeof query === 'object' && query !== null && Object.hasOwn(query, 'view');
    if (includeClaim && !DataRequestClaimDetailQuery.safeParse(query).success) throw toHttpError('VALIDATION_ERROR');
    const details = await getSelfDataRequestDetails(pool, {
      actor: req.actor, authorization: req.headers.authorization, sessionSecret,
    }, req.params.id, includeClaim);
    return reply.code(200).send(details);
  });

  type VerifiedPage = z.infer<typeof StaffVerifiedProcessingList>;
  const pageReleases = new WeakMap<FastifyReply, { first: VerifiedPage; reread: () => Promise<VerifiedPage> }>();
  const staffErrors = { 401: ErrorSchema, 404: ErrorSchema, 422: ErrorSchema, 503: ErrorSchema, 500: ErrorSchema };
  const security = [{ bearerAuth: [] }];
  app.get<{ Params: z.infer<typeof StaffDataRequestCaseParams>; Querystring: z.infer<typeof StaffDataRequestListQuery> }>(
    '/api/v1/staff/cases/:caseId/data-requests', {
      ...prepare,
      logSerializers: { req: (req) => ({ method: req.method, route: req.routeOptions?.url, requestId: req.id }) },
      preValidation: async (req) => {
        if (req.query.view !== 'MY_VERIFIED_PENDING_PROCESSING') return;
        if (req.method !== 'GET') throw toHttpError('DATA_RIGHTS_CASE_UNAVAILABLE');
        if (req.headers['transfer-encoding'] !== undefined ||
          (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0')) throw toHttpError('VALIDATION_ERROR');
      },
      onSend: async (req,reply,payload) => {
        if (reply.statusCode!==200 || req.query.view!=='MY_VERIFIED_PENDING_PROCESSING') return payload;
        const gate=pageReleases.get(reply);
        pageReleases.delete(reply);
        if (!gate) throw toHttpError('INTERNAL_ERROR');
        if (JSON.stringify(await gate.reread())!==JSON.stringify(gate.first)) throw toHttpError('DEPENDENCY_UNAVAILABLE');
        return payload;
      },
      schema: { operationId: 'listStaffCaseDataRequests', security, params: StaffDataRequestCaseParams,
        querystring: StaffDataRequestListQuery, response: { ...staffErrors, 200: StaffWorkLists } },
    }, async (req,reply) => {
      const input = { actor:req.actor, authorization:req.headers.authorization, sessionSecret };
      const caseId = req.params.caseId.toLowerCase();
      const {view,cursor} = req.query;
      if (view!=='MY_VERIFIED_PENDING_PROCESSING') return listDataRightsWorkItems(pool,input,caseId,{view,cursor});
      let reread: (()=>Promise<VerifiedPage>) | undefined;
      const first=await readVerifiedProcessingPage(pool,input,caseId,cursor,read=>{reread=read;});
      if (!reread) throw toHttpError('INTERNAL_ERROR');
      pageReleases.set(reply,{first,reread});
      return first;
    });
  const verificationReleases = new WeakMap<FastifyReply, {
    first: z.infer<typeof StaffDataRequestVerification>;
    readAgain: () => Promise<z.infer<typeof StaffDataRequestVerification>>;
  }>();
  app.get<{ Params: z.infer<typeof StaffDataRequestClaimParams> }>(
    '/api/v1/staff/cases/:caseId/data-requests/:requestId/verify-scope', {
      ...prepare, exposeHeadRoute: false,
      // Rejected URLs may themselves contain private query values. Log the route
      // template only; never log the key, raw URL, headers, or denial details.
      logSerializers: { req: (req) => ({ method: req.method, route: req.routeOptions?.url, requestId: req.id }) },
      preValidation: async (req) => {
        const raw = req.raw.rawHeaders;
        const keyCount = raw.filter((entry, index) => index % 2 === 0 && entry.toLowerCase() === 'idempotency-key').length;
        if (keyCount !== 1 || req.headers['transfer-encoding'] !== undefined ||
          (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0') ||
          req.raw.url?.includes('?')) throw toHttpError('VALIDATION_ERROR');
      },
      onSend: async (_req, reply, payload) => {
        if (reply.statusCode !== 200) return payload;
        const gate = verificationReleases.get(reply);
        verificationReleases.delete(reply);
        if (!gate) throw toHttpError('INTERNAL_ERROR');
        const now = await gate.readAgain();
        if (now.requestId !== gate.first.requestId || now.verifiedAt !== gate.first.verifiedAt ||
            now.onlineDueAt !== gate.first.onlineDueAt) throw toHttpError('INTERNAL_ERROR');
        return payload;
      },
      schema: { operationId: 'getStaffDataRequestScopeVerificationReceipt', security, params: StaffDataRequestClaimParams,
        headers: z.object({ 'idempotency-key': DataRequestKey }), response: { ...staffErrors, 200: StaffDataRequestVerification } },
    }, async (req, reply) => {
      let readAgain: (() => Promise<z.infer<typeof StaffDataRequestVerification>>) | undefined;
      const first = await recoverStaffVerificationReceipt(pool, {
        actor: req.actor, authorization: req.headers.authorization, sessionSecret,
      }, req.params.caseId.toLowerCase(), req.params.requestId.toLowerCase(), DataRequestKey.parse(req.headers['idempotency-key']),
      (read) => { readAgain = read; });
      if (!readAgain) throw toHttpError('INTERNAL_ERROR');
      verificationReleases.set(reply, { first, readAgain });
      return first;
    });
  app.post<{ Params: z.infer<typeof StaffDataRequestClaimParams> }>(
    '/api/v1/staff/cases/:caseId/data-requests/:requestId/claim', {
      ...prepare,
      schema: { operationId: 'claimStaffDataRequestScopeReview', security, params: StaffDataRequestClaimParams,
        body: StaffDataRequestClaimBody, headers: z.object({ 'idempotency-key': DataRequestKey }),
        response: { ...staffErrors, 409: ErrorSchema, 200: StaffDataRequestClaimReceipt } },
    }, async (req) => claimDataRightsWorkItem(pool, {
      actor: req.actor, authorization: req.headers.authorization, sessionSecret,
    }, req.params.caseId.toLowerCase(), req.params.requestId.toLowerCase(), DataRequestKey.parse(req.headers['idempotency-key'])));
  app.post<{ Params: z.infer<typeof StaffDataRequestClaimParams> }>(
    '/api/v1/staff/cases/:caseId/data-requests/:requestId/verify-scope', {
      ...prepare,
      schema: { operationId: 'verifyStaffDataRequestScope', security, params: StaffDataRequestClaimParams,
        body: StaffDataRequestClaimBody, headers: z.object({ 'idempotency-key': DataRequestKey }),
        response: { ...staffErrors, 409: ErrorSchema, 200: StaffDataRequestVerification } },
    }, async (req) => verifyDataRightsWorkItem(pool, {
      actor: req.actor, authorization: req.headers.authorization, sessionSecret,
    }, req.params.caseId.toLowerCase(), req.params.requestId.toLowerCase(), DataRequestKey.parse(req.headers['idempotency-key']), replayStore));
}
