type Identity = Readonly<{ knowledgeId: string; version: string }>;
type JudgedIdentity = Identity & Readonly<{ provenance?: string }>;
export type RawChunk = JudgedIdentity & Readonly<{ chunkId: string; rank: number; score: number }>;
type PositiveJudgment = Identity & Readonly<{ grade: 1 | 2 }>;

export type CaseLabels = Readonly<{ caseId: string; dimensions: readonly string[] }> & (
  | Readonly<{ kind: 'POSITIVE'; judgedCorpus: readonly JudgedIdentity[]; positives: readonly PositiveJudgment[] }>
  | Readonly<{ kind: 'EXPECTED_EMPTY'; judgedCorpus: readonly JudgedIdentity[]; positives?: readonly [] }>
  | Readonly<{ kind: 'UNKNOWN' }>
);

type Stage = 'PRE' | 'FINAL';
type CommonCutoff = 1 | 2;
export type MetricCutoff = CommonCutoff | 5 | 20;
type EmptySource = 'EMPTY_ADMITTED_SET' | 'EMPTY_ROUTE_RESULT';
type UnavailableReason = 'MISSING_WINDOW' | 'DENIED' | 'ERROR' | 'UNKNOWN_WINDOW';

export type StageWindow = Readonly<{ stage: Stage }> & (
  | Readonly<{
      status: 'OBSERVED';
      attemptId: string;
      rawCap: number;
      complete: boolean;
      chunks: readonly RawChunk[];
      eligibleCoverage: 'VERIFIED' | 'UNRESOLVED' | 'VIOLATION';
      emptySource?: EmptySource;
    }>
  | Readonly<{ status: 'UNAVAILABLE'; attemptId?: string; reason: UnavailableReason }>
);

type InvalidRawReason = 'INVALID_CHUNK_ID' | 'DUPLICATE_CHUNK_ID' | 'INVALID_RANK'
  | 'NON_FINITE_SCORE' | 'UNKNOWN_IDENTITY' | 'CONFLICTING_PROVENANCE';

type ProjectedChunk = Readonly<{ raw: RawChunk; projectedRank: number }>;
type RawChunkLineage = Pick<RawChunk, 'chunkId' | 'knowledgeId' | 'version' | 'rank'>
  & Readonly<{ provenance: string | undefined }>;
type Projection =
  | Readonly<{ status: 'VALID'; projected: readonly ProjectedChunk[] }>
  | Readonly<{ status: 'INVALID_RAW'; rank: number; reason: InvalidRawReason }>;

type Quality = Readonly<{ recall: number; ndcg: number; reciprocalRank: number }>;
type EmptyOutcome = 'VERIFIED_CORRECT' | 'OBSERVED_INCORRECT' | 'UNRESOLVED';
type WindowFailure = UnavailableReason | 'INCOMPLETE_WINDOW' | 'UNSUPPORTED_CAP'
  | 'INVALID_WINDOW' | 'GATE_VIOLATION' | 'UNRESOLVED_COVERAGE' | 'INVALID_RAW';

type StageScore = Readonly<{
  caseId: string;
  labelBinding: string;
  stage: Stage;
  cutoff: MetricCutoff;
  attemptId: string | undefined;
}> & (
  | Readonly<{
      status: 'MEASURED';
      attemptId: string;
      scope: 'COMMON' | 'STAGE_DIAGNOSTIC';
      quality: Quality;
      projectedCount: number;
      rawLineage: readonly RawChunkLineage[];
      emptySource?: EmptySource;
      nativeWindow: Readonly<{ cap: number; rawCount: number; reciprocalRank: number }>;
    }>
  | Readonly<{ status: 'NOT_APPLICABLE'; reason: 'EXPECTED_EMPTY'; emptyOutcome?: EmptyOutcome }>
  | Readonly<{ status: 'UNKNOWN'; reason: 'UNKNOWN_JUDGMENTS' }>
  | Readonly<{ status: 'NOT_COMPARABLE'; reason: Exclude<WindowFailure, 'INVALID_RAW'> }>
  | Readonly<{
      status: 'NOT_COMPARABLE';
      reason: 'INVALID_RAW';
      rawFailure: Readonly<{ rank: number; reason: InvalidRawReason }>;
    }>
);

