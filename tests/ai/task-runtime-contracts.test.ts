import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { bindTaskRequest, compareTaskRequest } from '../../apps/server/api/src/ai/task-runtime/contracts.js';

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
});
