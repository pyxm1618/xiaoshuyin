/** Household Referral decisions and projection in one authorized transaction. */
import type pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import {
  createServerFeatureDescriptor,
  evaluateComplianceAtTransactionTime,
  getComplianceProfileForUpdate,
  lockComplianceFeatureEvaluationBasis,
} from '@xiaoshuyin/compliance';
import {
  REFERRAL_COMMAND,
  ReferralError,
  acceptReferral,
  acquireIdempotencySlot,
  caseIdempotencyKeyBytes,
  completeIdempotency,
  createReferral,
  createProductionExceptionSupportSource,
  createUnavailableReferralResourceSource,
  declineReferral,
  getAccountById,
  getCaseForUpdate,
  getReferral,
  hashPayload,
  listReferralsForCase,
  listStaffReferralWorkItems,
  listAcceptedStaffReferrals,
  isValidEvidenceRef,
  type ReferralContactSelectionSource,
  type ReferralSelectionScope,
  lockFamilyForPrimaryDecision,
  lockIdempotencyKey,
  lockFamilyMemberForRead,
  lockPersonForRead,
  lockPersonForReadNowait,
  markReferralUnreachable,
  recordReferralConnected,
  recordReferralContacted,
  readReferralHandoffReference,
  sampleDatabaseReleaseClock,
  type CaseRow,
  type ReferralReceipt,
  type ReferralRecord,
  type ReferralEvidenceRef,
  type ReferralEvidenceRequest,
  type ReferralEvidenceSource,
  type ReferralOccurrenceProof,
  type ReferralResourceResolution,
  type ReferralResourceSource,
  type ReferralResourceSourceInput,
} from '@xiaoshuyin/domain';
import {
  ReferralReceiptResponse,
  StaffReferralWorkItemsResponse,
  StaffReferralContactSelectionResponse,
  type ReferralReceiptResponseValue,
} from '../../../../../packages/contracts/src/referral-schemas.js';
import type { AuthorizedCaseReadContext } from '../auth/case-read-release.js';
import { hasAuthenticatedSessionAuthority } from '../auth/account-authority.js';
import { assertIdentityContextMatches, setFamilyContext, withIdentityTransaction } from '../db/tx.js';
import { requireCurrentFamily } from '../family-context.js';
import { decideFamilyAction, requireFamilyAction } from '../authz.js';
import type { CommandOutcome } from '../idempotency.js';
import { toHttpError } from '../plugins/error-handler.js';

const REFERRAL_OFFER = createServerFeatureDescriptor({
  featureCode: 'REFERRAL_RESOURCE_OFFER',
  featureContractRevision: 'v1',
  capabilityLabel: 'Disclose or decide to try a currently approved Referral resource',
});
const REFERRAL_STAFF_EVIDENCE = createServerFeatureDescriptor({
  featureCode: 'REFERRAL_STAFF_EVIDENCE',
  featureContractRevision: 'v1',
  capabilityLabel: 'Record a lawfully admissible Referral occurrence',
});

type FamilyReferralAction = 'REFERRAL_READ' | 'REFERRAL_CREATE' | 'REFERRAL_ACCEPT' | 'REFERRAL_DECLINE';

export interface ReferralServiceActor {
  accountId: string;
  personId: string;
  sessionEpoch: number;
  expiresAt: number;
}

export interface ReferralServiceResult {
  status: number;
  body: unknown;
  etag: string | null;
}

interface ScopedReferralResult extends ReferralServiceResult {
  offerExpiresAt?: number;
  staffAuthorityExpiresAt?: number;
}

export interface ReferralServiceDeps {
  contactSelectionSource?: (tx: pg.PoolClient) => ReferralContactSelectionSource;
  resourceSource?: (tx: pg.PoolClient) => ReferralResourceSource;
  evidenceSource?: (tx: pg.PoolClient) => ReferralEvidenceSource;
}

interface ReferralCaseInput {
  actor: ReferralServiceActor;
  caseId: string;
}

interface CreateReferralInput extends ReferralCaseInput {
  expectedCaseVersion: number;
  idempotencyKey: string;
  resourceId: string;
  resourceVersion: number;
}

interface ReferralTransitionInput extends ReferralCaseInput {
  referralId: string;
  expectedVersion: number;
  idempotencyKey: string;
}

function httpError(code: string, message?: string): Error {
  const mapped = toHttpError(code, message);
  return Object.assign(new Error(mapped.message), mapped);
}

function assertReleaseTime(actor: ReferralServiceActor, result: ScopedReferralResult, now: number): void {
  if (now >= actor.expiresAt) throw httpError('UNAUTHENTICATED');
  if (result.staffAuthorityExpiresAt !== undefined && now >= result.staffAuthorityExpiresAt) {
    throw httpError('CASE_NOT_FOUND');
  }
  if (result.offerExpiresAt !== undefined && now >= result.offerExpiresAt) {
    throw httpError('DEPENDENCY_UNAVAILABLE', 'Referral offer authorization or resource expired');
  }
}

