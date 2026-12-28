import { installHttpObservability } from './http-observability.js';
import Fastify from 'fastify';
import helmet from '@fastify/helmet';
import pg from 'pg';
import { configPlugin } from './plugins/config.js';
import { registerAuthPlugin } from './plugins/auth.js';
import { errorHandler, toHttpError } from './plugins/error-handler.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerServiceEntryRoute } from './routes/service-entry.js';
import { registerMeRoutes } from './routes/me.js';
import { sweepOwnReturnExports } from '@xiaoshuyin/domain';
import { registerDataRequestRoutes } from './routes/data-requests.js';
import type { ReplayStore } from './services/deletion-replay-ledger.js';
import { registerStaffAuthorityRoutes } from './staff-authority/routes.js';
import type { StaffTargetSelectionSource } from './staff-authority/target-selection.js';
import { registerFamilyRoutes } from './routes/families.js';
import { registerMemberRoutes } from './routes/members.js';
import { registerComplianceRoutes } from './routes/compliance.js';
import { registerConsentRoutes } from './routes/consents.js';
import { registerCaseRoutes } from './routes/cases.js';
import { registerCaseClosureRoute } from './routes/case-closure.js';
import { registerCaseRecurrenceRoute } from './routes/case-recurrence.js';
import { registerIdentityBindingRoutes } from './routes/identity-bindings.js';
import { registerMessageRoutes } from './routes/messages.js';
import { registerParticipationRoutes } from './routes/participations.js';
import { registerProblemFormulationRoutes } from './routes/problem-formulations.js';
import { registerGoalRoutes } from './routes/goals.js';
import { registerReferralRoutes } from './routes/referrals.js';
import { registerCaregiverActionPlanRoutes } from './routes/caregiver-action-plan.js';
import { registerDigitalUseAssessmentRoutes } from './routes/digital-use-assessment.js';
import { createA2001FirstAnswerAuthority, type IntakeQuestionConsumer, type A1000ProfessionalContentSource } from './services/digital-use-assessment.js';
import { registerDigitalUsePhoneContractRoutes } from './routes/digital-use-phone-contract.js';
import { validatorCompiler, serializerCompiler } from 'fastify-type-provider-zod';
import { createWechatProvider, loadRuntimeConfig, type RuntimeConfig } from './runtime-env.js';
import { requireConsentRuntimeDependencies } from '@xiaoshuyin/compliance';
import type { WechatAuthProvider } from './auth/wechat-provider.js';
import { Slice4InvitationPort } from './identity-binding/invitation-slice4-adapter.js';
import type { InvitationResolutionPort } from './identity-binding/invitation-port.js';
import type { PhoneUseStaticProfessionalContentAuthority } from './services/digital-use-phone-contract.js';
import type {
  RoleplayAdapter,
  RoleplayModelPromptAuthorityProvider,
  RoleplayProfessionalContentAuthority,
} from './services/digital-use-roleplay-adapter.js';
import type { ProfessionalReviewContentProvider } from './services/digital-use-review-professional-content.js';
import {
  caseIdempotencyKeyBytes,
  createProductionSafetyResolutionAuthoritySource,
  getAccountById, getCaseForUpdate, lockFamilyForPrimaryDecision,
  getCaseById,
  getReservedIdempotency,
  hashPayload,
  runSafetyPrecheck,
  SafetyError,
  type ApprovedPolicyIdentity,
  type ApprovedRuleEvaluation,
  type OpaqueEvidenceReference,
  type ReferralResourceSource,
  type ReferralEvidenceSource,
  type SafetyCaseSnapshot,
} from '@xiaoshuyin/domain';
import { CasePhase, CaseStatus } from '@xiaoshuyin/contracts';
import { lockSavedMessageProfile, readSavedHoldTrace } from '../../../../packages/domain/src/safety/saved-message.js';
import { verifyToken, type TokenPayload } from './auth/session-token.js';
import { hasAuthenticatedSessionAuthority } from './auth/account-authority.js';
import { assertIdentityContextMatches, setFamilyContext, withIdentityTransaction, withRlsTransaction } from './db/tx.js';
import { withDrizzleIdentityTransaction } from './db/drizzle-tx.js';
import { requireCurrentFamily } from './family-context.js';
import { requireFamilyAction } from './authz.js';
import {
  ENTER_SAFETY_HOLD_COMMAND, buildEnterRequestHash, savedMessageKeyBytes,
  enterSafetyHold,
} from './safety/enter-safety-hold.js';
import {
  RESOLVE_RISK_COMMAND,
  resolveRisk,
} from './safety/resolve-risk.js';


/**
 * Phase 5 / C2 — narrow internal Safety production-entry authority seam.
 *
 * Production deliberately defaults to UNAVAILABLE until D6 supplies a real,
 * approved deterministic Safety rule asset. No HTTP route can inject a
 * decision, trusted identity, risk boolean, or resolver capability.
 */
export interface SafetyProductionAuthorityProvider {
  currentPolicyIdentity(input: {
    readonly caseId: string;
  }): Promise<ApprovedPolicyIdentity | null>;
  evaluate(input: {
    readonly case: SafetyCaseSnapshot;
    readonly trustedPolicyIdentity: ApprovedPolicyIdentity;
  }): Promise<ApprovedRuleEvaluation | null>;
}

const unavailableProductionSafetyAuthorityProvider:
  SafetyProductionAuthorityProvider = Object.freeze({
    async currentPolicyIdentity() {
      return null;
    },
    async evaluate() {
      return null;
    },
  });

export type SafetyProductionEntryResult =
  | { kind: 'ALLOW'; caseId: string; caseVersion: number }
  | { kind: 'ALREADY_HELD'; caseId: string; caseVersion: number }
  | { kind: 'ENTER_HOLD'; status: number; body: unknown };

export interface SafetyProductionActor {
  readonly accountId: string;
  readonly personId: string;
}

export interface SafetyProductionEntryInput {
  readonly actor: SafetyProductionActor;
  readonly caseId: string;
  readonly operationKey: string;
}

export interface SafetyProductionResolveInput {
  readonly actor: SafetyProductionActor;
  readonly caseId: string;
  readonly operationKey: string;
  readonly expectedCaseVersion: number;
  readonly reviewEvidenceRefs: OpaqueEvidenceReference[];
}

export interface SafetyProductionService {
  enter(input: SafetyProductionEntryInput): Promise<SafetyProductionEntryResult>;
  resolve(input: SafetyProductionResolveInput): Promise<{ status: number; body: unknown }>;
}

const SAFETY_CASE_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFETY_POLICY_IDENTITY_KEYS = [
  'policyRef',
  'policyVersion',
  'ruleRef',
  'ruleVersion',
] as const;
const SAFETY_ENTRY_INPUT_KEYS = new Set(['actor', 'caseId', 'operationKey']);
const SAFETY_RESOLVE_INPUT_KEYS = new Set([
  'actor',
  'caseId',
  'operationKey',
  'expectedCaseVersion',
  'reviewEvidenceRefs',
]);

function requireSafetyInputRecord(
  value: unknown,
  expectedKeys: ReadonlySet<string>
): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new SafetyError('SAFETY_PRECHECK_INVALID', 'invalid Safety production input');
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (
    keys.length !== expectedKeys.size ||
    keys.some((key) => !expectedKeys.has(key))
  ) {
    throw new SafetyError('SAFETY_PRECHECK_INVALID', 'invalid Safety production input');
  }
  return record;
}

