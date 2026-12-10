const fs = require('node:fs');

const SECTIONS = ['Added', 'Changed', 'Deprecated', 'Removed', 'Fixed', 'Security'];

function releaseChangelog(content, version, date) {
  const newline = content.includes('\r\n') ? '\r\n' : '\n';
  const entries = content.split(/(?=^## )/m);
  const index = entries.findIndex((entry) => /^## \[Unreleased\][ \t]*\r?\n/.test(entry));
  if (index === -1) throw new Error('Falta ## [Unreleased] en CHANGELOG.md.');
  const pending = entries[index].slice(entries[index].indexOf('\n') + 1).trim();
  const existing = entries.find((entry) => entry.startsWith(`## [${version}] — `));
  if (existing) {
    if (!pending) return content;
    throw new Error(`CHANGELOG.md ya tiene la versión [${version}] y también cambios pendientes.`);
  }
  if (!pending) throw new Error('No hay cambios pendientes en ## [Unreleased] de CHANGELOG.md.');
  entries[index] = ['## [Unreleased]', '', `## [${version}] — ${date}`, '', pending, '', ''].join(newline);
  return entries.join('');
}

function consolidateChangelog(version) {
  const changelog = 'CHANGELOG.md';
  const original = fs.readFileSync(changelog, 'utf8');
  const content = releaseChangelog(original, version, new Date().toISOString().slice(0, 10));
  if (original === content) return;
  const temporary = `${changelog}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, content, 'utf8');
    fs.renameSync(temporary, changelog);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  console.log(`✓ Notas de Unreleased trasladadas a CHANGELOG.md [${version}]`);
}

module.exports = { SECTIONS, consolidateChangelog };