async function withFamilyReferralTransaction(
  pool: pg.Pool,
  input: ReferralCaseInput & { referralId?: string },
  action: FamilyReferralAction,
  run: (tx: pg.PoolClient, target: CaseRow) => Promise<ScopedReferralResult>
): Promise<ReferralServiceResult> {
  const { accountId, personId } = input.actor;
  // Follow the existing Account → Person → Family → Membership → Case order.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const result = await withIdentityTransaction(pool, { accountId, purpose: 'SELF_IDENTITY' }, async (tx) => {
        const account = await getAccountById(tx, accountId, 'FOR SHARE');
        if (!account || !hasAuthenticatedSessionAuthority(
          { status: account.status, sessionEpoch: account.session_epoch }, input.actor.sessionEpoch
        )) {
          throw httpError('UNAUTHENTICATED');
        }
        const person = await lockPersonForRead(tx, personId);
        if (!person || person.account_id !== accountId) throw httpError('UNAUTHENTICATED');
        await assertIdentityContextMatches(tx, { accountId, personId, purpose: 'SELF_IDENTITY' });

        const familyId = await requireCurrentFamily(tx, personId);
        await setFamilyContext(tx, familyId, personId, 'FAMILY_MANAGEMENT');
        const familyLocked = await lockFamilyForPrimaryDecision(tx, familyId);
        const membership = await lockFamilyMemberForRead(tx, familyId, personId);
        if (!familyLocked || !membership || await requireCurrentFamily(tx, personId) !== familyId) {
          throw httpError('FORBIDDEN');
        }
        await requireFamilyAction(tx, {
          accountId,
          personId,
          familyId,
          caseId: input.caseId,
          action,
          purpose: 'FAMILY_MANAGEMENT',
          resource: {
            type: 'REFERRAL',
            familyId,
            caseId: input.caseId,
            ...(input.referralId === undefined ? {} : { referralId: input.referralId }),
          },
        });

        // The Case lock pins the version and Safety status without advancing the Case.
        // Do not wait with Family held if a Case FK writer is waiting for Family.
        const target = await getCaseForUpdate(tx, input.caseId, { nowait: true });
        if (!target || target.family_id !== familyId) throw httpError('CASE_NOT_FOUND', 'Case not found');
        const result = await run(tx, target);
        const clock = await sampleDatabaseReleaseClock(tx);
        assertReleaseTime(input.actor, result, clock.releaseAt.getTime());
        return result;
      });
      assertReleaseTime(input.actor, result, Date.now());
      return { status: result.status, body: result.body, etag: result.etag };
    } catch (error) {
      if (error instanceof ReferralError) throw httpError(error.code, error.message);
      if (!(error instanceof Error) || (error as NodeJS.ErrnoException).code !== '55P03') throw error;
    }
  }
  throw httpError('DEPENDENCY_UNAVAILABLE', 'The Case is busy');
}

function receiptBody(receipt: ReferralReceipt): ReferralReceiptResponseValue {
  return ReferralReceiptResponse.parse({
    id: receipt.id,
    caseId: receipt.caseId,
    status: receipt.status,
    version: receipt.version,
    recordedAt: receipt.recordedAt.toISOString(),
  });
}

async function runReferralCommand(
  tx: pg.PoolClient,
  input: {
    actorAccountId: string;
    commandType: string;
    idempotencyKey: string;
    requestHash: string;
  },
  command: () => Promise<{ status: number; body: unknown }>,
  terminalDecline?: ReferralRecord,
): Promise<CommandOutcome> {
  const key = {
    actorAccountId: input.actorAccountId,
    commandType: input.commandType,
    keyBytes: caseIdempotencyKeyBytes(input.idempotencyKey),
  };
  await lockIdempotencyKey(tx, key.actorAccountId, key.commandType, key.keyBytes.toString('hex'));
  const slot = await acquireIdempotencySlot(tx, { ...key, requestHash: input.requestHash });
  if (slot.kind === 'MISMATCH') return { action: 'MISMATCH' };
  if (slot.kind === 'REPLAY') {
    if (terminalDecline && typeof slot.body === 'object' && slot.body !== null &&
        'originalReferralReceiptId' in slot.body) {
      const original = await readOriginalDeclineReceipt(tx, terminalDecline);
      if (slot.body.originalReferralReceiptId !== original.id) {
        throw new Error('Invalid stored Referral receipt reference');
      }
      return { action: 'REPLAY', status: original.response_status, body: original.response_body };
    }
    return { action: 'REPLAY', status: slot.status, body: slot.body };
  }
  if (slot.kind !== 'OWNED') throw httpError('INTERNAL_ERROR', 'Referral receipt slot unavailable');

  const response = await command();
  if (terminalDecline) {
    const original = await readOriginalDeclineReceipt(tx, terminalDecline);
    await completeIdempotency(tx, {
      ...key, status: original.response_status, body: { originalReferralReceiptId: original.id },
    });
    return { action: 'REPLAY', status: original.response_status, body: original.response_body };
  }
  await completeIdempotency(tx, { ...key, ...response });
  return { action: 'EXECUTED', ...response };
}

async function readOriginalDeclineReceipt(tx: pg.PoolClient, referral: ReferralRecord) {
  const { rows: [receipt] } = await tx.query<{
    id: string; response_status: number; response_body: unknown;
  }>('SELECT * FROM app.referral_original_decline_receipt($1, $2)', [referral.caseId, referral.id]);
  if (!receipt) throw new Error('Original Referral decline receipt is unavailable');
  return receipt;
}

function commandResult(
  outcome: CommandOutcome,
  input: ReferralCaseInput & { referralId?: string },
  expectedStatus: ReferralReceiptResponseValue['status'],
  offerExpiresAt?: number
): ScopedReferralResult {
  if (outcome.action === 'MISMATCH') throw httpError('IDEMPOTENCY_PAYLOAD_MISMATCH');
  const body = ReferralReceiptResponse.parse(outcome.body);
  const status = expectedStatus === 'PROPOSED' ? 201 : 200;
  if (outcome.status !== status || body.caseId !== input.caseId || body.status !== expectedStatus ||
      (input.referralId !== undefined && body.id !== input.referralId) ||
      (expectedStatus === 'PROPOSED' && body.version !== 1)) {
    throw new Error('Invalid stored Referral command receipt');
  }
  return {
    status,
    body,
    etag: `"referral-v${body.version}"`,
    ...(offerExpiresAt === undefined ? {} : { offerExpiresAt }),
  };
}

