import { describe, expect, it } from 'vitest';
import {
  compareStages,
  projectRanking,
  scoreStage,
  summarizeDeltas,
  summarizeStage,
  type CaseLabels,
  type MetricCutoff,
  type RawChunk,
  type StageWindow,
} from '../../helpers/professional-retrieval-evaluation/metrics.js';
import { referenceMetrics } from './oracle.js';
import { exactVersionTiedRanking, handWorkedExpected, handWorkedRanking } from './synthetic-fixtures.js';

const primary = { knowledgeId: 'P', version: 'v2' };
const supporting = { knowledgeId: 'S', version: 'v1' };
const oldPrimary = { knowledgeId: 'P', version: 'v1' };
const irrelevant = { knowledgeId: 'X', version: 'v1' };
const judgedCorpus = [primary, supporting, oldPrimary, irrelevant];
const positives = [
  { ...primary, grade: 2 },
  { ...supporting, grade: 1 },
] as const;
const labels = {
  caseId: 'hand-example',
  dimensions: ['terminology', 'negation'],
  kind: 'POSITIVE',
  judgedCorpus,
  positives,
} satisfies CaseLabels;
const expectedEmpty = {
  caseId: 'empty',
  dimensions: ['negation'],
  kind: 'EXPECTED_EMPTY',
  judgedCorpus,
} satisfies CaseLabels;
const unknown = {
  caseId: 'unresolved',
  dimensions: ['terminology'],
  kind: 'UNKNOWN',
} satisfies CaseLabels;
const chunk = (identity: Pick<RawChunk, 'knowledgeId' | 'version' | 'provenance'>, rank: number, chunkId = `chunk-${rank}`): RawChunk =>
  ({ ...identity, chunkId, rank, score: 0.5 });

const preOrder = [chunk(irrelevant, 1), chunk(primary, 2), chunk(primary, 3), chunk(supporting, 4)];
const finalOrder = [
  { ...chunk(supporting, 1, 'chunk-4'), score: 0.9 },
  { ...chunk(primary, 2), score: 0.7 },
];
const observed = (
  stage: StageWindow['stage'],
  chunks: readonly RawChunk[],
  overrides: Partial<Extract<StageWindow, { status: 'OBSERVED' }>> = {},
): StageWindow => (
  {
    status: 'OBSERVED', stage, attemptId: 'attempt-1', rawCap: 5, chunks,
    complete: true, eligibleCoverage: 'VERIFIED',
    ...(chunks.length === 0 ? { emptySource: 'EMPTY_ROUTE_RESULT' } : {}),
    ...overrides,
  }
);
const missingFinal = { status: 'UNAVAILABLE', stage: 'FINAL', reason: 'MISSING_WINDOW' } as const;
const zeroQuality = { recall: 0, ndcg: 0, reciprocalRank: 0 };
const expectedNdcgPreAt2 = (3 / Math.log2(3)) / (3 + 1 / Math.log2(3));
const expectedNdcgFinalAt2 = (1 + 3 / Math.log2(3)) / (3 + 1 / Math.log2(3));
const changedPositiveLabels = { ...labels, positives: [{ ...oldPrimary, grade: 2 }] } satisfies CaseLabels;
const oldVersionOrder = [chunk(oldPrimary, 1, 'p-v1')];

