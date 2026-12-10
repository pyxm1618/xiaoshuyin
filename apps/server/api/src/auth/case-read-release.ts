/**
 * Shared authorized Case read & single post-lock release entry point (FE-003 / FE-006).
 *
 * Implements the frozen `contracts/case-read-release.md` contract:
 *   - Always re-verifies the Bearer token signature, account status, epoch, and
 *     exact Person binding in DB (`SELF_IDENTITY` + `Account FOR SHARE`), never
 *     trusting a cached `request.actor` timestamp.
 *   - Locks `Person (FOR SHARE)` before `Family (FOR UPDATE)` -> `Membership (FOR SHARE)`,
 *     re-resolves current Family under lock, authorizes `CASE_READ`, and locks `Case`.
 *   - Uses a single DB `clock_timestamp()` sampled after downstream source locks
 *     for all freshness / expiry checks (`releaseAt >= exp * 1000` fails closed).
 *   - Short-circuits conservatively after COMMIT (and before sending any 200 bytes)
 *     if the session expired or a disclosed non-protected source lapsed.
 *   - Allows at most one full transaction retry on `55P03` (NOWAIT lock conflict),
 *     current-family transition under lock, or post-commit non-protected lapse.
 */

import type pg from 'pg';
import {
  getAccountById,
  getCaseForUpdate,
  getPersonByAccountId,
  lockFamilyForPrimaryDecision,
  lockFamilyMemberForRead,
  lockPersonForRead,
  sampleDatabaseReleaseClock,
  type CaseRow,
} from '@xiaoshuyin/domain';
import { isKnownAuthorizationDenial, requireFamilyAction } from '../authz.js';
import {
  assertIdentityContextMatches,
  setFamilyContext,
  withIdentityTransaction,
} from '../db/tx.js';
import { requireCurrentFamily } from '../family-context.js';
import { toHttpError } from '../plugins/error-handler.js';
import { hasAuthenticatedSessionAuthority } from './account-authority.js';
import { verifyToken, type TokenPayload } from './session-token.js';

export interface ReleaseClock {
  transactionId: string;
  releaseAt: Date;
}

export interface AuthorizedCaseReadContext {
  tx: pg.PoolClient;
  actor: { accountId: string; personId: string };
  familyId: string;
  caseRow: CaseRow;
  tokenPayload: TokenPayload;
  sampleReleaseClock: () => Promise<ReleaseClock>;
  registerNonProtectedExpiry: (expiresAt: Date | null | undefined) => void;
}

export interface AuthorizedCaseReadInput<T> {
  pool: pg.Pool;
  actor: { accountId: string | null | undefined; personId: string | null | undefined } | null | undefined;
  authorizationHeader: string | undefined;
  sessionSecret: string;
  caseId: string;
  validateCaseId?: (caseId: string) => void;
  callback: (ctx: AuthorizedCaseReadContext) => Promise<T>;
}

class RetryableCaseReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RetryableCaseReadError';
  }
}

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

function parseBearerToken(header: string | undefined): string {
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
    throw httpError('UNAUTHENTICATED', 'Missing authorization');
  }
  const token = header.slice(7);
  if (!token || /\s/.test(token)) {
    throw httpError('UNAUTHENTICATED', 'Invalid token');
  }
  return token;
}

function isLockNotAvailable(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '55P03';
}

