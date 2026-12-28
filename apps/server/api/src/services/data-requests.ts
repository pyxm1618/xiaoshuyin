import { authorize } from '@xiaoshuyin/authorization';
import {
  getComplianceProfileForCaseAuthorization, getComplianceProfileForUpdate, hasKnownAgeAuthority,
} from '@xiaoshuyin/compliance';
import {
  readOwnReturnReceipts, accessOwnReturnExport, locateOwnReturnExport, ownReturnReleaseClock, acquireIdempotencySlot, canonicalJson, caseIdempotencyKeyBytes, completeIdempotency,
  getAccountById, getCaseForUpdate, getPersonByAccountId, getSelfDataRequest, hashPayload, hasOwnDialogueSource,
  listOwnA2001SourceChoices, listSelfDataRequests, lockFamilyForPrimaryDecision, lockFamilyMemberForRead, lockPersonForRead,
  recordOrFindDataRequest, sampleDatabaseReleaseClock, setDataRequestReadContext, setDataRequestSubmitContext,
  getSelfVerificationClock, getVerifiedSubmission, verifyStaffDataRequestScope, readStaffScopeVerificationReceipt,
  listStaffVerifiedProcessing, claimStaffDataRightsRequest, getSelfDataRequestClaimTime, listStaffDataRightsRequests, readStaffDataRightsScope,
  prepareOwnVerificationReplay, bindOwnVerificationReplay, readOwnVerificationReplay,
  type DataRequestCursor, type DataRequestRow, type StaffDataRightsSession,
} from '@xiaoshuyin/domain';
import type pg from 'pg';
import { z } from 'zod';
import {
  OwnReturnHistoryItem, OwnReturnHistoryDetail, CreateOwnReturnExport, OwnReturnAttachment, OwnReturnReceipt, CreateDataRequestBody, DataRequestDetails, DataRequestDetailsWithClaim, DataRequestReceipt, DataRequestReceiptItem,
  DataRequestProgress, DataRequestProgressWithClaim, StaffDataRequestVerification,
  StaffDataRequestClaimReceipt, StaffDataRequestList, StaffVerifiedProcessingList,
} from '../../../../../packages/contracts/src/data-request-schemas.js';
import { withCurrentConfirmedCaregiverReturn } from './caregiver-action-plan.js';
import { hasAuthenticatedSessionAuthority } from '../auth/account-authority.js';
import { verifyToken } from '../auth/session-token.js';
import { isKnownAuthorizationDenial, requireFamilyAction } from '../authz.js';
import { assertIdentityContextMatches, setFamilyContext, withIdentityTransaction } from '../db/tx.js';
import { resolveCurrentFamily } from '../family-context.js';
import { toHttpError } from '../plugins/error-handler.js';
import { createStaffAuthorityCommands } from '../staff-authority/commands.js';
import { prepareVerifiedDeletion, verificationReplayKey, confirmVerifiedDeletion, captureReplayPublicationClock, replayPublicationGuard, type ReplayStore }
  from './deletion-replay-ledger.js';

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

