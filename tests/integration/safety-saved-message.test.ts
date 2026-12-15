import pg from 'pg';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { buildApp, createSafetyProductionService, createSavedMessageSafetyService } from '../../apps/server/api/src/app.js';
import { signToken } from '../../apps/server/api/src/auth/session-token.js';
import { auth, commandHeaders, createFamily, loginWithLabel } from '../setup/api.js';
import { createAdminPool } from '../setup/db.js';
import { createGoalResponsibilityTestDatabase } from '../setup/goal-responsibility-database.js';

let app: Awaited<ReturnType<typeof buildApp>>;
let db: pg.Pool;
let pool: pg.Pool;
let closeDb: () => Promise<void>;
let origin: string;
const secret = process.env['SESSION_SECRET']!;
let reads = 0;
let afterReadCommit: (() => Promise<void>) | undefined;
beforeAll(async () => {
  closeDb = await createGoalResponsibilityTestDatabase();
  db = createAdminPool();
  await db.query("CREATE TABLE sm_assets(id uuid PRIMARY KEY,purpose jsonb,rule jsonb); GRANT SELECT,UPDATE ON sm_assets TO xiaoshuyin_app");
  pool = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
  pool.on('connect', client => {
    const query = client.query.bind(client);
    let reading = false;
    client.query = ((...args: any[]) => {
      const sql = typeof args[0] === 'string' ? args[0] : args[0].text;
      if (/dialogue_messages/i.test(sql) && /\bcontent\b|select\s+(?:\w+\.)?\*/i.test(sql)) {
        reads++;
        reading = true;
      }
      if (reading && /^ROLLBACK/i.test(sql)) reading = false;
      if (reading && /^COMMIT/i.test(sql)) {
        reading = false;
        const barrier = afterReadCommit;
        afterReadCommit = undefined;
        return Reflect.apply(query, client, args).then(async (result: unknown) => {
          await barrier?.();
          return result;
        });
      }
      return Reflect.apply(query, client, args);
    }) as typeof client.query;
  });
  app = await buildApp();
  origin = await app.listen({ host: "127.0.0.1", port: 0 });
});
beforeEach(() => { reads = 0; afterReadCommit = undefined; });
afterAll(async () => {
  await app?.close();
  await pool?.end();
  await db?.end();
  await closeDb?.();
});

async function fixture() {
  const actor = await loginWithLabel(app, 'saved');
  const family = await createFamily(app, actor.token, 'saved');
  expect(family.statusCode).toBe(201);
  const created = await app.inject({ method: 'POST', url: '/api/v1/cases',
    headers: commandHeaders(actor.token), payload: {} });
  expect(created.statusCode).toBe(201);
  const caseId = created.json().id;
  const save = async () => {
    const content = 'private-' + crypto.randomUUID();
    const headers = commandHeaders(actor.token);
    const post = () => app.inject({ method: 'POST', url: `/api/v1/cases/${caseId}/messages`,
      headers, payload: { mode: 'DIALOGUE', content } });
    const saved = await post();
    expect(saved.statusCode).toBe(201);
    const receipt = saved.json();
    return { content, post, receipt, input: { caseId, runId: receipt.run_id, messageId: receipt.message_id } };
  };
  const snapshot = async () => (await db.query(`SELECT version, status,
    (SELECT count(*)::int FROM risk_events WHERE case_id=$1) AS risks,
    (SELECT count(*)::int FROM case_events WHERE case_id=$1) AS events,
    (SELECT count(*)::int FROM business_audit_events WHERE family_id=$2) AS audits,
    (SELECT count(*)::int FROM idempotency_keys WHERE actor_account_id=$3 AND command_type='CASE_ENTER_SAFETY_HOLD') AS slots
    FROM cases WHERE id=$1`, [caseId, family.json().id, actor.accountId])).rows[0];
  return { actor, familyId: family.json().id, save, snapshot, ...await save() };
}

