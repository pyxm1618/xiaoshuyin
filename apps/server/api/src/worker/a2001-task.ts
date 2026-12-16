import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import pg from 'pg';

// 097 settles Runs independently. This loop owns only the corresponding
// terminal queue entries. It must never claim, resend or release an answer.
export async function reconcileA2001Jobs(pool: pg.Pool): Promise<number> {
  const { rows } = await pool.query<{ settled: number }>(
    'SELECT app.reconcile_a2001_jobs() AS settled',
  );
  const count = rows[0]?.settled;
  if (rows.length !== 1 || count === undefined || !Number.isInteger(count) || count < 0 || count > 32) {
    throw new Error('A2001_INVALID_RECONCILIATION_COUNT');
  }
  return count;
}

export async function runA2001Reconciliation(pool: pg.Pool, signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    const count = await reconcileA2001Jobs(pool);
    if (count === 32) continue;
    try {
      await delay(1000, undefined, { signal });
    } catch (error) {
      if (signal.aborted && error instanceof Error && error.name === 'AbortError') return;
      throw error;
    }
  }
}

// Run separately from the API and the 097 sweeper. The database verifies
// the provisioned session user on every pass, including the first one.
async function startReconciliation(signal: AbortSignal): Promise<void> {
  const connectionString = process.env['DATABASE_URL'];
  if (!connectionString?.trim()) throw new Error('A2001_WORKER_DATABASE_REQUIRED');
  const pool = new pg.Pool({
    connectionString, max: 1, connectionTimeoutMillis: 3000,
    statement_timeout: 5000, query_timeout: 7000, allowExitOnIdle: true,
  });
  pool.on('error', () => console.error('A2001_WORKER_IDLE_CONNECTION_FAILED'));
  try {
    await runA2001Reconciliation(pool, signal);
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const stop = new AbortController();
  process.once('SIGINT', () => stop.abort());
  process.once('SIGTERM', () => stop.abort());
  startReconciliation(stop.signal).catch(() => {
    console.error('A2001_RECONCILIATION_FAILED');
    process.exitCode = 1;
  });
}
