const fs = require('node:fs');
const path = require('node:path');

function pdfDestination(rawPath, writeToken) {
  const normalized = path.resolve(rawPath);
  if (writeToken) {
    if (!normalized.toLowerCase().endsWith('.pdf'))
      throw new Error('El token de escritura debe autorizar el PDF final');
    return normalized;
  }
  const base = path.basename(normalized);
  // Matches sanitizar_nombre in backend/utils/validators.py.
  let name = base
    .replace(/^[\p{White_Space}\x1c-\x1f]+|[\p{White_Space}\x1c-\x1f]+$/gu, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/\p{White_Space}+/gu, ' ')
    .replace(/^\.+/, '')
    .replace(/^[_. ]+|[_. ]+$/g, '');
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(path.parse(name).name)) name = '_' + name;
  name ||= base;
  if (!name.toLowerCase().endsWith('.pdf')) name += '.pdf';
  return path.join(path.dirname(normalized), name);
}

function identity(stat) {
  if (stat.ino === 0n) throw new Error('No se pudo identificar el destino de escritura');
  return [String(stat.dev), String(stat.ino)];
}

function authorizePdfDestination(destination, file) {
  if (file && !file.isFile()) throw new Error('La salida del PDF debe ser un archivo regular');
  let ancestor = path.dirname(destination);
  while (true) {
    let dir;
    try {
      dir = fs.lstatSync(ancestor, { bigint: true });
    } catch (err) {
      const parent = path.dirname(ancestor);
      if (err.code !== 'ENOENT' || parent === ancestor) throw err;
      ancestor = parent;
      continue;
    }
    if (!dir.isDirectory()) throw new Error('symlink o directorio de salida no permitido');
    return {
      destination,
      ancestor,
      directory: identity(dir),
      existing: file ? [...identity(file), String(file.size), String(file.mtimeNs)] : null,
    };
  }
}

module.exports = { pdfDestination, authorizePdfDestination };
