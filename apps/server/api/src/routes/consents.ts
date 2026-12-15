/**
 * Consent routes: revoke + read endpoints.
 * Per plan.md D-3.7: revoke creates new version, advances pointer.
 * Data access via packages repository (guard R4).
 *
 * Frozen OpenAPI is the source of truth for request/response shapes and the
 * `Idempotency-Key` header (`reason` is an optional body field).
 */

import type { FastifyInstance } from 'fastify';
import { modelConsent } from '../services/a2001-model-purpose.js';
import { ModelConsentChoice, ModelConsentQuery, OwnModelDecisionsQuery, ModelConsentWithdrawal, RevokeConsentRequest, type ConsentAdministrationRecoveryType } from '@xiaoshuyin/contracts';
import { withIdentityTransaction, setFamilyContext } from '../db/tx.js';
import { readIdempotencyKey, runIdempotentCommand, sendCommandOutcome } from '../idempotency.js';
import { toHttpError } from '../plugins/error-handler.js';
import {
  getCatalog,
  buildConsentEvidence,
  getRevocationTextHash,
  requireConsentRuntimeDependencies,
  assertMinorProcessingAllowed,
  CURRENT_GUARDIAN_CONSENT_POLICY_VERSION,
  GUARDIAN_CONSENT_PURPOSE,
  getCurrentNoticeHash,
  getCurrentNoticeVersion,
  getConsentRecordForGate,
  type ConsentRecordRow,
  type ConsentRuntimeDependencies,
} from '@xiaoshuyin/compliance';
import {
  hashPayload,
  insertAuditEvent,
  markProblemFormulationsForConsentReview,
  isFamilyMember,
  lockFamilyForPrimaryDecision,
} from '@xiaoshuyin/domain';
import { resolveCurrentFamily, requireCurrentFamily } from '../family-context.js';
import { requireFamilyAction, requireSelfAction } from '../authz.js';
import { consentRecordDto } from '../consent-dto.js';
import {
  lockGuardianConsentChainHead,
  insertConsentRecord,
  updateComplianceProfileConsent,
  getConsentsByFamily,
  getComplianceProfile,
} from '@xiaoshuyin/compliance';
import type pg from 'pg';

function emptyConsentRecovery(): ConsentAdministrationRecoveryType {
  return {
    scope: 'GUARDIAN_CONSENT_ADMINISTRATION',
    completeness: 'NOT_A_FAMILY_ROSTER',
    subjects: [],
  };
}

