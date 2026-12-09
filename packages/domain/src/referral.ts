/**
 * Slice 35 — Referral domain.
 *
 * Six frozen commands and one legal transition graph. Every write goes through
 * these entrypoints: the referral row, its exact transition case_event and the
 * minimal business audit fact are written atomically in the caller's checked-out
 * transaction. No low-level writer is exported.
 *
 * Migration 079 remains the physical authority for the graph, history chain,
 * scope consistency and RLS. This module never writes Case lifecycle facts.
 */

import { hashPayload } from './idempotency.js';
import type { Tx } from './repository.js';
import type { ReferralStatus } from './referral-schema.js';

export type ReferralCommand =
  | 'CREATE'
  | 'ACCEPT'
  | 'DECLINE'
  | 'RECORD_CONTACTED'
  | 'RECORD_CONNECTED'
  | 'MARK_UNREACHABLE';

export const REFERRAL_COMMAND = {
  CREATE: 'CREATE',
  ACCEPT: 'ACCEPT',
  DECLINE: 'DECLINE',
  RECORD_CONTACTED: 'RECORD_CONTACTED',
  RECORD_CONNECTED: 'RECORD_CONNECTED',
  MARK_UNREACHABLE: 'MARK_UNREACHABLE',
} as const satisfies Record<ReferralCommand, ReferralCommand>;

export type ReferralErrorCode =
  | 'REFERRAL_NOT_FOUND'
  | 'REFERRAL_VERSION_CONFLICT'
  | 'REFERRAL_STATE_CONFLICT'
  | 'REFERRAL_RESOURCE_UNAVAILABLE'
  | 'REFERRAL_EVIDENCE_INVALID'
  | 'VALIDATION_ERROR';

export class ReferralError extends Error {
  readonly code: ReferralErrorCode;

  constructor(code: ReferralErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'ReferralError';
    this.code = code;
  }
}

export function referralError(
  code: ReferralErrorCode,
  message?: string
): ReferralError {
  return new ReferralError(code, message);
}

/** Opaque, server-owned reference to one immutable evidence record version. */
export interface ReferralEvidenceRef {
  readonly sourceId: string;
  readonly recordId: string;
  readonly recordVersion: string;
}

export interface ReferralOccurrenceProof {
  readonly evidence: ReferralEvidenceRef;
  /** Actual real-world occurrence time, ISO-8601 (server-resolved). */
  readonly occurredAt: string;
  readonly referralId: string;
  readonly caseId: string;
  readonly resourceId: string;
  readonly resourceVersion: number;
  readonly outcome: 'ATTEMPTED' | 'CONNECTED' | 'FAILED';
}

export type ReferralEvidenceUse = 'RECORD_CONTACTED' | 'RECORD_CONNECTED' | 'MARK_UNREACHABLE' | 'VERIFY_CURRENT_HANDOFF';

export interface ReferralEvidenceRequest {
  readonly use: ReferralEvidenceUse;
  readonly reference: ReferralEvidenceRef;
  readonly referral: ReferralRecord;
  readonly actorAccountId: string;
  readonly actorPersonId: string;
}

export type ReferralEvidenceResolution =
  | {
      readonly status: 'VERIFIED';
      readonly proof: ReferralOccurrenceProof;
      /** Earliest expiry of the source and applicable lawful use. */
      readonly validUntil: Date | null;
    }
  | { readonly status: 'INVALID' | 'UNAVAILABLE' };

/** A server-owned source must hold its authoritative revocation locks until
 * transaction end and verify historical occurrence and current permitted use.
 * A locator or a remote observation without this guarantee cannot admit use.
 */
export interface ReferralEvidenceSource {
  resolve(request: ReferralEvidenceRequest): Promise<ReferralEvidenceResolution>;
}

