/**
 * SH01 — narrow administrative read of the current, physically committed Hold
 * registration. Caller owns the ordinary transaction and the original
 * SAFETY_RESOLUTION Account / grant / assignment / Case locks.
 * This repository helper does not establish authority or write anything.
 */
import type { PoolClient } from 'pg';
import type { SafetyResolutionAuthorityResult } from './resolver-authority.js';

type Authority = Extract<SafetyResolutionAuthorityResult, { status: 'VERIFIED' }>;

export async function readCurrentHoldRegistration(
  tx: PoolClient,
  authority: Authority
): Promise<{ status: string; pending: Array<string | null> } | null> {
  const { rows } = await tx.query<{ status: string; pending: Array<string | null> }>(
    `SELECT c.status, ARRAY(
       SELECT CASE WHEN isfinite(entry.created_at)
         AND entry.created_at >= TIMESTAMPTZ '0001-01-01 00:00:00+00'
         AND entry.created_at < TIMESTAMPTZ '10000-01-01 00:00:00+00'
         THEN to_char(entry.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
         ELSE NULL END
       FROM risk_events entry
       WHERE entry.family_id=c.family_id AND entry.case_id=c.id
         AND entry.event_kind='HOLD_ENTERED'
         AND NOT EXISTS (
           SELECT 1 FROM risk_events resolved
           WHERE resolved.family_id=entry.family_id AND resolved.case_id=entry.case_id
             AND resolved.event_kind='RISK_RESOLVED'
             AND resolved.resolution_of_risk_event_id=entry.id
         )
       LIMIT 2
     ) AS pending
     FROM cases c WHERE c.id=$1 AND c.family_id=$2`,
    [authority.caseId, authority.familyId]
  );
  if (rows.length > 1) throw new Error('Unexpected current hold row count');
  return rows[0] ?? null;
}

/** Re-read only the locked exact authority window at a single DB wall-clock.
 * The original resolver must already have revalidated its unique selection.
 * Return only validity and the conservative lower millisecond expiry bound;
 * this is not a Staff directory or authority to invoke a command.
 */
export async function readCurrentHoldReleaseAuthority(
  tx: PoolClient,
  authority: Authority,
  session: { epoch: number; exp: number }
): Promise<{ session_ok: boolean; authority_count: number; expiry_ms: string | null; decision_ms: string }> {
  const { rows } = await tx.query<{
    session_ok: boolean; authority_count: number; expiry_ms: string | null; decision_ms: string;
  }>(
    `WITH decision AS MATERIALIZED (SELECT clock_timestamp() AS t),
       valid_pair AS MATERIALIZED (
         SELECT LEAST(assignment.valid_until, parent.valid_until) AS expiry
         FROM staff_assignments assignment
         JOIN staff_assignments parent ON parent.id=assignment.capability_grant_id
         JOIN accounts actor ON actor.id=assignment.account_id
         CROSS JOIN decision d
         WHERE assignment.id=$1 AND parent.id=$2
           AND assignment.account_id=$3 AND assignment.person_id=$4
           AND assignment.case_id=$5 AND assignment.family_id=$6
           AND assignment.scope_type='CASE' AND assignment.capability='SAFETY_RESOLVE'
           AND assignment.revoked_at IS NULL AND assignment.valid_from<=d.t
           AND (assignment.valid_until IS NULL OR d.t<assignment.valid_until)
           AND parent.account_id=assignment.account_id AND parent.person_id=assignment.person_id
           AND parent.scope_type='GLOBAL' AND parent.capability='SAFETY_RESOLVE'
           AND parent.family_id IS NULL AND parent.case_id IS NULL AND parent.capability_grant_id IS NULL
           AND parent.revoked_at IS NULL AND parent.valid_from<=d.t
           AND (parent.valid_until IS NULL OR d.t<parent.valid_until)
           AND actor.status='ACTIVE' AND actor.session_epoch=$7
       )
       SELECT d.t<to_timestamp($8) AND EXISTS (
         SELECT 1 FROM accounts a
         WHERE a.id=$3 AND a.status='ACTIVE' AND a.session_epoch=$7
       ) AS session_ok,
       (SELECT count(*)::int FROM valid_pair) AS authority_count,
       (SELECT floor(EXTRACT(EPOCH FROM min(expiry))*1000)::text FROM valid_pair) AS expiry_ms,
       ceil(EXTRACT(EPOCH FROM d.t)*1000)::text AS decision_ms
       FROM decision d`,
    [authority.assignmentId,authority.capabilityGrantId,authority.accountId,
      authority.personId,authority.caseId,authority.familyId,session.epoch,session.exp]
  );
  if (rows.length !== 1 || !rows[0]) throw new Error('Missing current hold release decision');
  return rows[0];
}