async function evaluateReferralProcessing(
  tx: pg.PoolClient, actorPersonId: string, descriptor = REFERRAL_OFFER, targetPersonId = actorPersonId,
) {
  await getComplianceProfileForUpdate(tx, targetPersonId);
  await lockComplianceFeatureEvaluationBasis(tx, descriptor);
  return evaluateComplianceAtTransactionTime(drizzle(tx), tx, {
    descriptor,
    actorPersonId,
    targetPersonId,
    supportedObligations: [],
  });
}

type EvidenceProcessingOutcome =
  | { readonly kind: 'ALLOW'; readonly expiresAt: number; readonly subjectPersonId: string | null }
  | { readonly kind: 'DENIED' | 'INVALID' | 'UNAVAILABLE' };

async function checkReferralEvidenceProcessing(
  tx: pg.PoolClient,
  source: ReferralEvidenceSource,
  request: ReferralEvidenceRequest,
  descriptor: typeof REFERRAL_OFFER,
  staffPolicyUntil?: string | null,
): Promise<EvidenceProcessingOutcome> {
  const scope = await source.resolveProcessingScope(request);
  if (scope.status !== 'VERIFIED') return { kind: scope.status } as const;
  if (scope.processing.kind === 'NOT_REQUIRED') {
    return { kind: 'ALLOW', expiresAt: Infinity, subjectPersonId: null } as const;
  }
  const subjectPersonId = scope.processing.subjectPersonId;
  if (staffPolicyUntil !== undefined) {
    const { rows: [qualification] } = await tx.query<{ allowed: boolean }>(
      'SELECT app.referral_subject_processing_allowed($1, $2, $3, $4::jsonb, $5) AS allowed',
      [request.referral.caseId, request.referral.id, request.use, JSON.stringify(request.reference), subjectPersonId],
    );
    if (qualification?.allowed !== true) return { kind: 'DENIED' };
    return {
      kind: 'ALLOW',
      expiresAt: staffPolicyUntil === null ? Infinity : Date.parse(staffPolicyUntil),
      subjectPersonId,
    };
  }
  const result = await evaluateReferralProcessing(tx, request.actorPersonId, descriptor, subjectPersonId);
  if (result.gate !== 'ALLOW') return { kind: 'DENIED' };
  return {
    kind: 'ALLOW',
    expiresAt: result.effectiveUntil === null ? Infinity : Date.parse(result.effectiveUntil),
    subjectPersonId,
  };
}

function offerExpiry(resource: Extract<ReferralResourceResolution, { status: 'VERIFIED' }>['resource'], policyUntil: string | null): number {
  return Math.min(resource.validUntil?.getTime() ?? Infinity, policyUntil === null ? Infinity : Date.parse(policyUntil));
}

async function requireCurrentOffer(
  tx: pg.PoolClient,
  personId: string,
  resourceInput: ReferralResourceSourceInput,
  deps: ReferralServiceDeps
) {
  const source = deps.resourceSource?.(tx) ?? createUnavailableReferralResourceSource();
  const resolution = await source.resolve(resourceInput);
  if (resolution.status !== 'VERIFIED') {
    throw httpError('REFERRAL_RESOURCE_UNAVAILABLE', 'Support resource is not currently available for this Case');
  }
  const policy = await evaluateReferralProcessing(tx, personId);
  if (policy.gate !== 'ALLOW') {
    if (policy.reasonCode === 'COMPLIANCE_POLICY_MISSING' || policy.reasonCode === 'COMPLIANCE_APPLICABILITY_UNKNOWN') {
      throw httpError('DEPENDENCY_UNAVAILABLE', 'Referral offer policy is unavailable');
    }
    throw httpError('FORBIDDEN', 'Referral offer processing is not authorized');
  }
  return { resource: resolution.resource, expiresAt: offerExpiry(resolution.resource, policy.effectiveUntil) };
}

export async function listReferrals(
  pool: pg.Pool,
  input: ReferralCaseInput,
  deps: ReferralServiceDeps = {}
): Promise<ReferralServiceResult> {
  return withFamilyReferralTransaction(pool, input, 'REFERRAL_READ', async (tx, target) => {
    const rows = await listReferralsForCase(tx, target.id);
    const source = deps.resourceSource?.(tx) ?? createUnavailableReferralResourceSource();
    let policy: Awaited<ReturnType<typeof evaluateReferralProcessing>> | undefined;
    let offerExpiresAt = Infinity;
    const items = [];
    for (const row of rows) {
      const identity = { resourceId: row.resourceId, resourceVersion: row.resourceVersion };
      const resolution = await source.resolve({ caseId: target.id, familyId: target.family_id, ...identity });
      if (resolution.status === 'VERIFIED') policy ??= await evaluateReferralProcessing(tx, input.actor.personId);
      const historical = {
        id: row.id,
        status: row.status,
        version: row.version,
        recordedAt: row.updatedAt.toISOString(),
      };
      if (resolution.status === 'VERIFIED' && policy?.gate === 'ALLOW') {
        offerExpiresAt = Math.min(offerExpiresAt, offerExpiry(resolution.resource, policy.effectiveUntil));
        items.push({
          ...historical,
          resource: { ...identity, availability: 'CURRENT', displayName: resolution.resource.displayName, contactPath: resolution.resource.contactPath },
        });
      } else {
        items.push({ ...historical, resource: { ...identity, availability: resolution.status === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'UNKNOWN' } });
      }
    }
    return { status: 200, body: { resultKind: 'COMPLETE', items }, etag: null, offerExpiresAt };
  });
}

