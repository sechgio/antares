const fs = require('fs');
const path = require('path');
const { GENERIC_OUTPUT_PATH_KEYS } = require('./file-capabilities');
const ipcCatalog = require('../shared/ipc-method-catalog');

const RAW_OUTPUT_PATH_METHODS = ipcCatalog.RAW_OUTPUT_PATH_METHODS;
const RAW_OUTPUT_PATH_KEYS = new Set(['path']);

const READ_FILE_TOKEN_SCHEMAS = ipcCatalog.READ_FILE_TOKEN_SCHEMAS;

const READ_TOKEN_RE = /^antares-read_[A-Za-z0-9]+$/;
const LEGACY_READ_TOKEN_KEYS = [
  'file_token',
  'fileToken',
  'excel_file_token',
  'excelPath',
  'spreadsheet_token',
  'result_file_token',
  'cache_token',
];

function schemaTransform(value, segments, transform, keyPath = []) {
  if (segments.length === 0) return transform(value, keyPath);
  const [segment, ...rest] = segments;
  if (segment === '*') {
    if (Array.isArray(value)) {
      let changed = false;
      const next = value.map((child, index) => {
        const transformed = schemaTransform(child, rest, transform, [...keyPath, String(index)]);
        changed ||= transformed !== child;
        return transformed;
      });
      return changed ? next : value;
    }
    if (value && typeof value === 'object') {
      let changed = false;
      const next = { ...value };
      for (const [key, child] of Object.entries(value)) {
        const transformed = schemaTransform(child, rest, transform, [...keyPath, key]);
        changed ||= transformed !== child;
        next[key] = transformed;
      }
      return changed ? next : value;
    }
    return value;
  }
  if (!value || typeof value !== 'object' || !(segment in value)) return value;
  const child = value[segment];
  const transformed = schemaTransform(child, rest, transform, [...keyPath, segment]);
  return transformed === child ? value : { ...value, [segment]: transformed };
}

function collectSchemaValues(value, segments, values) {
  if (segments.length === 0) {
    values.push(value);
    return;
  }
  const [segment, ...rest] = segments;
  if (segment === '*') {
    if (Array.isArray(value)) {
      for (const child of value) collectSchemaValues(child, rest, values);
    } else if (value && typeof value === 'object') {
      for (const child of Object.values(value)) collectSchemaValues(child, rest, values);
    }
    return;
  }
  if (value && typeof value === 'object' && segment in value) {
    collectSchemaValues(value[segment], rest, values);
  }
}

function resolveReadPathValue(value, label, webContentsId, { allowLogical = false, allowRegistered = false } = {}) {
  if (value === undefined || value === null || value === '') return value;
  if (typeof value !== 'string') throw new Error(`file token required for ${label}`);
  if (READ_TOKEN_RE.test(value)) {
    try {
      return require('./file-capabilities').resolveCapability(value, 'read', webContentsId).path;
    } catch (err) {
      throw new Error(`invalid file token for ${label}: ${err.message}`);
    }
  }
  if (
    allowLogical &&
    (value.startsWith('canvas-asset:') || value.startsWith('data:') || value.startsWith('antares-local-image:'))
  ) {
    return value;
  }
  if (allowRegistered && path.isAbsolute(value)) {
    try {
      return require('./path-allowlist').assertAllowedReadPath(value);
    } catch {
      throw new Error(`raw read path not allowed for ${label}; use file token`);
    }
  }
  throw new Error(`raw read path not allowed for ${label}; use file token`);
}

function resolveReadToken(token, webContentsId) {
  return require('./file-capabilities').resolveCapability(token, 'read', webContentsId);
}

