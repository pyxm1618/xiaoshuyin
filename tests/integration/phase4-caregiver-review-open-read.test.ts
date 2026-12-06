import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../apps/server/api/src/app.js';
import { login, auth, commandHeaders, type LoginResult } from '../setup/api.js';

// T007/OR1→OR3; FR-005/006; RO10/14. Every call traverses a real TCP socket.
describe('T007 Review Open/Read real HTTP perimeter', () => {
  let app: FastifyInstance;
  let base: string;
  let manager: LoginResult;
  let requests = 0;
  async function request(input: { method?: string; url: string; headers?: Record<string,string>; payload?: unknown }) {
    requests++;
    const response = await fetch(base + input.url, {
      method: input.method ?? 'GET',
      headers: { ...(input.payload === undefined ? {} : { 'content-type': 'application/json' }), ...input.headers },
      body: input.payload === undefined ? undefined : JSON.stringify(input.payload),
      signal: AbortSignal.timeout(20_000),
    });
    const body = await response.text();
    return { statusCode: response.status, body, json: () => JSON.parse(body) };
  }
  beforeAll(async () => {
    app = await buildApp();
    base = await app.listen({ host: '127.0.0.1', port: 0 });
    manager = await login({ inject: request } as unknown as FastifyInstance, `t007-review-red-${randomUUID()}`);
  });
  afterAll(async () => { await app?.close(); });

  it('has both authenticated routes rather than treating a missing route as authorization', async () => {
    const path = `/api/v1/cases/${randomUUID()}/reviews`;
    for (const input of [
      { url: `${path}?planVersionId=${randomUUID()}` },
      { method: 'POST', url: path, payload: { operation: 'OPEN', planVersionId: randomUUID() } },
    ]) {
      const result = await request(input);
      expect(result.statusCode, result.body).toBe(401);
      expect(result.json().code).toBe('UNAUTHENTICATED');
    }
  });

  it('conceals an exact missing target under current authentication', async () => {
    const result = await request({ url: `/api/v1/cases/${randomUUID()}/reviews?planVersionId=${randomUUID()}`,
      headers: auth(manager.token) });
    expect(result.statusCode, result.body).toBe(404);
    expect(result.json()).toMatchObject({ code: 'CASE_NOT_FOUND' });
    expect(Object.keys(result.json()).sort()).toEqual(['code','message']);
  });

  it('rejects Complete, other-scope and caller authority before any business write', async () => {
    const path = `/api/v1/cases/${randomUUID()}/reviews`;
    const headers = { ...commandHeaders(manager.token), 'if-match': '"case-v1"' };
    for (const extra of [{ operation: 'COMPLETE' }, { review_scope: 'PHONE_USE_CONTRACT' },
      { scope: 'FAMILY_ALLIANCE_TARGET_LIST' }, { phase: 'REVIEW' }, { actorPersonId: manager.personId },
      { metadata: { review_scope: 'PHONE_USE_CONTRACT', allowed: true } }, { PASS: true }]) {
      const result = await request({ method: 'POST', url: path, headers,
        payload: { operation: 'OPEN', planVersionId: randomUUID(), ...extra } });
      expect(result.statusCode, result.body).toBe(422);
      expect(result.json().code).toBe('VALIDATION_ERROR');
    }
    expect(requests).toBeGreaterThan(10);
  });
});
