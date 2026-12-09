import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Tokenizer } from '@anush008/tokenizers';
import { z } from 'zod';

const versions = {
  seamVersion: 'a2001-v31-exact-dispatch-seam-v1',
  serializerIdentity: 'ai@7.1.1+@ai-sdk/openai-compatible@3.0.100:bailian-nonthinking-strict-json-schema-v3.1',
  tokenizerSha256: 'c90dfa01249db1be4245780a052ede752e1361c612ac6d08e2bdada7d599476b',
  promptSha256: '34a4032f91c44ff9452ecde6f086d80b81b598056367670f0da5ed33b1d37b5e',
  generationSchemaSha256: '3ece4c62fa88d902a009b8d717ae478343e8d254d7ae48a5e1235cc64512078b',
  acceptanceSchemaSha256: '33c03f391bc07b98436371ddd90e85c919096cbf8b4cd6e3992b3d600572121e',
  modelId: 'deepseek-v4.1-flash-1017',
  routeVersion: 'sha256:603267baa58ced225304cf6fb7a3da37dfe586d0c88113d4b3e3e2c9c28ea8e9',
} as const;

const sourceRoles = ['current_question', 'current_answer', 'reply_to_repeat'] as const;
type SourceRole = typeof sourceRoles[number];
type PartitionPart = SourceRole | 'system' | 'framing' | 'crossBoundary';
type ContentSpan = readonly [SourceRole | 'system', number, number];

const authorityId = z.string().max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/)
  .refine(value => !['UNKNOWN', 'UNAVAILABLE', 'NOT_APPLICABLE'].includes(value.toUpperCase()));
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const sourceRefFields = { id: authorityId, version: authorityId };
const sourceRef = z.strictObject(sourceRefFields).readonly();
const revision = z.int().min(1).max(2_147_483_647);

const preparedSchema = z.strictObject({
  seamVersion: z.literal(versions.seamVersion),
  serializerIdentity: z.literal(versions.serializerIdentity),
  requestBody: z.string(),
  byteLength: z.int().positive(),
  bodySha256: sha256,
  endpoint: z.string(),
  wireOutputCap: z.literal(502),
  reservedOutputTokens: z.literal(512),
  sourceAttribution: z.array(z.strictObject({
    ...sourceRefFields,
    role: z.enum(sourceRoles),
    bodySha256: sha256,
  }).readonly()).min(2).max(3).readonly(),
  bindings: z.strictObject({
    provider: z.literal('bailian'),
    region: z.literal('cn-beijing'),
    modelId: z.literal(versions.modelId),
    modelRevision: z.literal(versions.modelId),
    routeVersion: z.literal(versions.routeVersion),
    taskContractVersion: z.literal('a2001-reply-intent-task-content-v3'),
    sourcePolicyVersion: z.literal('a2001-reply-intent-sources-content-v3'),
    promptVersion: authorityId,
    promptSha256: z.literal(versions.promptSha256),
    generationSchemaSha256: z.literal(versions.generationSchemaSha256),
    acceptanceSchemaSha256: z.literal(versions.acceptanceSchemaSha256),
    sessionExpiresAt: z.iso.datetime(),
    caseVersion: revision,
    inputRevision: revision,
    contextRevision: authorityId,
    sources: z.array(sourceRef).min(2).max(3).readonly(),
  }).readonly(),
}).readonly();

// Accept the structural S1 contract without importing the Slice 31 runtime.
type PreparedSnapshot = z.infer<typeof preparedSchema>;
type PreparedBinding = Readonly<{
  provider: string;
  region: string;
  modelId: string;
  modelRevision: string;
  routeVersion: string;
  taskContractVersion: string;
  sourcePolicyVersion: string;
  promptVersion: string;
  promptSha256: string;
  generationSchemaSha256: string;
  acceptanceSchemaSha256: string;
  sessionExpiresAt: string;
  caseVersion: number;
  inputRevision: number;
  contextRevision: string;
  sources: readonly z.infer<typeof sourceRef>[];
}>;

export type PreparedA2001Request = Readonly<Omit<PreparedSnapshot, 'wireOutputCap' | 'reservedOutputTokens' | 'bindings'> & {
  wireOutputCap: number;
  reservedOutputTokens: number;
  bindings: PreparedBinding;
}>;

const sourceList = z.array(z.strictObject({
  role: z.enum(sourceRoles),
  ...sourceRefFields,
  body: z.string().min(1),
})).min(2).max(3);

