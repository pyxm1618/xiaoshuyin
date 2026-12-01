// Slice 013 T1317 / V1 technical authority §12.3B.3 cross-version regression.
// Run against a disposable loopback PostgreSQL database named xsy_r05_resume,
// initialized with the standard roles, pgvector and repository migrations.
// In the candidate checkout, run this file with Bun twice:
//   prepare <checkout at LEGACY_HEAD> <private handoff file>
//   verify  <checkout under test>    <same handoff file>
// Both checkouts need bun install --frozen-lockfile. The handoff contains only
// synthetic fixtures and test session credentials. Keep it local.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const LEGACY_HEAD = 'f4be97589aa71e95ca780931e41fbbdce37eaa5c';
const [mode, checkout, handoff] = process.argv.slice(2);
assert.ok(mode === 'prepare' || mode === 'verify');
assert.ok(checkout && handoff);
const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, encoding: 'utf8' }).trim();
if (mode === 'prepare') assert.equal(head, LEGACY_HEAD);
else assert.notEqual(head, LEGACY_HEAD);
const dbUrl = (key: string) => {
  const url = new URL(process.env[key]!);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/xsy_r05_resume');
  assert.ok(url.port);
  return url.href;
};
for (const key of ['DATABASE_URL', 'MIGRATION_DATABASE_URL', 'TEST_ADMIN_DATABASE_URL']) dbUrl(key);
await import(join(checkout, 'tests/setup/env.ts'));
const { buildApp } = await import(join(checkout, 'apps/server/api/src/app.ts'));
const { withRlsTransaction } = await import(join(checkout, 'apps/server/api/src/db/tx.ts'));
const { insertDigitalUseAssessmentTarget, recordStatement } = await import(join(checkout, 'packages/domain/src/index.ts'));
const { auth, commandHeaders, createFamily, createMember, loginWithLabel } = await import(join(checkout, 'tests/setup/api.ts'));
const { createCase } = await import(join(checkout, 'tests/setup/participation.ts'));
const { default: pg } = await import(join(checkout, 'node_modules/pg/lib/index.js'));

type Fixture = {
  manager: { token: string; personId: string; accountId: string };
  familyId: string;
  caseId: string;
  caseVersion: number;
  targetPersonId: string;
};

const app = await buildApp();
await app.ready();
const admin = new pg.Pool({ connectionString: dbUrl('TEST_ADMIN_DATABASE_URL') });
const appDb = new pg.Pool({ connectionString: dbUrl('DATABASE_URL') });

async function provisionPolicies() {
  const db = new pg.Client({ connectionString: dbUrl('MIGRATION_DATABASE_URL') });
  await db.connect();
  try {
    for (const feature of ['DIGITAL_USE_ASSESSMENT_RUNTIME', 'DIGITAL_USE_FAMILY_ALLIANCE_RUNTIME']) {
      await db.query(
        "SELECT app.publish_compliance_feature_policy($1,'v1',NULL,1,'NOT_APPLICABLE','BASELINE','BASELINE','BASELINE','BASELINE',$2,$3,now() - interval '1 minute',$4)",
        [feature, 'Slice 13 isolated audit basis', 'evidence://r05-upgrade/' + feature, 'migration:r05-upgrade-' + feature]
      );
    }
  } finally {
    await db.end();
  }
}

function ok(response: any, status: number) {
  assert.equal(response.statusCode, status, 'response code=' + (response.json().code ?? '(none)'));
  return response.json();
}

