import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import type { FastifyRequest } from 'fastify';
import pg from 'pg';
import { expect, it, vi } from 'vitest';
import { signToken } from '../../apps/server/api/src/auth/session-token.js';
import { createAuthenticate, registerAuthPlugin } from '../../apps/server/api/src/plugins/auth.js';
import { registerAuthRoutes } from '../../apps/server/api/src/routes/auth.js';

const requireApi = createRequire(new URL('../../apps/server/api/package.json', import.meta.url));
const Fastify = requireApi('fastify') as typeof import('fastify').default;

const accountId = '11111111-1111-4111-8111-111111111111';
const personId = '22222222-2222-4222-8222-222222222222';
const sessionSecret = 'auth-lifecycle-test-secret';

type Entry = 'authenticate' | 'login';

function authFixture() {
  const client = Object.assign(new EventEmitter(), {
    query: vi.fn(async (sql: string) => ordinaryQuery(sql)),
    release: vi.fn(),
  });
  const pool = { connect: vi.fn().mockResolvedValue(client) } as unknown as pg.Pool;
  const token = signToken({ accountId, epoch: 0, exp: Math.floor(Date.now() / 1000) + 60 }, sessionSecret);
  const request = { actor: null, headers: { authorization: `Bearer ${token}` } } as unknown as FastifyRequest;

  return {
    client,
    request,
    async run(entry: Entry) {
      if (entry === 'authenticate') return createAuthenticate(pool, sessionSecret)(request);

      const app = Fastify();
      registerAuthRoutes(app, pool, { code2session: async () => ({ openid: 'test-openid' }) }, sessionSecret);
      let routeError: unknown;
      app.setErrorHandler((error, _request, reply) => {
        routeError = error;
        reply.code(500).send();
      });
      try {
        const response = await app.inject({
          method: 'POST',
          url: '/api/v1/auth/wechat',
          payload: { code: 'test-code' },
        });
        if (routeError) throw routeError;
        expect(response.statusCode).toBe(200);
        return response.json();
      } finally {
        await app.close();
      }
    },
  };
}

function ordinaryQuery(sql: string) {
  if (sql.startsWith('SELECT id, session_epoch, status FROM accounts') || sql.startsWith('INSERT INTO accounts')) {
    return { rows: [{ id: accountId, status: 'ACTIVE', session_epoch: 0 }] };
  }
  if (sql.startsWith('SELECT id FROM persons') || sql.startsWith('INSERT INTO persons')) {
    return { rows: [{ id: personId, created_at: new Date('2026-01-01T00:00:00Z') }] };
  }
  return { rows: [] };
}

it.each<Entry>(['authenticate', 'login'])('%s discards a client that signals a checkout error', async (entry) => {
  const { client, run, request } = authFixture();
  const firstFailure = new Error('query interrupted by client error');
  client.query.mockImplementation(async (sql) => {
    if (sql === 'BEGIN') {
      // Check lifecycle ownership before emitting. A missing listener fails
      // this test without throwing an unhandled process-level error.
      expect(client.listenerCount('error')).toBe(1);
      client.emit('error', new Error('connection failed'));
      throw firstFailure;
    }
    return ordinaryQuery(sql);
  });

  await expect(run(entry)).rejects.toBe(firstFailure);
  expect(request.actor).toBeNull();
  expect(client.release).toHaveBeenCalledExactlyOnceWith(true);
  expect(client.listenerCount('error')).toBe(0);
});

it.each<Entry>(['authenticate', 'login'])('%s preserves the first failure when rollback fails', async (entry) => {
  const { client, run } = authFixture();
  const firstFailure = new Error('initial query failure');
  client.query.mockRejectedValueOnce(firstFailure).mockRejectedValueOnce(new Error('rollback failed'));

  await expect(run(entry)).rejects.toBe(firstFailure);
  expect(client.query.mock.calls.map(([sql]) => sql)).toEqual(['BEGIN', 'ROLLBACK']);
  expect(client.release).toHaveBeenCalledExactlyOnceWith(true);
});

it.each<Entry>(['authenticate', 'login'])('%s withholds the session result when commit fails', async (entry) => {
  const { client, request, run } = authFixture();
  const commitFailure = new Error('commit failed');
  client.query.mockImplementation(async (sql) => {
    if (sql === 'COMMIT') throw commitFailure;
    return ordinaryQuery(sql);
  });

  await expect(run(entry)).rejects.toBe(commitFailure);
  expect(request.actor).toBeNull();
  expect(client.query).toHaveBeenLastCalledWith('ROLLBACK');
  expect(client.release).toHaveBeenCalledTimes(1);
  expect(client.release.mock.calls[0]?.[0]).toBeFalsy();
});

it.each<Entry>(['authenticate', 'login'])('%s commits and releases the healthy client once', async (entry) => {
  const { client, request, run } = authFixture();
  const login = await run(entry);

  if (entry === 'authenticate') {
    expect(request.actor).toEqual({ accountId, personId });
  } else {
    expect(login).toMatchObject({ accountId, person: { id: personId }, sessionToken: expect.any(String) });
  }
  expect(client.query).toHaveBeenLastCalledWith('COMMIT');
  expect(client.release).toHaveBeenCalledTimes(1);
  expect(client.release.mock.calls[0]?.[0]).toBeFalsy();
  expect(client.listenerCount('error')).toBe(0);
});

it('reuses a PostgreSQL connection without carrying identity context across requests', async () => {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const app = Fastify();
  registerAuthPlugin(app, pool, sessionSecret);
  registerAuthRoutes(app, pool, { code2session: async (code) => ({ openid: code }) }, sessionSecret);
  app.get('/actor', async (request) => request.actor);

  async function expectIdleConnection(backendPid: number) {
    const { rows: [idle] } = await pool.query(`
      SELECT pg_backend_pid() AS pid,
             nullif(current_setting('app.account_id', true), '') AS account_id,
             nullif(current_setting('app.purpose', true), '') AS purpose,
             nullif(current_setting('app.account_openid', true), '') AS openid
    `);
    expect(idle).toEqual({ pid: backendPid, account_id: null, purpose: null, openid: null });
  }

  try {
    const root = await app.listen({ host: '127.0.0.1', port: 0 });
    const { rows: [connection] } = await pool.query(`
      SELECT pg_backend_pid() AS pid, current_user AS role, rolsuper, rolbypassrls
      FROM pg_roles WHERE rolname = current_user
    `);
    expect(connection).toMatchObject({ role: 'xiaoshuyin_app', rolsuper: false, rolbypassrls: false });

    const login = await fetch(`${root}/api/v1/auth/wechat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: `auth-lifecycle-${crypto.randomUUID()}` }),
    });
    expect(login.status).toBe(200);
    const identity = await login.json();
    await expectIdleConnection(connection.pid);

    const actor = await fetch(`${root}/actor`, {
      headers: { authorization: `Bearer ${identity.sessionToken}` },
    });
    expect(actor.status).toBe(200);
    expect(await actor.json()).toEqual({ accountId: identity.accountId, personId: identity.person.id });
    await expectIdleConnection(connection.pid);
  } finally {
    try {
      await app.close();
    } finally {
      await pool.end();
    }
  }
});
