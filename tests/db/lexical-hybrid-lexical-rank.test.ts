import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { Client, type PoolClient } from 'pg';
import { expect, it, vi } from 'vitest';
import { rankLexical } from '../../apps/server/api/src/ai/lexical-hybrid-retrieval/lexical-rank.js';
import corpus from '../fixtures/pg-jieba-readiness/corpus-manifest.json';
import lexicon from '../fixtures/pg-jieba-readiness/lexicon-manifest.json';

const dictionary = lexicon.loaded_user_dict;
const term = lexicon.primary_differential_term;
const chunks = [{ chunkId: 'id', text: term }];
const config = { has_extension: true, has_config: true, dictionary };
const result = { chunk_id: 'id', score: 0.1 };

it('validates query, dictionary and admitted rows before database work', async () => {
  const query = vi.fn();
  const client = { query } as unknown as Pick<PoolClient, 'query'>;
  await expect(rankLexical(client, ' ', chunks, dictionary)).rejects.toThrow();
  await expect(rankLexical(client, term, chunks, ' ')).rejects.toThrow();
  for (const invalid of [[...chunks, ...chunks], [{ chunkId: ' ', text: term }], [{ chunkId: 'id', text: ' ' }]]) {
    await expect(rankLexical(client, term, invalid, dictionary)).rejects.toThrow();
  }
  expect(query).not.toHaveBeenCalled();
});

it('distinguishes configuration and database failures from genuine zero matches', async () => {
  const query = vi.fn().mockResolvedValueOnce({ rows: [config] }).mockResolvedValueOnce({ rows: [] });
  const client = { query } as unknown as Pick<PoolClient, 'query'>;
  expect(await rankLexical(client, term, chunks, dictionary)).toEqual([]);
  for (const invalid of [{ ...config, has_extension: false }, { ...config, has_config: false }, { ...config, dictionary: 'wrong' }]) {
    query.mockResolvedValueOnce({ rows: [invalid] });
    await expect(rankLexical(client, term, chunks, dictionary)).rejects.toThrow();
  }
  expect(query).toHaveBeenCalledTimes(5);
  const failure = new Error('database unavailable');
  query.mockResolvedValueOnce({ rows: [config] }).mockRejectedValueOnce(failure);
  await expect(rankLexical(client, term, chunks, dictionary)).rejects.toBe(failure);
});

it('rejects duplicate, foreign, nonfinite and over-window database rows', async () => {
  const query = vi.fn();
  const client = { query } as unknown as Pick<PoolClient, 'query'>;
  for (const rows of [
    [result, result], [{ ...result, chunk_id: 'foreign' }],
    [{ ...result, score: Number.NaN }], [{ ...result, score: -1 }],
    Array.from({ length: 21 }, () => result),
  ]) {
    query.mockResolvedValueOnce({ rows: [config] }).mockResolvedValueOnce({ rows });
    await expect(rankLexical(client, term, chunks, dictionary)).rejects.toThrow();
  }
});

const live = process.env.S25_LEXICAL_PG_VERIFY === '1' ? it : it.skip;
const fixture = resolve('tests/fixtures/pg-jieba-readiness');
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const execute = promisify(execFile);
async function docker(args: string[], timeout = 10_000, variables?: Record<string, string>) {
  const { stdout } = await execute('docker', args, {
    encoding: 'utf8', timeout,
    env: variables ? { ...process.env, ...variables } : process.env,
  });
  return stdout.trim();
}

