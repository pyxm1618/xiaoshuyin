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

type UsageScopeKey = [personId: string, policyApplicabilityContext: string];
type EpisodeKey = [...UsageScopeKey, episodeId: string];

async function lockUsageScope(
  tx: PoolClient,
  actor: UsageActor,
  policyApplicabilityContext: string,
): Promise<UsageScopeKey> {
  await assertIdentityContextMatches(tx, { ...actor, purpose: 'FAMILY_MANAGEMENT' });
  if (policyApplicabilityContext.trim() === '') {
    throw new Error('A4003_POLICY_APPLICABILITY_CONTEXT_REQUIRED');
  }
  // Reads after either lock must see the last committing writer's state.
  const { rows: [isolation] } = await tx.query<{ transaction_isolation: string }>(
    'SHOW transaction_isolation',
  );
  if (isolation?.transaction_isolation !== 'read committed') {
    throw new Error('A4003_USAGE_REQUIRES_READ_COMMITTED');
  }

  const key: UsageScopeKey = [actor.personId, policyApplicabilityContext];
  await tx.query(
    `SELECT pg_advisory_xact_lock(hashtextextended(
       jsonb_build_array('a4003-usage-scope', $1::uuid, $2::text)::text, 0
     ))`,
    key,
  );
  return key;
}

// Acquire the Person/applicability lock before the 046 accounting lock.
async function lockUsageEpisode(tx: PoolClient, key: EpisodeKey): Promise<void> {
  await tx.query(
    `SELECT pg_advisory_xact_lock(hashtextextended(
       jsonb_build_array('a4003-usage', $1::uuid, $2::text, $3::uuid)::text, 0
     ))`,
    key,
  );
}

