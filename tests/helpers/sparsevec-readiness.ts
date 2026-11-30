import { createHash } from 'node:crypto';

export const SPARSE_D = 1_000_000_000;
export const SPARSE_IP_REL_TOL = 1e-5;
export const DENSE_COSINE_ABS_TOL = 1.25e-4;
export const FUSION_RECOMPUTE_ABS_TOL = 1e-12;
export const EVIDENCE_PATH = 'tests/evidence/sparsevec-readiness-stage-a.json';
export const MANIFEST_PATH = 'tests/fixtures/sparsevec-readiness/chinese-sample-manifest.json';

export const PINNED_PGVECTOR_VERSION = '0.8.7';
export const PINNED_PGVECTOR_IMAGE_REF =
  'pgvector/pgvector:0.8.7-pg18-trixie@sha256:5895949dfcdf308eb0cd31c950c93c14895c77f33fbedfecf1fa511ab1d4bcd2';
export const FROZEN_SPEC_HEAD = '8792c4cf4e366b5507ac451a68cd31b73e7f5261';
export const FROZEN_SPEC_BLOB = '77d1caf4de6fdead3efcdb0cf3e8c594d444efbd';

export const EVIDENCE_MODE_SAFE_REPOSITORY_NUMERIC = 'SAFE_REPOSITORY_NUMERIC_EVIDENCE';
export const EVIDENCE_MODE_EXTERNAL_IMMUTABLE_REFERENCE = 'EXTERNAL_IMMUTABLE_REFERENCE';
export const EVIDENCE_MODE_NOT_EVALUATED = 'NOT_EVALUATED';
export const EVIDENCE_MODE_VALUES = [
  EVIDENCE_MODE_SAFE_REPOSITORY_NUMERIC,
  EVIDENCE_MODE_EXTERNAL_IMMUTABLE_REFERENCE,
  EVIDENCE_MODE_NOT_EVALUATED,
] as const;
export type EvidenceMode = (typeof EVIDENCE_MODE_VALUES)[number];

export type SparseRejectCode =
  | 'SPARSE_MISSING'
  | 'INDEX_OUT_OF_RANGE'
  | 'NON_CANONICAL_ORDER'
  | 'DUPLICATE_INDEX'
  | 'NONFINITE_VALUE'
  | 'FLOAT32_OVERFLOW'
  | 'FLOAT32_UNDERFLOW_TO_ZERO'
  | 'EMPTY_SPARSE'
  | 'INVALID_EXPERIMENT_CONFIG'
  | 'DENSE_ZERO_VECTOR';

export type VerificationFlag = 'VERIFIED' | 'FAIL' | 'BLOCKED' | 'UNKNOWN' | 'NOT_EVALUATED';

export interface SparseEntryInput {
  readonly index: number;
  readonly value: number;
}

export interface MappedSparseCoordinate {
  readonly coord: number; // 1-based SQL coordinate = index + 1
  readonly value: number; // Math.fround(value)
}

export interface SparseMappingResult {
  readonly ok: true;
  readonly dimension: number;
  readonly entries: readonly MappedSparseCoordinate[];
  readonly canonicalText: string;
  readonly nnz: number;
  readonly observedMinIndex: number;
  readonly observedMaxIndex: number;
  readonly sparseVocabularyBound: number | 'NOT_PROVIDED';
}

export interface SparseMappingFailure {
  readonly ok: false;
  readonly code: SparseRejectCode;
  readonly detail: string;
}

export interface SparsePreflightResult {
  readonly ok: true;
  readonly sparseVocabularyBound: number | 'NOT_PROVIDED';
}

export interface SparsePreflightFailure {
  readonly ok: false;
  readonly code: 'INVALID_EXPERIMENT_CONFIG';
  readonly detail: string;
}

export type ProviderPreflightResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly kind: 'BLOCKED'; readonly blockedReason: string }
  | { readonly ok: false; readonly kind: 'FAIL'; readonly reason: string };

/**
 * Provider pre-call gate (Plan §10.1). Only real execution prerequisites:
 * Slice 20 runtime config (credential + approved endpoint) and experiment
 * namespace preflight. No external evidence bundle is required before the call.
 */
export function resolveProviderPreflight(params: {
  readonly docConfig: { readonly sparseVocabularyMax?: number } | null;
  readonly queryConfig: { readonly sparseVocabularyMax?: number } | null;
  readonly docErrorCode?: string | null;
  readonly queryErrorCode?: string | null;
}): ProviderPreflightResult {
  if (!params.docConfig) {
    return {
      ok: false,
      kind: 'BLOCKED',
      blockedReason: `BLOCKED:${params.docErrorCode ?? 'CONFIG_MISSING'}`,
    };
  }
  if (!params.queryConfig) {
    return {
      ok: false,
      kind: 'BLOCKED',
      blockedReason: `BLOCKED:${params.queryErrorCode ?? 'CONFIG_MISSING'}`,
    };
  }
  const docPreflight = preflightSparseVocabularyBound(params.docConfig.sparseVocabularyMax);
  const queryPreflight = preflightSparseVocabularyBound(params.queryConfig.sparseVocabularyMax);
  if (!docPreflight.ok || !queryPreflight.ok) {
    return {
      ok: false,
      kind: 'FAIL',
      reason: 'INVALID_EXPERIMENT_CONFIG: sparseVocabularyMax > D or invalid',
    };
  }
  return { ok: true };
}

export function preflightSparseVocabularyBound(
  sparseVocabularyMax?: number,
): SparsePreflightResult | SparsePreflightFailure {
  if (sparseVocabularyMax === undefined) {
    return { ok: true, sparseVocabularyBound: 'NOT_PROVIDED' };
  }
  if (!Number.isSafeInteger(sparseVocabularyMax) || sparseVocabularyMax <= 0 || sparseVocabularyMax > SPARSE_D) {
    return {
      ok: false,
      code: 'INVALID_EXPERIMENT_CONFIG',
      detail: `sparseVocabularyMax=${String(sparseVocabularyMax)} exceeds D=${SPARSE_D} or is invalid`,
    };
  }
  return { ok: true, sparseVocabularyBound: sparseVocabularyMax };
}

function validateEntryIndexAndValue(
  entry: SparseEntryInput,
  bound: number | 'NOT_PROVIDED',
): SparseMappingFailure | null {
  if (!entry || typeof entry !== 'object') {
    return { ok: false, code: 'SPARSE_MISSING', detail: 'Sparse entry must be an object' };
  }
  const { index, value } = entry;
  if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || index >= SPARSE_D) {
    return { ok: false, code: 'INDEX_OUT_OF_RANGE', detail: `index ${String(index)} out of [0, ${SPARSE_D - 1}]` };
  }
  if (bound !== 'NOT_PROVIDED' && index >= bound) {
    return {
      ok: false,
      code: 'INDEX_OUT_OF_RANGE',
      detail: `index ${index} >= sparseVocabularyMax ${bound}`,
    };
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { ok: false, code: 'NONFINITE_VALUE', detail: `non-finite value at index ${index}` };
  }
  const f = Math.fround(value);
  if (!Number.isFinite(f)) {
    return { ok: false, code: 'FLOAT32_OVERFLOW', detail: `float32 overflow at index ${index}` };
  }
  if (value !== 0 && f === 0) {
    return { ok: false, code: 'FLOAT32_UNDERFLOW_TO_ZERO', detail: `float32 underflow at index ${index}` };
  }
  return null;
}

function finalizeMappedEntries(
  nonZeroZeroBased: readonly { index: number; value: number }[],
  sparseVocabularyBound: number | 'NOT_PROVIDED',
): SparseMappingResult | SparseMappingFailure {
  if (nonZeroZeroBased.length === 0) {
    return { ok: false, code: 'EMPTY_SPARSE', detail: 'Sparse vector is empty after zero removal' };
  }
  const mapped: MappedSparseCoordinate[] = nonZeroZeroBased.map((e) => ({
    coord: e.index + 1,
    value: Math.fround(e.value),
  }));
  const canonicalText = `{${mapped.map((e) => `${e.coord}:${e.value}`).join(',')}}/${SPARSE_D}`;
  return {
    ok: true,
    dimension: SPARSE_D,
    entries: mapped,
    canonicalText,
    nnz: mapped.length,
    observedMinIndex: nonZeroZeroBased[0].index,
    observedMaxIndex: nonZeroZeroBased[nonZeroZeroBased.length - 1].index,
    sparseVocabularyBound,
  };
}

/**
 * Actual Slice 20 Port -> DB mapping (Plan §6).
 * Strictly rejects non-ascending payloads without sorting.
 */
export function mapActualPortSparseToPgSparsevec(
  sparse: readonly SparseEntryInput[] | null | undefined,
  options: { readonly sparseVocabularyMax?: number } = {},
): SparseMappingResult | SparseMappingFailure {
  const preflight = preflightSparseVocabularyBound(options.sparseVocabularyMax);
  if (!preflight.ok) return preflight;

  if (sparse === null || sparse === undefined || !Array.isArray(sparse)) {
    return { ok: false, code: 'SPARSE_MISSING', detail: 'Sparse payload is null or missing' };
  }

  let prevIndex = -1;
  const nonZero: { index: number; value: number }[] = [];
  for (const entry of sparse) {
    const err = validateEntryIndexAndValue(entry, preflight.sparseVocabularyBound);
    if (err) return err;

    if (entry.index === prevIndex) {
      return { ok: false, code: 'DUPLICATE_INDEX', detail: `Duplicate index ${entry.index}` };
    }
    if (entry.index < prevIndex) {
      return {
        ok: false,
        code: 'NON_CANONICAL_ORDER',
        detail: `Non-ascending actual Port index ${entry.index} after ${prevIndex}`,
      };
    }
    prevIndex = entry.index;

    const f = Math.fround(entry.value);
    if (f !== 0) {
      nonZero.push({ index: entry.index, value: f });
    }
  }

  return finalizeMappedEntries(nonZero, preflight.sparseVocabularyBound);
}

