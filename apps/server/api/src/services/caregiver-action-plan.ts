import type pg from 'pg';
import { sql } from 'drizzle-orm';
import type { CaregiverInterventionOptions } from '../../../../../packages/contracts/src/caregiver-action-plan-schemas.js';
import {
  decideOrdinaryProgression,
  getCaseForUpdate,
  getSceneNodeState,
  isProblemFormulationAuthoritativeExecutionBasis,
  lockActiveGoal,
  lockCurrentProblemFormulation,
  lockFamilyForPrimaryDecision,
} from '@xiaoshuyin/domain';
import { PRODUCTION_DIGITAL_USE_INTERVENTION_INCLUSIONS } from '@xiaoshuyin/scenes/digital-use';
import { getExactInterventionDefinition } from '../../../../../packages/domain/src/intervention-definition-repository.js';
import { isKnownAuthorizationDenial, requireFamilyAction } from '../authz.js';
import { withDrizzleIdentityTransaction } from '../db/drizzle-tx.js';
import { requireCurrentFamily } from '../family-context.js';
import { previewCurrentInterventionEligibilityInTransaction, productionInterventionOwnerAdapters } from './intervention-eligibility.js';

function caseNotFound(): never {
  throw Object.assign(new Error('CASE_NOT_FOUND'), { code: 'CASE_NOT_FOUND', statusCode: 404 });
}

type Unavailable = Extract<CaregiverInterventionOptions, { availability: 'UNAVAILABLE' }>;

export async function listCaregiverInterventionOptions(
  pool: pg.Pool,
  input: {
    actor: { accountId: string; personId: string };
    caseId: string;
  },
): Promise<CaregiverInterventionOptions> {
  return withDrizzleIdentityTransaction<CaregiverInterventionOptions>(
    pool,
    // The row and lifecycle locks protect the decision under READ COMMITTED.
    // The release owner must see retirements that committed before it acquired its chain lock.
    { ...input.actor, purpose: 'SELF_IDENTITY' },
    async (tx, client) => {
      // The Account owner permits this self-only status lock under SELF_IDENTITY.
      const actorAccount = await client.query<{ status: string }>(
        'SELECT status FROM accounts WHERE id=$1 FOR SHARE',
        [input.actor.accountId],
      );
      if (actorAccount.rows[0]?.status !== 'ACTIVE') {
        throw Object.assign(new Error('UNAUTHENTICATED'), { code: 'UNAUTHENTICATED', statusCode: 401 });
      }
      const familyId = await requireCurrentFamily(client, input.actor.personId);
      await tx.execute(sql`SELECT app.set_family_context(${familyId}, ${input.actor.personId}, 'FAMILY_MANAGEMENT')`);
      if (!(await lockFamilyForPrimaryDecision(client, familyId))) caseNotFound();
      try {
        await requireFamilyAction(client, {
          ...input.actor,
          familyId,
          caseId: input.caseId,
          purpose: 'FAMILY_MANAGEMENT',
          action: 'CASE_READ',
          resource: { type: 'CASE', familyId, caseId: input.caseId },
        });
      } catch (error) {
        if (isKnownAuthorizationDenial(error)) caseNotFound();
        throw error;
      }
      const caseRow = await getCaseForUpdate(client, input.caseId);
      if (caseRow === null || caseRow.family_id !== familyId) caseNotFound();

      const base = { caseId: caseRow.id, caseVersion: caseRow.version };
      const unavailable = (
        reasonCode: Unavailable['reasonCode'],
        goal: Unavailable['goal'] = null,
      ): Unavailable => ({ ...base, goal, availability: 'UNAVAILABLE', reasonCode, options: [] });

      const progression = decideOrdinaryProgression(caseRow.status);
      if (!progression.allowed && progression.code === 'SAFETY_HOLD_BLOCKED') {
        return unavailable(progression.code);
      }
      if (!caseRow.is_primary || caseRow.phase !== 'PLANNING' || caseRow.status !== 'OPEN') {
        return unavailable('CASE_NOT_CURRENT');
      }
      const formulation = await lockCurrentProblemFormulation(client, input.caseId);
      if (formulation === null || !isProblemFormulationAuthoritativeExecutionBasis(formulation)) {
        return unavailable('FORMULATION_NOT_CURRENT');
      }
      const goal = await lockActiveGoal(client, input.caseId);
      if (goal === null || goal.confirmation_state !== 'CONFIRMED' || goal.review_state !== 'CURRENT' ||
          goal.problem_formulation_id !== formulation.id ||
          goal.problem_formulation_version !== formulation.version) {
        return unavailable('GOAL_NOT_CURRENT');
      }
      const goalRef = { id: goal.goal_id, version: goal.version };
      const scene = await getSceneNodeState(client, input.caseId, 'A1001', true);
      if (scene === null) return unavailable('SCENE_PACKAGE_UNAVAILABLE', goalRef);
      const included = PRODUCTION_DIGITAL_USE_INTERVENTION_INCLUSIONS.filter(
        (definition) => definition.scenePackageVersion === scene.scene_package_version,
      );
      if (included.length === 0) return unavailable('NO_RELEASED_INTERVENTION', goalRef);

      // The release owner's post-lock read must see earlier retirements.
      // A transaction-wide snapshot cannot certify current catalog availability.
      const isolation = await client.query<{ transaction_isolation: string }>('SHOW transaction_isolation');
      if (isolation.rows[0]?.transaction_isolation !== 'read committed') {
        return unavailable('ELIGIBILITY_UNVERIFIED', goalRef);
      }

      const options: Extract<CaregiverInterventionOptions, { availability: 'AVAILABLE' }>['options'] = [];
      let hasUnverifiedEligibility = false;
      for (const released of included) {
        const ref = { id: released.definitionId, version: released.definitionVersion, contentHash: released.contentHash };
        const decision = await previewCurrentInterventionEligibilityInTransaction(
          client, { ...input, familyId, definition: ref }, productionInterventionOwnerAdapters,
        );
        if (!decision.allowed) {
          hasUnverifiedEligibility ||= decision.blockers.some((blocker) => blocker.state === 'UNKNOWN');
          continue;
        }
        const definition = await getExactInterventionDefinition(client, ref);
        if (definition === null) throw new Error('ELIGIBLE_INTERVENTION_DEFINITION_MISSING');
        options.push({
          definitionId: definition.id,
          definitionVersion: definition.version,
          contentHash: definition.contentHash,
          interventionCode: definition.interventionCode,
          rationale: definition.semantic.rationale,
        });
      }
      if (options.length > 0) {
        return { ...base, goal: goalRef, availability: 'AVAILABLE', reasonCode: null, options };
      }
      if (hasUnverifiedEligibility) return unavailable('ELIGIBILITY_UNVERIFIED', goalRef);
      return { ...base, goal: goalRef, availability: 'NONE_ELIGIBLE', reasonCode: 'ELIGIBILITY_BLOCKED', options: [] };
    },
  ).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === '40001') {
      throw Object.assign(new Error('STALE_CASE_VERSION'), { code: 'STALE_CASE_VERSION', statusCode: 409 });
    }
    throw error;
  });
}
