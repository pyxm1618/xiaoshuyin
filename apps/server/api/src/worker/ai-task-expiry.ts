import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { Agent, type ClientRequestArgs } from 'node:http';
import { Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import type { PushMetricExporter } from '@opentelemetry/sdk-metrics';

type Counts = { timed_out: number; abandoned: number };

export async function sweepExpiredTasks(pool: pg.Pool): Promise<Counts> {
  // One autocommit statement. Only report counts after PostgreSQL has settled it.
  const { rows } = await pool.query<Counts>('SELECT * FROM task_expiry.sweep(32)');
  const counts = rows[0];
  if (rows.length !== 1 || !counts ||
    !Number.isInteger(counts.timed_out) || !Number.isInteger(counts.abandoned) ||
    counts.timed_out < 0 || counts.abandoned < 0 || counts.timed_out + counts.abandoned > 32) {
    throw new Error('INVALID_TASK_EXPIRY_COUNTS');
  }
  return counts;
}

type CycleObserver = {
  settled(success: boolean): void;
  finish(clean: boolean): Promise<void>;
};

// Private to this CLI: no global provider, host detectors, automatic credentials,
// proxy discovery or second database connection. An unconfigured import needs
// neither an SDK instance nor the SDK runtime module on the normal worker path.
async function startObservation(): Promise<CycleObserver | undefined> {
  const configured = process.env['XSY_WORKER_METRICS_ENDPOINT'];
  const ambient = () => Object.keys(process.env).some(k => /^OTEL_/i.test(k) && !!process.env[k]);
  if (!configured || configured.trim() !== configured || !/^http:\/\/(?:127\.0\.0\.1|\[::1\]):[1-9][0-9]{0,4}\/v1\/metrics$/.test(configured) || ambient()) return;
  try {
    const url = new URL(configured);
    // Literal dynamic imports keep the default path lazy AND allow the original
    // Bun -> self-contained Node ESM build to carry the exact SDK dependencies.
    const [{MeterProvider,PeriodicExportingMetricReader,AggregationTemporality},
      {resourceFromAttributes},{OTLPMetricExporter}] = await Promise.all([
        import('@opentelemetry/sdk-metrics'),import('@opentelemetry/resources'),
        import('@opentelemetry/exporter-metrics-otlp-http')]);
    class Pinned extends Agent {
      enabled = true;
      // The stock exporter can retry 429/503, including Retry-After: 0. A
      // snapshot gets at most one physical attempt; never retry stale state.
      used = false;
      override createConnection(o: ClientRequestArgs, cb?: (e: Error | null, s: Duplex) => void) {
        if (!this.enabled || this.used || o.host !== url.hostname.replace(/^\[|\]$/g, '') ||
            Number(o.port) !== Number(url.port || 80)) {
          const s = new Socket(); queueMicrotask(() => s.destroy(new Error('WORKER_METRIC_UNAVAILABLE'))); return s;
        }
        this.used = true;
        return super.createConnection(o, cb);
      }
      stop() { this.enabled = false; this.destroy(); }
    }
    let cancel: (() => void) | undefined, closed = false;
    const exporter: PushMetricExporter = {
      selectAggregationTemporality: () => AggregationTemporality.CUMULATIVE,
      export(batch, done) {
        if (closed || cancel || ambient()) { done({code:1}); return; }
        const agent = new Pinned({keepAlive:false, maxSockets:1, maxTotalSockets:1});
        let alive = true, sdk: InstanceType<typeof OTLPMetricExporter> | undefined;
        const finish = (code: 0 | 1) => {
          if (!alive) return;
          alive = false; clearTimeout(timer); agent.stop(); cancel = undefined;
          void sdk?.shutdown().catch(() => {}); done({code});
        };
        const timer = setTimeout(() => finish(1), 1000); timer.unref();
        cancel = () => finish(1);
        try {
          sdk = new OTLPMetricExporter({url:url.href, timeoutMillis:900, headers:{},
            httpAgentOptions:async () => agent, concurrencyLimit:1,
            temporalityPreference:AggregationTemporality.CUMULATIVE});
          sdk.export(batch, r => finish(r.code));
        } catch { finish(1); }
      },
      async forceFlush() {},
      async shutdown() { closed = true; cancel?.(); },
    };
    const reader = new PeriodicExportingMetricReader({exporter, exportIntervalMillis:10000,
      exportTimeoutMillis:1000, cardinalityLimits:{default:3} /* two result series + SDK overflow reserve */});
    const provider = new MeterProvider({resource:resourceFromAttributes({'service.name':'xiaoshuyin-task-expiry'}),
      readers:[reader], sdkMetricsEnabled:false});
    const meter = provider.getMeter('xiaoshuyin.task-expiry');
    const prefix = 'xiaoshuyin.worker.expiry.';
    const start = meter.createObservableGauge(prefix + 'start_time', {unit:'s'});
    const last = meter.createObservableGauge(prefix + 'last_success_time', {unit:'s'});
    const cycles = meter.createObservableCounter(prefix + 'cycles', {unit:'{cycle}'});
    const state = meter.createObservableGauge(prefix + 'state');
    const started = Date.now()/1000;
    let succeeded = 0, failed = 0, lastSuccess: number | undefined, lifecycle = 1;
    // One synchronous batch callback over process-local scalar state. Never
    // advance the success time at observation, export, or idle-pool events.
    meter.addBatchObservableCallback(out => {
      out.observe(start, started); out.observe(state, lifecycle);
      out.observe(cycles, succeeded, {result:'success'}); out.observe(cycles, failed, {result:'failure'});
      if (lastSuccess !== undefined) out.observe(last, lastSuccess);
    }, [start,last,cycles,state]);
    return {
      settled(success) {
        if (success) { succeeded++; lastSuccess = Date.now()/1000; } else { failed++; }
      },
      async finish(clean) {
        // Called only after the original pool's physical close has settled.
        lifecycle = clean ? 2 : 3;
        const stop = () => { closed = true; cancel?.(); };
        const work = async () => {
          try { await provider.forceFlush({timeoutMillis:1000}); }
          finally { stop(); await provider.shutdown({timeoutMillis:1400}); }
        };
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([work().catch(() => {}), new Promise<void>(resolve => {
            timer = setTimeout(() => { stop(); resolve(); }, 1500);
          })]);
        } finally { if (timer) clearTimeout(timer); stop(); }
      }
    };
  } catch { return; } // Diagnostic instrumentation must not change business behavior.
}

