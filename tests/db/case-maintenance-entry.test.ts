import { afterAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { createAdminPool } from '../setup/db.js';
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import { registerCaregiverReviewCompleteFixture } from '../support/caregiver-review-complete-fixture.js';

const admin = createAdminPool();
const app = new pg.Pool({ connectionString: process.env.DATABASE_URL });
afterAll(async () => { await Promise.all([admin.end(), app.end()]); });

it('does not give ordinary sessions access to private maintenance entries', async () => {
  const { rows } = await admin.query(`SELECT
    has_table_privilege('xiaoshuyin_app', 'app.case_maintenance_entries', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') AS direct,
    has_function_privilege('xiaoshuyin_app', 'app.guard_maintenance_record()', 'EXECUTE') AS guard`);
  expect(rows).toEqual([{ direct: false, guard: false }]);
  await expect(app.query('SELECT id FROM app.case_maintenance_entries')).rejects.toMatchObject({ code: '42501' });
  await expect(app.query('INSERT INTO app.case_maintenance_entries DEFAULT VALUES')).rejects.toMatchObject({ code: '42501' });
});

it('rejects incomplete content, retroactive checkpoints and unbound reviews even for the storage owner', async () => {
  const insert = `INSERT INTO app.case_maintenance_entries (
    family_id,case_id,account_id,person_id,review_id,review_version,plan_version_id,
    goal_id,goal_version,formulation_id,formulation_version,old_case_version,case_version,
    rule_id,rule_version,evidence_digest,stable_conditions,retained_practices,checkpoints,
    relapse_signals,reentry_conditions)
    VALUES (uuidv7(),uuidv7(),uuidv7(),uuidv7(),uuidv7(),2,uuidv7(),uuidv7(),1,uuidv7(),1,8,9,
      'synthetic','v1',repeat('a',64),$1,ARRAY['synthetic'],ARRAY[clock_timestamp()+$2::interval],
      ARRAY['synthetic'],ARRAY['synthetic'])`;
  await expect(admin.query(insert, [[], '1 day'])).rejects.toThrow('MISSING_MAINTENANCE_CONTENT');
  await expect(admin.query(insert, [['synthetic'], '-1 day'])).rejects.toThrow('INVALID_MAINTENANCE_CHECKPOINT');
  await expect(admin.query(insert, [['synthetic'], '1 day'])).rejects.toThrow('UNBOUND_MAINTENANCE_REVIEW');
});

describe('signed maintenance boundary', () => {
  const fixture = registerCaregiverReviewCompleteFixture();

  it('exposes only signed reads and writes to an ordinary session', async () => {
    const { rows } = await admin.query(`SELECT proname,
      has_function_privilege('xiaoshuyin_app',oid,'EXECUTE') AS allowed,
      EXISTS(SELECT FROM aclexplode(proacl) WHERE grantee=0 AND privilege_type='EXECUTE') AS exposed
      FROM pg_proc WHERE pronamespace='app'::regnamespace AND proname=ANY($1::text[])
      ORDER BY proname`, [['enter_case_maintenance', 'guard_maintenance_event', 'read_case_maintenance',
      'require_maintenance_settlement', 'verify_maintenance_envelope']]);
    expect(rows).toEqual([
      ['enter_case_maintenance', true], ['guard_maintenance_event', false], ['read_case_maintenance', true],
      ['require_maintenance_settlement', false], ['verify_maintenance_envelope', false],
    ].map(([proname, allowed]) => ({ proname, allowed, exposed: false })));
    for (const sql of ['SELECT app.read_case_maintenance($1,$2,$3)', 'SELECT app.enter_case_maintenance($1,$2,$3,$2)']) {
      await expect(app.query(sql, ['INVALID', '{}', Buffer.alloc(32)])).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('requires the exact maintenance proof even for the owner of an open review', async () => {
    const f = await fixture.activeFixture();
    const { review } = await fixture.open(f);
    const before = await fixture.effects(f);
    const context = { ...f.manager, familyId: f.familyId, purpose: 'FAMILY_MANAGEMENT' };
    await expect(withRlsTransaction(fixture.pool, context, tx => tx.query(
      "UPDATE cases SET phase='MAINTENANCE',version=version+1 WHERE id=$1 AND version=$2",
      [f.caseId, review.caseVersion],
    ))).rejects.toMatchObject({ code: '23514' });
    await expect(admin.query(`INSERT INTO case_events (family_id,case_id,actor_account_id,event_type,metadata)
      VALUES ($1,$2,$3,'CASE_ENTERED_MAINTENANCE','{}')`, [f.familyId, f.caseId, f.manager.accountId]))
      .rejects.toThrow('MAINTENANCE_EVENT_AUTHORITY_REQUIRED');
    // A deliberately incomplete proof must fail at commit, leaving no durable intent.
    const client = await admin.connect();
    try {
      await client.query('BEGIN');
      const attempt = await client.query(`INSERT INTO app.caregiver_case_review_proofs (
        transaction_id, account_id, person_id, session_epoch, session_expires_at, family_id, case_id,
        old_version, old_phase, new_phase, plan_version_id, plan_version, plan_content_hash, review_id,
        review_version, snapshot_digest, operation, request_hash, idempotency_key_hash, issued_at,
        expires_at, action, decision, key_id)
        SELECT pg_current_xact_id(), account_id, person_id, session_epoch, session_expires_at, family_id,
          case_id, old_version+1, 'REVIEW', 'MAINTENANCE', plan_version_id, plan_version, plan_content_hash,
          review_id, 2, snapshot_digest, 'CASE_ENTER_MAINTENANCE', request_hash, idempotency_key_hash,
          issued_at, expires_at, 'MAINTENANCE', '{}', (SELECT key_id FROM app.caregiver_draft_commit_keys LIMIT 1)
        FROM app.caregiver_case_review_proofs WHERE case_id=$1 AND review_id=$2 AND operation='CASE_OPEN_REVIEW'`,
      [f.caseId, review.id]);
      expect(attempt.rowCount).toBe(1);
      await expect(client.query('SET CONSTRAINTS app.maintenance_requires_atomic_settlement IMMEDIATE'))
        .rejects.toThrow('REVIEW_ATOMIC_COMPLETION_REQUIRED');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    expect(await fixture.effects(f)).toEqual(before);
  });
});
