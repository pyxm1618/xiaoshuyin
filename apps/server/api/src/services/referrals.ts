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
  createReferral,
  createUnavailableReferralResourceSource,
  declineReferral,
  getAccountById,
  getCaseForUpdate,
  getReferral,
  hashPayload,
  listReferralsForCase,
  lockFamilyForPrimaryDecision,
  lockFamilyMemberForRead,
  lockPersonForRead,
  sampleDatabaseReleaseClock,
  type CaseRow,
  type ReferralReceipt,
  type ReferralResourceResolution,
  type ReferralResourceSource,
  type ReferralResourceSourceInput,
} from '@xiaoshuyin/domain';
import {
  ReferralReceiptResponse,
  type ReferralReceiptResponseValue,
} from '../../../../../packages/contracts/src/referral-schemas.js';
import { hasAuthenticatedSessionAuthority } from '../auth/account-authority.js';
import { assertIdentityContextMatches, setFamilyContext, withIdentityTransaction } from '../db/tx.js';
import { requireCurrentFamily } from '../family-context.js';
import { requireFamilyAction } from '../authz.js';
import { runIdempotentCommandInTransaction, type CommandOutcome } from '../idempotency.js';
import { toHttpError } from '../plugins/error-handler.js';

const REFERRAL_OFFER = createServerFeatureDescriptor({
  featureCode: 'REFERRAL_RESOURCE_OFFER',
  featureContractRevision: 'v1',
  capabilityLabel: 'Disclose or decide to try a currently approved Referral resource',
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
}

export interface ReferralServiceDeps {
  resourceSource?: (tx: pg.PoolClient) => ReferralResourceSource;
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

async function evaluateOffer(tx: pg.PoolClient, personId: string) {
  // Only the viewer/decision actor's own processing is in this offer. It carries
  // no child or third-party details, outbound contact, or ordinary progression.
  // A policy requiring an unsupported obligation cannot admit the offer.
  await getComplianceProfileForUpdate(tx, personId);
  await lockComplianceFeatureEvaluationBasis(tx, REFERRAL_OFFER);
  return evaluateComplianceAtTransactionTime(drizzle(tx), tx, {
    descriptor: REFERRAL_OFFER,
    actorPersonId: personId,
    targetPersonId: personId,
    supportedObligations: [],
  });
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
  const policy = await evaluateOffer(tx, personId);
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
    let policy: Awaited<ReturnType<typeof evaluateOffer>> | undefined;
    let offerExpiresAt = Infinity;
    const items = [];
    for (const row of rows) {
      const identity = { resourceId: row.resourceId, resourceVersion: row.resourceVersion };
      const resolution = await source.resolve({ caseId: target.id, familyId: target.family_id, ...identity });
      if (resolution.status === 'VERIFIED') policy ??= await evaluateOffer(tx, input.actor.personId);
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
    const outcome = await runIdempotentCommandInTransaction(tx, {
      accountId: input.actor.accountId,
      personId: input.actor.personId,
      purpose: 'FAMILY_MANAGEMENT',
      commandType: 'REFERRAL_CREATE',
      idempotencyKey: input.idempotencyKey,
      requestHash: hashPayload({ ...scope, command: REFERRAL_COMMAND.CREATE, expectedCaseVersion: input.expectedCaseVersion }),
    }, async () => {
      // A legitimately authorized replay retains the original receipt and ETag.
      if (target.version !== input.expectedCaseVersion) throw httpError('STALE_CASE_VERSION', 'Case version is stale');
      const receipt = await createReferral(tx, {
        ...scope,
        actorAccountId: input.actor.accountId,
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
    const outcome = await runIdempotentCommandInTransaction(tx, {
      accountId: input.actor.accountId,
      personId: input.actor.personId,
      purpose: 'FAMILY_MANAGEMENT',
      commandType: action,
      idempotencyKey: input.idempotencyKey,
      requestHash: hashPayload({ ...scope, command, expectedVersion: input.expectedVersion }),
    }, async () => {
      const decision = { ...scope, expectedVersion: input.expectedVersion, actorAccountId: input.actor.accountId };
      const receipt = offer === null ? await declineReferral(tx, decision) : await acceptReferral(tx, {
        ...decision,
        expectedContentHash: offer.resource.contentHash,
      });
      return { status: 200, body: receiptBody(receipt) };
    });
    return commandResult(outcome, input, command === 'ACCEPT' ? 'ACCEPTED' : 'DECLINED', offer?.expiresAt);
  });
}

export async function acceptReferralForCase(pool: pg.Pool, input: ReferralTransitionInput, deps: ReferralServiceDeps = {}): Promise<ReferralServiceResult> {
  return transitionReferral(pool, input, 'ACCEPT', deps);
}

export async function declineReferralForCase(pool: pg.Pool, input: ReferralTransitionInput): Promise<ReferralServiceResult> {
  return transitionReferral(pool, input, 'DECLINE');
}
