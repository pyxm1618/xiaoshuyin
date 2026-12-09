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

function inspect(source: ts.SourceFile, isAdmittedMetadataImport: (node: ts.Node) => boolean = () => false) {
  const references: string[] = [];
  const externalLoads: string[] = [];
  const ioNames = new Set(['fetch', 'WebSocket', 'XMLHttpRequest', 'process', 'Bun', 'Deno', 'eval', 'Function']);
  const ioReferences: string[] = [];
  function visit(node: ts.Node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
      if (!isAdmittedMetadataImport(node)) references.push(node.moduleSpecifier.text);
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

const a1MetadataImports = new Map([
  ['ai/task-runtime/contracts.ts', ['ModelRoute', 'TaskRole']],
  ['ai/task-runtime/budget.ts', ['EstimatedCostLimit', 'ModelRoute', 'OperationalBudget']],
  ['ai/task-runtime/execute.ts', ['EstimatedCostLimit', 'ModelRoute', 'OperationalBudget']],
]);

function isAdmittedA1MetadataImport(path: string, node: ts.Node): boolean {
  const allowed = a1MetadataImports.get(path);
  if (!allowed || !ts.isImportDeclaration(node) || !ts.isStringLiteralLike(node.moduleSpecifier) ||
      node.moduleSpecifier.text !== '../task-model-registry/index.js') return false;
  const clause = node.importClause;
  const named = clause?.namedBindings;
  return !!clause?.isTypeOnly && !clause.name && !!named && ts.isNamedImports(named) &&
    named.elements.length > 0 && named.elements.every(element =>
      allowed.includes((element.propertyName ?? element.name).text));
}

const workspaceBindingPath = join('ai', 'a2001-workspace-binding.ts');
const registryConsumerPaths = new Map([
  [join('ai', 'context-builder', 'build.ts'), '../task-model-registry/index.js'],
  [workspaceBindingPath, './task-model-registry/index.js'],
]);

function isAdmittedRegistryConsumerImport(path: string, node: ts.Node): boolean {
  if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier) ||
      node.moduleSpecifier.text !== registryConsumerPaths.get(path) ||
      node.attributes) return false;
  const clause = node.importClause;
  const named = clause?.namedBindings;
  if (!clause || clause.isTypeOnly || clause.name || !named || !ts.isNamedImports(named) ||
      named.elements.length !== 1) return false;
  const [binding] = named.elements;
  return !binding.isTypeOnly && !binding.propertyName && binding.name.text === 'resolveTaskModelRoute';
}

function isAdmittedA2001RuntimeWorkspaceImport(path: string, node: ts.Node): boolean {
  if (path !== join('ai', 'task-runtime', 'execute.ts') ||
      !ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier) ||
      node.moduleSpecifier.text !== '../a2001-workspace-binding.js' || node.attributes) return false;
  const clause = node.importClause;
  const named = clause?.namedBindings;
  const allowed = new Map([
    ['resolveA2001WorkspaceBinding', false],
    ['resolveA2001WorkspaceCredential', false],
    ['A2001WorkspaceBinding', true],
  ]);
  return !!clause && !clause.isTypeOnly && !clause.name && !!named && ts.isNamedImports(named) &&
    named.elements.length === allowed.size && named.elements.every(element =>
      !element.propertyName && allowed.get(element.name.text) === element.isTypeOnly && allowed.delete(element.name.text));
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

  it('permits A1 type bindings and the exact P1 and workspace public resolver imports', () => {
    const wired = sourceFiles(server).flatMap(path => {
      const modulePath = relative(server, path);
      const { references, externalLoads } = inspect(
        parseSource(path), node => isAdmittedA1MetadataImport(modulePath, node) ||
          isAdmittedRegistryConsumerImport(modulePath, node),
      );
      return [...references, ...externalLoads]
        .filter(reference => reference.includes('task-model-registry'))
        .map(reference => `${relative(server, path)} -> ${reference}`);
    });
    expect(wired).toEqual([]);
  });

  it('keeps A2001 configuration and credential access out of business entry points', () => {
    const credentialReaders = new Set([
      workspaceBindingPath, join('ai', 'embedding', 'config.ts'), join('ai', 'reranker', 'config.ts'),
    ]);
    const violations: string[] = [];
    for (const path of sourceFiles(server)) {
      const modulePath = relative(server, path);
      const source = parseSource(path);
      if (modulePath === workspaceBindingPath) {
        expect(source.statements.filter(node => isAdmittedRegistryConsumerImport(modulePath, node))).toHaveLength(1);
        const { externalLoads, ioReferences } = inspect(source);
        expect(externalLoads).toEqual([]);
        expect(ioReferences.filter(reference => reference !== 'process' && reference !== 'Date.now')).toEqual([]);
        expect(inspect(source).references).toEqual(['node:crypto', './task-model-registry/index.js']);
        continue;
      }
      const { references, externalLoads } = inspect(source, node => isAdmittedA2001RuntimeWorkspaceImport(modulePath, node));
      if ([...references, ...externalLoads].some(reference => reference.includes('a2001-workspace-binding')) ||
          source.text.includes('A2001_WORKSPACE_BINDING') ||
          (!credentialReaders.has(modulePath) && source.text.includes('DASHSCOPE_API_KEY'))) {
        violations.push(modulePath);
      }
    }
    expect(violations).toEqual([]);
  });

  it('rejects registry runtime loading, internal types and unadmitted type bindings', () => {
    const allowedFile = 'ai/task-runtime/contracts.ts';
    const builder = join('ai', 'context-builder', 'build.ts');
    for (const [path, code] of [
      [allowedFile, "import { resolveTaskModelRoute } from '../task-model-registry/index.js'"],
      [allowedFile, "import type { TaskRole } from '../task-model-registry/contracts.js'"],
      [allowedFile, "import type { OperationalBudget } from '../task-model-registry/index.js'"],
      [allowedFile, "import('../task-model-registry/index.js')"],
      ['routes/messages.ts', "import type { TaskRole } from '../task-model-registry/index.js'"],
      [join('ai', 'context-builder', 'selection.ts'), "import { resolveTaskModelRoute } from '../task-model-registry/index.js'"],
      [builder, "import { resolveTaskModelFallback } from '../task-model-registry/index.js'"],
      [builder, "import { resolveTaskModelRoute as resolver } from '../task-model-registry/index.js'"],
      [builder, "import { resolveTaskModelRoute, type ModelRoute } from '../task-model-registry/index.js'"],
      [builder, "import { resolveTaskModelRoute } from '../task-model-registry/resolve.js'"],
      [builder, "import('../task-model-registry/index.js')"],
      [workspaceBindingPath, "import { resolveTaskModelRoute } from './task-model-registry/resolve.js'"],
      [workspaceBindingPath, "import { resolveTaskModelRoute as resolver } from './task-model-registry/index.js'"],
      [workspaceBindingPath, "import { resolveTaskModelRoute, type ModelRoute } from './task-model-registry/index.js'"],
      [workspaceBindingPath, "import('./task-model-registry/index.js')"],
      ['routes/messages.ts', "import { resolveTaskModelRoute } from '../ai/task-model-registry/index.js'"],
    ] as const) {
      const source = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true);
      const { references } = inspect(source, node => isAdmittedA1MetadataImport(path, node) ||
        isAdmittedRegistryConsumerImport(path, node));
      expect(references).toHaveLength(1);
    }
  });
});
