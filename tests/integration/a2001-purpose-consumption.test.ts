import { describe, expect, it } from 'vitest';
import { purposeFixture } from '../setup/a2001-model-purpose.js';

describe('PC-B1 unbound successor', () => {
  const suite = purposeFixture();
  const { realFixture, get, post, seed, choice, purpose, firstAnswer, submit } = suite;

  it('stops a grant through replacement and permits historical withdrawal after expiry', async () => {
    const f = await realFixture('pc-expiry');
    await seed(f, 8);
    const grant = await post(f, choice((await get(f)).json()));
    expect(grant.statusCode).toBe(201);
    const replacement = await post(f, choice((await get(f)).json(), 'DECLINED'));
    expect(replacement.statusCode).toBe(201);
    expect((await get(f, grant.json().decisionId)).json().effective).toBe(false);
    const renewed = await post(f, choice((await get(f)).json()));
    expect(renewed.statusCode).toBe(201);
    await suite.admin.query('SELECT pg_sleep_until(valid_until) FROM a2001_model_basis WHERE case_id=$1', [f.caseId]);
    const id = renewed.json().decisionId;
    expect((await get(f, id)).json()).toMatchObject({ effective: false, canRevoke: true });
    expect((await post(f, { purpose, caseId: f.caseId, expectedVersion: 3 }, crypto.randomUUID(), id)).statusCode).toBe(
      200,
    );
    expect((await get(f, id)).json().revoked).toBe(true);
  });

  it('serializes competing replacements and replays withdrawal after the answer without issuing work', async () => {
    expect(
      (
        await suite.admin.query(`SELECT rolname FROM pg_roles WHERE rolname IN ('xsy_mp_consent','xsy_mp_executor')
      AND NOT has_any_column_privilege(oid,'app.a2001_task_bindings','INSERT,UPDATE,SELECT')
      AND NOT has_function_privilege(oid,'app.stop_a2001_predecessor()','EXECUTE') ORDER BY rolname`)
      ).rows,
    ).toEqual([{ rolname: 'xsy_mp_consent' }, { rolname: 'xsy_mp_executor' }]);
    const f = await realFixture('pc');
    await seed(f);
    const declined = await post(f, choice((await get(f)).json(), 'DECLINED'));
    expect(declined.statusCode).toBe(201);
    const body = choice((await get(f)).json());
    const attempts = await Promise.all([post(f, body), post(f, body)]);
    expect(attempts.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    const id = attempts.find((r) => r.statusCode === 201)!.json().decisionId;
    expect((await submit(f, await firstAnswer(f))).statusCode).toBe(201);
    const key = crypto.randomUUID();
    const revoke = () => post(f, { purpose, caseId: f.caseId, expectedVersion: 2 }, key, id);
    expect((await revoke()).statusCode).toBe(200);
    expect((await revoke()).statusCode).toBe(200);
    expect(
      (
        await suite.admin.query(
          `SELECT c.version FROM consent_records c JOIN business_audit_events a
      ON a.resource_id=c.id JOIN idempotency_keys i ON i.response_body->>'decisionId'=c.id::text
      WHERE c.case_id=$1 AND c.purpose='A2001_MODEL_PROCESSING' ORDER BY c.version`,
          [f.caseId],
        )
      ).rows,
    ).toEqual([{ version: 1 }, { version: 2 }, { version: 3 }]);
    for (const pool of [suite.appPool, suite.writer]) {
      await expect(pool.query('INSERT INTO app.a2001_task_bindings DEFAULT VALUES')).rejects.toMatchObject({
        code: '42501',
      });
      await expect(pool.query('UPDATE app.a2001_task_bindings SET revoked_at=now()')).rejects.toMatchObject({
        code: '42501',
      });
    }
    expect(
      (
        await suite.admin.query(`SELECT (SELECT count(*)::int FROM app.a2001_task_bindings) bindings,
      (SELECT count(*)::int FROM pgboss.job WHERE name='a2001-task') jobs`)
      ).rows,
    ).toEqual([{ bindings: 0, jobs: 0 }]);
  });

  it('B1 successor rollback and exact retry', async () => {
    const { admin, appPool, writer } = suite;
    const f = await realFixture('undo');
    await seed(f);
    const grant = await post(f, choice((await get(f)).json()));
    expect(grant.statusCode).toBe(201);
    const id = grant.json().decisionId;
    const key = crypto.randomUUID();
    const revoke = () => post(f, { purpose, caseId: f.caseId, expectedVersion: 1 }, key, id);
    const snapshot = async () =>
      (
        await admin.query(
          `
      SELECT count(*)::int AS decisions,
        encode(sha256(convert_to(jsonb_agg(c ORDER BY c.id)::text,'UTF8')),'hex') AS digest,
        (SELECT count(*)::int FROM business_audit_events WHERE actor_account_id=$2) AS audit,
        (SELECT count(*)::int FROM idempotency_keys WHERE actor_account_id=$2) AS receipts,
        (SELECT count(*)::int FROM app.a2001_task_bindings) AS bindings,
        (SELECT count(*)::int FROM pgboss.job WHERE name='a2001-task') AS jobs
      FROM consent_records c WHERE c.case_id=$1 AND c.purpose='A2001_MODEL_PROCESSING'`,
          [f.caseId, f.manager.accountId],
        )
      ).rows[0];
    const before = await snapshot();
    expect(before).toMatchObject({
      decisions: 1,
      bindings: 0,
      jobs: 0,
      digest: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect((await get(f, id)).json().effective).toBe(true);
    for (const [table, condition] of [
      ['business_audit_events', "NEW.event_type='A2001_MODEL_DECIDED'"],
      ['idempotency_keys', "NEW.command_type='A2001_MODEL_REVOKE'"],
    ]) {
      await admin.query(`CREATE FUNCTION fail_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'isolated fault'; END $$;
        CREATE TRIGGER fail_test BEFORE INSERT ON ${table} FOR EACH ROW WHEN (${condition}) EXECUTE FUNCTION fail_test()`);
      try {
        const failed = await revoke();
        expect(failed.statusCode).toBe(500);
        expect(failed.body.includes('isolated fault')).toBe(false);
        expect(await snapshot()).toEqual(before);

        expect((await get(f, id)).json().effective).toBe(true);
      } finally {
        await admin.query(`DROP TRIGGER fail_test ON ${table}; DROP FUNCTION fail_test()`);
      }
    }
    const ok = await revoke();
    expect(ok.statusCode).toBe(200);
    const replay = await revoke();
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(ok.json());
    expect(await snapshot()).toEqual({
      ...before,
      digest: expect.not.stringMatching(before.digest),
      decisions: before.decisions + 1,
      audit: before.audit + 1,
      receipts: before.receipts + 1,
    });
    expect((await get(f, id)).json().revoked).toBe(true);
    for (const pool of [appPool, writer]) {
      for (const sql of [
        'select app.in_a2001_successor()',
        'select app.stop_a2001_predecessor()',
        'select decision_id from app.a2001_task_bindings',
      ]) {
        await expect(pool.query(sql)).rejects.toMatchObject({ code: '42501' });
      }
    }
  });
});
