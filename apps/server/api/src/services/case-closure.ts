import { createHash, createHmac } from 'node:crypto';
import { getComplianceProfileForUpdate } from '@xiaoshuyin/compliance';
import {
  acquireIdempotencySlot, assertCaseVersionIncrementable, canonicalJson, caseIdempotencyKeyBytes,
  completeIdempotency, decideOrdinaryProgression, getAccountById, getCaseForUpdate, getPersonByAccountId,
  hashPayload, lockFamilyForPrimaryDecision, lockFamilyMemberForRead, lockPersonForRead,
  sampleDatabaseReleaseClock,
} from '@xiaoshuyin/domain';
import type pg from 'pg';
import { CaregiverCaseClosure, CloseCaseReceipt } from '../../../../../packages/contracts/src/case-closure-schemas.js';
import { readCaregiverWithdrawalHistory } from '../../../../../packages/domain/src/caregiver-withdrawal-history.js';
import { withAuthorizedCaseRead } from '../auth/case-read-release.js';
import { hasAuthenticatedSessionAuthority } from '../auth/account-authority.js';
import { verifyToken } from '../auth/session-token.js';
import { isKnownAuthorizationDenial, requireFamilyAction } from '../authz.js';
import { assertIdentityContextMatches, setFamilyContext, withIdentityTransaction } from '../db/tx.js';
import { resolveCurrentFamily } from '../family-context.js';
import { toHttpError } from '../plugins/error-handler.js';

const protocol = 'xiaoshuyin.phase5.caregiver-case-closure.v1';
const commandType = 'CASE_CLOSE';
const caseIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface CloseCaregiverCaseCommand {
  actor: { accountId: string | null | undefined; personId: string | null | undefined } | null | undefined;
  authorization: string | undefined;
  sessionSecret: string;
  caseId: string;
  reason: 'USER_WITHDREW';
  expectedCaseVersion: number;
  idempotencyKey: string;
}

function fail(code: string): never {
  const error = toHttpError(code);
  throw Object.assign(new Error(error.message), error);
}

async function authorizeClosure(tx: pg.PoolClient, accountId: string, personId: string, familyId: string, caseId: string) {
  try {
    await requireFamilyAction(tx, {
      accountId, personId, familyId, action: commandType, purpose: 'FAMILY_MANAGEMENT',
      resource: { type: 'CASE', familyId, caseId }, caseId,
    });
  } catch (error) {
    if (!isKnownAuthorizationDenial(error)) throw error;
    fail('CASE_NOT_FOUND');
  }
}

function signClosure(payload: string) {
  const keyId = process.env['CAREGIVER_DRAFT_COMMIT_KEY_ID'];
  const key = process.env['CAREGIVER_DRAFT_COMMIT_KEY'];
  if (!keyId || !/^[a-zA-Z0-9_-]{1,64}$/.test(keyId) || !key || !/^[a-f0-9]{64}$/.test(key)) {
    fail('INTERNAL_ERROR');
  }
  const signingKey = createHmac('sha256', Buffer.from(key, 'hex')).update(`${protocol}:signing-key`).digest();
  const mac = createHmac('sha256', signingKey).update(`${protocol}:${keyId}:${payload}`).digest();
  return [keyId, payload, mac] as const;
}

