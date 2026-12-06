import type { Tx } from './repository.js';

export interface InterventionProtectedActorBinding {
  readonly accountId: string;
  readonly personId: string;
  readonly familyId: string;
}

/**
 * Pin the exact authorized actor binding for a protected intervention
 * decision. Every row lock is NOWAIT: a concurrent membership or identity
 * change either commits before this point (and is observed by these reads) or
 * fails the protected use closed instead of evaluating a stale actor.
 *
 * Account status is deliberately not read here. The ordinary app role has no
 * Account visibility, and G1 re-verifies the ACTIVE account under its own
 * SECURITY DEFINER owner lock.
 */
export async function pinInterventionProtectedActorBinding(
  tx: Tx,
  binding: InterventionProtectedActorBinding
): Promise<boolean> {
  const person = await tx.query<{ id: string; account_id: string | null }>(
    'SELECT id, account_id FROM persons WHERE id = $1 FOR SHARE NOWAIT',
    [binding.personId]
  );
  if (person.rows.length !== 1 || person.rows[0]!.account_id !== binding.accountId) {
    return false;
  }

  const family = await tx.query<{ id: string }>(
    'SELECT id FROM families WHERE id = $1 FOR SHARE NOWAIT',
    [binding.familyId]
  );
  if (family.rows.length !== 1) return false;

  const membership = await tx.query<{ person_id: string }>(
    'SELECT person_id FROM family_members WHERE family_id = $1 AND person_id = $2 FOR SHARE NOWAIT',
    [binding.familyId, binding.personId]
  );
  return membership.rows.length === 1;
}