it('binds signed current identity and exact committed source before purpose or text', async () => {
  const f = await fixture();
  const second = await f.save();
  const other = await fixture();
  const before = await f.snapshot();
  const lockPurpose = vi.fn(async () => null);
  const check = (token: string, input = f.input) => createSavedMessageSafetyService(pool, token, secret,
    { lockPurpose, lockRule: async () => null }).checkSavedMessage(input);
  for (const item of [second, f]) {
    await expect(check(f.actor.token, item.input)).rejects.toMatchObject({ code: 'SAFETY_PRECHECK_INVALID' });
    expect(lockPurpose).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining(item.input));
    expect((await item.post()).json()).toEqual(item.receipt);
    expect((await app.inject({ url: '/api/v1/ai-runs/' + item.input.runId, headers: auth(f.actor.token) })).json()).toEqual(item.receipt);
  }
  await expect(check(f.actor.token, { ...f.input, runId: second.input.runId })).rejects.toThrow();
  await expect(check(other.actor.token)).rejects.toThrow();
  await expect(check(f.actor.token + 'x')).rejects.toThrow();
  await expect(check(signToken({ accountId: f.actor.accountId, epoch: 0, exp: 1 }, secret))).rejects.toThrow();
  await expect(check(f.actor.token, { ...f.input, actor: f.actor } as typeof f.input)).rejects.toThrow();
  await db.query("UPDATE accounts SET status='DISABLED' WHERE id=$1", [f.actor.accountId]);
  await expect(check(f.actor.token)).rejects.toThrow();
  await db.query("UPDATE accounts SET status='ACTIVE', session_epoch=session_epoch+1 WHERE id=$1", [f.actor.accountId]);
  await expect(check(f.actor.token)).rejects.toThrow();
  expect(lockPurpose).toHaveBeenCalledTimes(2);
  expect(reads).toBe(0);
  expect(await f.snapshot()).toEqual(before);
});

type Fixture = Awaited<ReturnType<typeof fixture>>;
const identity = { policyRef: 'synthetic-policy', policyVersion: '1', ruleRef: 'synthetic-rule', ruleVersion: '1' };
const category = 'SYNTHETIC_CATEGORY';
type Authority = NonNullable<Parameters<typeof createSavedMessageSafetyService>[3]>;
async function grant(f: Fixture, outcome = 'NO_HOLD') {
  const { version } = await f.snapshot();
  const scope = { ...f.input, caseVersion: version, purpose: 'FAMILY_MANAGEMENT',
    accountId: f.actor.accountId, personId: f.actor.personId, familyId: f.familyId };
  const basis = { scope, use: 'SAVED_MESSAGE_SAFETY', validFrom: 1, validUntil: null,
    protection: 'TRANSACTION', sourceRef: crypto.randomUUID() };
  const purpose = { ...basis, consent: 'GRANTED', compliance: 'APPLICABLE', consentVersion: '1', complianceVersion: '1' };
  const rule = { ...basis, sourceRef: crypto.randomUUID(), approval: 'APPROVED', release: 'PUBLISHED',
    applicability: 'APPLICABLE', identity, categories: [category] };
  await db.query('INSERT INTO sm_assets VALUES ($1,$2,$3)', [f.input.messageId, purpose, rule]);
  const evaluation = { ...identity, outcome,
    ...(outcome === 'HOLD_REQUIRED' ? { riskCategoryRef: category } : {}),
    evidenceRefs: [{ kind: 'DIALOGUE_MESSAGE', ref: f.input.messageId }] };
  const evaluate = vi.fn((content: string) => {
    if (content !== f.content) throw new Error('wrong input');
    return evaluation;
  });
  const authority: Authority = {
    async lockPurpose(tx, input) {
      return (await tx.query('SELECT purpose FROM sm_assets WHERE id=$1 FOR SHARE', [input.messageId])).rows[0]?.purpose;
    },
    async lockRule(tx, input) {
      const row = (await tx.query('SELECT rule FROM sm_assets WHERE id=$1 FOR SHARE', [input.messageId])).rows[0];
      return row?.rule && { ...row.rule, evaluate };
    },
  };
  const check = () => createSavedMessageSafetyService(pool, f.actor.token, secret, authority).checkSavedMessage(f.input);
  return { check, evaluate, evaluation, authority, rule, purpose };
}

