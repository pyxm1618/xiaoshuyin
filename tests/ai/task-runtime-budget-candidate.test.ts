import { describe, expect, it } from 'vitest';
import { assessAttemptBudget } from '../../apps/server/api/src/ai/task-runtime/budget.js';
import { validateTaskCandidate } from '../../apps/server/api/src/ai/task-runtime/candidate.js';

const route = {
  max_foreground_calls: 3, max_retries: 1, per_call_timeout_ms: 200,
  chain_deadline_ms: 500, max_input_tokens: 500, max_output_tokens: 100,
  estimated_cost_limit: { amount: 100, currency: 'CNY', unit: 'MICRO' },
};
const chain = { ...route, max_foreground_calls: 2, max_input_tokens: 460 };
const request = {
  route, chain, impact: 'ordinary', nowMs: 350, acceptedAtMs: 0,
  maxContextTokens: 500, reservedOutputTokens: 50,
  inputTokens: 450, outputTokens: 50, priorChainCalls: 1, taskAttempts: 0,
  priorChainInputTokens: 10, priorChainOutputTokens: 50,
  priorChainRetries: 0, priorFailure: null,
  spent: { amount: 60, currency: 'CNY', unit: 'MICRO' },
  estimate: { amount: 40, currency: 'CNY', unit: 'MICRO' },
} as const;

describe('bounded task mechanics', () => {
  it('intersects limits and clamps timeout to the absolute deadline', () => {
    expect(assessAttemptBudget(request)).toEqual({ status: 'ALLOWED', timeoutMs: 150 });
    for (const changes of [
      { priorChainInputTokens: 11 }, { priorChainOutputTokens: 51 },
      { inputTokens: 451 }, { outputTokens: 51 }, { nowMs: 500 },
      { inputTokens: Number.MAX_SAFE_INTEGER }, { priorChainCalls: 2 },
      { estimate: null }, { spent: { ...request.spent, amount: 61 } },
      { estimate: { ...request.estimate, currency: 'USD' } },
    ]) expect(assessAttemptBudget({ ...request, ...changes }).status).toBe('REFUSED');
  });

  it.each([
    [0.8, 0.2, 1, 'ALLOWED'],
    [0.7, 0.30000000000000004, 1, 'REFUSED'],
    [1, Number.MIN_VALUE, 1, 'REFUSED'],
    [Number.MIN_VALUE, 0, Number.MIN_VALUE, 'ALLOWED'],
    [0, Number.NaN, 1, 'REFUSED'],
    [0, Infinity, 1, 'REFUSED'],
    [0, -0, 1, 'REFUSED'],
  ])('compares decimal spend %s plus %s against cap %s', (spent, estimate, cap, expected) => {
    const limit = { ...route.estimated_cost_limit, amount: cap };
    expect(assessAttemptBudget({
      ...request, route: { ...route, estimated_cost_limit: limit },
      chain: { ...chain, estimated_cost_limit: limit }, spent: { ...limit, amount: spent },
      estimate: { ...limit, amount: estimate },
    }).status).toBe(expected);
  });

  it('only retries a proven no-send transient failure, once', () => {
    const retry = { ...request, taskAttempts: 1, spent: { ...request.spent, amount: 20 } };
    expect(assessAttemptBudget({
      ...retry, spent: { ...retry.spent, amount: 21 }, priorFailure: 'TRANSIENT_NOT_SENT',
    }).status).toBe('REFUSED');
    expect(assessAttemptBudget({ ...retry, priorFailure: 'UNKNOWN' }).status).toBe('REFUSED');
    expect(assessAttemptBudget({ ...retry, priorFailure: 'TRANSIENT_NOT_SENT' }).status).toBe('ALLOWED');
    expect(assessAttemptBudget({
      ...retry, priorFailure: 'TRANSIENT_NOT_SENT', priorChainRetries: 1,
    }).status).toBe('REFUSED');
  });

  it('validates a closed candidate and compares exact source versions', () => {
    const source = { id: 'source-1', version: 'v2' };
    const shape = { actions: ['continue_assessment'], riskLevels: ['normal'], signals: [], evidence: [], responseModes: ['ask_one_question'] };
    const response = { candidate: {
      candidate_action: 'continue_assessment', risk: { level: 'normal', signals: [] },
      missing_evidence: [], proposed_assertions: [],
      response_policy: { mode: 'ask_one_question', streaming_allowed: true },
    }, sourceRefs: [source] };
    expect(validateTaskCandidate(response, shape, [source], [source])).toEqual({
      status: 'VALID', ...response,
    });
    for (const rejected of [
      { ...response, toolCalls: [] },
      { ...response, candidate: { ...response.candidate, next_node: 'x' } },
      { ...response, sourceRefs: [{ ...source, version: 'v1' }] },
      { ...response, sourceRefs: [] },
    ]) expect(validateTaskCandidate(rejected, shape, [source], [source])).toEqual({ status: 'INVALID' });
  });
});

it('requires a prior call for every retry, including the proposed retry', () => {
  const highest = { ...request, impact: 'highest', chain: route } as const;
  expect(assessAttemptBudget({
    ...highest, priorChainCalls: 0, taskAttempts: 1, priorFailure: 'TRANSIENT_NOT_SENT',
    spent: { ...request.spent, amount: 0 },
  }).status).toBe('REFUSED');
  expect(assessAttemptBudget({ ...highest, priorChainRetries: 1 }).status).toBe('REFUSED');
  const used = { ...highest, priorChainCalls: 2, priorChainRetries: 1 };
  expect(assessAttemptBudget(used).status).toBe('ALLOWED');
  expect(assessAttemptBudget({ ...used, priorChainRetries: 2 }).status).toBe('REFUSED');
  expect(assessAttemptBudget({ ...used, chain: { ...route, max_retries: 0 } }).status).toBe('REFUSED');
  expect(assessAttemptBudget({ ...used, route: { ...route, max_retries: 0 } }).status).toBe('REFUSED');
});
