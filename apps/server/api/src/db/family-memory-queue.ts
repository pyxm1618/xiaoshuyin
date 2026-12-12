import { sql } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import { fromDrizzle, PgBoss } from 'pg-boss';
import type { SafetyDrizzleTx } from './drizzle-tx.js';
import type { A1001CompletionSource } from '../services/digital-use-node-response.js';

interface PreparedFamilyMemoryJob {
  readonly assertion_id: string;
  readonly kind: 'EXTRACT' | 'REBUILD' | 'CLEANUP';
  readonly job_key: string;
}

const queue = 'family-memory-a1001';

/** Isolated A1001 producer. The business command owns the transaction. */
export async function produceA1001FamilyMemory(
  client: PoolClient,
  tx: SafetyDrizzleTx,
  source: A1001CompletionSource,
): Promise<void> {
  const { rows: [prepared] } = await client.query<PreparedFamilyMemoryJob>(
    `SELECT * FROM app.prepare_family_memory_a1001_job($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      source.familyId, source.caseId, source.actorAccountId, source.targetPersonId,
      source.eventId, source.scenePackageVersion, source.nodeRevision, JSON.stringify(source.outputRefs),
    ],
  );
  if (!prepared) return;

  const payload = { kind: prepared.kind, eventId: source.eventId, assertionId: prepared.assertion_id };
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
    const jobId = await producer.send(queue, payload, { db, singletonKey: prepared.job_key });
    if (jobId === null) {
      const { rows: [existing] } = await client.query<{ equivalent: boolean }>(
        'SELECT app.family_memory_a1001_job_equivalent($1, $2) AS equivalent',
        [JSON.stringify(payload), prepared.job_key],
      );
      if (existing?.equivalent !== true) {
        throw new Error('FAMILY_MEMORY_A1001_JOB_NOT_EQUIVALENT');
      }
    }
  } finally {
    await producer.stop({ graceful: false });
  }
}
