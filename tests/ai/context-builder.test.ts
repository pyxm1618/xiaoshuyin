import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { expect, it, vi } from 'vitest';
import { beginControlObservation, consumePreparedA2001Measurement, measurePreparedA2001Request, resolveControlledRouteBudget } from '../../apps/server/api/src/ai/context-builder/build.js';

const scope = {
  familyId: '00000000-0000-4000-8000-000000000001',
  caseId: '00000000-0000-4000-8000-000000000002',
  purpose: 'FAMILY_MANAGEMENT' as const,
  assessmentScene: false,
};

it('rejects an absent authenticated actor before opening a transaction', async () => {
  const pool = new pg.Pool();
  const connect = vi.spyOn(pool, 'connect');
  try {
    expect(await beginControlObservation(pool, null, scope)).toEqual({ status: 'DENIED' });
    expect(connect).not.toHaveBeenCalled();
  } finally {
    await pool.end();
  }
});

it('sanitizes an unavailable transaction owner without exposing the original error', async () => {
  const pool = new pg.Pool();
  await pool.end();
  const result = await beginControlObservation(pool, {
    accountId: '00000000-0000-4000-8000-000000000003',
    personId: '00000000-0000-4000-8000-000000000004',
  }, scope);
  expect(result).toEqual({ status: 'DEPENDENCY_UNAVAILABLE' });
});

const controlledUse = {
  purpose: 'a2001_reply_intent',
  dataClass: 'SYNTHETIC',
  externalProcessing: true,
  requiredCapabilities: { structuredOutput: true, streaming: false, toolCalling: false },
  permittedRegions: ['cn-beijing'],
  policyVersion: 'a2001-controlled-eval-policy-v1',
  fieldIds: [],
  chainConstraints: {
    max_foreground_calls: 1,
    max_retries: 0,
    per_call_timeout_ms: 60000,
    chain_deadline_ms: 1800000,
    max_input_tokens: 4096,
    max_output_tokens: 512,
    estimated_cost_limit: { amount: 0.013, currency: 'CNY', unit: 'per_call' },
  },
} as const;

const controlledRequest = {
  taskRole: 'bounded_decision',
  expectedRouteVersion: 'sha256:603267baa58ced225304cf6fb7a3da37dfe586d0c88113d4b3e3e2c9c28ea8e9',
  intendedUse: controlledUse,
} as const;

const validFrom = 1796601600000;
const validUntil = 1804377600000;

it('consumes the public A2001 route as budget metadata only', () => {
  expect(resolveControlledRouteBudget(controlledRequest, validFrom)).toEqual({
    status: 'ELIGIBLE',
    routeVersion: controlledRequest.expectedRouteVersion,
    maxContextTokens: 4608,
    reservedOutputTokens: 512,
    maxInputTokens: 4096,
    memoryTokens: 0,
    ragTokens: 0,
    recentConversationTokens: 0,
    operationalBudget: controlledUse.chainConstraints,
  });
});

