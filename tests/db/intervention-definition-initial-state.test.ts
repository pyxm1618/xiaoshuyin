import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, expect, it } from 'vitest';
import { withIdentityTransaction } from '../../apps/server/api/src/db/tx.js';
import { createAdminPool } from '../setup/db.js';
import { repoMigrationFiles } from '../setup/migrations.js';

const runtime = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
const migrationFile = '063_intervention_definition_candidate_insert.sql';
const root = fileURLToPath(new URL('../../', import.meta.url));
const policyQuery = `SELECT permissive, cmd, roles::text[], with_check
                       FROM pg_policies
                      WHERE schemaname = 'public'
                        AND tablename = 'intervention_definitions'
                        AND policyname = 'intervention_definitions_candidate_insert'`;
const expectedPolicy = [{
  permissive: 'RESTRICTIVE',
  cmd: 'INSERT',
  roles: ['xiaoshuyin_app'],
  with_check: "(definition_state = 'CANDIDATE'::text)",
}];

afterAll(() => runtime.end());

it('limits the application role to candidate inserts independently of staff authorization', async () => {
  const { rows } = await runtime.query(policyQuery);
  expect(rows).toEqual(expectedPolicy);
});

function databaseUrl(base: string, name: string): string {
  const url = new URL(base);
  url.pathname = `/${name}`;
  return url.toString();
}

function migrate(connectionString: string, migrationsDir: string): string {
  return execFileSync(process.execPath, [join(root, 'scripts', 'db-migrate.mjs')], {
    cwd: root,
    env: { ...process.env, MIGRATION_DATABASE_URL: connectionString, MIGRATIONS_DIR: migrationsDir },
    encoding: 'utf8',
    timeout: 120_000,
  });
}

const insertFixture = `INSERT INTO intervention_definitions (
  scene_id, intervention_code, version, content_hash, definition_state,
  target_problem_or_mechanism, formulation_dependencies,
  supporting_evidence_requirements, applicable_conditions,
  exclusion_or_contraindication_conditions, age_and_development_scope,
  rationale, intervention_steps, participation_and_consent_requirements,
  baseline_and_observation, expected_observable_change, burden_and_barriers,
  adverse_or_worsening_signals, review_window_and_criteria,
  stop_reassess_safety_referral_conditions, allowed_combinations,
  conflicting_interventions, professional_source_refs, created_by_person_id,
  superseded_at, retired_at
) VALUES (
  'DIGITAL_USE', $1, 1, repeat('a', 64), $2,
  'Upgrade fixture', '[]', '[]', '[]', '[]', '{"development_stages":[]}',
  'Upgrade fixture', '[]', '{"required_participation_refs":[],"required_consent_purposes":[]}',
  '{}', '[]', '[]', '[]', '{}', '[]', '[]', '[]', '[]', $3,
  CASE WHEN $2 = 'SUPERSEDED' THEN clock_timestamp() END,
  CASE WHEN $2 = 'RETIRED' THEN clock_timestamp() END
) RETURNING id, definition_state`;

