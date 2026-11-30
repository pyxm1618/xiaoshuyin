/**
 * Slice 17 — Bounded post-merge remediation regression suite.
 *
 * Defect 1: the permissive audit policy must not let a legitimate reviewer forge
 *           formal REVIEW_RECORDED / RELEASED events or a third-party actor.
 * Defect 2: retire / edit / dependency-propagate must reject a caller-supplied
 *           personId that is not the authoritative account-bound person.
 * Defect 3: the self-review trigger must read the real business table even when
 *           the runtime session holds a same-named temporary table.
 */
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createAdminPool } from './setup/db.js';
import {
  assertIdentityContextMatches,
  withProfessionalKnowledgeAdminTransaction,
  withRlsTransaction,
} from '../apps/server/api/src/db/tx.js';
import {
  editKnowledgeCandidate,
  propagateKnowledgeDependencyImpact,
  recordKnowledgeReview,
  retireKnowledgeVersion,
} from '../apps/server/api/src/services/professional-knowledge.js';
import {
  hashProfessionalKnowledgeContent,
  hashProfessionalKnowledgeSourceSet,
  type ProfessionalKnowledgeScopeMetadata,
} from '../packages/domain/src/index.js';

const admin = createAdminPool();
const app = new pg.Pool({ connectionString: process.env['DATABASE_URL'], max: 5 });

afterAll(async () => {
  await app.end();
  await admin.end();
});

type Actor = { accountId: string; personId: string; assignmentId: string };

async function seedActor(label: string): Promise<Actor> {
  const tag = crypto.randomUUID();
  const account = await admin.query<{ id: string }>(
    'INSERT INTO accounts (wechat_openid) VALUES ($1) RETURNING id',
    [`s17-brem-${label}-${tag}`]
  );
  const accountId = account.rows[0]!.id;
  const person = await admin.query<{ id: string }>(
    `INSERT INTO persons (account_id, created_by_account_id) VALUES ($1,$1) RETURNING id`,
    [accountId]
  );
  const personId = person.rows[0]!.id;
  const assignment = await admin.query<{ id: string }>(
    `INSERT INTO staff_assignments
       (account_id, person_id, capability, scope_type, granted_by_account_id, valid_from)
     VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1,clock_timestamp() - interval '1 minute')
     RETURNING id`,
    [accountId, personId]
  );
  return { accountId, personId, assignmentId: assignment.rows[0]!.id };
}

type SeededVersion = {
  knowledgeId: string;
  versionId: string;
  revision: number;
  content: Record<string, unknown>;
  contentHash: string;
  sourceSetHash: string;
  scope: ProfessionalKnowledgeScopeMetadata;
};

async function seedVersion(
  creator: Actor,
  state: {
    lifecycle?: 'CANDIDATE' | 'PUBLISHED';
    review?: 'PENDING' | 'CURRENT';
    validity?: 'UNKNOWN' | 'VALID';
  } = {}
): Promise<SeededVersion> {
  const tag = crypto.randomUUID();
  const content = { body: `s17-brem-${tag}` };
  const sources = [{
    sourceRef: `s17-brem-source:${tag}`,
    sourceVersion: '1',
    sourceHash: 'a'.repeat(64),
    locator: null,
    metadata: {},
  }];
  const contentHash = hashProfessionalKnowledgeContent(content);
  const sourceSetHash = hashProfessionalKnowledgeSourceSet(sources);
  const scope: ProfessionalKnowledgeScopeMetadata = {
    product: 'V1',
    sceneCode: 'DIGITAL_USE',
    scenePackageVersion: `s17-brem-scene-${tag}`,
    stages: ['ASSESSMENT'],
    ageBands: ['MINOR_14_17'],
    applicability: ['sleep-impact'],
    exclusions: [],
    riskLevels: ['LOW'],
    locale: 'zh-CN',
    interventionDefinitionRef: null,
  };
  const item = await admin.query<{ id: string }>(
    `INSERT INTO professional_knowledge_items
       (knowledge_key, created_by_account_id, created_by_person_id)
     VALUES ($1,$2,$3) RETURNING id`,
    [`s17-brem-${tag}`, creator.accountId, creator.personId]
  );
  const knowledgeId = item.rows[0]!.id;
  const version = await admin.query<{ id: string; revision: number }>(
    `INSERT INTO professional_knowledge_versions
       (knowledge_id, semantic_version, lifecycle_status, review_state, validity_state,
        content, content_hash, source_set_hash, scope_metadata, locale,
        created_by_account_id, created_by_person_id)
     VALUES ($1,'1.0.0',$2,$3,$4,$5::jsonb,$6,$7,$8::jsonb,'zh-CN',$9,$10)
     RETURNING id, revision`,
    [
      knowledgeId,
      state.lifecycle ?? 'CANDIDATE',
      state.review ?? 'PENDING',
      state.validity ?? 'UNKNOWN',
      JSON.stringify(content),
      contentHash,
      sourceSetHash,
      JSON.stringify(scope),
      creator.accountId,
      creator.personId,
    ]
  );
  return {
    knowledgeId,
    versionId: version.rows[0]!.id,
    revision: version.rows[0]!.revision,
    content,
    contentHash,
    sourceSetHash,
    scope,
  };
}

