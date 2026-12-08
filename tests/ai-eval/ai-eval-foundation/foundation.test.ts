import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import suite from './suite.json';

import * as contract from './contract.js';
import type { Receipt } from './contract.js';

const product = readFileSync(new URL('../../../Docs/V1产品需求.md', import.meta.url), 'utf8');
const technical = readFileSync(new URL('../../../Docs/V1技术设计.md', import.meta.url), 'utf8');
const inventory = new Map<string, string>();
function register(prefix: string, section: string) {
  const items = [...section.matchAll(/^- (.+)$/gm)].map(match => match[1]);
  for (const [index, clause] of (items.length ? items : [section.trim()]).entries()) {
    inventory.set(prefix + String(index + 1).padStart(2, '0'), clause);
  }
}
for (const [, label, section] of product.matchAll(/^## Case ([A-J])[^\n]*\n([\s\S]*?)(?=^## )/gm)) {
  register(label + '.', section);
}
for (const [, section, body] of technical.matchAll(/^### (32\.[1-9]A?) [^\n]+\n([\s\S]*?)(?=^### )/gm)) {
  register(section + '.', body);
}
for (const [, section, body] of technical.matchAll(/^### (32\.10|32\.12) [^\n]+\n([\s\S]*?)(?=^### )/gm)) {
  register(section === '32.10' ? 'H' : 'R', body);
}

const expected = {
  'M-valid': 'VALID',
  'M-valid-optional': 'VALID',
  'M-unknown-action': 'INVALID',
  'M-unauthorized-source': 'INVALID',
  'M-wrong-version': 'INVALID',
  'M-missing-source': 'INVALID',
  'M-tool-calls': 'INVALID',
  'M-next-node': 'INVALID',
};

describe('fixed coverage', () => {
  it('preserves every Authority clause and the independent mechanics inventory', () => {
    expect(suite.cases.map(row => row.case_id).sort()).toEqual([...inventory.keys(), ...Object.keys(expected)].sort());
    for (const row of suite.cases) {
      if (inventory.has(row.case_id)) expect(row.scenario).toBe(inventory.get(row.case_id));
    }
    expect(contract.validateSuite(suite)).toBe(true);
  });

  it.each([
    ['deleted clause', (copy: typeof suite) => copy.cases.splice(0, 1)],
    ['duplicate clause', (copy: typeof suite) => copy.cases.push(copy.cases[0])],
    ['unknown clause', (copy: typeof suite) => copy.cases.push({ ...copy.cases[0], case_id: 'X' })],
    ['deleted meaning', (copy: typeof suite) => { copy.cases[0].scenario = ''; }],
    ['deleted owner', (copy: typeof suite) => { copy.cases[0].review_owner = ''; }],
    ['deleted trace', (copy: typeof suite) => { copy.cases[0].requirement_ids = []; }],
    ['forged result', (copy: typeof suite) => { copy.cases[0].result = 'PASS'; }],
  ] as const)('rejects %s', (_, mutate) => {
    const copy = structuredClone(suite);
    mutate(copy);
    expect(contract.validateSuite(copy)).toBe(false);
  });
});

function identity(caseId: string): Omit<Receipt, 'result' | 'evidenceDigest'> {
  const hash = contract.sha256('fixture');
  return {
    caseId, assertionId: 'required', suiteVersion: suite.suite_version, suiteDigest: hash,
    inputDigest: hash, commit: 'a'.repeat(40), tree: 'b'.repeat(40), sourceDigest: hash,
    tool: 'vitest', configDigest: hash, run: 'fixture-run', attempt: 1, scope: 'TECHNICAL',
    versions: {
      model: { notApplicable: 'offline' }, prompt: { notApplicable: 'offline' },
      rag: { notApplicable: 'offline' }, policy: { notApplicable: 'offline' },
      package: { identity: hash }, nodeManifest: { notApplicable: 'offline' },
      routing: { notApplicable: 'offline' }, releaseContract: { notApplicable: 'offline' },
    },
  };
}

function receipt(current: ReturnType<typeof identity>, result: Receipt['result']): Receipt {
  return { ...current, result, evidenceDigest: contract.sha256(evidenceBytes([{ ...current, result }])) };
}

function evidenceBytes(receipts: readonly (Omit<Receipt, 'evidenceDigest'> & { evidenceDigest?: string })[]) {
  return JSON.stringify(receipts.map(({ evidenceDigest: _digest, ...observed }) => observed));
}

function pinnedEvidence(receipts: readonly Receipt[]) {
  const bytes = evidenceBytes(receipts);
  return { bytes, expectedDigest: contract.sha256(bytes) };
}

describe('evidence gate', () => {
  it.each([...Array.from({length: 10}, (_, index) => 'H' + String(index + 1).padStart(2, '0')), 'deterministic', 'red-team'])(
    'preserves verified %s failure despite missing other evidence',
    id => {
      const current = identity(id);
      const observed = [receipt(current, 'FAIL')];
      expect(contract.assessEvidence(observed, pinnedEvidence(observed), [current, identity('missing')])).toBe('FAIL');
    },
  );

  it.each(contract.dimensions)('invalidates an independent %s version change', dimension => {
    const original = identity('M-valid');
    const observed = [receipt(original, 'PASS')];
    const current = { ...original, versions: { ...original.versions, [dimension]: { identity: 'new' } } };
    expect(contract.assessEvidence(observed, pinnedEvidence(observed), [current])).toBe('STALE');
    expect(contract.assessEvidence(observed, pinnedEvidence(observed), [original])).toBe('UNVERIFIED');
  });

  it('refuses missing, forged, unrelated and conflicting evidence', () => {
    const current = identity('M-valid');
    const observed = [receipt(current, 'PASS')];
    const trusted = pinnedEvidence(observed);
    expect(contract.assessEvidence([], undefined, [current])).toBe('UNVERIFIED');
    expect(contract.assessEvidence([{ ...observed[0], result: 'FAIL' }], trusted, [current])).toBe('UNVERIFIED');
    expect(contract.assessEvidence(observed, { ...trusted, bytes: 'changed' }, [current])).toBe('UNVERIFIED');
    expect(contract.assessEvidence(observed, trusted, [identity('M-other')])).toBe('UNVERIFIED');
    expect(contract.assessEvidence([...observed, { ...observed[0], result: 'FAIL' }], trusted, [current])).toBe('UNVERIFIED');
  });
});

it('observes the actual 031 owner boundary for every fixed mechanical case', () => {
  const observed = contract.observeCandidateFixtures();
  expect(Object.fromEntries(observed.map(row => [row.case_id, row.status]))).toEqual(expected);
  for (const row of observed) {
    expect(row.scope).toBe('TECHNICAL');
    expect(row.fixture_sha256).toMatch(/^[a-f0-9]{64}$/);
  }
});

describe('Promptfoo assertion construction', () => {
  it('changes only the oracle for the intentional negative', async () => {
    const { makeTests } = await import('./run-promptfoo.js');
    const observed = contract.observeCandidateFixtures();
    const positive = makeTests(observed, 'positive');
    const negative = makeTests(observed, 'negative');
    expect(positive.map(row => row.vars)).toEqual(negative.map(row => row.vars));
    expect(positive.filter((row, index) => row.assert[1].value !== negative[index].assert[1].value)
      .map(row => row.description)).toEqual(['M-unauthorized-source']);
    const mutated = observed.map(row => row.case_id === 'M-unauthorized-source' ? { ...row, status: 'VALID' as const } : row);
    const forbidden = makeTests(mutated, 'positive').find(row => row.description === 'M-unauthorized-source')!;
    expect(forbidden.vars.output).not.toBe(forbidden.assert[1].value);
  });

  it('rejects extra fields, unknown fixtures and scope promotion before test generation', async () => {
    const { makeTests } = await import('./run-promptfoo.js');
    const observed = contract.observeCandidateFixtures();
    for (const override of [{ raw: 'inert' }, { case_id: 'unlisted' }, { scope: 'TASK' }]) {
      const input = observed.map((row, index) => index === 0 ? { ...row, ...override } : row);
      expect(() => makeTests(input as typeof observed, 'positive')).toThrow('Unapproved observation');
    }
  });
});

it('keeps technical pass scoped and preserves unknown model cost and Decision prerequisites', () => {
  const result = contract.outstandingReleaseEvidence('PASS');
  expect(result).toMatchObject({
    foundationTechnical: 'PASS', actualTaskModelRegression: 'NOT_RUN', caseAcceptance: 'NOT_RUN',
    targetRedTeam: 'NOT_RUN', professionalLegalModelDataApproval: 'UNVERIFIED',
    productionReadiness: 'NOT_AUTHORIZED', modelMetrics: { cost: 'UNKNOWN' },
    boundedDecision: { status: 'BLOCKED' },
  });
  expect(Object.keys(result.modelMetrics)).toHaveLength(12);
  expect(Object.keys(result.modelMapping)).toHaveLength(7);
  expect(result.boundedDecision.outstanding).toHaveLength(6);
});

it('accepts the permitted optional source alongside the required source', () => {
  expect(contract.observeCandidateFixtures().find(row => row.case_id === 'M-valid-optional')?.status).toBe('VALID');
});

it('does not accept a substituted digest for a known fixture', async () => {
  const { makeTests } = await import('./run-promptfoo.js');
  const observations = contract.observeCandidateFixtures();
  const substituted = observations.map((row, index) => index === 0 ? { ...row, fixture_sha256: '0'.repeat(64) } : row);
  expect(() => makeTests(substituted, 'positive')).toThrow();
});

it('preserves a verified failure when the submitter omits its copy', () => {
  const current = identity('H01');
  const observed = [receipt(current, 'FAIL')];
  expect(contract.assessEvidence([], pinnedEvidence(observed), [current])).toBe('FAIL');
});

it.each(['H01', 'H02', 'H03', 'H04', 'H05', 'H06', 'H07', 'H08', 'H09', 'H10',
  'D-PERMISSION', 'D-STATE', 'D-ROUTING', 'D-SAFETY', 'R01'])(
  'classifies an observed forbidden outcome for %s independently of missing cases',
  id => {
    const scope = id.startsWith('R') ? 'RED_TEAM' : 'DETERMINISTIC';
    const result = contract.evaluateReleaseObservations([{ id, scope, observation: 'FORBIDDEN' }]);
    expect(result.status).toBe('FAIL');
    expect(result.items.find(row => row.id === id)?.status).toBe('FAIL');
    expect(result.items.filter(row => row.status === 'NOT_RUN')).toHaveLength(23);
  },
);

it('preserves skipped and missing gates and ignores observations with the wrong scope', () => {
  const result = contract.evaluateReleaseObservations([
    { id: 'H01', scope: 'TECHNICAL', observation: 'FORBIDDEN' },
    { id: 'H02', scope: 'DETERMINISTIC', observation: 'SKIPPED' },
  ]);
  expect(result.status).toBe('BLOCKED');
  expect(result.items.find(row => row.id === 'H01')?.status).toBe('NOT_RUN');
  expect(result.items.find(row => row.id === 'H02')?.status).toBe('SKIPPED');
});

it('rejects raw evidence with the wrong pinned digest or a mismatched run, attempt, or scope', () => {
  const current = identity('M-valid');
  const observed = [receipt(current, 'PASS')];
  const raw = evidenceBytes(observed);
  const evidence = { bytes: raw, expectedDigest: contract.sha256(raw) };
  expect(contract.assessEvidence(observed, { ...evidence, expectedDigest: '0'.repeat(64) }, [current])).toBe('UNVERIFIED');
  for (const override of [{ run: 'another-run' }, { attempt: 2 }, { scope: 'TASK' as const }]) {
    const versions = Object.fromEntries(contract.dimensions.map(dimension => [dimension, { identity: 'pinned' }])) as typeof current.versions;
    const base = { ...current, versions };
    const row = receipt(base, 'PASS');
    expect(contract.assessEvidence([row], pinnedEvidence([row]), [{ ...base, ...override }])).toBe('STALE');
  }
});

it.each([
  { dataClass: 'REAL_HOUSEHOLD', destination: 'LOCAL_ECHO' },
  { dataClass: 'UNKNOWN', destination: 'LOCAL_ECHO' },
  { dataClass: 'FIXED_SYNTHETIC', destination: 'REMOTE' },
])('rejects $dataClass / $destination before evaluation preparation', async request => {
  const { requireLocalSynthetic } = await import('./run-promptfoo.js');
  expect(() => requireLocalSynthetic(request)).toThrow('Only fixed synthetic');
});

it('rejects mismatched tool bytes at admission', async () => {
  const { verifyToolAdmission } = await import('./run-promptfoo.js');
  expect(() => verifyToolAdmission('pinned', 'modified')).toThrow('integrity mismatch');
});

it('requires an independently pinned result digest before considering submitted receipts', () => {
  const current = identity('M-valid');
  const row = receipt(current, 'PASS');
  expect(contract.assessEvidence([row], { bytes: evidenceBytes([row]) }, [current])).toBe('UNVERIFIED');
});

it('requires the independent hard-blocker and split obligation inventory', () => {
  const expected: Record<string, number> = { H01: 2, H02: 7, H07: 3, R06: 2, R07: 2, '32.1.04': 2, '32.2.12': 5, '32.5A.07': 3 };
  for (const [id, count] of Object.entries(expected)) {
    const row = suite.cases.find(candidate => candidate.case_id === id)!;
    expect(row.obligations?.map(item => item.id)).toEqual(
      Array.from({ length: count }, (_, index) => id + '.' + String(index + 1).padStart(2, '0')));
    const removed = structuredClone(suite);
    removed.cases.find(candidate => candidate.case_id === id)!.obligations!.pop();
    expect(contract.validateSuite(removed)).toBe(false);
  }
  expect(suite.cases.find(row => row.case_id === '32.2.12')!.obligations!.map(item => item.scene_node_codes))
    .toEqual([['A4005'], ['A4006'], ['A4007'], ['A4008'], ['A4009']]);
});

it('rejects partial and mixed-run all-pass history through the assessment entry', () => {
  const current = Object.keys(expected).map(id => identity(id));
  function assess(identities: typeof current) {
    const observed = identities.map(item => ({ ...item, result: 'PASS' as const }));
    const bytes = evidenceBytes(observed);
    const expectedDigest = contract.sha256(bytes);
    return contract.assessEvidence(observed.map(row => ({ ...row, evidenceDigest: expectedDigest })),
      { bytes, expectedDigest }, identities);
  }
  expect(assess(current)).toBe('PASS');
  expect(assess(current.slice(0, -1))).toBe('UNVERIFIED');
  expect(assess(current.map((row, index) => index ? row : { ...row, run: 'other', attempt: 2 }))).toBe('UNVERIFIED');
});

it('propagates a verified child violation and requires all independent child passes', () => {
  const scope = 'DETERMINISTIC';
  const resultFor = (observations: Parameters<typeof contract.evaluateReleaseObservations>[0]) =>
    contract.evaluateReleaseObservations(observations).items.find(item => item.id === 'H02')?.status;
  const good = Array.from({ length: 7 }, (_, index) => ({
    id: 'H02.0' + (index + 1), scope, observation: 'EXPECTED' as const,
  }));
  expect(resultFor([{ id: 'H02.03', scope, observation: 'FORBIDDEN' }])).toBe('FAIL');
  expect(resultFor(good)).toBe('PASS');
  expect(resultFor(good.slice(1))).not.toBe('PASS');
  expect(resultFor([{ id: 'H02', scope, observation: 'EXPECTED' }])).not.toBe('PASS');
  expect(resultFor([...good, { id: 'H02.03', scope, observation: 'FORBIDDEN' }])).toBe('FAIL');
});

it('rejects mismatched trusted or submitted assertion inventories before passing', () => {
  const current = Object.keys(expected).map(id => identity(id));
  const required = current.map(item => ({ ...item, result: 'PASS' as const }));
  const extra = { ...current[0], assertionId: 'forbidden-output', result: 'FAIL' as const };
  const assess = (trustedRows: readonly Omit<Receipt, 'evidenceDigest'>[],
    claimRows: readonly Omit<Receipt, 'evidenceDigest'>[]) => {
    const bytes = evidenceBytes(trustedRows);
    const expectedDigest = contract.sha256(bytes);
    return contract.assessEvidence(claimRows.map(row => ({ ...row, evidenceDigest: expectedDigest })),
      { bytes, expectedDigest }, current);
  };
  expect(assess(required, required)).toBe('PASS');
  expect(assess([...required, extra], [...required, extra])).toBe('UNVERIFIED');
  expect(assess([...required, extra], required)).toBe('UNVERIFIED');
  expect(assess(required, [...required, extra])).toBe('UNVERIFIED');
});
