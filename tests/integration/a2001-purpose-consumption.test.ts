import { describe, expect, it } from 'vitest';
import { purposeFixture } from '../setup/a2001-model-purpose.js';

describe('PC-B1 unbound successor', () => {
  const suite = purposeFixture();
  const { realFixture, get, post, seed, choice, purpose, firstAnswer, submit } = suite;

  it('stops a grant through replacement and permits historical withdrawal after expiry', async () => {
    const f = await realFixture('pc-expiry');
    await seed(f, 3);
    const grant = await post(f, choice((await get(f)).json()));
    expect(grant.statusCode).toBe(201);
    const replacement = await post(f, choice((await get(f)).json(), 'DECLINED'));
    expect(replacement.statusCode).toBe(201);
    expect((await get(f,grant.json().decisionId)).json().effective).toBe(false);
    const renewed = await post(f, choice((await get(f)).json()));
    expect(renewed.statusCode).toBe(201);
    await suite.admin.query('SELECT pg_sleep(3.1)');
    const id = renewed.json().decisionId;
    expect((await get(f,id)).json()).toMatchObject({ effective:false, canRevoke:true });
    expect((await post(f,{purpose,caseId:f.caseId,expectedVersion:3},crypto.randomUUID(),id)).statusCode).toBe(200);
    expect((await get(f,id)).json().revoked).toBe(true);
  });

  it('serializes competing replacements and replays withdrawal after the answer without issuing work', async () => {
    expect((await suite.admin.query(`SELECT rolname FROM pg_roles WHERE rolname IN ('xsy_mp_consent','xsy_mp_executor')
      AND NOT has_any_column_privilege(oid,'app.a2001_task_bindings','INSERT,UPDATE,SELECT')
      AND NOT has_function_privilege(oid,'app.stop_a2001_predecessor()','EXECUTE') ORDER BY rolname`)).rows)
      .toEqual([{rolname:'xsy_mp_consent'},{rolname:'xsy_mp_executor'}]);
    const f = await realFixture('pc');
    await seed(f);
    const declined = await post(f,choice((await get(f)).json(),'DECLINED'));
    expect(declined.statusCode).toBe(201);
    const body = choice((await get(f)).json());
    const attempts = await Promise.all([post(f,body),post(f,body)]);
    expect(attempts.map(r=>r.statusCode).sort()).toEqual([201,409]);
    const id = attempts.find(r=>r.statusCode===201)!.json().decisionId;
    expect((await submit(f,await firstAnswer(f))).statusCode).toBe(201);
    const key = crypto.randomUUID();
    const revoke = () => post(f,{purpose,caseId:f.caseId,expectedVersion:2},key,id);
    expect((await revoke()).statusCode).toBe(200);
    expect((await revoke()).statusCode).toBe(200);
    expect((await suite.admin.query(`SELECT c.version FROM consent_records c JOIN business_audit_events a
      ON a.resource_id=c.id JOIN idempotency_keys i ON i.response_body->>'decisionId'=c.id::text
      WHERE c.case_id=$1 AND c.purpose='A2001_MODEL_PROCESSING' ORDER BY c.version`,[f.caseId])).rows)
      .toEqual([{version:1},{version:2},{version:3}]);
    for (const pool of [suite.appPool,suite.writer]) {
      await expect(pool.query('INSERT INTO app.a2001_task_bindings DEFAULT VALUES')).rejects.toMatchObject({code:'42501'});
      await expect(pool.query('UPDATE app.a2001_task_bindings SET revoked_at=now()')).rejects.toMatchObject({code:'42501'});
    }
    expect((await suite.admin.query(`SELECT (SELECT count(*)::int FROM app.a2001_task_bindings) bindings,
      (SELECT count(*)::int FROM pgboss.job WHERE name='a2001-task') jobs`)).rows).toEqual([{bindings:0,jobs:0}]);
  });
});