export async function runExpiryWorker(connectionString: string, signal: AbortSignal): Promise<void> {
  return run(connectionString, signal);
}

async function run(connectionString: string, signal: AbortSignal, observation?: CycleObserver): Promise<void> {
  const pool = new pg.Pool({
    connectionString, max: 1, connectionTimeoutMillis: 3000, statement_timeout: 5000,
    query_timeout: 7000, allowExitOnIdle: true,
  });
  pool.on('error', () => console.error('TASK_EXPIRY_IDLE_CONNECTION_FAILED'));
  try {
    while (!signal.aborted) {
      let result: Counts;
      try { result = await sweepExpiredTasks(pool); }
      catch (error) { observation?.settled(false); throw error; }
      observation?.settled(true);
      console.info(result);
      if (signal.aborted) break;
      try {
        await delay(5000, undefined, { signal });
      } catch (error) {
        if (!signal.aborted || !(error instanceof Error) || error.name !== 'AbortError') throw error;
      }
    }
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const connectionString = process.env['DATABASE_URL'];
  if (!connectionString) throw new Error('TASK_EXPIRY_DATABASE_REQUIRED');
  const stop = new AbortController();
  process.once('SIGINT', () => stop.abort());
  process.once('SIGTERM', () => stop.abort());
  const observation = await startObservation();
  let clean = false;
  run(connectionString, stop.signal, observation).then(() => { clean = true; }).catch(() => {
    console.error('TASK_EXPIRY_SWEEP_FAILED');
    process.exitCode = 1;
  }).finally(() => observation?.finish(clean).catch(() => {}));
}