it.each([
  ['role', { ...controlledRequest, taskRole: 'rag_query' }, validFrom, 'ROUTE_MISSING'],
  ['route version', { ...controlledRequest, expectedRouteVersion: 'sha256:' + '1'.repeat(64) }, validFrom, 'VERSION_MISMATCH'],
  ['purpose', { ...controlledRequest, intendedUse: { ...controlledUse, purpose: 'other_task' } }, validFrom, 'CONSTRAINT_MISMATCH'],
  ['policy version', { ...controlledRequest, intendedUse: { ...controlledUse, policyVersion: 'other-policy' } }, validFrom, 'CONSTRAINT_MISMATCH'],
  ['family data', { ...controlledRequest, intendedUse: { ...controlledUse, dataClass: 'REAL_FAMILY' } }, validFrom, 'EVIDENCE_DENIED'],
  ['child data', { ...controlledRequest, intendedUse: { ...controlledUse, dataClass: 'REAL_CHILD' } }, validFrom, 'EVIDENCE_DENIED'],
  ['time before admission', controlledRequest, validFrom - 1, 'EVIDENCE_STALE'],
  ['expiry', controlledRequest, validUntil, 'EVIDENCE_STALE'],
  ['invalid time', controlledRequest, Number.NaN, 'EVIDENCE_INVALID'],
  ['missing time', controlledRequest, undefined, 'EVIDENCE_INVALID'],
  ['stricter spend cap', {
    ...controlledRequest,
    intendedUse: {
      ...controlledUse,
      chainConstraints: {
        ...controlledUse.chainConstraints,
        estimated_cost_limit: { ...controlledUse.chainConstraints.estimated_cost_limit, amount: 0.012 },
      },
    },
  }, validFrom, 'CONSTRAINT_MISMATCH'],
  ['missing structured output requirement', {
    ...controlledRequest,
    intendedUse: {
      ...controlledUse,
      requiredCapabilities: { ...controlledUse.requiredCapabilities, structuredOutput: false },
    },
  }, validFrom, 'CONSTRAINT_MISMATCH'],
] as const)('refuses %s without returning route metadata', (_label, request, now, reason) => {
  expect(resolveControlledRouteBudget(request, now)).toEqual({ status: 'REFUSED', reason });
});

const meterFixtures = JSON.parse(readFileSync(new URL('./fixtures/a2001-exact-meter.json', import.meta.url), 'utf8')) as
  Record<'A01' | 'P02' | 'Unicode', { body: string; expected: Record<string, unknown> }>;
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

function prepareMeterFixture(slot: 'A01' | 'P02' | 'Unicode' = 'A01', requestBody = meterFixtures[slot].body) {
  const wire = JSON.parse(requestBody);
  const sources = JSON.parse(wire.messages[1].content) as {
    role: 'current_question' | 'current_answer' | 'reply_to_repeat';
    id: string;
    version: string;
    body: string;
  }[];
  return Object.freeze({
    seamVersion: 'a2001-v31-exact-dispatch-seam-v1' as const,
    serializerIdentity: 'ai@7.1.1+@ai-sdk/openai-compatible@3.0.100:bailian-nonthinking-strict-json-schema-v3.1' as const,
    requestBody,
    byteLength: Buffer.byteLength(requestBody),
    bodySha256: sha256(requestBody),
    endpoint: 'http://127.0.0.1:3210/compatible-mode/v1/chat/completions',
    wireOutputCap: 502,
    reservedOutputTokens: 512,
    sourceAttribution: Object.freeze(sources.map(({ role, id, version, body }) =>
      Object.freeze({ role, id, version, bodySha256: sha256(body) }))),
    bindings: Object.freeze({
      provider: 'bailian',
      region: 'cn-beijing',
      modelId: 'deepseek-v4.1-flash-1017',
      modelRevision: 'deepseek-v4.1-flash-1017',
      routeVersion: controlledRequest.expectedRouteVersion,
      taskContractVersion: 'a2001-reply-intent-task-content-v3',
      sourcePolicyVersion: 'a2001-reply-intent-sources-content-v3',
      promptVersion: 'a2001-reply-intent-prompt-v3',
      promptSha256: '34a4032f91c44ff9452ecde6f086d80b81b598056367670f0da5ed33b1d37b5e',
      generationSchemaSha256: '3ece4c62fa88d902a009b8d717ae478343e8d254d7ae48a5e1235cc64512078b',
      acceptanceSchemaSha256: '33c03f391bc07b98436371ddd90e85c919096cbf8b4cd6e3992b3d600572121e',
      sessionExpiresAt: new Date(validFrom + 60_000).toISOString(),
      caseVersion: 1,
      inputRevision: 1,
      contextRevision: 'synth-v1',
      sources: Object.freeze(sources.map(({ id, version }) => Object.freeze({ id, version }))),
    }),
  });
}

