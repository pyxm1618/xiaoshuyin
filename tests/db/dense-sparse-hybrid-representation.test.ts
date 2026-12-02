import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const image = 'pgvector/pgvector:0.8.7-pg18-trixie@sha256:5895949dfcdf308eb0cd31c950c93c14895c77f33fbedfecf1fa511ab1d4bcd2';
const denseDimension = 1024;
const sparseDimension = 1_000_000_000;
const dense = (x: number, y = 0) => [x, y, ...Array<number>(denseDimension - 2).fill(0)];
type Entry = readonly [index: number, weight: number];
const queryDense = dense(0.5);
const querySparse: Entry[] = [[0, 1], [sparseDimension - 1, 0.125]];
const corpus = [
  ['A', dense(1, 0.125), [[0, 1], [sparseDimension - 1, 0.25]]],
  ['B', dense(1, 1), [[0, -2]]],
  ['C', dense(1, 1), [[0, -3]]],
  ['D', dense(1, 1), [[0, 3]]],
  ['E', dense(0, 1), [[0, 3]]],
  ['F', dense(-1, 1), [[0, 3]]],
  ['G', dense(-1, 2), [[0, 3]]],
  ['OUTSIDE', dense(1), [[0, 100]]],
] as const;
const currentRound = {
  attempt: 'current', queryDigest: 'query-current', admittedSet: 'set-current', config: 'pair-v1',
};
type PairedIdentity = typeof currentRound & { id: string; version: string; content: string; source: string };
const storedPairs = corpus.map<PairedIdentity>(([id]) => ({
  id, ...currentRound, version: id === 'B' ? '2.0' : '1.0', content: 'a'.repeat(64), source: 'b'.repeat(64),
}));
const admitted = storedPairs.slice(0, -1);

