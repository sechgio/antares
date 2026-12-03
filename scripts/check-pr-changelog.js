#!/usr/bin/env node

const { execFileSync } = require('node:child_process');

const CHANGELOG = 'CHANGELOG.md';
const SECTIONS = new Set(['Added', 'Changed', 'Deprecated', 'Removed', 'Fixed', 'Security']);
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
  const releases = new Map();
  let section;
  let inCategory = false;
  for (const match of visible.matchAll(/^(?:(#{2,3})[ \t]+([^\n]*)|[-*][ \t]+(\S.*(?:\n[ \t]+\S.*)*))/gm)) {
    const [entry, level, title, bullet] = match;
    if (level === '##') {
      const heading = title.trim();
      const version = heading.match(/^\[(\d+\.\d+\.\d+)\][ \t]*—[ \t]*\d{4}-\d{2}-\d{2}$/)?.[1];
      section = heading === '[Unreleased]' ? unreleased : undefined;
      if (version) {
        section = new Map();
        releases.set(version, section);
      }
      inCategory = false;
    } else if (level === '###') {
      inCategory = SECTIONS.has(title.trim());
    } else {
      const note = bullet.replace(/\s+/g, '');
      if (!/[\p{L}\p{N}]/u.test(note)) continue;
      all.add(note);
      if (section && inCategory) {
        const added = Array.from(entry.matchAll(/^/gm)).some(({ index }) => addedStarts.has(match.index + index));
        if (added || !section.has(note)) section.set(note, added);
      }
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

function hasUpdate(base, head) {
  const addedLines = getAddedLines(base, head);
  if (addedLines.size === 0) return false;

  const before = parseChangelog(readChangelog(base));
  const after = parseChangelog(readChangelog(head), addedLines);
  if ([...after.unreleased].some(([note, added]) => added && !before.all.has(note))) return true;
  if (after.releases.size === 0) return false;

  const version = JSON.parse(git(['show', `${head}:package.json`])).version;
  const releaseNotes = after.releases.get(version);
  if (!releaseNotes?.size || before.releases.has(version)) return false;
  const previousVersion = JSON.parse(git(['show', `${base}:package.json`])).version;
  return (
    version !== previousVersion &&
    [...releaseNotes].some(
      ([note, added]) =>
        (added && !before.all.has(note)) || (before.unreleased.has(note) && !after.unreleased.has(note)),
    )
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
