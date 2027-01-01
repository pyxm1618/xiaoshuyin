/**
 * Problem Formulation Core (Slice 8) — pure policy + family-scoped repository.
 *
 * Frozen sources:
 *   - specs/008-problem-formulation-core/spec.md
 *   - specs/008-problem-formulation-core/plan.md
 *   - specs/008-problem-formulation-core/data-model.md
 *
 * All SQL for `problem_formulations` lives here (guard R4). Routes and the
 * application service never hold direct SQL for this table.
 */

import type { PoolClient } from 'pg';
import { getCaseForUpdate, type CaseRow, type CasePhaseValue } from './cases.js';
import { canonicalJson, hashPayload } from './idempotency.js';
import { decideOrdinaryProgression } from './safety/guard.js';
import { getSceneEvidenceText, listCurrentSceneEvidenceStatements, readDigitalUseAssessmentTarget, type SceneEvidenceStatementRow } from './scene-runtime-repository.js';

type Tx = PoolClient;

/**
 * Database adapter for the two authenticated 008 mutation seams. The caller
 * retains the existing locked account/person, identity assertions, family
 * resolution and authorization on this same client; this only performs the
 * existing fixed-purpose context transition, never a family grant.
 */
export async function setProblemFormulationFamilyManagementIdentity(
  tx: Tx,
  accountId: string
): Promise<void> {
  await tx.query('SELECT app.set_identity_context($1, $2)', [accountId, 'FAMILY_MANAGEMENT']);
}

// Names are allocated here, never supplied by callers. Distinct invocations
// can share a transaction without releasing or rolling back another savepoint.
let savepointSequence = 0;

interface FormulationBusinessSavepoint {
  release(): Promise<void>;
  rollback(): Promise<void>;
}

export async function openFormulationBusinessSavepoint(
  tx: Tx
): Promise<FormulationBusinessSavepoint> {
  savepointSequence += 1;
  const name = `pf_business_${savepointSequence}`;
  await tx.query(`SAVEPOINT ${name}`);

  async function release(): Promise<void> {
    await tx.query(`RELEASE SAVEPOINT ${name}`);
  }

  return {
    release,
    async rollback() {
      await tx.query(`ROLLBACK TO SAVEPOINT ${name}`);
      await release();
    },
  };
}

export const PROBLEM_FORMULATION_STATUSES = [
  'DRAFT',
  'PRESENTED',
  'CONFIRMED',
  'DISPUTED',
  'SUPERSEDED',
] as const;

export type ProblemFormulationStatus =
  (typeof PROBLEM_FORMULATION_STATUSES)[number];

export const PROBLEM_FORMULATION_REVIEW_STATES = [
  'CURRENT',
  'NEEDS_REVIEW',
] as const;

export type ProblemFormulationReviewState =
  (typeof PROBLEM_FORMULATION_REVIEW_STATES)[number];

export const PG_INTEGER_MAX = 2147483647;

export type EvidenceRefType = 'DIALOGUE_MESSAGE' | 'ASSERTION' | 'OBSERVATION';

export interface EvidenceRef {
  type: EvidenceRefType;
  id: string;
}

export interface TextCondition {
  text: string;
}

export interface PrimaryProblem {
  text: string;
  evidenceRefs: EvidenceRef[];
}

export interface KeyFactor {
  text: string;
  evidenceRefs: EvidenceRef[];
}

export type UnknownState =
  | 'UNKNOWN'
  | 'NOT_COLLECTED'
  | 'DECLINED'
  | 'NOT_APPLICABLE';

export interface UnknownItem {
  topic: string;
  state: UnknownState;
  evidenceRefs: EvidenceRef[];
}

export interface ConflictItem {
  topic: string;
  conflictGroupId?: string;
  evidenceRefs?: EvidenceRef[];
}

export interface UserResponse {
  kind: 'CONFIRM' | 'DISPUTE' | 'CORRECTION';
  actorPersonId: string;
  respondedAt: string;
  note?: string;
}

export type DependencyRef =
  | { type: 'EVIDENCE'; evidence: EvidenceRef }
  | { type: 'CONSENT'; id: string; version?: number }
  | { type: 'POLICY'; key: string; version: string }
  | { type: 'PACKAGE'; key: string; version: string }
  | { type: 'CONTENT_VERSION'; key: string; version: string };

export interface ProblemFormulationContent {
  primaryProblem: PrimaryProblem;
  keyFactors: KeyFactor[];
  evidenceRefs: EvidenceRef[];
  unknowns: UnknownItem[];
  conflicts: ConflictItem[];
  sceneFit: string;
  alternativeExplanations: TextCondition[];
  reassessmentConditions: TextCondition[];
  exitConditions: TextCondition[];
  dependencyRefs: DependencyRef[];
}

export interface ProblemFormulationRow {
  id: string;
  family_id: string;
  case_id: string;
  version: number;
  status: ProblemFormulationStatus;
  review_state: ProblemFormulationReviewState;
  primary_problem: PrimaryProblem;
  key_factors: KeyFactor[];
  evidence_refs: EvidenceRef[];
  unknowns: UnknownItem[];
  conflicts: ConflictItem[];
  scene_fit: string;
  alternative_explanations: TextCondition[];
  reassessment_conditions: TextCondition[];
  exit_conditions: TextCondition[];
  user_response: UserResponse | null;
  confirmed_by_person_id: string | null;
  confirmed_at: Date | null;
  dependency_refs: DependencyRef[];
  supersedes_version: number | null;
  created_at: Date;
  updated_at: Date;
}

export interface ProblemFormulationDto {
  id: string;
  caseId: string;
  version: number;
  status: ProblemFormulationStatus;
  reviewState: ProblemFormulationReviewState;
  primaryProblem: PrimaryProblem;
  keyFactors: KeyFactor[];
  evidenceRefs: EvidenceRef[];
  unknowns: UnknownItem[];
  conflicts: ConflictItem[];
  sceneFit: string;
  alternativeExplanations: TextCondition[];
  reassessmentConditions: TextCondition[];
  exitConditions: TextCondition[];
  userResponse: UserResponse | null;
  confirmedBy: string | null;
  confirmedAt: string | null;
  dependencyRefs: DependencyRef[];
  supersedesVersion: number | null;
  createdAt: string;
  updatedAt: string;
}

export type ProblemFormulationErrorCode =
  | 'PROBLEM_FORMULATION_VERSION_CONFLICT'
  | 'PROBLEM_FORMULATION_STATE_CONFLICT'
  | 'PROBLEM_FORMULATION_DEPENDENCY_INVALID'
  | 'PROBLEM_FORMULATION_EVIDENCE_INVALID'
  | 'TRACEABLE_PROBLEM_STATEMENT_REQUIRED'
  | 'CASE_PHASE_CONFLICT'
  | 'STALE_CASE_VERSION'
  | 'CASE_NOT_PRIMARY'
  | 'CASE_NOT_OPEN'
  | 'CASE_CLOSED'
  | 'SAFETY_HOLD_BLOCKED'
  | 'CORRECTION_NOOP'
  | 'REASSESSMENT_BASIS_INVALID';

export class ProblemFormulationError extends Error {
  readonly code: ProblemFormulationErrorCode;

  constructor(code: ProblemFormulationErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'ProblemFormulationError';
    this.code = code;
  }
}

export function pfError(
  code: ProblemFormulationErrorCode,
  message?: string
): ProblemFormulationError {
  return new ProblemFormulationError(code, message);
}

export function toProblemFormulationDto(row: ProblemFormulationRow): ProblemFormulationDto {
  return {
    id: row.id,
    caseId: row.case_id,
    version: row.version,
    status: row.status,
    reviewState: row.review_state,
    primaryProblem: row.primary_problem,
    keyFactors: row.key_factors,
    evidenceRefs: row.evidence_refs,
    unknowns: row.unknowns,
    conflicts: row.conflicts,
    sceneFit: row.scene_fit,
    alternativeExplanations: row.alternative_explanations,
    reassessmentConditions: row.reassessment_conditions,
    exitConditions: row.exit_conditions,
    userResponse: row.user_response,
    confirmedBy: row.confirmed_by_person_id,
    confirmedAt: row.confirmed_at ? new Date(row.confirmed_at).toISOString() : null,
    dependencyRefs: row.dependency_refs,
    supersedesVersion: row.supersedes_version,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export function canonicalEvidenceKey(ref: EvidenceRef): string {
  return `${ref.type}:${ref.id.toLowerCase()}`;
}

export function canonicalEvidenceRefs(refs: readonly EvidenceRef[]): EvidenceRef[] {
  const seen = new Set<string>();
  const out: EvidenceRef[] = [];
  for (const ref of refs) {
    const key = canonicalEvidenceKey(ref);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ type: ref.type, id: ref.id.toLowerCase() });
  }
  out.sort((a, b) => canonicalEvidenceKey(a).localeCompare(canonicalEvidenceKey(b)));
  return out;
}

export function canonicalDependencyKey(dep: DependencyRef): string {
  switch (dep.type) {
    case 'EVIDENCE':
      return `EVIDENCE:${canonicalEvidenceKey(dep.evidence)}`;
    case 'CONSENT':
      return `CONSENT:${dep.id.toLowerCase()}${dep.version === undefined ? '' : `:${dep.version}`}`;
    default:
      return `${dep.type}:${dep.key}:${dep.version}`;
  }
}

export function canonicalDependencies(refs: readonly DependencyRef[]): DependencyRef[] {
  const seen = new Set<string>();
  const out: DependencyRef[] = [];
  for (const ref of refs) {
    const key = canonicalDependencyKey(ref);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
  }
  out.sort((a, b) => canonicalDependencyKey(a).localeCompare(canonicalDependencyKey(b)));
  return out;
}

export function isDependencySubset(
  required: readonly DependencyRef[],
  candidate: readonly DependencyRef[]
): boolean {
  const have = new Set(candidate.map(canonicalDependencyKey));
  return required.every((dep) => have.has(canonicalDependencyKey(dep)));
}

const LEGAL_TRANSITIONS: Record<string, readonly ProblemFormulationStatus[]> = {
  PRESENT: ['PRESENTED'],
  CONFIRM: ['PRESENTED'],
  DISPUTE: ['PRESENTED'],
};

export type FormulationCommand =
  | 'PRESENT'
  | 'CONFIRM'
  | 'DISPUTE'
  | 'CORRECTION';

export function assertStatusAllows(
  command: FormulationCommand,
  currentStatus: ProblemFormulationStatus
): void {
  if (command === 'CORRECTION') {
    if (
      currentStatus !== 'PRESENTED' &&
      currentStatus !== 'DISPUTED'
    ) {
      throw pfError('PROBLEM_FORMULATION_STATE_CONFLICT');
    }
    return;
  }
  const allowed = LEGAL_TRANSITIONS[command] ?? [];
  if (!allowed.includes(currentStatus)) {
    throw pfError('PROBLEM_FORMULATION_STATE_CONFLICT');
  }
}

export function assertTransferableStatus(
  status: ProblemFormulationStatus
): void {
  if (status === 'SUPERSEDED' || status === 'CONFIRMED' || status === 'DRAFT') {
    throw pfError('PROBLEM_FORMULATION_STATE_CONFLICT');
  }
}

export function assertProblemFormulationReviewCurrent(
  reviewState: ProblemFormulationReviewState
): void {
  if (reviewState !== 'CURRENT') {
    throw pfError(
      'PROBLEM_FORMULATION_DEPENDENCY_INVALID',
      'problem formulation requires review before authoritative use'
    );
  }
}

export function isProblemFormulationAuthoritativeExecutionBasis(
  row: Pick<ProblemFormulationRow, 'status' | 'review_state'>
): boolean {
  return row.status === 'CONFIRMED' && row.review_state === 'CURRENT';
}

export function nextFormulationVersion(current: ProblemFormulationRow | null): number {
  if (current === null) return 1;
  if (current.version >= PG_INTEGER_MAX) {
    throw pfError('PROBLEM_FORMULATION_VERSION_CONFLICT');
  }
  return current.version + 1;
}