export async function closeCaregiverCase(pool: pg.Pool, input: CloseCaregiverCaseCommand) {
  const accountId = input.actor?.accountId;
  const personId = input.actor?.personId;
  const token = input.authorization?.startsWith('Bearer ')
    ? verifyToken(input.authorization.slice(7), input.sessionSecret, -1)
    : null;
  if (!accountId || !personId || token?.accountId !== accountId) fail('UNAUTHENTICATED');
  if (!caseIdPattern.test(input.caseId)) fail('CASE_NOT_FOUND');

  const sessionExpiresAt = new Date(token.exp * 1000);
  const keyBytes = caseIdempotencyKeyBytes(input.idempotencyKey);
  const keyHash = createHash('sha256').update(keyBytes).digest('hex');

  for (let attempt = 0; ; attempt += 1) {
    try {
      const receipt = await withIdentityTransaction(pool, { accountId, purpose: 'SELF_IDENTITY' }, async (tx) => {
        const account = await getAccountById(tx, accountId, 'FOR SHARE');
        if (!account || !hasAuthenticatedSessionAuthority(
          { status: account.status, sessionEpoch: account.session_epoch }, token.epoch,
        )) fail('UNAUTHENTICATED');
        const person = await getPersonByAccountId(tx, accountId);
        if (!person || person.id !== personId) fail('UNAUTHENTICATED');
        await assertIdentityContextMatches(tx, { accountId, personId, purpose: 'SELF_IDENTITY' });
        const lockedPerson = await lockPersonForRead(tx, personId);
        if (lockedPerson?.account_id !== accountId) fail('UNAUTHENTICATED');

        const current = await resolveCurrentFamily(tx, personId);
        if (current.status !== 'RESOLVED') fail('CASE_NOT_FOUND');
        const familyId = current.family.id;
        await setFamilyContext(tx, familyId, personId, 'FAMILY_MANAGEMENT');
        await assertIdentityContextMatches(tx, { accountId, personId, purpose: 'FAMILY_MANAGEMENT' });
        await authorizeClosure(tx, accountId, personId, familyId, input.caseId);

        const request = { familyId, caseId: input.caseId, expectedCaseVersion: input.expectedCaseVersion, reason: input.reason };
        const requestHash = hashPayload(request);
        const slotInput = { actorAccountId: accountId, commandType, keyBytes };
        const slot = await acquireIdempotencySlot(tx, { ...slotInput, requestHash });

        const family = await lockFamilyForPrimaryDecision(tx, familyId);
        const membership = await lockFamilyMemberForRead(tx, familyId, personId);
        const profile = await getComplianceProfileForUpdate(tx, personId);
        const confirmed = await resolveCurrentFamily(tx, personId);
        if (!family || !membership || !profile || confirmed.status !== 'RESOLVED' ||
          confirmed.family.id !== familyId) fail('CASE_NOT_FOUND');
        await authorizeClosure(tx, accountId, personId, familyId, input.caseId);

        const caseRow = await getCaseForUpdate(tx, input.caseId, { nowait: true });
        if (!caseRow || caseRow.family_id !== familyId) fail('CASE_NOT_FOUND');
        const { transactionId, releaseAt } = await sampleDatabaseReleaseClock(tx);
        if (releaseAt >= sessionExpiresAt) fail('UNAUTHENTICATED');

        if (slot.kind === 'MISMATCH') fail('IDEMPOTENCY_PAYLOAD_MISMATCH');
        if (slot.kind !== 'OWNED' && slot.kind !== 'REPLAY') fail('INTERNAL_ERROR');
        if (slot.kind === 'OWNED') {
          const progression = decideOrdinaryProgression(caseRow.status);
          if (!progression.allowed) fail(progression.code);
          if (caseRow.status !== 'OPEN') fail('CASE_NOT_OPEN');
          if (!caseRow.is_primary) fail('CASE_NOT_PRIMARY');
          if (caseRow.version !== input.expectedCaseVersion) fail('STALE_CASE_VERSION');
          assertCaseVersionIncrementable(caseRow.version);
        }

        const payload = canonicalJson({
          protocol, operation: slot.kind === 'OWNED' ? 'COMMIT' : 'REPLAY', transactionId,
          accountId, personId, familyId, caseId: input.caseId, sessionEpoch: token.epoch,
          sessionExpiresAt: sessionExpiresAt.toISOString(), expectedCaseVersion: input.expectedCaseVersion,
          issuedAt: releaseAt.toISOString(),
          expiresAt: new Date(Math.min(releaseAt.getTime() + 30_000, sessionExpiresAt.getTime())).toISOString(),
          requestCanonical: canonicalJson(request), requestHash, idempotencyKeyHash: keyHash,
        });
        const result = await tx.query<{ receipt: unknown }>(
          'SELECT app.commit_caregiver_case_closure($1, $2, $3) AS receipt', [...signClosure(payload)],
        );
        const receipt = CloseCaseReceipt.parse(result.rows[0]?.receipt);
        if (slot.kind === 'OWNED') {
          await completeIdempotency(tx, { ...slotInput, status: 200, body: receipt });
        } else if (slot.status !== 200 || canonicalJson(slot.body) !== canonicalJson(receipt)) {
          fail('INTERNAL_ERROR');
        }
        if ((await sampleDatabaseReleaseClock(tx)).releaseAt >= sessionExpiresAt) fail('UNAUTHENTICATED');
        return receipt;
      });
      if (Date.now() >= sessionExpiresAt.getTime()) fail('UNAUTHENTICATED');
      return { receipt, expiresAt: sessionExpiresAt.getTime() };
    } catch (error) {
      const sqlstate = (error as { code?: string }).code;
      if (sqlstate === '55P03' && attempt === 0) continue;
      if (sqlstate === 'C3601') fail('UNAUTHENTICATED');
      if (sqlstate === 'C3602') fail('CASE_NOT_FOUND');
      throw error;
    }
  }
}

export async function getCaregiverCaseClosure(
  pool: pg.Pool,
  input: Pick<CloseCaregiverCaseCommand, 'actor' | 'authorization' | 'sessionSecret' | 'caseId'>,
) {
  const result = await withAuthorizedCaseRead({
    pool,
    actor: input.actor,
    authorizationHeader: input.authorization,
    sessionSecret: input.sessionSecret,
    caseId: input.caseId,
    validateCaseId: (id) => {
      if (!caseIdPattern.test(id)) fail('CASE_NOT_FOUND');
    },
    async callback({ tx, actor, caseRow, tokenPayload }) {
      const history = await readCaregiverWithdrawalHistory(tx, caseRow, actor);
      return history === null ? null : {
        history: CaregiverCaseClosure.parse(history),
        expiresAt: tokenPayload.exp * 1000,
      };
    },
  }).catch((error: unknown) => {
    if (error instanceof Error) {
      const code = (error as Error & { code?: string }).code;
      if (code === 'CASE_NOT_FOUND' || code === 'CURRENT_FAMILY_NOT_FOUND' ||
          code === 'CURRENT_FAMILY_AMBIGUOUS' || (code === '42501' && error.message === 'FAMILY_MEMBERSHIP_REQUIRED')) {
        fail('CASE_NOT_FOUND');
      }
    }
    throw error;
  });
  if (!result) fail('CASE_NOT_FOUND');
  return result;
}
