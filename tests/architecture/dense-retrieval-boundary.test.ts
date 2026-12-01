import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const server = 'apps/server/api/src';
const seam = join(server, 'ai/dense-retrieval');
const expectedFiles = ['admission.ts', 'index.ts', 'projection.ts', 'repository.ts'];

function moduleReferences(path: string): string[] {
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
  const references: string[] = [];
  function visit(node: ts.Node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
      references.push(node.moduleSpecifier.text);
    }
    if (ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      const [target] = node.arguments;
      if (target && ts.isStringLiteralLike(target)) references.push(target.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return references;
}

describe('Slice 24 ownership and runtime boundary', () => {
  it('composes only the public Embedding, Reranker and 017 consumption interfaces', () => {
    expect(readdirSync(seam).sort()).toEqual(expectedFiles);
    const references = expectedFiles.flatMap(file => moduleReferences(join(seam, file)));
    expect([...new Set(references.filter(path => /(?:^|\/)(embedding|reranker)\//.test(path)))].sort())
      .toEqual(['../embedding/index.js', '../reranker/index.js']);
    expect(moduleReferences(join(seam, 'admission.ts')))
      .toContain('../../services/professional-knowledge-consumption.js');
    expect(references.filter(path => /(?:^|\/)(?:routes|fixtures|tests)\//.test(path))).toEqual([]);
  });

  it('keeps the server entry point, routes and 017 owner free of Slice 24 wiring', () => {
    const paths = [
      join(server, 'app.ts'),
      join(server, 'services/professional-knowledge-consumption.ts'),
    ];
    function addRoutes(directory: string) {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) addRoutes(path);
        else if (path.endsWith('.ts')) paths.push(path);
      }
    }
    addRoutes(join(server, 'routes'));
    expect(paths.flatMap(moduleReferences).filter(path => path.includes('dense-retrieval'))).toEqual([]);
  });
});
