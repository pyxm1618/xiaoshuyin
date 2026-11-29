import { afterEach, describe, expect, it, vi } from 'vitest';
import { RealWechatProvider } from '../../apps/server/api/src/auth/wechat-provider.js';
import {
  createWechatProvider,
  loadRuntimeConfig,
} from '../../apps/server/api/src/runtime-env.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const APP_ID = 'app-id-private-fixture';
const APP_SECRET = 'app-secret-private-fixture';
const CODE = 'fresh-code-private-fixture';
const SESSION_KEY = 'session-key-private-fixture';
const UNION_ID = 'union-id-private-fixture';
const UPSTREAM_DETAIL = 'upstream-error-private-fixture';
const SUCCESS = { openid: 'validated-openid', session_key: SESSION_KEY, unionid: UNION_ID };

function realProvider(fetch: typeof globalThis.fetch, timeoutMs?: number) {
  // Keep even a regressed implementation from making a live request.
  vi.stubGlobal('fetch', fetch);
  return new RealWechatProvider({
    appId: APP_ID,
    appSecret: APP_SECRET,
    fetch,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
}

async function expectSanitizedFailure(
  exchange: Promise<{ openid: string }>,
  statusCode = 503,
  code = 'DEPENDENCY_UNAVAILABLE'
) {
  const error: unknown = await exchange.then(() => undefined, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(Error);
  expect(error).toMatchObject({ statusCode, code });
  expect(error).not.toHaveProperty('cause');
  expect(error).not.toHaveProperty('response');
  expect(error).not.toHaveProperty('url');
  const exposed = `${String(error)} ${JSON.stringify(error)} ${(error as Error).stack}`;
  for (const secret of [APP_ID, APP_SECRET, CODE, SESSION_KEY, UNION_ID, UPSTREAM_DETAIL]) {
    expect(exposed).not.toContain(secret);
  }
  expect(exposed).not.toContain('https://api.weixin.qq.com');
}

describe('WeChat provider production composition', () => {
  it.each([undefined, 0])('exchanges a fresh code and returns only openid (errcode %s)', async (errcode) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      Response.json({
        openid: 'validated-openid',
        session_key: 'upstream-session-key-fixture',
        unionid: 'upstream-unionid-fixture',
        ...(errcode === undefined ? {} : { errcode }),
      })
    );
    vi.stubGlobal('fetch', fetch);
    const provider = createWechatProvider({
      ...loadRuntimeConfig(),
      mode: 'production',
      wechatAppId: 'wx+app&1',
      wechatAppSecret: 'secret?&=/+%#',
    });

    await expect(provider.code2session('fresh code+&?=/#')).resolves.toEqual({
      openid: 'validated-openid',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [input, options] = fetch.mock.calls[0]!;
    expect(String(input)).toBe(
      'https://api.weixin.qq.com/sns/jscode2session?appid=wx%2Bapp%261&secret=secret%3F%26%3D%2F%2B%25%23&js_code=fresh+code%2B%26%3F%3D%2F%23&grant_type=authorization_code'
    );
    expect(options).toMatchObject({ method: 'GET', redirect: 'error' });
    expect(options?.signal).toBeInstanceOf(AbortSignal);
    expect(options?.body).toBeUndefined();
  });

  it.each(['test', 'development'] as const)('retains the explicit %s fake without a network exchange', async (mode) => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal('fetch', fetch);
    const provider = createWechatProvider({ ...loadRuntimeConfig(), mode });

    await expect(provider.code2session('fixture-code')).resolves.toEqual({
      openid: 'fake_fixture-code',
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('Real WeChat upstream validation and redaction', () => {
  it('uses only the injected server fetch dependency when supplied', async () => {
    const ambientFetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error('ambient fetch must not run'));
    const injectedFetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(SUCCESS));
    vi.stubGlobal('fetch', ambientFetch);
    const provider = new RealWechatProvider({ appId: APP_ID, appSecret: APP_SECRET, fetch: injectedFetch });

    await expect(provider.code2session(CODE)).resolves.toEqual({ openid: 'validated-openid' });
    expect(injectedFetch).toHaveBeenCalledTimes(1);
    expect(ambientFetch).not.toHaveBeenCalled();
  });

  it.each([40029, 40163, 40226])('maps rejected code %i to a redacted 401 without retry', async (errcode) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      ...SUCCESS,
      errcode,
      errmsg: `${UPSTREAM_DETAIL} ${CODE} ${APP_SECRET}`,
    }));

    await expectSanitizedFailure(realProvider(fetch).code2session(CODE), 401, 'WECHAT_AUTH_FAILED');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([-1, 40013, 40125, 45011, 999999])('maps other upstream error %i to a redacted 503 without retry', async (errcode) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      ...SUCCESS,
      errcode,
      errmsg: `${UPSTREAM_DETAIL} ${CODE} ${APP_SECRET}`,
    }));

    await expectSanitizedFailure(realProvider(fetch).code2session(CODE));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['null', null],
    ['array', [SUCCESS]],
    ['string', 'upstream-error-private-fixture'],
    ['number', 42],
    ['boolean', true],
    ['missing openid', { session_key: SESSION_KEY }],
    ['empty openid', { ...SUCCESS, openid: '' }],
    ['blank openid', { ...SUCCESS, openid: ' \n\t' }],
    ['non-string openid', { ...SUCCESS, openid: 42 }],
    ['missing session key', { openid: 'validated-openid' }],
    ['empty session key', { ...SUCCESS, session_key: '' }],
    ['blank session key', { ...SUCCESS, session_key: ' \n\t' }],
    ['non-string session key', { ...SUCCESS, session_key: false }],
    ['string error code', { ...SUCCESS, errcode: '0' }],
    ['null error code', { ...SUCCESS, errcode: null }],
    ['boolean error code', { ...SUCCESS, errcode: false }],
    ['fractional error code', { ...SUCCESS, errcode: 0.5 }],
  ])('rejects a malformed success payload: %s', async (_label, body) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(body));
    await expectSanitizedFailure(realProvider(fetch).code2session(CODE));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('redacts malformed JSON including the response text', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(`{"openid":"${UPSTREAM_DETAIL}","session_key":"${SESSION_KEY}"`)
    );
    await expectSanitizedFailure(realProvider(fetch).code2session(CODE));
  });

  it.each([300, 301, 302, 307, 400, 401, 500])('rejects HTTP %i even if the body claims successful authentication', async (status) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(SUCCESS, {
      status,
      headers: { location: 'https://untrusted.example/credential-capture' },
    }));
    await expectSanitizedFailure(realProvider(fetch).code2session(CODE));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[1]?.redirect).toBe('error');
  });

  it('rejects a response that has already followed a redirect', async () => {
    const response = Response.json(SUCCESS);
    Object.defineProperty(response, 'redirected', { value: true });
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response);
    await expectSanitizedFailure(realProvider(fetch).code2session(CODE));
  });

  it('rejects a successful HTTP status with no response body', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status: 204 }));
    await expectSanitizedFailure(realProvider(fetch).code2session(CODE));
  });

  it('redacts a network exception and its cause, even when it imitates a public auth error', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(Object.assign(
      new Error(`https://api.weixin.qq.com/sns/jscode2session?secret=${APP_SECRET}&js_code=${CODE}`, {
        cause: new Error(UPSTREAM_DETAIL),
      }),
      { statusCode: 401, code: 'WECHAT_AUTH_FAILED', response: SUCCESS }
    ));
    await expectSanitizedFailure(realProvider(fetch).code2session(CODE));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('redacts stream failures instead of propagating an upstream body error', async () => {
    const response = new Response(new ReadableStream({
      pull(controller) {
        controller.error(new Error(`${UPSTREAM_DETAIL} ${SESSION_KEY}`));
      },
    }));
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response);
    await expectSanitizedFailure(realProvider(fetch).code2session(CODE));
  });

  it.each(['', ' \t\n'])('rejects a blank code before making an upstream request (%j)', async (code) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(SUCCESS));
    await expectSanitizedFailure(realProvider(fetch).code2session(code), 401, 'WECHAT_AUTH_FAILED');
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    { appId: '', appSecret: APP_SECRET },
    { appId: ' \t', appSecret: APP_SECRET },
    { appId: APP_ID, appSecret: '' },
    { appId: APP_ID, appSecret: ' \t' },
  ])('rejects blank credentials before making an upstream request', async (credentials) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(SUCCESS));
    vi.stubGlobal('fetch', fetch);
    const provider = new RealWechatProvider({ ...credentials, fetch });
    await expectSanitizedFailure(provider.code2session(CODE));
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, 2147483648])('rejects an unbounded or invalid timeout (%s) before a request', async (timeoutMs) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(SUCCESS));
    await expectSanitizedFailure(realProvider(fetch, timeoutMs).code2session(CODE));
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('Real WeChat response byte bound', () => {
  function paddedBody(byteLength: number) {
    const prefix = '{"openid":"validated-openid","session_key":"key","padding":"';
    const suffix = '"}';
    return prefix + ' '.repeat(byteLength - Buffer.byteLength(prefix + suffix)) + suffix;
  }

  it('accepts a valid response exactly at the 16,384 byte limit', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(paddedBody(16384)));
    await expect(realProvider(fetch).code2session(CODE)).resolves.toEqual({ openid: 'validated-openid' });
  });

  it('rejects a valid response one byte above the limit despite a smaller declared length', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(paddedBody(16385), { headers: { 'content-length': '1' } })
    );
    await expectSanitizedFailure(realProvider(fetch).code2session(CODE));
  });

  it('counts UTF-8 bytes rather than JavaScript string length', async () => {
    const body = JSON.stringify({ ...SUCCESS, padding: '密'.repeat(6000) });
    expect(body.length).toBeLessThan(16384);
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(body));
    await expectSanitizedFailure(realProvider(fetch).code2session(CODE));
  });

  it('aborts and cancels an oversized chunked response before draining later chunks', async () => {
    const cancel = vi.fn();
    let pulls = 0;
    const response = new Response(new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls === 1) controller.enqueue(new TextEncoder().encode(paddedBody(16385)));
        else if (pulls === 2) controller.enqueue(new TextEncoder().encode(' '));
        else controller.close();
      },
      cancel,
    }));
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response);

    await expectSanitizedFailure(realProvider(fetch).code2session(CODE));
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(pulls).toBeLessThan(3);
  });
});

