/**
 * T097 / T112 — OpenAPI semantic checker regression.
 *
 * The checker must NOT treat a `nullable + const` schema as equivalent to a
 * true `oneOf [const, null]` union. JSON Schema evaluates `const` against the
 * whole instance, so:
 *
 *   A: { type: string, const: candidate-binding-v1 }
 *   B: { type: [string, null], const: candidate-binding-v1 }
 *   C: { oneOf: [{ type: string, const: candidate-binding-v1 }, { type: null }] }
 *
 * are three different schemas (A accepts only the literal, B only the literal,
 * C accepts the literal or null). Folding the union into B is the false
 * equivalence fixed for F-06.
 */

import { beforeAll, describe, it, expect } from 'vitest';
import { OwnReturnHistoryResponse, OwnReturnHistoryDetail } from '../../packages/contracts/src/data-request-schemas.js';
import { CaregiverCurrentResumedReturn } from '../../packages/contracts/src/caregiver-action-plan-schemas.js';
import { GoalExplicitClarification } from '../../apps/server/api/src/routes/goals.js';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

// @ts-expect-error - plain .mjs verification helper without type declarations
import { normalize } from '../../scripts/lib/openapi-normalize.mjs';

const ROOT = process.cwd();

function normalized(value: unknown): unknown {
  return normalize(value, { components: { schemas: {} } });
}

function stable(value: unknown): string {
  return JSON.stringify(value);
}

describe('OpenAPI semantic normalizer (T097)', () => {
  it('keeps const-only, nullable+const and a true null union pairwise distinct', () => {
    const constOnly = { type: 'string', const: 'candidate-binding-v1' };
    const nullableConst = { type: ['string', 'null'], const: 'candidate-binding-v1' };
    const trueUnion = {
      oneOf: [
        { type: 'string', const: 'candidate-binding-v1' },
        { type: 'null' },
      ],
    };

    const a = stable(normalized(constOnly));
    const b = stable(normalized(nullableConst));
    const c = stable(normalized(trueUnion));

    expect(a).not.toBe(b);
    expect(b).not.toBe(c);
    expect(a).not.toBe(c);
  });

  it('still folds a genuinely nullable string without const/enum', () => {
    expect(normalized({ anyOf: [{ type: 'string' }, { type: 'null' }] })).toEqual({
      type: ['string', 'null'],
    });
  });

  it('generated candidate-decision is the frozen three-branch decision union', () => {
    const generated = JSON.parse(
      readFileSync(join(ROOT, 'packages/generated/openapi.json'), 'utf-8')
    ) as any;
    const schema = generated.components.schemas.BindingCandidateDecisionRequest;
    expect(Array.isArray(schema.oneOf)).toBe(true);
    expect(schema.oneOf).toHaveLength(3);

    const byDecision = new Map<string, any>(
      schema.oneOf.map((branch: any) => [branch.properties.decision.const, branch])
    );
    const affirm = byDecision.get('AFFIRM')!;
    const reject = byDecision.get('REJECT')!;
    const cancel = byDecision.get('CANCEL')!;

    expect(affirm.required).toContain('confirmationVersion');
    expect(affirm.properties.confirmationVersion).toMatchObject({
      type: 'string',
      const: 'candidate-binding-v1',
    });
    expect(reject.properties.confirmationVersion).toBeUndefined();
    expect(reject.required).not.toContain('confirmationVersion');
    expect(cancel.properties.confirmationVersion).toBeUndefined();
    expect(cancel.required).not.toContain('confirmationVersion');
    for (const branch of [affirm, reject, cancel]) {
      expect(branch.additionalProperties).toBe(false);
    }
  });

  it('generated contract exposes /pairing-decision and no attemptId selector route', () => {
    const generated = JSON.parse(
      readFileSync(join(ROOT, 'packages/generated/openapi.json'), 'utf-8')
    ) as any;
    const paths = Object.keys(generated.paths);
    expect(paths).toContain('/api/v1/identity-bindings/pairing-decision');
    expect(paths).not.toContain('/api/v1/identity-bindings/{attemptId}/decision');
    expect(
      paths.filter((p) => p.startsWith('/api/v1/identity-bindings/'))
    ).toHaveLength(6);
  });

  it('generated pairing request is a strict two-branch decision union', () => {
    const generated = JSON.parse(
      readFileSync(join(ROOT, 'packages/generated/openapi.json'), 'utf-8')
    ) as any;
    const schema = generated.components.schemas.BindingConfirmerDecisionRequest;
    expect(schema.oneOf).toHaveLength(2);
    const byDecision = new Map<string, any>(
      schema.oneOf.map((branch: any) => [branch.properties.decision.const, branch])
    );
    const affirm = byDecision.get('AFFIRM')!;
    const reject = byDecision.get('REJECT')!;
    expect(affirm.properties.targetConfirmed.const).toBe(true);
    expect(affirm.properties.candidateRecognized.const).toBe(true);
    expect(reject.properties.targetConfirmed.const).toBe(false);
    expect(reject.properties.candidateRecognized.const).toBe(false);
    expect(affirm.required).toContain('pairingChallenge');
    expect(reject.required).toContain('pairingChallenge');
    expect(affirm.properties.pairingChallenge.pattern).toBe('^[A-Za-z0-9_-]{192}$');
    expect(reject.properties.pairingChallenge.pattern).toBe('^[A-Za-z0-9_-]{192}$');
    for (const branch of [affirm, reject]) {
      expect(branch.required).toContain('confirmationVersion');
      expect(branch.properties.confirmationVersion.const).toBe(
        'second-party-recognition-v1'
      );
    }
  });

  it('generated candidate AFFIRM response carries the fixed 192-char challenge', () => {
    const generated = JSON.parse(
      readFileSync(join(ROOT, 'packages/generated/openapi.json'), 'utf-8')
    ) as any;
    const schema = generated.components.schemas.BindingCandidatePairingResponse;
    expect(schema.required).toEqual(expect.arrayContaining(['binding', 'pairingChallenge']));
    expect(schema.properties.pairingChallenge.minLength).toBe(192);
    expect(schema.properties.pairingChallenge.maxLength).toBe(192);
    expect(schema.properties.pairingChallenge.pattern).toBe('^[A-Za-z0-9_-]{192}$');
  });

  it('a bad fixture that folds the true union is rejected by the comparator', () => {
    // `openapi-check` already proves the frozen YAML equals the generated
    // three-branch union, so the generated schema stands in for the frozen
    // shape here. A hand-shaped "nullable + const" replacement must not compare
    // equal to it.
    const generated = JSON.parse(
      readFileSync(join(ROOT, 'packages/generated/openapi.json'), 'utf-8')
    ) as any;
    const frozenShape =
      generated.components.schemas.BindingCandidateDecisionRequest;

    const folded = {
      type: ['object', 'null'],
      const: 'candidate-binding-v1',
      additionalProperties: false,
    };
    expect(stable(normalize(frozenShape, generated))).not.toBe(
      stable(normalize(folded, { components: { schemas: {} } }))
    );
  });
});
const caregiverProposalPath = '/api/v1/cases/{id}/plans/propose';
const timestampSpec = JSON.parse(
  readFileSync(join(ROOT, 'packages/generated/openapi.json'), 'utf-8')
);
const proposalReviewAt = timestampSpec.paths[caregiverProposalPath]
  ?.post?.requestBody?.content?.['application/json']?.schema?.properties?.reviewAt;
const completeNextReviewTimes = [
  timestampSpec.components.schemas.CaregiverCompleteReviewRequest,
  timestampSpec.components.schemas.CaregiverReviewMutationRequest?.anyOf
    ?.find((branch: any) => Array.isArray(branch.oneOf)),
].map((request) => request?.oneOf
  ?.find((branch: any) => branch.properties?.requestedNextAction?.const === 'CONTINUE')
  ?.properties?.nextReview?.properties?.dueAt);

