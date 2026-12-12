/**
 * Error handler: single toHttpError() mapping.
 * Per plan.md D-6.2: unified error body, no target field leakage.
 */

import type { FastifyReply, FastifyRequest } from 'fastify';

export interface HttpError {
  statusCode: number;
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

const ERROR_MAP: Record<string, number> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FAMILY_MEMBER: 403,
  NOT_FAMILY_MANAGER: 403,
  FAMILY_MANAGER_MUST_BE_ADULT: 403,
  AGE_BAND_UNKNOWN: 403,
  GUARDIAN_CONSENT_REQUIRED: 403,
  GUARDIAN_CONSENT_REVOKED: 403,
  NOT_GUARDIAN: 403,
  GUARDIAN_CONSENT_ALREADY_BOUND: 403,
  GUARDIAN_CONSENT_EXPIRED: 403,
  GUARDIAN_CONSENT_NOTICE_MISMATCH: 403,
  // Frozen GateReason values (contracts/consent-onboarding.md §7)
  PROFILE_MISSING: 403,
  GUARDIAN_MISSING: 403,
  GUARDIAN_MISMATCH: 403,
  CONSENT_SUBJECT_MISMATCH: 403,
  NOTICE_VERSION_MISMATCH: 403,
  CURRENT_FAMILY_NOT_FOUND: 404,
  CURRENT_FAMILY_AMBIGUOUS: 409,
  CASE_NOT_FOUND: 404,
  DATA_REQUEST_SCOPE_NOT_FOUND: 404,
  DATA_REQUEST_NOT_FOUND: 404,
  DATA_RIGHTS_CASE_UNAVAILABLE: 404,
  DATA_REQUEST_CLAIM_CONFLICT: 409,
  DATA_REQUEST_CASE_CONTEXT_CONFLICT: 409,
  CASE_ACCESS_DENIED: 403,
  // Slice 7 — SwitchPrimaryCase state conflicts (not validation).
  CASE_ALREADY_PRIMARY: 409,
  CASE_CLOSED: 409,
  SAFETY_HOLD_BLOCKED: 409,
  STALE_PRIMARY_VIEW: 409,
  // Slice 8 Problem Formulation Core.
  CASE_NOT_PRIMARY: 409,
  CASE_PHASE_CONFLICT: 409,
  CASE_NOT_OPEN: 409,
  STALE_CASE_VERSION: 409,
  PROBLEM_FORMULATION_VERSION_CONFLICT: 409,
  PROBLEM_FORMULATION_STATE_CONFLICT: 409,
  PROBLEM_FORMULATION_DEPENDENCY_INVALID: 409,
  PROBLEM_FORMULATION_EVIDENCE_INVALID: 422,
  TRACEABLE_PROBLEM_STATEMENT_REQUIRED: 422,
  // Slice 9 — Safety control foundation (plan §14). No 5xx for expected
  // Safety business outcomes; production resolver unavailability is a
  // fail-closed 403, never a success or a 500.
  SAFETY_HOLD_ALREADY_ACTIVE: 409,
  SAFETY_PRECHECK_STALE: 409,
  SAFETY_PRECHECK_INVALID: 422,
  SAFETY_REVIEW_EVIDENCE_INVALID: 422,
  SAFETY_RESOLUTION_AUTHORITY_DENIED: 403,
  SAFETY_RESOLUTION_AUTHORITY_UNAVAILABLE: 403,
  SAFETY_HOLD_REQUIRED: 409,
  // Slice 4 participation.
  PARTICIPATION_ALREADY_EXISTS: 409,
  PARTICIPATION_TARGET_INELIGIBLE: 403,
  INVITATION_NOT_AVAILABLE: 404,
  PARTICIPATION_NOT_FOUND: 404,
  PARTICIPATION_STATE_CONFLICT: 409,
  // Slice 12 Digital Use Assessment Runtime.
  SCENE_NODE_NOT_FOUND: 404,
  SCENE_NODE_UNREACHABLE: 409,
  SCENE_PACKAGE_MISMATCH: 409,
  STALE_SCENE_PACKAGE: 409,
  STALE_NODE_REVISION: 409,
  STALE_SELECTION_REVISION: 409,
  STALE_TARGET_REVISION: 409,
  TARGET_SELECTION_INVALID: 422,
  TARGET_CODE_INVALID: 422,
  TARGET_NOT_SELECTED: 409,
  TARGET_SCOPE_INVALID: 403,
  TARGET_SELECTION_STATE_INVALID: 409,
  FEASIBILITY_NOT_APPLICABLE: 409,
  FAMILY_ALLIANCE_ENTRY_BLOCKED: 409,
  PROBLEM_FORMULATION_REQUIRED: 409,
  CONSENT_BLOCKED: 409,
  DEPENDENCY_UNAVAILABLE: 503,
  SCENE_RESPONSE_INVALID: 422,
  SCENE_ROUTE_BLOCKED: 409,
  SCENE_ROUTE_UNRESOLVED: 409,
  INTEGRATED_TRIAGE_INSUFFICIENT: 409,
  INTEGRATED_TRIAGE_BLOCKED: 409,
  SUPPLEMENTAL_ASSESSMENT_CONSENT_REQUIRED: 409,
  SUPPLEMENTAL_ASSESSMENT_CONSENT_DECLINED: 409,
  APPROVED_INSTRUMENT_UNAVAILABLE: 409,
  DOWNSTREAM_RUNTIME_UNAVAILABLE: 409,
  COMPLIANCE_BLOCKED: 409,
  // Slice 14 — bounded phone-use Contract / Roleplay runtime.
  PHONE_USE_CONTRACT_NOT_FOUND: 404,
  PHONE_USE_CONTRACT_UNAUTHORIZED: 403,
  PHONE_USE_CONTRACT_INVALID_PAYLOAD: 422,
  PHONE_USE_CONTRACT_QUIZ_NOT_PASSED: 409,
  PHONE_USE_CONTRACT_MISSING_CONFIRMATION: 409,
  PHONE_USE_CONTRACT_INVALID_CONFIRMATION_SOURCE: 403,
  PHONE_USE_CONTRACT_STALE_REVISION: 409,
  PHONE_USE_CONTRACT_CONTENT_STALE: 409,
  PHONE_USE_CONTRACT_ILLEGAL_ENTRY: 409,
  PHONE_USE_CONTRACT_CONSENT_BLOCKED: 409,
  PHONE_USE_CONTRACT_COMPLIANCE_BLOCKED: 409,
  PHONE_USE_CONTRACT_SAFETY_BLOCKED: 409,
  PHONE_USE_CONTRACT_PACKAGE_DRIFT: 409,
  DOWNSTREAM_AI_UNAVAILABLE: 409,
  PHONE_USE_ROLEPLAY_DOWNSTREAM_UNAVAILABLE: 409,
  PHONE_USE_FOLLOWUP_DOWNSTREAM_UNAVAILABLE: 409,
  // Slice 35 Referral (frozen error mapping).
  REFERRAL_NOT_FOUND: 404,
  REFERRAL_VERSION_CONFLICT: 409,
  REFERRAL_STATE_CONFLICT: 409,
  REFERRAL_RESOURCE_UNAVAILABLE: 409,
  REFERRAL_EVIDENCE_INVALID: 422,
  // Slice 006 identity binding.
  WECHAT_AUTH_FAILED: 401,
  BINDING_CONTEXT_INVALID: 401,
  BINDING_NOT_FOUND: 404,
  BINDING_STATE_CONFLICT: 409,
  VALIDATION_ERROR: 422,
  AGE_BAND_SOURCE_NOT_ALLOWED: 422,
  IDEMPOTENCY_PAYLOAD_MISMATCH: 409,
  FAMILY_ALREADY_OWNED: 409,
  MEMBER_ALREADY_EXISTS: 409,
  GUARDIAN_CONSENT_ALREADY_GRANTED: 409,
  GUARDIAN_CONSENT_STALE: 409,
};

