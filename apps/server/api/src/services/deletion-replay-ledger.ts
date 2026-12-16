// Isolated synthetic storage only. The configured witness and identity must survive
// independently of any replica restore. Rolling BOTH stores back is out of scope.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import {
  closeSync, fsyncSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync,
  writeFileSync,
} from 'node:fs';
import { join, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type ReplayStore = {
  ledger: string;
  witness: string;
  ledgerId: string;
  key: Uint8Array;
};

type Item = { category: string; referenceKind: string; referenceId: string };
type Command = {
  keyId: string;
  scope: { requestId: string; messageId: string; scopeVersion: number; items: Item[] };
};
export type Obligation = Command & { state: 'PENDING' | 'BOUND' };

const kinds = new Map([
  ['EVIDENCE', ['ASSERTION', 'OBSERVATION']],
  ['CASE_PLAN_TASK', ['CASE', 'PLAN', 'TASK']],
  ['AI_RUN_CONTEXT_CACHE', ['RUN', 'CONTEXT', 'CACHE']],
  ['MEMORY_EMBEDDING_INDEX', ['MEMORY', 'EMBEDDING', 'INDEX']],
  ['SCHEDULE_JOB', ['SCHEDULE', 'JOB']],
  ['EXPORT', ['EXPORT']],
  ['OBSERVABILITY', ['SAMPLE']],
  ['CONTROLLED_OBJECT', ['OBJECT']],
]);
const maxEvents = 4096;
const maxPage = 256 * 1024;

function requireInput(valid: unknown): asserts valid {
  if (!valid) throw new Error('Replay: invalid input');
}

function fields(value: unknown, names: string[]): asserts value is Record<string, unknown> {
  requireInput(value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
    && Reflect.ownKeys(value).length === names.length
    && names.every(name => {
      const descriptor = Object.getOwnPropertyDescriptor(value, name);
      return descriptor?.enumerable && 'value' in descriptor;
    }));
}

function uuid(value: unknown): string {
  requireInput(typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value));
  return value;
}

// Rebuild a canonical value. Never serialize a caller's object or its extra fields.
function command(value: unknown): Command {
  fields(value, ['keyId', 'scope']);
  const keyId = uuid(value.keyId);
  const scope = value.scope;
  fields(scope, ['requestId', 'messageId', 'scopeVersion', 'items']);
  const requestId = uuid(scope.requestId);
  const messageId = uuid(scope.messageId);
  requireInput(messageId !== requestId && scope.scopeVersion === 1 && Array.isArray(scope.items)
    && scope.items.length <= 1024 && Reflect.ownKeys(scope.items).length === scope.items.length + 1);
  const markers = new Set(kinds.keys());
  const unique = new Map<string, Item>();
  let sources = 0;
  let runs = 0;
  for (let i = 0; i < scope.items.length; i++) {
    const item: unknown = Object.getOwnPropertyDescriptor(scope.items, i)?.value;
    fields(item, ['category', 'referenceKind', 'referenceId']);
    const { category, referenceKind } = item;
    const referenceId = uuid(item.referenceId);
    requireInput(typeof category === 'string' && typeof referenceKind === 'string');
    if (category === 'SOURCE') {
      requireInput(referenceKind === 'MESSAGE' && referenceId === messageId);
      sources++;
    } else if (referenceKind === 'CATEGORY') {
      requireInput(referenceId === requestId && markers.delete(category));
    } else {
      requireInput(kinds.get(category)?.includes(referenceKind));
      if (referenceKind === 'RUN') runs++;
    }
    const identity = [category, referenceKind, referenceId].join('/');
    requireInput(!unique.has(identity));
    unique.set(identity, { category, referenceKind, referenceId });
  }
  requireInput(sources === 1 && runs === 1 && markers.size === 0);
  const items = [...unique.keys()].sort().map(id => unique.get(id)!);
  return { keyId, scope: { requestId, messageId, scopeVersion: 1, items } };
}

export function committedScope(row: unknown): Command {
  fields(row, ['keyId', 'scope', 'state']);
  requireInput(row.state === 'IN_PROGRESS');
  return command({ keyId: row.keyId, scope: row.scope });
}