async function findOpenUsageEpisode(tx: PoolClient, key: UsageScopeKey) {
  const { rows: [episode] } = await tx.query<{ episode_id: string }>(
    `SELECT episode_id FROM app.a4003_usage_episodes
      WHERE person_id = $1 AND policy_applicability_context = $2 AND ended_at IS NULL`,
    key,
  );
  return episode?.episode_id;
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

async function readEpisodeUsage(tx: PoolClient, key: EpisodeKey) {
  const usage = await measureStoredUsage(tx, key);
  return { ...usage, pendingMilestones: await readPendingMilestones(tx, key) };
}

/** Call in the authenticated identity transaction with a server-resolved applicability context. */
export async function enterA4003UsageEpisode(
  tx: PoolClient,
  actor: UsageActor,
  policyApplicabilityContext: string,
) {
  const scope = await lockUsageScope(tx, actor, policyApplicabilityContext);
  let episodeId = await findOpenUsageEpisode(tx, scope);
  if (episodeId === undefined) {
    const { rows: [opened] } = await tx.query<{ episode_id: string }>(
      `INSERT INTO app.a4003_usage_episodes (person_id, policy_applicability_context)
       VALUES ($1, $2) RETURNING episode_id`,
      scope,
    );
    if (!opened) throw new Error('A4003_USAGE_EPISODE_CREATE_FAILED');
    episodeId = opened.episode_id;
  }

  const key: EpisodeKey = [...scope, episodeId];
  await lockUsageEpisode(tx, key);
  return { episodeId, ...await readEpisodeUsage(tx, key) };
}

/** Read the existing open episode without creating one. */
export async function readOpenA4003UsageEpisode(
  tx: PoolClient,
  actor: UsageActor,
  policyApplicabilityContext: string,
) {
  const scope = await lockUsageScope(tx, actor, policyApplicabilityContext);
  const episodeId = await findOpenUsageEpisode(tx, scope);
  if (episodeId === undefined) return null;

  const key: EpisodeKey = [...scope, episodeId];
  await lockUsageEpisode(tx, key);
  return { episodeId, ...await readEpisodeUsage(tx, key) };
}

/** Close only the exact episode explicitly ended by the authenticated Person. */
export async function endA4003UsageEpisode(
  tx: PoolClient,
  actor: UsageActor,
  scope: UsageEpisodeScope,
) {
  const key: EpisodeKey = [...await lockUsageScope(tx, actor, scope.policyApplicabilityContext), scope.episodeId];
  await lockUsageEpisode(tx, key);
  const { rows: [ended] } = await tx.query<{ episode_id: string; ended_at: Date }>(
    `UPDATE app.a4003_usage_episodes SET ended_at = clock_timestamp()
      WHERE person_id = $1 AND policy_applicability_context = $2 AND episode_id = $3
        AND ended_at IS NULL
      RETURNING episode_id, ended_at`,
    key,
  );
  if (ended) return { episodeId: ended.episode_id, endedAt: ended.ended_at };

  const { rows: [prior] } = await tx.query<{ episode_id: string; ended_at: Date }>(
    `SELECT episode_id, ended_at FROM app.a4003_usage_episodes
      WHERE person_id = $1 AND policy_applicability_context = $2 AND episode_id = $3
        AND ended_at IS NOT NULL`,
    key,
  );
  if (!prior) throw new Error('A4003_USAGE_EPISODE_NOT_FOUND');
  return { episodeId: prior.episode_id, endedAt: prior.ended_at };
}

/** Call within the authenticated identity transaction. Closed and pre-061 usage remains readable. */
export async function readA4003Usage(
  tx: PoolClient,
  actor: UsageActor,
  scope: UsageEpisodeScope,
) {
  const key: EpisodeKey = [...await lockUsageScope(tx, actor, scope.policyApplicabilityContext), scope.episodeId];
  await lockUsageEpisode(tx, key);
  return readEpisodeUsage(tx, key);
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

  const scope = await lockUsageScope(tx, actor, observation.policyApplicabilityContext);
  const key: EpisodeKey = [...scope, observation.episodeId];
  await lockUsageEpisode(tx, key);
  // An existing managed episode must match its assigned scope and still be open.
  // Legacy certified observations have no managed episode row to adopt.
  const { rows: [episode] } = await tx.query<{ policy_applicability_context: string; ended_at: Date | null }>(
    `SELECT policy_applicability_context, ended_at FROM app.a4003_usage_episodes
      WHERE person_id = $1 AND episode_id = $2`,
    [actor.personId, observation.episodeId],
  );
  if (episode && episode.policy_applicability_context !== observation.policyApplicabilityContext) {
    throw new Error('A4003_USAGE_EPISODE_SCOPE_MISMATCH');
  }
  if (episode?.ended_at) throw new Error('A4003_USAGE_EPISODE_CLOSED');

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

type CreatedReminder = Readonly<{
  episodeId: string;
  milestone: number;
  createdAt: string;
  episodeState: 'OPEN' | 'ENDED' | 'UNVERIFIED';
}>;

/** Internal creation facts only. Neither delivery nor display can be inferred.
 * Iterate within one authenticated transaction. Never export the cursor. */
export async function* readCreatedA4003ReminderBatches(
  tx: PoolClient, actor: UsageActor, policyApplicabilityContext: string,
): AsyncGenerator<readonly CreatedReminder[]> {
  const identity = { accountId: actor.accountId, personId: actor.personId };
  const key = await lockUsageScope(tx, identity, policyApplicabilityContext);
  const { rows: [scope] } = await tx.query<{ xid: string }>('SELECT pg_current_xact_id()::text AS xid');
  if (!scope) throw new Error('A4003_REMINDER_TRANSACTION_REQUIRED');
  let cursor: CreatedReminder | undefined;
  for (;;) {
    if (cursor) await assertIdentityContextMatches(tx, { ...identity, purpose: 'FAMILY_MANAGEMENT' });
    const { rows: [current] } = await tx.query<{ valid: boolean }>(
      'SELECT pg_current_xact_id() = $1::xid8 AS valid', [scope.xid],
    );
    if (!current?.valid) throw new Error('A4003_REMINDER_TRANSACTION_CHANGED');
    const result: { rows: CreatedReminder[] } = await tx.query<CreatedReminder>(
      `SELECT r.episode_id AS "episodeId", r.milestone,
              to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
              CASE WHEN e.episode_id IS NULL THEN 'UNVERIFIED'
                   WHEN e.ended_at IS NULL THEN 'OPEN' ELSE 'ENDED' END AS "episodeState"
         FROM app.a4003_usage_reminders r
         LEFT JOIN app.a4003_usage_episodes e
           USING (person_id, policy_applicability_context, episode_id)
        WHERE r.person_id=$1 AND r.policy_applicability_context=$2
          AND ($3::timestamptz IS NULL OR (r.created_at,r.episode_id,r.milestone) >
               ($3::timestamptz,$4::uuid,$5::integer))
        ORDER BY r.created_at,r.episode_id,r.milestone LIMIT 20`,
      [...key, cursor?.createdAt ?? null, cursor?.episodeId ?? null, cursor?.milestone ?? null],
    );
    if (!result.rows.length) return;
    // Copy before yielding so mutation of a returned item cannot skip a page.
    cursor = { ...result.rows[result.rows.length - 1]! };
    const lastBatch = result.rows.length < 20;
    yield result.rows;
    if (lastBatch) return;
  }
}
