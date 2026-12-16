import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

type FollowupDisposition = 'IDLE' | 'BLOCKED' | 'CANCELLED' | 'OUTCOME_UNKNOWN';

async function executeCommand(pool: Pool, command: 'claim' | 'settle') {
  return drizzle(pool).transaction(async tx => {
    await tx.execute(sql`SET LOCAL lock_timeout = '2s'`);
    await tx.execute(sql`SET LOCAL statement_timeout = '5s'`);
    const result = await tx.execute(command === 'claim'
      ? sql`SELECT caregiver_dispatch.claim() AS outcome`
      : sql`SELECT caregiver_dispatch.settle() AS outcome`);
    if (result.rows.length !== 1) throw new Error('FOLLOWUP_COMMAND_CARDINALITY');
    return result.rows[0]?.['outcome'];
  });
}

async function settle(pool: Pool): Promise<FollowupDisposition> {
  const outcome = await executeCommand(pool, 'settle');
  switch (outcome) {
    case 'IDLE':
    case 'BLOCKED':
    case 'CANCELLED':
    case 'OUTCOME_UNKNOWN':
      return outcome;
    default: throw new Error('FOLLOWUP_UNEXPECTED_DISPOSITION');
  }
}

/** Internal single pass. No application session, channel or delivery callback.
 * Drain a stranded attempt first. Claim commits before we take any Case lock.
 * A competing worker may finish a claim before our own settlement pass. */
export async function consumeCaregiverFollowup(pool: Pool): Promise<FollowupDisposition> {
  const recovered = await settle(pool);
  if (recovered !== 'IDLE') return recovered;
  const claimed = await executeCommand(pool, 'claim');
  if (claimed === false) return 'IDLE';
  if (claimed !== true) throw new Error('FOLLOWUP_UNEXPECTED_CLAIM');
  return settle(pool);
}
