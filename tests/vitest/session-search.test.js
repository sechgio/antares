import { describe, expect, it, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sessionSearch = require('../../electron/session-search');

const NOW = Date.UTC(2026, 10, 25);
const DAY = 86400000;

describe('sessions_search con FTS5', () => {
  it('encuentra con acentos, plurales, prefijos y resalta la coincidencia', () => {
    const docs = [
      { text: 'La facturación electrónica quedó lista', ts: NOW },
      { text: 'Enviamos el reporte mensual a gerencia', ts: NOW },
      { text: 'Nada que ver con esto', ts: NOW },
    ];
    expect(sessionSearch.rank('FACTURACION', docs, NOW).map((hit) => hit.index)).toEqual([0]);
    expect(sessionSearch.rank('facturas', docs, NOW).map((hit) => hit.index)).toEqual([0]);
    expect(sessionSearch.rank('reportes', docs, NOW).map((hit) => hit.index)).toEqual([1]);
    expect(sessionSearch.rank('electr', docs, NOW).map((hit) => hit.index)).toEqual([0]);
    expect(sessionSearch.rank('facturación', docs, NOW)[0].snippet).toContain('**facturación**');
  });

  it('prioriza la frase completa, la cobertura y la recencia', () => {
    const docs = [
      { text: 'El informe salió y el cierre mensual también', ts: NOW },
      { text: 'Revisa el informe mensual de cortes', ts: NOW - 400 * DAY },
      { text: 'Revisa el informe mensual de cortes', ts: NOW },
      { text: 'Solo informe', ts: NOW },
    ];
    expect(sessionSearch.rank('informe mensual', docs, NOW).map((hit) => hit.index)).toEqual([2, 0, 1, 3]);
  });

  it('devuelve null cuando solo hay palabras vacías para usar la búsqueda por palabras', () => {
    expect(sessionSearch.rank('para con', [{ text: 'para con', ts: NOW }], NOW)).toBeNull();
    expect(sessionSearch.terms('Los reportes de facturas')).toEqual(['factura', 'report']);
  });

  it('repite el orden del índice en memoria y solo reescribe lo que cambia', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-search-'));
    const dbPath = path.join(dir, 'session-search.sqlite');
    const docs = [
      { key: 'a', text: 'La facturación electrónica quedó lista', ts: NOW },
      { key: 'b', text: 'Enviamos el reporte mensual a gerencia', ts: NOW },
      { key: 'c', text: 'Nada que ver con esto', ts: NOW },
    ];
    try {
      const memory = sessionSearch.rank('facturación', docs, NOW);
      const indexed = await sessionSearch.searchIndexed(dbPath, 'facturación', docs, { now: NOW });
      expect(sessionSearch.lastSearchEngine()).toBe('index');
      expect(indexed).toEqual(memory);
      const again = await sessionSearch.searchIndexed(dbPath, 'facturación', docs, { now: NOW });
      expect(again).toEqual(indexed);
      expect(sessionSearch.lastSyncMutations()).toBe(0);
      expect(sessionSearch.lastMainBlockMs()).toBeLessThan(16);
      await sessionSearch.closeSearchIndex();
      const reopened = await sessionSearch.searchIndexed(dbPath, 'facturación', docs, { now: NOW });
      expect(sessionSearch.lastSearchEngine()).toBe('index');
      expect(reopened).toEqual(memory);
      expect(sessionSearch.lastSyncMutations()).toBe(0);
      const extended = [...docs, { key: 'd', text: 'Otro informe de facturación', ts: NOW - DAY }];
      const changed = await sessionSearch.searchIndexed(dbPath, 'facturación', extended, { now: NOW });
      expect(changed.map((hit) => hit.index)).toEqual(
        sessionSearch.rank('facturación', extended, NOW).map((hit) => hit.index),
      );
      expect(sessionSearch.lastSyncMutations()).toBe(1);
    } finally {
      await sessionSearch.closeSearchIndex();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('mantiene el índice al quitar, reordenar y cambiar más de un lote tras reabrir', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-search-'));
    const dbPath = path.join(dir, 'session-search.sqlite');
    const docs = Array.from({ length: 205 }, (_, i) => ({
      key: String(i),
      text: i === 0 ? 'factura anterior' : i === 204 ? 'informe final' : 'plano inicial',
      ts: NOW - i,
    }));
    const check = async (query, rows) => {
      const hits = await sessionSearch.searchIndexed(dbPath, query, rows, { now: NOW });
      expect(sessionSearch.lastSearchEngine()).toBe('index');
      expect(hits).toEqual(sessionSearch.rank(query, rows, NOW));
    };
    try {
      await check('factura', docs);
      await sessionSearch.closeSearchIndex();
      await check('informe', docs);
      await check('factura', docs);
      const updated = docs.slice(1).reverse().map((doc, i) => i ? { ...doc, text: 'plano actualizado' } : doc);
      await check('informe', updated);
      expect(sessionSearch.lastSyncMutations()).toBe(204);
      await check('factura', updated);
      await check('informe', docs);
      await check('factura', docs);
      await sessionSearch.closeSearchIndex();
      await check('informe', docs);
      expect(sessionSearch.lastSyncMutations()).toBe(0);
    } finally {
      await sessionSearch.closeSearchIndex();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('revierte también el primer lote si SQLite rechaza el segundo', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-search-'));
    const dbPath = path.join(dir, 'session-search.sqlite');
    const docs = [{ key: 'original', text: 'informe inicial', ts: NOW }];
    const more = Array.from({ length: 201 }, (_, i) => ({ key: String(i), text: 'factura', ts: NOW }));
    const search = (rows) => sessionSearch.searchIndexed(dbPath, 'informe', rows, { now: NOW });
    try {
      const original = await search(docs);
      await sessionSearch.closeSearchIndex();
      const db = new (require('node:sqlite').DatabaseSync)(dbPath);
      try {
        db.exec(`CREATE TRIGGER fail_batch BEFORE INSERT ON meta WHEN NEW.key = '200'
          BEGIN SELECT RAISE(ABORT, 'segundo lote'); END`);
      } finally {
        db.close();
      }
      expect(await search(docs)).toEqual(original);
      expect(sessionSearch.lastSyncMutations()).toBe(0);
      expect(await search(more)).toEqual([]);
      expect(sessionSearch.lastSearchEngine()).toBe('memory');
      expect(await search(docs)).toEqual(original);
      expect(sessionSearch.lastSearchEngine()).toBe('index');
      await sessionSearch.closeSearchIndex();
      expect(await search(docs)).toEqual(original);
      expect(sessionSearch.lastSyncMutations()).toBe(0);
    } finally {
      await sessionSearch.closeSearchIndex();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('repite frase, cobertura y recencia del índice en memoria', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-search-'));
    const dbPath = path.join(dir, 'session-search.sqlite');
    const docs = [
      { key: 'p0', text: 'El informe salió y el cierre mensual también', ts: NOW },
      { key: 'p1', text: 'Revisa el informe mensual de cortes', ts: NOW - 400 * DAY },
      { key: 'p2', text: 'Revisa el informe mensual de cortes', ts: NOW },
      { key: 'p3', text: 'Solo informe', ts: NOW },
    ];
    try {
      const memory = sessionSearch.rank('informe mensual', docs, NOW);
      const indexed = await sessionSearch.searchIndexed(dbPath, 'informe mensual', docs, { now: NOW });
      expect(sessionSearch.lastSearchEngine()).toBe('index');
      expect(indexed).toEqual(memory);
    } finally {
      await sessionSearch.closeSearchIndex();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

afterEach(async () => {
  await sessionSearch.closeSearchIndex();
});
