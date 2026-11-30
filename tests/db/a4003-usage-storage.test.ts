import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { withIdentityTransaction } from '../../apps/server/api/src/db/tx.js';
import {
  readA4003Usage,
  recordCertifiedA4003Observation,
} from '../../apps/server/api/src/services/a4003-usage-storage.js';
import { createAdminPool } from '../setup/db.js';
import { buildBindingApp } from '../setup/identity-binding.js';

const TWO_HOURS_MS = 7_200_000;
const START_MS = 1_750_000_000_000;
const admin = createAdminPool();
const app = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const resumedApp = new pg.Pool({ connectionString: process.env.DATABASE_URL });

afterAll(async () => {
  await Promise.all([admin.end(), app.end(), resumedApp.end()]);
});

async function createPerson() {
  const { rows: [account] } = await admin.query<{ id: string }>(
    "INSERT INTO accounts (wechat_openid) VALUES ($1) RETURNING id",
    [`a4003-usage-${randomUUID()}`],
  );
  const { rows: [person] } = await admin.query<{ id: string }>(
    'INSERT INTO persons (account_id, created_by_account_id) VALUES ($1, $1) RETURNING id',
    [account!.id],
  );
  return { accountId: account!.id, personId: person!.id };
}

function episodeScope() {
  return {
    policyApplicabilityContext: `policy-${randomUUID()}`,
    episodeId: randomUUID(),
  };
}

const identityOptions = (accountId: string) => ({ accountId, purpose: 'FAMILY_MANAGEMENT' });