type DeltaFailure = 'STAGE_MISMATCH' | 'CASE_MISMATCH' | 'LABEL_BINDING_MISMATCH' | 'CUTOFF_MISMATCH'
  | 'DIAGNOSTIC_CUTOFF' | 'UNMEASURED_STAGE' | 'ATTEMPT_MISMATCH' | 'RERANK_NOT_EXECUTED'
  | 'FINAL_LINEAGE_MISMATCH' | 'FINAL_CARDINALITY_MISMATCH';
type StageDelta = Readonly<{ caseId: string; labelBinding: string; cutoff: MetricCutoff }> & (
  | Readonly<{ status: 'MEASURED'; attemptId: string; quality: Quality }>
  | Readonly<{ status: 'NOT_COMPARABLE'; reason: DeltaFailure }>
);

function exactIdentity(identity: Identity): string {
  return JSON.stringify([identity.knowledgeId, identity.version]);
}

function bindCaseLabels(labels: CaseLabels): string {
  const fixedCase = [labels.caseId, labels.kind, [...labels.dimensions].sort()];
  if (labels.kind === 'UNKNOWN') return JSON.stringify(fixedCase);

  const corpus = labels.judgedCorpus
    .map(({ knowledgeId, version, provenance }) => JSON.stringify([knowledgeId, version, provenance]))
    .sort();
  if (labels.kind === 'EXPECTED_EMPTY') {
    if (labels.positives !== undefined && (!Array.isArray(labels.positives) || labels.positives.length !== 0)) {
      throw new Error(`Expected-empty case ${labels.caseId} cannot carry positive judgments`);
    }
    return JSON.stringify([...fixedCase, corpus]);
  }

  const positives = labels.positives
    .map(({ knowledgeId, version, grade }) => JSON.stringify([knowledgeId, version, grade]))
    .sort();
  return JSON.stringify([...fixedCase, corpus, positives]);
}

function indexJudgedCorpus(judgedCorpus: readonly JudgedIdentity[]): ReadonlyMap<string, JudgedIdentity> {
  const identities = new Map<string, JudgedIdentity>();
  for (const identity of judgedCorpus) {
    if (!identity.knowledgeId.trim() || !identity.version.trim() || identity.provenance?.trim() === '') {
      throw new Error(`Invalid judged identity ${exactIdentity(identity)}`);
    }
    const key = exactIdentity(identity);
    if (identities.has(key)) throw new Error(`Duplicate judged identity ${key}`);
    identities.set(key, identity);
  }
  return identities;
}

function projectJudgedChunks(
  chunks: readonly RawChunk[],
  judgedCorpus: ReadonlyMap<string, JudgedIdentity>,
): Projection {
  const seenChunks = new Set<string>();
  const seenIdentities = new Set<string>();
  const projected: ProjectedChunk[] = [];

  for (const [index, raw] of chunks.entries()) {
    const rank = index + 1;
    const invalid = (reason: InvalidRawReason): Projection => ({ status: 'INVALID_RAW', rank, reason });
    if (!raw.chunkId.trim()) return invalid('INVALID_CHUNK_ID');
    if (seenChunks.has(raw.chunkId)) return invalid('DUPLICATE_CHUNK_ID');
    if (raw.rank !== rank) return invalid('INVALID_RANK');
    if (!Number.isFinite(raw.score)) return invalid('NON_FINITE_SCORE');

    const key = exactIdentity(raw);
    const judged = judgedCorpus.get(key);
    if (!judged) return invalid('UNKNOWN_IDENTITY');
    if (raw.provenance !== judged.provenance) return invalid('CONFLICTING_PROVENANCE');

    seenChunks.add(raw.chunkId);
    if (!seenIdentities.has(key)) {
      seenIdentities.add(key);
      projected.push({ raw, projectedRank: projected.length + 1 });
    }
  }
  return { status: 'VALID', projected };
}

