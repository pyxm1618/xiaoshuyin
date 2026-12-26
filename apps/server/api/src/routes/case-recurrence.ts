import type { FastifyInstance, FastifyReply } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { parseIfMatchCaseVersion } from '@xiaoshuyin/domain';
import { CaseRecurrenceSourceQuery, CaseRecurrenceSourceReceipt, CaseRecurrenceError, CaseRecurrenceNotFound, CreateCaseRecurrenceReceipt, CreateCaseRecurrenceRequest } from '../../../../../packages/contracts/src/case-recurrence-schemas.js';
import { readIdempotencyKey } from '../idempotency.js';
import { errorHandler, toHttpError } from '../plugins/error-handler.js';
import { createCaseRecurrence, getOwnCaseRecurrenceSource } from '../services/case-recurrence.js';

function invalidVersion(): never {
  const error = toHttpError('VALIDATION_ERROR', 'If-Match must contain a valid Case version');
  throw Object.assign(new Error(error.message), error);
}

export function registerCaseRecurrenceRoute(app: FastifyInstance, pool: pg.Pool, sessionSecret: string): void {
  const releaseDeadlines = new WeakMap<FastifyReply, number>();
  app.get('/api/v1/cases/:id/recurrences', {
    exposeHeadRoute: false,
    onRequest: [(request, reply, done) => {
      reply.header('Cache-Control', 'no-store');
      done();
    }, app.authenticate],
    onSend: async (_request, reply, payload) => {
      if (reply.statusCode !== 200) return payload;
      const deadline = releaseDeadlines.get(reply);
      releaseDeadlines.delete(reply);
      if (deadline !== undefined && Date.now() < deadline) return payload;
      const error = toHttpError(deadline === undefined ? 'INTERNAL_ERROR' : 'UNAUTHENTICATED');
      throw Object.assign(new Error(error.message), error);
    },
    schema: {
      operationId: 'getOwnCaseRecurrenceSource', tags:['case'], security:[{bearerAuth:[]}],
      params:z.strictObject({id:z.string()}), querystring:CaseRecurrenceSourceQuery,
      response:{200:CaseRecurrenceSourceReceipt,401:CaseRecurrenceError,404:CaseRecurrenceNotFound,
        409:CaseRecurrenceError,422:CaseRecurrenceError,500:CaseRecurrenceError,503:CaseRecurrenceError},
    },
  }, async (request, reply) => {
    const {id} = request.params as {id:string};
    const {receipt, expiresAt} = await getOwnCaseRecurrenceSource(pool,
      {actor:request.actor,authorization:request.headers.authorization,sessionSecret,resultCaseId:id.toLowerCase()});
    releaseDeadlines.set(reply,expiresAt);
    return reply.code(200).send(receipt);
  });
  app.post('/api/v1/cases/:id/recurrences', {
    onRequest: [(request, reply, done) => {
      reply.header('Cache-Control', 'no-store');
      done();
    }, app.authenticate],
    onSend: async (_request, reply, payload) => {
      if (reply.statusCode !== 201) return payload;
      const expiresAt = releaseDeadlines.get(reply);
      releaseDeadlines.delete(reply);
      if (expiresAt !== undefined && Date.now() < expiresAt) return payload;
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
      operationId: 'createCaseRecurrence',
      tags: ['case'],
      security: [{ bearerAuth: [] }],
      params: z.strictObject({ id: z.string() }),
      body: CreateCaseRecurrenceRequest,
      response: { 201: CreateCaseRecurrenceReceipt, 401: CaseRecurrenceError, 404: CaseRecurrenceNotFound,
        409: CaseRecurrenceError, 422: CaseRecurrenceError, 500: CaseRecurrenceError, 503: CaseRecurrenceError },
    },
  }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const ifMatch = request.headers['if-match'];
    let expectedCaseVersion: number;
    try {
      expectedCaseVersion = parseIfMatchCaseVersion(typeof ifMatch === 'string' ? ifMatch : undefined);
    } catch (error) {
      if ((error as { code?: string }).code !== 'STALE_CASE_VERSION') throw error;
      invalidVersion();
    }

    const { receipt, expiresAt } = await createCaseRecurrence(pool, {
      actor: request.actor,
      authorization: request.headers.authorization,
      sessionSecret,
      sourceCaseId: id.toLowerCase(),
      expectedCaseVersion,
      idempotencyKey: readIdempotencyKey(request),
    });
    releaseDeadlines.set(reply, expiresAt);
    return reply.code(201).send(receipt);
  });
}