describe.runIf(process.env.S26_PAIRED_PG_VERIFY === '1')('T2602 paired PostgreSQL representation', () => {
  let client: Client;

  beforeAll(async () => {
    expect(process.env.PGVECTOR_IMAGE_REF).toBe(image);
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error('T2602 requires the isolated runtime DSN');
    client = new Client({ connectionString });
    await client.connect();
  });

  afterAll(async () => {
    await client?.end();
  });

  it('uses the exact empty PostgreSQL and ordinary runtime role', async () => {
    const { rows } = await client.query(`
      SELECT current_setting('server_version') AS version, current_user AS role, rolsuper, rolbypassrls,
             has_schema_privilege(current_user, 'public', 'CREATE') AS public_create,
             (SELECT extversion FROM pg_extension WHERE extname = 'vector') AS vector,
             (SELECT count(*)::integer FROM pg_tables WHERE schemaname = 'public') AS public_tables
        FROM pg_roles WHERE rolname = current_user
    `);
    expect(rows).toEqual([{
      version: expect.stringMatching(/^18\.6\b/), role: 'xiaoshuyin_app', rolsuper: false,
      rolbypassrls: false, public_create: false, vector: '0.8.7', public_tables: 0,
    }]);
    console.info('S26 database', JSON.stringify(rows[0]));
  });

  it('round-trips Float32 weights and zero-based sparse boundary coordinates', async () => {
    const { rows: [row] } = await client.query(
      'SELECT $1::vector(1024)::text AS dense, $2::sparsevec(1000000000)::text AS sparse',
      [encodeDense(dense(0.1, -0.5)), encodeSparse([[sparseDimension - 1, 0.1], [2, 0], [0, -0.5]])],
    );
    expect(JSON.parse(row.dense).map(Math.fround)).toEqual(dense(Math.fround(0.1), -0.5));
    expect(readSparse(row.sparse)).toEqual([[0, -0.5], [sparseDimension - 1, Math.fround(0.1)]]);
  });

  it('rejects invalid sparse coordinates, repeated coordinates and unsafe weights', () => {
    const invalid: Entry[][] = [[], [[0, 0]], [[0, 0], [0, 1]], [[-1, 1]], [[0.5, 1]],
      [[sparseDimension, 1]], [[Number.MAX_SAFE_INTEGER + 1, 1]], [[0, NaN]], [[0, Infinity]], [[0, 1e100]], [[0, 1e-60]]];
    for (const entries of invalid) expect(() => encodeSparse(entries)).toThrow(/^SPARSE_|^INVALID_FLOAT32$/);
    for (const coordinates of [[0.1], dense(0), dense(Infinity), dense(1e100), dense(1e-60)]) {
      expect(() => encodeDense(coordinates)).toThrow(/^DENSE_|^INVALID_FLOAT32$/);
    }
    expect(() => encodeSparse([[0, '1' as unknown as number]])).toThrow('INVALID_FLOAT32');
  });

  it('distinguishes the raw port cap, exact-scan type cap and index boundary', async () => {
    const entries = (count: number, weight: number): Entry[] => Array.from({ length: count }, (_, index) => [index, weight]);
    await expect(client.query('SELECT $1::sparsevec(1000000000)', [encodeSparse(entries(16_000, 1))])).resolves.toMatchObject({ rowCount: 1 });
    expect(() => encodeSparse(entries(16_001, 1))).toThrow('SPARSE_NNZ');
    const oversized = Array.from({ length: 16_001 }, (_, index) => `${index + 1}:1`).join(',');
    await expect(client.query('SELECT $1::sparsevec(1000000000)', [`{${oversized}}/1000000000`]))
      .rejects.toThrow(/more than 16000 non-zero/);
    expect(() => encodeSparse([...entries(20_000, 0), [20_001, 1]])).toThrow('SPARSE_PORT');
    expect(encodeSparse([...entries(19_999, 0), [20_000, 1]])).toBe('{20001:1}/1000000000');

    await client.query('BEGIN');
    try {
      await client.query('CREATE TEMP TABLE s26_index_probe (v sparsevec(1000000000)) ON COMMIT DROP');
      await client.query('INSERT INTO pg_temp.s26_index_probe VALUES ($1)', [encodeSparse(entries(1000, 1))]);
      await client.query('CREATE INDEX ON pg_temp.s26_index_probe USING hnsw (v sparsevec_ip_ops)');
      await client.query('SAVEPOINT accepted_index');
      await expect(client.query('INSERT INTO pg_temp.s26_index_probe VALUES ($1)', [encodeSparse(entries(1001, 1))]))
        .rejects.toThrow(/more than 1000 non-zero/);
      await client.query('ROLLBACK TO SAVEPOINT accepted_index');
      expect((await client.query('SELECT count(*)::integer AS count FROM pg_temp.s26_index_probe')).rows).toEqual([{ count: 1 }]);
    } finally {
      await client.query('ROLLBACK');
    }
    await expectTempCleanup('s26_index_probe');
  });

  it('ranks the same verified pairs in both top-three windows and rejects incomplete or stale rounds', async () => {
    const rank = (requested: readonly PairedIdentity[]) => rankPaired(client, currentRound, requested);
    await client.query('BEGIN');
    try {
      await client.query(`CREATE TEMP TABLE s26_pair (
        id text PRIMARY KEY, attempt text, query_digest text, admitted_set text,
        version text, content text, source text, config text, dense vector(1024), sparse sparsevec(1000000000)
      ) ON COMMIT DROP`);
      for (const [index, [, coordinates, weights]] of corpus.entries()) {
        const row = storedPairs[index]!;
        await client.query('INSERT INTO pg_temp.s26_pair VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [
          row.id, row.attempt, row.queryDigest, row.admittedSet, row.version, row.content, row.source, row.config,
          encodeDense(coordinates), encodeSparse(weights),
        ]);
      }
      const { rows: pairs } = await client.query(
        'SELECT id, dense::text, sparse::text FROM pg_temp.s26_pair ORDER BY id COLLATE "C"',
      );
      for (const pair of pairs) {
        const fixture = corpus.find(([id]) => id === pair.id)!;
        expect(JSON.parse(pair.dense).map(Math.fround)).toEqual(fixture[1].map(Math.fround));
        expect(readSparse(pair.sparse)).toEqual(fixture[2].map(([index, weight]) => [index, Math.fround(weight)]));
      }
      const { rows: [query] } = await client.query(
        'SELECT $1::vector(1024)::text AS dense, $2::sparsevec(1000000000)::text AS sparse',
        [encodeDense(queryDense), encodeSparse(querySparse)],
      );
      expect(JSON.parse(query.dense).map(Math.fround)).toEqual(queryDense);
      expect(readSparse(query.sparse)).toEqual(querySparse);
      const reference = independentScores(pairs, query);
      const actual = await rank(admitted);
      expect(actual.dense.map(({ id }) => id)).toEqual(['A', 'B', 'C']);
      expect(actual.sparse.map(({ id }) => id)).toEqual(['D', 'E', 'F']);
      for (const branch of ['dense', 'sparse'] as const) {
        const sorted = reference.filter(({ id }) => id !== 'OUTSIDE').sort((a, b) =>
          b[branch] - a[branch] || Buffer.compare(Buffer.from(a.id), Buffer.from(b.id)));
        const outside = reference.find(({ id }) => id === 'OUTSIDE')!;
        expect(outside[branch]).toBeGreaterThan(sorted[0]![branch]);
        actual[branch].forEach(({ id, score }, index) => {
          const target = sorted[index]!;
          expect(id).toBe(target.id);
          const tolerance = branch === 'dense' ? 1e-6 : 1e-6 * Math.max(1, Math.abs(target[branch]));
          expect(Math.abs(score - target[branch])).toBeLessThanOrEqual(tolerance);
        });
      }
      console.info('S26 top-three', JSON.stringify(actual));
      await expect(rank([])).resolves.toEqual({ dense: [], sparse: [] });

      // Each complete alternative row matches its request element exactly.
      // The common verified scope must disqualify the entire mixed set.
      for (const drift of [
        { id: 'HISTORICAL', attempt: 'previous' },
        { id: 'OTHER_QUERY', queryDigest: 'other-query' },
        { id: 'OTHER_SET', admittedSet: 'other-set' },
        { id: 'OTHER_REPRESENTATION', config: 'pair-v0' },
      ]) {
        const other = { ...admitted[0]!, ...drift };
        const inserted = await client.query(`
          INSERT INTO pg_temp.s26_pair
          SELECT $1, $2, $3, $4, version, content, source, $5, dense, sparse
          FROM pg_temp.s26_pair WHERE id = 'A'
          RETURNING id
        `, [other.id, other.attempt, other.queryDigest, other.admittedSet, other.config]);
        expect(inserted.rows).toEqual([{ id: other.id }]);
        await expect(rank([other, ...admitted.slice(1)])).rejects.toThrow('PAIR_INCOMPLETE');
        await expect(rank([other])).rejects.toThrow('PAIR_INCOMPLETE');
      }

      const mismatches = [
        { id: 'MISSING' }, { attempt: 'previous' }, { version: '0.9' },
        { content: 'wrong' }, { source: 'wrong' }, { config: 'other' },
      ];
      for (const mismatch of mismatches) {
        await expect(rank([{ ...admitted[0]!, ...mismatch }, ...admitted.slice(1)]))
          .rejects.toThrow('PAIR_INCOMPLETE');
      }
      await expect(rank([...admitted, admitted[0]!])).rejects.toThrow('PAIR_DUPLICATE');
      await client.query("UPDATE pg_temp.s26_pair SET sparse = NULL WHERE id = 'A'");
      await expect(rank(admitted)).rejects.toThrow('PAIR_INCOMPLETE');
      await client.query("UPDATE pg_temp.s26_pair SET dense = NULL WHERE id = 'B'");
      await expect(rank(admitted.slice(1))).rejects.toThrow('PAIR_INCOMPLETE');
    } finally {
      await client.query('ROLLBACK');
    }
    await expectTempCleanup('s26_pair');
  });

  async function expectTempCleanup(table: string) {
    const { rows } = await client.query('SELECT to_regclass($1) IS NULL AS removed', [`pg_temp.${table}`]);
    expect(rows).toEqual([{ removed: true }]);
    console.info('S26 temporary relation removed', table);
  }
});

