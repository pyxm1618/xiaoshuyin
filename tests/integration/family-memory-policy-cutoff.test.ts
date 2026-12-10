import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { buildApp } from '../../apps/server/api/src/app.js';
import { createAdminPool } from '../setup/db.js';
import { createFamilyMemoryTestDatabase } from '../setup/family-memory-database.js';
import { publishFamilyMemoryTechnicalPolicy } from '../support/family-memory-technical-scope.js';
import {
  createA1001OwnerSource,
  type FamilyMemoryOwnerSource,
} from '../support/family-memory-owner-source.js';
import {
  FamilyMemoryError,
  admitFamilyMemoryFromA1001,
  purgeFamilyMemoryForTechnicalDeletion,
} from '../../apps/server/api/src/services/family-memory.js';

let closeDatabase: (() => Promise<void>) | undefined;
let app: FastifyInstance;
let admin: pg.Pool;
let appPool: pg.Pool;
let migrator: pg.Client;

beforeAll(async () => {
  closeDatabase = await createFamilyMemoryTestDatabase();
  app = await buildApp();
  await app.ready();
  admin = createAdminPool();
  appPool = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
  migrator = new pg.Client({ connectionString: process.env['MIGRATION_DATABASE_URL'] });
  await migrator.connect();
});

afterAll(async () => {
  await migrator?.end().catch(() => undefined);
  await appPool?.end().catch(() => undefined);
  await admin?.end().catch(() => undefined);
  await app?.close().catch(() => undefined);
  await closeDatabase?.();
});

function serviceRequest(source: FamilyMemoryOwnerSource, overrides: Record<string, unknown> = {}) {
  return {
    pool: appPool,
    actor: { accountId: source.manager.accountId, personId: source.manager.personId },
    authorizationHeader: `Bearer ${source.manager.token}`,
    sessionSecret: process.env['SESSION_SECRET']!,
    caseId: source.caseId,
    targetPersonId: source.targetPersonId,
    ...overrides,
  };
}

async function expectFamilyMemoryCode(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(FamilyMemoryError);
    expect((error as FamilyMemoryError).code).toBe(code);
    return;
  }
  throw new Error(`expected FamilyMemoryError ${code}`);
}

describe('Slice 34 Group A — policy cutoff versus row-lock wait', () => {
  it('refuses a purge whose row lock wait crosses the technical policy cutoff', async () => {
    const source = await createA1001OwnerSource(app, admin, migrator, 'purge-cutoff', {
      publishMemoryPolicy: true,
    });
    const admitted = await admitFamilyMemoryFromA1001(serviceRequest(source));

    // Publishing a successor with a future effective_from closes the current
    // policy at that instant, so this purge evaluates a policy whose
    // effective_until is the cutoff.
    const cutoff = new Date(Date.now() + 2_500);
    await publishFamilyMemoryTechnicalPolicy(migrator, { effectiveFrom: cutoff });

    const blocker = new pg.Client({
      connectionString: process.env['TEST_ADMIN_DATABASE_URL'],
    });
    await blocker.connect();
    try {
      await blocker.query('BEGIN');
      const { rows: locked } = await blocker.query(
        'SELECT memory_id FROM derived_memories WHERE memory_id = $1 FOR UPDATE',
        [admitted.memoryId]
      );
      expect(locked).toHaveLength(1);

      const pending = purgeFamilyMemoryForTechnicalDeletion(
        serviceRequest(source, { memoryId: admitted.memoryId, version: admitted.version })
      );
      pending.catch(() => undefined);

      let blocked = false;
      for (let attempt = 0; attempt < 200 && !blocked; attempt += 1) {
        const { rows: waiting } = await admin.query(
          `SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database()
              AND state = 'active'
              AND wait_event_type = 'Lock'
              AND query LIKE '%purge_derived_memory%'
            LIMIT 1`
        );
        blocked = waiting.length > 0;
        if (!blocked) await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(blocked).toBe(true);

      const remainingMs = cutoff.getTime() - Date.now() + 300;
      if (remainingMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, remainingMs));
      }
      await blocker.query('COMMIT');

      await expectFamilyMemoryCode(pending, 'FAMILY_MEMORY_POLICY_STALE');

      const { rows: state } = await admin.query(
        'SELECT state, purged_at FROM derived_memories WHERE memory_id = $1',
        [admitted.memoryId]
      );
      expect(state).toEqual([{ state: 'CURRENT', purged_at: null }]);
      const { rows: links } = await admin.query(
        'SELECT count(*)::int AS n FROM memory_source_links WHERE memory_id = $1',
        [admitted.memoryId]
      );
      expect(links[0].n).toBe(1);
    } finally {
      await blocker.query('ROLLBACK').catch(() => undefined);
      await blocker.end().catch(() => undefined);
    }
  });
});

