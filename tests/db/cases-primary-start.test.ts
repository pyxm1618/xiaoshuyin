import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../apps/server/api/src/app.js';
import { createAdminPool } from '../setup/db.js';

type App = Awaited<ReturnType<typeof buildApp>>;
const start = { mode: 'START_PRIMARY' };

describe('W1 ordinary Case start (real PostgreSQL)', () => {
  let app: App;
  let device: App;
  let admin: ReturnType<typeof createAdminPool>;

  beforeAll(async () => {
    app = await buildApp();
    device = await buildApp();
    admin = createAdminPool();
  });

  afterAll(async () => {
    await Promise.all([app?.close(), device?.close(), admin?.end()]);
  });

  async function login() {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/wechat',
      payload: { code: `w1-${randomUUID()}` },
    });
    expect(response.statusCode).toBe(200);
    return response.json<{ accountId: string; sessionToken: string; person: { id: string } }>();
  }

  async function family() {
    const owner = await login();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/families',
      headers: { authorization: `Bearer ${owner.sessionToken}`, 'idempotency-key': randomUUID() },
      payload: {
        displayName: 'W1 test family',
        creator: { ageBand: 'ADULT', ageBandSource: 'SELF_STATEMENT' },
      },
    });
    expect(response.statusCode).toBe(201);
    return { owner, familyId: response.json<{ id: string }>().id };
  }

  function post(token: string, key: string, payload: Record<string, unknown> = start, client = app) {
    return client.inject({
      method: 'POST',
      url: '/api/v1/cases',
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': key },
      payload,
    });
  }

  async function writes(familyId: string) {
    const { rows } = await admin.query(
      `SELECT
         (SELECT count(*)::int FROM cases WHERE family_id = $1) AS cases,
         (SELECT count(*)::int FROM cases WHERE family_id = $1 AND is_primary AND status <> 'CLOSED') AS primaries,
         (SELECT count(*)::int FROM case_events WHERE family_id = $1 AND event_type = 'CASE_CREATED') AS events,
         (SELECT count(*)::int FROM business_audit_events WHERE family_id = $1 AND event_type = 'CASE_CREATED') AS audits,
         (SELECT count(*)::int FROM dialogue_messages WHERE family_id = $1) AS messages`,
      [familyId]
    );
    return rows[0];
  }

  it('serializes different keys across independent servers without creating a candidate or extra events', async () => {
    const { owner, familyId } = await family();
    // Reuse the current active credential. Signing in twice invalidates the
    // first epoch. Each app has its own pool and requests separate DB transactions.
    const results = await Promise.all([
      post(owner.sessionToken, randomUUID()),
      post(owner.sessionToken, randomUUID(), start, device),
    ]);
    expect(results.map(({ statusCode }) => statusCode).sort()).toEqual([200, 201]);
    expect(results[0].json()).toEqual(results[1].json());
    expect(results[0].json()).toMatchObject({ primary: true, status: 'OPEN', phase: 'INTAKE' });
    expect(await writes(familyId)).toEqual({ cases: 1, primaries: 1, events: 1, audits: 1, messages: 0 });
  });

  it('replays a committed start after a lost reply and rejects a cross-mode key reuse', async () => {
    const { owner, familyId } = await family();
    const key = randomUUID();
    const [first, second] = await Promise.all([
      post(owner.sessionToken, key),
      post(owner.sessionToken, key, start, device),
    ]);
    expect([first.statusCode, second.statusCode]).toEqual([201, 201]);
    expect(second.json()).toEqual(first.json());
    // Drop one result and retry using the same key from the other server.
    const retried = await post(owner.sessionToken, key, start, device);
    expect(retried.statusCode).toBe(201);
    expect(retried.json()).toEqual(first.json());
    const mismatch = await post(owner.sessionToken, key, {});
    expect(mismatch.statusCode).toBe(409);
    expect(mismatch.json()).toMatchObject({ code: 'IDEMPOTENCY_PAYLOAD_MISMATCH' });
    expect(await writes(familyId)).toEqual({ cases: 1, primaries: 1, events: 1, audits: 1, messages: 0 });
  });

  it('returns an existing primary and preserves legacy empty-body candidate creation', async () => {
    const { owner, familyId } = await family();
    const legacyKey = randomUUID();
    const primary = await post(owner.sessionToken, legacyKey, {});
    expect(primary.statusCode).toBe(201);
    const crossMode = await post(owner.sessionToken, legacyKey);
    expect(crossMode.statusCode).toBe(409);
    expect(crossMode.json()).toMatchObject({ code: 'IDEMPOTENCY_PAYLOAD_MISMATCH' });

    const key = randomUUID();
    const existing = await post(owner.sessionToken, key);
    expect(existing.statusCode).toBe(200);
    expect(existing.json()).toEqual(primary.json());
    const primaryId = primary.json<{ id: string }>().id;
    await admin.query('UPDATE cases SET version = version + 1 WHERE id = $1', [primaryId]);
    const replay = await post(owner.sessionToken, key, start, device);
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual({ ...existing.json(), version: 2 });

    const candidate = await post(owner.sessionToken, randomUUID(), {});
    expect(candidate.statusCode).toBe(201);
    expect(candidate.json()).toMatchObject({ primary: false });
    expect(await writes(familyId)).toEqual({ cases: 2, primaries: 1, events: 2, audits: 2, messages: 0 });
  });

  it('keeps authorized Case list reads and invalid ordinary starts free of business writes', async () => {
    const { owner, familyId } = await family();
    const headers = { authorization: `Bearer ${owner.sessionToken}` };
    const list = () => app.inject({ method: 'GET', url: '/api/v1/cases', headers });
    const empty = await list();
    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toEqual({ items: [] });
    const invalid = await post(owner.sessionToken, randomUUID(), { ...start, content: 'Not accepted' });
    expect(invalid.statusCode).toBe(422);
    expect(await writes(familyId)).toEqual({ cases: 0, primaries: 0, events: 0, audits: 0, messages: 0 });
    const created = await post(owner.sessionToken, randomUUID());
    expect(created.statusCode).toBe(201);
    const current = await list();
    expect(current.statusCode).toBe(200);
    expect(current.json()).toEqual({ items: [created.json()] });
    expect(await writes(familyId)).toEqual({ cases: 1, primaries: 1, events: 1, audits: 1, messages: 0 });
  });

  it('does not disclose whether a primary exists to a non-manager or reserve their key', async () => {
    const { owner, familyId } = await family();
    const member = await login();
    await admin.query('INSERT INTO family_members (family_id, person_id) VALUES ($1, $2)', [
      familyId, member.person.id,
    ]);
    const key = randomUUID();
    const without = await post(member.sessionToken, key);
    const primary = await post(owner.sessionToken, randomUUID());
    expect(primary.statusCode).toBe(201);
    const withPrimary = await post(member.sessionToken, key);
    expect(without.statusCode).toBe(403);
    expect(withPrimary.statusCode).toBe(403);
    expect(withPrimary.json()).toEqual(without.json());
    expect(withPrimary.json()).toEqual({ code: 'CASE_ACCESS_DENIED', message: 'Case access denied' });
    const reserved = await admin.query(
      "SELECT 1 FROM idempotency_keys WHERE actor_account_id = $1 AND command_type = 'CASE_CREATE'",
      [member.accountId]
    );
    expect(reserved.rowCount).toBe(0);
    expect(await writes(familyId)).toEqual({ cases: 1, primaries: 1, events: 1, audits: 1, messages: 0 });
  });

  it('returns recheck required after the primary switches without changing the historical intent', async () => {
    const { owner, familyId } = await family();
    const key = randomUUID();
    const primary = await post(owner.sessionToken, key);
    expect(primary.statusCode).toBe(201);
    const original = primary.json<{ id: string; version: number }>();
    const existingKey = randomUUID();
    const existing = await post(owner.sessionToken, existingKey);
    expect(existing.statusCode).toBe(200);
    const candidate = await post(owner.sessionToken, randomUUID(), {});
    const switched = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${candidate.json<{ id: string }>().id}/switch-primary`,
      headers: { authorization: `Bearer ${owner.sessionToken}`, 'idempotency-key': randomUUID() },
      payload: { reason: 'W1 replay test', expectedPrimaryCaseId: original.id, expectedPrimaryVersion: original.version },
    });
    expect(switched.statusCode).toBe(200);
    for (const oldKey of [key, existingKey]) {
      const stale = await post(owner.sessionToken, oldKey, start, device);
      expect(stale.statusCode).toBe(409);
      expect(stale.json()).toEqual({
        code: 'CASE_START_RECHECK_REQUIRED', message: 'Recheck the current primary Case',
      });
    }
    expect(await writes(familyId)).toEqual({ cases: 2, primaries: 1, events: 2, audits: 2, messages: 0 });
  });
});