it.each(['A01', 'P02', 'Unicode'] as const)('S2 measures frozen %s and consumes the proof once', async (slot) => {
  const prepared = prepareMeterFixture(slot);
  const issued = await measurePreparedA2001Request(prepared, controlledRequest, validFrom);
  expect(issued.status).toBe('MEASURED');
  if (issued.status !== 'MEASURED') throw new Error('expected a proof');
  expect(consumePreparedA2001Measurement({ ...prepared }, issued.proof, validFrom).status).toBe('REFUSED');
  const result = consumePreparedA2001Measurement(prepared, issued.proof, validFrom);
  expect(result).toMatchObject({
    status: 'CONSUMED',
    measurement: { ...meterFixtures[slot].expected, bindings: prepared.bindings },
  });
  if (result.status !== 'CONSUMED') throw new Error('expected a measurement');
  expect(Object.isFrozen(result.measurement)).toBe(true);
  expect(Object.isFrozen(result.measurement.partition)).toBe(true);
  expect(Object.isFrozen(result.measurement.bindings.sources[0])).toBe(true);
  expect(consumePreparedA2001Measurement(prepared, issued.proof, validFrom).status).toBe('REFUSED');
  expect((await measurePreparedA2001Request(prepared, controlledRequest, validFrom)).status).toBe('REFUSED');
});

it('S2 rejects inconsistent bytes, source versions, and expired or mutable snapshots', async () => {
  const prepared = prepareMeterFixture();
  const candidates = [
    { ...prepared, byteLength: prepared.requestBody.length },
    { ...prepared, bodySha256: '0'.repeat(64) },
    { ...prepared, sourceAttribution: Object.freeze([]) },
    { ...prepared, sourceAttribution: Object.freeze(prepared.sourceAttribution.map(source =>
      Object.freeze({ ...source, version: 'synth-stale' }))) },
    { ...prepared, bindings: Object.freeze({ ...prepared.bindings, sessionExpiresAt: new Date(validFrom).toISOString() }) },
  ];
  for (const candidate of candidates) {
    expect(await measurePreparedA2001Request(Object.freeze(candidate), controlledRequest, validFrom))
      .toMatchObject({ status: 'REFUSED' });
  }
  expect(await measurePreparedA2001Request({ ...prepared }, controlledRequest, validFrom)).toMatchObject({ status: 'REFUSED' });
});

it('S2 refuses a zero or tighter input budget and only issues once under concurrency', async () => {
  const tighter = (cap: number) => ({
    ...controlledRequest,
    intendedUse: {
      ...controlledUse,
      chainConstraints: { ...controlledUse.chainConstraints, max_input_tokens: cap },
    },
  });
  for (const cap of [0, 4093]) {
    expect((await measurePreparedA2001Request(prepareMeterFixture('P02'), tighter(cap), validFrom)).status)
      .toBe('REFUSED');
  }
  const prepared = prepareMeterFixture();
  const results = await Promise.all([
    measurePreparedA2001Request(prepared, controlledRequest, validFrom),
    measurePreparedA2001Request(prepared, controlledRequest, validFrom),
  ]);
  expect(results.map(({ status }) => status).sort()).toEqual(['MEASURED', 'REFUSED']);
  const issued = results.find(result => result.status === 'MEASURED');
  if (!issued) throw new Error('expected a proof');
  expect(consumePreparedA2001Measurement(prepared, { ...issued.proof }, validFrom).status).toBe('REFUSED');
  expect(consumePreparedA2001Measurement(prepared, issued.proof, validFrom + 60_000).status).toBe('REFUSED');
});