/**
 * Architecture-only synthetic fixture canonicalizer (Plan §6 AS-02).
 * Never callable from the actual Provider -> DB execution path.
 */
export function canonicalizeSyntheticSparseForArchitectureTest(
  sparse: readonly SparseEntryInput[] | null | undefined,
  options: { readonly sparseVocabularyMax?: number } = {},
): SparseMappingResult | SparseMappingFailure {
  const preflight = preflightSparseVocabularyBound(options.sparseVocabularyMax);
  if (!preflight.ok) return preflight;

  if (sparse === null || sparse === undefined || !Array.isArray(sparse)) {
    return { ok: false, code: 'SPARSE_MISSING', detail: 'Sparse payload is null or missing' };
  }

  const seen = new Set<number>();
  const validated: { index: number; value: number }[] = [];
  for (const entry of sparse) {
    const err = validateEntryIndexAndValue(entry, preflight.sparseVocabularyBound);
    if (err) return err;
    if (seen.has(entry.index)) {
      return { ok: false, code: 'DUPLICATE_INDEX', detail: `Duplicate index ${entry.index}` };
    }
    seen.add(entry.index);
    validated.push({ index: entry.index, value: Math.fround(entry.value) });
  }

  validated.sort((a, b) => a.index - b.index);
  const nonZero = validated.filter((e) => e.value !== 0);
  return finalizeMappedEntries(nonZero, preflight.sparseVocabularyBound);
}

export function parsePgSparsevecText(text: string): {
  readonly dimension: number;
  readonly entries: readonly MappedSparseCoordinate[];
} {
  const slashIdx = text.lastIndexOf('/');
  if (slashIdx <= 0 || !text.startsWith('{') || text[slashIdx - 1] !== '}') {
    throw new Error(`Invalid pgvector sparsevec text: ${text}`);
  }
  const dimension = Number(text.slice(slashIdx + 1));
  const body = text.slice(1, slashIdx - 1);
  if (body.length === 0) {
    return { dimension, entries: [] };
  }
  const entries: MappedSparseCoordinate[] = body.split(',').map((pair) => {
    const colon = pair.indexOf(':');
    if (colon <= 0) throw new Error(`Invalid sparsevec pair: ${pair}`);
    return {
      coord: Number(pair.slice(0, colon)),
      value: Math.fround(Number(pair.slice(colon + 1))),
    };
  });
  return { dimension, entries };
}

export function referenceSparseInnerProduct(
  a: readonly MappedSparseCoordinate[],
  b: readonly MappedSparseCoordinate[],
): number {
  let i = 0;
  let j = 0;
  let sum = 0;
  while (i < a.length && j < b.length) {
    if (a[i].coord === b[j].coord) {
      sum += Math.fround(a[i].value) * Math.fround(b[j].value);
      i++;
      j++;
    } else if (a[i].coord < b[j].coord) {
      i++;
    } else {
      j++;
    }
  }
  return sum;
}

