import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../apps/server/api/src/app.js';
import { auth, commandHeaders, createFamily, idemKey, loginWithLabel } from '../setup/api.js';
import { createAdminPool } from '../setup/db.js';
import { acceptInvite, addBoundAdultNonManagerToFamily, invite } from '../setup/participation.js';

describe('Dialogue run admission through the authenticated Case message route', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let database: ReturnType<typeof createAdminPool>;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    database = createAdminPool();
  });

  afterAll(async () => {
    await app?.close();
    await database?.end();
  });

  it('commits one input and one run across concurrent retries and recovers only actor-scoped status', async () => {
    const actor = await loginWithLabel(app, 'dialogue-run-owner');
    const family = await createFamily(app, actor.token, 'dialogue-run');
    expect(family.statusCode).toBe(201);
    const createdCase = await app.inject({
      method: 'POST',
      url: '/api/v1/cases',
      headers: commandHeaders(actor.token, 'dialogue-run-case'),
      payload: {},
    });
    expect(createdCase.statusCode).toBe(201);
    const { id: caseId } = createdCase.json();
    const otherActor = await addBoundAdultNonManagerToFamily(
      { app, admin: database, close: async () => app.close() },
      family.json().id,
      'dialogue-run-other-actor'
    );
    const invitation = await invite(app, actor.token, caseId, otherActor.personId, idemKey('dialogue-invite'));
    expect(invitation.statusCode).toBe(201);
    const accepted = await acceptInvite(app, otherActor.token, invitation.json().inviteToken, idemKey('dialogue-accept'));
    expect(accepted.statusCode).toBe(200);
    // Persist a non-default revision so a constant or a stale admission snapshot fails.
    const changedCase = await database.query(
      'UPDATE cases SET version = version + 1 WHERE id = $1 RETURNING version',
      [caseId]
    );
    expect(changedCase.rowCount).toBe(1);
    const admittedRevision = changedCase.rows[0].version;
    expect(admittedRevision).toBeGreaterThan(1);
    const headers = { ...auth(actor.token), 'idempotency-key': idemKey('dialogue-run') };
    const url = `/api/v1/cases/${caseId}/messages`;
    const content = '我还想说说孩子使用手机的事。';
    const post = (message: string) => app.inject({
      method: 'POST',
      url,
      headers,
      payload: { mode: 'DIALOGUE', content: message },
    });

    const duplicates = await Promise.all([post(content), post(content)]);
    expect(duplicates.map((response) => response.statusCode)).toEqual([201, 201]);
    const receipt = duplicates[0].json();
    expect(duplicates[1].json()).toEqual(receipt);
    expect(receipt).toEqual({
      persisted: true,
      message_id: expect.any(String),
      run_id: expect.any(String),
      state: 'FAILED',
      error_code: 'DIALOGUE_RUNTIME_UNAVAILABLE',
    });
    expect((await post('不同的输入')).statusCode).toBe(409);

    const input = await database.query(
      'SELECT id, content, actor_account_id FROM dialogue_messages WHERE case_id = $1',
      [caseId]
    );
    expect(input.rows).toEqual([{ id: receipt.message_id, content, actor_account_id: actor.accountId }]);

    const run = await database.query(
      `SELECT to_jsonb(ai_runs) AS run FROM ai_runs WHERE id = $1`,
      [receipt.run_id]
    );
    expect(run.rows).toHaveLength(1);
    expect(run.rows[0].run).toMatchObject({
      message_id: receipt.message_id,
      case_id: caseId,
      case_version: admittedRevision,
      actor_account_id: actor.accountId,
      actor_person_id: actor.personId,
      status: 'FAILED',
      error_code: 'DIALOGUE_RUNTIME_UNAVAILABLE',
      completed_at: expect.any(String),
    });
    expect(JSON.stringify(run.rows[0].run)).not.toContain(content);

    const statusUrl = `/api/v1/ai-runs/${receipt.run_id}`;
    expect(duplicates.map((response) => response.headers.location)).toEqual([statusUrl, statusUrl]);
    const immediate = await app.inject({ url: statusUrl, headers: auth(actor.token) });
    expect(immediate.statusCode).toBe(200);
    expect(immediate.json()).toEqual(receipt);
    await app.close();
    app = await buildApp();
    await app.ready();
    const status = await app.inject({ url: statusUrl, headers: auth(actor.token) });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toEqual(receipt);
    const replay = await post(content);
    expect(replay.statusCode).toBe(201);
    expect(replay.headers.location).toBe(statusUrl);
    expect(replay.json()).toEqual(receipt);

    const receiptUrl = `${url}/initial-statement-receipt`;
    const noStatement = await app.inject({ url: receiptUrl, headers });
    expect(noStatement.statusCode).toBe(200);
    expect(noStatement.json()).toEqual({ receipt: null });

    const postVariant = (requestHeaders: typeof headers, payload: object) =>
      app.inject({ method: 'POST', url, headers: requestHeaders, payload });
    const legacyVariants = [
      { content },
      {
        content,
        mode: 'INITIAL_PROBLEM_STATEMENT',
        expectedCaseVersion: admittedRevision,
        source: 'SELF_STATEMENT',
        submission: { kind: 'CASE_SCOPED' },
      },
    ];
    for (const payload of legacyVariants) {
      const conflict = await postVariant(headers, payload);
      expect(conflict.statusCode).toBe(409);
      expect(conflict.json().code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');

      const legacyHeaders: typeof headers = { ...auth(actor.token), 'idempotency-key': idemKey('dialogue-test-legacy') };
      const legacy = await postVariant(legacyHeaders, payload);
      expect(legacy.statusCode).toBe(201);
      expect(legacy.json()).toEqual({
        id: expect.any(String), caseId, recordedAt: expect.any(String),
      });
      const dialogueMismatch = await postVariant(legacyHeaders, { mode: 'DIALOGUE', content });
      expect(dialogueMismatch.statusCode).toBe(409);
      expect(dialogueMismatch.json().code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');
      const recovered = await app.inject({ url: receiptUrl, headers: legacyHeaders });
      expect(recovered.statusCode).toBe(200);
      expect(recovered.json()).toEqual({ receipt: 'mode' in payload ? legacy.json() : null });
    }

    const stranger = await loginWithLabel(app, 'dialogue-run-stranger');
    expect((await createFamily(app, stranger.token, 'dialogue-run-stranger')).statusCode).toBe(201);
    const denied = await app.inject({ url: statusUrl, headers: auth(stranger.token) });
    expect(denied.statusCode).toBe(404);
    const participantReply = await app.inject({
      method: 'POST',
      url: `/api/v1/participations/${invitation.json().participationId}/responses`,
      headers: commandHeaders(otherActor.token, 'dialogue-participant-reply'),
      payload: { content: '这是参与者的独立回复。' },
    });
    expect(participantReply.statusCode).toBe(201);
    expect(participantReply.json()).toMatchObject({ caseId, authorPersonId: otherActor.personId });
    const admittedRuns = await database.query('SELECT id FROM ai_runs WHERE case_id = $1', [caseId]);
    expect(admittedRuns.rows).toEqual([{ id: receipt.run_id }]);
    const otherActorRead = await app.inject({ url: statusUrl, headers: auth(otherActor.token) });
    expect(otherActorRead.statusCode).toBe(404);
    const otherActorReplay = await app.inject({
      method: 'POST',
      url,
      headers: { ...headers, ...auth(otherActor.token) },
      payload: { mode: 'DIALOGUE', content },
    });
    expect(otherActorReplay.statusCode).toBe(404);

    const familyId = family.json().id;
    // Change the fixture's current authority without invalidating either session.
    const moveFamilyAuthority = (personId: string) => database.query(
      'UPDATE families SET created_by_person_id = $1 WHERE id = $2', [personId, familyId]
    );
    expect((await moveFamilyAuthority(otherActor.personId)).rowCount).toBe(1);
    try {
      const caseRead = await app.inject({ url: `/api/v1/cases/${caseId}`, headers: auth(otherActor.token) });
      expect(caseRead.statusCode).toBe(200);
      expect((await app.inject({ url: statusUrl, headers: auth(otherActor.token) })).statusCode).toBe(404);
      const lostAccess = await app.inject({ url: statusUrl, headers: auth(actor.token) });
      expect(lostAccess.statusCode).toBe(404);
      expect((await post(content)).statusCode).toBe(404);
    } finally {
      await moveFamilyAuthority(actor.personId);
    }

    await database.query('UPDATE accounts SET session_epoch = session_epoch + 1 WHERE id = $1', [actor.accountId]);
    const revoked = await app.inject({ url: statusUrl, headers: auth(actor.token) });
    expect(revoked.statusCode).toBe(401);
    expect((await post(content)).statusCode).toBe(401);
  });

  it('rolls back message, audit, run and receipt if the receipt cannot commit', async () => {
    const actor = await loginWithLabel(app, 'dialogue-run-rollback');
    const family = await createFamily(app, actor.token, 'dialogue-run-rollback');
    expect(family.statusCode).toBe(201);
    const createdCase = await app.inject({
      method: 'POST',
      url: '/api/v1/cases',
      headers: commandHeaders(actor.token, 'dialogue-run-rollback'),
      payload: {},
    });
    expect(createdCase.statusCode).toBe(201);
    const { id: caseId } = createdCase.json();
    const { id: familyId } = family.json();
    const post = () => app.inject({
      method: 'POST',
      url: `/api/v1/cases/${caseId}/messages`,
      headers,
      payload: { mode: 'DIALOGUE', content: '数据库提交失败时保留重试入口。' },
    });
    const headers = commandHeaders(actor.token, 'dialogue-run-rollback-message');
    const counts = async () => (await database.query(
      `SELECT
         (SELECT count(*)::int FROM dialogue_messages WHERE case_id = $1) AS messages,
         (SELECT count(*)::int FROM ai_runs WHERE case_id = $1) AS runs,
         (SELECT count(*)::int FROM business_audit_events
           WHERE family_id = $2 AND event_type = 'MESSAGE_RECORDED') AS audits,
         (SELECT count(*)::int FROM idempotency_keys
           WHERE actor_account_id = $3 AND response_body ? 'run_id') AS receipts`,
      [caseId, familyId, actor.accountId]
    )).rows[0];

    const failureConstraint = `test_dialogue_receipt_failure_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`;
    if (!/^[0-9a-f-]{36}$/.test(actor.accountId)) throw new Error('Expected a fixture account UUID');
    await database.query(
      `ALTER TABLE idempotency_keys ADD CONSTRAINT ${failureConstraint}
       CHECK (actor_account_id <> '${actor.accountId}'::uuid OR NOT (response_body ? 'run_id'))`
    );
    try {
      expect((await post()).statusCode).toBe(500);
      expect(await counts()).toEqual({ messages: 0, runs: 0, audits: 0, receipts: 0 });
    } finally {
      await database.query(`ALTER TABLE idempotency_keys DROP CONSTRAINT ${failureConstraint}`);
    }

    const retry = await post();
    expect(retry.statusCode).toBe(201);
    expect(await counts()).toEqual({ messages: 1, runs: 1, audits: 1, receipts: 1 });
  });
});
