import { createHash } from 'node:crypto';
import type { EmbeddingRequest, EmbeddingResult, EmbeddingRuntimeConfig } from '../embedding/index.js';

export interface KnowledgeChunk {
  readonly pointer: string;
  readonly pointerHash: string;
  readonly chunkHash: string;
  readonly text: string;
}

function incompleteCorpus(reason: string): never {
  throw Object.assign(new Error(reason), { code: 'INCOMPLETE_CORPUS' });
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function deriveKnowledgeChunks(
  content: Readonly<Record<string, unknown>>,
  maxInputChars: number,
): readonly KnowledgeChunk[] {
  const chunks: KnowledgeChunk[] = [];

  function visit(value: unknown, pointer: string): void {
    if (typeof value === 'string') {
      if (value.trim().length === 0) return;
      if (value.length > maxInputChars) incompleteCorpus('CHUNK_INPUT_TOO_LONG');
      chunks.push({ pointer, pointerHash: sha256(pointer), chunkHash: sha256(value), text: value });
    } else if (Array.isArray(value)) {
      value.forEach((item, index) => visit(item, `${pointer}/${index}`));
    } else if (value !== null && typeof value === 'object') {
      const record = value as Readonly<Record<string, unknown>>;
      for (const key of Object.keys(record).sort()) {
        const segment = key.replaceAll('~', '~0').replaceAll('/', '~1');
        visit(record[key], `${pointer}/${segment}`);
      }
    }
  }

  if (!Number.isSafeInteger(maxInputChars) || maxInputChars < 1) {
    incompleteCorpus('INVALID_CHUNK_INPUT_LIMIT');
  }
  visit(content, '');
  if (chunks.length === 0) incompleteCorpus('NO_TEXT_CHUNKS');
  return chunks;
}

export function normalizeDenseVector(vector: readonly number[], dimension: number): readonly number[] {
  if (!Number.isSafeInteger(dimension) || dimension < 1 || vector.length !== dimension) {
    throw new Error('INVALID_DENSE_VECTOR: DIMENSION');
  }

  return Array.from(vector, (coordinate) => {
    if (typeof coordinate !== 'number') throw new Error('INVALID_DENSE_VECTOR: NONFINITE_COORDINATE');
    const rounded = Math.fround(coordinate);
    if (!Number.isFinite(rounded)) throw new Error('INVALID_DENSE_VECTOR: NONFINITE_COORDINATE');
    return rounded === 0 ? 0 : rounded;
  });
}

export function denseConfigFingerprint(config: Pick<
  EmbeddingRuntimeConfig,
  'endpointUrl' | 'modelId' | 'modelVersionOrRevision' | 'denseDimension' | 'denseOutputParam'
>): string {
  return sha256(JSON.stringify({
    capability: '020',
    endpointUrl: config.endpointUrl,
    modelId: config.modelId,
    modelVersionOrRevision: config.modelVersionOrRevision,
    denseDimension: config.denseDimension,
    denseOutputParam: config.denseOutputParam ?? null,
    outputType: 'dense',
  }));
}

export function normalizeDenseDocumentResult(
  request: EmbeddingRequest,
  result: Pick<EmbeddingResult,
    'requestId' | 'outputType' | 'configuredModel' | 'providerModelEcho' | 'observedResponseEnvelope' | 'items'>,
): readonly (readonly number[])[] {
  if (request.outputType !== 'dense' || result.requestId !== request.requestId || result.outputType !== 'dense' ||
      result.configuredModel.modelId !== request.configuredModelId ||
      result.configuredModel.versionOrRevision !== request.configuredModelVersionOrRevision ||
      result.observedResponseEnvelope !== 'HTTP_OUTPUT_WRAPPED' ||
      (result.providerModelEcho !== 'PROVIDER_MODEL_ECHO_VERIFIED' &&
       result.providerModelEcho !== 'PROVIDER_MODEL_ECHO_NOT_AVAILABLE') ||
      result.items.length !== request.items.length) {
    throw new Error('INVALID_DENSE_DOCUMENT_RESULT');
  }
  const vectors = new Map<number, readonly number[]>();
  for (const item of result.items) {
    if (!Number.isInteger(item.index) || item.index < 0 || item.index >= request.items.length ||
        vectors.has(item.index) || item.sparse !== null || item.sparseElementCount !== 'NOT_APPLICABLE' ||
        item.observedMaxSparseIndex !== 'NOT_APPLICABLE') {
      throw new Error('INVALID_DENSE_DOCUMENT_RESULT');
    }
    vectors.set(item.index, normalizeDenseVector(item.dense, request.denseDimension));
  }
  return request.items.map((_, index) => vectors.get(index)!);
}