export function projectRanking(chunks: readonly RawChunk[], judgedCorpus: readonly JudgedIdentity[]): Projection {
  return projectJudgedChunks(chunks, indexJudgedCorpus(judgedCorpus));
}

function indexPositiveGrades(
  positives: readonly PositiveJudgment[],
  judgedCorpus: ReadonlyMap<string, JudgedIdentity>,
): ReadonlyMap<string, 1 | 2> {
  if (positives.length === 0) throw new Error('Resolved positive case requires a positive denominator');
  const grades = new Map<string, 1 | 2>();
  for (const positive of positives) {
    const key = exactIdentity(positive);
    if (positive.grade !== 1 && positive.grade !== 2) throw new Error(`Invalid positive grade for ${key}`);
    if (!judgedCorpus.has(key)) throw new Error(`Unknown positive identity ${key}`);
    if (grades.has(key)) throw new Error(`Duplicate positive identity ${key}`);
    grades.set(key, positive.grade);
  }
  return grades;
}

function validateWindow(window: StageWindow, cutoff: MetricCutoff): Exclude<WindowFailure, 'INVALID_RAW'> | undefined {
  if (window.status === 'UNAVAILABLE') return window.reason;
  if (!window.attemptId.trim() || !Number.isSafeInteger(window.rawCap) || window.rawCap < 1
    || window.chunks.length > window.rawCap) return 'INVALID_WINDOW';
  const observedEmpty = window.emptySource === 'EMPTY_ADMITTED_SET' || window.emptySource === 'EMPTY_ROUTE_RESULT';
  if (window.chunks.length === 0 ? !observedEmpty : window.emptySource !== undefined) return 'INVALID_WINDOW';
  if (window.eligibleCoverage === 'VIOLATION') return 'GATE_VIOLATION';
  if (window.eligibleCoverage !== 'VERIFIED') return 'UNRESOLVED_COVERAGE';
  if (!window.complete) return 'INCOMPLETE_WINDOW';
  if (window.rawCap < cutoff) return 'UNSUPPORTED_CAP';
  return undefined;
}

function expectedEmptyOutcome(
  window: StageWindow,
  judgedCorpus: ReadonlyMap<string, JudgedIdentity>,
  failure: WindowFailure | undefined,
): EmptyOutcome {
  if (window.status !== 'OBSERVED') return 'UNRESOLVED';
  if (failure && failure !== 'UNSUPPORTED_CAP' && failure !== 'INCOMPLETE_WINDOW'
    && failure !== 'UNRESOLVED_COVERAGE' && failure !== 'GATE_VIOLATION') {
    return 'UNRESOLVED';
  }
  if (projectJudgedChunks(window.chunks, judgedCorpus).status !== 'VALID') return 'UNRESOLVED';
  if (failure === 'GATE_VIOLATION' || window.chunks.length > 0) return 'OBSERVED_INCORRECT';
  return failure === undefined || failure === 'UNSUPPORTED_CAP' ? 'VERIFIED_CORRECT' : 'UNRESOLVED';
}

function discountedGain(grades: readonly number[]): number {
  return grades.reduce((gain, grade, index) => gain + (2 ** grade - 1) / Math.log2(index + 2), 0);
}

function isCommonCutoff(cutoff: MetricCutoff): cutoff is CommonCutoff {
  return cutoff === 1 || cutoff === 2;
}

function assertMetricCutoff(cutoff: MetricCutoff): void {
  if (!isCommonCutoff(cutoff) && cutoff !== 5 && cutoff !== 20) {
    throw new Error(`Unsupported cutoff ${cutoff}; expected 1, 2, 5 or 20`);
  }
}

