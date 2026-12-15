import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../apps/server/api/src/app.js';
import { login, auth, commandHeaders, type LoginResult } from '../setup/api.js';

// T007 PO1–5. Every call traverses a real TCP socket.
describe('T007 Review Protection Observation real HTTP perimeter', () => {
  let app: FastifyInstance;
  let base: string;
  let manager: LoginResult;
  async function request(input: { method?: string; url: string; headers?: Record<string,string>; payload?: unknown }) {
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
    manager = await login({ inject: request } as unknown as FastifyInstance, `po106-${randomUUID()}`);
  });
  afterAll(async () => { await app?.close(); });

  const path = `/api/v1/cases/${randomUUID()}/reviews`;
  const url = path + '?view=REVIEW_PROTECTION_OBSERVATIONS';
  const payload = { operation: 'RECORD_REVIEW_PROTECTION_OBSERVATION', planVersionId: randomUUID(),
    review: { id: randomUUID(), version: 1 }, goal: { id: randomUUID(), version: 1 },
    definitionRef: 'a'.repeat(64), conditionIndex: 0, occurredTimeState: 'UNKNOWN', occurredAt: null,
    value: { state: 'KNOWN', type: 'BOOLEAN', valueBoolean: false } };
  for (const input of [{ url }, { method: 'POST', url: path, payload }]) {
    it(`authenticates then conceals missing Case on ${input.method ?? 'GET'}`, async () => {
      expect((await request(input)).statusCode).toBe(401);
      const reply = await request({ ...input, headers: { ...commandHeaders(manager.token), 'if-match': '"case-v1"' } });
      expect(reply.statusCode, reply.body).toBe(404);
      expect(reply.json().code).toBe('CASE_NOT_FOUND');
    });
  }
  it('rejects extra query and forged authority, time or value', async () => {
    const headers = { ...commandHeaders(manager.token), 'if-match': '"case-v1"' };
    expect((await request({ url: url + '&planVersionId=' + randomUUID(), headers })).statusCode).toBe(422);
    for (const fields of [{ subjectPersonId: randomUUID() }, { validUntil: new Date() }, { recordedAt: new Date() },
      { conditionIndex: -1 }, { definitionRef: '' }, { occurredTimeState: 'KNOWN' }, { occurredAt: new Date() },
      { value: { ...payload.value, unit: 'x' } }, { value: { state: 'UNKNOWN', valueBoolean: true } }]) {
      const reply = await request({ method: 'POST', url: path, headers, payload: { ...payload, ...fields } });
      expect(reply.statusCode, reply.body).toBe(422);
    }
  });
});
