#!/usr/bin/env node

const { execFileSync } = require('node:child_process');
const { NOTE_DIRECTORY, SECTIONS, parseNote } = require('./lib/changelog-notes');

const CHANGELOG = 'CHANGELOG.md';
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
  const unreleased = new Set();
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
      if (category && inUnreleased) unreleased.add(note);
      if (category && releaseNotes) {
        const added = Array.from(entry.matchAll(/^/gm)).some(({ index }) => addedStarts.has(match.index + index));
        releaseNotes.push({ note, added, category });
      }
    }
  }
  return { all, unreleased, releases };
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

function findReleaseNotes(base, head, version) {
  const before = parseChangelog(readFile(base, CHANGELOG) ?? '');
  const after = parseChangelog(readFile(head, CHANGELOG) ?? '', getAddedLines(base, head));
  const releaseNotes = after.releases.get(version);
  if (!releaseNotes || before.releases.has(version)) return undefined;
  const hasNewNote = releaseNotes.some(
    ({ note, added }) =>
      (added && !before.all.has(note)) || (before.unreleased.has(note) && !after.unreleased.has(note)),
  );
  return hasNewNote ? releaseNotes : undefined;
}

function checkReleaseNotes(base, files, releaseNotes, changedNotes) {
  const pending = git(['ls-tree', '-r', '--name-only', '-z', base, '--', `${NOTE_DIRECTORY}/`])
    .split('\0')
    .filter(Boolean);
  for (const file of pending) {
    const { bullet, section } = parseNote(file, readFile(base, file));
    const note = bullet.slice(2).replace(/\s+/g, '');
    if (files.get(file) !== 'D' || !releaseNotes.some((entry) => entry.note === note && entry.category === section)) {
      throw new Error(
        `Mueve ${file} a la sección ${section} de la nueva versión en CHANGELOG.md y elimina el fragmento.`,
      );
    }
  }
  if (changedNotes.some((file) => files.get(file) !== 'D')) {
    throw new Error('El PR de versión solo puede retirar las notas que incorpora a CHANGELOG.md.');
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

  const notes = paths.filter((file) => file.startsWith(`${NOTE_DIRECTORY}/`));
  const newVersion = files.has('package.json') ? readVersion(head) : undefined;
  if (newVersion && newVersion !== readVersion(mergeBase)) {
    const releaseNotes = findReleaseNotes(mergeBase, head, newVersion);
    if (!releaseNotes) {
      throw new Error(
        `Añade una entrada nueva ## [${newVersion}] — YYYY-MM-DD en CHANGELOG.md para este PR de versión.`,
      );
    }
    checkReleaseNotes(mergeBase, files, releaseNotes, notes);
    console.log('Changelog: el PR incluye las notas de la nueva versión.');
    return;
  }
  if (files.has(CHANGELOG)) {
    throw new Error(
      'Reserva CHANGELOG.md para los PR de versión. Añade la nota en changelog.d/, por ejemplo changelog.d/fixed-mi-cambio.md.',
    );
  }
  const [note] = notes;
  if (notes.length !== 1 || files.get(note) !== 'A') {
    throw new Error(
      'Añade un archivo nuevo en changelog.d/ con una línea «- descripción del cambio», por ejemplo changelog.d/fixed-mi-cambio.md. ' +
        'Las notas pendientes pasan a CHANGELOG.md en el PR de versión.',
    );
  }
  const { bullet } = parseNote(note, readFile(head, note));
  const previousNotes = parseChangelog(readFile(mergeBase, CHANGELOG) ?? '').all;
  if (previousNotes.has(bullet.slice(2).replace(/\s+/g, ''))) {
    throw new Error(`${note}: añade una nota propia del PR. Esa nota ya existe en CHANGELOG.md.`);
  }
  console.log(`Changelog: el PR aporta ${note}.`);
}

try {
  main(process.argv[2], process.argv[3]);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
