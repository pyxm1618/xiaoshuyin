/**
 * Slice 12 Scene runtime repository.
 *
 * Data access only: no topology/routing decisions, no authorization decisions,
 * no Evidence writes, no Consent writes and no second transaction.
 */
import type { DigitalUseTargetItemRow } from './family-alliance-repository.js';
import { FAMILY_ALLIANCE_BODY_MARKER_PREFIX, getFamilyAllianceStatementBody, getDialogueMessageReceipt, type Tx } from './repository.js';

export type StoredSceneNodeStatus =
  | 'LOCKED' | 'AVAILABLE' | 'IN_PROGRESS' | 'COMPLETED' | 'SKIPPED' | 'BLOCKED';

export type StoredEvidenceRef =
  | { type: 'DIALOGUE_MESSAGE' | 'ASSERTION' | 'OBSERVATION'; id: string };
export type StoredSceneRef =
  | StoredEvidenceRef
  | { type: 'CONSENT'; id: string }
  | { type: 'SCENE_ARTIFACT'; id: string }
  | { type: 'TARGET_ITEM'; id: string }
  | { type: 'RECORD_MARKER'; markerCode: 'A200401'; evidenceRefs: StoredEvidenceRef[] };

export interface SceneNodeStateRow {
  id: string;
  family_id: string;
  case_id: string;
  scene_package_version: string;
  node_code: string;
  source_node_code: string;
  status: StoredSceneNodeStatus;
  branch_reason_codes: string[];
  input_refs: StoredSceneRef[];
  output_refs: StoredSceneRef[];
  entered_at: Date;
  completed_at: Date | null;
  revision: number;
  /** Absent on synthetic/legacy in-memory projections; stored legacy rows are NULL. */
  a2001_visit_id?: string | null;
}

export interface SceneArtifactRow {
  id: string;
  family_id: string;
  case_id: string;
  scene_package_version: string;
  artifact_type:
    | 'SUPPLEMENTAL_ASSESSMENT_BOUNDARY' | 'TIMELINE' | 'SOLUTION_SUMMARY'
    | 'FAMILY_ALLIANCE_SELF_ASSESSMENT'
    | 'PHONE_USE_CONTRACT_QUIZ_ATTEMPT'
    | 'PHONE_USE_ROLEPLAY_SELECTION'
    | 'PHONE_USE_CONTRACT_TOOL_SELECTION'
    | 'PHONE_USE_DURATION_COMPONENT'
    | 'PHONE_USE_SUPERVISION_COMPONENT'
    | 'PHONE_USE_SUPERVISION_LOG'
    | 'PHONE_USE_INCENTIVE_COMPONENT'
    | 'PHONE_USE_BREACH_COMPONENT'
    | 'PARENT_SELF_REGULATION_CHECKLIST'
    | 'PHONE_USE_CONTRACT_DOCUMENT'
    | 'PHONE_USE_CONTRACT_SUPPORT_LOG'
    | 'DIGITAL_USE_A5001_EFFECT_EVALUATION'
    | 'DIGITAL_USE_A5002_EFFECT_EVALUATION';
  schema_version: string;
  source_node_code:
    | '01000' | 'A2007' | 'A2010' | 'A3000'
    | 'A4001' | 'A4003' | 'A4004' | 'A4005' | 'A4006' | 'A4007' | 'A4008'
    | 'A4009' | 'A4010' | 'A4011' | 'A4012' | 'A5001' | 'A5002';
  data: Record<string, unknown>;
  owner_person_id: string;
  visibility: 'FAMILY_AUTHORIZED';
  source_refs: StoredSceneRef[];
  revision: number;
  supersedes_id: string | null;
  created_at: Date;
}

export interface SceneEvidenceStatementRow {
  id: string;
  family_id: string;
  case_id: string;
  subject_person_id: string | null;
  source_person_id: string | null;
  content: string;
  confirmation_status: string;
  conflict_group_id: string | null;
  recorded_at: Date;
}

export interface SceneCaseRow {
  id: string;
  family_id: string;
  status: 'OPEN' | 'WAITING' | 'LOST_CONTACT' | 'SAFETY_HOLD' | 'CLOSED';
  phase: 'INTAKE' | 'ASSESSMENT' | 'PROBLEM_FORMULATION' | 'GOALS' | 'PLANNING' | 'EXECUTION' | 'REVIEW' | 'MAINTENANCE' | 'CLOSED';
  is_primary: boolean;
  version: number;
}

const NODE_COLUMNS = `
  id, family_id, case_id, scene_package_version, node_code, source_node_code,
  status, branch_reason_codes, input_refs, output_refs, entered_at, completed_at, revision, a2001_visit_id
`;
const ARTIFACT_COLUMNS = `
  id, family_id, case_id, scene_package_version, artifact_type, schema_version,
  source_node_code, data, owner_person_id, visibility, source_refs, revision,
  supersedes_id, created_at
`;

export async function insertDigitalUseAssessmentTarget(
  tx: Tx, caseId: string, familyId: string, targetPersonId: string, createdByPersonId: string
): Promise<void> {
  await tx.query(
    `INSERT INTO digital_use_assessment_context (case_id, family_id, target_person_id, created_by_person_id)
     VALUES ($1, $2, $3, $4) ON CONFLICT (case_id) DO NOTHING`,
    [caseId, familyId, targetPersonId, createdByPersonId]
  );
}

export async function readDigitalUseAssessmentTarget(tx: Tx, caseId: string): Promise<string | null> {
  const { rows } = await tx.query<{ target_person_id: string }>(
    'SELECT target_person_id FROM digital_use_assessment_context WHERE case_id = $1',
    [caseId]
  );
  return rows[0]?.target_person_id ?? null;
}

export async function lockSceneCase(tx: Tx, caseId: string): Promise<SceneCaseRow | null> {
  const { rows } = await tx.query<SceneCaseRow>(
    `SELECT id, family_id, status, phase, is_primary, version
       FROM cases WHERE id = $1 FOR UPDATE`,
    [caseId]
  );
  return rows[0] ?? null;
}

/** RLS-scoped metadata for the Case's unique marked initial statement. */
export async function getAssessmentInitialStatement(tx: Tx, familyId: string, caseId: string) {
  const { rows } = await tx.query<{
    id: string;
    actor_account_id: string;
    source_person_id: string;
    initial_statement_case_version: number;
  }>(
    `SELECT id, actor_account_id, source_person_id, initial_statement_case_version
       FROM dialogue_messages
      WHERE family_id = $1 AND case_id = $2 AND initial_statement_source IS NOT NULL`,
    [familyId, caseId]
  );
  return rows[0] ?? null;
}