export function referenceDenseCosine(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length || a.length === 0) {
    throw new Error(`Dense dimension mismatch: ${a.length} vs ${b.length}`);
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = Math.fround(a[i]);
    const vb = Math.fround(b[i]);
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  if (normA === 0 || normB === 0) {
    throw new Error('DENSE_ZERO_VECTOR');
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export type DbProbeMode = 'RUN' | 'FAIL' | 'SKIP';

export function resolveDbProbeMode(env: NodeJS.ProcessEnv): {
  readonly mode: DbProbeMode;
  readonly kind: 'CI_STAGE_A_IDENTITY' | 'MANUAL_OPT_IN' | 'PARTIAL_IDENTITY' | 'NONE';
  readonly reason: string;
} {
  const nonEmpty = (k: string) => typeof env[k] === 'string' && env[k]!.trim().length > 0;
  const ciStageA =
    env.PGVECTOR_STAGE === 'STAGE_A' &&
    env.PGVECTOR_ENVIRONMENT_KIND === 'CI_INTEGRATION' &&
    env.PGVECTOR_EXPECTED_VERSION === PINNED_PGVECTOR_VERSION &&
    env.PGVECTOR_IMAGE_REF === PINNED_PGVECTOR_IMAGE_REF &&
    nonEmpty('PGVECTOR_ENVIRONMENT_ID') &&
    nonEmpty('PGVECTOR_REPOSITORY_COMMIT') &&
    nonEmpty('GITHUB_RUN_ID');

  if (ciStageA) {
    return { mode: 'RUN', kind: 'CI_STAGE_A_IDENTITY', reason: 'CI Stage-A identity verified' };
  }

  const manualOptIn =
    env.SPARSEVEC_DB_READINESS_TEST === '1' &&
    env.PGVECTOR_EXPECTED_VERSION === PINNED_PGVECTOR_VERSION &&
    env.PGVECTOR_IMAGE_REF === PINNED_PGVECTOR_IMAGE_REF;

  if (manualOptIn) {
    return { mode: 'RUN', kind: 'MANUAL_OPT_IN', reason: 'Manual Stage-A opt-in verified' };
  }

  const anyIdentitySet =
    nonEmpty('PGVECTOR_STAGE') ||
    nonEmpty('PGVECTOR_ENVIRONMENT_KIND') ||
    nonEmpty('PGVECTOR_EXPECTED_VERSION') ||
    nonEmpty('PGVECTOR_IMAGE_REF') ||
    nonEmpty('SPARSEVEC_DB_READINESS_TEST');

  if (anyIdentitySet) {
    return {
      mode: 'FAIL',
      kind: 'PARTIAL_IDENTITY',
      reason: 'Partial Stage-A DB identity supplied without complete CI_STAGE_A_IDENTITY or MANUAL_OPT_IN',
    };
  }

  return {
    mode: 'SKIP',
    kind: 'NONE',
    reason: 'NOT_EVALUATED: no Stage A identity',
  };
}

export function deriveMappingContractVerified(checks: Record<string, boolean>): VerificationFlag {
  const values = Object.values(checks);
  if (values.length === 0) return 'NOT_EVALUATED';
  return values.every(Boolean) ? 'VERIFIED' : 'FAIL';
}

export interface ManifestDocument {
  readonly doc_id: string;
  readonly source_title: string;
  readonly source_authority: string;
  readonly source_url: string;
  readonly source_published: string;
  readonly anchor: string;
  readonly extraction_rule_id: string;
  readonly excerpt: string;
  readonly text_sha256: string;
  readonly source_fetched_at: string;
  readonly http_status: number;
  readonly rights_basis: string;
  readonly outbound_permission: string;
  readonly contains_personal_data: boolean;
}

export interface ManifestQuery {
  readonly query_id: string;
  readonly query_text: string;
  readonly query_sha256: string;
  readonly expected_doc_id: string;
  readonly key_term: string;
  readonly distractor_doc_ids: readonly string[];
}

export interface ChineseSampleManifest {
  readonly manifest_id: string;
  readonly manifest_version: number;
  readonly privacy_assertion: string;
  readonly documents: readonly ManifestDocument[];
  readonly queries: readonly ManifestQuery[];
}

export function sha256Utf8(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function validateChineseManifest(
  raw: unknown,
): { ok: true; manifest: ChineseSampleManifest } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object') {
    return { ok: false, errors: ['Manifest must be an object'] };
  }
  const m = raw as Record<string, unknown>;
  if (m.manifest_id !== 's21-chinese-sample-v1') errors.push('manifest_id mismatch');
  if (m.manifest_version !== 1) errors.push('manifest_version must be 1');
  if (m.privacy_assertion !== 'NO_FAMILY_MINOR_PATIENT_PRIVATE_DATA') errors.push('privacy_assertion mismatch');

  const docs = Array.isArray(m.documents) ? (m.documents as ManifestDocument[]) : null;
  const queries = Array.isArray(m.queries) ? (m.queries as ManifestQuery[]) : null;
  if (!docs || docs.length !== 6) errors.push('documents must have length 6');
  if (!queries || queries.length !== 3) errors.push('queries must have length 3');
  if (errors.length > 0 || !docs || !queries) {
    return { ok: false, errors };
  }

  const docMap = new Map<string, ManifestDocument>();
  for (const d of docs) {
    if (docMap.has(d.doc_id)) errors.push(`duplicate doc_id ${d.doc_id}`);
    docMap.set(d.doc_id, d);
    if (d.source_authority !== '中华人民共和国教育部（moe.gov.cn）') errors.push(`${d.doc_id}: invalid source_authority`);
    if (d.extraction_rule_id !== 'S21-EXTRACT-V1') errors.push(`${d.doc_id}: invalid extraction_rule_id`);
    if (d.http_status !== 200) errors.push(`${d.doc_id}: http_status must be 200`);
    if (d.rights_basis !== 'PUBLIC_OFFICIAL_GOVERNMENT_INFORMATION') errors.push(`${d.doc_id}: invalid rights_basis`);
    if (d.outbound_permission !== 'PERMITTED_PUBLIC_NONPERSONAL') errors.push(`${d.doc_id}: invalid outbound_permission`);
    if (d.contains_personal_data !== false) errors.push(`${d.doc_id}: contains_personal_data must be false`);

    const anchorNfkc = d.anchor.normalize('NFKC');
    if (!d.excerpt.startsWith(anchorNfkc)) errors.push(`${d.doc_id}: excerpt does not start with NFKC anchor`);
    const cpLen = Array.from(d.excerpt).length;
    if (cpLen < 30 || cpLen > 400) errors.push(`${d.doc_id}: excerpt length ${cpLen} outside [30, 400]`);
    if (sha256Utf8(d.excerpt) !== d.text_sha256) errors.push(`${d.doc_id}: text_sha256 mismatch`);
  }

  const expectedTargets = new Set<string>();
  const queryIds = new Set<string>();
  for (const q of queries) {
    if (queryIds.has(q.query_id)) errors.push(`duplicate query_id ${q.query_id}`);
    queryIds.add(q.query_id);
    if (sha256Utf8(q.query_text.normalize('NFKC')) !== q.query_sha256) {
      errors.push(`${q.query_id}: query_sha256 mismatch`);
    }
    expectedTargets.add(q.expected_doc_id);
    const keyNfkc = q.key_term.normalize('NFKC');
    if (!q.query_text.normalize('NFKC').includes(keyNfkc)) {
      errors.push(`${q.query_id}: key_term absent from query_text`);
    }
    const target = docMap.get(q.expected_doc_id);
    if (!target) {
      errors.push(`${q.query_id}: expected_doc_id ${q.expected_doc_id} not found`);
    } else if (!target.excerpt.includes(keyNfkc)) {
      errors.push(`${q.query_id}: key_term absent from target ${q.expected_doc_id}`);
    }
    for (const distId of q.distractor_doc_ids) {
      const dist = docMap.get(distId);
      if (!dist) {
        errors.push(`${q.query_id}: distractor ${distId} not found`);
      } else if (dist.excerpt.includes(keyNfkc)) {
        errors.push(`${q.query_id}: key_term present in distractor ${distId}`);
      }
    }
  }

  if (expectedTargets.size !== 3 || !expectedTargets.has('D01') || !expectedTargets.has('D02') || !expectedTargets.has('D03')) {
    errors.push('target set must be exactly {D01, D02, D03}');
  }

  return errors.length === 0 ? { ok: true, manifest: m as unknown as ChineseSampleManifest } : { ok: false, errors };
}

export interface FusionCandidateInput {
  readonly sample_id: string;
  readonly raw_dense: number;
  readonly raw_sparse: number;
}

export interface FusionScoredCandidate {
  readonly sample_id: string;
  readonly raw_dense: number;
  readonly raw_sparse: number;
  readonly norm_dense: number;
  readonly norm_sparse: number;
  readonly fused: number;
}

export interface FusionQueryResult {
  readonly query_id: string;
  readonly expected_doc_id: string;
  readonly ranked_doc_ids: readonly string[];
  readonly candidates: readonly FusionScoredCandidate[];
  readonly strict_first: boolean;
  readonly recompute_max_abs_diff: number;
}

export function computeFixedFusion(
  queryId: string,
  expectedDocId: string,
  candidates: readonly FusionCandidateInput[],
): FusionQueryResult {
  if (!Array.isArray(candidates) || candidates.length !== 6) {
    throw new Error(`FUSION_INVALID_CANDIDATE_COUNT: expected 6, got ${Array.isArray(candidates) ? candidates.length : 0}`);
  }
  const seen = new Set<string>();
  for (const c of candidates) {
    if (!c || typeof c.sample_id !== 'string' || seen.has(c.sample_id)) {
      throw new Error(`FUSION_DUPLICATE_OR_INVALID_ID: ${String(c?.sample_id)}`);
    }
    seen.add(c.sample_id);
    if (typeof c.raw_dense !== 'number' || !Number.isFinite(c.raw_dense)) {
      throw new Error(`FUSION_NONFINITE_DENSE: ${c.sample_id}`);
    }
    if (typeof c.raw_sparse !== 'number' || !Number.isFinite(c.raw_sparse)) {
      throw new Error(`FUSION_NONFINITE_SPARSE: ${c.sample_id}`);
    }
  }

  const minDense = Math.min(...candidates.map((c) => c.raw_dense));
  const maxDense = Math.max(...candidates.map((c) => c.raw_dense));
  const minSparse = Math.min(...candidates.map((c) => c.raw_sparse));
  const maxSparse = Math.max(...candidates.map((c) => c.raw_sparse));

  const scored: FusionScoredCandidate[] = candidates.map((c) => {
    const norm_dense = maxDense > minDense ? (c.raw_dense - minDense) / (maxDense - minDense) : 0;
    const norm_sparse = maxSparse > minSparse ? (c.raw_sparse - minSparse) / (maxSparse - minSparse) : 0;
    const fused = 0.5 * norm_dense + 0.5 * norm_sparse;
    return {
      sample_id: c.sample_id,
      raw_dense: c.raw_dense,
      raw_sparse: c.raw_sparse,
      norm_dense,
      norm_sparse,
      fused,
    };
  });

  scored.sort((a, b) => {
    if (b.fused !== a.fused) return b.fused - a.fused;
    return a.sample_id < b.sample_id ? -1 : a.sample_id > b.sample_id ? 1 : 0;
  });

  const target = scored.find((s) => s.sample_id === expectedDocId);
  const strict_first = Boolean(
    target && scored.every((s) => s.sample_id === expectedDocId || target.fused > s.fused),
  );

  // Independent recomputation check
  let maxAbsDiff = 0;
  for (const s of scored) {
    const nd = maxDense > minDense ? (s.raw_dense - minDense) / (maxDense - minDense) : 0;
    const ns = maxSparse > minSparse ? (s.raw_sparse - minSparse) / (maxSparse - minSparse) : 0;
    const f = 0.5 * nd + 0.5 * ns;
    maxAbsDiff = Math.max(
      maxAbsDiff,
      Math.abs(s.norm_dense - nd),
      Math.abs(s.norm_sparse - ns),
      Math.abs(s.fused - f),
    );
  }

  return {
    query_id: queryId,
    expected_doc_id: expectedDocId,
    ranked_doc_ids: scored.map((s) => s.sample_id),
    candidates: scored,
    strict_first,
    recompute_max_abs_diff: maxAbsDiff,
  };
}

export function deriveFusionPrototypeVerified(params: {
  readonly fusionMechanicsOk: boolean;
  readonly lowerTechnicalFlagsVerified: boolean;
  readonly chineseQueriesPassed: number;
}): VerificationFlag {
  if (!params.fusionMechanicsOk) return 'FAIL';
  if (!params.lowerTechnicalFlagsVerified) return 'NOT_EVALUATED';
  return params.chineseQueriesPassed === 3 ? 'VERIFIED' : 'UNKNOWN';
}

export function parsePgDenseVectorText(text: string): number[] {
  const trimmed = text.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error('Invalid pgvector dense text');
  }
  const body = trimmed.slice(1, -1);
  if (body.length === 0) return [];
  return body.split(',').map((part) => Math.fround(Number(part)));
}

function canonicalizeForHash(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeForHash);
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) out[key] = canonicalizeForHash(source[key]);
    return out;
  }
  return value;
}

export function canonicalSerialize(value: unknown): string {
  return JSON.stringify(canonicalizeForHash(value));
}

export function sha256Canonical(value: unknown): string {
  return sha256Utf8(canonicalSerialize(value));
}

export interface ModeAProviderConfig {
  readonly configured_model_id: string;
  readonly model_version_label: string;
  readonly output_type: string;
  readonly dense_dimension: number;
  readonly document_text_type: string;
  readonly query_text_type: string;
  readonly endpoint_config_fingerprint: string;
}

export interface ModeAProviderCall {
  readonly role: 'document' | 'query';
  readonly text_type: 'document' | 'query';
  readonly request_id: string;
  readonly provider_request_id: string;
  readonly sample_ids: readonly string[];
}

export interface ModeAItem {
  readonly sample_id: string;
  readonly role: 'document' | 'query';
  readonly provider_request_id: string;
  readonly dense: readonly number[];
  readonly sparse: readonly { readonly index: number; readonly value: number }[];
}

export interface ModeADbReadback {
  readonly sample_id: string;
  readonly role: 'document' | 'query';
  readonly dense: readonly number[];
  readonly sparse_dimension: number;
  readonly sparse: readonly { readonly coord: number; readonly value: number }[];
}

export interface ModeAQueryDocumentResult {
  readonly query_id: string;
  readonly doc_id: string;
  readonly raw_dense: number;
  readonly raw_sparse: number;
  readonly norm_dense: number;
  readonly norm_sparse: number;
  readonly fused: number;
}

export interface RepositoryNumericEvidence {
  readonly schema_version: 1;
  readonly run_id: string;
  readonly implementation_subject_head: string;
  readonly provider_config: ModeAProviderConfig;
  readonly provider_calls: readonly ModeAProviderCall[];
  readonly items: readonly ModeAItem[];
  readonly db_readback: readonly ModeADbReadback[];
  readonly query_document_results: readonly ModeAQueryDocumentResult[];
}

