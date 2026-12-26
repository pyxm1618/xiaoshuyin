import { createHash, createHmac } from 'node:crypto';
import { getComplianceProfileForUpdate } from '@xiaoshuyin/compliance';
import {
  acquireIdempotencySlot, canonicalJson, caseIdempotencyKeyBytes, completeIdempotency, existsCurrentPrimary,
  getAccountById, getCaseForUpdate, getPersonByAccountId, hashPayload, insertCase, insertCaseAudit,
  insertCaseEvent, lockFamilyForPrimaryDecision, lockFamilyMemberForRead, lockPersonForRead,
  sampleDatabaseReleaseClock,
} from '@xiaoshuyin/domain';
import type pg from 'pg';
import { CreateCaseRecurrenceReceipt } from '../../../../../packages/contracts/src/case-recurrence-schemas.js';
import { hasAuthenticatedSessionAuthority } from '../auth/account-authority.js';
import { verifyToken } from '../auth/session-token.js';
import { isKnownAuthorizationDenial, requireFamilyAction } from '../authz.js';
import { assertIdentityContextMatches, setFamilyContext, withIdentityTransaction } from '../db/tx.js';
import { resolveCurrentFamily } from '../family-context.js';
import { toHttpError } from '../plugins/error-handler.js';

const protocol = 'xiaoshuyin.phase5.case-recurrence.v1';
const commandType = 'CASE_CREATE_RECURRENCE';
const caseIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface CreateCaseRecurrenceCommand {
  actor: { accountId: string | null | undefined; personId: string | null | undefined } | null | undefined;
  authorization: string | undefined;
  sessionSecret: string;
  sourceCaseId: string;
  expectedCaseVersion: number;
  idempotencyKey: string;
}

function fail(code: string): never {
  const error = toHttpError(code);
  throw Object.assign(new Error(error.message), error);
}

function signedArguments(protocol: string, envelope: object): [string,string,Buffer] {
  const keyId = process.env['CAREGIVER_DRAFT_COMMIT_KEY_ID'];
  const key = process.env['CAREGIVER_DRAFT_COMMIT_KEY'];
  if (!keyId || !/^[a-zA-Z0-9_-]{1,64}$/.test(keyId) || !key || !/^[a-f0-9]{64}$/.test(key)) {
    fail('DEPENDENCY_UNAVAILABLE');
  }
  const payload = canonicalJson(envelope);
  const signingKey = createHmac('sha256', Buffer.from(key, 'hex')).update(`${protocol}:signing-key`).digest();
  const mac = createHmac('sha256', signingKey).update(`${protocol}:${keyId}:${payload}`).digest();
  return [keyId, payload, mac];
}

async function verifyProtectedRecurrence(tx: pg.PoolClient, envelope: object): Promise<boolean> {
  const { rows: [row] } = await tx.query<{ accepted: boolean }>(
    'SELECT app.authorize_case_recurrence($1, $2, $3) AS accepted', signedArguments(protocol, envelope),
  );
  if (typeof row?.accepted !== 'boolean') fail('INTERNAL_ERROR');
  return row.accepted;
}

