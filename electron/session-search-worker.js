'use strict';

const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { fingerprintOf, matchExpr, scoreRows, terms } = require('./session-search');

const SCHEMA =
  "CREATE VIRTUAL TABLE IF NOT EXISTS m USING fts5(body, tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3')";

function openDatabase(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec(SCHEMA);
  db.exec(
    'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, text_hash TEXT NOT NULL, ts INTEGER NOT NULL, fts_id INTEGER NOT NULL UNIQUE)',
  );
  db.exec('CREATE TABLE IF NOT EXISTS ord (pos INTEGER PRIMARY KEY, key TEXT NOT NULL)');
  return db;
}

function loadState(db) {
  const byKey = new Map();
  for (const row of db.prepare('SELECT key, text_hash, ts, fts_id FROM meta').all()) {
    byKey.set(row.key, { key: row.key, textHash: row.text_hash, ts: row.ts, ftsId: row.fts_id });
  }
  const order = db
    .prepare('SELECT key FROM ord ORDER BY pos')
    .all()
    .map((row) => row.key);
  let nextId = 0;
  for (const row of byKey.values()) nextId = Math.max(nextId, row.ftsId);
  return { byKey, order, nextId };
}

function rememberOrder(db, order) {
  const insert = db.prepare('INSERT INTO ord (pos, key) VALUES (?, ?)');
  order.forEach((key, pos) => insert.run(pos, key));
}

function patchOrder(db, previous, order) {
  if (previous.length > order.length) db.prepare('DELETE FROM ord WHERE pos >= ?').run(order.length);
  const insert = db.prepare('INSERT OR REPLACE INTO ord (pos, key) VALUES (?, ?)');
  order.forEach((key, pos) => {
    if (previous[pos] !== key) insert.run(pos, key);
  });
}

function fingerprint(byKey, order) {
  return fingerprintOf(order.map((key) => byKey.get(key)));
}

function searchView(byKey, order) {
  const posByFtsId = new Map();
  const docs = order.map((key, pos) => {
    const row = byKey.get(key);
    posByFtsId.set(row.ftsId, pos);
    return row;
  });
  return { docs, posByFtsId };
}

