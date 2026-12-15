import { createHmac, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import { canonicalJson, hashPayload } from '../../packages/domain/src/idempotency.js';
import { registerCaregiverReviewCompleteFixture } from '../support/caregiver-review-complete-fixture.js';

const protocol = 'xiaoshuyin.phase4.review-protection-observation.v1';
const command = 'CASE_RECORD_REVIEW_PROTECTION_OBSERVATION';
const event = 'CAREGIVER_REVIEW_PROTECTION_OBSERVATION_RECORDED';
type Sample = 'false' | 'zero' | 'unknown' | 'future' | 'blank' | 'text';
const whitespace = '\n\t\u00a0\u1680\u2003\u2028\u2029\u202f\u205f\u3000\ufeff';
const call = 'SELECT app.review_protection_observations($1,$2,$3) AS result';

function signed(envelope: object) {
  const id = process.env['CAREGIVER_DRAFT_COMMIT_KEY_ID']!;
  const key = Buffer.from(process.env['CAREGIVER_DRAFT_COMMIT_KEY']!, 'hex');
  const scoped = createHmac('sha256', key).update(protocol + ':signing-key').digest();
  const payload = canonicalJson(envelope);
  return [id, payload, createHmac('sha256', scoped).update([protocol,id,payload].join(':')).digest()];
}

describe('T007 review protection storage', () => {
  const fixture = registerCaregiverReviewCompleteFixture();

  it('restricts direct access and private trigger functions, including unauthenticated calls', async () => {
    const { rows } = await fixture.admin.query(`SELECT relrowsecurity,relforcerowsecurity,
      has_table_privilege('xiaoshuyin_app',oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') AS direct
      FROM pg_class WHERE oid='app.review_protection_bindings'::regclass`);
    expect(rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true, direct: false }]);
    const functions = await fixture.admin.query(`SELECT proname,has_function_privilege('xiaoshuyin_app',oid,'EXECUTE') AS allowed,
      EXISTS(SELECT FROM aclexplode(proacl) WHERE grantee=0 AND privilege_type='EXECUTE') AS exposed
      FROM pg_proc WHERE pronamespace='app'::regnamespace AND proname=ANY($1::text[]) ORDER BY proname`,
      [['check_maintenance_protection_bindings','guard_review_protection_record','reject_review_protection_change','review_protection_observations','review_protection_value_valid','settle_review_protection_binding','track_review_protection_insert']]);
    expect(functions.rows).toEqual(['check_maintenance_protection_bindings','guard_review_protection_record','reject_review_protection_change','review_protection_observations',
      'review_protection_value_valid','settle_review_protection_binding','track_review_protection_insert'].map(proname => ({
      proname, allowed: proname === 'review_protection_observations', exposed: false,
    })));
    await expect(fixture.pool.query('SELECT * FROM app.review_protection_bindings')).rejects.toMatchObject({ code: '42501' });
    await expect(fixture.pool.query('SELECT * FROM app.review_protection_superseded')).rejects.toMatchObject({ code: '42501' });
    await expect(fixture.pool.query('INSERT INTO app.review_protection_inserts VALUES(uuidv7())')).rejects.toMatchObject({ code: '42501' });
    await expect(fixture.pool.query(call, ['invalid','{}',Buffer.alloc(32)])).rejects.toMatchObject({ code: '42501' });
  });

  // These probes exercise the DB boundary directly. The family HTTP suite
  // independently verifies authorization and creation through the 003 writer.
  async function setup() {
    const f = await fixture.activeFixture(false,false,undefined,false,false,
      { guardian: true, conditions: ['合成保护条件甲','合成保护条件乙'] });
    const { familyId, caseId, childId } = f;
    const { accountId, personId } = f.manager;
    const scope = { accountId, personId, familyId, caseId };
    const context = { ...scope, purpose: 'FAMILY_MANAGEMENT' };
    const { review } = await fixture.open(f);
    const planVersionId = f.plan.id;
    const caseVersion = review.caseVersion;
    const { rows: [anchor] } = await fixture.admin.query(`SELECT case_overall_open_snapshot#>'{goal,goal}' AS goal,
      (SELECT session_epoch FROM accounts WHERE id=$2) AS epoch FROM reviews WHERE review_id=$1 AND version=1`, [review.id, accountId]);
    const target = { planVersionId, review: { id: review.id, version: 1 }, goal: anchor.goal,
      conditionIndex: 0, definitionRef: hashPayload('synthetic-definition') };
    const operation = 'RECORD_REVIEW_PROTECTION_OBSERVATION';
    const run = <T>(fn: (tx: PoolClient) => Promise<T>) => withRlsTransaction(fixture.pool,context,fn);

    async function insert(tx: PoolClient, sample: Sample = 'false', supersedesId?: string) {
      const { rows: [row] } = await tx.query(`INSERT INTO observations AS o
        (family_id,case_id,subject_person_id,source_kind,source_person_id,occurred_time_state,
          occurred_at,confirmation_status,observation_code,value_state,value_type,value_boolean,value_number,value_text,supersedes_id)
        VALUES($1,$2,$3,'GUARDIAN_OBSERVATION',$4,
          CASE WHEN $5 THEN 'KNOWN' ELSE 'UNKNOWN' END::evidence_time_state,
          CASE WHEN $5 THEN clock_timestamp()+interval '1 day' END,'SOURCE_CONFIRMED',
          'test_only.protection',$6,$7,$8,$9,$10,$11) RETURNING to_jsonb(o) AS observation`,
      [familyId,caseId,childId,personId,sample === 'future',sample === 'unknown' ? 'UNKNOWN' : 'KNOWN',
        ({ zero: 'NUMBER', unknown: null, text: 'TEXT', blank: 'TEXT', false: 'BOOLEAN', future: 'BOOLEAN' })[sample],
        sample === 'false' || sample === 'future' ? false : null, sample === 'zero' ? 0 : null,
        sample === 'blank' ? whitespace : sample === 'text' ? '  实际原文  ' : null, supersedesId ?? null]);
      return row.observation;
    }

    async function envelope(tx: PoolClient) {
      const { rows: [clock] } = await tx.query(`SELECT pg_current_xact_id()::text AS xid,clock_timestamp() AS issued`);
      return { ...context, protocol, transactionId: clock.xid, sessionEpoch: anchor.epoch,
        sessionExpiresAt: new Date(clock.issued.getTime()+60_000).toISOString(), expectedCaseVersion: caseVersion,
        planVersionId, issuedAt: clock.issued.toISOString(), expiresAt: new Date(clock.issued.getTime()+25_000).toISOString(),
        snapshot: null };
    }

    async function write(tx: PoolClient, mode: 'normal'|'wrong subject'|'missing audit'|'missing receipt'|'duplicate'|'stale transaction', oldId?: string, sample: Sample = 'false') {
      const observation = oldId ? (await tx.query(`UPDATE observations AS o SET conflict_group_id=NULL
        WHERE id=$1 RETURNING to_jsonb(o) AS observation`, [oldId])).rows[0].observation : await insert(tx,sample);
      const value = { state: observation.value_state, ...(observation.value_type && { type: observation.value_type }),
        ...(observation.value_boolean !== null && { valueBoolean: observation.value_boolean }),
        ...(observation.value_text !== null && { valueText: observation.value_text }),
        ...(observation.value_number !== null && { valueNumber: observation.value_number }) };
      const body = { operation, ...target, occurredTimeState: observation.occurred_time_state,
        occurredAt: observation.occurred_at, value };
      const request = { familyId, caseId, expectedCaseVersion: caseVersion, command: { action: command, body } };
      const requestHash = hashPayload(request);
      const id = observation.id;
      const binding = { ...scope, ...target, observationId: id, observation, caseVersion, requestHash,
        definitionId: 'test_only', definitionVersion: 1, policyKey: 'TEST_ONLY_T007_REVIEW_RULE', policyVersion: 1,
        subjectPersonId: mode === 'wrong subject' ? personId : childId };
      const key = randomUUID();
      const params = signed({ ...await envelope(tx), operation: 'BIND', binding, observationIds: [],
        requestCanonical: canonicalJson(request), requestHash, resultId: id, idempotencyKeyHash: hashPayload(key),
        ...(mode === 'stale transaction' && { transactionId: '0' }) });
      const response = await tx.query(call,params);
      expect(response.rows[0].result).toEqual(binding);
      if (mode === 'duplicate') await tx.query(call,params);
      const receipt = { operation, ...target, caseId, caseVersion, sourceRef: { type: 'OBSERVATION', id },
        recordedAt: new Date(observation.recorded_at).toISOString() };
      if (mode !== 'missing receipt') await tx.query(`INSERT INTO idempotency_keys
        (actor_account_id,command_type,idempotency_key,request_hash,response_status,response_body)
        VALUES($1,$2,$3,$4,200,$5)`, [accountId,command,key,requestHash,receipt]);
      if (mode !== 'missing audit') await tx.query(`INSERT INTO business_audit_events
        (actor_account_id,family_id,event_type,resource_type,resource_id,metadata) VALUES($1,$2,$3,'CASE',$4,$5)`,
      [accountId,familyId,event,caseId,{ reviewId: review.id, reviewVersion: 1, planVersionId, caseVersion,
        conditionIndex: 0, observationId: id }]);
      return binding;
    }

    async function read(operation: 'LIST'|'RESOLVE', observationIds: string[]) {
      return run(async tx => {
        const query = { familyId,caseId,expectedCaseVersion: caseVersion,planVersionId,operation,observationIds };
        const params = signed({ ...await envelope(tx), operation, observationIds, binding: null, resultId: randomUUID(),
          requestCanonical: canonicalJson(query), requestHash: hashPayload(query), idempotencyKeyHash: hashPayload(null) });
        return (await tx.query(call,params)).rows[0].result;
      });
    }
    async function effects() {
      return (await fixture.admin.query(`SELECT
        (SELECT count(*)::int FROM observations WHERE case_id=$1) AS evidence,
        (SELECT count(*)::int FROM app.review_protection_bindings WHERE case_id=$1) AS bindings,
        (SELECT count(*)::int FROM idempotency_keys WHERE actor_account_id=$2 AND command_type=$3) AS receipts,
        (SELECT count(*)::int FROM business_audit_events WHERE resource_id=$1 AND event_type=$4) AS audits`,
      [caseId,accountId,command,event])).rows[0];
    }
    return { run, insert, write, read, effects, caseId, reviewId: review.id, goal: anchor.goal };
  }

  it.each(['future','blank'] as const)('rejects %s content even when the signed body matches the 003 row', async sample => {
    const f = await setup();
    const before = await f.effects();
    await expect(f.run(tx => f.write(tx,'normal',undefined,sample))).rejects.toThrow('REVIEW_PROTECTION_BINDING_INVALID');
    expect(await f.effects()).toEqual(before);
  });

  it('preserves false, zero, nonblank text and explicit unknowns without fabricating a time', async () => {
    const f = await setup();
    for (const sample of ['false','zero','text','unknown'] as const) {
      const bound = await f.run(tx => f.write(tx,'normal',undefined,sample));
      expect(bound.observation).toMatchObject({ occurred_at: null, occurred_time_state: 'UNKNOWN',
        ...({ false: { value_boolean: false }, zero: { value_number: 0 }, text: { value_text: '  实际原文  ' },
          unknown: { value_state: 'UNKNOWN', value_type: null } })[sample] });
      expect(await f.read('RESOLVE',[bound.observationId])).toEqual([bound]);
    }
  });

  it('never revives a superseded selection when its successor becomes invisible under RLS', async () => {
    const f = await setup();
    const bound = await f.run(tx => f.write(tx,'normal'));
    const keeper = await f.run(tx => f.write(tx,'normal'));
    const newer = await f.run(tx => f.insert(tx,'unknown',bound.observationId));
    const before = await f.effects();
    for (const hidden of [false,true]) {
      if (hidden) {
        const stopped = await fixture.admin.query('UPDATE observations SET rights_stopped=true WHERE id=$1', [newer.id]);
        expect(stopped.rowCount).toBe(1);
      }
      expect((await f.run(tx => tx.query('SELECT id FROM observations WHERE id=$1',[newer.id]))).rowCount).toBe(hidden ? 0 : 1);
      await expect(f.read('RESOLVE',[bound.observationId,keeper.observationId])).rejects.toMatchObject({ code: 'P4R04' });
      expect(await f.read('LIST',[])).toEqual([keeper]);
      expect(await f.read('RESOLVE',[keeper.observationId])).toEqual([keeper]);
      expect(await f.effects()).toEqual(before);
    }
  });

  it.each(['LIST','RESOLVE'] as const)('%s waits for the 003 successor FK and rechecks after commit', async operation => {
    const f = await setup();
    const bound = await f.run(tx => f.write(tx,'normal'));
    const { outcome } = await f.run(async writer => {
      await f.insert(writer,'unknown',bound.observationId);
      const { rows: [{ pid: writerPid }] } = await writer.query('SELECT pg_backend_pid() AS pid');
      const outcome = f.read(operation, operation === 'LIST' ? [] : [bound.observationId])
        .then(result => ({ result }), (error: unknown) => ({ error }));
      // Confirm actual lock contention before releasing the writer. A sleep
      // alone cannot establish which transaction observed the new evidence.
      await expect.poll(async () => {
        const { rows: [state] } = await fixture.admin.query(`SELECT EXISTS(SELECT FROM pg_stat_activity
          WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))) AS blocked`, [writerPid]);
        return state.blocked;
      }, { timeout: 5000 }).toBe(true);
      return { outcome };
    });
    if (operation === 'LIST') expect(await outcome).toEqual({ result: [] });
    else expect(await outcome).toMatchObject({ error: { code: 'P4R04' } });
  });

  it('rejects a re-touched historical row, mismatched subject, stale transaction and duplicate bind', async () => {
    const f = await setup();
    const old = await f.run(f.insert);
    const before = await f.effects();
    await expect(f.run(tx => f.write(tx,'normal',old.id))).rejects.toThrow('REVIEW_PROTECTION_INSERT_REQUIRED');
    await expect(f.run(tx => f.write(tx,'wrong subject'))).rejects.toThrow('REVIEW_PROTECTION_BINDING_INVALID');
    await expect(f.run(tx => f.write(tx,'stale transaction'))).rejects.toMatchObject({ code: '42501' });
    await expect(f.run(tx => f.write(tx,'duplicate'))).rejects.toMatchObject({ code: '23505' });
    expect(await f.effects()).toEqual(before);
    expect(await f.read('RESOLVE',[old.id])).toEqual([]);
  });

  it('requires both settlement records, rolls back all effects and resolves only authorized exact bindings', async () => {
    const f = await setup();
    const before = await f.effects();
    await expect(f.run(tx => f.write(tx,'missing audit'))).rejects.toThrow('REVIEW_ATOMIC_AUDIT_REQUIRED');
    expect(await f.effects()).toEqual(before);
    await expect(f.run(tx => f.write(tx,'missing receipt'))).rejects.toThrow('REVIEW_ATOMIC_RECEIPT_REQUIRED');
    expect(await f.effects()).toEqual(before);
    const bound = await f.run(tx => f.write(tx,'normal'));
    expect(await f.effects()).toEqual({ evidence: before.evidence+1, bindings: 1, receipts: 1, audits: 1 });
    expect(await f.read('LIST',[])).toEqual([bound]);
    expect(await f.read('RESOLVE',[randomUUID(),bound.observationId])).toEqual([bound]);
    await expect(f.run(tx => tx.query(`INSERT INTO business_audit_events
      (actor_account_id,family_id,event_type,resource_type,resource_id,metadata) VALUES($1,$2,$3,'CASE',$4,$5)`,
      [bound.accountId,bound.familyId,event,bound.caseId,{ observationId: bound.observationId }])))
      .rejects.toThrow('REVIEW_PROTECTION_AUTHORITY_REQUIRED');
    await expect(f.run(tx => tx.query(`INSERT INTO idempotency_keys
      (actor_account_id,command_type,idempotency_key,request_hash,response_status,response_body)
      VALUES($1,$2,$3,$4,200,$5)`,[bound.accountId,command,randomUUID(),bound.requestHash,
        { sourceRef: { type: 'OBSERVATION', id: bound.observationId } }])))
      .rejects.toThrow('REVIEW_PROTECTION_AUTHORITY_REQUIRED');
    const other = await setup();
    await expect(other.read('RESOLVE',[bound.observationId])).rejects.toMatchObject({ code: 'P4R04' });
    await expect(fixture.admin.query('DELETE FROM app.review_protection_bindings WHERE observation_id=$1',
      [bound.observationId])).rejects.toThrow('REVIEW_HISTORY_IMMUTABLE');
  });

  it('rejects substituted positions and mixed unbound coverage at the additional 101 settlement gate', async () => {
    const f = await setup();
    const bound = await f.run(tx => f.write(tx,'normal'));
    const ref = { type: 'OBSERVATION', id: bound.observationId };
    const other = { type: 'OBSERVATION', id: (await f.run(f.insert)).id };
    const before = await f.effects();
    // Exercise only the new deferred gate on a synthetic, never committed proof.
    for (const mode of ['substitute','mixed','future','blank','valid'] as const) {
      const ordered = mode === 'substitute' ? [other,ref] : mode === 'mixed' ? [ref,other] : [ref];
      const policyHash = hashPayload('test-only-policy');
      const decision = { bindingCanonical: canonicalJson({ snapshot: { goal: { goal: f.goal } },
        selectedProtections: ordered.map((observation, conditionIndex) => ({ observation, conditionIndex,
          definitionRef: bound.definitionRef, policyKey: bound.policyKey, policyVersion: bound.policyVersion, policyHash })),
        request: { sourceRefs: ordered.length === 1 ? [ref] : [other,ref] } }), result: {
        policy: { key: bound.policyKey, version: String(bound.policyVersion), contentHash: policyHash },
        protectionEvidence: ordered.map((observation,conditionIndex) => ({ conditionIndex,observation })),
        protectiveConditionObservations: ordered,
      } };
      const client = await fixture.admin.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT app.set_identity_context($1,'FAMILY_MANAGEMENT')", [bound.accountId]);
        await client.query("SELECT app.set_family_context($1,$2,'FAMILY_MANAGEMENT')", [bound.familyId,bound.personId]);
        // Rollback-only simulation of pre-repair rows: the new BIND cannot create these.
        if (mode === 'future' || mode === 'blank') {
          const change = mode === 'future' ? "occurred_time_state='KNOWN',occurred_at=clock_timestamp()+interval '1 day'"
            : "value_type='TEXT',value_boolean=NULL,value_text=$2";
          const edited = await client.query(`UPDATE observations SET ${change} WHERE id=$1`,
            mode === 'future' ? [ref.id] : [ref.id,whitespace]);
          expect(edited.rowCount).toBe(1);
        }
        const proof = await client.query(`INSERT INTO app.caregiver_case_review_proofs (
          transaction_id, account_id, person_id, session_epoch, session_expires_at, family_id, case_id,
          old_version, old_phase, new_phase, plan_version_id, plan_version, plan_content_hash, review_id,
          review_version, snapshot_digest, operation, request_hash, idempotency_key_hash, issued_at,
          expires_at, action, decision, key_id)
          SELECT pg_current_xact_id(), account_id, person_id, session_epoch, session_expires_at, family_id,
            case_id, old_version+1, 'REVIEW', 'MAINTENANCE', plan_version_id, plan_version, plan_content_hash,
            review_id, 2, snapshot_digest, 'CASE_ENTER_MAINTENANCE', request_hash, idempotency_key_hash,
            issued_at, expires_at, 'MAINTENANCE', $3, (SELECT key_id FROM app.caregiver_draft_commit_keys LIMIT 1)
          FROM app.caregiver_case_review_proofs WHERE case_id=$1 AND review_id=$2 AND operation='CASE_OPEN_REVIEW'`,
        [f.caseId,f.reviewId,decision]);
        expect(proof.rowCount).toBe(1);
        const gate = client.query('SET CONSTRAINTS app.maintenance_requires_protection_bindings IMMEDIATE');
        if (mode === 'valid') await gate;
        else await expect(gate).rejects.toThrow(mode === 'mixed'
          ? 'REVIEW_PROTECTION_MAPPING_INCOMPLETE' : 'REVIEW_PROTECTION_MAPPING_INVALID');
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    }
    expect(await f.effects()).toEqual(before);
  });
});