export function assertVersionBound(value: number): void {
  if (!Number.isInteger(value) || value < 1 || value > PG_INTEGER_MAX) {
    throw pfError('STALE_CASE_VERSION');
  }
}

/**
 * S8-FINAL-04: PostgreSQL `cases.version` is a 4-byte integer. Every Slice 8
 * increment path must reject the maximum value BEFORE constructing the SQL
 * `version = version + 1`, otherwise the database raises 22003 and the API
 * leaks a 500. The frozen business-conflict semantics for a non-incrementable
 * version are `STALE_CASE_VERSION` (409).
 */
export function assertCaseVersionIncrementable(value: number): void {
  assertVersionBound(value);
  if (value >= PG_INTEGER_MAX) {
    throw pfError('STALE_CASE_VERSION');
  }
}

export function parseIfMatchCaseVersion(header: string | undefined): number {
  if (typeof header !== 'string') throw pfError('STALE_CASE_VERSION');
  const match = /^"case-v([1-9][0-9]{0,9})"$/.exec(header);
  if (!match) throw pfError('STALE_CASE_VERSION');
  const parsed = Number(match[1]);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > PG_INTEGER_MAX) {
    throw pfError('STALE_CASE_VERSION');
  }
  return parsed;
}

export function caseVersionEtag(version: number): string {
  assertVersionBound(version);
  return `"case-v${version}"`;
}

export function assertCaseGuards(
  caseRow: CaseRow,
  expectedCaseVersion: number,
  requiredPhase: CasePhaseValue
): void {
  // Common Core ordinary-progression status authority lives in safety/guard.
  // Problem Formulation consumes that decision instead of maintaining a
  // parallel OPEN/WAITING/SAFETY_HOLD/CLOSED truth table.
  const progression = decideOrdinaryProgression(caseRow.status);
  if (!progression.allowed) {
    throw pfError(progression.code);
  }
  if (!caseRow.is_primary) {
    throw pfError('CASE_NOT_PRIMARY');
  }
  if (caseRow.version !== expectedCaseVersion) {
    throw pfError('STALE_CASE_VERSION');
  }
  if (caseRow.phase !== requiredPhase) {
    throw pfError('CASE_PHASE_CONFLICT');
  }
}

export function mergeCorrection(
  current: ProblemFormulationContent,
  changes: Partial<ProblemFormulationContent>
): ProblemFormulationContent {
  const merged: ProblemFormulationContent = {
    primaryProblem: changes.primaryProblem ?? current.primaryProblem,
    keyFactors: changes.keyFactors ?? current.keyFactors,
    evidenceRefs: changes.evidenceRefs ?? current.evidenceRefs,
    unknowns: changes.unknowns ?? current.unknowns,
    conflicts: changes.conflicts ?? current.conflicts,
    sceneFit: changes.sceneFit ?? current.sceneFit,
    alternativeExplanations:
      changes.alternativeExplanations ?? current.alternativeExplanations,
    reassessmentConditions:
      changes.reassessmentConditions ?? current.reassessmentConditions,
    exitConditions: changes.exitConditions ?? current.exitConditions,
    dependencyRefs: changes.dependencyRefs ?? current.dependencyRefs,
  };
  // S8-FINAL-05: a correction is a no-op when the merged content is semantically
  // identical. Object key order is not semantic (JSONB round-trips reorder keys;
  // public Zod input preserves caller order), so compare canonical JSON where
  // object keys are sorted recursively. Array order is preserved because it is
  // part of the domain structure (`evidenceRefs` snapshot order, conflict sides,
  // condition lists), never globally sorted.
  if (canonicalJson(merged) === canonicalJson(current)) {
    throw pfError('CORRECTION_NOOP', 'correction changes nothing');
  }
  return merged;
}

export interface ResolvedEvidenceMember {
  ref: EvidenceRef;
  kind: EvidenceRefType;
  caseId: string;
  familyId: string;
  personIds: string[];
  usable: boolean;
  validUntil: Date | null;
  unknownState: UnknownState | null;
  conflictGroupId: string | null;
  assertionKind: string | null;
  sourceKind: string | null;
  confirmationStatus: string | null;
}

export interface EvidenceResolution {
  members: Map<string, ResolvedEvidenceMember>;
  missing: EvidenceRef[];
}

export interface ConflictGroupResolution {
  refs: EvidenceRef[];
  members: ResolvedEvidenceMember[];
}

export interface AuthoritativeEvidenceSet {
  refs: EvidenceRef[];
  members: ResolvedEvidenceMember[];
}

function lowerId(id: string): string {
  return id.toLowerCase();
}

function evidenceSourcePredicate(type: 'ASSERTION' | 'OBSERVATION'): string {
  return `(e.source_kind <> 'SELF_STATEMENT' OR e.source_person_id = accessor.person_id)
    AND CASE WHEN e.source_message_id IS NOT NULL THEN EXISTS (
      SELECT 1 FROM dialogue_messages source
       WHERE source.id = e.source_message_id AND source.case_id = e.case_id
         AND source.source_person_id = accessor.person_id AND source.actor_account_id = accessor.account_id
    ) WHEN e.source_kind = 'SELF_STATEMENT' THEN TRUE
    ELSE EXISTS (
      SELECT 1 FROM business_audit_events recorded
       WHERE recorded.family_id = e.family_id AND recorded.actor_account_id = accessor.account_id
         AND recorded.event_type = '${type}_RECORDED' AND recorded.resource_type = '${type}'
         AND recorded.resource_id = e.id
    ) END`;
}

/** Family membership and guardian consent do not grant access to another member's raw evidence. */
export async function listFormulationAccessibleEvidenceRefs(
  tx: Tx,
  caseId: string,
  input: readonly EvidenceRef[],
  confirmedSourceOwner?: string
): Promise<EvidenceRef[]> {
  const refs = canonicalEvidenceRefs(input);
  if (refs.length === 0) return refs;
  const { rows } = await tx.query<{ type: EvidenceRefType; id: string }>(
    `WITH accessor AS (
       SELECT app_person_id() AS person_id, app_account_id() AS account_id
        WHERE $5::uuid IS NULL
       UNION ALL
       SELECT p.id, p.account_id FROM persons p
         JOIN families family ON family.id = app_family_id() AND family.created_by_person_id = p.id
         JOIN family_members member ON member.person_id = p.id AND member.family_id = family.id
        WHERE p.id = $5 AND p.account_id IS NOT NULL AND app_current_purpose() = 'PHONE_USE_CONTRACT'
     ), structured AS (
       SELECT 'ASSERTION' AS type, e.id, e.conflict_group_id, (${evidenceSourcePredicate('ASSERTION')}) AS allowed
         FROM assertions e CROSS JOIN accessor WHERE e.case_id = $1
       UNION ALL
       SELECT 'OBSERVATION' AS type, e.id, e.conflict_group_id, (${evidenceSourcePredicate('OBSERVATION')}) AS allowed
         FROM observations e CROSS JOIN accessor WHERE e.case_id = $1
     )
     SELECT 'DIALOGUE_MESSAGE' AS type, message.id
       FROM dialogue_messages message CROSS JOIN accessor
      WHERE message.case_id = $1 AND message.id = ANY($2::uuid[])
        AND message.source_person_id = accessor.person_id AND message.actor_account_id = accessor.account_id
     UNION ALL
     SELECT ref.type, ref.id FROM structured ref
      WHERE (CASE ref.type WHEN 'ASSERTION' THEN ref.id = ANY($3::uuid[]) ELSE ref.id = ANY($4::uuid[]) END)
        AND ref.allowed
        AND NOT EXISTS (
          SELECT 1 FROM structured peer
           WHERE peer.conflict_group_id = ref.conflict_group_id AND peer.allowed IS DISTINCT FROM TRUE
        )`,
    [caseId, ...(['DIALOGUE_MESSAGE', 'ASSERTION', 'OBSERVATION'] as const)
      .map((type) => refs.filter((ref) => ref.type === type).map((ref) => ref.id)), confirmedSourceOwner ?? null]
  );
  return canonicalEvidenceRefs(rows);
}

interface RecheckTriageScope {
  familyId: string;
  caseId: string;
  targetPersonId: string;
  asOf: Date;
}

interface RecheckConflictReadScope extends RecheckTriageScope {
  authorizedTriageRefs: readonly EvidenceRef[];
}

type DigitalUseConflictReportRow = Pick<SceneEvidenceStatementRow,
  'id' | 'subject_person_id' | 'confirmation_status' | 'conflict_group_id' | 'content'>;

// Match the existing current-target DUA adapter, but enumerate only refs
// before acquiring source authority. Never interpret a partially accessible
// triage snapshot: an omitted report could change conflict or priority.
const RECHECK_DUA_CASE_SCOPE = `a.family_id = $1 AND a.case_id = $2
  AND a.kind = 'STATEMENT' AND a.content LIKE 'DUA:v1:%'
  AND NOT EXISTS (SELECT 1 FROM assertions successor WHERE successor.supersedes_id = a.id)`;
const RECHECK_TRIAGE_SCOPE = `${RECHECK_DUA_CASE_SCOPE} AND a.subject_person_id = $3
  AND (a.valid_from IS NULL OR a.valid_from <= $4)
  AND (a.valid_until IS NULL OR a.valid_until > $4)`;

export async function listAccessibleDigitalUseRecheckTriageRefs(
  tx: Tx,
  input: RecheckTriageScope
): Promise<EvidenceRef[] | null> {
  const { rows } = await tx.query<{ id: string }>(
    `SELECT a.id FROM assertions a WHERE ${RECHECK_TRIAGE_SCOPE}`,
    [input.familyId, input.caseId, input.targetPersonId, input.asOf]
  );
  const refs = canonicalEvidenceRefs(rows.map(({ id }) => ({ type: 'ASSERTION', id })));
  const allowed = await listFormulationAccessibleEvidenceRefs(tx, input.caseId, refs);
  return allowed.length === refs.length ? refs : null;
}

export async function readAccessibleDigitalUseRecheckTriage(
  tx: Tx,
  input: RecheckTriageScope
): Promise<{ refs: EvidenceRef[]; rows: SceneEvidenceStatementRow[]; nextSourceActivationAt: Date | null } | null> {
  const refs = await listAccessibleDigitalUseRecheckTriageRefs(tx, input);
  if (refs === null) return null;
  // The current target triage and the existing deterministic candidate's own
  // A200x reports (except target-owned observed_effect) can gain a source
  // through time alone. Read only the earliest possible activation metadata
  // under the held Family/Case owner locks; no pending source body or ID is
  // disclosed, including sources not individually available to this actor.
  // Anchor at transaction_timestamp(), not the later triage sample: the
  // existing candidate reader uses now() for its current Evidence windows.
  const { rows: [activation] } = await tx.query<{ next_activation_at: Date | null }>(
    `SELECT MIN(a.valid_from) AS next_activation_at FROM assertions a
      WHERE ${RECHECK_DUA_CASE_SCOPE}
        AND (a.subject_person_id = $3 OR
          (a.subject_person_id = app_person_id()
            AND starts_with(a.content, 'DUA:v1:a200')
            AND NOT starts_with(a.content, 'DUA:v1:a2003.observed_effect:')))
        AND a.valid_from > transaction_timestamp()
        AND (a.valid_until IS NULL OR a.valid_until > a.valid_from)`,
    [input.familyId, input.caseId, input.targetPersonId]
  );
  if (!activation || (activation.next_activation_at !== null &&
      (!(activation.next_activation_at instanceof Date) || !Number.isFinite(activation.next_activation_at.getTime())))) return null;
  const { rows } = await tx.query<SceneEvidenceStatementRow>(
    `SELECT a.id, a.family_id, a.case_id, a.subject_person_id, a.source_person_id,
            a.content, a.confirmation_status, a.conflict_group_id, a.recorded_at
       FROM assertions a WHERE ${RECHECK_TRIAGE_SCOPE} AND a.id = ANY($5::uuid[])
      ORDER BY a.recorded_at ASC, a.id ASC`,
    [input.familyId, input.caseId, input.targetPersonId, input.asOf, refs.map(({ id }) => id)]
  );
  if (rows.length !== refs.length) return null;
  return { refs, rows, nextSourceActivationAt: activation.next_activation_at };
}

