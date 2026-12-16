import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { withIdentityTransaction } from '../../apps/server/api/src/db/tx.js';
import {
  endA4003UsageEpisode,
  enterA4003UsageEpisode,
  readA4003Usage,
  readCreatedA4003ReminderBatches,
  readOpenA4003UsageEpisode,
  recordCertifiedA4003Observation,
} from '../../apps/server/api/src/services/a4003-usage-storage.js';
import { createAdminPool } from '../setup/db.js';
import { buildBindingApp } from '../setup/identity-binding.js';

const TWO_HOURS_MS = 7_200_000;
const START_MS = 1_750_000_000_000;
const emptyUsage = { elapsedMs: 0, exceededThrough: 0, pendingMilestones: [] };

const admin = createAdminPool();
const app = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const resumedApp = new pg.Pool({ connectionString: process.env.DATABASE_URL });

afterAll(async () => {
  await Promise.all([admin.end(), app.end(), resumedApp.end()]);
});

type Actor = { accountId: string; personId: string };

async function createActor(): Promise<Actor> {
  const { rows: [account] } = await admin.query<{ id: string }>(
    'INSERT INTO accounts (wechat_openid) VALUES ($1) RETURNING id',
    [`a4003-episode-${randomUUID()}`],
  );
  const { rows: [person] } = await admin.query<{ id: string }>(
    'INSERT INTO persons (account_id, created_by_account_id) VALUES ($1, $1) RETURNING id',
    [account!.id],
  );
  return { accountId: account!.id, personId: person!.id };
}

function withActor<T>(
  pool: pg.Pool,
  actor: Actor,
  run: (tx: pg.PoolClient) => Promise<T>,
  purpose = 'FAMILY_MANAGEMENT',
) {
  return withIdentityTransaction(pool, { accountId: actor.accountId, purpose }, run);
}

function certifiedInterval(
  actor: Actor,
  policyApplicabilityContext: string,
  episodeId: string,
  startMs = START_MS,
  endMs = startMs + TWO_HOURS_MS + 1,
) {
  return {
    personId: actor.personId, policyApplicabilityContext, episodeId, observationId: randomUUID(), startMs, endMs,
  };
}

