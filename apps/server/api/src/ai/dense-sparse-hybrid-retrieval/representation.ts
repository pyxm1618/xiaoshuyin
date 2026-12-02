import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { EmbeddingRequest, EmbeddingResult, EmbeddingRuntimeConfig } from '../embedding/index.js';

const denseDimension = 1024;
const sparseDimension = 1_000_000_000;
const sparseTypeElements = 16_000;
export const windowSize = 3;
export type FailureCode = 'INVALID' | 'BLOCKED' | 'DENIED' | 'CONFLICT' | 'FAILED' | 'STALE';
export class HybridRetrievalError extends Error {
  constructor(readonly code: FailureCode, readonly reason: string) {
    super(reason);
  }
}

export function hashIdentity(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex');
}

type RepresentationConfig = Pick<EmbeddingRuntimeConfig,
  'endpointUrl' | 'modelId' | 'modelVersionOrRevision' | 'denseDimension' | 'denseSparseOutputParam' | 'sparseVocabularyMax'>;
export function denseSparseFingerprint(config: RepresentationConfig): string {
  return hashIdentity(['020', config.endpointUrl, config.modelId, config.modelVersionOrRevision,
    config.denseSparseOutputParam, config.denseDimension, config.sparseVocabularyMax ?? null,
    'dense+sparse', 'Float32', 'zero-based-to-one-based/v1', sparseDimension]);
}

export type RoundBinding = {
  readonly attemptId: string;
  readonly scopeDigest: string;
  readonly queryDigest: string;
  readonly authorityFingerprint: string;
  readonly corpusDigest: string;
  readonly representationFingerprint: string;
};

type Role = 'document' | 'query';
type Pair = {
  readonly id: string;
  readonly role: Role;
  readonly roundDigest: string;
  readonly requestId: string;
  readonly inputDigest: string;
  readonly index: number;
  readonly dense: string;
  readonly sparse: string;
  readonly pairDigest: string;
};

type NormalizedResult = Pick<EmbeddingResult,
  'requestId' | 'configuredModel' | 'outputType' | 'observedResponseEnvelope' | 'providerModelEcho' | 'items'>;

function invalidRepresentation(): never {
  throw new HybridRetrievalError('CONFLICT', 'INVALID_PAIRED_REPRESENTATION');
}

function finiteFloat32(raw: number): number {
  const rounded = Math.fround(raw);
  if (typeof raw !== 'number' || !Number.isFinite(raw) || !Number.isFinite(rounded) || (raw !== 0 && rounded === 0)) {
    invalidRepresentation();
  }
  return rounded === 0 ? 0 : rounded;
}

function encodeDense(raw: readonly number[]): string {
  if (!Array.isArray(raw) || raw.length !== denseDimension) invalidRepresentation();
  const dense = Array.from(raw, finiteFloat32);
  if (dense.every(value => value === 0)) invalidRepresentation();
  return JSON.stringify(dense);
}

function encodeSparse(raw: EmbeddingResult['items'][number], maxElements: number, maxCoordinate?: number): string {
  const values = raw.sparse;
  if (!Array.isArray(values) || values.length === 0 || values.length > maxElements ||
      values.length !== raw.sparseElementCount) invalidRepresentation();
  const entries = new Map<number, number>();
  let highest = -1;
  for (const entry of values) {
    const coordinate = entry?.index;
    if (!Number.isSafeInteger(coordinate) || coordinate < 0 || coordinate >= sparseDimension ||
        (maxCoordinate !== undefined && coordinate >= maxCoordinate) || entries.has(coordinate)) invalidRepresentation();
    highest = Math.max(highest, coordinate);
    entries.set(coordinate, finiteFloat32(entry.value));
  }
  if (highest !== raw.observedMaxSparseIndex) invalidRepresentation();
  const nonzero = [...entries].filter(([, value]) => value !== 0).sort(([left], [right]) => left - right);
  if (nonzero.length === 0 || nonzero.length > sparseTypeElements) invalidRepresentation();
  return '{' + nonzero.map(([index, value]) => `${index + 1}:${value}`).join(',') + '}/' + sparseDimension;
}