function requireSafetyActor(value: unknown): SafetyProductionActor {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new SafetyError('SAFETY_PRECHECK_INVALID', 'invalid Safety actor');
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record['accountId'] !== 'string' ||
    record['accountId'].trim() === '' ||
    typeof record['personId'] !== 'string' ||
    record['personId'].trim() === ''
  ) {
    throw new SafetyError('SAFETY_PRECHECK_INVALID', 'invalid Safety actor');
  }
  return {
    accountId: record['accountId'],
    personId: record['personId'],
  };
}

function requireSafetyCaseId(value: unknown): string {
  if (typeof value !== 'string') safetyCaseNotFound();
  const caseId = value.toLowerCase();
  if (!SAFETY_CASE_ID_PATTERN.test(caseId)) safetyCaseNotFound();
  return caseId;
}

function safetyCaseNotFound(): never {
  const mapped = toHttpError('CASE_NOT_FOUND', 'Case not found');
  throw Object.assign(new Error(mapped.message), mapped);
}

function safetyOperationKey(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value !== value.trim() ||
    value.length < 8 ||
    value.length > 200
  ) {
    throw new SafetyError('SAFETY_PRECHECK_INVALID', 'invalid Safety operation key');
  }
  return value;
}

function requireApprovedPolicyIdentity(value: unknown): ApprovedPolicyIdentity {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new SafetyError('SAFETY_PRECHECK_INVALID', 'trusted Safety policy identity unavailable');
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const expected = [...SAFETY_POLICY_IDENTITY_KEYS].sort();
  if (
    keys.length !== expected.length ||
    keys.some((key, index) => key !== expected[index])
  ) {
    throw new SafetyError('SAFETY_PRECHECK_INVALID', 'trusted Safety policy identity malformed');
  }
  for (const key of SAFETY_POLICY_IDENTITY_KEYS) {
    if (typeof record[key] !== 'string' || (record[key] as string).trim() === '') {
      throw new SafetyError('SAFETY_PRECHECK_INVALID', 'trusted Safety policy identity malformed');
    }
  }
  return {
    policyRef: record['policyRef'] as string,
    policyVersion: record['policyVersion'] as string,
    ruleRef: record['ruleRef'] as string,
    ruleVersion: record['ruleVersion'] as string,
  };
}

async function currentTrustedSafetyIdentity(
  authority: SafetyProductionAuthorityProvider,
  caseId: string
): Promise<ApprovedPolicyIdentity> {
  let identity: ApprovedPolicyIdentity | null;
  try {
    identity = await authority.currentPolicyIdentity({ caseId });
  } catch {
    throw new SafetyError('SAFETY_PRECHECK_INVALID', 'trusted Safety policy identity unavailable');
  }
  return requireApprovedPolicyIdentity(identity);
}

function sameSafetyIdentity(
  left: ApprovedPolicyIdentity,
  right: ApprovedPolicyIdentity
): boolean {
  return SAFETY_POLICY_IDENTITY_KEYS.every((key) => left[key] === right[key]);
}

function internalSafetyError(message: string): never {
  const mapped = toHttpError('INTERNAL_ERROR', message);
  throw Object.assign(new Error(mapped.message), mapped);
}

/**
 * C2 retry bridge over the existing command idempotency store.
 *
 * A completed CASE_ENTER_SAFETY_HOLD operation must replay even when the Case
 * is now held or has subsequently been resolved. We read only the existing
 * command reservation; no second idempotency record or persistence owner is
 * introduced. Current identity, Family membership and Case visibility
 * are rechecked before the stored response is returned.
 */
async function readCompletedEnterSafetyHoldReplay(
  pool: pg.Pool,
  input: {
    actor: SafetyProductionActor;
    caseId: string;
    operationKey: string;
  }
): Promise<Extract<SafetyProductionEntryResult, { kind: 'ENTER_HOLD' }> | null> {
  const lookup = await withIdentityTransaction(
    pool,
    { accountId: input.actor.accountId, purpose: 'FAMILY_MANAGEMENT' },
    async (tx) => {
      const row = await getReservedIdempotency(tx, {
        actorAccountId: input.actor.accountId,
        commandType: ENTER_SAFETY_HOLD_COMMAND,
        keyBytes: caseIdempotencyKeyBytes(input.operationKey),
        legacyKeyText: null,
      });
      if (row === null) return null;
      const familyId = await requireCurrentFamily(tx, input.actor.personId);
      return { row, familyId };
    }
  );
  if (lookup === null) return null;

  if (lookup.row.response_status === 0) {
    internalSafetyError('Safety idempotency slot incomplete');
  }

  return withRlsTransaction(
    pool,
    {
      familyId: lookup.familyId,
      accountId: input.actor.accountId,
      personId: input.actor.personId,
      purpose: 'FAMILY_MANAGEMENT',
    },
    async (tx) => {
      const caseRow = await getCaseById(tx, input.caseId);
      if (!caseRow || caseRow.family_id !== lookup.familyId) safetyCaseNotFound();

      // Safety entry is a server-owned transition, not Manager CASE_READ.
      // withRlsTransaction verifies Account/Person and current Family membership;
      // the visible Case must still belong to that exact Family.

      const body = lookup.row.response_body;
      if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        internalSafetyError('Safety idempotency replay body invalid');
      }
      const replayCaseId = (body as Record<string, unknown>)['caseId'];
      if (typeof replayCaseId !== 'string') {
        internalSafetyError('Safety idempotency replay Case identity missing');
      }
      if (replayCaseId.toLowerCase() !== input.caseId) {
        const mapped = toHttpError(
          'IDEMPOTENCY_PAYLOAD_MISMATCH',
          'Idempotency payload mismatch'
        );
        throw Object.assign(new Error(mapped.message), mapped);
      }

      return {
        kind: 'ENTER_HOLD',
        status: lookup.row.response_status,
        body,
      };
    }
  );
}


const SAFETY_REVIEW_EVIDENCE_KINDS = new Set([
  'ASSERTION',
  'OBSERVATION',
  'MESSAGE',
]);

function normalizeSafetyReviewEvidenceRefs(
  value: unknown,
  failure: 'CALLER' | 'TRACE'
): OpaqueEvidenceReference[] {
  if (!Array.isArray(value) || value.length === 0) {
    if (failure === 'CALLER') {
      const mapped = toHttpError('SAFETY_REVIEW_EVIDENCE_INVALID');
      throw Object.assign(new Error(mapped.message), mapped);
    }
    internalSafetyError('Safety resolution replay evidence trace invalid');
  }

  return value.map((entry) => {
    if (
      typeof entry !== 'object' ||
      entry === null ||
      Array.isArray(entry) ||
      typeof (entry as Record<string, unknown>)['kind'] !== 'string' ||
      typeof (entry as Record<string, unknown>)['ref'] !== 'string'
    ) {
      if (failure === 'CALLER') {
        const mapped = toHttpError('SAFETY_REVIEW_EVIDENCE_INVALID');
        throw Object.assign(new Error(mapped.message), mapped);
      }
      internalSafetyError('Safety resolution replay evidence trace invalid');
    }

    const kind = (entry as Record<string, unknown>)['kind'] as string;
    const ref = ((entry as Record<string, unknown>)['ref'] as string).toLowerCase();
    if (!SAFETY_REVIEW_EVIDENCE_KINDS.has(kind) || !SAFETY_CASE_ID_PATTERN.test(ref)) {
      if (failure === 'CALLER') {
        const mapped = toHttpError('SAFETY_REVIEW_EVIDENCE_INVALID');
        throw Object.assign(new Error(mapped.message), mapped);
      }
      internalSafetyError('Safety resolution replay evidence trace invalid');
    }
    return { kind, ref };
  });
}

