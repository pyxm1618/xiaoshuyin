import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

const migration = 'db/migrations/045_phase4_caregiver_action_plan.sql';

function probe(path: string, sql: string) {
  const root = mkdtempSync(join(tmpdir(), 'xsy-phase4-guard-'));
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

describe('Phase 4 draft storage scope', () => {
  it('admits only the two approved draft-storage declarations in the exact migration', () => {
    const result = probe(migration,
      'CREATE TABLE intervention_instances (id uuid);\nCREATE TABLE plan_versions (id uuid);');
    expect(result.code, result.output).toBe(0);
  });

  it.each([
    ['next migration', 'db/migrations/046_phase4_caregiver_action_plan.sql', 'CREATE TABLE plan_versions (id uuid);'],
    ['same number', 'db/migrations/045_phase4_caregiver_action_plan_copy.sql', 'CREATE TABLE intervention_instances (id uuid);'],
    ['extra future table', migration, 'CREATE TABLE tasks (id uuid);'],
    ['different schema', migration, 'CREATE TABLE internal.plan_versions (id uuid);'],
    ['lookalike name', migration, 'CREATE TABLE plan_versions_backup (id uuid);'],
  ])('rejects the %s', (_label, path, declaration) => {
    const result = probe(path, declaration);
    expect(result.code, result.output).toBe(1);
    expect(result.output).toContain('R6-scope-guard');
  });
});

describe('Phase 4 Plan execution storage scope', () => {
  const execution = 'db/migrations/053_phase4_caregiver_plan_execution.sql';

  it('admits only the two reviewed execution tables in migration 053', () => {
    const result = probe(execution,
      'CREATE TABLE tasks (id uuid);\nCREATE TABLE case_followup_schedules (id uuid);');
    expect(result.code, result.output).toBe(0);
  });

  it.each([
    [execution, 'CREATE TABLE reviews (id uuid);'],
    [execution, 'CREATE TABLE notifications (id uuid);'],
    [execution, 'CREATE TABLE internal.tasks (id uuid);'],
    ['db/migrations/053_phase4_caregiver_plan_execution_copy.sql', 'CREATE TABLE tasks (id uuid);'],
    ['db/migrations/054_phase4_caregiver_plan_execution.sql', 'CREATE TABLE case_followup_schedules (id uuid);'],
  ])('rejects %s declaring %s', (path, declaration) => {
    const result = probe(path, declaration);
    expect(result.code, result.output).toBe(1);
    expect(result.output).toContain('R6-scope-guard');
  });
});

describe('Phase 4 PlanVersion intervention association scope', () => {
  const boundaryMigration = 'db/migrations/056_phase4_caregiver_plan_boundary.sql';
  const association = 'CREATE TABLE plan_version_interventions (id uuid);';

  it('admits the exact association declaration in migration 056', () => {
    const result = probe(boundaryMigration, association);
    expect(result.code, result.output).toBe(0);
  });

  it.each([
    ['db/migrations/056_phase4_caregiver_plan_boundary_copy.sql', association],
    ['db/migrations/057_phase4_caregiver_plan_boundary.sql', association],
    [boundaryMigration, 'CREATE TABLE internal.plan_version_interventions (id uuid);'],
    [boundaryMigration, 'CREATE TABLE plan_version_interventions_backup (id uuid);'],
    [boundaryMigration, association + '\nCREATE TABLE reviews (id uuid);'],
    ['db/schema.ts', 'pgTable("plan_version_interventions", {});'],
  ])('rejects %s declaring %s', (path, declaration) => {
    const result = probe(path, declaration);
    expect(result.code, result.output).toBe(1);
    expect(result.output).toContain('R6-scope-guard');
  });
});

describe('Phase 4 caregiver Checkin storage scope', () => {
  const checkinMigration = 'db/migrations/054_phase4_caregiver_checkin.sql';

  it('admits only the approved Checkin declaration in migration 054', () => {
    const result = probe(checkinMigration, 'CREATE TABLE checkins (id uuid);');
    expect(result.code, result.output).toBe(0);
  });

  it.each([
    [checkinMigration, 'CREATE TABLE reviews (id uuid);'],
    [checkinMigration, 'CREATE TABLE internal.checkins (id uuid);'],
    ['db/migrations/054_phase4_caregiver_checkin_copy.sql', 'CREATE TABLE checkins (id uuid);'],
  ])('rejects an unapproved declaration in %s', (path, declaration) => {
    const result = probe(path, declaration);
    expect(result.code, result.output).toBe(1);
    expect(result.output).toContain('R6-scope-guard');
  });
});
