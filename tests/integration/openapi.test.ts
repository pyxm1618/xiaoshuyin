/**
 * T066 (F5): real OpenAPI contract tests.
 *
 * The frozen YAML is the Source of Truth. These tests prove the generated
 * artifact carries real components/schemas AND that the live endpoints accept
 * requests built from the frozen shapes (and reject the old flat shapes).
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type pg from 'pg';
import { buildApp } from '../../apps/server/api/src/app.js';
import { createAdminPool } from '../setup/db.js';
import {
  auth,
  commandHeaders,
  createConsentRequest,
  createFamily,
  createMember,
  grantConsent,
  loginWithLabel,
  revokeConsent,
  updateMember,
} from '../setup/api.js';

const ROOT = join(import.meta.dirname, '..', '..');
const SPEC_PATH = join(ROOT, 'packages', 'generated', 'openapi.json');

const FROZEN_SCHEMAS = [
  'A1001Response',
  'A4011FeedbackRequest',
  'A4011FeedbackView',
  'Assessment01002Answer',
  'Assessment01003Answer',
  'AgeBand',
  'BindingBootstrapCommittedResponse',
  'BindingBootstrapGenericResponse',
  'BindingBootstrapRequest',
  'BindingBootstrapReusedResponse',
  'BindingCandidateDecisionRequest',
  'BindingCandidatePairingResponse',
  'BindingConfirmerDecisionRequest',
  'BindingConfirmerDecisionResponse',
  'BindingContextInvalidError',
  'BindingGenericResponse',
  'BindingNotFoundError',
  'BindingPendingListResponse',
  'BindingSessionCommittedResponse',
  'BindingStatusResponse',
  'CaregiverPlanFeasibility',
  'CaregiverCurrentOwnDraft',
  'CaregiverCurrentOwnPendingConfirmation',
  'CaregiverPlanVersion',
  // T007/F3 EF16: exactly the independently frozen three-operation contract.
  'CaregiverFeedbackId',
  'CaregiverFeedbackVersion',
  'CaregiverFeedbackTime',
  'CaregiverFeedbackText',
  'CaregiverFeedbackTextList',
  'CaregiverFeedbackSourceRef',
  'CaregiverFeedbackSourceRefs',
  'CaregiverReportedExecution',
  // T007/OR3: the independently frozen Review Open/Read projection.
  'CaregiverOpenReviewRequest',
  'CaregiverReviewCollection',
  'CaregiverReviewConflict',
  'CaregiverReviewInternalError',
  'CaregiverReviewInvalid',
  'CaregiverReviewNotFound',
  'CaregiverReviewOpenView',
  'CaregiverReviewPlanSnapshot',
  'CaregiverReviewSourceIndexEntry',
  'CaregiverReviewUnauthenticated',
  // T007/RC3: only the seven components in the frozen Complete transport delta.
  'CaregiverCompleteReviewRequest',
  'CaregiverReviewMutationRequest',
  'CaregiverReviewHistoryQuery',
  'CaregiverReviewCompletionBasis',
  'CaregiverReviewCompletedView',
  'CaregiverReviewVersionView',
  'CaregiverReviewFullHistoryCollection',
  // T007/VP2–VP3: voluntary Plan decisions use the existing Review routes.
  'CaregiverPausePlanReceipt',
  'CaregiverPausePlanRequest',
  'CaregiverResumePlanReceipt',
  'CaregiverResumePlanRequest',
  'CaregiverReviewMutationResponse',
  'CaregiverReviewReadResponse',
  // T007 PO1–4, exact protection observation components on the existing Review routes.
  'CaregiverProtectionObservationRequest',
  'CaregiverProtectionObservationReceipt',
  'CaregiverProtectionObservationView',
  'CaregiverVoluntaryPlanView',
  'CaregiverCheckinRequest',
  'CaregiverCheckinReceipt',
  'CaregiverCheckinView',
  'CaregiverExecutionTaskView',
  'CaregiverExecutionTaskCollection',
  'CaregiverExecutionFollowupView',
  'CaregiverExecutionFollowupCollection',
  'CaregiverFeedbackError',
  'CaregiverFeedbackUnauthenticated',
  'CaregiverFeedbackInternalError',
  'CaseAccessDeniedError',
  'CaseParticipationState',
  'CaseListResponse',
  'CaseReturnCurrentAssessmentStartChoicesResponse',
  'CaseReturnSummaryResponse',
  'CaseMessageResponse',
  'CaseNotFoundError',
  'CasePhase',
  'CaseResponse',
  'CaseStatus',
  'ComplianceProfile',
  'ComplianceProfileSummary',
  // FE002 bounded additive contracts; no full child-profile read surface.
  'ConsentAdministrationRecovery',
  'ServiceEntryResponse',
  'ConsentRecord',
  'ConsentRequestResponse',
  'CurrentGoalResponse',
  'CreateCaseMessageRequest',
  'CreateCaseMessageResponse',
  'InitialProblemStatementConflictError',
  'FirstGoalBaselineReceipt',
  'InitialProblemStatementReceiptResponse',
  'CreateCaseRequest',
  'CreateConsentRequestRequest',
  'CreateFamilyRequest',
  'CreateMemberRequest',
  'CreateParticipationInviteRequest',
  'CreateParticipationInviteResponse',
  'CreateParticipationResponseRequest',
  'CreatorInput',
  'CurrentFamilyAmbiguousError',
  'CasePhaseConflictError',
  'CurrentFamilyNotFoundError',
  'Error',
  'ErrorResponse',
  'ProblemFormulationStatus',
  'ProblemFormulationReviewState',
  'DialogueMessageRef',
  'DialogueRunReceiptResponse',
  'AssertionRef',
  'ObservationRef',
  'OwnActiveParticipationIdsResponse',
  'EvidenceRef',
  'PrimaryProblem',
  'KeyFactor',
  'UnknownItem',
  'ConflictItem',
  'TextCondition',
  'UserResponse',
  'EvidenceDependencyRef',
  'ConsentDependencyRef',
  'PackageDependencyRef',
  'GoalDependencyRef',
  'GoalResponsibilityParticipationReceipt',
  'GoalResponsibilityParticipationRequest',
  'VersionedKeyDependencyRef',
  'DependencyRef',
  'ProblemFormulationContent',
  'ProblemFormulation',
  'ProblemFormulationCurrentResponse',
  'HistoricalProblemPrimary',
  'ProblemFormulationResponseRequest',
  'ProblemFormulationContentChanges',
  'ProblemFormulationCorrectionRequest',
  'ProblemFormulationConflictError',
  'ProblemFormulationValidationError',
  'FamilyResponse',
  'GrantConsentRequest',
  'IdempotencyPayloadMismatchError',
  'InternalError',
  'InvitationNotAvailableError',
  'LoginResponse',
  'MeResponse',
  'CreateOwnReturnExport',
  'OwnReturnReceipt',
  'OwnReturnHistoryDetail',
  'OwnReturnHistoryResponse',
  'ConfirmedReturn',
  'CreateDataRequestBody',
  'DataRequestReceiptItem',
  'DataRequestReceipt',
  'DataRequestDetails',
  'MeWithDataRequestReceiptsResponse',
  'DataRequestDetailsWithClaim',
  'DataRequestProgress',
  'DataRequestProgressWithClaim',
  'StaffDataRequestVerification',
  'StaffDataRequestClaimReceipt',
  'StaffDataRequestList',
  'MeWithDataRequestSourceChoicesResponse',
  'MemberResponse',
  'Notice',
  'ParticipationAlreadyExistsError',
  'ParticipationInvitePublicView',
  'ParticipationNotFoundError',
  'ParticipationNotice',
  'ParticipationResource',
  'ParticipationResponseDto',
  'ParticipationStateConflictError',
  'ParticipationTargetIneligibleError',
  'PersonSummary',
  'ProfileAttribute',
  'ProfileValue',
  'ProvenanceValueInput',
  'SwitchPrimaryCaseRequest',
  'SwitchPrimaryCaseResponse',
  'CloseCaseRequest',
  'CloseCaseReceipt',
  'CaregiverCaseClosure',
  'UnauthenticatedError',
  'UpdateMemberRequest',
  'ValidationError',
  'WithdrawParticipationRequest',
  'DeclineParticipationRequest',
  'AcceptParticipationRequest',
  'WritableSource',
  'PhoneUseContractDto',
  'PhoneUseContractCurrentVersionsResponse',
  'SavePhoneUseContractDraftRequest',
  'UpdatePhoneUseContractDraftRequest',
  'ConfirmPhoneUseContractRequest',
  'RevisePhoneUseContractRequest',
  'ReviewPhoneUseContractRequest',
  'PhoneUseContractTemplateResponse',
  'PhoneUseContractExamplesResponse',
  'PhoneUseContractFaqResponse',
  'CreatePhoneUseRoleplayRequest',
  'CreatePhoneUseRoleplayTurnRequest',
  'RatePhoneUseRoleplayRequest',
  'SelectPhoneUseRoleplayRequest',
  'PhoneUseRoleplaySessionDto',
  'PhoneUseRoleplayTurnDto',
  'PhoneUseRoleplaySelectionResponse',
  'PhoneUseRoleplayHoldResponse',
  'PhoneUseContractRuntimeError',
  'A2001FirstAnswerUnavailableError',
  'CaseRecurrenceError',
  'CaseRecurrenceNotFound',
  'CaseRecurrenceSourceReceipt',
  'CreateCaseRecurrenceReceipt',
  'CreateCaseRecurrenceRequest',
];

// M2 G2 (012/015) adds only these two response schemas and two read-only
// operations. Retain the complete historical T066 inventory independently.
const M2_ENTRY_SCHEMAS = ['DigitalUseReviewEntryResponse', 'PhoneUseRoleplayEntryResponse'] as const;
const M2_ENTRY_OPERATIONS = [
  {
    path: '/api/v1/cases/{id}/digital-use/roleplays/entry',
    operationId: 'getPhoneUseRoleplayEntry',
    tag: 'digital-use-phone-contract',
    schema: 'PhoneUseRoleplayEntryResponse',
    responses: ['200', '401', '403', '404', '409', '422', '500'],
  },
  {
    path: '/api/v1/cases/{id}/digital-use/review-entry/{nodeCode}',
    operationId: 'getDigitalUseReviewEntry',
    tag: 'digital-use-assessment',
    schema: 'DigitalUseReviewEntryResponse',
    responses: ['200', '401', '404', '409', '422', '500', '503'],
  },
] as const;

describe('OpenAPI Contract (T066 / F5)', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let verifyPool: pg.Pool;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    verifyPool = createAdminPool();
  });

  afterAll(async () => {
    await verifyPool.end();
    await app.close();
  });

  it('generated spec has real components/schemas matching the frozen contract', () => {
    expect(existsSync(SPEC_PATH)).toBe(true);
    const spec = JSON.parse(readFileSync(SPEC_PATH, 'utf-8'));
    expect(spec.openapi).toBe('3.1.0');

    const schemas = spec.components?.schemas ?? {};
    expect(FROZEN_SCHEMAS).toHaveLength(210);
    expect(Object.keys(schemas).sort()).toEqual([...FROZEN_SCHEMAS, ...M2_ENTRY_SCHEMAS].sort());
    for (const name of [...FROZEN_SCHEMAS, ...M2_ENTRY_SCHEMAS]) {
      expect(schemas[name], `missing schema ${name}`).toBeDefined();
      expect(
        schemas[name].type ??
          schemas[name].$ref ??
          schemas[name].oneOf ??
          schemas[name].anyOf
      ).toBeDefined();
    }
  });

  it('publishes exactly the frozen operations, including FE002 entry, W2 receipts, participation replies and caregiver Plan commands', () => {
    const spec = JSON.parse(readFileSync(SPEC_PATH, 'utf-8'));
    const operations: string[] = [];
    for (const [path, methods] of Object.entries<any>(spec.paths)) {
      for (const method of Object.keys(methods)) {
        if (['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace'].includes(method)) {
          operations.push(`${method.toUpperCase()} ${path}`);
        }
      }
    }
    const historicalOperations = [
      'GET /api/v1/ai-runs/{id}',
      'GET /api/v1/cases',
      'GET /api/v1/cases/{id}',
      'GET /api/v1/cases/{id}/return-summary',
      'POST /api/v1/cases/{id}/close',
      'GET /api/v1/cases/{id}/closure',
      'GET /api/v1/cases/{id}/recurrences',
      'POST /api/v1/cases/{id}/recurrences',
      'GET /api/v1/cases/{id}/referrals',
      'POST /api/v1/cases/{id}/referrals',
      'POST /api/v1/cases/{id}/referrals/{referralId}/accept',
      'POST /api/v1/cases/{id}/referrals/{referralId}/decline',
      'GET /api/v1/staff/cases/{id}/referrals',
      'POST /api/v1/staff/cases/{id}/referrals/{referralId}/contacted',
      'POST /api/v1/staff/cases/{id}/referrals/{referralId}/connected',
      'POST /api/v1/staff/cases/{id}/referrals/{referralId}/unreachable',
      'GET /api/v1/cases/{id}/goals/current',
      'GET /api/v1/cases/{id}/plans/current-draft',
      'GET /api/v1/cases/{id}/plans/current-pending-confirmation',
      'GET /api/v1/cases/{id}/interventions',
      'GET /api/v1/cases/{id}/tasks',
      'GET /api/v1/cases/{id}/followups',
      'GET /api/v1/cases/{id}/reviews',
      'POST /api/v1/cases/{id}/reviews',
      'POST /api/v1/cases/{id}/checkins',
      'GET /api/v1/compliance/notices',
      'GET /api/v1/compliance/profile',
      'GET /api/v1/consents',
      'GET /api/v1/families/current',
      'GET /api/v1/families/{id}/own-observed-member-names',
      'GET /api/v1/identity-bindings/pending',
      'GET /api/v1/identity-bindings/status',
      'GET /api/v1/me',
      'POST /api/v1/data-requests',
      'GET /api/v1/data-requests/{id}/download',
      'GET /api/v1/data-requests/{id}',
      'GET /api/v1/staff/cases/{caseId}/data-requests',
      'GET /api/v1/staff/cases/{caseId}/safety/current-hold',
      'POST /api/v1/staff/cases/{caseId}/data-requests/{requestId}/claim',
      'GET /api/v1/staff/cases/{caseId}/data-requests/{requestId}/verify-scope',
      'POST /api/v1/staff/cases/{caseId}/data-requests/{requestId}/verify-scope',
      'GET /api/v1/service-entry',
      'GET /api/v1/staff/me',
      'GET /api/v1/staff/professional-knowledge/candidates',
      'GET /api/v1/staff/professional-knowledge/released-versions',
      'GET /api/v1/participation-invites/{token}',
      'GET /api/v1/participations/self/active',
      'GET /api/v1/participations/{id}',
      'GET /api/v1/plans/{id}',
      'POST /api/v1/plans/{id}/feasibility',
      'POST /api/v1/plans/{id}/confirm',
      'PATCH /api/v1/families/{id}/members/{personId}',
      'POST /api/v1/auth/logout',
      'POST /api/v1/auth/wechat',
      'POST /api/v1/cases',
      'POST /api/v1/cases/{id}/goals',
      'POST /api/v1/cases/{id}/interventions/{code}/select',
      'POST /api/v1/cases/{id}/messages',
      'GET /api/v1/cases/{id}/messages/first-goal-baseline-receipt',
      'GET /api/v1/cases/{id}/messages/initial-statement-receipt',
      'POST /api/v1/cases/{id}/participation-invites',
      'POST /api/v1/cases/{id}/plans/propose',
      'POST /api/v1/cases/{id}/switch-primary',
      'GET /api/v1/cases/{id}/scene',
      'GET /api/v1/cases/{id}/scene/nodes/{nodeCode}',
      'POST /api/v1/cases/{id}/assessments',
      'POST /api/v1/cases/{id}/scene/nodes/{nodeCode}/responses',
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
      'POST /api/v1/compliance/guardian-consents',
      'POST /api/v1/compliance/guardian-consents/requests',
      'POST /api/v1/consents',
      'POST /api/v1/consents/{id}/revoke',
      'POST /api/v1/families',
      'POST /api/v1/families/{id}/members',
      'POST /api/v1/identity-bindings/bootstrap',
      'POST /api/v1/identity-bindings/candidate-decision',
      'POST /api/v1/identity-bindings/session',
      'POST /api/v1/identity-bindings/pairing-decision',
      'POST /api/v1/participation-invites/{token}/accept',
      'POST /api/v1/participations/{id}/decline',
      'POST /api/v1/participations/{id}/responses',
      'POST /api/v1/participations/{id}/withdraw',
      'GET /api/v1/staff/capability-grants/targets',
      'POST /api/v1/staff/capability-grants',
      'POST /api/v1/staff/capability-grants/{grantId}/revoke',
    ];
    expect(historicalOperations).toHaveLength(102);
    expect(operations.sort()).toEqual([
      ...historicalOperations,
      ...M2_ENTRY_OPERATIONS.map(entry => `GET ${entry.path}`),
    ].sort());
    for (const entry of M2_ENTRY_OPERATIONS) {
      const path = spec.paths[entry.path];
      expect(Object.keys(path)).toEqual(['get']);
      expect(path.get.operationId).toBe(entry.operationId);
      expect(path.get.tags).toEqual([entry.tag]);
      expect(path.get.security).toEqual([{ bearerAuth: [] }]);
      expect(path.get.requestBody).toBeUndefined();
      expect(Object.keys(path.get.responses).sort()).toEqual([...entry.responses].sort());
      expect(path.get.responses['200'].content['application/json'].schema).toEqual({
        $ref: `#/components/schemas/${entry.schema}`,
      });
    }
  });

  it('publishes only the strict three-state SH01 administrative GET with UTC microseconds and no cache',()=>{
    const spec=JSON.parse(readFileSync(SPEC_PATH,'utf-8'));
    const path='/api/v1/staff/cases/{caseId}/safety/current-hold';
    expect(Object.keys(spec.paths[path])).toEqual(['get']);
    const get=spec.paths[path].get;
    expect(get.operationId).toBe('getStaffCaseCurrentHold');
    expect(get.security).toEqual([{bearerAuth:[]}]);
    expect(get.parameters).toHaveLength(1);
    expect(get.parameters[0]).toMatchObject({name:'caseId',in:'path',required:true,schema:{format:'uuid'}});
    expect(get.requestBody).toBeUndefined();
    expect(Object.keys(get.responses).sort()).toEqual(['200','400','401','403','422','500','503']);
    for(const r of Object.values<any>(get.responses)){
      expect(r.headers).toEqual({'Cache-Control':{required:true,schema:{type:'string',const:'private, no-store'}}});
    }
    const branches=get.responses['200'].content['application/json'].schema.oneOf;
    expect(branches).toHaveLength(3);
    const label=(branch:any)=>branch.properties.state.const;
    expect(branches.map(label)).toEqual(['REGISTERED','NOT_REGISTERED','UNAVAILABLE']);
    for(const b of branches){
      expect(b.additionalProperties).toBe(false);
      const keys=label(b)==='REGISTERED'?['recordedAt','state']:['state'];
      expect(Object.keys(b.properties).sort()).toEqual(keys);
      expect([...b.required].sort()).toEqual(keys);
    }
    const time=branches[0].properties.recordedAt;
    expect(time).toMatchObject({type:'string',format:'date-time',pattern:expect.any(String)});
    const re=new RegExp(time.pattern);
    expect(re.test('2028-02-29T08:45:02.106456Z')).toBe(true);
    for(const bad of ['2028-02-29T08:45:02.106Z','2028-02-29T08:45:02.106456+00:00',
      '2028-02-29T08:45:02.1064567Z','2027-02-29T08:45:02.106456Z'])expect(re.test(bad)).toBe(false);
  });

  it('publishes the phone agreement versions in a strict separate read contract', () => {
    const spec = JSON.parse(readFileSync(SPEC_PATH, 'utf-8'));
    const current = '/api/v1/cases/{id}/digital-use/contract/current';
    const responseType = (path: string) =>
      spec.paths[path].get.responses['200'].content['application/json'].schema;
    const dto = { $ref: '#/components/schemas/PhoneUseContractDto' };
    expect(responseType(current)).toEqual(dto);
    expect(spec.paths[`${current}/versions`].get).toMatchObject({
      operationId: 'getCurrentPhoneUseContractVersions',
      parameters: [
        { $ref: '#/components/parameters/CaseId' },
        { name: 'include', in: 'query', required: false, schema: { type: 'string', const: 'CHILD_CONFIRMATION_CONTEXT' } },
      ],
      security: [{ bearerAuth: [] }],
    });
    expect(responseType(`${current}/versions`)).toEqual({
      $ref: '#/components/schemas/PhoneUseContractCurrentVersionsResponse',
    });
    const schema = spec.components.schemas.PhoneUseContractCurrentVersionsResponse;
    expect(schema.required).toEqual(['activeVersion', 'openRevision']);
    expect(schema.additionalProperties).toBe(false);
    expect(schema.properties.expectedCaseVersion).toEqual({
      anyOf: [{ type: 'integer', minimum: 1, maximum: 2147483647 }, { type: 'null' }],
    });
    expect(schema.properties.openRevision).toEqual({ anyOf: [dto, { type: 'null' }] });
    const [active, absent] = schema.properties.activeVersion.anyOf;
    expect(absent).toEqual({ type: 'null' });
    expect(active.required).toEqual(['contract', 'execution']);
    expect(active.additionalProperties).toBe(false);
    expect(active.properties.contract).toEqual(dto);
    const [executable, blocked] = active.properties.execution.oneOf;
    expect(executable).toMatchObject({
      properties: { status: { const: 'EXECUTABLE' } },
      required: ['status'],
      additionalProperties: false,
    });
    expect(blocked).toMatchObject({
      properties: {
        status: { const: 'BLOCKED' },
        reasonCode: { enum: expect.arrayContaining(['SAFETY_HOLD_BLOCKED', 'PHONE_USE_CONTRACT_STALE_REVISION']) },
      },
      required: ['status', 'reasonCode'],
      additionalProperties: false,
    });
  });

  it('every mutating command declares the Idempotency-Key header parameter', () => {
    const spec = JSON.parse(readFileSync(SPEC_PATH, 'utf-8'));
    const commands = [
      ['post', '/api/v1/families'],
      ['post', '/api/v1/families/{id}/members'],
      ['patch', '/api/v1/families/{id}/members/{personId}'],
      ['post', '/api/v1/compliance/guardian-consents/requests'],
      ['post', '/api/v1/compliance/guardian-consents'],
      ['post', '/api/v1/consents'],
      ['post', '/api/v1/consents/{id}/revoke'],
      ['post', '/api/v1/cases'],
      ['post', '/api/v1/cases/{id}/messages'],
      ['post', '/api/v1/cases/{id}/goals'],
      ['post', '/api/v1/staff/capability-grants'],
      ['post', '/api/v1/staff/capability-grants/{grantId}/revoke'],
      ['post', '/api/v1/cases/{id}/switch-primary'],
      ['post', '/api/v1/cases/{id}/interventions/{code}/select'],
      ['post', '/api/v1/cases/{id}/plans/propose'],
      ['post', '/api/v1/plans/{id}/feasibility'],
      ['post', '/api/v1/plans/{id}/confirm'],
      ['post', '/api/v1/cases/{id}/assessments'],
      ['post', '/api/v1/cases/{id}/scene/nodes/{nodeCode}/responses'],
      ['post', '/api/v1/cases/{id}/digital-use/contract/drafts'],
      ['patch', '/api/v1/cases/{id}/digital-use/contract/drafts/{version}'],
      ['post', '/api/v1/cases/{id}/digital-use/contract/{version}/confirm'],
      ['post', '/api/v1/cases/{id}/digital-use/contract/{version}/revise'],
      ['post', '/api/v1/cases/{id}/digital-use/contract/{version}/review'],
      ['post', '/api/v1/cases/{id}/digital-use/roleplays'],
      ['post', '/api/v1/cases/{id}/digital-use/roleplays/{sessionId}/turns'],
      ['post', '/api/v1/cases/{id}/digital-use/roleplays/{sessionId}/rate'],
      ['post', '/api/v1/cases/{id}/digital-use/roleplays/{sessionId}/select'],
    ] as const;
    for (const [method, path] of commands) {
      const params = spec.paths[path][method].parameters ?? [];
      const hasHeader = params.some((p: any) =>
        p.$ref === '#/components/parameters/IdempotencyKey' ||
        p.$ref === '#/components/parameters/IdempotencyKeyHeader'
      );
      expect(hasHeader, `${method.toUpperCase()} ${path} missing Idempotency-Key`).toBe(true);
    }
  });

  it('publishes the strict confirmed prior statement body and Assessment target-scope error', () => {
    const spec = JSON.parse(readFileSync(SPEC_PATH, 'utf-8'));
    const operation = spec.paths['/api/v1/cases/{id}/assessments'].post;
    const { anyOf: modes } = operation.requestBody.content['application/json'].schema;
    expect(modes.map((variant: any) => variant.properties.mode?.const)).toEqual([
      undefined, 'INITIAL_PROBLEM_STATEMENT', 'CONFIRMED_PRIOR_INITIAL_PROBLEM_STATEMENT',
    ]);
    expect(modes[2]).toMatchObject({
      additionalProperties: false,
      required: ['targetPersonId', 'expectedCaseVersion', 'mode'],
    });
    expect(Object.keys(modes[2].properties)).toEqual(['targetPersonId', 'expectedCaseVersion', 'mode']);
    expect(operation.responses['403']).toBeDefined();
    const conflict = operation.responses['409'].content['application/json'].schema;
    expect(conflict.anyOf).toContainEqual({
      type: 'object',
      properties: { code: { type: 'string', const: 'CASE_CLOSED' }, message: { type: 'string' } },
      required: ['code', 'message'],
      additionalProperties: false,
    });
    const nodeMutation = spec.paths['/api/v1/cases/{id}/scene/nodes/{nodeCode}/responses'].post;
    expect(JSON.stringify(nodeMutation.responses['409'])).not.toContain('CASE_CLOSED');
  });

  it('no unplanned business endpoints', () => {
    const spec = JSON.parse(readFileSync(SPEC_PATH, 'utf-8'));
    const allowedPaths = new Set([
      '/healthz',
      '/api/v1/cases/{id}/referrals',
      '/api/v1/cases/{id}/referrals/{referralId}/accept',
      '/api/v1/cases/{id}/referrals/{referralId}/decline',
      '/api/v1/staff/cases/{id}/referrals',
      '/api/v1/staff/cases/{id}/referrals/{referralId}/contacted',
      '/api/v1/staff/cases/{id}/referrals/{referralId}/connected',
      '/api/v1/staff/cases/{id}/referrals/{referralId}/unreachable',
      '/api/v1/ai-runs/{id}',
      // FE002 plan Task 2: only the versioned unavailable entry projection.
      '/api/v1/service-entry',
      '/api/v1/auth/wechat',
      '/api/v1/auth/logout',
      '/api/v1/me',
      '/api/v1/data-requests',
      '/api/v1/data-requests/{id}/download',
      '/api/v1/data-requests/{id}',
      '/api/v1/staff/cases/{caseId}/data-requests',
      '/api/v1/staff/cases/{caseId}/safety/current-hold',
      '/api/v1/staff/cases/{caseId}/data-requests/{requestId}/claim',
      '/api/v1/staff/cases/{caseId}/data-requests/{requestId}/verify-scope',
      '/api/v1/staff/me',
      '/api/v1/staff/professional-knowledge/candidates',
      '/api/v1/staff/professional-knowledge/released-versions',
      '/api/v1/staff/capability-grants/targets',
      '/api/v1/staff/capability-grants',
      '/api/v1/staff/capability-grants/{grantId}/revoke',
      '/api/v1/families',
      '/api/v1/families/current',
      '/api/v1/families/{id}/own-observed-member-names',
      '/api/v1/families/{id}/members',
      '/api/v1/families/{id}/members/{personId}',
      '/api/v1/compliance/guardian-consents/requests',
      '/api/v1/compliance/guardian-consents',
      '/api/v1/consents/{id}/revoke',
      '/api/v1/consents',
      '/api/v1/compliance/profile',
      '/api/v1/compliance/notices',
      // Slice 2 (002-case-core) — three Case operations.
      '/api/v1/cases',
      '/api/v1/cases/{id}',
      '/api/v1/cases/{id}/return-summary',
      '/api/v1/cases/{id}/close',
      '/api/v1/cases/{id}/closure',
      '/api/v1/cases/{id}/recurrences',
      // T007 frozen feedback contract, not Review or GET checkins.
      '/api/v1/cases/{id}/tasks',
      '/api/v1/cases/{id}/followups',
      '/api/v1/cases/{id}/reviews',
      '/api/v1/cases/{id}/checkins',
      // Business Slice 5 (repo feature 006) — exactly six binding surfaces.
      '/api/v1/identity-bindings/bootstrap',
      '/api/v1/identity-bindings/candidate-decision',
      '/api/v1/identity-bindings/status',
      '/api/v1/identity-bindings/session',
      '/api/v1/identity-bindings/pending',
      '/api/v1/identity-bindings/pairing-decision',
      // Slice 3 (003-evidence-core) — the approved message POST and W2 receipt GET.
      '/api/v1/cases/{id}/messages',
      '/api/v1/cases/{id}/messages/first-goal-baseline-receipt',
      '/api/v1/cases/{id}/messages/initial-statement-receipt',
      // Common Core Goal runtime — single SAVE / CONFIRM surface + FE-006 current read.
      '/api/v1/cases/{id}/goals/current',
      '/api/v1/cases/{id}/plans/current-draft',
      '/api/v1/cases/{id}/plans/current-pending-confirmation',
      '/api/v1/cases/{id}/goals',
      // Phase 4 caregiver Intervention options, draft and Plan version operations.
      '/api/v1/cases/{id}/interventions',
      '/api/v1/cases/{id}/interventions/{code}/select',
      '/api/v1/cases/{id}/plans/propose',
      '/api/v1/plans/{id}',
      '/api/v1/plans/{id}/feasibility',
      '/api/v1/plans/{id}/confirm',
      // Slice 4 — exactly six participation surfaces.
      '/api/v1/cases/{id}/participation-invites',
      '/api/v1/participation-invites/{token}',
      '/api/v1/participation-invites/{token}/accept',
      '/api/v1/participations/{id}/decline',
      '/api/v1/participations/{id}/withdraw',
      '/api/v1/participations/self/active',
      '/api/v1/participations/{id}',
      // R01 — formalized participant-authored participation response (supersedes DEFERRED).
      '/api/v1/participations/{id}/responses',
      // Slice 7 (007-case-primary-switch) — the single approved switch POST.
      '/api/v1/cases/{id}/switch-primary',
      // Slice 12 — exactly four Digital Use Assessment / Scene surfaces.
      '/api/v1/cases/{id}/assessments',
      '/api/v1/cases/{id}/scene',
      '/api/v1/cases/{id}/scene/nodes/{nodeCode}',
      '/api/v1/cases/{id}/scene/nodes/{nodeCode}/responses',
      // Slice 8 (008-problem-formulation-core) — exactly four formulation surfaces.
      '/api/v1/cases/{id}/problem-formulations/current',
      '/api/v1/cases/{id}/problem-formulations/{version}/confirm',
      '/api/v1/cases/{id}/problem-formulations/{version}/dispute',
      '/api/v1/cases/{id}/problem-formulations/{version}/corrections',
      // Phase 5 R2 — formal Phone Contract / Roleplay runtime surfaces.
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
      // M2 G2 — only the two approved reads, not a generic Digital Use prefix.
      ...M2_ENTRY_OPERATIONS.map(entry => entry.path),
    ]);
    expect(allowedPaths.size).toBe(99); // Historic 97 (including healthz) + two G2 reads.
    for (const path of Object.keys(spec.paths)) {
      expect(allowedPaths, `Unplanned endpoint: ${path}`).toContain(path);
    }
  });

  it('live endpoints accept the frozen request shapes', async () => {
    const actor = await loginWithLabel(app, 'oapi_flow');

    const family = await createFamily(app, actor.token, 'oapi-flow');
    expect(family.statusCode).toBe(201);
    const familyId = family.json().id as string;

    const member = await createMember(app, actor.token, familyId, 'oapi-flow', {
      ageBand: 'MINOR_14_17',
      ageBandSource: 'GUARDIAN_OBSERVATION',
      values: [{ attribute: 'DISPLAY_NAME', value: '小明', source: 'GUARDIAN_OBSERVATION' }],
    });
    expect(member.statusCode).toBe(201);
    const personId = member.json().personId as string;

    const patch = await updateMember(app, actor.token, familyId, personId, 'oapi-flow', [
      { attribute: 'DISPLAY_NAME', value: '小明明', source: 'GUARDIAN_OBSERVATION' },
    ]);
    expect(patch.statusCode).toBe(200);

    const req = await createConsentRequest(app, actor.token, 'oapi-flow');
    expect(req.statusCode).toBe(201);

    const grant = await grantConsent(app, actor.token, 'oapi-flow', req.json().requestId);
    expect(grant.statusCode).toBe(201);

    const revoke = await revokeConsent(app, actor.token, 'oapi-flow', grant.json().id);
    expect(revoke.statusCode).toBe(200);
  });

  it('old flat field names are rejected with 422 (no dual long-term API)', async () => {
    const actor = await loginWithLabel(app, 'oapi_old');

    // Old body-level idempotencyKey + flat creator fields.
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/families',
      headers: auth(actor.token),
      payload: {
        displayName: '旧字段',
        ageBand: 'ADULT',
        ageBandSource: 'SELF_STATEMENT',
        idempotencyKey: 'legacy-key-123',
      },
    });
    expect(res.statusCode).toBe(422);

    const family = await createFamily(app, actor.token, 'oapi-old');
    expect(family.statusCode).toBe(201);

    // Old profileValues / valueText / sourceKind member shape.
    const member = await app.inject({
      method: 'POST',
      url: `/api/v1/families/${family.json().id}/members`,
      headers: commandHeaders(actor.token, 'oapi-old-m'),
      payload: {
        ageBand: 'MINOR_14_17',
        ageBandSource: 'GUARDIAN_OBSERVATION',
        profileValues: [
          { attribute: 'DISPLAY_NAME', valueText: '旧', sourceKind: 'GUARDIAN_OBSERVATION' },
        ],
      },
    });
    expect(member.statusCode).toBe(422);
  });

  it('header idempotency replays the original response', async () => {
    const actor = await loginWithLabel(app, 'oapi_replay');
    const key = `oapi-replay-${Date.now()}`;
    const payload = {
      displayName: '幂等家庭',
      creator: { ageBand: 'ADULT', ageBandSource: 'SELF_STATEMENT' },
    };

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/families',
      headers: { ...auth(actor.token), 'idempotency-key': key },
      payload,
    });
    expect(first.statusCode).toBe(201);

    const replay = await app.inject({
      method: 'POST',
      url: '/api/v1/families',
      headers: { ...auth(actor.token), 'idempotency-key': key },
      payload,
    });
    expect(replay.statusCode).toBe(201);
    expect(replay.json()).toEqual(first.json());
  });
});
