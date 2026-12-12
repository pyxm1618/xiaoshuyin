import { describe, expect, it } from 'vitest';
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import { registerCaregiverReviewCompleteFixture } from '../support/caregiver-review-complete-fixture.js';

describe('T007 Review wait PostgreSQL boundaries', () => {
  const fixture = registerCaregiverReviewCompleteFixture();

  it('W4 reserves signed operations and denies an unproved REVIEW status edge', async () => {
    const f = await fixture.activeFixture();
    const { review } = await fixture.open(f);
    const before = await fixture.effects(f);
    const { rows } = await fixture.admin.query(`SELECT p.proname,pg_get_userbyid(p.proowner) AS owner,
      p.prosecdef,p.proconfig,
      has_function_privilege('xiaoshuyin_app',p.oid,'EXECUTE') AS app_execute,
      EXISTS(SELECT FROM aclexplode(p.proacl) WHERE grantee=0 AND privilege_type='EXECUTE') AS public_execute
      FROM pg_proc p WHERE p.pronamespace='app'::regnamespace AND p.proname=ANY($1::text[]) ORDER BY p.proname`,
    [['assert_caregiver_review_wait_settled', 'commit_caregiver_review_wait', 'finish_caregiver_review_wait_resume',
      'guard_caregiver_review_wait_case_edge', 'read_caregiver_review_wait', 'verify_caregiver_review_wait_intent']]);
    expect(rows).toEqual([
      ['assert_caregiver_review_wait_settled', false], ['commit_caregiver_review_wait', true],
      ['finish_caregiver_review_wait_resume', true], ['guard_caregiver_review_wait_case_edge', false],
      ['read_caregiver_review_wait', true], ['verify_caregiver_review_wait_intent', false],
    ].map(([proname, app_execute]) => ({ proname, app_execute, owner: 'xiaoshuyin_migrator',
      prosecdef: true, proconfig: ['search_path=pg_catalog, pg_temp'], public_execute: false })));
    const rls = { ...f.manager, familyId: f.familyId, purpose: 'FAMILY_MANAGEMENT' };
    for (const [functionName, args] of [
      ['read_caregiver_review_wait', '$1,$2,$3'],
      ['commit_caregiver_review_wait', '$1,$2,$3,$2,$3'],
      ['finish_caregiver_review_wait_resume', '$1,$2,$3,$2,$3'],
    ]) {
      await expect(withRlsTransaction(fixture.pool, rls, tx =>
        tx.query(`SELECT app.${functionName}(${args})`, ['TEST_ONLY_INVALID', '{}', Buffer.alloc(32)])))
        .rejects.toMatchObject({ code: '42501' });
    }
    await expect(withRlsTransaction(fixture.pool, rls, tx =>
      tx.query('SELECT * FROM app.caregiver_case_review_proofs WHERE case_id=$1', [f.caseId])))
      .rejects.toMatchObject({ code: '42501' });
    // The existing runtime Case UPDATE capability still cannot invent a wait.
    await expect(withRlsTransaction(fixture.pool, rls, tx => tx.query(
      "UPDATE cases SET status='WAITING',version=version+1 WHERE id=$1 AND version=$2",
      [f.caseId, review.caseVersion],
    ))).rejects.toMatchObject({ code: 'P4R09' });
    expect(await fixture.effects(f)).toEqual(before);
  });
});
