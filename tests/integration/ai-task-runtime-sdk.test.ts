import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executeBoundedTaskCandidate, type BoundedTaskExecution } from '../../apps/server/api/src/ai/task-runtime/execute.js';
import { transitionTaskRun } from '../../apps/server/api/src/ai/task-runtime/run-store.js';
import {
  buildHarness,
  candidateVocabulary,
  makeChain,
  makeModel,
  makeRequest,
  makeRoute,
  requiredSourceRefs,
  textResult,
  validCandidateText,
  type SeededRun,
} from '../helpers/task-runtime-sdk-harness.js';

let h: Awaited<ReturnType<typeof buildHarness>>;

beforeAll(async () => { h = await buildHarness('s31-a2-sdk-e2e'); });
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

function options(seeded: SeededRun, model: BoundedTaskExecution['model'], overrides: Partial<BoundedTaskExecution> = {}): BoundedTaskExecution {
  return {
    pool: h.runtime,
    request: makeRequest(seeded.run),
    route: makeRoute(),
    model,
    prompt: 'Return the closed bounded decision candidate.',
    currentOwnerBinding: async () => makeRequest(seeded.run),
    vocabulary: candidateVocabulary,
    requiredSourceRefs,
    chain: makeChain(),
    impact: 'ordinary',
    claimMs: 10_000,
    acceptedAtMs: seeded.acceptedAtMs,
    nowMs: () => seeded.acceptedAtMs + 5,
    budget,
    spent: { amount: 0, currency: 'CNY', unit: 'MICRO' },
    estimate: { amount: 0.25, currency: 'CNY', unit: 'MICRO' },
    ...overrides,
  } as BoundedTaskExecution;
}

async function waitFor(condition: () => boolean, timeoutMs = 2_000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error('condition not reached');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

function slowModel(delayMs: number) {
  return makeModel(async ({ abortSignal }) => {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, delayMs);
      const abort = () => {
        clearTimeout(timer);
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      };
      if (abortSignal?.aborted) abort();
      else abortSignal?.addEventListener('abort', abort, { once: true });
    });
    return textResult(validCandidateText());
  });
}

