import { createHash } from 'node:crypto';
import { vi } from 'vitest';
import { A2001_SEAM_VERSIONS } from '../../apps/server/api/src/ai/task-runtime/contracts.js';

export const workspaceBaseUrl = 'https://offline-fixture.cn-beijing.maas.aliyuncs.com/compatible-mode/v1';
const credential = 'a2001-offline-workspace-fixture';
const workspaceRecord = {
  authorizationId: 'offline-fixture-auth',
  configurationVersion: 'offline-fixture-v1',
  sourceVersion: 'offline-fixture-source-v1',
  credentialVersion: 'offline-fixture-credential-v1',
  workspace: 'offline-fixture',
  endpoint: workspaceBaseUrl + '/chat/completions',
  taskRole: 'bounded_decision',
  purpose: 'a2001_reply_intent',
  dataClass: 'SYNTHETIC',
  provider: 'bailian',
  region: 'cn-beijing',
  revision: 'deepseek-v4.1-flash-1017',
  routeVersion: A2001_SEAM_VERSIONS.routeVersion,
  revoked: false,
  credentialSha256: createHash('sha256').update(credential).digest('hex'),
};

export function configureTestA2001Workspace(overrides: Partial<typeof workspaceRecord> = {}) {
  vi.stubEnv('DASHSCOPE_API_KEY', credential);
  const now = Math.floor(Date.now() / 60_000) * 60_000;
  // The synthetic credential window follows the test clock within the frozen route's lifetime.
  const validFrom = new Date(Math.max(Date.parse('2026-12-07T00:00:00Z'), now - 60_000)).toISOString();
  const validUntil = new Date(Math.min(Date.parse('2027-03-07T00:00:00Z'), now + 3_600_000)).toISOString();
  vi.stubEnv('A2001_WORKSPACE_BINDING', JSON.stringify({ ...workspaceRecord, validFrom, validUntil, ...overrides }));
}
