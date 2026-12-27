/**
 * Slice 3 internal Message command writer (AUD-II-001).
 *
 * This module is an explicit *internal* seam for the approved public route
 * `POST /api/v1/cases/:id/messages`. It is deliberately NOT re-exported from
 * `packages/domain/src/index.ts`, so the production Evidence public writer
 * surface stays exactly the four frozen writers:
 *
 *   recordStatement / recordHypothesis / recordObservation / assignConflictGroup
 *
 * The server route imports this module by its package-internal path; it never
 * becomes a public package capability.
 */

import type { InitialStatementProvenance, Tx } from '../repository.js';
import {
  getDialogueMessageById,
  insertAuditEvent,
  insertDialogueMessage,
  isFamilyMember,
} from '../repository.js';
import {
  EvidenceDomainError,
  type EvidenceWriteContext,
  type EvidenceWriteResult,
} from '../evidence.js';

export { getDialogueMessageReceipt, hasInitialProblemStatement } from '../repository.js';

function assertValidContent(content: unknown): void {
  if (
    typeof content !== 'string' ||
    content.length < 1 ||
    content.length > 8000 ||
    content.trim().length === 0
  ) {
    throw new EvidenceDomainError('EVIDENCE_CONTENT_INVALID');
  }
}

/**
 * Insert the raw Case message and its `MESSAGE_RECORDED` audit event inside the
 * caller's authorized transaction. `recorded_at` remains server-owned.
 */
export async function recordDialogueMessage(
  tx: Tx,
  ctx: EvidenceWriteContext,
  content: string,
  initialStatement?: InitialStatementProvenance
): Promise<EvidenceWriteResult> {
  assertValidContent(content);
  if (!(await isFamilyMember(tx, ctx.familyId, ctx.actorPersonId))) {
    throw new EvidenceDomainError('EVIDENCE_PERSON_REFERENCE_INVALID');
  }

  const row = await insertDialogueMessage(tx, {
    familyId: ctx.familyId,
    caseId: ctx.caseId,
    actorAccountId: ctx.actorAccountId,
    sourcePersonId: ctx.actorPersonId,
    content,
    ...(initialStatement ? { initialStatement } : {}),
  });

  await insertAuditEvent(
    tx,
    ctx.familyId,
    ctx.actorAccountId,
    'MESSAGE_RECORDED',
    'DIALOGUE_MESSAGE',
    row.id
  );

  return { id: row.id, recordedAt: row.recorded_at };
}
/** The scoped database unit generates the original message, prospective intent
 * and precisely one original MESSAGE_RECORDED audit, together. */
export async function recordFirstGoalBaselineMessage(tx: Tx, ctx: EvidenceWriteContext,
  request: { expectedCaseVersion: number; formulationId: string; formulationVersion: number; content: string }
): Promise<EvidenceWriteResult> {
  assertValidContent(request.content);
  const { rows } = await tx.query<{id: string; recorded_at: Date}>(
    'SELECT id, recorded_at FROM app.record_first_goal_baseline($1,$2,$3,$4,$5)',
    [ctx.caseId,request.expectedCaseVersion,request.formulationId,request.formulationVersion,request.content]);
  const row = rows[0];
  if (!row) throw new Error('Missing original message receipt');
  return {id: row.id, recordedAt: row.recorded_at};
}

/** No raw body, no lists; lookup counts the private intent group before source RLS. */
export async function firstGoalBinding(tx: Tx, caseId: string, formulationId: string,
  version: number, reference: string | null) {
  const { rows } = await tx.query<{disposition: 'BOUND'|'UNAVAILABLE'|'ORDINARY'; source_id:string|null}>(
    'SELECT disposition,source_id FROM app.first_goal_baseline_binding($1,$2,$3,$4)',
    [caseId,formulationId,version,reference]);
  if (rows.length!==1) throw new Error('Invalid first Goal binding envelope');
  return rows[0]!;
}

/** Only after the 003 group and the actual source have been locked and authorized. */
export async function firstGoalOriginal(tx: Tx, ctx: EvidenceWriteContext, id: string) {
  const row = await getDialogueMessageById(tx,id);
  if (!row || row.family_id!==ctx.familyId || row.case_id!==ctx.caseId ||
      row.actor_account_id!==ctx.actorAccountId || row.source_person_id!==ctx.actorPersonId) return null;
  return { messageId:row.id,recordedAt:row.recorded_at.toISOString(),content:row.content };
}
