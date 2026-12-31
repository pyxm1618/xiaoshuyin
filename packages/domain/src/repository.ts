/**
 * Domain repository — all family-scoped data access lives here.
 * Routes must NOT hold direct SQL for family tables (guard R4).
 */

import type { PoolClient } from 'pg';
import {
  ageGatePublicReasonCode,
  assertMinorProcessingAllowed,
  CURRENT_GUARDIAN_CONSENT_POLICY_VERSION,
  getComplianceProfileForUpdate,
  getConsentRecordForGate,
  getCurrentNoticeHash,
  getCurrentNoticeVersion,
} from '@xiaoshuyin/compliance';
import {
  validateEvidenceProvenance,
  validateEvidenceSourceMessage,
  type EvidenceProvenanceWriter,
  type ProvenanceSource,
} from './provenance.js';

export type Tx = PoolClient;

export interface TransactionIdentityContext {
  accountId: string | null;
  personId: string | null;
  familyId: string | null;
  purpose: string | null;
}

/**
 * Read the authoritative RLS identity bound to the current PostgreSQL
 * transaction. This is package-internal state: callers must compare it before
 * any family/person/Evidence business read rather than trusting a supplied
 * TypeScript context object.
 */
export async function getCurrentTransactionIdentityContext(
  tx: Tx
): Promise<TransactionIdentityContext> {
  const { rows } = await tx.query(
    `SELECT
       app_account_id()::text AS account_id,
       app_person_id()::text AS person_id,
       app_family_id()::text AS family_id,
       app_current_purpose() AS purpose`
  );
  const row = rows[0] ?? {};
  return {
    accountId: row.account_id ?? null,
    personId: row.person_id ?? null,
    familyId: row.family_id ?? null,
    purpose: row.purpose ?? null,
  };
}

// ── Person ──────────────────────────────────────────────────

export interface PersonRow {
  id: string;
  account_id: string | null;
  created_at: Date;
}

export async function getPersonById(tx: Tx, personId: string): Promise<PersonRow | null> {
  const { rows } = await tx.query(
    'SELECT id, account_id, created_at FROM persons WHERE id = $1',
    [personId]
  );
  return rows[0] ?? null;
}

/**
 * Identity-binding Gate / Phase C read: the target Person row is locked so a
 * concurrent binding cannot interleave between Gate 2 and the conditional
 * update. RLS visibility comes from `persons_binding_target_read`.
 */
export async function lockPersonForBinding(tx: Tx, personId: string): Promise<PersonRow | null> {
  const { rows } = await tx.query(
    'SELECT id, account_id, created_at FROM persons WHERE id = $1 FOR UPDATE',
    [personId]
  );
  return rows[0] ?? null;
}

/**
 * Conditional Phase C binding. `account_id IS NULL` and the database unique
 * constraint are the final convergence point; the returned row count is the
 * authoritative outcome (1 = this transaction bound P1, 0 = lost the race).
 */
export async function bindPersonAccountIfUnbound(
  tx: Tx,
  personId: string,
  accountId: string
): Promise<number> {
  const result = await tx.query(
    `UPDATE persons
     SET account_id = $2, updated_at = now()
     WHERE id = $1 AND account_id IS NULL`,
    [personId, accountId]
  );
  return result.rowCount ?? 0;
}

/** Every current Family membership of P1 (used for the multi-family BLOCK). */
export async function getMembershipFamilyIds(tx: Tx, personId: string): Promise<string[]> {
  const { rows } = await tx.query(
    'SELECT family_id FROM family_members WHERE person_id = $1',
    [personId]
  );
  return rows.map((row: { family_id: string }) => row.family_id);
}

export async function getPersonByAccountId(tx: Tx, accountId: string): Promise<PersonRow | null> {
  const { rows } = await tx.query(
    'SELECT id, account_id, created_at FROM persons WHERE account_id = $1',
    [accountId]
  );
  return rows[0] ?? null;
}

export async function insertPerson(
  tx: Tx,
  id: string | null,
  accountId: string | null,
  createdByAccountId: string
): Promise<string> {
  const { rows } = await tx.query(
    'INSERT INTO persons (id, account_id, created_by_account_id) VALUES ($1, $2, $3) RETURNING id',
    [id, accountId, createdByAccountId]
  );
  return rows[0].id;
}

// ── Account (narrow access, R5) ─────────────────────────────

export async function getAccountById(tx: Tx, accountId: string, lock?: 'FOR SHARE') {
  const select = 'SELECT id, created_at, last_login_at, status, session_epoch FROM accounts WHERE id = $1';
  const { rows } = await tx.query(lock === 'FOR SHARE' ? `${select} FOR SHARE` : select, [accountId]);
  return rows[0] ?? null;
}

// ── Family ──────────────────────────────────────────────────

export interface CurrentFamilyRow {
  id: string;
  display_name: string | null;
  created_by_person_id: string;
  created_at: Date;
}

export type CurrentFamilyResolution =
  | { status: 'NONE' }
  | { status: 'RESOLVED'; family: CurrentFamilyRow }
  | { status: 'AMBIGUOUS' };

/**
 * Deterministic current-family resolution (contracts/authorization-and-rls.md §4.4).
 *
 *   membership = 0                          → NONE
 *   membership = 1                          → that family (ownership is irrelevant)
 *   membership > 1 + exactly 1 actor-owned  → that owned family
 *   membership > 1 + otherwise              → AMBIGUOUS (caller must return 409)
 *
 * Selection is rule-based only. There is deliberately no ORDER BY / LIMIT:
 * row order must never manufacture "current family" semantics.
 */
export async function resolveCurrentFamily(
  tx: Tx,
  personId: string
): Promise<CurrentFamilyResolution> {
  const { rows } = await tx.query<CurrentFamilyRow>(
    `SELECT f.id, f.display_name, f.created_by_person_id, f.created_at
     FROM families f
     JOIN family_members fm ON fm.family_id = f.id
     WHERE fm.person_id = $1`,
    [personId]
  );

  const [first] = rows;
  if (!first) return { status: 'NONE' };
  if (rows.length === 1) return { status: 'RESOLVED', family: first };

  const owned = rows.filter((row) => row.created_by_person_id === personId);
  const [ownedFamily] = owned;
  if (owned.length === 1 && ownedFamily) {
    return { status: 'RESOLVED', family: ownedFamily };
  }

  return { status: 'AMBIGUOUS' };
}