describe('exact rank projection', () => {
  it('keeps authoritative tie order, first chunks and their original ranks', () => {
    expect(projectRanking(preOrder, judgedCorpus)).toEqual({
      status: 'VALID',
      projected: [
        { raw: preOrder[0], projectedRank: 1 },
        { raw: preOrder[1], projectedRank: 2 },
        { raw: preOrder[3], projectedRank: 3 },
      ],
    });
  });

  it('keeps exact versions and unambiguous Knowledge/version tuples separately', () => {
    const left = { knowledgeId: 'A|B', version: 'C' };
    const right = { knowledgeId: 'A', version: 'B|C' };
    const input = [chunk(left, 1), chunk(right, 2), chunk(oldPrimary, 3), chunk(primary, 4)];
    expect(projectRanking(input, [left, right, oldPrimary, primary])).toEqual({
      status: 'VALID',
      projected: input.map((raw, index) => ({ raw, projectedRank: index + 1 })),
    });
  });

  it.each([
    ['blank raw IDs', [chunk(primary, 1, '')], 'INVALID_CHUNK_ID'],
    ['duplicate raw IDs', [chunk(primary, 1, 'same'), chunk(primary, 2, 'same')], 'DUPLICATE_CHUNK_ID'],
    ['one raw ID with conflicting identity', [chunk(primary, 1, 'same'), chunk(supporting, 2, 'same')], 'DUPLICATE_CHUNK_ID'],
    ['out-of-order ranks', [chunk(primary, 2), chunk(supporting, 1)], 'INVALID_RANK'],
    ['rank gaps', [chunk(primary, 1), chunk(supporting, 3)], 'INVALID_RANK'],
    ['NaN score', [{ ...chunk(primary, 1), score: NaN }], 'NON_FINITE_SCORE'],
    ['infinite score', [{ ...chunk(primary, 1), score: Infinity }], 'NON_FINITE_SCORE'],
    ['unknown exact version', [chunk({ ...primary, version: 'v3' }, 1)], 'UNKNOWN_IDENTITY'],
    ['conflicting source binding', [{ ...chunk(primary, 1), provenance: 'other-source' }], 'CONFLICTING_PROVENANCE'],
    ['missing source binding', [chunk(primary, 1)], 'CONFLICTING_PROVENANCE'],
  ] as const)('rejects %s before projection', (_name, raw, reason) => {
    const corpus = reason === 'CONFLICTING_PROVENANCE'
      ? [{ ...primary, provenance: 'source-p' }, supporting]
      : judgedCorpus;
    expect(projectRanking(raw, corpus)).toMatchObject({ status: 'INVALID_RAW', reason });
  });

  it('accepts source bindings that match exactly across chunks of the same version', () => {
    const first = { ...chunk(primary, 1), provenance: 'source-p' };
    const second = { ...chunk(primary, 2), provenance: 'source-p' };
    expect(projectRanking([first, second], [{ ...primary, provenance: 'source-p' }])).toEqual({
      status: 'VALID', projected: [{ raw: first, projectedRank: 1 }],
    });
  });

  it('rejects conflicting exact identities in the judged corpus', () => {
    expect(() => projectRanking([], [primary, { ...primary, provenance: 'source-p' }]))
      .toThrow(/duplicate judged identity/i);
  });
});