export async function createReferralForCase(
  pool: pg.Pool,
  input: CreateReferralInput,
  deps: ReferralServiceDeps = {}
): Promise<ReferralServiceResult> {
  return withFamilyReferralTransaction(pool, input, 'REFERRAL_CREATE', async (tx, target) => {
    const scope = { caseId: target.id, familyId: target.family_id, resourceId: input.resourceId, resourceVersion: input.resourceVersion };
    const offer = await requireCurrentOffer(tx, input.actor.personId, scope, deps);
    const outcome = await runReferralCommand(tx, {
      actorAccountId: input.actor.accountId,
      commandType: 'REFERRAL_CREATE',
      idempotencyKey: input.idempotencyKey,
      requestHash: hashPayload({ ...scope, command: REFERRAL_COMMAND.CREATE, expectedCaseVersion: input.expectedCaseVersion }),
    }, async () => {
      // A legitimately authorized replay retains the original receipt and ETag.
      if (target.version !== input.expectedCaseVersion) throw httpError('STALE_CASE_VERSION', 'Case version is stale');
      const receipt = await createReferral(tx, {
        ...scope,
        expectedCaseVersion: input.expectedCaseVersion,
        idempotencyKey: input.idempotencyKey,
        sessionEpoch: input.actor.sessionEpoch,
        expectedContentHash: offer.resource.contentHash,
      });
      return { status: 201, body: receiptBody(receipt) };
    });
    return commandResult(outcome, input, 'PROPOSED', offer.expiresAt);
  });
}

async function transitionReferral(
  pool: pg.Pool,
  input: ReferralTransitionInput,
  command: typeof REFERRAL_COMMAND.ACCEPT | typeof REFERRAL_COMMAND.DECLINE,
  deps: ReferralServiceDeps = {}
): Promise<ReferralServiceResult> {
  const action = command === 'ACCEPT' ? 'REFERRAL_ACCEPT' : 'REFERRAL_DECLINE';
  return withFamilyReferralTransaction(pool, input, action, async (tx, target) => {
    const scope = { caseId: target.id, familyId: target.family_id, referralId: input.referralId };
    const referral = await getReferral(tx, scope);
    // A refusal records the viewer's own decision even if the resource became unavailable.
    const offer = command === 'ACCEPT' ? await requireCurrentOffer(tx, input.actor.personId, {
      caseId: target.id,
      familyId: target.family_id,
      resourceId: referral.resourceId,
      resourceVersion: referral.resourceVersion,
    }, deps) : null;
    const outcome = await runReferralCommand(tx, {
      actorAccountId: input.actor.accountId,
      commandType: action,
      idempotencyKey: input.idempotencyKey,
      requestHash: hashPayload({ ...scope, command, expectedVersion: input.expectedVersion }),
    }, async () => {
      const decision = {
        ...scope, expectedVersion: input.expectedVersion, idempotencyKey: input.idempotencyKey,
        sessionEpoch: input.actor.sessionEpoch,
      };
      const receipt = offer === null ? await declineReferral(tx, decision) : await acceptReferral(tx, {
        ...decision,
        expectedContentHash: offer.resource.contentHash,
      });
      return { status: 200, body: receiptBody(receipt) };
    }, command === 'DECLINE' && referral.status === 'DECLINED' ? referral : undefined);
    return commandResult(outcome, input, command === 'ACCEPT' ? 'ACCEPTED' : 'DECLINED', offer?.expiresAt);
  });
}

export async function acceptReferralForCase(pool: pg.Pool, input: ReferralTransitionInput, deps: ReferralServiceDeps = {}): Promise<ReferralServiceResult> {
  return transitionReferral(pool, input, 'ACCEPT', deps);
}

export async function declineReferralForCase(pool: pg.Pool, input: ReferralTransitionInput): Promise<ReferralServiceResult> {
  return transitionReferral(pool, input, 'DECLINE');
}

type StaffReferralDecision =
  | { readonly command: 'RECORD_CONTACTED' | 'RECORD_CONNECTED'; readonly reference: ReferralEvidenceRef }
  | { readonly command: 'MARK_UNREACHABLE'; readonly references: readonly ReferralEvidenceRef[] };

const STAFF_REFERRAL_COMMANDS = {
  RECORD_CONTACTED: { action: 'REFERRAL_RECORD_CONTACTED', status: 'CONTACTED', outcome: 'ATTEMPTED' },
  RECORD_CONNECTED: { action: 'REFERRAL_RECORD_CONNECTED', status: 'CONNECTED', outcome: 'CONNECTED' },
  MARK_UNREACHABLE: { action: 'REFERRAL_MARK_UNREACHABLE', status: 'UNREACHABLE', outcome: 'FAILED' },
} as const;

const STAFF_REFERRAL_PURPOSE = 'REFERRAL_EXCEPTION_SUPPORT';

export type ReferralFactResult =
  | { readonly resultKind: 'COMPLETE'; readonly fact: {
      readonly id: string;
      readonly status: ReferralRecord['status'];
      readonly version: number;
      readonly resourceId: string;
      readonly resourceVersion: number;
      readonly resourceAvailability: 'CURRENT' | 'UNKNOWN' | 'UNAVAILABLE';
      readonly handoff: ReferralEvidenceRef | null;
    } | null }
  | { readonly resultKind: 'UNKNOWN' | 'UNAVAILABLE' | 'DENIED' };

export interface ReferralFactInput extends ReferralCaseInput {
  familyId: string;
  referralId: string;
  expectedVersion: number;
  action: 'REFERRAL_READ';
  purpose: 'FAMILY_MANAGEMENT';
}

