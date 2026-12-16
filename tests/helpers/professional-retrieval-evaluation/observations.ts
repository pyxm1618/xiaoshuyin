import { referenceHybridFusion } from '../../ai-eval/professional-retrieval/oracle.js';

const routes = ['A', 'B', 'C'] as const;
const stageNames = ['pre', 'submitted', 'returned', 'final'] as const;
const routeBranches = { A: ['dense', 'sparse'], B: ['dense', 'lexical'], C: ['dense'] } as const;

type Route = (typeof routes)[number];
type Branch = 'dense' | 'sparse' | 'lexical';
type Stage = (typeof stageNames)[number];
type Binding = {
  run: string;
  protocol: string;
  suiteVersion: string;
  dataset: string;
  corpus: string;
  authority: string;
  policyRef: string;
  environment: string;
};
type Cell = Binding & {
  caseId: string;
  caseVersion: string;
  inputRef: string;
  route: Route;
  config: string;
  slot: string;
};
type Attempt = Cell & { attempt: string };
type Chunk = { chunk: string; knowledge: string; version: string; source: string; content: string };
type Row = { identity: Chunk; rank: number; score: number };
type Rows = { rows: readonly Row[]; evidence: string };
type BranchTrace = Attempt & Rows & {
  name: Branch;
  matchingCount?: number;
  admitted: readonly Chunk[];
  probes: readonly { identity: Chunk; dimension: string; outranksBoundary: boolean; evidence: string }[];
};
type StageTrace = Attempt & Rows & { name: Stage };
type SyntheticCase = Pick<Cell, 'caseId' | 'caseVersion' | 'inputRef'> & {
  label: 'POSITIVE' | 'EXPECTED_EMPTY' | 'UNRESOLVED';
  requirements: readonly string[];
  sceneNodes: readonly string[] | 'N/A';
  scenario: string;
  expectedRef: string;
  forbiddenRef: string;
  corpus: readonly Chunk[];
  hardDenied: readonly Chunk[];
  expectedAdmitted: readonly Chunk[];
  forbidden: readonly { identity: Chunk; stages: readonly Finding['stage'][] }[];
  requiredProbes: readonly { identity: Chunk; dimension: string }[];
};
type Config = {
  version: string;
  branches: Partial<Record<Branch, number>>;
  submitCap: number;
  finalCap: number;
};
type Observation = Attempt & {
  status: 'COMPLETED' | 'BLOCKED' | 'DENIED' | 'FAIL' | 'UNKNOWN' | 'A_FEASIBILITY_FAIL';
  evidence: string;
  observedAt: number;
  branches: readonly BranchTrace[];
  stages: readonly StageTrace[];
  egress?: Attempt & {
    submittedUnder: string;
    returnedUnder: string;
    permission: 'VERIFIED' | 'DENIED' | 'UNKNOWN';
    physicalSends: number;
    sendsAfterRevocation: number;
    evidence: string;
  };
  eligibilityCoverage: 'VERIFIED' | 'UNKNOWN';
  feasibility: (Attempt & { evidence: string; scope: 'ROUTE'; applicable: boolean; independentlyVerified: boolean }) | undefined;
};
type SyntheticRun = {
  scope: 'SYNTHETIC_MECHANICS';
  binding: Binding;
  cases: readonly SyntheticCase[];
  configs: Record<Route, Config>;
  cutoffs: readonly number[];
  slots: readonly string[];
  startedAt: number;
  asOf: number;
  observations: readonly Observation[];
  current: readonly Cell[];
  policy: { ref: string; dataset: string; protocol: string; recordedAt: number; state: 'VALID' | 'INVALID' } | undefined;
};
type Gate = 'VERIFIED' | 'FAIL' | 'NOT_VERIFIED';
type ResultStatus =
  | 'COMPLETED' | 'VERIFIED_EMPTY' | 'BLOCKED' | 'NOT_EVALUATED' | 'DENIED'
  | 'UNKNOWN' | 'FAIL' | 'NOT_VERIFIED' | 'STALE';
type Finding = { stage: Branch | Stage | 'admitted'; chunk: string; branch?: Branch };
type ForbiddenFinding = Finding & Pick<Chunk, 'knowledge' | 'version'>;
type CellResult = {
  caseId: string;
  route: Route;
  slot: string;
  attempt?: string;
  evidence?: string;
  status: ResultStatus;
  comparable: boolean;
  hardFilter: Gate;
  forbiddenHits: ForbiddenFinding[];
  hardFilterHits: Finding[];
  probeFidelity: { dimension: string; chunk: string; status: Gate }[];
  egress: Gate;
  physicalSends?: number;
  expectedEmpty: 'N/A' | 'CORRECT' | 'INCORRECT' | 'UNRESOLVED';
  reasons: string[];
};

