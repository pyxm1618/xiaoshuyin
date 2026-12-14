import { setTimeout as delay } from 'node:timers/promises';
import type pg from 'pg';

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
