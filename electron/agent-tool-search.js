'use strict';

const { normal } = require('./agent-mcp-proxy');

const MAX_LOADED_TOOLS = 25;

const SEARCH_STOPWORDS = new Set([
  'para',
  'con',
  'los',
  'las',
  'del',
  'una',
  'uno',
  'unos',
  'unas',
  'que',
  'por',
  'como',
  'mas',
  'quiero',
  'necesito',
  'hacer',
  'este',
  'esta',
  'esto',
  'ese',
  'esa',
  'sus',
  'mis',
  'sobre',
  'desde',
  'hasta',
  'entre',
  'cuando',
  'donde',
  'todo',
  'todos',
  'toda',
  'todas',
  'muy',
  'sin',
  'hay',
  'puedes',
  'favor',
  'usuario',
  'requiere',
  'aprobacion',
  'solo',
  'lectura',
  'efecto',
  'the',
  'and',
  'for',
  'with',
]);

const SPREADSHEET_WORDS = /^(?:excel|xlsx|xlsm|xls|csv|hojas?|concilia\w*)$/;
const SPREADSHEET_TOOL_BONUS = new Map([
  ['file_read', 5],
  ['fs_read', 4],
]);

function spreadsheetBonus(name, spreadsheetQuery) {
  return spreadsheetQuery ? (SPREADSHEET_TOOL_BONUS.get(name) ?? 0) : 0;
}

function rankTools(specs, args, enabled) {
  const modules = Array.isArray(args.modules) ? args.modules.map(String) : [];
  const query = normal(args.query);
  const words = query.split(/[^a-z0-9_]+/).filter((word) => word.length > 2 && !SEARCH_STOPWORDS.has(word));
  const catalog = require('../shared/agent-modules.json').modules;
  const hints = (module) => normal([module, catalog[module]?.label, ...(catalog[module]?.aliases || [])].join(' '));
  const spreadsheetQuery = words.some((word) => SPREADSHEET_WORDS.test(word));
  const score = (spec) => {
    if (modules.includes(spec.module)) return 100;
    if (words.includes(normal(spec.name))) return 50;
    const name = normal(spec.name);
    const hint = hints(spec.module);
    const description = normal(`${spec.label || ''} ${spec.description || ''}`);
    return words.reduce(
      (total, word) =>
        total + (name.includes(word) ? 3 : 0) + (hint.includes(word) ? 2 : 0) + (description.includes(word) ? 1 : 0),
      spreadsheetBonus(spec.name, spreadsheetQuery),
    );
  };
  const scored = specs
    .map((spec) => [spec, score(spec), Number(enabled.has(spec.name))])
    .filter(([, value]) => value > 0)
    .sort(([, aScore, aLoaded], [, bScore, bLoaded]) => bScore - aScore + (aLoaded - bLoaded) / 2);
  const floor = scored.length ? Math.ceil(scored[0][1] / 2) : 0;
  return scored
    .filter(([, value]) => value >= floor)
    .slice(0, MAX_LOADED_TOOLS)
    .map(([spec]) => spec);
}

module.exports = { MAX_LOADED_TOOLS, rankTools };
