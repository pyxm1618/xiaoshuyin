import pg from 'pg';
import type { InterventionDefinitionRecord } from '@xiaoshuyin/domain';
import { randomUUID } from 'node:crypto';
import { createAdminPool } from '../setup/db.js';
import { interventionSemantic, TEST_ONLY_QUALIFICATION_PROVIDER } from './intervention.js';
import { submitCompiledIntervention } from '../../apps/server/api/src/services/intervention-release-verification.js';
import { protectDefinitionCreation } from '../../apps/server/api/src/services/professional-knowledge.js';

export const admin = createAdminPool();
export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
export async function closePools() {
  await Promise.all([admin.end(), pool.end()]);
}
export async function actor() {
  const {
    rows: [staff],
  } = await admin.query<{ accountId: string; personId: string; assignmentId: string }>(
    `
    WITH a AS (INSERT INTO accounts(wechat_openid) VALUES ($1) RETURNING id),
    p AS (INSERT INTO persons(account_id,created_by_account_id) SELECT id,id FROM a RETURNING id,account_id)
    INSERT INTO staff_assignments(account_id,person_id,capability,scope_type,granted_by_account_id)
    SELECT account_id,id,'PROFESSIONAL_REVIEW','GLOBAL',account_id FROM p
    RETURNING account_id AS "accountId", person_id AS "personId", id AS "assignmentId"`,
    [randomUUID()]
  );
  return staff!;
}
export async function creation() {
  const author = await actor();
  const semantic = interventionSemantic();
  const identity = {
    sceneId: 'DIGITAL_USE',
    interventionCode: 'TEST_RD_' + randomUUID().slice(0, 8).toUpperCase(),
    version: 1,
  };
  const command = { ...identity, actor: author, semantic, idempotencyKey: randomUUID() };
  const submit = (protectedWrite = true) =>
    submitCompiledIntervention(
      pool,
      command,
      {
        ...identity,
        status: 'COMPLETE',
        sources: [{ ref: 'TEST_SOURCE:v1', kind: 'DEFINITION', fields: semantic }],
      },
      protectedWrite
        ? protectDefinitionCreation(TEST_ONLY_QUALIFICATION_PROVIDER)
        : TEST_ONLY_QUALIFICATION_PROVIDER
    );
  return { author, submit, command };
}

export async function successor(
  parent: InterventionDefinitionRecord,
  author: Awaited<ReturnType<typeof actor>>,
  protectedWrite = true
) {
  const identity = {
    sceneId: parent.sceneId,
    interventionCode: parent.interventionCode,
    version: parent.version + 1,
  };
  const semantic = interventionSemantic({ rationale: 'TEST_SUCCESSOR' });
  const predecessor = {
    id: parent.id,
    version: parent.version,
    contentHash: parent.contentHash,
    expectedRevision: parent.revision,
  };
  return submitCompiledIntervention(
    pool,
    { ...identity, semantic, actor: author, idempotencyKey: randomUUID(), predecessor },
    {
      ...identity,
      status: 'COMPLETE',
      sources: [{ ref: 'TEST_SOURCE:v1', kind: 'DEFINITION', fields: semantic }],
    },
    protectedWrite
      ? protectDefinitionCreation(TEST_ONLY_QUALIFICATION_PROVIDER)
      : TEST_ONLY_QUALIFICATION_PROVIDER
  );
}
