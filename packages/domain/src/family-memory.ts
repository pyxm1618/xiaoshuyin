import { createHash } from 'node:crypto';
import type pg from 'pg';
import { listCurrentSceneEvidenceStatements } from './scene-runtime-repository.js';

export const FAMILY_MEMORY_A1001_SLEEP_PREFIX = 'DUA:v1:a1001.impact.sleep:';
export const FAMILY_MEMORY_A_PURPOSE = 'FAMILY_MEMORY_FOUNDATION_A_TECHNICAL';
export const FAMILY_MEMORY_A_AUDIENCE = 'REPORTING_MANAGER';
export const FAMILY_MEMORY_GENERATED_BY = 'SERVER_LOCAL_DETERMINISTIC';
export const FAMILY_MEMORY_GENERATION_REVISION = 'v1';

const UUID_NAMESPACE = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';
const RESOLVED_STATES = new Set(['NOT_COLLECTED', 'DECLINED', 'NOT_APPLICABLE']);

export type FamilyMemoryErrorCode =
  | 'FAMILY_MEMORY_SOURCE_NOT_A1001_SLEEP'
  | 'FAMILY_MEMORY_SOURCE_INVALID'
  | 'FAMILY_MEMORY_SOURCE_UNRESOLVED'
  | 'FAMILY_MEMORY_SOURCE_NOT_FOUND'
  | 'FAMILY_MEMORY_SOURCE_AMBIGUOUS'
  | 'FAMILY_MEMORY_SOURCE_EVENT_MISMATCH'
  | 'FAMILY_MEMORY_SOURCE_UNAVAILABLE'
  | 'FAMILY_MEMORY_POLICY_BLOCKED'
  | 'FAMILY_MEMORY_POLICY_STALE'
  | 'FAMILY_MEMORY_VERSION_CONFLICT'
  | 'FAMILY_MEMORY_STALE_CANDIDATE'
  | 'FAMILY_MEMORY_ADMISSION_INVALID'
  | 'FAMILY_MEMORY_PURGE_INVALID';

export class FamilyMemoryError extends Error {
  readonly code: FamilyMemoryErrorCode;

  constructor(code: FamilyMemoryErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'FamilyMemoryError';
    this.code = code;
  }
}

export interface ParsedA1001SleepImpact {
  readonly semanticType: 'REPORTED_SLEEP_IMPACT';
  readonly state: 'KNOWN' | 'UNKNOWN' | 'NOT_COLLECTED' | 'DECLINED' | 'NOT_APPLICABLE';
  readonly impacted?: boolean;
  readonly reportSemantics: 'UNCONFIRMED';
  readonly occurrenceTimeState: 'UNKNOWN';
}

export interface A1001SleepCandidate extends ParsedA1001SleepImpact {
  readonly state: 'KNOWN';
  readonly impacted: boolean;
}

export interface FamilyMemoryIdentity {
  readonly familyId: string;
  readonly caseId: string;
  readonly subjectPersonId: string;
  readonly reporterPersonId: string;
  readonly purpose: string;
  readonly audience: string;
}

export interface FamilyMemoryAdmissionBinding {
  readonly identity: string;
  readonly sourceEventId: string;
  readonly sourceAssertionId: string;
}

export interface A1001SourceAssertionRow {
  readonly id: string;
  readonly family_id: string;
  readonly case_id: string;
  // Generic 003 statements may carry no subject/source; such rows can never
  // satisfy the exact A1001 reporter/subject binding and fail closed.
  readonly subject_person_id: string | null;
  readonly source_person_id: string | null;
  readonly content: string;
  readonly confirmation_status: string;
  readonly recorded_at: Date;
}

/**
 * Discovery/lock projection deliberately excludes source content and the
 * occurrence payload: content is read only after the exact source lock and the
 * authorization gate, never as part of the lock query itself.
 */
