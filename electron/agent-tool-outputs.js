'use strict';

const { createCipheriv, createDecipheriv, generateKeySync, randomBytes, randomUUID } = require('node:crypto');

const PAGE_SIZE = 2400;
const MAX_CACHED_UNITS = 8 * 1024 * 1024;
const BLOCK_PAGES = 8;
const BLOCK_SIZE = PAGE_SIZE * BLOCK_PAGES;

function storeLargeOutput({ sessionId, total, text, index }) {
  const { DatabaseSync } = require('node:sqlite');
  // @external(SQLite) Una ruta vacía crea una base temporal que SQLite elimina al cerrarla.
  const db = new DatabaseSync('');
  try {
    const key = generateKeySync('aes', { length: 256 });
    db.exec(
      'PRAGMA cache_size=-512; BEGIN; CREATE TABLE blocks (id INTEGER PRIMARY KEY, iv BLOB, data BLOB, tag BLOB)',
    );
    const insert = db.prepare('INSERT INTO blocks VALUES (?, ?, ?, ?)');
    for (let page = 0; page < index.length; page += BLOCK_PAGES) {
      const id = page / BLOCK_PAGES;
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(String(id)));
      const block = text.slice(index[page], index[page + BLOCK_PAGES]);
      const data = Buffer.concat([cipher.update(block, 'utf16le'), cipher.final()]);
      insert.run(id, iv, data, cipher.getAuthTag());
    }
    db.exec('COMMIT');
    return { sessionId, total, db, key };
  } catch (error) {
    db.close();
    throw error;
  }
}

function readBlock({ db, key }, id) {
  const row = db.prepare('SELECT iv, data, tag FROM blocks WHERE id = ?').get(id);
  if (!row) throw new Error('Falta un bloque de la salida de la herramienta');
  const decipher = createDecipheriv('aes-256-gcm', key, row.iv);
  decipher.setAAD(Buffer.from(String(id)));
  decipher.setAuthTag(row.tag);
  return Buffer.concat([decipher.update(row.data), decipher.final()]).toString('utf16le');
}

function slice(entry, start, count) {
  if (entry.db) {
    const block = Math.floor(start / BLOCK_SIZE);
    const offset = start % BLOCK_SIZE;
    let chunk = readBlock(entry, block);
    if (offset + count > BLOCK_SIZE && (block + 1) * BLOCK_SIZE < entry.total) {
      chunk += readBlock(entry, block + 1);
    }
    return Array.from(chunk).slice(offset, offset + count);
  }
  const page = Math.floor(start / PAGE_SIZE);
  const offset = start % PAGE_SIZE;
  const chunk = entry.text.slice(entry.index[page], entry.index[page + Math.ceil((offset + count) / PAGE_SIZE)]);
  return Array.from(chunk).slice(offset, offset + count);
}

function discard(cache, id, entry) {
  entry.db?.close();
  cache.delete(id);
}

function clearOutputs(cache, sessionId) {
  for (const [id, entry] of cache || []) {
    if (sessionId === undefined || entry.sessionId === sessionId) discard(cache, id, entry);
  }
}

function preview(cache, sessionId, text, isError) {
  if (text.length <= 6000) return text;
  // @external(ECMAScript) String.slice usa unidades UTF-16, la API de salida cuenta puntos de código.
  const entry = { sessionId, text, index: [], total: 0 };
  let position = 0;
  for (const char of text) {
    if (entry.total++ % PAGE_SIZE === 0) entry.index.push(position);
    position += char.length;
  }
  if (entry.total <= 6000) return text;
  const output_id = 'local:' + randomUUID();
  cache.set(output_id, text.length > MAX_CACHED_UNITS ? storeLargeOutput(entry) : entry);
  let size = 0;
  for (const [id, data] of [...cache].reverse()) {
    size += data.text?.length ?? MAX_CACHED_UNITS;
    if (size > MAX_CACHED_UNITS) discard(cache, id, data);
  }
  for (let side = 2800; ; side = Math.floor(side / 2)) {
    const summary = JSON.stringify({
      truncated: true,
      total_chars: entry.total,
      preview: slice(entry, 0, side).join(''),
      tail: slice(entry, entry.total - side, side).join(''),
      output_id,
      read_with: 'shell_output',
      ...(isError && { isError }),
    });
    if (summary.length <= 6000) return summary;
  }
}

function read(cache, sessionId, { output_id, offset = 0, limit = PAGE_SIZE, stream = 'stdout' }) {
  const entry = cache?.get(output_id);
  if (!entry || entry.sessionId !== sessionId) throw new Error('La salida ya no está disponible en esta conversación');
  if (
    stream !== 'stdout' ||
    !Number.isInteger(offset) ||
    offset < 0 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > PAGE_SIZE
  )
    throw new Error('Canal, posición o tamaño de página inválido');
  let page = offset >= entry.total ? [] : slice(entry, offset, limit);
  while (JSON.stringify(page.join('')).length > 5400) page = page.slice(0, Math.ceil(page.length / 2));
  const next = offset + page.length;
  return {
    output_id,
    stream,
    offset,
    total_chars: entry.total,
    content: page.join(''),
    next_offset: next < entry.total ? next : null,
  };
}

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

const NO_ATTACH_IMAGE = /^(cua_|desktop_)/;

async function attachToolImage(spec, api, context, parsed, isError, models) {
  const ref = parsed?.image || parsed?.observation?.image;
  if (isError || NO_ATTACH_IMAGE.test(spec.name) || ref?.mime !== 'image/jpeg' || typeof ref.path !== 'string')
    return null;
  const model = (await api.agent(context)).model;
  return model && models.getModel(model.provider, model.modelId)?.input.includes('image') ? resultImage(ref) : null;
}
async function resultImage(ref) {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.resolve(require('./canvas-assets').antaresUserData('ai-agent', 'drafts'));
  const target = path.resolve(ref.path);
  if (!target.toLowerCase().startsWith(`${root.toLowerCase()}${path.sep}`)) return null;
  try {
    const stat = await fs.promises.stat(target);
    if (!stat.isFile() || stat.size > MAX_IMAGE_BYTES) return null;
    return { type: 'image', data: (await fs.promises.readFile(target)).toString('base64'), mimeType: 'image/jpeg' };
  } catch {
    console.warn('No se pudo leer la captura de pantalla de la herramienta.');
    return null;
  }
}

function previewForTool(name, state, sessionId, result) {
  if (['mail_draft', 'shell_output', 'tools_load'].includes(name)) return result.text;
  state.toolOutputs ??= new Map();
  return preview(state.toolOutputs, sessionId, result.text, result.isError);
}

module.exports = { preview, read, previewForTool, attachToolImage, clearOutputs };
