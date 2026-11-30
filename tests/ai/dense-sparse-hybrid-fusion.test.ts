import { describe, expect, it } from 'vitest';
import { fuseDenseSparseWindows, type FusionInput } from '../helpers/dense-sparse-hybrid-fusion-reference.js';

type Ranked = readonly [id: string, score: number];
const identity = { attempt: 'attempt-1', queryDigest: 'query-1', admittedSet: 'set-1', configuration: 'pair-1' };
const source = (id: string) => ({
  chunk: `chunk-${id}`, version: 'v1', contentHash: `content-${id}`, sourceSetHash: `source-${id}`,
});

function input(ids: string[], dense: Ranked[], sparse: Ranked[]): FusionInput {
  const rows = (window: Ranked[]) => window.map(([id, score]) => ({ id, score, source: source(id) }));
  return {
    identity,
    admitted: new Map(ids.map((id) => [id, source(id)])),
    dense: { branch: 'dense', status: 'COMPLETE', identity, rows: rows(dense) },
    sparse: { branch: 'sparse', status: 'COMPLETE', identity, rows: rows(sparse) },
  };
}

function oracle(dense: Ranked[], sparse: Ranked[]) {
  const fromWindow = (id: string, window: Ranked[]) => {
    const match = window.find(([candidate]) => candidate === id);
    if (!match) return 0;
    const scores = window.map(([, score]) => score / 2);
    const low = Math.min(...scores);
    const high = Math.max(...scores);
    return high === low ? 1 : (match[1] / 2 - low) / (high - low);
  };
  const ids = [...new Set([...dense, ...sparse].map(([id]) => id))];
  const ranked = ids.map((id) => ({ id, score: (fromWindow(id, dense) + fromWindow(id, sparse)) / 2 }));
  ranked.sort((a, b) => b.score - a.score || Buffer.compare(Buffer.from(a.id), Buffer.from(b.id)));
  return ranked.slice(0, 4);
}

