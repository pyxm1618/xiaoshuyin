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
  kind: 'RESERVE', attempt: 1, inputTokens: 20, outputTokens: 10,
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
  provider: 'synthetic', modelId: 'synthetic-model@r1', modelRevision: 'Provider:model/build@R2',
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

async function seedRun(deadlineMs = 60_000, costLimit = 0.5) {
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
      'extract_evidence', 'bounded_decision', $6, clock_timestamp(), clock_timestamp() + $8::integer * interval '1 millisecond', 0, 2, 0, 40, 20, $9, 'CNY', 'MICRO', 0, 0, 0
    FROM public.cases WHERE id = $7
  `, [runId, messageId, familyId, owner.accountId, owner.personId, binding, caseId, deadlineMs, costLimit]);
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
    const finished = await transitionTaskRun(runtimeB, run, { kind: 'FINISH', fence, attempt: 1, status: 'STALE', reason: 'BINDING_STALE' });
    expect(finished).toMatchObject({ state: 'STALE', token: null, attempts: 1 });
    expect(await transitionTaskRun(runtimeA, run, { kind: 'FINISH', fence, attempt: 1, status: 'STALE', reason: 'BINDING_STALE' })).toBeNull();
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
    const finish = { kind: 'FINISH', fence, attempt: 1, status: 'SUCCESS', evidence: { responseObserved: true, startedAt: new Date() } } as const;
    expect(await transitionTaskRun(runtimeA, run, finish)).toBeNull();
    expect(await transitionTaskRun(runtimeA, run, { ...reservation, fence })).toMatchObject({ attempts: 1 });
    expect(await transitionTaskRun(runtimeA, run, { kind: 'NOT_SENT', fence, attempt: 1 })).toMatchObject({ attempts: 1 });
    expect(await transitionTaskRun(runtimeB, run, { ...reservation, attempt: 2, inputTokens: 21, fence })).toBeNull();
    expect(await transitionTaskRun(runtimeB, run, {
      ...reservation, attempt: 2, estimate: { ...reservation.estimate, amount: 0.26 }, fence,
    })).toBeNull();
    expect(await transitionTaskRun(runtimeB, run, { ...reservation, attempt: 2, fence })).toMatchObject({ attempts: 2 });
    await admin.query('SELECT pg_sleep(0.005)');
    const results = await Promise.all([runtimeA, runtimeB].map(pool =>
      transitionTaskRun(pool, run, { ...finish, attempt: 2, evidence: { responseObserved: true, startedAt: new Date() } })));
    expect(results.filter(Boolean)).toEqual([expect.objectContaining({ state: 'SUCCESS', attempts: 2 })]);
    expect((await inspectRun(run.runId)).rows[0]).toMatchObject({
      started_at: expect.any(Date), attempt_state: 'RESPONSE', messages: 1,
    });
  });

  it('can terminalize an unstarted run using attempt zero without fabricating dispatch evidence', async () => {
    const run = await seedRun();
    const fence = (await transitionTaskRun(runtimeA, run, { kind: 'CLAIM', claimMs: 10_000 }))!;
    expect(await transitionTaskRun(runtimeB, run, {
      kind: 'FINISH', fence, attempt: 0, status: 'FAILED', reason: 'BUDGET_EXHAUSTED',
    })).toMatchObject({ state: 'FAILED', attempts: 0 });
    expect((await inspectRun(run.runId)).rows[0]).toMatchObject({
      error_code: 'BUDGET_EXHAUSTED', attempt_state: null, started_at: null,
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

  it('keeps replay, out-of-order reports and completion bound to each attempt across connections', async () => {
    const run = await seedRun();
    const fence = (await transitionTaskRun(runtimeA, run, { kind: 'CLAIM', claimMs: 2_000 }))!;
    const reserve = (pool: Pool, attempt: number) => transitionTaskRun(pool, run, { ...reservation, fence, attempt });
    expect(await reserve(runtimeB, 2)).toBeNull();
    const duplicates = await Promise.all([reserve(runtimeA, 1), reserve(runtimeB, 1)]);
    expect(duplicates.filter(Boolean)).toHaveLength(1);
    const noSend = { kind: 'NOT_SENT', fence, attempt: 1 } as const;
    expect(await transitionTaskRun(runtimeA, run, noSend)).toMatchObject({ attempts: 1 });
    expect(await reserve(runtimeB, 1)).toBeNull();
    expect(await reserve(runtimeB, 2)).toMatchObject({ attempts: 2 });
    expect(await transitionTaskRun(runtimeA, run, noSend)).toBeNull();
    expect(await transitionTaskRun(runtimeA, run, {
      kind: 'FINISH', fence, attempt: 1, status: 'FAILED', reason: 'TIMEOUT',
    })).toBeNull();
    expect(await reserve(runtimeA, 2)).toBeNull();
    expect((await inspectRun(run.runId)).rows[0]).toMatchObject({ attempt_count: 2, attempt_state: 'RESERVED' });
    await admin.query('SELECT pg_sleep(2.01)');
    expect(await transitionTaskRun(runtimeB, run, { kind: 'EXPIRE' })).toMatchObject({ state: 'INTERRUPTED' });
    expect((await inspectRun(run.runId)).rows[0]).toMatchObject({ attempt_count: 2, attempt_state: 'UNKNOWN' });
  });

  it.each([false, true])('preserves a real start with unknown response, send confirmed %s', async (confirmed) => {
    const run = await seedRun();
    const fence = (await transitionTaskRun(runtimeA, run, { kind: 'CLAIM', claimMs: 10_000 }))!;
    expect(await transitionTaskRun(runtimeA, run, { ...reservation, fence })).toMatchObject({ attempts: 1 });
    await admin.query('SELECT pg_sleep(0.005)');
    const startedAt = new Date();
    if (confirmed) {
      expect(await transitionTaskRun(runtimeA, run, { kind: 'SENT', fence, attempt: 1, startedAt }))
        .toMatchObject({ attempts: 1 });
      expect(await transitionTaskRun(runtimeB, run, { kind: 'NOT_SENT', fence, attempt: 1 })).toBeNull();
    }
    expect(await transitionTaskRun(runtimeB, run, {
      kind: 'FINISH', fence, attempt: 1, status: 'FAILED', reason: 'TIMEOUT',
      evidence: { responseObserved: false, startedAt },
    })).toMatchObject({ state: 'FAILED' });
    const { rows } = await admin.query(
      'SELECT attempt_state, send_state, started_at, measured_input_tokens, measured_output_tokens FROM ai_runs WHERE id = $1',
      [run.runId],
    );
    expect(rows).toEqual([{
      attempt_state: 'UNKNOWN', send_state: confirmed ? 'CONFIRMED' : 'UNKNOWN',
      started_at: startedAt, measured_input_tokens: null, measured_output_tokens: null,
    }]);
    expect(await transitionTaskRun(runtimeA, run, { ...reservation, fence, attempt: 2 })).toBeNull();
  });

  it('keeps measured usage separate from reservations and requires a received response', async () => {
    const run = await seedRun();
    const fence = (await transitionTaskRun(runtimeA, run, { kind: 'CLAIM', claimMs: 10_000 }))!;
    await transitionTaskRun(runtimeA, run, { ...reservation, fence });
    await admin.query('SELECT pg_sleep(0.005)');
    expect(await transitionTaskRun(runtimeB, run, {
      kind: 'FINISH', fence, attempt: 1, status: 'SUCCESS',
      evidence: { responseObserved: true, startedAt: new Date(), measuredTokens: { input: 12, output: 0 } },
    })).toMatchObject({ state: 'SUCCESS' });
    expect((await admin.query(
      'SELECT attempt_state, send_state, measured_input_tokens, measured_output_tokens, reserved_output_tokens FROM ai_runs WHERE id = $1',
      [run.runId],
    )).rows[0]).toEqual({
      attempt_state: 'RESPONSE', send_state: 'CONFIRMED', measured_input_tokens: 12,
      measured_output_tokens: 0, reserved_output_tokens: 10,
    });
  });

  it.each([[0.8, 0.2, true], [0.7, 0.30000000000000004, false]])(
    'checks numeric cumulative reservation %s plus %s against 1',
    async (spent, estimate, allowed) => {
      const run = await seedRun(60_000, 1);
      const fence = (await transitionTaskRun(runtimeA, run, { kind: 'CLAIM', claimMs: 10_000 }))!;
      const reserve = (pool: Pool, attempt: number, amount: number) => transitionTaskRun(pool, run, {
        ...reservation, fence, attempt, estimate: { ...reservation.estimate, amount },
      });
      expect(await reserve(runtimeA, 1, spent)).toMatchObject({ attempts: 1 });
      await transitionTaskRun(runtimeA, run, { kind: 'NOT_SENT', fence, attempt: 1 });
      expect(Boolean(await reserve(runtimeB, 2, estimate))).toBe(allowed);
    },
  );

  it('accepts and preserves exact pins and rejects invalid pins in the database', async () => {
    const run = await seedRun();
    const stored = await admin.query('SELECT task_binding FROM ai_runs WHERE id = $1', [run.runId]);
    expect(stored.rows[0].task_binding).toEqual(binding);
    for (const pin of ['model@r1', 'Provider:model/build@R2', 'r'.repeat(160),
      'https:model-v1', 'provider:model/latest', 'provider:model@CURRENT', 'unversioned', 'unpinned', 'model//v1', 'model@', 'model\n']) {
      const accepted = ['model@r1', 'Provider:model/build@R2', 'r'.repeat(160)].includes(pin);
      for (const key of ['modelId', 'modelRevision']) {
        const { rows } = await runtimeA.query('SELECT app.ai_task_binding_valid($1) AS valid', [{ ...binding, [key]: pin }]);
        expect(rows[0].valid, pin).toBe(accepted);
      }
    }
  });
  it.each([
    [20, 10, 'SUCCESS'], [40, 20, 'SUCCESS'], [21, 10, 'FAILED'], [20, 11, 'FAILED'],
    [41, 21, 'FAILED'], [null, null, 'SUCCESS'],
  ] as const)('checks persisted token bounds even through direct SQL (%s/%s)', async (input, output, state) => {
    const run = await seedRun();
    const fence = (await transitionTaskRun(runtimeA, run, { kind: 'CLAIM', claimMs: 10_000 }))!;
    const fullReservation = input === 40 ? { inputTokens: 40, outputTokens: 20 } : {};
    await transitionTaskRun(runtimeA, run, { ...reservation, ...fullReservation, fence });
    const startedAt = new Date();
    const attemptFinish = (observedInput: number | null, observedOutput: number | null) =>
      withRlsTransaction(runtimeB, run, tx => tx.query(
        `SELECT state FROM app.transition_ai_task_run(
           $1,$2,$3,'FINISH',$4,$5,NULL,'SUCCESS',NULL,$6,NULL,NULL,NULL,NULL,NULL,1,true,$7,$8)`,
        [run.runId, run.messageId, run.caseId, fence.generation, fence.token, startedAt, observedInput, observedOutput],
      ));
    expect((await attemptFinish(20, null)).rowCount).toBe(0);
    expect((await attemptFinish(-1, 0)).rowCount).toBe(0);

    if (input === 41) {
      expect(await transitionTaskRun(runtimeB, run, {
        kind: 'FINISH', fence, attempt: 1, status: 'SUCCESS',
        evidence: { responseObserved: true, startedAt, measuredTokens: { input, output: 21 } },
      })).toMatchObject({ state });
    } else {
      expect((await attemptFinish(input, output)).rows).toEqual([{ state }]);
    }
    expect((await admin.query(
      'SELECT error_code, measured_input_tokens, measured_output_tokens FROM ai_runs WHERE id = $1', [run.runId],
    )).rows).toEqual([{
      error_code: state === 'FAILED' ? 'BUDGET_EXHAUSTED' : null,
      measured_input_tokens: input, measured_output_tokens: output,
    }]);
  });

  it('applies the second reservation rather than the cumulative budget to measured retry usage', async () => {
    const run = await seedRun();
    const fence = (await transitionTaskRun(runtimeA, run, { kind: 'CLAIM', claimMs: 10_000 }))!;
    await transitionTaskRun(runtimeA, run, { ...reservation, fence });
    await transitionTaskRun(runtimeA, run, { kind: 'NOT_SENT', attempt: 1, fence });
    await transitionTaskRun(runtimeB, run, { ...reservation, attempt: 2, outputTokens: 5, fence });
    expect(await transitionTaskRun(runtimeA, run, {
      kind: 'FINISH', status: 'SUCCESS', fence, attempt: 2,
      evidence: { responseObserved: true, startedAt: new Date(), measuredTokens: { input: 20, output: 6 } },
    })).toMatchObject({ state: 'FAILED' });
    expect((await admin.query(
      'SELECT error_code, reserved_output_tokens, measured_output_tokens FROM ai_runs WHERE id = $1', [run.runId],
    )).rows).toEqual([{ error_code: 'BUDGET_EXHAUSTED', reserved_output_tokens: 15, measured_output_tokens: 6 }]);
  });

  it.each(['SENT', 'FINISH'] as const)('records the reservation millisecond in %s without relaxing fencing', async kind => {
    const run = await seedRun();
    const fence = (await transitionTaskRun(runtimeA, run, { kind: 'CLAIM', claimMs: 10_000 }))!;
    await transitionTaskRun(runtimeA, run, { ...reservation, fence });
    const { rows: [clock] } = await admin.query(
      "SELECT date_trunc('milliseconds', reserved_at) AS millisecond FROM ai_runs WHERE id = $1", [run.runId],
    );
    const timestamp = clock.millisecond as Date;
    const transitionAt = (startedAt: Date, attempt = 1, generation = fence.generation) => {
      const scope = { attempt, fence: { ...fence, generation } };
      return kind === 'SENT'
        ? transitionTaskRun(runtimeB, run, { ...scope, kind, startedAt })
        : transitionTaskRun(runtimeB, run, {
            ...scope, kind, status: 'FAILED', reason: 'TIMEOUT',
            evidence: { responseObserved: false, startedAt },
          });
    };
    expect(await transitionAt(new Date(timestamp.valueOf() - 1))).toBeNull();
    expect(await transitionAt(new Date(Date.now() + 60_000))).toBeNull();
    expect(await transitionAt(timestamp, 2)).toBeNull();
    expect(await transitionAt(timestamp, 1, fence.generation + 1)).toBeNull();
    expect(await transitionAt(timestamp)).toMatchObject({ state: kind === 'SENT' ? 'PROCESSING' : 'FAILED' });
    expect((await inspectRun(run.runId)).rows[0].started_at).toEqual(timestamp);
  });

  it('checks the exact pin size boundary in PG for either field', async () => {
    const pin = 'vendor:model@' + 'r'.repeat(499);
    expect(pin).toHaveLength(512);
    for (const target of ['modelId', 'modelRevision']) {
      for (const [value, expected] of [[pin, true], [pin + 'r', false]] as const) {
        const proposed = { ...binding, [target]: value };
        const { rows } = await runtimeA.query(
          'SELECT app.ai_task_binding_valid($1) AS valid, $1::jsonb->>$2 AS pin', [proposed, target],
        );
        expect(rows).toEqual([{ valid: expected, pin: value }]);
      }
    }
  });

});

it('rejects stage assignment and limits the dormant shape to an exact first reservation', async () => {
  const run = await seedRun();
  const fence = (await transitionTaskRun(runtimeA, run, { kind: 'CLAIM', claimMs: 30_000 }))!;
  expect(await transitionTaskRun(runtimeA, run, { ...reservation, fence })).toMatchObject({ attempts: 1 });
  const client = await admin.connect();
  try {
    await client.query('BEGIN');
    // Check the physical shape on a temporary copy. No issuer or production
    // trigger is added, disabled or impersonated.
    await client.query('CREATE TEMP TABLE stage_copy (LIKE public.ai_runs INCLUDING CONSTRAINTS) ON COMMIT DROP');
    await client.query('INSERT INTO stage_copy SELECT * FROM public.ai_runs WHERE id = $1', [run.runId]);
    const stage = `jsonb_build_object(
      'runId', id, 'caseVersion', case_version, 'generation', 1, 'task', task_name, 'role', task_role,
      'bindingSha256', encode(sha256(convert_to(task_binding::text, 'UTF8')), 'hex'),
      'attempt', 1, 'reservedAtUs', extract(epoch FROM reserved_at) * 1000000,
      'inputTokens', 20, 'outputTokens', 10, 'cost', 0.25, 'currency', 'CNY', 'unit', 'MICRO'
    )`;
    expect((await client.query(`UPDATE stage_copy SET stage_evidence = ${stage}`)).rowCount).toBe(1);
    for (const patch of [
      { runId: randomUUID() }, { caseVersion: -1 }, { generation: 2 }, { attempt: 2 },
      { bindingSha256: null }, { inputTokens: 21 }, { cost: 0 }, { body: 'synthetic' },
    ]) {
      await client.query('SAVEPOINT malformed');
      await expect(client.query('UPDATE stage_copy SET stage_evidence = stage_evidence || $1::jsonb', [patch]))
        .rejects.toMatchObject({ code: '23514', constraint: 'ai_runs_stage_shape' });
      await client.query('ROLLBACK TO malformed');
    }
    await client.query('SAVEPOINT expiry');
    expect((await client.query(`
      UPDATE stage_copy SET status = 'FAILED', error_code = 'TIMEOUT', completed_at = deadline_at,
        attempt_state = 'UNKNOWN', claim_token = NULL, claim_until = NULL
      RETURNING send_state, measured_input_tokens, measured_output_tokens
    `)).rows).toEqual([{ send_state: 'UNKNOWN', measured_input_tokens: null, measured_output_tokens: null }]);
    await client.query('ROLLBACK TO expiry');
    await client.query('SAVEPOINT assignment');
    await expect(client.query('INSERT INTO public.ai_runs SELECT * FROM stage_copy'))
      .rejects.toThrow('AI_STAGE_ASSIGNMENT_UNAVAILABLE');
    await client.query('ROLLBACK TO assignment');
    await expect(client.query(`UPDATE public.ai_runs SET stage_evidence = ${stage} WHERE id = $1`, [run.runId]))
      .rejects.toThrow('AI_STAGE_ASSIGNMENT_UNAVAILABLE');
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
});
