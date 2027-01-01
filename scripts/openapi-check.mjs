#!/usr/bin/env bun
/**
 * openapi-check.mjs — semantic equivalence against the frozen OpenAPI YAML.
 *
 * Frozen contract:
 *   specs/001-family-identity-core/contracts/identity-family-api.openapi.yaml
 *
 * This is NOT a byte comparison: generated JSON is normalized and compared on
 * paths / methods / operationId / parameters / request bodies / response
 * status sets / components.schemas structure.
 */

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { execSync } from 'node:child_process';
import { checkModelConsent } from './lib/model-purpose-openapi.mjs';
import { normalize } from './lib/openapi-normalize.mjs';
import { compareReviewCompleteOpenApi } from './lib/review-openapi-equivalence.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const GENERATED = join(ROOT, 'packages', 'generated', 'openapi.json');
const FROZEN_DOCS = [
  { label: '017-staff-professional-released-versions', path: join(ROOT, 'specs', '017-professional-knowledge-foundation', 'released-version-list', 'contracts', 'released-versions.openapi.json') },
  { label: '001-own-observed-member-names', path: join(ROOT,'specs','001-family-identity-core','contracts','own-observed-member-names.openapi.json') },
  { label: '017-staff-professional-candidate-list', path: join(ROOT, 'specs', '017-professional-knowledge-foundation', 'candidate-list', 'contracts', 'candidate-list.openapi.json') },
  {
    label: '038-own-confirmed-return-export',
    path: join(ROOT, 'specs', '038-data-rights-request-intake', 'own-confirmed-return-export', 'contracts',
      'own-confirmed-return-export.openapi.yaml'),
  },
  {
    label: '012-published-intake-questions',
    path: join(ROOT, 'specs', '012-digital-use-assessment-runtime', 'published-intake-questions',
      'contracts', 'assessment-intake-answers.openapi.yaml'),
  },
  {
    label: '038-staff-scope-review-claim',
    path: join(ROOT, 'specs', '038-data-rights-request-intake', 'staff-scope-review-claim', 'contracts',
      'data-request-scope-review-claim.openapi.yaml'),
  },
  {
    label: '038-self-a2001-source-choice',
    path: join(ROOT, 'specs', '038-data-rights-request-intake', 'self-a2001-source-choice', 'contracts',
      'self-a2001-source-choice-api.openapi.yaml'),
  },
  {
    label: '038-data-rights-request-intake',
    path: join(ROOT, 'specs', '038-data-rights-request-intake', 'contracts', 'data-requests-api.openapi.yaml'),
  },
  {
    label: '001-family-identity-core',
    path: join(
      ROOT,
      'specs',
      '001-family-identity-core',
      'contracts',
      'identity-family-api.openapi.yaml'
    ),
  },
  {
    label: '002-case-core',
    path: join(
      ROOT,
      'specs',
      '002-case-core',
      'contracts',
      'cases-api.openapi.yaml'
    ),
  },
  {
    label: '003-evidence-core',
    path: join(
      ROOT,
      'specs',
      '003-evidence-core',
      'contracts',
      'messages-api.openapi.yaml'
    ),
  },
  {
    label: '004-case-participant-core',
    path: join(
      ROOT,
      'specs',
      '004-case-participant-core',
      'contracts',
      'participation-api.openapi.yaml'
    ),
  },
  {
    label: '006-identity-binding-runtime',
    path: join(
      ROOT,
      'specs',
      '006-identity-binding-runtime',
      'contracts',
      'identity-binding-api.openapi.yaml'
    ),
  },
  {
    label: '007-case-primary-switch',
    path: join(
      ROOT,
      'specs',
      '007-case-primary-switch',
      'contracts',
      'case-primary-switch-api.openapi.yaml'
    ),
  },
  {
    label: '036-caregiver-case-closure',
    path: join(ROOT, 'specs', '036-caregiver-case-closure', 'contracts', 'case-closure-api.openapi.yaml'),
  },
  {
    label: '036-caregiver-withdrawal-history',
    path: join(ROOT, 'specs', '036-caregiver-case-closure', 'contracts', 'withdrawal-history-api.openapi.yaml'),
  },
  {
    label: '037-case-recurrence-source-read',
    path: join(ROOT, 'specs', '037-case-recurrence', 'contracts', 'case-recurrence-source-read.openapi.yaml'),
  },
  {
    label: '037-case-recurrence',
    path: join(ROOT, 'specs', '037-case-recurrence', 'contracts', 'case-recurrence-api.openapi.yaml'),
  },
  {
    label: '008-problem-formulation-core',
    path: join(
      ROOT,
      'specs',
      '008-problem-formulation-core',
      'contracts',
      'problem-formulation-api.openapi.yaml'
    ),
  },
  {
    label: '012-digital-use-assessment-runtime',
    path: join(
      ROOT,
      'specs',
      '012-digital-use-assessment-runtime',
      'contracts',
      'digital-use-assessment-api.openapi.yaml'
    ),
  },
  {
    label: '012-digital-use-phone-contract-runtime',
    path: join(
      ROOT,
      'specs',
      '012-digital-use-assessment-runtime',
      'contracts',
      'digital-use-phone-contract-api.openapi.yaml'
    ),
  },
  {
    label: 'common-core-goal-confirmgoal-runtime',
    path: join(
      ROOT,
      'specs',
      'common-core-goal-confirmgoal-runtime',
      'contracts',
      'goal-api.openapi.yaml'
    ),
  },
  {
    label: 'phase4-caregiver-intervention-options',
    path: join(ROOT, 'specs', 'phase4-caregiver-action-plan', 'contracts', 'caregiver-intervention-options.openapi.yaml'),
  },
  {
    label: 'phase4-caregiver-draft-commands',
    path: join(ROOT, 'specs', 'phase4-caregiver-action-plan', 'contracts', 'caregiver-draft-commands.openapi.yaml'),
  },
  {
    label: 'phase4-caregiver-plan-history',
    path: join(ROOT, 'specs', 'phase4-caregiver-action-plan', 'contracts', 'caregiver-plan-history.openapi.yaml'),
  },
  {
    label: 'phase4-caregiver-execution-feedback',
    path: join(ROOT, 'specs', 'phase4-caregiver-action-plan', 'contracts', 'caregiver-execution-feedback.openapi.yaml'),
  },
  {
    label: '035-referral-foundation',
    path: join(ROOT, 'specs', '035-referral-foundation', 'contracts', 'referrals-api.openapi.yaml'),
  },
  {
    label: 'phase4-caregiver-review-open-read',
    path: join(ROOT, 'specs', 'phase4-caregiver-action-plan', 'contracts', 'caregiver-review-open-read.openapi.yaml'),
  },
  {
    label: 'phase5-c3-staff-assignment-control-plane',
    path: join(ROOT, 'specs', 'phase5-c3-staff-assignment-control-plane', 'contracts', 'staff-authority-api.openapi.yaml'),
  },
  {
    label: 'phase5-c3-staff-current-hold',
    path: join(ROOT, 'specs', 'phase5-c3-staff-assignment-control-plane', 'contracts', 'staff-current-safety-hold.openapi.yaml'),
  },
];

// Normalization lives in `scripts/lib/openapi-normalize.mjs` so the semantic
// regression test can prove the false-equivalence fix without running main().

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    const sorted = {};
    for (const key of Object.keys(value).sort()) sorted[key] = stable(value[key]);
    return sorted;
  }
  return value;
}

function equal(a, b) {
  return JSON.stringify(stable(a)) === JSON.stringify(stable(b));
}

function fail(message) {
  console.error(`openapi-check: FAIL — ${message}`);
  process.exit(1);
}