export async function getFamilyById(tx: Tx, familyId: string) {
  const { rows } = await tx.query(
    'SELECT created_by_person_id FROM families WHERE id = $1',
    [familyId]
  );
  return rows[0] ?? null;
}

export async function getFamilyByIdFull(tx: Tx, familyId: string) {
  const { rows } = await tx.query(
    `SELECT id, display_name, created_by_person_id, created_at
     FROM families WHERE id = $1`,
    [familyId]
  );
  return rows[0] ?? null;
}

/** Persist a brand-new family through the frozen `app.create_family` entry. */
export async function createFamily(
  tx: Tx,
  familyId: string,
  creatorPersonId: string,
  displayName: string | null
): Promise<void> {
  await tx.query('SELECT app.create_family($1, $2, $3)', [
    familyId,
    creatorPersonId,
    displayName,
  ]);
}

/** PostgreSQL 18 native UUIDv7 generator (never `crypto.randomUUID()`). */
export async function generateUuidv7(tx: Tx): Promise<string> {
  const { rows } = await tx.query('SELECT uuidv7() AS id');
  return rows[0].id;
}


// ── Family Member ───────────────────────────────────────────

export async function insertFamilyMember(tx: Tx, familyId: string, personId: string): Promise<void> {
  await tx.query(
    'INSERT INTO family_members (family_id, person_id) VALUES ($1, $2)',
    [familyId, personId]
  );
}

export async function isFamilyMember(tx: Tx, familyId: string, personId: string): Promise<boolean> {
  const { rows } = await tx.query(
    'SELECT 1 FROM family_members WHERE family_id = $1 AND person_id = $2',
    [familyId, personId]
  );
  return rows.length > 0;
}

export async function countFamilyMembers(tx: Tx, familyId: string): Promise<number> {
  const { rows } = await tx.query(
    'SELECT count(*) as cnt FROM family_members WHERE family_id = $1',
    [familyId]
  );
  return Number(rows[0].cnt);
}

/** Current Family membership for the scoped Assessment target disclosure. */
export async function lockFamilyAssessmentCandidateIds(tx: Tx, familyId: string, actorPersonId: string): Promise<string[]> {
  const { rows } = await tx.query<{ person_id: string }>(
    `SELECT person_id FROM family_members
      WHERE family_id = $1 AND person_id <> $2
      ORDER BY person_id FOR SHARE`,
    [familyId, actorPersonId]
  );
  return rows.map(({ person_id }) => person_id);
}

/** The caller pins the member's processing profile before reading these names. */
export async function readCurrentAssessmentCandidateNames(tx: Tx, personId: string): Promise<string[]> {
  const { rows } = await tx.query<{ value_text: string }>(
    `SELECT value_text FROM person_profile_values
      WHERE person_id = $1 AND attribute = 'DISPLAY_NAME' AND status = 'RECORDED'
      ORDER BY id FOR SHARE`,
    [personId]
  );
  return rows.map(({ value_text }) => value_text);
}

// ── Person Profile Values ───────────────────────────────────

export async function getProfileValues(tx: Tx, personId: string) {
  const { rows } = await tx.query(
    `SELECT attribute, value_text, source_kind, status
     FROM person_profile_values WHERE person_id = $1 AND status = 'RECORDED'`,
    [personId]
  );
  return rows;
}

export async function getProfileValuesWithId(tx: Tx, personId: string) {
  const { rows } = await tx.query(
    `SELECT id, value_text, status, supersedes_id
     FROM person_profile_values
     WHERE person_id = $1 AND status = 'RECORDED'`,
    [personId]
  );
  return rows;
}

/** Frozen `ProfileValue` projection: only RECORDED values, full provenance. */
export async function getProfileValuesFull(tx: Tx, personId: string) {
  const { rows } = await tx.query(
    `SELECT id, attribute, value_text, source_kind, provided_by_person_id,
            observed_at, recorded_at, status, supersedes_id
     FROM person_profile_values
     WHERE person_id = $1 AND status = 'RECORDED'
     ORDER BY recorded_at`,
    [personId]
  );
  return rows;
}

export async function getProfileValuesBySource(tx: Tx, personId: string, attribute: string, sourceKind: string) {
  const { rows } = await tx.query(
    `SELECT id, value_text, status, supersedes_id
     FROM person_profile_values
     WHERE person_id = $1 AND attribute = $2 AND source_kind = $3 AND status = 'RECORDED'`,
    [personId, attribute, sourceKind]
  );
  return rows;
}

export async function insertProfileValue(
  tx: Tx,
  personId: string,
  attribute: string,
  valueText: string,
  sourceKind: string,
  providedByPersonId: string | null,
  recordedByAccountId: string,
  supersedesId: string | null = null,
  observedAt: Date | null = null
): Promise<void> {
  await tx.query(
    `INSERT INTO person_profile_values (person_id, attribute, value_text, source_kind, provided_by_person_id, recorded_by_account_id, supersedes_id, observed_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [personId, attribute, valueText, sourceKind, providedByPersonId, recordedByAccountId, supersedesId, observedAt]
  );
}

export async function supersedeProfileValue(tx: Tx, id: string): Promise<void> {
  await tx.query(
    "UPDATE person_profile_values SET status = 'SUPERSEDED' WHERE id = $1",
    [id]
  );
}

// ── Business Audit Events ───────────────────────────────────

export async function insertAuditEvent(
  tx: Tx,
  familyId: string,
  actorAccountId: string,
  eventType: string,
  resourceType: string,
  resourceId: string,
  metadata: Readonly<Record<string, unknown>> = {}
): Promise<void> {
  await tx.query(
    `INSERT INTO business_audit_events
       (family_id, actor_account_id, event_type, resource_type, resource_id, metadata)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [familyId, actorAccountId, eventType, resourceType, resourceId, JSON.stringify(metadata)]
  );
}

// ── Idempotency Keys ────────────────────────────────────────

/**
 * Transaction-scoped advisory lock over (actor, command, key).
 * Serializes concurrent same-key requests BEFORE the idempotency lookup,
 * so at most one transaction can create business objects for a given key.
 * Released automatically at COMMIT / ROLLBACK.
 */