/**
 * C01's conflict check has the same locked current target basis as triage.
 * Select only report metadata (never the whole Case's assertion bodies), then
 * require the entire relevant set to be present in that authorized basis and
 * still source-accessible. Existing source access includes all group peers.
 */
async function readDigitalUseRecheckConflictReports(
  tx: Tx,
  scope: RecheckConflictReadScope
): Promise<DigitalUseConflictReportRow[]> {
  const { rows: metadata } = await tx.query<Omit<DigitalUseConflictReportRow, 'content'>>(
    `SELECT a.id, a.subject_person_id, a.confirmation_status, a.conflict_group_id
       FROM assertions a WHERE ${RECHECK_TRIAGE_SCOPE}
         AND (a.content ~ '^DUA:v1:a1001[.]duration[.][^:]*:'
           OR starts_with(a.content, 'DUA:v1:a1001.impact.sleep:')
           OR starts_with(a.content, 'DUA:v1:a1001.impact.study_or_necessary_affairs:')
           OR starts_with(a.content, 'DUA:v1:a1001.impact.real_world_activity_displacement:'))
       ORDER BY a.recorded_at ASC, a.id ASC`,
    [scope.familyId, scope.caseId, scope.targetPersonId, scope.asOf]
  );
  const refs = canonicalEvidenceRefs(metadata.map(({ id }) => ({ type: 'ASSERTION', id })));
  const triageKeys = new Set(scope.authorizedTriageRefs.map(canonicalEvidenceKey));
  const allowed = await listFormulationAccessibleEvidenceRefs(tx, scope.caseId, refs);
  if (allowed.length !== refs.length || refs.some((ref) => !triageKeys.has(canonicalEvidenceKey(ref)))) {
    throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID', 'formulation source is unavailable for this purpose');
  }

  const reports: DigitalUseConflictReportRow[] = [];
  for (const row of metadata) {
    const content = await getSceneEvidenceText(tx, { caseId: scope.caseId, ref: { type: 'ASSERTION', id: row.id } });
    if (content === null) {
      throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID', 'formulation source is unavailable for this purpose');
    }
    reports.push({ ...row, content });
  }
  return reports;
}

export async function resolveEvidenceRefs(
  tx: Tx,
  caseId: string,
  refs: readonly EvidenceRef[],
  asOf?: Date
): Promise<EvidenceResolution> {
  const byType: Record<EvidenceRefType, string[]> = {
    DIALOGUE_MESSAGE: [],
    ASSERTION: [],
    OBSERVATION: [],
  };
  for (const ref of refs) byType[ref.type].push(lowerId(ref.id));

  const members = new Map<string, ResolvedEvidenceMember>();
  const missing: EvidenceRef[] = [];

  if (byType.DIALOGUE_MESSAGE.length > 0) {
    const { rows } = await tx.query(
      `SELECT id, case_id, family_id, source_person_id
       FROM dialogue_messages
       WHERE case_id = $1 AND id = ANY($2::uuid[])`,
      [caseId, byType.DIALOGUE_MESSAGE]
    );
    for (const row of rows) {
      const ref: EvidenceRef = { type: 'DIALOGUE_MESSAGE', id: row.id };
      members.set(canonicalEvidenceKey(ref), {
        ref,
        kind: 'DIALOGUE_MESSAGE',
        caseId: row.case_id,
        familyId: row.family_id,
        personIds: row.source_person_id ? [row.source_person_id] : [],
        usable: true,
        validUntil: null,
        unknownState: null,
        conflictGroupId: null,
        assertionKind: null,
        sourceKind: null,
        confirmationStatus: null,
      });
    }
  }

  if (byType.ASSERTION.length > 0) {
    const { rows } = await tx.query(
      `SELECT id, case_id, family_id, subject_person_id, source_person_id,
              source_kind, valid_from, valid_until, supersedes_id, conflict_group_id, kind,
              confirmation_status
       FROM assertions
       WHERE case_id = $1 AND id = ANY($2::uuid[])`,
      [caseId, byType.ASSERTION]
    );
    const ids = rows.map((row) => row.id);
    const superseded = await supersededIds(tx, 'assertions', ids);
    for (const row of rows) {
      const ref: EvidenceRef = { type: 'ASSERTION', id: row.id };
      members.set(canonicalEvidenceKey(ref), {
        ref,
        kind: 'ASSERTION',
        caseId: row.case_id,
        familyId: row.family_id,
        personIds: [row.subject_person_id, row.source_person_id].filter(
          (value): value is string => typeof value === 'string'
        ),
        usable: isCurrentlyValid(row, superseded.has(row.id), asOf),
        validUntil: row.valid_until !== null ? new Date(row.valid_until) : null,
        unknownState: null,
        conflictGroupId: row.conflict_group_id,
        assertionKind: row.kind,
        sourceKind: row.source_kind,
        confirmationStatus: row.confirmation_status,
      });
    }
  }

  if (byType.OBSERVATION.length > 0) {
    const { rows } = await tx.query(
      `SELECT id, case_id, family_id, subject_person_id, source_person_id,
              source_kind, valid_from, valid_until, supersedes_id, conflict_group_id, value_state,
              confirmation_status
       FROM observations
       WHERE case_id = $1 AND id = ANY($2::uuid[])`,
      [caseId, byType.OBSERVATION]
    );
    const ids = rows.map((row) => row.id);
    const superseded = await supersededIds(tx, 'observations', ids);
    for (const row of rows) {
      const ref: EvidenceRef = { type: 'OBSERVATION', id: row.id };
      const unknownState: UnknownState | null =
        row.value_state === 'UNKNOWN' ||
        row.value_state === 'NOT_COLLECTED' ||
        row.value_state === 'DECLINED' ||
        row.value_state === 'NOT_APPLICABLE'
          ? row.value_state
          : null;
      members.set(canonicalEvidenceKey(ref), {
        ref,
        kind: 'OBSERVATION',
        caseId: row.case_id,
        familyId: row.family_id,
        personIds: [row.subject_person_id, row.source_person_id].filter(
          (value): value is string => typeof value === 'string'
        ),
        usable: isCurrentlyValid(row, superseded.has(row.id), asOf),
        validUntil: row.valid_until !== null ? new Date(row.valid_until) : null,
        unknownState,
        conflictGroupId: row.conflict_group_id,
        assertionKind: null,
        sourceKind: row.source_kind,
        confirmationStatus: row.confirmation_status,
      });
    }
  }

  for (const ref of refs) {
    if (!members.has(canonicalEvidenceKey(ref))) missing.push(ref);
  }

  return { members, missing };
}

function isCurrentlyValid(
  row: { valid_from: Date | null; valid_until: Date | null },
  isSuperseded: boolean,
  asOf?: Date
): boolean {
  if (isSuperseded) return false;
  const now = (asOf ?? new Date()).getTime();
  if (row.valid_from !== null && new Date(row.valid_from).getTime() > now) return false;
  if (row.valid_until !== null && new Date(row.valid_until).getTime() <= now) return false;
  return true;
}

async function supersededIds(tx: Tx, table: 'assertions' | 'observations', ids: string[]) {
  if (ids.length === 0) return new Set<string>();
  const { rows } = await tx.query(
    `SELECT supersedes_id FROM ${table} WHERE supersedes_id = ANY($1::uuid[])`,
    [ids]
  );
  return new Set<string>(rows.map((row) => row.supersedes_id));
}

export async function resolveConflictGroup(
  tx: Tx,
  caseId: string,
  conflictGroupId: string,
  asOf?: Date
): Promise<ConflictGroupResolution> {
  const { rows } = await tx.query(
    `SELECT id, 'ASSERTION'::text AS ref_type FROM assertions
       WHERE case_id = $1 AND conflict_group_id = $2
     UNION ALL
     SELECT id, 'OBSERVATION'::text AS ref_type FROM observations
       WHERE case_id = $1 AND conflict_group_id = $2`,
    [caseId, conflictGroupId.toLowerCase()]
  );
  const refs = canonicalEvidenceRefs(
    rows.map((row) => ({
      type: row.ref_type === 'ASSERTION' ? 'ASSERTION' : 'OBSERVATION',
      id: row.id,
    }))
  );
  const resolution = refs.length > 0 ? await resolveEvidenceRefs(tx, caseId, refs, asOf) : null;
  return {
    refs,
    members: resolution
      ? refs
          .map((ref) => resolution.members.get(canonicalEvidenceKey(ref)))
          .filter((member): member is ResolvedEvidenceMember => member !== undefined)
      : [],
  };
}

export async function deriveAuthoritativeEvidenceSet(
  tx: Tx,
  caseId: string,
  content: Pick<ProblemFormulationContent, 'evidenceRefs' | 'conflicts'>,
  asOf?: Date
): Promise<AuthoritativeEvidenceSet> {
  const union = [...content.evidenceRefs];
  const groupIds = new Set<string>();
  for (const conflict of content.conflicts) {
    if (conflict.conflictGroupId) {
      groupIds.add(lowerId(conflict.conflictGroupId));
      continue;
    }
    const resolution = await resolveEvidenceRefs(tx, caseId, conflict.evidenceRefs ?? [], asOf);
    for (const member of resolution.members.values()) {
      if (member.conflictGroupId) groupIds.add(lowerId(member.conflictGroupId));
    }
  }
  for (const groupId of groupIds) {
    const group = await resolveConflictGroup(tx, caseId, groupId, asOf);
    union.push(...group.refs);
  }
  const refs = canonicalEvidenceRefs(union);
  const resolution = await resolveEvidenceRefs(tx, caseId, refs, asOf);
  if (resolution.missing.length > 0) {
    throw pfError(
      'PROBLEM_FORMULATION_EVIDENCE_INVALID',
      'evidence reference does not exist in this Case'
    );
  }
  return {
    refs,
    members: refs.map((ref) => resolution.members.get(canonicalEvidenceKey(ref))!),
  };
}

export async function validateFormulationContent(
  tx: Tx,
  caseId: string,
  content: ProblemFormulationContent
): Promise<AuthoritativeEvidenceSet> {
  return validateFormulationContentCore(tx, caseId, content);
}

/** Only the locked 008 C01 same-case recheck uses this target-scoped reader. */
export async function validateDigitalUseRecheckFormulationContent(
  tx: Tx,
  scope: RecheckConflictReadScope,
  content: ProblemFormulationContent
): Promise<AuthoritativeEvidenceSet> {
  return validateFormulationContentCore(tx, scope.caseId, content, scope);
}

