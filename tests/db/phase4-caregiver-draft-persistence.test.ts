import { readExactCaregiverDraft } from '../../packages/domain/src/caregiver-action-plan.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { getCurrentNoticeHash } from '@xiaoshuyin/compliance';
import { createInterventionDefinitionCandidate } from '../../apps/server/api/src/services/intervention-definitions.js';
import { TEST_ONLY_QUALIFICATION_PROVIDER, interventionSemantic } from '../support/intervention.js';

const admin = new pg.Pool({ connectionString: process.env['TEST_ADMIN_DATABASE_URL']! });
const app = new pg.Pool({ connectionString: process.env['DATABASE_URL']! });
const migrator = new pg.Pool({ connectionString: process.env['MIGRATION_DATABASE_URL']! });

interface Identity {
  accountId: string;
  personId: string;
}

interface Basis extends Identity {
  familyId: string;
  caseId: string;
  goalId: string;
  formulationId: string;
  instanceId: string;
  dependencies: string;
  interventionCode: string;
  definitionId: string;
  definitionHash: string;
  definitionVersion: number;
  caseVersion: number;
}

async function identity(): Promise<Identity> {
  const { rows: [account] } = await admin.query(
    "INSERT INTO accounts (wechat_openid) VALUES ('caregiver-draft-'||uuidv7()) RETURNING id",
  );
  const { rows: [person] } = await admin.query(
    'INSERT INTO persons (account_id, created_by_account_id) VALUES ($1,$1) RETURNING id',
    [account.id],
  );
  return { accountId: account.id, personId: person.id };
}

