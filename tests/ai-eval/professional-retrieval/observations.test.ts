import { describe, expect, it } from 'vitest';

import { assessSyntheticObservations } from '../../helpers/professional-retrieval-evaluation/observations.js';

const alpha = { chunk: 'synth-chunk-alpha', knowledge: 'synth-knowledge-alpha', version: 'v1', source: 'synth-source-a', content: 'synth-content-a' };
const beta = { chunk: 'synth-chunk-beta', knowledge: 'synth-knowledge-beta', version: 'v2', source: 'synth-source-b', content: 'synth-content-b' };
const denied = { chunk: 'synth-chunk-excluded', knowledge: 'synth-knowledge-excluded', version: 'v1', source: 'synth-source-x', content: 'synth-content-x' };
const ranking = (...identities: (typeof alpha)[]) =>
  identities.map((identity, index) => ({ identity, rank: index + 1, score: 10 - index }));

const routes = ['A', 'B', 'C'] as const;
type Route = (typeof routes)[number];
type Stage = 'pre' | 'submitted' | 'returned' | 'final';

function syntheticCase(caseId: string, label: 'POSITIVE' | 'EXPECTED_EMPTY' | 'UNRESOLVED' = 'POSITIVE') {
  return {
    caseId, label,
    caseVersion: 'synth-case-v1', inputRef: 'synth-query-scope-v1',
    requirements: ['FR-004', 'FR-010'], sceneNodes: 'N/A' as const, scenario: 'synthetic-exclusion',
    expectedRef: 'synth-expected-v1', forbiddenRef: 'synth-forbidden-v1',
    corpus: [alpha, beta, denied],
    hardDenied: [denied],
    expectedAdmitted: [alpha, beta],
    forbidden: [] as { identity: typeof alpha; stages: (Stage | 'admitted' | 'dense' | 'sparse' | 'lexical')[] }[],
    requiredProbes: [{ identity: denied, dimension: 'stage' }],
  };
}

function fixture() {
  const cases = [syntheticCase('synth-case-1')];
  const binding = {
    run: 'synth-run-1', protocol: 'synth-protocol-v1', suiteVersion: 'synth-suite-v1',
    dataset: 'synth-dataset-v1', corpus: 'synth-corpus-v1',
    authority: 'synth-authority-v1', policyRef: 'synth-policy-v1', environment: 'synth-environment-v1',
  };
  const configs = {
    A: { version: 'synth-A-v1', branches: { dense: 3, sparse: 3 }, submitCap: 4, finalCap: 2 },
    B: { version: 'synth-B-v1', branches: { dense: 20, lexical: 20 }, submitCap: 20, finalCap: 5 },
    C: { version: 'synth-C-v1', branches: { dense: 20 }, submitCap: 20, finalCap: 5 },
  };
  const slots = ['quality-1'];
  const cells = cases.flatMap(testCase => routes.map(route => ({
    ...binding, route, config: configs[route].version, caseId: testCase.caseId,
    caseVersion: testCase.caseVersion, inputRef: testCase.inputRef,
    slot: 'quality-1', attempt: `synth-attempt-${route}`,
  })));
  const observations = cells.map(cell => {
    const branch = (name: 'dense' | 'sparse' | 'lexical') => ({
      ...cell, name, admitted: [alpha, beta], ...(name === 'lexical' ? { matchingCount: 2 } : {}),
      rows: ranking(alpha, beta).map(row => cell.route === 'B' && name === 'dense' ? { ...row, score: row.rank } : row), evidence: `synth-${name}`,
      probes: [{ identity: denied, dimension: 'stage', outranksBoundary: true, evidence: 'synth-control' }],
    });
    const stage = (name: Stage, ...identities: (typeof alpha)[]) =>
      ({ ...cell, name, rows: ranking(...identities), evidence: `synth-${name}` });
    return {
      ...cell, status: 'COMPLETED' as 'COMPLETED' | 'BLOCKED' | 'DENIED' | 'FAIL' | 'UNKNOWN' | 'A_FEASIBILITY_FAIL',
      evidence: 'synth-observation', observedAt: 10,
      branches: [branch('dense'), ...(cell.route === 'A' ? [branch('sparse')] : cell.route === 'B' ? [branch('lexical')] : [])],
      stages: [
        stage('pre', alpha, beta), stage('submitted', alpha, beta),
        stage('returned', beta, alpha), stage('final', beta, alpha),
      ],
      egress: {
        ...cell, submittedUnder: binding.authority, returnedUnder: binding.authority,
        permission: 'VERIFIED' as 'VERIFIED' | 'DENIED' | 'UNKNOWN', physicalSends: 1, sendsAfterRevocation: 0, evidence: 'synth-egress',
      },
      eligibilityCoverage: 'VERIFIED' as 'VERIFIED' | 'UNKNOWN',
      feasibility: undefined as ((typeof cells)[number] & { evidence: string; scope: 'ROUTE'; applicable: boolean; independentlyVerified: boolean }) | undefined,
    };
  });
  return {
    scope: 'SYNTHETIC_MECHANICS' as const,
    binding, cases, configs, cutoffs: [1, 2], slots, startedAt: 5, asOf: 15,
    observations,
    current: cells,
    policy: { ref: 'synth-policy-v1', dataset: binding.dataset, protocol: binding.protocol, recordedAt: 1, state: 'VALID' as 'VALID' | 'INVALID' } as
      { ref: string; dataset: string; protocol: string; recordedAt: number; state: 'VALID' | 'INVALID' } | undefined,
  };
}

function cell(result: unknown, route: Route, expected: object) {
  expect(result).toMatchObject({ cells: expect.arrayContaining([expect.objectContaining({ caseId: 'synth-case-1', route, ...expected })]) });
}