export function scoreStage(labels: CaseLabels, window: StageWindow, cutoff: MetricCutoff): StageScore {
  assertMetricCutoff(cutoff);
  const subject = {
    caseId: labels.caseId, labelBinding: bindCaseLabels(labels), stage: window.stage, attemptId: window.attemptId, cutoff,
  };
  if (labels.kind === 'UNKNOWN') return { ...subject, status: 'UNKNOWN', reason: 'UNKNOWN_JUDGMENTS' };

  const judgedCorpus = indexJudgedCorpus(labels.judgedCorpus);
  const failure = validateWindow(window, cutoff);
  if (labels.kind === 'EXPECTED_EMPTY') {
    return {
      ...subject, status: 'NOT_APPLICABLE', reason: 'EXPECTED_EMPTY',
      ...(window.stage === 'FINAL' ? { emptyOutcome: expectedEmptyOutcome(window, judgedCorpus, failure) } : {}),
    };
  }

  const positives = indexPositiveGrades(labels.positives, judgedCorpus);
  if (failure) return { ...subject, status: 'NOT_COMPARABLE', reason: failure };
  if (window.status !== 'OBSERVED') return { ...subject, status: 'NOT_COMPARABLE', reason: window.reason };
  const projection = projectJudgedChunks(window.chunks, judgedCorpus);
  if (projection.status === 'INVALID_RAW') {
    return {
      ...subject, status: 'NOT_COMPARABLE', reason: 'INVALID_RAW',
      rawFailure: { rank: projection.rank, reason: projection.reason },
    };
  }

  const grades = projection.projected.map(({ raw }) => positives.get(exactIdentity(raw)) ?? 0);
  const topGrades = grades.slice(0, cutoff);
  const idealGrades = [...positives.values()].sort((left, right) => right - left).slice(0, cutoff);
  const firstPositiveRank = grades.findIndex((grade) => grade > 0) + 1;
  return {
    ...subject,
    status: 'MEASURED',
    attemptId: window.attemptId,
    scope: isCommonCutoff(cutoff) ? 'COMMON' : 'STAGE_DIAGNOSTIC',
    quality: {
      recall: topGrades.filter((grade) => grade > 0).length / positives.size,
      ndcg: discountedGain(topGrades) / discountedGain(idealGrades),
      reciprocalRank: firstPositiveRank > 0 && firstPositiveRank <= cutoff ? 1 / firstPositiveRank : 0,
    },
    projectedCount: grades.length,
    rawLineage: window.chunks.map(({ chunkId, knowledgeId, version, provenance, rank }) => ({
      chunkId, knowledgeId, version, provenance, rank,
    })),
    ...(window.emptySource ? { emptySource: window.emptySource } : {}),
    nativeWindow: {
      cap: window.rawCap,
      rawCount: window.chunks.length,
      reciprocalRank: firstPositiveRank > 0 ? 1 / firstPositiveRank : 0,
    },
  };
}

export function compareStages(pre: StageScore, final: StageScore, rerankExecuted: boolean): StageDelta {
  const subject = { caseId: pre.caseId, labelBinding: pre.labelBinding, cutoff: pre.cutoff };
  const unavailable = (reason: DeltaFailure): StageDelta => ({ ...subject, status: 'NOT_COMPARABLE', reason });
  if (pre.stage !== 'PRE' || final.stage !== 'FINAL') return unavailable('STAGE_MISMATCH');
  if (pre.caseId !== final.caseId) return unavailable('CASE_MISMATCH');
  if (pre.labelBinding !== final.labelBinding) return unavailable('LABEL_BINDING_MISMATCH');
  if (pre.cutoff !== final.cutoff) return unavailable('CUTOFF_MISMATCH');
  if (!isCommonCutoff(pre.cutoff)) return unavailable('DIAGNOSTIC_CUTOFF');
  if (pre.status !== 'MEASURED' || final.status !== 'MEASURED') return unavailable('UNMEASURED_STAGE');
  if (pre.attemptId !== final.attemptId) return unavailable('ATTEMPT_MISMATCH');
  if (!rerankExecuted) return unavailable('RERANK_NOT_EXECUTED');
  if (final.rawLineage.length === 0) {
    return unavailable(pre.rawLineage.length === 0 ? 'RERANK_NOT_EXECUTED' : 'FINAL_LINEAGE_MISMATCH');
  }

  const preByChunkId = new Map(pre.rawLineage.map((chunk) => [chunk.chunkId, chunk]));
  for (const finalChunk of final.rawLineage) {
    const preChunk = preByChunkId.get(finalChunk.chunkId);
    if (!preChunk || preChunk.knowledgeId !== finalChunk.knowledgeId || preChunk.version !== finalChunk.version
      || preChunk.provenance !== finalChunk.provenance) return unavailable('FINAL_LINEAGE_MISMATCH');
  }
  if (final.rawLineage.length !== Math.min(final.nativeWindow.cap, pre.rawLineage.length)) {
    return unavailable('FINAL_CARDINALITY_MISMATCH');
  }

  return {
    ...subject,
    status: 'MEASURED',
    attemptId: pre.attemptId,
    quality: {
      recall: final.quality.recall - pre.quality.recall,
      ndcg: final.quality.ndcg - pre.quality.ndcg,
      reciprocalRank: final.quality.reciprocalRank - pre.quality.reciprocalRank,
    },
  };
}

