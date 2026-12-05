import type pg from 'pg';
import { z } from 'zod';
import { withRlsTransaction } from '../../db/tx.js';

const runScope = z.strictObject({
  runId: z.uuid(), messageId: z.uuid(), caseId: z.uuid(), familyId: z.uuid(),
  accountId: z.uuid(), personId: z.uuid(), purpose: z.literal('FAMILY_MANAGEMENT'),
});

const claimFence = z.object({ generation: z.int().positive(), token: z.uuid().nullable() });
const returnedTransition = z.strictObject({
  state: z.enum(['PROCESSING', 'SUCCESS', 'FAILED', 'STALE', 'INTERRUPTED']),
  generation: z.int().nonnegative(),
  token: z.uuid().nullable(),
  expires_at: z.date().nullable(),
  attempts: z.int().min(0).max(2),
});
const attempt = z.int().min(1).max(2);
const measuredTokens = z.strictObject({
  input: z.int().min(0).max(2_147_483_647),
  output: z.int().min(0).max(2_147_483_647),
});
const responseEvidence = z.union([
  z.strictObject({ responseObserved: z.literal(false), startedAt: z.date().optional() }),
  z.strictObject({
    responseObserved: z.literal(true), startedAt: z.date().optional(), measuredTokens: measuredTokens.optional(),
  }),
]);
const completion = { kind: z.literal('FINISH'), fence: claimFence, attempt: z.int().min(0).max(2) };
const transition = z.union([
  z.strictObject({ kind: z.literal('CLAIM'), claimMs: z.int().min(1).max(2_147_483_647) }),
  z.strictObject({ kind: z.literal('EXPIRE') }),
  z.strictObject({ kind: z.literal('NOT_SENT'), fence: claimFence, attempt }),
  z.strictObject({ kind: z.literal('SENT'), fence: claimFence, attempt, startedAt: z.date() }),
  z.strictObject({
    kind: z.literal('RESERVE'), fence: claimFence, attempt,
    inputTokens: z.int().min(1).max(2_147_483_647),
    outputTokens: z.int().min(1).max(2_147_483_647),
    estimate: z.strictObject({
      amount: z.number().min(0).max(Number.MAX_SAFE_INTEGER).refine(value => !Object.is(value, -0)),
      currency: z.string().regex(/^[A-Z]{3}$/),
      unit: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,31}$/),
    }),
  }),
  z.strictObject({
    ...completion, attempt, status: z.literal('SUCCESS'),
    evidence: z.strictObject({
      responseObserved: z.literal(true), startedAt: z.date().optional(), measuredTokens: measuredTokens.optional(),
    }),
  }),
  z.strictObject({
    ...completion, status: z.literal('FAILED'), evidence: responseEvidence.optional(),
    reason: z.enum(['TIMEOUT', 'BUDGET_EXHAUSTED', 'INVALID_CANDIDATE', 'EXECUTION_FAILED']),
  }),
  z.strictObject({
    ...completion, status: z.literal('STALE'), evidence: responseEvidence.optional(),
    reason: z.literal('BINDING_STALE'),
  }),
  z.strictObject({
    ...completion, status: z.literal('INTERRUPTED'), evidence: responseEvidence.optional(),
    reason: z.enum(['CANCELLED', 'SAFETY_PREEMPTED', 'ABANDONED']),
  }),
]);

/** Internal store only. The application owner supplies fresh authority and observed invocation evidence. */
export async function transitionTaskRun(
  pool: pg.Pool,
  scope: z.input<typeof runScope>,
  requested: z.input<typeof transition>,
) {
  const checkedScope = runScope.safeParse(scope);
  const checkedOperation = transition.safeParse(requested);
  if (!checkedScope.success || !checkedOperation.success) throw new Error('Invalid AI task run transition');

  const { runId, messageId, caseId } = checkedScope.data;
  const operation = checkedOperation.data;
  const fence = 'fence' in operation ? operation.fence : null;
  const reservation = operation.kind === 'RESERVE' ? operation : null;
  const evidence = operation.kind === 'FINISH' ? operation.evidence : undefined;
  const startedAt = operation.kind === 'SENT' ? operation.startedAt : evidence?.startedAt;
  const usage = evidence?.responseObserved ? evidence.measuredTokens : undefined;
  return withRlsTransaction(pool, checkedScope.data, async tx => {
    const { rows } = await tx.query(
      `SELECT * FROM app.transition_ai_task_run($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)`,
      [
        runId, messageId, caseId, operation.kind, fence?.generation ?? null, fence?.token ?? null,
        operation.kind === 'CLAIM' ? operation.claimMs : null,
        operation.kind === 'FINISH' ? operation.status : null,
        'reason' in operation ? operation.reason : null,
        startedAt ?? null,
        reservation?.inputTokens ?? null, reservation?.outputTokens ?? null,
        reservation?.estimate.amount ?? null, reservation?.estimate.currency ?? null, reservation?.estimate.unit ?? null,
        'attempt' in operation ? operation.attempt : null, evidence?.responseObserved ?? null,
        usage?.input ?? null, usage?.output ?? null,
      ],
    );
    if (rows.length === 0) return null;
    // The row-locked budget is authoritative. FINISH can return FAILED for a
    // received result whose measured usage exceeds the reserved attempt.
    return returnedTransition.parse(rows[0]);
  });
}
