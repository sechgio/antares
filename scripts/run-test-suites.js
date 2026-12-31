#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { selectShard } = require('./lib/select-shard');
const { resolveBun } = require('./lib/resolve-bun');

const ROOT = path.resolve(__dirname, '..');
const TESTS_DIR = path.join(ROOT, 'tests');
const bunCommand = resolveBun();

const CONTRACT_TESTS = [
  'test-version-sync.js',
  'test-ci-workflows.js',
  'test-push-loop.js',
  'test-pr-fix-loop.js',
  'test-release-loop.js',
  'test-branch-protection.js',
  'test-chunk-graph.js',
  'test-tailwind-alpha-utilities.js',
  'test-quality-ratchet.js',
  'test-review-policy.js',
  'test-repo-rules.js',
  'test-admin-create-user-contract.js',
  'test-admin-delete-user-contract.js',
  'test-supabase-edge-cors.js',
];

const allNodeTests = fs
  .readdirSync(TESTS_DIR)
  .filter((name) => /^test-.*\.js$/.test(name))
  .sort((a, b) => a.localeCompare(b));

const ELECTRON_TESTS = allNodeTests.filter((name) => !CONTRACT_TESTS.includes(name));

function backendTestEnv() {
  const env = { ...process.env, ANTARES_RUN_NETWORK_TESTS: '1', ANTARES_TEST_UIA_EVENTS: '1' };
  if (process.platform === 'win32' && env.LOCALAPPDATA && !env.WEASYPRINT_DLL_DIRECTORIES) {
    const bin = path.join(env.LOCALAPPDATA, 'antares-pango-dlls', 'bin');
    if (fs.existsSync(path.join(bin, 'libharfbuzz-subset-0.dll'))) {
      env.WEASYPRINT_DLL_DIRECTORIES = bin;
      env.PATH = bin + path.delimiter + process.env.PATH;
    }
  }
  return env;
}

function run(command, args, cwd = ROOT, env) {
  const printable = [command, ...args].join(' ');
  console.log(`\n$ ${printable}`);
  const result = spawnSync(command, args, {
    cwd,
    env,
    stdio: 'inherit',
    windowsHide: true,
    shell: process.platform === 'win32' && String(command).toLowerCase().endsWith('.cmd'),
  });
  if (result.error) {
    console.error(`Failed to start ${command}: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

function runNodeTests(testNames) {
  for (const name of testNames) {
    run(process.execPath, [path.join(TESTS_DIR, name)]);
  }
}

// @external(Electron) En Windows, dos instalaciones simultáneas pueden interferir al extraer electron.exe y dxcompiler.dll.
function ensureElectronBinary() {
  const installScript = path.join(ROOT, 'node_modules', 'electron', 'install.js');
  if (!fs.existsSync(installScript)) return;
  run(process.execPath, [installScript]);
}

const PARALLEL_NODE_CONCURRENCY = readParallelConcurrency();

function readParallelConcurrency() {
  const parsed = Number.parseInt(process.env.ANTARES_NODE_TEST_CONCURRENCY ?? '', 10);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 4;
}

async function runNodeTestsParallel(testNames) {
  if (testNames.length === 0) return;
  const total = testNames.length;
  const concurrency = Math.min(PARALLEL_NODE_CONCURRENCY, total);
  const pending = [...testNames];
  const failures = [];
  let queued = 0;
  let completed = 0;
  console.log(
    `\n$ node tests/<file> x${total} (bounded pool of ${concurrency} workers; ` +
      'ANTARES_NODE_TEST_CONCURRENCY overrides it)',
  );
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      let name;
      while ((name = pending.shift()) !== undefined) {
        queued += 1;
        console.log(`$ node tests/${name} (${queued}/${total})`);
        const prefix = `[${name}] `;
        const child = spawn(process.execPath, [path.join(TESTS_DIR, name)], {
          env: { ...process.env, ANTARES_AGENT_BATCH_MS: '1' },
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });
        for (const stream of [child.stdout, child.stderr]) {
          stream.setEncoding('utf8');
          let carry = '';
          stream.on('data', (chunk) => {
            carry += chunk;
            let newlineAt = carry.indexOf('\n');
            while (newlineAt !== -1) {
              console.log(prefix + carry.slice(0, newlineAt));
              carry = carry.slice(newlineAt + 1);
              newlineAt = carry.indexOf('\n');
            }
          });
          stream.on('end', () => {
            if (carry.length > 0) console.log(prefix + carry);
          });
        }
        const code = await new Promise((resolve) => {
          child.on('close', resolve);
        });
        completed += 1;
        if (code !== 0) failures.push({ name, code });
        console.log(`\n${prefix}finished with exit code ${code ?? 'signal'} (${completed}/${total} done)`);
      }
    }),
  );
  if (failures.length > 0) {
    const summary = failures.map((failure) => `${failure.name} (exit ${failure.code ?? 'signal'})`).join(', ');
    throw new Error(`node tests failed: ${summary}`);
  }
}

function isStaticFrontendShard(shard) {
  return shard.split('/')[0] === '1';
}

function runFrontendSuite(shard) {
  const frontend = path.join(ROOT, 'frontend');
  if (shard) {
    run(bunCommand, ['run', 'test', '--', `--shard=${shard}`], frontend);
    if (isStaticFrontendShard(shard)) run(bunCommand, ['run', 'test:static'], frontend);
    return;
  }
  run(bunCommand, ['run', 'test:all'], frontend);
}

async function runSuite(name, shard = null) {
  switch (name) {
    case 'contracts':
      runNodeTests(CONTRACT_TESTS);
      return;
    case 'backend':
      // @external(Windows) Al ejecutar pytest.exe, tempfile puede usar el directorio actual si no puede escribir en TEMP.
      run(
        'uv',
        ['run', '--project', ROOT, '--locked', '--extra', 'dev', 'python', '-m', 'pytest', '../tests', '-v'],
        path.join(ROOT, 'backend'),
        backendTestEnv(),
      );
      return;
    case 'electron':
      ensureElectronBinary();
      await runNodeTestsParallel(selectShard(ELECTRON_TESTS, shard));
      return;
    case 'turns':
      run(bunCommand, ['run', 'test:turns'], ROOT);
      return;
    case 'frontend':
      runFrontendSuite(shard);
      return;
    default:
      throw new Error(`Unknown test suite: ${name}`);
  }
}

const requestedSuite = process.argv[2];
const requestedShard = process.argv[3];
if (requestedShard && !/^\d+\/\d+$/.test(requestedShard)) {
  throw new Error(`Invalid shard (expected <index>/<count>): ${requestedShard}`);
}
const suites = requestedSuite ? [requestedSuite] : ['contracts', 'backend', 'electron', 'turns', 'frontend'];

async function main() {
  if (!requestedSuite) run(bunCommand, ['run', 'eval:agent'], ROOT);
  for (const suite of suites) await runSuite(suite, requestedShard);
  console.log('\nAll requested test suites passed.');
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
