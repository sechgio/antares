'use strict';

const { Worker } = require('node:worker_threads');
const path = require('node:path');
const { words, terms, matchExpr } = require('./session-search-terms');

const SCHEMA = "CREATE VIRTUAL TABLE m USING fts5(body, tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3')";
const MATCH_SQL =
  "SELECT rowid AS id, bm25(m) AS bm, snippet(m, 0, '**', '**', '…', 24) AS snip FROM m WHERE m MATCH ?";
const MAIN_BLOCK_BUDGET_MS = 8;
const UPSERT_BATCH = 200;
let sqlite;
let usable;
let worker;
let workerPath;
let workerReady;
let rpcSeq = 0;
const pendingRpc = new Map();
const corpora = new Map();
let recallTimer;
let mainBlockMs = 0;
let syncMutations = 0;
let searchEngine = 'memory';

async function hybridOrder(docs, lexical, similarity) {
  const best = new Map();
  let chunks = [];
  async function flush() {
    const scores = await similarity(chunks);
    if (!Array.isArray(scores) || scores.length !== chunks.length) throw new Error('Respuesta de similitud incompleta');
    chunks.forEach(({ index, text }, i) => {
      const score = scores[i];
      if (score > (best.get(index)?.score ?? 0)) best.set(index, { index, score, snippet: text.slice(0, 300) });
    });
    chunks = [];
  }
  for (const [index, doc] of docs.entries()) {
    for (let start = 0; start < doc.text.length; start += 2048) {
      chunks.push({ index, text: doc.text.slice(start, start + 2048), session: doc.session });
      if (chunks.length === 47) await flush();
    }
  }
  if (chunks.length) await flush();
  if (!best.size) return lexical;
  const semantic = [...best.values()].sort((a, b) => b.score - a.score || docs[b.index].ts - docs[a.index].ts);
  const fused = new Map();
  for (const order of [lexical, semantic]) {
    order.forEach(({ index, snippet }, position) => {
      const old = fused.get(index);
      fused.set(index, { index, snippet: old?.snippet || snippet, score: (old?.score ?? 0) + 1 / (61 + position) });
    });
  }
  return [...fused.values()].sort((a, b) => b.score - a.score);
}

function textHashParts(text) {
  const value = String(text || '');
  let h1 = 2166136261;
  let h2 = 2166136261 ^ 0x9e3779b9;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 16777619);
    h2 ^= code;
    h2 = Math.imul(h2, 2246822519);
  }
  return { length: value.length, h1, h2 };
}

function formatTextHash({ length, h1, h2 }) {
  return `${length}:${h1 >>> 0}:${h2 >>> 0}`;
}

function textHash(text) {
  return formatTextHash(textHashParts(text));
}

function mixFingerprint(state, row) {
  const mix = `${row.key}\0${row.textHash}\0${row.ts}`;
  let h1 = state;
  for (let i = 0; i < mix.length; i += 1) {
    h1 ^= mix.charCodeAt(i);
    h1 = Math.imul(h1, 16777619);
  }
  return h1;
}

function fingerprintOf(rows) {
  let h1 = 2166136261;
  for (const row of rows) h1 = mixFingerprint(h1, row);
  return `${rows.length}:${h1 >>> 0}`;
}

function docKey(doc, index) {
  if (doc && doc.key != null && doc.key !== '') return String(doc.key);
  return `i:${index}`;
}

function scoreRows(query, docs, rows, now) {
  const list = terms(query);
  if (!list.length) return null;
  const phrase = words(query).join(' ');
  return rows
    .map((row) => {
      const doc = docs[row.id - 1];
      const tokens = words(doc.text);
      const hits = list.filter((term) =>
        tokens.some((token) => (term.length >= 4 ? token.startsWith(term) : token === term)),
      );
      const relevance = Math.max(0, -row.bm);
      const bonus = phrase.includes(' ') && tokens.join(' ').includes(phrase) ? 0.5 : 0;
      const days = Math.max(0, now - (doc.ts || 0)) / 86400000;
      const score =
        (hits.length / list.length + bonus + (0.5 * relevance) / (relevance + 1)) * (0.6 + 0.4 / (1 + days / 30));
      return { index: row.id - 1, score, snippet: row.snip || '' };
    })
    .sort((a, b) => b.score - a.score || (docs[b.index].ts || 0) - (docs[a.index].ts || 0));
}

