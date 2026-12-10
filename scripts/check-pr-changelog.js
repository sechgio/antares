#!/usr/bin/env node

const { execFileSync } = require('node:child_process');
const { SECTIONS } = require('./lib/changelog-notes');

const CHANGELOG = 'CHANGELOG.md';
const LEGACY_PREFIX = 'changelog.d/';
const INTERNAL_PATH = /^(?:(?:AGENTS|CODING_STANDARDS|CONTEXT)\.md$|docs\/(?:adr|verification)\/[^/]+\.md$|tests\/)/;

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8' });
}

function parseChangelog(text, addedLines = new Set()) {
  const keepLineBreaks = (hidden) => hidden.replace(/[^\n]/g, '');
  const visible = text
    .replace(/\r\n/g, '\n')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, keepLineBreaks)
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[`~]*[ \t]*$|(?![\s\S]))/gm, keepLineBreaks);
  const addedStarts = new Set();
  for (const [line, { index }] of Array.from(visible.matchAll(/^/gm)).entries()) {
    if (addedLines.has(line + 1)) addedStarts.add(index);
  }

  const all = new Set();
  const unreleased = new Map();
  const addedUnreleased = new Set();
  const releases = new Map();
  let inUnreleased = false;
  let releaseNotes;
  let category;
  for (const match of visible.matchAll(/^(?:(#{2,3})[ \t]+([^\n]*)|[-*][ \t]+(\S.*(?:\n[ \t]+\S.*)*))/gm)) {
    const [entry, level, title, bullet] = match;
    if (level === '##') {
      const heading = title.trim();
      const version = heading.match(/^\[(\d+\.\d+\.\d+)\][ \t]*—[ \t]*\d{4}-\d{2}-\d{2}$/)?.[1];
      inUnreleased = heading === '[Unreleased]';
      releaseNotes = version ? [] : undefined;
      if (version) releases.set(version, releaseNotes);
      category = undefined;
    } else if (level === '###') {
      const name = title.trim();
      category = SECTIONS.includes(name) ? name : undefined;
    } else {
      const note = bullet.replace(/\s+/g, '');
      if (!/[\p{L}\p{N}]/u.test(note)) continue;
      all.add(note);
      const added = Array.from(entry.matchAll(/^/gm)).some(({ index }) => addedStarts.has(match.index + index));
      if (category && inUnreleased) {
        unreleased.set(note, category);
        if (added) addedUnreleased.add(note);
      }
      if (category && releaseNotes) {
        releaseNotes.push({ note, added, category });
      }
    }
  }
  return { all, unreleased, addedUnreleased, releases };
}

function readFile(commit, file) {
  const entry = git(['ls-tree', commit, '--', `:(literal)${file}`]);
  return entry.startsWith('100644 blob ') || entry.startsWith('100755 blob ')
    ? git(['show', `${commit}:${file}`])
    : undefined;
}

function getAddedLines(base, head) {
  const diff = git([
    'diff',
    '--unified=0',
    '--inter-hunk-context=0',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    '-w',
    base,
    head,
    '--',
    CHANGELOG,
  ]);
  const lines = new Set();
  for (const [, start, count = '1'] of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const end = Number(start) + Number(count);
    for (let line = Number(start); line < end; line++) lines.add(line);
  }
  return lines;
}

function readVersion(commit) {
  return JSON.parse(git(['show', `${commit}:package.json`])).version;
}

function checkRelease(before, after, version) {
  const notes = after.releases.get(version);
  if (
    !notes ||
    before.releases.has(version) ||
    !notes.some(({ note, added }) => (added && !before.all.has(note)) || before.unreleased.has(note))
  ) {
    throw new Error(`Añade una entrada nueva ## [${version}] — YYYY-MM-DD en CHANGELOG.md para este PR de versión.`);
  }
  for (const [note, category] of before.unreleased) {
    if (after.unreleased.has(note) || !notes.some((entry) => entry.note === note && entry.category === category)) {
      throw new Error(
        'Traslada todas las notas pendientes de CHANGELOG.md a la nueva versión, conservando su sección.',
      );
    }
  }
  return new Map(notes.map(({ note, category }) => [note, category]));
}

function checkMigratedNotes(base, changes, destination) {
  for (const [file, status] of changes) {
    if (!file.startsWith(LEGACY_PREFIX)) continue;
    if (status !== 'D')
      throw new Error('Usa CHANGELOG.md directamente; no agregues ni edites archivos en changelog.d.');
    const category = SECTIONS.find((section) => file.startsWith(`${LEGACY_PREFIX}${section.toLowerCase()}-`));
    const note = readFile(base, file)?.trim().replace(/^- /u, '').replace(/\s+/g, '');
    if (!category || !note || destination.get(note) !== category) {
      throw new Error(`Conserva la nota de ${file} en su sección de CHANGELOG.md antes de borrar el archivo.`);
    }
  }
}

function main(base, head) {
  const sha = /^[a-f0-9]{40}$/;
  if (!sha.test(base) || !sha.test(head)) throw new Error('Se requieren los SHA de base y head del PR.');
  if (git(['rev-parse', '--is-shallow-repository']).trim() === 'true') {
    throw new Error('Se necesita el historial Git completo para comprobar el changelog (fetch-depth: 0).');
  }

  const mergeBase = git(['merge-base', base, head]).trim();
  const changes = git(['diff', '--name-status', '--no-renames', '-z', mergeBase, head]).split('\0').filter(Boolean);
  const files = new Map();
  for (let index = 0; index < changes.length; index += 2) files.set(changes[index + 1], changes[index]);
  const paths = [...files.keys()];
  if (paths.length > 0 && paths.every((file) => INTERNAL_PATH.test(file))) {
    console.log('Changelog: el PR solo cambia documentación interna o pruebas aisladas.');
    return;
  }

  const before = parseChangelog(readFile(mergeBase, CHANGELOG) ?? '');
  const after = parseChangelog(readFile(head, CHANGELOG) ?? '', getAddedLines(mergeBase, head));
  const newVersion = files.has('package.json') ? readVersion(head) : undefined;
  if (newVersion && newVersion !== readVersion(mergeBase)) {
    checkMigratedNotes(mergeBase, files, checkRelease(before, after, newVersion));
    if (git(['ls-tree', '-r', '--name-only', head, '--', LEGACY_PREFIX]).trim()) {
      throw new Error('Traslada todas las notas antiguas de changelog.d a CHANGELOG.md antes de publicar.');
    }
    console.log('Changelog: el PR incluye las notas de la nueva versión.');
    return;
  }
  checkMigratedNotes(mergeBase, files, after.unreleased);
  if (![...after.addedUnreleased].some((note) => !before.all.has(note))) {
    throw new Error('Añade o actualiza una nota visible y propia del PR bajo ## [Unreleased] en CHANGELOG.md.');
  }
  console.log('Changelog: el PR actualiza CHANGELOG.md [Unreleased].');
}

try {
  main(process.argv[2], process.argv[3]);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