describe('A4003 server-owned training episode persistence', () => {
  it('keeps server-assigned identity, verified time and pending reminders across relogin and interruption', async () => {
    const harness = await buildBindingApp();
    const code = `a4003-episode-relogin-${randomUUID()}`;
    const context = `policy-${randomUUID()}`;
    const login = async () => {
      const response = await harness.app.inject({
        method: 'POST', url: '/api/v1/auth/wechat', payload: { code },
      });
      expect(response.statusCode).toBe(200);
      return response.json<{ accountId: string; person: { id: string }; sessionToken: string }>();
    };
    try {
      const first = await login();
      const actor = { accountId: first.accountId, personId: first.person.id };
      await expect(withActor(app, actor, (tx) => readOpenA4003UsageEpisode(tx, actor, context))).resolves.toBeNull();
      const opened = await withActor(app, actor, (tx) => enterA4003UsageEpisode(tx, actor, context));
      expect(opened).toEqual({ episodeId: expect.any(String), ...emptyUsage });
      const exact = certifiedInterval(actor, context, opened.episodeId, START_MS, START_MS + TWO_HOURS_MS);
      await expect(withActor(app, actor, (tx) => recordCertifiedA4003Observation(tx, actor, exact)))
        .resolves.toEqual({ elapsedMs: TWO_HOURS_MS, exceededThrough: 0, pendingMilestones: [] });
      const later = START_MS + TWO_HOURS_MS * 3;
      const crossing = certifiedInterval(actor, context, opened.episodeId, later, later + 1);
      await expect(withActor(resumedApp, actor, (tx) => recordCertifiedA4003Observation(tx, actor, crossing)))
        .resolves.toEqual({ elapsedMs: TWO_HOURS_MS + 1, exceededThrough: 1, pendingMilestones: [1] });

      await admin.query("UPDATE accounts SET status = 'DISABLED' WHERE id = $1", [actor.accountId]);
      await admin.query("UPDATE accounts SET status = 'ACTIVE' WHERE id = $1", [actor.accountId]);
      const second = await login();
      const resumedActor = { accountId: second.accountId, personId: second.person.id };
      expect(resumedActor).toEqual(actor);
      expect(second.sessionToken).not.toBe(first.sessionToken);
      const resumed = { episodeId: opened.episodeId, elapsedMs: TWO_HOURS_MS + 1, exceededThrough: 1, pendingMilestones: [1] };
      await expect(withActor(resumedApp, resumedActor, (tx) => readOpenA4003UsageEpisode(tx, resumedActor, context)))
        .resolves.toEqual(resumed);
      await expect(withActor(resumedApp, resumedActor, (tx) => enterA4003UsageEpisode(tx, resumedActor, context)))
        .resolves.toEqual(resumed);
    } finally {
      await harness.close();
    }
  });

  it('gives concurrent entry one open ID and keeps explicit END replay from closing its replacement', async () => {
    const actor = await createActor();
    const context = `policy-${randomUUID()}`;
    const enter = (pool: pg.Pool) => withActor(pool, actor, (tx) => enterA4003UsageEpisode(tx, actor, context));
    const [first, second] = await Promise.all([enter(app), enter(resumedApp)]);
    expect(second).toEqual(first);
    const oldScope = { policyApplicabilityContext: context, episodeId: first.episodeId };
    const oldObservation = certifiedInterval(actor, context, first.episodeId);
    await withActor(app, actor, (tx) => recordCertifiedA4003Observation(tx, actor, oldObservation));

    const enteringTx = await resumedApp.connect();
    let competingEnter: ReturnType<typeof enter> | undefined;
    const { closed, replacement } = await (async () => {
      try {
        await enteringTx.query('BEGIN');
        await enteringTx.query('SELECT app.set_identity_context($1, $2)', [actor.accountId, 'FAMILY_MANAGEMENT']);
        const { rows: [enteringBackend] } = await enteringTx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
        const closed = await withActor(app, actor, async (tx) => {
          const { rows: [closingBackend] } = await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
          const ended = await endA4003UsageEpisode(tx, actor, oldScope);
          competingEnter = enterA4003UsageEpisode(enteringTx, actor, context);
          await expect.poll(async () => {
            const { rows: [waiting] } = await admin.query<{ blockers: number[] }>(
              'SELECT pg_blocking_pids($1) AS blockers', [enteringBackend!.pid],
            );
            return waiting?.blockers;
          }).toContain(closingBackend!.pid);
          return ended;
        });
        const replacement = await competingEnter!;
        await enteringTx.query('COMMIT');
        return { closed, replacement };
      } finally {
        if (competingEnter) await Promise.allSettled([competingEnter]);
        await enteringTx.query('ROLLBACK');
        enteringTx.release();
      }
    })();
    expect(closed).toEqual({ episodeId: first.episodeId, endedAt: expect.any(Date) });
    expect(replacement).toEqual({ episodeId: expect.any(String), ...emptyUsage });
    expect(replacement.episodeId).not.toBe(first.episodeId);
    const retryEnd = () => withActor(app, actor, (tx) => endA4003UsageEpisode(tx, actor, oldScope));
    await expect(Promise.all([retryEnd(), retryEnd()])).resolves.toEqual([closed, closed]);
    await withActor(app, actor, async (tx) => {
      const repeated = await tx.query(
        'UPDATE app.a4003_usage_episodes SET ended_at = clock_timestamp() WHERE episode_id = $1',
        [first.episodeId],
      );
      expect(repeated.rowCount).toBe(0);
    });
    await expect(withActor(resumedApp, actor, (tx) => readOpenA4003UsageEpisode(tx, actor, context)))
      .resolves.toEqual(replacement);
    await expect(withActor(app, actor, (tx) => recordCertifiedA4003Observation(tx, actor, {
      ...oldObservation, observationId: randomUUID(),
    }))).rejects.toThrow('A4003_USAGE_EPISODE_CLOSED');
    await expect(withActor(app, actor, (tx) => readA4003Usage(tx, actor, oldScope)))
      .resolves.toEqual({ elapsedMs: TWO_HOURS_MS + 1, exceededThrough: 1, pendingMilestones: [1] });

    const { rows } = await admin.query<{ episode_id: string }>(
      'SELECT episode_id FROM app.a4003_usage_episodes WHERE person_id = $1 AND ended_at IS NULL',
      [actor.personId],
    );
    expect(rows).toEqual([{ episode_id: replacement.episodeId }]);
    await expect(admin.query(
      'INSERT INTO app.a4003_usage_episodes (person_id, policy_applicability_context) VALUES ($1, $2)',
      [actor.personId, context],
    )).rejects.toMatchObject({ code: '23505' });
  });

  it('rejects END across Person, context and purpose and rolls back a failed close', async () => {
    const owner = await createActor();
    const other = await createActor();
    const context = `policy-${randomUUID()}`;
    const otherContext = `policy-${randomUUID()}`;
    const original = await withActor(app, owner, (tx) => enterA4003UsageEpisode(tx, owner, context));
    const otherScope = await withActor(app, owner, (tx) => enterA4003UsageEpisode(tx, owner, otherContext));
    const scope = { policyApplicabilityContext: context, episodeId: original.episodeId };
    await expect(withActor(app, other, (tx) => endA4003UsageEpisode(tx, owner, scope)))
      .rejects.toThrow('RLS_IDENTITY_CONTEXT_MISMATCH');
    await expect(withActor(app, other, (tx) => endA4003UsageEpisode(tx, other, scope)))
      .rejects.toThrow('A4003_USAGE_EPISODE_NOT_FOUND');
    await expect(withActor(app, owner, (tx) => endA4003UsageEpisode(tx, owner, scope), 'UNRELATED'))
      .rejects.toThrow('RLS_IDENTITY_CONTEXT_MISMATCH');
    await expect(withActor(app, owner, (tx) => endA4003UsageEpisode(tx, owner, {
      ...scope, policyApplicabilityContext: otherContext,
    }))).rejects.toThrow('A4003_USAGE_EPISODE_NOT_FOUND');
    await expect(withActor(app, owner, (tx) => recordCertifiedA4003Observation(
      tx, owner, certifiedInterval(owner, otherContext, original.episodeId),
    ))).rejects.toThrow('A4003_USAGE_EPISODE_SCOPE_MISMATCH');
    await expect(withActor(app, owner, (tx) => enterA4003UsageEpisode(tx, owner, ' \t ')))
      .rejects.toThrow('A4003_POLICY_APPLICABILITY_CONTEXT_REQUIRED');

    await expect(withActor(app, owner, async (tx) => {
      await endA4003UsageEpisode(tx, owner, scope);
      throw new Error('rollback episode close');
    })).rejects.toThrow('rollback episode close');
    await expect(withActor(resumedApp, owner, (tx) => readOpenA4003UsageEpisode(tx, owner, context)))
      .resolves.toEqual(original);
    await expect(withActor(resumedApp, owner, (tx) => readOpenA4003UsageEpisode(tx, owner, otherContext)))
      .resolves.toEqual(otherScope);

    await withActor(app, other, async (tx) => {
      const foreign = await tx.query('SELECT episode_id FROM app.a4003_usage_episodes WHERE person_id = $1', [owner.personId]);
      expect(foreign.rows).toEqual([]);
      const ended = await tx.query('UPDATE app.a4003_usage_episodes SET ended_at = clock_timestamp() WHERE episode_id = $1', [original.episodeId]);
      expect(ended.rowCount).toBe(0);
    });
    await withActor(app, owner, async (tx) => {
      const rows = await tx.query('SELECT episode_id FROM app.a4003_usage_episodes');
      expect(rows.rows).toEqual([]);
    }, 'UNRELATED');
  });

  it('requires read committed before taking the Person and applicability lock', async () => {
    const actor = await createActor();
    const context = `policy-${randomUUID()}`;
    const tx = await app.connect();
    try {
      await tx.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await tx.query('SELECT app.set_identity_context($1, $2)', [actor.accountId, 'FAMILY_MANAGEMENT']);
      await expect(enterA4003UsageEpisode(tx, actor, context))
        .rejects.toThrow('A4003_USAGE_REQUIRES_READ_COMMITTED');
    } finally {
      await tx.query('ROLLBACK');
      tx.release();
    }
  });
});

