import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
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

const IDLE_POLL_MS = 250;
const CONNECT_TIMEOUT_MS = 4_000;
const SHUTDOWN_TIMEOUT_MS = 3_000;
const SHUTDOWN_DEADLINE_MS = 12_000;
const WORKER_APP_PREFIX = 'followup-worker-';
const WORKER_ROLE_PATTERN = /^followup_[0-9a-f]{32}$/;
const ISOLATED_DB_PATTERN = /^p4sw_[0-9a-f]{32}$/;

class WorkerConfigError extends Error {
  readonly category: string;

  constructor(category: string) {
    super(category);
    this.category = category;
  }
}

interface ValidatedWorkerConfig {
  host: '127.0.0.1' | 'localhost';
  port: number;
  database: string;
  user: string;
  password: string;
}

function logWorkerEvent(event: string, detail?: string): void {
  const line = detail ? `followup-worker ${event} ${detail}\n` : `followup-worker ${event}\n`;
  if (event === 'error') {
    process.stderr.write(line);
  } else {
    process.stdout.write(line);
  }
}

function parseIsolatedWorkerConfig(env: NodeJS.ProcessEnv): ValidatedWorkerConfig {
  for (const key of Object.keys(env)) {
    if (key.startsWith('PG') && env[key] !== undefined) {
      throw new WorkerConfigError('CONFIG_PG_ENV_FORBIDDEN');
    }
  }
  const raw = env['DATABASE_URL'];
  if (!raw) throw new WorkerConfigError('CONFIG_MISSING_DATABASE_URL');

  const authorityMatch = /^(?:postgres|postgresql):\/\/[^/?#]+@([^/?#:]+):([0-9]{1,5})\/([^/?#]+)$/.exec(raw);
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new WorkerConfigError('CONFIG_INVALID_URL');
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new WorkerConfigError('CONFIG_INVALID_PROTOCOL');
  }
  if (parsed.search !== '' || parsed.hash !== '' || raw.includes('?') || raw.includes('#')) {
    throw new WorkerConfigError('CONFIG_OPTIONS_FORBIDDEN');
  }

  const host = parsed.hostname;
  if (host !== '127.0.0.1' && host !== 'localhost') {
    throw new WorkerConfigError('CONFIG_NON_LOOPBACK_HOST');
  }

  if (!authorityMatch || !authorityMatch[2]) {
    throw new WorkerConfigError('CONFIG_PORT_REQUIRED');
  }
  const port = Number(authorityMatch[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new WorkerConfigError('CONFIG_INVALID_PORT');
  }

  let user: string;
  let password: string;
  let database: string;
  try {
    user = decodeURIComponent(parsed.username);
    password = decodeURIComponent(parsed.password);
    database = decodeURIComponent(parsed.pathname.slice(1));
  } catch {
    throw new WorkerConfigError('CONFIG_INVALID_ENCODING');
  }

  if (!password) throw new WorkerConfigError('CONFIG_PASSWORD_REQUIRED');
  if (!WORKER_ROLE_PATTERN.test(user)) throw new WorkerConfigError('CONFIG_ROLE_NOT_ALLOWED');
  if (!ISOLATED_DB_PATTERN.test(database)) throw new WorkerConfigError('CONFIG_DATABASE_NOT_ALLOWED');

  return { host, port, database, user, password };
}

function classifyWorkerError(err: unknown): string {
  if (err instanceof WorkerConfigError) return err.category;
  const code = extractPgErrorCode(err);
  if (code === '42501') return 'DB_NOT_AUTHORIZED';
  if (code === '55P03') return 'DB_LOCK_TIMEOUT';
  if (code === '57014') return 'DB_STATEMENT_TIMEOUT';
  if (code === '28P01' || code === '28000') return 'DB_AUTH_FAILED';
  if (code === '3D000') return 'DB_NOT_FOUND';
  if (code === 'ECONNREFUSED' || code === 'ETIMEDOUT' || code === 'ECONNRESET' || code === '57P01' || code === '57P02' || code === '57P03') {
    return 'DB_CONNECTION_UNAVAILABLE';
  }
  if (err instanceof Error) {
    if (err.message === 'FOLLOWUP_COMMAND_CARDINALITY') return 'COMMAND_CARDINALITY';
    if (err.message === 'FOLLOWUP_UNEXPECTED_DISPOSITION') return 'UNEXPECTED_DISPOSITION';
    if (err.message === 'FOLLOWUP_UNEXPECTED_CLAIM') return 'UNEXPECTED_CLAIM';
    if (err.message === 'POOL_CLOSE_TIMEOUT') return 'SHUTDOWN_TIMEOUT';
  }
  return 'WORKER_EXECUTION_FAILED';
}

function extractPgErrorCode(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null) return undefined;
  const direct = (err as { code?: unknown }).code;
  if (typeof direct === 'string' && direct.length > 0) return direct;
  const cause = (err as { cause?: unknown }).cause;
  if (typeof cause === 'object' && cause !== null) {
    const nested = (cause as { code?: unknown }).code;
    if (typeof nested === 'string' && nested.length > 0) return nested;
  }
  return undefined;
}

