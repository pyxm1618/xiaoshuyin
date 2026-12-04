import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

const migration = 'db/migrations/072_phase4_caregiver_case_review.sql';

function probe(path: string, source: string) {
  const root = mkdtempSync(join(tmpdir(), 'xsy-review-admission-'));
  try {
    mkdirSync(join(root, 'scripts'));
    const guard = join(root, 'scripts/guard-static.mjs');
    copyFileSync(join(process.cwd(), 'scripts/guard-static.mjs'), guard);
    const manifest = 'packages/scenes/digital-use/node-manifest.ts';
    mkdirSync(dirname(join(root, manifest)), { recursive: true });
    copyFileSync(join(process.cwd(), manifest), join(root, manifest));
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), source);
    const result = spawnSync(process.execPath, [guard], { encoding: 'utf8' });
    if (result.error) throw result.error;
    return { code: result.status, output: result.stdout + result.stderr };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('T007 mechanical Review finite static admission', () => {
  it('admits only the exact Review and private transaction-proof declarations', () => {
    const result = probe(migration,
      'CREATE TABLE reviews (id uuid);\nCREATE TABLE app.caregiver_case_review_proofs (id uuid);');
    expect(result.code, result.output).toBe(0);
  });

  it.each([
    ['db/migrations/072_phase4_caregiver_case_review_copy.sql', 'CREATE TABLE reviews (id uuid);'],
    ['db/migrations/073_phase4_caregiver_case_review.sql', 'CREATE TABLE reviews (id uuid);'],
    ['db/migrations/054_phase4_caregiver_checkin.sql', 'CREATE TABLE reviews (id uuid);'],
    [migration, 'CREATE TABLE public.reviews (id uuid);'],
    [migration, 'CREATE TABLE "reviews" (id uuid);'],
    [migration, 'CREATE TABLE reviews_backup (id uuid);'],
    [migration, 'CREATE TABLE IF NOT EXISTS reviews (id uuid);'],
    [migration, 'CREATE UNLOGGED TABLE reviews (id uuid);'],
    [migration, 'CREATE TABLE caregiver_case_review_proofs (id uuid);'],
    [migration, 'CREATE TABLE public.caregiver_case_review_proofs (id uuid);'],
    [migration, 'CREATE TABLE app.caregiver_case_review_proofs_backup (id uuid);'],
    ['db/migrations/071_ai_task_runtime_lifecycle.sql', 'CREATE TABLE app.caregiver_case_review_proofs (id uuid);'],
    ['db/schema/index.ts', 'pgTable("reviews", {});'],
    ['db/schema/index.ts', 'pgTable("caregiver_case_review_proofs", {});'],
    [migration, 'CREATE TABLE notifications (id uuid);'],
    [migration, 'CREATE TABLE checkins (id uuid);'],
  ])('rejects out-of-scope %s: %s', (path, source) => {
    const result = probe(path, source);
    expect(result.code, result.output).toBe(1);
    expect(result.output).toContain('R6-scope-guard');
  });
});
