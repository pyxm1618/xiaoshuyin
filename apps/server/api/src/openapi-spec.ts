/**
 * Generated OpenAPI document (F5).
 *
 * The frozen YAML
 * `specs/001-family-identity-core/contracts/identity-family-api.openapi.yaml`
 * is the Source of Truth. This module builds the generated JSON from the SAME
 * Zod schemas the routes use, so `openapi:check` can prove semantic
 * equivalence without hand-editing the generated artifact.
 */

import { CaregiverCaseClosure, CloseCaseReceipt, CloseCaseRequest } from '../../../../packages/contracts/src/case-closure-schemas.js';
import {
  CaseRecurrenceSourceReceipt, CaseRecurrenceError, CaseRecurrenceNotFound, CreateCaseRecurrenceReceipt, CreateCaseRecurrenceRequest,
} from '../../../../packages/contracts/src/case-recurrence-schemas.js';
import { z } from 'zod';
import {
  OwnReturnReceiptScope, OwnReturnHistoryResponse, OwnReturnHistoryDetail, CreateOwnReturnExport, OwnReturnReceipt, OwnReturnAttachment, OwnReturnDisposition,
  CreateDataRequestBody, DataRequestCacheControl, DataRequestClaimDetailQuery, DataRequestCursorQuery,
  DataRequestDetails, DataRequestDetailsWithClaim, DataRequestId,
  DataRequestKey, DataRequestReceipt, DataRequestReceiptItem, DataRequestSourceChoiceView, DataRequestView,
  MeWithDataRequestReceiptsResponse, MeWithDataRequestSourceChoicesResponse,
  DataRequestProgress, DataRequestProgressWithClaim, StaffDataRequestVerification,
  StaffDataRequestClaimBody, StaffDataRequestClaimReceipt, StaffDataRequestList, StaffDataRequestListQuery, StaffWorkLists,
} from '../../../../packages/contracts/src/data-request-schemas.js';

import {
  CreateReferralRequest, ReferralCommandRequest, ReferralListResponse, ReferralReceiptResponse,
  StaffReferralReadResponse, StaffReferralViewQuery, StaffReferralConnectedRequest, StaffReferralContactedRequest, StaffReferralUnreachableRequest,
} from '../../../../packages/contracts/src/referral-schemas.js';
import { A4011FeedbackRequest, A4011FeedbackView, A1001Response, Assessment01002Answer, Assessment01003Answer, CompleteDigitalUseNodeRequest, CompleteDigitalUseNodeAfterAdviceRequest, CompleteDigitalUseNodeRecheckRequest, DigitalUseAssessmentAfterAdviceAvailableResponse, DigitalUseAssessmentAfterAdviceUnavailableResponse, DigitalUseProblemFormulationRecheckAvailable, DigitalUseProblemFormulationRecheckPresented } from '../../../../packages/contracts/src/digital-use-assessment-schemas.js';
import {
  CaregiverCurrentOwnDraft, CaregiverCurrentOwnPendingConfirmation, CaregiverDraftVersionResponse, CaregiverInterventionOptionsResponse,
  CaregiverInterventionSelectionRequest, CaregiverInterventionSelectionResponse, CaregiverPlanProposalRequest,
  CaregiverPlanConfirmationRequest, CaregiverPlanFeasibilityRequest, CaregiverPlanFeasibilityResponse, CaregiverPlanVersionResponse,
  CaregiverCurrentPlanTasks, CaregiverOwnClosedExecutionReference, CaregiverCurrentConfirmedReturn, CaregiverConfirmedReturnReviewEntry, CaregiverCurrentResumedReturn, CaregiverFeedbackCaseEtag, caregiverExecutionFeedbackSchemas, caregiverReviewSchemas,
} from '../../../../packages/contracts/src/caregiver-action-plan-schemas.js';
import {
  professionalCandidateQuery, professionalCandidateList, professionalReleasedVersionList, staffGrantRequest, staffMeResponse, staffMutationResponse, staffTargetSelectionResponse,
  staffCurrentHoldParams, staffCurrentHoldResponse,
} from './staff-authority/schemas.js';
import { CurrentGoalResponse, GoalExplicitClarification, SaveGoalRequest } from './routes/goals.js';
import {
  HistoricalProblemPrimary,
  ModelConsentChoice, ModelConsentReceipt, ModelConsentView, ModelConsentWithdrawal, OwnModelDecisions,
  AgeBand,
  WritableSource,
  ProfileAttribute,
  ProvenanceValueInput,
  ProfileValue,
  ComplianceProfileSummary,
  PersonSummary,
  LoginResponse,
  MeResponse,
  CreatorInput,
  CreateFamilyRequest,
  FamilyResponse,
  CreateMemberRequest,
  UpdateMemberRequest,
  MemberResponse,
  CreateConsentRequestRequest,
  ConsentRequestResponse,
  GrantConsentRequest,
  ConsentRecord,
  ConsentAdministrationRecovery,
  ComplianceProfile,
  Notice,
  ServiceEntryResponse,
  ErrorSchema,
  CreateCaseRequest,
  CaseResponse,
  CaseListResponse,
  CaseReturnSummaryResponse,
  CaseReturnCurrentAssessmentStartChoicesResponse,
  CaseStatus,
  CasePhase,

  BindingBootstrapRequest,
  BindingCandidateDecisionRequest,
  BindingConfirmerDecisionRequest,
  BindingBootstrapGenericResponse,
  BindingBootstrapReusedResponse,
  BindingBootstrapCommittedResponse,
  BindingCandidatePairingResponse,
  BindingGenericResponse,
  BindingStatusResponse,
  BindingSessionCommittedResponse,
  BindingPendingListResponse,
  BindingConfirmerDecisionResponse,
  BindingNotFoundError,
  BindingContextInvalidError,
  CreateCaseMessageRequest,
  CreateCaseMessageResponse,
  DialogueRunReceiptResponse,
  CaseMessageResponse,
  InitialProblemStatementReceiptResponse,
  FirstGoalBaselineReceipt,
  A2001FirstAnswerUnavailableError,
  InitialProblemStatementConflictError,
  SwitchPrimaryCaseRequest,
  SwitchPrimaryCaseResponse,
  UnauthenticatedError,
  IdempotencyPayloadMismatchError,
  ValidationError,
  InternalError,
  CaseParticipationState,
  ParticipationNotice,
  CreateParticipationInviteRequest,
  CreateParticipationInviteResponse,
  ParticipationInvitePublicView,
  AcceptParticipationRequest,
  DeclineParticipationRequest,
  WithdrawParticipationRequest,
  OwnActiveParticipationIdsResponse,
  ParticipationResource,
  ParticipationStateConflictError,
  ParticipationAlreadyExistsError,
  ParticipationTargetIneligibleError,
  InvitationNotAvailableError,
  ParticipationNotFoundError,
  ParticipationValidationError,
  CreateParticipationResponseRequest,
  GoalResponsibilityParticipationRequest,
  GoalResponsibilityParticipationReceipt,
  ParticipationResponseDto,
  DigitalUseSceneResponse,
  DigitalUseNodeResponse,
  DigitalUseReviewEntryResponse,
  DigitalUseApiError,
  AssessmentStartConflictError,
  AssessmentStartValidationError,
  StartDigitalUseAssessmentRequest,
  PhoneUseContractCurrentVersionsResponse,
  PhoneUseContractDto,
  SavePhoneUseContractDraftRequest,
  UpdatePhoneUseContractDraftRequest,
  ConfirmPhoneUseContractRequest,
  RevisePhoneUseContractRequest,
  ReviewPhoneUseContractRequest,
  PhoneUseContractTemplateResponse,
  PhoneUseContractExamplesResponse,
  PhoneUseContractFaqResponse,
  CreatePhoneUseRoleplayRequest,
  CreatePhoneUseRoleplayTurnRequest,
  RatePhoneUseRoleplayRequest,
  SelectPhoneUseRoleplayRequest,
  PhoneUseRoleplaySessionDto,
  PhoneUseRoleplayTurnDto,
  PhoneUseRoleplaySelectionResponse,
  PhoneUseRoleplayHoldResponse,
  PhoneUseRoleplayEntryResponse,
  PhoneUseContractRuntimeError,
} from '@xiaoshuyin/contracts';

type JsonSchema = Record<string, unknown>;

function toJsonSchema(
  schema: z.ZodTypeAny,
  componentRefs?: z.core.$ZodRegistry<{ id: string }>,
  io: 'input' | 'output' = 'output',
): JsonSchema {
  const json = z.toJSONSchema(schema, {
    io,
    target: 'draft-2020-12',
    unrepresentable: io === 'input' ? 'throw' : 'any',
    ...(componentRefs ? {
      external: { registry: componentRefs, uri: (id: string) => `#/components/schemas/${id}`, defs: {} },
    } : {}),
  }) as JsonSchema;
  delete json['$schema'];
  if (componentRefs) delete json['$id'];
  return json;
}

// Equivalent strict encoding of the existing runtime private recheck
// shape. Keep all object requirements and the Zod refine's implication:
// AUTOMATIC_ONLY => items exactly empty. Split into two disjoint branches
// rather than emitting unsupported if/then. A single literal tuple is
// equivalently an array of exactly one item with that literal. The family
// response body and runtime validator do not change.
function recheckWireBranches(schema: JsonSchema): JsonSchema[] {
  const properties = schema.properties as Record<string, JsonSchema>;
  const tuple = properties.allowedActions;
  let wireProperties = properties;
  if (tuple) {
    const prefix = tuple.prefixItems;
    if (!Array.isArray(prefix) || prefix.length !== 1 || tuple.items !== false ||
        tuple.minItems !== 1 || (tuple.maxItems !== undefined && tuple.maxItems !== 1)) {
      throw new Error('Unexpected recheck action tuple shape');
    }
    wireProperties = { ...properties, allowedActions: { type: 'array', minItems: 1, maxItems: 1, items: prefix[0] } };
  }
  const modes = wireProperties.manualReview?.enum;
  if (!Array.isArray(modes) || modes.length !== 3 || modes[0] !== 'AUTOMATIC_ONLY' ||
      modes[1] !== 'PRESERVABLE_APPEND' || modes[2] !== 'SEPARATE_REVIEW_REQUIRED') {
    throw new Error('Unexpected recheck review mode enumeration');
  }
  return [
    { ...schema, properties: { ...wireProperties,
      manualReview: { type: 'string', const: 'AUTOMATIC_ONLY' },
      items: { ...wireProperties.items, maxItems: 0 } } },
    { ...schema, properties: { ...wireProperties,
      manualReview: { type: 'string', enum: modes.slice(1) } } },
  ];
}

function ref(name: string) {
  return { $ref: `#/components/schemas/${name}` };
}

function paramRef(name: string) {
  return { $ref: `#/components/parameters/${name}` };
}

function jsonBody(schema: JsonSchema) {
  return { required: true, content: { 'application/json': { schema } } };
}

function refBody(name: string) {
  return jsonBody(ref(name));
}

function jsonResponse(description: string, schema: JsonSchema) {
  return { description, content: { 'application/json': { schema } } };
}

function privateEntryResponse<T extends object>(response:T){
  return {...response,headers:{'Cache-Control':{schema:{type:'string',const:'private, no-store'}}}};
}

function refResponse(description: string, name: string) {
  return jsonResponse(description, ref(name));
}

const idempotencyKeyParam = paramRef('IdempotencyKey');
const familyIdPath = paramRef('FamilyIdPath');
const personIdPath = paramRef('PersonIdPath');
const consentIdPath = {
  name: 'id',
  in: 'path',
  required: true,
  schema: { type: 'string', format: 'uuid' },
};

const errorResponse = (description: string) => refResponse(description, 'Error');

function dataRightsResponse(response: ReturnType<typeof jsonResponse>, required = true) {
  return { ...response, headers: { 'Cache-Control': { required, schema: toJsonSchema(DataRequestCacheControl) } } };
}

const dataRightsError = (required = true) =>
  dataRightsResponse(refResponse('Data request error', 'ErrorResponse'), required);

function noStoreStaffCandidateResponse<T>(response: T) {
  return { ...response, headers: { 'Cache-Control': { required: true, schema: { type: 'string', const: 'private, no-store' } } } };
}

function recurrenceResponse(description: string, schemaName = 'CaseRecurrenceError') {
  return {
    ...refResponse(description, schemaName),
    headers: { 'Cache-Control': { required: true, schema: { type: 'string', const: 'no-store' } } },
  };
}

const feedbackSuccessHeaders = {
  ETag: { schema: toJsonSchema(CaregiverFeedbackCaseEtag) },
  'Cache-Control': { schema: toJsonSchema(z.literal('no-store')) },
};
const feedbackErrors = {
  '401': refResponse('Missing or invalid current session', 'CaregiverFeedbackUnauthenticated'),
  '404': refResponse('Absent or unauthorized exact Case, Plan, Task or source', 'CaregiverFeedbackError'),
  '409': refResponse('Current authority, version, idempotency or Safety conflict', 'CaregiverFeedbackError'),
  '422': refResponse('Strict request validation failure', 'CaregiverFeedbackError'),
  '500': refResponse('Unexpected infrastructure failure', 'CaregiverFeedbackInternalError'),
};

// Case-specific error bodies are structurally fixed to one code (frozen
// cases-api.openapi.yaml §components.schemas).
const CaseAccessDeniedErrorSchema = z.strictObject({
  code: z.enum(['CASE_ACCESS_DENIED']),
  message: z.string(),
});
const CaseNotFoundErrorSchema = z.strictObject({
  code: z.enum(['CASE_NOT_FOUND']),
  message: z.string(),
});
const CurrentFamilyNotFoundErrorSchema = z.strictObject({
  code: z.enum(['CURRENT_FAMILY_NOT_FOUND']),
  message: z.string(),
});
const CurrentFamilyAmbiguousErrorSchema = z.strictObject({
  code: z.enum(['CURRENT_FAMILY_AMBIGUOUS']),
  message: z.string(),
});
const CasePhaseConflictErrorSchema = z.strictObject({
  code: z.enum(['CASE_PHASE_CONFLICT']),
  message: z.string(),
});

