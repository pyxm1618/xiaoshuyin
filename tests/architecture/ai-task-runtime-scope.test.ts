import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();

function walk(dir: string, extension = '.ts'): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(path, extension));
    else if (entry.isFile() && entry.name.endsWith(extension)) out.push(path);
  }
  return out;
}

function productionFiles(): string[] {
  return [
    ...walk(join(root, 'apps/server/api/src')),
    ...walk(join(root, 'packages')).filter(path => path.includes('/src/')),
  ];
}

const executeFile = join(root, 'apps/server/api/src/ai/task-runtime/execute.ts');

describe('A2 task-runtime SDK scope', () => {
  it('is the only production module that imports the AI SDK or admitted @ai-sdk/openai-compatible, and never its test transport', () => {
    const aiImporters: string[] = [];
    const testTransportImporters: string[] = [];
    const admittedCompatImporters: string[] = [];
    const forbiddenProviderSdkImporters: string[] = [];
    for (const path of productionFiles()) {
      const source = readFileSync(path, 'utf8');
      const rel = relative(root, path);
      if (/(?:from\s+|import\s*\()\s*['"]ai['"]/.test(source)) aiImporters.push(rel);
      if (/(?:from\s+|import\s*\()\s*['"]ai\/test['"]/.test(source)) testTransportImporters.push(rel);
      if (/(?:from\s+|import\s*\()\s*['"]@ai-sdk\/openai-compatible['"]/.test(source)) {
        admittedCompatImporters.push(rel);
      }
      if (/(?:from\s+|import\s*\()\s*['"](?:openai|anthropic|@ai-sdk\/(?!openai-compatible['"])|langchain)/.test(source)) {
        forbiddenProviderSdkImporters.push(rel);
      }
    }
    expect(aiImporters).toEqual(['apps/server/api/src/ai/task-runtime/execute.ts']);
    expect(testTransportImporters).toEqual([]);
    expect(admittedCompatImporters).toEqual(['apps/server/api/src/ai/task-runtime/execute.ts']);
    expect(forbiddenProviderSdkImporters).toEqual([]);
  });

  it('keeps the bounded execution module unwired from any production route or composition root', () => {
    const importers = productionFiles()
      .filter(path => path !== executeFile)
      .filter(path => /task-runtime\/execute(?:\.js)?['"]/.test(readFileSync(path, 'utf8')))
      .map(path => relative(root, path));
    expect(importers).toEqual([]);
  });

  it('pins only admitted AI SDK dependencies and disables SDK autonomy at the call site', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'apps/server/api/package.json'), 'utf8'));
    const aiEntries = Object.entries(pkg.dependencies as Record<string, string>)
      .filter(([name]) => name === 'ai' || name.startsWith('@ai-sdk/'))
      .sort(([a], [b]) => a.localeCompare(b));
    expect(aiEntries).toEqual([
      ['@ai-sdk/openai-compatible', '3.0.100'],
      ['ai', '7.1.1'],
    ]);

    const source = readFileSync(executeFile, 'utf8');
    expect(source).toContain('createOpenAICompatible');
    expect(source).toContain('max_completion_tokens');
    expect(source).toContain('enable_thinking: false');
    expect(source).toContain('maxRetries: 0');
    expect(source).toContain('model.doGenerate(options)');
    expect(source).toContain("redirect: 'manual'");
    expect(source).toContain("fallbackPolicy === 'NONE'");
    expect(source).not.toContain('streamText(');
    expect(source).not.toContain('generateObject(');
    expect(source).not.toContain('createGateway');
  });
});