export interface A1001SourceRef {
  readonly id: string;
  readonly family_id: string;
  readonly case_id: string;
  readonly subject_person_id: string | null;
  readonly source_person_id: string | null;
  readonly supersedes_id: string | null;
  readonly confirmation_status: string;
  readonly recorded_at: Date;
}

export interface A1001SourceLockRow extends A1001SourceRef {}

export interface FamilyMemoryScope {
  readonly familyId: string;
  readonly caseId: string;
  readonly reporterPersonId: string;
  readonly subjectPersonId: string;
}

export interface A1001CompletionEventRow {
  readonly id: string;
  readonly metadata: Record<string, unknown>;
}

export interface DerivedMemoryRow {
  readonly memory_id: string;
  readonly version: number;
  readonly family_id: string;
  readonly case_id: string;
  readonly reporter_person_id: string;
  readonly subject_person_id: string;
  readonly logical_type: string;
  readonly content: Record<string, unknown>;
  readonly state: 'CURRENT' | 'INVALIDATED' | 'PURGED';
  readonly purpose: string;
  readonly audience: string;
  readonly generated_by: string;
  readonly generation_revision: string;
  readonly admission_key: string;
  readonly valid_from: Date;
  readonly valid_until: Date | null;
  readonly created_at: Date;
  readonly purged_at: Date | null;
}

export interface DerivedMemorySourceLinkRow {
  readonly source_kind: string;
  readonly source_id: string;
  readonly source_event_id: string;
  readonly source_node_code: string;
  readonly source_package_version: string;
  readonly source_node_revision: number;
  readonly source_content_digest: string;
  readonly source_occurred_time_state: string;
  readonly source_confirmation_status: string;
  readonly subject_person_id: string;
  readonly reporter_person_id: string;
  readonly authorization_kind: string;
  readonly authorization_ref: string;
  readonly authorization_valid_from: Date;
  readonly authorization_valid_until: Date | null;
  readonly family_id: string;
  readonly case_id: string;
}

export interface FamilyMemoryProjection {
  readonly memoryId: string;
  readonly version: number;
  readonly logicalType: 'REPORTED_SLEEP_IMPACT';
  readonly state: 'KNOWN';
  readonly impacted: boolean;
  readonly reportSemantics: 'UNCONFIRMED';
  readonly occurrenceTimeState: 'UNKNOWN';
  readonly generatedBy: string;
  readonly generationRevision: string;
  readonly confidence: null;
  readonly createdAt: string;
}

export interface AdmitDerivedMemoryResult {
  readonly inserted: boolean;
  readonly memoryId: string;
  readonly version: number;
  readonly state: 'CURRENT' | 'INVALIDATED' | 'PURGED';
  readonly createdAt: Date;
}

export interface PurgeDerivedMemoryResult {
  readonly purged: boolean;
  readonly deletedLinks: number;
  readonly purgedAt: Date | null;
}

function invalid(message: string): never {
  throw new FamilyMemoryError('FAMILY_MEMORY_SOURCE_INVALID', message);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseA1001SleepImpactContent(content: string): ParsedA1001SleepImpact {
  if (typeof content !== 'string' || !content.startsWith(FAMILY_MEMORY_A1001_SLEEP_PREFIX)) {
    throw new FamilyMemoryError(
      'FAMILY_MEMORY_SOURCE_NOT_A1001_SLEEP',
      'Source is not the exact A1001 sleep-impact slot'
    );
  }
  const raw = content.slice(FAMILY_MEMORY_A1001_SLEEP_PREFIX.length);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    invalid('A1001 sleep-impact payload is not valid JSON');
  }
  if (!isPlainObject(parsed)) invalid('A1001 sleep-impact payload must be an object');

  const keys = Object.keys(parsed).sort();
  const state = parsed['state'];
  if (state === 'KNOWN') {
    if (keys.length !== 2 || keys[0] !== 'impacted' || keys[1] !== 'state') {
      invalid('KNOWN must contain exactly state and impacted');
    }
    if (typeof parsed['impacted'] !== 'boolean') {
      invalid('KNOWN impacted must be a boolean');
    }
    return Object.freeze({
      semanticType: 'REPORTED_SLEEP_IMPACT',
      state: 'KNOWN',
      impacted: parsed['impacted'],
      reportSemantics: 'UNCONFIRMED',
      occurrenceTimeState: 'UNKNOWN',
    });
  }
  if (state === 'UNKNOWN' || RESOLVED_STATES.has(state as string)) {
    if (keys.length !== 1 || keys[0] !== 'state') {
      invalid('Unresolved sleep states must contain only state');
    }
    return Object.freeze({
      semanticType: 'REPORTED_SLEEP_IMPACT',
      state: state as ParsedA1001SleepImpact['state'],
      reportSemantics: 'UNCONFIRMED',
      occurrenceTimeState: 'UNKNOWN',
    });
  }
  return invalid('Unknown A1001 sleep-impact state');
}