describe('A4003 certified usage storage', () => {
  it('retains usage and a pending reminder through a fresh identity transaction', async () => {
    const actor = await createPerson();
    const scope = episodeScope();
    const interval = {
      ...scope, personId: actor.personId, observationId: randomUUID(),
      startMs: START_MS, endMs: START_MS + TWO_HOURS_MS,
    };
    await expect(withIdentityTransaction(app, identityOptions(actor.accountId), (tx) =>
      recordCertifiedA4003Observation(tx, actor, interval)
    )).resolves.toEqual({ elapsedMs: TWO_HOURS_MS, exceededThrough: 0, pendingMilestones: [] });

    const crossing = {
      ...interval, observationId: randomUUID(),
      startMs: interval.endMs, endMs: interval.endMs + 1,
    };
    await expect(withIdentityTransaction(resumedApp, identityOptions(actor.accountId), (tx) =>
      recordCertifiedA4003Observation(tx, actor, crossing)
    )).resolves.toEqual({ elapsedMs: TWO_HOURS_MS + 1, exceededThrough: 1, pendingMilestones: [1] });
    await expect(withIdentityTransaction(app, identityOptions(actor.accountId), (tx) =>
      readA4003Usage(tx, actor, scope)
    )).resolves.toEqual({ elapsedMs: TWO_HOURS_MS + 1, exceededThrough: 1, pendingMilestones: [1] });
  });

  it('resumes the same Person and pending reminder after backend relogin', async () => {
    const harness = await buildBindingApp();
    const code = `a4003-relogin-${randomUUID()}`;
    const login = () => harness.app.inject({
      method: 'POST', url: '/api/v1/auth/wechat', payload: { code },
    });
    const me = (token: string) => harness.app.inject({
      method: 'GET', url: '/api/v1/me', headers: { authorization: `Bearer ${token}` },
    });
    try {
      const initial = await login();
      expect(initial.statusCode).toBe(200);
      const { accountId, person, sessionToken } = initial.json<{
        accountId: string; person: { id: string }; sessionToken: string;
      }>();
      const actor = { accountId, personId: person.id };
      expect((await me(sessionToken)).statusCode).toBe(200);
      const scope = episodeScope();
      await withIdentityTransaction(app, identityOptions(accountId), (tx) =>
        recordCertifiedA4003Observation(tx, actor, {
          ...scope, personId: actor.personId, observationId: randomUUID(),
          startMs: START_MS, endMs: START_MS + TWO_HOURS_MS + 1,
        }));

      await admin.query("UPDATE accounts SET status = 'DISABLED' WHERE id = $1", [accountId]);
      await admin.query("UPDATE accounts SET status = 'ACTIVE' WHERE id = $1", [accountId]);
      expect((await me(sessionToken)).statusCode).toBe(401);

      const fresh = await login();
      expect(fresh.statusCode).toBe(200);
      const identity = fresh.json<{ accountId: string; person: { id: string }; sessionToken: string }>();
      expect({ accountId: identity.accountId, personId: identity.person.id }).toEqual(actor);
      expect(identity.sessionToken).not.toEqual(sessionToken);
      expect((await me(identity.sessionToken)).statusCode).toBe(200);
      await expect(withIdentityTransaction(resumedApp, identityOptions(identity.accountId), (tx) =>
        readA4003Usage(tx, actor, scope)
      )).resolves.toEqual({ elapsedMs: TWO_HOURS_MS + 1, exceededThrough: 1, pendingMilestones: [1] });
    } finally {
      await harness.close();
    }
  });

  it('counts overlapping, late, and duplicate observations once and excludes gaps', async () => {
    const actor = await createPerson();
    const scope = episodeScope();
    const later = {
      ...scope, personId: actor.personId, observationId: randomUUID(),
      startMs: START_MS + TWO_HOURS_MS * 3, endMs: START_MS + TWO_HOURS_MS * 4,
    };
    const earlier = {
      ...later, observationId: randomUUID(),
      startMs: START_MS, endMs: START_MS + TWO_HOURS_MS + 1,
    };
    const overlapping = {
      ...later, observationId: randomUUID(),
      startMs: later.startMs + 10, endMs: later.endMs,
    };
    const record = (pool: pg.Pool, observation: typeof later) =>
      withIdentityTransaction(pool, identityOptions(actor.accountId), (tx) =>
        recordCertifiedA4003Observation(tx, actor, observation));
    await record(app, later);
    await Promise.all([record(app, earlier), record(resumedApp, earlier), record(resumedApp, overlapping)]);

    const result = await withIdentityTransaction(resumedApp, identityOptions(actor.accountId), (tx) =>
      readA4003Usage(tx, actor, scope));
    expect(result).toEqual({
      elapsedMs: TWO_HOURS_MS * 2 + 1, exceededThrough: 2, pendingMilestones: [1, 2],
    });

    await expect(record(app, { ...earlier, endMs: earlier.endMs + 1 }))
      .rejects.toThrow('A4003_OBSERVATION_ID_CONFLICT');
    expect(await withIdentityTransaction(app, identityOptions(actor.accountId), (tx) =>
      readA4003Usage(tx, actor, scope))).toEqual(result);
  });

  it('isolates Person, purpose and applicability context', async () => {
    const owner = await createPerson();
    const other = await createPerson();
    const scope = episodeScope();
    const certified = {
      ...scope, personId: owner.personId, observationId: randomUUID(),
      startMs: START_MS, endMs: START_MS + TWO_HOURS_MS + 1,
    };
    await withIdentityTransaction(app, identityOptions(owner.accountId), (tx) =>
      recordCertifiedA4003Observation(tx, owner, certified));

    await expect(withIdentityTransaction(resumedApp, identityOptions(other.accountId), (tx) =>
      recordCertifiedA4003Observation(tx, other, certified))).rejects.toThrow();
    await expect(withIdentityTransaction(resumedApp, identityOptions(other.accountId), (tx) =>
      readA4003Usage(tx, owner, scope))).rejects.toThrow();

    const safeReads = [
      { actor: other, purpose: 'FAMILY_MANAGEMENT', scope },
      {
        actor: owner, purpose: 'FAMILY_MANAGEMENT',
        scope: { ...scope, policyApplicabilityContext: `other-policy-${randomUUID()}` },
      },
    ];
    for (const requested of safeReads) {
      await expect(withIdentityTransaction(app, {
        accountId: requested.actor.accountId, purpose: requested.purpose,
      }, (tx) => readA4003Usage(tx, requested.actor, requested.scope)))
        .resolves.toEqual({ elapsedMs: 0, exceededThrough: 0, pendingMilestones: [] });
    }
    await withIdentityTransaction(resumedApp, { accountId: owner.accountId, purpose: 'UNRELATED' }, async (tx) => {
      const { rows } = await tx.query('SELECT person_id FROM app.a4003_usage_reminders');
      expect(rows).toEqual([]);
      await expect(readA4003Usage(tx, owner, scope)).rejects.toThrow();
    });
    await withIdentityTransaction(resumedApp, identityOptions(other.accountId), async (tx) => {
      const observations = await tx.query('SELECT person_id FROM app.a4003_usage_observations WHERE person_id = $1', [owner.personId]);
      const reminders = await tx.query('SELECT person_id FROM app.a4003_usage_reminders WHERE person_id = $1', [owner.personId]);
      expect(observations.rows).toEqual([]);
      expect(reminders.rows).toEqual([]);
    });
  });

  it('rolls back the observation and pending reminder together', async () => {
    const actor = await createPerson();
    const scope = episodeScope();
    const certified = {
      ...scope, personId: actor.personId, observationId: randomUUID(),
      startMs: START_MS, endMs: START_MS + TWO_HOURS_MS + 1,
    };
    await expect(withIdentityTransaction(app, identityOptions(actor.accountId), async (tx) => {
      await expect(recordCertifiedA4003Observation(tx, actor, certified))
        .resolves.toMatchObject({ pendingMilestones: [1] });
      throw new Error('rollback certified observation fixture');
    })).rejects.toThrow('rollback certified observation fixture');

    await expect(withIdentityTransaction(resumedApp, identityOptions(actor.accountId), (tx) =>
      readA4003Usage(tx, actor, scope)
    )).resolves.toEqual({ elapsedMs: 0, exceededThrough: 0, pendingMilestones: [] });
    await expect(withIdentityTransaction(resumedApp, identityOptions(actor.accountId), (tx) =>
      recordCertifiedA4003Observation(tx, actor, certified)
    )).resolves.toMatchObject({ pendingMilestones: [1] });
  });

  it('reads the locked episode under read committed isolation', async () => {
    const actor = await createPerson();
    const tx = await app.connect();
    try {
      await tx.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await tx.query('SELECT app.set_identity_context($1, $2)', [actor.accountId, 'FAMILY_MANAGEMENT']);
      await expect(readA4003Usage(tx, actor, episodeScope()))
        .rejects.toThrow('A4003_USAGE_REQUIRES_READ_COMMITTED');
    } finally {
      await tx.query('ROLLBACK');
      tx.release();
    }
  });
});
