/**
 * Slice 35 — Referral transport.
 *
 * Strict Zod, Idempotency-Key on every POST, If-Match expected version, and
 * no-store responses.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { ErrorSchema, InternalError, UnauthenticatedError } from '@xiaoshuyin/contracts';
import {
  CreateReferralRequest,
  ReferralCommandRequest,
  ReferralListResponse,
  ReferralReceiptResponse,
  StaffReferralReadResponse,
  StaffReferralViewQuery,
  StaffReferralConnectedRequest,
  StaffReferralContactedRequest,
  StaffReferralUnreachableRequest,
} from '../../../../../packages/contracts/src/referral-schemas.js';
import { verifyToken } from '../auth/session-token.js';
import { isBrokenClientError } from '../db/tx.js';
import { readIdempotencyKey } from '../idempotency.js';
import { toHttpError } from '../plugins/error-handler.js';
import {
  acceptReferralForCase,
  createReferralForCase,
  declineReferralForCase,
  listReferrals,
  listStaffCaseReferrals,
  recordStaffReferralDecision,
  type ReferralServiceDeps,
  type ReferralServiceActor,
  type ReferralServiceResult,
} from '../services/referrals.js';

const MAX_INT = 2147483647;
const UUID = z.string().uuid();

const CaseReferralParams = z.object({ id: UUID, referralId: UUID });
const CaseIdParams = z.object({ id: UUID });
const BEARER_SECURITY = [{ bearerAuth: [] }];
const CASE_TAG = ['case'];

function httpError(
  code: string,
  message?: string
): Error & { statusCode: number; code: string } {
  const base = toHttpError(code, message);
  return Object.assign(new Error(base.message), {
    statusCode: base.statusCode,
    code: base.code,
  });
}

function readIfMatch(
  req: { headers: Record<string, unknown> },
  kind: 'case' | 'referral'
): number {
  const raw = req.headers['if-match'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') {
    throw httpError('VALIDATION_ERROR', 'If-Match header is required');
  }
  const match = new RegExp(`^"${kind}-v([1-9][0-9]{0,9})"$`).exec(value);
  if (!match) {
    throw httpError('VALIDATION_ERROR', 'If-Match header is malformed');
  }
  const parsed = Number(match[1]);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_INT) {
    throw httpError('VALIDATION_ERROR', 'If-Match version is out of range');
  }
  return parsed;
}

function actorOf(req: FastifyRequest, sessionSecret: string): ReferralServiceActor {
  const actor = req.actor;
  const header = req.headers.authorization;
  const signed = header?.startsWith('Bearer ') ? verifyToken(header.slice(7), sessionSecret, -1) : null;
  if (!actor?.accountId || !actor.personId || signed?.accountId !== actor.accountId) {
    throw httpError('UNAUTHENTICATED');
  }
  return {
    accountId: actor.accountId,
    personId: actor.personId,
    sessionEpoch: signed.epoch,
    expiresAt: signed.exp * 1000,
  };
}

function send(reply: FastifyReply, result: ReferralServiceResult) {
  if (result.etag !== null) reply.header('ETag', result.etag);
  return reply.status(result.status).send(result.body);
}

export function registerReferralRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  sessionSecret: string,
  options: ReferralServiceDeps = {}
): void {
  async function authenticateReferral(req: FastifyRequest, reply: FastifyReply) {
    reply.header('Cache-Control', 'no-store');
    await app.authenticate(req);
  }

  function rethrowStaffReadFailure(error: unknown): never {
    if (isBrokenClientError(error) || (
      error instanceof Error && 'code' in error && error.code === 'ECONNREFUSED'
    )) {
      throw httpError('DEPENDENCY_UNAVAILABLE');
    }
    throw error;
  }

  app.get('/api/v1/staff/cases/:id/referrals', {
    exposeHeadRoute: false,
    onRequest: async (req, reply) => {
      try {
        await authenticateReferral(req, reply);
      } catch (error) {
        rethrowStaffReadFailure(error);
      }
    },
    schema: {
      operationId: 'listStaffCaseReferrals',
      querystring: StaffReferralViewQuery,
      tags: CASE_TAG,
      security: BEARER_SECURITY,
      params: CaseIdParams,
      response: {
        200: StaffReferralReadResponse,
        401: UnauthenticatedError,
        404: ErrorSchema,
        422: ErrorSchema,
        500: InternalError,
        503: ErrorSchema,
      },
    },
  }, async (req, reply) => {
    try {
      const actor = actorOf(req, sessionSecret);
      const caseId = (req.params as { id: string }).id.toLowerCase();
      const { view } = StaffReferralViewQuery.parse(req.query);
      return send(reply, await listStaffCaseReferrals(pool, { actor, caseId }, view, options));
    } catch (error) {
      rethrowStaffReadFailure(error);
    }
  });

  const staffRoutes = [
    { path: 'contacted', operationId: 'recordReferralContacted', schema: StaffReferralContactedRequest },
    { path: 'connected', operationId: 'recordReferralConnected', schema: StaffReferralConnectedRequest },
    { path: 'unreachable', operationId: 'markReferralUnreachable', schema: StaffReferralUnreachableRequest },
  ] as const;
  for (const route of staffRoutes) {
    app.post(`/api/v1/staff/cases/:id/referrals/:referralId/${route.path}`, {
      onRequest: authenticateReferral,
      schema: {
        operationId: route.operationId,
        tags: CASE_TAG,
        security: BEARER_SECURITY,
        params: CaseReferralParams,
        body: route.schema,
        response: {
          200: ReferralReceiptResponse,
          401: UnauthenticatedError,
          403: ErrorSchema,
          404: ErrorSchema,
          409: ErrorSchema,
          422: ErrorSchema,
          500: InternalError,
          503: ErrorSchema,
        },
      },
    }, async (req, reply) => {
      const actor = actorOf(req, sessionSecret);
      const params = req.params as { id: string; referralId: string };
      const expectedVersion = readIfMatch(req, 'referral');
      const idempotencyKey = readIdempotencyKey(req);
      const decision = route.path === 'contacted'
        ? { command: 'RECORD_CONTACTED' as const, reference: route.schema.parse(req.body).evidenceRef }
        : route.path === 'connected'
          ? { command: 'RECORD_CONNECTED' as const, reference: route.schema.parse(req.body).handoffEvidenceRef }
          : { command: 'MARK_UNREACHABLE' as const, references: route.schema.parse(req.body).evidenceRefs };
      return send(reply, await recordStaffReferralDecision(pool, {
        actor,
        caseId: params.id.toLowerCase(),
        referralId: params.referralId.toLowerCase(),
        expectedVersion,
        idempotencyKey,
        ...decision,
      }, options));
    });
  }

  app.get(
    '/api/v1/cases/:id/referrals',
    {
      exposeHeadRoute: false,
      onRequest: authenticateReferral,
      schema: {
        operationId: 'listCaseReferrals',
        summary: 'List the lawfully readable Referral projections for a Case',
        tags: CASE_TAG,
        security: BEARER_SECURITY,
        params: CaseIdParams,
        response: {
          200: ReferralListResponse,
          401: UnauthenticatedError,
          403: ErrorSchema,
          404: ErrorSchema,
          422: ErrorSchema,
          500: InternalError,
          503: ErrorSchema,
        },
      },
    },
    async (req, reply) => {
      const actor = actorOf(req, sessionSecret);
      const caseId = (req.params as { id: string }).id.toLowerCase();
      return send(
        reply,
        await listReferrals(
          pool,
          { actor, caseId },
          options
        )
      );
    }
  );

  app.post(
    '/api/v1/cases/:id/referrals',
    {
      onRequest: authenticateReferral,
      schema: {
        operationId: 'createReferral',
        summary: 'Propose a Support Resource as a Referral',
        tags: CASE_TAG,
        security: BEARER_SECURITY,
        params: CaseIdParams,
        body: CreateReferralRequest,
        response: {
          201: ReferralReceiptResponse,
          401: UnauthenticatedError,
          403: ErrorSchema,
          404: ErrorSchema,
          409: ErrorSchema,
          422: ErrorSchema,
          500: InternalError,
          503: ErrorSchema,
        },
      },
    },
    async (req, reply) => {
      const actor = actorOf(req, sessionSecret);
      const caseId = (req.params as { id: string }).id.toLowerCase();
      const expectedCaseVersion = readIfMatch(req, 'case');
      const idempotencyKey = readIdempotencyKey(req);
      const body = CreateReferralRequest.parse(req.body);
      return send(
        reply,
        await createReferralForCase(
          pool,
          {
            actor,
            caseId,
            expectedCaseVersion,
            idempotencyKey,
            resourceId: body.resourceId.toLowerCase(),
            resourceVersion: body.resourceVersion,
          },
          options
        )
      );
    }
  );

  app.post(
    '/api/v1/cases/:id/referrals/:referralId/accept',
    {
      onRequest: authenticateReferral,
      schema: {
        operationId: 'acceptReferral',
        summary: 'Accept the Referral proposed for this Case',
        tags: CASE_TAG,
        security: BEARER_SECURITY,
        params: CaseReferralParams,
        body: ReferralCommandRequest,
        response: {
          200: ReferralReceiptResponse,
          401: UnauthenticatedError,
          403: ErrorSchema,
          404: ErrorSchema,
          409: ErrorSchema,
          422: ErrorSchema,
          500: InternalError,
          503: ErrorSchema,
        },
      },
    },
    async (req, reply) => {
      const actor = actorOf(req, sessionSecret);
      const params = req.params as { id: string; referralId: string };
      const expectedVersion = readIfMatch(req, 'referral');
      const idempotencyKey = readIdempotencyKey(req);
      ReferralCommandRequest.parse(req.body);
      return send(
        reply,
        await acceptReferralForCase(pool, {
          actor,
          caseId: params.id.toLowerCase(),
          referralId: params.referralId.toLowerCase(),
          expectedVersion,
          idempotencyKey,
        }, options)
      );
    }
  );

  app.post(
    '/api/v1/cases/:id/referrals/:referralId/decline',
    {
      onRequest: authenticateReferral,
      schema: {
        operationId: 'declineReferral',
        summary: 'Decline the Referral for this Case',
        tags: CASE_TAG,
        security: BEARER_SECURITY,
        params: CaseReferralParams,
        body: ReferralCommandRequest,
        response: {
          200: ReferralReceiptResponse,
          401: UnauthenticatedError,
          403: ErrorSchema,
          404: ErrorSchema,
          409: ErrorSchema,
          422: ErrorSchema,
          500: InternalError,
          503: ErrorSchema,
        },
      },
    },
    async (req, reply) => {
      const actor = actorOf(req, sessionSecret);
      const params = req.params as { id: string; referralId: string };
      const expectedVersion = readIfMatch(req, 'referral');
      const idempotencyKey = readIdempotencyKey(req);
      ReferralCommandRequest.parse(req.body);
      return send(
        reply,
        await declineReferralForCase(pool, {
          actor,
          caseId: params.id.toLowerCase(),
          referralId: params.referralId.toLowerCase(),
          expectedVersion,
          idempotencyKey,
        })
      );
    }
  );
}