export async function lockIdempotencyKey(
  tx: Tx,
  actorAccountId: string,
  commandType: string,
  idempotencyKey: string
): Promise<void> {
  await tx.query(
    'SELECT pg_advisory_xact_lock(hashtextextended($1, 0::bigint))',
    [`${actorAccountId}:${commandType}:${idempotencyKey}`]
  );
}

export async function getIdempotencyKey(
  tx: Tx,
  actorAccountId: string,
  commandType: string,
  idempotencyKey: string
) {
  const { rows } = await tx.query(
    `SELECT response_status, response_body, request_hash FROM idempotency_keys
     WHERE actor_account_id = $1 AND command_type = $2 AND idempotency_key = $3`,
    [actorAccountId, commandType, idempotencyKey]
  );
  return rows[0] ?? null;
}

export async function insertIdempotencyKey(
  tx: Tx,
  actorAccountId: string,
  commandType: string,
  idempotencyKey: string,
  requestHash: string,
  responseStatus: number,
  responseBody: string
): Promise<void> {
  await tx.query(
    `INSERT INTO idempotency_keys (actor_account_id, command_type, idempotency_key, request_hash, response_status, response_body)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [actorAccountId, commandType, idempotencyKey, requestHash, responseStatus, responseBody]
  );
}

// ── Person + Compliance Profile join (for /me) ─────────────

export async function getPersonWithProfile(tx: Tx, accountId: string) {
  const { rows } = await tx.query(
    `SELECT p.id, p.created_at,
            cp.age_band, cp.minor_mode, cp.verified_source,
            cp.guardian_person_id, cp.guardian_consent_version, cp.effective_at
     FROM persons p
     LEFT JOIN person_compliance_profiles cp ON cp.person_id = p.id
     WHERE p.account_id = $1`,
    [accountId]
  );
  return rows[0] ?? null;
}

// ── Identity binding Gate 2 concurrency boundary (F-01) ─────

/**
 * Lock the authoritative rows Gate 2 reads, in the canonical fixed order that
 * every caller uses: persons → families → family_members →
 * person_compliance_profiles → consent_records. A concurrent invalidating
 * change either commits before this point (and is observed by the Gate) or
 * waits until the binding transaction ends.
 */
export async function lockBindingGateRows(
  tx: Tx,
  targetPersonId: string,
  targetFamilyId: string
): Promise<void> {
  // Every SELECT ... FOR UPDATE below runs under the runtime role and the
  // additive FOR UPDATE lock policies. A zero-row result is NEVER treated as a
  // successful lock: if a required fact row is not lockable, the caller fails
  // closed instead of evaluating a stale snapshot (H-02).
  const person = await tx.query('SELECT id FROM persons WHERE id = $1 FOR UPDATE', [
    targetPersonId,
  ]);
  if ((person.rowCount ?? 0) !== 1) throw new Error('BINDING_GATE_LOCK_UNVERIFIED');

  const family = await tx.query('SELECT id FROM families WHERE id = $1 FOR UPDATE', [
    targetFamilyId,
  ]);
  if ((family.rowCount ?? 0) !== 1) throw new Error('BINDING_GATE_LOCK_UNVERIFIED');

  const memberships = await tx.query(
    'SELECT person_id FROM family_members WHERE person_id = $1 FOR UPDATE',
    [targetPersonId]
  );
  if ((memberships.rowCount ?? 0) === 0) throw new Error('BINDING_GATE_LOCK_UNVERIFIED');

  // Profile / consent are optional fact rows: their absence is a Gate 2
  // business block (COMPLIANCE_BLOCKED), not an infrastructure failure. If the
  // row exists, however, it must be lockable.
  const profile = await tx.query(
    'SELECT person_id FROM person_compliance_profiles WHERE person_id = $1 FOR UPDATE',
    [targetPersonId]
  );
  if ((profile.rowCount ?? 0) > 1) throw new Error('BINDING_GATE_LOCK_UNVERIFIED');

  const consent = await tx.query(
    `SELECT id FROM consent_records
      WHERE id = (
        SELECT guardian_consent_record_id
          FROM person_compliance_profiles
         WHERE person_id = $1
      )
      FOR UPDATE`,
    [targetPersonId]
  );
  if ((consent.rowCount ?? 0) > 1) throw new Error('BINDING_GATE_LOCK_UNVERIFIED');
}

// ── Evidence Core: dialogue_messages ────────────────────────

export interface DialogueMessageRow {
  id: string;
  family_id: string;
  case_id: string;
  actor_account_id: string;
  source_person_id: string;
  content: string;
  recorded_at: Date;
}

export interface InitialStatementProvenance {
  source: 'SELF_STATEMENT' | 'RELAYED_BY_SUBMITTER';
  caseVersion: number;
}

/** Insert one raw Case message. `recorded_at` is server-owned by DEFAULT now(). */
export async function insertDialogueMessage(
  tx: Tx,
  args: {
    familyId: string;
    caseId: string;
    actorAccountId: string;
    sourcePersonId: string;
    content: string;
    initialStatement?: InitialStatementProvenance;
  }
): Promise<DialogueMessageRow> {
  const fields = [args.familyId, args.caseId, args.actorAccountId, args.sourcePersonId, args.content];
  const { rows } = args.initialStatement
    ? await tx.query<DialogueMessageRow>(
        `INSERT INTO dialogue_messages
           (family_id, case_id, actor_account_id, source_person_id, content,
            initial_statement_source, initial_statement_case_version)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, family_id, case_id, actor_account_id, source_person_id, content, recorded_at`,
        [...fields, args.initialStatement.source, args.initialStatement.caseVersion]
      )
    : await tx.query<DialogueMessageRow>(
        `INSERT INTO dialogue_messages
           (family_id, case_id, actor_account_id, source_person_id, content)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, family_id, case_id, actor_account_id, source_person_id, content, recorded_at`,
        fields
      );
  return rows[0]!;
}

/** Existing caller-scoped message metadata. Receipt reads never select raw dialogue. */
export async function getDialogueMessageReceipt(
  tx: Tx,
  input: { id: string; familyId: string; caseId: string; accountId: string; personId: string }
): Promise<{ recorded_at: Date; initial_statement_case_version: number | null } | null> {
  const { rows } = await tx.query<{
    recorded_at: Date;
    initial_statement_case_version: number | null;
  }>(
    `SELECT recorded_at, initial_statement_case_version
       FROM dialogue_messages
      WHERE id = $1 AND family_id = $2 AND case_id = $3
        AND actor_account_id = $4 AND source_person_id = $5`,
    [input.id, input.familyId, input.caseId, input.accountId, input.personId]
  );
  return rows[0] ?? null;
}

export async function hasInitialProblemStatement(tx: Tx, familyId: string, caseId: string): Promise<boolean> {
  const { rowCount } = await tx.query(
    `SELECT 1 FROM dialogue_messages
      WHERE family_id = $1 AND case_id = $2 AND initial_statement_source IS NOT NULL`,
    [familyId, caseId]
  );
  return rowCount === 1;
}

export async function getDialogueMessageById(
  tx: Tx,
  id: string
): Promise<DialogueMessageRow | null> {
  const { rows } = await tx.query<DialogueMessageRow>(
    `SELECT id, family_id, case_id, actor_account_id, source_person_id, content, recorded_at
       FROM dialogue_messages WHERE id = $1`,
    [id]
  );
  return rows[0] ?? null;
}

// ── Evidence Core: assertions / observations ────────────────

export interface EvidenceRefRow {
  id: string;
  family_id: string;
  case_id: string;
  conflict_group_id: string | null;
}

export interface EvidenceInsertResult {
  id: string;
  recorded_at: Date;
}

/**
 * ULT-001 defence-in-depth.
 *
 * Closing the package subpaths is not enough: a relative source import, an
 * in-package caller or a test could still reach these raw writers. They
 * therefore refuse the frozen-disabled provenance sources and writer
 * compositions themselves, using the same single-source provenance matrix as
 * the controlled writers. FACT is intentionally not judged here — it stays
 * rejected by the database hard guard (`assertions` INSERT policy).
 */
function refuseEvidenceWrite(
  code: 'EVIDENCE_PROVENANCE_INVALID' | 'EVIDENCE_HYPOTHESIS_SOURCE_UNAVAILABLE'
): never {
  throw Object.assign(new Error('Evidence provenance is not admissible'), {
    name: 'EvidenceDomainError',
    code,
  });
}

async function validateRawEvidenceProvenance(
  tx: Tx,
  row: {
    familyId: string;
    subjectPersonId: string | null;
    sourceKind: string;
    sourcePersonId: string | null;
  },
  writer: EvidenceProvenanceWriter
): Promise<void> {
  const subjectPersonId = row.subjectPersonId ?? null;
  const sourcePersonId = row.sourcePersonId ?? null;

  const subjectIsFamilyMember = subjectPersonId
    ? await isFamilyMember(tx, row.familyId, subjectPersonId)
    : false;
  const sourceIsFamilyMember = sourcePersonId
    ? await isFamilyMember(tx, row.familyId, sourcePersonId)
    : false;

  let sourceIsGuardianOfSubject = false;
  if (subjectPersonId && sourcePersonId) {
    const guardianPersonId = await getGuardianPersonId(tx, subjectPersonId);
    sourceIsGuardianOfSubject =
      guardianPersonId !== null && guardianPersonId === sourcePersonId;
  }

  const validation = validateEvidenceProvenance({
    writer,
    sourceKind: row.sourceKind as ProvenanceSource,
    subjectPersonId,
    sourcePersonId,
    subjectIsFamilyMember,
    sourceIsFamilyMember,
    sourceIsGuardianOfSubject,
  });

  if (!validation.ok) refuseEvidenceWrite(validation.code);
}

function refuseEvidenceConfirmationAuthority(): never {
  throw Object.assign(new Error('Evidence source confirmation is not authorized'), {
    name: 'EvidenceDomainError',
    code: 'EVIDENCE_CONFIRMATION_AUTHORITY_INVALID',
  });
}

async function validateEvidenceConfirmationAuthority(
  tx: Tx,
  row: { sourcePersonId: string | null; confirmationStatus: string }
): Promise<void> {
  if (row.confirmationStatus !== 'SOURCE_CONFIRMED') return;
  const identity = await getCurrentTransactionIdentityContext(tx);
  if (!row.sourcePersonId || identity.personId !== row.sourcePersonId) {
    refuseEvidenceConfirmationAuthority();
  }
}

function refuseEvidencePersonReference(): never {
  throw Object.assign(new Error('Evidence person reference is invalid'), {
    name: 'EvidenceDomainError',
    code: 'EVIDENCE_PERSON_REFERENCE_INVALID',
  });
}

function refuseMinorProcessing(reason: string): never {
  throw Object.assign(new Error(reason), {
    name: 'ComplianceError',
    code: reason,
  });
}

export async function verifyEvidenceSourceMessage(
  tx: Tx,
  row: {
    familyId: string;
    caseId: string;
    sourcePersonId: string | null;
    sourceMessageId: string | null;
  }
): Promise<void> {
  if (row.sourceMessageId === null) return;

  const message = await getDialogueMessageById(tx, row.sourceMessageId);
  const validation = validateEvidenceSourceMessage({
    sourceMessageId: row.sourceMessageId,
    sourcePersonId: row.sourcePersonId,
    message: message
      ? {
          id: message.id,
          familyId: message.family_id,
          caseId: message.case_id,
          sourcePersonId: message.source_person_id,
        }
      : null,
    familyId: row.familyId,
    caseId: row.caseId,
  });

  if (!validation.ok) refuseEvidencePersonReference();
}

/**
 * COLD-002: every non-null Person reference processed by the write must pass
 * the existing compliance gate, not just the subject.
 *
 * `subjectPersonId === sourcePersonId` is deduped to a single check without
 * changing semantics. The person ids are sorted before any `FOR UPDATE` read
 * so cross-subject/source writes always take row locks in one stable order.
 */
function processingPersonIds(
  subjectPersonId: string | null,
  sourcePersonId: string | null
): string[] {
  const ids: string[] = [];
  if (subjectPersonId !== null) ids.push(subjectPersonId);
  if (sourcePersonId !== null) ids.push(sourcePersonId);
  return [...new Set(ids)].sort();
}

async function assertEvidencePersonProcessingAllowedForPerson(
  tx: Tx,
  personId: string
): Promise<void> {
  const row = await getComplianceProfileForUpdate(tx, personId);
  const profile = row
    ? {
        ageBand: row.age_band as 'ADULT' | 'MINOR_14_17' | 'UNDER_14' | 'UNKNOWN',
        minorMode: row.minor_mode as boolean,
        guardianPersonId: (row.guardian_person_id ?? null) as string | null,
        guardianConsentRecordId: (row.guardian_consent_record_id ?? null) as string | null,
        guardianConsentVersion: (row.guardian_consent_version ?? null) as number | null,
        verifiedSource: row.verified_source as string,
      }
    : null;

  let consent: {
    id: string;
    version: number;
    decision: 'GRANTED' | 'REVOKED';
    boundPersonId: string | null;
    noticeHash: string;
    noticeVersion: string | null;
    policyVersion: string | null;
    guardianPersonId: string;
    purpose: string;
    isChainHead: boolean;
    evidenceValid: boolean;
  } | null = null;

  if (profile?.guardianConsentRecordId) {
    const c = await getConsentRecordForGate(tx, profile.guardianConsentRecordId);
    consent = c
      ? {
          id: c.id,
          version: c.version,
          decision: c.decision,
          boundPersonId: c.bound_person_id,
          noticeHash: c.notice_hash,
          noticeVersion: c.notice_version ?? null,
          policyVersion: c.policy_version ?? null,
          guardianPersonId: c.guardian_person_id,
          purpose: c.purpose,
          isChainHead: c.is_chain_head === true,
          evidenceValid: c.evidence_valid === true,
        }
      : null;
  }

  const result = assertMinorProcessingAllowed(personId, 'CASE', {
    getProfile: () => profile,
    getConsentRecord: () => consent,
    getCurrentNoticeHash,
    getCurrentNoticeVersion,
    getCurrentPolicyVersion: () => CURRENT_GUARDIAN_CONSENT_POLICY_VERSION,
  });

  if (result.decision === 'BLOCK') refuseMinorProcessing(ageGatePublicReasonCode(result.reason));
}

/** Runs the existing compliance gate over every processed Person reference. */
async function assertEvidencePersonProcessingAllowed(
  tx: Tx,
  subjectPersonId: string | null,
  sourcePersonId: string | null
): Promise<void> {
  for (const personId of processingPersonIds(subjectPersonId, sourcePersonId)) {
    await assertEvidencePersonProcessingAllowedForPerson(tx, personId);
  }
}

/** Guardian relationship of a subject Person (Slice 1 frozen semantics). */
export async function getGuardianPersonId(
  tx: Tx,
  subjectPersonId: string
): Promise<string | null> {
  const { rows } = await tx.query(
    `SELECT guardian_person_id FROM person_compliance_profiles WHERE person_id = $1`,
    [subjectPersonId]
  );
  return rows[0]?.guardian_person_id ?? null;
}

export async function getAssertionRef(tx: Tx, id: string): Promise<EvidenceRefRow | null> {
  const { rows } = await tx.query<EvidenceRefRow>(
    `SELECT id, family_id, case_id, conflict_group_id FROM assertions WHERE id = $1`,
    [id]
  );
  return rows[0] ?? null;
}

export async function getObservationRef(tx: Tx, id: string): Promise<EvidenceRefRow | null> {
  const { rows } = await tx.query<EvidenceRefRow>(
    `SELECT id, family_id, case_id, conflict_group_id FROM observations WHERE id = $1`,
    [id]
  );
  return rows[0] ?? null;
}

export async function getAssertionSupersedeTarget(
  tx: Tx,
  id: string
): Promise<{
  id: string;
  family_id: string;
  case_id: string;
  kind: string;
  subject_person_id: string | null;
  source_kind: string;
  source_person_id: string | null;
  family_alliance_source_key: string | null;
} | null> {
  const { rows } = await tx.query(
    `SELECT id, family_id, case_id, kind, subject_person_id, source_kind, source_person_id,
            family_alliance_source_key
       FROM assertions WHERE id = $1`,
    [id]
  );
  return rows[0] ?? null;
}

export async function getObservationSupersedeTarget(
  tx: Tx,
  id: string
): Promise<{
  id: string;
  family_id: string;
  case_id: string;
  observation_code: string;
  subject_person_id: string | null;
  source_kind: string;
  source_person_id: string | null;
} | null> {
  const { rows } = await tx.query(
    `SELECT id, family_id, case_id, observation_code, subject_person_id, source_kind, source_person_id
       FROM observations WHERE id = $1`,
    [id]
  );
  return rows[0] ?? null;
}

export interface AssertionInsertRow {
  familyId: string;
  caseId: string;
  subjectPersonId: string | null;
  sourceKind: string;
  sourcePersonId: string | null;
  sourceMessageId: string | null;
  occurredTimeState: string;
  occurredAt: Date | null;
  validFrom: Date | null;
  validUntil: Date | null;
  confirmationStatus: string;
  supersedesId: string | null;
  kind: 'STATEMENT' | 'HYPOTHESIS';
  content: string;
}

export const FAMILY_ALLIANCE_BODY_MARKER_PREFIX = 'DUFA:internal:v1:';

interface FamilyAllianceBodyScope {
  actorAccountId: string;
  actorPersonId: string;
  sourceKey: string;
}

export async function getFamilyAllianceStatementBody(
  tx: Tx,
  input: FamilyAllianceBodyScope & { assertionId: string; familyId: string; caseId: string }
): Promise<string | null> {
  const { rows: [result] } = await tx.query<{ body: string | null }>(
    'SELECT app.read_family_alliance_assertion_body($1,$2,$3,$4,$5,$6) AS body',
    [input.assertionId, input.familyId, input.caseId, input.actorAccountId,
      input.actorPersonId, input.sourceKey]
  );
  return result?.body ?? null;
}

async function insertFamilyAllianceAssertion(
  tx: Tx,
  row: AssertionInsertRow,
  scope: FamilyAllianceBodyScope
): Promise<EvidenceInsertResult> {
  try {
    const { rows: [inserted] } = await tx.query<EvidenceInsertResult>(
      `SELECT id, recorded_at FROM app.write_family_alliance_assertion(
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
      [row.familyId, row.caseId, scope.actorAccountId, scope.actorPersonId,
        scope.sourceKey, row.subjectPersonId, row.sourceKind, row.sourcePersonId,
        row.kind, row.sourceMessageId, row.occurredTimeState, row.occurredAt,
        row.validFrom, row.validUntil, row.confirmationStatus, row.supersedesId, row.content]
    );
    return inserted!;
  } catch (error) {
    if (error instanceof Error && 'constraint' in error) {
      if (error.constraint === 'family_alliance_assertion_lineage') {
        throw Object.assign(new Error('Evidence supersedes reference is invalid'), {
          name: 'EvidenceDomainError',
          code: 'EVIDENCE_SUPERSEDES_INVALID',
        });
      }
      if (error.constraint === 'family_alliance_assertion_content') {
        throw Object.assign(new Error('Evidence content is invalid'), {
          name: 'EvidenceDomainError',
          code: 'EVIDENCE_CONTENT_INVALID',
        });
      }
    }
    throw error;
  }
}