export async function createCaseRecurrence(pool: pg.Pool, input: CreateCaseRecurrenceCommand) {
  const { sourceCaseId, expectedCaseVersion } = input;
  const accountId = input.actor?.accountId;
  const personId = input.actor?.personId;
  const token = input.authorization?.startsWith('Bearer ')
    ? verifyToken(input.authorization.slice(7), input.sessionSecret, -1)
    : null;
  if (!accountId || !personId || token?.accountId !== accountId) fail('UNAUTHENTICATED');
  if (!caseIdPattern.test(sourceCaseId)) fail('CASE_NOT_FOUND');

  const sessionExpiresAt = new Date(token.exp * 1000);
  const keyBytes = caseIdempotencyKeyBytes(input.idempotencyKey);
  const idempotencyKeyHash = createHash('sha256').update(keyBytes).digest('hex');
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
        if (current.status === 'AMBIGUOUS') fail('CURRENT_FAMILY_AMBIGUOUS');
        if (current.status !== 'RESOLVED') fail('CASE_NOT_FOUND');
        const familyId = current.family.id;
        await setFamilyContext(tx, familyId, personId, 'FAMILY_MANAGEMENT');
        await assertIdentityContextMatches(tx, { accountId, personId, purpose: 'FAMILY_MANAGEMENT' });
        async function authorize(action: typeof commandType | 'CASE_READ', caseId: string) {
          try {
            await requireFamilyAction(tx, {
              accountId: accountId!, personId: personId!, familyId, action, purpose: 'FAMILY_MANAGEMENT',
              resource: { type: 'CASE', familyId, caseId }, caseId,
            });
          } catch (error) {
            if (!isKnownAuthorizationDenial(error)) throw error;
            fail('CASE_NOT_FOUND');
          }
        }
        await authorize(commandType, sourceCaseId);

        const request = { familyId, caseId: sourceCaseId, expectedCaseVersion, intent: 'CREATE_RECURRENCE' };
        const requestHash = hashPayload(request);
        const slotInput = { actorAccountId: accountId, commandType, keyBytes };
        const slot = await acquireIdempotencySlot(tx, { ...slotInput, requestHash });
        const family = await lockFamilyForPrimaryDecision(tx, familyId);
        const membership = await lockFamilyMemberForRead(tx, familyId, personId);
        const profile = await getComplianceProfileForUpdate(tx, personId);
        const confirmed = await resolveCurrentFamily(tx, personId);
        if (confirmed.status === 'AMBIGUOUS') fail('CURRENT_FAMILY_AMBIGUOUS');
        if (!family || !membership || !profile || confirmed.status !== 'RESOLVED' ||
          confirmed.family.id !== familyId) fail('CASE_NOT_FOUND');
        await authorize(commandType, sourceCaseId);
        await authorize('CASE_READ', sourceCaseId);

        const stored = slot.kind === 'REPLAY' ? CreateCaseRecurrenceReceipt.safeParse(slot.body) : null;
        const resultCaseId = stored?.success ? stored.data.caseId : null;
        const lockedCases = new Map<string, Awaited<ReturnType<typeof getCaseForUpdate>>>();
        for (const caseId of [...new Set([sourceCaseId, ...(resultCaseId ? [resultCaseId] : [])])].sort()) {
          lockedCases.set(caseId, await getCaseForUpdate(tx, caseId, { nowait: true }));
        }
        const source = lockedCases.get(sourceCaseId);
        if (!source || source.family_id !== familyId) fail('CASE_NOT_FOUND');
        if ((await sampleDatabaseReleaseClock(tx)).releaseAt >= sessionExpiresAt) fail('UNAUTHENTICATED');
        if (slot.kind === 'MISMATCH') fail('IDEMPOTENCY_PAYLOAD_MISMATCH');
        if (slot.kind !== 'OWNED' && slot.kind !== 'REPLAY') fail('INTERNAL_ERROR');
        if (source.version !== expectedCaseVersion) fail('STALE_CASE_VERSION');
        if (source.status !== 'CLOSED' || source.phase !== 'CLOSED' || source.is_primary) fail('CASE_PHASE_CONFLICT');

        async function verify(operation: 'PROVE' | 'BIND' | 'REPLAY', resultId: string | null) {
          const { transactionId, releaseAt } = await sampleDatabaseReleaseClock(tx);
          if (releaseAt >= sessionExpiresAt) fail('UNAUTHENTICATED');
          return verifyProtectedRecurrence(tx, {
            protocol, operation, transactionId, resultCaseId: resultId, accountId, personId, familyId,
            caseId: sourceCaseId, sessionEpoch: token!.epoch, sessionExpiresAt: sessionExpiresAt.toISOString(),
            expectedCaseVersion, issuedAt: releaseAt.toISOString(),
            expiresAt: new Date(Math.min(releaseAt.getTime() + 30_000, sessionExpiresAt.getTime())).toISOString(),
            requestCanonical: canonicalJson(request), requestHash, idempotencyKeyHash,
          });
        }
        if (slot.kind === 'REPLAY') {
          if (!stored?.success || slot.status !== 201 || stored.data.sourceCaseId !== sourceCaseId) fail('INTERNAL_ERROR');
          if (lockedCases.get(stored.data.caseId)?.family_id !== familyId) fail('CASE_NOT_FOUND');
          await authorize('CASE_READ', stored.data.caseId);
          if (!(await verify('REPLAY', stored.data.caseId))) fail('CASE_NOT_FOUND');
          return stored.data;
        }

        if (!(await verify('PROVE', null))) fail('CASE_PHASE_CONFLICT');
        const isPrimary = !(await existsCurrentPrimary(tx, familyId));
        const created = await insertCase(tx, { familyId, createdByPersonId: personId, isPrimary, creationMode: null });
        if (!(await verify('BIND', created.id))) fail('INTERNAL_ERROR');
        const creation = { familyId, caseId: created.id, actorAccountId: accountId, primary: created.is_primary, version: created.version };
        await insertCaseEvent(tx, creation);
        await insertCaseAudit(tx, creation);
        const newReceipt = CreateCaseRecurrenceReceipt.parse({
          sourceCaseId, caseId: created.id, caseVersionAtCreation: created.version, primaryAtCreation: created.is_primary,
        });
        await completeIdempotency(tx, { ...slotInput, status: 201, body: newReceipt });
        if (!(await verify('REPLAY', created.id))) fail('INTERNAL_ERROR');
        return newReceipt;
      });
      if (Date.now() >= sessionExpiresAt.getTime()) fail('UNAUTHENTICATED');
      return { receipt, expiresAt: sessionExpiresAt.getTime() };
    } catch (error) {
      const sqlstate = (error as { code?: string }).code;
      if (sqlstate === '55P03' && attempt === 0) continue;
      if (sqlstate === 'C3701') fail('UNAUTHENTICATED');
      if (sqlstate === 'C3702') fail('CASE_NOT_FOUND');
      throw error;
    }
  }
}

