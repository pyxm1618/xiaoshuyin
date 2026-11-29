/**
 * WeChat auth provider port. Real-platform validation remains NOT VERIFIED
 * until the independent §40 Platform gate is actually exercised.
 */

export interface WechatAuthProvider {
  code2session(code: string): Promise<{ openid: string }>;
}

interface RealWechatProviderOptions {
  appId: string;
  appSecret: string;
  /** Server/test composition only; never derived from an HTTP request. */
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
}

const MAX_RESPONSE_BYTES = 16384;
const DEFAULT_TIMEOUT_MS = 5000;
const REJECTED_CODE_ERRORS = new Set([40029, 40163, 40226]);

function nonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function unavailable() {
  return Object.assign(new Error('WeChat authentication is temporarily unavailable'), {
    statusCode: 503,
    code: 'DEPENDENCY_UNAVAILABLE',
  });
}

function authenticationFailed() {
  return Object.assign(new Error('WeChat authentication failed'), {
    statusCode: 401,
    code: 'WECHAT_AUTH_FAILED',
  });
}

export class RealWechatProvider implements WechatAuthProvider {
  private readonly fetch: typeof globalThis.fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: RealWechatProviderOptions) {
    this.fetch = options.fetch ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async code2session(code: string): Promise<{ openid: string }> {
    if (!nonBlank(code)) throw authenticationFailed();
    if (
      !nonBlank(this.options.appId) ||
      !nonBlank(this.options.appSecret) ||
      !Number.isInteger(this.timeoutMs) ||
      this.timeoutMs <= 0 ||
      this.timeoutMs > 2147483647
    ) {
      throw unavailable();
    }

    const url = new URL('https://api.weixin.qq.com/sns/jscode2session');
    url.search = new URLSearchParams({
      appid: this.options.appId,
      secret: this.options.appSecret,
      js_code: code,
      grant_type: 'authorization_code',
    }).toString();
    const controller = new AbortController();
    let responseBody: ReadableStream<Uint8Array> | null = null;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let cancelled = false;
    const cancelBody = () => {
      if (cancelled || responseBody === null) return;
      cancelled = true;
      // Cancellation may itself stall or reject. Neither may extend the
      // deadline or propagate an upstream exception into HTTP/log output.
      try {
        void (reader ? reader.cancel() : responseBody.cancel()).catch(() => {});
      } catch {
        // AbortSignal also terminates the actual built-in fetch transport.
      }
    };
    const abort = () => {
      controller.abort();
      cancelBody();
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        abort();
        reject(unavailable());
      }, this.timeoutMs);
    });

    let body: unknown;
    try {
      const exchange = (async () => {
        const response = await this.fetch(url, {
          method: 'GET',
          redirect: 'error',
          signal: controller.signal,
        });
        responseBody = response.body;
        // An injected transport might resolve after it has been aborted.
        if (controller.signal.aborted) {
          cancelBody();
          throw unavailable();
        }
        if (!response.ok || response.redirected || responseBody === null) {
          throw unavailable();
        }

        reader = responseBody.getReader();
        const chunks: Uint8Array[] = [];
        let bytes = 0;
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > MAX_RESPONSE_BYTES) throw unavailable();
          chunks.push(value);
        }
        if (controller.signal.aborted) throw unavailable();
        const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes));
        return JSON.parse(text) as unknown;
      })();

      // The deadline covers headers AND all body reads, including a stream
      // that ignores AbortSignal. A code is exchanged exactly once, never retried.
      body = await Promise.race([exchange, deadline]);
    } catch {
      abort();
      // Never retain the upstream error, cause, response body or credential URL.
      throw unavailable();
    } finally {
      clearTimeout(timer);
      reader?.releaseLock();
    }

    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw unavailable();
    }
    const payload = body as Record<string, unknown>;
    if ('errcode' in payload) {
      const errcode = payload['errcode'];
      if (typeof errcode !== 'number' || !Number.isInteger(errcode)) throw unavailable();
      if (errcode !== 0) {
        if (REJECTED_CODE_ERRORS.has(errcode)) throw authenticationFailed();
        throw unavailable();
      }
    }
    if (!nonBlank(payload['openid']) || !nonBlank(payload['session_key'])) {
      throw unavailable();
    }
    return { openid: payload['openid'] };
  }
}

export class FakeWechatProvider implements WechatAuthProvider {
  async code2session(code: string): Promise<{ openid: string }> {
    // Deterministic fake: code becomes openid
    return { openid: `fake_${code}` };
  }
}
