import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import { fromDrizzle, PgBoss } from 'pg-boss';

const queue = 'family-memory-a1001';

/** Run once with a dedicated service pool. No caregiver session is installed. */
export async function runFamilyMemoryCleanup(pool: Pool): Promise<'IDLE' | 'COMPLETED'> {
  return drizzle(pool).transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL lock_timeout = '2s'`);
    const db = fromDrizzle(tx, sql);
    const boss = new PgBoss({
      db, schema: 'pgboss', migrate: false, createSchema: false,
      supervise: false, schedule: false, registerInstance: false, useListenNotify: false,
    });
    try {
      await boss.start();
      const [job] = await boss.fetch<{ kind: string }>(queue, { batchSize: 1, db });
      if (!job) return 'IDLE';
      if (job.data.kind !== 'CLEANUP') throw new Error('FAMILY_MEMORY_WRONG_QUEUE_KIND');
      await tx.execute(sql`SELECT app.cleanup_family_memory_a1001(${job.id}::uuid, ${job.retryCount}::integer)`);
      const result = await boss.complete(queue, job, null, { db });
      if (result.affected !== 1) throw new Error('FAMILY_MEMORY_CLEANUP_NOT_SETTLED');
      return 'COMPLETED';
    } finally {
      await boss.stop({ graceful: false });
    }
  });
}