export async function readReferralFacts(
  consumer: pg.Pool | AuthorizedCaseReadContext,
  input: ReferralFactInput,
  deps: ReferralServiceDeps = {},
): Promise<ReferralFactResult> {
  if (input.action !== 'REFERRAL_READ' || input.purpose !== 'FAMILY_MANAGEMENT') return { resultKind: 'DENIED' };
  try {
    const run = async (tx: pg.PoolClient, target: CaseRow) => {
      const response = (body: ReferralFactResult, expiresAt?: number) => ({
        status: 200, etag: null, body,
        ...(expiresAt === undefined ? {} : { offerExpiresAt: expiresAt }),
      });
      if (target.family_id !== input.familyId) return response({ resultKind: 'DENIED' });
      const referral = await getReferral(tx, { caseId: target.id, referralId: input.referralId }).catch((error) => {
        if (error instanceof ReferralError && error.code === 'REFERRAL_NOT_FOUND') return null;
        throw error;
      });
      if (!referral) return response({ resultKind: 'COMPLETE', fact: null });
      if (referral.version !== input.expectedVersion) return response({ resultKind: 'UNKNOWN' });

      const source = deps.resourceSource?.(tx) ?? createUnavailableReferralResourceSource();
      const resource = await source.resolve(referral);
      const policy = resource.status === 'VERIFIED' ? await evaluateReferralProcessing(tx, input.actor.personId) : null;
      const current = resource.status === 'VERIFIED' && policy?.gate === 'ALLOW';
      const resourceAvailability = current ? 'CURRENT' : resource.status === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'UNKNOWN';
      let expiresAt = current ? offerExpiry(resource.resource, policy.effectiveUntil) : Infinity;
      let handoff: ReferralEvidenceRef | null = null;
      if (referral.status === 'CONNECTED') {
        const reference = await readReferralHandoffReference(tx, referral);
        if (!reference) return response({ resultKind: 'UNKNOWN' });
        if (!current) return response({ resultKind: resource.status === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'UNKNOWN' });
        const evidenceSource = deps.evidenceSource?.(tx);
        if (!evidenceSource) return response({ resultKind: 'UNAVAILABLE' });
        const request = {
          use: 'VERIFY_CURRENT_HANDOFF' as const, reference, referral,
          actorAccountId: input.actor.accountId, actorPersonId: input.actor.personId,
        };
        const processing = await checkReferralEvidenceProcessing(tx, evidenceSource, request, REFERRAL_OFFER);
        if (processing.kind !== 'ALLOW') {
          return response({ resultKind: processing.kind === 'INVALID' ? 'UNKNOWN' : processing.kind });
        }
        expiresAt = Math.min(expiresAt, processing.expiresAt);
        const evidence = await evidenceSource.resolve(request);
        if (evidence.status !== 'VERIFIED') {
          return response({ resultKind: evidence.status === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'UNKNOWN' });
        }
        const now = (await sampleDatabaseReleaseClock(tx)).releaseAt.getTime();
        if (!matchesOccurrence(evidence.proof, reference, referral, 'CONNECTED', now)) {
          return response({ resultKind: 'UNKNOWN' });
        }
        expiresAt = Math.min(expiresAt, evidence.validUntil?.getTime() ?? Infinity);
        if (!(expiresAt > now)) return response({ resultKind: 'UNAVAILABLE' });
        handoff = reference;
      }
      const { id, status, version, resourceId, resourceVersion } = referral;
      return response({
        resultKind: 'COMPLETE', fact: { id, status, version, resourceId, resourceVersion, resourceAvailability, handoff },
      }, expiresAt);
    };

    if ('tx' in consumer) {
      const { tx, actor, caseRow, familyId, tokenPayload, registerNonProtectedExpiry } = consumer;
      if (caseRow.id !== input.caseId || familyId !== input.familyId ||
          actor.accountId !== input.actor.accountId || actor.personId !== input.actor.personId ||
          tokenPayload.epoch !== input.actor.sessionEpoch || tokenPayload.exp * 1000 !== input.actor.expiresAt) {
        return { resultKind: 'DENIED' };
      }
      await assertIdentityContextMatches(tx, { ...actor, purpose: input.purpose });
      // The consumer already holds the account, family, membership and Case
      // locks. Referral separately authorizes its own action and disclosure.
      await requireFamilyAction(tx, {
        ...actor, familyId, caseId: input.caseId, action: input.action, purpose: input.purpose,
        resource: { type: 'REFERRAL', familyId, caseId: input.caseId },
      });
      const result = await run(tx, caseRow);
      assertReleaseTime(input.actor, result, (await sampleDatabaseReleaseClock(tx)).releaseAt.getTime());
      if (result.offerExpiresAt !== undefined && Number.isFinite(result.offerExpiresAt)) {
        registerNonProtectedExpiry(new Date(result.offerExpiresAt));
      }
      return result.body;
    }

    const result = await withFamilyReferralTransaction(consumer, { actor: input.actor, caseId: input.caseId }, input.action, run);
    return result.body as ReferralFactResult;
  } catch (error) {
    if (error instanceof Error && 'statusCode' in error) {
      if (error.statusCode === 401 || error.statusCode === 403 || error.statusCode === 404) return { resultKind: 'DENIED' };
      if (error.statusCode === 503) return { resultKind: 'UNAVAILABLE' };
    }
    throw error;
  }
}

export async function verifyCurrentHandoff(consumer: pg.Pool | AuthorizedCaseReadContext, input: ReferralFactInput, deps: ReferralServiceDeps = {}) {
  const result = await readReferralFacts(consumer, input, deps);
  if (result.resultKind !== 'COMPLETE') return result;
  return result.fact?.handoff
    ? { resultKind: 'VERIFIED' as const, reference: result.fact.handoff, version: result.fact.version }
    : { resultKind: 'NO_CURRENT_HANDOFF' as const };
}