async function fixture(label: string): Promise<Fixture> {
  const manager = await loginWithLabel(app, 'r05-upgrade-' + label);
  const familyId = ok(await createFamily(app, manager.token, 'r05-upgrade-' + label), 201).id;
  const targetPersonId = ok(await createMember(app, manager.token, familyId, 'r05-upgrade-child-' + label, {
    ageBand: 'MINOR_14_17', ageBandSource: 'OTHER_MEMBER_RELAY',
  }), 201).personId;
  const kase = ok(await createCase(app, manager.token, 'r05-upgrade-' + label), 201);
  const caseId = kase.id;
  const rls = { familyId, accountId: manager.accountId, personId: manager.personId, purpose: 'FAMILY_MANAGEMENT' };
  await withRlsTransaction(appDb, rls, (tx: any) =>
    insertDigitalUseAssessmentTarget(tx, caseId, familyId, targetPersonId, manager.personId)
  );
  const message = ok(await app.inject({
    method: 'POST',
    url: '/api/v1/cases/' + caseId + '/messages',
    headers: commandHeaders(manager.token, 'r05-upgrade-msg-' + label),
    payload: { content: 'Digital use is causing a current family problem.' },
  }), 201);

  // Use the repository's Slice 13 upstream test fixture boundary. A3000 and all
  // selection, definition, feasibility and progress writes use HTTP.
  const db = await admin.connect();
  try {
    await db.query('BEGIN');
    await db.query("UPDATE cases SET phase='GOALS' WHERE id=$1", [caseId]);
    await db.query(
      "INSERT INTO problem_formulations (family_id,case_id,version,status,primary_problem,key_factors,evidence_refs,unknowns,conflicts,scene_fit,alternative_explanations,reassessment_conditions,exit_conditions,user_response,confirmed_by_person_id,confirmed_at,dependency_refs,supersedes_version) VALUES ($1,$2,1,'CONFIRMED',$3::jsonb,'[]'::jsonb,$4::jsonb,'[]'::jsonb,'[]'::jsonb,'DIGITAL_USE','[]'::jsonb,'[]'::jsonb,'[]'::jsonb,$5::jsonb,$6,now(),'[]'::jsonb,NULL)",
      [familyId, caseId, JSON.stringify({ text: 'Current digital-use family problem' }),
        JSON.stringify([{ type: 'DIALOGUE_MESSAGE', id: message.id }]),
        JSON.stringify({ kind: 'CONFIRM', actorPersonId: manager.personId, respondedAt: new Date().toISOString() }), manager.personId]
    );
    for (const nodeCode of ['A1001', 'A2010']) {
      await db.query(
        "INSERT INTO scene_node_states (family_id,case_id,scene_package_version,node_code,source_node_code,status,branch_reason_codes,input_refs,output_refs,revision,completed_at) VALUES ($1,$2,'v1',$3,$3,'COMPLETED',ARRAY['SLICE13_FIXTURE'],'[]'::jsonb,'[]'::jsonb,1,now())",
        [familyId, caseId, nodeCode]
      );
    }
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }

  await withRlsTransaction(appDb, rls, async (tx: any) => {
    const context = { familyId, caseId, actorAccountId: manager.accountId, actorPersonId: manager.personId, purpose: 'FAMILY_MANAGEMENT' };
    for (const content of ['DUA:v1:01002.emotion:{"state":"KNOWN","selections":["A"]}','DUA:v1:01003.family_relationship:{"state":"KNOWN","selection":"A"}']) {
      await recordStatement(tx, context, {
        subjectPersonId: targetPersonId, sourceKind: 'OTHER_MEMBER_RELAY',
        sourcePersonId: manager.personId, occurredTimeState: 'UNKNOWN',
        confirmationStatus: 'UNCONFIRMED', content,
      });
    }
  });
  return { manager, familyId, caseId, caseVersion: kase.version, targetPersonId };
}

const read = (f: Fixture, nodeCode?: string) => app.inject({
  method: 'GET',
  url: '/api/v1/cases/' + f.caseId + '/scene' + (nodeCode ? '/nodes/' + nodeCode : ''),
  headers: auth(f.manager.token),
});
const er1 = (scene: any) => scene.targets.find((target: any) => target.targetCode === 'EMOTION_REGULATION_1');
const summarize = (scene: any) => ({
  er1: scene.nodes.filter((node: any) => /^A308[0-3]$/.test(node.nodeCode))
    .map((node: any) => [node.nodeCode, node.status, node.revision]),
  active: scene.activeNodes.map((node: any) => node.nodeCode).filter((code: string) => /^A308[0-3]$/.test(code)),
  reachable: scene.reachableNodes.map((node: any) => node.nodeCode).filter((code: string) => /^A308[0-3]$/.test(code)),
  hasFeasibility: er1(scene).feasibility !== null,
  hasTargetText: !!er1(scene).concreteTargetText,
});

const request = (f: Fixture, scene: any, nodeCode: string, response: any, key: string, targetBasis = {}) => ({
  method: 'POST' as const,
  url: '/api/v1/cases/' + f.caseId + '/scene/nodes/' + nodeCode + '/responses',
  headers: { ...auth(f.manager.token), 'idempotency-key': key },
  payload: {
    targetPersonId: f.targetPersonId,
    expectedCaseVersion: scene.caseVersion,
    expectedNodeRevision: scene.nodes.find((node: any) => node.nodeCode === nodeCode)?.revision ?? 0,
    expectedScenePackageVersion: 'v1',
    ...(nodeCode.startsWith('A308') ? {
      expectedSelectionRevision: er1(scene).selectionRevision,
      expectedTargetRevision: er1(scene).revision,
    } : {}),
    ...targetBasis,
    response,
  },
});

