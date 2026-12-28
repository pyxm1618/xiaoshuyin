import { randomBytes, randomUUID } from 'node:crypto';
import {
  chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync,
  statSync, truncateSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { afterEach, expect, it } from 'vitest';
import {
  initializeLedger, prepareDeletion, confirmDeletion, readDeletion, canAdmitDeletion,
  prepareVerifiedDeletion, confirmVerifiedDeletion, verificationReplayKey, captureReplayPublicationClock, replayPublicationGuard,
} from '../../apps/server/api/src/services/deletion-replay-ledger.js';
import { reconcileDeletionReplay } from '../../apps/server/api/src/worker/deletion-replay.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'replay-'));
  roots.push(root);
  const ledger = join(root, 'ledger');
  const witness = join(root, 'witness');
  mkdirSync(ledger, { mode: 0o700 });
  mkdirSync(witness, { mode: 0o700 });
  const store = { ledger, witness, key: randomBytes(32), ledgerId: randomUUID() };
  initializeLedger(store);
  return store;
}

function scope() {
  const requestId = randomUUID();
  const messageId = randomUUID();
  return {
    requestId, messageId, scopeVersion: 1,
    items: [
      { category: 'EVIDENCE', referenceKind: 'ASSERTION', referenceId: randomUUID() },
      { category: 'EVIDENCE', referenceKind: 'OBSERVATION', referenceId: randomUUID() },
      { category: 'SOURCE', referenceKind: 'MESSAGE', referenceId: messageId },
      { category: 'AI_RUN_CONTEXT_CACHE', referenceKind: 'RUN', referenceId: randomUUID() },
      ...['EVIDENCE', 'CASE_PLAN_TASK', 'AI_RUN_CONTEXT_CACHE', 'MEMORY_EMBEDDING_INDEX',
        'SCHEDULE_JOB', 'EXPORT', 'OBSERVABILITY', 'CONTROLLED_OBJECT'].map(category =>
        ({ category, referenceKind: 'CATEGORY', referenceId: requestId })),
    ].sort((a, b) => a.category.localeCompare(b.category) || a.referenceKind.localeCompare(b.referenceKind)),
  };
}

function command() {
  return { keyId: randomUUID(), scope: scope() };
}

function fact(input: ReturnType<typeof command>) {
  return { ...input, state: 'IN_PROGRESS' };
}

it('durably reads a pending scope before matching a commit and converges on retry', () => {
  const db = fixture();
  const input = command();
  const { requestId } = input.scope;
  expect(() => confirmDeletion(db, input, () => fact(input))).toThrow();
  expect(prepareDeletion(db, input).state).toBe('PENDING');
  const reordered = structuredClone(input);
  reordered.scope.items.reverse();
  expect(prepareDeletion(db, reordered).state).toBe('PENDING');
  expect(confirmDeletion(db, input, () => {
    expect(readDeletion({ ...db }, requestId, 1)?.state).toBe('PENDING');
    return fact(input);
  }).state).toBe('BOUND');
  expect(prepareDeletion(db, input).state).toBe('BOUND');
  expect(confirmDeletion(db, input, () => fact(input)).state).toBe('BOUND');
  expect(readDeletion(db, requestId, 1)?.state).toBe('BOUND');
  expect(readDeletion(db, requestId, 2)).toBeUndefined();
  expect(readdirSync(db.ledger)).toHaveLength(2);
  for (const dir of [db.ledger, db.witness]) {
    for (const file of readdirSync(dir)) {
      const path = join(dir, file);
      expect(statSync(path).mode & 0o077).toBe(0);
      for (const secret of [input.keyId, requestId, input.scope.messageId, 'SOURCE', 'PENDING', db.key]) {
        expect(readFileSync(path).includes(secret)).toBe(false);
      }
    }
  }
});

it('refuses key reuse, second owners, altered objects and mismatched business versions', () => {
  const db = fixture();
  const input = command();
  prepareDeletion(db, input);
  const other = command();
  const changed = structuredClone(input);
  changed.scope.items[1]!.referenceId = randomUUID();
  for (const conflict of [
    changed, { ...input, scope: other.scope }, { ...input, keyId: other.keyId },
    { ...input, scope: { ...input.scope, scopeVersion: 2 } },
  ]) {
    expect(() => prepareDeletion(db, conflict)).toThrow();
    expect(() => confirmDeletion(db, input, () => fact(conflict))).toThrow();
  }
  expect(() => confirmDeletion(db, input, () => true)).toThrow();
  expect(() => confirmDeletion(db, input, () => ({ ...input, state: 'COMPLETE' }))).toThrow();
  expect(readDeletion(db, input.scope.requestId, 1)?.state).toBe('PENDING');
});

