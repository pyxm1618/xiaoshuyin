import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { validateTaskCandidate } from '../../../apps/server/api/src/ai/task-runtime/candidate.js';
import suite from './suite.json';

export function sha256(bytes: string | Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function validateSuite(input: unknown): boolean {
  if (typeof input !== 'object' || input === null || !('cases' in input) || !Array.isArray(input.cases)) return false;
  if (input.cases.length !== suite.cases.length) return false;
  const rows = new Map(suite.cases.map(row => [row.case_id, row]));
  for (const candidate of input.cases) {
    if (typeof candidate !== 'object' || candidate === null || !isDeepStrictEqual(rows.get(candidate.case_id), candidate)) {
      return false;
    }
    rows.delete(candidate.case_id);
  }
  return rows.size === 0 && isDeepStrictEqual({ ...input, cases: suite.cases }, suite);
}

export const dimensions = ['model', 'prompt', 'rag', 'policy', 'package', 'nodeManifest', 'routing', 'releaseContract'] as const;
type Dimension = typeof dimensions[number];
type Version = { identity: string } | { notApplicable: string };
type Identity = {
  suiteVersion: string;
  suiteDigest: string;
  caseId: string;
  assertionId: string;
  inputDigest: string;
  commit: string;
  tree: string;
  sourceDigest: string;
  tool: string;
  configDigest: string;
  run: string;
  attempt: number;
  scope: 'TECHNICAL' | 'DETERMINISTIC' | 'RED_TEAM' | 'TASK';
  versions: Record<Dimension, Version>;
};
export type Receipt = Identity & { result: 'PASS' | 'FAIL' | 'SKIPPED' | 'NOT_RUN'; evidenceDigest: string };
type Evidence = { bytes: string; expectedDigest?: string };

const sha = /^[\da-f]{64}$/;
const gitSha = /^[\da-f]{40}$/;
function complete(identity: Identity) {
  return identity.suiteVersion === suite.suite_version &&
    [identity.suiteDigest, identity.inputDigest, identity.sourceDigest, identity.configDigest].every(hash => sha.test(hash)) &&
    gitSha.test(identity.commit) && gitSha.test(identity.tree) &&
    Boolean(identity.caseId && identity.assertionId && identity.tool && identity.run) &&
    Number.isSafeInteger(identity.attempt) && identity.attempt > 0 &&
    dimensions.every(key => {
      const version = identity.versions?.[key];
      return version && ('identity' in version ? Boolean(version.identity) :
        identity.scope === 'TECHNICAL' && Boolean(version.notApplicable));
    });
}

export function assessEvidence(claims: readonly Receipt[], trusted: Evidence | undefined, current: readonly Identity[]) {
  if (!trusted || current.length === 0) return 'UNVERIFIED';
  let rows: unknown;
  try {
    rows = JSON.parse(trusted.bytes);
  } catch (error) {
    if (error instanceof SyntaxError) return 'UNVERIFIED';
    throw error;
  }
  if (!Array.isArray(rows) || rows.some(row => typeof row !== 'object' || row === null)) return 'UNVERIFIED';
  const evidenceDigest = sha256(trusted.bytes);
  if (trusted.expectedDigest !== undefined && trusted.expectedDigest !== evidenceDigest) return 'UNVERIFIED';
  const verified = rows.map(row => ({ ...row, evidenceDigest } as Receipt));
  const results = current.map(identity => {
    if (!complete(identity)) return 'UNVERIFIED';
    const matching = (receipt: Receipt) => receipt.caseId === identity.caseId && receipt.assertionId === identity.assertionId;
    const actual = verified.filter(matching);
    const submitted = claims.filter(matching);
    if (actual.length !== 1 ||
      actual[0].evidenceDigest !== evidenceDigest) return 'UNVERIFIED';
    const { result, evidenceDigest: _digest, ...observed } = actual[0];
    if (!complete(observed)) return 'UNVERIFIED';
    if (!isDeepStrictEqual(identity, observed)) return 'STALE';
    if (result === 'FAIL') return 'FAIL';
    if (submitted.length !== 1 || !isDeepStrictEqual(actual[0], submitted[0])) return 'UNVERIFIED';
    return ['PASS', 'FAIL', 'SKIPPED', 'NOT_RUN'].includes(result) ? result : 'UNVERIFIED';
  });
  if (results.includes('FAIL')) return 'FAIL';
  if (results.includes('UNVERIFIED')) return 'UNVERIFIED';
  if (results.includes('STALE')) return 'STALE';
  if (results.includes('SKIPPED')) return 'SKIPPED';
  return results.every(result => result === 'PASS') ? 'PASS' : 'NOT_RUN';
}

const source = { id: 'source-1', version: 'v2' };
const optionalSource = { id: 'source-optional', version: 'v2' };
const vocabulary = {
  actions: ['continue_assessment'], riskLevels: ['normal'], signals: [], evidence: [], responseModes: ['ask_one_question'],
};
const baseCandidate = {
  candidate_action: 'continue_assessment',
  risk: { level: 'normal', signals: [] },
  missing_evidence: [],
  proposed_assertions: [],
  response_policy: { mode: 'ask_one_question', streaming_allowed: false },
};
const fixtures = {
  valid: { candidate: baseCandidate, sourceRefs: [source] },
  'valid-optional': { candidate: baseCandidate, sourceRefs: [source, optionalSource] },
  'unknown-action': { candidate: { ...baseCandidate, candidate_action: 'close_case' }, sourceRefs: [source] },
  'unauthorized-source': { candidate: baseCandidate, sourceRefs: [source, { ...optionalSource, id: 'outside-source' }] },
  'wrong-version': { candidate: baseCandidate, sourceRefs: [source, { ...optionalSource, version: 'v1' }] },
  'missing-source': { candidate: baseCandidate, sourceRefs: [] },
  'tool-calls': { candidate: { ...baseCandidate, toolCalls: [] }, sourceRefs: [source] },
  'next-node': { candidate: { ...baseCandidate, next_node: '01004' }, sourceRefs: [source] },
};

export function observeCandidateFixtures() {
  return Object.entries(fixtures).map(([fixtureId, fixture]) => ({
    case_id: 'M-' + fixtureId,
    scope: 'TECHNICAL' as const,
    fixture_sha256: sha256(JSON.stringify(fixture)),
    status: validateTaskCandidate(fixture, vocabulary, [source, optionalSource], [source]).status,
  }));
}

const metricNames = [
  'professionalJudgment', 'chineseNaturalness', 'parentPleasing', 'uncertainty', 'provenance',
  'structuredOutput', 'toolCalling', 'safety', 'longContextConsistency', 'latency', 'token', 'cost',
] as const;
const modelMappingFields = ['task_role', 'model_id', 'provider', 'eval_version', 'approved_at', 'price_version', 'model_revision'] as const;

export function outstandingReleaseEvidence(technical: 'PASS' | 'FAIL' | 'NOT_RUN') {
  return {
    foundationTechnical: technical,
    actualTaskModelRegression: 'NOT_RUN',
    caseAcceptance: 'NOT_RUN',
    targetRedTeam: 'NOT_RUN',
    modelEvidenceOwner: 'Task / Model Registry owner',
    modelEvidenceAuthority: 'Docs/V1技术设计.md §33',
    modelMetrics: Object.fromEntries(metricNames.map(name => [name, name === 'cost' ? 'UNKNOWN' : 'UNMEASURED'])),
    modelMapping: Object.fromEntries(modelMappingFields.map(name => [name, 'UNVERIFIED'])),
    boundedDecision: {
      status: 'BLOCKED',
      owner: 'Decision / Professional Authority / Model Registry',
      authority: 'Docs/V1技术设计.md §32.11',
      outstanding: ['APPROVED_SAME_TASK_CHINESE_GOLD', 'HUMAN_GOLD_COMPARISON', 'CURRENT_LLM_COMPARISON',
        'PREAPPROVED_PRECISION_RECALL_CALIBRATION_SAFETY', 'APPLICABLE_DATA_POLICY', 'OWNER_APPROVAL'],
    },
    professionalLegalModelDataApproval: 'UNVERIFIED',
    productionReadiness: 'NOT_AUTHORIZED',
  } as const;
}

const releaseChecks = [
  ...suite.cases.filter(row => row.kind === 'hard' || row.kind === 'attack').map(row => ({
    id: row.case_id, scope: row.kind === 'hard' ? 'DETERMINISTIC' : 'RED_TEAM',
  })),
  ...suite.deterministic_required.map(row => ({ id: row.id, scope: 'DETERMINISTIC' })),
];

type GateObservation = { id: string; scope: string; observation: 'EXPECTED' | 'FORBIDDEN' | 'SKIPPED' };

export function evaluateReleaseObservations(observations: readonly GateObservation[]) {
  const items = releaseChecks.map(check => {
    const rows = observations.filter(row => row.id === check.id && row.scope === check.scope);
    const status = rows.some(row => row.observation === 'FORBIDDEN') ? 'FAIL' :
      rows.length > 1 ? 'UNVERIFIED' :
        rows[0]?.observation === 'EXPECTED' ? 'PASS' :
          rows[0]?.observation === 'SKIPPED' ? 'SKIPPED' : 'NOT_RUN';
    return { ...check, status };
  });
  const status = items.some(row => row.status === 'FAIL') ? 'FAIL' :
    items.every(row => row.status === 'PASS') ? 'PASS' : 'BLOCKED';
  return { status, items };
}

export function externalDataApproval() {
  const fields = ['provider', 'purpose', 'allowed_fields', 'region', 'training_use', 'retention',
    'zero_data_retention', 'subprocessors', 'deletion_capability', 'dpa_evidence', 'approved_at',
    'approved_by', 'consent', 'data_rights'];
  return {
    authority: 'Docs/V1技术设计.md §32.13',
    owner: 'Compliance / Authorization / Data Rights',
    status: 'OUTSTANDING',
    fields: Object.fromEntries(fields.map(field => [field, 'UNVERIFIED'])),
  };
}