function open() {
  if (sqlite === undefined) {
    try {
      sqlite = require('node:sqlite');
    } catch {
      sqlite = null;
    }
  }
  if (!sqlite) return null;
  const db = new sqlite.DatabaseSync(':memory:');
  try {
    db.exec(SCHEMA);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function available() {
  if (usable === undefined) {
    try {
      const db = open();
      usable = Boolean(db);
      db?.close();
    } catch {
      usable = false;
    }
  }
  return usable;
}

function noteBlock(started) {
  mainBlockMs = Math.max(mainBlockMs, performance.now() - started);
}

async function yieldSlice(started) {
  noteBlock(started);
  await new Promise((resolve) => setImmediate(resolve));
  return performance.now();
}

async function matchingPrefix(docs, rows) {
  const length = Math.min(docs.length, rows.length);
  let started = performance.now();
  for (let index = 0; index < length; index += 1) {
    const doc = docs[index];
    const row = rows[index];
    const { length: size, h1, h2 } = textHashParts(doc.text);
    if (row.key !== docKey(doc, index) || row.ts !== (doc.ts || 0) ||
        row.length !== size || row.h1 !== h1 || row.h2 !== h2) {
      noteBlock(started);
      return index;
    }
    if ((index + 1) % 250 !== 0 && performance.now() - started < MAIN_BLOCK_BUDGET_MS) continue;
    started = await yieldSlice(started);
  }
  noteBlock(started);
  return length;
}

async function describe(docs, memory) {
  const prefix = memory ? await matchingPrefix(docs, memory.rows) : 0;
  if (memory && prefix === docs.length && prefix === memory.rows.length) return null;
  return describeSuffix(docs, memory, prefix);
}

async function describeSuffix(docs, memory, prefix) {
  const rows = memory ? memory.rows.slice(0, prefix) : [];
  let h1 = 2166136261;
  let started = performance.now();
  for (let index = prefix; index < docs.length; index += 1) {
    const doc = docs[index];
    const hash = textHashParts(doc.text);
    const row = { key: docKey(doc, index), ...hash, textHash: formatTextHash(hash), ts: doc.ts || 0 };
    rows.push(row);
    if (!memory) h1 = mixFingerprint(h1, row);
    if ((index + 1) % 250 !== 0 && performance.now() - started < MAIN_BLOCK_BUDGET_MS) continue;
    started = await yieldSlice(started);
  }
  noteBlock(started);
  return { fingerprint: memory ? undefined : `${docs.length}:${h1 >>> 0}`, rows, docs, prefix };
}

function workerEntry() {
  return require.resolve('./session-search-worker.js').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
}

function failPending(error) {
  for (const waiter of pendingRpc.values()) waiter.reject(error);
  pendingRpc.clear();
}

function ensureWorker(dbPath) {
  if (worker && workerPath === dbPath && workerReady) return workerReady;
  const previous = closeSearchIndex();
  workerPath = dbPath;
  workerReady = previous.then(
    () =>
      new Promise((resolve, reject) => {
        const child = new Worker(workerEntry(), { workerData: { role: 'session-search', dbPath } });
        worker = child;
        const fail = (error) => {
          if (worker === child) {
            worker = null;
            workerReady = null;
          }
          failPending(error);
          reject(error);
        };
        child.once('error', fail);
        child.on('message', (message) => {
          if (message.type === 'ready') {
            child.removeListener('error', fail);
            child.on('error', (error) => failPending(error));
            resolve();
            return;
          }
          const waiter = pendingRpc.get(message.id);
          if (!waiter) return;
          pendingRpc.delete(message.id);
          if (message.error) waiter.reject(new Error(message.error));
          else waiter.resolve(message.result);
        });
        child.once('exit', (code) => {
          if (worker !== child) return;
          worker = null;
          workerReady = null;
          if (code !== 0) failPending(new Error('session-search worker exited'));
        });
      }),
  );
  return workerReady;
}

function rpc(message) {
  rpcSeq += 1;
  const id = rpcSeq;
  return new Promise((resolve, reject) => {
    pendingRpc.set(id, { resolve, reject });
    worker.postMessage({ id, ...message });
  });
}

function batchFrom(desired, offset, end, previous) {
  const batch = [];
  for (let index = offset; index < end; index += 1) {
    const row = desired.rows[index];
    const item = { key: row.key, text: desired.docs[index].text, ts: row.ts, textHash: row.textHash };
    if (previous) {
      const old = previous.get(row.key);
      item.textChanged = !old || old.textHash !== row.textHash;
    }
    batch.push(item);
  }
  return batch;
}

async function replaceCorpus(desired, automatic) {
  const count = desired.rows.length;
  syncMutations += count;
  if (count === 0) {
    const started = performance.now();
    const fingerprint = await rpc({ type: 'replace', automatic, reset: true, done: true, rows: [], order: [] });
    noteBlock(started);
    return fingerprint;
  }
  let fingerprint;
  for (let offset = 0; offset < count; offset += UPSERT_BATCH) {
    const started = performance.now();
    const end = Math.min(offset + UPSERT_BATCH, count);
    const done = end === count;
    const result = rpc({
      type: 'replace',
      automatic,
      reset: offset === 0,
      done,
      rows: batchFrom(desired, offset, end),
      order: done ? desired.rows.map((row) => row.key) : undefined,
    });
    noteBlock(started);
    fingerprint = await result;
  }
  return fingerprint;
}

async function patchCorpus(previous, desired, automatic) {
  const prior = previous.rows.slice(desired.prefix);
  const prev = new Map(prior.map((row) => [row.key, row]));
  const seen = new Set();
  const upserts = [];
  for (let index = desired.prefix; index < desired.rows.length; index += 1) {
    const row = desired.rows[index];
    seen.add(row.key);
    const old = prev.get(row.key);
    if (!old || old.textHash !== row.textHash || old.ts !== row.ts) upserts.push({ index, row });
  }
  const deletes = prior.filter((row) => !seen.has(row.key)).map((row) => row.key);
  syncMutations += upserts.length + deletes.length;
  let fingerprint;
  const batches = Math.max(1, Math.ceil(upserts.length / UPSERT_BATCH));
  for (let batchIndex = 0; batchIndex < batches; batchIndex += 1) {
    const started = performance.now();
    const slice = upserts.slice(batchIndex * UPSERT_BATCH, (batchIndex + 1) * UPSERT_BATCH);
    const done = batchIndex + 1 === batches;
    const result = rpc({
      type: 'patch',
      automatic,
      upserts: slice.map(({ index, row }) => ({
        key: row.key,
        text: desired.docs[index].text,
        ts: row.ts,
        textHash: row.textHash,
        textChanged: !prev.get(row.key) || prev.get(row.key).textHash !== row.textHash,
      })),
      deletes: batchIndex === 0 ? deletes : [],
      order: done ? desired.rows.map((row) => row.key) : undefined,
    });
    noteBlock(started);
    fingerprint = await result;
  }
  return fingerprint;
}

async function syncCorpus(docs, automatic) {
  const memory = corpora.get(automatic);
  const desired = await describe(docs, memory);
  if (!desired) return;
  let fingerprint;
  if (memory) {
    fingerprint = await patchCorpus(memory, desired, automatic);
  } else {
    fingerprint = await rpc({ type: 'fingerprint', automatic });
    if (fingerprint !== desired.fingerprint) fingerprint = await replaceCorpus(desired, automatic);
  }
  corpora.set(automatic, { fingerprint, rows: desired.rows });
}

function expireRecall() {
  corpora.delete(true);
  worker?.postMessage({ type: 'expire' });
}

async function searchIndexed(dbPath, query, docs, options = {}) {
  const automatic = options.automatic === true;
  const now = options.now === undefined ? Date.now() : options.now;
  if (!terms(query).length || !available()) return null;
  mainBlockMs = 0;
  syncMutations = 0;
  searchEngine = 'index';
  try {
    await ensureWorker(dbPath);
    if (automatic) clearTimeout(recallTimer);
    await syncCorpus(docs, automatic);
    const started = performance.now();
    const hits = await rpc({
      type: 'query',
      automatic,
      query,
      now,
      limit: options.limit === undefined ? null : options.limit,
    });
    noteBlock(started);
    return hits;
  } catch {
    corpora.delete(automatic);
    console.warn('Falló el índice de sesiones. Se buscará en memoria.');
    searchEngine = 'memory';
    return rank(query, docs, now);
  } finally {
    if (automatic && worker) recallTimer = setTimeout(expireRecall, 60_000).unref();
  }
}

function stopWorker(child) {
  return new Promise((resolve) => {
    if (typeof child.exitCode === 'number') {
      resolve();
      return;
    }
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      child.terminate().then(done, done);
    }, 1000);
    child.once('exit', done);
    try {
      child.postMessage({ type: 'close' });
    } catch {
      done();
    }
  });
}