it('rejects incomplete or extraneous inputs without disclosing the payload', () => {
  const db = fixture();
  const input = command();
  const { items } = input.scope;
  const source = items.find(item => item.category === 'SOURCE')!;
  const secret = 'private-synthetic-text';
  for (const invalid of [
    { ...input, body: secret }, { ...input, keyId: secret },
    { ...input, scope: { ...input.scope, digest: secret } },
    ...[items.filter(item => item.referenceKind !== 'RUN'), items.slice(0, -1), [...items, items[0]],
      [...items, { ...items[0], token: secret }],
      [...items.slice(0, -1), { ...source, referenceId: randomUUID() }],
      [...items, { ...items[1], category: 'EXPORT' }],
      [...items, { ...items[0], referenceId: randomUUID() }],
    ].map(list => ({ ...input, scope: { ...input.scope, items: list } })),
  ]) {
    expect(() => prepareDeletion(db, invalid)).toThrow(/^Replay: invalid input$/);
  }
  expect(readdirSync(db.ledger)).toEqual([]);
});

it('keeps unknown commits pending on both sides of a business interruption', () => {
  const db = fixture();
  const input = command();
  prepareDeletion(db, input);
  const rows: unknown[] = [];
  for (const committed of [false, true]) {
    expect(() => confirmDeletion(db, input, () => {
      if (committed) rows.push(fact(input));
      throw new Error('private-synthetic-text');
    })).toThrow(/^Replay: business read failed$/);
    expect(reconcileDeletionReplay(db, () => rows)).toMatchObject({
      isolated: true, result: 'BLOCKED', obligations: [{ state: 'PENDING' }],
    });
  }
  expect(confirmDeletion(db, input, () => rows[0]).state).toBe('BOUND');
});

it('retains the independent obligation across all three isolated restore points', () => {
  const db = fixture();
  const input = command();
  prepareDeletion(db, input);
  confirmDeletion(db, input, () => fact(input));
  for (const state of [undefined, 'IN_PROGRESS', 'ERASED_UNSETTLED']) {
    const rows = state ? [{ ...input, state }] : [];
    const before = structuredClone(rows);
    expect(reconcileDeletionReplay(db, () => rows)).toMatchObject({
      result: state === 'IN_PROGRESS' ? 'MATCHED' : 'BLOCKED', isolated: true,
      obligations: [{ ...input, state: 'BOUND' }],
    });
    expect(rows).toEqual(before);
  }
});

it('checks the entire set in both directions including changes during the read', () => {
  const db = fixture();
  const inputs = [command(), command()];
  for (const input of inputs) {
    prepareDeletion(db, input);
    confirmDeletion(db, input, () => fact(input));
  }
  const rows = inputs.map(fact);
  for (const invalid of [rows.slice(1), [...rows, rows[0]], [...rows, fact(command())],
    [{ ...rows[0], scope: scope() }, rows[1]], null]) {
    expect(reconcileDeletionReplay(db, () => invalid).result).toBe('BLOCKED');
  }
  expect(reconcileDeletionReplay(db, () => { throw new Error('offline'); }).result).toBe('BLOCKED');
  expect(reconcileDeletionReplay(db, () => rows.reverse()).result).toBe('MATCHED');
  expect(reconcileDeletionReplay(db, () => {
    prepareDeletion(db, command());
    return rows;
  }).result).toBe('BLOCKED');
});