it('requires transaction-protected scoped purpose and approved release before querying content', async () => {
  const f = await fixture();
  const before = await f.snapshot();
  const { check, rule, purpose } = await grant(f);
  await expect(createSavedMessageSafetyService(pool, f.actor.token, secret).checkSavedMessage(f.input)).rejects.toThrow();
  for (const change of [{ consent: 'REVOKED' }, { compliance: 'UNKNOWN' }, { scope: {} },
    { validUntil: 1 }, { protection: 'NONE' }, { consentVersion: '' }]) {
    await db.query('UPDATE sm_assets SET purpose=$2 WHERE id=$1', [f.input.messageId, { ...purpose, ...change }]);
    await expect(check()).rejects.toMatchObject({ code: 'SAFETY_PRECHECK_INVALID' });
  }
  for (const change of [null, { release: 'UNPUBLISHED' }, { approval: 'REVOKED' }, { release: 'SUPERSEDED' },
    { applicability: 'NOT_APPLICABLE' }, { protection: 'NONE' }, { validFrom: 1e10 }, { validUntil: 1 },
    { sourceRef: '' }, { scope: {} }, { categories: [] }]) {
    await db.query('UPDATE sm_assets SET purpose=$2,rule=$3 WHERE id=$1',
      [f.input.messageId, purpose, change && { ...rule, ...change }]);
    await expect(check()).rejects.toMatchObject({ code: 'SAFETY_PRECHECK_INVALID' });
  }
  expect(reads).toBe(0);
  expect(await f.snapshot()).toEqual(before);
});

it('reads only each selected message once in reverse order and keeps unresolved outcomes distinct', async () => {
  const first = await fixture();
  const second = { ...first, ...await first.save() };
  const before = await first.snapshot();
  for (const f of [second, first]) {
    const { check, evaluate, evaluation } = await grant(f);
    await expect(check()).resolves.toMatchObject({ kind: 'ALLOW', ...f.input, caseVersion: before.version });
    expect(evaluate.mock.calls[0]![0]).toBe(f.content);
    for (const outcome of ['UNKNOWN', 'DECLINED', 'CONFLICT']) {
      evaluate.mockReturnValueOnce({ ...evaluation, outcome });
      await expect(check()).resolves.toEqual({ kind: 'UNDECIDED', reason: outcome });
    }
    for (const key of Object.keys(identity)) {
      evaluate.mockReturnValueOnce({ ...evaluation, [key]: 'other' });
      await expect(check()).rejects.toMatchObject({ code: 'SAFETY_PRECHECK_STALE' });
    }
    for (const change of [{ evidenceRefs: [] }, { evidenceRefs: [...evaluation.evidenceRefs, ...evaluation.evidenceRefs] },
      { evidenceRefs: [{ kind: 'DIALOGUE_MESSAGE', ref: crypto.randomUUID() }] },
      { outcome: 'HOLD_REQUIRED', riskCategoryRef: f.content }, { outcome: 'BAD' }, { [f.content]: true }]) {
      evaluate.mockReturnValueOnce({ ...evaluation, ...change });
      await expect(check()).rejects.toMatchObject({ code: 'SAFETY_PRECHECK_INVALID', message: expect.not.stringContaining(f.content) });
    }
    evaluate.mockImplementationOnce(() => { throw new Error(f.content); });
    await expect(check()).rejects.toMatchObject({ code: 'SAFETY_PRECHECK_INVALID', message: expect.not.stringContaining(f.content) });
    expect(evaluate).toHaveBeenCalledTimes(15);
  }
  expect(reads).toBe(30);
  expect(await first.snapshot()).toEqual(before);
});

async function resolve(f: Fixture, version: number) {
  const staff = await loginWithLabel(app, 'sm-staff');
  await db.query(`WITH grant_row AS (
    INSERT INTO staff_assignments(account_id,person_id,capability,scope_type,granted_by_account_id,valid_from,valid_until)
    VALUES ($1,$2,'SAFETY_RESOLVE','GLOBAL',$3,now()-interval '1 minute',now()+interval '1 hour') RETURNING id)
    INSERT INTO staff_assignments(account_id,person_id,capability,scope_type,family_id,case_id,capability_grant_id,
      granted_by_account_id,valid_from,valid_until)
    SELECT $1,$2,'SAFETY_RESOLVE','CASE',$4,$5,id,$3,now()-interval '1 minute',now()+interval '1 hour' FROM grant_row`,
    [staff.accountId, staff.personId, f.actor.accountId, f.familyId, f.input.caseId]);
  const result = await createSafetyProductionService(pool, {
    async currentPolicyIdentity() { return identity; }, async evaluate() { return null; },
  }).resolve({ actor: { accountId: staff.accountId, personId: staff.personId }, caseId: f.input.caseId,
    expectedCaseVersion: version, operationKey: crypto.randomUUID(),
    reviewEvidenceRefs: [{ kind: 'MESSAGE', ref: f.input.messageId }] });
  expect(result.status).toBe(200);
}