export function buildA1001SleepMemoryCandidate(content: string): A1001SleepCandidate {
  const parsed = parseA1001SleepImpactContent(content);
  if (parsed.state !== 'KNOWN' || typeof parsed.impacted !== 'boolean') {
    throw new FamilyMemoryError(
      'FAMILY_MEMORY_SOURCE_UNRESOLVED',
      'Only a KNOWN sleep-impact report is admissible Memory content'
    );
  }
  return Object.freeze({
    semanticType: 'REPORTED_SLEEP_IMPACT',
    state: 'KNOWN',
    impacted: parsed.impacted,
    reportSemantics: 'UNCONFIRMED',
    occurrenceTimeState: 'UNKNOWN',
  });
}

export function buildFamilyMemoryIdentityKey(identity: FamilyMemoryIdentity): string {
  return JSON.stringify([
    identity.familyId,
    identity.caseId,
    identity.reporterPersonId,
    identity.subjectPersonId,
    identity.purpose,
    identity.audience,
    'REPORTED_SLEEP_IMPACT',
  ]);
}

export function buildFamilyMemoryAdmissionKey(binding: FamilyMemoryAdmissionBinding): string {
  return JSON.stringify([
    binding.identity,
    binding.sourceAssertionId,
    binding.sourceEventId,
    FAMILY_MEMORY_GENERATION_REVISION,
  ]);
}

function uuidBytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

