import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import { fromDrizzle, PgBoss } from 'pg-boss';

const queue = 'family-memory-a1001';

/** Isolated one-shot attempt. No work can be released past the rollback. */
export async function runFamilyMemoryAttempt(pool: Pool): Promise<'IDLE' | 'BLOCKED'> {
  const blocked = new Error('FAMILY_MEMORY_ROLLBACK');
  try {
    return await drizzle(pool).transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '2s'`);
      const reservation = await tx.execute<{ id: string | null }>(sql`SELECT app.reserve_family_memory_attempt() AS id`);
      const id = reservation.rows[0]?.id;
      if (id === null) return 'IDLE' as const;
      if (!id) throw new Error('FAMILY_MEMORY_RESERVATION_UNKNOWN');
      const db = fromDrizzle(tx, sql);
      const boss = new PgBoss({
        db, schema: 'pgboss', migrate: false, createSchema: false,
        supervise: false, schedule: false, registerInstance: false, useListenNotify: false,
      });
      let retryCount: number;
      try {
        await boss.start();
        const [job] = await boss.fetch<{ kind: string; eventId: string; assertionId: string }>(queue, { batchSize: 1, db });
        if (!job || job.id !== id || !['EXTRACT', 'REBUILD'].includes(job.data.kind)
          || !job.data.eventId || !job.data.assertionId || Object.keys(job.data).length !== 3) {
          throw new Error('FAMILY_MEMORY_RESERVATION_MISMATCH');
        }
        retryCount = job.retryCount;
      } finally {
        await boss.stop({ graceful: false });
      }
      await tx.execute(sql`SELECT app.verify_family_memory_attempt(${id}::uuid, ${retryCount}::integer)`);
      throw blocked;
    });
  } catch (error) {
    // Drizzle rethrows this exact sentinel only after awaiting ROLLBACK.
    if (error === blocked) return 'BLOCKED';
    throw error;
  }
}