export function corresponds(entry: Obligation, input: Command): boolean {
  return entry.keyId === input.keyId && JSON.stringify(entry.scope) === JSON.stringify(input.scope);
}

function transition(entries: Map<string, Obligation>, event: Obligation) {
  const previous = entries.get(event.scope.requestId);
  if (event.state === 'PENDING') {
    requireInput(!previous && ![...entries.values()].some(row =>
      row.keyId === event.keyId || row.scope.messageId === event.scope.messageId));
  } else {
    requireInput(event.state === 'BOUND' && previous?.state === 'PENDING' && corresponds(previous, event));
  }
  entries.set(event.scope.requestId, event);
}

function seal(store: ReplayStore, label: string, value: unknown): Buffer {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', store.key, nonce);
  cipher.setAAD(Buffer.from(store.ledgerId + '/' + label));
  return Buffer.concat([nonce, cipher.update(JSON.stringify(value)), cipher.final(), cipher.getAuthTag()]);
}

function unseal(store: ReplayStore, label: string, bytes: Uint8Array): unknown {
  const decipher = createDecipheriv('aes-256-gcm', store.key, bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(store.ledgerId + '/' + label));
  decipher.setAuthTag(bytes.subarray(-16));
  const plain = Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]);
  return JSON.parse(plain.toString('utf8'));
}

type Head = { count: number; digest: string; intent: string | null };

function readHead(db: DatabaseSync, store: ReplayStore): Head {
  const rows = db.prepare('SELECT sealed FROM head LIMIT 2').all();
  const bytes = rows[0]?.sealed;
  requireInput(rows.length === 1 && bytes instanceof Uint8Array && bytes.length <= maxPage * 2);
  const head = unseal(store, 'head', bytes);
  fields(head, ['count', 'digest', 'intent']);
  const { count, digest, intent } = head;
  requireInput(typeof count === 'number' && Number.isInteger(count) && count >= 0 && count <= maxEvents
    && typeof digest === 'string' && (intent === null || typeof intent === 'string'));
  return { count, digest, intent };
}