it('fails closed on absent keys, same storage, switched identities or witness loss', () => {
  const db = fixture();
  prepareDeletion(db, command());
  for (const bad of [{ ...db, key: randomBytes(32) }, { ...db, key: Buffer.alloc(0) },
    { ...db, witness: db.ledger }, { ...db, ledgerId: randomUUID() },
    { ...db, witness: fixture().witness }]) {
    expect(reconcileDeletionReplay(bad, () => []).result).toBe('BLOCKED');
    expect(() => prepareDeletion(bad, command())).toThrow();
  }
  expect(() => initializeLedger(db)).toThrow();
  truncateSync(join(db.witness, '0'), 0);
  expect(() => initializeLedger(db)).toThrow();
  expect(() => prepareDeletion(db, command())).toThrow();
  unlinkSync(join(db.witness, '0'));
  expect(reconcileDeletionReplay(db, () => []).result).toBe('BLOCKED');
  expect(readdirSync(db.witness).sort()).toEqual(['1', '2']);
});

it('detects missing pages, corruption, truncation and a complete older replica', () => {
  const db = fixture();
  const input = command();
  prepareDeletion(db, input);
  const older = db.ledger + '-old';
  cpSync(db.ledger, older, { recursive: true });
  confirmDeletion(db, input, () => fact(input));
  const blocked = () => {
    expect(reconcileDeletionReplay(db, () => [fact(input)]).result).toBe('BLOCKED');
    expect(() => prepareDeletion(db, input)).toThrow();
  };
  for (const page of readdirSync(db.ledger)) {
    const path = join(db.ledger, page);
    const bytes = readFileSync(path);
    unlinkSync(path);
    blocked();
    writeFileSync(path, bytes.subarray(1), { mode: 0o600 });
    blocked();
    const altered = Buffer.from(bytes);
    altered[0] = altered[0]! ^ 1;
    writeFileSync(path, altered);
    blocked();
    writeFileSync(path, bytes);
  }
  renameSync(db.ledger, db.ledger + '-latest');
  renameSync(older, db.ledger);
  blocked();
});

it('refuses a failed witness write before appending any replica page', () => {
  const db = fixture();
  const input = command();
  chmodSync(db.witness, 0o500);
  try {
    expect(() => prepareDeletion(db, input)).toThrow();
    expect(readdirSync(db.ledger)).toEqual([]);
    expect(() => confirmDeletion(db, input, () => fact(input))).toThrow();
  } finally {
    chmodSync(db.witness, 0o700);
  }
  expect(prepareDeletion(db, input).state).toBe('PENDING');
});

it('rejects nested stores in either direction even on explicit initialization', () => {
  const db = fixture();
  const nested = join(db.ledger, 'inside');
  mkdirSync(nested, { mode: 0o700 });
  const bad = { ...db, witness: nested };
  for (const store of [bad, { ...bad, ledger: nested, witness: db.ledger }]) {
    expect(() => initializeLedger(store)).toThrow();
    expect(() => prepareDeletion(store, command())).toThrow();
  }
});

it('blocks missing or damaged witness objects and never resets a lost witness', () => {
  const db = fixture();
  const input = command();
  prepareDeletion(db, input);
  confirmDeletion(db, input, () => fact(input));
  expect(readdirSync(db.witness).sort()).toEqual(['0', '1', '2', '3', '4']);
  for (const name of readdirSync(db.witness)) {
    const path = join(db.witness, name);
    const bytes = readFileSync(path);
    unlinkSync(path);
    expect(reconcileDeletionReplay(db, () => [fact(input)]).result).toBe('BLOCKED');
    writeFileSync(path, bytes.subarray(1), { mode: 0o600 });
    expect(reconcileDeletionReplay(db, () => [fact(input)]).result).toBe('BLOCKED');
    expect(() => prepareDeletion(db, input)).toThrow();
    writeFileSync(path, bytes);
  }
  renameSync(db.witness, db.witness + '-offline');
  mkdirSync(db.witness, { mode: 0o700 });
  expect(() => prepareDeletion(db, input)).toThrow();
  expect(() => initializeLedger(db)).toThrow();
  expect(readdirSync(db.witness)).toEqual([]);
});

it('rejects another authenticated branch of identical length even with the same key and identity', () => {
  const db = fixture();
  const input = command();
  const branch = { ...db, ledger: db.ledger + '-fork', witness: db.witness + '-fork' };
  cpSync(db.ledger, branch.ledger, { recursive: true });
  cpSync(db.witness, branch.witness, { recursive: true });
  prepareDeletion(db, input);
  prepareDeletion(branch, command());
  const swapped = { ...db, ledger: branch.ledger };
  expect(() => readDeletion(swapped, input.scope.requestId, 1)).toThrow();
  expect(reconcileDeletionReplay(swapped, () => []).reason).toBe('STORAGE');
});