async function validateFormulationContentCore(
  tx: Tx,
  caseId: string,
  content: ProblemFormulationContent,
  recheckScope?: RecheckConflictReadScope
): Promise<AuthoritativeEvidenceSet> {
  if (content.evidenceRefs.length < 1) {
    throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID', 'evidenceRefs is empty');
  }
  if (!content.sceneFit.trim()) {
    throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID', 'sceneFit is blank');
  }

  if (content.sceneFit === 'DIGITAL_USE' && (
    content.primaryProblem.evidenceRefs.length === 0 ||
    content.keyFactors.length === 0 ||
    content.alternativeExplanations.length === 0 ||
    content.reassessmentConditions.length === 0 ||
    content.exitConditions.length === 0
  )) {
    throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID', 'Digital Use working explanation is incomplete');
  }

  if (content.primaryProblem.evidenceRefs.length === 0) {
    throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID', 'primaryProblem.evidenceRefs is empty');
  }
  const unsupportedFactorIndex = content.keyFactors.findIndex((factor) => factor.evidenceRefs.length === 0);
  if (unsupportedFactorIndex !== -1) {
    throw pfError(
      'PROBLEM_FORMULATION_EVIDENCE_INVALID',
      `keyFactors[${unsupportedFactorIndex}].evidenceRefs is empty`
    );
  }

  const topLevelKeys = new Set(content.evidenceRefs.map(canonicalEvidenceKey));
  const nestedRefs: EvidenceRef[] = [
    ...content.primaryProblem.evidenceRefs,
    ...content.keyFactors.flatMap((factor) => factor.evidenceRefs),
  ];
  for (const ref of nestedRefs) {
    if (!topLevelKeys.has(canonicalEvidenceKey(ref))) {
      throw pfError(
        'PROBLEM_FORMULATION_EVIDENCE_INVALID',
        'nested evidence ref is not part of the top-level snapshot'
      );
    }
  }

  const authoritative = await deriveAuthoritativeEvidenceSet(tx, caseId, content);

  for (const member of authoritative.members) {
    if (!member.usable) {
      throw pfError(
        'PROBLEM_FORMULATION_EVIDENCE_INVALID',
        'evidence reference is stale or superseded'
      );
    }
    if (member.caseId !== caseId || lowerId(member.caseId) !== lowerId(caseId)) {
      throw pfError(
        'PROBLEM_FORMULATION_EVIDENCE_INVALID',
        'evidence reference belongs to another Case'
      );
    }
  }

  const memberByKey = new Map(
    authoritative.members.map((member) => [canonicalEvidenceKey(member.ref), member])
  );

  const explicitConflictKeys = new Set(content.conflicts.flatMap(
    (conflict) => (conflict.evidenceRefs ?? []).map(canonicalEvidenceKey)
  ));
  for (const ref of nestedRefs) {
    const key = canonicalEvidenceKey(ref);
    if (explicitConflictKeys.has(key)) {
      throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID', 'conflicting evidence cannot be positive support');
    }
    assertPositiveSupport(memberByKey.get(key));
  }

  for (const unknown of content.unknowns) {
    for (const ref of unknown.evidenceRefs) {
      const key = canonicalEvidenceKey(ref);
      if (!topLevelKeys.has(key)) {
        throw pfError(
          'PROBLEM_FORMULATION_EVIDENCE_INVALID',
          'UnknownItem evidence ref is outside the top-level snapshot'
        );
      }
      const member = memberByKey.get(key);
      if (!member) {
        throw pfError(
          'PROBLEM_FORMULATION_EVIDENCE_INVALID',
          'UnknownItem evidence ref does not exist in this Case'
        );
      }
      if (member.kind !== 'OBSERVATION') {
        throw pfError(
          'PROBLEM_FORMULATION_EVIDENCE_INVALID',
          'UnknownItem evidence ref must be an Observation'
        );
      }
      if (member.unknownState !== unknown.state) {
        throw pfError(
          'PROBLEM_FORMULATION_EVIDENCE_INVALID',
          'UnknownItem state does not match its Evidence state'
        );
      }
    }
  }
  for (const member of authoritative.members) {
    if (member.unknownState === null) continue;
    const covered = content.unknowns.some(
      (unknown) =>
        unknown.state === member.unknownState &&
        unknown.evidenceRefs.some(
          (ref) => canonicalEvidenceKey(ref) === canonicalEvidenceKey(member.ref)
        )
    );
    if (!covered) {
      throw pfError(
        'PROBLEM_FORMULATION_EVIDENCE_INVALID',
        `unknown state ${member.unknownState} is not represented by its Evidence ref`
      );
    }
  }

  await validateFormulationConflictsCore(tx, caseId, content, authoritative, undefined, undefined, recheckScope);
  return authoritative;
}

export async function validateFormulationConflicts(
  tx: Tx,
  caseId: string,
  content: ProblemFormulationContent,
  authoritative: AuthoritativeEvidenceSet,
  confirmedSourceOwner?: string,
  asOf?: Date
): Promise<void> {
  return validateFormulationConflictsCore(tx, caseId, content, authoritative, confirmedSourceOwner, asOf);
}

async function validateFormulationConflictsCore(
  tx: Tx,
  caseId: string,
  content: ProblemFormulationContent,
  authoritative: AuthoritativeEvidenceSet,
  confirmedSourceOwner?: string,
  asOf?: Date,
  recheckScope?: RecheckConflictReadScope
): Promise<void> {
  const positiveSupport = [
    ...(content.primaryProblem.evidenceRefs ?? []),
    ...content.keyFactors.flatMap((factor) => factor.evidenceRefs),
  ];
  const coveredConflictGroups = new Set<string>();
  const { reportConflicts, groupIds } = await conflictingDigitalUseReportSets(
    tx, caseId, content, authoritative, positiveSupport, confirmedSourceOwner, recheckScope
  );
  for (const conflict of content.conflicts) {
    await validateConflictItem(tx, caseId, conflict, authoritative, reportConflicts, asOf);
    if (conflict.conflictGroupId) {
      coveredConflictGroups.add(lowerId(conflict.conflictGroupId));
      continue;
    }
    for (const ref of canonicalEvidenceRefs(conflict.evidenceRefs ?? [])) {
      const member = authoritative.members.find(
        (item) => canonicalEvidenceKey(item.ref) === canonicalEvidenceKey(ref)
      );
      if (member?.conflictGroupId) {
        coveredConflictGroups.add(lowerId(member.conflictGroupId));
      }
    }
  }
  if (reportConflicts.size > 0 || [...groupIds].some((id) => !coveredConflictGroups.has(id))) {
    throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID', 'contradictory reports must be represented in conflicts');
  }
  for (const member of authoritative.members) {
    if (member.conflictGroupId !== null && !coveredConflictGroups.has(lowerId(member.conflictGroupId))) {
      throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID', 'conflict-bearing Evidence must be represented in conflicts');
    }
  }
}

function assertPositiveSupport(member: ResolvedEvidenceMember | undefined): void {
  if (!member) {
    throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID', 'missing supporting evidence');
  }
  if (member.unknownState !== null) {
    throw pfError(
      'PROBLEM_FORMULATION_EVIDENCE_INVALID',
      'unknown evidence cannot be positive support'
    );
  }
  if (member.conflictGroupId !== null) {
    throw pfError(
      'PROBLEM_FORMULATION_EVIDENCE_INVALID',
      'conflict-bearing evidence cannot be positive support'
    );
  }
  if (member.confirmationStatus === 'DISPUTED') {
    throw pfError(
      'PROBLEM_FORMULATION_EVIDENCE_INVALID',
      'DISPUTED evidence cannot be positive support'
    );
  }
}

/** The bounded Slice 12 fields whose conflicting reports can be kept as refs. */
export function digitalUseComparableReport(code: string, value: unknown): number | string | boolean | undefined {
  if (!value || typeof value !== 'object' || !('state' in value) || value.state !== 'KNOWN') {
    return undefined;
  }
  switch (code) {
    case 'a1001.impact.sleep':
    case 'a1001.impact.study_or_necessary_affairs':
    case 'a1001.impact.real_world_activity_displacement':
      return 'impacted' in value && typeof value.impacted === 'boolean' ? value.impacted : undefined;
    case 'a1001.duration.historical_band_auxiliary':
      return 'band' in value && typeof value.band === 'string' && ['A', 'B', 'C', 'D'].includes(value.band)
        ? value.band
        : undefined;
    case 'a1001.duration.learning_research_homework':
    case 'a1001.duration.necessary_contact':
    case 'a1001.duration.entertainment_gaming_video_social_non_learning':
    case 'a1001.duration.total_auxiliary':
      return 'minutesPerDay' in value && typeof value.minutesPerDay === 'number' &&
        value.minutesPerDay >= 0 && value.minutesPerDay <= 1440
        ? value.minutesPerDay
        : undefined;
    default:
      return undefined;
  }
}

function isDigitalUseDirectImpact(code: string): boolean {
  return code === 'a1001.impact.sleep' ||
    code === 'a1001.impact.study_or_necessary_affairs' ||
    code === 'a1001.impact.real_world_activity_displacement';
}

async function conflictingDigitalUseReportSets(
  tx: Tx,
  caseId: string,
  content: ProblemFormulationContent,
  authoritative: AuthoritativeEvidenceSet,
  positiveSupport: readonly EvidenceRef[],
  confirmedSourceOwner?: string,
  recheckScope?: RecheckConflictReadScope
): Promise<{ reportConflicts: Map<string, Set<string>>; groupIds: Set<string> }> {
  const reportConflicts = new Map<string, Set<string>>();
  const groupIds = new Set<string>();
  const target = await readDigitalUseAssessmentTarget(tx, caseId);
  if (recheckScope && (recheckScope.caseId !== caseId || target !== recheckScope.targetPersonId)) {
    throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID', 'formulation source is unavailable for this purpose');
  }
  if (target === null && !authoritative.refs.some(({ type }) => type === 'ASSERTION')) {
    return { reportConflicts, groupIds };
  }
  const snapshot = new Set(authoritative.refs.map(canonicalEvidenceKey));
  const support = new Set(positiveSupport.map(canonicalEvidenceKey));
  const reportRows = recheckScope
    ? await readDigitalUseRecheckConflictReports(tx, recheckScope)
    : await listCurrentSceneEvidenceStatements(tx, caseId, 'DUA:v1:a1001.');
  const fields = new Map<string, {
    code: string;
    reports: { ref: EvidenceRef; payload: string; groupId: string | null; disputed: boolean }[];
  }>();
  for (const row of reportRows) {
    if (row.subject_person_id === null || (target !== null && row.subject_person_id !== target)) continue;
    const [, code, payload] = /^DUA:v1:([^:]+):(.*)$/s.exec(row.content) ?? [];
    if (code === undefined || payload === undefined) continue;
    const field = `${row.subject_person_id}:${code}`;
    const entry = fields.get(field) ?? { code, reports: [] };
    entry.reports.push({
      ref: { type: 'ASSERTION', id: row.id },
      payload,
      groupId: row.conflict_group_id,
      disputed: row.confirmation_status === 'DISPUTED',
    });
    fields.set(field, entry);
  }
  const relevantFields = [...fields].filter(([, { code, reports }]) =>
    (isDigitalUseDirectImpact(code) || code.startsWith('a1001.duration.')) &&
    (target !== null || reports.some(({ ref }) => snapshot.has(canonicalEvidenceKey(ref))))
  );
  const accessible = new Set((await listFormulationAccessibleEvidenceRefs(
    tx, caseId, relevantFields.flatMap(([, { reports }]) => reports.map(({ ref }) => ref)), confirmedSourceOwner
  )).map(canonicalEvidenceKey));
  let unresolvedDirectImpact = false;
  let independentDirectSupport = false;

  for (const [field, { code, reports }] of relevantFields) {
    const direct = isDigitalUseDirectImpact(code);
    const relevantRefs = reports.map(({ ref }) => canonicalEvidenceKey(ref));
    if (relevantRefs.some((key) => !accessible.has(key))) {
      if (relevantRefs.some((key) => snapshot.has(key))) {
        throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID', 'formulation source is unavailable for this purpose');
      }
      if (direct) unresolvedDirectImpact = true;
      continue;
    }

    const comparable = reports.flatMap((report) => {
      try {
        const value = digitalUseComparableReport(code, JSON.parse(report.payload));
        return value === undefined ? [] : [{ ...report, value }];
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        return [];
      }
    });
    const ungrouped = comparable.filter(({ groupId }) => groupId === null);
    const groupConflict = reports.some(({ groupId, disputed }) => groupId !== null || disputed);
    const contradictory = new Set(ungrouped.map(({ value }) => value)).size > 1;
    if (groupConflict || contradictory) {
      if (direct) unresolvedDirectImpact = true;
      if (relevantRefs.some((key) => support.has(key))) {
        throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID', 'conflicting evidence cannot be positive support');
      }
      if (contradictory) {
        reportConflicts.set(field, new Set(ungrouped.map(({ ref }) => canonicalEvidenceKey(ref))));
      }
      for (const report of reports) {
        if (report.groupId) groupIds.add(lowerId(report.groupId));
        if (report.disputed && !report.groupId && !contradictory) {
          throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID', 'unresolved evidence cannot support this formulation');
        }
      }
    } else if (direct && comparable.some(({ ref, value }) => value === true && support.has(canonicalEvidenceKey(ref)))) {
      independentDirectSupport = true;
    }
  }
  if (target !== null && content.sceneFit === 'DIGITAL_USE' && unresolvedDirectImpact && !independentDirectSupport) {
    throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID', 'current evidence does not support the working explanation');
  }
  return { reportConflicts, groupIds };
}

