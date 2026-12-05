const fs = require('node:fs');
const path = require('node:path');

const NOTE_DIRECTORY = 'changelog.d';
const SECTIONS = ['Added', 'Changed', 'Deprecated', 'Removed', 'Fixed', 'Security'];
const SECTION_NAMES = new Map(SECTIONS.map((section) => [section.toLowerCase(), section]));
const NOTE_PATH = new RegExp(
  String.raw`^changelog\.d/(${[...SECTION_NAMES.keys()].join('|')})-[a-z0-9]+(?:-[a-z0-9]+)*\.md$`,
);

function parseNote(file, source) {
  const [, section] = NOTE_PATH.exec(file) ?? [];
  const bullet = source?.trimEnd();
  if (!section || !/^- [^\r\n]+$/u.test(bullet ?? '') || bullet.includes('<!--') || !/[\p{L}\p{N}]/u.test(bullet)) {
    throw new Error(
      `${file}: usa un nombre como changelog.d/fixed-mi-cambio.md y una línea «- descripción del cambio». ` +
        `Prefijos disponibles: ${[...SECTION_NAMES.keys()].join(', ')}.`,
    );
  }
  return { section: SECTION_NAMES.get(section), bullet };
}

function addNotes(body, notes, newline) {
  const sections = body.split(/(?=^### )/m);
  for (const section of SECTIONS) {
    const bullets = notes.filter((note) => note.section === section).map((note) => note.bullet);
    if (bullets.length === 0) continue;
    const index = sections.findIndex((text) => text.split(/\r?\n/, 1)[0].trimEnd() === `### ${section}`);
    if (index === -1) {
      sections.push(`### ${section}${newline.repeat(2)}${bullets.join(newline)}${newline.repeat(2)}`);
    } else {
      const existingLines = new Set(sections[index].split(/\r?\n/));
      const newBullets = bullets.filter((bullet) => !existingLines.has(bullet));
      if (newBullets.length > 0) {
        sections[index] = `${sections[index].trimEnd()}${newline}${newBullets.join(newline)}${newline.repeat(2)}`;
      }
    }
  }
  return sections.join('');
}

function releaseChangelog(content, version, date, notes) {
  const newline = content.includes('\r\n') ? '\r\n' : '\n';
  const releases = content.split(/(?=^## )/m);
  const existing = releases.find((entry) => entry.startsWith(`## [${version}] — `));
  if (existing) {
    if (addNotes(existing, notes, newline) === existing) return content;
    throw new Error(`La entrada [${version}] de CHANGELOG.md existe y faltan notas pendientes por incorporar.`);
  }

  const index = releases.findIndex((entry) => /^## \[Unreleased\][ \t]*\r?\n/.test(entry));
  if (index === -1) throw new Error('Falta ## [Unreleased] en CHANGELOG.md.');
  const body = releases[index].slice(releases[index].indexOf('\n') + 1).trim();
  const notesBody = addNotes(body ? `${body}${newline.repeat(2)}` : '', notes, newline).trimEnd();
  releases[index] = ['## [Unreleased]', '', `## [${version}] — ${date}`, '', notesBody, '', ''].join(newline);
  return releases.join('');
}

function consolidateChangelog(version) {
  const directory = fs.lstatSync(NOTE_DIRECTORY, { throwIfNoEntry: false });
  if (!directory) return;
  if (!directory.isDirectory()) throw new Error(`${NOTE_DIRECTORY} debe ser un directorio de notas.`);
  const files = fs
    .readdirSync(NOTE_DIRECTORY, { withFileTypes: true })
    .filter((entry) => entry.name.endsWith('.md'))
    .sort((left, right) => left.name.localeCompare(right.name, 'en'));
  if (files.length === 0) return;
  const notes = files.map((entry) => {
    const file = path.posix.join(NOTE_DIRECTORY, entry.name);
    return parseNote(file, entry.isFile() ? fs.readFileSync(file, 'utf8') : undefined);
  });
  const changelogPath = 'CHANGELOG.md';
  const original = fs.readFileSync(changelogPath, 'utf8');
  const date = new Date().toISOString().slice(0, 10);
  const content = releaseChangelog(original, version, date, notes);
  if (original !== content) {
    const temporaryPath = `${changelogPath}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(temporaryPath, content, 'utf8');
      fs.renameSync(temporaryPath, changelogPath);
    } finally {
      fs.rmSync(temporaryPath, { force: true });
    }
  }
  for (const { name } of files) fs.rmSync(path.join(NOTE_DIRECTORY, name), { force: true });
  console.log(`✓ ${files.length} notas incorporadas a CHANGELOG.md [${version}]`);
}

module.exports = { NOTE_DIRECTORY, NOTE_PATH, SECTIONS, consolidateChangelog, parseNote };
