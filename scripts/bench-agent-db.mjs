#!/usr/bin/env node

import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const sessionSearch = require('../electron/session-search.js');

const DOCS = 10_000;
const SAMPLES = 36;
const COMMIT_SAMPLES = 40;
const SEARCH_P95_MS = 50;
const MAIN_BLOCK_MS = 16;
const NOW = Date.UTC(2026, 10, 25);

function percentile(sorted, q) {
  return sorted[Math.max(0, Math.ceil(sorted.length * q) - 1)];
}

function summarize(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const round = (value) => Math.round(value * 100) / 100;
  return {
    n: sorted.length,
    min_ms: round(sorted[0]),
    p50_ms: round(percentile(sorted, 0.5)),
    p95_ms: round(percentile(sorted, 0.95)),
    max_ms: round(sorted[sorted.length - 1]),
  };
}

function syntheticDocs() {
  const docs = [];
  for (let index = 0; index < DOCS; index += 1) {
    let text = `Mensaje ${index} del tablero de obra con avance diario y notas de campo`;
    if (index % 250 === 0) text = `La facturación electrónica ${index} quedó lista para el cierre`;
    else if (index % 250 === 1) text = `Revisa el informe mensual de cortes ${index}`;
    docs.push({ key: `m${index}`, text, ts: NOW - (DOCS - index) * 1000 });
  }
  return docs;
}

async function measureAlternating(dbPath, docs, query) {
  const recent = docs.slice(-1000);
  const manual = [];
  const recall = [];
  const before = process.memoryUsage.rss();
  for (let i = 0; i <= SAMPLES; i++) {
    for (const automatic of [true, false]) {
      const started = performance.now();
      const hits = await sessionSearch.searchIndexed(dbPath, query, automatic ? recent : docs, { now: NOW, automatic });
      const elapsed = performance.now() - started;
      if (sessionSearch.lastSearchEngine() !== 'index') throw new Error('la alternancia perdió el índice');
      if (!i) {
        const expected = sessionSearch.rank(query, automatic ? recent : docs, NOW);
        if (JSON.stringify(hits) !== JSON.stringify(expected)) throw new Error('la alternancia cambió los resultados');
        continue;
      }
      if (sessionSearch.lastSyncMutations()) throw new Error('la alternancia reescribió un índice caliente');
      (automatic ? recall : manual).push(elapsed);
    }
  }
  return { manual: summarize(manual), recall: summarize(recall), rss_delta_bytes: process.memoryUsage.rss() - before };
}

async function measureSearch(dir) {
  const dbPath = path.join(dir, 'session-search.sqlite');
  const docs = syntheticDocs();
  const queries = ['facturación', 'informe mensual', 'electrónica'];
  const coldStarted = performance.now();
  const cold = await sessionSearch.searchIndexed(dbPath, queries[0], docs, { now: NOW });
  const coldMs = performance.now() - coldStarted;
  const coldBlockMs = sessionSearch.lastMainBlockMs();
  if (sessionSearch.lastSearchEngine() !== 'index') throw new Error('la búsqueda de 10k cayó al índice en memoria');

  await sessionSearch.searchIndexed(dbPath, queries[1], docs, { now: NOW });
  const samples = [];
  let mainBlockMs = Math.max(coldBlockMs, sessionSearch.lastMainBlockMs());
  for (let index = 0; index < SAMPLES; index += 1) {
    const query = queries[index % queries.length];
    const started = performance.now();
    await sessionSearch.searchIndexed(dbPath, query, docs, { now: NOW });
    samples.push(performance.now() - started);
    mainBlockMs = Math.max(mainBlockMs, sessionSearch.lastMainBlockMs());
    if (sessionSearch.lastSearchEngine() !== 'index') throw new Error('la búsqueda caliente reconstruyó el índice');
    if (sessionSearch.lastSyncMutations() !== 0) throw new Error('la búsqueda caliente reescribió el índice');
  }
  const memory = sessionSearch.rank(queries[0], docs, NOW).map((hit) => hit.index);
  if (cold.map((hit) => hit.index).join(',') !== memory.join(',')) {
    throw new Error('el índice persistente no repite el orden en memoria');
  }
  return {
    cold_ms: Math.round(coldMs * 100) / 100,
    alternating: await measureAlternating(dbPath, docs, queries[0]),
    main_block_max_ms: Math.round(mainBlockMs * 100) / 100,
    ...summarize(samples),
  };
}

async function measureCommit(dir) {
  const { openNodeSqliteStorage } = await import('@earendil-works/pi-durable/storage/sqlite/node');
  const { BACKGROUND_CONTEXT } = await import('@earendil-works/chord/context');
  const { seedStorageBenchmark, STORAGE_MEMORY_SCALES, STORAGE_WRITE_BENCHMARKS } =
    await import('@earendil-works/pi-durable/testing');
  const scale = STORAGE_MEMORY_SCALES.find((item) => item.name === '10k');
  const commitOne = STORAGE_WRITE_BENCHMARKS.find((item) => item.name === 'commit one entry');
  const storage = await openNodeSqliteStorage(path.join(dir, 'agent.sqlite'));
  try {
    console.log('sembrando 10k mensajes en pi-durable');
    await seedStorageBenchmark(storage, scale);
    await commitOne.run(storage);
    const samples = [];
    for (let index = 0; index < COMMIT_SAMPLES; index += 1) {
      const started = performance.now();
      await commitOne.run(storage);
      samples.push(performance.now() - started);
    }
    return summarize(samples);
  } finally {
    await storage.close(BACKGROUND_CONTEXT);
  }
}

async function removeDir(target) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
      return;
    } catch (error) {
      if (!error || (error.code !== 'EPERM' && error.code !== 'EBUSY') || attempt === 19) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-bench-agent-db-'));
  try {
    const search = await measureSearch(dir);
    const commit = await measureCommit(dir);
    const movePiDurable = commit.p95_ms >= MAIN_BLOCK_MS;
    const report = {
      docs: DOCS,
      session_search: search,
      commit,
      utility_process: movePiDurable ? 'si' : 'no',
      utility_process_reason: movePiDurable
        ? `p95 de commit ${commit.p95_ms} ms`
        : `p95 de commit ${commit.p95_ms} ms, por debajo de ${MAIN_BLOCK_MS} ms`,
    };
    console.log(JSON.stringify(report, null, 2));
    const searchSlow = search.p95_ms >= SEARCH_P95_MS;
    const mainBlocked = search.main_block_max_ms >= MAIN_BLOCK_MS;
    if (searchSlow || mainBlocked || movePiDurable) process.exitCode = 1;
  } finally {
    await sessionSearch.closeSearchIndex();
    await removeDir(dir);
  }
}

main();
