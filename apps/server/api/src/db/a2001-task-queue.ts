import { sql } from 'drizzle-orm';
import { fromDrizzle, PgBoss } from 'pg-boss';
import { z } from 'zod';
import type { SafetyDrizzleTx } from './drizzle-tx.js';

const pointer = z.strictObject({ runId: z.uuid().lowercase() });

// Only the caller's transaction can see its new binding. Its deferred check
// also rejects a missing job if the caller catches a failed send.
export async function enqueueA2001Run(tx: SafetyDrizzleTx, input: unknown): Promise<void> {
  const { runId } = pointer.parse(input);
  const db = fromDrizzle(tx, sql);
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
