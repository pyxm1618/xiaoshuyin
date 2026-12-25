#!/usr/bin/env node
/**
 * verify-all.mjs — T068 full regression against plan.md §Verification Plan.
 *
 * Runs all 26 Verification Plan rows ONE BY ONE and records REAL command output
 * (exit code, duration, stdout/stderr) into tests/evidence/verify-all.log when
 * invoked with `--archive`. Without the flag it only prints to stdout, so the
 * same command can be re-run on the Final Head without dirtying the tree.
 *
 * plan.md references several test filenames that were consolidated during
 * implementation (me.test.ts, cardinality.test.ts, consent-chain.test.ts,
 * consent-binding.test.ts, profiles.test.ts, rls-transaction.test.ts,
 * age-band-source.test.ts). Those rows are NOT silently skipped: they are
 * marked MAPPED and executed against the real test files that cover the same
 * acceptance item. FR-002 platform authenticity is explicitly NOT VERIFIED.
 *
 * Run: bun run verify-all -- --archive
 */

import { spawnSync } from 'node:child_process';
import { constants, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkoutIdentity, partitionTests, readCaseInventory, readConditionalSkips, readShardReports,
  trackedTestFiles, validateReport, verifyInventoryBaseline,
} from './g1-evidence.mjs';
import { runVerificationCommand } from './verification-command.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ARCHIVE = process.argv.includes('--archive');
const EXECUTION_EVIDENCE =
  resolve(process.env['COVERAGE_EXECUTION_EVIDENCE'] ??
    join(os.tmpdir(), `xiaoshuyin-vitest-results-${process.pid}.json`));
const lines = [];
let pass = 0;
let fail = 0;
let notVerified = 0;
let blocked = 0;
let provenanceOk = true;

function log(line = '') {
  console.log(line);
  if (ARCHIVE) lines.push(line);
}

/** Keep committed evidence free of host-specific absolute paths. */
function sanitize(value) {
  const home = process.env['HOME'] ?? '';
  const host = os.hostname();
  let out = value;
  if (ROOT) out = out.split(ROOT).join('<repo>');
  if (home) out = out.split(home).join('~');
  if (host) out = out.split(host).join('<host>');
  out = out.replace(/"pid":\d+/g, '"pid":<pid>');
  out = out.replace(/xiaoshuyin_evidence_\d+/g, 'xiaoshuyin_evidence_<tmp>');
  return out;
}

function runCommand(label, exec, args, { env, timeout, cwd = ROOT } = {}) {
  return runVerificationCommand(exec, args, {
    label, cwd, timeout,
    env: env ? { ...process.env, ...env } : process.env,
    log: (line) => log(sanitize(line)),
  });
}

async function executeG1(identity) {
  if (!identity) throw new Error('Canonical checkout identity unavailable');
  const files = trackedTestFiles(ROOT);
  const skips = readConditionalSkips();
  const casesByFile = readCaseInventory(ROOT, files);
  const baseline = verifyInventoryBaseline(ROOT, identity, casesByFile);
  log(`[G1 全量测试套件] inventory baseline: ${baseline}`);
  if (process.env['G1_ARTIFACT_DIRECTORY']) {
    if (process.env['G1_MATRIX_RESULT'] !== 'success' || process.env['G1_DOWNLOAD_RESULT'] !== 'success') {
      throw new Error('G1 shard matrix or current-attempt artifact download did not succeed');
    }
    const shards = partitionTests(files, Number(process.env['G1_SHARD_COUNT']));
    const report = readShardReports(process.env['G1_ARTIFACT_DIRECTORY'], ROOT, shards, skips, identity, casesByFile);
    const counts = validateReport(report, ROOT, files, skips, casesByFile);
    writeFileSync(EXECUTION_EVIDENCE, JSON.stringify(report), { flag: 'wx' });
    log(`[G1 全量测试套件] reconciled ${shards.length} shards, ${files.size} files, ${counts.passed} passed, ${counts.skipped} conditional skips`);
    return 0;
  }
  if (process.env['GITHUB_ACTIONS'] === 'true') {
    throw new Error('Formal G1 artifact directory is required in GitHub Actions');
  }
  const scratch = mkdtempSync(join(dirname(EXECUTION_EVIDENCE), 'g1-'));
  const rawReport = join(scratch, 'vitest-results.json');
  const code = await runCommand('G1 全量测试套件', 'bunx', [
    'vitest', 'run', '--allowOnly=false', '--retry=0',
    '--reporter=verbose', '--reporter=json', `--outputFile.json=${rawReport}`,
  ], { timeout: 1_800_000, env: { COVERAGE_EXECUTION_EVIDENCE: rawReport } });
  if (code !== 0) return code;
  const counts = validateReport(JSON.parse(readFileSync(rawReport, 'utf8')), ROOT, files, skips, casesByFile);
  log(`[G1 全量测试套件] reconciled ${counts.passed} passed, ${counts.skipped} conditional skips`);
  copyFileSync(rawReport, EXECUTION_EVIDENCE, constants.COPYFILE_EXCL);
  return 0;
}

