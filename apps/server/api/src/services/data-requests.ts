import { authorize } from '@xiaoshuyin/authorization';
import {
  getComplianceProfileForCaseAuthorization, getComplianceProfileForUpdate, hasKnownAgeAuthority,
} from '@xiaoshuyin/compliance';
import {
  acquireIdempotencySlot, canonicalJson, caseIdempotencyKeyBytes, completeIdempotency,
  getAccountById, getCaseForUpdate, getPersonByAccountId, getSelfDataRequest, hashPayload, hasOwnDialogueSource,
  listOwnA2001SourceChoices, listSelfDataRequests, lockFamilyForPrimaryDecision, lockFamilyMemberForRead, lockPersonForRead,
  recordOrFindDataRequest, sampleDatabaseReleaseClock, setDataRequestReadContext, setDataRequestSubmitContext,
  type DataRequestCursor, type DataRequestRow,
} from '@xiaoshuyin/domain';
import type pg from 'pg';
import type { z } from 'zod';
import {
  CreateDataRequestBody, DataRequestDetails, DataRequestReceipt, DataRequestReceiptItem,
} from '../../../../../packages/contracts/src/data-request-schemas.js';
import { hasAuthenticatedSessionAuthority } from '../auth/account-authority.js';
import { verifyToken } from '../auth/session-token.js';
import { isKnownAuthorizationDenial, requireFamilyAction } from '../authz.js';
import { assertIdentityContextMatches, setFamilyContext, withIdentityTransaction } from '../db/tx.js';
import { resolveCurrentFamily } from '../family-context.js';
import { toHttpError } from '../plugins/error-handler.js';

const readPurpose = 'DATA_RIGHTS_SELF_READ';
const submitPurpose = 'DATA_RIGHTS_SELF_SUBMIT';
const sourceChoicePurpose = 'DATA_RIGHTS_SELF_SOURCE_CHOICE';
const createAction = 'DATA_REQUEST_CREATE_SELF';
const pageSize = 50;
const cursorCoordinate = DataRequestReceiptItem.pick({ submittedAt: true, id: true });

interface SessionInput {
  actor?: { accountId?: string | null; personId?: string | null } | null;
  authorization: string | undefined;
  sessionSecret: string;
}
interface LockedSession {
  accountId: string;
  personId: string;
  expiresAt: number;
}

function fail(code: string): never {
  const error = toHttpError(code);
  throw Object.assign(new Error(error.message), error);
}

async function requireUnexpiredSession(tx: pg.PoolClient, session: LockedSession): Promise<void> {
  if ((await sampleDatabaseReleaseClock(tx)).releaseAt.getTime() >= session.expiresAt) fail('UNAUTHENTICATED');
}

async function withSession<T>(pool: pg.Pool, input: SessionInput, run: (tx: pg.PoolClient, session: LockedSession) => Promise<T>) {
  const accountId = input.actor?.accountId;
  const personId = input.actor?.personId;
  const token = input.authorization?.startsWith('Bearer ')
    ? verifyToken(input.authorization.slice(7), input.sessionSecret, -1)
    : null;
  if (!accountId || !personId || token?.accountId !== accountId) fail('UNAUTHENTICATED');

  return withIdentityTransaction(pool, { accountId, purpose: 'SELF_IDENTITY' }, async (tx) => {
    const account = await getAccountById(tx, accountId, 'FOR SHARE');
    if (!account || !hasAuthenticatedSessionAuthority(
      { status: account.status, sessionEpoch: account.session_epoch }, token.epoch,
    )) fail('UNAUTHENTICATED');
    const person = await getPersonByAccountId(tx, accountId);
    if (person?.id !== personId) fail('UNAUTHENTICATED');
    const session = { accountId, personId, expiresAt: token.exp * 1000 };
    await assertIdentityContextMatches(tx, { accountId, personId, purpose: 'SELF_IDENTITY' });
    if ((await lockPersonForRead(tx, personId))?.account_id !== accountId) fail('UNAUTHENTICATED');
    await requireUnexpiredSession(tx, session);
    const result = await run(tx, session);
    await requireUnexpiredSession(tx, session);
    return result;
  });
}

