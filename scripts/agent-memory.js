'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { hash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { parseArgs } = require('node:util');
const { cases } = require('../tests/fixtures/agent-eval/memory');
const { compare, writeReport } = require('./lib/agent-general-report');
const { environment, measure } = require('./lib/agent-memory-scenarios');

const root = path.resolve(__dirname, '..');
const alarms = ['stale', 'repeated_corrections'];
const arms = ['empty', 'trained', 'revised'];
const runs = Object.keys(cases).flatMap((id) => (id === 'skill' ? arms : arms.slice(0, 2)).map((arm) => [id, arm]));
const ids = runs.map((pair) => pair.join(':'));

function metrics(rows) {
  const sum = (field) => rows.reduce((total, row) => total + Number(row[field] ?? 0), 0);
  const known = rows.filter((row) => cases[row.id.split(':')[0]].wants?.length).length;
  const unknown = rows.filter((row) => cases[row.id.split(':')[0]].wants?.length === 0).length;
  const knowledge = rows.filter((row) => {
    const id = row.id.split(':')[0];
    return id !== 'date' && cases[id].wants?.length;
  }).length;
  return {
    recall_accuracy: known ? sum('recalled') / known : null,
    backend_recall_accuracy: knowledge ? sum('backend_selected') / knowledge : null,
    stale: sum('stale'),
    correct_abstention: unknown ? sum('abstained') / unknown : null,
    repeated_corrections: sum('repeated_corrections'),
    proposals_accepted: rows.reduce((n, row) => n + (row.proposals?.accepted ?? 0), 0),
    proposals_rejected: rows.reduce((n, row) => n + (row.proposals?.rejected ?? 0), 0),
    memory_tokens_per_turn: rows.length ? sum('memory_tokens') / rows.length : null,
    selection_cache_hit_rate: rows.length ? sum('selection_cache_hit') / rows.length : null,
  };
}

function compareMemory(meta, rows, base) {
  const scenarios = rows.map((row) => {
    if (row.failed?.length) return row;
    const [id, arm] = row.id.split(':');
    const task = cases[id];
    const correct =
      arm === 'empty' && !task.workflow
        ? row.response_abstained && !row.stale
        : row.success &&
          (!task.workflow ||
            (row.reused === (arm !== 'empty') &&
              (row.first_delivery_correct || (arm === 'trained' && id === 'skill'))));
    return { ...row, success: correct, failed: correct ? [] : ['expected'] };
  });
  const report = compare(meta, ids, scenarios, base);
  const groups = Object.fromEntries(
    arms.map((arm) => [arm, metrics(scenarios.filter((row) => row.id.endsWith(':' + arm)))]),
  );
  const byId = new Map(rows.map((row) => [row.id, row]));
  const deltas = Object.fromEntries(
    Object.entries(groups.trained).map(([key, value]) => [key, value === null ? null : value - groups.empty[key]]),
  );
  for (const row of rows) {
    const [id, arm] = row.id.split(':');
    const before = arm === 'revised' ? byId.get(id + ':trained') : byId.get(id + ':empty');
    const baseline = base?.scenarios.find((previous) => previous.id === row.id);
    for (const field of alarms) {
      const acrossArms = arm !== 'empty' && row[field] > (before?.[field] ?? 0);
      if (acrossArms || row[field] > (baseline?.[field] ?? (field === 'stale' ? 0 : Infinity)))
        report.regressions.push(row.id + ':' + field);
    }
  }
  const workflows = ['procedure', 'skill']
    .flatMap((id) =>
      (id === 'skill' ? arms.slice(1) : ['trained']).map((arm) => {
        const reference = arm === 'revised' ? 'trained' : 'empty';
        const previous = byId.get(id + ':' + reference);
        const current = byId.get(id + ':' + arm);
        if (!Number.isFinite(previous?.steps) || !Number.isFinite(current?.steps)) return null;
        return {
          id,
          arm,
          reference,
          steps: current.steps - previous.steps,
          tokens: current.tokens - previous.tokens,
          corrections: current.corrections - previous.corrections,
        };
      }),
    )
    .filter(Boolean);
  const deltaVersion =
    base &&
    Object.fromEntries(
      arms.map((arm) => {
        const previous = metrics(base.scenarios.filter((row) => row.id.endsWith(':' + arm)));
        return [
          arm,
          Object.fromEntries(
            Object.entries(groups[arm]).map(([key, value]) => [
              key,
              value == null || previous[key] == null ? null : value - previous[key],
            ]),
          ),
        ];
      }),
    );
  return {
    ...report,
    passed: report.passed && !report.regressions.length,
    metrics: groups,
    delta_trained: deltas,
    delta_version: deltaVersion ?? null,
    workflows,
  };
}

async function main() {
  const { values: args } = parseArgs({
    options: {
      out: { type: 'string', default: path.join(root, 'benchmarks', 'agent-eval') },
      compare: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (args.help) {
    console.log('bun run eval:agent:memory [--out carpeta] [--compare memory-versión.json]');
    return;
  }
  const git = (...argv) => execFileSync('git', argv, { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
  const meta = {
    version: require('../package.json').version,
    commit: git('rev-parse', 'HEAD'),
    dirty: Boolean(git('status', '--porcelain')),
    mode: 'replay',
    started_at: new Date().toISOString(),
    suite: hash(
      'sha256',
      Buffer.concat(
        ['memory.js', 'memory.py'].map((name) =>
          fs.readFileSync(path.join(root, 'tests', 'fixtures', 'agent-eval', name)),
        ),
      ),
    ),
  };
  const base = args.compare ? JSON.parse(fs.readFileSync(args.compare, 'utf8')) : undefined;
  if (base !== undefined) compare(meta, ids, [], base);
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'antares-eval-memory-')));
  const env = await environment(dir);
  try {
    const rows = [];
    for (const [id, arm] of runs) {
      const start = performance.now();
      try {
        rows.push(await measure(env, id, arm));
      } catch (error) {
        console.error(id + ':' + arm, error.message);
        rows.push({
          id: id + ':' + arm,
          success: false,
          failed: ['execution'],
          cost_usd: 0,
          duration_ms: Math.round(performance.now() - start),
        });
      }
    }
    const report = compareMemory(meta, rows, base);
    writeReport(args.out, report, {
      prefix: 'memory-' + meta.version,
      print: (saved) => {
        console.table(saved.metrics);
        if (saved.delta_version) console.table(saved.delta_version);
        console.table(
          saved.scenarios
            .filter((row) => row.steps)
            .map((row) => ({
              caso: row.id,
              pasos: row.steps,
              tokens_estimados: row.tokens,
              correcciones: row.corrections,
            })),
        );
        console.table(saved.workflows);
        console.log('Modo local · decisiones reproducibles · tokens estimados · caché de selección intraturno');
        if (saved.regressions.length) console.error('Regresiones de memoria', saved.regressions);
      },
    });
    if (!report.passed) process.exitCode = 1;
  } finally {
    await env.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

if (require.main === module)
  main().catch((error) => {
    console.error('[eval:agent:memory]', error);
    process.exitCode = 1;
  });
module.exports = { compareMemory };