const caregiverReviewPostSchema = timestampSpec.paths['/api/v1/cases/{id}/reviews']
  .post.requestBody.content['application/json'].schema;
const resumePlanComponent = timestampSpec.components.schemas.CaregiverResumePlanRequest;
const resumePlanMutationBranch = timestampSpec.components.schemas.CaregiverReviewMutationRequest?.anyOf
  ?.flatMap((branch: any) => branch.oneOf ?? [])
  .find((branch: any) => branch.properties?.operation?.const === 'RESUME_PLAN');
const resumeNextReviewTimes = [resumePlanComponent, resumePlanMutationBranch]
  .map((request) => request?.properties?.nextReview?.properties?.dueAt);

describe('Caregiver RESUME_PLAN nextReview.dueAt timestamp pattern', () => {
  it('preserves the frozen offset-aware pattern on the component and the public POST request branch', () => {
    expect(caregiverReviewPostSchema).toEqual({ $ref: '#/components/schemas/CaregiverReviewMutationRequest' });
    expect(resumePlanComponent.properties.operation.const).toBe('RESUME_PLAN');
    for (const field of resumeNextReviewTimes) {
      expect(field).toMatchObject({ type: 'string', format: 'date-time', pattern: proposalReviewAt.pattern });
      const pattern = new RegExp(field.pattern);
      expect(pattern.test('2026-11-07T08:45:02.123456+08:00')).toBe(true);
      expect(pattern.test('2026-11-07T08:45:02-04:00')).toBe(true);
      expect(pattern.test('2026-11-07T08:45:02')).toBe(false);
      expect(pattern.test('2026-02-30T08:45:02+08:00')).toBe(false);
    }
  });
});

describe('Caregiver proposal reviewAt timestamp pattern', () => {
  it('preserves the frozen offset-aware pattern only for the proposal request field', () => {
    const contract = readFileSync(join(
      ROOT, 'specs/phase4-caregiver-action-plan/contracts/caregiver-draft-commands.openapi.yaml'
    ), 'utf-8');
    const proposal = contract.split(`  "${caregiverProposalPath}":\n`)[1];
    const request = proposal?.split('      responses:')[0];
    const frozenPattern = request?.match(/reviewAt:\n[ \t]+type: string\n[ \t]+format: date-time\n[ \t]+pattern: ("[^\n]+")/)?.[1];
    expect(frozenPattern).toBeDefined();
    expect(proposalReviewAt).toMatchObject({ format: 'date-time', pattern: JSON.parse(frozenPattern!) });
    const pattern = new RegExp(proposalReviewAt.pattern);
    expect(pattern.test('2026-11-07T08:45:02.000Z')).toBe(true);
    expect(pattern.test('2026-11-07T08:45:02+08:00')).toBe(true);
    expect(pattern.test('2026-11-07T08:45:02z')).toBe(false);
    expect(pattern.test('2026-02-30T08:45:02+08:00')).toBe(false);
  });
});

// T007/RC3 / TC-R03: the frozen Complete transport accepts an RFC 3339 instant
// with an explicit offset. This is request input only, not a change to any old
// UTC timestamp or to the persisted/history response contract.
describe('Caregiver COMPLETE nextReview.dueAt timestamp patterns', () => {
  it('preserves the frozen offset-aware calendar pattern in both CONTINUE request projections', () => {
    expect(completeNextReviewTimes).toHaveLength(2);
    for (const field of completeNextReviewTimes) {
      expect(field).toMatchObject({ type: 'string', format: 'date-time', pattern: proposalReviewAt.pattern });
      const pattern = new RegExp(field.pattern);
      for (const valid of ['2026-11-07T08:45:02.000Z', '2026-11-07T08:45:02+08:00', '2026-11-01T01:30:00-04:00']) {
        expect(pattern.test(valid), valid).toBe(true);
      }
      for (const invalid of ['2026-02-30T08:45:02+08:00', '2026-11-07T08:45:02z',
        '2026-11-07T08:45:02', '2026-11-07T08:45:02+25:00', '2026-11-07T25:00:00Z']) {
        expect(pattern.test(invalid), invalid).toBe(false);
      }
    }
  });

  it('keeps OPEN and completed history timestamps UTC-only', () => {
    for (const field of [
      timestampSpec.components.schemas.CaregiverReviewOpenView.properties.openedAt,
      timestampSpec.components.schemas.CaregiverReviewCompletedView.properties.openedAt,
      timestampSpec.components.schemas.CaregiverReviewCompletedView.properties.completedAt,
    ]) {
      expect(field.format).toBe('date-time');
      const pattern = new RegExp(field.pattern);
      expect(pattern.test('2026-11-07T08:45:02.000Z')).toBe(true);
      expect(pattern.test('2026-11-07T08:45:02+08:00')).toBe(false);
      expect(pattern.test('2026-02-30T08:45:02Z')).toBe(false);
    }
  });
});

const confirmedReturnDueAt = timestampSpec.paths['/api/v1/cases/{id}/followups']
  ?.get?.responses?.['200']?.content?.['application/json']?.schema?.oneOf
  ?.flatMap((branch: any) => branch.anyOf ?? [])
  ?.find((branch: any) => branch.properties?.view?.const === 'CURRENT_CONFIRMED_RETURN' &&
    branch.properties?.state?.enum?.join(',') === 'SCHEDULED,CANCELLED')
  ?.properties?.dueAt;

const confirmedReturnEntryDueAt = timestampSpec.paths['/api/v1/cases/{id}/followups']
  ?.get?.responses?.['200']?.content?.['application/json']?.schema?.oneOf
  ?.flatMap((branch: any) => branch.anyOf ?? [])
  ?.find((branch: any) => branch.properties?.view?.const === 'CURRENT_CONFIRMED_RETURN_REVIEW_ENTRY' &&
    branch.properties?.state?.const === 'SCHEDULED')
  ?.properties?.dueAt;

describe('Current confirmed return dueAt timestamp pattern', () => {
  it('requires the same six UTC fraction digits on the scheduled Review entry', () => {
    expect(confirmedReturnEntryDueAt).toBeDefined();
    expect(confirmedReturnEntryDueAt).toEqual(confirmedReturnDueAt);
  });

  it('requires six UTC fraction digits only on the arranged response', () => {
    expect(confirmedReturnDueAt).toMatchObject({ type: 'string', format: 'date-time', pattern: expect.any(String) });
    const pattern = new RegExp(confirmedReturnDueAt.pattern);
    for (const valid of ['2026-11-07T08:45:02.000000Z', '2026-11-07T08:45:02.106456Z', '2028-02-29T08:45:02.999999Z']) {
      expect(pattern.test(valid), valid).toBe(true);
    }
    for (const invalid of ['2026-11-07T08:45:02Z', '2026-11-07T08:45:02.000Z', '2026-11-07T08:45:02.0000000Z',
      '2026-11-07T08:45:02.106456+00:00', '2026-02-29T08:45:02.106456Z']) {
      expect(pattern.test(invalid), invalid).toBe(false);
    }
  });
});

