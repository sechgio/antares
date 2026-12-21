'use strict';

const fs = require('node:fs');

function observation(meta, row) {
  if (meta.mode !== 'real' || !meta.provider || !meta.model || meta.provider === 'faux')
    throw new Error('Se requieren dos ejecuciones con modelos reales');
  const usage = Object.values(row.request_usage || {});
  if (!usage.some((entry) => entry.responses > 0 && entry.input + entry.output > 0))
    throw new Error('Falta evidencia de una respuesta del proveedor para ' + row.id);
  if (!Number.isFinite(row.duration_ms) || row.duration_ms <= 0 || !row.assertions?.length)
    throw new Error('Faltan duración o controles independientes para ' + row.id);
  const correct =
    row.status === 'completed' && row.success === true && row.assertions.every((check) => check.pass === true);
  return {
    correct: Number(correct),
    ms: row.duration_ms,
    rounds: row.model_rounds,
    approvals: row.approvals_requested,
    tokens: row.tokens,
    uncached: row.uncached_tokens,
    cost: row.cost_usd,
  };
}

function total(rows, key) {
  if (!rows.every((row) => Number.isFinite(row[key]))) return null;
  return rows.reduce((sum, row) => sum + row[key], 0);
}

function summarize(rows) {
  const correct = total(rows, 'correct');
  const ms = total(rows, 'ms');
  const perDelivery = (key) => {
    const value = total(rows, key);
    return correct && value !== null ? value / correct : null;
  };
  return {
    attempts: rows.length,
    correct,
    ms,
    perHour: (correct * 3600000) / ms,
    rounds: total(rows, 'rounds'),
    approvals: total(rows, 'approvals'),
    tokens: total(rows, 'tokens'),
    tokensPerDelivery: perDelivery('tokens'),
    uncachedPerDelivery: perDelivery('uncached'),
    costPerDelivery: perDelivery('cost'),
  };
}

function interval(pairs) {
  if (pairs.length < 10) return null;
  let seed = 2203;
  const sample = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return pairs[Math.floor((seed / 4294967296) * pairs.length)];
  };
  const factors = [];
  for (let i = 0; i < 5000; i++) {
    const draw = pairs.map(sample);
    const base = summarize(draw.map(([a]) => a));
    if (!base.correct) return null;
    factors.push(summarize(draw.map(([, b]) => b)).perHour / base.perHour);
  }
  factors.sort((a, b) => a - b);
  return [factors[125], factors[4874]];
}

function compare(runs) {
  const groups = new Map();
  for (const [a, b] of runs) {
    if (
      !a.results.length ||
      a.results.length !== b.results.length ||
      ['model', 'provider', 'timeout_ms'].some((key) => a.meta[key] !== b.meta[key])
    )
      throw new Error('Los pares requieren el mismo proveedor, modelo, plazo y número de intentos');
    a.results.forEach((before, i) => {
      const after = b.results[i];
      if (before.id !== after.id || before.prompt !== after.prompt)
        throw new Error('Encargos diferentes en el mismo par');
      const { provider, model } = a.meta;
      const key = JSON.stringify([provider, model, before.id]);
      if (!groups.has(key)) groups.set(key, { provider, model, task: before.id, pairs: [] });
      groups.get(key).pairs.push([observation(a.meta, before), observation(b.meta, after)]);
    });
  }
  return [...groups.values()].map(({ pairs, ...info }) => {
    const baseline = summarize(pairs.map(([a]) => a));
    const candidate = summarize(pairs.map(([, b]) => b));
    return {
      ...info,
      baseline,
      candidate,
      factor: baseline.correct ? candidate.perHour / baseline.perHour : null,
      interval95: interval(pairs),
    };
  });
}

if (require.main === module) {
  const files = process.argv.slice(2);
  if (!files.length || files.length % 2) throw new Error('Indica pares de trazas A.json B.json');
  const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
  const runs = [];
  for (let i = 0; i < files.length; i += 2) runs.push([read(files[i]), read(files[i + 1])]);
  console.log(JSON.stringify(compare(runs), null, 2));
}
module.exports = { compare, observation };
