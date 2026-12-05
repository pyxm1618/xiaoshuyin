import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';

const repository = fileURLToPath(new URL('../../', import.meta.url));
const internalDirectory = join(repository, 'apps/server/api/src/ai/context-builder');
const forbiddenIo = new Set([
  'fetch', 'WebSocket', 'XMLHttpRequest', 'process', 'Bun', 'Deno', 'eval', 'Function',
  'Date', 'performance', 'crypto', 'globalThis', 'console',
]);

function parse(path: string) {
  return ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
}

function inspect(path: string) {
  const source = parse(path);
  const moduleTargets: string[] = [];
  const dependencyAndIo: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isImportEqualsDeclaration(node) ||
      ts.isImportTypeNode(node) || (ts.isPropertyAccessExpression(node) && node.getText(source) === 'Math.random')) {
      dependencyAndIo.push(node.getText(source));
    }
    if (ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      dependencyAndIo.push(node.getText(source));
    }
    // Includes static re-exports, dynamic loading and path strings used in aliased imports.
    if (ts.isStringLiteralLike(node) && node.text.includes('context-builder')) moduleTargets.push(node.text);
    if (ts.isIdentifier(node) && forbiddenIo.has(node.text)) dependencyAndIo.push(node.text);
    ts.forEachChild(node, visit);
  }
  visit(source);
  return { moduleTargets, dependencyAndIo };
}

function productionSources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (path === internalDirectory || ['node_modules', 'dist', 'tests'].includes(entry.name)) return [];
    if (entry.isDirectory()) return productionSources(path);
    return /\.(?:[cm]?[jt]s|[jt]sx)$/.test(path) && !path.endsWith('.test.ts') ? [path] : [];
  });
}

it('T2902 exposes only the admitted internal selection file and has no dependency or I/O edge', () => {
  expect(existsSync(internalDirectory), 'Missing the admitted selection module').toBe(true);
  expect(readdirSync(internalDirectory).sort()).toEqual(['selection.ts']);
  expect(inspect(join(internalDirectory, 'selection.ts')).dependencyAndIo).toEqual([]);
});

it('T2902 leaves all production apps and packages free of Context Builder wiring', () => {
  const imports = ['apps', 'packages'].flatMap((root) =>
    productionSources(join(repository, root)).flatMap((path) =>
      inspect(path).moduleTargets.map((target) => `${relative(repository, path)} -> ${target}`),
    ),
  );
  expect(imports).toEqual([]);
});
