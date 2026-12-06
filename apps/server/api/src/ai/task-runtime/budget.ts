import type { EstimatedCostLimit, OperationalBudget } from '../task-model-registry/index.js';

type AttemptBudget = {
  route: OperationalBudget;
  chain: OperationalBudget;
  impact: 'ordinary' | 'highest';
  acceptedAtMs: number;
  nowMs: number;
  maxContextTokens: number;
  reservedOutputTokens: number;
  inputTokens: number;
  outputTokens: number;
  priorChainInputTokens: number;
  priorChainOutputTokens: number;
  priorChainCalls: number;
  priorChainRetries: number;
  taskAttempts: number;
  priorFailure: 'TRANSIENT_NOT_SENT' | 'UNKNOWN' | null;
  spent: EstimatedCostLimit | null;
  estimate: EstimatedCostLimit | null;
};

type BudgetDecision = { status: 'ALLOWED'; timeoutMs: number } | { status: 'REFUSED' };

// pg sends the canonical decimal spelling of a JS number to PostgreSQL numeric.
function decimalCost(amount: number): bigint {
  const [mantissa, exponent = '0'] = String(amount).split('e');
  const [whole, fraction = ''] = mantissa!.split('.');
  // 324 decimal places cover the smallest positive finite JavaScript number.
  return BigInt(whole + fraction) * 10n ** BigInt(324 + Number(exponent) - fraction.length);
}

function validCost(cost: EstimatedCostLimit | null): cost is EstimatedCostLimit {
  return !!cost && Number.isFinite(cost.amount) && cost.amount >= 0 && !Object.is(cost.amount, -0) &&
    cost.amount <= Number.MAX_SAFE_INTEGER &&
    typeof cost.currency === 'string' && /^[A-Z]{3}$/.test(cost.currency) &&
    typeof cost.unit === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(cost.unit);
}

export function assessAttemptBudget(input: AttemptBudget): BudgetDecision {
  const { route, chain, impact, acceptedAtMs, nowMs, maxContextTokens, reservedOutputTokens,
    inputTokens, outputTokens, priorChainInputTokens, priorChainOutputTokens, priorChainCalls,
    priorChainRetries, taskAttempts, priorFailure,
    spent, estimate } = input;
  const refused = { status: 'REFUSED' } as const;
  if (!route || !chain || (impact !== 'ordinary' && impact !== 'highest')) return refused;

  const limits = [route, chain];
  const positiveValues = [maxContextTokens, reservedOutputTokens, inputTokens, outputTokens,
    ...limits.flatMap(limit => [
      limit.max_foreground_calls, limit.per_call_timeout_ms, limit.chain_deadline_ms,
      limit.max_input_tokens, limit.max_output_tokens,
    ])];
  const counters = [acceptedAtMs, nowMs, priorChainCalls, priorChainRetries, taskAttempts,
    priorChainInputTokens, priorChainOutputTokens, route.max_retries, chain.max_retries];
  if (positiveValues.some(value => !Number.isSafeInteger(value) || value <= 0) ||
      counters.some(value => !Number.isSafeInteger(value) || value < 0) ||
      nowMs < acceptedAtMs || priorChainRetries > priorChainCalls) return refused;

  const maxCalls = Math.min(route.max_foreground_calls, chain.max_foreground_calls, impact === 'highest' ? 3 : 2);
  const maxRetries = Math.min(route.max_retries, chain.max_retries, 1);
  if (priorChainCalls >= maxCalls || taskAttempts > 1 ||
      (taskAttempts === 0 && priorFailure !== null) ||
      (taskAttempts === 1 && (priorFailure !== 'TRANSIENT_NOT_SENT' || priorChainRetries >= maxRetries))) {
    return refused;
  }

  if (inputTokens > Math.min(route.max_input_tokens, chain.max_input_tokens - priorChainInputTokens,
        maxContextTokens - reservedOutputTokens) ||
      outputTokens > Math.min(route.max_output_tokens, chain.max_output_tokens - priorChainOutputTokens,
        reservedOutputTokens)) {
    return refused;
  }

  const costs = [spent, estimate, route.estimated_cost_limit, chain.estimated_cost_limit];
  if (!validCost(spent) || !validCost(estimate) || costs.some(cost => !validCost(cost) ||
      cost.currency !== estimate.currency || cost.unit !== estimate.unit)) return refused;
  const costLimit = Math.min(route.estimated_cost_limit.amount, chain.estimated_cost_limit.amount);
  if (decimalCost(spent.amount) + BigInt(taskAttempts + 1) * decimalCost(estimate.amount) > decimalCost(costLimit)) return refused;

  const deadlineMs = Math.min(route.chain_deadline_ms, chain.chain_deadline_ms);
  const timeoutMs = Math.min(route.per_call_timeout_ms, chain.per_call_timeout_ms, deadlineMs - (nowMs - acceptedAtMs));
  return timeoutMs > 0 ? { status: 'ALLOWED', timeoutMs } : refused;
}
