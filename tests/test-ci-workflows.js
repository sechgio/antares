const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync, spawnSync } = require('child_process');
const { load: parseYaml } = require('js-yaml');

const { assert, assertActionsPinned, finish, makeTempDir } = require('./helpers/harness');
const { selectShard } = require('../scripts/lib/select-shard');
const affected = require('../scripts/ci-affected.js');

const ROOT = path.join(__dirname, '..');
const CI_PATH = path.join(ROOT, '.github', 'workflows', 'ci.yml');
const RELEASE_PATH = path.join(ROOT, '.github', 'workflows', 'release.yml');
const SETUP_CI_PATH = path.join(ROOT, '.github', 'actions', 'setup-ci', 'action.yml');
const RUNNER_PATH = path.join(ROOT, 'scripts', 'run-test-suites.js');
const PACKAGE_PATH = path.join(ROOT, 'package.json');
const FRONTEND_PACKAGE_PATH = path.join(ROOT, 'frontend', 'package.json');
const UV_LOCK_PATH = path.join(ROOT, 'uv.lock');
const PYPROJECT_PATH = path.join(ROOT, 'pyproject.toml');
const NODE_VERSION_PATH = path.join(ROOT, '.node-version');
const VITE_CONFIG_PATH = path.join(ROOT, 'frontend', 'vite.config.ts');
const STATIC_VITEST_CONFIG_PATH = path.join(ROOT, 'frontend', 'vitest.static.config.ts');
const PANGO_SETUP_PATH = path.join(ROOT, 'scripts', 'install-ci-pango.ps1');
const PREPUSH_HOOK_PATH = path.join(ROOT, '.githooks', 'pre-push');
const PREPUSH_CHECK_PATH = path.join(ROOT, 'scripts', 'pre-push-check.js');

function testShallowPullRequestSelection() {
  const cwd = makeTempDir('antares-ci-selection-');
  const run = (directory, ...args) =>
    execFileSync('git', args, { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const git = (...args) => run(cwd, ...args);
  git('init', '--quiet', '--initial-branch=main');
  git('config', 'user.name', 'CI fixture');
  git('config', 'user.email', 'ci@example.invalid');
  git('config', 'commit.gpgSign', 'false');
  const write = (file, body) => {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    fs.writeFileSync(path.join(cwd, file), body);
  };
  const commit = (subject) => {
    git('add', '-A');
    git('commit', '-m', subject);
    return git('rev-parse', 'HEAD');
  };
  write('scripts/ci-affected.js', fs.readFileSync(path.join(ROOT, 'scripts', 'ci-affected.js'), 'utf8'));
  write('backend/remove.py', 'pass');
  write('frontend/rename.ts', 'export {};');
  commit('Fork');
  git('switch', '-c', 'feature');
  fs.unlinkSync(path.join(cwd, 'backend/remove.py'));
  git('mv', 'frontend/rename.ts', 'safe.md');
  const head = commit('Delete and rename');
  git('switch', 'main');
  write('shared/base-only.js', 'module.exports = {};');
  const base = commit('Advance base');
  git('switch', '-c', 'merge-fixture');
  git('merge', '--no-ff', 'feature', '-m', 'Synthetic PR merge');
  git('update-ref', 'refs/remotes/origin/main', base);

  const shallow = path.join(cwd, 'shallow');
  const sourceUrl = require('node:url').pathToFileURL(cwd).href;
  git('clone', '--depth=2', '--branch', 'merge-fixture', sourceUrl, shallow);
  run(shallow, 'sparse-checkout', 'set', '--no-cone', '/scripts/ci-affected.js');
  assert(
    fs.existsSync(path.join(shallow, 'scripts', 'ci-affected.js')) && !fs.existsSync(path.join(shallow, 'safe.md')),
    'The selector checkout excludes unrelated files',
  );
  const output = path.join(cwd, 'output');
  const runSelector = (directory, args, extra = {}) => {
    fs.writeFileSync(output, '');
    const stdout = execFileSync(process.execPath, [path.join(directory, 'scripts', 'ci-affected.js'), ...args], {
      encoding: 'utf8',
      cwd: directory,
      env: { ...process.env, GITHUB_OUTPUT: output, CI_VERIFIED_PR_BASE: '', ...extra },
    });
    return {
      outputs: fs.readFileSync(output, 'utf8').trim(),
      files: stdout
        .split(/\r?\n/)
        .filter((line) => line.startsWith('  '))
        .map((line) => line.trim()),
    };
  };
  const probe = (prHead) =>
    runSelector(shallow, ['--probe-pr-merge'], { CI_PR_BASE_SHA: base, CI_PR_HEAD_SHA: prHead }).outputs;
  assert(
    probe(head) === `base=${base}` && probe(base) === 'base=',
    'The shallow probe rejects mismatched event parents',
  );
  const legacy = runSelector(cwd, ['main', 'pull_request']);
  const fast = runSelector(shallow, ['main', 'pull_request'], { CI_VERIFIED_PR_BASE: base });
  const expectedPaths = ['backend/remove.py', 'frontend/rename.ts', 'safe.md'];
  const expected = affected.classify(expectedPaths);
  assert(
    fast.outputs === legacy.outputs &&
      fast.outputs ===
        Object.entries(expected)
          .map(([key, value]) => `${key}=${value}`)
          .join('\n') &&
      [fast, legacy].every(({ files }) => JSON.stringify(files) === JSON.stringify(expectedPaths)),
    'Shallow selection matches full history for deleted and renamed-away files, excluding base-only changes',
  );
  assert(
    ['push', 'merge_group', 'workflow_dispatch'].every((event) =>
      runSelector(shallow, ['main', event], { CI_VERIFIED_PR_BASE: base })
        .outputs.split('\n')
        .every((outputLine) => outputLine.endsWith('=true')),
    ),
    'Pushes, merge queues and manual runs retain the full suite',
  );
}

function testChangelogCheck() {
  const cwd = makeTempDir('antares-pr-changelog-');
  const write = (file, contents) => {
    const target = path.join(cwd, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
  };
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const commit = () => {
    git('add', '--', '*.md', 'package.json', '*.js');
    git('commit', '--quiet', '-m', 'Fixture');
    return git('rev-parse', 'HEAD');
  };
  const runCheck = (args, directory = cwd) =>
    spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'check-pr-changelog.js'), ...args], {
      cwd: directory,
      encoding: 'utf8',
    });

  git('init', '--quiet', '--initial-branch=base');
  git('config', 'user.name', 'Antares tests');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgSign', 'false');
  git('config', 'core.hooksPath', path.join(cwd, '.git', 'hooks'));
  git('config', 'core.autocrlf', 'false');
  const changelog =
    '# Changelog\n\n## [Unreleased]\n\n### Fixed\n\n- Nota heredada.\n  Con detalle.\n\n' +
    '## [1.0.0] — 2026-10-01\n\n### Added\n\n- Nota publicada.\n';
  write('CHANGELOG.md', changelog);
  write('package.json', '{"version":"1.0.0"}\n');
  write('electron/existing.js', 'module.exports = 1;\n');
  write('tests/existing.js', 'module.exports = 2;\n');
  const forkPoint = commit();
  write('CHANGELOG.md', changelog.replace('- Nota heredada.\n  Con detalle.\n', ''));
  const base = commit();
  assert(runCheck([base, base]).status === 1, 'An empty PR diff fails');

  const cases = [
    ['A PR without a changelog entry fails even if its HEAD inherited one from the common base', 1],
    [
      'A new note in Unreleased satisfies a normal PR',
      0,
      changelog.replace('- Nota heredada.', '- Nota nueva.\n- Nota heredada.'),
    ],
    [
      'A substantive update to a pending note also passes',
      0,
      changelog.replace('Con detalle.', 'Con información actualizada.'),
    ],
    ['A changelog edit outside Unreleased fails', 1, changelog.replace('Nota publicada.', 'Nota histórica editada.')],
    [
      'A duplicate inherited note fails',
      1,
      changelog.replace('### Fixed', '### Fixed\n\n- Nota heredada. Con detalle.'),
    ],
    ['Whitespace and reflow alone fail', 1, changelog.replace('heredada.\n  Con detalle.', 'heredada.  Con\tdetalle.')],
    ['An empty bullet and a new heading fail', 1, changelog.replace('### Fixed', '### Changed\n\n- \n\n### Fixed')],
    [
      'A bullet inside fenced code fails',
      1,
      changelog.replace('### Fixed', '### Fixed\n\n```md\n- Nota de ejemplo.\n```'),
    ],
    ['An entry hidden in a comment fails', 1, changelog.replace('### Fixed', '### Fixed\n\n<!--\n- Nota oculta.\n-->')],
    ['Deleting a continuation without adding content fails', 1, changelog.replace('  Con detalle.\n', '')],
    [
      'Deleting note text and adding an unrelated line fails',
      1,
      changelog.replace('  Con detalle.\n', '').replace('# Changelog', '# Changelog\n\nKeep a Changelog'),
    ],
    ['Replacing the changelog with an empty file fails', 1, ''],
  ];
  const refs = cases.map((_, index) => `refs/heads/notes-${index}`);
  const data = (text) => `data ${Buffer.byteLength(text)}\n${text}\n`;
  const commits = cases.map(([label, , notes], index) =>
    `commit ${refs[index]}\ncommitter Antares tests <test@example.invalid> 1700000000 +0000\n` +
    data(label) + `from ${forkPoint}\n` +
    'M 100644 inline electron/existing.js\n' + data('module.exports = 3;\n') +
    (notes === undefined ? '' : 'M 100644 inline CHANGELOG.md\n' + data(notes)),
  );
  execFileSync('git', ['fast-import', '--quiet'], { cwd, input: commits.join('\n') });
  const heads = git('rev-parse', ...refs).split(/\r?\n/);
  for (const [index, [label, expected]] of cases.entries()) {
    const result = runCheck([base, heads[index]]);
    assert(result.status === expected && (expected === 0 || result.stderr.includes('CHANGELOG.md')), label);
  }

  git('switch', '--quiet', '--detach', forkPoint);
  write('AGENTS.md', 'Development notes\n');
  write('docs/verification/README.md', 'Verification notes\n');
  git('mv', 'tests/existing.js', 'tests/renamed.js');
  assert(runCheck([base, commit()]).status === 0, 'A PR touching only internal docs and isolated tests is exempt');
  git('mv', 'electron/existing.js', 'tests/moved-from-product.js');
  assert(runCheck([base, commit()]).status === 1, 'A rename from product code into tests still requires a note');
  git('switch', '--quiet', '--detach', forkPoint);
  git('mv', 'tests/existing.js', 'electron/moved-from-tests.js');
  assert(runCheck([base, commit()]).status === 1, 'A rename from tests into product code still requires a note');
  git('switch', '--quiet', '--detach', forkPoint);
  write('README.md', 'Instructions for users and developers\n');
  assert(runCheck([base, commit()]).status === 1, 'An ambiguous documentation path still requires a note');

  git('switch', '--quiet', '--detach', forkPoint);
  write('package.json', '{"version":"1.0.1"}\n');
  write('CHANGELOG.md', changelog.replace('### Fixed', '## [1.0.1] — 2026-12-02\n\n### Fixed'));
  assert(
    runCheck([base, commit()]).status === 0,
    'A version bump can move an Unreleased note into the new dated release',
  );
  write('package.json', '{"version":"1.0.0"}\n');
  assert(runCheck([base, commit()]).status === 1, 'An unmatched dated heading cannot make an inherited note count');

  assert(runCheck([]).stderr.includes('SHA'), 'Calling the check without PR commits reports missing context');
  const shallow = path.join(cwd, 'shallow');
  git('clone', '--quiet', '--depth', '1', '--no-local', '--branch', 'base', cwd, shallow);
  const shallowResult = runCheck([base, base], shallow);
  assert(
    shallowResult.status === 1 && shallowResult.stderr.includes('fetch-depth: 0'),
    'Shallow history fails with a fetch-depth hint',
  );

  git('switch', '--quiet', '--detach', forkPoint);
  const fragment = 'changelog.d/fixed-first-change.md';
  write(fragment, '- Corrige el primer cambio.\n');
  const legacy = commit();
  assert(runCheck([base, legacy]).status === 1, 'A new fragment no longer satisfies the guard');
  write('CHANGELOG.md', changelog.replace('- Nota heredada.', '- Nota nueva.\n- Nota heredada.'));
  assert(runCheck([base, commit()]).status === 1, 'The guard rejects a new fragment even with a valid shared note');

  git('switch', '--quiet', '--detach', legacy);
  git('rm', '--quiet', fragment);
  write('CHANGELOG.md', changelog.replace('### Fixed', '### Changed\n\n- Corrige el primer cambio.\n\n### Fixed'));
  assert(runCheck([legacy, commit()]).status === 1, 'Migration cannot change the category of a deleted fragment');
  write('CHANGELOG.md', changelog.replace('- Nota heredada.', '- Nota nueva.\n- Nota heredada.'));
  assert(runCheck([legacy, commit()]).status === 1, 'Migration cannot drop a fragment even with another valid note');
  write('CHANGELOG.md', changelog.replace('- Nota heredada.', '- Corrige el primer cambio.\n- Nota heredada.'));
  const migrated = commit();
  assert(runCheck([legacy, migrated]).status === 0, 'Migration can move the fragment to its category in Unreleased');
  write('electron/existing.js', 'module.exports = 5;\n');
  assert(runCheck([migrated, commit()]).status === 1, 'A note inherited from the base does not satisfy a later PR');

  write('package.json', '{"version":"1.0.1"}\n');
  write('CHANGELOG.md', changelog.replace('### Fixed', '## [1.0.1] — 2026-12-02\n\n### Fixed'));
  assert(runCheck([migrated, commit()]).status === 1, 'A version bump cannot discard a pending shared note');
}