// Only the exact opt-in U17 scheduled field has the six-digit response
// precision. Check its real generated object before passing its identity to
// the older 007 pattern inventory; unrelated lookalikes are still checked.
function checkedCurrentResumedReturnTime() {
  const path = timestampSpec.paths['/api/v1/cases/{id}/followups'];
  const { description: _description, ...selector } = path.parameters[2];
  expect(path.parameters).toHaveLength(3);
  expect(path.parameters[1]).toMatchObject({ name: 'planVersionId', in: 'query', required: false });
  expect(selector).toEqual({ name: 'view', in: 'query', required: false, schema: {
    type: 'string', enum: ['CURRENT_CONFIRMED_RETURN', 'CURRENT_CONFIRMED_RETURN_REVIEW_ENTRY', 'CURRENT_RESUMED_RETURN'],
  } });
  const branches = path.get.responses['200'].content['application/json'].schema.oneOf;
  expect(branches).toHaveLength(4);
  expect(branches[0]).toEqual({ $ref: '#/components/schemas/CaregiverExecutionFollowupCollection' });
  const view = { type: 'string', const: 'CURRENT_RESUMED_RETURN' };
  const strict = (properties: Record<string, unknown>) => ({
    type: 'object', properties, required: Object.keys(properties), additionalProperties: false,
  });
  const expectedTime = confirmedReturnDueAt;
  expect(expectedTime).toMatchObject({ type: 'string', format: 'date-time', pattern: expect.any(String) });
  const unavailable = strict({ view, state: { type: 'string', const: 'UNAVAILABLE' } });
  const scheduled = strict({ view, state: { type: 'string', const: 'SCHEDULED' },
    dueAt: expectedTime, timezone: { type: 'string', minLength: 1 },
    trackingMode: { type: 'string', const: 'USER_INITIATED_RETURN' } });
  expect(branches[3]).toEqual({ anyOf: [unavailable, scheduled] });
  const field = branches[3].anyOf[1].properties.dueAt;
  const validTimes = ['2026-11-07T08:45:02.000000Z', '2028-02-29T08:45:02.103456Z'];
  const invalidTimes = ['2026-11-07T08:45:02Z', '2026-11-07T08:45:02.106Z',
    '2026-11-07T08:45:02.10345Z', '2026-11-07T08:45:02.1034567Z',
    '2026-11-07T08:45:02.103456+00:00', '2026-11-07T08:45:02.103456+08:00',
    '2026-02-29T08:45:02.103456Z', '2026-11-07T25:45:02.103456Z'];
  const regex = new RegExp(field.pattern);
  const value = { view: view.const, state: 'SCHEDULED', dueAt: validTimes[0],
    timezone: 'Asia/Kathmandu', trackingMode: 'USER_INITIATED_RETURN' };
  const runtimeAccepts = (data: unknown) => CaregiverCurrentResumedReturn.safeParse(data).success;
  for (const dueAt of validTimes) {
    expect(regex.test(dueAt), dueAt).toBe(true);
    expect(runtimeAccepts({ ...value, dueAt }), dueAt).toBe(true);
  }
  for (const dueAt of invalidTimes) {
    expect(regex.test(dueAt), dueAt).toBe(false);
    expect(runtimeAccepts({ ...value, dueAt }), dueAt).toBe(false);
  }
  const { dueAt: _dueAt, ...missingTime } = value;
  expect(runtimeAccepts(missingTime)).toBe(false);
  expect(runtimeAccepts({ ...value, state: 'CANCELLED' })).toBe(false);
  expect(runtimeAccepts({ ...value, state: 'UNAVAILABLE' })).toBe(false);
  expect(runtimeAccepts({ ...value, timezone: '' })).toBe(false);
  expect(runtimeAccepts({ ...value, planVersionId: '123e4567-e89b-42d3-a456-426614174000' })).toBe(false);
  expect(runtimeAccepts({ ...value, trackingMode: 'DELIVERED' })).toBe(false);
  expect(runtimeAccepts({ view: view.const, state: 'UNAVAILABLE' })).toBe(true);
  return field;
}

it('U17 resumed return keeps the exact disjoint selector, six-digit UTC and honest SCHEDULED / UNAVAILABLE shapes', () => {
  expect(checkedCurrentResumedReturnTime()).toEqual(confirmedReturnDueAt);
});

describe('U17 resumed return exact additive frozen comparator', () => {
  const harness = `
    import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
    import { compareSubset, withExecutionDecline } from './scripts/openapi-check.mjs';
    const frozen = withExecutionDecline(Bun.YAML.parse(readFileSync('specs/phase4-caregiver-action-plan/contracts/caregiver-execution-feedback.openapi.yaml','utf8')), 'CaregiverReportedExecution');
    const generated = JSON.parse(readFileSync('packages/generated/openapi.json','utf8'));
    const endpoint = generated.paths['/api/v1/cases/{id}/followups'];
    const response = endpoint.get.responses['200'];
    const union = response.content['application/json'].schema.oneOf;
    const resume = union[3].anyOf[1];
    const unavailable = union[3].anyOf[0];
    switch (process.argv[1]) {
      case 'valid': break;
      case 'execution-missing-decline': generated.components.schemas.CaregiverReportedExecution.enum.pop(); break;
      case 'execution-extra-state': generated.components.schemas.CaregiverReportedExecution.enum.push('UNAPPROVED'); break;
      case 'execution-replaced-unknown': generated.components.schemas.CaregiverReportedExecution.enum[0] = 'UNAPPROVED'; break;
      case 'selector': endpoint.parameters[2].schema.enum.push('UNKNOWN'); break;
      case 'accept-two': endpoint.get.parameters = [{name:'extra',in:'query'}]; break;
      case 'required-plan': endpoint.parameters[1].required = true; break;
      case 'cancelled': resume.properties.state = {type:'string',enum:['SCHEDULED','CANCELLED']}; break;
      case 'time': resume.properties.dueAt.pattern = resume.properties.dueAt.pattern.replace('\\\\d{6}','\\\\d{3}'); break;
      case 'identity': resume.properties.planVersionId = {type:'string'}; break;
      case 'missing-time': resume.required = resume.required.filter(k => k !== 'dueAt'); break;
      case 'unavailable-expanded': unavailable.additionalProperties = true; break;
      case 'old-default': union[0] = union[3]; break;
      case 'old-continue': union[1].anyOf[1].properties.state.enum = ['SCHEDULED']; break;
      case 'old-review-entry': delete union[2].anyOf[1].properties.planVersionId; break;
      case 'changed-header': delete response.headers['ETag']; break;
      default: throw Error('unknown test probe');
    }
    compareSubset(frozen, generated, 'phase4-caregiver-execution-feedback', new Set());
    console.log('U17 direct comparator completed');
  `;
  const run = (probe: string) => spawnSync('bun', ['-e', harness, probe], {
    cwd: ROOT, encoding: 'utf8', timeout: 15000,
  });
  it('accepts the additive third selector and all original frozen projections', () => {
    const result = run('valid');
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('U17 direct comparator completed');
  });
  it.each(['execution-missing-decline','execution-extra-state','execution-replaced-unknown'])(
    'rejects %s outside the sole approved reported-execution addition', (probe) => {
      const result = run(probe);
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain('[phase4-caregiver-execution-feedback] components.schemas.CaregiverReportedExecution differs');
      expect(result.stdout).not.toContain('U17 direct comparator completed');
    });
  it.each(['selector', 'accept-two', 'required-plan', 'cancelled', 'time', 'identity',
    'missing-time', 'unavailable-expanded', 'old-default', 'old-continue', 'old-review-entry', 'changed-header'
  ])('rejects %s without relaxing any legacy projection', (probe) => {
    const result = run(probe);
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain('/api/v1/cases/{id}/followups relogin');
    expect(result.stdout).not.toContain('U17 direct comparator completed');
  });
});

const withdrawalClosedAt = timestampSpec.components.schemas.CaregiverCaseClosure?.properties?.closedAt;

