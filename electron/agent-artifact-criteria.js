'use strict';

const { clean, normalized } = require('./agent-ledger');

const amounts = new Map([
  ['un', 1],
  ['una', 1],
  ['one', 1],
  ['dos', 2],
  ['two', 2],
  ['tres', 3],
  ['three', 3],
  ['cuatro', 4],
  ['four', 4],
  ['cinco', 5],
  ['five', 5],
]);
const quantity = '(\\d+|' + [...amounts.keys()].join('|') + ')';
const fileCount = new RegExp('\\b' + quantity + '\\s+(?:archivos?|files?)\\b', 'gi');
const dimensions = new RegExp(
  '\\b(al menos |como mínimo |at least |exactamente |exactly )?' +
    quantity +
    '\\s+(filas?|rows?|columnas?|columns?)\\b',
  'gi',
);
const formats = new RegExp(
  '(?<![.\\p{L}\\p{N}_])(?:' +
    quantity +
    '\\s+)?(pdf|csv|tsv|xlsx|xlsm|docx|json|ya?ml|txt|excel|hoja de cálculo)s?\\b',
  'giu',
);
const mandatory = /(?:debe incluir|debe contener|must include|must contain)\s+["«]([^"»]+)["»]/gi;
const headers = /(?:\bcolumnas?|\bcolumns?)\s*:?\s+([^.;\n]+)/gi;

function number(text) {
  return amounts.get(text?.toLowerCase()) ?? Number(text ?? 1);
}

function formatMatches(ext, format) {
  if (['excel', 'hoja de cálculo'].includes(format)) return ['xlsx', 'xlsm'].includes(ext);
  if (['yml', 'yaml'].includes(format)) return ['yml', 'yaml'].includes(ext);
  return format === ext;
}

function columns(list) {
  return list
    .split(/\s*(?:,|\s+(?:y|e|and)\s+)\s*/i)
    .map((name) => name.trim().replace(/^["«']|["»']$/g, ''))
    .filter(Boolean);
}

function checkTables(text, files, failures) {
  let tables = files.filter((f) => f.header);
  const checks = Array.from(text.matchAll(dimensions));
  const remaining = text.replace(dimensions, '');
  const names = Array.from(remaining.matchAll(headers), (m) => columns(m[1])).flat();
  if (!checks.length && !names.length) return remaining;
  if (!tables.length) failures.push('No se pudo verificar la tabla solicitada.');
  for (const [, mode, count, kind] of checks) {
    const target = number(count);
    const minimum = mode && !mode.toLowerCase().startsWith('exact');
    tables = tables.filter((f) => {
      const value = /^col/i.test(kind) ? f.header.length : f.rows;
      return minimum ? value >= target : value === target;
    });
    if (!tables.length) failures.push('La tabla no cumple el criterio de ' + (mode || '') + target + ' ' + kind + '.');
  }
  if (names.length && !tables.some((f) => names.every((name) => f.header.map(normalized).includes(normalized(name)))))
    failures.push(
      'Faltan columnas obligatorias en la misma tabla. Se pidieron ' + clean(names.join(', ')).slice(0, 160) + '.',
    );
  return remaining.replace(headers, '');
}

function checkOne(text, files, output, failures, inlineJson) {
  for (const [, required] of text.matchAll(mandatory)) {
    if (!output.includes(required)) failures.push('El informe omite texto obligatorio del criterio de terminado.');
  }
  let remaining = text.replace(mandatory, '');
  for (const [, count] of remaining.matchAll(fileCount)) {
    if (files.length < number(count))
      failures.push('Faltan archivos para completar los ' + number(count) + ' solicitados.');
  }
  remaining = remaining.replace(fileCount, '');
  const types = [];
  for (const [, count, format] of remaining.matchAll(formats)) {
    const type = format.toLowerCase();
    if (inlineJson && type === 'json' && number(count) === 1 && !/\b(?:archivos?|ficheros?|files?)\b/i.test(text))
      continue;
    types.push(type);
    if (files.filter((f) => formatMatches(f.ext, type)).length < number(count))
      failures.push('Falta completar la entrega de ' + number(count) + ' en formato ' + type.toUpperCase() + '.');
  }
  const selected = types.length ? files.filter((f) => types.some((type) => formatMatches(f.ext, type))) : files;
  remaining = checkTables(remaining.replace(formats, ''), selected, failures);
  const rest = remaining.replace(
    /\b(?:generar|crear|entregar?|deliver|create|generate|un|una|la|el|con|de|las|los|y|e|en|and|with|debe|contener|incluir|must|contain|include)\b/gi,
    '',
  );
  return /[\p{L}\p{N}]/u.test(rest);
}

function check(criteria, files, output, failures, inlineJson = false) {
  let manual = false;
  for (const text of new Set(criteria)) {
    if (checkOne(text, files, output, failures, inlineJson)) manual = true;
  }
  return manual;
}

module.exports = { check };