it('enters once under contention, verifies the original source on replay after Resolve and denies revoked access', async () => {
  const f = await fixture();
  const other = { ...f, ...await f.save() };
  const { check, evaluate } = await grant(f, 'HOLD_REQUIRED');
  const second = await grant(other);
  const before = await f.snapshot();
  const [one, two] = await Promise.all([check(), check()]);
  expect(one).toMatchObject({ kind: 'ENTER_HOLD', status: 200, body: { caseId: f.input.caseId, version: before.version + 1 } });
  expect(two).toEqual(one);
  expect(await f.snapshot()).toEqual({ version: before.version + 1, status: 'SAFETY_HOLD', risks: 1,
    events: before.events + 1, audits: before.audits + 1, slots: 1 });
  const traces = await db.query(`SELECT to_jsonb(r) AS risk, k.response_body, a.metadata, e.metadata AS event,
    k.idempotency_key_bytes AS key FROM risk_events r
    JOIN business_audit_events a ON a.resource_id=r.case_id AND a.event_type='CASE_SAFETY_HOLD_ENTERED'
    JOIN case_events e ON e.case_id=r.case_id AND e.event_type='CASE_SAFETY_HOLD_ENTERED'
    JOIN idempotency_keys k ON k.actor_account_id=r.actor_account_id AND k.command_type='CASE_ENTER_SAFETY_HOLD'
    WHERE r.case_id=$1`, [f.input.caseId]);
  expect(traces.rows).toHaveLength(1);
  expect(JSON.stringify([traces.rows, one])).not.toContain(f.content);
  expect(traces.rows[0].risk.evidence_refs).toEqual([{ kind: 'DIALOGUE_MESSAGE', ref: f.input.messageId }]);
  // No ordinary UTF-16 key can address the odd-length internal slot.
  expect(traces.rows[0].key.length % 2).toBe(1);
  const logicalKey = traces.rows[0].key.subarray(1).toString('utf16le');
  await expect(createSafetyProductionService(pool).enter({ actor: { accountId: f.actor.accountId, personId: f.actor.personId },
    caseId: f.input.caseId, operationKey: logicalKey })).resolves.toMatchObject({ kind: 'ALREADY_HELD' });
  const count = reads;
  expect(count).toBe(evaluate.mock.calls.length);
  expect(count).toBeGreaterThan(0);
  await db.query('UPDATE sm_assets SET rule=NULL WHERE id IN ($1,$2)', [f.input.messageId, other.input.messageId]);
  expect(await second.check()).toMatchObject({ kind: 'ALREADY_HELD' });
  expect(await check()).toEqual(one);
  await resolve(f, before.version + 1);
  await db.query("UPDATE cases SET phase='ASSESSMENT',version=version+1 WHERE id=$1", [f.input.caseId]);
  const resolved = await f.snapshot();
  expect(resolved.status).toBe('WAITING');
  expect(await check()).toEqual(one);
  await db.query('UPDATE sm_assets SET purpose=NULL WHERE id=$1', [f.input.messageId]);
  await expect(check()).rejects.toThrow();
  expect(reads).toBe(count);
  expect(await f.snapshot()).toEqual(resolved);
});

it('rolls back transition, events, audit and slot when completion fails', async () => {
  const f = await fixture();
  const { check } = await grant(f, 'HOLD_REQUIRED');
  const before = await f.snapshot();
  await db.query(`CREATE FUNCTION sm_fail() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'sm_completion_failed'; END $$;
    CREATE TRIGGER sm_fail BEFORE UPDATE ON idempotency_keys FOR EACH ROW
    WHEN (NEW.command_type='CASE_ENTER_SAFETY_HOLD' AND NEW.response_status=200) EXECUTE FUNCTION sm_fail()`);
  try {
    await expect(check()).rejects.toThrow('sm_completion_failed');
    expect(await f.snapshot()).toEqual(before);
    expect(reads).toBe(1);
  } finally {
    await db.query('DROP TRIGGER sm_fail ON idempotency_keys');
  }
});

