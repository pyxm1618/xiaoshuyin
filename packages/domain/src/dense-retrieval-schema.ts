import { customType, integer, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

const vector = customType<{ data: readonly number[]; driverData: string }>({
  dataType: () => 'vector',
  toDriver: (embedding) => JSON.stringify(embedding),
  fromDriver: (embedding) => JSON.parse(embedding) as number[],
});

// Migration 042 owns the foreign key, checks and row-level access.
export const knowledgeEmbeddings = pgTable('knowledge_embeddings', {
  id: uuid('id').default(sql`uuidv7()`).primaryKey(),
  knowledgeVersionId: uuid('knowledge_version_id').notNull(),
  contentHash: text('content_hash').notNull(),
  sourceSetHash: text('source_set_hash').notNull(),
  chunkScheme: text('chunk_scheme').notNull(),
  chunkPointer: text('chunk_pointer').notNull(),
  chunkPointerHash: text('chunk_pointer_hash').notNull(),
  chunkHash: text('chunk_hash').notNull(),
  embeddingCapability: text('embedding_capability').notNull(),
  configuredModelId: text('configured_model_id').notNull(),
  configuredModelRevision: text('configured_model_revision').notNull(),
  configFingerprint: text('config_fingerprint').notNull(),
  denseDimension: integer('dense_dimension').notNull(),
  embeddingRole: text('embedding_role').notNull(),
  embedding: vector('embedding').notNull(),
  providerModelEcho: text('provider_model_echo').notNull(),
  observedResponseEnvelope: text('observed_response_envelope').notNull(),
  generationRequestRef: text('generation_request_ref'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  unique('knowledge_embeddings_logical_identity_key').on(
    table.knowledgeVersionId, table.contentHash, table.sourceSetHash, table.chunkScheme,
    table.chunkPointerHash, table.chunkHash, table.configFingerprint,
  ),
]);
