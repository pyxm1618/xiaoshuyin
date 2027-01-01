import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { getCurrentNoticeHash } from '@xiaoshuyin/compliance';

const ROOT = new URL('../..', import.meta.url).pathname;
const COMMAND_OWNER = 'apps/server/api/src/services/goals.ts';
// Each forward migration replaces the same formal transition. Retain the
// entire writer history; the last definition includes exact protected
// responsibility evidence and the current-version explicit clarification.
const TRANSITION_ORIGIN =
  'db/migrations/026_common_core_goal_confirm_goal_runtime.sql';
const TRANSITION_PACKAGE_SUPERSESSION =
  'db/migrations/031_common_core_goal_confirm_goal_package_dependency.sql';
const TRANSITION_TARGET_REVALIDATION =
  'db/migrations/037_goal_target_compliance_revalidation.sql';
const TRANSITION_RESPONSIBILITY =
  'db/migrations/059_goal_self_responsibility.sql';
const TRANSITION_EXPLICIT_CLARIFICATION =
  'db/migrations/125_common_core_goal_explicit_clarification.sql';
const TRANSITION_OWNER =
  'db/migrations/126_common_core_goal_observable_life_change.sql';
const TRANSITION_DECLARATION = 'FUNCTION app.confirm_goal_transition(';

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === '.git') continue;
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx|js|mjs|cjs|sql)$/.test(entry)) out.push(full);
  }
  return out;
}

