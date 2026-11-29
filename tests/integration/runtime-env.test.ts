/**
 * F1: production startup boundary.
 *
 * Production MUST fail fast when a required secret is missing/short and MUST
 * never select the fake WeChat provider. Test / approved local Stage A may use
 * the deterministic fake provider.
 */

import { Writable } from 'node:stream';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { buildApp } from '../../apps/server/api/src/app.js';
import { createAdminPool } from '../setup/db.js';

const FULL_ENV: NodeJS.ProcessEnv = {
  DATABASE_URL: process.env['DATABASE_URL'],
  SESSION_SECRET: 'a'.repeat(32),
  EVIDENCE_HASH_PEPPER: 'b'.repeat(32),
  WECHAT_APP_ID: 'wx-test-app-id',
  WECHAT_APP_SECRET: 'wx-test-app-secret',
  IDENTITY_BINDING_SECRET: 'test-identity-binding-secret-fixture-32chars',
  IDENTITY_BINDING_CONTEXT_TTL_SECONDS: '600',
  IDENTITY_BINDING_ATTEMPT_TTL_SECONDS: '900',
  IDENTITY_BINDING_PAIRING_TTL_SECONDS: '300',
  PARTICIPATION_INVITE_TTL_SECONDS: '86400',
  PARTICIPATION_INVITE_TOKEN_SECRET: 'p'.repeat(32),
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Production runtime env boundary (F1)', () => {
  it('production + missing SESSION_SECRET → startup fails', async () => {
    const { SESSION_SECRET: _omit, ...env } = FULL_ENV;
    await expect(
      buildApp({ env: { ...env, NODE_ENV: 'production' } })
    ).rejects.toThrow(/SESSION_SECRET/);
  });

  it('production + short SESSION_SECRET → startup fails', async () => {
    await expect(
      buildApp({
        env: { ...FULL_ENV, NODE_ENV: 'production', SESSION_SECRET: 'short' },
      })
    ).rejects.toThrow(/SESSION_SECRET/);
  });

  it('unset NODE_ENV + missing SESSION_SECRET → startup fails (fail-closed)', async () => {
    const { SESSION_SECRET: _omit, ...env } = FULL_ENV;
    await expect(buildApp({ env })).rejects.toThrow(/SESSION_SECRET/);
  });

  it.each(['WECHAT_APP_ID', 'WECHAT_APP_SECRET'])('production + blank %s → startup fails', async (key) => {
    let startupError: unknown;
    try {
      const app = await buildApp({
        env: { ...FULL_ENV, NODE_ENV: 'production', [key]: ' \t\n' },
      });
      await app.close();
    } catch (error) {
      startupError = error;
    }
    expect(startupError).toBeInstanceOf(Error);
    expect(String(startupError)).toContain(key);
  });

  it('participation invite secret uses UTF-8 byte length at the real runtime boundary', async () => {
    const multibyte = '密'.repeat(11); // 33 UTF-8 bytes, only 11 JS characters.
    const app = await buildApp({
      env: {
        ...FULL_ENV,
        NODE_ENV: 'test',
        PARTICIPATION_INVITE_TOKEN_SECRET: multibyte,
      },
    });
    try {
      await app.ready();
    } finally {
      await app.close();
    }
  });

  it('participation TTL runtime accepts the same integer-like coercion as env schema', async () => {
    const app = await buildApp({
      env: {
        ...FULL_ENV,
        NODE_ENV: 'test',
        PARTICIPATION_INVITE_TTL_SECONDS: '1e3',
      },
    });
    try {
      await app.ready();
    } finally {
      await app.close();
    }
  });

  it.each([
    { failure: 'network', status: 503, errorCode: 'DEPENDENCY_UNAVAILABLE' },
    { failure: 'rejected code', status: 401, errorCode: 'WECHAT_AUTH_FAILED' },
  ])('production + full env → $failure fails closed without identity writes or secret leakage', async ({ failure, status, errorCode }) => {
    const code = `f1-private-code-${crypto.randomUUID()}`;
    const upstreamDetail = `private-upstream-error https://api.weixin.qq.com/sns/jscode2session?secret=${FULL_ENV['WECHAT_APP_SECRET']}&js_code=${code}`;
    const fetch = vi.fn<typeof globalThis.fetch>();
    if (failure === 'network') fetch.mockRejectedValue(new Error(upstreamDetail));
    else fetch.mockResolvedValue(Response.json({ errcode: 40029, errmsg: upstreamDetail }));
    vi.stubGlobal('fetch', fetch);
    const logs: string[] = [];
    const loggerStream = new Writable({
      write(chunk, _encoding, callback) {
        logs.push(String(chunk));
        callback();
      },
    });
    const app = await buildApp({
      env: { ...FULL_ENV, NODE_ENV: 'production', LOG_LEVEL: 'info' },
      loggerStream,
    });
    const admin = createAdminPool();
    try {
      await app.ready();
      const before = await admin.query(
        'SELECT (SELECT count(*) FROM accounts) AS accounts, (SELECT count(*) FROM persons) AS persons'
      );
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/wechat',
        payload: { code },
      });
      expect(res.statusCode).toBe(status);
      expect(res.json().code).toBe(errorCode);
      expect(res.json().sessionToken).toBeUndefined();
      expect(res.json().accountId).toBeUndefined();
      expect(res.json().person).toBeUndefined();
      expect(fetch).toHaveBeenCalledTimes(1);
      const after = await admin.query(
        'SELECT (SELECT count(*) FROM accounts) AS accounts, (SELECT count(*) FROM persons) AS persons'
      );
      expect(after.rows).toEqual(before.rows);
      const exposed = res.body + logs.join('\n');
      for (const secret of [code, FULL_ENV['WECHAT_APP_ID']!, FULL_ENV['WECHAT_APP_SECRET']!, 'private-upstream-error', 'api.weixin.qq.com']) {
        expect(exposed).not.toContain(secret);
      }
    } finally {
      await app.close();
      await admin.end();
    }
  });

  it('production exchanges fresh codes and reuses the existing Account and Person for the same validated openid', async () => {
    const openid = `f1-real-openid-${crypto.randomUUID()}`;
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json({
      openid,
      session_key: 'private-session-key',
      unionid: 'private-unionid',
    }));
    vi.stubGlobal('fetch', fetch);
    const app = await buildApp({ env: { ...FULL_ENV, NODE_ENV: 'production' } });
    const admin = createAdminPool();
    try {
      await app.ready();
      const first = await app.inject({ method: 'POST', url: '/api/v1/auth/wechat', payload: { code: 'fresh-code-one' } });
      const second = await app.inject({ method: 'POST', url: '/api/v1/auth/wechat', payload: { code: 'fresh-code-two' } });
      expect(first.statusCode).toBe(200);
      expect(second.statusCode).toBe(200);
      expect(second.json().accountId).toBe(first.json().accountId);
      expect(second.json().person.id).toBe(first.json().person.id);
      expect(first.json().sessionToken).toBeDefined();
      expect(second.json().sessionToken).toBeDefined();
      expect(fetch).toHaveBeenCalledTimes(2);
      const identities = await admin.query(
        `SELECT (SELECT count(*)::int FROM accounts WHERE wechat_openid = $1) AS accounts,
                (SELECT count(*)::int FROM persons WHERE account_id = $2) AS persons`,
        [openid, first.json().accountId]
      );
      expect(identities.rows[0]).toEqual({ accounts: 1, persons: 1 });
      for (const secret of [openid, 'private-session-key', 'private-unionid']) {
        expect(first.body + second.body).not.toContain(secret);
      }
    } finally {
      await app.close();
      await admin.end();
    }
  });

  it('test environment may explicitly use the fake provider', async () => {
    const app = await buildApp({ env: { ...FULL_ENV, NODE_ENV: 'test' } });
    try {
      await app.ready();
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/wechat',
        payload: { code: `f1_fake_${Date.now()}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().sessionToken).toBeDefined();
    } finally {
      await app.close();
    }
  });
});
