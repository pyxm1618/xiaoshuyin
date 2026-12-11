import { sql } from 'drizzle-orm';
import { fromDrizzle, PgBoss } from 'pg-boss';
import type { SafetyDrizzleTx } from './drizzle-tx.js';

interface CaregiverFollowupSchedule {
  readonly scheduleId: string;
  readonly scheduleRevision: number;
  readonly dueAt: Date | string;
}

const scheduleIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const databaseUtcInstantPattern = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?Z$/;
// The pinned Node 26 native API is not yet declared by TypeScript 5.9.
const temporal = (globalThis as typeof globalThis & {
  Temporal: { Instant: { from(value: string): unknown } };
}).Temporal;

function validDueTime(value: Date | string): boolean {
  if (value instanceof Date) return Number.isFinite(value.getTime());
  if (typeof value !== 'string' || !databaseUtcInstantPattern.test(value)) return false;
  try {
    temporal.Instant.from(value);
    return true;
  } catch {
    return false;
  }
}

/** Return the job ID, or null when the same schedule revision is already queued. */
export async function enqueueCaregiverFollowup(
  tx: SafetyDrizzleTx,
  { scheduleId, scheduleRevision, dueAt }: CaregiverFollowupSchedule,
): Promise<string | null> {
  if (typeof scheduleId !== 'string' || !scheduleIdPattern.test(scheduleId) ||
      !Number.isInteger(scheduleRevision) || scheduleRevision < 1 || scheduleRevision > 2_147_483_647 ||
      !validDueTime(dueAt)) {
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
      // pg-boss accepts the persisted UTC string unchanged. A Date would lose
      // PostgreSQL microseconds and violate the exact schedule/job binding.
      startAfter: dueAt,
    });
  } finally {
    await producer.stop({ graceful: false });
  }
}