/** Pin rows that can join or leave the active CASE processing set. */
export async function lockAssessmentCaseParticipantPersonIds(tx: Tx, caseId: string): Promise<string[]> {
  const { rows } = await tx.query<{ person_id: string; state: string }>(
    `SELECT person_id, state FROM case_participants
      WHERE case_id = $1 AND state IN ('PENDING', 'ACTIVE')
      ORDER BY id FOR SHARE NOWAIT`,
    [caseId]
  );
  return rows.filter(({ state }) => state === 'ACTIVE').map(({ person_id }) => person_id);
}

/** Scope switch and prior-start evidence to the already-locked Case. */
export async function readAssessmentReturnHistory(tx: Tx, familyId: string, caseId: string) {
  const { rows } = await tx.query<{
    event_type: 'CASE_PRIMARY_ASSIGNED' | 'CASE_PRIMARY_REVOKED';
    version: unknown;
    other_case_id: unknown;
    primary: unknown;
    started: boolean;
  }>(
    `SELECT event_type, metadata->'version' AS version, metadata->'primary' AS primary,
            CASE WHEN event_type = 'CASE_PRIMARY_ASSIGNED' THEN metadata->'previousPrimaryCaseId'
                 ELSE metadata->'newPrimaryCaseId' END AS other_case_id,
            EXISTS (SELECT 1 FROM case_events started
                     WHERE started.family_id = $1 AND started.case_id = $2
                       AND started.event_type = 'CASE_ASSESSMENT_STARTED') AS started
       FROM case_events
      WHERE family_id = $1 AND case_id = $2
        AND event_type IN ('CASE_PRIMARY_ASSIGNED', 'CASE_PRIMARY_REVOKED')
      ORDER BY metadata->'version' DESC NULLS FIRST, id DESC LIMIT 2`,
    [familyId, caseId]
  );
  return rows;
}

export async function getScenePackageBinding(
  tx: Tx,
  caseId: string
): Promise<string | null> {
  const { rows } = await tx.query<{ scene_package_version: string }>(
    `SELECT scene_package_version
       FROM scene_node_states
      WHERE case_id = $1 AND node_code = 'A1001'`,
    [caseId]
  );
  return rows[0]?.scene_package_version ?? null;
}

export async function getSceneNodeState(
  tx: Tx,
  caseId: string,
  nodeCode: string,
  lock = false
): Promise<SceneNodeStateRow | null> {
  const { rows } = await tx.query<SceneNodeStateRow>(
    `SELECT ${NODE_COLUMNS}
       FROM scene_node_states
      WHERE case_id = $1 AND node_code = $2
      ${lock ? 'FOR UPDATE' : ''}`,
    [caseId, nodeCode]
  );
  return rows[0] ?? null;
}

export async function listSceneNodeStates(
  tx: Tx,
  caseId: string
): Promise<SceneNodeStateRow[]> {
  const { rows } = await tx.query<SceneNodeStateRow>(
    `SELECT ${NODE_COLUMNS}
       FROM scene_node_states
      WHERE case_id = $1
      ORDER BY entered_at ASC, node_code ASC`,
    [caseId]
  );
  return rows;
}

export async function insertSceneNodeState(
  tx: Tx,
  input: {
    familyId: string;
    caseId: string;
    scenePackageVersion: string;
    nodeCode: string;
    sourceNodeCode: string;
    status: StoredSceneNodeStatus;
    branchReasonCodes?: readonly string[];
    inputRefs?: readonly StoredSceneRef[];
    outputRefs?: readonly StoredSceneRef[];
    completedAt?: Date | null;
  }
): Promise<SceneNodeStateRow> {
  const { rows } = await tx.query<SceneNodeStateRow>(
    `INSERT INTO scene_node_states
       (family_id, case_id, scene_package_version, node_code, source_node_code,
        status, branch_reason_codes, input_refs, output_refs, completed_at, revision)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,1)
     RETURNING ${NODE_COLUMNS}`,
    [
      input.familyId,
      input.caseId,
      input.scenePackageVersion,
      input.nodeCode,
      input.sourceNodeCode,
      input.status,
      [...(input.branchReasonCodes ?? [])],
      JSON.stringify(input.inputRefs ?? []),
      JSON.stringify(input.outputRefs ?? []),
      input.completedAt ?? null,
    ]
  );
  const row = rows[0];
  if (!row) throw new Error('SCENE_NODE_INSERT_RETURNED_NO_ROW');
  return row;
}

/**
 * Sparse projection helper. It never decides that a node is legal; the caller
 * must have obtained that decision from the canonical router first.
 */
export async function ensureSceneNodeAvailable(
  tx: Tx,
  input: {
    familyId: string;
    caseId: string;
    scenePackageVersion: string;
    nodeCode: string;
    sourceNodeCode: string;
    branchReasonCodes: readonly string[];
    inputRefs?: readonly StoredSceneRef[];
  }
): Promise<SceneNodeStateRow> {
  const { rows } = await tx.query<SceneNodeStateRow>(
    `INSERT INTO scene_node_states
       (family_id, case_id, scene_package_version, node_code, source_node_code,
        status, branch_reason_codes, input_refs, output_refs, revision, a2001_visit_id)
     VALUES ($1,$2,$3,$4,$5,'AVAILABLE',$6,$7::jsonb,'[]'::jsonb,1,
             CASE WHEN $4 = 'A2001' THEN uuidv7() ELSE NULL END)
     ON CONFLICT (case_id, node_code) DO NOTHING
     RETURNING ${NODE_COLUMNS}`,
    [
      input.familyId,
      input.caseId,
      input.scenePackageVersion,
      input.nodeCode,
      input.sourceNodeCode,
      [...input.branchReasonCodes],
      JSON.stringify(input.inputRefs ?? []),
    ]
  );
  if (rows[0]) return rows[0];

  const existing = await getSceneNodeState(tx, input.caseId, input.nodeCode, true);
  if (!existing) throw new Error('SCENE_NODE_CONVERGENCE_FAILED');
  if (
    existing.family_id !== input.familyId ||
    existing.scene_package_version !== input.scenePackageVersion
  ) {
    throw Object.assign(new Error('SCENE_PACKAGE_MISMATCH'), {
      code: 'SCENE_PACKAGE_MISMATCH',
    });
  }
  return existing;
}

export async function rebindPendingTriageInputRefs(tx:Tx,input:{caseId:string;nodeCode:string;scenePackageVersion:string;revision:number;inputRefs:readonly StoredSceneRef[]}):Promise<void> {
  await tx.query(`UPDATE scene_node_states SET input_refs=$5::jsonb,revision=revision+1
    WHERE case_id=$1 AND node_code=$2 AND scene_package_version=$3 AND revision=$4
      AND status IN ('AVAILABLE','IN_PROGRESS') AND input_refs IS DISTINCT FROM $5::jsonb`,
    [input.caseId,input.nodeCode,input.scenePackageVersion,input.revision,JSON.stringify(input.inputRefs)]);
}

