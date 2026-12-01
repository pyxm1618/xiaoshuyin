import { createHash } from 'node:crypto';
import type { EmbeddingRuntimeConfig } from '../embedding/index.js';

export interface KnowledgeChunk {
  readonly pointer: string;
  readonly pointerHash: string;
  readonly chunkHash: string;
  readonly text: string;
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
      if (value.length > maxInputChars) throw new Error('INCOMPLETE_CORPUS: CHUNK_INPUT_TOO_LONG');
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
    throw new Error('INCOMPLETE_CORPUS: INVALID_CHUNK_INPUT_LIMIT');
  }
  visit(content, '');
  if (chunks.length === 0) throw new Error('INCOMPLETE_CORPUS: NO_TEXT_CHUNKS');
  return chunks;
}

export function normalizeDenseVector(vector: readonly number[], dimension: number): readonly number[] {
  if (!Number.isSafeInteger(dimension) || dimension < 1 || vector.length !== dimension) {
    throw new Error('INVALID_DENSE_VECTOR: DIMENSION');
  }

  return vector.map((coordinate) => {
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