function collectOperations(spec) {
  const ops = new Map();
  for (const [path, methods] of Object.entries(spec.paths ?? {})) {
    for (const method of Object.keys(methods ?? {})) {
      if (!['get', 'post', 'put', 'patch', 'delete'].includes(method)) continue;
      ops.set(`${method.toUpperCase()} ${path}`, methods[method]);
    }
  }
  return ops;
}

function referencesAnySchemaName(value, names) {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    return value.some((item) => referencesAnySchemaName(item, names));
  }
  if (typeof value.$ref === 'string') {
    const prefix = '#/components/schemas/';
    if (value.$ref.startsWith(prefix) && names.has(value.$ref.slice(prefix.length))) {
      return true;
    }
  }
  return Object.values(value).some((item) => referencesAnySchemaName(item, names));
}

function resolveLocalRef(value, root) {
  if (!value || typeof value !== 'object' || typeof value.$ref !== 'string') {
    return value;
  }
  if (!value.$ref.startsWith('#/')) return value;

  let current = root;
  for (const part of value.$ref.slice(2).split('/')) {
    current = current?.[part.replace(/~1/g, '/').replace(/~0/g, '~')];
  }
  return current ?? value;
}

function normalizeReferralContract(value, root, preservePatterns = false) {
  if (Array.isArray(value)) return value.map((entry) => normalizeReferralContract(entry, root, preservePatterns));
  if (!value || typeof value !== 'object') return value;
  const resolved = resolveLocalRef(value, root);
  if (resolved !== value) return normalizeReferralContract(resolved, root, preservePatterns);
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => key !== 'description' &&
      !(key === 'pattern' && !preservePatterns && (value.format === 'uuid' || value.format === 'date-time')))
    .map(([key, entry]) => [
      key,
      key === 'required' && Array.isArray(entry) ? [...entry].sort() : normalizeReferralContract(entry, root, preservePatterns),
    ]));
}

function collectCollidingSchemaNames(frozenDocs) {
  const firstShapeByName = new Map();
  const collisions = new Set();

  for (const { spec } of frozenDocs) {
    for (const [name, schema] of Object.entries(spec.components?.schemas ?? {})) {
      const shape = JSON.stringify(stable(normalize(schema, spec)));
      const firstShape = firstShapeByName.get(name);
      if (firstShape === undefined) {
        firstShapeByName.set(name, shape);
      } else if (firstShape !== shape) {
        collisions.add(name);
      }
    }
  }

  return collisions;
}

const ADDITIVE_RESPONSE_STATUS_POLICY = new Map([
  [
    '012-digital-use-assessment-runtime|POST /api/v1/cases/{id}/scene/nodes/{nodeCode}/responses',
    new Map([
      [
        '503',
        {
          description: '`DEPENDENCY_UNAVAILABLE`',
          sameSchemaAsStatus: '500',
        },
      ],
    ]),
  ],
]);

function strictResponseBranch(properties) {
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
}

function compareCaregiverReloginGet(frozen, generated, path, followups) {
  const baseline = frozen.paths[path];
  const candidate = generated.paths[path];
  const [caseId, planVersionId] = baseline.parameters.map(param => resolveLocalRef(param, frozen));
  const views = followups
    ? ['CURRENT_CONFIRMED_RETURN', 'CURRENT_CONFIRMED_RETURN_REVIEW_ENTRY', 'CURRENT_RESUMED_RETURN'] : ['CURRENT_CAREGIVER_PLAN', 'OWN_CLOSED_EXECUTION_REFERENCE'];
  const expectedQueries = [caseId, { ...planVersionId, required: false },
    { name: 'view', in: 'query', required: false, schema: { type: 'string', enum: views } }];
  const actualQueries = candidate.parameters?.map(({ description, ...param }) => param);
  if (!equal(actualQueries, expectedQueries) || candidate.get.parameters !== undefined ||
      candidate.get.requestBody !== undefined || candidate.get.operationId !== baseline.get.operationId ||
      !equal(candidate.get.security, frozen.security)) {
    fail(`${path} relogin request contract differs`);
  }

  const baselineResponse = baseline.get.responses['200'];
  const response = candidate.get.responses['200'];
  const exact = baselineResponse.content['application/json'].schema;
  const projectedViews = views.map(name => {
    const view = { type: 'string', const: name };
    const unavailable = strictResponseBranch({ view, state: { type: 'string', const: 'UNAVAILABLE' } });
    if (name === 'OWN_CLOSED_EXECUTION_REFERENCE') {
      const available = strictResponseBranch({ view, state: { type: 'string', const: 'AVAILABLE' },
        planVersionId: frozen.components.schemas.CaregiverFeedbackId });
      return { anyOf: [unavailable, available] };
    }
    if (!followups) {
      const collection = resolveLocalRef(exact, frozen);
      const available = strictResponseBranch({ ...collection.properties, view, state: { type: 'string', const: 'AVAILABLE' } });
      return { anyOf: [unavailable, available] };
    }
    const dueAt = frozen.components.schemas.CaregiverFeedbackTime;
    const pattern = dueAt.pattern.replace(String.raw`(?:\.\d+)?`, String.raw`\.\d{6}`);
    if (pattern === dueAt.pattern) fail('CURRENT_CONFIRMED_RETURN frozen UTC baseline differs');
    const entry = name === 'CURRENT_CONFIRMED_RETURN_REVIEW_ENTRY';
    const resumed = name === 'CURRENT_RESUMED_RETURN';
    const arranged = strictResponseBranch({ view,
      state: entry || resumed ? { type: 'string', const: 'SCHEDULED' } : { type: 'string', enum: ['SCHEDULED', 'CANCELLED'] },
      dueAt: { ...dueAt, pattern }, timezone: { type: 'string', minLength: 1 },
      trackingMode: { type: 'string', const: 'USER_INITIATED_RETURN' },
      ...(entry ? { planVersionId: frozen.components.schemas.CaregiverFeedbackId } : {}),
    });
    return { anyOf: [unavailable, arranged] };
  });

  const actual = response.content?.['application/json']?.schema;
  const headerSchemas = (headers, root) => Object.fromEntries(
    Object.entries(headers ?? {}).map(([name, header]) => [name, resolveLocalRef(header, root).schema]));
  const expected = { oneOf: [exact, ...projectedViews] };
  const exactShape = followups
    ? equal(actual, expected)
    : equal(actual?.oneOf?.[0], exact) &&
      equal(normalize(actual, generated, { keepPatterns: true }), normalize(expected, frozen, { keepPatterns: true }));
  if (!exactShape || !equal(headerSchemas(baselineResponse.headers, frozen), headerSchemas(response.headers, generated))) {
    fail(`${path} relogin 200 schema or headers differ`);
  }
  if (!equal(Object.keys(baseline.get.responses).sort(), Object.keys(candidate.get.responses).sort())) {
    fail(`${path} relogin response status set differs`);
  }
  for (const status of ['401', '404', '409', '422', '500']) {
    const frozenError = resolveLocalRef(baseline.get.responses[status], frozen);
    const generatedError = resolveLocalRef(candidate.get.responses[status], generated);
    if (!equal(normalize(frozenError?.content?.['application/json']?.schema, frozen),
      normalize(generatedError?.content?.['application/json']?.schema, generated))) {
      fail(`${path} relogin status ${status} differs from the historical contract`);
    }
  }
}