function sortedSafetyReviewEvidenceRefs(refs: OpaqueEvidenceReference[]) {
  return [...refs]
    .map((reference) => ({ kind: reference.kind, ref: reference.ref }))
    .sort((a, b) => `${a.kind}:${a.ref}`.localeCompare(`${b.kind}:${b.ref}`));
}

interface ResolveReplayTraceRow {
  id: string;
  decision_case_version: number;
  evidence_refs: unknown;
  resolution_authority_ref: string | null;
  policy_ref: string | null;
  policy_version: string | null;
  rule_ref: string | null;
  rule_version: string | null;
}

/**
 * C2 retry bridge for the existing ResolveRisk command.
 *
 * The existing idempotency row remains the sole operation record. A completed
 * resolution can be replayed even if the approved Safety policy has since
 * changed or D6 authority is temporarily unavailable, but only after the
 * actor's CURRENT Staff SAFETY_RESOLVE + exact-Case assignment is verified.
 *
 * Original caller inputs are validated against the immutable RISK_RESOLVED
 * trace plus its linked HOLD_ENTERED identity, which reconstructs the exact
 * request hash written by ResolveRisk without trusting a newly fetched policy.
 */
async function readCompletedResolveRiskReplay(
  pool: pg.Pool,
  input: {
    actor: SafetyProductionActor;
    caseId: string;
    operationKey: string;
    expectedCaseVersion: number;
    reviewEvidenceRefs: OpaqueEvidenceReference[];
  }
): Promise<{ status: number; body: unknown } | null> {
  return withDrizzleIdentityTransaction(
    pool,
    {
      accountId: input.actor.accountId,
      personId: input.actor.personId,
      purpose: 'SAFETY_RESOLUTION',
    },
    async (_tx, client) => {
      const reservation = await getReservedIdempotency(client, {
        actorAccountId: input.actor.accountId,
        commandType: RESOLVE_RISK_COMMAND,
        keyBytes: caseIdempotencyKeyBytes(input.operationKey),
        legacyKeyText: null,
      });
      if (reservation === null) return null;
      if (reservation.response_status === 0) {
        internalSafetyError('Safety resolution idempotency slot incomplete');
      }

      // A replay never trusts historical Staff authority. The current
      // production source must still verify active Account + GLOBAL grant +
      // exact current CASE assignment before any stored result is returned.
      const authoritySource = createProductionSafetyResolutionAuthoritySource({
        async query(text, values) {
          const result = await client.query(text, values);
          return { rows: result.rows };
        },
      });
      const authority = await authoritySource.resolve({
        caseId: input.caseId,
        accountId: input.actor.accountId,
        personId: input.actor.personId,
      });
      if (authority.status === 'UNAVAILABLE') {
        const mapped = toHttpError('SAFETY_RESOLUTION_AUTHORITY_UNAVAILABLE');
        throw Object.assign(new Error(mapped.message), mapped);
      }
      if (authority.status === 'DENIED') {
        const mapped = toHttpError('SAFETY_RESOLUTION_AUTHORITY_DENIED');
        throw Object.assign(new Error(mapped.message), mapped);
      }

      await requireFamilyAction(client, {
        accountId: input.actor.accountId,
        personId: input.actor.personId,
        familyId: authority.familyId,
        action: 'CASE_RESOLVE_RISK',
        purpose: 'SAFETY_RESOLUTION',
        resource: {
          type: 'CASE',
          familyId: authority.familyId,
          caseId: input.caseId,
        },
        caseId: input.caseId,
        safetyResolution: {
          verified: true,
          authorityRef: authority.authorityRef,
          capability: authority.capability,
          capabilityGrantId: authority.capabilityGrantId,
          assignmentId: authority.assignmentId,
          familyId: authority.familyId,
          caseId: authority.caseId,
          accountId: authority.accountId,
          personId: authority.personId,
        },
      });

      const body = reservation.response_body;
      if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        internalSafetyError('Safety resolution replay body invalid');
      }
      const bodyRecord = body as Record<string, unknown>;
      const replayCaseId = bodyRecord['caseId'];
      const riskEventId = bodyRecord['riskEventId'];
      if (
        typeof replayCaseId !== 'string' ||
        replayCaseId.toLowerCase() !== input.caseId ||
        typeof riskEventId !== 'string' ||
        !SAFETY_CASE_ID_PATTERN.test(riskEventId)
      ) {
        const mapped = toHttpError(
          'IDEMPOTENCY_PAYLOAD_MISMATCH',
          'Idempotency payload mismatch'
        );
        throw Object.assign(new Error(mapped.message), mapped);
      }

      const { rows } = await client.query<ResolveReplayTraceRow>(
        `SELECT
           resolved.id::text AS id,
           resolved.decision_case_version,
           resolved.evidence_refs,
           resolved.resolution_authority_ref,
           hold.policy_ref,
           hold.policy_version,
           hold.rule_ref,
           hold.rule_version
         FROM risk_events resolved
         JOIN risk_events hold
           ON hold.id = resolved.resolution_of_risk_event_id
          AND hold.case_id = resolved.case_id
          AND hold.family_id = resolved.family_id
        WHERE resolved.id = $1
          AND resolved.case_id = $2
          AND resolved.family_id = $3
          AND resolved.actor_account_id = $4
          AND resolved.event_kind = 'RISK_RESOLVED'
          AND hold.event_kind = 'HOLD_ENTERED'`,
        [riskEventId, input.caseId, authority.familyId, input.actor.accountId]
      );
      const trace = rows[0];
      if (
        rows.length !== 1 ||
        !trace ||
        !Number.isInteger(trace.decision_case_version) ||
        trace.decision_case_version < 1 ||
        typeof trace.resolution_authority_ref !== 'string' ||
        trace.resolution_authority_ref.trim() === '' ||
        typeof trace.policy_ref !== 'string' ||
        trace.policy_ref.trim() === '' ||
        typeof trace.policy_version !== 'string' ||
        trace.policy_version.trim() === '' ||
        typeof trace.rule_ref !== 'string' ||
        trace.rule_ref.trim() === '' ||
        typeof trace.rule_version !== 'string' ||
        trace.rule_version.trim() === ''
      ) {
        internalSafetyError('Safety resolution replay trace invalid');
      }

      const persistedEvidence = normalizeSafetyReviewEvidenceRefs(
        trace.evidence_refs,
        'TRACE'
      );
      const replayHash = hashPayload({
        familyId: authority.familyId,
        caseId: input.caseId,
        expectedCaseVersion: input.expectedCaseVersion,
        reviewEvidenceRefs: sortedSafetyReviewEvidenceRefs(input.reviewEvidenceRefs),
        authorityRef: trace.resolution_authority_ref,
        trustedPolicyIdentity: {
          policyRef: trace.policy_ref,
          policyVersion: trace.policy_version,
          ruleRef: trace.rule_ref,
          ruleVersion: trace.rule_version,
        },
      });

      // The trace is also checked independently so a corrupted reservation
      // cannot make different caller inputs appear equal by accident.
      const callerEvidence = sortedSafetyReviewEvidenceRefs(input.reviewEvidenceRefs);
      const storedEvidence = sortedSafetyReviewEvidenceRefs(persistedEvidence);
      if (
        trace.decision_case_version !== input.expectedCaseVersion ||
        JSON.stringify(callerEvidence) !== JSON.stringify(storedEvidence) ||
        reservation.request_hash !== replayHash
      ) {
        const mapped = toHttpError(
          'IDEMPOTENCY_PAYLOAD_MISMATCH',
          'Idempotency payload mismatch'
        );
        throw Object.assign(new Error(mapped.message), mapped);
      }

      return {
        status: reservation.response_status,
        body,
      };
    }
  );
}