type EmptyCounts = Readonly<{
  plannedCount: number;
  verifiedCorrect: number;
  observedIncorrect: number;
  unresolved: number;
}>;
type MetricSummary = Readonly<{
  plannedCaseCount: number;
  plannedPositiveCount: number;
  measuredCount: number;
  noScoreByReason: Readonly<Record<string, number>>;
  sums: Quality;
  expectedEmpty?: EmptyCounts;
}> & (
  | Readonly<{ state: 'COMPLETE'; mean: Quality }>
  | Readonly<{ state: 'NOT_APPLICABLE'; reason: 'NO_POSITIVE_CASES' }>
  | Readonly<{
      state: 'UNKNOWN' | 'NOT_COMPARABLE' | 'DIAGNOSTIC';
      diagnostic?: Readonly<{ state: 'DIAGNOSTIC'; denominator: number; plannedPositiveCount: number; mean: Quality }>;
    }>
);

function summarizeCases(
  cases: readonly CaseLabels[],
  results: ReadonlyMap<string, StageScore | StageDelta>,
  cutoff: MetricCutoff,
  includeEmptyOutcomes: boolean,
): MetricSummary {
  let plannedPositiveCount = 0;
  let measuredCount = 0;
  let unresolvedJudgments = 0;
  let sums: Quality = { recall: 0, ndcg: 0, reciprocalRank: 0 };
  const noScoreByReason: Record<string, number> = {};
  const expectedEmpty = { plannedCount: 0, verifiedCorrect: 0, observedIncorrect: 0, unresolved: 0 };
  const countNoScore = (reason: string) => {
    noScoreByReason[reason] = (noScoreByReason[reason] ?? 0) + 1;
  };

  for (const labels of cases) {
    const result = results.get(labels.caseId);
    if (labels.kind === 'UNKNOWN') {
      unresolvedJudgments++;
      countNoScore('UNKNOWN_JUDGMENTS');
      continue;
    }
    if (labels.kind === 'EXPECTED_EMPTY') {
      expectedEmpty.plannedCount++;
      const outcome = result?.status === 'NOT_APPLICABLE' ? result.emptyOutcome : undefined;
      if (outcome === 'VERIFIED_CORRECT') expectedEmpty.verifiedCorrect++;
      else if (outcome === 'OBSERVED_INCORRECT') expectedEmpty.observedIncorrect++;
      else expectedEmpty.unresolved++;
      continue;
    }

    plannedPositiveCount++;
    if (result?.status !== 'MEASURED') {
      countNoScore(result?.reason ?? 'MISSING_OBSERVATION');
      continue;
    }
    measuredCount++;
    sums = {
      recall: sums.recall + result.quality.recall,
      ndcg: sums.ndcg + result.quality.ndcg,
      reciprocalRank: sums.reciprocalRank + result.quality.reciprocalRank,
    };
  }

  const counts = {
    plannedCaseCount: cases.length, plannedPositiveCount, measuredCount,
    noScoreByReason, sums, ...(includeEmptyOutcomes ? { expectedEmpty } : {}),
  };
  if (plannedPositiveCount === 0 && unresolvedJudgments === 0) {
    return { ...counts, state: 'NOT_APPLICABLE', reason: 'NO_POSITIVE_CASES' };
  }

  const mean = measuredCount === 0 ? undefined : {
    recall: sums.recall / measuredCount,
    ndcg: sums.ndcg / measuredCount,
    reciprocalRank: sums.reciprocalRank / measuredCount,
  };
  const diagnostic = mean
    ? { diagnostic: { state: 'DIAGNOSTIC' as const, denominator: measuredCount, plannedPositiveCount, mean } }
    : {};
  if (unresolvedJudgments > 0) return { ...counts, state: 'UNKNOWN', ...diagnostic };
  if (measuredCount !== plannedPositiveCount || !mean) return { ...counts, state: 'NOT_COMPARABLE', ...diagnostic };
  if (!isCommonCutoff(cutoff)) return { ...counts, state: 'DIAGNOSTIC', ...diagnostic };
  return { ...counts, state: 'COMPLETE', mean };
}

