import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { Readable } from 'node:stream';
import { CompleteDigitalUseNodeRequest, FamilyAllianceProgressResponse } from '@xiaoshuyin/contracts';
import { describe, expect, it } from 'vitest';

interface TransportFixture {
  origin: string;
  caseId: string;
  token: string;
  targetPersonId: string;
  expectedCaseVersion: number;
  expectedNodeRevision: number;
  expectedSelectionRevision: number;
  expectedTargetRevision: number;
  getProgress: () => Promise<unknown>;
  snapshot: (key: string) => Promise<unknown>;
}

const ordinaryLimit = 1024 * 1024;
const logLimit = 8 * ordinaryLimit;
const tooLarge = {
  code: 'FST_ERR_CTP_BODY_TOO_LARGE',
  message: 'Request body is too large',
};

function sceneResponsePath(fixture: TransportFixture, nodeCode = 'A3112') {
  return `/api/v1/cases/${fixture.caseId}/scene/nodes/${nodeCode}/responses`;
}

function writeOverTcp(input: {
  origin: string;
  path: string;
  key: string;
  body: Buffer;
  token?: string;
  chunked?: boolean;
  firstSplit?: number;
  declaredBytes?: number;
}): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const context = `${input.path} (${input.chunked ? 'chunked' : 'fixed'}, ` +
      `${input.declaredBytes ?? input.body.length} bytes)`;
    let receivedResponse = false;
    const outgoing = request(new URL(input.path, input.origin), {
      method: 'POST',
      agent: false,
      headers: {
        ...(input.token === undefined ? {} : { authorization: `Bearer ${input.token}` }),
        'content-type': 'application/json',
        'idempotency-key': input.key,
        ...(input.chunked
          ? { 'transfer-encoding': 'chunked' }
          : { 'content-length': String(input.declaredBytes ?? input.body.length) }),
      },
    }, (incoming) => {
      receivedResponse = true;
      const chunks: Buffer[] = [];
      incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
      incoming.once('error', (error) => reject(new Error(`Reading ${context} failed`, { cause: error })));
      incoming.once('end', () => {
        try {
          resolve({
            status: incoming.statusCode!,
            body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
          });
        } catch (error) {
          reject(error);
        }
      });
    });
    outgoing.once('error', (error) => {
      // Core may stop an upload after an early HTTP response. Only the
      // complete HTTP response confirms a status and error body.
      if (!receivedResponse) reject(new Error(`Sending ${context} failed`, { cause: error }));
    });
    outgoing.setTimeout(15_000, () => outgoing.destroy(new Error('Capacity test TCP request timed out')));
    if (input.declaredBytes !== undefined) {
      // Keep the body pending to prove declared overflow rejects promptly
      // without relying on any bytes sent or any request-stream end event.
      outgoing.flushHeaders();
      return;
    }
    if (!input.chunked) {
      outgoing.end(input.body);
      return;
    }

    function* bodyChunks() {
      const firstSplit = input.firstSplit ?? 65_536;
      yield input.body.subarray(0, firstSplit);
      for (let offset = firstSplit; offset < input.body.length; offset += 65_536) {
        yield input.body.subarray(offset, offset + 65_536);
      }
    }
    const stream = Readable.from(bodyChunks());
    outgoing.once('close', () => stream.destroy());
    stream.pipe(outgoing);
  });
}

function jsonWithPadding(bytes: number) {
  const body = Buffer.alloc(bytes, 0x20);
  body.write('{}');
  expect(body.length).toBe(bytes);
  return body;
}

function logResponse(entries: Record<string, unknown>[], note?: string) {
  return FamilyAllianceProgressResponse.parse({
    kind: 'PROGRESS',
    progress: { kind: 'EMOTION_REGULATION_2_LOG', entries, modifyTarget: 'NO' },
    ...(note === undefined ? {} : { note }),
  });
}

function logEntry(text: string, time: string) {
  const narrative = { state: 'KNOWN', text };
  return {
    time,
    childEmotion: narrative,
    emotionFeedback: narrative,
    childStress: narrative,
    selfGrowth: narrative,
  };
}

function logBody(fixture: TransportFixture, response: ReturnType<typeof logResponse>) {
  return Buffer.from(JSON.stringify(CompleteDigitalUseNodeRequest.parse({
    targetPersonId: fixture.targetPersonId,
    expectedCaseVersion: fixture.expectedCaseVersion,
    expectedNodeRevision: fixture.expectedNodeRevision,
    expectedSelectionRevision: fixture.expectedSelectionRevision,
    expectedTargetRevision: fixture.expectedTargetRevision,
    expectedScenePackageVersion: 'v1',
    response,
  })));
}