describe('T2603 Candidate A fusion reference', () => {
  it.each([
    {
      name: 'partial overlap with a candidate outside both windows',
      ids: ['A', 'B', 'C', 'D', 'E'],
      dense: [['A', 1], ['B', 0.5], ['C', 0]],
      sparse: [['A', 6], ['D', 3], ['B', 0]],
      expected: [['A', 1], ['B', 0.25], ['D', 0.25], ['C', 0]],
    },
    {
      name: 'five unique candidates with a tie across the four-item cap',
      ids: ['A', 'B', 'C', 'D', 'E'],
      dense: [['A', 2], ['B', 2], ['C', 2]],
      sparse: [['A', 4], ['D', 4], ['E', 4]],
      expected: [['A', 1], ['B', 0.5], ['C', 0.5], ['D', 0.5]],
    },
    {
      name: 'negative scores and single-item windows',
      ids: ['A'], dense: [['A', -1]], sparse: [['A', -3]], expected: [['A', 1]],
    },
    {
      name: 'UTF-8 ordering of equal scores and a finite range that overflows subtraction',
      ids: ['A', '\uE000', '\u{10000}'],
      dense: [['A', Number.MAX_VALUE], ['\uE000', 0], ['\u{10000}', -Number.MAX_VALUE]],
      sparse: [['A', -2], ['\uE000', -2], ['\u{10000}', -2]],
      expected: [['A', 1], ['\uE000', 0.75], ['\u{10000}', 0.5]],
    },
  ] satisfies Array<{ name: string; ids: string[]; dense: Ranked[]; sparse: Ranked[]; expected: Ranked[] }>)(
    'matches the independent oracle for $name', ({ ids, dense, sparse, expected }) => {
      const handCalculated = expected.map(([id, score]) => ({ id, score }));
      expect(oracle(dense, sparse)).toEqual(handCalculated);
      expect(fuseDenseSparseWindows(input(ids, dense, sparse))).toEqual({
        kind: 'OK', candidates: oracle(dense, sparse),
      });
    },
  );

  it('uses UTF-8 byte order to resolve exact ties in branches and fused output', () => {
    const first = '\uE000';
    const second = '\u{10000}';
    const tied: Ranked[] = [[first, -1], [second, -1]];
    expect(fuseDenseSparseWindows(input([second, first], tied, tied))).toEqual({
      kind: 'OK', candidates: [{ id: first, score: 1 }, { id: second, score: 1 }],
    });
    expect(fuseDenseSparseWindows(input([first, second], [...tied].reverse(), tied))).toEqual({ kind: 'ORDER' });
  });

  it('accepts an empty set only with two matching completed empty branches', () => {
    const empty = input([], [], []);
    expect(fuseDenseSparseWindows(empty)).toEqual({ kind: 'OK', candidates: [] });
    expect(fuseDenseSparseWindows({ ...empty, dense: undefined })).toEqual({ kind: 'INCOMPLETE' });
    expect(fuseDenseSparseWindows({ ...empty, sparse: { ...empty.sparse!, status: 'FAILED' } }))
      .toEqual({ kind: 'INCOMPLETE' });
    expect(fuseDenseSparseWindows(input([], [['A', 1]], []))).toEqual({ kind: 'COVERAGE' });
  });

  const valid = () => input(['A', 'B', 'C', 'D'], [['A', 2], ['B', 1], ['C', 0]], [['D', 1], ['A', 0], ['B', -1]]);

  it('rejects drift in every round identity field and duplicate branch labels', () => {
    for (const field of Object.keys(identity) as Array<keyof typeof identity>) {
      const value = valid();
      expect(fuseDenseSparseWindows({
        ...value, sparse: { ...value.sparse!, identity: { ...identity, [field]: 'previous' } },
      })).toEqual({ kind: 'IDENTITY' });
    }
    const value = valid();
    expect(fuseDenseSparseWindows({ ...value, sparse: { ...value.sparse!, branch: 'dense' } }))
      .toEqual({ kind: 'IDENTITY' });
  });

  it('rejects an incomplete, oversized or failed branch for a nonempty set', () => {
    const value = valid();
    const sparse = value.sparse!;
    for (const rows of [[], sparse.rows.slice(0, 2), [...sparse.rows, sparse.rows[0]!]]) {
      expect(fuseDenseSparseWindows({ ...value, sparse: { ...sparse, rows } })).toEqual({ kind: 'COVERAGE' });
    }
    expect(fuseDenseSparseWindows({ ...value, sparse: undefined })).toEqual({ kind: 'INCOMPLETE' });
    expect(fuseDenseSparseWindows({ ...value, sparse: { ...sparse, status: 'FAILED' } }))
      .toEqual({ kind: 'INCOMPLETE' });
  });

  it('rejects unknown members, duplicates, and any source drift even for a shared ID', () => {
    const value = valid();
    const sparse = value.sparse!;
    const [first, shared, last] = sparse.rows;
    for (const replacement of [
      { ...shared!, id: 'OUTSIDE' }, { ...shared!, id: first!.id },
      ...Object.keys(shared!.source).map((field) => ({
        ...shared!, source: { ...shared!.source, [field]: 'wrong' },
      })),
    ]) {
      expect(fuseDenseSparseWindows({ ...value, sparse: { ...sparse, rows: [first!, replacement, last!] } }))
        .toEqual({ kind: 'CANDIDATE' });
    }
  });

  it('rejects non-finite scores and either unsorted branch', () => {
    const value = valid();
    for (const branch of ['dense', 'sparse'] as const) {
      const window = value[branch]!;
      for (const score of [NaN, Infinity, -Infinity]) {
        const rows = [{ ...window.rows[0]!, score }, ...window.rows.slice(1)];
        expect(fuseDenseSparseWindows({ ...value, [branch]: { ...window, rows } })).toEqual({ kind: 'SCORE' });
      }
      expect(fuseDenseSparseWindows({ ...value, [branch]: { ...window, rows: [...window.rows].reverse() } }))
        .toEqual({ kind: 'ORDER' });
    }
  });
});
