import { createHash } from 'node:crypto';
import { retrieveCandidateBContext, type CandidateBDatabase } from '../dense-retrieval/index.js';
import { rankLexical } from './lexical-rank.js';
import { fuseRankings } from './rrf.js';

type OwnerInput = Parameters<typeof retrieveCandidateBContext>[0];
type LexicalBinding = Readonly<{ dictionarySetting: string; dictionarySha256: string }>;
type RetrievalInput = Omit<OwnerInput, 'candidateB'> & { readonly lexicalBinding: LexicalBinding };

async function readLexicalBinding(db: CandidateBDatabase) {
  const { rows: [receipt] } = await db.query<{
    extension: string;
    extensionVersion: string;
    configuration: string;
    dictionarySetting: string | null;
  }>(`
    SELECT ext.extname AS extension, ext.extversion AS "extensionVersion",
           ns.nspname || '.' || cfg.cfgname AS configuration,
           current_setting('pg_jieba.user_dict', true) AS "dictionarySetting"
    FROM pg_catalog.pg_extension ext
    CROSS JOIN pg_catalog.pg_ts_config cfg
    JOIN pg_catalog.pg_namespace ns ON ns.oid = cfg.cfgnamespace
    WHERE ext.extname = 'pg_jieba' AND ns.nspname = 'public' AND cfg.cfgname = 'jiebacfg'
  `);
  return receipt?.dictionarySetting ? { ...receipt, dictionarySetting: receipt.dictionarySetting } : null;
}

/** Assemble the fixed server-side Candidate B operations using a verified deployment binding. */
export function retrieveLexicalHybridContext(input: RetrievalInput) {
  const { lexicalBinding, ...ownerInput } = input;
  const dictionarySetting = lexicalBinding?.dictionarySetting;
  return retrieveCandidateBContext({
    ...ownerInput,
    candidateB: {
      get config() {
        return { extension: 'pg_jieba', configuration: 'public.jiebacfg',
          dictionarySetting: lexicalBinding?.dictionarySetting,
          dictionarySha256: lexicalBinding?.dictionarySha256 };
      },
      readLexicalBinding,
      async select(db, { attemptId, query, corpus, denseRanking }) {
        const identities = new Map(corpus.map(chunk => [chunk.id, createHash('sha256').update(JSON.stringify([
          chunk.id, chunk.knowledgeId, chunk.versionId, chunk.revision, chunk.semanticVersion,
          chunk.contentHash, chunk.sourceSetHash, chunk.pointer, chunk.pointerHash, chunk.chunkHash,
          chunk.sources.map(source => [source.sourceRef, source.sourceVersion, source.sourceHash, source.locator]),
        ])).digest('hex')]));
        if (identities.size !== corpus.length || denseRanking.length !== Math.min(20, corpus.length)) {
          throw new Error('Invalid Candidate B coverage');
        }
        const ranked = await rankLexical(db, query, corpus.map(({ id, text }) => ({ chunkId: id, text })), dictionarySetting);
        const entry = (chunkId: string, rank: number) => {
          const identityDigest = identities.get(chunkId);
          if (!identityDigest) throw new Error('Candidate B identity is not admitted');
          return { chunkId, identityDigest, rank };
        };
        const fused = fuseRankings(
          { attemptId, entries: denseRanking.map(({ id }, index) => entry(id, index + 1)) },
          { attemptId, entries: ranked.map(({ chunkId, rank }) => entry(chunkId, rank)) },
        );
        return { attemptId, ids: fused.map(({ chunkId }) => chunkId) };
      },
    },
  });
}