const V = (files) => ['bunx', ['vitest', 'run', ...files]];

/** 26 rows of plan.md §Verification Plan, in order. */
const rows = [
  {
    req: 'FR-001 / 场景 1（Account / Person 分离，GET /me）',
    plan: 'bun run vitest run tests/integration/me.test.ts',
    exec: 'bunx', args: ['vitest', 'run', 'tests/integration/auth.test.ts', 'tests/db/schema-structure.test.ts'],
    map: 'MAPPED', reason: 'me.test.ts 未落地；登录响应契约与 Account/Person 列结构由 auth.test.ts + schema-structure.test.ts 覆盖',
    expected: '200；account 与自身 person 存在；openid 不出现',
  },
  {
    req: 'FR-002 / U01（微信登录建立 Account 与 Person）',
    plan: 'bun run vitest run tests/integration/auth.test.ts',
    exec: 'bunx', args: ['vitest', 'run', 'tests/integration/auth.test.ts'],
    map: 'EXACT', expected: '首次登录建 Account+Person；重复登录不新增；logout 后 401',
  },
  {
    req: 'FR-002 平台真实性',
    plan: '—（BLOCKED BY T121–T124：真实平台 / Slice 4 runtime）',
    exec: null, args: [],
    map: 'BLOCKED', blockedBy: 'T121–T124', reason: '真实 code2session 属 §40 Platform 门槛，本 Slice 只验适配器契约；按冻结 Tasks 明确 BLOCKED，不伪造通过',
    expected: '明确记录 BLOCKED（不属于 T001–T120 verified 范围）',
  },
  {
    req: 'FR-005 / 场景 2 / US1（建家庭 + 管理主体 + 幂等）',
    plan: 'bun run vitest run tests/integration/families.test.ts',
    exec: 'bunx', args: ['vitest', 'run', 'tests/integration/families.test.ts', 'tests/integration/idempotency.test.ts'],
    map: 'MAPPED', reason: '幂等重放/409 断言实现阶段落在 idempotency.test.ts 的 FAMILY_CREATE 参数化用例',
    expected: '首次建家庭成功；复用登录 Person；同 key 重放不新增；不同 payload → 409',
  },
  {
    req: 'age_band 来源可接受性（CHK023）',
    plan: 'bun run vitest run tests/domain/age-band-source.test.ts tests/integration/members.test.ts',
    exec: 'bunx', args: ['vitest', 'run', 'tests/domain/provenance.test.ts', 'tests/integration/members.test.ts', 'tests/integration/families.test.ts'],
    map: 'MAPPED', reason: 'age-band-source.test.ts 未落地；来源白名单/逐值来源由 provenance + members + families 覆盖',
    expected: 'ageBandSource 白名单；UNDER_14 只接受 guardian-origin；伪造 providedByPersonId 被忽略',
  },
  {
    req: '“尚无家庭”空态（CHK045）',
    plan: 'bun run vitest run tests/integration/families.test.ts',
    exec: 'bunx', args: ['vitest', 'run', 'tests/integration/families.test.ts', 'tests/integration/consent-request.test.ts'],
    map: 'MAPPED', reason: '空态的第二个端点（consent request 404）由 consent-request.test.ts 覆盖',
    expected: 'GET /families/current 404；POST /compliance/guardian-consents/requests 404；非成员 403',
  },
  {
    req: 'FR-016 / 场景 14 / SC-007（Account ↔ Person 1:1）',
    plan: 'bun run vitest run tests/db/constraints.test.ts',
    exec: 'bunx', args: ['vitest', 'run', 'tests/db/constraints.test.ts'],
    map: 'EXACT', expected: '两个方向写入均抛 unique violation',
  },
  {
    req: 'FR-017 / 场景 11、12 / SC-006（多对多 + 唯一 membership）',
    plan: 'bun run vitest run tests/db/cardinality.test.ts',
    exec: 'bunx', args: ['vitest', 'run', 'tests/db/constraints.test.ts', 'tests/db/schema-structure.test.ts'],
    map: 'MAPPED', reason: 'cardinality.test.ts 未落地；基数与 persons 无 family_id 由 constraints + schema-structure 覆盖',
    expected: '唯一 membership；persons 无 family_id 列；同 Person 可属于多 Family',
  },
  {
    req: 'FR-003 / FR-004 / 场景 3 / SC-008（per-value provenance）',
    plan: 'bun run vitest run tests/domain/provenance.test.ts tests/integration/members.test.ts',
    exec: 'bunx', args: ['vitest', 'run', 'tests/domain/provenance.test.ts', 'tests/integration/members.test.ts'],
    map: 'EXACT', expected: '多来源并存；同源 SUPERSEDED；persons 无 source_kind',
  },
  {
    req: 'FR-008 (a)(b) / 场景 4 / SC-003①（同意前不建正式 child）',
    plan: 'bun run vitest run tests/integration/consent-first.test.ts',
    exec: 'bunx', args: ['vitest', 'run', 'tests/integration/consent-first.test.ts'],
    map: 'EXACT', expected: '403 GUARDIAN_CONSENT_REQUIRED；无 person / profile 落库',
  },
  {
    req: 'D-3.5（结构约束）',
    plan: 'bun run vitest run tests/db/consent-structure.test.ts',
    exec: 'bunx', args: ['vitest', 'run', 'tests/db/consent-structure.test.ts'],
    map: 'EXACT', expected: 'UNDER_14 + consent NULL 的 profile 写入被 CHECK 拒绝',
  },
  {
    req: 'FR-008 (c) / 场景 5 / SC-003③（同意后建档）',
    plan: 'bun run vitest run tests/integration/consent-first.test.ts',
    exec: 'bunx', args: ['vitest', 'run', 'tests/integration/consent-first.test.ts', 'tests/integration/consent-grant.test.ts'],
    map: 'MAPPED', reason: 'grant 响应契约由 consent-grant.test.ts 覆盖，与 consent-first 建档顺序合并验证',
    expected: 'GRANTED 后建档成功；profile 的 guardian/consent 版本一致',
  },
  {
    req: 'FR-010 / 场景 6 / SC-003④（撤回）',
    plan: 'bun run vitest run tests/integration/consent-revoke.test.ts',
    exec: 'bunx', args: ['vitest', 'run', 'tests/integration/consent-revoke.test.ts'],
    map: 'EXACT', expected: 'REVOKED v2、supersedes 指向 v1、profile 指针前移、audit 存在',
  },
  {
    req: 'FR-010 / 版本链结构（GRANTED→REVOKED→GRANTED）',
    plan: 'bun run vitest run tests/db/consent-chain.test.ts',
    exec: 'bunx', args: ['vitest', 'run', 'tests/integration/consent-revoke.test.ts', 'tests/db/consent-structure.test.ts'],
    map: 'MAPPED', reason: 'consent-chain.test.ts 未落地；版本链与 CHECK 约束由 revoke integration + consent-structure 覆盖',
    expected: 'v1 GRANTED / v2 REVOKED 可共存；GRANTED 缺 request、REVOKED 带 request 被拒',
  },
  {
    req: '绑定对不可篡改（D-3.3.1）',
    plan: 'bun run vitest run tests/db/consent-binding.test.ts',
    exec: 'bunx', args: ['vitest', 'run', 'tests/db/consent-structure.test.ts'],
    map: 'MAPPED', reason: 'consent-binding.test.ts 未落地；consent_records_guard 触发器约束由 consent-structure.test.ts 覆盖',
    expected: 'bound_person_id / bound_at 绑定对只能由 (NULL,NULL) 变一次',
  },
  {
    req: 'FR-009 / 场景 10 / SC-004（UNKNOWN 不按成人）',
    plan: 'bun run vitest run tests/domain/age-band.test.ts',
    exec: 'bunx', args: ['vitest', 'run', 'tests/domain/age-band.test.ts'],
    map: 'EXACT', expected: 'UNKNOWN → BLOCK / AGE_BAND_UNKNOWN；NOT_COLLECTED 不是合法 age_band',
  },
  {
    req: 'FR-011 / 场景 7、8、9（授权与伪造 ID）',
    plan: 'bun run vitest run tests/integration/authorization.test.ts tests/db/rls.test.ts',
    exec: 'bunx', args: ['vitest', 'run', 'tests/integration/authorization.test.ts', 'tests/db/rls.test.ts'],
    map: 'EXACT', expected: '跨家庭 403 无目标字段；伪造 family_id 无效；非 manager 403；无上下文 0 行',
  },
  {
    req: 'FR-006a / guardian-but-not-member',
    plan: 'bun run vitest run tests/integration/authorization-dimensions.test.ts',
    exec: 'bunx', args: ['vitest', 'run', 'tests/integration/authorization-dimensions.test.ts'],
    map: 'EXACT', expected: 'guardian 关系不构成 Family 访问权限；403 且响应无目标字段',
  },
  {
    req: 'FR-006b / member-but-not-guardian',
    plan: 'bun run vitest run tests/integration/authorization-dimensions.test.ts',
    exec: 'bunx', args: ['vitest', 'run', 'tests/integration/authorization-dimensions.test.ts'],
    map: 'EXACT', expected: 'grant 与 revoke 被拒，正式错误码 NOT_GUARDIAN',
  },
  {
    req: 'FR-007 / Compliance Profile（band × minor_mode × 来源）',
    plan: 'bun run vitest run tests/integration/profiles.test.ts tests/db/consent-structure.test.ts',
    exec: 'bunx', args: ['vitest', 'run', 'tests/integration/members.test.ts', 'tests/integration/consent-first.test.ts', 'tests/db/consent-structure.test.ts'],
    map: 'MAPPED', reason: 'profiles.test.ts 未落地；profile 的 band/minor_mode/verified_source 由 members + consent-first + consent-structure 覆盖',
    expected: 'ADULT minor_mode=false；MINOR/UNDER_14 minor_mode=true；verified_source 实际落库',
  },
  {
    req: 'FR-012 / FR-015 / 验收最后一组（RLS 与主键）',
    plan: 'bun run vitest run tests/db/rls.test.ts',
    exec: 'bunx', args: ['vitest', 'run', 'tests/db/rls.test.ts', 'tests/db/roles.test.ts'],
    map: 'MAPPED', reason: 'owner ≠ app / NOBYPASSRLS 由 roles.test.ts 覆盖，与 rls.test.ts 合并验证',
    expected: 'relrowsecurity/relforcerowsecurity=true；rolbypassrls=false；uuidv7 默认值',
  },
  {
    req: 'FR-013（事务上下文）',
    plan: 'bun run vitest run tests/integration/rls-transaction.test.ts',
    exec: 'bunx', args: ['vitest', 'run', 'tests/db/rls.test.ts', 'tests/integration/authorization.test.ts'],
    map: 'MAPPED', reason: 'rls-transaction.test.ts 未落地；连接池上下文不泄漏 / set_family_context 42501 由 rls.test.ts 与 authorization.test.ts 覆盖',
    expected: '事务外上下文查询 0 行；非成员 set_family_context 抛 42501；连接池不泄漏',
  },
  {
    req: 'FR-014 / SC-005（幂等）',
    plan: 'bun run vitest run tests/integration/idempotency.test.ts',
    exec: 'bunx', args: ['vitest', 'run', 'tests/integration/idempotency.test.ts'],
    map: 'EXACT', expected: '六命令参数化矩阵；并发 20 次同 key 记录数不变；不同 payload → 409',
  },
  {
    req: '幂等表跨账号隔离',
    plan: 'bun run vitest run tests/db/idempotency-rls.test.ts',
    exec: 'bunx', args: ['vitest', 'run', 'tests/db/idempotency-rls.test.ts'],
    map: 'EXACT', expected: 'A 只见 A 的 key；B 的 key 回放 0 行；无上下文写入被拒',
  },
  {
    req: '全部 OpenAPI 合同',
    plan: 'bun run openapi:check',
    exec: 'bun', args: ['run', 'openapi:check'],
    map: 'EXACT', expected: 'OpenAPI 可生成；generated client 无未预期 diff',
  },
  {
    req: '治理（不修改受保护文件）',
    plan: 'node .specify/scripts/validate-governance.mjs；node .specify/scripts/tests/run-governance-tests.mjs；git diff --name-only <verified protected base>...HEAD',
    exec: 'bunx', args: ['vitest', 'run', 'tests/integration/openapi.test.ts'],
    map: 'MAPPED', reason: '原三条命令移至下方 GOVERNANCE 段原样执行；此处同时跑 contract 测试覆盖 §27A',
    expected: '治理两命令 PASS；diff 不含 Docs/** / spec.md / .specify/memory/**',
  },
];

