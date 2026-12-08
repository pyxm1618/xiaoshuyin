import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import pg from 'pg';
import { createGoalResponsibilityTestDatabase } from '../setup/goal-responsibility-database.js';

const READ_PROOF_PROTOCOL = 'xiaoshuyin.goal-current-read.proof.v1';

let closeDb: (() => Promise<void>) | undefined;
let adminPool: pg.Pool;
let appPool: pg.Pool;
let migratorPool: pg.Pool;
let isTearingDown = false;

beforeAll(async () => {
  closeDb = await createGoalResponsibilityTestDatabase();
  const ignoreTeardownAdminDrop = (err: Error & { code?: string }) => {
    if (isTearingDown && err?.code === '57P01') return;
    throw err;
  };
  adminPool = new pg.Pool({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] }).on('error', ignoreTeardownAdminDrop);
  appPool = new pg.Pool({ connectionString: process.env['DATABASE_URL'] }).on('error', ignoreTeardownAdminDrop);
  migratorPool = new pg.Pool({ connectionString: process.env['MIGRATION_DATABASE_URL'] }).on('error', ignoreTeardownAdminDrop);
});

afterAll(async () => {
  isTearingDown = true;
  await Promise.all([adminPool?.end(), appPool?.end(), migratorPool?.end()]);
  await closeDb?.();
});

function signProofEnvelope(
  protocol: string,
  keyId: string,
  secretHex: string,
  payload: string
): Buffer {
  const mac = createHmac('sha256', Buffer.from(secretHex, 'hex'));
  for (const field of [protocol, keyId, payload]) {
    const bytes = Buffer.from(field, 'utf8');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(bytes.length);
    mac.update(len).update(bytes);
  }
  return mac.digest();
}