async function validateConflictItem(
  tx: Tx,
  caseId: string,
  conflict: ConflictItem,
  authoritative: AuthoritativeEvidenceSet,
  uncoveredReports: Map<string, Set<string>>,
  asOf?: Date
): Promise<void> {
  const explicit = canonicalEvidenceRefs(conflict.evidenceRefs ?? []);
  if (conflict.conflictGroupId) {
    const group = await resolveConflictGroup(tx, caseId, conflict.conflictGroupId, asOf);
    if (group.refs.length < 2) {
      throw pfError(
        'PROBLEM_FORMULATION_EVIDENCE_INVALID',
        'conflict group does not resolve to two distinct sides'
      );
    }
    const groupKeys = new Set(group.refs.map(canonicalEvidenceKey));
    for (const ref of explicit) {
      if (!groupKeys.has(canonicalEvidenceKey(ref))) {
        throw pfError(
          'PROBLEM_FORMULATION_EVIDENCE_INVALID',
          'explicit conflict ref is not part of the server-resolved group'
        );
      }
    }
    for (const ref of group.refs) {
      if (!authoritative.refs.some((item) => canonicalEvidenceKey(item) === canonicalEvidenceKey(ref))) {
        throw pfError(
          'PROBLEM_FORMULATION_EVIDENCE_INVALID',
          'conflict group side is missing from the authoritative evidence set'
        );
      }
    }
    return;
  }

  if (explicit.length < 2) {
    throw pfError(
      'PROBLEM_FORMULATION_EVIDENCE_INVALID',
      'explicit conflict requires at least two distinct refs'
    );
  }
  const snapshot = new Set(authoritative.refs.map(canonicalEvidenceKey));
  if (explicit.some((ref) => !snapshot.has(canonicalEvidenceKey(ref)))) {
    throw pfError('PROBLEM_FORMULATION_EVIDENCE_INVALID', 'explicit conflict ref is outside the evidence snapshot');
  }
  for (const [field, refs] of uncoveredReports) {
    if (refs.size === explicit.length && explicit.every((ref) => refs.has(canonicalEvidenceKey(ref)))) {
      uncoveredReports.delete(field);
      return;
    }
  }
  const groups = new Set<string>();
  for (const ref of explicit) {
    const member = authoritative.members.find(
      (item) => canonicalEvidenceKey(item.ref) === canonicalEvidenceKey(ref)
    );
    if (!member || !member.conflictGroupId) {
      throw pfError(
        'PROBLEM_FORMULATION_EVIDENCE_INVALID',
        'explicit conflict refs are not a server-proven conflict pair'
      );
    }
    groups.add(member.conflictGroupId);
  }
  if (groups.size !== 1) {
    throw pfError(
      'PROBLEM_FORMULATION_EVIDENCE_INVALID',
      'explicit conflict refs do not share one conflict group'
    );
  }
  const groupId = [...groups][0];
  if (!groupId) {
    throw pfError(
      'PROBLEM_FORMULATION_EVIDENCE_INVALID',
      'explicit conflict refs do not share one conflict group'
    );
  }
  const group = await resolveConflictGroup(tx, caseId, groupId, asOf);
  if (group.refs.length < 2) {
    throw pfError(
      'PROBLEM_FORMULATION_EVIDENCE_INVALID',
      'conflict group does not resolve to two distinct sides'
    );
  }
}

export function deriveProcessingPersonIds(input: {
  actorPersonId: string;
  caseCreatorPersonId: string;
  activeParticipantPersonIds: readonly string[];
  authoritativeMembers: readonly ResolvedEvidenceMember[];
}): string[] {
  const ids = new Set<string>();
  ids.add(input.actorPersonId);
  ids.add(input.caseCreatorPersonId);
  for (const personId of input.activeParticipantPersonIds) ids.add(personId);
  for (const member of input.authoritativeMembers) {
    for (const personId of member.personIds) ids.add(personId);
  }
  return [...ids].filter((id) => typeof id === 'string' && id.length > 0).sort();
}

export function deriveMandatoryDependencyRefs(input: {
  authoritativeRefs: readonly EvidenceRef[];
  under14Consents: readonly { id: string; version: number }[];
}): DependencyRef[] {
  const deps: DependencyRef[] = input.authoritativeRefs.map((evidence) => ({
    type: 'EVIDENCE',
    evidence,
  }));
  for (const consent of input.under14Consents) {
    deps.push({ type: 'CONSENT', id: consent.id, version: consent.version });
  }
  return canonicalDependencies(deps);
}

/**
 * S8-FINAL-03: Confirm must revalidate every stored dependency that current
 * main can authoritatively resolve, not only the server-mandatory subset.
 *
 * EVIDENCE is always resolvable: the referenced row must still exist in the
 * same Case, must not be superseded, and must be inside its raw validity
 * window. Caller-supplied extra Evidence dependencies therefore cannot expire
 * silently between Present and Confirm.
 *
 * POLICY / PACKAGE / CONTENT_VERSION have no authoritative current-main
 * registry in the pinned base; they are preserved and never falsely reported
 * as verified. CONSENT is validated by the application service through the
 * existing compliance truth (`getConsentRecordForGate`).
 */
export async function revalidateStoredEvidenceDependencies(
  tx: Tx,
  caseId: string,
  dependencyRefs: readonly DependencyRef[],
  asOf?: Date
): Promise<void> {
  const evidenceRefs: EvidenceRef[] = [];
  for (const dep of dependencyRefs) {
    if (dep.type === 'EVIDENCE') evidenceRefs.push(dep.evidence);
  }
  if (evidenceRefs.length === 0) return;

  const canonical = canonicalEvidenceRefs(evidenceRefs);
  const resolution = await resolveEvidenceRefs(tx, caseId, canonical, asOf);
  if (resolution.missing.length > 0) {
    throw pfError(
      'PROBLEM_FORMULATION_DEPENDENCY_INVALID',
      'stored Evidence dependency no longer exists in this Case'
    );
  }
  for (const ref of canonical) {
    const member = resolution.members.get(canonicalEvidenceKey(ref));
    if (
      !member ||
      !member.usable ||
      lowerId(member.caseId) !== lowerId(caseId)
    ) {
      throw pfError(
        'PROBLEM_FORMULATION_DEPENDENCY_INVALID',
        'stored Evidence dependency is no longer current-valid'
      );
    }
  }
}

async function resolveEvidenceSuccessorRefs(
  tx: Tx,
  caseId: string,
  ref: EvidenceRef
): Promise<EvidenceRef[]> {
  if (ref.type === 'DIALOGUE_MESSAGE') return [];

  const table = ref.type === 'ASSERTION' ? 'assertions' : 'observations';
  const { rows } = await tx.query<{ id: string }>(
    `WITH RECURSIVE successors AS (
       SELECT id
         FROM ${table}
        WHERE case_id = $1
          AND supersedes_id = $2::uuid
       UNION ALL
       SELECT child.id
         FROM ${table} child
         JOIN successors parent ON child.supersedes_id = parent.id
        WHERE child.case_id = $1
     )
     SELECT id FROM successors`,
    [caseId, lowerId(ref.id)]
  );

  return canonicalEvidenceRefs(
    rows.map((row) => ({ type: ref.type, id: row.id }))
  );
}

/**
 * Review coverage stays inside the existing Evidence/currentness owner.
 * Only stored EVIDENCE dependencies that are no longer current-valid require
 * replacement coverage. Coverage is proven exclusively by the persisted
 * supersedes lineage; same-Case/currentness alone is insufficient.
 */
export async function assertReviewEvidenceCoversAffectedDependencies(
  tx: Tx,
  caseId: string,
  dependencyRefs: readonly DependencyRef[],
  reviewEvidenceRefs: readonly EvidenceRef[],
  asOf?: Date
): Promise<void> {
  const storedEvidenceRefs = canonicalEvidenceRefs(
    dependencyRefs
      .filter((dep): dep is Extract<DependencyRef, { type: 'EVIDENCE' }> => dep.type === 'EVIDENCE')
      .map((dep) => dep.evidence)
  );
  if (storedEvidenceRefs.length === 0) return;

  const storedResolution = await resolveEvidenceRefs(tx, caseId, storedEvidenceRefs, asOf);
  if (storedResolution.missing.length > 0) {
    throw pfError(
      'PROBLEM_FORMULATION_EVIDENCE_INVALID',
      'stored Evidence dependency can no longer be resolved for review'
    );
  }

  const reviewKeys = new Set(
    canonicalEvidenceRefs(reviewEvidenceRefs).map(canonicalEvidenceKey)
  );

  for (const storedRef of storedEvidenceRefs) {
    const storedMember = storedResolution.members.get(canonicalEvidenceKey(storedRef));
    if (
      !storedMember ||
      lowerId(storedMember.caseId) !== lowerId(caseId)
    ) {
      throw pfError(
        'PROBLEM_FORMULATION_EVIDENCE_INVALID',
        'stored Evidence dependency does not belong to this Case'
      );
    }
    if (storedMember.usable) continue;

    const successors = await resolveEvidenceSuccessorRefs(tx, caseId, storedRef);
    const covered = successors.some((successor) =>
      reviewKeys.has(canonicalEvidenceKey(successor))
    );
    if (!covered) {
      throw pfError(
        'PROBLEM_FORMULATION_EVIDENCE_INVALID',
        'review Evidence does not cover an affected stored Evidence dependency'
      );
    }
  }
}

export async function resolveActiveCaseParticipantPersonIds(
  tx: Tx,
  caseId: string
): Promise<string[]> {
  const { rows } = await tx.query(
    `SELECT DISTINCT person_id FROM case_participants
     WHERE case_id = $1 AND state = 'ACTIVE'
     ORDER BY person_id`,
    [caseId]
  );
  return rows.map((row) => row.person_id);
}

export async function hasTraceableProblemStatement(
  tx: Tx,
  caseId: string
): Promise<boolean> {
  return (await resolveTraceableStatement(tx, caseId)) !== null;
}

export async function resolveTraceableStatement(
  tx: Tx,
  caseId: string
): Promise<EvidenceRef | null> {
  const message = await tx.query(
    `SELECT id FROM dialogue_messages
     WHERE case_id = $1 AND source_person_id = app_person_id()
                        AND actor_account_id = app_account_id()
     ORDER BY recorded_at DESC, id DESC LIMIT 1`,
    [caseId]
  );
  if (message.rows[0]) {
    return { type: 'DIALOGUE_MESSAGE', id: message.rows[0].id };
  }
  const assertion = await tx.query(
    `WITH accessor AS (SELECT app_person_id() AS person_id, app_account_id() AS account_id)
     SELECT e.id FROM assertions e CROSS JOIN accessor
      WHERE e.case_id = $1 AND e.kind = 'STATEMENT' AND e.confirmation_status <> 'DISPUTED'
        AND e.conflict_group_id IS NULL AND ${evidenceSourcePredicate('ASSERTION')}
        AND (e.valid_from IS NULL OR e.valid_from <= now())
        AND (e.valid_until IS NULL OR e.valid_until > now())
        AND NOT EXISTS (SELECT 1 FROM assertions successor WHERE successor.supersedes_id = e.id)
     ORDER BY e.recorded_at DESC, e.id DESC
     LIMIT 1`,
    [caseId]
  );
  if (assertion.rows[0]) return { type: 'ASSERTION', id: assertion.rows[0].id };
  return null;
}

const ROW_COLUMNS = `id, family_id, case_id, version, status, review_state,
  primary_problem, key_factors, evidence_refs, unknowns, conflicts, scene_fit,
  alternative_explanations, reassessment_conditions, exit_conditions,
  user_response, confirmed_by_person_id, confirmed_at, dependency_refs,
  supersedes_version, created_at, updated_at`;