describe('Caregiver withdrawal history timestamp pattern', () => {
  it('preserves the frozen UTC millisecond pattern at the exact closure response field', () => {
    const yaml = readFileSync(join(ROOT,
      'specs/036-caregiver-case-closure/contracts/withdrawal-history-api.openapi.yaml'), 'utf-8');
    const frozenPattern = yaml.match(/closedAt:\n[ \t]+type: string\n[ \t]+format: date-time\n[ \t]+pattern: '([^']+)'/)?.[1];
    expect(frozenPattern).toBeTypeOf('string');
    expect(timestampSpec.paths['/api/v1/cases/{id}/closure'].get.responses['200']
      .content['application/json'].schema.$ref).toBe('#/components/schemas/CaregiverCaseClosure');
    expect(withdrawalClosedAt).toEqual({ type: 'string', format: 'date-time', pattern: frozenPattern });
    const pattern = new RegExp(withdrawalClosedAt.pattern);
    expect(pattern.test('2028-02-29T08:45:02.123Z')).toBe(true);
    for (const invalid of ['2026-02-29T08:45:02.123Z', '2026-11-07T08:45:02Z',
      '2026-11-07T08:45:02.123456Z', '2026-11-07T08:45:02.123+00:00']) {
      expect(pattern.test(invalid), invalid).toBe(false);
    }
  });
});

const sourceChoicesComponent = 'MeWithDataRequestSourceChoicesResponse';

function ownA2001SourceChoiceTimes(document: typeof timestampSpec) {
  const properties = document.components.schemas[sourceChoicesComponent].properties.dataRequestSourceChoices.properties;
  const choices = properties.items.items.oneOf;
  return {
    selectableRecordedAt: choices.find((branch: any) => branch.properties.state.const === 'SELECTABLE')?.properties.recordedAt,
    unidentifiableRecordedAt: choices.find((branch: any) => branch.properties.state.const === 'UNIDENTIFIABLE')?.properties.recordedAt,
    nextCursor: properties.nextCursor.anyOf.find((branch: any) => branch.type === 'string'),
  };
}

const generatedSourceChoiceTimes = ownA2001SourceChoiceTimes(timestampSpec);

describe('A2001 source choice UTC second timestamps', () => {
  it('checks the frozen exact recordedAt branches and non-null nextCursor individually', () => {
    const frozen = JSON.parse(readFileSync(join(ROOT,
      'specs/038-data-rights-request-intake/self-a2001-source-choice/contracts/self-a2001-source-choice-api.openapi.yaml'),
      'utf-8'));
    const meSchemas = timestampSpec.paths['/api/v1/me'].get.responses['200'].content['application/json'].schema.anyOf;
    expect(meSchemas).toContainEqual({ $ref: `#/components/schemas/${sourceChoicesComponent}` });
    expect(generatedSourceChoiceTimes).toEqual(ownA2001SourceChoiceTimes(frozen));
    for (const field of Object.values(generatedSourceChoiceTimes)) {
      expect(field).toMatchObject({ type: 'string', format: 'date-time', pattern: expect.any(String) });
      const pattern = new RegExp(field.pattern);
      for (const value of ['2026-11-07T08:45:02Z', '2028-02-29T23:59:59Z']) {
        expect(pattern.test(value), value).toBe(true);
      }
      for (const value of ['2026-11-07T08:45:02.000Z', '2026-11-07T08:45:02.000000Z',
        '2026-11-07T08:45:02+00:00', '2026-02-29T08:45:02Z', '2026-11-07T08:45Z']) {
        expect(pattern.test(value), value).toBe(false);
      }
    }
  });
});

const exportDueTimes = [
  timestampSpec.components.schemas.CreateOwnReturnExport.properties.scope.properties.confirmedReturn.properties.dueAt,
  timestampSpec.components.schemas.ConfirmedReturn.properties.dueAt,
];

describe('096 confirmed return export timestamp integrity', () => {
  it('binds the selection and downloaded dueAt to the exact 088 UTC microsecond contract', () => {
    const frozen = readFileSync(join(ROOT,
      'specs/038-data-rights-request-intake/own-confirmed-return-export/contracts/own-confirmed-return-export.openapi.yaml'),
      'utf-8');
    const pattern = frozen.match(/dueAt: \{ type: string, format: date-time, pattern: '([^']+)' \}/)?.[1];
    expect(pattern).toBeTypeOf('string');
    const post = timestampSpec.paths['/api/v1/data-requests'].post;
    expect(post.requestBody.content['application/json'].schema.oneOf).toContainEqual({ $ref: '#/components/schemas/CreateOwnReturnExport' });
    expect(timestampSpec.paths['/api/v1/data-requests/{id}/download'].get.responses['200'].content['application/json'].schema)
      .toEqual({ $ref: '#/components/schemas/ConfirmedReturn' });
    for (const field of exportDueTimes) {
      expect(field).toEqual(confirmedReturnDueAt);
      expect(field).toEqual({ type: 'string', format: 'date-time', pattern });
      const valid = new RegExp(field.pattern);
      expect(valid.test('2028-02-29T08:45:02.106456Z')).toBe(true);
      for (const invalid of ['2026-02-29T08:45:02.106456Z', '2028-02-29T08:45:02.106Z',
        '2028-02-29T08:45:02.106456+00:00', '2028-02-29T08:45:02.1064560Z']) {
        expect(valid.test(invalid), invalid).toBe(false);
      }
    }
  });
});

const verificationResponse = timestampSpec.paths[
  '/api/v1/staff/cases/{caseId}/data-requests/{requestId}/verify-scope'
].post.responses['200'].content['application/json'].schema;
const scopeVerificationSchemas = [
  timestampSpec.components.schemas.StaffDataRequestVerification,
  timestampSpec.components.schemas.DataRequestProgress,
  timestampSpec.components.schemas.DataRequestProgressWithClaim,
  verificationResponse,
  timestampSpec.paths['/api/v1/staff/cases/{caseId}/data-requests/{requestId}/verify-scope']
    .get.responses['200'].content['application/json'].schema,
];
const scopeVerificationTimes = scopeVerificationSchemas.flatMap(schema => [
  schema.properties.verifiedAt, schema.properties.onlineDueAt,
]);

it('099 verification and progress require UTC microseconds for both scope timestamps', () => {
  expect(verificationResponse).toEqual(timestampSpec.components.schemas.StaffDataRequestVerification);
  for (const schema of scopeVerificationSchemas) {
    expect(schema.required).toEqual(expect.arrayContaining(['verifiedAt', 'onlineDueAt']));
  }
  for (const field of scopeVerificationTimes) {
    expect(field).toEqual(confirmedReturnDueAt);
    const valid = new RegExp(field.pattern);
    expect(valid.test('2028-02-29T08:45:02.123456Z')).toBe(true);
    for (const invalid of ['2028-02-29T08:45:02.123Z', '2028-02-29T08:45:02.123456+00:00',
      '2028-02-29T08:45:02.1234567Z', '2027-02-29T08:45:02.123456Z']) {
      expect(valid.test(invalid), invalid).toBe(false);
    }
  }
});

const consentPath = timestampSpec.paths['/api/v1/consents'];
const consentViews = consentPath.get.responses[200].content['application/json'].schema.oneOf;
const modelView = consentViews[1].properties;
const modelNotice = modelView.notice.anyOf[0].properties;
const modelOffsetTimes = [
  consentPath.post.responses[201].content['application/json'].schema.properties.decidedAt,
  modelNotice.validFrom, modelNotice.validUntil, modelView.record.anyOf[0].properties.decidedAt,
  timestampSpec.paths['/api/v1/consents/{id}/revoke'].post.responses[200]
    .content['application/json'].schema.oneOf[1].properties.decidedAt,
];
const modelHistoryTime = consentViews[2].properties.items.items.properties.decidedAt;