const readProtocol = 'xiaoshuyin.phase5.case-recurrence-source-read.v1';

export async function getOwnCaseRecurrenceSource(pool: pg.Pool, input:
  Pick<CreateCaseRecurrenceCommand, 'actor'|'authorization'|'sessionSecret'> & {resultCaseId: string}) {
  const accountId = input.actor?.accountId;
  const personId = input.actor?.personId;
  const token = input.authorization?.startsWith('Bearer ')
    ? verifyToken(input.authorization.slice(7), input.sessionSecret, -1) : null;
  if (!accountId || !personId || !token || token.accountId !== accountId) fail('UNAUTHENTICATED');
  const resultCaseId = input.resultCaseId;
  if (!caseIdPattern.test(resultCaseId)) fail('CASE_NOT_FOUND');
  const deadline = token.exp * 1000;
  try {
    const sourceCaseId = await withIdentityTransaction(pool, {accountId, purpose:'SELF_IDENTITY'}, async (tx) => {
      const account = await getAccountById(tx, accountId, 'FOR SHARE');
      if (!account || !hasAuthenticatedSessionAuthority({ status:account.status, sessionEpoch:account.session_epoch }, token.epoch)) {
        fail('UNAUTHENTICATED');
      }
      const person = await getPersonByAccountId(tx, accountId);
      if (person?.id !== personId || (await lockPersonForRead(tx, personId))?.account_id !== accountId) fail('UNAUTHENTICATED');
      await assertIdentityContextMatches(tx, {accountId,personId,purpose:'SELF_IDENTITY'});
      const current = await resolveCurrentFamily(tx, personId);
      if (current.status === 'AMBIGUOUS') fail('CURRENT_FAMILY_AMBIGUOUS');
      if (current.status !== 'RESOLVED') fail('CASE_NOT_FOUND');
      const familyId = current.family.id;
      await setFamilyContext(tx, familyId, personId, 'FAMILY_MANAGEMENT');
      await assertIdentityContextMatches(tx, {accountId,personId,purpose:'FAMILY_MANAGEMENT'});
      const allow = async (caseId: string) => {
        try {
          await requireFamilyAction(tx, {accountId,personId,familyId,caseId,purpose:'FAMILY_MANAGEMENT',
            action:'CASE_READ',resource:{type:'CASE',familyId,caseId}});
        } catch (e) {
          if (!isKnownAuthorizationDenial(e)) throw e;
          fail('CASE_NOT_FOUND');
        }
      };
      await allow(resultCaseId);
      const {transactionId,releaseAt} = await sampleDatabaseReleaseClock(tx);
      if (releaseAt.getTime() >= deadline) fail('UNAUTHENTICATED');
      const payload = {protocol:readProtocol, operation:'SOURCE', purpose:'FAMILY_MANAGEMENT', resultCaseId,
        accountId,personId,familyId,transactionId,sessionEpoch:token.epoch,
        sessionExpiresAt:new Date(deadline).toISOString(),issuedAt:releaseAt.toISOString(),
        expiresAt:new Date(Math.min(deadline,releaseAt.getTime()+30_000)).toISOString()};
      const {rows:[row]} = await tx.query<{source: string|null}>(
        'SELECT app.read_own_case_recurrence_source($1,$2,$3) AS source', signedArguments(readProtocol,payload));
      if (!row) fail('INTERNAL_ERROR');
      if (row.source === null) fail('CASE_NOT_FOUND');
      // The definer is deliberately narrower than CASE_READ. Both Case rows,
      // current subject, family membership and profile remain locked to commit.
      const again = await resolveCurrentFamily(tx, personId);
      if (again.status === 'AMBIGUOUS') fail('CURRENT_FAMILY_AMBIGUOUS');
      if (again.status !== 'RESOLVED' || again.family.id !== familyId) fail('CASE_NOT_FOUND');
      await allow(resultCaseId);
      await allow(row.source);
      if ((await sampleDatabaseReleaseClock(tx)).releaseAt.getTime() >= deadline) fail('UNAUTHENTICATED');
      return row.source;
    });
    return { receipt:{view:'SOURCE' as const,sourceCaseId}, expiresAt:deadline };
  } catch (error) {
    const sqlstate = (error as {code?:string}).code;
    if (sqlstate === 'C3701') fail('UNAUTHENTICATED');
    if (sqlstate === 'C3702') fail('CASE_NOT_FOUND');
    if (sqlstate === '55P03' || sqlstate === '42501') fail('DEPENDENCY_UNAVAILABLE');
    throw error;
  }
}
