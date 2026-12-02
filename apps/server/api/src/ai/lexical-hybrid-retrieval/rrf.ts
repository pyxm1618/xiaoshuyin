const WINDOW = 20;
const RRF_CONSTANT = 60;

type RankedChunk = { chunkId: string; identityDigest: string; rank: number };
type Ranking = { attemptId: string; entries: readonly RankedChunk[] };
type FusedChunk = Omit<RankedChunk, 'rank'> & { denseRank: number | null; lexicalRank: number | null };

function contribution(rank: number | null) {
  return rank === null ? { numerator: 0, denominator: 1 } : { numerator: 1, denominator: RRF_CONSTANT + rank };
}

export function fuseRankings(dense: Ranking, lexical: Ranking): (FusedChunk & { score: number })[] {
  if (!dense.attemptId.trim() || dense.attemptId !== lexical.attemptId) {
    throw new Error('RRF requires matching nonblank attempt bindings');
  }
  const candidates = new Map<string, FusedChunk>();
  for (const [ranking, rankField] of [[dense, 'denseRank'], [lexical, 'lexicalRank']] as const) {
    if (ranking.entries.length > WINDOW) throw new Error('RRF input exceeds the branch window');
    for (const [index, { chunkId, identityDigest, rank }] of ranking.entries.entries()) {
      if (!chunkId.trim() || !identityDigest.trim() || rank !== index + 1) {
        throw new Error('RRF branch contains an invalid identity or rank');
      }
      const candidate = candidates.get(chunkId) ?? { chunkId, identityDigest, denseRank: null, lexicalRank: null };
      if (candidate[rankField] !== null) throw new Error('RRF branch contains a duplicate chunk');
      if (candidate.identityDigest !== identityDigest) throw new Error('RRF chunk identities conflict across branches');
      candidate[rankField] = rank;
      candidates.set(chunkId, candidate);
    }
  }
  return Array.from(candidates.values(), (chunk) => {
    const densePart = contribution(chunk.denseRank);
    const lexicalPart = contribution(chunk.lexicalRank);
    return {
      chunk,
      numerator: densePart.numerator * lexicalPart.denominator + lexicalPart.numerator * densePart.denominator,
      denominator: densePart.denominator * lexicalPart.denominator,
      score: densePart.numerator / densePart.denominator + lexicalPart.numerator / lexicalPart.denominator,
    };
  }).sort((left, right) =>
    right.numerator * left.denominator - left.numerator * right.denominator ||
    Buffer.compare(Buffer.from(left.chunk.chunkId), Buffer.from(right.chunk.chunkId)),
  ).slice(0, WINDOW).map(({ chunk, score }) => ({ ...chunk, score }));
}
