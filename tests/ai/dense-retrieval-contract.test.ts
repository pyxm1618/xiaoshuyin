import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { listExactSceneKnowledgeVersionIds } from '../../apps/server/api/src/ai/dense-retrieval/repository.js';
import { denseConfigFingerprint, deriveKnowledgeChunks, normalizeDenseVector } from '../../apps/server/api/src/ai/dense-retrieval/projection.js';

describe('Slice 24 projection identity', () => {
  it('orders object keys and array positions, escapes pointers and preserves each string byte', () => {
    const chunks = deriveKnowledgeChunks({ z: 'last', 'a/~': ['  汉字 ', ' ', true, 'first'] }, 32);
    expect(chunks.map(({ pointer, text }) => [pointer, text])).toEqual([
      ['/a~1~0/0', '  汉字 '],
      ['/a~1~0/3', 'first'],
      ['/z', 'last'],
    ]);
    for (const chunk of chunks) {
      expect(chunk.pointerHash).toBe(createHash('sha256').update(chunk.pointer).digest('hex'));
      expect(chunk.chunkHash).toBe(createHash('sha256').update(chunk.text).digest('hex'));
    }
  });

  it('rejects an empty projection or any required leaf above the input limit', () => {
    expect(() => deriveKnowledgeChunks({ blank: '  ' }, 3)).toThrow('INCOMPLETE_CORPUS');
    expect(() => deriveKnowledgeChunks({ valid: 'a', invalid: 'abcd' }, 3)).toThrow('INCOMPLETE_CORPUS');
  });

  it('binds compatible document/query configurations without credentials or operational limits', () => {
    const common = {
      endpointUrl: 'https://provider.example/embeddings',
      modelId: 'technical-model',
      modelVersionOrRevision: 'configured-revision',
      denseDimension: 32,
      denseOutputParam: 'dense',
    };
    const document = { ...common, textType: 'document', maxBatchSize: 2, apiKey: 'fixture-one' };
    const query = { ...common, textType: 'query', maxBatchSize: 5, apiKey: 'fixture-two' };
    expect(denseConfigFingerprint(document)).toEqual(denseConfigFingerprint(query));
    expect(denseConfigFingerprint(query)).toMatch(/^[0-9a-f]{64}$/);
    expect(denseConfigFingerprint({ ...common, denseDimension: 64 })).not.toEqual(denseConfigFingerprint(query));
    expect(denseConfigFingerprint({ ...common, modelVersionOrRevision: 'next' })).not.toEqual(denseConfigFingerprint(query));
  });

  it('normalizes float32 coordinates and rejects nonfinite results or wrong dimensions', () => {
    expect(normalizeDenseVector([0.1, -0], 2)).toEqual([Math.fround(0.1), 0]);
    for (const vector of [[1], [1, Infinity], [1, 1e100], [1, NaN]]) {
      expect(() => normalizeDenseVector(vector, 2)).toThrow('INVALID_DENSE_VECTOR');
    }
  });
});

describe('Slice 24 exact Scene lookup', () => {
  const ref = {
    knowledgeId: 'a0000000-0000-4000-8000-000000000001', semanticVersion: '1.0.0',
    contentHash: 'a'.repeat(64), sourceSetHash: 'b'.repeat(64),
  };

  it('rejects contradictory exact refs for one identity before accessing storage', async () => {
    const tx = { query: vi.fn() };
    await expect(listExactSceneKnowledgeVersionIds(tx, [
      ref, { ...ref, knowledgeId: ref.knowledgeId.toUpperCase(), sourceSetHash: 'c'.repeat(64) },
    ])).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
    expect(tx.query).not.toHaveBeenCalled();
  });

  it('keeps a confirmed empty Scene binding empty without accessing storage', async () => {
    const tx = { query: vi.fn() };
    await expect(listExactSceneKnowledgeVersionIds(tx, [])).resolves.toEqual([]);
    expect(tx.query).not.toHaveBeenCalled();
  });
});