export async function insertEvidenceAssertion(
  tx: Tx,
  row: AssertionInsertRow,
  familyAlliance?: FamilyAllianceBodyScope
): Promise<EvidenceInsertResult> {
  // Execute the same frozen provenance matrix as the controlled writer.
  // FACT still reaches the database hard guard when its provenance is otherwise
  // admissible; HYPOTHESIS fails closed in the shared seam.
  await validateRawEvidenceProvenance(
    tx,
    row,
    row.kind === 'HYPOTHESIS' ? 'RECORD_HYPOTHESIS' : 'RECORD_STATEMENT'
  );
  await validateEvidenceConfirmationAuthority(tx, row);
  await verifyEvidenceSourceMessage(tx, row);
  await assertEvidencePersonProcessingAllowed(tx, row.subjectPersonId, row.sourcePersonId);

  if (familyAlliance) return insertFamilyAllianceAssertion(tx, row, familyAlliance);

  const { rows } = await tx.query(
    `INSERT INTO assertions
       (family_id, case_id, subject_person_id, source_kind, source_person_id,
        source_message_id, occurred_time_state, occurred_at, valid_from, valid_until,
        confirmation_status, supersedes_id, kind, content)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     RETURNING id, recorded_at`,
    [
      row.familyId,
      row.caseId,
      row.subjectPersonId,
      row.sourceKind,
      row.sourcePersonId,
      row.sourceMessageId,
      row.occurredTimeState,
      row.occurredAt,
      row.validFrom,
      row.validUntil,
      row.confirmationStatus,
      row.supersedesId,
      row.kind,
      row.content,
    ]
  );
  return rows[0]!;
}