it('A2001 keeps offset-aware detail times separate from exact UTC microsecond discovery', () => {
  for (const field of modelOffsetTimes) {
    expect(field).toMatchObject({ type: 'string', format: 'date-time', pattern: proposalReviewAt.pattern });
    expect(new RegExp(field.pattern).test('2028-02-29T08:45:02.123Z')).toBe(true);
  }
  expect(modelHistoryTime).toEqual(confirmedReturnDueAt);
  const history = new RegExp(modelHistoryTime.pattern);
  expect(history.test('2028-02-29T08:45:02.123456Z')).toBe(true);
  expect(history.test('2028-02-29T08:45:02.123Z')).toBe(false);
});

// These four fields are additions to the opt-in 038 history contract, not
// a change to 007. Only hand the actual generated field objects to 007 after
// their location, required shape, exact UTC pattern and runtime examples pass.
function checkedOwnReturnHistoryTimes() {
  const frozen = readFileSync(join(ROOT,
    'specs/038-data-rights-request-intake/own-confirmed-return-export/contracts/own-confirmed-return-export.openapi.yaml'),
    'utf-8');
  const pattern = frozen.match(/dueAt: \{ type: string, format: date-time, pattern: '([^']+)' \}/)?.[1];
  expect(pattern).toBeTypeOf('string');
  const exactTime = { type: 'string', format: 'date-time', pattern };
  expect(exactTime).toEqual(confirmedReturnDueAt);

  const me = timestampSpec.paths['/api/v1/me'].get.responses['200'].content['application/json'].schema.anyOf;
  const detailPath = timestampSpec.paths['/api/v1/data-requests/{id}'].get.responses['200']
    .content['application/json'].schema.anyOf;
  expect(me).toContainEqual({ $ref: '#/components/schemas/OwnReturnHistoryResponse' });
  expect(detailPath).toContainEqual({ $ref: '#/components/schemas/OwnReturnHistoryDetail' });

  const response = timestampSpec.components.schemas.OwnReturnHistoryResponse;
  const detail = timestampSpec.components.schemas.OwnReturnHistoryDetail;
  const itemFields = { id: expect.objectContaining({ type: 'string', format: 'uuid', pattern: expect.any(String) }),
    type: { type: 'string', const: 'EXPORT' },
    scopeKind: { type: 'string', const: 'OWN_CONFIRMED_RETURN' }, submittedAt: exactTime };
  const strictObject = (properties: Record<string, unknown>) => ({
    type: 'object', properties, required: Object.keys(properties), additionalProperties: false,
  });
  const expectedItem = strictObject(itemFields);
  expect(response).toEqual(strictObject({
    dataRequestReceipts: strictObject({
      items: { type: 'array', maxItems: 50, items: expectedItem },
      nextCursor: { type: ['string', 'null'] },
    }),
  }));
  expect(detail.oneOf).toHaveLength(2);
  const ready = detail.oneOf.find((branch: any) => branch.properties?.availability?.const === 'READY');
  const unavailable = detail.oneOf.find((branch: any) => branch.properties?.availability?.const === 'UNAVAILABLE');
  const expectedReady = strictObject({ ...itemFields, availability: { type: 'string', const: 'READY' }, expiresAt: exactTime });
  const expectedUnavailable = strictObject({ ...itemFields, availability: { type: 'string', const: 'UNAVAILABLE' } });
  expect(ready).toEqual(expectedReady);
  expect(unavailable).toEqual(expectedUnavailable);
  expect(Object.keys(detail)).toEqual(['oneOf']);

  const item = response.properties.dataRequestReceipts.properties.items.items;
  const times = [item.properties.submittedAt, ready.properties.submittedAt,
    ready.properties.expiresAt, unavailable.properties.submittedAt];
  const validTimes = ['2026-11-07T08:45:02.000000Z', '2028-02-29T23:59:59.123456Z'];
  const invalidTimes = ['2026-11-07T08:45:02.123Z', '2026-11-07T08:45:02Z',
    '2026-11-07T08:45:02.1234567Z', '2026-11-07T08:45:02.123456+00:00',
    '2026-11-07T08:45:02.123456+08:00', '2026-02-29T08:45:02.123456Z',
    '2026-11-07T25:45:02.123456Z', '2026-11-07T08:45:02.12345Z'];
  for (const field of times) {
    expect(field).toEqual(exactTime);
    const expression = new RegExp(field.pattern);
    for (const value of validTimes) expect(expression.test(value), value).toBe(true);
    for (const value of invalidTimes) expect(expression.test(value), value).toBe(false);
  }

  // Runtime validation is a second, independent check of these generated
  // shapes. Missing timestamps, wrong precision and wrong availability cannot
  // become a valid receipt by appearing in a different history branch.
  const common = { id: '123e4567-e89b-42d3-a456-426614174000',
    type: 'EXPORT', scopeKind: 'OWN_CONFIRMED_RETURN', submittedAt: validTimes[0] };
  const responseFor = (receipt: unknown) => ({ dataRequestReceipts: { items: [receipt], nextCursor: null } });
  const readyValue = { ...common, availability: 'READY', expiresAt: validTimes[1] };
  const unavailableValue = { ...common, availability: 'UNAVAILABLE' };
  expect(OwnReturnHistoryResponse.safeParse(responseFor(common)).success).toBe(true);
  expect(OwnReturnHistoryDetail.safeParse(readyValue).success).toBe(true);
  expect(OwnReturnHistoryDetail.safeParse(unavailableValue).success).toBe(true);
  for (const value of invalidTimes) {
    expect(OwnReturnHistoryResponse.safeParse(responseFor({ ...common, submittedAt: value })).success, value).toBe(false);
    expect(OwnReturnHistoryDetail.safeParse({ ...readyValue, submittedAt: value }).success, value).toBe(false);
    expect(OwnReturnHistoryDetail.safeParse({ ...readyValue, expiresAt: value }).success, value).toBe(false);
    expect(OwnReturnHistoryDetail.safeParse({ ...unavailableValue, submittedAt: value }).success, value).toBe(false);
  }
  const { submittedAt: _submittedAt, ...missingSubmission } = common;
  const { expiresAt: _expiresAt, ...missingExpiry } = readyValue;
  expect(OwnReturnHistoryResponse.safeParse(responseFor(missingSubmission)).success).toBe(false);
  expect(OwnReturnHistoryDetail.safeParse({ ...missingSubmission, availability: 'READY', expiresAt: validTimes[1] }).success).toBe(false);
  expect(OwnReturnHistoryDetail.safeParse({ ...missingSubmission, availability: 'UNAVAILABLE' }).success).toBe(false);
  expect(OwnReturnHistoryDetail.safeParse(missingExpiry).success).toBe(false);
  expect(OwnReturnHistoryDetail.safeParse({ ...unavailableValue, expiresAt: validTimes[1] }).success).toBe(false);
  expect(OwnReturnHistoryDetail.safeParse({ ...common, availability: 'UNKNOWN' }).success).toBe(false);
  expect(OwnReturnHistoryDetail.safeParse(common).success).toBe(false);
  return times;
}

it('U18 checks four exact original export history timestamps and disjoint READY / UNAVAILABLE shapes', () => {
  expect(new Set(checkedOwnReturnHistoryTimes()).size).toBe(4);
});

