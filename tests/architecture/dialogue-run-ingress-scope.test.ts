import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

const migration = 'db/migrations/070_dialogue_run_ingress.sql';
const projection = 'db/schema/index.ts';
const declaration = 'CREATE TABLE public.ai_runs (id uuid);';
const drizzleDeclaration = "export const aiRuns = pgTable('ai_runs', {});";

function probe(path: string, sql: string) {
  const root = mkdtempSync(join(tmpdir(), 'xsy-dialogue-guard-'));
  try {
    mkdirSync(join(root, 'scripts'));
    const guard = join(root, 'scripts/guard-static.mjs');
    copyFileSync(join(process.cwd(), 'scripts/guard-static.mjs'), guard);
    const manifest = 'packages/scenes/digital-use/node-manifest.ts';
    mkdirSync(dirname(join(root, manifest)), { recursive: true });
    copyFileSync(join(process.cwd(), manifest), join(root, manifest));
    const migrationPath = join(root, path);
    mkdirSync(dirname(migrationPath), { recursive: true });
    writeFileSync(migrationPath, sql);
    const result = spawnSync(process.execPath, [guard], { encoding: 'utf8' });
    if (result.error) throw result.error;
    return { code: result.status, output: result.stdout + result.stderr };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('Dialogue run storage scope', () => {
  it.each([
    [migration, declaration],
    [projection, drizzleDeclaration],
  ])('admits the exact dialogue run declaration in %s', (path, source) => {
    const result = probe(path, source);
    expect(result.code, result.output).toBe(0);
  });

  it.each([
    ['db/migrations/071_dialogue_run_ingress_copy.sql', declaration],
    [migration, 'CREATE TABLE internal.ai_runs (id uuid);'],
    [migration, 'CREATE TABLE public.ai_runs_backup (id uuid);'],
    [migration, declaration + '\nCREATE TABLE public.notifications (id uuid);'],
    ['db/schema/dialogue.ts', drizzleDeclaration],
    [projection, "export const notifications = pgTable('notifications', {});"],
    [projection, declaration],
  ])('rejects %s declaring %s', (path, source) => {
    const result = probe(path, source);
    expect(result.code, result.output).toBe(1);
    expect(result.output).toContain('R6-scope-guard');
  });
});