export function toHttpError(code: string, message?: string, details?: Record<string, unknown>): HttpError {
  const statusCode = ERROR_MAP[code] ?? 500;
  return {
    statusCode,
    code,
    message: message ?? code,
    ...(details ? { details } : {}),
  };
}

/**
 * Whitelist-only logging for unexpected/5xx failures.
 *
 * `pg` errors can carry SQL fragments, parameter values, request-derived
 * detail and stack frames, so neither the error object nor its message,
 * detail, query or parameters are logged. Only non-sensitive routing metadata
 * plus a strictly validated SQLSTATE are recorded.
 */
function logUnexpected(req: FastifyRequest, err: Error) {
  const rawCode = (err as { code?: unknown }).code;
  const sqlstate =
    typeof rawCode === 'string' && /^[0-9A-Z]{5}$/.test(rawCode) ? rawCode : undefined;
  req.log.error(
    {
      requestId: req.id,
      method: req.method,
      route: req.routeOptions?.url ?? null,
      ...(sqlstate ? { sqlstate } : {}),
    },
    'unhandled request error'
  );
}

/** The only body shape for unexpected/infrastructure 5xx failures. */
function genericInternalError(reply: FastifyReply) {
  return reply.status(500).send({
    code: 'INTERNAL_ERROR',
    message: 'An internal error occurred',
  });
}