// M1's own source proof records the exact timestamp of the original row, not
// a generic offset-aware clock or a user-edited date. Check the two exact
// mirrored Goal V3 fields before excluding only those object identities from 007.
function checkedGoalV3ObservationTimes() {
  const contract=JSON.parse(readFileSync(join(ROOT,
    'specs/common-core-goal-confirmgoal-runtime/m1-current-goal-observation-source/contract.openapi.json'),'utf8'));
  const save=timestampSpec.paths['/api/v1/cases/{id}/goals'].post.requestBody.content['application/json'].schema.oneOf[0].properties;
  const read=timestampSpec.components.schemas.CurrentGoalResponse.properties.goal.oneOf[2].properties.content.oneOf[0].properties.value.properties;
  const find=(obj:any)=>obj.properties.realityChange.properties.baseline.properties.recordedAt;
  const frozenV3=contract.clarificationV3;
  const oldV2=JSON.parse(readFileSync(join(ROOT,
    'specs/common-core-goal-confirmgoal-runtime/contracts/explicit-goal-clarification.openapi.json'),'utf8'));
  expect(save.clarification).toEqual({anyOf:[oldV2,frozenV3]});
  expect(read.clarification).toEqual({anyOf:[oldV2,frozenV3]});
  expect(save.currentObservationSelection).toEqual(contract.selection);
  expect(timestampSpec.components.schemas.CurrentGoalResponse.properties.ownCurrentObservation).toEqual(contract.ownCurrentObservation);
  const times=[find(save.clarification.anyOf[1]),find(read.clarification.anyOf[1])];
  for(const field of times){
    expect(field).toEqual(find(frozenV3));
    const valid=['2026-11-07T08:45:02.000Z','2028-02-29T23:59:59.123Z'];
    const invalid=['2026-11-07T08:45:02Z','2026-11-07T08:45:02.123456Z',
      '2026-11-07T08:45:02.123+08:00','2026-02-29T08:45:02.123Z'];
    for(const value of [...valid,...invalid]){
      const expected=valid.includes(value);
      expect(new RegExp(field.pattern).test(value),value).toBe(expected);
      expect(GoalExplicitClarification.safeParse({statementVersion:'PERSONAL_GOAL_V3',
        adoption:'DRAFT',realityChange:{baseline:{recordedAt:value}}}).success,value).toBe(expected);
    }
  }
  return times;
}
it('M1 Goal V3 preserves V2, adopts the exact scoped wire extension and independently checks both original timestamps',()=>{
  expect(new Set(checkedGoalV3ObservationTimes()).size).toBe(2);
});

describe('007 timestamp pattern integrity (S7-II-M02)', () => {
  const yaml = readFileSync(
    join(
      ROOT,
      'specs/007-case-primary-switch/contracts/case-primary-switch-api.openapi.yaml'
    ),
    'utf-8'
  );
  const frozenPatterns = [...yaml.matchAll(/pattern: '([^']+)'/g)]
    .map((match) => match[1])
    .filter((pattern) => pattern.includes('T(?:'));
  const generated = timestampSpec as { paths: Record<string, unknown> };
  const individuallyCheckedTimes = new Set<unknown>([
    proposalReviewAt, ...completeNextReviewTimes, ...resumeNextReviewTimes, confirmedReturnDueAt, confirmedReturnEntryDueAt, withdrawalClosedAt,
    ...exportDueTimes, ...scopeVerificationTimes, ...Object.values(generatedSourceChoiceTimes), ...modelOffsetTimes, modelHistoryTime,
  ]);

  function collectPatterns(node: unknown, acc = new Set<string>()): Set<string> {
    if (!node || typeof node !== 'object') return acc;
    // Only these exact timestamp fields have dedicated integrity checks above.
    // Every old timestamp and any lookalike stays here.
    if (!individuallyCheckedTimes.has(node) && typeof (node as any).pattern === 'string') {
      acc.add((node as any).pattern);
    }
    for (const value of Object.values(node as Record<string, unknown>)) {
      collectPatterns(value, acc);
    }
    return acc;
  }

  // C3 request timestamps are checked against their own frozen contract.
  const historicalPaths = Object.fromEntries(
    Object.entries(generated.paths).filter(([path]) => !path.startsWith('/api/v1/staff/'))
  );
  let resumedReturnTime: ReturnType<typeof checkedCurrentResumedReturnTime>;
  let ownReturnHistoryTimes: ReturnType<typeof checkedOwnReturnHistoryTimes> = [];
  let goalV3ObservationTimes: ReturnType<typeof checkedGoalV3ObservationTimes> = [];
  let generatedPatterns: string[] = [];
  beforeAll(() => {
    resumedReturnTime = checkedCurrentResumedReturnTime();
    individuallyCheckedTimes.add(resumedReturnTime);
    ownReturnHistoryTimes = checkedOwnReturnHistoryTimes();
    expect(new Set(ownReturnHistoryTimes).size).toBe(4);
    for (const field of ownReturnHistoryTimes) individuallyCheckedTimes.add(field);
    goalV3ObservationTimes=checkedGoalV3ObservationTimes();
    for(const field of goalV3ObservationTimes) individuallyCheckedTimes.add(field);
    generatedPatterns = [...collectPatterns({ ...generated, paths: historicalPaths })]
      .filter((pattern) => pattern.includes('T(?:'));
  });

  it('frozen YAML declares exactly five timestamp patterns', () => {
    expect(frozenPatterns).toHaveLength(5);
  });

  it('frozen and generated timestamp pattern strings are identical', () => {
    expect(new Set(frozenPatterns)).toEqual(new Set(generatedPatterns));
  });

  it('never exempts an unregistered offset-aware lookalike from the old timestamp check', () => {
    for (const field of [...completeNextReviewTimes, ...resumeNextReviewTimes, confirmedReturnDueAt, confirmedReturnEntryDueAt, withdrawalClosedAt,
      ...exportDueTimes, ...scopeVerificationTimes, ...Object.values(generatedSourceChoiceTimes), ...modelOffsetTimes, modelHistoryTime,
      resumedReturnTime, ...ownReturnHistoryTimes, ...goalV3ObservationTimes]) {
      expect(collectPatterns(field)).toEqual(new Set());
      const lookalike = { properties: { updatedAt: { ...field } } };
      const patterns = collectPatterns(lookalike);
      expect(patterns).toEqual(new Set([field.pattern]));
      expect(patterns).not.toEqual(new Set(frozenPatterns));
    }
    // Even a copied component under the exact same schema and field names
    // is not the reviewed object and must stay subject to the old check.
    const copiedHistory = { components: { schemas: {
      OwnReturnHistoryResponse: structuredClone(timestampSpec.components.schemas.OwnReturnHistoryResponse),
      OwnReturnHistoryDetail: structuredClone(timestampSpec.components.schemas.OwnReturnHistoryDetail),
    } } };
    expect(collectPatterns(copiedHistory).has(ownReturnHistoryTimes[0].pattern)).toBe(true);
  });

  it('accepts a real success timestamp in both schemas', () => {
    const sample = '2026-11-07T08:45:02.000Z';
    for (const pattern of [...frozenPatterns, ...generatedPatterns]) {
      expect(new RegExp(pattern).test(sample), pattern).toBe(true);
    }
  });

  it('rejects invalid timestamps in both schemas', () => {
    const invalid = [
      '2026-13-01T00:00:00Z',
      '2026-02-30T00:00:00Z',
      '2026-11-07',
      '2026-11-07T25:00:00Z',
    ];
    for (const value of invalid) {
      for (const pattern of [...frozenPatterns, ...generatedPatterns]) {
        expect(new RegExp(pattern).test(value), `${value} / ${pattern}`).toBe(false);
      }
    }
  });

  it('drops pattern by default and keeps it with keepPatterns', () => {
    expect(normalize({ pattern: '^a$' }, {})).toEqual({});
    expect(normalize({ pattern: '^a$' }, {}, { keepPatterns: true })).toEqual({
      pattern: '^a$',
    });
  });

  it('detects a drifted pattern as non-equivalent', () => {
    const frozen = normalize(
      { pattern: frozenPatterns[0] },
      {},
      { keepPatterns: true }
    );
    const drifted = { pattern: `${frozenPatterns[0]}x` };
    expect(stable(frozen)).not.toBe(
      stable(normalize(drifted, {}, { keepPatterns: true }))
    );
  });
});