it('upgrades an existing database and checks candidate-only writes under the real application role', async () => {
  const migrationBaseUrl = process.env['MIGRATION_DATABASE_URL'];
  const adminBaseUrl = process.env['TEST_ADMIN_DATABASE_URL'];
  const appBaseUrl = process.env['DATABASE_URL'];
  if (!migrationBaseUrl || !adminBaseUrl || !appBaseUrl) {
    throw new Error('D01 upgrade requires MIGRATION_DATABASE_URL, TEST_ADMIN_DATABASE_URL, and DATABASE_URL');
  }
  const admin = createAdminPool();
  const database = `xiaoshuyin_d01_${randomUUID().replaceAll('-', '')}`;
  const migrationsDir = mkdtempSync(join(tmpdir(), 'xiaoshuyin-d01-migrations-'));
  const migrationUrl = databaseUrl(migrationBaseUrl, database);
  const seed = new pg.Client({ connectionString: databaseUrl(adminBaseUrl, database) });
  const app = new pg.Pool({ connectionString: databaseUrl(appBaseUrl, database) });
  let createdDatabase = false;
  try {
    expect(repoMigrationFiles).toContain(migrationFile);
    const previousMigrations = repoMigrationFiles.filter((filename) => filename < migrationFile);
    for (const filename of previousMigrations) {
      copyFileSync(join(root, 'db', 'migrations', filename), join(migrationsDir, filename));
    }

    await admin.query(`CREATE DATABASE "${database}" OWNER xiaoshuyin_migrator`);
    createdDatabase = true;
    expect(migrate(migrationUrl, migrationsDir)).toContain(
      `Migration complete: ${previousMigrations.length} new, 0 previously applied.`
    );
    await seed.connect();
    const { rows: [account] } = await seed.query<{ id: string }>(
      'INSERT INTO accounts (wechat_openid) VALUES ($1) RETURNING id', [database]
    );
    const { rows: [person] } = await seed.query<{ id: string }>(
      'INSERT INTO persons (account_id, created_by_account_id) VALUES ($1, $1) RETURNING id', [account!.id]
    );
    // Seed a historical row in the scratch database before applying 063.
    await seed.query(insertFixture, ['UPGRADE_HISTORICAL', 'CURRENT', person!.id]);

    const identity = { accountId: account!.id, purpose: 'SELF_IDENTITY' };
    const readHistorical = () => withIdentityTransaction(app, identity, async (tx) => {
      const { rows } = await tx.query(
        'SELECT * FROM intervention_definitions WHERE intervention_code = $1', ['UPGRADE_HISTORICAL']
      );
      return rows;
    });
    const history = await readHistorical();
    expect(history).toEqual([expect.objectContaining({ version: 1, definition_state: 'CURRENT' })]);
    expect((await app.query(policyQuery)).rows).toEqual([]);

    copyFileSync(join(root, 'db', 'migrations', migrationFile), join(migrationsDir, migrationFile));
    expect(migrate(migrationUrl, migrationsDir)).toContain(
      `Migration complete: 1 new, ${previousMigrations.length} previously applied.`
    );
    expect((await app.query(policyQuery)).rows).toEqual(expectedPolicy);
    const { rows: runtimeRole } = await app.query(
      "SELECT current_user AS role, row_security_active('public.intervention_definitions') AS rls_active"
    );
    expect(runtimeRole).toEqual([{ role: 'xiaoshuyin_app', rls_active: true }]);
    expect(await readHistorical()).toEqual(history);

    const insertAsApplication = (state: string) => withIdentityTransaction(app, identity, async (tx) => {
      const { rows } = await tx.query(insertFixture, ['UPGRADE_NEW', state, person!.id]);
      return rows;
    });
    await expect(insertAsApplication('CANDIDATE')).rejects.toMatchObject({ code: '42501' });
    await seed.query(
      `INSERT INTO staff_assignments
         (account_id, person_id, capability, scope_type, granted_by_account_id)
       VALUES ($1, $2, 'PROFESSIONAL_REVIEW', 'GLOBAL', $1)`,
      [account!.id, person!.id]
    );
    for (const state of ['CURRENT', 'SUPERSEDED', 'RETIRED']) {
      await expect(insertAsApplication(state), state).rejects.toMatchObject({ code: '42501' });
    }
    await expect(insertAsApplication('CANDIDATE')).resolves.toEqual([
      expect.objectContaining({ definition_state: 'CANDIDATE' }),
    ]);

    expect(migrate(migrationUrl, migrationsDir)).toContain(
      `Migration complete: 0 new, ${previousMigrations.length + 1} previously applied.`
    );
    expect((await app.query(policyQuery)).rows).toEqual(expectedPolicy);
    expect(await readHistorical()).toEqual(history);
  } finally {
    await app.end();
    await seed.end();
    if (createdDatabase) await admin.query(`DROP DATABASE "${database}"`);
    await admin.end();
    rmSync(migrationsDir, { recursive: true, force: true });
  }
}, 120_000);
