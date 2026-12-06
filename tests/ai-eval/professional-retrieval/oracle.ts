type ReferenceIdentity = Readonly<{ knowledgeId: string; version: string }>;
type ReferenceChunk = ReferenceIdentity & Readonly<{ chunkId: string; rank: number; score: number }>;
type ReferencePositive = ReferenceIdentity & Readonly<{ grade: 1 | 2 }>;

function sameVersion(left: ReferenceIdentity, right: ReferenceIdentity): boolean {
  return left.knowledgeId === right.knowledgeId && left.version === right.version;
}

// The oracle assumes validated, ordered observations with resolved positive judgments.
export function referenceMetrics(
  raw: readonly ReferenceChunk[],
  positives: readonly ReferencePositive[],
  k: 1 | 2,
): { recall: number; ndcg: number; reciprocalRank: number; nativeReciprocalRank: number } {
  if (positives.length === 0) {
    throw new RangeError("Reference ranking metrics require at least one positive judgment");
  }

  let ordinal = 0;
  let firstRelevantOrdinal = 0;
  let hits = 0;
  let discountedGain = 0;
  for (const [position, chunk] of raw.entries()) {
    if (raw.findIndex(previous => sameVersion(previous, chunk)) !== position) continue;

    ordinal += 1;
    const positive = positives.find(judgment => sameVersion(judgment, chunk));
    if (!positive) continue;
    if (firstRelevantOrdinal === 0) firstRelevantOrdinal = ordinal;
    if (ordinal > k) break;

    hits += 1;
    const gain = positive.grade === 2 ? 3 : 1;
    discountedGain += ordinal === 1 ? gain : gain / Math.log2(3);
  }

  // With K at most two, the ideal gains can be read directly from the grade counts.
  const primaryCount = positives.filter(judgment => judgment.grade === 2).length;
  let idealGain = primaryCount > 0 ? 3 : 1;
  if (k === 2 && positives.length > 1) {
    idealGain += (primaryCount > 1 ? 3 : 1) / Math.log2(3);
  }

  const nativeReciprocalRank = firstRelevantOrdinal === 0 ? 0 : 1 / firstRelevantOrdinal;
  return {
    recall: hits / positives.length,
    ndcg: discountedGain / idealGain,
    reciprocalRank: firstRelevantOrdinal <= k ? nativeReciprocalRank : 0,
    nativeReciprocalRank,
  };
}

type NativeRank = Readonly<{ id: string; score: number }>;

export function referenceHybridFusion(
  route: 'A' | 'B', dense: readonly NativeRank[], other: readonly NativeRank[], cap: number,
) {
  const ids = new Set([...dense, ...other].map(row => row.id));
  const branches = [dense, other].map(rows => {
    const low = rows.at(-1)?.score ?? 0;
    const span = (rows[0]?.score ?? 0) - low;
    return new Map(rows.map(({ id, score }, index) => [id, {
      weight: span === 0 ? 0.5 : (score - low) / span * 0.5,
      denominator: 61 + index,
    }]));
  });
  return [...ids].map(id => {
    const [left, right] = branches.map(branch => branch.get(id));
    const a = left?.denominator ?? 1;
    const b = right?.denominator ?? 1;
    return {
      id,
      score: route === 'A' ? (left?.weight ?? 0) + (right?.weight ?? 0)
        : (left ? 1 / a : 0) + (right ? 1 / b : 0),
      numerator: (left ? b : 0) + (right ? a : 0),
      denominator: a * b,
    };
  }).sort((left, right) => (route === 'A' ? right.score - left.score
    : right.numerator * left.denominator - left.numerator * right.denominator)
    || Buffer.compare(Buffer.from(left.id), Buffer.from(right.id)))
    .slice(0, cap).map(({ id, score }) => ({ id, score }));
}
