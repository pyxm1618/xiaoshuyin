import { expect, it } from 'vitest';
import { fuseRankings } from '../../apps/server/api/src/ai/lexical-hybrid-retrieval/rrf.js';

const ranking = (...ids: string[]) => ({
  attemptId: 'same-attempt',
  entries: Object.freeze(ids.map((chunkId, index) =>
    Object.freeze({ chunkId, identityDigest: 'identity:' + chunkId, rank: index + 1 }),
  )),
});

it('combines matching identities and retains both source ranks and contributions', () => {
  const dense = Object.freeze(ranking('dense', 'both'));
  const lexical = Object.freeze(ranking('both', 'lexical'));
  expect(fuseRankings(dense, lexical)).toEqual([
    { chunkId: 'both', identityDigest: 'identity:both', denseRank: 2, lexicalRank: 1, score: 1 / 62 + 1 / 61 },
    { chunkId: 'dense', identityDigest: 'identity:dense', denseRank: 1, lexicalRank: null, score: 1 / 61 },
    { chunkId: 'lexical', identityDigest: 'identity:lexical', denseRank: null, lexicalRank: 2, score: 1 / 62 },
  ]);
  expect(fuseRankings(dense, ranking()).map(({ chunkId }) => chunkId)).toEqual(['dense', 'both']);
  expect(fuseRankings(ranking(), ranking())).toEqual([]);
});

it('breaks mathematically exact ties by UTF-8 bytes', () => {
  expect(fuseRankings(ranking('𐀀', 'Ｚ'), ranking('Ｚ', '𐀀')).map(({ chunkId }) => chunkId))
    .toEqual(['Ｚ', '𐀀']);
});

it('merges both windows before truncating the result to twenty', () => {
  const dense = ranking(...Array.from({ length: 20 }, (_, i) => 'd' + i));
  const lexical = ranking(...Array.from({ length: 19 }, (_, i) => 'l' + i), 'd19');
  const expected = ['d19', ...Array.from({ length: 10 }, (_, i) => ['d' + i, 'l' + i]).flat()].slice(0, 20);
  expect(fuseRankings(dense, lexical).map(({ chunkId }) => chunkId)).toEqual(expected);
});

it('rejects invalid ranks, identities and attempt bindings', () => {
  const valid = ranking('a');
  const entry = valid.entries[0]!;
  for (const invalid of [
    { ...valid, attemptId: ' ' },
    { ...valid, attemptId: 'different' },
    ranking('a', 'a'),
    ranking(' '),
    ranking(...Array.from({ length: 21 }, (_, i) => String(i))),
    { ...valid, entries: [{ ...entry, rank: 0 }] },
    { ...valid, entries: [entry, { ...entry, chunkId: 'b', rank: 3 }] },
    { ...valid, entries: [...ranking('a', 'b').entries].reverse() },
    { ...valid, entries: [{ ...entry, identityDigest: ' ' }] },
    { ...valid, entries: [{ ...entry, identityDigest: 'other-version' }] },
  ]) {
    expect(() => fuseRankings(valid, invalid)).toThrow();
  }
});