function matchesOccurrence(
  proof: ReferralOccurrenceProof,
  reference: ReferralEvidenceRef,
  referral: ReferralRecord,
  outcome: ReferralOccurrenceProof['outcome'],
  now: number,
): boolean {
  return proof.evidence.sourceId === reference.sourceId && proof.evidence.recordId === reference.recordId &&
    proof.evidence.recordVersion === reference.recordVersion && proof.referralId === referral.id &&
    proof.caseId === referral.caseId && proof.resourceId === referral.resourceId &&
    proof.resourceVersion === referral.resourceVersion && proof.outcome === outcome &&
    Date.parse(proof.occurredAt) <= now;
}

async function resolveStaffReferralReadAuthority(tx: pg.PoolClient, input: ReferralCaseInput) {
  const { accountId, personId, expiresAt } = input.actor;
  // C3 may catch 42501 after waiting on the Case, leaving the SQL transaction
  // aborted. Recover the read probe before checking the session's current clock.
  await tx.query('SAVEPOINT staff_referral_read_authority');
  const context = await createProductionExceptionSupportSource(tx).resolve({
    accountId, personId, caseId: input.caseId,
  });
  if (context.status === 'DENIED') {
    await tx.query('ROLLBACK TO SAVEPOINT staff_referral_read_authority');
  }
  await tx.query('RELEASE SAVEPOINT staff_referral_read_authority');

  if ((await sampleDatabaseReleaseClock(tx)).releaseAt.getTime() >= expiresAt) {
    throw httpError('UNAUTHENTICATED');
  }
  if (context.status === 'DENIED') throw httpError('CASE_NOT_FOUND');
  if (context.status === 'UNAVAILABLE') throw httpError('DEPENDENCY_UNAVAILABLE');
  return context;
}

async function resolveStaffReferralContext(tx: pg.PoolClient, input: ReferralCaseInput, checkSessionTime = false) {
  const { accountId, personId } = input.actor;
  await assertIdentityContextMatches(tx, { accountId, personId, purpose: 'SELF_IDENTITY' });
  const account = await getAccountById(tx, accountId, 'FOR SHARE');
  const person = await lockPersonForReadNowait(tx, personId);
  if (!account || !person || person.account_id !== accountId ||
      !hasAuthenticatedSessionAuthority(
        { status: account.status, sessionEpoch: account.session_epoch }, input.actor.sessionEpoch,
      )) {
    throw httpError('UNAUTHENTICATED');
  }
  if (checkSessionTime && (await sampleDatabaseReleaseClock(tx)).releaseAt.getTime() >= input.actor.expiresAt) {
    throw httpError('UNAUTHENTICATED');
  }
  await tx.query('SELECT app.set_identity_context($1, $2)', [accountId, STAFF_REFERRAL_PURPOSE]);
  if (checkSessionTime) return resolveStaffReferralReadAuthority(tx, input);
  const context = await createProductionExceptionSupportSource(tx).resolve({
    accountId, personId, caseId: input.caseId,
  });
  if (context.status === 'DENIED') throw httpError('CASE_NOT_FOUND');
  if (context.status === 'UNAVAILABLE') throw httpError('DEPENDENCY_UNAVAILABLE');
  return context;
}

const selectionUnavailable = () => httpError('DEPENDENCY_UNAVAILABLE', 'Referral selection is unavailable');
async function protectedSourceRead<T>(read: () => Promise<T>): Promise<T> {
  try { return await read(); }
  catch { throw selectionUnavailable(); }
}
function assertSelectionScope(expected: ReferralSelectionScope, value: ReferralSelectionScope) {
  if (!value || (Object.keys(expected) as (keyof ReferralSelectionScope)[]).some(k => expected[k] !== value[k])) {
    throw selectionUnavailable();
  }
}
function selectionExpiry(value: Date | null) {
  if (value === null) return Infinity;
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw selectionUnavailable();
  return value.getTime();
}
function displayText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max &&
    value.trim() === value && !/[\u0000-\u001f\u007f]/u.test(value);
}

