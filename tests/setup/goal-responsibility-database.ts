import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = fileURLToPath(new URL('../..', import.meta.url));
const databaseVariables = ['DATABASE_URL', 'MIGRATION_DATABASE_URL', 'TEST_ADMIN_DATABASE_URL'] as const;

export async function createGoalResponsibilityTestDatabase(): Promise<() => Promise<void>> {
  const database = `xsy_goal_responsibility_${randomUUID().replaceAll('-', '')}`;
  const original = databaseVariables.map((name) => {
    const url = process.env[name];
    if (!url) throw new Error(`${name} is required to set up the Goal responsibility test database`);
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
      // A local pool may resolve end() before its last backend disconnects.
      // Never terminate a client or hide a leaked connection during teardown.
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const sessions = await admin.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname = $1 AND backend_type = 'client backend' LIMIT 1",
          [database],
        );
        if (sessions.rowCount === 0) {
          await admin.query(`DROP DATABASE "${database}"`);
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw new Error(`Test database still has connected clients: ${database}`);
    } finally {
      await admin.end();
    }
  };

  try {
    // The canonical integration setup installs pgvector in template1.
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