export async function casRecordSceneNodeProgress(
  tx: Tx,
  input: {
    caseId: string;
    nodeCode: string;
    scenePackageVersion: string;
    expectedRevision: number;
    branchReasonCodes: readonly string[];
    inputRefs: readonly StoredSceneRef[];
    outputRefs: readonly StoredSceneRef[];
  }
): Promise<SceneNodeStateRow | null> {
  const { rows } = await tx.query<SceneNodeStateRow>(
    `UPDATE scene_node_states
        SET status = 'IN_PROGRESS',
            branch_reason_codes = $5,
            input_refs = $6::jsonb,
            output_refs = $7::jsonb,
            completed_at = NULL,
            revision = revision + 1
      WHERE case_id = $1
        AND node_code = $2
        AND scene_package_version = $3
        AND revision = $4
        AND status IN ('AVAILABLE','IN_PROGRESS')
      RETURNING ${NODE_COLUMNS}`,
    [
      input.caseId,
      input.nodeCode,
      input.scenePackageVersion,
      input.expectedRevision,
      [...input.branchReasonCodes],
      JSON.stringify(input.inputRefs),
      JSON.stringify(input.outputRefs),
    ]
  );
  return rows[0] ?? null;
}

export async function casCompleteSceneNodeState(
  tx: Tx,
  input: {
    caseId: string;
    nodeCode: string;
    scenePackageVersion: string;
    expectedRevision: number;
    status: 'COMPLETED' | 'SKIPPED' | 'BLOCKED';
    branchReasonCodes: readonly string[];
    inputRefs: readonly StoredSceneRef[];
    outputRefs: readonly StoredSceneRef[];
  }
): Promise<SceneNodeStateRow | null> {
  const { rows } = await tx.query<SceneNodeStateRow>(
    `UPDATE scene_node_states
        SET status = $5,
            branch_reason_codes = $6,
            input_refs = $7::jsonb,
            output_refs = $8::jsonb,
            completed_at = now(),
            revision = revision + 1
      WHERE case_id = $1
        AND node_code = $2
        AND scene_package_version = $3
        AND revision = $4
        AND status IN ('AVAILABLE','IN_PROGRESS')
      RETURNING ${NODE_COLUMNS}`,
    [
      input.caseId,
      input.nodeCode,
      input.scenePackageVersion,
      input.expectedRevision,
      input.status,
      [...input.branchReasonCodes],
      JSON.stringify(input.inputRefs),
      JSON.stringify(input.outputRefs),
    ]
  );
  return rows[0] ?? null;
}

/**
 * Slice 13 narrow re-entry CAS. Re-entry is caller-authorized by current
 * Manifest/gates; this primitive owns no reachability rule and never rewinds.
 */
export async function casRecompleteSceneNodeState(
  tx: Tx,
  input: {
    caseId: string;
    nodeCode: string;
    scenePackageVersion: string;
    expectedRevision: number;
    branchReasonCodes: readonly string[];
    inputRefs: readonly StoredSceneRef[];
    outputRefs: readonly StoredSceneRef[];
  }
): Promise<SceneNodeStateRow | null> {
  const { rows } = await tx.query<SceneNodeStateRow>(
    `UPDATE scene_node_states
        SET status = 'COMPLETED',
            branch_reason_codes = $5,
            input_refs = $6::jsonb,
            output_refs = $7::jsonb,
            completed_at = now(),
            revision = revision + 1
      WHERE case_id = $1
        AND node_code = $2
        AND scene_package_version = $3
        AND revision = $4
        AND status = 'COMPLETED'
      RETURNING ${NODE_COLUMNS}`,
    [
      input.caseId,
      input.nodeCode,
      input.scenePackageVersion,
      input.expectedRevision,
      [...input.branchReasonCodes],
      JSON.stringify(input.inputRefs),
      JSON.stringify(input.outputRefs),
    ]
  );
  return rows[0] ?? null;
}

/**
 * Digital Use vertical convergence CAS for authoritative triage re-evaluation.
 * The caller must prove a recoverable triage node or an exact legacy timeline
 * repair before reevaluating the projection. History remains in append-only
 * Case Event/Audit/Evidence stores while this current Scene projection advances.
 */
export async function casReevaluateSceneNodeState(
  tx: Tx,
  input: {
    caseId: string;
    nodeCode: string;
    scenePackageVersion: string;
    expectedRevision: number;
    status: 'IN_PROGRESS' | 'COMPLETED' | 'BLOCKED';
    branchReasonCodes: readonly string[];
    inputRefs: readonly StoredSceneRef[];
    outputRefs: readonly StoredSceneRef[];
  }
): Promise<SceneNodeStateRow | null> {
  const completed = input.status === 'IN_PROGRESS' ? null : new Date();
  const { rows } = await tx.query<SceneNodeStateRow>(
    `UPDATE scene_node_states
        SET status = $5,
            branch_reason_codes = $6,
            input_refs = $7::jsonb,
            output_refs = $8::jsonb,
            completed_at = $9,
            revision = revision + 1
      WHERE case_id = $1
        AND node_code = $2
        AND scene_package_version = $3
        AND revision = $4
        AND status IN ('BLOCKED','COMPLETED')
      RETURNING ${NODE_COLUMNS}`,
    [
      input.caseId,
      input.nodeCode,
      input.scenePackageVersion,
      input.expectedRevision,
      input.status,
      [...input.branchReasonCodes],
      JSON.stringify(input.inputRefs),
      JSON.stringify(input.outputRefs),
      completed,
    ]
  );
  return rows[0] ?? null;
}

/**
 * Marks a persisted Scene projection stale after its upstream authoritative
 * route is superseded. This never deletes Evidence, Artifacts, Events or Audit.
 */
export async function casInvalidateSceneNodeForRouteSupersession(
  tx: Tx,
  input: {
    caseId: string;
    nodeCode: string;
    scenePackageVersion: string;
    expectedRevision: number;
  }
): Promise<SceneNodeStateRow | null> {
  const { rows } = await tx.query<SceneNodeStateRow>(
    `UPDATE scene_node_states
        SET status = 'SKIPPED',
            branch_reason_codes = ARRAY['UPSTREAM_ROUTE_SUPERSEDED']::text[],
            output_refs = '[]'::jsonb,
            completed_at = now(),
            revision = revision + 1
      WHERE case_id = $1
        AND node_code = $2
        AND scene_package_version = $3
        AND revision = $4
        AND status <> 'SKIPPED'
      RETURNING ${NODE_COLUMNS}`,
    [
      input.caseId,
      input.nodeCode,
      input.scenePackageVersion,
      input.expectedRevision,
    ]
  );
  return rows[0] ?? null;
}