const writers = {
  stop: ["UPDATE dialogue_messages SET rights_stopped=true WHERE id=$1", (f: Fixture) => f.input.messageId],
  account: ["UPDATE accounts SET status='DISABLED' WHERE id=$1", (f: Fixture) => f.actor.accountId],
  member: ['UPDATE family_members SET id=uuidv7() WHERE person_id=$1', (f: Fixture) => f.actor.personId],
  profile: ["UPDATE person_compliance_profiles SET effective_at=now()+interval '1 hour' WHERE person_id=$1", (f: Fixture) => f.actor.personId],
  consent: ["UPDATE sm_assets SET purpose=purpose||'{\"consent\":\"REVOKED\"}'::jsonb WHERE id=$1", (f: Fixture) => f.input.messageId],
  replacement: ["UPDATE sm_assets SET rule=jsonb_set(rule,'{identity,ruleVersion}','\"2\"') WHERE id=$1", (f: Fixture) => f.input.messageId],
  revision: ['UPDATE cases SET version=version+1 WHERE id=$1', (f: Fixture) => f.input.caseId],
} as const;

for (const outcome of ['NO_HOLD', 'HOLD_REQUIRED']) {
  for (const [name, [statement, key]] of Object.entries(writers)) {
    it(`${outcome} rejects intervening ${name} committed after R`, async () => {
      const f = await fixture();
      const { check } = await grant(f, outcome);
      const before = await f.snapshot();
      let committed = false;
      afterReadCommit = async () => {
        expect((await db.query(statement, [key(f)])).rowCount).toBe(1);
        committed = true;
      };
      await expect(check()).rejects.toThrow();
      expect(committed).toBe(true);
      expect(reads).toBe(1);
      expect(await f.snapshot()).toEqual({ ...before, version: before.version + Number(name === 'revision') });
    });

    it(`${outcome} holds ${name} writer through U`, async () => {
      const f = await fixture();
      const { check, authority } = await grant(f, outcome);
      const before = await f.snapshot();
      const lock = authority.lockRule;
      let hits = 0;
      let blocked = false;
      authority.lockRule = async (tx, scope) => {
        const rule = await lock(tx, scope);
        if (++hits === 2) {
          const writer = await db.connect();
          try {
            await writer.query('BEGIN');
            await writer.query("SET LOCAL lock_timeout='80ms'");
            await expect(writer.query(statement, [key(f)])).rejects.toMatchObject({ code: '55P03' });
            blocked = true;
          } finally {
            await writer.query('ROLLBACK');
            writer.release();
          }
        }
        return rule;
      };
      const hold = outcome === 'HOLD_REQUIRED';
      expect((await check()).kind).toBe(hold ? 'ENTER_HOLD' : 'ALLOW');
      expect(blocked).toBe(true);
      expect(reads).toBe(1);
      expect(await f.snapshot()).toEqual(hold ? {
        status: 'SAFETY_HOLD', version: before.version + 1, events: before.events + 1,
        audits: before.audits + 1, slots: 1, risks: 1,
      } : before);
      expect((await db.query(statement, [key(f)])).rowCount).toBe(1);
      if (hold && ['member', 'replacement', 'revision'].includes(name)) {
        expect((await check()).kind).toBe('ENTER_HOLD');
      } else if (name === 'member') {
        expect((await check()).kind).toBe('ALLOW');
      } else if (name === 'replacement') {
        // A new evaluation is required. The old evaluator still returns v1.
        await expect(check()).rejects.toMatchObject({ code: 'SAFETY_PRECHECK_STALE' });
      } else {
        await expect(check()).rejects.toThrow();
      }
      expect(reads).toBe(!hold && ['member', 'replacement'].includes(name) ? 2 : 1);
    });
  }
}