export interface ObservationInsertRow {
  familyId: string;
  caseId: string;
  subjectPersonId: string | null;
  sourceKind: string;
  sourcePersonId: string | null;
  sourceMessageId: string | null;
  occurredTimeState: string;
  occurredAt: Date | null;
  validFrom: Date | null;
  validUntil: Date | null;
  confirmationStatus: string;
  supersedesId: string | null;
  observationCode: string;
  valueState: string;
  valueType: string | null;
  valueText: string | null;
  valueNumber: number | null;
  valueBoolean: boolean | null;
  unit: string | null;
}

export async function insertEvidenceObservation(
  tx: Tx,
  row: ObservationInsertRow
): Promise<EvidenceInsertResult> {
  // Execute the same frozen provenance matrix as recordObservation().
  await validateRawEvidenceProvenance(tx, row, 'RECORD_OBSERVATION');
  await validateEvidenceConfirmationAuthority(tx, row);
  await verifyEvidenceSourceMessage(tx, row);
  await assertEvidencePersonProcessingAllowed(tx, row.subjectPersonId, row.sourcePersonId);

  const { rows } = await tx.query(
    `INSERT INTO observations
       (family_id, case_id, subject_person_id, source_kind, source_person_id,
        source_message_id, occurred_time_state, occurred_at, valid_from, valid_until,
        confirmation_status, supersedes_id, observation_code,
        value_state, value_type, value_text, value_number, value_boolean, unit)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
     RETURNING id, recorded_at`,
    [
      row.familyId,
      row.caseId,
      row.subjectPersonId,
      row.sourceKind,
      row.sourcePersonId,
      row.sourceMessageId,
      row.occurredTimeState,
      row.occurredAt,
      row.validFrom,
      row.validUntil,
      row.confirmationStatus,
      row.supersedesId,
      row.observationCode,
      row.valueState,
      row.valueType,
      row.valueText,
      row.valueNumber,
      row.valueBoolean,
      row.unit,
    ]
  );
  return rows[0]!;
}

