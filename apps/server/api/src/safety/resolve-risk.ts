/**
 * AUTH-007 + AUTH-008 — `ResolveRisk` internal Domain Command.
 *
 * The ONLY legal exit from SAFETY_HOLD. Internal only: NO HTTP route exists.
 *
 * Authority (frozen `Docs/V1技术设计.md` §27.3 / §28.10):
 *   - explicit `SAFETY_RESOLVE` capability;
 *   - current assignment to THIS exact Case;
 *   - required Review Evidence;
 *   - approved/versioned Safety Policy context;
 *   - auditable reviewer identity.
 *
 * Family Manager / Guardian / ordinary participant / ordinary Account / AI
 * never satisfy these facts by identity. The production Staff authority gate is
 * `app.set_staff_case_context(...)`, entered through
 * `withStaffCaseDrizzleRlsTransaction(...)`, and its single output feeds the one
 * `authorize()` decision. There is no second resolver authority system.
 *
 * The state transition remains exactly:
 *
 *   SAFETY_HOLD → ResolveRisk → WAITING
 *
 * Old Plan / Task / Reminder / schedule is never resumed or recreated here.
 */

import pg from 'pg';
import {
  acquireIdempotencySlot,
  caseIdempotencyKeyBytes,
  completeIdempotency,
  createProductionSafetyResolutionAuthoritySource,
  getCaseForUpdate,
  hashPayload,
  insertRiskResolvedRiskEvent,
  insertSafetyAuditEvent,
  insertSafetyCaseEvent,
  isSafetyError,
  lockFamilyForPrimaryDecision,

  type ApprovedPolicyIdentity,
  type OpaqueEvidenceReference,
  type SafetyWriteTx,
} from '@xiaoshuyin/domain';
// S9-H01: package-internal primitive, deliberately not part of the
// `@xiaoshuyin/domain` production root export surface.
import { transitionCaseStatus } from '../../../../../packages/domain/src/safety/case-transition.js';
import {
  withStaffCaseDrizzleRlsTransaction,
  type SafetyDrizzleTx,
} from '../db/drizzle-tx.js';
import { requireFamilyAction } from '../authz.js';
import { toHttpError } from '../plugins/error-handler.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const RESOLVE_RISK_COMMAND = 'CASE_RESOLVE_RISK' as const;

/** Existing Evidence carriers a review reference may point at. */
const REVIEW_CARRIERS: Record<string, { table: string }> = {
  ASSERTION: { table: 'assertions' },
  OBSERVATION: { table: 'observations' },
  MESSAGE: { table: 'dialogue_messages' },
};

export interface ResolveRiskInput {
  accountId: string;
  personId: string;
  /**
   * The Family that contains the held Case. ResolveRisk is an internal Staff
   * command: the Staff reviewer need not be a household member, so current-family
   * inference from `family_members` is deliberately NOT used.
   */
  familyId: string;
  caseId: string;
  idempotencyKey: string;
  expectedCaseVersion: number;
  reviewEvidenceRefs: OpaqueEvidenceReference[];
  /**
   * Approved/versioned Safety Policy / Rule identity. Revalidated exactly
   * against the unresolved HOLD_ENTERED trace after the Case lock.
   */
  approvedPolicyContext: ApprovedPolicyIdentity;
}

export interface ResolveRiskResponse {
  caseId: string;
  status: 'WAITING';
  phase: string;
  fromStatus: 'SAFETY_HOLD';
  fromVersion: number;
  version: number;
  riskEventId: string;
}

interface ActiveHoldTrace {
  id: string;
  policyRef: string;
  policyVersion: string;
  ruleRef: string;
  ruleVersion: string;
}

function httpError(code: string, message?: string) {
  const error = toHttpError(code, message);
  return Object.assign(new Error(error.message), error);
}

function asSafetyWriteTx(tx: SafetyDrizzleTx): SafetyWriteTx {
  return tx as unknown as SafetyWriteTx;
}

function sortedRefs(refs: OpaqueEvidenceReference[]) {
  return [...refs]
    .map((reference) => ({ kind: reference.kind, ref: reference.ref }))
    .sort((a, b) => `${a.kind}:${a.ref}`.localeCompare(`${b.kind}:${b.ref}`));
}