const wireSchema = z.strictObject({
  model: z.literal(versions.modelId),
  response_format: z.strictObject({
    type: z.literal('json_schema'),
    json_schema: z.strictObject({ schema: z.json(), name: z.literal('bounded_task_candidate'), strict: z.literal(true) }),
  }),
  messages: z.tuple([
    z.strictObject({ role: z.literal('system'), content: z.string() }),
    z.strictObject({ role: z.literal('user'), content: z.string() }),
  ]),
  max_completion_tokens: z.literal(502),
  enable_thinking: z.literal(false),
});

const sourceCaps = { current_question: 64, current_answer: 3072, reply_to_repeat: 256 } as const;
const markers = ['<｜', '</think>', '<think>'];
const systemPrefix = '<｜begin▁of▁sentence｜><｜System｜>';
const lengthInCodePoints = (text: string) => [...text].length;
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

let tokenizer: Tokenizer | undefined;

function fixedTokenizer() {
  if (tokenizer) return tokenizer;
  const bytes = readFileSync(new URL('./tokenizer.json', import.meta.url));
  if (digest(bytes) !== versions.tokenizerSha256) throw new Error('S2 tokenizer integrity mismatch');
  // The same checked bytes are decoded and parsed. There is no second file read
  // by the native binding and no caller-controlled asset or loader argument.
  const json = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  tokenizer = Tokenizer.fromString(json);
  return tokenizer;
}

function isFrozenData(value: unknown, remainingDepth = 5): boolean {
  if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) return true;
  if (typeof value !== 'object' || remainingDepth === 0 || !Object.isFrozen(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== (Array.isArray(value) ? Array.prototype : Object.prototype)) return false;
  return Reflect.ownKeys(value).every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return typeof key === 'string' && !!descriptor && 'value' in descriptor &&
      isFrozenData(descriptor.value, remainingDepth - 1);
  });
}

function isSupportedEndpoint(raw: string): boolean {
  const endpoint = URL.parse(raw);
  if (!endpoint || endpoint.href !== raw || endpoint.username || endpoint.password || endpoint.search ||
      endpoint.hash || endpoint.pathname !== '/compatible-mode/v1/chat/completions') return false;
  return (endpoint.protocol === 'http:' && endpoint.hostname === '127.0.0.1' && endpoint.port !== '') ||
    (endpoint.protocol === 'https:' && endpoint.port === '' &&
      /^[a-z0-9-]+\.cn-beijing\.maas\.aliyuncs\.com$/.test(endpoint.hostname));
}

function buildAccountingInput(prepared: PreparedSnapshot) {
  const raw = JSON.parse(prepared.requestBody) as unknown;
  const wire = wireSchema.safeParse(raw);
  // The pinned adapter emits compact JSON. This check also rejects duplicate keys.
  if (!wire.success || JSON.stringify(raw) !== prepared.requestBody) return undefined;
  const [systemMessage, userMessage] = wire.data.messages;
  const { content: system } = systemMessage;
  const { content: user } = userMessage;
  if (digest(system) !== versions.promptSha256 ||
      digest(JSON.stringify(wire.data.response_format.json_schema.schema, null, 2) + '\n') !==
        versions.generationSchemaSha256) return undefined;

  const list = sourceList.safeParse(JSON.parse(user));
  if (!list.success || list.data.length !== prepared.sourceAttribution.length ||
      list.data.length !== prepared.bindings.sources.length) return undefined;
  const systemEnd = lengthInCodePoints(systemPrefix + system);
  const header = systemPrefix + system + '<｜User｜>';
  const spans: ContentSpan[] = [['system', lengthInCodePoints(systemPrefix), systemEnd]];
  const seen = new Set<string>();
  const sourceJson: string[] = [];
  let sourceStart = lengthInCodePoints(header) + 1;

  for (const [index, source] of list.data.entries()) {
    const attribution = prepared.sourceAttribution[index]!;
    const reference = prepared.bindings.sources[index]!;
    if (source.role !== sourceRoles[index] || source.role !== attribution.role ||
        source.id !== attribution.id || source.id !== reference.id || seen.has(source.id) ||
        source.version !== attribution.version || source.version !== reference.version ||
        !source.body.isWellFormed() || markers.some(marker => source.body.includes(marker)) ||
        digest(source.body) !== attribution.bodySha256) return undefined;
    seen.add(source.id);
    const serialized = JSON.stringify(source);
    sourceJson.push(serialized);
    const sourceEnd = sourceStart + lengthInCodePoints(serialized);
    spans.push([source.role, sourceStart, sourceEnd]);
    sourceStart = sourceEnd + 1;
  }
  if ('[' + sourceJson.join(',') + ']' !== user) return undefined;
  return { text: header + user + '<｜Assistant｜></think>', spans };
}