export type ModeAEvidenceEvaluation =
  | { readonly state: 'COMPLETE'; readonly canonicalSha256: string }
  | { readonly state: 'INCOMPLETE'; readonly errors: string[] }
  | { readonly state: 'MISMATCH'; readonly errors: string[] };

const MODE_A_DENSE_DIMENSION = 1024;
const MODE_A_MODEL_ID = 'qwen3.7-text-embedding';
const MODE_A_OUTPUT_TYPE = 'dense+sparse';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isFiniteDenseVector(value: unknown, dimension: number): value is readonly number[] {
  return (
    Array.isArray(value) &&
    value.length === dimension &&
    value.every((entry) => isFiniteNumber(entry) && Number.isFinite(Math.fround(entry))) &&
    value.some((entry) => Math.fround(entry) !== 0)
  );
}

/**
 * Mode A evidence evaluation (Plan §14 SAFE_REPOSITORY_NUMERIC_EVIDENCE).
 * INCOMPLETE: required numeric reproduction data missing or malformed -> BLOCKED.
 * MISMATCH: present but run/lineage/hash/score/fusion inconsistent -> FAIL.
 */
export function evaluateModeANumericEvidence(
  payload: unknown,
  storedSha256: unknown,
  context: {
    readonly runId: string;
    readonly subjectHead: string;
    readonly manifest: ChineseSampleManifest;
  },
): ModeAEvidenceEvaluation {
  const incomplete: string[] = [];
  if (!isPlainObject(payload)) {
    return { state: 'INCOMPLETE', errors: ['repository_numeric_evidence missing or not an object'] };
  }
  const p = payload;
  const mismatch: string[] = [];
  const canonicalSha256 = sha256Canonical(payload);
  if (storedSha256 === undefined || storedSha256 === null) {
    incomplete.push('repository_numeric_evidence_sha256 missing');
  } else if (storedSha256 !== canonicalSha256) {
    mismatch.push('repository_numeric_evidence_sha256 does not match canonical payload bytes');
  }
  if (typeof p.run_id === 'string' && p.run_id && p.run_id !== context.runId) {
    mismatch.push('repository_numeric_evidence.run_id must equal evidence run_id');
  }
  if (typeof p.implementation_subject_head === 'string' && p.implementation_subject_head &&
      p.implementation_subject_head !== context.subjectHead) {
    mismatch.push('repository_numeric_evidence.implementation_subject_head must equal S');
  }

  const expectedIdsByRole = {
    document: context.manifest.documents.map((doc) => doc.doc_id),
    query: context.manifest.queries.map((query) => query.query_id),
  };
  const roleById = new Map([
    ...expectedIdsByRole.document.map((id) => [id, 'document'] as const),
    ...expectedIdsByRole.query.map((id) => [id, 'query'] as const),
  ]);
  const providerRequestByRole = new Map<string, string>();
  const providerRequestIds = new Set<string>();

  if (p.schema_version !== 1) incomplete.push('schema_version must be 1');
  if (typeof p.run_id !== 'string' || p.run_id.length === 0) incomplete.push('run_id missing');
  if (typeof p.implementation_subject_head !== 'string' || p.implementation_subject_head.length === 0) {
    incomplete.push('implementation_subject_head missing');
  }

  const cfg = p.provider_config;
  if (!isPlainObject(cfg)) {
    incomplete.push('provider_config missing');
  } else {
    if (cfg.configured_model_id !== MODE_A_MODEL_ID) mismatch.push('provider_config.configured_model_id mismatch');
    if (cfg.model_version_label !== 'S21-SPIKE-UNPINNED-OBSERVATION') {
      mismatch.push('provider_config.model_version_label mismatch');
    }
    if (cfg.output_type !== MODE_A_OUTPUT_TYPE) mismatch.push('provider_config.output_type mismatch');
    if (cfg.dense_dimension !== MODE_A_DENSE_DIMENSION) mismatch.push('provider_config.dense_dimension mismatch');
    if (cfg.document_text_type !== 'document') mismatch.push('provider_config.document_text_type mismatch');
    if (cfg.query_text_type !== 'query') mismatch.push('provider_config.query_text_type mismatch');
    if (typeof cfg.endpoint_config_fingerprint !== 'string' || cfg.endpoint_config_fingerprint.length === 0) {
      incomplete.push('provider_config.endpoint_config_fingerprint missing');
    }
  }

  const calls = p.provider_calls;
  if (!Array.isArray(calls) || calls.length < 2) {
    incomplete.push('provider_calls must contain exactly 2 entries');
  }
  if (Array.isArray(calls)) {
    const roles = new Set<string>();
    for (const call of calls) {
      if (!isPlainObject(call)) {
        incomplete.push('provider_calls entry malformed');
        continue;
      }
      const role = call.role;
      if (role !== 'document' && role !== 'query') {
        mismatch.push('provider_calls role invalid');
        continue;
      }
      if (roles.has(role)) mismatch.push(`provider_calls duplicate role ${role}`);
      roles.add(role);
      if (call.text_type !== role) mismatch.push(`provider_calls ${role} text_type must equal role`);
      if (typeof call.request_id !== 'string' || call.request_id.length === 0) {
        incomplete.push(`provider_calls ${role} request_id missing`);
      } else if (typeof p.run_id === 'string' && call.request_id !== `s21-${p.run_id}-${role === 'document' ? 'doc' : 'query'}`) {
        mismatch.push(`provider_calls ${role} request_id does not match the run`);
      }
      if (typeof call.provider_request_id !== 'string' || call.provider_request_id.length === 0) {
        incomplete.push(`provider_calls ${role} provider_request_id missing`);
      } else {
        if (providerRequestIds.has(call.provider_request_id)) mismatch.push('Duplicate provider_request_id across roles');
        providerRequestIds.add(call.provider_request_id);
        providerRequestByRole.set(role, call.provider_request_id);
      }
      if (!Array.isArray(call.sample_ids) || call.sample_ids.length === 0) {
        incomplete.push(`provider_calls ${role} sample_ids missing`);
      } else if (canonicalSerialize(call.sample_ids) !== canonicalSerialize(expectedIdsByRole[role])) {
        mismatch.push(`provider_calls ${role} sample_ids do not match the manifest order`);
      }
    }
    if (!roles.has('document') || !roles.has('query')) incomplete.push('provider_calls must cover both roles');
  }

  const expectedPairs = new Set<string>();
  for (const q of context.manifest.queries) {
    for (const d of context.manifest.documents) expectedPairs.add(`${q.query_id}|${d.doc_id}`);
  }

  const items = p.items;
  const itemSparseByRole = new Map<string, MappedSparseCoordinate[]>();
  const itemDenseById = new Map<string, readonly number[]>();
  if (!Array.isArray(items) || items.length < roleById.size) {
    incomplete.push('items must contain 6 documents + 3 queries');
  }
  if (Array.isArray(items)) {
    const seen = new Set<string>();
    for (const item of items) {
      if (!isPlainObject(item)) {
        incomplete.push('items entry malformed');
        continue;
      }
      const id = item.sample_id;
      const role = item.role;
      if (typeof id !== 'string' || (role !== 'document' && role !== 'query')) {
        mismatch.push('items entry has invalid sample_id or role');
        continue;
      }
      if (seen.has(id)) mismatch.push(`items duplicate sample_id ${id}`);
      seen.add(id);
      if (roleById.get(id) !== role) mismatch.push(`items unexpected ${role} sample_id ${id}`);
      if (typeof item.provider_request_id !== 'string' || item.provider_request_id.length === 0) {
        incomplete.push(`items ${id} provider_request_id missing`);
      } else if (providerRequestByRole.has(role) && item.provider_request_id !== providerRequestByRole.get(role)) {
        mismatch.push(`items ${id} provider_request_id does not match provider call`);
      }
      if (!isFiniteDenseVector(item.dense, MODE_A_DENSE_DIMENSION)) {
        (item.dense === undefined ? incomplete : mismatch)
          .push(`items ${id} dense must be a nonzero vector of ${MODE_A_DENSE_DIMENSION} finite float32 values`);
      } else {
        itemDenseById.set(id, item.dense);
      }
      const sparse = item.sparse;
      if (!Array.isArray(sparse) || sparse.length === 0) {
        incomplete.push(`items ${id} sparse missing or empty`);
        continue;
      }
      const mapped = mapActualPortSparseToPgSparsevec(
        sparse.map((entry) =>
          isPlainObject(entry) && isFiniteNumber(entry.index) && isFiniteNumber(entry.value) ? { index: entry.index, value: entry.value } : { index: Number.NaN, value: Number.NaN },
        ),
      );
      if (!mapped.ok) {
        mismatch.push(`items ${id} sparse invalid: ${mapped.code}`);
      } else {
        itemSparseByRole.set(id, [...mapped.entries]);
      }
    }
    for (const id of roleById.keys()) {
      if (!seen.has(id)) incomplete.push(`items missing sample_id ${id}`);
    }
  }

  const readbacks = p.db_readback;
  if (!Array.isArray(readbacks) || readbacks.length < roleById.size) {
    incomplete.push('db_readback must contain 9 entries');
  }
  if (Array.isArray(readbacks)) {
    const seen = new Set<string>();
    for (const row of readbacks) {
      if (!isPlainObject(row)) {
        incomplete.push('db_readback entry malformed');
        continue;
      }
      const id = row.sample_id;
      if (typeof id !== 'string') {
        incomplete.push('db_readback entry missing sample_id');
        continue;
      }
      if (seen.has(id)) mismatch.push(`db_readback duplicate sample_id ${id}`);
      seen.add(id);
      if (!roleById.has(id) || row.role !== roleById.get(id)) {
        mismatch.push(`db_readback ${id} does not match a manifest sample role`);
      }
      if (row.sparse_dimension !== SPARSE_D) {
        (row.sparse_dimension === undefined ? incomplete : mismatch).push(`db_readback ${id} sparse_dimension must be D`);
      }
      const expectedDense = itemDenseById.get(id);
      if (!isFiniteDenseVector(row.dense, MODE_A_DENSE_DIMENSION)) {
        (row.dense === undefined ? incomplete : mismatch)
          .push(`db_readback ${id} dense must be a nonzero vector of ${MODE_A_DENSE_DIMENSION} finite float32 values`);
      } else if (expectedDense && row.dense.some((value, i) => Math.fround(value) !== Math.fround(expectedDense[i]))) {
        mismatch.push(`db_readback ${id} does not equal item dense at float32 precision`);
      }
      const sparse = row.sparse;
      if (!Array.isArray(sparse) || sparse.length === 0) {
        incomplete.push(`db_readback ${id} sparse missing or empty`);
        continue;
      }
      let prevCoord = 0;
      let valid = true;
      const coords: MappedSparseCoordinate[] = [];
      for (const entry of sparse) {
        if (!isPlainObject(entry)) {
          valid = false;
          break;
        }
        const { coord, value } = entry;
        if (!isFiniteNumber(coord) || !isFiniteNumber(value) || Math.fround(value) !== value || !Number.isSafeInteger(coord) || coord < 1 || coord > SPARSE_D || coord <= prevCoord || !Number.isFinite(value)) {
          valid = false;
          break;
        }
        prevCoord = coord;
        coords.push({ coord, value: Math.fround(value) });
      }
      if (!valid) {
        mismatch.push(`db_readback ${id} sparse coordinates invalid`);
        continue;
      }
      const expectedSparse = itemSparseByRole.get(id);
      if (expectedSparse && canonicalSerialize(coords) !== canonicalSerialize(expectedSparse)) {
        mismatch.push(`db_readback ${id} does not equal mapped item sparse`);
      }
    }
  }

  const results = p.query_document_results;
  const pairById = new Map<string, ModeAQueryDocumentResult>();
  if (!Array.isArray(results)) {
    incomplete.push('query_document_results missing');
  } else {
    const seen = new Set<string>();
    for (const row of results) {
      if (!isPlainObject(row)) {
        mismatch.push('query_document_results entry malformed');
        continue;
      }
      const key = `${String(row.query_id)}|${String(row.doc_id)}`;
      if (!expectedPairs.has(key) || seen.has(key)) {
        mismatch.push(`query_document_results unexpected or duplicate pair ${key}`);
        continue;
      }
      seen.add(key);
      if (['raw_dense', 'raw_sparse', 'norm_dense', 'norm_sparse', 'fused'].every((field) => isFiniteNumber(row[field]))) {
        pairById.set(key, row as unknown as ModeAQueryDocumentResult);
      } else {
        mismatch.push(`query_document_results ${key} contains invalid scores`);
      }
    }
    for (const key of expectedPairs) {
      if (!seen.has(key)) incomplete.push(`query_document_results missing pair ${key}`);
    }
  }

  for (const q of context.manifest.queries) {
    const candidates: FusionCandidateInput[] = [];
    for (const d of context.manifest.documents) {
      const key = `${q.query_id}|${d.doc_id}`;
      const row = pairById.get(key);
      if (!row) continue;
      const qSparse = itemSparseByRole.get(q.query_id);
      const dSparse = itemSparseByRole.get(d.doc_id);
      if (qSparse && dSparse) {
        const refSparse = referenceSparseInnerProduct(qSparse, dSparse);
        if (Math.abs(row.raw_sparse - refSparse) > SPARSE_IP_REL_TOL * Math.max(1, Math.abs(refSparse))) {
          mismatch.push(`query_document_results ${key} raw_sparse outside tolerance`);
        }
      }
      const qDense = itemDenseById.get(q.query_id);
      const dDense = itemDenseById.get(d.doc_id);
      if (qDense && dDense) {
        const refDense = referenceDenseCosine(qDense, dDense);
        if (Math.abs(row.raw_dense - refDense) > DENSE_COSINE_ABS_TOL) {
          mismatch.push(`query_document_results ${key} raw_dense outside tolerance`);
        }
      }
      candidates.push({ sample_id: d.doc_id, raw_dense: row.raw_dense, raw_sparse: row.raw_sparse });
    }
    if (candidates.length !== context.manifest.documents.length) continue;
    const fusion = computeFixedFusion(q.query_id, q.expected_doc_id, candidates);
    for (const c of fusion.candidates) {
      const row = pairById.get(`${q.query_id}|${c.sample_id}`)!;
      if (
        Math.abs(row.norm_dense - c.norm_dense) > FUSION_RECOMPUTE_ABS_TOL ||
        Math.abs(row.norm_sparse - c.norm_sparse) > FUSION_RECOMPUTE_ABS_TOL ||
        Math.abs(row.fused - c.fused) > FUSION_RECOMPUTE_ABS_TOL
      ) {
        mismatch.push(`query_document_results ${q.query_id}|${c.sample_id} fusion does not recompute`);
      }
    }
  }
  if (mismatch.length > 0) return { state: 'MISMATCH', errors: mismatch };
  if (incomplete.length > 0) return { state: 'INCOMPLETE', errors: incomplete };
  return { state: 'COMPLETE', canonicalSha256 };
}