async function authorizeDataRequestSelf(tx: pg.PoolClient, session: LockedSession, purpose: typeof readPurpose | typeof submitPurpose | typeof sourceChoicePurpose) {
  const profile = await getComplianceProfileForCaseAuthorization(tx, session.personId);
  const adult = profile?.is_effective && profile.age_band === 'ADULT' && !profile.minor_mode &&
    hasKnownAgeAuthority({ ageBand: profile.age_band, verifiedSource: profile.verified_source });
  const allowed = authorize({
    actor: session, product: 'V1', family: null, case: null,
    resource: { type: 'SELF', personId: session.personId }, purpose,
    action: purpose === readPurpose ? 'DATA_REQUEST_READ_SELF' :
      purpose === submitPurpose ? createAction : 'DATA_REQUEST_SELECT_OWN_A2001_SOURCE',
    facts: { membership: false, familyCreatedByPersonId: null, actorAgeBand: adult ? 'ADULT' : null,
      guardianPersonId: null, targetIsFamilyMember: false },
  });
  if (allowed.decision !== 'ALLOW') fail('FORBIDDEN');
}

async function authorizeCaseSource(tx: pg.PoolClient, scope: LockedSession & { familyId: string; caseId: string }) {
  try {
    await requireFamilyAction(tx, { ...scope, action: 'CASE_READ', purpose: 'FAMILY_MANAGEMENT',
      resource: { type: 'CASE', familyId: scope.familyId, caseId: scope.caseId } });
  } catch (error) {
    if (!isKnownAuthorizationDenial(error)) throw error;
    fail('DATA_REQUEST_SCOPE_NOT_FOUND');
  }
}

function receiptOf({ id, type, scopeKind, submittedAt }: DataRequestRow) {
  return { id, type, scopeKind, submittedAt };
}

async function lockAuthorizedDataRequestCase(
  tx: pg.PoolClient, session: LockedSession, caseId: string, purpose: typeof submitPurpose | typeof sourceChoicePurpose,
) {
  await authorizeDataRequestSelf(tx, session, purpose);
  const current = await resolveCurrentFamily(tx, session.personId);
  if (current.status === 'AMBIGUOUS') fail('CURRENT_FAMILY_AMBIGUOUS');
  if (current.status !== 'RESOLVED') fail('DATA_REQUEST_SCOPE_NOT_FOUND');
  const familyId = current.family.id;
  const scope = { ...session, familyId, caseId };
  try {
    await setFamilyContext(tx, familyId, session.personId, 'FAMILY_MANAGEMENT');
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'FAMILY_MEMBERSHIP_REQUIRED') throw error;
    fail('DATA_REQUEST_SCOPE_NOT_FOUND');
  }
  await authorizeCaseSource(tx, scope);

  const family = await lockFamilyForPrimaryDecision(tx, familyId);
  const membership = await lockFamilyMemberForRead(tx, familyId, session.personId);
  if (!family || !membership) fail('DATA_REQUEST_SCOPE_NOT_FOUND');
  await getComplianceProfileForUpdate(tx, session.personId);
  await authorizeDataRequestSelf(tx, session, purpose);
  const confirmed = await resolveCurrentFamily(tx, session.personId);
  if (confirmed.status === 'AMBIGUOUS') fail('CURRENT_FAMILY_AMBIGUOUS');
  if (confirmed.status !== 'RESOLVED' || confirmed.family.id !== familyId) fail('DATA_REQUEST_SCOPE_NOT_FOUND');
  await authorizeCaseSource(tx, scope);
  const kase = await getCaseForUpdate(tx, caseId, { nowait: true });
  if (kase?.family_id !== familyId) fail('DATA_REQUEST_SCOPE_NOT_FOUND');
  return scope;
}

export async function createSelfDataRequest(
  pool: pg.Pool, input: SessionInput & { body: z.infer<typeof CreateDataRequestBody>; idempotencyKey: string },
) {
  const caseId = input.body.scope.caseId.toLowerCase();
  const messageId = input.body.scope.messageId.toLowerCase();
  const keyBytes = caseIdempotencyKeyBytes(input.idempotencyKey);
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await withSession(pool, input, async (tx, session) => {
        const scope = { ...await lockAuthorizedDataRequestCase(tx, session, caseId, submitPurpose), messageId };
        if (!await hasOwnDialogueSource(tx, scope)) fail('DATA_REQUEST_SCOPE_NOT_FOUND');
        const { familyId } = scope;

        await requireUnexpiredSession(tx, session);
        await setDataRequestSubmitContext(tx, scope);
        const requestHash = hashPayload({ type: input.body.type, scope: { kind: input.body.scope.kind,
          familyId, caseId, messageId } });
        const key = { actorAccountId: session.accountId, commandType: createAction, keyBytes };
        const slot = await acquireIdempotencySlot(tx, { ...key, requestHash });
        if (slot.kind === 'MISMATCH') fail('IDEMPOTENCY_PAYLOAD_MISMATCH');
        if (slot.kind === 'REPLAY') {
          const body = DataRequestReceipt.parse(slot.body);
          const row = await getSelfDataRequest(tx, session, body.id);
          const original = row ? { ...receiptOf(row), statusAtSubmission: 'PENDING' } : null;
          if ((slot.status !== 200 && slot.status !== 201) || canonicalJson(body) !== canonicalJson(original)) {
            fail('INTERNAL_ERROR');
          }
          return { status: slot.status, body };
        }
        if (slot.kind !== 'OWNED') fail('INTERNAL_ERROR');
        const { row, created } = await recordOrFindDataRequest(tx, scope);
        const body = DataRequestReceipt.parse({ ...receiptOf(row), statusAtSubmission: row.status });
        const status = created ? 201 : 200;
        await completeIdempotency(tx, { ...key, status, body });
        return { status, body };
      });
    } catch (error) {
      if ((error as { code?: string }).code !== '55P03') throw error;
      if (attempt > 0) fail('DATA_REQUEST_CASE_CONTEXT_CONFLICT');
    }
  }
}