export interface ReferralRecord {
  readonly id: string;
  readonly caseId: string;
  readonly familyId: string;
  readonly resourceId: string;
  readonly resourceVersion: number;
  readonly status: ReferralStatus;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** Minimal mutation receipt (frozen §7 projection). */
export interface ReferralReceipt {
  readonly id: string;
  readonly caseId: string;
  readonly status: ReferralStatus;
  readonly version: number;
  readonly recordedAt: Date;
}

export interface CreateReferralInput {
  readonly caseId: string;
  readonly familyId: string;
  readonly resourceId: string;
  readonly resourceVersion: number;
  readonly actorAccountId: string;
}

export interface ReferralCommandInput {
  readonly caseId: string;
  readonly familyId: string;
  readonly referralId: string;
  readonly expectedVersion: number;
  readonly actorAccountId: string;
}

export interface StaffReferralEvidenceInput extends ReferralCommandInput {
  readonly proof: ReferralOccurrenceProof;
}

export interface StaffReferralUnreachableInput extends ReferralCommandInput {
  readonly proofs: readonly ReferralOccurrenceProof[];
}

const EVIDENCE_PART = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const MAX_LOCATOR_BYTES = 128;
const OCCURRED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

export function isValidLocatorPart(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    EVIDENCE_PART.test(value) &&
    new TextEncoder().encode(value).byteLength <= MAX_LOCATOR_BYTES
  );
}

export function isValidEvidenceRef(value: unknown): value is ReferralEvidenceRef {
  if (typeof value !== 'object' || value === null) return false;
  const ref = value as Record<string, unknown>;
  return (
    Object.keys(ref).length === 3 &&
    isValidLocatorPart(ref['sourceId']) &&
    isValidLocatorPart(ref['recordId']) &&
    isValidLocatorPart(ref['recordVersion'])
  );
}

export function assertEvidenceRef(
  value: unknown,
  label = 'evidenceRef'
): ReferralEvidenceRef {
  if (!isValidEvidenceRef(value)) {
    throw referralError(
      'REFERRAL_EVIDENCE_INVALID',
      label + ' must be an opaque {sourceId, recordId, recordVersion} locator'
    );
  }
  return value;
}

function assertOccurredAt(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length > 64 ||
    !OCCURRED_AT.test(value) ||
    Number.isNaN(Date.parse(value))
  ) {
    throw referralError(
      'REFERRAL_EVIDENCE_INVALID',
      'occurredAt must be a real ISO-8601 instant'
    );
  }
  return value;
}

function assertProofScope(
  proof: ReferralOccurrenceProof,
  input: {
    referralId: string;
    caseId: string;
    resourceId: string;
    resourceVersion: number;
    outcome: ReferralOccurrenceProof['outcome'];
  }
): ReferralOccurrenceProof {
  if (typeof proof !== 'object' || proof === null) {
    throw referralError('REFERRAL_EVIDENCE_INVALID', 'occurrence proof missing');
  }
  assertEvidenceRef(proof.evidence);
  assertOccurredAt(proof.occurredAt);
  if (
    proof.referralId !== input.referralId ||
    proof.caseId !== input.caseId ||
    proof.resourceId !== input.resourceId ||
    proof.resourceVersion !== input.resourceVersion ||
    proof.outcome !== input.outcome
  ) {
    throw referralError(
      'REFERRAL_EVIDENCE_INVALID',
      'occurrence proof does not match the exact Referral scope'
    );
  }
  return proof;
}

const LEGAL_TRANSITIONS: Readonly<
  Record<ReferralCommand, readonly ReferralStatus[]>
> = {
  CREATE: [],
  ACCEPT: ['PROPOSED'],
  DECLINE: ['PROPOSED', 'ACCEPTED', 'CONTACTED', 'CONNECTED', 'UNREACHABLE'],
  RECORD_CONTACTED: ['ACCEPTED'],
  RECORD_CONNECTED: ['CONTACTED'],
  MARK_UNREACHABLE: ['CONTACTED'],
};

const NEXT_STATUS: Readonly<Record<Exclude<ReferralCommand, 'DECLINE'>, ReferralStatus>> = {
  CREATE: 'PROPOSED',
  ACCEPT: 'ACCEPTED',
  RECORD_CONTACTED: 'CONTACTED',
  RECORD_CONNECTED: 'CONNECTED',
  MARK_UNREACHABLE: 'UNREACHABLE',
};

/** Pure graph: the only legal next status, or a state conflict. */
export function nextReferralStatus(
  current: ReferralStatus,
  command: ReferralCommand
): ReferralStatus {
  if (!LEGAL_TRANSITIONS[command].includes(current)) {
    throw referralError(
      'REFERRAL_STATE_CONFLICT',
      'Referral ' + current + ' -> ' + command + ' is not legal'
    );
  }
  return command === 'DECLINE' ? 'DECLINED' : NEXT_STATUS[command];
}

