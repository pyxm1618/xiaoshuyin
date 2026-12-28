import { Agent, type ClientRequestArgs } from 'node:http';
import { Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import type { PushMetricExporter } from '@opentelemetry/sdk-metrics';

export type CycleObserver = {
  settled(success: boolean): void;
  finish(clean: boolean): Promise<void>;
};

// The two fixed CLI wrappers share a passive emitter. This module has no CLI,
// pool, global provider, host detectors, automatic credentials or proxy discovery.
// No caller can supply arbitrary attributes, endpoints or metric identities.
type WorkerKind = 'expiry' | 'a2001-reconciliation';
async function startObservation(kind: WorkerKind): Promise<CycleObserver | undefined> {
  const fixed = kind === 'expiry' ? {
    endpointKey: 'XSY_WORKER_METRICS_ENDPOINT', service: 'xiaoshuyin-task-expiry',
    scope: 'xiaoshuyin.task-expiry', prefix: 'xiaoshuyin.worker.expiry.',
  } : {
    endpointKey: 'XSY_A2001_WORKER_METRICS_ENDPOINT', service: 'xiaoshuyin-a2001-reconciliation',
    scope: 'xiaoshuyin.a2001-reconciliation', prefix: 'xiaoshuyin.worker.a2001_reconciliation.',
  };
  const configured = process.env[fixed.endpointKey];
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
    const provider = new MeterProvider({resource:resourceFromAttributes({'service.name':fixed.service}),
      readers:[reader], sdkMetricsEnabled:false});
    const meter = provider.getMeter(fixed.scope);
    const prefix = fixed.prefix;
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

export function startExpiryWorkerObservation(): Promise<CycleObserver | undefined> {
  return startObservation('expiry');
}

export function startA2001ReconciliationObservation(): Promise<CycleObserver | undefined> {
  return startObservation('a2001-reconciliation');
}
