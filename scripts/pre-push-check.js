#!/usr/bin/env node

const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { resolveBun } = require('./lib/resolve-bun');

const ROOT = path.resolve(__dirname, '..');
const BUDGET_SECONDS = 9;
const JS_EXT = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx']);
const LINT_DIRS = /^(?:frontend\/src|electron|shared|scripts|tests)\//;

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' })
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function changedFiles() {
  const upstream = git(['for-each-ref', '--points-at', 'HEAD', '--format=%(if)%(HEAD)%(then)%(upstream)%(end)'])[0];
  let base = upstream && git(['merge-base', upstream, 'HEAD'])[0];
  if (!base) {
    base = git(['merge-base', 'origin/main', 'HEAD'])[0];
  }
  if (!base) throw new Error('No se pudo calcular la base de los cambios.');
  const committed = git(['diff', '--name-only', '--diff-filter=ACMR', `${base}...HEAD`]);
  const working = git(['diff', '--name-only', '--diff-filter=ACMR', 'HEAD']);
  const staged = git(['diff', '--name-only', '--diff-filter=ACMR', '--cached', 'HEAD']);
  return [...new Set([...committed, ...working, ...staged])].filter((file) => fs.existsSync(path.join(ROOT, file)));
}

function run(label, command, args, cwd = ROOT) {
  const started = Date.now();
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', windowsHide: true });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  if (result.error || result.status !== 0) {
    console.error(`✗ ${label} failed (${seconds}s)`);
    process.exit(result.status ?? 1);
  }
  console.log(`✓ ${label} (${seconds}s)`);
}

const started = Date.now();
const files = changedFiles();
const jsFiles = files.filter((file) => JS_EXT.has(path.extname(file)) && LINT_DIRS.test(file));

console.log(`[pre-push] checking ${files.length} changed file(s)`);
run('format', process.execPath, ['scripts/check-format.js']);
if (jsFiles.length > 0) run('oxlint', resolveBun(), ['x', 'oxlint', '-c', '.oxlintrc.json', ...jsFiles]);
run('typecheck (bun check)', resolveBun(), ['check'], path.join(ROOT, 'frontend'));

const elapsed = (Date.now() - started) / 1000;
console.log(`[pre-push] done in ${elapsed.toFixed(1)}s (budget ${BUDGET_SECONDS}s)`);
if (elapsed > BUDGET_SECONDS) {
  console.error(`[pre-push] exceeded ${BUDGET_SECONDS}s — narrow the checks, do not remove them`);
  process.exit(1);
}
