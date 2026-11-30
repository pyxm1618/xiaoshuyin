import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { ErrorSchema, InternalError, UnauthenticatedError } from '@xiaoshuyin/contracts';
import { CaregiverDraftVersionResponse, CaregiverInterventionOptionsResponse } from '../../../../../packages/contracts/src/caregiver-action-plan-schemas.js';
import { getCaregiverDraftVersion, listCaregiverInterventionOptions } from '../services/caregiver-action-plan.js';

export function registerCaregiverActionPlanRoutes(app: FastifyInstance, pool: pg.Pool): void {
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
    const actor = request.actor;
    if (!actor?.accountId || !actor.personId) {
      throw Object.assign(new Error('UNAUTHENTICATED'), { code: 'UNAUTHENTICATED', statusCode: 401 });
    }
    const { accountId, personId } = actor;
    const caseId = (request.params as { id: string }).id.toLowerCase();
    const result = await listCaregiverInterventionOptions(
      pool, { actor: { accountId, personId }, caseId },
    );
    return reply.header('Cache-Control', 'no-store').send(result);
  });
  app.get('/api/v1/plans/:id', {
    onRequest: app.authenticate,
    exposeHeadRoute: false,
    schema: {
      operationId: 'getCaregiverActionPlanVersion',
      summary: 'Read an authorized exact caregiver Plan draft version',
      tags: ['case'],
      security: [{ bearerAuth: [] }],
      params: z.strictObject({ id: z.string().uuid() }),
      response: { 200: CaregiverDraftVersionResponse, 401: UnauthenticatedError, 404: ErrorSchema,
        409: ErrorSchema, 422: ErrorSchema, 500: InternalError },
    },
  }, async (request, reply) => {
    const actor = request.actor;
    if (!actor?.accountId || !actor.personId) {
      throw Object.assign(new Error('UNAUTHENTICATED'), { code: 'UNAUTHENTICATED', statusCode: 401 });
    }
    const { accountId, personId } = actor;
    const planVersionId = (request.params as { id: string }).id.toLowerCase();
    const version = await getCaregiverDraftVersion(pool, { actor: { accountId, personId }, planVersionId });
    return reply.header('Cache-Control', 'no-store').send(version);
  });
}