async function closePoolBounded(pool: Pool, timeoutMs: number): Promise<boolean> {
  const timer = new AbortController();
  try {
    const result = await Promise.race([
      pool.end().then(() => 'closed' as const),
      delay(timeoutMs, 'timeout' as const, { signal: timer.signal }),
    ]);
    return result === 'closed';
  } catch {
    return false;
  } finally {
    timer.abort();
  }
}

async function runCaregiverFollowupProcess(): Promise<number> {
  let config: ValidatedWorkerConfig;
  try {
    config = parseIsolatedWorkerConfig(process.env);
  } catch (err) {
    logWorkerEvent('error', classifyWorkerError(err));
    return 1;
  }

  const shutdownController = new AbortController();
  let stopping = false;
  let shuttingDown = false;
  let stopSignal: NodeJS.Signals | undefined;
  let poolErrorCategory: string | undefined;
  let hardStopTimer: ReturnType<typeof setTimeout> | undefined;

  const armShutdownDeadline = () => {
    if (hardStopTimer) return;
    hardStopTimer = setTimeout(() => {
      logWorkerEvent('error', 'SHUTDOWN_TIMEOUT');
      process.exit(1);
    }, SHUTDOWN_DEADLINE_MS);
  };

  const onSignal = (signal: NodeJS.Signals) => {
    if (stopping || shuttingDown) return;
    stopping = true;
    stopSignal = signal;
    shutdownController.abort();
    logWorkerEvent('signal', signal);
    armShutdownDeadline();
  };

  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  const pool = new pg.Pool({
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    max: 1,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    application_name: `${WORKER_APP_PREFIX}${process.pid}`,
  });

  const onPoolError = (err: Error) => {
    if (stopping || shuttingDown) return;
    if (!poolErrorCategory) {
      poolErrorCategory = classifyWorkerError(err);
      shutdownController.abort();
    }
  };
  pool.on('error', onPoolError);

  let exitCode = 0;
  try {
    logWorkerEvent('started');
    while (!stopping) {
      if (poolErrorCategory) {
        logWorkerEvent('error', poolErrorCategory);
        exitCode = 1;
        break;
      }
      const disposition = await consumeCaregiverFollowup(pool);
      if (disposition !== 'IDLE') {
        logWorkerEvent('disposition', disposition);
        continue;
      }
      if (stopping) break;
      try {
        await delay(IDLE_POLL_MS, undefined, { signal: shutdownController.signal });
      } catch (err) {
        if ((err as { name?: unknown } | null)?.name !== 'AbortError') throw err;
      }
    }
    if (exitCode === 0 && stopSignal) {
      logWorkerEvent('stopped', stopSignal);
    }
  } catch (err) {
    logWorkerEvent('error', classifyWorkerError(err));
    exitCode = 1;
  } finally {
    shuttingDown = true;
    shutdownController.abort();
    armShutdownDeadline();
    const closed = await closePoolBounded(pool, SHUTDOWN_TIMEOUT_MS);
    if (hardStopTimer) {
      clearTimeout(hardStopTimer);
      hardStopTimer = undefined;
    }
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    pool.off('error', onPoolError);
    if (!closed) {
      logWorkerEvent('error', 'SHUTDOWN_TIMEOUT');
      exitCode = 1;
    }
  }

  return exitCode;
}

function isDirectEntry(meta: ImportMeta): boolean {
  return Reflect.get(meta, 'main') === true;
}

if (isDirectEntry(import.meta)) {
  runCaregiverFollowupProcess()
    .then(code => {
      process.exitCode = code;
      if (code !== 0) process.exit(code);
    })
    .catch(() => {
      logWorkerEvent('error', 'WORKER_UNHANDLED_FAILURE');
      process.exit(1);
    });
}
