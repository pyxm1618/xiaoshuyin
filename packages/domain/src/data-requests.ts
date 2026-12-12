import type pg from 'pg';
import { getDialogueMessageReceipt } from './repository.js';

interface Requester {
  accountId: string;
  personId: string;
}

interface OwnDialogueScope extends Requester {
  familyId: string;
  caseId: string;
  messageId: string;
}

export interface DataRequestRow {
  id: string;
  type: string;
  scopeKind: string;
  submittedAt: string;
  status: string;
}

export type DataRequestCursor = Pick<DataRequestRow, 'id' | 'submittedAt'>;

const receiptColumns = `id, request_type AS type, scope_kind AS "scopeKind", status,
  to_char(submitted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "submittedAt"`;

export async function hasOwnDialogueSource(tx: pg.PoolClient, scope: OwnDialogueScope): Promise<boolean> {
  return (await getDialogueMessageReceipt(tx, { ...scope, id: scope.messageId })) !== null;
}

export async function setDataRequestSubmitContext(tx: pg.PoolClient, scope: OwnDialogueScope): Promise<void> {
  await tx.query('SELECT app.set_data_request_submit_context($1, $2, $3, $4)',
    [scope.familyId, scope.personId, scope.caseId, scope.messageId]);
}

export async function recordOrFindDataRequest(tx: pg.PoolClient, scope: OwnDialogueScope) {
  const parameters = [scope.accountId, scope.personId, scope.familyId, scope.caseId, scope.messageId];
  const created = await tx.query<DataRequestRow>(`
    INSERT INTO public.data_requests (requester_account_id, requester_person_id, family_id, case_id, message_id)
    VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (requester_account_id, requester_person_id, request_type, scope_kind, family_id, case_id, message_id)
      WHERE status = 'PENDING' DO NOTHING
    RETURNING ${receiptColumns}`, parameters);
  if (created.rows[0]) {
    const row = created.rows[0];
    await tx.query(`INSERT INTO public.business_audit_events
       (family_id, actor_account_id, event_type, resource_type, resource_id)
       VALUES ($1, $2, 'DATA_REQUEST_SUBMITTED', 'DATA_REQUEST', $3)`, [scope.familyId, scope.accountId, row.id]);
    return { row, created: true };
  }
  const existing = await tx.query<DataRequestRow>(`
    SELECT ${receiptColumns} FROM public.data_requests
    WHERE requester_account_id = $1 AND requester_person_id = $2 AND family_id = $3
      AND case_id = $4 AND message_id = $5 AND request_type = 'DELETE'
      AND scope_kind = 'OWN_DIALOGUE_MESSAGE' AND status = 'PENDING'`, parameters);
  if (!existing.rows[0]) throw new Error('DATA_REQUEST_CONFLICT_ROW_MISSING');
  return { row: existing.rows[0], created: false };
}

export async function getSelfDataRequest(tx: pg.PoolClient, actor: Requester, id: string) {
  const { rows } = await tx.query<DataRequestRow>(`
    SELECT ${receiptColumns} FROM public.data_requests
    WHERE requester_account_id = $1 AND requester_person_id = $2 AND id = $3`,
    [actor.accountId, actor.personId, id]);
  return rows[0] ?? null;
}

export async function listSelfDataRequests(
  tx: pg.PoolClient, actor: Requester, cursor: DataRequestCursor | null, limit: number,
) {
  const { rows } = await tx.query<DataRequestRow>(`
    SELECT ${receiptColumns} FROM public.data_requests
    WHERE requester_account_id = $1 AND requester_person_id = $2
      AND ($3::timestamptz IS NULL OR (submitted_at, id) < ($3::timestamptz, $4::uuid))
    ORDER BY submitted_at DESC, id DESC LIMIT $5`,
    [actor.accountId, actor.personId, cursor?.submittedAt ?? null, cursor?.id ?? null, limit]);
  return rows;
}

export async function setDataRequestReadContext(tx: pg.PoolClient, accountId: string): Promise<void> {
  await tx.query("SELECT app.set_identity_context($1, 'DATA_RIGHTS_SELF_READ')", [accountId]);
}

export interface StaffDataRightsSession {
  caseId: string;
  epoch: number;
  expiresAt: Date;
  assignmentId: string;
  parentGrantId: string;
}

export async function readStaffDataRightsScope(tx: pg.PoolClient, session: StaffDataRightsSession) {
  const { rows } = await tx.query<{ family_id: string; assignment_id: string; parent_grant_id: string }>(
    'SELECT * FROM app.staff_data_rights_scope($1,$2,$3)', [session.caseId, session.epoch, session.expiresAt]);
  return rows[0] ?? null;
}

export async function listStaffDataRightsRequests(
  tx: pg.PoolClient, session: StaffDataRightsSession, cursor: DataRequestCursor | null,
) {
  const { rows } = await tx.query<{
    requestId: string; submittedAt: string; type: string; scopeKind: string;
  }>('SELECT * FROM app.list_staff_data_rights_requests($1,$2,$3,$4,$5,$6,$7)',
    [session.caseId, session.epoch, session.expiresAt, session.assignmentId, session.parentGrantId,
      cursor?.submittedAt ?? null, cursor?.id ?? null]);
  return rows;
}

export async function claimStaffDataRightsRequest(
  tx: pg.PoolClient, session: StaffDataRightsSession, requestId: string, key: Buffer, requestHash: string,
) {
  const { rows } = await tx.query<{ receipt: unknown }>(
    'SELECT app.claim_staff_data_rights_request($1,$2,$3,$4,$5,$6,$7,$8) AS receipt',
    [session.caseId, requestId, session.epoch, session.expiresAt, session.assignmentId, session.parentGrantId,
      key, requestHash]);
  return rows[0]?.receipt;
}

export async function getSelfDataRequestClaimTime(tx: pg.PoolClient, actor: Requester, id: string) {
  const { rows } = await tx.query<{ claimedAt: string | null }>(`
    SELECT to_char(scope_review_claimed_at AT TIME ZONE 'UTC',
      'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "claimedAt"
    FROM public.data_requests WHERE requester_account_id = $1 AND requester_person_id = $2 AND id = $3`,
    [actor.accountId, actor.personId, id]);
  return rows[0]?.claimedAt ?? null;
}
