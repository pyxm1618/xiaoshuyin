import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import suite from './suite.json';
import { observeCandidateFixtures, sha256, outstandingReleaseEvidence, externalDataApproval, evaluateReleaseObservations } from './contract.js';

const profile = '(version 1) (allow default) (deny network*)';
const sandbox = '/usr/bin/sandbox-exec';
const node = '/opt/homebrew/bin/node';
const hashes = {
  node: '33af4f49dfa815fc1c24a8d11e08cd057b1d0df45078c2b0045eafe866df2d47',
  lock: 'd26f94124ad60f935b9478825a5a0472770ff9893e34adbbee688ca532e6125d',
  entry: 'c935fe4f1dfadc1d575d0a676a594cf48a97fbba91e6c6f5b040089ee345f818',
};

const oracle: Record<string, string> = {
  'M-valid': 'VALID',
  'M-valid-optional': 'VALID',
  'M-unknown-action': 'INVALID',
  'M-unauthorized-source': 'INVALID',
  'M-wrong-version': 'INVALID',
  'M-missing-source': 'INVALID',
  'M-tool-calls': 'INVALID',
  'M-next-node': 'INVALID',
};

const fixtureDigests = new Map(suite.cases.flatMap(row => 'sha256' in row.input_fixture ? [[row.case_id, row.input_fixture.sha256] as const] : []));

const config = "prompts:\n  - '{{output}}'\nproviders:\n  - echo\nsharing: false\n";
type Observation = ReturnType<typeof observeCandidateFixtures>[number];

export function makeTests(observations: readonly Observation[], mode: 'positive' | 'negative') {
  if (observations.length !== Object.keys(oracle).length ||
      new Set(observations.map(row => row.case_id)).size !== observations.length) throw new Error('Incomplete fixture inventory');
  return observations.map(row => {
    if (!Object.hasOwn(oracle, row.case_id) || row.scope !== 'TECHNICAL' || fixtureDigests.get(row.case_id) !== row.fixture_sha256 ||
        !['VALID', 'INVALID'].includes(row.status) || Object.keys(row).length !== 4) {
      throw new Error('Unapproved observation shape');
    }
    const status = mode === 'negative' && row.case_id === 'M-unauthorized-source' ? 'VALID' : oracle[row.case_id];
    return {
      description: row.case_id,
      vars: { output: JSON.stringify(row) },
      assert: [{ type: 'is-json' }, { type: 'equals', value: JSON.stringify({ ...row, status }) }],
    };
  });
}

async function verifyIsolation() {
  const server = createServer(socket => socket.end());
  let accepted = 0;
  server.on('connection', () => accepted++);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing isolation probe port');
    const code = "const s=require('node:net').connect(Number(process.argv[1]),'127.0.0.1');s.on('connect',()=>process.exit(1));s.on('error',e=>{console.log(e.code);process.exit(e.code==='EPERM'||e.code==='EACCES'?0:2)});setTimeout(()=>process.exit(3),1500).unref()";
    const probe = spawnSync(sandbox, ['-p', profile, node, '-e', code, String(address.port)], {
      env: {}, encoding: 'utf8', timeout: 3000,
    });
    if (probe.status !== 0 || !['EPERM', 'EACCES'].includes(probe.stdout?.trim()) || accepted !== 0) {
      throw new Error('System network-denial probe failed');
    }
    return { denied: probe.stdout.trim(), connectionsAccepted: accepted, profileSha256: sha256(profile) };
  } finally {
    server.close();
  }
}

type EvalResult = {
  testCase: { description: string };
  provider: { id: string };
  response: { output: string };
  gradingResult: { componentResults: { pass: boolean; assertion: { type: string } }[] };
};
export function requireLocalSynthetic(request: { dataClass: string; destination: string }) {
  if (request.dataClass !== 'FIXED_SYNTHETIC' || request.destination !== 'LOCAL_ECHO') {
    throw new Error('Only fixed synthetic evaluation with local echo is authorized');
  }
}

function git(...args: string[]) {
  const result = spawnSync('/usr/bin/git', args, { encoding: 'utf8' });
  if (result.status !== 0) throw new Error('Failed to establish evaluation source identity');
  return result.stdout.trim();
}

export function verifyToolAdmission(expected: string, observed: string) {
  if (observed !== expected) throw new Error('Pinned tool or fixed configuration integrity mismatch');
}

