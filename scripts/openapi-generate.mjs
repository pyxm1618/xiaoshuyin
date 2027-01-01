#!/usr/bin/env bun
/**
 * openapi-generate.mjs — Generate the OpenAPI artifact + TypeScript types.
 *
 * The document is built from the same Zod contracts the routes use
 * (`apps/server/api/src/openapi-spec.ts`). The frozen YAML remains the
 * Source of Truth; `openapi-check` proves semantic equivalence.
 */

import { writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = new URL('..', import.meta.url).pathname;
const OUT_DIR = join(ROOT, 'packages', 'generated');
const SPEC_PATH = join(OUT_DIR, 'openapi.json');
const TYPES_PATH = join(OUT_DIR, 'openapi.d.ts');

// The public recheck schema intentionally uses the exact singleton array
// representation accepted by the existing protected frontend compiler.
// openapi-typescript's default CLI does not preserve minItems/maxItems as
// tuple length. Normalize just the two exact AVAILABLE branch schemas in
// an ephemeral type-only projection. The public OpenAPI bytes are untouched;
// every other schema and generated type is passed through unchanged.
function exactTypeProjection(spec) {
  const typeSpec = structuredClone(spec);
  const members = typeSpec.paths['/api/v1/cases/{id}/scene'].get.responses['200']
    .content['application/json'].schema.anyOf;
  let count = 0;
  for (const member of members) {
    const p = member.properties;
    if (p?.status?.const !== 'AVAILABLE' || !p.manualReview || !p.allowedActions) continue;
    const allowed = p.allowedActions;
    if (Object.keys(allowed).sort().join(',') !== 'items,maxItems,minItems,type' ||
        allowed.type !== 'array' || allowed.minItems !== 1 || allowed.maxItems !== 1 ||
        Object.keys(allowed.items ?? {}).sort().join(',') !== 'const,type' ||
        allowed.items.type !== 'string' || allowed.items.const !== 'RECHECK_PROBLEM_FORMULATION') {
      throw new Error('Unexpected strict M1 private recheck action type projection');
    }
    p.allowedActions = {type:'array', prefixItems:[allowed.items], items:false, minItems:1};
    count += 1;
  }
  if (count !== 2) throw new Error('Expected exactly two strict M1 private recheck AVAILABLE type projections');
  return typeSpec;
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });

  const { buildOpenApiDocument } = await import(
    join(ROOT, 'apps/server/api/src/openapi-spec.ts')
  );
  const spec = buildOpenApiDocument();

  const pathCount = Object.keys(spec.paths ?? {}).length;
  console.log(`  Detected ${pathCount} paths`);

  writeFileSync(SPEC_PATH, JSON.stringify(spec, null, 2) + '\n');
  console.log(`Generated: ${SPEC_PATH}`);

  const typeDirectory = mkdtempSync(join(tmpdir(), 'xsy-openapi-types-'));
  try {
    const typeInput = join(typeDirectory, 'equivalent-types.json');
    writeFileSync(typeInput, JSON.stringify(exactTypeProjection(spec), null, 2) + '\n');
    execFileSync('bunx', ['openapi-typescript', typeInput, '-o', TYPES_PATH], {
      cwd: ROOT,
      encoding: 'utf-8',
      timeout: 60000,
    });
  } finally {
    rmSync(typeDirectory, { recursive:true, force:true });
  }
  console.log(`Generated: ${TYPES_PATH}`);
  console.log('openapi-generate: OK');
}

main().catch((err) => {
  console.error('openapi-generate: FAIL —', err.message);
  process.exit(1);
});