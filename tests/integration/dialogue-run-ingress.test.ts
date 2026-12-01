import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../apps/server/api/src/app.js';
import { auth, commandHeaders, createFamily, idemKey, loginWithLabel } from '../setup/api.js';
import { createAdminPool } from '../setup/db.js';

describe('Dialogue run admission through the authenticated Case message route', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let database: ReturnType<typeof createAdminPool>;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    database = createAdminPool();
  });

  afterAll(async () => {
    await app?.close();
    await database?.end();
  });

  it('commits one input and one run across concurrent retries and recovers only actor-scoped status', async () => {
    const actor = await loginWithLabel(app, 'dialogue-run-owner');
    const family = await createFamily(app, actor.token, 'dialogue-run');
    expect(family.statusCode).toBe(201);
    const createdCase = await app.inject({
      method: 'POST',
      url: '/api/v1/cases',
      headers: commandHeaders(actor.token, 'dialogue-run-case'),
      payload: {},
    });
    expect(createdCase.statusCode).toBe(201);
    const { id: caseId } = createdCase.json();
    const headers = { ...auth(actor.token), 'idempotency-key': idemKey('dialogue-run') };
    const url = `/api/v1/cases/${caseId}/messages`;
    const content = '我还想说说孩子使用手机的事。';
    const post = (message: string) => app.inject({
      method: 'POST',
      url,
      headers,
      payload: { mode: 'DIALOGUE', content: message },
    });

    const duplicates = await Promise.all([post(content), post(content)]);
    expect(duplicates.map((response) => response.statusCode)).toEqual([201, 201]);
    const receipt = duplicates[0].json();
    expect(duplicates[1].json()).toEqual(receipt);
    expect(receipt).toEqual({
      persisted: true,
      message_id: expect.any(String),
      run_id: expect.any(String),
      state: 'FAILED',
      error_code: 'DIALOGUE_RUNTIME_UNAVAILABLE',
    });
    expect((await post('不同的输入')).statusCode).toBe(409);

    const input = await database.query(
      'SELECT id, content, actor_account_id FROM dialogue_messages WHERE case_id = $1',
      [caseId]
    );
    expect(input.rows).toEqual([{ id: receipt.message_id, content, actor_account_id: actor.accountId }]);

    const statusUrl = `/api/v1/ai-runs/${receipt.run_id}`;
    expect(duplicates.map((response) => response.headers.location)).toEqual([statusUrl, statusUrl]);
    await app.close();
    app = await buildApp();
    await app.ready();
    const status = await app.inject({ url: statusUrl, headers: auth(actor.token) });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toEqual(receipt);
    const replay = await post(content);
    expect(replay.statusCode).toBe(201);
    expect(replay.headers.location).toBe(statusUrl);
    expect(replay.json()).toEqual(receipt);

    const stranger = await loginWithLabel(app, 'dialogue-run-stranger');
    expect((await createFamily(app, stranger.token, 'dialogue-run-stranger')).statusCode).toBe(201);
    const denied = await app.inject({ url: statusUrl, headers: auth(stranger.token) });
    expect(denied.statusCode).toBe(404);

    await database.query('UPDATE accounts SET session_epoch = session_epoch + 1 WHERE id = $1', [actor.accountId]);
    const revoked = await app.inject({ url: statusUrl, headers: auth(actor.token) });
    expect(revoked.statusCode).toBe(401);
    expect((await post(content)).statusCode).toBe(401);
  });
});
