const fs = require('fs');
const path = require('path');

const { isPathInside } = require('./path-allowlist');

const _allowedWriteRoots = new Set();
const MAX_ALLOWED_WRITE_ROOTS = 500;

function _addWriteRoot(root) {
  if (_allowedWriteRoots.has(root)) return false;
  while (_allowedWriteRoots.size >= MAX_ALLOWED_WRITE_ROOTS) {
    _allowedWriteRoots.delete(_allowedWriteRoots.keys().next().value);
  }
  _allowedWriteRoots.add(root);
  return true;
}

function _registerWriteRootFromPath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return;
  const resolved = path.resolve(rawPath);
  let root;
  try {
    const stat = fs.lstatSync(resolved);
    root = stat.isDirectory() ? resolved : path.dirname(resolved);
  } catch {
    root = path.dirname(resolved);
  }
  _addWriteRoot(root);
}

function _isUnderRegisteredWriteRoot(dir) {
  const resolvedDir = path.resolve(dir);
  for (const root of _allowedWriteRoots) {
    if (isPathInside(root, resolvedDir)) return true;
  }
  return false;
}

function _isUnderStandardUserDir(dir) {
  const resolvedDir = path.resolve(dir);
  try {
    const { app } = require('electron');
    if (app && typeof app.getPath === 'function') {
      for (const name of ['documents', 'downloads']) {
        const stdRoot = app.getPath(name);
        if (stdRoot && isPathInside(stdRoot, resolvedDir)) return true;
      }
    }
  } catch { console.warn('No se pudo comprobar el directorio de escritura. Se denegó el acceso.'); }
  return false;
}

function _isUnderAllowedPdfWriteDir(dir) {
  return _isUnderRegisteredWriteRoot(dir) || _isUnderStandardUserDir(dir);
}

const WINDOWS_RESERVED_STEM_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

function _sanitizeFilename(name) {
  if (typeof name !== 'string' || !name.trim()) return 'reporte.pdf';
  const base = path.basename(name);
  const safe = base
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
  if (!safe) return 'reporte.pdf';
  const stem = safe.slice(0, safe.indexOf('.') === -1 ? safe.length : safe.indexOf('.'));
  const guarded = WINDOWS_RESERVED_STEM_RE.test(stem) ? `_${safe}` : safe;
  if (!guarded.toLowerCase().endsWith('.pdf')) return `${guarded}.pdf`;
  return guarded;
}

function _sanitizePdfOutputPath(outputPath, fallbackFilename) {
  if (typeof outputPath !== 'string' || !outputPath.trim()) return null;
  const resolved = path.resolve(outputPath);
  const dir = path.dirname(resolved);
  if (!_isUnderAllowedPdfWriteDir(dir)) {
    throw new Error(
      'La ruta de salida del PDF no está permitida. Elige una carpeta con el diálogo de guardado o usa Documentos/Descargas.',
    );
  }
  const safeName = _sanitizeFilename(path.basename(resolved) || fallbackFilename);
  return path.join(dir, safeName);
}

function _assertSafePdfOutputPath(outputPath) {
  const resolved = path.resolve(outputPath);
  const dir = path.dirname(resolved);
  const realDir = fs.realpathSync(dir);

  if (!_isUnderAllowedPdfWriteDir(realDir)) {
    throw new Error('La ruta de salida del PDF no está permitida: symlink no permitido en ruta de salida');
  }
  if (path.normalize(realDir).toLowerCase() !== path.normalize(dir).toLowerCase()) {
    throw new Error('La ruta de salida del PDF no está permitida: symlink no permitido en ruta de salida');
  }

  let stat;
  try {
    stat = fs.lstatSync(resolved);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  if (stat) {
    if (stat.isSymbolicLink()) {
      throw new Error('La ruta de salida del PDF no está permitida: symlink no permitido en ruta de salida');
    }
    const realFile = fs.realpathSync(resolved);
    if (
      path.normalize(realFile).toLowerCase() !== path.normalize(resolved).toLowerCase() ||
      !isPathInside(realDir, realFile)
    ) {
      throw new Error('La ruta de salida del PDF no está permitida: symlink no permitido en ruta de salida');
    }
  }
}

module.exports = {
  _registerWriteRootFromPath,
  _isUnderRegisteredWriteRoot,
  _isUnderStandardUserDir,
  _sanitizeFilename,
  _sanitizePdfOutputPath,
  _assertSafePdfOutputPath,
  _clearAllowedWriteRoots: () => _allowedWriteRoots.clear(),
};
