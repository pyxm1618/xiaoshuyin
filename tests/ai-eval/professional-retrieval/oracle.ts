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
