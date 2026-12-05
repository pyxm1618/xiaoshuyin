import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { bindTaskRequest, compareTaskRequest } from '../../apps/server/api/src/ai/task-runtime/contracts.js';

import { isPinnedModelIdentifier } from '../../apps/server/api/src/ai/task-model-registry/contracts.js';

const request = {
  runId: randomUUID(),
  messageId: randomUUID(),
  actorAccountId: randomUUID(),
  actorPersonId: randomUUID(),
  familyId: randomUUID(),
  caseId: randomUUID(),
  purpose: 'FAMILY_MANAGEMENT',
  taskName: 'extract_evidence',
  taskRole: 'bounded_decision',
  taskOwnerVersion: 'task-owner-v2',
  sessionEpoch: 0,
  sessionExpiresAt: '2026-12-05T12:00:00.000Z',
  caseVersion: 3,
  inputRevision: 1,
  contextRevision: 'context-v1',
  authorizationVersion: 'authorization-v2',
  policyVersion: 'policy-v3',
  scenePackageVersion: 'scene-v2',
  promptVersion: 'prompt-v4',
  modelRouteVersion: 'route-v2',
  consentVersion: 'consent-v2',
  safetyVersion: 'safety-v2',
  complianceVersion: 'compliance-v2',
  provider: 'test-provider',
  modelId: 'test-model',
  modelRevision: 'model-v1',
  sources: [{ id: randomUUID(), version: 'source-v1' }],
} as const;
const now = Date.parse('2026-12-05T11:00:00Z');

describe('internal AI task binding', () => {
  it('requires a matching current owner binding', () => {
    expect(bindTaskRequest(request, request, now)).toEqual({ status: 'CURRENT', request });
    for (const change of [
      { actorAccountId: randomUUID() }, { actorPersonId: randomUUID() },
      { familyId: randomUUID() }, { caseId: randomUUID() }, { messageId: randomUUID() },
      { runId: randomUUID() }, { taskRole: 'background_extract' },
      { taskName: 'risk_review' }, { taskOwnerVersion: 'task-owner-v3' },
    ]) {
      expect(compareTaskRequest(request, { ...request, ...change }, now)).toBe('STALE');
    }
    expect(compareTaskRequest(request, { ...request, purpose: 'OTHER' }, now)).toBe('UNKNOWN');
  });

  it('refuses missing authority, corrected and removed sources, and expired sessions', () => {
    expect(compareTaskRequest(request, { ...request, policyVersion: undefined }, now)).toBe('UNKNOWN');
    expect(compareTaskRequest(request, { ...request, policyVersion: 'UNKNOWN' }, now)).toBe('UNKNOWN');
    expect(compareTaskRequest(request, { ...request, sources: [] }, now)).toBe('STALE');
    expect(compareTaskRequest(request, {
      ...request, sources: [{ ...request.sources[0], version: 'source-v2' }],
    }, now)).toBe('STALE');
    expect(compareTaskRequest(request, request, Date.parse(request.sessionExpiresAt))).toBe('STALE');
  });

  it('discards any unknown or sensitive fields without returning their values', () => {
    expect(bindTaskRequest({ ...request, body: 'SENSITIVE_INTERNAL_BODY' }, request, now))
      .toEqual({ status: 'UNKNOWN' });
    expect(bindTaskRequest({ ...request, sources: [{ ...request.sources[0], body: 'PRIVATE' }] }, request, now))
      .toEqual({ status: 'UNKNOWN' });
  });

  it.each([
    ['synthetic-model@r1', true], ['Provider:model/build@R2', true], ['r'.repeat(160), true],
    ['https:model-v1', false], ['provider:model/latest', false], ['provider:model@CURRENT', false],
    ['unversioned', false], ['unpinned', false], ['model//v1', false], ['model@', false], ['model\n', false],
  ] as const)('preserves Slice 28 pin %j acceptance (%s)', (pin, accepted) => {
    expect(isPinnedModelIdentifier(pin)).toBe(accepted);
    for (const field of ['modelId', 'modelRevision'] as const) {
      const exact = { ...request, [field]: pin };
      expect(bindTaskRequest(exact, exact, now))
        .toEqual(accepted ? { status: 'CURRENT', request: exact } : { status: 'UNKNOWN' });
    }
  });
  it('sets a local pin size ceiling independently of Slice 28 syntax', () => {
    const boundaryPin = 'vendor:model@' + 'r'.repeat(499);
    expect(boundaryPin).toHaveLength(512);
    for (const field of ['modelId', 'modelRevision'] as const) {
      const bounded = { ...request, [field]: boundaryPin };
      const oversized = { ...request, [field]: boundaryPin + 'r' };
      expect(isPinnedModelIdentifier(oversized[field])).toBe(true);
      expect(bindTaskRequest(bounded, bounded, now)).toEqual({ status: 'CURRENT', request: bounded });
      expect(bindTaskRequest(oversized, oversized, now)).toEqual({ status: 'UNKNOWN' });
    }
  });

});