/**
 * Finding #7 — controlled CAS reactivation of an already COMPLETED node that a
 * legitimate routed predecessor enters again (A2002 → 01004, A2009 → 01004).
 *
 * The caller MUST have obtained the decision from the Manifest-derived
 * `authorizeRoutedReactivation()` policy first; this primitive owns no
 * reachability rule, never rewinds revision, and refuses any row that is not
 * exactly COMPLETED at the expected revision. A concurrent reactivation or a
 * stale revision therefore fails closed (null) instead of silently winning.
 */
export async function casReactivateCompletedSceneNodeForRoutedEntry(
  tx: Tx,
  input: {
    caseId: string;
    nodeCode: string;
    scenePackageVersion: string;
    expectedRevision: number;
    branchReasonCodes: readonly string[];
    inputRefs: readonly StoredSceneRef[];
  }
): Promise<SceneNodeStateRow | null> {
  const { rows } = await tx.query<SceneNodeStateRow>(
    `UPDATE scene_node_states
        SET status = 'AVAILABLE',
            branch_reason_codes = $5,
            input_refs = $6::jsonb,
            output_refs = '[]'::jsonb,
            completed_at = NULL,
            revision = revision + 1
      WHERE case_id = $1
        AND node_code = $2
        AND scene_package_version = $3
        AND revision = $4
        AND status = 'COMPLETED'
      RETURNING ${NODE_COLUMNS}`,
    [
      input.caseId,
      input.nodeCode,
      input.scenePackageVersion,
      input.expectedRevision,
      [...input.branchReasonCodes],
      JSON.stringify(input.inputRefs),
    ]
  );
  return rows[0] ?? null;
}

/**
 * Reopens only an already persisted route projection that had previously been
 * invalidated/blocked. New nodes still use ensureSceneNodeAvailable().
 */
export async function casReopenSceneNodeForRouteConvergence(
  tx: Tx,
  input: {
    caseId: string;
    nodeCode: string;
    scenePackageVersion: string;
    expectedRevision: number;
    branchReasonCodes: readonly string[];
    inputRefs: readonly StoredSceneRef[];
  }
): Promise<SceneNodeStateRow | null> {
  const { rows } = await tx.query<SceneNodeStateRow>(
    `UPDATE scene_node_states
        SET status = 'AVAILABLE',
            branch_reason_codes = $5,
            input_refs = $6::jsonb,
            output_refs = '[]'::jsonb,
            completed_at = NULL,
            a2001_visit_id = CASE WHEN node_code = 'A2001' THEN uuidv7() ELSE a2001_visit_id END,
            revision = revision + 1
      WHERE case_id = $1
        AND node_code = $2
        AND scene_package_version = $3
        AND revision = $4
        AND status IN ('SKIPPED','BLOCKED')
      RETURNING ${NODE_COLUMNS}`,
    [
      input.caseId,
      input.nodeCode,
      input.scenePackageVersion,
      input.expectedRevision,
      [...input.branchReasonCodes],
      JSON.stringify(input.inputRefs),
    ]
  );
  return rows[0] ?? null;
}

export interface A2001FirstAnswerLinkInput {
  readonly nodeId: string;
  readonly visitId: string;
  readonly caregiverPersonId: string;
  readonly familyId: string;
  readonly caseId: string;
  readonly caseVersion: number;
  readonly questionVersion: string;
  readonly messageId: string;
}

