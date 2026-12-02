import { sql } from 'drizzle-orm';
import { fromDrizzle, PgBoss } from 'pg-boss';
import type { SafetyDrizzleTx } from './drizzle-tx.js';

interface CaregiverFollowupSchedule {
  readonly scheduleId: string;
  readonly scheduleRevision: number;
  readonly dueAt: Date;
}

const scheduleIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Return the job ID, or null when the same schedule revision is already queued. */
export async function enqueueCaregiverFollowup(
  tx: SafetyDrizzleTx,
  { scheduleId, scheduleRevision, dueAt }: CaregiverFollowupSchedule,
): Promise<string | null> {
  if (typeof scheduleId !== 'string' || !scheduleIdPattern.test(scheduleId) ||
      !Number.isInteger(scheduleRevision) || scheduleRevision < 1 || scheduleRevision > 2_147_483_647 ||
      !(dueAt instanceof Date) || !Number.isFinite(dueAt.getTime())) {
    throw new RangeError('Invalid caregiver follow-up schedule identity, revision or due time');
  }

  // Both queue metadata reads and the actual INSERT use the caller's connection.
  // pg-boss initializes its cache here, while migration 052 owns the schema.
  const db = fromDrizzle(tx, sql);
  const producer = new PgBoss({
    db,
    schema: 'pgboss',
    migrate: false,
    createSchema: false,
    supervise: false,
    schedule: false,
    registerInstance: false,
    useListenNotify: false,
  });
  try {
    await producer.start();
    return await producer.send('caregiver-followup', { scheduleId, scheduleRevision }, {
      db,
      singletonKey: scheduleId + ':' + scheduleRevision,
      startAfter: dueAt,
    });
  } finally {
    await producer.stop({ graceful: false });
  }
}
