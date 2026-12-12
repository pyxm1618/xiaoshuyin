import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import {
  CreateDataRequestBody, DataRequestCacheControl, DataRequestDetails, DataRequestId, DataRequestKey, DataRequestReceipt,
} from '../../../../../packages/contracts/src/data-request-schemas.js';
import { createSelfDataRequest, getSelfDataRequestDetails } from '../services/data-requests.js';

export function setPrivateDataRequestCache(reply: FastifyReply): void {
  reply.header('Cache-Control', DataRequestCacheControl.value);
}

export function registerDataRequestRoutes(app: FastifyInstance, pool: pg.Pool, sessionSecret: string) {
  const prepare = {
    onRequest: async (req: FastifyRequest, reply: FastifyReply) => {
      setPrivateDataRequestCache(reply);
      await app.authenticate(req);
    },
  };

  app.post<{ Body: z.infer<typeof CreateDataRequestBody> }>('/api/v1/data-requests', {
    ...prepare,
    schema: { body: CreateDataRequestBody, headers: z.object({ 'idempotency-key': DataRequestKey }),
      response: { 200: DataRequestReceipt, 201: DataRequestReceipt } },
  }, async (req, reply) => {
    const idempotencyKey = DataRequestKey.parse(req.headers['idempotency-key']);
    const result = await createSelfDataRequest(pool, {
      actor: req.actor, authorization: req.headers.authorization, sessionSecret, body: req.body, idempotencyKey,
    });
    return reply.code(result.status).send(result.body);
  });

  app.get<{ Params: { id: string } }>('/api/v1/data-requests/:id', {
    ...prepare,
    schema: { params: z.strictObject({ id: DataRequestId }), response: { 200: DataRequestDetails } },
  }, async (req, reply) => {
    const details = await getSelfDataRequestDetails(pool, {
      actor: req.actor, authorization: req.headers.authorization, sessionSecret,
    }, req.params.id);
    return reply.code(200).send(details);
  });
}