live('ranks only admitted rows on isolated PG18 with both extensions and the verified dictionary', async () => {
  const tag = 'xiaoshuyin-s25:' + randomUUID();
  const containers: string[] = [];
  const names: string[] = [];
  const volumes: string[] = [];
  const clients: Client[] = [];
  const password = randomUUID();
  const probe = corpus.documents.find(({ doc_id }) => doc_id === lexicon.primary_differential_probe_doc_id)!;
  expect(sha256(probe.text)).toBe(probe.sha256);

  async function start(userDictionary: string) {
    const name = 'xsy-s25-' + randomUUID();
    names.push(name);
    const id = await docker(['run', '-d', '--name', name, '-p', '127.0.0.1::5432',
      '-e', 'POSTGRES_PASSWORD', '-e', 'POSTGRES_MIGRATOR_PASSWORD', '-e', 'POSTGRES_APP_PASSWORD',
      '-v', resolve('db/init/01-roles.sh') + ':/docker-entrypoint-initdb.d/01-roles.sh:ro',
      '-v', resolve('db/init/02-pgvector.sh') + ':/docker-entrypoint-initdb.d/02-pgvector.sh:ro',
      tag, '-c', 'shared_preload_libraries=pg_jieba', '-c', 'pg_jieba.user_dict=' + userDictionary], 10_000, {
      POSTGRES_PASSWORD: password, POSTGRES_MIGRATOR_PASSWORD: password, POSTGRES_APP_PASSWORD: password,
    });
    containers.push(id);
    const mounts = JSON.parse(await docker(['inspect', '--format', '{{json .Mounts}}', id])) as
      { Type: string; Name?: string }[];
    volumes.push(...mounts.flatMap((mount) => mount.Type === 'volume' && mount.Name ? [mount.Name] : []));
    const port = Number((await docker(['port', id, '5432/tcp'])).split(':').at(-1));
    const deadline = Date.now() + 40_000;
    async function connect(user: string) {
      const client = new Client({ host: '127.0.0.1', port, user, password, database: 'postgres',
        connectionTimeoutMillis: 1000, statement_timeout: 3000, query_timeout: 4000 });
      clients.push(client);
      await client.connect();
      return client;
    }
    let admin: Client;
    for (;;) {
      try {
        admin = await connect('postgres');
        break;
      } catch (error) {
        await clients.pop()?.end();
        if (Date.now() >= deadline) throw error;
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 300));
      }
    }
    await admin.query('CREATE EXTENSION pg_jieba');
    return { id, admin, runtime: await connect('xiaoshuyin_app') };
  }

  async function tokens(runtime: Client) {
    const { rows } = await runtime.query(
      "SELECT tsvector_to_array(to_tsvector('public.jiebacfg', $1)) AS terms, to_tsvector('public.jiebacfg', $1) @@ plainto_tsquery('public.jiebacfg', $2) AS matches",
      [probe.text, term]);
    expect(rows[0].matches).toBe(true);
    return rows[0].terms as string[];
  }

  try {
    try {
      await docker(['info', '--format', '{{.ServerVersion}}']);
      await docker(['build', '-q', '-t', tag, fixture], 300_000);
    } catch (error) {
      throw new Error('NOT_VERIFIED: isolated Docker image unavailable', { cause: error });
    }
    const image = await docker(['image', 'inspect', '--format', '{{.Id}}', tag]);
    const baseline = await start(lexicon.baseline_user_dict);
    const loaded = await start(dictionary);
    expect(await tokens(baseline.runtime)).not.toContain(term);
    expect(await tokens(loaded.runtime)).toContain(term);
    const hash = (await docker(['exec', loaded.id, 'sh', '-c',
      'sha256sum "$(pg_config --sharedir)/tsearch_data/xiaoshuyin_022_test.dict"'])).split(/\s/)[0];
    expect(hash).toBe(lexicon.dictionary_sha256);

    const { rows: [environment] } = await loaded.runtime.query(`
      SELECT current_user AS role, current_setting('server_version_num') AS version,
        current_setting('pg_jieba.user_dict') AS dictionary,
        '[1,0]'::vector <-> '[0,0]'::vector AS distance,
        (SELECT jsonb_object_agg(extname, extversion) FROM pg_extension
          WHERE extname IN ('pg_jieba', 'vector')) AS extensions,
        rolsuper, rolbypassrls,
        pg_has_role('xiaoshuyin_migrator', 'MEMBER') AS migrator,
        pg_has_role(nspowner, 'MEMBER') AS owner,
        has_schema_privilege(current_user, 'public', 'CREATE') AS ddl
      FROM pg_roles CROSS JOIN pg_namespace WHERE rolname = current_user AND nspname = 'public'
    `);
    expect(environment).toMatchObject({ role: 'xiaoshuyin_app', distance: 1, dictionary,
      extensions: { vector: expect.any(String), pg_jieba: expect.any(String) },
      rolsuper: false, rolbypassrls: false, migrator: false, owner: false, ddl: false });
    expect(Math.floor(Number(environment.version) / 10_000)).toBe(18);
    expect((await loaded.admin.query("SELECT current_user AS role FROM pg_roles WHERE rolname = 'xiaoshuyin_migrator'")).rows)
      .toEqual([{ role: 'postgres' }]);
    await loaded.runtime.query('BEGIN');
    await expect(loaded.runtime.query('CREATE TABLE public.s25_permission_probe (id integer)'))
      .rejects.toMatchObject({ code: '42501' });
    await loaded.runtime.query('ROLLBACK');

    // Synthetic non-personal text made from the approved local 022 fixture and term.
    const admitted = [
      { chunkId: 'best', text: term + ' ' + term },
      ...Array.from({ length: 21 }, (_, i) => ({ chunkId: 'tie-' + String(i).padStart(2, '0'), text: probe.text })).reverse(),
    ];
    const excluded = { chunkId: 'excluded', text: Array(5).fill(term).join(' ') };
    await loaded.runtime.query('BEGIN');
    const oracle = [];
    for (const { chunkId, text } of [...admitted, excluded]) {
      const { rows: [row] } = await loaded.runtime.query(`
        SELECT document @@ needle AS matches, ts_rank_cd(document, needle, 0) AS score
        FROM (SELECT to_tsvector('public.jiebacfg', $2) AS document,
          plainto_tsquery('public.jiebacfg', $1) AS needle) AS independent_probe
      `, [term, text]);
      if (row.matches) oracle.push({ chunkId, score: row.score as number });
    }
    oracle.sort((a, b) => b.score - a.score || Buffer.compare(Buffer.from(a.chunkId), Buffer.from(b.chunkId)));
    expect(oracle.slice(0, 4).map(({ chunkId }) => chunkId)).toEqual(['excluded', 'best', 'tie-00', 'tie-01']);
    expect(oracle[1]!.score).toBeGreaterThan(oracle[2]!.score);
    expect(oracle[2]!.score).toBe(oracle[3]!.score);
    const expected = oracle.filter(({ chunkId }) => chunkId !== excluded.chunkId).slice(0, 20)
      .map((row, i) => ({ ...row, rank: i + 1 }));
    expect(expected).toHaveLength(20);
    expect(await rankLexical(loaded.runtime, term, admitted, dictionary)).toEqual(expected);
    expect(await rankLexical(loaded.runtime, '火星飞船', admitted, dictionary)).toEqual([]);
    expect(await rankLexical(loaded.runtime, '。', admitted, dictionary)).toEqual([]);
    expect(await rankLexical(loaded.runtime, term, [], dictionary)).toEqual([]);
    await expect(rankLexical(loaded.runtime, term, admitted, lexicon.baseline_user_dict)).rejects.toThrow();
    await expect(loaded.runtime.query('SELECT 1 / 0')).rejects.toMatchObject({ code: '22012' });
    await expect(rankLexical(loaded.runtime, term, admitted, dictionary)).rejects.toMatchObject({ code: '25P02' });
    await loaded.runtime.query('ROLLBACK');
    console.info('S25 PG18 evidence', { image, environment, hash, baseline: lexicon.baseline_user_dict,
      probe: probe.doc_id, corpusSha256: sha256(JSON.stringify([...admitted, excluded])), ranked: expected.length });
  } finally {
    const cleanupErrors: unknown[] = [];
    for (const client of clients) {
      try { await client.end(); } catch (error) { cleanupErrors.push(error); }
    }
    for (const name of names) {
      try {
        const remaining = await docker(['ps', '-aq', '--filter', 'name=^/' + name + '$']);
        if (remaining) await docker(['rm', '-fv', remaining]);
        expect(await docker(['ps', '-aq', '--filter', 'name=^/' + name + '$'])).toBe('');
      } catch (error) { cleanupErrors.push(error); }
    }
    for (const volume of volumes) {
      try {
        expect(await docker(['volume', 'ls', '-q', '--filter', 'name=^' + volume + '$'])).toBe('');
      } catch (error) { cleanupErrors.push(error); }
    }
    try {
      if (await docker(['image', 'ls', '-q', tag])) await docker(['image', 'rm', tag]);
      expect(await docker(['image', 'ls', '-q', tag])).toBe('');
    } catch (error) { cleanupErrors.push(error); }
    if (cleanupErrors.length) throw new AggregateError(cleanupErrors, 'S25 isolated PostgreSQL cleanup failed');
    console.info('S25 cleanup verified', { containers, volumes });
  }
});