function closeSearchIndex() {
  clearTimeout(recallTimer);
  corpora.clear();
  const child = worker;
  worker = null;
  workerPath = null;
  const ready = workerReady || Promise.resolve();
  workerReady = null;
  failPending(new Error('session-search closed'));
  if (!child)
    return ready.then(
      () => {},
      () => {},
    );
  return ready.then(
    () => stopWorker(child),
    () => stopWorker(child),
  );
}

function rank(query, docs, now = Date.now()) {
  const list = terms(query);
  if (!list.length || !available()) return null;
  let db;
  try {
    db = open();
    const insert = db.prepare('INSERT INTO m (rowid, body) VALUES (?, ?)');
    db.exec('BEGIN');
    docs.forEach((doc, index) => insert.run(index + 1, doc.text));
    db.exec('COMMIT');
    const rows = db.prepare(MATCH_SQL).all(matchExpr(list));
    return scoreRows(query, docs, rows, now);
  } catch {
    console.warn('Falló la búsqueda indexada. Se utilizará la búsqueda directa.');
    return null;
  } finally {
    db?.close();
  }
}

module.exports = {
  hybridOrder,
  available,
  rank,
  terms,
  scoreRows,
  matchExpr,
  textHash,
  fingerprintOf,
  searchIndexed,
  closeSearchIndex,
  lastMainBlockMs: () => mainBlockMs,
  lastSyncMutations: () => syncMutations,
  lastSearchEngine: () => searchEngine,
};