async function listContactSelection(tx: pg.PoolClient, input: ReferralCaseInput,
  context: { caseId: string; familyId: string; assignmentId: string }, deps: ReferralServiceDeps) {
  const selection = deps.contactSelectionSource?.(tx);
  const source = deps.evidenceSource?.(tx);
  if (!selection || !source) throw selectionUnavailable();
  const {accountId, personId} = input.actor;
  const policy = await evaluateReferralProcessing(tx, personId, REFERRAL_STAFF_EVIDENCE);
  if (policy.gate !== 'ALLOW') throw selectionUnavailable();
  let deadline = policy.effectiveUntil === null ? Infinity : Date.parse(policy.effectiveUntil);
  const items = [];
  const requireLive = async () => {
    const now = (await sampleDatabaseReleaseClock(tx)).releaseAt.getTime();
    if (!(deadline > now)) throw selectionUnavailable();
    return now;
  };
  await requireLive();
  for (const referral of await listAcceptedStaffReferrals(tx, context)) {
    await requireLive();
    const scope = {caseId: context.caseId, familyId: context.familyId, assignmentId: context.assignmentId,
      actorAccountId: accountId, actorPersonId: personId, referralId: referral.id,
      resourceId: referral.resourceId, resourceVersion: referral.resourceVersion};
    const listing = await protectedSourceRead(() => selection.list(scope));
    if (!listing || listing.status !== 'VERIFIED' || !Array.isArray(listing.references)) throw selectionUnavailable();
    assertSelectionScope(scope, listing.scope);
    deadline = Math.min(deadline, selectionExpiry(listing.validUntil));
    await requireLive();
    const seen = new Set<string>();
    let serviceLabel: string | undefined;
    const contactEvents = [];
    for (const reference of listing.references) {
      if (!isValidEvidenceRef(reference)) throw selectionUnavailable();
      const key = JSON.stringify([reference.sourceId, reference.recordId, reference.recordVersion]);
      if (seen.has(key)) throw selectionUnavailable();
      seen.add(key);
      const request = {use: 'RECORD_CONTACTED' as const, reference, referral,
        actorAccountId: accountId, actorPersonId: personId};
      await requireLive();
      const processing = await protectedSourceRead(() => checkReferralEvidenceProcessing(tx, source, request, REFERRAL_STAFF_EVIDENCE, policy.effectiveUntil));
      if (processing.kind !== 'ALLOW') throw selectionUnavailable();
      deadline = Math.min(deadline, processing.expiresAt);
      await requireLive();
      const resolved = await protectedSourceRead(() => source.resolve(request));
      const now = (await sampleDatabaseReleaseClock(tx)).releaseAt.getTime();
      if (!resolved || resolved.status !== 'VERIFIED' || !resolved.proof || !isValidEvidenceRef(resolved.proof.evidence) ||
          !matchesOccurrence(resolved.proof, reference, referral, 'ATTEMPTED', now)) throw selectionUnavailable();
      deadline = Math.min(deadline, selectionExpiry(resolved.validUntil));
      if (!(deadline > now)) throw selectionUnavailable();
      const display = await protectedSourceRead(() => selection.display(scope, reference));
      if (!display || display.status !== 'VERIFIED') throw selectionUnavailable();
      assertSelectionScope(scope, display.scope);
      if (!isValidEvidenceRef(display.evidence) || display.evidence.sourceId !== reference.sourceId ||
          display.evidence.recordId !== reference.recordId || display.evidence.recordVersion !== reference.recordVersion ||
          !displayText(display.serviceLabel, 80) || !displayText(display.description, 120) ||
          (serviceLabel !== undefined && display.serviceLabel !== serviceLabel)) throw selectionUnavailable();
      deadline = Math.min(deadline, selectionExpiry(display.validUntil));
      serviceLabel = display.serviceLabel;
      contactEvents.push({occurredAt: resolved.proof.occurredAt,
        description: display.description, evidenceRef: reference});
    }
    if (serviceLabel !== undefined) items.push({referralId: referral.id, status: referral.status, version: referral.version, serviceLabel, contactEvents});
  }
  if (!(deadline > (await sampleDatabaseReleaseClock(tx)).releaseAt.getTime())) throw selectionUnavailable();
  const result = StaffReferralContactSelectionResponse.safeParse({caseId: context.caseId, items});
  if (!result.success) throw selectionUnavailable();
  return {body: result.data, deadline};
}

export async function listStaffCaseReferrals(
  pool: pg.Pool,
  input: ReferralCaseInput,
  view?: 'CONTACT_SELECTION', deps: ReferralServiceDeps = {},
): Promise<ReferralServiceResult> {
  const { accountId, personId } = input.actor;
  try {
    const result = await withIdentityTransaction(pool, { accountId, purpose: 'SELF_IDENTITY' }, async (tx) => {
      const context = await resolveStaffReferralContext(tx, input, true);
      const scope = { caseId: context.caseId, familyId: context.familyId };
      const authorizeRead = async (authority: typeof context) => {
        const decision = await decideFamilyAction(tx, {
          accountId, personId, ...scope, action: 'REFERRAL_STAFF_READ',
          purpose: STAFF_REFERRAL_PURPOSE, householdContext: false,
          resource: { type: 'REFERRAL', ...scope },
          referralExceptionSupport: { ...authority, verified: true, capability: 'EXCEPTION_SUPPORT' },
        });
        if (decision.decision !== 'ALLOW') throw httpError('CASE_NOT_FOUND');
      };

      await authorizeRead(context);
      const selection = view === 'CONTACT_SELECTION' ? await listContactSelection(tx, input, context, deps) : undefined;
      const body = selection?.body ?? StaffReferralWorkItemsResponse.parse({
        caseId: scope.caseId, items: await listStaffReferralWorkItems(tx, scope),
      });

      const latest = await resolveStaffReferralReadAuthority(tx, input);
      if (latest.assignmentId !== context.assignmentId ||
          latest.caseId !== scope.caseId || latest.familyId !== scope.familyId) {
        throw httpError('CASE_NOT_FOUND');
      }
      await authorizeRead(latest);
      const result: ScopedReferralResult = {
        status: 200, etag: null, body,
        ...(selection ? {offerExpiresAt: selection.deadline} : {}),
        staffAuthorityExpiresAt: Math.min(
          context.validUntil?.getTime() ?? Infinity, latest.validUntil?.getTime() ?? Infinity,
        ),
      };
      assertReleaseTime(input.actor, result, (await sampleDatabaseReleaseClock(tx)).releaseAt.getTime());
      return result;
    });
    assertReleaseTime(input.actor, result, Date.now());
    return { status: result.status, etag: result.etag, body: result.body };
  } catch (error) {
    if (error instanceof Error && 'code' in error) {
      if (error.code === '42501') throw httpError('CASE_NOT_FOUND');
      if (error.code === '55P03') throw httpError('DEPENDENCY_UNAVAILABLE', 'Referral authority is busy');
    }
    throw error;
  }
}