async function readSafetyCaseSnapshot(
  pool: pg.Pool,
  actor: SafetyProductionActor,
  rawCaseId: string
): Promise<SafetyCaseSnapshot> {
  const caseId = rawCaseId.toLowerCase();
  if (!SAFETY_CASE_ID_PATTERN.test(caseId)) safetyCaseNotFound();

  const familyId = await withIdentityTransaction(
    pool,
    { accountId: actor.accountId, purpose: 'FAMILY_MANAGEMENT' },
    (tx) => requireCurrentFamily(tx, actor.personId)
  );

  return withRlsTransaction(
    pool,
    {
      familyId,
      accountId: actor.accountId,
      personId: actor.personId,
      purpose: 'FAMILY_MANAGEMENT',
    },
    async (tx) => {
      // Finding #14: Server-owned Safety snapshot reading must not depend on
      // Family Manager business authority (CASE_READ). Safety evaluation is a system
      // authority seam scoped by verified family membership.
      const row = await getCaseById(tx, caseId);
      if (!row || row.family_id !== familyId) safetyCaseNotFound();
      return {
        caseId: row.id,
        status: row.status,
        version: row.version,
      };
    }
  );
}

/**
 * Internal-only production entry:
 * server-owned Case snapshot + current trusted identity + approved evaluator
 * output -> runSafetyPrecheck() -> existing EnterSafetyHold command.
 *
 * The operation key is forwarded unchanged so retries reuse the command's
 * existing idempotency contract. This function never writes Safety state.
 */
async function runSafetyProductionEntryWithAuthority(
  pool: pg.Pool,
  input: SafetyProductionEntryInput,
  authority: SafetyProductionAuthorityProvider
): Promise<SafetyProductionEntryResult> {
  const parsed = requireSafetyInputRecord(input, SAFETY_ENTRY_INPUT_KEYS);
  const actor = requireSafetyActor(parsed['actor']);
  const operationKey = safetyOperationKey(parsed['operationKey']);
  const caseId = requireSafetyCaseId(parsed['caseId']);

  // A retry of a completed command is decided before current-state evaluation,
  // because the Case may already be held or may have been resolved since the
  // original response was persisted. The existing idempotency reservation is
  // still the only operation record.
  const replay = await readCompletedEnterSafetyHoldReplay(pool, {
    actor,
    caseId,
    operationKey,
  });
  if (replay !== null) return replay;

  const snapshot = await readSafetyCaseSnapshot(pool, actor, caseId);
  // An authorized read of a persisted hold remains valid when the provider
  // is unavailable. Only a new policy decision requires its current rule.
  if (snapshot.status === 'SAFETY_HOLD') {
    return {
      kind: 'ALREADY_HELD',
      caseId: snapshot.caseId,
      caseVersion: snapshot.version,
    };
  }

  const identityAtEvaluation = await currentTrustedSafetyIdentity(
    authority,
    snapshot.caseId
  );

  let approvedEvaluation: ApprovedRuleEvaluation | null;
  try {
    approvedEvaluation = await authority.evaluate({
      case: snapshot,
      trustedPolicyIdentity: identityAtEvaluation,
    });
  } catch {
    throw new SafetyError('SAFETY_PRECHECK_INVALID', 'approved Safety evaluation unavailable');
  }

  // Re-read the server-owned identity after the evaluator returns. A policy or
  // rule swap during evaluation invalidates BOTH HOLD_REQUIRED and NO_HOLD;
  // ALLOW can never be granted from a superseded evaluation.
  const currentIdentity = await currentTrustedSafetyIdentity(
    authority,
    snapshot.caseId
  );
  if (!sameSafetyIdentity(identityAtEvaluation, currentIdentity)) {
    throw new SafetyError('SAFETY_PRECHECK_STALE');
  }

  const decision = runSafetyPrecheck({
    case: snapshot,
    trustedPolicyIdentity: currentIdentity,
    approvedEvaluation,
  });

  // runSafetyPrecheck validates the strict evaluation shape. Its NO_HOLD path
  // intentionally does not itself compare identity, so the production entry
  // performs that current-identity check before an ALLOW is returned.
  if (
    approvedEvaluation !== null &&
    !sameSafetyIdentity(approvedEvaluation, currentIdentity)
  ) {
    throw new SafetyError('SAFETY_PRECHECK_STALE');
  }

  if (decision.kind === 'ALLOW') {
    // ALLOW is itself an authority-bearing result for ordinary progression.
    // Re-read the authorized Case after evaluation so a concurrent status or
    // revision change (especially SAFETY_HOLD) cannot be approved from the
    // stale pre-evaluation snapshot.
    const currentCase = await readSafetyCaseSnapshot(pool, actor, snapshot.caseId);
    if (
      currentCase.caseId !== decision.caseId ||
      currentCase.version !== decision.caseVersion ||
      currentCase.status !== snapshot.status
    ) {
      throw new SafetyError('SAFETY_PRECHECK_STALE');
    }
    return decision;
  }

  if (decision.kind === 'ALREADY_HELD') {
    return decision;
  }

  // EnterSafetyHold revalidates decision Case revision + identity after taking
  // the Case lock. C2 owns no second transition or persistence primitive.
  const result = await enterSafetyHold(pool, {
    accountId: actor.accountId,
    personId: actor.personId,
    caseId: snapshot.caseId,
    idempotencyKey: operationKey,
    expectedCaseVersion: decision.caseVersion,
    decision,
    trustedPolicyIdentity: currentIdentity,
  });
  return { kind: 'ENTER_HOLD', ...result };
}

/**
 * Internal-only controlled production resolution entry.
 *
 * Staff authority, exact Case assignment, evidence validation, hold trace,
 * policy-context matching, locking, persistence and idempotency remain owned by
 * the existing ResolveRisk command. C2 only obtains the current server-owned
 * policy identity and forwards a stable operation key.
 */
