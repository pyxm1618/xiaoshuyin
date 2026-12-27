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
import { caseIdempotencyKeyBytes } from './cases.js';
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
/** Explicit processing scope: absence of a subject must be declared, never inferred. */
export type ReferralEvidenceProcessingScope =
  | { readonly kind: 'NOT_REQUIRED' }
  | { readonly kind: 'REQUIRED'; readonly subjectPersonId: string };

export interface ReferralEvidenceSource {
  /** Optional OUTCOME_SELECTION coverage only: old commands need no coverage declaration. */
  prepareCase?: OutcomeCaseCoverage['prepareCase'];
  /** Resolve only eligibility metadata and pin the exact use permission before reading protected evidence. */
  resolveProcessingScope(request: ReferralEvidenceRequest): Promise<
    | { readonly status: 'VERIFIED'; readonly processing: ReferralEvidenceProcessingScope }
    | { readonly status: 'INVALID' | 'UNAVAILABLE' }
  >;
  resolve(request: ReferralEvidenceRequest): Promise<ReferralEvidenceResolution>;
}

/** Exact audience and immutable resource version for a Staff-only selection.
 * These reads are injected into the existing identity transaction. An adapter
 * must lock its source/permission against revocation to transaction end. It
 * may return only references from a complete current query and separately
 * approved display copy; never derive Staff disclosure from a family offer.
 */
export interface ReferralSelectionScope {
  readonly caseId: string; readonly familyId: string; readonly referralId: string;
  readonly resourceId: string; readonly resourceVersion: number;
  readonly assignmentId: string; readonly actorAccountId: string; readonly actorPersonId: string;
}
export interface ReferralContactSelectionSource {
  list(scope: ReferralSelectionScope): Promise<
    | { status: 'VERIFIED'; scope: ReferralSelectionScope; validUntil: Date | null; references: readonly ReferralEvidenceRef[] }
    | { status: 'UNAVAILABLE' }
  >;
  /** Called only after current lawful processing and an exact ATTEMPTED proof.
   * Both strings must be specifically approved non-identifying summaries for
   * this operator/use; never return free text or a contact path.
   */
  display(scope: ReferralSelectionScope, reference: ReferralEvidenceRef): Promise<
    | { status: 'VERIFIED'; scope: ReferralSelectionScope; evidence: ReferralEvidenceRef; validUntil: Date | null;
        serviceLabel: string; description: string }
    | { status: 'UNAVAILABLE' }
  >;
}

/** Internal, transaction-bound, no production authority is wired here. Both
 * providers independently pin the same case-pair revision, for both purposes,
 * including an empty workset. Replacing coverage or its members must contend
 * with the held revision lock. No occurrence or display is read by prepareCase.
 * All work runs on the supplied revocable transaction and honors its signal.
 * Sources may not use unbounded external I/O or retain separate resources. */
export type OutcomeCaseScope = Pick<ReferralSelectionScope,'caseId'|'familyId'|'assignmentId'|'actorAccountId'|'actorPersonId'>;
export type OutcomeScope = ReferralSelectionScope & { readonly referralVersion: number };
export type OutcomeChoice = {kind:'CONNECTED'; handoffEvidenceRef:ReferralEvidenceRef} |
  {kind:'UNREACHABLE'; evidenceRefs:readonly ReferralEvidenceRef[]};
export interface OutcomeCaseCoverage {
  prepareCase(scope:OutcomeCaseScope, signal:AbortSignal):Promise<{status:'UNAVAILABLE'}|{status:'VERIFIED';scope:OutcomeCaseScope;
    purposes:readonly ['RECORD_CONNECTED','MARK_UNREACHABLE']; revision:string; validUntil:Date|null}>;
}
export interface ReferralOutcomeSelectionSource extends OutcomeCaseCoverage {
  list(scope:OutcomeScope, revision:string, signal:AbortSignal):Promise<{status:'UNAVAILABLE'}|{status:'VERIFIED';scope:OutcomeScope;
    revision:string;choices:readonly OutcomeChoice[];validUntil:Date|null}>;
  display(scope:OutcomeScope, revision:string, choice:OutcomeChoice, signal:AbortSignal):Promise<{status:'UNAVAILABLE'}|{status:'VERIFIED';
    scope:OutcomeScope;revision:string;choice:OutcomeChoice;validUntil:Date|null;serviceLabel:string;description:string}>;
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
  readonly expectedCaseVersion: number;
  readonly idempotencyKey: string;
  readonly sessionEpoch: number;
}