const EVENT_TYPE: Readonly<Record<ReferralStatus, string>> = {
  PROPOSED: 'REFERRAL_CREATED',
  ACCEPTED: 'REFERRAL_ACCEPTED',
  CONTACTED: 'REFERRAL_CONTACTED',
  CONNECTED: 'REFERRAL_CONNECTED',
  DECLINED: 'REFERRAL_DECLINED',
  UNREACHABLE: 'REFERRAL_UNREACHABLE',
};

interface ReferralDbRow {
  id: string;
  case_id: string;
  family_id: string;
  resource_id: string;
  resource_version: number;
  status: ReferralStatus;
  version: number;
  created_at: Date;
  updated_at: Date;
}

const REFERRAL_COLUMNS =
  'id, case_id, family_id, resource_id, resource_version, status, version, created_at, updated_at';

function toRecord(row: ReferralDbRow): ReferralRecord {
  return {
    id: row.id,
    caseId: row.case_id,
    familyId: row.family_id,
    resourceId: row.resource_id,
    resourceVersion: row.resource_version,
    status: row.status,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toReceipt(row: ReferralDbRow, recordedAt: Date): ReferralReceipt {
  return {
    id: row.id,
    caseId: row.case_id,
    status: row.status,
    version: row.version,
    recordedAt,
  };
}

function assertVersion(expectedVersion: number): void {
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
    throw referralError('REFERRAL_VERSION_CONFLICT', 'expected version is invalid');
  }
}

async function lockReferral(
  tx: Tx,
  input: { caseId: string; familyId: string; referralId: string }
): Promise<ReferralDbRow> {
  const { rows } = await tx.query<ReferralDbRow>(
    `SELECT ${REFERRAL_COLUMNS}
       FROM referrals
      WHERE id = $1 AND case_id = $2 AND family_id = $3
      FOR UPDATE`,
    [input.referralId, input.caseId, input.familyId]
  );
  const row = rows[0];
  if (!row) {
    throw referralError('REFERRAL_NOT_FOUND', 'Referral not found');
  }
  return row;
}

async function insertReferralEvent(
  tx: Tx,
  input: {
    familyId: string;
    caseId: string;
    actorAccountId: string;
    eventType: string;
    metadata: Record<string, unknown>;
  }
): Promise<void> {
  await tx.query(
    `INSERT INTO case_events
       (family_id, case_id, actor_account_id, event_type, metadata)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [
      input.familyId,
      input.caseId,
      input.actorAccountId,
      input.eventType,
      JSON.stringify(input.metadata),
    ]
  );
}

async function insertReferralAudit(
  tx: Tx,
  input: {
    familyId: string;
    actorAccountId: string;
    eventType: string;
    referralId: string;
    status: ReferralStatus;
    version: number;
  }
): Promise<void> {
  await tx.query(
    `INSERT INTO business_audit_events
       (family_id, actor_account_id, event_type, resource_type, resource_id, metadata)
     VALUES ($1, $2, $3, 'REFERRAL', $4, $5::jsonb)`,
    [
      input.familyId,
      input.actorAccountId,
      input.eventType,
      input.referralId,
      JSON.stringify({ status: input.status, version: input.version }),
    ]
  );
}

interface SupportResourceDbRow {
  resource_id: string;
  resource_version: number;
  provenance: string;
  source_id: string;
  source_record_id: string;
  source_record_version: string;
  approval_ref: string;
  display_name: string;
  contact_path: string;
  applicable_audience: string;
  applicable_region: string;
  applicable_purpose: string;
  content_hash: string;
  valid_from: Date | null;
  valid_until: Date | null;
}

/**
 * The resource owner takes the transaction lock before checking the effective
 * revision. Read the immutable projection after the lock has been acquired.
 */
async function readCurrentSupportResource(
  reader: ReferralQuery,
  input: { resourceId: string; resourceVersion: number }
): Promise<SupportResourceDbRow | null> {
  const parameters = [input.resourceId, input.resourceVersion];
  const { rows: currentRows } = await reader.query(
    'SELECT app.referral_resource_current($1::uuid, $2::integer) AS current',
    parameters
  );
  const current = currentRows[0]?.current;
  if (typeof current !== 'boolean') {
    throw new Error('Referral resource currentness check returned an invalid result');
  }
  if (!current) return null;

  const { rows } = await reader.query(
    `SELECT resource_id, resource_version, provenance,
            source_id, source_record_id, source_record_version, approval_ref,
            display_name, contact_path, applicable_audience, applicable_region,
            applicable_purpose, content_hash, valid_from, valid_until
       FROM support_resources
      WHERE resource_id = $1 AND resource_version = $2
        AND approval_status = 'APPROVED'
        AND valid_from <= clock_timestamp()
        AND (valid_until IS NULL OR valid_until > clock_timestamp())`,
    parameters
  );
  const row = (rows[0] as unknown as SupportResourceDbRow | undefined) ?? null;
  return row && row.content_hash === hashPayload(resourceContent(row)) ? row : null;
}

async function requireCurrentSupportResource(
  reader: ReferralQuery,
  input: { resourceId: string; resourceVersion: number; expectedContentHash?: string }
): Promise<SupportResourceDbRow> {
  const row = await readCurrentSupportResource(reader, input);
  if (
    !row ||
    (input.expectedContentHash !== undefined && row.content_hash !== input.expectedContentHash)
  ) {
    throw referralError(
      'REFERRAL_RESOURCE_UNAVAILABLE',
      'Support resource version is not currently available'
    );
  }
  return row;
}

export interface ReferralResourceFact {
  readonly resourceId: string;
  readonly resourceVersion: number;
  readonly source: ReferralEvidenceRef;
  readonly approvalRef: string;
  readonly displayName: string;
  readonly contactPath: string;
  readonly applicableAudience: string;
  readonly applicableRegion: string;
  readonly applicablePurpose: string;
  readonly contentHash: string;
  readonly validFrom: Date | null;
  readonly validUntil: Date | null;
}

export type ReferralResourceResolution =
  | { readonly status: 'VERIFIED'; readonly resource: ReferralResourceFact }
  | { readonly status: 'UNAVAILABLE' }
  | { readonly status: 'DENIED' };

function resourceContent(row: SupportResourceDbRow) {
  return {
    displayName: row.display_name,
    contactPath: row.contact_path,
    applicableAudience: row.applicable_audience,
    applicableRegion: row.applicable_region,
    applicablePurpose: row.applicable_purpose,
  };
}

function toResourceFact(row: SupportResourceDbRow): ReferralResourceFact {
  return {
    resourceId: row.resource_id,
    resourceVersion: row.resource_version,
    source: {
      sourceId: row.source_id,
      recordId: row.source_record_id,
      recordVersion: row.source_record_version,
    },
    approvalRef: row.approval_ref,
    ...resourceContent(row),
    contentHash: row.content_hash,
    validFrom: row.valid_from,
    validUntil: row.valid_until,
  };
}

export interface ReferralResourceSourceInput {
  readonly caseId: string;
  readonly familyId: string;
  readonly resourceId: string;
  readonly resourceVersion: number;
}

export interface ReferralResourceAdmission {
  readonly approval: Pick<
    ReferralResourceFact,
    | 'resourceId'
    | 'resourceVersion'
    | 'source'
    | 'approvalRef'
    | 'contentHash'
    | 'applicableAudience'
    | 'applicableRegion'
    | 'applicablePurpose'
    | 'validUntil'
  >;
  readonly scope: {
    readonly caseId: string;
    readonly familyId: string;
    readonly audience: string;
    readonly region: string;
    readonly purpose: string;
  };
}

/**
 * Server-owned resource source. Group I has no admitted production source, so
 * the production source is deterministically UNAVAILABLE. Tests inject an
 * adapter over isolated provenance=TEST rows; no request field selects it.
 */
export interface ReferralResourceSource {
  resolve(input: ReferralResourceSourceInput): Promise<ReferralResourceResolution>;
}

export function createUnavailableReferralResourceSource(): ReferralResourceSource {
  return {
    async resolve(): Promise<ReferralResourceResolution> {
      return { status: 'UNAVAILABLE' };
    },
  };
}

export interface ReferralQuery {
  query(
    text: string,
    values: unknown[]
  ): Promise<{ rows: Array<Record<string, unknown>> }>;
}

/**
 * An admitted source must supply independently verified approval and use
 * scope in the same transaction. The stored resource is only a projection.
 */
export function createPersistedReferralResourceSource(
  reader: ReferralQuery,
  options: {
    readonly provenance: 'APPROVED' | 'TEST';
    readonly resolveAdmission: (input: ReferralResourceSourceInput) => Promise<ReferralResourceAdmission | null>;
  }
): ReferralResourceSource {
  return {
    async resolve(input): Promise<ReferralResourceResolution> {
      const row = await readCurrentSupportResource(reader, input);
      if (!row) return { status: 'UNAVAILABLE' };
      if (row.provenance !== options.provenance) {
        return { status: 'DENIED' };
      }
      const admission = await options.resolveAdmission(input);
      if (!admission) return { status: 'UNAVAILABLE' };

      const resource = toResourceFact(row);
      const { approval, scope } = admission;
      if (
        approval.resourceId !== resource.resourceId ||
        approval.resourceVersion !== resource.resourceVersion ||
        approval.source.sourceId !== resource.source.sourceId ||
        approval.source.recordId !== resource.source.recordId ||
        approval.source.recordVersion !== resource.source.recordVersion ||
        approval.approvalRef !== resource.approvalRef ||
        approval.contentHash !== resource.contentHash ||
        approval.applicableAudience !== resource.applicableAudience ||
        approval.applicableRegion !== resource.applicableRegion ||
        approval.applicablePurpose !== resource.applicablePurpose ||
        scope.caseId !== input.caseId ||
        scope.familyId !== input.familyId ||
        scope.audience !== approval.applicableAudience ||
        scope.region !== approval.applicableRegion ||
        scope.purpose !== approval.applicablePurpose
      ) {
        return { status: 'DENIED' };
      }

      const approvalExpiry = approval.validUntil;
      const resourceExpiry = resource.validUntil;
      return {
        status: 'VERIFIED',
        resource: {
          ...resource,
          validUntil:
            approvalExpiry !== null && (resourceExpiry === null || approvalExpiry < resourceExpiry)
              ? approvalExpiry
              : resourceExpiry,
        },
      };
    },
  };
}

/**
 * Production Staff EXCEPTION_SUPPORT fact source (same DB transaction).
 * It only reports the current exact assignment; the single authorize() seam
 * still decides. Mirrors the C3 lock protocol via
 * app.set_staff_referral_case_context().
 */
export type ExceptionSupportFact =
  | {
      readonly status: 'VERIFIED';
      readonly assignmentId: string;
      readonly authorityRef: string;
      readonly familyId: string;
      readonly caseId: string;
      readonly accountId: string;
      readonly personId: string;
    }
  | { readonly status: 'DENIED' }
  | { readonly status: 'UNAVAILABLE' };

export interface ExceptionSupportInput {
  readonly caseId: string;
  readonly accountId: string;
  readonly personId: string;
}

export function createProductionExceptionSupportSource(
  reader: ReferralQuery
): {
  resolve(input: ExceptionSupportInput): Promise<ExceptionSupportFact>;
} {
  return {
    async resolve(input) {
      const result = await reader.query(
        `SELECT assignment.id::text AS assignment_id,
                assignment.family_id::text AS family_id,
                assignment.case_id::text AS case_id,
                assignment.account_id::text AS account_id,
                assignment.person_id::text AS person_id
           FROM staff_assignments assignment
           JOIN staff_assignments capability_grant
             ON capability_grant.id = assignment.capability_grant_id
           JOIN accounts reviewer_account
             ON reviewer_account.id = assignment.account_id
          WHERE assignment.account_id = $1
            AND assignment.person_id = $2
            AND assignment.case_id = $3
            AND assignment.scope_type = 'CASE'
            AND assignment.capability = 'EXCEPTION_SUPPORT'
            AND assignment.revoked_at IS NULL
            AND assignment.valid_from <= clock_timestamp()
            AND (assignment.valid_until IS NULL OR assignment.valid_until > clock_timestamp())
            AND capability_grant.scope_type = 'GLOBAL'
            AND capability_grant.capability = 'EXCEPTION_SUPPORT'
            AND capability_grant.account_id = assignment.account_id
            AND capability_grant.person_id = assignment.person_id
            AND capability_grant.revoked_at IS NULL
            AND capability_grant.valid_from <= clock_timestamp()
            AND (capability_grant.valid_until IS NULL OR capability_grant.valid_until > clock_timestamp())
            AND reviewer_account.status = 'ACTIVE'
          ORDER BY assignment.id
          LIMIT 2`,
        [input.accountId, input.personId, input.caseId]
      );
      if (result.rows.length !== 1) return { status: 'DENIED' };
      const row = result.rows[0]!;
      const assignmentId = row['assignment_id'];
      const familyId = row['family_id'];
      const caseId = row['case_id'];
      const accountId = row['account_id'];
      const personId = row['person_id'];
      if (
        typeof assignmentId !== 'string' ||
        typeof familyId !== 'string' ||
        typeof caseId !== 'string' ||
        typeof accountId !== 'string' ||
        typeof personId !== 'string' ||
        caseId !== input.caseId ||
        accountId !== input.accountId ||
        personId !== input.personId
      ) {
        return { status: 'DENIED' };
      }
      try {
        const context = await reader.query(
          'SELECT app.set_staff_referral_case_context($1, $2)::text AS family_id',
          [assignmentId, input.caseId]
        );
        const lockedFamilyId = context.rows[0]?.['family_id'];
        if (typeof lockedFamilyId !== 'string' || lockedFamilyId !== familyId) {
          return { status: 'DENIED' };
        }
      } catch (error) {
        if (
          typeof error === 'object' &&
          error !== null &&
          (error as { code?: unknown }).code === '42501'
        ) {
          return { status: 'DENIED' };
        }
        throw error;
      }
      return {
        status: 'VERIFIED',
        assignmentId,
        authorityRef: `staff_assignment:${assignmentId}`,
        familyId,
        caseId,
        accountId,
        personId,
      };
    },
  };
}

/** CreateReferral: PROPOSED at version 1 for an exact current resource. */
export async function createReferral(
  tx: Tx,
  input: CreateReferralInput & { readonly expectedContentHash?: string }
): Promise<ReferralReceipt> {
  if (
    !isValidLocatorPart(input.caseId) ||
    !isValidLocatorPart(input.familyId) ||
    !Number.isInteger(input.resourceVersion) ||
    input.resourceVersion < 1
  ) {
    throw referralError('VALIDATION_ERROR', 'invalid CreateReferral scope');
  }
  const resource = await requireCurrentSupportResource(tx, {
    resourceId: input.resourceId,
    resourceVersion: input.resourceVersion,
    ...(input.expectedContentHash === undefined
      ? {}
      : { expectedContentHash: input.expectedContentHash }),
  });
  const status: ReferralStatus = 'PROPOSED';
  const { rows } = await tx.query<ReferralDbRow>(
    `INSERT INTO referrals (case_id, family_id, resource_id, resource_version)
     VALUES ($1, $2, $3, $4)
     RETURNING ${REFERRAL_COLUMNS}`,
    [input.caseId, input.familyId, input.resourceId, input.resourceVersion]
  );
  const created = rows[0];
  if (!created) {
    throw referralError('REFERRAL_RESOURCE_UNAVAILABLE', 'Referral was not created');
  }
  if (created.resource_version !== resource.resource_version) {
    throw referralError('REFERRAL_RESOURCE_UNAVAILABLE', 'resource version drifted');
  }
  const metadata = {
    referralId: created.id,
    resourceId: created.resource_id,
    resourceVersion: created.resource_version,
    fromStatus: 'NONE',
    toStatus: status,
    version: 1,
  };
  await insertReferralEvent(tx, {
    familyId: created.family_id,
    caseId: created.case_id,
    actorAccountId: input.actorAccountId,
    eventType: EVENT_TYPE[status],
    metadata,
  });
  await insertReferralAudit(tx, {
    familyId: created.family_id,
    actorAccountId: input.actorAccountId,
    eventType: EVENT_TYPE[status],
    referralId: created.id,
    status,
    version: 1,
  });
  return toReceipt(created, created.created_at);
}

async function advanceReferral(
  tx: Tx,
  input: {
    caseId: string;
    familyId: string;
    referralId: string;
    expectedVersion: number;
    actorAccountId: string;
    command: Exclude<ReferralCommand, 'CREATE' | 'DECLINE'>;
    expectedContentHash?: string;
    proof?: ReferralOccurrenceProof;
    proofs?: readonly ReferralOccurrenceProof[];
  }
): Promise<ReferralReceipt> {
  assertVersion(input.expectedVersion);
  const current = await lockReferral(tx, input);
  if (current.version !== input.expectedVersion) {
    throw referralError(
      'REFERRAL_VERSION_CONFLICT',
      'Referral version is stale'
    );
  }
  const next = nextReferralStatus(current.status, input.command);
  if (input.command === 'ACCEPT') {
    await requireCurrentSupportResource(tx, {
      resourceId: current.resource_id,
      resourceVersion: current.resource_version,
      ...(input.expectedContentHash === undefined
        ? {}
        : { expectedContentHash: input.expectedContentHash }),
    });
  }
  const occurrenceMetadata =
    input.command === 'RECORD_CONTACTED' || input.command === 'RECORD_CONNECTED'
      ? (() => {
          const proof = assertProofScope(input.proof as ReferralOccurrenceProof, {
            referralId: current.id,
            caseId: current.case_id,
            resourceId: current.resource_id,
            resourceVersion: current.resource_version,
            outcome:
              input.command === 'RECORD_CONNECTED' ? 'CONNECTED' : 'ATTEMPTED',
          });
          return { evidence: proof.evidence, occurredAt: proof.occurredAt };
        })()
      : input.command === 'MARK_UNREACHABLE'
        ? (() => {
            const proofs = input.proofs;
            if (!Array.isArray(proofs) || proofs.length < 1) {
              throw referralError(
                'REFERRAL_EVIDENCE_INVALID',
                'unreachable evidenceRefs must contain 1..16 locators'
              );
            }
            const evidenceRefs = proofs.map((proof) =>
              assertProofScope(proof, {
                referralId: current.id,
                caseId: current.case_id,
                resourceId: current.resource_id,
                resourceVersion: current.resource_version,
                outcome: 'FAILED',
              }).evidence
            );
            return { evidenceRefs, occurredAt: proofs[0]!.occurredAt };
          })()
        : {};

  const { rows } = await tx.query<ReferralDbRow>(
    `UPDATE referrals
        SET status = $2, version = version + 1, updated_at = clock_timestamp()
      WHERE id = $1 AND version = $3
      RETURNING ${REFERRAL_COLUMNS}`,
    [current.id, next, current.version]
  );
  const updated = rows[0];
  if (!updated) {
    throw referralError('REFERRAL_VERSION_CONFLICT', 'Referral version is stale');
  }
  const metadata: Record<string, unknown> = {
    referralId: updated.id,
    resourceId: updated.resource_id,
    resourceVersion: updated.resource_version,
    fromStatus: current.status,
    toStatus: next,
    version: updated.version,
    ...occurrenceMetadata,
  };
  await insertReferralEvent(tx, {
    familyId: updated.family_id,
    caseId: updated.case_id,
    actorAccountId: input.actorAccountId,
    eventType: EVENT_TYPE[next],
    metadata,
  });
  await insertReferralAudit(tx, {
    familyId: updated.family_id,
    actorAccountId: input.actorAccountId,
    eventType: EVENT_TYPE[next],
    referralId: updated.id,
    status: next,
    version: updated.version,
  });
  return toReceipt(updated, updated.updated_at);
}

export async function acceptReferral(
  tx: Tx,
  input: ReferralCommandInput & { readonly expectedContentHash?: string }
): Promise<ReferralReceipt> {
  return advanceReferral(tx, { ...input, command: 'ACCEPT' });
}

/**
 * DeclineReferral is legal from every non-DECLINED state. A repeated refusal at
 * the same authoritative version is a lawful no-op: it returns the existing
 * receipt without creating a new event or receipt fact.
 */
export async function declineReferral(
  tx: Tx,
  input: ReferralCommandInput
): Promise<ReferralReceipt> {
  assertVersion(input.expectedVersion);
  const current = await lockReferral(tx, input);
  if (current.status === 'DECLINED') {
    if (current.version !== input.expectedVersion) {
      throw referralError('REFERRAL_VERSION_CONFLICT', 'Referral version is stale');
    }
    return toReceipt(current, current.updated_at);
  }
  if (current.version !== input.expectedVersion) {
    throw referralError('REFERRAL_VERSION_CONFLICT', 'Referral version is stale');
  }
  nextReferralStatus(current.status, 'DECLINE');
  const { rows } = await tx.query<ReferralDbRow>(
    `UPDATE referrals
        SET status = 'DECLINED', version = version + 1, updated_at = clock_timestamp()
      WHERE id = $1 AND version = $2
      RETURNING ${REFERRAL_COLUMNS}`,
    [current.id, current.version]
  );
  const updated = rows[0];
  if (!updated) {
    throw referralError('REFERRAL_VERSION_CONFLICT', 'Referral version is stale');
  }
  const metadata = {
    referralId: updated.id,
    resourceId: updated.resource_id,
    resourceVersion: updated.resource_version,
    fromStatus: current.status,
    toStatus: 'DECLINED',
    version: updated.version,
  };
  await insertReferralEvent(tx, {
    familyId: updated.family_id,
    caseId: updated.case_id,
    actorAccountId: input.actorAccountId,
    eventType: 'REFERRAL_DECLINED',
    metadata,
  });
  await insertReferralAudit(tx, {
    familyId: updated.family_id,
    actorAccountId: input.actorAccountId,
    eventType: 'REFERRAL_DECLINED',
    referralId: updated.id,
    status: 'DECLINED',
    version: updated.version,
  });
  return toReceipt(updated, updated.updated_at);
}

export async function recordReferralContacted(
  tx: Tx,
  input: StaffReferralEvidenceInput
): Promise<ReferralReceipt> {
  return advanceReferral(tx, { ...input, command: 'RECORD_CONTACTED' });
}

export async function recordReferralConnected(
  tx: Tx,
  input: StaffReferralEvidenceInput
): Promise<ReferralReceipt> {
  return advanceReferral(tx, { ...input, command: 'RECORD_CONNECTED' });
}

export async function markReferralUnreachable(
  tx: Tx,
  input: StaffReferralUnreachableInput
): Promise<ReferralReceipt> {
  return advanceReferral(tx, { ...input, command: 'MARK_UNREACHABLE' });
}

/** Reads only the handoff that established the supplied current version. */
export async function readReferralHandoffReference(tx: Tx, current: ReferralRecord): Promise<ReferralEvidenceRef | null> {
  if (current.status !== 'CONNECTED') return null;
  const { rows } = await tx.query<{ evidence: unknown }>(
    `SELECT metadata -> 'evidence' AS evidence
       FROM case_events
      WHERE case_id = $1 AND family_id = $2 AND event_type = 'REFERRAL_CONNECTED'
        AND metadata @> $3::jsonb`,
    [current.caseId, current.familyId, JSON.stringify({
      referralId: current.id,
      resourceId: current.resourceId,
      resourceVersion: current.resourceVersion,
      version: current.version,
    })],
  );
  const reference = rows[0]?.evidence;
  return rows.length === 1 && isValidEvidenceRef(reference) ? reference : null;
}

/** Lawful scoped read; RLS decides visibility. Never writes. */
export async function listReferralsForCase(
  tx: Tx,
  caseId: string
): Promise<ReferralRecord[]> {
  const { rows } = await tx.query<ReferralDbRow>(
    `SELECT ${REFERRAL_COLUMNS}
       FROM referrals
      WHERE case_id = $1
      ORDER BY created_at ASC, id ASC`,
    [caseId]
  );
  return rows.map(toRecord);
}

/** Exact scoped read; RLS decides visibility. Never writes. */
export async function getReferral(
  tx: Tx,
  input: { caseId: string; referralId: string }
): Promise<ReferralRecord> {
  const { rows } = await tx.query<ReferralDbRow>(
    `SELECT ${REFERRAL_COLUMNS}
       FROM referrals
      WHERE id = $1 AND case_id = $2`,
    [input.referralId, input.caseId]
  );
  const row = rows[0];
  if (!row) {
    throw referralError('REFERRAL_NOT_FOUND', 'Referral not found');
  }
  return toRecord(row);
}