export async function getCurrentProblemFormulation(
  tx: Tx,
  caseId: string
): Promise<ProblemFormulationRow | null> {
  const { rows } = await tx.query<ProblemFormulationRow>(
    `SELECT ${ROW_COLUMNS} FROM problem_formulations
     WHERE case_id = $1 AND status <> 'SUPERSEDED'
     ORDER BY version DESC`,
    [caseId]
  );
  if (rows.length > 1) throw new Error('PROBLEM_FORMULATION_MULTIPLE_CURRENT');
  return rows[0] ?? null;
}

export async function lockCurrentProblemFormulation(
  tx: Tx,
  caseId: string
): Promise<ProblemFormulationRow | null> {
  const { rows } = await tx.query<ProblemFormulationRow>(
    `SELECT ${ROW_COLUMNS} FROM problem_formulations
     WHERE case_id = $1 AND status <> 'SUPERSEDED'
     ORDER BY version DESC
     LIMIT 1
     FOR UPDATE`,
    [caseId]
  );
  return rows[0] ?? null;
}

export async function getProblemFormulationByVersion(
  tx: Tx,
  caseId: string,
  version: number
): Promise<ProblemFormulationRow | null> {
  const { rows } = await tx.query<ProblemFormulationRow>(
    `SELECT ${ROW_COLUMNS} FROM problem_formulations
     WHERE case_id = $1 AND version = $2`,
    [caseId, version]
  );
  return rows[0] ?? null;
}

export async function lockProblemFormulationByIdAndVersion(
  tx: Tx,
  caseId: string,
  formulationId: string,
  version: number
): Promise<ProblemFormulationRow | null> {
  const { rows } = await tx.query<ProblemFormulationRow>(
    `SELECT ${ROW_COLUMNS} FROM problem_formulations
     WHERE case_id = $1 AND id = $2 AND version = $3
     FOR SHARE`,
    [caseId, formulationId, version]
  );
  return rows[0] ?? null;
}


async function markProblemFormulationsForDependencyReview(
  tx: Tx,
  input: {
    familyId: string | null;
    caseId: string | null;
    dependency: DependencyRef;
  }
): Promise<number> {
  if (input.familyId === null && input.caseId === null) {
    throw new Error('PROBLEM_FORMULATION_REVIEW_SCOPE_REQUIRED');
  }
  // CONSENT refs use the same canonical matcher as Goal / Contract
  // propagation (app.consent_dependency_matches): UUID identity is compared as
  // a UUID, never as case-sensitive text, and the optional version is exact.
  // Plain jsonb containment would treat an unversioned propagated ref as a
  // subset of every version-pinned stored ref. The CASE guard keeps a
  // malformed stored id from reaching the uuid cast.
  const result = await tx.query(
    `UPDATE problem_formulations
        SET review_state = 'NEEDS_REVIEW',
            updated_at = now()
      WHERE ($1::uuid IS NULL OR family_id = $1)
        AND ($2::uuid IS NULL OR case_id = $2)
        AND status <> 'SUPERSEDED'
        AND review_state = 'CURRENT'
        AND CASE WHEN $4::boolean THEN EXISTS (
              SELECT 1
                FROM jsonb_array_elements(dependency_refs) AS stored(dep)
               WHERE CASE
                       WHEN stored.dep->>'type' = 'CONSENT'
                        AND stored.dep->>'id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                       THEN app.consent_dependency_matches(stored.dep, $5::jsonb)
                       ELSE false
                     END
            )
            ELSE dependency_refs @> $3::jsonb
            END`,
    [
      input.familyId,
      input.caseId,
      JSON.stringify([input.dependency]),
      input.dependency.type === 'CONSENT',
      JSON.stringify(input.dependency),
    ]
  );
  return result.rowCount ?? 0;
}

export async function propagateDownstreamDependencyReview(
  tx: Tx,
  input: {
    familyId: string | null;
    caseId: string | null;
    dependency: DependencyRef;
  }
): Promise<{ goalsAffected: number; contractsAffected: number }> {
  if (input.familyId === null && input.caseId === null) {
    throw new Error('PROPAGATE_DEPENDENCY_REVIEW_SCOPE_REQUIRED');
  }
  const { rows } = await tx.query<{ propagate_downstream_dependency_review: { goalsAffected: number; contractsAffected: number } }>(
    `SELECT app.propagate_downstream_dependency_review($1, $2, $3::jsonb)`,
    [input.familyId, input.caseId, JSON.stringify(input.dependency)]
  );
  return rows[0]?.propagate_downstream_dependency_review ?? { goalsAffected: 0, contractsAffected: 0 };
}

/**
 * AUTH-006 foundation primitive: an authoritative Evidence correction marks
 * only currently reachable Problem Formulations that actually depend on the
 * superseded Evidence. Lifecycle is intentionally untouched.
 * Downstream Goal and Phone Contract review_state are also propagated to NEEDS_REVIEW.
 */
export async function markProblemFormulationsForEvidenceReview(
  tx: Tx,
  input: { caseId: string; evidence: EvidenceRef }
): Promise<number> {
  const dependency: DependencyRef = {
    type: 'EVIDENCE',
    evidence: {
      type: input.evidence.type,
      id: input.evidence.id.toLowerCase(),
    },
  };
  const count = await markProblemFormulationsForDependencyReview(tx, {
    familyId: null,
    caseId: input.caseId,
    dependency,
  });
  await propagateDownstreamDependencyReview(tx, {
    familyId: null,
    caseId: input.caseId,
    dependency,
  });
  return count;
}

/**
 * AUTH-006 current-runtime Consent propagation seam (N-05).
 *
 * A stored Consent dependency is either version-pinned
 * (`{type, id, version}`) or an identity dependency on the Consent's current
 * authority (`{type, id}`). Revoking version N therefore invalidates:
 *   1. refs pinned to exactly `{id, version: N}`; and
 *   2. unversioned refs on the same Consent identity.
 *
 * The matcher (`app.consent_dependency_matches`) is exact per propagated
 * shape: a versioned propagation matches only the same pinned version, and an
 * unversioned propagation matches only unversioned stored refs. Emitting both
 * shapes covers (1) and (2) while a ref pinned to another version stays
 * untouched. Formulations, Goals and Contracts all go through both shapes.
 */
export async function markProblemFormulationsForConsentReview(
  tx: Tx,
  input: { familyId: string; consentId: string; version?: number }
): Promise<number> {
  const id = input.consentId.toLowerCase();
  const dependencies: DependencyRef[] =
    input.version === undefined
      ? [{ type: 'CONSENT', id }]
      : [
          { type: 'CONSENT', id, version: input.version },
          { type: 'CONSENT', id },
        ];
  let count = 0;
  for (const dependency of dependencies) {
    // Rows already moved to NEEDS_REVIEW by the first shape are no longer
    // CURRENT, so nothing is counted or audited twice.
    count += await markProblemFormulationsForDependencyReview(tx, {
      familyId: input.familyId,
      caseId: null,
      dependency,
    });
    await propagateDownstreamDependencyReview(tx, {
      familyId: input.familyId,
      caseId: null,
      dependency,
    });
  }
  return count;
}

export interface InsertProblemFormulationInput {
  familyId: string;
  caseId: string;
  version: number;
  content: ProblemFormulationContent;
  userResponse: UserResponse | null;
  supersedesVersion: number | null;
}

export async function insertProblemFormulationVersion(
  tx: Tx,
  input: InsertProblemFormulationInput
): Promise<ProblemFormulationRow> {
  const { rows } = await tx.query<ProblemFormulationRow>(
    `INSERT INTO problem_formulations
       (family_id, case_id, version, status,
        primary_problem, key_factors, evidence_refs, unknowns, conflicts, scene_fit,
        alternative_explanations, reassessment_conditions, exit_conditions,
        user_response, dependency_refs, supersedes_version)
     VALUES ($1, $2, $3, 'PRESENTED',
             $4::jsonb, $5::jsonb, $6::jsonb, $7::jsonb, $8::jsonb, $9,
             $10::jsonb, $11::jsonb, $12::jsonb,
             $13::jsonb, $14::jsonb, $15)
     RETURNING ${ROW_COLUMNS}`,
    [
      input.familyId,
      input.caseId,
      input.version,
      JSON.stringify(input.content.primaryProblem),
      JSON.stringify(input.content.keyFactors),
      JSON.stringify(input.content.evidenceRefs),
      JSON.stringify(input.content.unknowns),
      JSON.stringify(input.content.conflicts),
      input.content.sceneFit,
      JSON.stringify(input.content.alternativeExplanations),
      JSON.stringify(input.content.reassessmentConditions),
      JSON.stringify(input.content.exitConditions),
      input.userResponse === null ? null : JSON.stringify(input.userResponse),
      JSON.stringify(input.content.dependencyRefs),
      input.supersedesVersion,
    ]
  );
  const row = rows[0];
  if (!row) throw new Error('PROBLEM_FORMULATION_INSERT_RETURNED_NO_ROW');
  return row;
}

export async function markCurrentFormulationSuperseded(
  tx: Tx,
  input: { id: string; caseId: string; expectedStatus: ProblemFormulationStatus }
): Promise<ProblemFormulationRow> {
  const { rows } = await tx.query<ProblemFormulationRow>(
    `UPDATE problem_formulations
        SET status = 'SUPERSEDED', updated_at = now()
      WHERE id = $1 AND case_id = $2 AND status = $3
      RETURNING ${ROW_COLUMNS}`,
    [input.id, input.caseId, input.expectedStatus]
  );
  const row = rows[0];
  if (!row) throw pfError('PROBLEM_FORMULATION_STATE_CONFLICT');
  return row;
}

export async function transitionProblemFormulationStatus(
  tx: Tx,
  input: {
    id: string;
    caseId: string;
    expectedStatus: ProblemFormulationStatus;
    nextStatus: ProblemFormulationStatus;
    userResponse: UserResponse;
    confirmedByPersonId: string | null;
    confirmedAt: Date | null;
  }
): Promise<ProblemFormulationRow> {
  const { rows } = await tx.query<ProblemFormulationRow>(
    `UPDATE problem_formulations
        SET status = $4,
            user_response = $5::jsonb,
            confirmed_by_person_id = $6,
            confirmed_at = $7,
            updated_at = now()
      WHERE id = $1 AND case_id = $2 AND status = $3
      RETURNING ${ROW_COLUMNS}`,
    [
      input.id,
      input.caseId,
      input.expectedStatus,
      input.nextStatus,
      JSON.stringify(input.userResponse),
      input.confirmedByPersonId,
      input.confirmedAt,
    ]
  );
  const row = rows[0];
  if (!row) throw pfError('PROBLEM_FORMULATION_STATE_CONFLICT');
  return row;
}

export async function advanceCasePhaseAndVersion(
  tx: Tx,
  input: {
    caseId: string;
    expectedVersion: number;
    fromPhase: CasePhaseValue;
    toPhase: CasePhaseValue;
  }
): Promise<CaseRow> {
  assertCaseVersionIncrementable(input.expectedVersion);
  const { rows } = await tx.query<CaseRow>(
    `UPDATE cases
        SET phase = $3, version = version + 1, updated_at = now()
      WHERE id = $1 AND version = $2 AND phase = $4
      RETURNING id, family_id, created_by_person_id, status, phase,
                is_primary, version, created_at, updated_at`,
    [input.caseId, input.expectedVersion, input.toPhase, input.fromPhase]
  );
  const row = rows[0];
  if (!row) throw pfError('STALE_CASE_VERSION');
  return row;
}

export async function bumpCaseVersionWithoutPhaseChange(
  tx: Tx,
  input: { caseId: string; expectedVersion: number }
): Promise<CaseRow> {
  assertCaseVersionIncrementable(input.expectedVersion);
  const { rows } = await tx.query<CaseRow>(
    `UPDATE cases
        SET version = version + 1, updated_at = now()
      WHERE id = $1 AND version = $2
      RETURNING id, family_id, created_by_person_id, status, phase,
                is_primary, version, created_at, updated_at`,
    [input.caseId, input.expectedVersion]
  );
  const row = rows[0];
  if (!row) throw pfError('STALE_CASE_VERSION');
  return row;
}

