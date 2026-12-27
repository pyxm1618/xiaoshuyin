import { Agent, type ClientRequestArgs, type IncomingMessage, type ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { TLSSocket } from 'node:tls';
import type { Duplex } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import type { Attributes } from '@opentelemetry/api';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { MeterProvider, PeriodicExportingMetricReader, AggregationTemporality,
  AggregationType, type PushMetricExporter } from '@opentelemetry/sdk-metrics';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';

// Only route keys from the compiled public contract, intersected with actual
// registration on this server. Never use incoming URLs as fallback labels.
// Fixed route keys only; do not bundle or publish the full 3 MB schema.
const templates = new Set([
  '/healthz',
  '/api/v1/ai-runs/:id',
  '/api/v1/auth/logout',
  '/api/v1/auth/wechat',
  '/api/v1/cases',
  '/api/v1/cases/:id',
  '/api/v1/cases/:id/assessments',
  '/api/v1/cases/:id/checkins',
  '/api/v1/cases/:id/close',
  '/api/v1/cases/:id/closure',
  '/api/v1/cases/:id/digital-use/contract/:version/confirm',
  '/api/v1/cases/:id/digital-use/contract/:version/review',
  '/api/v1/cases/:id/digital-use/contract/:version/revise',
  '/api/v1/cases/:id/digital-use/contract/current',
  '/api/v1/cases/:id/digital-use/contract/current/versions',
  '/api/v1/cases/:id/digital-use/contract/drafts',
  '/api/v1/cases/:id/digital-use/contract/drafts/:version',
  '/api/v1/cases/:id/digital-use/contract/examples',
  '/api/v1/cases/:id/digital-use/contract/faq',
  '/api/v1/cases/:id/digital-use/contract/template',
  '/api/v1/cases/:id/digital-use/roleplays',
  '/api/v1/cases/:id/digital-use/roleplays/:sessionId/rate',
  '/api/v1/cases/:id/digital-use/roleplays/:sessionId/select',
  '/api/v1/cases/:id/digital-use/roleplays/:sessionId/turns',
  '/api/v1/cases/:id/followups',
  '/api/v1/cases/:id/goals',
  '/api/v1/cases/:id/goals/current',
  '/api/v1/cases/:id/interventions',
  '/api/v1/cases/:id/interventions/:code/select',
  '/api/v1/cases/:id/messages',
  '/api/v1/cases/:id/messages/initial-statement-receipt',
  '/api/v1/cases/:id/participation-invites',
  '/api/v1/cases/:id/plans/current-draft',
  '/api/v1/cases/:id/plans/propose',
  '/api/v1/cases/:id/problem-formulations/:version/confirm',
  '/api/v1/cases/:id/problem-formulations/:version/corrections',
  '/api/v1/cases/:id/problem-formulations/:version/dispute',
  '/api/v1/cases/:id/problem-formulations/current',
  '/api/v1/cases/:id/recurrences',
  '/api/v1/cases/:id/referrals',
  '/api/v1/cases/:id/referrals/:referralId/accept',
  '/api/v1/cases/:id/referrals/:referralId/decline',
  '/api/v1/cases/:id/return-summary',
  '/api/v1/cases/:id/reviews',
  '/api/v1/cases/:id/scene',
  '/api/v1/cases/:id/scene/nodes/:nodeCode',
  '/api/v1/cases/:id/scene/nodes/:nodeCode/responses',
  '/api/v1/cases/:id/switch-primary',
  '/api/v1/cases/:id/tasks',
  '/api/v1/compliance/guardian-consents',
  '/api/v1/compliance/guardian-consents/requests',
  '/api/v1/compliance/notices',
  '/api/v1/compliance/profile',
  '/api/v1/consents',
  '/api/v1/consents/:id/revoke',
  '/api/v1/data-requests',
  '/api/v1/data-requests/:id',
  '/api/v1/data-requests/:id/download',
  '/api/v1/families',
  '/api/v1/families/:id/members',
  '/api/v1/families/:id/members/:personId',
  '/api/v1/families/current',
  '/api/v1/identity-bindings/bootstrap',
  '/api/v1/identity-bindings/candidate-decision',
  '/api/v1/identity-bindings/pairing-decision',
  '/api/v1/identity-bindings/pending',
  '/api/v1/identity-bindings/session',
  '/api/v1/identity-bindings/status',
  '/api/v1/me',
  '/api/v1/participation-invites/:token',
  '/api/v1/participation-invites/:token/accept',
  '/api/v1/participations/:id',
  '/api/v1/participations/:id/decline',
  '/api/v1/participations/:id/responses',
  '/api/v1/participations/:id/withdraw',
  '/api/v1/participations/self/active',
  '/api/v1/plans/:id',
  '/api/v1/plans/:id/confirm',
  '/api/v1/plans/:id/feasibility',
  '/api/v1/service-entry',
  '/api/v1/staff/capability-grants',
  '/api/v1/staff/capability-grants/:grantId/revoke',
  '/api/v1/staff/cases/:caseId/data-requests',
  '/api/v1/staff/cases/:caseId/data-requests/:requestId/claim',
  '/api/v1/staff/cases/:caseId/data-requests/:requestId/verify-scope',
  '/api/v1/staff/cases/:id/referrals',
  '/api/v1/staff/cases/:id/referrals/:referralId/connected',
  '/api/v1/staff/cases/:id/referrals/:referralId/contacted',
  '/api/v1/staff/cases/:id/referrals/:referralId/unreachable',
  '/api/v1/staff/me',
  '/api/v1/staff/professional-knowledge/candidates',
]);
const methods = new Set(['GET','HEAD','POST','PUT','PATCH','DELETE','CONNECT','OPTIONS','TRACE']);
export const httpMetricBounds = Object.freeze([0.005,0.01,0.025,0.05,0.075,0.1,0.25,0.5,0.75,1,2.5,5,7.5,10]);
const durationName = 'http.server.request.duration';
const completedName = 'xiaoshuyin.http.server.completed';
const source = 'xiaoshuyin.server.http';
const intervalMs = 10_000, exportMs = 1000, closeMs = 1500;

function hasOtelEnvironment(env: NodeJS.ProcessEnv): boolean {
  // The stock HTTP exporter merges ambient headers and reads TLS files even
  // with an explicit URL. Do not instantiate it in that environment.
  return Object.keys(env).some(k => /^OTEL_/i.test(k) && Boolean(env[k]));
}
function permittedEndpoint(s: string | undefined): URL | undefined {
  // No hostnames, userinfo, escaped IPs, aliases, query or redirects.
  if (!s || !/^http:\/\/(?:127\.0\.0\.1|\[::1\]):[1-9][0-9]{0,4}\/v1\/metrics$/.test(s)) return;
  try { return new URL(s); } catch { return; }
}
class LocalAgent extends Agent {
  live = true;
  constructor(private endpoint: URL) {
    super({keepAlive:false, maxSockets:1, maxTotalSockets:1});
  }
  override createConnection(options: ClientRequestArgs, cb?: (err: Error | null, stream: Duplex) => void) {
    // Pin the actual connection and avoid Node's ambient proxy agent entirely.
    if (!this.live || options.host !== this.endpoint.hostname.replace(/^\[|\]$/g,'') ||
        Number(options.port) !== Number(this.endpoint.port || 80)) {
      const socket = new Socket(); queueMicrotask(() => socket.destroy(new Error('HTTP_METRIC_UNAVAILABLE'))); return socket;
    }
    return super.createConnection(options, cb);
  }
  release() { this.live = false; this.destroy(); }
}

/** Real OTLP/JSON exporter per bounded batch. Socket destruction is physical;
 * the SDK's reader timeout alone is only a promise deadline. */
function transport(endpoint: URL) {
  let active: (() => void) | undefined, quiescing = false;
  const exporter: PushMetricExporter = {
    selectAggregationTemporality: () => AggregationTemporality.CUMULATIVE,
    export(metrics, done) {
      if (quiescing || active || hasOtelEnvironment(process.env)) { done({code:1}); return; }
      const agent = new LocalAgent(endpoint);
      const sdk = new OTLPMetricExporter({url:endpoint.href, timeoutMillis:exportMs - 100,
        concurrencyLimit:1, headers:{}, httpAgentOptions: async () => agent,
        temporalityPreference:AggregationTemporality.CUMULATIVE});
      let ended = false;
      const complete = (code: 0 | 1) => {
        if (ended) return;
        ended = true; clearTimeout(timer); agent.release(); active = undefined;
        void sdk.shutdown().catch(() => undefined);
        done({code});
      };
      const timer = setTimeout(() => complete(1), exportMs);
      timer.unref(); active = () => complete(1);
      try { sdk.export(metrics, result => complete(result.code)); } catch { complete(1); }
    },
    async forceFlush() {},
    async shutdown() { quiescing = true; active?.(); }
  };
  return { exporter, stop() { quiescing = true; active?.(); } };
}

/** Internal composition only; no read API, no auto-discovery and no metrics
 * contract changes to existing application routes. */
export function installHttpObservability(app: FastifyInstance, env: NodeJS.ProcessEnv) {
  const endpoint = permittedEndpoint(env['XSY_HTTP_METRICS_ENDPOINT']);
  if (!endpoint || hasOtelEnvironment(env) || hasOtelEnvironment(process.env)) return;
  const network = transport(endpoint);
  const reader = new PeriodicExportingMetricReader({ exporter:network.exporter,
    exportIntervalMillis:intervalMs, exportTimeoutMillis:exportMs,
    cardinalityLimits:{default:2048} });
  const provider = new MeterProvider({ resource:resourceFromAttributes({'service.name':'xiaoshuyin-api'}),
    sdkMetricsEnabled:false, readers:[reader], views:[{instrumentName:durationName, aggregationCardinalityLimit:2048,
      aggregation:{type:AggregationType.EXPLICIT_BUCKET_HISTOGRAM,options:{boundaries:[...httpMetricBounds]}}}] });
  const meter = provider.getMeter(source);
  const histogram = meter.createHistogram(durationName,{unit:'s'});
  const control = meter.createCounter(completedName,{unit:'{request}'});
  // Record explicit zero even before a request: receiver must still have two
  // complete, continuous snapshots from the same producer before reporting 0.
  control.add(0);
  const registered = new Set<string>();
  const routes = new WeakMap<IncomingMessage, {route?: string}>();
  app.addHook('onRoute', opts => { if (templates.has(opts.url)) registered.add(opts.url); });
  // Fastify's router can commit early responses (e.g. malformed URL -> 400)
  // directly to ServerResponse without entering any Fastify request hook.
  // The actual server boundary observes those and ordinary requests together.
  // One response, one finish listener; a premature close is not a completion.
  function observe(req: IncomingMessage, res: ServerResponse) {
    const ns = process.hrtime.bigint();
    const socket = req.socket;
    const scheme = socket instanceof TLSSocket ? 'https' : socket instanceof Socket ? 'http' : null;
    const method = req.method && methods.has(req.method) ? req.method : '_OTHER';
    const meta: {route?: string} = {};
    routes.set(req, meta);
    const close = () => {
      res.removeListener('finish', finish);
      routes.delete(req);
    };
    const finish = () => {
      res.removeListener('close', close);
      routes.delete(req);
      if (!res.writableFinished) return;
      // A missing scheme/status must leave a detectable count mismatch.
      control.add(1);
      const status = res.statusCode;
      if (!scheme || !Number.isInteger(status) || status < 100 || status > 599) return;
      const a: Attributes = {'http.request.method':method,
        'http.response.status_code':status, 'url.scheme':scheme};
      if (meta.route) a['http.route'] = meta.route;
      if (status >= 500) a['error.type'] = String(status);
      histogram.record(Number(process.hrtime.bigint() - ns) / 1e9,a);
    };
    res.once('finish', finish);
    res.once('close', close);
  }
  app.server.prependListener('request', observe);
  app.addHook('onRequest', (req, _reply, next) => {
    // Enrich only from a known registered template. Early router errors and
    // unmatched routes stay unlabeled; never inspect the raw request URL.
    const meta = routes.get(req.raw);
    const route = req.routeOptions.url;
    if (meta && route && registered.has(route)) meta.route = route;
    next();
  });
  app.addHook('onClose', async () => {
    // Prioritize original graceful shutdown. A pending report is not a reason
    // to retain a live socket or start an additional export during shutdown.
    app.server.removeListener('request', observe);
    network.stop(); await provider.shutdown({timeoutMillis:closeMs}).catch(() => undefined);
  });
  return { sample: () => provider.forceFlush({timeoutMillis:closeMs}) };
}
