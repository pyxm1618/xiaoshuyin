import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

type Counts = { timed_out: number; abandoned: number };

export async function sweepExpiredTasks(pool: pg.Pool): Promise<Counts> {
  // One autocommit statement. Only report counts after PostgreSQL has settled it.
  const { rows } = await pool.query<Counts>('SELECT * FROM task_expiry.sweep(32)');
  const counts = rows[0];
  if (rows.length !== 1 || !counts ||
    !Number.isInteger(counts.timed_out) || !Number.isInteger(counts.abandoned) ||
    counts.timed_out < 0 || counts.abandoned < 0 || counts.timed_out + counts.abandoned > 32) {
    throw new Error('INVALID_TASK_EXPIRY_COUNTS');
  }
  return counts;
}

export async function runExpiryWorker(connectionString: string, signal: AbortSignal): Promise<void> {
  const pool = new pg.Pool({
    connectionString, max: 1, connectionTimeoutMillis: 3000, statement_timeout: 5000,
    query_timeout: 7000, allowExitOnIdle: true,
  });
  pool.on('error', () => console.error('TASK_EXPIRY_IDLE_CONNECTION_FAILED'));
  try {
    while (!signal.aborted) {
      console.info(await sweepExpiredTasks(pool));
      if (signal.aborted) break;
      try {
        await delay(5000, undefined, { signal });
      } catch (error) {
        if (!signal.aborted || !(error instanceof Error) || error.name !== 'AbortError') throw error;
      }
    }
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const connectionString = process.env['DATABASE_URL'];
  if (!connectionString) throw new Error('TASK_EXPIRY_DATABASE_REQUIRED');
  const stop = new AbortController();
  process.once('SIGINT', () => stop.abort());
  process.once('SIGTERM', () => stop.abort());
  runExpiryWorker(connectionString, stop.signal).catch(() => {
    console.error('TASK_EXPIRY_SWEEP_FAILED');
    process.exitCode = 1;
  });
}
