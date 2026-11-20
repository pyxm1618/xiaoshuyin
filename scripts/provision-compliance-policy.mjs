#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BUNDLE_DIRECTORY = 'scripts/compliance-policy-bundles';
const POLICY_FIELDS = {
  featureCode: 'feature_code',
  featureContractRevision: 'feature_contract_revision',
  policyVersion: 'policy_version',
  anthropomorphicApplicability: 'anthropomorphic_applicability',
  minorAccessRule: 'minor_access_rule',
  aiDisclosureRule: 'ai_disclosure_rule',
  generatedContentLabelRule: 'generated_content_label_rule',
  usageReminderRule: 'usage_reminder_rule',
  decisionBasis: 'decision_basis',
  reviewEvidenceRef: 'review_evidence_ref',
};
const BUNDLE_FIELDS = [
  ...Object.keys(POLICY_FIELDS), 'expectedPreviousVersion', 'effectiveFrom', 'publicationSourceRef',
];

function fail(code) {
  throw new Error(code);
}

function validateBundle(bundle, source) {
  const positiveVersion = (value) => Number.isInteger(value) && value >= 1 && value <= 2147483647;
  const reviewedText = (value, limit) =>
    typeof value === 'string' && value.trim().length > 0 && value.length <= limit && !value.includes('\0');
  const rule = (value) => value === 'BASELINE' || value === 'REQUIRED';
  const timestamp = (value) =>
    typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;

  if (!bundle || typeof bundle !== 'object' || Object.keys(bundle).length !== BUNDLE_FIELDS.length ||
      !BUNDLE_FIELDS.every((field) => Object.hasOwn(bundle, field))) {
    fail('COMPLIANCE_BUNDLE_INVALID fields');
  }
  if (typeof bundle.featureCode !== 'string' || !/^[A-Z][A-Z0-9_]{2,119}$/.test(bundle.featureCode) ||
      typeof bundle.featureContractRevision !== 'string' ||
      !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(bundle.featureContractRevision) ||
      !positiveVersion(bundle.policyVersion) ||
      !(bundle.expectedPreviousVersion === null || positiveVersion(bundle.expectedPreviousVersion)) ||
      !timestamp(bundle.effectiveFrom) || bundle.publicationSourceRef !== source) {
    fail('COMPLIANCE_BUNDLE_INVALID identity, version, effectiveFrom or publicationSourceRef');
  }
  const applicability = bundle.anthropomorphicApplicability;
  if (!reviewedText(bundle.decisionBasis, 1000) || !reviewedText(bundle.reviewEvidenceRef, 200) ||
      !['REQUIRED', 'NOT_APPLICABLE'].includes(applicability) ||
      !['BASELINE', 'MINORS_BLOCKED'].includes(bundle.minorAccessRule) ||
      !rule(bundle.aiDisclosureRule) || !rule(bundle.generatedContentLabelRule) || !rule(bundle.usageReminderRule) ||
      (applicability === 'REQUIRED' &&
        (bundle.aiDisclosureRule !== 'REQUIRED' || bundle.usageReminderRule !== 'REQUIRED')) ||
      (applicability === 'NOT_APPLICABLE' && bundle.usageReminderRule !== 'BASELINE')) {
    fail('COMPLIANCE_BUNDLE_INVALID rules or review evidence');
  }
}

function loadReleaseBundle(name) {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) fail('COMPLIANCE_BUNDLE_NAME_INVALID');
  const path = `${BUNDLE_DIRECTORY}/${name}.json`;
  const source = `git:${path}`;
  const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  let content;
  try {
    const head = git('rev-parse', '--verify', 'HEAD^{commit}').trim();
    if (!/^100(?:644|755) blob /.test(git('ls-tree', head, '--', path))) {
      fail('COMPLIANCE_BUNDLE_NOT_IN_RELEASE');
    }
    content = git('show', `${head}:${path}`);
  } catch {
    fail('COMPLIANCE_BUNDLE_NOT_IN_RELEASE');
  }
  let bundle;
  try {
    bundle = JSON.parse(content);
  } catch {
    fail('COMPLIANCE_BUNDLE_INVALID JSON');
  }
  validateBundle(bundle, source);
  const canonical = Object.fromEntries(BUNDLE_FIELDS.map((field) => [field, bundle[field]]));
  const digest = createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
  return { ...bundle, publicationSourceRef: `${source}#sha256:${digest}` };
}