export function compareDataRequestContract(frozen, generated, label) {
  // External identity and error schemas remain checked by the existing contracts.
  // Resolve the new components while keeping the identity refs explicit.
  const names = ['MeResponse', 'PersonSummary', 'ErrorResponse', 'Error',
    ...(label === '038-staff-scope-review-claim' ? ['DataRequestDetails'] : []),
    ...(label === '038-self-a2001-source-choice' ? ['MeWithDataRequestReceiptsResponse'] : [])];
  const shared = Object.fromEntries(names.map((name) => [name, { 'x-existing-identity-component': name }]));
  const generatedComponents = { ...generated.components.schemas, ...shared };
  const frozenComponents = { ...frozen.components.schemas, ...shared };
  const normalizeOperation = (value, document, schemas) =>
    normalizeReferralContract(value, { ...document, components: { ...document.components, schemas } },
      label === '038-self-a2001-source-choice' || label === '038-own-confirmed-return-export');
  const generatedOps = collectOperations(generated);
  const operations = [];
  for (const [key, expected] of collectOperations(frozen)) {
    let actual = generatedOps.get(key);
    // Verify the one new opt-in branch, then compare the original operation
    // independently, unmodified, against each of its frozen 038 contracts.
    if (actual && (key === 'GET /api/v1/me' || key === 'GET /api/v1/data-requests/{id}')) {
      const filter = actual.parameters?.filter(parameter => parameter.name === 'scopeKind');
      if (filter.length !== 1 || filter[0].in !== 'query' || filter[0].required !== false ||
          !equal(filter[0].schema, {type: 'string', const: 'OWN_CONFIRMED_RETURN'})) fail(`[${label}] invalid OWN_CONFIRMED_RETURN selector`);
      const response = actual.responses['200'];
      const branches = response.content['application/json'].schema.anyOf;
      const isIndex = key === 'GET /api/v1/me';
      const expected = isIndex ? 'OwnReturnHistoryResponse' : 'OwnReturnHistoryDetail';
      if (!equal(branches.at(-1), {$ref:'#/components/schemas/'+expected}) || branches.length !== (isIndex ? 4 : 5))
        fail(`[${label}] unexpected return history projection`);
      actual = {...actual, parameters: actual.parameters.filter(parameter => parameter.name !== 'scopeKind'),
        responses:{...actual.responses,'200':{...response,content:{'application/json':{schema:{anyOf:branches.slice(0,-1)}}}}}};
      if (!isIndex) {
        const { '503': unavailable, ...historicalResponses } = actual.responses;
        if (!equal(unavailable, { ...actual.responses['500'], description: 'Temporary source contention when checking an original export receipt' }))
          fail(`[${label}] invalid private dependency error for export history detail`);
        actual = { ...actual, responses: historicalResponses };
      }
    }
    if (label === '038-staff-scope-review-claim' &&
        key === 'GET /api/v1/staff/cases/{caseId}/data-requests' && actual) {
      // Verify the two exact opt-ins; then compare the original queue against its
      // frozen contract, without ignoring any response, header or parameter.
      const view = {name:'view',in:'query',required:false,
        schema:{type:'string',enum:['MY_CLAIMED_PENDING_SCOPE','MY_VERIFIED_PENDING_PROCESSING']}};
      if (!equal(actual.parameters?.at(-1),view)) fail(`[${label}] ${key}: processing selector differs`);
      const success=actual.responses['200'], schema=success.content['application/json'].schema;
      const { StaffDataRequestList:original,StaffDataRequestVerification:receipt,DataRequestProgress:progress } = generated.components.schemas;
      const item={type:'object',additionalProperties:false,
        properties:{requestId:receipt.properties.requestId,status:progress.properties.status,
          verifiedAt:receipt.properties.verifiedAt,onlineDueAt:receipt.properties.onlineDueAt,
          pendingCategories:{...progress.properties.pendingCategories,uniqueItems:true}},
        required:['requestId','status','verifiedAt','onlineDueAt','pendingCategories']};
      const page={type:'object',additionalProperties:false,required:['items','nextCursor'],
        properties:{items:{type:'array',maxItems:50,items:item},
          nextCursor:{anyOf:[{type:'string',maxLength:128,minLength:5,pattern:'^vp1\\.[A-Za-z0-9_-]+$'},{type:'null'}]}}};
      if (!equal(schema,{anyOf:[original,page]})) fail(`[${label}] ${key}: verified-processing branches differ`);
      actual = { ...actual,parameters:actual.parameters.slice(0,-1),responses:{...actual.responses,
        '200':{...success,content:{...success.content,'application/json':{...success.content['application/json'],schema:original}}}}};
    }
    if (key === 'POST /api/v1/data-requests' && actual) {
      const branch = label === '038-own-confirmed-return-export' ? 1 : 0;
      const project = (message, members) => {
        const schema = message.content?.['application/json']?.schema;
        if (!equal(schema, { oneOf: members.map(name => ({ $ref: `#/components/schemas/${name}` })) })) {
          fail(`[${label}] data request union differs`);
        }
        return { ...message, content: { 'application/json': { schema: schema.oneOf[branch] } } };
      };
      const responses = { ...actual.responses };
      for (const code of ['200', '201']) responses[code] = project(responses[code], ['DataRequestReceipt', 'OwnReturnReceipt']);
      if (!branch) delete responses['503'];
      actual = { ...actual, requestBody: project(actual.requestBody, ['CreateDataRequestBody', 'CreateOwnReturnExport']), responses };
    }
    if (key === 'GET /api/v1/data-requests/{id}' && actual) {
      const response = actual.responses?.['200'];
      const schema = response?.content?.['application/json']?.schema;
      const names = ['DataRequestDetails', 'DataRequestDetailsWithClaim', 'DataRequestProgress', 'DataRequestProgressWithClaim'];
      if (!equal(schema, { anyOf: names.map(name => ({ $ref: `#/components/schemas/${name}` })) })) {
        fail(`[${label}] unexpected request detail branches`);
      }
      actual = { ...actual, responses: { ...actual.responses, '200': { ...response,
        content: { 'application/json': { schema: { anyOf: schema.anyOf.slice(0, 2) } } } } } };
    }
    if (label === '038-data-rights-request-intake' && key === 'GET /api/v1/data-requests/{id}' && actual) {
      const response = actual.responses?.['200'];
      const schema = response?.content?.['application/json']?.schema?.anyOf?.[0];
      if (schema?.$ref !== '#/components/schemas/DataRequestDetails') fail(`[${label}] default detail schema differs`);
      actual = { ...actual, parameters: actual.parameters?.filter(parameter => parameter.name !== 'view'),
        responses: { ...actual.responses, '200': { ...response, content: { 'application/json': { schema } } } } };
    }
    if (label === '038-data-rights-request-intake' && key === 'GET /api/v1/me' && actual) {
      const success = actual.responses['200'];
      const priorBranches = success.content['application/json'].schema.anyOf.slice(0, 2);
      const { 404: _notFound, 409: _conflict, ...responses } = actual.responses;
      actual = {
        ...actual,
        parameters: actual.parameters.filter(parameter => parameter.name !== 'caseId').map(parameter =>
          parameter.name === 'view' ? { ...parameter, schema: parameter.schema.anyOf[0] } : parameter),
        responses: { ...responses, '200': { ...success,
          content: { 'application/json': { schema: { anyOf: priorBranches } } } } },
      };
    }
    if (!actual || !equal(expected.security, actual.security) ||
        expected.operationId !== actual.operationId) fail(`[${label}] ${key}: operation or authentication differs`);
    for (const field of ['parameters', 'requestBody', 'responses']) {
      if (!equal(normalizeOperation(expected[field], frozen, frozenComponents),
        normalizeOperation(actual[field], generated, generatedComponents))) {
        fail(`[${label}] ${key}: strict ${field} differs`);
      }
    }
    operations.push(key);
  }
  const schemas = Object.keys(frozen.components.schemas);
  for (const name of schemas) {
    if (!equal(normalizeOperation(frozenComponents[name], frozen, frozenComponents),
      normalizeOperation(generatedComponents[name], generated, generatedComponents))) {
      fail(`[${label}] components.schemas.${name} differs`);
    }
  }
  return { operations, schemas };
}