function assertPolicyContextShape(
  context: ApprovedPolicyIdentity | null | undefined
): asserts context is ApprovedPolicyIdentity {
  if (typeof context !== 'object' || context === null) {
    throw httpError('SAFETY_POLICY_CONTEXT_INVALID');
  }
  for (const value of [
    context.policyRef,
    context.policyVersion,
    context.ruleRef,
    context.ruleVersion,
  ]) {
    if (typeof value !== 'string' || value.trim() === '') {
      throw httpError('SAFETY_POLICY_CONTEXT_INVALID');
    }
  }
}

function samePolicyContext(
  trace: ActiveHoldTrace,
  context: ApprovedPolicyIdentity
): boolean {
  return (
    trace.policyRef === context.policyRef &&
    trace.policyVersion === context.policyVersion &&
    trace.ruleRef === context.ruleRef &&
    trace.ruleVersion === context.ruleVersion
  );
}

function buildRequestHash(input: {
  familyId: string;
  caseId: string;
  expectedCaseVersion: number;
  reviewEvidenceRefs: OpaqueEvidenceReference[];
  authorityRef: string;
  approvedPolicyContext: ApprovedPolicyIdentity;
}): string {
  return hashPayload({
    familyId: input.familyId,
    caseId: input.caseId,
    expectedCaseVersion: input.expectedCaseVersion,
    reviewEvidenceRefs: sortedRefs(input.reviewEvidenceRefs),
    authorityRef: input.authorityRef,
    approvedPolicyContext: {
      policyRef: input.approvedPolicyContext.policyRef,
      policyVersion: input.approvedPolicyContext.policyVersion,
      ruleRef: input.approvedPolicyContext.ruleRef,
      ruleVersion: input.approvedPolicyContext.ruleVersion,
    },
  });
}

function assertEvidenceShape(refs: OpaqueEvidenceReference[]): void {
  if (!Array.isArray(refs) || refs.length === 0) {
    throw new SafetyShapeError();
  }
  for (const reference of refs) {
    if (
      typeof reference !== 'object' ||
      reference === null ||
      typeof reference.kind !== 'string' ||
      typeof reference.ref !== 'string' ||
      !REVIEW_CARRIERS[reference.kind] ||
      !UUID_PATTERN.test(reference.ref)
    ) {
      throw new SafetyShapeError();
    }
  }
}

class SafetyShapeError extends Error {
  readonly code = 'SAFETY_REVIEW_EVIDENCE_INVALID' as const;
}

/**
 * Every reference must resolve to a row of the SAME Family and SAME Case under
 * its own carrier contract. Explicit SQL is justified: cross-carrier reference
 * validation inside the already-open RLS transaction.
 */
async function assertEvidenceBelongsToCase(
  client: pg.PoolClient,
  input: {
    familyId: string;
    caseId: string;
    refs: OpaqueEvidenceReference[];
  }
): Promise<void> {
  for (const reference of input.refs) {
    const carrier = REVIEW_CARRIERS[reference.kind]!;
    const { rows } = await client.query(
      `SELECT 1 FROM ${carrier.table} WHERE id = $1 AND family_id = $2 AND case_id = $3`,
      [reference.ref, input.familyId, input.caseId]
    );
    if (rows.length === 0) {
      throw httpError('SAFETY_REVIEW_EVIDENCE_INVALID');
    }
  }
}

/**
 * Exactly one unresolved HOLD_ENTERED trace must exist for the held period, and
 * it must carry the complete approved policy/rule identity.
 */
async function findActiveHoldTrace(
  client: pg.PoolClient,
  input: { familyId: string; caseId: string }
): Promise<ActiveHoldTrace> {
  const { rows } = await client.query<{
    id: string;
    policy_ref: string | null;
    policy_version: string | null;
    rule_ref: string | null;
    rule_version: string | null;
  }>(
    `SELECT r.id, r.policy_ref, r.policy_version, r.rule_ref, r.rule_version
       FROM risk_events r
      WHERE r.family_id = $1
        AND r.case_id = $2
        AND r.event_kind = 'HOLD_ENTERED'
        AND NOT EXISTS (
          SELECT 1 FROM risk_events resolved
           WHERE resolved.resolution_of_risk_event_id = r.id
        )`,
    [input.familyId, input.caseId]
  );
  // Trace inconsistency is an internal invariant failure, never a second
  // source of status truth.
  if (rows.length !== 1) throw httpError('INTERNAL_ERROR', 'Safety trace inconsistent');
  const row = rows[0]!;
  if (
    row.policy_ref === null ||
    row.policy_version === null ||
    row.rule_ref === null ||
    row.rule_version === null
  ) {
    throw httpError('INTERNAL_ERROR', 'Safety trace policy identity missing');
  }
  return {
    id: row.id,
    policyRef: row.policy_ref,
    policyVersion: row.policy_version,
    ruleRef: row.rule_ref,
    ruleVersion: row.rule_version,
  };
}

