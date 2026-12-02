import type pg from 'pg';
import { z } from 'zod';
import { DialogueRunReceiptResponse } from '@xiaoshuyin/contracts';

const persistedRun = DialogueRunReceiptResponse.extend({ case_id: z.uuid() });
const receiptColumns = `case_id, message_id, id AS run_id, true AS persisted,
  status AS state, error_code`;

export async function recordFailedDialogueRun(
  tx: pg.PoolClient,
  input: {
    messageId: string;
    familyId: string;
    caseId: string;
    accountId: string;
    personId: string;
    caseVersion: number;
  }
) {
  const { rows } = await tx.query(
    `INSERT INTO public.ai_runs
       (message_id, family_id, case_id, actor_account_id, actor_person_id, case_version,
        purpose, status, error_code)
     VALUES ($1, $2, $3, $4, $5, $6, 'FAMILY_MANAGEMENT', 'FAILED', 'DIALOGUE_RUNTIME_UNAVAILABLE')
     RETURNING ${receiptColumns}`,
    [input.messageId, input.familyId, input.caseId, input.accountId, input.personId, input.caseVersion]
  );
  const { case_id: caseId, ...receipt } = persistedRun.parse(rows[0]);
  if (caseId !== input.caseId) throw new Error('Dialogue run source Case changed during admission');
  return receipt;
}

export async function readDialogueRun(tx: pg.PoolClient, runId: string) {
  const { rows } = await tx.query(
    `SELECT ${receiptColumns} FROM public.ai_runs WHERE id = $1`,
    [runId]
  );
  if (!rows[0]) return null;
  const { case_id: caseId, ...receipt } = persistedRun.parse(rows[0]);
  return { caseId, receipt };
}