async function runSafetyProductionResolveWithAuthority(
  pool: pg.Pool,
  input: SafetyProductionResolveInput,
  authority: SafetyProductionAuthorityProvider
): Promise<{ status: number; body: unknown }> {
  const parsed = requireSafetyInputRecord(input, SAFETY_RESOLVE_INPUT_KEYS);
  const actor = requireSafetyActor(parsed['actor']);
  const operationKey = safetyOperationKey(parsed['operationKey']);
  const caseId = requireSafetyCaseId(parsed['caseId']);
  const expectedCaseVersion = parsed['expectedCaseVersion'];
  if (
    typeof expectedCaseVersion !== 'number' ||
    !Number.isInteger(expectedCaseVersion) ||
    expectedCaseVersion < 1 ||
    !Array.isArray(parsed['reviewEvidenceRefs'])
  ) {
    throw new SafetyError('SAFETY_PRECHECK_INVALID', 'invalid Safety resolution input');
  }

  const reviewEvidenceRefs = normalizeSafetyReviewEvidenceRefs(
    parsed['reviewEvidenceRefs'],
    'CALLER'
  );

  const replay = await readCompletedResolveRiskReplay(pool, {
    actor,
    caseId,
    operationKey,
    expectedCaseVersion,
    reviewEvidenceRefs,
  });
  if (replay !== null) return replay;

  const trustedPolicyIdentity = await currentTrustedSafetyIdentity(authority, caseId);
  return resolveRisk(pool, {
    accountId: actor.accountId,
    personId: actor.personId,
    caseId,
    idempotencyKey: operationKey,
    expectedCaseVersion,
    reviewEvidenceRefs,
    trustedPolicyIdentity,
  });
}

type SavedInput = Readonly<{ caseId: string; messageId: string; runId: string }>;
type SavedContext = SavedInput & SafetyProductionActor & { familyId: string; purpose: 'FAMILY_MANAGEMENT' };
type SavedScope = SavedContext & { caseVersion: number };
interface SavedBasis {
  scope: SavedScope;
  use: string;
  sourceRef: string;
  validFrom: number;
  validUntil: number | null;
  protection: string;
}
interface SavedPurpose extends SavedBasis {
  consent: string;
  compliance: string;
  consentVersion: string;
  complianceVersion: string;
}
interface SavedRule extends SavedBasis {
  identity: ApprovedPolicyIdentity;
  approval: string;
  release: string;
  applicability: string;
  categories: string[];
  evaluate(content: string, scope: SavedScope, identity: ApprovedPolicyIdentity): unknown;
}
interface SavedAuthority {
  lockPurpose(tx: pg.PoolClient, scope: SavedScope): Promise<SavedPurpose | null>;
  lockRule(tx: pg.PoolClient, scope: SavedScope): Promise<SavedRule | null>;
}

function invalidSaved(): never {
  throw new SafetyError('SAFETY_PRECHECK_INVALID');
}

async function savedContext(pool: pg.Pool, raw: SavedInput, session: TokenPayload): Promise<SavedContext> {
  const input = requireSafetyInputRecord(raw, new Set(['caseId', 'runId', 'messageId']));
  const caseId = requireSafetyCaseId(input['caseId']);
  const runId = requireSafetyCaseId(input['runId']);
  const messageId = requireSafetyCaseId(input['messageId']);
  const accountId = session.accountId;
  const purpose = 'FAMILY_MANAGEMENT';
  return withIdentityTransaction(pool, { accountId, purpose }, async tx => {
    const { rows } = await tx.query('SELECT public.app_person_id() AS id');
    const personId: string = rows[0].id;
    if (!personId) invalidSaved();
    const familyId = await requireCurrentFamily(tx, personId);
    return Object.freeze({ accountId, personId, familyId, caseId, runId, messageId, purpose });
  });
}

async function assertBeforeExpiry(tx: pg.PoolClient, exp: number) {
  const { rows } = await tx.query('SELECT clock_timestamp() < to_timestamp($1) AS valid', [exp]);
  if (rows[0]?.valid !== true) invalidSaved();
}

async function lockSavedIdentity(tx: pg.PoolClient, ctx: SavedContext, session: TokenPayload) {
  const { accountId, personId, familyId, caseId, purpose } = ctx;
  await tx.query("SELECT app.set_identity_context($1, 'SELF_IDENTITY')", [accountId]);
  await assertIdentityContextMatches(tx, { accountId, personId, purpose: 'SELF_IDENTITY' });
  const account = await getAccountById(tx, accountId, 'FOR SHARE');
  if (!account || !hasAuthenticatedSessionAuthority({
    status: account.status, sessionEpoch: account.session_epoch,
  }, session.epoch)) invalidSaved();
  await assertBeforeExpiry(tx, session.exp);
  await setFamilyContext(tx, familyId, personId, purpose);
  const profile = await lockSavedMessageProfile(tx, ctx);
  if (await requireCurrentFamily(tx, personId) !== familyId) invalidSaved();
  await requireFamilyAction(tx, { accountId, personId, familyId, caseId, purpose,
    action: 'CASE_READ', resource: { type: 'CASE', familyId, caseId } });
  return profile;
}

async function lockSavedSource(tx: pg.PoolClient, ctx: SavedContext, session: TokenPayload,
  authority?: SavedAuthority) {
  if (!await lockFamilyForPrimaryDecision(tx, ctx.familyId)) safetyCaseNotFound();
  const current = await getCaseForUpdate(tx, ctx.caseId);
  if (!current || current.family_id !== ctx.familyId) safetyCaseNotFound();
  const profile = await lockSavedIdentity(tx, ctx, session);
  const locked = await tx.query('SELECT app.lock_own_message_for_use($1,$2,$3) AS usable',
    [ctx.familyId, ctx.caseId, ctx.messageId]);
  if (locked.rows[0]?.usable !== true) invalidSaved();
  // 071 ai_runs_read_own enforces task_name IS NULL. The app role cannot
  // select that column. 074 additionally excludes this code from task runs.
  const source = await tx.query(`SELECT r.case_version FROM ai_runs r JOIN dialogue_messages m
    ON (m.id,m.family_id,m.case_id,m.actor_account_id,m.source_person_id) =
       (r.message_id,r.family_id,r.case_id,r.actor_account_id,r.actor_person_id)
    WHERE r.id=$1 AND r.message_id=$2 AND r.case_id=$3 AND r.family_id=$4
      AND r.actor_account_id=$5 AND r.actor_person_id=$6 AND r.purpose='FAMILY_MANAGEMENT'
      AND m.initial_statement_case_version IS NULL AND r.status='FAILED'
      AND r.error_code='DIALOGUE_RUNTIME_UNAVAILABLE' AND r.completed_at IS NOT NULL`,
    [ctx.runId, ctx.messageId, ctx.caseId, ctx.familyId, ctx.accountId, ctx.personId]);
  if (source.rowCount !== 1) invalidSaved();
  const scope = Object.freeze({ ...ctx, caseVersion: source.rows[0].case_version as number });
  const purpose = await authority?.lockPurpose(tx, scope);
  if (!purpose || purpose.consent !== 'GRANTED' || purpose.compliance !== 'APPLICABLE' ||
      !nonempty(purpose.consentVersion) || !nonempty(purpose.complianceVersion)) invalidSaved();
  await validateBasis(tx, scope, purpose);
  await assertBeforeExpiry(tx, session.exp);
  return { current, scope, profile, purpose };
}