export async function withAuthorizedCaseRead<T>(
  input: AuthorizedCaseReadInput<T>
): Promise<T> {
  const actorAccountId = input.actor?.accountId;
  const actorPersonId = input.actor?.personId;
  if (!actorAccountId || !actorPersonId) {
    throw httpError('UNAUTHENTICATED');
  }

  const rawToken = parseBearerToken(input.authorizationHeader);
  const tokenPayload = verifyToken(rawToken, input.sessionSecret, -1);
  if (!tokenPayload || tokenPayload.accountId !== actorAccountId) {
    throw httpError('UNAUTHENTICATED');
  }

  const maxAttempts = 2;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const nonProtectedExpiries: number[] = [];

    try {
      const value = await withIdentityTransaction(
        input.pool,
        { accountId: actorAccountId, purpose: 'SELF_IDENTITY' },
        async (tx) => {
          const account = await getAccountById(tx, actorAccountId, 'FOR SHARE');
          if (
            !account ||
            !hasAuthenticatedSessionAuthority(
              { status: account.status, sessionEpoch: account.session_epoch },
              tokenPayload.epoch
            )
          ) {
            throw httpError('UNAUTHENTICATED');
          }

          const person = await getPersonByAccountId(tx, actorAccountId);
          if (!person || person.id !== actorPersonId) {
            throw httpError('UNAUTHENTICATED');
          }

          await assertIdentityContextMatches(tx, {
            accountId: actorAccountId,
            personId: person.id,
            purpose: 'SELF_IDENTITY',
          });

          const lockedPerson = await lockPersonForRead(tx, person.id);
          if (!lockedPerson || lockedPerson.account_id !== actorAccountId) {
            throw httpError('UNAUTHENTICATED');
          }

          const initialFamilyId = await requireCurrentFamily(tx, person.id);
          await setFamilyContext(tx, initialFamilyId, person.id, 'FAMILY_MANAGEMENT');
          await assertIdentityContextMatches(tx, {
            accountId: actorAccountId,
            personId: person.id,
            purpose: 'FAMILY_MANAGEMENT',
          });

          const lockedFamily = await lockFamilyForPrimaryDecision(tx, initialFamilyId);
          const lockedMembership = await lockFamilyMemberForRead(tx, initialFamilyId, person.id);
          const confirmedFamilyId = await requireCurrentFamily(tx, person.id);
          if (!lockedFamily || !lockedMembership || confirmedFamilyId !== initialFamilyId) {
            if (attempt < maxAttempts) {
              throw new RetryableCaseReadError('Current family context changed under lock');
            }
            throw httpError('CURRENT_FAMILY_AMBIGUOUS');
          }

          if (input.validateCaseId) {
            input.validateCaseId(input.caseId);
          }

          try {
            await requireFamilyAction(tx, {
              accountId: actorAccountId,
              personId: person.id,
              familyId: confirmedFamilyId,
              action: 'CASE_READ',
              purpose: 'FAMILY_MANAGEMENT',
              resource: { type: 'CASE', familyId: confirmedFamilyId, caseId: input.caseId },
              caseId: input.caseId,
            });
          } catch (err) {
            if (!isKnownAuthorizationDenial(err)) throw err;
            throw httpError('CASE_NOT_FOUND', 'Case not found');
          }

          // A writer can hold a Case FK KEY SHARE before its Family fence.
          // Do not wait with Family held: 55P03 rolls back this whole attempt
          // and uses the existing bounded normal re-entry below.
          const caseRow = await getCaseForUpdate(tx, input.caseId, { nowait: true });
          if (!caseRow || caseRow.family_id !== confirmedFamilyId) {
            throw httpError('CASE_NOT_FOUND', 'Case not found');
          }

          let sampledClock: ReleaseClock | null = null;
          const sampleReleaseClock = async (): Promise<ReleaseClock> => {
            if (sampledClock) return sampledClock;
            const clock = await sampleDatabaseReleaseClock(tx);
            if (clock.releaseAt.getTime() >= tokenPayload.exp * 1000) {
              throw httpError('UNAUTHENTICATED');
            }
            sampledClock = clock;
            return clock;
          };

          const registerNonProtectedExpiry = (expiresAt: Date | null | undefined): void => {
            if (!expiresAt) return;
            const ms = expiresAt instanceof Date ? expiresAt.getTime() : new Date(expiresAt).getTime();
            if (Number.isFinite(ms)) {
              nonProtectedExpiries.push(ms);
            }
          };

          const result = await input.callback({
            tx,
            actor: { accountId: actorAccountId, personId: person.id },
            familyId: confirmedFamilyId,
            caseRow,
            tokenPayload,
            sampleReleaseClock,
            registerNonProtectedExpiry,
          });

          const releaseClock = await sampleReleaseClock();
          const releaseMs = releaseClock.releaseAt.getTime();
          if (nonProtectedExpiries.some((expMs) => releaseMs >= expMs)) {
            if (attempt < maxAttempts) {
              throw new RetryableCaseReadError('Disclosed non-protected source expired at releaseAt');
            }
            throw httpError('CASE_PHASE_CONFLICT', 'Disclosed source lapsed before commit');
          }

          return result;
        }
      );

      // Post-commit conservative short-circuit before writing any 200 bytes.
      const sendCheckNow = Date.now();
      if (sendCheckNow >= tokenPayload.exp * 1000) {
        throw httpError('UNAUTHENTICATED');
      }
      if (nonProtectedExpiries.some((expMs) => sendCheckNow >= expMs)) {
        if (attempt < maxAttempts) {
          continue;
        }
        throw httpError('CASE_PHASE_CONFLICT', 'Disclosed source expired before response release');
      }

      return value;
    } catch (err) {
      if (attempt < maxAttempts && (isLockNotAvailable(err) || err instanceof RetryableCaseReadError)) {
        continue;
      }
      throw err;
    }
  }

  throw httpError('INTERNAL_ERROR', 'Authorized case read exhausted retries');
}
