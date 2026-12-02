import type { QueryResult, QueryResultRow } from 'pg';

const WINDOW = 20;
type AdmittedChunk = { chunkId: string; text: string };
type LexicalRank = { chunkId: string; score: number; rank: number };

const CONFIGURATION_SQL = `
  SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_jieba') AS has_extension,
         EXISTS (
           SELECT 1 FROM pg_catalog.pg_ts_config AS configuration
           JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = configuration.cfgnamespace
           WHERE namespace.nspname = 'public' AND configuration.cfgname = 'jiebacfg'
         ) AS has_config,
         current_setting('pg_jieba.user_dict', true) AS dictionary
`;

const RANK_SQL = `
  WITH admitted AS MATERIALIZED (
    SELECT chunk_id, chunk_text FROM unnest($1::text[], $2::text[]) AS chunk(chunk_id, chunk_text)
  ),
  needle AS MATERIALIZED (
    SELECT plainto_tsquery('public.jiebacfg'::regconfig, $3) AS query
  ),
  documents AS (
    SELECT chunk_id, to_tsvector('public.jiebacfg'::regconfig, chunk_text) AS document
    FROM admitted
  )
  SELECT chunk_id, ts_rank_cd(document, query, 0) AS score
  FROM documents CROSS JOIN needle
  WHERE document @@ query
  ORDER BY score DESC, chunk_id COLLATE "C" ASC
  LIMIT $4
`;

export async function rankLexical(
  client: {
    query<Row extends QueryResultRow>(sql: string, values?: unknown[]): Promise<QueryResult<Row>>;
  },
  query: string,
  admittedChunks: readonly AdmittedChunk[],
  expectedDictionary: string,
): Promise<LexicalRank[]> {
  if (typeof query !== 'string' || !query.trim() || query.includes('\0')) {
    throw new Error('Lexical query must be nonblank PostgreSQL text');
  }
  if (typeof expectedDictionary !== 'string' || !expectedDictionary.trim()) {
    throw new Error('Lexical ranking requires a verified dictionary binding');
  }

  const textsById = new Map<string, string>();
  for (const { chunkId, text } of admittedChunks) {
    if (typeof chunkId !== 'string' || !chunkId.trim() || chunkId.includes('\0') ||
        typeof text !== 'string' || !text.trim() || text.includes('\0') || textsById.has(chunkId)) {
      throw new Error('Lexical admission contains an invalid or duplicate chunk');
    }
    textsById.set(chunkId, text);
  }

  const { rows: configurations } = await client.query(CONFIGURATION_SQL);
  const configuration = configurations[0];
  if (configurations.length !== 1 || configuration?.has_extension !== true ||
      configuration.has_config !== true || configuration.dictionary !== expectedDictionary) {
    throw new Error('Lexical ranking could not verify pg_jieba, public.jiebacfg and the expected dictionary');
  }

  const { rows } = await client.query(RANK_SQL, [[...textsById.keys()], [...textsById.values()], query, WINDOW]);
  if (rows.length > WINDOW) throw new Error('Lexical database result exceeds the ranking window');
  const seen = new Set<string>();
  return rows.map(({ chunk_id: chunkId, score }, index) => {
    if (!textsById.has(chunkId) || seen.has(chunkId) || !Number.isFinite(score) || score < 0) {
      throw new Error('Lexical database result contains an invalid identity or score');
    }
    seen.add(chunkId);
    return { chunkId, score, rank: index + 1 };
  });
}
