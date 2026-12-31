'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { compareMemory } = require('../scripts/agent-memory');
const { environment, measure } = require('../scripts/lib/agent-memory-scenarios');

test('la evaluación guarda ambas condiciones y marca como regresión un recuerdo restaurado a su versión obsoleta', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-memory-report-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  execFileSync(process.execPath, [require.resolve('../scripts/agent-memory'), '--out', dir], { timeout: 45_000 });
  const [file] = fs.readdirSync(dir);
  const baseline = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  assert.equal(baseline.passed, true);
  assert.equal(baseline.scenarios.length, 23);
  assert.equal(baseline.metrics.empty.recall_accuracy, 0);
  assert.equal(baseline.metrics.trained.recall_accuracy, 1);
  assert.equal(baseline.metrics.trained.correct_abstention, 1);
  assert.equal(baseline.metrics.trained.stale, 0);
  assert.equal(baseline.metrics.trained.selection_cache_hit_rate, 1);
  assert.equal(baseline.metrics.trained.proposals_accepted, 1);
  assert.equal(baseline.metrics.trained.proposals_rejected, 1);
  assert.ok(baseline.metrics.trained.repeated_corrections < baseline.metrics.empty.repeated_corrections);
  assert.ok(baseline.metrics.trained.memory_tokens_per_turn > baseline.metrics.empty.memory_tokens_per_turn);
  assert.ok(baseline.workflows.find((row) => row.arm === 'revised').corrections < 0);
  assert.equal(baseline.scenarios.find((row) => row.id === 'procedure:trained').reused, true);

  const env = await environment(dir);
  let stale;
  try {
    stale = await measure(
      {
        ...env,
        async call(method, params) {
          const result = await env.call(method, params);
          if (method === 'setup') {
            const [item] = await env.call('search', { session_id: 'restore', query: 'Mirador Azul' });
            await env.call('agent_memory_update', { id: item.id, action: 'revert', version: 1 });
          }
          return result;
        },
      },
      'update',
      'trained',
    );
  } finally {
    await env.close();
  }
  assert.equal(stale.stale, true);
  assert.equal(stale.recalled, false);
  const rows = baseline.scenarios.map((row) => (row.id === stale.id ? stale : row));
  const regression = compareMemory(baseline.meta, rows, baseline);
  assert.equal(regression.passed, false);
  assert.ok(regression.regressions.includes('update:trained:stale'));
  assert.equal(regression.delta_version.trained.stale, 1);
  const repeated = compareMemory(
    baseline.meta,
    baseline.scenarios.map((row) => (row.id === 'durable:trained' ? { ...row, repeated_corrections: 1 } : row)),
    baseline,
  );
  assert.equal(repeated.passed, false);
  assert.ok(repeated.regressions.includes('durable:trained:repeated_corrections'));
});
