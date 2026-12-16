import { createServer } from 'node:http';
import { once } from 'node:events';
import pg from 'pg';
import { APICallError } from '../../apps/server/api/node_modules/ai/dist/index.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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

function options(seeded: SeededRun, model: ReturnType<BoundedTaskExecution['createModel']>, overrides: Partial<BoundedTaskExecution> = {}): BoundedTaskExecution {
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
  } as BoundedTaskExecution;
}

async function waitFor(condition: () => boolean, timeoutMs = 2_000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error('condition not reached');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

type QueryInvocation = () => Promise<unknown>;
type QueryControl = (statement: string, values: readonly unknown[], invoke: QueryInvocation) => Promise<unknown> | undefined;

/**
 * Test-only transaction client boundary. It exposes the exact moments a
 * cancellation can become effective relative to the terminal PostgreSQL work:
 * before the write is issued, while the write is in flight, and after the
 * write has returned but before the transaction commits.
 */
function controlledPool(base: pg.Pool, onQuery: QueryControl): pg.Pool {
  return {
    connect: async () => {
      const client = await base.connect();
      return new Proxy(client, {
        get(target, property) {
          if (property === 'query') {
            return async (text: unknown, ...rest: unknown[]) => {
              const statement = typeof text === 'string' ? text : String((text as { text?: unknown })?.text ?? '');
              const values = Array.isArray(rest[0]) ? (rest[0] as unknown[]) : [];
              const invoke: QueryInvocation = () =>
                Promise.resolve((target.query as (...args: unknown[]) => unknown).apply(target, [text, ...rest]));
              const override = onQuery(statement, values, invoke);
              return override === undefined ? invoke() : override;
            };
          }
          const value = Reflect.get(target, property, target);
          return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
      });
    },
  } as unknown as pg.Pool;
}

const isSuccessFinish = (statement: string, values: readonly unknown[]) =>
  statement.includes('app.transition_ai_task_run_evidence') && values[3] === 'FINISH' && values[7] === 'SUCCESS';

/** Wait until the executor is actually blocked on a database lock for the given statement. */
async function waitForBlockedQuery(admin: pg.Pool, needle: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { rows } = await admin.query(
      `SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%' || $1 || '%'`,
      [needle],
    );
    if (rows[0].waiting > 0) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(`executor never blocked on ${needle}`);
}

async function expectCancelledWithResponseEvidence(seeded: SeededRun, result: unknown, model: ReturnType<typeof makeModel>) {
  expect(result).toEqual({ status: 'INTERRUPTED', reason: 'CANCELLED' });
  expect(model.doGenerateCalls).toHaveLength(1);
  expect((await h.inspectRun(seeded.run.runId)).rows[0]).toMatchObject({
    status: 'INTERRUPTED', outcome_reason: 'CANCELLED', error_code: null,
    attempt_state: 'RESPONSE', send_state: 'CONFIRMED', attempt_count: 1,
    measured_input_tokens: 12, measured_output_tokens: 5, messages: 1,
    started_at: expect.any(Date), completed_at: expect.any(Date),
  });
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
  it('settles a disconnected reservation on redelivery without reading sources or sending again', async () => {
    const seeded = await h.seedRun();
    const first = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    try {
      const fence = await transitionTaskRun(first, seeded.run, { kind: 'CLAIM', claimMs: 2000 });
      if (!fence?.token) throw new Error('Missing first claim');
      expect(await transitionTaskRun(first, seeded.run, {
        kind: 'RESERVE', fence, attempt: 1, inputTokens: 20, outputTokens: 10,
        estimate: { amount: 0.25, currency: 'CNY', unit: 'MICRO' },
      })).toMatchObject({ attempts: 1 });
    } finally {
      await first.end();
    }
    const model = makeModel([]);
    const currentOwnerBinding = vi.fn(async () => makeRequest(seeded.run));
    const retry = () => executeBoundedTaskCandidate(options(seeded, model, { currentOwnerBinding }));
    await h.admin.query(
      'SELECT pg_sleep(greatest(0,extract(epoch FROM claim_until-clock_timestamp()))) FROM ai_runs WHERE id=$1',
      [seeded.run.runId],
    );
    expect(await retry()).toEqual({ status: 'NOT_CLAIMED' });
    const settled = (await h.inspectRun(seeded.run.runId)).rows[0];
    expect(settled).toMatchObject({
      status: 'INTERRUPTED', outcome_reason: 'ABANDONED', attempt_count: 1,
      attempt_state: 'UNKNOWN', messages: 1, completed_at: expect.any(Date),
    });
    expect((await h.admin.query('SELECT message_id, claim_token, claim_until FROM ai_runs WHERE id=$1',
      [seeded.run.runId])).rows).toEqual([{ message_id: seeded.run.messageId, claim_token: null, claim_until: null }]);
    expect(await retry()).toEqual({ status: 'NOT_CLAIMED' });
    expect((await h.inspectRun(seeded.run.runId)).rows[0]).toEqual(settled);
    expect(currentOwnerBinding).not.toHaveBeenCalled();
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it('settles overdue runs without touching live claims and propagates expiry failures', async () => {
    const live = await h.seedRun();
    const model = makeModel([]);
    const currentOwnerBinding = vi.fn(async () => makeRequest(live.run));
    const claim = await transitionTaskRun(h.runtime, live.run, { kind: 'CLAIM', claimMs: 30000 });
    expect(claim?.token).toBeTruthy();
    const before = (await h.inspectRun(live.run.runId)).rows[0];
    expect(await executeBoundedTaskCandidate(options(live, model, { currentOwnerBinding })))
      .toEqual({ status: 'NOT_CLAIMED' });
    expect((await h.inspectRun(live.run.runId)).rows[0]).toEqual(before);
    expect((await h.admin.query('SELECT claim_token FROM ai_runs WHERE id=$1', [live.run.runId])).rows)
      .toEqual([{ claim_token: claim!.token }]);

    const overdue = await h.seedRun({ deadlineMs: 100 });
    await h.admin.query(
      'SELECT pg_sleep(greatest(0,extract(epoch FROM deadline_at-clock_timestamp()))) FROM ai_runs WHERE id=$1',
      [overdue.run.runId],
    );
    const failure = new Error('expiry unavailable');
    const pool = controlledPool(h.runtime, (_statement, values) =>
      values[3] === 'EXPIRE' ? Promise.reject(failure) : undefined);
    await expect(executeBoundedTaskCandidate(options(overdue, model, { pool, currentOwnerBinding })))
      .rejects.toBe(failure);
    expect(await executeBoundedTaskCandidate(options(overdue, model, { currentOwnerBinding })))
      .toEqual({ status: 'NOT_CLAIMED' });
    expect((await h.inspectRun(overdue.run.runId)).rows[0]).toMatchObject({
      status: 'FAILED', error_code: 'TIMEOUT', attempt_count: 0, messages: 1, completed_at: expect.any(Date),
    });
    expect(currentOwnerBinding).not.toHaveBeenCalled();
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it('never sends a second physical POST after a redirect', async () => {
    const seeded = await h.seedRun();
    const posts: string[] = [];
    const server = createServer((request, response) => {
      if (request.method === 'POST') posts.push(request.url ?? '');
      request.resume();
      if (request.url === '/generate') response.writeHead(307, { location: '/redirected' });
      response.end();
    });
    server.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected loopback TCP address');
      let model: ReturnType<typeof makeModel>;
      const createModel: BoundedTaskExecution['createModel'] = transport => model = makeModel(async ({ abortSignal }) => {
        await transport(`http://127.0.0.1:${address.port}/generate`, {
          method: 'POST', body: '{}', signal: abortSignal,
        });
        return textResult(validCandidateText());
      });

      const result = await executeBoundedTaskCandidate(options(seeded, makeModel([]), { createModel }));
      expect(result).toEqual({ status: 'FAILED', reason: 'EXECUTION_FAILED' });
      expect(model!.doGenerateCalls).toHaveLength(1);
      expect(posts).toEqual(['/generate']);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it('retains persisted provenance when the proposed and current bindings have drifted together', async () => {
    const seeded = await h.seedRun();
    const model = makeModel(async () => textResult(validCandidateText()));
    const request = makeRequest(seeded.run, { inputRevision: 2, sources: [{ id: 'source-1', version: 'v2' }] });
    const result = await executeBoundedTaskCandidate(options(seeded, model, {
      request, currentOwnerBinding: async () => request,
    }));
    expect(result).toEqual({ status: 'STALE' });
    expect(model.doGenerateCalls).toHaveLength(0);
    const { rows: [row] } = await h.admin.query('SELECT status, task_binding FROM ai_runs WHERE id = $1', [request.runId]);
    expect(row).toMatchObject({ status: 'STALE', task_binding: { inputRevision: 1, sources: requiredSourceRefs } });
  });

  it('does not dispatch a reserved attempt after PostgreSQL terminalizes it', async () => {
    const seeded = await h.seedRun({ deadlineMs: 300 });
    const model = makeModel(async () => textResult(validCandidateText()));
    let reads = 0;
    const result = await executeBoundedTaskCandidate(options(seeded, model, {
      currentOwnerBinding: async () => {
        if (++reads === 2) {
          await h.admin.query('SELECT pg_sleep(0.32)');
          expect(await transitionTaskRun(h.runtime, seeded.run, { kind: 'EXPIRE' }))
            .toMatchObject({ state: 'FAILED', reason: 'TIMEOUT' });
        }
        return makeRequest(seeded.run);
      },
    }));
    expect(result).toEqual({ status: 'LOST' });
    expect(model.doGenerateCalls).toHaveLength(0);
    expect((await h.inspectRun(seeded.run.runId)).rows[0]).toMatchObject({
      status: 'FAILED', attempt_count: 1, error_code: 'TIMEOUT', started_at: null,
    });
  });

  it('retains partial measured usage and fails the known overflowing dimension', async () => {
    const seeded = await h.seedRun();
    const model = makeModel(async () => {
      const response = textResult(validCandidateText(), { input: 21, output: 0 });
      return { ...response, usage: { ...response.usage, outputTokens: {
        total: undefined, text: undefined, reasoning: undefined,
      } } };
    });
    expect(await executeBoundedTaskCandidate(options(seeded, model)))
      .toEqual({ status: 'FAILED', reason: 'BUDGET_EXHAUSTED' });
    expect(model.doGenerateCalls).toHaveLength(1);
    expect((await h.inspectRun(seeded.run.runId)).rows[0]).toMatchObject({
      status: 'FAILED', attempt_state: 'RESPONSE', send_state: 'CONFIRMED',
      measured_input_tokens: 21, measured_output_tokens: null,
    });
  });

  it('does not retry after a physical POST followed by a DNS-shaped adapter error', async () => {
    const seeded = await h.seedRun();
    let posts = 0;
    const server = createServer((request, response) => {
      if (request.method === 'POST') posts += 1;
      request.resume();
      response.end('{}');
    });
    server.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected loopback TCP address');
      const url = `http://127.0.0.1:${address.port}/generate`;
      const createModel: BoundedTaskExecution['createModel'] = transport => makeModel(async () => {
        const response = await transport(url, { method: 'POST', body: '{}' });
        await response.text();
        throw new APICallError({
          message: 'synthetic subsequent adapter error', url, requestBodyValues: {},
          cause: Object.assign(new Error('DNS failure'), { code: 'ENOTFOUND' }),
        });
      });
      expect(await executeBoundedTaskCandidate(options(seeded, makeModel([]), { createModel })))
        .toEqual({ status: 'FAILED', reason: 'EXECUTION_FAILED' });
      expect(posts).toBe(1);
      expect((await h.inspectRun(seeded.run.runId)).rows[0]).toMatchObject({
        status: 'FAILED', attempt_count: 1, attempt_state: 'UNKNOWN', send_state: 'CONFIRMED',
      });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it('uses the PostgreSQL acceptance clock when the application wall clock is behind', async () => {
    const seeded = await h.seedRun();
    const model = makeModel(async () => textResult(validCandidateText()));
    const realNow = Date.now;
    const now = vi.spyOn(Date, 'now').mockImplementation(() => realNow() - 70);
    try {
      expect((await executeBoundedTaskCandidate(options(seeded, model))).status).toBe('SUCCESS');
    } finally {
      now.mockRestore();
    }
    expect(model.doGenerateCalls).toHaveLength(1);
    expect((await h.inspectRun(seeded.run.runId)).rows[0]).toMatchObject({ status: 'SUCCESS' });
  });

  it.each([
    ['input tokens', makeChain({ max_input_tokens: 30 }), 0],
    ['output tokens', makeChain({ max_output_tokens: 15 }), 0],
    ['estimated cost', makeChain(), 0.7],
  ] as const)('counts the first reservation against retry %s', async (_dimension, chain, amount) => {
    const seeded = await h.seedRun({ costLimit: 1 });
    const model = makeModel(async () => {
      throw new APICallError({
        message: 'synthetic transient pre-transport failure',
        url: 'http://localhost/generate', requestBodyValues: {},
        cause: Object.assign(new Error('DNS failure'), { code: 'EAI_AGAIN' }),
      });
    });
    const result = await executeBoundedTaskCandidate(options(seeded, model, {
      chain, spent: { currency: 'CNY', unit: 'MICRO', amount },
      estimate: { currency: 'CNY', unit: 'MICRO', amount: 0.2 },
    }));
    expect(result).toEqual({ status: 'FAILED', reason: 'BUDGET_EXHAUSTED' });
    expect(model.doGenerateCalls).toHaveLength(1);
    expect((await h.inspectRun(seeded.run.runId)).rows[0]).toMatchObject({
      status: 'FAILED', attempt_count: 1, send_state: 'NOT_SENT',
      reserved_input_tokens: 20, reserved_output_tokens: 10,
    });
  });

  it('commits a real SUCCESS with transport and database evidence matching, without domain mutation', async () => {
    const seeded = await h.seedRun();
    const before = await h.admin.query(
      'SELECT content FROM public.dialogue_messages WHERE id = $1', [seeded.run.messageId],
    );
    const caseBefore = await h.admin.query('SELECT version FROM public.cases WHERE id = $1', [seeded.run.caseId]);
    const model = makeModel(async () => {
      await h.admin.query('SELECT pg_sleep(0.025)');
      return textResult(validCandidateText());
    });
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
    if (result.status !== 'SUCCESS') throw new Error('Expected a committed candidate');
    const { rows: [stored] } = await h.inspectRun(seeded.run.runId);
    expect(result.completedAt).toBe(stored.completed_at.toISOString());
    expect(Date.parse(result.completedAt)).toBeGreaterThan(Date.parse(result.startedAt));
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
    const result = await executeBoundedTaskCandidate(options(seeded, model, {
      currentOwnerBinding: async () => model.doGenerateCalls.length === 0
        ? makeRequest(seeded.run) : makeRequest(seeded.run, { safetyVersion: 'safety-v2' }),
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
    const model = makeModel(async () => textResult(validCandidateText()));
    let terminalizedRun: Awaited<ReturnType<typeof h.inspectRun>>['rows'][number];
    const pool = controlledPool(h.runtime, (statement, values, invoke) => {
      if (!isSuccessFinish(statement, values)) return undefined;
      return (async () => {
        // The SDK response has passed validation and the post-return binding check.
        // Hold its real FINISH before SQL takes a row lock so another connection can expire it.
        const waited = await h.admin.query(
          `SELECT pg_sleep(GREATEST(0, extract(epoch FROM claim_until - clock_timestamp())))
             FROM public.ai_runs WHERE id = $1 AND claim_until IS NOT NULL`,
          [seeded.run.runId],
        );
        expect(waited.rowCount).toBe(1);
        const expired = await transitionTaskRun(h.runtime, seeded.run, { kind: 'EXPIRE' });
        expect(expired).toMatchObject({ state: 'INTERRUPTED' });
        [terminalizedRun] = (await h.inspectRun(seeded.run.runId)).rows;
        return invoke();
      })();
    });

    const result = await executeBoundedTaskCandidate(options(seeded, model, {
      pool,
      claimMs: 2_000,
      route: makeRoute({ operationalBudget: {
        ...makeRoute().operationalBudget, per_call_timeout_ms: 2_000, chain_deadline_ms: 5_000,
      } }),
      chain: makeChain({ per_call_timeout_ms: 2_000, chain_deadline_ms: 5_000 }),
    }));

    expect(result).toEqual({ status: 'LOST' });
    expect(terminalizedRun).toMatchObject({
      status: 'INTERRUPTED', outcome_reason: 'ABANDONED', attempt_count: 1,
      attempt_state: 'UNKNOWN', completed_at: expect.any(Date), messages: 1,
    });
    expect(await executeBoundedTaskCandidate(options(seeded, model))).toEqual({ status: 'NOT_CLAIMED' });
    expect(model.doGenerateCalls).toHaveLength(1);
    expect((await h.inspectRun(seeded.run.runId)).rows[0]).toEqual(terminalizedRun);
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

  // The three windows between the application's cancellation decision and the
  // durable COMMIT are exercised through the real scoped transaction helper.
  // A pre-commit cancellation must never commit SUCCESS or return a candidate.
  describe('pre-commit cancellation of the terminal success commit', () => {
    it.each([
      ['before the final terminal SQL is issued', (abort: () => void): QueryControl =>
        (statement, values, invoke) => {
          if (!isSuccessFinish(statement, values)) return undefined;
          abort();
          return invoke();
        }],
      ['while the terminal write is in flight', (abort: () => void): QueryControl =>
        (statement, values, invoke) => {
          if (!isSuccessFinish(statement, values)) return undefined;
          const pending = invoke();
          abort();
          return pending;
        }],
      ['after the terminal write returned but before COMMIT', (abort: () => void): QueryControl =>
        (statement, values, invoke) => {
          if (!isSuccessFinish(statement, values)) return undefined;
          return invoke().then(result => { abort(); return result; });
        }],
    ])('honours cancellation %s', async (_window, controlFor) => {
      const seeded = await h.seedRun();
      const model = makeModel(async () => textResult(validCandidateText()));
      const controller = new AbortController();
      const pool = controlledPool(h.runtime, controlFor(() => controller.abort()));

      const result = await executeBoundedTaskCandidate(options(seeded, model, {
        pool, signal: controller.signal,
      }));

      await expectCancelledWithResponseEvidence(seeded, result, model);
      expect(controller.signal.aborted).toBe(true);
      // The committed interruption is terminal: a replay cannot re-claim or revive it.
      const replayModel = makeModel(async () => textResult(validCandidateText()));
      expect(await executeBoundedTaskCandidate(options(seeded, replayModel))).toEqual({ status: 'NOT_CLAIMED' });
      expect(replayModel.doGenerateCalls).toHaveLength(0);
    });

    it('honours cancellation that arrives while the terminal write waits on a real row lock', async () => {
      const seeded = await h.seedRun();
      const controller = new AbortController();
      const blocker = await h.admin.connect();
      let released = false;
      const releaseRowLock = async () => {
        if (released) return;
        released = true;
        try {
          await blocker.query('ROLLBACK');
        } finally {
          blocker.release();
        }
      };
      // Take the row lock after the response is observed but before the terminal
      // transaction starts, so its CHECK_FINISH must wait on the database.
      const model = makeModel(async () => {
        await blocker.query('BEGIN');
        await blocker.query('SELECT id FROM public.ai_runs WHERE id = $1 FOR UPDATE', [seeded.run.runId]);
        return textResult(validCandidateText());
      });
      try {
        const pending = executeBoundedTaskCandidate(options(seeded, model, { signal: controller.signal }));
        await waitForBlockedQuery(h.admin, 'transition_ai_task_run_evidence');
        controller.abort();
        await releaseRowLock();
        const result = await pending;

        await expectCancelledWithResponseEvidence(seeded, result, model);
      } finally {
        await releaseRowLock();
      }
    });

    it('does not fabricate success for an authoritative over-budget failure when cancellation arrives', async () => {
      const seeded = await h.seedRun();
      const model = makeModel(async () => textResult(validCandidateText(), { input: 21, output: 5 }));
      const controller = new AbortController();
      const pool = controlledPool(h.runtime, (statement, values, invoke) => {
        if (!isSuccessFinish(statement, values)) return undefined;
        return invoke().then(result => { controller.abort(); return result; });
      });

      const result = await executeBoundedTaskCandidate(options(seeded, model, {
        pool, signal: controller.signal,
      }));

      // The row-locked budget decision is authoritative: no SUCCESS and no candidate.
      expect(result).toEqual({ status: 'FAILED', reason: 'BUDGET_EXHAUSTED' });
      expect((await h.inspectRun(seeded.run.runId)).rows[0]).toMatchObject({
        status: 'FAILED', error_code: 'BUDGET_EXHAUSTED', outcome_reason: null,
        attempt_state: 'RESPONSE', measured_input_tokens: 21,
      });
    });

    it('leaves a success commit untouched when cancellation arrives after it completed', async () => {
      const seeded = await h.seedRun();
      const model = makeModel(async () => textResult(validCandidateText()));
      const controller = new AbortController();

      const result = await executeBoundedTaskCandidate(options(seeded, model, { signal: controller.signal }));
      controller.abort();

      expect(result.status).toBe('SUCCESS');
      expect((await h.inspectRun(seeded.run.runId)).rows[0]).toMatchObject({ status: 'SUCCESS' });
    });
  });
});

it.each([
  [1, 1, 1, 1, false],
  [2, 2, 1, 1, false],
  [2, 1, 0, 1, false],
  [2, 1, 1, 0, false],
  [2, 1, 1, 1, true],
] as const)('checks retry history before reservation (calls %i, retries %i, route %i, chain %i)',
  async (calls, retries, routeRetries, chainRetries, allowed) => {
    const seeded = await h.seedRun();
    const model = makeModel(async () => textResult(validCandidateText()));
    const result = await executeBoundedTaskCandidate(options(seeded, model, {
      impact: 'highest',
      route: makeRoute({ operationalBudget: makeChain({ max_foreground_calls: 3, max_retries: routeRetries }) }),
      chain: makeChain({ max_foreground_calls: 3, max_retries: chainRetries }),
      budget: { ...budget, priorChainCalls: calls, priorChainRetries: retries,
        priorChainInputTokens: calls * 20, priorChainOutputTokens: calls * 10 },
      spent: { amount: calls * 0.25, currency: 'CNY', unit: 'MICRO' },
    }));
    if (allowed) expect(result.status).toBe('SUCCESS');
    else expect(result).toEqual({ status: 'FAILED', reason: 'BUDGET_EXHAUSTED' });
    expect(model.doGenerateCalls).toHaveLength(allowed ? 1 : 0);
    const { rows } = await h.admin.query(`
      SELECT attempt_count, reserved_input_tokens, reserved_output_tokens,
        reserved_estimated_cost::float8 AS reserved_cost, measured_input_tokens, measured_output_tokens
      FROM public.ai_runs WHERE id = $1
    `, [seeded.run.runId]);
    expect(rows[0]).toMatchObject(allowed
      ? { attempt_count: 1, reserved_input_tokens: 20, reserved_output_tokens: 10, reserved_cost: 0.25 }
      : { attempt_count: 0, reserved_input_tokens: 0, reserved_output_tokens: 0, reserved_cost: 0,
          measured_input_tokens: null, measured_output_tokens: null });
  });