function float32(value: number): number {
  const rounded = Math.fround(value);
  if (!Number.isFinite(value) || !Number.isFinite(rounded) || (rounded === 0 && value !== 0)) {
    throw new Error('INVALID_FLOAT32');
  }
  return rounded;
}

function encodeDense(coordinates: readonly number[]): string {
  if (coordinates.length !== denseDimension) throw new Error('DENSE_DIMENSION');
  const weights = coordinates.map(float32);
  if (weights.every((weight) => weight === 0)) throw new Error('DENSE_ZERO');
  return JSON.stringify(weights);
}

function encodeSparse(entries: readonly Entry[]): string {
  if (entries.length > 20_000) throw new Error('SPARSE_PORT');
  const indexes = new Set<number>();
  const nonzero: Entry[] = [];
  for (const [index, weight] of entries) {
    if (!Number.isSafeInteger(index) || index < 0 || index >= sparseDimension || indexes.has(index)) {
      throw new Error('SPARSE_INDEX');
    }
    indexes.add(index);
    const rounded = float32(weight);
    if (rounded !== 0) nonzero.push([index, rounded]);
  }
  if (nonzero.length === 0 || nonzero.length > 16_000) throw new Error('SPARSE_NNZ');
  nonzero.sort(([left], [right]) => left - right);
  return `{${nonzero.map(([index, weight]) => `${index + 1}:${weight}`).join(',')}}/${sparseDimension}`;
}