export async function lockCaseForProblemFormulation(
  tx: Tx,
  caseId: string
): Promise<CaseRow | null> {
  return getCaseForUpdate(tx, caseId);
}

export async function insertProblemFormulationCaseEvent(
  tx: Tx,
  input: {
    familyId: string;
    caseId: string;
    actorAccountId: string;
    eventType:
      | 'CASE_ASSESSMENT_STARTED'
      | 'CASE_PROBLEM_FORMULATION_PRESENTED'
      | 'CASE_PROBLEM_FORMULATION_CONFIRMED'
      | 'CASE_PROBLEM_FORMULATION_DISPUTED'
      | 'CASE_PROBLEM_FORMULATION_CORRECTED'
      | 'CASE_REASSESSMENT_STARTED';
    metadata: Record<string, unknown>;
  }
): Promise<void> {
  await tx.query(
    `INSERT INTO case_events (family_id, case_id, actor_account_id, event_type, metadata)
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

/** Case versions, not wall clocks or today's row, order the closure history.
 * Return true uncertainty rather than choosing between equal last events. */
export async function readLastFormulationCreationAtClosure(tx: Tx, familyId: string, caseId: string, closureVersion: number) {
  const { rows } = await tx.query<{case_version:number; formulation_version:number; event_type:string; actor_account_id:string}>(`
    SELECT (metadata->>'version')::integer AS case_version,
      (CASE WHEN event_type='CASE_PROBLEM_FORMULATION_PRESENTED' THEN metadata->>'formulationVersion'
            ELSE metadata->>'toFormulationVersion' END)::integer AS formulation_version,
      event_type, actor_account_id
    FROM case_events WHERE family_id=$1 AND case_id=$2
      AND event_type IN ('CASE_PROBLEM_FORMULATION_PRESENTED','CASE_PROBLEM_FORMULATION_CORRECTED')
      AND (metadata->>'version')::integer < $3
    ORDER BY (metadata->>'version')::integer DESC LIMIT 2`, [familyId,caseId,closureVersion]);
  const last=rows[0];
  return last && last.case_version !== rows[1]?.case_version ? last : null;
}

/** Read only the binding (never other audit payload). Count conflicting actor,
 * producer or version rows too: an ambiguous source can never authorise text. */
export async function readUniquePrimaryOrigin(tx:Tx, familyId:string, resourceId:string) {
  const {rows}=await tx.query<{actor_account_id:string; event_type:string; case_version:number; binding:unknown}>(`
    SELECT actor_account_id,event_type,(metadata->>'version')::integer AS case_version,
           metadata->'primaryDisclosure' AS binding FROM business_audit_events
    WHERE family_id=$1 AND resource_type='PROBLEM_FORMULATION' AND resource_id=$2
      AND event_type IN ('CASE_PROBLEM_FORMULATION_PRESENTED','CASE_PROBLEM_FORMULATION_CORRECTED',
                         'CASE_PROBLEM_FORMULATION_MATERIAL_CHANGE_RESOLVED') LIMIT 2`,
    [familyId,resourceId]);
  return rows.length===1 ? rows[0]! : null;
}


export type DigitalUseRecheckOrigin = 'INITIAL' | 'AUTOMATIC_RECHECK' | 'MANUAL_OR_UNCERTAIN';

/**
 * C01-R4: scope the immutable creation/dispute origin to the exact
 * formulation in the already-locked, ordinary Family/Case transaction.
 * This projection never publishes audit metadata or historical text. In
 * particular, it does not reuse or broaden primaryDisclosure authority.
 */
export async function readDigitalUseRecheckOrigin(tx: Tx, input: {
  familyId: string;
  caseId: string;
  formulationId: string;
  formulationVersion: number;
  supersedesVersion: number | null;
}): Promise<DigitalUseRecheckOrigin> {
  const uncertain = 'MANUAL_OR_UNCERTAIN' as const;
  const current = await getProblemFormulationByVersion(tx, input.caseId, input.formulationVersion);
  if (!current || current.id !== input.formulationId || current.family_id !== input.familyId ||
      current.case_id !== input.caseId || current.supersedes_version !== input.supersedesVersion) return uncertain;
  const {rows} = await tx.query<{
    event_type: string;
    trigger: string | null;
    decision: string | null;
    from_id: string | null;
    from_version: unknown;
    successor_id: string | null;
    successor_version: unknown;
  }>(`
    SELECT event_type, metadata->>'trigger' AS trigger,
           metadata->>'reviewDecision' AS decision,
           metadata->>'formulationId' AS from_id, metadata->'formulationVersion' AS from_version,
           metadata->>'successorId' AS successor_id, metadata->'successorVersion' AS successor_version
      FROM business_audit_events
     WHERE family_id=$1 AND resource_type='PROBLEM_FORMULATION' AND resource_id=$2
       AND event_type IN ('CASE_PROBLEM_FORMULATION_PRESENTED','CASE_PROBLEM_FORMULATION_CORRECTED',
                          'CASE_PROBLEM_FORMULATION_MATERIAL_CHANGE_RESOLVED','CASE_PROBLEM_FORMULATION_DISPUTED')
     LIMIT 2
  `, [input.familyId, current.id]);
  if (rows.length !== 1) return uncertain;
  const origin = rows[0]!;
  if (current.supersedes_version === null) {
    return current.version === 1 && origin.event_type === 'CASE_PROBLEM_FORMULATION_PRESENTED' &&
      origin.from_version === current.version ? 'INITIAL' : uncertain;
  }
  const predecessor = await getProblemFormulationByVersion(tx, input.caseId, current.supersedes_version);
  if (!predecessor || predecessor.family_id !== input.familyId || predecessor.case_id !== input.caseId ||
      predecessor.status !== 'SUPERSEDED' || current.version !== predecessor.version + 1) return uncertain;
  return origin.event_type === 'CASE_PROBLEM_FORMULATION_MATERIAL_CHANGE_RESOLVED' &&
    origin.trigger === 'DIGITAL_USE_01003_MATERIAL_RECHECK/v1' && origin.decision === 'MATERIAL_CHANGE' &&
    origin.from_id === predecessor.id && origin.from_version === predecessor.version &&
    origin.successor_id === current.id && origin.successor_version === current.version
    ? 'AUTOMATIC_RECHECK' : uncertain;
}

export async function insertProblemFormulationAudit(
  tx: Tx,
  input: {
    familyId: string;
    caseId: string;
    actorAccountId: string;
    eventType: string;
    resourceType: 'CASE' | 'PROBLEM_FORMULATION';
    resourceId: string;
    metadata: Record<string, unknown>;
  }
): Promise<void> {
  await tx.query(
    `INSERT INTO business_audit_events
       (family_id, actor_account_id, event_type, resource_type, resource_id, metadata)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [
      input.familyId,
      input.actorAccountId,
      input.eventType,
      input.resourceType,
      input.resourceId,
      JSON.stringify(input.metadata),
    ]
  );
}

export function contentOf(
  row: ProblemFormulationRow
): ProblemFormulationContent {
  return {
    primaryProblem: row.primary_problem,
    keyFactors: row.key_factors,
    evidenceRefs: row.evidence_refs,
    unknowns: row.unknowns,
    conflicts: row.conflicts,
    sceneFit: row.scene_fit,
    alternativeExplanations: row.alternative_explanations,
    reassessmentConditions: row.reassessment_conditions,
    exitConditions: row.exit_conditions,
    dependencyRefs: row.dependency_refs,
  };
}

export type ReassessmentBasis =
  | { kind: 'REASSESSMENT_CONDITION'; text: string }
  | { kind: 'ALTERNATIVE_EXPLANATION'; text: string }
  | { kind: 'CONFLICT'; topic: string }
  | { kind: 'CORRECTION'; version: number };

export function canonicalReassessmentBasis(
  basis: ReassessmentBasis
): { kind: ReassessmentBasis['kind']; value: string } {
  switch (basis.kind) {
    case 'REASSESSMENT_CONDITION':
    case 'ALTERNATIVE_EXPLANATION':
      return { kind: basis.kind, value: basis.text.trim() };
    case 'CONFLICT':
      return { kind: basis.kind, value: basis.topic.trim() };
    case 'CORRECTION':
      return { kind: basis.kind, value: String(basis.version) };
    default:
      throw pfError('REASSESSMENT_BASIS_INVALID', 'unsupported reassessment basis');
  }
}

export function reassessmentBasisFingerprint(basis: ReassessmentBasis): string {
  return hashPayload(canonicalReassessmentBasis(basis) as never);
}

export async function validateReassessmentBasis(
  tx: Tx,
  current: ProblemFormulationRow,
  basis: ReassessmentBasis
): Promise<string> {
  const canonical = canonicalReassessmentBasis(basis);
  if (canonical.kind !== 'CORRECTION' && canonical.value.length === 0) {
    throw pfError('REASSESSMENT_BASIS_INVALID', 'reassessment basis is empty');
  }
  switch (canonical.kind) {
    case 'REASSESSMENT_CONDITION':
      if (!current.reassessment_conditions.some((item) => item.text.trim() === canonical.value)) {
        throw pfError('REASSESSMENT_BASIS_INVALID', 'basis is not a current reassessment condition');
      }
      return `${canonical.kind}:${canonical.value}`;
    case 'ALTERNATIVE_EXPLANATION':
      if (!current.alternative_explanations.some((item) => item.text.trim() === canonical.value)) {
        throw pfError('REASSESSMENT_BASIS_INVALID', 'basis is not a current alternative explanation');
      }
      return `${canonical.kind}:${canonical.value}`;
    case 'CONFLICT':
      if (!current.conflicts.some((item) => item.topic.trim() === canonical.value)) {
        throw pfError('REASSESSMENT_BASIS_INVALID', 'basis is not a current conflict');
      }
      return `${canonical.kind}:${canonical.value}`;
    case 'CORRECTION': {
      const version = Number(canonical.value);
      if (!Number.isInteger(version) || version < 1) {
        throw pfError('REASSESSMENT_BASIS_INVALID', 'invalid correction version');
      }
      if (current.supersedes_version !== version) {
        throw pfError('REASSESSMENT_BASIS_INVALID', 'basis correction is not the current version chain');
      }
      const predecessor = await getProblemFormulationByVersion(tx, current.case_id, version);
      if (
        !predecessor ||
        current.user_response?.kind !== 'CORRECTION' ||
        current.supersedes_version !== version
      ) {
        throw pfError(
          'REASSESSMENT_BASIS_INVALID',
          'basis version was not produced by a correction'
        );
      }
      return `CORRECTION:${version}`;
    }
    default:
      throw pfError('REASSESSMENT_BASIS_INVALID', 'unsupported reassessment basis');
  }
}



