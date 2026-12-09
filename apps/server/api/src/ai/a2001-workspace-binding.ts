import { createHash, timingSafeEqual } from 'node:crypto';
import { resolveTaskModelRoute } from './task-model-registry/index.js';

const route = {
  taskRole: 'bounded_decision', purpose: 'a2001_reply_intent', dataClass: 'SYNTHETIC',
  provider: 'bailian', region: 'cn-beijing', revision: 'deepseek-v4.1-flash-1017',
  routeVersion: 'sha256:603267baa58ced225304cf6fb7a3da37dfe586d0c88113d4b3e3e2c9c28ea8e9',
} as const;
const registryStart = Date.parse('2026-12-07T00:00:00Z');
const registryEnd = Date.parse('2027-03-07T00:00:00Z');
const maximumDuration = 30 * 24 * 60 * 60 * 1000;
const fields = [
  'authorizationId', 'configurationVersion', 'sourceVersion', 'credentialVersion', 'workspace',
  'endpoint', ...Object.keys(route), 'validFrom', 'validUntil', 'revoked', 'credentialSha256',
];

declare const credentialBrand: unique symbol;
export type A2001WorkspaceBinding = Readonly<typeof route & {
  authorizationId: string;
  configurationVersion: string;
  sourceVersion: string;
  credentialVersion: string;
  workspace: string;
  endpoint: string;
  validFrom: string;
  validUntil: string;
  credentialRef: Readonly<{ [credentialBrand]: true }>;
}>;

type Reason =
  | 'MISSING_CONFIGURATION' | 'INVALID_CONFIGURATION' | 'REVOKED' | 'OUTSIDE_AUTHORIZATION_WINDOW'
  | 'REGISTRY_REFUSED' | 'MISSING_CREDENTIAL' | 'CREDENTIAL_MISMATCH'
  | 'UNISSUED_BINDING' | 'CONFIGURATION_CHANGED';
type Refusal = Readonly<{ status: 'REFUSED'; reason: Reason }>;

const issued = new WeakMap<A2001WorkspaceBinding, string>();

function refuse(reason: Reason): Refusal {
  return Object.freeze({ status: 'REFUSED', reason });
}

function readRecord(input: string): Record<string, unknown> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  if (Object.keys(parsed).length !== fields.length || !fields.every(field => Object.hasOwn(parsed, field))) {
    return undefined;
  }
  // Count JSON key tokens as well as parsed properties to reject repeated keys.
  const keyTokens = [...input.matchAll(/"(?:[^"\\]|\\[\s\S])*"(\s*:)?/g)].filter(match => match[1]);
  return keyTokens.length === fields.length ? parsed as Record<string, unknown> : undefined;
}

function isIdentity(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}(?![\s\S])/.test(value);
}

function instant(value: string): number {
  const epoch = Date.parse(value);
  if (!Number.isFinite(epoch)) return NaN;
  const canonical = new Date(epoch).toISOString();
  return value === canonical || value === canonical.replace(/\.000Z$/, 'Z') ? epoch : NaN;
}

function registryAllows(now: number): boolean {
  const result = resolveTaskModelRoute({
    taskRole: route.taskRole,
    expectedRouteVersion: route.routeVersion,
    intendedUse: {
      purpose: route.purpose, dataClass: route.dataClass, externalProcessing: true,
      requiredCapabilities: { structuredOutput: true, streaming: false, toolCalling: false },
      permittedRegions: [route.region], policyVersion: 'a2001-controlled-eval-policy-v1', fieldIds: [],
      chainConstraints: {
        max_foreground_calls: 1, max_retries: 0, per_call_timeout_ms: 60000,
        chain_deadline_ms: 1800000, max_input_tokens: 4096, max_output_tokens: 512,
        estimated_cost_limit: { amount: 0.013, currency: 'CNY', unit: 'per_call' },
      },
    },
  }, now);
  return result.status === 'ELIGIBLE' &&
    result.route.taskRole === route.taskRole && result.route.provider === route.provider &&
    result.route.region === route.region && result.route.modelId === route.revision &&
    result.route.modelVersionOrRevision === route.revision && result.route.routeVersion === route.routeVersion;
}