describe('A2 SDK + PostgreSQL E2E lifecycle', () => {
  it('commits a real SUCCESS with transport and database evidence matching, without domain mutation', async () => {
    const seeded = await h.seedRun();
    const before = await h.admin.query(
      'SELECT content FROM public.dialogue_messages WHERE id = $1', [seeded.run.messageId],
    );
    const caseBefore = await h.admin.query('SELECT version FROM public.cases WHERE id = $1', [seeded.run.caseId]);
    const model = makeModel(async () => textResult(validCandidateText()));
    const result = await executeBoundedTaskCandidate(options(seeded, model));

    expect(result.status).toBe('SUCCESS');
    expect(model.doGenerateCalls).toHaveLength(1);
    const { rows } = await h.inspectRun(seeded.run.runId);
    expect(rows[0]).toMatchObject({
      status: 'SUCCESS', attempt_count: model.doGenerateCalls.length, attempt_state: 'RESPONSE',
      send_state: 'CONFIRMED', error_code: null, outcome_reason: null,
      measured_input_tokens: 12, measured_output_tokens: 5, messages: 1,
    });
    const after = await h.admin.query(
      'SELECT content FROM public.dialogue_messages WHERE id = $1', [seeded.run.messageId],
    );
    expect(after.rows).toEqual(before.rows);
    const caseAfter = await h.admin.query('SELECT version FROM public.cases WHERE id = $1', [seeded.run.caseId]);
    expect(caseAfter.rows).toEqual(caseBefore.rows);
  });

  it('bounds a slow call with the per-call timeout and never fabricates a response', async () => {
    const seeded = await h.seedRun();
    const model = slowModel(5_000);
    const result = await executeBoundedTaskCandidate(options(seeded, model, {
      route: makeRoute({ operationalBudget: { ...makeRoute().operationalBudget, per_call_timeout_ms: 120 } }),
      chain: makeChain({ per_call_timeout_ms: 120 }),
    }));

    expect(result).toEqual({ status: 'FAILED', reason: 'TIMEOUT' });
    expect(model.doGenerateCalls).toHaveLength(1);
    expect((await h.inspectRun(seeded.run.runId)).rows[0]).toMatchObject({
      status: 'FAILED', error_code: 'TIMEOUT', attempt_count: 1, attempt_state: 'UNKNOWN',
      send_state: 'UNKNOWN', started_at: expect.any(Date), measured_input_tokens: null,
      measured_output_tokens: null, messages: 1,
    });
  });

  it('cancels a real in-flight dispatch and records INTERRUPTED without retry', async () => {
    const seeded = await h.seedRun();
    const model = slowModel(5_000);
    const controller = new AbortController();
    const pending = executeBoundedTaskCandidate(options(seeded, model, {
      signal: controller.signal,
      route: makeRoute({ operationalBudget: { ...makeRoute().operationalBudget, per_call_timeout_ms: 2_000 } }),
      chain: makeChain({ per_call_timeout_ms: 2_000, chain_deadline_ms: 5_000 }),
    }));
    await waitFor(() => model.doGenerateCalls.length === 1);
    controller.abort();
    const result = await pending;

    expect(result).toEqual({ status: 'INTERRUPTED', reason: 'CANCELLED' });
    expect(model.doGenerateCalls).toHaveLength(1);
    expect((await h.inspectRun(seeded.run.runId)).rows[0]).toMatchObject({
      status: 'INTERRUPTED', outcome_reason: 'CANCELLED', attempt_count: 1,
      attempt_state: 'UNKNOWN', started_at: expect.any(Date), messages: 1,
    });
  });

  it('discards a valid response when the authority binding is invalidated after return', async () => {
    const seeded = await h.seedRun();
    const model = makeModel(async () => textResult(validCandidateText()));
    let reads = 0;
    const result = await executeBoundedTaskCandidate(options(seeded, model, {
      currentOwnerBinding: async () => {
        reads += 1;
        return reads === 1 ? makeRequest(seeded.run) : makeRequest(seeded.run, { safetyVersion: 'safety-v2' });
      },
    }));

    expect(result).toEqual({ status: 'STALE' });
    expect(model.doGenerateCalls).toHaveLength(1);
    expect((await h.inspectRun(seeded.run.runId)).rows[0]).toMatchObject({
      status: 'STALE', outcome_reason: 'BINDING_STALE', attempt_count: 1, attempt_state: 'RESPONSE',
      send_state: 'CONFIRMED', measured_input_tokens: 12, measured_output_tokens: 5,
      started_at: expect.any(Date), messages: 1,
    });
  });

  it.each([
    [{ input: 21, output: 5 }],
    [{ input: 12, output: 11 }],
  ])('fails a real response whose measured usage exceeds the reserved attempt %o', async (usage) => {
    const seeded = await h.seedRun();
    const model = makeModel(async () => textResult(validCandidateText(), usage));
    const result = await executeBoundedTaskCandidate(options(seeded, model));

    expect(result).toEqual({ status: 'FAILED', reason: 'BUDGET_EXHAUSTED' });
    expect(model.doGenerateCalls).toHaveLength(1);
    expect((await h.inspectRun(seeded.run.runId)).rows[0]).toMatchObject({
      status: 'FAILED', error_code: 'BUDGET_EXHAUSTED', attempt_count: 1, attempt_state: 'RESPONSE',
      measured_input_tokens: usage.input, measured_output_tokens: usage.output, messages: 1,
    });
  });

  it('admits an exact decimal cost boundary and refuses one decimal step above it', async () => {
    const allowedRun = await h.seedRun({ costLimit: 1 });
    const allowedModel = makeModel(async () => textResult(validCandidateText()));
    const allowed = await executeBoundedTaskCandidate(options(allowedRun, allowedModel, {
      spent: { amount: 0.8, currency: 'CNY', unit: 'MICRO' },
      estimate: { amount: 0.2, currency: 'CNY', unit: 'MICRO' },
    }));
    expect(allowed.status).toBe('SUCCESS');
    expect(allowedModel.doGenerateCalls).toHaveLength(1);

    const refusedRun = await h.seedRun({ costLimit: 1 });
    const refusedModel = makeModel(async () => textResult(validCandidateText()));
    const refused = await executeBoundedTaskCandidate(options(refusedRun, refusedModel, {
      spent: { amount: 0.7, currency: 'CNY', unit: 'MICRO' },
      estimate: { amount: 0.30000000000000004, currency: 'CNY', unit: 'MICRO' },
    }));
    expect(refused).toEqual({ status: 'FAILED', reason: 'BUDGET_EXHAUSTED' });
    expect(refusedModel.doGenerateCalls).toHaveLength(0);
  });

  it('discards a late result after the claim expired and the run terminalized', async () => {
    const seeded = await h.seedRun();
    const model = slowModel(300);
    const pending = executeBoundedTaskCandidate(options(seeded, model, {
      claimMs: 50,
      route: makeRoute({ operationalBudget: { ...makeRoute().operationalBudget, per_call_timeout_ms: 2_000 } }),
      chain: makeChain({ per_call_timeout_ms: 2_000, chain_deadline_ms: 5_000 }),
    }));
    await waitFor(() => model.doGenerateCalls.length === 1);
    await h.admin.query('SELECT pg_sleep(0.08)');
    const expired = await transitionTaskRun(h.runtime, seeded.run, { kind: 'EXPIRE' });
    expect(expired).toMatchObject({ state: 'INTERRUPTED' });

    expect(await pending).toEqual({ status: 'LOST' });
    expect(model.doGenerateCalls).toHaveLength(1);
    expect((await h.inspectRun(seeded.run.runId)).rows[0]).toMatchObject({
      status: 'INTERRUPTED', outcome_reason: 'ABANDONED', attempt_count: 1,
      attempt_state: 'UNKNOWN', completed_at: expect.any(Date), messages: 1,
    });
  });

  it('rejects invalid fences and replayed terminal transitions without changing stored evidence', async () => {
    const seeded = await h.seedRun();
    const model = makeModel(async () => textResult(validCandidateText()));
    expect((await executeBoundedTaskCandidate(options(seeded, model))).status).toBe('SUCCESS');
    const { rows: [before] } = await h.inspectRun(seeded.run.runId);

    const fence = { generation: 1, token: '00000000-0000-4000-8000-000000000000' };
    expect(await transitionTaskRun(h.runtime, seeded.run, {
      kind: 'FINISH', fence, attempt: 1, status: 'FAILED', reason: 'TIMEOUT',
    })).toBeNull();
    await expect(transitionTaskRun(h.runtime, seeded.run, {
      kind: 'RESERVE', fence, attempt: 3, inputTokens: 1, outputTokens: 1,
      estimate: { amount: 0, currency: 'CNY', unit: 'MICRO' },
    })).rejects.toThrow('Invalid AI task run transition');

    expect((await h.inspectRun(seeded.run.runId)).rows[0]).toEqual(before);
    expect(await executeBoundedTaskCandidate(options(seeded, model))).toEqual({ status: 'NOT_CLAIMED' });
    expect(model.doGenerateCalls).toHaveLength(1);
  });
});
