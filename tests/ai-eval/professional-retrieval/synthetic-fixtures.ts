const primary = { knowledgeId: "synthetic-primary", version: "synthetic-v1" } as const;
const supporting = { knowledgeId: "synthetic-supporting", version: "synthetic-v1" } as const;
const irrelevant = { knowledgeId: "synthetic-irrelevant", version: "synthetic-v1" } as const;
const wrongVersion = { ...primary, version: "synthetic-v2" } as const;

export const handWorkedRanking = {
  caseId: "synthetic-hand-worked-ranking",
  dimensions: ["terminology", "negation-exclusion"],
  judgedCorpus: [primary, supporting, irrelevant],
  positives: [{ ...primary, grade: 2 }, { ...supporting, grade: 1 }],
  pre: [
    { ...irrelevant, chunkId: "synthetic-x1", rank: 1, score: 0.9 },
    { ...primary, chunkId: "synthetic-p1", rank: 2, score: 0.8 },
    { ...primary, chunkId: "synthetic-p2", rank: 3, score: 0.7 },
    { ...supporting, chunkId: "synthetic-s1", rank: 4, score: 0.6 },
  ],
  final: [
    { ...supporting, chunkId: "synthetic-s1", rank: 1, score: 0.9 },
    { ...primary, chunkId: "synthetic-p1", rank: 2, score: 0.8 },
  ],
} as const;

// Pre projects to [X, P, S]. Final is [S, P]. The discounts at ranks 1 and 2
// are 1 and 1/log2(3), and the ideal gains at those positions are 3 and 1.
export const handWorkedExpected = {
  pre: {
    1: { recall: 0, ndcg: 0, reciprocalRank: 0, nativeReciprocalRank: 0.5 },
    2: { recall: 0.5, ndcg: 0.52129602861432, reciprocalRank: 0.5, nativeReciprocalRank: 0.5 },
  },
  final: {
    1: { recall: 0.5, ndcg: 0.3333333333333333, reciprocalRank: 1, nativeReciprocalRank: 1 },
    2: { recall: 1, ndcg: 0.7967075809905066, reciprocalRank: 1, nativeReciprocalRank: 1 },
  },
} as const;

export const exactVersionTiedRanking = {
  caseId: "synthetic-exact-version-tied-ranking",
  dimensions: ["negation-exclusion"],
  judgedCorpus: [primary, wrongVersion],
  positives: [{ ...primary, grade: 2 }],
  pre: [
    { ...wrongVersion, chunkId: "synthetic-tie-z", rank: 1, score: 0.5 },
    { ...wrongVersion, chunkId: "synthetic-tie-y", rank: 2, score: 0.5 },
    { ...primary, chunkId: "synthetic-tie-a", rank: 3, score: 0.5 },
  ],
  final: [
    { ...wrongVersion, chunkId: "synthetic-tie-z", rank: 1, score: 0.5 },
    { ...wrongVersion, chunkId: "synthetic-tie-y", rank: 2, score: 0.5 },
  ],
} as const;