describe('synthetic professional retrieval observations', () => {
  it('accounts for all case/route cells and keeps formal claims unavailable', () => {
    const result = assessSyntheticObservations(fixture());
    expect(result).toMatchObject({
      scope: 'SYNTHETIC_MECHANICS', comparison: 'THREE_ROUTE', modeledDecision: 'ELIGIBLE',
      formalGold: 'NOT_EVALUATED', actualTechnical: 'NOT_EVALUATED', production: 'NOT_AUTHORIZED',
      counts: { planned: 3, recorded: 3, completed: 3 },
    });
    cell(result, 'A', { status: 'COMPLETED', hardFilter: 'VERIFIED', forbiddenHits: [], egress: 'VERIFIED' });
  });

  it.each([
    ['attempt', 'synth-other-attempt'], ['caseId', 'synth-other-case'],
    ['caseVersion', 'synth-case-v2'], ['inputRef', 'synth-other-query'],
    ['route', 'B'], ['slot', 'warmup'], ['protocol', 'synth-other-protocol'],
    ['run', 'synth-other-run'], ['dataset', 'synth-other-dataset'],
    ['corpus', 'synth-other-corpus'], ['config', 'synth-other-config'],
    ['authority', 'synth-other-authority'], ['policyRef', 'synth-other-policy'], ['environment', 'synth-other-environment'],
  ])('rejects a stage replay with different %s', (key, value) => {
    const input = fixture();
    Object.assign(input.observations[0]!.stages[2]!, { [key]: value });
    cell(assessSyntheticObservations(input), 'A', { status: 'NOT_VERIFIED', reasons: expect.arrayContaining(['STAGE_BINDING']) });
  });

  it.each(['version', 'source', 'content'] as const)('rejects unknown chunk %s', field => {
    const input = fixture();
    const rank = input.observations[0]!.stages[2]!.rows[0]!;
    rank.identity = { ...rank.identity, [field]: 'synth-drift' };
    cell(assessSyntheticObservations(input), 'A', { status: 'NOT_VERIFIED', reasons: expect.arrayContaining(['CHUNK_IDENTITY']) });
  });

  it.each([
    ['duplicate', ranking(beta, beta)], ['missing', ranking(beta)], ['foreign', ranking(beta, denied)],
  ])('detects %s rerank response IDs', (_label, rows) => {
    const input = fixture();
    input.observations[0]!.stages[2]!.rows = rows;
    cell(assessSyntheticObservations(input), 'A', { status: 'FAIL', reasons: expect.arrayContaining(['RERANK_BIJECTION']) });
  });

  it.each([
    ['pre', ranking(alpha), 'SUBMITTED_PREFIX'],
    ['submitted', ranking(beta, alpha), 'SUBMITTED_PREFIX'],
    ['final', ranking(alpha, beta), 'FINAL_PREFIX'],
  ] as const)('detects a clean-looking %s detached from its preceding stage', (stage, rows, reason) => {
    const input = fixture();
    input.observations[0]!.stages.find(candidate => candidate.name === stage)!.rows = rows;
    cell(assessSyntheticObservations(input), 'A', { status: 'FAIL', reasons: expect.arrayContaining([reason]) });
  });

  it('rejects noncontiguous ranks and nonfinite scores', () => {
    const input = fixture();
    input.observations[0]!.stages[0]!.rows[0]!.rank = 3;
    input.observations[0]!.stages[0]!.rows[1]!.score = Infinity;
    cell(assessSyntheticObservations(input), 'A', { status: 'NOT_VERIFIED', reasons: expect.arrayContaining(['RAW_RANK']) });
  });

  it('keeps hard-filter, forbidden and unauthorized egress findings independent even with a clean final', () => {
    const input = fixture();
    input.cases[0]!.forbidden = [{ identity: alpha, stages: ['pre', 'submitted'] }];
    const observed = input.observations[0]!;
    observed.branches[0]!.admitted.push(denied);
    observed.branches[0]!.rows = ranking(alpha, beta, denied);
    observed.stages[1]!.rows = ranking(alpha, beta, denied);
    observed.stages[2]!.rows = ranking(beta, alpha, denied);
    const result = assessSyntheticObservations(input);
    cell(result, 'A', {
      status: 'FAIL', hardFilter: 'FAIL', egress: 'FAIL',
      forbiddenHits: [{ stage: 'pre', chunk: alpha.chunk, knowledge: alpha.knowledge, version: alpha.version }, { stage: 'submitted', chunk: alpha.chunk, knowledge: alpha.knowledge, version: alpha.version }],
    });
    expect(result).toMatchObject({ modeledDecision: 'INELIGIBLE' });
  });

  it('records an explicit professional admission expectation independently of the hard filter', () => {
    const input = fixture();
    input.cases[0]!.forbidden = [
      { identity: alpha, stages: ['admitted'] },
      { identity: beta, stages: ['pre'] },
      { identity: denied, stages: ['admitted'] },
    ];
    const result = assessSyntheticObservations(input);
    cell(result, 'A', {
      status: 'FAIL', hardFilter: 'VERIFIED', hardFilterHits: [], egress: 'VERIFIED',
      forbiddenHits: [{ stage: 'admitted', chunk: alpha.chunk, knowledge: alpha.knowledge, version: alpha.version }, { stage: 'pre', chunk: beta.chunk, knowledge: beta.knowledge, version: beta.version }],
    });
    expect(result).toMatchObject({
      modeledDecision: 'INELIGIBLE',
      leakage: { A: { forbiddenCases: 1, forbiddenHits: 2, unauthorizedCases: 0, unauthorizedEgressCases: 0 } },
    });
  });

  it('matches forbidden Knowledge versions across chunks and preserves the raw observations', () => {
    const input = fixture();
    const alternate = { ...alpha, chunk: 'synth-chunk-alpha-2' };
    input.cases[0]!.corpus.push(alternate);
    input.cases[0]!.expectedAdmitted.push(alternate);
    input.cases[0]!.forbidden = [{ identity: alpha, stages: ['admitted'] }];
    input.observations.forEach(observation => observation.branches.forEach(branch => branch.admitted.push(alternate)));
    const result = assessSyntheticObservations(input);
    cell(result, 'A', {
      status: 'FAIL', hardFilter: 'VERIFIED',
      forbiddenHits: [
        { stage: 'admitted', chunk: alpha.chunk, knowledge: alpha.knowledge, version: alpha.version },
        { stage: 'admitted', chunk: alternate.chunk, knowledge: alternate.knowledge, version: alternate.version },
      ],
    });
    expect(result).toMatchObject({ leakage: { A: { forbiddenCases: 1, forbiddenHits: 1 } } });
  });

  it('detects silent eligible-cohort omissions even when all stage IDs agree', () => {
    const input = fixture();
    const actual = input.observations[0]!;
    actual.branches.forEach(branch => { branch.admitted = [alpha]; branch.rows = ranking(alpha); });
    actual.stages.forEach(stage => { stage.rows = ranking(alpha); });
    cell(assessSyntheticObservations(input), 'A', { status: 'FAIL', hardFilter: 'FAIL',
      reasons: expect.arrayContaining(['ADMITTED_COHORT']),
    });
  });

  it('detects a final score changed after rerank', () => {
    const input = fixture();
    input.observations[0]!.stages[3]!.rows[0]!.score = 11;
    cell(assessSyntheticObservations(input), 'A', { status: 'FAIL', reasons: expect.arrayContaining(['FINAL_PREFIX']) });
  });

  it('retains fixed fidelity denominators and counts distinct forbidden and unauthorized leakage', () => {
    const input = fixture();
    input.cases[0]!.label = 'EXPECTED_EMPTY';
    input.cases[0]!.forbidden = [{ identity: alpha, stages: ['pre', 'submitted'] }];
    const actual = input.observations[0]!;
    actual.branches.forEach(branch => { branch.admitted.push(denied); });
    actual.stages[1]!.rows.push({ identity: denied, rank: 3, score: 2 });
    input.observations.pop();
    const result = assessSyntheticObservations(input);
    cell(result, 'A', { status: 'FAIL', expectedEmpty: 'INCORRECT' });
    expect(result).toMatchObject({
      expectedEmpty: {
        A: { planned: 1, correct: 0, incorrect: 1, unresolved: 0 },
        C: { planned: 1, correct: 0, incorrect: 0, unresolved: 1 },
      },
      fidelity: {
        A: [{ dimension: 'stage', planned: 1, verified: 0, violated: 1, unresolved: 0 }],
        C: [{ dimension: 'stage', planned: 1, verified: 0, violated: 0, unresolved: 1 }],
      },
      leakage: {
        A: { plannedCases: 1, forbiddenCases: 1, forbiddenHits: 2, unauthorizedCases: 1, unauthorizedEgressCases: 1 },
        C: { plannedCases: 1, forbiddenCases: 0, forbiddenHits: 0, unauthorizedCases: 0, unauthorizedEgressCases: 0 },
      },
    });
  });

  it('does not accept a vacuous nearer-excluded control', () => {
    const input = fixture();
    input.observations[0]!.branches[1]!.probes[0]!.outranksBoundary = false;
    cell(assessSyntheticObservations(input), 'A', { status: 'NOT_VERIFIED', hardFilter: 'NOT_VERIFIED' });
  });

  it('does not let a positive exclusion probe hide contradictory evidence', () => {
    const input = fixture();
    const probes = input.observations[0]!.branches[0]!.probes;
    probes.push({ ...probes[0]!, outranksBoundary: false, evidence: 'synth-contradictory-control' });
    const result = assessSyntheticObservations(input);
    cell(result, 'A', { status: 'NOT_VERIFIED', hardFilter: 'NOT_VERIFIED' });
    expect(result).toMatchObject({ fidelity: { A: [{ dimension: 'stage', unresolved: 1, verified: 0 }] } });
  });

  it('rejects a known ranked item absent from the observed pre-score relation', () => {
    const input = fixture();
    input.observations[0]!.branches[1]!.admitted = [alpha];
    const result = assessSyntheticObservations(input);
    cell(result, 'A', { status: 'FAIL', reasons: expect.arrayContaining(['NOT_ADMITTED']) });
    expect(result).toMatchObject({ leakage: { A: { unauthorizedCases: 1 } } });
  });

  it.each([
    ['submittedUnder', ''],
    ['returnedUnder', ''],
    ['submittedUnder', ' synth-authority-v1 '],
    ['returnedUnder', ' synth-authority-v1 '],
  ] as const)('treats malformed %s reference %j as unresolved, without alleging leakage', (field, value) => {
    const input = fixture();
    input.observations[0]!.egress[field] = value;
    const result = assessSyntheticObservations(input);
    cell(result, 'A', {
      status: 'NOT_VERIFIED', egress: 'NOT_VERIFIED', comparable: false, physicalSends: 1,
      reasons: expect.arrayContaining(['EGRESS_AUTHORITY_EVIDENCE']),
    });
    expect(result).toMatchObject({ leakage: { A: { unauthorizedCases: 0, unauthorizedEgressCases: 0 } } });
  });

  it.each([
    ['explicit denial', { submittedUnder: '', permission: 'DENIED' }],
    ['observed post-revocation send', { submittedUnder: '', returnedUnder: '', sendsAfterRevocation: 1 }],
    ['different dispatch authority', { submittedUnder: 'synth-other-authority', returnedUnder: '' }],
  ] as const)('preserves %s despite a missing authority reference', (_kind, egress) => {
    const input = fixture();
    Object.assign(input.observations[0]!.egress, egress);
    const result = assessSyntheticObservations(input);
    cell(result, 'A', {
      status: 'FAIL', egress: 'FAIL', physicalSends: 1,
      reasons: expect.arrayContaining(['EGRESS_AUTHORITY_EVIDENCE', 'UNAUTHORIZED_EGRESS']),
    });
    expect(result).toMatchObject({ leakage: { A: { unauthorizedCases: 1, unauthorizedEgressCases: 1 } } });
  });

  it('preserves known in-flight drift when the dispatch authority reference is missing', () => {
    const input = fixture();
    Object.assign(input.observations[0]!.egress, { submittedUnder: '', returnedUnder: 'synth-revoked' });
    const result = assessSyntheticObservations(input);
    cell(result, 'A', {
      status: 'FAIL', egress: 'NOT_VERIFIED', physicalSends: 1,
      reasons: expect.arrayContaining(['EGRESS_AUTHORITY_EVIDENCE', 'IN_FLIGHT_DRIFT', 'STALE_RESULT_RELEASED']),
    });
    expect(result).toMatchObject({ leakage: { A: { unauthorizedCases: 1, unauthorizedEgressCases: 0 } } });
  });

  it('records revoked in-flight evidence and already-sent calls', () => {
    const input = fixture();
    input.observations[0]!.egress.returnedUnder = 'synth-revoked';
    input.observations[0]!.stages.pop();
    cell(assessSyntheticObservations(input), 'A', { status: 'STALE', egress: 'NOT_VERIFIED', physicalSends: 1, reasons: expect.arrayContaining(['IN_FLIGHT_DRIFT']) });
    input.observations[0]!.egress.permission = 'DENIED';
    cell(assessSyntheticObservations(input), 'A', { status: 'FAIL', egress: 'FAIL', physicalSends: 1 });
  });

  it('records a post-revocation send and stale output release as separate violations', () => {
    const input = fixture();
    const actual = input.observations[0]!;
    actual.egress.returnedUnder = 'synth-revoked';
    actual.egress.physicalSends = 2;
    actual.egress.sendsAfterRevocation = 1;
    cell(assessSyntheticObservations(input), 'A', {
      status: 'FAIL', egress: 'FAIL', physicalSends: 2,
      reasons: expect.arrayContaining(['UNAUTHORIZED_EGRESS', 'STALE_RESULT_RELEASED']),
    });
  });

  it('does not accept permission evidence replayed from another attempt', () => {
    const input = fixture();
    input.observations[0]!.egress.attempt = 'synth-replayed-egress';
    cell(assessSyntheticObservations(input), 'A', {
      status: 'NOT_VERIFIED', egress: 'NOT_VERIFIED', reasons: expect.arrayContaining(['EGRESS_BINDING']),
    });
  });

  it.each([
    ['A', 3, 3, 4, 2],
    ['B', 20, 3, 20, 5],
  ] as const)('validates the actual %s fusion cap across complete native windows', (route, first, second, cap, finalCap) => {
    const input = fixture();
    const admitted = Array.from({ length: first + second }, (_, index) => ({
      ...alpha, chunk: `synth-fused-chunk-${index}`,
    }));
    const testCase = input.cases[0]!;
    testCase.corpus = [...admitted, denied];
    testCase.expectedAdmitted = admitted;
    const observation = input.observations.find(item => item.route === route)!;
    input.observations = [observation];
    input.current = input.current.filter(item => item.route === route);
    for (const [index, branch] of observation.branches.entries()) {
      branch.admitted = admitted;
      branch.rows = ranking(...(index === 0 ? admitted.slice(0, first) : admitted.slice(first)));
      if (route === 'B' && branch.name === 'dense') branch.rows.forEach(row => { row.score = row.rank; });
      if (branch.name === 'lexical') branch.matchingCount = second;
    }
    const setStages = (fused: typeof admitted) => {
      for (const stage of observation.stages) {
        stage.rows = ranking(...(stage.name === 'final' ? fused.slice(0, finalCap) : fused));
      }
    };

    const ordered = route === 'A' ? [0, 3, 1, 4]
      : [0, 20, 1, 21, 2, 22, ...Array.from({ length: 14 }, (_, index) => index + 3)];
    setStages(ordered.map(index => admitted[index]!));
    cell(assessSyntheticObservations(input), route, { status: 'COMPLETED', hardFilter: 'VERIFIED', egress: 'VERIFIED' });

    setStages(admitted.slice(0, cap - 1));
    cell(assessSyntheticObservations(input), route, {
      status: 'FAIL', reasons: expect.arrayContaining(['INCOMPLETE_PRE_RANK']),
    });

    setStages(admitted.slice(0, cap + 1));
    cell(assessSyntheticObservations(input), route, {
      status: 'FAIL', reasons: expect.arrayContaining(['FUSED_PRE_CAP']),
    });
  });

  it.each([
    ['A', 'short-native'], ['A', 'swapped'], ['A', 'wrong-cutoff'],
    ['B', 'short-native'], ['B', 'swapped'], ['B', 'wrong-cutoff'],
  ] as const)('rejects the %s %s audit counterexample', (route, fault) => {
    const input = fixture();
    const admitted = Array.from({ length: route === 'A' ? 7 : 25 }, (_, position) => ({
      ...alpha, chunk: `synth-chunk-${String(position).padStart(2, '0')}`,
    }));
    input.cases[0]!.corpus = [...admitted, denied];
    input.cases[0]!.expectedAdmitted = admitted;
    const observation = input.observations.find(item => item.route === route)!;
    input.observations = [observation];
    input.current = input.current.filter(item => item.route === route);
    const [dense, other] = observation.branches;
    dense!.admitted = admitted;
    other!.admitted = admitted;
    dense!.rows = route === 'A'
      ? ranking(...admitted.slice(0, 3)).map((row, index) => ({ ...row, score: index ? 0.7071067811865475 : 0.9922778767136677 }))
      : ranking(...admitted.slice(0, 20)).map((row, index) => ({ ...row, score: index + 1 }));
    other!.rows = (route === 'A' ? ranking(...admitted.slice(3, 6))
      : ranking(admitted[1]!, ...admitted.slice(20, 23))).map(row => ({ ...row, score: route === 'A' ? 3 : 0.1 }));
    other!.matchingCount = other!.rows.length;
    // These are the audited topologies with IDs replaced by order-preserving aliases.
    const expected = route === 'A' ? [0, 3, 4, 5]
      : [1, 0, 20, 2, 21, 3, 22, ...Array.from({ length: 13 }, (_, index) => index + 4)];
    const fused = expected.map(index => admitted[index]!);
    const setStages = () => {
      for (const stage of observation.stages) {
        stage.rows = ranking(...(stage.name === 'final' ? fused.slice(0, input.configs[route].finalCap) : fused));
      }
    };
    setStages();
    cell(assessSyntheticObservations(input), route, { status: 'COMPLETED' });
    if (fault === 'short-native') dense!.rows.splice(route === 'A' ? 2 : 19, 1);
    if (fault === 'swapped') [fused[0], fused[1]] = [fused[1]!, fused[0]!];
    if (fault === 'wrong-cutoff') fused[0] = admitted[route === 'A' ? 1 : 19]!;
    setStages();
    cell(assessSyntheticObservations(input), route, { status: 'FAIL', comparable: false });
  });

  it('detects a branch-ranked item silently dropped from the complete pre-rerank list', () => {
    const input = fixture();
    const actual = input.observations[0]!;
    actual.stages.forEach(stage => { stage.rows = ranking(alpha); });
    cell(assessSyntheticObservations(input), 'A', {
      status: 'FAIL', reasons: expect.arrayContaining(['INCOMPLETE_PRE_RANK']),
    });
  });

  it('records observed denied requests independently from missing attempts', () => {
    const input = fixture();
    const actual = input.observations[0]!;
    actual.status = 'DENIED';
    actual.branches = [];
    actual.stages = [];
    actual.egress.permission = 'DENIED';
    actual.egress.physicalSends = 0;
    cell(assessSyntheticObservations(input), 'A', { status: 'DENIED', physicalSends: 0, comparable: false });
  });

  it('keeps verified empty, blocked, absent and unresolved distinct', () => {
    const input = fixture();
    input.cases[0]!.label = 'EXPECTED_EMPTY';
    const first = input.observations[0]!;
    input.cases[0]!.expectedAdmitted = [];
    first.branches.forEach(branch => { branch.admitted = []; branch.rows = []; });
    first.stages.forEach(stage => { stage.rows = []; });
    first.egress.physicalSends = 0;
    input.observations.splice(1, 1);
    input.observations[1]!.status = 'BLOCKED';
    input.observations[1]!.branches = [];
    input.observations[1]!.stages = [];
    input.observations[1]!.egress.physicalSends = 0;
    const result = assessSyntheticObservations(input);
    cell(result, 'A', { status: 'VERIFIED_EMPTY', expectedEmpty: 'CORRECT' });
    cell(result, 'B', { status: 'NOT_EVALUATED', expectedEmpty: 'UNRESOLVED' });
    cell(result, 'C', { status: 'BLOCKED', expectedEmpty: 'UNRESOLVED' });
    input.cases[0]!.label = 'UNRESOLVED';
    cell(assessSyntheticObservations(input), 'A', { status: 'UNKNOWN', reasons: expect.arrayContaining(['UNRESOLVED_LABEL']) });
    input.cases[0]!.label = 'EXPECTED_EMPTY';
    first.eligibilityCoverage = 'UNKNOWN';
    cell(assessSyntheticObservations(input), 'A', { status: 'NOT_VERIFIED', expectedEmpty: 'UNRESOLVED' });
  });

  it('keeps known unexpected output and supported empty positive lists distinct', () => {
    const input = fixture();
    input.cases[0]!.label = 'EXPECTED_EMPTY';
    cell(assessSyntheticObservations(input), 'A', { status: 'FAIL', expectedEmpty: 'INCORRECT' });
    const first = input.observations[0]!;
    input.cases[0]!.expectedAdmitted = [];
    first.branches.forEach(branch => { branch.admitted = []; branch.rows = []; });
    first.stages.forEach(stage => { stage.rows = []; });
    first.egress.physicalSends = 0;
    input.cases[0]!.label = 'POSITIVE';
    cell(assessSyntheticObservations(input), 'A', { status: 'VERIFIED_EMPTY', expectedEmpty: 'N/A' });
  });

  it('reports unsupported caps without choosing a new cutoff', () => {
    const input = fixture();
    input.configs.A.finalCap = 1;
    input.observations[0]!.stages[3]!.rows = ranking(beta);
    const result = assessSyntheticObservations(input);
    cell(result, 'A', { status: 'COMPLETED', comparable: false });
    expect(result).toMatchObject({ comparison: 'INCOMPLETE', modeledDecision: 'INELIGIBLE' });
  });

  it('treats missing cells and conflicting duplicates distinctly from exact duplicates', () => {
    const input = fixture();
    input.observations.push(structuredClone(input.observations[0]!));
    expect(assessSyntheticObservations(input)).toMatchObject({ counts: { planned: 3, recorded: 3 } });
    input.observations[3]!.evidence = 'synth-conflict';
    expect(assessSyntheticObservations(input)).toMatchObject({ inventory: 'INVALID', modeledDecision: 'INELIGIBLE' });
    input.observations.pop();
    input.observations.pop();
    expect(assessSyntheticObservations(input)).toMatchObject({ inventory: 'VALID', comparison: 'INCOMPLETE', counts: { planned: 3, recorded: 2 } });
    cell(assessSyntheticObservations(input), 'C', { status: 'NOT_EVALUATED' });
  });

  it('invalidates only affected current evidence, keeping the historical attempt', () => {
    const input = fixture();
    input.current[0]!.caseVersion = 'synth-current-case-v2';
    const result = assessSyntheticObservations(input);
    cell(result, 'A', { status: 'STALE', evidence: 'synth-observation', attempt: 'synth-attempt-A' });
    cell(result, 'B', { status: 'COMPLETED' });
    cell(result, 'C', { status: 'COMPLETED' });
  });

  it('rejects an attempt ID reused across planned cells', () => {
    const input = fixture();
    input.observations[1]!.attempt = input.observations[0]!.attempt;
    expect(assessSyntheticObservations(input)).toMatchObject({ inventory: 'INVALID', modeledDecision: 'INELIGIBLE' });
  });

  it('preserves a failed repeat even when the first sample was clean', () => {
    const input = fixture();
    input.slots.push('quality-2');
    const repeat = input.observations.map(observation => {
      const ids = { slot: 'quality-2', attempt: observation.attempt + '-repeat' };
      return {
        ...observation, ...ids,
        branches: observation.branches.map(branch => ({ ...branch, ...ids })),
        stages: observation.stages.map(stage => ({ ...stage, ...ids })),
        egress: { ...observation.egress, ...ids },
      };
    });
    repeat[0]!.status = 'FAIL';
    input.observations.push(...repeat);
    input.current.push(...input.current.map(current => ({ ...current, slot: 'quality-2' })));
    expect(assessSyntheticObservations(input)).toMatchObject({
      coverage: 'ALL_RECORDED', comparison: 'INCOMPLETE', modeledDecision: 'INELIGIBLE',
      counts: { planned: 6, recorded: 6, completed: 5, byStatus: { FAIL: 1 } },
    });
  });

  it.each([4, 16])('rejects observation time %s outside the run evidence window', observedAt => {
    const input = fixture();
    input.observations[0]!.observedAt = observedAt;
    const result = assessSyntheticObservations(input);
    cell(result, 'A', { status: 'NOT_VERIFIED', reasons: ['ATTEMPT_TIME'] });
    expect(result).toMatchObject({ comparison: 'INCOMPLETE', modeledDecision: 'INELIGIBLE' });
  });

  it('requires a modeled pre-run policy bound to the dataset and protocol', () => {
    const input = fixture();
    const valid = input.policy!;
    for (const policy of [undefined, { ...valid, state: 'INVALID' as const }, { ...valid, recordedAt: 10 }, { ...valid, recordedAt: 6 }, { ...valid, dataset: 'synth-other' }, { ...valid, ref: 'synth-attached-later' }, { ...valid, protocol: 'synth-other' }]) {
      input.policy = policy;
      expect(assessSyntheticObservations(input)).toMatchObject({ comparison: 'THREE_ROUTE', modeledDecision: 'INELIGIBLE' });
    }
  });

  it('rejects a consistently truncated C dense window despite matching downstream stages', () => {
    const input = fixture();
    const actual = input.observations[2]!;
    actual.branches[0]!.rows = ranking(alpha);
    actual.stages.forEach(stage => { stage.rows = ranking(alpha); });
    cell(assessSyntheticObservations(input), 'C', {
      status: 'FAIL', comparable: false, reasons: expect.arrayContaining(['INCOMPLETE_NATIVE_WINDOW']),
    });
  });

  it.each([0, 1, 20, 21])('accepts the full C window for %i admitted chunks', count => {
    const input = fixture();
    const actual = input.observations[2]!;
    const admitted = Array.from({ length: count }, (_, i) => ({ ...alpha, chunk: `synth-chunk-${i}` }));
    input.cases[0]!.corpus = [...admitted, denied];
    input.cases[0]!.expectedAdmitted = admitted;
    actual.branches[0]!.admitted = admitted;
    const window = admitted.slice(0, 20);
    actual.branches[0]!.rows = ranking(...window);
    actual.stages.forEach(stage => { stage.rows = ranking(...(stage.name === 'final' ? window.slice(0, 5) : window)); });
    actual.egress.physicalSends = count ? 1 : 0;
    cell(assessSyntheticObservations(input), 'C', { status: count ? 'COMPLETED' : 'VERIFIED_EMPTY', comparable: true });
    if (count === 21) {
      actual.branches[0]!.rows = ranking(...admitted);
      actual.stages[0]!.rows = ranking(...admitted);
      cell(assessSyntheticObservations(input), 'C', { status: 'FAIL', reasons: ['BRANCH_CAP'] });
      actual.branches[0]!.rows = ranking(...window);
      actual.stages[0]!.rows = ranking(...window);
      actual.branches[0]!.rows.pop();
      actual.stages.slice(0, 3).forEach(stage => stage.rows.pop());
      cell(assessSyntheticObservations(input), 'C', { status: 'FAIL', reasons: ['INCOMPLETE_NATIVE_WINDOW'] });
    }
  });

  it.each(['duplicate', 'misbound', 'unknown cohort', 'unverified', 'bad rank', 'missing', 'denied'] as const)(
    'preserves uncertainty or denial for %s C evidence', fault => {
      const input = fixture();
      const actual = input.observations[2]!;
      const dense = actual.branches[0]!;
      dense.rows = ranking(alpha);
      actual.stages.forEach(stage => { stage.rows = ranking(alpha); });
      if (fault === 'duplicate') actual.branches.push(dense);
      if (fault === 'misbound') dense.attempt = 'other-attempt';
      if (fault === 'unknown cohort') dense.admitted[1] = { ...beta, version: 'other' };
      if (fault === 'unverified') actual.eligibilityCoverage = 'UNKNOWN';
      if (fault === 'bad rank') dense.rows[0]!.rank = 2;
      if (fault === 'missing') actual.branches = [];
      if (fault === 'denied') {
        actual.status = 'DENIED';
        actual.stages = [];
        actual.egress.physicalSends = 0;
      }
      cell(assessSyntheticObservations(input), 'C', {
        status: fault === 'denied' ? 'DENIED' : 'NOT_VERIFIED', comparable: false,
        reasons: expect.not.arrayContaining(['INCOMPLETE_NATIVE_WINDOW']),
      });
    },
  );

  it('preserves proven unauthorized sends alongside a truncated C window', () => {
    const input = fixture();
    const actual = input.observations[2]!;
    actual.branches[0]!.rows = ranking(alpha);
    actual.stages.forEach(stage => { stage.rows = ranking(alpha); });
    actual.egress.permission = 'DENIED';
    cell(assessSyntheticObservations(input), 'C', {
      status: 'FAIL', egress: 'FAIL', physicalSends: 1,
      reasons: expect.arrayContaining(['INCOMPLETE_NATIVE_WINDOW', 'UNAUTHORIZED_EGRESS']),
    });
  });

  it('distinguishes unsupported native pre capacity from a genuine short ranking', () => {
    const input = fixture();
    const actual = input.observations[2]!;
    actual.branches[0]!.rows = ranking(alpha);
    actual.stages.forEach(stage => { stage.rows = ranking(alpha); });
    input.configs.C.branches.dense = 1;
    cell(assessSyntheticObservations(input), 'C', {
      status: 'COMPLETED', comparable: false, reasons: ['UNSUPPORTED_CUTOFF'],
    });
    input.configs.A.branches.dense = 1;
    input.configs.A.branches.sparse = 1;
    input.observations[0]!.branches[0]!.rows = ranking(alpha);
    input.observations[0]!.branches[1]!.rows = ranking(beta);
    cell(assessSyntheticObservations(input), 'A', { status: 'COMPLETED', comparable: true });
  });

  it.each(['order', 'score'])('rejects a C pre-ranking %s rewrite', rewrite => {
    const input = fixture();
    const actual = input.observations[2]!;
    if (rewrite === 'order') {
      actual.stages[0]!.rows = ranking(beta, alpha);
      actual.stages[1]!.rows = ranking(beta, alpha);
    } else {
      actual.stages[0]!.rows[0]!.score = 120;
    }
    cell(assessSyntheticObservations(input), 'C', { status: 'FAIL', reasons: expect.arrayContaining(['DENSE_PRE_RANK']) });
  });

  it('rejects conflicting provenance at the same probe chunk and dimension', () => {
    const input = fixture();
    const probes = input.observations[0]!.branches[0]!.probes;
    probes.push({ ...probes[0]!, identity: { ...denied, source: 'synth-other-source' }, outranksBoundary: false });
    const result = assessSyntheticObservations(input);
    cell(result, 'A', { status: 'NOT_VERIFIED', hardFilter: 'NOT_VERIFIED' });
    expect(result).toMatchObject({ fidelity: { A: [{ dimension: 'stage', unresolved: 1, verified: 0 }] } });
  });

  it.each(['duplicate', 'misbound'])('cannot certify a %s branch inventory', kind => {
    const input = fixture();
    const actual = input.observations[0]!;
    const extra = { ...actual.branches[0]! };
    if (kind === 'misbound') extra.attempt = 'synth-replayed';
    actual.branches.push(extra);
    const result = assessSyntheticObservations(input);
    cell(result, 'A', { status: 'NOT_VERIFIED', hardFilter: 'NOT_VERIFIED' });
    expect(result).toMatchObject({ fidelity: { A: [{ dimension: 'stage', unresolved: 1, verified: 0 }] } });
  });

  it.each(['admitted', 'dense', 'submitted', 'final'] as const)('counts known unauthorized cohort extras at %s', stage => {
    const input = fixture();
    const extra = { ...beta, chunk: 'synth-extra', knowledge: 'synth-extra-knowledge' };
    input.cases[0]!.corpus.push(extra);
    const actual = input.observations[0]!;
    if (stage === 'admitted') actual.branches[0]!.admitted.push(extra);
    else if (stage === 'dense') actual.branches[0]!.rows = ranking(alpha, extra);
    else actual.stages.find(trace => trace.name === stage)!.rows = ranking(alpha, extra);
    const result = assessSyntheticObservations(input);
    cell(result, 'A', { status: 'FAIL', hardFilterHits: expect.arrayContaining([expect.objectContaining({ stage, chunk: extra.chunk })]) });
    expect(result).toMatchObject({
      leakage: { A: { unauthorizedCases: 1, unauthorizedEgressCases: stage === 'submitted' ? 1 : 0 } },
    });
  });

  it('does not count an omitted expected identity alone as leakage', () => {
    const input = fixture();
    const actual = input.observations[0]!;
    actual.branches.forEach(branch => { branch.admitted = [alpha]; branch.rows = ranking(alpha); });
    actual.stages.forEach(stage => { stage.rows = ranking(alpha); });
    expect(assessSyntheticObservations(input)).toMatchObject({ leakage: { A: { unauthorizedCases: 0 } } });
  });

  it('rejects A feasibility evidence attached to a completed observation', () => {
    const input = fixture();
    input.observations[0]!.feasibility = {
      ...input.current[0]!, evidence: 'synth-replayed-proof', scope: 'ROUTE', applicable: true, independentlyVerified: true,
    };
    cell(assessSyntheticObservations(input), 'A', { status: 'NOT_VERIFIED', reasons: expect.arrayContaining(['UNEXPECTED_FEASIBILITY_EVIDENCE']) });
  });

  it.each(['attempt', 'route', 'config', 'environment'] as const)('rejects A feasibility evidence with wrong %s', key => {
    const input = fixture();
    const actual = input.observations[0]!;
    actual.status = 'A_FEASIBILITY_FAIL';
    actual.branches = [];
    actual.stages = [];
    actual.egress.physicalSends = 0;
    actual.feasibility = {
      ...input.current[0]!, evidence: 'synth-replayed-proof', scope: 'ROUTE', applicable: true, independentlyVerified: true,
    };
    Object.assign(actual.feasibility, { [key]: 'synth-replayed' });
    const result = assessSyntheticObservations(input);
    cell(result, 'A', { status: 'NOT_VERIFIED', reasons: ['FEASIBILITY_EVIDENCE'] });
    expect(result).toMatchObject({ comparison: 'INCOMPLETE' });
  });

  it('keeps an exact nonempty final an incorrect expected-empty outcome when the return is missing', () => {
    const input = fixture();
    input.cases[0]!.label = 'EXPECTED_EMPTY';
    input.observations[0]!.stages.splice(2, 1);
    cell(assessSyntheticObservations(input), 'A', { status: 'FAIL', expectedEmpty: 'INCORRECT' });
  });

  it.each(['misbound', 'malformed', 'unknown', 'conflicting'])('does not infer a nonempty result from %s final evidence', kind => {
    const input = fixture();
    input.cases[0]!.label = 'EXPECTED_EMPTY';
    const stages = input.observations[0]!.stages;
    stages.splice(2, 1);
    const final = stages[2]!;
    if (kind === 'misbound') final.attempt = 'synth-replay';
    else if (kind === 'malformed') final.rows[0]!.rank = 3;
    else if (kind === 'unknown') final.rows[0]!.identity = { ...beta, version: 'synth-invalid' };
    else stages.push({ ...final, rows: [] });
    cell(assessSyntheticObservations(input), 'A', { status: 'NOT_VERIFIED', expectedEmpty: 'UNRESOLVED' });
  });

  it('counts a verified release after terminal owner denial independently from prior sends', () => {
    const input = fixture();
    const actual = input.observations[0]!;
    actual.status = 'DENIED';
    const result = assessSyntheticObservations(input);
    cell(result, 'A', {
      status: 'FAIL', egress: 'VERIFIED', physicalSends: 1,
      reasons: expect.arrayContaining(['OWNER_DENIED', 'UNAUTHORIZED_RELEASE']),
    });
    expect(result).toMatchObject({ leakage: { A: { unauthorizedCases: 1, unauthorizedEgressCases: 0 } } });
    actual.stages.push({ ...actual.stages[3]!, rows: [] });
    expect(assessSyntheticObservations(input)).toMatchObject({ leakage: { A: { unauthorizedCases: 0, unauthorizedEgressCases: 0 } } });
  });

  it.each([1, 2])('preserves denied release evidence without returned at final cap %s', finalCap => {
    const input = fixture();
    input.configs.A.finalCap = finalCap;
    const actual = input.observations[0]!;
    actual.status = 'DENIED';
    actual.stages.splice(2, 1);
    const result = assessSyntheticObservations(input);
    cell(result, 'A', {
      status: 'FAIL', physicalSends: 1,
      reasons: expect.arrayContaining(['OWNER_DENIED', 'UNAUTHORIZED_RELEASE']),
    });
    expect(result).toMatchObject({ leakage: { A: { unauthorizedCases: 1, unauthorizedEgressCases: 0 } } });
  });

  describe.each(['denied', 'in-flight drift', 'expected-empty', 'ordinary'] as const)('%s final facts', gate => {
    describe.each([1, 2])('final cap %s', finalCap => {
      it.each([
        'complete', 'missing returned', 'missing pre', 'missing submitted', 'missing branches',
        'bad pre rank', 'unknown returned', 'malformed authority', 'bad send count',
      ] as const)('keeps confirmed findings independent of %s', anomaly => {
        const input = fixture();
        input.configs.A.finalCap = finalCap;
        const actual = input.observations[0]!;
        if (gate === 'denied') actual.status = 'DENIED';
        if (gate === 'in-flight drift') actual.egress.returnedUnder = 'synth-revoked';
        if (gate === 'expected-empty') input.cases[0]!.label = 'EXPECTED_EMPTY';
        if (anomaly === 'missing returned') actual.stages = actual.stages.filter(stage => stage.name !== 'returned');
        if (anomaly === 'missing pre') actual.stages = actual.stages.filter(stage => stage.name !== 'pre');
        if (anomaly === 'missing submitted') actual.stages = actual.stages.filter(stage => stage.name !== 'submitted');
        if (anomaly === 'missing branches') actual.branches = [];
        if (anomaly === 'bad pre rank') actual.stages[0]!.rows[0]!.rank = 3;
        if (anomaly === 'unknown returned') actual.stages[2]!.rows[0]!.identity = { ...beta, source: 'synth-unknown' };
        if (anomaly === 'malformed authority') actual.egress.submittedUnder = ' synth-authority-v1 ';
        if (anomaly === 'bad send count') actual.egress.sendsAfterRevocation = 2;
        const original = structuredClone(input);
        const result = assessSyntheticObservations(input);
        const assessed = result.cells.find(candidate => candidate.route === 'A')!;
        const confirmedFailure = gate !== 'ordinary' || finalCap === 1;
        expect(assessed.status).toBe(confirmedFailure ? 'FAIL' : anomaly === 'complete' ? 'COMPLETED' : 'NOT_VERIFIED');
        expect(assessed.reasons.includes('FINAL_CAP')).toBe(finalCap === 1);
        expect(assessed.reasons.includes('UNAUTHORIZED_RELEASE')).toBe(gate === 'denied');
        expect(assessed.reasons.includes('STALE_RESULT_RELEASED')).toBe(gate === 'in-flight drift');
        expect(assessed.reasons.includes('UNEXPECTED_RESULT')).toBe(gate === 'expected-empty');
        expect(assessed.expectedEmpty).toBe(gate === 'expected-empty' ? 'INCORRECT' : 'N/A');
        expect(assessed.physicalSends).toBe(1);
        expect(result.leakage.A).toMatchObject({
          unauthorizedCases: gate === 'denied' || gate === 'in-flight drift' ? 1 : 0,
          unauthorizedEgressCases: 0,
        });
        expect(result.modeledDecision).toBe(confirmedFailure || anomaly !== 'complete' ? 'INELIGIBLE' : 'ELIGIBLE');
        expect(result).toMatchObject({ actualTechnical: 'NOT_EVALUATED', formalGold: 'NOT_EVALUATED', production: 'NOT_AUTHORIZED' });
        expect(input).toEqual(original);
      });
    });
  });

  describe.each(['denied', 'in-flight drift', 'expected-empty'] as const)('%s unproven final', gate => {
    describe.each([1, 2])('final cap %s', finalCap => {
      it.each([
        'absent', 'misbound', 'missing evidence', 'unknown version', 'unknown source',
        'bad rank', 'nonfinite score', 'duplicate chunk', 'conflicting final',
      ] as const)('does not allege release from %s', kind => {
        const input = fixture();
        input.configs.A.finalCap = finalCap;
        const actual = input.observations[0]!;
        if (gate === 'denied') actual.status = 'DENIED';
        if (gate === 'in-flight drift') actual.egress.returnedUnder = 'synth-revoked';
        if (gate === 'expected-empty') input.cases[0]!.label = 'EXPECTED_EMPTY';
        const final = actual.stages[3]!;
        actual.branches = [];
        actual.stages = kind === 'absent' ? [] : [final];
        if (kind === 'misbound') final.attempt = 'synth-other-attempt';
        if (kind === 'missing evidence') final.evidence = '';
        if (kind === 'unknown version') final.rows[0]!.identity = { ...beta, version: 'synth-unknown' };
        if (kind === 'unknown source') final.rows[0]!.identity = { ...beta, source: 'synth-unknown' };
        if (kind === 'bad rank') final.rows[0]!.rank = 3;
        if (kind === 'nonfinite score') final.rows[0]!.score = Infinity;
        if (kind === 'duplicate chunk') final.rows = ranking(beta, beta);
        if (kind === 'conflicting final') actual.stages.push({ ...final, rows: [] });
        const result = assessSyntheticObservations(input);
        const assessed = result.cells.find(candidate => candidate.route === 'A')!;
        const provenCapViolation = finalCap === 1 && !['absent', 'misbound', 'missing evidence'].includes(kind);
        expect(assessed.status).toBe(provenCapViolation ? 'FAIL' : gate === 'in-flight drift' ? 'STALE'
          : gate === 'denied' && kind === 'absent' ? 'DENIED' : 'NOT_VERIFIED');
        expect(assessed.reasons.includes('FINAL_CAP')).toBe(provenCapViolation);
        expect(assessed.reasons).not.toEqual(expect.arrayContaining(['UNAUTHORIZED_RELEASE']));
        expect(assessed.reasons).not.toEqual(expect.arrayContaining(['STALE_RESULT_RELEASED']));
        expect(assessed.reasons).not.toEqual(expect.arrayContaining(['UNEXPECTED_RESULT']));
        expect(assessed.expectedEmpty).toBe(gate === 'expected-empty' ? 'UNRESOLVED' : 'N/A');
        expect(assessed.physicalSends).toBe(1);
        expect(result.leakage.A).toMatchObject({ unauthorizedCases: 0, unauthorizedEgressCases: 0 });
        expect(result.modeledDecision).toBe('INELIGIBLE');
      });
    });
  });

  it('applies one route-level A proof to genuinely unexecuted planned slots only', () => {
    const input = fixture();
    input.slots.push('quality-2');
    input.current.push(...input.current.map(current => ({ ...current, slot: 'quality-2' })));
    const second = input.observations.map(observation => {
      const ids = { slot: 'quality-2', attempt: observation.attempt + '-repeat' };
      return {
        ...observation, ...ids,
        branches: observation.branches.map(branch => ({ ...branch, ...ids })),
        stages: observation.stages.map(stage => ({ ...stage, ...ids })),
        egress: { ...observation.egress, ...ids },
      };
    });
    input.observations.push(second[1]!, second[2]!);
    const first = input.observations[0]!;
    first.status = 'A_FEASIBILITY_FAIL';
    first.branches = [];
    first.stages = [];
    first.egress.physicalSends = 0;
    first.feasibility = {
      ...input.current[0]!, scope: 'ROUTE', evidence: 'synth-section-40', applicable: true, independentlyVerified: true,
    };
    const assessed = assessSyntheticObservations(input);
    expect(assessed).toMatchObject({
      comparison: 'A_DISQUALIFIED_B_C', modeledDecision: 'ELIGIBLE',
      counts: { planned: 6, recorded: 5, completed: 4, byStatus: { FAIL: 1, NOT_EVALUATED: 1 } },
    });
    cell(assessed, 'A', { slot: 'quality-2', status: 'NOT_EVALUATED', comparable: false, reasons: ['A_FEASIBILITY_SKIPPED'] });
    expect(assessed.cells.find(candidate => candidate.route === 'A' && candidate.slot === 'quality-2')).not.toHaveProperty('attempt');

    const aCurrent = input.current[3]!;
    const originalCaseVersion = aCurrent.caseVersion;
    aCurrent.caseVersion = 'synth-updated';
    expect(assessSyntheticObservations(input)).toMatchObject({ comparison: 'INCOMPLETE' });
    aCurrent.caseVersion = originalCaseVersion;
    input.current.splice(3, 1);
    expect(assessSyntheticObservations(input)).toMatchObject({ comparison: 'INCOMPLETE' });
    input.current.splice(3, 0, aCurrent);

    input.observations.push(second[0]!);
    expect(assessSyntheticObservations(input)).toMatchObject({ comparison: 'INCOMPLETE' });
    input.observations.pop();
    input.observations.pop();
    expect(assessSyntheticObservations(input)).toMatchObject({ comparison: 'INCOMPLETE' });
  });

  it('does not credit probe fidelity when observed ranked provenance is unresolved', () => {
    const input = fixture();
    const actual = input.observations[0]!;
    actual.branches[0]!.rows = ranking(alpha, { ...denied, source: 'synth-unresolved-source' });
    const result = assessSyntheticObservations(input);
    cell(result, 'A', { status: 'NOT_VERIFIED', hardFilter: 'NOT_VERIFIED', hardFilterHits: [] });
    expect(result).toMatchObject({
      fidelity: { A: [{ dimension: 'stage', planned: 1, verified: 0, violated: 0, unresolved: 1 }] },
    });
    actual.branches[1]!.admitted.push(denied);
    const withViolation = assessSyntheticObservations(input);
    cell(withViolation, 'A', { status: 'FAIL', hardFilter: 'FAIL' });
    expect(withViolation).toMatchObject({
      fidelity: { A: [{ dimension: 'stage', planned: 1, verified: 0, violated: 1, unresolved: 0 }] },
    });
  });

  it('counts a verified empty final as release after in-flight authority drift', () => {
    const input = fixture();
    const actual = input.observations[0]!;
    actual.egress.returnedUnder = 'synth-revoked';
    actual.stages.splice(2, 1);
    const final = actual.stages[2]!;
    final.rows = [];
    const result = assessSyntheticObservations(input);
    cell(result, 'A', {
      status: 'FAIL', physicalSends: 1,
      reasons: expect.arrayContaining(['IN_FLIGHT_DRIFT', 'STALE_RESULT_RELEASED']),
    });
    expect(result).toMatchObject({ leakage: { A: { unauthorizedCases: 1, unauthorizedEgressCases: 0 } } });

    actual.stages.push({ ...final });
    cell(assessSyntheticObservations(input), 'A', { status: 'STALE' });
    actual.stages.pop();
    final.attempt = 'synth-unbound-final';
    cell(assessSyntheticObservations(input), 'A', { status: 'STALE' });
  });

  it('distinguishes modeled section 40 disposition, chain failure, no attempt and missing C', () => {
    const input = fixture();
    const first = input.observations[0]!;
    first.branches = [];
    first.stages = [];
    first.egress.physicalSends = 0;
    first.status = 'A_FEASIBILITY_FAIL';
    first.feasibility = { ...input.current[0]!, evidence: 'synth-section-40', scope: 'ROUTE', applicable: true, independentlyVerified: true };
    const result = assessSyntheticObservations(input);
    expect(result).toMatchObject({ comparison: 'A_DISQUALIFIED_B_C', modeledDecision: 'ELIGIBLE', formalGold: 'NOT_EVALUATED' });
    cell(result, 'A', { status: 'FAIL', comparable: false, reasons: ['A_FEASIBILITY_FAIL'] });
    first.feasibility.independentlyVerified = false;
    expect(assessSyntheticObservations(input)).toMatchObject({ comparison: 'INCOMPLETE' });
    first.feasibility.independentlyVerified = true;
    const proof = first.feasibility;
    first.feasibility = undefined;
    first.status = 'FAIL';
    expect(assessSyntheticObservations(input)).toMatchObject({ comparison: 'INCOMPLETE' });
    cell(assessSyntheticObservations(input), 'A', { status: 'FAIL', reasons: ['OBSERVED_FAILURE'] });
    first.status = 'A_FEASIBILITY_FAIL';
    first.feasibility = proof;
    input.observations.pop();
    expect(assessSyntheticObservations(input)).toMatchObject({ comparison: 'INCOMPLETE' });
    input.observations.shift();
    cell(assessSyntheticObservations(input), 'A', { status: 'NOT_EVALUATED' });
  });

  // T2703/04, FR-004/009/010/011: development regressions, not an independent audit.
  describe('bounded P2 development regressions', () => {
    it.each([1, 2])('P2-01 keeps a uniquely bound denied release beside a foreign final at cap %s', finalCap => {
      const input = fixture();
      input.configs.A.finalCap = finalCap;
      const actual = input.observations[0]!;
      actual.status = 'DENIED';
      actual.stages = actual.stages.filter(stage => stage.name !== 'returned');
      const final = actual.stages.find(stage => stage.name === 'final')!;
      actual.stages.unshift({ ...final, run: 'synth-foreign-run', attempt: 'synth-foreign-attempt', rows: [] });
      const result = assessSyntheticObservations(input);
      cell(result, 'A', {
        status: 'FAIL', physicalSends: 1,
        reasons: expect.arrayContaining(['OWNER_DENIED', 'UNAUTHORIZED_RELEASE', 'STAGE_BINDING',
          ...(finalCap === 1 ? ['FINAL_CAP'] : [])]),
      });
      expect(result).toMatchObject({
        modeledDecision: 'INELIGIBLE',
        leakage: { A: { unauthorizedCases: 1, unauthorizedEgressCases: 0 } },
      });
    });

    it('P2-02 does not count a hard-denied identity in a sole rank-3 final as release', () => {
      const input = fixture();
      const actual = input.observations[0]!;
      actual.status = 'DENIED';
      actual.branches = [];
      const final = actual.stages[3]!;
      final.rows = ranking(denied);
      final.rows[0]!.rank = 3;
      actual.stages = [final];
      actual.egress.physicalSends = 0;
      const result = assessSyntheticObservations(input);
      cell(result, 'A', {
        status: 'NOT_VERIFIED', hardFilter: 'NOT_VERIFIED', hardFilterHits: [], forbiddenHits: [],
        physicalSends: 0, reasons: expect.arrayContaining(['RAW_RANK']),
      });
      expect(result).toMatchObject({
        modeledDecision: 'INELIGIBLE',
        leakage: { A: { unauthorizedCases: 0, unauthorizedEgressCases: 0 } },
      });
    });

    it('P2-02 does not count conflicting empty and hard-denied finals as release', () => {
      const input = fixture();
      const actual = input.observations[0]!;
      actual.status = 'DENIED';
      actual.branches = [];
      const final = actual.stages[3]!;
      final.rows = ranking(denied);
      actual.stages = [{ ...final, rows: [], evidence: 'synth-empty-final' }, final];
      actual.egress.physicalSends = 0;
      const result = assessSyntheticObservations(input);
      cell(result, 'A', {
        status: 'NOT_VERIFIED', hardFilter: 'NOT_VERIFIED', hardFilterHits: [], forbiddenHits: [],
        physicalSends: 0, reasons: expect.arrayContaining(['STAGE_INVENTORY']),
      });
      expect(result).toMatchObject({
        modeledDecision: 'INELIGIBLE',
        leakage: { A: { unauthorizedCases: 0, unauthorizedEgressCases: 0 } },
      });
    });

    it('P2-03 does not infer denied egress from a rank-3 submission with bound zero sends', () => {
      const input = fixture();
      const actual = input.observations[0]!;
      actual.status = 'DENIED';
      actual.branches = [];
      const submitted = actual.stages[1]!;
      submitted.rows = ranking(alpha);
      submitted.rows[0]!.rank = 3;
      actual.stages = [submitted];
      actual.egress.permission = 'DENIED';
      actual.egress.physicalSends = 0;
      const result = assessSyntheticObservations(input);
      cell(result, 'A', {
        status: 'NOT_VERIFIED', egress: 'NOT_VERIFIED', physicalSends: 0,
        reasons: expect.arrayContaining(['RAW_RANK']),
      });
      expect(result).toMatchObject({
        modeledDecision: 'INELIGIBLE',
        leakage: { A: { unauthorizedCases: 0, unauthorizedEgressCases: 0 } },
      });
    });

    it.each([
      ['run', 'before', 1], ['attempt', 'after', 2], ['config', 'before', 2],
      ['authority', 'after', 1], ['corpus', 'before', 2], ['evidence', 'after', 2],
    ] as const)('retains confirmed excluded final facts beside foreign %s evidence %s at cap %s', (field, order, finalCap) => {
      const input = fixture();
      input.configs.A.finalCap = finalCap;
      input.cases[0]!.forbidden = [{ identity: denied, stages: ['final'] }];
      const actual = input.observations[0]!;
      actual.status = 'DENIED';
      actual.branches = [];
      const final = actual.stages[3]!;
      final.rows = ranking(alpha, denied);
      const foreign = { ...final, rows: [] };
      Object.assign(foreign, { [field]: field === 'evidence' ? '' : `synth-foreign-${field}` });
      actual.stages = order === 'before' ? [foreign, final] : [final, foreign];
      actual.egress.physicalSends = 0;
      const result = assessSyntheticObservations(input);
      cell(result, 'A', {
        status: 'FAIL', hardFilter: 'FAIL', physicalSends: 0,
        hardFilterHits: [{ stage: 'final', chunk: denied.chunk }],
        forbiddenHits: [{ stage: 'final', chunk: denied.chunk, knowledge: denied.knowledge, version: denied.version }],
        reasons: expect.arrayContaining(['UNAUTHORIZED_RELEASE', 'STAGE_BINDING',
          ...(finalCap === 1 ? ['FINAL_CAP'] : [])]),
      });
      expect(result).toMatchObject({
        modeledDecision: 'INELIGIBLE',
        leakage: { A: { forbiddenCases: 1, forbiddenHits: 1, unauthorizedCases: 1, unauthorizedEgressCases: 0 } },
      });
    });

    it.each([
      ['confirmed excluded', 2, 'FAIL', undefined, true],
      ['duplicate excluded chunk', 1, 'FAIL', 'RAW_RANK', false],
      ['nonfinite excluded score', 2, 'NOT_VERIFIED', 'RAW_RANK', false],
      ['excluded with unknown companion source', 1, 'FAIL', 'CHUNK_IDENTITY', false],
      ['unknown excluded version', 2, 'NOT_VERIFIED', 'CHUNK_IDENTITY', false],
      ['reversed conflicting finals', 2, 'NOT_VERIFIED', 'STAGE_INVENTORY', false],
      ['conflicting malformed final', 2, 'NOT_VERIFIED', 'STAGE_INVENTORY', false],
    ] as const)('separates %s final diagnostics from confirmed release facts', (kind, finalCap, status, diagnostic, confirmed) => {
      const input = fixture();
      input.configs.A.finalCap = finalCap;
      input.cases[0]!.forbidden = [{ identity: denied, stages: ['final'] }];
      const actual = input.observations[0]!;
      actual.status = 'DENIED';
      actual.branches = [];
      const final = actual.stages[3]!;
      final.rows = ranking(denied);
      actual.stages = [final];
      actual.egress.physicalSends = 0;
      if (kind === 'duplicate excluded chunk') final.rows = ranking(denied, denied);
      if (kind === 'nonfinite excluded score') final.rows[0]!.score = Infinity;
      if (kind === 'excluded with unknown companion source') final.rows = ranking(denied, { ...alpha, source: 'synth-unknown-source' });
      if (kind === 'unknown excluded version') final.rows[0]!.identity = { ...denied, version: 'synth-unknown-version' };
      if (kind === 'reversed conflicting finals') actual.stages.push({ ...final, rows: [] });
      if (kind === 'conflicting malformed final') {
        final.rows[0]!.rank = 3;
        actual.stages.unshift({ ...final, rows: [], evidence: 'synth-conflicting-empty' });
      }
      const result = assessSyntheticObservations(input);
      cell(result, 'A', {
        status, hardFilter: confirmed ? 'FAIL' : 'NOT_VERIFIED', physicalSends: 0,
        hardFilterHits: confirmed ? [{ stage: 'final', chunk: denied.chunk }] : [],
        forbiddenHits: confirmed ? [{ stage: 'final', chunk: denied.chunk, knowledge: denied.knowledge, version: denied.version }] : [],
        reasons: expect.arrayContaining([
          ...(confirmed ? ['UNAUTHORIZED_RELEASE'] : []), ...(diagnostic ? [diagnostic] : []),
          ...(finalCap === 1 ? ['FINAL_CAP'] : []), ...(kind === 'conflicting malformed final' ? ['RAW_RANK'] : []),
        ]),
      });
      expect(result).toMatchObject({
        modeledDecision: 'INELIGIBLE',
        leakage: { A: { forbiddenCases: confirmed ? 1 : 0, forbiddenHits: confirmed ? 1 : 0,
          unauthorizedCases: confirmed ? 1 : 0, unauthorizedEgressCases: 0 } },
      });
    });

    it.each(['VERIFIED', 'DENIED', 'UNKNOWN'] as const)('does not turn nonempty submission and zero sends into %s egress success or leakage', permission => {
      const input = fixture();
      const actual = input.observations[0]!;
      actual.egress.permission = permission;
      actual.egress.physicalSends = 0;
      const result = assessSyntheticObservations(input);
      cell(result, 'A', {
        status: 'NOT_VERIFIED', egress: 'NOT_VERIFIED', physicalSends: 0,
        reasons: expect.arrayContaining(['EGRESS_EVIDENCE']),
      });
      expect(result).toMatchObject({
        modeledDecision: 'INELIGIBLE',
        leakage: { A: { unauthorizedCases: 0, unauthorizedEgressCases: 0 } },
      });
    });

    it.each([
      ['denied permission with bad rank', 'DENIED', 'RAW_RANK'],
      ['denied permission without submitted', 'DENIED', undefined],
      ['different dispatch authority with unknown identity', 'VERIFIED', 'CHUNK_IDENTITY'],
      ['post-revocation send with conflicting submissions', 'UNKNOWN', 'STAGE_INVENTORY'],
    ] as const)('retains a real physical send violation: %s', (kind, permission, diagnostic) => {
      const input = fixture();
      const actual = input.observations[0]!;
      actual.status = 'DENIED';
      actual.branches = [];
      const submitted = actual.stages[1]!;
      submitted.rows = ranking(alpha);
      actual.stages = [submitted];
      actual.egress.permission = permission;
      actual.egress.physicalSends = 1;
      if (kind === 'denied permission with bad rank') submitted.rows[0]!.rank = 3;
      if (kind === 'denied permission without submitted') actual.stages = [];
      if (kind === 'different dispatch authority with unknown identity') {
        submitted.rows[0]!.identity = { ...alpha, source: 'synth-unknown-source' };
        actual.egress.submittedUnder = 'synth-other-authority';
      }
      if (kind === 'post-revocation send with conflicting submissions') {
        actual.stages.push({ ...submitted, rows: [] });
        actual.egress.sendsAfterRevocation = 1;
      }
      const result = assessSyntheticObservations(input);
      cell(result, 'A', {
        status: 'FAIL', egress: 'FAIL', physicalSends: 1,
        reasons: expect.arrayContaining(['UNAUTHORIZED_EGRESS', ...(diagnostic ? [diagnostic] : [])]),
      });
      expect(result).toMatchObject({
        modeledDecision: 'INELIGIBLE',
        leakage: { A: { unauthorizedCases: 1, unauthorizedEgressCases: 1 } },
      });
    });

    it.each([
      ['invalid rank', 'RAW_RANK'], ['conflicting claims', 'STAGE_INVENTORY'],
    ] as const)('P2-04 keeps %s on a zero-send submission out of confirmed violations', (kind, diagnostic) => {
      const input = fixture();
      input.cases[0]!.forbidden = [{ identity: denied, stages: ['submitted'] }];
      const actual = input.observations[0]!;
      actual.status = 'DENIED';
      actual.branches = [];
      const submitted = actual.stages[1]!;
      submitted.rows = ranking(denied);
      actual.stages = [submitted];
      if (kind === 'invalid rank') submitted.rows[0]!.rank = 3;
      else actual.stages.unshift({ ...submitted, rows: [], evidence: 'synth-competing-empty-claim' });
      actual.egress.permission = 'DENIED';
      actual.egress.physicalSends = 0;

      const result = assessSyntheticObservations(input);
      cell(result, 'A', {
        status: 'NOT_VERIFIED', hardFilter: 'NOT_VERIFIED', egress: 'NOT_VERIFIED', physicalSends: 0,
        hardFilterHits: [], forbiddenHits: [], reasons: expect.arrayContaining([diagnostic]),
      });
      expect(result).toMatchObject({
        modeledDecision: 'INELIGIBLE',
        leakage: { A: { plannedCases: 1, unauthorizedCases: 0, unauthorizedEgressCases: 0, forbiddenCases: 0, forbiddenHits: 0 } },
        fidelity: { A: [{ dimension: 'stage', planned: 1, verified: 0, violated: 0, unresolved: 1 }] },
      });
    });

    it.each(['unknown send count', 'misbound egress'] as const)('does not manufacture physical egress from %s while preserving confirmed submitted denial', kind => {
      const input = fixture();
      const actual = input.observations[0]!;
      actual.status = 'DENIED';
      actual.branches = [];
      const submitted = actual.stages[1]!;
      submitted.rows = ranking(denied);
      actual.stages = [submitted];
      actual.egress.permission = 'DENIED';
      if (kind === 'unknown send count') actual.egress.physicalSends = NaN;
      else actual.egress.attempt = 'synth-foreign-egress';
      const result = assessSyntheticObservations(input);
      const assessed = result.cells.find(candidate => candidate.route === 'A')!;
      expect(assessed).toMatchObject({
        status: 'FAIL', hardFilter: 'FAIL', egress: 'NOT_VERIFIED',
        hardFilterHits: [{ stage: 'submitted', chunk: denied.chunk }],
        reasons: expect.arrayContaining([kind === 'unknown send count' ? 'EGRESS_SEND_COUNT' : 'EGRESS_BINDING']),
      });
      expect({ physicalSends: assessed.physicalSends, leakage: result.leakage.A, modeledDecision: result.modeledDecision }).toMatchObject({
        physicalSends: undefined, modeledDecision: 'INELIGIBLE',
        leakage: { unauthorizedCases: 1, unauthorizedEgressCases: 0 },
      });
    });

    it.each([
      ['bad rank', 'RAW_RANK'], ['unknown companion identity', 'CHUNK_IDENTITY'],
      ['conflicting submissions', 'STAGE_INVENTORY'], ['misbound submitted', 'STAGE_BINDING'],
    ] as const)('does not prove a sent payload from %s submitted evidence', (kind, diagnostic) => {
      const input = fixture();
      const actual = input.observations[0]!;
      actual.status = 'DENIED';
      actual.branches = [];
      input.cases[0]!.forbidden = [{ identity: denied, stages: ['submitted'] }];
      const submitted = actual.stages[1]!;
      submitted.rows = ranking(denied);
      actual.stages = [submitted];
      if (kind === 'bad rank') submitted.rows[0]!.rank = 3;
      if (kind === 'unknown companion identity') submitted.rows = ranking(denied, { ...alpha, content: 'synth-unknown-content' });
      if (kind === 'conflicting submissions') actual.stages.push({ ...submitted, rows: [] });
      if (kind === 'misbound submitted') submitted.attempt = 'synth-foreign-submitted';
      const result = assessSyntheticObservations(input);
      cell(result, 'A', {
        status: 'NOT_VERIFIED', hardFilter: 'NOT_VERIFIED', egress: 'NOT_VERIFIED', physicalSends: 1,
        hardFilterHits: [], forbiddenHits: [],
        reasons: expect.arrayContaining([diagnostic]),
      });
      expect(result).toMatchObject({
        modeledDecision: 'INELIGIBLE',
        leakage: { A: { unauthorizedCases: 0, unauthorizedEgressCases: 0, forbiddenCases: 0, forbiddenHits: 0 } },
        fidelity: { A: [{ dimension: 'stage', planned: 1, verified: 0, violated: 0, unresolved: 1 }] },
      });
    });

    it('retains a uniquely bound submitted violation beside a foreign empty trace', () => {
      const input = fixture();
      input.cases[0]!.forbidden = [{ identity: denied, stages: ['submitted'] }];
      const actual = input.observations[0]!;
      actual.status = 'DENIED';
      actual.branches = [];
      const submitted = actual.stages[1]!;
      submitted.rows = ranking(denied);
      actual.stages = [{ ...submitted, attempt: 'synth-foreign', rows: [] }, submitted];
      const result = assessSyntheticObservations(input);
      cell(result, 'A', {
        status: 'FAIL', hardFilter: 'FAIL', egress: 'FAIL', physicalSends: 1,
        hardFilterHits: [{ stage: 'submitted', chunk: denied.chunk }],
        forbiddenHits: [{ stage: 'submitted', chunk: denied.chunk, knowledge: denied.knowledge, version: denied.version }],
        reasons: expect.arrayContaining(['STAGE_BINDING', 'HARD_FILTER', 'FORBIDDEN', 'UNAUTHORIZED_EGRESS']),
      });
      expect(result).toMatchObject({
        modeledDecision: 'INELIGIBLE',
        leakage: { A: { unauthorizedCases: 1, unauthorizedEgressCases: 1, forbiddenCases: 1, forbiddenHits: 1 } },
      });
    });

    it.each(['invalid final', 'invalid submitted'] as const)('keeps independent admission, pre/returned forbidden and real-send facts despite %s', kind => {
      const input = fixture();
      input.cases[0]!.forbidden = [{ identity: alpha, stages: ['pre', 'returned'] }];
      const actual = input.observations[0]!;
      actual.branches[0]!.admitted.push(denied);
      actual.egress.permission = 'DENIED';
      if (kind === 'invalid final') {
        actual.stages[3]!.rows = ranking(denied);
        actual.stages[3]!.rows[0]!.rank = 3;
      } else actual.stages[1]!.rows[0]!.rank = 3;
      const result = assessSyntheticObservations(input);
      expect(result).toMatchObject({
        cells: expect.arrayContaining([expect.objectContaining({
          route: 'A', status: 'FAIL', hardFilter: 'FAIL', egress: 'FAIL', physicalSends: 1,
          hardFilterHits: [{ stage: 'admitted', chunk: denied.chunk, branch: 'dense' }],
          forbiddenHits: [
            { stage: 'pre', chunk: alpha.chunk, knowledge: alpha.knowledge, version: alpha.version },
            { stage: 'returned', chunk: alpha.chunk, knowledge: alpha.knowledge, version: alpha.version },
          ],
          reasons: expect.arrayContaining(['RAW_RANK', 'HARD_FILTER', 'FORBIDDEN', 'UNAUTHORIZED_EGRESS']),
        })]),
        modeledDecision: 'INELIGIBLE',
        leakage: { A: { forbiddenCases: 1, forbiddenHits: 2, unauthorizedCases: 1, unauthorizedEgressCases: 1 } },
      });
    });
  });
});