/** Additional final gates (user-required commands not fully covered above). */
const gates = [
  { label: 'G1 全量测试套件', run: executeG1 },
  {
    label: 'G1b Slice 17 Semantic Evidence Gate',
    needsG1: true,
    exec: 'node',
    args: ['scripts/professional-knowledge-semantic-evidence.mjs', '--execution-evidence', EXECUTION_EVIDENCE],
  },
  { label: 'G2 静态守卫', exec: 'bun', args: ['run', 'guard:static'] },
  { label: 'G3 typecheck（base 工程）', exec: 'bunx', args: ['tsc', '-p', 'tsconfig.base.json', '--noEmit'] },
  { label: 'G4 typecheck（api 工程）', exec: 'bunx', args: ['tsc', '--noEmit'], cwd: join(ROOT, 'apps', 'server', 'api') },
  { label: 'G5 OpenAPI 生成', exec: 'bun', args: ['run', 'openapi:generate'] },
  { label: 'G6 OpenAPI 漂移检查', exec: 'bun', args: ['run', 'openapi:check'] },
  {
    label: 'G7 DB 结构证据',
    exec: 'node',
    args: ['scripts/db-evidence.mjs', '--no-archive'],
  },
  {
    label: 'G8 FR/SC 覆盖审计',
    needsG1: true,
    exec: 'bun',
    args: ['run', 'coverage:audit'],
    env: { COVERAGE_EXECUTION_EVIDENCE: EXECUTION_EVIDENCE },
  },
  {
    label: 'G9 Slice 19 pgvector targeted tests',
    exec: 'bunx',
    args: [
      'vitest',
      'run',
      'tests/architecture/pgvector-readiness-evidence.test.ts',
      'tests/db/pgvector-readiness.test.ts',
    ],
  },
  {
    label: 'G10 static guard self-test',
    exec: 'node',
    args: ['scripts/guard-static.mjs', '--self-test'],
  },
  {
    label: 'G11 real pgvector readiness probe',
    exec: 'node',
    args: ['scripts/pgvector-readiness.mjs'],
  },
];

