import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Client } from 'pg';
import { expect, it } from 'vitest';
import { createServerFeatureDescriptor, evaluateCompliance } from '@xiaoshuyin/compliance';
import { loadCompliancePolicySnapshot } from '../../packages/compliance/src/feature-policy-repository.js';

const root = fileURLToPath(new URL('../..', import.meta.url));
const fixture = JSON.parse(readFileSync(join(root, 'tests/fixtures/compliance-policy/c1-fixture.json'), 'utf8'));
const script = 'scripts/provision-compliance-policy.mjs';
const fixturePath = 'scripts/compliance-policy-bundles/c1-fixture.json';

function databaseUrl(env: string, database: string) {
  const url = new URL(process.env[env]!);
  url.pathname = '/' + database;
  return url.href;
}

it('provisions reviewed artifacts on a clean database, verifies replay and rolls back failed read-back', async () => {
  const checkout = mkdtempSync(join(tmpdir(), 'xiaoshuyin-c1-'));
  const database = 'xiaoshuyin_c1_' + process.pid + '_' + Date.now();
  const admin = new Client({ connectionString: process.env.TEST_ADMIN_DATABASE_URL });
  let migrator: Client | undefined;
  let runtime: Client | undefined;
  let createdDatabase = false;
  const migrationUrl = databaseUrl('MIGRATION_DATABASE_URL', database);
  const runtimeUrl = databaseUrl('DATABASE_URL', database);
  const descriptor = createServerFeatureDescriptor({ ...fixture, capabilityLabel: 'C1 test-only capability' });

  function git(...args: string[]) {
    execFileSync('git', ['-C', checkout, ...args], { stdio: 'pipe' });
  }

  function commitBundle(overrides: Record<string, unknown>) {
    writeFileSync(join(checkout, fixturePath), JSON.stringify({ ...fixture, ...overrides }));
    git('add', '--', fixturePath);
    git('-c', 'user.name=C1 Test', '-c', 'user.email=c1@example.test', '-c', 'commit.gpgsign=false',
      '-c', 'core.hooksPath=/dev/null', 'commit', '--allow-empty', '-m', 'Review test bundle');
  }

  function provision(name = 'c1-fixture', url = migrationUrl) {
    return spawnSync(process.execPath, [join(checkout, script), name], {
      encoding: 'utf8', timeout: 10_000, env: { ...process.env, MIGRATION_DATABASE_URL: url },
    });
  }

  function success(result: ReturnType<typeof provision>) {
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    return JSON.parse(result.stdout);
  }

  function failure(result: ReturnType<typeof provision>, code: string) {
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(code);
  }

  try {
    await admin.connect();
    await admin.query(`CREATE DATABASE "${database}" OWNER xiaoshuyin_migrator`);
    createdDatabase = true;
    const migrate = () => execFileSync(process.execPath, [join(root, 'scripts/db-migrate.mjs')], {
      encoding: 'utf8', timeout: 120_000, env: { ...process.env, MIGRATION_DATABASE_URL: migrationUrl },
    });
    expect(migrate()).toMatch(/Migration complete: [1-9]\d* new, 0 previously applied/);
    expect(migrate()).toMatch(/Migration complete: 0 new, [1-9]\d* previously applied/);

    mkdirSync(join(checkout, 'scripts/compliance-policy-bundles'), { recursive: true });
    copyFileSync(join(root, script), join(checkout, script));
    symlinkSync(join(root, 'node_modules'), join(checkout, 'node_modules'), 'dir');
    git('init', '-q');
    commitBundle({});

    migrator = new Client({ connectionString: migrationUrl });
    runtime = new Client({ connectionString: runtimeUrl });
    await Promise.all([migrator.connect(), runtime.connect()]);
    const lookup = () => drizzle(runtime!).transaction((tx) => loadCompliancePolicySnapshot(tx, descriptor));
    const policies = async () => (await migrator!.query(
      'SELECT * FROM compliance_feature_policies WHERE feature_code = $1 ORDER BY policy_version',
      [fixture.featureCode],
    )).rows;
    const initial = await lookup();
    const evaluate = (candidatePolicies: typeof initial.policies) => evaluateCompliance({
      feature: descriptor, evaluatedAt: initial.evaluatedAt, candidatePolicies,
      actor: null, person: null, personProcessingRequired: false, currentNoticeHash: 'fixture',
    });
    expect(evaluate(initial.policies)).toMatchObject({ gate: 'BLOCK', reasonCode: 'COMPLIANCE_POLICY_MISSING' });
    failure(provision('../c1-fixture'), 'COMPLIANCE_BUNDLE_NAME_INVALID');
    writeFileSync(join(checkout, 'scripts/compliance-policy-bundles/uncommitted.json'), JSON.stringify(fixture));
    failure(provision('uncommitted'), 'COMPLIANCE_BUNDLE_NOT_IN_RELEASE');
    failure(provision('c1-fixture', runtimeUrl), 'COMPLIANCE_PROVISIONER_ROLE_REQUIRED');
    await expect(runtime.query('INSERT INTO compliance_feature_policies DEFAULT VALUES')).rejects.toMatchObject({ code: '42501' });

    await expect(runtime.query(`
      SELECT app.publish_compliance_feature_policy(
        $1, 'v1', NULL, 1, 'NOT_APPLICABLE', 'BASELINE', 'BASELINE',
        'BASELINE', 'BASELINE', 'fixture', 'fixture', now(), 'fixture'
      )
    `, [fixture.featureCode])).rejects.toMatchObject({ code: '42501' });

    // A working-tree substitution must not change the reviewed HEAD artifact.
    writeFileSync(join(checkout, fixturePath), JSON.stringify({ ...fixture, minorAccessRule: 'MINORS_BLOCKED' }));
    const first = success(provision());
    expect(first).toMatchObject({ status: 'PROVISIONED', policyVersion: 1 });
    const history = await policies();
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      id: first.policyId, decision_basis: fixture.decisionBasis, review_evidence_ref: fixture.reviewEvidenceRef,
      publication_source_ref: first.publicationSourceRef, effective_until: null, superseded_by_policy_id: null,
    });
    expect(first.publicationSourceRef).toMatch(/^git:scripts\/compliance-policy-bundles\/c1-fixture\.json#sha256:[a-f0-9]{64}$/);
    const loaded = (await lookup()).policies;
    expect(loaded).toEqual([{
      policyId: first.policyId, featureCode: fixture.featureCode, featureContractRevision: 'v1', policyVersion: 1,
      anthropomorphicApplicability: 'NOT_APPLICABLE', minorAccessRule: 'BASELINE', aiDisclosureRule: 'BASELINE',
      generatedContentLabelRule: 'BASELINE', usageReminderRule: 'BASELINE', effectiveFrom: fixture.effectiveFrom,
      effectiveUntil: null,
    }]);
    expect(evaluate([loaded[0]!, loaded[0]!])).toMatchObject({ gate: 'BLOCK', reasonCode: 'COMPLIANCE_POLICY_AMBIGUOUS' });
    expect(success(provision())).toEqual({ ...first, status: 'ALREADY_PROVISIONED' });
    expect(await policies()).toEqual(history);

    commitBundle({ minorAccessRule: 'MINORS_BLOCKED' });
    failure(provision(), 'COMPLIANCE_POLICY_VERSION_PAYLOAD_MISMATCH');
    commitBundle({ reviewEvidenceRef: '' });
    failure(provision(), 'COMPLIANCE_BUNDLE_INVALID');
    const next = { policyVersion: 2, expectedPreviousVersion: 1, effectiveFrom: '2026-01-02T00:00:00.000Z' };
    commitBundle({ ...next, expectedPreviousVersion: 9 });
    failure(provision(), 'COMPLIANCE_POLICY_STALE');
    expect(await policies()).toEqual(history);

    // Mutate the inserted row before storage. The publish function returns an
    // id successfully, then authoritative read-back must abort both writes.
    await migrator.query(`
      CREATE FUNCTION c1_test_change_source() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN NEW.publication_source_ref := 'fixture:unexpected'; RETURN NEW; END $$;
      CREATE TRIGGER c1_test_change_source BEFORE INSERT ON compliance_feature_policies
        FOR EACH ROW EXECUTE FUNCTION c1_test_change_source();
    `);
    commitBundle(next);
    failure(provision(), 'COMPLIANCE_POLICY_READ_BACK_MISMATCH');
    expect(await policies()).toEqual(history);
    await migrator.query('DROP TRIGGER c1_test_change_source ON compliance_feature_policies');

    const second = success(provision());
    expect(second).toMatchObject({ status: 'PROVISIONED', policyVersion: 2 });
    expect(await policies()).toMatchObject([
      { id: first.policyId, effective_until: new Date(next.effectiveFrom), superseded_by_policy_id: second.policyId },
      { id: second.policyId, effective_until: null, superseded_by_policy_id: null },
    ]);
    expect((await lookup()).policies).toEqual([
      { ...loaded[0], policyId: second.policyId, policyVersion: 2, effectiveFrom: next.effectiveFrom },
    ]);
    commitBundle({});
    expect(success(provision())).toEqual({ ...first, status: 'ALREADY_PROVISIONED' });
  } finally {
    await Promise.all([migrator?.end(), runtime?.end()]);
    if (createdDatabase) await admin.query(`DROP DATABASE "${database}"`);
    await admin.end();
    rmSync(checkout, { recursive: true });
  }
}, 120_000);
