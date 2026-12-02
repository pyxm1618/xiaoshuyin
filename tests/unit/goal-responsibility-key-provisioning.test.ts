import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../db/operations/provision-goal-responsibility-commit-key.mjs', import.meta.url));
const secret = 'ab'.repeat(32);
const keyId = 'isolated-provisioner-test';
const databaseUrl = 'postgresql://isolated:fixture-password@127.0.0.1:1/isolated';
const env = {
  GOAL_RESPONSIBILITY_COMMIT_PROVISIONING_DATABASE_URL: databaseUrl,
  GOAL_RESPONSIBILITY_COMMIT_KEY_ID: keyId,
};

function invoke(action: string, input: NodeJS.ProcessEnv) {
  return spawnSync(process.execPath, [script, action], {
    env: input,
    encoding: 'utf8',
    timeout: 5_000,
  });
}

describe('Goal responsibility offline key provisioning', () => {
  it.each([
    { action: 'install', overrides: { GOAL_RESPONSIBILITY_COMMIT_KEY: 'ab'.repeat(31) } },
    { action: 'install', overrides: { GOAL_RESPONSIBILITY_COMMIT_KEY: 'g'.repeat(64) } },
    { action: 'install', overrides: { GOAL_RESPONSIBILITY_COMMIT_KEY_ID: 'invalid key ID' } },
    { action: 'install', overrides: { GOAL_RESPONSIBILITY_COMMIT_PROVISIONING_DATABASE_URL: '' } },
    { action: 'retire', overrides: {} },
    { action: 'retire', overrides: { GOAL_RESPONSIBILITY_COMMIT_ACCEPT_UNTIL: '2026-12-01' } },
    { action: 'rotate', overrides: {} },
  ])('rejects invalid $action settings before connecting', ({ action, overrides }) => {
    const result = invoke(action, { ...env, GOAL_RESPONSIBILITY_COMMIT_KEY: secret, ...overrides });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr.trim()).toBe('Invalid Goal responsibility commit provisioning configuration.');
  });

  it('does not use another purpose’s provisioning configuration', () => {
    const result = invoke('install', {
      PROFESSIONAL_KNOWLEDGE_COMMIT_PROVISIONING_DATABASE_URL: databaseUrl,
      PROFESSIONAL_KNOWLEDGE_COMMIT_KEY_ID: keyId,
      PROFESSIONAL_KNOWLEDGE_COMMIT_KEY: secret,
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr.trim()).toBe('Invalid Goal responsibility commit provisioning configuration.');
  });

  it.each([
    { action: 'install', input: { GOAL_RESPONSIBILITY_COMMIT_KEY: secret } },
    { action: 'retire', input: { GOAL_RESPONSIBILITY_COMMIT_ACCEPT_UNTIL: '2026-12-01T10:00:00Z' } },
  ])('accepts valid $action configuration and redacts a connection failure', ({ action, input }) => {
    const settings = { ...env, ...input };
    const result = invoke(action, settings);
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr.trim()).toBe('Goal responsibility commit key configuration failed.');
    for (const value of Object.values(settings)) {
      if (value !== undefined) expect(result.stderr).not.toContain(value);
    }
  });
});