function maybeResolveFileTokens(params, win, method) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return params;
  if ('_resolved_file_token_path' in params || '_resolved_file_token_name' in params) {
    params = { ...params };
    delete params._resolved_file_token_path;
    delete params._resolved_file_token_name;
  }
  const { _assertNoRawAbsolutePaths } = require('./file-capabilities');
  const allowRawAbsolutePathKeys = RAW_OUTPUT_PATH_METHODS.has(method) ? RAW_OUTPUT_PATH_KEYS : undefined;
  _assertNoRawAbsolutePaths(params, {
    allowRegisteredReadPaths: true,
    allowRawAbsolutePathKeys,
    writePathKeys: ipcCatalog.METHOD_OUTPUT_PATH_KEYS.get(method),
  });
  const webContentsId = win && win.webContents ? win.webContents.id : null;
  let schemas;
  if (typeof method === 'string' && READ_FILE_TOKEN_SCHEMAS.has(method)) {
    schemas = READ_FILE_TOKEN_SCHEMAS.get(method);
  } else if (!method) {
    const seen = new Set();
    schemas = [];
    for (const v of READ_FILE_TOKEN_SCHEMAS.values()) {
      for (const s of v) {
        const key = JSON.stringify(s);
        if (!seen.has(key)) {
          seen.add(key);
          schemas.push(s);
        }
      }
    }
  } else {
    schemas = [];
  }
  let next = params;
  for (const schema of schemas) {
    const allowLogical = schema[0] === 'localImagePaths' || schema[0] === 'images' || schema[0] === 'images_by_id';
    next = schemaTransform(next, schema, (value, keyPath) =>
      resolveReadPathValue(value, keyPath.join('.'), webContentsId, { allowLogical, allowRegistered: true }),
    );
  }

  for (const key of ['file_token', 'result_file_token', 'cache_token']) {
    const value = params[key];
    if (!READ_TOKEN_RE.test(String(value || ''))) continue;
    const cap = resolveReadToken(value, webContentsId);
    if (next === params) next = { ...params };
    if (next._resolved_file_token_path && next._resolved_file_token_path !== cap.path) {
      throw new Error(`conflicting file tokens: ${key} resolves to a different path`);
    }
    next._resolved_file_token_path = cap.path;
    if (cap.name) next._resolved_file_token_name = cap.name;
  }

  const rawLocal = params.localImagePaths;
  if (rawLocal && typeof rawLocal === 'object' && !Array.isArray(rawLocal)) {
    const resolvedLocal = { ...rawLocal };
    let localMutated = false;
    for (const [key, value] of Object.entries(rawLocal)) {
      if (typeof value !== 'string' || !READ_TOKEN_RE.test(value)) continue;
      try {
        resolvedLocal[key] = resolveReadToken(value, webContentsId).path;
        localMutated = true;
      } catch (err) {
        throw new Error(`invalid file token for localImagePaths.${key}: ${err.message}`);
      }
    }
    if (localMutated) {
      if (next === params) next = { ...params };
      next.localImagePaths = resolvedLocal;
    }
  }

  let legacyMutated = false;
  for (const key of ['excelPath', 'fileToken', 'excel_file_token', 'spreadsheet_token']) {
    const value = next && typeof next === 'object' ? next[key] : undefined;
    if (typeof value !== 'string' || !READ_TOKEN_RE.test(value)) continue;
    try {
      const cap = resolveReadToken(value, webContentsId);
      if (!legacyMutated) {
        next = { ...next };
        legacyMutated = true;
      }
      next[key] = cap.path;
    } catch (err) {
      throw new Error(`invalid file token for ${key}: ${err.message}`);
    }
  }
  if (Array.isArray(next && next.file_tokens)) {
    const resolvedTokens = [];
    let tokensMutated = false;
    for (const token of next.file_tokens) {
      if (typeof token === 'string' && READ_TOKEN_RE.test(token)) {
        try {
          resolvedTokens.push(resolveReadToken(token, webContentsId).path);
          tokensMutated = true;
        } catch (err) {
          throw new Error(`invalid file token in file_tokens: ${err.message}`);
        }
      } else {
        resolvedTokens.push(token);
      }
    }
    if (tokensMutated) {
      if (!legacyMutated) {
        next = { ...next };
        legacyMutated = true;
      }
      next.file_tokens = resolvedTokens;
    }
  }
  return next;
}