async function readVersion(client, bundle) {
  const { rows } = await client.query(`
    SELECT p.*, p.effective_from = $4::timestamptz AS exact_start,
      ARRAY(
        SELECT prev.policy_version
        FROM compliance_feature_policies prev
        WHERE prev.superseded_by_policy_id = p.id
          AND prev.effective_until = p.effective_from
      ) AS previous_versions,
      CASE WHEN p.superseded_by_policy_id IS NULL THEN p.effective_until IS NULL
           ELSE successor.effective_from = p.effective_until
                AND successor.policy_version > p.policy_version
      END AS valid_end
    FROM compliance_feature_policies p
    LEFT JOIN compliance_feature_policies successor ON successor.id = p.superseded_by_policy_id
    WHERE p.feature_code = $1 AND p.feature_contract_revision = $2 AND p.policy_version = $3
  `, [bundle.featureCode, bundle.featureContractRevision, bundle.policyVersion, bundle.effectiveFrom]);
  return rows[0];
}

function matchesBundle(row, bundle) {
  return row.exact_start === true && row.publication_source_ref === bundle.publicationSourceRef &&
    Object.entries(POLICY_FIELDS).every(([field, column]) => row[column] === bundle[field]);
}

function verifyHistory(row, bundle) {
  const previous = row.previous_versions;
  const correctPredecessor = bundle.expectedPreviousVersion === null
    ? previous.length === 0
    : previous.length === 1 && previous[0] === bundle.expectedPreviousVersion;
  if (!correctPredecessor || row.valid_end !== true || !(row.approved_at instanceof Date) ||
      !Number.isFinite(row.approved_at.getTime())) {
    fail('COMPLIANCE_POLICY_READ_BACK_MISMATCH lifecycle');
  }
}

async function provision(client, bundle) {
  const { rows: [role] } = await client.query('SELECT current_user AS name');
  if (role.name !== 'xiaoshuyin_migrator') fail('COMPLIANCE_PROVISIONER_ROLE_REQUIRED');

  await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
  try {
    // Lock before replay lookup, using the same identity and key as migration 011.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1 || chr(31) || $2, 0))',
      [bundle.featureCode, bundle.featureContractRevision]);

    let row = await readVersion(client, bundle);
    const status = row ? 'ALREADY_PROVISIONED' : 'PROVISIONED';
    if (row) {
      if (!matchesBundle(row, bundle)) fail('COMPLIANCE_POLICY_VERSION_PAYLOAD_MISMATCH');
    } else {
      const { rows: [publication] } = await client.query(`
        SELECT app.publish_compliance_feature_policy(
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13
        ) AS id
      `, [
        bundle.featureCode, bundle.featureContractRevision, bundle.expectedPreviousVersion, bundle.policyVersion,
        bundle.anthropomorphicApplicability, bundle.minorAccessRule, bundle.aiDisclosureRule,
        bundle.generatedContentLabelRule, bundle.usageReminderRule, bundle.decisionBasis, bundle.reviewEvidenceRef,
        bundle.effectiveFrom, bundle.publicationSourceRef,
      ]);
      row = await readVersion(client, bundle);
      if (!row || row.id !== publication.id || !matchesBundle(row, bundle) || row.effective_until !== null) {
        fail('COMPLIANCE_POLICY_READ_BACK_MISMATCH publication');
      }
    }
    verifyHistory(row, bundle);
    await client.query('COMMIT');
    return {
      status,
      policyId: row.id,
      featureCode: row.feature_code,
      featureContractRevision: row.feature_contract_revision,
      policyVersion: row.policy_version,
      previousVersion: bundle.expectedPreviousVersion,
      effectiveFrom: bundle.effectiveFrom,
      approvedAt: row.approved_at.toISOString(),
      publicationSourceRef: row.publication_source_ref,
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function main() {
  const [name, ...extra] = process.argv.slice(2);
  if (!name || extra.length) fail('USAGE node scripts/provision-compliance-policy.mjs <bundle-name>');
  const bundle = loadReleaseBundle(name);
  if (!process.env.MIGRATION_DATABASE_URL) fail('MIGRATION_DATABASE_URL_REQUIRED');
  const client = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  try {
    await client.connect();
    console.log(JSON.stringify(await provision(client, bundle)));
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  // Keep database detail, credentials and bundle contents out of deployment logs.
  const message = error.message ?? '';
  const safeMessage = /^(?:COMPLIANCE_[A-Z_]+(?: [A-Za-z, _]+)?|MIGRATION_DATABASE_URL_REQUIRED|USAGE node scripts\/provision-compliance-policy\.mjs <bundle-name>)$/;
  console.error(safeMessage.test(message) ? message : `COMPLIANCE_PROVISIONING_FAILED (${error.code ?? 'INTERNAL'})`);
  process.exitCode = 1;
});
