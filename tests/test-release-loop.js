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
    'quality gate does not swallow mandatory command failures'
  );
  assert(!content.includes("trySh('bun run ci"), 'quality gate cannot fail open');
  assert(!loopUtils.includes("trySh('bun run ci"), 'shared quality gate cannot fail open');

  assert(
    content.includes('const remoteTag = sh('),
    'remote tag lookup must fail closed when git ls-remote fails',
  );
  assert(
    content.includes('shDetailed('),
    'GitHub release lookup must distinguish not-found from command failures',
  );
  assert(
    content.includes('git fetch --dry-run origin main') && content.includes('refreshRemote'),
    'dry-run must not mutate git refs while ship mode refreshes origin/main',
  );

  assert(
    content.includes('HEAD...origin/main') || content.includes('HEAD === origin/main'),
    'release requires local HEAD to equal origin/main'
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

  execFileSync(process.execPath, [bumpScript, 'patch'], { cwd: bumpDir });

  assert(JSON.parse(fs.readFileSync(packagePath, 'utf8')).version === '1.2.4', 'bump updates the package version');
  assert(fs.readFileSync(changelogPath, 'utf8') === changelog, 'bump leaves the manually edited changelog intact');

  const history = '\r\n## [1.2.4] — 2026-12-02\r\n\r\n### Changed\r\n\r\n- Published note\r\n';
  const original = changelog.replace(/\n/g, '\r\n') + history;
  fs.writeFileSync(changelogPath, original);
  const notesDir = path.join(bumpDir, 'changelog.d');
  fs.mkdirSync(notesDir);
  const fix = path.join(notesDir, 'fixed-another-fix.md');
  const feature = path.join(notesDir, 'added-new-feature.md');
  fs.writeFileSync(fix, '- Another fix\r\n');
  fs.writeFileSync(feature, '<!-- Omitted feature -->\n');
  const invalid = spawnSync(process.execPath, [bumpScript, 'patch'], { cwd: bumpDir, encoding: 'utf8' });
  assert(
    invalid.status === 1 &&
      invalid.stderr.includes('added-new-feature.md') &&
      JSON.parse(fs.readFileSync(packagePath, 'utf8')).version === '1.2.4' &&
      fs.readFileSync(changelogPath, 'utf8') === original &&
      fs.existsSync(fix),
    'A malformed fragment stops the bump before changing the changelog or version',
  );
  fs.writeFileSync(feature, '- New feature\n');
  execFileSync(process.execPath, [bumpScript, 'patch'], { cwd: bumpDir });
  const updated = fs.readFileSync(changelogPath, 'utf8');
  assert(
    /## \[Unreleased\]\r\n\r\n## \[1\.2\.5\] — \d{4}-\d{2}-\d{2}/.test(updated) &&
      updated.includes('### Fixed\r\n\r\n- Pending fix\r\n- Another fix') &&
      updated.includes('### Added\r\n\r\n- New feature') &&
      updated.endsWith(history),
    'Bump groups fragments and existing pending notes in the dated release and preserves prior releases',
  );
  assert(fs.readdirSync(notesDir).length === 0, 'Bump removes the incorporated fragments');

  fs.writeFileSync(packagePath, JSON.stringify({ version: '1.2.4' }));
  fs.writeFileSync(fix, '- Another fix\r\n');
  execFileSync(process.execPath, [bumpScript, 'patch'], { cwd: bumpDir });
  assert(
    fs.readdirSync(notesDir).length === 0 && fs.readFileSync(changelogPath, 'utf8') === updated,
    'Retry after writing the release finishes consuming notes without duplicating them',
  );

  finish();
}

run();