async function seedGoalReadProofFixture() {
  const keyId = `goal_read_proof_${randomUUID()}`;
  const secret = randomBytes(32);
  const secretHex = secret.toString('hex');

  await migratorPool.query(
    'INSERT INTO app.goal_responsibility_commit_keys (key_id, secret_bytes) VALUES ($1, $2)',
    [keyId, secret]
  );

  // Manager account + person
  const { rows: [mgrAcc] } = await adminPool.query<{ id: string }>(
    `INSERT INTO accounts (wechat_openid, status, session_epoch)
     VALUES ('mgr-read-proof-' || uuidv7(), 'ACTIVE', 1) RETURNING id`
  );
  const { rows: [mgrPerson] } = await adminPool.query<{ id: string }>(
    `INSERT INTO persons (account_id, created_by_account_id)
     VALUES ($1, $1) RETURNING id`,
    [mgrAcc.id]
  );
  await adminPool.query(
    `INSERT INTO person_compliance_profiles (person_id, age_band, minor_mode, verified_source)
     VALUES ($1, 'ADULT', false, 'SELF_STATEMENT')`,
    [mgrPerson.id]
  );

  // Child account + person (14-17 minor mode)
  const { rows: [childAcc] } = await adminPool.query<{ id: string }>(
    `INSERT INTO accounts (wechat_openid, status, session_epoch)
     VALUES ('child-read-proof-' || uuidv7(), 'ACTIVE', 1) RETURNING id`
  );
  const { rows: [childPerson] } = await adminPool.query<{ id: string }>(
    `INSERT INTO persons (account_id, created_by_account_id)
     VALUES ($1, $2) RETURNING id`,
    [childAcc.id, mgrAcc.id]
  );
  await adminPool.query(
    `INSERT INTO person_compliance_profiles (person_id, age_band, minor_mode, verified_source)
     VALUES ($1, 'MINOR_14_17', true, 'OTHER_MEMBER_RELAY')`,
    [childPerson.id]
  );

  // Family + members + Case in GOALS (primary, OPEN, version 1)
  const { rows: [family] } = await adminPool.query<{ id: string }>(
    `INSERT INTO families (created_by_person_id) VALUES ($1) RETURNING id`,
    [mgrPerson.id]
  );
  await adminPool.query(
    `INSERT INTO family_members (family_id, person_id) VALUES ($1, $2), ($1, $3)`,
    [family.id, mgrPerson.id, childPerson.id]
  );
  const { rows: [kase] } = await adminPool.query<{ id: string }>(
    `INSERT INTO cases (family_id, created_by_person_id, status, phase, is_primary, version)
     VALUES ($1, $2, 'OPEN', 'GOALS', true, 2) RETURNING id`,
    [family.id, mgrPerson.id]
  );
  const { rows: [cp] } = await adminPool.query<{ id: string }>(
    `INSERT INTO case_participants (
       family_id, case_id, person_id, state, invite_token_hash, invite_expires_at, created_by_person_id, accepted_at
     ) VALUES ($1, $2, $3, 'ACTIVE', $5, now() + interval '1 day', $4, now()) RETURNING id`,
    [family.id, kase.id, childPerson.id, mgrPerson.id, randomBytes(32).toString('hex')]
  );

  // Base formulation (CONFIRMED, CURRENT)
  const { rows: [msg] } = await adminPool.query<{ id: string }>(
    `INSERT INTO dialogue_messages (family_id, case_id, source_person_id, actor_account_id, content)
     VALUES ($1, $2, $3, $4, 'Initial statement') RETURNING id`,
    [family.id, kase.id, mgrPerson.id, mgrAcc.id]
  );
  const basePfEvidence = [{ type: 'DIALOGUE_MESSAGE', id: msg.id }];
  const basePfDeps = [{ type: 'EVIDENCE', evidence: { type: 'DIALOGUE_MESSAGE', id: msg.id } }];
  const { rows: [pf] } = await adminPool.query<{ id: string }>(
    `INSERT INTO problem_formulations (
       family_id, case_id, version, status, review_state,
       primary_problem, key_factors, evidence_refs, unknowns, conflicts,
       scene_fit, alternative_explanations, reassessment_conditions, exit_conditions,
       confirmed_by_person_id, confirmed_at, dependency_refs
     ) VALUES (
       $1, $2, 1, 'CONFIRMED', 'CURRENT',
       $3::jsonb, $4::jsonb, $5::jsonb, '[]'::jsonb, '[]'::jsonb,
       'DIGITAL_USE', '[{"text":"Alt"}]'::jsonb, '[{"text":"Reassess"}]'::jsonb, '[{"text":"Exit"}]'::jsonb,
       $6, now(), $7::jsonb
     ) RETURNING id`,
    [
      family.id,
      kase.id,
      JSON.stringify({ statement: 'Sleep impact', evidenceRefs: basePfEvidence }),
      JSON.stringify([{ text: 'Evening use', evidenceRefs: basePfEvidence }]),
      JSON.stringify(basePfEvidence),
      mgrPerson.id,
      JSON.stringify(basePfDeps),
    ]
  );

  // Goal v1 (SUPERSEDED, UNCONFIRMED) + confirmed protected assertion + Goal v2 (ACTIVE, UNCONFIRMED, CURRENT)
  const sharedGoalId = randomUUID();
  const { rows: [goalV1] } = await adminPool.query<{ id: string }>(
    `INSERT INTO goals (
       goal_id, family_id, case_id, version, lifecycle_status, confirmation_state, review_state,
       problem_formulation_id, problem_formulation_version,
       baseline_refs, target_description, observation_method, observation_window,
       protective_conditions, parent_actions, review_point, dependency_refs,
       participant_responsibilities, saved_by_person_id
     ) VALUES (
       $1, $2, $3, 1, 'ACTIVE', 'UNCONFIRMED', 'CURRENT',
       $4, 1,
       $5::jsonb, 'Put phone outside bedroom', 'Evening check-in', '7 days',
       '["No punishment"]'::jsonb, '["Remind calmly"]'::jsonb, 'After 7 days', $6::jsonb,
       '[]'::jsonb, $7
     ) RETURNING id`,
    [
      sharedGoalId,
      family.id,
      kase.id,
      pf.id,
      JSON.stringify(basePfEvidence),
      JSON.stringify(basePfDeps),
      mgrPerson.id,
    ]
  );

  const assertionId = randomUUID();
  const actionText = 'Charge phone in living room at 21:30';
  const txChild = await migratorPool.connect();
  try {
    await txChild.query('BEGIN');
    await txChild.query(
      `INSERT INTO app.goal_responsibility_access
       VALUES ($1, pg_current_xact_id(), $2, 'WRITE', $3, $4, $5, $6)`,
      [0, assertionId, family.id, kase.id, cp.id, childPerson.id]
    );
    // Use actual pg_backend_pid() of txChild so RLS marker allows insert as migrator/bypass or app
    await txChild.query('ROLLBACK');
  } finally {
    txChild.release();
  }

  // Insert protected assertion under admin (BYPASSRLS) + audit record
  await adminPool.query(
    `INSERT INTO assertions (
       id, family_id, case_id, subject_person_id, source_kind, source_person_id,
       occurred_time_state, confirmation_status, kind, content,
       responsibility_basis_goal_row_id, responsibility_participation_id, responsibility_event
     ) VALUES (
       $1, $2, $3, $4, 'SELF_STATEMENT', $4,
       'UNKNOWN', 'SOURCE_CONFIRMED', 'STATEMENT', $5,
       $6, $7, 'CONFIRMED'
     )`,
    [assertionId, family.id, kase.id, childPerson.id, actionText, goalV1.id, cp.id]
  );

  await adminPool.query(
    `UPDATE goals SET lifecycle_status = 'SUPERSEDED', updated_at = now() WHERE id = $1`,
    [goalV1.id]
  );

  const v2Deps = [
    ...basePfDeps,
    { type: 'EVIDENCE', evidence: { type: 'ASSERTION', id: assertionId } },
  ];
  const v2Resps = [
    {
      personId: childPerson.id,
      responsibility: actionText,
      evidenceRefs: [{ type: 'ASSERTION', id: assertionId }],
    },
  ];
  const adminTx = await adminPool.connect();
  let goalV2: { id: string };
  try {
    await adminTx.query('BEGIN');
    await adminTx.query(`SELECT app.set_identity_context($1, 'FAMILY_MANAGEMENT')`, [mgrAcc.id]);
    await adminTx.query(`SELECT app.set_family_context($1, $2, 'FAMILY_MANAGEMENT')`, [
      family.id,
      mgrPerson.id,
    ]);
    const inserted = await adminTx.query<{ id: string }>(
      `INSERT INTO goals (
         goal_id, family_id, case_id, version, lifecycle_status, confirmation_state, review_state,
         problem_formulation_id, problem_formulation_version,
         baseline_refs, target_description, observation_method, observation_window,
         protective_conditions, parent_actions, review_point, dependency_refs,
         participant_responsibilities, saved_by_person_id, supersedes_version
       ) VALUES (
         $1, $2, $3, 2, 'ACTIVE', 'UNCONFIRMED', 'CURRENT',
         $4, 1,
         $5::jsonb, 'Put phone outside bedroom', 'Evening check-in', '7 days',
         '["No punishment"]'::jsonb, '["Remind calmly"]'::jsonb, 'After 7 days', $6::jsonb,
         $7::jsonb, $8, 1
       ) RETURNING id`,
      [
        sharedGoalId,
        family.id,
        kase.id,
        pf.id,
        JSON.stringify(basePfEvidence),
        JSON.stringify(v2Deps),
        JSON.stringify(v2Resps),
        mgrPerson.id,
      ]
    );
    goalV2 = inserted.rows[0]!;
    await adminTx.query('COMMIT');
  } catch (err) {
    await adminTx.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    adminTx.release();
  }

  return {
    keyId,
    secretHex,
    mgrAccId: mgrAcc.id,
    mgrPersonId: mgrPerson.id,
    childAccId: childAcc.id,
    childPersonId: childPerson.id,
    familyId: family.id,
    caseId: kase.id,
    caseVersion: 2,
    participationId: cp.id,
    pfId: pf.id,
    goalId: sharedGoalId,
    goalRowV1Id: goalV1.id,
    goalRowV2Id: goalV2.id,
    goalVersion: 2,
    assertionId,
    actionText,
  };
}

