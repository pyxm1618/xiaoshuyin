import { HybridRetrievalError, windowSize, type BranchWindow } from './representation.js';

const fusionLimit = 4;

export function fuseDenseSparseWindows(
  roundDigest: string,
  admittedIds: readonly string[],
  dense: BranchWindow,
  sparse: BranchWindow,
): readonly string[] {
  const admitted = new Set(admittedIds);
  const count = Math.min(windowSize, admitted.size);
  if (admitted.size !== admittedIds.length || dense.role !== 'dense' || sparse.role !== 'sparse') invalidWindows();

  const pairs = new Map<string, string>();
  const scores = new Map<string, number>();
  for (const branch of [dense, sparse]) {
    if (branch.roundDigest !== roundDigest || branch.rows.length !== count) invalidWindows();
    const seen = new Set<string>();
    const high = branch.rows[0]?.score ?? 0;
    const low = branch.rows.at(-1)?.score ?? 0;
    const range = high - low;
    if (!Number.isFinite(range)) invalidWindows();
    for (const [index, row] of branch.rows.entries()) {
      const previous = branch.rows[index - 1];
      if (!admitted.has(row.id) || seen.has(row.id) || !Number.isFinite(row.score) || !row.pairDigest ||
          (previous && (previous.score < row.score || (previous.score === row.score && previous.id >= row.id))) ||
          (pairs.has(row.id) && pairs.get(row.id) !== row.pairDigest)) invalidWindows();
      seen.add(row.id);
      pairs.set(row.id, row.pairDigest);
      scores.set(row.id, (scores.get(row.id) ?? 0) + 0.5 * (range === 0 ? 1 : (row.score - low) / range));
    }
  }

  return [...scores].sort(([leftId, left], [rightId, right]) =>
    right - left || (leftId < rightId ? -1 : 1)).slice(0, fusionLimit).map(([id]) => id);
}

function invalidWindows(): never {
  throw new HybridRetrievalError('CONFLICT', 'INVALID_PAIRED_WINDOWS');
}
