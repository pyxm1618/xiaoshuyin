/**
 * T3504 — Referral domain boundary.
 *
 * The only @xiaoshuyin/domain Referral exports are the six frozen command
 * entrypoints, read projections and bounded source/verification seams. Raw
 * persistence helpers stay package-internal, so no caller can bypass the
 * graph, history or audit writes.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ts from 'typescript';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const DOMAIN_INDEX = 'packages/domain/src/index.ts';
const REFERRAL_MODULE = 'packages/domain/src/referral.ts';

const SIX_COMMANDS = [
  'createReferral',
  'acceptReferral',
  'declineReferral',
  'recordReferralContacted',
  'recordReferralConnected',
  'markReferralUnreachable',
] as const;

const ALLOWED_EXPORTS = new Set<string>([
  ...SIX_COMMANDS,
  'REFERRAL_COMMAND',
  'ReferralCommand',
  'ReferralErrorCode',
  'ReferralError',
  'referralError',
  'nextReferralStatus',
  'isValidEvidenceRef',
  'assertEvidenceRef',
  'isValidLocatorPart',
  'createUnavailableReferralResourceSource',
  'createPersistedReferralResourceSource',
  'createProductionExceptionSupportSource',
  'readReferralHandoffReference',
  'listReferralsForCase',
  'listStaffReferralWorkItems',
  'getReferral',
]);

function exportedNames(path: string, source: string): string[] {
  const file = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );
  const names: string[] = [];
  for (const statement of file.statements) {
    const modifiers = ts.canHaveModifiers(statement)
      ? ts.getModifiers(statement)
      : undefined;
    const isExported = modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword
    );
    if (!isExported) continue;
    if (
      (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) &&
      statement.name
    ) {
      names.push(statement.name.getText(file));
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        names.push(declaration.name.getText(file));
      }
    }
  }
  return names;
}

describe('Referral domain export boundary (T3504)', () => {
  const referralSource = readFileSync(resolve(ROOT, REFERRAL_MODULE), 'utf8');
  const indexSource = readFileSync(resolve(ROOT, DOMAIN_INDEX), 'utf8');
  const names = exportedNames(REFERRAL_MODULE, referralSource);

  it('exports all six frozen command entrypoints', () => {
    for (const command of SIX_COMMANDS) {
      expect(names).toContain(command);
    }
  });

  it('exports no low-level persistence writer', () => {
    for (const name of names) {
      expect(name, `unexpected exported writer ${name}`).not.toMatch(
        /^(insert|update|delete|advance|lock|toRecord|toReceipt)/
      );
      expect(ALLOWED_EXPORTS.has(name), `unreviewed export ${name}`).toBe(true);
    }
  });

  it('keeps the package index free of raw Referral write primitives', () => {
    expect(indexSource).toContain("export * from './referral.js'");
    expect(indexSource).not.toMatch(/export .*lockReferral/);
    expect(indexSource).not.toMatch(/export .*insertReferral/);
  });

  it('declares the transition graph exactly once', () => {
    const occurrences = referralSource.match(/LEGAL_TRANSITIONS/g) ?? [];
    expect(occurrences.length).toBe(2);
  });
});
