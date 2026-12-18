const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const { assert, eq, finish, makeTempDir } = require('./helpers/harness');
const rules = require('../scripts/check-repo-rules.js');
const ratchet = require('../scripts/quality-ratchet.js');

function testMarkdownAllowlist() {
  console.log('\nMarkdown versionado:');
  const allowed = [
    'AGENTS.md',
    'CHANGELOG.md',
    'docs/adr/0001-x.md',
    '.github/pull_request_template.md',
    'backend/x.py',
  ];
  eq(rules.checkMarkdown(allowed).length, 0, 'la allowlist pasa');
  const rejected = rules.checkMarkdown([
    'PLAN.md',
    'CODING_STANDARDS.md',
    'docs/verification/README.md',
    'docs/adr/sub/x.md',
    'changelog.d/fixed-mi-cambio.md',
  ]);
  eq(
    rejected.map((v) => v.file).join(','),
    'PLAN.md,CODING_STANDARDS.md,docs/verification/README.md,docs/adr/sub/x.md,changelog.d/fixed-mi-cambio.md',
    'planes, guías retiradas y subcarpetas se rechazan',
  );
}

function testMockDefaults() {
  console.log('\nImpl por defecto de mocks Vitest:');
  const bad = [
    'const load = vi.fn().mockResolvedValue(null);',
    'export const save = vi.fn().mockReturnValue(1);',
    "vi.mock('@/x', () => ({ f: vi.fn().mockRejectedValueOnce(new Error('x')) }));",
  ].join('\n');
  eq(
    rules
      .checkMockDefaults('a.test.ts', bad)
      .map((v) => v.line)
      .join(','),
    '1,2,3',
    'las impl encadenadas a nivel de módulo disparan',
  );
  const good = [
    'const load = vi.fn(async () => null);',
    'const render = (cb = vi.fn().mockResolvedValue(undefined)) => cb;',
    'beforeEach(() => {',
    '  load.mockResolvedValue(null);',
    '  const local = vi.fn().mockReturnValue(1);',
    '});',
  ].join('\n');
  eq(rules.checkMockDefaults('a.test.ts', good).length, 0, 'impl en fábrica, parámetros y hooks pasan');
}

function testRendererImports() {
  console.log('\nImports del renderer:');
  const bad = [
    "import { ipcRenderer } from 'electron';",
    "import fs from 'fs';",
    "import { join } from 'node:path';",
    "const cp = require('child_process');",
    "const m = await import('os');",
  ].join('\n');
  eq(rules.checkRendererImports('frontend/src/x.ts', bad).length, 5, 'electron y builtins de Node disparan');
  const good = [
    "import { api } from '@/api';",
    "import React from 'react';",
    "import pathish from './path';",
    "import { z } from 'zod';",
  ].join('\n');
  eq(rules.checkRendererImports('frontend/src/x.ts', good).length, 0, 'paquetes y módulos locales pasan');
}

function testCommitSubjects() {
  console.log('\nConventional Commits:');
  const commits = [
    { sha: 'a'.repeat(40), parents: 1, subject: 'feat(canvas): añade guías' },
    { sha: 'b'.repeat(40), parents: 1, subject: 'fix!: rompe algo' },
    { sha: 'c'.repeat(40), parents: 2, subject: 'Merge branch main' },
    { sha: 'd'.repeat(40), parents: 1, subject: 'arregla cosas' },
    { sha: 'e'.repeat(40), parents: 1, subject: 'feature: nope' },
  ];
  eq(
    rules
      .checkCommitSubjects(commits)
      .map((v) => v.file[0])
      .join(','),
    'd,e',
    'solo los asuntos libres disparan; merges exentos',
  );

  const cwd = makeTempDir('antares-repo-rules-');
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '--quiet', '--initial-branch=main');
  git('config', 'user.name', 'Antares tests');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgSign', 'false');
  git('config', 'core.hooksPath', path.join(cwd, '.git', 'hooks'));
  fs.writeFileSync(path.join(cwd, 'a.txt'), '1');
  git('add', 'a.txt');
  git('commit', '--quiet', '-m', 'chore: base');
  const base = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(cwd, 'a.txt'), '2');
  git('commit', '--quiet', '-am', 'cambios varios');
  const renderer = path.join(cwd, 'frontend/src/view.ts');
  fs.mkdirSync(path.dirname(renderer), { recursive: true });
  fs.writeFileSync(renderer, 'export const value = 1;');
  git('add', 'frontend/src/view.ts');
  fs.unlinkSync(renderer);
  require('node:assert/strict').throws(() => rules.checkTree(cwd), { code: 'ENOENT' });
  const range = rules.commitsInRange(base, 'HEAD', cwd);
  eq(range.length, 1, 'el rango excluye la base');
  eq(rules.checkCommitSubjects(range).length, 1, 'un commit real fuera de formato dispara');
}

function testTree() {
  console.log('\nÁrbol actual:');
  const violations = rules.checkTree();
  assert(violations.length === 0, `el repositorio cumple las reglas (${violations.map((v) => v.file).join(', ')})`);
}

function testFixedWaitRatchet() {
  console.log('\nTrinquete de pausas fijas:');
  const dir = makeTempDir('antares-fixed-waits-');
  const write = (rel, content) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  };
  write('tests/test_x.py', 'import time\ntime.sleep(0.5)\nawait_ready(proc)\n');
  write('tests/test-x.js', 'await new Promise((r) => setTimeout(r, 50));\nawait waitFor(() => ok);\n');
  write('frontend/src/a.test.ts', 'await new Promise(resolve => setTimeout(resolve, 10));\n');
  write('backend/worker.py', 'time.sleep(1)\n');
  eq(ratchet.measure(dir).fixedWaitsInTests, 3, 'cuenta pausas en tests y no en código de producción');
}

testMarkdownAllowlist();
testMockDefaults();
testRendererImports();
testCommitSubjects();
testTree();
testFixedWaitRatchet();
finish();