describe('Real WeChat end-to-end deadline', () => {
  it.each([undefined, 25])('bounds stalled headers using the %s timeout and aborts once without retry', async (timeoutMs) => {
    vi.useFakeTimers();
    // This fetch deliberately ignores AbortSignal: the call still must settle.
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(() => new Promise<Response>(() => {}));
    const provider = realProvider(fetch, timeoutMs);
    const exchange = provider.code2session(CODE);
    let settled: unknown = 'pending';
    void exchange.then((value) => { settled = value; }, (error: unknown) => { settled = error; });

    await vi.advanceTimersByTimeAsync((timeoutMs ?? 5000) - 1);
    expect(settled).toBe('pending');
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toMatchObject({ statusCode: 503, code: 'DEPENDENCY_UNAVAILABLE' });
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    await expectSanitizedFailure(exchange);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps one deadline through headers and a stalled partial body, without awaiting cancellation', async () => {
    vi.useFakeTimers();
    const cancel = vi.fn(() => new Promise<void>(() => {}));
    const response = new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"openid":"partial-private-fixture"'));
      },
      cancel,
    }));
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return response;
    });
    const exchange = realProvider(fetch, 50).code2session(CODE);
    let settled: unknown = 'pending';
    void exchange.then((value) => { settled = value; }, (error: unknown) => { settled = error; });

    await vi.advanceTimersByTimeAsync(49);
    expect(settled).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toMatchObject({ statusCode: 503, code: 'DEPENDENCY_UNAVAILABLE' });
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    await expectSanitizedFailure(exchange);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears the deadline after a successful exchange', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(SUCCESS));
    await expect(realProvider(fetch, 50).code2session(CODE)).resolves.toEqual({ openid: 'validated-openid' });
    await vi.advanceTimersByTimeAsync(100);
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
