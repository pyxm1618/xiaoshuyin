/**
 * T078 / T079 — generated OpenAPI must describe the real Case business surface
 * with the frozen request/response and error shapes.
 *
 * Base (current main) = 4 Case business operations:
 *   createCase / listCases / getCase / createCaseMessage
 * Slice 7 delta = exactly 1: switchPrimaryCase
 * Slice 8 delta = exactly 4 Problem Formulation operations.
 * Slice 12 delta = exactly 4 Digital Use Assessment / Scene operations.
 * Case paths include Goal, Phone Contract, Roleplay and the read-only Intervention options.
 * `createParticipationInvite` stays a real Case path operation and is excluded
 * from the business-operation count by operationId (approved Slice 4 Scope).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CaseReturnCurrentAssessmentStartChoicesResponse } from '../../packages/contracts/src/schemas.js';
import {
  A2001ContinueAfterAdviceResponse,
  A4011FeedbackRequest,
  CompleteDigitalUseNodeAfterAdviceRequest,
  CompleteDigitalUseNodeRequest,
  CompleteDigitalUseNodeRecheckRequest,
  DigitalUseSceneNodeSubmissionRequest,
  DigitalUseProblemFormulationRecheckViewQuery,
  DigitalUseProblemFormulationRecheckViewResponse,
  DigitalUseAssessmentAfterAdviceAvailableResponse,
  DigitalUseAssessmentAfterAdviceUnavailableResponse,
  DigitalUseAssessmentAfterAdviceViewQuery,
  DigitalUseAssessmentAfterAdviceViewResponse,
  DigitalUseSceneResponse,
} from '../../packages/contracts/src/digital-use-assessment-schemas.js';
import { CaregiverDraftVersionResponse, CaregiverInterventionOptionsResponse } from '../../packages/contracts/src/caregiver-action-plan-schemas.js';

const spec = JSON.parse(
  readFileSync(join(process.cwd(), 'packages/generated/openapi.json'), 'utf-8')
);

const CASE_PATH_PREFIX = '/api/v1/cases';
const CASE_HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
const NON_BUSINESS_OPERATION_IDS = ['createParticipationInvite'] as const;

function resolveRef(node: any): any {
  if (!node || typeof node !== 'object') return node;
  if (typeof node.$ref === 'string' && node.$ref.startsWith('#/components/schemas/')) {
    return spec.components.schemas[node.$ref.split('/').pop()!];
  }
  return node;
}

function resolveParameter(node: any): any {
  if (
    node &&
    typeof node === 'object' &&
    typeof node.$ref === 'string' &&
    node.$ref.startsWith('#/components/parameters/')
  ) {
    return spec.components.parameters[node.$ref.split('/').pop()!];
  }
  return node;
}

function schemaOf(operation: any, status: string): any {
  return resolveRef(operation.responses[status]?.content?.['application/json']?.schema);
}

it('publishes opt-in return choices without changing the seven required fields', () => {
  const operation = spec.paths['/api/v1/cases/{id}/return-summary'].get;
  const queries = operation.parameters.map(resolveParameter).filter((parameter: any) => parameter.in === 'query');
  expect(queries).toMatchObject([
    { name: 'include', required: false, schema: { enum: ['ASSESSMENT_START_CONFIRMATION', 'CURRENT_ASSESSMENT_TARGET_CHOICES'] } },
    { name: 'targetPersonId', required: false, schema: { format: 'uuid' } },
  ]);
  expect(operation.responses['422']).toBeDefined();
  expect(schemaOf(operation, '200').anyOf).toEqual([
    { $ref: '#/components/schemas/CaseReturnSummaryResponse' },
    { $ref: '#/components/schemas/CaseReturnCurrentAssessmentStartChoicesResponse' },
  ]);
  const summary = spec.components.schemas.CaseReturnSummaryResponse;
  expect(summary.required).toEqual(['case', 'understanding', 'scene', 'comparison', 'actions', 'safety', 'support']);
  const choices = summary.properties.assessmentTargetChoices;
  const variants = choices.oneOf ?? choices.anyOf;
  expect(variants.map((variant: any) => variant.properties.state.const)).toEqual([
    'AVAILABLE', 'IDENTIFICATION_REQUIRED', 'UNAVAILABLE',
  ]);
  expect(variants[0].properties.items).toMatchObject({
    minItems: 1,
    items: { additionalProperties: false, required: ['targetPersonId', 'displayName'] },
  });
  const current = spec.components.schemas.CaseReturnCurrentAssessmentStartChoicesResponse;
  expect(current).toMatchObject({
    additionalProperties: false,
    required: [...summary.required, 'assessmentTargetChoices', 'initialStatementId'],
    properties: {
      actions: { additionalProperties: false, properties: { state: { const: 'UNKNOWN' } } },
      assessmentTargetChoices: variants[0],
      initialStatementId: { type: 'string', format: 'uuid' },
    },
  });
  expect(summary.properties).not.toHaveProperty('initialStatementId');
  const Runtime = CaseReturnCurrentAssessmentStartChoicesResponse;
  for (const state of ['UNAVAILABLE', 'IDENTIFICATION_REQUIRED']) {
    expect(Runtime.shape.assessmentTargetChoices.safeParse({ state }).success).toBe(false);
  }
  expect(Runtime.shape.assessmentTargetChoices.safeParse(undefined).success).toBe(false);
  expect(Runtime.shape.actions.safeParse({ state: 'VERIFIED', items: [] }).success).toBe(false);
  expect(Runtime.shape.initialStatementId.safeParse(undefined).success).toBe(false);
});

it('publishes the strict Scene node write body used by A3000 and A3002 (V1-D09/D11, T1304)', () => {
  const path = '/api/v1/cases/{id}/scene/nodes/{nodeCode}/responses';
  const published = spec.paths[path].post.requestBody.content['application/json'].schema;
  const { $schema: _dialect, ...runtime } = CompleteDigitalUseNodeRequest.toJSONSchema({
    io: 'output', target: 'draft-2020-12', unrepresentable: 'any',
  });
  // Ordinary Scene writes retain their strict schema. Feedback must not
  // fall through to that branch when its private payload is invalid.
  const { $schema: _feedbackDialect, ...feedback } = CompleteDigitalUseNodeRequest
    .extend({ response: A4011FeedbackRequest })
    .toJSONSchema({ io: 'input', target: 'draft-2020-12', unrepresentable: 'any' });
  const { $schema: _afterAdviceDialect, ...afterAdvice } = CompleteDigitalUseNodeAfterAdviceRequest
    .toJSONSchema({ io: 'input', target: 'draft-2020-12', unrepresentable: 'any' });
  const { $schema: _recheckDialect, ...recheck } = CompleteDigitalUseNodeRecheckRequest
    .toJSONSchema({ io: 'input', target: 'draft-2020-12', unrepresentable: 'any' });
  expect(published).toEqual({
    anyOf: [
      {
        ...runtime,
        not: {
          properties: {
            response: { anyOf: [
              { required: ['action'], properties: { action: { enum: ['EXECUTION_FEEDBACK', 'CONTINUE_AFTER_ADVICE', 'RECHECK_PROBLEM_FORMULATION'] } } },
              { required: ['expectedFormulationId'] },
              { required: ['expectedFormulationVersion'] },
              { required: ['manualReviewAction'] },
            ] },
          },
        },
      },
      feedback,
      afterAdvice,
      recheck,
    ],
  });

  const firstResponse = {
    targetPersonId: '45079d23-9719-4f44-a190-1edb935561a2',
    expectedCaseVersion: 1,
    expectedNodeRevision: 0,
    response: { state: 'KNOWN' },
  };
  expect(CompleteDigitalUseNodeRequest.safeParse(firstResponse).success).toBe(true);
  expect(CompleteDigitalUseNodeRequest.safeParse({
    ...firstResponse, expectedScenePackageVersion: 'v1', expectedSelectionRevision: 0,
  }).success).toBe(true);
  expect(CompleteDigitalUseNodeRequest.safeParse({
    ...firstResponse, expectedNodeRevision: 1, expectedTargetRevision: 1,
  }).success).toBe(true);
  for (const fields of [
    { expectedNodeRevision: -1 },
    { expectedScenePackageVersion: 'v2' },
    { expectedSelectionRevision: -1 },
    { expectedTargetRevision: 0 },
    { extra: true },
  ]) {
    expect(CompleteDigitalUseNodeRequest.safeParse({ ...firstResponse, ...fields }).success).toBe(false);
  }
  // M1's strict command is additive and cannot be mistaken for an ordinary
  // response merely by omitting or falsifying any reserved recheck field.
  const recheckBody = {
    ...firstResponse, expectedScenePackageVersion: 'v1',
    response: { action: 'RECHECK_PROBLEM_FORMULATION',
      expectedFormulationId: '6f2b76e1-8ef1-4c1f-9a54-3f14b6c6f0a2',
      expectedFormulationVersion: 2, manualReviewAction: 'RECHECK_CURRENT_BASIS' },
  };
  expect(DigitalUseSceneNodeSubmissionRequest.safeParse(firstResponse).success).toBe(true);
  expect(CompleteDigitalUseNodeRecheckRequest.safeParse(recheckBody).success).toBe(true);
  expect(DigitalUseSceneNodeSubmissionRequest.safeParse(recheckBody).success).toBe(true);
  expect(DigitalUseSceneNodeSubmissionRequest.safeParse({ ...recheckBody,
    response: { ...recheckBody.response, manualReviewAction: 'REVIEW_SEPARATELY' },
  }).success).toBe(true);
  for (const fields of [
    { action: 'RECHECK_PROBLEM_FORMULATION' },
    { expectedFormulationId: recheckBody.response.expectedFormulationId },
    { expectedFormulationVersion: 2 },
    { manualReviewAction: 'REVIEW_SEPARATELY' },
    { ...recheckBody.response, expectedFormulationVersion: 0 },
    { ...recheckBody.response, unknown: true },
    { ...recheckBody.response, action: 'EXIT' },
  ]) {
    expect(DigitalUseSceneNodeSubmissionRequest.safeParse({ ...firstResponse,
      expectedScenePackageVersion: 'v1', response: fields,
    }).success).toBe(false);
  }
});

it('publishes the strict authorized A2001 after-advice Scene view and Zod validation', () => {
  const operation = spec.paths['/api/v1/cases/{id}/scene'].get;
  expect(operation.parameters).toHaveLength(2);
  expect(operation.parameters[0]).toEqual({ $ref: '#/components/parameters/CaseId' });
  expect(operation.parameters[1]).toMatchObject({
    name: 'view',
    in: 'query',
    required: false,
    schema: { type: 'string', enum: ['A2001_AFTER_ADVICE','PROBLEM_FORMULATION_RECHECK'] },
  });

  expect(DigitalUseAssessmentAfterAdviceViewQuery.safeParse({ view: 'A2001_AFTER_ADVICE' }).success).toBe(true);
  for (const query of [
    { view: '' },
    { view: 'a2001_after_advice' },
    { view: 'A2001_AFTER_ADVICE_EXTRA' },
    { view: 'A2001_AFTER_ADVICE', extra: true },
    { view: ['A2001_AFTER_ADVICE', 'A2001_AFTER_ADVICE'] },
  ]) {
    expect(DigitalUseAssessmentAfterAdviceViewQuery.safeParse(query).success).toBe(false);
  }

  const success = operation.responses['200'];
  const { $schema: _sceneDialect, ...scene } = DigitalUseSceneResponse.toJSONSchema({
    io: 'output', target: 'draft-2020-12', unrepresentable: 'any',
  });
  const { $schema: _availableDialect, ...available } = DigitalUseAssessmentAfterAdviceAvailableResponse
    .toJSONSchema({ io: 'output', target: 'draft-2020-12', unrepresentable: 'any' });
  const { $schema: _unavailableDialect, ...unavailable } = DigitalUseAssessmentAfterAdviceUnavailableResponse
    .toJSONSchema({ io: 'output', target: 'draft-2020-12', unrepresentable: 'any' });
  const recheckContract = JSON.parse(readFileSync(join(process.cwd(),
    'specs/012-digital-use-assessment-runtime/m1-same-case-recheck/contract.openapi.json'), 'utf-8'));
  // All three original exact Scene/advice schemas are retained in order;
  // only the four separately frozen, mutually exclusive new recheck members
  // are allowed to be appended to the original wire union.
  expect(recheckContract.recheckViewBranches).toHaveLength(4);
  expect(success.content['application/json'].schema).toEqual({
    anyOf: [scene, available, unavailable, ...recheckContract.recheckViewBranches],
  });
  expect(DigitalUseProblemFormulationRecheckViewQuery.safeParse({view:'PROBLEM_FORMULATION_RECHECK'}).success).toBe(true);
  expect(DigitalUseAssessmentAfterAdviceViewQuery.safeParse({view:'PROBLEM_FORMULATION_RECHECK'}).success).toBe(false);
  for(const query of [{view:'A2001_AFTER_ADVICE'},{view:'problem_formulation_recheck'},
    {view:'PROBLEM_FORMULATION_RECHECK',extra:true},{view:['PROBLEM_FORMULATION_RECHECK','PROBLEM_FORMULATION_RECHECK']}]) {
    expect(DigitalUseProblemFormulationRecheckViewQuery.safeParse(query).success).toBe(false);
  }
  expect(Object.keys(success.headers)).toEqual(['Cache-Control']);
  expect(success.headers['Cache-Control'].schema).toEqual({ type: 'string', const: 'private, no-store' });

  const defaultSceneBody = {
    targetPersonId: '45079d23-9719-4f44-a190-1edb935561a2',
    caseId: '6f2b76e1-8ef1-4c1f-9a54-3f14b6c6f0a2',
    caseVersion: 1,
    sceneCode: 'DIGITAL_USE',
    scenePackageVersion: 'v1',
    currentNode: null,
    activeNodes: [],
    reachableNodes: [],
    nodes: [],
    artifacts: [],
    targetSelectionRevision: 0,
    targets: [],
    routeReasonCode: null,
    recovery: null,
    downstream: { routeIntent: null, available: false, reasonCode: null },
  };
  expect(DigitalUseSceneResponse.safeParse(defaultSceneBody).success).toBe(true);
  expect(DigitalUseSceneResponse.safeParse({ ...defaultSceneBody, status: 'AVAILABLE' }).success).toBe(false);
  expect(DigitalUseSceneResponse.safeParse({ ...defaultSceneBody, view: 'A2001_AFTER_ADVICE' }).success).toBe(false);

  const availableBody = {
    status: 'AVAILABLE',
    caseId: '6f2b76e1-8ef1-4c1f-9a54-3f14b6c6f0a2',
    targetPersonId: '45079d23-9719-4f44-a190-1edb935561a2',
    caseVersion: 1,
    scenePackageVersion: 'v1',
    a2001NodeRevision: 0,
    a1000NodeRevision: 0,
    allowedChoices: ['CONTINUE_DIGITAL_USE'],
  };
  expect(DigitalUseAssessmentAfterAdviceAvailableResponse.safeParse(availableBody).success).toBe(true);
  expect(DigitalUseAssessmentAfterAdviceAvailableResponse.safeParse({
    ...availableBody, caseVersion: 2147483647, a2001NodeRevision: 2147483647, a1000NodeRevision: 2147483647,
  }).success).toBe(true);
  const { caseId: _caseId, ...missingCaseId } = availableBody;
  const { targetPersonId: _targetPersonId, ...missingTargetPersonId } = availableBody;
  for (const bad of [
    missingCaseId,
    missingTargetPersonId,
    { ...availableBody, extra: true },
    { ...availableBody, caseId: 'not-a-uuid' },
    { ...availableBody, targetPersonId: 'not-a-uuid' },
    { ...availableBody, status: 'available' },
    { ...availableBody, caseVersion: 0 },
    { ...availableBody, caseVersion: 2147483648 },
    { ...availableBody, caseVersion: 1.5 },
    { ...availableBody, scenePackageVersion: 'v2' },
    { ...availableBody, a2001NodeRevision: -1 },
    { ...availableBody, a2001NodeRevision: 2147483648 },
    { ...availableBody, a2001NodeRevision: 0.5 },
    { ...availableBody, a1000NodeRevision: -1 },
    { ...availableBody, a1000NodeRevision: 2147483648 },
    { ...availableBody, a1000NodeRevision: 0.5 },
    { ...availableBody, allowedChoices: [] },
    { ...availableBody, allowedChoices: ['CONTINUE_DIGITAL_USE', 'CONTINUE_DIGITAL_USE'] },
    { ...availableBody, allowedChoices: ['OTHER'] },
  ]) {
    expect(DigitalUseAssessmentAfterAdviceAvailableResponse.safeParse(bad).success).toBe(false);
  }

  expect(DigitalUseAssessmentAfterAdviceUnavailableResponse.safeParse({ status: 'UNAVAILABLE' }).success).toBe(true);
  for (const bad of [
    {},
    { status: 'unavailable' },
    { status: 'UNAVAILABLE', caseId: availableBody.caseId },
    { status: 'UNAVAILABLE', extra: true },
  ]) {
    expect(DigitalUseAssessmentAfterAdviceUnavailableResponse.safeParse(bad).success).toBe(false);
  }
  const recheckBody = {
    caseId:availableBody.caseId,targetPersonId:availableBody.targetPersonId,caseVersion:1,
    scenePackageVersion:'v1',nodeRevision:1,formulationId:availableBody.caseId,formulationVersion:2,
    status:'AVAILABLE',manualReview:'AUTOMATIC_ONLY',items:[],
    allowedActions:['RECHECK_PROBLEM_FORMULATION'],
    currentBasis:{primaryProblem:'当前合法依据',alternativeExplanations:['当前真实解释']},
  };
  expect(DigitalUseProblemFormulationRecheckViewResponse.safeParse(recheckBody).success).toBe(true);
  expect(DigitalUseAssessmentAfterAdviceViewResponse.safeParse(recheckBody).success).toBe(false);
  expect(DigitalUseProblemFormulationRecheckViewResponse.safeParse(availableBody).success).toBe(false);
  for(const bad of [{...recheckBody,allowedActions:[]},{...recheckBody,allowedActions:['RECHECK_PROBLEM_FORMULATION','RECHECK_PROBLEM_FORMULATION']},
    {...recheckBody,items:[{kind:'REMOVED'}]},{...recheckBody,extra:true}]) {
    expect(DigitalUseProblemFormulationRecheckViewResponse.safeParse(bad).success).toBe(false);
  }
  expect(DigitalUseAssessmentAfterAdviceViewResponse.safeParse(availableBody).success).toBe(true);
  expect(DigitalUseAssessmentAfterAdviceViewResponse.safeParse({ status: 'UNAVAILABLE' }).success).toBe(true);
  expect(DigitalUseAssessmentAfterAdviceViewResponse.safeParse({
    status: 'UNAVAILABLE', caseId: availableBody.caseId,
  }).success).toBe(false);
});

it('enforces the strict A2001 continue-after-advice write envelope and explicit choice', () => {
  const valid = {
    targetPersonId: '45079d23-9719-4f44-a190-1edb935561a2',
    expectedCaseVersion: 1,
    expectedNodeRevision: 0,
    expectedScenePackageVersion: 'v1',
    response: {
      action: 'CONTINUE_AFTER_ADVICE',
      choice: 'CONTINUE_DIGITAL_USE',
      expectedAdviceRevision: 0,
    },
  };
  expect(CompleteDigitalUseNodeAfterAdviceRequest.safeParse(valid).success).toBe(true);
  expect(CompleteDigitalUseNodeAfterAdviceRequest.safeParse({
    ...valid,
    expectedCaseVersion: 2147483647,
    expectedNodeRevision: 2147483647,
    response: { ...valid.response, expectedAdviceRevision: 2147483647 },
  }).success).toBe(true);
  expect(A2001ContinueAfterAdviceResponse.safeParse(valid.response).success).toBe(true);

  const { expectedScenePackageVersion: _packageVersion, ...missingPackageVersion } = valid;
  const { response: _response, ...missingResponse } = valid;
  const { targetPersonId: _writeTargetPersonId, ...missingTargetPersonId } = valid;
  const { expectedCaseVersion: _caseVersion, ...missingCaseVersion } = valid;
  const { expectedNodeRevision: _nodeRevision, ...missingNodeRevision } = valid;
  for (const bad of [
    missingPackageVersion,
    missingResponse,
    missingTargetPersonId,
    missingCaseVersion,
    missingNodeRevision,
    { ...valid, targetPersonId: 'not-a-uuid' },
    { ...valid, expectedCaseVersion: 0 },
    { ...valid, expectedCaseVersion: 2147483648 },
    { ...valid, expectedCaseVersion: 1.5 },
    { ...valid, expectedNodeRevision: -1 },
    { ...valid, expectedNodeRevision: 2147483648 },
    { ...valid, expectedNodeRevision: 0.5 },
    { ...valid, expectedScenePackageVersion: 'v2' },
    { ...valid, expectedSelectionRevision: 0 },
    { ...valid, expectedTargetRevision: 1 },
    { ...valid, expectedIntakePublicationRef: {} },
    { ...valid, extra: true },
    { ...valid, response: { ...valid.response, action: 'EXECUTION_FEEDBACK' } },
    { ...valid, response: { ...valid.response, action: 'continue_after_advice' } },
    { ...valid, response: { ...valid.response, action: 'EXIT' } },
    { ...valid, response: { ...valid.response, choice: 'CONTINUE_AFTER_ADVICE' } },
    { ...valid, response: { ...valid.response, choice: 'continue_digital_use' } },
    { ...valid, response: { ...valid.response, expectedAdviceRevision: -1 } },
    { ...valid, response: { ...valid.response, expectedAdviceRevision: 2147483648 } },
    { ...valid, response: { ...valid.response, expectedAdviceRevision: 0.5 } },
    { ...valid, response: { choice: 'CONTINUE_DIGITAL_USE', expectedAdviceRevision: 0 } },
    { ...valid, response: { action: 'CONTINUE_AFTER_ADVICE', expectedAdviceRevision: 0 } },
    { ...valid, response: { action: 'CONTINUE_AFTER_ADVICE', choice: 'CONTINUE_DIGITAL_USE' } },
    { ...valid, response: { ...valid.response, extra: true } },
  ]) {
    expect(CompleteDigitalUseNodeAfterAdviceRequest.safeParse(bad).success).toBe(false);
  }
  for (const action of ['EXIT', 'RETURN_MAIN']) {
    expect(CompleteDigitalUseNodeRequest.safeParse({
      targetPersonId: valid.targetPersonId,
      expectedCaseVersion: 1,
      expectedNodeRevision: 0,
      response: { action },
    }).success).toBe(true);
  }
});

describe('Caregiver intervention catalog options', () => {
  const caseId = '45079d23-9719-4f44-a190-1edb935561a2';
  const goal = { id: 'b65093ba-1b24-4e85-8cae-bdbf79e3828c', version: 1 };
  const base = { caseId, caseVersion: 1, goal };
  const option = {
    definitionId: '7fb63bf2-d187-45f0-ab2a-3e749c414d98',
    definitionVersion: 1,
    contentHash: 'fixture-hash',
    interventionCode: 'FIXTURE',
    rationale: 'Fixture rationale',
  };

  it.each([
    { availability: 'UNAVAILABLE', reasonCode: 'CASE_NOT_CURRENT' },
    { availability: 'NONE_ELIGIBLE', reasonCode: 'ELIGIBILITY_BLOCKED' },
  ])('requires empty runtime options for $availability', (status) => {
    const response = { ...base, ...status };
    expect(CaregiverInterventionOptionsResponse.safeParse({ ...response, options: [] }).success).toBe(true);
    expect(CaregiverInterventionOptionsResponse.safeParse({ ...response, options: [option] }).success).toBe(false);
  });

  it('requires nonempty runtime options for AVAILABLE', () => {
    const response = { ...base, availability: 'AVAILABLE', reasonCode: null };
    expect(CaregiverInterventionOptionsResponse.safeParse({ ...response, options: [option] }).success).toBe(true);
    expect(CaregiverInterventionOptionsResponse.safeParse({ ...response, options: [] }).success).toBe(false);
  });

  it('describes empty options using ordinary OpenAPI arrays with a zero upper bound', () => {
    const response = schemaOf(spec.paths['/api/v1/cases/{id}/interventions'].get, '200');
    const schemas = response.oneOf ?? response.anyOf;
    const optionsByAvailability = Object.fromEntries(schemas.map((schema: any) => [
      schema.properties.availability.const,
      schema.properties.options,
    ]));

    expect(optionsByAvailability.AVAILABLE).toMatchObject({ type: 'array', minItems: 1 });
    for (const availability of ['UNAVAILABLE', 'NONE_ELIGIBLE']) {
      const options = optionsByAvailability[availability];
      expect(options).toEqual({ type: 'array', maxItems: 0 });
    }
  });
});

describe('Caregiver draft task collaborators', () => {
  const collaboratorId = '45079d23-9719-4f44-a190-1edb935561a2';
  const collaborators = CaregiverDraftVersionResponse.shape.tasks.element.shape.requiredCollaboratorPersonIds;

  it('accepts only an empty array in the runtime response', () => {
    expect(collaborators.safeParse([]).success).toBe(true);
    expect(collaborators.safeParse([collaboratorId]).success).toBe(false);
    expect(collaborators.safeParse(null).success).toBe(false);
  });

  it.each([
    ['/api/v1/cases/{id}/plans/propose', 'post', '201'],
    ['/api/v1/plans/{id}', 'get', '200'],
    ['/api/v1/plans/{id}/confirm', 'post', '200'],
  ])('publishes a zero-length array for %s %s %s', (path, method, status) => {
    const schema = schemaOf(spec.paths[path][method], status);
    expect(schema.properties.tasks.items.properties.requiredCollaboratorPersonIds)
      .toEqual({ type: 'array', maxItems: 0 });
  });
});

function literalCodes(schema: any): string[] {
  const resolved = resolveRef(schema);
  if (!resolved) return [];
  if (Array.isArray(resolved.enum)) return resolved.enum;
  const collected: string[] = [];
  for (const branch of resolved.anyOf ?? resolved.oneOf ?? []) {
    collected.push(...literalCodes(branch));
  }
  if (resolved.properties?.code) collected.push(...literalCodes(resolved.properties.code));
  return collected;
}

describe('Generated OpenAPI — Case operations (T078)', () => {
  it('contains the real Case paths and exactly 47 Case business operations including frozen caregiver feedback, Review, current Goal read, and Case return summary', () => {
    const casePaths = Object.keys(spec.paths).filter(
      (p) => p === CASE_PATH_PREFIX || p.startsWith(`${CASE_PATH_PREFIX}/`)
    );
    expect(casePaths.sort()).toEqual([
      '/api/v1/cases',
      '/api/v1/cases/{id}',
      '/api/v1/cases/{id}/return-summary',
      '/api/v1/cases/{id}/close',
      '/api/v1/cases/{id}/closure',
      '/api/v1/cases/{id}/recurrences',
      '/api/v1/cases/{id}/referrals',
      '/api/v1/cases/{id}/referrals/{referralId}/accept',
      '/api/v1/cases/{id}/referrals/{referralId}/decline',
      '/api/v1/cases/{id}/messages',
      '/api/v1/cases/{id}/messages/first-goal-baseline-receipt',
      '/api/v1/cases/{id}/messages/initial-statement-receipt',
      '/api/v1/cases/{id}/goals',
      '/api/v1/cases/{id}/goals/current',
      '/api/v1/cases/{id}/plans/current-draft',
      '/api/v1/cases/{id}/plans/current-pending-confirmation',
      '/api/v1/cases/{id}/interventions',
      '/api/v1/cases/{id}/interventions/{code}/select',
      '/api/v1/cases/{id}/plans/propose',
      '/api/v1/cases/{id}/tasks',
      '/api/v1/cases/{id}/checkins',
      '/api/v1/cases/{id}/followups',
      '/api/v1/cases/{id}/reviews',
      '/api/v1/cases/{id}/assessments',
      '/api/v1/cases/{id}/scene',
      '/api/v1/cases/{id}/scene/nodes/{nodeCode}',
      '/api/v1/cases/{id}/scene/nodes/{nodeCode}/responses',
      '/api/v1/cases/{id}/participation-invites',
      '/api/v1/cases/{id}/switch-primary',
      '/api/v1/cases/{id}/problem-formulations/current',
      '/api/v1/cases/{id}/problem-formulations/{version}/confirm',
      '/api/v1/cases/{id}/problem-formulations/{version}/dispute',
      '/api/v1/cases/{id}/problem-formulations/{version}/corrections',
      '/api/v1/cases/{id}/digital-use/contract/template',
      '/api/v1/cases/{id}/digital-use/contract/examples',
      '/api/v1/cases/{id}/digital-use/contract/current',
      '/api/v1/cases/{id}/digital-use/contract/current/versions',
      '/api/v1/cases/{id}/digital-use/contract/drafts',
      '/api/v1/cases/{id}/digital-use/contract/drafts/{version}',
      '/api/v1/cases/{id}/digital-use/contract/{version}/confirm',
      '/api/v1/cases/{id}/digital-use/contract/{version}/revise',
      '/api/v1/cases/{id}/digital-use/contract/{version}/review',
      '/api/v1/cases/{id}/digital-use/contract/faq',
      '/api/v1/cases/{id}/digital-use/roleplays',
      '/api/v1/cases/{id}/digital-use/roleplays/{sessionId}/turns',
      '/api/v1/cases/{id}/digital-use/roleplays/{sessionId}/rate',
      '/api/v1/cases/{id}/digital-use/roleplays/{sessionId}/select',
      '/api/v1/cases/{id}/digital-use/roleplays/entry',
      '/api/v1/cases/{id}/digital-use/review-entry/{nodeCode}',
    ].sort());

    const operations: string[] = [];
    for (const [path, item] of Object.entries(spec.paths as Record<string, any>)) {
      if (!(path === CASE_PATH_PREFIX || path.startsWith(`${CASE_PATH_PREFIX}/`))) continue;
      for (const method of CASE_HTTP_METHODS) {
        const operation = item[method];
        if (
          operation &&
          !(NON_BUSINESS_OPERATION_IDS as readonly string[]).includes(operation.operationId)
        ) {
          operations.push(`${method.toUpperCase()} ${path}`);
        }
      }
    }
    // Retain the exact historic T078 inventory, and verify both separately
    // approved deltas instead of treating all new reads as allowed.
    const m2Reads = [
      'GET /api/v1/cases/{id}/digital-use/roleplays/entry',
      'GET /api/v1/cases/{id}/digital-use/review-entry/{nodeCode}',
    ];
    const closureRecurrence = [
      'GET /api/v1/cases/{id}/closure',
      'GET /api/v1/cases/{id}/recurrences',
      'POST /api/v1/cases/{id}/recurrences',
    ];
    expect(operations.filter(operation => m2Reads.includes(operation)).sort()).toEqual([...m2Reads].sort());
    expect(operations.filter(operation => closureRecurrence.includes(operation)).sort()).toEqual([...closureRecurrence].sort());
    expect(operations).toHaveLength(52);
    const priorOperations = operations.filter(operation =>
      !closureRecurrence.includes(operation) && !m2Reads.includes(operation)
    );
    expect(priorOperations.sort()).toEqual([
      'GET /api/v1/cases',
      'GET /api/v1/cases/{id}',
      'GET /api/v1/cases/{id}/return-summary',
      'GET /api/v1/cases/{id}/referrals',
      'POST /api/v1/cases/{id}/referrals',
      'POST /api/v1/cases/{id}/referrals/{referralId}/accept',
      'POST /api/v1/cases/{id}/referrals/{referralId}/decline',
      'POST /api/v1/cases',
      'POST /api/v1/cases/{id}/close',
      'GET /api/v1/cases/{id}/goals/current',
      'GET /api/v1/cases/{id}/plans/current-draft',
      'GET /api/v1/cases/{id}/plans/current-pending-confirmation',
      'POST /api/v1/cases/{id}/goals',
      'GET /api/v1/cases/{id}/interventions',
      'POST /api/v1/cases/{id}/interventions/{code}/select',
      'POST /api/v1/cases/{id}/plans/propose',
      'GET /api/v1/cases/{id}/tasks',
      'POST /api/v1/cases/{id}/checkins',
      'GET /api/v1/cases/{id}/followups',
      'GET /api/v1/cases/{id}/reviews',
      'POST /api/v1/cases/{id}/reviews',
      'POST /api/v1/cases/{id}/messages',
      'GET /api/v1/cases/{id}/messages/first-goal-baseline-receipt',
      'GET /api/v1/cases/{id}/messages/initial-statement-receipt',
      'POST /api/v1/cases/{id}/assessments',
      'GET /api/v1/cases/{id}/scene',
      'GET /api/v1/cases/{id}/scene/nodes/{nodeCode}',
      'POST /api/v1/cases/{id}/scene/nodes/{nodeCode}/responses',
      'POST /api/v1/cases/{id}/switch-primary',
      'GET /api/v1/cases/{id}/problem-formulations/current',
      'POST /api/v1/cases/{id}/problem-formulations/{version}/confirm',
      'POST /api/v1/cases/{id}/problem-formulations/{version}/dispute',
      'POST /api/v1/cases/{id}/problem-formulations/{version}/corrections',
      'GET /api/v1/cases/{id}/digital-use/contract/template',
      'GET /api/v1/cases/{id}/digital-use/contract/examples',
      'GET /api/v1/cases/{id}/digital-use/contract/current',
      'GET /api/v1/cases/{id}/digital-use/contract/current/versions',
      'POST /api/v1/cases/{id}/digital-use/contract/drafts',
      'PATCH /api/v1/cases/{id}/digital-use/contract/drafts/{version}',
      'POST /api/v1/cases/{id}/digital-use/contract/{version}/confirm',
      'POST /api/v1/cases/{id}/digital-use/contract/{version}/revise',
      'POST /api/v1/cases/{id}/digital-use/contract/{version}/review',
      'GET /api/v1/cases/{id}/digital-use/contract/faq',
      'POST /api/v1/cases/{id}/digital-use/roleplays',
      'POST /api/v1/cases/{id}/digital-use/roleplays/{sessionId}/turns',
      'POST /api/v1/cases/{id}/digital-use/roleplays/{sessionId}/rate',
      'POST /api/v1/cases/{id}/digital-use/roleplays/{sessionId}/select',
    ].sort());
    expect(priorOperations).toHaveLength(47);
  });

  it('每个 operation 声明 frozen operationId 与 bearerAuth', () => {
    const expected: Record<string, { op: string; tag?: string }> = {
      'post /api/v1/cases': { op: 'createCase' },
      'post /api/v1/cases/{id}/close': { op: 'closeCase' },
      'get /api/v1/cases/{id}/closure': { op: 'getCaregiverCaseClosure' },
      'get /api/v1/cases/{id}/recurrences': { op: 'getOwnCaseRecurrenceSource' },
      'post /api/v1/cases/{id}/recurrences': { op: 'createCaseRecurrence' },
      'get /api/v1/cases': { op: 'listCases' },
      'get /api/v1/cases/{id}': { op: 'getCase' },
      'get /api/v1/cases/{id}/return-summary': { op: 'getCaseReturnSummary' },
      'get /api/v1/cases/{id}/referrals': { op: 'listCaseReferrals' },
      'post /api/v1/cases/{id}/referrals': { op: 'createReferral' },
      'post /api/v1/cases/{id}/referrals/{referralId}/accept': { op: 'acceptReferral' },
      'post /api/v1/cases/{id}/referrals/{referralId}/decline': { op: 'declineReferral' },
      'post /api/v1/cases/{id}/messages': { op: 'createCaseMessage' },
      'get /api/v1/cases/{id}/messages/first-goal-baseline-receipt': { op: 'getFirstGoalBaselineReceipt' },
      'get /api/v1/cases/{id}/messages/initial-statement-receipt': { op: 'getInitialProblemStatementReceipt' },
      'get /api/v1/cases/{id}/goals/current': { op: 'getCurrentGoal' },
      'post /api/v1/cases/{id}/goals': { op: 'mutateGoal' },
      'get /api/v1/cases/{id}/interventions': { op: 'listCaregiverInterventionOptions' },
      'post /api/v1/cases/{id}/interventions/{code}/select': { op: 'selectCaregiverIntervention' },
      'post /api/v1/cases/{id}/plans/propose': { op: 'proposeCaregiverActionPlan' },
      'post /api/v1/plans/{id}/feasibility': { op: 'recordCaregiverPlanFeasibility' },
      'post /api/v1/plans/{id}/confirm': { op: 'confirmCaregiverActionPlan' },
      'post /api/v1/cases/{id}/assessments': { op: 'startDigitalUseAssessment', tag: 'digital-use-assessment' },
      'get /api/v1/cases/{id}/scene': { op: 'getDigitalUseScene', tag: 'digital-use-assessment' },
      'get /api/v1/cases/{id}/scene/nodes/{nodeCode}': { op: 'getDigitalUseSceneNode', tag: 'digital-use-assessment' },
      'post /api/v1/cases/{id}/scene/nodes/{nodeCode}/responses': { op: 'completeDigitalUseSceneNode', tag: 'digital-use-assessment' },
      'post /api/v1/cases/{id}/switch-primary': { op: 'switchPrimaryCase' },
      'get /api/v1/cases/{id}/problem-formulations/current': { op: 'getCurrentProblemFormulation' },
      'post /api/v1/cases/{id}/problem-formulations/{version}/confirm': { op: 'confirmProblemFormulation' },
      'post /api/v1/cases/{id}/problem-formulations/{version}/dispute': { op: 'disputeProblemFormulation' },
      'post /api/v1/cases/{id}/problem-formulations/{version}/corrections': { op: 'correctProblemFormulation' },
      'get /api/v1/cases/{id}/digital-use/contract/template': { op: 'getPhoneUseContractTemplate', tag: 'digital-use-phone-contract' },
      'get /api/v1/cases/{id}/digital-use/contract/examples': { op: 'getPhoneUseContractExamples', tag: 'digital-use-phone-contract' },
      'get /api/v1/cases/{id}/digital-use/contract/current': { op: 'getCurrentPhoneUseContract', tag: 'digital-use-phone-contract' },
      'get /api/v1/cases/{id}/digital-use/contract/current/versions': { op: 'getCurrentPhoneUseContractVersions', tag: 'digital-use-phone-contract' },
      'post /api/v1/cases/{id}/digital-use/contract/drafts': { op: 'createPhoneUseContractDraft', tag: 'digital-use-phone-contract' },
      'patch /api/v1/cases/{id}/digital-use/contract/drafts/{version}': { op: 'updatePhoneUseContractDraft', tag: 'digital-use-phone-contract' },
      'post /api/v1/cases/{id}/digital-use/contract/{version}/confirm': { op: 'confirmPhoneUseContractVersion', tag: 'digital-use-phone-contract' },
      'post /api/v1/cases/{id}/digital-use/contract/{version}/revise': { op: 'revisePhoneUseContractVersion', tag: 'digital-use-phone-contract' },
      'post /api/v1/cases/{id}/digital-use/contract/{version}/review': { op: 'reviewPhoneUseContractVersion', tag: 'digital-use-phone-contract' },
      'get /api/v1/cases/{id}/digital-use/contract/faq': { op: 'getPhoneUseContractFaq', tag: 'digital-use-phone-contract' },
      'post /api/v1/cases/{id}/digital-use/roleplays': { op: 'createPhoneUseRoleplay', tag: 'digital-use-phone-contract' },
      'post /api/v1/cases/{id}/digital-use/roleplays/{sessionId}/turns': { op: 'addPhoneUseRoleplayTurn', tag: 'digital-use-phone-contract' },
      'post /api/v1/cases/{id}/digital-use/roleplays/{sessionId}/rate': { op: 'ratePhoneUseRoleplayTurn', tag: 'digital-use-phone-contract' },
      'post /api/v1/cases/{id}/digital-use/roleplays/{sessionId}/select': { op: 'selectPhoneUseRoleplayTurn', tag: 'digital-use-phone-contract' },
      'get /api/v1/cases/{id}/digital-use/roleplays/entry': { op: 'getPhoneUseRoleplayEntry', tag: 'digital-use-phone-contract' },
      'get /api/v1/cases/{id}/digital-use/review-entry/{nodeCode}': { op: 'getDigitalUseReviewEntry', tag: 'digital-use-assessment' },
    };
    for (const [key, { op, tag }] of Object.entries(expected)) {
      const [method, path] = key.split(' ');
      const operation = spec.paths[path][method];
      expect(operation.operationId, `${method} ${path} operationId`).toBe(op);
      expect(operation.security, `${method} ${path} security`).toEqual([{ bearerAuth: [] }]);
      expect(operation.tags).toEqual([tag ?? 'case']);
    }
    // The two G2 routes are strictly read-only; each has its own declared
    // parameters and errors (review uses 404 for unauthorized scope, not 403).
    const roleplayPath = spec.paths['/api/v1/cases/{id}/digital-use/roleplays/entry'];
    const reviewPath = spec.paths['/api/v1/cases/{id}/digital-use/review-entry/{nodeCode}'];
    expect(Object.keys(roleplayPath)).toEqual(['get']);
    expect(Object.keys(reviewPath)).toEqual(['get']);
    expect(roleplayPath.get.parameters).toEqual([
      { $ref: '#/components/parameters/CaseId' },
      { name: 'sessionId', in: 'query', required: false, schema: { type: 'string', format: 'uuid' } },
    ]);
    expect(reviewPath.get.parameters).toEqual([
      { $ref: '#/components/parameters/CaseId' },
      { name: 'nodeCode', in: 'path', required: true, schema: { type: 'string', enum: ['A5001', 'A5002'] } },
    ]);
    expect(roleplayPath.get.requestBody).toBeUndefined();
    expect(reviewPath.get.requestBody).toBeUndefined();
    expect(Object.keys(roleplayPath.get.responses).sort()).toEqual(['200', '401', '403', '404', '409', '422', '500']);
    expect(Object.keys(reviewPath.get.responses).sort()).toEqual(['200', '401', '404', '409', '422', '500', '503']);
    expect(spec.components.securitySchemes.bearerAuth).toMatchObject({
      type: 'http',
      scheme: 'bearer',
    });
  });

  it('requires the exact Plan binding for feasibility and confirmation and exposes only the current authorized result', () => {
    const planPaths = Object.keys(spec.paths).filter(path => path.startsWith('/api/v1/plans/'));
    expect(planPaths.sort()).toEqual([
      '/api/v1/plans/{id}', '/api/v1/plans/{id}/confirm', '/api/v1/plans/{id}/feasibility',
    ]);
    for (const action of ['feasibility', 'confirm']) {
      const operation = spec.paths[`/api/v1/plans/{id}/${action}`].post;
      expect(operation.parameters.map(resolveParameter)).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'If-Match', required: true }),
        expect.objectContaining({ name: 'Idempotency-Key', required: true }),
      ]));
      expect(operation.requestBody.content['application/json'].schema.required).toEqual(
        action === 'feasibility' ? ['version', 'contentHash', 'answer'] : ['version', 'contentHash', 'decision'],
      );
      expect(Object.keys(operation.responses).sort()).toEqual(['200', '401', '404', '409', '422', '500']);
    }
    const version = schemaOf(spec.paths['/api/v1/plans/{id}'].get, '200');
    expect(version.properties.status.enum).toEqual(['DRAFT', 'PENDING_CONFIRMATION', 'ACTIVE', 'SUPERSEDED', 'PAUSED']);
    expect(version.properties.intervention.properties.reviewState.enum).toEqual(['CURRENT', 'NEEDS_REVIEW']);
    expect(version.properties.feasibility).toBeDefined();
    expect(version.required).not.toContain('feasibility');
  });

  it('detail path parameter documents format uuid', () => {
    const params = spec.paths['/api/v1/cases/{id}'].get.parameters.map(resolveParameter);
    expect(params.length).toBe(1);
    expect(params[0]).toMatchObject({
      name: 'id',
      in: 'path',
      required: true,
      schema: { type: 'string', format: 'uuid' },
    });
  });

  it('create declares the Idempotency-Key header parameter', () => {
    const params = spec.paths['/api/v1/cases'].post.parameters.map(resolveParameter);
    const header = params.find((p: any) => p.name === 'Idempotency-Key' && p.in === 'header');
    expect(header, 'missing Idempotency-Key header parameter').toBeDefined();
    expect(header.required).toBe(true);
    expect(header.schema).toMatchObject({ type: 'string', minLength: 8, maxLength: 128 });
  });

  it('publishes the exact approved Case transition operations and forbids unapproved transitions', () => {
    expect(spec.paths['/api/v1/cases/current']).toBeUndefined();
    for (const forbidden of ['pause', 'resume']) {
      expect(spec.paths[`/api/v1/cases/{id}/${forbidden}`]).toBeUndefined();
    }
    for (const [segment, operationId] of [['switch-primary', 'switchPrimaryCase'], ['close', 'closeCase'], ['recurrences', 'createCaseRecurrence']]) {
      const transition = spec.paths[`/api/v1/cases/{id}/${segment}`];
      expect(Object.keys(transition).sort()).toEqual(segment === 'recurrences' ? ['get','post'] : ['post']);
      expect(transition.post.operationId).toBe(operationId);
    }
  });

  it('CreateCaseRequest preserves the strict empty body and exposes only the strict ordinary-start mode', () => {
    const operation = spec.paths['/api/v1/cases'].post;
    const schema = resolveRef(operation.requestBody.content['application/json'].schema);
    expect(schema.anyOf).toHaveLength(2);
    const [legacy, ordinaryStart] = schema.anyOf;
    expect(legacy.additionalProperties).toBe(false);
    expect(Object.keys(legacy.properties ?? {})).toEqual([]);
    expect(legacy.required ?? []).toEqual([]);
    expect(ordinaryStart.additionalProperties).toBe(false);
    expect(ordinaryStart.required).toEqual(['mode']);
    expect(ordinaryStart.properties).toEqual({
      mode: { type: 'string', const: 'START_PRIMARY' },
    });
    expect(schemaOf(operation, '200')).toEqual(schemaOf(operation, '201'));
    expect(operation.responses['409'].description).toContain('CASE_START_RECHECK_REQUIRED');
  });

  it('CaseResponse exposes exactly the seven frozen fields', () => {
    const schema = schemaOf(spec.paths['/api/v1/cases'].post, '201');
    expect(Object.keys(schema.properties).sort()).toEqual([
      'createdAt', 'id', 'phase', 'primary', 'status', 'updatedAt', 'version',
    ]);
    expect(schema.properties.status.enum).toEqual([
      'OPEN', 'WAITING', 'LOST_CONTACT', 'SAFETY_HOLD', 'CLOSED',
    ]);
    expect(schema.properties.phase.enum).toEqual([
      'INTAKE', 'ASSESSMENT', 'PROBLEM_FORMULATION', 'GOALS',
      'PLANNING', 'EXECUTION', 'REVIEW', 'MAINTENANCE', 'CLOSED',
    ]);
  });

  it('list response is { items: CaseResponse[] }', () => {
    const schema = schemaOf(spec.paths['/api/v1/cases'].get, '200');
    expect(Object.keys(schema.properties)).toEqual(['items']);
    expect(schema.properties.items.type).toBe('array');
    const item = resolveRef(schema.properties.items.items);
    expect(Object.keys(item.properties).sort()).toEqual([
      'createdAt', 'id', 'phase', 'primary', 'status', 'updatedAt', 'version',
    ]);
  });

  it('create/list 403 carries the CASE_ACCESS_DENIED literal', () => {
    for (const operation of [spec.paths['/api/v1/cases'].post, spec.paths['/api/v1/cases'].get]) {
      expect(literalCodes(schemaOf(operation, '403'))).toEqual(['CASE_ACCESS_DENIED']);
    }
  });

  it('detail 404 carries CASE_NOT_FOUND and CURRENT_FAMILY_NOT_FOUND', () => {
    const codes = literalCodes(schemaOf(spec.paths['/api/v1/cases/{id}'].get, '404'));
    expect(codes.sort()).toEqual(['CASE_NOT_FOUND', 'CURRENT_FAMILY_NOT_FOUND']);
  });

  it('POST 422 is the frozen VALIDATION_ERROR shape', () => {
    const schema = schemaOf(spec.paths['/api/v1/cases'].post, '422');
    // Frozen Error shape: code + message required, details optional.
    expect(schema.required.sort()).toEqual(['code', 'message']);
    expect(Object.keys(schema.properties).sort()).toEqual(['code', 'details', 'message']);
    expect(schema.properties.code.type).toBe('string');
  });

  it('all pre-Slice-7 Case operations declare the real 409 status (MEDIUM-01)', () => {
    expect(Object.keys(spec.paths['/api/v1/cases'].post.responses).sort()).toEqual([
      '200', '201', '401', '403', '404', '409', '422', '500',
    ]);
    expect(Object.keys(spec.paths['/api/v1/cases'].get.responses).sort()).toEqual([
      '200', '401', '403', '404', '409', '500',
    ]);
    expect(Object.keys(spec.paths['/api/v1/cases/{id}'].get.responses).sort()).toEqual([
      '200', '401', '404', '409', '500',
    ]);
  });

  it('message and switch-primary operations declare their real response sets', () => {
    expect(Object.keys(spec.paths['/api/v1/cases/{id}/messages'].post.responses).sort()).toEqual([
      '201', '401', '404', '409', '422', '500',
    ]);
    expect(
      Object.keys(spec.paths['/api/v1/cases/{id}/switch-primary'].post.responses).sort()
    ).toEqual(['200', '401', '404', '409', '422', '500']);
  });

  it('detail 409 carries the CURRENT_FAMILY_AMBIGUOUS literal (not merged into 404)', () => {
    const schema = schemaOf(spec.paths['/api/v1/cases/{id}'].get, '409');
    expect(literalCodes(schema)).toEqual(['CURRENT_FAMILY_AMBIGUOUS']);
    expect(literalCodes(schemaOf(spec.paths['/api/v1/cases/{id}'].get, '404')).sort()).toEqual([
      'CASE_NOT_FOUND', 'CURRENT_FAMILY_NOT_FOUND',
    ]);
  });
});

it('publishes only the authenticated exact Case withdrawal receipt and canonical errors', () => {
  const path = spec.paths['/api/v1/cases/{id}/closure'];
  expect(Object.keys(path ?? {})).toEqual(['get']);
  const operation = path.get;
  expect(operation.parameters.map(resolveParameter)).toEqual([
    { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
  ]);
  expect(operation).not.toHaveProperty('requestBody');
  expect(Object.keys(operation.responses)).toEqual(['200', '401', '404', '500']);
  expect(operation.responses['200'].headers).toEqual({
    'Cache-Control': { schema: { type: 'string', const: 'private, no-store' } },
  });
  const receipt = schemaOf(operation, '200');
  expect(receipt.required).toEqual(['caseId', 'closureReason', 'closedAt']);
  expect(receipt.additionalProperties).toBe(false);
  expect(receipt.properties.caseId.format).toBe('uuid');
  expect(receipt.properties.closureReason.const).toBe('USER_WITHDREW');
  expect(receipt.properties.closedAt.format).toBe('date-time');
  const originalTime = new RegExp(receipt.properties.closedAt.pattern);
  expect(originalTime.test('2026-12-12T00:00:00.000Z')).toBe(true);
  expect(originalTime.test('2026-12-12T00:00:00Z')).toBe(false);
  expect(originalTime.test('2026-12-12T00:00:00.000+00:00')).toBe(false);
  for (const [status, code] of [['401', 'UNAUTHENTICATED'], ['404', 'CASE_NOT_FOUND'], ['500', 'INTERNAL_ERROR']]) {
    const error = schemaOf(operation, status!);
    expect(error.required).toEqual(['code', 'message']);
    expect(error.additionalProperties).toBe(false);
    expect(literalCodes(error)).toEqual([code]);
  }
});

it('publishes only the direct-source opt-in read without changing the recurrence write', () => {
  const path = spec.paths['/api/v1/cases/{id}/recurrences'];
  expect(path.post.operationId).toBe('createCaseRecurrence');
  const op = path.get;
  expect(op.operationId).toBe('getOwnCaseRecurrenceSource');
  expect(op.requestBody).toBeUndefined();
  expect(op.parameters).toEqual([
    {name:'id',in:'path',required:true,schema:{type:'string',format:'uuid'}},
    {name:'view',in:'query',required:true,schema:{type:'string',const:'SOURCE'}},
  ]);
  expect(Object.keys(op.responses).sort()).toEqual(['200','401','404','409','422','500','503']);
  for (const response of Object.values(op.responses) as any[]) {
    expect(response.headers['Cache-Control']).toEqual({required:true,schema:{type:'string',const:'no-store'}});
  }
  const success=schemaOf(op,'200');
  expect(success.additionalProperties).toBe(false);
  expect(success.required).toEqual(['view','sourceCaseId']);
  expect(Object.keys(success.properties).sort()).toEqual(['sourceCaseId','view']);
  expect(success.properties).toMatchObject({view:{const:'SOURCE'},sourceCaseId:{type:'string',format:'uuid'}});
});