async function countTokens(text: string, spans: readonly ContentSpan[]) {
  const encoded = await fixedTokenizer().encode(text, null, { addSpecialTokens: false });
  const inputTokens = encoded.getIds().length;
  const offsets = encoded.getOffsets();
  const textLength = lengthInCodePoints(text);
  if (!inputTokens || offsets.length !== inputTokens) throw new Error('S2 invalid native token count');

  const partition: Record<PartitionPart, number> = {
    system: 0, framing: 0, crossBoundary: 0, current_question: 0, current_answer: 0, reply_to_repeat: 0,
  };
  const sourceCapCharges: Record<SourceRole, number> = { current_question: 0, current_answer: 0, reply_to_repeat: 0 };
  for (const [start, finish] of offsets) {
    if (typeof start !== 'number' || typeof finish !== 'number' ||
        !Number.isInteger(start) || !Number.isInteger(finish) || start < 0 || start >= finish || finish > textLength) {
      throw new Error('S2 invalid native character offsets');
    }
    const touched = spans.filter(([, left, right]) => start < right && finish > left);
    const first = touched[0];
    const part = !first ? 'framing' : touched.length === 1 && first[1] <= start && finish <= first[2]
      ? first[0]
      : 'crossBoundary';
    partition[part] += 1;
    for (const [role] of touched) {
      if (role !== 'system') sourceCapCharges[role] += 1;
    }
  }
  if (Object.values(partition).reduce((sum, count) => sum + count, 0) !== inputTokens) {
    throw new Error('S2 token partition mismatch');
  }
  return { inputTokens, partition: Object.freeze(partition), sourceCapCharges: Object.freeze(sourceCapCharges) };
}

/** Only used by the isolated Context Builder proof issuer. */
export async function measureExactA2001(prepared: PreparedA2001Request, maxInputTokens: number, nowMs: number) {
  try {
    if (!isFrozenData(prepared)) return { status: 'REFUSED', reason: 'INVALID_SNAPSHOT' } as const;
    const parsed = preparedSchema.safeParse(prepared);
    if (!parsed.success) return { status: 'REFUSED', reason: 'INVALID_SNAPSHOT' } as const;
    const snapshot = parsed.data;
    const expiresAt = Date.parse(snapshot.bindings.sessionExpiresAt);
    if (!Number.isSafeInteger(nowMs) || !Number.isFinite(expiresAt) || nowMs >= expiresAt ||
        !isSupportedEndpoint(snapshot.endpoint) || !snapshot.requestBody.isWellFormed() ||
        Buffer.byteLength(snapshot.requestBody, 'utf8') !== snapshot.byteLength ||
        digest(snapshot.requestBody) !== snapshot.bodySha256) {
      return { status: 'REFUSED', reason: 'INVALID_SNAPSHOT' } as const;
    }

    const accounting = buildAccountingInput(snapshot);
    if (!accounting) return { status: 'REFUSED', reason: 'INVALID_FORMAT_OR_SOURCE' } as const;
    const { inputTokens, partition, sourceCapCharges } = await countTokens(accounting.text, accounting.spans);
    if (!Number.isSafeInteger(maxInputTokens) || maxInputTokens < 1 ||
        inputTokens > Math.min(4096, maxInputTokens) || partition.system > 1024 ||
        partition.framing + partition.crossBoundary > 64 ||
        sourceRoles.some(role => sourceCapCharges[role] > sourceCaps[role])) {
      return { status: 'REFUSED', reason: 'BUDGET_EXCEEDED' } as const;
    }
    return {
      status: 'MEASURED',
      expiresAt,
      measurement: Object.freeze({
        seamVersion: snapshot.seamVersion,
        serializerIdentity: snapshot.serializerIdentity,
        bodySha256: snapshot.bodySha256,
        byteLength: snapshot.byteLength,
        counterIdentity: 'slice28-bound-counter-v1',
        tokenizerRevision: 'deepseek-ai/DeepSeek-V4.1-Flash-1017@08c8657f02291e11b6f6b63e0e16014f8e748518',
        encodingSha256: '13231c592e958fb39e2af6001dae69d90e7a36b265702b9b390236fb387599e2',
        tokenizerSha256: versions.tokenizerSha256,
        inputTokens,
        partition,
        sourceCapCharges,
        bindings: snapshot.bindings,
      }),
    } as const;
  } catch (error) {
    return {
      status: 'REFUSED',
      reason: error instanceof SyntaxError ? 'INVALID_FORMAT_OR_SOURCE' : 'METER_UNAVAILABLE',
    } as const;
  }
}