it('preserves a witnessed intent and refuses recovery until interrupted publication converges', () => {
  const db = fixture();
  const input = command();
  prepareDeletion(db, input);
  // Reconstruct the durable cut after the page and before the final witness object.
  unlinkSync(join(db.witness, '2'));
  expect(readdirSync(db.ledger)).toHaveLength(1);
  expect(reconcileDeletionReplay(db, () => []).result).toBe('BLOCKED');
  expect(prepareDeletion(db, input).state).toBe('PENDING');
  expect(readdirSync(db.ledger)).toHaveLength(1);
});

it('recovers the exact missing publication from the independent intent only', () => {
  const db = fixture();
  const input = command();
  prepareDeletion(db, input);
  chmodSync(db.ledger, 0o500);
  try {
    expect(() => confirmDeletion(db, input, () => fact(input))).toThrow();
  } finally {
    chmodSync(db.ledger, 0o700);
  }
  expect(readdirSync(db.witness).sort()).toEqual(['0', '1', '2', '3']);
  expect(readdirSync(db.ledger)).toEqual(['1']);
  expect(reconcileDeletionReplay(db, () => [fact(input)]).result).toBe('BLOCKED');
  expect(prepareDeletion(db, input).state).toBe('BOUND');
  expect(reconcileDeletionReplay(db, () => [fact(input)]).result).toBe('MATCHED');
});

it('does not promote a torn staging file or overwrite a partially published page', () => {
  const db = fixture();
  const input = command();
  const temporary = join(db.witness, '.stage-' + randomBytes(16).toString('hex'));
  writeFileSync(temporary, randomBytes(3), { mode: 0o600 });
  prepareDeletion(db, input);
  expect(statSync(temporary).size).toBe(3);
  unlinkSync(join(db.witness, '2'));
  const page = join(db.ledger, '1');
  truncateSync(page, 3);
  expect(() => prepareDeletion(db, input)).toThrow();
  expect(statSync(page).size).toBe(3);
  expect(reconcileDeletionReplay(db, () => []).result).toBe('BLOCKED');
});

it('serializes duplicate and distinct submissions across independent runtimes', async () => {
  const db = fixture();
  const inputs = [command(), command(), command()];
  const path = fileURLToPath(new URL('../../apps/server/api/src/services/deletion-replay-ledger.ts', import.meta.url));
  const results = await Promise.all([...inputs, ...inputs].map(input => new Promise<number>((resolve, reject) => {
    const worker = new Worker(`
      const { workerData } = require('node:worker_threads');
      const { prepareDeletion } = require(workerData.url);
      prepareDeletion(workerData.db, workerData.input);
    `, { eval: true, workerData: { url: path, db, input } });
    worker.once('error', reject);
    worker.once('exit', resolve);
  })));
  expect(results).toEqual([0, 0, 0, 0, 0, 0]);
  expect(readdirSync(db.ledger)).toHaveLength(3);
  for (const input of inputs) expect(readDeletion(db, input.scope.requestId, 1)?.state).toBe('PENDING');
});

it('reserves one binding page per obligation regardless of how many are pending', () => {
  // 2047 accepted requests leave one pair, even if none has been bound yet.
  expect(canAdmitDeletion(2047)).toBe(true);
  // At 4095 pages with one pending, or 2048 pages with all pending, no pair remains.
  expect(canAdmitDeletion(2048)).toBe(false);
  expect(canAdmitDeletion(2049)).toBe(false);
});

it('resumes an authenticated binding intent on direct same-key confirmation at both publication cuts', () => {
  for (const pageWritten of [false, true]) {
    const db = fixture();
    const input = command();
    prepareDeletion(db, input);
    confirmDeletion(db, input, () => fact(input));
    unlinkSync(join(db.witness, '4'));
    if (!pageWritten) unlinkSync(join(db.ledger, '2'));

    expect(() => readDeletion(db, input.scope.requestId, 1)).toThrow();
    expect(reconcileDeletionReplay(db, () => [fact(input)]).result).toBe('BLOCKED');
    expect(readdirSync(db.witness)).toHaveLength(4);
    expect(readdirSync(db.ledger)).toHaveLength(pageWritten ? 2 : 1);
    let reads = 0;
    const result = confirmDeletion(db, input, () => {
      reads++;
      return fact(input);
    });
    expect(reads).toBe(1);
    expect(result.state).toBe('BOUND');
    expect(readdirSync(db.witness)).toHaveLength(5);
    expect(readdirSync(db.ledger)).toHaveLength(2);
  }
});