describe('stage relevance scores', () => {
  it.each([
    ['PRE', 1, preOrder, 0, 0, 0, 0.5],
    ['PRE', 2, preOrder, 0.5, expectedNdcgPreAt2, 0.5, 0.5],
    ['FINAL', 1, finalOrder, 0.5, 1 / 3, 1, 1],
    ['FINAL', 2, finalOrder, 1, expectedNdcgFinalAt2, 1, 1],
  ] as const)('matches hand-derived %s at K=%s', (stage, cutoff, raw, recall, ndcg, rr, nativeRR) => {
    const result = scoreStage(labels, observed(stage, raw), cutoff);
    expect(result).toMatchObject({
      status: 'MEASURED', scope: 'COMMON', cutoff, stage, projectedCount: stage === 'PRE' ? 3 : 2,
      quality: { recall, reciprocalRank: rr },
      nativeWindow: { cap: 5, reciprocalRank: nativeRR },
    });
    if (result?.status === 'MEASURED') expect(Math.abs(result.quality.ndcg - ndcg)).toBeLessThanOrEqual(1e-12);
  });

  it('measures a supported short list and keeps a known old version non-relevant', () => {
    expect(scoreStage(labels, observed('FINAL', [chunk(oldPrimary, 1)]), 2)).toMatchObject({
      status: 'MEASURED', projectedCount: 1, quality: zeroQuality,
    });
  });

  it.each(['EMPTY_ADMITTED_SET', 'EMPTY_ROUTE_RESULT'] as const)('scores a valid empty positive window from %s as zero', (emptySource) => {
    expect(scoreStage(labels, observed('FINAL', [], { emptySource }), 2)).toMatchObject({
      status: 'MEASURED', projectedCount: 0, emptySource, quality: zeroQuality,
    });
  });

  it.each([
    ['a missing window', missingFinal, 'MISSING_WINDOW'],
    ['a denied route', { ...missingFinal, reason: 'DENIED' }, 'DENIED'],
    ['a failed route', { ...missingFinal, reason: 'ERROR' }, 'ERROR'],
    ['an unknown route result', { ...missingFinal, reason: 'UNKNOWN_WINDOW' }, 'UNKNOWN_WINDOW'],
    ['an incomplete window', observed('FINAL', finalOrder, { complete: false }), 'INCOMPLETE_WINDOW'],
    ['an unsupported cap', observed('FINAL', finalOrder.slice(0, 1), { rawCap: 1 }), 'UNSUPPORTED_CAP'],
    ['a cap smaller than observed rows', observed('FINAL', finalOrder, { rawCap: 1 }), 'INVALID_WINDOW'],
    ['missing empty provenance', {
      status: 'OBSERVED', stage: 'FINAL', attemptId: 'attempt-1', rawCap: 5, chunks: [],
      complete: true, eligibleCoverage: 'VERIFIED',
    }, 'INVALID_WINDOW'],
    ['an impossible empty state with hits', observed('FINAL', finalOrder, { emptySource: 'EMPTY_ADMITTED_SET' }), 'INVALID_WINDOW'],
    ['a gate violation', observed('FINAL', finalOrder, { eligibleCoverage: 'VIOLATION' }), 'GATE_VIOLATION'],
    ['unverified eligible coverage', observed('FINAL', finalOrder, { eligibleCoverage: 'UNRESOLVED' }), 'UNRESOLVED_COVERAGE'],
    ['duplicate raw evidence', observed('FINAL', [chunk(primary, 1, 'same'), chunk(primary, 2, 'same')]), 'INVALID_RAW'],
  ] as const)('leaves %s unavailable', (_name, window, reason) => {
    expect(scoreStage(labels, window, 2)).toMatchObject({ status: 'NOT_COMPARABLE', reason });
  });

  it('reports a supported K5 only as a stage diagnostic and refuses K20 without the cap', () => {
    expect(scoreStage(labels, observed('PRE', preOrder), 5)).toMatchObject({
      status: 'MEASURED', scope: 'STAGE_DIAGNOSTIC', quality: { recall: 1, reciprocalRank: 0.5 },
    });
    expect(scoreStage(labels, observed('PRE', preOrder), 20)).toMatchObject({
      status: 'NOT_COMPARABLE', reason: 'UNSUPPORTED_CAP',
    });
    expect(scoreStage(labels, observed('PRE', preOrder, { rawCap: 20 }), 20)).toMatchObject({
      status: 'MEASURED', scope: 'STAGE_DIAGNOSTIC', quality: { recall: 1, reciprocalRank: 0.5 },
    });
  });

  it.each([0, NaN, 3])('rejects protocol cutoff %s before scoring and aggregation', (cutoff) => {
    const invalidCutoff = cutoff as MetricCutoff;
    expect(() => scoreStage(labels, observed('FINAL', finalOrder), invalidCutoff)).toThrow(/unsupported cutoff/i);
    expect(() => summarizeStage([labels], ['terminology', 'negation'], [], 'FINAL', invalidCutoff))
      .toThrow(/unsupported cutoff/i);
  });

  it('retains the specific raw validation failure and the original window position', () => {
    const raw = [chunk(primary, 1), { ...chunk(primary, 2), score: NaN }];
    expect(scoreStage(labels, observed('PRE', raw), 2)).toMatchObject({
      status: 'NOT_COMPARABLE', reason: 'INVALID_RAW', rawFailure: { rank: 2, reason: 'NON_FINITE_SCORE' },
    });
  });

  it.each([
    ['no positive denominator', [], /positive denominator/i],
    ['non-finite grade', [{ ...primary, grade: NaN }], /invalid positive grade/i],
    ['an irrelevant grade declared positive', [{ ...primary, grade: 0 }], /invalid positive grade/i],
    ['an unknown positive tuple', [{ knowledgeId: 'unmapped', version: 'v1', grade: 1 }], /unknown positive identity/i],
    ['a duplicate positive tuple', [positives[0], positives[0]], /duplicate positive identity/i],
  ] as const)('rejects inconsistent synthetic judgment bindings for %s', (_name, invalidPositives, message) => {
    const invalid = { ...labels, positives: invalidPositives } as CaseLabels;
    expect(() => scoreStage(invalid, observed('FINAL', finalOrder), 2)).toThrow(message);
  });

  it.each([
    [observed('FINAL', []), 'VERIFIED_CORRECT'],
    [observed('FINAL', [], { rawCap: 1 }), 'VERIFIED_CORRECT'],
    [observed('FINAL', finalOrder), 'OBSERVED_INCORRECT'],
    [observed('FINAL', [], { eligibleCoverage: 'VIOLATION' }), 'OBSERVED_INCORRECT'],
    [observed('FINAL', [], { eligibleCoverage: 'UNRESOLVED' }), 'UNRESOLVED'],
    [missingFinal, 'UNRESOLVED'],
  ] as const)('tracks expected-empty final outcome %j without a relevance denominator', (window, emptyOutcome) => {
    expect(scoreStage(expectedEmpty, window, 2)).toMatchObject({
      status: 'NOT_APPLICABLE', reason: 'EXPECTED_EMPTY', emptyOutcome,
    });
  });

  it('rejects structurally supplied positive judgments on an expected-empty case', () => {
    const contradictory = { ...expectedEmpty, positives };
    // @ts-expect-error A normalized expected-empty case cannot carry positive judgments.
    const invalid: CaseLabels = contradictory;
    const completeEmpty = observed('FINAL', []);
    expect(() => scoreStage(invalid, completeEmpty, 2)).toThrow(/expected-empty.*positive/i);
    expect(() => summarizeStage([invalid], expectedEmpty.dimensions, [], 'FINAL', 2))
      .toThrow(/expected-empty.*positive/i);
  });

  it.each([
    ['an exact nonempty final', observed('FINAL', finalOrder, { complete: false }), 'OBSERVED_INCORRECT'],
    ['an absent hit in a partial final', observed('FINAL', [], { complete: false }), 'UNRESOLVED'],
    ['an unbound attempt', observed('FINAL', finalOrder, { complete: false, attemptId: '' }), 'UNRESOLVED'],
    ['an exact hit with unresolved eligible coverage', observed('FINAL', finalOrder, {
      complete: false, eligibleCoverage: 'UNRESOLVED',
    }), 'OBSERVED_INCORRECT'],
    ['a complete exact final with unresolved eligible coverage', observed('FINAL', finalOrder, {
      eligibleCoverage: 'UNRESOLVED',
    }), 'OBSERVED_INCORRECT'],
    ['zero rows with unresolved eligible coverage', observed('FINAL', [], {
      complete: false, eligibleCoverage: 'UNRESOLVED',
    }), 'UNRESOLVED'],
    ['malformed evidence with unresolved eligible coverage', observed('FINAL', [chunk(primary, 2)], {
      eligibleCoverage: 'UNRESOLVED',
    }), 'UNRESOLVED'],
    ['an unbound attempt with unresolved eligible coverage', observed('FINAL', finalOrder, {
      attemptId: '', eligibleCoverage: 'UNRESOLVED',
    }), 'UNRESOLVED'],
    ['an unknown raw identity', observed('FINAL', [chunk({ ...primary, version: 'unmapped' }, 1)], {
      complete: false,
    }), 'UNRESOLVED'],
    ['a conflicting raw source', observed('FINAL', [chunk({ ...primary, provenance: 'foreign' }, 1)], {
      complete: false,
    }), 'UNRESOLVED'],
    ['a raw rank gap', observed('FINAL', [chunk(primary, 2)], { complete: false }), 'UNRESOLVED'],
  ] as const)('classifies %s in an expected-empty window', (_name, window, emptyOutcome) => {
    const result = scoreStage(expectedEmpty, window, 2);
    expect(result).toMatchObject({ status: 'NOT_APPLICABLE', reason: 'EXPECTED_EMPTY', emptyOutcome });
    expect(result).not.toHaveProperty('quality');
    expect(summarizeStage([expectedEmpty], expectedEmpty.dimensions, [result], 'FINAL', 2)).toMatchObject({
      overall: {
        state: 'NOT_APPLICABLE',
        measuredCount: 0,
        expectedEmpty: {
          plannedCount: 1, verifiedCorrect: 0,
          observedIncorrect: emptyOutcome === 'OBSERVED_INCORRECT' ? 1 : 0,
          unresolved: emptyOutcome === 'UNRESOLVED' ? 1 : 0,
        },
      },
    });
  });

  it('does not infer irrelevance when the case judgment is unknown', () => {
    expect(scoreStage(unknown, observed('FINAL', []), 2)).toMatchObject({
      status: 'UNKNOWN', reason: 'UNKNOWN_JUDGMENTS',
    });
  });
});