export interface ReferralCommandInput {
  readonly caseId: string;
  readonly familyId: string;
  readonly referralId: string;
  readonly expectedVersion: number;
  readonly idempotencyKey: string;
  readonly sessionEpoch: number;
}

export interface StaffReferralEvidenceInput extends ReferralCommandInput {
  readonly proof: ReferralOccurrenceProof;
  /** Exact qualified subjects bound by the admitted source for this command. */
  readonly subjectPersonIds: readonly string[];
}

export interface StaffReferralUnreachableInput extends ReferralCommandInput {
  readonly proofs: readonly ReferralOccurrenceProof[];
  /** Exact qualified subjects bound by the admitted source for this command. */
  readonly subjectPersonIds: readonly string[];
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

async function readReferralRow(
  tx: Tx,
  input: { caseId: string; familyId: string; referralId: string }
): Promise<ReferralDbRow> {
  const { rows } = await tx.query<ReferralDbRow>(
    `SELECT ${REFERRAL_COLUMNS}
       FROM referrals
      WHERE id = $1 AND case_id = $2 AND family_id = $3`,
    [input.referralId, input.caseId, input.familyId]
  );
  const row = rows[0];
  if (!row) {
    throw referralError('REFERRAL_NOT_FOUND', 'Referral not found');
  }
  return row;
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
  options: {
    readonly provenance: 'APPROVED' | 'TEST';
    readonly resolveAdmission: (input: ReferralResourceSourceInput) => Promise<ReferralResourceAdmission | null>;
    readonly readProjection: (input: ReferralResourceSourceInput) => Promise<(SupportResourceDbRow & { successor_at: Date | null }) | null>;
  }
): ReferralResourceSource {
  return {
    async resolve(input): Promise<ReferralResourceResolution> {
      const row = await options.readProjection(input);
      if (!row || row.content_hash !== hashPayload(resourceContent(row))) return { status: 'UNAVAILABLE' };
      const admission = await options.resolveAdmission(input);
      if (!admission) return { status: 'UNAVAILABLE' };
      if (row.provenance !== options.provenance) {
        return { status: 'DENIED' };
      }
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

      const successorAt = row.successor_at;
      if (successorAt !== null && !(successorAt instanceof Date)) {
        throw new Error('Referral resource successor returned an invalid release boundary');
      }
      const validUntil = [approval.validUntil, resource.validUntil, successorAt]
        .filter((expiry): expiry is Date => expiry !== null)
        .reduce<Date | null>((earliest, expiry) => earliest === null || expiry < earliest ? expiry : earliest, null);
      return { status: 'VERIFIED', resource: { ...resource, validUntil } };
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
      readonly validUntil: Date | null;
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
                assignment.person_id::text AS person_id,
                least(assignment.valid_until, capability_grant.valid_until) AS valid_until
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
      const validUntil = row['valid_until'];
      if (
        typeof assignmentId !== 'string' ||
        typeof familyId !== 'string' ||
        typeof caseId !== 'string' ||
        typeof accountId !== 'string' ||
        typeof personId !== 'string' ||
        (validUntil !== null && (!(validUntil instanceof Date) || !Number.isFinite(validUntil.getTime()))) ||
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
        validUntil,
        familyId,
        caseId,
        accountId,
        personId,
      };
    },
  };
}

async function writeReferralCommand(
  tx: Tx,
  command: ReferralCommand,
  input: {
    caseId: string;
    familyId: string;
    referralId?: string;
    expectedVersion: number;
    resourceId?: string;
    resourceVersion?: number;
    expectedContentHash?: string;
    idempotencyKey: string;
    sessionEpoch: number;
    subjectPersonIds?: readonly string[];
  },
  occurrenceMetadata: Record<string, unknown> = {},
): Promise<ReferralReceipt> {
  try {
    const { rows: [recorded] } = await tx.query<ReferralDbRow>(
      `SELECT ${REFERRAL_COLUMNS}
         FROM app.write_referral_command($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [command, input.caseId, input.familyId, input.referralId ?? null, input.expectedVersion,
        input.resourceId ?? null, input.resourceVersion ?? null, input.expectedContentHash ?? null,
        JSON.stringify(occurrenceMetadata), caseIdempotencyKeyBytes(input.idempotencyKey), input.sessionEpoch,
        input.subjectPersonIds ?? []],
    );
    if (!recorded) throw new Error('Protected Referral command did not return a receipt');
    return toReceipt(recorded, recorded.updated_at);
  } catch (error) {
    if (error instanceof Error && 'code' in error) {
      if (error.code === '23514' && error.message === 'REFERRAL_VERSION_CONFLICT') {
        throw referralError('REFERRAL_VERSION_CONFLICT', 'Referral version is stale');
      }
      if ((error.code === '23514' && error.message === 'REFERRAL_RESOURCE_UNAVAILABLE') ||
          (error.code === '42501' && error.message === 'REFERRAL_WRITE_SOURCE_REQUIRED' &&
            (command === 'CREATE' || command === 'ACCEPT'))) {
        throw referralError('REFERRAL_RESOURCE_UNAVAILABLE', 'Support resource projection is not currently authorized');
      }
      if (error.code === '42501' && error.message === 'REFERRAL_WRITE_SOURCE_REQUIRED') {
        throw referralError('REFERRAL_EVIDENCE_INVALID', 'Referral source did not authorize this occurrence');
      }
      if (error.code === '42501' &&
          (error.message === 'REFERRAL_SUBJECT_QUALIFICATION_REQUIRED' ||
           error.message === 'REFERRAL_SUBJECT_PROCESSING_NOT_COVERED')) {
        throw referralError('REFERRAL_EVIDENCE_INVALID', 'Referral subject processing is not currently authorized');
      }
    }
    throw error;
  }
}

/** CreateReferral: PROPOSED at version 1 for an exact current resource. */
export async function createReferral(
  tx: Tx,
  input: CreateReferralInput & { readonly expectedContentHash: string }
): Promise<ReferralReceipt> {
  if (
    !isValidLocatorPart(input.caseId) ||
    !isValidLocatorPart(input.familyId) ||
    !Number.isInteger(input.resourceVersion) ||
    input.resourceVersion < 1
  ) {
    throw referralError('VALIDATION_ERROR', 'invalid CreateReferral scope');
  }
  return writeReferralCommand(tx, 'CREATE', { ...input, expectedVersion: input.expectedCaseVersion });
}

async function advanceReferral(
  tx: Tx,
  input: {
    caseId: string;
    familyId: string;
    referralId: string;
    expectedVersion: number;
    idempotencyKey: string;
    sessionEpoch: number;
    command: Exclude<ReferralCommand, 'CREATE' | 'DECLINE'>;
    expectedContentHash?: string;
    proof?: ReferralOccurrenceProof;
    proofs?: readonly ReferralOccurrenceProof[];
    subjectPersonIds?: readonly string[];
  }
): Promise<ReferralReceipt> {
  assertVersion(input.expectedVersion);
  const current = await readReferralRow(tx, input);
  if (current.version !== input.expectedVersion) {
    throw referralError(
      'REFERRAL_VERSION_CONFLICT',
      'Referral version is stale'
    );
  }
  nextReferralStatus(current.status, input.command);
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

  return writeReferralCommand(tx, input.command, input, occurrenceMetadata);
}

export async function acceptReferral(
  tx: Tx,
  input: ReferralCommandInput & { readonly expectedContentHash: string }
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
  const current = await readReferralRow(tx, input);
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
  return writeReferralCommand(tx, 'DECLINE', input);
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
    'SELECT app.referral_current_handoff_reference($1, $2, $3, $4) AS evidence',
    [current.caseId, current.familyId, current.id, current.version],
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

/** Selection needs the resource version for the accepted rows only. Its caller
 * has already pinned Staff assignment and Case; the full rows stay internal. */
export async function listAcceptedStaffReferrals(tx: Tx, scope: { caseId: string; familyId: string }) {
  const { rows } = await tx.query<ReferralDbRow>(
    `SELECT ${REFERRAL_COLUMNS} FROM referrals
      WHERE case_id = $1 AND family_id = $2 AND status = 'ACCEPTED'
      ORDER BY created_at ASC, id ASC`,
    [scope.caseId, scope.familyId],
  );
  return rows.map(toRecord);
}

/** Read only actionable metadata inside the current exact Staff Case context. */
export async function listStaffReferralWorkItems(tx: Tx, scope: { caseId: string; familyId: string }) {
  const { rows } = await tx.query<Pick<ReferralDbRow, 'id' | 'status' | 'version' | 'updated_at'>>(
    `SELECT id, status, version, updated_at
       FROM referrals
      WHERE case_id = $1 AND family_id = $2 AND status IN ('ACCEPTED', 'CONTACTED')
      ORDER BY created_at ASC, id ASC`,
    [scope.caseId, scope.familyId],
  );
  return rows.map(({ id, status, version, updated_at }) => ({
    referralId: id, status, version, recordedAt: updated_at.toISOString(),
  }));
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
