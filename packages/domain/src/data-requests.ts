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

export async function listOwnA2001SourceChoices(
  tx: pg.PoolClient, scope: Requester & { familyId: string; caseId: string }, cursor: string | null,
) {
  const { rows: [result] } = await tx.query<{ items: {
    state: 'SELECTABLE' | 'UNIDENTIFIABLE'; kind: 'A2001_FIRST_ANSWER'; recordedAt: string; messageId?: string;
  }[]; hasUnavailableSource: boolean }>(`
    WITH owned AS MATERIALIZED (
      SELECT m.id AS message_id,
        CASE WHEN isfinite(m.recorded_at) AND m.recorded_at >= '0001-01-01 00:00:00 UTC'::timestamptz
          AND m.recorded_at < '10000-01-01 00:00:00 UTC'::timestamptz
          THEN date_trunc('second', m.recorded_at, 'UTC') END AS recorded_second,
        coalesce(n.node_code = 'A2001' AND n.scene_package_version = 'v1'
          AND l.question_version = 'digital-use-family-triage-content-v1', false) AS proven_type
      FROM public.a2001_first_answer_links l
      JOIN public.dialogue_messages m ON m.id = l.message_id AND m.case_id = l.case_id AND m.family_id = l.family_id
      LEFT JOIN public.scene_node_states n ON n.id = l.node_id AND n.case_id = l.case_id AND n.family_id = l.family_id
      WHERE l.family_id = $1 AND l.case_id = $2 AND l.caregiver_person_id = $3
        AND m.actor_account_id = $4 AND m.source_person_id = $3
    ), page AS (
      SELECT recorded_second,
        CASE WHEN count(*) = 1 AND bool_and(proven_type)
          AND NOT EXISTS (SELECT 1 FROM app.stopped_answer_seconds stopped
            WHERE stopped.case_id = $2 AND stopped.recorded_second = owned.recorded_second)
          THEN min(message_id::text) END AS selectable_id
      FROM owned WHERE recorded_second IS NOT NULL
      GROUP BY recorded_second HAVING bool_or(proven_type)
        AND ($5::timestamptz IS NULL OR recorded_second < $5::timestamptz)
      ORDER BY recorded_second DESC LIMIT 51
    )
    SELECT coalesce((SELECT jsonb_agg(
      jsonb_build_object('state', CASE WHEN selectable_id IS NULL THEN 'UNIDENTIFIABLE' ELSE 'SELECTABLE' END,
        'kind','A2001_FIRST_ANSWER', 'recordedAt', to_char(recorded_second AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'))
      || CASE WHEN selectable_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('messageId',selectable_id) END
      ORDER BY recorded_second DESC) FROM page),'[]'::jsonb) AS items,
      EXISTS (SELECT 1 FROM owned WHERE recorded_second IS NULL OR NOT proven_type) AS "hasUnavailableSource"
  `, [scope.familyId, scope.caseId, scope.personId, scope.accountId, cursor]);
  if (!result) throw new Error('DATA_REQUEST_SOURCE_CHOICES_PROJECTION_MISSING');
  return result;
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
  view?: 'MY_CLAIMED_PENDING_SCOPE',
) {
  const query = view === 'MY_CLAIMED_PENDING_SCOPE'
    ? 'SELECT * FROM app.list_staff_own_pending_scope($1,$2,$3,$4,$5,$6,$7)'
    : 'SELECT * FROM app.list_staff_data_rights_requests($1,$2,$3,$4,$5,$6,$7)';
  const { rows } = await tx.query<{
    requestId: string; submittedAt: string; type: string; scopeKind: string;
  }>(query,
    [session.caseId, session.epoch, session.expiresAt, session.assignmentId, session.parentGrantId,
      cursor?.submittedAt ?? null, cursor?.id ?? null]);
  return rows;
}