export async function recordStaffReferralDecision(
  pool: pg.Pool,
  input: ReferralTransitionInput & StaffReferralDecision,
  deps: ReferralServiceDeps = {},
): Promise<ReferralServiceResult> {
  const { accountId, personId } = input.actor;
  const { action, status, outcome } = STAFF_REFERRAL_COMMANDS[input.command];
  try {
    const result = await withIdentityTransaction(pool, { accountId, purpose: 'SELF_IDENTITY' }, async (tx) => {
      const context = await resolveStaffReferralContext(tx, input);
      const scope = { caseId: context.caseId, familyId: context.familyId, referralId: input.referralId };
      await requireFamilyAction(tx, {
        accountId, personId, familyId: scope.familyId, caseId: scope.caseId,
        action, purpose: STAFF_REFERRAL_PURPOSE, householdContext: false,
        resource: { type: 'REFERRAL', ...scope },
        referralExceptionSupport: { ...context, verified: true, capability: 'EXCEPTION_SUPPORT' },
      });

      const referral = await getReferral(tx, scope);
      const source = deps.evidenceSource?.(tx);
      if (!source) throw httpError('DEPENDENCY_UNAVAILABLE', 'Referral evidence source is unavailable');
      const policy = await evaluateReferralProcessing(tx, personId, REFERRAL_STAFF_EVIDENCE);
      if (policy.gate !== 'ALLOW') {
        if (policy.reasonCode === 'COMPLIANCE_POLICY_MISSING' || policy.reasonCode === 'COMPLIANCE_APPLICABILITY_UNKNOWN') {
          throw httpError('DEPENDENCY_UNAVAILABLE', 'Referral evidence processing policy is unavailable');
        }
        throw httpError('FORBIDDEN', 'Referral evidence processing is not authorized');
      }
      const references = input.command === 'MARK_UNREACHABLE' ? input.references : [input.reference];
      if (references.length === 0) throw httpError('REFERRAL_EVIDENCE_INVALID');
      const proofs: ReferralOccurrenceProof[] = [];
      const subjectPersonIds = new Set<string>();
      let evidenceExpiresAt = Infinity;
      const now = (await sampleDatabaseReleaseClock(tx)).releaseAt.getTime();
      const requests = references.map((reference) => ({
        use: input.command, reference, referral, actorAccountId: accountId, actorPersonId: personId,
      }));
      for (const request of requests) {
        const processing = await checkReferralEvidenceProcessing(tx, source, request, REFERRAL_STAFF_EVIDENCE, policy.effectiveUntil);
        if (processing.kind === 'UNAVAILABLE') throw httpError('DEPENDENCY_UNAVAILABLE');
        if (processing.kind === 'INVALID') throw httpError('REFERRAL_EVIDENCE_INVALID');
        if (processing.kind !== 'ALLOW') throw httpError('FORBIDDEN', 'Referral subject processing is not authorized');
        if (processing.subjectPersonId !== null) subjectPersonIds.add(processing.subjectPersonId);
        evidenceExpiresAt = Math.min(evidenceExpiresAt, processing.expiresAt);
      }
      for (const request of requests) {
        const resolved = await source.resolve(request);
        if (resolved.status === 'UNAVAILABLE') throw httpError('DEPENDENCY_UNAVAILABLE');
        if (resolved.status !== 'VERIFIED') throw httpError('REFERRAL_EVIDENCE_INVALID');
        const { proof } = resolved;
        const expiresAt = resolved.validUntil?.getTime() ?? Infinity;
        if (!matchesOccurrence(proof, request.reference, referral, outcome, now) || !(expiresAt > now)) {
          throw httpError('REFERRAL_EVIDENCE_INVALID');
        }
        evidenceExpiresAt = Math.min(evidenceExpiresAt, expiresAt);
        proofs.push(proof);
      }

      if (policy.effectiveUntil !== null) {
        evidenceExpiresAt = Math.min(evidenceExpiresAt, Date.parse(policy.effectiveUntil));
      }
      const receipt = await runReferralCommand(tx, {
        actorAccountId: accountId,
        commandType: action, idempotencyKey: input.idempotencyKey,
        requestHash: hashPayload({ ...scope, command: input.command, expectedVersion: input.expectedVersion, references }),
      }, async () => {
        const decision = {
          ...scope, expectedVersion: input.expectedVersion, idempotencyKey: input.idempotencyKey,
          sessionEpoch: input.actor.sessionEpoch, subjectPersonIds: [...subjectPersonIds],
        };
        const recorded = input.command === 'RECORD_CONTACTED'
          ? await recordReferralContacted(tx, { ...decision, proof: proofs[0]! })
          : input.command === 'RECORD_CONNECTED'
            ? await recordReferralConnected(tx, { ...decision, proof: proofs[0]! })
            : await markReferralUnreachable(tx, { ...decision, proofs });
        return { status: 200, body: receiptBody(recorded) };
      });
      const latest = await createProductionExceptionSupportSource(tx).resolve({
        accountId, personId, caseId: input.caseId,
      });
      if (latest.status !== 'VERIFIED' || latest.assignmentId !== context.assignmentId) {
        throw httpError('CASE_NOT_FOUND');
      }
      const result: ScopedReferralResult = {
        ...commandResult(receipt, input, status, evidenceExpiresAt),
        staffAuthorityExpiresAt: Math.min(
          context.validUntil?.getTime() ?? Infinity, latest.validUntil?.getTime() ?? Infinity,
        ),
      };
      assertReleaseTime(input.actor, result, (await sampleDatabaseReleaseClock(tx)).releaseAt.getTime());
      return result;
    });
    assertReleaseTime(input.actor, result, Date.now());
    return { status: result.status, body: result.body, etag: result.etag };
  } catch (error) {
    if (error instanceof ReferralError) throw httpError(error.code, error.message);
    if (error instanceof Error && 'code' in error) {
      if (error.code === '42501') throw httpError('CASE_NOT_FOUND');
      if (error.code === '55P03') throw httpError('DEPENDENCY_UNAVAILABLE', 'Referral authority is busy');
    }
    throw error;
  }
}
