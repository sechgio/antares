#!/usr/bin/env node

const { execFileSync } = require('node:child_process');

const CHANGELOG = 'CHANGELOG.md';
const SECTIONS = new Set(['Added', 'Changed', 'Deprecated', 'Removed', 'Fixed', 'Security']);
const INTERNAL_PATH = /^(?:(?:AGENTS|CODING_STANDARDS|CONTEXT)\.md$|docs\/(?:adr|verification)\/[^/]+\.md$|tests\/)/;

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8' });
}

function noteTexts(text) {
  return Array.from(text.matchAll(/^[-*][ \t]+(\S.*(?:\n[ \t]+\S.*)*)/gm), ([, note]) =>
    note.replace(/\s+/g, ''),
  ).filter((note) => /[\p{L}\p{N}]/u.test(note));
}

function parseChangelog(text) {
  const visible = text
    .replace(/\r\n/g, '\n')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[`~]*[ \t]*$|(?![\s\S]))/gm, '');
  const all = new Set(noteTexts(visible));
  const unreleased = new Set();
  const releases = new Map();
  for (const block of visible.split(/^##[ \t]+/m).slice(1)) {
    const [title, ...subsections] = block.split(/^###[ \t]+/m);
    const heading = title.split('\n', 1)[0].trim();
    const notes = subsections.flatMap((section) => {
      const [category, ...lines] = section.split('\n');
      return SECTIONS.has(category.trim()) ? noteTexts(lines.join('\n')) : [];
    });
    if (heading === '[Unreleased]') {
      for (const note of notes) unreleased.add(note);
    } else {
      const version = heading.match(/^\[(\d+\.\d+\.\d+)\][ \t]*—[ \t]*\d{4}-\d{2}-\d{2}$/)?.[1];
      if (version) releases.set(version, notes);
    }
  }
  return { all, unreleased, releases };
}

function readChangelog(commit) {
  const entry = git(['ls-tree', commit, '--', CHANGELOG]);
  return entry.startsWith('100644 blob ') || entry.startsWith('100755 blob ')
    ? git(['show', `${commit}:${CHANGELOG}`])
    : '';
}

function hasUpdate(base, head) {
  const [added] = git([
    'diff',
    '--numstat',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    '-w',
    base,
    head,
    '--',
    CHANGELOG,
  ]).split('\t');
  if (!(Number(added) > 0)) return false;

  const before = parseChangelog(readChangelog(base));
  const after = parseChangelog(readChangelog(head));
  if ([...after.unreleased].some((note) => !before.all.has(note))) return true;
  if (after.releases.size === 0) return false;

  const version = JSON.parse(git(['show', `${head}:package.json`])).version;
  const releaseNotes = after.releases.get(version);
  if (!releaseNotes?.length || before.releases.has(version)) return false;
  const previousVersion = JSON.parse(git(['show', `${base}:package.json`])).version;
  return (
    version !== previousVersion &&
    releaseNotes.some((note) => !before.all.has(note) || (before.unreleased.has(note) && !after.unreleased.has(note)))
  );
}

function main(base, head) {
  const sha = /^[a-f0-9]{40}$/;
  if (!sha.test(base) || !sha.test(head)) throw new Error('Se requieren los SHA de base y head del PR.');
  if (git(['rev-parse', '--is-shallow-repository']).trim() === 'true') {
    throw new Error('Se necesita el historial Git completo para comprobar el changelog (fetch-depth: 0).');
  }

  const mergeBase = git(['merge-base', base, head]).trim();
  const files = git(['diff', '--name-only', '--no-renames', '-z', mergeBase, head]).split('\0').filter(Boolean);
  if (files.length > 0 && files.every((file) => INTERNAL_PATH.test(file))) {
    console.log('Changelog: el PR solo cambia documentación interna o pruebas aisladas.');
  } else if (files.includes(CHANGELOG) && hasUpdate(mergeBase, head)) {
    console.log('Changelog: el PR incluye una actualización.');
  } else {
    throw new Error(
      'Añade una nota (- …) a CHANGELOG.md bajo ## [Unreleased], en ### Added, Changed, Deprecated, Removed, Fixed o Security. ' +
        'Para un PR de versión, usa una entrada nueva ## [X.Y.Z] — YYYY-MM-DD que coincida con package.json.',
    );
  }
}

try {
  main(process.argv[2], process.argv[3]);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
