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

const SYNONYMS = [
  'buscar busca localizar encuentra encontrar find locate lookup search',
  'archivo archivos fichero ficheros file files documents documentos',
  'directorio carpeta directory folder',
  'listar enumera enumerar lista list',
  'leer consulta consultar revisar read inspect',
  'guardar guarda grabar save write escribir',
  'modificar modifica cambiar editar edit update replace',
  'quitar eliminar borrar delete remove',
  'correo correos email mail emails',
  'enviar envia mandar send',
  'programa programar agendar recordatorio reminder schedule',
  'navegador navegar browser browse web',
  'captura pantalla screenshot screen',
  'consola terminal powershell shell',
  'conversacion conversaciones historial chat chats sessions',
  'recuerdos recordar memoria memory remember',
  'imprimir imprime impresora print printer',
].map((group) => group.split(' '));
const alternatives = new Map(SYNONYMS.flatMap((group) => group.map((word) => [word, group])));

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
    const terms = new Set((name + ' ' + hint + ' ' + description).split(/[^a-z0-9]+/));
    const nameTerms = new Set(name.split('_'));
    if (nameTerms.has('fs')) nameTerms.add('file');
    const aliasScore = (word) => {
      const aliases = alternatives.get(word);
      if (aliases?.some((alias) => nameTerms.has(alias))) return 3;
      return aliases?.some((alias) => terms.has(alias)) ? 1 : 0;
    };
    return words.reduce(
      (total, word) =>
        total + (name.includes(word) ? 3 : 0) + (hint.includes(word) ? 2 : 0) + Math.max(description.includes(word) ? 1 : 0, name.includes(word) ? 0 : aliasScore(word)),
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