describe('independent ranking oracle', () => {
  it.each(([
    [handWorkedRanking, 'pre', 1, handWorkedExpected.pre[1]],
    [handWorkedRanking, 'pre', 2, handWorkedExpected.pre[2]],
    [handWorkedRanking, 'final', 1, handWorkedExpected.final[1]],
    [handWorkedRanking, 'final', 2, handWorkedExpected.final[2]],
    [exactVersionTiedRanking, 'pre', 1, { ...zeroQuality, nativeReciprocalRank: 0.5 }],
    [exactVersionTiedRanking, 'pre', 2, {
      recall: 1, ndcg: 1 / Math.log2(3), reciprocalRank: 0.5, nativeReciprocalRank: 0.5,
    }],
    [exactVersionTiedRanking, 'final', 1, { ...zeroQuality, nativeReciprocalRank: 0 }],
    [exactVersionTiedRanking, 'final', 2, { ...zeroQuality, nativeReciprocalRank: 0 }],
  ] as const).map(([fixture, stage, cutoff, expected]) => ({
    caseId: fixture.caseId, fixture, stage, cutoff, expected,
  })))('matches $caseId $stage at K=$cutoff', ({ fixture, stage, cutoff, expected }) => {
    const raw = fixture[stage];
    const actual = scoreStage(
      { ...fixture, kind: 'POSITIVE' },
      observed(stage === 'pre' ? 'PRE' : 'FINAL', raw),
      cutoff,
    );
    const reference = referenceMetrics(raw, fixture.positives, cutoff);
    expect(referenceMetrics(raw, fixture.positives, cutoff)).toEqual(reference);
    expect(actual.status).toBe('MEASURED');
    if (actual.status === 'MEASURED') {
      const measured = { ...actual.quality, nativeReciprocalRank: actual.nativeWindow.reciprocalRank };
      for (const metric of ['recall', 'ndcg', 'reciprocalRank', 'nativeReciprocalRank'] as const) {
        expect(Math.abs(reference[metric] - expected[metric]), `oracle ${metric}`).toBeLessThanOrEqual(1e-12);
        expect(Math.abs(measured[metric] - reference[metric]), `reported ${metric}`).toBeLessThanOrEqual(1e-12);
      }
    }
  });
});