function createIndex(dbPath) {
  const db = openDatabase(dbPath);
  let { byKey, order, nextId } = loadState(db);
  const insert = db.prepare('INSERT INTO m (rowid, body) VALUES (?, ?)');
  const removeFts = db.prepare('DELETE FROM m WHERE rowid = ?');
  const insertMeta = db.prepare('INSERT INTO meta (key, text_hash, ts, fts_id) VALUES (?, ?, ?, ?)');
  const updateMeta = db.prepare('UPDATE meta SET text_hash = ?, ts = ? WHERE key = ?');
  const updateTs = db.prepare('UPDATE meta SET ts = ? WHERE key = ?');
  const deleteMeta = db.prepare('DELETE FROM meta WHERE key = ?');
  const match = db.prepare('SELECT rowid AS id, bm25(m) AS bm FROM m WHERE m MATCH ?');
  const read = db.prepare('SELECT body FROM m WHERE rowid = ?');
  let view;

  function wipe() {
    view = undefined;
    db.exec('DELETE FROM m');
    db.exec('DELETE FROM meta');
    db.exec('DELETE FROM ord');
    byKey = new Map();
    order = [];
    nextId = 0;
  }

  function upsert(row) {
    const existing = byKey.get(row.key);
    if (existing && !row.textChanged && existing.textHash === row.textHash) {
      if (existing.ts !== row.ts) {
        updateTs.run(row.ts, row.key);
        existing.ts = row.ts;
      }
      return;
    }
    if (existing) {
      removeFts.run(existing.ftsId);
      insert.run(existing.ftsId, row.text);
      updateMeta.run(row.textHash, row.ts, row.key);
      existing.textHash = row.textHash;
      existing.ts = row.ts;
      existing.text = row.text;
      return;
    }
    nextId += 1;
    insert.run(nextId, row.text);
    insertMeta.run(row.key, row.textHash, row.ts, nextId);
    byKey.set(row.key, { key: row.key, textHash: row.textHash, ts: row.ts, ftsId: nextId, text: row.text });
  }

  function applyDeletes(keys) {
    for (const key of keys) {
      const existing = byKey.get(key);
      if (!existing) continue;
      removeFts.run(existing.ftsId);
      deleteMeta.run(key);
      byKey.delete(key);
    }
  }

  function matchesFor(list) {
    view ??= searchView(byKey, order);
    const found = [];
    for (const row of match.all(matchExpr(list))) {
      const pos = view.posByFtsId.get(row.id);
      if (pos === undefined) continue;
      view.docs[pos].text ??= read.get(row.id)?.body || '';
      found.push({ id: pos + 1, bm: row.bm });
    }
    return found;
  }

  function patch(message) {
    view = undefined;
    if (!db.isTransaction) db.exec('BEGIN');
    applyDeletes(message.deletes || []);
    for (const row of message.upserts || []) upsert(row);
    if (!message.order) return null;
    patchOrder(db, order, message.order);
    order = message.order;
    const result = fingerprint(byKey, order);
    db.exec('COMMIT');
    return result;
  }

  function reply(id, result) {
    parentPort.postMessage({ id, result });
  }

  return function handleSearch(message) {
    if (message.type === 'close') {
      try {
        if (db.isTransaction) db.exec('ROLLBACK');
      } catch { console.warn('Falló la reversión del índice de búsqueda.'); }
      try {
        db.close();
      } catch { console.warn('No se pudo cerrar el índice de búsqueda.'); }
      return;
    }
    try {
      if (message.type === 'fingerprint') {
        reply(message.id, fingerprint(byKey, order));
        return;
      }
      if (message.type === 'replace') {
        if (message.reset) {
          db.exec('BEGIN');
          wipe();
        }
        for (const row of message.rows) upsert({ ...row, textChanged: true });
        if (message.done) {
          order = message.order || [];
          rememberOrder(db, order);
          db.exec('COMMIT');
          reply(message.id, fingerprint(byKey, order));
        } else reply(message.id, null);
        return;
      }
      if (message.type === 'patch') {
        reply(message.id, patch(message));
        return;
      }
      if (message.type === 'query') {
        const list = terms(message.query);
        if (!list.length) {
          reply(message.id, null);
          return;
        }
        const found = matchesFor(list);
        const hits = scoreRows(message.query, view.docs, found, message.now);
        const snippetUntil = message.limit == null ? hits.length : Math.min(hits.length, message.limit);
        const ids = [];
        for (let index = 0; index < snippetUntil; index += 1) {
          const ftsId = byKey.get(order[hits[index].index]).ftsId;
          if (Number.isInteger(ftsId)) ids.push(ftsId);
        }
        if (ids.length) {
          // @external(SQLite FTS5) Con MATCH, FTS5 puede ignorar `rowid = ?`. Una lista IN de identificadores literales sí filtra.
          const sql = [
            "SELECT rowid AS id, snippet(m, 0, '**', '**', '…', 24) AS snip",
            `FROM m WHERE m MATCH ? AND rowid IN (${ids.join(',')})`,
          ].join(' ');
          const rows = db.prepare(sql).all(matchExpr(list));
          const byId = new Map(rows.map((row) => [row.id, row.snip || '']));
          for (let index = 0; index < snippetUntil; index += 1) {
            const hit = hits[index];
            hit.snippet = byId.get(byKey.get(order[hit.index]).ftsId) || '';
          }
        }
        reply(message.id, hits);
        return;
      }
      reply(message.id, null);
    } catch {
      if (db.isTransaction) db.exec('ROLLBACK');
      view = undefined;
      ({ byKey, order, nextId } = loadState(db));
      parentPort.postMessage({ id: message.id, error: 'session-search index failed' });
    }
  };
}

function main() {
  const manual = createIndex(workerData.dbPath);
  let recall;
  parentPort.on('message', function dispatchSearch(message) {
    if (message.type === 'close' || message.type === 'expire') {
      recall?.({ type: 'close' });
      recall = undefined;
      if (message.type === 'expire') return;
      manual(message);
      parentPort.close();
      return;
    }
    if (message.automatic) {
      recall ??= createIndex(':memory:');
      recall(message);
    } else manual(message);
  });
  parentPort.postMessage({ type: 'ready' });
}

if (parentPort && workerData && workerData.role === 'session-search') main();
