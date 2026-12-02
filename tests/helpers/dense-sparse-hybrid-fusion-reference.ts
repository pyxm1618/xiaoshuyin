type RoundIdentity = {
  readonly attempt: string;
  readonly queryDigest: string;
  readonly admittedSet: string;
  readonly configuration: string;
};

type Source = {
  readonly chunk: string;
  readonly version: string;
  readonly contentHash: string;
  readonly sourceSetHash: string;
};

type RankedCandidate = { readonly id: string; readonly score: number };
type Window = {
  readonly branch: 'dense' | 'sparse';
  readonly status: 'COMPLETE' | 'FAILED';
  readonly identity: RoundIdentity;
  readonly rows: readonly (RankedCandidate & { readonly source: Source })[];
};

export type FusionInput = {
  readonly identity: RoundIdentity;
  readonly admitted: ReadonlyMap<string, Source>;
  readonly dense?: Window | undefined;
  readonly sparse?: Window | undefined;
};

type Rejection = 'INCOMPLETE' | 'IDENTITY' | 'COVERAGE' | 'CANDIDATE' | 'SCORE' | 'ORDER';
type FusionResult = { kind: 'OK'; candidates: RankedCandidate[] } | { kind: Rejection };

function compareRank(a: RankedCandidate, b: RankedCandidate): number {
  return b.score - a.score || Buffer.compare(Buffer.from(a.id), Buffer.from(b.id));
}

function validateWindow(window: Window, branch: Window['branch'], { identity, admitted }: FusionInput): Rejection | undefined {
  const seen = new Set<string>();
  const actual = window.identity;
  if (window.branch !== branch ||
      actual.attempt !== identity.attempt || actual.queryDigest !== identity.queryDigest ||
      actual.admittedSet !== identity.admittedSet || actual.configuration !== identity.configuration) return 'IDENTITY';
  if (window.rows.length !== Math.min(3, admitted.size)) return 'COVERAGE';

  let previous: RankedCandidate | undefined;
  for (const current of window.rows) {
    const expected = admitted.get(current.id);
    const source = current.source;
    if (!expected || seen.has(current.id) ||
        source.chunk !== expected.chunk || source.version !== expected.version ||
        source.contentHash !== expected.contentHash || source.sourceSetHash !== expected.sourceSetHash) return 'CANDIDATE';
    if (!Number.isFinite(current.score)) return 'SCORE';
    if (previous && compareRank(previous, current) > 0) return 'ORDER';
    seen.add(current.id);
    previous = current;
  }
  return undefined;
}

function addWindow(rows: Window['rows'], combined: Map<string, number>): void {
  if (rows.length === 0) return;
  const max = rows[0]!.score;
  const min = rows[rows.length - 1]!.score;
  // Halve both endpoints only when the finite endpoints' range overflows.
  const scale = Number.isFinite(max - min) ? 1 : 0.5;
  const scaledMin = min * scale;
  const range = max * scale - scaledMin;
  for (const { id, score } of rows) {
    const normalized = max === min ? 1 : (score * scale - scaledMin) / range;
    combined.set(id, (combined.get(id) ?? 0) + 0.5 * normalized);
  }
}

export function fuseDenseSparseWindows(input: FusionInput): FusionResult {
  const { dense, sparse } = input;
  if (dense?.status !== 'COMPLETE' || sparse?.status !== 'COMPLETE') return { kind: 'INCOMPLETE' };
  const rejection = validateWindow(dense, 'dense', input) ?? validateWindow(sparse, 'sparse', input);
  if (rejection) return { kind: rejection };

  const combined = new Map<string, number>();
  addWindow(dense.rows, combined);
  addWindow(sparse.rows, combined);
  const candidates = Array.from(combined, ([id, score]) => ({ id, score }));
  return { kind: 'OK', candidates: candidates.sort(compareRank).slice(0, 4) };
}