it('enforces private ACLs on 059/077 predicates and exposes only the finite proof bridge to xiaoshuyin_app', async () => {
  const { rows: [privs] } = await appPool.query<{
    legacy_priv: boolean;
    timed_priv: boolean;
    delta_timed_priv: boolean;
    bridge_priv: boolean;
  }>(
    `SELECT
       has_function_privilege('xiaoshuyin_app', 'app.goal_self_responsibility_valid(uuid,uuid,uuid,text)', 'EXECUTE') AS legacy_priv,
       has_function_privilege('xiaoshuyin_app', 'app.goal_self_responsibility_valid_at(uuid,uuid,uuid,text,timestamptz,boolean)', 'EXECUTE') AS timed_priv,
       has_function_privilege('xiaoshuyin_app', 'app.validate_goal_self_responsibility_delta_at(uuid,timestamptz,boolean)', 'EXECUTE') AS delta_timed_priv,
       has_function_privilege('xiaoshuyin_app', 'app.verify_goal_current_read_protected_proof(text,text,bytea)', 'EXECUTE') AS bridge_priv`
  );
  expect(privs).toEqual({
    legacy_priv: false,
    timed_priv: false,
    delta_timed_priv: false,
    bridge_priv: true,
  });
});

it('verifies exact proof envelope, cleans up transient guards on pass/fail/NOWAIT conflict, and rejects forged/replayed/cross-scope inputs', async () => {
  const f = await seedGoalReadProofFixture();

  const runBridge = async (
    client: pg.PoolClient,
    overrides: Record<string, unknown> = {},
    opts: { protocol?: string; macBytes?: Buffer; purpose?: string; keyId?: string } = {}
  ) => {
    const purpose = opts.purpose ?? 'FAMILY_MANAGEMENT';
    await client.query(`SELECT app.set_identity_context($1, $2)`, [f.mgrAccId, purpose]);
    await client.query(`SELECT app.set_family_context($1, $2, $3)`, [
      f.familyId,
      f.mgrPersonId,
      purpose,
    ]);
    const {
      rows: [clk],
    } = await client.query<{ transaction_id: string; release_at: Date }>(
      'SELECT pg_current_xact_id()::text AS transaction_id, clock_timestamp() AS release_at'
    );
    const issuedAt = clk.release_at;
    const sessionExp = Math.floor(issuedAt.getTime() / 1000) + 600;
    const payloadObj: Record<string, unknown> = {
      protocol: opts.protocol ?? READ_PROOF_PROTOCOL,
      command: 'VERIFY_CURRENT_GOAL_READ_PROOF',
      accountId: f.mgrAccId,
      personId: f.mgrPersonId,
      sessionEpoch: 1,
      sessionExp,
      familyId: f.familyId,
      caseId: f.caseId,
      caseVersion: f.caseVersion,
      goalId: f.goalId,
      goalVersion: f.goalVersion,
      transactionId: clk.transaction_id,
      releaseAt: clk.release_at.toISOString(),
      issuedAt: issuedAt.toISOString(),
      expiresAt: new Date(issuedAt.getTime() + 15_000).toISOString(),
      ...overrides,
    };
    const payload = JSON.stringify(payloadObj);
    const mac =
      opts.macBytes ??
      signProofEnvelope(READ_PROOF_PROTOCOL, opts.keyId ?? f.keyId, f.secretHex, payload);
    const { rows } = await client.query<{ ok: boolean }>(
      'SELECT app.verify_goal_current_read_protected_proof($1::text, $2::text, $3::bytea) AS ok',
      [opts.keyId ?? f.keyId, payload, mac]
    );
    return rows[0]?.ok;
  };

  // Positive exact proof + zero guard residual
  const tx1 = await appPool.connect();
  try {
    await tx1.query('BEGIN');
    const ok = await runBridge(tx1);
    expect(ok).toBe(true);
    const { rows: [guardCount] } = await adminPool.query<{ cnt: string }>(
      'SELECT count(*)::text AS cnt FROM app.goal_responsibility_access'
    );
    expect(guardCount.cnt).toBe('0');
    await tx1.query('COMMIT');
  } finally {
    tx1.release();
  }

  // Reject tampered/cross-protocol/cross-xid/cross-version/wrong-purpose envelopes with 42501
  const negativePayloads: Array<{
    name: string;
    overrides?: Record<string, unknown>;
    opts?: { protocol?: string; macBytes?: Buffer; purpose?: string; keyId?: string };
  }> = [
    { name: 'wrong protocol tag', opts: { protocol: 'xiaoshuyin.goal-responsibility.commit.v1' } },
    { name: 'wrong purpose', opts: { purpose: 'PARTICIPATION' } },
    { name: 'bad MAC', opts: { macBytes: randomBytes(32) } },
    { name: 'unknown key', opts: { keyId: 'missing-key-id' } },
    { name: 'extra JSON property', overrides: { assertionId: f.assertionId } },
    { name: 'stale transactionId', overrides: { transactionId: '1' } },
    { name: 'wrong caseVersion', overrides: { caseVersion: f.caseVersion + 1 } },
    { name: 'wrong goalVersion', overrides: { goalVersion: 1 } },
    { name: 'wrong goalId', overrides: { goalId: randomUUID() } },
    {
      name: 'future releaseAt',
      overrides: { releaseAt: new Date(Date.now() + 60_000).toISOString() },
    },
    {
      name: 'stale releaseAt outside window',
      overrides: { releaseAt: new Date(Date.now() - 60_000).toISOString() },
    },
    {
      name: 'expired envelope',
      overrides: {
        issuedAt: new Date(Date.now() - 10_000).toISOString(),
        expiresAt: new Date(Date.now() - 1_000).toISOString(),
        releaseAt: new Date(Date.now() - 10_000).toISOString(),
      },
    },
  ];

  for (const item of negativePayloads) {
    const c = await appPool.connect();
    try {
      await c.query('BEGIN');
      await expect(runBridge(c, item.overrides, item.opts), item.name).rejects.toMatchObject({
        code: '42501',
      });
    } finally {
      await c.query('ROLLBACK').catch(() => {});
      c.release();
    }
  }

  // NOWAIT 55P03 on concurrent lock on child account (Account -> Family direction safety) + guard = 0
  const lockHolder = await adminPool.connect();
  const reader = await appPool.connect();
  try {
    await lockHolder.query('BEGIN');
    await lockHolder.query('SELECT id FROM accounts WHERE id = $1 FOR UPDATE', [f.childAccId]);
    await reader.query('BEGIN');
    await expect(runBridge(reader)).rejects.toMatchObject({ code: '55P03' });
    await reader.query('ROLLBACK');
    const { rows: [guardCount] } = await adminPool.query<{ cnt: string }>(
      'SELECT count(*)::text AS cnt FROM app.goal_responsibility_access'
    );
    expect(guardCount.cnt).toBe('0');
  } finally {
    await lockHolder.query('ROLLBACK').catch(() => {});
    lockHolder.release();
    reader.release();
  }

  // Negative source state: participation withdrawal returns false cleanly + guard = 0
  await adminPool.query(
    `UPDATE case_participants SET state = 'WITHDRAWN', withdrawn_at = clock_timestamp() WHERE id = $1`,
    [f.participationId]
  );
  const txWithdrawn = await appPool.connect();
  try {
    await txWithdrawn.query('BEGIN');
    const ok = await runBridge(txWithdrawn);
    expect(ok).toBe(false);
    const { rows: [guardCount] } = await adminPool.query<{ cnt: string }>(
      'SELECT count(*)::text AS cnt FROM app.goal_responsibility_access'
    );
    expect(guardCount.cnt).toBe('0');
    await txWithdrawn.query('COMMIT');
  } finally {
    txWithdrawn.release();
  }

  // Restore participation and test eval_at / valid_until boundary on the private timed helper
  await adminPool.query(
    `UPDATE case_participants SET state = 'ACTIVE', withdrawn_at = NULL WHERE id = $1`,
    [f.participationId]
  );
  const boundaryGoalId = randomUUID();
  const boundaryAction = 'Boundary time check responsibility';
  const boundaryTx = await adminPool.connect();
  try {
    await boundaryTx.query('BEGIN');
    await boundaryTx.query(`SELECT app.set_identity_context($1, 'FAMILY_MANAGEMENT')`, [f.mgrAccId]);
    await boundaryTx.query(`SELECT app.set_family_context($1, $2, 'FAMILY_MANAGEMENT')`, [
      f.familyId,
      f.mgrPersonId,
    ]);
    await boundaryTx.query(`UPDATE goals SET lifecycle_status = 'SUPERSEDED' WHERE id = $1`, [f.goalRowV2Id]);
    const { rows: [prev] } = await boundaryTx.query<{ baseline_refs: unknown; dependency_refs: unknown }>(
      `SELECT baseline_refs, dependency_refs FROM goals WHERE id = $1`,
      [f.goalRowV1Id]
    );
    const { rows: [bV1] } = await boundaryTx.query<{ id: string }>(
      `INSERT INTO goals (
         goal_id, family_id, case_id, version, lifecycle_status, confirmation_state, review_state,
         problem_formulation_id, problem_formulation_version,
         baseline_refs, target_description, observation_method, observation_window,
         protective_conditions, parent_actions, review_point, dependency_refs,
         participant_responsibilities, saved_by_person_id
       ) SELECT
         $2, family_id, case_id, 1, 'ACTIVE', 'UNCONFIRMED', 'CURRENT',
         problem_formulation_id, problem_formulation_version,
         baseline_refs, target_description, observation_method, observation_window,
         protective_conditions, parent_actions, review_point,
         $3::jsonb, '[]'::jsonb, saved_by_person_id
       FROM goals WHERE id = $1 RETURNING id`,
      [f.goalRowV1Id, boundaryGoalId, JSON.stringify(prev.dependency_refs)]
    );
    const boundaryAssertionId = randomUUID();
    await boundaryTx.query(
      `INSERT INTO assertions (
         id, family_id, case_id, subject_person_id, source_kind, source_person_id,
         occurred_time_state, valid_from, valid_until, confirmation_status, kind, content,
         responsibility_basis_goal_row_id, responsibility_participation_id, responsibility_event
       ) VALUES (
         $1, $2, $3, $4, 'SELF_STATEMENT', $4,
         'UNKNOWN', '2026-12-01T00:00:00Z', '2027-06-01T00:00:00Z', 'SOURCE_CONFIRMED', 'STATEMENT', $5,
         $6, $7, 'CONFIRMED'
       )`,
      [
        boundaryAssertionId,
        f.familyId,
        f.caseId,
        f.childPersonId,
        boundaryAction,
        bV1.id,
        f.participationId,
      ]
    );
    await boundaryTx.query(`UPDATE goals SET lifecycle_status = 'SUPERSEDED' WHERE id = $1`, [bV1.id]);
    const bV2Deps = [
      ...(prev.dependency_refs as unknown[]),
      { type: 'EVIDENCE', evidence: { type: 'ASSERTION', id: boundaryAssertionId } },
    ];
    const bV2Resps = [
      {
        personId: f.childPersonId,
        responsibility: boundaryAction,
        evidenceRefs: [{ type: 'ASSERTION', id: boundaryAssertionId }],
      },
    ];
    const { rows: [bV2] } = await boundaryTx.query<{ id: string }>(
      `INSERT INTO goals (
         goal_id, family_id, case_id, version, lifecycle_status, confirmation_state, review_state,
         problem_formulation_id, problem_formulation_version,
         baseline_refs, target_description, observation_method, observation_window,
         protective_conditions, parent_actions, review_point, dependency_refs,
         participant_responsibilities, saved_by_person_id, supersedes_version
       ) SELECT
         $2, family_id, case_id, 2, 'ACTIVE', 'UNCONFIRMED', 'CURRENT',
         problem_formulation_id, problem_formulation_version,
         baseline_refs, target_description, observation_method, observation_window,
         protective_conditions, parent_actions, review_point,
         $3::jsonb, $4::jsonb, saved_by_person_id, 1
       FROM goals WHERE id = $1 RETURNING id`,
      [f.goalRowV1Id, boundaryGoalId, JSON.stringify(bV2Deps), JSON.stringify(bV2Resps)]
    );
    const { rows: [beforeExp] } = await boundaryTx.query<{ ok: boolean }>(
      `SELECT app.goal_self_responsibility_valid_at($1, $2, $3, $4, '2027-05-31T23:59:59.999Z'::timestamptz, true) AS ok`,
      [bV2.id, boundaryAssertionId, f.childPersonId, boundaryAction]
    );
    const { rows: [atExp] } = await boundaryTx.query<{ ok: boolean }>(
      `SELECT app.goal_self_responsibility_valid_at($1, $2, $3, $4, '2027-06-01T00:00:00.000Z'::timestamptz, true) AS ok`,
      [bV2.id, boundaryAssertionId, f.childPersonId, boundaryAction]
    );
    const { rows: [beforeValidFrom] } = await boundaryTx.query<{ ok: boolean }>(
      `SELECT app.goal_self_responsibility_valid_at($1, $2, $3, $4, '2026-11-30T23:59:59.999Z'::timestamptz, true) AS ok`,
      [bV2.id, boundaryAssertionId, f.childPersonId, boundaryAction]
    );
    expect(beforeExp.ok).toBe(true);
    expect(atExp.ok).toBe(false);
    expect(beforeValidFrom.ok).toBe(false);
    await boundaryTx.query('ROLLBACK');
  } finally {
    boundaryTx.release();
  }
});