function collectStagedTokens(method, params) {
  if (typeof method === 'string' && method.startsWith('file_token_')) return [];
  if (!params || typeof params !== 'object') return [];

  const candidates = [];
  const seenSchemas = new Set();
  for (const schemas of READ_FILE_TOKEN_SCHEMAS.values()) {
    for (const schema of schemas) {
      const key = JSON.stringify(schema);
      if (seenSchemas.has(key)) continue;
      seenSchemas.add(key);
      collectSchemaValues(params, schema, candidates);
    }
  }
  for (const key of LEGACY_READ_TOKEN_KEYS) candidates.push(params[key]);
  if (Array.isArray(params.file_tokens)) candidates.push(...params.file_tokens);
  if (params.localImagePaths && typeof params.localImagePaths === 'object' && !Array.isArray(params.localImagePaths)) {
    candidates.push(...Object.values(params.localImagePaths));
  }

  const tokens = new Set();
  for (const value of candidates) {
    if (typeof value === 'string' && READ_TOKEN_RE.test(value)) tokens.add(value);
  }
  return [...tokens];
}

async function cleanupStagedTokens(tokens, webContentsId = null) {
  if (!tokens || tokens.length === 0) return;
  const { cleanupStagedCapability } = require('./file-capabilities');
  await Promise.all(tokens.map((token) => cleanupStagedCapability(token, webContentsId)));
}

const FORBIDDEN_FALLBACK_EXTENSIONS = new Set([
  '.bat',
  '.cmd',
  '.chm',
  '.com',
  '.cpl',
  '.dll',
  '.exe',
  '.gadget',
  '.hta',
  '.jar',
  '.js',
  '.jse',
  '.lnk',
  '.msc',
  '.msi',
  '.msp',
  '.ocx',
  '.pif',
  '.ps1',
  '.psm1',
  '.py',
  '.pyw',
  '.pyz',
  '.pyzw',
  '.reg',
  '.scr',
  '.sys',
  '.url',
  '.vbe',
  '.vbs',
  '.wsf',
  '.wsh',
  '.xlsm',
  '.docm',
]);

const READ_ONLY_OVERWRITE_TTL_MS = 10 * 60 * 1000;
const READ_ONLY_OVERWRITE_MAX_CONFIRMATIONS = 64;
const _confirmedReadOnlyOverwrites = new Map();

function _outputExtension(resolvedPath) {
  const base = path.basename(resolvedPath).replace(/[ .]+$/, '');
  const colon = base.indexOf(':');
  const name = colon === -1 ? base : base.slice(0, colon);
  return path.extname(name).toLowerCase();
}

async function _confirmReadOnlyOverwrite(resolvedPath, remember = true) {
  const key = resolvedPath.toLowerCase();
  const now = Date.now();
  const confirmedUntil = _confirmedReadOnlyOverwrites.get(key);
  if (remember && confirmedUntil && confirmedUntil > now) return;
  const owner = require('./window-manager').getMainWindow();
  const options = {
    type: 'question',
    buttons: ['Sobrescribir', 'Cancelar'],
    defaultId: 1,
    cancelId: 1,
    title: 'Sobrescribir archivo existente',
    message: `«${path.basename(resolvedPath)}» ya existe en una carpeta registrada solo para lectura.`,
    detail:
      'Antares solo escribe sobre un archivo existente de esa carpeta con tu confirmación. Para escribir sin preguntas, elige el destino con el diálogo de guardado.',
  };
  const { response } = await require('./confirmation-bar').confirmInApp(owner, options);
  if (response !== 0) {
    throw new Error('Sobrescritura cancelada por el usuario');
  }
  if (!remember) return;
  _confirmedReadOnlyOverwrites.set(key, now + READ_ONLY_OVERWRITE_TTL_MS);
  if (_confirmedReadOnlyOverwrites.size > READ_ONLY_OVERWRITE_MAX_CONFIRMATIONS) {
    const oldest = _confirmedReadOnlyOverwrites.keys().next();
    if (!oldest.done) _confirmedReadOnlyOverwrites.delete(oldest.value);
  }
}