it('excludes initial statements, task runs, stopped messages and missing profiles before purpose', async () => {
  const f = await fixture();
  const { check, authority } = await grant(f);
  const purpose = vi.spyOn(authority, 'lockPurpose');
  const initial = await f.save();
  await db.query(`UPDATE dialogue_messages SET initial_statement_case_version=1,
    initial_statement_source='SELF_STATEMENT' WHERE id=$1`, [initial.input.messageId]);
  const service = createSavedMessageSafetyService(pool, f.actor.token, secret, authority);
  const { actor: owner, familyId, input: { caseId } } = f;
  const deadlineMs = 60000, costLimit = 0.5;
  const binding = {
    inputRevision: 1, contextRevision: 'context-v1', taskOwnerVersion: 'task-v1',
    authorizationVersion: 'auth-v1', policyVersion: 'policy-v1', scenePackageVersion: 'scene-v1',
    promptVersion: 'prompt-v1', modelRouteVersion: 'route-v1', consentVersion: 'consent-v1',
    safetyVersion: 'safety-v1', complianceVersion: 'compliance-v1',
    provider: 'synthetic', modelId: 'synthetic-model@r1', modelRevision: 'Provider:model/build@R2',
    sources: [{ id: 'source-1', version: 'v1' }],
  };
  const message = await app.inject({
    method: 'POST', url: `/api/v1/cases/${caseId}/messages`,
    headers: commandHeaders(owner.token, 'runtime-lifecycle-source'), payload: { content: 'Synthetic lifecycle source.' },
  });
  expect(message.statusCode).toBe(201);
  const messageId = message.json().id;
  const runId = crypto.randomUUID();
  await db.query(`
    INSERT INTO public.ai_runs (
      id, message_id, family_id, case_id, actor_account_id, actor_person_id, case_version,
      purpose, status, completed_at, task_name, task_role, task_binding, accepted_at,
      deadline_at, claim_generation, max_attempts, attempt_count, input_token_limit, output_token_limit,
      estimated_cost_limit, cost_currency, cost_unit, reserved_input_tokens, reserved_output_tokens, reserved_estimated_cost
    )
    SELECT $1, $2, $3, id, $4, $5, version, 'FAMILY_MANAGEMENT', 'PROCESSING', NULL,
      'extract_evidence', 'bounded_decision', $6, clock_timestamp(), clock_timestamp() + $8::integer * interval '1 millisecond', 0, 2, 0, 40, 20, $9, 'CNY', 'MICRO', 0, 0, 0
    FROM public.cases WHERE id = $7
  `, [runId, messageId, familyId, owner.accountId, owner.personId, binding, caseId, deadlineMs, costLimit]);
  const before = await f.snapshot();
  await expect(service.checkSavedMessage(initial.input)).rejects.toThrow();
  await expect(service.checkSavedMessage({ caseId, messageId, runId })).rejects.toThrow();
  const stopped = await f.save();
  await db.query('UPDATE dialogue_messages SET rights_stopped=true WHERE id=$1', [stopped.input.messageId]);
  await expect(service.checkSavedMessage(stopped.input)).rejects.toThrow();
  expect((await db.query('DELETE FROM person_compliance_profiles WHERE person_id=$1', [owner.personId])).rowCount).toBe(1);
  await expect(check()).rejects.toThrow();
  expect(purpose).not.toHaveBeenCalled();
  expect(reads).toBe(0);
  expect(await f.snapshot()).toEqual({ ...before, audits: before.audits + 1 });
});

it('checks session deadline after U locks and refuses unprotected finite leases', async () => {
  const f = await fixture();
  const { check, authority, rule } = await grant(f, 'HOLD_REQUIRED');
  const before = await f.snapshot();
  await db.query('UPDATE sm_assets SET rule=$2 WHERE id=$1', [f.input.messageId, { ...rule, validUntil: Date.now()/1000 + 60 }]);
  await expect(check()).rejects.toThrow();
  expect(reads).toBe(0);
  await db.query('UPDATE sm_assets SET rule=$2 WHERE id=$1', [f.input.messageId, rule]);
  const epoch = (await db.query('SELECT session_epoch FROM accounts WHERE id=$1', [f.actor.accountId])).rows[0].session_epoch;
  const exp = Date.now()/1000 + 0.7;
  const token = signToken({ accountId: f.actor.accountId, epoch, exp }, secret);
  const lock = authority.lockRule;
  let hits = 0;
  authority.lockRule = async (tx, source) => {
    const current = await lock(tx, source);
    if (++hits === 2) await tx.query('SELECT pg_sleep(0.8)');
    return current;
  };
  await expect(createSavedMessageSafetyService(pool, token, secret, authority).checkSavedMessage(f.input)).rejects.toThrow();
  expect(hits).toBe(2);
  expect(reads).toBe(1);
  expect(await f.snapshot()).toEqual(before);
});