function isExplicitOperational5xx(httpErr: HttpError): boolean {
  // Slice 13 Frozen Spec requires dependency unavailability to remain
  // distinguishable from infrastructure failure. Keep this whitelist narrow:
  // every other 5xx still uses the generic redacted INTERNAL_ERROR envelope.
  return httpErr.statusCode === 503 && httpErr.code === 'DEPENDENCY_UNAVAILABLE';
}

const phoneContractAndRoleplayCommands = new Set([
  'POST /api/v1/cases/:id/digital-use/contract/drafts',
  'PATCH /api/v1/cases/:id/digital-use/contract/drafts/:version',
  'POST /api/v1/cases/:id/digital-use/contract/:version/confirm',
  'POST /api/v1/cases/:id/digital-use/contract/:version/revise',
  'POST /api/v1/cases/:id/digital-use/contract/:version/review',
  'POST /api/v1/cases/:id/digital-use/roleplays',
  'POST /api/v1/cases/:id/digital-use/roleplays/:sessionId/turns',
  'POST /api/v1/cases/:id/digital-use/roleplays/:sessionId/rate',
  'POST /api/v1/cases/:id/digital-use/roleplays/:sessionId/select',
]);

// Group I wires the household commands. Staff commands remain reserved.
const referralCommands = new Set([
  'POST /api/v1/cases/:id/referrals',
  'POST /api/v1/cases/:id/referrals/:referralId/accept',
  'POST /api/v1/cases/:id/referrals/:referralId/decline',
  'POST /api/v1/staff/cases/:id/referrals/:referralId/contacted',
  'POST /api/v1/staff/cases/:id/referrals/:referralId/connected',
  'POST /api/v1/staff/cases/:id/referrals/:referralId/unreachable',
]);

const dataRequestCreateCommand = 'POST /api/v1/data-requests';

const dataRequestClaimCommand = 'POST /api/v1/staff/cases/:caseId/data-requests/:requestId/claim';

const strictJsonCommands = new Set([
  dataRequestClaimCommand,
  dataRequestCreateCommand,
  'POST /api/v1/cases',
  'POST /api/v1/cases/:id/messages',
  'POST /api/v1/cases/:id/switch-primary',
  'POST /api/v1/cases/:id/participation-invites',
  'POST /api/v1/participation-invites/:token/accept',
  'POST /api/v1/participations/:id/decline',
  'POST /api/v1/participations/:id/withdraw',
  'POST /api/v1/cases/:id/assessments',
  'POST /api/v1/cases/:id/scene/nodes/:nodeCode/responses',
  ...referralCommands,
  ...phoneContractAndRoleplayCommands,
]);

export function errorHandler(err: Error, req: FastifyRequest, reply: FastifyReply) {
  // Fastify parses JSON before route schema validation. Apply the same public
  // error to parser failures covered by each command's validation contract.
  const command = `${req.method} ${req.routeOptions?.url ?? req.url}`;
  const parserCode = (err as NodeJS.ErrnoException).code;
  if (
    ((command === dataRequestCreateCommand || command === dataRequestClaimCommand) &&
      (parserCode === 'FST_ERR_CTP_INVALID_MEDIA_TYPE' || parserCode === 'FST_ERR_CTP_BODY_TOO_LARGE')) ||
    (parserCode === 'FST_ERR_CTP_INVALID_JSON_BODY' && strictJsonCommands.has(command)) ||
    (parserCode === 'FST_ERR_CTP_EMPTY_JSON_BODY' &&
      (phoneContractAndRoleplayCommands.has(command) || referralCommands.has(command) || command === dataRequestCreateCommand))
  ) {
    return reply.status(422).send({
      code: 'VALIDATION_ERROR',
      message: 'Invalid request body',
    });
  }

  // Route schema validation failures surface as Fastify 400s. The frozen
  // contract maps every schema violation to `422 VALIDATION_ERROR` with a
  // single body shape (no leaked field details).
  if ('validation' in err) {
    return reply.status(422).send({
      code: 'VALIDATION_ERROR',
      message: 'Invalid request body',
    });
  }

  if ('statusCode' in err && 'code' in err) {
    const httpErr = err as unknown as HttpError;
    // 4xx and the one explicitly frozen operational 503 keep their stable
    // contract code. Unknown/infrastructure 5xx — including typed
    // INTERNAL_ERROR invariant branches — remain redacted to generic 500.
    if (httpErr.statusCode < 500 || isExplicitOperational5xx(httpErr)) {
      return reply.status(httpErr.statusCode).send({
        code: httpErr.code,
        message: httpErr.message,
        ...(httpErr.details ? { details: httpErr.details } : {}),
      });
    }
    logUnexpected(req, err);
    return genericInternalError(reply);
  }

  logUnexpected(req, err);
  return genericInternalError(reply);
}