const governance = [
  { label: 'validate-governance', exec: 'node', args: ['.specify/scripts/validate-governance.mjs'] },
  { label: 'governance self-test', exec: 'node', args: ['.specify/scripts/tests/run-governance-tests.mjs'] },
];

async function main() {
  log('# T068 — Verification Plan 26 条逐条执行归档');
  log('');
  log(`执行时间: ${new Date().toISOString()}`);
  log(`archive=${ARCHIVE}`);
  log('');
  log('说明：每条均真实启动命令并捕获 stdout/stderr、退出码与耗时。');
  log('plan.md 中未落地的测试文件名以 MAPPED 标注并给出承接文件，不静默跳过；');
  log('本 runner 只证明 Verification Plan 中的命令被真实执行、输出被捕获且失败会传播；');
  log('T001–T120 的逐任务 acceptance 由各自 designated tests / evidence 证明，不由本 runner 推导。');
  log('T121–T124 按冻结 Tasks 标注 BLOCKED（Slice 4 runtime / 真实平台），不计入 verified，也不伪装为 PASS。');
  log('');

  // M-06 canonical provenance. Record the exact repository state and required
  // environment NAMES / presence before any child runs. Secret values are never
  // printed. Any provenance failure makes the canonical run non-zero.
  const git = (args) => {
    const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
    if (r.status !== 0) {
      provenanceOk = false;
      notVerified++;
      return `ERROR(${r.status})`;
    }
    return r.stdout.trim();
  };
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
  const head = git(['rev-parse', 'HEAD']);
  const startTree = git(['status', '--porcelain', '--untracked-files=no']);
  const startClean = startTree === '';
  const githubSha = process.env['GITHUB_SHA'] ?? '';
  log('## Provenance');
  log(`- cwd: ${ROOT}`);
  log(`- branch: ${branch}`);
  log(`- HEAD: ${head}`);
  log(`- DECISION_A_REMEDIATION_BASELINE_SHA: d74813333449376e48c071abba8103f4aac92b39`);
  log(`- tracked working tree (start): ${startClean ? 'clean' : 'dirty'}`);
  log(`- archive mode: ${ARCHIVE ? 'yes (local auxiliary, NOT authoritative)' : 'no (canonical)'}`);
  log(`- GITHUB_SHA: ${githubSha || '<absent>'}`);
  log(`- GITHUB_REF: ${process.env['GITHUB_REF'] ?? '<absent>'}`);
  log(`- GITHUB_HEAD_REF: ${process.env['GITHUB_HEAD_REF'] ?? '<absent>'}`);
  log(`- GITHUB_RUN_ID: ${process.env['GITHUB_RUN_ID'] ?? '<absent>'}`);
  log(`- GITHUB_RUN_ATTEMPT: ${process.env['GITHUB_RUN_ATTEMPT'] ?? '<absent>'}`);
  if (!head) {
    provenanceOk = false;
    notVerified++;
  }
  if (githubSha && head !== githubSha) {
    provenanceOk = false;
    notVerified++;
  }
  const pgvectorRepositoryCommit = process.env['PGVECTOR_REPOSITORY_COMMIT'] ?? '';
  if (pgvectorRepositoryCommit && head !== pgvectorRepositoryCommit) {
    provenanceOk = false;
    notVerified++;
  }
  if (!startClean && !ARCHIVE) {
    provenanceOk = false;
    notVerified++;
  }
  let identity;
  try {
    identity = checkoutIdentity(ROOT);
    const diffBase = identity.event === 'push' && identity.target === 'main' ? identity.checkout : identity.base;
    log(`- protected target: ${identity.target}; comparison base: ${diffBase}`);
    governance.push({label: 'protected-file diff', exec: 'git', args: ['diff', '--name-only', diffBase + '...HEAD']});
    log(`- execution identity: ${JSON.stringify(identity)}`);
  } catch (error) {
    log(`- execution identity invalid: ${error.message}`);
    provenanceOk = false;
    notVerified++;
  }
  const requiredEnv = [
    'DATABASE_URL',
    'MIGRATION_DATABASE_URL',
    'TEST_ADMIN_DATABASE_URL',
    'IDENTITY_BINDING_SECRET',
    'IDENTITY_BINDING_CONTEXT_TTL_SECONDS',
    'IDENTITY_BINDING_ATTEMPT_TTL_SECONDS',
    'IDENTITY_BINDING_PAIRING_TTL_SECONDS',
    'PARTICIPATION_INVITE_TTL_SECONDS',
    'PARTICIPATION_INVITE_TOKEN_SECRET',
    'PGVECTOR_STAGE',
    'PGVECTOR_ENVIRONMENT_KIND',
    'PGVECTOR_ENVIRONMENT_ID',
    'PGVECTOR_REPOSITORY_COMMIT',
    'PGVECTOR_IMAGE_REF',
    'PGVECTOR_EXPECTED_VERSION',
    'PGVECTOR_READINESS_EVIDENCE',
    'GITHUB_SHA',
    'GITHUB_RUN_ID',
    'GITHUB_RUN_ATTEMPT',
  ];
  const fixtureProvided = new Set([
    'IDENTITY_BINDING_SECRET',
    'IDENTITY_BINDING_CONTEXT_TTL_SECONDS',
    'IDENTITY_BINDING_ATTEMPT_TTL_SECONDS',
    'IDENTITY_BINDING_PAIRING_TTL_SECONDS',
    'PARTICIPATION_INVITE_TTL_SECONDS',
    'PARTICIPATION_INVITE_TOKEN_SECRET',
  ]);
  for (const name of requiredEnv) {
    const present = Boolean(process.env[name]);
    const fixture = !present && fixtureProvided.has(name);
    log(`- env ${name}: ${present ? 'present' : fixture ? 'present(test-fixture)' : 'MISSING'}`);
    if (!present && !fixture) {
      provenanceOk = false;
      notVerified++;
    }
  }
  log('');

  for (const [i, row] of rows.entries()) {
    const n = String(i + 1).padStart(2, '0');
    log(`## [${n}/26] ${row.req}`);
    log('');
    log(`- Plan 命令: \`${row.plan}\``);
    if (row.map === 'BLOCKED') {
      log(`- 状态: BLOCKED BY ${row.blockedBy}（不执行命令）`);
      log(`- 原因: ${row.reason}`);
      log(`- 期望: ${row.expected}`);
      log(`- 结果: BLOCKED（明确归属 T121–T124，不属于 T001–T120 verified 范围）`);
      blocked++;
      log('');
      continue;
    }
    log(`- 实际命令: \`${row.exec} ${row.args.join(' ')}\``);
    log(`- 映射: ${row.map}${row.reason ? ` — ${row.reason}` : ''}`);
    log(`- 期望: ${row.expected}`);
    const ok = await runCommand(n, row.exec, row.args) === 0;
    if (ok) pass++; else fail++;
    log(`- 结果: ${ok ? 'PASS' : 'FAIL'}`);
    log('');
  }

  log('## GOVERNANCE（Plan 第 26 条的三条原始命令，原样执行）');
  log('');
  for (const g of governance) {
    const code = await runCommand(g.label, g.exec, g.args);
    if (code === 0) pass++; else fail++;
    log(`  [${g.label}] 结果: ${code === 0 ? 'PASS' : 'FAIL'}`);
    log('');
  }

  log('## FINAL GATES');
  log('');
  let g1Passed = false;
  for (const gate of gates) {
    if (gate.needsG1 && !g1Passed) {
      log(`[${gate.label}] BLOCKED: requires reconciled G1 evidence`);
      continue;
    }
    let code;
    try {
      code = gate.run
        ? await gate.run(provenanceOk ? identity : null)
        : await runCommand(gate.label, gate.exec, gate.args, gate);
    } catch (error) {
      log(`[${gate.label}] ERROR: ${error.message}`);
      code = 1;
    }
    if (gate.run) g1Passed = code === 0;
    if (code === 0) pass++; else fail++;
    log(`[${gate.label}] 结果: ${code === 0 ? 'PASS' : 'FAIL'}`);
    log('');
  }

  const endTree = git(['status', '--porcelain', '--untracked-files=no']);
  const endClean = endTree === '';
  log('## 汇总');
  log('');
  log(`- Verification Plan 行数: 26（执行 ${26 - blocked} 条，BLOCKED ${blocked} 条）`);
  log(`- Full regression command: ${fail === 0 ? 'PASS' : 'FAIL'}`);
  log('- Task-specific acceptance (T001–T120): proven by designated tests/evidence, not derived by this runner');
  log(`- T121–T124 explicit BLOCKED: ${blocked} 条（Slice 4 runtime / 真实平台）`);
  log(`- NOT VERIFIED: ${notVerified} 条（冻结 T118 要求 0 条）`);
  log(`- provenance: ${provenanceOk ? 'PASS' : 'FAIL'}`);
  log(`- tracked working tree (end): ${endClean ? 'clean' : 'dirty'}`);
  log(`- command PASS: ${pass}`);
  log(`- command FAIL: ${fail}`);
  const finalOk = fail === 0 && notVerified === 0 && provenanceOk;
  log(`- verify-all: ${finalOk ? 'PASS' : 'FAIL'}`);
  log('');
  log('注：MAPPED 行使用承接测试文件，原因逐条列于上文；未修改任何冻结文档。');
  log('注：本日志在归档前已将本机绝对路径归一化为 <repo> / ~。');
  log(`注：canonical execution evidence: ${EXECUTION_EVIDENCE}`);

  if (!endClean && !ARCHIVE) {
    log('注：canonical run 结束时 tracked tree 不是 clean，provenance FAIL。');
    log('注：tracked diff:');
    endTree.split('\n').filter(Boolean).forEach((line) => log(`  ${line}`));
    const generatedDiff = git(['diff', '--', 'packages/generated/openapi.json', 'packages/generated/openapi.d.ts']);
    if (generatedDiff) {
      log('注：generated OpenAPI diff begin');
      generatedDiff.split('\n').forEach((line) => log(line));
      log('注：generated OpenAPI diff end');
    }
  }

  if (ARCHIVE) {
    mkdirSync(join(ROOT, 'tests', 'evidence'), { recursive: true });
    writeFileSync(join(ROOT, 'tests', 'evidence', 'verify-all.log'), lines.join('\n') + '\n');
  }
  // CI pipes stdout through tee to the canonical artifact. Setting the code
  // lets Node flush the child diagnostics and summary before shutdown.
  if (!finalOk || (!ARCHIVE && !endClean)) process.exitCode = 1;
}


main().catch((err) => {
  log(`verify-all: ERROR — ${err.message}`);
  if (ARCHIVE) {
    mkdirSync(join(ROOT, 'tests', 'evidence'), { recursive: true });
    writeFileSync(join(ROOT, 'tests', 'evidence', 'verify-all.log'), lines.join('\n') + '\n');
  }
  console.error(err);
  process.exitCode = 1;
});