export function registerFamilyAllianceCapacityTransportTests(
  getFixture: () => Promise<TransportFixture>
): void {
  describe('A3112 TCP transport budget', () => {
    it.each(['fixed', 'chunked'] as const)(
      'counts actual bytes in %s bodies, preserves 413, and accepts a corrected same-key submission',
      async (mode) => {
        const fixture = await getFixture();
        const key = randomUUID();
        const path = sceneResponsePath(fixture, '%413112');
        const send = {
          origin: fixture.origin, path, key, token: fixture.token, chunked: mode === 'chunked',
        };
        const before = await fixture.snapshot(key);

        const edge = await writeOverTcp({ ...send, body: jsonWithPadding(logLimit) });
        expect(edge).toEqual({
          status: 422,
          body: { code: 'VALIDATION_ERROR', message: 'Invalid request body' },
        });
        const over = await writeOverTcp({ ...send, body: jsonWithPadding(logLimit + 1) });
        expect(over).toEqual({ status: 413, body: tooLarge });
        expect(await fixture.snapshot(key)).toEqual(before);

        const response = logResponse([logEntry('树荫😀', '今天午后')]);
        const body = Buffer.alloc(logLimit, 0x20);
        logBody(fixture, response).copy(body);
        const firstSplit = body.indexOf(Buffer.from('树')) + 1;
        expect(firstSplit).toBeGreaterThan(1);
        const accepted = await writeOverTcp({ ...send, body, firstSplit });
        expect(accepted.status, JSON.stringify(accepted.status === 200 ? undefined : accepted.body)).toBe(200);
        expect(await fixture.getProgress()).toEqual(response.progress);
      },
      30_000,
    );

    it('keeps the ordinary budget for other nodes, path and query lookalikes, and other routes', async () => {
      const fixture = await getFixture();
      const key = randomUUID();
      const path = sceneResponsePath(fixture, 'A3111');
      const headers = { origin: fixture.origin, key, token: fixture.token };
      const before = await fixture.snapshot(key);
      const oldEdge = await writeOverTcp({ ...headers, path, body: jsonWithPadding(ordinaryLimit) });
      expect(oldEdge.status).toBe(422);
      for (const alternatePath of [
        path,
        sceneResponsePath(fixture, 'a3112'),
        sceneResponsePath(fixture, 'A3111') + '?nodeCode=A3112',
        sceneResponsePath(fixture, 'A3111').replace(fixture.caseId, 'A3112'),
        `/api/v1/cases/${fixture.caseId}/messages?nodeCode=A3112`,
      ]) {
        for (const chunked of [false, true]) {
          const over = await writeOverTcp({
            ...headers, path: alternatePath, chunked, body: jsonWithPadding(ordinaryLimit + 1),
          });
          expect(over, alternatePath).toEqual({ status: 413, body: tooLarge });
        }
      }
      for (const [route, declaredBytes] of [
        [path, ordinaryLimit + 1],
        [sceneResponsePath(fixture), logLimit + 1],
      ] as const) {
        const headerOnly = await writeOverTcp({
          ...headers, path: route, declaredBytes, body: Buffer.alloc(0),
        });
        expect(headerOnly).toEqual({ status: 413, body: tooLarge });
      }
      const denied = await writeOverTcp({
        origin: fixture.origin, path: sceneResponsePath(fixture), key,
        declaredBytes: logLimit + 1, body: Buffer.alloc(0),
      });
      expect(denied.status).toBe(401);
      expect(await fixture.snapshot(key)).toEqual(before);
    }, 30_000);

    it('accepts a compact legal maximum whose fields use six-byte JSON escapes', async () => {
      const fixture = await getFixture();
      const response = logResponse(
        Array.from({ length: 64 }, () => logEntry('\u0001'.repeat(4000), '\u0001'.repeat(200))),
        '\u0001'.repeat(4000),
      );
      const body = logBody(fixture, response);
      expect(body.length).toBeGreaterThan(6_250_000);
      expect(body.length).toBeLessThan(logLimit);
      const send = {
        origin: fixture.origin, path: sceneResponsePath(fixture), key: randomUUID(),
        token: fixture.token, body,
      };
      const accepted = await writeOverTcp({ ...send, chunked: true });
      expect(accepted.status, JSON.stringify(accepted.status === 200 ? undefined : accepted.body)).toBe(200);
      const replay = await writeOverTcp(send);
      expect(replay.status).toBe(200);
      expect(replay.body).toEqual(accepted.body);
      expect(await fixture.getProgress()).toEqual(response.progress);
    }, 30_000);
  });
}