/** Existing consent administration only: this is never a child-profile read. */
async function readConsentRecovery(
  tx: pg.PoolClient,
  familyId: string,
  accountId: string,
  guardianPersonId: string,
  items: ConsentRecordRow[],
): Promise<ConsentAdministrationRecoveryType> {
  const recovery = emptyConsentRecovery();
  const subjectIds = [...new Set(items
    .filter((item) => item.purpose === GUARDIAN_CONSENT_PURPOSE
      && item.guardian_person_id === guardianPersonId && item.bound_person_id !== null)
    .map((item) => item.bound_person_id!))].sort();

  for (const personId of subjectIds) {
    if (!await isFamilyMember(tx, familyId, personId)) continue;
    const profile = await getComplianceProfile(tx, personId);
    // Historical consent and family-manager status cannot establish current
    // guardianship. Missing facts keep the response explicitly incomplete.
    if (profile?.age_band !== 'UNDER_14' || profile.guardian_person_id !== guardianPersonId) continue;

    const unavailable: ConsentAdministrationRecoveryType['subjects'][number] = {
      personId, consentId: null, consentVersion: null, status: 'UNAVAILABLE',
    };
    const current = profile.guardian_consent_record_id
      ? await getConsentRecordForGate(tx, profile.guardian_consent_record_id)
      : null;
    const familyRecord = items.find((item) => item.id === profile.guardian_consent_record_id);
    // The gate's repository projection omits family/account. Bind those facts
    // to this already authorized family read before interpreting any status.
    const belongsToActor = familyRecord?.family_id === familyId
      && familyRecord.guardian_account_id === accountId;
    if (!current || !belongsToActor) {
      recovery.subjects.push(unavailable);
      continue;
    }

    const gate = assertMinorProcessingAllowed(personId, 'GUARDIAN_CONSENT_ADMINISTRATION', {
      getProfile: () => ({
        ageBand: profile.age_band,
        minorMode: profile.minor_mode,
        guardianPersonId: profile.guardian_person_id,
        guardianConsentRecordId: profile.guardian_consent_record_id,
        guardianConsentVersion: profile.guardian_consent_version,
        verifiedSource: profile.verified_source,
      }),
      getConsentRecord: () => ({
        id: current.id, version: current.version, decision: current.decision,
        boundPersonId: current.bound_person_id, guardianPersonId: current.guardian_person_id,
        purpose: current.purpose, noticeHash: current.notice_hash,
        noticeVersion: current.notice_version, policyVersion: current.policy_version,
        isChainHead: current.is_chain_head, evidenceValid: current.evidence_valid,
      }),
      getCurrentNoticeHash,
      getCurrentNoticeVersion,
      getCurrentPolicyVersion: () => CURRENT_GUARDIAN_CONSENT_POLICY_VERSION,
    });
    // The existing gate short-circuits REVOKED before subject/guardian/notice/
    // policy checks. Prove those remaining facts; never turn a block reason
    // alone into an authenticated current revocation or simulate a grant.
    const verifiedRevocation = gate.decision === 'BLOCK'
      && gate.reason === 'GUARDIAN_CONSENT_REVOKED'
      && current.decision === 'REVOKED'
      && current.bound_person_id === personId
      && current.guardian_person_id === guardianPersonId
      && current.notice_hash === getCurrentNoticeHash()
      && current.notice_version === getCurrentNoticeVersion()
      && current.notice_version === 'v1'
      && current.policy_version === CURRENT_GUARDIAN_CONSENT_POLICY_VERSION;
    if (gate.decision === 'ALLOW' || verifiedRevocation) {
      recovery.subjects.push({
        personId, consentId: current.id, consentVersion: current.version,
        status: verifiedRevocation ? 'REVOKED' : 'CURRENT_VALID',
      });
    } else {
      recovery.subjects.push(unavailable);
    }
  }
  return recovery;
}