describe('same-attempt rerank delta', () => {
  const scores = () => ([
    scoreStage(labels, observed('PRE', preOrder), 2),
    scoreStage(labels, observed('FINAL', finalOrder, { rawCap: 2 }), 2),
  ] as const);

  it('uses final minus pre at equal common K after reordering an exact raw subset', () => {
    const result = compareStages(...scores(), true);
    expect(result).toMatchObject({
      status: 'MEASURED', cutoff: 2, quality: { recall: 0.5, reciprocalRank: 0.5 },
    });
    if (result?.status === 'MEASURED') {
      expect(Math.abs(result.quality.ndcg - (expectedNdcgFinalAt2 - expectedNdcgPreAt2)))
        .toBeLessThanOrEqual(1e-12);
    }
  });

  it.each([
    ['different attempts', 2, 'attempt-2', true, 'ATTEMPT_MISMATCH'],
    ['different cutoffs', 1, 'attempt-1', true, 'CUTOFF_MISMATCH'],
    ['rerank not executed', 2, 'attempt-1', false, 'RERANK_NOT_EXECUTED'],
  ] as const)('disallows %s', (_name, cutoff, attemptId, rerankExecuted, reason) => {
    const [pre] = scores();
    const final = scoreStage(labels, observed('FINAL', finalOrder, { attemptId, rawCap: 2 }), cutoff);
    expect(compareStages(pre, final, rerankExecuted)).toMatchObject({ status: 'NOT_COMPARABLE', reason });
  });

  it('requires both stage roles and matching case IDs', () => {
    const [pre, final] = scores();
    const otherFinal = scoreStage({ ...labels, caseId: 'other' }, observed('FINAL', finalOrder), 2);
    expect(compareStages(final, pre, true)).toMatchObject({ status: 'NOT_COMPARABLE', reason: 'STAGE_MISMATCH' });
    expect(compareStages(pre, otherFinal, true)).toMatchObject({ status: 'NOT_COMPARABLE', reason: 'CASE_MISMATCH' });
  });

  it.each([
    ['positive membership', changedPositiveLabels],
    ['positive grades', { ...labels, positives: [{ ...primary, grade: 1 }, positives[1]] }],
    ['judged corpus', { ...labels, judgedCorpus: [...judgedCorpus, { knowledgeId: 'new', version: 'v1' }] }],
    ['judged provenance', {
      ...labels, judgedCorpus: [primary, supporting, irrelevant, { ...oldPrimary, provenance: 'changed-source' }],
    }],
    ['dimension membership', { ...labels, dimensions: ['terminology'] }],
  ] as const)('rejects %s drift within the same attempt and cutoff', (_dimension, changedLabels) => {
    const pre = scoreStage(labels, observed('PRE', finalOrder), 2);
    const final = scoreStage(changedLabels, observed('FINAL', finalOrder), 2);
    expect(pre.status).toBe('MEASURED');
    expect(final.status).toBe('MEASURED');
    expect(compareStages(pre, final, true)).toMatchObject({
      status: 'NOT_COMPARABLE', reason: 'LABEL_BINDING_MISMATCH',
    });
  });

  it('excludes unmeasured stage pairs and stage-only diagnostics', () => {
    const [pre] = scores();
    expect(compareStages(pre, scoreStage(labels, missingFinal, 2), true)).toMatchObject({
      status: 'NOT_COMPARABLE', reason: 'UNMEASURED_STAGE',
    });
    const diagnosticPre = scoreStage(labels, observed('PRE', finalOrder), 5);
    const diagnosticFinal = scoreStage(labels, observed('FINAL', finalOrder), 5);
    expect(compareStages(diagnosticPre, diagnosticFinal, true)).toMatchObject({
      status: 'NOT_COMPARABLE', reason: 'DIAGNOSTIC_CUTOFF',
    });
  });

  it.each([
    ['raw chunk ID remapped to another version', [chunk(oldPrimary, 1, 'same')], [chunk(primary, 1, 'same')]],
    ['raw chunk ID remapped to another Knowledge identity', [chunk(irrelevant, 1, 'same')], [chunk(primary, 1, 'same')]],
    ['new chunk ID for the same Knowledge version', [chunk(primary, 1, 'original')], [chunk(primary, 1, 'alias')]],
    ['any final chunk after an empty pre window', [], [chunk(primary, 1)]],
  ] as const)('rejects %s at the same case, attempt and cutoff', (_name, preChunks, finalChunks) => {
    const pre = scoreStage(labels, observed('PRE', preChunks), 2);
    const final = scoreStage(labels, observed('FINAL', finalChunks), 2);
    expect(pre.status).toBe('MEASURED');
    expect(final.status).toBe('MEASURED');
    const delta = compareStages(pre, final, true);
    expect(delta).toMatchObject({ status: 'NOT_COMPARABLE', reason: 'FINAL_LINEAGE_MISMATCH' });
    expect(delta).not.toHaveProperty('quality');
    expect(summarizeDeltas([labels], labels.dimensions, [delta], 2)).toMatchObject({
      overall: { state: 'NOT_COMPARABLE', measuredCount: 0, noScoreByReason: { FINAL_LINEAGE_MISMATCH: 1 } },
    });
  });

  it('rejects the same raw chunk ID remapped to a different judged version and source', () => {
    const old = { ...oldPrimary, provenance: 'source-v1' };
    const current = { ...primary, provenance: 'source-v2' };
    const sourcedLabels = { ...labels, judgedCorpus: [old, current, supporting] };
    const pre = scoreStage(sourcedLabels, observed('PRE', [chunk(old, 1, 'same')]), 2);
    const final = scoreStage(sourcedLabels, observed('FINAL', [chunk(current, 1, 'same')]), 2);
    expect(pre.status).toBe('MEASURED');
    expect(final.status).toBe('MEASURED');
    expect(compareStages(pre, final, true)).toMatchObject({
      status: 'NOT_COMPARABLE', reason: 'FINAL_LINEAGE_MISMATCH',
    });
  });

  it('rejects changed, missing or null raw provenance for an exact judged version before pairing', () => {
    const current = { ...primary, provenance: 'source-v2' };
    const sourcedLabels = { ...labels, judgedCorpus: [current, supporting] };
    const pre = scoreStage(sourcedLabels, observed('PRE', [chunk(current, 1)]), 2);
    for (const finalChunk of [
      chunk({ ...current, provenance: 'unbound-source' }, 1),
      chunk(primary, 1),
      { ...chunk(primary, 1), provenance: null } as unknown as RawChunk,
    ]) {
      const final = scoreStage(sourcedLabels, observed('FINAL', [finalChunk]), 2);
      expect(final).toMatchObject({
        status: 'NOT_COMPARABLE', reason: 'INVALID_RAW', rawFailure: { reason: 'CONFLICTING_PROVENANCE' },
      });
      expect(compareStages(pre, final, true)).toMatchObject({ status: 'NOT_COMPARABLE', reason: 'UNMEASURED_STAGE' });
    }
  });

  it('accepts a reranker choosing a raw chunk hidden by the pre-stage version projection', () => {
    const pre = scoreStage(labels, observed('PRE', preOrder), 2);
    const final = scoreStage(labels, observed('FINAL', [
      chunk(primary, 1, 'chunk-3'), chunk(irrelevant, 2, 'chunk-1'),
    ], { rawCap: 2 }), 2);
    expect(compareStages(pre, final, true)).toMatchObject({
      status: 'MEASURED', quality: { recall: 0, reciprocalRank: 0.5 },
    });
  });

  it('rejects a final window that drops an exact row below its supported raw cap', () => {
    const pre = scoreStage(labels, observed('PRE', finalOrder, { rawCap: 2 }), 2);
    const final = scoreStage(labels, observed('FINAL', finalOrder.slice(0, 1), { rawCap: 2 }), 2);
    expect(pre.status).toBe('MEASURED');
    expect(final.status).toBe('MEASURED');
    const delta = compareStages(pre, final, true);
    expect(delta).toMatchObject({ status: 'NOT_COMPARABLE', reason: 'FINAL_CARDINALITY_MISMATCH' });
    expect(delta).not.toHaveProperty('quality');
  });

  it('accepts a genuine short final window that returns every observed pre row', () => {
    const sharedRows = [chunk(primary, 1, 'known-short')];
    const pre = scoreStage(labels, observed('PRE', sharedRows, { rawCap: 2 }), 2);
    const final = scoreStage(labels, observed('FINAL', sharedRows, { rawCap: 2 }), 2);
    expect(compareStages(pre, final, true)).toMatchObject({ status: 'MEASURED', quality: zeroQuality });
  });

  it.each([
    ['there were no inputs to rerank', [], 'RERANK_NOT_EXECUTED'],
    ['the final window lost every rerank input', [chunk(primary, 1)], 'FINAL_LINEAGE_MISMATCH'],
  ] as const)('does not report a rerank delta when %s', (_scenario, preChunks, reason) => {
    const pre = scoreStage(labels, observed('PRE', preChunks), 2);
    const final = scoreStage(labels, observed('FINAL', []), 2);
    expect(final).toMatchObject({ status: 'MEASURED', quality: zeroQuality });
    const delta = compareStages(pre, final, true);
    expect(delta).toMatchObject({ status: 'NOT_COMPARABLE', reason });
    expect(delta).not.toHaveProperty('quality');
  });
});