export function deriveFamilyMemoryId(identity: string): string {
  const namespace = Buffer.from(UUID_NAMESPACE.replace(/-/g, ''), 'hex');
  const hash = createHash('sha1')
    .update(namespace)
    .update(Buffer.from(identity, 'utf8'))
    .digest();
  const bytes = Uint8Array.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = uuidBytesToHex(bytes);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function deriveSourceContentDigest(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

export async function findCurrentA1001SleepStatements(
  tx: pg.PoolClient,
  caseId: string
): Promise<A1001SourceAssertionRow[]> {
  const rows = await listCurrentSceneEvidenceStatements(
    tx,
    caseId,
    FAMILY_MEMORY_A1001_SLEEP_PREFIX
  );
  const unconflicted = rows.filter((row) => row.conflict_group_id === null);
  return unconflicted.map((row) => ({
    id: row.id,
    family_id: row.family_id,
    case_id: row.case_id,
    subject_person_id: row.subject_person_id,
    source_person_id: row.source_person_id,
    content: row.content,
    confirmation_status: row.confirmation_status,
    recorded_at: row.recorded_at,
  }));
}

export async function findCurrentA1001SleepStatementRefs(
  tx: pg.PoolClient,
  caseId: string
): Promise<A1001SourceRef[]> {
  const { rows } = await tx.query<A1001SourceRef>(
    `SELECT a.id, a.family_id, a.case_id, a.subject_person_id, a.source_person_id,
            a.supersedes_id, a.confirmation_status, a.recorded_at
       FROM assertions a
      WHERE a.case_id = $1
        AND a.kind = 'STATEMENT'
        AND a.content LIKE $2
        AND a.conflict_group_id IS NULL
        AND (a.valid_from IS NULL OR a.valid_from <= now())
        AND (a.valid_until IS NULL OR a.valid_until > now())
        AND NOT EXISTS (
          SELECT 1 FROM assertions successor WHERE successor.supersedes_id = a.id
        )
      ORDER BY a.recorded_at ASC, a.id ASC`,
    [caseId, `${FAMILY_MEMORY_A1001_SLEEP_PREFIX}%`]
  );
  return rows;
}

export async function lockCurrentA1001SourceAssertion(
  tx: pg.PoolClient,
  input: {
    familyId: string;
    caseId: string;
    assertionId: string;
    subjectPersonId: string;
    reporterPersonId: string;
  }
): Promise<A1001SourceLockRow | null> {
  const { rows } = await tx.query<A1001SourceLockRow>(
    `SELECT a.id, a.family_id, a.case_id, a.subject_person_id, a.source_person_id,
            a.supersedes_id, a.confirmation_status, a.recorded_at
       FROM assertions a
      WHERE a.id = $1
        AND a.family_id = $2
        AND a.case_id = $3
        AND a.subject_person_id = $4
        AND a.source_person_id = $5
        AND a.kind = 'STATEMENT'
        AND a.content LIKE $6
        AND a.conflict_group_id IS NULL
        AND (a.valid_from IS NULL OR a.valid_from <= clock_timestamp())
        AND (a.valid_until IS NULL OR a.valid_until > clock_timestamp())
        AND NOT EXISTS (
          SELECT 1 FROM assertions successor
           WHERE successor.supersedes_id = a.id
             AND successor.family_id = $2
             AND successor.case_id = $3
        )
      FOR UPDATE NOWAIT`,
    [
      input.assertionId,
      input.familyId,
      input.caseId,
      input.subjectPersonId,
      input.reporterPersonId,
      `${FAMILY_MEMORY_A1001_SLEEP_PREFIX}%`,
    ]
  );
  return rows[0] ?? null;
}

/**
 * Exact scoped source lock used by purge. Unlike the admission lock it carries
 * no currentness/successor/conflict predicates: a generation may lawfully
 * reference a source that has since been superseded or moved into a conflict
 * group, and cleanup must still take the frozen source-before-version lock
 * order on that exact retained row.
 */
export async function lockA1001SourceAssertionExact(
  tx: pg.PoolClient,
  input: {
    familyId: string;
    caseId: string;
    assertionId: string;
    subjectPersonId: string;
    reporterPersonId: string;
  }
): Promise<boolean> {
  const { rows } = await tx.query<{ id: string }>(
    `SELECT a.id
       FROM assertions a
      WHERE a.id = $1
        AND a.family_id = $2
        AND a.case_id = $3
        AND a.subject_person_id = $4
        AND a.source_person_id = $5
        AND a.kind = 'STATEMENT'
        AND a.content LIKE $6
      FOR UPDATE NOWAIT`,
    [
      input.assertionId,
      input.familyId,
      input.caseId,
      input.subjectPersonId,
      input.reporterPersonId,
      `${FAMILY_MEMORY_A1001_SLEEP_PREFIX}%`,
    ]
  );
  return rows.length > 0;
}

export async function readCurrentA1001SourceContent(
  tx: pg.PoolClient,
  input: {
    familyId: string;
    caseId: string;
    assertionId: string;
    subjectPersonId: string;
    reporterPersonId: string;
  }
): Promise<{ id: string; content: string } | null> {
  const { rows } = await tx.query<{ id: string; content: string }>(
    `SELECT a.id, a.content
       FROM assertions a
      WHERE a.id = $1
        AND a.family_id = $2
        AND a.case_id = $3
        AND a.subject_person_id = $4
        AND a.source_person_id = $5
        AND a.kind = 'STATEMENT'
        AND a.content LIKE $6
        AND a.conflict_group_id IS NULL
        AND a.confirmation_status = 'UNCONFIRMED'
        AND a.occurred_time_state = 'UNKNOWN'
        AND (a.valid_from IS NULL OR a.valid_from <= clock_timestamp())
        AND (a.valid_until IS NULL OR a.valid_until > clock_timestamp())
        AND NOT EXISTS (
          SELECT 1 FROM assertions successor
           WHERE successor.supersedes_id = a.id
             AND successor.family_id = $2
             AND successor.case_id = $3
        )`,
    [
      input.assertionId,
      input.familyId,
      input.caseId,
      input.subjectPersonId,
      input.reporterPersonId,
      `${FAMILY_MEMORY_A1001_SLEEP_PREFIX}%`,
    ]
  );
  return rows[0] ?? null;
}

export async function findA1001CompletionEvents(
  tx: pg.PoolClient,
  input: {
    familyId: string;
    caseId: string;
    assertionId: string;
    actorAccountId: string;
  }
): Promise<A1001CompletionEventRow[]> {
  const { rows } = await tx.query<A1001CompletionEventRow>(
    `SELECT e.id, e.metadata
       FROM case_events e
      WHERE e.family_id = $1
        AND e.case_id = $2
        AND e.actor_account_id = $3
        AND e.event_type = 'CASE_DIGITAL_USE_NODE_COMPLETED'
        AND e.metadata->>'nodeCode' = 'A1001'
        AND e.metadata->'outputRefs' @> jsonb_build_array(
          jsonb_build_object('type', 'ASSERTION', 'id', $4::text)
        )
        AND e.metadata->>'nodeRevision' ~ '^[1-9][0-9]*$'
        AND EXISTS (
          SELECT 1
            FROM scene_node_states s
           WHERE s.family_id = e.family_id
             AND s.case_id = e.case_id
             AND s.node_code = 'A1001'
             AND s.status = 'COMPLETED'
             AND s.scene_package_version = e.metadata->>'scenePackageVersion'
             AND s.revision = (e.metadata->>'nodeRevision')::integer
             AND s.output_refs @> jsonb_build_array(
                   jsonb_build_object('type', 'ASSERTION', 'id', $4::text)
                 )
        )
      ORDER BY e.occurred_at ASC, e.id ASC`,
    [input.familyId, input.caseId, input.actorAccountId, input.assertionId]
  );
  return rows;
}

export async function isA1001SourceCurrent(
  tx: pg.PoolClient,
  input: {
    familyId: string;
    caseId: string;
    assertionId: string;
    eventId: string;
    subjectPersonId: string;
    reporterPersonId: string;
    actorAccountId: string;
  }
): Promise<boolean> {
  const { rows } = await tx.query<{ ok: boolean }>(
    `SELECT EXISTS (
       SELECT 1
         FROM assertions a
        WHERE a.id = $1
          AND a.family_id = $2
          AND a.case_id = $3
          AND a.subject_person_id = $4
          AND a.source_person_id = $5
          AND a.kind = 'STATEMENT'
          AND a.content LIKE $6
          AND a.conflict_group_id IS NULL
          AND (a.valid_from IS NULL OR a.valid_from <= clock_timestamp())
          AND (a.valid_until IS NULL OR a.valid_until > clock_timestamp())
          AND NOT EXISTS (
            SELECT 1 FROM assertions successor
             WHERE successor.supersedes_id = a.id
               AND successor.family_id = $2
               AND successor.case_id = $3
          )
     ) AND EXISTS (
       SELECT 1 FROM case_events e
        WHERE e.id = $7
          AND e.family_id = $2
          AND e.case_id = $3
          AND e.actor_account_id = $8
          AND e.event_type = 'CASE_DIGITAL_USE_NODE_COMPLETED'
          AND e.metadata->>'nodeCode' = 'A1001'
          AND e.metadata->'outputRefs' @> jsonb_build_array(
            jsonb_build_object('type', 'ASSERTION', 'id', $1::text)
          )
          AND e.metadata->>'nodeRevision' ~ '^[1-9][0-9]*$'
          AND EXISTS (
            SELECT 1
              FROM scene_node_states s
             WHERE s.family_id = e.family_id
               AND s.case_id = e.case_id
               AND s.node_code = 'A1001'
               AND s.status = 'COMPLETED'
               AND s.scene_package_version = e.metadata->>'scenePackageVersion'
               AND s.revision = (e.metadata->>'nodeRevision')::integer
               AND s.output_refs @> jsonb_build_array(
                     jsonb_build_object('type', 'ASSERTION', 'id', $1::text)
                   )
          )
     ) AS ok`,
    [
      input.assertionId,
      input.familyId,
      input.caseId,
      input.subjectPersonId,
      input.reporterPersonId,
      `${FAMILY_MEMORY_A1001_SLEEP_PREFIX}%`,
      input.eventId,
      input.actorAccountId,
    ]
  );
  return rows[0]?.ok === true;
}

export async function readDerivedMemoryRow(
  tx: pg.PoolClient,
  memoryId: string,
  scope: FamilyMemoryScope
): Promise<DerivedMemoryRow | null> {
  const { rows } = await tx.query<DerivedMemoryRow>(
    `SELECT * FROM app.read_latest_derived_memory($1, $2, $3, $4, $5)`,
    [memoryId, scope.familyId, scope.caseId, scope.reporterPersonId, scope.subjectPersonId]
  );
  return rows[0] ?? null;
}

export async function lockDerivedMemory(
  tx: pg.PoolClient,
  input: { memoryId: string; version: number; scope: FamilyMemoryScope }
): Promise<DerivedMemoryRow | null> {
  const { rows } = await tx.query<DerivedMemoryRow>(
    `SELECT * FROM app.lock_derived_memory($1, $2, $3, $4, $5, $6)`,
    [
      input.memoryId,
      input.version,
      input.scope.familyId,
      input.scope.caseId,
      input.scope.reporterPersonId,
      input.scope.subjectPersonId,
    ]
  );
  return rows[0] ?? null;
}

export async function readDerivedMemoryLinks(
  tx: pg.PoolClient,
  memoryId: string,
  version: number,
  scope: FamilyMemoryScope
): Promise<DerivedMemorySourceLinkRow[]> {
  const { rows } = await tx.query<DerivedMemorySourceLinkRow>(
    `SELECT * FROM app.read_derived_memory_links($1, $2, $3, $4, $5, $6)
      ORDER BY source_kind, source_id`,
    [
      memoryId,
      version,
      scope.familyId,
      scope.caseId,
      scope.reporterPersonId,
      scope.subjectPersonId,
    ]
  );
  return rows;
}

function dbFailure(error: unknown): never {
  const message =
    error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const known = [
    'FAMILY_MEMORY_VERSION_CONFLICT',
    'FAMILY_MEMORY_STALE_CANDIDATE',
    'FAMILY_MEMORY_ADMISSION_INVALID',
    'FAMILY_MEMORY_PURGE_INVALID',
    'FAMILY_MEMORY_POLICY_BLOCKED',
    'FAMILY_MEMORY_POLICY_STALE',
  ] as const;
  for (const code of known) {
    if (message.includes(code)) {
      throw new FamilyMemoryError(code);
    }
  }
  throw error;
}

export async function admitDerivedMemory(
  tx: pg.PoolClient,
  input: {
    memoryId: string;
    version: number;
    familyId: string;
    caseId: string;
    reporterPersonId: string;
    subjectPersonId: string;
    content: Record<string, unknown>;
    admissionKey: string;
    expectedVersion: number | null;
    actorAccountId: string;
    link: {
      sourceId: string;
      sourceEventId: string;
      sourcePackageVersion: string;
      sourceRevision: number;
      sourceDigest: string;
      authorizationRef: string;
      authorizationValidFrom: Date;
      authorizationValidUntil: Date | null;
    };
    createdAt: Date;
  }
): Promise<AdmitDerivedMemoryResult> {
  const link = {
    sourceKind: 'EVIDENCE_ASSERTION',
    sourceId: input.link.sourceId,
    sourceEventId: input.link.sourceEventId,
    sourceNodeCode: 'A1001',
    sourcePackageVersion: input.link.sourcePackageVersion,
    sourceRevision: String(input.link.sourceRevision),
    sourceDigest: input.link.sourceDigest,
    occurredTimeState: 'UNKNOWN',
    confirmationStatus: 'UNCONFIRMED',
    sourceSubjectPersonId: input.subjectPersonId,
    sourceReporterPersonId: input.reporterPersonId,
    sourceFamilyId: input.familyId,
    sourceCaseId: input.caseId,
    actorAccountId: input.actorAccountId,
    authorizationKind: 'TECHNICAL_USE_POLICY',
    authorizationRef: input.link.authorizationRef,
    authorizationValidFrom: input.link.authorizationValidFrom.toISOString(),
    authorizationValidUntil: input.link.authorizationValidUntil?.toISOString() ?? '',
  };
  try {
    const { rows } = await tx.query<{
      inserted: boolean;
      memory_id: string;
      version: number;
      state: AdmitDerivedMemoryResult['state'];
      created_at: Date;
    }>(
      `SELECT * FROM app.admit_derived_memory(
         $1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10::jsonb, $11
       )`,
      [
        input.memoryId,
        input.version,
        input.familyId,
        input.caseId,
        input.reporterPersonId,
        input.subjectPersonId,
        JSON.stringify(input.content),
        input.admissionKey,
        input.expectedVersion,
        JSON.stringify(link),
        input.createdAt,
      ]
    );
    const row = rows[0];
    if (!row) throw new Error('FAMILY_MEMORY_ADMISSION_INVALID');
    return {
      inserted: row.inserted,
      memoryId: row.memory_id,
      version: row.version,
      state: row.state,
      createdAt: row.created_at,
    };
  } catch (error) {
    return dbFailure(error);
  }
}

export async function purgeDerivedMemory(
  tx: pg.PoolClient,
  input: {
    memoryId: string;
    version: number;
    familyId: string;
    caseId: string;
    reporterPersonId: string;
    subjectPersonId: string;
    policyValidUntil: Date | null;
  }
): Promise<PurgeDerivedMemoryResult> {
  try {
    const { rows } = await tx.query<{
      purged: boolean;
      deleted_links: number;
      purged_at: Date | null;
    }>(
      `SELECT * FROM app.purge_derived_memory($1, $2, $3, $4, $5, $6, $7)`,
      [
        input.memoryId,
        input.version,
        input.familyId,
        input.caseId,
        input.reporterPersonId,
        input.subjectPersonId,
        input.policyValidUntil,
      ]
    );
    const row = rows[0];
    return {
      purged: row?.purged === true,
      deletedLinks: Number(row?.deleted_links ?? 0),
      purgedAt: row?.purged_at ?? null,
    };
  } catch (error) {
    return dbFailure(error);
  }
}

export function buildFamilyMemoryProjection(input: {
  memoryId: string;
  version: number;
  content: Record<string, unknown>;
  generatedBy: string;
  generationRevision: string;
  createdAt: Date;
}): FamilyMemoryProjection {
  return {
    memoryId: input.memoryId,
    version: input.version,
    logicalType: 'REPORTED_SLEEP_IMPACT',
    state: 'KNOWN',
    impacted: input.content['impacted'] === true,
    reportSemantics: 'UNCONFIRMED',
    occurrenceTimeState: 'UNKNOWN',
    generatedBy: input.generatedBy,
    generationRevision: input.generationRevision,
    confidence: null,
    createdAt: input.createdAt.toISOString(),
  };
}
