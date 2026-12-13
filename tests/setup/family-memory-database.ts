import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = fileURLToPath(new URL('../..', import.meta.url));
const databaseVariables = ['DATABASE_URL', 'MIGRATION_DATABASE_URL', 'TEST_ADMIN_DATABASE_URL'] as const;

/**
 * Create a disposable real PostgreSQL database migrated through the canonical
 * runner (including migration 078) for one Slice 34 test file.
 */
export async function createFamilyMemoryTestDatabase(): Promise<() => Promise<void>> {
  const database = `xsy_family_memory_${randomUUID().replaceAll('-', '')}`;
  const original = databaseVariables.map((name) => {
    const url = process.env[name];
    if (!url) throw new Error(`${name} is required to set up the family memory test database`);
    return { name, url };
  });
  const target = original.map(({ name, url }) => {
    const connection = new URL(url);
    connection.pathname = `/${database}`;
    return { name, url: connection.toString() };
  });
  const adminUrl = new URL(original[2]!.url);
  adminUrl.pathname = '/postgres';
  const admin = new pg.Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${database}" OWNER xiaoshuyin_migrator`);
  } catch (error) {
    await admin.end();
    throw error;
  }

  const close = async () => {
    for (const { name, url } of original) process.env[name] = url;
    try {
      // A pool client released during teardown can still be closing on the
      // wire; DROP ... WITH (FORCE) would then terminate it and emit an
      // unhandled 57P01. Wait until every backend has really left.
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const { rows } = await admin.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1',
          [database]
        );
        if (rows[0]!.n === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      await admin.query(`DROP DATABASE "${database}" WITH (FORCE)`);
    } finally {
      await admin.end();
    }
  };

  try {
    const targetDb = new pg.Client({ connectionString: target[2]!.url.replace(/\/[^/]+$/, `/${database}`) });
    await targetDb.connect();
    try {
      await targetDb.query('CREATE EXTENSION IF NOT EXISTS vector');
    } finally {
      await targetDb.end();
    }
    execFileSync(process.execPath, ['scripts/db-migrate.mjs'], {
      cwd: root,
      env: {
        ...process.env,
        MIGRATIONS_DIR: fileURLToPath(new URL('../../db/migrations', import.meta.url)),
        MIGRATION_DATABASE_URL: target[1]!.url,
      },
      timeout: 120_000,
    });
    execFileSync(process.execPath, ['db/operations/provision-professional-knowledge-commit-key.mjs', 'install'], {
      cwd: root,
      env: { ...process.env, PROFESSIONAL_KNOWLEDGE_COMMIT_PROVISIONING_DATABASE_URL: target[2]!.url },
      timeout: 15_000,
    });
    for (const { name, url } of target) process.env[name] = url;
    return close;
  } catch (error) {
    await close();
    throw error;
  }
}
