import { getComplianceProfileForCaseAuthorization, hasKnownAgeAuthority } from '@xiaoshuyin/compliance';
import type { CaseRow } from './cases.js';
import type { Tx } from './repository.js';

async function hasEffectiveAdultProfile(tx: Tx, personId: string): Promise<boolean> {
  const locked = await tx.query(
    'SELECT person_id FROM person_compliance_profiles WHERE person_id = $1 FOR SHARE NOWAIT',
    [personId],
  );
  if (locked.rowCount === 0) return false;
  const profile = await getComplianceProfileForCaseAuthorization(tx, personId);
  return profile?.age_band === 'ADULT' && profile.is_effective && !profile.minor_mode &&
    hasKnownAgeAuthority({ ageBand: profile.age_band, verifiedSource: profile.verified_source });
}

export async function readCaregiverWithdrawalHistory(
  tx: Tx,
  caseRow: CaseRow,
  actor: { accountId: string; personId: string },
) {
  if (caseRow.status !== 'CLOSED' || caseRow.phase !== 'CLOSED' || caseRow.is_primary) return null;
  if (!await hasEffectiveAdultProfile(tx, actor.personId)) return null;

  const { rows } = await tx.query<{ closed_at: string }>(
    `SELECT to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS closed_at
       FROM case_events
      WHERE case_id = $1 AND family_id = $2 AND actor_account_id = $3
        AND event_type = 'CASE_CLOSED'
        AND metadata = jsonb_build_object('reason', 'USER_WITHDREW', 'version', $4::integer)
      LIMIT 2`,
    [caseRow.id, caseRow.family_id, actor.accountId, caseRow.version],
  );
  if (rows.length > 1) throw new Error('Caregiver withdrawal history contains multiple matching events');
  const original = rows[0];
  return original ? { caseId: caseRow.id, closureReason: 'USER_WITHDREW' as const, closedAt: original.closed_at } : null;
}