/**
 * The Staff authority gate raises PostgreSQL custom SQLSTATE codes. They are
 * mapped to the same stable business denials as the existing authorization
 * seam; no database detail leaks into the response.
 */
function rethrowStaffAuthorityGateError(error: unknown): never {
  // Drizzle wraps driver errors in `DrizzleQueryError`. The authoritative
  // PostgreSQL SQLSTATE (and its message) is on the inner cause chain.
  let current: unknown = error;
  let code: unknown;
  let message: unknown;
  for (let depth = 0; depth < 6 && current !== null && current !== undefined; depth += 1) {
    const record = current as { code?: unknown; message?: unknown; cause?: unknown };
    if (typeof record.code === 'string' && record.code.length === 5) {
      code = record.code;
      message = record.message;
      break;
    }
    current = record.cause;
  }

  if (code === 'SRA01') {
    throw httpError('SAFETY_RESOLUTION_AUTHORITY_DENIED');
  }
  if (
    code === '42501' &&
    typeof message === 'string' &&
    message.includes('RLS_IDENTITY_CONTEXT_MISMATCH')
  ) {
    throw httpError('SAFETY_RESOLUTION_AUTHORITY_DENIED');
  }
  throw error;
}

export async function resolveRisk(
  pool: pg.Pool,
  input: ResolveRiskInput
): Promise<{ status: number; body: unknown }> {
  const familyId = typeof input.familyId === 'string' ? input.familyId.toLowerCase() : '';
  if (!UUID_PATTERN.test(familyId)) {
    throw httpError('CASE_NOT_FOUND', 'Case not found');
  }
  const caseId = input.caseId.toLowerCase();
  if (!UUID_PATTERN.test(caseId)) {
    throw httpError('CASE_NOT_FOUND', 'Case not found');
  }
  if (!Number.isInteger(input.expectedCaseVersion) || input.expectedCaseVersion < 1) {
    throw httpError('STALE_CASE_VERSION');
  }
  assertPolicyContextShape(input.approvedPolicyContext);
  try {
    assertEvidenceShape(input.reviewEvidenceRefs);
  } catch {
    throw httpError('SAFETY_REVIEW_EVIDENCE_INVALID');
  }

  try {
    return await withStaffCaseDrizzleRlsTransaction(
      pool,
      {
        familyId,
        accountId: input.accountId,
        personId: input.personId,
        caseId,
        purpose: 'FAMILY_MANAGEMENT',
        approvedPolicyContext: input.approvedPolicyContext,
      },
      async (tx, client) => {
        // The Staff gate has already verified identity + SAFETY_RESOLVE grant +
        // exact Case assignment. The production source reads only that one
        // transaction-local fact; it is not a second decision.
        const authoritySource = createProductionSafetyResolutionAuthoritySource(client);
        const authority = await authoritySource.resolve({
          familyId,
          caseId,
          accountId: input.accountId,
          personId: input.personId,
          approvedPolicyContext: input.approvedPolicyContext,
        });
        if (authority.status === 'UNAVAILABLE') {
          throw httpError('SAFETY_RESOLUTION_AUTHORITY_UNAVAILABLE');
        }
        if (authority.status === 'DENIED') {
          throw httpError('SAFETY_RESOLUTION_AUTHORITY_DENIED');
        }

        // The single authorization entry point. Household membership / manager /
        // guardian facts are deliberately irrelevant for CASE_RESOLVE_RISK.
        await requireFamilyAction(client, {
          accountId: input.accountId,
          personId: input.personId,
          familyId,
          action: 'CASE_RESOLVE_RISK',
          purpose: 'FAMILY_MANAGEMENT',
          resource: { type: 'CASE', familyId, caseId },
          caseId,
          safetyResolution: { verified: true, authorityRef: authority.authorityRef },
        });

        const requestHash = buildRequestHash({
          familyId,
          caseId,
          expectedCaseVersion: input.expectedCaseVersion,
          reviewEvidenceRefs: input.reviewEvidenceRefs,
          authorityRef: authority.authorityRef,
          approvedPolicyContext: input.approvedPolicyContext,
        });
        const keyBytes = caseIdempotencyKeyBytes(input.idempotencyKey);

        const slot = await acquireIdempotencySlot(client, {
          actorAccountId: input.accountId,
          commandType: RESOLVE_RISK_COMMAND,
          keyBytes,
          requestHash,
        });
        if (slot.kind === 'REPLAY') return { status: slot.status, body: slot.body };
        if (slot.kind === 'MISMATCH') {
          throw httpError('IDEMPOTENCY_PAYLOAD_MISMATCH', 'Idempotency payload mismatch');
        }
        if (slot.kind === 'POISONED' || slot.kind === 'CONTENTION') {
          throw httpError('INTERNAL_ERROR', 'Idempotency slot unavailable');
        }

        const familyVisible = await lockFamilyForPrimaryDecision(client, familyId);
        if (!familyVisible) throw httpError('CASE_NOT_FOUND', 'Case not found');

        const locked = await getCaseForUpdate(client, caseId);
        if (!locked) throw httpError('CASE_NOT_FOUND', 'Case not found');

        // Held state + current revision.
        if (locked.status !== 'SAFETY_HOLD') {
          throw httpError('SAFETY_HOLD_REQUIRED');
        }
        if (locked.version !== input.expectedCaseVersion) {
          throw httpError('STALE_CASE_VERSION');
        }

        // Review evidence must exist under its own carrier contract. There is
        // exactly one evidence model; no second review-evidence store is added.
        await assertEvidenceBelongsToCase(client, {
          familyId,
          caseId,
          refs: input.reviewEvidenceRefs,
        });

        // The trace is linkage evidence and the binding source for the approved
        // policy context. It is never a second status source.
        const holdTrace = await findActiveHoldTrace(client, { familyId, caseId });
        if (!samePolicyContext(holdTrace, input.approvedPolicyContext)) {
          throw httpError('SAFETY_POLICY_CONTEXT_INVALID');
        }

        const transitioned = await transitionCaseStatus(asSafetyWriteTx(tx), {
          caseId,
          expectedVersion: locked.version,
          toStatus: 'WAITING',
        });
        if (!transitioned) throw httpError('STALE_CASE_VERSION');

        const riskEventId = await insertRiskResolvedRiskEvent(asSafetyWriteTx(tx), {
          familyId,
          caseId,
          actorAccountId: input.accountId,
          decisionCaseVersion: locked.version,
          resolutionOfRiskEventId: holdTrace.id,
          evidenceRefs: input.reviewEvidenceRefs,
          resolutionAuthorityRef: authority.authorityRef,
        });

        await insertSafetyCaseEvent(asSafetyWriteTx(tx), {
          familyId,
          caseId,
          actorAccountId: input.accountId,
          eventType: 'CASE_RISK_RESOLVED',
          fromStatus: 'SAFETY_HOLD',
          toStatus: 'WAITING',
          fromVersion: locked.version,
          toVersion: transitioned.version,
          riskEventId,
        });

        await insertSafetyAuditEvent(asSafetyWriteTx(tx), {
          familyId,
          caseId,
          actorAccountId: input.accountId,
          eventType: 'CASE_RISK_RESOLVED',
          riskEventId,
          fromVersion: locked.version,
          toVersion: transitioned.version,
          resolutionAuthorityRef: authority.authorityRef,
          resolutionPolicyContext: input.approvedPolicyContext,
          ...(authority.staffIdentityId === undefined
            ? {}
            : {
                staffAuthority: {
                  staffIdentityId: authority.staffIdentityId,
                  ...(authority.capabilityGrantId === undefined
                    ? {}
                    : { capabilityGrantId: authority.capabilityGrantId }),
                  ...(authority.caseAssignmentId === undefined
                    ? {}
                    : { caseAssignmentId: authority.caseAssignmentId }),
                },
              }),
        });

        const body: ResolveRiskResponse = {
          caseId,
          status: 'WAITING',
          phase: transitioned.phase,
          fromStatus: 'SAFETY_HOLD',
          fromVersion: locked.version,
          version: transitioned.version,
          riskEventId,
        };

        // Idempotency completion stays in the same transaction. No previous
        // phase/task/plan/reminder/schedule is resumed or recreated.
        await completeIdempotency(client, {
          actorAccountId: input.accountId,
          commandType: RESOLVE_RISK_COMMAND,
          keyBytes,
          status: 200,
          body,
        });

        return { status: 200, body };
      }
    );
  } catch (error) {
    if (isSafetyError(error)) throw httpError(error.code);

    rethrowStaffAuthorityGateError(error);
  }
}