import type { FastifyInstance, FastifyReply } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { ErrorSchema, InternalError, UnauthenticatedError } from '@xiaoshuyin/contracts';
import { caseVersionEtag, parseIfMatchCaseVersion } from '@xiaoshuyin/domain';
import { CaregiverCaseClosure, CloseCaseReceipt, CloseCaseRequest } from '../../../../../packages/contracts/src/case-closure-schemas.js';
import { readIdempotencyKey } from '../idempotency.js';
import { errorHandler, toHttpError } from '../plugins/error-handler.js';
import { closeCaregiverCase, getCaregiverCaseClosure } from '../services/case-closure.js';

function invalidVersion(): never {
  const error = toHttpError('VALIDATION_ERROR', 'If-Match must contain a valid Case version');
  throw Object.assign(new Error(error.message), error);
}

export function registerCaseClosureRoute(app: FastifyInstance, pool: pg.Pool, sessionSecret: string): void {
  const releaseDeadlines = new WeakMap<FastifyReply, number>();
  const withdrawalReleaseDeadlines = new WeakMap<FastifyReply, number>();
  app.get('/api/v1/cases/:id/closure', {
    onRequest: app.authenticate,
    exposeHeadRoute: false,
    onSend: async (_request, reply, payload) => {
      if (reply.statusCode !== 200) return payload;
      const expiresAt = withdrawalReleaseDeadlines.get(reply);
      withdrawalReleaseDeadlines.delete(reply);
      if (expiresAt !== undefined && Date.now() < expiresAt) return payload;
      reply.removeHeader('Cache-Control');
      const error = toHttpError(expiresAt === undefined ? 'INTERNAL_ERROR' : 'UNAUTHENTICATED');
      throw Object.assign(new Error(error.message), error);
    },
    schema: {
      operationId: 'getCaregiverCaseClosure',
      tags: ['case'],
      security: [{ bearerAuth: [] }],
      params: z.strictObject({ id: z.string() }),
      response: {
        200: CaregiverCaseClosure,
        401: UnauthenticatedError,
        404: z.strictObject({ code: z.literal('CASE_NOT_FOUND'), message: z.string() }),
        500: InternalError,
      },
    },
  }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const { history, expiresAt } = await getCaregiverCaseClosure(pool, {
      actor: request.actor,
      authorization: request.headers.authorization,
      sessionSecret,
      caseId: id.toLowerCase(),
    });
    withdrawalReleaseDeadlines.set(reply, expiresAt);
    return reply.header('Cache-Control', 'private, no-store').send(history);
  });

  app.post('/api/v1/cases/:id/close', {
    onRequest: app.authenticate,
    onSend: async (_request, reply, payload) => {
      if (reply.statusCode !== 200) return payload;
      const expiresAt = releaseDeadlines.get(reply);
      releaseDeadlines.delete(reply);
      if (expiresAt !== undefined && Date.now() < expiresAt) return payload;
      reply.removeHeader('ETag');
      const error = toHttpError(expiresAt === undefined ? 'INTERNAL_ERROR' : 'UNAUTHENTICATED');
      throw Object.assign(new Error(error.message), error);
    },
    errorHandler(error, request, reply) {
      if (['FST_ERR_CTP_INVALID_JSON_BODY', 'FST_ERR_CTP_EMPTY_JSON_BODY',
        'FST_ERR_CTP_BODY_TOO_LARGE', 'FST_ERR_CTP_INVALID_MEDIA_TYPE'].includes(error.code)) {
        return reply.code(422).send({ code: 'VALIDATION_ERROR', message: 'Invalid request body' });
      }
      return errorHandler(error, request, reply);
    },
    schema: {
      operationId: 'closeCase',
      tags: ['case'],
      security: [{ bearerAuth: [] }],
      params: z.strictObject({ id: z.string() }),
      body: CloseCaseRequest,
      response: { 200: CloseCaseReceipt, 401: UnauthenticatedError, 404: ErrorSchema,
        409: ErrorSchema, 422: ErrorSchema, 500: InternalError },
    },
  }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const { reason } = CloseCaseRequest.parse(request.body);
    const ifMatch = request.headers['if-match'];
    let expectedCaseVersion: number;
    try {
      expectedCaseVersion = parseIfMatchCaseVersion(typeof ifMatch === 'string' ? ifMatch : undefined);
    } catch (error) {
      if ((error as { code?: string }).code !== 'STALE_CASE_VERSION') throw error;
      invalidVersion();
    }

    const { receipt, expiresAt } = await closeCaregiverCase(pool, {
      actor: request.actor,
      authorization: request.headers.authorization,
      sessionSecret,
      caseId: id.toLowerCase(),
      reason,
      expectedCaseVersion,
      idempotencyKey: readIdempotencyKey(request),
    });
    releaseDeadlines.set(reply, expiresAt);
    return reply.header('ETag', caseVersionEtag(receipt.caseVersion))
      .header('Cache-Control', 'no-store').send(receipt);
  });
}