export function compareSubset(frozen, generated, label, collidingSchemaNames, options = {}) {
  if(label==='phase5-c3-staff-current-hold'){
    // The historical operation collector intentionally omits HEAD etc.
    // For this new, narrow SH01 contract compare the whole exact path object,
    // including all verbs, header commitments, refs and UTC precision.
    const path='/api/v1/staff/cases/{caseId}/safety/current-hold';
    if(!equal(Object.keys(frozen.paths??{}),[path])||
      !equal(Object.keys(frozen.paths?.[path]??{}),['get'])||
      !equal(Object.keys(generated.paths?.[path]??{}),['get'])||
      !equal(frozen.paths[path],generated.paths[path])){
      fail('[phase5-c3-staff-current-hold] exact SH01 operation differs');
    }
  }
  const frozenOps = collectOperations(frozen);
  const generatedOps = collectOperations(generated);

  for (const [key, f] of frozenOps) {
    let g = generatedOps.get(key);
    if (label === '001-family-identity-core' && key === 'PATCH /api/v1/families/{id}/members/{personId}' && g) {
      // The additive contract is compared in full below; separately retain the original warm projection.
      const {'204': conditional, '503': dependency, ...warm}=g.responses;
      if(g.parameters?.at(-1)?.name!=='If-Match'||!conditional||!dependency) fail('Missing conditional member update contract');
      g={...g,parameters:g.parameters.slice(0,-1),responses:warm};
    }
    if (label === '001-family-identity-core' && key === 'GET /api/v1/me') {
      if (!g || !equal(f.security, g.security)) fail('[001-family-identity-core] getMe authentication differs');
      const success = g.responses?.['200'];
      const unauthenticated = g.responses?.['401'];
      const defaultSchema = success?.content?.['application/json']?.schema?.anyOf?.[0];
      if (defaultSchema?.$ref !== '#/components/schemas/MeResponse' ||
          !equal(normalize(resolveLocalRef(f.responses?.['401'], frozen)?.content?.['application/json']?.schema, frozen),
            normalize(unauthenticated?.content?.['application/json']?.schema, generated))) {
        fail('[001-family-identity-core] getMe default response differs');
      }
      g = { ...g, parameters: [], responses: {
        '200': { ...success, content: { 'application/json': { schema: defaultSchema } } },
        '401': unauthenticated,
      } };
    }
    if (!g) fail(`[${label}] missing operation ${key}`);

    if (label === '008-problem-formulation-core' && key === 'GET /api/v1/cases/{id}/problem-formulations/current') {
      // Validate the exact bounded extension, then compare the original projection unchanged.
      const ref = (name) => ({ $ref: '#/components/schemas/' + name });
      const success = g.responses?.['200'], conflict = g.responses?.['409'];
      const schema = (response) => response?.content?.['application/json']?.schema;
      const hidden = {type:'object',properties:{sourceDisclosure:{type:'string',const:'HIDDEN'}},
        required:['sourceDisclosure'],additionalProperties:false};
      const direct = {type:'object',properties:{sourceDisclosure:{type:'string',const:'DIRECT'},primaryProblem:{type:'string',minLength:1}},
        required:['sourceDisclosure','primaryProblem'],additionalProperties:false};
      if (!equal(g.security, f.security) ||
          !equal(g.parameters, [{$ref:'#/components/parameters/CaseId'}, {in:'query',name:'view',required:false,schema:{type:'string',enum:['HISTORICAL_PRIMARY']}}]) ||
          !equal(schema(success),{oneOf:[ref('ProblemFormulationCurrentResponse'),ref('HistoricalProblemPrimary')]}) ||
          !equal(generated.components.schemas.HistoricalProblemPrimary,{oneOf:[hidden,direct]}) ||
          !equal(schema(conflict),{oneOf:[ref('CurrentFamilyAmbiguousError'),ref('CasePhaseConflictError')]}) ||
          !equal(schema(g.responses['422']),ref('ValidationError'))) {
        fail('U16 historical primary contract differs');
      }
      const project = (r, name) => ({...r,content:{'application/json':{schema:ref(name)}}});
      const {'422': validatedQueryError, ...originalResponses} = g.responses;
      g = {...g,parameters:g.parameters.slice(0,1),responses:{...originalResponses,
        '200':project(success,'ProblemFormulationCurrentResponse'), '409':project(conflict,'CurrentFamilyAmbiguousError')}};
    }

    // Validate both bounded A4011 additions before applying the original comparison to the legacy projection.
    if (label === '012-digital-use-assessment-runtime') {
      const feedbackSchemas = generated.components.schemas;
      const feedbackUuid = feedbackSchemas.A4011FeedbackRequest?.properties?.contractVersionId;
      if (feedbackUuid?.type !== 'string' || feedbackUuid.format !== 'uuid' || typeof feedbackUuid.pattern !== 'string') {
        fail('A4011 UUID schema differs');
      }
      const nodePath = '/api/v1/cases/{id}/scene/nodes/{nodeCode}';
      if (key === `GET ${nodePath}`) {
        const expectedQueries = [
          { name: 'view', in: 'query', required: false, schema: { type: 'string', const: 'OWN_EXECUTION_FEEDBACK' } },
          { name: 'contractVersionId', in: 'query', required: false, schema: { type: 'string', format: 'uuid' } },
          { name: 'contractVersion', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 2147483647 } },
        ];
        const success = g.responses['200'];
        const choices = success.content['application/json'].schema.anyOf;
        if (!equal(g.parameters.slice(2).map(({ description, ...param }) => param), expectedQueries)
            || choices?.length !== 2 || !equal(choices[1], { $ref: '#/components/schemas/A4011FeedbackView' })
            || success.headers?.['Cache-Control']?.schema?.const !== 'private, no-store') {
          fail('A4011 private read contract differs');
        }
        g = { ...g, parameters: g.parameters.slice(0, 2), responses: { ...g.responses,
          '200': { ...success, content: { 'application/json': { schema: choices[0] } } } } };
      } else if (key === 'GET /api/v1/cases/{id}/scene') {
        const m1=JSON.parse(readFileSync(join(ROOT,'specs/012-digital-use-assessment-runtime/m1-same-case-recheck/contract.openapi.json'),'utf8'));
        const queries = g.parameters.slice(1).map(({ description, ...param }) => param);
        if (g.parameters.length !== 2
            || !equal(g.parameters[0], { $ref: '#/components/parameters/CaseId' })
            || !equal(queries, [{ name: 'view', in: 'query', required: false,
              schema: { type: 'string', enum: ['A2001_AFTER_ADVICE','PROBLEM_FORMULATION_RECHECK'] } }])) {
          fail('A2001 after-advice scene query differs');
        }
        const success = g.responses['200'];
        const responseSchema = success.content['application/json'].schema;
        const choices = responseSchema.anyOf;
        if (!equal(Object.keys(responseSchema), ['anyOf']) || !Array.isArray(choices) || choices.length !== 7 || !equal(choices.slice(3),m1.recheckViewBranches)) {
          fail('A2001 original + M1 exact recheck scene response union differs');
        }
        const sceneKeys = ['targetPersonId', 'caseId', 'caseVersion', 'sceneCode', 'scenePackageVersion',
          'currentNode', 'activeNodes', 'reachableNodes', 'nodes', 'artifacts', 'targetSelectionRevision',
          'targets', 'routeReasonCode', 'recovery', 'downstream'];
        const defaultScene = choices[0];
        if (!equal(defaultScene?.type, 'object')
            || defaultScene.additionalProperties !== false
            || !equal(defaultScene.required, sceneKeys)
            || !equal(Object.keys(defaultScene).sort(), ['additionalProperties', 'properties', 'required', 'type'])
            || !equal(Object.keys(defaultScene.properties ?? {}).sort(), [...sceneKeys].sort())) {
          fail('Default Digital Use Scene response body schema differs');
        }
        const integerRange = (minimum) => ({ type: 'integer', minimum, maximum: 2147483647 });
        const available = strictResponseBranch({
          status: { type: 'string', const: 'AVAILABLE' },
          caseId: feedbackUuid,
          targetPersonId: feedbackUuid,
          caseVersion: integerRange(1),
          scenePackageVersion: { type: 'string', const: 'v1' },
          a2001NodeRevision: integerRange(0),
          a1000NodeRevision: integerRange(0),
          allowedChoices: { type: 'array', items: { type: 'string', const: 'CONTINUE_DIGITAL_USE' }, minItems: 1, maxItems: 1 },
        });
        const unavailable = strictResponseBranch({ status: { type: 'string', const: 'UNAVAILABLE' } });
        if (!equal(choices[1], available)
            || !equal(choices[2], unavailable)
            || !equal(Object.keys(success.content ?? {}), ['application/json'])
            || !equal(Object.keys(success.content['application/json'] ?? {}), ['schema'])
            || !equal(Object.keys(success.headers ?? {}), ['Cache-Control'])
            || !equal(Object.keys(success.headers?.['Cache-Control'] ?? {}).sort(), ['description', 'schema'])
            || typeof success.headers['Cache-Control'].description !== 'string'
            || !equal(success.headers?.['Cache-Control']?.schema, { type: 'string', const: 'private, no-store' })) {
          fail('A2001 after-advice scene view contract differs');
        }
        const { headers: _headers, ...defaultSuccess } = success;
        g = { ...g, parameters: g.parameters.slice(0, 1), responses: { ...g.responses,
          '200': { ...defaultSuccess, content: { ...success.content,
            'application/json': { ...success.content['application/json'], schema: choices[0] } } } } };
      } else if (key === `POST ${nodePath}/responses`) {
        const m1=JSON.parse(readFileSync(join(ROOT,'specs/012-digital-use-assessment-runtime/m1-same-case-recheck/contract.openapi.json'),'utf8'));
        const requestContent = g.requestBody.content;
        const media = requestContent?.['application/json'];
        const writeSchema = media?.schema;
        const choices = writeSchema?.anyOf;
        if (!equal(Object.keys(writeSchema ?? {}), ['anyOf']) || !Array.isArray(choices) || choices.length !== 4 || !equal(choices[3],m1.recheckCommand)) {
          fail('Missing strict original A4011/A2001 plus exact M1 recheck command');
        }
        const { not, ...base } = choices[0];
        const expected = { ...base, properties: { ...base.properties, response: generated.components.schemas.A4011FeedbackRequest } };
        const afterAdvice = strictResponseBranch({
          targetPersonId: feedbackUuid,
          expectedCaseVersion: { type: 'integer', minimum: 1, maximum: 2147483647 },
          expectedNodeRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
          expectedScenePackageVersion: { type: 'string', const: 'v1' },
          response: strictResponseBranch({
            action: { type: 'string', const: 'CONTINUE_AFTER_ADVICE' },
            choice: { type: 'string', const: 'CONTINUE_DIGITAL_USE' },
            expectedAdviceRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
          }),
        });
        if (!equal(not, { properties: { response: { anyOf: [
              { required: ['action'], properties: { action: { enum: ['EXECUTION_FEEDBACK','CONTINUE_AFTER_ADVICE','RECHECK_PROBLEM_FORMULATION'] } } },
              { required: ['expectedFormulationId'] },
              { required: ['expectedFormulationVersion'] },
              { required: ['manualReviewAction'] },
            ] } } })
            || !equal(choices[1], expected)
            || !equal(choices[2], afterAdvice)) {
          fail('A4011/A2001 write differs from strict branches or original outer envelope');
        }
        if (!equal(Object.keys(requestContent ?? {}), ['application/json'])
            || !equal(Object.keys(media ?? {}), ['schema'])) {
          fail('A2001 write media shape differs');
        }
        g = { ...g, requestBody: { ...g.requestBody, content: { ...requestContent,
          'application/json': { ...media, schema: base } } } };
      }
    }

    // 035 CONTACT_SELECTION is a bounded additive view, not a change to the
    // frozen Staff projection. Validate both members and the sole new selector
    // independently, then compare the unmodified default operation as before.
    if (label === '035-referral-foundation' && key === 'GET /api/v1/staff/cases/{id}/referrals') {
      const uuid = { type: 'string', format: 'uuid',
        pattern: '^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$' };
      const dateTime = (offset) => ({ type: 'string', format: 'date-time',
        pattern: String.raw`^(?:(?:\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29|\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)|(?:02)-(?:0[1-9]|1\d|2[0-8])))T(?:(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:${offset ? String.raw`Z|([+-](?:[01]\d|2[0-3]):[0-5]\d)` : 'Z'}))$` });
      const version = { type: 'integer', minimum: 1, maximum: 2147483647 };
      const locator = { type: 'string', minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]*$' };
      const text = (maxLength) => ({ type: 'string', minLength: 1, maxLength });
      const projection = (properties) => strictResponseBranch({
        caseId: uuid, items: { type: 'array', items: strictResponseBranch(properties) },
      });
      const defaultMember = projection({
        referralId: uuid, status: { type: 'string', enum: ['ACCEPTED', 'CONTACTED'] },
        version, recordedAt: dateTime(false),
      });
      const contactSelectionMember = projection({
        referralId: uuid, status: { type: 'string', const: 'ACCEPTED' }, version,
        serviceLabel: text(80),
        contactEvents: { type: 'array', minItems: 1, items: strictResponseBranch({
          occurredAt: dateTime(true), description: text(120),
          evidenceRef: strictResponseBranch({ sourceId: locator, recordId: locator, recordVersion: locator }),
        }) },
      });
      const ref = strictResponseBranch({sourceId:locator, recordId:locator, recordVersion:locator});
      const outcomeSelectionMember = projection({referralId:uuid,status:{type:'string',const:'CONTACTED'},version,serviceLabel:text(80),
        outcomes:{type:'array',minItems:1,items:{oneOf:[
          strictResponseBranch({kind:{type:'string',const:'CONNECTED'},occurredAt:dateTime(true),description:text(120),handoffEvidenceRef:ref}),
          strictResponseBranch({kind:{type:'string',const:'UNREACHABLE'},description:text(120),attempts:{type:'array',minItems:1,
            items:strictResponseBranch({occurredAt:dateTime(true),evidenceRef:ref})}}),
        ]}}});
      const expectedParameters = [
        { $ref: '#/components/parameters/CaseId' },
        { name:'view',in:'query',required:false,schema:{type:'string',enum:['CONTACT_SELECTION','OUTCOME_SELECTION']} },
      ];
      const success = g.responses?.['200'];
      const media = success?.content?.['application/json'];
      // Empty items satisfies both members; oneOf would reject that valid result.
      if (!equal(g.parameters, expectedParameters)
          || !equal(Object.keys(success?.content ?? {}), ['application/json'])
          || !equal(Object.keys(media ?? {}), ['schema'])
          || !equal(media?.schema, { anyOf: [defaultMember, contactSelectionMember, outcomeSelectionMember] })) {
        fail('[035-referral-foundation] exact CONTACT_SELECTION selector or response contract differs');
      }
      g = { ...g, parameters: g.parameters.slice(0, 1), responses: { ...g.responses,
        '200': { ...success, content: { ...success.content,
          'application/json': { ...media, schema: media.schema.anyOf[0] } } } } };
    }

    const followupsPath = '/api/v1/cases/{id}/followups';
    const tasksPath = '/api/v1/cases/{id}/tasks';
    if (label === 'phase4-caregiver-execution-feedback' && [`GET ${followupsPath}`, `GET ${tasksPath}`].includes(key)) {
      const followups = key === `GET ${followupsPath}`;
      compareCaregiverReloginGet(frozen, generated, followups ? followupsPath : tasksPath, followups);
      continue;
    }

    if (f.operationId !== g.operationId) {
      fail(`[${label}] ${key}: operationId differs (${f.operationId} vs ${g.operationId})`);
    }
    const strictContract = label === '035-referral-foundation' || label === '037-case-recurrence' || label === '037-case-recurrence-source-read';
    if (strictContract && !equal(f.security, g.security)) {
      fail(`[${label}] ${key}: security differs`);
    }
    if (strictContract) {
      for (const field of ['parameters', 'requestBody', 'responses']) {
        if (!equal(normalizeReferralContract(f[field], frozen), normalizeReferralContract(g[field], generated))) {
          fail(`[${label}] ${key}: strict ${field} contract differs`);
        }
      }
    }

    if (!equal(normalize(f.parameters ?? [], frozen, options), normalize(g.parameters ?? [], generated, options))) {
      fail(`[${label}] ${key}: parameters differ`);
    }

    const frozenBody = f.requestBody;
    const generatedBody = g.requestBody;
    if (Boolean(frozenBody) !== Boolean(generatedBody)) {
      fail(`[${label}] ${key}: requestBody presence differs`);
    }
    if (frozenBody && generatedBody) {
      if (Boolean(frozenBody.required) !== Boolean(generatedBody.required)) {
        fail(`[${label}] ${key}: requestBody.required differs`);
      }
      const fs = frozenBody.content?.['application/json']?.schema;
      const gs = generatedBody.content?.['application/json']?.schema;
      if (!equal(normalize(fs ?? null, frozen, options), normalize(gs ?? null, generated, options))) {
        fail(`[${label}] ${key}: requestBody schema differs`);
      }
    }

    const frozenStatuses = Object.keys(f.responses ?? {}).sort();
    const generatedStatuses = Object.keys(g.responses ?? {}).sort();
    const additiveStatusPolicy =
      ADDITIVE_RESPONSE_STATUS_POLICY.get(`${label}|${key}`) ?? new Map();
    const expectedGeneratedStatuses = [
      ...new Set([...frozenStatuses, ...additiveStatusPolicy.keys()]),
    ].sort();
    if (!equal(expectedGeneratedStatuses, generatedStatuses)) {
      fail(
        `[${label}] ${key}: response status set differs (${expectedGeneratedStatuses} vs ${generatedStatuses})`
      );
    }

    // Slice 15 adds only one bounded response to the existing Digital Use
    // mutation surface. Keep the historical frozen contract exact everywhere
    // else, and mechanically constrain the additive status rather than
    // weakening the checker to permit arbitrary new responses.
    for (const [status, policy] of additiveStatusPolicy) {
      const generatedResponse = resolveLocalRef(g.responses?.[status], generated);
      const baselineResponse = resolveLocalRef(
        g.responses?.[policy.sameSchemaAsStatus],
        generated
      );
      if (generatedResponse?.description !== policy.description) {
        fail(
          `[${label}] ${key}: additive response ${status} description differs`
        );
      }
      const generatedSchema =
        generatedResponse?.content?.['application/json']?.schema ?? null;
      const baselineSchema =
        baselineResponse?.content?.['application/json']?.schema ?? null;
      if (
        !equal(
          normalize(generatedSchema, generated, options),
          normalize(baselineSchema, generated, options)
        )
      ) {
        fail(
          `[${label}] ${key}: additive response ${status} schema differs from ${policy.sameSchemaAsStatus}`
        );
      }
    }

    // Slice 4 requires full response-body equivalence. For older slices, keep
    // the historical checker scope except when a response references a
    // same-name component whose shape collides across frozen contracts. Those
    // colliding schemas cannot be validated globally, so their real use sites
    // MUST be compared here to avoid creating a governance blind spot.
    for (const status of frozenStatuses) {
      const frozenResponse = resolveLocalRef(f.responses?.[status], frozen);
      const generatedResponse = resolveLocalRef(g.responses?.[status], generated);
      const frozenSchema = frozenResponse?.content?.['application/json']?.schema;
      const generatedSchema = generatedResponse?.content?.['application/json']?.schema;
      const mustCompareBody =
        label === '004-case-participant-core' ||
        label === '007-case-primary-switch' ||
        label === '008-problem-formulation-core' ||
        label === '035-referral-foundation' ||
        label === 'phase5-c3-staff-assignment-control-plane' ||
        label === 'phase5-c3-staff-current-hold' ||
        referencesAnySchemaName(frozenSchema, collidingSchemaNames);

      if (!mustCompareBody) continue;

      if (Boolean(frozenSchema) !== Boolean(generatedSchema)) {
        fail(`[${label}] ${key}: response ${status} schema presence differs`);
      }
      if (
        frozenSchema &&
        generatedSchema &&
        !equal(
          normalize(frozenSchema, frozen, options),
          normalize(generatedSchema, generated, options)
        )
      ) {
        fail(`[${label}] ${key}: response ${status} schema differs`);
      }
    }
  }

  const frozenSchemas = frozen.components?.schemas ?? {};
  const generatedSchemas = generated.components?.schemas ?? {};

  for (const name of Object.keys(frozenSchemas)) {
    if (!(name in generatedSchemas)) fail(`[${label}] missing components.schemas.${name}`);

    // Slice 3 and Slice 4 both froze a component named ValidationError
    // with different shapes. The generated global component intentionally
    // remains the Slice 3 shape; Slice 4's stricter 422 projection is validated
    // at its actual response use sites above.
    if (label === '004-case-participant-core' && name === 'ValidationError') {
      continue;
    }

    if (!equal(normalize(frozenSchemas[name], frozen, options), normalize(generatedSchemas[name], generated, options))) {
      console.error('  frozen:', JSON.stringify(stable(normalize(frozenSchemas[name], frozen, options)), null, 2));
      console.error('  generated:', JSON.stringify(stable(normalize(generatedSchemas[name], generated, options)), null, 2));
      fail(`[${label}] components.schemas.${name} differs`);
    }
  }

  return {
    operations: [...frozenOps.keys()],
    schemas: Object.keys(frozenSchemas),
  };
}

