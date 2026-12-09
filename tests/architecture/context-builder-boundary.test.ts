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
    if (ts.isStringLiteralLike(node) &&
        (node.text.includes('context-builder') || node.text.includes('a2001-exact-meter')) &&
        !isIsolatedProofConsumerImport(path, node)) moduleTargets.push(node.text);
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

it('T2902 admits exactly the two owned files and keeps selection free of dependency or I/O edges', () => {
  expect(existsSync(internalDirectory), 'Missing the admitted selection module').toBe(true);
  expect(readdirSync(internalDirectory).sort()).toEqual(['build.ts', 'selection.ts']);
  expect(inspect(join(internalDirectory, 'selection.ts')).dependencyAndIo).toEqual([]);
});

function isIsolatedProofConsumerImport(path: string, specifier: ts.StringLiteralLike): boolean {
  const statement = specifier.parent;
  if (relative(repository, path) !== 'apps/server/api/src/ai/task-runtime/execute.ts' ||
      specifier.text !== '../context-builder/build.js' || !ts.isImportDeclaration(statement) ||
      statement.moduleSpecifier !== specifier || statement.attributes) return false;
  const clause = statement.importClause;
  const named = clause?.namedBindings;
  if (!clause || clause.isTypeOnly || clause.name || !named || !ts.isNamedImports(named) ||
      named.elements.length !== 2) return false;
  const [consume, issueType] = named.elements;
  return !consume.propertyName && !consume.isTypeOnly && consume.name.text === 'consumePreparedA2001Measurement' &&
    !issueType.propertyName && issueType.isTypeOnly && issueType.name.text === 'measurePreparedA2001Request';
}

it('T2902 allows only the isolated Slice 31 proof consumer import', () => {
  const imports = ['apps', 'packages'].flatMap((root) =>
    productionSources(join(repository, root)).flatMap((path) =>
      inspect(path).moduleTargets.map((target) => `${relative(repository, path)} -> ${target}`),
    ),
  );
  expect(imports).toEqual([]);
});

const buildPath = join(internalDirectory, 'build.ts');

function isAdmittedMeterImport(path: string, node: ts.Node): boolean {
  if (path !== buildPath || !ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier) ||
      node.moduleSpecifier.text !== '../a2001-exact-meter/meter.js' || node.attributes) return false;
  const clause = node.importClause;
  const named = clause?.namedBindings;
  if (!clause || clause.isTypeOnly || clause.name || !named || !ts.isNamedImports(named) ||
      named.elements.length !== 2) return false;
  const expected = new Set(['measureExactA2001', 'PreparedA2001Request']);
  return named.elements.every(binding => !binding.propertyName &&
    binding.isTypeOnly === (binding.name.text === 'PreparedA2001Request') && expected.delete(binding.name.text));
}


function isAdmittedRegistryImport(path: string, node: ts.Node): boolean {
  if (path !== buildPath || !ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier) ||
      node.moduleSpecifier.text !== '../task-model-registry/index.js' || node.attributes) return false;
  const clause = node.importClause;
  const named = clause?.namedBindings;
  if (!clause || clause.isTypeOnly || clause.name || !named || !ts.isNamedImports(named) ||
      named.elements.length !== 1) return false;
  const [binding] = named.elements;
  return !binding.isTypeOnly && !binding.propertyName && binding.name.text === 'resolveTaskModelRoute';
}

it('T2906-B1 build depends only on the admitted owners and has no direct SQL, I/O, writes or fixture seam', () => {
  const source = parse(buildPath);
  expect(source.statements.filter(node => isAdmittedRegistryImport(buildPath, node))).toHaveLength(1);
  expect(source.statements.filter(node => isAdmittedMeterImport(buildPath, node))).toHaveLength(1);
  const allowedImports = new Map([
    ['pg', ['Pool']],
    ['@xiaoshuyin/authorization', ['Purpose']],
    ['fastify', ['FastifyRequest']],
    ['@xiaoshuyin/domain', [
      'assertOrdinaryProgressionAllowedRaw', 'getCaseById', 'getScenePackageBinding',
      'CaseRow', 'SafetyError',
    ]],
    ['../../authz.js', ['isKnownAuthorizationDenial', 'requireFamilyAction']],
    ['../../db/tx.js', ['assertIdentityContextMatches', 'withRlsTransaction']],
  ]);
  for (const node of source.statements) {
    if (!ts.isImportDeclaration(node) || isAdmittedRegistryImport(buildPath, node) || isAdmittedMeterImport(buildPath, node)) continue;
    const target = (node.moduleSpecifier as ts.StringLiteral).text;
    const allowed = allowedImports.get(target);
    expect(allowed, target).toBeDefined();
    const bindings = node.importClause?.namedBindings;
    expect(node.importClause?.name).toBeUndefined();
    expect(bindings && ts.isNamedImports(bindings), target).toBe(true);
    for (const binding of (bindings as ts.NamedImports).elements) {
      expect(allowed).toContain((binding.propertyName ?? binding.name).text);
    }
    if (target === 'pg' || target === 'fastify' || target === '@xiaoshuyin/authorization') expect(node.importClause?.isTypeOnly).toBe(true);
  }
  expect(inspect(buildPath).dependencyAndIo.filter((edge) =>
    !source.statements.some((node) => ts.isImportDeclaration(node) && node.getText(source) === edge),
  )).toEqual([]);
  function verifyBoundary(node: ts.Node) {
    if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) {
      expect(node.text).not.toMatch(/^(?:query|execute|connect|end|write|insert|update|delete|dispatch|send|log)$/i);
      expect(node.text).not.toMatch(/\b(?:select\s|insert\s+into|update\s+\w+\s+set|delete\s+from)/i);
    }
    ts.forEachChild(node, verifyBoundary);
  }
  verifyBoundary(source);
});


it.each([
  [join(internalDirectory, 'selection.ts'), "import { resolveTaskModelRoute } from '../task-model-registry/index.js'"],
  [buildPath, "import { resolveTaskModelFallback } from '../task-model-registry/index.js'"],
  [buildPath, "import { resolveTaskModelRoute as resolver } from '../task-model-registry/index.js'"],
  [buildPath, "import { resolveTaskModelRoute } from '../task-model-registry/resolve.js'"],
  [buildPath, "import('../task-model-registry/index.js')"],
].map(([path, code]) => [relative(repository, path), code] as const))('does not admit registry syntax at %s: %s', (relativePath, code) => {
  const path = join(repository, relativePath);
  const source = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true);
  expect(source.statements.some(node => isAdmittedRegistryImport(path, node))).toBe(false);
});

it.each([
  [join(internalDirectory, 'selection.ts'), "import { measureExactA2001, type PreparedA2001Request } from '../a2001-exact-meter/meter.js'"],
  [buildPath, "import { measureExactA2001 as meter, type PreparedA2001Request } from '../a2001-exact-meter/meter.js'"],
  [buildPath, "import { measureExactA2001, PreparedA2001Request } from '../a2001-exact-meter/meter.js'"],
  [buildPath, "import { measureExactA2001, type PreparedA2001Request } from '../a2001-exact-meter/index.js'"],
  [buildPath, "import('../a2001-exact-meter/meter.js')"],
].map(([path, code]) => [relative(repository, path), code] as const))('does not admit meter syntax at %s: %s', (relativePath, code) => {
  const path = join(repository, relativePath);
  const source = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true);
  expect(source.statements.some(node => isAdmittedMeterImport(path, node))).toBe(false);
});
