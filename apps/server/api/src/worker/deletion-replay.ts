import {
  committedScope, corresponds, readObligations, type Obligation, type ReplayStore,
} from '../services/deletion-replay-ledger.js';

type Inspection = {
  isolated: true;
  result: 'BLOCKED' | 'MATCHED';
  obligations: Obligation[];
  reason?: 'STORAGE' | 'BUSINESS_READ' | 'UNRESOLVED' | 'CHANGED';
};

function matches(entries: Obligation[], rows: unknown) {
  if (!Array.isArray(rows) || rows.length !== entries.length) return false;
  const remaining = new Map(entries.map(entry => [entry.scope.requestId, entry]));
  for (let index = 0; index < entries.length; index++) {
    const input = committedScope(rows[index]);
    const entry = remaining.get(input.scope.requestId);
    if (!entry || entry.state !== 'BOUND' || !corresponds(entry, input)) return false;
    remaining.delete(input.scope.requestId);
  }
  return remaining.size === 0;
}

// A match only identifies the isolated replay set. No replay or release.
export function reconcileDeletionReplay(store: ReplayStore, readAll: () => unknown): Inspection {
  let obligations: Obligation[] = [];
  const blocked = (reason: NonNullable<Inspection['reason']>): Inspection =>
    ({ isolated: true, result: 'BLOCKED', obligations, reason });
  try {
    if (!(store.key instanceof Uint8Array) || store.key.length !== 32) return blocked('STORAGE');
    const pinned = { ...store, key: Buffer.from(store.key) };
    obligations = readObligations(pinned);
    let matched: boolean;
    try {
      matched = matches(obligations, readAll());
    } catch {
      return blocked('BUSINESS_READ');
    }
    const first = obligations;
    obligations = readObligations(pinned);
    if (JSON.stringify(first) !== JSON.stringify(obligations)) return blocked('CHANGED');
    if (!matched) return blocked('UNRESOLVED');
    return { isolated: true, result: 'MATCHED', obligations };
  } catch {
    return blocked('STORAGE');
  }
}
