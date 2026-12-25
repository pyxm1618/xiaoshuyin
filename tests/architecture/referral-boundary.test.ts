/**
 * T3504 — Referral domain boundary.
 *
 * The only @xiaoshuyin/domain Referral exports are the six frozen command
 * entrypoints, read projections and bounded source/verification seams. Raw
 * persistence helpers stay package-internal, so no caller can bypass the
 * graph, history or audit writes.
 */

import { describe, expect, it } from 'vitest';
import { listAcceptedStaffReferrals } from '@xiaoshuyin/domain';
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
  'listAcceptedStaffReferrals',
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

const REVIEWED_SELECTION_READER = 'listAcceptedStaffReferrals';
const sqlWords = (value: string) => value.replace(/\s+/g, ' ').trim();

// Keep this exception narrow: it admits a read projection on the caller's
// already-authorized transaction, not an independently authenticated Staff
// entry point or a general-purpose persistence export.
function selectionReaderBody(source: string) {
  const file = ts.createSourceFile(REFERRAL_MODULE, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const declarations = file.statements.filter((statement): statement is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(statement) && statement.name?.text === REVIEWED_SELECTION_READER
  );
  if (declarations.length !== 1) return null;
  const declaration = declarations[0]!;
  if (!declaration.body) return null;
  return { file, declaration, body: declaration.body };
}

function exactSelectionReader(source: string): boolean {
  const reader = selectionReaderBody(source);
  if (!reader) return false;
  const { file, declaration, body } = reader;
  const modifiers = ts.getModifiers(declaration) ?? [];
  if (!modifiers.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
      || !modifiers.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
      || declaration.parameters.map((p) => p.name.getText(file)).join(',') !== 'tx,scope') return false;
  const [read, project] = body.statements;
  // The two reviewed statements allow one ordinary parameterized SELECT on tx
  // and exactly the same toRecord projection as the existing readers. No
  // extra statements, transaction changes, locks, alternate queries or writers.
  return body.statements.length === 2
    && sqlWords(read!.getText(file)) ===
      "const { rows } = await tx.query<ReferralDbRow>( `SELECT ${REFERRAL_COLUMNS} FROM referrals WHERE case_id = $1 AND family_id = $2 AND status = 'ACCEPTED' ORDER BY created_at ASC, id ASC`, [scope.caseId, scope.familyId], );"
    && sqlWords(project!.getText(file)) === 'return rows.map(toRecord);';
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

  it('admits only the exact scoped ACCEPTED read on the supplied transaction and existing nine-field projection', async () => {
    expect(names.filter((name) => name === REVIEWED_SELECTION_READER)).toEqual([REVIEWED_SELECTION_READER]);
    expect(exactSelectionReader(referralSource)).toBe(true);

    const createdAt = new Date('2026-12-01T00:00:00Z');
    const updatedAt = new Date('2026-12-02T00:00:00Z');
    const row = {
      id: 'reviewed-referral', case_id: 'reviewed-case', family_id: 'reviewed-family',
      resource_id: 'reviewed-resource', resource_version: 4, status: 'ACCEPTED',
      version: 2, created_at: createdAt, updated_at: updatedAt,
    };
    const queries: { text: string; values: unknown[] }[] = [];
    const tx = {
      async query(text: string, values: unknown[]) {
        queries.push({ text: sqlWords(text), values });
        return { rows: [row] };
      },
    } as unknown as Parameters<typeof listAcceptedStaffReferrals>[0];
    const result = await listAcceptedStaffReferrals(tx, { caseId: row.case_id, familyId: row.family_id });
    expect(queries).toStrictEqual([{
      text: "SELECT id, case_id, family_id, resource_id, resource_version, status, version, created_at, updated_at FROM referrals WHERE case_id = $1 AND family_id = $2 AND status = 'ACCEPTED' ORDER BY created_at ASC, id ASC",
      values: [row.case_id, row.family_id],
    }]);
    expect(result).toStrictEqual([{
      id: row.id, caseId: row.case_id, familyId: row.family_id, resourceId: row.resource_id,
      resourceVersion: row.resource_version, status: 'ACCEPTED', version: row.version, createdAt, updatedAt,
    }]);
  });

  it('rejects widened query, replaced scope or extra writer even with the reviewed export name', () => {
    const reader = selectionReaderBody(referralSource)!;
    const start = reader.body.getStart(reader.file);
    const end = reader.body.getEnd();
    const body = reader.body.getText(reader.file);
    const mutants = [
      ['case_id = $1 AND family_id = $2', 'case_id = $1'],
      ["status = 'ACCEPTED'", "status IN ('ACCEPTED', 'PROPOSED')"],
      ['[scope.caseId, scope.familyId]', '[scope.familyId, scope.caseId]'],
      ['tx.query<ReferralDbRow>', 'differentTx.query<ReferralDbRow>'],
      ['${REFERRAL_COLUMNS}', '*'],
      ['ORDER BY created_at ASC, id ASC', 'ORDER BY created_at ASC, id ASC FOR UPDATE'],
      ['return rows.map(toRecord);', 'await tx.query("DELETE FROM referrals"); return rows.map(toRecord);'],
      ['return rows.map(toRecord);', 'return rows;'],
    ] as const;
    for (const [before, after] of mutants) {
      expect(body).toContain(before);
      const mutated = referralSource.slice(0, start) + body.replace(before, after) + referralSource.slice(end);
      expect(exactSelectionReader(mutated), after).toBe(false);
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
