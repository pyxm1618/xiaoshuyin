import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { transitionTaskRun } from '../../apps/server/api/src/ai/task-runtime/run-store.js';
import { buildApp } from '../../apps/server/api/src/app.js';
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import { commandHeaders, createFamily, loginWithLabel } from '../setup/api.js';
import { createAdminPool } from '../setup/db.js';
import { addBoundAdultNonManagerToFamily } from '../setup/participation.js';

const admin = createAdminPool();
const runtimeA = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
const runtimeB = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
const purpose = 'FAMILY_MANAGEMENT' as const;
const reservation = {
  kind: 'RESERVE', inputTokens: 20, outputTokens: 10,
  estimate: { amount: 0.25, currency: 'CNY', unit: 'MICRO' },
} as const;
let app: Awaited<ReturnType<typeof buildApp>>;
let owner: Awaited<ReturnType<typeof loginWithLabel>>;
let stranger: Awaited<ReturnType<typeof loginWithLabel>>;
let familyId: string;
let caseId: string;

const binding = {
  inputRevision: 1, contextRevision: 'context-v1', taskOwnerVersion: 'task-v1',
  authorizationVersion: 'auth-v1', policyVersion: 'policy-v1', scenePackageVersion: 'scene-v1',
  promptVersion: 'prompt-v1', modelRouteVersion: 'route-v1', consentVersion: 'consent-v1',
  safetyVersion: 'safety-v1', complianceVersion: 'compliance-v1',
  provider: 'synthetic', modelId: 'synthetic', modelRevision: 'v1',
  sources: [{ id: 'source-1', version: 'v1' }],
};

beforeAll(async () => {
  app = await buildApp();
  owner = await loginWithLabel(app, 'runtime-lifecycle-owner');
  const family = await createFamily(app, owner.token, 'runtime-lifecycle-family');
  expect(family.statusCode).toBe(201);
  familyId = family.json().id;
  stranger = await addBoundAdultNonManagerToFamily(
    { app, admin, close: async () => app.close() }, familyId, 'runtime-lifecycle-other-actor'
  );
  const created = await app.inject({
    method: 'POST', url: '/api/v1/cases',
    headers: commandHeaders(owner.token, 'runtime-lifecycle-case'), payload: {},
  });
  expect(created.statusCode).toBe(201);
  caseId = created.json().id;
});
afterAll(async () => {
  await Promise.all([admin.end(), runtimeA.end(), runtimeB.end(), app?.close()]);
});

async function seedRun(deadlineMs = 60_000) {
  const message = await app.inject({
    method: 'POST', url: `/api/v1/cases/${caseId}/messages`,
    headers: commandHeaders(owner.token, 'runtime-lifecycle-source'), payload: { content: 'Synthetic lifecycle source.' },
  });
  expect(message.statusCode).toBe(201);
  const messageId = message.json().id;
  const runId = randomUUID();
  await admin.query(`
    INSERT INTO public.ai_runs (
      id, message_id, family_id, case_id, actor_account_id, actor_person_id, case_version,
      purpose, status, completed_at, task_name, task_role, task_binding, accepted_at,
      deadline_at, claim_generation, max_attempts, attempt_count, input_token_limit, output_token_limit,
      estimated_cost_limit, cost_currency, cost_unit, reserved_input_tokens, reserved_output_tokens, reserved_estimated_cost
    )
    SELECT $1, $2, $3, id, $4, $5, version, 'FAMILY_MANAGEMENT', 'PROCESSING', NULL,
      'extract_evidence', 'bounded_decision', $6, clock_timestamp(), clock_timestamp() + $8::integer * interval '1 millisecond', 0, 2, 0, 40, 20, 0.5, 'CNY', 'MICRO', 0, 0, 0
    FROM public.cases WHERE id = $7
  `, [runId, messageId, familyId, owner.accountId, owner.personId, binding, caseId, deadlineMs]);
  return { runId, messageId, caseId, familyId, accountId: owner.accountId, personId: owner.personId, purpose };
}