export type MappingOutcome = 'PASS' | 'FAIL' | 'NOT_EVALUATED';
export type ProviderOutcome = 'RAN_COMPLETE' | 'BLOCKED' | 'FAIL' | 'NOT_RUN';
export type EvidenceModeOutcome = 'COMPLETE' | 'INCOMPLETE' | 'MISMATCH' | 'NOT_EVALUATED';
export type LinkedPgvectorOutcome = 'PASS' | 'FAIL' | 'NOT_EVALUATED';

/**
 * Mechanical lower-flag derivation (Plan §15). Fake boolean flags are never set:
 * a synthetic-only DB success without a completed linked real Provider run can
 * never promote PGVECTOR_SPARSEVEC_VERIFIED to VERIFIED.
 */
export function deriveLowerFlags(input: {
  readonly mapping: MappingOutcome;
  readonly provider: ProviderOutcome;
  readonly evidenceMode: EvidenceModeOutcome;
  readonly linkedPgvector: LinkedPgvectorOutcome;
}): Pick<EvidenceFlags, 'MAPPING_CONTRACT_VERIFIED' | 'SPARSE_PAYLOAD_VERIFIED' | 'PGVECTOR_SPARSEVEC_VERIFIED'> {
  const mapping: VerificationFlag =
    input.mapping === 'PASS' ? 'VERIFIED' : input.mapping === 'FAIL' ? 'FAIL' : 'NOT_EVALUATED';

  let sparse: VerificationFlag;
  if (input.provider === 'FAIL' || input.evidenceMode === 'MISMATCH') {
    sparse = 'FAIL';
  } else if (input.provider === 'RAN_COMPLETE' && input.evidenceMode === 'COMPLETE') {
    sparse = 'VERIFIED';
  } else if (input.provider === 'BLOCKED' || input.provider === 'RAN_COMPLETE') {
    sparse = 'BLOCKED';
  } else {
    sparse = 'NOT_EVALUATED';
  }

  let pgvector: VerificationFlag;
  if (input.linkedPgvector === 'FAIL') {
    pgvector = 'FAIL';
  } else if (
    input.linkedPgvector === 'PASS' &&
    input.provider === 'RAN_COMPLETE' &&
    input.evidenceMode === 'COMPLETE'
  ) {
    pgvector = 'VERIFIED';
  } else {
    pgvector = 'NOT_EVALUATED';
  }

  return {
    MAPPING_CONTRACT_VERIFIED: mapping,
    SPARSE_PAYLOAD_VERIFIED: sparse,
    PGVECTOR_SPARSEVEC_VERIFIED: pgvector,
  };
}

export interface EvidenceFlags {
  readonly MAPPING_CONTRACT_VERIFIED: VerificationFlag;
  readonly SPARSE_PAYLOAD_VERIFIED: VerificationFlag;
  readonly PGVECTOR_SPARSEVEC_VERIFIED: VerificationFlag;
  readonly FUSION_PROTOTYPE_VERIFIED: VerificationFlag;
}

