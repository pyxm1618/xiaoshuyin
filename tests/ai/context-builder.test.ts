import pg from 'pg';
import { expect, it, vi } from 'vitest';
import { beginControlObservation, resolveControlledRouteBudget } from '../../apps/server/api/src/ai/context-builder/build.js';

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
