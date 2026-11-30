import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../apps/server/api/src/app.js';
import { createAdminPool } from '../setup/db.js';

const explicit = { kind: 'CASE_SCOPED' };
const initial = (version: number, submission: { kind: string; startIdempotencyKey?: string } = explicit) => ({
  mode: 'INITIAL_PROBLEM_STATEMENT',
  content: '  我观察到孩子最近睡得较晚。  ',
  expectedCaseVersion: version,
  source: 'RELAYED_BY_SUBMITTER',
  submission,
});

describe('W2 initial problem statement and recovery on PostgreSQL', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let device: Awaited<ReturnType<typeof buildApp>>;
  const admin = createAdminPool();

  beforeAll(async () => {
    app = await buildApp();
    device = await buildApp();
  });

  afterAll(async () => {
    await Promise.all([app?.close(), device?.close(), admin.end()]);
  });

  async function manager(startMode = true) {
    const code = `w2-${randomUUID()}`;
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/wechat', payload: { code } });
    expect(login.statusCode).toBe(200);
    const actor = login.json<{ accountId: string; sessionToken: string; person: { id: string } }>();
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/families',
      headers: headers(actor.sessionToken),
      payload: { displayName: 'W2 test family', creator: { ageBand: 'ADULT', ageBandSource: 'SELF_STATEMENT' } },
    });
    expect(created.statusCode).toBe(201);
    const startKey = randomUUID();
    const kase = await app.inject({
      method: 'POST',
      url: '/api/v1/cases',
      headers: headers(actor.sessionToken, startKey),
      payload: startMode ? { mode: 'START_PRIMARY' } : {},
    });
    expect(kase.statusCode).toBe(201);
    return { actor, familyId: created.json<{ id: string }>().id, kase: kase.json<{ id: string; version: number }>(), startKey, code };
  }

  function headers(token: string, key: string = randomUUID()) {
    return { authorization: `Bearer ${token}`, 'idempotency-key': key };
  }

  function submit(token: string, caseId: string, key: string, payload: object, client = app) {
    return client.inject({ method: 'POST', url: `/api/v1/cases/${caseId}/messages`, headers: headers(token, key), payload });
  }

  function receipt(token: string, caseId: string, key: string) {
    return device.inject({ method: 'GET', url: `/api/v1/cases/${caseId}/messages/initial-statement-receipt`, headers: headers(token, key) });
  }

  async function counts(familyId: string, accountId: string) {
    const { rows } = await admin.query(
      `SELECT
         (SELECT count(*)::int FROM dialogue_messages WHERE family_id = $1) AS messages,
         (SELECT count(*)::int FROM business_audit_events WHERE family_id = $1 AND event_type = 'MESSAGE_RECORDED') AS audits,
         (SELECT count(*)::int FROM idempotency_keys WHERE actor_account_id = $2 AND command_type = 'CASE_MESSAGE_CREATE') AS outcomes`,
      [familyId, accountId]
    );
    return rows[0];
  }

  it('commits once from a verified W1 201, recovers after a discarded reply and rejects payload mismatch', async () => {
    const { actor, familyId, kase, startKey } = await manager();
    const key = randomUUID();
    const payload = initial(kase.version, { kind: 'W1_CREATED', startIdempotencyKey: startKey });
    const missing = await receipt(actor.sessionToken, kase.id, key);
    expect(missing.statusCode).toBe(200);
    expect(missing.json()).toEqual({ receipt: null });
    expect(await counts(familyId, actor.accountId)).toEqual({ messages: 0, audits: 0, outcomes: 0 });
    const results = await Promise.all([
      submit(actor.sessionToken, kase.id, key, payload),
      submit(actor.sessionToken, kase.id, key, payload, device),
    ]);
    expect(results.map(({ statusCode }) => statusCode)).toEqual([201, 201]);
    expect(results[0].json()).toEqual(results[1].json());
    const recovered = await receipt(actor.sessionToken, kase.id, key);
    expect(recovered.statusCode).toBe(200);
    expect(recovered.json()).toEqual({ receipt: results[0].json() });
    expect(Object.keys(recovered.json().receipt).sort()).toEqual(['caseId', 'id', 'recordedAt']);
    const mismatch = await submit(actor.sessionToken, kase.id, key, { ...payload, content: 'Other' });
    expect(mismatch.json()).toMatchObject({ code: 'IDEMPOTENCY_PAYLOAD_MISMATCH' });
    const changedStart = await submit(actor.sessionToken, kase.id, key, initial(kase.version, {
      kind: 'W1_CREATED', startIdempotencyKey: randomUUID(),
    }));
    expect(changedStart.statusCode).toBe(409);
    expect(changedStart.json()).toMatchObject({ code: 'IDEMPOTENCY_PAYLOAD_MISMATCH' });
    const { rows } = await admin.query(
      'SELECT actor_account_id, source_person_id, content, initial_statement_source, initial_statement_case_version FROM dialogue_messages WHERE id = $1',
      [results[0].json().id]
    );
    expect(rows[0]).toEqual({
      actor_account_id: actor.accountId,
      source_person_id: actor.person.id,
      content: payload.content,
      initial_statement_source: payload.source,
      initial_statement_case_version: kase.version,
    });
    expect(await counts(familyId, actor.accountId)).toEqual({ messages: 1, audits: 1, outcomes: 1 });
  });

  it('rejects W1 reuse-200, legacy-201, and fabricated creation claims, allowing refreshed explicit scope', async () => {
    const { actor, familyId, kase, startKey } = await manager(false);
    const lossKey = randomUUID();
    const loser = await device.inject({
      method: 'POST', url: '/api/v1/cases', headers: headers(actor.sessionToken, lossKey), payload: { mode: 'START_PRIMARY' },
    });
    expect(loser.statusCode).toBe(200);
    for (const falseStartKey of [startKey, lossKey, randomUUID()]) {
      const rejected = await submit(actor.sessionToken, kase.id, randomUUID(), initial(kase.version, { kind: 'W1_CREATED', startIdempotencyKey: falseStartKey }));
      expect(rejected.statusCode).toBe(409);
      expect(rejected.json()).toMatchObject({ code: 'INITIAL_STATEMENT_START_NOT_CREATED' });
    }
    const forged = await submit(actor.sessionToken, kase.id, randomUUID(), { ...initial(kase.version), startStatus: 201 });
    expect(forged.statusCode).toBe(422);
    expect(await counts(familyId, actor.accountId)).toEqual({ messages: 0, audits: 0, outcomes: 0 });
    expect((await submit(actor.sessionToken, kase.id, randomUUID(), { ...initial(kase.version), source: 'SELF_STATEMENT' })).statusCode).toBe(201);
  });

  it('serializes two explicit intentions for one Case and keeps ordinary messages compatible', async () => {
    const { actor, familyId, kase } = await manager();
    const oldKey = randomUUID();
    const old = await submit(actor.sessionToken, kase.id, oldKey, { content: 'Legacy' });
    expect(old.statusCode).toBe(201);
    const legacyReceipt = await receipt(actor.sessionToken, kase.id, oldKey);
    expect(legacyReceipt.statusCode).toBe(200);
    expect(legacyReceipt.json()).toEqual({ receipt: null });
    const keys = [randomUUID(), randomUUID()];
    const results = await Promise.all([
      submit(actor.sessionToken, kase.id, keys[0]!, initial(kase.version)),
      submit(actor.sessionToken, kase.id, keys[1]!, initial(kase.version), device),
    ]);
    expect(results.map(({ statusCode }) => statusCode).sort()).toEqual([201, 409]);
    const loser = results.findIndex(({ statusCode }) => statusCode === 409);
    expect(results[loser]!.json()).toMatchObject({ code: 'INITIAL_STATEMENT_ALREADY_RECORDED' });
    expect((await receipt(actor.sessionToken, kase.id, keys[loser]!)).json()).toEqual({ receipt: null });
    expect(await counts(familyId, actor.accountId)).toEqual({ messages: 2, audits: 2, outcomes: 2 });
  });

  it('does not replay stale, nonprimary, or unauthorized context and fails closed on corrupt receipts', async () => {
    const { actor, familyId, kase, code } = await manager();
    const key = randomUUID();
    const payload = initial(kase.version);
    const committed = await submit(actor.sessionToken, kase.id, key, payload);
    expect(committed.statusCode).toBe(201);

    const other = await manager();
    expect((await receipt(other.actor.sessionToken, kase.id, key)).statusCode).toBe(404);
    await admin.query(
      "UPDATE idempotency_keys SET response_body = '{}'::jsonb WHERE actor_account_id = $1 AND command_type = 'CASE_MESSAGE_CREATE' AND idempotency_key = $2",
      [actor.accountId, key]
    );
    expect((await receipt(actor.sessionToken, kase.id, key)).statusCode).toBe(500);
    expect((await submit(actor.sessionToken, kase.id, key, payload)).statusCode).toBe(500);
    await admin.query(
      "UPDATE idempotency_keys SET response_body = $3::jsonb WHERE actor_account_id = $1 AND command_type = 'CASE_MESSAGE_CREATE' AND idempotency_key = $2",
      [actor.accountId, key, JSON.stringify(committed.json())]
    );

    await admin.query('UPDATE cases SET version = version + 1 WHERE id = $1', [kase.id]);
    const stale = await submit(actor.sessionToken, kase.id, key, payload);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ code: 'INITIAL_STATEMENT_RECHECK_REQUIRED' });
    expect((await receipt(actor.sessionToken, kase.id, key)).json()).toEqual({ receipt: null });
    await app.inject({ method: 'POST', url: '/api/v1/auth/wechat', payload: { code } });
    expect((await receipt(actor.sessionToken, kase.id, key)).statusCode).toBe(401);
    expect(await counts(familyId, actor.accountId)).toEqual({ messages: 1, audits: 1, outcomes: 1 });
  });

  async function duringFamilyLock(
    familyId: string,
    start: () => ReturnType<typeof submit>,
    mutate: (holder: Awaited<ReturnType<typeof admin.connect>>) => Promise<void>
  ) {
    const holder = await admin.connect();
    let pending: PromiseLike<Awaited<ReturnType<typeof submit>>> | undefined;
    try {
      await holder.query('BEGIN');
      const { rows: [{ pid }] } = await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await holder.query('SELECT id FROM families WHERE id = $1 FOR UPDATE', [familyId]);
      pending = start().then((reply) => reply);
      const deadline = Date.now() + 4000;
      let blocked = false;
      while (!blocked && Date.now() < deadline) {
        const { rows } = await admin.query<{ blocked: boolean }>(
          `SELECT EXISTS (SELECT 1 FROM pg_stat_activity
                           WHERE $1::int = ANY(pg_blocking_pids(pid))
                             AND query LIKE 'SELECT id FROM families%FOR UPDATE') AS blocked`,
          [pid]
        );
        blocked = rows[0]!.blocked;
        if (!blocked) await wait(10);
      }
      expect(blocked).toBe(true);
      await mutate(holder);
      await holder.query('COMMIT');
      return await pending;
    } finally {
      try {
        await holder.query('ROLLBACK');
        await pending;
      } finally {
        holder.release();
      }
    }
  }

  it('rejects a pending statement when the primary changes while the request waits for Family', async () => {
    const { actor, familyId, kase } = await manager();
    const candidate = await app.inject({
      method: 'POST', url: '/api/v1/cases', headers: headers(actor.sessionToken), payload: {},
    });
    expect(candidate.statusCode).toBe(201);
    const nextId = candidate.json<{ id: string }>().id;
    const key = randomUUID();
    const pending = await duringFamilyLock(
      familyId,
      () => submit(actor.sessionToken, kase.id, key, initial(kase.version)),
      async (holder) => {
        await holder.query('UPDATE cases SET is_primary = false, version = version + 1 WHERE id = $1', [kase.id]);
        await holder.query('UPDATE cases SET is_primary = true, version = version + 1 WHERE id = $1', [nextId]);
      }
    );
    expect(pending.statusCode).toBe(409);
    expect(pending.json().code).toBe('INITIAL_STATEMENT_RECHECK_REQUIRED');
    expect((await receipt(actor.sessionToken, kase.id, key)).json()).toEqual({ receipt: null });
    expect(await counts(familyId, actor.accountId)).toEqual({ messages: 0, audits: 0, outcomes: 0 });
  });

  it('rejects a pending statement when its account is disabled during the Family wait', async () => {
    const { actor, familyId, kase } = await manager();
    const key = randomUUID();
    const pending = await duringFamilyLock(
      familyId,
      () => submit(actor.sessionToken, kase.id, key, initial(kase.version)),
      async (holder) => {
        await holder.query("UPDATE accounts SET status = 'DISABLED' WHERE id = $1", [actor.accountId]);
      }
    );
    expect(pending.statusCode).toBe(401);
    expect(pending.json().code).toBe('UNAUTHENTICATED');
    expect((await receipt(actor.sessionToken, kase.id, key)).statusCode).toBe(401);
    expect(await counts(familyId, actor.accountId)).toEqual({ messages: 0, audits: 0, outcomes: 0 });
  });

  it('rejects a pending statement after logout rotates the session during the Family wait', async () => {
    const { actor, familyId, kase, code } = await manager();
    const key = randomUUID();
    const payload = initial(kase.version);
    const pending = await duringFamilyLock(
      familyId,
      () => submit(actor.sessionToken, kase.id, key, payload),
      async () => {
        const logout = await device.inject({
          method: 'POST', url: '/api/v1/auth/logout', headers: headers(actor.sessionToken),
        });
        expect(logout.statusCode).toBe(204);
      }
    );
    expect(pending.statusCode).toBe(401);
    expect(pending.json().code).toBe('UNAUTHENTICATED');
    expect(await counts(familyId, actor.accountId)).toEqual({ messages: 0, audits: 0, outcomes: 0 });

    const reauth = await device.inject({ method: 'POST', url: '/api/v1/auth/wechat', payload: { code } });
    expect(reauth.statusCode).toBe(200);
    const { sessionToken } = reauth.json<{ sessionToken: string }>();
    const committed = await submit(sessionToken, kase.id, key, payload);
    expect(committed.statusCode).toBe(201);

    const renewed = await device.inject({ method: 'POST', url: '/api/v1/auth/wechat', payload: { code } });
    expect(renewed.statusCode).toBe(200);
    const freshToken = renewed.json<{ sessionToken: string }>().sessionToken;
    const replayed = await submit(freshToken, kase.id, key, payload);
    expect(replayed.statusCode).toBe(201);
    expect(replayed.json()).toEqual(committed.json());
    expect((await receipt(freshToken, kase.id, key)).json()).toEqual({ receipt: committed.json() });
    expect(await counts(familyId, actor.accountId)).toEqual({ messages: 1, audits: 1, outcomes: 1 });
  });

  it('enforces the provenance pair, legal values and case uniqueness in PostgreSQL', async () => {
    const { actor, familyId, kase } = await manager();
    const insert = (source: string | null, version: number | null) => admin.query(
      `INSERT INTO dialogue_messages
         (family_id, case_id, actor_account_id, source_person_id, content,
          initial_statement_source, initial_statement_case_version)
       VALUES ($1, $2, $3, $4, 'constraint probe', $5, $6)
       RETURNING initial_statement_source, initial_statement_case_version`,
      [familyId, kase.id, actor.accountId, actor.person.id, source, version]
    );
    for (const [source, version] of [
      ['SELF_STATEMENT', null], [null, 1], ['INVALID', 1], ['RELAYED_BY_SUBMITTER', 0],
    ] as const) {
      await expect(insert(source, version)).rejects.toMatchObject({
        code: '23514', constraint: 'dialogue_messages_initial_statement_provenance_check',
      });
    }
    expect((await insert(null, null)).rows[0]).toEqual({
      initial_statement_source: null,
      initial_statement_case_version: null,
    });
    expect((await insert('SELF_STATEMENT', kase.version)).rowCount).toBe(1);
    await expect(insert('RELAYED_BY_SUBMITTER', kase.version)).rejects.toMatchObject({
      code: '23505', constraint: 'dialogue_messages_initial_statement_per_case',
    });
  });

});