it('keeps the private A4011 GET and POST additive with no new generic response fields', () => {
  const doc = JSON.parse(readFileSync(join(ROOT, 'packages/generated/openapi.json'), 'utf8'));
  const path = '/api/v1/cases/{id}/scene/nodes/{nodeCode}';
  const read = doc.paths[path].get;
  const post = doc.paths[path + '/responses'].post;
  const schema = (message: any) => message.content['application/json'].schema;
  const [ordinary, personal] = schema(read.responses['200']).anyOf;
  expect(ordinary.properties).toHaveProperty('node');
  expect(personal).toEqual({ $ref: '#/components/schemas/A4011FeedbackView' });
  const [base, feedback] = schema(post.requestBody).anyOf;
  expect(feedback.properties.response).toEqual(doc.components.schemas.A4011FeedbackRequest);
  expect(feedback.required).toEqual(base.required);
  expect(feedback.additionalProperties).toBe(false);
  expect(feedback.properties.response.additionalProperties).toBe(false);
  expect(JSON.stringify([ordinary, post.responses])).not.toContain('A4011Feedback');
  expect(doc.components.schemas.A4011FeedbackView.properties.items.items.required).toEqual(['id','note','recordedAt']);
});


it('M1 private recheck generated TypeScript keeps the exact single action and safe first item',()=>{
  const folder=mkdtempSync(join(tmpdir(),'xsy-m1-action-type-test-'));
  try {
    const file=join(folder,'check.ts');
    const types=join(ROOT,'packages/generated/openapi');
    writeFileSync(file,`
      import type {paths} from ${JSON.stringify(types)};
      type Scene=paths['/api/v1/cases/{id}/scene']['get']['responses'][200]['content']['application/json'];
      type Recheck=Extract<Scene,{status:'AVAILABLE',manualReview:string}>;
      type Actions=Recheck['allowedActions'];
      const one: Actions=['RECHECK_PROBLEM_FORMULATION'];
      // @ts-expect-error empty collection cannot stand in for the singleton action
      const empty: Actions=[];
      // @ts-expect-error multiple actions cannot stand in for the singleton action
      const two: Actions=['RECHECK_PROBLEM_FORMULATION','RECHECK_PROBLEM_FORMULATION'];
      declare const received: Actions;
      const first:'RECHECK_PROBLEM_FORMULATION'=received[0];
      const exact:(value:['RECHECK_PROBLEM_FORMULATION'])=>void=()=>{};
      exact(received);
    `);
    const result=spawnSync(process.execPath,[join(ROOT,'node_modules/typescript/bin/tsc'),
      '--noEmit','--strict','--noUncheckedIndexedAccess','--skipLibCheck','--target','ES2020',
      '--module','esnext','--moduleResolution','bundler',file],{cwd:ROOT,encoding:'utf8',timeout:15000});
    expect(result.error).toBeUndefined();
    expect(result.status,result.stdout+' '+result.stderr).toBe(0);
  } finally {
    rmSync(folder,{recursive:true,force:true});
  }
});

describe('M1 private same-case recheck additive comparator',()=>{
  const harness=`
    import {readFileSync} from 'node:fs';
    import {compareSubset} from './scripts/openapi-check.mjs';
    const frozen=Bun.YAML.parse(readFileSync('specs/012-digital-use-assessment-runtime/contracts/digital-use-assessment-api.openapi.yaml','utf8'));
    const generated=JSON.parse(readFileSync('packages/generated/openapi.json','utf8'));
    const scene=generated.paths['/api/v1/cases/{id}/scene'].get;
    const read=scene.responses['200'].content['application/json'].schema.anyOf;
    const post=generated.paths['/api/v1/cases/{id}/scene/nodes/{nodeCode}/responses'].post;
    const write=post.requestBody.content['application/json'].schema.anyOf;
    switch(process.argv[1]){
      case 'valid':break;
      case 'wrong-selector':scene.parameters[1].schema.enum.pop();break;
      case 'missing-state':read.pop();break;
      case 'old-advice-drift':read[1].properties.allowedChoices.items.const='OTHER';break;
      case 'private-extra':read[3].properties.raw={type:'string'};break;
      case 'automatic-manual-leak':delete read[3].properties.items.maxItems;break;
      case 'tuple-weakened':delete read[3].properties.allowedActions.maxItems;break;
      case 'legacy-fallthrough':write[0].not.properties.response.anyOf.pop();break;
      case 'recheck-unversioned':write[3].properties.response.required.pop();break;
      case 'feedback-drift':write[1].properties.response.additionalProperties=true;break;
      case 'old-advice-write-drift':write[2].properties.response.properties.choice.const='OTHER';break;
      default:throw Error('unknown probe');
    }
    compareSubset(frozen,generated,'012-digital-use-assessment-runtime',new Set());
    console.log('M1 exact additive comparison complete');
  `;
  const run=(probe:string)=>spawnSync('bun',['-e',harness,probe],{cwd:ROOT,encoding:'utf8',timeout:15000});
  it('keeps original A2001/A4011/default branches and exact new private response/strict write',()=>{
    const r=run('valid');
    expect(r.error).toBeUndefined();
    expect(r.status,r.stderr).toBe(0);
    expect(r.stdout).toContain('M1 exact additive comparison complete');
  });
  it.each(['wrong-selector','missing-state','old-advice-drift','private-extra','automatic-manual-leak',
    'tuple-weakened','legacy-fallthrough','recheck-unversioned','feedback-drift','old-advice-write-drift'])('rejects %s without modifying historical contracts',probe=>{
    const r=run(probe);
    expect(r.error).toBeUndefined();
    expect(r.status,r.stderr).toBe(1);
    expect(r.stderr).toContain('openapi-check: FAIL');
  });
});