describe('fixed-case relevance inventory', () => {
  const dimensions = ['terminology', 'negation', 'uncovered'];
  const second = { ...labels, caseId: 'second', dimensions: ['negation'] };
  const firstFinal = () => scoreStage(labels, observed('FINAL', finalOrder, { rawCap: 2 }), 2);
  const secondFinal = () => scoreStage(second, observed('FINAL', []), 2);

  it('weights fixed cases equally overall and includes overlapping dimensions once each', () => {
    const result = summarizeStage([labels, second], dimensions, [firstFinal(), secondFinal()], 'FINAL', 2);
    expect(result).toMatchObject({
      stage: 'FINAL',
      cutoff: 2,
      overall: {
        state: 'COMPLETE', plannedCaseCount: 2, plannedPositiveCount: 2, measuredCount: 2,
        sums: { recall: 1, reciprocalRank: 1 }, mean: { recall: 0.5, reciprocalRank: 0.5 },
      },
      dimensions: [
        { dimension: 'terminology', state: 'COMPLETE', plannedPositiveCount: 1, mean: { recall: 1 } },
        { dimension: 'negation', state: 'COMPLETE', plannedPositiveCount: 2, mean: { recall: 0.5 } },
        { dimension: 'uncovered', state: 'NOT_APPLICABLE', plannedCaseCount: 0, reason: 'NO_POSITIVE_CASES' },
      ],
    });
  });

  it('keeps missing positives, unknown judgments and expected empties visible', () => {
    const cases = [labels, second, expectedEmpty, unknown];
    const measured = [firstFinal(), scoreStage(expectedEmpty, observed('FINAL', []), 2)];
    expect(summarizeStage(cases, dimensions, measured, 'FINAL', 2)).toMatchObject({
      overall: {
        state: 'UNKNOWN', plannedCaseCount: 4, plannedPositiveCount: 2, measuredCount: 1,
        noScoreByReason: { MISSING_OBSERVATION: 1, UNKNOWN_JUDGMENTS: 1 },
        expectedEmpty: { plannedCount: 1, verifiedCorrect: 1, observedIncorrect: 0, unresolved: 0 },
        diagnostic: { state: 'DIAGNOSTIC', denominator: 1, plannedPositiveCount: 2, mean: { recall: 1 } },
      },
      dimensions: [
        { dimension: 'terminology', state: 'UNKNOWN' },
        { dimension: 'negation', state: 'NOT_COMPARABLE' },
        { dimension: 'uncovered', state: 'NOT_APPLICABLE' },
      ],
    });
  });

  it('reports a zero positive denominator and missing expected-empty outcome without a mean', () => {
    const result = summarizeStage([expectedEmpty], dimensions, [], 'FINAL', 2);
    expect(result).toMatchObject({
      overall: {
        state: 'NOT_APPLICABLE', reason: 'NO_POSITIVE_CASES', plannedPositiveCount: 0,
        measuredCount: 0, sums: zeroQuality,
        expectedEmpty: { plannedCount: 1, verifiedCorrect: 0, observedIncorrect: 0, unresolved: 1 },
      },
    });
    expect(result?.overall).not.toHaveProperty('mean');
  });

  it('retains missing positive coverage in the macro delta denominator', () => {
    const pre = scoreStage(labels, observed('PRE', preOrder), 2);
    const onlyPair = compareStages(pre, firstFinal(), true);
    const incomplete = summarizeDeltas([labels, second], dimensions, [onlyPair], 2);
    expect(incomplete).toMatchObject({
      overall: {
        state: 'NOT_COMPARABLE', plannedPositiveCount: 2, measuredCount: 1,
        noScoreByReason: { MISSING_OBSERVATION: 1 },
        diagnostic: { state: 'DIAGNOSTIC', denominator: 1, mean: { recall: 0.5 } },
      },
    });
    expect(incomplete?.overall).not.toHaveProperty('mean');

    const nonHit = chunk(irrelevant, 3, 'chunk-1');
    const otherNonHit = chunk(irrelevant, 4, 'chunk-5');
    const otherPair = compareStages(
      scoreStage(second, observed('PRE', [...finalOrder, nonHit, otherNonHit]), 2),
      scoreStage(second, observed('FINAL', [
        { ...nonHit, rank: 1 }, { ...otherNonHit, rank: 2 },
      ], { rawCap: 2 }), 2),
      true,
    );
    expect(summarizeDeltas([labels, second], dimensions, [onlyPair, otherPair], 2)).toMatchObject({
      overall: { state: 'COMPLETE', measuredCount: 2, mean: { recall: -0.25, reciprocalRank: -0.25 } },
    });
  });

  it('cannot replace a common stage result with a wrong-cutoff observation or duplicate it', () => {
    const diagnostic = scoreStage(labels, observed('FINAL', finalOrder), 5);
    expect(() => summarizeStage([labels], dimensions, [diagnostic], 'FINAL', 2))
      .toThrow(/stage or cutoff/i);
    expect(() => summarizeStage([labels], dimensions, [firstFinal(), firstFinal()], 'FINAL', 2))
      .toThrow(/duplicate observation/i);
    expect(() => summarizeStage([], dimensions, [firstFinal()], 'FINAL', 2))
      .toThrow(/outside the fixed inventory/i);
  });

  it('rejects measured stages and deltas with a stale label binding for the same case ID', () => {
    const fixed = scoreStage(labels, observed('FINAL', oldVersionOrder), 2);
    const stalePre = scoreStage(changedPositiveLabels, observed('PRE', [
      chunk(irrelevant, 1), chunk(supporting, 2), chunk(oldPrimary, 3, 'p-v1'),
    ]), 2);
    const staleFinal = scoreStage(changedPositiveLabels, observed('FINAL', [
      ...oldVersionOrder, chunk(irrelevant, 2, 'chunk-1'),
    ], { rawCap: 2 }), 2);
    const staleDelta = compareStages(stalePre, staleFinal, true);

    expect(fixed).toMatchObject({ status: 'MEASURED', quality: zeroQuality });
    expect(staleFinal).toMatchObject({ status: 'MEASURED', quality: { recall: 1, ndcg: 1, reciprocalRank: 1 } });
    expect(staleDelta).toMatchObject({ status: 'MEASURED', quality: { recall: 1, ndcg: 1, reciprocalRank: 1 } });
    expect(() => summarizeStage([labels], dimensions, [staleFinal], 'FINAL', 2))
      .toThrow(/label binding.*fixed case/i);
    expect(() => summarizeDeltas([labels], dimensions, [staleDelta], 2))
      .toThrow(/label binding.*fixed case/i);
  });

  it('pairs and aggregates identical judgments regardless of corpus, grade or dimension array order', () => {
    const reordered = {
      ...labels,
      judgedCorpus: labels.judgedCorpus.toReversed(),
      positives: labels.positives.toReversed(),
      dimensions: labels.dimensions.toReversed(),
    } satisfies CaseLabels;
    const pre = scoreStage(labels, observed('PRE', preOrder), 2);
    const final = scoreStage(reordered, observed('FINAL', finalOrder, { rawCap: 2 }), 2);
    const delta = compareStages(pre, final, true);
    expect(delta).toMatchObject({ status: 'MEASURED', quality: { recall: 0.5 } });
    expect(summarizeStage([labels], dimensions, [final], 'FINAL', 2))
      .toMatchObject({ overall: { state: 'COMPLETE', mean: { recall: 1 } } });
    expect(summarizeDeltas([labels], dimensions, [delta], 2))
      .toMatchObject({ overall: { state: 'COMPLETE', mean: { recall: 0.5 } } });
  });

  it('keeps a fully observed K5 macro as a diagnostic and retains the declared cutoff', () => {
    const diagnostic = scoreStage(labels, observed('FINAL', finalOrder), 5);
    expect(summarizeStage([labels], dimensions, [diagnostic], 'FINAL', 5)).toMatchObject({
      stage: 'FINAL', cutoff: 5,
      overall: {
        state: 'DIAGNOSTIC', measuredCount: 1,
        diagnostic: { state: 'DIAGNOSTIC', denominator: 1, plannedPositiveCount: 1, mean: { recall: 1 } },
      },
    });
  });
});
