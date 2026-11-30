/**
 * Transaction wrappers with RLS context.
 * Per plan.md D-5.5: four entry points, each does one narrow thing.
 * Business code must NOT call set_config directly.
 */

import pg from 'pg';

type TxClient = pg.PoolClient;

/**
 * Canonical DB client failure classifier (Findings #31 and #18).
 *
 * Identifies fatal connection and transport failures that render a checked-out
 * PostgreSQL client unsafe for return to the pool. When this function returns
 * true, the connection must be discarded / destroyed (e.g. `client.release(true)`).
 *
 * Query / business failures (such as unique-constraint violations or ordinary
 * transaction rollbacks) must NOT mark the client broken.
 */
export function isBrokenClientError(error: unknown): boolean {
  const visited = new Set<object>();
  let current = error;
  for (let depth = 0; depth < 16; depth++) {
    if (!current || typeof current !== 'object' || visited.has(current)) break;
    visited.add(current);
    const failure = current as { code?: unknown; errno?: unknown; cause?: unknown };
    for (const code of [failure.code, failure.errno]) {
      if (typeof code === 'string' && (
        code === 'ECONNRESET' || code === 'ETIMEDOUT' || code === 'EPIPE' ||
        /^08/.test(code) || code === '57P01' || code === '25P02'
      )) return true;
    }
    current = failure.cause;
  }

  return false;
}

/**
 * Shared checked-out-client lifecycle.
 *
 * A connection-level error on a checked-out client is an EventEmitter error,
 * so it needs a listener for the full checkout lifetime. Any such error marks
 * the client broken. Rollback is best-effort and can never replace the
 * original request failure; a client whose connection errored (or whose
 * rollback fails) is destroyed with release(true), per node-postgres.
 */