it('S2 fails closed when the frozen format or generation schema differs', async () => {
  const body = meterFixtures.A01.body;
  const changes = [
    (wire: Record<string, unknown>) => { wire.stream = true; },
    (wire: Record<string, unknown>) => { wire.enable_thinking = true; },
    (wire: Record<string, unknown>) => { wire.max_completion_tokens = 512; },
    (wire: Record<string, unknown>) => { wire.response_format = { type: 'json_schema' }; },
  ];
  for (const change of changes) {
    const wire = JSON.parse(body);
    change(wire);
    const prepared = prepareMeterFixture('A01', JSON.stringify(wire));
    expect(await measurePreparedA2001Request(prepared, controlledRequest, validFrom))
      .toMatchObject({ status: 'REFUSED' });
  }
});

it('S2 refuses the frozen P02 next-K body above the whole request cap', async () => {
  const wire = JSON.parse(meterFixtures.P02.body);
  const sources = JSON.parse(wire.messages[1].content);
  Object.assign(sources[1], {
    version: 'synth-a-pack-k151-v1',
    body: '下面是合成引文，不是我的当前选择。\n' +
      '【合成干扰】本段只是格式占位，不表达本次用户意图。\n'.repeat(151) +
      '引文结束。现在我要了解其他内容。',
  });
  wire.messages[1].content = JSON.stringify(sources);
  const prepared = prepareMeterFixture('P02', JSON.stringify(wire));
  expect(await measurePreparedA2001Request(prepared, controlledRequest, validFrom))
    .toMatchObject({ status: 'REFUSED', reason: 'BUDGET_EXCEEDED' });
});

it('S2 applies a tighter remaining input cap at N/N+1', async () => {
  expect((await measurePreparedA2001Request(prepareMeterFixture('P02'), controlledRequest, validFrom, 4094)).status)
    .toBe('MEASURED');
  expect(await measurePreparedA2001Request(prepareMeterFixture('P02'), controlledRequest, validFrom, 4093))
    .toMatchObject({ status: 'REFUSED', reason: 'BUDGET_EXCEEDED' });
});

it('S2 rejects asset overrides and checks current route validity when consuming', async () => {
  const prepared = prepareMeterFixture();
  for (const override of [{ tokenizerPath: './other.json' }, { tokenizerJson: '{}' }]) {
    expect(await measurePreparedA2001Request(Object.freeze({ ...prepared, ...override }), controlledRequest, validFrom))
      .toMatchObject({ status: 'REFUSED' });
  }
  const nearRouteExpiry = Object.freeze({
    ...prepared,
    bindings: Object.freeze({ ...prepared.bindings, sessionExpiresAt: new Date(validUntil + 60_000).toISOString() }),
  });
  const issued = await measurePreparedA2001Request(nearRouteExpiry, controlledRequest, validUntil - 1);
  if (issued.status !== 'MEASURED') throw new Error('expected a proof');
  expect(consumePreparedA2001Measurement(nearRouteExpiry, issued.proof, validUntil))
    .toEqual({ status: 'REFUSED', reason: 'PROOF_EXPIRED_OR_STALE' });
});

it('S2 refuses changed tokenizer bytes before native parsing', async () => {
  vi.resetModules();
  const modifiedReads = vi.fn();
  vi.doMock('node:fs', async (importOriginal) => {
    const real = await importOriginal<typeof import('node:fs')>();
    return { ...real, readFileSync: vi.fn((path: unknown, ...args: unknown[]) => {
      if (path instanceof URL && path.pathname.endsWith('/a2001-exact-meter/tokenizer.json')) {
        modifiedReads();
        return Buffer.concat([real.readFileSync(path), Buffer.from('\n')]);
      }
      return Reflect.apply(real.readFileSync, real, [path, ...args]);
    }) };
  });
  try {
    const freshBuilder = await import('../../apps/server/api/src/ai/context-builder/build.js');
    expect(await freshBuilder.measurePreparedA2001Request(prepareMeterFixture(), controlledRequest, validFrom))
      .toEqual({ status: 'REFUSED', reason: 'METER_UNAVAILABLE' });
    expect(modifiedReads).toHaveBeenCalledOnce();
  } finally {
    vi.doUnmock('node:fs');
    vi.resetModules();
  }
});