export function normalizeDenseSparseResponse(
  role: Role,
  round: RoundBinding,
  request: EmbeddingRequest,
  result: NormalizedResult,
  inputIds: readonly string[],
  maxElements: number,
  maxCoordinate?: number,
): readonly Pair[] {
  if (!result || request.outputType !== 'dense+sparse' || request.denseDimension !== denseDimension ||
      !Number.isSafeInteger(maxElements) || maxElements < 1 ||
      result.requestId !== request.requestId || result.outputType !== request.outputType ||
      result.configuredModel?.modelId !== request.configuredModelId ||
      result.configuredModel.versionOrRevision !== request.configuredModelVersionOrRevision ||
      result.observedResponseEnvelope !== 'HTTP_OUTPUT_WRAPPED' ||
      (result.providerModelEcho !== 'PROVIDER_MODEL_ECHO_VERIFIED' &&
       result.providerModelEcho !== 'PROVIDER_MODEL_ECHO_NOT_AVAILABLE') ||
      !Array.isArray(result.items) || result.items.length !== request.items.length ||
      inputIds.length !== request.items.length || new Set(inputIds).size !== inputIds.length ||
      (role === 'query' && inputIds.length !== 1)) invalidRepresentation();

  const roundDigest = hashIdentity(round);
  const pairs = new Map<number, Pair>();
  for (const item of result.items) {
    const index = item?.index;
    if (!Number.isSafeInteger(index) || index < 0 || index >= inputIds.length || pairs.has(index)) invalidRepresentation();
    const pair = {
      id: inputIds[index]!, role, roundDigest, requestId: request.requestId,
      inputDigest: hashIdentity(request.items[index]), index,
      dense: encodeDense(item.dense), sparse: encodeSparse(item, maxElements, maxCoordinate),
    };
    pairs.set(index, { ...pair, pairDigest: hashIdentity(pair) });
  }
  return inputIds.map((_, index) => pairs.get(index)!);
}

export type RankedRow = { readonly id: string; readonly score: number; readonly pairDigest: string };
export type BranchWindow = { readonly role: 'dense' | 'sparse'; readonly roundDigest: string; readonly rows: readonly RankedRow[] };

const rankSql = `
WITH paired AS MATERIALIZED (
  SELECT p.id, p.pair_digest, p.dense::vector(1024) AS dense, p.sparse::sparsevec(1000000000) AS sparse
  FROM jsonb_to_recordset($1::jsonb) AS p(id text, pair_digest text, dense text, sparse text)
), q AS MATERIALIZED (
  SELECT $2::vector(1024) AS dense, $3::sparsevec(1000000000) AS sparse
), dense_rank AS (
  SELECT 'dense'::text AS role, p.id, p.pair_digest, 1 - (p.dense <=> q.dense) AS score
  FROM paired p CROSS JOIN q ORDER BY score DESC, p.id COLLATE "C" LIMIT 3
), sparse_rank AS (
  SELECT 'sparse'::text AS role, p.id, p.pair_digest, -(p.sparse <#> q.sparse) AS score
  FROM paired p CROSS JOIN q ORDER BY score DESC, p.id COLLATE "C" LIMIT 3
)
SELECT ranked.role, ranked.id, ranked.pair_digest, ranked.score
FROM (SELECT * FROM dense_rank UNION ALL SELECT * FROM sparse_rank) ranked
ORDER BY ranked.role, ranked.score DESC, ranked.id COLLATE "C"`;

export async function rankVerifiedPairs(
  tx: PoolClient,
  round: RoundBinding,
  expectedIds: readonly string[],
  documents: readonly Pair[],
  query: Pair,
): Promise<readonly [BranchWindow, BranchWindow]> {
  const roundDigest = hashIdentity(round);
  const matches = (pair: Pair, role: Role, index: number, id: string) => {
    const { pairDigest, ...paired } = pair;
    return paired.roundDigest === roundDigest && paired.role === role && paired.index === index &&
      paired.id === id && hashIdentity(paired) === pairDigest;
  };
  if (documents.length !== expectedIds.length || new Set(expectedIds).size !== expectedIds.length ||
      !query || !matches(query, 'query', 0, 'query') ||
      documents.some((pair, index) => !matches(pair, 'document', index, expectedIds[index]!)) ||
      new Set(documents.map(pair => pair.requestId)).size !== 1 ||
      documents.some(pair => pair.requestId === query.requestId)) invalidRepresentation();
  const byId = new Map(documents.map(pair => [pair.id, pair.pairDigest]));
  const { rows } = await tx.query<{ role: 'dense' | 'sparse'; id: string; pair_digest: string; score: number }>(
    rankSql,
    [JSON.stringify(documents.map(({ id, dense, sparse, pairDigest }) => ({ id, dense, sparse, pair_digest: pairDigest }))), query.dense, query.sparse],
  );
  const denseRows: RankedRow[] = [];
  const sparseRows: RankedRow[] = [];
  for (const row of rows) {
    if ((row.role !== 'dense' && row.role !== 'sparse') || !byId.has(row.id) ||
        byId.get(row.id) !== row.pair_digest || !Number.isFinite(row.score)) invalidRepresentation();
    (row.role === 'dense' ? denseRows : sparseRows).push({ id: row.id, score: row.score, pairDigest: row.pair_digest });
  }
  if (denseRows.length !== Math.min(windowSize, documents.length) || sparseRows.length !== denseRows.length) invalidRepresentation();
  return [{ role: 'dense', roundDigest, rows: denseRows }, { role: 'sparse', roundDigest, rows: sparseRows }];
}