export interface DerivedSpikeStates {
  readonly SPARSEVEC_SPIKE_PASS_STAGE_A: boolean;
  readonly candidate_a_readiness_state: 'PASS' | 'FAIL' | 'BLOCKED' | 'UNKNOWN' | 'NOT_EVALUATED';
  readonly execution_completion_state: 'COMPLETED_WITH_PASS' | 'COMPLETED_WITH_FAIL' | 'BLOCKED' | 'INCONCLUSIVE' | 'NOT_EVALUATED';
  readonly sparsevec_spike_status: 'PASS_STAGE_A' | 'FAIL' | 'BLOCKED' | 'UNKNOWN' | 'NOT_EVALUATED';
  readonly readiness_status: 'PASS_STAGE_A' | 'FAIL' | 'BLOCKED' | 'UNKNOWN' | 'NOT_EVALUATED';
  readonly rag_candidate_status:
    | 'CANDIDATE_A_SPARSEVEC_PREREQUISITE_MET_STAGE_A'
    | 'CANDIDATE_A_SPARSEVEC_PREREQUISITE_FAILED'
    | 'CANDIDATE_A_SPARSEVEC_PREREQUISITE_BLOCKED'
    | 'CANDIDATE_A_SPARSEVEC_PREREQUISITE_UNKNOWN'
    | 'CANDIDATE_A_SPARSEVEC_PREREQUISITE_NOT_EVALUATED';
}

const CORE_EVIDENCE_FLAGS = [
  'MAPPING_CONTRACT_VERIFIED',
  'SPARSE_PAYLOAD_VERIFIED',
  'PGVECTOR_SPARSEVEC_VERIFIED',
  'FUSION_PROTOTYPE_VERIFIED',
] as const;
const EVIDENCE_FLAG_VALUES = new Set<unknown>(['VERIFIED', 'FAIL', 'BLOCKED', 'UNKNOWN', 'NOT_EVALUATED']);

export function deriveSpikeEvidenceStates(params: {
  readonly flags: EvidenceFlags;
  readonly cleanup_status: 'CLEAN' | 'FAILED';
  readonly gateAndLineageValid: boolean;
}): DerivedSpikeStates {
  const vals = CORE_EVIDENCE_FLAGS.map((key) => params.flags[key]);
  if (vals.some((flag) => !EVIDENCE_FLAG_VALUES.has(flag) || flag === 'FAIL') ||
      params.cleanup_status !== 'CLEAN' || !params.gateAndLineageValid) {
    return {
      SPARSEVEC_SPIKE_PASS_STAGE_A: false,
      candidate_a_readiness_state: 'FAIL',
      execution_completion_state: 'COMPLETED_WITH_FAIL',
      sparsevec_spike_status: 'FAIL',
      readiness_status: 'FAIL',
      rag_candidate_status: 'CANDIDATE_A_SPARSEVEC_PREREQUISITE_FAILED',
    };
  }
  if (vals.includes('BLOCKED')) {
    return {
      SPARSEVEC_SPIKE_PASS_STAGE_A: false,
      candidate_a_readiness_state: 'BLOCKED',
      execution_completion_state: 'BLOCKED',
      sparsevec_spike_status: 'BLOCKED',
      readiness_status: 'BLOCKED',
      rag_candidate_status: 'CANDIDATE_A_SPARSEVEC_PREREQUISITE_BLOCKED',
    };
  }
  if (vals.includes('UNKNOWN')) {
    return {
      SPARSEVEC_SPIKE_PASS_STAGE_A: false,
      candidate_a_readiness_state: 'UNKNOWN',
      execution_completion_state: 'INCONCLUSIVE',
      sparsevec_spike_status: 'UNKNOWN',
      readiness_status: 'UNKNOWN',
      rag_candidate_status: 'CANDIDATE_A_SPARSEVEC_PREREQUISITE_UNKNOWN',
    };
  }
  if (vals.every((flag) => flag === 'VERIFIED')) {
    return {
      SPARSEVEC_SPIKE_PASS_STAGE_A: true,
      candidate_a_readiness_state: 'PASS',
      execution_completion_state: 'COMPLETED_WITH_PASS',
      sparsevec_spike_status: 'PASS_STAGE_A',
      readiness_status: 'PASS_STAGE_A',
      rag_candidate_status: 'CANDIDATE_A_SPARSEVEC_PREREQUISITE_MET_STAGE_A',
    };
  }
  return {
    SPARSEVEC_SPIKE_PASS_STAGE_A: false,
    candidate_a_readiness_state: 'NOT_EVALUATED',
    execution_completion_state: 'NOT_EVALUATED',
    sparsevec_spike_status: 'NOT_EVALUATED',
    readiness_status: 'NOT_EVALUATED',
    rag_candidate_status: 'CANDIDATE_A_SPARSEVEC_PREREQUISITE_NOT_EVALUATED',
  };
}

const REQUIRED_EVIDENCE_KEYS = [
  'schema_version',
  'evidence_kind',
  'run_id',
  'checked_at',
  'evidence_ref',
  'implementation_subject_head',
  'implementation_subject_tree_clean',
  'manifest_commit',
  'frozen_spec_head',
  'frozen_spec_blob',
  'planning_head',
  'slice19_provenance',
  'slice20_provenance',
  'stage',
  'stage_b',
  'stage_c',
  'postgres_version',
  'postgres_version_num',
  'tencentdb_kernel_version',
  'extension_name',
  'extension_version',
  'image_ref',
  'image_digest_source',
  'execution_role',
  'runtime_superuser',
  'runtime_bypassrls',
  'runtime_public_schema_create',
  'extension_owner',
  'provider_calls',
  'configured_sparse_cap',
  'sparse_vocabulary_bound',
  'sparse_dimension',
  'dense_dimension',
  'dimension_policy',
  'items',
  'observed_nnz_max',
  'observed_min_index',
  'observed_max_index',
  'evidence_mode',
  'repository_numeric_evidence',
  'repository_numeric_evidence_sha256',
  'normalized_payload_evidence_ref',
  'normalized_payload_evidence_sha256',
  'normalized_payload_evidence_version',
  'normalized_payload_evidence_media_type',
  'normalized_payload_evidence_run_id',
  'normalized_payload_evidence_subject_head',
  'mapping_result',
  'db_roundtrip_result',
  'distance_result',
  'independent_calculation',
  'tolerances',
  'index_behavior',
  'chinese_manifest_id',
  'chinese_manifest_sha256',
  'source_fingerprints',
  'queries',
  'chinese_queries_passed',
  'fusion_reference',
  'negative_probes',
  'cleanup_status',
  'limitations',
  'flags',
  'SPARSEVEC_SPIKE_PASS_STAGE_A',
  'candidate_a_readiness_state',
  'execution_completion_state',
  'sparsevec_spike_status',
  'rag_candidate_status',
  'readiness_status',
  'readiness_scope',
  'candidate_b_status',
  'candidate_c_status',
  'rag_readiness',
  'production_route_selection',
] as const;

const FORBIDDEN_SELF_REF_KEYS = new Set(['repo_head', 'final_pr_head', 'containing_commit']);
const FORBIDDEN_PRIVACY_KEYS = new Set([
  'token_metadata',
  'tokens',
  'token_ids',
  'raw_http',
  'raw_provider_envelope',
  'apiKey',
  'api_key',
  'authorization',
  'raw_body',
  'raw_response',
  'excerpt',
  'text',
  'sparse_embedding',
  'embedding',
]);
const FORBIDDEN_STATUS_TOKENS = new Set(['READY', 'SELECTED', 'WINNER', 'PRODUCTION']);

function collectAllKeys(obj: unknown, out: Set<string>): void {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    for (const item of obj) collectAllKeys(item, out);
    return;
  }
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    out.add(k);
    collectAllKeys(v, out);
  }
}

function pgFloat32Text(value: number): string {
  // PG18 uses the shortest decimal strictly inside the float32 rounding interval
  // and rounds a decimal tie toward the even coefficient.
  const absolute = Math.abs(value);
  const bits = new DataView(new ArrayBuffer(4));
  bits.setFloat32(0, absolute);
  const encoded = bits.getUint32(0);
  bits.setUint32(0, encoded - 1);
  const previous = bits.getFloat32(0);
  bits.setUint32(0, encoded + 1);
  const next = bits.getFloat32(0);
  const lower = (previous + absolute) / 2;
  const upper = Number.isFinite(next) ? (absolute + next) / 2 : absolute + (absolute - previous) / 2;
  const exactDigits = absolute.toExponential(20).split('e')[0].replace('.', '');
  for (let precision = 1; precision <= 9; precision++) {
    const [significand, power] = absolute.toExponential(precision - 1).split('e');
    let coefficient = Number(significand.replace('.', ''));
    if (coefficient % 2 === 1 && /^50*$/.test(exactDigits.slice(precision))) coefficient--;
    const decimalPower = Number(power) - precision + 1;
    const rounded = Number(`${coefficient}e${decimalPower}`);
    if (rounded <= lower || rounded >= upper) continue;
    const signed = value < 0 ? -rounded : rounded;
    const scientific = signed.toExponential();
    const exponent = Number(scientific.split('e')[1]);
    return exponent < -4 || exponent >= 6
      ? scientific.replace(/e([+-])([0-9])$/, 'e$10$2')
      : String(signed);
  }
  throw new Error('Expected finite nonzero float32 DB readback');
}

export function modeALineage(item: ModeAItem, row: ModeADbReadback) {
  const mapped = mapActualPortSparseToPgSparsevec(item.sparse);
  if (!mapped.ok) throw new Error(mapped.code);
  const readbackText = `{${row.sparse.map(({ coord, value }) => `${coord}:${pgFloat32Text(value)}`).join(',')}}/${row.sparse_dimension}`;
  return {
    sample_id: item.sample_id,
    provider_request_id: item.provider_request_id,
    normalized_sparse_sha256: sha256Utf8(JSON.stringify(item.sparse.map(({ index, value }) => ({ index, value })))),
    mapped_sparsevec_text_sha256: sha256Utf8(mapped.canonicalText),
    db_readback_sha256: sha256Utf8(readbackText),
    dense_sha256: sha256Utf8(`[${item.dense.map(Math.fround).join(',')}]`),
    nnz: mapped.nnz,
    observed_min_index: mapped.observedMinIndex,
    observed_max_index: mapped.observedMaxIndex,
  };
}