/** Only slot existence is read. W never reads or copies first-answer text. */
export async function hasA2001FirstAnswerLink(
  tx: Tx, input: Pick<A2001FirstAnswerLinkInput, 'nodeId' | 'visitId' | 'caregiverPersonId' | 'familyId' | 'caseId'>
): Promise<boolean> {
  const { rows: [row] } = await tx.query<{ occupied: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM a2001_first_answer_links
       WHERE node_id=$1 AND visit_id=$2 AND caregiver_person_id=$3 AND family_id=$4 AND case_id=$5) AS occupied`,
    [input.nodeId, input.visitId, input.caregiverPersonId, input.familyId, input.caseId]
  );
  return row?.occupied === true;
}

/** Return only the immutable message identity for the exact current slot. */
export async function readCurrentA2001FirstAnswerReceipt(
  tx: Tx, slot: Omit<A2001FirstAnswerLinkInput, 'messageId'>, accountId: string
): Promise<{ messageId: string; recordedAt: Date } | null> {
  const { rows: [row] } = await tx.query<{ message_id: string }>(
    `SELECT message_id FROM a2001_first_answer_links
      WHERE node_id=$1 AND visit_id=$2 AND caregiver_person_id=$3
        AND family_id=$4 AND case_id=$5 AND case_version=$6 AND question_version=$7`,
    [slot.nodeId, slot.visitId, slot.caregiverPersonId, slot.familyId,
      slot.caseId, slot.caseVersion, slot.questionVersion]
  );
  if (!row) return null;
  const receipt = await getDialogueMessageReceipt(tx, {
    id: row.message_id, accountId, familyId: slot.familyId, caseId: slot.caseId,
    personId: slot.caregiverPersonId,
  });
  if (!receipt || receipt.initial_statement_case_version !== null) return null;
  return { messageId: row.message_id, recordedAt: receipt.recorded_at };
}

/** Only the named caregiver slot conflict is an ordinary unavailable result. */
export async function insertA2001FirstAnswerLink(tx: Tx, input: A2001FirstAnswerLinkInput): Promise<boolean> {
  const { rows } = await tx.query<{ message_id: string }>(
    `INSERT INTO a2001_first_answer_links
       (node_id,visit_id,caregiver_person_id,family_id,case_id,case_version,question_version,message_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (node_id,visit_id,caregiver_person_id) DO NOTHING RETURNING message_id`,
    [input.nodeId, input.visitId, input.caregiverPersonId, input.familyId, input.caseId,
      input.caseVersion, input.questionVersion, input.messageId]
  );
  return rows.length === 1;
}

export async function getLatestDigitalUseNodeCompletionRoute(
  tx: Tx,
  caseId: string,
  nodeCode: string,
  scenePackageVersion?: string
): Promise<{ nextNodeCode: string | null; nodeRevision: number } | null> {
  const { rows } = await tx.query<{ next_node_code: string | null; node_revision: number }>(
    `SELECT NULLIF(metadata->>'nextNodeCode','') AS next_node_code,
            (metadata->>'nodeRevision')::integer AS node_revision
       FROM case_events
      WHERE case_id = $1
        AND event_type = 'CASE_DIGITAL_USE_NODE_COMPLETED'
        AND metadata->>'nodeCode' = $2
        AND ($3::text IS NULL OR metadata->>'scenePackageVersion' = $3)
      ORDER BY occurred_at DESC, id DESC
      LIMIT 1`,
    [caseId, nodeCode, scenePackageVersion ?? null]
  );
  const row = rows[0];
  return row ? { nextNodeCode: row.next_node_code, nodeRevision: row.node_revision } : null;
}

export async function listSceneArtifacts(
  tx: Tx,
  caseId: string
): Promise<SceneArtifactRow[]> {
  const { rows } = await tx.query<SceneArtifactRow>(
    `SELECT ${ARTIFACT_COLUMNS}
       FROM scene_artifacts
      WHERE case_id = $1
      ORDER BY created_at ASC, id ASC`,
    [caseId]
  );
  return rows;
}

export async function getLatestSceneArtifact(
  tx: Tx,
  caseId: string,
  artifactType: SceneArtifactRow['artifact_type']
): Promise<SceneArtifactRow | null> {
  const { rows } = await tx.query<SceneArtifactRow>(
    `SELECT ${ARTIFACT_COLUMNS}
       FROM scene_artifacts
      WHERE case_id = $1 AND artifact_type = $2
      ORDER BY revision DESC
      LIMIT 1`,
    [caseId, artifactType]
  );
  return rows[0] ?? null;
}

export async function insertSceneArtifact(
  tx: Tx,
  input: {
    familyId: string;
    caseId: string;
    scenePackageVersion: string;
    artifactType: SceneArtifactRow['artifact_type'];
    schemaVersion: string;
    sourceNodeCode: SceneArtifactRow['source_node_code'];
    data: Record<string, unknown>;
    ownerPersonId: string;
    sourceRefs: readonly StoredSceneRef[];
    revision: number;
    supersedesId?: string | null;
  }
): Promise<SceneArtifactRow> {
  const { rows } = await tx.query<SceneArtifactRow>(
    `INSERT INTO scene_artifacts
       (family_id, case_id, scene_package_version, artifact_type, schema_version,
        source_node_code, data, owner_person_id, visibility, source_refs,
        revision, supersedes_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,'FAMILY_AUTHORIZED',$9::jsonb,$10,$11)
     RETURNING ${ARTIFACT_COLUMNS}`,
    [
      input.familyId,
      input.caseId,
      input.scenePackageVersion,
      input.artifactType,
      input.schemaVersion,
      input.sourceNodeCode,
      JSON.stringify(input.data),
      input.ownerPersonId,
      JSON.stringify(input.sourceRefs),
      input.revision,
      input.supersedesId ?? null,
    ]
  );
  const row = rows[0];
  if (!row) throw new Error('SCENE_ARTIFACT_INSERT_RETURNED_NO_ROW');
  return row;
}

export type SceneArtifactRefCurrentness =
  | { status: 'MISSING_OR_OUT_OF_SCOPE' }
  | {
      status: 'CURRENT';
      artifactId: string;
      revision: number;
    }
  | {
      status: 'SUPERSEDED';
      artifactId: string;
      revision: number;
      successorId: string;
    };

/**
 * Resolve whether one exact Scene Artifact id is still the authoritative
 * current revision for the supplied Family + Case scope.
 *
 * Currentness is owned by the append-only supersession graph: an artifact is
 * CURRENT iff the exact scoped row is visible and no successor references its
 * id through `supersedes_id`. The query intentionally does not use
 * `created_at`, "latest" ordering, or artifact_type as authority.
 *
 * RLS remains active. A missing row, a cross-Family row hidden by RLS, and an
 * exact id presented under the wrong Family/Case scope are all reported as
 * MISSING_OR_OUT_OF_SCOPE rather than weakening isolation to classify them.
 *
 * Concurrency contract: this is a read-only point-in-time observation inside
 * the caller-owned transaction and takes no lock. Under READ COMMITTED, a
 * successor that commits after this statement can make a CURRENT result stale.
 * Consumers that require currentness to remain true across a later write must
 * compose this read with their own existing authoritative serialization
 * boundary and revalidation discipline. Merely calling this function in the
 * same transaction does not, by itself, close that TOCTOU window.
 */
export async function resolveSceneArtifactRefCurrentness(
  tx: Tx,
  input: {
    artifactId: string;
    familyId: string;
    caseId: string;
  }
): Promise<SceneArtifactRefCurrentness> {
  const { rows } = await tx.query<{
    id: string;
    revision: number;
    successor_id: string | null;
  }>(
    `SELECT artifact.id, artifact.revision, successor.id AS successor_id
       FROM scene_artifacts artifact
       LEFT JOIN scene_artifacts successor
         ON successor.supersedes_id = artifact.id
        AND successor.family_id = artifact.family_id
        AND successor.case_id = artifact.case_id
      WHERE artifact.id = $1
        AND artifact.family_id = $2
        AND artifact.case_id = $3`,
    [input.artifactId, input.familyId, input.caseId]
  );

  const row = rows[0];
  if (!row) return { status: 'MISSING_OR_OUT_OF_SCOPE' };
  if (row.successor_id !== null) {
    return {
      status: 'SUPERSEDED',
      artifactId: row.id,
      revision: row.revision,
      successorId: row.successor_id,
    };
  }
  return {
    status: 'CURRENT',
    artifactId: row.id,
    revision: row.revision,
  };
}

async function resolveOneRef(
  tx: Tx,
  familyId: string,
  caseId: string,
  ref: StoredSceneRef
): Promise<boolean> {
  if (ref.type === 'RECORD_MARKER') {
    if (ref.markerCode !== 'A200401' || ref.evidenceRefs.length === 0) return false;
    for (const evidenceRef of ref.evidenceRefs) {
      if (!(await resolveOneRef(tx, familyId, caseId, evidenceRef))) return false;
    }
    return true;
  }

  const table =
    ref.type === 'DIALOGUE_MESSAGE' ? 'dialogue_messages'
      : ref.type === 'ASSERTION' ? 'assertions'
      : ref.type === 'OBSERVATION' ? 'observations'
      : ref.type === 'CONSENT' ? 'consent_records'
      : ref.type === 'TARGET_ITEM' ? 'digital_use_target_items'
      : 'scene_artifacts';

  const { rows } = await tx.query<{ ok: boolean }>(
    `SELECT true AS ok FROM ${table}
      WHERE id = $1 AND family_id = $2 AND case_id = $3`,
    [ref.id, familyId, caseId]
  );
  return rows.length === 1;
}

/**
 * Hard same-Family/same-Case reference integrity. RLS remains active, while
 * explicit Family/Case predicates prevent a visible cross-Case row from being
 * treated as a legal source.
 */
export async function validateSceneRefs(
  tx: Tx,
  input: {
    familyId: string;
    caseId: string;
    refs: readonly StoredSceneRef[];
  }
): Promise<boolean> {
  for (const ref of input.refs) {
    if (!(await resolveOneRef(tx, input.familyId, input.caseId, ref))) return false;
  }
  return true;
}


/** Reads all A2001/A1000 completion events for the current Family and Case; never filter by account. */
export async function listA2001AfterAdviceEvents(
  tx: Tx,
  familyId: string,
  caseId: string
): Promise<Array<{ actor_account_id: string; id: string; metadata: unknown }>> {
  const { rows } = await tx.query<{ actor_account_id: string; id: string; metadata: unknown }>(
    `SELECT id, actor_account_id, metadata
       FROM case_events
      WHERE family_id = $1
        AND case_id = $2
        AND event_type = 'CASE_DIGITAL_USE_NODE_COMPLETED'
        AND metadata->>'nodeCode' IN ('A2001', 'A1000')`,
    [familyId, caseId]
  );
  return rows;
}

export async function insertDigitalUseNodeCompletedEvent(
  tx: Tx,
  input: {
    familyId: string;
    caseId: string;
    actorAccountId: string;
    scenePackageVersion: string;
    nodeCode: string;
    nodeRevision: number;
    routeReasonCode: string | null;
    inputRefs: readonly StoredSceneRef[];
    outputRefs: readonly StoredSceneRef[];
    nextNodeCode: string | null;
    terminalCode: string | null;
  }
): Promise<string> {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO case_events
       (family_id, case_id, actor_account_id, event_type, metadata)
     VALUES ($1,$2,$3,'CASE_DIGITAL_USE_NODE_COMPLETED',$4::jsonb)
     RETURNING id`,
    [
      input.familyId,
      input.caseId,
      input.actorAccountId,
      JSON.stringify({
        scenePackageVersion: input.scenePackageVersion,
        nodeCode: input.nodeCode,
        nodeRevision: input.nodeRevision,
        routeReasonCode: input.routeReasonCode,
        inputRefs: input.inputRefs,
        outputRefs: input.outputRefs,
        nextNodeCode: input.nextNodeCode,
        terminalCode: input.terminalCode,
      }),
    ]
  );
  const event = rows[0];
  if (!event) throw new Error('Digital Use node completion did not return its event ID');
  return event.id;
}