export function registerConsentRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  dependencies: ConsentRuntimeDependencies,
  modelPool?: pg.Pool,
) {
  const runtime = requireConsentRuntimeDependencies(dependencies);

  function invalid() {
    return Object.assign(new Error('Invalid consent request'), {statusCode:400,code:'VALIDATION_ERROR'});
  }

  app.post('/api/v1/consents', async (req,reply) => {
    reply.header('Cache-Control','no-store');
    const { accountId, personId } = req.actor ?? {};
    if (!accountId || !personId) throw toHttpError('UNAUTHENTICATED');
    const body=ModelConsentChoice.safeParse(req.body);
    if (!body.success || Object.keys(req.query as object).length) throw invalid();
    const result=await modelConsent(modelPool,{accountId,personId},req.headers.authorization,
      {kind:'choose',body:body.data,key:readIdempotencyKey(req)});
    return reply.status(201).send(result);
  });

  // POST /api/v1/consents/:id/revoke
  app.post('/api/v1/consents/:id/revoke', async (req, reply) => {
    const actor = req.actor;
    const accountId = actor?.accountId;
    const personId = actor?.personId;
    if (!accountId || !personId) {
      const err = toHttpError('UNAUTHENTICATED');
      return reply.status(err.statusCode).send(err);
    }

    const consentId = (req.params as any).id;
    if (Object.keys(req.query as object).length) throw invalid();
    if (req.body && typeof req.body==='object' && 'purpose' in req.body) {
      reply.header('Cache-Control','no-store');
      const body=ModelConsentWithdrawal.safeParse(req.body);
      if (!body.success || !ModelConsentQuery.shape.caseId.safeParse(consentId).success) throw invalid();
      const result=await modelConsent(modelPool,{accountId,personId},req.headers.authorization,
        {kind:'withdraw',id:consentId,body:body.data,key:readIdempotencyKey(req)});
      return reply.status(200).send(result);
    }
    const parsed = RevokeConsentRequest.safeParse(req.body ?? {});
    if (!parsed.success) {
      const err = toHttpError('VALIDATION_ERROR', 'Invalid request body');
      return reply.status(err.statusCode).send(err);
    }

    const idempotencyKey = readIdempotencyKey(req);
    const requestHash = hashPayload({ consentId, reason: parsed.data.reason ?? null });

    try {
      const outcome = await runIdempotentCommand(
        pool,
        {
          accountId,
          personId,
          purpose: 'GUARDIAN_CONSENT',
          commandType: 'GUARDIAN_CONSENT_REVOKE',
          idempotencyKey,
          requestHash,
        },
        async (tx) => {
          const familyId = await requireCurrentFamily(tx, personId);

          // First authorize: membership-level family authorization.
          await requireFamilyAction(tx, {
            accountId,
            personId,
            familyId,
            action: 'FAMILY_READ',
            purpose: 'GUARDIAN_CONSENT',
            resource: { type: 'FAMILY', familyId },
          });

          await setFamilyContext(tx, familyId, personId, 'GUARDIAN_CONSENT');

          // T074: authorize the exact target without taking a Consent/profile
          // lock. Reuse the existing guardian-only, family-scoped repository
          // read so malformed historical evidence remains revocable as before.
          const preliminary = (await getConsentsByFamily(tx, familyId)).find(
            (record) => record.id === consentId.toLowerCase()
          );
          if (!preliminary) {
            const err = toHttpError('FORBIDDEN', 'Consent not found');
            throw Object.assign(new Error(err.message), err);
          }
          await requireFamilyAction(tx, {
            accountId,
            personId,
            familyId,
            action: 'GUARDIAN_CONSENT_REVOKE',
            purpose: 'GUARDIAN_CONSENT',
            resource: { type: 'CONSENT', familyId, consentId },
            guardianPersonId: preliminary.guardian_person_id,
          });

          // Goal/Plan consumers already acquire Family before downstream rows
          // and Consent. The successor INSERT also needs a Family FK lock;
          // holding Consent before this fence creates a real reverse wait.
          if (!await lockFamilyForPrimaryDecision(tx, familyId)) {
            const err = toHttpError('FORBIDDEN', 'Consent not found');
            throw Object.assign(new Error(err.message), err);
          }
          if (await requireCurrentFamily(tx, personId) !== familyId) {
            throw Object.assign(new Error('Not in family'), {
              statusCode: 403, code: 'NOT_FAMILY_MEMBER',
            });
          }
          await requireFamilyAction(tx, {
            accountId,
            personId,
            familyId,
            action: 'FAMILY_READ',
            purpose: 'GUARDIAN_CONSENT',
            resource: { type: 'FAMILY', familyId },
          });

          // Re-read scope, guardian and the exact current chain under the same
          // fence. The preliminary read is not mutation or stale-state authority.
          const lockedChain = await lockGuardianConsentChainHead(tx, consentId);
          if (!lockedChain) {
            // Frozen OpenAPI declares no 404 for this endpoint.
            const err = toHttpError('FORBIDDEN', 'Consent not found');
            throw Object.assign(new Error(err.message), err);
          }
          const consent = lockedChain.target;
          if (consent.family_id !== familyId) {
            throw Object.assign(new Error('Not in family'), {
              statusCode: 403, code: 'NOT_FAMILY_MEMBER',
            });
          }

          // Guardian authorization must precede chain-head/stale disclosure.
          await requireFamilyAction(tx, {
            accountId,
            personId,
            familyId,
            action: 'GUARDIAN_CONSENT_REVOKE',
            purpose: 'GUARDIAN_CONSENT',
            resource: { type: 'CONSENT', familyId, consentId },
            guardianPersonId: consent.guardian_person_id,
          });
          if (lockedChain.head.id !== consent.id) {
            const err = toHttpError(
              'GUARDIAN_CONSENT_STALE',
              'Consent record is not the current chain head'
            );
            throw Object.assign(new Error(err.message), err);
          }
          if (consent.decision === 'REVOKED') {
            throw Object.assign(new Error('Already revoked'), {
              statusCode: 409, code: 'GUARDIAN_CONSENT_ALREADY_GRANTED',
            });
          }

          // Guardian revoke path only: the repository read already restricts the
          // purpose, and the guardian branch makes both identities non-null.
          if (!consent.guardian_person_id || !consent.guardian_account_id) {
            const err = toHttpError('VALIDATION_ERROR', 'Invalid guardian consent record');
            throw Object.assign(new Error(err.message), err);
          }
          const revocationTextHash = getRevocationTextHash(consent.notice_version);
          if (!revocationTextHash) {
            const err = toHttpError('VALIDATION_ERROR', 'Invalid notice version');
            throw Object.assign(new Error(err.message), err);
          }
          const evidence = buildConsentEvidence({
            channel: runtime.consentChannel,
            acceptedTextHash: revocationTextHash,
            clientIp: req.ip,
            userAgent: req.headers['user-agent'] ?? null,
            pepper: runtime.evidencePepper,
          });
          const newVersion = consent.version + 1;
          const newConsent = await insertConsentRecord(
            tx, consent.family_id, consent.guardian_person_id, consent.guardian_account_id,
            'REVOKED', newVersion, null, consent.bound_person_id, consent.bound_at,
            consent.notice_version, consent.notice_hash, 'v1',
            evidence,
            consent.id
          );

          // Advance profile pointer if bound
          if (consent.bound_person_id) {
            await updateComplianceProfileConsent(tx, consent.bound_person_id, newConsent.id, newVersion);
          }

          // Audit belongs to the same transaction as the authoritative
          // Consent mutation. Resource identity + metadata preserve the exact
          // actor/subject/purpose/version/provenance/operation linkage.
          await insertAuditEvent(
            tx,
            familyId,
            accountId,
            'CONSENT_REVOKED',
            'CONSENT',
            newConsent.id,
            {
              actorPersonId: personId,
              subjectPersonId: consent.bound_person_id,
              purpose: consent.purpose,
              decision: 'REVOKED',
              version: newVersion,
              supersedesId: consent.id,
              operation: 'GUARDIAN_CONSENT_REVOKE',
              provenanceChannel: evidence.channel,
            }
          );

          // AUTH-006 / N-05: dependents pinned to the exact superseded Consent
          // version, and dependents holding an unversioned (identity) ref to
          // this Consent, enter review. Refs pinned to another version and
          // other Cases/objects remain untouched.
          await markProblemFormulationsForConsentReview(tx, {
            familyId,
            consentId: consent.id,
            version: consent.version,
          });

          return {
            status: 200,
            body: consentRecordDto(newConsent),
          };
        }
      );

      return sendCommandOutcome(reply, outcome);
    } catch (err: any) {
      if (err.statusCode) {
        return reply.status(err.statusCode).send({ code: err.code, message: err.message });
      }
      if (err.code === '42501' && err.message?.includes('FAMILY_MEMBERSHIP_REQUIRED')) {
        const e = toHttpError('NOT_FAMILY_MEMBER');
        return reply.status(e.statusCode).send(e);
      }
      throw err;
    }
  });

  // GET /api/v1/consents
  app.get('/api/v1/consents', {
    onRequest: async (req, reply) => {
      if (Object.keys(req.query as object).length) reply.header('Cache-Control', 'no-store');
    },
  }, async (req, reply) => {
    const actor = req.actor;
    const accountId = actor?.accountId;
    const personId = actor?.personId;
    if (!accountId || !personId) {
      const err = toHttpError('UNAUTHENTICATED');
      return reply.status(err.statusCode).send(err);
    }

    if (Object.keys(req.query as object).length) {
      const query = Object.hasOwn(req.query as object, 'view')
        ? OwnModelDecisionsQuery.safeParse(req.query)
        : ModelConsentQuery.safeParse(req.query);
      if (!query.success) throw invalid();
      const result=await modelConsent(modelPool,{accountId,personId},req.headers.authorization,
        {kind:'read',body:query.data});
      return reply.status(200).send(result);
    }

    // §4.4: identity → resolve → authorize → set_family_context → read, all in
    // ONE transaction (no second RLS transaction).
    const resolution = await withIdentityTransaction(
      pool,
      { accountId, purpose: 'FAMILY_MANAGEMENT' },
      async (tx) => {
        const current = await resolveCurrentFamily(tx, personId);
        if (current.status !== 'RESOLVED') return current;

        // FR-011: family-scoped read through the unified entry point.
        await requireFamilyAction(tx, {
          accountId,
          personId,
          familyId: current.family.id,
          action: 'FAMILY_READ',
          purpose: 'FAMILY_MANAGEMENT',
          resource: { type: 'FAMILY', familyId: current.family.id },
        });

        await setFamilyContext(tx, current.family.id, personId, 'FAMILY_MANAGEMENT');

        const items = await getConsentsByFamily(tx, current.family.id);
        const consentAdministrationRecovery = await readConsentRecovery(
          tx, current.family.id, accountId, personId, items,
        );
        return { ...current, items, consentAdministrationRecovery };
      }
    );

    if (resolution.status === 'NONE') {
      return reply.status(200).send({ items: [], consentAdministrationRecovery: emptyConsentRecovery() });
    }
    if (resolution.status === 'AMBIGUOUS') {
      const err = toHttpError('CURRENT_FAMILY_AMBIGUOUS');
      return reply.status(err.statusCode).send({ code: err.code, message: err.message });
    }

    return reply.status(200).send({
      items: resolution.items.map(consentRecordDto),
      consentAdministrationRecovery: resolution.consentAdministrationRecovery,
    });
  });

  // GET /api/v1/compliance/profile
  app.get('/api/v1/compliance/profile', async (req, reply) => {
    const actor = req.actor;
    const accountId = actor?.accountId;
    const personId = actor?.personId;
    if (!accountId || !personId) {
      const err = toHttpError('UNAUTHENTICATED');
      return reply.status(err.statusCode).send(err);
    }

    // FR-011: identity self-read through the unified entry point.
    requireSelfAction(accountId, personId, 'SELF_IDENTITY');

    try {
      const result = await withIdentityTransaction(
        pool,
        { accountId, purpose: 'SELF_IDENTITY' },
        (tx) => getComplianceProfile(tx, personId)
      );

      if (!result) {
        const err = toHttpError('PROFILE_MISSING', 'No compliance profile');
        return reply.status(err.statusCode).send({ code: err.code, message: err.message });
      }

      return reply.status(200).send({
        personId: result.person_id,
        ageBand: result.age_band,
        minorMode: result.minor_mode,
        guardianPersonId: result.guardian_person_id,
        guardianConsentVersion: result.guardian_consent_version,
        guardianConsentRecordId: result.guardian_consent_record_id,
        verifiedSource: result.verified_source,
        effectiveAt: result.effective_at.toISOString(),
      });
    } catch (err: any) {
      if (err.statusCode) {
        return reply.status(err.statusCode).send({ code: err.code, message: err.message });
      }
      throw err;
    }
  });

  // GET /api/v1/compliance/notices
  app.get('/api/v1/compliance/notices', async (req, reply) => {
    return reply.status(200).send({ notices: getCatalog() });
  });
}