async function appScope<T>(
  actor: Identity,
  familyId: string,
  callback: (client: pg.PoolClient) => Promise<T>,
  purpose = 'FAMILY_MANAGEMENT',
  pool = app,
): Promise<T> {
  const tx = await pool.connect();
  try {
    await tx.query('BEGIN');
    await tx.query('SELECT app.set_identity_context($1,$2)', [actor.accountId, purpose]);
    await tx.query('SELECT app.set_family_context($1,$2,$3)', [familyId, actor.personId, purpose]);
    const output = await callback(tx);
    await tx.query('COMMIT');
    return output;
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally {
    tx.release();
  }
}

async function createBasis(taskParticipant?: Identity, withResponsibility = true): Promise<Basis> {
  const owner = await identity();
  const { rows: [family] } = await admin.query(
    'INSERT INTO families (created_by_person_id) VALUES ($1) RETURNING id', [owner.personId],
  );
  await admin.query('INSERT INTO family_members (family_id,person_id) VALUES ($1,$2)', [family.id, owner.personId]);
  const { rows: [caseRow] } = await admin.query(
    "INSERT INTO cases (family_id,created_by_person_id,status,phase,is_primary,version) VALUES ($1,$2,'OPEN','GOALS',true,1) RETURNING id,version",
    [family.id, owner.personId],
  );
  const { rows: [assertion] } = await admin.query(
    `INSERT INTO assertions
       (family_id,case_id,subject_person_id,source_kind,source_person_id,occurred_time_state,
        occurred_at,valid_from,confirmation_status,kind,content)
     VALUES ($1,$2,$3,'SELF_STATEMENT',$3,'KNOWN',clock_timestamp(),clock_timestamp(),
       'SOURCE_CONFIRMED','STATEMENT','The caregiver notices disruption around bedtime.')
     RETURNING id`, [family.id, caseRow.id, owner.personId],
  );
  const evidence = { type: 'ASSERTION', id: assertion.id };
  const sources = JSON.stringify([evidence]);
  const dependencies = JSON.stringify([{ type: 'EVIDENCE', evidence }]);
  const { rows: [formulation] } = await admin.query(
    `INSERT INTO problem_formulations
       (family_id,case_id,version,status,review_state,primary_problem,key_factors,
        evidence_refs,unknowns,conflicts,scene_fit,alternative_explanations,
        reassessment_conditions,exit_conditions,user_response,confirmed_by_person_id,
        confirmed_at,dependency_refs)
     VALUES ($1,$2,1,'CONFIRMED','CURRENT',jsonb_build_object('text','Evening disruption','evidenceRefs',$4::jsonb),
        '[]',$4,'[]','[]','digital-use','[]','[]','[]',
        jsonb_build_object('kind','CONFIRM','actorPersonId',$3::uuid::text,'respondedAt',now()::text),
        $3,now(),$5) RETURNING id`,
    [family.id, caseRow.id, owner.personId, sources, dependencies],
  );
  const responsibilities: object[] = [];
  if (taskParticipant) {
    await admin.query('INSERT INTO family_members (family_id,person_id) VALUES ($1,$2)',
      [family.id, taskParticipant.personId]);
    await admin.query(
      `INSERT INTO person_compliance_profiles (person_id,age_band,minor_mode,verified_source)
       VALUES ($1,'MINOR_14_17',true,'SELF_STATEMENT')`, [taskParticipant.personId]);
    await admin.query(
      `INSERT INTO case_participants (family_id,case_id,person_id,state,invite_token_hash,
         invite_expires_at,created_by_person_id,accepted_at)
       VALUES ($1,$2,$3,'ACTIVE',encode(sha256(uuidv7()::text::bytea),'hex'),now()+interval '1 day',$4,now())`,
      [family.id, caseRow.id, taskParticipant.personId, owner.personId],
    );
    if (withResponsibility) {
      const action = task(taskParticipant.personId).action;
      const { rows: [source] } = await admin.query(
        `INSERT INTO assertions (family_id,case_id,subject_person_id,source_kind,source_person_id,
           occurred_time_state,confirmation_status,kind,content)
         VALUES ($1,$2,$3,'SELF_STATEMENT',$3,'UNKNOWN','SOURCE_CONFIRMED','STATEMENT',$4) RETURNING id`,
        [family.id, caseRow.id, taskParticipant.personId, action],
      );
      responsibilities.push({ personId: taskParticipant.personId, responsibility: action,
        evidenceRefs: [{ type: 'ASSERTION', id: source.id }] });
    }
  }
  const { rows: [goal] } = await admin.query(
    `INSERT INTO goals
       (family_id,case_id,version,problem_formulation_id,problem_formulation_version,
        baseline_refs,target_description,observation_method,observation_window,
        protective_conditions,parent_actions,review_point,dependency_refs,saved_by_person_id,participant_responsibilities)
     VALUES ($1,$2,1,$3,1,$5,'Reduce evening disruption','Track bedtime','14 days',
       '["Preserve study access"]','["Give one agreed warning"]','Review after 14 days',$6,$4,$7)
     RETURNING goal_id`,
    [family.id, caseRow.id, formulation.id, owner.personId, sources, dependencies, JSON.stringify(responsibilities)],
  );
  await admin.query(
    `INSERT INTO person_compliance_profiles (person_id,age_band,minor_mode,verified_source)
     VALUES ($1,'ADULT',false,'SELF_STATEMENT')`, [owner.personId],
  );
  await admin.query(
    `INSERT INTO scene_node_states (family_id,case_id,scene_package_version,node_code,source_node_code,status,completed_at)
     VALUES ($1,$2,'v1','A1001','A1001','COMPLETED',now()), ($1,$2,'v1','A2010','A2007','COMPLETED',now())`,
    [family.id, caseRow.id],
  );
  await appScope(owner, family.id, async tx => {
    const transition = await tx.query('SELECT app.confirm_goal_transition($1,$2,$3,1,$4) AS version',
      [caseRow.id, caseRow.version, goal.goal_id, owner.personId]);
    expect(transition.rows[0].version).toBe(caseRow.version + 1);
  });

  const reviewer = await identity();
  await admin.query(
    `INSERT INTO staff_assignments (account_id,person_id,capability,scope_type,granted_by_account_id)
     VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1)`,
    [reviewer.accountId, reviewer.personId],
  );
  const code = 'PLAN_' + reviewer.personId.replaceAll('-', '').toUpperCase();
  const definition = await createInterventionDefinitionCandidate(app, {
    actor: reviewer,
    sceneId: 'DIGITAL_USE',
    interventionCode: code,
    semantic: interventionSemantic(),
    approvalScope: 'DIGITAL_USE',
    idempotencyKey: `plan-test-${reviewer.personId}`,
  }, TEST_ONLY_QUALIFICATION_PROVIDER);

  // Synthetic owner-authorized selection for storage tests. The runtime role
  // lacks write grants and the actual professional selection flow is absent.
  const selection = await appScope(owner, family.id, tx => tx.query(
    `INSERT INTO intervention_instances (
       family_id,case_id,owner_person_id,goal_id,goal_version,problem_formulation_id,
       problem_formulation_version,scene_id,stream_code,scene_package_version,
       intervention_code,intervention_definition_id,intervention_definition_version,
       intervention_definition_hash,rationale,eligibility_result,dependency_refs)
     VALUES ($1,$2,$3,$4,1,$5,1,'DIGITAL_USE','FAMILY_ALLIANCE','v1',$6,$7,$8,$9,
       'Test rationale','{"allowed":true}',$10) RETURNING id`,
    [family.id, caseRow.id, owner.personId, goal.goal_id, formulation.id, code,
      definition.id, definition.version, definition.contentHash, dependencies],
  ), 'FAMILY_MANAGEMENT', migrator);
  return { ...owner, familyId: family.id, caseId: caseRow.id, goalId: goal.goal_id,
    formulationId: formulation.id, instanceId: selection.rows[0].id, dependencies,
    interventionCode: code, definitionId: definition.id, definitionHash: definition.contentHash,
    definitionVersion: definition.version, caseVersion: caseRow.version + 1 };
}

function task(ownerPersonId: string) {
  return {
    ownerPersonId,
    action: 'Say one agreed transition prompt.',
    triggerOrCadence: 'Before the evening device transition',
    observationMethod: 'Note whether the prompt was given.',
    supportOrBarrierPlan: 'Use a phone timer as a reminder.',
    requiredCollaboratorPersonIds: [],
  };
}

function draft(
  db: Pick<pg.Pool, 'query'> | Pick<pg.PoolClient, 'query'>,
  basis: Basis,
  version = 1,
  predecessorId: string | null = null,
  tasks = [task(basis.personId)],
  status = 'DRAFT',
) {
  return db.query(
    `INSERT INTO plan_versions (case_id,family_id,owner_person_id,goal_id,goal_version,
       problem_formulation_id,problem_formulation_version,intervention_instance_id,version,
       predecessor_plan_version_id,rationale,tasks,review_at,review_conditions,
       adjust_conditions,pause_conditions,safety_conditions,dependency_refs,status)
     VALUES ($1,$2,$3,$4,1,$5,1,$6,$7,$8,'Agreed caregiver action',$9,
       '2026-12-03T08:00:00Z','["Review observations"]','["Simplify if needed"]',
       '["Pause on burden"]','["Stop and use the Safety owner"]',$10,$11)
     RETURNING id,version,content_hash,predecessor_plan_version_id,status,review_state`,
    [basis.caseId, basis.familyId, basis.personId, basis.goalId, basis.formulationId,
      basis.instanceId, version, predecessorId, JSON.stringify(tasks), basis.dependencies, status],
  );
}

function persistDraft(
  basis: Basis,
  version?: number,
  predecessorId?: string | null,
  tasks?: ReturnType<typeof task>[],
  status?: string,
) {
  return appScope(basis, basis.familyId,
    tx => draft(tx, basis, version, predecessorId, tasks, status), 'FAMILY_MANAGEMENT', migrator);
}

function repeatSelection(tx: pg.PoolClient, basis: Basis, changedHash: string | null = null) {
  return tx.query(
    `INSERT INTO intervention_instances (
       family_id,case_id,owner_person_id,goal_id,goal_version,problem_formulation_id,
       problem_formulation_version,scene_id,stream_code,scene_package_version,
       intervention_code,intervention_definition_id,intervention_definition_version,
       intervention_definition_hash,rationale,eligibility_result,dependency_refs)
     SELECT family_id,case_id,owner_person_id,goal_id,goal_version,problem_formulation_id,
       problem_formulation_version,scene_id,stream_code,scene_package_version,
       intervention_code,intervention_definition_id,intervention_definition_version,
       COALESCE($2, intervention_definition_hash),rationale,eligibility_result,dependency_refs
       FROM intervention_instances WHERE id=$1 RETURNING id`,
    [basis.instanceId, changedHash],
  );
}

describe('Phase 4 immutable draft persistence in PostgreSQL', () => {
  let first: Basis;
  let second: Basis;

  beforeAll(async () => {
    const registered = await admin.query(
      "SELECT to_regclass('public.plan_versions')::text AS plans, to_regclass('public.intervention_instances')::text AS instances",
    );
    expect(registered.rows).toEqual([{ plans: 'plan_versions', instances: 'intervention_instances' }]);
    first = await createBasis();
    second = await createBasis();
  });

  afterAll(async () => {
    await Promise.all([admin.end(), app.end(), migrator.end()]);
  });

  it('uses the scoped app gateway for exact selection and proposal while retaining direct DML denial', async () => {
    const owner = await createBasis();
    const evaluation = {
      allowed: true, approvalStatus: 'VALID', approvalProofRef: 'fixture:approval',
      approvalArtifactIdentity: 'fixture:artifact', sceneId: 'DIGITAL_USE', scenePackageVersion: 'v1',
      definitionId: owner.definitionId, definitionVersion: owner.definitionVersion,
      definitionContentHash: owner.definitionHash, caseRevision: owner.caseVersion, formulationVersion: 1,
      approvalProvenance: {
        approvalProofRef: 'fixture:approval', artifactIdentity: 'fixture:artifact',
        publicationStatus: 'PUBLISHED', effectiveFrom: '2025-01-01T00:00:00Z', effectiveTo: null,
      },
    };
    const intent = {
      kind: 'SELECT_INTERVENTION', familyId: owner.familyId, caseId: owner.caseId,
      caseVersion: owner.caseVersion, goalId: owner.goalId, goalVersion: 1,
      formulationId: owner.formulationId, formulationVersion: 1,
      definitionId: owner.definitionId, definitionHash: owner.definitionHash,
      definitionVersion: owner.definitionVersion, interventionCode: owner.interventionCode,
      scenePackageVersion: 'v1', eligibilityResult: evaluation,
      dependencyRefs: JSON.parse(owner.dependencies), rationale: 'Approved fixture steps',
    };
    const write = (actor: Identity, familyId: string, command: object) =>
      appScope(actor, familyId, tx => tx.query('SELECT app.write_caregiver_draft($1::jsonb) AS id', [command]));
    const selected = (await write(owner, owner.familyId, intent)).rows[0].id;
    const proposal = {
      ...intent, kind: 'PROPOSE_PLAN', interventionInstanceId: selected,
      version: 1, predecessorPlanVersionId: null, tasks: [task(owner.personId)],
      reviewAt: '2026-12-03T08:00:00Z', reviewConditions: ['Observe'], adjustConditions: ['Simplify'],
      pauseConditions: ['Pause if burdensome'], safetyConditions: ['Stop and route to Safety'],
    };
    const planId = (await write(owner, owner.familyId, proposal)).rows[0].id;
    await expect(appScope(owner, owner.familyId, tx =>
      tx.query('SELECT id, status, owner_person_id FROM plan_versions WHERE id=$1', [planId])))
      .resolves.toMatchObject({ rows: [{ id: planId, status: 'DRAFT', owner_person_id: owner.personId }] });

    await expect(write(second, second.familyId, intent)).rejects.toMatchObject({ code: '42501' });
    const sameFamilyMember = await identity();
    await admin.query('INSERT INTO family_members (family_id,person_id) VALUES ($1,$2)', [
      owner.familyId, sameFamilyMember.personId,
    ]);
    await expect(write(sameFamilyMember, owner.familyId, intent)).rejects.toMatchObject({ code: '42501' });
    await expect(write(owner, owner.familyId, { ...intent, caseVersion: owner.caseVersion - 1 }))
      .rejects.toMatchObject({ code: '23514' });
    await expect(write(owner, owner.familyId, { ...intent, eligibilityResult: { allowed: true } }))
      .rejects.toMatchObject({ code: '23514' });
    await expect(appScope(owner, owner.familyId, tx => repeatSelection(tx, owner)))
      .rejects.toMatchObject({ code: '42501' });
    await expect(appScope(owner, owner.familyId, tx => draft(tx, owner)))
      .rejects.toMatchObject({ code: '42501' });
    await expect(write(owner, owner.familyId, {
      ...intent,
      eligibilityResult: {
        ...evaluation,
        approvalProvenance: { ...evaluation.approvalProvenance, effectiveTo: '2025-01-02T00:00:00Z' },
      },
    })).rejects.toMatchObject({ code: '23514', message: 'CAREGIVER_DRAFT_ELIGIBILITY_INVALID' });

    let rolledBackId: string | undefined;
    await expect(appScope(owner, owner.familyId, async tx => {
      const { rows } = await tx.query('SELECT app.write_caregiver_draft($1::jsonb) AS id', [intent]);
      rolledBackId = rows[0].id;
      throw new Error('fixture rolls back the caller transaction');
    })).rejects.toThrow('fixture rolls back the caller transaction');
    expect(rolledBackId).toBeDefined();
    await expect(appScope(owner, owner.familyId, tx =>
      tx.query('SELECT id FROM intervention_instances WHERE id=$1', [rolledBackId])))
      .resolves.toMatchObject({ rowCount: 0 });
  });

  it('stores and reads exact consecutive versions without rewriting the first snapshot', async () => {
    const firstVersion = (await persistDraft(first)).rows[0];
    const next = (await persistDraft(first, 2, firstVersion.id,
      [{ ...task(first.personId), action: 'Give one earlier transition prompt.' }])).rows[0];
    expect(firstVersion).toMatchObject({ version: 1, predecessor_plan_version_id: null, status: 'DRAFT', review_state: 'NEEDS_REVIEW' });
    expect(next).toMatchObject({ version: 2, predecessor_plan_version_id: firstVersion.id });
    expect(firstVersion.content_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(next.content_hash).not.toBe(firstVersion.content_hash);

    const versions = await appScope(first, first.familyId, tx =>
      tx.query('SELECT id,tasks,content_hash FROM plan_versions WHERE case_id=$1 ORDER BY version', [first.caseId]));
    expect(versions.rows).toEqual([
      { id: firstVersion.id, tasks: [task(first.personId)], content_hash: firstVersion.content_hash },
      { id: next.id, tasks: [{ ...task(first.personId), action: 'Give one earlier transition prompt.' }], content_hash: next.content_hash },
    ]);
    await expect(migrator.query('UPDATE plan_versions SET rationale=$1 WHERE id=$2', ['rewrite', firstVersion.id])).rejects.toMatchObject({ code: '23514' });
    await expect(migrator.query('DELETE FROM plan_versions WHERE id=$1', [firstVersion.id])).rejects.toMatchObject({ code: '23514' });
    await expect(persistDraft(first, 4, next.id)).rejects.toMatchObject({ code: '23503' });
    await expect(persistDraft(second, 2, firstVersion.id)).rejects.toMatchObject({ code: '23503' });
  });

  it('records the legacy selection as an immutable exact ordered association', async () => {
    const basis = await createBasis();
    const version = (await persistDraft(basis)).rows[0];
    const association = await appScope(basis, basis.familyId, tx => tx.query(
      'SELECT position, intervention_instance_id FROM plan_version_interventions WHERE plan_version_id=$1',
      [version.id],
    ));
    expect(association.rows).toEqual([{ position: 1, intervention_instance_id: basis.instanceId }]);
    await expect(migrator.query(
      `INSERT INTO plan_version_interventions SELECT plan_version_id,2,intervention_instance_id,
          case_id,family_id,plan_owner_person_id,goal_id,goal_version,
          problem_formulation_id,problem_formulation_version
        FROM plan_version_interventions WHERE plan_version_id=$1`, [version.id],
    )).rejects.toMatchObject({ code: '23514' });
    await expect(migrator.query(
      'DELETE FROM plan_version_interventions WHERE plan_version_id=$1', [version.id],
    )).rejects.toMatchObject({ code: '23514' });
    await expect(appScope(basis, basis.familyId, tx => tx.query(
      'UPDATE plan_version_interventions SET position=2 WHERE plan_version_id=$1', [version.id],
    ))).rejects.toMatchObject({ code: '42501' });
    const outsider = await createBasis();
    const hidden = await appScope(outsider, outsider.familyId, tx => tx.query(
      'SELECT 1 FROM plan_version_interventions WHERE plan_version_id=$1', [version.id],
    ));
    expect(hidden.rows).toEqual([]);
  });

  it.each([
    { format: 'ACTION_PLAN', authorized: true },
    { format: 'FAMILY_AGREEMENT', authorized: true },
    { format: 'ACTION_PLAN', authorized: false },
  ])('stores common $format only with sourced minor responsibility (authorized=$authorized)', async ({ format, authorized }) => {
    const participant = await identity();
    const basis = await createBasis(participant, authorized);
    const planId = crypto.randomUUID();
    const secondInstance = await appScope(basis, basis.familyId, async tx =>
      (await repeatSelection(tx, basis)).rows[0].id, 'FAMILY_MANAGEMENT', migrator);
    const writeSnapshot = (collaborators: string[], instances: string[], preview = false) =>
      appScope(basis, basis.familyId, async tx => {
        if (preview) await tx.query('SAVEPOINT candidate_hash');
        await tx.query(
          `INSERT INTO plan_version_interventions
             (plan_version_id,position,intervention_instance_id,case_id,family_id,
              plan_owner_person_id,goal_id,goal_version,problem_formulation_id,problem_formulation_version)
           SELECT $1,ordinality::int,instance,$3,$4,$5,$6,1,$7,1
             FROM unnest($2::uuid[]) WITH ORDINALITY AS release(instance, ordinality)`,
          [planId, instances, basis.caseId, basis.familyId, basis.personId, basis.goalId, basis.formulationId],
        );
        const snapshot = await tx.query(
          `INSERT INTO plan_versions (id,case_id,family_id,owner_person_id,goal_id,goal_version,
             problem_formulation_id,problem_formulation_version,version,plan_format,rationale,tasks,
             review_at,review_conditions,adjust_conditions,pause_conditions,safety_conditions,dependency_refs)
           VALUES ($1,$2,$3,$4,$5,1,$6,1,1,$7,'Common plan',$8,
             '2026-12-03T08:00:00Z','["Review"]','["Adjust"]','["Pause"]','["Stop"]',$9)
           RETURNING id,plan_format,intervention_instance_id,content_hash`,
          [planId, basis.caseId, basis.familyId, basis.personId, basis.goalId, basis.formulationId,
            format, JSON.stringify([{ ...task(participant.personId), requiredCollaboratorPersonIds: collaborators }]),
            basis.dependencies],
        );
        if (preview) await tx.query('ROLLBACK TO SAVEPOINT candidate_hash');
        return snapshot;
      }, 'FAMILY_MANAGEMENT', migrator);
    const instances = [basis.instanceId, secondInstance];
    if (!authorized) {
      await expect(writeSnapshot([basis.personId], instances)).rejects.toMatchObject({
        code: '23514', message: 'PLAN_TASK_RESPONSIBILITY_NOT_AUTHORIZED',
      });
      return;
    }
    const outsider = await createBasis();
    await expect(writeSnapshot([basis.personId], [])).rejects.toMatchObject({
      code: '23514', message: 'PLAN_SNAPSHOT_INTERVENTIONS_NOT_EXACT',
    });
    await expect(writeSnapshot([basis.personId], [basis.instanceId, basis.instanceId]))
      .rejects.toMatchObject({ code: '23505' });
    await expect(writeSnapshot([basis.personId], [basis.instanceId, outsider.instanceId]))
      .rejects.toMatchObject({ code: '23503' });
    await expect(writeSnapshot([outsider.personId], instances)).rejects.toMatchObject({
      code: '23514', message: 'PLAN_TASK_PARTICIPANT_NOT_AUTHORIZED',
    });
    await expect(writeSnapshot([basis.personId, basis.personId], instances)).rejects.toMatchObject({
      code: '23514', message: 'PLAN_SNAPSHOT_TASKS_INVALID',
    });
    if (format === 'FAMILY_AGREEMENT') {
      const { rows: [grant] } = await admin.query(
        `WITH request AS (
           INSERT INTO guardian_consent_requests (family_id,guardian_person_id,subject_person_id,
             declared_age_band,notice_version,notice_hash,status,expires_at,completed_at)
           VALUES ($1,$2,$4,'UNDER_14','v1',$5,'GRANTED',now()+interval '1 hour',now()) RETURNING id
         )
         INSERT INTO consent_records (family_id,guardian_person_id,guardian_account_id,purpose,decision,
           version,onboarding_request_id,bound_person_id,bound_at,notice_version,notice_hash,policy_version,evidence)
         SELECT $1,$2,$3,'UNDER_14_GUARDIAN_CONSENT','GRANTED',1,id,$4,now(),'v1',$5,'v1',$6::jsonb
           FROM request RETURNING id`,
        [basis.familyId, basis.personId, basis.accountId, participant.personId, getCurrentNoticeHash(),
          JSON.stringify({ channel: 'TEST', accepted_text_hash: 'b'.repeat(64), declared_age_band: 'UNDER_14',
            client_ip_hash: 'c'.repeat(64), user_agent_hash: 'd'.repeat(64) })],
      );
      await admin.query(
        `UPDATE person_compliance_profiles SET age_band='UNDER_14',guardian_person_id=$2,
          guardian_consent_record_id=$3,guardian_consent_version=1,verified_source='GUARDIAN_RELAY'
          WHERE person_id=$1`, [participant.personId, basis.personId, grant.id]);
      try {
        // A real grant of administration scope cannot authorize a Case task.
        await expect(writeSnapshot([basis.personId], instances)).rejects.toMatchObject({
          code: '23514', message: 'PLAN_TASK_PARTICIPANT_NOT_AUTHORIZED',
        });
      } finally {
        await admin.query(
          `UPDATE person_compliance_profiles SET age_band='MINOR_14_17',guardian_person_id=NULL,
            guardian_consent_record_id=NULL,guardian_consent_version=NULL,verified_source='SELF_STATEMENT'
            WHERE person_id=$1`, [participant.personId]);
      }
    }
    const reverse = await writeSnapshot([basis.personId], [...instances].reverse(), true);
    const withoutCollaborator = await writeSnapshot([], instances, true);
    const result = await writeSnapshot([basis.personId], instances);
    expect(result.rows[0].content_hash).not.toEqual(reverse.rows[0].content_hash);
    expect(result.rows[0].content_hash).not.toEqual(withoutCollaborator.rows[0].content_hash);
    expect(result.rows).toEqual([{ id: planId, plan_format: format,
      intervention_instance_id: null, content_hash: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
    const links = await migrator.query(
      'SELECT position,intervention_instance_id FROM plan_version_interventions WHERE plan_version_id=$1 ORDER BY position',
      [planId]);
    expect(links.rows.map(row => row.position)).toEqual([1, 2]);
    expect(links.rows[0].intervention_instance_id).toBe(basis.instanceId);
    await expect(appScope(basis, basis.familyId, tx => readExactCaregiverDraft(tx, {
      id: planId, familyId: basis.familyId, ownerPersonId: basis.personId,
    }))).resolves.toBeNull();
  });

  it('binds the exact Case, Goal, selection, and caregiver and denies activation through raw writes', async () => {
    await expect(persistDraft({ ...second, instanceId: first.instanceId })).rejects.toMatchObject({ code: '23503' });
    await expect(persistDraft({ ...second, goalId: first.goalId })).rejects.toMatchObject({ code: '23514' });
    await expect(persistDraft(second, 1, null, [task(first.personId)])).rejects.toMatchObject({ code: '23514' });
    await expect(persistDraft(second, 1, null, [{
      ...task(second.personId), requiredCollaboratorPersonIds: [first.personId],
    }])).rejects.toMatchObject({ code: '23514', message: 'CAREGIVER_DRAFT_PARENT_ONLY_TASKS_REQUIRED' });
    await expect(persistDraft(second, 1, null, [task(second.personId)], 'ACTIVE')).rejects.toMatchObject({ code: '23514' });
    await expect(appScope(second, second.familyId, tx => draft(tx, second))).rejects.toMatchObject({ code: '42501' });
    const caseRow = await admin.query('SELECT phase,status FROM cases WHERE id=$1', [second.caseId]);
    expect(caseRow.rows).toEqual([{ phase: 'PLANNING', status: 'OPEN' }]);
  });

  it('serializes competing successors to one exact version', async () => {
    const owner = await createBasis();
    const predecessor = (await persistDraft(owner)).rows[0];
    const results = await Promise.allSettled([
      persistDraft(owner, 2, predecessor.id),
      persistDraft(owner, 2, predecessor.id),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const [loser] = results.filter(result => result.status === 'rejected');
    expect(loser?.reason).toMatchObject({ code: '23505', constraint: 'plan_versions_scope_version_key' });
    const versions = await appScope(owner, owner.familyId, tx =>
      tx.query('SELECT version FROM plan_versions WHERE case_id=$1 ORDER BY version', [owner.caseId]));
    expect(versions.rows).toEqual([{ version: 1 }, { version: 2 }]);
  });

  it('keeps selection history exact and denies forged release hashes', async () => {
    const mismatched = (tx: pg.PoolClient) => repeatSelection(tx, first, '0'.repeat(64));
    await expect(appScope(first, first.familyId, mismatched, 'FAMILY_MANAGEMENT', migrator)).rejects.toMatchObject({
      code: '23503',
      constraint: 'intervention_instances_exact_release_fk',
    });
    await expect(appScope(first, first.familyId, mismatched))
      .rejects.toMatchObject({ code: '42501' });
    await expect(migrator.query('UPDATE intervention_instances SET rationale=$1 WHERE id=$2', ['rewrite', first.instanceId]))
      .rejects.toMatchObject({ code: '23514' });
  });

  it('keeps historical rows readable and withholds both new writes after Formulation review invalidation', async () => {
    const owner = await createBasis();
    const predecessor = (await persistDraft(owner)).rows[0];
    await admin.query(
      "UPDATE problem_formulations SET review_state='NEEDS_REVIEW' WHERE id=$1",
      [owner.formulationId],
    );

    await expect(appScope(owner, owner.familyId, tx => repeatSelection(tx, owner), 'FAMILY_MANAGEMENT', migrator))
      .rejects.toMatchObject({ code: '23514', message: 'CAREGIVER_DRAFT_FORMULATION_NOT_CURRENT' });
    await expect(persistDraft(owner, 2, predecessor.id))
      .rejects.toMatchObject({ code: '23514', message: 'CAREGIVER_DRAFT_FORMULATION_NOT_CURRENT' });

    await appScope(owner, owner.familyId, async tx => {
      expect((await tx.query('SELECT id FROM intervention_instances WHERE case_id=$1', [owner.caseId])).rows)
        .toEqual([{ id: owner.instanceId }]);
      expect((await tx.query('SELECT id FROM plan_versions WHERE case_id=$1', [owner.caseId])).rows)
        .toEqual([{ id: predecessor.id }]);
    });
  });

  it('scopes reads by the live caregiver Account, family membership, and purpose', async () => {
    const owner = await createBasis();
    await persistDraft(owner);
    const lookup = (tx: pg.PoolClient) => tx.query('SELECT id FROM plan_versions WHERE case_id=$1', [owner.caseId]);
    expect((await appScope(owner, owner.familyId, lookup)).rowCount).toBe(1);
    expect((await appScope(second, second.familyId, lookup)).rowCount).toBe(0);
    expect((await appScope(owner, owner.familyId, lookup, 'PHONE_USE_CONTRACT')).rowCount).toBe(0);
    const nonOwner = await identity();
    await admin.query('INSERT INTO family_members (family_id,person_id) VALUES ($1,$2)', [owner.familyId, nonOwner.personId]);
    expect((await appScope(nonOwner, owner.familyId, lookup)).rowCount).toBe(0);
    expect((await appScope({ accountId: nonOwner.accountId, personId: owner.personId }, owner.familyId, lookup)).rowCount).toBe(0);
    await admin.query("UPDATE accounts SET status='DISABLED' WHERE id=$1", [owner.accountId]);
    expect((await appScope(owner, owner.familyId, lookup)).rowCount).toBe(0);
  });
});