export async function insertDigitalUseNodeCompletedAudit(
  tx: Tx,
  input: {
    familyId: string;
    caseId: string;
    actorAccountId: string;
    scenePackageVersion: string;
    nodeCode: string;
    nodeRevision: number;
    priorNodeRevision?: number;
    routeReasonCode: string | null;
    nextNodeCode: string | null;
    terminalCode: string | null;
    sourceNodeCode?: string;
    entryMode?: string;
    targetCode?: string;
    selectionRevision?: number;
    targetRevision?: number;
    inputRefs?: readonly StoredSceneRef[];
    outputRefs?: readonly StoredSceneRef[];
    idempotencyOutcome?: 'EXECUTED';
  }
): Promise<void> {
  await tx.query(
    `INSERT INTO business_audit_events
       (family_id, actor_account_id, event_type, resource_type, resource_id, metadata)
     VALUES ($1,$2,'DIGITAL_USE_NODE_COMPLETED','CASE',$3,$4::jsonb)`,
    [
      input.familyId,
      input.actorAccountId,
      input.caseId,
      JSON.stringify({
        scenePackageVersion: input.scenePackageVersion,
        nodeCode: input.nodeCode,
        nodeRevision: input.nodeRevision,
        ...(input.priorNodeRevision === undefined
          ? {}
          : { priorNodeRevision: input.priorNodeRevision }),
        routeReasonCode: input.routeReasonCode,
        nextNodeCode: input.nextNodeCode,
        terminalCode: input.terminalCode,
        ...(input.sourceNodeCode === undefined ? {} : { sourceNodeCode: input.sourceNodeCode }),
        ...(input.entryMode === undefined ? {} : { entryMode: input.entryMode }),
        ...(input.targetCode === undefined ? {} : { targetCode: input.targetCode }),
        ...(input.selectionRevision === undefined ? {} : { selectionRevision: input.selectionRevision }),
        ...(input.targetRevision === undefined ? {} : { targetRevision: input.targetRevision }),
        ...(input.inputRefs === undefined ? {} : { inputRefs: input.inputRefs }),
        ...(input.outputRefs === undefined ? {} : { outputRefs: input.outputRefs }),
        ...(input.idempotencyOutcome === undefined
          ? {}
          : { idempotencyOutcome: input.idempotencyOutcome }),
      }),
    ]
  );
}


const SCENE_STATEMENT_COLUMNS = `a.id, a.family_id, a.case_id, a.subject_person_id, a.source_person_id,
  a.content, a.confirmation_status, a.conflict_group_id, a.recorded_at`;
const CURRENT_STATEMENT_PREDICATE = `a.kind = 'STATEMENT'
  AND (a.valid_from IS NULL OR a.valid_from <= now())
  AND (a.valid_until IS NULL OR a.valid_until > now())
  AND NOT EXISTS (SELECT 1 FROM assertions successor WHERE successor.supersedes_id = a.id)`;

/**
 * Narrow read of current Evidence statements used by Digital Use assessment.
 * It does not interpret content or own fact semantics; callers supply the
 * server-owned prefix and perform deterministic parsing.
 */
export async function listCurrentSceneEvidenceStatements(
  tx: Tx,
  caseId: string,
  contentPrefix: string
): Promise<SceneEvidenceStatementRow[]> {
  const { rows } = await tx.query<SceneEvidenceStatementRow>(
    `SELECT ${SCENE_STATEMENT_COLUMNS}
       FROM assertions a
      WHERE a.case_id = $1
        AND (a.family_alliance_source_key IS NULL OR NOT starts_with(a.content, $3))
        AND a.content LIKE $2
        AND ${CURRENT_STATEMENT_PREDICATE}
      ORDER BY a.recorded_at ASC, a.id ASC`,
    [caseId, `${contentPrefix}%`, FAMILY_ALLIANCE_BODY_MARKER_PREFIX]
  );
  return rows;
}

/** Only the approved recheck caller's real, already authorized family/Case,
 * target and actor. IDs are checked against the current DB scope; these are
 * not permission to access any raw Evidence. */
export interface DigitalUseRecheckStatementScope {
  familyId: string;
  caseId: string;
  targetPersonId: string;
  actorPersonId: string;
  actorAccountId: string;
}

export interface DigitalUseRecheckStatementMetadata extends Omit<SceneEvidenceStatementRow, 'content'> {
  field_code: string;
  subject_kind: 'ACTOR' | 'TARGET';
  source_kind: string;
  source_message_id: string | null;
  valid_from: Date | null;
  valid_until: Date | null;
  supersedes_id: string | null;
  has_visible_successor: boolean;
}

