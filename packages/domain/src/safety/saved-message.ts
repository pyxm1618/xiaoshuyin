import type { PoolClient } from 'pg';
import { hashPayload } from '../idempotency.js';
import { SafetyError } from './errors.js';
import { assertMinorProcessingAllowed, CURRENT_GUARDIAN_CONSENT_POLICY_VERSION, getConsentRecordForGate,
  getCurrentNoticeHash, getCurrentNoticeVersion, lockGuardianConsentChainHead } from '@xiaoshuyin/compliance';

function invalidProfile(): never {
  throw new SafetyError('SAFETY_PRECHECK_INVALID');
}

/** Internal only. Pin the actor and effective profile on the caller's RLS
 * connection. The result ties two checks together and confers no purpose grant. */
export async function lockSavedMessageProfile(
  tx: PoolClient,
  { accountId, personId, familyId }: { accountId: string; personId: string; familyId: string }
): Promise<string> {
  const binding = await tx.query(`SELECT p.id,m.id AS membership FROM persons p JOIN family_members m ON m.person_id=p.id
    WHERE p.id=$1 AND p.account_id=$2 AND m.family_id=$3 FOR SHARE OF p,m NOWAIT`,
    [personId, accountId, familyId]);
  if (binding.rowCount !== 1) invalidProfile();
  const { rows: [profile] } = await tx.query(`SELECT age_band, minor_mode, verified_source, guardian_person_id,
    guardian_consent_record_id, guardian_consent_version, updated_at::text, effective_at::text
    FROM person_compliance_profiles WHERE person_id=$1 AND effective_at <= clock_timestamp()
    FOR SHARE NOWAIT`, [personId]);
  if (!profile) invalidProfile();
  const consentId = profile.guardian_consent_record_id;
  if (consentId) {
    const chain = await lockGuardianConsentChainHead(tx, consentId);
    if (!chain || chain.head.id !== consentId || chain.head.family_id !== familyId ||
        chain.head.guardian_person_id !== profile.guardian_person_id) invalidProfile();
  }
  const consent = consentId ? await getConsentRecordForGate(tx, consentId) : null;
  const gate = assertMinorProcessingAllowed(personId, 'CASE', {
    getProfile: () => ({
      ageBand: profile.age_band, minorMode: profile.minor_mode, verifiedSource: profile.verified_source,
      guardianPersonId: profile.guardian_person_id, guardianConsentRecordId: consentId,
      guardianConsentVersion: profile.guardian_consent_version,
    }),
    getConsentRecord: () => consent ? {
      id: consent.id, version: consent.version, decision: consent.decision, boundPersonId: consent.bound_person_id,
      noticeHash: consent.notice_hash, noticeVersion: consent.notice_version, policyVersion: consent.policy_version,
      guardianPersonId: consent.guardian_person_id, purpose: consent.purpose,
      isChainHead: consent.is_chain_head === true, evidenceValid: consent.evidence_valid === true,
    } : null,
    getCurrentNoticeHash, getCurrentNoticeVersion,
    getCurrentPolicyVersion: () => CURRENT_GUARDIAN_CONSENT_POLICY_VERSION,
  });
  if (gate.decision !== 'ALLOW' || gate.minorMode !== profile.minor_mode) invalidProfile();
  return hashPayload({ profile, membership: binding.rows[0].membership });
}
