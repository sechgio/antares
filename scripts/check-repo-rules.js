#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { builtinModules } = require('module');
const { execFileSync } = require('child_process');
const { NOTE_PATH } = require('./lib/changelog-notes');

const ROOT = path.resolve(__dirname, '..');

const MARKDOWN_ALLOWED = [
  /^(?:AGENTS|CHANGELOG|CLAUDE|README)\.md$/,
  NOTE_PATH,
  /^docs\/adr\/[^/]+\.md$/,
  /^\.github\/pull_request_template\.md$/,
];

const CONVENTIONAL_SUBJECT = /^(?:feat|fix|refactor|perf|test|docs|build|ci|chore|style|revert)(?:\([^)]+\))?!?: \S/;

const CHAINED_MOCK_DEFAULT =
  /^(?:(?:export\s+)?(?:const|let|var)\s+\w+\s*=\s*vi\.fn\(\)\s*\.mock(?:Return|Resolved|Rejected)Value(?:Once)?\(|vi\.mock\(.*vi\.fn\(\)\s*\.mock(?:Return|Resolved|Rejected)Value(?:Once)?\()/;

const NODE_BUILTINS = new Set(builtinModules);
const IMPORT_SPECIFIER = /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+|\brequire\(\s*)['"]([^'"]+)['"]/g;

function git(args, cwd = ROOT) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function trackedFiles(cwd = ROOT) {
  return git(['ls-files', '-z'], cwd).split('\0').filter(Boolean);
}

function checkMarkdown(files) {
  return files
    .filter((file) => file.toLowerCase().endsWith('.md'))
    .filter((file) => !MARKDOWN_ALLOWED.some((pattern) => pattern.test(file)))
    .map((file) => ({
      rule: 'tracked-markdown',
      file,
      message: 'Markdown fuera de la allowlist: déjalo local, añádelo a .gitignore o conviértelo en código/test.',
    }));
}

function isFrontendTest(file) {
  return /^frontend\/src\/.*\.test\.tsx?$/.test(file) || /^frontend\/src\/.*__tests__\/.*\.tsx?$/.test(file);
}

function checkMockDefaults(file, source) {
  const out = [];
  source.split('\n').forEach((line, index) => {
    if (CHAINED_MOCK_DEFAULT.test(line)) {
      out.push({
        rule: 'vitest-mock-default',
        file,
        line: index + 1,
        message: 'mockReset borra la impl encadenada fuera de un test; decláralo como vi.fn(impl).',
      });
    }
  });
  return out;
}

function isRendererSource(file) {
  return /^frontend\/src\/.*\.tsx?$/.test(file) && !isFrontendTest(file) && !/\/test-setup\.ts$/.test(file);
}

function isNodeOnlySpecifier(specifier) {
  return (
    specifier === 'electron' ||
    specifier.startsWith('electron/') ||
    specifier.startsWith('node:') ||
    NODE_BUILTINS.has(specifier.split('/')[0])
  );
}

function checkRendererImports(file, source) {
  const out = [];
  for (const match of source.matchAll(IMPORT_SPECIFIER)) {
    if (!isNodeOnlySpecifier(match[1])) continue;
    out.push({
      rule: 'renderer-imports',
      file,
      line: source.slice(0, match.index).split('\n').length,
      message: `El renderer no importa '${match[1]}': pasa por frontend/src/api.ts y el bridge IPC.`,
    });
  }
  return out;
}

function checkCommitSubjects(commits) {
  return commits
    .filter((commit) => commit.parents < 2 && !CONVENTIONAL_SUBJECT.test(commit.subject))
    .map((commit) => ({
      rule: 'conventional-commits',
      file: commit.sha.slice(0, 10),
      message: `Asunto fuera de Conventional Commits: "${commit.subject}" (tipo(scope): descripción).`,
    }));
}

function commitsInRange(base, head, cwd = ROOT) {
  return git(['log', '--format=%H%x1f%P%x1f%s', `${base}..${head}`], cwd)
    .split('\n')
    .filter(Boolean)
    .map((row) => {
      const [sha, parents, subject] = row.split('\x1f');
      return { sha, parents: parents.split(' ').filter(Boolean).length, subject };
    });
}

function checkTree(cwd = ROOT) {
  const files = trackedFiles(cwd);
  const violations = checkMarkdown(files);
  for (const file of files) {
    const scanMocks = isFrontendTest(file);
    const scanImports = isRendererSource(file);
    if (!scanMocks && !scanImports) continue;
    let source;
    try {
      source = fs.readFileSync(path.join(cwd, file), 'utf8');
    } catch {
      continue;
    }
    if (scanMocks) violations.push(...checkMockDefaults(file, source));
    if (scanImports) violations.push(...checkRendererImports(file, source));
  }
  return violations;
}

function render(violations) {
  return violations.map((v) => `  ✗ [${v.rule}] ${v.file}${v.line ? `:${v.line}` : ''} — ${v.message}`).join('\n');
}

function run(argv = process.argv.slice(2)) {
  const rangeIndex = argv.indexOf('--commits');
  const violations =
    rangeIndex === -1 ? checkTree() : checkCommitSubjects(commitsInRange(argv[rangeIndex + 1], argv[rangeIndex + 2]));
  if (violations.length > 0) {
    console.error(`\nReglas del repositorio incumplidas (${violations.length}):\n${render(violations)}\n`);
    process.exit(1);
  }
  console.log('✓ Reglas del repositorio: sin incumplimientos.');
}

if (require.main === module) run();

module.exports = {
  checkMarkdown,
  checkMockDefaults,
  checkRendererImports,
  checkCommitSubjects,
  commitsInRange,
  checkTree,
};
