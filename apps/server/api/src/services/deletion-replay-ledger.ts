// Isolated synthetic storage only. The configured witness and identity must survive
// independently of any replica restore. Rolling BOTH stores back is out of scope.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import {
  closeSync, fsyncSync, linkSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync,
  unlinkSync, writeFileSync,
} from 'node:fs';
import { join, sep } from 'node:path';

export type ReplayStore = {
  ledger: string;
  witness: string;
  ledgerId: string;
  key: Uint8Array;
};

type Item = { category: string; referenceKind: string; referenceId: string };
export type ReplayCommand = {
  keyId: string;
  scope: { requestId: string; messageId: string; scopeVersion: number; items: Item[] };
};
type Command = ReplayCommand;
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

function syncDirectory(directory: string) {
  const fd = openSync(directory, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

// A private, fsynced staging file is not a published record. link() assigns the
// immutable sequence number exactly once. No stale lock or clock-based takeover.
function publish(directory: string, index: number, bytes: Buffer, beforeFirstLink?: () => void): boolean {
  const target = join(directory, String(index));
  const temporary = join(directory, '.stage-' + randomBytes(16).toString('hex'));
  writeFileSync(temporary, bytes, { flag: 'wx', mode: 0o600, flush: true });
  try {
    // The private staging file (including its flush) is not an intent.
    // Check every new witness link at the last synchronous publication edge.
    // Already-authenticated intent completion deliberately does not use this gate.
    beforeFirstLink?.();
    try {
      linkSync(temporary, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      return false;
    }
    syncDirectory(directory);
    return true;
  } finally {
    unlinkSync(temporary);
  }
}

function publishedCount(directory: string) {
  return readdirSync(directory).filter(name => !/^\.stage-[0-9a-f]{32}$/.test(name)).length;
}

function objectBytes(directory: string, index: number) {
  const path = join(directory, String(index));
  const info = lstatSync(path);
  requireInput(info.isFile() && (info.mode & 0o077) === 0 && info.size > 0 && info.size <= maxPage * 2);
  return readFileSync(path);
}

function hash(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function eventFromPage(store: ReplayStore, label: string, bytes: Buffer): Obligation {
  requireInput(bytes.length <= maxPage);
  const event = unseal(store, label, bytes);
  fields(event, ['keyId', 'scope', 'state']);
  const { keyId, scope, state } = event;
  requireInput(state === 'PENDING' || state === 'BOUND');
  return { ...command({ keyId, scope }), state };
}

// Object zero pins the ledger identity. Odd objects witness the exact encrypted
// page before publication. Even objects attest its durable readback. Every
// subsequent intent binds the preceding authenticated receipt.
function verify(store: ReplayStore, count: number) {
  requireInput(count > 0 && count <= 2 * maxEvents + 1);
  const entries = new Map<string, Obligation>();
  const firstReceipts = new Map<string, { receiptId: string; intentId: string }>();
  const genesis = objectBytes(store.witness, 0);
  requireInput(unseal(store, 'genesis', genesis) === 1);
  let digest = hash(genesis);
  for (let index = 1; index * 2 <= count; index++) {
    const label = index + '/' + digest;
    const intent = objectBytes(store.witness, 2 * index - 1);
    const encoded = unseal(store, 'intent/' + label, intent);
    requireInput(typeof encoded === 'string');
    const bytes = Buffer.from(encoded, 'base64');
    const event = eventFromPage(store, 'page/' + label, bytes);
    transition(entries, event);
    if (index * 2 === count) return { entries, firstReceipts, digest, pending: { index, bytes, intent } };
    requireInput(objectBytes(store.ledger, index).equals(bytes));
    const receipt = objectBytes(store.witness, 2 * index);
    requireInput(unseal(store, 'receipt/' + index, receipt) === hash(intent));
    digest = hash(receipt);
    if (event.state === 'PENDING') firstReceipts.set(event.scope.requestId, { receiptId: digest, intentId: hash(intent) });
  }
  return { entries, firstReceipts, digest, pending: null };
}

// Only a writer may complete an authenticated intent. Never fill a gap in a
// committed prefix. A concurrent publisher must have installed identical bytes.
function finishIntent(store: ReplayStore, index: number, bytes: Buffer, intent: Buffer, pages: number) {
  syncDirectory(store.witness);
  if (pages < index) publish(store.ledger, index, bytes);
  syncDirectory(store.ledger);
  requireInput(objectBytes(store.ledger, index).equals(bytes));
  publish(store.witness, 2 * index, seal(store, 'receipt/' + index, hash(intent)));
}

// Each request has exactly one PENDING page and one reserved or written BOUND
// page. Thus pages already written + outstanding bindings = 2 * entries.size.
export function canAdmitDeletion(obligations: number): boolean {
  return Number.isSafeInteger(obligations) && obligations >= 0 && 2 * (obligations + 1) <= maxEvents;
}

// A confirmation may finish an authenticated tail for an existing exact
// request, but cannot originate a new event before reading the business fact.
type Writer = Obligation | (Command & { state: 'CHECK'; receiptId?: string });

function snapshot(store: ReplayStore, write?: Writer, beforeFirstLink?: () => void) {
  // Re-read the winner after every collision. The trusted object set is
  // append-only, so there are at most two advancements per event.
  let ownIntent: string | undefined;
  for (let attempt = 0; attempt <= 2 * maxEvents + 1; attempt++) {
    const count = publishedCount(store.witness);
    const { entries, firstReceipts, digest, pending } = verify(store, count);
    const pages = publishedCount(store.ledger);
    if (publishedCount(store.witness) !== count) continue;
    if (write?.state === 'CHECK') {
      const registered = entries.get(write.scope.requestId);
      requireInput(registered && corresponds(registered, write));
      if (write.receiptId !== undefined) requireInput(firstReceipts.get(write.scope.requestId)?.receiptId === write.receiptId);
    }
    if (pending) {
      requireInput(write && (pages === pending.index - 1 || pages === pending.index));
      finishIntent(store, pending.index, pending.bytes, pending.intent, pages);
      continue;
    }
    requireInput(pages === (count - 1) / 2);
    syncDirectory(store.witness);
    if (!write || write.state === 'CHECK') return { entries, firstReceipts, ownIntent };
    const previous = entries.get(write.scope.requestId);
    if (previous && corresponds(previous, write)
      && (write.state === 'PENDING' || previous.state === 'BOUND')) return { entries, firstReceipts, ownIntent };
    if (write.state === 'PENDING') requireInput(canAdmitDeletion(entries.size));
    transition(entries, write);
    requireInput(pages < maxEvents);
    const label = (pages + 1) + '/' + digest;
    const bytes = seal(store, 'page/' + label, write);
    requireInput(bytes.length <= maxPage);
    const intent = seal(store, 'intent/' + label, bytes.toString('base64'));
    if (publish(store.witness, count, intent, beforeFirstLink) && write.state === 'PENDING') ownIntent = hash(intent);
  }
  throw new Error('Replay: busy');
}

function access(config: ReplayStore, initialize: boolean, write?: Writer, beforeFirstLink?: () => void) {
  try {
    const { key, ledgerId } = config;
    requireInput(key instanceof Uint8Array && key.length === 32);
    const ledger = realpathSync(config.ledger);
    const witness = realpathSync(config.witness);
    const a = lstatSync(ledger);
    const b = lstatSync(witness);
    requireInput(a.isDirectory() && b.isDirectory() && ((a.mode | b.mode) & 0o077) === 0
      && (a.dev !== b.dev || a.ino !== b.ino)
      && !ledger.startsWith(witness + sep) && !witness.startsWith(ledger + sep));
    const store = { ledger, witness, ledgerId: uuid(ledgerId), key: Buffer.from(key) };
    if (initialize) {
      requireInput(!readdirSync(ledger).length && !readdirSync(witness).length);
      requireInput(publish(witness, 0, seal(store, 'genesis', 1)));
    }
    return snapshot(store, write, beforeFirstLink);
  } catch {
    throw new Error('Replay: independent storage unavailable or inconsistent');
  }
}

export function initializeLedger(store: ReplayStore): void {
  requireInput(access(store, true).entries.size === 0);
}

export function readObligations(store: ReplayStore): Obligation[] {
  return [...access(store, false).entries.values()];
}

export function readDeletion(store: ReplayStore, requestId: string, version: number) {
  uuid(requestId);
  requireInput(Number.isSafeInteger(version) && version > 0);
  return readObligations(store).find(row => row.scope.requestId === requestId && row.scope.scopeVersion === version);
}

function append(store: ReplayStore, event: Obligation, beforeFirstLink?: () => void): Obligation {
  return access(store, false, event, beforeFirstLink).entries.get(event.scope.requestId)!;
}

export function prepareDeletion(store: ReplayStore, input: unknown): Obligation {
  return append(store, { ...command(input), state: 'PENDING' });
}

export function confirmDeletion(store: ReplayStore, input: unknown, readCommitted: () => unknown): Obligation {
  const expected = command(input);
  requireInput(store?.key instanceof Uint8Array && store.key.length === 32);
  const pinned = { ...store, key: Buffer.from(store.key) };
  const previous = access(pinned, false, { ...expected, state: 'CHECK' }).entries.get(expected.scope.requestId);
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

/** Scoped pseudonymous identity. The original HTTP key is never stored here. */
export function verificationReplayKey(store: ReplayStore, actor: string, key: Buffer): string {
  requireInput(store.key instanceof Uint8Array && store.key.length === 32);
  const domain = createHmac('sha256', store.key).update('038/verification-binding/key/v1').digest();
  const bytes = createHmac('sha256', domain).update(uuid(store.ledgerId)).update(uuid(actor)).update(key).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 15) | 128;
  bytes[8] = (bytes[8]! & 63) | 128;
  const h = bytes.toString('hex');
  return [h.slice(0,8), h.slice(8,12), h.slice(12,16), h.slice(16,20), h.slice(20)].join('-');
}

export interface ReplayPublicationWindow { deadlineMs: number; remainingMs: number }

/** Capture BEFORE the actual DB read. Charging the whole query to the
 * returned time budget is conservative even with different host clock origins. */
export function captureReplayPublicationClock() {
  return { wall: Date.now(), monotonic: performance.now() };
}

/** Real scope locks exclude revocation, not natural expiry. Both clocks
 * constrain the database's budget: wall time covers sleep; monotonic time
 * prevents a backward wall adjustment from extending the budget. Rounding
 * down the database values can only shorten the admissible interval. */
export function replayPublicationGuard(window: ReplayPublicationWindow,
  start: ReturnType<typeof captureReplayPublicationClock>): () => void {
  requireInput(Number.isSafeInteger(window.deadlineMs) && Number.isSafeInteger(window.remainingMs)
    && window.remainingMs >= 0 && Number.isSafeInteger(start.wall) && Number.isFinite(start.monotonic));
  let lastWall = start.wall;
  let lastMonotonic = start.monotonic;
  return () => {
    const wall = Date.now(), monotonic = performance.now();
    requireInput(Number.isSafeInteger(wall) && Number.isFinite(monotonic) && wall >= lastWall
      && monotonic >= lastMonotonic && wall < window.deadlineMs
      && Math.max(wall - start.wall, monotonic - start.monotonic) < window.remainingMs);
    lastWall = wall;
    lastMonotonic = monotonic;
  };
}

/** The true first witness publication winner is local to this call. */
export function prepareVerifiedDeletion(store: ReplayStore, input: unknown, beforeFirstLink: () => void) {
  const expected = command(input);
  requireInput(typeof beforeFirstLink === 'function');
  const result = access(store, false, { ...expected, state: 'PENDING' }, beforeFirstLink);
  const prior = result.entries.get(expected.scope.requestId);
  const proof = result.firstReceipts.get(expected.scope.requestId);
  requireInput(prior && corresponds(prior, expected) && proof);
  return { receiptId: proof.receiptId,
    firstPublisher: prior.state === 'PENDING' && result.ownIntent === proof.intentId };
}

export interface CommittedReplayBinding extends ReplayCommand {
  state: 'IN_PROGRESS';
  ledgerId: string;
  receiptId: string;
}

/** The caller holds the original live authority through this fresh read and append.
 * Recovery may finish a previously authenticated event, never invent one.
 */
export async function confirmVerifiedDeletion(store: ReplayStore, readCommitted: () => Promise<{
  fact: CommittedReplayBinding; beforeFirstLink: () => void;
}>) {
  requireInput(store?.key instanceof Uint8Array && store.key.length === 32);
  const pinned = { ...store, key: Buffer.from(store.key) };
  const {fact:row,beforeFirstLink} = await readCommitted();
  requireInput(typeof beforeFirstLink === 'function');
  fields(row, ['keyId','scope','state','ledgerId','receiptId']);
  const expected = committedScope({keyId:row.keyId,scope:row.scope,state:row.state});
  requireInput(row.ledgerId === pinned.ledgerId && typeof row.receiptId === 'string' &&
    /^[0-9a-f]{64}$/.test(row.receiptId));
  const first = access(pinned, false, { ...expected, state: 'CHECK', receiptId: row.receiptId });
  const previous = first.entries.get(expected.scope.requestId);
  requireInput(previous && corresponds(previous, expected) &&
    first.firstReceipts.get(expected.scope.requestId)?.receiptId === row.receiptId);
  const bound = append(pinned, { ...expected, state: 'BOUND' }, beforeFirstLink);
  const reread = access(pinned, false);
  const actual = reread.entries.get(expected.scope.requestId);
  requireInput(bound.state === 'BOUND' && actual?.state === 'BOUND' && corresponds(actual, expected) &&
    reread.firstReceipts.get(expected.scope.requestId)?.receiptId === row.receiptId);
}