describe('Common Core Goal authority boundaries', () => {
  it('has exactly one production GOALS -> PLANNING writer', () => {
    const writers: string[] = [];
    for (const root of ['apps', 'packages', 'db/migrations']) {
      for (const full of walk(join(ROOT, root))) {
        const rel = relative(ROOT, full);
        const source = readFileSync(full, 'utf8');
        if (
          /advanceCasePhaseAndVersion\s*\([\s\S]{0,800}?toPhase\s*:\s*['"]PLANNING['"]/.test(source) ||
          /UPDATE\s+cases[\s\S]{0,400}?SET\s+phase\s*=\s*['"]?PLANNING/i.test(source)
        ) writers.push(rel);
      }
    }
    expect(writers).toEqual([
      TRANSITION_ORIGIN,
      TRANSITION_PACKAGE_SUPERSESSION,
      TRANSITION_TARGET_REVALIDATION,
      TRANSITION_RESPONSIBILITY,
      TRANSITION_EXPLICIT_CLARIFICATION,
      TRANSITION_OWNER,
    ]);
    const priorTransition = readFileSync(join(ROOT, TRANSITION_RESPONSIBILITY), 'utf8');
    const effectiveTransition = readFileSync(join(ROOT, TRANSITION_OWNER), 'utf8');
    // Each forward replacement retains the exact 059 protected function,
    // not a second overload or independently executable transition.
    const protectedDeclaration =
      /CREATE OR REPLACE FUNCTION app\.confirm_goal_transition\([\s\S]*?\) RETURNS integer\s+LANGUAGE plpgsql\s+SECURITY DEFINER\s+SET search_path = pg_catalog, public, pg_temp\s+SET row_security = on/g;
    const priorDefinitions = [...priorTransition.matchAll(protectedDeclaration)].map(match => match[0]);
    expect(priorDefinitions).toHaveLength(1);
    const explicitTransition=readFileSync(join(ROOT,TRANSITION_EXPLICIT_CLARIFICATION),'utf8');
    expect([...explicitTransition.matchAll(protectedDeclaration)].map(match=>match[0])).toEqual(priorDefinitions);
    expect([...explicitTransition.matchAll(/UPDATE\s+cases[\s\S]{0,400}?SET\s+phase\s*=\s*['"]?PLANNING/gi)]).toHaveLength(1);
    expect([...effectiveTransition.matchAll(protectedDeclaration)].map(match => match[0])).toEqual(priorDefinitions);
    expect(effectiveTransition).toContain(`CREATE OR REPLACE ${TRANSITION_DECLARATION}`);
    expect([...effectiveTransition.matchAll(/UPDATE\s+cases[\s\S]{0,400}?SET\s+phase\s*=\s*['"]?PLANNING/gi)]).toHaveLength(1);
  });

  it('places the A2010 COMPLETED gate before the owned transition', () => {
    const serviceSource = readFileSync(join(ROOT, COMMAND_OWNER), 'utf8');
    const serviceGate = serviceSource.indexOf("a2010.status !== 'COMPLETED'");
    const serviceTransition = serviceSource.indexOf('confirmGoalTransition(tx');
    expect(serviceGate).toBeGreaterThan(-1);
    expect(serviceTransition).toBeGreaterThan(serviceGate);

    for (const migration of [TRANSITION_RESPONSIBILITY, TRANSITION_EXPLICIT_CLARIFICATION, TRANSITION_OWNER]) {
      const dbSource = readFileSync(join(ROOT, migration), 'utf8');
      const formalFunction = dbSource.indexOf(TRANSITION_DECLARATION);
      const dbGate = dbSource.indexOf("a2010.status='COMPLETED'", formalFunction);
      const dbTransition = dbSource.indexOf('UPDATE cases', formalFunction);
      expect(formalFunction).toBeGreaterThan(-1);
      expect(dbGate).toBeGreaterThan(formalFunction);
      expect(dbTransition).toBeGreaterThan(dbGate);
    }
  });

  it('keeps the privileged transition behind the formal authoritative gates', () => {
    for (const migration of [TRANSITION_RESPONSIBILITY, TRANSITION_EXPLICIT_CLARIFICATION, TRANSITION_OWNER]) {
      const dbSource = readFileSync(join(ROOT, migration), 'utf8');
      const formalFunction = dbSource.indexOf(TRANSITION_DECLARATION);
      const authoritativeWrite = dbSource.indexOf('UPDATE cases', formalFunction);
      expect(formalFunction).toBeGreaterThan(-1);
      expect(authoritativeWrite).toBeGreaterThan(formalFunction);

      for (const marker of [
        'p.account_id=app_account_id()',
        'GOAL_CONFIRM_TRANSITION_EVIDENCE_INVALID',
        'GOAL_CONFIRM_TRANSITION_CONSENT_INVALID',
        'GOAL_CONFIRM_TRANSITION_COMPLIANCE_INVALID',
        ...(migration !== TRANSITION_RESPONSIBILITY ? [
          'AND app.goal_clarification_valid(g.clarification,g.protective_conditions,true,v_package_binding IS NOT NULL,g.target_description)',
        ] : []),
        ...(migration===TRANSITION_OWNER?['app.goal_observation_scope(p_case_id,p_goal_id,p_goal_version)','app.goal_observation_adopted(g)']:[]),
      ]) {
        const gate = dbSource.indexOf(marker, formalFunction);
        expect(gate, marker).toBeGreaterThan(formalFunction);
        expect(gate, marker).toBeLessThan(authoritativeWrite);
      }

      expect(
        dbSource.slice(formalFunction, authoritativeWrite)
      ).toContain(getCurrentNoticeHash());
    }
  });

  it('keeps observation proof tables private and the exact witness after legacy authority before the final write',()=>{
    const source=readFileSync(join(ROOT,TRANSITION_OWNER),'utf8');
    const fn=source.indexOf('CREATE OR REPLACE FUNCTION app.confirm_goal_transition(');
    const lastProof=source.lastIndexOf('app.goal_observation_adopted(g)');
    const lastCompliance=source.lastIndexOf('GOAL_CONFIRM_TRANSITION_COMPLIANCE_INVALID');
    const write=source.indexOf('UPDATE cases',fn);
    expect(lastProof).toBeGreaterThan(lastCompliance);
    expect(lastProof).toBeLessThan(write);
    expect(source).not.toMatch(/GRANT[^;]*ON\s+(?:TABLE\s+)?app\.goal_observation_(?:sources|selections|capture_intents|save_intents)[^;]*TO\s+xiaoshuyin_app/i);
    expect(source).not.toMatch(/CREATE OR REPLACE FUNCTION app\.(?:record_first_goal_baseline|first_goal_baseline_binding|lock_own_message_for_use)\(/);
  });

  it('registers only the single public Goal mutation endpoint', () => {
    const source = readFileSync(
      join(ROOT, 'apps/server/api/src/routes/goals.ts'),
      'utf8'
    );
    expect([...source.matchAll(/app\.(?:post|put|patch|delete)\s*\(/g)]).toHaveLength(1);
    expect(source).toContain("'/api/v1/cases/:id/goals'");
    expect(source).not.toMatch(/confirm-goal|\/goals\/:goalId\/confirm|confirm\s*:\s*z\.boolean/);
  });
});