/**
 * AUD-II-002: conflict_group_id is immutable once assigned.
 *
 * The conditional WHERE makes NULL -> group and same -> same the only
 * transitions a concurrent transaction can win. A transaction that read NULL
 * before another committed gets rowCount = 0 once the row lock is released
 * (READ COMMITTED re-evaluates the predicate) and must fail closed, so a
 * G1 -> G2 migration can never happen.
 */
export async function setAssertionConflictGroup(
  tx: Tx,
  id: string,
  conflictGroupId: string
): Promise<boolean> {
  const { rowCount } = await tx.query(
    `UPDATE assertions
        SET conflict_group_id = $1
      WHERE id = $2
        AND (conflict_group_id IS NULL OR conflict_group_id = $1)`,
    [conflictGroupId, id]
  );
  return rowCount === 1;
}

export async function setObservationConflictGroup(
  tx: Tx,
  id: string,
  conflictGroupId: string
): Promise<boolean> {
  const { rowCount } = await tx.query(
    `UPDATE observations
        SET conflict_group_id = $1
      WHERE id = $2
        AND (conflict_group_id IS NULL OR conflict_group_id = $1)`,
    [conflictGroupId, id]
  );
  return rowCount === 1;
}

/**
 * Sample the current database transaction ID and statement wall-clock timestamp
 * (`clock_timestamp()`) inside an active read transaction so all freshness and
 * session checks converge on a single post-lock DB release time.
 */
export async function sampleDatabaseReleaseClock(
  tx: Tx
): Promise<{ transactionId: string; releaseAt: Date }> {
  const { rows } = await tx.query<{ transaction_id: string; release_at: Date }>(
    `SELECT pg_current_xact_id()::text AS transaction_id, clock_timestamp() AS release_at`
  );
  const row = rows[0]!;
  return {
    transactionId: row.transaction_id,
    releaseAt: row.release_at instanceof Date ? row.release_at : new Date(row.release_at),
  };
}

/**
 * Shared row lock for an actor/subject Person row before acquiring any Family
 * lock, matching the binding-gate Person -> Family lock direction.
 */
export async function lockPersonForRead(tx: Tx, personId: string): Promise<PersonRow | null> {
  const { rows } = await tx.query<PersonRow>(
    'SELECT id, account_id, created_at FROM persons WHERE id = $1 FOR SHARE',
    [personId]
  );
  return rows[0] ?? null;
}

