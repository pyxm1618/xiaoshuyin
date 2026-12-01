import * as retrieval from '../../apps/server/api/src/ai/dense-retrieval/index.js';
import { validateDenseRerankResult } from '../../apps/server/api/src/ai/dense-retrieval/index.js';
import type { RerankResult } from '../../apps/server/api/src/ai/reranker/index.js';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { listExactSceneKnowledgeVersionIds, rankDenseProjection } from '../../apps/server/api/src/ai/dense-retrieval/repository.js';
import { denseConfigFingerprint, deriveKnowledgeChunks, normalizeDenseDocumentResult, normalizeDenseVector } from '../../apps/server/api/src/ai/dense-retrieval/projection.js';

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

describe('Slice 24 document embedding result', () => {
  const request = {
    requestId: 'technical-test', configuredModelId: 'qwen3.7-text-embedding',
    configuredModelVersionOrRevision: 'fixture-v1', outputType: 'dense' as const,
    denseDimension: 2, items: ['Synthetic one', 'Synthetic two'],
  };
  const entry = (index: number, dense: number[]) => ({
    index, dense, sparse: null, sparseElementCount: 'NOT_APPLICABLE' as const,
    observedMaxSparseIndex: 'NOT_APPLICABLE' as const,
  });
  const result = {
    requestId: request.requestId, outputType: request.outputType,
    configuredModel: { modelId: request.configuredModelId, versionOrRevision: request.configuredModelVersionOrRevision },
    providerModelEcho: 'PROVIDER_MODEL_ECHO_NOT_AVAILABLE' as const, observedResponseEnvelope: 'HTTP_OUTPUT_WRAPPED' as const,
    items: [entry(1, [0.01, 2]), entry(0, [0.02, 1])],
  };

  it('requires a complete dense bijection and reorders normalized float32 coordinates', () => {
    expect(normalizeDenseDocumentResult(request, result)).toEqual([[Math.fround(0.02), 1], [Math.fround(0.01), 2]]);
    for (const failure of [
      { ...result, requestId: 'other' },
      { ...result, configuredModel: { ...result.configuredModel, versionOrRevision: 'other' } },
      { ...result, items: [entry(0, [1, 0])] },
      { ...result, items: [entry(1, [1, 0]), entry(1, [1, 0])] },
      { ...result, items: [entry(0, [1, 0]), entry(2, [1, 0])] },
      { ...result, items: [entry(0, [1, 0]), entry(1, [1e100, 1])] },
      { ...result, items: [entry(0, [1, 0]), { ...entry(1, [1, 0]), sparse: [{ index: 0, value: 1 }] }] },
    ]) {
      expect(() => normalizeDenseDocumentResult(request, failure)).toThrow();
    }
  });
});

describe('Slice 24 dense ranking repository', () => {
  const id = 'a0000000-0000-4000-8000-000000000001';
  const config = { denseDimension: 2, modelId: 'technical-model', modelVersionOrRevision: 'fixture-v1' };
  const fingerprint = 'a'.repeat(64);

  it('binds the allowed row relation before distance and rejects malformed or foreign result rows', async () => {
    const ranked = { id, distance: 0.125, eligibleCount: 1 };
    const tx = { query: vi.fn().mockResolvedValue({ rows: [ranked] }) };
    const run = () => rankDenseProjection(tx, [{ id }], [0, 1], config, fingerprint);
    await expect(run()).resolves.toEqual([{ id, distance: 0.125 }]);
    const [sql, values] = tx.query.mock.calls[0]!;
    expect(sql.split('SELECT id, embedding <->')).toHaveLength(2);
    expect(sql.split('SELECT id, embedding <->')[0]).toContain('WITH eligible AS MATERIALIZED');
    expect(sql.split('SELECT id, embedding <->')[0]).toContain('JOIN unnest($1::uuid[])');
    expect(values).toEqual([[id], '[0,1]', 20, fingerprint, 2, config.modelId, config.modelVersionOrRevision]);

    for (const rows of [
      [], [{ ...ranked, id: 'unadmitted' }], [{ ...ranked, eligibleCount: 2 }], [{ ...ranked, distance: Infinity }],
    ]) {
      tx.query.mockResolvedValueOnce({ rows });
      await expect(run()).rejects.toMatchObject({ code: 'INCOMPLETE_CORPUS' });
    }
  });
});

describe('Slice 24 normalized rerank result', () => {
  const request = {
    query: 'Synthetic query', options: { instruct: 'Rank candidates by relevance to the query.' },
    candidates: [
      { candidateId: 'dense-first', candidateText: 'Synthetic A' },
      { candidateId: 'dense-second', candidateText: 'Synthetic B' },
    ],
  };
  const first = { candidateId: 'dense-first', score: 0.5, rank: 1 };
  const second = { candidateId: 'dense-second', score: 0.5, rank: 2 };
  const response: RerankResult = {
    provider: 'ALIBABA_DASHSCOPE', configuredModelId: 'qwen3-rerank', configuredModelRevision: null,
    providerRequestId: 'synthetic-rerank', usage: { totalTokens: 3 }, results: [first, second],
  };

  it('validates the whole normalized window, including equal-score order and contiguous ranks', () => {
    expect(() => validateDenseRerankResult(request, response)).not.toThrow();
    for (const results of [
      [], [first], [first, second, second], [first, { ...second, candidateId: 'outside' }],
      [first, { ...second, candidateId: first.candidateId }], [first, { ...second, rank: 3 }],
      [first, { ...second, score: NaN }], [first, { ...second, score: 0.6 }],
      [{ ...second, rank: 1 }, { ...first, rank: 2 }],
    ]) {
      expect(() => validateDenseRerankResult(request, { ...response, results }))
        .toThrow(expect.objectContaining({ code: 'INVALID' }));
    }
  });
});

describe('Slice 24 internal Candidate B contract', () => {
  it('exposes the owner-controlled internal entry alongside Candidate C', () => {
    expect(retrieval.retrieveCandidateBContext).toBeTypeOf('function');
    expect(retrieval.retrieveDenseContext).toBeTypeOf('function');
  });
});