export async function listStaffVerifiedProcessing(
  tx: pg.PoolClient, session: StaffDataRightsSession, cursor: DataRequestCursor | null,
) {
  const { rows } = await tx.query<{ requestId: string; status: string; verifiedAt: string; onlineDueAt: string; pendingCategories: string[] }>(
    'SELECT * FROM app.list_staff_own_verified_processing($1,$2,$3,$4,$5,$6,$7)',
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

export async function verifyStaffDataRequestScope(
  tx: pg.PoolClient, session: StaffDataRightsSession, requestId: string, key: Buffer, requestHash: string,
) {
  const { rows: [grant] } = await tx.query<{ allowed: boolean }>(`
    SELECT has_function_privilege(current_user,
      'app.verify_staff_own_message_scope(uuid,uuid,integer,timestamptz,uuid,uuid,bytea,text)','EXECUTE') AS allowed`);
  if (!grant?.allowed) return null;
  const { rows } = await tx.query<{ receipt: unknown }>(
    'SELECT app.verify_staff_own_message_scope($1,$2,$3,$4,$5,$6,$7,$8) AS receipt',
    [session.caseId, requestId, session.epoch, session.expiresAt, session.assignmentId, session.parentGrantId,
      key, requestHash]);
  return rows[0]?.receipt;
}

/** Exact internal 038 bridge. Neither the ACL nor the original verifier
 * is activated by installing these functions. No raw scope is public. */
function replayScopeParameters(session: StaffDataRightsSession, requestId: string, key: Buffer, hash: string) {
  return [session.caseId, requestId, session.epoch, session.expiresAt, session.assignmentId,
    session.parentGrantId, key, hash];
}

export async function prepareOwnVerificationReplay(tx: pg.PoolClient, session: StaffDataRightsSession,
  requestId: string, key: Buffer, hash: string) {
  const { rows } = await tx.query<{ result: unknown }>(
    'SELECT app.prepare_staff_own_replay_scope($1,$2,$3,$4,$5,$6,$7,$8) AS result',
    replayScopeParameters(session,requestId,key,hash));
  return rows[0]?.result;
}

export async function bindOwnVerificationReplay(tx: pg.PoolClient, session: StaffDataRightsSession,
  requestId: string, key: Buffer, hash: string, scope: object, ledgerId: string, keyId: string, receiptId: string) {
  await tx.query('SELECT app.bind_staff_own_replay_scope($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
    [...replayScopeParameters(session,requestId,key,hash),JSON.stringify(scope),ledgerId,keyId,receiptId]);
}

export async function readOwnVerificationReplay(tx: pg.PoolClient, session: StaffDataRightsSession,
  requestId: string, key: Buffer, hash: string) {
  const { rows } = await tx.query<{ result: unknown }>(
    'SELECT app.read_staff_own_replay_binding($1,$2,$3,$4,$5,$6,$7,$8) AS result',
    replayScopeParameters(session,requestId,key,hash));
  return rows[0]?.result;
}

export async function getVerifiedSubmission(tx: pg.PoolClient, scope: OwnDialogueScope, key: Buffer, hash: string) {
  const { rows } = await tx.query<{ code: number; receipt: unknown }>(
    'SELECT * FROM app.own_verified_submission($1,$2,$3,$4,$5)',
    [scope.familyId, scope.caseId, scope.messageId, key, hash]);
  return rows[0];
}

export async function getSelfVerificationClock(tx: pg.PoolClient, actor: Requester, id: string) {
  const { rows } = await tx.query(`
    SELECT to_char(verified_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "verifiedAt",
      to_char(online_due_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "onlineDueAt",
      app.own_scope_progress(id) AS "pendingCategories"
    FROM public.data_requests WHERE id=$1 AND requester_account_id=$2 AND requester_person_id=$3
      AND verified_at IS NOT NULL`, [id, actor.accountId, actor.personId]);
  return rows[0];
}

export async function getSelfDataRequestClaimTime(tx: pg.PoolClient, actor: Requester, id: string) {
  const { rows } = await tx.query<{ claimedAt: string | null }>(`
    SELECT to_char(scope_review_claimed_at AT TIME ZONE 'UTC',
      'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "claimedAt"
    FROM public.data_requests WHERE requester_account_id = $1 AND requester_person_id = $2 AND id = $3`,
    [actor.accountId, actor.personId, id]);
  return rows[0]?.claimedAt ?? null;
}

export async function locateOwnReturnExport(tx: pg.PoolClient, id: string) {
  const { rows: [row] } = await tx.query<{ case_id: string | null }>(
    'SELECT app.locate_own_return_export($1) AS case_id', [id]);
  return row?.case_id ?? null;
}

export async function accessOwnReturnExport(tx: pg.PoolClient, caseId: string,
  source: { caseVersion: number; planVersionId: string; reviewId: string; state: string; timezone: string; dueAt: string },
  operation: { id: string } | { key: Buffer; hash: string; ttlMs: number },
) {
  const { caseVersion, ...candidate } = source;
  const params = 'id' in operation ? [operation.id, null, null, null] : [null, operation.key, operation.hash, operation.ttlMs];
  const { rows } = await tx.query<{ status: number; receipt: unknown; payload: Buffer | null; original_expiry: string }>(
    'SELECT * FROM app.own_return_export_file($1,$2,$3,$4,$5,$6,$7)', [caseId, caseVersion, candidate, ...params]);
  return rows[0] ?? null;
}

export async function sweepOwnReturnExports(pool: pg.Pool) {
  const { rows: [result] } = await pool.query<{ swept: number }>('SELECT app.sweep_own_return_exports() AS swept');
  if (!result || !Number.isInteger(result.swept) || result.swept < 0 || result.swept > 100) {
    throw new Error('INVALID_EXPORT_SWEEP_COUNT');
  }
  return result.swept;
}

// Sample after the protected transaction and the final identity check have settled.
// Keep the file's exact microsecond timestamp instead of rounding through Date.
export async function ownReturnReleaseClock(pool: pg.Pool, fileExpiry: string, sessionExpiry: number) {
  const { rows: [clock] } = await pool.query<{ session_live: boolean; file_live: boolean }>(
    `WITH instant AS MATERIALIZED (SELECT clock_timestamp() AS at_release)
     SELECT at_release < $1::timestamptz AS session_live, at_release < $2::timestamptz AS file_live FROM instant`,
    [new Date(sessionExpiry), fileExpiry]);
  if (!clock) throw new Error('MISSING_EXPORT_RELEASE_CLOCK');
  return clock;
}

/** Original event timestamp stays at PostgreSQL microsecond precision throughout pagination. */
export async function readOwnReturnReceipts(tx: pg.PoolClient, familyId: string, id: string | null,
  before: DataRequestCursor | null, limit: number) {
  const { rows } = await tx.query<DataRequestCursor>(`
    SELECT id,submitted_at AS "submittedAt" FROM app.read_own_return_receipts($1,$2,$3,$4,$5)`,
    [familyId, id, before?.submittedAt ?? null, before?.id ?? null, limit]);
  return rows;
}

// No EXECUTE on the verification command is granted here. The protected
// read enforces that original privilege under the database login identity.
export async function readStaffScopeVerificationReceipt(
  tx: pg.PoolClient, session: StaffDataRightsSession, requestId: string, key: Buffer, requestHash: string,
) {
  const { rows: [row] } = await tx.query<{ receipt: unknown }>(
    'SELECT app.read_staff_own_scope_verification($1,$2,$3,$4,$5,$6,$7,$8) AS receipt',
    [session.caseId, requestId, session.epoch, session.expiresAt, session.assignmentId, session.parentGrantId,
      key, requestHash]);
  if (!row) throw new Error('MISSING_VERIFICATION_RECEIPT_QUERY_RESULT');
  return row.receipt;
}