/**
 * Shared row lock on a specific Family membership row, acquired after the
 * Family row lock (`lockFamilyForPrimaryDecision`).
 */
export async function lockFamilyMemberForRead(
  tx: Tx,
  familyId: string,
  personId: string
): Promise<{ family_id: string; person_id: string } | null> {
  const { rows } = await tx.query<{ family_id: string; person_id: string }>(
    'SELECT family_id, person_id FROM family_members WHERE family_id = $1 AND person_id = $2 FOR SHARE',
    [familyId, personId]
  );
  return rows[0] ?? null;
}

/**
 * Acquire a non-blocking shared lock on an Account row when locking after
 * Family to avoid deadlocks with Account -> Family writers (caller retries or
 * handles SQLSTATE 55P03 lock_not_available).
 */
export async function lockAccountForReadNowait(
  tx: Tx,
  accountId: string
): Promise<{
  id: string;
  role: string;
  status: string;
  session_epoch: number;
  updated_at: Date;
} | null> {
  const { rows } = await tx.query(
    `SELECT id, role, status, session_epoch, updated_at
       FROM accounts
      WHERE id = $1
      FOR SHARE NOWAIT`,
    [accountId]
  );
  return rows[0] ?? null;
}

/**
 * Acquire a non-blocking shared lock on a Person row when locking after
 * Family/Case (caller handles SQLSTATE 55P03 lock_not_available).
 */
export async function lockPersonForReadNowait(tx: Tx, personId: string): Promise<PersonRow | null> {
  const { rows } = await tx.query<PersonRow>(
    'SELECT id, account_id, created_at FROM persons WHERE id = $1 FOR SHARE NOWAIT',
    [personId]
  );
  return rows[0] ?? null;
}

/** MD2. Caller holds the authenticated Consent transaction, family and case locks. */
export async function readOwnA2001ModelDecisions(
  tx: Tx,
  scope: { familyId: string; caseId: string; personId: string; accountId: string },
) {
  const { rows } = await tx.query(
    `SELECT r.case_id AS "caseId", r.model_case_version AS "caseVersion",
            r.model_node_id AS "nodeId", r.model_visit_id AS "visitId",
            r.model_question_version AS "questionVersion", r.model_package_version AS "scenePackageVersion",
            r.id AS "decisionId", r.version, r.decision,
            to_char(r.decided_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "decidedAt",
            r.notice_version AS "noticeVersion", r.policy_version AS "policyVersion",
            successor.id IS NULL AS "isChainHead",
            coalesce(successor.decision = 'REVOKED', false) AS "revokedBySuccessor"
       FROM consent_records r
       LEFT JOIN consent_records successor
         ON successor.supersedes_id = r.id
        AND successor.family_id = r.family_id AND successor.case_id = r.case_id
        AND successor.decision_actor_person_id = r.decision_actor_person_id
        AND successor.decision_actor_account_id = r.decision_actor_account_id
        AND successor.purpose = r.purpose
        AND successor.model_node_id = r.model_node_id AND successor.model_visit_id = r.model_visit_id
        AND successor.model_question_version = r.model_question_version
        AND successor.model_package_version = r.model_package_version
      WHERE r.family_id = $1 AND r.case_id = $2
        AND r.decision_actor_person_id = $3 AND r.decision_actor_account_id = $4
        AND r.purpose = 'A2001_MODEL_PROCESSING'
      ORDER BY r.model_node_id, r.model_visit_id, r.model_question_version, r.model_package_version, r.version`,
    [scope.familyId, scope.caseId, scope.personId, scope.accountId],
  );
  return rows;
}

// U03: candidates start at the actor's own active per-value records, not a
// household roster. IDs are an internal cursor only; verify eligibility before
// selecting any text or exposing even an identifier.
// SHARE pins the creator across release but is compatible with the legacy
// writer's audit-event FK KEY SHARE after its subject profile lock. An
// exclusive family decision lock here would invert that order and deadlock.
export async function lockOwnNameFamilyForRead(tx: Tx, familyId: string): Promise<boolean> {
  const {rowCount} = await tx.query('SELECT id FROM families WHERE id=$1 FOR SHARE NOWAIT', [familyId]);
  return rowCount === 1;
}
export async function scanOwnNameCandidateIds(tx: Tx, family: string, account: string, person: string, after: string | null) {
  const { rows } = await tx.query<{id:string}>(`
    SELECT DISTINCT v.person_id AS id FROM person_profile_values v
    JOIN family_members m ON m.person_id=v.person_id AND m.family_id=$1
    WHERE v.recorded_by_account_id=$2 AND v.provided_by_person_id=$3 AND v.person_id<>$3
      AND v.attribute='DISPLAY_NAME' AND v.source_kind='GUARDIAN_OBSERVATION' AND v.status='RECORDED'
      AND ($4::uuid IS NULL OR v.person_id>$4::uuid)
    ORDER BY v.person_id LIMIT 32`, [family,account,person,after]);
  return rows.map(r=>r.id);
}

// Current actor's already-settled creation receipt + original Person creator; no family list or foreign value projection.
export async function ownCreatedTeenRecords(tx:Tx,family:string,account:string,person:string,after:string|null,exact?:string){
  const {rows}=await tx.query<{receipt_ref:string;person_id:string;created_at:Date}>(`
    SELECT r.id AS receipt_ref,p.id AS person_id,p.created_at
    FROM idempotency_keys r JOIN persons p ON p.id::text=r.response_body->>'personId' AND p.created_by_account_id=$2 AND p.account_id IS NULL
    JOIN family_members m ON m.person_id=p.id AND m.family_id=$1
    WHERE r.actor_account_id=$2 AND r.command_type='MEMBER_CREATE' AND r.response_status=201
      AND r.response_body->>'familyId'=$1::text AND p.id<>$3 AND r.response_body->'accountBound'='false'::jsonb
      AND r.response_body#>>'{profile,ageBand}'='MINOR_14_17' AND r.response_body#>'{profile,minorMode}'='true'::jsonb
      AND jsonb_typeof(r.response_body->'values')='array' AND NOT EXISTS (
        SELECT FROM jsonb_array_elements(r.response_body->'values') AS v WHERE v->>'attribute'='DISPLAY_NAME')
      AND ($4::uuid IS NULL OR r.id>$4) AND ($5::uuid IS NULL OR r.id=$5)
    ORDER BY r.id LIMIT 32 FOR SHARE OF r`,[family,account,person,after,exact??null]);
  return rows;
}
export async function hasOwnObservedNameHistory(tx:Tx,target:string,account:string,person:string){
  const r=await tx.query(`SELECT id FROM person_profile_values WHERE person_id=$1 AND recorded_by_account_id=$2 AND provided_by_person_id=$3
    AND source_kind='GUARDIAN_OBSERVATION' AND attribute='DISPLAY_NAME' LIMIT 1 FOR SHARE`,[target,account,person]);
  return r.rows.length!==0;
}
export async function insertOwnFirstObservedName(tx:Tx,target:string,account:string,person:string,name:string){
  const {rows}=await tx.query<{id:string}>(`INSERT INTO person_profile_values
    (person_id,attribute,value_text,source_kind,provided_by_person_id,recorded_by_account_id)
    VALUES($1,'DISPLAY_NAME',$2,'GUARDIAN_OBSERVATION',$3,$4) ON CONFLICT DO NOTHING RETURNING id`,[target,name,person,account]);
  return rows[0]?.id;
}