describe('Slice 34 Group A — SQL reader policy currentness', () => {
  const readers = [
    ['latest', 'app.read_latest_derived_memory($1, $2, $3, $4, $5)', false],
    ['lock', 'app.lock_derived_memory($1, $6, $2, $3, $4, $5)', true],
    ['links', 'app.read_derived_memory_links($1, $6, $2, $3, $4, $5)', true],
  ] as const;

  async function startReader(client: pg.PoolClient, source: FamilyMemoryOwnerSource) {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.family_id', $1, true),
              set_config('app.person_id', $2, true),
              set_config('app.account_id', $3, true),
              set_config('app.purpose', 'FAMILY_MANAGEMENT', true)`,
      [source.familyId, source.manager.personId, source.manager.accountId]
    );
    const { rows } = await client.query('SELECT session_user AS role');
    expect(rows[0].role).toBe('xiaoshuyin_app');
  }

  async function scheduleCutoff(policyOverrides?: { aiDisclosureRule: 'REQUIRED' }) {
    const { rows } = await admin.query("SELECT clock_timestamp() + interval '2.5 seconds' AS cutoff");
    const cutoff: Date = rows[0].cutoff;
    await publishFamilyMemoryTechnicalPolicy(migrator, { effectiveFrom: cutoff, policyOverrides });
    return cutoff;
  }

  async function waitPastCutoff(cutoff: Date) {
    const { rows } = await admin.query(
      `SELECT pg_sleep_until($1::timestamptz + interval '50 milliseconds'),
              clock_timestamp() >= $1::timestamptz AS reached`,
      [cutoff]
    );
    expect(rows[0].reached).toBe(true);
  }

  it.each(readers)('%s distinguishes a current result, an empty result and policy denial', async (
    label, reader, versioned
  ) => {
    const source = await createA1001OwnerSource(app, admin, migrator, `reader-${label}`, {
      publishMemoryPolicy: true,
    });
    const admitted = await admitFamilyMemoryFromA1001(serviceRequest(source));
    const cutoff = await scheduleCutoff({ aiDisclosureRule: 'REQUIRED' });
    const client = await appPool.connect();
    try {
      await startReader(client, source);
      const read = (memoryId: string) => client.query(`SELECT * FROM ${reader}`, [
        memoryId, source.familyId, source.caseId, source.manager.personId, source.targetPersonId,
        ...(versioned ? [admitted.version] : []),
      ]);
      expect((await read(admitted.memoryId)).rowCount).toBe(1);
      expect((await read(crypto.randomUUID())).rowCount).toBe(0);
      await waitPastCutoff(cutoff);
      await expect(read(admitted.memoryId)).rejects.toMatchObject({
        code: 'P0001',
        message: 'FAMILY_MEMORY_POLICY_BLOCKED',
      });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }, 15_000);

  it('refuses to release a locked result after the policy that authorized the read expires', async () => {
    const source = await createA1001OwnerSource(app, admin, migrator, 'reader-lock-cutoff', {
      publishMemoryPolicy: true,
    });
    const admitted = await admitFamilyMemoryFromA1001(serviceRequest(source));
    const cutoff = await scheduleCutoff();
    const blocker = await admin.connect();
    const reader = await appPool.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT memory_id FROM derived_memories WHERE memory_id = $1 FOR UPDATE', [
        admitted.memoryId,
      ]);
      await startReader(reader, source);
      await reader.query("SET LOCAL statement_timeout = '10s'");
      const { rows } = await reader.query('SELECT pg_backend_pid() AS pid');
      const pending = reader.query('SELECT * FROM app.lock_derived_memory($1, $2, $3, $4, $5, $6)', [
        admitted.memoryId, admitted.version, source.familyId, source.caseId,
        source.manager.personId, source.targetPersonId,
      ]);
      pending.catch(() => undefined);

      let waitingBeforeCutoff = false;
      for (let attempt = 0; attempt < 80 && !waitingBeforeCutoff; attempt += 1) {
        const { rows: activity } = await admin.query(
          `SELECT wait_event_type = 'Lock' AND clock_timestamp() < $2::timestamptz AS waiting
             FROM pg_stat_activity WHERE pid = $1`,
          [rows[0].pid, cutoff]
        );
        waitingBeforeCutoff = activity[0]?.waiting === true;
        if (!waitingBeforeCutoff) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(waitingBeforeCutoff).toBe(true);
      await waitPastCutoff(cutoff);
      await blocker.query('COMMIT');
      await expect(pending).rejects.toMatchObject({
        code: 'P0001',
        message: 'FAMILY_MEMORY_POLICY_STALE',
      });
    } finally {
      await blocker.query('ROLLBACK');
      await reader.query('ROLLBACK');
      blocker.release();
      reader.release();
    }
  }, 15_000);
});