function validateModeAOuterEvidence(
  evidence: Record<string, unknown>,
  payload: RepositoryNumericEvidence,
  manifest: ChineseSampleManifest,
  errors: string[],
): void {
  const rowsById = new Map(payload.db_readback.map((row) => [row.sample_id, row]));
  const lineage = Array.isArray(evidence.items) ? evidence.items : [];
  if (lineage.length !== payload.items.length) errors.push('Outer Mode A lineage count mismatch');
  const expectedLineage = payload.items.map((item) => modeALineage(item, rowsById.get(item.sample_id)!));
  for (const expected of expectedLineage) {
    const matching = lineage.filter((row) => isPlainObject(row) && row.sample_id === expected.sample_id);
    if (matching.length !== 1 || !Object.entries(expected).every(([key, value]) => matching[0][key] === value)) {
      errors.push(`Outer Mode A lineage mismatch for ${expected.sample_id}`);
    }
  }

  const nnzMax = Math.max(...expectedLineage.map((item) => item.nnz));
  const minIndex = Math.min(...expectedLineage.map((item) => item.observed_min_index));
  const maxIndex = Math.max(...expectedLineage.map((item) => item.observed_max_index));
  if (evidence.observed_nnz_max !== nnzMax || evidence.observed_min_index !== minIndex || evidence.observed_max_index !== maxIndex) {
    errors.push('Outer Mode A observed sparse bounds do not match item lineage');
  }
  if (!isFiniteNumber(evidence.configured_sparse_cap) || !Number.isSafeInteger(evidence.configured_sparse_cap) ||
      evidence.configured_sparse_cap < nnzMax) errors.push('Configured sparse cap does not cover Mode A items');
  const bound = evidence.sparse_vocabulary_bound;
  if (bound !== 'NOT_PROVIDED' && (!isFiniteNumber(bound) || !Number.isSafeInteger(bound) || bound <= maxIndex || bound > SPARSE_D)) {
    errors.push('Configured sparse vocabulary bound does not cover Mode A items');
  }

  const calls = Array.isArray(evidence.provider_calls) ? evidence.provider_calls : [];
  if (calls.length !== payload.provider_calls.length) errors.push('Outer Mode A provider call count mismatch');
  for (const call of payload.provider_calls) {
    const matching = calls.filter((row) => isPlainObject(row) && row.role === call.role);
    const outer = matching[0];
    const config = payload.provider_config;
    if (matching.length !== 1 ||
      (['text_type', 'request_id', 'provider_request_id'] as const).some((key) => outer[key] !== call[key]) ||
      (['configured_model_id', 'model_version_label', 'output_type', 'dense_dimension', 'endpoint_config_fingerprint'] as const)
        .some((key) => outer[key] !== config[key])) {
      errors.push(`Outer Mode A provider call mismatch for ${call.role}`);
    }
  }

  const queries = Array.isArray(evidence.queries) ? evidence.queries : [];
  if (queries.length !== manifest.queries.length) errors.push('Outer Mode A query count mismatch');
  let chinesePassed = 0;
  for (const query of manifest.queries) {
    const pairs = payload.query_document_results.filter((pair) => pair.query_id === query.query_id);
    const fusion = computeFixedFusion(query.query_id, query.expected_doc_id,
      pairs.map((pair) => ({ ...pair, sample_id: pair.doc_id })));
    if (fusion.strict_first) chinesePassed++;
    const matching = queries.filter((row) => isPlainObject(row) && row.query_id === query.query_id);
    const row = matching[0];
    if (matching.length !== 1 || row.expected_doc_id !== query.expected_doc_id ||
        canonicalSerialize(row.ranked_doc_ids) !== canonicalSerialize(fusion.ranked_doc_ids) ||
        row.strict_first !== fusion.strict_first) {
      errors.push(`Outer Mode A fusion outcome mismatch for ${query.query_id}`);
      continue;
    }
    for (const [score, ranking] of [['raw_dense', 'dense_ranked_doc_ids'], ['raw_sparse', 'sparse_ranked_doc_ids']] as const) {
      const expected = [...pairs].sort((a, b) => b[score] - a[score] || a.doc_id.localeCompare(b.doc_id))
        .map((pair) => pair.doc_id);
      if (row[ranking] !== undefined && canonicalSerialize(row[ranking]) !== canonicalSerialize(expected)) {
        errors.push(`Outer Mode A ${ranking} mismatch for ${query.query_id}`);
      }
    }
    for (const key of ['raw_dense', 'raw_sparse', 'norm_dense', 'norm_sparse', 'fused'] as const) {
      const expected = Object.fromEntries(pairs.map((pair) => [pair.doc_id, pair[key]]));
      if (canonicalSerialize(row[key]) !== canonicalSerialize(expected)) {
        errors.push(`Outer Mode A ${key} mismatch for ${query.query_id}`);
      }
    }
  }
  if (evidence.chinese_queries_passed !== chinesePassed) errors.push('Mode A Chinese strict-first count mismatch');
  const flags = evidence.flags as EvidenceFlags | undefined;
  const lowerTechnicalFlagsVerified = flags?.MAPPING_CONTRACT_VERIFIED === 'VERIFIED' &&
    flags.SPARSE_PAYLOAD_VERIFIED === 'VERIFIED' && flags.PGVECTOR_SPARSEVEC_VERIFIED === 'VERIFIED';
  if (flags?.FUSION_PROTOTYPE_VERIFIED !== deriveFusionPrototypeVerified({
    fusionMechanicsOk: true, lowerTechnicalFlagsVerified, chineseQueriesPassed: chinesePassed,
  })) errors.push('Mode A fusion flag does not match calculated outcomes');
}

function collectEvidenceStrings(value: unknown, strings: Set<string>): void {
  if (typeof value === 'string') {
    strings.add(value);
  } else if (value && typeof value === 'object') {
    for (const child of Object.values(value)) collectEvidenceStrings(child, strings);
  }
}