type SavedSource = Awaited<ReturnType<typeof lockSavedSource>>;
function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

// A provider must lock the current pointer as well as its version. A finite
// external lease cannot guarantee validity through commit, so do not consume it.
async function validateBasis(tx: pg.PoolClient, scope: SavedScope, basis: SavedBasis) {
  if (!basis || basis.use !== 'SAVED_MESSAGE_SAFETY' || !nonempty(basis.sourceRef) ||
      basis.protection !== 'TRANSACTION' || basis.validUntil !== null ||
      !Number.isFinite(basis.validFrom) || !basis.scope || hashPayload(basis.scope) !== hashPayload(scope)) invalidSaved();
  const { rows } = await tx.query('SELECT extract(epoch FROM clock_timestamp()) >= $1 AS active', [basis.validFrom]);
  if (rows[0]?.active !== true) invalidSaved();
}

async function lockSavedRule(tx: pg.PoolClient, source: SavedSource, authority?: SavedAuthority) {
  const { scope, current } = source;
  if (current.version !== scope.caseVersion || current.status === 'CLOSED' || current.status === 'SAFETY_HOLD') {
    throw new SafetyError('SAFETY_PRECHECK_STALE');
  }
  const rule = await authority?.lockRule(tx, scope);
  if (!rule || rule.approval !== 'APPROVED' || rule.release !== 'PUBLISHED' ||
      rule.applicability !== 'APPLICABLE' || typeof rule.evaluate !== 'function' ||
      !Array.isArray(rule.categories) || !rule.categories.length || !rule.categories.every(nonempty)) invalidSaved();
  await validateBasis(tx, scope, rule);
  const identity = requireApprovedPolicyIdentity(rule.identity);
  const categories = [...rule.categories];
  const fingerprint = hashPayload({
    scope, profile: source.profile, purpose: source.purpose, status: current.status, identity,
    categories, sourceRef: rule.sourceRef, validFrom: rule.validFrom,
  });
  return { identity, categories, fingerprint, evaluate: rule.evaluate };
}

function evaluateSaved(source: SavedSource, rule: Awaited<ReturnType<typeof lockSavedRule>>, content: string) {
  const { scope, current } = source;
  let result: ApprovedRuleEvaluation;
  try {
    const value = rule.evaluate(content, scope, Object.freeze({ ...rule.identity }));
    if (!value || typeof value !== 'object') invalidSaved();
    result = structuredClone(value) as ApprovedRuleEvaluation;
    const refs = result.evidenceRefs;
    if (!Array.isArray(refs) || refs.length !== 1 || refs[0]?.kind !== 'DIALOGUE_MESSAGE' ||
        refs[0].ref !== scope.messageId || Object.keys(refs[0]).length !== 2 ||
        Object.keys(result).some(key => ![...SAFETY_POLICY_IDENTITY_KEYS, 'outcome', 'riskCategoryRef', 'evidenceRefs'].includes(key)) ||
        !SAFETY_POLICY_IDENTITY_KEYS.every(key => nonempty(result[key]))) invalidSaved();
    if (result.outcome === 'HOLD_REQUIRED' ? !rule.categories.includes(result.riskCategoryRef ?? '') :
        result.riskCategoryRef != null) invalidSaved();
  } catch {
    // No evaluator exception or field name may escape the content boundary.
    invalidSaved();
  }
  if (!sameSafetyIdentity(result, rule.identity)) throw new SafetyError('SAFETY_PRECHECK_STALE');
  const outcome: string = result.outcome;
  if (outcome === 'UNKNOWN' || outcome === 'DECLINED' || outcome === 'CONFLICT') {
    return { kind: 'UNDECIDED', reason: outcome } as const;
  }
  const decision = runSafetyPrecheck({
    case: { caseId: scope.caseId, status: current.status, version: current.version },
    trustedPolicyIdentity: rule.identity, approvedEvaluation: result,
  });
  if (decision.kind === 'ALREADY_HELD') invalidSaved();
  return { kind: 'EVALUATED', decision, fingerprint: rule.fingerprint, scope, phase: current.phase } as const;
}

function savedKey(scope: SavedScope) {
  return 'saved-message-safety:v1:' + hashPayload(scope);
}

async function savedReplay(tx: pg.PoolClient, scope: SavedScope, session: TokenPayload) {
  const row = await getReservedIdempotency(tx, {
    actorAccountId: scope.accountId, commandType: ENTER_SAFETY_HOLD_COMMAND,
    keyBytes: savedMessageKeyBytes(savedKey(scope)), legacyKeyText: null,
  });
  if (!row) return null;
  const body = requireSafetyInputRecord(row.response_body, new Set([
    'caseId', 'status', 'phase', 'fromStatus', 'fromVersion', 'version', 'riskEventId',
  ]));
  const phase = CasePhase.safeParse(body['phase']);
  const before = CaseStatus.safeParse(body['fromStatus']);
  if (!phase.success || phase.data === 'CLOSED' || !before.success ||
      before.data === 'SAFETY_HOLD' || before.data === 'CLOSED') invalidSaved();
  if (row.response_status !== 200 || body['caseId'] !== scope.caseId || body['status'] !== 'SAFETY_HOLD' ||
      body['fromVersion'] !== scope.caseVersion || body['version'] !== scope.caseVersion + 1 ||
      !nonempty(body['riskEventId']) || !SAFETY_CASE_ID_PATTERN.test(body['riskEventId'])) invalidSaved();
  const event = await readSavedHoldTrace(tx, scope, body['riskEventId'], before.data);
  if (!event) invalidSaved();
  // Validate the original phase against the command reservation. A later
  // resolution or phase transition must not invalidate a genuine receipt.
  const hash = buildEnterRequestHash({
    familyId: scope.familyId, caseId: scope.caseId, expectedCaseVersion: scope.caseVersion,
    savedPhase: phase.data,
    decision: {
      kind: 'ENTER_HOLD', caseId: scope.caseId, caseVersion: scope.caseVersion,
      identity: { policyRef: event.policy_ref, policyVersion: event.policy_version,
        ruleRef: event.rule_ref, ruleVersion: event.rule_version },
      riskCategoryRef: event.risk_category_ref, evidenceRefs: event.evidence_refs,
    },
  });
  if (hash !== row.request_hash) invalidSaved();
  await assertBeforeExpiry(tx, session.exp);
  return { kind: 'ENTER_HOLD', status: row.response_status, body } as const;
}

async function readSaved(tx: pg.PoolClient, ctx: SavedContext, session: TokenPayload, authority?: SavedAuthority) {
  const source = await lockSavedSource(tx, ctx, session, authority);
  const replay = await savedReplay(tx, source.scope, session);
  if (replay) return replay;
  if (source.current.status === 'SAFETY_HOLD') {
    await assertBeforeExpiry(tx, session.exp);
    return { kind: 'ALREADY_HELD', caseId: ctx.caseId, caseVersion: source.current.version } as const;
  }
  const rule = await lockSavedRule(tx, source, authority);
  await assertBeforeExpiry(tx, session.exp);
  const message = await tx.query(`SELECT content FROM dialogue_messages
    WHERE id=$1 AND family_id=$2 AND case_id=$3 AND actor_account_id=$4 AND source_person_id=$5
      AND initial_statement_case_version IS NULL AND NOT rights_stopped AND clock_timestamp() < to_timestamp($6)`,
    [ctx.messageId, ctx.familyId, ctx.caseId, ctx.accountId, ctx.personId, session.exp]);
  if (message.rowCount !== 1 || typeof message.rows[0].content !== 'string') invalidSaved();
  const result = evaluateSaved(source, rule, message.rows[0].content);
  await assertBeforeExpiry(tx, session.exp);
  return result;
}