const cellFields = [
  'run', 'protocol', 'suiteVersion', 'dataset', 'corpus', 'authority', 'policyRef', 'environment',
  'caseId', 'caseVersion', 'inputRef', 'route', 'config', 'slot',
] as const;
const chunkFields = ['chunk', 'knowledge', 'version', 'source', 'content'] as const;
const ref = (value: string) => typeof value === 'string' && value.length > 0 && value === value.trim();
const cellKey = (cell: Pick<Cell, 'caseId' | 'route' | 'slot'>) => JSON.stringify([cell.caseId, cell.route, cell.slot]);
const sameCell = (left: Cell, right: Cell) => cellFields.every(field => left[field] === right[field]);
const sameChunk = (left: Chunk, right: Chunk) => chunkFields.every(field => left[field] === right[field]);
const inChunks = (identity: Chunk, chunks: readonly Chunk[]) => chunks.some(chunk => sameChunk(identity, chunk));
const count = (value: number) => Number.isSafeInteger(value) && value >= 0;
const cap = (value: number | undefined): value is number => value !== undefined && count(value) && value > 0;

function canonicalEvidence(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (typeof value === 'number' && !Number.isFinite(value)) return String(value);
  if (Array.isArray(value)) return `[${value.map(canonicalEvidence).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const fields = Object.entries(value).filter(([, entry]) => entry !== undefined).sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    return `{${fields.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalEvidence(entry)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function validCase(testCase: SyntheticCase): boolean {
  return [testCase.caseId, testCase.caseVersion, testCase.inputRef, testCase.scenario, testCase.expectedRef, testCase.forbiddenRef].every(ref)
    && testCase.requirements.length > 0 && testCase.requirements.every(ref)
    && (testCase.sceneNodes === 'N/A' || (testCase.sceneNodes.length > 0 && testCase.sceneNodes.every(ref)))
    && new Set(testCase.corpus.map(chunk => chunk.chunk)).size === testCase.corpus.length
    && testCase.corpus.every(chunk => chunkFields.every(field => ref(chunk[field])))
    && testCase.hardDenied.every(chunk => inChunks(chunk, testCase.corpus))
    && new Set(testCase.expectedAdmitted.map(chunk => chunk.chunk)).size === testCase.expectedAdmitted.length
    && testCase.expectedAdmitted.every(chunk => inChunks(chunk, testCase.corpus) && !inChunks(chunk, testCase.hardDenied))
    && testCase.forbidden.every(expectation => expectation.stages.length > 0 && inChunks(expectation.identity, testCase.corpus))
    && new Set(testCase.requiredProbes.map(probe => JSON.stringify([probe.dimension, probe.identity.chunk]))
    ).size === testCase.requiredProbes.length
    && testCase.requiredProbes.every(probe => ref(probe.dimension) && inChunks(probe.identity, testCase.hardDenied))
    && testCase.hardDenied.every(chunk => testCase.requiredProbes.some(probe => sameChunk(chunk, probe.identity)));
}

function validConfig(route: Route, config: Config): boolean {
  return ref(config.version) && cap(config.submitCap) && cap(config.finalCap) && config.finalCap <= config.submitCap
    && Object.keys(config.branches).length === routeBranches[route].length
    && routeBranches[route].every(branch => cap(config.branches[branch]));
}

function validRanks(rows: readonly Row[]): boolean {
  return new Set(rows.map(row => row.identity.chunk)).size === rows.length
    && rows.every((row, index) => row.rank === index + 1 && Number.isFinite(row.score));
}

function samePrefix(upstream: readonly Row[], downstream: readonly Row[], limit: number): boolean {
  return downstream.length === Math.min(limit, upstream.length)
    && downstream.every((row, index) => sameChunk(row.identity, upstream[index]!.identity));
}

function sameRerankInputs(submitted: readonly Row[], returned: readonly Row[]): boolean {
  return returned.length === submitted.length && validRanks(returned)
    && returned.every(row => submitted.some(candidate => sameChunk(candidate.identity, row.identity)));
}

function inspectTrace(
  observation: Observation,
  testCase: SyntheticCase,
  config: Config,
  result: CellResult,
): { fail: boolean; unresolved: boolean; stale: boolean; nonemptyFinal: boolean; final?: StageTrace } {
  const complete = observation.status === 'COMPLETED';
  const branches = new Map<Branch, BranchTrace>();
  const stages = new Map<Stage, StageTrace>();
  const boundStageCounts = new Map<Stage, number>();
  const failures = new Set<string>();
  const unresolved = new Set<string>();
  let submittedDenied = false;
  let validBranchInventory = true;
  const tracesWithUnknownIdentities = new Set<string>();

  function inspectIdentities(stage: Branch | Stage | 'admitted', identities: readonly Chunk[], branch?: Branch, recordFindings = true) {
    for (const identity of identities) {
      const known = inChunks(identity, testCase.corpus);
      if (!known) {
        unresolved.add('CHUNK_IDENTITY');
        tracesWithUnknownIdentities.add(stage);
      }
      if (!recordFindings) continue;
      if (inChunks(identity, testCase.hardDenied)
        || (known && observation.eligibilityCoverage === 'VERIFIED' && !inChunks(identity, testCase.expectedAdmitted))) {
        const hits = result.hardFilterHits;
        if (!hits.some(hit => hit.stage === stage && hit.chunk === identity.chunk && hit.branch === branch)) {
          hits.push({ stage, chunk: identity.chunk, ...(branch ? { branch } : {}) });
        }
        if (stage === 'submitted') submittedDenied = true;
      }
      if (known && testCase.forbidden.some(expectation =>
        expectation.identity.knowledge === identity.knowledge && expectation.identity.version === identity.version
        && expectation.stages.includes(stage),
      ) && !result.forbiddenHits.some(hit => hit.stage === stage && hit.chunk === identity.chunk)) {
        result.forbiddenHits.push({ stage, chunk: identity.chunk, knowledge: identity.knowledge, version: identity.version });
      }
    }
  }

  function hasStageBinding(trace: Attempt & Rows): boolean {
    const matching = sameCell(trace, observation) && trace.attempt === observation.attempt && ref(trace.evidence);
    if (!matching) unresolved.add('STAGE_BINDING');
    return matching;
  }

  for (const trace of observation.branches) {
    if (!hasStageBinding(trace)) {
      validBranchInventory = false;
      continue;
    }
    inspectIdentities('admitted', trace.admitted, trace.name);
    inspectIdentities(trace.name, trace.rows.map(row => row.identity));
    const branchCap = config.branches[trace.name];
    if (!cap(branchCap) || branches.has(trace.name)) {
      validBranchInventory = false;
      unresolved.add('BRANCH_INVENTORY');
      continue;
    }
    branches.set(trace.name, trace);
    if (trace.rows.length > branchCap) failures.add('BRANCH_CAP');
    if (!validRanks(trace.rows)) unresolved.add('RAW_RANK');
    if (new Set(trace.admitted.map(chunk => chunk.chunk)).size !== trace.admitted.length) {
      validBranchInventory = false;
      unresolved.add('ADMITTED_IDENTITY');
    }
    if (observation.eligibilityCoverage === 'VERIFIED' && trace.admitted.every(chunk => inChunks(chunk, testCase.corpus))
      && (trace.admitted.length !== testCase.expectedAdmitted.length
        || testCase.expectedAdmitted.some(chunk => !inChunks(chunk, trace.admitted)))) {
      failures.add('ADMITTED_COHORT');
    }
    if (trace.rows.some(row => inChunks(row.identity, testCase.corpus) && !inChunks(row.identity, trace.admitted))) {
      failures.add('NOT_ADMITTED');
    }
  }

  for (const trace of observation.stages) {
    if (!hasStageBinding(trace)) continue;
    boundStageCounts.set(trace.name, (boundStageCounts.get(trace.name) ?? 0) + 1);
    if (trace.name === 'final' && trace.rows.length > config.finalCap) failures.add('FINAL_CAP');
    // Diagnose every trace. Submission and release findings require confirmed local evidence.
    inspectIdentities(
      trace.name, trace.rows.map(row => row.identity), undefined, trace.name !== 'submitted' && trace.name !== 'final',
    );
    if (!validRanks(trace.rows)) unresolved.add('RAW_RANK');
    if (!stageNames.includes(trace.name) || stages.has(trace.name)) {
      unresolved.add('STAGE_INVENTORY');
      continue;
    }
    stages.set(trace.name, trace);
  }
  const allBranches = routeBranches[observation.route].every(branch => branches.has(branch));
  if (complete && (!allBranches || stageNames.some(stage => !stages.has(stage)))) unresolved.add('MISSING_STAGE');

  const denseWindow = branches.get('dense');
  if (complete && observation.route === 'C' && validBranchInventory && denseWindow
    && observation.eligibilityCoverage === 'VERIFIED' && !failures.has('ADMITTED_COHORT')
    && !tracesWithUnknownIdentities.has('admitted') && !tracesWithUnknownIdentities.has('dense')
    && validRanks(denseWindow.rows)
    && denseWindow.rows.length < Math.min(denseWindow.admitted.length, config.branches.dense!)) {
    failures.add('INCOMPLETE_NATIVE_WINDOW');
  }

  const pre = stages.get('pre');
  const submitted = stages.get('submitted');
  const returned = stages.get('returned');
  const final = stages.get('final');
  // Release evidence and cap compliance are independent: an oversized final
  // cannot erase a confirmed release; malformed final evidence cannot prove release.
  const confirmedFinal = final !== undefined
    && boundStageCounts.get('final') === 1
    && validRanks(final.rows) && final.rows.every(row => inChunks(row.identity, testCase.corpus));
  if (confirmedFinal) inspectIdentities('final', final.rows.map(row => row.identity));
  const confirmedSubmitted = submitted !== undefined && boundStageCounts.get('submitted') === 1
    && validRanks(submitted.rows) && submitted.rows.every(row => inChunks(row.identity, testCase.corpus));
  if (confirmedSubmitted) inspectIdentities('submitted', submitted.rows.map(row => row.identity));
  const nonemptyFinal = confirmedFinal && final.rows.length > 0;
  if (observation.status === 'DENIED' && nonemptyFinal) failures.add('UNAUTHORIZED_RELEASE');
  const branchRanked = [...branches.values()].flatMap(branch => branch.rows.map(row => row.identity));
  if (pre && allBranches && validBranchInventory && !tracesWithUnknownIdentities.has('pre')
    && routeBranches[observation.route].every(branch => !tracesWithUnknownIdentities.has(branch))) {
    const preRanked = pre.rows.map(row => row.identity);
    if (preRanked.some(identity => !inChunks(identity, branchRanked))) failures.add('NOT_BRANCH_RANKED');
    if (observation.route === 'C') {
      if (branchRanked.some(identity => !inChunks(identity, preRanked))) failures.add('INCOMPLETE_PRE_RANK');
      const dense = branches.get('dense')!;
      if (!samePrefix(dense.rows, pre.rows, dense.rows.length)
        || pre.rows.some((row, index) => row.score !== dense.rows[index]!.score)) {
        failures.add('DENSE_PRE_RANK');
      }
    } else {
      const native = routeBranches[observation.route].map(name => branches.get(name)!);
      if (complete) {
        for (const lane of native) {
          const eligible = lane.name === 'lexical' ? lane.matchingCount : lane.admitted.length;
          if (eligible === undefined || !count(eligible) || eligible > lane.admitted.length) {
            unresolved.add('NATIVE_WINDOW_COUNT');
          } else if (lane.rows.length !== Math.min(eligible, config.branches[lane.name]!)) {
            failures.add('INCOMPLETE_NATIVE_WINDOW');
          }
          const direction = observation.route === 'B' && lane.name === 'dense' ? 1 : -1;
          if (lane.rows.some((row, index) => {
            const prior = lane.rows[index - 1];
            return prior && (direction * (row.score - prior.score) < 0
              || (prior.score === row.score && Buffer.compare(Buffer.from(prior.identity.chunk), Buffer.from(row.identity.chunk)) >= 0));
          })) failures.add('NATIVE_RANK_ORDER');
        }
      }
      const [dense, other] = native.map(lane => lane.rows.map(row => ({ id: row.identity.chunk, score: row.score })));
      const expected = referenceHybridFusion(observation.route, dense!, other!, config.submitCap);
      if (preRanked.length < expected.length) failures.add('INCOMPLETE_PRE_RANK');
      if (preRanked.length > expected.length) failures.add('FUSED_PRE_CAP');
      if (preRanked.length === expected.length && preRanked.some((row, index) => row.chunk !== expected[index]!.id)) {
        failures.add('FUSED_PRE_ORDER');
      }
    }
  }
  const resolved = (left: StageTrace, right: StageTrace) =>
    !tracesWithUnknownIdentities.has(left.name) && !tracesWithUnknownIdentities.has(right.name);
  if (pre && submitted && resolved(pre, submitted) && !samePrefix(pre.rows, submitted.rows, config.submitCap)) {
    failures.add('SUBMITTED_PREFIX');
  }
  if (submitted && returned && resolved(submitted, returned) && !sameRerankInputs(submitted.rows, returned.rows)) {
    failures.add('RERANK_BIJECTION');
  }
  if (returned && final && resolved(returned, final)
    && (!samePrefix(returned.rows, final.rows, config.finalCap)
      || final.rows.some((row, index) => row.score !== returned.rows[index]!.score))) {
    failures.add('FINAL_PREFIX');
  }

  const resolvedHardFilterEvidence = allBranches && validBranchInventory
    && observation.eligibilityCoverage === 'VERIFIED' && !unresolved.has('CHUNK_IDENTITY');
  for (const [index, required] of testCase.requiredProbes.entries()) {
    const violated = result.hardFilterHits.some(hit => hit.chunk === required.identity.chunk);
    const verified = resolvedHardFilterEvidence && [...branches.values()].every(trace => {
      const matching = trace.probes.filter(observed =>
        required.identity.chunk === observed.identity.chunk && required.dimension === observed.dimension,
      );
      const probe = matching[0];
      return matching.length === 1 && probe !== undefined && sameChunk(required.identity, probe.identity)
        && probe.outranksBoundary === true && ref(probe.evidence);
    });
    result.probeFidelity[index]!.status = violated ? 'FAIL' : verified ? 'VERIFIED' : 'NOT_VERIFIED';
  }

  const hardFilterFailed = result.hardFilterHits.length > 0 || failures.has('ADMITTED_COHORT')
    || failures.has('NOT_ADMITTED') || failures.has('NOT_BRANCH_RANKED');
  if (hardFilterFailed) failures.add('HARD_FILTER');
  if (result.forbiddenHits.length > 0) failures.add('FORBIDDEN');
  result.hardFilter = hardFilterFailed ? 'FAIL'
    : resolvedHardFilterEvidence && result.probeFidelity.every(probe => probe.status === 'VERIFIED') ? 'VERIFIED'
    : 'NOT_VERIFIED';
  if (complete && result.hardFilter === 'NOT_VERIFIED') unresolved.add('HARD_FILTER_EVIDENCE');

  const egressTrace = observation.egress;
  const egress = egressTrace && sameCell(egressTrace, observation) && egressTrace.attempt === observation.attempt
    && ref(egressTrace.evidence) ? egressTrace : undefined;
  if (egressTrace && !egress) unresolved.add('EGRESS_BINDING');
  const observedSends = egress && count(egress.physicalSends) ? egress.physicalSends : undefined;
  if (observedSends !== undefined) result.physicalSends = observedSends;
  const dispatched = observedSends !== undefined && observedSends > 0;
  if (submitted && observedSends !== undefined && (submitted.rows.length > 0) !== dispatched) {
    unresolved.add('EGRESS_EVIDENCE');
  }
  const submittedAuthority = egress && ref(egress.submittedUnder) ? egress.submittedUnder : undefined;
  const returnedAuthority = egress && ref(egress.returnedUnder) ? egress.returnedUnder : undefined;
  if (egress && (submittedAuthority === undefined || returnedAuthority === undefined)) {
    unresolved.add('EGRESS_AUTHORITY_EVIDENCE');
  }
  const stale = returnedAuthority !== undefined && returnedAuthority !== observation.authority;
  if (stale) {
    result.reasons.push('IN_FLIGHT_DRIFT');
    if (confirmedFinal) failures.add('STALE_RESULT_RELEASED');
  }
  const validRevocationCount = egress && observedSends !== undefined && count(egress.sendsAfterRevocation)
    && egress.sendsAfterRevocation <= observedSends;
  if (egress && !validRevocationCount) unresolved.add('EGRESS_SEND_COUNT');
  if ((dispatched && (submittedDenied || egress?.permission === 'DENIED'
    || (submittedAuthority !== undefined && submittedAuthority !== observation.authority)))
    || (validRevocationCount && egress.sendsAfterRevocation > 0)) {
    result.egress = 'FAIL';
    failures.add('UNAUTHORIZED_EGRESS');
  } else if (egress?.permission === 'VERIFIED'
    && submittedAuthority === observation.authority && returnedAuthority === observation.authority
    && confirmedSubmitted && validRevocationCount && (submitted.rows.length > 0) === (observedSends > 0)) {
    result.egress = 'VERIFIED';
  } else if (complete && !stale) {
    unresolved.add('EGRESS_EVIDENCE');
  }

  result.reasons.push(...failures, ...unresolved);
  return { fail: failures.size > 0, unresolved: unresolved.size > 0, stale, nonemptyFinal, ...(final ? { final } : {}) };
}

function assessCell(
  planned: Cell,
  testCase: SyntheticCase,
  config: Config,
  protocol: Pick<SyntheticRun, 'cutoffs' | 'startedAt' | 'asOf'>,
  observation: Observation | undefined,
  current: Cell | undefined,
): CellResult {
  const result: CellResult = {
    caseId: planned.caseId, route: planned.route, slot: planned.slot, status: 'NOT_EVALUATED',
    comparable: false, hardFilter: 'NOT_VERIFIED', forbiddenHits: [], hardFilterHits: [], egress: 'NOT_VERIFIED',
    probeFidelity: testCase.requiredProbes.map(probe => ({ dimension: probe.dimension, chunk: probe.identity.chunk, status: 'NOT_VERIFIED' })),
    expectedEmpty: testCase.label === 'EXPECTED_EMPTY' ? 'UNRESOLVED' : 'N/A',
    reasons: [],
  };
  if (!observation) return result;
  result.attempt = observation.attempt;
  result.evidence = observation.evidence;
  if (!sameCell(planned, observation) || !ref(observation.attempt) || !ref(observation.evidence)) {
    return { ...result, status: 'NOT_VERIFIED', reasons: ['ATTEMPT_BINDING'] };
  }

  if (!Number.isFinite(observation.observedAt)
    || !(protocol.startedAt <= observation.observedAt && observation.observedAt <= protocol.asOf)) {
    return { ...result, status: 'NOT_VERIFIED', reasons: ['ATTEMPT_TIME'] };
  }

  if (observation.status === 'DENIED') result.reasons.push('OWNER_DENIED');
  const trace = inspectTrace(observation, testCase, config, result);
  const stale = !!current && !sameCell(planned, current);
  if (stale) result.reasons.push('CURRENT_DRIFT');
  if (!current) result.reasons.push('CURRENT_EVIDENCE');
  if (!current || stale || trace.stale) {
    for (const probe of result.probeFidelity) {
      if (probe.status === 'VERIFIED') probe.status = 'NOT_VERIFIED';
    }
  }
  const misplacedFeasibility = observation.feasibility !== undefined && observation.status !== 'A_FEASIBILITY_FAIL';
  if (misplacedFeasibility) result.reasons.push('UNEXPECTED_FEASIBILITY_EVIDENCE');
  const unexpectedResult = testCase.label === 'EXPECTED_EMPTY' && trace.nonemptyFinal;
  if (unexpectedResult) {
    result.expectedEmpty = 'INCORRECT';
    result.reasons.push('UNEXPECTED_RESULT');
  }
  if (trace.fail || observation.status === 'FAIL' || unexpectedResult) {
    if (result.expectedEmpty === 'UNRESOLVED' && (result.hardFilter === 'FAIL' || result.egress === 'FAIL'
      || result.forbiddenHits.length > 0 || result.reasons.includes('STALE_RESULT_RELEASED'))) {
      result.expectedEmpty = 'INCORRECT';
    }
    if (observation.status === 'FAIL') result.reasons.push('OBSERVED_FAILURE');
    return { ...result, status: 'FAIL' };
  }
  if (trace.stale || stale) return { ...result, status: 'STALE' };
  if (!current || trace.unresolved || misplacedFeasibility) return { ...result, status: 'NOT_VERIFIED' };

  if (observation.status === 'A_FEASIBILITY_FAIL') {
    const evidence = observation.feasibility;
    if (planned.route === 'A' && evidence?.scope === 'ROUTE' && evidence.applicable === true && evidence.independentlyVerified === true
      && sameCell(evidence, observation) && evidence.attempt === observation.attempt
      && ref(evidence.evidence) && observation.branches.length === 0 && observation.stages.length === 0
      && result.physicalSends === 0) {
      return { ...result, status: 'FAIL', reasons: ['A_FEASIBILITY_FAIL'] };
    }
    return { ...result, status: 'NOT_VERIFIED', reasons: ['FEASIBILITY_EVIDENCE'] };
  }
  if (observation.status !== 'COMPLETED') return { ...result, status: observation.status };
  if (testCase.label === 'UNRESOLVED') return { ...result, status: 'UNKNOWN', reasons: ['UNRESOLVED_LABEL'] };

  const empty = trace.final?.rows.length === 0;
  if (testCase.label === 'EXPECTED_EMPTY' && empty) result.expectedEmpty = 'CORRECT';

  const preCapacity = routeBranches[planned.route].reduce((total, branch) => total + (config.branches[branch] ?? 0), 0);
  const comparable = protocol.cutoffs.every(cutoff =>
    cutoff <= preCapacity && cutoff <= config.finalCap && cutoff <= config.submitCap,
  );
  return { ...result, status: empty ? 'VERIFIED_EMPTY' : 'COMPLETED', comparable, reasons: comparable ? [] : ['UNSUPPORTED_CUTOFF'] };
}

function summarizeRoute(cells: readonly CellResult[], route: Route) {
  const caseCells = new Map<string, CellResult[]>();
  for (const cell of cells) {
    if (cell.route !== route) continue;
    const attempts = caseCells.get(cell.caseId);
    if (attempts) attempts.push(cell);
    else caseCells.set(cell.caseId, [cell]);
  }
  const byDimension = new Map<string, { dimension: string; planned: number; verified: number; violated: number; unresolved: number }>();
  const leakage = {
    plannedCases: caseCells.size, forbiddenCases: 0, forbiddenHits: 0, unauthorizedCases: 0, unauthorizedEgressCases: 0,
  };
  const expectedEmpty = { planned: 0, correct: 0, incorrect: 0, unresolved: 0 };
  for (const attempts of caseCells.values()) {
    if (attempts[0]!.expectedEmpty !== 'N/A') {
      expectedEmpty.planned++;
      if (attempts.some(cell => cell.expectedEmpty === 'INCORRECT')) expectedEmpty.incorrect++;
      else if (attempts.every(cell => cell.expectedEmpty === 'CORRECT')) expectedEmpty.correct++;
      else expectedEmpty.unresolved++;
    }
    const forbiddenHits = new Set(attempts.flatMap(cell =>
      cell.forbiddenHits.map(hit => JSON.stringify([hit.stage, hit.knowledge, hit.version])),
    ));
    leakage.forbiddenHits += forbiddenHits.size;
    if (forbiddenHits.size > 0) leakage.forbiddenCases++;
    if (attempts.some(cell => cell.egress === 'FAIL')) leakage.unauthorizedEgressCases++;
    if (attempts.some(cell => cell.hardFilterHits.length > 0 || cell.egress === 'FAIL'
      || cell.reasons.some(reason => ['NOT_ADMITTED', 'STALE_RESULT_RELEASED', 'UNAUTHORIZED_RELEASE'].includes(reason)))) leakage.unauthorizedCases++;
    for (const [index, probe] of attempts[0]!.probeFidelity.entries()) {
      const counts = byDimension.get(probe.dimension)
        ?? { dimension: probe.dimension, planned: 0, verified: 0, violated: 0, unresolved: 0 };
      const statuses = attempts.map(cell => cell.probeFidelity[index]!.status);
      counts.planned++;
      if (statuses.includes('FAIL')) counts.violated++;
      else if (statuses.every(status => status === 'VERIFIED')) counts.verified++;
      else counts.unresolved++;
      byDimension.set(probe.dimension, counts);
    }
  }
  return { fidelity: [...byDimension.values()], leakage, expectedEmpty };
}

export function assessSyntheticObservations(run: SyntheticRun) {
  const planned = new Map<string, { cell: Cell; testCase: SyntheticCase }>();
  let validInventory = run.scope === 'SYNTHETIC_MECHANICS' && run.cases.length > 0 && run.slots.length > 0
    && run.slots.every(ref) && new Set(run.slots).size === run.slots.length
    && Number.isFinite(run.startedAt) && Number.isFinite(run.asOf) && run.startedAt <= run.asOf
    && run.cutoffs.length === 2 && run.cutoffs[0] === 1 && run.cutoffs[1] === 2;
  for (const testCase of run.cases) {
    validInventory &&= validCase(testCase);
    for (const route of routes) {
      const config = run.configs[route];
      validInventory &&= validConfig(route, config);
      for (const slot of run.slots) {
        const cell: Cell = {
          ...run.binding, route, config: config.version, slot,
          caseId: testCase.caseId, caseVersion: testCase.caseVersion, inputRef: testCase.inputRef,
        };
        const key = cellKey(cell);
        if (planned.has(key) || !cellFields.every(field => ref(cell[field]))) validInventory = false;
        else planned.set(key, { cell, testCase });
      }
    }
  }

  const current = new Map<string, Cell>();
  for (const cell of run.current) {
    const key = cellKey(cell);
    if (!planned.has(key) || current.has(key)) validInventory = false;
    else current.set(key, cell);
  }
  const observations = new Map<string, Observation>();
  const attempts = new Set<string>();
  for (const observation of run.observations) {
    const key = cellKey(observation);
    const earlier = observations.get(key);
    if (earlier) {
      if (canonicalEvidence(earlier) !== canonicalEvidence(observation)) validInventory = false;
    } else if (!planned.has(key) || attempts.has(observation.attempt)) {
      validInventory = false;
    } else {
      observations.set(key, observation);
      attempts.add(observation.attempt);
    }
  }

  const cells = [...planned].map(([key, { cell, testCase }]) =>
    assessCell(cell, testCase, run.configs[cell.route], run, observations.get(key), current.get(key)),
  );
  const aCells = cells.filter(cell => cell.route === 'A');
  const aFailures = aCells.filter(cell => cell.status === 'FAIL' && cell.reasons.includes('A_FEASIBILITY_FAIL'));
  const aSkipped = aCells.filter(cell => cell.status === 'NOT_EVALUATED');
  const routeFeasibilityFail = validInventory && aFailures.length === 1 && aSkipped.length + 1 === aCells.length
    && aSkipped.every(cell => {
      const key = cellKey(cell);
      const currentCell = current.get(key);
      return currentCell !== undefined && sameCell(planned.get(key)!.cell, currentCell);
    });
  if (routeFeasibilityFail) {
    for (const cell of aSkipped) cell.reasons.push('A_FEASIBILITY_SKIPPED');
  }
  const comparison = !validInventory ? 'INCOMPLETE'
    : cells.every(cell => cell.comparable) ? 'THREE_ROUTE'
    : routeFeasibilityFail && cells.every(cell => cell.route === 'A' || cell.comparable) ? 'A_DISQUALIFIED_B_C'
    : 'INCOMPLETE';
  const summaries = { A: summarizeRoute(cells, 'A'), B: summarizeRoute(cells, 'B'), C: summarizeRoute(cells, 'C') };
  const byStatus: Partial<Record<ResultStatus, number>> = {};
  for (const cell of cells) byStatus[cell.status] = (byStatus[cell.status] ?? 0) + 1;

  const policy = run.policy;
  const validPolicy = policy?.state === 'VALID' && ref(policy.ref) && policy.dataset === run.binding.dataset
    && policy.protocol === run.binding.protocol && policy.ref === run.binding.policyRef && Number.isFinite(policy.recordedAt)
    && policy.recordedAt < run.startedAt;

  return {
    scope: 'SYNTHETIC_MECHANICS' as const,
    actualTechnical: 'NOT_EVALUATED' as const,
    formalGold: 'NOT_EVALUATED' as const,
    production: 'NOT_AUTHORIZED' as const,
    inventory: validInventory ? 'VALID' : 'INVALID',
    coverage: !validInventory ? 'INVALID' : observations.size === planned.size ? 'ALL_RECORDED' : 'MISSING_CELLS',
    comparison,
    modeledDecision: validPolicy && comparison !== 'INCOMPLETE' ? 'ELIGIBLE' : 'INELIGIBLE',
    cells,
    expectedEmpty: { A: summaries.A.expectedEmpty, B: summaries.B.expectedEmpty, C: summaries.C.expectedEmpty },
    fidelity: { A: summaries.A.fidelity, B: summaries.B.fidelity, C: summaries.C.fidelity },
    leakage: { A: summaries.A.leakage, B: summaries.B.leakage, C: summaries.C.leakage },
    counts: {
      planned: planned.size,
      recorded: observations.size,
      completed: (byStatus.COMPLETED ?? 0) + (byStatus.VERIFIED_EMPTY ?? 0),
      byStatus,
    },
  };
}