// Returns no foreign text on an ambiguous or foreign row. The target's
// processing-profile lock is also taken by the existing warm writer.
export async function ownCurrentNameRow(tx: Tx, target: string, account: string, person: string) {
  const {rows} = await tx.query<{id:string; name:string; predecessor:string|null; recorded_at:Date}>(`
    SELECT v.id, v.value_text AS name, v.supersedes_id AS predecessor, v.recorded_at
    FROM person_profile_values v WHERE v.person_id=$1 AND v.status='RECORDED'
      AND v.attribute='DISPLAY_NAME' AND v.source_kind='GUARDIAN_OBSERVATION'
      AND v.recorded_by_account_id=$2 AND v.provided_by_person_id=$3
      AND NOT EXISTS(SELECT 1 FROM person_profile_values x WHERE x.person_id=v.person_id
        AND x.attribute=v.attribute AND x.source_kind=v.source_kind AND x.status='RECORDED' AND x.id<>v.id)
    FOR SHARE OF v`, [target,account,person]);
  return rows[0]??null;
}

export async function ownFirstNameCreationRef(tx:Tx,family:string,target:string,account:string,valueId:string){
 const {rows}=await tx.query<{ref:string}>(`SELECT response_body->>'creationRef' AS ref FROM idempotency_keys
   WHERE actor_account_id=$1 AND command_type='MEMBER_UPDATE' AND response_status=204 AND response_body->>'mode'='OWN_CREATED_UNNAMED_MEMBER_NAME_V1'
   AND response_body->>'familyId'=$2 AND response_body->>'personId'=$3 AND response_body->>'newValueId'=$4 LIMIT 2 FOR SHARE`,[account,family,target,valueId]);
 return rows.length===1 ? rows[0]?.ref : undefined;
}
// Account-scoped physical receipt is a boolean corroboration of the exact
// originating operation. No key, full snapshot or text from other sources
// leaves SQL; hold the evidence against cleanup through transaction settlement.
export async function ownNameOriginExists(tx:Tx, p:{family:string;target:string;account:string;person:string;
  id:string;name:string;predecessor:string|null;warmHash:string;coldHash:string|null;first?:{ref:string;hash:string}}) {
  const {rows}=await tx.query(`
    SELECT 1 FROM idempotency_keys r
    WHERE r.actor_account_id=$1 AND r.command_type='MEMBER_UPDATE'
    AND r.response_body->>'familyId'=$2 AND r.response_body->>'personId'=$3 AND (
      (r.response_status=200 AND r.request_hash=$4 AND
       r.response_body->'accountBound'='false'::jsonb AND r.response_body#>>'{profile,ageBand}'='MINOR_14_17'
       AND (SELECT count(*)=1 AND bool_and(j->>'id'=$5 AND j->>'providedByPersonId'=$6 AND j->>'value'=$7)
         FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r.response_body->'values')='array'
           THEN r.response_body->'values' ELSE '[]'::jsonb END) AS j
         WHERE j->>'source'='GUARDIAN_OBSERVATION' AND j->>'attribute'='DISPLAY_NAME' AND j->>'status'='RECORDED'))
      OR (r.response_status=204 AND $10::text IS NOT NULL AND r.request_hash=$11 AND $9::text IS NULL AND
         r.response_body=jsonb_build_object('mode','OWN_CREATED_UNNAMED_MEMBER_NAME_V1','familyId',$2::text,'personId',$3::text,'creationRef',$10::text,'newValueId',$5::text))
      OR (r.response_status=204 AND r.request_hash=$8 AND $9::text IS NOT NULL AND
          r.response_body=jsonb_build_object('mode','OWN_OBSERVED_MEMBER_NAME_CAS_V1',
            'familyId',$2::text,'personId',$3::text,'expectedValueId',$9::text,'newValueId',$5::text))
    ) LIMIT 1 FOR SHARE OF r`,[p.account,p.family,p.target,p.warmHash,p.id,p.person,p.name,p.coldHash,p.predecessor,p.first?.ref??null,p.first?.hash??null]);
  return rows.length===1;
}

// Caller must already hold target profile and exact source proof locks.
export async function replaceOneOwnObservedName(tx:Tx,p:{target:string;expected:string;account:string;person:string;name:string}):Promise<string|null> {
  const changed=await tx.query(`UPDATE person_profile_values SET status='SUPERSEDED' WHERE id=$1 AND person_id=$2
    AND attribute='DISPLAY_NAME' AND source_kind='GUARDIAN_OBSERVATION' AND status='RECORDED'
    AND provided_by_person_id=$3 AND recorded_by_account_id=$4`,[p.expected,p.target,p.person,p.account]);
  if(changed.rowCount!==1) return null;
  const result=await tx.query<{id:string}>(`INSERT INTO person_profile_values
    (person_id,attribute,value_text,source_kind,provided_by_person_id,recorded_by_account_id,supersedes_id)
    VALUES ($1,'DISPLAY_NAME',$2,'GUARDIAN_OBSERVATION',$3,$4,$5) RETURNING id`,[p.target,p.name,p.person,p.account,p.expected]);
  return result.rows[0]!.id;
}