describe('035 CONTACT_SELECTION exact additive frozen comparator', () => {
  const path = '/api/v1/staff/cases/{id}/referrals';
  // Compare the actual frozen YAML with the actual generated artifact, in a
  // separate Bun process because the production compareSubset fail() exits.
  // Mutations are in memory; no production schema or fixture is rewritten.
  const harness = `
    import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
    import { compareSubset } from './scripts/openapi-check.mjs';
    const frozen = Bun.YAML.parse(readFileSync('specs/035-referral-foundation/contracts/referrals-api.openapi.yaml','utf8'));
    const generated = JSON.parse(readFileSync('packages/generated/openapi.json','utf8'));
    const operation = generated.paths['/api/v1/staff/cases/{id}/referrals'].get;
    const view = operation.parameters[1];
    const media = operation.responses['200'].content['application/json'];
    const [legacy, selection] = media.schema.anyOf;
    const item = selection.properties.items.items;
    const event = item.properties.contactEvents.items;
    switch (process.argv[1]) {
      case 'valid': break;
      case 'wrong-selector': view.schema.const = 'OTHER'; break;
      case 'required-selector': view.required = true; break;
      case 'extra-param': operation.parameters.push({name:'other',in:'query',schema:{type:'string'}}); break;
      case 'oneOf': media.schema = {oneOf:[legacy,selection]}; break;
      case 'extra-branch': media.schema.anyOf.push(selection); break;
      case 'new-extra-key': item.properties.actor = {type:'string'}; break;
      case 'new-missing-required': item.required = item.required.filter(k => k !== 'serviceLabel'); break;
      case 'new-unknown-fields': event.properties.evidenceRef.additionalProperties = true; break;
      case 'generic-type': item.properties.status = {type:'string'}; break;
      case 'weakened-bounds': item.properties.serviceLabel.maxLength = 200; break;
      case 'invalid-event-clock': delete event.properties.occurredAt.pattern; break;
      case 'zero-events': item.properties.contactEvents.minItems = 0; break;
      case 'outcome-missing-group': delete media.schema.anyOf[2].properties.items.items.properties.outcomes.items.oneOf[1].properties.attempts.minItems; break;
      case 'outcome-extra-field': media.schema.anyOf[2].properties.items.items.additionalProperties=true;break;
      case 'legacy-weakened': legacy.properties.items.items.additionalProperties = true; break;
      case 'legacy-status': legacy.properties.items.items.properties.status.enum.push('CONNECTED'); break;
      case 'unexpected-status': operation.responses['201'] = operation.responses['200']; break;
      case 'missing-auth': operation.security = []; break;
      case 'mutation-drift':
        generated.paths['/api/v1/staff/cases/{id}/referrals/{referralId}/contacted'].post.requestBody.content['application/json'].schema.additionalProperties = true; break;
      default: throw Error('unknown test probe');
    }
    compareSubset(frozen, generated, '035-referral-foundation', new Set());
    console.log('035 direct comparator completed');
  `;
  const run = (probe: string) => spawnSync('bun', ['-e', harness, probe], {
    cwd: ROOT, encoding: 'utf8', timeout: 15000,
  });

  it('accepts the unchanged frozen operations and exact optional selector/new member after strict projection', () => {
    const result = run('valid');
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('035 direct comparator completed');
    const generated = JSON.parse(readFileSync(join(ROOT, 'packages/generated/openapi.json'), 'utf8'));
    const union = generated.paths[path].get.responses['200'].content['application/json'].schema;
    expect(Object.keys(union)).toEqual(['anyOf']);
    expect(union.anyOf).toHaveLength(3);
    // All strict projections admit {caseId: UUID, items: []}. Empty items
    // has no minItems constraint in either container (the event array is
    // separately nonempty). A oneOf would exclude this valid response.
    for (const branch of union.anyOf) {
      expect(branch.required).toEqual(['caseId', 'items']);
      expect(branch.additionalProperties).toBe(false);
      expect(Object.keys(branch.properties)).toEqual(['caseId', 'items']);
      expect(new RegExp(branch.properties.caseId.pattern).test('11111111-1111-4111-8111-111111111111')).toBe(true);
      expect(branch.properties.items.type).toBe('array');
      expect(branch.properties.items.minItems).toBeUndefined();
    }
    expect(generated.paths[path].get.parameters[1]).toEqual({
      name:'view', in:'query', required:false, schema:{type:'string',enum:['CONTACT_SELECTION','OUTCOME_SELECTION']},
    });
  });
  it.each([
    'wrong-selector', 'required-selector', 'extra-param', 'oneOf', 'extra-branch',
    'new-extra-key', 'new-missing-required', 'new-unknown-fields', 'generic-type',
    'weakened-bounds', 'invalid-event-clock', 'zero-events', 'legacy-weakened', 'legacy-status',
    'unexpected-status', 'missing-auth', 'mutation-drift','outcome-missing-group','outcome-extra-field',
  ])('rejects %s without applying a broad old-contract exception', (probe) => {
    const result = run(probe);
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toMatch(/openapi-check: FAIL — \[035-referral-foundation\]/);
    expect(result.stdout).not.toContain('035 direct comparator completed');
  });
});

it('119 preserves the frozen Staff queue and admits only the narrow original-claim verified processing projection', () => {
  const harness = `
    import {readFileSync} from 'node:fs';
    import {compareDataRequestContract} from './scripts/openapi-check.mjs';
    const doc=JSON.parse(readFileSync('packages/generated/openapi.json','utf8'));
    const old=Bun.YAML.parse(readFileSync('specs/038-data-rights-request-intake/staff-scope-review-claim/contracts/data-request-scope-review-claim.openapi.yaml','utf8'));
    const op=doc.paths['/api/v1/staff/cases/{caseId}/data-requests'].get;
    const branches=op.responses['200'].content['application/json'].schema.anyOf;
    const row=branches[1].properties.items.items;
    switch(process.argv[1]) {
      case 'valid':break;
      case 'extra-view':op.parameters.at(-1).schema.enum.push('ANY_PROCESSING');break;
      case 'lost-previous':op.parameters.at(-1).schema.enum.shift();break;
      case 'default-changed':branches[0].properties.items.maxItems=80;break;
      case 'case-injected':row.properties.caseId={type:'string'};break;
      case 'raw-key':row.additionalProperties=true;break;
      case 'missing-time':row.required=row.required.filter(x=>x!=='verifiedAt');break;
      case 'complete':row.properties.status.enum.push('COMPLETE');break;
      case 'any-ordering-duplicate':delete row.properties.pendingCategories.uniqueItems;break;
      case 'third-shape':branches.push({type:'object'});break;
      case 'extra-media':op.responses['200'].content['text/plain']={schema:{type:'string'}};break;
      case 'media-extra-field':op.responses['200'].content['application/json'].example={items:[],nextCursor:null};break;
      default:throw new Error('unknown probe');
    }
    compareDataRequestContract(old,doc,'038-staff-scope-review-claim');
  `;
  for (const probe of ['valid','extra-view','lost-previous','default-changed','case-injected','raw-key','missing-time','complete','any-ordering-duplicate','third-shape','extra-media','media-extra-field']) {
    const result=spawnSync('bun',['-e',harness,probe],{cwd:ROOT,encoding:'utf8'});
    if (probe==='valid') expect(result.status,result.stderr).toBe(0);
    else {expect(result.status,probe).toBe(1);expect(result.stderr).toMatch(
      probe==='extra-media'||probe==='media-extra-field' ? /038-staff-scope-review-claim/ : /processing (selector differs|branches differ)/);}
  }
});

describe('SH01 current hold strict additive frozen contract', () => {
  it('accepts only the exact one GET operation and rejects adjacent contract drift', () => {
    const harness = `
      import {readFileSync} from 'node:fs';
      import {compareSubset} from './scripts/openapi-check.mjs';
      const doc=JSON.parse(readFileSync('packages/generated/openapi.json','utf8'));
      const frozen=Bun.YAML.parse(readFileSync('specs/phase5-c3-staff-assignment-control-plane/contracts/staff-current-safety-hold.openapi.yaml','utf8'));
      const path='/api/v1/staff/cases/{caseId}/safety/current-hold';
      const item=doc.paths[path], op=item.get;
      const response=op.responses['200'];
      const branches=response.content['application/json'].schema.oneOf;
      const registered=branches.find(x=>x.properties.state.const==='REGISTERED');
      switch(process.argv[1]){
        case 'valid':break;
        case 'head':item.head=structuredClone(op);break;
        case 'post':item.post=structuredClone(op);break;
        case 'query':op.parameters.push({name:'view',in:'query',schema:{type:'string'}});break;
        case 'body':op.requestBody={content:{'application/json':{schema:{type:'object'}}}};break;
        case 'time':registered.properties.recordedAt.pattern='^.*$';break;
        case 'extra':registered.additionalProperties=true;break;
        case 'state':branches.push({type:'string',const:'UNKNOWN'});break;
        case 'missing-no-store':delete response.headers['Cache-Control'];break;
        default:throw new Error('unknown probe');
      }
      compareSubset(frozen,doc,'phase5-c3-staff-current-hold',new Set());
    `;
    for (const probe of ['valid','head','post','query','body','time','extra','state','missing-no-store']) {
      const r=spawnSync('bun',['-e',harness,probe],{cwd:ROOT,encoding:'utf8'});
      if(probe==='valid')expect(r.status,r.stderr).toBe(0);
      else {
        expect(r.status,probe).toBe(1);
        expect(r.stderr).toContain('[phase5-c3-staff-current-hold] exact SH01 operation differs');
      }
    }
  });
});
