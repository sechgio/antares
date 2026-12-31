'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const FORMAT = 'antares-general/v1';

function indexed(rows, expected) {
  const index = new Map();
  for (const row of rows) {
    if (
      index.has(row.id) ||
      !expected.includes(row.id) ||
      typeof row.success !== 'boolean' ||
      !Number.isFinite(row.duration_ms) ||
      row.duration_ms < 0 ||
      (row.cost_usd !== null && (!Number.isFinite(row.cost_usd) || row.cost_usd < 0))
    ) {
      throw new Error('Escenario duplicado, desconocido o con métricas inválidas');
    }
    index.set(row.id, row);
  }
  return index;
}

function prior(meta, expected, base) {
  if (base === undefined) return null;
  if (
    base?.format !== FORMAT ||
    base.meta?.mode !== meta.mode ||
    base.meta.suite !== meta.suite ||
    !Array.isArray(base.scenarios) ||
    base.scenarios.length !== expected.length
  ) {
    throw new Error('La referencia debe pertenecer a la misma suite y modalidad');
  }
  const rows = indexed(base.scenarios, expected);
  const rate = base.scenarios.filter((item) => item.success).length / expected.length;
  if (rate !== base.success_rate) throw new Error('La tasa de referencia no coincide con sus resultados');
  return rows;
}

function compare(meta, expected, rows, base) {
  if (!expected.length || new Set(expected).size !== expected.length) throw new Error('Catálogo inválido');
  const previous = prior(meta, expected, base);
  const current = indexed(rows, expected);
  const scenarios = expected.map((id) => {
    const row = current.get(id) || {
      id,
      success: false,
      outcome: null,
      duration_ms: 0,
      cost_usd: null,
      failed: ['missing'],
    };
    const before = previous?.get(id);
    return {
      ...row,
      delta_ms: before ? row.duration_ms - before.duration_ms : null,
      delta_usd: before?.cost_usd != null && row.cost_usd != null ? row.cost_usd - before.cost_usd : null,
    };
  });
  const succeeded = scenarios.filter((row) => row.success).length;
  const rate = succeeded / expected.length;
  const target = base?.success_rate ?? 1;
  const regressions = scenarios
    .filter((row) => !row.success && (!previous || previous.get(row.id).success))
    .map((row) => row.id);
  return {
    format: FORMAT,
    meta,
    total: expected.length,
    succeeded,
    success_rate: rate,
    reference: { version: base?.meta.version ?? 'golden', commit: base?.meta.commit ?? null, success_rate: target },
    delta_success_rate: rate - target,
    regressions,
    passed: current.size === expected.length && rate >= target && !regressions.length,
    scenarios,
  };
}

function writeReport(dir, report, { prefix = 'general', print = printGeneral } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, prefix + '-' + Date.now() + '-' + randomUUID() + '.json');
  fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  const saved = JSON.parse(fs.readFileSync(out, 'utf8'));
  if (JSON.stringify(saved) !== JSON.stringify(report)) throw new Error('El reporte guardado no coincide');
  print(saved);
  console.log('Reporte guardado en ' + out);
  return out;
}

function printGeneral(saved) {
  console.table(
    saved.scenarios.map((row) => ({
      caso: row.id,
      resultado: row.success ? 'correcto' : row.failed.join(', '),
      ms: row.duration_ms,
      USD: row.cost_usd ?? 'sin tarifa',
      tokens: row.tokens,
      'Δ ms': row.delta_ms,
      'Δ USD': row.delta_usd,
    })),
  );
  console.log(
    'Éxito ' +
      saved.succeeded +
      '/' +
      saved.total +
      ' (' +
      (saved.success_rate * 100).toFixed(2) +
      '%) · referencia ' +
      (saved.reference.success_rate * 100).toFixed(2) +
      '% · ' +
      saved.meta.mode,
  );
}

module.exports = { compare, writeReport };