function inspectRun(runId: string) {
  return admin.query(`
    SELECT status, attempt_count, attempt_state, outcome_reason, error_code, started_at,
      (SELECT count(*)::int FROM public.dialogue_messages WHERE id = run.message_id) AS messages
    FROM public.ai_runs AS run WHERE id = $1
  `, [runId]);
}

describe('persistent task run transitions', () => {
  it('claims exactly once on independent connections and fences stale completions', async () => {
    const run = await seedRun();
    const connections = await Promise.all([runtimeA, runtimeB].map(pool => pool.query('SELECT pg_backend_pid() AS pid')));
    expect(connections[0].rows[0].pid).not.toBe(connections[1].rows[0].pid);
    const claims = await Promise.all([runtimeA, runtimeB].map(pool =>
      transitionTaskRun(pool, run, { kind: 'CLAIM', claimMs: 30_000 })));
    expect(claims.filter(Boolean)).toHaveLength(1);
    const fence = claims[0] ?? claims[1]!;
    expect(await transitionTaskRun(runtimeB, { ...run, messageId: randomUUID() }, { ...reservation, fence })).toBeNull();
    expect(await transitionTaskRun(runtimeB, {
      ...run, accountId: stranger.accountId, personId: stranger.personId,
    }, { ...reservation, fence })).toBeNull();
    expect(await transitionTaskRun(runtimeA, run, { ...reservation, fence })).toMatchObject({ attempts: 1 });
    expect(await transitionTaskRun(runtimeB, run, { ...reservation, fence })).toBeNull();
    const finished = await transitionTaskRun(runtimeB, run, { kind: 'FINISH', fence, status: 'STALE', reason: 'BINDING_STALE' });
    expect(finished).toMatchObject({ state: 'STALE', token: null, attempts: 1 });
    expect(await transitionTaskRun(runtimeA, run, { kind: 'FINISH', fence, status: 'STALE', reason: 'BINDING_STALE' })).toBeNull();
    expect((await inspectRun(run.runId)).rows).toEqual([{
      status: 'STALE', attempt_count: 1, attempt_state: 'UNKNOWN', outcome_reason: 'BINDING_STALE',
      error_code: null, started_at: null, messages: 1,
    }]);
  });

  it('rolls back a claim and recovers a reserved attempt as unknown after connection loss', async () => {
    const run = await seedRun();
    const rolledBack = new Error('test rollback');
    await expect(withRlsTransaction(runtimeA, run, async tx => {
      const claimed = await tx.query(`
        SELECT * FROM app.transition_ai_task_run($1, $2, $3, 'CLAIM', NULL, NULL, 10000, NULL, NULL, NULL)
      `, [run.runId, run.messageId, run.caseId]);
      expect(claimed.rowCount).toBe(1);
      throw rolledBack;
    })).rejects.toBe(rolledBack);
    const restarted = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    try {
      const fence = (await transitionTaskRun(restarted, run, { kind: 'CLAIM', claimMs: 2_000 }))!;
      expect(fence.generation).toBe(1);
      expect(await transitionTaskRun(restarted, run, { ...reservation, fence })).toMatchObject({ attempts: 1 });
    } finally {
      await restarted.end();
    }
    await admin.query('SELECT pg_sleep(2.01)');
    expect(await transitionTaskRun(runtimeB, run, { kind: 'CLAIM', claimMs: 10_000 })).toBeNull();
    expect(await transitionTaskRun(runtimeB, run, { kind: 'EXPIRE' })).toMatchObject({ state: 'INTERRUPTED' });
    expect((await inspectRun(run.runId)).rows[0]).toMatchObject({
      attempt_state: 'UNKNOWN', outcome_reason: 'ABANDONED', started_at: null, messages: 1,
    });
  });

  it('requires a live fence and a real reservation before committing a timed response', async () => {
    const run = await seedRun();
    const fence = (await transitionTaskRun(runtimeA, run, { kind: 'CLAIM', claimMs: 10_000 }))!;
    const finish = { kind: 'FINISH', fence, status: 'SUCCESS', startedAt: new Date() } as const;
    expect(await transitionTaskRun(runtimeA, run, finish)).toBeNull();
    expect(await transitionTaskRun(runtimeA, run, { ...reservation, fence })).toMatchObject({ attempts: 1 });
    expect(await transitionTaskRun(runtimeA, run, { kind: 'NOT_SENT', fence })).toMatchObject({ attempts: 1 });
    expect(await transitionTaskRun(runtimeB, run, { ...reservation, inputTokens: 21, fence })).toBeNull();
    expect(await transitionTaskRun(runtimeB, run, {
      ...reservation, estimate: { ...reservation.estimate, amount: 0.26 }, fence,
    })).toBeNull();
    expect(await transitionTaskRun(runtimeB, run, { ...reservation, fence })).toMatchObject({ attempts: 2 });
    await admin.query('SELECT pg_sleep(0.005)');
    const results = await Promise.all([runtimeA, runtimeB].map(pool =>
      transitionTaskRun(pool, run, { ...finish, startedAt: new Date() })));
    expect(results.filter(Boolean)).toEqual([expect.objectContaining({ state: 'SUCCESS', attempts: 2 })]);
    expect((await inspectRun(run.runId)).rows[0]).toMatchObject({
      started_at: expect.any(Date), attempt_state: 'RESPONSE', messages: 1,
    });
  });

  it('keeps terminal 070 admission outside the execution transition path', async () => {
    const response = await app.inject({
      method: 'POST', url: `/api/v1/cases/${caseId}/messages`,
      headers: commandHeaders(owner.token, 'runtime-lifecycle-legacy'),
      payload: { mode: 'DIALOGUE', content: 'Synthetic 070 admission.' },
    });
    expect(response.statusCode).toBe(201);
    const { run_id: runId, message_id: messageId } = response.json();
    const scope = { runId, messageId, caseId, familyId, accountId: owner.accountId, personId: owner.personId, purpose };
    expect(await transitionTaskRun(runtimeA, scope, { kind: 'CLAIM', claimMs: 1_000 })).toBeNull();
    expect(await transitionTaskRun(runtimeB, scope, { kind: 'EXPIRE' })).toBeNull();
    expect((await inspectRun(runId)).rows[0]).toMatchObject({
      status: 'FAILED', error_code: 'DIALOGUE_RUNTIME_UNAVAILABLE', attempt_count: null, messages: 1,
    });
  });

  it('expires the deadline and refuses a prior claim generation after reclaim', async () => {
    const run = await seedRun(1_000);
    const prior = (await transitionTaskRun(runtimeA, run, { kind: 'CLAIM', claimMs: 20 }))!;
    await admin.query('SELECT pg_sleep(0.03)');
    const current = (await transitionTaskRun(runtimeB, run, { kind: 'CLAIM', claimMs: 10_000 }))!;
    expect(current.generation).toBe(prior.generation + 1);
    expect(await transitionTaskRun(runtimeA, run, { ...reservation, fence: prior })).toBeNull();
    await admin.query(`
      SELECT pg_sleep(greatest(0, extract(epoch FROM deadline_at - clock_timestamp()) + 0.01))
      FROM public.ai_runs WHERE id = $1
    `, [run.runId]);
    expect(await transitionTaskRun(runtimeB, run, { ...reservation, fence: current })).toBeNull();
    expect(await transitionTaskRun(runtimeB, run, { kind: 'EXPIRE' })).toMatchObject({ state: 'FAILED' });
    expect((await inspectRun(run.runId)).rows[0]).toMatchObject({ error_code: 'TIMEOUT', messages: 1 });
  });
});
