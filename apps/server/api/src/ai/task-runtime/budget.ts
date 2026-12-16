import type { EstimatedCostLimit, ModelRoute, OperationalBudget } from '../task-model-registry/index.js';
import { A2001_BUDGET_CONSTRAINTS, type A2001ExactMeasurement } from './contracts.js';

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
      nowMs < acceptedAtMs) return refused;

  const maxCalls = Math.min(route.max_foreground_calls, chain.max_foreground_calls, impact === 'highest' ? 3 : 2);
  const maxRetries = Math.min(route.max_retries, chain.max_retries, 1);
  // Prior calls include retries. A retry needs an original call, even when
  // the proposed attempt is the first retry in the chain.
  const retrying = taskAttempts === 1;
  if (priorChainCalls >= maxCalls || taskAttempts > 1 ||
      priorChainRetries + (retrying ? 1 : 0) > maxRetries ||
      ((priorChainRetries > 0 || retrying) && priorChainCalls <= priorChainRetries) ||
      (taskAttempts === 0 && priorFailure !== null) ||
      (retrying && priorFailure !== 'TRANSIENT_NOT_SENT')) {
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

export function computeA2001ConservativeEstimate(inputTokens: number): Readonly<{
  microCny: number;
  estimate: EstimatedCostLimit;
}> | null {
  if (!Number.isSafeInteger(inputTokens) || inputTokens <= 0 || inputTokens > A2001_BUDGET_CONSTRAINTS.maxInputTokens) {
    return null;
  }
  const microCny =
    inputTokens * A2001_BUDGET_CONSTRAINTS.inputMicroCnyPerToken +
    A2001_BUDGET_CONSTRAINTS.reservedOutputTokens * A2001_BUDGET_CONSTRAINTS.outputMicroCnyPerToken;
  const amount = microCny / 1_000_000;
  if (amount > A2001_BUDGET_CONSTRAINTS.costLimit.amount) return null;
  return Object.freeze({
    microCny,
    estimate: Object.freeze({
      amount,
      currency: A2001_BUDGET_CONSTRAINTS.costLimit.currency,
      unit: A2001_BUDGET_CONSTRAINTS.costLimit.unit,
    }),
  });
}

export function verifyA2001BudgetParameters(input: Readonly<{
  route: ModelRoute;
  chain: OperationalBudget;
  measurement: A2001ExactMeasurement;
  budget: Readonly<{
    inputTokens?: number;
    outputTokens: number;
    reservedOutputTokens: number;
    maxContextTokens: number;
    priorChainInputTokens: number;
    priorChainOutputTokens: number;
    priorChainCalls: number;
    priorChainRetries: number;
  }>;
  spent: EstimatedCostLimit | null;
  estimate: EstimatedCostLimit | null;
}>): { status: 'VALID' } | { status: 'REFUSED'; reason: string } {
  const { route, chain, measurement, budget, spent, estimate } = input;
  const conservative = computeA2001ConservativeEstimate(measurement.inputTokens);
  if (!conservative) return { status: 'REFUSED', reason: 'A2001_INPUT_EXCEEDS_CAP' };

  if (
    (budget.inputTokens !== undefined && budget.inputTokens !== measurement.inputTokens) ||
    budget.outputTokens !== A2001_BUDGET_CONSTRAINTS.reservedOutputTokens ||
    budget.reservedOutputTokens !== A2001_BUDGET_CONSTRAINTS.reservedOutputTokens ||
    budget.maxContextTokens !== A2001_BUDGET_CONSTRAINTS.maxContextTokens
  ) {
    return { status: 'REFUSED', reason: 'A2001_BUDGET_PARAMETER_MISMATCH' };
  }

  // Tighter chain limits that would drop output below the certified 512/502 format must fail closed.
  if (
    chain.max_output_tokens < A2001_BUDGET_CONSTRAINTS.reservedOutputTokens ||
    chain.max_input_tokens - budget.priorChainInputTokens < measurement.inputTokens ||
    chain.max_output_tokens - budget.priorChainOutputTokens < A2001_BUDGET_CONSTRAINTS.reservedOutputTokens ||
    chain.max_foreground_calls - budget.priorChainCalls < 1 ||
    route.operationalBudget.max_output_tokens !== A2001_BUDGET_CONSTRAINTS.reservedOutputTokens
  ) {
    return { status: 'REFUSED', reason: 'A2001_CHAIN_CANNOT_PRESERVE_CERTIFIED_FORMAT' };
  }

  if (
    !validCost(spent) ||
    !validCost(estimate) ||
    spent.currency !== A2001_BUDGET_CONSTRAINTS.costLimit.currency ||
    spent.unit !== A2001_BUDGET_CONSTRAINTS.costLimit.unit ||
    estimate.currency !== A2001_BUDGET_CONSTRAINTS.costLimit.currency ||
    estimate.unit !== A2001_BUDGET_CONSTRAINTS.costLimit.unit ||
    decimalCost(estimate.amount) < decimalCost(conservative.estimate.amount) ||
    decimalCost(estimate.amount) > decimalCost(A2001_BUDGET_CONSTRAINTS.costLimit.amount)
  ) {
    return { status: 'REFUSED', reason: 'A2001_COST_RESERVATION_INVALID' };
  }

  return { status: 'VALID' };
}
