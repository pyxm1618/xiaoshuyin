import type { ScenePackageProfessionalKnowledgeRef } from '@xiaoshuyin/domain';
import type { PoolClient } from 'pg';

export function normalizeSceneKnowledgeRefs(
  refs: readonly ScenePackageProfessionalKnowledgeRef[],
): readonly ScenePackageProfessionalKnowledgeRef[] {
  const unique = new Map<string, ScenePackageProfessionalKnowledgeRef>();
  for (const ref of refs) {
    const knowledgeId = ref.knowledgeId.toLowerCase();
    const key = JSON.stringify([knowledgeId, ref.semanticVersion]);
    const previous = unique.get(key);
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(knowledgeId) ||
        ref.semanticVersion.trim().length === 0 || ref.semanticVersion !== ref.semanticVersion.trim() ||
        !/^[0-9a-f]{64}$/.test(ref.contentHash) ||
        !/^[0-9a-f]{64}$/.test(ref.sourceSetHash) ||
        (previous && (previous.contentHash !== ref.contentHash || previous.sourceSetHash !== ref.sourceSetHash))) {
      throw Object.assign(new Error('SCENE_KNOWLEDGE_BINDING_INVALID'), {
        statusCode: 503,
        code: 'DEPENDENCY_UNAVAILABLE',
        dependency: 'SCENE_KNOWLEDGE_BINDING',
      });
    }
    unique.set(key, {
      knowledgeId,
      semanticVersion: ref.semanticVersion,
      contentHash: ref.contentHash,
      sourceSetHash: ref.sourceSetHash,
    });
  }
  return [...unique.values()];
}

export async function listExactSceneKnowledgeVersionIds(
  tx: Pick<PoolClient, 'query'>,
  refs: readonly ScenePackageProfessionalKnowledgeRef[],
): Promise<readonly string[]> {
  const exactRefs = normalizeSceneKnowledgeRefs(refs);
  if (exactRefs.length === 0) return [];

  const { rows } = await tx.query<{ id: string }>(
    `SELECT DISTINCT v.id
       FROM jsonb_to_recordset($1::jsonb)
         AS ref("knowledgeId" uuid, "semanticVersion" text, "contentHash" text, "sourceSetHash" text)
       JOIN professional_knowledge_versions v
         ON v.knowledge_id = ref."knowledgeId"
        AND v.semantic_version = ref."semanticVersion"
        AND v.content_hash = ref."contentHash"
        AND v.source_set_hash = ref."sourceSetHash"
      ORDER BY v.id`,
    [JSON.stringify(exactRefs)],
  );
  return rows.map(({ id }) => id);
}