function assertOverwriteTarget(resolved) {
  const { hasSymlinkAncestor } = require('./path-allowlist');
  if (hasSymlinkAncestor(resolved) || fs.lstatSync(resolved).isSymbolicLink()) {
    throw new Error('symlink no permitido en ruta de salida');
  }
}

async function _assertAllowedRawOutputPath(outRaw, { pdf = false, overwrite = true, token = false } = {}) {
  const { isAllowedReadPath } = require('./path-allowlist');
  try {
    const resolved = path.resolve(outRaw);
    const parent = path.dirname(resolved);
    const { isUnderAllowedWriteRoot } = require('./dialog-handlers');
    if (!token && !isUnderAllowedWriteRoot(resolved) && !isAllowedReadPath(resolved) && !isAllowedReadPath(parent)) {
      throw new Error('La ruta de salida no está permitida. Usa el diálogo de guardado.');
    }
    let finalStat = null;
    try {
      finalStat = fs.lstatSync(resolved, { bigint: pdf });
    } catch (err) {
      if (!err || err.code !== 'ENOENT') throw err;
    }
    if (finalStat && finalStat.isSymbolicLink()) {
      throw new Error('symlink no permitido en ruta de salida');
    }
    const dir = finalStat && finalStat.isDirectory() ? resolved : parent;
    if (!token && !isUnderAllowedWriteRoot(dir) && !isAllowedReadPath(resolved) && !isAllowedReadPath(dir)) {
      throw new Error('La ruta de salida no está permitida. Usa el diálogo de guardado.');
    }
    if (FORBIDDEN_FALLBACK_EXTENSIONS.has(_outputExtension(resolved))) {
      throw new Error('tipo de archivo no permitido en la ruta de salida');
    }
    const { hasSymlinkAncestor } = require('./path-allowlist');
    if (hasSymlinkAncestor(resolved)) {
      throw new Error('symlink no permitido en ruta de salida');
    }
    const authorization = pdf ? require('./python-pdf-output').authorizePdfDestination(resolved, finalStat) : null;
    if (pdf && finalStat && !overwrite) throw new Error('El archivo PDF ya existe y no se permite sobrescribirlo');
    if (finalStat && !finalStat.isDirectory() && !token) {
      await _confirmReadOnlyOverwrite(resolved, !pdf);
      assertOverwriteTarget(resolved);
    }
    return authorization;
  } catch (e) {
    if (
      e.message.includes('no está permitida') ||
      e.message.includes('no permitido') ||
      e.message.includes('symlink') ||
      e.message.includes('cancelada')
    ) {
      throw e;
    }
    throw new Error(`ruta de salida no permitida: ${e.message}`);
  }
}

