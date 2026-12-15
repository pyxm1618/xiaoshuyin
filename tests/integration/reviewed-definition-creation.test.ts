import { afterAll, expect, it, vi } from 'vitest';
import { admin, closePools, creation, pool, successor } from '../support/reviewed-definition.js';
afterAll(closePools);

it('ties the new receipt to the actual first insert and keeps it private', async () => {
  const { submit, author } = await creation();
  const row = await submit();
  expect((await submit()).id).toBe(row.id);
  await expect(submit(false)).rejects.toThrow();
  expect(
    (
      await admin.query('SELECT author_account FROM app.definition_creation WHERE definition_id=$1', [
        row.id,
      ])
    ).rows
  ).toEqual([{ author_account: author.accountId }]);
  await expect(pool.query('SELECT * FROM app.definition_creation')).rejects.toMatchObject({
    code: '42501',
  });
});

it('ordinary writes and replay need no key and cannot be upgraded by replay', async () => {
  const { submit } = await creation();
  const protectedWrite = await creation();
  vi.stubEnv('PROFESSIONAL_KNOWLEDGE_COMMIT_KEY', '');
  try {
    const row = await submit(false);
    expect((await submit(false)).id).toBe(row.id);
    await expect(submit()).rejects.toThrow();
    await expect(protectedWrite.submit()).rejects.toThrow();
    expect(
      (
        await admin.query('SELECT id FROM intervention_definitions WHERE intervention_code=$1', [
          protectedWrite.command.interventionCode,
        ])
      ).rowCount
    ).toBe(0);
    expect(
      (await admin.query('SELECT * FROM app.definition_creation WHERE definition_id=$1', [row.id])).rowCount
    ).toBe(0);
  } finally {
    vi.unstubAllEnvs();
  }
});

it.each([true, false])('preserves predecessor history with protected=%s', async (protectedWrite) => {
  const { submit, author } = await creation();
  const first = await submit(protectedWrite);
  const second = await successor(first, author, protectedWrite);
  expect(second.supersedesId).toBe(first.id);
  expect(
    (
      await admin.query('SELECT definition_state,content_hash FROM intervention_definitions WHERE id=$1', [
        first.id,
      ])
    ).rows
  ).toEqual([{ definition_state: 'SUPERSEDED', content_hash: first.contentHash }]);
  expect(
    (await admin.query('SELECT * FROM app.definition_creation WHERE definition_id=$1', [second.id]))
      .rowCount
  ).toBe(protectedWrite ? 1 : 0);
});

it('refuses a revoked creator without leaving a row', async () => {
  const { submit, author, command } = await creation();
  await admin.query("UPDATE accounts SET status='DISABLED' WHERE id=$1", [author.accountId]);
  await expect(submit()).rejects.toThrow();
  expect(
    (
      await admin.query('SELECT * FROM intervention_definitions WHERE intervention_code=$1', [
        command.interventionCode,
      ])
    ).rowCount
  ).toBe(0);
});