function readSparse(text: string): Entry[] {
  const parts = text.match(/^\{([^}]+)\}\/1000000000$/);
  if (!parts) throw new Error('Unexpected sparsevec readback');
  return parts[1]!.split(',').map((entry) => {
    const [coordinate, weight] = entry.split(':');
    return [Number(coordinate) - 1, Math.fround(Number(weight))];
  });
}

type Readback = { id: string; dense: string; sparse: string };
type Score = { id: string; score: number };
type Windows = { dense: Score[]; sparse: Score[] };

function independentScores(pairs: Readback[], query: Omit<Readback, 'id'>) {
  const denseWeights: number[] = JSON.parse(query.dense).map(Math.fround);
  const sparseWeights = new Map(readSparse(query.sparse));
  return pairs.map(({ id, dense: coordinates, sparse: weights }) => {
    const values: number[] = JSON.parse(coordinates).map(Math.fround);
    const denseDot = values.reduce((sum, value, i) => sum + value * denseWeights[i]!, 0);
    const sparseDot = readSparse(weights).reduce((sum, [index, weight]) =>
      sum + weight * (sparseWeights.get(index) ?? 0), 0);
    return {
      id,
      dense: denseDot / (Math.hypot(...values) * Math.hypot(...denseWeights)),
      sparse: sparseDot,
    };
  });
}

async function rankPaired(
  client: Client,
  verifiedRound: typeof currentRound,
  requested: readonly PairedIdentity[],
): Promise<Windows> {
  if (new Set(requested.map(({ id }) => id)).size !== requested.length) throw new Error('PAIR_DUPLICATE');
  const { rows } = await client.query<Windows & { complete: boolean }>(`
    WITH requested AS MATERIALIZED (
      SELECT * FROM jsonb_to_recordset($1::jsonb)
        AS r(id text, attempt text, "queryDigest" text, "admittedSet" text,
             version text, content text, source text, config text)
    ), paired AS MATERIALIZED (
      SELECT p.id, p.dense, p.sparse
      FROM requested r
      JOIN pg_temp.s26_pair p USING (id, attempt, version, content, source, config)
      WHERE p.query_digest = r."queryDigest" AND p.admitted_set = r."admittedSet"
        AND p.attempt = $4 AND p.query_digest = $5 AND p.admitted_set = $6 AND p.config = $7
        AND p.dense IS NOT NULL AND p.sparse IS NOT NULL
    ), coverage AS MATERIALIZED (
      SELECT (SELECT count(*) FROM paired) = (SELECT count(*) FROM requested) AS complete
    ), eligible AS MATERIALIZED (
      SELECT paired.* FROM paired CROSS JOIN coverage WHERE coverage.complete
    )
    SELECT complete,
      (SELECT COALESCE(jsonb_agg(d ORDER BY d.score DESC, d.id COLLATE "C"), '[]')
       FROM (SELECT id, 1 - (dense <=> $2::vector(1024)) AS score FROM eligible
             ORDER BY score DESC, id COLLATE "C" LIMIT 3) d) AS dense,
      (SELECT COALESCE(jsonb_agg(s ORDER BY s.score DESC, s.id COLLATE "C"), '[]')
       FROM (SELECT id, -(sparse <#> $3::sparsevec(1000000000)) AS score FROM eligible
             ORDER BY score DESC, id COLLATE "C" LIMIT 3) s) AS sparse
    FROM coverage
  `, [
    JSON.stringify(requested), encodeDense(queryDense), encodeSparse(querySparse),
    verifiedRound.attempt, verifiedRound.queryDigest, verifiedRound.admittedSet, verifiedRound.config,
  ]);
  const result = rows[0];
  if (!result?.complete) throw new Error('PAIR_INCOMPLETE');
  return { dense: result.dense, sparse: result.sparse };
}
