'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const Ajv = require('ajv');
const yaml = require('js-yaml');
const { bridge, validation } = require('./agent-shared');
const { emit } = require('./agent-cache-telemetry');
const { clean } = require('./agent-ledger');

const produced =
  /\b(?:cre[eéó]|modific[oó]|gener[oó]|guard[oó]|actualiz[oó]|export[oó]|cread[oa]s?|gener[eé]|generad[oa]s?|guard[eé]|guardad[oa]s?|modifiqu[eé]|modificad[oa]s?|actualic[eé]|actualizad[oa]s?|export[eé]|exportad[oa]s?|escrib[ií]|entregu[eé]|entregables?|archivos? de salida|created|wrote|saved|modified|updated|generated|exported|output files?)(?!\p{L})/iu;
const source =
  /\b(?:le[ií]|revis[eé]|consult[eé]|sin modificar|a partir de|desde|fuente|origen|read|from|source|using)(?!\p{L})/iu;
const file =
  /["'«\x60]([^"'»\x60\n]+\.[a-z0-9]{1,12})["'»\x60]|((?:[a-z]:[\\/]|\\\\)[\p{L}\p{N}_~. \\/-]+?\.[a-z0-9]{1,12})(?=$|[\s,;:!?)\]]|\.(?:\s|$))|(?:^|[\s([,:])((?:[a-z]:)?[\p{L}\p{N}_~.\\/-]+\.[a-z0-9]{1,12})(?=$|[\s.,;:!?)\]])/giu;
const placeholder = /lorem\s+ipsum|<insertar|\[pendiente\]|^\s*(?:\.{3}|…)\s*$/i;
const MAX_TEXT = 8 * 1024 * 1024;

function targets(text = '', criterion = false) {
  const result = new Set();
  let writing = criterion;
  for (const line of text
    .replaceAll('**', '')
    .replace(/https?:\/\/[^\s)]+/gi, '')
    .split(/(?<=[.!?;])\s+|\r?\n/)) {
    if (!line.trim()) continue;
    if (!criterion) writing = produced.test(line) || (writing && file.test(line));
    file.lastIndex = 0;
    if (!writing || /\b(?:no (?:se )?(?:cre|modifi|gener|guard|actualiz|export)|did not|could not)/i.test(line)) {
      writing = false;
      continue;
    }
    const matches = [...line.matchAll(file)];
    for (const match of matches) {
      const before = line.slice(0, match.index);
      if (source.test(before) && !produced.test(before.split(source).at(-1))) continue;
      if (!criterion && !produced.test(before) && produced.test(line) && source.test(line.slice(match.index))) continue;
      const resource = match[1] || match[2] || match[3];
      if (/^v?\d+(?:\.\d+)+$/i.test(resource) || /^https?:/i.test(resource)) continue;
      result.add(resource);
    }
    writing = criterion || /:\s*$|^\s*[-*•]/.test(line) || !line.replace(file, '').trim();
  }
  return [...result];
}

function csv(text, extension, facts) {
  const first = text.split(/\r?\n/, 1)[0];
  const delimiter = extension === '.tsv' ? '\t' : first.includes(';') ? ';' : ',';
  let quoted = false;
  let ended = false;
  let value = '';
  let row = [];
  let width = 0;
  for (const ch of text.replace(/\r\n?/g, '\n') + '\n') {
    if (ch === '"') {
      if (quoted) {
        quoted = false;
        ended = true;
      } else if (!value || ended) {
        if (ended) value += '"';
        quoted = true;
        ended = false;
      } else return 'CSV inválido';
    } else if (!quoted && (ch === delimiter || ch === '\n')) {
      row.push(value.trim());
      value = '';
      ended = false;
      if (ch === delimiter) continue;
      if (row.length === 1 && !row[0]) {
        row = [];
        continue;
      }
      if (!width) {
        if (row.some((cell) => !cell) || !row.some((cell) => /\p{L}/u.test(cell)) || new Set(row).size !== row.length)
          return 'CSV sin encabezado válido';
        width = row.length;
        facts.header = row;
        facts.rows = 0;
      } else if (width !== row.length) return 'CSV con filas de ancho desigual';
      else facts.rows++;
      row = [];
    } else if (ended) return 'CSV inválido';
    else value += ch;
  }
  if (quoted || !width) return 'CSV inválido';
}

function parse(format, fn) {
  return (text) => {
    try {
      fn(text);
    } catch {
      return format + ' inválido';
    }
  };
}

const structured = new Map([
  ['.json', parse('JSON', JSON.parse)],
  ['.yaml', parse('YAML', (text) => yaml.load(text, { schema: yaml.JSON_SCHEMA }))],
  ['.csv', csv],
  ['.tsv', csv],
]);
structured.set('.yml', structured.get('.yaml'));

async function inspectText(call, params, info, ext, facts) {
  if (info.size > MAX_TEXT) return 'excede el límite de verificación de texto de 8 MiB';
  const resolved = await call('agent_internal_file_resolve', params);
  const handle = await fs.open(resolved.path, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== info.size || Math.abs(stat.mtimeMs - info.mtime_ms) > 1)
      return 'cambió durante la comprobación';
    const text = (await handle.readFile('utf8')).replace(/^\uFEFF/, '');
    if (!text.trim()) return 'está vacío';
    if (hasPlaceholder(text)) return 'contiene un marcador pendiente';
    return structured.get(ext)?.(text, ext, facts);
  } finally {
    await handle.close();
  }
}