/** Internal construction only. No HTTP route, consumer or default authority. */
export function createSavedMessageSafetyService(pool: pg.Pool, token: string, secret: string,
  authority?: SavedAuthority) {
  return Object.freeze({
    async checkSavedMessage(input: SavedInput) {
      const session = verifyToken(token, secret, -1);
      if (!session) invalidSaved();
      const ctx = await savedContext(pool, input, session);
      const result = await withRlsTransaction(pool, ctx, tx => readSaved(tx, ctx, session, authority));
      if (result.kind !== 'EVALUATED') return result;
      const revalidate = async (tx: pg.PoolClient) => {
        const source = await lockSavedSource(tx, ctx, session, authority);
        const rule = await lockSavedRule(tx, source, authority);
        if (result.fingerprint !== rule.fingerprint) throw new SafetyError('SAFETY_PRECHECK_STALE');
        await assertBeforeExpiry(tx, session.exp);
      };
      const { decision, scope } = result;
      if (decision.kind === 'ALLOW') {
        return withRlsTransaction(pool, ctx, async tx => {
          await revalidate(tx);
          return { ...decision, messageId: ctx.messageId, runId: ctx.runId };
        });
      }
      const entered = await enterSafetyHold(pool, {
        accountId: ctx.accountId, personId: ctx.personId, caseId: ctx.caseId,
        expectedCaseVersion: scope.caseVersion, decision, trustedPolicyIdentity: decision.identity,
        idempotencyKey: savedKey(scope),
      }, {
        phase: result.phase,
        beforeTransition: revalidate,
        async verifyReplay(tx) {
          const current = await lockSavedSource(tx, ctx, session, authority);
          if (savedKey(current.scope) !== savedKey(scope) || !await savedReplay(tx, scope, session)) invalidSaved();
        },
        beforeReturn: tx => assertBeforeExpiry(tx, session.exp),
      });
      return { kind: 'ENTER_HOLD', ...entered } as const;
    },
  });
}

/**
 * C2 internal production service composition.
 *
 * The approved evaluator/trusted identity provider is bound once at server
 * composition time. Per-operation callers can supply only actor/Case/evidence
 * inputs; they cannot replace the Safety authority source.
 *
 * Until D6 installs a reviewed deterministic provider, omitting `authority`
 * preserves the formal production entry but fails closed before mutation.
 */
export function createSafetyProductionService(
  pool: pg.Pool,
  authority: SafetyProductionAuthorityProvider =
    unavailableProductionSafetyAuthorityProvider
): SafetyProductionService {
  return Object.freeze({
    enter(input: SafetyProductionEntryInput) {
      return runSafetyProductionEntryWithAuthority(pool, input, authority);
    },
    resolve(input: SafetyProductionResolveInput) {
      return runSafetyProductionResolveWithAuthority(pool, input, authority);
    },
  });
}

export interface BuildAppOptions {
  /** Trusted deployment injection only. No default or production adapter is configured. */
  staffTargetSelectionSource?: StaffTargetSelectionSource;
  /** Isolated caller-owned pool. Never inferred from DATABASE_URL. */
  modelConsentPool?: pg.Pool;
  /** Isolated verification only. No deployment lifetime is enabled by default. */
  ownReturnExportTtlMs?: number;
  /** Synthetic isolation only; no deployment activation or external configuration. */
  ownVerificationReplayStore?: ReplayStore;
  env?: NodeJS.ProcessEnv;
  intakePublication?: IntakeQuestionConsumer;
  digitalUseA1000Source?: A1000ProfessionalContentSource;
  /** Test-only sink used to assert log privacy (F11). */
  loggerStream?: NodeJS.WritableStream;
  /** Test-only sink to capture real registered route schemas (contract drift). */
  onRoute?: (route: any) => void;
  /**
   * Identity-binding injection points. Production defaults to the real
   * Slice 4 invitation adapter (T121); tests may inject a contract
   * implementation without changing production ownership.
   */
  identityBinding?: {
    invitationPort?: InvitationResolutionPort;
    wechatProvider?: WechatAuthProvider;
  };
  /**
   * Bounded Phone Contract authority seams. Production has neither an assigned
   * static Professional Content package nor A4003 roleplay/model/prompt authority.
   */
  phoneUseContract?: {
    staticProfessionalContent?: PhoneUseStaticProfessionalContentAuthority;
    roleplayAdapter?: RoleplayAdapter;
    roleplayProfessionalContent?: RoleplayProfessionalContentAuthority;
    roleplayModelPromptAuthority?: RoleplayModelPromptAuthorityProvider;
  };
  /**
   * Slice 15 test seam. Production omits this and therefore uses the
   * fail-closed unavailable Professional Review Content provider.
   */
  digitalUseReview?: {
    professionalContent?: ProfessionalReviewContentProvider;
  };
  /**
   * Slice 35 test seam. Production omits this and therefore uses the
   * deterministic fail-closed UNAVAILABLE Referral resource source.
   */
  referral?: {
    resourceSource?: (tx: pg.PoolClient) => ReferralResourceSource;
    evidenceSource?: (tx: pg.PoolClient) => ReferralEvidenceSource;
  };
}

/**
 * Request serializer for logs (F11).
 *
 * Fastify's default serializer emits `remoteAddress` / `remotePort` at
 * `LOG_LEVEL=info`. Raw client IP and User-Agent must never reach logs, so the
 * serializer keeps only non-sensitive routing fields.
 */
export function sanitizeRequestUrlForLogs(url: unknown): string {
  if (typeof url !== 'string') return '';
  return url.replace(
    /(\/api\/v1\/participation-invites\/)[^/?#]+/g,
    '$1[REDACTED]'
  );
}

export function requestLogSerializer(req: any) {
  return {
    method: req?.method,
    url: sanitizeRequestUrlForLogs(req?.url),
    host: req?.headers?.host,
    requestId: req?.id,
  };
}

function buildLoggerOptions(
  env: NodeJS.ProcessEnv,
  stream?: NodeJS.WritableStream
) {
  return {
    level: env['LOG_LEVEL'] ?? 'warn',
    serializers: { req: requestLogSerializer },
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["user-agent"]',
      ],
      remove: true,
    },
    ...(stream ? { stream } : {}),
  };
}

