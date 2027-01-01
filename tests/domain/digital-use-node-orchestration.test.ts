import { describe, expect, it } from 'vitest';
import {
  assertNodeCasePreconditions,
  requireResolvedRoute,
} from '../../apps/server/api/src/services/digital-use-node-response.js';

describe('T1209 canonical node orchestration guards', () => {
  const node = {
    nodeCode: 'A1001',
    stream: 'ASSESSMENT' as const,
  };
  const row = {
    status: 'OPEN' as const,
    phase: 'ASSESSMENT' as const,
    is_primary: true,
    version: 7,
  };

  it('enforces the current primary/open/version tuple with a monotonic minimum Case phase', () => {
    expect(() => assertNodeCasePreconditions(row, node, 7)).not.toThrow();
    expect(() =>
      assertNodeCasePreconditions({ ...row, is_primary: false }, node, 7)
    ).toThrow('CASE_NOT_PRIMARY');
    expect(() =>
      assertNodeCasePreconditions({ ...row, version: 8 }, node, 7)
    ).toThrow('STALE_CASE_VERSION');
    expect(() =>
      assertNodeCasePreconditions(
        { ...row, phase: 'PROBLEM_FORMULATION' },
        node,
        7
      )
    ).not.toThrow();
    expect(() =>
      assertNodeCasePreconditions({ ...row, phase: 'INTAKE' }, node, 7)
    ).toThrow('CASE_PHASE_CONFLICT');
    expect(() =>
      assertNodeCasePreconditions({ ...row, status: 'WAITING' }, node, 7)
    ).toThrow('CASE_NOT_OPEN');
  });

  it('accepts only resolved Slice 11 router outcomes', () => {
    expect(
      requireResolvedRoute({
        kind: 'NODE_ROUTE',
        authority: 'TOPOLOGY_ONLY',
        fromNodeCode: 'A1001',
        nextNodeCode: '01002',
        reasonCode: 'A1001_ASSESSMENT_COMPLETE',
        packageVersion: 'v1',
      })
    ).toEqual({
      kind: 'NODE',
      nextNodeCode: '01002',
      reasonCode: 'A1001_ASSESSMENT_COMPLETE',
    });

    expect(() =>
      requireResolvedRoute({
        kind: 'UNKNOWN',
        authority: 'TOPOLOGY_ONLY',
        fromNodeCode: 'A1001',
        code: 'UNKNOWN_OR_UNSUPPORTED_CONDITION',
        packageVersion: 'v1',
      })
    ).toThrow('UNKNOWN_OR_UNSUPPORTED_CONDITION');

    expect(() =>
      requireResolvedRoute({
        kind: 'BLOCKED',
        authority: 'TOPOLOGY_ONLY',
        fromNodeCode: 'A1001',
        code: 'NO_APPROVED_ROUTE',
        packageVersion: 'v1',
      })
    ).toThrow('NO_APPROVED_ROUTE');
  });
});

it('M1 maps a real missing current understanding to the existing 409 and never disguises an unexpected DB error', async () => {
  const {assertCurrentDigitalUseProblemFormulation} = await import('../../apps/server/api/src/services/digital-use-case-lifecycle.js');
  const caseId='00000000-0000-7000-8000-000000000004';
  const tx={query:async()=>({rows:[]})};
  await expect(assertCurrentDigitalUseProblemFormulation(tx as never,caseId)).rejects.toMatchObject({
    code:'PROBLEM_FORMULATION_REQUIRED',statusCode:409
  });
  const fault=Object.assign(new Error('synthetic real DB failure boundary'),{code:'XX000'});
  await expect(assertCurrentDigitalUseProblemFormulation({query:async()=>{throw fault}} as never,caseId)).rejects.toBe(fault);
});