const unknown = { state: 'UNKNOWN' };
const er1Feasibility = {
  kind: 'FEASIBILITY',
  feasibility: {
    problemBehavior: {
      concreteBehavior: { state: 'KNOWN', text: 'Synthetic legacy feasibility observation' },
      need: unknown, motivationBenefit: unknown, abilityConditions: unknown, challengeResistance: unknown,
    },
    replacementBehavior: {
      concreteQuantified: { state: 'KNOWN', concreteTargetText: 'Parent listens before replying' },
      need: unknown, motivationBenefit: unknown, abilityPossibility: unknown, challengeResistance: unknown,
    },
  },
};
const er1Progress = {
  kind: 'PROGRESS',
  progress: {
    kind: 'EMOTION_REGULATION_1',
    listening: { state: 'KNOWN', count: 1 },
    affirmation: unknown, reducedEvaluation: unknown, selfRegulationJournal: unknown, selfCare: unknown,
    effectEvaluation: { intrinsicMotivation: unknown, selfEsteemConfidence: unknown, abilityPotential: unknown },
    modifyTarget: 'NO',
  },
};

async function prepare(label: string, defineTarget = true) {
  const f = await fixture(label);
  let scene = ok(await read(f), 200);
  scene = ok(await app.inject(request(f, scene, 'A3000', {
    kind: 'SELF_ASSESSMENT',
    answers: {
      emotionAttention: 'NO', negotiatedAgreement: 'NO', trustsAgreement: 'NO',
      familyCoordination: 'NO', parentEmotionFluctuation: 'NO', keepsPromises: 'NO',
    },
  }, 'r05-upgrade-start-' + label)), 200);
  scene = ok(await app.inject(request(f, scene, 'A3002', {
    kind: 'TARGET_SELECTION', confirmed: true, selectedTargets: ['EMOTION_REGULATION_1', 'SLEEP'],
  }, 'r05-upgrade-select-' + label, { expectedSelectionRevision: 0 })), 200);
  if (defineTarget) {
    scene = ok(await app.inject(request(f, scene, 'A3080', {
      kind: 'TARGET_DEFINITION', concreteTargetText: 'Parent listens before replying',
    }, 'r05-upgrade-target-' + label)), 200);
  }
  return { f, scene };
}

async function snapshot(f: Fixture) {
  const scopes = [
    ['scene_node_states', 'case_id', f.caseId], ['scene_artifacts', 'case_id', f.caseId],
    ['digital_use_target_items', 'case_id', f.caseId], ['case_events', 'case_id', f.caseId],
    ['business_audit_events', 'family_id', f.familyId],
    ['idempotency_keys', 'actor_account_id', f.manager.accountId], ['assertions', 'case_id', f.caseId],
  ];
  const rows: Record<string, string[]> = {};
  for (const [table, column, key] of scopes) {
    const result = await admin.query(
      'SELECT row_to_json(t)::text AS row FROM ' + table + ' t WHERE ' + column + '=$1 ORDER BY row_to_json(t)::text',
      [key]
    );
    rows[table] = result.rows.map((r: { row: string }) => r.row);
  }
  return rows;
}

function responseStatus(response: any) {
  return [response.statusCode, response.json().code ?? null];
}

function digest(rows: Awaited<ReturnType<typeof snapshot>>) {
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}

function assertStoredHistoryPreserved(
  before: Awaited<ReturnType<typeof snapshot>>,
  after: Awaited<ReturnType<typeof snapshot>>
) {
  for (const [table, rows] of Object.entries(before)) {
    if (table === 'digital_use_target_items') continue;
    const remaining = new Set(after[table]);
    for (const row of rows) assert.ok(remaining.has(row), table + ' lost or rewrote a historical row');
  }

  const previousTargets = before.digital_use_target_items!.map((row) => JSON.parse(row));
  const remainingTargets = new Map(after.digital_use_target_items!.map((entry) => {
    const row = JSON.parse(entry);
    return [row.id, row];
  }));
  for (const oldTarget of previousTargets) {
    const remaining = remainingTargets.get(oldTarget.id);
    assert.ok(remaining);
    if (oldTarget.target_code === 'EMOTION_REGULATION_1' && oldTarget.superseded_at === null) {
      assert.ok(remaining.superseded_at);
      assert.deepEqual({ ...remaining, superseded_at: null }, oldTarget);
    } else {
      assert.deepEqual(remaining, oldTarget);
    }
    remainingTargets.delete(oldTarget.id);
  }
  assert.equal(remainingTargets.size, 1);
  const [newTarget] = remainingTargets.values();
  assert.equal(newTarget.target_code, 'EMOTION_REGULATION_1');
  assert.equal(newTarget.superseded_at, null);
}