export async function buildApp(options: BuildAppOptions = {}) {
  const env = options.env ?? process.env;

  // Fail-fast runtime contract (F1). Throws before any route is registered.
  const runtime: RuntimeConfig = loadRuntimeConfig(env);
  const ttl = options.ownReturnExportTtlMs;
  const replayStore = options.ownVerificationReplayStore;
  if (replayStore !== undefined && env['NODE_ENV'] !== 'test')
    throw new Error('INVALID_TEST_VERIFICATION_REPLAY_STORE');
  if (ttl !== undefined && (env['NODE_ENV'] !== 'test' || !Number.isSafeInteger(ttl) || ttl <= 0 || ttl > 2147483647)) {
    throw new Error('INVALID_TEST_EXPORT_LIFETIME');
  }

  // Finding #40: instance-level DI. The validated evidence pepper and the
  // server-decided consent channel are passed explicitly from this runtime
  // contract into route registration. `process.env` is never mutated here and no
  // route reads either value from ambient process state, so two apps built in one
  // process stay fully isolated.
  const consentRuntime = requireConsentRuntimeDependencies({
    evidencePepper: runtime.evidencePepper,
    consentChannel: runtime.consentChannel,
  });

  const app = Fastify({ logger: buildLoggerOptions(env, options.loggerStream) });
  installHttpObservability(app, env);

  // Test-only: capture real route schemas before any route is registered.
  if (options.onRoute) app.addHook('onRoute', options.onRoute);

  // Zod schemas are the single source for route contracts; validation
  // failures are mapped to the frozen 422 VALIDATION_ERROR by errorHandler.
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  // Error handler
  app.setErrorHandler(errorHandler);

  // Config (re-validates the same runtime contract and exposes the channel)
  await app.register(configPlugin, { env });

  // Baseline HTTP response hardening. This is independent of proxy/client-IP
  // trust semantics, so it is safe across the current deployment shapes.
  // Global request-rate limiting remains intentionally deferred until the
  // authoritative proxy/client-IP boundary is frozen.
  await app.register(helmet);

  // Database pool
  const pool = new pg.Pool({
    connectionString: runtime.databaseUrl,
    max: 10,
  });

  // Finding #35: Graceful resource lifecycle - close DB pool when Fastify server closes
  app.addHook('onClose', async () => {
    await pool.end();
  });

  // node-postgres emits idle-client failures on Pool. A listener is required
  // so an asynchronous backend/network failure cannot become an uncaught
  // EventEmitter error. Checked-out clients are handled independently by the
  // transaction lifecycle in db/tx.ts.
  pool.on('error', (err) => {
    const rawCode = (err as { code?: unknown }).code;
    const sqlstate =
      typeof rawCode === 'string' && /^[0-9A-Z]{5}$/.test(rawCode) ? rawCode : undefined;
    app.log.error(
      { ...(sqlstate ? { sqlstate } : {}) },
      'postgres pool client error'
    );
  });

  // Preserve the explicit server DI seam; production defaults to the bounded
  // real exchange adapter, while only test/development select the fake.
  const wechatProvider =
    options.identityBinding?.wechatProvider ??
    createWechatProvider(runtime);

  // Auth plugin
  registerAuthPlugin(app, pool, runtime.sessionSecret);

  // Health check (no auth)
  app.get('/healthz', async () => {
    return { status: 'ok' };
  });

  // Routes
  const firstAnswerAuthority = createA2001FirstAnswerAuthority(runtime.sessionSecret);
  registerServiceEntryRoute(app);
  registerAuthRoutes(app, pool, wechatProvider, runtime.sessionSecret);
  registerMeRoutes(app, pool, runtime.sessionSecret);
  registerDataRequestRoutes(app, pool, runtime.sessionSecret, ttl, replayStore);
  let expiryTimer: ReturnType<typeof setInterval> | undefined;
  let sweep: Promise<void> | undefined;
  function sweepExpiredFiles() {
    sweep ??= sweepOwnReturnExports(pool).then(count => {
      if (count) app.log.info({ count }, 'expired confirmed return exports removed');
    }).catch(() => {
      app.log.error({ code: 'EXPORT_SWEEP_FAILED' }, 'confirmed return export sweep failed');
    }).finally(() => { sweep = undefined; });
    return sweep;
  }
  app.addHook('onReady', async () => {
    await sweepExpiredFiles();
    expiryTimer = setInterval(sweepExpiredFiles, 60_000);
    expiryTimer.unref();
  });
  app.addHook('onClose', async () => {
    clearInterval(expiryTimer);
    await sweep;
  });
  registerStaffAuthorityRoutes(app, pool, runtime.sessionSecret, options.staffTargetSelectionSource);
  registerFamilyRoutes(app, pool);
  registerMemberRoutes(app, pool, runtime.sessionSecret);
  registerComplianceRoutes(app, pool, consentRuntime);
  registerConsentRoutes(app, pool, consentRuntime, options.modelConsentPool);
  registerCaseRoutes(app, pool, runtime.sessionSecret);
  registerCaseClosureRoute(app, pool, runtime.sessionSecret);
  registerCaseRecurrenceRoute(app, pool, runtime.sessionSecret);
  registerMessageRoutes(app, pool, runtime.sessionSecret, firstAnswerAuthority);
  registerProblemFormulationRoutes(app, pool, runtime.sessionSecret);
  registerGoalRoutes(app, pool, runtime.sessionSecret);
  registerReferralRoutes(app, pool, runtime.sessionSecret, options.referral);
  registerCaregiverActionPlanRoutes(app, pool, runtime.sessionSecret);
  registerDigitalUseAssessmentRoutes(app, pool, {
    evidencePepper: runtime.evidencePepper,
    firstAnswerAuthority,
    ...(options.intakePublication ? { intakePublication: options.intakePublication } : {}),
    ...(options.digitalUseA1000Source === undefined
      ? {}
      : { a1000Source: options.digitalUseA1000Source }),
    ...(options.digitalUseReview?.professionalContent === undefined
      ? {}
      : {
          professionalReviewContent:
            options.digitalUseReview.professionalContent,
        }),
  });
  registerDigitalUsePhoneContractRoutes(app, pool, {
    ...(options.phoneUseContract?.staticProfessionalContent
      ? { staticProfessionalContent: options.phoneUseContract.staticProfessionalContent }
      : {}),
    ...(options.phoneUseContract?.roleplayAdapter
      ? { roleplayAdapter: options.phoneUseContract.roleplayAdapter }
      : {}),
    ...(options.phoneUseContract?.roleplayProfessionalContent
      ? {
          roleplayProfessionalContent:
            options.phoneUseContract.roleplayProfessionalContent,
        }
      : {}),
    ...(options.phoneUseContract?.roleplayModelPromptAuthority
      ? {
          roleplayModelPromptAuthority:
            options.phoneUseContract.roleplayModelPromptAuthority,
        }
      : {}),
  });
  registerParticipationRoutes(app, pool, {
    inviteTtlSeconds: runtime.participationInviteTtlSeconds,
    inviteTokenSecret: runtime.participationInviteTokenSecret,
    sessionSecret: runtime.sessionSecret,
  });

  // Slice 006: exactly six identity-binding capability routes.
  registerIdentityBindingRoutes(app, {
    pool,
    invitationPort:
      options.identityBinding?.invitationPort ?? new Slice4InvitationPort(),
    wechatProvider,
    identityBindingSecret: runtime.identityBindingSecret,
    contextTtlSeconds: runtime.identityBindingContextTtlSeconds,
    attemptTtlSeconds: runtime.identityBindingAttemptTtlSeconds,
    pairingTtlSeconds: runtime.identityBindingPairingTtlSeconds,
    sessionSecret: runtime.sessionSecret,
  });

  return app;
}
