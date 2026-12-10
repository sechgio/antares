const fs = require('fs');
const path = require('path');
const { execFileSync, execSync, spawnSync } = require('child_process');

const { assert, finish, makeTempDir } = require('./helpers/harness');

const ROOT = path.join(__dirname, '..');
const scriptPath = path.join(ROOT, 'scripts', 'release-loop.js');

function run() {
  console.log('Testing release-loop quality gate...\n');

  const content = fs.readFileSync(scriptPath, 'utf8');
  const loopUtils = fs.readFileSync(path.join(ROOT, 'scripts', 'lib', 'loop-utils.js'), 'utf8');

  assert(content.includes('runQualityGate'), 'quality gate delegates to the shared fail-closed helper');
  assert(loopUtils.includes("runQualityCommand('bun run ci 2>&1'"), 'shared quality gate runs bun run ci');
  assert(
    !content.includes("trySh('bun run lint:python") &&
      !content.includes("trySh('bun run typecheck:backend") &&
      !content.includes("trySh('bun run typecheck:frontend"),
    'quality gate does not swallow mandatory command failures',
  );
  assert(!content.includes("trySh('bun run ci"), 'quality gate cannot fail open');
  assert(!loopUtils.includes("trySh('bun run ci"), 'shared quality gate cannot fail open');

  assert(content.includes('const remoteTag = sh('), 'remote tag lookup must fail closed when git ls-remote fails');
  assert(content.includes('shDetailed('), 'GitHub release lookup must distinguish not-found from command failures');
  assert(
    content.includes('git fetch --dry-run origin main') && content.includes('refreshRemote'),
    'dry-run must not mutate git refs while ship mode refreshes origin/main',
  );

  assert(
    content.includes('HEAD...origin/main') || content.includes('HEAD === origin/main'),
    'release requires local HEAD to equal origin/main',
  );
  assert(content.includes('git tag -a'), 'release creates an annotated tag');
  assert(!content.includes('gh release create'), 'local release loop leaves publication to GitHub Actions');

  try {
    execSync('node --check scripts/release-loop.js', { cwd: ROOT, stdio: 'pipe' });
    assert(true, 'release-loop.js parses without syntax errors');
  } catch {
    assert(false, 'release-loop.js parses without syntax errors');
  }

  const bumpDir = makeTempDir('antares-bump-version-');
  const bumpScript = path.join(ROOT, 'scripts', 'bump-version.js');
  const packagePath = path.join(bumpDir, 'package.json');
  const changelogPath = path.join(bumpDir, 'CHANGELOG.md');
  const changelog = '# Changelog\n\n## [Unreleased]\n\n### Fixed\n\n- Pending fix\n';
  fs.writeFileSync(packagePath, JSON.stringify({ version: '1.2.3' }));
  fs.writeFileSync(changelogPath, changelog);

  const history = '\r\n## [1.2.3] — 2026-12-02\r\n\r\n### Changed\r\n\r\n- Published note\r\n';
  const original = changelog.replace(/\n/g, '\r\n') + history;
  fs.writeFileSync(changelogPath, original);
  execFileSync(process.execPath, [bumpScript, 'patch'], { cwd: bumpDir });
  const updated = fs.readFileSync(changelogPath, 'utf8');

  assert(JSON.parse(fs.readFileSync(packagePath, 'utf8')).version === '1.2.4', 'bump updates the package version');
  assert(
    /## \[Unreleased\]\r\n\r\n## \[1\.2\.4\] — \d{4}-\d{2}-\d{2}/.test(updated) &&
      updated.includes('### Fixed\r\n\r\n- Pending fix') &&
      updated.endsWith(history),
    'Bump dates the pending notes and preserves CRLF and prior releases',
  );

  const empty = spawnSync(process.execPath, [bumpScript, 'patch'], { cwd: bumpDir, encoding: 'utf8' });
  assert(
    empty.status === 1 &&
      empty.stderr.includes('No hay cambios pendientes') &&
      JSON.parse(fs.readFileSync(packagePath, 'utf8')).version === '1.2.4' &&
      fs.readFileSync(changelogPath, 'utf8') === updated,
    'An empty Unreleased stops the bump without changing versions or history',
  );
  fs.writeFileSync(packagePath, JSON.stringify({ version: '1.2.3' }));
  execFileSync(process.execPath, [bumpScript, 'patch'], { cwd: bumpDir });
  assert(fs.readFileSync(changelogPath, 'utf8') === updated, 'Retrying a partial bump does not duplicate the release');

  finish();
}

run();
