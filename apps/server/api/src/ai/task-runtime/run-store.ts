import type pg from 'pg';
import { z } from 'zod';
import type { AiTaskRequest } from './contracts.js';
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
  completed_at: z.date().nullable(),
  reason: z.string().nullable(),
});
const attempt = z.int().min(1).max(2);
const measuredTokens = z.strictObject({
  input: z.int().min(0).max(2_147_483_647).optional(),
  output: z.int().min(0).max(2_147_483_647).optional(),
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
  signal?: AbortSignal,
) {
  const checkedScope = runScope.safeParse(scope);
  const checkedOperation = transition.safeParse(requested);
  if (!checkedScope.success || !checkedOperation.success) throw new Error('Invalid AI task run transition');
  const operation = checkedOperation.data;

  if (operation.kind === 'FINISH' && operation.status === 'SUCCESS' && signal) {
    const written: { state?: ReturnedTransition['state'] } = {};
    // The scoped transaction helper performs the durable COMMIT after this
    // callback returns. Cancellation must therefore be re-evaluated at that
    // boundary: an abort that arrives while the terminal write is in flight, or
    // after it returned but before COMMIT, must not commit SUCCESS.
    const gated = commitGatedPool(pool, () => signal.aborted && written.state === 'SUCCESS');
    try {
      return await applyTransition(gated, checkedScope.data, operation, signal, state => {
        written.state = state;
      });
    } catch (error) {
      if (!(error instanceof PreCommitCancellationError)) throw error;
      // The SUCCESS write was rolled back before commit. Terminalize the already
      // observed response as an interruption so no candidate can be returned,
      // while retaining the real response and measured-usage evidence.
      const interrupted = transition.parse({
        kind: 'FINISH', fence: operation.fence, attempt: operation.attempt,
        status: 'INTERRUPTED', reason: 'CANCELLED', evidence: operation.evidence,
      });
      return applyTransition(pool, checkedScope.data, interrupted, undefined);
    }
  }
  return applyTransition(pool, checkedScope.data, operation, signal);
}

type Scope = z.output<typeof runScope>;
type Operation = z.output<typeof transition>;
type ReturnedTransition = z.output<typeof returnedTransition>;

const CHECK_FINISH = "SELECT * FROM app.transition_ai_task_run_evidence($1, $2, $3, 'CHECK_FINISH', $4, $5, NULL, NULL, NULL, NULL, attempt_number => $6)";
const APPLY_TRANSITION = `SELECT * FROM app.transition_ai_task_run_evidence($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)`;

async function applyTransition(
  pool: pg.Pool,
  scope: Scope,
  operation: Operation,
  signal: AbortSignal | undefined,
  onWritten?: (state: ReturnedTransition['state']) => void,
): Promise<ReturnedTransition | null> {
  const { runId, messageId, caseId } = scope;
  const fence = 'fence' in operation ? operation.fence : null;
  const reservation = operation.kind === 'RESERVE' ? operation : null;
  const evidence = operation.kind === 'FINISH' ? operation.evidence : undefined;
  const startedAt = operation.kind === 'SENT' ? operation.startedAt : evidence?.startedAt;
  const usage = evidence?.responseObserved ? evidence.measuredTokens : undefined;
  return withRlsTransaction(pool, scope, async tx => {
    // Acquire the row lock before checking cancellation on the success path.
    // A wait on another transaction must not hide an already-arrived abort.
    if (operation.kind === 'FINISH' && operation.status === 'SUCCESS' && signal) {
      const locked = await tx.query(CHECK_FINISH, [
        runId, messageId, caseId, fence?.generation, fence?.token, operation.attempt,
      ]);
      if (locked.rows.length === 0) return null;
    }
    const cancelled = operation.kind === 'FINISH' && operation.status === 'SUCCESS' && signal?.aborted;
    const { rows } = await tx.query(
      APPLY_TRANSITION,
      [
        runId, messageId, caseId, operation.kind, fence?.generation ?? null, fence?.token ?? null,
        operation.kind === 'CLAIM' ? operation.claimMs : null,
        cancelled ? 'INTERRUPTED' : operation.kind === 'FINISH' ? operation.status : null,
        cancelled ? 'CANCELLED' : 'reason' in operation ? operation.reason : null,
        startedAt ?? null,
        reservation?.inputTokens ?? null, reservation?.outputTokens ?? null,
        reservation?.estimate.amount ?? null, reservation?.estimate.currency ?? null, reservation?.estimate.unit ?? null,
        'attempt' in operation ? operation.attempt : null, evidence?.responseObserved ?? null,
        usage?.input ?? null, usage?.output ?? null,
      ],
    );
    if (rows.length === 0) return null;
    const parsed = returnedTransition.parse(rows[0]);
    onWritten?.(parsed.state);
    // The row-locked budget is authoritative. FINISH can return FAILED for a
    // received result whose measured usage exceeds the reserved attempt.
    return parsed;
  });
}

/**
 * Cancellation that became effective at the commit boundary of a terminal
 * SUCCESS write. The transaction is rolled back, so no SUCCESS is persisted.
 */
class PreCommitCancellationError extends Error {
  constructor() {
    super('AI task SUCCESS finish cancelled before commit');
    this.name = 'AbortError';
  }
}

function cancelledBeforeCommit(): never {
  throw new PreCommitCancellationError();
}

/**
 * Reuse the shared scoped transaction helper (BEGIN/ROLLBACK/release semantics
 * are unchanged) while gating only its final COMMIT. If cancellation is
 * effective when COMMIT would be issued, the commit is refused and the shared
 * helper's existing rollback path is taken.
 */
function commitGatedPool(pool: pg.Pool, abortCommit: () => boolean): pg.Pool {
  return {
    connect: async () => {
      const client = await pool.connect();
      return new Proxy(client, {
        get(target, property) {
          if (property === 'query') {
            return (text: unknown, ...rest: unknown[]) => {
              const statement = typeof text === 'string' ? text : String((text as { text?: unknown })?.text ?? '');
              if (statement.trim().toUpperCase() === 'COMMIT' && abortCommit()) cancelledBeforeCommit();
              return (target.query as (...args: unknown[]) => unknown).apply(target, [text, ...rest]);
            };
          }
          const value = Reflect.get(target, property, target);
          return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
      });
    },
  } as unknown as pg.Pool;
}

const executionCheck = z.strictObject({
  binding_matches: z.boolean(),
  accepted_ms: z.coerce.number().int(),
  checked_ms: z.coerce.number().int(),
  remaining_ms: z.int().nonnegative(),
});

export function checkTaskExecution(
  pool: pg.Pool,
  request: AiTaskRequest,
  fence: z.input<typeof claimFence>,
  attempt: number,
) {
  return withTaskExecutionCheck(pool, request, fence, attempt, async gate => gate);
}

/** Keep the run row locked until the checked dispatch reaches its transport boundary. */
export async function withTaskExecutionCheck<T>(
  pool: pg.Pool,
  request: AiTaskRequest,
  fence: z.input<typeof claimFence>,
  attempt: number,
  useGate: (
    gate: z.output<typeof executionCheck> | null,
    confirmSent: (startedAt: Date) => Promise<boolean>,
  ) => Promise<T>,
): Promise<T> {
  const {
    runId, messageId, caseId, familyId, actorAccountId, actorPersonId, purpose,
    taskName, taskRole, caseVersion, sessionEpoch: _sessionEpoch, sessionExpiresAt: _sessionExpiresAt,
    ...binding
  } = request;
  const scope = runScope.parse({ runId, messageId, caseId, familyId, accountId: actorAccountId,
    personId: actorPersonId, purpose });
  return withRlsTransaction(pool, scope, async tx => {
    const { rows } = await tx.query(
      'SELECT * FROM app.check_ai_task_execution($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)',
      [runId, messageId, caseId, fence.generation, fence.token, attempt,
        taskName, taskRole, caseVersion, binding],
    );
    return useGate(rows.length === 0 ? null : executionCheck.parse(rows[0]), async startedAt => {
      const sent = await tx.query(APPLY_TRANSITION, [
        runId, messageId, caseId, 'SENT', fence.generation, fence.token, null, null, null,
        startedAt, null, null, null, null, null, attempt, null, null, null,
      ]);
      return sent.rows.length === 1 && returnedTransition.parse(sent.rows[0]).state === 'PROCESSING';
    });
  });
}