it('keeps HTTP admission independent and fails closed on a mismatched completed receipt', async () => {
  const parent = await fixture();
  const headers = { ...commandHeaders(parent.actor.token), 'content-type': 'application/json' };
  const content = 'synthetic-http-' + crypto.randomUUID();
  const caseId = parent.input.caseId;
  const post = () => fetch(origin + '/api/v1/cases/' + caseId + '/messages', {
    method: 'POST', headers, body: JSON.stringify({ mode: 'DIALOGUE', content }),
  });
  const saved = await post();
  expect(saved.status).toBe(201);
  const receipt = await saved.json();
  expect(receipt).toMatchObject({ state: 'FAILED', error_code: 'DIALOGUE_RUNTIME_UNAVAILABLE' });
  const input = { caseId, runId: receipt.run_id, messageId: receipt.message_id };
  expect(await (await post()).json()).toEqual(receipt);
  expect(await (await fetch(origin + '/api/v1/ai-runs/' + input.runId, { headers })).json()).toEqual(receipt);
  const { check } = await grant({ ...parent, content, input }, 'HOLD_REQUIRED');
  expect((await check()).kind).toBe('ENTER_HOLD');
  expect(reads).toBe(1);
  const held = await parent.snapshot();
  const changed = await db.query(`UPDATE idempotency_keys SET response_body=jsonb_set(response_body,
    '{riskEventId}',to_jsonb(uuidv7())) WHERE actor_account_id=$1 AND command_type='CASE_ENTER_SAFETY_HOLD'`,
    [parent.actor.accountId]);
  expect(changed.rowCount).toBe(1);
  await expect(check()).rejects.toMatchObject({ code: 'SAFETY_PRECHECK_INVALID' });
  expect(reads).toBe(1);
  expect(await parent.snapshot()).toEqual(held);
});

it('preserves the complete ordinary C2 key domain and never treats an ordinary slot as saved', async () => {
  const f = await fixture();
  const { check, purpose, evaluation } = await grant(f, 'HOLD_REQUIRED');
  const { hashPayload } = await import('@xiaoshuyin/domain');
  const operationKey = 'saved-message-safety:v1:' + hashPayload(purpose.scope);
  const input = { actor: { accountId: f.actor.accountId, personId: f.actor.personId }, operationKey, caseId: f.input.caseId };
  const initial = await createSafetyProductionService(pool, {
    async currentPolicyIdentity() { return identity; },
    async evaluate() { return { ...evaluation, outcome: 'HOLD_REQUIRED' as const }; },
  }).enter(input);
  expect(initial.kind).toBe('ENTER_HOLD');
  const before = await f.snapshot();
  expect(await createSafetyProductionService(pool).enter(input)).toEqual(initial);
  expect((await check()).kind).toBe('ALREADY_HELD');
  expect(reads).toBe(0);
  expect(await f.snapshot()).toEqual(before);
});

it.each([
  ['phase', 'NOT_A_PHASE'], ['phase', 'ASSESSMENT'], ['phase', 'CLOSED'],
  ['fromStatus', 'NOT_A_STATUS'], ['fromStatus', 'SAFETY_HOLD'], ['fromStatus', 'CLOSED'],
  ['fromStatus', 'WAITING'],
])('rejects replay when %s is substituted with %s', async (field, value) => {
  const f = await fixture();
  const { check } = await grant(f, 'HOLD_REQUIRED');
  expect((await check()).kind).toBe('ENTER_HOLD');
  const held = await f.snapshot();
  const change = await db.query(`UPDATE idempotency_keys SET response_body=jsonb_set(response_body,
    ARRAY[$2::text],to_jsonb($3::text)) WHERE actor_account_id=$1 AND command_type='CASE_ENTER_SAFETY_HOLD'`,
    [f.actor.accountId, field, value]);
  expect(change.rowCount).toBe(1);
  await expect(check()).rejects.toMatchObject({ code: 'SAFETY_PRECHECK_INVALID' });
  expect(reads).toBe(1);
  expect(await f.snapshot()).toEqual(held);
});
