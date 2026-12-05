import pg from 'pg';
import { expect, it, vi } from 'vitest';
import { beginControlObservation } from '../../apps/server/api/src/ai/context-builder/build.js';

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
