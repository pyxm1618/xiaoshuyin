import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  resolveA2001WorkspaceBinding, resolveA2001WorkspaceCredential,
} from '../../apps/server/api/src/ai/a2001-workspace-binding.js';

const key = 'offline-fixture-credential';
const credentialSha256 = createHash('sha256').update(key).digest('hex');
const validFrom = '2026-12-09T00:00:00.000Z';
const validUntil = '2026-12-10T00:00:00.000Z';
const fixture = {
  authorizationId: 'fixture-authorization', configurationVersion: 'fixture-v1',
  sourceVersion: 'fixture-source-v1', credentialVersion: 'fixture-credential-v1',
  workspace: 'offline-fixture',
  endpoint: 'https://offline-fixture.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions',
  taskRole: 'bounded_decision', purpose: 'a2001_reply_intent', dataClass: 'SYNTHETIC',
  provider: 'bailian', region: 'cn-beijing', revision: 'deepseek-v4.1-flash-1017',
  routeVersion: 'sha256:603267baa58ced225304cf6fb7a3da37dfe586d0c88113d4b3e3e2c9c28ea8e9',
  validFrom, validUntil, revoked: false, credentialSha256,
};

function configure(overrides: Record<string, unknown> = {}) {
  vi.stubEnv('A2001_WORKSPACE_BINDING', JSON.stringify({ ...fixture, ...overrides }));
}

const fetchSpy = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(validFrom));
  vi.stubGlobal('fetch', fetchSpy);
  vi.stubEnv('DASHSCOPE_API_KEY', key);
  configure();
});

afterEach(() => {
  try {
    expect(fetchSpy).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  }
});

function issuedBinding() {
  const result = resolveA2001WorkspaceBinding();
  expect(result.status).toBe('BOUND');
  if (result.status !== 'BOUND') throw new Error('Expected a fixture binding');
  return result.binding;
}

describe('A2001 workspace binding (offline)', () => {
  it('issues immutable metadata and resolves only an issued binding', () => {
    const binding = issuedBinding();
    expect(binding).toMatchObject({
      workspace: fixture.workspace, endpoint: fixture.endpoint, routeVersion: fixture.routeVersion,
      configurationVersion: fixture.configurationVersion, credentialVersion: fixture.credentialVersion,
    });
    expect(Object.isFrozen(binding)).toBe(true);
    expect(Object.isFrozen(binding.credentialRef)).toBe(true);
    expect(JSON.stringify(binding)).not.toContain(credentialSha256);
    expect(JSON.stringify(binding)).not.toContain(key);
    expect(resolveA2001WorkspaceCredential(binding)).toEqual({ status: 'RESOLVED', credential: key });
    expect(resolveA2001WorkspaceCredential({ ...binding })).toEqual({ status: 'REFUSED', reason: 'UNISSUED_BINDING' });
  });

  it.each([
    ['workspace', 'another-workspace'], ['endpoint', fixture.endpoint + '?x=1'],
    ['provider', 'other'], ['region', 'other'], ['revision', 'other'], ['routeVersion', 'other'],
    ['taskRole', 'other'], ['purpose', 'other'], ['dataClass', 'REAL_CHILD'],
    ['unexpected', true], ['validFrom', '2026-12-06T23:59:59.999Z'],
    ['validUntil', '2027-03-07T00:00:00.001Z'], ['validUntil', '2027-02-01T00:00:00.000Z'],
  ])('rejects invalid %s', (field, value) => {
    configure({ [field]: value });
    expect(resolveA2001WorkspaceBinding()).toEqual({ status: 'REFUSED', reason: 'INVALID_CONFIGURATION' });
  });

  it.each([
    [undefined, 'MISSING_CONFIGURATION'], ['', 'MISSING_CONFIGURATION'], ['{private', 'INVALID_CONFIGURATION'],
    ['null', 'INVALID_CONFIGURATION'], ['[]', 'INVALID_CONFIGURATION'],
    [JSON.stringify(fixture).replace('{', '{"revoked":true,'), 'INVALID_CONFIGURATION'],
  ])('rejects absent or malformed configuration (%#)', (input, reason) => {
    vi.stubEnv('A2001_WORKSPACE_BINDING', input);
    expect(resolveA2001WorkspaceBinding()).toEqual({ status: 'REFUSED', reason });
  });

  it('refuses identifiers and workspace metadata carrying the fixture key or digest', () => {
    const binding = issuedBinding();
    for (const overrides of [
      { authorizationId: key },
      { credentialVersion: 'sha256:' + credentialSha256.toUpperCase() },
      { sourceVersion: 'source-' + key + '-v1' },
      {
        workspace: key,
        endpoint: 'https://' + key + '.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions',
      },
    ]) {
      configure(overrides);
      const refusal = { status: 'REFUSED', reason: 'INVALID_CONFIGURATION' };
      expect(resolveA2001WorkspaceBinding().status).toBe(refusal.status);
      expect(resolveA2001WorkspaceBinding()).toEqual(refusal);
      expect(resolveA2001WorkspaceCredential(binding)).toEqual(refusal);
    }
  });

  it('applies a start-inclusive and end-exclusive window on both reads', () => {
    const binding = issuedBinding();
    for (const now of [Date.parse(validFrom) - 1, Date.parse(validUntil)]) {
      vi.setSystemTime(now);
      const refusal = { status: 'REFUSED', reason: 'OUTSIDE_AUTHORIZATION_WINDOW' };
      expect(resolveA2001WorkspaceBinding()).toEqual(refusal);
      expect(resolveA2001WorkspaceCredential(binding)).toEqual(refusal);
    }
  });

  it('rechecks revocation, all configuration identity fields, and both sides of a key rotation', () => {
    const binding = issuedBinding();
    configure({ revoked: true });
    expect(resolveA2001WorkspaceCredential(binding)).toEqual({ status: 'REFUSED', reason: 'REVOKED' });
    for (const field of ['configurationVersion', 'sourceVersion', 'credentialVersion', 'authorizationId']) {
      configure({ [field]: 'fixture-changed' });
      expect(resolveA2001WorkspaceCredential(binding)).toEqual({ status: 'REFUSED', reason: 'CONFIGURATION_CHANGED' });
    }
    configure();
    vi.stubEnv('DASHSCOPE_API_KEY', 'offline-rotated');
    expect(resolveA2001WorkspaceBinding()).toEqual({ status: 'REFUSED', reason: 'CREDENTIAL_MISMATCH' });
    expect(resolveA2001WorkspaceCredential(binding)).toEqual({ status: 'REFUSED', reason: 'CREDENTIAL_MISMATCH' });
    configure({ credentialSha256: createHash('sha256').update('offline-rotated').digest('hex') });
    expect(resolveA2001WorkspaceCredential(binding)).toEqual({ status: 'REFUSED', reason: 'CONFIGURATION_CHANGED' });
    vi.stubEnv('DASHSCOPE_API_KEY', undefined);
    expect(resolveA2001WorkspaceBinding()).toEqual({ status: 'REFUSED', reason: 'MISSING_CREDENTIAL' });
  });
});