function summarizeInventory(
  cases: readonly CaseLabels[],
  dimensions: readonly string[],
  observations: readonly (StageScore | StageDelta)[],
  cutoff: MetricCutoff,
  stage?: Stage,
) {
  assertMetricCutoff(cutoff);
  const dimensionCases = new Map(dimensions.map((dimension) => [dimension, [] as CaseLabels[]]));
  if (dimensionCases.size !== dimensions.length) throw new Error('Duplicate dimension in the fixed inventory');
  const casesById = new Map<string, { labels: CaseLabels; labelBinding: string }>();
  for (const labels of cases) {
    if (casesById.has(labels.caseId)) throw new Error(`Duplicate fixed case ${labels.caseId}`);
    casesById.set(labels.caseId, { labels, labelBinding: bindCaseLabels(labels) });
    const memberships = new Set(labels.dimensions);
    if (memberships.size !== labels.dimensions.length) throw new Error(`Duplicate dimension for case ${labels.caseId}`);
    for (const dimension of memberships) {
      const members = dimensionCases.get(dimension);
      if (!members) throw new Error(`Case ${labels.caseId} has undeclared dimension ${dimension}`);
      members.push(labels);
    }
  }

  const indexed = new Map<string, StageScore | StageDelta>();
  for (const result of observations) {
    const fixedCase = casesById.get(result.caseId);
    if (!fixedCase) throw new Error(`Observation for ${result.caseId} lies outside the fixed inventory`);
    const { labels, labelBinding } = fixedCase;
    if (indexed.has(result.caseId)) throw new Error(`Duplicate observation for ${result.caseId}`);
    if (result.cutoff !== cutoff || (stage !== undefined && (!('stage' in result) || result.stage !== stage))) {
      throw new Error(`Observation for ${result.caseId} has the wrong stage or cutoff`);
    }
    if (result.labelBinding !== labelBinding) {
      throw new Error(`Observation for ${result.caseId} has the wrong label binding for the fixed case`);
    }
    if ((result.status === 'MEASURED' && labels.kind !== 'POSITIVE')
      || (result.status === 'UNKNOWN' && labels.kind !== 'UNKNOWN')
      || (result.status === 'NOT_APPLICABLE' && labels.kind !== 'EXPECTED_EMPTY')) {
      throw new Error(`Observation for ${result.caseId} conflicts with the fixed case judgment`);
    }
    indexed.set(result.caseId, result);
  }

  const includeEmptyOutcomes = stage === 'FINAL';
  return {
    cutoff,
    ...(stage ? { stage } : {}),
    overall: summarizeCases(cases, indexed, cutoff, includeEmptyOutcomes),
    dimensions: Array.from(dimensionCases, ([dimension, members]) => ({
      dimension, ...summarizeCases(members, indexed, cutoff, includeEmptyOutcomes),
    })),
  };
}

export function summarizeStage(
  cases: readonly CaseLabels[],
  dimensions: readonly string[],
  scores: readonly StageScore[],
  stage: Stage,
  cutoff: MetricCutoff,
) {
  return summarizeInventory(cases, dimensions, scores, cutoff, stage);
}

export function summarizeDeltas(
  cases: readonly CaseLabels[],
  dimensions: readonly string[],
  deltas: readonly StageDelta[],
  cutoff: CommonCutoff,
) {
  return summarizeInventory(cases, dimensions, deltas, cutoff);
}