function syncPath(path: string) {
  const fd = openSync(path, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function privatePath(path: string, directory: boolean) {
  const info = lstatSync(path);
  requireInput((info.mode & 0o077) === 0 && (directory
    ? info.isDirectory() : info.isFile() && info.nlink === 1 && info.size > 0));
  return info;
}

function withWitness<T>(config: ReplayStore, initialize: boolean,
  run: (db: DatabaseSync, store: ReplayStore) => T): T {
  try {
    const { key, ledgerId } = config;
    requireInput(key instanceof Uint8Array && key.length === 32);
    const ledger = realpathSync(config.ledger);
    const witness = realpathSync(config.witness);
    const a = privatePath(ledger, true);
    const b = privatePath(witness, true);
    requireInput((a.dev !== b.dev || a.ino !== b.ino)
      && !ledger.startsWith(witness + sep) && !witness.startsWith(ledger + sep));
    const store = { ledger, witness, ledgerId: uuid(ledgerId), key: Buffer.from(key) };
    const path = join(witness, 'head.sqlite');
    if (initialize) {
      requireInput(!readdirSync(ledger).length && !readdirSync(witness).length);
      closeSync(openSync(path, 'wx', 0o600));
    } else {
      privatePath(path, false);
    }
    const db = new DatabaseSync(path, { timeout: 5000 });
    try {
      db.exec('PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE');
      if (initialize) {
        db.exec('CREATE TABLE head (sealed BLOB NOT NULL) STRICT');
        db.prepare('INSERT INTO head VALUES (?)').run(seal(store, 'head', { count: 0, digest: '', intent: null }));
        db.exec('COMMIT; BEGIN IMMEDIATE');
        syncPath(witness);
      }
      return run(db, store);
    } finally {
      db.close();
    }
  } catch {
    throw new Error('Replay: independent storage unavailable or inconsistent');
  }
}

function page(store: ReplayStore, index: number): Buffer {
  const path = join(store.ledger, String(index));
  requireInput(privatePath(path, false).size <= maxPage);
  return readFileSync(path);
}

function hash(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function verify(store: ReplayStore, head: Head) {
  const entries = new Map<string, Obligation>();
  let digest = '';
  for (let index = 1; index <= head.count; index++) {
    const bytes = page(store, index);
    const event = unseal(store, index + '/' + digest, bytes);
    fields(event, ['keyId', 'scope', 'state']);
    const { keyId, scope, state } = event;
    requireInput(state === 'PENDING' || state === 'BOUND');
    transition(entries, { ...command({ keyId, scope }), state });
    digest = hash(bytes);
  }
  requireInput(digest === head.digest);
  return entries;
}

function publish(db: DatabaseSync, store: ReplayStore, next: Head) {
  requireInput(db.prepare('UPDATE head SET sealed=?').run(seal(store, 'head', next)).changes === 1);
  db.exec('COMMIT; BEGIN IMMEDIATE');
}

// Only writers may finish an authenticated durable intent. Recovery is read-only
// and refuses even an exact replica while the final witness update is uncertain.
function finishIntent(db: DatabaseSync, store: ReplayStore, head: Head) {
  requireInput(head.intent !== null && head.count < maxEvents);
  const index = head.count + 1;
  const bytes = Buffer.from(head.intent, 'base64');
  const files = readdirSync(store.ledger);
  if (!files.includes(String(index))) {
    requireInput(files.length === head.count);
    writeFileSync(join(store.ledger, String(index)), bytes, { flag: 'wx', mode: 0o600, flush: true });
  }
  requireInput(page(store, index).equals(bytes));
  syncPath(join(store.ledger, String(index)));
  syncPath(store.ledger);
  publish(db, store, { count: index, digest: hash(bytes), intent: null });
}

function snapshot(db: DatabaseSync, store: ReplayStore, write?: Obligation) {
  // Each intervening writer must advance the bounded log or leave an intent.
  for (let attempt = 0; attempt <= maxEvents + 1; attempt++) {
    const head = readHead(db, store);
    const entries = verify(store, head);
    if (head.intent !== null) {
      requireInput(write);
      finishIntent(db, store, head);
      continue;
    }
    requireInput(readdirSync(store.ledger).length === head.count);
    if (!write) return entries;
    const previous = entries.get(write.scope.requestId);
    if (previous && corresponds(previous, write)
      && (write.state === 'PENDING' || previous.state === 'BOUND')) return entries;
    transition(entries, write);
    requireInput(head.count < maxEvents);
    const bytes = seal(store, (head.count + 1) + '/' + head.digest, write);
    requireInput(bytes.length <= maxPage);
    publish(db, store, { ...head, intent: bytes.toString('base64') });
  }
  throw new Error('Replay: busy');
}

export function initializeLedger(store: ReplayStore): void {
  withWitness(store, true, (db, config) => requireInput(snapshot(db, config).size === 0));
}

export function readObligations(store: ReplayStore): Obligation[] {
  return withWitness(store, false, (db, config) => [...snapshot(db, config).values()]);
}

export function readDeletion(store: ReplayStore, requestId: string, version: number) {
  uuid(requestId);
  requireInput(Number.isSafeInteger(version) && version > 0);
  return readObligations(store).find(row => row.scope.requestId === requestId && row.scope.scopeVersion === version);
}

function append(store: ReplayStore, event: Obligation): Obligation {
  return withWitness(store, false, (db, config) => snapshot(db, config, event).get(event.scope.requestId)!);
}

export function prepareDeletion(store: ReplayStore, input: unknown): Obligation {
  return append(store, { ...command(input), state: 'PENDING' });
}

export function confirmDeletion(store: ReplayStore, input: unknown, readCommitted: () => unknown): Obligation {
  const expected = command(input);
  requireInput(store?.key instanceof Uint8Array && store.key.length === 32);
  const pinned = { ...store, key: Buffer.from(store.key) };
  const previous = readDeletion(pinned, expected.scope.requestId, expected.scope.scopeVersion);
  requireInput(previous && corresponds(previous, expected));
  let row: unknown;
  try {
    row = readCommitted();
  } catch {
    throw new Error('Replay: business read failed');
  }
  requireInput(corresponds(previous, committedScope(row)));
  return append(pinned, { ...expected, state: 'BOUND' });
}