describe('A4003 creation facts across episodes', () => {
  function read(actor: Actor, context: string) {
    return withActor(resumedApp, actor, async tx => {
      const batches = [];
      for await (const page of readCreatedA4003ReminderBatches(tx, actor, context)) batches.push(page);
      return batches;
    });
  }

  async function snapshot(actor: Actor) {
    const { rows } = await admin.query(`SELECT
      (SELECT jsonb_agg(to_jsonb(e) ORDER BY episode_id) FROM app.a4003_usage_episodes e WHERE person_id=$1) episodes,
      (SELECT jsonb_agg(to_jsonb(o) ORDER BY observation_id) FROM app.a4003_usage_observations o WHERE person_id=$1) observations,
      (SELECT jsonb_agg(to_jsonb(r) ORDER BY episode_id,milestone) FROM app.a4003_usage_reminders r WHERE person_id=$1) reminders`,
      [actor.personId]);
    return rows;
  }

  it('retains ended reminders without opening a new episode and isolates identity and context', async () => {
    const actor = await createActor();
    const other = await createActor();
    const context = randomUUID();
    const first = await withActor(app, actor, tx => enterA4003UsageEpisode(tx, actor, context));
    await withActor(app, actor, tx => recordCertifiedA4003Observation(tx, actor, certifiedInterval(actor, context, first.episodeId)));
    await withActor(app, actor, tx => endA4003UsageEpisode(tx, actor, { policyApplicabilityContext: context, episodeId: first.episodeId }));
    const before = await snapshot(actor);
    expect(await read(actor, context)).toMatchObject([[{ episodeId: first.episodeId, milestone: 1, episodeState: 'ENDED' }]]);
    expect(await read(actor, randomUUID())).toEqual([]);
    expect(await read(other, context)).toEqual([]);
    await expect(withActor(app, other, tx => readCreatedA4003ReminderBatches(tx, actor, context).next())).rejects.toThrow();
    expect(await snapshot(actor)).toEqual(before);
    const second = await withActor(app, actor, tx => enterA4003UsageEpisode(tx, actor, context));
    await withActor(app, actor, tx => recordCertifiedA4003Observation(tx, actor, certifiedInterval(actor, context, second.episodeId)));
    expect((await read(actor, context)).flat()).toMatchObject([
      { episodeId: first.episodeId, episodeState: 'ENDED' }, { episodeId: second.episodeId, episodeState: 'OPEN' },
    ]);
  });

  it('keeps orphan facts unverified across exact ties and sub-millisecond page boundaries', async () => {
    const actor = await createActor();
    const context = randomUUID();
    const episode = randomUUID();
    await admin.query(`INSERT INTO app.a4003_usage_reminders
      (person_id,policy_applicability_context,episode_id,milestone,created_at)
      SELECT $1,$2,$3,n,timestamptz '2026-01-01T00:00:00.000001Z' +
        CASE WHEN n=1 THEN interval '1 microsecond' ELSE interval '0' END
      FROM generate_series(1,22) n`, [actor.personId, context, episode]);
    const before = await snapshot(actor);
    const pages = await read(actor, context);
    expect(pages.map(page => page.length)).toEqual([20, 2]);
    expect(pages.flat().map(row => row.milestone)).toEqual([...Array.from({length: 21}, (_, i) => i+2), 1]);
    expect(pages.flat().every(row => row.episodeState === 'UNVERIFIED')).toBe(true);
    expect(pages[1]!.map(row => row.createdAt)).toEqual(['2026-01-01T00:00:00.000001Z','2026-01-01T00:00:00.000002Z']);
    expect(await snapshot(actor)).toEqual(before);
  });

  it('allows continuation only in the original transaction even with identical identity and connection', async () => {
    const actor = await createActor();
    const context = randomUUID();
    await admin.query(`INSERT INTO app.a4003_usage_reminders
      (person_id,policy_applicability_context,episode_id,milestone,created_at)
      SELECT $1,$2,$3,n,timestamptz '2026-01-01T00:00:00Z'
      FROM generate_series(1,21) n`, [actor.personId, context, randomUUID()]);
    const before = await snapshot(actor);
    const { client, suspended } = await withActor(app, actor, async tx => {
      const control = readCreatedA4003ReminderBatches(tx, actor, context);
      const suspended = readCreatedA4003ReminderBatches(tx, actor, context);
      const first = await control.next();
      expect(first.value).toHaveLength(20);
      expect(await suspended.next()).toEqual(first);
      expect(await control.next()).toMatchObject({ done: false, value: [{ milestone: 21 }] });
      return { client: tx, suspended };
    });
    await withActor(app, actor, async tx => {
      expect(tx).toBe(client);
      await expect(suspended.next()).rejects.toThrow('A4003_REMINDER_TRANSACTION_CHANGED');
    });
    expect(await snapshot(actor)).toEqual(before);
  });

  it('waits for the scope writer and never reads rolled-back milestones', async () => {
    const actor = await createActor();
    const context = randomUUID();
    const episode = await withActor(app, actor, tx => enterA4003UsageEpisode(tx, actor, context));
    const before = await snapshot(actor);
    const waiting = Promise.withResolvers<number>();
    let reader: Promise<IteratorResult<readonly unknown[], void>> | undefined;
    await expect(withActor(app, actor, async tx => {
      await recordCertifiedA4003Observation(tx, actor, certifiedInterval(actor, context, episode.episodeId));
      const writer = (await tx.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      reader = withActor(resumedApp, actor, async client => {
        waiting.resolve((await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
        return readCreatedA4003ReminderBatches(client, actor, context).next();
      });
      const pid = await waiting.promise;
      await expect.poll(async () => (await admin.query('SELECT pg_blocking_pids($1) AS blockers', [pid])).rows[0].blockers)
        .toContain(writer);
      throw new Error('ROLLBACK_OBSERVATION');
    })).rejects.toThrow('ROLLBACK_OBSERVATION');
    await expect(reader).resolves.toMatchObject({ done: true });
    expect(await snapshot(actor)).toEqual(before);
  });
});