/** M1 recheck ONLY. Identify exact fields without projecting statement bodies.
 * Keep historical and future rows in the metadata set; the caller must prove
 * actual linked/current sources and deadline boundaries before reading exact
 * authorized bodies. RLS-visible rows alone are not proof of a complete set
 * or conflict membership. Do not broaden the original Scene read helpers. */
export async function listDigitalUseRecheckStatementMetadata(
  tx: Tx, scope: DigitalUseRecheckStatementScope,
): Promise<DigitalUseRecheckStatementMetadata[]> {
  const { rows } = await tx.query<DigitalUseRecheckStatementMetadata>(
    `WITH field_scope(field_code, subject_kind) AS (VALUES
       ('a1001.devices', 'TARGET'),
       ('a1001.reported_age_years', 'TARGET'),
       ('a1001.duration.learning_research_homework', 'TARGET'),
       ('a1001.duration.necessary_contact', 'TARGET'),
       ('a1001.duration.entertainment_gaming_video_social_non_learning', 'TARGET'),
       ('a1001.duration.total_auxiliary', 'TARGET'),
       ('a1001.duration.historical_band_auxiliary', 'TARGET'),
       ('a1001.impact.sleep', 'TARGET'),
       ('a1001.impact.study_or_necessary_affairs', 'TARGET'),
       ('a1001.impact.real_world_activity_displacement', 'TARGET'),
       ('01002.emotion', 'TARGET'),
       ('01003.family_relationship', 'TARGET'),
       ('triage.other_needs', 'TARGET'),
       ('a2003.observed_effect', 'TARGET'),
       ('a2001.user_choice', 'ACTOR'),
       ('a2002.user_choice', 'ACTOR'),
       ('a2003.expected_duration', 'ACTOR'),
       ('a2003.reason', 'ACTOR'),
       ('a2003.prior_methods', 'ACTOR'),
       ('a2003.difficulties', 'ACTOR'),
       ('a2004.collaborative_duration', 'ACTOR'),
       ('a2005.solution_willingness', 'ACTOR'),
       ('a2006.motivation_reconsider', 'ACTOR'),
       ('a2008.family_alliance_agreement', 'ACTOR'),
       ('a2009.relationship_assessment', 'ACTOR')
     )
     SELECT a.id, a.family_id, a.case_id, f.field_code, f.subject_kind,
            a.subject_person_id, a.source_person_id, a.source_kind, a.source_message_id,
            a.confirmation_status, a.conflict_group_id, a.recorded_at, a.valid_from,
            a.valid_until, a.supersedes_id, EXISTS (
              SELECT 1 FROM assertions successor
               WHERE successor.family_id = $1 AND successor.case_id = $2
                 AND successor.supersedes_id = a.id
            ) AS has_visible_successor
       FROM assertions a JOIN field_scope f
         ON starts_with(a.content, 'DUA:v1:' || f.field_code || ':')
        AND a.subject_person_id = CASE WHEN f.subject_kind = 'TARGET' THEN $3::uuid ELSE $4::uuid END
       WHERE a.family_id = $1 AND a.case_id = $2
         AND a.kind = 'STATEMENT'
         AND (a.family_alliance_source_key IS NULL OR NOT starts_with(a.content, $6))
         AND app_family_id() = $1 AND app_person_id() = $4 AND app_account_id() = $5
         AND app_current_purpose() = 'FAMILY_MANAGEMENT'
         AND EXISTS (SELECT 1 FROM digital_use_assessment_context ctx
                      WHERE ctx.family_id = $1 AND ctx.case_id = $2 AND ctx.target_person_id = $3)
       ORDER BY a.recorded_at ASC, a.id ASC`,
    [scope.familyId, scope.caseId, scope.targetPersonId, scope.actorPersonId,
      scope.actorAccountId, FAMILY_ALLIANCE_BODY_MARKER_PREFIX]
  );
  return rows;
}

/** Source-message identities for the exact already-authorized recheck refs,
 * including an assertion carrier or an authoritative group observation.
 * No body, permission, guessed source, lock or generic history read. */
export async function listDigitalUseRecheckExactSourceMessageMetadata(
  tx: Tx, scope: DigitalUseRecheckStatementScope, refs: readonly StoredEvidenceRef[]
): Promise<Array<{ref_type:'ASSERTION'|'OBSERVATION';id:string;source_message_id:string|null}>> {
  const assertionIds=refs.filter(r=>r.type==='ASSERTION').map(r=>r.id);
  const observationIds=refs.filter(r=>r.type==='OBSERVATION').map(r=>r.id);
  if(!assertionIds.length&&!observationIds.length)return [];
  const {rows}=await tx.query<{ref_type:'ASSERTION'|'OBSERVATION';id:string;source_message_id:string|null}>(
    `SELECT 'ASSERTION'::text AS ref_type,a.id,a.source_message_id
       FROM assertions a
       WHERE a.family_id=$1 AND a.case_id=$2 AND a.id=ANY($3::uuid[])
         AND app_family_id()=$1 AND app_account_id()=$5 AND app_person_id()=$6
         AND app_current_purpose()='FAMILY_MANAGEMENT'
     UNION ALL
     SELECT 'OBSERVATION'::text AS ref_type,o.id,o.source_message_id
       FROM observations o
       WHERE o.family_id=$1 AND o.case_id=$2 AND o.id=ANY($4::uuid[])
         AND app_family_id()=$1 AND app_account_id()=$5 AND app_person_id()=$6
         AND app_current_purpose()='FAMILY_MANAGEMENT'`,
    [scope.familyId,scope.caseId,assertionIds,observationIds,scope.actorAccountId,scope.actorPersonId]
  );
  return rows;
}

type FamilyAllianceStatementSource = Omit<SceneEvidenceStatementRow, 'content'>;

export async function listCurrentFamilyAllianceStatementSources(
  tx: Tx,
  input: { familyId: string; caseId: string; actorPersonId: string; sourceKey: string }
): Promise<FamilyAllianceStatementSource[]> {
  const { rows } = await tx.query<FamilyAllianceStatementSource>(
    `SELECT a.id, a.family_id, a.case_id, a.subject_person_id, a.source_person_id,
            a.confirmation_status, a.conflict_group_id, a.recorded_at
       FROM assertions a
      WHERE a.family_id = $1
        AND a.case_id = $2
        AND a.kind = 'STATEMENT'
        AND a.source_kind = 'SELF_STATEMENT'
        AND a.subject_person_id = $3
        AND a.source_person_id = $3
        AND (a.family_alliance_source_key = $4
             OR (a.family_alliance_source_key IS NULL AND starts_with(a.content, $5)))
        AND app.family_alliance_assertion_has_completion(a.id, $1, $2, app_account_id(), $4)
        AND (a.valid_from IS NULL OR a.valid_from <= now())
        AND (a.valid_until IS NULL OR a.valid_until > now())
        AND NOT EXISTS (
          SELECT 1 FROM assertions successor WHERE successor.supersedes_id = a.id
        )
      ORDER BY a.recorded_at ASC, a.id ASC`,
    [input.familyId, input.caseId, input.actorPersonId, input.sourceKey, `DUFA:v1:${input.sourceKey}:`]
  );
  return rows;
}

