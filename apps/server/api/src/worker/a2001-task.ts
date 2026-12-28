import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import type { CycleObserver } from './worker-heartbeat-observation.js';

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
  return runReconciliationLoop(pool, signal);
}

async function runReconciliationLoop(pool: pg.Pool, signal: AbortSignal, observation?: CycleObserver): Promise<void> {
  while (!signal.aborted) {
    let count: number;
    try { count = await reconcileA2001Jobs(pool); }
    catch (error) { observation?.settled(false); throw error; }
    observation?.settled(true);
    if (count === 32) continue;
    try {
      await delay(1000, undefined, { signal });
    } catch (error) {
      if (signal.aborted && error instanceof Error && error.name === 'AbortError') return;
      throw error;
    }
  }
}

// The original source CLI can also be executed directly by Node, whose native
// TypeScript loader does not rewrite a .js specifier to .ts. The literal .js
// import is the normal Bun/compiled path; only a local module-not-found from
// a direct .ts entry may try the same fixed, side-effect-free source module.
async function startObservation(): Promise<CycleObserver | undefined> {
  if (!process.env['XSY_A2001_WORKER_METRICS_ENDPOINT']) return;
  try {
    let observationModule: typeof import('./worker-heartbeat-observation.js');
    try {
      observationModule = await import('./worker-heartbeat-observation.js');
    } catch (error) {
      if (!import.meta.url.endsWith('.ts') || !(error instanceof Error) ||
          !('code' in error) || error.code !== 'ERR_MODULE_NOT_FOUND') return;
      observationModule = await import(new URL('./worker-heartbeat-observation.ts', import.meta.url).href);
    }
    return await observationModule.startA2001ReconciliationObservation();
  } catch { return; }
}

// Run separately from the API and the 097 sweeper. The database verifies
// the provisioned session user on every pass, including the first one.
async function startReconciliation(signal: AbortSignal,
  captureObservation: (observation: CycleObserver | undefined) => void): Promise<void> {
  const connectionString = process.env['DATABASE_URL'];
  if (!connectionString?.trim()) throw new Error('A2001_WORKER_DATABASE_REQUIRED');
  const pool = new pg.Pool({
    connectionString, max: 1, connectionTimeoutMillis: 3000,
    statement_timeout: 5000, query_timeout: 7000, allowExitOnIdle: true,
  });
  pool.on('error', () => console.error('A2001_WORKER_IDLE_CONNECTION_FAILED'));
  try {
    const observation = await startObservation();
    captureObservation(observation);
    await runReconciliationLoop(pool, signal, observation);
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const stop = new AbortController();
  process.once('SIGINT', () => stop.abort());
  process.once('SIGTERM', () => stop.abort());
  let observation: CycleObserver | undefined, clean = false;
  startReconciliation(stop.signal, current => { observation = current; }).then(() => { clean = true; }).catch(() => {
    console.error('A2001_RECONCILIATION_FAILED');
    process.exitCode = 1;
  }).finally(() => observation?.finish(clean).catch(() => {}));
}
