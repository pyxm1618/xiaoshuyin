import type { PoolClient } from 'pg';
import { measureContinuousUsage } from '../../../../../packages/compliance/src/continuous-usage.js';
import { assertIdentityContextMatches } from '../db/tx.js';

interface UsageActor {
  readonly accountId: string;
  readonly personId: string;
}

interface UsageEpisodeScope {
  readonly policyApplicabilityContext: string;
  readonly episodeId: string;
}

/** The internal observer owns these identities and certifies both interval endpoints. */
interface CertifiedUsageObservation extends UsageEpisodeScope {
  readonly personId: string;
  readonly observationId: string;
  readonly startMs: number;
  readonly endMs: number;
}

type EpisodeKey = [personId: string, policyApplicabilityContext: string, episodeId: string];

async function lockUsageEpisode(
  tx: PoolClient,
  actor: UsageActor,
  scope: UsageEpisodeScope,
): Promise<EpisodeKey> {
  await assertIdentityContextMatches(tx, { ...actor, purpose: 'FAMILY_MANAGEMENT' });
  if (scope.policyApplicabilityContext.trim() === '') {
    throw new Error('A4003_POLICY_APPLICABILITY_CONTEXT_REQUIRED');
  }
  // Reads following the lock must see the last committing writer's observations.
  const { rows: [isolation] } = await tx.query<{ transaction_isolation: string }>(
    'SHOW transaction_isolation',
  );
  if (isolation?.transaction_isolation !== 'read committed') {
    throw new Error('A4003_USAGE_REQUIRES_READ_COMMITTED');
  }
  const key: EpisodeKey = [actor.personId, scope.policyApplicabilityContext, scope.episodeId];
  await tx.query(
    `SELECT pg_advisory_xact_lock(hashtextextended(
       jsonb_build_array('a4003-usage', $1::uuid, $2::text, $3::uuid)::text, 0
     ))`,
    key,
  );
  return key;
}

async function measureStoredUsage(tx: PoolClient, key: EpisodeKey) {
  const { rows } = await tx.query<{ start_ms: string; end_ms: string }>(
    `SELECT start_ms, end_ms FROM app.a4003_usage_observations
      WHERE person_id = $1 AND policy_applicability_context = $2 AND episode_id = $3`,
    key,
  );
  return measureContinuousUsage(rows.map(({ start_ms, end_ms }) => ({
    startMs: Number(start_ms), endMs: Number(end_ms),
  })));
}

async function readPendingMilestones(tx: PoolClient, key: EpisodeKey): Promise<number[]> {
  const { rows } = await tx.query<{ milestone: number }>(
    `SELECT milestone FROM app.a4003_usage_reminders
      WHERE person_id = $1 AND policy_applicability_context = $2 AND episode_id = $3
      ORDER BY milestone`,
    key,
  );
  return rows.map(({ milestone }) => milestone);
}

/** Call within the authenticated identity transaction. */
export async function readA4003Usage(
  tx: PoolClient,
  actor: UsageActor,
  scope: UsageEpisodeScope,
) {
  const key = await lockUsageEpisode(tx, actor, scope);
  const usage = await measureStoredUsage(tx, key);
  return { ...usage, pendingMilestones: await readPendingMilestones(tx, key) };
}

/** Call within the authenticated identity transaction using a server-certified observation. */
export async function recordCertifiedA4003Observation(
  tx: PoolClient,
  actor: UsageActor,
  observation: CertifiedUsageObservation,
) {
  if (observation.personId !== actor.personId) {
    throw new Error('A4003_OBSERVATION_PERSON_MISMATCH');
  }
  measureContinuousUsage([observation]);

  const key = await lockUsageEpisode(tx, actor, observation);
  const observationKey = [...key, observation.observationId];
  const inserted = await tx.query(
    `INSERT INTO app.a4003_usage_observations
       (person_id, policy_applicability_context, episode_id, observation_id, start_ms, end_ms)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT DO NOTHING`,
    [...observationKey, observation.startMs, observation.endMs],
  );
  if (inserted.rowCount === 0) {
    const { rows: [prior] } = await tx.query<{ start_ms: string; end_ms: string }>(
      `SELECT start_ms, end_ms FROM app.a4003_usage_observations
        WHERE person_id = $1 AND policy_applicability_context = $2 AND episode_id = $3
          AND observation_id = $4`,
      observationKey,
    );
    if (prior?.start_ms !== String(observation.startMs) || prior.end_ms !== String(observation.endMs)) {
      throw new Error('A4003_OBSERVATION_ID_CONFLICT');
    }
  }

  const usage = await measureStoredUsage(tx, key);
  await tx.query(
    `INSERT INTO app.a4003_usage_reminders
       (person_id, policy_applicability_context, episode_id, milestone)
     SELECT $1, $2, $3, ordinal
       FROM generate_series(
         (SELECT COALESCE(MAX(milestone), 0) + 1 FROM app.a4003_usage_reminders
           WHERE person_id = $1 AND policy_applicability_context = $2 AND episode_id = $3),
         $4::integer
       ) AS ordinal`,
    [...key, usage.exceededThrough],
  );
  return { ...usage, pendingMilestones: await readPendingMilestones(tx, key) };
}
