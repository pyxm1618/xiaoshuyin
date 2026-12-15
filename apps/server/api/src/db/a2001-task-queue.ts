import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { fromDrizzle, PgBoss } from 'pg-boss';
import { z } from 'zod';
import type { SafetyDrizzleTx } from './drizzle-tx.js';

const pointer = z.strictObject({ runId: z.uuid().lowercase() });

// Only the caller's transaction can see its new binding. Its deferred check
// also rejects a missing job if the caller catches a failed send.
export async function enqueueA2001Run(tx: SafetyDrizzleTx | PoolClient, input: unknown): Promise<void> {
  const { runId } = pointer.parse(input);
  // 030 owns BEGIN and settlement. Wrap its checked-out client in place,
  // without opening a second transaction or introducing a savepoint.
  if ('release' in tx && tx.getTransactionStatus() !== 'T') {
    throw new Error('A2001_ACTIVE_TRANSACTION_REQUIRED');
  }
  const db = fromDrizzle('release' in tx ? drizzle(tx) : tx, sql);
  const producer = new PgBoss({
    db, schema: 'pgboss', migrate: false, createSchema: false, supervise: false,
    schedule: false, registerInstance: false, useListenNotify: false,
  });
  try {
    await producer.start();
    const id = await producer.send('a2001-task', { runId }, {
      db, id: runId, singletonKey: runId, retryLimit: 0,
    });
    if (id !== runId) throw new Error('A2001_ENQUEUE_NOT_CONFIRMED');
  } finally {
    await producer.stop({ graceful: false });
  }
}