it('lets another registered confirmation finish only the exact pending intent before its business read', () => {
  const db = fixture();
  const first = command();
  const second = command();
  prepareDeletion(db, first);
  prepareDeletion(db, second);
  unlinkSync(join(db.witness, '4'));
  unlinkSync(join(db.ledger, '2'));

  const changed = structuredClone(first);
  changed.scope.items[1]!.referenceId = randomUUID();
  for (const invalid of [command(), changed, { ...first, scope: { ...first.scope, scopeVersion: 2 } }]) {
    expect(() => confirmDeletion(db, invalid, () => fact(first))).toThrow();
    expect(readdirSync(db.witness)).toHaveLength(4);
    expect(readdirSync(db.ledger)).toHaveLength(1);
  }
  expect(confirmDeletion(db, first, () => {
    expect(readDeletion(db, second.scope.requestId, 1)?.state).toBe('PENDING');
    return fact(first);
  }).state).toBe('BOUND');
  expect(() => confirmDeletion(db, second, () => undefined)).toThrow();
  expect(readDeletion(db, second.scope.requestId, 1)?.state).toBe('PENDING');
  expect(readdirSync(db.ledger)).toHaveLength(3);
  expect(confirmDeletion(db, second, () => fact(second)).state).toBe('BOUND');
});

it('does not reconstruct a damaged committed prefix to help a confirmation', () => {
  const db = fixture();
  const input = command();
  prepareDeletion(db, input);
  confirmDeletion(db, input, () => fact(input));
  unlinkSync(join(db.witness, '4'));
  truncateSync(join(db.ledger, '1'), 3);
  let reads = 0;
  expect(() => confirmDeletion(db, input, () => {
    reads++;
    return fact(input);
  })).toThrow();
  expect(reads).toBe(0);
  expect(statSync(join(db.ledger, '1')).size).toBe(3);
  expect(readdirSync(db.witness)).toHaveLength(4);
});

it('038 first-publication proof belongs to only the true concurrent witness winner',async()=>{
  const db=fixture(),input=command();
  const path=fileURLToPath(new URL('../../apps/server/api/src/services/deletion-replay-ledger.ts',import.meta.url));
  const output=await Promise.all(Array.from({length:6},()=>new Promise<{firstPublisher:boolean,receiptId:string}>((resolve,reject)=>{
    const worker=new Worker(`
      const { workerData,parentPort }=require('node:worker_threads');
      const {prepareVerifiedDeletion}=require(workerData.url);
      parentPort.postMessage(prepareVerifiedDeletion(workerData.db,workerData.input,()=>{}));
    `,{eval:true,workerData:{url:path,db,input}});
    worker.once('message',resolve);worker.once('error',reject);
    worker.once('exit',code=>{if(code!==0)reject(new Error('winner worker exited'));});
  })));
  expect(output.filter(x=>x.firstPublisher)).toHaveLength(1);
  expect(new Set(output.map(x=>x.receiptId)).size).toBe(1);
  expect(prepareVerifiedDeletion(db,input,()=>{})).toEqual({receiptId:output[0]!.receiptId,firstPublisher:false});
  expect(readdirSync(db.ledger)).toHaveLength(1);
});

it('038 recovery of an authenticated incomplete PENDING never receives fresh winner proof',()=>{
  for(const pageWritten of [false,true]){
    const db=fixture(),input=command();
    expect(prepareVerifiedDeletion(db,input,()=>{}).firstPublisher).toBe(true);
    unlinkSync(join(db.witness,'2'));
    if(!pageWritten)unlinkSync(join(db.ledger,'1'));
    const recovered=prepareVerifiedDeletion(db,input,()=>{});
    expect(recovered.firstPublisher).toBe(false);
    expect(recovered.receiptId).toMatch(/^[0-9a-f]{64}$/);
    expect(readdirSync(db.ledger)).toHaveLength(1);
  }
});