it('rejects retracted protected assertions, conflicted protected assertions, and recovers 42501 via SAVEPOINT without rolling back COMMIT', async () => {
  const f = await seedGoalReadProofFixture();

  const buildEnvelope = async (client: pg.PoolClient, keyIdOverride?: string) => {
    await client.query(`SELECT app.set_identity_context($1, 'FAMILY_MANAGEMENT')`, [f.mgrAccId]);
    await client.query(`SELECT app.set_family_context($1, $2, 'FAMILY_MANAGEMENT')`, [
      f.familyId,
      f.mgrPersonId,
    ]);
    const {
      rows: [clk],
    } = await client.query<{ transaction_id: string; release_at: Date }>(
      'SELECT pg_current_xact_id()::text AS transaction_id, clock_timestamp() AS release_at'
    );
    const issuedAt = clk.release_at;
    const keyId = keyIdOverride ?? f.keyId;
    const payload = JSON.stringify({
      protocol: READ_PROOF_PROTOCOL,
      command: 'VERIFY_CURRENT_GOAL_READ_PROOF',
      accountId: f.mgrAccId,
      personId: f.mgrPersonId,
      sessionEpoch: 1,
      sessionExp: Math.floor(issuedAt.getTime() / 1000) + 600,
      familyId: f.familyId,
      caseId: f.caseId,
      caseVersion: f.caseVersion,
      goalId: f.goalId,
      goalVersion: f.goalVersion,
      transactionId: clk.transaction_id,
      releaseAt: clk.release_at.toISOString(),
      issuedAt: issuedAt.toISOString(),
      expiresAt: new Date(issuedAt.getTime() + 15_000).toISOString(),
    });
    const mac = signProofEnvelope(READ_PROOF_PROTOCOL, keyId, f.secretHex, payload);
    return client.query<{ ok: boolean }>(
      'SELECT app.verify_goal_current_read_protected_proof($1::text, $2::text, $3::bytea) AS ok',
      [keyId, payload, mac]
    );
  };

  // 1. SAVEPOINT recovers cleanly from DB-level 42501 so outer COMMIT actually commits (command === 'COMMIT')
  const spClient = await appPool.connect();
  try {
    await spClient.query('BEGIN');
    await spClient.query('SAVEPOINT proof_check');
    await expect(buildEnvelope(spClient, 'missing-db-key-id')).rejects.toMatchObject({ code: '42501' });
    await spClient.query('ROLLBACK TO SAVEPOINT proof_check');
    await spClient.query('RELEASE SAVEPOINT proof_check');
    const commitRes = await spClient.query('COMMIT');
    expect(commitRes.command).toBe('COMMIT');
    const { rows: [guardCount] } = await adminPool.query<{ cnt: string }>(
      'SELECT count(*)::text AS cnt FROM app.goal_responsibility_access'
    );
    expect(guardCount.cnt).toBe('0');
  } finally {
    await spClient.query('ROLLBACK').catch(() => {});
    spClient.release();
  }

  // 2. Non-empty conflict_group_id causes timed self-responsibility predicate to reject even a CONFIRMED/SOURCE_CONFIRMED statement (guard = 0)
  const conflictAssertionId = randomUUID();
  const conflictGroupId = randomUUID();
  const conflictTx = await adminPool.connect();
  try {
    await conflictTx.query('BEGIN');
    await conflictTx.query(`SELECT app.set_identity_context($1, 'FAMILY_MANAGEMENT')`, [f.mgrAccId]);
    await conflictTx.query(`SELECT app.set_family_context($1, $2, 'FAMILY_MANAGEMENT')`, [
      f.familyId,
      f.mgrPersonId,
    ]);
    await conflictTx.query(
      `INSERT INTO assertions (
         id, family_id, case_id, subject_person_id, source_kind, source_person_id,
         occurred_time_state, valid_from, valid_until, confirmation_status, kind, content,
         conflict_group_id
       ) VALUES (
         $1, $2, $3, $4, 'SELF_STATEMENT', $4,
         'UNKNOWN', NULL, NULL, 'SOURCE_CONFIRMED', 'STATEMENT', $5,
         $6
       )`,
      [
        conflictAssertionId,
        f.familyId,
        f.caseId,
        f.childPersonId,
        f.actionText,
        conflictGroupId,
      ]
    );
    const { rows: [conflictCheck] } = await conflictTx.query<{ ok: boolean }>(
      `SELECT app.goal_self_responsibility_valid_at($1, $2, $3, $4, clock_timestamp(), true) AS ok`,
      [f.goalRowV2Id, conflictAssertionId, f.childPersonId, f.actionText]
    );
    expect(conflictCheck.ok).toBe(false);
    await conflictTx.query('ROLLBACK');
  } finally {
    conflictTx.release();
  }

  // 3. Superseding the protected assertion with a RETRACTED successor causes bridge to return false
  const f2 = await seedGoalReadProofFixture();
  const retractTx = await adminPool.connect();
  try {
    await retractTx.query('BEGIN');
    await retractTx.query(`SELECT app.set_identity_context($1, 'FAMILY_MANAGEMENT')`, [f2.mgrAccId]);
    await retractTx.query(`SELECT app.set_family_context($1, $2, 'FAMILY_MANAGEMENT')`, [
      f2.familyId,
      f2.mgrPersonId,
    ]);
    await retractTx.query(
      `INSERT INTO assertions (
         id, family_id, case_id, subject_person_id, source_kind, source_person_id,
         occurred_time_state, valid_from, valid_until, confirmation_status, kind, content,
         supersedes_id, responsibility_basis_goal_row_id, responsibility_participation_id, responsibility_event
       ) VALUES (
         $1, $2, $3, $4, 'SELF_STATEMENT', $4,
         'UNKNOWN', NULL, NULL, 'UNCONFIRMED', 'STATEMENT', $5,
         $6, $7, $8, 'RETRACTED'
       )`,
      [
        randomUUID(),
        f2.familyId,
        f2.caseId,
        f2.childPersonId,
        f2.actionText,
        f2.assertionId,
        f2.goalRowV1Id,
        f2.participationId,
      ]
    );
    await retractTx.query('COMMIT');
  } catch (err) {
    await retractTx.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    retractTx.release();
  }

  f.keyId = f2.keyId;
  f.secretHex = f2.secretHex;
  f.mgrAccId = f2.mgrAccId;
  f.mgrPersonId = f2.mgrPersonId;
  f.familyId = f2.familyId;
  f.caseId = f2.caseId;
  f.caseVersion = f2.caseVersion;
  f.goalId = f2.goalId;
  f.goalVersion = f2.goalVersion;

  const retractReader = await appPool.connect();
  try {
    await retractReader.query('BEGIN');
    const res = await buildEnvelope(retractReader);
    expect(res.rows[0]?.ok).toBe(false);
    const { rows: [guardCount] } = await adminPool.query<{ cnt: string }>(
      'SELECT count(*)::text AS cnt FROM app.goal_responsibility_access'
    );
    expect(guardCount.cnt).toBe('0');
    await retractReader.query('COMMIT');
  } finally {
    retractReader.release();
  }

  // 4. Preflight lock command never returns true, writes 0 guard rows, raises 55P03 on account contention,
  // and holds FOR SHARE lock on protected assertion row within the transaction.
  const f3 = await seedGoalReadProofFixture();
  const runPreflight = async (client: pg.PoolClient) => {
    await client.query(`SELECT app.set_identity_context($1, 'FAMILY_MANAGEMENT')`, [f3.mgrAccId]);
    await client.query(`SELECT app.set_family_context($1, $2, 'FAMILY_MANAGEMENT')`, [
      f3.familyId,
      f3.mgrPersonId,
    ]);
    const { rows: [clk] } = await client.query<{ transaction_id: string; release_at: Date }>(
      'SELECT pg_current_xact_id()::text AS transaction_id, clock_timestamp() AS release_at'
    );
    const payload = JSON.stringify({
      protocol: READ_PROOF_PROTOCOL,
      command: 'PREFLIGHT_CURRENT_GOAL_READ_PROOF_LOCKS',
      accountId: f3.mgrAccId,
      personId: f3.mgrPersonId,
      sessionEpoch: 1,
      sessionExp: Math.floor(clk.release_at.getTime() / 1000) + 600,
      familyId: f3.familyId,
      caseId: f3.caseId,
      caseVersion: f3.caseVersion,
      goalId: f3.goalId,
      goalVersion: f3.goalVersion,
      transactionId: clk.transaction_id,
      releaseAt: clk.release_at.toISOString(),
      issuedAt: clk.release_at.toISOString(),
      expiresAt: new Date(clk.release_at.getTime() + 15_000).toISOString(),
    });
    const mac = signProofEnvelope(READ_PROOF_PROTOCOL, f3.keyId, f3.secretHex, payload);
    return client.query<{ ok: boolean }>(
      'SELECT app.verify_goal_current_read_protected_proof($1::text, $2::text, $3::bytea) AS ok',
      [f3.keyId, payload, mac]
    );
  };

  const preflightReader = await appPool.connect();
  const lockObserver = await adminPool.connect();
  try {
    await preflightReader.query('BEGIN');
    const pfRes = await runPreflight(preflightReader);
    expect(pfRes.rows[0]?.ok).toBe(false);
    const { rows: [guardCount] } = await adminPool.query<{ cnt: string }>(
      'SELECT count(*)::text AS cnt FROM app.goal_responsibility_access'
    );
    expect(guardCount.cnt).toBe('0');

    // Concurrent exclusive lock NOWAIT against the protected assertion MUST fail 55P03 while preflightReader holds FOR SHARE
    await lockObserver.query('BEGIN');
    await expect(
      lockObserver.query('SELECT id FROM assertions WHERE id = $1 FOR UPDATE NOWAIT', [f3.assertionId])
    ).rejects.toMatchObject({ code: '55P03' });
    await lockObserver.query('ROLLBACK');
    await preflightReader.query('COMMIT');
  } finally {
    await preflightReader.query('ROLLBACK').catch(() => {});
    await lockObserver.query('ROLLBACK').catch(() => {});
    preflightReader.release();
    lockObserver.release();
  }
});
