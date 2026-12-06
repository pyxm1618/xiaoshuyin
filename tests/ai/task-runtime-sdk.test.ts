import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APICallError } from '../../apps/server/api/node_modules/ai/dist/index.js';
import { executeBoundedTaskCandidate, type BoundedTaskExecution } from '../../apps/server/api/src/ai/task-runtime/execute.js';
import {
  authorityBinding,
  buildHarness,
  candidateVocabulary,
  makeChain,
  makeModel,
  makeRequest,
  makeRoute,
  requiredSourceRefs,
  textResult,
  toolCallResult,
  validCandidateText,
  type SeededRun,
} from '../helpers/task-runtime-sdk-harness.js';

let h: Awaited<ReturnType<typeof buildHarness>>;

beforeAll(async () => { h = await buildHarness('s31-a2-sdk-unit'); });
afterAll(async () => { await h?.close(); });

const budget = {
  inputTokens: 20,
  outputTokens: 10,
  reservedOutputTokens: 50,
  maxContextTokens: 500,
  priorChainInputTokens: 0,
  priorChainOutputTokens: 0,
  priorChainCalls: 0,
  priorChainRetries: 0,
} as const;

function options(seeded: SeededRun, model: ReturnType<BoundedTaskExecution['createModel']>, overrides: Partial<BoundedTaskExecution> = {}) {
  return {
    pool: h.runtime,
    request: makeRequest(seeded.run),
    route: makeRoute(),
    createModel: () => model,
    prompt: 'Return the closed bounded decision candidate.',
    currentOwnerBinding: async () => makeRequest(seeded.run),
    vocabulary: candidateVocabulary,
    requiredSourceRefs,
    chain: makeChain(),
    impact: 'ordinary',
    claimMs: 10_000,
    budget,
    spent: { amount: 0, currency: 'CNY', unit: 'MICRO' },
    estimate: { amount: 0.25, currency: 'CNY', unit: 'MICRO' },
    ...overrides,
  } satisfies BoundedTaskExecution;
}