function readCurrent(): Readonly<{
  status: 'CURRENT';
  metadata: Omit<A2001WorkspaceBinding, 'credentialRef'>;
  credential: string;
  fingerprint: string;
}> | Refusal {
  const input = process.env['A2001_WORKSPACE_BINDING'];
  if (!input) return refuse('MISSING_CONFIGURATION');
  const record = readRecord(input);
  if (!record) return refuse('INVALID_CONFIGURATION');

  const {
    authorizationId, configurationVersion, sourceVersion, credentialVersion,
    workspace, endpoint, validFrom, validUntil, revoked, credentialSha256,
  } = record;
  if (!isIdentity(authorizationId) || !isIdentity(configurationVersion) ||
      !isIdentity(sourceVersion) || !isIdentity(credentialVersion) ||
      typeof workspace !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?![\s\S])/.test(workspace) ||
      endpoint !== 'https://' + workspace + '.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions' ||
      !Object.entries(route).every(([field, value]) => record[field] === value) ||
      typeof validFrom !== 'string' || typeof validUntil !== 'string' || typeof revoked !== 'boolean' ||
      typeof credentialSha256 !== 'string' || credentialSha256.length !== 64 ||
      !/^[a-f0-9]+$/.test(credentialSha256)) return refuse('INVALID_CONFIGURATION');

  const starts = instant(validFrom);
  const ends = instant(validUntil);
  if (!(starts >= registryStart && ends <= registryEnd && ends > starts && ends - starts <= maximumDuration)) {
    return refuse('INVALID_CONFIGURATION');
  }
  if (revoked) return refuse('REVOKED');
  const now = Date.now();
  if (!(now >= starts && now < ends)) return refuse('OUTSIDE_AUTHORIZATION_WINDOW');
  if (!registryAllows(now)) return refuse('REGISTRY_REFUSED');

  const credential = process.env['DASHSCOPE_API_KEY'];
  if (!credential?.trim()) return refuse('MISSING_CREDENTIAL');
  const digest = createHash('sha256').update(credential).digest();
  if (!timingSafeEqual(digest, Buffer.from(credentialSha256, 'hex'))) return refuse('CREDENTIAL_MISMATCH');

  const metadata = {
    ...route, authorizationId, configurationVersion, sourceVersion, credentialVersion,
    workspace, endpoint, validFrom, validUntil,
  };
  // Configured identifiers are public metadata. Reject accidental copies of secret material.
  if (Object.values(metadata).some(value =>
    value.includes(credential) || value.toLowerCase().includes(credentialSha256))) {
    return refuse('INVALID_CONFIGURATION');
  }

  return {
    status: 'CURRENT',
    metadata,
    credential,
    fingerprint: createHash('sha256').update(JSON.stringify(fields.map(field => record[field]))).digest('hex'),
  };
}

export function resolveA2001WorkspaceBinding(): Readonly<{ status: 'BOUND'; binding: A2001WorkspaceBinding }> | Refusal {
  const current = readCurrent();
  if (current.status === 'REFUSED') return current;
  const credentialRef = Object.freeze(Object.create(null)) as A2001WorkspaceBinding['credentialRef'];
  const binding = Object.freeze({ ...current.metadata, credentialRef });
  issued.set(binding, current.fingerprint);
  return Object.freeze({ status: 'BOUND', binding });
}

/** Resolve inside the fixed send boundary after its dispatch gates pass. */
export function resolveA2001WorkspaceCredential(
  binding: A2001WorkspaceBinding,
): Readonly<{ status: 'RESOLVED'; credential: string }> | Refusal {
  const fingerprint = issued.get(binding);
  if (!fingerprint) return refuse('UNISSUED_BINDING');
  const current = readCurrent();
  if (current.status === 'REFUSED') return current;
  if (fingerprint !== current.fingerprint) return refuse('CONFIGURATION_CHANGED');
  return Object.freeze({ status: 'RESOLVED', credential: current.credential });
}