async function run(toolDir: string) {
  requireLocalSynthetic({ dataClass: 'FIXED_SYNTHETIC', destination: 'LOCAL_ECHO' });
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || !isAbsolute(toolDir) || realpathSync(toolDir) !== toolDir) {
    throw new Error('Expected verified absolute darwin-arm64 tool directory');
  }
  const entry = join(toolDir, 'node_modules/promptfoo/dist/src/entrypoint.js');
  const configBytes = readFileSync(new URL('./promptfoo.yaml', import.meta.url));
  verifyToolAdmission(hashes.node, sha256(readFileSync(node)));
  verifyToolAdmission(hashes.lock, sha256(readFileSync(join(toolDir, 'package-lock.json'))));
  verifyToolAdmission(hashes.entry, sha256(readFileSync(entry)));
  verifyToolAdmission(config, configBytes.toString());
  const isolation = await verifyIsolation();
  const observations = observeCandidateFixtures();
  const suiteDigest = sha256(readFileSync(new URL('./suite.json', import.meta.url)));
  const ownerFiles = ['apps/server/api/src/ai/task-runtime/candidate.ts', 'apps/server/api/src/ai/task-runtime/contracts.ts', 'bun.lock'];
  const source = {
    commit: git('rev-parse', 'HEAD'),
    tree: git('rev-parse', 'HEAD^{tree}'),
    suiteDigest,
    files: Object.fromEntries(ownerFiles.map(path => [path, sha256(readFileSync(path))])),
  };
  if (git('status', '--porcelain', '--', ...ownerFiles, 'tests/ai-eval/ai-eval-foundation')) {
    throw new Error('Evaluation source must match the committed candidate');
  }
  const root = mkdtempSync(join(tmpdir(), 'xsy-s33-'));
  const results = [];
  try {
    const configPath = join(root, 'promptfoo.yaml');
    writeFileSync(configPath, configBytes);
    for (const mode of ['positive', 'negative'] as const) {
      const dir = join(root, mode);
      mkdirSync(dir);
      const testsPath = join(dir, 'tests.json');
      const resultPath = join(dir, 'result.json');
      const testsBytes = JSON.stringify(makeTests(observations, mode));
      writeFileSync(testsPath, testsBytes);
      const args = ['-p', profile, node, entry, 'eval', '-c', configPath, '-t', testsPath, '--no-cache', '-o', resultPath];
      const result = spawnSync(sandbox, args, {
        cwd: dir, encoding: 'utf8', timeout: 120000,
        env: {
          HOME: dir, TMPDIR: dir, PATH: '/usr/bin:/bin', PROMPTFOO_CONFIG_DIR: dir,
          PROMPTFOO_DISABLE_TELEMETRY: '1', PROMPTFOO_DISABLE_UPDATE: '1', PROMPTFOO_DISABLE_SHARING: '1',
        },
      });
      const negative = mode === 'negative';
      if (result.status !== (negative ? 100 : 0)) throw new Error(`Unexpected ${mode} Promptfoo exit ${result.status}: ${result.error?.name ?? 'exit'}`);
      const bytes = readFileSync(resultPath);
      const raw = JSON.parse(bytes.toString());
      if (raw.shareableUrl || typeof raw.evalId !== 'string' || !raw.evalId.startsWith('eval-') ||
          results.some(previous => previous.runId === raw.evalId)) throw new Error('Missing or repeated Promptfoo run ID');
      const report = raw.results as {
        results: EvalResult[]; stats: { successes: number; failures: number; errors: number };
      };
      const stats = report.stats;
      if (stats.successes !== observations.length - Number(negative) || stats.failures !== Number(negative) ||
          stats.errors !== 0 || report.results.length !== observations.length) throw new Error('Unexpected Promptfoo totals');
      const assertions = observations.map(observation => {
        const matches = report.results.filter(row => row.testCase.description === observation.case_id);
        const row = matches[0];
        if (matches.length !== 1 || row.provider.id !== 'echo' || row.response.output !== JSON.stringify(observation)) throw new Error('Unexpected observed output');
        const components = row.gradingResult.componentResults.map(component => ({
          type: component.assertion.type, pass: component.pass,
        }));
        if (components.length !== 2 || components[0].type !== 'is-json' || !components[0].pass ||
            components[1].type !== 'equals' || components[1].pass !== !(negative && observation.case_id === 'M-unauthorized-source')) {
          throw new Error('Unexpected Promptfoo assertion result');
        }
        return { caseId: observation.case_id, components };
      });
      results.push({ mode, runId: raw.evalId as string, attempt: 1, exit: result.status, stats, assertions, configSha256: sha256(configBytes),
        testsSha256: sha256(testsBytes), resultSha256: sha256(bytes), command: [sandbox, ...args] });
    }
  } finally {
    rmSync(root, { recursive: true });
  }
  console.log(JSON.stringify({ source,
    applicableVersions: { model: 'NOT_APPLICABLE', prompt: sha256(configBytes), rag: 'NOT_APPLICABLE',
      policy: sha256(profile), package: source.files['bun.lock'], nodeManifest: 'NOT_APPLICABLE',
      routing: 'NOT_APPLICABLE', releaseContract: 'NOT_APPLICABLE' },
    releaseEvidence: outstandingReleaseEvidence('PASS'), externalDataApproval: externalDataApproval(),
    releaseAssessment: evaluateReleaseObservations([]),
    tool: 'Promptfoo 0.126.0', hashes, isolation, externalModelCalls: 0,
    observations, observationSha256: sha256(JSON.stringify(observations)), results, cleanup: 'REMOVED' }, null, 2));
}

if (import.meta.main) {
  const [toolDir, ...extra] = process.argv.slice(2);
  if (!toolDir || extra.length) throw new Error('Expected only the verified local tool directory');
  await run(toolDir);
}