export function buildOpenApiDocument() {
  const phoneContractComponentRefs = z.registry<{ id: string }>()
    .add(PhoneUseContractDto, { id: 'PhoneUseContractDto' })
    .add(PhoneUseContractCurrentVersionsResponse, { id: 'PhoneUseContractCurrentVersionsResponse' });
  const dataRequestComponentRefs = z.registry<{ id: string }>()
    .add(MeWithDataRequestReceiptsResponse, { id: 'MeWithDataRequestReceiptsResponse' })
    .add(PersonSummary, { id: 'PersonSummary' })
    .add(DataRequestReceiptItem, { id: 'DataRequestReceiptItem' });
  const schemas: Record<string, JsonSchema> = {
    MeWithDataRequestSourceChoicesResponse: toJsonSchema(MeWithDataRequestSourceChoicesResponse),
    OwnReturnHistoryResponse: toJsonSchema(OwnReturnHistoryResponse),
    OwnReturnHistoryDetail: toJsonSchema(OwnReturnHistoryDetail),
    CreateOwnReturnExport: toJsonSchema(CreateOwnReturnExport, undefined, 'input'),
    OwnReturnReceipt: toJsonSchema(OwnReturnReceipt),
    ConfirmedReturn: toJsonSchema(OwnReturnAttachment),
    CreateDataRequestBody: toJsonSchema(CreateDataRequestBody, undefined, 'input'),
    DataRequestReceiptItem: toJsonSchema(DataRequestReceiptItem),
    DataRequestReceipt: toJsonSchema(DataRequestReceipt),
    DataRequestDetails: toJsonSchema(DataRequestDetails),
    DataRequestProgress: toJsonSchema(DataRequestProgress),
    DataRequestProgressWithClaim: toJsonSchema(DataRequestProgressWithClaim),
    StaffDataRequestVerification: toJsonSchema(StaffDataRequestVerification),
    DataRequestDetailsWithClaim: toJsonSchema(DataRequestDetailsWithClaim),
    StaffDataRequestClaimReceipt: toJsonSchema(StaffDataRequestClaimReceipt),
    StaffDataRequestList: toJsonSchema(StaffDataRequestList),
    MeWithDataRequestReceiptsResponse: toJsonSchema(MeWithDataRequestReceiptsResponse, dataRequestComponentRefs),
    A4011FeedbackRequest: toJsonSchema(A4011FeedbackRequest, undefined, 'input'),
    A4011FeedbackView: toJsonSchema(A4011FeedbackView),
    A1001Response: toJsonSchema(A1001Response, undefined, 'input'),
    Assessment01002Answer: toJsonSchema(Assessment01002Answer, undefined, 'input'),
    Assessment01003Answer: toJsonSchema(Assessment01003Answer, undefined, 'input'),
    Error: toJsonSchema(ErrorSchema),
    ErrorResponse: toJsonSchema(ErrorSchema),
    AgeBand: toJsonSchema(AgeBand),
    WritableSource: toJsonSchema(WritableSource),
    ProfileAttribute: toJsonSchema(ProfileAttribute),
    ProvenanceValueInput: toJsonSchema(ProvenanceValueInput),
    ProfileValue: toJsonSchema(ProfileValue),
    ComplianceProfileSummary: toJsonSchema(ComplianceProfileSummary),
    PersonSummary: toJsonSchema(PersonSummary),
    LoginResponse: toJsonSchema(LoginResponse),
    MeResponse: toJsonSchema(MeResponse),
    CreatorInput: toJsonSchema(CreatorInput),
    CreateFamilyRequest: toJsonSchema(CreateFamilyRequest),
    FamilyResponse: toJsonSchema(FamilyResponse),
    CreateMemberRequest: toJsonSchema(CreateMemberRequest),
    UpdateMemberRequest: toJsonSchema(UpdateMemberRequest),
    MemberResponse: toJsonSchema(MemberResponse),
    CreateConsentRequestRequest: toJsonSchema(CreateConsentRequestRequest),
    ConsentRequestResponse: toJsonSchema(ConsentRequestResponse),
    GrantConsentRequest: toJsonSchema(GrantConsentRequest),
    ConsentRecord: toJsonSchema(ConsentRecord),
    ConsentAdministrationRecovery: toJsonSchema(ConsentAdministrationRecovery),
    ComplianceProfile: toJsonSchema(ComplianceProfile),
    Notice: toJsonSchema(Notice),
    ServiceEntryResponse: toJsonSchema(ServiceEntryResponse),
    CreateCaseRequest: toJsonSchema(CreateCaseRequest),
    CaseResponse: toJsonSchema(CaseResponse),
    CaseListResponse: toJsonSchema(CaseListResponse),
    CaseReturnSummaryResponse: toJsonSchema(CaseReturnSummaryResponse),
    CaseReturnCurrentAssessmentStartChoicesResponse: toJsonSchema(CaseReturnCurrentAssessmentStartChoicesResponse),
    CloseCaseRequest: toJsonSchema(CloseCaseRequest),
    CloseCaseReceipt: toJsonSchema(CloseCaseReceipt),
    CaregiverCaseClosure: toJsonSchema(CaregiverCaseClosure),
    CaseRecurrenceSourceReceipt: toJsonSchema(CaseRecurrenceSourceReceipt),
    CreateCaseRecurrenceRequest: toJsonSchema(CreateCaseRecurrenceRequest),
    CreateCaseRecurrenceReceipt: toJsonSchema(CreateCaseRecurrenceReceipt),
    CaseRecurrenceError: toJsonSchema(CaseRecurrenceError),
    CaseRecurrenceNotFound: toJsonSchema(CaseRecurrenceNotFound),
    CaseStatus: toJsonSchema(CaseStatus),
    CasePhase: toJsonSchema(CasePhase),
    CaseAccessDeniedError: toJsonSchema(CaseAccessDeniedErrorSchema),
    CaseNotFoundError: toJsonSchema(CaseNotFoundErrorSchema),
    CreateCaseMessageRequest: toJsonSchema(CreateCaseMessageRequest),
    CreateCaseMessageResponse: toJsonSchema(CreateCaseMessageResponse),
    DialogueRunReceiptResponse: toJsonSchema(DialogueRunReceiptResponse),
    CaseMessageResponse: toJsonSchema(CaseMessageResponse),
    InitialProblemStatementReceiptResponse: toJsonSchema(InitialProblemStatementReceiptResponse),
    FirstGoalBaselineReceipt: toJsonSchema(FirstGoalBaselineReceipt),
    A2001FirstAnswerUnavailableError: toJsonSchema(A2001FirstAnswerUnavailableError),
    InitialProblemStatementConflictError: toJsonSchema(InitialProblemStatementConflictError),
    SwitchPrimaryCaseRequest: toJsonSchema(SwitchPrimaryCaseRequest),
    SwitchPrimaryCaseResponse: toJsonSchema(SwitchPrimaryCaseResponse),
    UnauthenticatedError: toJsonSchema(UnauthenticatedError),
    ...Object.fromEntries(Object.entries(caregiverExecutionFeedbackSchemas).map(([name, schema]) => [name, toJsonSchema(schema)])),
    ...Object.fromEntries(Object.entries(caregiverReviewSchemas).map(([name, schema]) => [name, toJsonSchema(schema)])),
    IdempotencyPayloadMismatchError: toJsonSchema(IdempotencyPayloadMismatchError),
    ValidationError: toJsonSchema(ValidationError),
    InternalError: toJsonSchema(InternalError),
    CurrentFamilyNotFoundError: toJsonSchema(CurrentFamilyNotFoundErrorSchema),
    CurrentFamilyAmbiguousError: toJsonSchema(CurrentFamilyAmbiguousErrorSchema),
    CasePhaseConflictError: toJsonSchema(CasePhaseConflictErrorSchema),
    BindingBootstrapRequest: toJsonSchema(BindingBootstrapRequest),
    BindingCandidateDecisionRequest: toJsonSchema(BindingCandidateDecisionRequest),
    BindingConfirmerDecisionRequest: toJsonSchema(BindingConfirmerDecisionRequest),
    BindingBootstrapGenericResponse: toJsonSchema(BindingBootstrapGenericResponse),
    BindingBootstrapReusedResponse: toJsonSchema(BindingBootstrapReusedResponse),
    BindingBootstrapCommittedResponse: toJsonSchema(BindingBootstrapCommittedResponse),
    BindingCandidatePairingResponse: toJsonSchema(BindingCandidatePairingResponse),
    BindingGenericResponse: toJsonSchema(BindingGenericResponse),
    BindingStatusResponse: toJsonSchema(BindingStatusResponse),
    BindingSessionCommittedResponse: toJsonSchema(BindingSessionCommittedResponse),
    BindingPendingListResponse: toJsonSchema(BindingPendingListResponse),
    BindingConfirmerDecisionResponse: toJsonSchema(BindingConfirmerDecisionResponse),
    BindingNotFoundError: toJsonSchema(BindingNotFoundError),
    BindingContextInvalidError: toJsonSchema(BindingContextInvalidError),
    CaseParticipationState: toJsonSchema(CaseParticipationState),
    ParticipationNotice: toJsonSchema(ParticipationNotice),
    CreateParticipationInviteRequest: toJsonSchema(CreateParticipationInviteRequest),
    CreateParticipationInviteResponse: toJsonSchema(CreateParticipationInviteResponse),
    ParticipationInvitePublicView: toJsonSchema(ParticipationInvitePublicView),
    AcceptParticipationRequest: toJsonSchema(AcceptParticipationRequest),
    DeclineParticipationRequest: toJsonSchema(DeclineParticipationRequest),
    WithdrawParticipationRequest: toJsonSchema(WithdrawParticipationRequest),
    OwnActiveParticipationIdsResponse: toJsonSchema(OwnActiveParticipationIdsResponse),
    ParticipationResource: toJsonSchema(ParticipationResource),
    ParticipationStateConflictError: toJsonSchema(ParticipationStateConflictError),
    ParticipationAlreadyExistsError: toJsonSchema(ParticipationAlreadyExistsError),
    ParticipationTargetIneligibleError: toJsonSchema(ParticipationTargetIneligibleError),
    InvitationNotAvailableError: toJsonSchema(InvitationNotAvailableError),
    ParticipationNotFoundError: toJsonSchema(ParticipationNotFoundError),
    CreateParticipationResponseRequest: toJsonSchema(CreateParticipationResponseRequest),
    ParticipationResponseDto: toJsonSchema(ParticipationResponseDto),
    GoalResponsibilityParticipationRequest: toJsonSchema(GoalResponsibilityParticipationRequest),
    GoalResponsibilityParticipationReceipt: toJsonSchema(GoalResponsibilityParticipationReceipt),
    PhoneUseContractDto: toJsonSchema(PhoneUseContractDto),
    PhoneUseContractCurrentVersionsResponse: toJsonSchema(
      PhoneUseContractCurrentVersionsResponse, phoneContractComponentRefs,
    ),
    SavePhoneUseContractDraftRequest: toJsonSchema(SavePhoneUseContractDraftRequest),
    UpdatePhoneUseContractDraftRequest: toJsonSchema(UpdatePhoneUseContractDraftRequest),
    ConfirmPhoneUseContractRequest: toJsonSchema(ConfirmPhoneUseContractRequest),
    RevisePhoneUseContractRequest: toJsonSchema(RevisePhoneUseContractRequest),
    ReviewPhoneUseContractRequest: toJsonSchema(ReviewPhoneUseContractRequest),
    PhoneUseContractTemplateResponse: toJsonSchema(PhoneUseContractTemplateResponse),
    PhoneUseContractExamplesResponse: toJsonSchema(PhoneUseContractExamplesResponse),
    PhoneUseContractFaqResponse: toJsonSchema(PhoneUseContractFaqResponse),
    CreatePhoneUseRoleplayRequest: toJsonSchema(CreatePhoneUseRoleplayRequest),
    CreatePhoneUseRoleplayTurnRequest: toJsonSchema(CreatePhoneUseRoleplayTurnRequest),
    RatePhoneUseRoleplayRequest: toJsonSchema(RatePhoneUseRoleplayRequest),
    SelectPhoneUseRoleplayRequest: toJsonSchema(SelectPhoneUseRoleplayRequest),
    PhoneUseRoleplaySessionDto: toJsonSchema(PhoneUseRoleplaySessionDto),
    PhoneUseRoleplayTurnDto: toJsonSchema(PhoneUseRoleplayTurnDto),
    PhoneUseRoleplaySelectionResponse: toJsonSchema(PhoneUseRoleplaySelectionResponse),
    PhoneUseRoleplayHoldResponse: toJsonSchema(PhoneUseRoleplayHoldResponse),
    PhoneUseRoleplayEntryResponse:toJsonSchema(PhoneUseRoleplayEntryResponse),
    DigitalUseReviewEntryResponse:toJsonSchema(DigitalUseReviewEntryResponse),
    PhoneUseContractRuntimeError: toJsonSchema(PhoneUseContractRuntimeError),
  };

  const phoneContractVersionParam = {
    name: 'version',
    in: 'path',
    required: true,
    schema: { type: 'integer', format: 'int32' },
  };
  const phoneRoleplaySessionParam = {
    name: 'sessionId',
    in: 'path',
    required: true,
    schema: { type: 'string', format: 'uuid' },
  };
  const phoneContractErrors = {
    '401': refResponse('`UNAUTHENTICATED`', 'PhoneUseContractRuntimeError'),
    '403': refResponse(
      '`FORBIDDEN` / `NOT_FAMILY_MEMBER` / `NOT_FAMILY_MANAGER`',
      'PhoneUseContractRuntimeError'
    ),
    '404': refResponse(
      '`CASE_NOT_FOUND` / `PHONE_USE_CONTRACT_NOT_FOUND`',
      'PhoneUseContractRuntimeError'
    ),
    '409': refResponse(
      'Concurrency, contract state or idempotency conflict',
      'PhoneUseContractRuntimeError'
    ),
    '422': refResponse(
      '`VALIDATION_ERROR` / contract payload invalid',
      'PhoneUseContractRuntimeError'
    ),
    '500': refResponse('`INTERNAL_ERROR`', 'PhoneUseContractRuntimeError'),
  };

  const referralIdParam = { name: 'referralId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } };
  const referralErrors = {
    '401': jsonResponse('Unauthenticated', toJsonSchema(UnauthenticatedError)),
    '403': jsonResponse('Forbidden', toJsonSchema(ErrorSchema)),
    '404': jsonResponse('Not found', toJsonSchema(ErrorSchema)),
    '422': jsonResponse('Invalid request or evidence', toJsonSchema(ErrorSchema)),
    '500': jsonResponse('Internal error', toJsonSchema(InternalError)),
    '503': jsonResponse('Required source or authority unavailable', toJsonSchema(ErrorSchema)),
  };
  const referralPath = '/api/v1/cases/{id}/referrals';
  const referralMutation = (operationId: string, body: z.ZodType, create = false) => ({
    tags: ['case'],
    operationId,
    security: [{ bearerAuth: [] }],
    parameters: [
      paramRef('CaseId'),
      ...(!create ? [referralIdParam] : []),
      paramRef('IdempotencyKey'),
      {
        name: 'If-Match', in: 'header', required: true,
        schema: { type: 'string', pattern: create ? '^"case-v[1-9][0-9]{0,9}"$' : '^"referral-v[1-9][0-9]{0,9}"$' },
      },
    ],
    requestBody: jsonBody(toJsonSchema(body, undefined, 'input')),
    responses: {
      ...referralErrors,
      [create ? '201' : '200']: jsonResponse('Referral receipt', toJsonSchema(ReferralReceiptResponse)),
      '409': jsonResponse('State, version, resource or idempotency conflict', toJsonSchema(ErrorSchema)),
    },
  });
  const paths: Record<string, unknown> = {
    [referralPath]: {
      get: {
        tags: ['case'],
        operationId: 'listCaseReferrals',
        security: [{ bearerAuth: [] }],
        parameters: [paramRef('CaseId')],
        responses: { ...referralErrors, '200': jsonResponse('Lawfully readable Referrals', toJsonSchema(ReferralListResponse)) },
      },
      post: referralMutation('createReferral', CreateReferralRequest, true),
    },
    [`${referralPath}/{referralId}/accept`]: { post: referralMutation('acceptReferral', ReferralCommandRequest) },
    [`${referralPath}/{referralId}/decline`]: { post: referralMutation('declineReferral', ReferralCommandRequest) },
    '/api/v1/staff/cases/{id}/referrals': {
      get: {
        tags: ['case'],
        operationId: 'listStaffCaseReferrals',
        security: [{ bearerAuth: [] }],
        parameters: [paramRef('CaseId'), {
          name: 'view', in: 'query', required: false,
          schema: toJsonSchema(StaffReferralViewQuery.shape.view.unwrap()),
        }],
        responses: {
          '200': jsonResponse('Assigned Staff Referral work items', toJsonSchema(StaffReferralReadResponse)),
          '401': referralErrors['401'],
          '404': referralErrors['404'],
          '422': referralErrors['422'],
          '500': referralErrors['500'],
          '503': referralErrors['503'],
        },
      },
    },
    '/api/v1/staff/cases/{id}/referrals/{referralId}/contacted': {
      post: referralMutation('recordReferralContacted', StaffReferralContactedRequest),
    },
    '/api/v1/staff/cases/{id}/referrals/{referralId}/connected': {
      post: referralMutation('recordReferralConnected', StaffReferralConnectedRequest),
    },
    '/api/v1/staff/cases/{id}/referrals/{referralId}/unreachable': {
      post: referralMutation('markReferralUnreachable', StaffReferralUnreachableRequest),
    },
    '/api/v1/service-entry': {
      get: {
        tags: ['service'],
        operationId: 'getServiceEntry',
        responses: {
          '200': refResponse('服务范围、AI 声明与当前不可用状态', 'ServiceEntryResponse'),
          '500': errorResponse('`INTERNAL_ERROR`'),
        },
      },
    },
    '/api/v1/auth/wechat': {
      post: {
        tags: ['auth'],
        operationId: 'loginWithWechat',
        requestBody: jsonBody(
          toJsonSchema(z.strictObject({ code: z.string().min(1).max(512) }))
        ),
        responses: {
          '200': refResponse('登录成功', 'LoginResponse'),
          '401': errorResponse('`UNAUTHENTICATED` / `WECHAT_AUTH_FAILED`'),
          '422': errorResponse('`VALIDATION_ERROR`'),
          '500': errorResponse('`INTERNAL_ERROR`'),
          '503': errorResponse('`DEPENDENCY_UNAVAILABLE`'),
        },
      },
    },
    '/api/v1/auth/logout': {
      post: {
        tags: ['auth'],
        operationId: 'logout',
        security: [{ bearerAuth: [] }],
        responses: {
          '204': { description: '已登出' },
          '401': errorResponse('`UNAUTHENTICATED`'),
        },
      },
    },
    '/api/v1/me': {
      get: {
        tags: ['identity'],
        operationId: 'getMe',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'scopeKind', in: 'query', required: false, description: 'Only for DATA_REQUEST_RECEIPTS; absent selects the existing deletion receipts.', schema: toJsonSchema(OwnReturnReceiptScope) },
          { name: 'view', in: 'query', required: false, schema: toJsonSchema(z.union([DataRequestView, DataRequestSourceChoiceView])) },
          { name: 'caseId', in: 'query', required: false, schema: toJsonSchema(DataRequestId) },
          { name: 'cursor', in: 'query', required: false, schema: toJsonSchema(DataRequestCursorQuery) },
        ],
        responses: {
          '200': dataRightsResponse(jsonResponse('当前身份及按需回执', {
            anyOf: [
              ref('MeResponse'), ref('MeWithDataRequestReceiptsResponse'), ref('MeWithDataRequestSourceChoicesResponse'), ref('OwnReturnHistoryResponse'),
            ],
          }), false),
          '401': dataRightsResponse(errorResponse('`UNAUTHENTICATED`'), false),
          '403': dataRightsError(),
          '404': dataRightsError(),
          '409': dataRightsError(),
          '422': dataRightsError(),
          '500': dataRightsError(false),
        },
      },
    },
    '/api/v1/data-requests': {
      post: {
        operationId: 'createDataRequest',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'Idempotency-Key', in: 'header', required: true, schema: toJsonSchema(DataRequestKey) }],
        requestBody: { required: true, content: { 'application/json': { schema: {
          oneOf: [ref('CreateDataRequestBody'), ref('CreateOwnReturnExport')],
        } } } },
        responses: {
          '200': dataRightsResponse(jsonResponse('Existing receipt', { oneOf: [ref('DataRequestReceipt'), ref('OwnReturnReceipt')] })),
          '201': dataRightsResponse(jsonResponse('Recorded intake receipt', { oneOf: [ref('DataRequestReceipt'), ref('OwnReturnReceipt')] })),
          '401': dataRightsError(),
          '403': dataRightsError(),
          '404': dataRightsError(),
          '409': dataRightsError(),
          '422': dataRightsError(),
          '503': dataRightsError(),
          '500': dataRightsError(),
        },
      },
    },
    '/api/v1/data-requests/{id}/download': {
      get: {
        operationId: 'downloadDataRequest',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: toJsonSchema(DataRequestId) }],
        responses: {
          '200': { ...refResponse('Original JSON attachment', 'ConfirmedReturn'), headers: {
            'Cache-Control': { required: true, schema: toJsonSchema(DataRequestCacheControl) },
            'Content-Disposition': { required: true, schema: toJsonSchema(z.literal(OwnReturnDisposition)) },
          } },
          '401': dataRightsError(),
          '403': dataRightsError(),
          '404': dataRightsError(),
          '422': dataRightsError(),
          '500': dataRightsError(),
        },
      },
    },
    '/api/v1/data-requests/{id}': {
      get: {
        operationId: 'getDataRequest',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: toJsonSchema(DataRequestId) },
          { name: 'scopeKind', in: 'query', required: false, description: 'Mutually exclusive with view. Omit for existing deletion details.', schema: toJsonSchema(OwnReturnReceiptScope) },
          { name: 'view', in: 'query', required: false, schema: toJsonSchema(DataRequestClaimDetailQuery.shape.view) },
        ],
        responses: {
          '200': dataRightsResponse(jsonResponse('Current recorded progress', {
            anyOf: [ref('DataRequestDetails'), ref('DataRequestDetailsWithClaim'), ref('DataRequestProgress'), ref('DataRequestProgressWithClaim'), ref('OwnReturnHistoryDetail')],
          })),
          '401': dataRightsError(),
          '403': dataRightsError(),
          '404': dataRightsError(),
          '422': dataRightsError(),
          '500': dataRightsError(),
          '503': dataRightsResponse(refResponse('Temporary source contention when checking an original export receipt', 'ErrorResponse')),
        },
      },
    },
    '/api/v1/staff/cases/{caseId}/data-requests': {
      get: {
        operationId: 'listStaffCaseDataRequests',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'caseId', in: 'path', required: true, schema: toJsonSchema(DataRequestId) },
          { name: 'cursor', in: 'query', required: false, schema: toJsonSchema(DataRequestCursorQuery) },
          { name: 'view', in: 'query', required: false, schema: toJsonSchema(StaffDataRequestListQuery.shape.view.unwrap()) },
        ],
        responses: {
          '200': dataRightsResponse(jsonResponse('Pending scope review or verified processing requests', toJsonSchema(StaffWorkLists))),
          '401': dataRightsError(), '404': dataRightsError(), '422': dataRightsError(),
          '503': dataRightsError(), '500': dataRightsError(),
        },
      },
    },
    '/api/v1/staff/cases/{caseId}/data-requests/{requestId}/claim': {
      post: {
        operationId: 'claimStaffDataRequestScopeReview',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'caseId', in: 'path', required: true, schema: toJsonSchema(DataRequestId) },
          { name: 'requestId', in: 'path', required: true, schema: toJsonSchema(DataRequestId) },
          { name: 'Idempotency-Key', in: 'header', required: true, schema: toJsonSchema(DataRequestKey) },
        ],
        requestBody: jsonBody(toJsonSchema(StaffDataRequestClaimBody, undefined, 'input')),
        responses: {
          '200': dataRightsResponse(jsonResponse('Recorded scope review claim', toJsonSchema(StaffDataRequestClaimReceipt))),
          '401': dataRightsError(), '404': dataRightsError(), '409': dataRightsError(), '422': dataRightsError(),
          '503': dataRightsError(), '500': dataRightsError(),
        },
      },
    },
    '/api/v1/staff/cases/{caseId}/data-requests/{requestId}/verify-scope': {
      get: {
        operationId: 'getStaffDataRequestScopeVerificationReceipt',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'caseId', in: 'path', required: true, schema: toJsonSchema(DataRequestId) },
          { name: 'requestId', in: 'path', required: true, schema: toJsonSchema(DataRequestId) },
          { name: 'Idempotency-Key', in: 'header', required: true, schema: toJsonSchema(DataRequestKey) },
        ],
        responses: {
          '200': dataRightsResponse(jsonResponse('Original settled verification receipt', toJsonSchema(StaffDataRequestVerification))),
          '401': dataRightsError(), '404': dataRightsError(), '422': dataRightsError(),
          '503': dataRightsError(), '500': dataRightsError(),
        },
      },
      post: {
        operationId: 'verifyStaffDataRequestScope',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'caseId', in: 'path', required: true, schema: toJsonSchema(DataRequestId) },
          { name: 'requestId', in: 'path', required: true, schema: toJsonSchema(DataRequestId) },
          { name: 'Idempotency-Key', in: 'header', required: true, schema: toJsonSchema(DataRequestKey) },
        ],
        requestBody: jsonBody(toJsonSchema(StaffDataRequestClaimBody, undefined, 'input')),
        responses: {
          '200': dataRightsResponse(jsonResponse('Verified scope and online deadline', toJsonSchema(StaffDataRequestVerification))),
          '401': dataRightsError(), '404': dataRightsError(), '409': dataRightsError(), '422': dataRightsError(),
          '503': dataRightsError(), '500': dataRightsError(),
        },
      },
    },
    '/api/v1/staff/professional-knowledge/candidates': {
      get: {
        tags: ['staff'], operationId: 'listStaffProfessionalKnowledgeCandidates', security: [{ bearerAuth: [] }],
        parameters: [{ name: 'after', in: 'query', required: false,
          schema: toJsonSchema(professionalCandidateQuery.shape.after.unwrap()) }],
        responses: {
          '200': noStoreStaffCandidateResponse(jsonResponse('Professional candidate metadata; review eligibility not assessed', toJsonSchema(professionalCandidateList))),
          '401': noStoreStaffCandidateResponse(refResponse('Authentication required', 'UnauthenticatedError')),
          '403': noStoreStaffCandidateResponse(refResponse('Forbidden', 'Error')),
          '422': noStoreStaffCandidateResponse(refResponse('Invalid query', 'Error')),
          '500': noStoreStaffCandidateResponse(refResponse('Internal error', 'InternalError')),
        },
      },
    },
    '/api/v1/staff/professional-knowledge/released-versions': {
      get: {
        tags: ['staff'], operationId: 'listStaffProfessionalKnowledgeReleasedVersions', security: [{ bearerAuth: [] }],
        parameters: [{ name: 'after', in: 'query', required: false,
          schema: toJsonSchema(professionalCandidateQuery.shape.after.unwrap()) }],
        responses: {
          '200': noStoreStaffCandidateResponse(jsonResponse('Previously released version metadata; review eligibility not assessed', toJsonSchema(professionalReleasedVersionList))),
          '401': noStoreStaffCandidateResponse(refResponse('Authentication required', 'UnauthenticatedError')),
          '403': noStoreStaffCandidateResponse(refResponse('Forbidden', 'Error')),
          '422': noStoreStaffCandidateResponse(refResponse('Invalid query', 'Error')),
          '500': noStoreStaffCandidateResponse(refResponse('Internal error', 'InternalError')),
        },
      },
    },
    '/api/v1/staff/me': {
      get: {
        tags: ['staff'],
        operationId: 'getStaffMe',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': jsonResponse('Current effective Staff assignments', toJsonSchema(staffMeResponse)),
          '401': refResponse('Authentication required', 'UnauthenticatedError'),
          '500': refResponse('Internal error', 'InternalError'),
        },
      },
    },
    '/api/v1/staff/cases/{caseId}/safety/current-hold': {
      get: {
        tags: ['staff'], operationId: 'getStaffCaseCurrentHold', security: [{ bearerAuth: [] }],
        parameters: [{ name: 'caseId', in: 'path', required: true, schema: toJsonSchema(staffCurrentHoldParams.shape.caseId) }],
        responses: {
          '200': noStoreStaffCandidateResponse(jsonResponse('Current registered Safety Hold administrative receipt', toJsonSchema(staffCurrentHoldResponse))),
          '400': noStoreStaffCandidateResponse(refResponse('Invalid request', 'Error')),
          '401': noStoreStaffCandidateResponse(refResponse('Authentication required', 'UnauthenticatedError')),
          '403': noStoreStaffCandidateResponse(refResponse('Forbidden', 'Error')),
          '422': noStoreStaffCandidateResponse(refResponse('Invalid query or body', 'Error')),
          '500': noStoreStaffCandidateResponse(refResponse('Internal error', 'InternalError')),
          '503': noStoreStaffCandidateResponse(refResponse('Current hold receipt unavailable', 'Error')),
        },
      },
    },
    '/api/v1/staff/capability-grants/targets': {
      get: {
        tags: ['staff'], operationId: 'listStaffCapabilityGrantTargets', security: [{ bearerAuth: [] }],
        responses: {
          '200': noStoreStaffCandidateResponse(jsonResponse('Current eligible deployment-confirmed authority targets', toJsonSchema(staffTargetSelectionResponse))),
          '400': noStoreStaffCandidateResponse(refResponse('Invalid request', 'Error')),
          '401': noStoreStaffCandidateResponse(refResponse('Authentication required', 'UnauthenticatedError')),
          '403': noStoreStaffCandidateResponse(refResponse('Forbidden', 'Error')),
          '422': noStoreStaffCandidateResponse(refResponse('Invalid query or body', 'Error')),
          '500': noStoreStaffCandidateResponse(refResponse('Internal error', 'InternalError')),
          '503': noStoreStaffCandidateResponse(refResponse('Deployment authority unavailable', 'Error')),
        },
      },
    },
    '/api/v1/staff/capability-grants': {
      post: {
        tags: ['staff'],
        operationId: 'grantStaffCapability',
        security: [{ bearerAuth: [] }],
        parameters: [idempotencyKeyParam],
        requestBody: jsonBody(toJsonSchema(staffGrantRequest)),
        responses: {
          '200': jsonResponse('Staff authority granted or replayed', toJsonSchema(staffMutationResponse)),
          '401': refResponse('Authentication required', 'UnauthenticatedError'),
          '403': errorResponse('Staff authority denied'),
          '409': errorResponse('Overlapping grant or idempotency conflict'),
          '422': errorResponse('Invalid grant or idempotency key'),
          '500': refResponse('Internal error', 'InternalError'),
        },
      },
    },
    '/api/v1/staff/capability-grants/{grantId}/revoke': {
      post: {
        tags: ['staff'],
        operationId: 'revokeStaffCapability',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'grantId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          idempotencyKeyParam,
        ],
        responses: {
          '200': jsonResponse('Staff authority revoked or replayed', toJsonSchema(staffMutationResponse)),
          '401': refResponse('Authentication required', 'UnauthenticatedError'),
          '403': errorResponse('Staff authority denied'),
          '404': errorResponse('Staff assignment not found'),
          '409': errorResponse('Idempotency conflict'),
          '422': errorResponse('Invalid assignment, request body or idempotency key'),
          '500': refResponse('Internal error', 'InternalError'),
        },
      },
    },
    '/api/v1/families': {
      post: {
        tags: ['family'],
        operationId: 'createFamily',
        security: [{ bearerAuth: [] }],
        parameters: [idempotencyKeyParam],
        requestBody: refBody('CreateFamilyRequest'),
        responses: {
          '201': refResponse('家庭已建立', 'FamilyResponse'),
          '401': errorResponse('`UNAUTHENTICATED`'),
          '403': errorResponse('`FORBIDDEN`'),
          '409': errorResponse('`FAMILY_ALREADY_OWNED` / `IDEMPOTENCY_PAYLOAD_MISMATCH`'),
          '422': errorResponse('`VALIDATION_ERROR`'),
        },
      },
    },
    '/api/v1/families/current': {
      get: {
        tags: ['family'],
        operationId: 'getCurrentFamily',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': refResponse('当前家庭', 'FamilyResponse'),
          '401': errorResponse('`UNAUTHENTICATED`'),
          '403': errorResponse('`FORBIDDEN`'),
          '404': errorResponse('`CURRENT_FAMILY_NOT_FOUND`'),
          '409': errorResponse('`CURRENT_FAMILY_AMBIGUOUS`'),
        },
      },
    },
    '/api/v1/families/{id}/members': {
      post: {
        tags: ['family'],
        operationId: 'createMember',
        security: [{ bearerAuth: [] }],
        parameters: [familyIdPath, idempotencyKeyParam],
        requestBody: refBody('CreateMemberRequest'),
        responses: {
          '201': refResponse('成员已建立', 'MemberResponse'),
          '401': errorResponse('`UNAUTHENTICATED`'),
          '403': errorResponse('`FORBIDDEN`'),
          '409': errorResponse('`MEMBER_ALREADY_EXISTS` / `GUARDIAN_CONSENT_ALREADY_BOUND` / `IDEMPOTENCY_PAYLOAD_MISMATCH`'),
          '422': errorResponse('`VALIDATION_ERROR`'),
        },
      },
    },
    '/api/v1/families/{id}/own-observed-member-names': {
  "get": {
    "tags": [
      "family"
    ],
    "operationId": "getOwnObservedMemberNames",
    "security": [
      {
        "bearerAuth": []
      }
    ],
    "parameters": [
      {"name": "view", "in": "query", "required": false, "schema": {"type": "string", "enum": ["OWN_CREATED_UNNAMED"]}},
      {
        "$ref": "#/components/parameters/FamilyIdPath"
      },
      {
        "name": "after",
        "in": "query",
        "required": false,
        "schema": {
          "type": "string",
          "format": "uuid"
        }
      }
    ],
    "responses": {
      "200": {
        "description": "Current own confirmed observations only",
        "headers": {
          "Cache-Control": {
            "required": true,
            "schema": {
              "type": "string",
              "const": "private, no-store"
            }
          }
        },
        "content": {
          "application/json": {
            "schema": {
              "oneOf": [
                  {"type": "object", "additionalProperties": false, "properties": {"state": {"type": "string", "const": "OWN_CREATED_UNNAMED"}, "items": {"type": "array", "minItems": 1, "maxItems": 20, "items": {"type": "object", "additionalProperties": false, "properties": {"personId": {"type": "string", "format": "uuid"}, "creationRef": {"type": "string", "format": "uuid"}, "createdAt": {"type": "string", "format": "date-time"}, "ageBand": {"type": "string", "const": "MINOR_14_17"}}, "required": ["personId", "creationRef", "createdAt", "ageBand"]}}, "nextAfter": {"anyOf": [{"type": "string", "format": "uuid"}, {"type": "null"}]}}, "required": ["state", "items", "nextAfter"]},
                {
                  "type": "object",
                  "additionalProperties": false,
                  "properties": {
                    "state": {
                      "type": "string",
                      "const": "AVAILABLE"
                    },
                    "items": {
                      "type": "array",
                      "minItems": 1,
                      "maxItems": 20,
                      "items": {
                        "type": "object",
                        "additionalProperties": false,
                        "properties": {
                          "personId": {
                            "type": "string",
                            "format": "uuid"
                          },
                          "valueId": {
                            "type": "string",
                            "format": "uuid"
                          },
                          "displayName": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 120
                          },
                          "source": {
                            "type": "string",
                            "const": "GUARDIAN_OBSERVATION"
                          },
                          "recordedAt": {
                            "type": "string",
                            "format": "date-time"
                          }
                        },
                        "required": [
                          "personId",
                          "valueId",
                          "displayName",
                          "source",
                          "recordedAt"
                        ]
                      }
                    },
                    "nextAfter": {
                      "anyOf": [
                        {
                          "type": "string",
                          "format": "uuid"
                        },
                        {
                          "type": "null"
                        }
                      ]
                    }
                  },
                  "required": [
                    "state",
                    "items",
                    "nextAfter"
                  ]
                },
                {
                  "type": "object",
                  "additionalProperties": false,
                  "properties": {
                    "state": {
                      "type": "string",
                      "const": "UNAVAILABLE"
                    }
                  },
                  "required": [
                    "state"
                  ]
                }
              ]
            }
          }
        }
      },
      "401": {
        "description": "Unauthenticated",
        "headers": {
          "Cache-Control": {
            "required": true,
            "schema": {
              "type": "string",
              "const": "private, no-store"
            }
          }
        },
        "content": {
          "application/json": {
            "schema": {
              "$ref": "#/components/schemas/Error"
            }
          }
        }
      },
      "403": {
        "description": "Forbidden",
        "headers": {
          "Cache-Control": {
            "required": true,
            "schema": {
              "type": "string",
              "const": "private, no-store"
            }
          }
        },
        "content": {
          "application/json": {
            "schema": {
              "$ref": "#/components/schemas/Error"
            }
          }
        }
      },
      "422": {
        "description": "Invalid input",
        "headers": {
          "Cache-Control": {
            "required": true,
            "schema": {
              "type": "string",
              "const": "private, no-store"
            }
          }
        },
        "content": {
          "application/json": {
            "schema": {
              "$ref": "#/components/schemas/Error"
            }
          }
        }
      },
      "503": {
        "description": "Temporarily unavailable",
        "headers": {
          "Cache-Control": {
            "required": true,
            "schema": {
              "type": "string",
              "const": "private, no-store"
            }
          }
        },
        "content": {
          "application/json": {
            "schema": {
              "$ref": "#/components/schemas/Error"
            }
          }
        }
      }
    }
  }
},
    '/api/v1/families/{id}/members/{personId}': {
      patch: {
        tags: ['family'],
        operationId: 'updateMemberProfile',
        security: [{ bearerAuth: [] }],
        parameters: [familyIdPath, personIdPath, idempotencyKeyParam, {"name": "If-Match", "in": "header", "required": false, "description": "Cold recovery: exactly one strong tag and only one DISPLAY_NAME/GUARDIAN_OBSERVATION value. No other value fields. Without the header the original warm command is unchanged.", "schema": {"type": "string", "pattern": "^\"(ppv|created)-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\"$"}}],
        requestBody: refBody('UpdateMemberRequest'),
        responses: {
          '200': refResponse('已更新', 'MemberResponse'),
          '204': {"description": "Exact own observation replaced or verified same-key result; empty body", "headers": {"Cache-Control": {"required": true, "schema": {"type": "string", "const": "private, no-store"}}}},
          '503': {"description": "Temporarily unavailable", "headers": {"Cache-Control": {"required": true, "schema": {"type": "string", "const": "private, no-store"}}}, "content": {"application/json": {"schema": {"$ref": "#/components/schemas/Error"}}}},
          '401': errorResponse('`UNAUTHENTICATED`'),
          '403': errorResponse('`FORBIDDEN`'),
          '409': errorResponse('`IDEMPOTENCY_PAYLOAD_MISMATCH`'),
          '422': errorResponse('`VALIDATION_ERROR`'),
        },
      },
    },
    '/api/v1/consents': {
      post: {
        tags: ['consent'], operationId: 'chooseA2001ModelProcessing',
        security: [{ bearerAuth: [] }], parameters: [idempotencyKeyParam],
        requestBody: { required: true, content: { 'application/json': {
          schema: toJsonSchema(ModelConsentChoice, undefined, 'input'),
        } } },
        responses: {
          '201': jsonResponse('本人授权或拒绝事实，不表示当前有效性', toJsonSchema(ModelConsentReceipt)),
          '400': errorResponse('VALIDATION_ERROR'), '401': errorResponse('UNAUTHENTICATED'),
          '404': errorResponse('CONSENT_NOT_FOUND'), '409': errorResponse('MODEL_CONSENT_STALE / IDEMPOTENCY_PAYLOAD_MISMATCH'),
          '422': errorResponse('VALIDATION_ERROR'), '500': errorResponse('INTERNAL_ERROR'),
        },
      },
      get: {
        description: '无参数读取监护记录。模型用途须同时指定 purpose 和 caseId。省略 view 和 decisionId 读取当前题位。view=OWN_A2001_DECISIONS 仅发现本人本案历史，和 decisionId 互斥。明选后按 decisionId 精读。拒绝额外或重复参数。',
        parameters: [
          { name: 'purpose', in: 'query', schema: { type: 'string', enum: ['A2001_MODEL_PROCESSING'] } },
          { name: 'caseId', in: 'query', schema: { type: 'string', format: 'uuid' } },
          { name: 'decisionId', in: 'query', schema: { type: 'string', format: 'uuid' } },
          { name: 'view', in: 'query', schema: { type: 'string', enum: ['OWN_A2001_DECISIONS'] } },
        ],
        tags: ['consent'],
        operationId: 'listConsents',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': jsonResponse('同意记录', { oneOf: [{
            type: 'object',
            required: ['items', 'consentAdministrationRecovery'],
            properties: {
              items: { type: 'array', items: ref('ConsentRecord') },
              consentAdministrationRecovery: ref('ConsentAdministrationRecovery'),
            },
          }, toJsonSchema(ModelConsentView), toJsonSchema(OwnModelDecisions)] }),
          '400': errorResponse('VALIDATION_ERROR'),
          '404': errorResponse('CONSENT_NOT_FOUND'),
          '401': errorResponse('`UNAUTHENTICATED`'),
          '403': errorResponse('`FORBIDDEN`'),
          '409': errorResponse('`CURRENT_FAMILY_AMBIGUOUS / MODEL_CONSENT_STALE`'),
          '500': errorResponse('`INTERNAL_ERROR`'),
        },
      },
    },
    '/api/v1/consents/{id}/revoke': {
      post: {
        tags: ['consent'],
        operationId: 'revokeConsent',
        security: [{ bearerAuth: [] }],
        parameters: [consentIdPath, idempotencyKeyParam],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: { oneOf: [{
                type: 'object',
                additionalProperties: false,
                properties: { reason: { type: 'string', maxLength: 200 } },
              }, toJsonSchema(ModelConsentWithdrawal, undefined, 'input')] },
            },
          },
        },
        responses: {
          '200': jsonResponse('已撤回', { oneOf: [ref('ConsentRecord'), toJsonSchema(ModelConsentReceipt)] }),
          '400': errorResponse('VALIDATION_ERROR'),
          '404': errorResponse('CONSENT_NOT_FOUND'),
          '401': errorResponse('`UNAUTHENTICATED`'),
          '403': errorResponse('`FORBIDDEN`'),
          '409': errorResponse('`CURRENT_FAMILY_AMBIGUOUS / MODEL_CONSENT_STALE / IDEMPOTENCY_PAYLOAD_MISMATCH`'),
          '422': errorResponse('`VALIDATION_ERROR`'),
        },
      },
    },
    '/api/v1/compliance/profile': {
      get: {
        tags: ['compliance'],
        operationId: 'getOwnComplianceProfile',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': refResponse('自己的 profile', 'ComplianceProfile'),
          '401': errorResponse('`UNAUTHENTICATED`'),
          '403': errorResponse('`FORBIDDEN`'),
        },
      },
    },
    '/api/v1/compliance/notices': {
      get: {
        tags: ['compliance'],
        operationId: 'listComplianceNotices',
        responses: {
          '200': jsonResponse('告知目录', {
            type: 'object',
            required: ['notices'],
            properties: { notices: { type: 'array', items: ref('Notice') } },
          }),
          '500': errorResponse('`INTERNAL_ERROR`'),
        },
      },
    },
    '/api/v1/compliance/guardian-consents/requests': {
      post: {
        tags: ['consent'],
        operationId: 'createGuardianConsentRequest',
        security: [{ bearerAuth: [] }],
        parameters: [idempotencyKeyParam],
        requestBody: refBody('CreateConsentRequestRequest'),
        responses: {
          '201': refResponse('onboarding 已发起', 'ConsentRequestResponse'),
          '401': errorResponse('`UNAUTHENTICATED`'),
          '403': errorResponse('`FORBIDDEN`'),
          '404': errorResponse('`CURRENT_FAMILY_NOT_FOUND`'),
          '409': errorResponse('`CURRENT_FAMILY_AMBIGUOUS`'),
          '422': errorResponse('`VALIDATION_ERROR`'),
        },
      },
    },
    '/api/v1/compliance/guardian-consents': {
      post: {
        tags: ['consent'],
        operationId: 'grantGuardianConsent',
        security: [{ bearerAuth: [] }],
        parameters: [idempotencyKeyParam],
        requestBody: refBody('GrantConsentRequest'),
        responses: {
          '201': refResponse('同意已成立', 'ConsentRecord'),
          '401': errorResponse('`UNAUTHENTICATED`'),
          '403': errorResponse('`FORBIDDEN`'),
          '409': errorResponse('`CURRENT_FAMILY_AMBIGUOUS`'),
          '422': errorResponse('`VALIDATION_ERROR`'),
        },
      },
    },
    '/api/v1/cases': {
      post: {
        tags: ['case'],
        operationId: 'createCase',
        security: [{ bearerAuth: [] }],
        parameters: [paramRef('IdempotencyKeyHeader')],
        requestBody: refBody('CreateCaseRequest'),
        responses: {
          '200': refResponse('普通开始承接获准读取的当前主案', 'CaseResponse'),
          '201': refResponse('Case 已创建（或幂等重放原结果）', 'CaseResponse'),
          '401': errorResponse('`UNAUTHENTICATED`'),
          '403': refResponse('`CASE_ACCESS_DENIED`', 'CaseAccessDeniedError'),
          '404': refResponse('`CURRENT_FAMILY_NOT_FOUND`', 'CurrentFamilyNotFoundError'),
          '409': errorResponse(
            '`CURRENT_FAMILY_AMBIGUOUS` / `IDEMPOTENCY_PAYLOAD_MISMATCH` / `CASE_START_RECHECK_REQUIRED`（普通开始的历史主案已变更，请重新查询）'
          ),
          '422': errorResponse('`VALIDATION_ERROR`'),
          '500': errorResponse('`INTERNAL_ERROR`'),
        },
      },
      get: {
        tags: ['case'],
        operationId: 'listCases',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': refResponse('当前家庭的 Case 集合（可能为空）', 'CaseListResponse'),
          '401': errorResponse('`UNAUTHENTICATED`'),
          '403': refResponse('`CASE_ACCESS_DENIED`', 'CaseAccessDeniedError'),
          '404': refResponse('`CURRENT_FAMILY_NOT_FOUND`', 'CurrentFamilyNotFoundError'),
          '409': errorResponse('`CURRENT_FAMILY_AMBIGUOUS`'),
          '500': errorResponse('`INTERNAL_ERROR`'),
        },
      },
    },
    '/api/v1/cases/{id}/closure': {
      get: {
        tags: ['case'],
        operationId: 'getCaregiverCaseClosure',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          '200': {
            ...refResponse("The authenticated caregiver's own recorded withdrawal", 'CaregiverCaseClosure'),
            headers: { 'Cache-Control': { schema: { type: 'string', const: 'private, no-store' } } },
          },
          '401': refResponse('Invalid session', 'UnauthenticatedError'),
          '404': refResponse('No disclosable withdrawal record for this Case', 'CaseNotFoundError'),
          '500': refResponse('An internal error occurred', 'InternalError'),
        },
      },
    },
    '/api/v1/cases/{id}/close': {
      post: {
        tags: ['case'],
        operationId: 'closeCase',
        security: [{ bearerAuth: [] }],
        parameters: [paramRef('CaseId'), paramRef('IfMatchCaseVersionHeader'), paramRef('IdempotencyKeyHeader')],
        requestBody: refBody('CloseCaseRequest'),
        responses: {
          '200': { ...refResponse('Case closed by the current caregiver', 'CloseCaseReceipt'), headers: feedbackSuccessHeaders },
          '401': errorResponse('`UNAUTHENTICATED`'),
          '404': refResponse('`CASE_NOT_FOUND`', 'CaseNotFoundError'),
          '409': errorResponse('Current Case, version, Safety or idempotency conflict'),
          '422': errorResponse('`VALIDATION_ERROR`'),
          '500': errorResponse('`INTERNAL_ERROR`'),
        },
      },
    },
    '/api/v1/cases/{id}/recurrences': {
      get: {
        tags: ['case'],
        operationId: 'getOwnCaseRecurrenceSource',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'view', in: 'query', required: true, schema: { type: 'string', const: 'SOURCE' } },
        ],
        responses: {
          '200': recurrenceResponse('仅本人有权查看的直接上一轮。', 'CaseRecurrenceSourceReceipt'),
          '401': recurrenceResponse('UNAUTHENTICATED'),
          '404': recurrenceResponse('CASE_NOT_FOUND', 'CaseRecurrenceNotFound'),
          '409': recurrenceResponse('CURRENT_FAMILY_AMBIGUOUS'),
          '422': recurrenceResponse('VALIDATION_ERROR'),
          '500': recurrenceResponse('Transaction, storage or authority verification failure.'),
          '503': recurrenceResponse('Required dependency unavailable.'),
        },
      },
      post: {
        tags: ['case'],
        operationId: 'createCaseRecurrence',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'If-Match', in: 'header', required: true, schema: { type: 'string', pattern: '^"case-v[1-9][0-9]{0,9}"$' } },
          { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', minLength: 8, maxLength: 128 } },
        ],
        requestBody: refBody('CreateCaseRecurrenceRequest'),
        responses: {
          '201': recurrenceResponse('已关联新案，或当前授权下取回同一历史回执。', 'CreateCaseRecurrenceReceipt'),
          '401': recurrenceResponse('UNAUTHENTICATED'),
          '404': recurrenceResponse('CASE_NOT_FOUND', 'CaseRecurrenceNotFound'),
          '409': recurrenceResponse('CASE_PHASE_CONFLICT / STALE_CASE_VERSION / IDEMPOTENCY_PAYLOAD_MISMATCH / CURRENT_FAMILY_AMBIGUOUS'),
          '422': recurrenceResponse('VALIDATION_ERROR'),
          '500': recurrenceResponse('Transaction, storage or authority verification failure.'),
          '503': recurrenceResponse('Required dependency unavailable.'),
        },
      },
    },
    '/api/v1/cases/{id}/switch-primary': {
      post: {
        tags: ['case'],
        operationId: 'switchPrimaryCase',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
          paramRef('IdempotencyKeyHeader'),
        ],
        requestBody: refBody('SwitchPrimaryCaseRequest'),
        responses: {
          '200': refResponse('主线 Case 已切换', 'SwitchPrimaryCaseResponse'),
          '401': errorResponse('`UNAUTHENTICATED`'),
          '404': jsonResponse('`CURRENT_FAMILY_NOT_FOUND` / `CASE_NOT_FOUND`', {
            oneOf: [ref('CurrentFamilyNotFoundError'), ref('CaseNotFoundError')],
          }),
          '409': errorResponse(
            '`CURRENT_FAMILY_AMBIGUOUS` / `IDEMPOTENCY_PAYLOAD_MISMATCH` / `CASE_ALREADY_PRIMARY` / `CASE_CLOSED` / `SAFETY_HOLD_BLOCKED` / `STALE_PRIMARY_VIEW`'
          ),
          '422': errorResponse('`VALIDATION_ERROR`'),
          '500': errorResponse('`INTERNAL_ERROR`'),
        },
      },
    },
    '/api/v1/cases/{id}/messages': {
      post: {
        tags: ['case'],
        operationId: 'createCaseMessage',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
          paramRef('IdempotencyKeyHeader'),
          { name: 'If-Match', in: 'header', required: false,
            description: 'Required only for CURRENT_GOAL_OBSERVATION; must equal the exact canonical case version in that request. All existing message recording modes are unchanged.',
            schema: { type: 'string', pattern: '^"case-v[1-9][0-9]{0,9}"$' } },
        ],
        requestBody: refBody('CreateCaseMessageRequest'),
        responses: {
          '201': {
            ...refResponse('Message recorded or terminal dialogue admission created', 'CreateCaseMessageResponse'),
            headers: {
              Location: {
                description: 'Present only for a dialogue admission. Resource path of the persisted run.',
                schema: { type: 'string', format: 'uri-reference' },
              },
            },
          },
          '401': refResponse('`UNAUTHENTICATED`', 'UnauthenticatedError'),
          '404': jsonResponse('`CURRENT_FAMILY_NOT_FOUND` / `CASE_NOT_FOUND`', {
            oneOf: [ref('CurrentFamilyNotFoundError'), ref('CaseNotFoundError')],
          }),
          '409': jsonResponse(
            '`CURRENT_FAMILY_AMBIGUOUS` / `IDEMPOTENCY_PAYLOAD_MISMATCH` / initial statement conflicts / `A2001_FIRST_ANSWER_UNAVAILABLE`',
            {
              oneOf: [
                ref('CurrentFamilyAmbiguousError'),
                ref('IdempotencyPayloadMismatchError'),
                ref('InitialProblemStatementConflictError'),
                ref('A2001FirstAnswerUnavailableError'),
                ref('CasePhaseConflictError'),
              ],
            }
          ),
          '422': refResponse('`VALIDATION_ERROR`', 'ValidationError'),
          '500': refResponse('`INTERNAL_ERROR`', 'InternalError'),
        },
      },
    },
    '/api/v1/ai-runs/{id}': {
      get: {
        tags: ['case'],
        operationId: 'getDialogueRun',
        summary: 'Recover the current status of an authorized dialogue run',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          '200': refResponse('Persisted run status', 'DialogueRunReceiptResponse'),
          '401': refResponse('`UNAUTHENTICATED`', 'UnauthenticatedError'),
          '404': jsonResponse('Current Family or authorized run not found', {
            oneOf: [ref('CurrentFamilyNotFoundError'), ref('CaseNotFoundError')],
          }),
          '409': refResponse('`CURRENT_FAMILY_AMBIGUOUS`', 'CurrentFamilyAmbiguousError'),
          '500': refResponse('`INTERNAL_ERROR`', 'InternalError'),
        },
      },
    },
    '/api/v1/cases/{id}/messages/first-goal-baseline-receipt': {
      get: {
        tags: ['case'], operationId: 'getFirstGoalBaselineReceipt',
        summary: 'Recover one explicitly recorded original baseline for its author',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          '200': { ...refResponse('Current own settled original or unavailable', 'FirstGoalBaselineReceipt'),
            headers: { 'Cache-Control': { required: true, schema: { type: 'string', const: 'no-store' } } } },
          '401': refResponse('`UNAUTHENTICATED`', 'UnauthenticatedError'),
          '404': jsonResponse('`CURRENT_FAMILY_NOT_FOUND` / `CASE_NOT_FOUND`', {
            oneOf: [ref('CurrentFamilyNotFoundError'), ref('CaseNotFoundError')],
          }),
          '409': jsonResponse('`CURRENT_FAMILY_AMBIGUOUS` / `CASE_PHASE_CONFLICT`', {
            oneOf: [ref('CurrentFamilyAmbiguousError'), ref('CasePhaseConflictError')],
          }),
          '422': refResponse('`VALIDATION_ERROR`', 'ValidationError'),
          '500': refResponse('`INTERNAL_ERROR`', 'InternalError'),
        },
      },
    },
    '/api/v1/cases/{id}/messages/initial-statement-receipt': {
      get: {
        tags: ['case'],
        operationId: 'getInitialProblemStatementReceipt',
        summary: 'Recover a current initial problem statement receipt',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          paramRef('IdempotencyKeyHeader'),
        ],
        responses: {
          '200': refResponse('Current receipt or unconfirmed', 'InitialProblemStatementReceiptResponse'),
          '401': refResponse('`UNAUTHENTICATED`', 'UnauthenticatedError'),
          '404': jsonResponse('`CURRENT_FAMILY_NOT_FOUND` / `CASE_NOT_FOUND`', {
            oneOf: [ref('CurrentFamilyNotFoundError'), ref('CaseNotFoundError')],
          }),
          '409': refResponse('`CURRENT_FAMILY_AMBIGUOUS`', 'CurrentFamilyAmbiguousError'),
          '422': refResponse('`VALIDATION_ERROR`', 'ValidationError'),
          '500': refResponse('`INTERNAL_ERROR`', 'InternalError'),
        },
      },
    },
    '/api/v1/cases/{id}': {
      get: {
        tags: ['case'],
        operationId: 'getCase',
        security: [{ bearerAuth: [] }],
        parameters: [paramRef('CaseIdPath')],
        responses: {
          '200': refResponse('Case 详情', 'CaseResponse'),
          '401': errorResponse('`UNAUTHENTICATED`'),
          '404': jsonResponse('`CASE_NOT_FOUND` / `CURRENT_FAMILY_NOT_FOUND`', {
            oneOf: [ref('CaseNotFoundError'), ref('CurrentFamilyNotFoundError')],
          }),
          '409': refResponse('`CURRENT_FAMILY_AMBIGUOUS`', 'CurrentFamilyAmbiguousError'),
          '500': errorResponse('`INTERNAL_ERROR`'),
        },
      },
    },
    '/api/v1/cases/{id}/return-summary': {
      get: {
        tags: ['case'],
        operationId: 'getCaseReturnSummary',
        security: [{ bearerAuth: [] }],
        parameters: [
          paramRef('CaseIdPath'),
          { name: 'include', in: 'query', required: false, schema: { type: 'string', enum: ['ASSESSMENT_START_CONFIRMATION', 'CURRENT_ASSESSMENT_TARGET_CHOICES'] } },
          { name: 'targetPersonId', in: 'query', required: false, schema: { type: 'string', format: 'uuid' },
            description: 'Requires include=ASSESSMENT_START_CONFIRMATION. Rechecks the explicitly selected Case target.' },
        ],
        responses: {
          '200': jsonResponse('Case 回访受控汇总。当前版首述分支仅在有可辨对象时同时提供名单与首述引用。', {
            anyOf: [ref('CaseReturnSummaryResponse'), ref('CaseReturnCurrentAssessmentStartChoicesResponse')],
          }),
          '401': errorResponse('`UNAUTHENTICATED`'),
          '404': jsonResponse('`CASE_NOT_FOUND` / `CURRENT_FAMILY_NOT_FOUND`', {
            oneOf: [ref('CaseNotFoundError'), ref('CurrentFamilyNotFoundError')],
          }),
          '409': jsonResponse('`CURRENT_FAMILY_AMBIGUOUS` / `CASE_PHASE_CONFLICT`', {
            oneOf: [ref('CurrentFamilyAmbiguousError'), ref('CasePhaseConflictError')],
          }),
          '422': errorResponse('`VALIDATION_ERROR` for invalid or repeated return-summary query parameters'),
          '500': errorResponse('`INTERNAL_ERROR`'),
        },
      },
    },
    // ── Slice 4 Case Participant Core: exactly six surfaces ──
    '/api/v1/cases/{id}/participation-invites': {
      post: {
        tags: ['participation'],
        operationId: 'createParticipationInvite',
        security: [{ bearerAuth: [] }],
        parameters: [paramRef('CaseIdPath')],
        requestBody: refBody('CreateParticipationInviteRequest'),
        responses: {
          '201': refResponse('Participation invitation created', 'CreateParticipationInviteResponse'),
          '401': refResponse('`UNAUTHENTICATED`', 'UnauthenticatedError'),
          '403': refResponse('`PARTICIPATION_TARGET_INELIGIBLE`', 'ParticipationTargetIneligibleError'),
          '404': jsonResponse('`CASE_NOT_FOUND` / `CURRENT_FAMILY_NOT_FOUND`', {
            oneOf: [ref('CaseNotFoundError'), ref('CurrentFamilyNotFoundError')],
          }),
          '409': jsonResponse('Already exists / current-family ambiguity / idempotency mismatch', {
            oneOf: [
              ref('ParticipationAlreadyExistsError'),
              ref('IdempotencyPayloadMismatchError'),
              ref('CurrentFamilyAmbiguousError'),
            ],
          }),
          '422': jsonResponse('`VALIDATION_ERROR`', toJsonSchema(ParticipationValidationError)),
          '500': refResponse('`INTERNAL_ERROR`', 'InternalError'),
        },
      },
    },
    '/api/v1/participation-invites/{token}': {
      get: {
        tags: ['participation'],
        operationId: 'getParticipationInvite',
        parameters: [paramRef('InviteTokenPath')],
        responses: {
          '200': refResponse('Minimal safe invitation view', 'ParticipationInvitePublicView'),
          '404': refResponse('`INVITATION_NOT_AVAILABLE`', 'InvitationNotAvailableError'),
          '500': refResponse('`INTERNAL_ERROR`', 'InternalError'),
        },
      },
    },
    '/api/v1/participation-invites/{token}/accept': {
      post: {
        tags: ['participation'],
        operationId: 'acceptParticipationInvite',
        security: [{ bearerAuth: [] }],
        parameters: [paramRef('InviteTokenPath')],
        requestBody: refBody('AcceptParticipationRequest'),
        responses: {
          '200': refResponse('Participation active or converged', 'ParticipationResource'),
          '401': refResponse('`UNAUTHENTICATED`', 'UnauthenticatedError'),
          '404': refResponse('`PARTICIPATION_NOT_FOUND`', 'ParticipationNotFoundError'),
          '409': jsonResponse('State conflict / idempotency mismatch', {
            oneOf: [ref('ParticipationStateConflictError'), ref('IdempotencyPayloadMismatchError')],
          }),
          '422': jsonResponse('`VALIDATION_ERROR`', toJsonSchema(ParticipationValidationError)),
          '500': refResponse('`INTERNAL_ERROR`', 'InternalError'),
        },
      },
    },
    '/api/v1/participations/{id}/decline': {
      post: {
        tags: ['participation'],
        operationId: 'declineParticipation',
        security: [{ bearerAuth: [] }],
        parameters: [paramRef('ParticipationIdPath')],
        requestBody: refBody('DeclineParticipationRequest'),
        responses: {
          '200': refResponse('Participation declined or converged', 'ParticipationResource'),
          '401': refResponse('`UNAUTHENTICATED`', 'UnauthenticatedError'),
          '404': refResponse('`PARTICIPATION_NOT_FOUND`', 'ParticipationNotFoundError'),
          '409': jsonResponse('State conflict / idempotency mismatch', {
            oneOf: [ref('ParticipationStateConflictError'), ref('IdempotencyPayloadMismatchError')],
          }),
          '422': jsonResponse('`VALIDATION_ERROR`', toJsonSchema(ParticipationValidationError)),
          '500': refResponse('`INTERNAL_ERROR`', 'InternalError'),
        },
      },
    },
    '/api/v1/participations/{id}/withdraw': {
      post: {
        tags: ['participation'],
        operationId: 'withdrawParticipation',
        security: [{ bearerAuth: [] }],
        parameters: [paramRef('ParticipationIdPath')],
        requestBody: refBody('WithdrawParticipationRequest'),
        responses: {
          '200': refResponse('Participation withdrawn or converged', 'ParticipationResource'),
          '401': refResponse('`UNAUTHENTICATED`', 'UnauthenticatedError'),
          '404': refResponse('`PARTICIPATION_NOT_FOUND`', 'ParticipationNotFoundError'),
          '409': jsonResponse('State conflict / idempotency mismatch', {
            oneOf: [ref('ParticipationStateConflictError'), ref('IdempotencyPayloadMismatchError')],
          }),
          '422': jsonResponse('`VALIDATION_ERROR`', toJsonSchema(ParticipationValidationError)),
          '500': refResponse('`INTERNAL_ERROR`', 'InternalError'),
        },
      },
    },
    '/api/v1/participations/{id}/responses': {
      post: {
        tags: ['participation'],
        operationId: 'createParticipationResponse',
        description:
          'Supply the idempotency key in the Idempotency-Key header or in the idempotencyKey body field. ' +
          'The header takes precedence when both are supplied. If neither is supplied, the operation returns 422. ' +
          'A request without operation records private dialogue. CONFIRM_GOAL_RESPONSIBILITY and ' +
          'RETRACT_GOAL_RESPONSIBILITY apply only to the authenticated participant’s own Goal responsibility. ' +
          'Confirmation trims outer whitespace from the action before validation. Responsibility receipts omit dialogue and action content.',
        security: [{ bearerAuth: [] }],
        parameters: [
          paramRef('ParticipationIdPath'),
          {
            name: 'Idempotency-Key',
            in: 'header',
            required: false,
            description: 'Required when the request body omits idempotencyKey.',
            schema: { type: 'string', minLength: 8, maxLength: 128 },
          },
        ],
        requestBody: jsonBody({
          oneOf: [ref('CreateParticipationResponseRequest'), ref('GoalResponsibilityParticipationRequest')],
        }),
        responses: {
          '201': jsonResponse('Participant’s own response recorded', {
            oneOf: [ref('ParticipationResponseDto'), ref('GoalResponsibilityParticipationReceipt')],
          }),
          '401': refResponse('`UNAUTHENTICATED`', 'UnauthenticatedError'),
          '403': refResponse('`FORBIDDEN` / `PARTICIPATION_PROCESSING_DISALLOWED`', 'ErrorResponse'),
          '404': refResponse('`PARTICIPATION_NOT_FOUND`', 'ParticipationNotFoundError'),
          '409': jsonResponse('State conflict / idempotency mismatch', {
            oneOf: [
              ref('ParticipationStateConflictError'),
              ref('ErrorResponse'),
            ],
          }),
          '422': jsonResponse('`VALIDATION_ERROR`', toJsonSchema(ParticipationValidationError)),
        },
      },
    },
    '/api/v1/participations/self/active': {
      get: {
        operationId: 'listOwnActiveParticipationIds',
        tags: ['participation'],
        summary: 'List the authenticated Person’s own active participation identifiers',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': {
            ...refResponse('Own active participation identifiers', 'OwnActiveParticipationIdsResponse'),
            headers: {
              'Cache-Control': { required: true, schema: { type: 'string', const: 'private, no-store' } },
            },
          },
          '401': refResponse('`UNAUTHENTICATED`', 'UnauthenticatedError'),
          '500': refResponse('`INTERNAL_ERROR`', 'InternalError'),
        },
      },
    },
    '/api/v1/participations/{id}': {
      get: {
        tags: ['participation'],
        operationId: 'getParticipation',
        security: [{ bearerAuth: [] }],
        parameters: [paramRef('ParticipationIdPath')],
        responses: {
          '200': refResponse('Minimal participation state', 'ParticipationResource'),
          '401': refResponse('`UNAUTHENTICATED`', 'UnauthenticatedError'),
          '404': refResponse('`PARTICIPATION_NOT_FOUND`', 'ParticipationNotFoundError'),
          '500': refResponse('`INTERNAL_ERROR`', 'InternalError'),
        },
      },
    },
    // ── Slice 006 identity binding: exactly six surfaces ──
    '/api/v1/identity-bindings/bootstrap': {
      post: {
        tags: ['identity-binding'],
        operationId: 'bootstrapIdentityBinding',
        requestBody: refBody('BindingBootstrapRequest'),
        responses: {
          '200': jsonResponse('generic / Case B 复用 / COMMITTED settled replay', {
            oneOf: [
              ref('BindingBootstrapGenericResponse'),
              ref('BindingBootstrapReusedResponse'),
              ref('BindingBootstrapCommittedResponse'),
            ],
          }),
          '401': errorResponse('`WECHAT_AUTH_FAILED`'),
          '409': errorResponse('`IDEMPOTENCY_PAYLOAD_MISMATCH`'),
          '422': errorResponse('`VALIDATION_ERROR`'),
        },
      },
    },
    '/api/v1/identity-bindings/candidate-decision': {
      post: {
        tags: ['identity-binding'],
        operationId: 'submitCandidateBindingDecision',
        parameters: [paramRef('BindingContextHeader')],
        requestBody: refBody('BindingCandidateDecisionRequest'),
        responses: {
          '200': jsonResponse('candidate AFFIRM fixed shape / REJECT-CANCEL generic', {
            oneOf: [
              ref('BindingGenericResponse'),
              ref('BindingCandidatePairingResponse'),
            ],
          }),
          '401': refResponse('`BINDING_CONTEXT_INVALID`', 'BindingContextInvalidError'),
          '409': errorResponse('`IDEMPOTENCY_PAYLOAD_MISMATCH`'),
          '422': errorResponse('`VALIDATION_ERROR`'),
        },
      },
    },
    '/api/v1/identity-bindings/status': {
      get: {
        tags: ['identity-binding'],
        operationId: 'getCandidateBindingStatus',
        parameters: [paramRef('BindingContextHeader')],
        responses: {
          '200': refResponse('candidate 可见状态', 'BindingStatusResponse'),
          '401': refResponse('`BINDING_CONTEXT_INVALID`', 'BindingContextInvalidError'),
        },
      },
    },
    '/api/v1/identity-bindings/session': {
      post: {
        tags: ['identity-binding'],
        operationId: 'exchangeBindingSession',
        parameters: [paramRef('BindingContextHeader')],
        responses: {
          '200': jsonResponse('未 COMMITTED generic / COMMITTED 普通会话', {
            oneOf: [
              ref('BindingGenericResponse'),
              ref('BindingSessionCommittedResponse'),
            ],
          }),
          '401': refResponse('`BINDING_CONTEXT_INVALID`', 'BindingContextInvalidError'),
        },
      },
    },
    '/api/v1/identity-bindings/pending': {
      get: {
        tags: ['identity-binding'],
        operationId: 'listPendingBindings',
        security: [{ bearerAuth: [] }],
        parameters: [paramRef('BindingPersonIdQuery')],
        responses: {
          '200': refResponse('最小 attempts 列表', 'BindingPendingListResponse'),
          '401': errorResponse('`UNAUTHENTICATED`'),
          '404': refResponse('`BINDING_NOT_FOUND`', 'BindingNotFoundError'),
          '422': errorResponse('`VALIDATION_ERROR`'),
        },
      },
    },
    '/api/v1/identity-bindings/pairing-decision': {
      post: {
        tags: ['identity-binding'],
        operationId: 'submitSecondPartyBindingPairingDecision',
        security: [{ bearerAuth: [] }],
        requestBody: refBody('BindingConfirmerDecisionRequest'),
        responses: {
          '200': refResponse('确认后 attempt 状态', 'BindingConfirmerDecisionResponse'),
          '401': errorResponse('`UNAUTHENTICATED`'),
          '404': refResponse('`BINDING_NOT_FOUND`', 'BindingNotFoundError'),
          '409': errorResponse('`BINDING_STATE_CONFLICT` / `IDEMPOTENCY_PAYLOAD_MISMATCH`'),
          '422': errorResponse('`VALIDATION_ERROR`'),
        },
      },
    },
    '/api/v1/cases/{id}/assessments': {
      post: {
        tags: ['digital-use-assessment'],
        operationId: 'startDigitalUseAssessment',
        security: [{ bearerAuth: [] }],
        parameters: [
          paramRef('CaseId'),
          paramRef('IdempotencyKeyHeader'),
        ],
        requestBody: jsonBody({
          anyOf: [
            {
              type: 'object',
              additionalProperties: false,
              properties: {
                targetPersonId: { type: 'string', format: 'uuid' },
                expectedCaseVersion: {
                  type: 'integer',
                  minimum: 1,
                  maximum: 2147483647,
                },
              },
              required: ['targetPersonId', 'expectedCaseVersion'],
            },
            toJsonSchema(StartDigitalUseAssessmentRequest.options[1]),
            toJsonSchema(StartDigitalUseAssessmentRequest.options[2]),
          ],
        }),
        responses: {
          '200': jsonResponse('Digital Use Assessment started or resumed', toJsonSchema(DigitalUseSceneResponse)),
          '401': jsonResponse('`UNAUTHENTICATED`', toJsonSchema(DigitalUseApiError)),
          '403': errorResponse('Invalid target scope or applicable CASE processing gate'),
          '404': jsonResponse('`CURRENT_FAMILY_NOT_FOUND` / `CASE_NOT_FOUND`', toJsonSchema(DigitalUseApiError)),
          '409': jsonResponse(
            'Assessment state (including `CASE_CLOSED`), Safety, Compliance or idempotency conflict',
            toJsonSchema(AssessmentStartConflictError)
          ),
          '422': jsonResponse(
            'Strict request validation or `TRACEABLE_PROBLEM_STATEMENT_REQUIRED`',
            toJsonSchema(AssessmentStartValidationError)
          ),
          '500': jsonResponse('`INTERNAL_ERROR`', toJsonSchema(DigitalUseApiError)),
        },
      },
    },
    '/api/v1/cases/{id}/scene': {
      get: {
        tags: ['digital-use-assessment'],
        operationId: 'getDigitalUseScene',
        security: [{ bearerAuth: [] }],
        parameters: [
          paramRef('CaseId'),
          { name: 'view', in: 'query', required: false, schema: { type: 'string', enum: ['A2001_AFTER_ADVICE', 'PROBLEM_FORMULATION_RECHECK'] },
            description: 'Explicit authorized private view only: one exact A2001_AFTER_ADVICE or PROBLEM_FORMULATION_RECHECK. Empty/unknown/wrong-case/duplicate view or any other query field alongside view is rejected; omitting view returns the original response unchanged.' },
        ],
        responses: {
          '200': {
            ...jsonResponse('Authorized current Digital Use Scene projection. A2001_AFTER_ADVICE retains its existing two states; PROBLEM_FORMULATION_RECHECK returns only its current authorized AVAILABLE/PRESENTED_RECHECK/UNAVAILABLE result; without view the default body is unchanged.', {
              anyOf: [
                toJsonSchema(DigitalUseSceneResponse),
                toJsonSchema(DigitalUseAssessmentAfterAdviceAvailableResponse),
                toJsonSchema(DigitalUseAssessmentAfterAdviceUnavailableResponse),
                ...recheckWireBranches(toJsonSchema(DigitalUseProblemFormulationRecheckAvailable)),
                ...recheckWireBranches(toJsonSchema(DigitalUseProblemFormulationRecheckPresented)),
              ],
            }),
            headers: {
              'Cache-Control': {
                description: 'Present as private, no-store on either explicit private view, including its error responses.',
                schema: toJsonSchema(z.literal('private, no-store')),
              },
            },
          },
          '401': jsonResponse('`UNAUTHENTICATED`', toJsonSchema(DigitalUseApiError)),
          '404': jsonResponse('`CURRENT_FAMILY_NOT_FOUND` / `CASE_NOT_FOUND`', toJsonSchema(DigitalUseApiError)),
          '409': jsonResponse('Scene state/package conflict', toJsonSchema(DigitalUseApiError)),
          '422': jsonResponse('Scene validation failure', toJsonSchema(DigitalUseApiError)),
          '500': jsonResponse('`INTERNAL_ERROR`', toJsonSchema(DigitalUseApiError)),
        },
      },
    },
    '/api/v1/cases/{id}/digital-use/review-entry/{nodeCode}': {
      get: {
        tags:['digital-use-assessment'],operationId:'getDigitalUseReviewEntry',security:[{bearerAuth:[]}],
        parameters:[paramRef('CaseId'),{name:'nodeCode',in:'path',required:true,schema:{type:'string',enum:['A5001','A5002']}}],
        responses:{
          '200':privateEntryResponse(refResponse('Current authorized independent review entry','DigitalUseReviewEntryResponse')),
          '401':privateEntryResponse(jsonResponse('Unauthenticated',toJsonSchema(DigitalUseApiError))),
          '404':privateEntryResponse(jsonResponse('Case not found',toJsonSchema(DigitalUseApiError))),
          '409':privateEntryResponse(jsonResponse('Review entry conflict',toJsonSchema(DigitalUseApiError))),
          '422':privateEntryResponse(jsonResponse('Invalid review entry request',toJsonSchema(DigitalUseApiError))),
          '500':privateEntryResponse(jsonResponse('Internal error',toJsonSchema(DigitalUseApiError))),
          '503':privateEntryResponse(jsonResponse('Professional package unavailable',toJsonSchema(DigitalUseApiError))),
        },
      },
    },
    '/api/v1/cases/{id}/scene/nodes/{nodeCode}': {
      get: {
        tags: ['digital-use-assessment'],
        operationId: 'getDigitalUseSceneNode',
        security: [{ bearerAuth: [] }],
        parameters: [
          paramRef('CaseId'),
          paramRef('NodeCode'),
          { name: 'view', in: 'query', required: false, schema: { type: 'string', const: 'OWN_EXECUTION_FEEDBACK' },
            description: 'Only on A4011. Requires both exact ACTIVE version parameters and the signing parent.' },
          { name: 'contractVersionId', in: 'query', required: false, schema: { type: 'string', format: 'uuid' } },
          { name: 'contractVersion', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 2147483647 } },
        ],
        responses: {
          '200': {
            ...jsonResponse('Authorized node or explicit A4011 private feedback view', {
              anyOf: [toJsonSchema(DigitalUseNodeResponse), ref('A4011FeedbackView')],
            }),
            headers: {
              'Cache-Control': {
                description: 'Present with an A2001 first-answer challenge, a protected intake publication reference or private A4011 feedback.',
                schema: toJsonSchema(z.literal('private, no-store')),
              },
            },
          },
          '401': jsonResponse('`UNAUTHENTICATED`', toJsonSchema(DigitalUseApiError)),
          '404': jsonResponse('`CURRENT_FAMILY_NOT_FOUND` / `CASE_NOT_FOUND`', toJsonSchema(DigitalUseApiError)),
          '409': jsonResponse('Scene state/package conflict', toJsonSchema(DigitalUseApiError)),
          '422': jsonResponse('Fabricated/unreachable node or validation failure', toJsonSchema(DigitalUseApiError)),
          '500': jsonResponse('`INTERNAL_ERROR`', toJsonSchema(DigitalUseApiError)),
          '503': jsonResponse('`DEPENDENCY_UNAVAILABLE`', toJsonSchema(DigitalUseApiError)),
        },
      },
    },
    '/api/v1/cases/{id}/scene/nodes/{nodeCode}/responses': {
      post: {
        tags: ['digital-use-assessment'],
        operationId: 'completeDigitalUseSceneNode',
        security: [{ bearerAuth: [] }],
        parameters: [
          paramRef('CaseId'),
          paramRef('NodeCode'),
          paramRef('IdempotencyKeyHeader'),
        ],
        description: 'A4011 EXECUTION_FEEDBACK uses the strict A4011FeedbackRequest as response; the receipt contains no private feedback. A2001 CONTINUE_AFTER_ADVICE is accepted only for an A2001 node and uses the strict CompleteDigitalUseNodeAfterAdviceRequest outer envelope with explicit choice CONTINUE_DIGITAL_USE and expectedAdviceRevision. Every new caller choice requires a new Idempotency-Key and must not reuse any key from an earlier A2001 or A1000 request; replay is allowed only for the same subject, same key and same request when the prior result is unknown. Unauthorized or forbidden callers and any invalid new intent (wrong action, choice, revision or package version, missing or extra outer/response fields) are blocked and never fall back to the legacy submission; PROBLEM_FORMULATION_RECHECK uses only the strict RECHECK_PROBLEM_FORMULATION action on 01003 with exact old formulation ID/version and explicit manualReviewAction; reserved recheck fields cannot fall back to legacy. Legacy actions such as EXIT and RETURN_MAIN remain on the first branch. Actual HTTP node routing and wrong-case action rejection are verified by service tests, not by cross-path OpenAPI parameter validation; success and error responses are unchanged.',
        requestBody: jsonBody({ anyOf: [
          { ...toJsonSchema(CompleteDigitalUseNodeRequest), not: {
            properties: { response: { anyOf: [
              { required: ['action'], properties: { action: { enum: ['EXECUTION_FEEDBACK', 'CONTINUE_AFTER_ADVICE', 'RECHECK_PROBLEM_FORMULATION'] } } },
              { required: ['expectedFormulationId'] },
              { required: ['expectedFormulationVersion'] },
              { required: ['manualReviewAction'] },
            ] } },
          } },
          toJsonSchema(CompleteDigitalUseNodeRequest.extend({ response: A4011FeedbackRequest }), undefined, 'input'),
          toJsonSchema(CompleteDigitalUseNodeAfterAdviceRequest, undefined, 'input'),
          toJsonSchema(CompleteDigitalUseNodeRecheckRequest, undefined, 'input'),
        ] }),
        responses: {
          '200': jsonResponse('Node response committed or idempotently replayed', toJsonSchema(DigitalUseSceneResponse)),
          '401': jsonResponse('`UNAUTHENTICATED`', toJsonSchema(DigitalUseApiError)),
          '404': jsonResponse('`CURRENT_FAMILY_NOT_FOUND` / `CASE_NOT_FOUND`', toJsonSchema(DigitalUseApiError)),
          '409': jsonResponse('Concurrency, routing, Safety, Compliance or idempotency conflict', toJsonSchema(DigitalUseApiError)),
          '422': jsonResponse('Strict node response validation failure', toJsonSchema(DigitalUseApiError)),
          '500': jsonResponse('`INTERNAL_ERROR`', toJsonSchema(DigitalUseApiError)),
          '503': jsonResponse('`DEPENDENCY_UNAVAILABLE`', toJsonSchema(DigitalUseApiError)),
        },
      },
    },
    '/api/v1/cases/{id}/digital-use/contract/template': {
      get: {
        tags: ['digital-use-phone-contract'],
        operationId: 'getPhoneUseContractTemplate',
        security: [{ bearerAuth: [] }],
        parameters: [paramRef('CaseId')],
        responses: {
          '200': refResponse(
            'Approved versioned phone-use Contract template',
            'PhoneUseContractTemplateResponse'
          ),
          ...phoneContractErrors,
        },
      },
    },
    '/api/v1/cases/{id}/digital-use/contract/examples': {
      get: {
        tags: ['digital-use-phone-contract'],
        operationId: 'getPhoneUseContractExamples',
        security: [{ bearerAuth: [] }],
        parameters: [paramRef('CaseId')],
        responses: {
          '200': refResponse(
            'Four approved professional Contract examples',
            'PhoneUseContractExamplesResponse'
          ),
          ...phoneContractErrors,
        },
      },
    },
    '/api/v1/cases/{id}/digital-use/contract/current': {
      get: {
        tags: ['digital-use-phone-contract'],
        operationId: 'getCurrentPhoneUseContract',
        security: [{ bearerAuth: [] }],
        parameters: [paramRef('CaseId')],
        responses: {
          '200': refResponse(
            'Authorized current phone-use Contract version',
            'PhoneUseContractDto'
          ),
          ...phoneContractErrors,
        },
      },
    },
    '/api/v1/cases/{id}/digital-use/contract/current/versions': {
      get: {
        tags: ['digital-use-phone-contract'],
        operationId: 'getCurrentPhoneUseContractVersions',
        security: [{ bearerAuth: [] }],
        parameters: [
          paramRef('CaseId'),
          { name: 'include', in: 'query', required: false,
            schema: { type: 'string', const: 'CHILD_CONFIRMATION_CONTEXT' } },
        ],
        responses: {
          '200': refResponse(
            'Authorized active phone-use agreement with current execution eligibility and open revision',
            'PhoneUseContractCurrentVersionsResponse'
          ),
          ...phoneContractErrors,
        },
      },
    },
    '/api/v1/cases/{id}/digital-use/contract/drafts': {
      post: {
        tags: ['digital-use-phone-contract'],
        operationId: 'createPhoneUseContractDraft',
        security: [{ bearerAuth: [] }],
        parameters: [paramRef('CaseId'), paramRef('IdempotencyKeyHeader')],
        requestBody: refBody('SavePhoneUseContractDraftRequest'),
        responses: {
          '201': refResponse(
            'Initial formal Contract draft',
            'PhoneUseContractDto'
          ),
          ...phoneContractErrors,
        },
      },
    },
    '/api/v1/cases/{id}/digital-use/contract/drafts/{version}': {
      patch: {
        tags: ['digital-use-phone-contract'],
        operationId: 'updatePhoneUseContractDraft',
        security: [{ bearerAuth: [] }],
        parameters: [
          paramRef('CaseId'),
          phoneContractVersionParam,
          paramRef('IdempotencyKeyHeader'),
        ],
        requestBody: refBody('UpdatePhoneUseContractDraftRequest'),
        responses: {
          '200': refResponse(
            'Corrected mutable Contract draft revision',
            'PhoneUseContractDto'
          ),
          ...phoneContractErrors,
        },
      },
    },
    '/api/v1/cases/{id}/digital-use/contract/{version}/confirm': {
      post: {
        tags: ['digital-use-phone-contract'],
        operationId: 'confirmPhoneUseContractVersion',
        security: [{ bearerAuth: [] }],
        parameters: [
          paramRef('CaseId'),
          phoneContractVersionParam,
          paramRef('IdempotencyKeyHeader'),
        ],
        requestBody: refBody('ConfirmPhoneUseContractRequest'),
        responses: {
          '200': refResponse(
            'Current Contract party confirmation recorded',
            'PhoneUseContractDto'
          ),
          ...phoneContractErrors,
        },
      },
    },
    '/api/v1/cases/{id}/digital-use/contract/{version}/revise': {
      post: {
        tags: ['digital-use-phone-contract'],
        operationId: 'revisePhoneUseContractVersion',
        security: [{ bearerAuth: [] }],
        parameters: [
          paramRef('CaseId'),
          phoneContractVersionParam,
          paramRef('IdempotencyKeyHeader'),
        ],
        requestBody: refBody('RevisePhoneUseContractRequest'),
        responses: {
          '201': refResponse(
            'New superseding A4012 Contract draft',
            'PhoneUseContractDto'
          ),
          ...phoneContractErrors,
        },
      },
    },
    '/api/v1/cases/{id}/digital-use/contract/{version}/review': {
      post: {
        tags: ['digital-use-phone-contract'],
        operationId: 'reviewPhoneUseContractVersion',
        security: [{ bearerAuth: [] }],
        parameters: [
          paramRef('CaseId'),
          phoneContractVersionParam,
          paramRef('IdempotencyKeyHeader'),
        ],
        requestBody: refBody('ReviewPhoneUseContractRequest'),
        responses: {
          '200': refResponse(
            'Unchanged ACTIVE Contract review completed',
            'PhoneUseContractDto'
          ),
          ...phoneContractErrors,
        },
      },
    },
    '/api/v1/cases/{id}/digital-use/contract/faq': {
      get: {
        tags: ['digital-use-phone-contract'],
        operationId: 'getPhoneUseContractFaq',
        security: [{ bearerAuth: [] }],
        parameters: [paramRef('CaseId')],
        responses: {
          '200': refResponse(
            'Approved static Contract execution FAQ',
            'PhoneUseContractFaqResponse'
          ),
          ...phoneContractErrors,
        },
      },
    },
    '/api/v1/cases/{id}/digital-use/roleplays/entry':{
      get:{tags:['digital-use-phone-contract'],operationId:'getPhoneUseRoleplayEntry',security:[{bearerAuth:[]}],
        parameters:[paramRef('CaseId'),{name:'sessionId',in:'query',required:false,schema:{type:'string',format:'uuid'}}],
        responses:{'200':privateEntryResponse(refResponse('Current adult-only roleplay entry','PhoneUseRoleplayEntryResponse')),...Object.fromEntries(Object.entries(phoneContractErrors).map(([status,response])=>[status,privateEntryResponse(response)]))}},
    },
    '/api/v1/cases/{id}/digital-use/roleplays': {
      post: {
        tags: ['digital-use-phone-contract'],
        operationId: 'createPhoneUseRoleplay',
        security: [{ bearerAuth: [] }],
        parameters: [paramRef('CaseId'), paramRef('IdempotencyKeyHeader')],
        requestBody: refBody('CreatePhoneUseRoleplayRequest'),
        responses: {
          '200': refResponse(
            'Recoverable adult-only A4003 roleplay HOLD',
            'PhoneUseRoleplayHoldResponse'
          ),
          '201': refResponse(
            'Created simulated-parent roleplay session',
            'PhoneUseRoleplaySessionDto'
          ),
          ...phoneContractErrors,
        },
      },
    },
    '/api/v1/cases/{id}/digital-use/roleplays/{sessionId}/turns': {
      post: {
        tags: ['digital-use-phone-contract'],
        operationId: 'addPhoneUseRoleplayTurn',
        security: [{ bearerAuth: [] }],
        parameters: [
          paramRef('CaseId'),
          phoneRoleplaySessionParam,
          paramRef('IdempotencyKeyHeader'),
        ],
        requestBody: refBody('CreatePhoneUseRoleplayTurnRequest'),
        responses: {
          '200': refResponse(
            'Recoverable roleplay HOLD',
            'PhoneUseRoleplayHoldResponse'
          ),
          '201': refResponse(
            'Generated simulated-parent roleplay turn',
            'PhoneUseRoleplayTurnDto'
          ),
          ...phoneContractErrors,
        },
      },
    },
    '/api/v1/cases/{id}/digital-use/roleplays/{sessionId}/rate': {
      post: {
        tags: ['digital-use-phone-contract'],
        operationId: 'ratePhoneUseRoleplayTurn',
        security: [{ bearerAuth: [] }],
        parameters: [
          paramRef('CaseId'),
          phoneRoleplaySessionParam,
          paramRef('IdempotencyKeyHeader'),
        ],
        requestBody: refBody('RatePhoneUseRoleplayRequest'),
        responses: {
          '200': refResponse('Rated roleplay turn', 'PhoneUseRoleplayTurnDto'),
          ...phoneContractErrors,
        },
      },
    },
    '/api/v1/cases/{id}/digital-use/roleplays/{sessionId}/select': {
      post: {
        tags: ['digital-use-phone-contract'],
        operationId: 'selectPhoneUseRoleplayTurn',
        security: [{ bearerAuth: [] }],
        parameters: [
          paramRef('CaseId'),
          phoneRoleplaySessionParam,
          paramRef('IdempotencyKeyHeader'),
        ],
        requestBody: refBody('SelectPhoneUseRoleplayRequest'),
        responses: {
          '200': jsonResponse(
            'Selected SIMULATION result or recoverable roleplay HOLD',
            {
              anyOf: [
                ref('PhoneUseRoleplaySelectionResponse'),
                ref('PhoneUseRoleplayHoldResponse'),
              ],
            }
          ),
          ...phoneContractErrors,
        },
      },
    },
    '/api/v1/cases/{id}/goals/current': {
      get: {
        tags: ['case'],
        operationId: 'getCurrentGoal',
        security: [{ bearerAuth: [] }],
        parameters: [
          paramRef('CaseId'),
          {name:'baselineForGoalId',in:'query',required:false,schema:{type:'string',format:'uuid'}},
          {name:'baselineForGoalVersion',in:'query',required:false,schema:{type:'integer',minimum:1,maximum:2147483647}},
          {name:'observationForGoalId',in:'query',required:false,schema:{type:'string',format:'uuid'}},
          {name:'observationForGoalVersion',in:'query',required:false,schema:{type:'integer',minimum:1,maximum:2147483647}},
          {name:'observationKind',in:'query',required:false,schema:{type:'string',enum:['PENDING','ADOPTED']}},
        ],
        description: 'Default read, exact own first baseline (both baseline parameters), or exact own current observation (all three observation parameters). These alternatives are mutually exclusive; partial or mixed query forms are rejected.',
        responses: {
          '200': {
            ...jsonResponse('Current Common Core Goal projection and SAVE/CONFIRM readiness', ref('CurrentGoalResponse')),
            headers: { 'Cache-Control': { required: true, schema: { type: 'string', const: 'no-store' } } },
          },
          '401': refResponse('`UNAUTHENTICATED`', 'UnauthenticatedError'),
          '404': refResponse('Current Family or Case unavailable', 'Error'),
          '409': refResponse('Current Family is ambiguous', 'Error'),
          '422': refResponse('Strict request validation failure', 'Error'),
          '500': refResponse('`INTERNAL_ERROR`', 'InternalError'),
        },
      },
    },
    '/api/v1/cases/{id}/goals': {
      post: {
        tags: ['case'],
        operationId: 'mutateGoal',
        security: [{ bearerAuth: [] }],
        parameters: [
          paramRef('CaseId'),
          paramRef('IdempotencyKeyHeader'),
          paramRef('IfMatchCaseVersionHeader'),
        ],
        requestBody: jsonBody({
          oneOf: [
            {
              type: 'object',
              additionalProperties: false,
              properties: {
                operation: { type: 'string', const: 'SAVE' },
                clarification: toJsonSchema(GoalExplicitClarification),
                currentObservationSelection: toJsonSchema(SaveGoalRequest.shape.currentObservationSelection.unwrap()),
                problemFormulationId: { type: 'string', format: 'uuid' },
                problemFormulationVersion: {
                  type: 'integer',
                  minimum: 1,
                  maximum: 2147483647,
                },
                baselineRefs: {
                  type: 'array',
                  minItems: 1,
                  items: ref('EvidenceRef'),
                },
                targetDescription: {
                  type: 'string',
                  minLength: 1,
                  maxLength: 4000,
                },
                observationMethod: {
                  type: 'string',
                  maxLength: 4000,
                },
                observationWindow: {
                  type: 'string',
                  maxLength: 2000,
                },
                protectiveConditions: {
                  type: 'array',
                  minItems: 0,
                  items: { type: 'string', minLength: 1, maxLength: 2000 },
                },
                parentActions: {
                  type: 'array',
                  items: { type: 'string', minLength: 1, maxLength: 2000 },
                },
                reviewPoint: {
                  type: 'string',
                  maxLength: 2000,
                },
                dependencyRefs: {
                  type: 'array',
                  minItems: 1,
                  items: ref('GoalDependencyRef'),
                },
                participantResponsibilities: {
                  type: 'array',
                  default: [],
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      personId: { type: 'string', format: 'uuid' },
                      responsibility: {
                        type: 'string',
                        minLength: 1,
                        maxLength: 2000,
                      },
                      evidenceRefs: {
                        type: 'array',
                        minItems: 1,
                        items: ref('EvidenceRef'),
                      },
                    },
                    required: ['personId', 'responsibility', 'evidenceRefs'],
                  },
                },
              },
              required: [
                'operation',
                'problemFormulationId',
                'problemFormulationVersion',
                'baselineRefs',
                'targetDescription',
                'observationMethod',
                'observationWindow',
                'protectiveConditions',
                'parentActions',
                'reviewPoint',
                'dependencyRefs',
                'participantResponsibilities',
              ],
            },
            {
              type: 'object',
              additionalProperties: false,
              properties: {
                operation: { type: 'string', const: 'CONFIRM' },
                goalId: { type: 'string', format: 'uuid' },
                goalVersion: {
                  type: 'integer',
                  minimum: 1,
                  maximum: 2147483647,
                },
              },
              required: ['operation', 'goalId', 'goalVersion'],
            },
          ],
          discriminator: { propertyName: 'operation' },
        }),
        responses: {
          '200': jsonResponse(
            'Exact persisted Goal version confirmed; Case advanced to PLANNING',
            {
              type: 'object',
              additionalProperties: false,
              properties: {
                operation: { type: 'string', const: 'CONFIRM' },
                goalId: { type: 'string', format: 'uuid' },
                goalVersion: { type: 'integer', minimum: 1, maximum: 2147483647 },
                caseVersion: { type: 'integer', minimum: 1, maximum: 2147483647 },
                phase: { type: 'string', const: 'PLANNING' },
                confirmationState: { type: 'string', const: 'CONFIRMED' },
                confirmedBy: { type: 'string', format: 'uuid' },
                confirmedAt: { type: 'string', format: 'date-time' },
              },
              required: [
                'operation',
                'goalId',
                'goalVersion',
                'caseVersion',
                'phase',
                'confirmationState',
                'confirmedBy',
                'confirmedAt',
              ],
            }
          ),
          '201': jsonResponse(
            'Goal version saved; Case remains GOALS',
            {
              type: 'object',
              additionalProperties: false,
              properties: {
                operation: { type: 'string', const: 'SAVE' },
                goalId: { type: 'string', format: 'uuid' },
                goalVersion: { type: 'integer', minimum: 1, maximum: 2147483647 },
                caseVersion: { type: 'integer', minimum: 1, maximum: 2147483647 },
                phase: { type: 'string', const: 'GOALS' },
                confirmationState: { type: 'string', const: 'UNCONFIRMED' },
              },
              required: [
                'operation',
                'goalId',
                'goalVersion',
                'caseVersion',
                'phase',
                'confirmationState',
              ],
            }
          ),
          '401': refResponse('`UNAUTHENTICATED`', 'UnauthenticatedError'),
          '404': refResponse('Current Family or Case unavailable', 'Error'),
          '409': refResponse(
            'State, authority, dependency, Safety, Consent, Compliance, version or idempotency conflict',
            'Error'
          ),
          '422': refResponse('Strict Goal request validation failure', 'Error'),
          '500': refResponse('`INTERNAL_ERROR`', 'InternalError'),
        },
      },
    },
    '/api/v1/cases/{id}/interventions': {
      get: {
        tags: ['case'],
        operationId: 'listCaregiverInterventionOptions',
        security: [{ bearerAuth: [] }],
        parameters: [{ $ref: '#/components/parameters/CaseId' }],
        responses: {
          '200': jsonResponse('Current Intervention option availability for planning', toJsonSchema(CaregiverInterventionOptionsResponse)),
          '401': refResponse('`UNAUTHENTICATED`', 'UnauthenticatedError'),
          '404': refResponse('Current Family or Case unavailable', 'Error'),
          '409': refResponse('Current Family is ambiguous', 'Error'),
          '422': refResponse('Strict request validation failure', 'Error'),
          '500': refResponse('`INTERNAL_ERROR`', 'InternalError'),
        },
      },
    },
    '/api/v1/cases/{id}/interventions/{code}/select': {
      post: {
        tags: ['case'],
        operationId: 'selectCaregiverIntervention',
        security: [{ bearerAuth: [] }],
        parameters: [
          paramRef('CaseId'), paramRef('IfMatchCaseVersionHeader'), paramRef('IdempotencyKeyHeader'),
          { name: 'code', in: 'path', required: true, schema: toJsonSchema(z.string().min(1)) },
        ],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: toJsonSchema(CaregiverInterventionSelectionRequest) } },
        },
        responses: {
          '201': jsonResponse('Exact authorized Intervention selection', toJsonSchema(CaregiverInterventionSelectionResponse)),
          '401': refResponse('Unauthenticated', 'UnauthenticatedError'),
          '404': refResponse('Current Family or Case unavailable', 'Error'),
          '409': refResponse('Case, Goal, release eligibility or idempotency conflict', 'Error'),
          '422': refResponse('Strict request validation failure', 'Error'),
          '500': refResponse('Internal error', 'InternalError'),
        },
      },
    },
    '/api/v1/cases/{id}/plans/propose': {
      post: {
        tags: ['case'],
        operationId: 'proposeCaregiverActionPlan',
        security: [{ bearerAuth: [] }],
        parameters: [paramRef('CaseId'), paramRef('IfMatchCaseVersionHeader'), paramRef('IdempotencyKeyHeader')],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: toJsonSchema(CaregiverPlanProposalRequest) } },
        },
        responses: {
          '201': jsonResponse('Exact immutable caregiver Plan draft', toJsonSchema(CaregiverDraftVersionResponse)),
          '401': refResponse('Unauthenticated', 'UnauthenticatedError'),
          '404': refResponse('Current Family, Case or selection unavailable', 'Error'),
          '409': refResponse('State, authority, eligibility, version or idempotency conflict', 'Error'),
          '422': refResponse('Strict request validation failure', 'Error'),
          '500': refResponse('Internal error', 'InternalError'),
        },
      },
    },
    '/api/v1/cases/{id}/plans/current-draft': {
      get: {
        tags: ['case'],
        operationId: 'getCurrentOwnCaregiverDraft',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: toJsonSchema(z.string().uuid()) }],
        responses: {
          '200': { ...refResponse('Exact current draft reference or unavailable', 'CaregiverCurrentOwnDraft'), headers: feedbackSuccessHeaders },
          '401': refResponse('`UNAUTHENTICATED`', 'UnauthenticatedError'),
          '404': refResponse('Current Family, Case or Plan version unavailable', 'Error'),
          '409': refResponse('Current Family is ambiguous', 'Error'),
          '422': refResponse('Strict request validation failure', 'Error'),
          '500': refResponse('`INTERNAL_ERROR`', 'InternalError'),
        },
      },
    },
    '/api/v1/cases/{id}/plans/current-pending-confirmation': {
      get: {
        tags: ['case'],
        operationId: 'getCurrentOwnCaregiverPendingConfirmation',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: toJsonSchema(z.string().uuid()) }],
        responses: {
          '200': { ...refResponse('Exact current pending confirmation reference or unavailable', 'CaregiverCurrentOwnPendingConfirmation'), headers: feedbackSuccessHeaders },
          '401': refResponse('`UNAUTHENTICATED`', 'UnauthenticatedError'),
          '404': refResponse('Current Family, Case or Plan version unavailable', 'Error'),
          '409': refResponse('Current Family is ambiguous', 'Error'),
          '422': refResponse('Strict request validation failure', 'Error'),
          '500': refResponse('`INTERNAL_ERROR`', 'InternalError'),
        },
      },
    },
    '/api/v1/plans/{id}': {
      get: {
        tags: ['case'],
        operationId: 'getCaregiverActionPlanVersion',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: toJsonSchema(z.string().uuid()) },
          { name: 'view', in: 'query', required: false, schema: { type: 'string', enum: ['CURRENT_DRAFT', 'CURRENT_PENDING_CONFIRMATION'] },
            description: 'Strict current own draft or current own pending confirmation, according to the explicit view. No historical fallback. When present no other query or body is accepted.' }],
        responses: {
          '200': refResponse('Exact authorized caregiver Plan version', 'CaregiverPlanVersion'),
          '401': refResponse('`UNAUTHENTICATED`', 'UnauthenticatedError'),
          '404': refResponse('Current Family, Case or Plan version unavailable', 'Error'),
          '409': refResponse('Current Family is ambiguous', 'Error'),
          '422': refResponse('Strict request validation failure', 'Error'),
          '500': refResponse('`INTERNAL_ERROR`', 'InternalError'),
        },
      },
    },
    '/api/v1/plans/{id}/feasibility': {
      post: {
        tags: ['case'],
        operationId: 'recordCaregiverPlanFeasibility',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: toJsonSchema(z.string().uuid()) },
          paramRef('IfMatchCaseVersionHeader'), paramRef('IdempotencyKeyHeader'),
        ],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: toJsonSchema(CaregiverPlanFeasibilityRequest) } },
        },
        responses: {
          '200': refResponse('Exact caregiver answer and current feasibility', 'CaregiverPlanFeasibility'),
          '401': refResponse('`UNAUTHENTICATED`', 'UnauthenticatedError'),
          '404': refResponse('Current Family, Case or Plan version unavailable', 'Error'),
          '409': refResponse('Current authority, exact Plan version or feasibility conflict', 'Error'),
          '422': refResponse('Strict request validation failure', 'Error'),
          '500': refResponse('`INTERNAL_ERROR`', 'InternalError'),
        },
      },
    },
    '/api/v1/plans/{id}/confirm': {
      post: {
        tags: ['case'],
        operationId: 'confirmCaregiverActionPlan',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: toJsonSchema(z.string().uuid()) },
          paramRef('IfMatchCaseVersionHeader'), paramRef('IdempotencyKeyHeader'),
        ],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: toJsonSchema(CaregiverPlanConfirmationRequest) } },
        },
        responses: {
          '200': refResponse('Exact activated caregiver Plan version', 'CaregiverPlanVersion'),
          '401': refResponse('`UNAUTHENTICATED`', 'UnauthenticatedError'),
          '404': refResponse('Current Family, Case or Plan version unavailable', 'Error'),
          '409': refResponse('Current authority, exact Plan version or feasibility conflict', 'Error'),
          '422': refResponse('Strict request validation failure', 'Error'),
          '500': refResponse('`INTERNAL_ERROR`', 'InternalError'),
        },
      },
    },
    '/api/v1/cases/{id}/tasks': {
      parameters: [
        { name: 'id', in: 'path', required: true, schema: ref('CaregiverFeedbackId') },
        { name: 'planVersionId', in: 'query', required: false, schema: ref('CaregiverFeedbackId'),
          description: 'Exact Plan version. Required when view is absent; forbidden when view is present.' },
        { name: 'view', in: 'query', required: false, schema: { type: 'string', enum: ['CURRENT_CAREGIVER_PLAN', 'OWN_CLOSED_EXECUTION_REFERENCE'] },
          description: 'Current caregiver Plan and feedback, or own withdrawn Case single confirmed historical reference. Forbidden with planVersionId.' },
      ],
      get: { operationId: 'listCaregiverPlanTasks', tags: ['case'], security: [{ bearerAuth: [] }],
        description: 'Send exactly one of planVersionId and view. Repeated or unknown query parameters are invalid. OWN_CLOSED_EXECUTION_REFERENCE returns only a reference or neutral unavailable, without ETag; a later exact GET independently checks current disclosure.',
        responses: { '200': { ...jsonResponse('Exact Tasks and caregiver feedback, current caregiver Plan, or one authorized own closed execution reference',
          { oneOf: [ref('CaregiverExecutionTaskCollection'), toJsonSchema(CaregiverCurrentPlanTasks), toJsonSchema(CaregiverOwnClosedExecutionReference)] }),
          headers: feedbackSuccessHeaders }, ...feedbackErrors } },
    },
    '/api/v1/cases/{id}/checkins': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: ref('CaregiverFeedbackId') }],
      post: { operationId: 'recordCaregiverPlanCheckin', tags: ['case'], security: [{ bearerAuth: [] }],
        parameters: [paramRef('CaseVersion'), paramRef('IdempotencyKey')],
        requestBody: refBody('CaregiverCheckinRequest'),
        responses: { '201': { ...refResponse('Authenticated caregiver report committed once with audit and receipt', 'CaregiverCheckinReceipt'),
          headers: feedbackSuccessHeaders }, ...feedbackErrors } },
    },
    '/api/v1/cases/{id}/followups': {
      parameters: [
        { name: 'id', in: 'path', required: true, schema: ref('CaregiverFeedbackId') },
        { name: 'planVersionId', in: 'query', required: false, schema: ref('CaregiverFeedbackId'),
          description: 'Exact Plan history. Required when view is absent; forbidden when view is present.' },
        { name: 'view', in: 'query', required: false, schema: { type: 'string', enum: ['CURRENT_CONFIRMED_RETURN', 'CURRENT_CONFIRMED_RETURN_REVIEW_ENTRY', 'CURRENT_RESUMED_RETURN'] },
          description: 'Confirmed return, exact current Review entry, or current resumed return from the Case alone. Forbidden with planVersionId.' },
      ],
      get: { operationId: 'listCaregiverPlanFollowups', tags: ['case'], security: [{ bearerAuth: [] }],
        description: 'Send exactly one of planVersionId and view. Repeated or unknown query parameters are invalid.',
        responses: { '200': { ...jsonResponse('Exact Plan history, current confirmed return, current Review entry, or current resumed return',
          { oneOf: [ref('CaregiverExecutionFollowupCollection'), toJsonSchema(CaregiverCurrentConfirmedReturn),
            toJsonSchema(CaregiverConfirmedReturnReviewEntry), toJsonSchema(CaregiverCurrentResumedReturn)] }),
          headers: feedbackSuccessHeaders }, ...feedbackErrors } },
    },
    '/api/v1/cases/{id}/reviews': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: ref('CaregiverFeedbackId') }],
      get: { operationId: 'listCaregiverPlanReviews', tags: ['case'], security: [{ bearerAuth: [] }],
        parameters: [{ name: 'planVersionId', in: 'query', required: false, schema: ref('CaregiverFeedbackId'),
          description: 'Required for the default view and MAINTENANCE. Optional for VOLUNTARY_PAUSE. Omit for WAIT_FOR_OWN_OBSERVATION and REVIEW_PROTECTION_OBSERVATIONS. FULL_HISTORY may omit it only to discover the current open primary case’s maintenance plan. An explicit ID always selects that exact plan.' },
          { name: 'view', in: 'query', required: false, schema: { type: 'string', enum: ['FULL_HISTORY', 'VOLUNTARY_PAUSE', 'WAIT_FOR_OWN_OBSERVATION', 'MAINTENANCE', 'REVIEW_PROTECTION_OBSERVATIONS'] } }],
        responses: { '200': { ...refResponse('Default OPEN history, explicit revision history, authorized voluntary pause history, caregiver observation wait, protection observations or maintenance record', 'CaregiverReviewReadResponse'), headers: feedbackSuccessHeaders },
          '401': refResponse('Unauthenticated','CaregiverReviewUnauthenticated'), '404': refResponse('Not found','CaregiverReviewNotFound'),
          '409': refResponse('Conflict','CaregiverReviewConflict'), '422': refResponse('Invalid','CaregiverReviewInvalid'),
          '500': refResponse('Internal error','CaregiverReviewInternalError') } },
      post: { operationId: 'mutateCaregiverPlanReview', tags: ['case'], security: [{ bearerAuth: [] }],
        parameters: [paramRef('CaseVersion'),paramRef('IdempotencyKey')], requestBody: refBody('CaregiverReviewMutationRequest'),
        responses: { '200': { ...refResponse('Mechanical OPEN, completed Review, voluntary decision, observation wait decision, protection observation receipt, maintenance record or exact authorized replay','CaregiverReviewMutationResponse'), headers: feedbackSuccessHeaders },
          '401': refResponse('Unauthenticated','CaregiverReviewUnauthenticated'), '404': refResponse('Not found','CaregiverReviewNotFound'),
          '409': refResponse('Conflict','CaregiverReviewConflict'), '422': refResponse('Invalid','CaregiverReviewInvalid'),
          '500': refResponse('Internal error','CaregiverReviewInternalError') } },
    },
    '/api/v1/cases/{id}/problem-formulations/current': {
      get: {
        tags: ['case'],
        operationId: 'getCurrentProblemFormulation',
        security: [{ bearerAuth: [] }],
        parameters: [paramRef('CaseId'), {in:'query',name:'view',required:false,schema:{type:'string',enum:['HISTORICAL_PRIMARY']}}],
        responses: {
          '200': jsonResponse('Default: current formulation. HISTORICAL_PRIMARY: only the authorized historical primary or HIDDEN.',
            {oneOf:[ref('ProblemFormulationCurrentResponse'),ref('HistoricalProblemPrimary')]}),
          '401': refResponse('`UNAUTHENTICATED`', 'UnauthenticatedError'),
          '404': jsonResponse('`CURRENT_FAMILY_NOT_FOUND` / `CASE_NOT_FOUND`', {
            oneOf: [ref('CurrentFamilyNotFoundError'), ref('CaseNotFoundError')],
          }),
          '409': jsonResponse('Ambiguous family or historical source expired before release', {
            oneOf: [ref('CurrentFamilyAmbiguousError'), ref('CasePhaseConflictError')],
          }),
          '422': refResponse('Invalid historical view selector', 'ValidationError'),
          '500': refResponse('`INTERNAL_ERROR`', 'InternalError'),
        },
      },
    },
    '/api/v1/cases/{id}/problem-formulations/{version}/confirm': {
      post: {
        tags: ['case'],
        operationId: 'confirmProblemFormulation',
        security: [{ bearerAuth: [] }],
        parameters: [
          paramRef('CaseId'),
          paramRef('FormulationVersion'),
          paramRef('IdempotencyKeyHeader'),
          paramRef('IfMatchCaseVersionHeader'),
        ],
        requestBody: refBody('ProblemFormulationResponseRequest'),
        responses: {
          '200': refResponse(
            'Formulation confirmed and Case advanced to GOALS',
            'ProblemFormulationCurrentResponse'
          ),
          '401': refResponse('`UNAUTHENTICATED`', 'UnauthenticatedError'),
          '404': jsonResponse('`CURRENT_FAMILY_NOT_FOUND` / `CASE_NOT_FOUND`', {
            oneOf: [ref('CurrentFamilyNotFoundError'), ref('CaseNotFoundError')],
          }),
          '409': refResponse(
            'State, version, dependency, primary, Safety, Closed, Family ambiguity or idempotency conflict',
            'ProblemFormulationConflictError'
          ),
          '422': refResponse(
            'Strict request validation or Evidence fidelity failure',
            'ProblemFormulationValidationError'
          ),
          '500': refResponse('`INTERNAL_ERROR`', 'InternalError'),
        },
      },
    },
    '/api/v1/cases/{id}/problem-formulations/{version}/dispute': {
      post: {
        tags: ['case'],
        operationId: 'disputeProblemFormulation',
        security: [{ bearerAuth: [] }],
        parameters: [
          paramRef('CaseId'),
          paramRef('FormulationVersion'),
          paramRef('IdempotencyKeyHeader'),
          paramRef('IfMatchCaseVersionHeader'),
        ],
        requestBody: refBody('ProblemFormulationResponseRequest'),
        responses: {
          '200': refResponse(
            'Formulation disputed; Case remains in PROBLEM_FORMULATION',
            'ProblemFormulationCurrentResponse'
          ),
          '401': refResponse('`UNAUTHENTICATED`', 'UnauthenticatedError'),
          '404': jsonResponse('`CURRENT_FAMILY_NOT_FOUND` / `CASE_NOT_FOUND`', {
            oneOf: [ref('CurrentFamilyNotFoundError'), ref('CaseNotFoundError')],
          }),
          '409': refResponse(
            'State, version, primary, Safety, Closed, Family ambiguity or idempotency conflict',
            'ProblemFormulationConflictError'
          ),
          '422': refResponse(
            'Strict request validation failure',
            'ProblemFormulationValidationError'
          ),
          '500': refResponse('`INTERNAL_ERROR`', 'InternalError'),
        },
      },
    },
    '/api/v1/cases/{id}/problem-formulations/{version}/corrections': {
      post: {
        tags: ['case'],
        operationId: 'correctProblemFormulation',
        security: [{ bearerAuth: [] }],
        parameters: [
          paramRef('CaseId'),
          paramRef('FormulationVersion'),
          paramRef('IdempotencyKeyHeader'),
          paramRef('IfMatchCaseVersionHeader'),
        ],
        requestBody: refBody('ProblemFormulationCorrectionRequest'),
        responses: {
          '201': refResponse(
            'Complete corrected formulation version created; old version superseded',
            'ProblemFormulationCurrentResponse'
          ),
          '401': refResponse('`UNAUTHENTICATED`', 'UnauthenticatedError'),
          '404': jsonResponse('`CURRENT_FAMILY_NOT_FOUND` / `CASE_NOT_FOUND`', {
            oneOf: [ref('CurrentFamilyNotFoundError'), ref('CaseNotFoundError')],
          }),
          '409': refResponse(
            'State, version, primary, Safety, Closed, Family ambiguity or idempotency conflict',
            'ProblemFormulationConflictError'
          ),
          '422': refResponse(
            'Empty/no-op correction, strict schema, or full merged-formulation fidelity failure',
            'ProblemFormulationValidationError'
          ),
          '500': refResponse('`INTERNAL_ERROR`', 'InternalError'),
        },
      },
    },
  };

  return {
    openapi: '3.1.0',
    info: { title: 'Xiaoshuyin V1 — Identity & Family Core API', version: '0.1.0-plan' },
    tags: [
      { name: 'auth' },
      { name: 'identity' },
      { name: 'staff' },
      { name: 'family' },
      { name: 'consent' },
      { name: 'compliance' },
      { name: 'case' },
      { name: 'participation' },
      { name: 'digital-use-assessment' },
    ],
    paths,
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'opaque-session-token' },
      },
      parameters: {
        IdempotencyKey: {
          name: 'Idempotency-Key',
          in: 'header',
          required: true,
          description: '关键命令幂等键（§8.5）。同 key 不同 payload → 409。',
          schema: { type: 'string', minLength: 8, maxLength: 128 },
        },
        FamilyIdPath: {
          name: 'id',
          in: 'path',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        },
        PersonIdPath: {
          name: 'personId',
          in: 'path',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        },
        IdempotencyKeyHeader: {
          name: 'Idempotency-Key',
          in: 'header',
          required: true,
          description: '关键命令幂等键（§8.5）。同 key 不同 payload → 409。',
          schema: { type: 'string', minLength: 8, maxLength: 128 },
        },
        CaseIdPath: {
          name: 'id',
          in: 'path',
          required: true,
          description: 'Case UUID（待验证参数；存在不代表有权访问）。',
          schema: { type: 'string', format: 'uuid' },
        },
        InviteTokenPath: {
          name: 'token',
          in: 'path',
          required: true,
          description: '不透明邀请 token；只作为 bearer capability，不构成 identity proof。',
          schema: { type: 'string', minLength: 1, maxLength: 256 },
        },
        ParticipationIdPath: {
          name: 'id',
          in: 'path',
          required: true,
          description: 'participation UUID（待验证参数；存在不代表有权访问）。',
          schema: { type: 'string', format: 'uuid' },
        },
        BindingContextHeader: {
          name: 'X-Binding-Context',
          in: 'header',
          required: true,
          description: 'opaque pending authentication context；不是普通会话。',
          schema: { type: 'string', minLength: 16, maxLength: 256 },
        },
        BindingPersonIdQuery: {
          name: 'personId',
          in: 'query',
          required: true,
          description: '待验证的 target Person P1；服务端读取唯一 Family。',
          schema: { type: 'string', format: 'uuid' },
        },
        FormulationVersionPath: {
          name: 'version',
          in: 'path',
          required: true,
          schema: { type: 'integer', minimum: 1, maximum: 2147483647 },
        },
        CaseId: {
          name: 'id',
          in: 'path',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        },
        NodeCode: {
          name: 'nodeCode',
          in: 'path',
          required: true,
          schema: { type: 'string', minLength: 1, maxLength: 64 },
        },
        FormulationVersion: {
          name: 'version',
          in: 'path',
          required: true,
          schema: { type: 'integer', minimum: 1, maximum: 2147483647 },
        },
        CaseVersion: {
          name: 'If-Match', in: 'header', required: true,
          schema: toJsonSchema(CaregiverFeedbackCaseEtag),
        },
        IfMatchCaseVersionHeader: {
          name: 'If-Match',
          in: 'header',
          required: true,
          description:
            'Transport representation of the existing cases.version optimistic-concurrency token. It is not a second business version. Runtime must parse the decimal payload and reject values outside 1..2147483647 before repository/SQL access; the regex is only a lexical gate.',
          schema: {
            type: 'string',
            pattern: '^"case-v[1-9][0-9]{0,9}"$',
            example: '"case-v12"',
          },
        },

      },
      schemas: {
        CaregiverCurrentOwnDraft: toJsonSchema(CaregiverCurrentOwnDraft),
        CaregiverCurrentOwnPendingConfirmation: toJsonSchema(CaregiverCurrentOwnPendingConfirmation),
        CaregiverPlanVersion: toJsonSchema(CaregiverPlanVersionResponse),
        CaregiverPlanFeasibility: toJsonSchema(CaregiverPlanFeasibilityResponse),
        CurrentGoalResponse: toJsonSchema(CurrentGoalResponse),

        ...schemas,
        ProblemFormulationStatus: {
          type: 'string',
          enum: ['DRAFT', 'PRESENTED', 'CONFIRMED', 'DISPUTED', 'SUPERSEDED'],
        },
        ProblemFormulationReviewState: {
          type: 'string',
          enum: ['CURRENT', 'NEEDS_REVIEW'],
        },
        DialogueMessageRef: {
          type: 'object',
          additionalProperties: false,
          properties: {
            type: { type: 'string', enum: ['DIALOGUE_MESSAGE'] },
            id: { type: 'string', format: 'uuid' },
          },
          required: ['type', 'id'],
        },
        AssertionRef: {
          type: 'object',
          additionalProperties: false,
          properties: {
            type: { type: 'string', enum: ['ASSERTION'] },
            id: { type: 'string', format: 'uuid' },
          },
          required: ['type', 'id'],
        },
        ObservationRef: {
          type: 'object',
          additionalProperties: false,
          properties: {
            type: { type: 'string', enum: ['OBSERVATION'] },
            id: { type: 'string', format: 'uuid' },
          },
          required: ['type', 'id'],
        },
        EvidenceRef: {
          oneOf: [ref('DialogueMessageRef'), ref('AssertionRef'), ref('ObservationRef')],
        },
        PrimaryProblem: {
          type: 'object',
          additionalProperties: false,
          properties: {
            text: { type: 'string', minLength: 1 },
            evidenceRefs: { type: 'array', minItems: 1, items: ref('EvidenceRef') },
          },
          required: ['text', 'evidenceRefs'],
        },
        KeyFactor: {
          type: 'object',
          additionalProperties: false,
          properties: {
            text: { type: 'string', minLength: 1 },
            evidenceRefs: { type: 'array', minItems: 1, items: ref('EvidenceRef') },
          },
          required: ['text', 'evidenceRefs'],
        },
        UnknownItem: {
          type: 'object',
          additionalProperties: false,
          properties: {
            topic: { type: 'string', minLength: 1 },
            state: {
              type: 'string',
              enum: ['UNKNOWN', 'NOT_COLLECTED', 'DECLINED', 'NOT_APPLICABLE'],
            },
            evidenceRefs: { type: 'array', items: ref('EvidenceRef') },
          },
          required: ['topic', 'state', 'evidenceRefs'],
        },
        ConflictItem: {
          type: 'object',
          additionalProperties: false,
          properties: {
            topic: { type: 'string', minLength: 1 },
            conflictGroupId: { type: 'string', format: 'uuid' },
            evidenceRefs: {
              type: 'array',
              uniqueItems: true,
              items: ref('EvidenceRef'),
            },
          },
          required: ['topic'],
          anyOf: [
            { required: ['conflictGroupId'] },
            { required: ['evidenceRefs'], properties: { evidenceRefs: { minItems: 2 } } },
          ],
        },
        TextCondition: {
          type: 'object',
          additionalProperties: false,
          properties: { text: { type: 'string', minLength: 1 } },
          required: ['text'],
        },
        UserResponse: {
          type: 'object',
          additionalProperties: false,
          properties: {
            kind: { type: 'string', enum: ['CONFIRM', 'DISPUTE', 'CORRECTION'] },
            actorPersonId: { type: 'string', format: 'uuid' },
            respondedAt: { type: 'string', format: 'date-time' },
            note: { type: 'string', minLength: 1 },
          },
          required: ['kind', 'actorPersonId', 'respondedAt'],
        },
        EvidenceDependencyRef: {
          type: 'object',
          additionalProperties: false,
          properties: {
            type: { type: 'string', enum: ['EVIDENCE'] },
            evidence: ref('EvidenceRef'),
          },
          required: ['type', 'evidence'],
        },
        ConsentDependencyRef: {
          type: 'object',
          additionalProperties: false,
          properties: {
            type: { type: 'string', enum: ['CONSENT'] },
            id: { type: 'string', format: 'uuid' },
            version: { type: 'integer', minimum: 1, maximum: 2147483647 },
          },
          required: ['type', 'id'],
        },
        PackageDependencyRef: {
          type: 'object',
          additionalProperties: false,
          properties: {
            type: { type: 'string', enum: ['PACKAGE'] },
            key: { type: 'string', minLength: 1 },
            version: { type: 'string', minLength: 1 },
          },
          required: ['type', 'key', 'version'],
        },
        GoalDependencyRef: {
          oneOf: [
            ref('EvidenceDependencyRef'),
            ref('ConsentDependencyRef'),
            ref('PackageDependencyRef'),
          ],
        },
        VersionedKeyDependencyRef: {
          type: 'object',
          additionalProperties: false,
          properties: {
            type: { type: 'string', enum: ['POLICY', 'PACKAGE', 'CONTENT_VERSION'] },
            key: { type: 'string', minLength: 1 },
            version: { type: 'string', minLength: 1 },
          },
          required: ['type', 'key', 'version'],
        },
        DependencyRef: {
          oneOf: [
            ref('EvidenceDependencyRef'),
            ref('ConsentDependencyRef'),
            ref('VersionedKeyDependencyRef'),
          ],
        },
        ProblemFormulationContent: {
          type: 'object',
          additionalProperties: false,
          properties: {
            primaryProblem: ref('PrimaryProblem'),
            keyFactors: { type: 'array', items: ref('KeyFactor') },
            evidenceRefs: { type: 'array', minItems: 1, items: ref('EvidenceRef') },
            unknowns: { type: 'array', items: ref('UnknownItem') },
            conflicts: { type: 'array', items: ref('ConflictItem') },
            sceneFit: { type: 'string', minLength: 1 },
            alternativeExplanations: { type: 'array', items: ref('TextCondition') },
            reassessmentConditions: { type: 'array', items: ref('TextCondition') },
            exitConditions: { type: 'array', items: ref('TextCondition') },
            dependencyRefs: { type: 'array', items: ref('DependencyRef') },
          },
          required: [
            'primaryProblem',
            'keyFactors',
            'evidenceRefs',
            'unknowns',
            'conflicts',
            'sceneFit',
            'alternativeExplanations',
            'reassessmentConditions',
            'exitConditions',
            'dependencyRefs',
          ],
        },
        ProblemFormulation: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', format: 'uuid' },
            caseId: { type: 'string', format: 'uuid' },
            version: { type: 'integer', minimum: 1, maximum: 2147483647 },
            status: ref('ProblemFormulationStatus'),
            reviewState: ref('ProblemFormulationReviewState'),
            primaryProblem: ref('PrimaryProblem'),
            keyFactors: { type: 'array', items: ref('KeyFactor') },
            evidenceRefs: { type: 'array', minItems: 1, items: ref('EvidenceRef') },
            unknowns: { type: 'array', items: ref('UnknownItem') },
            conflicts: { type: 'array', items: ref('ConflictItem') },
            sceneFit: { type: 'string', minLength: 1 },
            alternativeExplanations: { type: 'array', items: ref('TextCondition') },
            reassessmentConditions: { type: 'array', items: ref('TextCondition') },
            exitConditions: { type: 'array', items: ref('TextCondition') },
            userResponse: { nullable: true, allOf: [ref('UserResponse')] },
            confirmedBy: { type: 'string', format: 'uuid', nullable: true },
            confirmedAt: { type: 'string', format: 'date-time', nullable: true },
            dependencyRefs: { type: 'array', items: ref('DependencyRef') },
            supersedesVersion: {
              type: 'integer',
              minimum: 1,
              maximum: 2147483647,
              nullable: true,
            },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
          required: [
            'id',
            'caseId',
            'version',
            'status',
            'reviewState',
            'primaryProblem',
            'keyFactors',
            'evidenceRefs',
            'unknowns',
            'conflicts',
            'sceneFit',
            'alternativeExplanations',
            'reassessmentConditions',
            'exitConditions',
            'userResponse',
            'confirmedBy',
            'confirmedAt',
            'dependencyRefs',
            'supersedesVersion',
            'createdAt',
            'updatedAt',
          ],
        },
        HistoricalProblemPrimary: toJsonSchema(HistoricalProblemPrimary),
        ProblemFormulationCurrentResponse: {
          type: 'object',
          additionalProperties: false,
          properties: {
            caseVersion: { type: 'integer', minimum: 1, maximum: 2147483647 },
            current: { nullable: true, allOf: [ref('ProblemFormulation')] },
          },
          required: ['caseVersion', 'current'],
        },
        ProblemFormulationResponseRequest: {
          type: 'object',
          additionalProperties: false,
          properties: { note: { type: 'string', minLength: 1 } },
        },
        ProblemFormulationContentChanges: {
          type: 'object',
          additionalProperties: false,
          minProperties: 1,
          properties: {
            primaryProblem: ref('PrimaryProblem'),
            keyFactors: { type: 'array', items: ref('KeyFactor') },
            evidenceRefs: { type: 'array', minItems: 1, items: ref('EvidenceRef') },
            unknowns: { type: 'array', items: ref('UnknownItem') },
            conflicts: { type: 'array', items: ref('ConflictItem') },
            sceneFit: { type: 'string', minLength: 1 },
            alternativeExplanations: { type: 'array', items: ref('TextCondition') },
            reassessmentConditions: { type: 'array', items: ref('TextCondition') },
            exitConditions: { type: 'array', items: ref('TextCondition') },
            dependencyRefs: { type: 'array', items: ref('DependencyRef') },
          },
        },
        ProblemFormulationCorrectionRequest: {
          type: 'object',
          additionalProperties: false,
          properties: {
            changes: ref('ProblemFormulationContentChanges'),
            note: { type: 'string', minLength: 1 },
          },
          required: ['changes'],
        },
        ProblemFormulationConflictError: {
          type: 'object',
          additionalProperties: false,
          properties: {
            code: {
              type: 'string',
              enum: [
                'CURRENT_FAMILY_AMBIGUOUS',
                'IDEMPOTENCY_PAYLOAD_MISMATCH',
                'CASE_NOT_PRIMARY',
                'CASE_PHASE_CONFLICT',
                'STALE_CASE_VERSION',
                'CASE_CLOSED',
                'SAFETY_HOLD_BLOCKED',
                'PROBLEM_FORMULATION_VERSION_CONFLICT',
                'PROBLEM_FORMULATION_STATE_CONFLICT',
                'PROBLEM_FORMULATION_DEPENDENCY_INVALID',
              ],
            },
            message: { type: 'string' },
          },
          required: ['code', 'message'],
        },
        ProblemFormulationValidationError: {
          type: 'object',
          additionalProperties: false,
          properties: {
            code: {
              type: 'string',
              enum: ['VALIDATION_ERROR', 'PROBLEM_FORMULATION_EVIDENCE_INVALID'],
            },
            message: { type: 'string' },
          },
          required: ['code', 'message'],
        },
      },
    },
  };
}