/** Read one family-alliance original through the Evidence source and purpose checks. */
export async function getFamilyAllianceSceneEvidenceText(
  tx: Tx,
  input: {
    familyId: string;
    caseId: string;
    actorAccountId: string;
    actorPersonId: string;
    sourceKey: string;
    assertionId: string;
  }
): Promise<string | null> {
  return getFamilyAllianceStatementBody(tx, input);
}

export async function listCurrentDigitalUseTargetStatements(
  tx: Tx, caseId: string, targetPersonId: string
): Promise<SceneEvidenceStatementRow[]> {
  const rows = await listCurrentSceneEvidenceStatements(tx, caseId, 'DUA:v1:');
  return rows.filter((row) => row.subject_person_id === targetPersonId);
}




/**
 * Inputs for the two published intake question reads. One statement keeps
 * the Scene and recovery Evidence on the same RLS snapshot, even at RC.
 */
export async function readIntakeQuestionSceneSnapshot(tx: Tx, caseId: string) {
  type Node = Omit<SceneNodeStateRow, 'entered_at' | 'completed_at'> & {
    entered_at: string; completed_at: string | null;
  };
  type Artifact = Omit<SceneArtifactRow, 'created_at'> & { created_at: string };
  type Target = Omit<DigitalUseTargetItemRow, 'created_at' | 'superseded_at'> & {
    created_at: string; superseded_at: null;
  };
  type Evidence = Omit<SceneEvidenceStatementRow, 'recorded_at'> & { recorded_at: string };
  const { rows: [snapshot] } = await tx.query<{
    caseRow: SceneCaseRow;
    targetPersonId: string | null;
    actorPersonId: string | null;
    nodes: Node[];
    artifacts: Artifact[];
    targets: Target[];
    evidence: Evidence[];
  }>(
    `WITH selected_case AS (
       SELECT id, family_id, status, phase, is_primary, version FROM cases WHERE id = $1
     ), scene_nodes AS MATERIALIZED (
       SELECT ${NODE_COLUMNS} FROM scene_node_states WHERE case_id = $1
     ), assessment_target AS (
       SELECT target_person_id FROM digital_use_assessment_context WHERE case_id = $1
     )
     SELECT to_jsonb(c) AS "caseRow",
       (SELECT target_person_id FROM assessment_target) AS "targetPersonId",
       app_person_id() AS "actorPersonId",
       COALESCE((SELECT jsonb_agg(n ORDER BY n.entered_at, n.node_code) FROM scene_nodes n), '[]') AS nodes,
       COALESCE((SELECT jsonb_agg(a ORDER BY a.created_at, a.id) FROM (
         SELECT ${ARTIFACT_COLUMNS} FROM scene_artifacts WHERE case_id = $1
       ) a), '[]') AS artifacts,
       COALESCE((SELECT jsonb_agg(t ORDER BY t.target_code) FROM (
         SELECT id, family_id, case_id, scene_package_version, target_code,
           selection_revision, revision, selected, concrete_target_text,
           feasibility_payload, progress_payload, progress_evidence_refs,
           help_history_refs, source_refs, created_by_person_id, supersedes_id,
           superseded_at, created_at
         FROM digital_use_target_items WHERE case_id = $1 AND superseded_at IS NULL
       ) t), '[]') AS targets,
       COALESCE((SELECT jsonb_agg(e ORDER BY e.recorded_at, e.id) FROM (
         SELECT ${SCENE_STATEMENT_COLUMNS}
         FROM assertions a
         WHERE a.case_id = $1
           AND a.subject_person_id = (SELECT target_person_id FROM assessment_target)
           AND a.content LIKE 'DUA:v1:%'
           AND (a.family_alliance_source_key IS NULL OR NOT starts_with(a.content, $2))
           AND ${CURRENT_STATEMENT_PREDICATE}
           AND EXISTS (SELECT 1 FROM scene_nodes
             WHERE node_code IN ('01002', '01003') AND status = 'IN_PROGRESS'
               AND 'INTEGRATED_TRIAGE_INSUFFICIENT' = ANY(branch_reason_codes))
       ) e), '[]') AS evidence
     FROM selected_case c`,
    [caseId, FAMILY_ALLIANCE_BODY_MARKER_PREFIX],
  );
  if (!snapshot) return null;
  return {
    ...snapshot,
    nodes: snapshot.nodes.map((node) => ({
      ...node, entered_at: new Date(node.entered_at),
      completed_at: node.completed_at === null ? null : new Date(node.completed_at),
    })),
    artifacts: snapshot.artifacts.map((artifact) => ({
      ...artifact, created_at: new Date(artifact.created_at),
    })),
    targets: snapshot.targets.map((target) => ({ ...target, created_at: new Date(target.created_at) })),
    evidence: snapshot.evidence.map((item) => ({ ...item, recorded_at: new Date(item.recorded_at) })),
  };
}

export async function getSceneEvidenceText(
  tx: Tx,
  input: { caseId: string; ref: StoredEvidenceRef }
): Promise<string | null> {
  if (input.ref.type === 'DIALOGUE_MESSAGE') {
    const { rows } = await tx.query<{ content: string }>(
      `SELECT content FROM dialogue_messages WHERE id = $1 AND case_id = $2`,
      [input.ref.id, input.caseId]
    );
    return rows[0]?.content ?? null;
  }
  if (input.ref.type === 'ASSERTION') {
    const { rows } = await tx.query<{ content: string }>(
      `SELECT content FROM assertions
        WHERE id = $1 AND case_id = $2
          AND kind = 'STATEMENT'
          AND (family_alliance_source_key IS NULL OR NOT starts_with(content, $3))
          AND (valid_from IS NULL OR valid_from <= now())
          AND (valid_until IS NULL OR valid_until > now())
          AND NOT EXISTS (
            SELECT 1 FROM assertions successor WHERE successor.supersedes_id = assertions.id
          )`,
      [input.ref.id, input.caseId, FAMILY_ALLIANCE_BODY_MARKER_PREFIX]
    );
    return rows[0]?.content ?? null;
  }
  return null;
}