function assertSingleWorker(config, label) {
  assert(
    config.includes('fileParallelism: false') && config.includes('maxWorkers: 1'),
    `${label} runs Vitest with deterministic single-worker scheduling`,
  );
}

function run() {
  console.log('Testing CI/CD workflow safety and reproducibility...\n');

  const ci = fs.readFileSync(CI_PATH, 'utf8');
  const release = fs.readFileSync(RELEASE_PATH, 'utf8');
  const setupCi = fs.readFileSync(SETUP_CI_PATH, 'utf8');
  const runner = fs.readFileSync(RUNNER_PATH, 'utf8');
  const prePushHook = fs.readFileSync(PREPUSH_HOOK_PATH, 'utf8');
  const prePushCheck = fs.readFileSync(PREPUSH_CHECK_PATH, 'utf8');
  const packageJson = JSON.parse(fs.readFileSync(PACKAGE_PATH, 'utf8'));
  const frontendPackageJson = JSON.parse(fs.readFileSync(FRONTEND_PACKAGE_PATH, 'utf8'));
  const nodeVersion = fs.readFileSync(NODE_VERSION_PATH, 'utf8').trim();
  const viteConfig = fs.readFileSync(VITE_CONFIG_PATH, 'utf8');
  const staticVitestConfig = fs.readFileSync(STATIC_VITEST_CONFIG_PATH, 'utf8');
  const pangoSetup = fs.readFileSync(PANGO_SETUP_PATH, 'utf8');
  const pyproject = fs.readFileSync(PYPROJECT_PATH, 'utf8');
  const minimumPython = pyproject.match(/^requires-python\s*=\s*">=(\d+\.\d+)"/m)?.[1];

  assert(Boolean(minimumPython), 'The backend declares its minimum Python version');
  assert(setupCi.includes(`python-version: '${minimumPython}'`), 'CI installs the minimum supported Python version');
  assert(
    release.includes(`python-version: '${minimumPython}'`),
    'Release packaging installs the minimum supported Python version',
  );

  assert(/permissions:\r?\n\s+contents:\s+read/.test(ci), 'CI has explicit read-only permissions');
  assert(ci.includes('merge_group:'), 'CI runs the full suite in merge_group');
  assert(
    ci.includes("cancel-in-progress: ${{ github.ref != 'refs/heads/main' && github.event_name != 'merge_group' }}"),
    'CI cancels obsolete PR runs without cancelling main or merge_group',
  );
  assert(ci.includes('uses: ./.github/actions/setup-ci'), 'CI reuses the shared setup-ci composite action');
  assert(!/\bnpm\b/.test(ci), 'CI uses bun instead of npm');
  assert(ci.includes('persist-credentials: false'), 'CI checkout does not persist Git credentials');
  assert(ci.includes('filter: blob:none'), 'CI checkout uses blobless clones');
  assertActionsPinned(ci, 'CI');
  const ciJobs = ci.split(/^jobs:\s*$/m)[1] || '';
  const job = (name) =>
    ciJobs.match(new RegExp(`^  ${name}:\\s*\\r?\\n([\\s\\S]*?)(?=^  [\\w-]+:|$(?![\\s\\S]))`, 'm'))?.[1] || '';
  assert(
    job('electron').includes("frontend: 'true'"),
    'Electron tests install frontend dependencies so Agent pages can load Pele',
  );
  const workerJobs = [
    'gitleaks',
    'lint',
    'typecheck',
    'build',
    'contracts',
    'electron',
    'frontend',
    'frontend-shard-2',
    'frontend-shard-3',
    'frontend-shard-4',
    'backend',
  ];
  const workflow = parseYaml(ci);
  const devAuditJobs = ['node-dev-audit', 'audit-python-dev'].filter((name) => name in workflow.jobs);
  const experiments = ['profile-backend-workers', 'profile-electron-cache'];
  assert(
    Object.keys(workflow.jobs).length === workerJobs.length + devAuditJobs.length + experiments.length + 3 &&
      experiments.every(
        (id) =>
          workflow.jobs[id]?.if.startsWith("github.event_name == 'workflow_dispatch' && inputs.ci_profile ==") &&
          !workflow.jobs.verify.needs.includes(id),
      ),
    'Performance experiments are manual and cannot change the required jobs',
  );
  const cacheTrial = workflow.jobs['profile-electron-cache'];
  const publishedElectronSteps = workflow.jobs.electron.steps.filter((step) => step.run);
  assert(
    cacheTrial['runs-on'] === workflow.jobs.electron['runs-on'] &&
      cacheTrial.steps.some((step) => step.with?.['cache-strategy'] === 'stores') &&
      cacheTrial.steps.filter((step) => step.run).every((step, i) => step.run === publishedElectronSteps[i].run) &&
      cacheTrial.steps.filter((step) => step.run).length === publishedElectronSteps.length &&
      parseYaml(setupCi).inputs['cache-strategy'].default === 'directories',
    'The cache trial uses the same Electron checks and runner as the directory-cache baseline',
  );
  const workerTrial = workflow.jobs['profile-backend-workers'];
  assert(
    workerTrial['runs-on'] === workflow.jobs.backend['runs-on'] &&
      workerTrial.steps.some((step) => step.run === './scripts/install-ci-pango.ps1') &&
      workerTrial.steps.some((step) => step.run === 'python scripts/benchmark-ci-backend.py'),
    'The worker trial mirrors the backend runner and Pango validation',
  );
  const secretScan = workflow.jobs.gitleaks;
  assert(
    !secretScan.if &&
      !secretScan.needs &&
      !secretScan['continue-on-error'] &&
      secretScan.permissions.contents === 'read' &&
      secretScan.steps[0].with['fetch-depth'] === 0 &&
      secretScan.steps[0].with['persist-credentials'] === false,
    'Gitleaks always gates CI and checks out the complete commit range with read-only access',
  );
  const scanStep = secretScan.steps.find((step) => step.name === 'Scan new commits');
  const scannerInstaller = secretScan.steps.find((step) => step.name === 'Install Gitleaks');
  assert(
    /^gacts\/gitleaks@[0-9a-f]{40}$/.test(scannerInstaller?.uses) &&
      scannerInstaller.with.run === 'false' &&
      scanStep.env.SCAN_BASE ===
        '${{ github.event.pull_request.base.sha || github.event.merge_group.base_sha || github.event.before }}' &&
      scanStep.run.includes('$env:SCAN_BASE..HEAD') &&
      scanStep.run.includes('--redact --config .gitleaks.toml "--log-opts=') &&
      secretScan.steps.every((step) => !step.uses?.includes('upload-artifact')) &&
      secretScan.steps.some((step) => step.run === './tests/test-gitleaks.ps1'),
    'Gitleaks scans the event commit range with redaction, runs the scanner regression, and publishes no report',
  );

  const templateCheck = workflow.jobs.lint.steps.find((step) => step.run?.includes('bun run check:templates'));
  const [templateBinary, templateDirectory, ...templateOptions] = packageJson.scripts['check:templates'].split(' ');
  assert(
    Boolean(templateCheck) &&
      templateBinary === 'jscpd' &&
      templateDirectory === 'backend/templates' &&
      templateOptions.join(' ') === '--min-tokens 70 --threshold 3' &&
      packageJson.scripts['ci:quality'].includes('bun run check:templates'),
    'Local and GitHub CI enforce the 3% duplication threshold on bundled templates',
  );
  const templateFixture = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-template-duplication-'));
  try {
    const css = Array.from(
      { length: 24 },
      (_, i) => `.fixture-${i} { width: ${i}px; height: ${i + 24}px; margin: ${i + 48}px; }`,
    ).join('\n');
    const cli = path.join(ROOT, 'node_modules', 'jscpd', 'bin', 'jscpd');
    const scan = () =>
      spawnSync(process.execPath, [cli, '.', ...templateOptions], {
        cwd: templateFixture,
        encoding: 'utf8',
      });
    fs.writeFileSync(path.join(templateFixture, 'original.css'), css);
    assert(scan().status === 0, 'The template duplication check accepts a single stylesheet');
    fs.writeFileSync(path.join(templateFixture, 'duplicate.css'), css);
    const duplicateScan = scan();
    assert(
      duplicateScan.status === 1 && /threshold/i.test(duplicateScan.stdout + duplicateScan.stderr),
      'The template duplication check rejects repeated stylesheet content',
    );
  } finally {
    fs.rmSync(templateFixture, { recursive: true, force: true });
  }
  const mockEval = workflow.jobs.electron.steps.find((step) => step.run?.includes('agent-eval.js --mock'));
  const realEval = workflow.jobs['agent-eval-real'];
  const realStep = realEval.steps.find((step) => step.run?.includes('agent-eval.js --provider openai'));
  assert(
    mockEval?.if === '${{ !cancelled() && matrix.shard == 3 }}' && !mockEval['continue-on-error'] && !mockEval.env,
    'The credential-free mock eval gates Electron CI and reports even after a test failure',
  );
  assert(
    workflow.on.workflow_dispatch.inputs.agent_eval_real.default === false &&
      realEval.if === "github.event_name == 'workflow_dispatch' && inputs.agent_eval_real" &&
      realStep?.env.AGENT_EVAL_OPENAI_API_KEY === '${{ secrets.ANTARES_AGENT_EVAL_OPENAI_API_KEY }}',
    'Only a manual opt-in job supplies the real provider credentials',
  );
  for (const name of ['agent-eval-mock', 'agent-eval-real']) {
    const steps = name === 'agent-eval-mock' ? workflow.jobs.electron.steps : realEval.steps;
    const upload = steps.find((step) => step.with?.name === name);
    assert(
      upload?.if === (name === 'agent-eval-mock' ? 'always() && matrix.shard == 3' : 'always()') &&
        upload.with.path === 'benchmarks/agent-eval/*.json',
      `${name} uploads reports on failure too`,
    );
  }
  const matrixJobs = ['electron', 'backend', 'profile-electron-cache'];
  assert(
    Object.entries(workflow.jobs).every(([id, config]) =>
      matrixJobs.includes(id)
        ? config.strategy?.['fail-fast'] === false &&
          JSON.stringify(config.strategy.matrix) === JSON.stringify({ shard: [1, 2, 3, 4] })
        : !config.strategy,
    ),
    'Only backend, Electron and its manual cache comparison fan out to four required shards each',
  );
  for (const id of ['electron', 'profile-electron-cache']) {
    const steps = workflow.jobs[id].steps;
    assert(
      steps.some((step) => step.run?.endsWith('run-test-suites.js electron ${{ matrix.shard }}/4')) &&
        steps.find((step) => step.run?.endsWith('run-test-suites.js turns'))?.if === 'matrix.shard == 4' &&
        steps.find((step) => step.run?.includes('agent-eval.js --mock'))?.if ===
          '${{ !cancelled() && matrix.shard == 3 }}',
      `${id} partitions Electron and runs turns and the mock evaluation once`,
    );
  }
  const files = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const heavy = ['runtime', 'recovery', 'tasks', 'events'].map((name) => `test-agent-${name}.js`);
  const inputs = [...files, ...heavy, ...Array.from({ length: 200 }, (_, i) => `new-${i}.js`)];
  const groups = [1, 2, 3, 4].map((index) => selectShard(inputs, `${index}/4`));
  assert(
    groups.flat().sort().join() === [...inputs].sort().join() &&
      groups[0][0] === heavy[0] && groups[1][0] === heavy[1] &&
      groups[2].length > 0 && groups[2].length < groups[3].length &&
      groups[3].length < groups[0].length &&
      groups.every((group, i) => group.join() === selectShard([...inputs].reverse(), `${i + 1}/4`).join()),
    'Slow Electron files start first and leave room for evaluation and turns regardless of discovery order',
  );
  const partition = [1, 2, 3, 4].flatMap((index) => selectShard(files, `${index}/4`));
  assert(
    selectShard(files) === files && partition.sort().join() === files.join(),
    'Electron sharding covers the unsharded pool exactly once, including the uneven tail',
  );
  for (const invalid of ['0/4', '5/4', '1/0', '1/8']) {
    require('node:assert').throws(() => selectShard(files, invalid), /Invalid shard/);
  }
  assert(!ci.includes('ubuntu-latest'), 'PR CI runs only on Windows');
  for (const name of [...workerJobs, 'node-dev-audit', 'changes', 'verify']) {
    assert(
      job(name).includes('windows-latest') && job(name).includes('blacksmith-'),
      `${name} routes Windows jobs to Blacksmith when enabled with windows-latest fallback`,
    );
  }
  const selectedJobs = workerJobs.filter((name) => name !== 'lint' && name !== 'gitleaks');
  for (const name of selectedJobs) {
    assert(
      job(name).includes('needs: changes'),
      `${name} waits only for the changes selector before its affected gate`,
    );
  }
  assert(!job('lint').includes('needs:'), 'Lint stays unselected so changed-file format and audits always gate the PR');
  const lintSteps = workflow.jobs.lint.steps;
  const lintCheckout = lintSteps.find((step) => step.name === 'Checkout repository');
  const changelogCheck = lintSteps.find((step) => step.name === 'Check PR changelog');
  assert(
    changelogCheck?.if === "github.event_name == 'pull_request'" &&
      changelogCheck.env.PR_BASE_SHA === '${{ github.event.pull_request.base.sha }}' &&
      changelogCheck.env.PR_HEAD_SHA === '${{ github.event.pull_request.head.sha }}' &&
      changelogCheck.run === 'node scripts/check-pr-changelog.js "$env:PR_BASE_SHA" "$env:PR_HEAD_SHA"' &&
      lintCheckout?.with['fetch-depth'] === 0 &&
      lintCheckout.with['persist-credentials'] === false &&
      lintCheckout.with.filter === undefined &&
      workflow.jobs.verify.needs.includes('lint'),
    'The final gate requires changelog lint using full commit and blob history without retaining credentials',
  );
  testChangelogCheck();
  testShallowPullRequestSelection();
  const devAudit = workflow.jobs['node-dev-audit'];
  const rollout = workflow.jobs.changes.steps.find((step) => step.id === 'audit-rollout');
  const verify = workflow.jobs.verify.steps[0];
  assert(
    devAudit.needs === 'changes' &&
      !devAudit.if &&
      devAudit.steps.some((step) => step.run === 'bun run audit:node:dev') &&
      devAudit['continue-on-error'] === "${{ needs.changes.outputs.node-dev-audit-advisory == 'true' }}" &&
      workflow.jobs.changes.outputs['node-dev-audit-advisory'] === '${{ steps.audit-rollout.outputs.advisory }}' &&
      verify.env.NODE_DEV_AUDIT_ADVISORY === '${{ needs.changes.outputs.node-dev-audit-advisory }}' &&
      verify.env.NODE_DEV_AUDIT_RESULT === '${{ needs.node-dev-audit.result }}',
    'CI always runs the separate dev audit and shares its rollout phase with the required check',
  );
  const gateByJob = {
    typecheck: 'typecheck',
    build: 'build',
    contracts: 'contracts',
    electron: 'electron',
    frontend: 'frontend',
    'frontend-shard-2': 'frontend',
    'frontend-shard-3': 'frontend',
    'frontend-shard-4': 'frontend',
    backend: 'backend',
  };
  for (const [name, gate] of Object.entries(gateByJob)) {
    assert(
      job(name).includes(`if: needs.changes.outputs.${gate} == 'true'`),
      `${name} only runs on PRs whose changed files affect the ${gate} area`,
    );
  }
  for (const output of Object.values(gateByJob)) {
    assert(
      workflow.jobs.changes.outputs[output] ===
        `\${{ github.event_name != 'pull_request' && 'true' || steps.affected.outputs.${output} }}`,
      `changes selects ${output} unconditionally outside PRs and requires its classifier result on PRs`,
    );
  }
  assert(
    job('changes').includes('node scripts/ci-affected.js'),
    'The changes job delegates affected selection to the versioned classifier',
  );
  const selectorCheckouts = workflow.jobs.changes.steps.filter((step) => step.uses?.startsWith('actions/checkout@'));
  assert(
    selectorCheckouts.length === 2 &&
      selectorCheckouts.every(
        ({ with: options }) =>
          options.filter === 'blob:none' &&
          options['sparse-checkout'] === '/scripts/ci-affected.js' &&
          options['sparse-checkout-cone-mode'] === false,
      ),
    'Both selector checkouts materialize only the classifier',
  );
  assert(
    selectorCheckouts[0].with['fetch-depth'] === 2 &&
      selectorCheckouts[0].if === "github.event_name == 'pull_request'" &&
      workflow.jobs.changes.steps.find((step) => step.id === 'affected').if === "github.event_name == 'pull_request'" &&
      job('changes').includes("steps.merge-parents.outputs.base == ''") &&
      job('changes').includes('fetch-depth: 0') &&
      !job('changes').includes('setup-ci'),
    'The classifier uses shallow Git only with verified merge parents and falls back to full Git history',
  );
  assert(
    affected.AREAS.every((area) => Object.values(gateByJob).includes(area)),
    'Every classifier area gates at least one CI job',
  );
  assert(
    Object.values(affected.classify(['AGENTS.md', 'docs/setup.md'])).every((on) => on === false),
    'Documentation-only changes select no heavy job beyond lint',
  );
  const frontendOnly = affected.classify(['frontend/src/App.tsx']);
  assert(
    frontendOnly.frontend === true &&
      frontendOnly.build === true &&
      frontendOnly.typecheck === true &&
      frontendOnly.contracts === true &&
      frontendOnly.electron === true &&
      frontendOnly.backend === false,
    'A frontend source change selects frontend, build, typecheck and the node tests that read frontend sources, not backend',
  );
  const backendOnly = affected.classify(['backend/services/foo.py', 'tests/test_foo.py']);
  assert(
    backendOnly.backend === true &&
      backendOnly.electron === true &&
      backendOnly.typecheck === true &&
      backendOnly.frontend === false &&
      backendOnly.contracts === true &&
      backendOnly.build === false,
    'A backend change selects backend plus the node tests that spawn or read it, not frontend or build',
  );
  const affectedSource = fs.readFileSync(path.join(ROOT, 'scripts', 'ci-affected.js'), 'utf8');
  assert(
    affectedSource.includes("'--no-renames'") && !affectedSource.includes('--diff-filter'),
    'The selector counts deleted and renamed-away paths so a deletion-only PR cannot skip coverage',
  );
  for (const path of [
    'shared/budgets.json',
    'electron/preload.js',
    'scripts/run-test-suites.js',
    '.github/workflows/ci.yml',
    '.gitattributes',
    'mystery/dir/file.xyz',
  ]) {
    assert(
      Object.values(affected.classify([path])).every((on) => on === true),
      `${path} selects every job: unknown or shared paths must never skip coverage`,
    );
  }
  const shards = ['frontend', 'frontend-shard-2', 'frontend-shard-3', 'frontend-shard-4'];
  for (const [index, name] of shards.entries()) {
    const shard = `${index + 1}/${shards.length}`;
    assert(
      job(name).includes(`with-budget.js 60 -- node scripts/run-test-suites.js frontend ${shard}`),
      `${name} runs shard ${shard} with a 60s budget`,
    );
  }
  assert(
    (ciJobs.match(/with-budget\.js/g) || []).length >= 10,
    'Every measured step enforces a hard wall-clock budget instead of relying on job timeouts',
  );
  const budget = (seconds, script) =>
    spawnSync(process.execPath, ['scripts/with-budget.js', seconds, '--', process.execPath, '-e', script], {
      cwd: ROOT, encoding: 'utf8',
    });
  const fast = budget('10', 'console.log("finished")');
  const slow = budget('0.05', 'setTimeout(() => console.error("finished"), 200)');
  assert(
    fast.status === 0 && !fast.stderr && slow.status === 1 &&
      /still running[\s\S]*finished[\s\S]*exceeded/.test(slow.stderr) &&
      budget('10', 'process.exit(7)').status === 7,
    'Budget warnings precede completion without suppressing diagnostics or child failures',
  );
  assert(
    (ciJobs.match(/timeout-minutes: [23]/g) || []).length >= selectedJobs.length,
    'Checkout and setup steps carry hard timeouts so a hung install fails fast',
  );
  assert(
    prePushHook.includes('node scripts/pre-push-check.js') &&
      prePushHook.includes('refs/heads/"$protected_branch"') &&
      prePushHook.indexOf('protected_branch') < prePushHook.indexOf('pre-push-check.js'),
    'The pre-push hook keeps the main-push guard and then runs the fast changed-file check',
  );
  assert(
    prePushCheck.includes('BUDGET_SECONDS = 9') &&
      prePushCheck.includes('check-format.js') &&
      prePushCheck.includes('oxlint') &&
      prePushCheck.includes('bun'),
    'The pre-push check formats and lints changed files and typechecks with bun check under a 9s cap',
  );
  assert(
    !prePushCheck.includes("['scripts/check-format.js', ...files]"),
    'pre-push does not pass modified files to oxfmt, because oxfmt checks the whole file',
  );
  assert(
    job('lint').includes('with-budget.js 60 -- bun run lint') &&
      job('lint').includes('with-budget.js 30 -- bun run format:check') &&
      job('lint').includes('with-budget.js 60 -- bun run check:any') &&
      job('lint').includes('with-budget.js 30 -- bun run check:ratchet') &&
      job('lint').includes('with-budget.js 60 -- bun run check:complexity') &&
      job('lint').includes('with-budget.js 90 -- bun run audit:python') &&
      job('lint').includes('with-budget.js 60 -- bun run audit:node'),
    'Lint job runs oxlint, ruff, oxfmt, quality ratchet, complexity ratchet, any-guard and dependency audits under hard budgets',
  );
  assert(
    job('typecheck').includes('bun run typecheck:frontend') && job('typecheck').includes('bun run typecheck:backend'),
    'Typecheck job runs bun check and mypy independently of tests and build',
  );
  const assetBuild = workflow.jobs.build.steps.find((step) => step.name === 'Build frontend and check budgets');
  const fullBuild = workflow.jobs.build.steps.find((step) => step.run?.endsWith('-- bun run build:frontend'));
  assert(
    assetBuild?.if === "needs.changes.outputs.typecheck == 'true'" &&
      assetBuild.run.includes('with-budget.js 120 -- bun run --cwd frontend build:assets') &&
      fullBuild?.if === "needs.changes.outputs.typecheck != 'true'" &&
      fullBuild.run.includes('with-budget.js 120') &&
      frontendPackageJson.scripts.build === 'bun check && bun run build:assets' &&
      ['vite.js build', 'node scripts/canvas-appear-budget.mjs', 'node scripts/shell-preload-budget.mjs'].every((check) =>
        frontendPackageJson.scripts['build:assets'].includes(check),
      ),
    'CI omits only the duplicate typecheck, preserving the full build fallback and both bundle checks',
  );
  assert(
    job('contracts').includes('node scripts/run-test-suites.js contracts') &&
      job('contracts').includes('node scripts/check-budgets.js --agent-prompt-only'),
    'Contracts job runs contract suites and agent prompt budget outside the slowest jobs',
  );
  assert(
    job('electron').includes('with-budget.js 200 -- node scripts/run-test-suites.js electron') &&
      job('electron').includes('with-budget.js 60 -- node scripts/run-test-suites.js turns'),
    'Electron job runs electron and turns suites in parallel with build and lint under hard budgets',
  );
  assert(
    pangoSetup.includes('pacman -S mingw-w64-ucrt-x86_64-pango mingw-w64-ucrt-x86_64-harfbuzz') &&
      pangoSetup.includes('libharfbuzz-subset-0.dll') &&
      pangoSetup.includes('assert harfbuzz_subset is not None'),
    'Windows tests install Pango and HarfBuzz together and verify subset support even on cache hits',
  );
  assert(
    runner.includes("ANTARES_RUN_NETWORK_TESTS: '1'") && runner.includes("ANTARES_TEST_UIA_EVENTS: '1'"),
    'The backend suite runs the live map and Windows UI Automation checks',
  );
  assert(
    pangoSetup.includes('if ($LASTEXITCODE -ne 0)') && pangoSetup.includes('exit $LASTEXITCODE'),
    'Pango installation failures stop the backend branch',
  );
  assert(
    !job('lint').includes('install-ci-pango') &&
      !job('frontend').includes('install-ci-pango') &&
      !job('build').includes('install-ci-pango'),
    'Only the backend runner installs Pango',
  );
  assert(
    pangoSetup.includes('WEASYPRINT_DLL_DIRECTORIES=') && pangoSetup.includes('$env:WEASYPRINT_DLL_DIRECTORIES ='),
    'Windows tests configure WeasyPrint DLLs for validation and later steps',
  );
  assert(pangoSetup.includes("pdf.startswith(b'%PDF-')"), 'Fresh and cached runtimes must render a real PDF');
  const pangoValidation = job('backend').indexOf('Install and validate Pango');
  assert(
    pangoValidation >= 0 && pangoValidation < job('backend').indexOf('Run backend, stress, and scalability tests'),
    'Pango validation precedes backend tests',
  );
  assert(
    ci.includes('~/AppData/Local/antares-pango-dlls') && pangoSetup.includes('antares-pango-dlls'),
    'Pango cache stores only the WeasyPrint DLL directory',
  );
  assert(
    ci.includes('steps.runner-image.outputs.version') &&
      ci.includes("hashFiles('scripts/install-ci-pango.ps1')") &&
      !job('backend').includes('restore-keys:'),
    'Pango cache cannot cross runner images or installer versions',
  );
  const regularCiJobs = Object.keys(workflow.jobs)
    .filter((name) => !experiments.includes(name))
    .map(job)
    .join('\n');
  for (const suite of ['contracts', 'backend', 'electron', 'turns']) {
    const calls = regularCiJobs.match(new RegExp(`node scripts/run-test-suites\\.js ${suite}\\b`, 'g')) || [];
    assert(calls.length === 1, `Required Windows CI runs the ${suite} suite exactly once`);
  }
  assert(
    (ciJobs.match(/node scripts\/run-test-suites\.js frontend\b/g) || []).length === 4,
    'Windows CI runs the frontend suite exactly once per shard',
  );
  const frontendSteps = frontendPackageJson.scripts['test:all'].split(' && ');
  assert(
    frontendSteps.length === 5 &&
      [1, 2, 3, 4].every((index) => frontendSteps[index - 1] === `bun run test -- --shard=${index}/4`) &&
      frontendSteps[4] === 'bun run test:static',
    'Local frontend CI runs all four Windows shards in separate processes and the static suite once',
  );
  assert(
    runner.includes("run(bunCommand, ['run', 'test', '--', `--shard=${shard}`], frontend)"),
    'The test runner forwards the shard to Vitest via bun',
  );
  assert(
    runner.includes("return shard.split('/')[0] === '1';") &&
      runner.includes('if (isStaticFrontendShard(shard))') &&
      runner.includes("run(bunCommand, ['run', 'test:static'], frontend)"),
    'The single-worker static suite runs exactly once, in the first shard',
  );
  assert(
    runner.includes("run(bunCommand, ['run', 'test:all'], frontend)"),
    'The unsharded frontend suite still runs every frontend test',
  );
  assert(
    !/run: node scripts\/run-test-suites\.js\s*$/m.test(ci),
    'CI does not repeat the full suite alongside parallel suites',
  );
  assert(
    workflow.jobs.verify.name === 'Lint, audit, and test (Windows)' &&
      workflow.jobs.verify.if === 'always()' &&
      ['changes', 'node-dev-audit', ...workerJobs].every((name) => workflow.jobs.verify.needs.includes(name)) &&
      workflow.jobs.verify.needs.length === workerJobs.length + 2,
    'The existing required check always evaluates the selector and every worker job',
  );
  assert(
    ['changes', ...workerJobs].every((name) => job('verify').includes(`needs.${name}.result`)) &&
      job('verify').includes("$gate -cnotin @('true', 'false')") &&
      job('verify').includes("$gate -ceq 'true' -and $result -ne 'success'") &&
      job('verify').includes("$gate -ceq 'false' -and $result -ne 'success' -and $result -ne 'skipped'"),
    'The required check fails selected jobs unless they succeed and rejects failures in unselected jobs',
  );
  for (const output of new Set(Object.values(gateByJob))) {
    assert(
      job('verify').includes(`needs.changes.outputs.${output}`),
      `The required check reads the ${output} selection to validate skips`,
    );
  }
  assert(
    job('backend').includes(
      'PYTEST_ADDOPTS: "-m \'not slow or ci_stress\' --dist=worksteal --durations=25 --junitxml=.pytest_cache/ci-backend.xml"',
    ) &&
      workflow.jobs.backend.steps.find((step) => step.id === 'backend-tests').env.ANTARES_PYTEST_SHARD ===
        '${{ matrix.shard }}/4' &&
      job('backend').includes('with-budget.js 300 -- node scripts/run-test-suites.js backend') &&
      pyproject.includes("-m 'not slow'") &&
      pyproject.includes('"ci_stress:'),
    'Windows CI runs the default backend selection and the CI stress tests together on each backend shard',
  );
  const backendReport = workflow.jobs.backend.steps.find((step) => step.name === 'Upload backend test diagnostics');
  assert(
    backendReport?.['continue-on-error'] === true &&
      backendReport.if.includes("steps.backend-tests.outcome == 'success'") &&
      backendReport.if.includes("steps.backend-tests.outcome == 'failure'") &&
      backendReport.with.name === 'backend-pytest-junit-${{ matrix.shard }}' &&
      backendReport.with.path === 'backend/.pytest_cache/ci-backend.xml' &&
      backendReport.with['retention-days'] === 7,
    'Backend CI uploads only the JUnit report after pytest runs, including on test failure',
  );
  if (process.platform === 'win32' || process.env.ANTARES_TEST_PWSH === '1') {
    const gate = job('verify').split('        run: |')[1].trim();
    const result = spawnSync(
      'pwsh',
      [
        '-NoProfile',
        '-Command',
        `
      Remove-Item Env:GITHUB_STEP_SUMMARY -ErrorAction SilentlyContinue
      function Invoke-Gate { ${gate} }
      function Get-AuditPhase($date) {
        function Get-Date { return $date }
        $env:GITHUB_OUTPUT = [IO.Path]::GetTempFileName()
        try {
          ${rollout.run}
          return (Get-Content -LiteralPath $env:GITHUB_OUTPUT -Raw).Trim()
        } finally {
          Remove-Item -LiteralPath $env:GITHUB_OUTPUT
        }
      }
      $resultNames = @('TYPECHECK_RESULT', 'BUILD_RESULT', 'CONTRACTS_RESULT', 'ELECTRON_RESULT', 'FRONTEND_RESULT', 'FRONTEND_SHARD_2_RESULT', 'FRONTEND_SHARD_3_RESULT', 'FRONTEND_SHARD_4_RESULT', 'BACKEND_RESULT')
      $gateNames = @('GATE_TYPECHECK', 'GATE_BUILD', 'GATE_CONTRACTS', 'GATE_ELECTRON', 'GATE_FRONTEND', 'GATE_BACKEND')
      function Reset-Env {
        [Environment]::SetEnvironmentVariable('CHANGES_RESULT', 'success')
        [Environment]::SetEnvironmentVariable('GITLEAKS_RESULT', 'success')
        [Environment]::SetEnvironmentVariable('LINT_RESULT', 'success')
        [Environment]::SetEnvironmentVariable('NODE_DEV_AUDIT_RESULT', 'success')
        [Environment]::SetEnvironmentVariable('NODE_DEV_AUDIT_ADVISORY', 'false')
        foreach ($name in $gateNames) { [Environment]::SetEnvironmentVariable($name, 'true') }
        foreach ($name in $resultNames) { [Environment]::SetEnvironmentVariable($name, 'success') }
      }
      function Test-Rejected { try { Invoke-Gate; return $false } catch { return $true } }
      Reset-Env
      Invoke-Gate
      if ((Get-AuditPhase '20261214') -ne 'advisory=true') { throw 'Audit should be advisory before the cutoff' }
      if ((Get-AuditPhase '20261215') -ne 'advisory=false') { throw 'Audit should be required on the cutoff' }
      $env:NODE_DEV_AUDIT_RESULT = 'failure'
      $env:NODE_DEV_AUDIT_ADVISORY = 'true'
      Invoke-Gate
      $env:NODE_DEV_AUDIT_ADVISORY = 'false'
      foreach ($state in @('failure', 'cancelled', 'skipped', '')) {
        $env:NODE_DEV_AUDIT_RESULT = $state
        if (-not (Test-Rejected)) { throw "Gate accepted required dev audit with result $state" }
      }
      Reset-Env
      foreach ($name in $resultNames) {
        foreach ($state in @('failure', 'cancelled', 'skipped', '')) {
          [Environment]::SetEnvironmentVariable($name, $state)
          if (-not (Test-Rejected)) { throw "Gate accepted selected $name=$state" }
        }
        [Environment]::SetEnvironmentVariable($name, 'success')
      }
      foreach ($name in $gateNames) { [Environment]::SetEnvironmentVariable($name, 'false') }
      foreach ($name in $resultNames) { [Environment]::SetEnvironmentVariable($name, 'skipped') }
      Invoke-Gate
      foreach ($name in $gateNames) {
        foreach ($invalid in @('', 'maybe', 'TRUE', 'false ')) {
          [Environment]::SetEnvironmentVariable($name, $invalid)
          if (-not (Test-Rejected)) { throw "Gate accepted invalid $name='$invalid'" }
        }
        [Environment]::SetEnvironmentVariable($name, 'false')
      }
      foreach ($invalid in @('', 'maybe', 'TRUE')) {
        $env:NODE_DEV_AUDIT_ADVISORY = $invalid
        if (-not (Test-Rejected)) { throw "Gate accepted invalid audit phase '$invalid'" }
      }
      $env:NODE_DEV_AUDIT_ADVISORY = 'false'
      $env:GITHUB_STEP_SUMMARY = [IO.Path]::GetTempFileName()
      try {
        $env:GATE_BACKEND = 'bad|value'
        $env:BUILD_RESULT = 'failure'
        if (-not (Test-Rejected)) { throw 'Gate accepted a failed build' }
        $summary = Get-Content -LiteralPath $env:GITHUB_STEP_SUMMARY -Raw
        foreach ($row in @('| backend | invalid | skipped |', '| build | false | failure |', '| frontend shard 4 | false | skipped |')) {
          if (-not $summary.Contains($row)) { throw "Missing summary row: $row" }
        }
        if ($summary.Contains('bad|value')) { throw 'Summary rendered a malformed gate value' }
      } finally {
        Remove-Item -LiteralPath $env:GITHUB_STEP_SUMMARY
        Remove-Item Env:GITHUB_STEP_SUMMARY
        $env:GATE_BACKEND = 'false'
        $env:BUILD_RESULT = 'skipped'
      }
      [Environment]::SetEnvironmentVariable('TYPECHECK_RESULT', 'failure')
      if (-not (Test-Rejected)) { throw 'Gate accepted failure in an unselected job' }
      Reset-Env
      [Environment]::SetEnvironmentVariable('CHANGES_RESULT', 'failure')
      if (-not (Test-Rejected)) { throw 'Gate accepted a failed changes job' }
      Reset-Env
      [Environment]::SetEnvironmentVariable('LINT_RESULT', 'skipped')
      if (-not (Test-Rejected)) { throw 'Gate accepted skipped lint' }
      foreach ($state in @('failure', 'cancelled', 'skipped', '')) {
        Reset-Env
        [Environment]::SetEnvironmentVariable('GITLEAKS_RESULT', $state)
        if (-not (Test-Rejected)) { throw "Gate accepted gitleaks=$state" }
      }
    `,
      ],
      { encoding: 'utf8', windowsHide: true },
    );
    assert(
      result.status === 0,
      `The actual PowerShell gate accepts success plus unselected skips and rejects every other state: ${result.stderr}`,
    );
  }
  const pythonDevAudit = workflow.jobs['audit-python-dev'];
  const lintAudit = workflow.jobs.lint.steps.find((step) => step.run?.includes('bun run audit:python'));
  assert(
    pythonDevAudit?.['continue-on-error'] === true &&
      !workflow.jobs.verify.needs.includes('audit-python-dev') &&
      pythonDevAudit.steps.some((step) => step.run === 'bun run audit:python --include-dev') &&
      lintAudit?.run.includes('bun run audit:python &&') &&
      !lintAudit['continue-on-error'],
    'The dev audit is advisory and the default Python audit still gates lint',
  );
  for (const input of ['node', 'python', 'root', 'frontend']) {
    assert(
      new RegExp(`  ${input}:[\\s\\S]*?default: 'true'`).test(setupCi),
      `Release setup keeps ${input} enabled by default`,
    );
  }
  assert(
    shards.every((name) => job(name).includes("python: 'false'") && job(name).includes("root: 'false'")),
    'Frontend shards skip Python and root Electron installs after moving agent-profiles to root Vitest',
  );
  assert(
    job('backend').includes("frontend: 'false'") && job('backend').includes("root: 'false'"),
    'Backend setup skips both Node installs',
  );
  assert(
    packageJson.scripts['audit:python'].endsWith('python scripts/audit_python.py'),
    'The shared audit uses the tested lock exporter',
  );

  assert(nodeVersion === '22.19.0', '.node-version pins Node 22.19.0');
  assert(setupCi.includes("node-version-file: '.node-version'"), 'setup-ci reads the committed Node version file');
  assert(
    setupCi.includes('path: .venv') && setupCi.includes("hashFiles('uv.lock', 'pyproject.toml')"),
    'setup-ci caches .venv directly keyed by uv.lock and pyproject.toml',
  );
  assert(
    setupCi.includes("hashFiles('frontend/bun.lock')") && setupCi.includes('path: frontend/node_modules'),
    'setup-ci caches frontend/node_modules keyed by frontend/bun.lock',
  );
  assert(
    setupCi.includes('bun install --frozen-lockfile'),
    'setup-ci installs root dependencies with bun install --frozen-lockfile',
  );
  assert(
    setupCi.includes('bun install --frozen-lockfile --cwd frontend'),
    'setup-ci installs frontend dependencies with bun install --frozen-lockfile',
  );
  assert(
    setupCi.includes("hashFiles('bun.lock')") && setupCi.includes('path: node_modules'),
    'setup-ci caches root node_modules keyed by bun.lock',
  );
  assert(fs.existsSync(UV_LOCK_PATH), 'Python toolchain has a committed uv lockfile');
  assert(setupCi.includes('uv sync --locked --extra dev'), 'setup-ci installs Python dependencies from uv.lock');
  assert(
    setupCi.includes('UV_VERSION: 0.11.19') && setupCi.includes('sha256sum -c'),
    'setup-ci installs the pinned uv release verified by SHA-256',
  );
  assert(
    setupCi.includes('BUN_VERSION: 1.4.4') && setupCi.includes('bun-windows-x64.zip'),
    'setup-ci installs the pinned Bun release verified by SHA-256',
  );
  const windowsZipHelper = fs.readFileSync(path.join(path.dirname(SETUP_CI_PATH), 'expand-windows-zip.sh'), 'utf8');
  const setupSteps = parseYaml(setupCi).runs.steps;
  const cacheKey = (id) => setupSteps.find((step) => step.id === id).with.key;
  assert(
    cacheKey('cache-tools').includes('inputs.python') &&
      cacheKey('cache-tools').includes("hashFiles('.github/actions/setup-ci/action.yml')") &&
      cacheKey('cache-root-modules').includes("hashFiles('.node-version', 'scripts/postinstall.js')") &&
      ['cache-root-modules', 'cache-frontend-modules'].every((id) => cacheKey(id).includes('steps.install-bun.outputs.version')),
    'Tool archives and installed dependencies follow their pinned versions and native build inputs',
  );
  for (const name of ['Install Bun', 'Install uv']) {
    const step = setupSteps.find((candidate) => candidate.name === name);
    const expectedHash = name === 'Install Bun' ? 'BUN_WIN_SHA256' : 'UV_WIN_SHA256';
    const checksum = step.run.indexOf(expectedHash);
    const extraction = step.run.indexOf('expand-windows-zip.sh');
    const download = step.run.indexOf('if [[ ! -f "$archive" ]]');
    assert(
      download > step.run.indexOf('archive="$RUNNER_TEMP/antares-ci-tools/') &&
        download >= 0 && step.run.slice(download, checksum).includes('\n  fi\n'),
      `${name} skips only the download on a Windows cache hit and always checks the archive`,
    );
    assert(
      checksum >= 0 && extraction > checksum && step.run.slice(checksum, extraction).includes('sha256sum -c'),
      `${name} verifies the Windows ZIP before extracting it through the shared helper`,
    );
  }
  assert(
    windowsZipHelper.includes('command -v unzip') &&
      windowsZipHelper.includes('Expand-Archive -LiteralPath') &&
      windowsZipHelper.includes('$ErrorActionPreference = "Stop"'),
    'Windows ZIP extraction works when unzip is unavailable and fails on an invalid archive',
  );
  assertActionsPinned(setupCi, 'setup-ci');

  assert(packageJson.scripts['ci:quality'].includes('bun run audit:node'), 'shared CI gate includes Node dependency audits');
  assert(packageJson.scripts['ci:quality'].includes('bun run check:ratchet'), 'shared CI gate includes the quality ratchet');
  assert(packageJson.scripts['ci:quality'].includes('bun run check:complexity'), 'shared CI gate includes the complexity ratchet');
  assert(packageJson.scripts.ci.split(' && ').includes('bun run test'), 'shared CI gate runs the full test suite');
  assert(
    packageJson.scripts['typecheck:backend'].includes(
      'uv run --project . --locked --extra dev mypy --platform win32 backend',
    ),
    'backend typecheck uses the locked Python environment and targets Windows',
  );
  assert(
    packageJson.scripts['lint:fix'].includes('uv run --project . --locked --extra dev ruff check'),
    'Python lint fixes use the locked environment',
  );
  assert(packageJson.scripts.test === 'node scripts/run-test-suites.js', 'full suite delegates to run-test-suites.js');
  assert(
    runner
      .replace(/\s+/g, '')
      .includes("run('uv',['run','--project',ROOT,'--locked','--extra','dev','python','-m','pytest','../tests','-v']"),
    'test runner runs pytest through the locked Python environment',
  );
  assert(
    pyproject.includes('"pytest-xdist>=3.6.0"') && /^addopts\s*=\s*"[^"]*-n 4"/m.test(pyproject),
    'Backend pytest distributes the suite across four workers instead of running serially',
  );
  assert(
    runner.includes('async function runNodeTestsParallel') &&
      runner.includes('const PARALLEL_NODE_CONCURRENCY = readParallelConcurrency()') &&
      runner.includes('ANTARES_NODE_TEST_CONCURRENCY') &&
      runner.includes('await runNodeTestsParallel(selectShard(ELECTRON_TESTS, shard))'),
    'The electron suite runs as a bounded, overridable pool of parallel Node workers',
  );
  assert(
    runner.includes('function ensureElectronBinary()') &&
      runner.indexOf('ensureElectronBinary();') < runner.indexOf('await runNodeTestsParallel(selectShard(ELECTRON_TESTS, shard))'),
    'The electron suite installs the binary once before the parallel pool',
  );
  assert(runner.includes('runNodeTests(CONTRACT_TESTS)'), 'The contract suite stays serial');
  assert(runner.includes('node tests failed:'), 'The Node test pool fails closed naming every failed test file');
  assert(runner.includes("'test-quality-ratchet.js'"), 'test runner treats quality-ratchet as a contract test');
  assert(runner.includes("'test-review-policy.js'"), 'test runner treats review-policy as a contract test');
  assert(
    packageJson.scripts['test:stress'].includes('uv run --project .. --locked --extra dev python -m pytest'),
    'stress tests use the locked Python environment',
  );
  assert(
    viteConfig.includes("pool: 'threads'") &&
      viteConfig.includes('isolate: false') &&
      viteConfig.includes("const parallelTests = process.env.GITHUB_ACTIONS === 'true';") &&
      viteConfig.includes('fileParallelism: parallelTests') &&
      viteConfig.includes('maxWorkers: parallelTests ? 2 : 1') &&
      viteConfig.includes('mockReset: true'),
    'Frontend Vitest keeps one local worker and caps each Actions shard at two shared-state threads',
  );
  assertSingleWorker(staticVitestConfig, 'Static Vitest');
  assert(
    packageJson.scripts['audit:node'].includes('bun audit --omit=dev --audit-level=high') &&
      packageJson.scripts['audit:node'].includes('bun audit --cwd frontend --omit=dev --audit-level=high'),
    'shared Node audit covers Electron and frontend runtime dependencies via bun audit',
  );
  assert(
    packageJson.scripts['audit:node:dev'] ===
      'bun audit --audit-level=high && bun audit --cwd frontend --audit-level=high',
    'The dev audit checks high-severity findings in both lockfiles including dev dependencies',
  );

  const releaseJobs = parseYaml(release).jobs;
  const releaseVerify = releaseJobs.verify;
  const releaseVerifyCheckout = releaseVerify.steps.find((step) => step.name === 'Checkout repository');
  assert(
    releaseVerifyCheckout?.with?.['fetch-depth'] === 0,
    'Release verification fetches the history used by the CI gate',
  );
  const releasePangoStep = releaseVerify.steps.findIndex((step) => step.run === './scripts/install-ci-pango.ps1');
  const releaseCiStep = releaseVerify.steps.findIndex((step) => step.name === 'Run CI checks');
  const plan = releaseJobs.prepare.steps.find((step) => step.id === 'plan').run;
  const releaseChecks = releaseVerify.steps[releaseCiStep];
  assert(
    packageJson.scripts.ci === 'bun run ci:quality && bun run test' &&
      packageJson.scripts.test === 'node scripts/run-test-suites.js' &&
      plan.includes(packageJson.scripts.ci) &&
      plan.includes('suites=["quality","backend","electron","1/4","2/4","3/4","4/4"]') &&
      plan.includes('suites=["legacy"]') &&
      releaseVerify.strategy.matrix.suite === '${{ fromJSON(needs.prepare.outputs.suites) }}' &&
      releaseVerify.strategy['fail-fast'] === false,
    'The release matrix covers the shared quality gate and all test groups with a serial fallback for old tags',
  );
  assert(
    releaseVerify.needs === 'prepare' &&
      releaseJobs.build.needs.join() === 'prepare,verify' &&
      releaseJobs.publish.needs.join() === 'build' &&
      [releaseVerify, releaseJobs.build].every(
        (job) =>
          job.steps.find((step) => step.name === 'Checkout repository').with.ref === '${{ needs.prepare.outputs.commit }}',
      ),
    'All shards and the gated build check out the same release commit',
  );
  assert(
    releaseVerify['runs-on'] === workflow.jobs.backend['runs-on'] &&
      releasePangoStep >= 0 &&
      releasePangoStep < releaseCiStep &&
      releaseVerify.steps[releasePangoStep].if === "matrix.suite == 'backend' || matrix.suite == 'legacy'",
    'Release runs the full CI gate with the Windows backend runtime',
  );
  for (const name of ['verify', 'build']) {
    assert(
      releaseJobs[name].steps.some((step) => step.uses === './.github/actions/setup-ci'),
      `Release ${name} reuses the shared setup-ci action`,
    );
  }
  assert(!release.includes('continue-on-error: true'), 'Release dependency audits fail closed');
  assert(
    releaseChecks.env.SUITE === '${{ matrix.suite }}' &&
      releaseChecks.run.includes('set -euo pipefail') &&
      releaseChecks.run.includes('legacy) bun run ci ;;') &&
      releaseChecks.run.includes('quality) bun run ci:quality && node scripts/run-test-suites.js contracts ;;') &&
      releaseChecks.run.includes('backend) node scripts/run-test-suites.js backend ;;') &&
      releaseChecks.run.includes(
        'electron) node scripts/run-test-suites.js electron && node scripts/run-test-suites.js turns ;;',
      ) &&
      releaseChecks.run.includes('[1-4]/4) node scripts/run-test-suites.js frontend "$SUITE" ;;') &&
      releaseChecks.run.includes('*) exit 1 ;;') &&
      runner.includes("['contracts', 'backend', 'electron', 'turns', 'frontend']"),
    'Release runs every local CI suite and rejects an unknown partition',
  );
  assert(
    release.includes('Validate required build configuration'),
    'Release rejects missing production build configuration',
  );
  assert(release.includes('Antares-Setup-*.exe'), 'Release allowlists the NSIS installer');
  assert(release.includes('Antares-Portable-*.exe'), 'Release allowlists the portable executable');
  assert(release.includes('latest.yml'), 'Release includes updater metadata');
  assert(release.includes('SHA256SUMS.txt'), 'Release includes generated checksums');
  assert(release.includes('SOURCE_DATE_EPOCH'), 'Release pins SOURCE_DATE_EPOCH from the last commit');
  const electronBuild = releaseJobs.build.steps.find((step) => step.name === 'Build Electron App');
  assert(
    electronBuild?.run === "bun x electron-builder --win --publish never '--config.win.signExecutable=false'" &&
      !release.includes('WINDOWS_CODESIGN_') &&
      !release.includes('CSC_LINK') &&
      !release.includes('Get-AuthenticodeSignature'),
    'Release builds unsigned Windows executables without signing credentials',
  );
  assert(
    release.includes('Sign release checksums (GPG, optional)'),
    'Release includes the optional GPG checksum signature step',
  );
  assert(release.includes('SHA256SUMS.txt.asc'), 'Release uploads the GPG signature of the checksums');
  assert(
    release.includes('expected_count=5') && release.includes('expected_count=6'),
    'Release accepts the asset count with and without GPG signature',
  );
  const uploadBlock = release.slice(
    release.indexOf('uses: actions/upload-artifact'),
    release.indexOf('uses: actions/download-artifact'),
  );
  assert(!uploadBlock.includes('path: dist-electron'), 'Release does not upload the unpacked build directory');
  assert(!release.includes('dist-electron/* \\\n'), 'Release does not pass directories to gh release upload');
  assert(!release.includes('--clobber'), 'Release never deletes published assets during retry');
  assert(release.includes('--draft'), 'Release is created as a draft before asset verification');
  assert(release.includes('--draft=false'), 'Release is promoted only after assets upload successfully');
  assert(release.includes('environment: production'), 'Release publication uses the production environment');
  assertActionsPinned(release, 'Release');

  finish();
}

run();