// The sole approved forward extension of the two frozen reported-execution
// schemas. Export the same exact overlay for direct comparator callers;
// do not alter any old frozen YAML or drop other fields/statuses.
export function withExecutionDecline(doc, name) {
  const executionExtension = JSON.parse(readFileSync(join(ROOT,
    'specs/phase4-caregiver-action-plan/contracts/caregiver-execution-declined.json'), 'utf8'));
  const schema = doc.components?.schemas?.[name];
  if (!['CaregiverReportedExecution','ReportedExecution'].includes(name) ||
    executionExtension.addition !== 'DECLINED' || !equal(executionExtension.sourceEnum,
    ['UNKNOWN','IN_PROGRESS','PARTIAL','COMPLETED','NOT_EXECUTED']) ||
    !equal(schema?.enum, executionExtension.sourceEnum)) fail('Unexpected starting reported execution contract: ' + name);
  schema.enum = [...executionExtension.sourceEnum, executionExtension.addition];
  return doc;
}

function main() {
  if (!existsSync(GENERATED)) fail('generated artifact missing. Run `bun run openapi:generate` first.');
  for (const doc of FROZEN_DOCS) {
    if (!existsSync(doc.path)) fail(`frozen contract missing: ${doc.path}`);
  }

  // Regenerate to prove the committed artifact is current.
  try {
    execSync('bun run openapi:generate', { cwd: ROOT, encoding: 'utf-8', stdio: 'pipe' });
  } catch (err) {
    fail(`regeneration failed: ${err.message}`);
  }

  const generated = JSON.parse(readFileSync(GENERATED, 'utf-8'));
  const frozenDocs = FROZEN_DOCS.map((doc) => ({
    ...doc,
    spec: Bun.YAML.parse(readFileSync(doc.path, 'utf-8')),
  }));

  for (const doc of frozenDocs) {
    if(doc.label==='001-own-observed-member-names'){
      const ext=JSON.parse(readFileSync(join(ROOT,'specs/001-family-identity-core/contracts/own-created-unnamed-teen.openapi.json'),'utf8'));
      const path=doc.spec.paths['/api/v1/families/{id}/own-observed-member-names'].get;
      path.parameters.unshift(ext.query);path.responses['200'].content['application/json'].schema.oneOf.unshift(ext.response);
      const tag=doc.spec.paths['/api/v1/families/{id}/members/{personId}'].patch.parameters.find(p=>p.name==='If-Match');
      if(!tag.schema.pattern.startsWith('^"ppv-'))fail('Unexpected starting profile write precondition');tag.schema.pattern=ext.tag;
    }
    if (doc.label === 'common-core-goal-confirmgoal-runtime') {
      const c=JSON.parse(readFileSync(join(ROOT,'specs/common-core-goal-confirmgoal-runtime/contracts/explicit-goal-clarification.openapi.json'),'utf8'));
      const b=JSON.parse(readFileSync(join(ROOT,'specs/common-core-goal-confirmgoal-runtime/contracts/current-own-goal-baseline.openapi.json'),'utf8'));
      const query=doc.spec.paths['/api/v1/cases/{id}/goals/current'].get.parameters;
      if (query.length!==1 || doc.spec.components.schemas.CurrentGoalResponse.properties.ownOriginalBaseline) fail('Unexpected starting current Goal source lookup');
      query.push(...b.query);doc.spec.components.schemas.CurrentGoalResponse.properties.ownOriginalBaseline=b.view;
      const save=doc.spec.paths['/api/v1/cases/{id}/goals'].post.requestBody.content['application/json'].schema.oneOf[0].properties;
      const read=doc.spec.components.schemas.CurrentGoalResponse.properties.goal.oneOf[2].properties.content.oneOf[0].properties.value.properties;
      if (save.operation.const!=='SAVE' || !save.targetDescription || !read.targetDescription || save.clarification || read.clarification) fail('Unexpected frozen Goal shape');
      if(save.protectiveConditions?.minItems!==1||read.protectiveConditions?.minItems!==1) fail('Unexpected frozen Goal minimum protection array');
      // Only the wire's draft SAVE/current view admits an empty array. The legacy/draft
      // distinction and formal confirmation continue to be enforced in the domain and DB.
      save.protectiveConditions.minItems=0;read.protectiveConditions.minItems=0;
      // M1 preserves the old V2 wire object as an exact union member. Only
      // the explicitly frozen Goal V3 draft/selection and own-source view are
      // additive. Preserve the original formal eligibility in the runtime.
      const m1=JSON.parse(readFileSync(join(ROOT,'specs/common-core-goal-confirmgoal-runtime/m1-current-goal-observation-source/contract.openapi.json'),'utf8'));
      save.clarification={anyOf:[c,m1.clarificationV3]};
      read.clarification={anyOf:[c,m1.clarificationV3]};
      save.currentObservationSelection=m1.selection;
      query.push(...m1.observationReadQuery);
      doc.spec.components.schemas.CurrentGoalResponse.properties.ownCurrentObservation=m1.ownCurrentObservation;
      for (const [name, draftSchema] of Object.entries(m1.draftRelaxation)) {
        const oldSave=save[name],oldRead=read[name];
        const {minLength: saveText, minItems: saveCount, ...saveRest}=oldSave;
        const {minLength: readText, minItems: readCount, ...readRest}=oldRead;
        if (!equal(saveRest,draftSchema) || !equal(readRest,draftSchema) ||
            !equal([saveText ?? saveCount,readText ?? readCount],[1,1]))
          fail('M1 Goal draft relaxation is not the bounded frozen wire extension: '+name);
        save[name]=draftSchema; read[name]=draftSchema;
      }
      const currentGoalPath='/api/v1/cases/{id}/goals/current';
      if (!equal(generated.paths[currentGoalPath].get.responses['200'].headers,m1.currentCacheControl))
        fail('M1 exact current Goal no-store contract differs');
    }
    if (doc.label === 'phase4-caregiver-execution-feedback') withExecutionDecline(doc.spec, 'CaregiverReportedExecution');
    if (doc.label === 'phase4-caregiver-review-open-read') withExecutionDecline(doc.spec, 'ReportedExecution');
  }
  const collidingSchemaNames = collectCollidingSchemaNames(frozenDocs);
  const modelExtension = join(ROOT, 'specs/001-family-identity-core/contracts/a2001-model-purpose.openapi.yaml');
  checkModelConsent(generated, Bun.YAML.parse(readFileSync(modelExtension,'utf-8')),
    frozenDocs.find(doc => doc.label === '001-family-identity-core').spec,
    Bun.YAML.parse(readFileSync(join(ROOT,
      'specs/001-family-identity-core/contracts/a2001-model-purpose-discovery.openapi.yaml'), 'utf-8')));
  const unionOps = new Set(['POST /api/v1/consents']);
  // Frozen 012 own-execution-feedback/plan.md adds just these two named schemas.
  const feedback = generated.components.schemas;
  const uuid = feedback.A4011FeedbackRequest?.properties?.contractVersionId;
  const utc = feedback.A4011FeedbackView?.properties?.items?.items?.properties?.recordedAt;
  const ref = { contractVersionId: uuid, contractVersion: { type: 'integer', exclusiveMinimum: 0, maximum: 2147483647 } };
  const note = { type: 'string', minLength: 1, maxLength: 4000 };
  if (uuid?.format !== 'uuid' || uuid.type !== 'string' || utc?.format !== 'date-time' || utc.type !== 'string'
      || !equal(feedback.A4011FeedbackRequest, strictResponseBranch({ ...ref, action: { type: 'string', const: 'EXECUTION_FEEDBACK' }, note }))
      || !equal(feedback.A4011FeedbackView, strictResponseBranch({ ...ref, items: { type: 'array',
        items: strictResponseBranch({ id: uuid, note, recordedAt: utc }) } }))) {
    fail('A4011 private feedback schema differs');
  }
  const unionSchemas = new Set(['A4011FeedbackRequest', 'A4011FeedbackView', 'HistoricalProblemPrimary']);
  // Validate the opt-in delta exactly before comparing the complete original
  // 003 document. Retain media types, wrappers, statuses and original branches.
  const messagePath = '/api/v1/cases/{id}/messages';
  const baselinePath = messagePath + '/first-goal-baseline-receipt';
  const baseline = JSON.parse(readFileSync(join(ROOT,'specs/003-evidence-core/first-goal-baseline/contract.openapi.json'),'utf8'));
  const original003 = structuredClone(generated);
  const variants = original003.components.schemas.CreateCaseMessageRequest.anyOf;
  const conflicts = original003.paths[messagePath].post.responses['409'].content['application/json'].schema.oneOf;
  const observation=JSON.parse(readFileSync(join(ROOT,'specs/003-evidence-core/m1-current-goal-observation-source/contract.openapi.json'),'utf8'));
  const parameters=original003.paths[messagePath].post.parameters;
  if (variants.length !== 5 || !equal(variants.pop(),observation.explicitRecord)
      || parameters.length!==3 || !equal(parameters.pop(),observation.conditionalCaseVersionHeader))
    fail('M1 exact new current Goal observation command/conditional header differs');
  if (!equal(generated.paths[baselinePath],baseline.receiptOperation)
      || !equal(feedback.FirstGoalBaselineReceipt,baseline.receipt)
      || variants.length !== 4 || !equal(variants.pop(),baseline.explicitRecord)
      || conflicts.length !== 5 || !equal(conflicts.pop(),baseline.phaseConflict))
    fail('Original author first Goal baseline contract differs');
  unionOps.add('GET '+baselinePath);
  unionSchemas.add('FirstGoalBaselineReceipt');
  const verifyPath = '/api/v1/staff/cases/{caseId}/data-requests/{requestId}/verify-scope';
  const verify = structuredClone(generated.paths[verifyPath.replace('verify-scope', 'claim')].post);
  verify.operationId = 'verifyStaffDataRequestScope';
  verify.responses['200'].description = 'Verified scope and online deadline';
  verify.responses['200'].content['application/json'].schema = feedback.StaffDataRequestVerification;
  if (!equal(verify, generated.paths[verifyPath]?.post)) fail('Staff verify-scope operation differs');
  unionOps.add('POST ' + verifyPath);
  const readVerification = structuredClone(verify);
  delete readVerification.requestBody;
  delete readVerification.responses['409'];
  readVerification.operationId = 'getStaffDataRequestScopeVerificationReceipt';
  readVerification.responses['200'].description = 'Original settled verification receipt';
  if (!equal(readVerification, generated.paths[verifyPath]?.get)) fail('Staff receipt read differs from the exact same-key contract');
  unionOps.add('GET ' + verifyPath);
  const { requestId, claimedAt } = feedback.StaffDataRequestClaimReceipt.properties;
  const clock = { ...claimedAt, pattern: claimedAt.pattern.replace(String.raw`(?:\.\d+)?`, String.raw`\.\d{6}`) };
  const historyFields = {id:requestId,type:{type:'string',const:'EXPORT'},
    scopeKind:{type:'string',const:'OWN_CONFIRMED_RETURN'},submittedAt:clock};
  const historyExpected = {
    OwnReturnHistoryResponse: strictResponseBranch({ dataRequestReceipts:strictResponseBranch({
      items:{maxItems:50,type:'array',items:strictResponseBranch(historyFields)},nextCursor:{type:['string','null']},
    }) }),
    OwnReturnHistoryDetail: {oneOf:[
      strictResponseBranch({...historyFields,availability:{type:'string',const:'READY'},expiresAt:clock}),
      strictResponseBranch({...historyFields,availability:{type:'string',const:'UNAVAILABLE'}}),
    ]},
  };
  for (const [name, schema] of Object.entries(historyExpected)) {
    if (!equal(feedback[name],schema)) fail(name + ' differs from the original four-field history contract');
    unionSchemas.add(name);
  }
  const dates = { verifiedAt: clock, onlineDueAt: clock };
  const progress = { ...feedback.DataRequestReceiptItem.properties,
    status: { type: 'string', enum: ['IN_PROGRESS', 'FAILED', 'PARTIAL'] }, ...dates,
    pendingCategories: { minItems: 1, maxItems: 9, type: 'array', items: { type: 'string',
      enum: ['SOURCE', 'EVIDENCE', 'CASE_PLAN_TASK', 'AI_RUN_CONTEXT_CACHE', 'MEMORY_EMBEDDING_INDEX',
        'SCHEDULE_JOB', 'EXPORT', 'OBSERVABILITY', 'CONTROLLED_OBJECT'] } } };
  for (const [name, properties] of Object.entries({
    StaffDataRequestVerification: { requestId, ...dates },
    DataRequestProgress: progress,
    DataRequestProgressWithClaim: { ...progress, scopeReviewClaim: strictResponseBranch({ claimedAt }) },
  })) {
    if (!equal(feedback[name], strictResponseBranch(properties))) fail(name + ' schema differs');
    unionSchemas.add(name);
  }
  for (const doc of frozenDocs) {
    if(doc.label==='001-own-observed-member-names') {
      for(const [path,methods] of Object.entries(doc.spec.paths)) {
        if(!equal(methods,generated.paths[path])) fail('Own observed name contract mismatch: '+path);
        for(const method of Object.keys(methods)) unionOps.add(method.toUpperCase()+' '+path);
      }
      continue;
    }
    if (doc.label === '017-staff-professional-released-versions') {
      const path = '/api/v1/staff/professional-knowledge/released-versions';
      if (!equal(Object.keys(doc.spec.paths), [path]) ||
          !equal(Object.keys(doc.spec.paths[path]), ['get']) ||
          !equal(doc.spec.paths[path], generated.paths[path])) fail('Released version metadata contract differs');
      for (const [name, schema] of Object.entries(doc.spec.components.schemas)) {
        if (!equal(schema, generated.components.schemas[name])) fail('Released version error contract differs: ' + name);
        unionSchemas.add(name);
      }
      unionOps.add('GET ' + path);
      continue;
    }
    if (doc.label === '017-staff-professional-candidate-list') {
      const path = '/api/v1/staff/professional-knowledge/candidates';
      if (!equal(doc.spec.paths[path], generated.paths[path])) fail('Professional candidate metadata contract differs');
      for (const [name, schema] of Object.entries(doc.spec.components.schemas)) {
        if (!equal(schema, generated.components.schemas[name])) fail('Professional candidate error contract differs: ' + name);
        unionSchemas.add(name);
      }
      unionOps.add('GET ' + path);
      continue;
    }
    if (doc.label === 'phase4-caregiver-review-open-read') {
      let result;
      try {
        const total = Bun.YAML.parse(readFileSync(join(ROOT,'specs','phase4-caregiver-action-plan','contracts','caregiver-action-plan.openapi.yaml'),'utf-8'));
        result = compareReviewCompleteOpenApi(doc.spec, withExecutionDecline(total, 'ReportedExecution'), generated);
      } catch (error) { fail(error.message); }
      for (const op of result.operations) unionOps.add(op);
      for (const name of result.schemas) unionSchemas.add(name);
      console.log('Review Audit 1 acknowledged UUID/UTC pattern differences:', JSON.stringify(result.acknowledgedPatterns));
      continue;
    }
    if (doc.label === '038-own-confirmed-return-export' || doc.label === '038-data-rights-request-intake'
      || doc.label === '038-staff-scope-review-claim' || doc.label === '038-self-a2001-source-choice') {
      const result = compareDataRequestContract(doc.spec, generated, doc.label);
      for (const op of result.operations) unionOps.add(op);
      for (const name of result.schemas) unionSchemas.add(name);
      continue;
    }
    const result = compareSubset(
      doc.spec,
      doc.label === '003-evidence-core' ? original003 : generated,
      doc.label,
      collidingSchemaNames,
      doc.label === '007-case-primary-switch' || doc.label === '036-caregiver-withdrawal-history' ||
      doc.label === 'phase5-c3-staff-assignment-control-plane' || doc.label === 'phase5-c3-staff-current-hold'
        ? { keepPatterns: true }
        : {}
    );
    for (const op of result.operations) unionOps.add(op);
    for (const name of result.schemas) unionSchemas.add(name);
  }

  const generatedOps = [...collectOperations(generated).keys()].sort();
  const generatedSchemas = Object.keys(generated.components?.schemas ?? {}).sort();
  if (!equal([...unionOps].sort(), generatedOps)) {
    fail(`generated operation set is not the union of the frozen contracts\n  expected: ${[...unionOps].sort().join(', ')}\n  actual:   ${generatedOps.join(', ')}`);
  }
  if (!equal([...unionSchemas].sort(), generatedSchemas)) {
    fail(`generated schema set is not the union of the frozen contracts\n  expected: ${[...unionSchemas].sort().join(', ')}\n  actual:   ${generatedSchemas.join(', ')}`);
  }

  console.log('openapi-check: PASS (semantic equivalence with frozen contracts)');
}

if (import.meta.main) main();
