import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const server = fileURLToPath(new URL('../../apps/server/api/src/', import.meta.url));
const registry = join(server, 'ai/task-model-registry');
const importsByFile = {
  'contracts.ts': ['node:crypto'],
  'resolve.ts': ['./contracts.js'],
  'index.ts': ['./contracts.js', './resolve.js'],
} as const;
const expectedFiles = Object.keys(importsByFile).sort() as Array<keyof typeof importsByFile>;

function registryFiles() {
  return existsSync(registry) ? readdirSync(registry).sort() : [];
}

function parseSource(path: string) {
  return ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
}

function inspect(source: ts.SourceFile) {
  const references: string[] = [];
  const externalLoads: string[] = [];
  const ioNames = new Set(['fetch', 'WebSocket', 'XMLHttpRequest', 'process', 'Bun', 'Deno', 'eval', 'Function']);
  const ioReferences: string[] = [];
  function visit(node: ts.Node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
      references.push(node.moduleSpecifier.text);
    }
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteralLike(node.argument.literal)) {
      references.push(node.argument.literal.text);
    }
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      const target = node.arguments[0];
      if (target && ts.isStringLiteralLike(target)) references.push(target.text);
      externalLoads.push(node.getText(source));
    }
    if (ts.isIdentifier(node) && ioNames.has(node.text)) ioReferences.push(node.text);
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) &&
      ((node.expression.text === 'Date' && node.name.text === 'now') ||
        (node.expression.text === 'Math' && node.name.text === 'random'))) {
      ioReferences.push(node.getText(source));
    }
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) &&
      ioNames.has(node.argumentExpression.text)) {
      ioReferences.push(node.argumentExpression.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return { references, externalLoads, ioReferences };
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    if (path === registry) return [];
    if (entry.isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') ? [path] : [];
  });
}

describe('T2806 task-model registry architecture boundary', () => {
  it('contains exactly the three admitted source files', () => {
    expect(registryFiles(), 'Missing admitted TaskModelRegistry source files').toEqual(expectedFiles);
  });

  it('restricts dependency edges to registry metadata and SHA-256 and forbids runtime loading or I/O', () => {
    expect(registryFiles(), 'Registry files are required to inspect the production dependency boundary').toEqual(expectedFiles);
    const violations: string[] = [];
    for (const file of expectedFiles) {
      const allowed: readonly string[] = importsByFile[file];
      const { references, externalLoads, ioReferences } = inspect(parseSource(join(registry, file)));
      for (const name of references.filter(reference => !allowed.includes(reference))) violations.push(`${file} imports ${name}`);
      for (const load of externalLoads) violations.push(`${file} loads ${load}`);
      for (const name of ioReferences) violations.push(`${file} uses ${name}`);
    }
    expect(violations).toEqual([]);
  });

  it('keeps public exports explicit so internal comparison types cannot leak through a barrel', () => {
    const path = join(registry, 'index.ts');
    expect(existsSync(path), 'Missing the TaskModelRegistry public module').toBe(true);
    const source = parseSource(path);
    const wildcards = source.statements.filter(statement =>
      ts.isExportDeclaration(statement) && (!statement.exportClause || ts.isNamespaceExport(statement.exportClause)));
    expect(wildcards.map(statement => statement.getText(source))).toEqual([]);
  });

  it('leaves all other server modules free of registry wiring', () => {
    const wired = sourceFiles(server).flatMap(path => {
      const { references, externalLoads } = inspect(parseSource(path));
      return [...references, ...externalLoads]
        .filter(reference => reference.includes('task-model-registry'))
        .map(reference => `${relative(server, path)} -> ${reference}`);
    });
    expect(wired).toEqual([]);
  });
});
