import pg from 'pg';

const admin = new pg.Pool({ connectionString: process.env.TEST_ADMIN_DATABASE_URL, max: 2 });
const app = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });

const uuid = () => crypto.randomUUID();

async function seedActor(label) {
  const account = await admin.query('INSERT INTO accounts (wechat_openid) VALUES ($1) RETURNING id', [`ce3-${label}-${uuid()}`]);
  const accountId = account.rows[0].id;
  const person = await admin.query('INSERT INTO persons (account_id, created_by_account_id) VALUES ($1,$1) RETURNING id', [accountId]);
  const personId = person.rows[0].id;
  const assignment = await admin.query(
    `INSERT INTO staff_assignments (account_id, person_id, capability, scope_type, granted_by_account_id, valid_from)
     VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1,clock_timestamp() - interval '1 minute') RETURNING id`,
    [accountId, personId]
  );
  return { accountId, personId, assignmentId: assignment.rows[0].id };
}

async function seedReleaseReadyVersion(creator) {
  const tag = uuid();
  const content = { body: `ce3-${tag}` };
  const contentHash = 'a'.repeat(64);
  const sourceSetHash = 'b'.repeat(64);
  const scope = {
    product: 'V1', sceneCode: 'DIGITAL_USE', scenePackageVersion: `ce3-scene-${tag}`,
    stages: ['ASSESSMENT'], ageBands: ['MINOR_14_17'], applicability: ['sleep-impact'],
    exclusions: [], riskLevels: ['LOW'], locale: 'zh-CN', interventionDefinitionRef: null,
  };
  const item = await admin.query(
    `INSERT INTO professional_knowledge_items (knowledge_key, created_by_account_id, created_by_person_id) VALUES ($1,$2,$3) RETURNING id`,
    [`ce3-${tag}`, creator.accountId, creator.personId]
  );
  const version = await admin.query(
    `INSERT INTO professional_knowledge_versions
       (knowledge_id, semantic_version, lifecycle_status, review_state, validity_state, content, content_hash, source_set_hash, scope_metadata, locale, created_by_account_id, created_by_person_id)
     VALUES ($1,'1.0.0','CANDIDATE','CURRENT','VALID',$2::jsonb,$3,$4,$5::jsonb,'zh-CN',$6,$7) RETURNING id, revision`,
    [item.rows[0].id, JSON.stringify(content), contentHash, sourceSetHash, JSON.stringify(scope), creator.accountId, creator.personId]
  );
  return { knowledgeId: item.rows[0].id, versionId: version.rows[0].id, revision: version.rows[0].revision, contentHash, sourceSetHash, scope };
}

function evidenceFor(knowledge, reviewer, proofRef) {
  const scope = {
    product: knowledge.scope.product,
    sceneCode: knowledge.scope.sceneCode,
    scenePackageVersion: knowledge.scope.scenePackageVersion,
    stages: knowledge.scope.stages,
    ageBands: knowledge.scope.ageBands,
    locale: knowledge.scope.locale,
  };
  return {
    approvalProofRef: proofRef,
    reviewerIdentity: `reviewer:${reviewer.personId}`,
    qualificationRef: `qualification:${reviewer.personId}`,
    reviewerAccountId: reviewer.accountId,
    reviewerPersonId: reviewer.personId,
    staffAssignmentRef: reviewer.assignmentId,
    contentHash: knowledge.contentHash,
    sourceSetHash: knowledge.sourceSetHash,
    semanticBindingHash: 'f'.repeat(64),
    approvalScope: scope,
    qualificationScope: scope,
    sceneBindingRef: {
      knowledgeId: knowledge.knowledgeId,
      semanticVersion: '1.0.0',
      contentHash: knowledge.contentHash,
      sourceSetHash: knowledge.sourceSetHash,
      sceneCode: knowledge.scope.sceneCode,
      scenePackageVersion: knowledge.scope.scenePackageVersion,
    },
    reviewedAt: '2026-11-01T00:00:00Z',
    effectiveFrom: '2026-11-01T00:00:00Z',
    effectiveTo: '2027-11-01T00:00:00Z',
    professionalContentPackageRef: null,
  };
}

async function directRelease(reviewer, knowledge, evidence) {
  const client = await app.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT app.set_identity_context($1,$2)', [reviewer.accountId, 'PROFESSIONAL_KNOWLEDGE_ADMIN']);
    await client.query('SELECT app.set_professional_review_context($1)', [reviewer.assignmentId]);
    await client.query('SELECT app.lock_professional_review_assignment_target($1,$2,$3)', [reviewer.assignmentId, reviewer.accountId, reviewer.personId]);
    const r = await client.query('SELECT app.commit_professional_knowledge_release($1,$2,$3,$4::jsonb) AS rev', [knowledge.versionId, knowledge.revision, '2026-11-01T00:00:00Z', JSON.stringify(evidence)]);
    await client.query('COMMIT');
    return { ok: true, revision: r.rows[0].rev };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    return { ok: false, code: error.code, message: error.message };
  } finally {
    client.release();
  }
}

async function main() {
  const creator = await seedActor('creator');
  const reviewer = await seedActor('reviewer');

  // (1) Fabricated approval proof — no external provider involved.
  const k1 = await seedReleaseReadyVersion(creator);
  const r1 = await directRelease(reviewer, k1, evidenceFor(k1, reviewer, `forged:${uuid()}`));
  const s1 = await admin.query('SELECT lifecycle_status, review_state, validity_state FROM professional_knowledge_versions WHERE id=$1', [k1.versionId]);
  const e1 = await admin.query('SELECT count(*)::int c FROM professional_knowledge_approval_evidence WHERE knowledge_version_id=$1', [k1.versionId]);
  console.log('CE3-1 fabricated release:', JSON.stringify({ result: r1, state: s1.rows[0], approvalEvidenceRows: e1.rows[0].c }));

  // (2) Semantic binding tamper — contentHash mismatch must be rejected.
  const k2 = await seedReleaseReadyVersion(creator);
  const bad = evidenceFor(k2, reviewer, `forged:${uuid()}`);
  bad.contentHash = '0'.repeat(64);
  const r2 = await directRelease(reviewer, k2, bad);
  const s2 = await admin.query('SELECT lifecycle_status FROM professional_knowledge_versions WHERE id=$1', [k2.versionId]);
  console.log('CE3-2 tampered binding:', JSON.stringify({ result: r2, state: s2.rows[0] }));

  // (3) Non-reviewer (no assignment) cannot call the primitive.
  const outsider = await seedActor('outsider');
  const k3 = await seedReleaseReadyVersion(creator);
  const r3 = await directRelease({ ...outsider, assignmentId: reviewer.assignmentId }, k3, evidenceFor(k3, outsider, `forged:${uuid()}`));
  const s3 = await admin.query('SELECT lifecycle_status FROM professional_knowledge_versions WHERE id=$1', [k3.versionId]);
  console.log('CE3-3 non-reviewer:', JSON.stringify({ result: r3, state: s3.rows[0] }));

  await admin.end();
  await app.end();
}

main().catch((e) => { console.error(e); process.exit(1); });
