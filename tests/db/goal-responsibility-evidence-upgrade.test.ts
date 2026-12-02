import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { Client } from 'pg';
import { expect, it } from 'vitest';
import { repoMigrationFiles } from '../setup/migrations.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const MIGRATIONS = join(ROOT, 'db', 'migrations');
const TARGET = '044_goal_responsibility_evidence.sql';

function databaseUrl(envName: string, database: string): string {
  const setting = process.env[envName];
  if (!setting) throw new Error(`${envName} is required for the 044 upgrade test`);
  const url = new URL(setting);
  url.pathname = `/${database}`;
  return url.toString();
}

function migrateTo(migrationUrl: string, directory: string): string {
  return execFileSync(process.execPath, [join(ROOT, 'scripts/db-migrate.mjs')], {
    cwd: ROOT,
    env: { ...process.env, MIGRATION_DATABASE_URL: migrationUrl, MIGRATIONS_DIR: directory },
    encoding: 'utf8',
    timeout: 120_000,
  });
}

it('applies migration 044 over a real pre-044 ledger, preserves history, and installs a scoped guard', async () => {
  const database = `xsy_goal_044_${randomUUID().replaceAll('-', '')}`;
  const migrationUrl = databaseUrl('MIGRATION_DATABASE_URL', database);
  const admin = new Client({ connectionString: databaseUrl('TEST_ADMIN_DATABASE_URL', 'postgres') });
  const migrator = new Client({ connectionString: migrationUrl });
  const app = new Client({ connectionString: databaseUrl('DATABASE_URL', database) });
  const baselineFiles = repoMigrationFiles.filter((filename) => filename < TARGET);
  const beforeDir = mkdtempSync(join(tmpdir(), 'xsy-goal-pre-044-'));
  let databaseCreated = false;

  try {
    await admin.connect();
    await admin.query(`CREATE DATABASE "${database}" OWNER xiaoshuyin_migrator`);
    databaseCreated = true;

    for (const filename of baselineFiles) {
      copyFileSync(join(MIGRATIONS, filename), join(beforeDir, filename));
    }
    expect(migrateTo(migrationUrl, beforeDir)).toContain(
      `Migration complete: ${baselineFiles.length} new, 0 previously applied.`
    );

    await migrator.connect();
    const readLedger = () => migrator.query<{
      filename: string;
      applied_at: Date;
      content_checksum: string;
      checksum_origin: string;
    }>(`
      SELECT filename, applied_at, content_checksum, checksum_origin
      FROM schema_migrations ORDER BY filename
    `);
    const before = (await readLedger()).rows;
    expect(before.map(({ filename }) => filename)).toEqual(baselineFiles);
    const absence = await migrator.query(
      "SELECT to_regprocedure('app.goal_responsibilities_supported(uuid,jsonb)') AS guard"
    );
    expect(absence.rows).toEqual([{ guard: null }]);

    const upgraded = migrateTo(migrationUrl, MIGRATIONS);
    expect(upgraded).toContain(`APPLY ${TARGET}`);
    expect(upgraded).toContain(
      `Migration complete: ${repoMigrationFiles.length - baselineFiles.length} new, ${baselineFiles.length} previously applied.`
    );
    const after = (await readLedger()).rows;
    expect(after.map(({ filename }) => filename)).toEqual(repoMigrationFiles);
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after.find(({ filename }) => filename === TARGET)).toMatchObject({
      filename: TARGET,
      content_checksum: createHash('sha256').update(readFileSync(join(MIGRATIONS, TARGET))).digest('hex'),
      checksum_origin: 'APPLIED',
    });

    const permissions = await migrator.query(`
      SELECT p.proname, p.prosecdef AS security_definer, p.proconfig,
        has_function_privilege('xiaoshuyin_app', p.oid, 'EXECUTE') AS app_execute,
        EXISTS (
          SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS acl
          WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
        ) AS public_execute
      FROM pg_proc p
      WHERE p.oid IN (
        'app.goal_responsibilities_supported(uuid,jsonb)'::regprocedure,
        'app.guard_goal_responsibility_confirmation()'::regprocedure
      )
      ORDER BY p.proname
    `);
    const has059 = after.some(({ filename }) => filename === '059_goal_self_responsibility.sql');
    expect(permissions.rows).toEqual([
      { proname: 'goal_responsibilities_supported', security_definer: false, proconfig: ['search_path=pg_catalog, public, pg_temp'], app_execute: true, public_execute: false },
      { proname: 'guard_goal_responsibility_confirmation', security_definer: has059, proconfig: has059 ? ['search_path=pg_catalog, pg_temp'] : ['search_path=pg_catalog, public, pg_temp'], app_execute: false, public_execute: false },
    ]);

    const trigger = await migrator.query(`
      SELECT pg_get_triggerdef(oid) AS definition FROM pg_trigger
      WHERE tgrelid = 'public.goals'::regclass
        AND tgname = 'goals_responsibility_confirmation_guard'
    `);
    expect(trigger.rows).toEqual([{
      definition: 'CREATE TRIGGER goals_responsibility_confirmation_guard BEFORE UPDATE OF confirmation_state ON public.goals FOR EACH ROW EXECUTE FUNCTION app.guard_goal_responsibility_confirmation()',
    }]);

    await app.connect();
    const invalidInput = await app.query(`
      SELECT app.goal_responsibilities_supported($1, NULL) AS missing_responsibilities,
        app.goal_responsibilities_supported($1, 'null'::jsonb) AS null_responsibilities,
        app.goal_responsibilities_supported($1, '{}'::jsonb) AS non_array_responsibilities,
        app.goal_responsibilities_supported(NULL, '[]'::jsonb) AS missing_case
    `, [randomUUID()]);
    expect(invalidInput.rows).toEqual([{
      missing_responsibilities: false,
      null_responsibilities: false,
      non_array_responsibilities: false,
      missing_case: false,
    }]);

    expect(migrateTo(migrationUrl, MIGRATIONS)).toContain(
      `Migration complete: 0 new, ${repoMigrationFiles.length} previously applied.`
    );
    expect((await readLedger()).rows).toEqual(after);
  } finally {
    try {
      await Promise.all([app.end(), migrator.end()]);
      if (databaseCreated) await admin.query(`DROP DATABASE "${database}" WITH (FORCE)`);
    } finally {
      await admin.end();
      rmSync(beforeDir, { recursive: true, force: true });
    }
  }
}, 240_000);