export async function withTransactionClient<T>(
  pool: pg.Pool,
  fn: (tx: TxClient) => Promise<T>,
  options: { isolationLevel?: 'REPEATABLE READ' } = {}
): Promise<T> {
  const client = await pool.connect();
  let broken = false;

  const onClientError = (_err: Error) => {
    broken = true;
  };
  client.on('error', onClientError);

  try {
    await client.query(
      options.isolationLevel === 'REPEATABLE READ'
        ? 'BEGIN ISOLATION LEVEL REPEATABLE READ'
        : 'BEGIN'
    );
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (originalError) {
    broken = broken || isBrokenClientError(originalError);
    try {
      await client.query('ROLLBACK');
    } catch {
      // Preserve the original request failure. A failed rollback means this
      // connection must never be returned to the healthy idle pool.
      broken = true;
    }
    throw originalError;
  } finally {
    try {
      client.release(broken);
    } finally {
      client.removeListener('error', onClientError);
    }
  }
}

function identityContextMismatch(): never {
  throw Object.assign(new Error('RLS_IDENTITY_CONTEXT_MISMATCH'), {
    code: '42501',
  });
}

/**
 * UFA-001 shared-seam defence: app.set_identity_context() derives person_id
 * from account_id. Verify that authoritative result before set_family_context()
 * is allowed to overwrite app.person_id with a caller-supplied value.
 */
export async function assertIdentityContextMatches(
  tx: TxClient,
  opts: { accountId: string; personId: string; purpose: string }
): Promise<void> {
  const { rows } = await tx.query(
    `SELECT
       app_account_id()::text AS account_id,
       app_person_id()::text AS person_id,
       app_current_purpose() AS purpose`
  );
  const row = rows[0] ?? {};
  if (
    row.account_id !== opts.accountId ||
    row.person_id !== opts.personId ||
    row.purpose !== opts.purpose
  ) {
    identityContextMismatch();
  }
}

export async function withAccountTransaction<T>(
  pool: pg.Pool,
  opts: { accountId: string; purpose: string },
  fn: (tx: TxClient) => Promise<T>
): Promise<T> {
  return withTransactionClient(pool, async (client) => {
    await client.query('SELECT app.set_account_context($1, $2)', [opts.accountId, opts.purpose]);
    return fn(client);
  });
}

export async function withIdentityTransaction<T>(
  pool: pg.Pool,
  opts: { accountId: string; purpose: string },
  fn: (tx: TxClient) => Promise<T>
): Promise<T> {
  return withTransactionClient(pool, async (client) => {
    await client.query('SELECT app.set_identity_context($1, $2)', [opts.accountId, opts.purpose]);
    return fn(client);
  });
}

export async function withFamilyCreationTransaction<T>(
  pool: pg.Pool,
  opts: { accountId: string; personId: string; newFamilyId: string; displayName: string | null },
  fn: (tx: TxClient) => Promise<T>
): Promise<T> {
  return withTransactionClient(pool, async (client) => {
    await client.query('SELECT app.set_identity_context($1, $2)', [opts.accountId, 'FAMILY_MANAGEMENT']);
    await assertIdentityContextMatches(client, {
      accountId: opts.accountId,
      personId: opts.personId,
      purpose: 'FAMILY_MANAGEMENT',
    });
    await client.query('SELECT app.create_family($1, $2, $3)', [
      opts.newFamilyId,
      opts.personId,
      opts.displayName,
    ]);
    return fn(client);
  });
}

export async function withRlsTransaction<T>(
  pool: pg.Pool,
  opts: {
    familyId: string;
    accountId: string;
    personId: string;
    purpose: string;
    isolationLevel?: 'REPEATABLE READ';
  },
  fn: (tx: TxClient) => Promise<T>
): Promise<T> {
  return withTransactionClient(pool, async (client) => {
    await client.query('SELECT app.set_identity_context($1, $2)', [opts.accountId, opts.purpose]);
    await assertIdentityContextMatches(client, opts);
    await client.query('SELECT app.set_family_context($1, $2, $3)', [
      opts.familyId,
      opts.personId,
      opts.purpose,
    ]);
    return fn(client);
  }, opts.isolationLevel ? { isolationLevel: opts.isolationLevel } : {});
}
// ── Slice 006 identity-binding wrappers ─────────────────────
// Five thin wrappers reusing the same BEGIN/COMMIT/ROLLBACK + transaction-bound
// `set_config` discipline. Business code never calls set_config directly.

export interface BindingContextTxOptions {
  tokenHash: string;
}

export async function withBindingContextTransaction<T>(
  pool: pg.Pool,
  opts: BindingContextTxOptions,
  fn: (tx: TxClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  let broken = false;

  const onClientError = (_err: Error) => {
    broken = true;
  };
  client.on('error', onClientError);

  try {
    await client.query('BEGIN');
    await client.query('SELECT app.set_binding_context($1, $2)', [
      opts.tokenHash,
      'IDENTITY_BINDING_PENDING',
    ]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    broken = broken || isBrokenClientError(err);
    // M-03: an expired pending context is scrubbed inside this transaction
    // before the error is raised. Rolling back would resurrect the decryptable
    // OpenID, so the scrub-only exit path commits the cleanup and nothing else.
    if (
      (err as { bindingContextScrubbed?: boolean }).bindingContextScrubbed === true
    ) {
      try {
        await client.query('COMMIT');
      } catch {
        broken = true;
      }
    } else {
      try {
        await client.query('ROLLBACK');
      } catch {
        broken = true;
      }
    }
    throw err;
  } finally {
    try {
      client.release(broken);
    } finally {
      client.removeListener('error', onClientError);
    }
  }
}

export interface BindingBootstrapTxOptions {
  contextHash: string;
  identityDigest: string;
}

export async function withBindingBootstrapTransaction<T>(
  pool: pg.Pool,
  opts: BindingBootstrapTxOptions,
  fn: (tx: TxClient) => Promise<T>
): Promise<T> {
  return withTransactionClient(pool, async (client) => {
    await client.query('SELECT app.set_binding_context($1, $2)', [
      opts.contextHash,
      'IDENTITY_BINDING_PENDING',
    ]);
    await client.query('SELECT app.set_binding_identity_context($1, $2)', [
      opts.identityDigest,
      'IDENTITY_BINDING_PENDING',
    ]);
    return fn(client);
  });
}

export interface BindingTargetTxOptions {
  targetPersonId: string;
  actorAccountId?: string | null;
}

/** Target-person-only Gate context (used to resolve P1's unique Family). */
export async function setBindingTargetContext(
  tx: TxClient,
  opts: { targetPersonId: string; actorAccountId?: string | null }
): Promise<void> {
  await tx.query('SELECT app.set_binding_target_context($1, $2)', [
    opts.targetPersonId,
    opts.actorAccountId ?? null,
  ]);
}

export async function withBindingTargetTransaction<T>(
  pool: pg.Pool,
  opts: BindingTargetTxOptions,
  fn: (tx: TxClient) => Promise<T>
): Promise<T> {
  return withTransactionClient(pool, async (client) => {
    await client.query('SELECT app.set_binding_target_context($1, $2)', [
      opts.targetPersonId,
      opts.actorAccountId ?? null,
    ]);
    return fn(client);
  });
}

/** Set attempt visibility inside an already-open binding transaction. */
export async function setBindingAttemptContext(
  tx: TxClient,
  opts: {
    attemptId: string;
    identityDigest: string;
    invitationId: string | null;
    targetPersonId?: string | null;
    targetFamilyId?: string | null;
    purpose?: string;
  }
): Promise<void> {
  await tx.query('SELECT app.set_binding_attempt_context($1, $2, $3, $4, $5, $6)', [
    opts.attemptId,
    opts.identityDigest,
    opts.invitationId,
    opts.targetPersonId ?? null,
    opts.targetFamilyId ?? null,
    opts.purpose ?? 'IDENTITY_BINDING_PENDING',
  ]);
}

export interface BindingGateTxOptions {
  targetPersonId: string;
  targetFamilyId?: string | null;
  actorAccountId?: string | null;
  identityDigest?: string | null;
  attemptId?: string | null;
}

export async function withBindingGateTransaction<T>(
  pool: pg.Pool,
  opts: BindingGateTxOptions,
  fn: (tx: TxClient) => Promise<T>
): Promise<T> {
  return withTransactionClient(pool, async (client) => {
    if (opts.identityDigest) {
      await client.query('SELECT app.set_binding_identity_context($1, $2)', [
        opts.identityDigest,
        'IDENTITY_BINDING_GATE',
      ]);
    }
    if (opts.attemptId) {
      await client.query('SELECT app.set_binding_attempt_context($1, $2, $3, $4, $5, $6)', [
        opts.attemptId,
        opts.identityDigest ?? '',
        null,
        opts.targetPersonId,
        opts.targetFamilyId ?? null,
        'IDENTITY_BINDING_GATE',
      ]);
    }
    await client.query('SELECT app.set_binding_gate_context($1, $2, $3, $4)', [
      opts.targetPersonId,
      opts.targetFamilyId ?? null,
      null,
      opts.actorAccountId ?? null,
    ]);
    return fn(client);
  });
}

export interface BindingCommitTxOptions {
  attemptId: string;
  targetPersonId: string;
  targetFamilyId: string;
  contextId?: string | null;
  actorAccountId?: string | null;
  commitAccountId?: string | null;
}

export async function withBindingCommitTransaction<T>(
  pool: pg.Pool,
  opts: BindingCommitTxOptions,
  fn: (tx: TxClient) => Promise<T>
): Promise<T> {
  return withTransactionClient(pool, async (client) => {
    await client.query('SELECT app.set_binding_commit_context($1, $2, $3, $4, $5)', [
      opts.attemptId,
      opts.targetPersonId,
      opts.targetFamilyId,
      opts.contextId ?? null,
      opts.actorAccountId ?? null,
    ]);
    if (opts.commitAccountId) {
      await client.query('SELECT app.set_binding_commit_account_id($1)', [opts.commitAccountId]);
    }
    return fn(client);
  });
}

export interface BindingAttemptTxOptions {
  attemptId: string;
  identityDigest: string;
  invitationId: string;
  targetPersonId?: string | null;
  targetFamilyId?: string | null;
  actorAccountId?: string | null;
}

export async function withBindingAttemptTransaction<T>(
  pool: pg.Pool,
  opts: BindingAttemptTxOptions,
  fn: (tx: TxClient) => Promise<T>
): Promise<T> {
  return withTransactionClient(pool, async (client) => {
    await client.query('SELECT app.set_binding_attempt_context($1, $2, $3, $4, $5, $6)', [
      opts.attemptId,
      opts.identityDigest,
      opts.invitationId,
      opts.targetPersonId ?? null,
      opts.targetFamilyId ?? null,
      'IDENTITY_BINDING_PENDING',
    ]);
    if (opts.actorAccountId) {
      await client.query(`SELECT set_config('app.account_id', $1, true)`, [opts.actorAccountId]);
    }
    return fn(client);
  });
}

/** Resolve the target Family after reading P1's unique membership, same tx. */
export async function setBindingGateContext(
  tx: TxClient,
  opts: {
    targetPersonId: string;
    targetFamilyId: string;
    invitationId?: string | null;
    actorAccountId?: string | null;
  }
): Promise<void> {
  await tx.query('SELECT app.set_binding_gate_context($1, $2, $3, $4)', [
    opts.targetPersonId,
    opts.targetFamilyId,
    opts.invitationId ?? null,
    opts.actorAccountId ?? null,
  ]);
}

/** Set the exact account id used by the Phase C `persons` conditional update. */
export async function setBindingCommitAccountId(
  tx: TxClient,
  accountId: string
): Promise<void> {
  await tx.query('SELECT app.set_binding_commit_account_id($1)', [accountId]);
}

export async function setBindingCandidateAccountId(
  tx: TxClient,
  accountId: string
): Promise<void> {
  await tx.query('SELECT app.set_binding_candidate_account_id($1)', [accountId]);
}

export async function setBindingIdentityContext(
  tx: TxClient,
  opts: { identityDigest: string; purpose?: string }
): Promise<void> {
  await tx.query('SELECT app.set_binding_identity_context($1, $2)', [
    opts.identityDigest,
    opts.purpose ?? 'IDENTITY_BINDING_PENDING',
  ]);
}

/**
 * Exact operation-key replay context for the confirmer.
 *
 * The operation-key's attempt id is the authoritative historical mapping, so a
 * replay reads THAT attempt by exact id. It must NOT re-derive mutable current
 * target facts (guardian / membership / consent) just to make the row visible.
 * RLS still requires the exact target Person, and the row is SELECT-only.
 */
export async function setBindingConfirmerReplayContext(
  tx: TxClient,
  opts: { attemptId: string; targetPersonId: string }
): Promise<void> {
  await tx.query('SELECT app.set_binding_confirmer_replay_context($1, $2)', [
    opts.attemptId,
    opts.targetPersonId,
  ]);
}

export async function setBindingOperationScope(
  tx: TxClient,
  scopeKey: string
): Promise<void> {
  await tx.query('SELECT app.set_binding_operation_scope($1)', [scopeKey]);
}

/**
 * Thin adapter for the frozen `app.set_family_context` entry (§4.3 entry B).
 * Used inside an already-open identity transaction so that
 * `resolve → authorize → set_family_context → target read/write` stay in ONE
 * transaction (§4.4) without introducing a second context framework.
 */
export async function setFamilyContext(
  tx: TxClient,
  familyId: string,
  personId: string,
  purpose: string
): Promise<void> {
  await tx.query('SELECT app.set_family_context($1, $2, $3)', [familyId, personId, purpose]);
}

// ── Slice 4 participation invitation context ────────────────

export async function setInviteTokenContext(
  tx: TxClient,
  tokenHash: string
): Promise<void> {
  await tx.query('SELECT app.set_invite_token_context($1)', [tokenHash]);
}

/**
 * Public invite lookup: token hash is the only RLS credential. No Account,
 * Person or Family identity is fabricated for this transaction.
 */
export async function withInviteTokenTransaction<T>(
  pool: pg.Pool,
  opts: { tokenHash: string },
  fn: (tx: TxClient) => Promise<T>
): Promise<T> {
  return withTransactionClient(pool, async (tx) => {
    await setInviteTokenContext(tx, opts.tokenHash);
    return fn(tx);
  });
}


/**
 * Slice 17 — global Professional Knowledge administration transaction.
 * Reuses identity context and the existing Staff Authority owner; there is no
 * Family role or credential/qualification fact created here.
 */
export async function withProfessionalKnowledgeAdminTransaction<T>(
  pool: pg.Pool,
  opts: { accountId: string; assignmentId: string },
  fn: (tx: TxClient) => Promise<T>
): Promise<T> {
  return withTransactionClient(pool, async (client) => {
    await client.query(
      'SELECT app.set_identity_context($1, $2)',
      [opts.accountId, 'PROFESSIONAL_KNOWLEDGE_ADMIN']
    );
    await client.query('SELECT app.set_professional_review_context($1)', [
      opts.assignmentId,
    ]);
    return fn(client);
  });
}

/** Last read of an asset-release transaction. Drop the Family identity before
 * validating the reviewer through the ordinary Staff self-read policy. */
export async function setProfessionalReleaseReviewerContext(
  tx: TxClient,
  reviewerAccountId: string
): Promise<void> {
  await tx.query("SELECT set_config('app.family_id', '', true), set_config('app.person_id', '', true)");
  await tx.query("SELECT app.set_identity_context($1, 'SELF_IDENTITY')", [reviewerAccountId]);
}

/**
 * HIGH-001 closed boundary: arbitrary privileged callbacks are forbidden.
 *
 * Professional Knowledge review/release now run in the ordinary app
 * transaction and cross privilege only through the narrow DB command
 * primitives. Keep this symbol fail-closed for adversarial regression tests;
 * it must never expose a xiaoshuyin_migrator transaction to runtime callers.
 */
export async function withProfessionalKnowledgeAuthorityTransaction<T>(
  _pool: pg.Pool,
  _opts: { accountId: string },
  _fn: (tx: TxClient) => Promise<T>
): Promise<T> {
  throw Object.assign(
    new Error('PROFESSIONAL_KNOWLEDGE_ARBITRARY_AUTHORITY_TRANSACTION_FORBIDDEN'),
    { code: '42501' }
  );
}
