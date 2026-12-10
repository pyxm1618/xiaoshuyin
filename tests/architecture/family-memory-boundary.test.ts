import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

const migration = 'db/migrations/078_family_memory_foundation.sql';
const schema = 'packages/domain/src/family-memory-schema.ts';
const projection = 'db/schema/index.ts';
const service = 'apps/server/api/src/services/family-memory.ts';

const memoryTable = [
  'CREATE TABLE public.derived_memories (',
  '  memory_id uuid NOT NULL,',
  '  version integer NOT NULL,',
  '  family_id uuid NOT NULL,',
  '  case_id uuid NOT NULL,',
  '  PRIMARY KEY (memory_id, version)',
  ');',
].join('\n');
const linkTable = [
  'CREATE TABLE public.memory_source_links (',
  '  memory_id uuid NOT NULL,',
  '  version integer NOT NULL,',
  '  family_id uuid NOT NULL,',
  '  case_id uuid NOT NULL',
  ');',
].join('\n');
const bothTables = `${memoryTable}\n${linkTable}`;
const memoryDeclaration = "export const derivedMemories = pgTable('derived_memories', {});";
const linkDeclaration = "export const memorySourceLinks = pgTable('memory_source_links', {});";
const bothDeclarations = `${memoryDeclaration}\n${linkDeclaration}`;

function probe(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'xsy-family-memory-guard-'));
  try {
    mkdirSync(join(root, 'scripts'));
    copyFileSync(
      join(process.cwd(), 'scripts/guard-static.mjs'),
      join(root, 'scripts/guard-static.mjs')
    );
    const manifest = 'packages/scenes/digital-use/node-manifest.ts';
    mkdirSync(dirname(join(root, manifest)), { recursive: true });
    copyFileSync(join(process.cwd(), manifest), join(root, manifest));
    for (const [path, contents] of Object.entries(files)) {
      const target = join(root, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, contents);
    }
    const result = spawnSync(process.execPath, [join(root, 'scripts/guard-static.mjs')], {
      encoding: 'utf8',
    });
    if (result.error) throw result.error;
    return { code: result.status, output: result.stdout + result.stderr };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('Slice 34 Group A — static scope boundary', () => {
  it.each([
    [migration, bothTables],
    [schema, bothDeclarations],
    [projection, "export { derivedMemories, memorySourceLinks } from '../../packages/domain/src/family-memory-schema.js';"],
  ])('admits the exact reviewed declaration in %s', (path, contents) => {
    const result = probe({ [path]: contents });
    expect(result.code, result.output).toBe(0);
  });

  it.each([
    ['db/migrations/079_family_memory_copy.sql', bothTables],
    [migration, `${bothTables}\nCREATE TABLE public.memory_notes (id uuid);`],
    [migration, 'CREATE TABLE public.memory_events (id uuid);'],
    [migration, 'CREATE TABLE public.derived_memories_archive (id uuid);'],
    ['packages/domain/src/memory.ts', bothDeclarations],
    ['packages/domain/src/family-memory.ts', memoryDeclaration],
    [projection, memoryDeclaration],
    [schema, "pgTable('memory_notes', {});"],
    [schema, "pgTable('derived_memories_archive', {});"],
  ])('rejects %s declaring %s', (path, contents) => {
    const result = probe({ [path]: contents });
    expect(result.code, result.output).toBe(1);
    expect(result.output).toContain('R6-scope-guard');
  });

  it.each([
    [service, 'SELECT memory_id FROM derived_memories WHERE case_id = $1;'],
    [service, 'SELECT 1 FROM memory_source_links WHERE memory_id = $1;'],
    [service, 'UPDATE memory_source_links SET source_kind = $1;'],
  ])('rejects app-layer direct table access in %s', (path, contents) => {
    const result = probe({ [path]: contents });
    expect(result.code, result.output).toBe(1);
    expect(result.output).toContain('R4-family-table-access');
  });

  it('keeps the owned domain and service boundaries free of bypasses', () => {
    const migrationSql = readFileSync(join(process.cwd(), migration), 'utf8');
    expect(migrationSql).toMatch(/ALTER TABLE public\.derived_memories FORCE ROW LEVEL SECURITY/);
    expect(migrationSql).toMatch(/ALTER TABLE public\.memory_source_links FORCE ROW LEVEL SECURITY/);
    expect(migrationSql).not.toMatch(/\bALTER\s+ROLE\b[^;]*\bBYPASSRLS\b/i);

    // Neither owned table exposes any app-role table privilege: all runtime
    // access stays behind the scoped SECURITY DEFINER commands.
    expect(migrationSql).not.toMatch(
      /GRANT[^;]*(?:SELECT|INSERT|UPDATE|DELETE|TRUNCATE)[^;]*ON TABLE public\.derived_memories/i
    );
    expect(migrationSql).not.toMatch(
      /GRANT[^;]*(?:SELECT|INSERT|UPDATE|DELETE|TRUNCATE)[^;]*ON TABLE public\.memory_source_links/i
    );
    for (const fn of [
      'admit_derived_memory',
      'purge_derived_memory',
      'read_latest_derived_memory',
      'lock_derived_memory',
      'read_derived_memory_links',
    ]) {
      expect(migrationSql).toMatch(
        new RegExp(`GRANT EXECUTE ON FUNCTION app\\.${fn}\\([^)]*\\)\\s+TO xiaoshuyin_app`)
      );
      expect(migrationSql).toMatch(
        new RegExp(`REVOKE ALL ON FUNCTION app\\.${fn}\\([^)]*\\)\\s+FROM PUBLIC`)
      );
    }
    for (const helper of [
      'family_memory_identity_id',
      'family_memory_actor_scope_ok',
      'family_memory_known_age_authority',
      'family_memory_policy_window',
    ]) {
      expect(migrationSql).toMatch(
        new RegExp(`REVOKE ALL ON FUNCTION app\\.${helper}\\([^)]*\\)\\s+FROM PUBLIC`)
      );
      expect(migrationSql).not.toMatch(
        new RegExp(`GRANT EXECUTE ON FUNCTION app\\.${helper}\\b`)
      );
    }

    const serviceSource = readFileSync(join(process.cwd(), service), 'utf8');
    expect(serviceSource).not.toMatch(/\bderived_memories\b/);
    expect(serviceSource).not.toMatch(/\bmemory_source_links\b/);
    expect(serviceSource).not.toMatch(/app\.register|fastify\.(?:get|post|put|patch|delete)/);
    expect(serviceSource).not.toMatch(/from ['"][^']*routes\//);
    expect(serviceSource).toMatch(/requireFamilyAction|withAuthorizedCaseRead/);
    expect(serviceSource).toMatch(/assertAssessmentCompliance|requireDigitalUseAssessmentTarget/);
    expect(serviceSource).toMatch(/FAMILY_MEMORY_A_PURPOSE/);
  });
});