export function validateSanitizedEvidence(
  raw: unknown,
  manifest: ChineseSampleManifest,
): { ok: true } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['Evidence must be a JSON object'] };
  }
  const ev = raw as Record<string, unknown>;

  for (const key of REQUIRED_EVIDENCE_KEYS) {
    if (!(key in ev)) errors.push(`Missing required key: ${key}`);
  }

  const allKeys = new Set<string>();
  collectAllKeys(ev, allKeys);
  for (const fk of FORBIDDEN_SELF_REF_KEYS) {
    if (allKeys.has(fk)) errors.push(`Forbidden self-reference key: ${fk}`);
  }
  for (const pk of FORBIDDEN_PRIVACY_KEYS) {
    if (allKeys.has(pk)) errors.push(`Forbidden privacy key: ${pk}`);
  }

  if (ev.schema_version !== 1) errors.push('schema_version must be 1');
  if (ev.evidence_kind !== 'S21_SPARSEVEC_READINESS_SPIKE') errors.push('evidence_kind mismatch');
  if (ev.frozen_spec_head !== FROZEN_SPEC_HEAD) errors.push('frozen_spec_head mismatch');
  if (ev.frozen_spec_blob !== FROZEN_SPEC_BLOB) errors.push('frozen_spec_blob mismatch');
  if (ev.tencentdb_kernel_version !== 'NOT_APPLICABLE_STAGE_A') errors.push('tencentdb_kernel_version mismatch');
  if (ev.readiness_scope !== 'CANDIDATE_A_SPARSEVEC_SPIKE_STAGE_A_ONLY') errors.push('readiness_scope mismatch');
  if (ev.candidate_b_status !== 'UNAFFECTED') errors.push('candidate_b_status must be UNAFFECTED');
  if (ev.candidate_c_status !== 'UNAFFECTED') errors.push('candidate_c_status must be UNAFFECTED');
  if (ev.rag_readiness !== 'NOT_DERIVED') errors.push('rag_readiness must be NOT_DERIVED');
  if (ev.production_route_selection !== 'DEFERRED_TO_GOLD_DATASET') {
    errors.push('production_route_selection must be DEFERRED_TO_GOLD_DATASET');
  }

  // Vocabulary & no-overclaim check on status-typed fields
  const statusFields: unknown[] = [
    ev.SPARSEVEC_SPIKE_PASS_STAGE_A,
    ev.candidate_a_readiness_state,
    ev.execution_completion_state,
    ev.sparsevec_spike_status,
    ev.rag_candidate_status,
    ev.readiness_status,
    ev.readiness_scope,
    ev.candidate_b_status,
    ev.candidate_c_status,
    ev.rag_readiness,
    ev.production_route_selection,
    ev.cleanup_status,
  ];
  if (ev.flags && typeof ev.flags === 'object') {
    statusFields.push(...Object.values(ev.flags as Record<string, unknown>));
  }
  for (const val of statusFields) {
    if (typeof val === 'string') {
      const tokens = val.split('_');
      for (const tok of tokens) {
        if (FORBIDDEN_STATUS_TOKENS.has(tok)) {
          errors.push(`Forbidden overclaim token "${tok}" in status field "${val}"`);
        }
      }
    }
  }

  const evidenceStrings = new Set(allKeys);
  collectEvidenceStrings(ev, evidenceStrings);
  const sourceWindows = new Map<string, string>();
  for (const doc of manifest.documents) {
    const codePoints = Array.from(doc.excerpt);
    for (let i = 0; i <= codePoints.length - 20; i++) {
      sourceWindows.set(codePoints.slice(i, i + 20).join(''), doc.doc_id);
    }
  }
  const secretPattern = /sk-[A-Za-z0-9]{16,}|DASHSCOPE_API_KEY\s*[:=]\s*\S|Authorization:\s*Bearer\s+\S/i;
  for (const value of evidenceStrings) {
    if (secretPattern.test(value)) errors.push('Evidence contains a credential pattern');
    if (/\b[a-z][a-z0-9+.-]*:\/\/[^\s/@]+@/i.test(value)) errors.push('Evidence contains a credential-bearing URL');
    const codePoints = Array.from(value);
    for (let i = 0; i <= codePoints.length - 20; i++) {
      const sourceId = sourceWindows.get(codePoints.slice(i, i + 20).join(''));
      if (sourceId) {
        errors.push(`Evidence leaks 20-code-point excerpt substring from ${sourceId}`);
        break;
      }
    }
    for (const query of manifest.queries) {
      if (value.includes(query.query_text)) errors.push(`Evidence leaks raw query ${query.query_id}`);
    }
  }

  // Validate the single selected evidence delivery mode (Plan §14)
  const flagsRecord = isPlainObject(ev.flags) ? ev.flags : undefined;
  const flags = flagsRecord as unknown as EvidenceFlags | undefined;
  const isPositiveSparse = flags?.SPARSE_PAYLOAD_VERIFIED === 'VERIFIED';
  const evidenceMode = ev.evidence_mode;
  const modeBKeys = [
    'normalized_payload_evidence_ref',
    'normalized_payload_evidence_sha256',
    'normalized_payload_evidence_version',
    'normalized_payload_evidence_media_type',
    'normalized_payload_evidence_run_id',
    'normalized_payload_evidence_subject_head',
  ] as const;

  if (typeof evidenceMode !== 'string' || !(EVIDENCE_MODE_VALUES as readonly string[]).includes(evidenceMode)) {
    errors.push('evidence_mode must be SAFE_REPOSITORY_NUMERIC_EVIDENCE, EXTERNAL_IMMUTABLE_REFERENCE or NOT_EVALUATED');
  } else if (evidenceMode === EVIDENCE_MODE_SAFE_REPOSITORY_NUMERIC) {
    for (const key of modeBKeys) {
      if (ev[key] !== EVIDENCE_MODE_NOT_EVALUATED) {
        errors.push(`Unused Mode B field ${key} must be NOT_EVALUATED when Mode A is selected`);
      }
    }
    const evaluation = evaluateModeANumericEvidence(ev.repository_numeric_evidence, ev.repository_numeric_evidence_sha256, {
      runId: String(ev.run_id),
      subjectHead: String(ev.implementation_subject_head),
      manifest,
    });
    if (evaluation.state === 'INCOMPLETE') {
      errors.push(`Mode A evidence incomplete: ${evaluation.errors.join('; ')}`);
    } else if (evaluation.state === 'MISMATCH') {
      errors.push(`Mode A evidence integrity mismatch: ${evaluation.errors.join('; ')}`);
    } else {
      validateModeAOuterEvidence(ev, ev.repository_numeric_evidence as RepositoryNumericEvidence, manifest, errors);
    }
  } else if (evidenceMode === EVIDENCE_MODE_EXTERNAL_IMMUTABLE_REFERENCE) {
    const ref = ev.normalized_payload_evidence_ref;
    const sha = ev.normalized_payload_evidence_sha256;
    const ver = ev.normalized_payload_evidence_version;
    const media = ev.normalized_payload_evidence_media_type;
    const runId = ev.normalized_payload_evidence_run_id;
    const subj = ev.normalized_payload_evidence_subject_head;
    if (
      typeof ref !== 'string' ||
      ref.length === 0 ||
      ref.startsWith('/') ||
      ref.startsWith('./') ||
      ref.startsWith('../') ||
      ref.startsWith('file://') ||
      ref.startsWith('BLOCKED') ||
      ref === EVIDENCE_MODE_NOT_EVALUATED
    ) {
      errors.push('Mode B requires concrete non-local immutable bundle ref');
    }
    if (typeof sha !== 'string' || !/^[0-9a-f]{64}$/.test(sha)) {
      errors.push('normalized_payload_evidence_sha256 must be 64 lowercase hex chars');
    }
    if (typeof ver !== 'string' || ver.length === 0 || ver.startsWith('BLOCKED') || ver === EVIDENCE_MODE_NOT_EVALUATED) {
      errors.push('normalized_payload_evidence_version must be concrete');
    }
    if (typeof media !== 'string' || media.length === 0 || media.startsWith('BLOCKED') || media === EVIDENCE_MODE_NOT_EVALUATED) {
      errors.push('normalized_payload_evidence_media_type must be concrete');
    }
    if (runId !== ev.run_id) {
      errors.push('normalized_payload_evidence_run_id must equal run_id');
    }
    if (subj !== ev.implementation_subject_head) {
      errors.push('normalized_payload_evidence_subject_head must equal implementation_subject_head');
    }
    if (
      ev.repository_numeric_evidence !== EVIDENCE_MODE_NOT_EVALUATED ||
      ev.repository_numeric_evidence_sha256 !== EVIDENCE_MODE_NOT_EVALUATED
    ) {
      errors.push('Unused Mode A fields must be NOT_EVALUATED when Mode B is selected');
    }
  } else {
    if (isPositiveSparse) {
      errors.push('Positive SPARSE_PAYLOAD_VERIFIED requires a complete selected evidence mode');
    }
    for (const key of [...modeBKeys, 'repository_numeric_evidence', 'repository_numeric_evidence_sha256'] as const) {
      const value = ev[key];
      if (value !== EVIDENCE_MODE_NOT_EVALUATED && !(typeof value === 'string' && value.startsWith('BLOCKED'))) {
        errors.push(`Unselected evidence field ${key} must be NOT_EVALUATED or a BLOCKED sentinel`);
      }
    }
  }

  if (!flagsRecord || Object.keys(flagsRecord).length !== CORE_EVIDENCE_FLAGS.length ||
      CORE_EVIDENCE_FLAGS.some((key) => !EVIDENCE_FLAG_VALUES.has(flagsRecord[key]))) {
    errors.push('All four core evidence flags must have a frozen state');
  }
  if (ev.cleanup_status !== 'CLEAN' && ev.cleanup_status !== 'FAILED') errors.push('Invalid cleanup_status');

  if (ev.stage !== 'STAGE_A' || ev.stage_b !== 'NOT_EVALUATED' || ev.stage_c !== 'NOT_EVALUATED') {
    errors.push('Invalid Stage A evidence scope');
  }
  if (flags?.PGVECTOR_SPARSEVEC_VERIFIED === 'VERIFIED') {
    const index = ev.index_behavior;
    if (ev.runtime_superuser !== false || ev.runtime_bypassrls !== false || ev.runtime_public_schema_create !== false ||
        ev.execution_role !== 'xiaoshuyin_app' || typeof ev.extension_owner !== 'string' || ev.extension_owner === ev.execution_role ||
        typeof ev.postgres_version_num !== 'number' || ev.postgres_version_num < 180000 || ev.postgres_version_num >= 190000 ||
        ev.extension_name !== 'vector' || ev.extension_version !== PINNED_PGVECTOR_VERSION ||
        ev.image_ref !== PINNED_PGVECTOR_IMAGE_REF || ev.sparse_dimension !== SPARSE_D || ev.dense_dimension !== MODE_A_DENSE_DIMENSION ||
        ev.db_roundtrip_result !== 'VERIFIED' || ev.distance_result !== 'VERIFIED' || ev.independent_calculation !== 'VERIFIED' ||
        !isPlainObject(index) || index.hnsw_explain_index_used !== true || index.planner_restored !== true) {
      errors.push('Verified linked pgvector flag requires observed Stage A identity and DB predicates');
    }
  }

  // Verify derived state machine consistency
  if (flags && (ev.cleanup_status === 'CLEAN' || ev.cleanup_status === 'FAILED')) {
    const derived = deriveSpikeEvidenceStates({
      flags,
      cleanup_status: ev.cleanup_status,
      gateAndLineageValid: !isPositiveSparse || errors.length === 0,
    });
    if (ev.SPARSEVEC_SPIKE_PASS_STAGE_A !== derived.SPARSEVEC_SPIKE_PASS_STAGE_A) {
      errors.push('SPARSEVEC_SPIKE_PASS_STAGE_A does not match state machine');
    }
    if (
      ev.candidate_a_readiness_state !== derived.candidate_a_readiness_state ||
      ev.execution_completion_state !== derived.execution_completion_state ||
      ev.sparsevec_spike_status !== derived.sparsevec_spike_status ||
      ev.readiness_status !== derived.readiness_status ||
      ev.rag_candidate_status !== derived.rag_candidate_status
    ) {
      errors.push('Derived aggregate state fields do not match state machine');
    }
  }

  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}