async function authorizeDataRequestSelf(tx: pg.PoolClient, session: LockedSession, purpose: typeof readPurpose | typeof submitPurpose | typeof sourceChoicePurpose | 'DATA_RIGHTS_SELF_EXPORT',
  exportAction?: 'DATA_REQUEST_EXPORT_CREATE_SELF' | 'DATA_REQUEST_EXPORT_DOWNLOAD_SELF') {
  const profile = await getComplianceProfileForCaseAuthorization(tx, session.personId);
  const adult = profile?.is_effective && profile.age_band === 'ADULT' && !profile.minor_mode &&
    hasKnownAgeAuthority({ ageBand: profile.age_band, verifiedSource: profile.verified_source });
  const allowed = authorize({
    actor: session, product: 'V1', family: null, case: null,
    resource: { type: 'SELF', personId: session.personId }, purpose,
    action: purpose === readPurpose ? 'DATA_REQUEST_READ_SELF' :
      purpose === submitPurpose ? createAction : exportAction ?? 'DATA_REQUEST_SELECT_OWN_A2001_SOURCE',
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
        const { familyId } = scope;
        const requestHash = hashPayload({ type: input.body.type, scope: { kind: input.body.scope.kind,
          familyId, caseId, messageId } });
        if (!await hasOwnDialogueSource(tx, scope)) {
          await setDataRequestReadContext(tx, session.accountId);
          const replay = await getVerifiedSubmission(tx, scope, keyBytes, requestHash);
          if (!replay || (replay.code !== 200 && replay.code !== 201)) fail('DATA_REQUEST_SCOPE_NOT_FOUND');
          await requireUnexpiredSession(tx, session);
          return { status: replay.code, body: DataRequestReceipt.parse(replay.receipt) };
        }
        await requireUnexpiredSession(tx, session);
        await setDataRequestSubmitContext(tx, scope);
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

export function getSelfDataRequestDetails(pool: pg.Pool, input: SessionInput, id: string, includeClaim = false) {
  return withDataRequestRead(pool, input, async (tx, session) => {
    await setDataRequestReadContext(tx, session.accountId);
    const row = await getSelfDataRequest(tx, session, id);
    if (!row) fail('DATA_REQUEST_NOT_FOUND');
    if (row.status !== 'PENDING') {
      const progress = DataRequestProgress.parse({ ...row, ...await getSelfVerificationClock(tx, session, id) });
      if (!includeClaim) return progress;
      const claimedAt = await getSelfDataRequestClaimTime(tx, session, id);
      return DataRequestProgressWithClaim.parse({ ...progress, scopeReviewClaim: { claimedAt } });
    }
    const detail = DataRequestDetails.parse(row);
    if (!includeClaim) return detail;
    const claimedAt = await getSelfDataRequestClaimTime(tx, session, id);
    return DataRequestDetailsWithClaim.parse({ ...detail, scopeReviewClaim: claimedAt === null ? null : { claimedAt } });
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

const staffPurpose = 'DATA_RIGHTS_STAFF_REVIEW';

async function executeStaffDataRights<T>(
  pool: pg.Pool, input: SessionInput, caseId: string, action: 'DATA_REQUEST_STAFF_LIST' | 'DATA_REQUEST_STAFF_CLAIM' | 'DATA_REQUEST_STAFF_VERIFY_SCOPE',
  operation: (tx: pg.PoolClient, session: StaffDataRightsSession) => Promise<T>,
  // For a read with a physical response-release gate only. Commands retain
  // their existing second authorization check and are never called twice.
  readRelease?: (reread: () => Promise<T>) => void,
) {
  const actor = input.actor;
  const token = input.authorization?.startsWith('Bearer ')
    ? verifyToken(input.authorization.slice(7), input.sessionSecret, -1) : null;
  if (!actor?.accountId || !actor.personId || token?.accountId !== actor.accountId) fail('UNAUTHENTICATED');
  const identity = { accountId: actor.accountId, personId: actor.personId };
  const staff = await createStaffAuthorityCommands(pool, input.sessionSecret).readSelf(identity);
  const assignments = staff.assignments.filter(entry =>
    entry.capability === 'DATA_RIGHTS' && entry.scope === 'CASE' && entry.caseId === caseId);
  const assignment = assignments[0];
  if (assignments.length !== 1 || !assignment?.familyId || !assignment.parentGrantId) {
    fail('DATA_RIGHTS_CASE_UNAVAILABLE');
  }
  const familyId = assignment.familyId;
  const session = { caseId, epoch: token.epoch, expiresAt: new Date(token.exp * 1000),
    assignmentId: assignment.id, parentGrantId: assignment.parentGrantId };
  const inCurrentScope = <R>(run: (tx: pg.PoolClient) => Promise<R>) =>
    withIdentityTransaction(pool, { accountId: identity.accountId, purpose: staffPurpose }, async (tx) => {
      const exact = await readStaffDataRightsScope(tx, session);
      if (!exact || exact.family_id !== familyId || exact.assignment_id !== session.assignmentId ||
        exact.parent_grant_id !== session.parentGrantId) fail('DATA_RIGHTS_CASE_UNAVAILABLE');
      const decision = authorize({
        actor: identity, product: 'V1', purpose: staffPurpose, action, family: null, case: { caseId },
        resource: { type: 'CASE', caseId, familyId },
        facts: { membership: false, familyCreatedByPersonId: null, actorAgeBand: null, guardianPersonId: null,
          targetIsFamilyMember: false, staffDataRights: { ...identity, familyId, caseId,
            assignmentId: exact.assignment_id, parentGrantId: exact.parent_grant_id } },
      });
      if (decision.decision !== 'ALLOW') fail('DATA_RIGHTS_CASE_UNAVAILABLE');
      return run(tx);
    });

  const checked = async <R>(run: () => Promise<R>) => {
    try {
      const result = await run();
      if (Date.now() >= session.expiresAt.getTime()) fail('UNAUTHENTICATED');
      return result;
    } catch (error) {
      switch ((error as { code?: string }).code) {
        case 'P9201': fail('UNAUTHENTICATED');
        case 'P9204': fail('DATA_RIGHTS_CASE_UNAVAILABLE');
        case 'P9290': fail('IDEMPOTENCY_PAYLOAD_MISMATCH');
        case 'P9291': fail('DATA_REQUEST_CLAIM_CONFLICT');
        case 'P9292':
        case '55P03':
        case '40P01': fail('DEPENDENCY_UNAVAILABLE');
      }
      throw error;
    }
  };
  if (readRelease) {
    const reread = () => checked(() => inCurrentScope(tx => operation(tx, session)));
    const first = await reread();
    readRelease(reread);
    return first;
  }
  return checked(async () => {
    const result = await inCurrentScope(tx => operation(tx, session));
    await inCurrentScope(async () => undefined);
    return result;
  });
}

export function listDataRightsWorkItems(
  pool: pg.Pool, input: SessionInput, caseId: string, { cursor: cursorQuery, view }: { cursor?: string|undefined; view?: 'MY_CLAIMED_PENDING_SCOPE'|undefined },
) {
  const cursor = cursorQuery === undefined ? null : decodeCursor(cursorQuery);
  return executeStaffDataRights(pool, input, caseId, 'DATA_REQUEST_STAFF_LIST', async (tx, session) => {
    const rows = await listStaffDataRightsRequests(tx, session, cursor, view);
    const last = rows[pageSize - 1];
    return StaffDataRequestList.parse({
      items: rows.slice(0, pageSize),
      nextCursor: rows.length > pageSize && last ? encodeCursor({ id: last.requestId, submittedAt: last.submittedAt }) : null,
    });
  });
}

// SQL has already enforced the original claim chain and exact keyset order.
// Never advance past the last published row when row 51 establishes a next page.
export function presentVerifiedProcessingPage(rows: Awaited<ReturnType<typeof listStaffVerifiedProcessing>>) {
  const last = rows[pageSize-1];
  return StaffVerifiedProcessingList.parse({ items:rows.slice(0,pageSize), nextCursor:
    rows.length > pageSize && last ? 'vp1.' + encodeCursor({id:last.requestId,submittedAt:last.verifiedAt}) : null });
}

export function readVerifiedProcessingPage(
  pool: pg.Pool, input: SessionInput, caseId: string, cursorQuery: string | undefined,
  onRelease: (read: () => Promise<z.infer<typeof StaffVerifiedProcessingList>>) => void,
) {
  if (cursorQuery !== undefined && !cursorQuery.startsWith('vp1.')) fail('VALIDATION_ERROR');
  const cursor = cursorQuery === undefined ? null : decodeCursor(cursorQuery.slice(4));
  if (cursor && cursor.id !== cursor.id.toLowerCase()) fail('VALIDATION_ERROR');
  return executeStaffDataRights(pool, input, caseId, 'DATA_REQUEST_STAFF_LIST', async (tx, session) => {
    const rows = await listStaffVerifiedProcessing(tx, session, cursor);
    return presentVerifiedProcessingPage(rows);
  }, onRelease);
}

export function claimDataRightsWorkItem(
  pool: pg.Pool, input: SessionInput, caseId: string, requestId: string, key: string,
) {
  return executeStaffDataRights(pool, input, caseId, 'DATA_REQUEST_STAFF_CLAIM', async (tx, session) =>
    StaffDataRequestClaimReceipt.parse(await claimStaffDataRightsRequest(tx, session, requestId,
      caseIdempotencyKeyBytes(key), hashPayload({ caseId, requestId }))));
}

const ReplayScope = z.strictObject({
  requestId:z.uuid(), messageId:z.uuid(), scopeVersion:z.literal(1),
  items:z.array(z.strictObject({category:z.string(),referenceKind:z.string(),referenceId:z.uuid()})).min(10).max(1024),
});
const ReplayWindow = z.strictObject({deadlineMs:z.number().int(),remainingMs:z.number().int().nonnegative()});
const ReplayPreflight = z.discriminatedUnion('status',[
  z.strictObject({status:z.literal('VERIFIED')}),
  z.strictObject({status:z.literal('PENDING'),scope:ReplayScope,window:ReplayWindow}),
]);
const ReplayFact = z.strictObject({ state:z.literal('IN_PROGRESS'), ledgerId:z.uuid(), keyId:z.uuid(),
  receiptId:z.string().regex(/^[0-9a-f]{64}$/),scope:ReplayScope });
const ReplayRead = z.strictObject({fact:ReplayFact,receipt:StaffDataRequestVerification,window:ReplayWindow});

async function verifyWithIndependentReplay(pool: pg.Pool,input: SessionInput,caseId:string,requestId:string,key:string,
  store:ReplayStore) {
  const bytes=caseIdempotencyKeyBytes(key);
  const hash=hashPayload({caseId,requestId});
  const actor=input.actor?.accountId;
  if (!actor) fail('UNAUTHENTICATED');
  const keyId=verificationReplayKey(store,actor,bytes);
  try {
    // No return or suspended continuation retains first-publisher status:
    // it is used once in precisely this live business transaction.
    await executeStaffDataRights(pool,input,caseId,'DATA_REQUEST_STAFF_VERIFY_SCOPE',async(tx,session)=>{
      const start=captureReplayPublicationClock();
      const prepared=ReplayPreflight.parse(await prepareOwnVerificationReplay(tx,session,requestId,bytes,hash));
      if (prepared.status==='VERIFIED') return;
      const candidate=prepareVerifiedDeletion(store,{keyId,scope:prepared.scope},replayPublicationGuard(prepared.window,start));
      if (!candidate.firstPublisher) fail('DEPENDENCY_UNAVAILABLE');
      await bindOwnVerificationReplay(tx,session,requestId,bytes,hash,prepared.scope,store.ledgerId,keyId,candidate.receiptId);
    });
    // The old transaction is physically complete. Authorize in a fresh
    // transaction and read actual original persisted facts, not prior inputs.
    return await executeStaffDataRights(pool,input,caseId,'DATA_REQUEST_STAFF_VERIFY_SCOPE',async(tx,session)=>{
      let exact:z.infer<typeof ReplayRead>|undefined;
      await confirmVerifiedDeletion(store,async()=>{
        const start=captureReplayPublicationClock();
        exact=ReplayRead.parse(await readOwnVerificationReplay(tx,session,requestId,bytes,hash));
        if (exact.fact.keyId!==keyId || exact.fact.scope.requestId!==requestId) fail('DEPENDENCY_UNAVAILABLE');
        return {fact:exact.fact,beforeFirstLink:replayPublicationGuard(exact.window,start)};
      });
      if (!exact) fail('DEPENDENCY_UNAVAILABLE');
      const settled=ReplayRead.parse(await readOwnVerificationReplay(tx,session,requestId,bytes,hash));
      // The authoritative remaining-time sample necessarily changes on reread;
      // the original committed fact and verification receipt must never change.
      if (JSON.stringify(settled.fact)!==JSON.stringify(exact.fact) ||
        JSON.stringify(settled.receipt)!==JSON.stringify(exact.receipt)) fail('DEPENDENCY_UNAVAILABLE');
      return settled.receipt;
    });
  } catch (error) {
    if ((error as {code?:string}).code==='42501') fail('DATA_RIGHTS_CASE_UNAVAILABLE');
    // Storage failure, malformed facts and uncertain publication are all
    // explicit unavailable; no internal metadata or key leaves the service.
    if (error instanceof z.ZodError || (error instanceof Error && error.message.startsWith('Replay:')))
      fail('DEPENDENCY_UNAVAILABLE');
    throw error;
  }
}

export function verifyDataRightsWorkItem(
  pool: pg.Pool, input: SessionInput, caseId: string, requestId: string, key: string, replayStore?:ReplayStore,
) {
  if (replayStore) return verifyWithIndependentReplay(pool,input,caseId,requestId,key,replayStore);
  return executeStaffDataRights(pool, input, caseId, 'DATA_REQUEST_STAFF_VERIFY_SCOPE', async (tx, session) => {
    const receipt = await verifyStaffDataRequestScope(tx, session, requestId,
      caseIdempotencyKeyBytes(key), hashPayload({ caseId, requestId }));
    if (receipt === null) fail('DATA_RIGHTS_CASE_UNAVAILABLE');
    return StaffDataRequestVerification.parse(receipt);
  });
}

export function recoverStaffVerificationReceipt(
  pool: pg.Pool, input: SessionInput, caseId: string, requestId: string, key: string,
  onRelease: (read: () => Promise<z.infer<typeof StaffDataRequestVerification>>) => void,
) {
  const bytes = caseIdempotencyKeyBytes(key);
  const hash = hashPayload({ caseId, requestId });
  return executeStaffDataRights(pool, input, caseId, 'DATA_REQUEST_STAFF_VERIFY_SCOPE', async (tx, session) => {
    const receipt = await readStaffScopeVerificationReceipt(tx, session, requestId, bytes, hash);
    if (receipt === null) fail('DATA_RIGHTS_CASE_UNAVAILABLE');
    return StaffDataRequestVerification.parse(receipt);
  }, onRelease);
}

type ReturnOperation = { body: z.infer<typeof CreateOwnReturnExport>; idempotencyKey: string; ttlMs: number | undefined }
  | { id: string; forHistoryDetail?: true };

export async function accessSelfReturnFile(pool: pg.Pool, input: SessionInput, operation: ReturnOperation) {
  const session = input.authorization?.startsWith('Bearer ') ?
    verifyToken(input.authorization.slice(7), input.sessionSecret, -1) : null;
  if (!session) fail('UNAUTHENTICATED');
  const action = 'id' in operation ? 'DATA_REQUEST_EXPORT_DOWNLOAD_SELF' : 'DATA_REQUEST_EXPORT_CREATE_SELF';
  const { actor, caseId } = await withSession(pool, input, async (tx, actor) => {
    await authorizeDataRequestSelf(tx, actor, 'DATA_RIGHTS_SELF_EXPORT', action);
    const caseId = 'id' in operation ? await locateOwnReturnExport(tx, operation.id) : operation.body.scope.caseId.toLowerCase();
    if (!caseId) fail('DATA_REQUEST_NOT_FOUND');
    return { actor, caseId };
  });
  const { accountId, personId } = actor;
  try {
    return await withCurrentConfirmedCaregiverReturn(pool, { actor: { accountId, personId }, session, caseId },
      async (tx, scope, source) => {
        await authorizeDataRequestSelf(tx, actor, 'DATA_RIGHTS_SELF_EXPORT', action);
        const { state, dueAt, timezone } = source;
        const confirmed = { state, dueAt, timezone };
        if ('id' in operation) {
          const file = await accessOwnReturnExport(tx, scope.caseId, source, operation);
          if (!file) fail('DATA_REQUEST_NOT_FOUND');
          if (file.status !== 200 || !Buffer.isBuffer(file.payload)) fail('INTERNAL_ERROR');
          const saved = OwnReturnAttachment.parse(JSON.parse(file.payload.toString('utf8')));
          if (canonicalJson(saved) !== canonicalJson(confirmed)) fail('INTERNAL_ERROR');
          return { status: 200, bytes: file.payload, release: { id: operation.id, expiry: file.original_expiry } };
        }
        const selection = operation.body.scope;
        if (source.caseVersion !== selection.expectedCaseVersion ||
            canonicalJson(confirmed) !== canonicalJson(selection.confirmedReturn)) fail('DATA_REQUEST_CASE_CONTEXT_CONFLICT');
        if (operation.ttlMs === undefined) fail('DEPENDENCY_UNAVAILABLE');
        const file = await accessOwnReturnExport(tx, scope.caseId, source, {
          key: caseIdempotencyKeyBytes(operation.idempotencyKey), hash: hashPayload(operation.body), ttlMs: operation.ttlMs,
        });
        if (!file) fail('DATA_REQUEST_NOT_FOUND');
        if (file.status !== 201 && file.status !== 200) fail('INTERNAL_ERROR');
        const body = OwnReturnReceipt.parse(file.receipt);
        if (body.expiresAt !== file.original_expiry) fail('INTERNAL_ERROR');
        return { status: file.status, body, release: { id: body.id, expiry: file.original_expiry } };
      });
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === 'P9690' || code === '23505') fail('IDEMPOTENCY_PAYLOAD_MISMATCH');
    if (code === 'CASE_NOT_FOUND' || code === 'P9604') fail('DATA_REQUEST_NOT_FOUND');
    if ('id' in operation && operation.forHistoryDetail && code === 'STALE_CASE_VERSION') fail('DEPENDENCY_UNAVAILABLE');
    if ('id' in operation && (code === 'CURRENT_FAMILY_NOT_FOUND' || code === 'CURRENT_FAMILY_AMBIGUOUS' ||
        code === 'STALE_CASE_VERSION')) fail('DATA_REQUEST_NOT_FOUND');
    if (code === 'STALE_CASE_VERSION') fail('DATA_REQUEST_CASE_CONTEXT_CONFLICT');
    throw error;
  }
}

export async function checkOwnReturnRelease(pool: pg.Pool, input: SessionInput, release: { id: string; expiry: string }) {
  const sessionExpiry = await withSession(pool, input, async (tx, actor) => {
    if (!await locateOwnReturnExport(tx, release.id)) fail('DATA_REQUEST_NOT_FOUND');
    return actor.expiresAt;
  });
  const clock = await ownReturnReleaseClock(pool, release.expiry, sessionExpiry);
  if (!clock.session_live) fail('UNAUTHENTICATED');
  if (!clock.file_live) fail('DATA_REQUEST_NOT_FOUND');
}

const returnHistoryCursorPrefix = 'return1.';
function returnReceipt(row: DataRequestCursor) {
  return OwnReturnHistoryItem.parse({ ...row, type: 'EXPORT', scopeKind: 'OWN_CONFIRMED_RETURN' });
}

export async function listOwnReturnHistory(pool: pg.Pool, input: SessionInput, encoded?: string) {
  let before: DataRequestCursor | null = null;
  if (encoded !== undefined) {
    if (!encoded.startsWith(returnHistoryCursorPrefix)) fail('VALIDATION_ERROR');
    before = decodeCursor(encoded.slice(returnHistoryCursorPrefix.length));
  }
  return withDataRequestRead(pool, input, async (tx, session) => {
    await setDataRequestReadContext(tx, session.accountId);
    const family = await resolveCurrentFamily(tx, session.personId);
    const rows = family.status === 'RESOLVED' ? await readOwnReturnReceipts(tx, family.family.id, null, before, pageSize + 1) : [];
    const items = rows.slice(0, pageSize).map(returnReceipt);
    const last = items.at(-1);
    return { dataRequestReceipts: { items, nextCursor: rows.length > pageSize && last
      ? returnHistoryCursorPrefix + encodeCursor(last) : null } };
  });
}

export async function getOwnReturnHistoryDetail(pool: pg.Pool, input: SessionInput, id: string) {
  const lookup = () => withDataRequestRead(pool, input, async (tx, session) => {
    await setDataRequestReadContext(tx, session.accountId);
    const family = await resolveCurrentFamily(tx, session.personId);
    if (family.status !== 'RESOLVED') fail('DATA_REQUEST_NOT_FOUND');
    const [row] = await readOwnReturnReceipts(tx, family.family.id, id, null, 1);
    if (!row) fail('DATA_REQUEST_NOT_FOUND');
    return returnReceipt(row);
  });
  const history = await lookup();
  try {
    // Same exact original attachment, authorized current 088 source and expiry
    // as download. This is a read: never refresh TTL or create a second file.
    const file = await accessSelfReturnFile(pool, input, { id, forHistoryDetail: true });
    await checkOwnReturnRelease(pool, input, file.release);
    return OwnReturnHistoryDetail.parse({ ...history, availability: 'READY', expiresAt: file.release.expiry });
  } catch (error) {
    // Only an actual hidden/missing file is a historical unavailable result.
    // Revalidate the original subject: a scope or session change mustn't leak a row.
    if ((error as { code?: string } | null)?.code !== 'DATA_REQUEST_NOT_FOUND') throw error;
    const stillOwned = await lookup();
    return OwnReturnHistoryDetail.parse({ ...stillOwned, availability: 'UNAVAILABLE' });
  }
}
