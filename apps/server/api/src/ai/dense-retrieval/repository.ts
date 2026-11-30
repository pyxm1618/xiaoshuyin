import { isDeepStrictEqual } from 'node:util';
import type { ScenePackageProfessionalKnowledgeRef } from '@xiaoshuyin/domain';
import type { PoolClient } from 'pg';
import type { ProviderModelEchoStatus } from '../embedding/index.js';
import { normalizeDenseVector, type KnowledgeChunk } from './projection.js';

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

type ProjectionIdentity = {
  readonly versionId: string;
  readonly contentHash: string;
  readonly sourceSetHash: string;
  readonly configFingerprint: string;
  readonly modelId: string;
  readonly modelRevision: string;
  readonly dimension: number;
};

export type DenseProjectionChunk = Pick<KnowledgeChunk, 'pointer' | 'pointerHash' | 'chunkHash'> & {
  readonly vector: readonly number[];
  readonly requestId: string;
  readonly modelEcho: ProviderModelEchoStatus;
};

export async function persistDenseProjection(
  tx: Pick<PoolClient, 'query'>,
  identity: ProjectionIdentity,
  chunks: readonly DenseProjectionChunk[],
): Promise<readonly string[]> {
  const ids: string[] = [];
  for (const chunk of chunks) {
    const key = [
      identity.versionId, identity.contentHash, identity.sourceSetHash,
      chunk.pointerHash, chunk.chunkHash, identity.configFingerprint,
    ];
    await tx.query(
      `INSERT INTO knowledge_embeddings
         (knowledge_version_id,content_hash,source_set_hash,chunk_pointer_hash,chunk_hash,config_fingerprint,
          chunk_scheme,chunk_pointer,embedding_capability,configured_model_id,configured_model_revision,
          dense_dimension,embedding_role,embedding,provider_model_echo,observed_response_envelope,generation_request_ref)
        VALUES ($1,$2,$3,$4,$5,$6,'v1',$7,'020',$8,$9,$10,'document',$11::vector,$12,'HTTP_OUTPUT_WRAPPED',$13)
        ON CONFLICT (knowledge_version_id,content_hash,source_set_hash,chunk_scheme,chunk_pointer_hash,chunk_hash,config_fingerprint)
        DO NOTHING`,
      [...key, chunk.pointer, identity.modelId, identity.modelRevision, identity.dimension,
        JSON.stringify(chunk.vector), chunk.modelEcho, chunk.requestId],
    );
    const { rows: [stored] } = await tx.query<{
      id: string;
      chunk_pointer: string;
      embedding_capability: string;
      configured_model_id: string;
      configured_model_revision: string;
      dense_dimension: number;
      embedding_role: string;
      embedding: string;
      observed_response_envelope: string;
    }>(
      `SELECT id,chunk_pointer,embedding_capability,configured_model_id,configured_model_revision,
              dense_dimension,embedding_role,embedding::text,observed_response_envelope
         FROM knowledge_embeddings
        WHERE knowledge_version_id=$1 AND content_hash=$2 AND source_set_hash=$3
          AND chunk_pointer_hash=$4 AND chunk_hash=$5 AND config_fingerprint=$6 AND chunk_scheme='v1'`,
      key,
    );
    if (!stored || stored.chunk_pointer !== chunk.pointer || stored.embedding_capability !== '020' ||
        stored.configured_model_id !== identity.modelId || stored.configured_model_revision !== identity.modelRevision ||
        stored.dense_dimension !== identity.dimension || stored.embedding_role !== 'document' ||
        stored.observed_response_envelope !== 'HTTP_OUTPUT_WRAPPED' ||
        !isDeepStrictEqual(normalizeDenseVector(JSON.parse(stored.embedding), identity.dimension), chunk.vector)) {
      throw Object.assign(new Error('DENSE_PROJECTION_CONFLICT'), { code: 'CONFLICT' });
    }
    ids.push(stored.id);
  }
  return ids;
}