// M1 C02: field-specific history identities and references. No public caller
// can supply these references; only the 008 creation-row owner may persist them.
export interface ManualReviewRef {
  version: number;
  id: string;
  eventId: string;
  index: number;
  digest: string;
  kind: 'RETAINED_APPEND'|'SEPARATE_REVIEW'|'REMOVED';
}
export interface ManualReviewRecord {
  mode: 'AUTOMATIC_ONLY'|'PRESERVABLE_APPEND'|'SEPARATE_REVIEW_REQUIRED';
  refs: ManualReviewRef[];
  rootId: string;
  rootVersion: number;
  neutral?:boolean;
}
export interface ManualReviewHeader {
  id: string; familyId: string; caseId: string; version: number;
  status: ProblemFormulationStatus; reviewState: ProblemFormulationReviewState;
  sceneFit: string; evidenceRefs: EvidenceRef[]; dependencyRefs: DependencyRef[];
  sourceRefs: EvidenceRef[]; conflictGroupIds:string[]; supersedesVersion:number|null;
}
export async function readManualReviewHeaders(tx:Tx, input:{familyId:string;caseId:string;version?:number}):Promise<ManualReviewHeader[]> {
  const {rows}=await tx.query<ManualReviewHeader>(`
    SELECT p.id,p.family_id AS "familyId",p.case_id AS "caseId",p.version,p.status,
      p.review_state AS "reviewState",p.scene_fit AS "sceneFit",p.evidence_refs AS "evidenceRefs",
      p.dependency_refs AS "dependencyRefs",p.supersedes_version AS "supersedesVersion",
      (p.evidence_refs || coalesce(p.primary_problem->'evidenceRefs','[]'::jsonb)
        || coalesce((SELECT jsonb_agg(r) FROM jsonb_array_elements(p.key_factors || p.unknowns || p.conflicts) k
           CROSS JOIN LATERAL jsonb_array_elements(coalesce(k->'evidenceRefs','[]'::jsonb)) r),'[]'::jsonb)
        || coalesce((SELECT jsonb_agg(d->'evidence') FROM jsonb_array_elements(p.dependency_refs) d WHERE d->>'type'='EVIDENCE'),'[]'::jsonb)) AS "sourceRefs",
      ARRAY(SELECT DISTINCT x->>'conflictGroupId' FROM jsonb_array_elements(p.conflicts) x WHERE x ? 'conflictGroupId') AS "conflictGroupIds"
    FROM problem_formulations p WHERE p.family_id=$1 AND p.case_id=$2
      AND p.family_id=app_family_id() AND app_current_purpose()='FAMILY_MANAGEMENT'
      AND ($3::integer IS NULL AND p.status<>'SUPERSEDED' OR p.version=$3)
    LIMIT 2`,[input.familyId,input.caseId,input.version??null]);
  return rows;
}

export interface ManualReviewCreation {
  eventId:string; actorAccountId:string; occurredAt:Date;
  caseVersion:number; kind:'INITIAL'|'CORRECTION'|'RECHECK'; disputed:boolean;
  record:ManualReviewRecord|null; fromStatus:string|null;
}
function isManualReviewRecord(value:unknown):value is ManualReviewRecord {
  const r=value as ManualReviewRecord|null;
  return !!r && ['AUTOMATIC_ONLY','PRESERVABLE_APPEND','SEPARATE_REVIEW_REQUIRED'].includes(r.mode)
    && typeof r.rootId==='string' && Number.isSafeInteger(r.rootVersion) && (r.neutral===undefined||r.neutral===true)
    && Array.isArray(r.refs) && r.refs.every(x=>x && typeof x.id==='string' &&
      typeof x.eventId==='string' && Number.isSafeInteger(x.version) && x.version>0 &&
      Number.isSafeInteger(x.index) && x.index>=0 && /^[0-9a-f]{64}$/.test(x.digest) &&
      ['RETAINED_APPEND','SEPARATE_REVIEW','REMOVED'].includes(x.kind));
}

/** Independently count both immutable creation histories before pairing.
 * Never select a competing audit away via an inner join/filter on actor.
 * All timestamp matching occurs in SQL at original database precision. */
export async function readManualReviewCreation(tx:Tx,h:ManualReviewHeader):Promise<ManualReviewCreation|null>{
  const {rows:events}=await tx.query<{
    id:string;actor_account_id:string;occurred_at:Date;event_type:string;case_version:number;
    from_version:number|null;from_status:string|null;to_status:string|null;
  }>(`SELECT id,actor_account_id,occurred_at,event_type,
          (metadata->>'version')::integer AS case_version,
          (metadata->>'fromFormulationVersion')::integer AS from_version,
          metadata->>'fromStatus' AS from_status,metadata->>'toStatus' AS to_status
    FROM case_events WHERE family_id=$1 AND case_id=$2
      AND ((event_type='CASE_PROBLEM_FORMULATION_PRESENTED' AND metadata->'formulationVersion'=to_jsonb($3::integer))
        OR (event_type='CASE_PROBLEM_FORMULATION_CORRECTED' AND metadata->'toFormulationVersion'=to_jsonb($3::integer))) LIMIT 2`,
    [h.familyId,h.caseId,h.version]);
  const e=events[0];
  if(events.length!==1||!e||!Number.isSafeInteger(e.case_version))return null;
  const {rows:audits}=await tx.query<{
    paired:boolean;event_type:string;trigger:string|null;decision:string|null;
    from_id:string|null;from_version:number|null;successor_id:string|null;successor_version:number|null;record:unknown;
  }>(`SELECT (actor_account_id=$3 AND occurred_at=(SELECT occurred_at FROM case_events WHERE id=$4)
       AND metadata->'version'=to_jsonb($5::integer)
       AND (CASE event_type WHEN 'CASE_PROBLEM_FORMULATION_PRESENTED' THEN metadata->'formulationVersion'=to_jsonb($6::integer)
          AND metadata->>'fromPhase'='ASSESSMENT' AND metadata->>'toPhase'='PROBLEM_FORMULATION'
         WHEN 'CASE_PROBLEM_FORMULATION_CORRECTED' THEN metadata->'fromFormulationVersion'=to_jsonb($7::integer)
          AND metadata->'toFormulationVersion'=to_jsonb($6::integer) AND metadata->>'fromStatus'=$8 AND metadata->>'toStatus'='PRESENTED'
         ELSE true END)) AS paired,
      event_type,metadata->>'trigger' AS trigger,metadata->>'reviewDecision' AS decision,
      metadata->>'formulationId' AS from_id,(metadata->>'formulationVersion')::integer AS from_version,
      metadata->>'successorId' AS successor_id,(metadata->>'successorVersion')::integer AS successor_version,
      metadata->'manualReview' AS record
    FROM business_audit_events WHERE family_id=$1 AND resource_type='PROBLEM_FORMULATION' AND resource_id=$2
      AND event_type IN ('CASE_PROBLEM_FORMULATION_PRESENTED','CASE_PROBLEM_FORMULATION_CORRECTED','CASE_PROBLEM_FORMULATION_MATERIAL_CHANGE_RESOLVED') LIMIT 2`,
    [h.familyId,h.id,e.actor_account_id,e.id,e.case_version,h.version,h.supersedesVersion,e.from_status]);
  const a=audits[0];if(audits.length!==1||!a?.paired)return null;
  const {rows:[proof]}=await tx.query<{time_ok:boolean;disputed:boolean}>(`
    SELECT created_at=(SELECT occurred_at FROM case_events WHERE id=$4) AS time_ok,
      EXISTS(SELECT 1 FROM case_events WHERE family_id=$1 AND case_id=$2
        AND event_type='CASE_PROBLEM_FORMULATION_DISPUTED' AND metadata->'formulationVersion'=to_jsonb($5::integer)) AS disputed
    FROM problem_formulations WHERE family_id=$1 AND case_id=$2 AND id=$3 AND version=$5`,
    [h.familyId,h.caseId,h.id,e.id,h.version]);
  if(!proof?.time_ok)return null;
  let kind:ManualReviewCreation['kind'];
  if(e.event_type==='CASE_PROBLEM_FORMULATION_PRESENTED' && a.event_type===e.event_type && h.version===1 && h.supersedesVersion===null)kind='INITIAL';
  else if(e.event_type==='CASE_PROBLEM_FORMULATION_CORRECTED' && e.from_version===h.supersedesVersion && e.to_status==='PRESENTED'){
    if(a.event_type===e.event_type && ['PRESENTED','DISPUTED'].includes(e.from_status??''))kind='CORRECTION';
    else if(a.event_type==='CASE_PROBLEM_FORMULATION_MATERIAL_CHANGE_RESOLVED'&&a.trigger==='DIGITAL_USE_01003_MATERIAL_RECHECK/v1'&&a.decision==='MATERIAL_CHANGE'
      && a.from_version===h.supersedesVersion&&a.successor_id===h.id&&a.successor_version===h.version&&e.from_status==='CONFIRMED'){
      const old=await readManualReviewHeaders(tx,{familyId:h.familyId,caseId:h.caseId,version:h.supersedesVersion!});
      if(old.length!==1||old[0]?.id!==a.from_id||old[0].status!=='SUPERSEDED')return null;
      kind='RECHECK';
    }else return null;
  }else return null;
  if(a.record!==null&&!isManualReviewRecord(a.record))return null;
  if(isManualReviewRecord(a.record)){
    if(a.record.rootVersion>=h.version||a.record.refs.some(ref=>ref.version>=h.version))return null;
    const root=await readManualReviewHeaders(tx,{familyId:h.familyId,caseId:h.caseId,version:a.record.rootVersion});
    if(root.length!==1||root[0]?.id!==a.record.rootId)return null;
  }
  return {eventId:e.id,actorAccountId:e.actor_account_id,occurredAt:e.occurred_at,caseVersion:e.case_version,
    kind,disputed:proof.disputed,record:isManualReviewRecord(a.record)?a.record:null,fromStatus:e.from_status};
}

/** Initial creation must belong to the actual scene command's settlement,
 * not just an internal presentation with coincident text or a first-primary marker. */
export async function hasManualReviewInitialSceneOrigin(tx:Tx,h:ManualReviewHeader,creation:ManualReviewCreation):Promise<boolean>{
  const {rows:[r]}=await tx.query<{n:number}>(`SELECT count(*)::integer AS n FROM case_events
    WHERE family_id=$1 AND case_id=$2 AND actor_account_id=$3
      AND occurred_at=(SELECT occurred_at FROM case_events WHERE id=$4)
      AND event_type='CASE_DIGITAL_USE_NODE_COMPLETED'
      AND metadata->>'scenePackageVersion'='v1' AND metadata->>'nodeCode' IN ('01003','A2000','A2001','A2002','A2003')`,
    [h.familyId,h.caseId,creation.actorAccountId,creation.eventId]);
  return !!r&&r.n>0;
}
export async function verifyManualReviewSelf(tx:Tx,h:ManualReviewHeader,creation:ManualReviewCreation,actor:{personId:string;accountId:string}):Promise<boolean>{
  if(creation.actorAccountId!==actor.accountId)return false;
  const {rows:[r]}=await tx.query<{ok:boolean}>(`SELECT EXISTS(SELECT 1 FROM persons p
    JOIN cases c ON c.family_id=$1 AND c.id=$2 AND c.created_by_person_id=p.id
    WHERE p.id=$3 AND p.account_id=$4 AND p.id=app_person_id() AND p.account_id=app_account_id()
      AND (SELECT count(*) FROM case_events WHERE family_id=$1 AND case_id=$2 AND event_type='CASE_CREATED')=1
      AND EXISTS(SELECT 1 FROM case_events WHERE family_id=$1 AND case_id=$2 AND actor_account_id=$4
        AND event_type='CASE_CREATED' AND occurred_at<=(SELECT occurred_at FROM case_events WHERE id=$5))) AS ok`,
    [h.familyId,h.caseId,actor.personId,actor.accountId,creation.eventId]);
  return r?.ok===true;
}

/** 099's exact own-message authority continues through transaction commit.
 * Collect only selected source identities, never message/statement bodies. */
export async function lockManualReviewSourceMessages(tx:Tx,h:ManualReviewHeader):Promise<boolean>{
  const refs=canonicalEvidenceRefs(h.sourceRefs);
  const direct=refs.filter(x=>x.type==='DIALOGUE_MESSAGE').map(x=>x.id);
  const assertions=refs.filter(x=>x.type==='ASSERTION').map(x=>x.id);
  const observations=refs.filter(x=>x.type==='OBSERVATION').map(x=>x.id);
  const {rows}=await tx.query<{message_id:string|null}>(`
    SELECT source_message_id AS message_id FROM assertions WHERE family_id=$1 AND case_id=$2 AND id=ANY($3::uuid[])
    UNION ALL SELECT source_message_id AS message_id FROM observations WHERE family_id=$1 AND case_id=$2 AND id=ANY($4::uuid[])`,
    [h.familyId,h.caseId,assertions,observations]);
  if(rows.length!==assertions.length+observations.length)return false;
  const ids=[...new Set([...direct,...rows.flatMap(x=>x.message_id?[x.message_id]:[])])].sort();
  for(const id of ids){
    const {rows:[r]}=await tx.query<{allowed:boolean}>('SELECT app.lock_own_message_for_use($1,$2,$3) AS allowed',[h.familyId,h.caseId,id]);
    if(!r?.allowed)return false;
  }
  return true;
}