async function inspectDocument(call, params, _info, _ext, facts) {
  const preview = await call('agent_internal_file_preview', params);
  if (!preview?.kind) return 'no se pudo abrir el documento';
  if (preview.kind === 'spreadsheet' && !preview.truncated) {
    facts.header = preview.rows[0] || [];
    facts.rows = Math.max(0, preview.total_rows - 1);
  }
}

const validators = new Map([
  ...[
    ...structured.keys(),
    '.txt',
    '.md',
    '.html',
    '.xml',
    '.js',
    '.ts',
    '.py',
    '.css',
    '.sql',
    '.log',
    '.rtf',
    '.svg',
  ].map((ext) => [ext, inspectText]),
  ...['.xlsx', '.xlsm', '.docx', '.pdf'].map((ext) => [ext, inspectDocument]),
]);

async function inspect(session_id, resource, since, call, facts) {
  const ext = path.extname(resource).toLowerCase();
  const validate = validators.get(ext);
  try {
    const { files } = await call('agent_internal_file_info', { session_id, resources: [resource] });
    const info = files[0];
    if (!info?.exists) return 'no existe o no está autorizado';
    if (!info.size) return 'está vacío';
    if (!Number.isFinite(info.mtime_ms) || info.mtime_ms <= since) return 'la versión es anterior al encargo';
    if (validate) return await validate(call, { session_id, resource }, info, ext, facts);
  } catch {
    return validate === inspectDocument
      ? 'no se pudo abrir el documento'
      : 'no se pudo comprobar el archivo autorizado';
  }
}

function compile(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema) || JSON.stringify(schema).length > 8000)
    throw validation('Indica un esquema JSON de hasta 8000 caracteres.');
  return new Ajv({
    strict: true,
    strictRequired: false,
    strictTypes: false,
    ownProperties: true,
    allowUnionTypes: true,
    code: {
      regExp: () => {
        throw validation('El esquema no admite expresiones regulares.');
      },
    },
  }).compile(schema);
}

function criteriaFor(args, limit) {
  if (args.done_when !== undefined && (typeof args.done_when !== 'string' || args.done_when.length > limit))
    throw validation('done_when debe ser un texto de hasta ' + limit + ' caracteres');
  const result = {};
  if (args.done_when?.trim()) result.done_when = args.done_when.trim();
  if (args.output_schema !== undefined) {
    try {
      compile(args.output_schema);
    } catch {
      throw validation('output_schema debe ser un JSON Schema válido de hasta 8000 caracteres sin patrones.');
    }
    result.output_schema = args.output_schema;
  }
  return result;
}

function checkSchema(schema, output) {
  if (!schema) return;
  try {
    const value = JSON.parse(output);
    const valid = compile(schema)(value);
    if (!valid) return 'La respuesta no cumple el esquema de salida.';
  } catch {
    emit('agent.delivery_schema_error', { invalid: true });
    return 'No se pudo validar la respuesta JSON contra el esquema de salida.';
  }
}

async function verify(sessionId, job, output = '', call = bridge) {
  const criteria = [job.done_means, job.work?.done_means, job.done_when].filter(Boolean);
  const expected = criteria.flatMap((text) => targets(text, true));
  const resources = [
    ...new Set([...targets(output), ...targets(job.answer), ...expected, ...(job.artifact_review?.resources || [])]),
  ];
  const failures = [];
  const schemaError = checkSchema(job.output_schema, output);
  if (schemaError) failures.push(schemaError);
  const files = [];
  if (resources.length > 20) failures.push('Se indicaron más de 20 archivos. Divide la entrega.');
  const since = job.started_at || job.claimed_at || job.created_at || 0;
  for (const resource of resources.slice(0, 20)) {
    const facts = { ext: path.extname(resource).slice(1).toLowerCase() };
    const reason = await inspect(sessionId, resource, since, call, facts);
    if (!reason) files.push(facts);
    if (reason) failures.push(clean(resource).slice(0, 160) + ' — ' + reason);
  }
  const inlineJson = Boolean(job.output_schema && !schemaError);
  const manual = require('./agent-artifact-criteria').check(criteria, files, output, failures, inlineJson);
  const count = resources.length;
  if (count || job.output_schema || failures.length)
    emit('agent.delivery_verification', { files: count, failures: failures.length });
  const summary = count
    ? '✔ ' + count + (count === 1 ? ' archivo verificado' : ' archivos verificados')
    : job.output_schema
      ? '✔ Esquema verificado'
      : '';
  const review = manual ? 'El criterio de terminado requiere revisión manual.' : '';
  return { resources, failures, summary: failures.length ? '' : [summary, review].filter(Boolean).join(' ') };
}

async function taskResult(session, task, outcome) {
  if (outcome.kind !== 'done') return outcome;
  const { failures, summary } = await verify(session.id, task, outcome.report ?? outcome.output);
  if (failures.length) return { ...outcome, kind: 'blocked', reason: 'Verificación fallida. ' + failures.join('. ') };
  return summary ? { ...outcome, output: [outcome.output, summary].filter(Boolean).join('\n') } : outcome;
}

function schemaInstruction(job) {
  return job.output_schema ? 'Entrega solo JSON según este esquema de datos: ' + JSON.stringify(job.output_schema) : '';
}

function hasPlaceholder(text) {
  return /\b(?:TODO|TBD|XXX)\b/.test(text) || placeholder.test(text);
}

module.exports = { hasPlaceholder, verify, targets, taskResult, criteriaFor, schemaInstruction };