async function versionSnapshot(versionId: string) {
  const { rows } = await admin.query(
    `SELECT lifecycle_status, review_state, validity_state, revision, content_hash
       FROM professional_knowledge_versions WHERE id = $1`,
    [versionId]
  );
  return rows[0];
}

async function auditCount(versionId: string): Promise<number> {
  const { rows } = await admin.query<{ c: number }>(
    `SELECT count(*)::int AS c FROM business_audit_events
      WHERE family_id IS NULL AND resource_type='PROFESSIONAL_KNOWLEDGE' AND resource_id=$1`,
    [versionId]
  );
  return rows[0]!.c;
}

async function idempotencyCount(accountId: string, key: string): Promise<number> {
  const { rows } = await admin.query<{ c: number }>(
    `SELECT count(*)::int AS c FROM idempotency_keys
      WHERE actor_account_id=$1 AND idempotency_key=$2`,
    [accountId, key]
  );
  return rows[0]!.c;
}

// ── Defect 1 — Audit event forgery ─────────────────────────────────────────

describe('Slice 17 bounded remediation — Defect 1 audit forging', () => {
  it('rejects a forged formal RELEASED event carrying a third-party actor', async () => {
    const reviewer = await seedActor('d1-release-forge');
    const creator = await seedActor('d1-release-creator');
    const thirdParty = await seedActor('d1-release-third');
    const knowledge = await seedVersion(creator);

    await expect(
      withProfessionalKnowledgeAdminTransaction(
        app,
        { accountId: reviewer.accountId, assignmentId: reviewer.assignmentId },
        async (tx) => {
          await tx.query(
            `INSERT INTO business_audit_events
               (family_id, actor_account_id, event_type, resource_type, resource_id, metadata)
             VALUES (NULL,$1,'PROFESSIONAL_KNOWLEDGE_RELEASED','PROFESSIONAL_KNOWLEDGE',$2,'{}'::jsonb)`,
            [thirdParty.accountId, knowledge.versionId]
          );
        }
      )
    ).rejects.toThrow();

    expect(await auditCount(knowledge.versionId)).toBe(0);
  });

  it('rejects a forged formal RELEASED event even when the actor matches the session', async () => {
    const reviewer = await seedActor('d1-release-selfactor');
    const creator = await seedActor('d1-release-selfcreator');
    const knowledge = await seedVersion(creator);

    await expect(
      withProfessionalKnowledgeAdminTransaction(
        app,
        { accountId: reviewer.accountId, assignmentId: reviewer.assignmentId },
        async (tx) => {
          await tx.query(
            `INSERT INTO business_audit_events
               (family_id, actor_account_id, event_type, resource_type, resource_id, metadata)
             VALUES (NULL,$1,'PROFESSIONAL_KNOWLEDGE_RELEASED','PROFESSIONAL_KNOWLEDGE',$2,'{}'::jsonb)`,
            [reviewer.accountId, knowledge.versionId]
          );
        }
      )
    ).rejects.toThrow();

    expect(await auditCount(knowledge.versionId)).toBe(0);
  });

  it('rejects a forged formal REVIEW_RECORDED event', async () => {
    const reviewer = await seedActor('d1-review-forge');
    const creator = await seedActor('d1-review-creator');
    const knowledge = await seedVersion(creator);

    await expect(
      withProfessionalKnowledgeAdminTransaction(
        app,
        { accountId: reviewer.accountId, assignmentId: reviewer.assignmentId },
        async (tx) => {
          await tx.query(
            `INSERT INTO business_audit_events
               (family_id, actor_account_id, event_type, resource_type, resource_id, metadata)
             VALUES (NULL,$1,'PROFESSIONAL_KNOWLEDGE_REVIEW_RECORDED','PROFESSIONAL_KNOWLEDGE',$2,'{}'::jsonb)`,
            [reviewer.accountId, knowledge.versionId]
          );
        }
      )
    ).rejects.toThrow();

    expect(await auditCount(knowledge.versionId)).toBe(0);
  });

  it('reserves formal success event names across every runtime audit insert policy', async () => {
    const { rows } = await admin.query(
      `SELECT permissive, roles::text[] AS roles, cmd, with_check
         FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = 'business_audit_events'
          AND policyname = 'audit_professional_knowledge_formal_source'`
    );

    expect(rows).toEqual([{
      permissive: 'RESTRICTIVE',
      roles: ['xiaoshuyin_app'],
      cmd: 'INSERT',
      with_check: expect.stringMatching(
        /event_type <> ALL .*'PROFESSIONAL_KNOWLEDGE_REVIEW_RECORDED'.*'PROFESSIONAL_KNOWLEDGE_RELEASED'/
      ),
    }]);
    expect(rows[0].with_check).not.toMatch(/family_id|resource_type/);
  });

  it('applies professional audit scope and actor checks across runtime insert policies', async () => {
    const { rows } = await admin.query(
      `SELECT permissive, roles::text[] AS roles, cmd, with_check
         FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = 'business_audit_events'
          AND policyname = 'audit_professional_knowledge_scope_integrity'`
    );

    expect(rows).toEqual([{
      permissive: 'RESTRICTIVE',
      roles: ['xiaoshuyin_app'],
      cmd: 'INSERT',
      with_check: expect.stringMatching(/family_id IS NULL.*actor_account_id = app_account_id/),
    }]);
  });

  it('keeps family audits writable and rejects professional resources in the family audit scope', async () => {
    const actor = await seedActor('family-audit');
    const { rows: [family] } = await admin.query<{ id: string }>(
      'INSERT INTO families (created_by_person_id) VALUES ($1) RETURNING id',
      [actor.personId]
    );
    await admin.query(
      'INSERT INTO family_members (family_id, person_id) VALUES ($1, $2)',
      [family!.id, actor.personId]
    );
    const context = {
      familyId: family!.id,
      accountId: actor.accountId,
      personId: actor.personId,
      purpose: 'PARTICIPATION',
    };
    const resourceId = crypto.randomUUID();
    const writeAudit = (eventType: string, resourceType: string) =>
      withRlsTransaction(app, context, (tx) => tx.query(
        `INSERT INTO business_audit_events
           (family_id, actor_account_id, event_type, resource_type, resource_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [context.familyId, context.accountId, eventType, resourceType, resourceId]
      ));

    await writeAudit('MEMBER_CREATED', 'PERSON');
    await expect(writeAudit('PROFESSIONAL_KNOWLEDGE_CANDIDATE_CREATED', 'PROFESSIONAL_KNOWLEDGE'))
      .rejects.toMatchObject({ code: '42501' });
    await expect(writeAudit('MEMBER_CREATED', 'PROFESSIONAL_KNOWLEDGE'))
      .rejects.toMatchObject({ code: '42501' });
    await expect(writeAudit('PROFESSIONAL_KNOWLEDGE_CANDIDATE_CREATED', 'PERSON'))
      .rejects.toMatchObject({ code: '42501' });

    const { rows } = await admin.query(
      'SELECT event_type FROM business_audit_events WHERE resource_id = $1',
      [resourceId]
    );
    expect(rows).toEqual([{ event_type: 'MEMBER_CREATED' }]);
  });

  it('still accepts every legitimate runtime success event with the exact actor', async () => {
    const reviewer = await seedActor('d1-legit');
    const creator = await seedActor('d1-legit-creator');
    const knowledge = await seedVersion(creator);

    await withProfessionalKnowledgeAdminTransaction(
      app,
      { accountId: reviewer.accountId, assignmentId: reviewer.assignmentId },
      async (tx) => {
        for (const eventType of [
          'PROFESSIONAL_KNOWLEDGE_CANDIDATE_CREATED',
          'PROFESSIONAL_KNOWLEDGE_CANDIDATE_EDITED',
          'PROFESSIONAL_KNOWLEDGE_SUPERSEDED',
          'PROFESSIONAL_KNOWLEDGE_RETIRED',
          'PROFESSIONAL_KNOWLEDGE_VALIDITY_CHANGED',
        ]) {
          await tx.query(
            `INSERT INTO business_audit_events
               (family_id, actor_account_id, event_type, resource_type, resource_id, metadata)
             VALUES (NULL,$1,$2,'PROFESSIONAL_KNOWLEDGE',$3,'{}'::jsonb)`,
            [reviewer.accountId, eventType, knowledge.versionId]
          );
        }
      }
    );

    expect(await auditCount(knowledge.versionId)).toBe(5);
  });
});

// ── Defect 2 — Actor identity binding ──────────────────────────────────────

describe('Slice 17 bounded remediation — Defect 2 identity binding', () => {
  it('retireKnowledgeVersion rejects a mismatched personId with no side effects', async () => {
    const reviewer = await seedActor('d2-retire');
    const creator = await seedActor('d2-retire-creator');
    const unrelated = await seedActor('d2-retire-unrelated');
    const knowledge = await seedVersion(creator);
    const key = `d2-retire-${crypto.randomUUID()}`;

    await expect(
      retireKnowledgeVersion({
        pool: app,
        accountId: reviewer.accountId,
        personId: unrelated.personId,
        assignmentId: reviewer.assignmentId,
        idempotencyKey: key,
        versionId: knowledge.versionId,
        expectedRevision: knowledge.revision,
      })
    ).rejects.toMatchObject({ code: '42501' });

    expect(await versionSnapshot(knowledge.versionId)).toMatchObject({
      lifecycle_status: 'CANDIDATE',
      revision: knowledge.revision,
    });
    expect(await auditCount(knowledge.versionId)).toBe(0);
    expect(await idempotencyCount(reviewer.accountId, key)).toBe(0);
  });

  it('editKnowledgeCandidate rejects a mismatched personId with no side effects', async () => {
    const reviewer = await seedActor('d2-edit');
    const creator = await seedActor('d2-edit-creator');
    const unrelated = await seedActor('d2-edit-unrelated');
    const knowledge = await seedVersion(creator);
    const key = `d2-edit-${crypto.randomUUID()}`;
    const nextContent = { body: 'edited' };

    await expect(
      editKnowledgeCandidate({
        pool: app,
        accountId: reviewer.accountId,
        personId: unrelated.personId,
        assignmentId: reviewer.assignmentId,
        idempotencyKey: key,
        versionId: knowledge.versionId,
        expectedRevision: knowledge.revision,
        content: nextContent,
        contentHash: hashProfessionalKnowledgeContent(nextContent),
        sourceSetHash: knowledge.sourceSetHash,
        sources: [{
          sourceRef: `s17-brem-source:${crypto.randomUUID()}`,
          sourceVersion: '1',
          sourceHash: 'a'.repeat(64),
          locator: null,
          metadata: {},
        }],
        scope: knowledge.scope,
      })
    ).rejects.toMatchObject({ code: '42501' });

    expect(await versionSnapshot(knowledge.versionId)).toMatchObject({
      revision: knowledge.revision,
      content_hash: knowledge.contentHash,
    });
    expect(await auditCount(knowledge.versionId)).toBe(0);
    expect(await idempotencyCount(reviewer.accountId, key)).toBe(0);
  });

  it('propagateKnowledgeDependencyImpact rejects a mismatched personId with no side effects', async () => {
    const reviewer = await seedActor('d2-prop');
    const creator = await seedActor('d2-prop-creator');
    const unrelated = await seedActor('d2-prop-unrelated');
    const knowledge = await seedVersion(creator, {
      lifecycle: 'CANDIDATE',
      review: 'CURRENT',
      validity: 'VALID',
    });
    const key = `d2-prop-${crypto.randomUUID()}`;

    await expect(
      propagateKnowledgeDependencyImpact({
        pool: app,
        accountId: reviewer.accountId,
        personId: unrelated.personId,
        assignmentId: reviewer.assignmentId,
        idempotencyKey: key,
        versionId: knowledge.versionId,
        expectedRevision: knowledge.revision,
        impact: 'SOURCE_WITHDRAWAL',
        exactDependent: true,
      })
    ).rejects.toMatchObject({ code: '42501' });

    expect(await versionSnapshot(knowledge.versionId)).toMatchObject({
      review_state: 'CURRENT',
      validity_state: 'VALID',
      revision: knowledge.revision,
    });
    expect(await auditCount(knowledge.versionId)).toBe(0);
    expect(await idempotencyCount(reviewer.accountId, key)).toBe(0);
  });

  it('accepts the authoritative account-bound person and preserves idempotent replay', async () => {
    const reviewer = await seedActor('d2-ok');
    const creator = await seedActor('d2-ok-creator');
    const knowledge = await seedVersion(creator);
    const key = `d2-ok-${crypto.randomUUID()}`;

    await expect(
      retireKnowledgeVersion({
        pool: app,
        accountId: reviewer.accountId,
        personId: reviewer.personId,
        assignmentId: reviewer.assignmentId,
        idempotencyKey: key,
        versionId: knowledge.versionId,
        expectedRevision: knowledge.revision,
      })
    ).resolves.toMatchObject({ lifecycleStatus: 'RETIRED' });

    // Exact replay returns the settled outcome without a second mutation.
    await expect(
      retireKnowledgeVersion({
        pool: app,
        accountId: reviewer.accountId,
        personId: reviewer.personId,
        assignmentId: reviewer.assignmentId,
        idempotencyKey: key,
        versionId: knowledge.versionId,
        expectedRevision: knowledge.revision,
      })
    ).resolves.toMatchObject({ lifecycleStatus: 'RETIRED' });

    expect(await auditCount(knowledge.versionId)).toBe(1);
  });

  it('assertIdentityContextMatches rejects a personId that differs from the account identity', async () => {
    const reviewer = await seedActor('d2-helper');
    const unrelated = await seedActor('d2-helper-unrelated');
    await expect(
      withProfessionalKnowledgeAdminTransaction(
        app,
        { accountId: reviewer.accountId, assignmentId: reviewer.assignmentId },
        async (tx) =>
          assertIdentityContextMatches(tx, {
            accountId: reviewer.accountId,
            personId: unrelated.personId,
            purpose: 'PROFESSIONAL_KNOWLEDGE_ADMIN',
          })
      )
    ).rejects.toMatchObject({ code: '42501' });
  });
});

// ── Defect 3 — Self-review trigger search path ─────────────────────────────

describe('Slice 17 bounded remediation — Defect 3 self-review trigger', () => {
  async function reviewVersion(reviewer: Actor, versionId: string, revision: number) {
    return recordKnowledgeReview({
      pool: app,
      ...reviewer,
      idempotencyKey: crypto.randomUUID(),
      versionId,
      expectedRevision: revision,
      reviewerIdentity: `reviewer:${reviewer.personId}`,
      qualificationRef: `qual:${reviewer.personId}`,
      qualificationProvider: {
        async resolve(input) {
          return { ...input, status: 'RESOLVED', validFrom: '2025-01-01T00:00:00Z', validTo: null };
        },
      },
      outcome: 'REVIEWED',
    });
  }

  it('checks the installed review guard and records an independent reviewer decision', async () => {
    const filename = '043_professional_knowledge_audit_and_self_review_boundary.sql';
    const applied = await admin.query('SELECT filename FROM schema_migrations WHERE filename = $1', [filename]);
    expect(applied.rows).toEqual([{ filename }]);
    const guard = await admin.query<{ settings: string[]; definition: string }>(
      `SELECT proconfig AS settings, pg_get_functiondef(oid) AS definition
         FROM pg_proc WHERE oid = 'app.guard_professional_knowledge_self_review()'::regprocedure`
    );
    expect(guard.rows[0]?.settings).toContain('search_path=pg_catalog, public, pg_temp');
    expect(guard.rows[0]?.definition).toContain('FROM public.professional_knowledge_versions');

    const creator = await seedActor('review-author');
    const reviewer = await seedActor('independent-reviewer');
    const knowledge = await seedVersion(creator);
    await reviewVersion(reviewer, knowledge.versionId, knowledge.revision);
    const evidence = await admin.query(
      'SELECT reviewer_account_id FROM professional_knowledge_review_evidence WHERE knowledge_version_id = $1',
      [knowledge.versionId]
    );
    expect(evidence.rows).toEqual([{ reviewer_account_id: reviewer.accountId }]);
    expect(await versionSnapshot(knowledge.versionId)).toMatchObject({
      review_state: 'CURRENT',
      validity_state: 'VALID',
    });
  });

  it('still forbids creator self-review after hardening', async () => {
    const creator = await seedActor('d3-self');
    const knowledge = await seedVersion(creator);

    await expect(
      reviewVersion(creator, knowledge.versionId, knowledge.revision)
    ).rejects.toMatchObject({ message: 'PROFESSIONAL_KNOWLEDGE_SELF_REVIEW_FORBIDDEN' });

    expect(await versionSnapshot(knowledge.versionId)).toMatchObject({
      review_state: 'PENDING',
      validity_state: 'UNKNOWN',
    });
  });
});