function assertLiveProjection(scene: any) {
  assert.ok(scene.activeNodes.some((node: any) => node.nodeCode === 'A3082'));
  assert.ok(scene.reachableNodes.some((node: any) => node.nodeCode === 'A3082'));
  for (const nodes of [scene.activeNodes, scene.reachableNodes]) {
    assert.ok(nodes.every((node: any) => node.nodeCode !== 'A3081'));
  }
  assert.notEqual(scene.currentNode?.nodeCode, 'A3081');
}

try {
  if (mode === 'prepare') {
    await provisionPolicies();
    const pending = await prepare('pending');
    const completed = await prepare('completed');
    const undefinedTarget = await prepare('undefined-target', false);
    const oldRequest = request(completed.f, completed.scene, 'A3081', er1Feasibility, 'r05-upgrade-real-legacy-feasibility');
    const oldResponse = ok(await app.inject(oldRequest), 200);
    const pendingBefore = summarize(pending.scene);
    const completedBefore = summarize(oldResponse);
    assert.ok(pendingBefore.active.includes('A3081'));
    assert.ok(!pendingBefore.reachable.includes('A3082') && !pendingBefore.hasFeasibility);
    assert.ok(completedBefore.hasFeasibility && completedBefore.reachable.includes('A3082'));
    const handoffCases = {
      pending: { fixture: pending.f, digest: digest(await snapshot(pending.f)) },
      completed: { fixture: completed.f, digest: digest(await snapshot(completed.f)), oldRequest, oldResponse },
      undefinedTarget: undefinedTarget.f,
    };
    console.log(JSON.stringify({ phase: mode, head, pendingBefore, completedBefore,
      historyDigests: [handoffCases.pending.digest, handoffCases.completed.digest] }));
    await writeFile(handoff, JSON.stringify(handoffCases), { mode: 0o600, flag: 'wx' });
  } else {
    const { pending, completed, undefinedTarget } = JSON.parse(await readFile(handoff, 'utf8'));
    const pendingScene = ok(await read(pending.fixture), 200);
    const completedScene = ok(await read(completed.fixture), 200);
    const pendingProgressView = await read(pending.fixture, 'A3082');
    const oldHistory = await read(completed.fixture, 'A3081');
    const oldReplay = await app.inject(completed.oldRequest);
    const newFeasibility = (entry: typeof pending, scene: any, key: string) =>
      request(entry.fixture, scene, 'A3081', er1Feasibility, key);
    const rejected = newFeasibility(pending, pendingScene, 'r05-upgrade-new-feasibility');
    const refusals = [
      await app.inject(rejected),
      await app.inject(rejected),
      await app.inject(newFeasibility(completed, completedScene, 'r05-upgrade-after-history')),
    ];
    const undefinedScene = ok(await read(undefinedTarget), 200);
    const earlyProgress = await app.inject(request(undefinedTarget, undefinedScene, 'A3082',
      er1Progress, 'r05-upgrade-too-early', { expectedNodeRevision: 1 }));

    const deniedHistory = await app.inject({
      method: 'GET', url: completed.oldRequest.url.replace('/responses', ''),
      headers: auth(pending.fixture.manager.token),
    });
    const deniedReplay = await app.inject({
      ...completed.oldRequest,
      headers: { ...completed.oldRequest.headers, ...auth(pending.fixture.manager.token) },
    });
    const wrongScope = await app.inject(request(pending.fixture, pendingScene, 'A3082',
      er1Progress, 'r05-upgrade-wrong-person', { targetPersonId: pending.fixture.manager.personId }));

    const progressRequest = (key: string) =>
      request(pending.fixture, pendingScene, 'A3082', er1Progress, key, { expectedNodeRevision: 1 });
    const stale = await app.inject({
      ...progressRequest('r05-upgrade-stale'),
      payload: { ...progressRequest('r05-upgrade-stale').payload, expectedNodeRevision: 2 },
    });
    const beforePending = await snapshot(pending.fixture);
    const beforeCompleted = await snapshot(completed.fixture);
    const pendingDigest = digest(beforePending);
    const completedDigest = digest(beforeCompleted);

    const competingRequests = [progressRequest('r05-upgrade-progress'), progressRequest('r05-upgrade-race')];
    const competing = await Promise.all(competingRequests.map((command) => app.inject(command)));
    const won = competing.findIndex((response) => response.statusCode === 200);
    const observation = {
      phase: mode, head, pending: summarize(pendingScene), completed: summarize(completedScene),
      pendingProgressView: responseStatus(pendingProgressView),
      history: responseStatus(oldHistory), historyReplay: responseStatus(oldReplay),
      originalReplaySameBody: Bun.deepEquals(oldReplay.json(), completed.oldResponse),
      refusals: refusals.map(responseStatus),
      earlyProgress: responseStatus(earlyProgress),
      deniedHistory: responseStatus(deniedHistory), deniedReplay: responseStatus(deniedReplay),
      wrongScope: responseStatus(wrongScope), stale: responseStatus(stale),
      historyDigests: [pendingDigest, completedDigest],
      concurrentProgress: competing.map(responseStatus),
    };
    console.log(JSON.stringify(observation));

    assertLiveProjection(pendingScene);
    assertLiveProjection(completedScene);
    assert.deepEqual(ok(pendingProgressView, 200).node,
      pendingScene.nodes.find((node: any) => node.nodeCode === 'A3082'));
    assert.equal(ok(oldHistory, 200).node.status, 'COMPLETED');
    assert.ok(observation.originalReplaySameBody);
    assert.ok(refusals.every((response) =>
      Bun.deepEquals(responseStatus(response), [409, 'FEASIBILITY_NOT_APPLICABLE'])));
    assert.equal(pendingDigest, pending.digest);
    assert.equal(completedDigest, completed.digest);
    assert.ok(undefinedScene.reachableNodes.every((node: any) => node.nodeCode !== 'A3082'));
    assert.deepEqual(responseStatus(earlyProgress), [409, 'SCENE_NODE_UNREACHABLE']);
    assert.equal(deniedHistory.statusCode, 404);
    assert.equal(deniedReplay.statusCode, 404);
    assert.deepEqual(responseStatus(wrongScope), [403, 'TARGET_SCOPE_INVALID']);
    assert.deepEqual(responseStatus(stale), [409, 'STALE_NODE_REVISION']);

    assert.ok(won >= 0);
    assert.deepEqual(responseStatus(competing[1 - won]), [409, 'STALE_NODE_REVISION']);
    const afterPending = ok(competing[won], 200);
    const replay = ok(await app.inject(competingRequests[won]), 200);
    assert.deepEqual(replay, afterPending);
    assert.deepEqual(er1(afterPending).feasibility, null);
    assert.equal(er1(afterPending).concreteTargetText, er1(pendingScene).concreteTargetText);
    const afterCompleted = ok(await app.inject(request(completed.fixture, completedScene, 'A3082',
      er1Progress, 'r05-upgrade-history-progress')), 200);
    assert.deepEqual(er1(afterCompleted).feasibility, er1(completedScene).feasibility);
    assert.equal(er1(afterCompleted).concreteTargetText, er1(completedScene).concreteTargetText);
    assert.deepEqual(ok(await app.inject(completed.oldRequest), 200), completed.oldResponse);
    for (const scene of [afterPending, afterCompleted]) {
      assert.equal(scene.nodes.filter((node: any) => node.nodeCode === 'A3082').length, 1);
      assert.equal(scene.nodes.find((node: any) => node.nodeCode === 'A3082').status, 'COMPLETED');
    }
    const pendingRows = await snapshot(pending.fixture);
    const completedRows = await snapshot(completed.fixture);
    // Progress legitimately updates its own node. Every other older node and
    // historical row must survive, with only the prior current target closed.
    beforeCompleted.scene_node_states = beforeCompleted.scene_node_states!
      .filter((row) => JSON.parse(row).node_code !== 'A3082');
    assertStoredHistoryPreserved(beforePending, pendingRows);
    assertStoredHistoryPreserved(beforeCompleted, completedRows);
    for (const row of pendingRows.digital_use_target_items!.map((entry) => JSON.parse(entry))) {
      if (row.target_code === 'EMOTION_REGULATION_1') assert.equal(row.feasibility_payload, null);
    }
    console.log(JSON.stringify({ phase: 'verified', head, replayIdentical: true, historicalRowsPreserved: true }));
  }
} finally {
  await Promise.all([app.close(), admin.end(), appDb.end()]);
}
