/** GET /api/v1/me — default identity self-read and opt-in data request receipts. */
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import {
  getAccountById, getPersonWithProfile, getProfileValuesFull,
} from '@xiaoshuyin/domain';
import {
  OwnReturnHistoryQuery, OwnReturnHistoryResponse, DataRequestIndexQuery, DataRequestSourceChoiceQuery, MeWithDataRequestReceiptsResponse,
  MeWithDataRequestSourceChoicesResponse,
} from '../../../../../packages/contracts/src/data-request-schemas.js';
import { requireSelfAction } from '../authz.js';
import { withIdentityTransaction } from '../db/tx.js';
import { toHttpError } from '../plugins/error-handler.js';
import { listOwnReturnHistory, getMeWithDataRequestReceipts, getMeWithOwnA2001SourceChoices } from '../services/data-requests.js';
import { setPrivateDataRequestCache } from './data-requests.js';

function isDataRequestQuery(query: unknown): boolean {
  return typeof query === 'object' && query !== null &&
    (Object.hasOwn(query, 'view') || Object.hasOwn(query, 'cursor') || Object.hasOwn(query, 'scopeKind'));
}

async function readIdentity(tx: pg.PoolClient, accountId: string) {
  const account = await getAccountById(tx, accountId);
  const person = await getPersonWithProfile(tx, accountId);
  if (!account || !person) return null;
  const values = (await getProfileValuesFull(tx, person.id)).map((value) => ({
    id: value.id,
    attribute: value.attribute,
    value: value.value_text,
    source: value.source_kind,
    providedByPersonId: value.provided_by_person_id,
    observedAt: value.observed_at ? value.observed_at.toISOString() : null,
    recordedAt: value.recorded_at.toISOString(),
    status: value.status,
    supersedesId: value.supersedes_id,
  }));
  return {
    account: {
      id: account.id,
      createdAt: account.created_at.toISOString(),
      status: account.status,
    },
    person: {
      id: person.id,
      createdAt: person.created_at.toISOString(),
      accountBound: true,
      ...(person.age_band ? { profile: {
        ageBand: person.age_band,
        minorMode: person.minor_mode,
        guardianPersonId: person.guardian_person_id,
        guardianConsentVersion: person.guardian_consent_version,
        verifiedSource: person.verified_source,
        effectiveAt: person.effective_at.toISOString(),
      } } : {}),
      values,
    },
  };
}

export function registerMeRoutes(app: FastifyInstance, pool: pg.Pool, sessionSecret: string) {
  app.get('/api/v1/me', {
    onRequest: async (req, reply) => {
      if (isDataRequestQuery(req.query)) setPrivateDataRequestCache(reply);
    },
  }, async (req, reply) => {
    const actor = req.actor;
    const receiptsRequested = isDataRequestQuery(req.query);
    if (!actor?.accountId || !actor.personId) {
      const err = toHttpError('UNAUTHENTICATED');
      return reply.status(err.statusCode).send(receiptsRequested ? { code: err.code, message: err.message } : err);
    }

    requireSelfAction(actor.accountId, actor.personId, 'SELF_IDENTITY');
    const ownReturn = OwnReturnHistoryQuery.safeParse(req.query);
    if (ownReturn.success) {
      const page = await listOwnReturnHistory(pool, {
        actor, authorization: req.headers.authorization, sessionSecret,
      }, ownReturn.data.cursor);
      return reply.status(200).send(OwnReturnHistoryResponse.parse(page));
    }
    const candidate = DataRequestSourceChoiceQuery.safeParse(req.query);
    if (candidate.success) {
      const { identity, dataRequestSourceChoices } = await getMeWithOwnA2001SourceChoices(pool, {
        actor, authorization: req.headers.authorization, sessionSecret,
      }, candidate.data.caseId, candidate.data.cursor ?? null, readIdentity);
      if (!identity) throw toHttpError('UNAUTHENTICATED');
      return reply.status(200).send(MeWithDataRequestSourceChoicesResponse.parse({ ...identity, dataRequestSourceChoices }));
    }
    if (receiptsRequested) {
      const query = DataRequestIndexQuery.safeParse(req.query);
      if (!query.success) {
        const { code, message, statusCode } = toHttpError('VALIDATION_ERROR');
        return reply.status(statusCode).send({ code, message });
      }
      const { identity, dataRequestReceipts } = await getMeWithDataRequestReceipts(pool, {
        actor, authorization: req.headers.authorization, sessionSecret,
      }, query.data.cursor, readIdentity);
      if (!identity) {
        const { code, message, statusCode } = toHttpError('UNAUTHENTICATED');
        return reply.status(statusCode).send({ code, message });
      }
      return reply.status(200).send(MeWithDataRequestReceiptsResponse.parse({ ...identity, dataRequestReceipts }));
    }

    const identity = await withIdentityTransaction(pool,
      { accountId: actor.accountId, purpose: 'SELF_IDENTITY' }, (tx) => readIdentity(tx, actor.accountId));
    if (!identity) {
      const err = toHttpError('UNAUTHENTICATED');
      return reply.status(err.statusCode).send(err);
    }
    return reply.status(200).send(identity);
  });
}
