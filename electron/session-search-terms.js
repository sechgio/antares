'use strict';

const STOP = new Set([
  'los',
  'las',
  'del',
  'una',
  'uno',
  'unos',
  'unas',
  'para',
  'por',
  'con',
  'que',
  'como',
  'este',
  'esta',
  'estos',
  'estas',
  'ese',
  'esa',
  'sus',
  'mas',
  'muy',
  'sin',
  'sobre',
  'entre',
  'the',
  'and',
  'for',
]);

function words(text) {
  return (
    String(text || '')
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .match(/[a-z0-9]+/g) || []
  );
}

function terms(query) {
  const found = new Set();
  for (let word of words(query)) {
    if (word.length < 3 || STOP.has(word)) continue;
    if (word.length > 5 && word.endsWith('es')) word = word.slice(0, -2);
    else if (word.length > 4 && word.endsWith('s')) word = word.slice(0, -1);
    found.add(word);
  }
  return [...found].sort();
}

function expandSynonyms(list) {
  const expanded = new Set(list);
  for (const group of [
    ['acordamo', 'decidimo', 'convinimo', 'acuerdo', 'decision'],
    ['informe', 'reporte'],
    ['presupuesto', 'cotizacion'],
    ['correo', 'email'],
  ]) {
    if (group.some((term) => expanded.has(term))) for (const term of group) expanded.add(term);
  }
  return [...expanded];
}

function matchExpr(list) {
  return expandSynonyms(list)
    .map((term) => (term.length >= 4 ? `"${term}"*` : `"${term}"`))
    .join(' OR ');
}

module.exports = { words, terms, matchExpr };