it('038 committed binding must match actual ledger and original authenticated receipt; BOUND cut only resumes original event',async()=>{
  for(const pageWritten of [false,true]){
    const db=fixture(),input=command();
    const first=prepareVerifiedDeletion(db,input,()=>{});
    const actual={...input,state:'IN_PROGRESS' as const,ledgerId:db.ledgerId,receiptId:first.receiptId};
    for(const mismatch of [{...actual,ledgerId:randomUUID()},{...actual,receiptId:'0'.repeat(64)},{...actual,scope:scope()}]){
      await expect(confirmVerifiedDeletion(db,async()=>({fact:mismatch,beforeFirstLink:()=>{}}))).rejects.toThrow();
      expect(readDeletion(db,input.scope.requestId,1)?.state).toBe('PENDING');
    }
    await confirmVerifiedDeletion(db,async()=>({fact:actual,beforeFirstLink:()=>{}}));
    const intent=readFileSync(join(db.witness,'3'));
    unlinkSync(join(db.witness,'4'));
    if(!pageWritten)unlinkSync(join(db.ledger,'2'));
    await expect(confirmVerifiedDeletion(db,async()=>{throw new Error('no current authority');})).rejects.toThrow();
    expect(readdirSync(db.witness)).toHaveLength(4);
    await confirmVerifiedDeletion(db,async()=>({fact:actual,beforeFirstLink:()=>{throw new Error('no new publication may originate');}}));
    expect(readFileSync(join(db.witness,'3'))).toEqual(intent);
    expect(readDeletion(db,input.scope.requestId,1)?.state).toBe('BOUND');
    expect(readdirSync(db.ledger)).toHaveLength(2);
    expect(readdirSync(db.witness)).toHaveLength(5);
    expect(prepareVerifiedDeletion(db,input,()=>{})).toEqual({receiptId:first.receiptId,firstPublisher:false});
  }
});

it('038 key identity is stable for the exact original actor/key and isolated ledger, not the raw command key',()=>{
  const db=fixture(),actor=randomUUID(),bytes=randomBytes(32);
  const key=verificationReplayKey(db,actor,bytes);
  expect(key).toMatch(/^[0-9a-f-]{14}8[0-9a-f-]{21}$/);
  expect(verificationReplayKey({...db},actor,Buffer.from(bytes))).toBe(key);
  expect(verificationReplayKey(db,randomUUID(),bytes)).not.toBe(key);
  expect(verificationReplayKey(db,actor,randomBytes(32))).not.toBe(key);
  expect(verificationReplayKey(fixture(),actor,bytes)).not.toBe(key);
});

it('038 retries the actual failed witness CAS only while the same deadline remains valid',()=>{
  const db=fixture(),first=command(),winner=command();
  const start=captureReplayPublicationClock();
  const cutoff=start.wall+500;
  const checked=replayPublicationGuard({deadlineMs:cutoff,remainingMs:500},start);
  let calls=0;
  expect(()=>prepareVerifiedDeletion(db,first,()=>{
    calls++;checked();
    if(calls===1){
      // A genuine competing publisher occupies the precise witness index.
      // This call then loses the link and must recheck on its next new intent.
      expect(prepareVerifiedDeletion(db,winner,()=>{}).firstPublisher).toBe(true);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,Math.max(0,cutoff-Date.now()+10));
    }
  })).toThrow();
  expect(calls).toBe(2);
  expect(readDeletion(db,first.scope.requestId,1)).toBeUndefined();
  expect(readDeletion(db,winner.scope.requestId,1)?.state).toBe('PENDING');
  expect(readdirSync(db.witness).sort()).toEqual(['0','1','2']);
});

it('038 the real remaining DB budget constrains publication even when the wall deadline appears farther away',()=>{
  const db=fixture(),input=command();
  const start=captureReplayPublicationClock();
  // Simulate a host whose wall clock differs from the database. The actual
  // monotonic time charged from before the SQL roundtrip still exhausts its
  // earlier remaining time. No authenticated intent is written.
  const gate=replayPublicationGuard({deadlineMs:start.wall+60000,remainingMs:25},start);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,35);
  expect(()=>prepareVerifiedDeletion(db,input,gate)).toThrow();
  expect(readDeletion(db,input.scope.requestId,1)).toBeUndefined();
  expect(readdirSync(db.witness)).toEqual(['0']);
});