async function withDataRequestRead<T>(
  pool: pg.Pool, input: SessionInput, read: (tx: pg.PoolClient, session: LockedSession) => Promise<T>,
) {
  return withSession(pool, input, async (tx, session) => {
    await getComplianceProfileForUpdate(tx, session.personId);
    await authorizeDataRequestSelf(tx, session, readPurpose);
    return read(tx, session);
  });
}

export function getSelfDataRequestDetails(pool: pg.Pool, input: SessionInput, id: string) {
  return withDataRequestRead(pool, input, async (tx, session) => {
    await setDataRequestReadContext(tx, session.accountId);
    const row = await getSelfDataRequest(tx, session, id);
    if (!row) fail('DATA_REQUEST_NOT_FOUND');
    return DataRequestDetails.parse(row);
  });
}

function encodeCursor(cursor: DataRequestCursor): string {
  return Buffer.from(`${cursor.submittedAt}/${cursor.id}`).toString('base64url');
}

function decodeCursor(cursor: string): DataRequestCursor {
  const value = Buffer.from(cursor, 'base64url').toString('utf8');
  const [submittedAt, id] = value.split('/');
  // The ISO validator accepts year zero, which PostgreSQL rejects in this timestamp format.
  if (!submittedAt || !id || submittedAt.startsWith('0000-') || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(submittedAt) ||
      !cursorCoordinate.safeParse({ submittedAt, id }).success ||
      encodeCursor({ submittedAt, id }) !== cursor) {
    fail('VALIDATION_ERROR');
  }
  return { submittedAt, id };
}

export function getMeWithDataRequestReceipts<T>(
  pool: pg.Pool, input: SessionInput, cursorQuery: string | undefined,
  readIdentity: (tx: pg.PoolClient, accountId: string) => Promise<T>,
) {
  const cursor = cursorQuery === undefined ? null : decodeCursor(cursorQuery);
  return withDataRequestRead(pool, input, async (tx, session) => {
    const identity = await readIdentity(tx, session.accountId);
    await setDataRequestReadContext(tx, session.accountId);
    const rows = await listSelfDataRequests(tx, session, cursor, pageSize + 1);
    const items = rows.slice(0, pageSize).map(row => DataRequestReceiptItem.parse(receiptOf(row)));
    return { identity, dataRequestReceipts: {
      items, nextCursor: rows.length > pageSize ? encodeCursor(rows[pageSize - 1]!) : null,
    } };
  });
}

export async function getMeWithOwnA2001SourceChoices<T>(
  pool: pg.Pool, input: SessionInput, caseId: string, cursor: string | null,
  readIdentity: (tx: pg.PoolClient, accountId: string) => Promise<T>,
) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await withSession(pool, input, async (tx, session) => {
        const identity = await readIdentity(tx, session.accountId);
        const scope = await lockAuthorizedDataRequestCase(tx, session, caseId.toLowerCase(), sourceChoicePurpose);
        const result = await listOwnA2001SourceChoices(tx, scope, cursor);
        const items = result.items.slice(0, pageSize);
        return { identity, dataRequestSourceChoices: {
          items, hasUnavailableSource: result.hasUnavailableSource,
          nextCursor: result.items.length > pageSize ? items[pageSize - 1]!.recordedAt : null,
        } };
      });
    } catch (error) {
      if ((error as { code?: string }).code !== '55P03') throw error;
      if (attempt > 0) fail('DATA_REQUEST_CASE_CONTEXT_CONFLICT');
    }
  }
}