async function validateAndResolveWriteParams(params, win, method) {
  if (!params || typeof params !== 'object') return params;
  if (method === 'preview' && typeof params.destino === 'string' && params.destino) {
    const { _isUnderRegisteredWriteRoot } = require('./write-roots');
    const { hasSymlinkAncestor } = require('./path-allowlist');
    const destination = params.destino;
    let allowed = false;
    try {
      allowed = path.isAbsolute(destination) && _isUnderRegisteredWriteRoot(destination) &&
        !hasSymlinkAncestor(destination) && fs.lstatSync(destination).isDirectory();
    } catch {}
    if (!allowed) {
      params = { ...params };
      delete params.destino;
    }
  }
  if ('_resolved_output_path' in params || '_write_token' in params || '_pdf_output_authorization' in params) {
    params = { ...params };
    delete params._resolved_output_path;
    delete params._write_token;
    delete params._pdf_output_authorization;
  }
  const outputKeys = [];
  const pushIfPresent = (key) => {
    const value = params[key];
    if (value === undefined || value === null) return;
    if (typeof value === 'string' && !value.trim()) return;
    if (!outputKeys.includes(key)) outputKeys.push(key);
  };
  const methodOutputKeys = ipcCatalog.METHOD_OUTPUT_PATH_KEYS.get(method);
  if (methodOutputKeys) for (const key of methodOutputKeys) pushIfPresent(key);
  for (const key of GENERIC_OUTPUT_PATH_KEYS) pushIfPresent(key);
  if (RAW_OUTPUT_PATH_METHODS.has(method)) pushIfPresent('path');
  if (outputKeys.length === 0) return params;

  const webContentsId = win && win.webContents ? win.webContents.id : null;
  let resolvedOutputPath;
  let writeToken;
  let pdfAuthorization;
  const pdfPathKey = ipcCatalog.METHODS[method]?.pdfOutputPath;
  const mayOverwritePdf = method !== 'design_export_pdf' || params.overwrite === true;
  for (const key of outputKeys) {
    const value = params[key];
    if (typeof value !== 'string') {
      throw new Error(`invalid output path for ${key}`);
    }
    if (!value.startsWith('antares-write_')) {
      if (key === pdfPathKey) {
        const { pdfDestination } = require('./python-pdf-output');
        if (FORBIDDEN_FALLBACK_EXTENSIONS.has(_outputExtension(value.trim()))) {
          throw new Error('tipo de archivo no permitido en la ruta de salida');
        }
        pdfAuthorization = await _assertAllowedRawOutputPath(pdfDestination(value.trim(), false), { pdf: true, overwrite: mayOverwritePdf });
      } else if (method === 'html_to_pdf' && key === 'outputPath') {
        const { _sanitizeFilename } = require('./write-roots');
        await _assertAllowedRawOutputPath(path.join(path.dirname(value), _sanitizeFilename(path.basename(value))));
      } else {
        await _assertAllowedRawOutputPath(method === 'db_template' && key === 'path' && !value.toLowerCase().endsWith('.xlsx')
          ? `${value}.xlsx` : value);
      }
      continue;
    }
    const { resolveCapability } = require('./file-capabilities');
    let cap;
    try {
      cap = resolveCapability(value, 'write', webContentsId);
    } catch (e) {
      throw new Error(`invalid write token: ${e.message}`);
    }
    if (key === pdfPathKey) {
      const { pdfDestination } = require('./python-pdf-output');
      pdfAuthorization = await _assertAllowedRawOutputPath(pdfDestination(cap.path, true), { pdf: true, overwrite: mayOverwritePdf, token: true });
    }
    if (resolvedOutputPath === undefined) {
      resolvedOutputPath = cap.path;
      writeToken = value;
    }
  }
  if (pdfAuthorization) params = { ...params, _pdf_output_authorization: pdfAuthorization };
  if (resolvedOutputPath === undefined) return params;
  const next = { ...params, _resolved_output_path: resolvedOutputPath, _write_token: writeToken };
  if ('outputDir' in params) next.outputDir = resolvedOutputPath;
  if ('output_dir' in params) next.output_dir = resolvedOutputPath;
  if (methodOutputKeys) {
    for (const key of methodOutputKeys) {
      if (key in params) next[key] = resolvedOutputPath;
    }
  }
  return next;
}

module.exports = {
  FORBIDDEN_FALLBACK_EXTENSIONS,
  _maybeResolveFileTokens: maybeResolveFileTokens,
  _collectStagedTokens: collectStagedTokens,
  _cleanupStagedTokens: cleanupStagedTokens,
  _validateAndResolveWriteParams: validateAndResolveWriteParams,
};
