import { hashPayload, getCaseForUpdate, lockFamilyForPrimaryDecision } from '@xiaoshuyin/domain';
import { getCurrentNoticeHash } from '../../packages/compliance/src/notices.js';
import { withRlsTransaction, setFamilyContext } from '../../apps/server/api/src/db/tx.js';
import { lockA2001FirstAnswerPrompt, createA2001FirstAnswerAuthority, readA2001FirstAnswerSession } from '../../apps/server/api/src/services/digital-use-assessment.js';
import { lockA2001ModelPurpose, recheckA2001ModelPurpose } from '../../apps/server/api/src/services/a2001-model-purpose.js';
import pg from 'pg';
import { buildApp } from '../../apps/server/api/src/app.js';

import { beforeAll, describe, expect, it } from 'vitest';
import { consentRequestPayload, login, auth, commandHeaders } from '../setup/api.js';
import { purposeFixture, type HttpResult, type Fixture } from '../setup/a2001-model-purpose.js';
describe('MP-T2 TCP and single ledger', () => {
  let admin: pg.Pool, appPool: pg.Pool, writer: pg.Pool;
  const suite = purposeFixture();
  const { sessionCodes, http, httpClient, realRespond, realFixture, writes, submit, firstAnswer, purpose, get, post, material, seed, choice } = suite;
  beforeAll(() => { ({admin, writer, appPool} = suite); });
  it('proves only the dedicated identity can invoke the writer after installation', async () => {
    const checks = await admin.query(`SELECT rolname,rolcanlogin,rolsuper,rolbypassrls,
        has_function_privilege(oid,'app.append_a2001_decision(jsonb)','EXECUTE') AS invoke
      FROM pg_roles WHERE rolname IN ('xsy_mp_consent','xsy_mp_executor','xiaoshuyin_app') ORDER BY rolname`);
    expect(checks.rows.map((r) => [r.rolname, r.rolcanlogin, r.rolsuper, r.rolbypassrls, r.invoke])).toEqual([
      ['xiaoshuyin_app', true, false, false, false],
      ['xsy_mp_consent', false, false, false, true],
      ['xsy_mp_executor', false, false, false, true],
    ]);
    await expect(appPool.query('SET ROLE xsy_mp_consent')).rejects.toMatchObject({ code: '42501' });
    await expect(appPool.query("SELECT app.append_a2001_decision('{}'::jsonb)")).rejects.toMatchObject({
      code: '42501',
    });
    await expect(writer.query('INSERT INTO consent_records DEFAULT VALUES')).rejects.toMatchObject({
      code: '42501',
    });
  });
  it('rejects ambiguous consent queries and never falls back to the ordinary pool', async () => {
    const manager = await login(httpClient, crypto.randomUUID());
    const req = (query: string) =>
      http({ method: 'GET', url: '/api/v1/consents?' + query, headers: auth(manager.token) });
    expect((await req('purpose=x&purpose=y')).statusCode).toBe(400);
    expect((await req('unknown=1')).statusCode).toBe(400);
    const ordinary = await buildApp();
    try {
      const result = await ordinary.inject({
        method: 'GET',
        url: '/api/v1/consents?purpose=' + purpose + '&caseId=' + crypto.randomUUID(),
        headers: auth(manager.token),
      });
      expect(result.statusCode).toBe(404);
    } finally {
      await ordinary.close();
    }
  });
  it('supports a separate choice, replay, fresh login and historical withdrawal', async () => {
    const f = await realFixture('mp');
    const unavailable = await get(f);
    expect(unavailable.statusCode, unavailable.json().code).toBe(200);
    expect(unavailable.json()).toMatchObject({ canChoose: false, record: null, effective: false });
    await seed(f);
    const first = (await get(f)).json();
    expect(first).toMatchObject({ canChoose: true, record: null, effective: false });
    const body = choice(first, 'DECLINED');
    expect((await post(f, { ...body, actor: f.manager.personId })).statusCode).toBe(400);
    expect((await post(f, { ...body, noticeHash: '0'.repeat(64) })).statusCode).toBe(409);
    const key = crypto.randomUUID();
    const pair = await Promise.all([post(f, body, key), post(f, body, key)]);
    expect(pair.map((x) => x.statusCode)).toEqual([201, 201]);
    expect(pair[0]!.json()).toEqual(pair[1]!.json());
    expect((await post(f, { ...body, decision: 'GRANTED' }, key)).statusCode).toBe(409);
    const declined = (await get(f)).json();
    expect(declined).toMatchObject({ effective: false, record: { version: 1, decision: 'DECLINED' } });
    const grant = await post(f, choice(declined));
    expect(grant.statusCode).toBe(201);
    const id = grant.json().decisionId;
    f.manager = await login(httpClient, sessionCodes.get(f)!);
    expect((await get(f, id)).json()).toMatchObject({ effective: true });
    const answer = await firstAnswer(f);
    const messageKey = crypto.randomUUID();
    const before = await writes(f);
    for (let count = 0; count < 2; count++)
      expect((await submit(f, answer, messageKey)).statusCode).toBe(201);
    const after = await writes(f);
    for (const name of ['messages', 'links', 'runs', 'receipts'] as const)
      expect(after[name] - before[name]).toBe(1);
    expect((await get(f, id)).json()).toMatchObject({ effective: false, canRevoke: true });
    const withdraw = { purpose, caseId: f.caseId, expectedVersion: 2 };
    expect((await post(f, withdraw, crypto.randomUUID(), id)).statusCode).toBe(200);
    expect((await get(f, id)).json()).toMatchObject({ effective: false, canRevoke: false, revoked: true });
    const rows = await admin.query(
      `select count(*)::int as total from consent_records c
      join business_audit_events a on a.resource_id=c.id join idempotency_keys i
      on i.response_body->>'decisionId'=c.id::text where c.case_id=$1`,
      [f.caseId],
    );
    expect(rows.rows[0].total).toBe(3);
  });
  async function locked(
    f: Fixture,
    verify: (tx: pg.PoolClient, scope: Parameters<typeof lockA2001ModelPurpose>[1]) => Promise<void>,
  ) {
    const challenge = (await firstAnswer(f)).firstAnswerChallenge;
    const { accountId, personId } = f.manager;
    const { familyId, caseId } = f;
    const session = readA2001FirstAnswerSession(
      auth(f.manager.token).authorization,
      accountId,
      createA2001FirstAnswerAuthority(process.env.SESSION_SECRET!),
    );
    return withRlsTransaction(
      appPool,
      { familyId, accountId, personId, purpose: 'FAMILY_MANAGEMENT' },
      async (tx) => {
        expect(await lockFamilyForPrimaryDecision(tx, familyId)).toBeTruthy();
        const caseRow = await getCaseForUpdate(tx, caseId);
        const prompt = await lockA2001FirstAnswerPrompt(
          tx,
          { actor: { accountId, personId }, familyId, caseId, caseRow: caseRow!, session },
          challenge,
        );
        await verify(tx, { prompt, ...material });
      },
    );
  }
  it('MP5 pins the actual command, connection and transaction, and withdrawal blocks later use', async () => {
    const f = await realFixture('pin');
    await seed(f);
    const body = choice((await get(f)).json());
    const race = await Promise.all([post(f, body), post(f, body)]);
    expect(race.map((x) => x.statusCode).sort()).toEqual([201, 409]);
    const id = race.find((x) => x.statusCode === 201)!.json().decisionId;
    let pending: ReturnType<typeof post> | undefined;
    let reference: Awaited<ReturnType<typeof lockA2001ModelPurpose>>;
    await locked(f, async (tx, scope) => {
      for (const change of [
        { source: 'UNKNOWN' as const },
        { source: 'MIXED' as const },
        { processor: 'elsewhere' },
        { destination: 'other' },
        { keyDigest: hashPayload('old') },
        { requestHash: hashPayload('other') },
        { sourceDigest: hashPayload('other') },
      ]) {
        expect(await lockA2001ModelPurpose(tx, { ...scope, ...change })).toBeNull();
      }
      reference = await lockA2001ModelPurpose(tx, scope);
      expect(reference).not.toBeNull();
      expect(await recheckA2001ModelPurpose(tx, reference!)).toBe(true);
      const other = await appPool.connect();
      try {
        expect(await recheckA2001ModelPurpose(other, reference!)).toBe(false);
      } finally {
        other.release();
      }
      pending = post(f, { purpose, caseId: f.caseId, expectedVersion: 1 }, crypto.randomUUID(), id);
      const pid = (await tx.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      for (let attempt = 0; attempt < 100; attempt++) {
        const waiting = await admin.query(
          'SELECT FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))',
          [pid],
        );
        if (waiting.rowCount) break;
        if (attempt === 99) throw new Error('withdrawal did not wait on family lock');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    });
    expect((await pending!).statusCode).toBe(200);
    await locked(f, async (tx, scope) => {
      expect(await recheckA2001ModelPurpose(tx, reference!)).toBe(false);
      expect(await lockA2001ModelPurpose(tx, scope)).toBeNull();
    });
  });
  it('rejects superseded evidence, expired authority and stale heads but preserves withdrawal and a new choice', async () => {
    const f = await realFixture('expiry');
    await seed(f, 2);
    const body = choice((await get(f)).json());
    const key = crypto.randomUUID();
    const record = (await post(f, body, key)).json();
    expect(record.version).toBe(1);
    await locked(f, async (tx, scope) => {
      const reference = await lockA2001ModelPurpose(tx, scope);
      expect(reference).not.toBeNull();
      await tx.query('SELECT pg_sleep(2.05)');
      expect(await recheckA2001ModelPurpose(tx, reference!)).toBe(false);
    });
    const [expired] = (await discover(f.manager.token, f.caseId)).json().items;
    expect(expired.decisionId).toBe(record.decisionId);
    expect((await get(f, expired.decisionId)).json()).toMatchObject({
      effective: false,
      canRevoke: true,
      notice: { policyVersion: record.policyVersion },
    });
    expect((await post(f, body, key)).json()).toEqual(record);
    expect((await post(f, body)).statusCode).toBe(409);
    const withdraw = { purpose, caseId: f.caseId, expectedVersion: 1 };
    const withdrawalKey = crypto.randomUUID();
    const revoked = await post(f, withdraw, withdrawalKey, record.decisionId);
    expect(revoked.statusCode).toBe(200);
    expect((await post(f, withdraw, withdrawalKey, record.decisionId)).json()).toEqual(revoked.json());
    await admin.query('UPDATE a2001_model_basis SET retired_at=clock_timestamp() WHERE case_id=$1', [
      f.caseId,
    ]);
    await seed(f);
    const updated = choice((await get(f)).json());
    expect((await post(f, { ...updated, policyVersion: body.policyVersion })).statusCode).toBe(409);
    const successor = await Promise.all([post(f, updated), post(f, { ...updated, decision: 'DECLINED' })]);
    expect(successor.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect((await get(f, record.decisionId)).json()).toMatchObject({ effective: false, revoked: true });
    expect((await get(f)).json().record.version).toBe(3);
  });
  it('denies a different adult, a stale visit, minor authority, and purpose mismatches', async () => {
    const f = await realFixture('scope');
    const other = await realFixture('peer');
    await seed(f);
    const body = choice((await get(f)).json());
    expect((await post(f, { ...body, visitId: crypto.randomUUID() })).statusCode).toBe(409);
    const key = crypto.randomUUID();
    const grant = await post(f, body, key);
    const id = grant.json().decisionId;
    expect((await get(other, id)).statusCode).toBe(404);
    expect((await get({ ...f, manager: other.manager }, id)).statusCode).toBe(404);
    expect(
      (await post(other, { purpose, caseId: other.caseId, expectedVersion: 1 }, crypto.randomUUID(), id))
        .statusCode,
    ).toBe(404);
    expect((await post(f, {}, crypto.randomUUID(), id)).statusCode).not.toBe(200);
    await admin.query(
      "UPDATE person_compliance_profiles SET age_band='MINOR_14_17',minor_mode=true WHERE person_id=$1",
      [f.manager.personId],
    );
    expect((await get(f, id)).statusCode).toBe(404);
    expect((await post(f, body, key)).statusCode).toBe(404);
  });
  it('enforces append-only storage, RLS and transaction rollback on audit and receipt failures', async () => {
    const f = await realFixture('rollback');
    await seed(f);
    const command = choice((await get(f)).json());
    for (const [table, condition] of [
      ['business_audit_events', "NEW.event_type='A2001_MODEL_DECIDED'"],
      ['idempotency_keys', "NEW.command_type='A2001_MODEL_DECIDE'"],
    ]) {
      await admin.query(`CREATE FUNCTION test_fail_mp() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'isolated fault'; END $$;
        CREATE TRIGGER test_fail_mp BEFORE INSERT ON ${table} FOR EACH ROW WHEN (${condition}) EXECUTE FUNCTION test_fail_mp()`);
      try {
        const failure = await post(f, command);
        expect(failure.statusCode).toBe(500);
        expect(failure.body.includes('isolated fault')).toBe(false);
        const result = await admin.query(
          `SELECT
          (SELECT count(*) FROM consent_records WHERE case_id=$1) AS ledger,
          (SELECT count(*) FROM business_audit_events WHERE family_id=$2 AND event_type='A2001_MODEL_DECIDED') AS audit,
          (SELECT count(*) FROM idempotency_keys WHERE actor_account_id=$3 AND command_type='A2001_MODEL_DECIDE') AS receipt`,
          [f.caseId, f.familyId, f.manager.accountId],
        );
        expect(result.rows[0]).toEqual({ ledger: '0', audit: '0', receipt: '0' });
      } finally {
        await admin.query(`DROP TRIGGER test_fail_mp ON ${table}; DROP FUNCTION test_fail_mp()`);
      }
    }
    const id = (await post(f, command)).json().decisionId;
    await expect(
      admin.query('UPDATE consent_records SET model_case_version=1 WHERE id=$1', [id]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(admin.query('DELETE FROM consent_records WHERE id=$1', [id])).rejects.toMatchObject({
      code: '23514',
    });
    await withRlsTransaction(
      appPool,
      {
        familyId: f.familyId,
        personId: f.manager.personId,
        accountId: f.manager.accountId,
        purpose: 'FAMILY_MANAGEMENT',
      },
      async (tx) => {
        expect((await tx.query('SELECT FROM consent_records WHERE id=$1', [id])).rowCount).toBe(0);
        expect(
          (await tx.query("SELECT FROM idempotency_keys WHERE command_type='A2001_MODEL_DECIDE'")).rowCount,
        ).toBe(0);
      },
    );
  });
  for (const state of ['UNSELECTED', 'DECLINED', 'REVOKED', 'GRANTED'])
    it('preserves the failed dialogue receipt and creates no task for ' + state, async () => {
      const f = await realFixture('dialogue-' + state);
      if (state !== 'UNSELECTED') {
        await seed(f);
        const choiceResult = await post(
          f,
          choice((await get(f)).json(), state === 'DECLINED' ? state : 'GRANTED'),
        );
        expect(choiceResult.statusCode).toBe(201);
        if (state === 'REVOKED')
          expect(
            (
              await post(
                f,
                { purpose, caseId: f.caseId, expectedVersion: 1 },
                crypto.randomUUID(),
                choiceResult.json().decisionId,
              )
            ).statusCode,
          ).toBe(200);
      }
      const answer = await firstAnswer(f);
      const key = crypto.randomUUID();
      const before = await writes(f);
      const reply = await submit(f, answer, key);
      expect(reply.statusCode).toBe(201);
      expect(reply.json()).toMatchObject({ state: 'FAILED', error_code: 'DIALOGUE_RUNTIME_UNAVAILABLE' });
      expect((await submit(f, answer, key)).json()).toEqual(reply.json());
      const after = await writes(f);
      for (const name of ['messages', 'links', 'runs', 'receipts'] as const)
        expect(after[name] - before[name]).toBe(1);
      const result = await admin.query(
        'SELECT task_name,task_binding,started_at,send_state FROM ai_runs WHERE id=$1',
        [reply.json().run_id],
      );
      expect(Object.values(result.rows[0]).every((value) => value === null)).toBe(true);
      expect((await admin.query('SELECT FROM tasks WHERE case_id=$1', [f.caseId])).rowCount).toBe(0);
      expect((await submit(f, answer)).statusCode).toBe(409);
    });
  it('does not retain a reference after a policy change or a broken transaction', async () => {
    const f = await realFixture('retire');
    await seed(f);
    const body = choice((await get(f)).json());
    const current = (await post(f, body)).json();
    const connection = new pg.Client({ connectionString: process.env.TEST_ADMIN_DATABASE_URL });
    await connection.connect();
    try {
      await connection.query('BEGIN');
      await connection.query('UPDATE a2001_model_basis SET retired_at=clock_timestamp() WHERE case_id=$1', [
        f.caseId,
      ]);
      expect((await get(f)).statusCode).toBe(409);
    } finally {
      // End the connection without COMMIT/ROLLBACK. PostgreSQL must discard the change.
      await connection.end();
    }
    expect((await get(f, current.decisionId)).json().effective).toBe(true);
    await admin.query('UPDATE a2001_model_basis SET retired_at=clock_timestamp() WHERE case_id=$1', [
      f.caseId,
    ]);
    await seed(f);
    await locked(f, async (tx, scope) => {
      expect(await lockA2001ModelPurpose(tx, scope)).toBeNull();
    });
    const [retired] = (await discover(f.manager.token, f.caseId)).json().items;
    expect(retired.decisionId).toBe(current.decisionId);
    expect((await get(f, retired.decisionId)).json()).toMatchObject({
      effective: false,
      canRevoke: true,
      notice: { policyVersion: current.policyVersion },
    });
    const withdrawn = await post(
      f,
      { purpose, caseId: f.caseId, expectedVersion: 1 },
      crypto.randomUUID(),
      current.decisionId,
    );
    expect(withdrawn.statusCode).toBe(200);
    const regrant = await post(f, choice((await get(f)).json()));
    expect(regrant.statusCode).toBe(201);
    expect(regrant.json().version).toBe(3);
    expect((await get(f, current.decisionId)).json().effective).toBe(false);
    expect((await get(f, regrant.json().decisionId)).json().effective).toBe(true);
  });
  const discover = (token: string, caseId: string, extra = '') =>
    http({
      method: 'GET',
      url: `/api/v1/consents?purpose=${purpose}&caseId=${caseId}&view=OWN_A2001_DECISIONS${extra}`,
      headers: auth(token),
    });
  async function facts(caseId: string, accountId: string) {
    return (
      await admin.query(
        `SELECT
      (SELECT count(*)::int FROM consent_records WHERE case_id=$1) AS decisions,
      (SELECT count(*)::int FROM business_audit_events WHERE actor_account_id=$2) AS audit,
      (SELECT count(*)::int FROM idempotency_keys WHERE actor_account_id=$2) AS receipts,
      (SELECT count(*)::int FROM dialogue_messages WHERE case_id=$1) AS messages,
      (SELECT count(*)::int FROM ai_runs WHERE case_id=$1) AS runs,
      (SELECT count(*)::int FROM tasks WHERE case_id=$1) AS tasks`,
        [caseId, accountId],
      )
    ).rows[0];
  }

  // Compare complete persisted rows without returning raw answers, audit details or receipt bodies.
  async function ledgerDigest(f: Fixture) {
    const result = await admin.query(
      `SELECT encode(sha256(convert_to(jsonb_build_array(
        (SELECT jsonb_agg(c ORDER BY c.id) FROM consent_records c WHERE c.case_id=$1),
        (SELECT jsonb_agg(l ORDER BY l.message_id) FROM a2001_first_answer_links l WHERE l.case_id=$1),
        (SELECT jsonb_agg(a ORDER BY a.id) FROM business_audit_events a WHERE a.family_id=$2 OR a.actor_account_id=$3),
        (SELECT jsonb_agg(k ORDER BY k.id) FROM idempotency_keys k
          WHERE k.actor_account_id=$3 OR k.response_body->>'caseId'=$1::uuid::text)
      )::text, 'UTF8')), 'hex') AS digest`,
      [f.caseId, f.familyId, f.manager.accountId],
    );
    const digest = result.rows[0].digest;
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    return digest as string;
  }

  async function loseAgeSource(f: Fixture) {
    const changed = await admin.query(
      `UPDATE person_compliance_profiles SET verified_source='AI_HYPOTHESIS'
       WHERE person_id=$1 AND verified_source='SELF_STATEMENT' AND age_band='ADULT'
         AND NOT minor_mode AND effective_at<=clock_timestamp()
       RETURNING age_band,verified_source,minor_mode`,
      [f.manager.personId],
    );
    expect(changed.rows).toEqual([{ age_band: 'ADULT', verified_source: 'AI_HYPOTHESIS', minor_mode: false }]);
  }

  async function expectSourceDenial(f: Fixture, request: () => Promise<HttpResult>, original?: HttpResult) {
    const before = await facts(f.caseId, f.manager.accountId);
    const originalRows = await ledgerDigest(f);
    await loseAgeSource(f);
    const reply = await request();
    const after = await facts(f.caseId, f.manager.accountId);
    expect(await ledgerDigest(f)).toBe(originalRows);
    const status = reply.statusCode;
    const fields = Object.keys(reply.json()).sort();
    const sameBody = original && reply.body === original.body;
    const diagnostic = JSON.stringify({ status, fields, sameBody, before, after });
    expect({ status, after }, diagnostic).toEqual({ status: 404, after: before });
    expect(reply.json()).toEqual({ code: 'CONSENT_NOT_FOUND', message: 'Consent unavailable' });
  }

  for (const read of ['current', 'answered history', 'decision']) {
    it('D4 denies ' + read + ' after adult source loss', async () => {
      const f = await realFixture('d4-read');
      await seed(f);
      const grant = await post(f, choice((await get(f)).json()));
      expect(grant.statusCode).toBe(201);
      const id = grant.json().decisionId;
      if (read === 'answered history') expect((await submit(f, await firstAnswer(f))).statusCode).toBe(201);
      const request = () => read === 'answered history'
        ? discover(f.manager.token, f.caseId)
        : get(f, read === 'decision' ? id : undefined);
      const control = await request();
      expect(control.statusCode).toBe(200);
      expect(control.json()).toMatchObject(read === 'answered history'
        ? { items: [{ decisionId: id }] }
        : { record: { decisionId: id }, effective: true });
      await expectSourceDenial(f, request, control);
    });
  }

  for (const decision of ['GRANTED', 'DECLINED', 'REVOKED']) {
    for (const replay of [false, true]) {
      it('D4 denies ' + decision + (replay ? ' replay' : ' write') + ' after adult source loss', async () => {
        const f = await realFixture('d4-write');
        await seed(f);
        async function prepare() {
          const view = await get(f);
          expect(view.statusCode).toBe(200);
          expect(view.json().canChoose).toBe(true);
          const key = crypto.randomUUID();
          if (decision !== 'REVOKED') {
            const body = choice(view.json(), decision);
            return () => post(f, body, key);
          }
          const grant = await post(f, choice(view.json()));
          expect(grant.statusCode).toBe(201);
          const { decisionId, version } = grant.json();
          expect((await get(f, decisionId)).json().canRevoke).toBe(true);
          return () => post(f, { purpose, caseId: f.caseId, expectedVersion: version }, key, decisionId);
        }
        const request = await prepare();
        const before = await facts(f.caseId, f.manager.accountId);
        const control = await request();
        expect(control.statusCode).toBe(decision === 'REVOKED' ? 200 : 201);
        expect(control.json().decision).toBe(decision);
        if (replay) {
          const repeated = await request();
          expect(repeated.statusCode).toBe(control.statusCode);
          expect(repeated.json()).toEqual(control.json());
        }
        expect(await facts(f.caseId, f.manager.accountId)).toEqual({
          ...before, decisions: before.decisions + 1, audit: before.audit + 1, receipts: before.receipts + 1,
        });
        // A fresh command must target the new head, never the consumed version.
        await expectSourceDenial(f, replay ? request : await prepare(), replay ? control : undefined);
      });
    }
  }

  it('D4 withholds the MP5 reference after adult source loss', async () => {
    const f = await realFixture('d4-pin');
    await seed(f);
    expect((await post(f, choice((await get(f)).json()))).statusCode).toBe(201);
    const before = await facts(f.caseId, f.manager.accountId);
    await locked(f, async (tx, scope) => {
      const reference = await lockA2001ModelPurpose(tx, scope);
      expect(reference).not.toBeNull();
      expect(await recheckA2001ModelPurpose(tx, reference!)).toBe(true);
    });
    const originalRows = await ledgerDigest(f);
    await loseAgeSource(f);
    await locked(f, async (tx, scope) => {
      const reference = await lockA2001ModelPurpose(tx, scope);
      const usable = reference !== null && await recheckA2001ModelPurpose(tx, reference);
      const after = await facts(f.caseId, f.manager.accountId);
      const observed = { issued: reference !== null, usable, after };
      expect(observed, JSON.stringify({ ...observed, before })).toEqual({ issued: false, usable: false, after: before });
    });
    expect(await ledgerDigest(f)).toBe(originalRows);
  });

  const invalidateSource = "UPDATE person_compliance_profiles SET verified_source='AI_HYPOTHESIS' WHERE person_id=$1";

  async function expectInvalidated(f: Fixture, payload: unknown, key: ReturnType<typeof crypto.randomUUID>) {
    for (const reply of [await get(f), await post(f, payload, key)]) {
      expect(reply.statusCode).toBe(404);
      expect(reply.json()).toEqual({ code: 'CONSENT_NOT_FOUND', message: 'Consent unavailable' });
    }
  }

  it('D4 rechecks a committed source change before read and replay on the original session', async () => {
    const f = await realFixture('d4-first');
    await seed(f);
    const payload = choice((await get(f)).json());
    const key = crypto.randomUUID();
    expect((await post(f, payload, key)).statusCode).toBe(201);
    const before = await facts(f.caseId, f.manager.accountId);
    await loseAgeSource(f);
    await expectInvalidated(f, payload, key);
    expect(await facts(f.caseId, f.manager.accountId)).toEqual(before);
  });

  it('D4 holds the source through MP5 recheck and rejects the next transaction after commit', async () => {
    const f = await realFixture('d4-lock');
    await seed(f);
    expect((await post(f, choice((await get(f)).json()))).statusCode).toBe(201);
    const before = await facts(f.caseId, f.manager.accountId);
    const changer = await admin.connect();
    let change: Promise<[PromiseSettledResult<pg.QueryResult>]> | undefined;
    try {
      await changer.query("BEGIN; SET LOCAL lock_timeout='8s'; SET LOCAL statement_timeout='10s'");
      const pid = (await changer.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      await locked(f, async (tx, scope) => {
        await tx.query("SET LOCAL statement_timeout='3s'");
        const reference = await lockA2001ModelPurpose(tx, scope);
        expect(reference).not.toBeNull();
        expect(await recheckA2001ModelPurpose(tx, reference!)).toBe(true);
        // Observe rejection immediately. Keep the polling loop inside the locking transaction.
        change = Promise.allSettled([changer.query(invalidateSource, [f.manager.personId])]);
        const deadline = Date.now() + 4000;
        while (true) {
          const check = await tx.query('SELECT pg_backend_pid()=ANY(pg_blocking_pids($1)) AS waiting', [pid]);
          if (check.rows[0].waiting) break;
          if (Date.now() >= deadline) throw new Error('Profile writer did not block behind MP5');
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        expect(await recheckA2001ModelPurpose(tx, reference!)).toBe(true);
      });
      if (!change) throw new Error('Missing Profile update');
      const [outcome] = await change;
      if (outcome.status === 'rejected') throw outcome.reason;
      expect(outcome.value.rowCount).toBe(1);
      await changer.query('COMMIT');
    } catch (error) {
      await change;
      await changer.query('ROLLBACK');
      throw error;
    } finally {
      changer.release();
    }
    expect((await get(f)).statusCode).toBe(404);
    await locked(f, async (tx, scope) => {
      expect(await lockA2001ModelPurpose(tx, scope)).toBeNull();
    });
    expect(await facts(f.caseId, f.manager.accountId)).toEqual(before);
  });

  it('D4 aborts on NOWAIT contention and rechecks the same command after source commit', async () => {
    const f = await realFixture('d4-busy');
    await seed(f);
    const payload = choice((await get(f)).json());
    const key = crypto.randomUUID();
    const before = await facts(f.caseId, f.manager.accountId);
    const changer = await admin.connect();
    try {
      await changer.query("BEGIN; SET LOCAL statement_timeout='5s'");
      expect((await changer.query(invalidateSource, [f.manager.personId])).rowCount).toBe(1);
      const tx = await writer.connect();
      try {
        await tx.query("BEGIN ISOLATION LEVEL READ COMMITTED; SET LOCAL ROLE xsy_mp_consent; SET LOCAL statement_timeout='3s'");
        await tx.query("SELECT app.set_identity_context($1,'FAMILY_MANAGEMENT')", [f.manager.accountId]);
        await setFamilyContext(tx, f.familyId, f.manager.personId, 'FAMILY_MANAGEMENT');
        await expect(tx.query('SELECT app.mp_actor($1)', [f.caseId])).rejects.toMatchObject({ code: '55P03' });
        await expect(tx.query('SELECT 1')).rejects.toMatchObject({ code: '25P02' });
      } finally {
        await tx.query('ROLLBACK');
        tx.release();
      }
      const busy = await post(f, payload, key, undefined, AbortSignal.timeout(5000));
      expect(busy.statusCode).toBe(409);
      expect(busy.json().code).toBe('MODEL_CONSENT_STALE');
      expect(await facts(f.caseId, f.manager.accountId)).toEqual(before);
      await changer.query('COMMIT');
    } catch (error) {
      await changer.query('ROLLBACK');
      throw error;
    } finally {
      changer.release();
    }
    await expectInvalidated(f, payload, key);
    expect(await facts(f.caseId, f.manager.accountId)).toEqual(before);
  });

  async function expectNoChoiceReference(f: Fixture) {
    await locked(f, async (tx, scope) => {
      expect(await lockA2001ModelPurpose(tx, scope)).toBeNull();
    });
  }

  for (const source of ['SELF_STATEMENT', 'OTHER_MEMBER_RELAY', 'GUARDIAN_RELAY', 'GUARDIAN_OBSERVATION']) {
    it('D4 accepts only the age condition for ' + source, async () => {
      const f = await realFixture('d4-age');
      expect((await admin.query('UPDATE person_compliance_profiles SET verified_source=$2 WHERE person_id=$1',
        [f.manager.personId, source])).rowCount).toBe(1);
      expect((await get(f)).json()).toMatchObject({ canChoose: false, record: null, effective: false });
      await seed(f);
      const view = (await get(f)).json();
      expect(view).toMatchObject({ canChoose: true, record: null, effective: false });
      await expectNoChoiceReference(f);
      expect((await post(f, choice(view, 'DECLINED'))).statusCode).toBe(201);
      await expectNoChoiceReference(f);
      const grant = await post(f, choice((await get(f)).json()));
      expect(grant.statusCode).toBe(201);
      const receipt = grant.json();
      expect(receipt).toMatchObject({ ...view.scope, purpose, decision: 'GRANTED', version: 2 });
      await locked(f, async (tx, scope) => {
        // Only synthetic controlled material is eligible. Ordinary free text remains unknown.
        expect(await lockA2001ModelPurpose(tx, { ...scope, source: 'UNKNOWN', sourceDigest: null,
          processor: null, destination: null })).toBeNull();
        const reference = await lockA2001ModelPurpose(tx, scope);
        expect(reference).not.toBeNull();
        const bound = await tx.query(
          `SELECT id, version, policy_version FROM app.lock_a2001_choice($1,$2,$3,$4,$5,$6,$7,$8,$9)
            WHERE app_account_id()=$10 AND app_person_id()=$11 AND app_family_id()=$12`,
          [f.caseId, receipt.nodeId, receipt.visitId, receipt.caseVersion, scope.processor, scope.destination,
            scope.sourceDigest, scope.requestHash, scope.keyDigest, f.manager.accountId, f.manager.personId, f.familyId],
        );
        expect(bound.rows).toEqual([{ id: receipt.decisionId, version: receipt.version, policy_version: receipt.policyVersion }]);
        expect(await recheckA2001ModelPurpose(tx, reference!)).toBe(true);
      });
    });
  }

  async function setUnder14(f: Fixture) {
    const { manager: actor, familyId } = f;
    const req = await http({
      method: 'POST', url: '/api/v1/compliance/guardian-consents/requests',
      headers: commandHeaders(actor.token, 'd4-under14'), payload: consentRequestPayload(),
    });
    expect(req.statusCode).toBe(201);
    const requestId = req.json().requestId;
    const guardian = await login(httpClient, 'd4-guardian-' + crypto.randomUUID());
    await admin.query(
      'INSERT INTO family_members (family_id, person_id) VALUES ($1, $2)',
      [familyId, guardian.personId]
    );

    const noticeHash = getCurrentNoticeHash();
    const consentId = crypto.randomUUID();
    await admin.query(
      `INSERT INTO consent_records
         (id, family_id, guardian_person_id, guardian_account_id, purpose, decision,
          version, onboarding_request_id, bound_person_id, bound_at,
          notice_version, notice_hash, policy_version, evidence)
       VALUES ($1, $2, $3, $4, 'UNDER_14_GUARDIAN_CONSENT', 'GRANTED',
               1, $5, $6, now(), 'v1', $7, 'v1', $8::jsonb)`,
      [
        consentId, familyId, guardian.personId, guardian.accountId, requestId, actor.personId,
        noticeHash,
        JSON.stringify({
          channel: 'TEST',
          accepted_text_hash: 'a'.repeat(64),
          declared_age_band: 'UNDER_14',
          client_ip_hash: 'b'.repeat(64),
          user_agent_hash: 'c'.repeat(64),
        }),
      ]
    );

    await admin.query(
      `UPDATE person_compliance_profiles
       SET age_band = 'UNDER_14', minor_mode = true,
           guardian_person_id = $1, guardian_consent_record_id = $2,
           guardian_consent_version = 1, verified_source = 'GUARDIAN_RELAY'
       WHERE person_id = $3`,
      [guardian.personId, consentId, actor.personId]
    );
  }

  for (const condition of ['AI_HYPOTHESIS', 'MANUAL_DEVICE_DATA', 'STAFF_RECORD', 'SOURCE_CONFIRMED',
    'missing', 'UNKNOWN', 'MINOR_14_17', 'UNDER_14', 'future']) {
    it('D4 blocks the current profile condition ' + condition, async () => {
      const f = await realFixture('d4-block');
      await seed(f);
      expect((await get(f)).json().canChoose).toBe(true);
      const person = f.manager.personId;
      if (condition === 'UNDER_14') {
        await setUnder14(f);
      } else {
        const conditions: Record<string, string> = {
          missing: 'DELETE FROM person_compliance_profiles WHERE person_id=$1',
          UNKNOWN: "UPDATE person_compliance_profiles SET age_band='UNKNOWN' WHERE person_id=$1",
          MINOR_14_17: "UPDATE person_compliance_profiles SET age_band='MINOR_14_17',minor_mode=true WHERE person_id=$1",
          future: "UPDATE person_compliance_profiles SET effective_at=now()+interval '1 day' WHERE person_id=$1",
        };
        const sql = conditions[condition];
        const result = sql ? await admin.query(sql, [person]) :
          await admin.query('UPDATE person_compliance_profiles SET verified_source=$2 WHERE person_id=$1', [person, condition]);
        expect(result.rowCount).toBe(1);
      }
      const before = await facts(f.caseId, f.manager.accountId);
      const denied = await get(f);
      expect(denied.statusCode).toBe(404);
      expect(denied.json()).toEqual({ code: 'CONSENT_NOT_FOUND', message: 'Consent unavailable' });
      expect(await facts(f.caseId, f.manager.accountId)).toEqual(before);
    });
  }

  it('D4 excludes adult minor mode, null provenance and conflicting current profiles by constraint', async () => {
    const f = await realFixture('d4-check');
    const args = [f.manager.personId];
    await expect(admin.query('UPDATE person_compliance_profiles SET minor_mode=true WHERE person_id=$1', args))
      .rejects.toMatchObject({ code: '23514', constraint: 'pcp_minor_mode_matches_band' });
    await expect(admin.query('UPDATE person_compliance_profiles SET verified_source=NULL WHERE person_id=$1', args))
      .rejects.toMatchObject({ code: '23502', column: 'verified_source' });
    await expect(admin.query(`INSERT INTO person_compliance_profiles(person_id,age_band,minor_mode,verified_source,effective_at)
      VALUES ($1,'MINOR_14_17',true,'SELF_STATEMENT',now())`, args))
      .rejects.toMatchObject({ code: '23505', constraint: 'person_compliance_profiles_pkey' });
  });

  for (const decision of ['unselected', 'DECLINED']) {
    it('D4 saves one ordinary answer without dispatch when ' + decision, async () => {
      const f = await realFixture('d4-save');
      await seed(f);
      const view = (await get(f)).json();
      expect(view.canChoose).toBe(true);
      if (decision === 'DECLINED') expect((await post(f, choice(view, decision))).statusCode).toBe(201);
      await expectNoChoiceReference(f);
      const answer = await firstAnswer(f);
      const key = crypto.randomUUID();
      const before = await writes(f);
      const result = await submit(f, answer, key);
      expect(result.statusCode).toBe(201);
      expect(result.json()).toMatchObject({ persisted: true, state: 'FAILED', error_code: 'DIALOGUE_RUNTIME_UNAVAILABLE' });
      const after = await writes(f);
      for (const field of ['messages', 'audits', 'links', 'runs', 'receipts'] as const)
        expect(after[field] - before[field]).toBe(1);
      const replay = await submit(f, answer, key);
      expect(replay.statusCode).toBe(201);
      expect(replay.body === result.body).toBe(true);
      expect((await submit(f, answer)).statusCode).toBe(409);
      expect(await writes(f)).toEqual(after);
      const run = await admin.query(`SELECT task_name,task_binding,claim_token,attempt_count,
        reserved_at,started_at,reserved_estimated_cost,send_state FROM ai_runs WHERE id=$1 AND case_id=$2`,
        [result.json().run_id, f.caseId]);
      expect(run.rowCount).toBe(1);
      expect(Object.values(run.rows[0]).every(value => value === null)).toBe(true);
      expect((await facts(f.caseId, f.manager.accountId)).tasks).toBe(0);
    });
  }

  it('MD1 strictly separates discovery and returns no-store even on denial or unavailable storage', async () => {
    const f = await realFixture('discover');
    const { token } = f.manager;
    for (const extra of [
      '&view=OWN_A2001_DECISIONS',
      '&decisionId=' + crypto.randomUUID(),
      '&caseId=' + f.caseId,
      '&purpose=' + purpose,
      '&extra=1',
    ]) {
      const invalid = await discover(token, f.caseId, extra);
      expect(invalid.statusCode).toBe(400);
      expect(invalid.headers['cache-control']).toBe('no-store');
    }
    for (const params of [
      'view=OWN_A2001_DECISIONS',
      'view=ALL&purpose=' + purpose + '&caseId=' + f.caseId,
      'view=OWN_A2001_DECISIONS&purpose=UNKNOWN&caseId=' + f.caseId,
      'view=OWN_A2001_DECISIONS&purpose=' + purpose + '&caseId=x',
    ]) {
      const invalid = await http({ method: 'GET', url: '/api/v1/consents?' + params, headers: auth(token) });
      expect(invalid.statusCode).toBe(400);
    }
    const denied = await discover('invalid', f.caseId);
    expect(denied.statusCode).toBe(401);
    expect(denied.headers['cache-control']).toBe('no-store');
    const empty = await discover(token, f.caseId);
    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toEqual({ items: [] });
    expect(empty.headers['cache-control']).toBe('no-store');
    await admin.query('REVOKE SELECT ON consent_records FROM xsy_mp_consent');
    try {
      const failure = await discover(token, f.caseId);
      expect(failure.statusCode).toBe(500);
      expect(failure.json()).toEqual({ code: 'INTERNAL_ERROR', message: 'An internal error occurred' });
      expect(failure.headers['cache-control']).toBe('no-store');
    } finally {
      await admin.query('GRANT SELECT ON consent_records TO xsy_mp_consent');
    }
  });

  it('MD2 discovers complete original visit chains after an occupied slot with only a new session and case id', async () => {
    await verifyHistoryWithdrawal(false);
  });

  it('MD4 recovers and revokes an earlier grant after formal closure and fresh login', async () => {
    await verifyHistoryWithdrawal(true);
  });

  async function verifyHistoryWithdrawal(closeCase: boolean) {
    const f = await realFixture(closeCase ? 'closed' : 'history');
    await seed(f);
    for (const decision of ['DECLINED', 'GRANTED']) {
      expect((await post(f, choice((await get(f)).json(), decision))).statusCode).toBe(201);
    }
    expect((await submit(f, await firstAnswer(f))).statusCode).toBe(201);
    await realRespond(f, '01003', { state: 'KNOWN', selection: 'F' });
    await realRespond(f, '01003', { state: 'KNOWN', selection: 'A' });
    await seed(f);
    expect((await post(f, choice((await get(f)).json()))).statusCode).toBe(201);
    expect((await submit(f, await firstAnswer(f))).statusCode).toBe(201);
    const path = `/api/v1/cases/${f.caseId}`;
    if (closeCase) {
      const active = await http({ method: 'GET', url: path, headers: auth(f.manager.token) });
      expect(active.statusCode).toBe(200);
      const closed = await http({
        method: 'POST',
        url: path + '/close',
        headers: {
          ...auth(f.manager.token),
          'idempotency-key': crypto.randomUUID(),
          'if-match': `"case-v${active.json().version}"`,
        },
        payload: { reason: 'USER_WITHDREW' },
      });
      expect(closed.statusCode).toBe(200);
      expect(closed.json()).toMatchObject({ status: 'CLOSED', phase: 'CLOSED', caseId: f.caseId });
    }
    await admin.query('UPDATE accounts SET session_epoch=session_epoch+1 WHERE id=$1', [f.manager.accountId]);
    const fresh = await login(httpClient, sessionCodes.get(f)!);
    expect((await discover(f.manager.token, f.caseId)).statusCode).toBe(401);
    const signedIn = { manager: fresh, caseId: f.caseId };
    if (closeCase) {
      const listing = await http({ method: 'GET', url: '/api/v1/cases', headers: auth(fresh.token) });
      expect(listing.statusCode).toBe(200);
      expect(listing.json().items).toContainEqual(expect.objectContaining({ id: f.caseId, status: 'CLOSED' }));
      const history = await http({ method: 'GET', url: path, headers: auth(fresh.token) });
      expect(history.statusCode).toBe(200);
      expect(history.json()).toMatchObject({ status: 'CLOSED', primary: false, id: f.caseId });
    } else {
      expect((await get(signedIn)).statusCode).toBe(409);
    }
    const before = await facts(f.caseId, fresh.accountId);
    const result = await discover(fresh.token, f.caseId);
    expect(result.statusCode).toBe(200);
    const { items } = result.json();
    const expected = await admin.query(
      `SELECT case_id AS "caseId",model_case_version AS "caseVersion",
      model_node_id AS "nodeId",model_visit_id AS "visitId",model_question_version AS "questionVersion",
      model_package_version AS "scenePackageVersion",id AS "decisionId",version,decision,
      to_char(decided_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "decidedAt",
      notice_version AS "noticeVersion",policy_version AS "policyVersion",
      version=max(version) OVER (PARTITION BY model_visit_id) AS "isChainHead",false AS "revokedBySuccessor"
      FROM consent_records WHERE case_id=$1 ORDER BY model_visit_id,version`,
      [f.caseId],
    );
    expect(items).toHaveLength(3);
    expect(items).toEqual(expected.rows);
    const selected = items.find((r: { version: number }) => r.version === 2);
    expect(selected).toMatchObject({ decision: 'GRANTED', isChainHead: true });
    expect(selected.decidedAt).toMatch(/\.\d{6}Z$/);
    const detail = (await get(signedIn, selected.decisionId)).json();
    if (closeCase) expect(detail.canChoose).toBe(false);
    expect(detail.record).toMatchObject({
      decisionId: selected.decisionId,
      version: selected.version,
      decision: selected.decision,
      nodeId: selected.nodeId,
      visitId: selected.visitId,
      caseId: selected.caseId,
      caseVersion: selected.caseVersion,
      questionVersion: selected.questionVersion,
      scenePackageVersion: selected.scenePackageVersion,
      noticeVersion: selected.noticeVersion,
      policyVersion: selected.policyVersion,
      decidedAt: new Date(selected.decidedAt).toISOString(),
    });
    expect(detail).toMatchObject({
      canRevoke: true,
      effective: false,
      notice: { noticeText: 'synthetic notice' },
    });
    expect(await facts(f.caseId, fresh.accountId)).toEqual(before);
    const withdrawal = { purpose, caseId: signedIn.caseId, expectedVersion: detail.record.version };
    expect((await post(signedIn, withdrawal, crypto.randomUUID(), detail.record.decisionId)).statusCode).toBe(
      200,
    );
    const after = (await discover(fresh.token, f.caseId)).json().items;
    expect(after).toHaveLength(4);
    expect(after.filter((r: { visitId: string }) => r.visitId === selected.visitId)).toMatchObject([
      { decision: 'DECLINED', isChainHead: false, revokedBySuccessor: false },
      { decision: 'GRANTED', isChainHead: false, revokedBySuccessor: true },
      { decision: 'REVOKED', isChainHead: true, revokedBySuccessor: false },
    ]);
    expect(after.filter((r: { visitId: string }) => r.visitId !== selected.visitId)).toEqual(
      items.filter((r: { visitId: string }) => r.visitId !== selected.visitId),
    );
    expect(await facts(f.caseId, fresh.accountId)).toEqual({
      ...before,
      decisions: before.decisions + 1,
      audit: before.audit + 1,
      receipts: before.receipts + 1,
    });
    expect((await get(signedIn, selected.decisionId)).json()).toMatchObject({
      revoked: true, effective: false, canRevoke: false,
    });
    const remaining = items.find((r: { visitId: string }) => r.visitId !== selected.visitId);
    expect((await get(signedIn, remaining.decisionId)).json().canRevoke).toBe(true);
    const snapshot = await facts(f.caseId, fresh.accountId);
    await admin.query(
      "UPDATE person_compliance_profiles SET age_band='MINOR_14_17',minor_mode=true WHERE person_id=$1",
      [fresh.personId],
    );
    expect((await discover(fresh.token, f.caseId)).statusCode).toBe(404);
    expect((await get(signedIn, remaining.decisionId)).statusCode).toBe(404);
    const denied = await post(
      signedIn,
      { purpose, caseId: f.caseId, expectedVersion: remaining.version },
      crypto.randomUUID(),
      remaining.decisionId,
    );
    expect(denied.statusCode).toBe(404);
    expect(await facts(f.caseId, fresh.accountId)).toEqual(snapshot);
  }

  it('MD3 rejects stale withdrawal after replacement and rechecks shared-family authority on every read', async () => {
    const f = await realFixture('replace');
    const peer = await realFixture('second');
    await seed(f);
    await post(f, choice((await get(f)).json()));
    const { token } = f.manager;
    const [first] = (await discover(token, f.caseId)).json().items;
    expect((await discover(peer.manager.token, f.caseId)).statusCode).toBe(404);
    await admin.query('INSERT INTO family_members(family_id,person_id) VALUES($1,$2)', [
      f.familyId,
      peer.manager.personId,
    ]);
    expect((await discover(peer.manager.token, f.caseId)).statusCode).toBe(404);
    expect((await post(f, choice((await get(f)).json(), 'DECLINED'))).statusCode).toBe(201);
    expect((await get(f, first.decisionId)).json().canRevoke).toBe(false);
    expect((await post(f, choice((await get(f)).json()))).statusCode).toBe(201);
    const selected = (await discover(token, f.caseId))
      .json()
      .items.find((entry: { isChainHead: boolean }) => entry.isChainHead);
    expect((await get(f, selected.decisionId)).json().canRevoke).toBe(true);
    const revoke = () =>
      post(
        f,
        { purpose, caseId: f.caseId, expectedVersion: selected.version },
        crypto.randomUUID(),
        selected.decisionId,
      );
    expect((await post(f, choice((await get(f)).json()))).statusCode).toBe(201);
    expect((await revoke()).statusCode).toBe(409);
    const newest = (await discover(token, f.caseId))
      .json()
      .items.find((row: { isChainHead: boolean }) => row.isChainHead);
    expect((await get(f, newest.decisionId)).json().canRevoke).toBe(true);
    const before = await facts(f.caseId, f.manager.accountId);
    await admin.query(
      "UPDATE person_compliance_profiles SET age_band='MINOR_14_17',minor_mode=true WHERE person_id=$1",
      [f.manager.personId],
    );
    expect((await discover(token, f.caseId)).statusCode).toBe(404);
    expect((await get(f, newest.decisionId)).statusCode).toBe(404);
    expect(
      (
        await post(
          f,
          { purpose, caseId: f.caseId, expectedVersion: newest.version },
          crypto.randomUUID(),
          newest.decisionId,
        )
      ).statusCode,
    ).toBe(404);
    expect(await facts(f.caseId, f.manager.accountId)).toEqual(before);
  });
});