describe('A2 real AI SDK bounded execution', () => {
  it('executes exactly one physical structured candidate call and commits real evidence', async () => {
    const seeded = await h.seedRun();
    const model = makeModel(async () => textResult(validCandidateText()));
    const result = await executeBoundedTaskCandidate(options(seeded, model));

    expect(result).toMatchObject({
      status: 'SUCCESS',
      runId: seeded.run.runId,
      provider: 'synthetic',
      modelId: 'synthetic-model',
      modelRevision: 'r1',
    });
    expect(result.status === 'SUCCESS' && result.candidate.candidate_action).toBe('continue_assessment');
    expect(model.doGenerateCalls).toHaveLength(1);
    expect((await h.inspectRun(seeded.run.runId)).rows).toEqual([{
      status: 'SUCCESS', attempt_count: 1, attempt_state: 'RESPONSE', send_state: 'CONFIRMED',
      outcome_reason: null, error_code: null, started_at: expect.any(Date), completed_at: expect.any(Date),
      measured_input_tokens: 12, measured_output_tokens: 5, reserved_input_tokens: 20,
      reserved_output_tokens: 10, messages: 1,
    }]);
  });

  it.each([
    ['unknown top-level field', JSON.stringify({ ...JSON.parse(validCandidateText()), toolCalls: [] })],
    ['unknown nested field', JSON.stringify({
      candidate: { ...JSON.parse(validCandidateText()).candidate, next_node: 'x' },
      sourceRefs: [{ id: 'source-1', version: 'v1' }],
    })],
    ['malformed JSON', '{not json'],
    ['non-vocabulary action', JSON.stringify({
      candidate: { ...JSON.parse(validCandidateText()).candidate, candidate_action: 'freeform_reply' },
      sourceRefs: [{ id: 'source-1', version: 'v1' }],
    })],
    ['missing required source', validCandidateText([])],
    ['drifted source version', validCandidateText([{ id: 'source-1', version: 'v9' }])],
  ])('rejects %s without committing a candidate', async (_label, text) => {
    const seeded = await h.seedRun();
    const model = makeModel(async () => textResult(text));
    const result = await executeBoundedTaskCandidate(options(seeded, model));

    expect(result).toEqual({ status: 'FAILED', reason: 'INVALID_CANDIDATE' });
    expect(model.doGenerateCalls).toHaveLength(1);
    const { rows } = await h.inspectRun(seeded.run.runId);
    expect(rows[0]).toMatchObject({
      status: 'FAILED', error_code: 'INVALID_CANDIDATE', attempt_count: 1,
      attempt_state: 'RESPONSE', measured_input_tokens: 12, measured_output_tokens: 5,
      started_at: expect.any(Date), messages: 1,
    });
  });

  it('refuses a tool-call result and a non-stop finish reason', async () => {
    for (const result of [
      toolCallResult(),
      {
        ...textResult(validCandidateText()),
        content: [...textResult(validCandidateText()).content, ...toolCallResult().content],
      },
      textResult(validCandidateText(), { input: 12, output: 5 }, 'length'),
    ]) {
      const seeded = await h.seedRun();
      const model = makeModel(async () => result);
      expect(await executeBoundedTaskCandidate(options(seeded, model)))
        .toEqual({ status: 'FAILED', reason: 'INVALID_CANDIDATE' });
      expect(model.doGenerateCalls).toHaveLength(1);
      expect((await h.inspectRun(seeded.run.runId)).rows[0]).toMatchObject({
        status: 'FAILED', error_code: 'INVALID_CANDIDATE',
        attempt_state: 'RESPONSE', send_state: 'CONFIRMED',
      });
    }
  });

  it('never retries an ambiguous provider failure and reports real start evidence', async () => {
    const seeded = await h.seedRun();
    const model = makeModel(async () => {
      throw new APICallError({
        message: 'synthetic 500',
        url: 'https://synthetic.invalid/v1/generate',
        requestBodyValues: {},
        statusCode: 500,
        isRetryable: true,
      });
    });
    const result = await executeBoundedTaskCandidate(options(seeded, model));

    expect(result).toEqual({ status: 'FAILED', reason: 'EXECUTION_FAILED' });
    expect(model.doGenerateCalls).toHaveLength(1);
    expect((await h.inspectRun(seeded.run.runId)).rows[0]).toMatchObject({
      status: 'FAILED', error_code: 'EXECUTION_FAILED', attempt_count: 1,
      attempt_state: 'UNKNOWN', send_state: 'UNKNOWN', started_at: expect.any(Date), messages: 1,
    });
  });

  it('retries once only for a proven no-send DNS failure, then succeeds', async () => {
    const seeded = await h.seedRun();
    let calls = 0;
    const model = makeModel(async () => {
      calls += 1;
      if (calls === 1) {
        throw new APICallError({
          message: 'dns',
          url: 'https://synthetic.invalid/v1/generate',
          requestBodyValues: {},
          cause: Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }),
        });
      }
      return textResult(validCandidateText());
    });
    const result = await executeBoundedTaskCandidate(options(seeded, model));

    expect(result.status).toBe('SUCCESS');
    expect(model.doGenerateCalls).toHaveLength(2);
    expect((await h.inspectRun(seeded.run.runId)).rows[0]).toMatchObject({
      status: 'SUCCESS', attempt_count: 2, attempt_state: 'RESPONSE', send_state: 'CONFIRMED',
      reserved_input_tokens: 40, reserved_output_tokens: 20,
      measured_input_tokens: 12, measured_output_tokens: 5, messages: 1,
    });
  });

  it('rechecks revoked consent after a proven no-send failure and never reserves a retry', async () => {
    const seeded = await h.seedRun();
    let consentVersion = 'consent-v1';
    const model = makeModel(async () => {
      consentVersion = 'consent-v2';
      throw new APICallError({
        message: 'synthetic transient DNS failure',
        url: 'https://synthetic.invalid/v1/generate',
        requestBodyValues: {},
        cause: Object.assign(new Error('DNS failure'), { code: 'EAI_AGAIN' }),
      });
    });
    const result = await executeBoundedTaskCandidate(options(seeded, model, {
      currentOwnerBinding: async () => makeRequest(seeded.run, { consentVersion }),
    }));

    expect(result).toEqual({ status: 'STALE' });
    expect(model.doGenerateCalls).toHaveLength(1);
    expect((await h.inspectRun(seeded.run.runId)).rows[0]).toMatchObject({
      status: 'STALE', attempt_count: 1, attempt_state: 'NOT_SENT',
      send_state: 'NOT_SENT', outcome_reason: 'BINDING_STALE',
    });
  });

  it('terminalizes after a second proven no-send failure without a third call', async () => {
    const seeded = await h.seedRun();
    const model = makeModel(async () => {
      throw new APICallError({
        message: 'dns',
        url: 'https://synthetic.invalid/v1/generate',
        requestBodyValues: {},
        cause: Object.assign(new Error('getaddrinfo EAI_AGAIN'), { code: 'EAI_AGAIN' }),
      });
    });
    const result = await executeBoundedTaskCandidate(options(seeded, model));

    expect(result).toEqual({ status: 'FAILED', reason: 'EXECUTION_FAILED' });
    expect(model.doGenerateCalls).toHaveLength(2);
    expect((await h.inspectRun(seeded.run.runId)).rows[0]).toMatchObject({
      status: 'FAILED', error_code: 'EXECUTION_FAILED', attempt_count: 2, attempt_state: 'NOT_SENT', messages: 1,
    });
  });

  it('does not retry an unclassified error even when the SDK would mark it retryable', async () => {
    const seeded = await h.seedRun();
    const model = makeModel(async () => { throw new Error('synthetic opaque transport failure'); });
    const result = await executeBoundedTaskCandidate(options(seeded, model));

    expect(result).toEqual({ status: 'FAILED', reason: 'EXECUTION_FAILED' });
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it('refuses mismatched route/model capabilities before any dispatch', async () => {
    for (const [route, model] of [
      [makeRoute({ provider: 'other-provider' }), makeModel(async () => textResult(validCandidateText()))],
      [makeRoute({ fallbackPolicy: 'APPROVED_MODEL_ONLY' }), makeModel(async () => textResult(validCandidateText()))],
      [makeRoute({ toolCalling: true }), makeModel(async () => textResult(validCandidateText()))],
      [makeRoute(), 'opaque-provider-model-id'],
    ] as const) {
      const seeded = await h.seedRun();
      const result = await executeBoundedTaskCandidate(options(seeded, model, { route }));
      expect(result).toEqual({ status: 'FAILED', reason: 'EXECUTION_FAILED' });
      if (typeof model !== 'string') expect(model.doGenerateCalls).toHaveLength(0);
      expect((await h.inspectRun(seeded.run.runId)).rows[0]).toMatchObject({
        status: 'FAILED', error_code: 'EXECUTION_FAILED', attempt_count: 0, started_at: null, messages: 1,
      });
    }
  });

  it('refuses an exhausted cost budget before any dispatch', async () => {
    const seeded = await h.seedRun({ costLimit: 1 });
    const model = makeModel(async () => textResult(validCandidateText()));
    const result = await executeBoundedTaskCandidate(options(seeded, model, {
      spent: { amount: 0.8, currency: 'CNY', unit: 'MICRO' },
      estimate: { amount: 0.30000000000000004, currency: 'CNY', unit: 'MICRO' },
    }));

    expect(result).toEqual({ status: 'FAILED', reason: 'BUDGET_EXHAUSTED' });
    expect(model.doGenerateCalls).toHaveLength(0);
    expect((await h.inspectRun(seeded.run.runId)).rows[0]).toMatchObject({
      status: 'FAILED', error_code: 'BUDGET_EXHAUSTED', attempt_count: 0, started_at: null, messages: 1,
    });
  });

  it('does not dispatch when the caller aborts before the outbound boundary', async () => {
    const seeded = await h.seedRun();
    const model = makeModel(async () => textResult(validCandidateText()));
    const controller = new AbortController();
    controller.abort();
    const result = await executeBoundedTaskCandidate(options(seeded, model, { signal: controller.signal }));

    expect(result).toEqual({ status: 'INTERRUPTED', reason: 'CANCELLED' });
    expect(model.doGenerateCalls).toHaveLength(0);
    expect((await h.inspectRun(seeded.run.runId)).rows[0]).toMatchObject({
      status: 'INTERRUPTED', outcome_reason: 'CANCELLED', attempt_count: 0, started_at: null, messages: 1,
    });
  });

  it.each([[1, 0], [2, 0], [3, 1]])('honors cancellation during owner read %i', async (abortOnRead, calls) => {
    const seeded = await h.seedRun();
    const model = makeModel(async () => textResult(validCandidateText()));
    const controller = new AbortController();
    let reads = 0;
    const result = await executeBoundedTaskCandidate(options(seeded, model, {
      signal: controller.signal,
      currentOwnerBinding: async () => {
        if (++reads === abortOnRead) controller.abort();
        return makeRequest(seeded.run);
      },
    }));

    expect(result).toEqual({ status: 'INTERRUPTED', reason: 'CANCELLED' });
    expect(model.doGenerateCalls).toHaveLength(calls);
    expect((await h.inspectRun(seeded.run.runId)).rows[0]).toMatchObject({
      status: 'INTERRUPTED', outcome_reason: 'CANCELLED',
    });
  });

  it('treats a fresh authoritative binding mismatch as STALE before dispatch', async () => {
    const seeded = await h.seedRun();
    const model = makeModel(async () => textResult(validCandidateText()));
    const result = await executeBoundedTaskCandidate(options(seeded, model, {
      currentOwnerBinding: async () => makeRequest(seeded.run, { contextRevision: 'context-v2' }),
    }));

    expect(result).toEqual({ status: 'STALE' });
    expect(model.doGenerateCalls).toHaveLength(0);
    expect((await h.inspectRun(seeded.run.runId)).rows[0]).toMatchObject({
      status: 'STALE', outcome_reason: 'BINDING_STALE', attempt_count: 0, started_at: null, messages: 1,
    });
  });

  it('does not resurrect a run after a terminal SUCCESS', async () => {
    const seeded = await h.seedRun();
    const model = makeModel(async () => textResult(validCandidateText()));
    expect((await executeBoundedTaskCandidate(options(seeded, model))).status).toBe('SUCCESS');
    const again = await executeBoundedTaskCandidate(options(seeded, model));

    expect(again).toEqual({ status: 'NOT_CLAIMED' });
    expect(model.doGenerateCalls).toHaveLength(1);
    expect((await h.inspectRun(seeded.run.runId)).rows[0]).toMatchObject({
      status: 'SUCCESS', attempt_count: 1, messages: 1,
    });
  });

  it('keeps the stored authority binding identical to the dispatched request authority', async () => {
    const seeded = await h.seedRun();
    const stored = await h.admin.query('SELECT task_binding FROM public.ai_runs WHERE id = $1', [seeded.run.runId]);
    expect(stored.rows[0].task_binding).toEqual(authorityBinding);
  });
});
