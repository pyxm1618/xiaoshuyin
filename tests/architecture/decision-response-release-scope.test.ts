import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const repository = fileURLToPath(new URL('../../', import.meta.url));
const moduleDir = join(repository, 'apps/server/api/src/ai/decision-response-release');
const expectedFiles = ['decision.ts', 'release.ts'] as const;

const forbiddenIoAndGlobals = new Set([
  'fetch', 'WebSocket', 'XMLHttpRequest', 'process', 'Bun', 'Deno', 'eval', 'Function',
  'globalThis', 'console',
]);

const forbiddenExactPackages = new Set([
  'ai',
  'ai/test',
  'openai',
  'anthropic',
  'langchain',
  'pg',
  'drizzle-orm',
  'fastify',
  'pg-boss',
]);

const forbiddenImportSubstrings = [
  '@ai-sdk/',
  'task-model-registry',
  'context-builder',
  'task-runtime/execute',
  'task-runtime/run-store',
  'routes/',
  'services/',
  'tests/fixtures',
] as const;

function parse(path: string) {
  return ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
}

function walkTs(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (['node_modules', 'dist', 'tests'].includes(entry.name)) return [];
    if (entry.isDirectory()) return walkTs(full);
    return /\.(?:[cm]?[jt]s|[jt]sx)$/.test(full) && !full.endsWith('.test.ts') ? [full] : [];
  });
}

function inspectModule(path: string) {
  const source = parse(path);
  const specifiers: string[] = [];
  const forbiddenEdges: string[] = [];

  function visit(node: ts.Node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
      const text = node.moduleSpecifier.text;
      specifiers.push(text);
      if (
        ts.isImportDeclaration(node) &&
        text === '@xiaoshuyin/domain' &&
        !node.importClause?.isTypeOnly
      ) {
        forbiddenEdges.push(`non-type import from ${text}`);
      }
    }
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteralLike(node.argument.literal)) {
      specifiers.push(node.argument.literal.text);
    }
    if (ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      forbiddenEdges.push(node.getText(source));
    }
    if (ts.isIdentifier(node) && forbiddenIoAndGlobals.has(node.text)) {
      forbiddenEdges.push(node.text);
    }
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) &&
      ((node.expression.text === 'Date' && node.name.text === 'now') ||
        (node.expression.text === 'Math' && node.name.text === 'random'))) {
      forbiddenEdges.push(node.getText(source));
    }
    ts.forEachChild(node, visit);
  }
  visit(source);

  return { specifiers, forbiddenEdges };
}

describe('T3204 Slice 32 Group A architecture scope', () => {
  it('contains only the two admitted Group A production modules', () => {
    expect(existsSync(moduleDir), 'Missing decision-response-release directory').toBe(true);
    expect(readdirSync(moduleDir).sort()).toEqual([...expectedFiles]);
  });

  it('keeps decision.ts and release.ts isolated from forbidden runtime, DB, registry, builder and provider edges', () => {
    expect(existsSync(moduleDir), 'Missing decision-response-release directory').toBe(true);
    const violations: string[] = [];
    for (const file of expectedFiles) {
      const fullPath = join(moduleDir, file);
      expect(existsSync(fullPath), `Missing ${file}`).toBe(true);
      const { specifiers, forbiddenEdges } = inspectModule(fullPath);
      for (const spec of specifiers) {
        if (
          forbiddenExactPackages.has(spec) ||
          forbiddenImportSubstrings.some(forbidden => spec.includes(forbidden))
        ) {
          violations.push(`${file} imports forbidden dependency: ${spec}`);
        }
      }
      for (const edge of forbiddenEdges) {
        violations.push(`${file} uses forbidden runtime edge: ${edge}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('keeps Group A modules completely unwired from production apps and packages', () => {
    const callers = ['apps', 'packages']
      .flatMap(rootDir => walkTs(join(repository, rootDir)))
      .filter(file => !file.startsWith(moduleDir + '/'))
      .flatMap((file) => {
        const { specifiers } = inspectModule(file);
        return specifiers
          .filter(spec => spec.includes('decision-response-release'))
          .map(spec => `${relative(repository, file)} -> ${spec}`);
      });
    expect(callers).toEqual([]);
  });

  it('preserves Slice 30 status-only ingress behavior without unauthorized modifications', () => {
    const ingress = readFileSync(
      join(repository, 'apps/server/api/src/services/dialogue-run-ingress.ts'),
      'utf8',
    );
    const messagesRoute = readFileSync(
      join(repository, 'apps/server/api/src/routes/messages.ts'),
      'utf8',
    );
    expect(ingress).toContain('readDialogueRun');
    expect(ingress).toContain("'DIALOGUE_RUNTIME_UNAVAILABLE'");
    expect(ingress).not.toContain('decision-response-release');
    expect(messagesRoute).not.toContain('decision-response-release');
    expect(messagesRoute).not.toContain('/stream');
  });
});
